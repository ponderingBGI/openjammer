//! What the sound input hears, for one who listens to it with no node for it:
//! the assistant, while somebody talks with it.

use crate::input::Block;
use oj_core::Piece;

/// How much of it is kept, in seconds: more than passes between two asks.
const KEPT: f64 = 2.0;
/// How fast an input is no longer the loudest, each block: the pause between
/// two words is not enough for another one to take its place.
const FORGETS: f32 = 0.98;
/// The most channels that are compared.
const WIDE: usize = 32;

/// Keeps the last of what was heard, for as long as somebody asks for it.
#[derive(Default)]
pub struct Ear {
    /// The frame `n` lies at `n` modulo its length. Empty while nobody asks.
    ring: Vec<f32>,
    /// It holds the frames from `from` on, up to but not with `to`.
    from: u64,
    to: u64,
    /// The frame at which it was last asked for.
    asked: u64,
    /// How loud each channel has been lately: an interface may have the
    /// microphone in any of them.
    loud: [f32; WIDE],
}

impl Ear {
    /// Take in the next block of `frames`.
    pub fn take(&mut self, heard: &Block, frames: usize) {
        if self.ring.is_empty() {
            return;
        }
        let held = self.ring.len() as u64;
        if self.to - self.asked > held {
            // Nobody listens any more. The memory is let go when somebody
            // does again: not here, where the sound is made.
            self.from = self.to;
            return;
        }
        let channels = heard.channels.min(WIDE);
        for (channel, loud) in self.loud[..channels].iter_mut().enumerate() {
            let frames = heard.samples.chunks_exact(heard.channels);
            *loud = *loud * FORGETS + frames.map(|f| f[channel] * f[channel]).sum::<f32>();
        }
        let best = (0..channels).max_by(|a, b| self.loud[*a].total_cmp(&self.loud[*b]));
        for frame in 0..frames {
            let sample = best.and_then(|best| heard.samples.get(frame * heard.channels + best));
            let sample = sample.copied().filter(|s| s.is_finite()).unwrap_or(0.0);
            self.ring[((self.to + frame as u64) % held) as usize] = sample;
        }
        self.to += frames as u64;
        self.from = self.from.max(self.to.saturating_sub(held));
    }

    /// What was heard from the frame `since` on, or from the first that is
    /// kept. The first time there is nothing yet.
    pub fn listen(&mut self, since: u64, rate: u32) -> Piece {
        let held = (KEPT * f64::from(rate)) as usize;
        if self.ring.len() != held {
            *self = Ear {
                ring: vec![0.0; held],
                ..Ear::default()
            };
        }
        self.asked = self.to;
        let from = since.clamp(self.from, self.to);
        Piece {
            frame: from,
            channels: 1,
            samples: (from..self.to)
                .map(|frame| self.ring[(frame % held as u64) as usize])
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(samples: Vec<f32>, channels: usize) -> Block {
        Block { samples, channels }
    }

    #[test]
    fn it_hears_the_loudest_input_from_when_it_is_asked() {
        let mut ear = Ear::default();
        ear.take(&block(vec![0.5; 128], 2), 64);
        assert!(ear.listen(u64::MAX, 100).samples.is_empty());
        let quiet_and_loud = [0.01, 0.4].repeat(64);
        ear.take(&block(quiet_and_loud, 2), 64);
        let piece = ear.listen(0, 100);
        assert_eq!((piece.frame, piece.channels), (0, 1));
        assert_eq!(piece.samples, vec![0.4; 64]);
        // From there on, without a gap.
        ear.take(&block(vec![0.2; 64], 1), 64);
        assert_eq!(ear.listen(64, 100).samples, vec![0.2; 64]);
    }

    #[test]
    fn an_input_that_is_away_is_silence() {
        let mut ear = Ear::default();
        ear.listen(u64::MAX, 100);
        ear.take(&block(Vec::new(), 0), 64);
        assert_eq!(ear.listen(0, 100).samples, vec![0.0; 64]);
    }

    #[test]
    fn it_keeps_the_last_of_it_and_only_while_somebody_asks() {
        let mut ear = Ear::default();
        ear.listen(u64::MAX, 100);
        for n in 0..4 {
            ear.take(&block(vec![n as f32; 64], 1), 64);
        }
        let piece = ear.listen(0, 100);
        assert_eq!((piece.frame, piece.samples.len()), (56, 200));
        for _ in 0..10 {
            ear.take(&block(vec![1.0; 64], 1), 64);
        }
        assert!(ear.listen(0, 100).samples.is_empty());
    }
}
