//! The block executor: runs a compiled program one block at a time.

use crate::compile::{Input, Program, Slot, Step, AUDIO, MAIN, NO_BLOB, NO_EVENTS, SILENCE};
use crate::held::{each, off, Held, Kept, Keys, Source};
use crate::order::{gathered, sort_by_key};
use crate::pour::Pour;
use crate::tap::{Piece, Tap};
use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::sync::Arc;
use alloc::vec;
use alloc::vec::Vec;

/// Bytes of any length that never change once made, such as a text. Handing
/// one on is handing on a pointer, so a wire never copies it.
pub type Blob = Arc<[u8]>;

/// Executes kinds. The core calls it once per step per block.
///
/// The `oj` host implements this with sandboxed WebAssembly. A runner keeps
/// each node's state itself, keyed by the node ids in [`Program::nodes`].
pub trait Runner {
    /// Run one node for `io.frames` frames: read its inputs, write its outputs.
    fn run(&mut self, step: &Step, io: &mut Io<'_>);

    /// Begin one node, for a runner whose nodes may work beside the engine.
    /// `true` says that what its streams carry comes later: it has read its
    /// inputs, and [`Runner::finish`] is called for it before anything reads
    /// them, at the latest when the block ends.
    fn begin(&mut self, step: &Step, io: &mut Io<'_>) -> bool {
        self.run(step, io);
        false
    }

    /// Write the outputs of a node that was begun.
    fn finish(&mut self, _step: &Step, _io: &mut Io<'_>) {}

    /// Optionally run a prefix of `steps` (at least 1, at most `steps.len()`)
    /// in a single batch (for example across worker threads), returning how
    /// many steps were completed. Returning `0` falls back to [`Runner::begin`]
    /// for `steps[0]`.
    ///
    /// Called only when no `beside` steps are in flight and none of `steps`
    /// has engine-side delays, taps, or held-note tracking.
    fn run_wave(&mut self, _steps: &[Step], _io: &mut Io<'_>) -> usize {
        0
    }
}

/// The most events one output can carry in one block. More are dropped.
pub const EVENTS_PER_BLOCK: usize = 64;

/// Something that happens at an exact frame of a block.
///
/// What `data` means depends on the port's type. A `trigger` keeps one number
/// in the first word, as the bits of an `f32`. A `note` keeps a MIDI 2.0
/// channel voice message in the first two words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(C)]
pub struct Event {
    /// Frame inside the block at which it happens, below the block's length.
    pub frame: u32,
    /// The payload, by port type.
    pub data: [u32; 3],
}

/// A step's view of the buffers during one block.
pub struct Io<'a> {
    /// Frames to render in this block.
    pub frames: usize,
    /// Sample rate of the clock, in Hz.
    pub sample_rate: f32,
    block: usize,
    streams: &'a mut [f32],
    /// Per-stream-buffer dirty flag: when `false`, every sample in that
    /// buffer (`0..block`) is guaranteed to be `+0.0`.
    dirty: &'a mut [bool],
    values: &'a mut [f32],
    events: &'a mut [Event],
    counts: &'a mut [u32],
    blobs: &'a mut [Blob],
}

impl<'a> Io<'a> {
    /// Build a view over caller-owned buffers for running a sub-batch of steps
    /// (for example on a worker thread in a parallel runner).
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        frames: usize,
        sample_rate: f32,
        block: usize,
        streams: &'a mut [f32],
        dirty: &'a mut [bool],
        values: &'a mut [f32],
        events: &'a mut [Event],
        counts: &'a mut [u32],
        blobs: &'a mut [Blob],
    ) -> Io<'a> {
        Io {
            frames,
            sample_rate,
            block,
            streams,
            dirty,
            values,
            events,
            counts,
            blobs,
        }
    }
}

