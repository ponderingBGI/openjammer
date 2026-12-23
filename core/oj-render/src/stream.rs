//! A render's file written a piece at a time, as its blocks come: the
//! samples are never held whole, only the bytes they become. The head of
//! the file, which says how long it is, comes last and goes first. The same
//! samples give the same bytes as [`crate::encode`], however they are cut.

use crate::settings::{Bits, Dither, Format, Level, Settings};

/// A file being written.
pub struct Writer {
    format: Format,
    bits: Bits,
    rate: u32,
    channels: usize,
    dither: Dither,
    samples: u64,
    whole: Vec<i32>,
    flac: Option<crate::flac::Encoder>,
    level: Level,
}

impl Writer {
    /// A file of `channels` channels as `settings` ask, or why not.
    pub fn new(settings: &Settings, channels: usize) -> Result<Writer, String> {
        settings.check()?;
        let flac = match (settings.format, settings.bits) {
            (Format::Flac, bits) => {
                let width = if bits == Bits::Int16 { 16 } else { 24 };
                Some(crate::flac::Encoder::new(channels, settings.rate, width)?)
            }
            _ => None,
        };
        Ok(Writer {
            format: settings.format,
            bits: settings.bits,
            rate: settings.rate,
            channels,
            dither: Dither::new(),
            samples: 0,
            whole: Vec::new(),
            flac,
            level: Level {
                peak: 0.0,
                clipped: 0,
            },
        })
    }

    /// Write more samples, for each frame one per channel: their bytes are
    /// put at the end of `out`.
    pub fn push(&mut self, samples: &[f32], out: &mut Vec<u8>) {
        for &s in samples {
            self.level.peak = self.level.peak.max(s.abs());
            self.level.clipped += (s.abs() > 1.0) as u64;
        }
        self.samples += samples.len() as u64;
        if self.bits == Bits::Float32 {
            for s in samples {
                out.extend(s.to_le_bytes());
            }
            return;
        }
        self.whole.clear();
        let (dither, bits) = (&mut self.dither, self.bits);
        (self.whole).extend(samples.iter().map(|&s| dither.whole(s, bits)));
        match &mut self.flac {
            Some(flac) => flac.push(&self.whole, out),
            None => {
                let width = self.bits.bytes();
                for s in &self.whole {
                    out.extend(&s.to_le_bytes()[..width]);
                }
            }
        }
    }

    /// The end of the file, put at the end of `out`, and its head, which
    /// goes before everything written. Refused when the file grew past what
    /// its format can count.
    pub fn finish(self, out: &mut Vec<u8>) -> Result<Vec<u8>, String> {
        let channels = self.channels as u16;
        match (self.format, self.flac) {
            (Format::Flac, Some(flac)) => flac.finish(out),
            _ => {
                let width = self.bits.bytes();
                let head = crate::wav::header(self.samples, channels, self.rate, width)
                    .map_err(|e| e.to_string())?;
                // A data chunk of an odd number of bytes is followed by a zero.
                if (self.samples * width as u64) % 2 == 1 {
                    out.push(0);
                }
                Ok(head)
            }
        }
    }

    /// How loud the samples written were.
    pub fn level(&self) -> Level {
        self.level
    }

    /// The samples written, all channels together.
    pub fn samples(&self) -> u64 {
        self.samples
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{Bits, Format, Settings};

    /// Samples that reach past full scale, with a little noise.
    fn sound(frames: usize, channels: usize) -> Vec<f32> {
        (0..frames * channels)
            .map(|i| {
                (((i * 7919) % 2003) as f32 / 1001.0 - 1.0) * 1.1 + ((i * 31) % 13) as f32 * 1e-4
            })
            .collect()
    }

    #[test]
    fn a_file_written_in_pieces_is_the_file_written_whole() {
        for (format, bits) in [
            (Format::Wav, Bits::Float32),
            (Format::Wav, Bits::Int16),
            (Format::Wav, Bits::Int24),
            (Format::Flac, Bits::Int16),
            (Format::Flac, Bits::Int24),
        ] {
            for (frames, channels) in [(10_001, 2), (4096 * 3, 1), (1, 1), (333, 3)] {
                let mut settings = Settings::new(44_100);
                settings.format = format;
                settings.bits = bits;
                let samples = sound(frames, channels);
                let whole = crate::encode(&samples, channels, &settings).unwrap();
                let mut writer = Writer::new(&settings, channels).unwrap();
                let mut body = Vec::new();
                for piece in samples.chunks(128 * channels + 3) {
                    writer.push(piece, &mut body);
                }
                assert_eq!(writer.level(), Level::of(&samples));
                let mut file = writer.finish(&mut body).unwrap();
                file.extend(body);
                assert!(file == whole, "{format:?} {bits:?} {frames}x{channels}");
            }
        }
    }
}
