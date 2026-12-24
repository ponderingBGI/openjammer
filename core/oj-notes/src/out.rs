//! Notes and controllers sent out: what `midi.out` nodes say to
//! synthesizers, drum machines and other programs.
//!
//! A node writes down each message with the frame it belongs to. Who runs
//! the patch sends it when that frame is heard, so that a machine plays with
//! the sound.

use crate::{named, Follows, Mapped, MAP_TEXT, SUSTAIN};
use oj_core::{Io, Step};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

/// The knobs of a `midi.out`, `k1` to `k8`: the first inputs of its map.
const KNOBS: usize = 8;
/// Where the knobs begin among its inputs.
const FIRST_KNOB: usize = 8;
/// In seconds: the least from one message of a controller to its next. A
/// cable for MIDI carries a thousand messages a second, and a knob that
/// moves in every block would leave no room for the notes.
const APART: f32 = 0.01;
/// The messages there is room for before a block has to make memory.
const ROOM: usize = 1024;

/// One MIDI message to a machine, and when in the block.
#[derive(Clone, Debug)]
pub struct Said {
    /// The frame of the block it belongs to.
    pub frame: u32,
    /// Counted up, so that messages of one frame stay in order.
    pub nth: u32,
    /// The machine, by the name of its port.
    pub to: Arc<str>,
    /// The message; `len` of its bytes count.
    pub bytes: [u8; 3],
    /// How many bytes count.
    pub len: u8,
}

impl Said {
    /// The bytes that count.
    pub fn message(&self) -> &[u8] {
        &self.bytes[..self.len as usize]
    }
}

/// A controller as the machine knows it.
#[derive(Clone, Copy, Default)]
struct Sent {
    /// The value it was sent last.
    value: Option<u16>,
    /// The seconds since.
    since: f32,
}

impl Sent {
    /// Whether to send this value now.
    fn moves(&mut self, value: u16, seconds: f32) -> bool {
        self.since += seconds;
        if self.value == Some(value) || (self.value.is_some() && self.since < APART) {
            return false;
        }
        *self = Sent {
            value: Some(value),
            since: 0.0,
        };
        true
    }
}

/// One `midi.out` node.
struct Speaker {
    /// The machine it plays, there or not.
    to: Option<Arc<str>>,
    /// The channel it was last given, 0 for that of each note.
    channel: u8,
    /// The keys that are down on the machine, by channel.
    held: [u128; 16],
    program: u8,
    bend: Sent,
    wheel: Sent,
    sustain: Sent,
    knobs: [Sent; KNOBS],
    map: [Option<Mapped>; KNOBS],
    map_text: Vec<u8>,
}

/// The bend of a wheel nobody touches.
const MIDDLE: u16 = 8192;

impl Default for Speaker {
    fn default() -> Speaker {
        // A machine is taken to have its wheels and its pedal at rest.
        let at = |value| Sent {
            value: Some(value),
            since: APART,
        };
        Speaker {
            to: None,
            channel: 0,
            held: [0; 16],
            program: 0,
            bend: at(MIDDLE),
            wheel: at(0),
            sustain: at(0),
            knobs: Default::default(),
            map: [None; KNOBS],
            map_text: Vec::with_capacity(MAP_TEXT),
        }
    }
}

/// What a block says, in the order it is said.
#[derive(Default)]
struct Pile {
    said: Vec<Said>,
    nth: u32,
}

impl Pile {
    fn say(&mut self, to: &Arc<str>, frame: u32, bytes: [u8; 3]) {
        // A program change and the pressure of a channel have two bytes.
        let len = if matches!(bytes[0] >> 4, 0xc | 0xd) { 2 } else { 3 };
        self.said.push(Said {
            frame,
            nth: self.nth,
            to: to.clone(),
            bytes,
            len,
        });
        self.nth = self.nth.wrapping_add(1);
    }
}

impl Speaker {
    /// The channel of what is no note, 0 to 15.
    fn own(&self) -> u8 {
        self.channel.max(1) - 1
    }

