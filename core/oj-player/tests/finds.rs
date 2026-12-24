//! What is found in songs made here, of which the beat is known.
#![allow(clippy::disallowed_methods)]

mod rig;

use oj_player::{Finder, Found};
use rig::tune::{Song, AMEN, BREAK, HALF, HOP, HOUSE, ROCK};
use rig::{noise, sine};
use std::f64::consts::TAU;

impl Song {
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
            "open hats between the beats",
            Song {
                bpm: 124.0,
                open: true,
                first: 0.03,
                ..song()
            },
        ),
        (
            "a bass between the beats",
            Song {
                bpm: 118.0,
                bass: "..x...x...x...x.",
                first: 0.05,
                ..song()
            },
        ),
        (
            "a bass of its own, with parts",
            Song {
                bpm: 126.0,
                bass: "x..x..x...x..x..",
                open: true,
                parts: true,
                seconds: 180.0,
                ..song()
            },
        ),
        (
            "breakbeat",
            Song {
                bpm: 136.0,
                drums: AMEN,
                first: 0.3,
                parts: true,
                loose: 0.003,
                ..song()
            },
        ),
        (
            "a beat before the first downbeat",
            Song {
                bpm: 104.0,
                drums: ROCK,
                first: 1.0,
                pickup: 4,
                ..song()
            },
        ),
        (
            "house after an intro of chords",
            Song {
                bpm: 121.0,
                intro: 7,
                bass: "..x...x...x...x.",
                first: 0.6,
                ..song()
            },
        ),
        (
            "half time",
            Song {
                bpm: 140.0,
                drums: HALF,
                parts: true,
                first: 0.02,
                ..song()
            },
        ),
        (
            "one chord, and a bass between the beats",
            Song {
                bpm: 118.0,
                first: 0.7,
                bass: "..x...x...x...x.",
                open: true,
                parts: true,
                still: true,
                seconds: 180.0,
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
fn hits_are_the_attacks_with_the_strongest_first() {
    // A knock every half second, each as loud as its place here says.
    let loud = [0.2f32, 0.9, 0.05, 0.5];
    let mut samples = vec![0.0f32; 96_000];
    for (n, loud) in loud.iter().enumerate() {
        for i in 0..4_800 {
            let t = i as f32 / 48_000.0;
            samples[n * 24_000 + 2_400 + i] = loud * (-40.0 * t).exp() * (1_257.0 * t).sin();
        }
    }
    let found = find(48_000, 1, &samples);
    let order: Vec<u32> = found.hits.iter().map(|hit| hit / 24_000).collect();
    println!("{:?} {:?}", found.hits, found.onsets);
    assert_eq!(order[0], 1);
    let mut sorted = found.hits.clone();
    sorted.sort();
    assert_eq!(sorted, found.onsets);
    let lines = found.lines(&[0; 32]);
    assert!(
        lines[1].starts_with(&format!("hits {} ", found.hits[0])),
        "{}",
        lines[1]
    );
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

#[test]
fn a_hit_under_which_another_still_rings_is_put_where_it_begins() {
    // A kick on each beat of 100 bpm and a hat between them.
    let hat = |t: f64, hz: f64, fade: f64| 0.4 * (-t * fade).exp() * (TAU * hz * t).sin();
    for (deep, rings, hz, fade) in [
        (55.0, 6.0, 880.0, 40.0),
        (55.0, 12.0, 880.0, 40.0),
        (60.0, 25.0, 880.0, 60.0),
        (48.0, 3.0, 880.0, 25.0),
        (60.0, 8.0, 880.0, 90.0),
        (90.0, 8.0, 3_000.0, 60.0),
        (55.0, 6.0, 7_000.0, 80.0),
    ] {
        let samples: Vec<f32> = (0..460_800)
            .map(|at| {
                let (kick, off) = (at % 28_800, (at + 14_400) % 28_800);
                let kick = kick as f64 / 48_000.0;
                let low = 0.8 * (-kick * rings).exp() * (TAU * deep * kick).sin();
                (low + if at < 14_400 {
                    0.0
                } else {
                    hat(off as f64 / 48_000.0, hz, fade)
                }) as f32
            })
            .collect();
        let found = find(48_000, 1, &samples);
        let off: Vec<i64> = found
            .onsets
            .iter()
            .map(|onset| (*onset as i64 + 7_200) % 14_400 - 7_200)
            .collect();
        println!("{deep} Hz ringing {rings}, {hz} Hz {fade}: {off:?}");
        assert_eq!(off.len(), 32);
        assert!(off.iter().all(|off| off.abs() <= 120), "{off:?}");
    }
}
