//! Running a compiled patch through time: the audio clock in blocks, and
//! the main clock and every clock of its own at their rates.

use crate::kinds::Library;
use crate::sandbox::Sandbox;
use crate::{BLOCK, MAIN_RATE};
use oj_core::{Engine, Input, Program};
use std::collections::HashMap;

/// When a clock ticks next, in frames from the start.
struct Ticking {
    next: f64,
}

/// The order in which clocks tick when they are due at the same instant: a
/// clock that another one reads from goes first, and otherwise the main
/// clock, then the one whose node comes first in the patch. The main clock
/// is index 0 and own-clock node `k` is index `k + 1`.
fn tie_order(program: &oj_core::Program) -> Vec<usize> {
    let n = program.ticks.len() + 1;
    let steps = |k: usize| match k.checked_sub(1) {
        None => &program.main,
        Some(tick) => &program.ticks[tick].steps,
    };
    let writes = |k: usize, slot: oj_core::Slot| {
        let mut outs = steps(k).iter().flat_map(|step| &step.outs);
        slot != oj_core::Slot::Blob(oj_core::NO_BLOB) && outs.any(|out| *out == slot)
    };
    let reads_from = |reader: usize, writer: usize| {
        let mut ins = steps(reader).iter().flat_map(|s| &s.ins);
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

/// A program that is being run, and how far it has come.
///
/// Time is counted in audio frames. A node with its own clock ticks at the
/// rate on its first input, after the audio block that contains the tick, so
/// it reads what the audio clock produced up to then. A tick is given the
/// frames until the next one. The main clock ticks [`MAIN_RATE`] times a
/// second in the same way. Clocks tick in time order.
pub struct Player {
    engine: Engine,
    /// The sandbox the nodes run in, with what they recorded.
    pub sandbox: Sandbox,
    sample_rate: u32,
    /// Clock 0 is the main clock, at a fixed rate. Clock k + 1 is own-clock
    /// node k, whose rate is the first input of the node that is the clock.
    rates: Vec<Option<Input>>,
    ticking: Vec<Ticking>,
    order: Vec<usize>,
    done: usize,
}

/// The rate inputs of a program's clocks and the order they tick in.
fn clocks(program: &Program) -> (Vec<Option<Input>>, Vec<usize>) {
    let rates = std::iter::once(None)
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

impl Player {
    /// Load the kinds of `program` and stand at its start.
    pub fn new(program: Program, library: &Library, sample_rate: u32) -> Result<Player, String> {
        let mut sandbox = Sandbox::new(BLOCK)?;
        sandbox.prepare(&program, library)?;
        let (rates, order) = clocks(&program);
        Ok(Player {
            ticking: rates.iter().map(|_| Ticking { next: 0.0 }).collect(),
            rates,
            order,
            engine: Engine::new(program, sample_rate as f32, BLOCK),
            sandbox,
            sample_rate,
            done: 0,
        })
    }

    /// The engine, to read what a port holds.
    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    /// Frames run so far.
    pub fn done(&self) -> usize {
        self.done
    }

    fn run(&mut self, k: usize, frames: usize) {
        match k.checked_sub(1) {
            None => self.engine.main(&mut self.sandbox, frames),
            Some(tick) => self.engine.tick(&mut self.sandbox, tick, frames),
        }
    }

    /// Before time starts, run every node on the main clock or on a clock of
    /// its own once for no frames, so its values exist: the first audio block
    /// reads them, and a rate that something drives is known before the
    /// first tick is timed.
    pub fn prime(&mut self) {
        for k in self.order.clone() {
            self.run(k, 0);
        }
    }

    /// Run `program` from now on in place of the one that was running. Nodes
    /// that are in both keep their state, what they last gave and the beat
    /// of their clocks. When the new program cannot be made ready, the old
    /// one keeps running and the reason comes back.
    pub fn swap(&mut self, program: Program, library: &Library) -> Result<(), String> {
        if let Err(reason) = self.sandbox.prepare(&program, library) {
            // Getting ready may have stopped half way: put the old plan back.
            let _ = self.sandbox.prepare(self.engine.program(), library);
            return Err(reason);
        }
        let old = self.engine.program();
        let beats: HashMap<&str, f64> = old
            .ticks
            .iter()
            .zip(&self.ticking[1..])
            .map(|(tick, ticking)| (old.nodes[tick.node as usize].as_str(), ticking.next))
            .collect();
        // A clock that nothing ran on did not tick: it starts now, and does
        // not make up for the time it was idle.
        let main = match self.order.contains(&0) {
            true => self.ticking[0].next,
            false => self.done as f64,
        };
        let mut ticking = vec![Ticking { next: main }];
        let mut fresh = Vec::new();
        for (k, tick) in program.ticks.iter().enumerate() {
            let beat = beats.get(program.nodes[tick.node as usize].as_str());
            if beat.is_none() {
                fresh.push(k + 1);
            }
            ticking.push(Ticking {
                next: beat.copied().unwrap_or(self.done as f64),
            });
        }
        let (rates, order) = clocks(&program);
        let mut engine = Engine::new(program, self.sample_rate as f32, BLOCK);
        engine.carry(&self.engine);
        self.engine = engine;
        (self.rates, self.order, self.ticking) = (rates, order, ticking);
        // A clock that is new has not run yet: like at the start, it runs
        // once for no frames so that its rate is known.
        for k in fresh {
            self.run(k, 0);
        }
        Ok(())
    }

    /// Run one audio block of `frames` frames, at most [`BLOCK`], and then
    /// every tick of another clock that fell inside it, the earliest first,
    /// so a clock that reads another sees what it had at that moment.
    /// `after_tick` is called after each of those with the sandbox and the
    /// tick's time in seconds.
    pub fn advance(&mut self, frames: usize, after_tick: &mut dyn FnMut(&mut Sandbox, f64)) {
        self.engine.block(&mut self.sandbox, frames);
        self.done += frames;
        loop {
            let due = self
                .order
                .iter()
                .copied()
                // Adding periods leaves a tick a hair early or late, so one
                // that lands on the block's end waits for the next block.
                .filter(|&k| self.ticking[k].next < self.done as f64 - 1e-6)
                .min_by(|&a, &b| self.ticking[a].next.total_cmp(&self.ticking[b].next));
            let Some(k) = due else { break };
            let at = self.ticking[k].next;
            let rate = match k {
                0 => MAIN_RATE,
                _ => self.rates[k]
                    .and_then(|input| {
                        Some(self.engine.value(input.slot)?.clamp(input.min, input.max))
                    })
                    .filter(|rate| *rate > 0.0)
                    .unwrap_or(50.0),
            };
            // A tick covers the time until the next one, as a block does.
            // Both ends are counted in whole frames from the start, so the
            // rounding never adds up.
            let next = at + self.sample_rate as f64 / rate as f64;
            let covers = next.round() - at.round();
            self.run(k, covers as usize);
            after_tick(&mut self.sandbox, at / self.sample_rate as f64);
            self.ticking[k].next = next;
        }
    }
}
