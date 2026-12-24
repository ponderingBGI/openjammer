//! The clock that drum machines and synthesizers with a MIDI input play to:
//! 24 pulses in every beat, where a player of theirs may begin, and stop.
//!
//! The pulses go on while the transport stands still, so that a machine knows
//! the tempo before it starts. What they are sent as, and when, is not known
//! here.

use crate::tempo::Map;

/// Pulses in a beat, a quarter note, of MIDI's clock.
pub const PER_BEAT: i64 = 24;
/// Pulses in the sixteenth note that MIDI counts a song in.
const PER_PLACE: i64 = 6;
/// In beats: what counts as the same place.
const HAIR: f64 = 1e-3;

/// One thing said to whoever plays to the clock.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Pulse {
    /// A pulse. With a place, in sixteenth notes from the start of the song,
    /// a machine that stands still starts there, on this pulse.
    Tick(Option<u32>),
    /// Everyone stops.
    Stop,
}

/// The pulses of a transport, block by block.
#[derive(Debug, Default)]
pub struct Pulses {
    /// What the block that ran last gave, by frame.
    pub said: Vec<(usize, Pulse)>,
    /// While it plays: the number of the next pulse, 0 on beat 0.
    next: Option<i64>,
    /// Whether to say at the next sixteenth note, not only at the next bar,
    /// that a machine may start.
    go: bool,
    /// The frames until the next pulse, from the end of the last stretch it
    /// played, and which frame of this block that was.
    left: f64,
    end: usize,
}

impl Pulses {
    /// The playhead ran, as [`crate::Sink::ran`] is told; `round` while it
    /// goes round a loop, from and to these beats.
    pub(crate) fn ran(
        &mut self,
        at: usize,
        map: &Map,
        from: i64,
        frames: usize,
        moved: bool,
        round: Option<(f64, f64)>,
    ) {
        let here = map.beat_at(from as f64);
        let first = ((here - HAIR) * PER_BEAT as f64).ceil() as i64;
        let next = match self.next {
            // A change of the map may read the beat a hair differently.
            Some(next) if !moved && (next - first).abs() <= 1 => next,
            Some(next) => {
                // Round a loop of whole bars a machine plays on: its pattern
                // is where it should be.
                let bar = (map.meter_at(here).bar_len() * PER_BEAT as f64).round() as i64;
                let on = moved
                    && round.is_some_and(|(start, _)| map.frame_at(start) == from)
                    && (next - first).rem_euclid(bar.max(1)) == 0;
                if !on {
                    self.said.push((at, Pulse::Stop));
                    self.go = true;
                }
                first
            }
            None => {
                self.go = true;
                first
            }
        };
        let mut next = next;
        loop {
            let beat = next as f64 / PER_BEAT as f64;
            let frame = map.frame_at(beat).max(from);
            if frame >= from + frames as i64 {
                break;
            }
            let place = next % PER_PLACE == 0 && next >= 0;
            let bar = || {
                let meter = map.meter_at(beat);
                let into = (beat - meter.beat).rem_euclid(meter.bar_len());
                into < HAIR || meter.bar_len() - into < HAIR
            };
            let starts = place && (self.go || bar());
            self.go &= !starts;
            let tick = Pulse::Tick(starts.then_some((next / PER_PLACE) as u32));
            self.said.push((at + (frame - from) as usize, tick));
            next += 1;
        }
        self.next = Some(next);
        let end = map.frame_at(next as f64 / PER_BEAT as f64);
        self.left = (end - from - frames as i64).max(0) as f64;
        self.end = at + frames;
    }

    /// A block begins.
    pub(crate) fn begin(&mut self) {
        self.said.clear();
        self.end = 0;
    }

    /// The block of `frames` frames is over, and whether it plays on; the
    /// tempo is `bpm`.
    pub(crate) fn ended(&mut self, frames: usize, playing: bool, bpm: f64, rate: f64) {
        if playing {
            return;
        }
        if self.next.take().is_some() {
            // It stopped in this block, or at its start.
            self.said.push((self.end, Pulse::Stop));
            self.left += self.end as f64;
        }
        let long = rate * 60.0 / (bpm.max(1.0) * PER_BEAT as f64);
        // After a change of the tempo no pulse is further than it says.
        self.left = self.left.min(self.end as f64 + long);
        while self.left < frames as f64 {
            self.said.push((self.left as usize, Pulse::Tick(None)));
            self.left += long;
        }
        self.left -= frames as f64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Command, Settings, Sink, Transport};

    const RATE: f64 = 48_000.0;
    const BLOCK: usize = 64;

    struct Told(Pulses, Option<(f64, f64)>);

    impl Sink for Told {
        fn trigger(&mut self, _: usize, _: usize, _: f32) {}
        fn phase(&mut self, _: usize, _: f32) {}
        fn ran(&mut self, at: usize, map: &Map, from: i64, n: usize, moved: bool, _: f64) {
            self.0.ran(at, map, from, n, moved, self.1);
        }
    }

