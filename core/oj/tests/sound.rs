//! Live sound from `oj serve`, on the null device: a device that takes sound
//! at the rate a card would and plays nothing, so that none of this needs a
//! sound card.

mod quiet;

use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

/// The latency the edit test plays with, in milliseconds. Within it an edit
/// leaves no gap at all. An edit that adds a kind the patch did not use yet
/// compiles its module on the engine thread, which in a test build (wasmtime
/// not optimised) holds the engine for up to about 80 ms; this covers it.
const EDIT_LATENCY_MS: &str = "250";

fn oj(args: &[&str]) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .output()
        .expect("oj runs");
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    (output.status.success(), text)
}

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-sound-{name}-{}", std::process::id()));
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

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An `oj serve` that is ended when the test is.
struct Serving(Child);

impl Serving {
    fn start(patch: &str, more: &[&str]) -> Serving {
        Serving::start_testing(patch, more, "1")
    }

    /// Serve with [`oj::sound::TEST_DEVICES`] set to `testing`: `slow` to
    /// take ten seconds to list the devices.
    fn start_testing(patch: &str, more: &[&str], testing: &str) -> Serving {
        Serving::start_with(patch, more, testing, &[])
    }

    /// Serve as [`Serving::start_testing`] does, with more in the
    /// environment.
    fn start_with(patch: &str, more: &[&str], testing: &str, env: &[(&str, &str)]) -> Serving {
        Serving::start_logged(patch, more, testing, env, std::process::Stdio::inherit())
    }

    /// The same, with what it writes to its log in `log`.
    fn start_logged(
        patch: &str,
        more: &[&str],
        testing: &str,
        env: &[(&str, &str)],
        log: std::process::Stdio,
    ) -> Serving {
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch])
            .args(more)
            .envs(env.iter().copied())
            .env("OJ_STORE", "")
            // Devices that do not start or are lost, for the fallback tests.
            .env(oj::sound::TEST_DEVICES, testing)
            .stdout(std::process::Stdio::null())
            .stderr(log)
            .spawn()
            .expect("oj serve starts");
        let serving = Serving(child);
        // One that was killed leaves its socket behind: only a new one answers there.
        let started = Instant::now();
        while oj::serve::connect(Path::new(patch)).is_err() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        serving
    }

    /// Say `stop` and wait for the engine to end. It must end by itself,
    /// soon, and well.
    fn stop(mut self, patch: &str) {
        // The whole stop is held to the time, the asking too: a `tell` that
        // is never answered fails the test, not hangs it.
        let asked = Instant::now();
        let mut tell = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["tell", patch, "stop"])
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("oj tell runs");
        let told = loop {
            if let Some(status) = tell.try_wait().unwrap() {
                break status;
            }
            if asked.elapsed() > Duration::from_secs(10) {
                let _ = tell.kill();
                let _ = tell.wait();
                panic!("stop was not answered");
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        let output = tell.wait_with_output().unwrap();
        let said = String::from_utf8_lossy(&output.stdout).into_owned()
            + &String::from_utf8_lossy(&output.stderr);
        assert!(told.success(), "{said}");
        loop {
            if let Some(status) = self.0.try_wait().unwrap() {
                assert!(status.success(), "the engine ended with {status}");
                break;
            }
            assert!(
                asked.elapsed() < Duration::from_secs(10),
                "the engine did not end after stop"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!Path::new(&format!("{patch}.sock")).exists());
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// What the engine says of its device, by name.
fn audio(patch: &str) -> std::collections::HashMap<String, String> {
    let (ok, said) = oj(&["tell", patch, "audio"]);
    assert!(ok, "{said}");
    // Every client may be told `audio changed` just before the answer.
    let answer = |l: &&str| l.starts_with("audio ") && l.contains('=');
    let line = said.lines().find(answer).unwrap();
    line.split_whitespace()
        .skip(1)
        .filter_map(|word| word.split_once('='))
        .map(|(k, v)| (k.to_string(), v.trim_matches('"').to_string()))
        .collect()
}

/// Frames the input device of a served patch has taken so far.
fn input_taken(patch: &str) -> u64 {
    let (ok, said) = oj(&["tell", patch, "audio"]);
    assert!(ok, "{said}");
    let line = said.lines().find(|l| l.starts_with("input ")).expect(&said);
    let taken = line
        .split_whitespace()
        .find_map(|w| w.strip_prefix("taken="));
    taken.expect(line).parse().unwrap()
}

fn count(patch: &str, name: &str) -> u64 {
    audio(patch)[name].parse().unwrap()
}

fn wav(path: &str) -> (u16, Vec<f32>) {
    let bytes = std::fs::read(path).unwrap();
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let samples = bytes[44..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    (channels, samples)
}

#[test]
fn a_played_patch_is_heard_as_it_renders_in_time_and_stops_when_told() {
    // It counts underruns: it waits for the other served patches, and they
    // for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("heard");
    let example =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/wide.oj"))
            .unwrap();
    let patch = scratch.write("wide.oj", &example);
    let capture = scratch.path("heard.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            "200",
            "--capture",
            &capture,
        ],
    );

    let said = audio(&patch);
    assert_eq!(said["device"], "null");
    assert_eq!(
        (said["rate"].as_str(), said["channels"].as_str()),
        ("48000", "2")
    );
    // The device keeps time: in a second it plays a second, give or take
    // how a test machine sleeps.
    let (then, at) = (count(&patch, "played"), Instant::now());
    std::thread::sleep(Duration::from_millis(1500));
    let (now, took) = (count(&patch, "played"), at.elapsed());
    let rate = (now - then) as f64 / took.as_secs_f64();
    assert!(
        (43_000.0..53_000.0).contains(&rate),
        "{rate} frames a second"
    );
    assert_eq!(count(&patch, "underruns"), 0, "{:?}", audio(&patch));
    serving.stop(&patch);

    // What the card took is what a render of the same patch gives, sample
    // for sample, from the first frame, held to full scale.
    let (channels, heard) = wav(&capture);
    assert_eq!(channels, 2);
    let frames = heard.len() / 2;
    assert!(frames > 48_000, "{frames} frames");
    let seconds = format!("{}", frames as f64 / 48_000.0 + 0.1);
    let rendered = scratch.path("rendered.wav");
    let (ok, said) = oj(&["render", &patch, "--seconds", &seconds, "--out", &rendered]);
    assert!(ok, "{said}");
    let (rendered_channels, expected) = wav(&rendered);
    // The render covers all that was heard: zip stops at the shorter.
    assert_eq!(rendered_channels, 2);
    assert!(expected.len() >= heard.len(), "{} rendered", expected.len());
    for (i, (got, want)) in heard.iter().zip(&expected).enumerate() {
        let want = oj::sound::clip(*want);
        assert!(
            (got - want).abs() < 1e-6,
            "frame {}, channel {}: heard {got}, rendered {want}",
            i / 2,
            i % 2
        );
    }
    assert!(heard.iter().any(|s| s.abs() > 0.1), "it is not silent");
}

#[test]
fn an_edit_while_playing_leaves_no_gap_in_the_sound() {
    // It counts the silence an edit leaves: it waits for the other served
    // patches, and they for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("edit");
    let patch = scratch.write(
        "tone.oj",
        "node osc audio.sine freq=440 level=0.5\nnode amp audio.gain\nnode out audio.out\n\
         wire osc.audio -> amp.audio\nwire amp.audio -> out.audio\n",
    );
    let capture = scratch.path("edit.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            EDIT_LATENCY_MS,
            "--capture",
            &capture,
        ],
    );
    std::thread::sleep(Duration::from_millis(300));
    for op in [
        "set osc.freq 220",
        "node more audio.gain gain=0.5",
        "wire amp.audio -> more.audio",
        "unwire out.audio",
        "wire more.audio -> out.audio",
        "set more.gain 0.8",
        "node osc2 audio.sine freq=330 level=0.2",
        "node mix audio.mix",
        "unwire out.audio",
        "wire more.audio -> mix.a",
        "wire osc2.audio -> mix.b",
        "wire mix.audio -> out.audio",
        "del more",
        "wire amp.audio -> mix.a",
    ] {
        let (ok, said) = oj(&["tell", &patch, op]);
        assert!(ok, "{op}: {said}");
        std::thread::sleep(Duration::from_millis(30));
    }
    std::thread::sleep(Duration::from_millis(300));
    let said = audio(&patch);
    serving.stop(&patch);
    let longest: u64 = said["longest"].parse().unwrap();
    assert_eq!(
        longest, 0,
        "a gap of {longest} frames while editing: {said:?}"
    );

    // A mono patch is heard on both sides, and the edits are heard.
    let (channels, heard) = wav(&capture);
    assert_eq!(channels, 2);
    assert!(heard.as_chunks::<2>().0.iter().all(|[l, r]| l == r));
    // Nor is any of them a click: the sines go 0.04 from one sample to the
    // next at most, and a wire taken away cut them off by up to 0.5.
    let left: Vec<f32> = heard.iter().step_by(2).copied().collect();
    let steps = left.windows(2).map(|w| (w[1] - w[0]).abs());
    let furthest = steps.fold(0.0, f32::max);
    assert!(furthest < 0.08, "a step of {furthest} while editing");
    // The last tenth of a second is the edited patch: 220 and 330 Hz, and
    // none of the 440 Hz it started with.
    let late: Vec<f32> = heard[heard.len() - 9600..]
        .iter()
        .step_by(2)
        .copied()
        .collect();
    let (low, added, first) = (tone(&late, 220.0), tone(&late, 330.0), tone(&late, 440.0));
    assert!(
        low > 0.05 && added > 0.02 && first < 0.01,
        "the edited patch sounds: 220 Hz at {low}, 330 Hz at {added}, 440 Hz at {first}"
    );
}

/// How loud the tone of `hz` is in `samples` at 48 kHz, which hold a whole
/// number of its periods. It measures; it makes no sound, so the platform's
/// sine is close enough.
#[allow(clippy::disallowed_methods)]
fn tone(samples: &[f32], hz: f64) -> f64 {
    let (mut re, mut im) = (0.0, 0.0);
    for (i, s) in samples.iter().enumerate() {
        let turn = std::f64::consts::TAU * hz * i as f64 / 48_000.0;
        re += *s as f64 * turn.cos();
        im += *s as f64 * turn.sin();
    }
    2.0 * (re * re + im * im).sqrt() / samples.len() as f64
}

#[test]
fn an_engine_that_is_too_slow_plays_silence_and_says_so_once_a_second() {
    // It loads a core on purpose: no test that times the sound runs
    // meanwhile.
    let _alone = quiet::alone();
    let scratch = Scratch::new("slow");
    // A few milliseconds of work in every block of 1.3 ms: the engine makes
    // sound at well under the rate the card takes it.
    scratch.write(
        "kinds/test.slow/kind.oj",
        "kind test.slow\nin audio stream\nout audio stream\n",
    );
    scratch.write(
        "kinds/test.slow/kind.rs",
        "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
         for i in 0..20_000_000u32 {\n        s.n = s.n.wrapping_mul(31).wrapping_add(i) ^ (s.n >> 3);\n    }\n    \
         for (o, i) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        *o = *i + (s.n & 1) as f32 * 1e-9;\n    }\n}\n",
    );
    scratch.write("kinds/test.slow/README.md", "A test kind.\n");
    let patch = scratch.write(
        "slow.oj",
        "node osc audio.sine\nnode slow test.slow\nnode out audio.out\n\
         wire osc.audio -> slow.audio\nwire slow.audio -> out.audio\n",
    );
    // The kind is built before it is served, so that its build is no part
    // of the time.
    let (ok, said) = oj(&["build", &patch]);
    assert!(ok, "{said}");
    let log = scratch.write("slow.log", "");
    let writes = std::fs::File::create(&log).unwrap();
    let args = ["--device", "null", "--latency", "20"];
    let serving = Serving::start_logged(&patch, &args, "1", &[], writes.into());
    let (ok, said) = oj(&["tell", &patch, "check", "--listen", "3.5"]);
    assert!(ok, "{said}");
    let lines: Vec<&str> = said
        .lines()
        .filter(|l| l.starts_with("underrun "))
        .collect();
    assert!(
        (1..=5).contains(&lines.len()),
        "said once a second at most: {said} {:?}",
        audio(&patch)
    );
    let underruns = count(&patch, "underruns");
    assert!(underruns > 10, "{:?}", audio(&patch));
    // Its log says once what was slow: the patch, not a request or the card.
    let log = std::fs::read_to_string(&log).unwrap();
    let gaps: Vec<&str> = log.lines().filter(|l| l.contains(" gap at=")).collect();
    assert_eq!(gaps.len(), 1, "{log}");
    assert!(gaps[0].contains(" by=made "), "{log}");
    assert!(gaps[0].contains("; audio device=\"null\" "), "{log}");
    // The engine still answers while it is late.
    let asked = Instant::now();
    let (ok, said) = oj(&["tell", &patch, "set osc.freq 220"]);
    assert!(ok, "{said}");
    let took = asked.elapsed();
    assert!(took < Duration::from_secs(2), "answered after {took:?}");
    serving.stop(&patch);
}

/// The word after `key=` in a `transport` status line.
fn transport_field(said: &str, key: &str) -> f64 {
    let line = said
        .lines()
        .find(|l| l.starts_with("transport "))
        .expect(said);
    let word = line
        .split_whitespace()
        .find_map(|w| w.strip_prefix(&format!("{key}=")[..]))
        .expect(line);
    word.parse().expect(line)
}

