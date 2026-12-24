//! Notes played live: what `keys.in` and `midi.in` nodes give a patch.
//!
//! Playing is not editing. A note that a client sends or a controller plays
//! is no op: it is not written to the patch file, not kept for undo and not
//! stamped for a merge. It waits in the [`Inbox`] with the frame of the
//! patch it is due at, and the node it is for gives it on that frame of the
//! block that holds the frame.
//!
//! An event list holds at most [`EVENTS_PER_BLOCK`] events a block. When
//! more notes are due for one source in one block, the rest wait for the
//! next block: a burst is spread out, never dropped. So are the note-offs
//! of a release, which may be more than the release itself: what a node
//! cannot give in one block it gives first in the next.

pub mod out;

use oj_core::{Event, Io, Slot, Step, EVENTS_PER_BLOCK};
use std::collections::{HashMap, VecDeque};

/// The most notes that may wait at once. One more is refused.
pub const MOST_WAITING: usize = 1 << 16;
/// The velocity of a note that is sent without one.
pub const VELOCITY: f32 = 0.8;
/// The controller numbers the host reads itself.
const WHEEL: usize = 1;
const SUSTAIN: usize = 64;
const SOUND_OFF: usize = 120;
const NOTES_OFF: usize = 123;

/// The rows of the computer's keyboard a `keys.in` gives on outputs of their
/// own, `row1` to `row3`, after its other outputs.
pub const ROWS: usize = 3;

/// The channel drum pads send on, 10 as devices print it.
const DRUMS: u8 = 9;

/// The outputs of `midi.in` that its `map` gives a control to, in the order
/// of its manifest: knobs, faders, pads and buttons. A map names only the
/// controls that are used, so a device may have more than these.
pub const MAPPED: [&str; 48] = [
    "k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "k10", "k11", "k12", "k13", "k14", "k15",
    "k16", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "p1", "p2", "p3", "p4", "p5", "p6",
    "p7", "p8", "p9", "p10", "p11", "p12", "p13", "p14", "p15", "p16", "b1", "b2", "b3", "b4",
    "b5", "b6", "b7", "b8",
];

/// How many of the [`MAPPED`], from the first, are knobs and faders, which go
/// through their values one by one. A pad and a button jump.
const DEGREES: usize = 24;

/// Whether an output of a kind is a control of a device that a hand moves:
/// a knob, a fader, a pad or a button a `midi.in` has in its map.
pub fn by_hand(kind: &str, output: &str) -> bool {
    kind == "midi.in" && MAPPED.contains(&output)
}

/// Whether an output of a kind is the pitch strip or the modulation wheel of
/// a keyboard, which is where the hand has it, whatever a song bends.
pub fn is_strip(kind: &str, output: &str) -> bool {
    matches!(kind, "midi.in" | "keys.in") && matches!(output, "bend" | "wheel")
}

/// What of a device a [`Mapped`] output follows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Follows {
    /// Controller `n`, 0 to 127.
    Control(u8),
    /// The velocity of key `n` while it is down, else 0.
    Key(u8),
    /// The pitch bend, which some mixers send for each motor fader.
    Bend,
}

/// What an endless knob sends for a step: every maker has one of these.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Steps {
    /// 1 is up and 127 is down (`r1`).
    Complement,
    /// 65 is up and 63 is down (`r2`).
    Offset,
    /// 1 is up and 65 is down (`r3`).
    Sign,
}

impl Steps {
    /// How far a message turns the knob, in steps.
    fn of(self, raw: u8) -> f32 {
        let raw = raw as i32;
        (match self {
            Steps::Complement if raw >= 64 => raw - 128,
            Steps::Offset => raw - 64,
            Steps::Sign if raw >= 64 => 64 - raw,
            _ => raw,
        }) as f32
    }
}

/// One entry of a `map`: `k1=74@2r1:200..8000x~440`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mapped {
    /// What it follows.
    pub follows: Follows,
    /// The other number the same control sends (`74|86`, `n36|44`): a device
    /// with two modes, or a second bank of pads, sends one or the other.
    pub or: Option<u8>,
    /// The channel it is heard on, 1 to 16, or 0 for every one (`@2`).
    pub channel: u8,
    /// Whether each press changes it from one end to the other (`t`), as a
    /// switch does.
    pub toggle: bool,
    /// For an endless knob, what it sends (`r1` to `r3`).
    pub steps: Option<Steps>,
    /// What it gives at its two ends (`:200..8000`): 0 and 1 without.
    pub low: f32,
    /// See `low`.
    pub high: f32,
    /// Whether it moves by ratio, as a pitch does (`x` after the range).
    pub ratio: bool,
    /// What it gives until it is first moved (`~440`): a value wired to a
    /// knob stays what it was until a hand turns the knob.
    pub start: Option<f32>,
}

/// The longest `map` a node keeps a copy of to see whether it changed.
const MAP_TEXT: usize = 2048;

impl Mapped {
    fn read(word: &str) -> Option<Mapped> {
        let number = |text: &str| text.parse::<f32>().ok().filter(|n| n.is_finite());
        let (word, start) = match word.split_once('~') {
            Some((word, start)) => (word, Some(number(start)?)),
            None => (word, None),
        };
        let (word, low, high, ratio) = match word.split_once(':') {
            Some((word, range)) => {
                let (range, ratio) = match range.strip_suffix('x') {
                    Some(range) => (range, true),
                    None => (range, false),
                };
                let (low, high) = range.split_once("..")?;
                (word, number(low)?, number(high)?, ratio)
            }
            None => (word, 0.0, 1.0, false),
        };
        let (word, steps) = match word.split_once('r') {
            Some((word, "1")) => (word, Some(Steps::Complement)),
            Some((word, "2")) => (word, Some(Steps::Offset)),
            Some((word, "3")) => (word, Some(Steps::Sign)),
            Some(_) => return None,
            None => (word, None),
        };
        let (word, toggle) = match word.strip_suffix('t') {
            Some(word) => (word, true),
            None => (word, false),
        };
        let digits = |text: &str| {
            let plain = !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
            text.parse::<u8>().ok().filter(|_| plain)
        };
        let (word, channel) = match word.split_once('@') {
            Some((word, c)) => (word, digits(c).filter(|c| (1..=16).contains(c))?),
            None => (word, 0),
        };
        let (word, or) = match word.split_once('|') {
            Some((word, or)) => (word, Some(digits(or).filter(|n| *n < 128)?)),
            None => (word, None),
        };
        let follows = match word.strip_prefix('n') {
            _ if word == "bend" => or.is_none().then_some(Follows::Bend)?,
            Some(key) => Follows::Key(digits(key).filter(|n| *n < 128)?),
            None => Follows::Control(digits(word).filter(|n| *n < 128)?),
        };
        Some(Mapped {
            follows,
            or,
            channel,
            toggle,
            steps,
            low,
            high,
            // A ratio needs two ends on the same side of 0.
            ratio: ratio && low * high > 0.0,
            start,
        })
    }

    /// What it gives at a place between its ends, 0 to 1.
    fn at(&self, place: f32) -> f32 {
        if self.ratio {
            self.low * libm::powf(self.high / self.low, place)
        } else {
            self.low + place * (self.high - self.low)
        }
    }

