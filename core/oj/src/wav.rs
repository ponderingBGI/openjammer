//! Writing rendered audio to a file.

use std::io::Write;
use std::path::Path;

/// Write 32-bit float samples as a WAV file: for each frame one sample per
/// channel.
pub fn write(path: &Path, samples: &[f32], channels: u16, sample_rate: u32) -> std::io::Result<()> {
    if samples.len() > crate::MAX_FRAMES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{} samples do not fit in a WAV file", samples.len()),
        ));
    }
    let data = samples.len() as u32 * 4;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(3u16.to_le_bytes()); // IEEE float
    out.extend(channels.to_le_bytes());
    out.extend(sample_rate.to_le_bytes());
    out.extend((sample_rate * 4 * channels as u32).to_le_bytes());
    out.extend((4 * channels).to_le_bytes());
    out.extend(32u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    for s in samples {
        out.extend(s.to_le_bytes());
    }
    std::fs::File::create(path)?.write_all(&out)
}