#[test]
fn a_muted_transport_keeps_its_beat_and_takes_requests_and_unmuting_hears_its_clicks() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("muted-transport");
    let patch = scratch.write(
        "p.oj",
        "node clock ctl.transport bpm=120\nnode click audio.click level=0.8\n\
         node out audio.out\nwire click.audio -> out.audio\n",
    );
    let capture = scratch.path("clicks.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            "40",
            "--capture",
            &capture,
            "--muted",
        ],
    );
    assert_eq!(audio(&patch)["muted"], "yes");
    std::thread::sleep(Duration::from_millis(600));
    // Muted, the transport plays on: its playhead moves with the clock.
    let (ok, said) = oj(&["tell", &patch, "transport"]);
    assert!(ok && said.contains("transport clock playing"), "{said}");
    let moved = transport_field(&said, "position");
    assert!(moved > 0.5, "{said}");
    // And takes requests: a pause holds the playhead where it is.
    let (ok, said) = oj(&["tell", &patch, "transport", "pause"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(100));
    let (ok, said) = oj(&["tell", &patch, "transport"]);
    assert!(ok && said.contains("transport clock paused"), "{said}");
    let held = transport_field(&said, "position");
    std::thread::sleep(Duration::from_millis(200));
    let (_, said) = oj(&["tell", &patch, "transport"]);
    assert_eq!(transport_field(&said, "position"), held, "{said}");

    let unmuted_at = count(&patch, "played");
    let (ok, said) = oj(&["tell", &patch, "audio", "unmute"]);
    assert!(ok && said.contains("muted=no"), "{said}");
    let (ok, said) = oj(&["tell", &patch, "transport", "play"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(1_200));
    let (ok, said) = oj(&["tell", &patch, "transport"]);
    assert!(ok && said.contains("transport clock playing"), "{said}");
    assert!(transport_field(&said, "position") > held + 1.0, "{said}");
    serving.stop(&patch);

    // Nothing was heard while muted; after the unmute the clicks are heard,
    // one a beat (a half second at 120 BPM), so at least two in 1.2 s.
    let (_, heard) = wav(&capture);
    let frames: Vec<f32> = heard.chunks(2).map(|f| f[0]).collect();
    let loud: Vec<usize> = (0..frames.len())
        .filter(|&i| frames[i].abs() > 1e-3)
        .collect();
    assert!(!loud.is_empty(), "no click was heard after the unmute");
    assert!(
        loud[0] >= unmuted_at as usize,
        "sound at {}, before the unmute at {unmuted_at}",
        loud[0]
    );
    let onsets = loud.windows(2).filter(|w| w[1] - w[0] > 4_800).count() + 1;
    assert!(onsets >= 2, "{onsets} clicks heard");
}

#[test]
fn a_muted_engine_runs_on_in_silence_until_it_is_unmuted() {
    let scratch = Scratch::new("muted");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let capture = scratch.path("muted.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            "40",
            "--capture",
            &capture,
            "--muted",
        ],
    );
    assert_eq!(audio(&patch)["muted"], "yes");
    std::thread::sleep(Duration::from_millis(500));
    // Time goes on while it is muted.
    let before = count(&patch, "played");
    assert!(before > 9_600, "{before} frames played while muted");
    let (ok, said) = oj(&["tell", &patch, "audio", "unmute"]);
    assert!(ok && said.contains("muted=no"), "{said}");
    std::thread::sleep(Duration::from_millis(500));
    let (ok, said) = oj(&["tell", &patch, "audio", "mute"]);
    assert!(ok && said.contains("muted=yes"), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    serving.stop(&patch);

    let (_, heard) = wav(&capture);
    let frames: Vec<f32> = heard.chunks(2).map(|f| f[0]).collect();
    let loud: Vec<usize> = (0..frames.len())
        .filter(|&i| frames[i].abs() > 1e-4)
        .collect();
    let (first, last) = (loud[0], *loud.last().unwrap());
    // Silent before the unmute and after the mute, sound between.
    assert!(
        first >= before as usize,
        "sound at {first}, before the unmute at {before}"
    );
    assert!(
        last + 4_800 < frames.len(),
        "sound until {last} of {}",
        frames.len()
    );
    let held = &frames[first..last];
    let peak = held.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    assert!(peak > 0.4, "peak {peak}");
    // The change is a ramp of one block, not a step.
    assert!(frames[first].abs() < 0.05, "starts at {}", frames[first]);

    // Without a device there is nothing to mute.
    let quiet = scratch.write("q.oj", "node out audio.out\n");
    let serving = Serving::start(&quiet, &[]);
    let (ok, said) = oj(&["tell", &quiet, "audio", "mute"]);
    assert!(!ok && said.contains("--play"), "{said}");
    serving.stop(&quiet);
}

#[test]
fn a_patch_turned_down_on_its_card_stays_so_after_its_engine_was_killed() {
    let scratch = Scratch::new("level");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let (capture, levels) = (scratch.path("level.wav"), scratch.path("levels"));
    let env = [("OJ_LEVELS", levels.as_str())];
    let null = ["--device", "null", "--latency", "40", "--capture", &capture];
    let serving = Serving::start_with(&patch, &null, "1", &env);
    assert_eq!(audio(&patch)["level"], "1.00");
    std::thread::sleep(Duration::from_millis(300));
    for wrong in ["2", "-0.1", "NaN", "loud"] {
        let (ok, said) = oj(&["tell", &patch, "audio", "level", wrong]);
        assert!(!ok && said.contains("a number from 0 to 1"), "{said}");
    }
    let (ok, said) = oj(&["tell", &patch, "audio", "level", "0.3"]);
    assert!(ok && said.contains("level=0.30"), "{said}");
    std::thread::sleep(Duration::from_millis(3_000));
    // -37 dB, and in use all the same.
    assert_eq!(audio(&patch)["sounding"], "yes");
    serving.stop(&patch);

    let (_, heard) = wav(&capture);
    let left: Vec<f32> = heard.chunks(2).map(|f| f[0]).collect();
    let peak = |of: &[f32]| of.iter().fold(0.0f32, |most, s| most.max(s.abs()));
    assert!((peak(&left[..12_000]) - 0.5).abs() < 0.01);
    let end = peak(&left[left.len() - 24_000..left.len() - 4_800]);
    assert!((end - 0.5 * 0.027).abs() < 0.001, "{end}");
    // It glides: no two samples are further apart than in the loudest sine.
    let step = |w: &[f32]| (w[1] - w[0]).abs();
    let steepest = left[..left.len() - 4_800].windows(2).map(step);
    assert!(steepest.fold(0.0f32, f32::max) < 0.5 * 0.03);

    // Kept by card. A killed engine that starts again is not louder.
    let other = ["--device", "null-44100", "--latency", "40"];
    let serving = Serving::start_with(&patch, &other, "1", &env);
    assert_eq!(audio(&patch)["level"], "1.00");
    let (ok, said) = oj(&["tell", &patch, "audio", "level", "0.42"]);
    assert!(ok, "{said}");
    until("the level is written", || {
        std::fs::read_to_string(&levels).is_ok_and(|kept| kept == "0.42\tnull-44100\n")
    });
    drop(serving);
    // A killed engine leaves its socket.
    let _ = std::fs::remove_file(format!("{patch}.sock"));
    let serving = Serving::start_with(&patch, &other, "1", &env);
    assert_eq!(audio(&patch)["level"], "0.42");
    // Nor is the same card at another latency.
    let (ok, said) = oj(&["tell", &patch, "audio", "latency", "60"]);
    assert!(ok && said.contains("level=0.42"), "{said}");
    serving.stop(&patch);
}

#[test]
fn devices_are_listed_and_a_wrong_request_is_refused_clearly() {
    let (ok, said) = oj(&["devices"]);
    assert!(ok && said.starts_with("null\t"), "{said}");
    let scratch = Scratch::new("refused");
    let patch = scratch.write("p.oj", "node out audio.out\n");
    let capture = scratch.path("c.wav");
    let (ok, said) = oj(&[
        "serve",
        &patch,
        "--capture",
        &capture,
        "--device",
        "default",
    ]);
    assert!(!ok && said.contains("--device null"), "{said}");
    let (ok, said) = oj(&["serve", &patch, "--device", "null", "--latency", "0.5"]);
    assert!(!ok && said.contains("--latency is 1 to 2000"), "{said}");
    #[cfg(not(feature = "cpal"))]
    {
        let (ok, said) = oj(&["serve", &patch, "--play"]);
        assert!(!ok && said.contains("built without sound cards"), "{said}");
    }
    // Without --play nothing is played, and the engine says so.
    let serving = Serving::start(&patch, &[]);
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok && said.contains("audio off"), "{said}");
    // Whether it is in use is said all the same: it may record or roll.
    assert!(
        said.contains("audio off sounding=no recording=0 rolling=0"),
        "{said}"
    );
    serving.stop(&patch);
}

#[test]
fn a_serve_that_fails_to_start_leaves_no_endpoint() {
    let scratch = Scratch::new("endpoint");
    let patch = scratch.write("p.oj", "node out audio.out\n");
    let (ok, said) = oj(&["serve", &patch, "--ws", "0.0.0.0:0"]);
    assert!(!ok && said.contains("this computer only"), "{said}");
    assert!(!Path::new(&format!("{patch}.sock")).exists(), "{said}");
}

#[test]
fn a_capture_that_cannot_be_written_fails_the_run() {
    let scratch = Scratch::new("capture");
    let patch = scratch.write("p.oj", "node out audio.out\n");
    let capture = scratch.path("no/such/folder/c.wav");
    let mut child = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["serve", &patch, "--device", "null", "--capture", &capture])
        .env("OJ_STORE", "")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("oj serve starts");
    let asked = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if asked.elapsed() > Duration::from_secs(10) {
            // It played: whatever it says, it must not end well.
            let _ = oj(&["tell", &patch, "stop"]);
            break child.wait().unwrap();
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut said = String::new();
    std::io::Read::read_to_string(child.stderr.as_mut().unwrap(), &mut said).unwrap();
    assert!(
        !status.success(),
        "a run with no capture ended well: {said}"
    );
    assert!(said.contains("--capture"), "{said}");
    assert!(asked.elapsed() < Duration::from_secs(10), "it played first");
}

#[test]
fn a_print_node_taken_out_while_playing_is_not_looked_for_after() {
    let scratch = Scratch::new("print-gone");
    // Prints every block, and the last node of the program: taken out
    // between two blocks of one pass, its number is past the program's end.
    let patch = scratch.write(
        "say.oj",
        "node osc audio.sine\nnode out audio.out\nwire osc.audio -> out.audio\n\
         node a ctl.print rate=1000 text=\"a\"\n",
    );
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    std::thread::sleep(Duration::from_millis(200));
    for i in 0..40 {
        let (ok, said) = oj(&[
            "tell",
            &patch,
            &format!("node z{i} ctl.print rate=1000 text=\"{i}\""),
        ]);
        assert!(ok, "{said}");
        std::thread::sleep(Duration::from_millis(15));
        let (ok, said) = oj(&["tell", &patch, &format!("del z{i}")]);
        assert!(ok, "the engine ended: {said}");
    }
    serving.stop(&patch);
}

/// A second of sound that never repeats: two channels of noise, at most a
/// half of full scale, so nothing reaches the soft clip.
fn noise(frames: usize, channels: usize) -> Vec<f32> {
    let mut seed = 0x1234_5678u32;
    (0..frames * channels)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5
        })
        .collect()
}

#[test]
fn a_render_hears_a_file_as_the_input_and_picks_its_channels() {
    let scratch = Scratch::new("hear-render");
    let input = noise(24_000, 2);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 2, 48_000).unwrap();
    let render = |patch: &str| -> (u16, Vec<f32>, String) {
        let path = scratch.write("p.oj", patch);
        let out = scratch.path("out.wav");
        let _ = std::fs::remove_file(&out);
        let (ok, said) = oj(&[
            "render",
            &path,
            "--seconds",
            "0.5",
            "--input-file",
            &file,
            "--out",
            &out,
        ]);
        assert!(ok, "{said}");
        let (channels, samples) = wav(&out);
        (channels, samples, said)
    };
    let left: Vec<f32> = input.iter().step_by(2).copied().collect();
    let right: Vec<f32> = input.iter().skip(1).step_by(2).copied().collect();
    let mono = "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n";
    let (channels, heard, _) = render(mono);
    assert_eq!((channels, heard), (1, left.clone()));
    let (_, heard, _) = render(&mono.replace("audio.in", "audio.in channel=2"));
    assert_eq!(heard, right);
    let stereo = "node mic audio.in\nnode out audio.out\nwire mic.stereo -> out.audio\n";
    let (channels, heard, _) = render(stereo);
    assert_eq!((channels, heard), (2, input.clone()));
    // A channel the file does not have is silent.
    let (_, heard, _) = render(&mono.replace("audio.in", "audio.in channel=3"));
    assert!(heard.iter().all(|s| *s == 0.0));
    // Muted, both outputs are silent.
    for patch in [mono, stereo] {
        let (_, heard, _) = render(&patch.replace("audio.in", "audio.in mute=1"));
        assert!(heard.iter().all(|s| *s == 0.0));
    }
    // A mono file is heard on both sides of `stereo`, and a channel it
    // does not have on neither.
    let one = scratch.path("one.wav");
    oj::wav::write(Path::new(&one), &left, 1, 48_000).unwrap();
    for (channel, want) in [(1, left.clone()), (2, vec![0.0; left.len()])] {
        let patch = stereo.replace("audio.in", &format!("audio.in channel={channel}"));
        let path = scratch.write("p.oj", &patch);
        let out = scratch.path("out.wav");
        let (ok, said) = oj(&[
            "render",
            &path,
            "--seconds",
            "0.5",
            "--input-file",
            &one,
            "--out",
            &out,
        ]);
        assert!(ok, "{said}");
        let (channels, heard) = wav(&out);
        assert_eq!(channels, 2);
        let both: Vec<f32> = want.iter().flat_map(|s| [*s, *s]).collect();
        assert!(heard == both, "channel {channel}");
    }
    // Without a file the input is silent, and the render says so.
    let path = scratch.write("p.oj", mono);
    let (ok, said) = oj(&["render", &path, "--seconds", "0.1"]);
    assert!(ok && said.contains("audio.in hears silence"), "{said}");
    // A file at another rate is refused: nothing is resampled.
    let (ok, said) = oj(&[
        "render",
        &path,
        "--seconds",
        "0.1",
        "--input-file",
        &file,
        "--rate",
        "44100",
    ]);
    assert!(!ok && said.contains("does not resample"), "{said}");
    // The meter of the input says how loud it is.
    let metered =
        format!("{mono}node look ctl.probe\nwire mic.peak -> look.a\nwire mic.rms -> look.b\n");
    let path = scratch.write("p.oj", &metered);
    let values = scratch.path("v.csv");
    let (ok, said) = oj(&[
        "render",
        &path,
        "--seconds",
        "0.2",
        "--input-file",
        &file,
        "--values",
        &values,
    ]);
    assert!(ok, "{said}");
    let text = std::fs::read_to_string(&values).unwrap();
    let last: Vec<f32> = text
        .lines()
        .last()
        .unwrap()
        .split(',')
        .skip(2)
        .map(|v| v.parse().unwrap())
        .collect();
    // Uniform noise from -0.5 to 0.5: a peak near 0.5 and an rms of 0.5/√3.
    assert!(last[0] > 0.49 && last[0] <= 0.5, "{last:?}");
    assert!((last[1] - 0.5 / 3f32.sqrt()).abs() < 0.01, "{last:?}");
}

#[test]
fn a_served_patch_hears_its_input_in_time_and_passes_every_sample() {
    let start = hear_served("hear-serve", "1");
    // It reached the card one round trip after it was taken: what the
    // input keeps plus what the output does, here well under 0.2 s.
    assert!(start < 9_600, "heard {start} frames late");
}

#[test]
fn a_served_patch_slow_to_start_loses_nothing_of_its_input() {
    // The engine fills the ring to the card at once before the card
    // starts, faster than any input takes. Held while it starts, as on a
    // busy computer, it does not read the input dry with that fill.
    let start = hear_served("hear-late", "late");
    assert!(start < 9_600, "heard {start} frames late");
}

/// Serve a patch that plays its file input straight to a captured null
/// device, with [`oj::sound::TEST_DEVICES`] set to `testing`: the input lost nothing, was a little behind, and every
/// sample of the file was heard as it was. The frame of the capture the
/// file's first frame was heard at comes back.
fn hear_served(name: &str, testing: &str) -> usize {
    // It counts what the input lost: it waits for the other served
    // patches, and they for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new(name);
    let input = noise(48_000, 1);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 1, 48_000).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    let capture = scratch.path("heard.wav");
    let serving = Serving::start_testing(
        &patch,
        &[
            "--device",
            "null",
            "--capture",
            &capture,
            "--input-file",
            &file,
        ],
        testing,
    );
    std::thread::sleep(Duration::from_millis(1800));
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok, "{said}");
    let line = said.lines().find(|l| l.starts_with("input ")).expect(&said);
    let fields: std::collections::HashMap<&str, &str> = line
        .split_whitespace()
        .filter_map(|w| w.split_once('='))
        .collect();
    assert!(line.contains("in.wav\""), "{line}");
    assert_eq!(
        (fields["short"], fields["skipped"], fields["dropped"]),
        ("0", "0", "0"),
        "{line}"
    );
    let behind: f64 = fields["latency_ms"].parse().unwrap();
    assert!(behind > 0.0 && behind < 40.0, "{line}");
    serving.stop(&patch);
    // The card heard the file from its first frame to its last, every
    // sample as it was, on both sides of a mono patch.
    let (channels, heard) = wav(&capture);
    assert_eq!(channels, 2);
    let left: Vec<f32> = heard.iter().step_by(2).copied().collect();
    let start = left
        .iter()
        .position(|s| *s == input[0])
        .expect("the input is heard");
    assert!(
        left.len() >= start + input.len(),
        "the file was not heard to its end"
    );
    assert_eq!(&left[start..start + input.len()], &input[..]);
    start
}

