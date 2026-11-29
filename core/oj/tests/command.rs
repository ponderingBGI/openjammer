//! The `oj` command from the outside, as an agent or a person runs it.

use std::path::{Path, PathBuf};
use std::process::Command;

struct Ran {
    ok: bool,
    out: String,
    err: String,
}

fn oj(args: &[&str]) -> Ran {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .output()
        .expect("oj runs");
    Ran {
        ok: output.status.success(),
        out: String::from_utf8_lossy(&output.stdout).into_owned(),
        err: String::from_utf8_lossy(&output.stderr).into_owned(),
    }
}

fn core_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, path: &str, text: &str) -> String {
        let full = self.0.join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(&full, text).unwrap();
        full.display().to_string()
    }

    /// A kind in this folder's `kinds/`, which wins over the shipped kinds.
    fn kind(&self, id: &str, manifest: &str, source: &str) {
        self.write(&format!("kinds/{id}/kind.oj"), manifest);
        self.write(&format!("kinds/{id}/kind.rs"), source);
        self.write(&format!("kinds/{id}/README.md"), "A test kind.\n");
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn wav_samples(path: &Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap();
    bytes[44..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect()
}

const TONE: &str = "node osc audio.sine freq=440\nnode amp audio.gain\nnode out audio.out\n\
                    wire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n";

#[test]
fn every_example_checks_and_renders_the_same_audio_twice() {
    let scratch = Scratch::new("examples");
    for entry in std::fs::read_dir(core_dir().join("examples")).unwrap() {
        let patch = entry.unwrap().path();
        let patch_arg = patch.display().to_string();
        let checked = oj(&["check", &patch_arg]);
        assert!(checked.ok, "{}", checked.err);
        let mut renders = Vec::new();
        for take in ["a.wav", "b.wav"] {
            let wav = scratch.0.join(take);
            let ran = oj(&[
                "render",
                &patch_arg,
                "--seconds",
                "0.5",
                "--out",
                &wav.display().to_string(),
            ]);
            assert!(ran.ok, "{}", ran.err);
            renders.push(wav_samples(&wav));
        }
        assert_eq!(renders[0].len(), 24_000);
        assert!(
            renders[0].iter().any(|s| s.abs() > 0.05),
            "{patch_arg} rendered silence"
        );
        let bits = |v: &[f32]| v.iter().map(|s| s.to_bits()).collect::<Vec<_>>();
        assert_eq!(
            bits(&renders[0]),
            bits(&renders[1]),
            "{patch_arg} is not deterministic"
        );
    }
}

#[test]
fn the_example_in_every_kind_readme_is_a_valid_patch() {
    let scratch = Scratch::new("readmes");
    let mut checked = 0;
    for entry in std::fs::read_dir(core_dir().join("kinds")).unwrap() {
        let readme = entry.unwrap().path().join("README.md");
        let Ok(text) = std::fs::read_to_string(&readme) else {
            continue;
        };
        let example = text
            .split("```")
            .nth(1)
            .unwrap_or_else(|| panic!("{} has no example", readme.display()));
        let patch = scratch.write("example.oj", example);
        let ran = oj(&["check", &patch]);
        assert!(ran.ok, "{}: {}", readme.display(), ran.err);
        checked += 1;
    }
    assert!(checked >= 8);
}

#[test]
fn a_kind_in_the_patch_folder_wins_over_the_shipped_one() {
    let scratch = Scratch::new("override");
    let patch = scratch.write("tone.oj", TONE);
    let wav = scratch.0.join("out.wav");
    let render = || {
        let ran = oj(&[
            "render",
            &patch,
            "--seconds",
            "0.1",
            "--out",
            &wav.display().to_string(),
        ]);
        assert!(ran.ok, "{}", ran.err);
        wav_samples(&wav).iter().fold(0f32, |m, s| m.max(s.abs()))
    };
    assert!(render() > 0.4);
    // The patch's own audio.gain halves the signal whatever `gain` says.
    scratch.kind(
        "audio.gain",
        "kind audio.gain\nin audio stream\nin gain value default=1 min=0 max=4\nout audio stream\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    for (o, i) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        *o = i * 0.5;\n    }\n}\n",
    );
    let peak = render();
    assert!((0.2..0.3).contains(&peak), "peak {peak}");
}

#[test]
fn a_kind_that_panics_is_silenced_and_the_patch_keeps_running() {
    let scratch = Scratch::new("panic");
    scratch.kind(
        "test.crash",
        "kind test.crash\nin audio stream\nout audio stream\n",
        "pub struct State { blocks: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    s.blocks += 1;\n    let reach = if s.blocks > 3 { p.frames + 1 } else { p.frames };\n    for i in 0..reach {\n        p.output(OUT_AUDIO)[i] = p.input(IN_AUDIO)[i];\n    }\n}\n",
    );
    let patch = scratch.write(
        "crash.oj",
        "node osc audio.sine\nnode bad test.crash\nnode ok audio.sine freq=220 level=0.25\nnode both audio.mix\nnode out audio.out\n\
         wire osc.audio -> bad.audio\nwire bad.audio -> both.a\nwire ok.audio -> both.b\nwire both.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.2",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(
        !ran.ok,
        "a render with a failed kind must not report success"
    );
    assert!(ran.err.contains("node 'bad' was silenced"), "{}", ran.err);
    let samples = wav_samples(&wav);
    assert_eq!(samples.len(), 9_600, "the render ran to the end");
    let late_peak = samples[4_800..].iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!(
        (0.2..0.3).contains(&late_peak),
        "only the healthy branch is heard, peak {late_peak}"
    );
}

#[test]
fn a_kind_that_never_returns_is_stopped() {
    let scratch = Scratch::new("stuck");
    scratch.kind(
        "test.stuck",
        "kind test.stuck\nout audio stream\n",
        "pub struct State { n: u32 }\npub fn process(s: &mut State, _: &Ports) {\n    loop {\n        s.n = s.n.wrapping_add(1);\n    }\n}\n",
    );
    let patch = scratch.write(
        "stuck.oj",
        "node bad test.stuck\nnode out audio.out\nwire bad.audio -> out.audio\n",
    );
    let ran = oj(&["render", &patch, "--seconds", "0.1"]);
    assert!(!ran.ok);
    assert!(ran.err.contains("node 'bad' was silenced"), "{}", ran.err);
}

#[test]
fn a_kind_folder_without_a_readme_is_reported() {
    let scratch = Scratch::new("readme");
    scratch.kind(
        "test.bare",
        "kind test.bare\nout audio stream\n",
        "pub struct State;\npub fn process(_: &mut State, _: &Ports) {}\n",
    );
    std::fs::remove_file(scratch.0.join("kinds/test.bare/README.md")).unwrap();
    let patch = scratch.write("p.oj", TONE);
    let ran = oj(&["check", &patch]);
    assert!(!ran.ok);
    assert!(ran.err.contains("README.md is missing"), "{}", ran.err);
}

#[test]
fn op_appends_a_valid_op_and_refuses_an_invalid_one() {
    let scratch = Scratch::new("op");
    let patch = scratch.write("tone.oj", TONE);
    let ran = oj(&["op", &patch, "set", "amp.gain", "0.5"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("undo:    unset amp.gain"), "{}", ran.out);
    let after_good = std::fs::read_to_string(&patch).unwrap();
    assert_eq!(after_good, format!("{TONE}set amp.gain 0.5\n"));

    for bad in [
        vec!["set", "amp.gain", "99"],
        vec!["wire", "osc.audio", "->", "amp.gain"],
        vec!["node", "x", "no.such.kind"],
        vec!["wire", "amp.audio", "->", "osc.freq"],
    ] {
        let mut args = vec!["op", patch.as_str()];
        args.extend(&bad);
        let ran = oj(&args);
        assert!(!ran.ok, "{bad:?} should be refused");
        assert_eq!(
            std::fs::read_to_string(&patch).unwrap(),
            after_good,
            "{bad:?} changed the file"
        );
    }
}

#[test]
fn kinds_json_lists_ports_with_ranges() {
    let ran = oj(&["kinds", "--json"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(
        ran.out.contains(
            r#"{"name":"cutoff","flow":"value","default":1000,"min":20,"max":20000,"unit":"Hz"}"#
        ),
        "{}",
        ran.out
    );
    assert!(ran.out.contains(r#""id":"audio.out","dir":null"#));
}
