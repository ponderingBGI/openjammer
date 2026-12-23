//! A gap in a sound is a dip and not a click: for a card whose ring runs dry
//! (`sound.rs`), and for a plugin that is late with a block (`plugins.rs`).

use crate::sound::FADE_SECONDS;

/// What is heard where sound is missing: the last sound played, backwards from
/// where it stopped and falling to silence over [`FADE_SECONDS`], and then
/// blended into what comes next. Taking no lock and making no memory once made.
pub struct Cover {
    pub channels: usize,
    /// The frames played last, `at` being the place of the next.
    played: Vec<f32>,
    at: usize,
    /// As `played` was when the sound stopped, the newest frame last, and how
    /// many frames of it were heard since.
    last: Vec<f32>,
    heard: usize,
    /// Frames still to blend once there is sound again: 0 while there is no
    /// gap, [`Cover::blend`] while there is one.
    left: usize,
    blend: usize,
}

impl Cover {
    pub fn new(channels: usize, rate: f32) -> Cover {
        let frames = ((FADE_SECONDS * rate as f64) as usize).max(1);
        Cover {
            channels,
            played: vec![0.0; frames * channels],
            at: 0,
            last: vec![0.0; frames * channels],
            heard: 0,
            left: 0,
            blend: (frames / 5).max(1),
        }
    }

    fn keep(&mut self, frame: usize, sample: f32) {
        self.played[self.at + frame] = sample;
        if frame + 1 == self.channels {
            self.at = (self.at + self.channels) % self.played.len();
        }
    }

    /// The sound is missing from here on.
    pub fn begin(&mut self) {
        if self.left == self.blend {
            return;
        }
        let (newer, older) = self.played.split_at(self.at);
        let (to_older, to_newer) = self.last.split_at_mut(older.len());
        to_older.copy_from_slice(older);
        to_newer.copy_from_slice(newer);
        (self.heard, self.left) = (0, self.blend);
    }

    /// Whether all there is to cover with was heard: from here on it is
    /// silence.
    pub fn is_over(&self) -> bool {
        self.heard * self.channels >= self.last.len()
    }

    /// One sample, channel by channel, frame by frame: what is `ready`, or
    /// what covers for it.
    pub fn sample(&mut self, channel: usize, ready: Option<f32>) -> f32 {
        let sample = match self.left {
            0 => ready.unwrap_or(0.0),
            left => {
                let level = 1.0 - (self.heard * self.channels) as f32 / self.last.len() as f32;
                let back = (self.heard + 1) * self.channels;
                let from = self.last.len().checked_sub(back);
                let covers = from.map_or(0.0, |from| self.last[from + channel] * level);
                let t = 1.0 - left as f32 / self.blend as f32;
                ready.map_or(covers, |ready| covers + (ready - covers) * t)
            }
        };
        if self.left > 0 && channel + 1 == self.channels {
            self.heard += 1;
            if ready.is_some() {
                self.left -= 1;
            }
        }
        self.keep(channel, sample);
        sample
    }
}