/// Who plays along plays to what they hear, and what they play is in the
/// patch one round trip later. The song counts up on the right as it is
/// heard, and the input counts up too, on the left as it comes out again.
#[test]
fn what_is_played_to_a_song_is_recorded_where_it_was_heard() {
    let _alone = quiet::alone();
    let scratch = Scratch::new("along");
    let count: Vec<f32> = (0..10 * 48_000).map(|n| n as f32 / 480_000.0).collect();
    let frame = |sample: f32| (f64::from(sample) * 480_000.0).round() as i64;
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &count, 1, 48_000).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode mic audio.in\n\
         node song timeline.track\nnode band timeline.track arm=1\n\
         node rec audio.recorder\n\
         node left audio.pan pan=-1\nnode right audio.pan pan=1\n\
         node both audio.mix\nnode out audio.out\n\
         wire mic.audio -> rec.audio\nwire band.start -> rec.start\nwire band.stop -> rec.stop\n\
         wire mic.audio -> left.audio\nwire song.audio -> right.audio\n\
         wire left.audio -> both.a\nwire right.audio -> both.b\nwire both.audio -> out.audio\n",
    );
    let wav_file = std::fs::read(&file).unwrap();
    let blobs = oj::blobs::own_dir(Path::new(&patch));
    let hex = oj::hash::hex(&oj::blobs::put_in(&blobs, &wav_file).unwrap());
    scratch.write(
        "p.oj.song",
        &format!(
            "node s song ppq=960\nnode song track\nnode band track\n\
             node a audio sound=blob:{hex}:in.wav frames=480000 rate=48000 channels=1\n\
             node c clip track=\"song\" source=\"a\" at=0 len=9600\n"
        ),
    );
    let capture = scratch.path("heard.wav");
    let more = [
        "--device",
        "null",
        "--capture",
        &capture,
        "--input-file",
        &file,
    ];
    let serving = Serving::start(&patch, &more);
    std::thread::sleep(Duration::from_millis(1500));
    let (_, said) = oj(&["tell", &patch, "audio"]);
    let trip: f64 = (said.split_whitespace())
        .filter_map(|word| word.strip_prefix("latency_ms=")?.parse::<f64>().ok())
        .sum();
    assert!(trip > 20.0, "{said}");
    for ask in ["record on", "transport play"] {
        assert!(oj(&["tell", &patch, ask]).0);
    }
    std::thread::sleep(Duration::from_millis(1500));
    assert!(oj(&["tell", &patch, "transport", "stop"]).0);
    std::thread::sleep(Duration::from_millis(500));
    let text = std::fs::read_to_string(scratch.path("p.oj.song")).unwrap();
    serving.stop(&patch);

    let take = (text.lines())
        .filter_map(|line| line.split_once("sound=blob:")?.1.split(':').next())
        .find(|hash| *hash != hex)
        .unwrap_or_else(|| panic!("{text}"));
    let (_, take) = wav(&blobs.join(take).display().to_string());
    let (_, heard) = wav(&capture);
    let (left, right) = (heard.iter().step_by(2), heard.iter().skip(1).step_by(2));
    let (left, right): (Vec<f32>, Vec<f32>) = (left.copied().collect(), right.copied().collect());
    // Where the song's first frame was heard, and what the input took then:
    // what comes out then was taken one round trip before.
    let some = right.iter().position(|s| frame(*s) > 20_000).unwrap();
    let begins = some as i64 - frame(right[some]);
    let taken = frame(left[some]) - frame(right[some]) + (trip * 48.0) as i64;
    let off = frame(take[0]) - taken;
    assert!(begins > 0 && off.abs() < 240, "{off} frames off, {trip} ms");
    // As long as the pass, and nothing of it is missing.
    assert!(take.len() > 48_000);
    assert_eq!(frame(take[40_000]) - frame(take[0]), 40_000);
}

#[test]
fn inputs_are_listed_and_one_that_cannot_be_heard_is_refused_clearly() {
    let (ok, said) = oj(&["devices"]);
    assert!(ok && said.contains("\ninput null\t"), "{said}");
    let scratch = Scratch::new("hear-refused");
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &[0.0; 100], 1, 44_100).unwrap();
    let (ok, said) = oj(&["serve", &patch, "--device", "null", "--input-file", &file]);
    assert!(!ok && said.contains("does not resample"), "{said}");
    #[cfg(not(feature = "cpal"))]
    {
        let (ok, said) = oj(&["serve", &patch, "--device", "null", "--input", "default"]);
        assert!(!ok && said.contains("--features cpal"), "{said}");
    }
    assert!(!Path::new(&format!("{patch}.sock")).exists());
}

/// A kind that gives one trigger at `at` seconds.
const CUE: (&str, &str) = (
    "kind test.cue\nin at value default=0.1 min=0 max=100\nout cue event trigger\n",
    "pub struct State { n: u32, done: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
     let due = (p.value(IN_AT) * p.sample_rate + 0.5) as u32;\n    \
     for frame in 0..p.frames {\n        \
     if s.done == 0 && s.n + frame as u32 >= due {\n            p.emit(OUT_CUE, Event::trigger(frame, 1.0));\n            s.done = 1;\n        }\n    }\n    \
     s.n += p.frames as u32;\n}\n",
);

/// A gate that is open from `at` until `until`, a block at a time.
const WINDOW: (&str, &str) = (
    "kind test.window\nin at value default=0.1 min=0 max=100\nin until value default=0.2 min=0 max=100\nout gate value\n",
    "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
     let from = (p.value(IN_AT) * p.sample_rate + 0.5) as u32;\n    \
     let to = (p.value(IN_UNTIL) * p.sample_rate + 0.5) as u32;\n    \
     p.set(OUT_GATE, if s.n >= from && s.n < to { 1.0 } else { 0.0 });\n    \
     s.n += p.frames as u32;\n}\n",
);

fn with_window(scratch: &Scratch) {
    scratch.write("kinds/test.window/kind.oj", WINDOW.0);
    scratch.write("kinds/test.window/kind.rs", WINDOW.1);
    scratch.write("kinds/test.window/README.md", "A test kind.\n");
}

fn with_cue(scratch: &Scratch) {
    scratch.write("kinds/test.cue/kind.oj", CUE.0);
    scratch.write("kinds/test.cue/kind.rs", CUE.1);
    scratch.write("kinds/test.cue/README.md", "A test kind.\n");
}

#[test]
fn a_recorder_takes_what_it_hears_between_start_and_stop_and_a_sampler_plays_it() {
    let scratch = Scratch::new("record");
    with_cue(&scratch);
    let input = noise(48_000, 2);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 2, 48_000).unwrap();
    // Recorded from 0.1 s to 0.3 s, and played back from 0.5 s.
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode rec audio.recorder\nnode on test.cue at=0.1\nnode off test.cue at=0.3\n\
         node again test.cue at=0.5\nnode play audio.sample\nnode out audio.out\n\
         wire mic.stereo -> rec.audio\nwire on.cue -> rec.start\nwire off.cue -> rec.stop\n\
         wire rec.take -> play.sample\nwire again.cue -> play.play\nwire play.audio -> out.audio\n",
    );
    let takes = scratch.path("takes");
    let out = scratch.path("out.wav");
    let (ok, said) = oj(&[
        "render",
        &patch,
        "--seconds",
        "1",
        "--input-file",
        &file,
        "--takes",
        &takes,
        "--out",
        &out,
    ]);
    assert!(ok, "{said}");
    assert!(said.contains("the take of rec"), "{said}");
    // The take is a stereo WAV of exactly the 0.2 s between the two cues,
    // sample for sample.
    let take = std::fs::read(Path::new(&takes).join("rec-1.wav")).unwrap();
    let sound = oj::wav::parse(&take).unwrap();
    assert_eq!((sound.channels, sound.rate), (2, 48_000));
    assert_eq!(sound.samples, &input[2 * 4_800..2 * 14_400]);
    // Named by its hash, as a blob constant names it.
    let hash = oj::hash::hex(&oj::hash::of(&take));
    assert!(said.contains(&format!("blob:{hash}")), "{said}");
    // A sampler given the take plays it from 0.5 s on.
    let (_, heard) = wav(&out);
    assert_eq!(
        &heard[2 * 24_000..2 * 33_600],
        &input[2 * 4_800..2 * 14_400]
    );
    assert!(heard[..2 * 24_000].iter().all(|s| *s == 0.0));
}

#[test]
fn a_gate_records_while_it_is_open_and_a_take_stops_at_its_longest() {
    let scratch = Scratch::new("gate");
    with_cue(&scratch);
    let input = noise(48_000, 1);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 1, 48_000).unwrap();
    let render = |patch: &str| -> String {
        let path = scratch.write("p.oj", patch);
        let takes = scratch.path("takes");
        let _ = std::fs::remove_dir_all(&takes);
        let (ok, said) = oj(&[
            "render",
            &path,
            "--seconds",
            "1",
            "--input-file",
            &file,
            "--takes",
            &takes,
        ]);
        assert!(ok, "{said}");
        said
    };
    let take = |n: usize| -> Vec<f32> {
        let bytes =
            std::fs::read(Path::new(&scratch.path("takes")).join(format!("rec-{n}.wav"))).unwrap();
        oj::wav::parse(&bytes).unwrap().samples
    };
    // A gate held open from the first block: the take runs to the end of
    // the render, where it is ended.
    render("node mic audio.in\nnode rec audio.recorder gate=1\nnode out audio.out\nwire mic.audio -> rec.audio\nwire mic.audio -> out.audio\n");
    assert_eq!(take(1), input);
    // With no wire it records what the speaker plays, whatever its volume is.
    render("node mic audio.in\nnode rec audio.recorder gate=1\nnode out audio.out volume=0.2\nwire mic.audio -> out.audio\n");
    assert_eq!(take(1), input);
    // At most `seconds`: the take ends there, and a gate still open does
    // not start another.
    let said = render("node mic audio.in\nnode rec audio.recorder gate=1 seconds=0.25\nnode out audio.out\nwire mic.audio -> rec.audio\nwire mic.audio -> out.audio\n");
    assert_eq!(take(1), &input[..12_000]);
    assert!(!said.contains("rec-2"), "{said}");
    // A start, a take that ends at its longest, and a stop after it with
    // nothing recording, which makes no take.
    render(
        "node mic audio.in\nnode rec audio.recorder seconds=0.1\nnode a test.cue at=0.1\nnode b test.cue at=0.3\n\
         node out audio.out\nwire mic.audio -> rec.audio\nwire mic.audio -> out.audio\nwire a.cue -> rec.start\nwire b.cue -> rec.stop\n",
    );
    assert_eq!(take(1), &input[4_800..9_600]);
    let second = Path::new(&scratch.path("takes")).join("rec-2.wav");
    assert!(
        !second.exists(),
        "a stop with nothing recording made a take"
    );
}

#[test]
fn a_render_never_writes_a_take_over_its_sound() {
    let scratch = Scratch::new("record-out");
    let input = noise(4_800, 1);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 1, 48_000).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode rec audio.recorder gate=1\nnode out audio.out\nwire mic.audio -> rec.audio\nwire mic.audio -> out.audio\n",
    );
    let takes = scratch.path("takes");
    std::fs::create_dir_all(&takes).unwrap();
    let render = |out: &str| {
        oj(&[
            "render",
            &patch,
            "--seconds",
            "0.1",
            "--input-file",
            &file,
            "--takes",
            &takes,
            "--out",
            out,
        ])
    };
    let (ok, said) = render(&format!("{takes}/./rec-1.wav"));
    assert!(!ok, "{said}");
    assert!(said.contains("give them different places"), "{said}");
    assert!(!Path::new(&takes).join("rec-1.wav").exists(), "{said}");
    // A take whose file is a link to the sound, there already or not yet,
    // would write through it.
    #[cfg(unix)]
    for there in [true, false] {
        let mix = scratch.path("linked.wav");
        let link = Path::new(&takes).join("rec-1.wav");
        let _ = std::fs::remove_file(&mix);
        let _ = std::fs::remove_file(&link);
        if there {
            std::fs::write(&mix, b"the mix").unwrap();
        }
        std::os::unix::fs::symlink(&mix, &link).unwrap();
        let (ok, said) = render(&mix);
        assert!(!ok, "there: {there}: {said}");
        assert!(said.contains("give them different places"), "{said}");
        assert_eq!(std::fs::read(&mix).ok(), there.then(|| b"the mix".to_vec()));
        std::fs::remove_file(&link).unwrap();
    }
    // Elsewhere, both are written.
    let (ok, said) = render(&scratch.path("mix.wav"));
    assert!(ok, "{said}");
    assert!(Path::new(&takes).join("rec-1.wav").exists(), "{said}");
    assert!(Path::new(&scratch.path("mix.wav")).exists(), "{said}");
}

#[test]
fn a_take_in_a_render_lines_up_with_the_patch_when_a_path_is_late() {
    let scratch = Scratch::new("record-late");
    with_cue(&scratch);
    with_window(&scratch);
    let input = noise(48_000, 1);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 1, 48_000).unwrap();
    // The output hears the input through a convolution, 256 frames late,
    // so the recorder, which ends a path, hears it that late too. The
    // render leaves those frames out of the take as it does of its sound.
    let late = "node mic audio.in\nnode conv audio.convolution mix=0\nnode out audio.out\n\
                wire mic.audio -> conv.audio\nwire conv.audio -> out.audio\nwire mic.audio -> rec.audio\n";
    let render = |rec: &str| -> (String, Vec<f32>) {
        let patch = scratch.write("p.oj", &format!("{rec}{late}"));
        let takes = scratch.path("takes");
        let _ = std::fs::remove_dir_all(&takes);
        let (ok, said) = oj(&[
            "render",
            &patch,
            "--seconds",
            "1",
            "--input-file",
            &file,
            "--takes",
            &takes,
        ]);
        assert!(ok, "{said}");
        let bytes = std::fs::read(Path::new(&takes).join("rec-1.wav")).unwrap();
        (said, oj::wav::parse(&bytes).unwrap().samples)
    };
    // A gate held open from the first block takes the input from its
    // first frame to its last, as it does with no late path.
    let (said, take) = render("node rec audio.recorder gate=1\n");
    assert!(said.contains("256"), "the render says it is late: {said}");
    assert_eq!(take, input);
    // Triggers come as late as the sound: 0.1 s to 0.3 s is still that.
    let (_, take) = render(
        "node rec audio.recorder\nnode on test.cue at=0.1\nnode off test.cue at=0.3\n\
         wire on.cue -> rec.start\nwire off.cue -> rec.stop\n",
    );
    assert_eq!(take, &input[4_800..14_400]);
    // A gate is a value, which the engine does not delay: the recorder
    // moves its edges as late as its stream, so 0.1 s to 0.2 s is that too.
    let (_, take) = render(
        "node rec audio.recorder\nnode w test.window at=0.1 until=0.2\nwire w.gate -> rec.gate\n",
    );
    assert_eq!(take, &input[4_800..9_600]);
}