    /// The place that gives a value: what an endless knob turns from.
    fn place(&self, value: f32) -> f32 {
        let place = if self.ratio {
            libm::logf(value / self.low) / libm::logf(self.high / self.low)
        } else {
            (value - self.low) / (self.high - self.low)
        };
        if place.is_finite() {
            place.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// Whether what moved is its control, by either of its numbers.
    fn is(&self, moved: Follows) -> bool {
        let other = match self.follows {
            Follows::Control(_) => self.or.map(Follows::Control),
            Follows::Key(_) => self.or.map(Follows::Key),
            Follows::Bend => None,
        };
        self.follows == moved || other == Some(moved)
    }

    /// Whether it hears channel `c`, 0 to 15.
    fn hears(&self, c: u8) -> bool {
        self.channel == 0 || self.channel == c + 1
    }
}

/// An output of the map: its entry, and where it is now.
#[derive(Clone, Copy)]
struct Turned {
    mapped: Mapped,
    /// Where what it gives is between its two ends, once its control moved
    /// it.
    place: Option<f32>,
    /// Where the control itself stands, once it said so: a knob can be
    /// somewhere else than what it turns.
    stands: Option<f32>,
    /// Where it stood before that.
    stood: Option<f32>,
    /// Whether a hand moved it in this block.
    by_hand: bool,
    /// Whether something else than its control moved it last.
    put: bool,
    /// How often a pad or a button went down that its output has not shown.
    presses: u8,
    /// How hard it went down last.
    hit: f32,
    /// Whether its output showed it down in the block before.
    down: bool,
    /// Whether the map got it in this block: what its control says here was
    /// said before it was given this to do.
    fresh: bool,
}

impl Turned {
    /// What the output shows in this block of a pad or a button that is at
    /// `now`. It says one thing a block, so of one that went down and up
    /// again within a block, or up and down, nobody would hear: each press
    /// has a block of its own, and so has the gap before it.
    fn shows(&mut self, now: f32) -> f32 {
        if self.presses == 0 {
            self.down = self.stands.is_some_and(|v| pressed(self.mapped.follows, v));
            return now;
        }
        self.down = !self.down;
        if !self.down {
            return self.mapped.at(0.0);
        }
        self.presses -= 1;
        self.mapped.at(self.hit)
    }
}

/// Whether a control at `v` is down: a key however softly, a button or a
/// pedal from half way on.
fn pressed(follows: Follows, v: f32) -> bool {
    match follows {
        Follows::Key(_) => v > 0.0,
        _ => v >= 0.5,
    }
}

/// How far a knob may be from what it turns and still take it at once, in
/// parts of its way: hardly more than one of its steps.
const MEETS: f32 = 1.5 / 127.0;

/// Where `place` goes as the knob that turns it goes from `before` to `now`.
/// Far apart, nothing jumps: it goes with the hand by its own part of the way
/// that is left, so that both come to the end together and are one from there
/// on. Where the knob was is not known when it moves for the first time.
fn follow(place: f32, before: Option<f32>, now: f32) -> f32 {
    let Some(before) = before else {
        return if (place - now).abs() <= MEETS {
            now
        } else {
            place
        };
    };
    if (place - before).abs() <= MEETS {
        now
    } else if now > before {
        1.0 - (1.0 - place) * (1.0 - now) / (1.0 - before)
    } else if now < before {
        place * now / before
    } else {
        place
    }
}

/// The entries of a `midi.in` node's `map`: `<output>=<control>`, split by
/// spaces, commas or semicolons, such as `k1=74 k2=71@2 p1=n36` (see
/// [`Mapped`]). An entry that is not understood is left out; of two entries
/// for one output the last counts. Makes no memory.
pub fn read_map(text: &[u8]) -> [Option<Mapped>; MAPPED.len()] {
    let mut map = [None; MAPPED.len()];
    let Ok(text) = std::str::from_utf8(text) else {
        return map;
    };
    let split = |c: char| c.is_ascii_whitespace() || c == ',' || c == ';';
    for entry in text.split(split) {
        let Some((out, control)) = entry.split_once('=') else {
            continue;
        };
        let at = MAPPED.iter().position(|name| *name == out);
        if let (Some(at), Some(mapped)) = (at, Mapped::read(control)) {
            map[at] = Some(mapped);
        }
    }
    map
}

/// The keys, by channel, and whether the pedal, of a `midi.in` node's `does`: `<what>=<control>`,
/// split as a map is, such as `play=107 loop=n40@10`. What they do is for who
/// serves the patch; here such a key plays no note and the
/// pedal holds none. Makes no memory.
fn read_does(text: &[u8]) -> ([u128; 16], bool) {
    let mut keys = [0; 16];
    let mut pedal = false;
    let split = |c: char| c.is_ascii_whitespace() || c == ',' || c == ';';
    let words = std::str::from_utf8(text).unwrap_or("").split(split);
    for mapped in words.filter_map(|word| Mapped::read(word.split_once('=')?.1)) {
        pedal |= mapped.is(Follows::Control(SUSTAIN as u8));
        if let Follows::Key(key) = mapped.follows {
            for (c, keys) in keys.iter_mut().enumerate() {
                if mapped.hears(c as u8) {
                    *keys |= 1 << key | mapped.or.map_or(0, |key| 1 << key);
                }
            }
        }
    }
    (keys, pedal)
}

/// Words that name a port nobody plays from: one of a driver, or the one a
/// controller keeps for a program that draws on it or for its other sockets.
/// `src/midi/devices.ts` has the same.
const NOT_PLAYED: [&str; 8] = ["thru", "through", "din", "mcu", "hui", "alv", "daw", "ctrl"];

/// How many words of a port's name say that nobody plays from it.
fn not_played(name: &str) -> usize {
    let words = name.split(|c: char| !c.is_ascii_alphanumeric());
    let more = |word: &str| {
        // Windows calls a device's further ports `MIDIIN2 (<name>)`.
        let bytes = word.as_bytes();
        bytes.len() == 7
            && bytes[..6].eq_ignore_ascii_case(b"midiin")
            && matches!(bytes[6], b'2'..=b'9')
    };
    words
        .filter(|word| more(word) || NOT_PLAYED.iter().any(|not| word.eq_ignore_ascii_case(not)))
        .count()
}

/// The open input a `midi.in` node's `name` chooses: the one with that
/// name, letters' case aside, else one whose name holds it. A controller
/// often has several ports of nearly one name: of those the one that is
/// played from, and of several such the first listed.
/// Makes no memory, so it can run in a block.
pub fn named(names: &[(u16, String)], want: &[u8]) -> Option<u16> {
    let want = want.trim_ascii();
    let same = |name: &str| name.as_bytes().eq_ignore_ascii_case(want);
    let holds = |name: &str| {
        let name = name.as_bytes();
        want.len() <= name.len()
            && name
                .windows(want.len())
                .any(|part| part.eq_ignore_ascii_case(want))
    };
    let found = names.iter().find(|(_, name)| same(name));
    found
        .or_else(|| {
            let some = names.iter().filter(|(_, name)| holds(name));
            some.min_by_key(|(_, name)| not_played(name))
        })
        .map(|(device, _)| *device)
}

/// One thing played: a MIDI channel voice message, read into numbers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Play {
    /// A key starts. Channel 0 to 15, key 0 to 127, velocity 0 to 1.
    On(u8, u8, f32),
    /// A key stops.
    Off(u8, u8),
    /// The pitch bend of a channel, -1 to 1.
    Bend(u8, f32),
    /// A controller of a channel: its number and a value from 0 to 1.
    Control(u8, u8, f32),
    /// An output of the map, counted in [`MAPPED`], is put at a value, by a
    /// hand that is not on the device.
    Put(u8, f32),
    /// Keys stop on every channel: for a node, every key that is down on
    /// it (`off all`); for a device that went away, the keys it put down,
    /// on whichever nodes took them.
    Release,
}

impl Play {
    /// Read one MIDI 1.0 message. Anything that is not a note, a bend or a
    /// controller (clock, pressure, system messages) is `None`. A note-on
    /// with velocity 0 is a note-off, as MIDI says.
    pub fn from_midi(bytes: &[u8]) -> Option<Play> {
        let (&status, data) = bytes.split_first()?;
        let channel = status & 0x0f;
        let byte = |i: usize| data.get(i).copied().filter(|b| *b < 0x80);
        match status & 0xf0 {
            0x80 => Some(Play::Off(channel, byte(0)?)),
            0x90 => match byte(1)? {
                0 => Some(Play::Off(channel, byte(0)?)),
                v => Some(Play::On(channel, byte(0)?, v as f32 / 127.0)),
            },
            0xb0 => Some(Play::Control(channel, byte(0)?, byte(1)? as f32 / 127.0)),
            0xe0 => {
                let raw = (byte(0)? as i32 | (byte(1)? as i32) << 7) - 8192;
                Some(Play::Bend(channel, (raw as f32 / 8191.0).clamp(-1.0, 1.0)))
            }
            _ => None,
        }
    }

    /// The channel it is on, or `None` for one that is on every channel.
    fn channel(&self) -> Option<u8> {
        match *self {
            Play::On(c, ..) | Play::Off(c, _) | Play::Bend(c, _) | Play::Control(c, ..) => Some(c),
            Play::Put(..) | Play::Release => None,
        }
    }

    /// Whether it becomes an event on the `notes` output.
    fn is_note(&self) -> bool {
        matches!(self, Play::On(..) | Play::Off(..) | Play::Release)
    }

    /// As the end of a `note` request, or of a `played` line: `on 60 0.8
    /// channel=2`, `off 60`, `bend -0.5`, `cc 74 0.25`, `put k1 440`, `off
    /// all`.
    pub fn words(&self) -> String {
        let channel = |c: u8| match c {
            0 => String::new(),
            c => format!(" channel={}", c + 1),
        };
        match *self {
            Play::On(c, key, v) => format!("on {key} {v}{}", channel(c)),
            Play::Off(c, key) => format!("off {key}{}", channel(c)),
            Play::Bend(c, b) => format!("bend {b}{}", channel(c)),
            Play::Control(c, n, v) => format!("cc {n} {v}{}", channel(c)),
            Play::Put(i, v) => format!("put {} {v}", MAPPED[i as usize]),
            Play::Release => "off all".to_string(),
        }
    }

    /// Whether the clients of an engine are told of it: a key, the pedal and
    /// what a strip bends are what is played.
    pub fn is_told(&self) -> bool {
        match *self {
            Play::Control(_, n, _) => matches!(n as usize, SUSTAIN | WHEEL),
            Play::Put(..) => false,
            _ => true,
        }
    }

    /// A key that starts or stops as one event on frame 0, as a host gives
    /// a track a note to audition, or an instrument one played by hand;
    /// `None` for anything else.
    pub fn key_event(&self) -> Option<Event> {
        match *self {
            Play::On(c, key, v) => Some(voice(0, 0x9, c, key, v)),
            Play::Off(c, key) => Some(voice(0, 0x8, c, key, 0.0)),
            _ => None,
        }
    }
}

/// Why a `note` that is not a key starting or stopping is refused by a node
/// that is no keyboard: a track, or an instrument played by hand.
pub const KEYS_ONLY: &str = "only a keys.in or a midi.in takes this: here a key goes on or off, at once: on <key> [<velocity>], off <key>";

/// When a note is to be heard.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum When {
    /// As soon as it can be: the engine gives it the frame it is heard at,
    /// one latency after it arrived.
    Now,
    /// At this frame of the patch, counted from the moment it started.
    At(u64),
}

/// A `note` request, read: `note <node> on <key> [<velocity>] [channel=<1
/// to 16>] [at=<frame>]`, `note <node> off <key>|all`, `note <node> bend
/// <-1 to 1>`, `note <node> cc <controller> <0 to 1>`, `note <node> put
/// <output of its map> <value>`, or `note <node> midi <byte> <byte> [<byte>]`
/// with the bytes of one MIDI message in hex.
pub fn parse(words: &[&str]) -> Result<(String, Play, When), String> {
    parse_row(words).map(|(node, play, when, _)| (node, play, when))
}

