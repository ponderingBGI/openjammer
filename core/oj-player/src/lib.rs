//! The host kind `audio.player`: a whole song or a loop, played in time with
//! the patch's transport.
//!
//! [`Players`] holds the players of a patch by node, so that they play on
//! across an edit, and the songs they play, each once however many play it.
//! It starts no thread: a host asks what is wanted ([`Players::wanted`]),
//! reads it off the audio thread ([`Reading`]) and gives it part by part
//! ([`Players::begin`], [`Players::part`], [`Players::end`]), so that a song
//! can start before it is read to its end.
//!
//! A player follows the transport by its beats, not by its tempo alone:
//! where the song should be is worked out anew from the transport's beat in
//! every block, so it cannot drift. What is heard is kept there by reading
//! the song a little faster or slower, or by leaving short pieces of it out
//! or playing them twice where nobody hears it (`stretch.rs`).
//!
//! Each node has two decks on its one song: what the room hears, and what a
//! person listens to in their headphones before that ([`Pair`]).
#![forbid(unsafe_code)]
#![warn(missing_docs)]

// `stretch.rs` finds it here, as it does in a kind.
pub(crate) use ::libm;

mod attacks;
mod deck;
mod find;
mod loud;
mod read;
mod reading;
mod song;
// Kinds are given this file too, and they are built with the 2021 edition: no `if` with `let` and `&&`.
#[allow(clippy::collapsible_if)]
mod stretch;
mod tonic;
mod warp;

pub use find::{attacks, Finder, Found};
pub use reading::{find, Reading};
pub use song::{Grid, Head, Key, Song, PART};
pub use warp::{Stretcher, Warp};

use deck::{Act, Deck, Turn};
use oj_core::{Event, Io, Step, EVENTS_PER_BLOCK};
use read::Kernel;
use std::collections::{BTreeMap, BTreeSet};
use stretch::{Search as SearchIn, ROOM};

/// What a stretched sound is searched with, made as large as it ever is.
type Search = SearchIn<Vec<[f32; 2]>, Vec<f64>>;

fn search() -> Search {
    Search::new(|| vec![[0.0; 2]; ROOM], vec![0.0; ROOM + 1])
}

/// The kind's manifest.
pub const KIND: &str = include_str!("../kind.oj");

/// Inputs, in the order of the manifest.
const IN_PRESS: usize = 1;
const IN_PLAY: usize = 2;
const IN_STOP: usize = 3;
const IN_SEEK: usize = 4;
const IN_SPEED: usize = 5;
const IN_FOLLOW: usize = 6;
const IN_KEYLOCK: usize = 7;
const IN_START: usize = 8;
const IN_REPEAT: usize = 9;
const IN_LOOP: usize = 10;
const IN_CUE: usize = 11;
const IN_BPM: usize = 12;
const IN_FIRST: usize = 13;
const IN_LEVEL: usize = 14;
const IN_CLOCK: usize = 15;
const IN_TEMPO: usize = 16;
const IN_BEATS: usize = 17;
const IN_BAR: usize = 18;
const IN_RESUME: usize = 19;
const IN_COUNTING: usize = 20;
const IN_LISTEN: usize = 21;

/// Outputs, in the order of the manifest.
const OUT_AUDIO: usize = 0;
const OUT_PLAYING: usize = 1;
const OUT_WAITING: usize = 2;
const OUT_POSITION: usize = 3;
const OUT_LENGTH: usize = 4;
const OUT_RATE: usize = 5;
const OUT_BEAT: usize = 6;
const OUT_LINE: usize = 7;
const OUT_RESUME: usize = 8;
const OUT_EARS: usize = 9;
const OUT_LISTENING: usize = 10;

/// When a start is heard while a transport plays.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) enum Start {
    Now,
    Beat,
    #[default]
    Bar,
    Phrase,
}

