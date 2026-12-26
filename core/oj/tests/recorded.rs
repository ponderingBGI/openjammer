//! The recorded instruments that ship (`kinds/instrument.*`), and
//! `audio.multisample`, which plays them: measured on what `oj render` writes.

use std::path::{Path, PathBuf};
use std::process::Command;

const RATE: usize = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-recorded-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    /// `node` playing `notes` (start and length in seconds, key, velocity)
    /// for `seconds`: the left and the right side as one row of pairs.
    /// `sound` is a file for its input of that name.
    fn play(
        &self,
        node: &str,
        notes: &[(f32, f32, u8, u8)],
        seconds: f32,
        sound: Option<&Path>,
    ) -> Vec<[f32; 2]> {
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
        if let Some(sound) = sound {
            oj(&[
                "blob",
                "add",
                &path,
                &sound.display().to_string(),
                "it.sound",
            ]);
        }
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

fn core() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

/// Every recorded instrument that ships, with the file of its sound.
fn instruments() -> Vec<(String, PathBuf)> {
    let mut all = Vec::new();
    for kind in std::fs::read_dir(core().join("kinds")).unwrap() {
        let kind = kind.unwrap();
        let name = kind.file_name().into_string().unwrap();
        if name.starts_with("instrument.") {
            let patch = std::fs::read_to_string(kind.path().join("patch.oj")).unwrap();
            // The synths, the organ and the drum machine are worked out, not
            // recorded: they have tests of their own.
            if let Some(hash) = patch.split("sound=blob:").nth(1) {
                all.push((name, core().join("sounds").join(&hash[..64])));
            }
        }
    }
    all.sort();
    all
}

fn sound_of(kind: &str) -> PathBuf {
    instruments()
        .into_iter()
        .find(|(name, _)| name == kind)
        .expect("it ships")
        .1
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

/// Whether a note is held for as long as its key is down.
fn sustains(kind: &str) -> bool {
    [
        "strings",
        "violin",
        "brass",
        "trumpet",
        "french-horn",
        "flute",
        "oboe",
        "clarinet",
        "saxophone",
        "pipe-organ",
        "harmonica",
    ]
    .iter()
    .any(|name| kind == format!("instrument.{name}"))
}

#[test]
fn every_instrument_that_ships_plays_at_once_and_as_loud_as_the_others() {
    let all = instruments();
    assert!(all.len() >= 30, "{}", all.len());
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for worker in 0..4 {
            let (all, next) = (&all, &next);
            scope.spawn(move || {
                let scratch = Scratch::new(&format!("each{worker}"));
                while let Some((kind, _)) =
                    all.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
                {
                    let key = match kind.as_str() {
                        "instrument.drums" | "instrument.brushes" => 38,
                        "instrument.bass" | "instrument.double-bass" => 40,
                        "instrument.glockenspiel" => 84,
                        "instrument.tubular-bells" => 69,
                        _ => 64,
                    };
                    let out = scratch.play(kind, &[(0.5, 8.0, key, 100)], 10.0, None);
                    assert_eq!(peak(&out[..at(0.499)]), 0.0, "{kind} before the note");
                    let soon = if kind == "instrument.strings" {
                        0.06
                    } else {
                        0.012
                    };
                    let start = peak(&out[at(0.5)..at(0.5 + soon)]);
                    let whole = peak(&out);
                    assert!(
                        start > whole * 0.05,
                        "{kind} starts late: {start} of {whole}"
                    );
                    assert!((0.05..0.9).contains(&whole), "{kind} peaks at {whole}");
                    if sustains(kind) {
                        let (early, late) = (
                            loudness(&out[at(1.0)..at(2.0)]),
                            loudness(&out[at(7.0)..at(8.0)]),
                        );
                        assert!((-30.0..-16.0).contains(&early), "{kind} {early} dB");
                        assert!((early - late).abs() < 5.0, "{kind} {early} then {late} dB");
                    }
                }
            });
        }
    });
}

