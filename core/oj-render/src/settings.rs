//! What a render is asked for and how its sound is written: the length, the
//! tail, the rate, the bits and the format, read the same way by `oj render`
//! and by a served patch's `render` request, so that both give the same
//! bytes.

/// How long a render runs before its tail.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Length {
    /// So many seconds.
    Seconds(f64),
    /// Until the transport the song's tracks follow reaches the end of the
    /// song's last clip.
    Song,
}

/// What a render keeps after its length.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Tail {
    /// So many seconds more.
    Seconds(f64),
    /// Until the sound has stayed below [`QUIET_DB`] for [`QUIET_SECONDS`],
    /// and at most [`TAIL_MOST`] seconds: the old app's automatic tail.
    Auto,
}

/// Below this level, in dB of full scale, a tail is quiet.
pub const QUIET_DB: f32 = -84.0;
/// [`QUIET_DB`] as a sample's size: 10 to the power of -84/20, written out
/// so that every system compares against the same number.
pub const QUIET_LEVEL: f32 = 6.309_574e-5;
/// How long an automatic tail must be quiet before the render ends.
pub const QUIET_SECONDS: f64 = 0.25;
/// The longest automatic tail, in seconds.
pub const TAIL_MOST: f64 = 30.0;

/// How each sample is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bits {
    /// 16-bit whole numbers, with triangular dither.
    Int16,
    /// 24-bit whole numbers.
    Int24,
    /// 32-bit floats, as the engine makes them.
    Float32,
}

impl Bits {
    /// The word a request and the command line use: `16`, `24` or `32f`.
    pub fn word(self) -> &'static str {
        match self {
            Bits::Int16 => "16",
            Bits::Int24 => "24",
            Bits::Float32 => "32f",
        }
    }

    fn parse(word: &str) -> Result<Bits, String> {
        match word {
            "16" => Ok(Bits::Int16),
            "24" => Ok(Bits::Int24),
            "32f" | "32" => Ok(Bits::Float32),
            _ => Err(format!("bits are 16, 24 or 32f, not '{word}'")),
        }
    }

    /// Bytes a sample takes in a WAV file.
    pub fn bytes(self) -> usize {
        match self {
            Bits::Int16 => 2,
            Bits::Int24 => 3,
            Bits::Float32 => 4,
        }
    }
}

/// The file a render writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// RIFF WAVE.
    Wav,
    /// FLAC, 16 or 24 bits, written by [`crate::flac`].
    Flac,
}

impl Format {
    /// The word a request and the command line use, which is also the
    /// file's extension: `wav` or `flac`.
    pub fn word(self) -> &'static str {
        match self {
            Format::Wav => "wav",
            Format::Flac => "flac",
        }
    }

    fn parse(word: &str) -> Result<Format, String> {
        match word {
            "wav" => Ok(Format::Wav),
            "flac" => Ok(Format::Flac),
            _ => Err(format!("the format is wav or flac, not '{word}'")),
        }
    }
}

/// Everything a render is asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    /// How long it runs before its tail.
    pub length: Length,
    /// What it keeps after.
    pub tail: Tail,
    /// Frames a second.
    pub rate: u32,
    /// How a sample is written.
    pub bits: Bits,
    /// The file.
    pub format: Format,
    /// The one track of the song that is heard, by its id, and without the
    /// master; none for all of it.
    pub only: Option<String>,
    /// The second the file begins at, for one who listens to a part: the song
    /// is made from its start all the same, for what rings on into it. None
    /// for a file that is kept.
    pub from: Option<f64>,
    /// The beat a render of the song ends on, where that is before its end.
    pub until: Option<f64>,
}

/// Where a part begins or ends.
fn place(said: &str) -> Result<f64, String> {
    (said.parse().ok())
        .filter(|at: &f64| at.is_finite() && *at >= 0.0)
        .ok_or_else(|| format!("a part goes from=<second> until=<beat>, not '{said}'"))
}

impl Settings {
    /// What `oj render` writes when nothing more is said: two seconds,
    /// no tail, 32-bit floats in a WAV file, at `rate`.
    pub fn new(rate: u32) -> Settings {
        Settings {
            length: Length::Seconds(2.0),
            tail: Tail::Seconds(0.0),
            rate,
            bits: Bits::Float32,
            format: Format::Wav,
            only: None,
            from: None,
            until: None,
        }
    }