/// The values of a player's inputs in one block.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Settings {
    pub speed: f64,
    pub follow: bool,
    pub keylock: bool,
    pub start: Start,
    pub repeat: bool,
    pub looped: f64,
    pub cue: Option<f64>,
    pub bpm: Option<f64>,
    pub first: Option<f64>,
    pub level: f32,
    pub playing: bool,
    /// The transport is about to play: it counts in, or waits for the bar of
    /// a clock it follows.
    pub counting: bool,
    pub tempo: f64,
    pub beats: f32,
}

/// The two decks of a player. They play the same song, each from its own
/// place: the one for the room stands at its cue while the other is listened
/// to.
#[derive(Default)]
struct Pair {
    room: Deck,
    ears: Deck,
    /// The cue in the block before.
    cue: Option<f64>,
}

impl Pair {
    fn both(&mut self) -> [&mut Deck; 2] {
        [&mut self.room, &mut self.ears]
    }

    fn holds(&self, key: &Key) -> bool {
        self.room.holds(key) || self.ears.holds(key)
    }
}

/// The players of a patch, by node, and the songs they play.
#[derive(Default)]
pub struct Players {
    decks: BTreeMap<String, Pair>,
    songs: BTreeMap<Key, Song>,
    /// Songs that cannot be played, not asked for again while one is named.
    failed: Vec<Key>,
    /// A player came to name another song, or let go of one.
    news: bool,
    /// Made with the first player.
    tools: Option<(Kernel, Search)>,
}

