//! A sound heard in time with a beat that is not its own: a clip of the song
//! that follows its tempo.

use crate::read::Kernel;
use crate::stretch::{Reader, GO};
use crate::{search, Search, Song};

/// What any number of [`Warp`]s are read with: made once, for its tables
/// and its room are large.
pub struct Stretcher {
    kernel: Kernel,
    search: Search,
}

impl std::fmt::Debug for Stretcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Stretcher").finish_non_exhaustive()
    }
}

impl Default for Stretcher {
    fn default() -> Stretcher {
        Stretcher {
            kernel: Kernel::new(),
            search: search(),
        }
    }
}

/// Where a sound is that keeps its key while it is played faster or slower.
#[derive(Debug, Clone, Copy)]
pub struct Warp(Reader);

impl Warp {
    /// The sound from its frame `goal` on, heard at `rate` frames a second: on
    /// its own frames where it has as many, so that they are given as they are.
    pub fn new(song: &Song, goal: f64, rate: f64) -> Warp {
        let mut reader = Reader::new(goal);
        reader.put(goal, song.rate() / rate);
        Warp(reader)
    }

    /// Fill `out` with what is heard next, `rate` frames a second: the sound
    /// from its frame `goal` on, moving on by `moves` of its frames for each.
    /// Where it was elsewhere it goes there at once; whoever hears it sees to
    /// it that the step is not heard. A sound at its own tempo is given as it
    /// was made. It makes no memory.
    pub fn read(
        &mut self,
        with: &mut Stretcher,
        song: &Song,
        (goal, moves): (f64, f64),
        rate: f64,
        out: &mut [[f32; 2]],
    ) {
        self.0.goal = goal;
        for out in out.chunks_mut(GO) {
            self.aim(song, rate, moves);
            let mut done = 0;
            while done < out.len() {
                let run = (out.len() - done).min(self.0.spliced());
                let out = &mut out[done..done + run];
                self.make(with, song, rate, out);
                self.0.goal += self.0.moves * run as f64;
                done += run;
            }
            self.0.look(&mut with.search, song, None);
        }
    }

    /// The frame that would come next, if it went on as it does: for the step
    /// to what comes in its place.
    pub fn next(&self, with: &mut Stretcher, song: &Song, rate: f64) -> [f32; 2] {
        let (mut on, mut out) = (*self, [[0.0; 2]]);
        on.0.spliced();
        on.make(with, song, rate, &mut out);
        out[0]
    }

    fn make(&mut self, with: &mut Stretcher, song: &Song, rate: f64, out: &mut [[f32; 2]]) {
        let kernel = &mut with.kernel;
        self.0.make(rate, out, |at, pace, out| {
            kernel.read(song, false, at, pace, out)
        });
    }

    fn aim(&mut self, song: &Song, rate: f64, moves: f64) {
        if let Some((_, pace)) = self.0.tend(song, rate, moves, true) {
            self.0.put(self.0.goal, pace);
        }
    }
}
