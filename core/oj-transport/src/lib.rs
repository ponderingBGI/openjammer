//! The transport: the host kind `ctl.transport`, a patch's clock of beats.
//!
//! A transport plays, pauses, stops and seeks; it has a tempo, which may
//! glide, a meter and a loop, or a tempo map that a timeline gives it. It
//! gives the beats and bars of its meter as triggers on their own frames,
//! whether it plays, where it is in beats, and the phase of the beat as a
//! stream. Its state is kept here, by node, so that it carries on across an
//! edit of the patch without a jump.
//!
//! Time is counted in frames on the transport's own axis: frame 0 is beat 0
//! of a tempo map, and the playhead stands still while the transport does.
//! Without a map, the axis starts again (at the playhead's frame) whenever
//! the tempo changes or the playhead is moved, so that every beat is found
//! from a whole frame and a tempo that holds never drifts.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

#[cfg(feature = "lead")]
mod lead;
#[cfg(not(feature = "lead"))]
#[path = "alone.rs"]
mod lead;
#[cfg(feature = "lead")]
mod pulses;
pub mod tempo;

#[cfg(feature = "lead")]
pub use lead::Lead;
#[cfg(not(feature = "lead"))]
pub use lead::Pulses;
#[cfg(feature = "lead")]
pub use pulses::{Pulse, Pulses, PER_BEAT};

use oj_core::{Blob, Event, Io, Slot, Step, EVENTS_PER_BLOCK};
use std::collections::BTreeMap;
use tempo::{Map, Meter, Tick, MAX_BEAT};

/// The most requests a transport keeps for its next block.
pub const PENDING: usize = 64;
/// Room beside those for what the engine asks for itself.
const INSISTED: usize = 4;

/// The most beats one block gives on one frame. A pin may put any number
/// of beats on its frame: past these, the rest are held back, and given
/// first thing in the blocks that follow, until it has caught up.
const BUNCH: usize = 16;

/// The kind's manifest.
pub const KIND: &str = include_str!("../kind.oj");

/// Inputs, in the order of the manifest.
const IN_PLAY: usize = 0;
const IN_PAUSE: usize = 1;
const IN_STOP: usize = 2;
const IN_SEEK: usize = 3;
const IN_BPM: usize = 4;
const IN_RAMP: usize = 5;
const IN_PER_BAR: usize = 6;
const IN_UNIT: usize = 7;
const IN_COUNT_IN: usize = 8;
const IN_LOOP: usize = 9;
const IN_LOOP_FROM: usize = 10;
const IN_LOOP_TO: usize = 11;
const IN_AUTOPLAY: usize = 12;
const IN_MAP: usize = 13;

/// Outputs, in the order of the manifest.
const OUT_BEAT: usize = 0;
const OUT_BAR: usize = 1;
const OUT_CLICK: usize = 2;
const OUT_PLAYING: usize = 3;
const OUT_COUNTING: usize = 4;
const OUT_POSITION: usize = 5;
const OUT_BPM: usize = 6;
const OUT_BAR_NUMBER: usize = 7;
const OUT_BEAT_NUMBER: usize = 8;
const OUT_PHASE: usize = 9;
const OUT_BAR_START: usize = 10;
const OUT_PER_BAR: usize = 11;
const OUT_UNIT: usize = 12;

/// What a transport is doing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Motion {
    /// Standing at the beat where play last started, or at a beat it was
    /// moved to.
    Stopped,
    /// Standing where it was paused.
    Paused,
    /// Counting in: the click sounds, the playhead waits.
    Counting {
        /// Frames counted so far.
        done: i64,
        /// Beats of the meter to count.
        beats: i64,
        /// Frames a counted beat takes.
        len: f64,
        /// Beats of the meter in a bar.
        per_bar: u32,
    },
    /// Waiting for the bar of the clock it follows (`Lead`), to play from
    /// where it stands: as [`Motion::Counting`], it goes on by itself.
    Waiting {
        /// The beat of that clock it starts on.
        until: f64,
        /// Beats of the meter the click sounds before that.
        clicks: i64,
    },
    /// Playing.
    Playing,
}

impl Motion {
    /// Whether it plays, or is about to by itself.
    pub fn rolls(&self) -> bool {
        !matches!(self, Motion::Stopped | Motion::Paused)
    }

    fn word(&self) -> &'static str {
        match self {
            Motion::Stopped => "stopped",
            Motion::Paused => "paused",
            Motion::Counting { .. } => "counting",
            Motion::Waiting { .. } => "waiting",
            Motion::Playing => "playing",
        }
    }
}

/// Something asked of a transport: by a service request, or by an event
/// on one of its inputs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Command {
    /// Play from where it stands, counting in first when it is to.
    Play,
    /// Stand still where it is.
    Pause,
    /// Stop and go back to where play started; when it already stands
    /// there, go to beat 0.
    Stop,
    /// Go to this beat.
    Seek(f64),
    /// Go to this beat of this bar, 1 for the first of each, in the meters
    /// the transport has when it goes: after a live meter change or under
    /// a tempo map, a bar is not a fixed number of beats.
    SeekBar(i64, u32),
    /// Go to the first beat once the playhead gets to the second, on its very
    /// frame: another part of the song comes next, and the beat goes on. The
    /// end of a loop before that is where it goes on as well. A transport that
    /// does not play goes there at once.
    SeekAt(f64, f64),
    /// Stay: what [`Command::SeekAt`] asked for is called off.
    Stay,
    /// Play, as another program does from this beat of the clock that both
    /// follow (`Lead`) on; as [`Command::Play`] when it follows none.
    PlayOn(f64),
    /// Take the tempo of its input, also one it has said before: a clock it
    /// followed may have left it at another.
    Retune,
    /// Go on so many beats further on, or back: what played goes on there,
    /// for the song was moved along with it. Nothing jumps.
    Along(f64),
    /// The same, back by as many whole rounds as it takes to be in the
    /// stretch from the first beat to the second: the rounds laid out behind
    /// it are one again. Before that stretch it stays where it is.
    Into(f64, f64),
    /// A loop from the first beat to the second that was closed after its end
    /// had passed: go back by as many whole rounds as it takes to be in it, so
    /// that the beat goes on. That is a jump, as the end of a loop is: another
    /// part of the song plays on there. With `true` what began in this round
    /// before the playhead got there is owed, and sounds at once.
    Round(f64, f64, bool),
    /// Go on as an engine that ended left it (see [`Left`]), so many seconds
    /// later. With no time said, a transport that played is put where it was
    /// and does what a new one does there: it stands, unless it plays by
    /// itself. No request asks for this.
    Resume(Left, Option<f64>),
}

/// Where a transport was, for the engine after one that ended without a
/// word: enough to go on from there as if it had not.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Left {
    /// Whether it played, or stood where it was.
    pub playing: bool,
    /// Where the playhead was, in beats.
    pub beat: f64,
    /// The beat where play had started, where `stop` goes back to.
    pub origin: f64,
}

impl Command {
    /// Read the words of a request: `play`, `continue`, `pause`, `stop`,
    /// `seek <beats>`, `seek <bar>:<beat>`, `seek <beats> at <beat>`, `stay`,
    /// `along <beats>`, `along into <from> <to>`,
    /// `seek into <from> <to> [late]`. `None` when
    /// they are none of these; an error when a seek names a beat that is not
    /// from 0 to [`MAX_BEAT`], or a bar or beat below 1, and when there is no
    /// stretch from `from` to `to`.
    pub fn parse(words: &[&str]) -> Option<Result<Command, String>> {
        let stretch = |from: &str, to: &str| {
            let (from, to) = (from.parse::<f64>().ok()?, to.parse::<f64>().ok()?);
            Some(match 0.0 <= from && from < to && to <= MAX_BEAT {
                true => Ok((from, to)),
                false => Err(format!("there is no stretch from beat {from} to beat {to}")),
            })
        };
        match words {
            ["play"] | ["continue"] => Some(Ok(Command::Play)),
            ["pause"] => Some(Ok(Command::Pause)),
            ["stop"] => Some(Ok(Command::Stop)),
            ["stay"] => Some(Ok(Command::Stay)),
            ["seek", to, "at", at] => {
                let (to, at) = (to.parse::<f64>().ok()?, at.parse::<f64>().ok()?);
                let known = |beat: &f64| (0.0..=MAX_BEAT).contains(beat);
                Some(match [to, at].iter().all(known) {
                    true => Ok(Command::SeekAt(to, at)),
                    false => Err(format!("a seek is to and at a beat from 0 to {MAX_BEAT}")),
                })
            }
            ["seek", place] if place.contains(':') => {
                let (bar, beat) = place.split_once(':')?;
                let (bar, beat) = (bar.parse::<i64>().ok()?, beat.parse::<u32>().ok()?);
                Some(match bar >= 1 && beat >= 1 {
                    true => Ok(Command::SeekBar(bar, beat)),
                    false => Err(format!(
                        "a seek to a bar counts bars and beats from 1, not {place}"
                    )),
                })
            }
            ["seek", beats] => {
                let beats = beats.parse::<f64>().ok()?;
                Some(match (0.0..=MAX_BEAT).contains(&beats) {
                    true => Ok(Command::Seek(beats)),
                    false => Err(format!(
                        "a seek is to a beat from 0 to {MAX_BEAT}, not {beats}"
                    )),
                })
            }
            ["along", beats] => {
                let beats = beats.parse::<f64>().ok()?;
                Some(match beats.abs() <= MAX_BEAT {
                    true => Ok(Command::Along(beats)),
                    false => Err(format!("{beats} beats are more than {MAX_BEAT}")),
                })
            }
            ["along", "into", from, to] => {
                Some(stretch(from, to)?.map(|(from, to)| Command::Into(from, to)))
            }
            ["seek", "into", from, to] => {
                Some(stretch(from, to)?.map(|(from, to)| Command::Round(from, to, false)))
            }
            ["seek", "into", from, to, "late"] => {
                Some(stretch(from, to)?.map(|(from, to)| Command::Round(from, to, true)))
            }
            _ => None,
        }
    }
}

/// The values of a transport's inputs in one block.
#[derive(Debug, Clone, Default)]
pub struct Settings {
    /// Tempo in BPM, when no map is given.
    pub bpm: f32,
    /// Beats a change of `bpm` glides over; 0 jumps.
    pub ramp: f32,
    /// The meter, when no map gives one.
    pub per_bar: u32,
    /// The note a beat of the meter is.
    pub unit: u32,
    /// Bars to count in before playing.
    pub count_in: u32,
    /// The loop, from and to in beats, when it is on and not empty.
    pub looped: Option<(f64, f64)>,
    /// Whether it plays when it first runs.
    pub autoplay: bool,
    /// The tempo map's text; empty for none.
    pub map: Option<Blob>,
}

/// Where a transport was on the first frame of a block, after what was
/// asked on that frame: what its value outputs say for the block.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Head {
    /// What it was doing.
    pub motion: Motion,
    /// Where the playhead was, in beats.
    pub position: f64,
    /// The tempo there, in BPM.
    pub bpm: f64,
    /// The bar it was in, 1 for the first.
    pub bar: i64,
    /// The beat of the meter it was on in that bar, 1 for the first.
    pub beat: u32,
    /// Where that bar starts, in beats.
    pub bar_start: f64,
    /// The meter there.
    pub meter: Meter,
}

/// What one block of a transport gave.
pub trait Sink {
    /// A trigger on an event output, on a frame of the block.
    fn trigger(&mut self, out: usize, frame: usize, value: f32);
    /// The phase of the beat on one frame.
    fn phase(&mut self, frame: usize, phase: f32);
    /// The playhead played `frames` frames of the block from frame `at` on,
    /// from frame `from` of the axis of `map` on: frame `at + k` of the
    /// block plays frame `from + k` of the map, so a beat `b` with
    /// `map.frame_at(b)` in `from..from + frames` falls on frame
    /// `at + map.frame_at(b) - from` of the block, the frame its beat
    /// trigger is given on. Said only while playing, never while counting
    /// in or standing still, and before the playhead goes back at the end
    /// of a loop. A block that plays on through a seek, a stop or the end
    /// of a loop says one span for each stretch.
    ///
    /// `moved` is true when the playhead was put where the stretch starts
    /// (by play, a seek, a stop or the end of a loop) and false when it
    /// goes on from where the stretch before ended. A change of tempo or
    /// map does not move it, though its beat may read a hair differently
    /// on the new map's whole frames.
    ///
    /// `frames` is 0 where the playhead was put and went on from at once: what
    /// lies between that place and the next stretch began late.
    ///
    /// `between` is how far past frame `from` the playhead really is, from
    /// -0.5 to 0.5 of a frame: other than 0 only while the transport
    /// follows another clock (`Lead`), which runs a hair faster or slower
    /// than the sound card. Now and then a frame of the map is then left out
    /// or played twice. A beat falls on a whole frame all the same; a
    /// recorded sound is read this much further on, so that it does not skip.
    fn ran(&mut self, at: usize, map: &Map, from: i64, frames: usize, moved: bool, between: f64) {
        let _ = (at, map, from, frames, moved, between);
    }
}