impl Players {
    /// Keep the players of the nodes that are still `audio.player` nodes,
    /// and make one for each new one.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: Vec<&str> = nodes.collect();
        let had = self.decks.len();
        self.decks.retain(|node, _| nodes.contains(&node.as_str()));
        self.news |= self.decks.len() < had;
        for node in nodes {
            self.tools.get_or_insert_with(|| (Kernel::new(), search()));
            if !self.decks.contains_key(node) {
                self.decks.insert(node.to_string(), Pair::default());
            }
        }
    }

    /// Whether this node has a player.
    pub fn has(&self, node: &str) -> bool {
        self.decks.contains_key(node)
    }

    /// A node goes on under another name, playing.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(deck) = self.decks.remove(from) {
            self.decks.insert(to.to_string(), deck);
        }
    }

    /// Whether [`Players::wanted`] or [`Players::forget`] may say something
    /// they did not say before: asked once a block, for next to nothing.
    pub fn news(&mut self) -> bool {
        std::mem::take(&mut self.news)
    }

    /// The songs players name that are not here, nor failed.
    pub fn wanted(&self) -> BTreeSet<Key> {
        let named = self.decks.values().filter_map(|pair| pair.room.names());
        oj_core::order::gathered(named.filter(|key| self.lacks(key)))
    }

    /// Whether nothing of this song came, nor that it cannot be played.
    pub fn lacks(&self, key: &Key) -> bool {
        !self.songs.contains_key(key) && !self.failed.contains(key)
    }

    /// Whether a player names this song, or still plays it.
    pub fn holds(&self, key: &Key) -> bool {
        self.decks.values().any(|pair| pair.holds(key))
    }

    /// A song wanted begins to come.
    pub fn begin(&mut self, key: Key, head: Head) {
        self.failed.retain(|failed| *failed != key);
        self.songs.insert(key, Song::new(head));
    }

    /// Its next part. Parts of a song let go of meanwhile are left out.
    pub fn part(&mut self, key: &Key, part: std::sync::Arc<Vec<f32>>) {
        if let Some(song) = self.songs.get_mut(key) {
            song.add(part);
        }
    }

    /// Its last part came, and this was found in it.
    pub fn end(&mut self, key: &Key, grid: Grid, onsets: Vec<u32>) {
        if let Some(song) = self.songs.get_mut(key) {
            song.end(grid, onsets);
        }
    }

    /// A song that cannot be played: the nodes that name it. It is asked
    /// for again once none of them does.
    pub fn fail(&mut self, key: Key) -> Vec<String> {
        self.songs.remove(&key);
        self.failed.push(key);
        let named = self
            .decks
            .iter_mut()
            .filter(|(_, pair)| pair.room.names() == Some(key));
        named
            .map(|(node, pair)| {
                for deck in pair.both() {
                    deck.fail();
                }
                node.clone()
            })
            .collect()
    }

    /// The songs nobody plays or names any more, for a host to let go of
    /// where it holds up nothing.
    pub fn forget(&mut self) -> Vec<Song> {
        let decks = &self.decks;
        let held = |key: &Key| decks.values().any(|pair| pair.holds(key));
        self.failed.retain(held);
        self.songs
            .extract_if(.., |key, _| !held(key))
            .map(|(_, song)| song)
            .collect()
    }

    /// The song the `song` input of this node holds from now on, none when
    /// it holds none: said before each [`Players::run`].
    pub fn name(&mut self, node: &str, key: Option<Key>) {
        if let Some(pair) = self.decks.get_mut(node) {
            for deck in pair.both() {
                self.news |= deck.name(key) | deck.left();
            }
        }
    }

    /// Run one `audio.player` node for a block.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let (Some(pair), Some((kernel, search))) = (self.decks.get_mut(node), &mut self.tools)
        else {
            return;
        };
        let value = |at: usize| step.ins.get(at).map_or(0.0, |input| io.value(input));
        let given = |at: usize, none: f32| Some(value(at) as f64).filter(|v| *v != none as f64);
        let settings = Settings {
            speed: value(IN_SPEED) as f64,
            follow: value(IN_FOLLOW) >= 0.5,
            keylock: value(IN_KEYLOCK) >= 0.5,
            start: match value(IN_START).round() as i32 {
                0 => Start::Now,
                1 => Start::Beat,
                2 => Start::Bar,
                _ => Start::Phrase,
            },
            repeat: value(IN_REPEAT) >= 0.5,
            looped: value(IN_LOOP) as f64,
            cue: given(IN_CUE, -1.0).map(|s| s.max(0.0)),
            bpm: given(IN_BPM, 0.0),
            first: given(IN_FIRST, -1.0).map(|s| s.max(0.0)),
            level: value(IN_LEVEL),
            playing: value(IN_CLOCK) >= 0.5,
            counting: value(IN_COUNTING) >= 0.5,
            tempo: value(IN_TEMPO) as f64,
            beats: value(IN_BEATS),
        };
        // What was asked, copied so that the outputs can be written meanwhile:
        // in frame order, and on one frame a bar before what is to wait for it.
        let mut acts = [(0u32, Act::Play); ACTS];
        let count = acts_of(step, io, &mut acts);
        let acts = &mut acts[..count];
        let mut turn = Turn {
            songs: &self.songs,
            kernel,
            search,
            settings,
            rate: io.sample_rate as f64,
        };
        let Pair { room, ears, cue } = pair;
        let (place, was) = (room.place(), room.plays());
        play(
            room,
            &mut turn,
            acts,
            OUT_AUDIO,
            step,
            io,
            |io, frame, line| {
                let (beat, first) = (step.outs.get(OUT_BEAT), step.outs.get(OUT_LINE));
                let event = Event {
                    frame,
                    data: [1f32.to_bits(), 0, 0],
                };
                for slot in beat.into_iter().chain(first.filter(|_| line)) {
                    io.emit(*slot, event);
                }
            },
        );
        let now = room.now(&turn);
        // Listened to it is on the beat at once, from where it stands for the
        // room, and it goes where a hand moves that. It ends once the room
        // hears the song, and where no cable takes it to anybody.
        turn.settings.start = Start::Now;
        let taken = step.taken.get(OUT_EARS) == Some(&true);
        if !taken || room.plays().is_some_and(|key| was != Some(key)) {
            ears.act(Act::Stop, &turn);
        }
        let before = std::mem::replace(cue, settings.cue);
        if before != settings.cue && !now.playing && ears.plays().is_some() {
            ears.act(Act::Seek(now.position), &turn);
        }
        let heard = ears.now(&turn);
        let hand = !now.playing && (heard.playing || heard.waiting);
        for (_, act) in acts.iter_mut() {
            *act = match *act {
                Act::Listen if taken => Act::Listened(place),
                Act::Seek(seconds) if hand => Act::Seek(seconds),
                Act::Bar(number) => Act::Bar(number),
                Act::Stop => Act::Stop,
                _ => Act::Nothing,
            };
        }
        play(ears, &mut turn, acts, OUT_EARS, step, io, |_, _, _| {});
        let listening = ears.now(&turn);
        let values = [
            (OUT_PLAYING, now.playing as u8 as f32),
            (OUT_WAITING, now.waiting as u8 as f32),
            (OUT_POSITION, now.position as f32),
            (OUT_LENGTH, now.length as f32),
            (OUT_RATE, now.bpm as f32),
            (OUT_RESUME, now.resume as f32),
            (
                OUT_LISTENING,
                (listening.playing || listening.waiting) as u8 as f32,
            ),
        ];
        for (at, value) in values {
            if let Some(slot) = step.outs.get(at) {
                io.set_value(*slot, value);
            }
        }
    }
}