impl Io<'_> {
    /// Whether every channel of a stream input is guaranteed all-zero for this block.
    #[inline]
    pub fn is_stream_silent(&self, input: &Input) -> bool {
        match input.slot {
            Slot::Stream(SILENCE) => true,
            Slot::Stream(b) => {
                let start = b as usize;
                let end = start + input.channels.max(1) as usize;
                self.dirty
                    .get(start..end)
                    .is_some_and(|flags| flags.iter().all(|&d| !d))
            }
            _ => true,
        }
    }

    /// Samples of a stream input.
    pub fn stream(&self, input: &Input) -> &[f32] {
        self.channel(input, 0)
    }

    /// Samples of one channel of a stream input, counted from 0. A channel
    /// the stream does not have is silent, as is every channel when nothing
    /// is wired.
    pub fn channel(&self, input: &Input, channel: usize) -> &[f32] {
        let frames = self.frames.min(self.block);
        match input.slot {
            Slot::Stream(b) if b != SILENCE && channel < input.channels as usize => {
                &self.streams[(b as usize + channel) * self.block..][..frames]
            }
            Slot::Stream(_) => &self.streams[..frames],
            _ => &[],
        }
    }

    /// Events of an event input, in frame order. Empty when nothing is wired.
    pub fn events(&self, input: &Input) -> &[Event] {
        match input.slot {
            Slot::Event(e) => {
                let count = self.counts[e as usize] as usize;
                &self.events[e as usize * EVENTS_PER_BLOCK..][..count]
            }
            _ => &[],
        }
    }

    /// Add an event to an event output, keeping the list in frame order. A
    /// frame past the end of the block is moved to its last frame. Returns
    /// `false` when the list is full and the event was dropped.
    pub fn emit(&mut self, slot: Slot, mut event: Event) -> bool {
        let Slot::Event(e) = slot else { return false };
        let count = self.counts[e as usize] as usize;
        if e == NO_EVENTS || count == EVENTS_PER_BLOCK {
            return false;
        }
        event.frame = event.frame.min(self.frames.saturating_sub(1) as u32);
        let list = &mut self.events[e as usize * EVENTS_PER_BLOCK..][..count + 1];
        // Events mostly arrive in order, so this loop rarely moves anything.
        let mut at = count;
        while at > 0 && list[at - 1].frame > event.frame {
            list[at] = list[at - 1];
            at -= 1;
        }
        list[at] = event;
        self.counts[e as usize] += 1;
        true
    }

    /// Current number of a value input, with what moves it around that, clamped
    /// to the kind's range.
    pub fn value(&self, input: &Input) -> f32 {
        match input.slot {
            Slot::Value(_) => input.number(|slot| self.held(slot)),
            _ => 0.0,
        }
    }

    /// Buffer of a stream output, to be filled.
    pub fn stream_out(&mut self, slot: Slot) -> &mut [f32] {
        match slot {
            Slot::Stream(b) if b != SILENCE => {
                self.dirty[b as usize] = true;
                &mut self.streams[b as usize * self.block..][..self.frames.min(self.block)]
            }
            _ => &mut [],
        }
    }

    /// Buffer of one channel of a step's stream output, to be filled.
    /// Empty for a channel the output does not have.
    pub fn channel_out(&mut self, step: &Step, out: usize, channel: usize) -> &mut [f32] {
        let frames = self.frames.min(self.block);
        match step.outs.get(out) {
            Some(Slot::Stream(b)) if *b != SILENCE && channel < step.channels[out] as usize => {
                let idx = *b as usize + channel;
                self.dirty[idx] = true;
                &mut self.streams[idx * self.block..][..frames]
            }
            _ => &mut [],
        }
    }

    /// Ensure one channel of a step's stream output is all-zero and mark it
    /// clean (`!dirty`). When already clean, performs zero memory writes.
    #[inline]
    pub fn silence_channel_out(&mut self, step: &Step, out: usize, channel: usize) {
        if let Some(Slot::Stream(b)) = step.outs.get(out)
            && *b != SILENCE
            && channel < step.channels[out] as usize
        {
            let idx = *b as usize + channel;
            if self.dirty[idx] {
                self.streams[idx * self.block..][..self.block].fill(0.0);
                self.dirty[idx] = false;
            }
        }
    }

    /// Ensure every channel of a step's stream output is all-zero and mark it
    /// clean (`!dirty`). When already clean, performs zero memory writes.
    #[inline]
    pub fn silence_stream_out(&mut self, step: &Step, out: usize) {
        if let Some(Slot::Stream(b)) = step.outs.get(out)
            && *b != SILENCE
        {
            for channel in 0..step.channels[out] as usize {
                let idx = *b as usize + channel;
                if self.dirty[idx] {
                    self.streams[idx * self.block..][..self.block].fill(0.0);
                    self.dirty[idx] = false;
                }
            }
        }
    }

    /// Maximum frames per block this `Io` is backed for.
    #[inline]
    pub fn block_size(&self) -> usize {
        self.block
    }

    /// Whether one channel of a stream buffer slot is guaranteed all-zero.
    #[inline]
    pub fn is_raw_stream_silent(&self, buffer: u32, channel: usize) -> bool {
        if buffer == SILENCE {
            true
        } else {
            !self
                .dirty
                .get(buffer as usize + channel)
                .copied()
                .unwrap_or(true)
        }
    }

    /// Ensure one channel of a raw stream buffer slot is all-zero and mark it clean.
    #[inline]
    pub fn silence_raw_stream(&mut self, buffer: u32, channel: usize) {
        if buffer != SILENCE {
            let idx = buffer as usize + channel;
            if self.dirty.get(idx).copied().unwrap_or(false) {
                self.streams[idx * self.block..][..self.block].fill(0.0);
                self.dirty[idx] = false;
            }
        }
    }

    /// Read one channel of a stream buffer slot (`buffer` is the base slot id).
    #[inline]
    pub fn raw_stream(&self, buffer: u32, channel: usize) -> &[f32] {
        let frames = self.frames.min(self.block);
        if buffer == SILENCE {
            &self.streams[..frames]
        } else {
            &self.streams[(buffer as usize + channel) * self.block..][..frames]
        }
    }

    /// Mutable slice of one channel of a stream buffer slot.
    #[inline]
    pub fn raw_stream_mut(&mut self, buffer: u32, channel: usize) -> &mut [f32] {
        let frames = self.frames.min(self.block);
        if buffer == SILENCE {
            &mut []
        } else {
            let idx = buffer as usize + channel;
            self.dirty[idx] = true;
            &mut self.streams[idx * self.block..][..frames]
        }
    }

    /// Raw colour held in a `Slot::Colour` slot.
    #[inline]
    pub fn raw_colour(&self, slot: Slot) -> [f32; 4] {
        match slot {
            Slot::Colour(c) => {
                let c = c as usize;
                [
                    self.values[c],
                    self.values[c + 1],
                    self.values[c + 2],
                    self.values[c + 3],
                ]
            }
            _ => [0.0; 4],
        }
    }

    /// Read all events currently in event list `list`.
    #[inline]
    pub fn raw_events(&self, list: u32) -> &[Event] {
        let count = self.counts[list as usize] as usize;
        &self.events[list as usize * EVENTS_PER_BLOCK..][..count]
    }

    /// Replace event list `list` with `src` (already sorted in frame order).
    #[inline]
    pub fn copy_events(&mut self, list: u32, src: &[Event]) {
        if list == NO_EVENTS {
            return;
        }
        let n = src.len().min(EVENTS_PER_BLOCK);
        let dst = &mut self.events[list as usize * EVENTS_PER_BLOCK..][..n];
        dst.copy_from_slice(&src[..n]);
        self.counts[list as usize] = n as u32;
    }
    /// Copy a stream input of a step to one of its stream outputs, as a node
    /// that lets its sound through untouched does. When the output has more
    /// channels than the input, the input's last channel fills the rest.
    pub fn pass(&mut self, step: &Step, input: usize, out: usize) {
        let (Some(from), Some(Slot::Stream(to))) = (step.ins.get(input), step.outs.get(out)) else {
            return;
        };
        let Slot::Stream(source) = from.slot else {
            return;
        };
        if *to == SILENCE {
            return;
        }
        let frames = self.frames.min(self.block);
        for channel in 0..step.channels[out] as usize {
            let of = channel.min(from.channels.max(1) as usize - 1);
            let src_idx = match source {
                SILENCE => 0,
                b => b as usize + of,
            };
            let dst_idx = *to as usize + channel;
            if !self.dirty[src_idx] {
                if self.dirty[dst_idx] {
                    self.streams[dst_idx * self.block..][..self.block].fill(0.0);
                    self.dirty[dst_idx] = false;
                }
                continue;
            }
            let from_at = src_idx * self.block;
            let to_at = dst_idx * self.block;
            self.streams.copy_within(from_at..from_at + frames, to_at);
            self.dirty[dst_idx] = true;
        }
    }

    /// The number a value slot holds, as it is.
    pub fn held(&self, slot: Slot) -> f32 {
        match slot {
            Slot::Value(v) => self.values[v as usize],
            _ => 0.0,
        }
    }

    /// Publish a value output.
    pub fn set_value(&mut self, slot: Slot, value: f32) {
        if let Slot::Value(v) = slot {
            self.values[v as usize] = value;
        }
    }

    /// Current colour of a colour input: red, green, blue and alpha in
    /// linear light.
    pub fn colour(&self, input: &Input) -> [f32; 4] {
        match input.slot {
            Slot::Colour(v) => {
                let c = &self.values[v as usize..][..4];
                [c[0], c[1], c[2], c[3]]
            }
            _ => [0.0, 0.0, 0.0, 1.0],
        }
    }

    /// Publish a colour output.
    pub fn set_colour(&mut self, slot: Slot, colour: [f32; 4]) {
        if let Slot::Colour(v) = slot {
            self.values[v as usize..][..4].copy_from_slice(&colour);
        }
    }

    /// Current blob of a blob input, such as the bytes of a text.
    pub fn blob(&self, input: &Input) -> &Blob {
        match input.slot {
            Slot::Blob(b) => &self.blobs[b as usize],
            _ => &self.blobs[NO_BLOB as usize],
        }
    }

    /// The number a value output holds now.
    pub fn value_out(&self, slot: Slot) -> f32 {
        match slot {
            Slot::Value(v) => self.values[v as usize],
            _ => 0.0,
        }
    }

    /// The colour a colour output holds now.
    pub fn colour_out(&self, slot: Slot) -> [f32; 4] {
        match slot {
            Slot::Colour(v) => {
                let c = &self.values[v as usize..][..4];
                [c[0], c[1], c[2], c[3]]
            }
            _ => [0.0, 0.0, 0.0, 1.0],
        }
    }

    /// The blob an output holds now.
    pub fn blob_out(&self, slot: Slot) -> &Blob {
        match slot {
            Slot::Blob(b) => &self.blobs[b as usize],
            _ => &self.blobs[NO_BLOB as usize],
        }
    }

    /// Publish a blob output. The pool keeps the pointer, not a copy.
    pub fn set_blob(&mut self, slot: Slot, blob: Blob) {
        if let Slot::Blob(b @ 1..) = slot {
            self.blobs[b as usize] = blob;
        }
    }
}

/// The most events a delayed event input holds while they wait, beyond
/// those that leave in the block they come in.
const DELAYED_EVENTS: usize = 1024;

/// The room made for a delayed event input's queue: what it holds, and one
/// block more, so that it never grows on the audio thread.
const DELAYED_ROOM: usize = DELAYED_EVENTS + EVENTS_PER_BLOCK;

/// Sorts delays by the step that reads them, keeping equal ones in order.
fn by_step(delays: &mut [Delay]) {
    sort_by_key(delays, |d| d.step);
}

/// One input of a step on the audio clock that is read late, so that what
/// reaches the step from a path with less latency lines up with the path
/// that has the most. The step reads a buffer of its own, which this fills
/// from the input's source before the step runs.
struct Delay {
    /// Index of the step in [`Program::steps`].
    step: usize,
    /// Index of the input in [`Step::ins`].
    input: usize,
    /// Where the input read before it was delayed.
    source: Slot,
    /// The buffer or list the step reads now.
    slot: Slot,
    channels: usize,
    /// How many frames late.
    frames: usize,
    /// For a stream: the last `frames` samples of each channel, one channel
    /// after another, and where the next one goes.
    line: Vec<f32>,
    at: usize,
    /// For events: those not given yet, with the frame of the audio clock
    /// at which each is due, the earliest first. One that a block has no
    /// room for stays, and is given on the first frame of the next.
    waiting: VecDeque<(u64, Event)>,
}

impl Delay {
    /// Give `event` at the frame `due` of the audio clock, after what waits
    /// for that frame already. Refused when no more can wait.
    fn wait(&mut self, due: u64, event: Event) -> bool {
        if self.waiting.len() >= DELAYED_ROOM {
            return false;
        }
        let at = self.waiting.partition_point(|(d, _)| *d <= due);
        self.waiting.insert(at, (due, event));
        true
    }

