//! A song played at another tempo in its own key.
#![allow(clippy::disallowed_methods)]

mod rig;

use oj_player::{Finder, Grid};
use oj_transport::Command;
use rig::tune::{Song, BREAK, ROCK};
use rig::{Rig, RATE, SONG};
use std::f64::consts::TAU;

const FULL: f64 = RATE as f64;

/// Clicks on every beat of 120 BPM, each unlike the others.
fn clicks(seconds: usize) -> (Vec<f32>, Vec<u32>) {
    let mut song = vec![0.0; seconds * RATE as usize * 2];
    let every = RATE as usize / 2;
    let onsets = (0..seconds * 2).map(|n| (n * every) as u32);
    for onset in onsets.clone() {
        let hz = 700.0 + (onset / every as u32 % 7) as f64 * 130.0;
        for n in 0..1500 {
            let t = n as f64 / FULL;
            let s = (0.7 * (-t * 180.0).exp() * (TAU * hz * t).cos()) as f32;
            song[(onset as usize + n) * 2] = s;
            song[(onset as usize + n) * 2 + 1] = -s;
        }
    }
    (song, onsets.collect())
}

/// How far off each click is from the beat it should be on, in ms.
fn late(heard: &[[f32; 2]], song: &[f32], onsets: &[u32], bpm: f64) -> Vec<f64> {
    let every = 60.0 / bpm * FULL;
    let song = song.as_chunks::<2>().0;
    let mut late = Vec::new();
    for (beat, onset) in onsets.iter().enumerate().skip(1) {
        let click = &song[*onset as usize..*onset as usize + 1400];
        let at = (beat as f64 * every).round() as usize;
        if at + 4000 > heard.len() {
            break;
        }
        // To the sample: there is a place where all of it is as it was.
        let found = (at.saturating_sub(700)..at + 700).find(|at| &heard[*at..*at + 1400] == click);
        let found = found.unwrap_or_else(|| panic!("click {beat} is not whole"));
        late.push((found as f64 - beat as f64 * every) / FULL * 1000.0);
    }
    late
}

#[test]
fn every_click_is_whole_and_on_the_beat() {
    let (song, onsets) = clicks(30);
    for bpm in [126.0, 113.0, 121.0, 132.0] {
        let mut rig = Rig::new(bpm, "start=0");
        rig.song_with(
            SONG,
            RATE,
            2,
            &song,
            Grid {
                bpm: 120.0,
                first: 0.0,
            },
            onsets.clone(),
        );
        rig.ask(Command::Play);
        rig.fire("press", 1.0);
        rig.seconds(24.0);
        let late = late(&rig.heard, &song, &onsets, bpm as f64);
        let worst = late.iter().fold(0.0f64, |a, b| a.max(b.abs()));
        println!(
            "{bpm}: {} clicks, at most {worst:.2} ms from the beat",
            late.len()
        );
        assert!(late.len() > 38 && worst < 1.5, "{bpm}: {late:?}");
    }
}

/// The loudness of each 5 ms of one channel, and its pitch in cents from `hz`.
fn tone(heard: &[[f32; 2]], hz: f64) -> (f64, f64, f64) {
    let whole = |run: &[[f32; 2]]| {
        let (mut re, mut im) = (0.0, 0.0);
        for (n, frame) in run.iter().enumerate() {
            let (sin, cos) = (TAU * hz * n as f64 / FULL).sin_cos();
            re += frame[0] as f64 * cos;
            im -= frame[0] as f64 * sin;
        }
        (re, im)
    };
    // The turn from one tenth of a second to the next is the pitch.
    let long = RATE as usize / 10;
    let phases: Vec<f64> = heard
        .chunks_exact(long)
        .map(|run| {
            let (re, im) = whole(run);
            im.atan2(re)
        })
        .collect();
    let by = TAU * hz * long as f64 / FULL;
    let turn = |x: f64| (x + by + std::f64::consts::PI).rem_euclid(TAU) - std::f64::consts::PI;
    // The phase is counted from the start of each run.
    let turns = phases.windows(2).map(|w| turn(w[1] - w[0] - by * 2.0));
    let off = turns.sum::<f64>() / (phases.len() - 1) as f64 / TAU / 0.1;
    // Over whole turns of it, the level is steady.
    let period = (FULL / hz * 3.0).round() as usize;
    let levels = heard.windows(period).step_by(97).map(|run| {
        let sum: f64 = run.iter().map(|f| (f[0] as f64).powi(2)).sum();
        (sum / period as f64).sqrt()
    });
    let (low, high) = levels.fold((f64::MAX, 0.0f64), |(l, h), x| (l.min(x), h.max(x)));
    (1200.0 * ((hz + off) / hz).log2(), low, high)
}

#[test]
fn a_tone_keeps_its_pitch_and_its_level() {
    for (hz, rate) in [(440.0, RATE), (440.0, 44_100), (55.0, RATE)] {
        let song = rig::sine(hz, rate, 20.0);
        for speed in [1.05, 0.94, 1.12, 1.01, 1.3, 0.7, 2.0, 0.5] {
            let mut rig = Rig::new(120.0, &format!("speed={speed}"));
            rig.song(SONG, rate, 2, &song, Grid::default());
            rig.fire("press", 1.0);
            rig.seconds(8.0);
            let (cents, low, high) = tone(&rig.heard[4800..], hz);
            let dip = 20.0 * (low / (0.5 / 2f64.sqrt())).log10();
            let rise = 20.0 * (high / (0.5 / 2f64.sqrt())).log10();
            println!(
                "{hz} Hz from {rate} at {speed}: {cents:+.3} cents, {dip:.2} to {rise:+.2} dB"
            );
            assert!(cents.abs() < 1.0 && dip > -1.0 && rise < 1.0);
        }
    }
}

