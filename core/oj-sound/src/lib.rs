//! Reading a sound file: the one decoder of the core.
//!
//! A file is read as a person has it: MP3, FLAC, WAV and AIFF (whole numbers
//! of 8 to 32 bits, and floats), AAC and Apple Lossless in M4A and CAF, Ogg
//! Vorbis and Opus, at any rate. [`decode`] reads a whole file at once, for the
//! song's tracks; [`Reader`] reads it a piece at a time, so that a long song
//! can be played before it is read to its end. What an MP3 encoder added before
//! and after the sound is left out where the file says how much; what an AAC
//! encoder added (about 20 ms of silence) is not.
//!
//! Every reason not to read a file is one short sentence for a person.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::io::Cursor;
use std::sync::{Arc, LazyLock};
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::audio::AudioDecoder;
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::errors::Error;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatReader, TrackType};
use symphonia::core::io::MediaSourceStream;

/// The most samples of one file: a GiB of them in a page, whose memory ends
/// at four, and eight on a computer (six hours of stereo at 48 kHz).
const MOST: usize = match cfg!(target_pointer_width = "32") {
    true => 1 << 28,
    false => 1 << 31,
};

/// Every decoder there is: symphonia's own, and Opus beside them.
static CODECS: LazyLock<CodecRegistry> = LazyLock::new(|| {
    let mut codecs = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut codecs);
    codecs.register_audio_decoder::<symphonia_opus::OpusDecoder>();
    codecs
});

/// A file decoded.
#[derive(Clone, Debug, PartialEq)]
pub struct Sound {
    /// For each frame one sample per channel, from -1 to 1.
    pub samples: Vec<f32>,
    /// Samples a frame.
    pub channels: usize,
    /// Frames a second.
    pub rate: u32,
}

/// A file being read, a piece at a time.
pub struct Reader {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track: u32,
    rate: u32,
    /// Channels in the file, and how many of them are given.
    wide: usize,
    channels: usize,
    frames: Option<u64>,
    /// Whether what Opus added around the sound is to be left out here, as
    /// its decoder does not, and how many of its first frames that still is.
    opus: bool,
    early: usize,
    /// What was read to know the above, given first.
    first: Vec<f32>,
    /// Samples given so far.
    given: usize,
    piece: Vec<f32>,
}

/// Read a whole file, at most its first `channels` channels.
pub fn decode(bytes: &[u8], channels: usize) -> Result<Sound, String> {
    let mut reader = Reader::open(Arc::from(bytes), channels)?;
    let mut samples = Vec::new();
    while reader.read(&mut samples)? {}
    Ok(Sound {
        samples,
        channels: reader.channels,
        rate: reader.rate,
    })
}

impl Reader {
    /// Look at a file and read its first piece. Of its channels at most the
    /// first `channels` are given: what is on the others is left out.
    pub fn open(bytes: Arc<[u8]>, channels: usize) -> Result<Reader, String> {
        let unknown = unknown(&bytes);
        let damaged = || "it is damaged: no sound could be read from it".to_string();
        let source = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
        let probe = symphonia::default::get_probe();
        let format = probe
            .probe(&Hint::new(), source, Default::default(), Default::default())
            .map_err(|why| match why {
                Error::Unsupported(_) => unknown.clone(),
                // What symphonia says of a WAV file with none, or over 26.
                Error::DecodeError("riff: invalid channel count") => {
                    "it has no channels, or more than the 26 that are read".to_string()
                }
                _ => damaged(),
            })?;
        let track = format
            .default_track(TrackType::Audio)
            .ok_or("it has no sound in it")?;
        let codec = track.codec_params.as_ref().and_then(|c| c.audio());
        let codec = codec.ok_or_else(|| unknown.clone())?;
        let mut reader = Reader {
            decoder: CODECS
                .make_audio_decoder(codec, &Default::default())
                .map_err(|_| unknown)?,
            track: track.id,
            rate: codec.sample_rate.unwrap_or(0),
            wide: codec.channels.as_ref().map_or(0, |c| c.count()),
            channels: 0,
            frames: track.num_frames,
            opus: codec.codec == CODEC_ID_OPUS,
            early: pre_skip(codec.extra_data.as_deref()),
            first: Vec::new(),
            given: 0,
            piece: Vec::new(),
            format,
        };
        // Some files say their channels and rate only with their sound.
        let mut first = Vec::new();
        while first.is_empty() && reader.next(&mut first, channels.max(1))? {}
        let said = reader.frames.unwrap_or(0) > 0;
        if reader.rate == 0 || reader.wide == 0 || (said && first.is_empty()) {
            return Err(damaged());
        }
        reader.channels = reader.wide.min(channels.max(1));
        reader.first = first;
        Ok(reader)
    }

