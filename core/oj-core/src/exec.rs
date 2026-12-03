//! The block executor: runs a compiled program one block at a time.

use crate::compile::{Input, Program, Slot, Step, SILENCE};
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

/// A step's view of the buffers during one block.
pub struct Io<'a> {
    /// Frames to render in this block.
    pub frames: usize,
    /// Sample rate of the clock, in Hz.
    pub sample_rate: f32,
    block: usize,
    streams: &'a mut [f32],
    values: &'a mut [f32],
}

impl Io<'_> {
    /// Samples of a stream input.
    pub fn stream(&self, input: &Input) -> &[f32] {
        match input.slot {
            Slot::Stream(b) => &self.streams[b as usize * self.block..][..self.frames],
            Slot::Value(_) => &[],
        }
    }

    /// Current number of a value input, clamped to the kind's range.
    pub fn value(&self, input: &Input) -> f32 {
        match input.slot {
            Slot::Value(v) => self.values[v as usize].clamp(input.min, input.max),
            Slot::Stream(_) => 0.0,
        }
    }

    /// Buffer of a stream output, to be filled.
    pub fn stream_out(&mut self, slot: Slot) -> &mut [f32] {
        match slot {
            Slot::Stream(b) if b != SILENCE => {
                &mut self.streams[b as usize * self.block..][..self.frames]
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
}

impl Engine {
    /// Allocate everything `program` needs for blocks of up to `max_block`
    /// frames. This is the only place the engine allocates.
    pub fn new(program: Program, sample_rate: f32, max_block: usize) -> Engine {
        Engine {
            streams: vec![0.0; program.streams as usize * max_block],
            values: program.values.clone(),
            program,
            sample_rate,
            block: max_block,
        }
    }

    /// The program being run.
    pub fn program(&self) -> &Program {
        &self.program
    }

    /// Run every step once for `frames` frames. Never allocates.
    ///
    /// # Panics
    /// If `frames` is larger than the `max_block` given to [`Engine::new`].
    pub fn block(&mut self, runner: &mut dyn Runner, frames: usize) {
        assert!(
            frames <= self.block,
            "block of {frames} frames exceeds the engine's maximum"
        );
        let mut io = Io {
            frames,
            sample_rate: self.sample_rate,
            block: self.block,
            streams: &mut self.streams,
            values: &mut self.values,
        };
        for step in &self.program.steps {
            runner.run(step, &mut io);
        }
    }

    /// Current number in a value slot, for meters and tests.
    pub fn value(&self, slot: Slot) -> Option<f32> {
        match slot {
            Slot::Value(v) => self.values.get(v as usize).copied(),
            Slot::Stream(_) => None,
        }
    }
}