/// [`parse`], with the row of the computer's keyboard the note was played
/// on, `row=<1 to 3>`, or 0 when it says none. A `keys.in` gives the notes
/// of a row on that row's output too (`row1` to `row3`).
pub fn parse_row(words: &[&str]) -> Result<(String, Play, When, u8), String> {
    let [node, what, rest @ ..] = words else {
        return Err("expected: note <node> on|off|bend|cc|put|midi ...".into());
    };
    let mut channel = 0u8;
    let mut row = 0u8;
    let mut when = When::Now;
    let mut plain = Vec::new();
    for word in rest {
        match word.split_once('=') {
            Some(("channel", c)) => {
                channel = c
                    .parse::<u8>()
                    .ok()
                    .filter(|c| (1..=16).contains(c))
                    .ok_or_else(|| format!("channel is 1 to 16, not '{c}'"))?
                    - 1;
            }
            Some(("row", r)) => {
                row = r
                    .parse::<u8>()
                    .ok()
                    .filter(|r| (1..=ROWS as u8).contains(r))
                    .ok_or_else(|| format!("row is 1 to {ROWS}, not '{r}'"))?;
            }
            Some(("at", f)) => {
                when = When::At(
                    f.parse()
                        .map_err(|_| format!("at is a frame of the patch, not '{f}'"))?,
                );
            }
            Some((other, _)) => {
                return Err(format!("unknown setting '{other}' (channel, row, at)"))
            }
            None => plain.push(*word),
        }
    }
    let number = |word: &str, low: f32, high: f32, name: &str| {
        word.parse::<f32>()
            .ok()
            .filter(|v| (low..=high).contains(v))
            .ok_or_else(|| format!("{name} is {low} to {high}, not '{word}'"))
    };
    let key = |word: &str| number(word, 0.0, 127.0, "a key").map(|k| k as u8);
    let play = match (*what, plain.as_slice()) {
        ("on", [k]) => Play::On(channel, key(k)?, VELOCITY),
        ("on", [k, v]) => match number(v, 0.0, 1.0, "a velocity")? {
            0.0 => Play::Off(channel, key(k)?),
            v => Play::On(channel, key(k)?, v),
        },
        ("off", ["all"]) => Play::Release,
        ("off", [k]) => Play::Off(channel, key(k)?),
        ("bend", [b]) => Play::Bend(channel, number(b, -1.0, 1.0, "a bend")?),
        ("cc", [n, v]) => Play::Control(
            channel,
            number(n, 0.0, 127.0, "a controller")? as u8,
            number(v, 0.0, 1.0, "a controller's value")?,
        ),
        ("put", [output, v]) => Play::Put(
            (MAPPED.iter().position(|name| name == output)).ok_or_else(|| {
                format!("a map has k1 to k16, f1 to f8, p1 to p16 and b1 to b8, not '{output}'")
            })? as u8,
            number(v, f32::MIN, f32::MAX, "a value")?,
        ),
        ("midi", bytes @ [_, ..]) if bytes.len() <= 3 => {
            let bytes = bytes
                .iter()
                .map(|b| u8::from_str_radix(b, 16))
                .collect::<Result<Vec<u8>, _>>()
                .map_err(|_| "midi takes the bytes of one message in hex, such as 90 3c 64")?;
            Play::from_midi(&bytes)
                .ok_or("that is not a note, a bend or a controller message".to_string())?
        }
        _ => {
            return Err(format!(
                "expected: note {node} on <key> [<velocity>], off <key>|all, bend <amount>, \
                 cc <controller> <value>, put <output> <value> or midi <bytes>"
            ))
        }
    };
    Ok((node.to_string(), play, when, row))
}

/// Who a note is for.
#[derive(Clone, Debug, PartialEq)]
pub enum To {
    /// One `keys.in` or `midi.in` node, by its id.
    Node(String),
    /// Every `midi.in` node that listens to this device, by the number the
    /// engine gave it when it was plugged in. A key-up, or the release of a
    /// device that went away, also reaches the nodes its keys went down on.
    Device(u16),
}

#[derive(Clone, Debug)]
struct Waiting {
    frame: u64,
    to: To,
    play: Play,
    /// Whether its frame was worked out from when it arrived, and not
    /// asked for with `at=`: such a frame moves when the clock does.
    arrived: bool,
    /// The row of the computer's keyboard it was played on, 1 to [`ROWS`],
    /// or 0 for none.
    row: u8,
}

/// What a note source holds between blocks: the keys that are down, which
/// device put each one down, and the controllers' values.
#[derive(Clone)]
struct Held {
    keys: [u128; 16],
    /// The keys that are down on each row output of a `keys.in`, by
    /// channel: a key comes up on the rows it went down on.
    rows: [[u128; 16]; ROWS],
    /// The keys that are down on no row, by channel. `keys` holds a key
    /// while it is down here or on a row, so letting go of all reaches it.
    plain: [u128; 16],
    /// The drum keys that are down on `pads` and not on `notes`: each comes
    /// up where it went down, whatever was wired since.
    pads: u128,
    /// The keys that a device put down, by its number. A key that comes up
    /// is let go here too, whoever played it.
    from: Vec<(u16, [u128; 16])>,
    bend: f32,
    controls: [f32; 128],
    /// The velocity of each key while it is down on any channel, else 0.
    velocity: [f32; 128],
    /// The controllers that were moved, as bits.
    moved: u128,
    /// Its `map` read, and a copy of the text it was read from, so that it
    /// is read again only when the text changed. A copy and not the text
    /// itself, which the block would then have to let go of.
    map: [Option<Turned>; MAPPED.len()],
    map_text: [u8; MAP_TEXT],
    map_len: usize,
    /// What it took but could not give in the block it was due: its
    /// `notes` output was full. It goes first in the next block.
    carry: Vec<Waiting>,
    /// Whether it is a `midi.in`, which takes the devices' notes.
    midi: bool,
    /// The device whose sustain pedal is down, if a device put it down.
    pedal: Option<u16>,
}

impl Default for Held {
    fn default() -> Held {
        Held {
            keys: [0; 16],
            rows: [[0; 16]; ROWS],
            plain: [0; 16],
            pads: 0,
            from: Vec::new(),
            bend: 0.0,
            controls: [0.0; 128],
            velocity: [0.0; 128],
            moved: 0,
            map: [None; MAPPED.len()],
            map_text: [0; MAP_TEXT],
            map_len: usize::MAX,
            carry: Vec::new(),
            midi: false,
            pedal: None,
        }
    }
}

impl Held {
    /// The keys `device` put down that are down still.
    fn from(&self, device: u16) -> [u128; 16] {
        let mut keys = [0; 16];
        if let Some((_, from)) = self.from.iter().find(|(d, _)| *d == device) {
            for (c, keys) in keys.iter_mut().enumerate() {
                *keys = from[c] & self.keys[c];
            }
        }
        keys
    }

    /// Whether `key` is down on channel `c`, put down by `device`, or by
    /// anyone for `None`, or will be once what is carried is given.
    fn holds(&self, device: Option<u16>, c: u8, key: u8) -> bool {
        let keys = match device {
            Some(d) => self.from(d)[c as usize],
            None => self.keys[c as usize],
        };
        keys >> key & 1 == 1
            || self.carry.iter().any(|w| {
                matches!(w.play, Play::On(on, k, _) if on == c && k == key)
                    && device.is_none_or(|d| w.to == To::Device(d))
            })
    }

    /// Whether `device` put a key or the pedal down that is down, or will
    /// be.
    fn holds_any(&self, device: u16) -> bool {
        self.pedal == Some(device)
            || self.from(device).iter().any(|k| *k != 0)
            || self
                .carry
                .iter()
                .any(|w| w.to == To::Device(device) && matches!(w.play, Play::On(..)))
    }

    fn down(&mut self, device: Option<u16>, c: u8, key: u8) {
        self.keys[c as usize] |= 1 << key;
        if let Some(d) = device {
            match self.from.iter_mut().find(|(at, _)| *at == d) {
                Some((_, keys)) => keys[c as usize] |= 1 << key,
                None => {
                    let mut keys = [0; 16];
                    keys[c as usize] = 1 << key;
                    self.from.push((d, keys));
                }
            }
        }
    }

    /// Let `key` on channel `c` go on `row`, or on every row and on none
    /// for 0. Gives the rows it let it go on, as bits (row 1 is bit 0), and
    /// whether it is down still: on another row, or on none.
    fn rows_up(&mut self, c: u8, key: u8, row: u8) -> (u8, bool) {
        let (c, bit) = (c as usize, 1u128 << key);
        if row == 0 {
            self.plain[c] &= !bit;
        }
        let mut rows = 0;
        let mut still = self.plain[c] & bit != 0;
        for (r, keys) in self.rows.iter_mut().enumerate() {
            if keys[c] & bit == 0 {
                continue;
            }
            if row == 0 || row as usize == r + 1 {
                keys[c] &= !bit;
                rows |= 1 << r;
            } else {
                still = true;
            }
        }
        (rows, still)
    }

    /// Let a drum key go on `pads`. Gives whether it was down there.
    fn pad_up(&mut self, c: u8, key: u8) -> bool {
        let down = c == DRUMS && self.pads >> key & 1 == 1;
        self.pads &= !((down as u128) << key);
        down
    }

    /// Take in a `map`: an entry that follows what it followed before, over
    /// the same range, stays where it is, wherever it was put, and a new one
    /// that says no start is where its controller stands.
    fn read_map(&mut self, text: &[u8]) {
        for (slot, new) in self.map.iter_mut().zip(read_map(text)) {
            let Some(mut new) = new else {
                *slot = None;
                continue;
            };
            let follows = |m: &Mapped| (m.follows, m.channel, m.toggle, m.steps);
            let range = |m: &Mapped| (m.low, m.high, m.ratio);
            let was = slot.filter(|old| follows(&old.mapped) == follows(&new));
            let stands = was.map_or_else(
                || {
                    let Follows::Control(n) = new.follows else {
                        return None;
                    };
                    let moved = |n: &u8| self.moved >> *n & 1 == 1;
                    let n = Some(n).filter(moved).or(new.or.filter(moved));
                    n.map(|n| self.controls[n as usize])
                },
                |was| was.stands,
            );
            let place = match was {
                Some(was) if new.start.is_none() || range(&was.mapped) == range(&new) => was.place,
                None if new.start.is_none() && new.steps.is_none() && !new.toggle => stands,
                _ => None,
            };
            // A map written down a moment ago says where a hand was, not where
            // it went since.
            let put = was.filter(|was| was.put && range(&was.mapped) == range(&new));
            if let Some(was) = put {
                new.start = was.mapped.start;
            }
            *slot = Some(Turned {
                mapped: new,
                place,
                stands,
                stood: was.and_then(|was| was.stood),
                by_hand: was.is_some_and(|was| was.by_hand),
                put: put.is_some(),
                presses: was.map_or(0, |was| was.presses),
                hit: was.map_or(0.0, |was| was.hit),
                down: was.is_some_and(|was| was.down),
                fresh: was.is_none(),
            });
        }
    }

