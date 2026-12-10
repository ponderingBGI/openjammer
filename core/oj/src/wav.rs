//! Writing rendered audio to a file.

use std::io::Write;
use std::path::Path;

/// Write 32-bit float samples as a WAV file: for each frame one sample per
/// channel.
pub fn write(path: &Path, samples: &[f32], channels: u16, sample_rate: u32) -> std::io::Result<()> {
    let out = bytes(samples, channels, sample_rate)?;
    std::fs::File::create(path)?.write_all(&out)
}

/// The bytes of a WAV file of 32-bit float samples: for each frame one
/// sample per channel.
pub fn bytes(samples: &[f32], channels: u16, sample_rate: u32) -> std::io::Result<Vec<u8>> {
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
    Ok(out)
}

/// The bytes of a WAV file of whole-number samples, `width` bytes (2 for 16
/// bits, 3 for 24) each, low byte first: for each frame one sample per
/// channel.
pub fn whole_bytes(
    samples: &[i32],
    channels: u16,
    sample_rate: u32,
    width: usize,
) -> std::io::Result<Vec<u8>> {
    let data = samples.len() as u64 * width as u64;
    if data > u32::MAX as u64 - 36 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{} samples do not fit in a WAV file", samples.len()),
        ));
    }
    let data = data as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // whole numbers (PCM)
    out.extend(channels.to_le_bytes());
    out.extend(sample_rate.to_le_bytes());
    out.extend((sample_rate * width as u32 * channels as u32).to_le_bytes());
    out.extend((width as u16 * channels).to_le_bytes());
    out.extend((8 * width as u16).to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    for s in samples {
        out.extend(&s.to_le_bytes()[..width]);
    }
    Ok(out)
}

/// What a WAV file holds: its samples as floats, for each frame one per
/// channel, how many channels and its rate.
pub struct Sound {
    /// For each frame one sample per channel, from -1 to 1.
    pub samples: Vec<f32>,
    /// Samples a frame.
    pub channels: usize,
    /// Frames a second.
    pub rate: u32,
}

/// Read a WAV file's bytes: 16-bit whole numbers or 32-bit floats, with any
/// number of channels. A sample that is not a number is read as silence.
pub fn parse(bytes: &[u8]) -> Result<Sound, String> {
    let word = |at: usize| -> Option<u32> {
        Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
    };
    let half = |at: usize| -> Option<u32> {
        Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as u32)
    };
    if bytes.get(0..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Err("not a WAV file".into());
    }
    let (mut format, mut channels, mut rate, mut bits) = (0, 0, 0, 0);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = word(at + 4).unwrap_or(0) as usize;
        let body = at + 8;
        match &bytes[at..at + 4] {
            b"fmt " => {
                format = half(body).unwrap_or(0);
                channels = half(body + 2).unwrap_or(0) as usize;
                rate = word(body + 4).unwrap_or(0);
                bits = half(body + 14).unwrap_or(0);
                if format == 0xFFFE {
                    format = half(body + 24).unwrap_or(0);
                }
            }
            b"data" => {
                if channels == 0 || rate == 0 {
                    return Err("a WAV file with no channels or no rate".into());
                }
                let data = &bytes[body..(body + size).min(bytes.len())];
                let samples: Vec<f32> = match (format, bits) {
                    (1, 16) => data
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|b| i16::from_le_bytes(*b) as f32 / 32768.0)
                        .collect(),
                    (3, 32) => data
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .map(|b| f32::from_le_bytes(*b))
                        .map(|s| if s.is_finite() { s } else { 0.0 })
                        .collect(),
                    _ => {
                        return Err(format!(
                            "a WAV file of {bits}-bit samples in format {format}: 16-bit whole numbers and 32-bit floats are read"
                        ))
                    }
                };
                let whole = samples.len() - samples.len() % channels;
                let mut samples = samples;
                samples.truncate(whole);
                return Ok(Sound {
                    samples,
                    channels,
                    rate,
                });
            }
            _ => {}
        }
        at = body + size + (size & 1);
    }
    Err("a WAV file with no sound in it".into())
}

/// Read a WAV file, as [`parse`] does.
pub fn read(path: &Path) -> Result<Sound, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    parse(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}