    struct Run {
        t: Transport,
        s: Settings,
        told: Told,
        frame: usize,
        /// Every pulse, on the frame of the patch it fell on.
        all: Vec<(usize, Pulse)>,
    }

    impl Run {
        fn new() -> Run {
            Run {
                t: Transport::new(RATE),
                s: Settings {
                    bpm: 120.0,
                    per_bar: 4,
                    unit: 4,
                    ..Settings::default()
                },
                told: Told(Pulses::default(), None),
                frame: 0,
                all: Vec::new(),
            }
        }

        fn run(&mut self, seconds: f64) {
            for _ in 0..(seconds * RATE / BLOCK as f64) as usize {
                self.told.0.begin();
                self.told.1 = self.s.looped;
                (self.t).block(self.s.clone(), &[], BLOCK, &mut self.told);
                let plays = self.t.motion() == crate::Motion::Playing;
                self.told.0.ended(BLOCK, plays, self.t.bpm(), RATE);
                let said = self.told.0.said.iter();
                self.all.extend(said.map(|(at, p)| (self.frame + at, *p)));
                self.frame += BLOCK;
            }
        }

        /// The places and stops said, without the pulses between.
        fn said(&self) -> Vec<Pulse> {
            let plain = |p: &Pulse| *p == Pulse::Tick(None);
            (self.all.iter().map(|(_, p)| *p))
                .filter(|p| !plain(p))
                .collect()
        }
    }

    #[test]
    fn pulses_go_on_while_it_stands_still_and_begin_with_the_song() {
        let mut run = Run::new();
        run.run(1.0);
        assert_eq!(run.all.len(), 48);
        assert!(run.said().is_empty());
        run.t.ask(Command::Play).unwrap();
        run.run(2.1);
        // The first is on beat 0, and each is 1000 frames on.
        let at = run.all.iter().position(|(_, p)| *p == Pulse::Tick(Some(0)));
        let at = at.unwrap();
        for (k, (frame, _)) in run.all[at..].iter().enumerate() {
            assert_eq!(*frame, run.all[at].0 + 1000 * k);
        }
        assert_eq!(run.said(), [Pulse::Tick(Some(0)), Pulse::Tick(Some(16))]);
        run.t.ask(Command::Stop).unwrap();
        let before = run.all.len();
        run.run(1.0);
        assert_eq!(run.all[before].1, Pulse::Stop);
        let ticks = run.all.len() - before - 1;
        assert!((47..=49).contains(&ticks), "{ticks}");
        // None is closer to the one before than the tempo says.
        for pair in run.all[at..].windows(2) {
            let long = pair[1].0 - pair[0].0;
            assert!(pair[1].1 == Pulse::Stop || pair[0].1 == Pulse::Stop || long == 1000);
        }
    }

    #[test]
    fn a_start_between_two_sixteenths_is_said_at_the_next() {
        let mut run = Run::new();
        run.t.ask(Command::Seek(5.1)).unwrap();
        run.t.ask(Command::Play).unwrap();
        run.run(0.5);
        assert_eq!(run.said(), [Pulse::Tick(Some(21))]);
        let (at, _) = run
            .all
            .iter()
            .find(|(_, p)| *p != Pulse::Tick(None))
            .unwrap();
        // From beat 5.1 to 5.25 at 120 beats a minute.
        assert!((*at as f64 - 0.15 * 24_000.0).abs() <= 1.0, "{at}");
    }

    #[test]
    fn a_loop_of_whole_bars_plays_on_and_any_other_jump_starts_again() {
        let mut run = Run::new();
        run.s.looped = Some((4.0, 8.0));
        run.t.ask(Command::Seek(4.0)).unwrap();
        run.t.ask(Command::Play).unwrap();
        run.run(4.1);
        assert_eq!(run.said(), [Pulse::Tick(Some(16)); 3]);
        for pair in run.all.windows(2) {
            assert_eq!(pair[1].0 - pair[0].0, 1000);
        }
        run.all.clear();
        run.t.ask(Command::Seek(6.0)).unwrap();
        run.run(0.1);
        assert_eq!(run.said(), [Pulse::Stop, Pulse::Tick(Some(24))]);
        // Three beats of a bar of four: the machine begins with the round.
        run.s.looped = Some((0.0, 3.0));
        run.t.ask(Command::Seek(0.0)).unwrap();
        run.run(0.1);
        run.all.clear();
        run.run(1.5);
        assert_eq!(run.said(), [Pulse::Stop, Pulse::Tick(Some(0))]);
    }

    #[test]
    fn a_glide_and_a_map_keep_every_pulse_on_its_beat() {
        let mut run = Run::new();
        run.t.ask(Command::Play).unwrap();
        run.run(1.0);
        (run.s.bpm, run.s.ramp) = (180.0, 4.0);
        run.run(4.0);
        let ticks = run.all.len() as f64;
        assert!((ticks - run.t.position() * 24.0).abs() <= 1.0, "{ticks}");
        for pair in run.all.windows(2) {
            let long = pair[1].0 - pair[0].0;
            assert!((666..=1000).contains(&long), "{long}");
        }
    }
}