    /// Fill the step's buffer or list for the block that starts at frame
    /// `now` of the audio clock.
    fn fill(&mut self, now: u64, frames: usize, block: usize, io: &mut Io<'_>) {
        match (self.source, self.slot) {
            (Slot::Stream(from), Slot::Stream(to)) => {
                let length = self.frames;
                for channel in 0..self.channels {
                    let line = &mut self.line[channel * length..][..length];
                    let from = (from as usize + channel) * block;
                    let to_idx = to as usize + channel;
                    io.dirty[to_idx] = true;
                    let to = to_idx * block;
                    let mut at = self.at;
                    for i in 0..frames {
                        let sample = io.streams[from + i];
                        io.streams[to + i] = core::mem::replace(&mut line[at], sample);
                        at += 1;
                        if at == length {
                            at = 0;
                        }
                    }
                }
                self.at = (self.at + frames) % length;
            }
            (Slot::Event(from), Slot::Event(to)) => {
                let end = now + frames as u64;
                // Those due in this block leave it, which makes room for as
                // many of those that come now.
                let leaving = self.waiting.partition_point(|(due, _)| *due < end);
                let count = io.counts[from as usize] as usize;
                for i in 0..count {
                    let event = io.events[from as usize * EVENTS_PER_BLOCK + i];
                    let room = DELAYED_EVENTS + leaving;
                    if self.waiting.len() < room.min(DELAYED_ROOM) {
                        let due = now + event.frame as u64 + self.frames as u64;
                        // After a latency got shorter, those still on their
                        // way may be due later than one that comes now.
                        match self.waiting.back() {
                            Some((last, _)) if *last > due => {
                                let at = self.waiting.partition_point(|(d, _)| *d <= due);
                                self.waiting.insert(at, (due, event));
                            }
                            _ => self.waiting.push_back((due, event)),
                        }
                    }
                }
                // Given in order; one the block's list has no room for waits
                // for the next block, with those after it.
                while let Some(&(due, mut event)) = self.waiting.front() {
                    if due >= end {
                        break;
                    }
                    event.frame = due.saturating_sub(now) as u32;
                    if !io.emit(Slot::Event(to), event) {
                        break;
                    }
                    self.waiting.pop_front();
                }
            }
            _ => {}
        }
    }
}

/// A program plus the buffers it runs in.
pub struct Engine {
    program: Program,
    sample_rate: f32,
    block: usize,
    streams: Vec<f32>,
    stream_dirty: Vec<bool>,
    values: Vec<f32>,
    events: Vec<Event>,
    counts: Vec<u32>,
    blobs: Vec<Blob>,
    /// How many frames late each node's own sound comes out, indexed like
    /// [`Program::nodes`].
    own: Vec<u32>,
    /// The inputs read late to line paths up, by step.
    delays: Vec<Delay>,
    /// How late the patch as a whole is: what every node that ends a path
    /// is lined up to.
    total: u32,
    /// The frame of the audio clock at which the current block starts, and
    /// the length of the block before.
    now: u64,
    last: usize,
    /// The steps of the current block that [`Engine::step`] has filled the
    /// delayed inputs of.
    filled: usize,
    /// The stream inputs a host gives sound to.
    pours: Vec<Pour>,
    /// The outputs somebody looks at, in the order their steps run, and the
    /// next one of the current block to take a copy of.
    taps: Vec<Tap>,
    tapped: usize,
    /// The steps of the current block that were begun and work beside, in
    /// the order they were.
    beside: Vec<usize>,
    /// The keys held on every wire of notes.
    held: Held,
}

impl Engine {
    /// Allocate everything `program` needs for blocks of up to `max_block`
    /// frames. This is the only place the engine allocates.
    pub fn new(program: Program, sample_rate: f32, max_block: usize) -> Engine {
        let own = program.latencies.clone();
        let program_steps = program.steps.len();
        let mut engine = Engine {
            held: Held::new(&program),
            streams: vec![0.0; program.streams as usize * max_block],
            stream_dirty: vec![false; program.streams as usize],
            values: program.values.clone(),
            events: vec![Event::default(); program.events as usize * EVENTS_PER_BLOCK],
            counts: vec![0; program.events as usize],
            blobs: program
                .blobs
                .iter()
                .map(|bytes| Blob::from(bytes.as_slice()))
                .collect(),
            program,
            sample_rate,
            block: max_block,
            own,
            delays: Vec::new(),
            total: 0,
            now: 0,
            last: 0,
            filled: 0,
            pours: Vec::new(),
            taps: Vec::new(),
            tapped: 0,
            beside: Vec::with_capacity(program_steps),
        };
        engine.line_up();
        engine
    }

    /// The sample rate the nodes are told.
    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    /// Run on at another sample rate, between blocks, as a served patch
    /// does when it moves to another sound device. Nothing is made anew:
    /// every node keeps its state and what it last gave, and is told the
    /// new rate from its next block on.
    pub fn set_sample_rate(&mut self, sample_rate: f32) {
        self.sample_rate = sample_rate;
    }

    /// Say that a node's sound comes out `frames` frames late, as a plugin's
    /// host says once the plugin is loaded. The engine then delays the
    /// paths beside it so that everything that meets again lines up, and
    /// lines every node that ends a path up with the latest one. Call it
    /// between blocks; it makes new memory when the delays change, and a
    /// delay that changes starts again from silence. Returns whether
    /// anything changed. A node that is not on the audio clock or not in the
    /// program is left alone.
    pub fn set_latency(&mut self, node: u32, frames: u32) -> bool {
        let frames = frames.min(crate::kind::MAX_LATENCY);
        match self.own.get_mut(node as usize) {
            Some(own) if *own != frames => {
                *own = frames;
                self.line_up();
                true
            }
            _ => false,
        }
    }

    /// How many frames late a node's own sound comes out.
    pub fn latency_of(&self, node: u32) -> u32 {
        self.own.get(node as usize).copied().unwrap_or(0)
    }

    /// How late the patch as a whole is, in frames: the sound that leaves
    /// it is this much behind the events and values that made it. A render
    /// to a file leaves this many frames out at its start.
    pub fn latency(&self) -> u32 {
        self.total
    }

    /// The inputs that are read late, as (node, input, frames), for reports
    /// and tests.
    pub fn delays(&self) -> Vec<(u32, usize, u32)> {
        let steps = &self.program.steps;
        self.delays
            .iter()
            .map(|d| (steps[d.step].node, d.input, d.frames as u32))
            .collect()
    }

    /// Work out which inputs of the audio clock must be read late, and by
    /// how much, from the latency of every node.
    ///
    /// A node's sound comes out as late as its latest stream or event input
    /// plus its own latency. Each of its inputs that comes in earlier than
    /// the latest is read late by the difference. A node whose streams and
    /// events nobody reads ends a path, such as the one that plays the
    /// sound: all of those are lined up with the latest of them, so a meter
    /// shows what is heard. Values are not delayed.
    fn line_up(&mut self) {
        // Put every input back where it read before.
        for delay in &self.delays {
            self.program.steps[delay.step].ins[delay.input].slot = delay.source;
        }
        for pour in &self.pours {
            self.program.steps[pour.step].ins[pour.input].slot = Slot::Stream(SILENCE);
        }
        let mut old = core::mem::take(&mut self.delays);
        self.streams
            .truncate(self.program.streams as usize * self.block);
        self.stream_dirty.truncate(self.program.streams as usize);
        self.events
            .truncate(self.program.events as usize * EVENTS_PER_BLOCK);
        self.counts.truncate(self.program.events as usize);
        let steps = &self.program.steps;

        // How late each step's outputs are, and whether anyone reads them.
        let mut late_at: BTreeMap<(bool, u32), (usize, u32)> = BTreeMap::new();
        let mut lateness = vec![0u32; steps.len()];
        let mut arrive = vec![0u32; steps.len()];
        let mut read = vec![false; steps.len()];
        let timed = |slot: Slot| match slot {
            Slot::Stream(b) if b != SILENCE => Some((true, b)),
            Slot::Event(e) if e != NO_EVENTS => Some((false, e)),
            _ => None,
        };
        // The latest input of each step: the step that gives it and how late.
        let mut inputs: Vec<Vec<Option<u32>>> = Vec::with_capacity(steps.len());
        for (index, step) in steps.iter().enumerate() {
            let mut each = Vec::with_capacity(step.ins.len());
            for input in &step.ins {
                let came = timed(input.slot).and_then(|key| late_at.get(&key)).copied();
                if let Some((from, _)) = came {
                    read[from] = true;
                }
                each.push(came.map(|(_, late)| late));
            }
            arrive[index] = each.iter().flatten().copied().max().unwrap_or(0);
            let own = self.own.get(step.node as usize).copied().unwrap_or(0);
            lateness[index] = arrive[index] + own;
            for &out in &step.outs {
                if let Some(key) = timed(out) {
                    late_at.insert(key, (index, lateness[index]));
                }
            }
            inputs.push(each);
        }
        // Every node that ends a path is lined up with the latest one.
        let ends = |index: usize| !read[index] && inputs[index].iter().any(Option::is_some);
        self.total = (0..steps.len())
            .filter(|&i| ends(i))
            .map(|i| lateness[i])
            .max()
            .unwrap_or(0);
        let mut wanted = Vec::new();
        for (index, step) in steps.iter().enumerate() {
            let own = self.own.get(step.node as usize).copied().unwrap_or(0);
            let target = match ends(index) {
                true => self.total.saturating_sub(own).max(arrive[index]),
                false => arrive[index],
            };
            for (k, came) in inputs[index].iter().enumerate() {
                if let Some(late) = came.filter(|late| *late < target) {
                    wanted.push((index, k, (target - late) as usize));
                }
            }
        }

        // Make the delays, keeping what a delay that did not change holds.
        for (index, k, frames) in wanted {
            let input = &mut self.program.steps[index].ins[k];
            let source = input.slot;
            let channels = input.channels.max(1) as usize;
            let kept = old.iter().position(|d| {
                d.step == index && d.input == k && d.frames == frames && d.source == source
            });
            // Events on their way through a delay that changed length are
            // still given, each on the frame it was due.
            let waited = match kept {
                Some(_) => None,
                None => old
                    .iter()
                    .position(|d| d.step == index && d.input == k && d.source == source)
                    .map(|at| core::mem::take(&mut old[at].waiting)),
            };
            let mut delay = match kept {
                Some(at) => old.swap_remove(at),
                None => Delay {
                    step: index,
                    input: k,
                    source,
                    slot: source,
                    channels,
                    frames,
                    line: Vec::new(),
                    at: 0,
                    waiting: VecDeque::new(),
                },
            };
            delay.slot = match source {
                Slot::Stream(_) => {
                    let first = self.streams.len() / self.block;
                    self.streams
                        .resize(self.streams.len() + channels * self.block, 0.0);
                    self.stream_dirty
                        .resize(self.stream_dirty.len() + channels, false);
                    if delay.line.len() != channels * frames {
                        delay.line = vec![0.0; channels * frames];
                        delay.at = 0;
                    }
                    Slot::Stream(first as u32)
                }
                _ => {
                    let list = self.counts.len();
                    self.events
                        .resize(self.events.len() + EVENTS_PER_BLOCK, Event::default());
                    self.counts.push(0);
                    if delay.waiting.capacity() < DELAYED_ROOM {
                        delay.waiting = VecDeque::with_capacity(DELAYED_ROOM);
                    }
                    if let Some(waited) = waited {
                        delay.waiting.extend(waited.into_iter().take(DELAYED_ROOM));
                    }
                    Slot::Event(list as u32)
                }
            };
            input.slot = delay.slot;
            self.delays.push(delay);
        }
        // An event input that is read on time now still gives what was on
        // its way, each on the frame it was due, through a delay of none.
        for was in old {
            let same = |d: &Delay| d.step == was.step && d.input == was.input;
            if was.waiting.is_empty()
                || !matches!(was.source, Slot::Event(_))
                || self.delays.iter().any(same)
            {
                continue;
            }
            let list = self.counts.len();
            self.events
                .resize(self.events.len() + EVENTS_PER_BLOCK, Event::default());
            self.counts.push(0);
            let slot = Slot::Event(list as u32);
            self.program.steps[was.step].ins[was.input].slot = slot;
            self.delays.push(Delay {
                frames: 0,
                slot,
                ..was
            });
        }
        by_step(&mut self.delays);
        for at in 0..self.pours.len() {
            self.seat(at);
        }
    }