    /// A controller moved to `v`, 0 to 1: the outputs that follow it move.
    /// A knob or a fader that stands somewhere else than what it turns takes
    /// it along bit by bit ([`follow`]); a pad and a button have it at once.
    fn turn(&mut self, c: u8, moved: Follows, v: f32) {
        for (i, slot) in self.map.iter_mut().enumerate() {
            let Some(slot) = slot else { continue };
            let mapped = &slot.mapped;
            if !mapped.is(moved) || !mapped.hears(c) {
                continue;
            }
            // A switch waits for the next press: to let go of it is none, and
            // neither is the hit that put the pad on it.
            let down = pressed(moved, v);
            if mapped.toggle && (!down || slot.fresh) {
                continue;
            }
            // A worn knob that trembles between two places is no hand.
            let trembles = i < DEGREES && mapped.steps.is_none() && slot.stood == Some(v);
            slot.by_hand |= !trembles;
            let before = slot.stands.replace(v);
            slot.stood = before;
            let again = down && !before.is_some_and(|v| pressed(moved, v));
            if again && i >= DEGREES && !mapped.toggle && mapped.steps.is_none() {
                (slot.presses, slot.hit) = (slot.presses.saturating_add(1), v);
            }
            let from = slot.place.or(mapped.start.map(|start| mapped.place(start)));
            let to = match (mapped.steps, from) {
                _ if mapped.toggle => (from.unwrap_or(0.0) < 0.5) as u8 as f32,
                (Some(steps), _) => {
                    let step = steps.of((v * 127.0).round() as u8) / 127.0;
                    (from.unwrap_or(0.0) + step).clamp(0.0, 1.0)
                }
                (None, Some(from)) if i < DEGREES => follow(from, before, v),
                _ => v,
            };
            // What did not move keeps the very value it was given.
            if from != Some(to) {
                slot.place = Some(to);
                slot.put = false;
            }
        }
    }

    /// Something else than its control put the output `i` of the map at
    /// `value`: a hand on the screen, or a lane of the song. Its control takes
    /// it on from there.
    fn put(&mut self, i: usize, value: f32, by_hand: bool) {
        if let Some(Some(slot)) = self.map.get_mut(i) {
            slot.mapped.start = Some(value);
            slot.place = None;
            slot.by_hand |= by_hand;
            slot.put = true;
        }
    }

    /// What an entry of the map gives now.
    fn gives(&self, Turned { mapped, place, .. }: &Turned) -> f32 {
        let place = match mapped.follows {
            Follows::Key(key) if !mapped.toggle => {
                let down = |key: &u8| {
                    (0..16).any(|c| mapped.hears(c as u8) && self.keys[c] >> *key & 1 == 1)
                };
                let key = Some(key).filter(down).or(mapped.or.filter(down));
                Some(key.map_or(0.0, |key| self.velocity[key as usize]))
            }
            _ => *place,
        };
        match place {
            Some(place) => mapped.at(place),
            None => mapped.start.unwrap_or(mapped.low),
        }
    }

    /// What the output `i` of the map shows in this block.
    fn shows(&mut self, i: usize) -> f32 {
        let Some(now) = self.map[i].as_ref().map(|slot| self.gives(slot)) else {
            return 0.0;
        };
        self.map[i].as_mut().map_or(now, |slot| slot.shows(now))
    }

    /// Let go of the keys in `keys` on channel `c`, whoever put them down.
    fn up(&mut self, c: u8, keys: u128) {
        self.keys[c as usize] &= !keys;
        for (_, from) in &mut self.from {
            from[c as usize] &= !keys;
        }
        self.from.retain(|(_, from)| from.iter().any(|k| *k != 0));
    }
}

/// What the inbox has done, for the `notes` request.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Counts {
    /// Notes and controls given to nodes.
    pub taken: u64,
    /// Of those, how many came after the block that holds their frame was
    /// made, and were given on the first frame of the next.
    pub late: u64,
    /// The latest one, in frames.
    pub most_late: u64,
    /// Waiting now.
    pub waiting: usize,
}

/// Which kind of note source a node is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Source {
    /// `keys.in`: notes a client sends.
    Keys,
    /// `midi.in`: notes from devices, and from clients.
    Midi,
}

/// Notes waiting for their block, and what each note source holds.
#[derive(Default)]
pub struct Inbox {
    /// In frame order; notes with the same frame in the order they came.
    waiting: VecDeque<Waiting>,
    /// The ones due in the block being made.
    due: Vec<Waiting>,
    /// The first frame of that block.
    start: u64,
    held: HashMap<String, Held>,
    /// The devices in the order `oj devices` lists them, by their numbers.
    pub listed: Vec<u16>,
    /// The open devices' names, by their numbers, in the order listed: what
    /// a `midi.in` node's `name` is looked for in.
    pub names: Vec<(u16, String)>,
    counts: Counts,
    /// The controls a hand moved in this block, by the value each gives.
    turned: Vec<u32>,
    /// Those something else moved since they last gave theirs, and where to.
    left: Vec<(u32, f32)>,
}

impl Inbox {
    /// Whether a hand moved the control that gives the value `v` of the
    /// program in this block, once its node ran.
    pub fn turned(&self, v: u32) -> bool {
        self.turned.contains(&v)
    }

    /// What the control that gives the value `v` turns is at `value` now, by
    /// something else than a hand: it gives that from the next block on, and
    /// takes it on from there.
    pub fn leave_at(&mut self, v: u32, value: f32) {
        match self.left.iter().position(|(left, _)| *left == v) {
            Some(at) => self.left[at].1 = value,
            // No more than there are controls.
            None if self.left.len() < self.left.capacity() => self.left.push((v, value)),
            None => {}
        }
    }

    /// Whether a key or the pedal is down anywhere.
    pub fn any_held(&self) -> bool {
        (self.held.values()).any(|held| {
            let pedal = held.pedal.is_some() || held.controls[SUSTAIN] >= 0.5;
            pedal || !held.carry.is_empty() || held.keys.iter().any(|k| *k != 0)
        })
    }

    /// Put a note in line for the frame it is due at, which was asked for.
    /// Refused when too many are waiting already.
    pub fn put(&mut self, frame: u64, to: To, play: Play) -> Result<(), String> {
        self.put_as(frame, to, play, false, 0)
    }

    /// Put a note in line for the frame it is due at, which was worked out
    /// from when it arrived: [`Inbox::rebase`] moves it.
    pub fn put_arrived(&mut self, frame: u64, to: To, play: Play) -> Result<(), String> {
        self.put_as(frame, to, play, true, 0)
    }

    /// [`Inbox::put`] or [`Inbox::put_arrived`] (`arrived`) for a note
    /// played on a row of the computer's keyboard, 1 to [`ROWS`] (0 for
    /// none): a `keys.in` gives it on that row's output too.
    pub fn put_row(
        &mut self,
        frame: u64,
        to: To,
        play: Play,
        row: u8,
        arrived: bool,
    ) -> Result<(), String> {
        self.put_as(frame, to, play, arrived, row.min(ROWS as u8))
    }

    fn put_as(
        &mut self,
        frame: u64,
        to: To,
        play: Play,
        arrived: bool,
        row: u8,
    ) -> Result<(), String> {
        if self.waiting.len() >= MOST_WAITING {
            return Err(format!(
                "{MOST_WAITING} notes are waiting already: this one was not taken"
            ));
        }
        self.insert(Waiting {
            frame,
            to,
            play,
            arrived,
            row,
        });
        Ok(())
    }

    /// Put in line a note that lets go: the release of a device that went
    /// away, or a key-up for a client that left. It is never refused, as
    /// nobody is left to ask again; there are no more of these than keys
    /// that went down. `arrived` as for [`Inbox::put_arrived`].
    pub fn let_go(&mut self, frame: u64, to: To, play: Play, arrived: bool) {
        self.insert(Waiting {
            frame,
            to,
            play,
            arrived,
            row: 0,
        });
    }

    fn insert(&mut self, waiting: Waiting) {
        // Mostly the last place; a note sent with a frame of its own may
        // belong further in.
        let at = self.waiting.partition_point(|w| w.frame <= waiting.frame);
        self.waiting.insert(at, waiting);
    }

    /// The clock skipped `by` frames that were never made, after the engine
    /// was held up: a note whose frame was worked out from when it arrived
    /// is moved back by as much, so that it is not that much later than it
    /// would have been. A note asked for at a frame keeps it.
    pub fn rebase(&mut self, by: u64) {
        for waiting in self.waiting.iter_mut().filter(|w| w.arrived) {
            waiting.frame = waiting.frame.saturating_sub(by);
        }
        self.waiting.make_contiguous().sort_by_key(|w| w.frame);
    }

    /// The frame of the last note-on waiting for `node` on channel `c` and
    /// `key`, if one is.
    pub fn last_on(&self, node: &str, c: u8, key: u8) -> Option<u64> {
        let on = |w: &&Waiting| {
            matches!(&w.to, To::Node(to) if to == node)
                && matches!(w.play, Play::On(on, k, _) if on == c && k == key)
        };
        self.waiting.iter().rev().find(on).map(|w| w.frame)
    }

