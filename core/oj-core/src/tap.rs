//! What an output carries, for a display: the wave of a stream, the notes
//! of an event output. A cable on the canvas is drawn from this.
//!
//! Stream buffers are shared by nodes that never run at the same time, so a
//! stream cannot be read after its block. A tap takes a copy while the
//! block runs. Only outputs that somebody looks at have one.

use crate::compile::Slot;
use crate::exec::Event;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write;

/// Samples a stream's tap holds: 43 ms at 48 kHz, longer than the time
/// between two looks of a display.
const HELD: usize = 2048;
/// Samples the wave shows, half of what is held, so that there is room to
/// find the place where it starts.
const SHOWN: usize = HELD / 2;
/// How many points the wave is written with.
pub const POINTS: usize = 64;

#[derive(Clone)]
enum Heard {
    /// The last samples, as a ring that is written at `at`.
    Wave { ring: Vec<f32>, at: usize },
    /// How many triggers there were, or notes and the keys held now.
    Events { notes: bool, count: u32, held: u128 },
}

/// A copy of what one output of a step carries.
#[derive(Clone)]
pub struct Tap {
    pub(crate) step: usize,
    pub(crate) out: usize,
    /// The frame of the audio clock at which it was last asked for.
    pub(crate) asked: u64,
    heard: Heard,
}

impl Tap {
    pub(crate) fn new(step: usize, out: usize, slot: Slot, notes: bool) -> Option<Tap> {
        let heard = match slot {
            Slot::Stream(_) => Heard::Wave {
                ring: vec![0.0; HELD],
                at: 0,
            },
            Slot::Event(_) => Heard::Events {
                notes,
                count: 0,
                held: 0,
            },
            _ => return None,
        };
        Some(Tap {
            step,
            out,
            asked: 0,
            heard,
        })
    }

    /// Whether it can go on hearing this output.
    pub(crate) fn fits(&self, slot: Option<&Slot>) -> bool {
        matches!(
            (&self.heard, slot),
            (Heard::Wave { .. }, Some(Slot::Stream(_)))
                | (Heard::Events { .. }, Some(Slot::Event(_)))
        )
    }

    /// Take a block of a stream: the mean of its first two channels.
    pub(crate) fn wave(&mut self, left: &[f32], right: &[f32]) {
        let Heard::Wave { ring, at } = &mut self.heard else {
            return;
        };
        for (l, r) in left.iter().zip(right) {
            let sample = (l + r) * 0.5;
            // A sample that is not a number is silence where it is heard.
            ring[*at] = if sample.is_finite() { sample } else { 0.0 };
            *at = (*at + 1) % HELD;
        }
    }

    /// Take a block of events.
    pub(crate) fn events(&mut self, events: &[Event]) {
        let Heard::Events { notes, count, held } = &mut self.heard else {
            return;
        };
        if !*notes {
            *count = count.wrapping_add(events.len() as u32);
            return;
        }
        for event in events {
            // A note is a MIDI 2.0 channel voice message (type 4) with its
            // key in the first word.
            let first = event.data[0];
            let key = 1u128 << (first >> 8 & 0x7f);
            match (first >> 28, first >> 20 & 0xf) {
                (4, 0x8) => *held &= !key,
                (4, 0x9) => {
                    *held |= key;
                    *count = count.wrapping_add(1);
                }
                _ => {}
            }
        }
    }

    /// What it carries, as a `value` line says it. A stream: its peak, then
    /// [`POINTS`] points of its wave from -99 to 99 as parts of that peak,
    /// starting where the wave rises through zero so that a steady sound
    /// stands still; `0` alone is silence. Events: how many there were, then
    /// the keys held.
    pub fn say(&self) -> String {
        let mut said = String::new();
        match &self.heard {
            Heard::Events { count, held, .. } => {
                let _ = write!(said, "{count}");
                for key in (0..128).filter(|key| held >> key & 1 == 1) {
                    let _ = write!(said, " {key}");
                }
            }
            Heard::Wave { ring, at } => {
                let sample = |k: usize| ring[(at + k) % HELD];
                let peak = ring.iter().fold(0.0f32, |peak, s| peak.max(s.abs()));
                if peak < 0.0001 {
                    return String::from("0");
                }
                let rises = |k: &usize| sample(*k) <= 0.0 && sample(k + 1) > 0.0;
                let start = (0..HELD - SHOWN).rev().find(rises).unwrap_or(0);
                let _ = write!(said, "{peak:.4}");
                const EACH: usize = SHOWN / POINTS;
                for point in 0..POINTS {
                    let from = start + point * EACH;
                    let sum: f32 = (from..from + EACH).map(sample).sum();
                    let _ = write!(said, " {}", (sum / EACH as f32 / peak * 99.0) as i32);
                }
            }
        }
        said
    }
}
