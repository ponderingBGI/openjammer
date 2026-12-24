//! `audio.synth` and the finished sounds made of it (`instrument.synth*`):
//! measured on what `oj render` writes.

// Only what a test measures with: no sound is made here.
#![allow(clippy::disallowed_methods)]

use std::path::PathBuf;
use std::process::Command;

const RATE: usize = 48_000;

const SOUNDS: [&str; 7] = [
    "synth",
    "synth-bass",
    "synth-brass",
    "synth-lead",
    "synth-pad",
    "synth-pluck",
    "synth-strings",
];

/// A bare sound: one steady wave, whatever the velocity.
const BARE: &str = "audio.synth cutoff=20000 follow=0 sweep=0 touch=0 sustain=1";

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `node` playing `notes` (start and length in seconds, key, velocity) for
/// `seconds`: the left and the right side.
fn play(node: &str, notes: &[(f32, f32, u8, u8)], seconds: f32) -> Vec<[f32; 2]> {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("oj-synth-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let scratch = Scratch(dir);
    let file = scratch.0.join("patch.oj");
    std::fs::write(
        &file,
        format!(
            "node transport ctl.transport bpm=60 autoplay=1\nnode t timeline.track\n\
             node it {node}\nnode out audio.out\n\
             wire transport.beat -> t.clock\nwire t.notes -> it.notes\n\
             wire it.audio -> out.audio\n"
        ),
    )
    .unwrap();
    let ticks = |s: f32| (s * 960.0) as u32;
    let end = ticks(seconds);
    let mut song = format!(
        "node song song ppq=960\nnode t track name=\"T\" order=0\n\
         node m midi name=\"m\" len={end}\n\
         node c clip track=\"t\" source=\"m\" at=0 len={end} start=0\n"
    );
    for (n, &(at, len, key, velocity)) in notes.iter().enumerate() {
        song += &format!(
            "node m.n{n} note of=\"m\" at={} len={} key={key} vel={velocity}\n",
            ticks(at),
            ticks(len)
        );
    }
    std::fs::write(scratch.0.join("patch.oj.song"), song).unwrap();
    let wav = scratch.0.join("out.wav");
    let ran = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["render", &file.display().to_string()])
        .args(["--seconds", &seconds.to_string()])
        .args(["--out", &wav.display().to_string()])
        .env("OJ_STORE", "")
        .env("OJ_BLOBS", "")
        .output()
        .expect("oj runs");
    let said = String::from_utf8_lossy(&ran.stderr);
    assert!(
        ran.status.success() && !said.contains("trap"),
        "{node}: {said}"
    );
    let bytes = std::fs::read(&wav).unwrap();
    bytes[44..]
        .as_chunks::<8>()
        .0
        .iter()
        .map(|b| {
            let side = |at: usize| f32::from_le_bytes(b[at..at + 4].try_into().unwrap());
            [side(0), side(4)]
        })
        .collect()
}

fn at(seconds: f32) -> usize {
    (seconds * RATE as f32) as usize
}

fn peak(samples: &[[f32; 2]]) -> f32 {
    samples
        .iter()
        .flatten()
        .fold(0.0, |most, s| s.abs().max(most))
}

fn loudness(samples: &[[f32; 2]]) -> f32 {
    let power: f32 = samples.iter().map(|[l, r]| l * l + r * r).sum();
    10.0 * (power / (2.0 * samples.len() as f32) + 1e-20).log10()
}

/// How loud `hz` is in the left side, in dB (a Hann window squared, so that
/// what is far from it does not leak in).
fn tone(samples: &[[f32; 2]], hz: f64) -> f64 {
    let (mut re, mut im, mut sum) = (0.0f64, 0.0f64, 0.0f64);
    let turn = std::f64::consts::TAU;
    for (i, [x, _]) in samples.iter().enumerate() {
        let hann = 0.5 - 0.5 * (turn * i as f64 / samples.len() as f64).cos();
        let window = hann * hann;
        let angle = turn * hz * i as f64 / RATE as f64;
        re += *x as f64 * window * angle.cos();
        im += *x as f64 * window * angle.sin();
        sum += window;
    }
    20.0 * ((re * re + im * im).sqrt() * 2.0 / sum + 1e-12).log10()
}

fn hz(key: u8) -> f64 {
    440.0 * ((key as f64 - 69.0) / 12.0).exp2()
}

/// Run `each` on every one of the finished sounds, a few at a time.
fn every_sound(each: impl Fn(&str) + Sync) {
    std::thread::scope(|scope| {
        for name in SOUNDS {
            let each = &each;
            scope.spawn(move || each(name));
        }
    });
}

#[test]
fn every_sound_begins_on_time_is_as_loud_as_the_others_and_ends() {
    every_sound(|name| {
        let node = format!("instrument.{name}");
        let key = if name == "synth-bass" { 40 } else { 60 };
        let out = play(&node, &[(0.5, 1.5, key, 100)], 7.0);
        assert_eq!(peak(&out[..at(0.499)]), 0.0, "{name} before the note");
        let soon = match name {
            "synth-pad" | "synth-strings" => 0.05,
            "synth-brass" => 0.008,
            _ => 0.003,
        };
        let whole = peak(&out);
        let start = peak(&out[at(0.5)..at(0.5 + soon)]);
        assert!(
            start > whole * 0.1,
            "{name} starts late: {start} of {whole}"
        );
        assert!((0.08..0.4).contains(&whole), "{name} peaks at {whole}");
        let end = loudness(&out[at(6.5)..]);
        assert!(end < -60.0, "{name} does not end: {end} dB");
        let chord: Vec<_> = [48, 55, 60, 64, 71]
            .iter()
            .map(|&key| (0.0, 1.5, key, 127))
            .collect();
        let most = peak(&play(&node, &chord, 2.0));
        assert!(most < 1.0, "{name}: a hard chord peaks at {most}");
    });
}