    /// The node ids of every note source the program runs. A node that is
    /// new starts with nothing held; one that is gone lets go of what it
    /// held, and the notes waiting for it are dropped, so that a node of
    /// the same name put in later does not play them.
    pub fn prepare<'a>(&mut self, sources: impl Iterator<Item = &'a str>) {
        let sources: Vec<&str> = sources.collect();
        self.held.retain(|node, _| sources.contains(&node.as_str()));
        self.waiting.retain(|w| match &w.to {
            To::Node(node) => sources.contains(&node.as_str()),
            To::Device(_) => true,
        });
        for node in sources {
            self.held.entry(node.to_string()).or_default();
        }
        // The values are another program's now.
        let controls = self.held.len() * MAPPED.len();
        self.turned = Vec::with_capacity(controls);
        self.left = Vec::with_capacity(controls);
    }

    /// Start the block of `frames` frames from frame `start`: take out what
    /// is due in it, at most [`EVENTS_PER_BLOCK`] notes for each node and
    /// for the devices together. The rest waits for the next block, in the
    /// order it came, so that a note-off never overtakes its note-on. A
    /// node that still has notes to give from the block before takes none
    /// that are new, and while a `midi.in` has, no device's are taken.
    pub fn begin(&mut self, start: u64, frames: usize) {
        self.start = start;
        self.turned.clear();
        let end = start + frames as u64;
        // Only the front of the line can be due.
        let due = self.waiting.partition_point(|w| w.frame < end);
        if due == 0 {
            return;
        }
        let held = &self.held;
        let carrying = |to: &To| match to {
            To::Node(node) => held.get(node).is_some_and(|h| !h.carry.is_empty()),
            To::Device(_) => held.values().any(|h| h.midi && !h.carry.is_empty()),
        };
        let mut counts: Vec<(To, usize)> = Vec::new();
        let mut later: Vec<Waiting> = Vec::new();
        for waiting in self.waiting.drain(..due) {
            let source = match &waiting.to {
                To::Device(_) => To::Device(u16::MAX),
                other => other.clone(),
            };
            let at = match counts.iter().position(|(to, _)| *to == source) {
                Some(at) => at,
                None => {
                    let full = if carrying(&source) {
                        EVENTS_PER_BLOCK
                    } else {
                        0
                    };
                    counts.push((source, full));
                    counts.len() - 1
                }
            };
            // A source that is full holds back everything after it too.
            if counts[at].1 >= EVENTS_PER_BLOCK {
                later.push(waiting);
                continue;
            }
            counts[at].1 += waiting.play.is_note() as usize;
            if counts[at].1 > EVENTS_PER_BLOCK {
                counts[at].1 = EVENTS_PER_BLOCK;
                later.push(waiting);
                continue;
            }
            self.due.push(waiting);
        }
        // What is held back goes first in the next block, as late as it is.
        for (i, waiting) in later.into_iter().enumerate() {
            self.waiting.insert(i, waiting);
        }
    }

    /// The block is made: what was due is gone.
    pub fn end(&mut self) {
        self.due.clear();
    }

    /// Run one note source node: give the notes due for it on their frames,
    /// and its controllers' values on its value outputs.
    ///
    /// Inputs: `midi.in` has `device`, `channel`, `cc`, `name`, `map` and `does`;
    /// `keys.in` has `channel` and `cc`. Outputs: `notes`, `bend`, `wheel`,
    /// `sustain` and `control`, and on `midi.in` the [`MAPPED`] outputs and
    /// `pads`, which takes the notes of channel 10 from `notes` while it is wired, on
    /// `keys.in` the rows: `row1` to `row3`, the notes played on each row of
    /// the computer's keyboard (`row=`), which `notes` gives too.
    pub fn run(&mut self, node: &str, source: Source, step: &Step, io: &mut Io<'_>) {
        let skip = (source == Source::Midi) as usize;
        let value = |i: usize| step.ins.get(i).map_or(0.0, |input| io.value(input));
        let text = |i: usize| step.ins.get(i).map_or(&[][..], |input| &io.blob(input)[..]);
        let number = match source {
            Source::Midi => value(0).round() as usize,
            Source::Keys => 0,
        };
        let channel = value(skip).round() as u8;
        let cc = (value(skip + 1).round() as usize).min(127);
        // A name chooses the device whatever number it has now; with none
        // the number does, and 0 takes every device.
        let name = match source {
            Source::Midi => text(3),
            Source::Keys => &[][..],
        };
        let device = match number {
            _ if !name.trim_ascii().is_empty() => Some(named(&self.names, name)),
            0 => None,
            n => Some(self.listed.get(n - 1).copied()),
        };
        let Some(held) = self.held.get_mut(node) else {
            return;
        };
        held.midi = source == Source::Midi;
        if source == Source::Midi {
            let map = text(4);
            // A text longer than the copy is read every block.
            let same = held.map_len == map.len() && held.map_text.get(..map.len()) == Some(map);
            if !same {
                held.read_map(map);
                let kept = map.len().min(MAP_TEXT);
                held.map_text[..kept].copy_from_slice(&map[..kept]);
                held.map_len = if kept == map.len() { kept } else { usize::MAX };
            }
            for (i, slot) in step.outs.iter().skip(5).enumerate() {
                let at = |(v, _): &(u32, f32)| *slot == Slot::Value(*v);
                if let Some(at) = self.left.iter().position(at) {
                    held.put(i, self.left.swap_remove(at).1, false);
                }
            }
        }
        let notes = step.outs.first().copied();
        // The pads of a device are one more, behind the rows.
        let mut rows = [None; ROWS + 1];
        match source {
            Source::Keys => {
                for (r, slot) in rows.iter_mut().take(ROWS).enumerate() {
                    *slot = step.outs.get(5 + r).copied();
                }
            }
            Source::Midi => rows[ROWS] = step.outs.get(5 + MAPPED.len()).copied(),
        }
        // A pad that is wired to something of its own, such as the button that
        // records, does that and plays no note, and so does any key in `does`.
        let mut jobs = [0u128; 16];
        let mut pedal = false;
        if source == Source::Midi {
            (jobs, pedal) = read_does(text(5));
            let taken = held.map.iter().zip(step.taken.iter().skip(5));
            for Turned { mapped, .. } in taken
                .filter(|(_, t)| **t)
                .filter_map(|(slot, _)| slot.as_ref())
            {
                if let (Follows::Key(key), true) = (mapped.follows, mapped.hears(DRUMS)) {
                    jobs[DRUMS as usize] |= 1 << key | mapped.or.map_or(0, |key| 1 << key);
                }
            }
        }
        let mut give = Give {
            held,
            room: EVENTS_PER_BLOCK,
            start: self.start,
            counts: &mut self.counts,
            pads: source == Source::Midi && step.taken.get(5 + MAPPED.len()) == Some(&true),
            jobs,
        };
        // `on_notes`: whether it goes on `notes` too, which hears every row.
        let mut emit = |event: Event, on_notes: bool, on_rows: u8| {
            if let Some(slot) = notes.filter(|_| on_notes) {
                io.emit(slot, event);
            }
            for (r, slot) in rows.iter().enumerate() {
                if let Some(slot) = slot.filter(|_| on_rows >> r & 1 == 1) {
                    io.emit(slot, event);
                }
            }
        };
        // What could not be given in the block before goes first.
        for waiting in std::mem::take(&mut give.held.carry) {
            give.give(waiting, &mut emit);
        }
        for waiting in &self.due {
            let held = &*give.held;
            let from = match waiting.to {
                To::Device(d) => Some(d),
                To::Node(_) => None,
            };
            let chosen = match &waiting.to {
                To::Node(to) => to == node,
                To::Device(d) => source == Source::Midi && device.is_none_or(|n| n == Some(*d)),
            };
            let heard = waiting
                .play
                .channel()
                .is_none_or(|c| channel == 0 || c + 1 == channel);
            // A key comes up on the node it went down on, even when the
            // device list, the device or the channel the node hears changed
            // since: else its voice would sound on.
            let ending = match (&waiting.to, waiting.play) {
                (To::Node(to), _) if to != node => false,
                (_, Play::Off(c, key)) => held.holds(from, c, key),
                (To::Device(d), Play::Release) => held.holds_any(*d),
                _ => false,
            };
            if chosen && heard || ending {
                give.give(waiting.clone(), &mut emit);
            }
        }
        let held = give.held;
        let outs = &step.outs;
        let sustain = (held.controls[SUSTAIN] >= 0.5 && !pedal) as u8 as f32;
        let values = [held.bend, held.controls[WHEEL], sustain, held.controls[cc]];
        for (slot, value) in outs.iter().skip(1).zip(values) {
            io.set_value(*slot, value);
        }
        if source == Source::Midi {
            for (i, slot) in outs.iter().skip(5).take(MAPPED.len()).enumerate() {
                io.set_value(*slot, held.shows(i));
            }
            for (slot, mapped) in outs.iter().skip(5).zip(&mut held.map) {
                let moved = (mapped.as_mut()).is_some_and(|m| {
                    m.fresh = false;
                    std::mem::take(&mut m.by_hand)
                });
                if let (Slot::Value(v), true) = (*slot, moved) {
                    self.turned.push(v);
                }
            }
        }
    }

    /// What the inbox has done so far.
    pub fn counts(&self) -> Counts {
        let carried: usize = self.held.values().map(|h| h.carry.len()).sum();
        Counts {
            waiting: self.waiting.len() + carried,
            ..self.counts
        }
    }
}

/// One node's notes being given in one block: what it holds, and room for
/// how many more events its `notes` output has.
struct Give<'a> {
    held: &'a mut Held,
    room: usize,
    start: u64,
    counts: &'a mut Counts,
    /// Whether `pads` leads anywhere.
    pads: bool,
    /// The keys that do something else than play, by channel.
    jobs: [u128; 16],
}

impl Give<'_> {
    /// Give one note the node took, or carry it to the next block when the
    /// output is full. A release gives a note-off for each key it lets go:
    /// those that do not fit are carried as note-offs of their own. Once
    /// one is carried, everything after it is too, so the order holds.
    fn give(&mut self, waiting: Waiting, emit: &mut impl FnMut(Event, bool, u8)) {
        let held = &mut *self.held;
        let full = self.room == 0 && waiting.play.is_note();
        if !held.carry.is_empty() || full {
            held.carry.push(waiting);
            return;
        }
        let late = self.start.saturating_sub(waiting.frame);
        self.counts.taken += 1;
        if late > 0 {
            self.counts.late += 1;
            self.counts.most_late = self.counts.most_late.max(late);
        }
        let frame = waiting.frame.saturating_sub(self.start) as usize;
        let from = match waiting.to {
            To::Device(d) => Some(d),
            To::Node(_) => None,
        };
        let mut released = [0u128; 16];
        match waiting.play {
            Play::On(c, key, velocity) => {
                self.room -= 1;
                // `notes` hears a key once while rows share it: it hears
                // its end once too, when the last of them lets go.
                let bit = 1u128 << key;
                let on_row = held.rows.iter().any(|keys| keys[c as usize] & bit != 0);
                let on_plain = held.plain[c as usize] & bit != 0;
                // Struck again while it is down, a pad stays where it went down.
                let was_pad = c == DRUMS && held.pads & bit != 0;
                let again = on_row || waiting.row != 0 && on_plain;
                held.down(from, c, key);
                held.velocity[key as usize] = velocity;
                held.turn(c, Follows::Key(key), velocity);
                let mut rows = 0;
                match held.rows.get_mut((waiting.row as usize).wrapping_sub(1)) {
                    Some(keys) => {
                        keys[c as usize] |= 1 << key;
                        rows = 1 << (waiting.row - 1);
                    }
                    None => held.plain[c as usize] |= 1 << key,
                }
                let job = self.jobs[c as usize] & bit != 0;
                let pad = match on_plain {
                    true => was_pad,
                    false => self.pads && c == DRUMS && !job,
                };
                held.pads |= (pad as u128) << key;
                let on = voice(frame, 0x9, c, key, velocity);
                emit(on, !again && !pad && !job, rows | (pad as u8) << ROWS);
            }
            Play::Off(c, key) => {
                self.room -= 1;
                // A key another row, or none, holds still sounds on `notes`:
                // only this row lets it go.
                let (rows, still) = held.rows_up(c, key, waiting.row);
                if !still {
                    held.up(c, 1 << key);
                    held.velocity[key as usize] = 0.0;
                    held.turn(c, Follows::Key(key), 0.0);
                }
                let pad = held.pad_up(c, key);
                let off = voice(frame, 0x8, c, key, 0.0);
                emit(off, !still && !pad, rows | (pad as u8) << ROWS);
            }
            Play::Bend(c, amount) => {
                held.bend = amount;
                held.turn(c, Follows::Bend, (amount + 1.0) / 2.0);
            }
            Play::Control(c, number, v) => {
                held.controls[number as usize] = v;
                held.moved |= 1 << number;
                held.turn(c, Follows::Control(number), v);
                if number as usize == SUSTAIN {
                    held.pedal = from.filter(|_| v >= 0.5);
                }
                if matches!(number as usize, SOUND_OFF | NOTES_OFF) {
                    released[c as usize] = held.keys[c as usize];
                }
            }
            Play::Put(i, value) => held.put(i as usize, value, true),
            // A device that went away lets go of the keys it put down; a
            // client's `off all` of every key.
            Play::Release => {
                // The pedal of a device that went away comes up with it, and
                // with every key any pedal does.
                if from.is_none() || held.pedal == from {
                    held.controls[SUSTAIN] = 0.0;
                    held.pedal = None;
                }
                released = match from {
                    Some(d) => held.from(d),
                    None => held.keys,
                };
            }
        }
        // Only the keys let go are looked at: a note that lets none go costs
        // nothing here, so a burst of them does not slow the block.
        for (c, mut keys) in released.into_iter().enumerate() {
            let c = c as u8;
            while keys != 0 {
                let key = keys.trailing_zeros() as u8;
                keys &= keys - 1;
                if self.room == 0 {
                    let play = Play::Off(c, key);
                    let to = waiting.to.clone();
                    // Letting go of all lets go of every row, carried or not.
                    held.carry.push(Waiting {
                        play,
                        to,
                        row: 0,
                        ..waiting
                    });
                    continue;
                }
                self.room -= 1;
                held.up(c, 1 << key);
                held.velocity[key as usize] = 0.0;
                let (rows, _) = held.rows_up(c, key, 0);
                let pad = held.pad_up(c, key);
                let off = voice(frame, 0x8, c, key, 0.0);
                emit(off, !pad, rows | (pad as u8) << ROWS);
            }
        }
    }
}