#[test]
fn a_key_let_go_ends_its_note_and_the_pedal_holds_it() {
    let scratch = Scratch::new("pedal");
    let notes = [(0.0, 0.5, 60, 100)];
    let short = scratch.play("instrument.piano room=0", &notes, 3.0, None);
    let held = scratch.play("instrument.piano room=0 pedal=1", &notes, 3.0, None);
    let (short, held) = (loudness(&short[at(2.0)..]), loudness(&held[at(2.0)..]));
    assert!(held > -55.0, "the pedal holds it: {held} dB");
    assert!(short < held - 25.0, "let go: {short} dB, held {held} dB");
}

#[test]
fn the_modulation_wheel_is_heard_on_every_instrument_with_a_pitch() {
    let mut with = Vec::new();
    for kind in std::fs::read_dir(core().join("kinds")).unwrap() {
        let kind = kind.unwrap();
        let name = kind.file_name().into_string().unwrap();
        if name.starts_with("instrument.") {
            let ports = std::fs::read_to_string(kind.path().join("kind.oj")).unwrap();
            // Drums have no pitch that a vibrato would suit.
            let drums = name.contains("drum") || name == "instrument.brushes";
            assert_eq!(ports.contains("in  wheel "), !drums, "{name}");
            with.push(name);
        }
    }
    assert!(with.len() >= 37, "{}", with.len());
    let scratch = Scratch::new("wheel");
    // One of each way to make a sound: a recording, a synth and the organ.
    for kind in ["instrument.strings", "instrument.synth", "instrument.organ"] {
        let play = |sets: &str| {
            let node = format!("{kind} {sets}");
            scratch.play(&node, &[(0.0, 1.5, 60, 100)], 1.5, None)
        };
        let (still, moved) = (play(""), play("wheel=1"));
        let apart: Vec<[f32; 2]> = still
            .iter()
            .zip(&moved)
            .map(|(a, b)| [a[0] - b[0], a[1] - b[1]])
            .collect();
        let half = at(0.75);
        let (sound, change) = (loudness(&still[half..]), loudness(&apart[half..]));
        assert!(
            change > sound - 12.0,
            "{kind}: {change} dB beside {sound} dB"
        );
        assert!((loudness(&moved[half..]) - sound).abs() < 3.0, "{kind}");
    }
}

#[test]
fn a_harder_hit_is_louder_and_a_touch_of_nothing_makes_all_alike() {
    let scratch = Scratch::new("touch");
    let hit = |node: &str, velocity| {
        loudness(&scratch.play(node, &[(0.0, 1.0, 60, velocity)], 1.0, None))
    };
    let steps: Vec<f32> = [10, 40, 80, 127]
        .iter()
        .map(|&v| hit("instrument.piano room=0", v))
        .collect();
    assert!(steps.windows(2).all(|w| w[1] > w[0] + 2.0), "{steps:?}");
    let alike =
        hit("instrument.piano room=0 touch=0", 10) - hit("instrument.piano room=0 touch=0", 127);
    assert!(alike.abs() < 0.1, "{alike} dB apart");
}

#[test]
fn a_crowd_of_notes_stays_whole() {
    let scratch = Scratch::new("crowd");
    // Ninety notes under the pedal, twenty-six more than there are voices.
    let notes: Vec<_> = (0..90)
        .map(|n| (n as f32 * 0.02, 0.05, 30 + (n * 7 % 60) as u8, 90))
        .collect();
    let out = scratch.play("instrument.piano pedal=1 level=0.3", &notes, 4.0, None);
    assert!(out.iter().flatten().all(|s| s.is_finite()));
    assert!(loudness(&out[at(1.9)..at(2.9)]) > -40.0);
}

#[test]
fn a_note_that_has_ended_takes_no_room_from_one_that_sounds() {
    let scratch = Scratch::new("ended");
    // As many as there are voices, over long before the last two: a soft one
    // and a loud one, which are heard as if they were alone.
    let last = [(6.0, 1.0, 60, 20), (6.1, 1.0, 72, 120)];
    let mut notes: Vec<_> = (0..64)
        .map(|n| (n as f32 * 0.02, 0.05, 40 + (n % 20) as u8, 110))
        .collect();
    notes.extend(last);
    let kind = "instrument.marimba room=0";
    let after = scratch.play(kind, &notes, 8.0, None);
    let alone = scratch.play(kind, &last, 8.0, None);
    assert!(peak(&alone[at(6.0)..]) > 0.01);
    let off = after[at(6.0)..].iter().zip(&alone[at(6.0)..]);
    let off = off.map(|(a, b)| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()));
    assert!(off.fold(0.0, f32::max) < 1.0e-4);
}

