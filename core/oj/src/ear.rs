//! What the sound input hears, for one who listens to it with no node for it:
//! the assistant, while somebody talks with it.

use crate::input::Block;
use oj_core::level::FADE_SECONDS;
use oj_core::Piece;

/// How much of it is kept, in seconds: more than passes between two asks.
const KEPT: f64 = 2.0;
/// How fast an input is no longer the loudest, each block: the pause between
/// two words is not enough for another one to take its place.
const FORGETS: f32 = 0.98;
/// So long after it was last said somebody is still spoken to, in seconds: a
/// page that is gone leaves no microphone off.
const ASIDE: f64 = 1.5;
/// How long it learns what sounds already when somebody begins to talk, in
/// seconds: a guitar that rings on is not them.
const SETTLES: f64 = 0.2;
/// As loud as this, on average, is somebody (a power, not a level).
const SOMEBODY: f32 = 1e-4 / (1.0 - FORGETS);
/// So many times as powerful as a channel was before is somebody who begins.
const RISES: f32 = 4.0;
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
    /// For so many frames more what is said is for whoever asks, and not for
    /// the patch.
    aside: u64,
    /// The channel it is said in: the first that rises once somebody is spoken
    /// to. It stays, so that what plays in their pauses is not taken for them.
    spoken: Option<usize>,
    /// How loud each channel was before that, and for so many frames more it
    /// is only learned.
    was: [f32; WIDE],
    settles: u64,
    /// How much of each channel is taken away.
    held: [f32; WIDE],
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
        if self.aside > 0 && self.spoken.is_none() {
            self.spoken = self.who(channels, frames);
        }
        for frame in 0..frames {
            let sample = best.and_then(|best| heard.samples.get(frame * heard.channels + best));
            let sample = sample.copied().filter(|s| s.is_finite()).unwrap_or(0.0);
            self.ring[((self.to + frame as u64) % held) as usize] = sample;
        }
        self.to += frames as u64;
        self.from = self.from.max(self.to.saturating_sub(held));
    }

    /// The channel somebody begins to talk in, once one does.
    fn who(&mut self, channels: usize, frames: usize) -> Option<usize> {
        if channels == 1 {
            return Some(0);
        }
        let settling = self.settles > 0;
        self.settles = self.settles.saturating_sub(frames as u64);
        for (was, loud) in self.was.iter_mut().zip(self.loud) {
            *was = if settling {
                was.max(loud)
            } else {
                was.min(loud)
            };
        }
        if settling {
            return None;
        }
        (0..channels)
            .filter(|at| self.loud[*at] > (SOMEBODY * frames as f32).max(RISES * self.was[*at]))
            .max_by(|a, b| self.loud[*a].total_cmp(&self.loud[*b]))
    }

    /// What is said now is for whoever asks for it (`on`), as long as they go
    /// on saying so, or for the patch again.
    pub fn aside(&mut self, on: bool, rate: u32) {
        if on && self.aside == 0 {
            self.spoken = None;
            self.was = [0.0; WIDE];
            self.settles = (SETTLES * f64::from(rate)) as u64;
        }
        self.aside = if on {
            (ASIDE * f64::from(rate)) as u64
        } else {
            0
        };
    }

    /// Take what is said aside out of what the patch hears, after it was
    /// heard here. A microphone fades out and back in, and what else is
    /// plugged in goes on.
    pub fn keep_back(&mut self, heard: &mut Block, frames: usize, rate: u32) {
        let on = self.aside > 0;
        self.aside = self.aside.saturating_sub(frames as u64);
        let pace = 1.0 / (FADE_SECONDS * rate as f32).max(1.0);
        for channel in 0..heard.channels.min(WIDE) {
            let to = if on && self.spoken == Some(channel) {
                1.0
            } else {
                0.0
            };
            let held = &mut self.held[channel];
            if to == 0.0 && *held == 0.0 {
                continue;
            }
            for frame in heard.samples.chunks_exact_mut(heard.channels) {
                *held += (to - *held).clamp(-pace, pace);
                frame[channel] *= 1.0 - *held;
            }
        }
    }

    /// What was heard from the frame `since` on, or from the first that is
    /// kept. The first time there is nothing yet.
    pub fn listen(&mut self, since: u64, rate: u32) -> Piece {
        let held = (KEPT * f64::from(rate)) as usize;
        if self.ring.len() != held {
            *self = Ear {
                ring: vec![0.0; held],
                aside: self.aside,
                settles: self.settles,
                held: self.held,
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
    fn what_is_said_aside_is_heard_here_and_not_in_the_patch() {
        let mut ear = Ear::default();
        // So many blocks of a voice, and a guitar beside it.
        let turn = |ear: &mut Ear, both: [f32; 2], blocks: usize| {
            let mut left = [0.0; 2];
            for _ in 0..blocks {
                ear.listen(u64::MAX, 6400);
                let mut heard = block(both.repeat(64), 2);
                ear.take(&heard, 64);
                ear.keep_back(&mut heard, 64, 6400);
                left = [heard.samples[126], heard.samples[127]];
            }
            left
        };
        // The guitar rings already as they begin to talk: it is not them.
        assert_eq!(turn(&mut ear, [0.0, 0.1], 200), [0.0, 0.1]);
        ear.aside(true, 6400);
        assert_eq!(turn(&mut ear, [0.0, 0.1], 40), [0.0, 0.1]);
        assert_eq!(turn(&mut ear, [0.8, 0.1], 4), [0.0, 0.1]);
        let since = ear.to - 64;
        assert_eq!(ear.listen(since, 6400).samples, vec![0.8; 64]);
        // Louder while they pause, it goes on, and they are still held back.
        ear.aside(true, 6400);
        assert_eq!(turn(&mut ear, [0.0, 0.9], 100), [0.0, 0.9]);
        ear.aside(true, 6400);
        assert_eq!(turn(&mut ear, [0.8, 0.1], 1), [0.0, 0.1]);
        ear.aside(false, 6400);
        assert_eq!(turn(&mut ear, [0.8, 0.1], 3), [0.8, 0.1]);
        // Whoever talked is gone without a word: it is on again by itself.
        turn(&mut ear, [0.0, 0.1], 200);
        ear.aside(true, 6400);
        turn(&mut ear, [0.0, 0.1], 40);
        assert_eq!(turn(&mut ear, [0.8, 0.1], 4), [0.0, 0.1]);
        assert_eq!(turn(&mut ear, [0.8, 0.1], 200), [0.8, 0.1]);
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