#[test]
fn a_take_that_the_engine_ended_in_the_middle_of_is_kept_when_the_patch_is_opened_again() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("record-killed");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220\nnode rec audio.recorder\nnode out audio.out\nwire osc.audio -> rec.audio\nwire osc.audio -> out.audio\n",
    );
    let files = || {
        std::fs::read_dir(Path::new(&patch).parent().unwrap())
            .unwrap()
            .filter_map(|f| f.unwrap().file_name().into_string().ok())
            .filter(|name| name.starts_with("p.oj.recording."))
            .count()
    };
    let kept = |said: &str| -> f32 {
        let line = said
            .lines()
            .find(|l| l.starts_with("recorded rec blob:"))
            .expect(said);
        let words: Vec<&str> = line.split_whitespace().collect();
        let hash = &words[2]["blob:".len().."blob:".len() + 64];
        let sound = oj::wav::read(&Path::new(&format!("{patch}.blobs")).join(hash)).unwrap();
        assert!(sound.samples.iter().any(|s| s.abs() > 0.1));
        words[3].parse().unwrap()
    };
    // Killed while it records, then stopped while it records.
    for killed in [true, false] {
        let serving = Serving::start(&patch, &["--device", "null"]);
        let (ok, said) = oj(&["tell", &patch, "set rec.gate 1", "--listen", "1.5"]);
        assert!(ok, "{said}");
        assert_eq!(files(), 1);
        match killed {
            // It leaves its socket: taken away, so that the next one is waited for.
            true => {
                drop(serving);
                std::fs::remove_file(format!("{patch}.sock")).unwrap();
            }
            false => serving.stop(&patch),
        }
        assert_eq!(files(), 1);
        let text = std::fs::read_to_string(&patch).unwrap();
        std::fs::write(&patch, text.replace("rec.gate 1", "rec.gate 0")).unwrap();
        let serving = Serving::start(&patch, &["--device", "null"]);
        let started = Instant::now();
        while files() > 0 {
            assert!(started.elapsed().as_secs() < 10, "it was not kept");
            std::thread::sleep(Duration::from_millis(20));
        }
        let (_, said) = oj(&["tell", &patch, "audio", "--listen", "0.2"]);
        assert!(kept(&said) > 0.8, "{said}");
        // One that ends leaves no file.
        let (ok, said) = oj(&["tell", &patch, "set rec.gate 1", "--listen", "0.3"]);
        assert!(ok, "{said}");
        let (ok, said) = oj(&["tell", &patch, "set rec.gate 0", "--listen", "1"]);
        assert!(ok, "{said}");
        assert_eq!(files(), 0);
        serving.stop(&patch);
    }
}

#[test]
fn a_served_recorder_keeps_each_take_beside_the_patch_and_says_its_name() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("record-serve");
    let input = noise(96_000, 1);
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), &input, 1, 48_000).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode rec audio.recorder\nnode out audio.out\nwire mic.audio -> rec.audio\nwire mic.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null", "--input-file", &file]);
    // The input is silent until the engine holds enough of it to start:
    // the gate opens once a tenth of a second of it has come, so that the
    // take is all input. A loaded computer starts the service later than
    // `tell` reaches it.
    let started = Instant::now();
    while input_taken(&patch) < 4_800 {
        assert!(started.elapsed().as_secs() < 10, "the input never came");
        std::thread::sleep(Duration::from_millis(20));
    }
    let (ok, said) = oj(&["tell", &patch, "set rec.gate 1"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(500));
    let (ok, said) = oj(&["tell", &patch, "set rec.gate 0", "--listen", "1.5"]);
    assert!(ok, "{said}");
    let line = said
        .lines()
        .find(|l| l.starts_with("recorded rec blob:"))
        .expect(&said);
    let words: Vec<&str> = line.split_whitespace().collect();
    let hash = &words[2]["blob:".len().."blob:".len() + 64];
    let seconds: f32 = words[3].parse().unwrap();
    assert!((0.3..1.5).contains(&seconds), "{line}");
    serving.stop(&patch);
    // The take lies beside the patch under its hash, and holds a piece of
    // the input, sample for sample.
    let kept = std::fs::read(Path::new(&format!("{patch}.blobs")).join(hash)).unwrap();
    assert_eq!(oj::hash::hex(&oj::hash::of(&kept)), hash);
    let take = oj::wav::parse(&kept).unwrap().samples;
    assert!(
        (take.len() as f32 / 48_000.0 - seconds).abs() < 0.001,
        "{line}"
    );
    // A sample of the noise may come again earlier in it, so the piece is
    // found by all of it.
    let found = input.windows(take.len()).any(|piece| piece == &take[..]);
    assert!(found, "the take is a piece of the input, sample for sample");
}

#[test]
fn a_served_looper_gives_a_layer_as_a_file_and_takes_it_back() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("take-serve");
    let patch = scratch.write(
        "p.oj",
        "node tone audio.sine freq=220\nnode loop audio.looper length=1.5 dry=0\nnode out audio.out\n\
         wire tone.audio -> loop.audio\nwire loop.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null"]);
    let (ok, said) = oj(&["tell", &patch, "take loop 1"]);
    assert!(!ok && said.contains("holds no sound 1"), "{said}");
    let (ok, said) = oj(&["tell", &patch, "fire loop.record", "--listen", "2"]);
    assert!(ok, "{said}");
    let (ok, said) = oj(&["tell", &patch, "take loop 1", "--listen", "1.5"]);
    assert!(ok, "{said}");
    let took = said.lines().find(|l| l.starts_with("taken loop 1 blob:"));
    let words: Vec<&str> = took.expect(&said).split_whitespace().collect();
    assert_eq!(words[4], "1.500000");
    assert!(words[3].ends_with(":loop-1.wav"), "{said}");
    let hash = &words[3]["blob:".len().."blob:".len() + 64];
    let bytes = std::fs::read(Path::new(&format!("{patch}.blobs")).join(hash)).unwrap();
    let take = oj::wav::parse(&bytes).unwrap().samples;
    assert_eq!(take.len(), 72_000);
    assert!((tone(&take, 220.0) - 1.0).abs() < 0.2 || take.iter().any(|s| s.abs() > 0.1));
    // Set as the layer it is, it stays; in a new engine it is there again.
    let (ok, said) = oj(&["tell", &patch, &format!("set loop.layer1 {}", words[3])]);
    assert!(ok, "{said}");
    serving.stop(&patch);
    let serving = Serving::start(&patch, &["--device", "null"]);
    let (ok, said) = oj(&["tell", &patch, "watch loop.kept", "--listen", "1"]);
    assert!(ok && said.contains("value loop.kept 1"), "{said}");
    serving.stop(&patch);
}

/// The `field=value` words of the line of `said` that starts with `head`.
fn fields(said: &str, head: &str) -> std::collections::HashMap<String, String> {
    let line = said
        .lines()
        .find(|l| l.starts_with(head))
        .unwrap_or_else(|| panic!("no {head} line in {said}"));
    line.split_whitespace()
        .filter_map(|word| word.split_once('='))
        .map(|(k, v)| (k.to_string(), v.trim_matches('"').to_string()))
        .collect()
}

/// The frame heard now, from `time`.
fn heard_frame(patch: &str) -> u64 {
    let (ok, said) = oj(&["tell", patch, "time"]);
    assert!(ok, "{said}");
    let line = said.lines().find(|l| l.starts_with("time ")).expect(&said);
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

#[test]
fn a_running_engine_lists_its_devices_and_moves_to_another_latency_and_rate_keeping_the_patch() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("change");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode lfo ctl.lfo rate=0.25\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let capture = scratch.path("before.wav");
    let serving = Serving::start(
        &patch,
        &["--device", "null", "--latency", "40", "--capture", &capture],
    );
    std::thread::sleep(Duration::from_millis(300));

    // The devices, with the one in use and the rates each can play at.
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    let null = said
        .lines()
        .find(|l| l.starts_with("output \"null\""))
        .expect(&said);
    assert!(
        null.contains("current=yes") && null.contains("44100,48000"),
        "{null}"
    );
    assert!(
        said.lines()
            .any(|l| l.starts_with("input \"null\" ") && l.contains("current=no")),
        "{said}"
    );
    assert!(said.ends_with("ok\n"), "{said}");

    let (ok, before) = oj(&["tell", &patch, "patch"]);
    assert!(ok);
    let (ok, said) = oj(&["tell", &patch, "set osc.freq 330"]);
    assert!(ok, "{said}");
    let frame = heard_frame(&patch);
    let played = count(&patch, "played");

    // A new latency: the device is opened again with a smaller ring.
    let (ok, said) = oj(&["tell", &patch, "audio latency 10", "--listen", "0.2"]);
    assert!(ok, "{said}");
    assert!(
        said.contains("audio changed"),
        "every client hears it: {said}"
    );
    let now = fields(&said, "audio device=");
    assert_eq!(
        (now["device"].as_str(), now["rate"].as_str()),
        ("null", "48000")
    );
    let ms: f64 = now["latency_ms"].parse().unwrap();
    assert!((10.0..12.0).contains(&ms), "{said}");
    // What was asked is said apart from what the card ended up with.
    assert_eq!(now["asked_ms"], "10.0", "{said}");
    // What the old card took ends in a fade, not a cut: it is written when
    // the old null device is let go.
    let (_, took) = wav(&capture);
    let left: Vec<f32> = took.iter().step_by(2).copied().collect();
    let last = left
        .iter()
        .rposition(|s| s.abs() > 1e-4)
        .expect("it played");
    let peak = left[last.saturating_sub(2_000)..last]
        .iter()
        .fold(0.0f32, |m, s| m.max(s.abs()));
    assert!(peak > 0.4, "it played until the change: {peak}");
    assert!(
        left[last].abs() < 0.05,
        "it ends at {} with no fade",
        left[last]
    );

    // A new rate: the patch runs on at 44.1 kHz, its frames still counted
    // from its start, its values and its edits kept.
    let (ok, said) = oj(&["tell", &patch, "audio rate 44100"]);
    assert!(ok, "{said}");
    assert_eq!(fields(&said, "audio device=")["rate"], "44100", "{said}");
    std::thread::sleep(Duration::from_millis(300));
    let after = heard_frame(&patch);
    assert!(after > frame, "time went back from {frame} to {after}");
    let (ok, said) = oj(&["tell", &patch, "time"]);
    assert!(
        ok && said.trim_end().ends_with("44100\nok") || said.contains(" 44100\n"),
        "{said}"
    );
    assert!(count(&patch, "played") > played);
    let (ok, now) = oj(&["tell", &patch, "patch"]);
    assert!(ok);
    assert_ne!(before, now);
    assert!(
        now.contains("osc.freq 330") || now.contains("freq=330"),
        "{now}"
    );
    let (ok, said) = oj(&["tell", &patch, "watch lfo.value"]);
    assert!(ok && said.contains("value lfo.value"), "{said}");

    // A rate below or above what a card plays, and a latency out of range,
    // are refused and change nothing.
    let (ok, said) = oj(&["tell", &patch, "audio rate 1000"]);
    assert!(!ok && said.contains("8000 to 384000"), "{said}");
    let (ok, said) = oj(&["tell", &patch, "audio rate 100000000"]);
    assert!(!ok && said.contains("8000 to 384000"), "{said}");
    let (ok, said) = oj(&["tell", &patch, "audio latency 0.5"]);
    assert!(!ok && said.contains("1 to 2000"), "{said}");
    assert_eq!(audio(&patch)["rate"], "44100");
    serving.stop(&patch);
}

#[test]
fn a_device_that_cannot_be_opened_or_started_leaves_the_old_one_playing() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("fallback");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    std::thread::sleep(Duration::from_millis(200));
    // One that is not there is refused before anything is let go.
    let held = count(&patch, "longest");
    let (ok, said) = oj(&["tell", &patch, "audio device \"no such card\""]);
    let unknown =
        said.contains("no sound device 'no such card'") || said.contains("without sound cards");
    assert!(!ok && unknown, "{said}");
    assert!(!said.contains("audio changed"), "{said}");
    // One that opens and then does not start gives way to the old one.
    let (ok, said) = oj(&[
        "tell",
        &patch,
        "audio device null-unstartable",
        "--listen",
        "0.2",
    ]);
    assert!(!ok, "{said}");
    assert!(said.contains("does not start"), "{said}");
    assert!(said.contains("it plays on null again"), "{said}");
    assert!(said.contains("audio changed"), "{said}");
    let played = count(&patch, "played");
    std::thread::sleep(Duration::from_millis(300));
    let now = audio(&patch);
    assert_eq!(now["device"], "null");
    assert!(
        now["played"].parse::<u64>().unwrap() > played + 9_600,
        "{now:?}"
    );
    assert_eq!(now["longest"].parse::<u64>().unwrap(), held, "{now:?}");
    serving.stop(&patch);

    // An engine that plays nothing has no device to move.
    let quiet = scratch.write("q.oj", "node out audio.out\n");
    let serving = Serving::start(&quiet, &[]);
    let (ok, said) = oj(&["tell", &quiet, "audio device null"]);
    assert!(!ok && said.contains("--play"), "{said}");
    serving.stop(&quiet);
}

#[test]
fn a_song_plays_on_in_time_after_its_engine_was_killed() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("plays-on");
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode out audio.out\n",
    );
    let left = format!("{patch}.left");
    let position = || {
        let (ok, said) = oj(&["tell", &patch, "transport"]);
        assert!(ok, "{said}");
        let plays = said.contains("transport t playing");
        (plays, transport_field(&said, "position"))
    };
    let start = || Serving::start(&patch, &["--device", "null"]);
    let serving = start();
    assert!(!Path::new(&left).exists());
    let (ok, said) = oj(&["tell", &patch, "transport seek 100", "--listen", "0.1"]);
    assert!(ok, "{said}");
    let (ok, said) = oj(&["tell", &patch, "transport play"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(1_500));
    let (plays, before) = position();
    let asked = Instant::now();
    assert!(plays);
    // Killed: the next engine is where this one would be, at two beats a
    // second, but for the time a loaded computer takes to answer.
    drop(serving);
    // A killed engine leaves its socket: the next one is there once it answers.
    let serving = start();
    while !oj(&["tell", &patch, "transport"]).0 {
        assert!(asked.elapsed().as_secs() < 30, "it never answered");
    }
    let (plays, now) = position();
    let due = before + asked.elapsed().as_secs_f64() * 2.0;
    assert!(plays, "it stands at {now}");
    assert!((now - due).abs() < 0.5, "at {now}, due at {due}");
    // Killed again at once, the next one stands where it was: what plays
    // there may be what ended them.
    drop(serving);
    let serving = start();
    while !oj(&["tell", &patch, "transport"]).0 {
        assert!(asked.elapsed().as_secs() < 60, "it never answered");
    }
    let (plays, stands) = position();
    assert!(!plays && stands >= before, "{stands}");
    // One that is asked to end leaves nothing to go on with.
    serving.stop(&patch);
    assert!(!Path::new(&left).exists());
    let serving = start();
    assert_eq!(position(), (false, 0.0));
    serving.stop(&patch);
}

