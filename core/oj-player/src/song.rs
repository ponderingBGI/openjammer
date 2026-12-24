//! A song as it is played: its sound in parts, and what was found in it.

use crate::stretch::Wave;
use std::sync::Arc;

/// Frames in a part of a song: every part but the last holds this many.
pub const PART: usize = 1 << 16;

/// The name of a song: the hash of its file, or a name the host made up.
pub type Key = [u8; 32];

/// What a song's file says of it before it is read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Head {
    /// Frames a second.
    pub rate: u32,
    /// Samples a frame, 1 or 2.
    pub channels: usize,
    /// How many frames it has, as far as is known: 0 when it is not.
    pub frames: u64,
}

/// Where the beats of a song are.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Grid {
    /// Beats a minute, 0 when no beat was found.
    pub bpm: f64,
    /// The first beat of its first whole bar, in seconds.
    pub first: f64,
}

/// A song being played: its parts as they come, shared by every player that
/// plays it.
#[derive(Debug)]
pub struct Song {
    head: Head,
    parts: Vec<Arc<Vec<f32>>>,
    /// Frames in each part but the last.
    part: usize,
    frames: usize,
    /// Every part is here, and it was looked at.
    whole: bool,
    pub(crate) grid: Grid,
    /// The frames its strong attacks begin on, in order.
    pub(crate) onsets: Vec<u32>,
}

impl Song {
    /// A song of which no part is here yet.
    pub fn new(head: Head) -> Song {
        let parts = (head.frames as usize).div_ceil(PART).min(1 << 14);
        Song {
            head,
            // Made here, so that a part that comes makes no room.
            parts: Vec::with_capacity(parts + 1),
            part: PART,
            frames: 0,
            whole: false,
            grid: Grid::default(),
            onsets: Vec::new(),
        }
    }

    /// A song that is here as a whole, in one part, with the frames its
    /// attacks begin on.
    pub fn whole_of(rate: u32, channels: usize, samples: Arc<Vec<f32>>, onsets: Vec<u32>) -> Song {
        let frames = samples.len() / channels.max(1);
        let mut song = Song::new(Head {
            rate,
            channels,
            frames: 0,
        });
        song.part = frames.max(1);
        song.add(samples);
        song.end(Grid::default(), onsets);
        song
    }

    /// The next part: for each frame one sample per channel.
    pub fn add(&mut self, part: Arc<Vec<f32>>) {
        self.frames += part.len() / self.head.channels;
        self.parts.push(part);
    }

    /// Its last part came, and this is what was found in it.
    pub fn end(&mut self, grid: Grid, onsets: Vec<u32>) {
        self.whole = true;
        self.grid = grid;
        self.onsets = onsets;
    }

    /// Frames a second.
    pub fn rate(&self) -> f64 {
        self.head.rate as f64
    }

    /// Whether all of it is here, and looked at.
    pub(crate) fn whole(&self) -> bool {
        self.whole
    }

    /// How many frames of it are here.
    pub(crate) fn frames(&self) -> usize {
        self.frames
    }

    /// How many frames it has, as far as is known.
    pub fn length(&self) -> usize {
        match self.whole {
            true => self.frames,
            false => self.frames.max(self.head.frames as usize),
        }
    }

    /// Copy its frames from `at` on, silence where it has none. When it goes
    /// `round`, its beginning comes after its end and its end before its
    /// beginning.
    pub(crate) fn copy_round(&self, at: i64, round: bool, out: &mut [[f32; 2]]) {
        let (length, mut at, mut done) = (self.frames as i64, at, 0);
        if round && length > 0 {
            at = at.rem_euclid(length);
        }
        while done < out.len() {
            let left = out.len() - done;
            let run = match at {
                _ if at < 0 => {
                    let run = left.min(at.unsigned_abs() as usize);
                    out[done..done + run].fill([0.0; 2]);
                    run
                }
                _ if at < length => {
                    let (part, from) = (at as usize / self.part, at as usize % self.part);
                    self.frames_of(part, from, &mut out[done..])
                }
                _ if round && length > 0 => {
                    at = 0;
                    continue;
                }
                _ => return out[done..].fill([0.0; 2]),
            };
            at += run as i64;
            done += run;
        }
    }

    /// Copy what one part has from its frame `from` on: how many frames.
    fn frames_of(&self, part: usize, from: usize, out: &mut [[f32; 2]]) -> usize {
        let part = &self.parts[part];
        match self.head.channels {
            1 => {
                let run = &part[from..];
                (out.iter_mut().zip(run)).for_each(|(to, s)| *to = [*s; 2]);
                run.len().min(out.len())
            }
            _ => {
                let run = &part.as_chunks::<2>().0[from..];
                let count = run.len().min(out.len());
                out[..count].copy_from_slice(&run[..count]);
                count
            }
        }
    }
}

impl Wave for Song {
    fn rate(&self) -> f64 {
        self.rate()
    }

    fn attack(&self, at: f64) -> Option<f64> {
        let next = self.onsets.partition_point(|onset| (*onset as f64) < at);
        self.onsets.get(next).map(|onset| *onset as f64)
    }

    fn copy(&self, at: i64, out: &mut [[f32; 2]]) {
        self.copy_round(at, false, out);
    }
}
