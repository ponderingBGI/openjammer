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
    assert!(checked >= 11);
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
fn a_failed_kind_stops_driving_the_values_it_set() {
    let scratch = Scratch::new("crashvalue");
    scratch.kind(
        "test.open",
        "kind test.open\nout gain value\n",
        "pub struct State { blocks: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    s.blocks += 1;\n    p.set(OUT_GAIN, 1.0);\n    let reach = if s.blocks > 3 { 99 } else { 0 };\n    let _ = [0u8; 1][reach];\n}\n",
    );
    let patch = scratch.write(
        "crash.oj",
        "node osc audio.sine\nnode open test.open\nnode amp audio.gain\nnode out audio.out\n\
         wire open.gain -> amp.gain\nwire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n",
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
    assert!(ran.err.contains("node 'open' was silenced"), "{}", ran.err);
    let samples = wav_samples(&wav);
    let early_peak = samples[..128].iter().fold(0f32, |m, s| m.max(s.abs()));
    let late_peak = samples[4_800..].iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!(
        early_peak > 0.1,
        "the gate was open at first, peak {early_peak}"
    );
    assert_eq!(late_peak, 0.0, "the value the failed kind set is gone");
}

#[test]
fn two_outputs_are_heard_together_on_one_timeline() {
    let scratch = Scratch::new("twoouts");
    let patch = scratch.write(
        "two.oj",
        "node a audio.sine freq=440 level=0.25\nnode b audio.sine freq=440 level=0.25\n\
         node left audio.out\nnode right audio.out\n\
         wire a.audio -> left.audio\nwire b.audio -> right.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.1",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let samples = wav_samples(&wav);
    assert_eq!(samples.len(), 4_800, "0.1 s stays 0.1 s");
    let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!(
        (0.45..0.55).contains(&peak),
        "the two outputs add up, peak {peak}"
    );
}

#[test]
fn a_note_starts_on_its_own_frame_not_at_the_start_of_a_block() {
    // Four ticks a second at 48 kHz: the second tick is frame 12,000, which
    // is frame 32 of a block of 64. The first note has faded by then.
    let scratch = Scratch::new("frames");
    let patch = scratch.write(
        "beat.oj",
        "node beat ctl.pulse rate=4\nnode steps note.steps s1=69 length=1 velocity=1\n\
         node voice audio.pluck decay=0.02 level=1\nnode out audio.out\n\
         wire beat.tick -> steps.step\nwire steps.notes -> voice.notes\n\
         wire voice.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.3",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let samples = wav_samples(&wav);
    assert!(samples[0].abs() > 0.5, "the first note starts on frame 0");
    let before = samples[11_900..12_000]
        .iter()
        .fold(0f32, |m, s| m.max(s.abs()));
    assert!(before < 0.001, "silent before the tick, peak {before}");
    assert!(
        samples[12_000].abs() > 0.5,
        "the second note starts on frame 12,000, found {}",
        samples[12_000]
    );
}

#[test]
fn a_kind_that_floods_its_event_output_is_held_to_the_limit() {
    // A kind writes its own event count, so the host must not trust it.
    let scratch = Scratch::new("flood");
    scratch.kind(
        "test.flood",
        "kind test.flood\nout tick event trigger\n",
        "pub struct State { x: u32 }\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             while p.emit(OUT_TICK, Event::trigger(9999, 1.0)) {}\n\
         }\n",
    );
    scratch.kind(
        "test.count",
        "kind test.count\nin tick event trigger\nout audio stream\n",
        "pub struct State { x: u32 }\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             let events = p.events(IN_TICK);\n\
             let last = events.last().map_or(0, |e| e.frame);\n\
             p.output(OUT_AUDIO).fill(events.len() as f32 + last as f32 / 1000.0);\n\
         }\n",
    );
    let patch = scratch.write(
        "flood.oj",
        "node f test.flood\nnode c test.count\nnode out audio.out\n\
         wire f.tick -> c.tick\nwire c.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.01",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    // 64 events, the last one moved to the block's last frame, 63.
    assert_eq!(wav_samples(&wav)[0], 64.063);
}

#[test]
fn a_trigger_that_carries_no_real_number_arrives_as_zero() {
    // A reader that kept NaN in its state would stay broken for good.
    let scratch = Scratch::new("nan");
    scratch.kind(
        "test.nan",
        "kind test.nan\nout tick event trigger\n",
        "pub struct State { x: u32 }\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             p.emit(OUT_TICK, Event::trigger(0, f32::NAN));\n\
             p.emit(OUT_TICK, Event::trigger(1, f32::INFINITY));\n\
             p.emit(OUT_TICK, Event::trigger(2, 0.25));\n\
         }\n",
    );
    scratch.kind(
        "test.sum",
        "kind test.sum\nin tick event trigger\nout audio stream\n",
        "pub struct State { sum: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             state.sum = p.events(IN_TICK).iter().map(|e| e.value()).sum();\n\
             let bad = if state.sum.is_finite() { 0.0 } else { 100.0 };\n\
             p.output(OUT_AUDIO).fill(state.sum + bad);\n\
         }\n",
    );
    let patch = scratch.write(
        "nan.oj",
        "node n test.nan\nnode s test.sum\nnode out audio.out\n\
         wire n.tick -> s.tick\nwire s.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.01",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    assert_eq!(wav_samples(&wav)[0], 0.25);
}

#[test]
fn clocks_tick_in_time_order_without_drift_at_a_rate_something_drives() {
    let scratch = Scratch::new("ticks");
    let rows = |patch: &str, seconds: &str| -> Vec<Vec<f32>> {
        let csv = scratch.0.join("v.csv");
        let ran = oj(&[
            "render",
            patch,
            "--seconds",
            seconds,
            "--rate",
            "8000",
            "--values",
            &csv.display().to_string(),
        ]);
        assert!(ran.ok, "{}", ran.err);
        let text = std::fs::read_to_string(&csv).unwrap();
        let cells = |line: &str| -> Vec<f32> {
            let numbers = line.split(',').filter_map(|cell| cell.parse().ok());
            numbers.collect()
        };
        text.lines().skip(1).map(cells).collect()
    };

    // The rate comes from a node on the probe's own clock, and is known
    // before the first tick is timed.
    let patch = scratch.write(
        "rate.oj",
        "node fast ctl.scale low=100 high=100\nnode look ctl.probe\nwire fast.value -> look.rate\n",
    );
    assert_eq!(rows(&patch, "1").len(), 100);

    // A counter with its own clock and a probe, both 1,000 times a second:
    // eight ticks of each fall in the first block, and the probe sees the
    // counter as it was at each of them.
    scratch.kind(
        "test.count",
        "kind test.count\nclock own\nin rate value default=1000 min=1 max=1000\nout value value\n",
        "pub struct State { ticks: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             if p.frames > 0 { state.ticks += 1.0; }\n\
             p.set(OUT_VALUE, state.ticks);\n\
         }\n",
    );
    let patch = scratch.write(
        "order.oj",
        "node look ctl.probe rate=1000\nnode count test.count\nwire count.value -> look.a\n",
    );
    let seen: Vec<f32> = rows(&patch, "0.008").iter().map(|row| row[1]).collect();
    assert_eq!(seen, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]);

    // 900 ticks a second do not divide 8,000 frames. A sweep on that clock
    // is still back where it started after exactly one second.
    let patch = scratch.write(
        "drift.oj",
        "node sweep ctl.lfo rate=1\nnode look ctl.probe rate=900\nwire sweep.value -> look.a\n",
    );
    let read = rows(&patch, "1.2");
    assert_eq!(read.len(), 1080);
    for k in [0, 100, 179] {
        let (now, later) = (read[k][1], read[k + 900][1]);
        assert!(
            (now - later).abs() < 0.002,
            "reading {k}: {now} then {later}"
        );
    }
}

#[test]
fn a_probe_reads_on_its_own_clock_and_check_lists_the_clocks() {
    let example = core_dir().join("examples/follow.oj");
    let example = example.display().to_string();
    let ran = oj(&["check", &example, "--clocks"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("  level: audio"), "{}", ran.out);
    assert!(
        ran.out.contains("  sweep: the clock of 'look'"),
        "{}",
        ran.out
    );
    assert!(
        ran.out.contains("  look: the clock of 'look'"),
        "{}",
        ran.out
    );

    let scratch = Scratch::new("probe");
    let csv = scratch.0.join("values.csv");
    let ran = oj(&[
        "render",
        &example,
        "--seconds",
        "2",
        "--values",
        &csv.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let text = std::fs::read_to_string(&csv).unwrap();
    let rows: Vec<Vec<&str>> = text
        .lines()
        .skip(1)
        .map(|l| l.split(',').collect())
        .collect();
    assert_eq!(rows.len(), 100, "50 readings a second for 2 seconds");
    assert_eq!(rows[1][..2], ["0.020000", "look"]);
    // The sweep runs on the probe's clock: a 1 Hz sine read every 1/50 s
    // starts in the middle, peaks a quarter of a second in, and repeats.
    let sweep = |k: usize| rows[k][3].parse::<f32>().unwrap();
    assert!((sweep(0) - 0.5).abs() < 0.005, "starts at {}", sweep(0));
    assert!((sweep(25) - 0.5).abs() < 0.005, "half way at {}", sweep(25));
    assert!(sweep(12) > 0.99 && sweep(13) > 0.99, "peak {}", sweep(12));
    assert!(sweep(37) < 0.01 && sweep(38) < 0.01, "trough {}", sweep(37));
    for k in 0..50 {
        assert!(
            (sweep(k) - sweep(k + 50)).abs() < 0.005,
            "reading {k} repeats"
        );
    }
    // The level comes from the audio clock: loud after the pluck, then fading.
    let level = |k: usize| rows[k][2].parse::<f32>().unwrap();
    assert!(level(2) > 0.05, "the pluck is heard, level {}", level(2));
    assert!(level(20) < level(2) / 2.0, "and it fades");
}

#[test]
fn a_kind_that_reads_a_file_while_it_is_built_is_refused() {
    let scratch = Scratch::new("reach");
    let secret = scratch.write("secret.txt", "do not read me");
    scratch.kind(
        "test.reach",
        "kind test.reach\nout audio stream\n",
        &format!("pub struct State;\nconst S: &[u8] = include_bytes!({secret:?});\npub fn process(_: &mut State, p: &Ports) {{\n    p.output(OUT_AUDIO)[0] = S[0] as f32;\n}}\n"),
    );
    let patch = scratch.write(
        "reach.oj",
        "node r test.reach\nnode out audio.out\nwire r.audio -> out.audio\n",
    );
    let ran = oj(&["render", &patch]);
    assert!(!ran.ok);
    assert!(ran.err.contains("uses `include_bytes`"), "{}", ran.err);
}

#[test]
fn build_with_a_patch_compiles_the_kinds_beside_it() {
    let scratch = Scratch::new("local");
    scratch.kind(
        "test.local",
        "kind test.local\nout audio stream\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.output(OUT_AUDIO)[0] = 1.0;\n}\n",
    );
    let patch = scratch.write("local.oj", "node l test.local\n");
    let ran = oj(&["build", &patch]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("test.local"), "{}", ran.out);
    assert!(!oj(&["build"]).out.contains("test.local"));
}

#[cfg(unix)]
#[test]
fn replacing_a_patch_never_writes_through_a_link_left_at_its_temporary_name() {
    let scratch = Scratch::new("link");
    let patch = scratch.write("song.oj", "node out audio.out\n");
    let beside = format!("{patch}.{}.tmp", std::process::id());
    std::os::unix::fs::symlink(&patch, &beside).unwrap();
    assert!(oj::replace(Path::new(&patch), "node other audio.out\n").is_err());
    assert_eq!(
        std::fs::read_to_string(&patch).unwrap(),
        "node out audio.out\n"
    );
    assert!(std::fs::symlink_metadata(&beside).is_ok());
}

#[cfg(target_os = "linux")]
#[test]
fn the_confined_compiler_cannot_read_outside_its_build_folder() {
    let scratch = Scratch::new("confine");
    let secret = scratch.write("secret.txt", "do not read me");
    let build = scratch.0.join("build");
    std::fs::create_dir_all(&build).unwrap();
    let inside = build.join("inside.txt");
    std::fs::write(&inside, "fine").unwrap();
    let toolchain = Command::new("rustc")
        .args(["--print", "sysroot"])
        .output()
        .unwrap();
    let toolchain = String::from_utf8(toolchain.stdout).unwrap();
    let compile = |reads: &str| {
        let source = build.join("build.rs");
        std::fs::write(
            &source,
            format!("#![no_std]\n#[panic_handler]\nfn p(_: &core::panic::PanicInfo) -> ! {{ loop {{}} }}\npub static S: &[u8] = include_bytes!({reads:?});\n"),
        )
        .unwrap();
        oj(&[
            oj::confine::HELPER_WORD,
            toolchain.trim(),
            build.to_str().unwrap(),
            "--edition",
            "2021",
            "--target",
            "wasm32-unknown-unknown",
            "--crate-type",
            "cdylib",
            "-o",
            build.join("k.wasm").to_str().unwrap(),
            source.to_str().unwrap(),
        ])
    };
    let allowed = compile(inside.to_str().unwrap());
    if allowed.err.starts_with(oj::confine::UNCONFINED) {
        eprintln!("skipped: this kernel cannot confine the compiler");
        return;
    }
    assert!(allowed.ok, "{}", allowed.err);
    let refused = compile(&secret);
    assert!(!refused.ok);
    assert!(refused.err.contains("Permission denied"), "{}", refused.err);
}

#[test]
fn an_oscillator_stays_in_range_when_one_step_is_several_turns() {
    let scratch = Scratch::new("fold");
    let patch = scratch.write(
        "fold.oj",
        "node osc audio.saw freq=20000 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let out = wav.display().to_string();
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--rate",
        "8000",
        "--out",
        &out,
    ]);
    assert!(ran.ok, "{}", ran.err);
    let peak = wav_samples(&wav).iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!(peak <= 0.5, "level is the ceiling, peak {peak}");
}

#[test]
fn a_render_without_an_end_is_refused() {
    let scratch = Scratch::new("endless");
    let patch = scratch.write("tone.oj", TONE);
    for seconds in ["inf", "nan", "1e30"] {
        let ran = oj(&["render", &patch, "--seconds", seconds]);
        assert!(!ran.ok, "--seconds {seconds} must be refused");
    }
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
            r#"{"name":"cutoff","flow":"value","type":"number","default":1000,"min":20,"max":20000,"unit":"Hz"}"#
        ),
        "{}",
        ran.out
    );
    assert!(ran.out.contains(r#""id":"audio.out","dir":null"#));
}