/// A `note` event: a MIDI 2.0 channel voice message, as the kinds read it.
pub fn voice(frame: usize, status: u32, channel: u8, key: u8, velocity: f32) -> Event {
    let first =
        0x4000_0000 | status << 20 | (channel as u32 & 0xf) << 16 | (key as u32 & 0x7f) << 8;
    let second = ((velocity.clamp(0.0, 1.0) * 65535.0 + 0.5) as u32) << 16;
    Event {
        frame: frame as u32,
        data: [first, second, 0],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_key_on_or_off_is_one_event_for_a_track() {
        let on = Play::On(2, 60, 0.5).key_event().unwrap();
        assert_eq!(on.frame, 0);
        assert_eq!(on.data, voice(0, 0x9, 2, 60, 0.5).data);
        assert_eq!(
            Play::Off(0, 60).key_event().unwrap().data,
            voice(0, 0x8, 0, 60, 0.0).data
        );
        assert!(Play::Bend(0, 0.5).key_event().is_none());
        assert!(Play::Release.key_event().is_none());
    }

    #[test]
    fn requests_and_midi_bytes_are_read_into_the_same_notes() {
        let read = |line: &str| parse(&line.split_whitespace().collect::<Vec<_>>());
        assert_eq!(
            read("keys on 60").unwrap(),
            ("keys".into(), Play::On(0, 60, VELOCITY), When::Now)
        );
        assert_eq!(
            read("keys on 61 0.5 channel=3 at=4800").unwrap(),
            ("keys".into(), Play::On(2, 61, 0.5), When::At(4800))
        );
        assert_eq!(read("k on 62 0").unwrap().1, Play::Off(0, 62));
        assert_eq!(read("k off all").unwrap().1, Play::Release);
        assert_eq!(read("k bend -0.5").unwrap().1, Play::Bend(0, -0.5));
        assert_eq!(read("k cc 74 0.25").unwrap().1, Play::Control(0, 74, 0.25));
        assert_eq!(read("k midi 91 3c 7f").unwrap().1, Play::On(1, 60, 1.0));
        assert_eq!(read("k midi 90 3c 00").unwrap().1, Play::Off(0, 60));
        assert_eq!(read("k midi e0 00 40").unwrap().1, Play::Bend(0, 0.0));
        assert_eq!(read("k midi e0 7f 7f").unwrap().1, Play::Bend(0, 1.0));
        for wrong in [
            "k on 128",
            "k on 60 2",
            "k on 60 channel=17",
            "k on 60 at=soon",
            "k midi f8",
            "k midi zz",
            "k hum 3",
            "k",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
        // What is said back reads as the same note.
        for play in [
            Play::On(4, 64, 0.5),
            Play::Off(0, 1),
            Play::Control(9, 7, 1.0),
        ] {
            let line = format!("k {}", play.words());
            assert_eq!(read(&line).unwrap().1, play, "{line}");
        }
        // A row of the computer's keyboard rides along; `parse` leaves it out.
        let row = |line: &str| parse_row(&line.split_whitespace().collect::<Vec<_>>());
        assert_eq!(row("k on 60 row=2").unwrap().3, 2);
        assert_eq!(row("k off 60 row=3").unwrap().3, 3);
        assert_eq!(row("k on 60").unwrap().3, 0);
        assert_eq!(read("k on 60 row=1").unwrap().1, Play::On(0, 60, VELOCITY));
        for wrong in ["k on 60 row=0", "k on 60 row=4", "k on 60 row=top"] {
            assert!(row(wrong).is_err(), "{wrong}");
        }
        assert_eq!(
            Play::from_midi(&[0xd0, 0x40]),
            None,
            "pressure is not played"
        );
    }

    #[test]
    fn a_pedal_that_a_client_holds_is_held_as_one_of_a_device_is() {
        let mut inbox = Inbox::default();
        inbox.prepare(["keys"].into_iter());
        assert!(!inbox.any_held());
        for (value, held) in [(1.0, true), (0.0, false)] {
            for keys in inbox.held.values_mut() {
                keys.controls[SUSTAIN] = value;
            }
            assert_eq!(inbox.any_held(), held);
        }
    }

    #[test]
    fn a_burst_is_spread_over_blocks_in_order_and_nothing_is_dropped() {
        let mut inbox = Inbox::default();
        inbox.prepare(["keys"].into_iter());
        for i in 0..1000u32 {
            let play = match i % 2 {
                0 => Play::On(0, (i / 2 % 128) as u8, 1.0),
                _ => Play::Off(0, (i / 2 % 128) as u8),
            };
            inbox.put(100, To::Node("keys".into()), play).unwrap();
        }
        let mut seen = Vec::new();
        let mut start = 64;
        while inbox.counts().waiting > 0 || !inbox.due.is_empty() {
            inbox.begin(start, 64);
            let notes: Vec<Play> = inbox.due.iter().map(|w| w.play).collect();
            assert!(
                notes.len() <= EVENTS_PER_BLOCK,
                "{} in one block",
                notes.len()
            );
            seen.extend(notes);
            inbox.end();
            start += 64;
            assert!(start < 64 * 100, "the line never empties");
        }
        assert_eq!(seen.len(), 1000);
        // Every note-on comes before its note-off, in the order sent.
        for (i, play) in seen.iter().enumerate() {
            let key = (i / 2 % 128) as u8;
            let want = if i % 2 == 0 {
                Play::On(0, key, 1.0)
            } else {
                Play::Off(0, key)
            };
            assert_eq!(*play, want, "{i}");
        }
    }

    #[test]
    fn a_release_is_taken_when_the_line_is_full_and_nothing_else_is() {
        let mut inbox = Inbox::default();
        for i in 0..MOST_WAITING {
            let to = To::Node("keys".into());
            inbox.put(i as u64, to, Play::On(0, 1, 1.0)).unwrap();
        }
        let to = To::Node("keys".into());
        assert!(inbox.put(0, to.clone(), Play::On(0, 2, 1.0)).is_err());
        // Letting go is never refused: a device that went away or a client
        // that left cannot ask again.
        inbox.let_go(0, To::Device(3), Play::Release, true);
        inbox.let_go(0, to, Play::Off(0, 1), true);
        assert_eq!(inbox.counts().waiting, MOST_WAITING + 2);
    }

    #[test]
    fn notes_for_a_node_that_went_away_are_not_played_on_a_new_one() {
        let mut inbox = Inbox::default();
        inbox.prepare(["keys"].into_iter());
        inbox
            .put(1000, To::Node("keys".into()), Play::On(0, 1, 1.0))
            .unwrap();
        inbox.put(1000, To::Device(2), Play::On(0, 1, 1.0)).unwrap();
        // An edit takes `keys` out, and another puts a new `keys` in.
        inbox.prepare(["other"].into_iter());
        inbox.prepare(["keys", "other"].into_iter());
        inbox.begin(1000, 64);
        let due: Vec<&To> = inbox.due.iter().map(|w| &w.to).collect();
        assert_eq!(due, [&To::Device(2)]);
    }

    #[test]
    fn a_note_that_arrived_moves_with_the_clock_and_one_asked_for_at_a_frame_does_not() {
        let mut inbox = Inbox::default();
        let keys = || To::Node("keys".into());
        inbox.put(70_000, keys(), Play::On(0, 1, 1.0)).unwrap();
        inbox
            .put_arrived(96_000, keys(), Play::On(0, 2, 1.0))
            .unwrap();
        inbox.let_go(96_010, keys(), Play::Off(0, 2), true);
        // The engine was held up from frame 48000 until the clock said
        // 96000, and the clock skipped what was not made.
        inbox.rebase(96_000 - 48_064);
        let frames: Vec<u64> = inbox.waiting.iter().map(|w| w.frame).collect();
        assert_eq!(frames, [48_064, 48_074, 70_000]);
    }

    #[test]
    fn a_note_waits_for_the_block_that_holds_its_frame() {
        let mut inbox = Inbox::default();
        inbox
            .put(200, To::Node("a".into()), Play::On(0, 1, 1.0))
            .unwrap();
        inbox
            .put(10, To::Node("a".into()), Play::On(0, 2, 1.0))
            .unwrap();
        inbox.put(130, To::Device(3), Play::Off(0, 1)).unwrap();
        inbox.begin(64, 64);
        assert_eq!(inbox.due.len(), 1, "only the late one is due");
        assert_eq!(inbox.due[0].frame, 10);
        inbox.end();
        inbox.begin(128, 64);
        assert_eq!(inbox.due.iter().map(|w| w.frame).collect::<Vec<_>>(), [130]);
        inbox.end();
        inbox.begin(192, 64);
        assert_eq!(inbox.due.iter().map(|w| w.frame).collect::<Vec<_>>(), [200]);
        inbox.end();
        assert_eq!(inbox.counts().waiting, 0);
    }

    #[test]
    fn a_map_leaves_out_what_it_does_not_understand() {
        let at = |name: &str| MAPPED.iter().position(|m| *m == name).unwrap();
        let map = read_map(b"k1=74 k2=71,f4=17; p1=n36 p2=n128 k99=3 x k3=-1 k4=5@17 k5=5r4 k1=75");
        let follows = |name: &str| map[at(name)].map(|m| m.follows);
        assert_eq!(follows("k1"), Some(Follows::Control(75)), "the last counts");
        assert_eq!(follows("k2"), Some(Follows::Control(71)));
        assert_eq!(follows("f4"), Some(Follows::Control(17)));
        assert_eq!(follows("p1"), Some(Follows::Key(36)));
        for name in ["p2", "k3", "k4", "k5"] {
            assert_eq!(follows(name), None, "{name}");
        }
        assert!(read_map(b"\xff\xfe").iter().all(Option::is_none));
        let whole = read_map(b"b8=74@2r1:200..8000x~440")[at("b8")];
        let whole = whole.expect("every part of an entry");
        assert_eq!(
            (whole.follows, whole.channel, whole.steps),
            (Follows::Control(74), 2, Some(Steps::Complement))
        );
        assert_eq!((whole.low, whole.high, whole.ratio), (200.0, 8000.0, true));
        assert_eq!(whole.start, Some(440.0));
        let bend = read_map(b"f1=bend@3:-1..1")[at("f1")].unwrap();
        assert_eq!((bend.follows, bend.channel), (Follows::Bend, 3));
    }

    #[test]
    fn a_control_with_two_numbers_is_one_control() {
        let to = |n: u8, v: f32| Play::Control(0, n, v);
        // A fader of a device that sends 82 in one mode and 14 in the other.
        assert_eq!(
            turned(
                "f1=82|14:0..10~3",
                &[to(82, 0.5), to(14, 0.2), to(15, 1.0), to(82, 1.0)]
            ),
            [3.0, 3.0, 1.2, 1.2, 10.0]
        );
        let up = 65.0 / 127.0;
        assert_eq!(
            turned("k1=28|114r2:0..127~3", &[to(28, up), to(114, up)]),
            [3.0, 4.0, 5.0]
        );
        // Given to an output later, it stands where the controller does.
        let mut held = Held {
            moved: 1 << 14,
            ..Held::default()
        };
        held.controls[14] = 0.25;
        held.read_map(b"f1=82|14");
        let first = |held: &Held| held.gives(held.map.iter().flatten().next().unwrap());
        assert_eq!(first(&held), 0.25);
        // A pad of two banks.
        held.read_map(b"p1=n36|44@10");
        held.keys[9] = 1 << 44;
        held.velocity[44] = 0.5;
        assert_eq!(first(&held), 0.5);
        for wrong in ["f1=82|", "f1=82|128", "f1=bend|3", "f1=82|14|15"] {
            assert!(
                read_map(wrong.as_bytes()).iter().all(Option::is_none),
                "{wrong}"
            );
        }
    }

    /// Give a map in a block of its own.
    fn mapped_before(held: &mut Held, map: &str) {
        held.read_map(map.as_bytes());
        for slot in held.map.iter_mut().flatten() {
            slot.fresh = false;
        }
    }

    /// What the first output of a map gives after each message.
    fn turned(map: &str, plays: &[Play]) -> Vec<f32> {
        let mut held = Held::default();
        mapped_before(&mut held, map);
        let gives = |held: &Held| {
            let first = held.map.iter().flatten().next().unwrap();
            (held.gives(first) * 1000.0).round() / 1000.0
        };
        let mut all = vec![gives(&held)];
        for play in plays {
            match *play {
                Play::Control(c, n, v) => held.turn(c, Follows::Control(n), v),
                Play::Bend(c, v) => held.turn(c, Follows::Bend, (v + 1.0) / 2.0),
                Play::Put(i, v) => held.put(i as usize, v, true),
                _ => unreachable!("only controls"),
            }
            all.push(gives(&held));
        }
        all
    }

    #[test]
    fn a_knob_keeps_the_value_it_was_given_until_it_is_moved_and_fits_the_range() {
        let to = |v: f32| Play::Control(0, 74, v);
        assert_eq!(
            turned("k1=74:200..800~500", &[to(0.5), to(0.0), to(1.0)]),
            [500.0, 500.0, 200.0, 800.0]
        );
        // By ratio, half way between 100 and 10000 is 1000.
        assert_eq!(turned("k1=74:100..10000x", &[to(0.5)]), [100.0, 1000.0]);
        // Another channel's controller is another control.
        assert_eq!(
            turned("k1=74@2", &[to(1.0), Play::Control(1, 74, 1.0)]),
            [0.0, 0.0, 1.0]
        );
        // A motor fader that sends pitch bend.
        assert_eq!(
            turned(
                "f1=bend@1:0..10",
                &[Play::Bend(0, 1.0), Play::Bend(1, -1.0)]
            ),
            [0.0, 10.0, 10.0]
        );
    }

    #[test]
    fn a_switch_changes_with_each_press_and_not_as_it_is_let_go() {
        let to = |v: f32| Play::Control(0, 74, v);
        let presses = [to(1.0), to(0.0), to(1.0), to(0.0)];
        assert_eq!(turned("b1=74t", &presses), [0.0, 1.0, 1.0, 0.0, 0.0]);
        // It goes on from what it was put at, from the screen or the file.
        assert_eq!(turned("b1=74t~1", &presses[..2]), [1.0, 0.0, 0.0]);
        assert_eq!(
            turned("b1=74t", &[Play::Put(40, 1.0), to(1.0)]),
            [0.0, 1.0, 0.0]
        );
        // However softly a pad is hit it is a press, and it stays.
        let mut held = Held::default();
        mapped_before(&mut held, "p1=n36|44@10t");
        let gives = |held: &Held| held.gives(held.map[24].as_ref().unwrap());
        for (key, now) in [(36, 1.0), (44, 0.0), (36, 1.0)] {
            held.turn(DRUMS, Follows::Key(key), 0.02);
            held.turn(DRUMS, Follows::Key(key), 0.0);
            assert_eq!(gives(&held), now);
        }
    }

    #[test]
    fn a_press_is_shown_however_short_it_or_the_gap_before_it_is() {
        // Each row is a block: what came in it, and what the pad showed.
        let shown = |map: &str, control: Follows, blocks: &[(&[f32], f32)]| {
            let mut held = Held::default();
            held.read_map(map.as_bytes());
            let i = held.map.iter().position(Option::is_some).unwrap();
            for (n, (came, expected)) in blocks.iter().enumerate() {
                for v in *came {
                    if let Follows::Key(key) = control {
                        match *v > 0.0 {
                            true => held.down(None, DRUMS, key),
                            false => held.up(DRUMS, 1 << key),
                        }
                        held.velocity[key as usize] = *v;
                    }
                    held.turn(DRUMS, control, *v);
                }
                assert_eq!(held.shows(i), *expected, "{map}, block {n}");
            }
        };
        let blocks: &[(&[f32], f32)] = &[
            (&[1.0], 1.0),
            (&[], 1.0),
            (&[0.0, 0.75], 0.0),
            (&[], 0.75),
            (&[], 0.75),
            (&[0.0], 0.0),
            (&[1.0, 0.0], 1.0),
            (&[], 0.0),
            (&[1.0, 0.0, 1.0, 0.0], 1.0),
            (&[], 0.0),
            (&[], 1.0),
            (&[], 0.0),
            (&[], 0.0),
        ];
        shown("p3=n38@10", Follows::Key(38), blocks);
        shown("b1=74", Follows::Control(74), blocks);
        // A knob that runs through is where it is: it is no press.
        shown(
            "k1=74",
            Follows::Control(74),
            &[(&[1.0, 0.0], 0.0), (&[], 0.0)],
        );
    }

    #[test]
    fn what_a_key_does_outside_the_patch_is_read_by_channel() {
        let (keys, pedal) = read_does(b"play=107 loop=n40|48@10, next=n60; far=n200 x");
        assert_eq!(keys[DRUMS as usize], 1 << 40 | 1 << 48 | 1 << 60);
        assert_eq!((keys[0], pedal), (1 << 60, false));
        assert!(read_does(b"loop=64").1);
        assert_eq!(read_does(b"\xff"), ([0; 16], false));
    }

    #[test]
    fn an_endless_knob_turns_on_from_where_the_value_is() {
        let raw = |n: u8| Play::Control(0, 16, n as f32 / 127.0);
        for (steps, up, down) in [("r1", 1, 127), ("r2", 65, 63), ("r3", 1, 65)] {
            assert_eq!(
                turned(
                    &format!("k1=16{steps}:0..127~64"),
                    &[raw(up), raw(up), raw(down)]
                ),
                [64.0, 65.0, 66.0, 65.0],
                "{steps}"
            );
        }
        // It stops at its ends, and turns back from there at once.
        assert_eq!(
            turned("k1=16r1:0..127", &[raw(127), raw(1)]),
            [0.0, 0.0, 1.0]
        );
    }

    #[test]
    fn a_map_that_changes_leaves_the_other_knobs_where_they_stand() {
        let mut held = Held::default();
        held.read_map(b"k1=74:0..10");
        held.turn(0, Follows::Control(74), 0.5);
        held.read_map(b"k1=74:0..10 k2=71:0..10~3");
        let gives = |held: &Held, i: usize| held.gives(held.map[i].as_ref().unwrap());
        assert_eq!((gives(&held, 0), gives(&held, 1)), (5.0, 3.0));
        // What it is written to start with next time moves nothing now.
        held.read_map(b"k1=74:0..10~4.9 k2=71:0..10~3");
        assert_eq!(gives(&held, 0), 5.0);
        // Nor where it was a moment ago, when a hand on the screen went on.
        held.put(0, 9.0, true);
        held.read_map(b"k1=74:0..10~5 k2=71:0..10~3");
        assert_eq!(gives(&held, 0), 9.0);
        // Given something else to turn, it begins where that is.
        held.read_map(b"k1=74:20..20000x~440");
        assert_eq!(gives(&held, 0), 440.0);
    }

    #[test]
    fn a_knob_that_stands_elsewhere_takes_what_it_turns_along_without_a_jump() {
        let to = |v: f32| Play::Control(0, 74, v);
        // The dial is at 8, the fader at the bottom. Its first word moves
        // nothing; then both come to the top together, and are one.
        assert_eq!(
            turned(
                "f1=74:0..10~8",
                &[to(0.0), to(0.5), to(1.0), to(0.5), to(0.3)]
            ),
            [8.0, 8.0, 9.0, 10.0, 5.0, 3.0]
        );
        // Down as well, from a knob that stands too high.
        assert_eq!(
            turned("k1=74:0..10~2", &[to(0.8), to(0.4), to(0.0), to(0.6)]),
            [2.0, 2.0, 1.0, 0.0, 6.0]
        );
        // Never more than its part of a step at a time, and never back.
        let up: Vec<Play> = (0..=127).map(|n| to(n as f32 / 127.0)).collect();
        let went = turned("k1=74:0..1~0.8", &up);
        assert!(went
            .windows(2)
            .all(|w| (0.0..0.003).contains(&(w[1] - w[0]))));
        // As good as there, it is taken at once.
        assert_eq!(
            turned("k1=74:0..127~64", &[Play::Control(0, 74, 65.0 / 127.0)]),
            [64.0, 65.0]
        );
        // A pad and a button have what they turn at once.
        for out in ["p1", "b1"] {
            assert_eq!(
                turned(&format!("{out}=74:0..10~8"), &[to(1.0)]),
                [8.0, 10.0]
            );
        }
    }

    #[test]
    fn a_dial_put_somewhere_on_the_screen_is_taken_on_from_there() {
        let parsed = |line: &str| parse(&line.split(' ').collect::<Vec<_>>());
        let (node, put, when) = parsed("m put k1 440.5").unwrap();
        assert_eq!(
            (node.as_str(), put, when),
            ("m", Play::Put(0, 440.5), When::Now)
        );
        assert_eq!(put.words(), "put k1 440.5");
        for wrong in ["m put k17 1", "m put k1", "m put k1 far", "m put k1 NaN"] {
            assert!(parsed(wrong).is_err(), "{wrong}");
        }
        let to = |v: f32| Play::Control(0, 74, v);
        assert_eq!(
            turned(
                "k1=74:0..10",
                &[to(0.5), Play::Put(0, 9.0), to(0.75), to(1.0)]
            ),
            [0.0, 5.0, 9.0, 9.5, 10.0]
        );
        // An endless knob has no place of its own to come from.
        assert_eq!(
            turned("k1=74r1:0..127~3", &[Play::Put(0, 100.0), to(1.0 / 127.0)]),
            [3.0, 100.0, 101.0]
        );
    }

    /// What a `keys.in` gives for `plays` (each with its row, 0 for none),
    /// one line an event: `on 60 notes row1`, the outputs it goes on.
    fn given(plays: &[(Play, u8)]) -> Vec<String> {
        let mut held = Held::default();
        let mut counts = Counts::default();
        let mut give = Give {
            held: &mut held,
            room: EVENTS_PER_BLOCK,
            start: 0,
            counts: &mut counts,
            pads: false,
            jobs: [0; 16],
        };
        let mut said = Vec::new();
        let mut emit = |event: Event, notes: bool, rows: u8| {
            let on = event.data[0] >> 20 & 0xf == 0x9;
            let key = event.data[0] >> 8 & 0x7f;
            let mut line = format!("{} {key}", if on { "on" } else { "off" });
            if notes {
                line += " notes";
            }
            for r in (0..ROWS).filter(|r| rows >> r & 1 == 1) {
                line += &format!(" row{}", r + 1);
            }
            // An event for no output is given nowhere.
            if notes || rows != 0 {
                said.push(line);
            }
        };
        for (play, row) in plays {
            let to = To::Node("keys".into());
            let (play, row, frame, arrived) = (*play, *row, 0, true);
            give.give(
                Waiting {
                    frame,
                    to,
                    play,
                    arrived,
                    row,
                },
                &mut emit,
            );
        }
        said
    }

    #[test]
    fn a_pitch_two_rows_hold_ends_on_notes_with_the_last_and_letting_go_of_all_reaches_it() {
        let (on, off) = (Play::On(0, 60, 1.0), Play::Off(0, 60));
        // Row 1 lets go of what row 2 holds too: row1 hears its key-up,
        // `notes` does not, as row 2 holds it still; letting go of all
        // reaches row 2. `notes` hears the key begin once, and end once,
        // so a track that counts what it hears is let go of it.
        for all in [
            Play::Release,
            Play::Control(0, 120, 1.0),
            Play::Control(0, 123, 1.0),
        ] {
            let said = given(&[(on, 1), (on, 2), (off, 1), (all, 0)]);
            assert_eq!(
                said,
                [
                    "on 60 notes row1",
                    "on 60 row2",
                    "off 60 row1",
                    "off 60 notes row2"
                ],
                "{all:?}"
            );
        }
        // Row 2's own key-up ends it on notes once row 1's has.
        let said = given(&[(on, 1), (on, 2), (off, 2), (off, 1)]);
        assert_eq!(said[2..], ["off 60 row2", "off 60 notes row1"]);
        // A key-up with no row lets it go everywhere at once.
        let said = given(&[(on, 1), (on, 2), (off, 0)]);
        assert_eq!(said[2..], ["off 60 notes row1 row2"]);
        // A key held on no row keeps the pitch on notes when a row lets go.
        let said = given(&[(on, 0), (on, 1), (off, 1), (Play::Release, 0)]);
        assert_eq!(
            said,
            ["on 60 notes", "on 60 row1", "off 60 row1", "off 60 notes"]
        );
        let said = given(&[(on, 1), (on, 0), (off, 0)]);
        assert_eq!(said, ["on 60 notes row1", "off 60 notes row1"]);
        // A key-up said for a row it is not down on leaves it down, and
        // letting go of all still reaches it.
        let said = given(&[(on, 1), (off, 2), (Play::Release, 0)]);
        assert_eq!(said[1..], ["off 60 notes row1"]);
    }

    #[test]
    fn letting_go_of_all_said_with_a_row_lets_go_of_every_row_in_the_next_block_too() {
        let (to, frame, arrived) = (To::Node("keys".into()), 0, true);
        let waiting = |play, row| Waiting {
            frame,
            to: to.clone(),
            play,
            arrived,
            row,
        };
        let mut held = Held::default();
        let mut counts = Counts::default();
        let mut said = Vec::new();
        let mut emit = |event: Event, notes: bool, rows: u8| {
            let on = event.data[0] >> 20 & 0xf == 0x9;
            let key = event.data[0] >> 8 & 0x7f;
            said.push((on, key, notes, rows));
        };
        // Key 59 on no row, 60 on rows 1 and 2; then `off all row=1` with
        // room for one note-off in the block: 60's is carried to the next.
        for all in [Play::Release, Play::Control(0, 123, 1.0)] {
            let mut give = Give {
                held: &mut held,
                room: 4,
                start: 0,
                counts: &mut counts,
                pads: false,
                jobs: [0; 16],
            };
            give.give(waiting(Play::On(0, 59, 1.0), 0), &mut emit);
            give.give(waiting(Play::On(0, 60, 1.0), 1), &mut emit);
            give.give(waiting(Play::On(0, 60, 1.0), 2), &mut emit);
            give.give(waiting(all, 1), &mut emit);
            let carried = std::mem::take(&mut held.carry);
            assert_eq!(carried.len(), 1, "{all:?}");
            let mut next = Give {
                held: &mut held,
                room: EVENTS_PER_BLOCK,
                start: 0,
                counts: &mut counts,
                pads: false,
                jobs: [0; 16],
            };
            for waiting in carried {
                next.give(waiting, &mut emit);
            }
            assert_eq!(held.keys, [0; 16], "{all:?}");
        }
        // The key-up of 60 goes on notes and on both rows, as it does
        // when the block has room.
        let ups: Vec<_> = said.iter().filter(|s| !s.0).copied().collect();
        assert_eq!(
            ups,
            [
                (false, 59, true, 0),
                (false, 60, true, 0b11),
                (false, 59, true, 0),
                (false, 60, true, 0b11)
            ]
        );
    }

    #[test]
    fn a_name_finds_its_device_whole_first_then_by_a_part() {
        let names = [
            (3, "Arturia MiniLab 3 MIDI".to_string()),
            (5, "MiniLab".to_string()),
        ];
        assert_eq!(named(&names, b"minilab"), Some(5), "the whole name first");
        assert_eq!(
            named(&names, b"  MINILAB 3 "),
            Some(3),
            "else a part, case aside"
        );
        assert_eq!(named(&names, b"Keystep"), None);
    }

    #[test]
    fn of_a_devices_ports_a_part_of_the_name_finds_the_one_that_is_played() {
        let ports = |names: &[&str]| -> Vec<(u16, String)> {
            (0..).zip(names.iter().map(|n| n.to_string())).collect()
        };
        // As Linux lists them: the one with the keys comes last.
        let linux = ports(&[
            "Minilab3:Minilab3 ALV 28:3",
            "Minilab3:Minilab3 MCU/HUI 28:2",
            "Minilab3:Minilab3 DIN THRU 28:1",
            "Minilab3:Minilab3 MIDI 28:0",
        ]);
        assert_eq!(named(&linux, b"Minilab3"), Some(3));
        assert_eq!(named(&linux, b"minilab3 alv"), Some(0), "asked for by name");
        let windows = ports(&["MIDIIN2 (Launchkey)", "Launchkey"]);
        assert_eq!(named(&windows, b"launch"), Some(1));
        // A word in the device's own name is in each of its ports.
        let din = ports(&["DIN Box DAW", "DIN Box A", "DIN Box B"]);
        assert_eq!(named(&din, b"din box"), Some(1), "the first of equals");
        assert_eq!(
            named(&ports(&["Keys DAW"]), b"keys"),
            Some(0),
            "the only one"
        );
    }
}
