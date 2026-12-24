//! Light over the network: what the host kind `light.out` runs on.
//!
//! One thread sends for the whole program. A node leaves it the newest
//! picture and its numbers and never waits, so no network holds up the
//! sound. The thread turns them into channels and sends each universe as
//! sACN (ANSI E1.31) or Art-Net, on every network this computer is on.
//!
//! The thread belongs to the program and not to a patch: between two songs
//! of a set the lamps keep the last look until the next song has one.

use oj_core::abi::{picture_size, PICTURE_HEAD};
use oj_core::{Blob, Io, Step};
use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// Channels in a universe.
const CHANNELS: usize = 512;
/// The shortest time between two rounds: a DMX line takes 44 a second.
const ROUND: Duration = Duration::from_micros(22_700);
/// A look that stands still is said again this often. A receiver takes a
/// sender for gone after 2.5 s.
const AGAIN: Duration = Duration::from_millis(800);
/// A packet may be lost, so a new look is sent this many times at least.
const REPEATS: u8 = 3;
/// How long the lamps keep the look of a node that is gone.
const GRACE: Duration = Duration::from_secs(5);
/// How often to look for networks that came or went.
const LOOK: Duration = Duration::from_secs(3);
/// The lamps of a wide picture when nobody says how many there are.
const SOME: usize = 8;
/// The most pixels looked at in each direction for one lamp.
const SAMPLES: usize = 12;

const SACN: u16 = 5568;
const ART_NET: u16 = 6454;

/// What a node wants, as it left it.
#[derive(Clone, Default)]
struct Wish {
    picture: Option<Blob>,
    to: Option<Blob>,
    level: f32,
    lamps: usize,
    makes: usize,
    first: usize,
    apart: usize,
    universe: u16,
    art_net: bool,
}

#[derive(Default)]
struct Now {
    wish: Wish,
    /// Since when the node is gone.
    gone: Option<Instant>,
    /// What the node says now, when that changed.
    said: Option<Blob>,
}

/// What a node and the thread leave for each other.
struct Hand {
    /// A node that came later wins the channels both want.
    order: u64,
    now: Mutex<Now>,
}

impl Hand {
    fn lock(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The nodes the thread sends for.
#[derive(Default)]
struct Desk {
    hands: Mutex<Vec<Arc<Hand>>>,
    changed: Condvar,
}

fn desk() -> &'static Desk {
    static DESK: OnceLock<Desk> = OnceLock::new();
    DESK.get_or_init(|| {
        let _ = std::thread::Builder::new()
            .name("oj-light".into())
            .spawn(|| send_for(desk()));
        Desk::default()
    })
}

impl Desk {
    fn hands(&self) -> MutexGuard<'_, Vec<Arc<Hand>>> {
        self.hands.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A node's hold on its hand: when it goes, the hand is marked as gone.
struct Held(Arc<Hand>);

impl Drop for Held {
    fn drop(&mut self) {
        self.0.lock().gone = Some(Instant::now());
    }
}

/// The nodes of a patch that send light.
#[derive(Default)]
pub struct Lights {
    nodes: HashMap<String, Held>,
}

impl Lights {
    /// Let go of the nodes that are gone.
    pub fn retain(&mut self, here: impl Fn(&str) -> bool) {
        self.nodes.retain(|node, _| here(node));
    }

