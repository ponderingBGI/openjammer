//! Reading the WAV files a song plays: the one reader, which the `oj` host
//! and the engine in a page both use.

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
    // Sizes are 32-bit, and so is a page's `usize`: every step past a chunk
    // is checked, so a size near 4 GB can neither wrap the slice nor the cursor.
    while bytes.len().saturating_sub(at) >= 8 {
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
                let data = &bytes[body..body.saturating_add(size).min(bytes.len())];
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
        at = match body
            .checked_add(size)
            .and_then(|end| end.checked_add(size & 1))
        {
            Some(next) => next,
            None => return Err("a WAV chunk that runs past the end of what can be read".into()),
        };
    }
    Err("a WAV file with no sound in it".into())
}

#[cfg(test)]
mod tests {
    use super::parse;

    /// A WAV file's header, then the given chunks.
    fn wav(chunks: &[u8]) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WAVE".to_vec();
        bytes.extend_from_slice(chunks);
        bytes
    }

    fn chunk(id: &[u8; 4], size: u32, body: &[u8]) -> Vec<u8> {
        let mut bytes = id.to_vec();
        bytes.extend_from_slice(&size.to_le_bytes());
        bytes.extend_from_slice(body);
        bytes
    }

    fn fmt16() -> Vec<u8> {
        let mut body = vec![];
        body.extend_from_slice(&1u16.to_le_bytes());
        body.extend_from_slice(&1u16.to_le_bytes());
        body.extend_from_slice(&48000u32.to_le_bytes());
        body.extend_from_slice(&96000u32.to_le_bytes());
        body.extend_from_slice(&2u16.to_le_bytes());
        body.extend_from_slice(&16u16.to_le_bytes());
        chunk(b"fmt ", 16, &body)
    }

    #[test]
    fn a_data_chunk_said_to_be_near_4_gb_runs_to_the_end_of_the_file() {
        let mut bytes = wav(&fmt16());
        bytes.extend(chunk(b"data", u32::MAX, &[0, 64, 0, 192]));
        let sound = parse(&bytes).unwrap();
        assert_eq!(sound.samples, vec![0.5, -0.5]);
        // An empty data chunk is still a sound, of no frames.
        let mut empty = wav(&fmt16());
        empty.extend(chunk(b"data", 0, &[]));
        assert!(parse(&empty).unwrap().samples.is_empty());
    }

    #[test]
    fn a_chunk_said_to_be_near_4_gb_ends_the_reading() {
        let bytes = wav(&chunk(b"JUNK", 0xffff_fff8, &[]));
        assert!(parse(&bytes).is_err());
        let mut odd = wav(&fmt16());
        odd.extend(chunk(b"JUNK", u32::MAX, &[1, 2, 3]));
        assert!(parse(&odd).is_err());
    }
}
