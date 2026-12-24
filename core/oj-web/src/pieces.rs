//! Sound a node hands to the page, a piece at a time, to be kept as a
//! stored sample: a recorder's take, or a stretch of what a speaker played.
//!
//! It is copied out as it is made, so the audio thread never holds a long
//! sound, nor makes a file or a hash of one. The page takes the pieces away
//! after each block ([`Stage::made`]), joins them on its main thread, keeps
//! the file in the project and says its hash (`made <node> <hash>`).

use super::{Stage, BLOCK};
use oj_core::EVENTS_PER_BLOCK;
use std::fmt::Arguments;
use std::io::Write;

/// The most frames of a piece: a sixth of a second at 48 kHz.
pub(super) const PIECE: usize = 8192;
/// The most channels of a sound that is handed over.
pub(super) const CHANNELS: usize = 2;
/// The most pieces a node hands over in a block: one for each event that
/// ends a sound, and two more.
const MOST: usize = 2 * EVENTS_PER_BLOCK + 2;
/// Bytes of a piece's first line beside the node's name.
const HEAD: usize = 64;

/// What follows a piece.
#[derive(Clone, Copy)]
pub(super) enum Then {
    More,
    /// It was the last: the sound is whole.
    End,
    /// The node went before its sound was whole: what came is let go.
    Gone,
}

/// The sound a piece is of.
#[derive(Clone, Copy)]
pub(super) struct Sound {
    /// Tells it from every other sound handed over.
    pub number: u32,
    pub channels: usize,
    pub rate: u32,
}

/// The pieces that wait for the page.
#[derive(Default)]
pub(super) struct Pieces {
    /// Each piece as the page takes it, one after another.
    pub(super) out: Vec<u8>,
    /// Where each ends.
    ends: Vec<usize>,
    /// How many the page took.
    taken: usize,
    numbered: u32,
}

impl Pieces {
    /// A number for a new sound.
    pub fn number(&mut self) -> u32 {
        self.numbered = self.numbered.wrapping_add(1);
        self.numbered
    }

    /// Make room for what these nodes hand over in one block, so that no
    /// block makes memory.
    pub fn room<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let sound = (PIECE + BLOCK) * CHANNELS * size_of::<f32>();
        let (mut bytes, mut pieces) = (0, 0);
        for node in nodes {
            bytes += sound + MOST * (node.len() + HEAD);
            pieces += MOST;
        }
        self.out.reserve(bytes);
        self.ends.reserve(pieces);
    }

    /// Hand over the next samples of a sound, for each frame one per
    /// channel: at most [`PIECE`] frames. Where nobody takes them away, as
    /// in a render, what there is no room for is let go. `name` is what its
    /// file is called, or nothing for one called after its node; `<name>
    /// <frame> [<bars>]` for a stretch a speaker played, with the frame of
    /// the engine it ended at, and the bars that were asked for when it was a
    /// press on the speaker's `keep`.
    pub fn hand(
        &mut self,
        node: &str,
        of: Sound,
        samples: &[f32],
        then: Then,
        name: Option<Arguments<'_>>,
    ) {
        let bytes = node.len() + HEAD + size_of_val(samples);
        if self.out.capacity() - self.out.len() < bytes || self.ends.len() == self.ends.capacity() {
            return;
        }
        let then = match then {
            Then::More => "more",
            Then::End => "end",
            Then::Gone => "gone",
        };
        let (number, channels, rate) = (of.number, of.channels, of.rate);
        // Writing into a `Vec` does not fail.
        let _ = write!(self.out, "{node} {number} {channels} {rate} {then}");
        let _ = match name {
            None => writeln!(self.out),
            Some(name) => writeln!(self.out, " {name}"),
        };
        for sample in samples {
            self.out.extend_from_slice(&sample.to_le_bytes());
        }
        self.ends.push(self.out.len());
    }
}

impl Stage {
    /// The next piece of sound a node handed over, or nothing when there is
    /// none left: a line `<node> <number> <channels> <rate> more|end|gone`
    /// and what its file is called, when it is not called after its node,
    /// then its samples as `f32`, low byte first, as a WAV file holds them.
    /// The pieces of one number are one sound.
    pub fn made(&mut self) -> &[u8] {
        let pieces = &mut self.pieces;
        let Some(&end) = pieces.ends.get(pieces.taken) else {
            pieces.out.clear();
            pieces.ends.clear();
            pieces.taken = 0;
            return &[];
        };
        let from = match pieces.taken {
            0 => 0,
            taken => pieces.ends[taken - 1],
        };
        pieces.taken += 1;
        &pieces.out[from..end]
    }
}
