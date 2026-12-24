//! A second's fifth of two sines (440 Hz left, 660 Hz right), kept as each
//! format a person may have it in.
#![allow(clippy::disallowed_methods)]

use oj_sound::{decode, Reader, Sound};
use std::f64::consts::TAU;
use std::sync::Arc;

fn file(name: &str) -> Vec<u8> {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/files");
    std::fs::read(format!("{folder}/{name}")).unwrap()
}

/// How far the middle of a sound is from the two sines it was made of, when
/// its first frame is frame `late`.
fn off(sound: &Sound, late: usize) -> f64 {
    let frames = sound.samples.as_chunks::<2>().0.iter().enumerate();
    let middle = sound.samples.len() / 2;
    let wrong = frames.filter(|(at, _)| (middle / 4..middle / 2).contains(at));
    wrong.fold(0.0, |most, (at, [left, right])| {
        let t = (at as f64 - late as f64) / sound.rate as f64;
        let (l, r) = (
            (TAU * 440.0 * t).sin() * 0.5,
            (TAU * 660.0 * t).sin() * 0.25,
        );
        most.max((*left as f64 - l).abs())
            .max((*right as f64 - r).abs())
    })
}

#[test]
fn every_format_gives_the_sound_it_was_made_of_on_its_first_frame() {
    // What a lossy format changes is not a wrong place: a frame's shift alone
    // is 0.03.
    for (name, frames, close) in [
        ("tone.wav", 8820, 1e-6),
        ("tone.aiff", 8820, 1e-6),
        ("tone.flac", 8820, 1e-6),
        ("tone-lossless.m4a", 8820, 1e-6),
        ("tone.mp3", 8820, 0.02),
        ("tone.ogg", 8820, 0.02),
        ("tone-96k.wav", 4800, 1e-3),
        ("tone-24.wav", 8820, 1e-6),
        ("tone-32.wav", 8820, 1e-6),
        ("tone-24.aiff", 8820, 1e-6),
        ("tone.caf", 8820, 1e-6),
        // Without what its encoder put before and after the sound.
        ("tone-opus.ogg", 9600, 0.02),
        ("tone-opus.m4a", 10248, 0.02),
    ] {
        let sound = decode(&file(name), 2).unwrap();
        assert_eq!(
            (sound.samples.len() / 2, sound.channels),
            (frames, 2),
            "{name}"
        );
        let off = off(&sound, 0);
        assert!(off < close, "{name} is {off} off");
    }
    // The frame an AAC encoder begins with is not left out.
    let late = decode(&file("tone.m4a"), 2).unwrap();
    assert!(off(&late, 1024) < 0.05, "{}", off(&late, 1024));
}

#[test]
fn a_file_is_read_a_piece_at_a_time_and_only_the_channels_asked_for() {
    let whole = decode(&file("tone.flac"), 2).unwrap();
    let mut reader = Reader::open(Arc::from(file("tone.flac")), 1).unwrap();
    assert_eq!((reader.rate(), reader.channels()), (44_100, 1));
    assert_eq!(reader.frames(), Some(8820));
    let (mut left, mut pieces) = (Vec::new(), 0);
    while reader.read(&mut left).unwrap() {
        pieces += 1;
    }
    assert!(pieces > 1);
    let first: Vec<f32> = whole.samples.iter().step_by(2).copied().collect();
    assert_eq!(left, first);
}

#[test]
fn a_file_that_cannot_be_read_says_why_in_a_sentence() {
    let why = |bytes: &[u8]| decode(bytes, 2).unwrap_err();
    let read = "MP3, FLAC, WAV, AIFF, M4A, CAF, Ogg Vorbis and Opus are read";
    assert_eq!(why(&[]), "the file is empty");
    assert_eq!(
        why(b"a letter to a friend"),
        format!("it is not a sound file that is known here: {read}")
    );
    assert_eq!(
        why(&[0x1a, 0x45, 0xdf, 0xa3, 0]),
        format!("WebM and Matroska files are not read: {read}")
    );
    // Cut in its head, or in its sound: what is there of it plays.
    let damaged = "it is damaged: no sound could be read from it";
    assert_eq!(why(&file("tone.flac")[..30]), damaged);
    assert_eq!(why(&file("tone.flac")[..10_000]), damaged);
    let cut = decode(&file("tone.flac")[..20_000], 2).unwrap();
    assert!(cut.samples.len() > 4000 && cut.samples.len() < 8820 * 2);
    assert!(off(&cut, 0) < 1e-6);
}

/// A WAV file's header, then the given chunks.
fn wav(chunks: &[(&[u8; 4], u32, &[u8])]) -> Vec<u8> {
    let mut bytes = b"RIFF\xff\xff\xff\xffWAVE".to_vec();
    for (id, size, body) in chunks {
        bytes.extend_from_slice(*id);
        bytes.extend_from_slice(&size.to_le_bytes());
        bytes.extend_from_slice(body);
    }
    bytes
}

/// One channel of 16 bits at 48 kHz.
const MONO: &[u8] = &[1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0];

#[test]
fn a_wav_whose_sizes_were_never_filled_in_is_read_to_the_end_of_the_file() {
    let open = wav(&[(b"fmt ", 16, MONO), (b"data", u32::MAX, &[0, 64, 0, 192])]);
    assert_eq!(decode(&open, 2).unwrap().samples, [0.5, -0.5]);
    // A chunk before the sound that is said to be longer than the file.
    let junk = wav(&[(b"fmt ", 16, MONO), (b"JUNK", 0xffff_fff8, &[])]);
    assert!(decode(&junk, 2).is_err());
}

#[test]
fn a_sample_that_is_no_number_is_silent() {
    let mut float = MONO.to_vec();
    (float[0], float[8], float[9], float[10]) = (3, 0, 0xee, 2);
    (float[12], float[14]) = (4, 32);
    let body: Vec<u8> = [0.25, f32::NAN, f32::INFINITY, -0.5]
        .iter()
        .flat_map(|s| s.to_le_bytes())
        .collect();
    let bytes = wav(&[(b"fmt ", 16, &float), (b"data", 16, &body)]);
    assert_eq!(decode(&bytes, 2).unwrap().samples, [0.25, 0.0, 0.0, -0.5]);
}