/// Something that plays against a transport's playhead, such as a
/// timeline: told where the playhead ran in each block, as the transport
/// runs it, with the map that was in use for that stretch. It is the one
/// way into the transport for code outside it; nothing here knows what
/// follows it.
pub trait Follower {
    /// The transport `node` played frames `at..at + frames` of the block,
    /// from frame `from` of the axis of `map` on, `moved` there or going on
    /// from the stretch before, and `between` past it (see [`Sink::ran`]).
    #[allow(clippy::too_many_arguments)]
    fn ran(
        &mut self,
        node: &str,
        at: usize,
        map: &Map,
        from: i64,
        frames: usize,
        moved: bool,
        between: f64,
    );
    /// The transport `node` ran a block of `frames` frames, and plays on
    /// into the next one when `playing`: a follower lets go of what it
    /// holds when it does not.
    fn ended(&mut self, node: &str, frames: usize, playing: bool);
}

/// One transport.
#[derive(Debug, Clone)]
pub struct Transport {
    motion: Motion,
    /// The playhead on the map's frame axis.
    frame: i64,
    /// The map in use: the one given, or one made from the inputs.
    map: Map,
    /// The text of the map last given, read or not.
    text: Option<Blob>,
    /// Whether the map in use is the one given.
    given: bool,
    /// Whether the given map has meters of its own.
    given_meters: bool,
    /// The inputs as last seen.
    seen: Settings,
    /// The beat where play last started, where `stop` goes back to.
    origin: f64,
    begun: bool,
    /// The next beat of the meter to give while playing, on the grid of
    /// the map in use; `None` for the first the playhead has not passed.
    /// Every beat before it was given since the playhead was put where it
    /// is (by play, a seek, a stop or a loop), or was passed by the playhead
    /// when it was put there.
    next: Option<Tick>,
    /// The position of the last beat given since the playhead was put
    /// where it is: no beat at or before it is given again.
    gave: Option<f64>,
    /// A map given that cannot hold the playhead's beat: it waits until
    /// the playhead is on a beat it can hold.
    waiting: Option<Map>,
    /// Events each event output may still carry in this block: an output
    /// of the engine carries [`EVENTS_PER_BLOCK`] a block.
    room: usize,
    /// The frame of the block beats were last given on, and how many.
    bunch: (usize, usize),
    /// Whether a beat was held back in this block, for want of room: the
    /// rest wait for the next block, unless the playhead is put elsewhere.
    held: bool,
    /// Whether the playhead was put where it is since the last stretch it
    /// played: what the next span says as `moved`.
    moved: bool,
    /// The beat a round began on that it was put into late.
    late: Option<f64>,
    /// Where it goes next, and the beat it goes there on.
    goes: Option<(f64, f64)>,
    /// Requests waiting for the next block.
    pending: Vec<Command>,
    /// Plays its song once, from the start to this beat, and pauses there:
    /// no loop, no count-in and no click.
    once: Option<f64>,
    /// The frame of the block that ran last on which it got to that beat.
    ended: Option<usize>,
    /// The clock it follows, and how it keeps up with it.
    led: Option<lead::Led>,
    /// Where it was on the first frame of the block that ran last.
    head: Head,
    /// Something a client follows changed: the motion, the playhead, the
    /// loop or the map (`2`), or only the tempo or the meter (`1`).
    pub news: u8,
    /// A map that could not be read, said once.
    pub problem: Option<String>,
    /// The frames of the block that ran last on which a bar began, and how
    /// many there are.
    bars: ([u32; BUNCH], usize),
}

impl Transport {
    /// A transport at beat 0, stopped, at `rate` frames a second.
    pub fn new(rate: f64) -> Transport {
        Transport {
            motion: Motion::Stopped,
            frame: 0,
            map: Map::constant(rate, 120.0, 4, 4),
            text: None,
            given: false,
            given_meters: false,
            seen: Settings {
                bpm: 120.0,
                per_bar: 4,
                unit: 4,
                ..Settings::default()
            },
            origin: 0.0,
            begun: false,
            next: None,
            gave: None,
            waiting: None,
            room: EVENTS_PER_BLOCK,
            bunch: (usize::MAX, 0),
            held: false,
            moved: true,
            late: None,
            goes: None,
            pending: Vec::with_capacity(PENDING + INSISTED),
            once: None,
            ended: None,
            led: None,
            head: Head {
                motion: Motion::Stopped,
                position: 0.0,
                bpm: 120.0,
                bar: 1,
                beat: 1,
                bar_start: 0.0,
                meter: Meter {
                    beat: 0.0,
                    bar: 1,
                    per_bar: 4,
                    unit: 4,
                },
            },
            news: 0,
            problem: None,
            bars: Default::default(),
        }
    }

    /// Ask for something at the start of the next block. Refused when
    /// [`PENDING`] requests wait for it already.
    pub fn ask(&mut self, command: Command) -> Result<(), String> {
        if self.pending.len() >= PENDING {
            return Err(format!(
                "the transport has {PENDING} requests waiting for its next block: ask again after it"
            ));
        }
        if let Command::SeekBar(bar, beat) = command {
            if self.map.beat_of(bar, beat).is_none() {
                let m = self.map.meter_of_bar(bar);
                return Err(format!(
                    "bar {bar} has no beat {beat}: it is in {}/{}",
                    m.per_bar, m.unit
                ));
            }
        }
        self.pending.push(command);
        Ok(())
    }

    /// Ask for what the engine itself needs done at the start of the next
    /// block: never refused, for nobody is there to ask again. There is room
    /// for a few beside [`PENDING`], so that it makes no memory.
    pub fn insist(&mut self, command: Command) {
        self.pending.push(command);
    }

    /// How many beats further on `command` has what plays go on, from where
    /// the playhead is; `None` when it is a command that does something else.
    pub fn along(&self, command: Command) -> Option<f64> {
        match command {
            Command::Along(beats) => Some(beats),
            Command::Into(from, to) => {
                let long = to - from;
                Some(-((self.position() - from) / long).floor().max(0.0) * long)
            }
            _ => None,
        }
    }

    /// What it is doing.
    pub fn motion(&self) -> Motion {
        self.motion
    }

    /// Where it was on the first frame of the block that ran last, after
    /// the inputs and what was asked on that frame were taken: what its
    /// value outputs say. [`Transport::position`] is where the playhead
    /// is now, after the block.
    pub fn head(&self) -> Head {
        self.head
    }

    /// Where the playhead is, in beats: after the block that ran last, on
    /// the first frame of the next.
    pub fn position(&self) -> f64 {
        self.map.beat_at(self.frame as f64)
    }

    /// The beat it is on once it played `frames` more, with what it was asked
    /// for done first, as the next block does it; `None` when it stands then.
    pub fn ahead(&self, frames: i64) -> Option<f64> {
        let (mut rolls, mut frame) = (self.motion.rolls(), self.frame);
        for &command in &self.pending {
            let here = self.map.beat_at(frame as f64);
            let further = |command| self.along(command).map(|beats| here + beats);
            let to = match command {
                Command::Seek(beat) => Some(beat),
                Command::SeekBar(bar, beat) => self.map.beat_of(bar, beat),
                Command::Round(from, to, _) => further(Command::Into(from, to)),
                _ => further(command),
            };
            frame = to.map_or(frame, |to| self.map.frame_at(to));
            rolls = match command {
                Command::Play | Command::PlayOn(_) => true,
                Command::Pause | Command::Stop => false,
                _ => rolls,
            };
        }
        rolls.then(|| self.map.beat_at((frame + frames) as f64))
    }

    /// The beat it comes to `beat` on, or leaves for elsewhere before that: at
    /// the end of its loop, or where it goes on to another place, which it may
    /// have been asked for a moment ago.
    pub fn line(&self, beat: f64) -> f64 {
        let here = self.ahead(0).unwrap_or_else(|| self.position());
        let looped = self.seen.looped.map(|(_, end)| end);
        let round = looped.filter(|end| *end > here);
        let goes = (self.pending.iter()).fold(self.goes, |goes, command| match *command {
            Command::SeekAt(to, on) => Some((to, on)),
            Command::Stay | Command::Pause => None,
            _ => goes,
        });
        let goes = goes.map(|(_, on)| on);
        round.into_iter().chain(goes).fold(beat, f64::min)
    }

    /// Where it is, for an engine after this one to go on from; `None`
    /// while it stands at the start, as a new one does.
    pub fn left(&self) -> Option<Left> {
        let left = Left {
            playing: self.motion.rolls(),
            beat: self.position(),
            origin: self.origin,
        };
        (left.playing || left.beat > 0.0).then_some(left)
    }

    /// The map in use.
    pub fn map(&self) -> &Map {
        &self.map
    }

    /// The tempo at the playhead, in BPM.
    pub fn bpm(&self) -> f64 {
        self.map.bpm_at(self.position())
    }

    /// A line that says what the transport is doing, for clients:
    /// `<state> position=<beats> bar=<n> beat=<n> bpm=<x> meter=<n>/<d>
    /// loop=<from>-<to>|off count=<bars> map=given|none`, and
    /// `goes=<to>@<at>` while it is to go elsewhere on a beat to come.
    pub fn status(&self) -> String {
        let at = self.position();
        let place = self.map.place(at);
        let meter = self.map.meter_at(at);
        let looped = match self.seen.looped {
            Some((from, to)) => format!("{from}-{to}"),
            None => "off".to_string(),
        };
        let goes = match self.goes {
            Some((to, at)) => format!(" goes={to}@{at}"),
            None => String::new(),
        };
        format!(
            "{} position={at:.6} bar={} beat={} bpm={} meter={}/{} loop={looped} count={} map={}{goes}",
            self.motion.word(),
            place.bar,
            place.beat,
            round(self.bpm()),
            meter.per_bar,
            meter.unit,
            self.seen.count_in,
            if self.given { "given" } else { "none" },
        )
    }

    /// The frame of the block that ran last on which it got to the end of the
    /// song it plays once.
    pub fn ended(&self) -> Option<usize> {
        self.ended
    }

    /// Run one block of `frames` frames: take the inputs in, do what was
    /// asked on its frame, and give what fell in the block. `events` are
    /// the commands of the event inputs, each on its frame, in frame order.
    pub fn block(
        &mut self,
        settings: Settings,
        events: &[(usize, Command)],
        frames: usize,
        sink: &mut dyn Sink,
    ) {
        self.room = EVENTS_PER_BLOCK;
        self.bunch = (usize::MAX, 0);
        self.held = false;
        self.ended = None;
        self.take(settings);
        self.keep_up(frames);
        if !self.begun {
            self.begun = true;
            if self.seen.autoplay {
                self.apply(Command::Play);
            }
        }
        // Taken by index and cleared, so that the list keeps its room and
        // a block neither frees nor takes memory.
        for i in 0..self.pending.len() {
            let command = self.pending[i];
            self.apply(command);
        }
        self.pending.clear();
        let mut t = 0;
        let mut next = 0;
        loop {
            while next < events.len() && events[next].0 <= t {
                self.apply(events[next].1);
                next += 1;
            }
            if t == 0 {
                // The first frame, with all that acts on it done: a playhead
                // on the loop's end plays from the loop's start there.
                if self.motion == Motion::Playing && !self.go_at_once() {
                    self.wrap_at_once();
                }
                let position = self.position();
                let place = self.map.place(position);
                let meter = self.map.meter_at(position);
                self.head = Head {
                    motion: self.motion,
                    position,
                    bpm: self.bpm(),
                    bar: place.bar,
                    beat: place.beat,
                    bar_start: meter.beat + (place.bar - meter.bar) as f64 * meter.bar_len(),
                    meter,
                };
            }
            let end = events.get(next).map_or(frames, |e| e.0.min(frames));
            self.span(t, end, sink);
            t = end;
            if t >= frames {
                // Events past the block's end are taken on its last frame.
                for (_, command) in &events[next..] {
                    self.apply(*command);
                }
                break;
            }
        }
    }

    /// Take the block's inputs in: a new map, tempo, meter or loop.
    fn take(&mut self, mut settings: Settings) {
        self.take_lead(&mut settings);
        let rate = self.map.rate();
        let at = self.position();
        // Whether the beat next to give was held back already: the playhead
        // had passed it. A change of time drops the beats held back.
        let owed = self
            .next
            .is_some_and(|tick| self.map.frame_at(tick.at) < self.frame);
        let text = settings.map.clone().filter(|text| !text.is_empty());
        let meter_changed =
            (settings.per_bar, settings.unit) != (self.seen.per_bar, self.seen.unit);
        let mut changed = false;
        if text != self.text {
            self.text.clone_from(&text);
            self.waiting = None;
            let read = text
                .as_ref()
                .map(|text| Map::parse(&String::from_utf8_lossy(text), rate));
            match read {
                Some(Ok(map)) if holds(&map, at) => {
                    self.install(map, &settings, at);
                    changed = true;
                }
                // The playhead keeps its beat when the map changes, and
                // this map cannot put it there: a pin puts that beat on the
                // frame of a later one. It waits rather than move it.
                Some(Ok(map)) => {
                    self.problem = Some(format!(
                        "the tempo map cannot hold the playhead at beat {}: a pinned frame puts that beat where a later one falls. It takes over once the playhead is on a beat it can hold",
                        round(at)
                    ));
                    self.waiting = Some(map);
                }
                // A map that cannot be read is said, and the inputs make
                // the tempo until it is mended.
                failed => {
                    if let Some(Err(why)) = failed {
                        self.problem = Some(why);
                    }
                    if self.given {
                        let bpm = settings.bpm as f64;
                        let mut live = Map::constant(rate, bpm, settings.per_bar, settings.unit);
                        if !self.given_meters {
                            live.take_meters(&self.map);
                        }
                        self.map = live;
                    }
                    self.given = false;
                    self.given_meters = false;
                    let bpm = settings.bpm as f64;
                    self.map.anchor(at, self.frame, bpm, bpm, 0.0);
                    self.frame = self.map.frame_at(at);
                    changed = true;
                }
            }
            self.news = 2;
        } else if self.waiting.as_ref().is_some_and(|map| holds(map, at)) {
            if let Some(map) = self.waiting.take() {
                self.install(map, &settings, at);
                changed = true;
                self.news = 2;
            }
        } else if self.led.is_some() {
            // The tempo is the clock's: this one is asked of it.
            self.wish_for(&settings);
        } else if !self.given && settings.bpm != self.seen.bpm {
            let now = self.map.bpm_at(at);
            self.map.anchor(
                at,
                self.frame,
                now,
                settings.bpm as f64,
                settings.ramp as f64,
            );
            changed = true;
            self.news = self.news.max(1);
        }
        if meter_changed && !self.given_meters {
            self.map.set_meter(at, settings.per_bar, settings.unit);
            changed = true;
            self.news = self.news.max(1);
        }
        if changed {
            self.retime(owed);
        }
        if settings.looped != self.seen.looped || settings.count_in != self.seen.count_in {
            self.news = 2;
        }
        self.seen = settings;
    }

