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
    let rate_bytes = byte_rate(sample_rate, 4, channels)?;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(3u16.to_le_bytes()); // IEEE float
    out.extend(channels.to_le_bytes());
    out.extend(sample_rate.to_le_bytes());
    out.extend(rate_bytes.to_le_bytes());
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
    // A chunk of an odd number of bytes is followed by one more, a zero,
    // which the RIFF size counts and the data size does not.
    let pad = data % 2;
    if data + pad > u32::MAX as u64 - 36 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{} samples do not fit in a WAV file", samples.len()),
        ));
    }
    let (data, pad) = (data as u32, pad as u32);
    let rate_bytes = byte_rate(sample_rate, width as u32, channels)?;
    let mut out = Vec::with_capacity((44 + data + pad) as usize);
    out.extend(b"RIFF");
    out.extend((36 + data + pad).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // whole numbers (PCM)
    out.extend(channels.to_le_bytes());
    out.extend(sample_rate.to_le_bytes());
    out.extend(rate_bytes.to_le_bytes());
    out.extend((width as u16 * channels).to_le_bytes());
    out.extend((8 * width as u16).to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    for s in samples {
        out.extend(&s.to_le_bytes()[..width]);
    }
    if pad == 1 {
        out.push(0);
    }
    Ok(out)
}

/// The bytes a second of a WAV file holds, as its header says it: refused
/// when the rate is too high for the field.
fn byte_rate(sample_rate: u32, width: u32, channels: u16) -> std::io::Result<u32> {
    (sample_rate.checked_mul(width))
        .and_then(|r| r.checked_mul(channels as u32))
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("{sample_rate} Hz is too high a rate for a WAV file"),
            )
        })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_odd_data_chunk_is_padded_and_the_riff_size_counts_the_pad() {
        // One frame of mono 24-bit: three bytes of data and one of pad.
        let out = whole_bytes(&[0x0012_3456], 1, 48_000, 3).unwrap();
        assert_eq!(out.len(), 48);
        let word = |at: usize| u32::from_le_bytes(out[at..at + 4].try_into().unwrap());
        assert_eq!(word(4), 40, "RIFF size: the header, the data and the pad");
        assert_eq!(word(40), 3, "data size: the data alone");
        assert_eq!(&out[44..], &[0x56, 0x34, 0x12, 0]);
        // An even chunk has no pad.
        let even = whole_bytes(&[1, 2], 1, 48_000, 3).unwrap();
        assert_eq!(even.len(), 50);
        assert_eq!(u32::from_le_bytes(even[4..8].try_into().unwrap()), 42);
    }

    #[test]
    fn a_rate_too_high_for_the_header_is_refused() {
        let refused = whole_bytes(&[0], 1, 2_000_000_000, 3).unwrap_err();
        assert!(refused.to_string().contains("too high a rate"), "{refused}");
        assert!(bytes(&[0.0], 2, 2_000_000_000).is_err());
        assert!(whole_bytes(&[0], 2, 384_000, 3).is_ok());
    }
}