    /// Read one setting as a request writes it, `<key>=<value>`, or the
    /// length (`<seconds>` or `song`). The command line's options are read
    /// with the same words.
    pub fn take(&mut self, key: &str, value: &str) -> Result<(), String> {
        match key {
            "length" => self.length = length(value)?,
            "tail" => self.tail = tail(value)?,
            "rate" => {
                self.rate = value
                    .parse()
                    .ok()
                    .filter(|r| (crate::MIN_RATE..=crate::MAX_RATE).contains(r))
                    .ok_or_else(|| {
                        format!(
                            "the rate is a whole number of Hz from {} to {}, not '{value}'",
                            crate::MIN_RATE,
                            crate::MAX_RATE
                        )
                    })?
            }
            "bits" => self.bits = Bits::parse(value)?,
            "format" => self.format = Format::parse(value)?,
            "only" => self.only = Some(value.to_string()),
            "from" => self.from = Some(place(value)?),
            "until" => self.until = Some(place(value)?),
            _ => return Err(format!("unknown setting '{key}'")),
        }
        Ok(())
    }

    /// Whether these settings can be written: FLAC holds whole numbers only.
    pub fn check(&self) -> Result<(), String> {
        if self.format == Format::Flac && self.bits == Bits::Float32 {
            return Err("FLAC holds 16 or 24 bits, not 32-bit floats".into());
        }
        Ok(())
    }

    /// The most frames a file of `channels` channels holds as these
    /// settings write it. A WAV file counts the bytes of its samples in 32
    /// bits (with a zero after an odd number of them), so it holds fewer
    /// frames the more channels and the wider samples it has.
    pub fn most_frames(&self, channels: usize) -> usize {
        match self.format {
            Format::Flac => crate::MAX_FRAMES,
            Format::Wav => {
                let frame = channels.max(1) * self.bits.bytes();
                ((u32::MAX as usize - 37) / frame).min(crate::MAX_FRAMES)
            }
        }
    }

    /// The request that asks a served patch for this render.
    pub fn request(&self) -> String {
        let length = match self.length {
            Length::Seconds(s) => format!("{s}"),
            Length::Song => "song".into(),
        };
        let tail = match self.tail {
            Tail::Seconds(s) => format!("{s}"),
            Tail::Auto => "auto".into(),
        };
        let only = self.only.as_ref().map(|track| format!(" only={track}"));
        format!(
            "render {length} tail={tail} rate={} bits={} format={}{}",
            self.rate,
            self.bits.word(),
            self.format.word(),
            only.unwrap_or_default()
        )
    }
}

/// A length as it is written: seconds, more than 0, or `song`.
pub fn length(word: &str) -> Result<Length, String> {
    if word == "song" {
        return Ok(Length::Song);
    }
    word.parse::<f64>()
        .ok()
        .filter(|s| *s > 0.0 && s.is_finite())
        .map(Length::Seconds)
        .ok_or_else(|| format!("the length is a number of seconds above 0 or 'song', not '{word}'"))
}

/// A tail as it is written: seconds, 0 or more, or `auto`.
pub fn tail(word: &str) -> Result<Tail, String> {
    if word == "auto" {
        return Ok(Tail::Auto);
    }
    word.parse::<f64>()
        .ok()
        .filter(|s| *s >= 0.0 && s.is_finite())
        .map(Tail::Seconds)
        .ok_or_else(|| {
            format!("the tail is a number of seconds, 0 or more, or 'auto', not '{word}'")
        })
}

/// How loud a render was, measured on its samples before they were
/// written as whole numbers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Level {
    /// The largest size of a sample, where 1 is full scale.
    pub peak: f32,
    /// Samples above full scale: a file of whole numbers holds them at full
    /// scale, and a card plays them so.
    pub clipped: u64,
}

impl Level {
    /// The level of `samples`.
    pub fn of(samples: &[f32]) -> Level {
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        let clipped = samples.iter().filter(|s| s.abs() > 1.0).count() as u64;
        Level { peak, clipped }
    }

    /// The peak in dB of full scale; silence is -200. A number said to
    /// people and not written into a file, so the system's own logarithm
    /// does: a hair's difference between systems changes no byte.
    #[allow(clippy::disallowed_methods)]
    pub fn peak_db(&self) -> f64 {
        if self.peak > 0.0 {
            (20.0 * (self.peak as f64).log10()).max(-200.0)
        } else {
            -200.0
        }
    }
}

/// The bytes of the file `settings` ask for, of `samples` (for each frame
/// one sample per channel) at `settings.rate`. The same samples and settings
/// always give the same bytes: the dither of 16 bits starts from the same
/// seed each time.
pub fn encode(samples: &[f32], channels: usize, settings: &Settings) -> Result<Vec<u8>, String> {
    settings.check()?;
    let rate = settings.rate;
    match (settings.format, settings.bits) {
        (Format::Wav, Bits::Float32) => {
            crate::wav::bytes(samples, channels as u16, rate).map_err(|e| e.to_string())
        }
        (Format::Wav, bits) => {
            crate::wav::whole_bytes(&whole(samples, bits), channels as u16, rate, bits.bytes())
                .map_err(|e| e.to_string())
        }
        (Format::Flac, bits) => {
            let width = if bits == Bits::Int16 { 16 } else { 24 };
            crate::flac::bytes(&whole(samples, bits), channels, rate, width)
        }
    }
}