/// How far `heard` at `at` is off what the song has at `onset`, in ms.
fn off(heard: &[[f32; 2]], song: &[f32], onset: usize, at: f64) -> f64 {
    let long = 1000;
    let attack = &song[onset - 60..onset - 60 + long];
    let (at, mut best) = (at as usize - 60, (f32::MIN, 0));
    for shift in 0..1400 {
        let run = &heard[at + shift - 700..][..long];
        let pairs = run.iter().zip(attack);
        let (both, own) = pairs.fold((0.0, 0.0), |(b, o), (h, s)| (b + h[0] * s, o + h[0] * h[0]));
        let alike = both / (own + 1e-6).sqrt();
        if alike > best.0 {
            best = (alike, shift);
        }
    }
    (best.1 as f64 - 700.0) / FULL * 1000.0
}

#[test]
fn a_loop_stays_on_the_beat_for_ten_minutes_and_is_whole_again_at_its_own_tempo() {
    let (song, onsets) = clicks(8);
    let mut rig = Rig::new(126.0, "start=0 repeat=1");
    let grid = Grid {
        bpm: 120.0,
        first: 0.0,
    };
    rig.song_with(SONG, RATE, 2, &song, grid, onsets.clone());
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    // 1248 beats at 126 are whole turns of the loop, and nearly ten minutes.
    let turns = (1248.0f64 / 126.0 * 60.0 * FULL).round() as usize;
    rig.run(turns);
    rig.heard.clear();
    rig.seconds(7.5);
    let late = late(&rig.heard, &song, &onsets, 126.0);
    println!("after ten minutes: {late:.2?} ms");
    assert!(late.len() > 12 && late.iter().all(|late| late.abs() < 1.5));

    // Back at its own tempo: once it is spliced to its beat nothing is
    // touched any more.
    rig.tempo(120.0);
    rig.seconds(2.0);
    rig.heard.clear();
    rig.seconds(4.0);
    let song = song.as_chunks::<2>().0;
    let round: Vec<[f32; 2]> = song.iter().chain(song).copied().collect();
    let found = round
        .windows(192_000)
        .any(|run| run == &rig.heard[..192_000]);
    assert!(found, "it is not the song's own sound");
}

#[test]
fn the_beats_of_a_song_come_on_their_time() {
    for (name, drums, bpm) in [
        ("house", Song::default().drums, 124.0),
        ("rock", ROCK, 96.0),
        ("break", BREAK, 172.0),
    ] {
        let song = Song {
            drums,
            bpm,
            rate: RATE,
            seconds: 40.0,
            ..Song::default()
        }
        .make();
        let mut finder = Finder::new(RATE, 1);
        finder.push(&song);
        let found = finder.finish();
        for by in [1.03, 0.92, 1.15, 1.4] {
            let mut rig = Rig::new((bpm * by) as f32, "start=0");
            let grid = Grid { bpm, first: 0.0 };
            rig.song_with(SONG, RATE, 1, &song, grid, found.onsets.clone());
            rig.ask(Command::Play);
            rig.fire("press", 1.0);
            rig.seconds(24.0);
            let onsets = found
                .onsets
                .iter()
                .map(|o| *o as usize)
                .filter(|o| *o > 2000);
            let onsets = onsets.filter(|o| *o as f64 / by + 3000.0 < rig.heard.len() as f64);
            let mut late: Vec<f64> = onsets
                .map(|o| off(&rig.heard, &song, o, o as f64 / by).abs())
                .collect();
            late.sort_by(f64::total_cmp);
            let part = |x: f64| late[((late.len() - 1) as f64 * x) as usize];
            println!(
                "{name} at {by}: {} attacks, ms off: half {:.2}, nine of ten {:.2}, all {:.2}",
                late.len(),
                part(0.5),
                part(0.9),
                part(1.0)
            );
            assert!(part(0.5) < 0.75 && part(0.9) < 1.5, "{name} at {by}");
        }
    }
}

#[test]
fn a_block_takes_little_time() {
    let tune = Song {
        rate: 96_000,
        seconds: 40.0,
        ..Song::default()
    }
    .make();
    let song: Vec<f32> = tune.iter().flat_map(|s| [*s, -*s * 0.7]).collect();
    let mut finder = Finder::new(96_000, 2);
    finder.push(&song);
    let onsets = finder.finish().onsets;
    for block in [64, 128] {
        for (what, inputs, tempo) in [
            ("as it is", "", 120.0),
            ("in its key", "", 131.0),
            ("in its key, a half faster", "", 175.0),
            ("in its key, twice as fast", "follow=0 speed=2", 120.0),
            ("faster and higher", "keylock=0", 131.0),
        ] {
            let mut rig = Rig::new(tempo, &format!("start=0 {inputs}"));
            rig.block = block;
            rig.song_with(
                SONG,
                96_000,
                2,
                &song,
                Grid {
                    bpm: 120.0,
                    first: 0.0,
                },
                onsets.clone(),
            );
            rig.ask(Command::Play);
            rig.fire("press", 1.0);
            rig.seconds(15.0);
            let (worst, spent) = rig.took();
            println!(
                "{what}, blocks of {block}: worst {worst:?}, {:.2} % of the time",
                spent.as_secs_f64() / 15.0 * 100.0
            );
        }
    }
}
