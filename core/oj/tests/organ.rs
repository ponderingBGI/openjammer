//! `audio.organ` and `instrument.organ`: measured on what `oj render` writes.

use std::path::PathBuf;
use std::process::Command;

const RATE: usize = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-organ-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    /// `node` playing `notes` (start and length in seconds, key, velocity)
    /// for `seconds`: the left and the right side as one row of pairs.
    fn play(&self, node: &str, notes: &[(f32, f32, u8, u8)], seconds: f32) -> Vec<[f32; 2]> {
        let file = self.0.join("patch.oj");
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
        std::fs::write(self.0.join("patch.oj.song"), song).unwrap();
        let path = file.display().to_string();
        let wav = self.0.join("out.wav");
        let (seconds, out) = (seconds.to_string(), wav.display().to_string());
        oj(&["render", &path, "--seconds", &seconds, "--out", &out]);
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
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn oj(args: &[&str]) {
    let ran = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .env("OJ_BLOBS", "")
        .output()
        .expect("oj runs");
    let said = String::from_utf8_lossy(&ran.stderr);
    assert!(ran.status.success(), "{args:?}: {said}");
    assert!(!said.contains("trap"), "{args:?}: {said}");
}

#[allow(clippy::disallowed_methods)]
fn loudness(samples: &[[f32; 2]]) -> f32 {
    let power: f32 = samples.iter().map(|[l, r]| l * l + r * r).sum();
    10.0 * (power / (2.0 * samples.len() as f32) + 1e-20).log10()
}

fn peak(samples: &[[f32; 2]]) -> f32 {
    samples
        .iter()
        .flatten()
        .fold(0.0, |most, s| s.abs().max(most))
}

fn at(seconds: f32) -> usize {
    (seconds * RATE as f32) as usize
}

/// Turns of a wave a second: how often it goes up through zero.
fn hz(samples: &[[f32; 2]]) -> f32 {
    let ups: Vec<f32> = samples
        .windows(2)
        .enumerate()
        .filter(|(_, w)| w[0][0] < 0.0 && w[1][0] >= 0.0)
        .map(|(i, w)| i as f32 + w[0][0] / (w[0][0] - w[1][0]))
        .collect();
    (ups.len() - 1) as f32 * RATE as f32 / (ups[ups.len() - 1] - ups[0])
}

/// One drawbar, the speaker standing still.
const ONE: &str = "audio.organ d16=0 d513=0 d4=0 d1=0 drive=0 rotary=0";

#[test]
fn a_note_starts_on_its_frame_and_leaves_silence() {
    let scratch = Scratch::new("frame");
    let out = scratch.play("audio.organ rotary=0", &[(0.25, 0.5, 60, 100)], 1.5);
    assert_eq!(peak(&out[..at(0.25)]), 0.0, "before the note");
    assert!(peak(&out[at(0.25)..at(0.253)]) > 0.1 * peak(&out), "late");
    assert_eq!(peak(&out[at(1.0)..]), 0.0, "after it");
}

#[test]
#[allow(clippy::disallowed_methods)]
fn every_key_is_in_tune_and_sounds() {
    let scratch = Scratch::new("tune");
    for key in [24u8, 36, 47, 60, 69, 84, 96, 108] {
        let out = scratch.play(ONE, &[(0.0, 1.5, key, 100)], 1.5);
        let wanted = 440.0 * 2f32.powf((key as f32 - 69.0) / 12.0);
        let off = hz(&out[at(0.2)..]) / wanted - 1.0;
        assert!(off.abs() < 0.001_7, "key {key} is off by {off}");
    }
    for key in [0u8, 127] {
        let out = scratch.play(ONE, &[(0.0, 0.5, key, 100)], 0.5);
        assert!(loudness(&out) > -40.0, "key {key} is silent");
    }
}

#[test]
fn how_hard_a_key_is_hit_does_not_count_and_the_pedal_holds_it() {
    let scratch = Scratch::new("hold");
    let node = "instrument.organ room=0";
    let soft = loudness(&scratch.play(node, &[(0.0, 1.0, 60, 5)], 1.0));
    let hard = loudness(&scratch.play(node, &[(0.0, 1.0, 60, 127)], 1.0));
    assert!((soft - hard).abs() < 0.2, "{soft} and {hard} dB");
    let short = [(0.0, 0.3, 60, 100)];
    let let_go = scratch.play(node, &short, 1.5);
    let held = scratch.play("instrument.organ room=0 pedal=1", &short, 1.5);
    assert_eq!(peak(&let_go[at(1.0)..]), 0.0);
    assert!((loudness(&held[at(1.0)..]) - hard).abs() < 3.0);
}

#[test]
fn percussion_knocks_only_when_no_other_key_is_down() {
    let scratch = Scratch::new("knock");
    let notes = [(0.0, 2.0, 60, 100), (1.0, 1.0, 62, 100)];
    // With every drawbar in, the percussion is all there is.
    let node = "audio.organ d16=0 d513=0 d8=0 d4=0 d1=0 percussion=2";
    let out = scratch.play(node, &notes, 2.0);
    let first = loudness(&out[at(0.0)..at(0.1)]);
    assert!(first > -36.0, "{first} dB");
    assert!(loudness(&out[at(0.7)..at(0.8)]) < first - 35.0, "it fades");
    assert!(
        loudness(&out[at(1.0)..at(1.1)]) < first - 35.0,
        "a second key"
    );
}

#[test]
fn a_chord_a_palm_and_a_slide_stay_whole() {
    let scratch = Scratch::new("many");
    let chord = [48, 60, 64, 67, 71].map(|key| (0.0, 2.0, key, 100));
    for node in [
        "instrument.organ",
        "instrument.organ tone=1",
        "audio.organ tone=1 drive=0",
        "audio.organ tone=1 drive=1 rotor=1 vibrato=1",
    ] {
        let most = peak(&scratch.play(node, &chord, 2.0));
        assert!((0.15..1.0).contains(&most), "{node} peaks at {most}");
    }
    let slide: Vec<_> = (0..200)
        .map(|n| (n as f32 * 0.01, 0.03, 30 + (n % 70) as u8, 100))
        .collect();
    let node = "audio.organ tone=1 percussion=1 vibrato=1 rotor=1 click=1";
    let out = scratch.play(node, &slide, 3.0);
    assert!(out.iter().flatten().all(|s| s.is_finite()));
    assert!(peak(&out) < 1.0);
    assert_eq!(peak(&out[at(2.5)..]), 0.0, "no key is stuck");
}

#[test]
fn the_speaker_turns_in_stereo_and_standing_still_it_does_not() {
    let scratch = Scratch::new("turn");
    let note = [(0.0, 2.0, 60, 100)];
    let apart = |node: &str| {
        let out = scratch.play(node, &note, 2.0);
        let sides: Vec<_> = out.iter().map(|[l, r]| [l - r, 0.0]).collect();
        loudness(&sides) - loudness(&out)
    };
    assert!(apart("audio.organ rotor=1") > -20.0);
    assert!(apart("audio.organ rotary=0") < -100.0);
}
