//! The block executor: runs a compiled program one block at a time.

use crate::compile::{Input, Program, Slot, Step, NO_EVENTS, SILENCE};
use alloc::vec;
use alloc::vec::Vec;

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
}

impl Io<'_> {
    /// Samples of a stream input.
    pub fn stream(&self, input: &Input) -> &[f32] {
        match input.slot {
            Slot::Stream(b) => {
                &self.streams[b as usize * self.block..][..self.frames.min(self.block)]
            }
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

    /// Publish a value output.
    pub fn set_value(&mut self, slot: Slot, value: f32) {
        if let Slot::Value(v) = slot {
            self.values[v as usize] = value;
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
            program,
            sample_rate,
            block: max_block,
        }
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
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            values: &mut self.values,
            events: &mut self.events,
            counts: &mut self.counts,
        };
        for step in &self.program.steps {
            runner.run(step, &mut io);
        }
    }

    /// Run the nodes of one own-clock node once. `frames` is how many audio
    /// frames have passed since its last tick, so a kind's `seconds()` is the
    /// time since it last ran. Never allocates.
    ///
    /// # Panics
    /// If `tick` is not an index into the program's ticks.
    pub fn tick(&mut self, runner: &mut dyn Runner, tick: usize, frames: usize) {
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            values: &mut self.values,
            events: &mut self.events,
            counts: &mut self.counts,
        };
        for step in &self.program.ticks[tick].steps {
            runner.run(step, &mut io);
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