#[test]
fn a_loop_plays_on_in_time_with_the_song_after_its_engine_was_killed() {
    use std::io::{BufRead, Write};
    let _quiet = quiet::beside();
    let scratch = Scratch::new("loops-on");
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode osc audio.sine freq=220 level=0.5\nnode loop audio.looper dry=0 length=1.5\nnode out audio.out\nwire osc.audio -> loop.audio\nwire loop.audio -> out.audio\n",
    );
    let say = |line: &str| {
        let (ok, said) = oj(&["tell", &patch, line, "--listen", "0.1"]);
        assert!(ok, "{line}: {said}");
        said
    };
    // How far the loop is from the song, in seconds, asked in one breath;
    // `None` while it does not play.
    let apart = || {
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).ok()?;
        write
            .write_all(b"watch loop.resume\ntransport\nbye\n")
            .ok()?;
        let said: Vec<String> = read.lines().map_while(Result::ok).collect();
        let along = said
            .iter()
            .find_map(|line| line.strip_prefix("value loop.resume "))?;
        let along: f64 = along.parse().ok()?;
        let song = transport_field(&said.join("\n"), "position") / 2.0;
        (along >= 0.0).then(|| (song - along).rem_euclid(1.5))
    };
    let until = |what: &str, test: &dyn Fn() -> bool| {
        let asked = Instant::now();
        while !test() {
            assert!(asked.elapsed().as_secs() < 20, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let serving = Serving::start(&patch, &["--device", "null"]);
    say("transport play");
    say("fire loop.record");
    until("it never played", &|| apart().is_some());
    let said = say("take loop 1");
    let (_, more) = oj(&["tell", &patch, "take loop 1", "--listen", "1"]);
    let said = format!("{said}{more}");
    let blob = said
        .split_whitespace()
        .find(|word| word.starts_with("blob:"))
        .expect(&said);
    say(&format!("set loop.layer1 {blob}"));
    std::thread::sleep(Duration::from_millis(1_200));
    let before = apart().expect("it plays");
    drop(serving);
    let serving = Serving::start(&patch, &["--device", "null"]);
    until("it did not play on", &|| apart().is_some());
    let after = apart().unwrap();
    let off = (after - before + 0.75).rem_euclid(1.5) - 0.75;
    assert!(off.abs() < 0.03, "{before} before, {after} after");
    // Stopped just before a crash, with the song standing somewhere, it
    // stays stopped. More than five seconds on, the next would play on.
    std::thread::sleep(Duration::from_millis(5_200));
    say("transport pause");
    say("fire loop.play");
    until("it does not play alone", &|| apart().is_some());
    std::thread::sleep(Duration::from_millis(1_100));
    say("fire loop.stop");
    std::thread::sleep(Duration::from_millis(200));
    drop(serving);
    let serving = Serving::start(&patch, &["--device", "null"]);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(apart(), None);
    serving.stop(&patch);
    // Opened as usual, it stands until someone plays it.
    let serving = Serving::start(&patch, &["--device", "null"]);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(apart(), None);
    serving.stop(&patch);
}

/// A whole song of the player: where it is stays as far from where the
/// transport is.
#[cfg(target_os = "linux")]
#[test]
fn a_whole_song_plays_on_in_time_after_its_engine_was_killed() {
    use std::io::{BufRead, Write};
    let _quiet = quiet::beside();
    let scratch = Scratch::new("song-on");
    // Twenty seconds at 120, a click on each beat.
    let samples = (0..960_000u32).map(|n| if n % 24_000 < 300 { 9_000i16 } else { 0 });
    let mut file = b"RIFF".to_vec();
    file.extend((36 + 1_920_000u32).to_le_bytes());
    file.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    file.extend(48_000u32.to_le_bytes());
    file.extend(96_000u32.to_le_bytes());
    file.extend(b"\x02\0\x10\0data");
    file.extend(1_920_000u32.to_le_bytes());
    file.extend(samples.flat_map(i16::to_le_bytes));
    let wav = scratch.path("song.wav");
    std::fs::write(&wav, file).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode deck audio.player bpm=120 first=0\nnode out audio.out\nwire deck.audio -> out.audio\n",
    );
    let (ok, said) = oj(&["blob", "add", &patch, &wav, "deck.song"]);
    assert!(ok, "{said}");
    let apart = || {
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).ok()?;
        write
            .write_all(b"watch deck.resume\ntransport\nbye\n")
            .ok()?;
        let said: Vec<String> = read.lines().map_while(Result::ok).collect();
        let along = said
            .iter()
            .find_map(|line| line.strip_prefix("value deck.resume "))?;
        let along: f64 = along.parse().ok()?;
        let song = transport_field(&said.join("\n"), "position") / 2.0;
        (along >= 0.0).then_some(song - along)
    };
    let until = |what: &str| {
        let asked = Instant::now();
        loop {
            if let Some(apart) = apart() {
                return apart;
            }
            assert!(asked.elapsed().as_secs() < 20, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let serving = Serving::start(&patch, &["--device", "null"]);
    for line in ["transport play", "fire deck.press"] {
        let (ok, said) = oj(&["tell", &patch, line]);
        assert!(ok, "{line}: {said}");
    }
    until("it never played");
    std::thread::sleep(Duration::from_millis(1_200));
    let before = apart().expect("it plays");
    drop(serving);
    let serving = Serving::start(&patch, &["--device", "null"]);
    until("it did not play on");
    std::thread::sleep(Duration::from_millis(300));
    let after = apart().expect("it plays on");
    assert!(
        (after - before).abs() < 0.03,
        "{before} before, {after} after"
    );
    serving.stop(&patch);
}

/// The app that started an engine crashes: the pipes the engine and its
/// plugin hosts write to lose their reader, and nobody says `stop`.
#[cfg(target_os = "linux")]
#[test]
fn an_engine_whose_app_is_gone_plays_on_until_it_is_quiet() {
    use std::io::{BufRead, Write};
    let _quiet = quiet::beside();
    let scratch = Scratch::new("alone");
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let mut engine = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["serve", &patch, "--device", "null"])
        .env("OJ_STORE", "")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = std::io::BufReader::new(engine.stdout.take().unwrap());
    let mut line = String::new();
    while !line.starts_with("serving ") {
        line.clear();
        assert!(out.read_line(&mut line).unwrap() > 0);
    }
    let keep = |ask: &str| {
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
        writeln!(write, "{ask}").unwrap();
        let said: Vec<String> = read
            .lines()
            .map(Result::unwrap)
            .take_while(|line| line != "ok" && line != "refused")
            .collect();
        (said.join("\n"), write)
    };
    // Nobody comes back for an engine that no app kept.
    assert!(keep("keeper again 1 1").0.contains("no app kept"));
    let (said, app) = keep("keeper 1 1");
    assert!(
        said.contains("keeper ") && said.contains("safe=no"),
        "{said}"
    );
    assert!(keep("keeper again 1 1").0.contains("another app"));
    // The app is gone, with its ends of the pipes.
    drop(app);
    drop(out);
    drop(engine.stderr.take());
    let before = position(&patch);
    std::thread::sleep(Duration::from_millis(2_500));
    assert!(engine.try_wait().unwrap().is_none(), "it ended");
    assert!(position(&patch) > before + 4.0);
    // Another app has it now, and it stays however quiet it is.
    let (said, app) = keep("keeper again 1 1");
    assert!(said.contains(&format!("keeper {} ", engine.id())), "{said}");
    for ask in ["transport stop", "set osc.level 0"] {
        let (ok, said) = oj(&["tell", &patch, ask]);
        assert!(ok, "{said}");
    }
    std::thread::sleep(Duration::from_millis(4_500));
    assert!(engine.try_wait().unwrap().is_none(), "it left its app");
    // Alone and quiet, it ends as if it was asked to.
    drop(app);
    let alone = Instant::now();
    let how = loop {
        if let Some(how) = engine.try_wait().unwrap() {
            break how;
        }
        assert!(alone.elapsed().as_secs() < 20, "it stays for ever");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(how.success(), "{how}");
    assert!(!Path::new(&format!("{patch}.sock")).exists());
}

/// The desktop offers to stop the sound of an engine whose app is gone. A
/// `notify-send` of the test's own stands in for the desktop: it answers once
/// the test wrote the answer, and is told when the notice is taken back.
#[cfg(target_os = "linux")]
#[test]
fn the_sound_of_an_engine_whose_app_is_gone_is_stopped_from_the_desktop() {
    use std::io::{BufRead, Write};
    use std::os::unix::fs::PermissionsExt;
    let _quiet = quiet::beside();
    let scratch = Scratch::new("notice");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let desktop = scratch.write(
        "bin/notify-send",
        "#!/bin/sh\ncd \"$(dirname \"$0\")\"\ntrap 'echo back >> shown; exit' INT\n\
         echo \"$*\" >> shown\nwhile [ ! -e answer ]; do sleep 0.05; done\ncat answer\n",
    );
    std::fs::set_permissions(&desktop, std::fs::Permissions::from_mode(0o755)).unwrap();
    let bin = Path::new(&desktop).parent().unwrap();
    let path = std::env::var("PATH").unwrap();
    let mut engine = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["serve", &patch, "--device", "null"])
        .env("OJ_STORE", "")
        .env("PATH", format!("{}:{path}", bin.display()))
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = std::io::BufReader::new(engine.stdout.take().unwrap());
    let mut line = String::new();
    while !line.starts_with("serving ") {
        line.clear();
        assert!(out.read_line(&mut line).unwrap() > 0);
    }
    let keep = |ask: &str| {
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
        writeln!(write, "{ask}").unwrap();
        let mut said = read.lines().map(Result::unwrap);
        assert!(said.any(|line| line == "ok"), "{ask}");
        write
    };
    let shown = |wanted: &str| {
        let asked = Instant::now();
        loop {
            let said = std::fs::read_to_string(bin.join("shown")).unwrap_or_default();
            if said.lines().last().is_some_and(|l| l.contains(wanted)) {
                return;
            }
            assert!(asked.elapsed().as_secs() < 20, "no {wanted} in {said:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    drop(keep("keeper 300 1"));
    shown("Stop the sound");
    // An app has it again: nothing is offered any more.
    let app = keep("keeper again 300 1");
    shown("back");
    drop(app);
    shown("Stop the sound");
    std::fs::write(bin.join("answer"), "stop\n").unwrap();
    let pressed = Instant::now();
    let how = loop {
        if let Some(how) = engine.try_wait().unwrap() {
            break how;
        }
        assert!(pressed.elapsed().as_secs() < 10, "it plays on");
        std::thread::sleep(Duration::from_millis(5));
    };
    assert!(how.success(), "{how}");
}

/// Where the one transport of a served patch is, in beats.
#[cfg(target_os = "linux")]
fn position(patch: &str) -> f64 {
    let (ok, said) = oj(&["tell", patch, "transport"]);
    assert!(ok, "{said}");
    transport_field(&said, "position")
}

#[test]
fn the_rate_is_kept_while_a_take_records_or_a_transport_rolls() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("busy");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode rec audio.recorder\nnode t ctl.transport bpm=120 autoplay=0\nnode out audio.out\nwire osc.audio -> rec.audio\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null"]);
    std::thread::sleep(Duration::from_millis(200));
    let now = audio(&patch);
    assert_eq!(
        (
            now["recording"].as_str(),
            now["rolling"].as_str(),
            now["sounding"].as_str()
        ),
        ("0", "0", "yes")
    );

    let (ok, said) = oj(&["tell", &patch, "set rec.gate 1"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(audio(&patch)["recording"], "1");
    let (ok, said) = oj(&["tell", &patch, "audio rate 44100"]);
    assert!(!ok && said.contains("being recorded"), "{said}");
    // Another latency at the same rate leaves the take as it is.
    let (ok, said) = oj(&["tell", &patch, "audio latency 20"]);
    assert!(ok, "{said}");
    assert_eq!(fields(&said, "audio device=")["recording"], "1", "{said}");
    let (ok, said) = oj(&["tell", &patch, "set rec.gate 0", "--listen", "1"]);
    assert!(ok && said.contains("recorded rec blob:"), "{said}");

    let (ok, said) = oj(&["tell", &patch, "transport play"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(audio(&patch)["rolling"], "1");
    let (ok, said) = oj(&["tell", &patch, "audio rate 44100"]);
    assert!(!ok && said.contains("transport t is playing"), "{said}");
    let (ok, said) = oj(&["tell", &patch, "transport stop"]);
    assert!(ok, "{said}");
    // The stop is heard at the next block.
    let asked = Instant::now();
    while audio(&patch)["rolling"] != "0" {
        assert!(asked.elapsed() < Duration::from_secs(5), "it never stopped");
        std::thread::sleep(Duration::from_millis(20));
    }
    let (ok, said) = oj(&["tell", &patch, "audio rate 44100"]);
    assert!(ok, "{said}");

    // Muted, the card is quiet two seconds after its last sound.
    let (ok, said) = oj(&["tell", &patch, "audio mute"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(2_300));
    assert_eq!(audio(&patch)["sounding"], "no");
    serving.stop(&patch);
}

#[test]
fn a_running_engine_takes_another_input_or_none() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("change-input");
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null"]);
    std::thread::sleep(Duration::from_millis(200));
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok && !said.contains("input device="), "{said}");
    let (ok, said) = oj(&["tell", &patch, "audio input null"]);
    assert!(ok, "{said}");
    assert_eq!(fields(&said, "input device=")["device"], "null", "{said}");
    std::thread::sleep(Duration::from_millis(300));
    assert!(input_taken(&patch) > 4_800);
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    assert!(
        said.lines()
            .any(|l| l.starts_with("input \"null\" ") && l.contains("current=yes")),
        "{said}"
    );
    #[cfg(not(feature = "cpal"))]
    {
        let (ok, said) = oj(&["tell", &patch, "audio input default"]);
        assert!(!ok && said.contains("--features cpal"), "{said}");
        assert!(input_taken(&patch) > 0, "the null input is still heard");
    }
    let (ok, said) = oj(&["tell", &patch, "audio input off"]);
    assert!(ok && !said.contains("input device="), "{said}");
    serving.stop(&patch);
}

/// One who talks with the assistant needs no node for it: the input is heard
/// and a voice is played with nothing added to the patch.
#[test]
fn the_input_is_heard_and_a_voice_played_with_no_node_for_either() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("tap-input");
    let text = "node osc audio.sine freq=440 level=0.1\nnode out audio.out\n\
                wire osc.audio -> out.audio\n";
    let patch = scratch.write("p.oj", text);
    // Two channels, and somebody speaks into the second.
    let file = scratch.path("mic.wav");
    let said = |n: usize| 0.25 + 0.25 * (n % 100) as f32 / 100.0;
    let both: Vec<f32> = (0..480_000).flat_map(|n| [0.0, said(n)]).collect();
    oj::wav::write(Path::new(&file), &both, 2, 48_000).unwrap();
    let floats = |line: &str| -> Vec<f32> {
        let bytes = oj_core::base64::decode(line.rsplit(' ').next().unwrap()).unwrap();
        let (each, _) = bytes.as_chunks::<4>();
        each.iter().map(|b| f32::from_le_bytes(*b)).collect()
    };
    let tap = |since: u64| {
        let (ok, said) = oj(&["tell", &patch, &format!("tap input {since}")]);
        assert!(ok, "{said}");
        let line = said.lines().find(|l| l.starts_with("tap input ")).unwrap();
        line.to_string()
    };

    // With no input open it says so.
    let serving = Serving::start(&patch, &["--device", "null"]);
    let (ok, said) = oj(&["tell", &patch, "tap input"]);
    assert!(!ok && said.contains("no sound input is open"), "{said}");
    serving.stop(&patch);

    let serving = Serving::start(&patch, &["--device", "null", "--input-file", &file]);
    // It is kept from the first request on.
    let first = tap(0);
    assert!(first.ends_with(" 48000 1 -"), "{first}");
    std::thread::sleep(Duration::from_millis(300));
    let line = tap(0);
    let from: u64 = line.split(' ').nth(2).unwrap().parse().unwrap();
    let heard = floats(&line);
    // The louder channel, and no sample of it is missing.
    // (It is silent while the input fills up at its start.)
    let start = heard.iter().position(|s| *s != 0.0).unwrap();
    let spoken = &heard[start..];
    assert!(spoken.len() > 4_800, "{} samples", spoken.len());
    let steps = spoken.windows(2).filter(|w| {
        let step = w[1] - w[0];
        (step - 0.0025).abs() < 1e-4 || (step + 0.2475).abs() < 1e-4
    });
    assert_eq!(steps.count(), spoken.len() - 1);
    // The next piece begins where the last one ended.
    let end = from + heard.len() as u64;
    assert_eq!(tap(end).split(' ').nth(2), Some(end.to_string().as_str()));

    // A voice waits at the output, is played, and can be cut short.
    let quarter = vec![0.1f32; 12_000];
    let bytes: Vec<u8> = quarter.iter().flat_map(|s| s.to_le_bytes()).collect();
    let piece = format!("pour output {}", oj_core::base64::encode(&bytes));
    let waits = |line: &str| -> usize {
        let (ok, said) = oj(&["tell", &patch, line]);
        assert!(ok, "{said}");
        let line = said.lines().find(|l| l.starts_with("pour output 48000 "));
        line.unwrap().rsplit(' ').next().unwrap().parse().unwrap()
    };
    let held: usize = (0..4).fold(0, |_, _| waits(&piece));
    assert!(held > 24_000, "{held} wait");
    std::thread::sleep(Duration::from_millis(200));
    let left = waits("pour output");
    assert!(left > 0 && left < held - 4_800, "{left} of {held} wait");
    assert_eq!(waits("pour output stop"), 0);
    // A sound that is heard by itself waits beside it: half as many frames as samples.
    let beside = piece.replace("pour output", "pour heard");
    let (ok, said) = oj(&["tell", &patch, &beside]);
    assert!(ok && said.contains("pour heard 48000 6000"), "{said}");
    assert_eq!(waits("pour output"), 0);
    let (ok, said) = oj(&["tell", &patch, "pour output abc"]);
    assert!(!ok && said.contains("base64"), "{said}");
    serving.stop(&patch);
    // Talking is no edit.
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), text);
}

#[test]
fn an_input_that_cannot_be_opened_at_the_start_gives_way_with_or_default() {
    let scratch = Scratch::new("or-default");
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    // Without it, the engine does not start.
    let (ok, said) = oj(&[
        "serve",
        &patch,
        "--device",
        "null",
        "--input",
        "no such input",
    ]);
    assert!(!ok, "{said}");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--input",
            "no such input",
            "--or-default",
        ],
    );
    // Every client is told what gave way, and the patch hears no input.
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok, "{said}");
    assert!(
        said.contains("problem the sound input: ") && said.contains("hears no input"),
        "{said}"
    );
    assert!(!said.contains("input device="), "{said}");
    serving.stop(&patch);
}

#[test]
fn a_card_that_is_started_early_has_sound_when_it_is_handed_over() {
    let scratch = Scratch::new("early");
    let patch = scratch.write("p.oj", "node out audio.out\n");
    let args = ["--device", "null", "--input", "null", "--or-default"];
    let serving = Serving::start(&patch, &args);
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok && said.contains(" underruns=0 "), "{said}");
    serving.stop(&patch);
}

