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

pub mod tempo;

use oj_core::{Blob, Event, Io, Slot, Step, EVENTS_PER_BLOCK};
use std::collections::BTreeMap;
use tempo::{Map, Tick};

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
    /// Playing.
    Playing,
}

impl Motion {
    fn word(&self) -> &'static str {
        match self {
            Motion::Stopped => "stopped",
            Motion::Paused => "paused",
            Motion::Counting { .. } => "counting",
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
}

impl Command {
    /// Read the words of a request: `play`, `continue`, `pause`, `stop`,
    /// `seek <beats>`.
    pub fn parse(words: &[&str]) -> Option<Command> {
        match words {
            ["play"] | ["continue"] => Some(Command::Play),
            ["pause"] => Some(Command::Pause),
            ["stop"] => Some(Command::Stop),
            ["seek", beats] => {
                let beats = beats.parse::<f64>().ok()?;
                (beats.is_finite() && beats >= 0.0).then_some(Command::Seek(beats))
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
}

/// What one block of a transport gave.
pub trait Sink {
    /// A trigger on an event output, on a frame of the block.
    fn trigger(&mut self, out: usize, frame: usize, value: f32);
    /// The phase of the beat on one frame.
    fn phase(&mut self, frame: usize, phase: f32);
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
    /// The next beat of the meter to give while playing.
    next: Option<Tick>,
    /// Requests waiting for the next block.
    pending: Vec<Command>,
    /// Where it was on the first frame of the block that ran last.
    head: Head,
    /// Something a client follows changed: the motion, the playhead, the
    /// loop or the map (`2`), or only the tempo or the meter (`1`).
    pub news: u8,
    /// A map that could not be read, said once.
    pub problem: Option<String>,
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
            pending: Vec::new(),
            head: Head {
                motion: Motion::Stopped,
                position: 0.0,
                bpm: 120.0,
                bar: 1,
                beat: 1,
            },
            news: 0,
            problem: None,
        }
    }

    /// Ask for something at the start of the next block.
    pub fn ask(&mut self, command: Command) {
        if self.pending.len() < 64 {
            self.pending.push(command);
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
    /// loop=<from>-<to>|off count=<bars> map=given|none`.
    pub fn status(&self) -> String {
        let at = self.position();
        let place = self.map.place(at);
        let meter = self.map.meter_at(at);
        let looped = match self.seen.looped {
            Some((from, to)) => format!("{from}-{to}"),
            None => "off".to_string(),
        };
        format!(
            "{} position={at:.6} bar={} beat={} bpm={} meter={}/{} loop={looped} count={} map={}",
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
        self.take(settings);
        if !self.begun {
            self.begun = true;
            if self.seen.autoplay {
                self.pending.insert(0, Command::Play);
            }
        }
        for command in std::mem::take(&mut self.pending) {
            self.apply(command);
        }
        let mut t = 0;
        let mut next = 0;
        loop {
            while next < events.len() && events[next].0 <= t {
                self.apply(events[next].1);
                next += 1;
            }
            if t == 0 {
                // The first frame, with all that acts on it done.
                let position = self.position();
                let place = self.map.place(position);
                self.head = Head {
                    motion: self.motion,
                    position,
                    bpm: self.bpm(),
                    bar: place.bar,
                    beat: place.beat,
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
    fn take(&mut self, settings: Settings) {
        let rate = self.map.rate();
        let at = self.position();
        let text = settings.map.clone().filter(|text| !text.is_empty());
        let meter_changed =
            (settings.per_bar, settings.unit) != (self.seen.per_bar, self.seen.unit);
        if text != self.text {
            self.text.clone_from(&text);
            let read = text
                .as_ref()
                .map(|text| Map::parse(&String::from_utf8_lossy(text), rate));
            match read {
                Some(Ok(mut map)) => {
                    // A map without meters keeps the meters the inputs made;
                    // when the map before had its own, the inputs give the
                    // meter again, as when the map is taken away.
                    let own = !map.meters().is_empty();
                    if !own && self.given_meters {
                        let inputs = Map::constant(rate, 120.0, settings.per_bar, settings.unit);
                        map.take_meters(&inputs);
                    } else if !own {
                        map.take_meters(&self.map);
                    }
                    self.given_meters = own;
                    self.map = map;
                    self.given = true;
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
                }
            }
            // The playhead keeps its beat: a timeline that takes over, or
            // changes a tempo later in the song, does not move it.
            self.frame = self.map.frame_at(at);
            self.next = None;
            self.news = 2;
        } else if !self.given && settings.bpm != self.seen.bpm {
            let now = self.map.bpm_at(at);
            self.map.anchor(
                at,
                self.frame,
                now,
                settings.bpm as f64,
                settings.ramp as f64,
            );
            self.next = None;
            self.news = self.news.max(1);
        }
        if meter_changed && !self.given_meters {
            self.map.set_meter(at, settings.per_bar, settings.unit);
            self.next = None;
            self.news = self.news.max(1);
        }
        if settings.looped != self.seen.looped || settings.count_in != self.seen.count_in {
            self.news = 2;
        }
        self.seen = settings;
    }

    fn seek(&mut self, beat: f64) {
        let beat = beat.max(0.0);
        if self.given {
            self.frame = self.map.frame_at(beat);
        } else {
            let bpm = self.seen.bpm as f64;
            self.map.anchor(beat, self.frame, bpm, bpm, 0.0);
        }
        self.next = None;
        self.news = 2;
    }

    fn apply(&mut self, command: Command) {
        let at = self.position();
        match (command, self.motion) {
            (Command::Play, Motion::Stopped | Motion::Paused) => {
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
                self.next = None;
            }
            (Command::Play, _) => return,
            (Command::Pause, Motion::Playing | Motion::Counting { .. }) => {
                self.motion = Motion::Paused;
            }
            (Command::Pause, _) => return,
            (Command::Stop, Motion::Stopped) if (at - self.origin).abs() < 1e-9 => {
                self.origin = 0.0;
                self.seek(0.0);
            }
            (Command::Stop, _) => {
                self.motion = Motion::Stopped;
                let origin = self.origin;
                self.seek(origin);
            }
            (Command::Seek(beat), motion) => {
                self.seek(beat);
                if !matches!(motion, Motion::Playing) {
                    self.origin = beat.max(0.0);
                }
            }
        }
        self.news = 2;
    }

    /// Run frames `t` to `end` of the block.
    fn span(&mut self, mut t: usize, end: usize, sink: &mut dyn Sink) {
        while t < end {
            match self.motion {
                Motion::Playing => t = self.play(t, end, sink),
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
                        self.next = None;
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
        let wrap = self.seen.looped.and_then(|(from, to)| {
            let at = self.map.frame_at(to);
            (self.frame < at).then_some((from, at))
        });
        let mut stop = end;
        if let Some((_, at)) = wrap {
            let room = (at - self.frame).min((end - t) as i64) as usize;
            stop = t + room;
        }
        let last = self.frame + (stop - t) as i64;
        let mut tick = match self.next {
            Some(tick) => tick,
            None => self.map.tick_from(self.frame),
        };
        loop {
            let at = self.map.frame_at(tick.at);
            if at >= last {
                break;
            }
            if at >= self.frame {
                let frame = t + (at - self.frame) as usize;
                let beat = tick.beat as f32;
                sink.trigger(OUT_BEAT, frame, beat);
                if tick.beat == 1 {
                    sink.trigger(OUT_BAR, frame, tick.bar as f32);
                }
                sink.trigger(OUT_CLICK, frame, beat);
            }
            tick = self.map.after(tick, 1);
        }
        self.next = Some(tick);
        for (i, frame) in (t..stop).enumerate() {
            let beat = self.map.beat_at((self.frame + i as i64) as f64);
            sink.phase(frame, self.map.place(beat).phase as f32);
        }
        self.frame = last;
        if let Some((from, at)) = wrap {
            if self.frame >= at {
                self.seek(from);
            }
        }
        stop
    }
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
    /// The frame of the audio clock at which the block after the one
    /// under way starts.
    start: u64,
    /// Lines for clients: `<node> <status>`, the latest of each node, with
    /// how much changed.
    news: BTreeMap<String, u8>,
    /// Problems to say once: a map that could not be read.
    pub problems: Vec<String>,
}

impl Transports {
    /// Keep the transports of the nodes that are still `ctl.transport`
    /// nodes, and make one for each new one.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: Vec<&str> = nodes.collect();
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
    }

    /// The transport nodes, by id.
    pub fn nodes(&self) -> impl Iterator<Item = (&String, &Transport)> {
        self.nodes.iter()
    }

    /// One transport, by its node.
    pub fn get(&self, node: &str) -> Option<&Transport> {
        self.nodes.get(node)
    }

    /// Ask a transport for something at the start of the next block.
    pub fn ask(&mut self, node: &str, command: Command) -> Result<(), String> {
        let found = self
            .nodes
            .get_mut(node)
            .ok_or_else(|| format!("node '{node}' is not a ctl.transport"))?;
        found.ask(command);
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

    /// Run one `ctl.transport` node for a block.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let Some(transport) = self.nodes.get_mut(node) else {
            return;
        };
        let rate = io.sample_rate as f64;
        if transport.map.rate() != rate {
            let pending = std::mem::take(&mut transport.pending);
            *transport = Transport::new(rate);
            transport.pending = pending;
        }
        let value = |i: usize| step.ins.get(i).map_or(0.0, |input| io.value(input));
        let whole = |i: usize| value(i).round().max(1.0) as u32;
        let (from, to) = (value(IN_LOOP_FROM) as f64, value(IN_LOOP_TO) as f64);
        let settings = Settings {
            bpm: value(IN_BPM),
            ramp: value(IN_RAMP),
            per_bar: whole(IN_PER_BAR),
            unit: whole(IN_UNIT),
            count_in: value(IN_COUNT_IN).round().max(0.0) as u32,
            looped: (value(IN_LOOP) >= 0.5 && to > from).then_some((from, to)),
            autoplay: value(IN_AUTOPLAY) >= 0.5,
            map: step.ins.get(IN_MAP).map(|input| io.blob(input).clone()),
        };
        let mut events: [(usize, Command); EVENTS_PER_BLOCK] =
            [(0, Command::Play); EVENTS_PER_BLOCK];
        let mut count = 0;
        for (i, input) in [IN_PLAY, IN_PAUSE, IN_STOP, IN_SEEK].iter().enumerate() {
            let Some(input) = step.ins.get(*input) else {
                continue;
            };
            for event in io.events(input) {
                let command = match i {
                    0 => Command::Play,
                    1 => Command::Pause,
                    2 => Command::Stop,
                    _ => Command::Seek(f32::from_bits(event.data[0]).max(0.0) as f64),
                };
                if count < events.len() {
                    events[count] = (event.frame as usize, command);
                    count += 1;
                }
            }
        }
        let events = &mut events[..count];
        events.sort_by_key(|(frame, _)| *frame);
        // Each output's slot, by the manifest's order.
        let out = |i: usize| step.outs.get(i).copied();
        let mut sink = IoSink {
            io,
            beat: out(OUT_BEAT),
            bar: out(OUT_BAR),
            click: out(OUT_CLICK),
            phase: out(OUT_PHASE),
        };
        transport.block(settings, events, sink.io.frames, &mut sink);
        let io = sink.io;
        // The values hold for the block's first frame, as its triggers
        // and phase say what falls on each of its frames.
        let head = transport.head();
        let values = [
            (OUT_PLAYING, (head.motion == Motion::Playing) as u8 as f32),
            (
                OUT_COUNTING,
                matches!(head.motion, Motion::Counting { .. }) as u8 as f32,
            ),
            (OUT_POSITION, head.position as f32),
            (OUT_BPM, head.bpm as f32),
            (OUT_BAR_NUMBER, head.bar as f32),
            (OUT_BEAT_NUMBER, head.beat as f32),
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

/// A block's outputs in the engine's buffers.
struct IoSink<'a, 'b> {
    io: &'a mut Io<'b>,
    beat: Option<Slot>,
    bar: Option<Slot>,
    click: Option<Slot>,
    phase: Option<Slot>,
}

impl Sink for IoSink<'_, '_> {
    fn trigger(&mut self, out: usize, frame: usize, value: f32) {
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
    }

    impl Sink for Heard {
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
        t.ask(Command::Seek(8.0));
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.motion(), Motion::Stopped);
        t.ask(Command::Play);
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert!((t.position() - 9.0).abs() < 1e-9);
        t.ask(Command::Pause);
        run(&mut t, &s, &mut heard, 24_000, 64);
        assert!((t.position() - 9.0).abs() < 1e-9, "a pause holds");
        t.ask(Command::Play);
        run(&mut t, &s, &mut heard, 12_000, 64);
        assert!((t.position() - 9.5).abs() < 1e-9, "play continues");
        t.ask(Command::Stop);
        run(&mut t, &s, &mut heard, 64, 64);
        assert!((t.position() - 9.0).abs() < 1e-9, "stop goes back");
        t.ask(Command::Stop);
        run(&mut t, &s, &mut heard, 64, 64);
        assert_eq!(t.position(), 0.0, "a second stop goes to the start");
        // A seek while playing lands on its frame, and its beat is given.
        t.ask(Command::Play);
        run(&mut t, &s, &mut heard, 64, 64);
        let at = heard.start;
        t.block(s.clone(), &[(10, Command::Seek(4.0))], 64, &mut heard);
        assert_eq!(heard.beats.last(), Some(&(at + 10, 1.0)));
        assert_eq!(heard.bars.last(), Some(&(at + 10, 2.0)));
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
}