/// The samples as whole numbers of `bits`, held to full scale; 16 bits with
/// triangular dither of one step, from a fixed seed (the old app's).
fn whole(samples: &[f32], bits: Bits) -> Vec<i32> {
    let mut dither = Dither::new();
    samples.iter().map(|&s| dither.whole(s, bits)).collect()
}

/// A sample as a whole number of `bits`: -1 to 1 onto the whole range, the
/// largest positive one for 1 and above, silence for what is not a number.
fn quantize(sample: f32, bits: u32) -> i32 {
    let scale = (1i64 << (bits - 1)) as f32;
    let min = -(1i64 << (bits - 1)) as f32;
    let max = ((1i64 << (bits - 1)) - 1) as f32;
    if !sample.is_finite() {
        return 0;
    }
    (sample.clamp(-1.0, 1.0) * scale).round().clamp(min, max) as i32
}

/// A small xorshift that makes the dither: the same each render.
pub(crate) struct Dither(u64);

impl Dither {
    /// The dither every render starts from (the old app's seed).
    pub(crate) fn new() -> Dither {
        Dither(0x4f4a_5741_5645_3861)
    }

    /// `sample` as a whole number of `bits`, with the dither of 16 bits.
    pub(crate) fn whole(&mut self, sample: f32, bits: Bits) -> i32 {
        match bits {
            Bits::Int16 => quantize(sample + self.tpdf() / 32_768.0, 16),
            _ => quantize(sample, 24),
        }
    }

    fn uniform(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 40) as f32) / ((1u32 << 24) as f32)
    }

    /// Triangular noise from -1 to 1.
    fn tpdf(&mut self) -> f32 {
        self.uniform() - self.uniform()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wav_file_holds_the_frames_its_header_can_count_and_no_more() {
        let mut s = Settings::new(48_000);
        // Mono 32-bit floats: the most any file of a render holds.
        assert_eq!(s.most_frames(1), crate::MAX_FRAMES);
        for (bits, channels) in [(Bits::Float32, 2), (Bits::Int16, 3), (Bits::Int24, 2)] {
            s.bits = bits;
            let most = s.most_frames(channels) as u64;
            assert!(most < crate::MAX_FRAMES as u64, "{bits:?} x{channels}");
            let header = |frames: u64| {
                let samples = frames * channels as u64;
                crate::wav::header(samples, channels as u16, 48_000, bits.bytes())
            };
            assert!(header(most).is_ok() && header(most + 1).is_err());
        }
        // Mono 24 bits: the most any render holds comes first.
        s.bits = Bits::Int24;
        assert_eq!(s.most_frames(1), crate::MAX_FRAMES);
        s.format = Format::Flac;
        assert_eq!(s.most_frames(8), crate::MAX_FRAMES);
    }

    #[test]
    fn settings_are_read_from_words_and_refused_with_why() {
        let mut s = Settings::new(48_000);
        s.take("length", "song").unwrap();
        s.take("tail", "auto").unwrap();
        s.take("rate", "44100").unwrap();
        s.take("bits", "16").unwrap();
        s.take("format", "flac").unwrap();
        assert_eq!(
            s.request(),
            "render song tail=auto rate=44100 bits=16 format=flac"
        );
        assert!(s.take("bits", "8").unwrap_err().contains("16, 24 or 32f"));
        assert!(s.take("length", "-1").is_err());
        assert!(s.take("tail", "nan").is_err());
        assert!(s.take("rate", "100").is_err());
        assert!(s.take("out", "x").unwrap_err().contains("unknown"));
        s.take("only", "bass").unwrap();
        assert!(s.request().ends_with("format=flac only=bass"));
        s.take("bits", "32f").unwrap();
        assert!(s.check().unwrap_err().contains("FLAC"));
    }

    #[test]
    fn whole_numbers_reach_full_scale_and_no_further() {
        assert_eq!(quantize(1.0, 24), 8_388_607);
        assert_eq!(quantize(2.0, 24), 8_388_607);
        assert_eq!(quantize(-1.0, 24), -8_388_608);
        assert_eq!(quantize(0.5, 16), 16_384);
        assert_eq!(quantize(f32::NAN, 16), 0);
        let level = Level::of(&[0.5, -1.5, 0.25, 1.0]);
        assert_eq!(level.peak, 1.5);
        assert_eq!(level.clipped, 1);
        assert_eq!(Level::of(&[0.0; 4]).peak_db(), -200.0);
        assert!((Level::of(&[0.5]).peak_db() + 6.0206).abs() < 1e-3);
    }
}