/// A served patch that hears `input` (mono, 48 kHz) as its input file and
/// plays it on the null device, capturing what it played.
fn hearing(scratch: &Scratch, input: &[f32], more: &[&str]) -> (String, String, Serving) {
    let file = scratch.path("in.wav");
    oj::wav::write(Path::new(&file), input, 1, 48_000).unwrap();
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    let capture = scratch.path("heard.wav");
    let mut args = vec![
        "--device",
        "null",
        "--capture",
        &capture,
        "--input-file",
        &file,
    ];
    args.extend(more);
    let serving = Serving::start(&patch, &args);
    (patch, capture, serving)
}

/// Wait until `done` says so, for ten seconds at most: progress of the
/// engine's threads, which a busy computer may make late.
fn until(what: &str, done: impl FnMut() -> bool) {
    until_within(10, what, done);
}

fn until_within(seconds: u64, what: &str, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(
            started.elapsed() < Duration::from_secs(seconds),
            "timed out waiting until {what}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn an_input_turned_off_is_silence_not_its_last_block_again() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("input-off");
    let (patch, capture, serving) = hearing(&scratch, &vec![0.5; 4 * 48_000], &[]);
    until("the input is heard", || input_taken(&patch) > 9_600);
    let (ok, said) = oj(&["tell", &patch, "audio input off"]);
    assert!(ok, "{said}");
    // What was queued before it went off plays out, then the tail.
    let now = audio(&patch);
    let past: u64 = now["played"].parse::<u64>().unwrap() + now["ahead"].parse::<u64>().unwrap();
    until("the tail is played", || {
        count(&patch, "played") > past + 2 * 9_600
    });
    serving.stop(&patch);
    let (_, heard) = wav(&capture);
    let left: Vec<f32> = heard.iter().step_by(2).copied().collect();
    assert!(left.iter().any(|s| *s > 0.4), "the input was heard");
    let tail = &left[left.len() - 9_600..];
    let loud = tail.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    assert!(loud < 1e-4, "the last block is heard again: {loud}");
}

#[test]
fn an_input_file_goes_on_from_where_it_was_when_the_output_changes_at_one_rate() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("input-kept");
    let (patch, _, serving) = hearing(&scratch, &noise(4 * 48_000, 1), &[]);
    until("the input is heard", || input_taken(&patch) > 9_600);
    let taken = input_taken(&patch);
    assert!(taken > 9_600, "{taken}");
    let (ok, said) = oj(&["tell", &patch, "audio latency 20"]);
    assert!(ok, "{said}");
    let now: u64 = fields(&said, "input device=")["taken"].parse().unwrap();
    assert!(
        now >= taken,
        "the file was read again from its start: {now} < {taken}"
    );
    serving.stop(&patch);
}

#[test]
fn a_take_started_just_before_the_rate_changes_is_whole_at_one_rate() {
    use std::io::Write;
    let _quiet = quiet::beside();
    let scratch = Scratch::new("start-then-rate");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=440 level=0.5\nnode rec audio.recorder\nnode out audio.out\n\
         wire osc.audio -> rec.audio\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null"]);
    until("it plays", || count(&patch, "played") > 4_800);
    // The start is queued for the next block, and the rate asked for at
    // once after it, before that block runs.
    let (heard, mut write) = client(&patch);
    writeln!(write, "fire rec.start").unwrap();
    writeln!(write, "audio rate 44100").unwrap();
    write.flush().unwrap();
    let mut said = vec![answer(&heard)];
    while said
        .iter()
        .filter(|l| *l == "ok" || *l == "refused")
        .count()
        < 2
    {
        said.push(answer(&heard));
    }
    let changed = said.last().map(String::as_str) == Some("ok");
    let started = Instant::now();
    std::thread::sleep(Duration::from_millis(400));
    writeln!(write, "fire rec.stop").unwrap();
    write.flush().unwrap();
    let held = started.elapsed().as_secs_f32();
    let line = loop {
        let line = answer(&heard);
        if line.starts_with("recorded rec blob:") {
            break line;
        }
    };
    serving.stop(&patch);
    let words: Vec<&str> = line.split_whitespace().collect();
    let hash = &words[2]["blob:".len().."blob:".len() + 64];
    let kept = std::fs::read(Path::new(&format!("{patch}.blobs")).join(hash)).unwrap();
    let take = oj::wav::parse(&kept).unwrap();
    // Either the rate changed before the take began, and it is all at the
    // new rate from its first block, or the change was refused and it is
    // all at the old one. It is never cut short at its start.
    assert_eq!(take.rate, if changed { 44_100 } else { 48_000 }, "{said:?}");
    let seconds = take.samples.len() as f32 / take.channels as f32 / take.rate as f32;
    assert!(seconds >= held - 0.05, "{seconds} s of {held} s: {said:?}");
    assert!(
        take.samples[..64].iter().any(|s| s.abs() > 0.1),
        "its first block is silent"
    );
}

#[test]
fn a_capture_goes_on_when_a_card_that_does_not_start_is_refused() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("capture-kept");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let capture = scratch.path("c.wav");
    let serving = Serving::start(&patch, &["--device", "null", "--capture", &capture]);
    until("it plays", || count(&patch, "played") > 9_600);
    let (ok, said) = oj(&["tell", &patch, "audio device null-unstartable"]);
    assert!(!ok && said.contains("plays on null again"), "{said}");
    let refused = count(&patch, "played");
    until("it plays on", || count(&patch, "played") > refused + 9_600);
    serving.stop(&patch);
    // What it played after the refusal was captured too, not only before.
    let (channels, heard) = wav(&capture);
    let frames = heard.len() / channels as usize;
    assert!(
        frames as u64 > refused + 9_600,
        "{frames} <= {refused} + 9600"
    );
    let tail = &heard[heard.len() - 4_800 * channels as usize..];
    assert!(tail.iter().any(|s| s.abs() > 0.4), "the end is silent");
}

#[test]
fn a_capture_that_cannot_be_written_as_the_card_changes_is_said() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("capture-lost");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let capture = scratch.path("away/c.wav");
    std::fs::create_dir_all(scratch.path("away")).unwrap();
    let serving = Serving::start(&patch, &["--device", "null", "--capture", &capture]);
    std::thread::sleep(Duration::from_millis(200));
    std::fs::remove_dir_all(scratch.path("away")).unwrap();
    let (ok, said) = oj(&["tell", &patch, "audio latency 20", "--listen", "0.3"]);
    assert!(ok, "it plays on: {said}");
    assert!(
        said.contains("problem the sound device: ") && said.contains("c.wav"),
        "{said}"
    );
    serving.stop(&patch);
}

#[test]
fn a_capture_that_cannot_be_written_never_gives_way_to_the_default() {
    let scratch = Scratch::new("capture-strict");
    let patch = scratch.write("p.oj", "node out audio.out\n");
    let capture = scratch.path("no/such/folder/c.wav");
    let (ok, said) = oj(&[
        "serve",
        &patch,
        "--device",
        "null",
        "--capture",
        &capture,
        "--or-default",
    ]);
    assert!(!ok && said.contains("--capture"), "{said}");
}

#[test]
fn an_input_only_service_gives_way_to_no_input_with_or_default() {
    let scratch = Scratch::new("input-only");
    let patch = scratch.write(
        "p.oj",
        "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--input", "no such input", "--or-default"]);
    let (ok, said) = oj(&["tell", &patch, "audio"]);
    assert!(ok && said.contains("hears no input"), "{said}");
    serving.stop(&patch);
}

#[test]
fn a_device_lost_and_back_tells_every_client_the_audio_changed() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("losing");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null-losing"]);
    let (ok, said) = oj(&["tell", &patch, "audio", "--listen", "3"]);
    assert!(ok, "{said}");
    assert!(said.contains("audio changed"), "{said}");
    serving.stop(&patch);
}

/// A client of a served patch: its lines come on a channel, so that a test
/// waits for them for a while only.
fn client(
    patch: &str,
) -> (
    std::sync::mpsc::Receiver<String>,
    Box<dyn std::io::Write + Send>,
) {
    use std::io::BufRead;
    // The engine's socket file is there a moment before it listens: a
    // connection refused in that moment is asked again, for a second.
    let asked = Instant::now();
    let (read, write) = loop {
        match oj::serve::connect(Path::new(patch)) {
            Ok(both) => break both,
            Err(_) if asked.elapsed() < Duration::from_secs(1) => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(why) => panic!("{why}"),
        }
    };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in read.lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    (rx, write)
}

/// The next line said to a client in answer to what it asked: what the
/// engine says to everyone unasked (an underrun, a change of audio) is
/// passed over, as it may come between any two answers.
fn answer(heard: &std::sync::mpsc::Receiver<String>) -> String {
    loop {
        let line = heard
            .recv_timeout(Duration::from_secs(6))
            .expect("an answer");
        if !(line.starts_with("underrun ") || line == "audio changed") {
            return line;
        }
    }
}