    /// Give the pour at `at` a buffer that nothing else writes.
    fn seat(&mut self, at: usize) {
        let pour = &mut self.pours[at];
        pour.buffer = (self.streams.len() / self.block) as u32;
        self.streams.resize(self.streams.len() + self.block, 0.0);
        self.stream_dirty.push(false);
        let input = &mut self.program.steps[pour.step].ins[pour.input];
        // One buffer is one channel, whatever the input takes from a wire.
        (input.slot, input.channels) = (Slot::Stream(pour.buffer), 1);
    }

    /// Give `samples`, at the engine's rate, to a stream input nothing is
    /// wired into, behind what it was given before: it hears them as they
    /// are played, and silence after them. Call it between blocks: the first
    /// time it makes memory. Returns how many samples wait, or `None` when
    /// the node is not on the audio clock, the input is no stream or is
    /// wired, or [`crate::pour::MOST`] seconds wait already.
    pub fn pour(&mut self, node: u32, input: usize, samples: &[f32]) -> Option<usize> {
        let step = self.program.steps.iter().position(|s| s.node == node)?;
        let place = |pour: &Pour| (pour.step, pour.input) == (step, input);
        let at = match self.pours.iter().position(place) {
            Some(at) => at,
            None => {
                let slot = self.program.steps[step].ins.get(input)?.slot;
                if slot != Slot::Stream(SILENCE) {
                    return None;
                }
                self.pours.push(Pour::new(step, input));
                self.seat(self.pours.len() - 1);
                self.pours.len() - 1
            }
        };
        let pour = &mut self.pours[at];
        pour.voice
            .add(samples, self.sample_rate)
            .then(|| pour.voice.waits())
    }

    /// Let go of all that waits for an input since [`Engine::pour`].
    pub fn hush(&mut self, node: u32, input: usize) {
        let steps = &self.program.steps;
        for pour in &mut self.pours {
            if steps[pour.step].node == node && pour.input == input {
                pour.voice.hush();
            }
        }
    }

    /// Take over what waits for the inputs of nodes that are in both
    /// programs, where still nothing is wired into them.
    fn carry_pours(&mut self, old: &Engine) {
        if old.pours.is_empty() {
            return;
        }
        let mut added = Vec::new();
        {
            let steps: BTreeMap<(&str, &str), usize> =
                gathered(self.program.steps.iter().enumerate().map(|(at, step)| {
                    (
                        (
                            self.program.nodes[step.node as usize].as_str(),
                            self.program.kinds[step.kind as usize].as_str(),
                        ),
                        at,
                    )
                }));
            for pour in &old.pours {
                let was = &old.program.steps[pour.step];
                let key = (
                    old.program.nodes[was.node as usize].as_str(),
                    old.program.kinds[was.kind as usize].as_str(),
                );
                let Some(&step) = steps.get(&key) else {
                    continue;
                };
                let input = self.program.steps[step].ins.get(pour.input);
                if input.is_some_and(|input| input.slot == Slot::Stream(SILENCE)) {
                    added.push(pour.moved(step));
                }
            }
        }
        for pour in added {
            self.pours.push(pour);
            self.seat(self.pours.len() - 1);
        }
    }

    /// Give a trigger to an event input of a node on the audio clock, as if
    /// what it reads had sent one on the first frame of the next block. It
    /// goes beside what the input reads, wired or not, and after anything
    /// already waiting for that frame. Call it between blocks; the first
    /// trigger an input is given makes a little memory, as a delay does.
    /// Returns `false` when the node is not on the audio clock, the input is
    /// not an event input, or the input already holds as many as it can.
    pub fn fire(&mut self, node: u32, input: usize, value: f32) -> bool {
        let event = Event {
            frame: 0,
            data: [value.to_bits(), 0, 0],
        };
        self.give_event(node, input, event)
    }

    /// Give any event to an event input of a node on the audio clock, as
    /// [`Engine::fire`] gives a trigger: on the first frame of the next
    /// block, beside what the input reads, wired or not. A host uses it to
    /// let go of notes a source it took away left on.
    pub fn give_event(&mut self, node: u32, input: usize, mut event: Event) -> bool {
        event.frame = 0;
        let Some(index) = self.program.steps.iter().position(|s| s.node == node) else {
            return false;
        };
        let Some(slot) = self.program.steps[index].ins.get(input).map(|i| i.slot) else {
            return false;
        };
        if !matches!(slot, Slot::Event(_)) {
            return false;
        }
        let due = self.now + self.last as u64;
        let at = self.own_list(index, input);
        self.delays[at].wait(due, event)
    }

    /// Update an unwired constant number input slot in place (both runtime
    /// value and program constant) and record whether the patch explicitly set
    /// it, avoiding a full recompile and engine swap on parameter edits.
    pub fn set_value_in_place(
        &mut self,
        clock: u32,
        step_index: usize,
        input: usize,
        slot: Slot,
        value: f32,
        given: bool,
    ) -> bool {
        let Slot::Value(v) = slot else {
            return false;
        };
        let v = v as usize;
        if v >= self.values.len() || v >= self.program.values.len() {
            return false;
        }
        let step = match clock {
            AUDIO => self.program.steps.get_mut(step_index),
            MAIN => self.program.main.get_mut(step_index),
            own => self
                .program
                .ticks
                .get_mut(own as usize - 2)
                .and_then(|c| c.steps.get_mut(step_index)),
        };
        let Some(step) = step else {
            return false;
        };
        if step.ins.get(input).map(|i| i.slot) != Some(slot) {
            return false;
        }
        self.values[v] = value;
        self.program.values[v] = value;
        if let Some(flag) = step.given.get_mut(input) {
            *flag = given;
        }
        true
    }