    /// Let go of the keys, the pedal and the pitch bend.
    fn rest(&mut self, frame: u32, pile: &mut Pile) {
        let Some(to) = &self.to else { return };
        let own = self.own();
        for (c, held) in self.held.iter_mut().enumerate() {
            while *held != 0 {
                let key = held.trailing_zeros() as u8;
                *held &= *held - 1;
                pile.say(to, frame, [0x80 | c as u8, key, 0]);
            }
        }
        if self.sustain.value != Some(0) {
            pile.say(to, frame, [0xb0 | own, SUSTAIN as u8, 0]);
        }
        if self.bend.value != Some(MIDDLE) {
            pile.say(to, frame, [0xe0 | own, 0, 64]);
        }
    }

    /// Play another machine, or on another channel, from here on: what it
    /// knows of the controllers is not known.
    fn turn(&mut self, to: Option<Arc<str>>, channel: u8, pile: &mut Pile) {
        self.rest(0, pile);
        *self = Speaker {
            to,
            channel,
            map: self.map,
            map_text: std::mem::take(&mut self.map_text),
            ..Speaker::default()
        };
    }

    fn read_map(&mut self, text: &[u8]) {
        if self.map_text == text {
            return;
        }
        self.map_text.clear();
        self.map_text.extend_from_slice(text);
        let split = |c: char| c.is_ascii_whitespace() || c == ',' || c == ';';
        let words = std::str::from_utf8(text).unwrap_or("").split(split);
        let mut map = [None; KNOBS];
        for (knob, control) in words.filter_map(|word| word.split_once('=')) {
            let knob = knob.strip_prefix('k').and_then(|n| n.parse::<usize>().ok());
            let mapped = Mapped::read(control).filter(|m| !matches!(m.follows, Follows::Key(_)));
            if let (Some(k @ 1..=KNOBS), Some(mapped)) = (knob, mapped) {
                map[k - 1] = Some(mapped);
            }
        }
        // Another controller has not been sent anything yet.
        for (k, now) in map.iter().enumerate() {
            if *now != self.map[k] {
                self.knobs[k] = Sent::default();
            }
        }
        self.map = map;
    }
}

/// The `midi.out` nodes of a patch.
#[derive(Default)]
pub struct Outbox {
    /// The outputs of the computer, by the names of their ports, numbered.
    pub names: Vec<(u16, String)>,
    /// Whether nobody is to hear it any more: another patch plays now.
    over: bool,
    pile: Pile,
    speakers: HashMap<String, Speaker>,
    /// Whether the machines it plays may be others than was last said.
    others: bool,
    /// Whether it last said that it plays any.
    told: bool,
}