#[test]
fn every_sound_answers_the_touch_the_tone_and_the_release() {
    every_sound(|name| {
        let hit = |set: &str, velocity| {
            play(
                &format!("instrument.{name} room=0 {set}"),
                &[(0.0, 0.8, 48, velocity)],
                1.6,
            )
        };
        let steps = [20, 60, 100, 127].map(|v| loudness(&hit("", v)[..at(0.8)]));
        assert!(
            steps.windows(2).all(|w| w[1] > w[0] + 1.0),
            "{name} {steps:?}"
        );
        // The 24th partial, at 3 kHz, against the first.
        let bright = |out: &[[f32; 2]]| {
            let some = &out[at(0.02)..at(0.3)];
            tone(some, 24.0 * hz(48)) - tone(some, hz(48))
        };
        let [dark, plain, open] = ["tone=-1", "", "tone=1"].map(|set| bright(&hit(set, 100)));
        assert!(
            dark + 10.0 < plain && plain + 1.0 < open,
            "{name}: {dark} {plain} {open} dB"
        );
        let [short, long] =
            ["release=0.3", "release=8"].map(|set| loudness(&hit(set, 100)[at(1.2)..at(1.4)]));
        assert!(short + 6.0 < long, "{name}: {short} and {long} dB");
    });
}

#[test]
fn a_wave_is_in_tune_and_nothing_folds_back() {
    for wave in [0, 1, 2, 3] {
        let node = format!("{BARE} wave={wave} resonance=0");
        let out = play(&node, &[(0.0, 1.6, 96, 100)], 1.6);
        let some = &out[at(0.3)..at(1.5)];
        let note = tone(some, hz(96));
        let off = [-3.0f64, 3.0].map(|cents| tone(some, hz(96) * (cents / 1200.0).exp2()));
        assert!(note > off[0] && note > off[1], "{wave}: {note} {off:?}");
        // Where the partials above half the sample rate would fold to, as far
        // up as anyone hears.
        for partial in 12..23 {
            let folds = (RATE as f64 - partial as f64 * hz(96)).abs();
            let there = tone(some, folds) - note;
            assert!(
                folds > 20_000.0 || there < -70.0,
                "{wave}: {there} dB at {folds} Hz"
            );
        }
    }
}

#[test]
fn one_voice_glides_goes_back_and_never_stops_between_keys() {
    let node = format!("{BARE} wave=0 mono=1 glide=0.05");
    let notes = [(0.0, 1.8, 60, 100), (0.6, 0.6, 72, 100)];
    let out = play(&node, &notes, 1.8);
    let heard = |from: f32, key| tone(&out[at(from)..at(from + 0.4)], hz(key));
    assert!(heard(0.1, 60) > heard(0.1, 72) + 60.0);
    assert!(heard(0.75, 72) > heard(0.75, 60) + 60.0);
    assert!(heard(1.35, 60) > heard(1.35, 72) + 60.0);
    let steady = |from: f32| loudness(&out[at(from)..at(from + 0.05)]);
    for from in [0.58, 0.62, 1.18, 1.22] {
        assert!((steady(from) - steady(0.3)).abs() < 1.0, "a gap at {from}");
    }
}

#[test]
fn a_crowd_steals_with_no_click_and_silence_is_silent() {
    // Sines: whatever is far above them is a click.
    let node = format!("{BARE} wave=0 release=1 attack=0.005 level=0.05");
    let notes: Vec<_> = (0..40)
        .map(|n| (0.1 + n as f32 * 0.05, 3.0, 40 + n, 100))
        .collect();
    let out = play(&node, &notes, 8.0);
    let high: Vec<[f32; 2]> = out
        .windows(7)
        .map(|w| {
            // Six differences leave next to nothing below 1 kHz.
            let d = [1.0, -6.0, 15.0, -20.0, 15.0, -6.0, 1.0];
            let sum = |side: usize| w.iter().zip(d).map(|(x, d)| x[side] * d).sum::<f32>();
            [sum(0) / 64.0, 0.0]
        })
        .collect();
    let stolen = peak(&high[at(1.0)..at(2.2)]);
    let begun = peak(&high[at(0.09)..at(0.8)]);
    assert!(stolen < begun.max(1e-5) * 2.0, "{stolen} against {begun}");
    assert_eq!(peak(&out[at(7.8)..]), 0.0, "silence");
}

#[test]
fn the_wildest_settings_stay_whole() {
    let notes: Vec<_> = (0..30u8)
        .map(|n| (n as f32 * 0.03, 0.1, n.wrapping_mul(37) % 128, 127))
        .collect();
    for set in [
        "wave=3 unison=7 detune=100 second=1 interval=24 sub=1 noise=1 resonance=1 drive=1 sweep=8",
        "wave=2.5 width=0.05 resonance=1 drive=0 cutoff=20000 wobble=4 rate=20 vibrato=100 transpose=48",
        "wave=2 mono=1 glide=1 resonance=1 cutoff=20 sweep=-8 transpose=-48 attack=0.001 release=0.005",
    ] {
        let out = play(&format!("audio.synth level=0.3 {set}"), &notes, 1.5);
        assert!(out.iter().flatten().all(|s| s.is_finite()), "{set}");
        assert!(peak(&out) < 12.0, "{set}: {}", peak(&out));
    }
}