    /// Run a `light.out` node.
    pub fn send(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let [_, picture, level, lamps, makes, first, apart, universe, over, to, ..] =
            step.ins.as_slice()
        else {
            return;
        };
        if !self.nodes.contains_key(node) {
            static ORDER: AtomicU64 = AtomicU64::new(0);
            let hand = Arc::new(Hand {
                order: ORDER.fetch_add(1, Ordering::Relaxed),
                now: Mutex::default(),
            });
            desk().hands().push(hand.clone());
            self.nodes.insert(node.to_string(), Held(hand));
        }
        let whole = |input| io.value(input).round() as usize;
        let said = {
            // While the thread looks at it, this look is left out: the next
            // is a fortieth of a second away.
            let Ok(mut now) = self.nodes[node].0.now.try_lock() else {
                return;
            };
            now.wish = Wish {
                picture: Some(io.blob(picture).clone()),
                to: Some(io.blob(to).clone()),
                level: io.value(level),
                lamps: whole(lamps),
                makes: whole(makes),
                first: whole(first),
                apart: whole(apart),
                universe: whole(universe) as u16,
                art_net: io.value(over) >= 0.5,
            };
            now.said.take()
        };
        desk().changed.notify_one();
        if let (Some(said), Some(out)) = (said, step.outs.first()) {
            io.set_blob(*out, said);
        }
    }
}

/// Where a universe goes. Without an address: to everybody.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Line {
    to: Option<Ipv4Addr>,
    art_net: bool,
    universe: u16,
}

/// A universe that is being sent.
struct Stream {
    look: [u8; CHANNELS],
    sequence: u8,
    at: Instant,
    /// How often this look was sent.
    times: u8,
}

/// Send what the nodes want for as long as the program runs.
fn send_for(desk: &Desk) {
    let mut net = Net::default();
    let mut streams: HashMap<Line, Stream> = HashMap::new();
    let mut said: HashMap<u64, String> = HashMap::new();
    loop {
        let began = Instant::now();
        let hands = {
            let mut hands = desk.hands();
            while hands.is_empty() && streams.is_empty() {
                hands = (desk.changed.wait(hands)).unwrap_or_else(|e| e.into_inner());
            }
            hands.clone()
        };
        let mut wishes: Vec<(Arc<Hand>, Result<Line, String>, Wish)> = Vec::new();
        let mut over: Vec<u64> = Vec::new();
        for hand in hands {
            let (wish, gone) = {
                let now = hand.lock();
                (now.wish.clone(), now.gone)
            };
            // Not run yet.
            if wish.picture.is_none() && gone.is_none() {
                continue;
            }
            match gone {
                Some(since) if since.elapsed() >= GRACE => over.push(hand.order),
                _ => wishes.push((hand, line_of(&wish), wish)),
            }
        }
        // A look that is only kept makes room for one that is played.
        let played: Vec<Line> = wishes
            .iter()
            .filter(|(hand, ..)| hand.lock().gone.is_none())
            .filter_map(|(_, line, _)| line.clone().ok())
            .collect();
        wishes.retain(|(hand, line, _)| {
            let stays = hand.lock().gone.is_none()
                || line.as_ref().is_ok_and(|line| !played.contains(line));
            if !stays {
                over.push(hand.order);
            }
            stays
        });
        if !over.is_empty() {
            desk.hands().retain(|hand| !over.contains(&hand.order));
            said.retain(|order, _| !over.contains(order));
        }

        let mut looks: HashMap<Line, [u8; CHANNELS]> = HashMap::new();
        for (_, line, wish) in &wishes {
            if let Ok(line) = line {
                paint(wish, looks.entry(*line).or_insert([0; CHANNELS]));
            }
        }
        net.look();
        let mut trouble: HashMap<Line, String> = HashMap::new();
        for (line, look) in &looks {
            let stream = streams.entry(*line).or_insert_with(|| Stream {
                look: *look,
                sequence: 0,
                at: began,
                times: 0,
            });
            if stream.look != *look {
                stream.look = *look;
                stream.times = 0;
            }
            if stream.times < REPEATS || stream.at.elapsed() >= AGAIN {
                stream.times = stream.times.saturating_add(1);
                stream.at = began;
                if let Err(why) = net.send(line, stream, false) {
                    trouble.insert(*line, why);
                }
            }
        }
        // Nobody wants this one any more: dark, and then over.
        streams.retain(|line, stream| {
            let wanted = looks.contains_key(line);
            if !wanted {
                stream.look = [0; CHANNELS];
                for end in [false, true] {
                    for _ in 0..REPEATS {
                        let _ = net.send(line, stream, end);
                    }
                }
            }
            wanted
        });
        for (hand, line, _) in &wishes {
            let word = match line {
                Err(why) => why.clone(),
                // Said when it is sent, and it is not sent each time.
                Ok(line) if streams.get(line).is_some_and(|stream| stream.at != began) => continue,
                Ok(line) => trouble.get(line).cloned().unwrap_or_default(),
            };
            if said.get(&hand.order) != Some(&word) {
                hand.lock().said = Some(Blob::from(word.as_bytes()));
                said.insert(hand.order, word);
            }
        }
        drop(wishes);

        std::thread::sleep(ROUND.saturating_sub(began.elapsed()));
        let hands = desk.hands();
        // Woken by the next look, or to say the one that stands again.
        let _ = desk.changed.wait_timeout(hands, AGAIN / 4);
    }
}

/// Where a node's lamps are, or why they are nowhere.
fn line_of(wish: &Wish) -> Result<Line, String> {
    let to = String::from_utf8_lossy(wish.to.as_deref().unwrap_or_default());
    let to = match to.trim() {
        "" => None,
        to => Some(to.parse().map_err(|_| {
            let to: String = to.chars().filter(|c| !c.is_control()).take(40).collect();
            format!("'{to}' is no address: write it like 192.168.1.50, or leave it empty")
        })?),
    };
    Ok(Line {
        to,
        art_net: wish.art_net,
        universe: wish.universe.max(1),
    })
}

/// The channels a lamp has, in their order.
#[derive(Clone, Copy)]
enum Part {
    Red,
    Green,
    Blue,
    White,
    Dimmer,
}

/// Put a node's lamps into a universe.
fn paint(wish: &Wish, look: &mut [u8; CHANNELS]) {
    use Part::*;
    let parts: &[Part] = match wish.makes {
        0 => &[Red, Green, Blue],
        1 => &[Red, Green, Blue, White],
        2 => &[Dimmer, Red, Green, Blue],
        3 => &[Dimmer, Red, Green, Blue, White],
        4 => &[Red, Green, Blue, Dimmer],
        _ => &[Dimmer],
    };
    let picture = wish.picture.as_deref().unwrap_or_default();
    let size = picture_size(picture).map(|(w, h)| (w as usize, h as usize));
    let size = size.filter(|(w, h)| w * h > 0);
    let lamps = match (wish.lamps, size) {
        (0, Some((width, _))) if width <= CHANNELS / 3 => width,
        (0, _) => SOME,
        (lamps, _) => lamps,
    };
    let level = wish.level.clamp(0.0, 1.0);
    let byte = |of: f32| (of * level).round() as u8;
    for lamp in 0..lamps {
        let start = wish.first.max(1) - 1 + lamp * wish.apart.max(parts.len());
        // A lamp that would reach past the end of the universe is left out
        // whole: half a lamp shows a wrong colour.
        if start + parts.len() > CHANNELS {
            break;
        }
        let [red, green, blue] = match size {
            Some(size) => colour_of(&picture[PICTURE_HEAD..], size, lamp, lamps),
            None => [0.0; 3],
        };
        let least = red.min(green).min(blue);
        let white = match parts.iter().any(|part| matches!(part, White)) {
            true => least,
            false => 0.0,
        };
        let alone = parts.len() == 1;
        // With a dimmer of its own the lamp keeps its colour as it gets
        // darker, so `level` goes there and not into the colours.
        let dims = parts.iter().any(|part| matches!(part, Dimmer));
        let colour = |of: f32| if dims { of.round() as u8 } else { byte(of) };
        for (at, part) in parts.iter().enumerate() {
            look[start + at] = match part {
                Red => colour(red - white),
                Green => colour(green - white),
                Blue => colour(blue - white),
                White => colour(white),
                Dimmer if alone => byte(red.max(green).max(blue)),
                Dimmer => byte(255.0),
            };
        }
    }
}

/// What the part of the picture above a lamp looks like on the whole: the
/// lamps stand side by side under it.
fn colour_of(
    pixels: &[u8],
    (width, height): (usize, usize),
    lamp: usize,
    lamps: usize,
) -> [f32; 3] {
    let from = lamp * width / lamps;
    let to = ((lamp + 1) * width / lamps).max(from + 1).min(width);
    let (across, down) = ((to - from).min(SAMPLES), height.min(SAMPLES));
    let mut sum = [0.0; 3];
    for y in 0..down {
        for x in 0..across {
            let column = from + x * (to - from) / across;
            let at = (y * height / down * width + column) * 4;
            let Some(&[r, g, b, a]) = pixels.get(at..at + 4).and_then(|p| p.first_chunk()) else {
                continue;
            };
            for (sum, of) in sum.iter_mut().zip([r, g, b]) {
                *sum += of as f32 * a as f32 / 255.0;
            }
        }
    }
    sum.map(|sum| sum / (across * down) as f32)
}

/// The networks this computer is on.
#[derive(Default)]
struct Net {
    looked: Option<Instant>,
    /// Each with a socket that sends through it, and the address everybody
    /// on it hears.
    ways: Vec<(Ipv4Addr, Ipv4Addr, UdpSocket)>,
    /// For lamps with an address.
    plain: Option<UdpSocket>,
    /// Who sends, as sACN tells senders apart: made anew with each start.
    me: [u8; 16],
}

impl Net {
    /// See which networks there are, from time to time: a cable may be put
    /// in while the show runs.
    fn look(&mut self) {
        if self.looked.is_some_and(|at| at.elapsed() < LOOK) {
            return;
        }
        if self.looked.is_none() {
            let random = || RandomState::new().hash_one(0u8).to_le_bytes();
            self.me[..8].copy_from_slice(&random());
            self.me[8..].copy_from_slice(&random());
            // The marks of a random UUID.
            self.me[6] = self.me[6] & 0x0f | 0x40;
            self.me[8] = self.me[8] & 0x3f | 0x80;
        }
        self.looked = Some(Instant::now());
        let mut found: Vec<(Ipv4Addr, Ipv4Addr)> = Vec::new();
        for way in if_addrs::get_if_addrs().unwrap_or_default() {
            if let if_addrs::IfAddr::V4(v4) = way.addr {
                let all = v4.broadcast.unwrap_or(Ipv4Addr::BROADCAST);
                found.push((v4.ip, if v4.ip.is_loopback() { v4.ip } else { all }));
            }
        }
        // Without a network, programs on this computer still hear it.
        if found.iter().any(|(ip, _)| !ip.is_loopback()) {
            found.retain(|(ip, _)| !ip.is_loopback());
        }
        self.ways
            .retain(|(ip, all, _)| found.contains(&(*ip, *all)));
        for (ip, all) in found {
            if !self.ways.iter().any(|(has, ..)| *has == ip) {
                if let Ok(socket) = way_through(ip) {
                    self.ways.push((ip, all, socket));
                }
            }
        }
        if self.plain.is_none() {
            self.plain = way_through(Ipv4Addr::UNSPECIFIED).ok();
        }
    }

