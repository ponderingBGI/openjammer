//! The `oj` command from the outside, as an agent or a person runs it.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

struct Ran {
    ok: bool,
    out: String,
    err: String,
}

fn oj(args: &[&str]) -> Ran {
    // Job results are kept for the length of a run only, unless a test asks.
    oj_keeping("", args)
}

/// Run `oj` with the results of jobs kept in the folder `store`.
fn oj_keeping(store: &str, args: &[&str]) -> Ran {
    oj_with(&[("OJ_STORE", store)], args)
}

/// Run `oj` with these environment variables set.
fn oj_with(env: &[(&str, &str)], args: &[&str]) -> Ran {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .envs(env.iter().copied())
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
        // Written beside and moved in, as an editor saves: a served engine
        // that looks at the file meanwhile never reads it half written.
        let beside = full.with_extension("writing");
        std::fs::write(&beside, text).unwrap();
        std::fs::rename(&beside, &full).unwrap();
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

/// Whether a patch has a node of a kind that a worker program runs.
fn uses_a_worker(patch: &Path) -> bool {
    let loaded = oj::load(patch, &[]).unwrap();
    loaded
        .patch
        .nodes
        .iter()
        .any(|node| !loaded.library.kinds[&node.kind].spec.worker.is_empty())
}

const TONE: &str = "node osc audio.sine freq=440\nnode amp audio.gain\nnode out audio.out\n\
                    wire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n";

#[cfg(unix)]
#[test]
fn a_list_that_is_cut_off_ends_without_a_word() {
    use std::io::Read;
    let mut child = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["kinds", "--json"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    // The reader leaves, as `head` does.
    drop(child.stdout.take());
    let mut said = String::new();
    let mut err = child.stderr.take().unwrap();
    err.read_to_string(&mut said).unwrap();
    assert_eq!(
        (child.wait().unwrap().code(), said.as_str()),
        (Some(141), "")
    );
}

#[test]
fn every_example_checks_and_renders_the_same_audio_twice() {
    let scratch = Scratch::new("examples");
    for entry in std::fs::read_dir(core_dir().join("examples")).unwrap() {
        let patch = entry.unwrap().path();
        // Beside a patch lie the files that go with it, such as its blobs.
        if patch.extension().is_none_or(|e| e != "oj") {
            continue;
        }
        let patch_arg = patch.display().to_string();
        let checked = oj(&["check", &patch_arg]);
        assert!(checked.ok, "{}", checked.err);
        // An example whose kind is run by a worker needs a server and your
        // yes: `tests/pictures.rs` renders it against a fake server.
        if uses_a_worker(&patch) {
            continue;
        }
        // An example without an output is compared by what it prints.
        if !std::fs::read_to_string(&patch)
            .unwrap()
            .contains("audio.out")
        {
            let said = |ran: Ran| -> Vec<String> {
                assert!(ran.ok, "{}", ran.err);
                let lines = ran.out.lines().filter(|l| !l.starts_with("rendered"));
                lines.map(str::to_string).collect()
            };
            let first = said(oj(&["render", &patch_arg, "--seconds", "2"]));
            assert!(first.len() > 1, "{patch_arg} printed nothing");
            assert_eq!(first, said(oj(&["render", &patch_arg, "--seconds", "2"])));
            continue;
        }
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
        // Half a second, in one channel or two.
        assert!(matches!(renders[0].len(), 24_000 | 48_000));
        // Where a project starts waits for a hand: a key pressed, or Play in a starter set.
        // That those are heard then is `src/core/web/__tests__/webCore.integration.test.ts`.
        let waits = patch.file_stem().is_some_and(|name| name == "start")
            || std::fs::read_to_string(&patch)
                .unwrap()
                .contains("autoplay=0");
        assert_eq!(
            renders[0].iter().any(|s| s.abs() > 0.05),
            !waits,
            "{patch_arg} rendered silence, or sounds before it is played"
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
    // The shipped kinds, and the host kinds that have a README.
    let folders = ["kinds", "oj/host"].map(|dir| std::fs::read_dir(core_dir().join(dir)).unwrap());
    for entry in folders.into_iter().flatten() {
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

/// Render a patch whose node `open` sets a gain and fails after three
/// blocks, and return the peak before and well after the failure.
fn peaks_around_a_failure(name: &str, manifest: &str, source: &str, patch: &str) -> (f32, f32) {
    let scratch = Scratch::new(name);
    scratch.kind("test.fails", manifest, source);
    let patch = scratch.write("crash.oj", patch);
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.2",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.err.contains("node 'bad' was silenced"), "{}", ran.err);
    let samples = wav_samples(&wav);
    let peak = |part: &[f32]| part.iter().fold(0f32, |m, s| m.max(s.abs()));
    (peak(&samples[..128]), peak(&samples[4_800..]))
}

const OPENS_THEN_FAILS: &str = "pub struct State { blocks: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    s.blocks += 1;\n    p.set(OUT_GAIN, 1.0);\n    let reach = if s.blocks > 3 { 99 } else { 0 };\n    let _ = [0u8; 1][reach];\n}\n";
const GATED: &str =
    "node osc audio.sine\nnode bad test.fails\nnode amp audio.gain\nnode out audio.out\n\
     wire bad.gain -> amp.gain\nwire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n";

#[test]
fn a_failed_kind_holds_the_values_it_set() {
    let manifest = "kind test.fails\nout gain value\n";
    let (early, late) = peaks_around_a_failure("crashhold", manifest, OPENS_THEN_FAILS, GATED);
    assert!(early > 0.1, "the gate was open at first, peak {early}");
    assert!(late > 0.1, "and stays where the kind left it, peak {late}");
}

#[test]
fn a_failed_kind_drops_a_value_that_says_zero() {
    let manifest = "kind test.fails\nout gain value fail=zero\n";
    let (early, late) = peaks_around_a_failure("crashzero", manifest, OPENS_THEN_FAILS, GATED);
    assert!(early > 0.1, "the gate was open at first, peak {early}");
    assert_eq!(late, 0.0, "the value the failed kind set is gone");
}

#[test]
fn a_failed_effect_is_silent_or_lets_the_sound_through() {
    let source = "pub struct State { blocks: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    s.blocks += 1;\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        *out = *x * 0.5;\n    }\n    let reach = if s.blocks > 3 { 99 } else { 0 };\n    let _ = [0u8; 1][reach];\n}\n";
    let patch = "node osc audio.sine level=0.8\nnode bad test.fails\nnode out audio.out\n\
                 wire osc.audio -> bad.audio\nwire bad.audio -> out.audio\n";
    let silent = "kind test.fails\nin audio stream\nout audio stream\n";
    let (early, late) = peaks_around_a_failure("crashsilent", silent, source, patch);
    assert!(
        early > 0.01 && early < 0.45,
        "halved at first, peak {early}"
    );
    assert_eq!(late, 0.0, "a stream is silent unless it says otherwise");
    let through = "kind test.fails\nin audio stream\nout audio stream fail=bypass\n";
    let (_, late) = peaks_around_a_failure("crashbypass", through, source, patch);
    assert!(late > 0.7, "the sound passes untouched, peak {late}");
}

#[test]
fn a_job_that_failed_runs_again_when_its_inputs_change() {
    let scratch = Scratch::new("jobagain");
    // Counts its ticks: 0, 0, 1, 2, 3 over a second.
    scratch.kind(
        "test.count",
        "kind test.count\nclock own\nin rate value default=4\nout n value\n",
        "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    p.set(OUT_N, s.n as f32);\n    if p.frames > 0 { s.n += 1; }\n}\n",
    );
    // Cannot do 1.
    scratch.kind(
        "test.picky",
        "kind test.picky\nclock job\nin v value\nout tens value\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    let v = p.value(IN_V);\n    let _ = [0u8; 1][(v == 1.0) as usize];\n    p.set(OUT_TENS, v * 10.0 + 5.0);\n}\n",
    );
    let patch = scratch.write(
        "again.oj",
        "node count test.count\nnode job test.picky\nnode read ctl.probe rate=20\n\
         wire count.n -> job.v\nwire job.tens -> read.a\nwire job.busy -> read.b\n",
    );
    let csv = scratch.0.join("out.csv");
    let csv = csv.display().to_string();
    let ran = oj(&["render", &patch, "--seconds", "1", "--values", &csv]);
    assert!(!ran.ok);
    assert_eq!(
        ran.err.matches("node 'job' failed a job").count(),
        1,
        "{}",
        ran.err
    );
    assert!(ran.out.contains("jobs: 3 ran"), "{}", ran.out);
    let rows = std::fs::read_to_string(&csv).unwrap();
    let tens: Vec<&str> = rows
        .lines()
        .skip(1)
        .map(|l| l.split(',').nth(2).unwrap())
        .collect();
    assert!(tens.contains(&"5") && tens.contains(&"25"), "{rows}");
    assert!(!tens.contains(&"15"), "the failed job gave nothing: {rows}");
    assert_eq!(rows.lines().last().unwrap(), "0.950000,read,35,0,0,0");
}

#[test]
fn a_kind_is_held_to_the_time_and_memory_it_may_use() {
    let scratch = Scratch::new("limits");
    // Half a megapixel is 2 MiB of pixels: too much for a kind allowed two, which a kind's own start takes half of.
    scratch.kind(
        "test.big",
        "kind test.big\nlimit memory 2\nout picture value picture\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.new_picture(OUT_PICTURE, 1024, 512);\n}\n",
    );
    scratch.kind(
        "test.roomy",
        "kind test.roomy\nlimit memory 8\nout picture value picture\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.new_picture(OUT_PICTURE, 1024, 512);\n}\n",
    );
    // About a third of a second of work in one run.
    let slow = "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    if p.frames == 0 { return; }\n    for i in 0..SPINS {\n        s.n = s.n.wrapping_mul(31).wrapping_add(i) ^ (s.n >> 3);\n    }\n    p.set(OUT_N, 1.0);\n}\n";
    scratch.kind(
        "test.slow",
        "kind test.slow\nclock own\nin rate value default=1\nout n value\n",
        &slow.replace("SPINS", "2_000_000_000u32"),
    );
    scratch.kind(
        "test.patient",
        "kind test.patient\nclock own\nlimit time 30\nin rate value default=1\nout n value\n",
        &slow.replace("SPINS", "2_000_000_000u32"),
    );
    let patch = scratch.write(
        "limits.oj",
        "node big test.big\nnode roomy test.roomy\nnode a picture.out\nnode b picture.out\n\
         wire big.picture -> a.picture\nwire roomy.picture -> b.picture\n\
         node slow test.slow\nnode patient test.patient\nnode read ctl.probe rate=2\n\
         wire slow.n -> read.a\nwire patient.n -> read.b\n",
    );
    let csv = scratch.0.join("out.csv");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "1",
        "--values",
        &csv.display().to_string(),
    ]);
    assert!(
        ran.err.contains("node 'big' was silenced") && ran.err.contains("2 MiB"),
        "{}",
        ran.err
    );
    assert!(
        ran.err
            .contains("node 'slow' was silenced: it ran for longer than the 0.1 s"),
        "{}",
        ran.err
    );
    assert!(
        !ran.err.contains("'roomy'") && !ran.err.contains("'patient'"),
        "{}",
        ran.err
    );
    let rows = std::fs::read_to_string(&csv).unwrap();
    let last = rows.lines().last().unwrap();
    assert!(
        last.ends_with(",0,1,0,0"),
        "only the patient kind finished: {last}"
    );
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

/// What the patch's one probe reads: a row of the time and its two values for each reading.
fn probed(scratch: &Scratch, patch: &str, seconds: &str, rate: &str) -> Vec<Vec<f32>> {
    let csv = scratch.0.join("v.csv");
    let ran = oj(&[
        "render",
        patch,
        "--seconds",
        seconds,
        "--rate",
        rate,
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
}

#[test]
fn clocks_tick_in_time_order_without_drift_at_a_rate_something_drives() {
    let scratch = Scratch::new("ticks");
    let rows = |patch: &str, seconds: &str| probed(&scratch, patch, seconds, "8000");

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
fn a_cycle_is_where_the_song_is_and_goes_on_while_the_song_stands_still() {
    let scratch = Scratch::new("cycle");
    let read = |name: &str, clock: &str, cycle: &str| {
        let wires = if clock.is_empty() {
            ""
        } else {
            "wire clock.position -> look.b\n"
        };
        let patch = scratch.write(
            name,
            &format!("{clock}node wave ctl.cycle {cycle}\nnode look ctl.probe rate=100\nwire wave.value -> look.a\n{wires}"),
        );
        probed(&scratch, &patch, "4", "8000")
    };
    let part = |x: f32| x - x.floor();

    // A loop of three beats and a wave of two: after the jump it is where the song is.
    let looped = read(
        "loop.oj",
        "node clock ctl.transport bpm=120 loop=1 loop_from=0 loop_to=3\n",
        "beats=2 shape=1 low=100 high=300",
    );
    let jumps = looped.windows(2).filter(|w| w[1][2] < w[0][2]).count();
    assert_eq!(jumps, 2, "the song looped");
    for row in &looped[1..] {
        let want = 100.0 + 200.0 * part(row[2] / 2.0);
        // One block of the wave is about a quarter of a unit.
        let off = (row[1] - want).abs();
        assert!(off < 1.0 || off > 199.0, "{row:?}: {want}");
    }

    // The round wave is lowest on the beat and highest between two.
    let round = read("round.oj", "node clock ctl.transport bpm=60\n", "beats=1");
    assert!(round[100][1] < 0.01 && round[150][1] > 0.99);

    // With the song standing still, and with no song, it goes on at the tempo.
    for (name, clock, more) in [
        (
            "still.oj",
            "node clock ctl.transport bpm=60 autoplay=0\n",
            "",
        ),
        ("none.oj", "", " bpm=60"),
    ] {
        let still = read(name, clock, &format!("beats=2 shape=3{more}"));
        let on: Vec<bool> = [50, 150, 250, 350].map(|at| still[at][1] > 0.5).to_vec();
        assert_eq!(on, [true, false, true, false], "{name}");
    }
}

/// The notes that begin in `patch`, whose node `n.notes` gives them: when, and which key.
fn notes_of(scratch: &Scratch, patch: &str, seconds: &str, rate: &str) -> Vec<(f32, u8)> {
    scratch.kind(
        "test.heard",
        "kind test.heard\nin notes event note\nout count value\nout key value\n",
        "pub struct State { count: f32, key: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             for event in p.events(IN_NOTES) {\n\
                 if let Some(note) = event.note() {\n\
                     if note.on { state.count += 1.0; state.key = note.key as f32; }\n\
                 }\n\
             }\n\
             p.set(OUT_COUNT, state.count);\n\
             p.set(OUT_KEY, state.key);\n\
         }\n",
    );
    // A chord of C, pressed G, C, E after a tenth of a second and let go after `off`.
    scratch.kind(
        "test.chord",
        "kind test.chord\nin on value default=0.1\nin off value default=100\nout notes event note\n",
        "pub struct State { frame: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             for frame in 0..p.frames {\n\
                 for (i, key) in [67u8, 60, 64].into_iter().enumerate() {\n\
                     let at = |s: f32| (s * p.sample_rate) as usize + i == state.frame as usize;\n\
                     if at(p.value(IN_ON)) { p.emit(OUT_NOTES, Event::note_on(frame, key, 0.8)); }\n\
                     if at(p.value(IN_OFF)) { p.emit(OUT_NOTES, Event::note_off(frame, key)); }\n\
                 }\n\
                 state.frame += 1.0;\n\
             }\n\
         }\n",
    );
    let text = format!(
        "{patch}node heard test.heard\nnode look ctl.probe rate=200\nwire n.notes -> heard.notes\n\
         wire heard.count -> look.a\nwire heard.key -> look.b\n"
    );
    let rows = probed(scratch, &scratch.write("notes.oj", &text), seconds, rate);
    let mut count = 0.0;
    let mut notes = Vec::new();
    for row in rows {
        if row[1] > count {
            assert_eq!(row[1], count + 1.0, "two notes at once");
            notes.push((row[0], row[2] as u8));
            count = row[1];
        }
    }
    notes
}

#[test]
fn an_arpeggio_plays_a_chord_in_time() {
    let scratch = Scratch::new("arp");
    let play = |clock: &str, chord: &str, arp: &str| {
        let patch = format!(
            "{clock}node c test.chord {chord}\nnode n note.arp {arp}\nwire c.notes -> n.notes\n"
        );
        notes_of(&scratch, &patch, "2.05", "8000")
    };
    let keys = |notes: &[(f32, u8)]| -> Vec<u8> { notes.iter().map(|note| note.1).collect() };
    let on = "node clock ctl.transport bpm=120\n";

    // The song plays: the notes are on its eighths, whenever the chord came.
    let song = play(on, "", "beats=0.5");
    assert_eq!(keys(&song), [60, 64, 67, 60, 64, 67, 60, 64]);
    for (i, note) in song.iter().enumerate() {
        assert!((note.0 - 0.25 * (i + 1) as f32).abs() < 0.011, "{song:?}");
    }
    // A chord that came a little late still has its step.
    assert!(play(on, "on=0.27", "beats=0.5")[0].0 < 0.3);
    assert!(play(on, "on=0.4", "beats=0.5")[0].0 > 0.49);

    // It stands still, or there is none: the first key begins at once.
    for clock in ["node clock ctl.transport bpm=120 autoplay=0\n", ""] {
        let still = play(clock, "", "beats=0.5");
        for (i, note) in still.iter().enumerate() {
            assert!((note.0 - 0.1 - 0.25 * i as f32).abs() < 0.011, "{still:?}");
        }
        assert_eq!(still.len(), 8);
    }

    assert_eq!(
        keys(&play(on, "", "beats=0.5 order=1"))[..4],
        [67, 64, 60, 67]
    );
    assert_eq!(
        keys(&play(on, "", "beats=0.5 order=2"))[..6],
        [60, 64, 67, 64, 60, 64]
    );
    assert_eq!(
        keys(&play(on, "", "beats=0.5 order=3"))[..4],
        [67, 60, 64, 67]
    );
    assert_eq!(
        keys(&play(on, "", "beats=0.5 octaves=2"))[..7],
        [60, 64, 67, 72, 76, 79, 60]
    );
    // Let go it ends, held it goes on.
    assert_eq!(play(on, "off=0.8", "beats=0.5").len(), 3);
    assert_eq!(play(on, "off=0.8", "beats=0.5 hold=1").len(), 8);
}

#[test]
fn one_finger_plays_a_chord_of_the_key() {
    let scratch = Scratch::new("chord");
    // The notes that sound from C4 on, a bit each: every note once.
    scratch.kind(
        "test.sounding",
        "kind test.sounding\nin notes event note\nout now value\n",
        "pub struct State { now: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             for event in p.events(IN_NOTES) {\n\
                 if let Some(note) = event.note() {\n\
                     let bit = (1u32 << (note.key - 60)) as f32;\n\
                     state.now += if note.on { bit } else { -bit };\n\
                 }\n\
             }\n\
             p.set(OUT_NOW, state.now);\n\
         }\n",
    );
    // Two fingers: the first from 0.1 to 0.3 s, the second from 0.2 to 0.4 s.
    scratch.kind(
        "test.fingers",
        "kind test.fingers\nin a value\nin b value\nout notes event note\n",
        "pub struct State { frame: f32 }\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             for frame in 0..p.frames {\n\
                 let at = |s: f32| (s * p.sample_rate) as usize == state.frame as usize;\n\
                 for (key, on) in [(p.value(IN_A) as u8, 0.1), (p.value(IN_B) as u8, 0.2)] {\n\
                     if at(on) { p.emit(OUT_NOTES, Event::note_on(frame, key, 0.8)); }\n\
                     if at(on + 0.2) { p.emit(OUT_NOTES, Event::note_off(frame, key)); }\n\
                 }\n\
                 state.frame += 1.0;\n\
             }\n\
         }\n",
    );
    // What sounds with the first finger down, with both, with the second alone, and after.
    let play = |a: u8, b: u8, chord: &str| -> Vec<Vec<u8>> {
        let patch = format!(
            "node f test.fingers a={a} b={b}\nnode n note.chord {chord}\nnode s test.sounding\nnode look ctl.probe rate=100\n\
             wire f.notes -> n.notes\nwire n.notes -> s.notes\nwire s.now -> look.a\n"
        );
        let rows = probed(&scratch, &scratch.write("chord.oj", &patch), "0.5", "8000");
        [0.15, 0.25, 0.35, 0.45]
            .map(|at| {
                let row = rows.iter().rfind(|row| row[0] <= at).unwrap();
                (0..24)
                    .filter(|bit| row[1] as u32 >> bit & 1 == 1)
                    .map(|bit| 60 + bit)
                    .collect()
            })
            .to_vec()
    };
    // C and then E minor: the E and the G they share go on until the second is let go.
    assert_eq!(
        play(60, 64, ""),
        [
            vec![60, 64, 67],
            vec![60, 64, 67, 71],
            vec![64, 67, 71],
            vec![]
        ]
    );
    // A minor has a C, and a black key plays the chord of the white one below it.
    assert_eq!(play(69, 61, "key=9 scale=1")[0], [69, 72, 76]);
    assert_eq!(play(61, 72, "")[0], [60, 64, 67]);
    assert_eq!(play(62, 72, "key=2 size=1")[0], [62, 66, 69, 73]);
    assert_eq!(play(60, 72, "size=2")[0], [60, 64, 67, 71, 74]);
    // Strummed, one note after another, each chord at its own time.
    assert_eq!(
        play(60, 72, "strum=0.03"),
        [
            vec![60, 64],
            vec![60, 64, 67, 72, 76],
            vec![72, 76, 79],
            vec![]
        ]
    );
    // Let go before the hand is through, the rest is not played.
    assert_eq!(
        play(60, 72, "strum=0.12"),
        [vec![60], vec![60, 64, 72], vec![72, 76], vec![]]
    );
}

#[test]
fn steps_keep_time_with_the_song_unless_something_else_steps_them() {
    let scratch = Scratch::new("steps");
    let play = |clock: &str, steps: &str, more: &str| {
        let patch = format!("{clock}node n note.steps s1=57 s2=60 s4=64 length=4 {steps}\n{more}");
        notes_of(&scratch, &patch, "2.05", "8000")
    };
    let keys = |notes: &[(f32, u8)]| -> Vec<u8> { notes.iter().map(|note| note.1).collect() };
    let on = "node clock ctl.transport bpm=120\n";
    let near = |notes: &[(f32, u8)], times: &[f32]| {
        assert_eq!(notes.len(), times.len(), "{notes:?}");
        for (note, time) in notes.iter().zip(times) {
            assert!((note.0 - time).abs() < 0.011, "{notes:?}");
        }
    };

    // An eighth is a quarter of a second; the third step is a rest.
    let song = play(on, "beats=0.5", "");
    assert_eq!(keys(&song), [57, 60, 64, 57, 60, 64, 57]);
    near(&song, &[0.0, 0.25, 0.75, 1.0, 1.25, 1.75, 2.0]);
    // Round a loop as long as the steps no note comes twice.
    let round = play(
        "node clock ctl.transport bpm=120 loop=1 loop_from=0 loop_to=2\n",
        "beats=0.5",
        "",
    );
    near(&round, &[0.0, 0.25, 0.75, 1.0, 1.25, 1.75, 2.0]);

    // Every second step is late by up to half a step, also behind a jump of the loop.
    near(
        &play(on, "beats=0.5 swing=0.5", ""),
        &[0.0, 0.3125, 0.8125, 1.0, 1.3125, 1.8125, 2.0],
    );
    let swung = play(
        "node clock ctl.transport bpm=120 loop=1 loop_from=0 loop_to=2\n",
        "beats=0.5 swing=1",
        "",
    );
    near(&swung, &[0.0, 0.375, 0.875, 1.0, 1.375, 1.875, 2.0]);

    // It is silent while the song stands, with none, and where no length of a step is given.
    let still = "node clock ctl.transport bpm=120 autoplay=0\n";
    assert_eq!(play(still, "beats=0.5", ""), []);
    assert_eq!(play("", "beats=0.5", ""), []);
    assert_eq!(play(on, "", ""), []);

    // What is wired into `step` is all that steps it, with a song or without.
    let wired = "node beat ctl.pulse rate=2\nwire beat.tick -> n.step\n";
    for clock in [on, ""] {
        for beats in ["", "beats=0.5"] {
            let notes = play(clock, beats, wired);
            assert_eq!(keys(&notes), [57, 60, 64, 57], "{clock}{beats}");
            near(&notes, &[0.0, 0.5, 1.5, 2.0]);
        }
    }
}

#[test]
fn the_steps_say_which_one_is_played() {
    let scratch = Scratch::new("steps-at");
    let look = |name: &str, clock: &str| {
        let text = format!(
            "{clock}node n note.steps s2=60 length=4 beats=0.5\nnode look ctl.probe rate=100\nwire n.at -> look.a\n"
        );
        let rows = probed(&scratch, &scratch.write(name, &text), "1.2", "8000");
        [10, 35, 60, 85, 110].map(|at| rows[at][1])
    };
    let plays = look("plays.oj", "node clock ctl.transport bpm=120\n");
    assert_eq!(plays, [1.0, 2.0, 3.0, 4.0, 1.0]);
    let still = look("still.oj", "node clock ctl.transport autoplay=0\n");
    assert_eq!(still, [0.0; 5]);
}

#[test]
fn a_hummed_melody_becomes_notes() {
    let scratch = Scratch::new("sing");
    // A low voice on A and D in turn, half a second each; a whistle; a slide; and noise.
    let sing = |patch: &str, rate: &str| notes_of(&scratch, patch, "2", rate);
    let turns = "node turn ctl.cycle beats=2 low=110 high=146.83 shape=3 bpm=120\nnode v audio.saw freq=110\nnode soft audio.gain gain=0.2\n\
                 node n note.sing\nwire turn.value -> v.freq\nwire v.audio -> soft.audio\nwire soft.audio -> n.audio\n";
    for rate in ["8000", "44100", "48000", "96000"] {
        let notes = sing(turns, rate);
        let keys: Vec<u8> = notes.iter().map(|note| note.1).collect();
        assert_eq!(keys, [50, 45, 50, 45], "at {rate}: {notes:?}");
        for (i, note) in notes.iter().enumerate() {
            let late = note.0 - 0.5 * i as f32;
            assert!((0.0..0.09).contains(&late), "at {rate}: {notes:?}");
        }
    }
    for (hz, key) in [
        (82.4, 40),
        (220.0, 57),
        (440.0, 69),
        (987.8, 83),
        (1975.5, 95),
    ] {
        let one = format!("node v audio.sine freq={hz} level=0.1\nnode n note.sing transpose=-12\nwire v.audio -> n.audio\n");
        let notes = sing(&one, "48000");
        assert!(
            notes.len() == 1 && notes[0].1 == key - 12,
            "{hz}: {notes:?}"
        );
    }
    // Too soft to count.
    let soft =
        "node v audio.sine freq=220 level=0.004\nnode n note.sing\nwire v.audio -> n.audio\n";
    assert!(sing(soft, "48000").is_empty());
    // One note that swells and fades, sung again and again: "da da da".
    let again = "node turn ctl.cycle beats=1 low=0.03 high=0.3 bpm=120\nnode v audio.sine freq=220\nnode g audio.gain\nnode n note.sing\n\
                 wire turn.value -> g.gain\nwire v.audio -> g.audio\nwire g.audio -> n.audio\n";
    let notes = sing(again, "48000");
    assert!(
        notes.len() == 4 && notes.iter().all(|note| note.1 == 57),
        "{notes:?}"
    );
    // A voice that wavers by a third of a semitone is one note.
    let wavers = "node turn ctl.lfo rate=6\nnode hz ctl.scale low=215.8 high=224.3\nnode v audio.sine level=0.1\nnode n note.sing\n\
                  wire turn.value -> hz.value\nwire hz.value -> v.freq\nwire v.audio -> n.audio\n";
    let notes = sing(wavers, "48000");
    assert!(notes.len() == 1 && notes[0].1 == 57, "{notes:?}");
}

#[test]
fn text_is_printed_when_it_changes_and_a_lone_text_node_runs_on_the_main_clock() {
    let example = core_dir().join("examples/label.oj");
    let ran = oj(&["render", &example.display().to_string(), "--seconds", "2"]);
    assert!(ran.ok, "{}", ran.err);
    let said: Vec<&str> = ran.out.lines().filter(|l| l.contains("say:")).collect();
    assert_eq!(
        said,
        [
            "0.000 s  say: the sweep is at 0.50",
            "0.500 s  say: the sweep is at 1.00",
            "1.000 s  say: the sweep is at 0.50",
            "1.500 s  say: the sweep is at 0.00",
        ]
    );

    // The length of a text nothing with a clock reads sets a level: the text
    // is made on the main clock and the audio clock hears its latest number.
    let scratch = Scratch::new("main");
    scratch.kind(
        "test.length",
        "kind test.length\nin text value text\nout value value\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             p.set(OUT_VALUE, p.text(IN_TEXT).len() as f32 / 100.0);\n\
         }\n",
    );
    let patch = scratch.write(
        "main.oj",
        "node words text.join a=\"caf\u{e9}\" b=\"au lait\" between=\" # \"\n\
         node count test.length\nnode tone audio.sine\nnode out audio.out\n\
         wire words.text -> count.text\nwire count.value -> tone.level\n\
         wire tone.audio -> out.audio\n",
    );
    let ran = oj(&["check", &patch, "--clocks"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("  words: main"), "{}", ran.out);
    assert!(ran.out.contains("  count: main"), "{}", ran.out);
    assert!(ran.out.contains("  tone: audio"), "{}", ran.out);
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
    let peak = wav_samples(&wav).iter().fold(0f32, |m, s| m.max(s.abs()));
    // "café # au lait" is 15 bytes.
    assert!((peak - 0.15).abs() < 0.002, "peak {peak}");
}

#[test]
fn text_that_is_not_valid_reaches_its_readers_repaired() {
    let scratch = Scratch::new("text");
    // Bytes that are not UTF-8 reach the reader as valid text.
    scratch.kind(
        "test.broken",
        "kind test.broken\nout text value text\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             let mut raw = [b'a', b'x', b'b'];\n\
             raw[1] = 0xff;\n\
             let bad = unsafe { core::str::from_utf8_unchecked(&raw) };\n\
             p.set_text(OUT_TEXT, bad);\n\
         }\n",
    );
    let patch = scratch.write(
        "broken.oj",
        "node b test.broken\nnode say ctl.print\nwire b.text -> say.text\n",
    );
    let ran = oj(&["render", &patch, "--seconds", "0.2"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("say: a\u{fffd}b"), "{}", ran.out);
}

#[test]
fn a_picture_is_made_checked_and_written_as_a_file() {
    let scratch = Scratch::new("picture");
    // A kind of the author's own type hands bytes to a reader of that type.
    scratch.kind(
        "test.pack",
        "kind test.pack\nout pack value test.pack\nout bad value picture\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             p.new_bytes(OUT_PACK, 100_000)[99_999] = 7;\n\
         }\n",
    );
    scratch.kind(
        "test.unpack",
        "kind test.unpack\nin pack value test.pack\nout value value\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             let pack = p.bytes(IN_PACK);\n\
             p.set(OUT_VALUE, pack.len() as f32 + *pack.last().unwrap_or(&0) as f32);\n\
         }\n",
    );
    let patch = scratch.write(
        "p.oj",
        "node grey picture.fill colour=0.5,0.2,1 width=3 height=2\nnode show picture.out\n\
         node read picture.average\nnode pack test.pack\nnode open test.unpack\n\
         node look ctl.probe rate=10\n\
         wire grey.picture -> show.picture\nwire grey.picture -> read.picture\n\
         wire read.brightness -> look.a\nwire open.value -> look.b\nwire pack.pack -> open.pack\n",
    );
    let dir = scratch.0.join("out");
    let csv = scratch.0.join("v.csv");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--pictures",
        &dir.display().to_string(),
        "--values",
        &csv.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    assert!(
        ran.out
            .contains("(3 by 2, the last of 1 during the render)"),
        "one picture, because the same pixels again are not a change: {}",
        ran.out
    );
    let png = std::fs::read(dir.join("show.png")).unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(&png[16..24], [0, 0, 0, 3, 0, 0, 0, 2], "width and height");
    // The pixels are stored as they are: after the 8 bytes of file mark, the
    // 25 of the first chunk, 8 of the next one's head, 2 of the stream's and
    // 5 of the block's comes the first row's filter byte, then the pixels.
    assert_eq!(
        &png[49..53],
        [188, 124, 255, 255],
        "linear 0.5, 0.2, 1 in sRGB"
    );
    let text = std::fs::read_to_string(&csv).unwrap();
    let last: Vec<f32> = text
        .lines()
        .last()
        .unwrap()
        .split(',')
        .skip(2)
        .map(|v| v.parse().unwrap())
        .collect();
    let expected = 0.2126 * 0.5 + 0.7152 * 0.2 + 0.0722;
    assert!((last[0] - expected).abs() < 0.01, "brightness {}", last[0]);
    assert_eq!(last[1], 100_007.0, "the bytes arrived whole");

    // A wire joins a type of one's own only to the same name.
    let patch = scratch.write(
        "q.oj",
        "node pack test.pack\nnode read picture.average\nwire pack.pack -> read.picture\n",
    );
    let ran = oj(&["check", &patch]);
    assert!(
        ran.err
            .contains("the output carries 'test.pack' and the input takes 'picture'"),
        "{}",
        ran.err
    );

    // A picture whose size does not match its pixels silences its maker.
    scratch.kind(
        "test.torn",
        "kind test.torn\nout picture value picture\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             let pixels = p.new_picture(OUT_PICTURE, 4, 4);\n\
             let head = unsafe { pixels.as_mut_ptr().sub(PICTURE_HEAD) as *mut u32 };\n\
             unsafe { *head = 400 };\n\
         }\n",
    );
    let patch = scratch.write(
        "r.oj",
        "node torn test.torn\nnode show picture.out\nwire torn.picture -> show.picture\n",
    );
    let ran = oj(&["render", &patch, "--seconds", "0.1"]);
    assert!(!ran.ok);
    assert!(ran.err.contains("node 'torn' was silenced"), "{}", ran.err);

    // Nothing of the call that failed is kept: a value that holds on
    // failure holds what the last good call gave it.
    scratch.kind(
        "test.half",
        "kind test.half\nout level value\nout picture value picture\n",
        "pub struct State { calls: u32 }\n\
         pub fn process(s: &mut State, p: &Ports) {\n\
             s.calls += 1;\n\
             p.set(OUT_LEVEL, if s.calls > 2 { 1.0 } else { 0.5 });\n\
             let pixels = p.new_picture(OUT_PICTURE, 4, 4);\n\
             if s.calls > 2 {\n\
                 let head = unsafe { pixels.as_mut_ptr().sub(PICTURE_HEAD) as *mut u32 };\n\
                 unsafe { *head = 400 };\n\
             }\n\
         }\n",
    );
    let patch = scratch.write(
        "h.oj",
        "node half test.half\nnode look ctl.probe rate=100\nwire half.level -> look.a\n",
    );
    let csv = scratch.0.join("h.csv").display().to_string();
    let ran = oj(&["render", &patch, "--seconds", "0.5", "--values", &csv]);
    assert!(ran.err.contains("node 'half' was silenced"), "{}", ran.err);
    let values = std::fs::read_to_string(&csv).unwrap();
    assert!(values.contains(",0.5"), "{values}");
    assert!(!values.lines().any(|l| l.contains(",1,")), "{values}");
}

#[test]
fn a_job_runs_when_its_inputs_change_and_is_answered_from_kept_results() {
    let scratch = Scratch::new("job");
    let store = scratch.0.join("store").display().to_string();
    let square = |body: &str| {
        scratch.kind(
            "test.square",
            "kind test.square\nclock job\nin value value\nin name value text\n\
             out value value\nout text value text\n",
            &format!(
                "pub struct State {{ runs: f32 }}\n\
                 pub fn process(state: &mut State, p: &Ports) {{\n\
                     state.runs += 1.0;\n\
                     let v = p.value(IN_VALUE);\n\
                     p.set(OUT_VALUE, {body} + state.runs / 1000.0);\n\
                     p.write(OUT_TEXT, format_args!(\"{{}} squared\", p.text(IN_NAME)));\n\
                 }}\n"
            ),
        );
    };
    square("v * v");
    let patch = scratch.write(
        "job.oj",
        "node sq test.square value=3 name=\"three\"\nnode look ctl.probe rate=10\n\
         node say ctl.print\nwire sq.value -> look.a\nwire sq.busy -> look.b\n\
         wire sq.progress -> look.c\nwire sq.text -> say.text\n",
    );
    let csv = scratch.0.join("v.csv").display().to_string();
    let run = || {
        let ran = oj_keeping(
            &store,
            &["render", &patch, "--seconds", "1", "--values", &csv],
        );
        assert!(ran.ok, "{}", ran.err);
        let jobs = ran.out.lines().find(|l| l.starts_with("jobs:")).unwrap();
        let rows = std::fs::read_to_string(&csv).unwrap();
        (
            jobs.to_string(),
            rows.lines().last().unwrap().to_string(),
            ran.out,
        )
    };

    // Sixty ticks of the main clock, one run: the inputs never changed. The
    // job starts from a clean state, so its count of runs is 1.
    let (jobs, last, out) = run();
    assert_eq!(jobs, "jobs: 1 ran, 0 answered from kept results");
    assert_eq!(last, "0.900000,look,9.001,0,1,0", "value, busy, progress");
    assert!(out.contains("say: three squared"), "{out}");

    // The same request in a later run is answered without running.
    let (jobs, last, out) = run();
    assert_eq!(jobs, "jobs: 0 ran, 1 answered from kept results");
    assert_eq!(last, "0.900000,look,9.001,0,1,0");
    assert!(out.contains("say: three squared"), "{out}");

    // A new input is a new request, and going back is answered again.
    assert!(oj(&["op", &patch, "set sq.value 4"]).ok);
    assert_eq!(run().0, "jobs: 1 ran, 0 answered from kept results");
    assert!(oj(&["op", &patch, "set sq.value 3"]).ok);
    assert_eq!(run().0, "jobs: 0 ran, 1 answered from kept results");

    // A changed kind never answers with a result of the old one.
    square("v * v * v");
    let (jobs, last, _) = run();
    assert_eq!(jobs, "jobs: 1 ran, 0 answered from kept results");
    assert_eq!(last, "0.900000,look,27.001,0,1,0");

    // A kept result that was damaged is not used.
    for file in std::fs::read_dir(scratch.0.join("store")).unwrap() {
        std::fs::write(file.unwrap().path(), b"not a result").unwrap();
    }
    assert_eq!(run().0, "jobs: 1 ran, 0 answered from kept results");

    // A job that fails is reported and nothing is kept for it.
    square("[0.0][v as usize]");
    for _ in 0..2 {
        let ran = oj_keeping(&store, &["render", &patch, "--seconds", "0.1"]);
        assert!(!ran.ok);
        assert!(ran.err.contains("node 'sq' failed a job"), "{}", ran.err);
        assert!(
            !ran.out.contains("answered from kept results"),
            "{}",
            ran.out
        );
    }

    // A job is a kind with value ports only, and it cannot be a clock too.
    scratch.kind(
        "test.loud",
        "kind test.loud\nclock job\nout audio stream\n",
        "",
    );
    let ran = oj(&["check", &patch]);
    assert!(
        ran.err.contains("a job has value ports only"),
        "{}",
        ran.err
    );
}

/// A worker for the tests: it shouts its text back, reads the file it is
/// told to, and says whether it could connect to a port on this computer.
const WORKER: &str = r#"
use std::io::{BufRead, Read, Write};
fn main() {
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).unwrap() == 0 {
            return;
        }
        let (mut text, mut file, mut port) = (String::new(), String::new(), 0u16);
        loop {
            line.clear();
            input.read_line(&mut line).unwrap();
            let words: Vec<&str> = line.split_whitespace().collect();
            if words[0] == "end" {
                break;
            }
            let mut bytes = vec![0; words[3].parse::<usize>().unwrap() + 1];
            input.read_exact(&mut bytes).unwrap();
            bytes.pop();
            let value = String::from_utf8(bytes).unwrap();
            match words[1] {
                "text" => text = value,
                "file" => file = value,
                _ => port = value.parse::<f32>().unwrap() as u16,
            }
        }
        match text.as_str() {
            "fail" => {
                println!("fail asked to");
                continue;
            }
            "hang" => loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
            },
            _ => {}
        }
        let read = match std::fs::read_to_string(&file) {
            Ok(contents) => contents,
            Err(e) => format!("refused: {:?}", e.kind()),
        };
        // 1 for a TCP connection, 2 more for a UDP socket.
        let reached = std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() as u8
            + 2 * std::net::UdpSocket::bind("127.0.0.1:0").is_ok() as u8
            + 4 * std::env::var_os("OJ_REQUIRE_SANDBOX").is_some() as u8;
        let shout = text.to_uppercase();
        println!("progress 0.5");
        print!("out text text {}\n{}\n", shout.len(), shout);
        print!("out read text {}\n{}\n", read.len(), read);
        print!("out reached number 1\n{}\n", reached);
        println!("done");
        std::io::stdout().flush().unwrap();
    }
}
"#;

#[test]
fn a_worker_runs_a_job_once_it_is_allowed_and_reaches_only_what_it_needs() {
    let scratch = Scratch::new("worker");
    let grants = scratch.0.join("grants").display().to_string();
    let secret = scratch.write("secret.txt", "do not read me");
    let shared = scratch.write("shared/notes.txt", "read me");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let manifest = |needs: &str| {
        format!(
            "kind test.shout\nclock job\nworker ./worker\n{needs}in text value text\n\
             in file value text\nin port value min=0 max=65535\nout text value text\n\
             out read value text\nout reached value\n"
        )
    };
    scratch.kind("test.shout", &manifest(""), WORKER);
    let dir = scratch.0.join("kinds/test.shout");
    let built = Command::new("rustc")
        .args(["-O", "-o"])
        .arg(dir.join("worker"))
        .arg(dir.join("kind.rs"))
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    std::fs::remove_file(dir.join("kind.rs")).unwrap();
    let write = |text: &str, file: &str| {
        scratch.write(
            "w.oj",
            &format!(
                "node shout test.shout text=\"{text}\" file=\"{file}\" port={port}\n\
                 node say ctl.print\nnode saw ctl.print\nnode look ctl.probe rate=10\n\
                 wire shout.text -> say.text\nwire shout.read -> saw.text\n\
                 wire shout.reached -> look.a\n"
            ),
        )
    };
    let patch = write("hello", &secret);
    let csv = scratch.0.join("v.csv").display().to_string();
    let run = |env: &[(&str, &str)]| {
        let mut all = vec![("OJ_GRANTS", grants.as_str())];
        all.extend_from_slice(env);
        oj_with(
            &all,
            &["render", &patch, "--seconds", "0.3", "--values", &csv],
        )
    };
    let reached = || {
        let rows = std::fs::read_to_string(&csv).unwrap();
        rows.lines()
            .last()
            .unwrap()
            .split(',')
            .nth(2)
            .unwrap()
            .to_string()
    };

    // A program on your computer runs only after you allowed it.
    let ran = run(&[]);
    assert!(!ran.ok);
    assert!(
        ran.err.contains("allow it with: oj grant test.shout"),
        "{}",
        ran.err
    );
    let ran = oj_with(&[("OJ_GRANTS", &grants)], &["grant", "test.shout", &patch]);
    assert!(
        ran.ok && ran.out.contains("./worker"),
        "{} {}",
        ran.out,
        ran.err
    );

    let ran = run(&[]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("say: HELLO"), "{}", ran.out);
    assert!(ran.out.contains("jobs: 1 ran"), "{}", ran.out);
    if ran.err.contains(oj::confine::WORKER_UNCONFINED) {
        eprintln!("this kernel cannot confine a worker, so what it reaches is not checked");
    } else {
        // It asked for nothing, so it reads no file of yours and reaches no
        // network, by TCP or by UDP.
        assert!(
            ran.out.contains("saw: refused: PermissionDenied"),
            "{}",
            ran.out
        );
        assert_eq!(reached(), "0");
    }

    // A kind that asks for more is another version: it is allowed again,
    // and then gets what it asked for and nothing else.
    let needs = format!(
        "needs net localhost\nneeds files read {}\n",
        scratch.0.join("shared").display()
    );
    scratch.write("kinds/test.shout/kind.oj", &manifest(&needs));
    let ran = run(&[]);
    assert!(!ran.ok);
    assert!(
        ran.err.contains("needs: net localhost; files read"),
        "{}",
        ran.err
    );
    assert!(oj_with(&[("OJ_GRANTS", &grants)], &["grant", "test.shout", &patch]).ok);
    let ran = run(&[]);
    assert!(ran.ok, "{}", ran.err);
    assert_eq!(reached(), "3", "the network was asked for and allowed");
    // Your settings for oj are not the worker's to read: it sees only the
    // names its kind asked for.
    let strict = run(&[("OJ_REQUIRE_SANDBOX", "1")]);
    if strict.ok {
        assert_eq!(reached(), "3", "the worker saw OJ_REQUIRE_SANDBOX");
    } else {
        assert!(
            strict.err.contains(oj::confine::WORKER_UNCONFINED),
            "{}",
            strict.err
        );
    }
    if !ran.err.contains(oj::confine::WORKER_UNCONFINED) {
        assert!(
            ran.out.contains("saw: refused: PermissionDenied"),
            "{}",
            ran.out
        );
    }
    write("hello", &shared);
    let ran = run(&[]);
    assert!(ran.out.contains("saw: read me"), "{} {}", ran.out, ran.err);

    // A worker that fails or never answers fails the job.
    write("fail", &shared);
    let ran = run(&[]);
    assert!(!ran.ok);
    assert!(
        ran.err
            .contains("node 'shout' failed a job: the worker failed: asked to"),
        "{}",
        ran.err
    );
    write("hang", &shared);
    let ran = run(&[("OJ_JOB_SECONDS", "1")]);
    assert!(!ran.ok);
    assert!(
        ran.err.contains("the worker did not finish in 1 s"),
        "{}",
        ran.err
    );
    // A worker that stops reading does not hold the engine past its time,
    // however much there was to send.
    scratch.write(
        "kinds/test.deaf/kind.oj",
        "kind test.deaf\nclock job\nworker sleep 600\nin text value text\nout n value\n",
    );
    scratch.write(
        "kinds/test.deaf/README.md",
        "Never reads what it is sent.\n",
    );
    let patch = scratch.write(
        "deaf.oj",
        &format!("node deaf test.deaf text=\"{}\"\n", "much ".repeat(100_000)),
    );
    assert!(oj_with(&[("OJ_GRANTS", &grants)], &["grant", "test.deaf", &patch]).ok);
    let started = std::time::Instant::now();
    let ran = oj_with(
        &[("OJ_GRANTS", &grants), ("OJ_JOB_SECONDS", "1")],
        &["render", &patch, "--seconds", "0.1"],
    );
    assert!(!ran.ok);
    assert!(
        ran.err.contains("the worker did not finish in 1 s"),
        "{}",
        ran.err
    );
    assert!(started.elapsed().as_secs() < 30, "the render came back");

    // A worker that leaves an output out fails its job: nothing stale is
    // kept as its result. And a hidden file is part of what was allowed.
    scratch.write(
        "kinds/test.half/kind.oj",
        "kind test.half\nclock job\nworker sh ./.run\nin n value\nout a value\nout b value\n",
    );
    scratch.write("kinds/test.half/README.md", "Sends one output of two.\n");
    let hidden = scratch.write(
        "kinds/test.half/.run",
        "while read line; do case \"$line\" in end) printf 'out a number 1\\n1\\ndone\\n';; esac; done\n",
    );
    let patch = scratch.write("half.oj", "node half test.half n=1\n");
    let granted = [("OJ_GRANTS", grants.as_str())];
    assert!(oj_with(&granted, &["grant", "test.half", &patch]).ok);
    let ran = oj_with(&granted, &["render", &patch, "--seconds", "0.1"]);
    assert!(!ran.ok);
    assert!(
        ran.err.contains("its worker did not send the output 'b'"),
        "{}",
        ran.err
    );
    std::fs::write(&hidden, "exit 0\n").unwrap();
    let ran = oj_with(&granted, &["render", &patch, "--seconds", "0.1"]);
    assert!(ran.err.contains("oj grant test.half"), "{}", ran.err);
    drop(listener);
}

#[test]
fn a_job_starts_from_clean_outputs_whatever_another_node_wrote() {
    let scratch = Scratch::new("clean");
    // The kind writes its output only when asked to.
    scratch.kind(
        "test.maybe",
        "kind test.maybe\nclock job\nin write value default=0 min=0 max=1\nout n value\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    if p.value(IN_WRITE) > 0.5 {\n        p.set(OUT_N, 9.0);\n    }\n}\n",
    );
    let patch = scratch.write(
        "clean.oj",
        "node a test.maybe write=1\nnode b test.maybe\nnode pa ctl.probe\nnode pb ctl.probe\nwire a.n -> pa.a\nwire b.n -> pb.a\n",
    );
    let csv = scratch.0.join("values.csv").display().to_string();
    let ran = oj(&["render", &patch, "--seconds", "0.1", "--values", &csv]);
    assert!(ran.ok, "{}", ran.err);
    let values = std::fs::read_to_string(&csv).unwrap();
    assert!(
        values.lines().any(|l| l.contains("pa") && l.contains(",9")),
        "{values}"
    );
    assert!(
        !values.lines().any(|l| l.contains("pb") && l.contains(",9")),
        "{values}"
    );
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

#[test]
fn build_fills_a_folder_with_what_a_page_needs_to_run_the_kinds() {
    let scratch = Scratch::new("for-a-page");
    scratch.kind(
        "test.local",
        "kind test.local\nout audio stream\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.output(OUT_AUDIO)[0] = 1.0;\n}\n",
    );
    let patch = scratch.write("local.oj", "node l test.local\n");
    let out = scratch.0.join("page");
    let ran = oj(&["build", &patch, "--out", &out.display().to_string()]);
    assert!(ran.ok, "{}", ran.err);
    let has = |name: &str| out.join(name).is_file();
    // A built kind has its manifest and its module, a host kind its
    // manifest alone, and a kind made of a patch the patch inside it.
    assert!(has("test.local.oj") && has("test.local.wasm"));
    assert!(has("audio.out.oj") && !has("audio.out.wasm"));
    assert!(has("audio.sweep.oj") && has("audio.sweep.patch.oj") && !has("audio.sweep.wasm"));
    let module = std::fs::read(out.join("test.local.wasm")).unwrap();
    assert_eq!(&module[..4], b"\0asm");
    let listed = std::fs::read_to_string(out.join("kinds.txt")).unwrap();
    assert!(listed.lines().any(|id| id == "test.local"), "{listed}");
    assert!(listed.lines().any(|id| id == "audio.out"), "{listed}");

    // A patch that lies where a kind's file would be written is left alone.
    let text = "node o audio.out\n";
    let named = scratch.write("audio.out.oj", text);
    let ran = oj(&["build", &named, "--out", &scratch.0.display().to_string()]);
    assert!(!ran.ok, "{}", ran.out);
    assert!(ran.err.contains("over the patch itself"), "{}", ran.err);
    assert_eq!(std::fs::read_to_string(&named).unwrap(), text);
    assert!(!scratch.0.join("kinds.txt").exists());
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

#[test]
fn kinds_json_says_which_kinds_are_shipped_and_which_the_patch_pins() {
    let scratch = Scratch::new("kindmarks");
    scratch.write(
        "kinds/my.tone/kind.oj",
        "kind my.tone\nin level value default=0.5 min=0 max=1 -> osc.level\nout audio stream <- osc.audio\n",
    );
    scratch.write("kinds/my.tone/patch.oj", "node osc audio.sine freq=220\n");
    scratch.write("kinds/my.tone/README.md", "A sine.\n");
    scratch.write(
        "kinds/my.other/kind.oj",
        "kind my.other\nout audio stream <- osc.audio\n",
    );
    scratch.write("kinds/my.other/patch.oj", "node osc audio.sine freq=330\n");
    scratch.write("kinds/my.other/README.md", "Another sine.\n");
    let patch = scratch.write(
        "song.oj",
        "node a my.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let line_of = |out: &str, id: &str| {
        out.lines()
            .find(|l| l.contains(&format!("\"id\":\"{id}\"")))
            .unwrap_or_else(|| panic!("{id} is not listed: {out}"))
            .to_string()
    };
    let listed = oj(&["kinds", &patch, "--json"]);
    assert!(listed.ok, "{}", listed.err);
    // Shipped: a kind of the shipped folder, and a host kind that is no plugin.
    assert!(line_of(&listed.out, "audio.sine").contains("\"shipped\":true"));
    assert!(line_of(&listed.out, "audio.out").contains("\"shipped\":true"));
    // A kind of the project is neither, until the patch pins it.
    let tone = line_of(&listed.out, "my.tone");
    assert!(
        !tone.contains("\"shipped\"") && !tone.contains("\"pinned\""),
        "{tone}"
    );
    assert!(oj(&["pin", &patch]).ok);
    let listed = oj(&["kinds", &patch, "--json"]);
    assert!(line_of(&listed.out, "my.tone").contains("\"pinned\":true"));
    // A kind the patch does not use is not pinned by `oj pin`.
    assert!(!line_of(&listed.out, "my.other").contains("\"pinned\""));
}

#[test]
fn a_kind_made_of_a_patch_is_used_like_any_other() {
    let scratch = Scratch::new("patchkind");
    scratch.write(
        "kinds/my.tone/kind.oj",
        "kind my.tone\nin level value default=0.5 min=0 max=1 -> osc.level\nout audio stream <- quiet.audio\n",
    );
    scratch.write(
        "kinds/my.tone/patch.oj",
        "node osc audio.sine freq=220\nnode quiet audio.gain gain=0.5\nwire osc.audio -> quiet.audio\n",
    );
    scratch.write("kinds/my.tone/README.md", "A sine at half its level.\n");
    let patch = scratch.write(
        "song.oj",
        "node a my.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let peak = || {
        let ran = oj(&["render", &patch, "--seconds", "0.1"]);
        assert!(ran.ok, "{}", ran.err);
        let at = ran.out.find("peak ").unwrap() + 5;
        ran.out[at..at + 5].parse::<f32>().unwrap()
    };
    assert!((peak() - 0.25).abs() < 0.01, "0.5 inside, halved");
    assert!(oj(&["op", &patch, "set a.level 0.8"]).ok);
    assert!(
        (peak() - 0.4).abs() < 0.01,
        "the node's own port reaches inside"
    );

    // A setting outside the kind's own range is refused in its own words.
    let ran = oj(&["op", &patch, "set a.level 2"]);
    assert!(
        !ran.ok && ran.err.contains("level=2 is outside 0..1"),
        "{}",
        ran.err
    );

    let listed = oj(&["kinds", &patch, "--json"]);
    let line = listed
        .out
        .lines()
        .find(|l| l.contains("\"my.tone\""))
        .unwrap();
    assert!(line.contains("\"patch\":true"), "{line}");
    let clocks = oj(&["check", &patch, "--clocks"]);
    assert!(clocks.out.contains("a/osc: audio"), "{}", clocks.out);

    // A port that leads nowhere is reported with the kind's name.
    scratch.write(
        "kinds/my.tone/kind.oj",
        "kind my.tone\nin level value default=0.5 min=0 max=1 -> osc.loud\nout audio stream <- quiet.audio\n",
    );
    let ran = oj(&["check", &patch]);
    assert!(
        !ran.ok && ran.err.contains("kind 'my.tone': port 'level' -> osc.loud"),
        "{}",
        ran.err
    );
    // And a kind whose ports lead inside needs its patch.
    std::fs::remove_file(scratch.0.join("kinds/my.tone/patch.oj")).unwrap();
    let ran = oj(&["check", &patch]);
    assert!(!ran.ok && ran.err.contains("patch.oj"), "{}", ran.err);
}

/// An `oj serve` that is ended when the test is.
struct Serving(std::process::Child);

impl Serving {
    /// Serve `patch` and wait until the engine listens.
    fn start(patch: &str, more: &[&str]) -> Serving {
        Serving::start_with(&[], patch, more)
    }

    /// The same with these environment variables set.
    fn start_with(env: &[(&str, &str)], patch: &str, more: &[&str]) -> Serving {
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch])
            .args(more)
            .env("OJ_STORE", "")
            .envs(env.iter().copied())
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let serving = Serving(child);
        let sock = format!("{patch}.sock");
        until("the engine listens", || Path::new(&sock).exists());
        serving
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Wait until `done` is true, for at most a minute.
fn until(what: &str, mut done: impl FnMut() -> bool) {
    let started = std::time::Instant::now();
    while !done() {
        assert!(
            started.elapsed().as_secs() < 60,
            "waited too long for: {what}"
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// The last number the engine said for a watched port.
fn watched(patch: &str, port: &str) -> f32 {
    let ran = oj(&["tell", patch, "watch", port, "--listen", "0.2"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let last = ran.out.lines().rfind(|l| l.starts_with("value ")).unwrap();
    last.rsplit(' ').next().unwrap().parse().unwrap()
}

const COUNTS: &str = "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    p.set(OUT_N, s.n as f32 + BASE);\n    if p.frames > 0 { s.n += 1; }\n}\n";

#[test]
fn a_served_patch_takes_ops_and_says_what_it_does() {
    let scratch = Scratch::new("serve");
    let patch = scratch.write(
        "live.oj",
        "# A title that stays.\nnode lfo ctl.lfo rate=2\nnode half ctl.scale high=0.5\nwire lfo.value -> half.value\n",
    );
    let _serving = Serving::start(&patch, &[]);

    // An op is applied to what runs and to the file, and answered with the
    // op that undoes it.
    let ran = oj(&["tell", &patch, "set half.high 0.25"]);
    assert_eq!(
        ran.out,
        "op set half.high 0.25\nundo set half.high 0.5\nok\n"
    );
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(text.starts_with("# A title that stays.\n") && text.ends_with("set half.high 0.25\n"));

    // A refused op changes neither.
    let ran = oj(&["tell", &patch, "wire half.value -> lfo.nothing"]);
    assert!(!ran.ok);
    assert!(
        ran.out
            .contains("why wire half.value -> lfo.nothing: kind 'ctl.lfo' has no input 'nothing'"),
        "{}",
        ran.out
    );
    assert!(ran.out.ends_with("refused\n"), "{}", ran.out);
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), text);

    // A watched port is said at once and then as it changes.
    let ran = oj(&["tell", &patch, "watch half.value", "--listen", "0.5"]);
    let values: Vec<f32> = ran
        .out
        .lines()
        .filter_map(|l| l.strip_prefix("value half.value ")?.parse().ok())
        .collect();
    assert!(values.len() > 5, "{}", ran.out);
    assert!(
        values.iter().all(|v| (0.0..=0.25).contains(v)),
        "{values:?}"
    );
    assert!(values.iter().any(|v| *v > 0.15), "it moves: {values:?}");
    for (request, expected) in [
        ("watch half.loud", "kind 'ctl.scale' has no output 'loud'"),
        ("watch gone.value", "there is no node 'gone'"),
        ("dance", "unknown request 'dance'"),
    ] {
        let ran = oj(&["tell", &patch, request]);
        assert!(
            !ran.ok && ran.out.contains(expected),
            "{request}: {}",
            ran.out
        );
    }

    // Every client hears every op, whoever sent it.
    let listener = {
        let patch = patch.clone();
        std::thread::spawn(move || oj(&["tell", &patch, "check", "--listen", "1.5"]))
    };
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(oj(&["tell", &patch, "node extra ctl.lfo"]).ok);
    let heard = listener.join().unwrap().out;
    assert!(
        heard.starts_with("ok\n") && heard.contains("op node extra ctl.lfo"),
        "{heard}"
    );
    let ran = oj(&["tell", &patch, "patch"]);
    assert!(ran.out.contains("is node extra ctl.lfo\n"), "{}", ran.out);

    // The layout is edited through the same door and kept in its file.
    let ran = oj(&["tell", &patch, "layout node extra place x=40 y=80"]);
    assert!(ran.ok && ran.out.contains("undo del extra"), "{}", ran.out);
    let ran = oj(&["tell", &patch, "layout node other audio.saw"]);
    assert!(!ran.ok && ran.out.contains("unknown kind"), "{}", ran.out);
    let ran = oj(&["tell", &patch, "layout"]);
    assert_eq!(ran.out, "at node extra place x=40 y=80\nok\n");
    let kept = std::fs::read_to_string(format!("{patch}.layout")).unwrap();
    assert_eq!(kept, "node extra place x=40 y=80\n");

    // A patch file that cannot be read is not written over by an op.
    let was = std::fs::read(&patch).unwrap();
    std::fs::write(&patch, [0xff, 0xfe, b'\n']).unwrap();
    let ran = oj(&["tell", &patch, "node lost ctl.lfo"]);
    assert!(
        !ran.ok && ran.out.contains("the patch file cannot be read"),
        "{}",
        ran.out
    );
    assert_eq!(std::fs::read(&patch).unwrap(), [0xff, 0xfe, b'\n']);
    std::fs::write(&patch, &was).unwrap();
    until("the patch file is in use again", || {
        oj(&["tell", &patch, "node found ctl.lfo"]).ok
    });

    // `stop` ends the service and takes its socket away.
    assert!(oj(&["tell", &patch, "stop"]).ok);
    until("the socket is gone", || {
        !Path::new(&format!("{patch}.sock")).exists()
    });
    let ran = oj(&["tell", &patch, "check"]);
    assert!(
        !ran.ok && ran.err.contains("no engine is serving"),
        "{}",
        ran.err
    );
}

#[test]
fn a_served_patch_follows_its_file_and_its_kinds() {
    let scratch = Scratch::new("servefiles");
    let manifest = "kind test.count\nclock own\nin rate value default=50\nout n value\n";
    scratch.kind("test.count", manifest, &COUNTS.replace("BASE", "0.0"));
    let text = "node c test.count\nnode half ctl.scale high=0.5\n";
    let patch = scratch.write("live.oj", text);
    let _serving = Serving::start(&patch, &[]);
    until("the count runs", || watched(&patch, "c.n") > 10.0);

    // The file is edited by something else: the engine takes it over, and
    // the nodes that stay keep their state.
    let before = watched(&patch, "c.n");
    scratch.write("live.oj", &format!("{text}node more ctl.lfo\n"));
    until("the new node is there", || {
        oj(&["tell", &patch, "watch more.value"]).ok
    });
    assert!(watched(&patch, "c.n") > before, "the count went on");

    // A file that does not compile is reported, and the patch as it was
    // keeps running.
    let listener = {
        let patch = patch.clone();
        // Long enough for a loaded machine to look at the file and read it.
        std::thread::spawn(move || oj(&["tell", &patch, "check", "--listen", "6"]))
    };
    std::thread::sleep(std::time::Duration::from_millis(300));
    scratch.write("live.oj", &format!("{text}node more no.such.kind\n"));
    let heard = listener.join().unwrap().out;
    assert!(
        heard.contains("problem node 'more': unknown kind 'no.such.kind'"),
        "{heard}"
    );
    assert!(
        oj(&["tell", &patch, "watch more.value"]).ok,
        "the old patch runs"
    );
    let ran = oj(&["tell", &patch, "check"]);
    assert!(
        !ran.ok && ran.out.contains("differs from the patch that runs"),
        "{}",
        ran.out
    );
    scratch.write("live.oj", text);
    until("the file is in use again", || {
        oj(&["tell", &patch, "check"]).ok
    });

    // The kind's source changes: the rebuilt kind takes the place of the old
    // one, and its nodes keep their state because it is laid out the same.
    let before = watched(&patch, "c.n");
    scratch.write(
        "kinds/test.count/kind.rs",
        &COUNTS.replace("BASE", "100000.0"),
    );
    until("the rebuilt kind runs", || {
        watched(&patch, "c.n") >= 100_000.0
    });
    let after = watched(&patch, "c.n");
    assert!(
        after > 100_000.0 + before,
        "the count went on: {before} then {after}"
    );

    // A kind that no longer builds is reported and the old one keeps running.
    let listener = {
        let patch = patch.clone();
        std::thread::spawn(move || oj(&["tell", &patch, "check", "--listen", "5"]))
    };
    std::thread::sleep(std::time::Duration::from_millis(300));
    scratch.write(
        "kinds/test.count/kind.rs",
        "pub struct State;\nthis is not rust\n",
    );
    let heard = listener.join().unwrap().out;
    assert!(heard.contains("problem "), "{heard}");
    let still = watched(&patch, "c.n");
    assert!(still > after, "the kind that built keeps counting: {still}");
}

#[test]
fn a_served_patch_on_tcp_takes_only_who_knows_the_word() {
    use std::io::{Read, Write};
    let scratch = Scratch::new("servetcp");
    let patch = scratch.write("live.oj", "node lfo ctl.lfo\n");
    let refused = oj(&["serve", &patch, "--tcp", "0.0.0.0:0"]);
    assert!(
        !refused.ok && refused.err.contains("this computer only"),
        "{}",
        refused.err
    );

    let _serving = Serving::start(&patch, &["--tcp", "127.0.0.1:0"]);
    let found = std::fs::read_to_string(format!("{patch}.sock")).unwrap();
    let address = found.split_whitespace().next().unwrap();
    // A client that reads the file gets in.
    assert!(oj(&["tell", &patch, "set lfo.rate 3"]).ok);
    // A web page that posts to the port does not: it cannot know the word,
    // and what it sends is not a greeting.
    for opening in [
        "POST / HTTP/1.1\r\n\r\nset lfo.rate 9\n",
        "hello oj 1\nset lfo.rate 9\n",
    ] {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        stream.write_all(opening.as_bytes()).unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        assert!(answer.starts_with("refused"), "{opening:?} gave {answer:?}");
    }
    let ran = oj(&["tell", &patch, "patch"]);
    assert!(
        ran.out.contains("is node lfo ctl.lfo rate=3"),
        "{}",
        ran.out
    );
}

#[test]
fn a_main_clock_that_starts_late_does_not_make_up_for_lost_time() {
    let scratch = Scratch::new("lateclock");
    let path = PathBuf::from(scratch.write("late.oj", TONE));
    let program = |text: &str| {
        let loaded = oj::parse(&path, text, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        (program, loaded.library)
    };
    let (silent, library) = program(TONE);
    assert!(silent.main.is_empty(), "nothing is on the main clock yet");
    let mut player = oj::play::Player::new(silent, &library, 48_000).unwrap();
    player.prime();
    // Two seconds pass with nothing on the main clock.
    for _ in 0..1500 {
        player.advance(oj::BLOCK, &mut |_, _| {});
    }
    let (busy, library) = program(&format!(
        "{TONE}node plasma picture.plasma width=8 height=8\n"
    ));
    assert!(!busy.main.is_empty(), "the new node is on the main clock");
    player.swap(busy, &library).unwrap();
    let mut ticks = Vec::new();
    player.advance(oj::BLOCK, &mut |_, at| ticks.push(at));
    assert!(ticks.len() <= 1, "ticks of the idle time ran: {ticks:?}");
    for _ in 0..750 {
        player.advance(oj::BLOCK, &mut |_, at| ticks.push(at));
    }
    assert!(
        ticks[0] >= 2.0,
        "the first tick is in the past: {}",
        ticks[0]
    );
    assert!(
        (58..=62).contains(&ticks.len()),
        "{} ticks in a second",
        ticks.len()
    );
}

#[test]
fn a_served_job_runs_again_when_its_kind_is_rebuilt() {
    let scratch = Scratch::new("servejob");
    let manifest = "kind test.times\nclock job\nin v value\nout by value\n";
    let source = "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.set(OUT_BY, p.value(IN_V) * FACTOR);\n}\n";
    scratch.kind("test.times", manifest, &source.replace("FACTOR", "10.0"));
    let patch = scratch.write("job.oj", "node j test.times v=2\n");
    let _serving = Serving::start(&patch, &[]);
    until("the job ran", || watched(&patch, "j.by") == 20.0);
    // The inputs stay as they are, and the kind is another one.
    scratch.write(
        "kinds/test.times/kind.rs",
        &source.replace("FACTOR", "100.0"),
    );
    until("the rebuilt job ran", || watched(&patch, "j.by") == 200.0);

    // The kind goes away while its output is watched: the engine says so
    // and keeps running the patch it has.
    std::fs::rename(
        scratch.0.join("kinds/test.times"),
        scratch.0.join("kinds/away"),
    )
    .unwrap();
    until("the missing kind is seen", || {
        !oj(&["tell", &patch, "check"]).ok
    });
    assert_eq!(watched(&patch, "j.by"), 200.0, "the old program runs");
}

#[test]
fn an_op_right_after_a_save_keeps_what_was_saved() {
    let scratch = Scratch::new("serverace");
    let patch = scratch.write("race.oj", "node a ctl.lfo\n");
    let _serving = Serving::start(&patch, &[]);
    for round in 0..5 {
        // Something else saves the file, and an op comes before the engine
        // has looked at the file again.
        let mut text = std::fs::read_to_string(&patch).unwrap();
        text.push_str(&format!("node saved{round} ctl.lfo\n"));
        std::fs::write(&patch, &text).unwrap();
        let ran = oj(&["tell", &patch, &format!("node op{round} ctl.lfo")]);
        assert!(ran.ok, "{} {}", ran.out, ran.err);
        let text = std::fs::read_to_string(&patch).unwrap();
        assert!(
            text.contains(&format!("node saved{round} "))
                && text.contains(&format!("node op{round} ")),
            "round {round}: {text}"
        );
        assert!(
            oj(&["tell", &patch, &format!("watch saved{round}.value")]).ok,
            "the saved node runs"
        );
    }
}

#[test]
fn stereo_is_carried_and_converted_without_being_asked() {
    let scratch = Scratch::new("stereo");
    // One sine hard left through a gain, which takes one or two channels
    // and gives what it got.
    let patch = scratch.write(
        "side.oj",
        "node osc audio.sine level=0.5\nnode side audio.pan pan=-1\nnode half audio.gain gain=0.5\nnode out audio.out\n\
         wire osc.audio -> side.audio\nwire side.audio -> half.audio\nwire half.audio -> out.audio\n",
    );
    let wav = scratch.0.join("out.wav");
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let bytes = std::fs::read(&wav).unwrap();
    assert_eq!(
        u16::from_le_bytes([bytes[22], bytes[23]]),
        2,
        "two channels"
    );
    assert_eq!(
        bytes.len(),
        44 + 24_000 * 2 * 4,
        "half a second of two channels"
    );
    let samples = wav_samples(&wav);
    let peak = |side: usize| {
        let frames = samples.as_chunks::<2>().0.iter().skip(4_800);
        frames.fold(0f32, |m, frame| m.max(frame[side].abs()))
    };
    assert!(
        (peak(0) - 0.25).abs() < 0.01,
        "left is the whole sound: {}",
        peak(0)
    );
    assert!(peak(1) < 0.001, "right is silent: {}", peak(1));

    // A stereo sound into a mono input: the compiler puts a converter on
    // the wire and says so.
    let patch = scratch.write(
        "down.oj",
        "node osc audio.sine level=0.5\nnode side audio.pan pan=-1\nnode lp audio.lowpass cutoff=20000\nnode out audio.out\n\
         wire osc.audio -> side.audio\nwire side.audio -> lp.audio\nwire lp.audio -> out.audio\n",
    );
    let ran = oj(&["check", &patch, "--formats"]);
    assert!(
        ran.out
            .contains("side.audio -> lp.audio: 2 channels, made 1 channel by audio.mono"),
        "{}",
        ran.out
    );
    assert!(
        ran.out.contains("lp.audio -> out.audio: 1 channel"),
        "{}",
        ran.out
    );
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let bytes = std::fs::read(&wav).unwrap();
    assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 1, "one channel");
    let late = &wav_samples(&wav)[4_800..];
    let peak = late.iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!((peak - 0.25).abs() < 0.02, "half of one side: {peak}");

    // A mono and a stereo output together are heard in stereo, the mono
    // one on both sides.
    let patch = scratch.write(
        "both.oj",
        "node a audio.sine freq=200 level=0.25\nnode b audio.sine freq=300 level=0.25\nnode side audio.pan pan=1\n\
         node one audio.out\nnode two audio.out\n\
         wire a.audio -> one.audio\nwire b.audio -> side.audio\nwire side.audio -> two.audio\n",
    );
    let ran = oj(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.ok, "{}", ran.err);
    let samples = wav_samples(&wav);
    let peak = |side: usize| {
        let frames = samples.as_chunks::<2>().0.iter().skip(4_800);
        frames.fold(0f32, |m, frame| m.max(frame[side].abs()))
    };
    assert!(
        (peak(0) - 0.25).abs() < 0.01,
        "left has the mono sound only: {}",
        peak(0)
    );
    assert!(peak(1) > 0.4, "right has both: {}", peak(1));

    // The kinds say what they take.
    let listed = oj(&["kinds", "--json"]);
    assert!(
        listed.out.contains(r#"{"name":"audio","flow":"stream","type":"audio","formats":["1","2"],"as":"audio","fail":"zero"}"#),
        "{}",
        listed.out
    );
    assert!(
        listed.out.contains(r#""converts":["audio","2","1"]"#),
        "{}",
        listed.out
    );
}

#[test]
fn two_copies_edited_apart_merge_into_the_same_patch() {
    let scratch = Scratch::new("merge");
    let base = "# song\nnode osc audio.saw freq=110\nnode lp audio.lowpass\nnode g audio.gain\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> g.audio\nwire g.audio -> out.audio\n";
    let a = scratch.write("a/song.oj", base);
    let anna = |args: &[&str]| oj_with(&[("OJ_PEER", "anna")], args);
    let ben = |args: &[&str]| oj_with(&[("OJ_PEER", "ben")], args);
    let pause = || std::thread::sleep(std::time::Duration::from_millis(20));

    // Anna starts the log and gives Ben the patch with it.
    let ran = anna(&["merge", &a]);
    assert!(
        ran.ok && ran.out.contains("log started"),
        "{} {}",
        ran.out,
        ran.err
    );
    let log = |patch: &str| std::fs::read_to_string(format!("{patch}.log")).unwrap();
    let b = scratch.write("b/song.oj", base);
    scratch.write("b/song.oj.log", &log(&a));

    // Both edit. They set the same input; Ben, who is later, wins it.
    pause();
    for op in [["set", "lp.cutoff", "800"], ["set", "osc.freq", "220"]] {
        assert!(anna(&[&["op", &a], &op[..]].concat()).ok);
    }
    pause();
    for line in [
        "set osc.freq 330",
        "unwire g.audio",
        "unwire out.audio",
        "del g",
        "wire lp.audio -> out.audio",
    ] {
        let words: Vec<&str> = ["op", &b].into_iter().chain(line.split(' ')).collect();
        let ran = ben(&words);
        assert!(ran.ok, "{line}: {}", ran.err);
    }

    // A copy whose log is behind its file is sent back to be brought up to date.
    let ran = anna(&["merge", &a, &b]);
    assert!(
        !ran.ok && ran.err.contains("does not know yet"),
        "{}",
        ran.err
    );
    assert!(ben(&["merge", &b]).out.contains("took in"));

    let ran = anna(&["merge", &a, &b]);
    assert!(ran.ok, "{}", ran.err);
    for change in ["del g", "set osc.freq 330", "wire lp.audio -> out.audio"] {
        assert!(ran.out.contains(change), "{}", ran.out);
    }
    let ran = ben(&["merge", &b, &a]);
    assert!(
        ran.ok && ran.out.contains("set lp.cutoff 800"),
        "{} {}",
        ran.out,
        ran.err
    );

    // Both hold the same patch and the same log, and a second merge finds
    // nothing new.
    assert_eq!(log(&a), log(&b));
    let patch = |path: &str| {
        assert!(oj(&["fmt", path]).ok);
        let mut lines: Vec<String> = std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect();
        lines.sort();
        lines
    };
    assert_eq!(patch(&a), patch(&b));
    assert!(patch(&a).contains(&"node osc audio.saw freq=330".to_string()));
    assert!(!patch(&a).iter().any(|l| l.contains(" g ")));
    assert!(anna(&["merge", &a, &b]).out.contains("nothing new"));
    assert!(oj(&["check", &a]).ok);
}

#[test]
fn a_refused_swap_leaves_the_patch_as_it_was() {
    let scratch = Scratch::new("swap-refused");
    let patch = scratch.write(
        "swap.oj",
        "node osc audio.saw\nnode d audio.distortion level=1.5\nnode out audio.out\n\
         wire osc.audio -> d.audio\nwire d.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    // A sine has no audio input, so the first wire goes; and its level
    // goes no higher than 1, so the swap is refused.
    let ran = oj(&["tell", &patch, "kind d audio.sine"]);
    assert!(!ran.out.contains("op kind"), "{}", ran.out);
    let ran = oj(&["tell", &patch, "check"]);
    assert!(
        ran.ok && !ran.out.contains("differs"),
        "{} {}",
        ran.out,
        ran.err
    );
}

#[test]
fn many_ops_in_one_request_are_one_edit_all_or_none() {
    let scratch = Scratch::new("many-ops");
    let patch = scratch.write(
        "many.oj",
        "node osc audio.saw freq=110\nnode lfo ctl.lfo\nnode f audio.lowpass\nnode out audio.out\n\
         wire osc.audio -> f.audio\nwire lfo.value -> f.cutoff\nwire f.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    // Part way through, the patch would not compile: only the whole is checked.
    let ran = oj(&[
        "tell",
        &patch,
        "ops unwire f.audio; wire lfo.value -> f.audio; kind f audio.gain; unwire f.audio; \
         wire osc.audio -> f.audio; del lfo",
    ]);
    assert_eq!(
        ran.out,
        "op unwire f.audio\nop wire lfo.value -> f.audio\nop kind f audio.gain\nop unwire f.cutoff\n\
         op unwire f.audio\nop wire osc.audio -> f.audio\nop del lfo\n\
         undo node lfo ctl.lfo\nundo unwire f.audio\nundo wire lfo.value -> f.audio\n\
         undo kind f audio.lowpass\nundo wire lfo.value -> f.cutoff\nundo unwire f.audio\n\
         undo wire osc.audio -> f.audio\nundos 1 1 2 1 1 1\nok\n",
        "{}",
        ran.err
    );
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(
        text.ends_with("kind f audio.gain\nunwire f.audio\nwire osc.audio -> f.audio\ndel lfo\n"),
        "{text}"
    );
    // One that does not apply, or leaves a patch that does not compile, and
    // none is made; nor does an op hide behind a comment.
    for ops in [
        "set osc.freq 220; del gone",
        "set osc.freq 220; node d audio.sine; wire d.freq -> f.audio",
        "set osc.freq 220 # ; del osc",
        "",
    ] {
        let ran = oj(&["tell", &patch, &format!("ops {ops}")]);
        assert!(
            ran.out.starts_with("why ") && ran.out.ends_with("refused\n"),
            "{ops}: {}",
            ran.out
        );
        assert_eq!(std::fs::read_to_string(&patch).unwrap(), text, "{ops}");
    }
    let ran = oj(&["tell", &patch, "check"]);
    assert!(ran.ok && !ran.out.contains("differs"), "{}", ran.out);
    // The undo lines are an edit too, which makes the patch what it was.
    let undo =
        "node lfo ctl.lfo; unwire f.audio; wire lfo.value -> f.audio; kind f audio.lowpass; \
                wire lfo.value -> f.cutoff; unwire f.audio; wire osc.audio -> f.audio";
    let ran = oj(&["tell", &patch, &format!("ops {undo}")]);
    assert!(ran.out.ends_with("\nok\n"), "{}", ran.out);
}

#[test]
fn a_kind_op_swaps_a_node_in_place_and_says_what_it_dropped() {
    let scratch = Scratch::new("swap");
    let patch = scratch.write(
        "swap.oj",
        "node osc audio.saw freq=110 level=0.3\nnode lfo ctl.lfo rate=2\nnode sc ctl.scale low=200 high=2000\n\
         node f audio.lowpass\nnode out audio.out\nwire osc.audio -> f.audio\nwire lfo.value -> sc.value\n\
         wire sc.value -> f.cutoff\nwire f.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    // A gain has an audio input and output like the lowpass, and no cutoff:
    // the wire into the cutoff is dropped, and said as its own op.
    let ran = oj(&["tell", &patch, "kind f audio.gain"]);
    assert_eq!(
        ran.out,
        "op kind f audio.gain\nop unwire f.cutoff\nundo kind f audio.lowpass\nundo wire sc.value -> f.cutoff\nok\n"
    );
    // The file has the one line, and reads back as the patch that runs.
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(
        text.ends_with("wire f.audio -> out.audio\nkind f audio.gain\n"),
        "{text}"
    );
    let ran = oj(&["check", &patch]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let ran = oj(&["tell", &patch, "check"]);
    assert!(
        ran.ok && !ran.out.contains("differs"),
        "{} {}",
        ran.out,
        ran.err
    );
    // The values a sine has alike are kept: nothing is dropped.
    let ran = oj(&["tell", &patch, "kind osc audio.sine"]);
    assert_eq!(
        ran.out,
        "op kind osc audio.sine\nundo kind osc audio.saw\nok\n"
    );
    // Undone in the order given, it is the patch it was.
    for line in [
        "kind f audio.lowpass",
        "wire sc.value -> f.cutoff",
        "kind osc audio.saw",
    ] {
        let ran = oj(&["tell", &patch, line]);
        assert!(ran.ok, "{line}: {}", ran.out);
    }
    drop(_serving);
    assert!(oj(&["fmt", &patch]).ok);
    let mut lines: Vec<String> = std::fs::read_to_string(&patch)
        .unwrap()
        .lines()
        .map(str::to_string)
        .collect();
    lines.sort();
    assert_eq!(
        lines,
        [
            "node f audio.lowpass",
            "node lfo ctl.lfo rate=2",
            "node osc audio.saw freq=110 level=0.3",
            "node out audio.out",
            "node sc ctl.scale low=200 high=2000",
            "wire f.audio -> out.audio",
            "wire lfo.value -> sc.value",
            "wire osc.audio -> f.audio",
            "wire sc.value -> f.cutoff",
        ]
    );
    // `oj op` says what it dropped, and writes the one line too.
    let ran = oj(&["op", &patch, "kind", "f", "audio.gain"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("dropped: unwire f.cutoff"), "{}", ran.out);
    assert!(std::fs::read_to_string(&patch)
        .unwrap()
        .ends_with("wire sc.value -> f.cutoff\nkind f audio.gain\n"));
    assert!(oj(&["check", &patch]).ok);
}

#[test]
fn a_kind_swap_and_a_set_made_apart_merge_by_what_the_new_kind_has() {
    let scratch = Scratch::new("merge-swap");
    let base = "node osc audio.saw freq=110\nnode lp audio.lowpass\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n";
    let a = scratch.write("a/song.oj", base);
    let anna = |args: &[&str]| oj_with(&[("OJ_PEER", "anna")], args);
    let ben = |args: &[&str]| oj_with(&[("OJ_PEER", "ben")], args);
    let pause = || std::thread::sleep(std::time::Duration::from_millis(20));
    assert!(anna(&["merge", &a]).ok);
    let log = |patch: &str| std::fs::read_to_string(format!("{patch}.log")).unwrap();
    let b = scratch.write("b/song.oj", base);
    scratch.write("b/song.oj.log", &log(&a));
    pause();
    // Anna makes the lowpass a gain; Ben, apart and later, sets its cutoff
    // and the saw's frequency.
    assert!(anna(&["op", &a, "kind", "lp", "audio.gain"]).ok);
    assert!(anna(&["merge", &a]).ok);
    pause();
    for op in [["set", "lp.cutoff", "800"], ["set", "osc.freq", "220"]] {
        let ran = ben(&[&["op", &b], &op[..]].concat());
        assert!(ran.ok, "{}", ran.err);
    }
    assert!(ben(&["merge", &b]).ok);
    let ran = anna(&["merge", &a, &b]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let ran = ben(&["merge", &b, &a]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    assert_eq!(log(&a), log(&b));
    // Both have the gain in the lowpass's place with its wires, Ben's
    // frequency, and not his cutoff, which a gain does not have.
    for path in [&a, &b] {
        let ran = oj(&["check", path]);
        assert!(ran.ok, "{path}: {} {}", ran.out, ran.err);
        assert!(oj(&["fmt", path]).ok);
        let text = std::fs::read_to_string(path).unwrap();
        assert_eq!(
            text,
            "node osc audio.saw freq=220\nnode lp audio.gain\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n",
            "{path}"
        );
    }
}

#[test]
fn a_merge_that_does_not_compile_is_written_and_reported() {
    let scratch = Scratch::new("merge-loop");
    let base = "node one audio.gain\nnode two audio.gain\n";
    let a = scratch.write("a/loop.oj", base);
    let anna = |args: &[&str]| oj_with(&[("OJ_PEER", "anna")], args);
    let ben = |args: &[&str]| oj_with(&[("OJ_PEER", "ben")], args);
    assert!(anna(&["merge", &a]).ok);
    let b = scratch.write("b/loop.oj", base);
    scratch.write(
        "b/loop.oj.log",
        &std::fs::read_to_string(format!("{a}.log")).unwrap(),
    );
    // Each wire is fine alone; together they close a loop.
    assert!(anna(&["op", &a, "wire", "one.audio", "->", "two.audio"]).ok);
    assert!(ben(&["op", &b, "wire", "two.audio", "->", "one.audio"]).ok);
    assert!(ben(&["merge", &b]).ok);
    let ran = anna(&["merge", &a, &b]);
    assert!(!ran.ok, "{}", ran.out);
    assert!(ran.err.contains("feedback loop"), "{}", ran.err);
    assert!(ran.err.contains("merged and written"), "{}", ran.err);
    let text = std::fs::read_to_string(&a).unwrap();
    assert!(text.contains("wire two.audio -> one.audio"), "{text}");
    // One op mends it.
    std::fs::write(&a, format!("{text}unwire one.audio\n")).unwrap();
    assert!(oj(&["check", &a]).ok);
    assert!(anna(&["merge", &a]).ok);

    // A patch that never had a log is merged as new work.
    let c = scratch.write(
        "c/loop.oj",
        "node one audio.gain gain=0.5\nnode three audio.gain\n",
    );
    let ran = anna(&["merge", &a, &c]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("has no log"), "{}", ran.out);
    let text = std::fs::read_to_string(&a).unwrap();
    assert!(text.contains("node three audio.gain"), "{text}");
    assert!(text.contains("set one.gain 0.5"), "{text}");
    assert!(oj(&["check", &a]).ok);
}

#[test]
fn two_patches_without_a_log_written_at_the_same_moment_both_come_through() {
    let scratch = Scratch::new("merge-moment");
    let a = scratch.write("a.oj", "node a audio.gain\n");
    let b = scratch.write("b.oj", "node b audio.gain\n");
    let moment = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    for file in [&a, &b] {
        let file = std::fs::File::options().write(true).open(file).unwrap();
        file.set_modified(moment).unwrap();
    }
    let ran = oj_with(&[("OJ_PEER", "anna")], &["merge", &a, &b]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let text = std::fs::read_to_string(&a).unwrap();
    assert!(
        text.contains("node a ") && text.contains("node b "),
        "{text}"
    );
}

#[test]
fn a_layout_is_made_checked_edited_and_merged_like_a_patch() {
    let scratch = Scratch::new("layout");
    let base = "node osc audio.saw\nnode lp audio.lowpass\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n";
    let a = scratch.write("a/song.oj", base);
    let layout = format!("{a}.layout");
    let anna = |args: &[&str]| oj_with(&[("OJ_PEER", "anna")], args);
    let ben = |args: &[&str]| oj_with(&[("OJ_PEER", "ben")], args);

    // Every node gets a place, in columns along the wires.
    let ran = oj(&["layout", &a]);
    assert!(ran.ok, "{}", ran.err);
    assert_eq!(
        std::fs::read_to_string(&layout).unwrap(),
        "node osc place x=0 y=0\nnode lp place x=240 y=0\nnode out place x=480 y=0\n"
    );
    assert!(oj(&["layout", &a]).out.contains("every node has its place"));

    // It is edited with ops, which are checked against the layout kinds.
    assert!(oj(&["op", &layout, "set", "lp.y", "200"]).ok);
    let note = [
        "op",
        &layout,
        "node",
        "note",
        "draw.text",
        "text=\"the bass\"",
    ];
    assert!(oj(&note).ok);
    let ran = oj(&["op", &layout, "set", "lp.depth", "1"]);
    assert!(
        !ran.ok && ran.err.contains("file is unchanged"),
        "{}",
        ran.err
    );
    let ran = oj(&["check", &a]);
    assert!(
        ran.ok && ran.out.contains("song.oj.layout: ok (4 items)"),
        "{}",
        ran.out
    );

    // A node that goes leaves a place behind, which `oj layout` removes.
    assert!(oj(&["op", &a, "unwire", "out.audio"]).ok);
    assert!(oj(&["op", &a, "del", "lp"]).ok);
    let ran = oj(&["check", &a]);
    assert!(ran.ok && ran.out.contains("it places lp"), "{}", ran.out);
    assert!(oj(&["layout", &a]).out.contains("del lp"));

    // A layout that is wrong is a problem of the patch.
    let b = scratch.write("b/song.oj", base);
    scratch.write("b/song.oj.layout", "node osc place x=far\n");
    let ran = oj(&["check", &b]);
    assert!(!ran.ok && ran.err.contains("song.oj.layout"), "{}", ran.err);

    // Merging a patch merges the layout beside it by the same rules.
    assert!(anna(&["merge", &a]).ok);
    for file in [
        "song.oj",
        "song.oj.log",
        "song.oj.layout",
        "song.oj.layout.log",
    ] {
        let text = std::fs::read_to_string(scratch.0.join("a").join(file)).unwrap();
        scratch.write(&format!("b/{file}"), &text);
    }
    std::thread::sleep(std::time::Duration::from_millis(20));
    assert!(anna(&["op", &layout, "set", "osc.x", "-100"]).ok);
    let theirs = format!("{b}.layout");
    assert!(ben(&["op", &theirs, "set", "out.y", "300"]).ok);
    assert!(ben(&["op", &theirs, "del", "note"]).ok);
    assert!(ben(&["merge", &b]).ok);
    let ran = anna(&["merge", &a, &b]);
    assert!(ran.ok, "{}", ran.err);
    assert!(
        ran.out.contains("set out.y 300") && ran.out.contains("del note"),
        "{}",
        ran.out
    );
    assert!(oj(&["fmt", &layout]).ok);
    assert_eq!(
        std::fs::read_to_string(&layout).unwrap(),
        "node osc place x=-100 y=0\nnode out place x=480 y=300\n"
    );
}

#[test]
fn an_op_can_mend_a_layout_that_is_wrong() {
    let scratch = Scratch::new("layout-mend");
    let patch = scratch.write("song.oj", "node osc audio.saw\n");
    let layout = scratch.write("song.oj.layout", "node osc place w=-5\n");
    assert!(!oj(&["check", &patch]).ok);
    // An op that leaves it wrong is refused, one that mends it is taken.
    let ran = oj(&["op", &layout, "set", "osc.y", "10"]);
    assert!(!ran.ok && ran.err.contains("unchanged"), "{}", ran.err);
    let ran = oj(&["op", &layout, "set", "osc.w", "5"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(oj(&["check", &patch]).ok);
}

#[test]
fn a_drawing_with_the_id_of_a_node_is_said_and_not_passed_over() {
    let scratch = Scratch::new("layout-taken");
    let patch = scratch.write("song.oj", "node osc audio.saw\nnode lp audio.lowpass\n");
    scratch.write("song.oj.layout", "node osc draw.text text=\"the bass\"\n");
    let ran = oj(&["layout", &patch]);
    assert!(
        !ran.ok && ran.err.contains("`osc` is a draw.text"),
        "{}",
        ran.err
    );
    let ran = oj(&["check", &patch]);
    assert!(
        ran.ok && ran.out.contains("`osc` is a draw.text"),
        "{}",
        ran.out
    );
}

#[test]
fn a_layout_alone_on_one_side_still_gets_its_log_when_patches_merge() {
    let scratch = Scratch::new("layout-one-side");
    let a = scratch.write("a/song.oj", "node osc audio.saw\n");
    let b = scratch.write("b/song.oj", "node osc audio.saw\n");
    scratch.write("a/song.oj.layout", "node osc place x=40\n");
    let ran = oj(&["merge", &a, &b]);
    assert!(ran.ok, "{}", ran.err);
    assert!(std::path::Path::new(&format!("{a}.layout.log")).exists());
}

#[test]
fn layout_ops_made_at_the_same_moment_all_arrive() {
    let scratch = Scratch::new("layout-turns");
    let patch = scratch.write("song.oj", "node osc audio.saw\n");
    let layout = scratch.write("song.oj.layout", "");
    let _ = patch;
    let writers: Vec<_> = (0..12)
        .map(|i| {
            let layout = layout.clone();
            std::thread::spawn(move || {
                let id = format!("note{i}");
                let ran = oj(&["op", &layout, "node", &id, "draw.text", "x=1"]);
                assert!(ran.ok, "{}", ran.err);
            })
        })
        .collect();
    for writer in writers {
        writer.join().unwrap();
    }
    let kept = std::fs::read_to_string(&layout).unwrap();
    assert_eq!(kept.lines().count(), 12, "{kept}");
}

#[test]
fn tidying_a_layout_while_ops_are_made_loses_none_of_them() {
    let scratch = Scratch::new("layout-fmt-turns");
    let layout = scratch.write("song.oj.layout", "");
    let writers: Vec<_> = (0..16)
        .map(|i| {
            let layout = layout.clone();
            std::thread::spawn(move || {
                if i % 2 == 0 {
                    assert!(oj(&["fmt", &layout]).ok);
                } else {
                    let id = format!("note{i}");
                    let ran = oj(&["op", &layout, "node", &id, "draw.text", "x=1"]);
                    assert!(ran.ok, "{}", ran.err);
                }
            })
        })
        .collect();
    for writer in writers {
        writer.join().unwrap();
    }
    let kept = std::fs::read_to_string(&layout).unwrap();
    assert_eq!(kept.lines().count(), 8, "{kept}");
}

#[test]
fn a_served_patch_says_the_wave_and_the_notes_that_its_cables_carry() {
    let scratch = Scratch::new("cables");
    let patch = scratch.write(
        "cables.oj",
        "node keys keys.in\nnode osc audio.sine freq=100 level=0.5\nnode out audio.out volume=0\n\
         wire osc.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    let heard = oj(&["tell", &patch, "watch osc.audio", "--listen", "0.5"]).out;
    let last = heard
        .lines()
        .rfind(|line| line.starts_with("value osc.audio "))
        .unwrap();
    let wave: Vec<f32> = last["value osc.audio ".len()..]
        .split(' ')
        .map(|part| part.parse().unwrap())
        .collect();
    assert_eq!(wave.len(), 65, "{heard}");
    assert!((wave[0] - 0.5).abs() < 0.01, "{last}");
    // It starts where the wave rises, and stands still there.
    assert!(wave[1] >= 0.0 && wave[2] > wave[1], "{last}");

    assert!(oj(&["tell", &patch, "watch keys.notes"]).ok);
    assert!(oj(&["tell", &patch, "note keys on 60"]).ok);
    let heard = oj(&["tell", &patch, "watch keys.notes", "--listen", "0.3"]).out;
    assert!(
        heard
            .lines()
            .any(|line| line == "value keys.notes 1 60 +60:102"),
        "{heard}"
    );
    // An edit elsewhere lets go of no key.
    assert!(oj(&["tell", &patch, "node lfo ctl.lfo"]).ok);
    let heard = oj(&["tell", &patch, "watch keys.notes", "--listen", "0.3"]).out;
    assert!(
        heard
            .lines()
            .any(|line| line == "value keys.notes 1 60 +60:102"),
        "{heard}"
    );
}

/// A WebSocket client with only what a test needs: it opens, sends a text
/// and reads texts.
#[derive(Debug)]
struct Page(std::net::TcpStream);

impl Page {
    fn open(address: &str, host: &str) -> Result<Page, String> {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        let opening = format!(
            "GET / HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\n\
             Origin: http://localhost:5173\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(opening.as_bytes()).unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            if stream.read(&mut byte).unwrap_or(0) == 0 {
                break;
            }
            head.push(byte[0]);
        }
        let head = String::from_utf8_lossy(&head).into_owned();
        match head.starts_with("HTTP/1.1 101") {
            true if head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=") => {
                Ok(Page(stream))
            }
            _ => Err(head),
        }
    }

    fn say(&mut self, text: &str) {
        use std::io::Write;
        let mask = [7u8, 99, 200, 31];
        let mut frame = vec![0x81];
        match text.len() {
            n @ 0..=125 => frame.push(0x80 | n as u8),
            n => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(n as u16).to_be_bytes());
            }
        }
        frame.extend_from_slice(&mask);
        frame.extend(text.bytes().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.0.write_all(&frame).unwrap();
    }

    /// The next text the engine says, or `None` when it hung up.
    fn hear(&mut self) -> Option<String> {
        use std::io::Read;
        let mut head = [0u8; 2];
        self.0.read_exact(&mut head).ok()?;
        assert_eq!(head[0], 0x81, "one whole text");
        let len = match head[1] {
            126 => {
                let mut more = [0u8; 2];
                self.0.read_exact(&mut more).ok()?;
                u16::from_be_bytes(more) as usize
            }
            n => n as usize,
        };
        let mut text = vec![0u8; len];
        self.0.read_exact(&mut text).ok()?;
        Some(String::from_utf8(text).unwrap())
    }

    /// Everything said up to and with `ok` or `refused`.
    fn answer(&mut self) -> Vec<String> {
        let mut lines = Vec::new();
        while let Some(line) = self.hear() {
            let last = line == "ok" || line == "refused" || line.starts_with("ok ");
            lines.push(line);
            if last {
                break;
            }
        }
        lines
    }
}

#[test]
fn a_page_talks_to_a_served_patch_over_websocket() {
    let scratch = Scratch::new("servews");
    let patch = scratch.write("live.oj", "node lfo ctl.lfo\n");
    let refused = oj(&["serve", &patch, "--ws", "0.0.0.0:0"]);
    assert!(
        !refused.ok && refused.err.contains("this computer only"),
        "{}",
        refused.err
    );

    let _serving = Serving::start(&patch, &["--ws", "127.0.0.1:0"]);
    let door = format!("{patch}.ws");
    until("the door for pages is written down", || {
        std::fs::read_to_string(&door).is_ok_and(|text| text.ends_with('\n'))
    });
    let found = std::fs::read_to_string(&door).unwrap();
    let (address, word) = found.trim().split_once(' ').unwrap();
    let address = address.strip_prefix("ws://").unwrap();

    // A page that knows the word speaks the lines of the socket.
    let mut page = Page::open(address, address).unwrap();
    page.say(&format!("hello oj 1 {word}"));
    assert_eq!(page.answer(), ["ok oj 1"]);
    // An answer of several lines comes as one text message a line.
    page.say("set lfo.rate 3");
    assert_eq!(
        page.answer(),
        ["op set lfo.rate 3", "undo unset lfo.rate", "ok"]
    );
    page.say("wire lfo.value -> lfo.nothing");
    assert_eq!(page.answer().last().unwrap(), "refused");
    // It hears what other clients do, and they what it does.
    assert!(oj(&["tell", &patch, "set lfo.rate 4"]).ok);
    assert_eq!(page.hear().unwrap(), "op set lfo.rate 4");
    page.say("patch");
    assert_eq!(page.answer(), ["is node lfo ctl.lfo rate=4", "ok"]);

    // A page without the word is turned away, and so is one that was led
    // here under another name, or anything that is not a WebSocket opening.
    let mut stranger = Page::open(address, address).unwrap();
    stranger.say("hello oj 1");
    assert!(stranger.hear().unwrap().starts_with("refused"));
    assert_eq!(stranger.hear(), None);
    let turned = Page::open(address, "evil.example:80").unwrap_err();
    assert!(turned.starts_with("HTTP/1.1 400"), "{turned}");

    // A page that opens and then says nothing is let go after a moment, so
    // silent connections cannot fill the service.
    let mut silent = Page::open(address, address).unwrap();
    silent
        .0
        .set_read_timeout(Some(std::time::Duration::from_secs(20)))
        .unwrap();
    let opened = std::time::Instant::now();
    assert_eq!(silent.hear(), None);
    assert!(opened.elapsed() < std::time::Duration::from_secs(15));

    assert!(oj(&["tell", &patch, "stop"]).ok);
    until("the door for pages is gone", || !Path::new(&door).exists());
}

/// What a press on a speaker's `keep` kept is placed by one page, however
/// many are on the engine: the first that shows itself.
#[test]
fn one_page_is_asked_to_place_what_a_pad_kept() {
    let scratch = Scratch::new("places");
    let text = "node s audio.saw\nnode out audio.out mute=1 bars=0\nwire s.audio -> out.audio\n";
    let patch = scratch.write("live.oj", text);
    let _serving = Serving::start(&patch, &["--ws", "127.0.0.1:0"]);
    let door = format!("{patch}.ws");
    until("the door for pages is written down", || {
        std::fs::read_to_string(&door).is_ok_and(|text| text.ends_with('\n'))
    });
    let found = std::fs::read_to_string(&door).unwrap();
    let (address, word) = found.trim().split_once(' ').unwrap();
    let address = address.strip_prefix("ws://").unwrap();
    let join = |here: &str| {
        let mut page = Page::open(address, address).unwrap();
        page.say(&format!("hello oj 1 {word}"));
        assert_eq!(page.hear().unwrap(), "ok oj 1");
        let patience = Some(std::time::Duration::from_secs(20));
        page.0.set_read_timeout(patience).unwrap();
        if !here.is_empty() {
            page.say(here);
            assert_eq!(page.answer().last().unwrap(), "ok");
        }
        page
    };
    // The plain canvas shows nothing of itself, and a link is no page here.
    let mut plain = join("");
    let mut link = join("here name=\"Far\" remote=yes");
    let mut first = join("here name=\"Ada\"");
    let mut second = join("here name=\"Bo\"");
    until("something was heard", || {
        plain.say("past out");
        let said = plain.answer();
        said.iter()
            .any(|line| line.contains(" phrase=") && !line.contains(" phrase=- "))
    });
    let kept = |page: &mut Page| loop {
        let line = page.hear().unwrap();
        if line.starts_with("recorded out ") {
            break line.contains(" keep=0");
        }
    };
    plain.say("fire out.keep");
    let asked = [&mut plain, &mut link, &mut first, &mut second].map(&kept);
    assert_eq!(asked, [false, false, true, false]);
    // It is closed: the next one does it.
    drop(first);
    while second.hear().unwrap().split(' ').next() != Some("gone") {}
    plain.say("fire out.keep");
    assert_eq!([&mut plain, &mut second].map(&kept), [false, true]);
}

#[test]
fn the_engine_hands_out_the_canvas_and_a_turned_value_leaves_one_line() {
    use std::io::{Read, Write};
    let scratch = Scratch::new("canvas");
    let patch = scratch.write("live.oj", "node lfo ctl.lfo\n");
    let none = oj(&["canvas", &patch]);
    assert!(!none.ok && none.err.contains("--ws"), "{}", none.err);

    let _serving = Serving::start(&patch, &["--ws", "127.0.0.1:0"]);
    let door = format!("{patch}.ws");
    until("the door for pages is written down", || {
        std::fs::read_to_string(&door).is_ok_and(|text| text.ends_with('\n'))
    });
    let found = std::fs::read_to_string(&door).unwrap();
    let (address, word) = found.trim().split_once(' ').unwrap();
    let address = address.strip_prefix("ws://").unwrap();

    // The link is the door, with the word where a browser keeps it to itself.
    let link = oj(&["canvas", &patch]);
    assert_eq!(link.out.trim(), format!("http://{address}/#{word}"));

    // Someone who came and says nothing does not keep the next one waiting.
    let _silent = std::net::TcpStream::connect(address).unwrap();
    let get = |path: &str, host: &str| -> String {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).unwrap();
        String::from_utf8_lossy(&answer).into_owned()
    };
    let asked = std::time::Instant::now();
    let page = get("/", address);
    assert!(asked.elapsed() < std::time::Duration::from_secs(1));
    assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");
    assert!(page.contains("Content-Security-Policy: default-src 'none'; script-src 'self';"));
    assert!(page.contains("<script src=\"canvas.js\" defer>"), "{page}");
    assert!(!page.contains(word), "the page holds no secret");
    for file in ["/canvas.js", "/canvas.css", "/fonts/caveat-bold.woff2"] {
        assert!(
            get(file, address).starts_with("HTTP/1.1 200 OK\r\n"),
            "{file}"
        );
    }
    // Nothing but the page's own files, and only under this computer's name.
    for (path, host) in [
        ("/live.oj", address),
        ("/../live.oj", address),
        ("/", "evil.example"),
    ] {
        assert!(get(path, host).starts_with("HTTP/1.1 400"), "{path} {host}");
    }

    // What the canvas does when a value is turned and a node is dragged:
    // many sets of one input. The files keep the last of each.
    let mut canvas = Page::open(address, address).unwrap();
    canvas.say(&format!("hello oj 1 {word}"));
    assert_eq!(canvas.answer(), ["ok oj 1"]);
    canvas.say("layout node lfo place x=0 y=0");
    canvas.answer();
    for step in 1..=5 {
        for line in [
            format!("set lfo.rate {step}"),
            format!("layout set lfo.x {}", step * 10),
            format!("layout set lfo.y {}", step * 20),
        ] {
            canvas.say(&line);
            assert_eq!(canvas.answer().last().unwrap(), "ok", "{line}");
        }
    }
    assert_eq!(
        std::fs::read_to_string(&patch).unwrap(),
        "node lfo ctl.lfo\nset lfo.rate 5\n"
    );
    assert_eq!(
        std::fs::read_to_string(format!("{patch}.layout")).unwrap(),
        "node lfo place x=0 y=0\nset lfo.x 50\nset lfo.y 100\n"
    );
    assert!(oj(&["tell", &patch, "stop"]).ok);
}

#[test]
fn a_served_patch_gives_a_client_the_pixels_of_a_picture() {
    let scratch = Scratch::new("pixels");
    let patch = scratch.write(
        "sky.oj",
        "node sky picture.fill colour=1,0,0 width=40 height=20\nnode show picture.out\nnode lfo ctl.lfo\nwire sky.picture -> show.picture\n",
    );
    // A kind made of a patch gives the picture of the node inside it.
    scratch.write(
        "kinds/my.sky/kind.oj",
        "kind my.sky\nout picture value picture <- fill.picture\n",
    );
    scratch.write(
        "kinds/my.sky/patch.oj",
        "node fill picture.fill colour=1,0,0 width=4 height=2\n",
    );
    scratch.write("kinds/my.sky/README.md", "A small red picture.\n");
    let patch = scratch.write(
        "sky.oj",
        &format!(
            "{}node made my.sky\n",
            std::fs::read_to_string(&patch).unwrap()
        ),
    );
    let _serving = Serving::start(&patch, &[]);
    // So many opaque red pixels, as the answer writes them.
    let red = |pixels: usize| {
        let bytes = [255u8, 0, 0, 255].repeat(pixels);
        oj_core::base64::encode(&bytes)
    };
    until("the picture is made", || {
        oj(&["tell", &patch, "pixels sky.picture"])
            .out
            .contains("40x20")
    });
    let whole = oj(&["tell", &patch, "pixels sky.picture"]);
    assert_eq!(
        whole.out,
        format!("pixels sky.picture 40x20 {}\nok\n", red(800))
    );
    // A longest side to fit in: the picture is made smaller, never larger.
    let small = oj(&["tell", &patch, "pixels sky.picture 10"]);
    assert_eq!(
        small.out,
        format!("pixels sky.picture 10x5 {}\nok\n", red(50))
    );
    until("the picture inside is made", || {
        oj(&["tell", &patch, "pixels made.picture"])
            .out
            .contains("4x2")
    });
    assert_eq!(
        oj(&["tell", &patch, "pixels made.picture"]).out,
        format!("pixels made.picture 4x2 {}\nok\n", red(8))
    );
    assert!(oj(&["tell", &patch, "pixels made.nothing"])
        .out
        .contains("no output 'nothing'"));
    let same = oj(&["tell", &patch, "pixels sky.picture 1000"]);
    assert_eq!(same.out, whole.out);
    for (asked, why) in [
        ("pixels lfo.value", "not picture"),
        ("pixels sky.nothing", "no output"),
        ("pixels sky.picture 0", "from 1 to 1024"),
        ("pixels sky.picture 5000", "from 1 to 1024"),
    ] {
        let refused = oj(&["tell", &patch, asked]);
        assert!(
            !refused.ok && refused.out.contains(why),
            "{asked}: {}",
            refused.out
        );
    }
    assert!(oj(&["tell", &patch, "stop"]).ok);
}

#[test]
fn a_pinned_kind_that_changed_does_not_run_and_the_trust_mode_says_what_must_be_pinned() {
    let scratch = Scratch::new("trust");
    let patch = scratch.write("tone.oj", TONE);
    let gain = |by: &str| {
        scratch.kind(
            "audio.gain",
            "kind audio.gain\nin audio stream\nin gain value default=1 min=0 max=4\nout audio stream\n",
            &format!("pub struct State;\npub fn process(_: &mut State, p: &Ports) {{\n    for (o, i) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {{\n        *o = i * {by};\n    }}\n}}\n"),
        );
    };
    gain("0.5");
    let pins = format!("{patch}.pins");
    let check = |mode: &str| oj_with(&[("OJ_TRUST", mode)], &["check", &patch]);

    // Open: nothing has to be pinned. Cautious: the patch's own kind must
    // be, the shipped ones need not. Locked: every kind must be.
    assert!(check("open").ok);
    let ran = check("cautious");
    assert!(!ran.ok && ran.err.contains("'audio.gain'") && ran.err.contains("oj pin"));
    assert!(!ran.err.contains("'audio.sine'"), "{}", ran.err);
    let ran = check("locked");
    assert!(!ran.ok && ran.err.contains("'audio.sine'") && ran.err.contains("'audio.gain'"));

    // A locked computer does not pin, and does not allow a worker.
    let ran = oj_with(&[("OJ_TRUST", "locked")], &["pin", &patch]);
    assert!(!ran.ok && ran.err.contains("does not pin"), "{}", ran.err);
    assert!(!Path::new(&pins).exists());
    let ran = oj_with(&[("OJ_TRUST", "locked")], &["grant", "audio.gain", &patch]);
    assert!(!ran.ok && ran.err.contains("locked mode"), "{}", ran.err);

    // Pinned, the patch loads in every mode.
    let ran = oj(&["pin", &patch]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("audio.gain: new") && ran.out.contains("audio.sine: new"));
    for mode in ["open", "cautious", "locked"] {
        let ran = check(mode);
        assert!(ran.ok, "{mode}: {}", ran.err);
    }

    // A module that lies in the cache but was not built here from the
    // pinned source is not run: the kind is built again.
    assert!(oj(&["render", &patch, "--seconds", "0.1"]).ok);
    let cache = scratch.0.join("kinds/.cache");
    let module = std::fs::read_dir(&cache)
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|e| e == "wasm"))
        .unwrap();
    std::fs::write(&module, b"\0asm\x01\0\0\0").unwrap();
    let ran = oj(&["render", &patch, "--seconds", "0.1"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(std::fs::read(&module).unwrap().len() > 8, "built again");

    // The kind changes under the patch: it does not run in any mode, until
    // someone pins what is there now.
    gain("0.25");
    for mode in ["open", "cautious", "locked"] {
        let ran = check(mode);
        assert!(
            !ran.ok && ran.err.contains("not the version"),
            "{mode}: {}",
            ran.err
        );
    }
    let ran = oj(&["pin", &patch]);
    assert!(
        ran.ok && ran.out.contains("audio.gain: changed") && ran.out.contains("audio.sine: same")
    );
    assert!(check("locked").ok);

    // A pins file that cannot be read stops the patch; so does a mode that
    // is not one.
    std::fs::write(&pins, "pin audio.gain abc\n").unwrap();
    let ran = check("open");
    assert!(!ran.ok && ran.err.contains("line 1"), "{}", ran.err);
    std::fs::remove_file(&pins).unwrap();
    let ran = check("careful");
    assert!(
        !ran.ok && ran.err.contains("not a trust mode"),
        "{}",
        ran.err
    );
}

#[test]
fn a_frozen_patch_plays_the_same_with_no_compiler_while_its_kinds_are_edited() {
    let scratch = Scratch::new("freeze");
    let patch = scratch.write("tone.oj", TONE);
    let gain = |by: &str| {
        scratch.kind(
            "audio.gain",
            "kind audio.gain\nin audio stream\nin gain value default=1 min=0 max=4\nout audio stream\n",
            &format!("pub struct State;\npub fn process(_: &mut State, p: &Ports) {{\n    for (o, i) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {{\n        *o = i * {by};\n    }}\n}}\n"),
        );
    };
    gain("0.5");
    let wav = scratch.0.join("tone.wav");
    let wav_arg = wav.display().to_string();
    // A computer with no compiler, which decides nothing itself.
    let bare = [("PATH", "/nowhere"), ("OJ_TRUST", "locked")];
    let peak = |env: &[(&str, &str)]| {
        let ran = oj_with(
            env,
            &["render", &patch, "--seconds", "0.1", "--out", &wav_arg],
        );
        assert!(ran.ok, "{}", ran.err);
        wav_samples(&wav).iter().fold(0.0f32, |a, b| a.max(b.abs()))
    };
    let frozen = scratch.0.join("tone.oj.frozen");

    // A locked computer does not freeze. A folder that is in the way and is
    // not one of frozen kinds is left alone.
    let ran = oj_with(&[("OJ_TRUST", "locked")], &["freeze", &patch]);
    assert!(
        !ran.ok && ran.err.contains("does not freeze"),
        "{}",
        ran.err
    );
    std::fs::create_dir(&frozen).unwrap();
    std::fs::write(frozen.join("mine.txt"), "keep").unwrap();
    let ran = oj(&["freeze", &patch]);
    assert!(!ran.ok && ran.err.contains("move it away"), "{}", ran.err);
    assert!(!oj(&["thaw", &patch]).ok);
    assert!(frozen.join("mine.txt").is_file());
    std::fs::remove_dir_all(&frozen).unwrap();

    // A module that lies in the cache but was not built here from this
    // source is not frozen: the kind is built again.
    assert!(oj(&["render", &patch, "--seconds", "0.1"]).ok);
    let cache = scratch.0.join("kinds/.cache");
    let cached = std::fs::read_dir(&cache)
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|e| e == "wasm"))
        .unwrap();
    std::fs::write(&cached, b"\0asm\x01\0\0\0").unwrap();

    // Frozen, the patch has its kinds beside it, built, and is pinned.
    let ran = oj(&["freeze", &patch]);
    assert!(ran.ok, "{}", ran.err);
    assert!(ran.out.contains("audio.gain: frozen") && ran.out.contains("audio.sine: frozen"));
    for file in ["kind.oj", "kind.rs", "kind.wasm", "README.md"] {
        assert!(frozen.join("audio.gain").join(file).is_file(), "{file}");
    }
    assert!(Path::new(&format!("{patch}.pins")).is_file());
    assert!(
        std::fs::read(frozen.join("audio.gain/kind.wasm"))
            .unwrap()
            .len()
            > 8
    );
    let half = peak(&bare);
    assert!(half > 0.1, "{half}");

    // The kind is edited further: the frozen patch plays as before, and
    // without the frozen kinds it plays the edit.
    gain("0.25");
    assert_eq!(peak(&bare), half);

    // A module that is swapped after the freeze does not run.
    let module = frozen.join("audio.gain/kind.wasm");
    let built = std::fs::read(&module).unwrap();
    std::fs::write(
        &module,
        std::fs::read(frozen.join("audio.sine/kind.wasm")).unwrap(),
    )
    .unwrap();
    let ran = oj(&["check", &patch]);
    assert!(
        !ran.ok && ran.err.contains("'audio.gain' is not the version"),
        "{}",
        ran.err
    );
    std::fs::write(&module, &built).unwrap();
    assert!(oj(&["check", &patch]).ok);

    // Kinds frozen for another interface between host and kind are not used.
    let interface = frozen.join("interface");
    let said = std::fs::read_to_string(&interface).unwrap();
    std::fs::write(&interface, "0\n").unwrap();
    let ran = oj(&["check", &patch]);
    assert!(!ran.ok, "{}", ran.out);
    let ran = oj(&["kinds", &patch]);
    assert!(
        !ran.ok && ran.err.contains("frozen for another version"),
        "{}",
        ran.err
    );
    std::fs::write(&interface, said).unwrap();

    // A kind that is edited and broken is not passed over for the frozen
    // one: the freeze says what is wrong, and the frozen kinds stay.
    let manifest = scratch.0.join("kinds/audio.gain/kind.oj");
    let whole = std::fs::read_to_string(&manifest).unwrap();
    std::fs::write(&manifest, "kind audio.gain\nin audio what\n").unwrap();
    let ran = oj(&["freeze", &patch]);
    assert!(!ran.ok && ran.err.contains("kind.oj"), "{}", ran.err);
    std::fs::write(&manifest, whole).unwrap();
    // So is one in a folder whose name only starts like the frozen one's.
    let near = scratch.0.join("tone.oj.frozen-more");
    let near_arg = near.display().to_string();
    scratch.write(
        "tone.oj.frozen-more/audio.gain/kind.oj",
        "kind audio.gain\nin audio what\n",
    );
    let ran = oj(&["freeze", &patch, "--kinds", &near_arg]);
    assert!(!ran.ok && ran.err.contains("kind.oj"), "{}", ran.err);
    std::fs::remove_dir_all(&near).unwrap();
    assert_eq!(peak(&bare), half);

    // Freezing again takes in the edit. A kind that is nowhere else any
    // more is kept from the freeze before.
    let empty = scratch.0.join("empty").display().to_string();
    std::fs::remove_dir_all(scratch.0.join("kinds")).unwrap();
    let ran = oj_with(&[("OJ_HOME", &empty)], &["freeze", &patch]);
    assert!(
        ran.ok && ran.out.contains("audio.gain: kept") && ran.out.contains("audio.sine: kept"),
        "{}{}",
        ran.out,
        ran.err
    );
    assert_eq!(peak(&bare), half);
    gain("0.25");
    let ran = oj(&["freeze", &patch]);
    assert!(
        ran.ok && ran.out.contains("audio.gain: frozen"),
        "{}{}",
        ran.out,
        ran.err
    );
    let quarter = peak(&bare);
    assert!((quarter - half / 2.0).abs() < 0.01, "{quarter}");

    // Thawed, the patch uses the kinds as they are edited, and says its
    // pins are of the frozen ones.
    gain("1.0");
    let ran = oj(&["thaw", &patch]);
    assert!(
        ran.ok && ran.out.contains("oj pin") && !frozen.exists(),
        "{}",
        ran.err
    );
    assert!(oj(&["thaw", &patch]).out.contains("no frozen kinds"));
    let ran = oj(&["check", &patch]);
    assert!(
        !ran.ok && ran.err.contains("not the version"),
        "{}",
        ran.err
    );
    assert!(oj(&["pin", &patch]).ok);
    let whole = peak(&[]);
    assert!((whole - half * 2.0).abs() < 0.01, "{whole}");
}

#[test]
fn a_served_kind_that_was_refused_runs_once_it_is_pinned_again() {
    let scratch = Scratch::new("servepins");
    let manifest = "kind test.times\nclock job\nin v value\nout by value\n";
    let source = "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.set(OUT_BY, p.value(IN_V) * FACTOR);\n}\n";
    scratch.kind("test.times", manifest, &source.replace("FACTOR", "10.0"));
    let patch = scratch.write("job.oj", "node j test.times v=2\n");
    assert!(oj(&["pin", &patch]).ok);
    let _serving = Serving::start(&patch, &[]);
    until("the job ran", || watched(&patch, "j.by") == 20.0);
    scratch.write(
        "kinds/test.times/kind.rs",
        &source.replace("FACTOR", "100.0"),
    );
    until("the changed kind is refused", || {
        !oj(&["tell", &patch, "check"]).ok
    });
    // The engine has looked at the changed kind and turned it down by the
    // time the pins change, so only the pins can bring it in.
    std::thread::sleep(std::time::Duration::from_secs(2));
    assert_eq!(watched(&patch, "j.by"), 20.0, "the pinned program runs");
    assert!(oj(&["pin", &patch]).ok);
    until("the kind that was pinned again runs", || {
        watched(&patch, "j.by") == 200.0
    });
}

#[test]
fn two_served_patches_that_are_linked_end_up_the_same() {
    let scratch = Scratch::new("linked");
    let lfo = "node lfo ctl.lfo rate=2\n";
    let here = scratch.write("here/song.oj", lfo);
    let there = scratch.write("there/song.oj", lfo);
    // The copy travels with its log, so both know the same beginning.
    let ran = oj_with(&[("OJ_PEER", "anna")], &["merge", &here]);
    assert!(ran.ok, "{}", ran.err);
    std::fs::copy(format!("{here}.log"), format!("{there}.log")).unwrap();
    let _anna = Serving::start_with(&[("OJ_PEER", "anna")], &here, &[]);
    // Both engines run for the same user, as two copies on one computer
    // do: each still signs with a name of its own.
    let _ben = Serving::start_with(&[("OJ_PEER", "anna")], &there, &[]);
    let signs = |patch: &str| {
        let ran = oj(&["tell", patch, "sync"]);
        assert!(ran.ok, "{}", ran.err);
        assert!(oj(&["tell", patch, "node sign ctl.lfo"]).ok);
        let log = std::fs::read_to_string(format!("{patch}.log")).unwrap();
        let line = log.lines().find(|l| l.contains("node sign")).unwrap();
        let (_, name) = line.split_once('@').unwrap();
        name.split_whitespace().next().unwrap().to_string()
    };
    let (anna, ben) = (signs(&here), signs(&there));
    assert!(anna.starts_with("anna-") && ben.starts_with("anna-"));
    assert_ne!(anna, ben, "two engines sign with the same name");
    let mut link = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["link", &here, &there])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let ops = |patch: &str| {
        let ran = oj(&["tell", patch, "patch"]);
        assert!(ran.ok, "{}", ran.err);
        let mut ops: Vec<String> = ran
            .out
            .lines()
            .filter_map(|l| l.strip_prefix("is "))
            .map(str::to_string)
            .collect();
        ops.sort();
        ops
    };
    let same = |holding: &str| {
        let (a, b) = (ops(&here), ops(&there));
        a == b && a.iter().any(|op| op.contains(holding))
    };

    // An edit on either side reaches the other while both run.
    assert!(oj(&["tell", &here, "node slow ctl.lfo rate=0.5"]).ok);
    until("ben has anna's node", || same("node slow"));
    assert!(oj(&["tell", &there, "set slow.rate 0.25"]).ok);
    until("anna has ben's value", || same("rate=0.25"));
    assert!((watched(&here, "slow.value")).is_finite());

    // Both change the same control: both end with one of the two values,
    // the same one. A node one adds while the other edits survives.
    assert!(oj(&["tell", &here, "set lfo.rate 5"]).ok);
    assert!(oj(&["tell", &there, "set lfo.rate 7"]).ok);
    assert!(oj(&["tell", &there, "node extra ctl.lfo"]).ok);
    until("both hold the same patch", || same("node extra"));
    let rate = |patch: &str| {
        ops(patch)
            .iter()
            .find(|op| op.starts_with("node lfo "))
            .cloned()
    };
    assert_eq!(rate(&here), rate(&there));

    // A file edited by hand on one side is passed on too.
    let text = std::fs::read_to_string(&here).unwrap();
    std::fs::write(&here, format!("{text}node hand ctl.lfo\n")).unwrap();
    until("the hand edit arrives", || same("node hand"));
    // What each engine holds is what its file holds.
    for patch in [&here, &there] {
        let ran = oj(&["tell", patch, "check"]);
        assert!(ran.ok, "{} {}", ran.out, ran.err);
    }

    // The layout goes the same way: a place made on one side is on the
    // other, and when both move it they end with the same place.
    let places = |patch: &str| {
        let mut lines: Vec<String> = oj(&["tell", patch, "layout"])
            .out
            .lines()
            .filter_map(|l| l.strip_prefix("at "))
            .map(str::to_string)
            .collect();
        lines.sort();
        lines
    };
    let placed = |holding: &str| {
        let (a, b) = (places(&here), places(&there));
        a == b && a.iter().any(|line| line.contains(holding))
    };
    assert!(oj(&["tell", &here, "layout node slow place x=40 y=80"]).ok);
    until("ben has anna's place", || placed("x=40"));
    assert!(oj(&["tell", &here, "layout set slow.x 100"]).ok);
    assert!(oj(&["tell", &there, "layout set slow.x 200"]).ok);
    assert!(oj(&["tell", &there, "layout node note draw.text text=\"hi\""]).ok);
    until("both hold the same layout", || placed("node note"));
    for patch in [&here, &there] {
        let ran = oj(&["check", &format!("{patch}.layout")]);
        assert!(ran.ok, "{} {}", ran.out, ran.err);
    }

    // The link ends when an engine does.
    assert!(oj(&["tell", &there, "stop"]).ok);
    until("the link ends", || link.try_wait().unwrap().is_some());
}

#[test]
fn a_layout_that_is_mended_while_linked_reaches_the_other_side_whole() {
    let scratch = Scratch::new("linklayout");
    let lfo = "node lfo ctl.lfo rate=2\nnode slow ctl.lfo\n";
    let here = scratch.write("here/song.oj", lfo);
    let there = scratch.write("there/song.oj", lfo);
    // The layout on one side cannot be read when the link is made.
    scratch.write("here/song.oj.layout", "this is not a layout\n");
    let _anna = Serving::start_with(&[("OJ_PEER", "anna")], &here, &[]);
    let _ben = Serving::start_with(&[("OJ_PEER", "ben")], &there, &[]);
    let mut link = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["link", &here, &there])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    // The node is made once: asked for again it is refused as already
    // there, so the wait below only looks at the other side.
    assert!(oj(&["tell", &there, "node linked ctl.lfo"]).ok);
    until("the link is made", || {
        oj(&["tell", &here, "patch"]).out.contains("node linked")
    });
    // An edit the other side makes meanwhile cannot be taken in yet.
    assert!(oj(&["tell", &there, "layout node linked place x=7 y=7"]).ok);
    std::thread::sleep(std::time::Duration::from_millis(500));
    // It is mended by hand, and then edited through the engine: the other
    // side gets what the hand wrote too.
    scratch.write("here/song.oj.layout", "node lfo place x=10 y=20\n");
    assert!(oj(&["tell", &here, "layout node slow place x=40 y=80"]).ok);
    until("ben has the whole layout", || {
        let ran = oj(&["tell", &there, "layout"]);
        ran.out.contains("node lfo place") && ran.out.contains("node slow place")
    });
    // And the edit that waited is in the mended layout.
    until("anna has the edit that waited", || {
        oj(&["tell", &here, "layout"])
            .out
            .contains("node linked place")
    });
    assert!(oj(&["tell", &there, "stop"]).ok);
    until("the link ends", || link.try_wait().unwrap().is_some());
}

#[test]
fn a_served_layout_that_is_wrong_is_mended_one_op_at_a_time() {
    let scratch = Scratch::new("mendlayout");
    let patch = scratch.write("song.oj", "node a ctl.lfo\nnode b ctl.lfo\n");
    scratch.write("song.oj.layout", "node a place w=-5\nnode b place w=-5\n");
    let _serving = Serving::start(&patch, &[]);
    // Two things are wrong: taking one away leaves the other, and is taken.
    let ran = oj(&["tell", &patch, "layout del a"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let ran = oj(&["tell", &patch, "layout set b.w 50"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    // A layout that is right does not take an op that makes it wrong.
    assert!(!oj(&["tell", &patch, "layout node a place w=-5"]).ok);
}

#[test]
fn a_merge_that_does_not_compile_is_kept_and_mended_while_the_old_patch_runs() {
    let scratch = Scratch::new("livemerge");
    let patch = scratch.write("song.oj", "node a ctl.lfo\nnode b ctl.lfo\n");
    let _serving = Serving::start_with(&[("OJ_PEER", "anna")], &patch, &[]);
    let ran = oj(&["tell", &patch, "sync"]);
    let stamp = |node: &str| {
        let line = ran
            .out
            .lines()
            .find(|l| l.ends_with(&format!("node {node} ctl.lfo")));
        line.unwrap().split(' ').nth(1).unwrap().to_string()
    };
    let (a, b) = (stamp("a"), stamp("b"));
    assert!(oj(&["tell", &patch, "wire a.value -> b.rate"]).ok);
    // Someone else wired the other way round at the same time: each edit
    // is fine alone, together they are a loop.
    let far = format!("merge 9000000000000.0@zed {a} {b} wire b.value -> a.rate");
    let ran = oj(&["tell", &patch, &far]);
    assert!(
        ran.ok && ran.out.contains("problem feedback loop"),
        "{}",
        ran.out
    );
    let ran = oj(&["tell", &patch, "check"]);
    assert!(!ran.ok && ran.out.contains("since a merge"), "{}", ran.out);
    // The same edit again changes nothing, and what is not an edit is refused.
    let ran = oj(&["tell", &patch, &far]);
    assert!(ran.ok && !ran.out.contains("op "), "{}", ran.out);
    assert!(!oj(&["tell", &patch, "merge wire b.value -> a.rate"]).ok);
    // The patch takes ops until it compiles again, and then runs.
    assert!(oj(&["tell", &patch, "node c ctl.lfo"]).ok);
    assert!(oj(&["tell", &patch, "unwire a.rate"]).ok);
    let ran = oj(&["tell", &patch, "check"]);
    assert!(ran.ok, "{}", ran.out);
    assert!(watched(&patch, "c.value").is_finite());
    let log = std::fs::read_to_string(format!("{patch}.log")).unwrap();
    assert!(
        log.contains("unwire a.rate") && !log.contains("@zed"),
        "{log}"
    );
}

#[test]
fn a_fire_after_a_merge_that_does_not_compile_reaches_the_node_that_runs() {
    let scratch = Scratch::new("firebroken");
    let patch = scratch.write(
        "song.oj",
        "node a ctl.lfo\nnode b ctl.lfo\nnode x ctl.transport autoplay=0\n",
    );
    let _serving = Serving::start_with(&[("OJ_PEER", "anna")], &patch, &[]);
    let ran = oj(&["tell", &patch, "sync"]);
    let stamp = |node: &str| {
        let line = ran
            .out
            .lines()
            .find(|l| l.ends_with(&format!("node {node} ctl.lfo")));
        line.unwrap().split(' ').nth(1).unwrap().to_string()
    };
    let (a, b) = (stamp("a"), stamp("b"));
    assert!(oj(&["tell", &patch, "wire a.value -> b.rate"]).ok);
    let far = format!("merge 9000000000000.0@zed {a} {b} wire b.value -> a.rate");
    assert!(oj(&["tell", &patch, &far]).ok);
    // The broken patch takes an op that gives x another kind, which does
    // not run: the engine still runs x as a transport.
    assert!(oj(&["tell", &patch, "kind x ctl.lfo"]).ok);
    let ran = oj(&["tell", &patch, "fire x.play"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    until("x plays", || {
        oj(&["tell", &patch, "transport x"])
            .out
            .contains("transport x playing")
    });
}

/// A WAV file of `channels` channels at `rate`: 16-bit whole numbers, or
/// 32-bit floats when `float`. `samples` are interleaved.
fn wav_file(channels: u16, rate: u32, float: bool, samples: &[f32]) -> Vec<u8> {
    let (format, width) = if float { (3u16, 4u16) } else { (1, 2) };
    let mut data = Vec::new();
    for sample in samples {
        match float {
            true => data.extend_from_slice(&sample.to_le_bytes()),
            false => data.extend_from_slice(&((sample * 32768.0) as i16).to_le_bytes()),
        }
    }
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    for half in [format, channels] {
        out.extend_from_slice(&half.to_le_bytes());
    }
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * (channels * width) as u32).to_le_bytes());
    for half in [channels * width, width * 8] {
        out.extend_from_slice(&half.to_le_bytes());
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

/// A sampler struck once at the start, heard on `out`.
const SAMPLER: &str = "node beat ctl.pulse rate=0.5\nnode s audio.sample\nnode out audio.out\n\
                       wire beat.tick -> s.play\nwire s.audio -> out.audio\n";

/// Run `oj` with no shared folder of stored bytes, unless a test names one.
fn oj_blobs(args: &[&str]) -> Ran {
    oj_with(&[("OJ_BLOBS", "")], args)
}

/// The hash a `blob:` constant names in what `oj` printed.
fn hash_in(text: &str) -> String {
    let at = text.find("blob:").expect("a blob constant") + 5;
    text[at..at + 64].to_string()
}

#[test]
fn a_file_is_added_as_a_blob_and_played_sample_for_sample() {
    let scratch = Scratch::new("blob-add");
    let patch = scratch.write("song.oj", SAMPLER);
    // 16-bit mono: every value is a whole number of 1/32768, so it comes
    // back exactly, on both sides of a stereo output.
    let mono: Vec<f32> = (0..300)
        .map(|i| (i as f32 * 97.0 - 14000.0) / 32768.0)
        .collect();
    std::fs::write(
        scratch.0.join("tone.wav"),
        wav_file(1, 48_000, false, &mono),
    )
    .unwrap();
    let tone = scratch.0.join("tone.wav").display().to_string();
    let ran = oj_blobs(&["blob", "add", &patch, &tone, "s.sample"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let hex = hash_in(&ran.out);
    assert!(
        ran.out
            .contains(&format!("applied: set s.sample blob:{hex}:tone.wav")),
        "{}",
        ran.out
    );
    let kept = scratch.0.join(format!("song.oj.blobs/{hex}"));
    assert_eq!(std::fs::read(&kept).unwrap(), std::fs::read(&tone).unwrap());

    let render = || {
        let out = scratch.0.join("out.wav");
        let out_arg = out.display().to_string();
        let ran = oj_blobs(&["render", &patch, "--seconds", "0.02", "--out", &out_arg]);
        assert!(ran.ok, "{} {}", ran.out, ran.err);
        assert!(!ran.err.contains("note:"), "{}", ran.err);
        wav_samples(&out)
    };
    let heard = render();
    assert!(
        heard.len() > 900 * 2 && heard.len() % 2 == 0,
        "a stereo render"
    );
    for (frame, pair) in heard.chunks(2).enumerate() {
        let want = mono.get(frame).copied().unwrap_or(0.0);
        assert_eq!(
            (pair[0].to_bits(), pair[1].to_bits()),
            (want.to_bits(), want.to_bits()),
            "frame {frame}"
        );
    }

    // `oj fmt` keeps the constant, and the patch plays the same.
    assert!(oj(&["fmt", &patch]).ok);
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(
        text.contains(&format!("sample=blob:{hex}:tone.wav")),
        "{text}"
    );
    assert_eq!(render(), heard);
    let ran = oj_blobs(&["blob", "list", &patch]);
    assert!(
        ran.out.contains(&format!(
            "blob:{hex}:tone.wav (read by s.sample)  {} bytes, here",
            std::fs::metadata(&kept).unwrap().len()
        )),
        "{}",
        ran.out
    );

    // Floats in stereo: each side keeps its own channel.
    let stereo: Vec<f32> = (0..200)
        .map(|i| {
            if i % 2 == 0 {
                0.25
            } else {
                -0.5 + i as f32 / 1000.0
            }
        })
        .collect();
    std::fs::write(
        scratch.0.join("wide.wav"),
        wav_file(2, 48_000, true, &stereo),
    )
    .unwrap();
    let wide = scratch.0.join("wide.wav").display().to_string();
    assert!(oj_blobs(&["blob", "add", &patch, &wide, "s.sample"]).ok);
    let heard = render();
    for (frame, pair) in heard.chunks(2).enumerate() {
        let want = |side: usize| stereo.get(frame * 2 + side).copied().unwrap_or(0.0);
        assert_eq!((pair[0], pair[1]), (want(0), want(1)), "frame {frame}");
    }

    // Two nodes of the kind play two samples at once, each its own.
    let ran = oj_blobs(&[
        "op",
        &patch,
        &format!("node t audio.sample sample=blob:{hex}"),
    ]);
    assert!(ran.ok, "{}", ran.err);
    for op in [
        "node out2 audio.out",
        "wire beat.tick -> t.play",
        "wire t.audio -> out2.audio",
    ] {
        assert!(oj_blobs(&["op", &patch, op]).ok, "{op}");
    }
    let heard = render();
    for (frame, pair) in heard.chunks(2).enumerate() {
        let want = |side: usize| {
            stereo.get(frame * 2 + side).copied().unwrap_or(0.0)
                + mono.get(frame).copied().unwrap_or(0.0)
        };
        assert_eq!((pair[0], pair[1]), (want(0), want(1)), "frame {frame}");
    }

    // Without a port, the constant is printed for an op of your own.
    let ran = oj_blobs(&["blob", "add", &patch, &tone]);
    assert!(
        ran.ok && ran.out.ends_with(&format!("blob:{hex}:tone.wav\n")),
        "{}",
        ran.out
    );
    // A constant is checked like any other value.
    let ran = oj_blobs(&["op", &patch, &format!("set beat.rate blob:{hex}")]);
    assert!(!ran.ok && ran.err.contains("is a bytes"), "{}", ran.err);
    let ran = oj_blobs(&["op", &patch, "set s.sample blob:1234"]);
    assert!(
        !ran.ok && ran.err.contains("64 small hex digits"),
        "{}",
        ran.err
    );
}

#[test]
fn a_blob_a_swap_dropped_is_not_needed() {
    let scratch = Scratch::new("blob-swapped");
    let hex = "ab".repeat(32);
    let patch = scratch.write(
        "song.oj",
        &format!("{SAMPLER}set s.sample blob:{hex}:kick.wav\nkind s audio.sine\n"),
    );
    // A sine has no sample: the bytes are not missing.
    let ran = oj_blobs(&["blob", "check", &patch]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
}

#[test]
fn a_blob_that_is_missing_or_damaged_leaves_its_input_empty_and_is_said() {
    let scratch = Scratch::new("blob-lack");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let patch = scratch.write(
        "song.oj",
        &format!("{SAMPLER}set s.sample blob:{hex}:kick.wav\n"),
    );
    let out = scratch.0.join("out.wav").display().to_string();
    let render = || {
        let ran = oj_blobs(&["render", &patch, "--seconds", "0.01", "--out", &out]);
        assert!(ran.ok, "a patch loads before its bytes come: {}", ran.err);
        (ran.err, wav_samples(Path::new(&out)))
    };
    // A patch arrives before its bytes: it checks, plays silence and says so.
    assert!(oj_blobs(&["check", &patch]).ok);
    let (said, heard) = render();
    assert!(
        said.contains(&format!("blob:{hex}:kick.wav (read by s.sample) is not in")),
        "{said}"
    );
    assert!(heard.iter().all(|s| *s == 0.0));
    let ran = oj_blobs(&["blob", "check", &patch]);
    assert!(!ran.ok && ran.err.contains("is not in"), "{}", ran.err);
    assert!(oj_blobs(&["blob", "list", &patch]).out.contains("missing"));

    // A file under the hash's name that is not those bytes is not given.
    let file = scratch.0.join(format!("song.oj.blobs/{hex}"));
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let mut wrong = bytes.clone();
    wrong[60] ^= 0x40;
    std::fs::write(&file, &wrong).unwrap();
    let (said, heard) = render();
    assert!(said.contains("is not the bytes its name says"), "{said}");
    assert!(heard.iter().all(|s| *s == 0.0));
    assert!(!oj_blobs(&["blob", "check", &patch]).ok);

    // The right bytes play.
    std::fs::write(&file, &bytes).unwrap();
    let (said, heard) = render();
    assert!(!said.contains("note:"), "{said}");
    assert_eq!(heard[0], 0.5);

    // A file nothing names is said, and removed only when asked.
    let other = scratch.0.join("other.wav");
    std::fs::write(&other, b"not named").unwrap();
    let ran = oj_blobs(&["blob", "add", &patch, &other.display().to_string()]);
    let unused = hash_in(&ran.out);
    let ran = oj_blobs(&["blob", "check", &patch]);
    assert!(
        ran.ok && ran.out.contains(&format!("{unused} is named by nothing")),
        "{}",
        ran.out
    );
    assert!(scratch.0.join(format!("song.oj.blobs/{unused}")).exists());
    let ran = oj_blobs(&["blob", "gc", &patch]);
    assert!(
        ran.ok && ran.out.contains("1 file(s) removed"),
        "{}",
        ran.out
    );
    assert!(!scratch.0.join(format!("song.oj.blobs/{unused}")).exists());
    assert!(file.exists());

    // A folder that patches share is looked in after the patch's own.
    let shared = scratch.0.join("shared").display().to_string();
    std::fs::remove_file(&file).unwrap();
    let with = [("OJ_BLOBS", shared.as_str())];
    let source = scratch.0.join("kick.wav");
    std::fs::write(&source, &bytes).unwrap();
    let ran = oj_with(
        &with,
        &[
            "blob",
            "add",
            &patch,
            &source.display().to_string(),
            "--shared",
        ],
    );
    assert!(ran.ok, "{}", ran.err);
    assert!(oj_with(&with, &["blob", "list", &patch])
        .out
        .contains("bytes, shared"));
    let ran = oj_with(&with, &["blob", "check", &patch]);
    assert!(
        ran.ok && ran.out.contains("lies only in"),
        "{} {}",
        ran.out,
        ran.err
    );
    let ran = oj_with(
        &with,
        &["render", &patch, "--seconds", "0.01", "--out", &out],
    );
    assert!(ran.ok && !ran.err.contains("note:"), "{}", ran.err);
    assert_eq!(wav_samples(Path::new(&out))[0], 0.5);
}

#[test]
fn two_copies_that_set_a_blob_apart_merge_and_bring_its_bytes() {
    let scratch = Scratch::new("blob-merge");
    let here = scratch.write("here/song.oj", SAMPLER);
    let there = scratch.write("there/song.oj", SAMPLER);
    let anna = [("OJ_PEER", "anna"), ("OJ_BLOBS", "")];
    let ben = [("OJ_PEER", "ben"), ("OJ_BLOBS", "")];
    assert!(oj_with(&anna, &["merge", &here]).ok);
    std::fs::copy(format!("{here}.log"), format!("{there}.log")).unwrap();
    let file = |name: &str, level: f32| {
        let path = scratch.0.join(name);
        std::fs::write(&path, wav_file(1, 48_000, false, &[level; 50])).unwrap();
        path.display().to_string()
    };
    // Anna sets the sample, then Ben sets another a moment later.
    let ran = oj_with(
        &anna,
        &["blob", "add", &here, &file("soft.wav", 0.25), "s.sample"],
    );
    assert!(ran.ok, "{}", ran.err);
    assert!(oj_with(&anna, &["merge", &here]).ok);
    std::thread::sleep(std::time::Duration::from_millis(50));
    let ran = oj_with(
        &ben,
        &["blob", "add", &there, &file("loud.wav", 0.75), "s.sample"],
    );
    assert!(ran.ok, "{}", ran.err);
    let loud = hash_in(&ran.out);
    assert!(oj_with(&ben, &["merge", &there]).ok);

    // The later edit wins, and its bytes come along from the other copy.
    let ran = oj_with(&anna, &["merge", &here, &there]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    assert!(
        ran.out
            .contains(&format!("set s.sample blob:{loud}:loud.wav")),
        "{}",
        ran.out
    );
    assert!(
        ran.out.contains(&format!("took blob:{loud}:loud.wav")),
        "{}",
        ran.out
    );
    assert!(scratch
        .0
        .join(format!("here/song.oj.blobs/{loud}"))
        .exists());
    let out = scratch.0.join("out.wav").display().to_string();
    let ran = oj_blobs(&["render", &here, "--seconds", "0.01", "--out", &out]);
    assert!(ran.ok && !ran.err.contains("note:"), "{}", ran.err);
    assert_eq!(wav_samples(Path::new(&out))[0], 0.75);
    // Merged the other way, both hold the same.
    let ran = oj_with(&ben, &["merge", &there, &here]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let constant = |path: &str| {
        let patch = oj_core::Patch::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
        patch.node("s").unwrap().sets.clone()
    };
    assert_eq!(constant(&here), constant(&there));
}

#[test]
fn a_frozen_patch_keeps_the_blobs_it_names_beside_it() {
    let scratch = Scratch::new("blob-freeze");
    let patch = scratch.write("song.oj", SAMPLER);
    let shared = scratch.0.join("shared").display().to_string();
    let with = [("OJ_BLOBS", shared.as_str())];
    let source = scratch.0.join("kick.wav");
    std::fs::write(&source, wav_file(1, 48_000, false, &[0.5; 64])).unwrap();
    let ran = oj_with(
        &with,
        &[
            "blob",
            "add",
            &patch,
            &source.display().to_string(),
            "s.sample",
            "--shared",
        ],
    );
    assert!(ran.ok, "{}", ran.err);
    let hex = hash_in(&ran.out);
    assert!(!scratch.0.join(format!("song.oj.blobs/{hex}")).exists());
    let ran = oj_with(&with, &["freeze", &patch]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    assert!(
        ran.out.contains(&format!("took blob:{hex}:kick.wav")),
        "{}",
        ran.out
    );
    assert!(scratch.0.join(format!("song.oj.blobs/{hex}")).exists());
    // With the patch, its pins, its frozen kinds and its blobs, it plays
    // where the shared folder is not.
    let out = scratch.0.join("out.wav").display().to_string();
    let ran = oj_blobs(&["render", &patch, "--seconds", "0.01", "--out", &out]);
    assert!(ran.ok && !ran.err.contains("note:"), "{}", ran.err);
    assert_eq!(wav_samples(Path::new(&out))[0], 0.5);
}

#[test]
fn an_instrument_plays_the_sound_that_ships_beside_the_kinds() {
    let scratch = Scratch::new("blob-shipped");
    let home = scratch.0.join("home");
    ship(&home, &["audio.sample", "ctl.pulse"]);
    let bytes = wav_file(1, 48_000, false, &[0.5; 64]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    scratch.write(
        "home/kinds/test.kick/kind.oj",
        "kind test.kick\nin play event trigger -> s.play\nout audio stream <- s.audio\n",
    );
    scratch.write(
        "home/kinds/test.kick/patch.oj",
        &format!("node s audio.sample sample=blob:{hex}:kick.wav\n"),
    );
    scratch.write("home/kinds/test.kick/README.md", "A kick.\n");
    let patch = scratch.write(
        "song.oj",
        "node beat ctl.pulse rate=0.5\nnode k test.kick\nnode out audio.out\n\
         wire beat.tick -> k.play\nwire k.audio -> out.audio\n",
    );
    let home_arg = home.display().to_string();
    let env = [("OJ_BLOBS", ""), ("OJ_HOME", home_arg.as_str())];
    let out = scratch.0.join("out.wav");
    let out_arg = out.display().to_string();
    let render = || {
        oj_with(
            &env,
            &["render", &patch, "--seconds", "0.01", "--out", &out_arg],
        )
    };

    // Without the sound the instrument is silent, and it is said who reads it.
    let ran = render();
    let said = format!("blob:{hex}:kick.wav (read by k/s.sample)");
    assert!(ran.ok && ran.err.contains(&said), "{}", ran.err);
    assert_eq!(wav_samples(&out)[0], 0.0);
    let ran = oj_with(&env, &["blob", "check", &patch]);
    assert!(!ran.ok && ran.err.contains(&said), "{}", ran.err);
    // Bytes that are not the ones the name says are never played.
    let shipped = home.join("sounds").join(&hex);
    std::fs::create_dir_all(home.join("sounds")).unwrap();
    std::fs::write(&shipped, "other").unwrap();
    let ran = render();
    assert!(
        ran.err.contains("is not the bytes its name says"),
        "{}",
        ran.err
    );

    // With it the first frame sounds, and nothing is copied to the project.
    std::fs::write(&shipped, &bytes).unwrap();
    let ran = render();
    assert!(ran.ok && !ran.err.contains("note:"), "{}", ran.err);
    assert_eq!(wav_samples(&out)[0], 0.5);
    let ran = oj_with(&env, &["blob", "list", &patch]);
    let line = format!("{said}  {} bytes, shipped", bytes.len());
    assert!(ran.out.contains(&line), "{}", ran.out);
    let ran = oj_with(&env, &["blob", "check", &patch]);
    assert!(
        ran.ok && ran.out.contains("ok (1 blobs, 1 shipped with Openjammer)"),
        "{}{}",
        ran.out,
        ran.err
    );
    assert!(oj_with(&env, &["blob", "gc", &patch]).ok);
    assert!(shipped.is_file());
    let own = scratch.0.join("song.oj.blobs");
    assert!(!own.exists());

    // A served patch has it too, and gives it to who asks.
    {
        let _serving = Serving::start_with(&env, &patch, &[]);
        assert!(!oj(&["tell", &patch, "missing"]).out.contains("missing"));
        let ran = oj(&["tell", &patch, &format!("fetch {hex}")]);
        assert!(ran.out.starts_with(&format!("blob {hex} ")), "{}", ran.out);
        let direct = format!("node t audio.sample sample=blob:{hex}:kick.wav");
        assert!(oj(&["tell", &patch, &direct]).ok);
        let ran = oj(&["tell", &patch, "blobs"]);
        let line = format!("stored {hex} {} shipped \"kick.wav\" t.sample", bytes.len());
        assert!(ran.out.contains(&line), "{}", ran.out);
        assert!(oj(&["tell", &patch, "del t"]).ok);
    }
    assert!(!own.exists());

    // Frozen, the patch keeps the instrument as it is, and so its sound: it
    // plays with an Openjammer that ships another.
    let ran = oj_with(&env, &["freeze", &patch]);
    let took = format!("took blob:{hex}:kick.wav (read by k/s.sample)");
    assert!(ran.ok && ran.out.contains(&took), "{}{}", ran.out, ran.err);
    std::fs::remove_file(&shipped).unwrap();
    assert!(oj_with(&env, &["blob", "gc", &patch]).ok);
    let ran = render();
    assert!(ran.ok && !ran.err.contains("note:"), "{}", ran.err);
    assert_eq!(wav_samples(&out)[0], 0.5);
}

/// A worker for the tests that says how many bytes it was given and their sum.
const MEASURE: &str = r#"
use std::io::{BufRead, Read, Write};
fn main() {
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).unwrap() == 0 {
            return;
        }
        let mut said = String::new();
        loop {
            line.clear();
            input.read_line(&mut line).unwrap();
            let words: Vec<&str> = line.split_whitespace().collect();
            if words[0] == "end" {
                break;
            }
            let mut bytes = vec![0; words[3].parse::<usize>().unwrap() + 1];
            input.read_exact(&mut bytes).unwrap();
            bytes.pop();
            let sum: u64 = bytes.iter().map(|b| *b as u64).sum();
            said = format!("{} {} bytes, sum {sum}", words[2], bytes.len());
        }
        print!("out said text {}\n{}\n", said.len(), said);
        println!("done");
        std::io::stdout().flush().unwrap();
    }
}
"#;

#[test]
fn a_worker_is_given_the_bytes_of_a_blob() {
    let scratch = Scratch::new("blob-worker");
    let grants = scratch.0.join("grants").display().to_string();
    scratch.kind(
        "test.measure",
        "kind test.measure\nclock job\nworker ./worker\nin sample value bytes\nout said value text\n",
        MEASURE,
    );
    let dir = scratch.0.join("kinds/test.measure");
    let built = Command::new("rustc")
        .args(["-O", "-o"])
        .arg(dir.join("worker"))
        .arg(dir.join("kind.rs"))
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    std::fs::remove_file(dir.join("kind.rs")).unwrap();
    let bytes: Vec<u8> = (0..1000u32).map(|i| (i * 7 % 256) as u8).collect();
    let sum: u64 = bytes.iter().map(|b| *b as u64).sum();
    std::fs::write(scratch.0.join("data.bin"), &bytes).unwrap();
    let patch = scratch.write(
        "song.oj",
        "node m test.measure\nnode say ctl.print\nwire m.said -> say.text\n",
    );
    let env = [("OJ_GRANTS", grants.as_str()), ("OJ_BLOBS", "")];
    let data = scratch.0.join("data.bin").display().to_string();
    assert!(oj_with(&env, &["blob", "add", &patch, &data, "m.sample"]).ok);
    assert!(oj_with(&env, &["grant", "test.measure", &patch]).ok);
    let ran = oj_with(&env, &["render", &patch, "--seconds", "0.1"]);
    assert!(ran.ok, "{}", ran.err);
    assert!(
        ran.out
            .contains(&format!("say: bytes 1000 bytes, sum {sum}")),
        "{}",
        ran.out
    );
}

#[test]
fn served_patches_say_what_they_lack_and_fetch_it_from_each_other_when_linked() {
    let scratch = Scratch::new("blob-link");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let text = format!("{SAMPLER}set s.sample blob:{hex}:kick.wav\n");
    let here = scratch.write("here/song.oj", &text);
    let there = scratch.write("there/song.oj", &text);
    std::fs::create_dir_all(format!("{here}.blobs")).unwrap();
    std::fs::write(format!("{here}.blobs/{hex}"), &bytes).unwrap();
    let anna = [("OJ_PEER", "anna"), ("OJ_BLOBS", "")];
    assert!(oj_with(&anna, &["merge", &here]).ok);
    std::fs::copy(format!("{here}.log"), format!("{there}.log")).unwrap();
    let _anna = Serving::start_with(&anna, &here, &[]);
    let _ben = Serving::start_with(&[("OJ_PEER", "ben"), ("OJ_BLOBS", "")], &there, &[]);

    // The copy that lacks the bytes runs and says what it lacks.
    let missing = format!("missing blob:{hex}:kick.wav (read by s.sample)");
    assert_eq!(
        oj(&["tell", &there, "missing"]).out,
        format!("{missing}\nok\n")
    );
    assert_eq!(oj(&["tell", &here, "missing"]).out, "ok\n");
    // It takes only the bytes its hash names, and only what it lacks.
    let ran = oj(&["tell", &there, &format!("blob {hex} 4 0 AAAAAA==")]);
    assert!(
        !ran.ok && ran.out.contains("not the ones its hash names"),
        "{}",
        ran.out
    );
    let other = "0".repeat(64);
    let ran = oj(&["tell", &there, &format!("blob {other} 4 0 AAAAAA==")]);
    assert!(!ran.ok && ran.out.contains("does not lack"), "{}", ran.out);
    // The copy that has them hands them out in pieces.
    let ran = oj(&["tell", &here, &format!("fetch {hex}")]);
    assert!(
        ran.ok
            && ran
                .out
                .starts_with(&format!("blob {hex} {} 0 ", bytes.len())),
        "{}",
        ran.out
    );
    assert!(!oj(&["tell", &here, &format!("fetch {other}")]).ok);

    // Linked, the one that lacks them fetches them from the other.
    let mut link = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["link", &here, &there])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    until("ben has the bytes", || {
        oj(&["tell", &there, "missing"]).out == "ok\n"
    });
    assert_eq!(
        std::fs::read(format!("{there}.blobs/{hex}")).unwrap(),
        bytes
    );

    // A blob set on one side reaches the other with its bytes, in more than
    // one piece.
    let samples: Vec<f32> = (0..200_000).map(|i| (i % 200) as f32 / 400.0).collect();
    let more = wav_file(1, 48_000, false, &samples);
    assert!(more.len() > oj::blobs::PIECE);
    let source = scratch.0.join("more.wav");
    std::fs::write(&source, &more).unwrap();
    let ran = oj_with(
        &[("OJ_BLOBS", "")],
        &["blob", "add", &here, &source.display().to_string()],
    );
    let constant = ran.out.lines().last().unwrap().to_string();
    assert!(oj(&["tell", &here, &format!("set s.sample {constant}")]).ok);
    let hex = hash_in(&constant);
    let arrived = format!("{there}.blobs/{hex}");
    until("the new bytes arrive", || {
        std::fs::read(&arrived).is_ok_and(|b| b == more)
    });
    assert_eq!(oj(&["tell", &there, "missing"]).out, "ok\n");
    assert!(oj(&["tell", &there, "stop"]).ok);
    until("the link ends", || link.try_wait().unwrap().is_some());
}

#[test]
fn a_served_patch_hands_out_the_bytes_a_kind_made_of_a_patch_names() {
    let scratch = Scratch::new("blob-inside");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let text = "node k my.kick\nnode out audio.out\nwire k.audio -> out.audio\n";
    let inside = format!("node s audio.sample sample=blob:{hex}:kick.wav\n");
    for side in ["here", "there"] {
        let kind = "kind my.kick\nout audio stream <- s.audio\n";
        scratch.write(&format!("{side}/kinds/my.kick/kind.oj"), kind);
        scratch.write(&format!("{side}/kinds/my.kick/patch.oj"), &inside);
        scratch.write(&format!("{side}/kinds/my.kick/README.md"), "A kick.\n");
    }
    let here = scratch.write("here/song.oj", text);
    let there = scratch.write("there/song.oj", text);
    std::fs::create_dir_all(format!("{here}.blobs")).unwrap();
    std::fs::write(format!("{here}.blobs/{hex}"), &bytes).unwrap();
    let env = [("OJ_BLOBS", "")];
    let _here = Serving::start_with(&env, &here, &[]);
    let _there = Serving::start_with(&env, &there, &[]);
    // The one without the bytes asks for them, though no node of its own
    // patch names them: a node inside its kind does.
    let ran = oj(&["tell", &there, "missing"]);
    assert!(
        ran.out.contains(&format!("missing blob:{hex}")),
        "{}",
        ran.out
    );
    // And the one with them hands them out.
    let ran = oj(&["tell", &here, &format!("fetch {hex}")]);
    assert!(
        ran.ok
            && ran
                .out
                .starts_with(&format!("blob {hex} {} 0 ", bytes.len())),
        "{}",
        ran.out
    );
    // Still nothing that the running patch does not name.
    let other = oj::hash::hex(&oj::hash::of(b"other"));
    std::fs::write(format!("{here}.blobs/{other}"), b"other").unwrap();
    assert!(!oj(&["tell", &here, &format!("fetch {other}")]).ok);
}

#[test]
fn two_clients_that_send_the_same_bytes_at_once_do_not_spoil_each_other() {
    use std::io::{BufRead, Write};
    let scratch = Scratch::new("blob-twice");
    let bytes = wav_file(1, 48_000, false, &[0.25; 250_000]);
    assert!(bytes.len() > oj::blobs::PIECE, "two pieces");
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let there = scratch.write("song.oj", &format!("{SAMPLER}set s.sample blob:{hex}\n"));
    let _there = Serving::start_with(&[("OJ_BLOBS", "")], &there, &[]);
    let pieces: Vec<String> = bytes
        .chunks(oj::blobs::PIECE)
        .enumerate()
        .map(|(i, piece)| {
            let text = oj_core::base64::encode(piece);
            format!(
                "blob {hex} {} {} {text}\n",
                bytes.len(),
                i * oj::blobs::PIECE
            )
        })
        .collect();
    let mut clients: Vec<_> = (0..2)
        .map(|_| {
            let (read, write) = oj::serve::connect(Path::new(&there)).unwrap();
            (std::io::BufReader::new(read), write)
        })
        .collect();
    // Two linked peers answer the same `missing` notice, a piece each in
    // turn: neither spoils what the other sent.
    for piece in &pieces {
        for (read, write) in &mut clients {
            write.write_all(piece.as_bytes()).unwrap();
            write.flush().unwrap();
            let mut answer = String::new();
            loop {
                answer.clear();
                read.read_line(&mut answer).unwrap();
                if answer.starts_with("ok") || answer.starts_with("refused") {
                    break;
                }
                // Once one has given them all, the other's are not wanted.
                if answer.starts_with("why") && !answer.contains("does not lack") {
                    panic!("{answer}");
                }
            }
        }
    }
    assert_eq!(oj(&["tell", &there, "missing"]).out, "ok\n");
    assert_eq!(
        std::fs::read(format!("{there}.blobs/{hex}")).unwrap(),
        bytes
    );
}

#[test]
fn blobs_lists_the_project_library_and_keep_adds_to_it_without_naming() {
    let scratch = Scratch::new("blob-library");
    let kick = wav_file(1, 48_000, false, &[0.5; 100]);
    let snare = wav_file(1, 48_000, false, &[0.25; 100]);
    let (kick_hex, snare_hex) = (
        oj::hash::hex(&oj::hash::of(&kick)),
        oj::hash::hex(&oj::hash::of(&snare)),
    );
    let lost = "1".repeat(64);
    let shared_only = oj::hash::hex(&oj::hash::of(b"another project's"));
    let patch = scratch.write(
        "song.oj",
        &format!("{SAMPLER}set s.sample blob:{kick_hex}:kick.wav\nnode t audio.sample sample=blob:{lost}:gone.wav\n"),
    );
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(format!("{patch}.blobs/{kick_hex}"), &kick).unwrap();
    std::fs::write(format!("{patch}.blobs/{snare_hex}"), &snare).unwrap();
    let shared = scratch.0.join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(shared.join(&shared_only), b"another project's").unwrap();
    let _serving = Serving::start_with(&[("OJ_BLOBS", &shared.display().to_string())], &patch, &[]);
    until("it answers", || oj(&["tell", &patch, "check"]).ok);

    // What the patch names, wherever it lies, and every file beside it; not
    // the shared folder's other files.
    let ran = oj(&["tell", &patch, "blobs"]);
    assert!(ran.ok, "{}", ran.out);
    let mut expected = vec![
        format!(
            "stored {kick_hex} {} here \"kick.wav\" s.sample",
            kick.len()
        ),
        format!("stored {snare_hex} {} here \"\" -", snare.len()),
        format!("stored {lost} 0 missing \"gone.wav\" t.sample"),
    ];
    expected.sort_by(|a, b| a.split(' ').nth(1).cmp(&b.split(' ').nth(1)));
    expected.push("ok".to_string());
    assert_eq!(ran.out.lines().collect::<Vec<_>>(), expected);
    // A file the patch does not name is listed and not handed out.
    assert!(!oj(&["tell", &patch, &format!("fetch {snare_hex}")]).ok);
    // The library asks for it as `kept`, to play it; never for another project's.
    let ran = oj(&["tell", &patch, &format!("fetch {snare_hex} kept")]);
    let given = format!("blob {snare_hex} {} 0 ", snare.len());
    assert!(ran.ok && ran.out.starts_with(&given), "{}", ran.out);
    assert!(!oj(&["tell", &patch, &format!("fetch {shared_only} kept")]).ok);

    // `keep` takes bytes no input names, from the client that said it.
    let hat = wav_file(1, 48_000, false, &[0.125; 100]);
    let hat_hex = oj::hash::hex(&oj::hash::of(&hat));
    let mut ask = asking(&patch);
    let piece = format!(
        "blob {hat_hex} {} 0 {}",
        hat.len(),
        oj_core::base64::encode(&hat)
    );
    let (ok, said) = ask(&piece);
    assert!(
        !ok && said.iter().any(|l| l.contains("does not lack")),
        "{said:?}"
    );
    assert!(!ask(&format!("keep {hat_hex} 300000000")).0, "too large");
    assert_eq!(
        ask(&format!("keep {hat_hex} {}", hat.len())),
        (true, vec![format!("keeping {hat_hex}")])
    );
    assert_eq!(ask(&piece), (true, vec![format!("kept {hat_hex}")]));
    assert_eq!(
        std::fs::read(format!("{patch}.blobs/{hat_hex}")).unwrap(),
        hat
    );
    assert_eq!(
        ask(&format!("keep {hat_hex} {}", hat.len())),
        (true, vec![format!("kept {hat_hex}")]),
        "it is there"
    );
    // Other bytes than the hash names are let go, and the wait with them.
    let other = oj::hash::hex(&oj::hash::of(b"wanted"));
    assert!(ask(&format!("keep {other} 4")).0);
    assert!(!ask(&format!("blob {other} 4 0 AAAAAA==")).0);
    assert!(
        !ask(&format!(
            "blob {other} 6 0 {}",
            oj_core::base64::encode(b"wanted")
        ))
        .0
    );
    assert!(oj(&["tell", &patch, "blobs"])
        .out
        .contains(&format!("stored {hat_hex} {} here", hat.len())));
}

/// A client of the engine that serves `patch`: a request, and whether it was
/// taken with the lines said before that.
fn asking(patch: &str) -> impl FnMut(&str) -> (bool, Vec<String>) + use<> {
    use std::io::{BufRead, Write};
    let (read, mut write) = oj::serve::connect(Path::new(patch)).unwrap();
    let mut read = std::io::BufReader::new(read);
    move |line| {
        write.write_all(format!("{line}\n").as_bytes()).unwrap();
        write.flush().unwrap();
        let mut said = Vec::new();
        loop {
            let mut answer = String::new();
            let read_bytes = read.read_line(&mut answer).unwrap();
            assert!(
                read_bytes > 0,
                "the server closed the connection before ok or refused"
            );
            let answer = answer.trim_end().to_string();
            if answer == "ok" || answer == "refused" {
                return (answer == "ok", said);
            }
            said.push(answer);
        }
    }
}

/// The `blob` lines that give `bytes` under the hash `hex`.
fn blob_lines(hex: &str, bytes: &[u8]) -> Vec<String> {
    let pieces = bytes.chunks(oj::blobs::PIECE).enumerate();
    let line = |(i, piece): (usize, &[u8])| {
        let (size, text) = (bytes.len(), oj_core::base64::encode(piece));
        format!("blob {hex} {size} {} {text}", i * oj::blobs::PIECE)
    };
    pieces.map(line).collect()
}

#[test]
fn a_large_blob_is_kept_beside_the_engine_and_answered_once_it_is() {
    use std::io::{BufRead, Write};
    let scratch = Scratch::new("blob-keep-large");
    let patch = scratch.write("song.oj", SAMPLER);
    let _serving = Serving::start_with(&[("OJ_BLOBS", "")], &patch, &[]);
    until("it answers", || oj(&["tell", &patch, "check"]).ok);
    let song = |level: f32| wav_file(1, 48_000, false, &vec![level; 1 << 20]);
    let hex = |bytes: &[u8]| oj::hash::hex(&oj::hash::of(bytes));
    let file = |hex: &str| std::fs::read(format!("{patch}.blobs/{hex}")).ok();
    let mut ask = asking(&patch);
    // For the library: it lies there once the last piece is answered.
    let one = song(0.125);
    let name = hex(&one);
    assert!(ask(&format!("keep {name} {}", one.len())).0);
    let lines = blob_lines(&name, &one);
    assert!(lines.len() > 1 && one.len() > 1 << 20);
    let answers: Vec<_> = lines.iter().map(|line| ask(line)).collect();
    assert!(answers.iter().all(|(ok, _)| *ok), "{answers:?}");
    assert_eq!(answers.last().unwrap().1, [format!("kept {name}")]);
    assert_eq!(file(&name).as_ref(), Some(&one));
    // It is there: nothing is sent again, unless the file was spoiled.
    let again = format!("keep {name} {}", one.len());
    assert_eq!(ask(&again), (true, vec![format!("kept {name}")]));
    std::fs::write(format!("{patch}.blobs/{name}"), vec![0; one.len()]).unwrap();
    assert_eq!(ask(&again), (true, vec![format!("keeping {name}")]));
    for line in &lines {
        assert!(ask(line).0);
    }
    assert_eq!(file(&name).as_ref(), Some(&one));
    // Bytes that are not the ones named are let go, and said so.
    let two = song(0.25);
    let name = hex(&two);
    assert!(ask(&format!("keep {name} {}", one.len())).0);
    let last = blob_lines(&name, &one).iter().map(|line| ask(line)).last();
    let (ok, said) = last.unwrap();
    assert!(
        !ok && said[0].contains("not the ones its hash names"),
        "{said:?}"
    );
    assert_eq!(file(&name), None);
    // Bytes the patch names are given to the input that lacked them.
    assert!(ask(&format!("set s.sample blob:{name}:two.wav")).0);
    assert!(ask("missing").1.iter().any(|l| l.contains(&name)));
    for line in blob_lines(&name, &two) {
        assert!(ask(&line).0);
    }
    assert!(!ask("missing").1.iter().any(|l| l.contains(&name)));
    // Bytes that came whole are kept, also when who sent them has left, and
    // when the service stops right after.
    for (level, end) in [(0.5, ""), (0.75, "stop\n")] {
        let one = song(level);
        let name = hex(&one);
        let mut lines = blob_lines(&name, &one);
        let last = lines.pop().unwrap();
        lines.insert(0, format!("keep {name} {}", one.len()));
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
        write
            .write_all((lines.join("\n") + "\n").as_bytes())
            .unwrap();
        let mut read = std::io::BufReader::new(read);
        let taken = (&mut read).lines().filter(|l| l.as_ref().unwrap() == "ok");
        assert_eq!(taken.take(lines.len()).count(), lines.len());
        write
            .write_all(format!("{last}\n{end}").as_bytes())
            .unwrap();
        if !end.is_empty() {
            let said: Vec<_> = read.lines().map_while(Result::ok).collect();
            assert!(said.contains(&format!("kept {name}")), "{said:?}");
            assert_eq!(file(&name).as_ref(), Some(&one));
            continue;
        }
        drop((read, write));
        until("it is kept", || file(&name).as_ref() == Some(&one));
    }
}

#[test]
fn an_edit_between_the_pieces_of_a_kept_blob_lets_none_of_them_go() {
    let scratch = Scratch::new("blob-keep-edit");
    let patch = scratch.write("song.oj", SAMPLER);
    let _serving = Serving::start_with(&[("OJ_BLOBS", "")], &patch, &[]);
    until("it answers", || oj(&["tell", &patch, "check"]).ok);
    let hat = wav_file(1, 48_000, false, &[0.125; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&hat));
    let mut ask = asking(&patch);
    assert!(ask(&format!("keep {hex} {}", hat.len())).0);
    let half = hat.len() / 2;
    let (ok, said) = ask(&format!(
        "blob {hex} {} 0 {}",
        hat.len(),
        oj_core::base64::encode(&hat[..half])
    ));
    assert!(ok, "{said:?}");
    // Someone edits the patch while the bytes are on their way.
    assert!(oj(&["tell", &patch, "node more ctl.lfo"]).ok);
    let (ok, said) = ask(&format!(
        "blob {hex} {} {half} {}",
        hat.len(),
        oj_core::base64::encode(&hat[half..])
    ));
    assert!(ok && said.contains(&format!("kept {hex}")), "{said:?}");
    assert_eq!(std::fs::read(format!("{patch}.blobs/{hex}")).unwrap(), hat);
}

#[test]
fn a_blob_set_on_one_side_is_fetched_from_the_other_that_has_its_bytes() {
    let scratch = Scratch::new("blob-order");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let here = scratch.write("here/song.oj", SAMPLER);
    let there = scratch.write("there/song.oj", SAMPLER);
    // Only the other side has the bytes, and neither patch names them yet.
    std::fs::create_dir_all(format!("{there}.blobs")).unwrap();
    std::fs::write(format!("{there}.blobs/{hex}"), &bytes).unwrap();
    let anna = [("OJ_PEER", "anna"), ("OJ_BLOBS", "")];
    assert!(oj_with(&anna, &["merge", &here]).ok);
    std::fs::copy(format!("{here}.log"), format!("{there}.log")).unwrap();
    let _anna = Serving::start_with(&anna, &here, &[]);
    let _ben = Serving::start_with(&[("OJ_PEER", "ben"), ("OJ_BLOBS", "")], &there, &[]);
    let mut link = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["link", &here, &there])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    // The edit reaches the other side before the ask for its bytes does,
    // so the other side names the blob when it is asked.
    assert!(oj(&["tell", &here, &format!("set s.sample blob:{hex}")]).ok);
    let started = std::time::Instant::now();
    while oj(&["tell", &here, "missing"]).out != "ok\n" {
        assert!(
            started.elapsed().as_secs() < 10,
            "the bytes never came: {}",
            oj(&["tell", &here, "missing"]).out
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(std::fs::read(format!("{here}.blobs/{hex}")).unwrap(), bytes);
    assert!(oj(&["tell", &there, "stop"]).ok);
    until("the link ends", || link.try_wait().unwrap().is_some());
}

#[test]
fn a_node_put_in_while_served_has_its_blob_from_its_first_run() {
    let scratch = Scratch::new("blob-first");
    // Keeps the length of the bytes it was given on its first run.
    scratch.kind(
        "test.first",
        "kind test.first\nclock own\nin rate value default=4\nin sample value bytes\nout seen value\n",
        "pub struct State { seen: f32, ran: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
         if s.ran == 0 { s.seen = p.bytes(IN_SAMPLE).len() as f32; s.ran = 1; }\n    \
         p.set(OUT_SEEN, s.seen);\n}\n",
    );
    let bytes: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let patch = scratch.write("song.oj", "node lfo ctl.lfo\n");
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(format!("{patch}.blobs/{hex}"), &bytes).unwrap();
    let _serving = Serving::start_with(&[("OJ_BLOBS", "")], &patch, &[]);
    let ran = oj(&[
        "tell",
        &patch,
        &format!("node f test.first sample=blob:{hex}"),
    ]);
    assert!(ran.ok, "{}", ran.out);
    std::thread::sleep(std::time::Duration::from_millis(400));
    let ran = oj(&["tell", &patch, "watch f.seen"]);
    assert!(ran.out.starts_with("value f.seen 1000\n"), "{}", ran.out);
}

#[test]
fn freezing_says_when_the_bytes_could_not_be_put_beside_the_patch() {
    let scratch = Scratch::new("blob-freeze-fails");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let shared = scratch.0.join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(shared.join(&hex), &bytes).unwrap();
    let patch = scratch.write("song.oj", &format!("{SAMPLER}set s.sample blob:{hex}\n"));
    // Where the bytes beside the patch go, a file lies: nothing can be put.
    std::fs::write(format!("{patch}.blobs"), "in the way").unwrap();
    let shared = shared.display().to_string();
    let ran = oj_with(&[("OJ_BLOBS", shared.as_str())], &["freeze", &patch]);
    assert!(!ran.ok, "{}{}", ran.out, ran.err);
    assert!(ran.err.contains(&hex), "{}", ran.err);
}

#[test]
fn collecting_keeps_every_blob_when_the_merge_log_cannot_be_read() {
    let scratch = Scratch::new("blob-gc-log");
    let patch = scratch.write("song.oj", SAMPLER);
    let bytes = b"only the log names these";
    let hex = oj::hash::hex(&oj::hash::of(bytes));
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(format!("{patch}.blobs/{hex}"), bytes).unwrap();
    std::fs::write(format!("{patch}.log"), "this is not a merge log\n").unwrap();
    let ran = oj_blobs(&["blob", "gc", &patch]);
    assert!(!ran.ok, "{}", ran.out);
    assert!(ran.err.contains(".log"), "{}", ran.err);
    assert!(Path::new(&format!("{patch}.blobs/{hex}")).exists());
}

#[test]
fn merging_mends_damaged_bytes_from_the_other_copy() {
    let scratch = Scratch::new("blob-mend");
    let bytes = wav_file(1, 48_000, false, &[0.5; 100]);
    let hex = oj::hash::hex(&oj::hash::of(&bytes));
    let text = format!("{SAMPLER}set s.sample blob:{hex}\n");
    let here = scratch.write("here/song.oj", &text);
    let there = scratch.write("there/song.oj", &text);
    std::fs::create_dir_all(format!("{here}.blobs")).unwrap();
    std::fs::write(format!("{here}.blobs/{hex}"), b"damaged").unwrap();
    std::fs::create_dir_all(format!("{there}.blobs")).unwrap();
    std::fs::write(format!("{there}.blobs/{hex}"), &bytes).unwrap();
    let ran = oj_blobs(&["merge", &here, &there]);
    assert!(ran.ok, "{}", ran.err);
    assert_eq!(std::fs::read(format!("{here}.blobs/{hex}")).unwrap(), bytes);
}

#[test]
fn collecting_and_adding_blobs_wait_for_the_patch_s_turn() {
    let scratch = Scratch::new("blob-turn");
    let patch = scratch.write("song.oj", SAMPLER);
    let unused = b"nothing names these";
    let hex = oj::hash::hex(&oj::hash::of(unused));
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(format!("{patch}.blobs/{hex}"), unused).unwrap();
    let sample = wav_file(1, 48_000, false, &[0.5; 100]);
    let added = oj::hash::hex(&oj::hash::of(&sample));
    let file = scratch.0.join("kick.wav");
    std::fs::write(&file, &sample).unwrap();
    let start = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(args)
            .env("OJ_STORE", "")
            .env("OJ_BLOBS", "")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap()
    };
    // Someone edits the patch: whatever names a blob now is not seen by a
    // collection that has read the patch already, so it waits.
    let turn = oj::turn(Path::new(&patch)).unwrap();
    let mut gc = start(&["blob", "gc", &patch]);
    let file = file.display().to_string();
    let mut add = start(&["blob", "add", &patch, &file, "s.sample"]);
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(gc.try_wait().unwrap().is_none(), "gc did not wait");
    assert!(Path::new(&format!("{patch}.blobs/{hex}")).exists());
    // The bytes of an added blob are kept only in the turn that names
    // them, so a collection never finds them named by nothing.
    assert!(!Path::new(&format!("{patch}.blobs/{added}")).exists());
    drop(turn);
    assert!(gc.wait().unwrap().success());
    assert!(add.wait().unwrap().success());
    assert!(!Path::new(&format!("{patch}.blobs/{hex}")).exists());
    assert!(Path::new(&format!("{patch}.blobs/{added}")).exists());
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(text.contains(&added), "{text}");
}

#[test]
fn blobs_kept_for_one_node_leave_room_for_what_the_next_one_makes() {
    let scratch = Scratch::new("shelf-room");
    // Each node reads 6 MiB and makes 6 MiB: two nodes' inputs and one
    // output do not fit in 16 MiB, one node's input and output do.
    scratch.kind(
        "test.copy",
        "kind test.copy\nlimit memory 16\nin data value bytes\nout data value bytes\nout size value\n",
        "pub struct State;\n\
         pub fn process(_: &mut State, p: &Ports) {\n\
             let n = p.bytes(IN_DATA).len();\n\
             if n == 0 { return; }\n\
             let last = p.bytes(IN_DATA)[n - 1];\n\
             p.new_bytes(OUT_DATA, n)[n - 1] = last;\n\
             p.set(OUT_SIZE, n as f32);\n\
         }\n",
    );
    let patch = scratch.write(
        "p.oj",
        "node a test.copy\nnode b test.copy\nnode look ctl.probe rate=10\n\
         wire a.size -> look.a\nwire b.size -> look.b\n",
    );
    let size = 6 << 20;
    for (node, fill) in [("a", 1u8), ("b", 2u8)] {
        let file = scratch.0.join(format!("{node}.bin"));
        std::fs::write(&file, vec![fill; size]).unwrap();
        let file = file.display().to_string();
        let ran = oj_blobs(&["blob", "add", &patch, &file, &format!("{node}.data")]);
        assert!(ran.ok, "{} {}", ran.out, ran.err);
    }
    let csv = scratch.0.join("out.csv");
    let ran = oj_blobs(&[
        "render",
        &patch,
        "--seconds",
        "0.5",
        "--values",
        &csv.display().to_string(),
    ]);
    assert!(ran.ok && !ran.err.contains("silenced"), "{}", ran.err);
    let rows = std::fs::read_to_string(&csv).unwrap();
    let last = rows.lines().last().unwrap();
    assert!(
        last.contains(&format!(",{size},{size},")),
        "both nodes made their bytes: {last}"
    );
}

#[test]
fn a_kind_in_a_folder_cannot_say_it_is_run_by_the_host() {
    let scratch = Scratch::new("host-line");
    // A built kind that gives bytes on the audio clock would make memory
    // there: only the host's own kinds may, and they make it elsewhere.
    scratch.kind(
        "my.rec",
        "kind my.rec\nhost\nin audio stream\nout take value bytes\n",
        "pub struct State;\npub fn process(_: &mut State, _: &Ports) {}\n",
    );
    let patch = scratch.write("p.oj", "node r my.rec\n");
    let ran = oj(&["check", &patch]);
    assert!(
        !ran.ok && ran.err.contains("only the kinds oj runs itself say 'host'"),
        "{}",
        ran.err
    );
}

/// Copy shipped kinds into `home/kinds`, as an installed app carries them.
fn ship(home: &Path, ids: &[&str]) {
    for id in ids {
        let to = home.join("kinds").join(id);
        std::fs::create_dir_all(&to).unwrap();
        for entry in std::fs::read_dir(core_dir().join("kinds").join(id)).unwrap() {
            let entry = entry.unwrap();
            std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

#[test]
fn shipped_kinds_run_from_their_prebuilt_modules_with_no_compiler() {
    let scratch = Scratch::new("prebuilt");
    let home = scratch.0.join("home");
    ship(&home, &["audio.sine", "audio.gain"]);
    let patch = scratch.write("tone.oj", TONE);
    let wav = scratch.0.join("tone.wav");
    let wav_arg = wav.display().to_string();
    let home_arg = home.display().to_string();
    let built = scratch.0.join("built").display().to_string();
    let bundle = home.join("prebuilt");
    let bundle_arg = bundle.display().to_string();
    let cache = home.join("kinds/.cache");
    let with_compiler = [("OJ_HOME", home_arg.as_str()), ("OJ_BUILT", &built)];
    let no_compiler = [
        ("OJ_HOME", home_arg.as_str()),
        ("OJ_BUILT", &built),
        ("PATH", "/nowhere"),
    ];
    let render = |env: &[(&str, &str)]| {
        oj_with(
            env,
            &["render", &patch, "--seconds", "0.1", "--out", &wav_arg],
        )
    };
    let peak = || wav_samples(&wav).iter().fold(0.0f32, |a, b| a.max(b.abs()));

    // Without modules built ahead of time, a computer with no compiler
    // refuses the kind and says why, at once.
    let ran = render(&no_compiler);
    assert!(
        !ran.ok && ran.err.contains("no Rust compiler") && ran.err.contains("built ahead of time"),
        "{}",
        ran.err
    );

    // Built ahead (into prebuilt/ beside the shipped kinds, where oj looks
    // by default), they run with no compiler and nothing is built.
    let ran = oj_with(&with_compiler, &["prebuilt", "build", &bundle_arg]);
    assert!(
        ran.ok && ran.out.contains("built 2 kinds"),
        "{}{}",
        ran.out,
        ran.err
    );
    assert!(oj_with(&with_compiler, &["prebuilt", "check", &bundle_arg]).ok);
    // Built again with the folder named as `prebuilt/`: the new modules are
    // made beside it, so replacing the folder does not take them with it.
    let slashed = format!("{bundle_arg}/");
    let ran = oj_with(&with_compiler, &["prebuilt", "build", &slashed]);
    assert!(
        ran.ok && ran.out.contains("built 2 kinds"),
        "{}{}",
        ran.out,
        ran.err
    );
    assert!(oj_with(&with_compiler, &["prebuilt", "check", &bundle_arg]).ok);
    // A folder that merely holds a file named `index` is someone else's and
    // is never replaced.
    let theirs = scratch.0.join("theirs");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("index"), "DIRC not ours\n").unwrap();
    std::fs::write(theirs.join("kept"), "kept").unwrap();
    let ran = oj_with(
        &with_compiler,
        &["prebuilt", "build", &theirs.display().to_string()],
    );
    assert!(
        !ran.ok && ran.err.contains("not a folder of prebuilt kinds"),
        "{}{}",
        ran.out,
        ran.err
    );
    assert!(theirs.join("kept").is_file());
    let _ = std::fs::remove_dir_all(&cache);
    let ran = render(&no_compiler);
    assert!(ran.ok, "{}", ran.err);
    let whole = peak();
    assert!(whole > 0.4, "{whole}");
    // With a compiler as well, the prebuilt module is preferred: still
    // nothing is built.
    assert!(render(&with_compiler).ok);
    assert!(
        !cache.exists(),
        "a kind was built though its module was prebuilt"
    );

    // A kind of the same name beside the patch is not a shipped one and
    // never runs from a shipped module, even with the same source.
    ship(&scratch.0, &["audio.gain"]);
    let ran = render(&no_compiler);
    assert!(
        !ran.ok && ran.err.contains("audio.gain") && ran.err.contains("not one of the shipped"),
        "{}",
        ran.err
    );
    std::fs::remove_dir_all(scratch.0.join("kinds")).unwrap();

    // A pinned kind runs only from a module this computer built (the
    // conservative choice), so a pinned patch needs a compiler or a freeze.
    assert!(oj_with(&with_compiler, &["pin", &patch]).ok);
    let ran = render(&no_compiler);
    assert!(!ran.ok && ran.err.contains("pinned"), "{}", ran.err);
    std::fs::remove_file(scratch.0.join("tone.oj.pins")).unwrap();
    let _ = std::fs::remove_dir_all(&cache);

    // A module swapped after it was built is not the one the index names:
    // it does not run, and the check says so.
    let module = bundle.join("audio.gain.wasm");
    let good = std::fs::read(&module).unwrap();
    let mut bad = good.clone();
    *bad.last_mut().unwrap() ^= 1;
    std::fs::write(&module, &bad).unwrap();
    let ran = render(&no_compiler);
    assert!(
        !ran.ok && ran.err.contains("is not the module its index lists"),
        "{}",
        ran.err
    );
    let ran = oj_with(&with_compiler, &["prebuilt", "check", &bundle_arg]);
    assert!(!ran.ok && ran.err.contains("audio.gain"), "{}", ran.err);
    std::fs::write(&module, &good).unwrap();

    // A developer edits a shipped kind. The check names it as stale, and
    // with a compiler the edit is built and heard, not the old module.
    let source = home.join("kinds/audio.gain/kind.rs");
    let text = std::fs::read_to_string(&source).unwrap();
    std::fs::write(
        &source,
        text.replace("p.value(IN_GAIN)", "p.value(IN_GAIN) * 0.5"),
    )
    .unwrap();
    let ran = oj_with(&with_compiler, &["prebuilt", "check", &bundle_arg]);
    assert!(
        !ran.ok && ran.err.contains("audio.gain: stale") && !ran.err.contains("audio.sine"),
        "{}",
        ran.err
    );
    let ran = render(&with_compiler);
    assert!(ran.ok, "{}", ran.err);
    assert!((peak() - whole / 2.0).abs() < 0.01, "{} {whole}", peak());
    assert!(cache.is_dir(), "the edited kind was not built");

    // With neither a matching module nor a compiler, the edited kind is
    // refused with the reason; the unedited one still comes from the bundle.
    let _ = std::fs::remove_dir_all(&cache);
    let ran = render(&no_compiler);
    assert!(
        !ran.ok
            && ran.err.contains("kind 'audio.gain' cannot run here")
            && ran.err.contains("it was edited")
            && ran.err.contains("no Rust compiler")
            && !ran.err.contains("audio.sine"),
        "{}",
        ran.err
    );

    // Building again takes the edit in, and replaces only a folder that is
    // one of prebuilt modules.
    assert!(oj_with(&with_compiler, &["prebuilt", "build", &bundle_arg]).ok);
    assert!(oj_with(&with_compiler, &["prebuilt", "check", &bundle_arg]).ok);
    let _ = std::fs::remove_dir_all(&cache);
    assert!(render(&no_compiler).ok);
    assert!((peak() - whole / 2.0).abs() < 0.01);
    let other = scratch.write("mine/notes.txt", "keep");
    let mine = scratch.0.join("mine").display().to_string();
    let ran = oj_with(&with_compiler, &["prebuilt", "build", &mine]);
    assert!(!ran.ok && ran.err.contains("move it away"), "{}", ran.err);
    assert_eq!(std::fs::read_to_string(other).unwrap(), "keep");

    // A bundle for another interface is not used, and OJ_PREBUILT names
    // another folder.
    let index = bundle.join("index");
    let listed = std::fs::read_to_string(&index).unwrap();
    std::fs::write(&index, listed.replace("interface ", "interface 9")).unwrap();
    let ran = render(&no_compiler);
    assert!(
        !ran.ok && ran.err.contains("another version of oj"),
        "{}",
        ran.err
    );
    let moved = scratch.0.join("elsewhere");
    std::fs::write(&index, listed).unwrap();
    std::fs::rename(&bundle, &moved).unwrap();
    assert!(!render(&no_compiler).ok);
    let moved_arg = moved.display().to_string();
    let mut named = no_compiler.to_vec();
    named.push(("OJ_PREBUILT", &moved_arg));
    let ran = render(&named);
    assert!(ran.ok, "{}", ran.err);
}

/// The undo lines of an answer, in the order to ask for them.
fn undo_lines(out: &str) -> Vec<String> {
    out.lines()
        .filter_map(|l| l.strip_prefix("undo "))
        .map(ToString::to_string)
        .collect()
}

#[test]
fn a_group_taken_back_and_made_again_finds_its_kind_whatever_order_its_members_came_back_in() {
    let scratch = Scratch::new("regroup");
    let patch = scratch.write(
        "live.oj",
        "node lfo ctl.lfo rate=2\nnode a ctl.scale high=0.5\nnode b ctl.scale high=2\nwire lfo.value -> a.value\nwire a.value -> b.value\n",
    );
    let _serving = Serving::start(&patch, &[]);
    let ran = oj(&["tell", &patch, "group group.1 g a b"]);
    assert!(ran.ok, "{}", ran.out);
    // The undo puts the members back last first: b before a.
    for line in undo_lines(&ran.out) {
        let back = oj(&["tell", &patch, &line]);
        assert!(back.ok, "{line}: {}", back.out);
    }
    let now = oj(&["tell", &patch, "patch"]).out;
    assert!(
        now.find("node b ").unwrap() < now.find("node a ").unwrap(),
        "{now}"
    );
    let again = oj(&["tell", &patch, "group group.1 g a b"]);
    assert!(again.ok, "{}", again.out);
}

#[test]
fn a_port_of_a_kind_is_changed_whatever_history_its_patch_has() {
    let scratch = Scratch::new("group-history");
    let patch = scratch.write("live.oj", "node g group.1\n");
    // Read with the kinds known, the swap drops `high`, and the unset has nothing to take.
    scratch.write(
        "kinds/group.1/kind.oj",
        "kind group.1\nout value value number <- half.value\n",
    );
    scratch.write("kinds/group.1/README.md", "# group.1\n");
    let inner = "node half ctl.scale high=0.5\nkind half ctl.lfo\nunset half.high\n";
    let file = scratch.write("kinds/group.1/patch.oj", inner);
    let _serving = Serving::start(&patch, &[]);
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 out more value number <- half.value",
    ]);
    assert!(ran.ok, "{}", ran.out);
    assert_eq!(undo_lines(&ran.out), ["inside group.1 remove out more"]);
    let ran = oj(&["tell", &patch, "inside group.1 remove out more"]);
    assert!(ran.ok, "{}", ran.out);
    assert_eq!(std::fs::read_to_string(file).unwrap(), inner);
}

#[test]
fn a_served_patch_groups_nodes_into_a_kind_goes_inside_it_and_takes_it_back() {
    let scratch = Scratch::new("group");
    let patch = scratch.write(
        "live.oj",
        "node lfo ctl.lfo rate=2\nnode half ctl.scale high=0.5\nnode more ctl.scale high=2\nwire lfo.value -> half.value\nwire half.value -> more.value\n",
    );
    scratch.write(
        "live.oj.layout",
        "node lfo place x=0 y=0\nnode half place x=240 y=40\nnode more place x=480 y=0\n",
    );
    let _serving = Serving::start(&patch, &[]);
    let before = oj(&["tell", &patch, "patch"]).out;

    // The node and its wires go inside a kind kept beside the patch; the
    // wires that crossed are its ports, and one node of it stands in place.
    let ran = oj(&["tell", &patch, "group group.1 g half"]);
    assert!(ran.ok, "{}", ran.out);
    assert!(ran.out.contains("kinds changed group.1\n"), "{}", ran.out);
    let grouping = undo_lines(&ran.out);
    let kind = scratch.0.join("kinds/group.1");
    assert_eq!(
        std::fs::read_to_string(kind.join("kind.oj")).unwrap(),
        "kind group.1\nin value value number default=0 min=0 max=1 -> half.value\nout value value number <- half.value\n"
    );
    assert_eq!(
        std::fs::read_to_string(kind.join("patch.oj")).unwrap(),
        "node half ctl.scale high=0.5\n"
    );
    assert_eq!(
        std::fs::read_to_string(kind.join("patch.oj.layout")).unwrap(),
        "node half place x=240 y=40\n"
    );
    assert!(kind.join("README.md").is_file());
    let now = oj(&["tell", &patch, "patch"]).out;
    for line in [
        "is node g group.1",
        "is wire lfo.value -> g.value",
        "is wire g.value -> more.value",
    ] {
        assert!(now.contains(line), "{line}: {now}");
    }
    assert!(!now.contains("half"), "{now}");
    let layout = oj(&["tell", &patch, "layout"]).out;
    assert!(layout.contains("at node g place x=240 y=40"), "{layout}");
    until("the group runs", || watched(&patch, "more.value") > 0.0);

    // Inside: its patch, its places, and ops on them, answered like ops.
    let ran = oj(&["tell", &patch, "inside group.1"]);
    assert_eq!(ran.out, "is node half ctl.scale high=0.5\nok\n");
    let ran = oj(&["tell", &patch, "inside group.1 layout"]);
    assert_eq!(ran.out, "at node half place x=240 y=40\nok\n");
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.25"]);
    assert!(ran.ok, "{}", ran.out);
    assert!(
        ran.out.contains("inside group.1 set half.high 0.25\n"),
        "{}",
        ran.out
    );
    let inside_undo = undo_lines(&ran.out);
    assert_eq!(inside_undo, ["inside group.1 set half.high 0.5"]);
    assert!(std::fs::read_to_string(kind.join("patch.oj"))
        .unwrap()
        .ends_with("set half.high 0.25\n"));
    let ran = oj(&["tell", &patch, "inside group.1 layout set half.x 300"]);
    assert!(ran.ok, "{}", ran.out);
    let layout_undo = undo_lines(&ran.out);
    assert_eq!(layout_undo, ["inside group.1 layout set half.x 240"]);
    // An edit that breaks the patch that runs is refused and changes nothing.
    let ran = oj(&["tell", &patch, "inside group.1 remove out value"]);
    assert!(!ran.ok, "{}", ran.out);
    assert!(std::fs::read_to_string(kind.join("kind.oj"))
        .unwrap()
        .contains("out value"));
    // A port is changed by its line, and taken back by the line it had.
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 in value value number default=0.5 min=0 max=1 -> half.value",
    ]);
    assert!(ran.ok, "{}", ran.out);
    assert_eq!(
        undo_lines(&ran.out),
        ["inside group.1 in value value number default=0 min=0 max=1 -> half.value"]
    );
    for line in undo_lines(&ran.out) {
        assert!(oj(&["tell", &patch, &line]).ok, "{line}");
    }
    // A kind that is not the project's own is shown but not changed.
    assert!(oj(&["tell", &patch, "inside audio.sweep"]).ok);
    let ran = oj(&["tell", &patch, "inside audio.sweep set lfo.rate 1"]);
    assert!(
        !ran.ok && ran.out.contains("not a kind of this project"),
        "{}",
        ran.out
    );

    // Undone in order, the patch is as it was; the kind stays.
    for line in layout_undo.iter().chain(&inside_undo).chain(&grouping) {
        let ran = oj(&["tell", &patch, line]);
        assert!(ran.ok, "{line}: {}", ran.out);
    }
    let sorted = |text: &str| {
        let mut lines: Vec<&str> = text.lines().collect();
        lines.sort_unstable();
        lines.join("\n")
    };
    assert_eq!(sorted(&oj(&["tell", &patch, "patch"]).out), sorted(&before));
    let layout = oj(&["tell", &patch, "layout"]).out;
    assert!(
        layout.contains("at node half place x=240 y=40") && !layout.contains("node g "),
        "{layout}"
    );
    assert!(kind.join("kind.oj").is_file());

    // Made again with the places inside not as the kind keeps them, the
    // kind is not taken: it is not this group, and is not written over.
    let ran = oj(&["tell", &patch, "inside group.1 layout set half.x 999"]);
    assert!(ran.ok, "{}", ran.out);
    let moved_back = undo_lines(&ran.out);
    let ran = oj(&["tell", &patch, "group group.1 g half"]);
    assert!(
        !ran.ok && ran.out.contains("there is a kind 'group.1' already"),
        "{}",
        ran.out
    );
    for line in &moved_back {
        assert!(oj(&["tell", &patch, line]).ok, "{line}");
    }

    // Made again (a redo), it takes the kind as it is.
    let ran = oj(&["tell", &patch, "group group.1 g half"]);
    assert!(ran.ok, "{}", ran.out);
    // Another group of that kind but other nodes is refused.
    let ran = oj(&["tell", &patch, "group group.1 h lfo"]);
    assert!(
        !ran.ok && ran.out.contains("there is a kind 'group.1' already"),
        "{}",
        ran.out
    );

    // An empty group takes nothing in and gives nothing out, and holds
    // what is put inside it.
    let ran = oj(&["tell", &patch, "group group.2 box"]);
    assert!(ran.ok, "{}", ran.out);
    assert_eq!(
        std::fs::read_to_string(scratch.0.join("kinds/group.2/kind.oj")).unwrap(),
        "kind group.2\n"
    );
    let ran = oj(&["tell", &patch, "inside group.2 node beat ctl.lfo"]);
    assert!(ran.ok, "{}", ran.out);
    assert_eq!(undo_lines(&ran.out), ["inside group.2 del beat"]);

    // Ungrouped, the nodes come out where the group stood.
    let ran = oj(&["tell", &patch, "ungroup g"]);
    assert!(ran.ok, "{}", ran.out);
    let now = oj(&["tell", &patch, "patch"]).out;
    for line in [
        "is wire lfo.value -> half.value",
        "is wire half.value -> more.value",
    ] {
        assert!(now.contains(line), "{line}: {now}");
    }
    assert!(!now.contains("group.1"), "{now}");
    let layout = oj(&["tell", &patch, "layout"]).out;
    assert!(layout.contains("at node half place x=240 y=40"), "{layout}");
}

#[cfg(unix)]
#[test]
fn a_kinds_folder_that_is_a_link_is_not_the_projects_own() {
    let scratch = Scratch::new("linked-kinds");
    let shared = Scratch::new("shared-kinds");
    let manifest = "kind group.1\nin value value number default=0 min=0 max=1 -> half.value\nout value value number <- half.value\n";
    shared.write("group.1/kind.oj", manifest);
    shared.write("group.1/patch.oj", "node half ctl.scale high=0.5\n");
    shared.write("group.1/README.md", "A shared group.\n");
    std::os::unix::fs::symlink(&shared.0, scratch.0.join("kinds")).unwrap();
    let patch = scratch.write(
        "live.oj",
        "node lfo ctl.lfo\nnode g group.1\nnode more ctl.scale\nwire lfo.value -> g.value\nwire g.value -> more.value\n",
    );
    let _serving = Serving::start(&patch, &[]);
    // Read through the link, it runs and is shown; it is not changed.
    assert!(oj(&["tell", &patch, "inside group.1"]).ok);
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.25"]);
    assert!(
        !ran.ok && ran.out.contains("is not a folder of this project"),
        "{}",
        ran.out
    );
    let ran = oj(&["tell", &patch, "inside group.1 layout set half.x 5"]);
    assert!(!ran.ok, "{}", ran.out);
    assert!(!shared.0.join("group.1/patch.oj.layout").exists());
    assert_eq!(
        std::fs::read_to_string(shared.0.join("group.1/patch.oj")).unwrap(),
        "node half ctl.scale high=0.5\n"
    );
    // No group is made into it either.
    let ran = oj(&["tell", &patch, "group group.2 h lfo"]);
    assert!(
        !ran.ok && ran.out.contains("is not a folder of this project"),
        "{}",
        ran.out
    );
    assert!(!shared.0.join("group.2").exists());

    // A kinds folder of its own with one kind's folder a link: that kind
    // is not the project's either.
    let other = Scratch::new("linked-kind");
    other.write("kinds/.keep", "");
    std::os::unix::fs::symlink(shared.0.join("group.1"), other.0.join("kinds/group.1")).unwrap();
    let patch = other.write(
        "live.oj",
        "node lfo ctl.lfo\nnode g group.1\nwire lfo.value -> g.value\n",
    );
    let _serving = Serving::start(&patch, &[]);
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.25"]);
    assert!(
        !ran.ok && ran.out.contains("not a kind of this project"),
        "{}",
        ran.out
    );
}

#[test]
fn an_inside_edit_never_pins_a_kind_changed_from_outside() {
    let scratch = Scratch::new("pinned-group");
    let patch = scratch.write(
        "live.oj",
        "node lfo ctl.lfo rate=2\nnode half ctl.scale high=0.5\nnode more ctl.scale high=2\nwire lfo.value -> half.value\nwire half.value -> more.value\n",
    );
    let _serving = Serving::start(&patch, &[]);
    assert!(oj(&["tell", &patch, "group group.1 g half"]).ok);
    assert!(oj(&["pin", &patch]).ok);
    let pins = format!("{patch}.pins");
    let pinned = std::fs::read_to_string(&pins).unwrap();
    // An edit made here, from the version pinned, is pinned with it.
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.25"]);
    assert!(ran.ok, "{}", ran.out);
    let repinned = std::fs::read_to_string(&pins).unwrap();
    assert_ne!(repinned, pinned);
    assert!(oj(&["check", &patch]).ok);

    // Changed from outside: the pin refuses it, and an edit here neither
    // writes over the change nor pins it.
    let inner = scratch.0.join("kinds/group.1/patch.oj");
    std::fs::write(&inner, "node half ctl.scale high=0.9\n").unwrap();
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.3"]);
    assert!(
        !ran.ok && ran.out.contains("not the version this patch was pinned to"),
        "{}",
        ran.out
    );
    assert_eq!(std::fs::read_to_string(&pins).unwrap(), repinned);
    assert_eq!(
        std::fs::read_to_string(&inner).unwrap(),
        "node half ctl.scale high=0.9\n"
    );
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 in value value number default=0.5 min=0 max=1 -> half.value",
    ]);
    assert!(!ran.ok, "{}", ran.out);
    assert_eq!(std::fs::read_to_string(&pins).unwrap(), repinned);
    // Made again, the changed kind is not taken and pinned either.
    let ran = oj(&["tell", &patch, "ungroup g"]);
    assert!(ran.ok, "{}", ran.out);
    let ran = oj(&["tell", &patch, "group group.1 g half"]);
    assert!(!ran.ok, "{}", ran.out);
    assert_eq!(std::fs::read_to_string(&pins).unwrap(), repinned);
}

#[test]
fn a_locked_computer_changes_no_kind_and_writes_nothing() {
    let scratch = Scratch::new("locked-group");
    scratch.write(
        "kinds/group.1/kind.oj",
        "kind group.1\nout value value number <- half.value\n",
    );
    scratch.write("kinds/group.1/patch.oj", "node half ctl.scale high=0.5\n");
    scratch.write("kinds/group.1/README.md", "A group.\n");
    let patch = scratch.write(
        "live.oj",
        "node lfo ctl.lfo\nnode g group.1\nwire g.value -> lfo.rate\n",
    );
    // Looked at and pinned elsewhere: the pins come with the patch.
    assert!(oj_with(&[("OJ_TRUST", "open")], &["pin", &patch]).ok);
    let _serving = Serving::start_with(&[("OJ_TRUST", "locked")], &patch, &[]);
    assert!(oj(&["tell", &patch, "inside group.1"]).ok);
    assert!(oj(&["tell", &patch, "inside group.1 layout"]).ok);
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 layout node half place x=5 y=5",
    ]);
    assert!(!ran.ok && ran.out.contains("locked"), "{}", ran.out);
    assert!(!scratch.0.join("kinds/group.1/patch.oj.layout").exists());
    let ran = oj(&["tell", &patch, "inside group.1 set half.high 0.25"]);
    assert!(!ran.ok && ran.out.contains("locked"), "{}", ran.out);
    let ran = oj(&["tell", &patch, "group group.2 h lfo"]);
    assert!(!ran.ok && ran.out.contains("locked"), "{}", ran.out);
    assert!(!scratch.0.join("kinds/group.2").exists());
}

#[test]
fn inside_a_kind_swap_that_drops_a_value_is_written_as_it_was_made() {
    let scratch = Scratch::new("swap-inside");
    let patch = scratch.write(
        "live.oj",
        "node osc audio.saw freq=110\nnode o audio.out\nwire osc.audio -> o.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    assert!(oj(&["tell", &patch, "group group.1 g osc"]).ok);
    let ran = oj(&["tell", &patch, "inside group.1 kind osc audio.gain"]);
    assert!(ran.ok, "{}", ran.out);
    let inside = oj(&["tell", &patch, "inside group.1"]).out;
    assert!(
        inside.contains("is node osc audio.gain") && !inside.contains("freq"),
        "{inside}"
    );
    let text = std::fs::read_to_string(scratch.0.join("kinds/group.1/patch.oj")).unwrap();
    let read = oj_core::Patch::parse(&text).unwrap();
    assert!(read.node("osc").unwrap().sets.is_empty(), "{text}");
    let swap_undo = undo_lines(&ran.out);
    // The file replays the same way for the next edit and for the undo.
    let ran = oj(&["tell", &patch, "inside group.1 set osc.gain 0.5"]);
    assert!(ran.ok, "{}", ran.out);
    for line in undo_lines(&ran.out).iter().chain(&swap_undo) {
        let ran = oj(&["tell", &patch, line]);
        assert!(ran.ok, "{line}: {}", ran.out);
    }
    let inside = oj(&["tell", &patch, "inside group.1"]).out;
    assert!(inside.contains("is node osc audio.saw"), "{inside}");
    let text = std::fs::read_to_string(scratch.0.join("kinds/group.1/patch.oj")).unwrap();
    assert!(oj_core::Patch::parse(&text).is_ok(), "{text}");
}

#[test]
fn a_port_of_an_unused_group_that_leads_nowhere_is_refused() {
    let scratch = Scratch::new("unused-group");
    let patch = scratch.write("live.oj", "node lfo ctl.lfo\n");
    let _serving = Serving::start(&patch, &[]);
    assert!(oj(&["tell", &patch, "group group.1 e"]).ok);
    assert!(oj(&["tell", &patch, "del e"]).ok);
    assert!(oj(&["tell", &patch, "inside group.1 node osc audio.saw"]).ok);
    let manifest = std::fs::read_to_string(scratch.0.join("kinds/group.1/kind.oj")).unwrap();
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 in x value number default=0 -> missing.freq",
    ]);
    assert!(!ran.ok, "{}", ran.out);
    assert_eq!(
        std::fs::read_to_string(scratch.0.join("kinds/group.1/kind.oj")).unwrap(),
        manifest
    );
    let ran = oj(&[
        "tell",
        &patch,
        "inside group.1 in x value number default=220 -> osc.freq",
    ]);
    assert!(ran.ok, "{}", ran.out);
}

#[test]
fn an_ungroup_whose_places_cannot_be_written_changes_nothing() {
    let scratch = Scratch::new("ungroup-places");
    let patch = scratch.write("live.oj", "node a ctl.lfo\nnode b ctl.lfo\n");
    scratch.write(
        "live.oj.layout",
        "node a place x=0 y=0\nnode b place x=900000 y=0\n",
    );
    let _serving = Serving::start(&patch, &[]);
    assert!(oj(&["tell", &patch, "group group.1 g a b"]).ok);
    assert!(oj(&["tell", &patch, "layout set g.x 200000"]).ok);
    let before = oj(&["tell", &patch, "patch"]).out;
    let ran = oj(&["tell", &patch, "ungroup g"]);
    assert!(!ran.ok && ran.out.contains("places"), "{}", ran.out);
    assert_eq!(oj(&["tell", &patch, "patch"]).out, before);
    assert!(oj(&["tell", &patch, "layout"])
        .out
        .contains("at node g place"));
}

/// Safe Mode (`oj serve --safe`): a job run by a worker program fails
/// without starting it, even when the worker is allowed; without the flag
/// the same patch runs it.
#[test]
fn a_patch_served_in_safe_mode_starts_no_worker() {
    let scratch = Scratch::new("safe-worker");
    let grants = scratch.0.join("grants").display().to_string();
    scratch.write(
        "kinds/test.seven/kind.oj",
        "kind test.seven\nclock job\nworker sh ./.run\nin n value\nout a value\n",
    );
    scratch.write("kinds/test.seven/README.md", "Says seven.\n");
    scratch.write(
        "kinds/test.seven/.run",
        "while read line; do case \"$line\" in end) printf 'out a number 1\\n7\\ndone\\n';; esac; done\n",
    );
    let patch = scratch.write("seven.oj", "node w test.seven n=1\n");
    let granted = [("OJ_GRANTS", grants.as_str())];
    assert!(oj_with(&granted, &["grant", "test.seven", &patch]).ok);
    let serve = |safe: bool| {
        let mut args = vec!["serve", patch.as_str()];
        if safe {
            args.push("--safe");
        }
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(&args)
            .env("OJ_STORE", "")
            .env("OJ_GRANTS", &grants)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let sock = format!("{patch}.sock");
        let started = std::time::Instant::now();
        while !Path::new(&sock).exists() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        child
    };
    let read = || oj_with(&granted, &["tell", &patch, "watch", "w.a"]).out;

    let mut safe = serve(true);
    // A new input, pressed (every worker's job waits for a press): what the
    // engine says of the job is heard.
    assert!(oj_with(&granted, &["tell", &patch, "set", "w.n", "2"]).ok);
    let heard = oj_with(&granted, &["tell", &patch, "make", "w", "--listen", "2"]).out;
    assert!(heard.contains("held back in Safe Mode"), "{heard}");
    assert!(read().contains("value w.a 0"), "{}", read());
    oj_with(&granted, &["tell", &patch, "stop"]);
    let _ = safe.wait();

    let mut open = serve(false);
    let began = std::time::Instant::now();
    let press = || oj_with(&granted, &["tell", &patch, "make", "w"]);
    while !press().out.starts_with("making w") {
        assert!(began.elapsed().as_secs() < 20, "never pressed");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    while !read().contains("value w.a 7") {
        assert!(
            began.elapsed().as_secs() < 20,
            "the worker never ran: {}",
            read()
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    oj_with(&granted, &["tell", &patch, "stop"]);
    let _ = open.wait();
}

/// A worker's result kept from a normal run is not handed back in Safe
/// Mode: the job fails there as one whose program is held back.
#[cfg(unix)]
#[test]
fn a_kept_worker_result_is_not_reused_in_safe_mode() {
    let scratch = Scratch::new("safe-worker-kept");
    let grants = scratch.0.join("grants").display().to_string();
    let store = scratch.0.join("store").display().to_string();
    scratch.write(
        "kinds/test.seven/kind.oj",
        "kind test.seven\nclock job\nworker sh ./.run\nin n value\nout a value\n",
    );
    scratch.write("kinds/test.seven/README.md", "Says seven.\n");
    scratch.write(
        "kinds/test.seven/.run",
        "while read line; do case \"$line\" in end) printf 'out a number 1\\n7\\ndone\\n';; esac; done\n",
    );
    let patch = scratch.write("seven.oj", "node w test.seven n=1\n");
    let granted = [("OJ_GRANTS", grants.as_str())];
    assert!(oj_with(&granted, &["grant", "test.seven", &patch]).ok);
    let serve = |safe: bool| {
        let mut args = vec!["serve", patch.as_str()];
        if safe {
            args.push("--safe");
        }
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(&args)
            .env("OJ_STORE", &store)
            .env("OJ_GRANTS", &grants)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let sock = format!("{patch}.sock");
        let started = std::time::Instant::now();
        while !Path::new(&sock).exists() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        child
    };
    let read = || oj_with(&granted, &["tell", &patch, "watch", "w.a"]).out;

    // A normal run keeps the job's result in the store.
    let mut open = serve(false);
    let began = std::time::Instant::now();
    let press = || oj_with(&granted, &["tell", &patch, "make", "w"]);
    while !press().out.starts_with("making w") {
        assert!(began.elapsed().as_secs() < 20, "never pressed");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    while !read().contains("value w.a 7") {
        assert!(
            began.elapsed().as_secs() < 20,
            "the worker never ran: {}",
            read()
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    oj_with(&granted, &["tell", &patch, "stop"]);
    let _ = open.wait();

    // The same job in Safe Mode, same inputs and rate: not answered from it.
    let mut safe = serve(true);
    let heard = oj_with(&granted, &["tell", &patch, "make", "w", "--listen", "1.5"]).out;
    assert!(heard.contains("held back in Safe Mode"), "{heard}");
    assert!(read().contains("value w.a 0"), "{}", read());
    oj_with(&granted, &["tell", &patch, "stop"]);
    let _ = safe.wait();
}

#[test]
fn a_node_that_fails_in_a_served_patch_is_started_again() {
    let scratch = Scratch::new("rises");
    // It counts its runs. At `fall` 1 it fails once; at 2 for as long as it
    // has the state it failed with.
    scratch.kind(
        "test.weak",
        "kind test.weak\nin fall value default=0\nout n value\n",
        "pub struct State { n: u32, fell: u32 }\n\
         pub fn process(s: &mut State, p: &Ports) {\n    \
             s.n += 1;\n    \
             let fall = p.value(IN_FALL);\n    \
             if fall == 1.0 && s.fell == 0 { s.fell = 1; panic!(); }\n    \
             if fall == 2.0 && s.n > 200 { panic!(); }\n    \
             p.set(OUT_N, s.n as f32);\n}\n",
    );
    let patch = scratch.write(
        "weak.oj",
        "node weak test.weak\nnode osc audio.sine\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    let runs = |least: f32| {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            let n = watched(&patch, "weak.n");
            if n > least {
                return n;
            }
            assert!(Instant::now() < until, "it runs no more: {n}");
        }
    };
    let before = runs(400.0);
    let ran = oj(&["tell", &patch, "set weak.fall 1", "--listen", "0.3"]);
    assert!(
        ran.out.contains("node 'weak' is started again"),
        "{}",
        ran.out
    );
    // It goes on with what it held.
    runs(before);
    let ran = oj(&["tell", &patch, "set weak.fall 2", "--listen", "0.3"]);
    assert!(
        ran.out.contains("node 'weak' is started again"),
        "{}",
        ran.out
    );
    // What it held made it fail again: it starts from nothing.
    oj(&["tell", &patch, "set weak.fall 0"]);
    let until = Instant::now() + Duration::from_secs(20);
    while watched(&patch, "weak.n") >= before {
        assert!(Instant::now() < until, "it never started from nothing");
    }
    runs(before);
}

#[test]
fn a_node_whose_sound_breaks_for_good_is_started_again() {
    let scratch = Scratch::new("breaks");
    // An echo of its own that keeps what it is given: one bad number stays.
    scratch.kind(
        "test.echo",
        "kind test.echo\nin audio stream\nin bad value default=0\nout audio stream\nout broken value\n",
        "pub struct State { last: f32 }\n\
         pub fn process(s: &mut State, p: &Ports) {\n    \
             if p.value(IN_BAD) == 1.0 { s.last = f32::NAN; }\n    \
             for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        \
                 s.last = x + s.last * 0.5;\n        *out = s.last;\n    }\n    \
             p.set(OUT_BROKEN, s.last.is_nan() as u32 as f32);\n}\n",
    );
    let patch = scratch.write(
        "echo.oj",
        "node osc audio.sine\nnode echo test.echo\nnode out audio.out\n\
         wire osc.audio -> echo.audio\nwire echo.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch, &[]);
    watched(&patch, "echo.broken");
    let ran = oj(&["tell", &patch, "set echo.bad 1", "--listen", "0.3"]);
    let why = "node 'echo' is started again: its sound broke";
    assert!(ran.out.contains(why), "{}", ran.out);
    oj(&["tell", &patch, "set echo.bad 0"]);
    let until = Instant::now() + Duration::from_secs(20);
    while watched(&patch, "echo.broken") != 0.0 {
        assert!(Instant::now() < until, "it stays broken");
    }
}

/// On a disk of its own that is full, in a namespace of its own: where the
/// system gives none, there is nothing to test with.
#[cfg(target_os = "linux")]
#[test]
fn a_full_disk_refuses_no_edit_and_what_was_changed_is_saved_later() {
    let script = r#"
        set -e
        mount -t tmpfs -o size=256k tmpfs "$DIR" || exit 77
        cd "$DIR"
        echo 'node osc audio.sine freq=220' > p.oj
        "$OJ" serve p.oj > /dev/null 2>&1 &
        for _ in $(seq 100); do [ -S p.oj.sock ] && break; sleep 0.1; done
        dd if=/dev/zero of=junk bs=1k 2> /dev/null || true
        "$OJ" tell p.oj 'set osc.freq 330'
        grep -q 330 p.oj && exit 3
        "$OJ" tell p.oj 'set osc.level 0.5'
        rm junk
        for _ in $(seq 100); do grep -q 330 p.oj && break; sleep 0.1; done
        cat p.oj
        "$OJ" tell p.oj stop
    "#;
    let scratch = Scratch::new("full");
    let ran = Command::new("unshare")
        .args(["-rm", "sh", "-c", script])
        .env("DIR", &scratch.0)
        .env("OJ", env!("CARGO_BIN_EXE_oj"))
        .output();
    let Ok(ran) = ran else { return };
    let out = String::from_utf8_lossy(&ran.stdout);
    let err = String::from_utf8_lossy(&ran.stderr);
    if ran.status.code() == Some(77) || err.contains("unshare") {
        eprintln!("not tested here: {err}");
        return;
    }
    assert!(ran.status.success(), "{out}{err}");
    assert_eq!(out.matches("problem The disk is full").count(), 1, "{out}");
    assert!(out.contains("op set osc.level 0.5"), "{out}");
    let saved = "node osc audio.sine freq=220\nset osc.freq 330\nset osc.level 0.5\n";
    assert!(out.contains(saved), "{out}");
}
