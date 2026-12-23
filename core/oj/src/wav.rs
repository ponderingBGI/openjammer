//! Writing rendered audio to a file, and reading a sound file (`oj-sound`).

use std::io::Write;
use std::path::Path;

pub use oj_sound::Sound;

/// Write 32-bit float samples as a WAV file: for each frame one sample per
/// channel.
pub fn write(path: &Path, samples: &[f32], channels: u16, sample_rate: u32) -> std::io::Result<()> {
    let out = bytes(samples, channels, sample_rate)?;
    std::fs::File::create(path)?.write_all(&out)
}

pub use oj_render::wav::{bytes, whole_bytes};

/// Read a sound file's bytes, all its channels.
pub fn parse(bytes: &[u8]) -> Result<Sound, String> {
    oj_sound::decode(bytes, usize::MAX)
}

/// Read a sound file, as [`parse`] does.
pub fn read(path: &Path) -> Result<Sound, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    parse(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}
