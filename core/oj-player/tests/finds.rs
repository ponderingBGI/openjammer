//! What is found in songs made here, of which the beat is known.

mod rig;

use oj_player::{Finder, Found};
use rig::{noise, sine};
use std::f64::consts::TAU;

/// A drum pattern of sixteenths, a bar long: kick, snare and hat.
struct Song {
    rate: u32,
    bpm: f64,
    /// Where the first downbeat is.
    first: f64,
    seconds: f64,
    drums: [&'static str; 3],
    /// How late every second sixteenth is, in sixteenths.
    swing: f64,
    /// How far a hit is off, in seconds.
    loose: f64,
    /// Bars before the drums come in.
    intro: usize,
}

const HOUSE: [&str; 3] = ["x...x...x...x...", "....x.......x...", "..x...x...x...x."];
const ROCK: [&str; 3] = ["x.......x.x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
const HOP: [&str; 3] = ["x......x..x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
const BREAK: [&str; 3] = ["x.........x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];

impl Default for Song {
    fn default() -> Song {
        Song {
            rate: 44_100,
            bpm: 120.0,
            first: 0.0,
            seconds: 100.0,
            drums: HOUSE,
            swing: 0.0,
            loose: 0.0,
            intro: 0,
        }
    }
}

impl Song {
    fn make(&self) -> Vec<f32> {
        let rate = self.rate as f64;
        let mut out = vec![0.0f32; (self.seconds * rate) as usize];
        let white = noise(40_000);
        let mut seed = 7u32;
        let mut hit = |out: &mut [f32], at: f64, drum: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let off = (seed >> 8) as f64 / (1u32 << 24) as f64 * 2.0 - 1.0;
            let start = ((at + off * self.loose) * rate).round().max(0.0) as usize;
            let long = [0.25, 0.15, 0.04][drum];
            for n in 0..(long * rate) as usize {
                let Some(out) = out.get_mut(start + n) else {
                    return;
                };
                let t = n as f64 / rate;
                let fall = (-t * 5.0 / long).exp();
                let hiss = white[(n + (seed as usize >> 20) * 7) % white.len()] as f64;
                *out += match drum {
                    0 => 0.6 * (TAU * (50.0 * t + 4.0 * (1.0 - (-t * 40.0).exp()))).sin() * fall,
                    1 => 0.35 * ((TAU * 190.0 * t).sin() * 0.5 + hiss) * fall,
                    _ => 0.15 * hiss * fall * (n % 2) as f64,
                } as f32;
            }
        };
        let step = 15.0 / self.bpm;
        let bars = ((self.seconds - self.first) / step / 16.0) as usize + 1;
        for bar in self.intro..bars {
            for (drum, pattern) in self.drums.iter().enumerate() {
                for (n, at) in pattern.bytes().enumerate() {
                    if at == b'x' {
                        let late = (n % 2) as f64 * self.swing;
                        let place = (bar * 16 + n) as f64 + late;
                        hit(&mut out, self.first + place * step, drum);
                    }
                }
            }
        }
        // Chords that change with the bar.
        for (n, out) in out.iter_mut().enumerate() {
            let t = n as f64 / rate - self.first;
            if t >= 0.0 {
                let bar = (t / step / 16.0) as usize;
                let root = [220.0, 174.6, 261.6, 196.0][bar % 4];
                let chord = [1.0, 1.2599, 1.4983]
                    .iter()
                    .map(|up| (TAU * root * up * t).sin());
                *out += (chord.sum::<f64>() * 0.04) as f32;
            }
        }
        out
    }

    fn found(&self) -> Found {
        find(self.rate, 1, &self.make())
    }
}

fn find(rate: u32, channels: usize, samples: &[f32]) -> Found {
    let mut finder = Finder::new(rate, channels);
    // In pieces of any size.
    for piece in samples.chunks(channels * 12_345) {
        finder.push(piece);
    }
    finder.finish()
}

#[test]
fn the_tempo_and_the_first_downbeat_of_songs_are_found() {
    let song = Song::default;
    let songs = [
        ("house", song()),
        (
            "house, odd tempo",
            Song {
                bpm: 124.37,
                first: 0.4,
                ..song()
            },
        ),
        (
            "house, 96 kHz",
            Song {
                bpm: 128.0,
                first: 1.21,
                rate: 96_000,
                seconds: 90.0,
                ..song()
            },
        ),
        (
            "rock",
            Song {
                bpm: 97.3,
                first: 0.85,
                drums: ROCK,
                loose: 0.004,
                ..song()
            },
        ),
        (
            "rock with an intro",
            Song {
                bpm: 141.0,
                drums: ROCK,
                loose: 0.004,
                intro: 8,
                ..song()
            },
        ),
        (
            "break",
            Song {
                bpm: 87.02,
                first: 0.1,
                drums: HOP,
                loose: 0.003,
                ..song()
            },
        ),
        (
            "swing",
            Song {
                bpm: 92.51,
                drums: ROCK,
                swing: 0.3,
                loose: 0.003,
                ..song()
            },
        ),
        (
            "drum and bass",
            Song {
                bpm: 174.0,
                drums: BREAK,
                ..song()
            },
        ),
        (
            "five minutes",
            Song {
                bpm: 126.31,
                first: 0.2,
                seconds: 300.0,
                loose: 0.002,
                ..song()
            },
        ),
    ];
    let mut wrong = String::new();
    for (name, song) in songs {
        let found = song.found();
        let (bpm, first) = (found.grid.bpm, found.grid.first);
        let octave = (bpm / song.bpm).log2().round().exp2();
        let off = bpm / octave - song.bpm;
        let bar = 240.0 / bpm;
        let late = first - song.first;
        let late = late - (late / bar).round() * bar;
        println!(
            "{name}: {bpm} for {} ({off:+.4}), first {first:.4} ({:+.1} ms), sure {:.2}, {} onsets",
            song.bpm,
            late * 1000.0,
            found.sure,
            found.onsets.len()
        );
        if off.abs() > 0.01 || late.abs() > 0.005 || found.sure < 0.5 {
            wrong += name;
        }
    }
    assert!(wrong.is_empty(), "{wrong}");
}

#[test]
fn a_loop_has_the_tempo_of_its_length() {
    for (bpm, beats, drums) in [
        (174.0, 8.0, BREAK),
        (93.5, 16.0, ROCK),
        (128.0, 4.0, HOUSE),
        (120.0, 1.0, HOUSE),
    ] {
        let seconds = 60.0 * beats / bpm;
        let found = Song {
            bpm,
            drums,
            seconds,
            ..Song::default()
        }
        .found();
        let exact = 60.0 * beats * 44_100.0 / found.frames as f64;
        let octave = (found.grid.bpm / exact).log2().round().exp2();
        println!("{bpm}: {:?} sure {}", found.grid, found.sure);
        assert!((found.grid.bpm - exact * octave).abs() < 1e-9);
        assert_eq!(found.grid.first, 0.0);
        assert!((80.0..=160.0).contains(&found.grid.bpm) || bpm == 120.0);
    }
}

#[test]
fn no_beat_is_found_where_there_is_none() {
    for (name, samples) in [
        ("noise", noise(44_100 * 60)),
        ("a tone", sine(440.0, 44_100, 60.0)),
        ("silence", vec![0.0; 44_100 * 60]),
        ("nothing", Vec::new()),
        ("two frames", vec![0.5; 4]),
    ] {
        let found = find(44_100, 2, &samples);
        println!(
            "{name}: {:?} sure {}, {} onsets",
            found.grid,
            found.sure,
            found.onsets.len()
        );
        assert_eq!((found.grid.bpm, found.sure), (0.0, 0.0), "{name}");
    }
}

#[test]
fn onsets_are_where_the_attacks_are() {
    let song = Song {
        drums: ["x...x...x...x...", "", ""],
        seconds: 30.0,
        ..Song::default()
    };
    let found = song.found();
    let beats: Vec<u32> = (0..60).map(|n| n * 22_050).collect();
    println!(
        "{:?}",
        found
            .onsets
            .iter()
            .map(|o| *o as f64 / 22_050.0)
            .collect::<Vec<_>>()
    );
    assert_eq!(found.onsets.len(), beats.len());
    for (onset, beat) in found.onsets.iter().zip(beats) {
        assert!(onset.abs_diff(beat) < 120, "{onset} for {beat}");
    }
}

#[test]
fn the_drawing_has_the_lows_the_mids_and_the_highs() {
    for (hz, band) in [(60.0, 0), (800.0, 1), (8000.0, 2)] {
        let found = find(48_000, 2, &sine(hz, 48_000, 2.0));
        assert_eq!(found.bands.len(), 300 * 3);
        // Left and right are a quarter turn apart: 0.35 of full scale.
        let column = &found.bands[150 * 3..][..3];
        assert!((85..=95).contains(&column[band]), "{hz}: {column:?}");
        assert!(
            column.iter().enumerate().all(|(n, c)| n == band || *c < 12),
            "{hz}: {column:?}"
        );
    }
}