    /// Use a map given, with the playhead on the beat `at`, which it holds.
    fn install(&mut self, mut map: Map, settings: &Settings, at: f64) {
        // A map without meters keeps the meters the inputs made; when the
        // map before had its own, the inputs give the meter again, as when
        // the map is taken away.
        let own = !map.meters().is_empty();
        if !own && self.given_meters {
            let inputs = Map::constant(map.rate(), 120.0, settings.per_bar, settings.unit);
            map.take_meters(&inputs);
        } else if !own {
            map.take_meters(&self.map);
        }
        self.given_meters = own;
        self.map = map;
        self.given = true;
        // The playhead keeps its beat: a timeline that takes over, or
        // changes a tempo later in the song, does not move it.
        self.frame = self.map.frame_at(at);
    }

    /// The beats are found again on the time in use, after a change of
    /// tempo, map or meter. The beat that was next is still to come, on
    /// whatever frame the change puts it, even behind the playhead, and so
    /// is every beat of the new grid after it; so is a beat of the new grid
    /// that the playhead has not reached, such as a bar line a new meter
    /// brings closer. None is given twice. Beats that were held back
    /// already (`owed`) are dropped: the playhead had passed them before.
    fn retime(&mut self, owed: bool) {
        self.next = match self.next {
            Some(next) if !owed => {
                let kept = self.map.tick_at(next.at);
                let ahead = self.first_ahead();
                Some(if kept.at < ahead.at { kept } else { ahead })
            }
            _ => None,
        };
    }

    /// The first beat the playhead has not passed, after the last given.
    fn first_ahead(&self) -> Tick {
        let mut tick = self.map.tick_from(self.frame);
        // A beat given a hair behind the playhead may still be found
        // there; the one after it is past it.
        if self.gave.is_some_and(|gave| tick.at <= gave + 1e-9) {
            tick = self.map.after(tick, 1);
        }
        tick
    }

    fn seek(&mut self, beat: f64) {
        // Requests and the seek input are held to this already; a loop's
        // start, from a wire, is held here.
        let beat = match beat.is_nan() {
            true => 0.0,
            false => beat.clamp(0.0, MAX_BEAT),
        };
        if self.given {
            self.frame = self.map.frame_at(beat);
        } else {
            // A glide under way goes on from where it had come to, for the
            // beats it had left, wherever the playhead goes.
            let at = self.position();
            let (left, to) = self.map.glide_at(at);
            let now = self.map.bpm_at(at);
            self.map.anchor(beat, self.frame, now, to, left);
        }
        self.place();
        self.news = 2;
    }

    /// The playhead was put where it is: the beats are found from there,
    /// and a block that held beats back may give beats again.
    fn place(&mut self) {
        self.next = None;
        self.gave = None;
        self.held = false;
        self.moved = true;
        self.late = None;
        self.goes = None;
    }

    fn apply(&mut self, command: Command) {
        let at = self.position();
        if self.led.is_some() && self.apply_led(command, at) {
            self.news = 2;
            return;
        }
        match (command, self.motion) {
            (Command::Play | Command::PlayOn(_), Motion::Stopped | Motion::Paused) => {
                self.origin = at;
                let meter = self.map.meter_at(at);
                let beats = self.seen.count_in as i64 * meter.per_bar as i64;
                self.motion = if beats > 0 {
                    Motion::Counting {
                        done: 0,
                        beats,
                        len: self.map.rate() * 60.0 / self.map.bpm_at(at) * meter.beat_len(),
                        per_bar: meter.per_bar,
                    }
                } else {
                    Motion::Playing
                };
                self.place();
            }
            (Command::Play | Command::PlayOn(_), _) => return,
            (Command::Pause, motion) if motion.rolls() => {
                self.motion = Motion::Paused;
                self.goes = None;
            }
            (Command::Pause, _) => return,
            (Command::Retune, _) => {
                if !self.given {
                    let (now, to) = (self.map.bpm_at(at), self.seen.bpm as f64);
                    self.map
                        .anchor(at, self.frame, now, to, self.seen.ramp as f64);
                    self.retime(false);
                }
            }
            (Command::Stop, Motion::Stopped) if self.map.frame_at(self.origin) == self.frame => {
                self.origin = 0.0;
                self.seek(0.0);
            }
            (Command::Stop, _) => {
                self.motion = Motion::Stopped;
                let origin = self.origin;
                self.seek(origin);
            }
            // The meters may have changed since it was asked: a bar that
            // no longer has the beat is not gone to.
            (Command::SeekBar(bar, beat), _) => match self.map.beat_of(bar, beat) {
                Some(at) => return self.apply(Command::Seek(at)),
                None => return,
            },
            (Command::Resume(left, seconds), motion) => {
                self.seek(left.beat);
                self.origin = left.origin;
                match (left.playing, seconds) {
                    (true, Some(seconds)) => {
                        self.motion = Motion::Playing;
                        self.advance(seconds);
                    }
                    (true, None) if !matches!(motion, Motion::Stopped) => {}
                    _ => self.motion = Motion::Paused,
                }
            }
            (Command::SeekAt(to, at_beat), Motion::Playing) => {
                // Asked for a moment too late: it is there as if it had been
                // in time, and what began on the way sounds at once.
                let past = at - at_beat;
                if past > 0.0 && past < 1.0 {
                    self.go_round(to + past);
                    self.late = Some(to);
                } else {
                    self.goes = Some((to, at_beat));
                }
                if let Some(led) = &mut self.led {
                    led.stays();
                }
            }
            (Command::SeekAt(to, _), _) => return self.apply(Command::Seek(to)),
            (Command::Stay, _) => {
                let led = self.led.as_mut().is_some_and(lead::Led::stays);
                if self.goes.take().is_none() && !led {
                    return;
                }
            }
            (Command::Seek(beat), motion) => {
                self.seek(beat);
                if !matches!(motion, Motion::Playing) {
                    // Where the seek landed, which a map may have put on
                    // a whole frame a hair from the beat asked.
                    self.origin = self.position();
                }
            }
            (Command::Round(from, to, late), motion) => {
                let back = self.along(Command::Into(from, to)).unwrap_or(0.0);
                // Before its end it comes round by itself.
                if back == 0.0 {
                    return;
                }
                self.seek(at + back);
                self.late = late.then_some(from);
                if let Some(led) = &mut self.led {
                    led.went(-back);
                }
                if !matches!(motion, Motion::Playing) {
                    self.origin = self.position();
                }
            }
            (Command::Into(..), _) => {
                if let Some(beats) = self.along(command) {
                    return self.apply(Command::Along(beats));
                }
            }
            (Command::Along(beats), motion) => {
                // Whoever follows it was put along too: it did not jump.
                let moved = self.moved;
                self.seek(at + beats);
                self.moved = moved;
                if let Some(led) = &mut self.led {
                    led.went(-beats);
                }
                if !matches!(motion, Motion::Playing) {
                    self.origin = self.position();
                }
            }
        }
        self.news = 2;
    }

    /// Put the playhead where it would be had it played for `seconds` more,
    /// round the loop as often as it would have gone.
    fn advance(&mut self, seconds: f64) {
        let start = self.frame;
        let mut frame = start + (seconds.max(0.0) * self.map.rate()).round() as i64;
        if let Some((from, to)) = self.seen.looped {
            let (from, to) = (self.map.frame_at(from), self.map.frame_at(to));
            if start < to && frame >= to && from < to {
                frame = from + (frame - to) % (to - from);
            }
        }
        self.seek(self.map.beat_at(frame as f64));
    }

    /// Run frames `t` to `end` of the block.
    fn span(&mut self, mut t: usize, end: usize, sink: &mut dyn Sink) {
        while t < end {
            match self.motion {
                Motion::Playing => t = self.play(t, end, sink),
                Motion::Waiting { until, clicks } => {
                    t = self.wait(until, clicks, t, end, sink);
                }
                Motion::Counting {
                    done,
                    beats,
                    len,
                    per_bar,
                } => {
                    let left = (beats as f64 * len).round() as i64 - done;
                    let stop = end.min(t + left.max(0) as usize);
                    // A beat whose frame rounds up to `done` is due now.
                    let mut k = (done as f64 / len).floor() as i64;
                    loop {
                        let at = (k as f64 * len).round() as i64;
                        if k >= beats || at >= done + (stop - t) as i64 {
                            break;
                        }
                        if at >= done {
                            let frame = t + (at - done) as usize;
                            sink.trigger(OUT_CLICK, frame, (k % per_bar as i64 + 1) as f32);
                            self.room = self.room.saturating_sub(1);
                        }
                        k += 1;
                    }
                    for (i, frame) in (t..stop).enumerate() {
                        let c = (done + i as i64) as f64 / len;
                        sink.phase(frame, (c - c.floor()) as f32);
                    }
                    let done = done + (stop - t) as i64;
                    t = stop;
                    if done >= (beats as f64 * len).round() as i64 {
                        self.motion = Motion::Playing;
                        self.place();
                        self.news = 2;
                    } else if let Motion::Counting { done: d, .. } = &mut self.motion {
                        *d = done;
                    }
                }
                Motion::Stopped | Motion::Paused => {
                    let phase = self.map.place(self.position()).phase as f32;
                    for frame in t..end {
                        sink.phase(frame, phase);
                    }
                    t = end;
                }
            }
        }
    }

    /// Play frames `t` to `end`, or to the loop's end when it comes first.
    /// Returns where it got to.
    fn play(&mut self, t: usize, end: usize, sink: &mut dyn Sink) -> usize {
        let wrap = self.wraps();
        let mut stop = end;
        let goes = self.goes_on(wrap);
        if let Some((_, on)) = goes {
            let room = (on - self.frame).clamp(0, (stop - t) as i64) as usize;
            stop = t + room;
        }
        // A place asked for while it follows a clock is gone to on its bar.
        let jump = self.jump_due(t, end);
        if let Some((_, on)) = jump {
            stop = stop.min(on);
        }
        let over = self.once.map(|beat| self.map.frame_at(beat));
        if let Some(at) = over {
            let room = (at - self.frame).clamp(0, (stop - t) as i64) as usize;
            stop = t + room;
        }
        if let Some((_, at)) = wrap {
            let room = (at - self.frame).min((stop - t) as i64) as usize;
            stop = t + room;
        }
        let last = self.frame + (stop - t) as i64;
        let mut tick = match self.next {
            Some(tick) => tick,
            None => self.first_ahead(),
        };
        // Beats are given in order. One whose frame is behind the playhead
        // (held back in a block before, or put there by a change of time)
        // is given on the frame reached. A block gives at most `BUNCH` on
        // one frame, and no more than its outputs carry; once one is held
        // back, the rest wait with it for the next block.
        while !self.held {
            let at = self.map.frame_at(tick.at).max(self.frame);
            if at >= last {
                break;
            }
            let frame = t + (at - self.frame) as usize;
            let bunch = match self.bunch {
                (on, n) if on == frame => n + 1,
                _ => 1,
            };
            if bunch > BUNCH || self.room == 0 {
                self.held = true;
                break;
            }
            self.bunch = (frame, bunch);
            self.room -= 1;
            let beat = tick.beat as f32;
            sink.trigger(OUT_BEAT, frame, beat);
            if tick.beat == 1 {
                sink.trigger(OUT_BAR, frame, tick.bar as f32);
            }
            sink.trigger(OUT_CLICK, frame, beat);
            self.gave = Some(tick.at);
            tick = self.map.after(tick, 1);
        }
        self.next = Some(tick);
        if stop > t {
            // It was where the round begins, and is here at once: what began
            // on the way is behind it, and new to whoever follows.
            let began = self.late.take().map(|beat| self.map.frame_at(beat));
            if let Some(began) = began.filter(|began| *began < self.frame) {
                sink.ran(t, &self.map, began, 0, true, 0.0);
                self.moved = false;
            }
            let between = self.led.as_ref().map_or(0.0, lead::Led::between);
            sink.ran(t, &self.map, self.frame, stop - t, self.moved, between);
            self.moved = false;
        }
        for (i, frame) in (t..stop).enumerate() {
            let beat = self.map.beat_at((self.frame + i as i64) as f64);
            sink.phase(frame, self.map.place(beat).phase as f32);
        }
        self.frame = last;
        match (wrap, jump, goes) {
            (_, Some((to, on)), _) if on == stop => self.jump(to),
            (_, _, Some((to, on))) if self.frame >= on => self.go_round(to),
            (Some((from, at)), ..) if self.frame >= at => {
                self.go_round(from);
            }
            _ => {}
        }
        if over.is_some_and(|at| self.frame >= at) {
            self.motion = Motion::Paused;
            self.ended = Some(stop);
            self.news = 2;
        }
        stop
    }

