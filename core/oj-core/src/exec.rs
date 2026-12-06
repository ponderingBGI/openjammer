//! The block executor: runs a compiled program one block at a time.

use crate::compile::{Input, Program, Slot, Step, AUDIO, MAIN, NO_BLOB, NO_EVENTS, SILENCE};
use alloc::collections::BTreeMap;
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
    values: &'a mut [f32],
    events: &'a mut [Event],
    counts: &'a mut [u32],
    blobs: &'a mut [Blob],
}

impl Io<'_> {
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

    /// Current number of a value input, clamped to the kind's range.
    pub fn value(&self, input: &Input) -> f32 {
        match input.slot {
            Slot::Value(v) => self.values[v as usize].clamp(input.min, input.max),
            _ => 0.0,
        }
    }

    /// Buffer of a stream output, to be filled.
    pub fn stream_out(&mut self, slot: Slot) -> &mut [f32] {
        match slot {
            Slot::Stream(b) if b != SILENCE => {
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
                &mut self.streams[(*b as usize + channel) * self.block..][..frames]
            }
            _ => &mut [],
        }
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
            let from = match source {
                SILENCE => 0,
                b => (b as usize + of) * self.block,
            };
            let to = (*to as usize + channel) * self.block;
            self.streams.copy_within(from..from + frames, to);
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

/// A program plus the buffers it runs in.
pub struct Engine {
    program: Program,
    sample_rate: f32,
    block: usize,
    streams: Vec<f32>,
    values: Vec<f32>,
    events: Vec<Event>,
    counts: Vec<u32>,
    blobs: Vec<Blob>,
}

impl Engine {
    /// Allocate everything `program` needs for blocks of up to `max_block`
    /// frames. This is the only place the engine allocates.
    pub fn new(program: Program, sample_rate: f32, max_block: usize) -> Engine {
        Engine {
            streams: vec![0.0; program.streams as usize * max_block],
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
        }
    }

    /// Take over what the nodes of `old` last gave: every value, colour,
    /// text and other blob output of a node that is in both programs under
    /// the same id and kind. A patch that is edited while it runs keeps its
    /// held values and the results of its jobs this way. Streams and events
    /// are made anew on every block and are not carried.
    pub fn carry(&mut self, old: &Engine) {
        let before: BTreeMap<&str, &Step> = old
            .program
            .all_steps()
            .map(|step| (old.program.nodes[step.node as usize].as_str(), step))
            .collect();
        for step in self.program.all_steps() {
            let Some(was) = before.get(self.program.nodes[step.node as usize].as_str()) else {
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

    /// The program being run.
    pub fn program(&self) -> &Program {
        &self.program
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
        self.counts.fill(0);
        self.run(runner, frames, |program| &program.steps);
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
            self.counts.fill(0);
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