#[test]
fn a_key_that_goes_up_after_its_recording_ended_is_heard() {
    let scratch = Scratch::new("key-up");
    // The highest keys of the piano ring for less than three seconds.
    for (kind, up) in [
        ("instrument.piano room=0", 5.0),
        ("instrument.piano room=0 pedal=1", 9.0),
    ] {
        let out = scratch.play(kind, &[(0.0, 5.0, 100, 100)], 6.0, None);
        assert!(
            peak(&out[at(4.0)..at(4.9)]) < 1.0e-4,
            "its recording is over"
        );
        let heard = peak(&out[at(5.0)..]);
        assert_eq!(heard > 1.0e-3, up < 6.0, "{kind}: {heard}");
    }
}

#[test]
fn a_sound_that_is_missing_cut_or_wrong_does_no_harm() {
    let scratch = Scratch::new("bad");
    let notes: Vec<_> = (0..40)
        .map(|n| (n as f32 * 0.02, 0.5, 40 + n, 100))
        .collect();
    let node = "audio.multisample";
    assert_eq!(
        peak(&scratch.play(node, &notes, 1.0, None)),
        0.0,
        "no sound"
    );
    let good = std::fs::read(sound_of("instrument.harmonica")).unwrap();
    let noise = |seed: u32, n: usize| {
        let mut x = seed;
        (0..n)
            .map(|_| {
                x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (x >> 24) as u8
            })
            .collect::<Vec<u8>>()
    };
    let mut cases = vec![
        ("no head", good[..40].to_vec()),
        ("half", good[..good.len() / 2].to_vec()),
        ("other", noise(1, 50_000)),
    ];
    // Zones and samples that say anything at all, over sound that is there.
    for seed in 2..8 {
        let mut wild = good.clone();
        let tables = 48..2_000;
        for (byte, wrong) in wild[tables.clone()]
            .iter_mut()
            .zip(noise(seed, tables.len()))
        {
            if wrong & 7 < seed as u8 {
                *byte = wrong;
            }
        }
        cases.push(("wild", wild));
    }
    for (name, bytes) in cases {
        let file = scratch.0.join("sound");
        std::fs::write(&file, bytes).unwrap();
        let out = scratch.play(node, &notes, 1.0, Some(&file));
        assert!(out.iter().flatten().all(|s| s.is_finite()), "{name}");
    }
}

#[test]
fn no_key_is_silent_and_one_outside_the_instrument_is_in_tune() {
    let scratch = Scratch::new("keys");
    let hit = scratch.play(
        "instrument.drums room=0",
        &[(0.0, 0.5, 120, 100)],
        0.5,
        None,
    );
    assert_eq!(peak(&hit), 0.0, "a kit has no drum there");
    // A violin's lowest recording is an E3 (52).
    for key in [0u8, 21, 40, 47, 52, 96, 108, 127] {
        let out = scratch.play(
            "instrument.violin room=0",
            &[(0.0, 1.0, key, 100)],
            1.0,
            None,
        );
        assert!(loudness(&out[at(0.3)..at(0.9)]) > -40.0, "key {key}");
    }
    let pitch = |key| {
        let out = scratch.play(
            "instrument.violin room=0",
            &[(0.0, 1.0, key, 100)],
            1.0,
            None,
        );
        let some: Vec<f32> = out[at(0.4)..at(0.6)].iter().map(|[l, r]| l + r).collect();
        // Where the sound is most like itself, from 60 to 700 Hz.
        let like = |lag: usize| -> f32 {
            let n = some.len() - 900;
            (0..n).map(|i| some[i] * some[i + lag]).sum()
        };
        let best = (68..800).map(like).fold(0.0, f32::max);
        let first = (68..800).find(|&lag| like(lag) > 0.9 * best && like(lag) >= like(lag + 1));
        RATE as f32 / first.unwrap() as f32
    };
    for (key, hz) in [(48, 130.8), (30, 185.0)] {
        let it = pitch(key);
        assert!(
            (it / hz - 1.0).abs() < 0.03,
            "key {key} is {it} Hz, not {hz}"
        );
    }
}