    fn send(&mut self, line: &Line, stream: &mut Stream, end: bool) -> Result<(), String> {
        stream.sequence = stream.sequence.wrapping_add(1);
        let packet = match line.art_net {
            // Art-Net has no word for the end.
            true if end => return Ok(()),
            true => art_net(line.universe, stream.sequence, &stream.look),
            false => sacn(&self.me, line.universe, stream.sequence, end, &stream.look),
        };
        let port = if line.art_net { ART_NET } else { SACN };
        let mut why = "no network: is the cable in?".to_string();
        let mut sent = false;
        let mut give = |socket: &UdpSocket, to: Ipv4Addr| match socket
            .send_to(&packet, SocketAddrV4::new(to, port))
        {
            Ok(_) => sent = true,
            Err(e) => why = format!("nothing gets to {to}: {e}"),
        };
        match line.to {
            Some(to) => {
                if let Some(socket) = &self.plain {
                    give(socket, to);
                }
            }
            None => {
                for (_, all, socket) in &self.ways {
                    give(
                        socket,
                        match line.art_net {
                            true => *all,
                            false => group(line.universe),
                        },
                    );
                }
            }
        }
        match sent {
            true => Ok(()),
            false => Err(why),
        }
    }
}

/// The address all who listen to a universe share.
fn group(universe: u16) -> Ipv4Addr {
    let [high, low] = universe.to_be_bytes();
    Ipv4Addr::new(239, 255, high, low)
}

/// A socket whose packets leave through the network `ip` is on. It never
/// waits: a packet there is no room for is dropped.
fn way_through(ip: Ipv4Addr) -> std::io::Result<UdpSocket> {
    let socket = UdpSocket::bind(SocketAddrV4::new(ip, 0))?;
    socket.set_nonblocking(true)?;
    socket.set_broadcast(true)?;
    if !ip.is_unspecified() {
        socket2::SockRef::from(&socket).set_multicast_if_v4(&ip)?;
    }
    Ok(socket)
}

/// A packet of sACN (ANSI E1.31): the whole universe, or its end.
fn sacn(me: &[u8; 16], universe: u16, sequence: u8, end: bool, look: &[u8; CHANNELS]) -> Vec<u8> {
    const SIZE: usize = 126 + CHANNELS;
    // Each layer says how long it is, from where it begins.
    let long = |from: usize| (0x7000 | (SIZE - from) as u16).to_be_bytes();
    let mut to = Vec::with_capacity(SIZE);
    to.extend([0x00, 0x10, 0x00, 0x00]);
    to.extend(b"ASC-E1.17\0\0\0");
    to.extend(long(16));
    to.extend(4u32.to_be_bytes());
    to.extend(me);
    to.extend(long(38));
    to.extend(2u32.to_be_bytes());
    let mut name = [0; 64];
    name[..10].copy_from_slice(b"Openjammer");
    to.extend(name);
    // The usual priority: a light desk set higher takes over.
    to.push(100);
    to.extend([0, 0]);
    to.push(sequence);
    to.push(if end { 0x40 } else { 0 });
    to.extend(universe.to_be_bytes());
    to.extend(long(115));
    to.extend([0x02, 0xa1, 0, 0, 0, 1]);
    to.extend((CHANNELS as u16 + 1).to_be_bytes());
    // The start code of plain levels.
    to.push(0);
    to.extend(look);
    to
}

/// A packet of Art-Net. It counts universes from 0.
fn art_net(universe: u16, sequence: u8, look: &[u8; CHANNELS]) -> Vec<u8> {
    let mut to = Vec::with_capacity(18 + CHANNELS);
    to.extend(b"Art-Net\0");
    to.extend(0x5000u16.to_le_bytes());
    to.extend([0, 14]);
    // 0 would say that the packets are not counted.
    to.push(sequence.max(1));
    to.push(0);
    to.extend((universe.wrapping_sub(1) & 0x7fff).to_le_bytes());
    to.extend((CHANNELS as u16).to_be_bytes());
    to.extend(look);
    to
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(width: u32, height: u32, pixels: &[[u8; 4]]) -> Blob {
        let mut bytes = Vec::new();
        for word in [width, height, oj_core::abi::RGBA8, 0] {
            bytes.extend(word.to_le_bytes());
        }
        bytes.extend(pixels.iter().flatten());
        Blob::from(bytes)
    }

    fn painted(wish: Wish) -> [u8; CHANNELS] {
        let mut look = [0; CHANNELS];
        paint(&wish, &mut look);
        look
    }

    fn two() -> Wish {
        Wish {
            picture: Some(picture(2, 1, &[[200, 100, 50, 255], [0, 10, 20, 255]])),
            level: 1.0,
            first: 1,
            ..Wish::default()
        }
    }

    #[test]
    fn each_pixel_across_is_a_lamp() {
        let look = painted(two());
        assert_eq!(look[..7], [200, 100, 50, 0, 10, 20, 0]);
        let look = painted(Wish {
            level: 0.5,
            first: 11,
            apart: 7,
            ..two()
        });
        assert_eq!(look[8..21], [0, 0, 100, 50, 25, 0, 0, 0, 0, 0, 5, 10, 0]);
    }

    #[test]
    fn a_lamp_gets_the_channels_it_has() {
        let makes = |makes| {
            painted(Wish {
                makes,
                level: 0.5,
                ..two()
            })[..5]
                .to_vec()
        };
        assert_eq!(makes(1), [75, 25, 0, 25, 0]);
        assert_eq!(makes(2), [128, 200, 100, 50, 128]);
        assert_eq!(makes(3), [128, 150, 50, 0, 50]);
        assert_eq!(makes(4), [200, 100, 50, 128, 0]);
        assert_eq!(makes(5), [100, 10, 0, 0, 0]);
    }

    #[test]
    fn a_large_picture_is_shared_out_among_the_lamps() {
        let mut pixels = vec![[255, 0, 0, 255]; 400 * 2];
        pixels[200..400].fill([0, 0, 255, 255]);
        pixels[600..800].fill([0, 0, 255, 0]);
        let of = |lamps| {
            painted(Wish {
                picture: Some(picture(400, 2, &pixels)),
                lamps,
                ..two()
            })
        };
        // What is seen through counts as dark.
        assert_eq!(of(2)[..6], [255, 0, 0, 0, 0, 128]);
        assert_eq!(of(0)[21..25], [0, 0, 128, 0], "eight of them");
    }

    #[test]
    fn no_lamp_reaches_past_the_end() {
        let look = painted(Wish {
            first: 508,
            ..two()
        });
        assert_eq!(look[507..], [200, 100, 50, 0, 0]);
        painted(Wish {
            first: 512,
            lamps: 170,
            apart: 512,
            ..two()
        });
        painted(Wish {
            picture: None,
            ..two()
        });
        painted(Wish {
            picture: Some(Blob::from(vec![1; 20])),
            ..two()
        });
    }

    #[test]
    fn a_wrong_address_is_said() {
        let of = |to: &str| {
            line_of(&Wish {
                to: Some(Blob::from(to.as_bytes())),
                ..two()
            })
        };
        assert!(of("").is_ok_and(|line| line.to.is_none() && line.universe == 1));
        assert!(of(" 10.0.0.7 ").is_ok_and(|line| line.to == Some(Ipv4Addr::new(10, 0, 0, 7))));
        assert!(of("lamp").is_err_and(|why| why.contains("'lamp' is no address")));
    }

    #[test]
    fn packets_are_as_the_standards_say() {
        let mut look = [0; CHANNELS];
        look[0] = 9;
        look[511] = 7;
        let packet = sacn(&[5; 16], 258, 3, false, &look);
        assert_eq!(packet.len(), 638);
        assert_eq!(packet[4..13], *b"ASC-E1.17");
        assert_eq!(packet[16..22], [0x72, 0x6e, 0, 0, 0, 4]);
        assert_eq!(packet[38..44], [0x72, 0x58, 0, 0, 0, 2]);
        assert_eq!(
            packet[108..126],
            [100, 0, 0, 3, 0, 1, 2, 0x72, 0x0b, 2, 0xa1, 0, 0, 0, 1, 2, 1, 0]
        );
        assert_eq!((packet[126], packet[637]), (9, 7));
        assert_eq!(sacn(&[5; 16], 1, 3, true, &look)[112], 0x40);
        assert_eq!(group(258), Ipv4Addr::new(239, 255, 1, 2));
        let packet = art_net(258, 0, &look);
        assert_eq!(
            packet[..18],
            *b"Art-Net\0\x00\x50\0\x0e\x01\0\x01\x01\x02\x00"
        );
        assert_eq!((packet[18], packet.len()), (9, 530));
    }
}
