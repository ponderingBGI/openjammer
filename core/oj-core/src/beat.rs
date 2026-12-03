//! When the clocks of a program tick.
//!
//! Time is counted in audio frames. A node with its own clock ticks at the
//! rate on its first input, after the audio block that contains the tick, so
//! it reads what the audio clock produced up to then. A tick is given the
//! frames until the next one. The main clock ticks at a fixed rate in the
//! same way. Clocks tick in time order.

use crate::compile::{Input, Program, Slot, Step, MAIN, NO_BLOB};
use crate::exec::Engine;
use alloc::collections::BTreeMap;
use alloc::vec::Vec;

/// One tick that is due: which clock, and what it covers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Due {
    /// The clock, as [`Engine::schedule`] counts them: [`MAIN`], or two more
    /// than an index into the program's ticks.
    pub clock: u32,
    /// The frames until this clock's next tick, which the tick is run for.
    pub frames: usize,
    /// When the tick happens, in seconds from the start.
    pub seconds: f64,
}

/// The beat of every clock of a running program but the audio clock.
#[derive(Debug, Clone)]
pub struct Beat {
    sample_rate: f64,
    main_rate: f32,
    /// Index 0 is the main clock, at a fixed rate. Index k + 1 is own-clock
    /// node k, whose rate is the first input of the node that is the clock.
    rates: Vec<Option<Input>>,
    /// When each clock ticks next, in frames from the start.
    next: Vec<f64>,
    order: Vec<usize>,
    done: usize,
}

fn steps(program: &Program, k: usize) -> &[Step] {
    match k.checked_sub(1) {
        None => &program.main,
        Some(tick) => &program.ticks[tick].steps,
    }
}

/// The order in which clocks tick when they are due at the same instant: a
/// clock that another one reads from goes first, and otherwise the main
/// clock, then the one whose node comes first in the patch.
fn tie_order(program: &Program) -> Vec<usize> {
    let n = program.ticks.len() + 1;
    let writes = |k: usize, slot: Slot| {
        let mut outs = steps(program, k).iter().flat_map(|step| &step.outs);
        slot != Slot::Blob(NO_BLOB) && outs.any(|out| *out == slot)
    };
    let reads_from = |reader: usize, writer: usize| {
        let mut ins = steps(program, reader).iter().flat_map(|s| &s.ins);
        reader != writer && ins.any(|input| writes(writer, input.slot))
    };
    let mut order = Vec::with_capacity(n);
    while order.len() < n {
        let left = || (0..n).filter(|k| !order.contains(k));
        // Two clocks that read from each other have no right order; the
        // earlier node goes first.
        let free = left().find(|&k| !left().any(|other| reads_from(k, other)));
        let pick = free.or(left().next()).unwrap_or(0);
        order.push(pick);
    }
    order
}

/// The rate inputs of a program's clocks and the order they tick in.
fn clocks(program: &Program) -> (Vec<Option<Input>>, Vec<usize>) {
    let rates = core::iter::once(None)
        .chain(program.ticks.iter().map(|tick| {
            let own = tick.steps.iter().find(|step| step.node == tick.node);
            own.and_then(|step| step.ins.first()).copied()
        }))
        .collect();
    let order = tie_order(program)
        .into_iter()
        .filter(|&k| k > 0 || !program.main.is_empty())
        .collect();
    (rates, order)
}

/// The whole number nearest to a time that is never negative.
fn round(frames: f64) -> f64 {
    (frames + 0.5) as u64 as f64
}

impl Beat {
    /// The beat of `program` at its start. The main clock ticks `main_rate`
    /// times a second.
    pub fn new(program: &Program, sample_rate: u32, main_rate: f32) -> Beat {
        let (rates, order) = clocks(program);
        Beat {
            sample_rate: sample_rate as f64,
            main_rate,
            next: rates.iter().map(|_| 0.0).collect(),
            rates,
            order,
            done: 0,
        }
    }

    /// Frames run so far.
    pub fn done(&self) -> usize {
        self.done
    }

    /// Every clock that ticks, in the order they tick in when they are due
    /// at the same instant. Before time starts, each is run once for no
    /// frames in this order, so its values exist: the first audio block
    /// reads them, and a rate that something drives is known before the
    /// first tick is timed.
    pub fn clocks(&self) -> Vec<u32> {
        self.order.iter().map(|&k| k as u32 + MAIN).collect()
    }

    /// An audio block of `frames` frames was run.
    pub fn pass(&mut self, frames: usize) {
        self.done += frames;
    }

    /// The earliest tick that fell inside the audio run so far, if any, and
    /// count it as done. Ask again after running it until there is none, so
    /// a clock that reads another sees what it had at that moment.
    pub fn tick(&mut self, engine: &Engine) -> Option<Due> {
        let k = self
            .order
            .iter()
            .copied()
            // Adding periods leaves a tick a hair early or late, so one
            // that lands on the block's end waits for the next block.
            .filter(|&k| self.next[k] < self.done as f64 - 1e-6)
            .min_by(|&a, &b| self.next[a].total_cmp(&self.next[b]))?;
        let at = self.next[k];
        let rate = match k {
            0 => self.main_rate,
            _ => self.rates[k]
                .and_then(|input| Some(engine.value(input.slot)?.clamp(input.min, input.max)))
                .filter(|rate| *rate > 0.0)
                .unwrap_or(50.0),
        };
        // A tick covers the time until the next one, as a block does. Both
        // ends are counted in whole frames from the start, so the rounding
        // never adds up.
        let next = at + self.sample_rate / rate as f64;
        self.next[k] = next;
        Some(Due {
            clock: k as u32 + MAIN,
            frames: (round(next) - round(at)) as usize,
            seconds: at / self.sample_rate,
        })
    }

    /// Go on with `new` in place of `old`. A clock whose node is in both
    /// keeps its beat. Returns the clocks that are new: like at the start,
    /// each is run once for no frames so that its rate is known.
    pub fn swap(&mut self, old: &Program, new: &Program) -> Vec<u32> {
        let beats: BTreeMap<&str, f64> = old
            .ticks
            .iter()
            .zip(&self.next[1..])
            .map(|(tick, next)| (old.nodes[tick.node as usize].as_str(), *next))
            .collect();
        // A clock that nothing ran on did not tick: it starts now, and does
        // not make up for the time it was idle.
        let main = match self.order.contains(&0) {
            true => self.next[0],
            false => self.done as f64,
        };
        let mut next = alloc::vec![main];
        let mut fresh = Vec::new();
        for (k, tick) in new.ticks.iter().enumerate() {
            let beat = beats.get(new.nodes[tick.node as usize].as_str());
            if beat.is_none() {
                fresh.push(k as u32 + 1 + MAIN);
            }
            next.push(beat.copied().unwrap_or(self.done as f64));
        }
        (self.rates, self.order) = clocks(new);
        self.next = next;
        fresh
    }
}