    /// Where the loop begins, and the frame it ends on. A playhead on that
    /// frame wraps at once; one past it plays on. A loop whose ends fall on
    /// one frame has no room to play round.
    fn wraps(&self) -> Option<(f64, i64)> {
        let (from, to) = self.seen.looped?;
        let at = self.map.frame_at(to);
        (self.frame <= at && self.map.frame_at(from) < at).then_some((from, at))
    }

    /// Where it goes next, and the frame it goes there on: that of the beat
    /// asked for, or the end of a loop before that.
    fn goes_on(&self, wrap: Option<(f64, i64)>) -> Option<(f64, i64)> {
        let (to, on) = self.goes?;
        let on = self.map.frame_at(on);
        Some((to, wrap.map_or(on, |(_, end)| on.min(end))))
    }

    /// Go there when the playhead is on that frame or past it, as
    /// [`Transport::play`] does on the frame it reaches it.
    fn go_at_once(&mut self) -> bool {
        let due = self
            .goes_on(self.wraps())
            .filter(|(_, on)| *on <= self.frame);
        if let Some((to, _)) = due {
            self.go_round(to);
        }
        due.is_some()
    }

    /// Back to the loop's start, or on to another part of the song: a clock it
    /// follows goes on meanwhile.
    fn go_round(&mut self, from: f64) {
        let at = self.position();
        self.seek(from);
        let now = self.position();
        if let Some(led) = &mut self.led {
            led.went(at - now);
        }
    }

    /// Go back to the loop's start when the playhead is on its end, as
    /// [`Transport::play`] does on the frame it reaches it.
    fn wrap_at_once(&mut self) {
        if let Some((from, _)) = self.wraps().filter(|(_, at)| *at == self.frame) {
            self.go_round(from);
        }
    }
}

/// Whether `map` can put the playhead on `beat`: the frame it gives that
/// beat reads back as that beat, to within a frame. A pin puts every beat
/// that its tempo before would reach late on the pin's frame, which reads
/// as the pinned beat.
fn holds(map: &Map, beat: f64) -> bool {
    let back = map.beat_at(map.frame_at(beat) as f64);
    let hair = map.bpm_at(beat).max(map.bpm_at(back)) / (map.rate() * 60.0);
    (back - beat).abs() <= hair
}

/// A number as a status line says it: to the thousandth, without a tail
/// of zeros.
fn round(value: f64) -> String {
    let text = format!("{value:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    text.to_string()
}

/// The transports of a running patch, by node.
#[derive(Default)]
pub struct Transports {
    nodes: BTreeMap<String, Transport>,
    first: Option<String>,
    /// The frame of the audio clock at which the block after the one
    /// under way starts.
    start: u64,
    /// Lines for clients: `<node> <status>`, the latest of each node, with
    /// how much changed.
    news: BTreeMap<String, u8>,
    /// Problems to say once: a map that could not be read.
    pub problems: Vec<String>,
    /// The first transport's pulses, while somebody plays to them.
    pub pulses: Option<Pulses>,
}

impl Transports {
    /// Keep the transports of the nodes that are still `ctl.transport`
    /// nodes, and make one for each new one.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: Vec<&str> = nodes.collect();
        let first = nodes.first().map(|node| node.to_string());
        if first != self.first {
            if let Some(was) = self.first() {
                was.let_go();
            }
            self.first = first;
        }
        self.nodes.retain(|node, _| nodes.contains(&node.as_str()));
        self.news.retain(|node, _| nodes.contains(&node.as_str()));
        for node in nodes {
            self.nodes.entry(node.to_string()).or_insert_with(|| {
                // The rate is the engine's, known on the first block.
                Transport::new(48_000.0)
            });
        }
    }

    /// The block of `frames` frames that starts at frame `start` of the
    /// audio clock begins.
    pub fn begin(&mut self, start: u64, frames: usize) {
        self.start = start + frames as u64;
        if let Some(pulses) = &mut self.pulses {
            pulses.begin();
        }
    }

    /// The transport nodes, by id.
    pub fn nodes(&self) -> impl Iterator<Item = (&String, &Transport)> {
        self.nodes.iter()
    }

    /// One transport, by its node.
    pub fn get(&self, node: &str) -> Option<&Transport> {
        self.nodes.get(node)
    }

    /// The patch's first transport: the one that follows another clock.
    pub fn first(&mut self) -> Option<&mut Transport> {
        self.nodes.get_mut(self.first.as_ref()?)
    }

    /// Ask a transport for something at the start of the next block.
    pub fn ask(&mut self, node: &str, command: Command) -> Result<(), String> {
        let found = self
            .nodes
            .get_mut(node)
            .ok_or_else(|| format!("node '{node}' is not a ctl.transport"))?;
        found.ask(command)
    }

    /// Have every transport stop with the next block, however much else waits
    /// for it.
    pub fn stop_all(&mut self) {
        for transport in self.nodes.values_mut() {
            transport.insist(Command::Stop);
        }
    }

    /// Play a transport's song once, from the next block on, as a render of
    /// the song does: the loop, the count-in and the click a person
    /// practises with are no part of the song. It pauses on the beat `end`,
    /// so that what plays along with it (a step sequencer, an arpeggio) is
    /// over with the song, and only what rings on is heard after it.
    pub fn play_once(&mut self, node: &str, end: f64) -> Result<(), String> {
        self.ask(node, Command::Play)?;
        if let Some(transport) = self.nodes.get_mut(node) {
            transport.once = Some(end);
        }
        Ok(())
    }

    /// A transport's status line: `transport <node> <status> frame=<n>`,
    /// where the frame is the frame of the audio clock at which the next
    /// block starts, which is when the status holds.
    pub fn line(&self, node: &str) -> Option<String> {
        let found = self.nodes.get(node)?;
        Some(format!(
            "transport {node} {} frame={}",
            found.status(),
            self.start
        ))
    }

    /// What clients should hear: a status line for each transport that
    /// changed. A change of tempo or meter alone is said only when `all`,
    /// so that a tempo that something moves on every block is said as
    /// often as a watched value; the rest is said at once.
    pub fn news(&mut self, all: bool) -> Vec<String> {
        let due: Vec<String> = self
            .news
            .iter()
            .filter(|(_, level)| all || **level >= 2)
            .map(|(node, _)| node.clone())
            .collect();
        due.iter()
            .filter_map(|node| {
                self.news.remove(node);
                self.line(node)
            })
            .collect()
    }

    /// The frames of the block that ran last on which a bar began, and how
    /// many frames a bar is at the tempo there. Of several transports the
    /// first that plays says it.
    pub fn bars(&self) -> (&[u32], f32) {
        let leads = |t: &&Transport| t.motion == Motion::Playing || t.bars.1 > 0;
        let Some(transport) = self.nodes.values().find(leads) else {
            return (&[], 0.0);
        };
        let (frames, many) = &transport.bars;
        let beats = transport.map.meter_at(transport.head.position).bar_len();
        let long = beats * 60.0 / transport.bpm().max(1e-3) * transport.map.rate();
        (&frames[..*many], long as f32)
    }

    /// Run one `ctl.transport` node for a block.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        self.run_with(node, step, io, None);
    }

    /// [`Transports::run`], telling `follower` where the playhead ran.
    pub fn run_with(
        &mut self,
        node: &str,
        step: &Step,
        io: &mut Io<'_>,
        follower: Option<&mut dyn Follower>,
    ) {
        let Some(transport) = self.nodes.get_mut(node) else {
            return;
        };
        let rate = io.sample_rate as f64;
        if transport.map.rate() != rate {
            let pending = std::mem::take(&mut transport.pending);
            *transport = Transport {
                pending,
                once: transport.once,
                led: transport.led.take().map(lead::Led::anew),
                ..Transport::new(rate)
            };
        }
        let value = |i: usize| step.ins.get(i).map_or(0.0, |input| io.value(input));
        let whole = |i: usize| value(i).round().max(1.0) as u32;
        let (from, to) = (value(IN_LOOP_FROM) as f64, value(IN_LOOP_TO) as f64);
        let settings = Settings {
            bpm: value(IN_BPM),
            ramp: value(IN_RAMP),
            per_bar: whole(IN_PER_BAR),
            unit: whole(IN_UNIT),
            count_in: match transport.once {
                Some(_) => 0,
                None => value(IN_COUNT_IN).round().max(0.0) as u32,
            },
            looped: (value(IN_LOOP) >= 0.5 && to > from && transport.once.is_none())
                .then_some((from, to)),
            autoplay: value(IN_AUTOPLAY) >= 0.5,
            map: step.ins.get(IN_MAP).map(|input| io.blob(input).clone()),
        };
        let lists = [IN_PLAY, IN_PAUSE, IN_STOP, IN_SEEK]
            .map(|i| step.ins.get(i).map_or(&[][..], |input| io.events(input)));
        let mut events = [(0, Command::Play); COMMANDS];
        let (count, far) = commands(lists, &mut events);
        if let Some(beat) = far {
            transport.problem = Some(format!(
                "a seek to beat {beat} is past beat {MAX_BEAT}, the furthest: it was not taken"
            ));
        }
        let events = &events[..count];
        // Each output's slot, by the manifest's order.
        let out = |i: usize| step.outs.get(i).copied();
        let leads = self.first.as_deref() == Some(node);
        let mut sink = IoSink {
            io,
            beat: out(OUT_BEAT),
            bar: out(OUT_BAR),
            click: out(OUT_CLICK).filter(|_| transport.once.is_none()),
            phase: out(OUT_PHASE),
            bars: Default::default(),
            node,
            follower,
            pulses: self.pulses.as_mut().filter(|_| leads),
            looped: settings.looped,
        };
        let frames = sink.io.frames;
        transport.block(settings, events, frames, &mut sink);
        let IoSink {
            io,
            follower,
            pulses,
            bars,
            ..
        } = sink;
        transport.bars = bars;
        if let Some(pulses) = pulses {
            let playing = transport.motion() == Motion::Playing;
            pulses.ended(frames, playing, transport.bpm(), rate);
        }
        if let Some(follower) = follower {
            follower.ended(node, frames, transport.motion() == Motion::Playing);
        }
        // The values hold for the block's first frame, as its triggers
        // and phase say what falls on each of its frames.
        let head = transport.head();
        let values = [
            (OUT_PLAYING, (head.motion == Motion::Playing) as u8 as f32),
            (
                OUT_COUNTING,
                matches!(
                    head.motion,
                    Motion::Counting { .. } | Motion::Waiting { .. }
                ) as u8 as f32,
            ),
            (OUT_POSITION, head.position as f32),
            (OUT_BPM, head.bpm as f32),
            (OUT_BAR_NUMBER, head.bar as f32),
            (OUT_BEAT_NUMBER, head.beat as f32),
            (OUT_BAR_START, head.bar_start as f32),
            (OUT_PER_BAR, head.meter.per_bar as f32),
            (OUT_UNIT, head.meter.unit as f32),
        ];
        for (i, v) in values {
            if let Some(slot) = out(i) {
                io.set_value(slot, v);
            }
        }
        if transport.news > 0 {
            let level = self.news.entry(node.to_string()).or_default();
            *level = (*level).max(transport.news);
            transport.news = 0;
        }
        if let Some(why) = transport.problem.take() {
            self.problems.push(format!("node '{node}': {why}"));
        }
    }
}

/// The most commands a block takes from the event inputs: all that the
/// four can carry.
const COMMANDS: usize = 4 * EVENTS_PER_BLOCK;

/// The commands of the event inputs `play`, `pause`, `stop` and `seek`, in
/// frame order, and on one frame in that order of the inputs, put in `out`:
/// how many, and the beat of a seek past [`MAX_BEAT`], which is left out.
/// Each list is in frame order already, so they are merged without a sort,
/// which could take memory.
fn commands(lists: [&[Event]; 4], out: &mut [(usize, Command); COMMANDS]) -> (usize, Option<f32>) {
    let mut at = [0usize; 4];
    let mut count = 0;
    let mut far = None;
    loop {
        let mut first: Option<(usize, u32)> = None;
        for (i, list) in lists.iter().enumerate() {
            if let Some(event) = list.get(at[i]) {
                if first.is_none_or(|(_, frame)| event.frame < frame) {
                    first = Some((i, event.frame));
                }
            }
        }
        let Some((i, frame)) = first else {
            return (count, far);
        };
        let event = lists[i][at[i]];
        at[i] += 1;
        let command = match i {
            0 => Command::Play,
            1 => Command::Pause,
            2 => Command::Stop,
            _ => {
                let beat = f32::from_bits(event.data[0]).max(0.0);
                if beat as f64 > MAX_BEAT {
                    far = Some(beat);
                    continue;
                }
                Command::Seek(beat as f64)
            }
        };
        if count < out.len() {
            out[count] = (frame as usize, command);
            count += 1;
        }
    }
}

