//! `audio.drummachine` and `instrument.drum-machine`: measured on what
//! `oj render` writes.

use std::path::PathBuf;
use std::process::Command;

const RATE: usize = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir =
            std::env::temp_dir().join(format!("oj-drummachine-{name}-{}", std::process::id()));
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

/// A key for each drum, from the bass drum to the shaker.
const KEYS: [u8; 13] = [36, 37, 38, 39, 41, 42, 45, 46, 48, 49, 51, 54, 56];

#[test]
fn every_drum_of_both_kits_is_there_on_its_frame() {
    let scratch = Scratch::new("frame");
    for kit in 0..2 {
        for key in KEYS {
            let node = format!("audio.drummachine kit={kit}");
            let out = scratch.play(&node, &[(0.25, 0.05, key, 100)], 1.0);
            let start = at(0.25);
            let name = format!("key {key} of kit {kit}");
            assert_eq!(peak(&out[..start]), 0.0, "{name} before its hit");
            // Six squares may add up to nothing on the very first frame.
            let first = peak(&out[start..start + 3]);
            assert!(first > 0.0, "{name} is frames late");
            let whole = peak(&out);
            assert!((0.1..0.8).contains(&whole), "{name} peaks at {whole}");
            let soon = peak(&out[start..start + at(0.001)]);
            assert!(soon > 0.1 * whole, "{name} starts late: {soon} of {whole}");
        }
    }
}

#[test]
fn a_closed_hat_stops_an_open_one_and_a_drum_ends_by_itself() {
    let scratch = Scratch::new("hat");
    let node = "audio.drummachine";
    let open = scratch.play(node, &[(0.0, 0.05, 46, 100)], 0.6);
    let closed = scratch.play(node, &[(0.0, 0.05, 46, 100), (0.1, 0.05, 42, 60)], 0.6);
    let (rings, stopped) = (loudness(&open[at(0.25)..]), loudness(&closed[at(0.25)..]));
    assert!(stopped < rings - 15.0, "{rings} and {stopped} dB");
    let out = scratch.play(node, &[(0.0, 9.0, 49, 100)], 9.0);
    assert_eq!(peak(&out[at(8.0)..]), 0.0, "a crash held for long");
}

#[test]
fn a_harder_hit_is_louder_and_a_touch_of_nothing_makes_all_alike() {
    let scratch = Scratch::new("touch");
    let hit =
        |node: &str, velocity| loudness(&scratch.play(node, &[(0.0, 0.1, 36, velocity)], 0.5));
    let steps: Vec<f32> = [10, 40, 80, 127]
        .iter()
        .map(|&v| hit("audio.drummachine", v))
        .collect();
    assert!(steps.windows(2).all(|w| w[1] > w[0] + 2.0), "{steps:?}");
    let node = "instrument.drum-machine room=0 touch=0";
    assert!((hit(node, 10) - hit(node, 127)).abs() < 0.1);
}

#[test]
fn a_roll_and_every_drum_at_once_stay_whole_at_any_setting() {
    let scratch = Scratch::new("whole");
    let mut notes: Vec<_> = (0..60).map(|n| (n as f32 * 0.02, 0.01, 38, 127)).collect();
    notes.extend(KEYS.map(|key| (1.4, 0.1, key, 127)));
    for node in [
        "instrument.drum-machine",
        "audio.drummachine kit=1 drive=1 snap=1 decay=4 tune=24",
        "audio.drummachine drive=0 snap=0 decay=0.25 tune=-24",
    ] {
        let out = scratch.play(node, &notes, 3.0);
        assert!(out.iter().flatten().all(|s| s.is_finite()), "{node}");
        let most = peak(&out);
        assert!((0.2..1.2).contains(&most), "{node} peaks at {most}");
    }
}

#[test]
fn the_kits_differ_and_tune_moves_them() {
    let scratch = Scratch::new("kits");
    // How long the bass drum rings, and how fast it swings once settled.
    let kick = |node: &str| scratch.play(node, &[(0.0, 0.1, 36, 100)], 1.0);
    let ups = |out: &[[f32; 2]]| {
        out[at(0.2)..at(0.4)]
            .windows(2)
            .filter(|w| w[0][0] < 0.0 && w[1][0] >= 0.0)
            .count()
    };
    let (deep, punchy) = (kick("audio.drummachine"), kick("audio.drummachine kit=1"));
    let left = |out: &[[f32; 2]]| loudness(&out[at(0.4)..at(0.5)]);
    assert!(left(&deep) > left(&punchy) + 10.0);
    assert!((9..=11).contains(&ups(&deep)), "{} swings", ups(&deep));
    let up = kick("audio.drummachine tune=12");
    assert!((18..=22).contains(&ups(&up)), "{} swings", ups(&up));
}