impl Outbox {
    /// The nodes there are now. One that is gone lets go of its keys.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: BTreeSet<&str> = nodes.collect();
        let pile = &mut self.pile;
        self.speakers.retain(|node, speaker| {
            let stays = nodes.contains(node.as_str());
            if !stays {
                speaker.rest(0, pile);
            }
            stays
        });
        for node in nodes {
            self.speakers.entry(node.to_string()).or_default();
        }
        self.others = true;
        if !self.speakers.is_empty() {
            let more = ROOM.saturating_sub(self.pile.said.len());
            self.pile.said.reserve(more);
        }
    }

    /// This patch plays from here on in place of the one of `before`, which
    /// lets go of everything first and says nothing any more.
    pub fn follow(&mut self, before: &mut Outbox) {
        for speaker in before.speakers.values_mut() {
            speaker.turn(None, 0, &mut before.pile);
        }
        before.over = true;
        for said in before.said().drain(..) {
            self.pile.say(&said.to, 0, said.bytes);
        }
        (self.told, self.others) = (before.told, true);
    }

    /// Whether it has something to say, or may have in the next block.
    pub fn speaks(&self) -> bool {
        !self.speakers.is_empty() || !self.pile.said.is_empty()
    }

    /// The machines its nodes play, when they are others than it last said.
    pub fn wants(&mut self) -> Option<BTreeSet<String>> {
        if !std::mem::take(&mut self.others) || (self.speakers.is_empty() && !self.told) {
            return None;
        }
        self.told = !self.speakers.is_empty();
        let to = self.speakers.values().filter_map(|s| s.to.as_deref());
        Some(to.map(String::from).collect())
    }

    /// What was said since this was last emptied, in the order it is sent.
    pub fn said(&mut self) -> &mut Vec<Said> {
        self.pile.nth = 0;
        let said = &mut self.pile.said;
        said.sort_unstable_by_key(|said| (said.frame, said.nth));
        said
    }

    /// One block of the node: `notes`, `name`, `channel`, `program`, `map`,
    /// `bend`, `wheel`, `sustain` and `k1` to `k8`.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let Some(speaker) = self.speakers.get_mut(node) else {
            return;
        };
        if self.over || io.frames == 0 {
            return;
        }
        let pile = &mut self.pile;
        let value = |i: usize| step.ins.get(i).map_or(0.0, |input| io.value(input));
        let text = |i: usize| step.ins.get(i).map_or(&[][..], |input| &io.blob(input)[..]);

        let name = text(1).trim_ascii();
        let channel = value(2).round().clamp(0.0, 16.0) as u8;
        // One that is away is still the one it plays.
        let to = match name.is_empty() {
            true => None,
            false => match named(&self.names, name) {
                Some(n) => self.names.iter().find(|(at, _)| *at == n),
                None => None,
            }
            .map(|(_, name)| name.as_str())
            .or(speaker.to.as_deref()),
        };
        if to != speaker.to.as_deref() {
            let to = to.map(Arc::from);
            speaker.turn(to, channel, pile);
            self.others = true;
        } else if channel != speaker.channel {
            speaker.turn(speaker.to.clone(), channel, pile);
        }
        let Some(to) = speaker.to.clone() else {
            return;
        };
        let own = speaker.own();
        speaker.read_map(text(4));

        // The sound first, then how it is turned, then the notes.
        let program = value(3).round().clamp(0.0, 128.0) as u8;
        if program != speaker.program {
            speaker.program = program;
            if let Some(program) = program.checked_sub(1) {
                pile.say(&to, 0, [0xc0 | own, program, 0]);
            }
        }
        let seconds = io.frames as f32 / io.sample_rate;
        let seven = |place: f32| (place.clamp(0.0, 1.0) * 127.0).round() as u16;
        let fourteen = |place: f32| (place.clamp(0.0, 1.0) * 16384.0).round().min(16383.0) as u16;
        let bent = |c: u8, bend: u16| [0xe0 | c, (bend & 0x7f) as u8, (bend >> 7) as u8];
        let bend = fourteen(value(5) / 2.0 + 0.5);
        if speaker.bend.moves(bend, seconds) {
            pile.say(&to, 0, bent(own, bend));
        }
        for (sent, controller, now) in [
            (&mut speaker.wheel, 1, value(6)),
            (&mut speaker.sustain, SUSTAIN as u8, value(7)),
        ] {
            let now = seven(now);
            if sent.moves(now, seconds) {
                pile.say(&to, 0, [0xb0 | own, controller, now as u8]);
            }
        }
        for (k, (sent, mapped)) in speaker.knobs.iter_mut().zip(&speaker.map).enumerate() {
            let Some(mapped) = mapped else { continue };
            let c = mapped.channel.checked_sub(1).unwrap_or(own);
            let place = mapped.place(value(FIRST_KNOB + k));
            match mapped.follows {
                Follows::Control(controller) => {
                    let now = seven(place);
                    if sent.moves(now, seconds) {
                        pile.say(&to, 0, [0xb0 | c, controller, now as u8]);
                    }
                }
                Follows::Bend => {
                    let now = fourteen(place);
                    if sent.moves(now, seconds) {
                        pile.say(&to, 0, bent(c, now));
                    }
                }
                Follows::Key(_) => {}
            }
        }

        let Some(notes) = step.ins.first() else {
            return;
        };
        for event in io.events(notes) {
            let [first, second, _] = event.data;
            if first >> 28 != 0x4 {
                continue;
            }
            let c = match speaker.channel {
                0 => (first >> 16 & 0xf) as u8,
                _ => own,
            };
            let key = (first >> 8 & 0x7f) as u8;
            let (held, bit) = (&mut speaker.held[c as usize], 1u128 << key);
            let down = *held & bit != 0;
            match first >> 20 & 0xf {
                0x9 => {
                    // One key has one string: it is let go before it is
                    // struck again.
                    if down {
                        pile.say(&to, event.frame, [0x80 | c, key, 0]);
                    }
                    *held |= bit;
                    let velocity = ((second >> 16) as f32 / 65535.0 * 127.0).round();
                    let velocity = velocity.clamp(1.0, 127.0) as u8;
                    pile.say(&to, event.frame, [0x90 | c, key, velocity]);
                }
                0x8 if down => {
                    *held &= !bit;
                    pile.say(&to, event.frame, [0x80 | c, key, 0]);
                }
                _ => {}
            }
        }
    }
}
