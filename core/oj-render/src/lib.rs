//! A render, the same on every host: the `oj` engine on a computer (`oj
//! render`, a served patch's `render` request) and the engine in a page
//! (`oj-web`) both use it, so a song exported in a browser is the same file
//! as one exported on the computer.
//!
//! - [`settings`]: what a render is asked for (length, tail, rate, bits,
//!   format), read from the words of a request, and [`encode`] for a whole
//!   render at once.
//! - [`course`]: when a render ends, block by block: a length in seconds,
//!   or the song's end on its transport, then a tail of seconds or one that
//!   ends once the sound has died away.
//! - [`stream`]: the file written a piece at a time, so a long render is
//!   never held whole as samples.
//! - [`wav`] and [`flac`]: the two files it writes.

pub mod course;
pub mod flac;
pub mod settings;
pub mod stream;
pub mod wav;

pub use settings::*;

/// The most frames a render may have: what a WAV file of 32-bit floats can
/// count in its header.
pub const MAX_FRAMES: usize = (u32::MAX as usize - 36) / 4;

/// The frames a block of a render runs, at most, on every host: the `oj`
/// engine's block, so that a page renders what the computer renders.
pub const BLOCK: usize = 64;

/// The lowest sample rate a patch runs at.
pub const MIN_RATE: u32 = 8000;
/// The highest.
pub const MAX_RATE: u32 = 384_000;
