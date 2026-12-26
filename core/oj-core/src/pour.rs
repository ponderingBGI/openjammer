//! Sound a host gives to a stream input nothing is wired into, while the
//! patch plays: a voice that comes over the network, in pieces. The mirror of
//! a [`crate::Piece`], which is what a host takes from an output.

use alloc::collections::VecDeque;

/// How long the first piece waits before it is heard, in seconds: the next
/// ones come a little sooner or later than they last, and nobody hears that.
const AHEAD: f32 = 0.08;
/// The most that waits, in seconds. One who has more gives it as it is played.
pub const MOST: f32 = 20.0;
/// How long a sound that stops in the middle takes to fall, in seconds, so
/// that it does not click.
const FALLS: f32 = 0.001;
/// Louder than this is no voice, and hurts whoever wears headphones.
const LOUDEST: f32 = 1.0;

/// Sound that comes in pieces, and is heard one after the other.
#[derive(Clone, Default)]
pub struct Voice {
    waiting: VecDeque<f32>,
    /// The frames that pass before what waits is heard.
    hold: usize,
    last: f32,
}

impl Voice {
    /// Put `samples` behind what waits. `false` when there is no room.
    pub fn add(&mut self, samples: &[f32], rate: f32) -> bool {
        if self.waiting.len() + samples.len() > (MOST * rate) as usize {
            return false;
        }
        if self.waiting.is_empty() && !samples.is_empty() {
            self.hold = (AHEAD * rate) as usize;
        }
        let clean = |s: &f32| match s.is_finite() {
            true => s.clamp(-LOUDEST, LOUDEST),
            false => 0.0,
        };
        self.waiting.extend(samples.iter().map(clean));
        true
    }

    /// Let go of all that waits.
    pub fn hush(&mut self) {
        self.waiting.clear();
        self.hold = 0;
    }

    /// How many samples wait.
    pub fn waits(&self) -> usize {
        self.waiting.len()
    }

    /// Whether the next block of it is silence.
    pub fn silent(&self) -> bool {
        self.waiting.is_empty() && self.last == 0.0
    }

    /// The next of it.
    pub fn fill(&mut self, out: &mut [f32], rate: f32) {
        let left = (1.0 - 1.0 / (FALLS * rate)).max(0.0);
        for out in out {
            let next = match self.hold {
                0 => self.waiting.pop_front(),
                _ => {
                    self.hold -= 1;
                    None
                }
            };
            self.last = next.unwrap_or(match self.last.abs() < 1.0e-5 {
                true => 0.0,
                false => self.last * left,
            });
            *out = self.last;
        }
    }
}

/// What waits for one input.
pub(crate) struct Pour {
    pub(crate) step: usize,
    pub(crate) input: usize,
    /// The buffer the input reads, which only this writes.
    pub(crate) buffer: u32,
    pub(crate) voice: Voice,
}

impl Pour {
    pub(crate) fn new(step: usize, input: usize) -> Pour {
        Pour {
            step,
            input,
            buffer: crate::compile::SILENCE,
            voice: Voice::default(),
        }
    }

    /// The same for the input's place in another program.
    pub(crate) fn moved(&self, step: usize) -> Pour {
        Pour {
            step,
            input: self.input,
            buffer: crate::compile::SILENCE,
            voice: self.voice.clone(),
        }
    }
}