#[test]
fn a_slow_listing_holds_up_no_request_and_is_given_up_in_time() {
    use std::io::Write;
    let _quiet = quiet::beside();
    let scratch = Scratch::new("slow-listing");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    // A song of many notes, for a listing longer than may wait (below).
    // Written before the service starts, so that no `song reloaded` is
    // said to anyone while it waits.
    let notes = 1100;
    let mut song = String::from("node song song ppq=960\nnode m midi len=3840\n");
    for n in 0..notes {
        song.push_str(&format!("node m.n{n} note of=\"m\" at=0 key=40\n"));
    }
    scratch.write("p.oj.song", &song);
    let serving = Serving::start_testing(&patch, &["--device", "null"], "slow");
    let (heard, mut write) = client(&patch);
    let asked = Instant::now();
    writeln!(write, "devices").unwrap();
    writeln!(write, "set osc.freq 330").unwrap();
    write.flush().unwrap();
    // What came after `devices` is done at once, though its answer waits.
    loop {
        let (ok, now) = oj(&["tell", &patch, "patch"]);
        if ok && (now.contains("osc.freq 330") || now.contains("freq=330")) {
            break;
        }
        assert!(
            asked.elapsed() < Duration::from_secs(1),
            "the set waited: {now}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let next = || answer(&heard);
    let why = next();
    assert!(why.contains("within 3 seconds"), "{why}");
    assert!(asked.elapsed() < Duration::from_secs(5));
    assert_eq!(next(), "refused");
    // The set's answer comes after, in order: what it did, then `ok`.
    let mut after = vec![next()];
    while after.last().map(String::as_str) != Some("ok") {
        after.push(next());
    }
    assert!(
        after.iter().any(|l| l.contains("osc.freq 330")),
        "{after:?}"
    );

    // A client said too much while it waits: the listing is given up at
    // once.
    let (heard, mut write) = client(&patch);
    let asked = Instant::now();
    writeln!(write, "devices").unwrap();
    for _ in 0..600 {
        writeln!(write, "audio").unwrap();
    }
    write.flush().unwrap();
    let next = || answer(&heard);
    let why = next();
    assert!(why.contains("too much"), "{why}");
    assert!(asked.elapsed() < Duration::from_secs(2));
    assert_eq!(next(), "refused");
    assert!(next().starts_with("audio device="));
    // So is it for one answer of more lines than may wait, said at once:
    // the listing is given up first, and the answer said whole after.
    let (heard, mut write) = client(&patch);
    let asked = Instant::now();
    writeln!(write, "devices").unwrap();
    writeln!(write, "song").unwrap();
    write.flush().unwrap();
    let next = || answer(&heard);
    let why = next();
    assert!(why.contains("too much"), "{why}");
    assert!(asked.elapsed() < Duration::from_secs(2));
    assert_eq!(next(), "refused");
    let listed = (0..notes + 3).map(|_| next()).collect::<Vec<_>>();
    assert!(
        listed.iter().take(notes + 2).all(|l| l.starts_with("at ")),
        "{:?}",
        &listed[..3]
    );
    assert_eq!(listed.last().map(String::as_str), Some("ok"));
    // The first listing is still under way, the sound system hanging: the
    // second shared it, and no second thread asks the sound system.
    #[cfg(target_os = "linux")]
    {
        let tasks = std::fs::read_dir(format!("/proc/{}/task", serving.0.id())).unwrap();
        let listing = tasks
            .filter_map(|task| std::fs::read_to_string(task.ok()?.path().join("comm")).ok())
            .filter(|name| name.trim() == "oj devices")
            .count();
        assert_eq!(listing, 1, "threads listing the devices");
    }
    serving.stop(&patch);
}

#[test]
fn a_stop_while_a_listing_waits_is_answered_before_the_service_ends() {
    use std::io::Write;
    let _quiet = quiet::beside();
    let scratch = Scratch::new("stop-listing");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start_testing(&patch, &["--device", "null"], "slow");
    let (heard, mut write) = client(&patch);
    writeln!(write, "devices").unwrap();
    writeln!(write, "stop").unwrap();
    write.flush().unwrap();
    let mut said = Vec::new();
    while let Ok(line) = heard.recv_timeout(Duration::from_secs(6)) {
        if !line.starts_with("underrun ") {
            said.push(line);
        }
    }
    // The listing is refused at once, then the stop is answered.
    assert!(
        said.first()
            .is_some_and(|l| l.contains("the service stops")),
        "{said:?}"
    );
    assert_eq!(said.get(1).map(String::as_str), Some("refused"), "{said:?}");
    assert!(said.iter().skip(2).any(|l| l == "ok"), "{said:?}");
    drop(serving);
}

#[test]
fn moving_between_cards_loses_no_block_of_the_patch() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("no-block-lost");
    let patch = scratch.write(
        "p.oj",
        "node osc audio.sine freq=220 level=0.5\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    std::thread::sleep(Duration::from_millis(200));
    let (heard, mut write) = client(&patch);
    use std::io::Write;
    for n in 0..30 {
        writeln!(write, "audio latency {}", if n % 2 == 0 { 20 } else { 40 }).unwrap();
    }
    write.flush().unwrap();
    let mut oks = 0;
    while oks < 30 {
        let line = heard
            .recv_timeout(Duration::from_secs(10))
            .expect("answers");
        oks += usize::from(line == "ok");
        assert_ne!(line, "refused");
    }
    std::thread::sleep(Duration::from_millis(300));
    let (ok, said) = oj(&["tell", &patch, "time"]);
    assert!(ok, "{said}");
    let line = said.lines().find(|l| l.starts_with("time ")).expect(&said);
    let words: Vec<f64> = line
        .split_whitespace()
        .skip(1)
        .map(|w| w.parse().unwrap())
        .collect();
    let (heard, made) = (words[0], words[1]);
    let ahead = count(&patch, "ahead") as f64;
    // The patch is as far ahead of the card as its ring holds, no more.
    assert!(
        made - heard <= ahead + 1_024.0,
        "made {made}, heard {heard}, ahead {ahead}"
    );
    serving.stop(&patch);
}

#[test]
fn a_cropped_sample_plays_the_slice_of_the_whole_one_between_its_start_and_end() {
    let scratch = Scratch::new("crop");
    with_cue(&scratch);
    // A second of stereo noise, kept beside the patch as the bytes it names.
    let input = noise(48_000, 2);
    let file = scratch.path("noise.wav");
    oj::wav::write(Path::new(&file), &input, 2, 48_000).unwrap();
    let bytes = std::fs::read(&file).unwrap();
    let hash = oj::hash::hex(&oj::hash::of(&bytes));
    let patch = scratch.path("p.oj");
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(Path::new(&format!("{patch}.blobs")).join(&hash), &bytes).unwrap();
    // Both played from the cue at 0.1 s (frame 4800).
    let render = |crop: &str| -> Vec<f32> {
        scratch.write(
            "p.oj",
            &format!(
                "node go test.cue at=0.1\nnode play audio.sample sample=blob:{hash} {crop}\nnode out audio.out\n\
                 wire go.cue -> play.play\nwire play.audio -> out.audio\n"
            ),
        );
        let out = scratch.path("out.wav");
        let (ok, said) = oj(&["render", &patch, "--seconds", "1.5", "--out", &out]);
        assert!(ok, "{said}");
        let (channels, heard) = wav(&out);
        assert_eq!(channels, 2);
        heard
    };
    let whole = render("");
    let cut = render("start=0.25 end=0.5");
    // The whole one plays the file from the cue, sample for sample.
    assert_eq!(&whole[2 * 4_800..2 * 52_800], &input[..]);
    // The cropped one plays frames 12000 to 24000 of it from the cue: the
    // same samples the whole one plays from 0.25 s after the cue.
    assert_eq!(&cut[2 * 4_800..2 * 16_800], &whole[2 * 16_800..2 * 28_800]);
    // Nothing before the cue, and nothing after the end.
    assert!(cut[..2 * 4_800].iter().all(|s| *s == 0.0));
    assert!(cut[2 * 16_800..].iter().all(|s| *s == 0.0));
    // The defaults are the whole sample; an end at the start plays nothing.
    assert_eq!(render("start=0 end=1"), whole);
    assert!(render("start=0.5 end=0.5").iter().all(|s| *s == 0.0));
}

/// Write the kind `id` from its description and code into the scratch.
fn with_kind(scratch: &Scratch, id: &str, kind: (&str, &str)) {
    scratch.write(&format!("kinds/{id}/kind.oj"), kind.0);
    scratch.write(&format!("kinds/{id}/kind.rs"), kind.1);
    scratch.write(&format!("kinds/{id}/README.md"), "A test kind.\n");
}

/// Keep `input` as two-channel bytes beside `p.oj` and give their hash.
fn kept(scratch: &Scratch, input: &[f32]) -> String {
    let file = scratch.path("noise.wav");
    oj::wav::write(Path::new(&file), input, 2, 48_000).unwrap();
    let bytes = std::fs::read(&file).unwrap();
    let hash = oj::hash::hex(&oj::hash::of(&bytes));
    let patch = scratch.path("p.oj");
    std::fs::create_dir_all(format!("{patch}.blobs")).unwrap();
    std::fs::write(Path::new(&format!("{patch}.blobs")).join(&hash), &bytes).unwrap();
    hash
}

/// Render `p.oj` for a second and a half, two channels.
fn render_kept(scratch: &Scratch, text: &str) -> Vec<f32> {
    scratch.write("p.oj", text);
    let out = scratch.path("out.wav");
    let (ok, said) = oj(&[
        "render",
        &scratch.path("p.oj"),
        "--seconds",
        "1.5",
        "--out",
        &out,
    ]);
    assert!(ok, "{said}");
    let (channels, heard) = wav(&out);
    assert_eq!(channels, 2);
    heard
}

#[test]
fn a_sample_triggered_before_its_bytes_come_plays_its_crop_when_they_do() {
    let scratch = Scratch::new("crop-late");
    with_cue(&scratch);
    // The bytes of `a`, given once from `at` seconds: a file that comes late.
    with_kind(
        &scratch,
        "test.late",
        (
            "kind test.late\nin a value bytes\nin at value default=0.2 min=0 max=100\nout bytes value bytes\n",
            "pub struct State { t: f32, sent: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
             if s.sent == 0 && s.t >= p.value(IN_AT) {\n        let from = p.bytes(IN_A);\n        \
             p.new_bytes(OUT_BYTES, from.len()).copy_from_slice(from);\n        s.sent = 1;\n    }\n    \
             s.t += p.seconds();\n}\n",
        ),
    );
    let input = noise(48_000, 2);
    let hash = kept(&scratch, &input);
    // Triggered at 0.1 s; the bytes come at 0.2 s.
    let cut = render_kept(
        &scratch,
        &format!(
            "node go test.cue at=0.1\nnode late test.late a=blob:{hash} at=0.2\n\
             node play audio.sample start=0.25 end=0.5\nnode out audio.out\n\
             wire go.cue -> play.play\nwire late.bytes -> play.sample\nwire play.audio -> out.audio\n"
        ),
    );
    let from = cut.iter().position(|s| *s != 0.0).expect("it plays") / 2;
    assert!(from >= 9_600, "plays from frame {from}, before its bytes");
    // When the bytes come it plays frames 12000 to 24000 of them, then
    // nothing.
    assert_eq!(
        &cut[2 * from..2 * (from + 12_000)],
        &input[2 * 12_000..2 * 24_000]
    );
    assert!(cut[2 * (from + 12_000)..].iter().all(|s| *s == 0.0));
}

#[test]
fn a_sample_whose_end_moves_before_where_it_plays_stops_at_once() {
    let scratch = Scratch::new("crop-shorten");
    with_cue(&scratch);
    // A value that is `low` until `at` seconds, then `high`.
    with_kind(
        &scratch,
        "test.step",
        (
            "kind test.step\nin low value default=0\nin high value default=1\nin at value default=0.5\nout value value\n",
            "pub struct State { t: f32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
             let v = if s.t < p.value(IN_AT) { p.value(IN_LOW) } else { p.value(IN_HIGH) };\n    \
             p.set(OUT_VALUE, v);\n    s.t += p.seconds();\n}\n",
        ),
    );
    let input = noise(48_000, 2);
    let hash = kept(&scratch, &input);
    // Played from 0.1 s; at 0.3 s, near frame 9600 of the file, the end
    // moves to frame 4800.
    let cut = render_kept(
        &scratch,
        &format!(
            "node go test.cue at=0.1\nnode end test.step low=1 high=0.1 at=0.3\n\
             node play audio.sample sample=blob:{hash}\nnode out audio.out\n\
             wire go.cue -> play.play\nwire end.value -> play.end\nwire play.audio -> out.audio\n"
        ),
    );
    let stop = cut[2 * 4_800..]
        .iter()
        .position(|s| *s == 0.0)
        .expect("it stops")
        / 2
        + 4_800;
    assert!(stop >= 14_400, "stops at frame {stop}");
    // Sample for sample until the block the end moves in, and not one frame
    // of it past the end.
    assert_eq!(&cut[2 * 4_800..2 * stop], &input[..2 * (stop - 4_800)]);
    assert_eq!(stop % 64, 0, "stops at frame {stop}, inside a block");
    assert!(cut[2 * stop..].iter().all(|s| *s == 0.0));
}

/// What `audio` says of the route of `node`, by name: none when it has no
/// route line.
fn route(patch: &str, node: &str) -> Option<std::collections::HashMap<String, String>> {
    let (ok, said) = oj(&["tell", patch, "audio"]);
    assert!(ok, "{said}");
    let head = format!("route {node} ");
    said.lines()
        .any(|l| l.starts_with(&head))
        .then(|| fields(&said, &head))
}

/// Wait until the route of `node` is in `state`.
fn route_is(patch: &str, node: &str, state: &str) {
    until(&format!("{node} is {state}"), || {
        route(patch, node).is_some_and(|r| r["state"] == state)
    });
}

const TWO_OUTS: &str = "node mix audio.sine freq=250 level=0.5\nnode main audio.out\n\
    node beep audio.sine freq=1000 level=0.5\nnode click audio.out\n\
    wire mix.audio -> main.audio\nwire beep.audio -> click.audio\n";

#[test]
fn a_node_routed_to_a_device_of_its_own_leaves_the_main_output_as_it_was() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("route");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let capture = scratch.path("main.wav");
    let routes = scratch.path("routes");
    let serving = Serving::start_with(
        &patch,
        &["--device", "null", "--latency", "80", "--capture", &capture],
        "1",
        &[("OJ_ROUTES", &routes)],
    );
    // A device is named as the engine lists it, and nothing else is played
    // on. Nobody has asked for the devices yet: the engine lists them itself.
    for wrong in ["/dev/snd/pcmC0D0p", "null-441", "hw:0,0", "../routes"] {
        let (ok, said) = oj(&["tell", &patch, &format!("audio route click {wrong}")]);
        assert!(
            !ok && said.contains("is not an output the engine listed"),
            "{wrong}: {said}"
        );
    }
    let (ok, said) = oj(&["tell", &patch, "audio route beep null-44100"]);
    assert!(
        !ok && said.contains("beep is not an audio.out node"),
        "{said}"
    );
    assert!(route(&patch, "click").is_none());

    // Routed: the click plays on a device of its own, at its own rate.
    let (ok, said) = oj(&["tell", &patch, "audio route click \"null-44100\""]);
    assert!(
        ok && said.contains("route click device=\"null-44100\" state="),
        "{said}"
    );
    route_is(&patch, "click", "playing");
    let routed_at = heard_frame(&patch);
    std::thread::sleep(Duration::from_millis(1500));
    let side = route(&patch, "click").unwrap();
    assert_eq!(
        (side["rate"].as_str(), side["channels"].as_str()),
        ("44100", "2")
    );
    assert_eq!(side["sounding"], "yes", "{side:?}");
    assert_eq!(side["underruns"], "0", "{side:?}");
    assert_eq!(
        (side["dropped"].as_str(), side["skipped"].as_str()),
        ("0", "0")
    );
    let latency: f64 = side["latency_ms"].parse().unwrap();
    assert!((80.0..130.0).contains(&latency), "{side:?}");
    // Written down on this computer, never in the patch.
    let kept = std::fs::read_to_string(&routes).unwrap();
    assert!(kept.starts_with("click\tnull-44100\t"), "{kept}");
    assert!(!std::fs::read_to_string(&patch)
        .unwrap()
        .contains("null-44100"));
    // The main output is untouched: no underrun, and its sound is the
    // mix alone, sample for sample, from when the route was taken.
    assert_eq!(count(&patch, "underruns"), 0, "{:?}", audio(&patch));
    serving.stop(&patch);

    let (_, heard) = wav(&capture);
    let alone = scratch.write("alone.oj", "node mix audio.sine freq=250 level=0.5\nnode main audio.out\nwire mix.audio -> main.audio\n");
    let seconds = format!("{}", heard.len() as f64 / 2.0 / 48_000.0 + 0.1);
    let rendered = scratch.path("alone.wav");
    let (ok, said) = oj(&["render", &alone, "--seconds", &seconds, "--out", &rendered]);
    assert!(ok, "{said}");
    let (mono, expected) = wav(&rendered);
    assert_eq!(mono, 1);
    // The route is taken before the side device plays: from a quarter
    // second after it played, the main output is the mix alone, on both
    // sides.
    let from = routed_at as usize + 12_000;
    assert!(heard.len() / 2 > from + 24_000, "{} samples", heard.len());
    let frames = heard.chunks(2).zip(&expected).enumerate().skip(from);
    for (n, (got, want)) in frames {
        assert!(
            (got[0] - want).abs() < 1e-6 && got[1] == got[0],
            "frame {n}: {got:?} {want}"
        );
    }
    // A render mixes every audio.out, as it always did.
    let all = scratch.path("all.wav");
    let (ok, said) = oj(&["render", &patch, "--seconds", "1", "--out", &all]);
    assert!(ok, "{said}");
    let (mono, all) = wav(&all);
    assert_eq!(mono, 1);
    assert!(tone(&all[..48_000], 1000.0) > 0.4 && tone(&all[..48_000], 250.0) > 0.4);
}