    /// Update an unwired constant colour input slot in place (both runtime
    /// value and program constant) and record whether the patch explicitly set
    /// it.
    pub fn set_colour_in_place(
        &mut self,
        clock: u32,
        step_index: usize,
        input: usize,
        slot: Slot,
        colour: [f32; 4],
        given: bool,
    ) -> bool {
        let Slot::Colour(c) = slot else {
            return false;
        };
        let c = c as usize;
        if c + 4 > self.values.len() || c + 4 > self.program.values.len() {
            return false;
        }
        let step = match clock {
            AUDIO => self.program.steps.get_mut(step_index),
            MAIN => self.program.main.get_mut(step_index),
            own => self
                .program
                .ticks
                .get_mut(own as usize - 2)
                .and_then(|c| c.steps.get_mut(step_index)),
        };
        let Some(step) = step else {
            return false;
        };
        if step.ins.get(input).map(|i| i.slot) != Some(slot) {
            return false;
        }
        self.values[c..c + 4].copy_from_slice(&colour);
        self.program.values[c..c + 4].copy_from_slice(&colour);
        if let Some(flag) = step.given.get_mut(input) {
            *flag = given;
        }
        true
    }

    /// The delay the event input `input` of the step at `index` reads
    /// through, made now if it has none: it then reads a list of its own,
    /// filled from where it read before, as a delay of no frames does.
    fn own_list(&mut self, index: usize, input: usize) -> usize {
        let place = |d: &Delay| (d.step, d.input) == (index, input);
        if let Some(at) = self.delays.iter().position(place) {
            return at;
        }
        let list = self.counts.len();
        self.events
            .resize(self.events.len() + EVENTS_PER_BLOCK, Event::default());
        self.counts.push(0);
        let own = Slot::Event(list as u32);
        let source = core::mem::replace(&mut self.program.steps[index].ins[input].slot, own);
        let at = self.delays.partition_point(|d| d.step <= index);
        self.delays.insert(
            at,
            Delay {
                step: index,
                input,
                source,
                slot: own,
                channels: 1,
                frames: 0,
                line: Vec::new(),
                at: 0,
                waiting: VecDeque::with_capacity(DELAYED_ROOM),
            },
        );
        at
    }

