//! When the clocks of a program tick.
//!
//! Time is counted in audio frames. A node with its own clock ticks at the
//! rate on its first input, after the audio block that contains the tick, so
//! it reads what the audio clock produced up to then. A tick is given the
//! frames until the next one. The main clock ticks at a fixed rate in the
//! same way. Clocks tick in time order.

use crate::compile::{Input, Program, Slot, Step, MAIN, NO_BLOB};
use crate::exec::Engine;
use crate::order::gathered;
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
    /// Frames run so far. A page counts in 32 bits, which would be full
    /// after a day of sound.
    done: u64,
    /// The frame the rate last changed at, and the seconds from the start
    /// to it: a time is counted at the rate that ran at it.
    since: (f64, f64),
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
        reader != writer && ins.any(|input| input.slots().any(|slot| writes(writer, slot)))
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

/// The whole number nearest to a time that is never negative, halves away
/// from zero like `f64::round`, which is not there without `std`.
fn round(frames: f64) -> f64 {
    let whole = frames as u64 as f64;
    match frames - whole >= 0.5 {
        true => whole + 1.0,
        false => whole,
    }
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
            since: (0.0, 0.0),
        }
    }

    /// The time of frame `at`, in seconds from the start: the frames since
    /// the rate last changed are counted at the rate now.
    fn seconds(&self, at: f64) -> f64 {
        let (frame, seconds) = self.since;
        seconds + (at - frame) / self.sample_rate
    }

    /// Frames run so far.
    pub fn done(&self) -> u64 {
        self.done
    }

    /// Go on at another sample rate, between blocks. Frames are still
    /// counted from the start; each clock's next tick stays as far away in
    /// seconds as it was, counted in frames of the new rate.
    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let (old, new) = (self.sample_rate, sample_rate as f64);
        if old == new || new <= 0.0 {
            return;
        }
        let done = self.done as f64;
        for next in &mut self.next {
            *next = done + (*next - done).max(0.0) * new / old;
        }
        self.since = (done, self.seconds(done));
        self.sample_rate = new;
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
        self.done += frames as u64;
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
                .filter(|input| matches!(input.slot, Slot::Value(_)))
                .map(|input| input.number(|slot| engine.value(slot).unwrap_or(0.0)))
                .filter(|rate| *rate > 0.0)
                .unwrap_or(50.0),
        };
        // No clock ticks more than once a frame, so every tick moves time
        // on and a block has a bounded number of them, whatever a rate says.
        let rate = (rate as f64).min(self.sample_rate);
        // A tick covers the time until the next one, as a block does. Both
        // ends are counted in whole frames from the start, so the rounding
        // never adds up.
        let next = at + self.sample_rate / rate;
        self.next[k] = next;
        Some(Due {
            clock: k as u32 + MAIN,
            frames: (round(next) - round(at)) as usize,
            seconds: self.seconds(at),
        })
    }

    /// Go on with `new` in place of `old`. A clock whose node is in both
    /// keeps its beat. Returns the clocks that are new, the main clock among
    /// them when nothing ran on it before: like at the start, each is run
    /// once for no frames, in this order, so that its values exist and its
    /// rate is known.
    pub fn swap(&mut self, old: &Program, new: &Program) -> Vec<u32> {
        let beats: BTreeMap<&str, f64> = gathered(
            (old.ticks.iter().zip(&self.next[1..]))
                .map(|(tick, next)| (old.nodes[tick.node as usize].as_str(), *next)),
        );
        // A clock that nothing ran on did not tick: it starts now, and does
        // not make up for the time it was idle.
        let main = match self.order.contains(&0) {
            true => self.next[0],
            false => self.done as f64,
        };
        let had_main = self.order.contains(&0);
        let mut next = alloc::vec![main];
        // The main clock is new when nothing ran on it before.
        let mut fresh = alloc::vec![!had_main];
        for tick in &new.ticks {
            let beat = beats.get(new.nodes[tick.node as usize].as_str());
            fresh.push(beat.is_none());
            next.push(beat.copied().unwrap_or(self.done as f64));
        }
        (self.rates, self.order) = clocks(new);
        self.next = next;
        // In the order they tick in, so a new clock that reads another new
        // one finds its values there.
        let order = self.order.iter();
        order
            .filter(|&&k| fresh[k])
            .map(|&k| k as u32 + MAIN)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{compile, parse_kind, Kinds, Patch, Runner};

    struct Nothing;
    impl Runner for Nothing {
        fn run(&mut self, _: &Step, _: &mut crate::Io<'_>) {}
    }

    fn program(patch: &str) -> Program {
        let mut kinds = Kinds::new();
        for text in [
            "kind t.tone\nout audio stream",
            "kind t.clock\nclock own\nin rate value default=50 min=1\nin a value",
            "kind t.value\nin a value\nout value value",
            "kind t.job\nclock job\nin a value\nout value value",
        ] {
            let kind = parse_kind(text).unwrap();
            kinds.insert(kind.id.clone(), kind);
        }
        compile(&Patch::parse(patch).unwrap(), &kinds).unwrap()
    }

    #[test]
    fn a_new_sample_rate_keeps_each_next_tick_as_far_away_in_seconds() {
        let program = program("node c t.clock rate=10");
        let mut beat = Beat::new(&program, 48_000, 100.0);
        let mut engine = Engine::new(program, 48_000.0, 64);
        beat.pass(64);
        while beat.tick(&engine).is_some() {}
        // The clock ticks ten times a second: every 4800 frames.
        assert_eq!(beat.next[1], 4_800.0);
        beat.set_sample_rate(96_000);
        engine.set_sample_rate(96_000.0);
        assert_eq!(engine.sample_rate(), 96_000.0);
        assert_eq!(beat.done(), 64);
        assert_eq!(beat.next[1], 64.0 + (4_800.0 - 64.0) * 2.0);
        beat.pass(9_472);
        assert!(beat.tick(&engine).is_none(), "not before its frame");
        beat.pass(1);
        let due = beat.tick(&engine).unwrap();
        assert_eq!(due.frames, 9_600, "and every 9600 frames from then on");
        // A tenth of a second from the start, as it was due at 48 kHz.
        assert!((due.seconds - 0.1).abs() < 1e-9, "{}", due.seconds);
    }

    #[test]
    fn a_time_is_rounded_like_the_host_rounds_it() {
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(round(0.5), 1.0);
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(959.4), 959.0);
    }

    #[test]
    fn a_rate_beyond_the_sample_rate_ticks_once_a_frame_at_most() {
        let program =
            program("node t t.tone\nnode c t.clock rate=300000000000000000000000000000000000000");
        let mut beat = Beat::new(&program, 48_000, 60.0);
        let mut engine = Engine::new(program, 48_000.0, 64);
        let mut ticks = 0;
        for _ in 0..10 {
            engine.block(&mut Nothing, 64);
            beat.pass(64);
            while beat.tick(&engine).is_some() {
                ticks += 1;
                assert!(ticks <= 640, "the clock never moves on");
            }
        }
        assert!(ticks >= 600, "{ticks}");
    }

    #[test]
    fn what_moves_a_rate_moves_the_beat_and_its_clock_goes_first() {
        let mut kinds = Kinds::new();
        for text in [
            "kind t.tone\nout audio stream",
            "kind t.clock\nclock own\nin rate value default=50 min=0 max=100\nout move value as=offset",
        ] {
            let kind = parse_kind(text).unwrap();
            kinds.insert(kind.id.clone(), kind);
        }
        /// Every output is a half.
        struct Half;
        impl Runner for Half {
            fn run(&mut self, step: &Step, io: &mut crate::Io<'_>) {
                for slot in &step.outs {
                    io.set_value(*slot, 0.5);
                }
            }
        }
        let text = "node t t.tone\nnode late t.clock rate=10\nnode first t.clock\nwire first.move -> late.rate";
        let program = compile(&Patch::parse(text).unwrap(), &kinds).unwrap();
        let mut beat = Beat::new(&program, 48_000, 60.0);
        let named = |clock: u32| {
            let tick = &program.ticks[(clock - MAIN) as usize - 1];
            program.nodes[tick.node as usize].as_str()
        };
        let order: Vec<&str> = beat.clocks().into_iter().map(named).collect();
        assert_eq!(order, ["first", "late"]);
        let mut engine = Engine::new(program.clone(), 48_000.0, 64);
        for clock in beat.clocks() {
            engine.tick(&mut Half, clock as usize - 2, 0);
        }
        engine.block(&mut Half, 64);
        beat.pass(64);
        let due = core::iter::from_fn(|| beat.tick(&engine)).find(|due| named(due.clock) == "late");
        // 10 a second, and half of the way from 0 to 100.
        assert_eq!(due.unwrap().frames, 48_000 / 60);
    }

    #[test]
    fn clocks_that_an_edit_starts_are_new_in_the_order_they_tick() {
        let old = program("node t t.tone");
        let mut beat = Beat::new(&old, 48_000, 60.0);
        assert!(beat.clocks().is_empty());
        // Both clocks read a job, which is on the main clock, so the main clock is
        // new too and goes first.
        let new = program(
            "node t t.tone\nnode a t.clock\nnode v t.job\nnode b t.clock\n\
             wire v.value -> a.a\nwire v.value -> b.a",
        );
        let fresh = beat.swap(&old, &new);
        assert_eq!(fresh, beat.clocks());
        assert_eq!(fresh.first(), Some(&MAIN), "{fresh:?}");
        assert_eq!(fresh.len(), 3);
        // Nothing is new the second time.
        assert!(beat.swap(&new, &new).is_empty());
    }
}