/// Have a deck do what it is asked, and put what it plays in the output
/// `out`. `mark` is told the frame each beat begins on, and whether it begins
/// a bar.
fn play(
    deck: &mut Deck,
    turn: &mut Turn<'_>,
    acts: &[(u32, Act)],
    out: usize,
    step: &Step,
    io: &mut Io<'_>,
    mut mark: impl FnMut(&mut Io<'_>, u32, bool),
) {
    // What is not for this deck does not part its block either.
    let mine = |(_, act): &&(u32, Act)| !matches!(act, Act::Listen | Act::Nothing);
    let mut acts = acts.iter().filter(mine).peekable();
    let mut sound = [[0.0; 2]; stretch::GO];
    let wide = step.channels.get(out).is_some_and(|wide| *wide > 1);
    let mut at = 0;
    deck.begin(turn);
    while at < io.frames {
        while let Some((_, act)) = acts.next_if(|(frame, _)| *frame as usize <= at) {
            deck.act(*act, turn);
        }
        let next = acts.peek().map_or(io.frames, |(frame, _)| *frame as usize);
        let count = (next.min(io.frames) - at).min(stretch::GO);
        let sound = &mut sound[..count];
        if let Some((frame, line)) = deck.make(turn, sound) {
            mark(io, (at + frame) as u32, line);
        }
        for channel in 0..1 + wide as usize {
            let to = io.channel_out(step, out, channel);
            for (to, frame) in to.iter_mut().skip(at).zip(&*sound) {
                *to = match wide {
                    true => frame[channel],
                    false => (frame[0] + frame[1]) * 0.5,
                };
            }
        }
        at += count;
    }
}

/// The most that can be asked of a player in one block: all that its seven
/// event inputs can carry.
const ACTS: usize = 7 * EVENTS_PER_BLOCK;

/// Put what the event inputs carry in `out`, in frame order: how much it is.
fn acts_of(step: &Step, io: &Io<'_>, out: &mut [(u32, Act); ACTS]) -> usize {
    let mut count = 0;
    for input in [
        IN_BAR, IN_PRESS, IN_PLAY, IN_STOP, IN_SEEK, IN_RESUME, IN_LISTEN,
    ] {
        let events = step
            .ins
            .get(input)
            .map_or(&[][..], |input| io.events(input));
        for event in events {
            let carried = f32::from_bits(event.data[0]) as f64;
            let act = match input {
                IN_BAR => Act::Bar(carried),
                IN_PRESS => Act::Press,
                IN_PLAY => Act::Play,
                IN_STOP => Act::Stop,
                IN_SEEK => Act::Seek(carried.max(0.0)),
                IN_LISTEN => Act::Listen,
                _ => {
                    let gone = (f32::from_bits(event.data[1]) as f64).max(0.0);
                    Act::Resume((carried - gone).max(0.0), gone)
                }
            };
            // Behind all that are on its frame or before it.
            let at = out[..count].partition_point(|(frame, _)| *frame <= event.frame);
            out.copy_within(at..count, at + 1);
            out[at] = (event.frame, act);
            count += 1;
        }
    }
    count
}