    /// The events an event input of a node on the audio clock holds for
    /// the first frame of the next block, given with
    /// [`Engine::give_event`] or late on a delay: a host that gives an
    /// event again after [`Engine::carry`] sees whether it is still there.
    pub fn due(&self, node: u32, input: usize) -> impl Iterator<Item = Event> + '_ {
        let index = self.program.steps.iter().position(|s| s.node == node);
        let due = self.now + self.last as u64;
        self.delays
            .iter()
            .filter(move |d| Some(d.step) == index && d.input == input)
            .flat_map(|d| d.waiting.iter())
            .filter(move |(at, _)| *at <= due)
            .map(|(_, event)| *event)
    }

    /// Fill the delayed inputs of the step at `index` of the audio clock.
    fn fill(&mut self, index: usize, frames: usize) {
        let first = self.delays.partition_point(|d| d.step < index);
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            dirty: &mut self.stream_dirty,
            values: &mut self.values,
            events: &mut self.events,
            counts: &mut self.counts,
            blobs: &mut self.blobs,
        };
        for delay in self.delays[first..]
            .iter_mut()
            .take_while(|d| d.step == index)
        {
            delay.fill(self.now, frames, self.block, &mut io);
        }
    }

    /// Call nodes by other names, each old one with its new one: before
    /// [`Engine::carry`] takes this engine over, for those that went into a
    /// group or came out of one (see [`crate::moved`]).
    pub fn rename(&mut self, moved: &[(String, String)]) {
        for node in &mut self.program.nodes {
            if let Some((_, to)) = moved.iter().find(|(from, _)| from == node) {
                node.clone_from(to);
            }
        }
    }

    /// Take over what the nodes of `old` last gave: every value, colour,
    /// text and other blob output of a node that is in both programs under
    /// the same id and kind. A patch that is edited while it runs keeps its
    /// held values and the results of its jobs this way. Streams and events
    /// are made anew on every block and are not carried, but what the delays
    /// that line paths up hold is, for every delay that did not change, and
    /// so is what a display was shown of them.
    pub fn carry(&mut self, old: &Engine) {
        // What a host said of a node's latency holds in the new program too,
        // while the node is of the same kind.
        let said: BTreeMap<(&str, &str), u32> = gathered(
            (old.program.all_steps())
                .filter(|step| {
                    let n = step.node as usize;
                    old.own.get(n) != old.program.latencies.get(n)
                })
                .map(|step| {
                    let n = step.node as usize;
                    let kind = old.program.kinds[step.kind as usize].as_str();
                    ((old.program.nodes[n].as_str(), kind), old.own[n])
                }),
        );
        let mut changed = false;
        let now: Vec<(usize, u32)> = self
            .program
            .all_steps()
            .filter_map(|step| {
                let n = step.node as usize;
                let key = (
                    self.program.nodes[n].as_str(),
                    self.program.kinds[step.kind as usize].as_str(),
                );
                said.get(&key).map(|own| (n, *own))
            })
            .collect();
        for (n, own) in now {
            changed |= self.own[n] != own;
            self.own[n] = own;
        }
        if changed {
            self.line_up();
        }
        self.carry_delays(old);
        self.carry_taps(old);
        self.carry_pours(old);
        self.now = old.now + old.last as u64;
        let before: BTreeMap<&str, &Step> = gathered(
            (old.program.all_steps())
                .map(|step| (old.program.nodes[step.node as usize].as_str(), step)),
        );
        // Whether a node, or one made of a patch, was there.
        let there = |node: &str| {
            let inside = alloc::format!("{node}/");
            before.contains_key(node)
                || (before.range(inside.as_str()..).next())
                    .is_some_and(|(first, _)| first.starts_with(&inside))
        };
        for step in self.program.all_steps() {
            let node = self.program.nodes[step.node as usize].as_str();
            let Some(was) = before.get(node) else {
                // The sound went through an effect that only now got a switch.
                let kind = &self.program.kinds[step.kind as usize];
                let effect = crate::switch::before(node, kind);
                if let Some(Slot::Value(was)) = effect
                    .filter(|effect| there(effect))
                    .and_then(|_| step.ins.get(crate::switch::WAS))
                    .map(|input| input.slot)
                {
                    self.values[was as usize] = 1.0;
                }
                continue;
            };
            if self.program.kinds[step.kind as usize] != old.program.kinds[was.kind as usize] {
                continue;
            }
            for pair in step.outs.iter().zip(&was.outs) {
                match pair {
                    (Slot::Value(to), Slot::Value(from)) => {
                        self.values[*to as usize] = old.values[*from as usize];
                    }
                    (Slot::Colour(to), Slot::Colour(from)) => {
                        let (to, from) = (*to as usize, *from as usize);
                        self.values[to..to + 4].copy_from_slice(&old.values[from..from + 4]);
                    }
                    (Slot::Blob(to @ 1..), Slot::Blob(from)) => {
                        self.blobs[*to as usize] = old.blobs[*from as usize].clone();
                    }
                    _ => {}
                }
            }
        }
        self.carry_held(old);
    }

    /// Take over the keys held on the wires of `old`. What a node still
    /// sounds from a wire that is gone is let go of on the first frame of
    /// the next block, unless a source further up holds it still: a cable
    /// that is put through another node cuts no note. Nor does one that is
    /// put into another instrument: what it left sounds on until its key
    /// comes up, and the next key sounds on the other.
    fn carry_held(&mut self, old: &Engine) {
        fn name<'a>(program: &'a Program, step: &Step) -> (&'a str, &'a str) {
            (
                &program.nodes[step.node as usize],
                &program.kinds[step.kind as usize],
            )
        }
        let mut sources = old.held.sources.clone();
        // A host that steps the nodes itself did not say that the last ran.
        for source in &mut sources[old.held.next..] {
            for i in old.given(source) {
                source.take(&old.events[i]);
            }
        }
        // Where each step of the old program runs now, if it stays.
        let steps: BTreeMap<_, _> = gathered(
            (self.program.steps.iter().enumerate())
                .map(|(at, step)| (name(&self.program, step), at)),
        );
        let moved = |step: usize| {
            let step = &old.program.steps[step];
            steps.get(&name(&old.program, step)).copied()
        };
        let new_sources: BTreeMap<(usize, usize), usize> = gathered(
            self.held
                .sources
                .iter()
                .enumerate()
                .map(|(at, s)| ((s.step, s.out), at)),
        );
        let mut now = Vec::with_capacity(sources.len());
        for was in &sources {
            let at = moved(was.step).and_then(|step| new_sources.get(&(step, was.out)).copied());
            if let Some(at) = at {
                self.held.sources[at].keys = was.keys;
            }
            now.push(at);
        }
        let (kept, owed) = (&old.held.kept, &old.held.owed);
        if kept.is_empty() && owed.is_empty() && sources.iter().all(|s| s.keys == Keys::default()) {
            return;
        }
        let wires = self.note_wires();
        let before: BTreeMap<_, _> = gathered(
            (old.note_wires().into_iter())
                .filter_map(|((step, input), source)| Some(((moved(step)?, input), source))),
        );
        // The sources whose cable went into another input with this edit.
        let went = |source: usize| {
            (wires.iter()).any(|(to, from)| {
                *from == source && before.get(to).and_then(|was| now[*was]) != Some(source)
            })
        };
        let mut sounds: BTreeMap<(usize, usize), Keys> = BTreeMap::new();
        // What an input whose cable went elsewhere sounds on with: its source.
        let mut left: BTreeMap<(usize, usize), usize> = BTreeMap::new();
        for (&(step, input), &source) in &before {
            let wire = wires.get(&(step, input)).copied();
            if wire.is_none() || wire != now[source] {
                sounds.insert((step, input), sources[source].keys);
                if let Some(source) = now[source].filter(|source| went(*source)) {
                    left.insert((step, input), source);
                }
            }
        }
        for kept in kept {
            let Some(step) = moved(kept.step) else {
                continue;
            };
            let keys = sounds.entry((step, kept.input)).or_default();
            keys[kept.channel as usize] |= 1 << kept.key;
            if let Some(source) = now[kept.source].filter(|_| kept.left) {
                left.insert((step, kept.input), source);
            }
        }
        let owed =
            (owed.iter()).filter_map(|&(step, input, event)| Some((moved(step)?, input, event)));
        self.held.owed = owed.collect();
        for ((step, input), keys) in sounds {
            // Every source of notes that leads here, the nearest first.
            let mut above: Vec<usize> = wires.get(&(step, input)).copied().into_iter().collect();
            let mut next = 0;
            while let Some(&source) = above.get(next) {
                let from = self.held.sources[source].step;
                for (_, &more) in wires.range((from, 0)..(from + 1, 0)) {
                    if !above.contains(&more) {
                        above.push(more);
                    }
                }
                next += 1;
            }
            for (channel, key) in each(&keys) {
                let holds =
                    |s: &&usize| self.held.sources[**s].keys[channel as usize] >> key & 1 == 1;
                let left = left.get(&(step, input)).filter(holds);
                match above.iter().find(holds) {
                    // The wire itself says when it comes up.
                    Some(source) if above.first() == Some(source) => {}
                    found => match found.or(left) {
                        None => self.held.owed.push((step, input, off(channel, key))),
                        Some(&source) => self.held.kept.push(Kept {
                            step,
                            input,
                            source,
                            channel,
                            key,
                            left: found.is_none(),
                        }),
                    },
                }
            }
        }
        // Room for them is made here: a block makes no memory.
        for at in 0..self.held.kept.len() {
            let Kept { step, input, .. } = self.held.kept[at];
            self.own_list(step, input);
        }
        // One that the edit did not drop is there already.
        for at in 0..self.held.owed.len() {
            let (step, input, event) = self.held.owed[at];
            let node = self.program.steps[step].node;
            let wanted = (self.held.owed[..=at].iter()).filter(|o| **o == (step, input, event));
            if self.due(node, input).filter(|e| *e == event).count() < wanted.count() {
                self.give_event(node, input, event);
            }
        }
    }

    /// The keys that a node put into a note cable takes over: they sound
    /// behind its output `out`, and what holds them is wired to its `input`
    /// now. Each is given with the node, its channel and its key, and is the
    /// node's to let go of from then on. `takes` says which kinds do that.
    /// Call it after [`Engine::carry`].
    pub fn hand_over(
        &mut self,
        takes: impl Fn(&str) -> bool,
        input: usize,
        out: usize,
    ) -> Vec<(u32, u8, u8)> {
        let mut taken = Vec::new();
        if self.held.kept.is_empty() {
            return taken;
        }
        let wires = self.note_wires();
        let (program, held) = (&self.program, &mut self.held);
        held.kept.retain(|kept| {
            let Some(&near) = wires.get(&(kept.step, kept.input)) else {
                return true;
            };
            let source = &mut held.sources[near];
            let step = &program.steps[source.step];
            let between = source.out == out
                && takes(&program.kinds[step.kind as usize])
                && wires.get(&(source.step, input)) == Some(&kept.source);
            if between {
                source.keys[kept.channel as usize] |= 1 << kept.key;
                let key = (step.node, kept.channel, kept.key);
                if !taken.contains(&key) {
                    taken.push(key);
                }
            }
            !between
        });
        taken
    }

    /// Which source of notes each input reads, by step and input.
    fn note_wires(&self) -> BTreeMap<(usize, usize), usize> {
        let lists: BTreeMap<Slot, usize> = gathered(
            (self.held.sources.iter().enumerate())
                .map(|(at, source)| (self.program.steps[source.step].outs[source.out], at)),
        );
        let late: BTreeMap<_, _> =
            gathered((self.delays.iter()).map(|d| ((d.step, d.input), d.source)));
        let mut wires = BTreeMap::new();
        for (at, step) in self.program.steps.iter().enumerate() {
            for (input, read) in step.ins.iter().enumerate() {
                let from = late.get(&(at, input)).unwrap_or(&read.slot);
                if let Some(&source) = lists.get(from) {
                    wires.insert((at, input), source);
                }
            }
        }
        wires
    }

    /// Take over what the delays of `old` hold: the samples and the events
    /// still on their way of every delayed input that is the same in both
    /// programs. That is the same input of a node with the same id and
    /// kind, read from the same output of a node with the same id, or
    /// wired to nothing in both (it holds only what `fire` gave it). Sound
    /// goes on through a delay as late and with as many channels; events go
    /// on whatever the delay, each on the frame it was due. An edit
    /// elsewhere in the patch then does not put silence into a lined-up
    /// path or drop the notes it was holding back. A delay whose length
    /// changed starts from silence, as it does when a latency changes.
    fn carry_delays(&mut self, old: &Engine) {
        if old.delays.is_empty() {
            return;
        }
        // Which node's output the step at `reader` reads in a slot of the
        // audio clock: the last step before it that wrote there. A buffer
        // nobody reads goes back to be given to others, so the first step
        // that wrote it may be another node.
        fn maker(program: &Program, reader: usize, slot: Slot) -> Option<(&str, usize)> {
            program.steps[..reader].iter().rev().find_map(|step| {
                let out = step.outs.iter().position(|o| *o == slot)?;
                Some((program.nodes[step.node as usize].as_str(), out))
            })
        }
        // What identifies a delay across programs. An input nothing is
        // wired into reads from nobody, and holds only what `fire` gave it.
        fn identity(
            program: &Program,
            at: usize,
            input: usize,
            source: Slot,
        ) -> Option<(String, String, usize, String, usize)> {
            let step = &program.steps[at];
            let (from, out) = match source {
                Slot::Event(NO_EVENTS) => ("", usize::MAX),
                _ => maker(program, at, source)?,
            };
            Some((
                program.nodes[step.node as usize].clone(),
                program.kinds[step.kind as usize].clone(),
                input,
                from.into(),
                out,
            ))
        }
        let mut before: BTreeMap<_, &Delay> = gathered(
            old.delays
                .iter()
                .filter_map(|d| Some((identity(&old.program, d.step, d.input, d.source)?, d))),
        );
        for index in 0..self.delays.len() {
            let delay = &self.delays[index];
            let Some(key) = identity(&self.program, delay.step, delay.input, delay.source) else {
                continue;
            };
            let Some(was) = before.remove(&key) else {
                continue;
            };
            let delay = &mut self.delays[index];
            match (was.source, delay.source) {
                // Sound goes on only through a delay of the same length.
                (Slot::Stream(_), Slot::Stream(_))
                    if was.frames == delay.frames
                        && was.channels == delay.channels
                        && delay.line.len() == was.line.len() =>
                {
                    delay.line.copy_from_slice(&was.line);
                    delay.at = was.at;
                }
                // Events are given on the frame they were due either way.
                (Slot::Event(_), Slot::Event(_)) => {
                    delay.waiting.clear();
                    let room = delay.waiting.capacity();
                    delay.waiting.extend(was.waiting.iter().copied().take(room));
                }
                _ => {}
            }
        }
        // An event input that the new program reads on time still gives what
        // was on its way in the old one, through a delay of none, as it does
        // when a latency goes to nothing in one engine.
        before.retain(|_, was| matches!(was.source, Slot::Event(_)) && !was.waiting.is_empty());
        if before.is_empty() {
            return;
        }
        let mut added = false;
        for at in 0..self.program.steps.len() {
            for input in 0..self.program.steps[at].ins.len() {
                let source = self.program.steps[at].ins[input].slot;
                if !matches!(source, Slot::Event(_))
                    || self.delays.iter().any(|d| d.step == at && d.input == input)
                {
                    continue;
                }
                let Some(was) =
                    identity(&self.program, at, input, source).and_then(|key| before.remove(&key))
                else {
                    continue;
                };
                let list = self.counts.len();
                self.events
                    .resize(self.events.len() + EVENTS_PER_BLOCK, Event::default());
                self.counts.push(0);
                let slot = Slot::Event(list as u32);
                self.program.steps[at].ins[input].slot = slot;
                let mut waiting = VecDeque::with_capacity(DELAYED_ROOM);
                waiting.extend(was.waiting.iter().copied().take(DELAYED_ROOM));
                self.delays.push(Delay {
                    step: at,
                    input,
                    source,
                    slot,
                    channels: 1,
                    frames: 0,
                    line: Vec::new(),
                    at: 0,
                    waiting,
                });
                added = true;
            }
        }
        if added {
            by_step(&mut self.delays);
        }
    }

    /// The bytes each `blob:` constant of the program stands for, by hash,
    /// with whether they were given yet. A hash named twice is listed once.
    pub fn stored(&self) -> BTreeMap<[u8; 32], bool> {
        let mut all = BTreeMap::new();
        // No bytes at all need not be given: an empty input holds them.
        let empty = crate::hash::of(&[]);
        for (blob, hash) in &self.program.stored {
            let given = !self.blobs[*blob as usize].is_empty() || *hash == empty;
            *all.entry(*hash).or_insert(given) |= given;
        }
        all
    }

    /// Give the bytes of a `blob:` constant: every input that names `hash`
    /// holds `bytes` from now on, as one blob that readers share. The caller
    /// has checked that they are the bytes the hash names. Returns whether
    /// an input names it.
    pub fn give(&mut self, hash: &[u8; 32], bytes: &Blob) -> bool {
        let mut named = false;
        for (blob, wanted) in &self.program.stored {
            if wanted == hash {
                self.blobs[*blob as usize] = bytes.clone();
                named = true;
            }
        }
        named
    }

    /// Give a number or a colour slot what another engine, that runs part
    /// of the same program, made of it.
    pub fn put(&mut self, slot: Slot, given: &[f32]) {
        let (Slot::Value(at) | Slot::Colour(at)) = slot else {
            return;
        };
        if let Some(cells) = self.values.get_mut(at as usize..at as usize + given.len()) {
            cells.copy_from_slice(given);
        }
    }

    /// Give a blob slot what another engine, that runs part of the same
    /// program, made of it.
    pub fn put_blob(&mut self, slot: Slot, blob: Blob) {
        if let Slot::Blob(at) = slot
            && let (true, Some(held)) = (at != NO_BLOB, self.blobs.get_mut(at as usize))
        {
            *held = blob;
        }
    }

    /// The program being run.
    pub fn program(&self) -> &Program {
        &self.program
    }

    /// Exclusive upper bound of the hook-free step range starting at `index`.
    #[inline]
    fn next_wave_end(&self, index: usize) -> usize {
        let mut end = self.program.steps.len();
        if !self.delays.is_empty() {
            let at = self.delays.partition_point(|d| d.step < index);
            if let Some(d) = self.delays.get(at) {
                end = end.min(d.step);
            }
        }
        if let Some(tap) = self.taps.get(self.tapped) {
            end = end.min(tap.step);
        }
        if let Some(src) = self.held.sources.get(self.held.next) {
            end = end.min(src.step);
        }
        end
    }

    /// Run every node of the audio clock once for `frames` frames. Never
    /// allocates.
    ///
    /// # Panics
    /// If `frames` is larger than the `max_block` given to [`Engine::new`].
    pub fn block(&mut self, runner: &mut dyn Runner, frames: usize) {
        assert!(
            frames <= self.block,
            "block of {frames} frames exceeds the engine's maximum"
        );
        self.next_block(frames);
        let len = self.program.steps.len();
        let mut index = 0;
        while index < len {
            if !self.beside.is_empty() {
                self.finish(runner, Some(index), frames);
            }
            if self.beside.is_empty() {
                let wave_end = self.next_wave_end(index);
                if wave_end > index + 1 {
                    let mut io = Io {
                        frames,
                        sample_rate: self.sample_rate,
                        block: self.block,
                        streams: &mut self.streams,
                        dirty: &mut self.stream_dirty,
                        values: &mut self.values,
                        events: &mut self.events,
                        counts: &mut self.counts,
                        blobs: &mut self.blobs,
                    };
                    let done = runner.run_wave(&self.program.steps[index..wave_end], &mut io);
                    if done > 0 {
                        debug_assert!(done <= wave_end - index);
                        index += done.min(wave_end - index);
                        continue;
                    }
                }
            }
            if !self.delays.is_empty() {
                self.fill(index, frames);
            }
            let mut io = Io {
                frames,
                sample_rate: self.sample_rate,
                block: self.block,
                streams: &mut self.streams,
                dirty: &mut self.stream_dirty,
                values: &mut self.values,
                events: &mut self.events,
                counts: &mut self.counts,
                blobs: &mut self.blobs,
            };
            if runner.begin(&self.program.steps[index], &mut io) {
                self.beside.push(index);
            }
            self.tap(index + 1);
            index += 1;
        }
        self.finish(runner, None, frames);
    }

    /// Have the steps that work beside write what they made: those the step
    /// `before` waits for, or all. It waits for one whose output it reads, or
    /// whose buffer it takes, which it does when nothing reads that output.
    fn finish(&mut self, runner: &mut dyn Runner, before: Option<usize>, frames: usize) {
        let mut at = 0;
        while let Some(&index) = self.beside.get(at) {
            let step = &self.program.steps[index];
            let needed = before.is_none_or(|before| {
                let next = &self.program.steps[before];
                next.from.contains(&Some(step.node))
                    || next.outs.iter().any(|out| step.outs.contains(out))
            });
            if !needed {
                at += 1;
                continue;
            }
            self.beside.remove(at);
            let mut io = Io {
                frames,
                sample_rate: self.sample_rate,
                block: self.block,
                streams: &mut self.streams,
                dirty: &mut self.stream_dirty,
                values: &mut self.values,
                events: &mut self.events,
                counts: &mut self.counts,
                blobs: &mut self.blobs,
            };
            runner.finish(step, &mut io);
            // Whoever looks at it was passed over when it was begun.
            let first = self.taps.partition_point(|tap| tap.step < index);
            let mut taps = core::mem::take(&mut self.taps);
            for tap in taps[first..].iter_mut().take_while(|t| t.step == index) {
                self.hear(tap);
            }
            self.taps = taps;
        }
    }

    /// Fill the inputs a host gives sound to.
    fn poured(&mut self, frames: usize) {
        for pour in &mut self.pours {
            self.stream_dirty[pour.buffer as usize] = true;
            let from = pour.buffer as usize * self.block;
            pour.voice
                .fill(&mut self.streams[from..][..frames], self.sample_rate);
        }
    }

    /// Go on to a block of `frames` frames.
    fn next_block(&mut self, frames: usize) {
        self.tap(self.program.steps.len());
        self.tapped = 0;
        self.held.next = 0;
        self.held.owed.clear();
        self.counts.fill(0);
        self.now += self.last as u64;
        self.last = frames;
        self.poured(frames);
    }

    /// Copy what the steps before `done` gave, for those that are looked at,
    /// before a later step takes the same buffer.
    #[inline]
    fn tap(&mut self, done: usize) {
        while self.tapped < self.taps.len() && self.taps[self.tapped].step < done {
            if !self.beside.contains(&self.taps[self.tapped].step) {
                let mut taps = core::mem::take(&mut self.taps);
                self.hear(&mut taps[self.tapped]);
                self.taps = taps;
            }
            self.tapped += 1;
        }
        while (self.held.sources.get(self.held.next)).is_some_and(|source| source.step < done) {
            self.count(self.held.next);
            self.held.next += 1;
        }
    }

    /// Take in the keys a source of notes put down and let go of in the
    /// current block, and let go of them where an edit left them sounding.
    fn count(&mut self, at: usize) {
        for i in self.given(&self.held.sources[at]) {
            let Some((channel, key)) = self.held.sources[at].take(&self.events[i]) else {
                continue;
            };
            let mut k = 0;
            while let Some(kept) = self.held.kept.get(k) {
                if (kept.source, kept.channel, kept.key) != (at, channel, key) {
                    k += 1;
                    continue;
                }
                let kept = self.held.kept.swap_remove(k);
                let place = |d: &Delay| (d.step, d.input) == (kept.step, kept.input);
                if let Some(delay) = self.delays.iter().position(place) {
                    self.delays[delay].wait(self.now, off(channel, key));
                }
            }
        }
    }

    /// Where the events a source gave in the current block are.
    fn given(&self, source: &Source) -> core::ops::Range<usize> {
        let Slot::Event(list) = self.program.steps[source.step].outs[source.out] else {
            return 0..0;
        };
        let from = list as usize * EVENTS_PER_BLOCK;
        from..from + self.counts[list as usize] as usize
    }

    /// Give a tap what its output holds of the current block.
    fn hear(&self, tap: &mut Tap) {
        let step = &self.program.steps[tap.step];
        match step.outs[tap.out] {
            Slot::Stream(b) => {
                let channel = |c: usize| &self.streams[(b as usize + c) * self.block..];
                let right = usize::from(step.channels[tap.out] > 1);
                tap.stream(
                    self.now,
                    &channel(0)[..self.last],
                    &channel(right)[..self.last],
                );
            }
            Slot::Event(e) => {
                let from = e as usize * EVENTS_PER_BLOCK;
                let count = self.counts[e as usize] as usize;
                tap.events(&self.events[from..][..count]);
            }
            _ => {}
        }
    }

    /// Take over the taps of `old` whose node is in both programs under the
    /// same id and kind: a wave goes on and a held key stays held through an
    /// edit elsewhere in the patch.
    fn carry_taps(&mut self, old: &Engine) {
        if old.taps.is_empty() {
            return;
        }
        let steps: BTreeMap<(&str, &str), usize> =
            gathered(self.program.steps.iter().enumerate().map(|(at, step)| {
                (
                    (
                        self.program.nodes[step.node as usize].as_str(),
                        self.program.kinds[step.kind as usize].as_str(),
                    ),
                    at,
                )
            }));
        for (at, tap) in old.taps.iter().enumerate() {
            let was = &old.program.steps[tap.step];
            let key = (
                old.program.nodes[was.node as usize].as_str(),
                old.program.kinds[was.kind as usize].as_str(),
            );
            let Some(&step) = steps.get(&key) else {
                continue;
            };
            let mut tap = tap.clone();
            if at >= old.tapped {
                old.hear(&mut tap);
            }
            tap.step = step;
            if tap.fits(self.program.steps[step].outs.get(tap.out)) {
                self.taps.push(tap);
            }
        }
        sort_by_key(&mut self.taps, |tap| (tap.step, tap.out, tap.is_whole()));
        self.tapped = self.taps.len();
    }

    /// What the stream or event output `out` of a node carries, for a
    /// display (see [`Tap::say`]); `notes` says that its events are notes.
    /// It is followed from the first ask on, so that one hears nothing yet.
    /// One that is not asked for in two seconds of sound is let go at the
    /// next ask. Call it between blocks: it makes memory. `None` for an
    /// output that is neither, or whose node is not on the audio clock.
    pub fn listen(&mut self, node: u32, out: usize, notes: bool) -> Option<&Tap> {
        self.follow(node, out, false, |step, slot, _| {
            Tap::new(step, out, slot, notes)
        })
    }

    /// The sound of the stream output `out` of a node, every sample of its
    /// first two channels, from the frame `since` of the audio clock on (see
    /// [`Engine::now`]). It is kept from the first ask on, for two seconds,
    /// so one who asks a few times a second misses nothing; one who asks
    /// later gets what is still there, which begins at [`Piece::frame`].
    /// Call it between blocks, as [`Engine::listen`]. `None` for an output
    /// that is no stream, or whose node is not on the audio clock.
    pub fn overhear(&mut self, node: u32, out: usize, since: u64) -> Option<Piece> {
        let (kept, next) = (self.sample_rate as usize * 2, self.now + self.last as u64);
        self.follow(node, out, true, |step, slot, wide| {
            Tap::whole(step, out, slot, wide, kept, next)
        })?
        .piece(since)
    }

    /// The tap on an output, put there by `new` when there is none: with the
    /// step it is of, where that lies, and whether it has two channels.
    fn follow(
        &mut self,
        node: u32,
        out: usize,
        whole: bool,
        new: impl FnOnce(usize, Slot, bool) -> Option<Tap>,
    ) -> Option<&Tap> {
        // What the last block gave is copied before the taps move.
        self.tap(self.program.steps.len());
        let (now, patience) = (self.now, self.sample_rate as u64 * 2);
        let step = self.program.steps.iter().position(|s| s.node == node)?;
        let key = |tap: &Tap| (tap.step, tap.out, tap.is_whole());
        self.taps
            .retain(|tap| key(tap) == (step, out, whole) || tap.asked + patience >= now);
        let at = self
            .taps
            .partition_point(|tap| key(tap) < (step, out, whole));
        if self.taps.get(at).map(key) != Some((step, out, whole)) {
            let of = &self.program.steps[step];
            let tap = new(step, *of.outs.get(out)?, of.channels[out] > 1)?;
            self.taps.insert(at, tap);
        }
        self.tapped = self.taps.len();
        self.taps[at].asked = now;
        self.taps.get(at)
    }

    /// Run the nodes of the main clock once. `frames` is how many audio
    /// frames have passed since its last tick. The engine does not allocate
    /// here, but the nodes that run may: this is where blobs are made.
    pub fn main(&mut self, runner: &mut dyn Runner, frames: usize) {
        self.run(runner, frames, |program| &program.main);
    }

    /// Run the nodes of one own-clock node once. `frames` is how many audio
    /// frames have passed since its last tick, so a kind's `seconds()` is the
    /// time since it last ran.
    ///
    /// # Panics
    /// If `tick` is not an index into the program's ticks.
    pub fn tick(&mut self, runner: &mut dyn Runner, tick: usize, frames: usize) {
        self.run(runner, frames, |program| &program.ticks[tick].steps);
    }

    fn run(&mut self, runner: &mut dyn Runner, frames: usize, steps: impl Fn(&Program) -> &[Step]) {
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            dirty: &mut self.stream_dirty,
            values: &mut self.values,
            events: &mut self.events,
            counts: &mut self.counts,
            blobs: &mut self.blobs,
        };
        for step in steps(&self.program) {
            runner.run(step, &mut io);
        }
    }

    /// The nodes of one clock in running order: [`AUDIO`], [`MAIN`], or two
    /// more than an index into the program's ticks. Empty for a clock the
    /// program does not have.
    pub fn schedule(&self, clock: u32) -> &[Step] {
        match clock {
            AUDIO => &self.program.steps,
            MAIN => &self.program.main,
            own => match self.program.ticks.get(own as usize - 2) {
                Some(tick) => &tick.steps,
                None => &[],
            },
        }
    }

    /// Start a block that is run one node at a time with [`Engine::step`].
    /// A runner that cannot be called back, such as a page that runs each
    /// kind itself, drives the engine this way instead of with
    /// [`Engine::block`], [`Engine::main`] and [`Engine::tick`].
    ///
    /// # Panics
    /// If the clock is [`AUDIO`] and `frames` is larger than the `max_block`
    /// given to [`Engine::new`].
    pub fn begin(&mut self, clock: u32, frames: usize) {
        if clock == AUDIO {
            assert!(
                frames <= self.block,
                "block of {frames} frames exceeds the engine's maximum"
            );
            self.next_block(frames);
            self.filled = 0;
        }
    }

    /// Give `run` the node at `index` of [`Engine::schedule`] and its view
    /// of the buffers. Call it for every node of the clock in order after
    /// [`Engine::begin`], as often for each as the runner needs. Returns
    /// nothing when the clock has no such node.
    pub fn step<R>(
        &mut self,
        clock: u32,
        index: usize,
        frames: usize,
        run: impl FnOnce(&Step, &mut Io<'_>) -> R,
    ) -> Option<R> {
        if clock == AUDIO && index >= self.filled && index < self.program.steps.len() {
            // Delayed inputs are filled once a block, the first time their
            // step is run.
            for skipped in self.filled..=index {
                self.fill(skipped, frames);
            }
            self.filled = index + 1;
        }
        if clock == AUDIO {
            self.tap(index);
        }
        let step = match clock {
            AUDIO => self.program.steps.get(index),
            MAIN => self.program.main.get(index),
            own => self.program.ticks.get(own as usize - 2)?.steps.get(index),
        }?;
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            dirty: &mut self.stream_dirty,
            values: &mut self.values,
            events: &mut self.events,
            counts: &mut self.counts,
            blobs: &mut self.blobs,
        };
        Some(run(step, &mut io))
    }

    /// Current blob in a blob slot, for displays and tests.
    pub fn blob(&self, slot: Slot) -> Option<&Blob> {
        match slot {
            Slot::Blob(b) => self.blobs.get(b as usize),
            _ => None,
        }
    }

    /// Current colour in a colour slot, for displays and tests.
    pub fn colour(&self, slot: Slot) -> Option<[f32; 4]> {
        match slot {
            Slot::Colour(v) => {
                let c = self.values.get(v as usize..v as usize + 4)?;
                Some([c[0], c[1], c[2], c[3]])
            }
            _ => None,
        }
    }

    /// Current number in a value slot, for meters and tests.
    pub fn value(&self, slot: Slot) -> Option<f32> {
        match slot {
            Slot::Value(v) => self.values.get(v as usize).copied(),
            _ => None,
        }
    }
}
