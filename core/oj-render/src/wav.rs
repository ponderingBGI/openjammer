//! The bytes of a WAV file: 32-bit floats, or whole numbers of 16 or 24
//! bits. The header says the length of what follows, so a file written a
//! piece at a time takes its header last ([`header`]).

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

/// The header of a WAV file of `samples` samples, all channels together,
/// `width` bytes each (4 is 32-bit floats; 2 and 3 are whole numbers), for
/// a file whose samples are written after it a piece at a time. A data
/// chunk of an odd number of bytes is followed by one more, a zero, which
/// the caller writes and the RIFF size counts.
pub fn header(
    samples: u64,
    channels: u16,
    sample_rate: u32,
    width: usize,
) -> std::io::Result<Vec<u8>> {
    let data = samples * width as u64;
    let pad = data % 2;
    if data + pad > u32::MAX as u64 - 36 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{samples} samples do not fit in a WAV file"),
        ));
    }
    let (data, pad) = (data as u32, pad as u32);
    let rate_bytes = byte_rate(sample_rate, width as u32, channels)?;
    let mut out = Vec::with_capacity(44);
    out.extend(b"RIFF");
    out.extend((36 + data + pad).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    let float = width == 4;
    out.extend(if float { 3u16 } else { 1u16 }.to_le_bytes());
    out.extend(channels.to_le_bytes());
    out.extend(sample_rate.to_le_bytes());
    out.extend(rate_bytes.to_le_bytes());
    out.extend((width as u16 * channels).to_le_bytes());
    out.extend((8 * width as u16).to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    Ok(out)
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