/// A block's outputs in the engine's buffers, and who follows the playhead.
struct IoSink<'a, 'b, 'c, 'd, 'e> {
    io: &'a mut Io<'b>,
    beat: Option<Slot>,
    bar: Option<Slot>,
    click: Option<Slot>,
    phase: Option<Slot>,
    bars: ([u32; BUNCH], usize),
    node: &'c str,
    follower: Option<&'d mut dyn Follower>,
    pulses: Option<&'e mut Pulses>,
    looped: Option<(f64, f64)>,
}

impl Sink for IoSink<'_, '_, '_, '_, '_> {
    fn trigger(&mut self, out: usize, frame: usize, value: f32) {
        if let (OUT_BAR, (bars, many)) = (out, &mut self.bars) {
            if let Some(bar) = bars.get_mut(*many) {
                (*bar, *many) = (frame as u32, *many + 1);
            }
        }
        let slot = match out {
            OUT_BEAT => self.beat,
            OUT_BAR => self.bar,
            _ => self.click,
        };
        if let Some(slot) = slot {
            self.io.emit(
                slot,
                Event {
                    frame: frame as u32,
                    data: [value.to_bits(), 0, 0],
                },
            );
        }
    }

    fn phase(&mut self, frame: usize, phase: f32) {
        if let Some(slot) = self.phase {
            if let Some(sample) = self.io.stream_out(slot).get_mut(frame) {
                *sample = phase;
            }
        }
    }

    fn ran(&mut self, at: usize, map: &Map, from: i64, frames: usize, moved: bool, between: f64) {
        if let Some(follower) = self.follower.as_deref_mut() {
            follower.ran(self.node, at, map, from, frames, moved, between);
        }
        if let Some(pulses) = self.pulses.as_deref_mut() {
            pulses.ran(at, map, from, frames, moved, self.looped);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48_000.0;

    /// What blocks gave: every trigger, by output, on its frame of the
    /// transport's whole run, and the last phase.
    #[derive(Default)]
    struct Heard {
        start: u64,
        beats: Vec<(u64, f32)>,
        bars: Vec<(u64, f32)>,
        clicks: Vec<(u64, f32)>,
        moves: usize,
    }

    impl Sink for Heard {
        fn ran(&mut self, _: usize, _: &Map, _: i64, _: usize, moved: bool, _: f64) {
            self.moves += usize::from(moved);
        }
        fn trigger(&mut self, out: usize, frame: usize, value: f32) {
            let at = (self.start + frame as u64, value);
            match out {
                OUT_BEAT => self.beats.push(at),
                OUT_BAR => self.bars.push(at),
                _ => self.clicks.push(at),
            }
        }
        fn phase(&mut self, _: usize, _: f32) {}
    }

    fn settings(bpm: f32) -> Settings {
        Settings {
            bpm,
            per_bar: 4,
            unit: 4,
            autoplay: true,
            ..Settings::default()
        }
    }

    #[test]
    fn a_transport_goes_on_where_the_one_before_it_would_be() {
        let mut s = settings(120.0);
        let mut one = Transport::new(RATE);
        run(&mut one, &s, &mut Heard::default(), 60_000, 64);
        let left = one.left().unwrap();
        assert!(left.playing && left.beat > 2.4 && left.origin == 0.0);
        let next = |s: &Settings, left, seconds| {
            let mut t = Transport::new(RATE);
            t.ask(Command::Resume(left, seconds)).unwrap();
            let mut heard = Heard::default();
            run(&mut t, s, &mut heard, 64, 64);
            (t.left(), t.position() - 64.0 / 24_000.0, heard)
        };
        // Two seconds are four beats, with no count-in though one is set.
        s.count_in = 2;
        s.autoplay = false;
        let (now, at, _) = next(&s, left, Some(2.0));
        assert!((at - left.beat - 4.0).abs() < 1e-3, "{at}");
        assert_eq!((now.unwrap().playing, now.unwrap().origin), (true, 0.0));
        // Round a loop of three beats as often as it would have gone.
        s.looped = Some((1.0, 4.0));
        let (_, at, _) = next(&s, left, Some(5.0));
        assert!((at - left.beat - 1.0).abs() < 1e-3, "{at}");
        // One that had passed the loop's end plays on past it.
        let past = Left { beat: 6.0, ..left };
        let (_, at, _) = next(&s, past, Some(1.0));
        assert!((at - 8.0).abs() < 1e-3, "{at}");
        // A beat it comes back on is given.
        s.looped = None;
        let on = Left { beat: 2.0, ..left };
        assert_eq!(next(&s, on, Some(1.0)).2.beats.len(), 1);
        // With no time said it stands there, unless it plays by itself.
        assert!(!next(&s, left, None).0.unwrap().playing);
        let stood = Left {
            playing: false,
            ..left
        };
        s.count_in = 0;
        s.autoplay = true;
        assert!(next(&s, left, None).0.unwrap().playing);
        assert!(!next(&s, stood, Some(1.0)).0.unwrap().playing);
        // One that stands at its start has nothing to be gone on with.
        assert_eq!(Transport::new(RATE).left(), None);
    }

    #[test]
    fn a_song_played_once_pauses_on_the_frame_of_its_end() {
        // Beat 3 at 120 BPM is frame 72,000, which is no block's first.
        let (block, end) = (448usize, 72_000u64);
        let mut t = Transport::new(RATE);
        t.once = Some(3.0);
        let s = settings(120.0);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, end / 448 * 448, 448);
        assert_eq!((t.motion(), t.ended()), (Motion::Playing, None));
        t.block(s.clone(), &[], block, &mut heard);
        assert_eq!(t.motion(), Motion::Paused);
        assert_eq!(t.ended(), Some((end % 448) as usize));
        assert_eq!(t.position(), 3.0);
        // The beat on the end is the next one's, and it stands there.
        assert_eq!(heard.beats.len(), 3);
        run(&mut t, &s, &mut heard, 48_000, 448);
        assert_eq!((t.position(), t.ended()), (3.0, None));
        assert_eq!(heard.beats.len(), 3);
    }

    /// Run `frames` frames in blocks of `block`.
    fn run(t: &mut Transport, s: &Settings, heard: &mut Heard, frames: u64, block: u64) {
        let end = heard.start + frames;
        while heard.start < end {
            let n = block.min(end - heard.start) as usize;
            t.block(s.clone(), &[], n, heard);
            heard.start += n as u64;
        }
    }

    /// `round(n / d)` for whole numbers, halves away from zero.
    fn ratio(n: i128, d: i128) -> i128 {
        (2 * n + d).div_euclid(2 * d)
    }

    /// A tempo that came in as a number of the engine, exactly: its
    /// whole mantissa and the power of two it is divided by.
    fn exact(bpm: f32) -> (i128, i128) {
        let (mut m, mut d) = (bpm as f64, 1i128);
        while m.fract() != 0.0 {
            m *= 2.0;
            d *= 2;
        }
        (m as i128, d)
    }

    /// The spans a follower is told, as frames of the whole run, and the
    /// whole beats each puts on a frame, worked out as a follower would.
    #[derive(Default)]
    struct Spans {
        start: u64,
        beats: Vec<(u64, f32)>,
        spans: Vec<(u64, usize)>,
        /// Where each span starts, as a beat, and whether it was moved there.
        starts: Vec<(f64, bool)>,
        found: Vec<u64>,
    }

    impl Sink for Spans {
        fn trigger(&mut self, out: usize, frame: usize, value: f32) {
            if out == OUT_BEAT {
                self.beats.push((self.start + frame as u64, value));
            }
        }
        fn phase(&mut self, _: usize, _: f32) {}
        fn ran(&mut self, at: usize, map: &Map, from: i64, frames: usize, moved: bool, _: f64) {
            self.spans.push((self.start + at as u64, frames));
            self.starts.push((map.beat_at(from as f64), moved));
            let first = map.beat_at(from as f64 - 1.0).floor().max(0.0) as i64;
            let last = map.beat_at((from + frames as i64) as f64 + 1.0).ceil() as i64;
            for beat in first..=last {
                let f = map.frame_at(beat as f64);
                if f >= from && f < from + frames as i64 {
                    self.found.push(self.start + (at as i64 + f - from) as u64);
                }
            }
        }
    }

    #[test]
    fn a_follower_finds_each_beat_on_the_frame_of_its_trigger() {
        // A glide, a seek in the middle of a block and a loop: the spans
        // tile the frames played, and a beat worked out from a span falls
        // where the transport gives its trigger. Only a play, the seek and
        // each wrap move the playhead; the glide does not.
        let mut t = Transport::new(RATE);
        let mut s = settings(97.0);
        s.ramp = 0.0;
        let mut heard = Spans::default();
        let mut blocks = 0;
        while heard.start < 48_000 * 20 {
            blocks += 1;
            if blocks == 200 {
                s.bpm = 151.3;
                s.ramp = 6.0;
            }
            if blocks == 400 {
                s.looped = Some((3.0, 9.5));
            }
            let events: &[(usize, Command)] = match blocks {
                300 => &[(17, Command::Seek(5.25))],
                _ => &[],
            };
            t.block(s.clone(), events, 64, &mut heard);
            heard.start += 64;
        }
        // Whole beats, in 4/4: every beat trigger is one.
        let triggers: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert!(triggers.len() > 40, "{}", triggers.len());
        assert_eq!(heard.found, triggers);
        // The spans tile the run, with a cut at the seek and at each wrap.
        let played: usize = heard.spans.iter().map(|s| s.1).sum();
        assert_eq!(played as u64, 48_000 * 20);
        for pair in heard.spans.windows(2) {
            assert_eq!(pair[0].0 + pair[0].1 as u64, pair[1].0);
        }
        let cut = heard.spans.iter().position(|s| s.0 == 299 * 64 + 17);
        let cut = cut.expect("a cut at the seek");
        assert!((heard.starts[cut].0 - 5.25).abs() < 1e-3);
        // The loop wraps from inside it, back to its start, more than once.
        let moved: Vec<usize> = (0..heard.starts.len())
            .filter(|i| heard.starts[*i].1)
            .collect();
        assert_eq!(moved[..2], [0, cut]);
        assert!(moved.len() > 3, "{moved:?}");
        for i in &moved[2..] {
            assert!(
                (heard.starts[*i].0 - 3.0).abs() < 1e-3,
                "{:?}",
                heard.starts[*i]
            );
        }
    }

    #[test]
    fn beats_do_not_drift_over_ten_minutes_at_an_odd_tempo() {
        let bpm = 133.33_f32;
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let s = settings(bpm);
        run(&mut t, &s, &mut heard, 48_000 * 600, 64);
        // Beat k falls on round(k * 48000 * 60 / bpm), in whole numbers.
        let (m, d) = exact(bpm);
        let expected: Vec<u64> = (0..)
            .map(|k: i128| ratio(k * 48_000 * 60 * d, m) as u64)
            .take_while(|f| *f < 48_000 * 600)
            .collect();
        assert_eq!(expected.len(), 1334);
        let got: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert_eq!(got, expected);
        // The last beat is where ten minutes of exact arithmetic put it.
        assert_eq!(*got.last().unwrap(), 28_793_519);
        let numbers: Vec<f32> = heard.beats.iter().take(6).map(|b| b.1).collect();
        assert_eq!(numbers, [1.0, 2.0, 3.0, 4.0, 1.0, 2.0]);
        let bars: Vec<(u64, f32)> = heard.bars.iter().take(2).copied().collect();
        assert_eq!(bars, [(0, 1.0), (expected[4], 2.0)]);
        assert_eq!(heard.clicks, heard.beats);
        // The block size changes nothing.
        let mut odd = Transport::new(RATE);
        let mut again = Heard::default();
        run(&mut odd, &s, &mut again, 48_000 * 600, 37);
        assert_eq!(again.beats, heard.beats);
    }

    #[test]
    fn beats_follow_a_map_of_tempo_changes_exactly() {
        let text = "tempo 0 133.33; tempo 16 97.5; tempo 40 171.17; meter 0 4/4; meter 16 7/8";
        let mut s = settings(120.0);
        s.map = Some(Blob::from(text.as_bytes()));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 48_000 * 60, 64);
        // Each tempo's frame is whole, found from the one before; a beat is
        // found from the tempo it falls in. Tempos as tenths: 1333.3 BPM
        // is 133330/1000.
        let tempos = [(0i128, 133_330i128), (16, 97_500), (40, 171_170)];
        let frames_per = |bpm: i128, beats_x2: i128| -> (i128, i128) {
            // beats_x2 halves of a beat at bpm/1000 BPM: frames as n / d.
            (beats_x2 * 48_000 * 60 * 1000, 2 * bpm)
        };
        let mut starts = vec![0i128];
        for i in 1..tempos.len() {
            let (beat0, bpm) = tempos[i - 1];
            let (n, d) = frames_per(bpm, 2 * (tempos[i].0 - beat0));
            starts.push(starts[i - 1] + ratio(n, d));
        }
        // Beats of the meter: quarters to beat 16, then eighths.
        let mut expected = Vec::new();
        let mut halves = 0i128;
        loop {
            let at = tempos.iter().rposition(|(b, _)| 2 * b <= halves).unwrap();
            let (n, d) = frames_per(tempos[at].1, halves - 2 * tempos[at].0);
            let frame = starts[at] + ratio(n, d);
            if frame >= 48_000 * 60 {
                break;
            }
            expected.push(frame as u64);
            halves += if halves < 32 { 2 } else { 1 };
        }
        let got: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert_eq!(got, expected);
        // Bar 5 starts the 7/8 at beat 16, and has seven beats.
        let bar5 = heard.bars.iter().position(|b| b.1 == 5.0).unwrap();
        let (at, _) = heard.bars[bar5];
        assert_eq!(at as i128, starts[1]);
        assert_eq!(heard.bars[bar5 + 1].0, expected[16 + 7]);
    }

    #[test]
    fn a_loop_wraps_on_its_exact_frame() {
        let mut s = settings(120.0);
        s.looped = Some((1.0, 3.0));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 24_000 * 7, 100);
        // Beat 0, 1 and 2 play; at beat 3 (frame 72000) it is at beat 1
        // again, and so on every 48000 frames.
        let got: Vec<(u64, f32)> = heard.beats.clone();
        assert_eq!(
            got,
            [
                (0, 1.0),
                (24_000, 2.0),
                (48_000, 3.0),
                (72_000, 2.0),
                (96_000, 3.0),
                (120_000, 2.0),
                (144_000, 3.0)
            ]
        );
        // Frame 168000 is beat 3 again, which is beat 1.
        assert!((t.position() - 1.0).abs() < 1e-9, "{}", t.position());
    }

    #[test]
    fn a_count_in_clicks_and_then_plays() {
        let mut s = settings(120.0);
        s.count_in = 1;
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 96_000 - 64, 64);
        assert!(matches!(t.motion(), Motion::Counting { .. }));
        assert!(heard.beats.is_empty(), "no beat while counting in");
        run(&mut t, &s, &mut heard, 24_000 + 128, 64);
        assert_eq!(t.motion(), Motion::Playing);
        let clicks: Vec<(u64, f32)> = heard.clicks.clone();
        assert_eq!(
            clicks,
            [
                (0, 1.0),
                (24_000, 2.0),
                (48_000, 3.0),
                (72_000, 4.0),
                (96_000, 1.0),
                (120_000, 2.0)
            ]
        );
        assert_eq!(heard.beats, [(96_000, 1.0), (120_000, 2.0)]);
        assert_eq!(heard.bars, [(96_000, 1.0)]);
    }

    #[test]
    fn beats_are_on_their_frames_in_blocks_of_one_frame() {
        let s = settings(133.33);
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 48_000 * 20, 1);
        let (m, d) = exact(133.33);
        let expected: Vec<u64> = (0..)
            .map(|k: i128| ratio(k * 48_000 * 60 * d, m) as u64)
            .take_while(|f| *f < 48_000 * 20)
            .collect();
        let got: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert_eq!(got, expected);
    }

    #[test]
    fn a_count_in_clicks_on_its_frames_whatever_the_blocks() {
        let mut s = settings(133.33);
        s.count_in = 2;
        let len = 48_000.0 * 60.0 / 133.33f32 as f64;
        let expected: Vec<u64> = (0..8).map(|k| (k as f64 * len).round() as u64).collect();
        for block in [1, 7, 64] {
            let mut t = Transport::new(RATE);
            let mut heard = Heard::default();
            run(&mut t, &s, &mut heard, (8.0 * len) as u64 - 1, block);
            let got: Vec<u64> = heard.clicks.iter().map(|c| c.0).collect();
            assert_eq!(got, expected, "blocks of {block}");
        }
    }

    #[test]
    fn stop_returns_to_where_play_started_and_pause_holds() {
        let s = Settings {
            autoplay: false,
            ..settings(120.0)
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.ask(Command::Seek(8.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.motion(), Motion::Stopped);
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert!((t.position() - 9.0).abs() < 1e-9);
        t.ask(Command::Pause).unwrap();
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert!((t.position() - 9.0).abs() < 1e-9, "a pause holds");
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 12_000, 64);
        assert!((t.position() - 9.5).abs() < 1e-9, "play continues");
        t.ask(Command::Stop).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert!((t.position() - 9.0).abs() < 1e-9, "stop goes back");
        t.ask(Command::Stop).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.position(), 0.0, "a second stop goes to the start");
        // A seek while playing lands on its frame, and its beat is given.
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        let at = heard.start;
        t.block(s.clone(), &[(10, Command::Seek(4.0))], 64, &mut heard);
        assert_eq!(heard.beats.last(), Some(&(at + 10, 1.0)));
        assert_eq!(heard.bars.last(), Some(&(at + 10, 2.0)));
    }

    #[test]
    fn what_plays_goes_on_in_another_place_without_a_jump() {
        assert_eq!(
            Command::parse(&["along", "-4"]),
            Some(Ok(Command::Along(-4.0)))
        );
        assert!(Command::parse(&["along", "1e12"]).unwrap().is_err());
        assert_eq!(Command::parse(&["along", "x"]), None);
        let s = settings(120.0);
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 30_016, 64);
        let at = t.position();
        let given = heard.beats.len();
        t.ask(Command::Along(16.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        let step = 64.0 / 24_000.0;
        assert!((t.position() - at - 16.0 - step).abs() < 1e-9);
        assert_eq!(heard.beats.len(), given, "no beat is given twice");
        // The next beat comes when it would have.
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert_eq!(heard.beats[given].0, 48_000);
        t.ask(Command::Along(-16.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        let played = heard.start as f64 / 24_000.0;
        assert!((t.position() - played).abs() < 1e-9);
        assert_eq!(heard.moves, 1, "nobody was told of a jump but at the start");
        t.ask(Command::Along(-100.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert!((t.position() - step).abs() < 1e-9, "not before the start");
        // Rounds that were laid out are one again: it is in the same place of it.
        assert_eq!(
            Command::parse(&["along", "into", "8", "12"]),
            Some(Ok(Command::Into(8.0, 12.0)))
        );
        assert_eq!(
            Command::parse(&["seek", "into", "8", "12", "late"]),
            Some(Ok(Command::Round(8.0, 12.0, true)))
        );
        for word in ["along", "seek"] {
            assert!(Command::parse(&[word, "into", "8", "8"]).unwrap().is_err());
        }
        for (from, to) in [
            (6.0, 6.0),
            (8.0, 8.0),
            (11.5, 11.5),
            (12.0, 8.0),
            (21.0, 9.0),
        ] {
            t.ask(Command::Seek(from)).unwrap();
            run(&mut t, &s, &mut heard, 64, 64);
            t.ask(Command::Along(-step)).unwrap();
            t.ask(Command::Into(8.0, 12.0)).unwrap();
            run(&mut t, &s, &mut heard, 64, 64);
            assert!(
                (t.position() - to - step).abs() < 1e-6,
                "from {from} to {}, not {to}",
                t.position()
            );
        }
    }

    #[test]
    fn a_tempo_change_carries_on_from_where_it_is() {
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 36_000, 64);
        // Changed at frame 36000, half way through beat 1.
        let at = t.position();
        let changed = heard.start;
        s.bpm = 60.0;
        run(&mut t, &s, &mut heard, 64, 64);
        let after = t.position();
        let step = 64.0 / 48_000.0; // a block at 60 BPM, in beats
        assert!((after - at - step).abs() < 1e-9, "{at} {after}");
        // Beat 2 comes at 60 BPM from there: (2 - at) beats of 48000.
        run(&mut t, &s, &mut heard, 48_000, 64);
        let expected = changed + ((2.0 - at) * 48_000.0).round() as u64;
        assert_eq!(heard.beats[2].0, expected);
        assert_eq!(t.bpm(), 60.0);
    }

    #[test]
    fn a_ramp_glides_to_the_new_tempo() {
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 64, 64);
        s.bpm = 180.0;
        s.ramp = 4.0;
        run(&mut t, &s, &mut heard, 24_000, 64);
        let mid = t.bpm();
        assert!(mid > 120.0 && mid < 180.0, "{mid}");
        run(&mut t, &s, &mut heard, 48_000 * 3, 64);
        assert!(t.position() > 5.0);
        assert!((t.bpm() - 180.0).abs() < 1e-9);
        // Four beats from 120 to 180 BPM, straight in beats per frame, take
        // ln(1.5) / ((1/16000 - 1/24000) / 4) frames. The glide started at
        // frame 64, at beat 64/24000; beat 5 is after it, at 180 BPM.
        let q0 = 64.0 / 24_000.0;
        let glide = (libm::log(1.5) / ((1.0 / 16_000.0 - 1.0 / 24_000.0) / 4.0)).round() as u64;
        let five = 64 + glide + ((1.0 - q0) * 16_000.0f64).round() as u64;
        assert_eq!(heard.beats[5], (five, 2.0));
    }

    #[test]
    fn a_meter_change_takes_the_bar_it_is_in() {
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 24_000 * 5, 64);
        // In bar 2, beat 2: from bar 2 on, bars have three beats.
        s.per_bar = 3;
        run(&mut t, &s, &mut heard, 24_000 * 6, 64);
        let bars: Vec<(u64, f32)> = heard.bars.clone();
        assert_eq!(
            bars,
            [(0, 1.0), (96_000, 2.0), (168_000, 3.0), (240_000, 4.0)]
        );
    }

    #[test]
    fn a_seek_to_a_bar_goes_there_in_the_meters_it_has() {
        assert_eq!(
            Command::parse(&["seek", "3:1"]),
            Some(Ok(Command::SeekBar(3, 1)))
        );
        for word in ["0:1", "1:0"] {
            let said = Command::parse(&["seek", word]).unwrap().unwrap_err();
            assert!(said.contains("from 1"), "{word}: {said}");
        }
        assert_eq!(Command::parse(&["seek", "3:x"]), None);
        // Bar 1 in 4/4, then 3/4 from bar 2 on: bar 3 starts on beat 7, not 6.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 24_000 * 5, 64);
        s.per_bar = 3;
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::SeekBar(3, 1)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert!(
            (t.position() - 7.0 - 64.0 / 24_000.0).abs() < 1e-9,
            "{}",
            t.position()
        );
        // A bar of three beats has no fourth, and says its meter.
        let said = t.ask(Command::SeekBar(2, 4)).unwrap_err();
        assert!(said.contains("3/4"), "{said}");
        // Under a tempo map, a bar is the map's.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        s.autoplay = false;
        s.map = Some(Blob::from(
            "tempo 0 120; meter 0 4/4; meter 4 6/8".as_bytes(),
        ));
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::SeekBar(3, 2)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert!((t.position() - 7.5).abs() < 1e-6, "{}", t.position());
    }

    /// The meter a transport is in at its playhead, as `n/d`.
    fn meter(t: &Transport) -> String {
        let m = t.map().meter_at(t.position());
        format!("{}/{}", m.per_bar, m.unit)
    }

    #[test]
    fn the_inputs_give_the_meter_again_when_a_map_drops_its_meters() {
        // What replaces a map in 7/8, with the inputs at 3/4 all along.
        let after = [
            Some("tempo 0 120"),
            Some(""),
            None,
            Some("tempo 0 nonsense"),
        ];
        for then in after {
            let mut t = Transport::new(RATE);
            let mut heard = Heard::default();
            let mut s = settings(120.0);
            s.per_bar = 3;
            s.map = Some(Blob::from("tempo 0 120; meter 0 7/8".as_bytes()));
            run(&mut t, &s, &mut heard, 48_000, 64);
            assert_eq!(meter(&t), "7/8");
            s.map = then.map(|text| Blob::from(text.as_bytes()));
            run(&mut t, &s, &mut heard, 64, 64);
            assert_eq!(meter(&t), "3/4", "after {then:?}");
            assert!(t.status().contains("meter=3/4"), "{}", t.status());
            // The bars that follow have three quarters.
            let from = heard.bars.len();
            run(&mut t, &s, &mut heard, 24_000 * 7, 64);
            let bars: Vec<u64> = heard.bars[from..].iter().map(|b| b.0).collect();
            assert!(bars.len() >= 2, "after {then:?}: {bars:?}");
            assert!(
                bars.windows(2).all(|w| w[1] - w[0] == 72_000),
                "after {then:?}: {bars:?}"
            );
        }
    }

    #[test]
    fn a_map_without_meters_keeps_the_meter_the_inputs_made() {
        // A meter the inputs changed mid-song is kept when a tempo-only map
        // takes over, and when another tempo-only map follows it.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 24_000 * 5, 64);
        s.per_bar = 3;
        run(&mut t, &s, &mut heard, 64, 64);
        for text in ["tempo 0 120", "tempo 0 90"] {
            s.map = Some(Blob::from(text.as_bytes()));
            run(&mut t, &s, &mut heard, 64, 64);
            assert_eq!(meter(&t), "3/4", "{text}");
            assert_eq!(t.map().meters().len(), 2, "{text}: bar 1 is still 4/4");
        }
    }

    #[test]
    fn a_request_past_what_waits_is_refused_not_dropped() {
        let mut t = Transport::new(RATE);
        for _ in 0..PENDING {
            t.ask(Command::Play).unwrap();
        }
        let why = t.ask(Command::Stop).unwrap_err();
        assert!(why.contains("ask again"), "{why}");
        // After the block there is room again, and the stop is taken.
        let s = settings(120.0);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::Stop).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.motion(), Motion::Stopped);
        // What the engine itself needs is never refused.
        for _ in 0..PENDING {
            t.ask(Command::Play).unwrap();
        }
        t.insist(Command::Stop);
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.motion(), Motion::Stopped);
    }

    fn events(frames: &[u32], data: u32) -> Vec<Event> {
        frames
            .iter()
            .map(|frame| Event {
                frame: *frame,
                data: [data, 0, 0],
            })
            .collect()
    }

    #[test]
    fn every_command_of_the_four_inputs_is_taken_in_frame_order() {
        // A full play input does not crowd out the pause before its events.
        let play = events(&[10; EVENTS_PER_BLOCK], 0);
        let pause = events(&[3], 0);
        let stop = events(&[10, 20], 0);
        let seek = events(&[10, 63], 4.0f32.to_bits());
        let mut out = [(0, Command::Play); COMMANDS];
        let (count, far) = commands([&play, &pause, &stop, &seek], &mut out);
        assert_eq!(count, EVENTS_PER_BLOCK + 5);
        assert_eq!(far, None);
        assert_eq!(out[0], (3, Command::Pause));
        assert!(out[1..=EVENTS_PER_BLOCK]
            .iter()
            .all(|c| *c == (10, Command::Play)));
        // On one frame, in the order of the inputs.
        assert_eq!(
            out[EVENTS_PER_BLOCK + 1..count],
            [
                (10, Command::Stop),
                (10, Command::Seek(4.0)),
                (20, Command::Stop),
                (63, Command::Seek(4.0))
            ]
        );
    }

    #[test]
    fn another_part_comes_next_on_its_very_frame() {
        let asked = |words: &str| {
            let words: Vec<&str> = words.split(' ').collect();
            Command::parse(&words).unwrap().unwrap()
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = Settings {
            autoplay: false,
            ..settings(120.0)
        };
        // Half a second a beat. It stands: it goes there at once.
        t.ask(asked("seek 2 at 8")).unwrap();
        run(&mut t, &s, &mut heard, 640, 64);
        assert_eq!((t.position(), t.goes), (2.0, None));
        t.ask(Command::Play).unwrap();
        t.ask(asked("seek 32 at 4")).unwrap();
        run(&mut t, &s, &mut heard, 23_936, 64);
        assert!(t.status().ends_with(" goes=32@4"), "{}", t.status());
        t.news = 0;
        // Beat 4 is two beats on, in the middle of a block, and beat 32 is
        // heard on its frame.
        heard.beats.clear();
        run(&mut t, &s, &mut heard, 48_000, 64);
        assert_eq!(t.news, 2);
        assert!(!t.status().contains("goes"), "{}", t.status());
        let beats: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert!(beats.windows(2).all(|b| b[1] - b[0] == 24_000), "{beats:?}");
        // Beat 32 is the first of bar 9.
        assert_eq!(heard.bars.last().map(|bar| bar.1), Some(9.0));
        assert_eq!(t.position(), 32.0 + (2.0 * 71_936.0 / 48_000.0 - 2.0));

        // The end of a loop before that beat is where it goes on, not round.
        s.looped = Some((32.0, 36.0));
        t.ask(asked("seek 8 at 48")).unwrap();
        run(&mut t, &s, &mut heard, 24_000 * 4, 64);
        assert!((8.0..12.0).contains(&t.position()), "{}", t.position());
        // Called off, by name, by a seek, a pause and a stop.
        s.looped = None;
        for word in ["stay", "seek 9", "pause", "stop"] {
            t.ask(Command::Play).unwrap();
            t.ask(asked("seek 64 at 1000")).unwrap();
            run(&mut t, &s, &mut heard, 64, 64);
            assert_eq!(t.goes, Some((64.0, 1000.0)));
            t.ask(asked(word)).unwrap();
            run(&mut t, &s, &mut heard, 64, 64);
            assert_eq!(t.goes, None, "{word}");
        }
        // Asked a moment late, it is where it would have been.
        t.ask(asked("seek 16")).unwrap();
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 4800, 64);
        t.ask(asked("seek 40 at 16")).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        let there = 40.0 + 4864.0 / 24_000.0;
        assert!((t.position() - there).abs() < 1e-4, "{}", t.position());
        assert!(Command::parse(&["seek", "4", "at", "1e9"])
            .unwrap()
            .is_err());
    }

    #[test]
    fn a_seek_past_the_furthest_beat_is_refused_and_the_transport_runs_on() {
        for word in ["1e20", "100000001", "inf", "-1"] {
            let said = Command::parse(&["seek", word]).unwrap().unwrap_err();
            assert!(said.contains("from 0 to"), "{word}: {said}");
        }
        assert_eq!(
            Command::parse(&["seek", "1e8"]),
            Some(Ok(Command::Seek(1e8)))
        );
        assert_eq!(Command::parse(&["seek", "x"]), None);
        // On the seek input it is left out, and said.
        let far = events(&[5], 1e20f32.to_bits());
        let mut out = [(0, Command::Play); COMMANDS];
        let (count, said) = commands([&[], &[], &[], &far], &mut out);
        assert_eq!((count, said), (0, Some(1e20)));
        // The furthest beat that may be asked plays, beats and all.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.ask(Command::Seek(MAX_BEAT)).unwrap();
        run(&mut t, &settings(120.0), &mut heard, 48_000, 64);
        assert_eq!(heard.beats.len(), 2);
        assert!(
            (t.position() - MAX_BEAT - 2.0).abs() < 1e-6,
            "{}",
            t.position()
        );
    }

    #[test]
    fn a_beat_given_before_a_tempo_change_is_not_given_again() {
        // At 100.9 BPM beat 1 falls on frame 28543, the last of a block of
        // 64; the next block starts at 999 BPM, a hair after the beat.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(100.9);
        run(&mut t, &s, &mut heard, 28_544, 64);
        assert_eq!(heard.beats, [(0, 1.0), (28_543, 2.0)]);
        s.bpm = 999.0;
        run(&mut t, &s, &mut heard, 6_000, 64);
        let numbers: Vec<f32> = heard.beats.iter().map(|b| b.1).collect();
        assert_eq!(numbers[..4], [1.0, 2.0, 3.0, 4.0], "{:?}", heard.beats);
        // Beat 2 comes at 999 BPM from where the change found it.
        let at = 28_544.0 / (48_000.0 * 60.0 / 100.9f32 as f64);
        let two = 28_544 + ((2.0 - at) * 48_000.0 * 60.0 / 999.0).round() as u64;
        assert_eq!(heard.beats[2].0, two);
        // A beat the change puts a hair behind the playhead is given on
        // the change's frame, not lost: 999 BPM down to 10.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(999.0);
        // Beat 1 at 999 BPM is frame 2882.88: given on 2883. Stop on 2883,
        // a hair past the beat's own place, which is not given yet.
        run(&mut t, &s, &mut heard, 2_883, 2_883);
        assert_eq!(heard.beats, [(0, 1.0)]);
        s.bpm = 10.0;
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(heard.beats, [(0, 1.0), (2_883, 2.0)]);
    }

    #[test]
    fn a_stop_after_a_seek_that_a_map_rounds_goes_to_the_start() {
        let s = Settings {
            autoplay: false,
            map: Some(Blob::from("tempo 0 120".as_bytes())),
            ..settings(120.0)
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        // Beat 1.00001 falls on frame 24000.24, which is beat 1.
        t.ask(Command::Seek(1.00001)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.position(), 1.0);
        t.ask(Command::Stop).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.position(), 0.0, "it stood where the seek put it");
    }

    #[test]
    fn a_playhead_on_the_loops_end_wraps() {
        let s = Settings {
            autoplay: false,
            looped: Some((0.0, 4.0)),
            ..settings(120.0)
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.ask(Command::Seek(4.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 24_000, 64);
        // It went to beat 0 on the frame play began, and gave beat 1 there.
        assert_eq!(heard.beats, [(64, 1.0)]);
        assert_eq!(heard.bars, [(64, 1.0)]);
        assert!((t.position() - 1.0).abs() < 1e-9, "{}", t.position());
        // A loop whose ends fall on one frame plays on rather than spin.
        let s = Settings {
            looped: Some((4.0, 4.000_01)),
            ..s
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.ask(Command::Seek(4.0)).unwrap();
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert!((t.position() - 5.0).abs() < 1e-9, "{}", t.position());
    }

    #[test]
    fn play_at_the_loops_end_says_where_its_first_frame_plays() {
        let s = Settings {
            autoplay: false,
            looped: Some((2.0, 4.0)),
            ..settings(120.0)
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.ask(Command::Seek(4.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.head().position, 4.0, "stopped on the loop's end");
        t.ask(Command::Play).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        // The block's first frame plays beat 2, bar 1, beat 3 of the meter:
        // its values say so, as its trigger does.
        assert_eq!(heard.beats, [(64, 3.0)]);
        let head = t.head();
        assert_eq!(head.motion, Motion::Playing);
        assert_eq!((head.position, head.bar, head.beat), (2.0, 1, 3));
        // A seek to the loop's end while playing is the same.
        t.ask(Command::Seek(4.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(heard.beats.last(), Some(&(128, 3.0)));
        assert_eq!(t.head().position, 2.0);
    }

    #[test]
    fn a_glide_goes_on_across_a_loops_wrap() {
        let mut s = settings(120.0);
        s.looped = Some((0.0, 4.0));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 72_000, 64);
        // At beat 3, glide to 180 over four beats; one beat later it wraps.
        s.bpm = 180.0;
        s.ramp = 4.0;
        run(&mut t, &s, &mut heard, 64, 64);
        // The wrap comes within a beat, under 24000 frames at 120 BPM and
        // up: wait for it at most two beats' worth, and say if it never came.
        let mut wrapped = false;
        let mut before = t.bpm();
        for _ in 0..48_000 / 64 {
            run(&mut t, &s, &mut heard, 64, 64);
            wrapped = t.position() < 1.0;
            if wrapped {
                break;
            }
            before = t.bpm();
        }
        assert!(wrapped, "no wrap at beat 4: at beat {}", t.position());
        // A quarter of the way there, and still gliding after the wrap.
        assert!(before > 130.0 && before < 140.0, "{before}");
        let after = t.bpm();
        assert!(after > before && after < 140.0, "{before} then {after}");
        // Three beats later (under 72000 frames at 135 BPM and up) it is
        // there, and holds.
        run(&mut t, &s, &mut heard, 72_000, 64);
        assert!((t.bpm() - 180.0).abs() < 1e-9, "{}", t.bpm());
        // A loop at a tempo that holds wraps on the same frames as before.
        let mut s = settings(120.0);
        s.looped = Some((0.0, 4.0));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 24_000 * 9, 64);
        let bars: Vec<u64> = heard.bars.iter().map(|b| b.0).collect();
        assert_eq!(bars, [0, 96_000, 192_000]);
    }

    #[test]
    fn a_tempo_pinned_before_its_beats_loses_none_and_keeps_their_order() {
        // Beat 4 is pinned to frame 60000, before beat 3 at 72000: from
        // frame 60000 the playhead is at beat 4, so beat 3 and beat 4, bar
        // 2, are both given there, in order, and the rest follow beat 4.
        let mut s = settings(120.0);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 4 120 frame=60000".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 120_000, 64);
        assert_eq!(
            heard.beats,
            [
                (0, 1.0),
                (24_000, 2.0),
                (48_000, 3.0),
                (60_000, 4.0),
                (60_000, 1.0),
                (84_000, 2.0),
                (108_000, 3.0)
            ]
        );
        assert_eq!(heard.bars, [(0, 1.0), (60_000, 2.0)]);
        // A pin where the tempo puts the beat changes nothing.
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 4 120 frame=96000".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 120_000, 64);
        assert_eq!(heard.bars, [(0, 1.0), (96_000, 2.0)]);
        assert_eq!(heard.beats.len(), 5);
    }

    #[test]
    fn beats_a_pin_puts_on_one_frame_are_all_given_over_the_blocks_that_follow() {
        // Beat 20 is pinned to frame 1, so beats 1 to 20 are all reached
        // on frame 1. Sixteen are given there; the other four first thing in
        // the next block. From then on each beat is on its frame.
        let mut s = settings(120.0);
        s.map = Some(Blob::from("tempo 0 120; tempo 20 120 frame=1".as_bytes()));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.head().bar, 1);
        run(&mut t, &s, &mut heard, 64, 64);
        // The playhead is at beat 20 on the second block's first frame, and
        // the last beat given there is beat 20, bar 6.
        let head = t.head();
        assert_eq!((head.bar, head.beat), (6, 1));
        assert!((head.position - (20.0 + 63.0 / 24_000.0)).abs() < 1e-9);
        assert_eq!(heard.bars.last(), Some(&(64, 6.0)));
        run(&mut t, &s, &mut heard, 480_000 - 128, 64);
        // Every beat, in order, none twice: beats 0 to 39 and bars 1 to 10.
        let numbers: Vec<f32> = heard.beats.iter().map(|b| b.1).collect();
        let every: Vec<f32> = (0..40).map(|k| (k % 4 + 1) as f32).collect();
        assert_eq!(numbers, every);
        let bars: Vec<f32> = heard.bars.iter().map(|b| b.1).collect();
        assert_eq!(bars, (1..=10).map(|b| b as f32).collect::<Vec<_>>());
        let frames: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        let mut expected = vec![0];
        expected.extend([1; 16]);
        expected.extend([64; 4]);
        expected.extend((1..20).map(|k| 1 + 24_000 * k));
        assert_eq!(frames, expected);
        // Bar 10 is beat 36, sixteen beats after the pin.
        assert_eq!(heard.bars.last(), Some(&(384_001, 10.0)));
        assert_eq!(heard.clicks, heard.beats);
    }

    #[test]
    fn a_seek_or_a_new_map_drops_the_beats_still_owed() {
        // Beats 1 to 40 are reached on frame 1: sixteen are given there and
        // sixteen on the next block's first frame; eight are still owed.
        let text = "tempo 0 120; tempo 40 120 frame=1";
        let mut s = settings(120.0);
        s.map = Some(Blob::from(text.as_bytes()));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 128, 64);
        assert_eq!(heard.beats.len(), 33);
        // A seek to beat 48 drops them: beat 48 is next, on the seek's frame.
        t.ask(Command::Seek(48.0)).unwrap();
        run(&mut t, &s, &mut heard, 24_064, 64);
        assert_eq!(heard.beats.len(), 35, "{:?}", &heard.beats[33..]);
        assert_eq!(heard.beats[33], (128, 1.0));
        assert_eq!(heard.bars.last(), Some(&(128, 13.0)));
        assert_eq!(heard.beats[34], (24_128, 2.0));
        let head = t.head();
        assert_eq!((head.bar, head.beat), (13, 2));
        // A map given while beats are owed drops them too, and the next
        // beat is the first the new map puts on or after the playhead.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 128, 64);
        s.map = Some(Blob::from(format!("{text}; meter 0 4/4").as_bytes()));
        run(&mut t, &s, &mut heard, 24_000, 64);
        let numbers: Vec<f32> = heard.beats.iter().map(|b| b.1).collect();
        assert_eq!(numbers.len(), 34, "{:?}", &heard.beats[32..]);
        // Beat 41 (bar 11, beat 2), on its own frame.
        assert_eq!(heard.beats[33], (24_001, 2.0));
        // A seek to a pinned beat gives that beat, not the ones the pin put
        // on its frame before it.
        let mut s = settings(120.0);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 4 120 frame=60000".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::Seek(4.0)).unwrap();
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(heard.beats, [(0, 1.0), (64, 1.0)]);
        assert_eq!(heard.bars, [(0, 1.0), (64, 2.0)]);
    }

    /// The beats heard, as (frame, bar, beat of the bar), with bar 0 for a
    /// beat that is not the first of a bar.
    fn numbered(heard: &Heard) -> Vec<(u64, u32, f32)> {
        let mut bars = heard.bars.iter();
        heard
            .beats
            .iter()
            .map(|&(frame, beat)| {
                let bar = match beat == 1.0 {
                    true => bars.next().map_or(0, |b| b.1 as u32),
                    false => 0,
                };
                (frame, bar, beat)
            })
            .collect()
    }

    #[test]
    fn a_map_that_cannot_hold_the_playheads_beat_waits_and_says_so() {
        // At beat 2 of a clock at 120 BPM, a map pins beat 8 to frame 24000,
        // where beat 2 is: the map would put the playhead at beat 8.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 48_000, 64);
        assert_eq!(t.position(), 2.0);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 8 120 frame=24000".as_bytes(),
        ));
        run(&mut t, &s, &mut heard, 64, 64);
        let why = t.problem.take().expect("the map is said to wait");
        assert!(why.contains("beat 2"), "{why}");
        // The playhead keeps its beat, on the timeline it had.
        assert!((t.position() - (2.0 + 64.0 / 24_000.0)).abs() < 1e-9);
        assert!(t.status().contains("map=none"), "{}", t.status());
        // A map that can hold it is taken at once, the waiting one dropped.
        s.map = Some(Blob::from("tempo 0 60".as_bytes()));
        run(&mut t, &s, &mut heard, 64, 64);
        assert!(t.problem.is_none());
        assert!(t.status().contains("map=given"), "{}", t.status());
        assert!((t.position() - (2.0 + 64.0 / 24_000.0 + 64.0 / 48_000.0)).abs() < 1e-9);
        // The waiting map takes over once the playhead is on a beat it can
        // hold: past beat 8, on its own frame there.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 48_000, 64);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 8 120 frame=24000".as_bytes(),
        ));
        run(&mut t, &s, &mut heard, 24_000 * 7, 64);
        assert!(t.status().contains("map=given"), "{}", t.status());
        // Beats 0 to 8 came on their frames at 120 BPM, each once.
        let numbers: Vec<f32> = heard.beats.iter().map(|b| b.1).collect();
        assert_eq!(numbers, [1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 3.0, 4.0, 1.0]);
        let position = t.position();
        assert!((position - 9.0).abs() < 1e-3, "{position}");
    }

    #[test]
    fn a_new_meter_gives_its_bar_line_ahead_of_the_playhead() {
        // In 4/4 at 120 BPM, at beat 1.25, the meter becomes 3/8: bar 1
        // keeps its start, so bar 2 is at beat 1.5, ahead of the playhead.
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        run(&mut t, &s, &mut heard, 30_000, 64 * 3);
        // 30000 is not a whole number of blocks of 192: run to it exactly.
        assert_eq!(heard.start, 30_000);
        s.per_bar = 3;
        s.unit = 8;
        run(&mut t, &s, &mut heard, 24_000 * 2, 64);
        assert_eq!(
            numbered(&heard),
            [
                (0, 1, 1.0),
                (24_000, 0, 2.0),
                (36_000, 2, 1.0),
                (48_000, 0, 2.0),
                (60_000, 0, 3.0),
                (72_000, 3, 1.0),
            ]
        );
    }

    #[test]
    fn a_beat_a_tempo_change_puts_behind_is_given_across_a_change_of_meter() {
        // At 999 BPM in 4/4, with 4/16 from beat 4: the tempo falls to 10 BPM
        // on frame 8649, where beat 3 was to fall and has not been given.
        let mut s = settings(999.0);
        s.map = Some(Blob::from(
            "tempo 0 999; meter 0 4/4; meter 4 4/16".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 8_649, 8_649);
        assert_eq!(heard.beats.len(), 3);
        let at = t.position();
        assert!(at > 3.0 && at < 3.001, "{at}");
        s.map = Some(Blob::from(
            "tempo 0 10; meter 0 4/4; meter 4 4/16".as_bytes(),
        ));
        run(&mut t, &s, &mut heard, 64, 64);
        // Beat 3 is not lost; it is given on the frame of the change.
        assert_eq!(heard.beats[3], (8_649, 4.0));
        assert_eq!(heard.beats.len(), 4);
    }

    #[test]
    fn beats_a_new_map_puts_behind_the_playhead_are_given_however_many() {
        // Beat 4 is pinned to frame 240000, after where 120 BPM puts it: at
        // frame 192000 the playhead reads beat 8 and beat 4 is still next.
        let mut s = settings(120.0);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 4 120 frame=240000".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 192_000, 64);
        assert_eq!(heard.beats.len(), 4);
        assert!((t.position() - 8.0).abs() < 1e-9);
        // A map without the pin: the playhead keeps beat 8, and beats 4 to 7,
        // which it has passed and were never given, come at once.
        s.map = Some(Blob::from("tempo 0 120".as_bytes()));
        run(&mut t, &s, &mut heard, 24_064, 64);
        assert_eq!(
            numbered(&heard)[4..],
            [
                (192_000, 2, 1.0),
                (192_000, 0, 2.0),
                (192_000, 0, 3.0),
                (192_000, 0, 4.0),
                (192_000, 3, 1.0),
                (216_000, 0, 2.0),
            ]
        );
    }

    #[test]
    fn a_seek_to_a_beat_a_pin_puts_on_its_frame_gives_no_beat_behind_it() {
        // Beat 4.5 is pinned to frame 60000, which beat 4 shares: a seek to
        // beat 4.5 gives beat 5 next, not beat 4 half a beat behind.
        let mut s = settings(120.0);
        s.map = Some(Blob::from(
            "tempo 0 120; tempo 4.5 120 frame=60000".as_bytes(),
        ));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        run(&mut t, &s, &mut heard, 64, 64);
        t.ask(Command::Seek(4.5)).unwrap();
        run(&mut t, &s, &mut heard, 12_064, 64);
        assert_eq!(heard.beats, [(0, 1.0), (12_064, 2.0)]);
        assert_eq!(heard.bars, [(0, 1.0)]);
    }

    #[test]
    fn beats_held_back_in_a_block_wait_for_the_next_whatever_acts_in_it() {
        // Beat 40 is pinned to frame 1. A play while playing, on frame 32,
        // changes nothing: the beats held back on frame 1 still wait for
        // the next block.
        let mut s = settings(120.0);
        s.map = Some(Blob::from("tempo 0 120; tempo 40 120 frame=1".as_bytes()));
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        t.block(s.clone(), &[(32, Command::Play)], 64, &mut heard);
        assert_eq!(heard.beats.len(), 1 + BUNCH, "{:?}", heard.beats);
        heard.start = 64;
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(heard.beats.len(), 1 + 2 * BUNCH);
        assert!(heard.beats[1 + BUNCH..].iter().all(|b| b.0 == 64));
    }

    #[test]
    fn tempo_changes_at_any_moment_give_each_beat_once_in_order() {
        // Tempos from 10 to 999 BPM, changed on blocks of odd lengths, a
        // hair before or after a beat as it falls: every beat comes once,
        // in order, none skipped.
        let mut seed = 0x9e37_79b9_u64;
        let mut random = move |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        let mut t = Transport::new(RATE);
        let mut heard = Heard::default();
        let mut s = settings(120.0);
        for _ in 0..60_000 {
            if random(4) == 0 {
                s.bpm = 10.0 + random(990) as f32;
            }
            let block = 1 + random(97) as usize;
            t.block(s.clone(), &[], block, &mut heard);
            heard.start += block as u64;
        }
        assert!(heard.beats.len() > 200, "{}", heard.beats.len());
        // Each beat is the one after the last: its number follows in the
        // bar, or it is the first of the next bar.
        let mut bars = heard.bars.iter();
        let mut last: Option<(u32, f32)> = None;
        for &(frame, beat) in &heard.beats {
            let bar = if beat == 1.0 {
                bars.next().unwrap().1 as u32
            } else {
                last.unwrap().0
            };
            if let Some((was_bar, was_beat)) = last {
                let next = (bar == was_bar && beat == was_beat + 1.0)
                    || (bar == was_bar + 1 && beat == 1.0);
                assert!(
                    next,
                    "frame {frame}: bar {bar} beat {beat} after bar {was_bar} beat {was_beat}"
                );
            }
            last = Some((bar, beat));
        }
        let frames: Vec<u64> = heard.beats.iter().map(|b| b.0).collect();
        assert!(frames.windows(2).all(|w| w[0] <= w[1]));
    }

    /// Runs `ctl.transport` nodes in an engine; every event that reaches the
    /// input of a node of kind `tap` is kept, with the frame of the run.
    struct Engined {
        transports: Transports,
        start: u64,
        taps: Vec<(u64, f32)>,
    }

    impl oj_core::Runner for Engined {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            // The transport is the patch's first node.
            if step.node == 0 {
                self.transports.run("t", step, io);
            } else {
                for event in io.events(&step.ins[0]) {
                    let value = f32::from_bits(event.data[0]);
                    self.taps.push((self.start + event.frame as u64, value));
                }
            }
        }
    }

    #[test]
    fn a_block_gives_no_more_beats_than_an_output_carries() {
        // Beats 16, 32, 48 and 64 are pinned to frames 1, 2, 3 and 4: with
        // beat 0, 65 beats are reached in the first block, one more than an
        // output of the engine carries. The last waits for the next block.
        let kinds: oj_core::Kinds = [
            KIND.to_string(),
            "kind tap\nin beat event trigger".to_string(),
        ]
        .iter()
        .map(|text| {
            let kind = oj_core::parse_kind(text).unwrap();
            (kind.id.clone(), kind)
        })
        .collect();
        let map = "tempo 0 120; tempo 16 120 frame=1; tempo 32 120 frame=2; \
                   tempo 48 120 frame=3; tempo 64 120 frame=4";
        let patch = oj_core::Patch::parse(&format!(
            "node t ctl.transport map=\"{map}\"\nnode tap tap\nwire t.beat -> tap.beat"
        ))
        .unwrap();
        let program = oj_core::compile(&patch, &kinds).unwrap();
        assert_eq!(program.nodes[0], "t");
        let mut engine = oj_core::Engine::new(program, RATE as f32, 64);
        let mut runner = Engined {
            transports: Transports::default(),
            start: 0,
            taps: Vec::new(),
        };
        runner.transports.prepare(["t"].into_iter());
        for _ in 0..3 {
            engine.block(&mut runner, 64);
            runner.start += 64;
        }
        let numbers: Vec<f32> = runner.taps.iter().map(|b| b.1).collect();
        let every: Vec<f32> = (0..65).map(|k| (k % 4 + 1) as f32).collect();
        assert_eq!(numbers, every, "{:?}", runner.taps);
        assert_eq!(runner.taps[64], (64, 1.0));
        assert!(runner.transports.problems.is_empty());
    }
}