#[test]
fn a_side_device_on_another_clock_is_followed_and_one_unplugged_comes_back() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("drift");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let routes = scratch.path("routes");
    let plug = scratch.write("plugged", "");
    let env = [
        ("OJ_ROUTES", routes.as_str()),
        ("OJ_TEST_PLUG", plug.as_str()),
    ];
    let serving = Serving::start_with(&patch, &["--device", "null", "--latency", "80"], "1", &env);
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok && said.contains("output \"null-plug\" "), "{said}");

    // A card whose clock runs 0.2% fast, at twice the rate: the engine
    // learns how fast and keeps up, with no gap once it has.
    let (ok, said) = oj(&["tell", &patch, "audio route click null-96000-fast"]);
    assert!(ok, "{said}");
    route_is(&patch, "click", "playing");
    std::thread::sleep(Duration::from_secs(6));
    let before = route(&patch, "click").unwrap();
    std::thread::sleep(Duration::from_secs(3));
    let after = route(&patch, "click").unwrap();
    let drift: f64 = after["drift_ppm"].parse().unwrap();
    assert!((1500.0..2500.0).contains(&drift), "{after:?}");
    assert_eq!(before["underruns"], after["underruns"], "{after:?}");
    assert_eq!(
        (after["dropped"].as_str(), after["skipped"].as_str()),
        ("0", "0")
    );
    assert_eq!(after["rate"], "96000");

    // Another node on a card that is unplugged: it is silent, said once,
    // and plays again when the card is back. The main output plays on.
    let (ok, said) = oj(&["tell", &patch, "audio route main null-plug"]);
    assert!(ok, "{said}");
    route_is(&patch, "main", "playing");
    let underruns = count(&patch, "underruns");
    let (heard, mut tell) = client(&patch);
    std::fs::remove_file(&plug).unwrap();
    let lost = Instant::now();
    let mut said = Vec::new();
    while lost.elapsed() < Duration::from_secs(4)
        && !said.iter().any(|l: &String| l.contains("was lost"))
    {
        if let Ok(line) = heard.recv_timeout(Duration::from_millis(100)) {
            said.push(line);
        }
    }
    assert!(
        said.iter()
            .any(|l| l.starts_with("problem the sound device \"null-plug\" was lost")),
        "{said:?}"
    );
    route_is(&patch, "main", "away");
    // The other side device and the main output are not held up by it.
    assert_eq!(route(&patch, "click").unwrap()["state"], "playing");
    std::fs::write(&plug, "").unwrap();
    route_is(&patch, "main", "playing");
    assert_eq!(count(&patch, "underruns"), underruns, "{:?}", audio(&patch));
    drop(tell.flush());

    // Kept on this computer: served again, the routes are taken up again.
    serving.stop(&patch);
    let serving = Serving::start_with(&patch, &["--device", "null", "--latency", "80"], "1", &env);
    route_is(&patch, "click", "playing");
    route_is(&patch, "main", "playing");
    // Back on the main output, and forgotten.
    let (ok, said) = oj(&["tell", &patch, "audio route click"]);
    assert!(ok && !said.contains("route click "), "{said}");
    let (ok, said) = oj(&["tell", &patch, "audio route main"]);
    assert!(ok, "{said}");
    until("the routes are forgotten", || {
        std::fs::read_to_string(&routes).is_ok_and(|text| text.is_empty())
    });
    serving.stop(&patch);
}

#[test]
fn a_service_starts_without_its_card_and_plays_on_it_once_it_is_plugged_in() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("no-card");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let plug = scratch.path("plugged");
    let env = [("OJ_TEST_PLUG", plug.as_str())];
    let chosen = ["--device", "null-plug", "--or-default"];
    let serving = Serving::start_with(&patch, &chosen, "1", &env);
    // Built for a sound card, it plays on this computer's meanwhile, if any.
    if cfg!(not(feature = "cpal")) {
        let (_, said) = oj(&["tell", &patch, "audio"]);
        assert!(said.contains("device=\"No sound card\""), "{said}");
        let (heard, _tell) = client(&patch);
        let said = heard.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(
            said,
            "problem No sound card found. Plug one in and it plays."
        );
        // The patch runs, and a latency chosen now is for the card to come.
        let (ok, said) = oj(&["tell", &patch, "audio latency 12"]);
        assert!(ok && said.contains("asked_ms=12.0"), "{said}");
        let before = count(&patch, "played");
        until("the patch runs", || count(&patch, "played") > before);
    }
    std::fs::write(&plug, "").unwrap();
    until("it plays on the card", || {
        oj(&["tell", &patch, "audio"])
            .1
            .contains("device=\"null-plug\"")
    });
    // Nobody who comes now is told of a card that is missing.
    let (heard, _tell) = client(&patch);
    let said = heard.recv_timeout(Duration::from_millis(300));
    assert!(
        !said.as_ref().is_ok_and(|l| l.starts_with("problem")),
        "{said:?}"
    );
    serving.stop(&patch);
}

#[test]
fn a_card_that_was_left_while_it_was_away_is_said_to_be_back_and_nothing_goes_back_by_itself() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("left-card");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let plug = scratch.write("plugged", "");
    let env = [("OJ_TEST_PLUG", plug.as_str())];
    let serving = Serving::start_with(&patch, &["--device", "null-plug"], "1", &env);
    let audio = || oj(&["tell", &patch, "audio"]).1;
    std::fs::remove_file(&plug).unwrap();
    until_within(30, "the card is lost", || audio().contains("away=yes"));
    let (ok, said) = oj(&["tell", &patch, "audio device null"]);
    assert!(ok && !said.contains(" back="), "{said}");
    let (heard, _tell) = client(&patch);
    std::fs::write(&plug, "").unwrap();
    until_within(30, "it is said to be back", || {
        audio().contains(" back=\"null-plug\"")
    });
    assert!(audio().contains("device=\"null\""), "{}", audio());
    let changed = |line: String| line == "audio changed";
    assert!(heard.try_iter().any(changed), "clients are told");
    // Gone again, there is nothing to go back to.
    std::fs::remove_file(&plug).unwrap();
    until_within(30, "it is not said any more", || {
        !audio().contains(" back=")
    });
    std::fs::write(&plug, "").unwrap();
    until_within(30, "it is back", || audio().contains(" back="));
    let (ok, said) = oj(&["tell", &patch, "audio device null-plug"]);
    assert!(
        ok && said.contains("device=\"null-plug\"") && !said.contains(" back="),
        "{said}"
    );
    serving.stop(&patch);
}

#[test]
fn what_the_sound_costs_is_said_by_kind_and_goes_on_over_an_edit() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("cost");
    let patch = scratch.write(
        "p.oj",
        "node saw audio.saw\nnode out audio.out\nwire saw.audio -> out.audio\n",
    );
    let serving = Serving::start(&patch, &["--device", "null"]);
    let tell = |line: &str| oj(&["tell", &patch, line]);
    assert!(!tell("cost").0, "nothing is counted yet");
    assert!(tell("cost on").0);
    until_within(30, "it is counted", || {
        tell("cost").1.contains("cost block ")
    });
    let said = tell("cost").1;
    assert!(said.contains("cost of audio.saw nodes=1 "), "{said}");
    assert!(!said.contains("audio.sine"), "{said}");
    // An effect that is a patch is said with what is in it.
    let edit = "node wide audio.flanger";
    assert!(tell(edit).0);
    assert!(tell("unwire out.audio").0);
    assert!(tell("wire saw.audio -> wide.audio").0);
    assert!(tell("wire wide.audio -> out.audio").0);
    until_within(30, "the new node is counted too", || {
        tell("cost")
            .1
            .contains("cost of audio.flanger/audio.chorus nodes=1 ")
    });
    let (ok, said) = tell("cost off");
    assert!(ok && said.contains("cost of audio.saw nodes=1 "), "{said}");
    assert!(!tell("cost").0, "nothing is counted any more");
    serving.stop(&patch);
}

#[test]
fn a_node_routed_to_the_main_device_is_never_heard_on_the_next_one() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("route-main");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let folder = scratch.path("");
    let env = [
        ("OJ_ROUTES", scratch.path("routes")),
        ("OJ_TEST_CAPTURES", folder.clone()),
    ];
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let serving = Serving::start_with(&patch, &["--device", "null", "--latency", "80"], "1", &env);
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    // The click is routed to the device the main output plays on: it is
    // heard in the main mix there.
    let (ok, said) = oj(&["tell", &patch, "audio route click null"]);
    assert!(ok && said.contains("state=main"), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    // The main output moves on: the click stays with its device, and the
    // next one never hears it, not in the ring it starts with either.
    let (ok, said) = oj(&["tell", &patch, "audio device null-48000-slow"]);
    assert!(ok, "{said}");
    route_is(&patch, "click", "playing");
    std::thread::sleep(Duration::from_millis(500));
    serving.stop(&patch);
    let (_, heard) = wav(&format!("{folder}/null-48000-slow.wav"));
    let left: Vec<f32> = heard.iter().step_by(2).copied().collect();
    assert!(left.len() > 24_000, "{} frames", left.len());
    let first = &left[..24_000];
    assert!(
        tone(first, 250.0) > 0.2,
        "the mix plays: {}",
        tone(first, 250.0)
    );
    assert!(
        tone(first, 1000.0) < 0.002,
        "the click was heard on the next device: {}",
        tone(first, 1000.0)
    );
}

#[test]
fn what_the_headphones_hear_never_reaches_the_main_output() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("cue");
    let set = TWO_OUTS.replace("node click audio.out", "node click audio.cue");
    let patch = scratch.write("p.oj", &set);
    let folder = scratch.path("");
    let capture = scratch.path("main.wav");
    let env = [
        ("OJ_ROUTES", scratch.path("routes")),
        ("OJ_TEST_CAPTURES", folder.clone()),
        ("OJ_TEST_PLUG", scratch.path("plug")),
    ];
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    std::fs::write(scratch.path("plug"), "").unwrap();
    let played = ["--device", "null", "--latency", "80", "--capture", &capture];
    let serving = Serving::start_with(&patch, &played, "1", &env);
    let pause = || std::thread::sleep(Duration::from_millis(400));
    // With no output of its own, and with the one the main sound plays on.
    pause();
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    let (ok, said) = oj(&["tell", &patch, "audio route click null"]);
    assert!(ok && said.contains("state=main"), "{said}");
    pause();
    // On an output that is there, that goes, and after it is let go.
    let (ok, said) = oj(&["tell", &patch, "audio route click null-plug"]);
    assert!(ok, "{said}");
    route_is(&patch, "click", "playing");
    std::fs::remove_file(scratch.path("plug")).unwrap();
    route_is(&patch, "click", "away");
    pause();
    let (ok, said) = oj(&["tell", &patch, "audio route click null-44100"]);
    assert!(ok, "{said}");
    route_is(&patch, "click", "playing");
    std::thread::sleep(Duration::from_millis(800));
    let (ok, said) = oj(&["tell", &patch, "audio route click"]);
    assert!(ok, "{said}");
    pause();
    serving.stop(&patch);
    let side = |samples: &[f32]| samples.iter().step_by(2).copied().collect::<Vec<f32>>();
    let (_, main) = wav(&capture);
    let main = side(&main);
    assert!(tone(&main[..24_000], 250.0) > 0.2, "the mix plays");
    for (at, part) in main.as_chunks::<4_800>().0.iter().enumerate() {
        let heard = tone(part, 1000.0);
        assert!(heard < 0.002, "the cue in the room at {at}: {heard}");
    }
    let (_, phones) = wav(&format!("{folder}/null-44100.wav"));
    let phones = side(&phones);
    // At 44.1 kHz, where `tone` counts in 48 kHz.
    let cue = 1000.0 * 48_000.0 / 44_100.0;
    let middle = &phones[phones.len() / 3..][..phones.len() / 3];
    assert!(tone(middle, cue) > 0.2, "{}", tone(middle, cue));

    // Nor is it in a render, whose sound it does not widen.
    let out = scratch.path("render.wav");
    let (ok, said) = oj(&["render", &patch, "--out", &out, "--seconds", "1"]);
    assert!(ok, "{said}");
    let (_, rendered) = wav(&out);
    assert!(tone(&rendered[..24_000], 1000.0) < 0.002);
}

#[test]
fn a_route_kept_on_this_computer_is_taken_up_before_the_first_ring_is_filled() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("route-start");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let capture = scratch.path("main.wav");
    let routes = scratch.path("routes");
    // Kept from an earlier run: the click on a device of its own, one
    // that is there and one that is not.
    let full = std::fs::canonicalize(&patch).unwrap();
    for device in ["null-44100", "null-plug"] {
        std::fs::write(&routes, format!("click\t{device}\t{}\n", full.display())).unwrap();
        let env = [
            ("OJ_ROUTES", routes.as_str()),
            ("OJ_TEST_PLUG", "/no/such/plug"),
        ];
        let serving = Serving::start_with(
            &patch,
            &["--device", "null", "--latency", "80", "--capture", &capture],
            "1",
            &env,
        );
        until("over half a second is played", || {
            count(&patch, "played") > 28_800
        });
        serving.stop(&patch);
        let (_, heard) = wav(&capture);
        let left: Vec<f32> = heard.iter().step_by(2).copied().collect();
        assert!(left.len() > 24_000, "{} frames", left.len());
        let first = &left[..24_000];
        assert!(tone(first, 250.0) > 0.2, "{device}: {}", tone(first, 250.0));
        assert!(
            tone(first, 1000.0) < 0.002,
            "{device}: the click was heard on the main output at the start: {}",
            tone(first, 1000.0)
        );
    }
}

#[test]
fn a_route_taken_just_before_the_service_stops_is_still_written_down() {
    let scratch = Scratch::new("route-stop");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let routes = scratch.path("routes");
    let serving = Serving::start_with(
        &patch,
        &["--device", "null"],
        "1",
        &[("OJ_ROUTES", &routes)],
    );
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    // Another engine writes the routes file meanwhile: this one's write
    // waits for its turn, and the service is stopped before it has it.
    let held = oj::turn(Path::new(&routes)).unwrap();
    let (ok, said) = oj(&["tell", &patch, "audio route click null-44100"]);
    assert!(ok, "{said}");
    let other = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        drop(held);
    });
    serving.stop(&patch);
    other.join().unwrap();
    let kept = std::fs::read_to_string(&routes).unwrap_or_default();
    assert!(kept.starts_with("click\tnull-44100\t"), "{kept:?}");
}

#[test]
fn a_route_that_could_not_be_written_down_is_written_when_asked_again() {
    let scratch = Scratch::new("route-again");
    let patch = scratch.write("p.oj", TWO_OUTS);
    // The routes file's folder is a file: nothing can be written there.
    let blocked = scratch.write("blocked", "");
    let routes = scratch.path("blocked/routes");
    let serving = Serving::start_with(
        &patch,
        &["--device", "null"],
        "1",
        &[("OJ_ROUTES", &routes)],
    );
    let (ok, said) = oj(&["tell", &patch, "devices"]);
    assert!(ok, "{said}");
    let (ok, said) = oj(&[
        "tell",
        &patch,
        "audio route click null-44100",
        "--listen",
        "0.5",
    ]);
    assert!(
        ok && said.contains("problem the routes could not be kept"),
        "{said}"
    );
    // Put right, the same route asked again is written down.
    std::fs::remove_file(&blocked).unwrap();
    let (ok, said) = oj(&["tell", &patch, "audio route click null-44100"]);
    assert!(ok, "{said}");
    until("the route is written down", || {
        std::fs::read_to_string(&routes).is_ok_and(|t| t.starts_with("click\tnull-44100\t"))
    });
    serving.stop(&patch);
}

#[test]
fn a_route_is_refused_where_nothing_is_played() {
    let scratch = Scratch::new("unplayed");
    let patch = scratch.write("p.oj", TWO_OUTS);
    let serving = Serving::start_with(&patch, &[], "1", &[("OJ_ROUTES", &scratch.path("routes"))]);
    let (ok, said) = oj(&["tell", &patch, "audio route click null"]);
    assert!(!ok && said.contains("nothing is played"), "{said}");
    serving.stop(&patch);
}

/// Making a group reads every kind there is again, those of all plugins too:
/// that is no reason to hold up what plays.
#[test]
fn a_group_is_made_while_the_sound_goes_on_however_many_kinds_there_are() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("many-kinds");
    let patch = scratch.write(
        "p.oj",
        "node a audio.sine\nnode b audio.sine\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    for n in 0..1_500 {
        let ports: String = (0..20)
            .map(|p| format!("in p{p} value default=0 min=0 max=1\n"))
            .collect();
        let dir = Path::new(&patch).with_file_name(format!("kinds/test.many{n}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("kind.oj"),
            format!("kind test.many{n}\n{ports}out audio stream\n"),
        )
        .unwrap();
    }
    let serving = Serving::start(&patch, &["--device", "null"]);
    let (ok, said) = oj(&["tell", &patch, "group group.1 g a"]);
    assert!(ok, "{said}");
    let (_, said) = oj(&["tell", &patch, "audio"]);
    let held = said.split("held_ms=").nth(1).unwrap();
    let held: f64 = held.split(' ').next().unwrap().parse().unwrap();
    assert!(held < 60.0, "held up for {held} ms");
    serving.stop(&patch);
}