    /// Frames a second.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Samples a frame, of those given.
    pub fn channels(&self) -> usize {
        self.channels
    }

    /// How many frames the file says it has. It may have others.
    pub fn frames(&self) -> Option<u64> {
        self.frames
    }

    /// Add the next piece to `out`. False once there is none. A piece that
    /// is damaged is silent for as long as it would have sounded, so that
    /// what comes after it keeps its time; a file cut short ends there.
    pub fn read(&mut self, out: &mut Vec<f32>) -> Result<bool, String> {
        let had = out.len();
        let more = match self.first.is_empty() {
            true => self.next(out, self.channels)?,
            false => {
                out.append(&mut self.first);
                true
            }
        };
        self.given += out.len() - had;
        match self.given > MOST {
            true => Err("it is longer than can be held".to_string()),
            false => Ok(more),
        }
    }

    fn next(&mut self, out: &mut Vec<f32>, channels: usize) -> Result<bool, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(packet)) if packet.track_id == self.track => packet,
                Ok(Some(_)) => continue,
                // A file cut short ends where it was cut.
                Ok(None) | Err(_) => return Ok(false),
            };
            let Ok(sound) = self.decoder.decode(&packet) else {
                let missed = packet.dur.get() as usize * self.wide.min(channels);
                out.resize(out.len() + missed.min(MOST), 0.0);
                return Ok(true);
            };
            if sound.frames() == 0 {
                return Ok(true);
            }
            let wide = sound.num_planes();
            if self.first.is_empty() && self.given == 0 {
                self.rate = sound.spec().rate();
                self.wide = wide;
            } else if wide != self.wide {
                // The sound of another file put behind this one.
                return Ok(false);
            }
            self.piece.clear();
            sound.copy_to_vec_interleaved(&mut self.piece);
            let finite = |s: &f32| if s.is_finite() { *s } else { 0.0 };
            let mut frames = self.piece.chunks_exact(wide);
            if self.opus {
                let late = packet.trim_end.get() as usize;
                let keep = frames.len().saturating_sub(late);
                let early = self.early.min(keep);
                self.early -= early;
                frames = self.piece[early * wide..keep * wide].chunks_exact(wide);
            }
            for frame in frames {
                out.extend(frame.iter().take(channels).map(finite));
            }
            return Ok(true);
        }
    }
}

/// How many frames an Opus encoder put before the sound, as the header of
/// its stream says: of version 0 in M4A, with its larger byte first.
fn pre_skip(header: Option<&[u8]>) -> usize {
    match header.and_then(|header| header.strip_prefix(b"OpusHead")) {
        Some([0, _, high, low, ..] | [_, _, low, high, ..]) => {
            u16::from_le_bytes([*low, *high]).into()
        }
        _ => 0,
    }
}

/// Why a file that no reader here knows cannot be read, by what it begins
/// with.
fn unknown(bytes: &[u8]) -> String {
    let what = match bytes {
        [] => return "the file is empty".to_string(),
        [0x1a, 0x45, 0xdf, 0xa3, ..] => "WebM and Matroska files are not read",
        [0x30, 0x26, 0xb2, 0x75, ..] => "Windows Media files are not read",
        _ => "it is not a sound file that is known here",
    };
    format!("{what}: MP3, FLAC, WAV, AIFF, M4A, CAF, Ogg Vorbis and Opus are read")
}
