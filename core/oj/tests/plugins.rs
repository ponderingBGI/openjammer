//! Plugins as kinds, with the test plugins of `oj-plugtest`: scanning,
//! rendering to the sample, parameters, notes, state, a plugin that crashes,
//! one that is late, and a patch whose plugin is missing.
//!
//! No plugin from anyone else is needed: the tests build `oj-plughost` and
//! the test plugin library with cargo, as the CLAP host's own tests build
//! their probes.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// The plugin host and the test plugin library, built once.
fn built() -> &'static (PathBuf, PathBuf) {
    static BUILT: OnceLock<(PathBuf, PathBuf)> = OnceLock::new();
    BUILT.get_or_init(|| {
        let bin = Path::new(env!("CARGO_BIN_EXE_oj"))
            .parent()
            .unwrap()
            .to_path_buf();
        let mut cargo = Command::new(env!("CARGO"));
        cargo.args(["build", "-q", "-p", "oj-plughost", "-p", "oj-plugtest"]);
        if bin.file_name().is_some_and(|n| n == "release") {
            cargo.arg("--release");
        }
        let status = cargo
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
            .status()
            .expect("cargo runs");
        assert!(status.success(), "the plugin host and test plugins build");
        let library = match std::env::consts::OS {
            "windows" => "oj_plugtest.dll",
            "macos" => "liboj_plugtest.dylib",
            _ => "liboj_plugtest.so",
        };
        let host = bin.join(format!("oj-plughost{}", std::env::consts::EXE_SUFFIX));
        (host, bin.join(library))
    })
}

/// A scratch folder with the test plugin in a folder of its own, an index of
/// its own and its own home, removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-plugins-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("clap")).unwrap();
        std::fs::create_dir_all(dir.join("home")).unwrap();
        std::fs::copy(&built().1, dir.join("clap/oj-test.clap")).unwrap();
        Scratch(dir)
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }

    fn write(&self, name: &str, text: &str) -> String {
        std::fs::write(self.0.join(name), text).unwrap();
        self.path(name)
    }

    fn oj(&self, args: &[&str]) -> (bool, String) {
        self.oj_with(args, &[])
    }

    fn command(&self, args: &[&str], env: &[(&str, &str)]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_oj"));
        command
            .args(args)
            .env("HOME", self.0.join("home"))
            .env("OJ_STORE", "")
            .env("OJ_BLOBS", "")
            .env("OJ_PLUGINS", self.0.join("index"))
            .env("OJ_PLUGHOST", &built().0)
            .env_remove("OJ_TRUST")
            .env_remove("CLAP_PATH");
        for (key, value) in env {
            command.env(key, value);
        }
        command
    }

    fn oj_with(&self, args: &[&str], env: &[(&str, &str)]) -> (bool, String) {
        let output = self.command(args, env).output().expect("oj runs");
        let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
        text.push_str(&String::from_utf8_lossy(&output.stderr));
        (output.status.success(), text)
    }

    fn scan(&self) -> String {
        let (ok, said) = self.oj(&["plugins", "scan", "--dir", &self.path("clap")]);
        assert!(ok, "{said}");
        said
    }

    /// Render a patch and read back its samples and channels.
    fn render(&self, patch: &str, seconds: &str) -> (bool, String, Vec<f32>, usize) {
        let out = format!("{patch}.wav");
        let (ok, said) = self.oj(&[
            "render",
            patch,
            "--seconds",
            seconds,
            "--rate",
            "48000",
            "--out",
            &out,
        ]);
        let (samples, channels) = read_wav(Path::new(&out));
        (ok, said, samples, channels)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The samples of a WAV of 32-bit floats that `oj` wrote, and its channels.
fn read_wav(path: &Path) -> (Vec<f32>, usize) {
    let Ok(bytes) = std::fs::read(path) else {
        return (Vec::new(), 0);
    };
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]) as usize;
    let samples = bytes[44..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    (samples, channels)
}

const GAIN: &str = "clap.org.openjammer.test.gain";
const TONE: &str = "clap.org.openjammer.test.tone";

#[test]
fn a_scan_makes_kinds_of_plugins_and_survives_a_file_that_crashes() {
    let s = Scratch::new("scan");
    std::fs::copy(&built().1, s.0.join("clap/crash-on-scan.clap")).unwrap();
    let said = s.scan();
    for id in [GAIN, TONE, "clap.org.openjammer.test.crash"] {
        assert!(said.contains(id), "{said}");
    }
    assert!(
        said.contains("Test Tone (Openjammer), an instrument"),
        "{said}"
    );
    assert!(
        said.contains("crash-on-scan.clap: it crashed while loading (signal 6 (abort))"),
        "the crashing file is left out and the scan goes on: {said}"
    );
    assert!(
        said.contains("in 2 files probed now and 0 known already"),
        "{said}"
    );
    // The plugins are kinds like any other, with their parameters as ports.
    let manifest = std::fs::read_to_string(s.0.join("index").join(GAIN).join("kind.oj")).unwrap();
    let lines: Vec<&str> = manifest.lines().filter(|l| !l.starts_with('#')).collect();
    assert_eq!(
        lines,
        [
            "kind clap.org.openjammer.test.gain",
            "in  audio stream formats=2",
            "in  state value bytes",
            "in  gain value default=1 min=0 max=2",
            "out audio stream formats=2 fail=bypass",
        ]
    );
    let tone = std::fs::read_to_string(s.0.join("index").join(TONE).join("kind.oj")).unwrap();
    assert!(tone.contains("in  notes event note\n"), "{tone}");
    assert!(
        tone.contains("out audio stream formats=1 fail=zero\n"),
        "{tone}"
    );
    let (ok, kinds) = s.oj(&["kinds", "--json"]);
    assert!(ok, "{kinds}");
    assert!(
        kinds.contains("\"plugin\":{\"format\":\"clap\",\"id\":\"org.openjammer.test.tone\",\"name\":\"Test Tone\",\"vendor\":\"Openjammer\",\"instrument\":true,\"installed\":true}"),
        "{kinds}"
    );
    // A second scan probes nothing that did not change, the crashing file
    // included; a file that changes is probed again.
    let again = s.scan();
    assert!(
        again.contains("in 0 files probed now and 2 known already"),
        "{again}"
    );
    assert!(again.contains("left out"), "{again}");
    std::fs::remove_file(s.0.join("clap/crash-on-scan.clap")).unwrap();
    std::fs::copy(&built().1, s.0.join("clap/oj-test.clap")).unwrap();
    let file = std::fs::File::options()
        .append(true)
        .open(s.0.join("clap/oj-test.clap"))
        .unwrap();
    file.set_modified(std::time::SystemTime::now() + Duration::from_secs(5))
        .unwrap();
    let changed = s.scan();
    assert!(
        changed.contains("in 1 files probed now and 0 known already"),
        "{changed}"
    );
    assert!(!changed.contains("left out"), "{changed}");
}

#[test]
fn an_effect_renders_to_the_sample() {
    let s = Scratch::new("effect");
    s.scan();
    let dry = s.write(
        "dry.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let wet = s.write(
        "wet.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.5\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let (ok, said, dry, _) = s.render(&dry, "1");
    assert!(ok, "{said}");
    let (ok, said, wet, channels) = s.render(&wet, "1");
    assert!(ok, "{said}");
    assert!(
        said.contains("runs as native code in a host process of its own"),
        "{said}"
    );
    // The plugin is stereo: the mono sine is widened, and both sides are
    // exactly half of it.
    assert_eq!(channels, 2);
    assert_eq!(wet.len(), dry.len() * 2);
    for (frame, x) in dry.iter().enumerate() {
        assert_eq!(wet[frame * 2], x * 0.5, "frame {frame}");
        assert_eq!(wet[frame * 2 + 1], x * 0.5, "frame {frame}");
    }
    assert!(dry.iter().any(|x| x.abs() > 0.4));
    // The patch keeps the plugin's manifest beside it, without the file.
    let kept = s.0.join("wet.oj.plugins").join(GAIN);
    assert!(kept.join("kind.oj").is_file());
    let plugin = std::fs::read_to_string(kept.join("plugin")).unwrap();
    assert!(plugin.contains("id org.openjammer.test.gain\n"), "{plugin}");
    assert!(!plugin.contains("file "), "{plugin}");
}

#[test]
fn a_wired_parameter_reaches_the_plugin_on_the_frame_of_its_block() {
    let s = Scratch::new("automation");
    s.scan();
    // The same sweep of a gain, once in the plugin and once in the shipped
    // audio.gain, which applies a value from the first frame of its block.
    let body = |gain: &str| {
        format!(
            "node osc audio.sine freq=440\nnode lfo ctl.lfo rate=3\nnode to ctl.scale low=0 high=2\n\
             node g {gain}\nnode out audio.out\nwire lfo.value -> to.value\n\
             wire to.value -> g.gain\nwire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        )
    };
    let native = s.write("native.oj", &body("audio.gain"));
    let plugged = s.write("plugged.oj", &body(GAIN));
    let (ok, said, native, _) = s.render(&native, "1");
    assert!(ok, "{said}");
    let (ok, said, plugged, channels) = s.render(&plugged, "1");
    assert!(ok, "{said}");
    assert_eq!(channels, 2);
    let left: Vec<f32> = plugged.iter().step_by(2).copied().collect();
    assert_eq!(left.len(), native.len());
    let differs = left.iter().zip(&native).position(|(a, b)| a != b);
    assert_eq!(
        differs, None,
        "the plugin and audio.gain part at that frame"
    );
    // The gain did move, and changed only from one block of 64 frames to
    // the next: within a block, the output is the dry sine times one number.
    let dry = s.write(
        "dry.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let (ok, said, dry, _) = s.render(&dry, "1");
    assert!(ok, "{said}");
    let gain_of = |block: usize| -> Vec<f32> {
        (block * 64..block * 64 + 64)
            .filter(|&i| dry[i].abs() > 0.05)
            .map(|i| left[i] / dry[i])
            .collect()
    };
    for block in [10, 100, 400] {
        let gains = gain_of(block);
        assert!(
            gains.iter().all(|g| (g - gains[0]).abs() < 1e-5),
            "block {block}: {gains:?}"
        );
    }
    assert!((gain_of(10)[0] - gain_of(100)[0]).abs() > 0.05);
}

/// What `org.openjammer.test.tone` plays for key 69 from frame 0: the same
/// arithmetic as the plugin, in the same order.
fn tone(level: f64, velocity: f64, square: bool, frames: usize) -> Vec<f32> {
    let step = 440.0 / 48_000.0;
    let mut phase = 0.0f64;
    (0..frames)
        .map(|_| {
            let shaped = match square {
                true if phase < 0.5 => 1.0,
                true => -1.0,
                false => 4.0 * (phase - 0.5f64).abs() - 1.0,
            };
            phase += step;
            if phase >= 1.0 {
                phase -= 1.0;
            }
            (level * velocity * shaped) as f32
        })
        .collect()
}

/// A patch that plays key 69 for a quarter of a second, every half second.
fn melody(state: &str) -> String {
    format!(
        "node beat ctl.pulse rate=4\nnode seq note.steps s1=69 s2=-1 length=2 velocity=0.8\n\
         node s {TONE} level=0.5{state}\nnode out audio.out\n\
         wire beat.tick -> seq.step\nwire seq.notes -> s.notes\nwire s.audio -> out.audio\n"
    )
}

#[test]
fn notes_reach_an_instrument_on_their_frames() {
    let s = Scratch::new("notes");
    s.scan();
    let patch = s.write("melody.oj", &melody(""));
    let (ok, said, got, channels) = s.render(&patch, "1");
    assert!(ok, "{said}");
    assert_eq!((channels, got.len()), (1, 48_000));
    // A note-on at frames 0 and 24000, a note-off at 12000 and 36000.
    let velocity = ((0.8f32 * 65535.0 + 0.5) as u32) as f64 / 65535.0;
    let note = tone(0.5, velocity, false, 12_000);
    assert_eq!(&got[..12_000], &note[..], "the first note");
    assert!(got[12_000..24_000].iter().all(|x| *x == 0.0), "the rest");
    assert_eq!(
        &got[24_000..36_000],
        &note[..],
        "the second note starts anew"
    );
    assert!(got[36_000..].iter().all(|x| *x == 0.0));
}

#[test]
fn state_is_a_blob_that_restores_and_saves() {
    let s = Scratch::new("state");
    s.scan();
    // A state no parameter reaches: the square shape, and notes played.
    let state = s.write("square.state", "ojtest1 value=0.5 shape=1 played=7");
    let patch = s.write("melody.oj", &melody(""));
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "s.state"]);
    assert!(ok, "{said}");
    let (ok, said, got, _) = s.render(&patch, "1");
    assert!(ok, "{said}");
    let velocity = ((0.8f32 * 65535.0 + 0.5) as u32) as f64 / 65535.0;
    assert_eq!(&got[..12_000], &tone(0.5, velocity, true, 12_000)[..]);
    // A served patch saves what the plugin holds now as a blob beside it,
    // with an op that can be undone.
    let mut served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    std::thread::sleep(Duration::from_millis(600));
    let said = served.tell(&["save", "s"]);
    assert!(said.contains("undo set s.state blob:"), "{said}");
    served.stop();
    let text = std::fs::read_to_string(&patch).unwrap();
    let last = text.lines().last().unwrap();
    let hash = last
        .split("blob:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap();
    let saved = std::fs::read_to_string(s.0.join("melody.oj.blobs").join(hash)).unwrap();
    assert!(
        saved.starts_with("ojtest1 value=0.5 shape=1 played="),
        "{saved}"
    );
    let played: u64 = saved.rsplit('=').next().unwrap().parse().unwrap();
    assert!(
        played > 7,
        "it counted on from the state it was given: {saved}"
    );
    // The saved state renders as the one it came from.
    let (ok, said, again, _) = s.render(&patch, "1");
    assert!(ok, "{said}");
    assert_eq!(again, got);
}

#[test]
fn a_plugin_that_crashes_stops_its_node_and_the_rest_plays_on() {
    let s = Scratch::new("crash");
    s.scan();
    // The instrument crashes on its tenth block. The saw beside it plays on.
    let patch = s.write(
        "crash.oj",
        "node saw audio.saw freq=110 level=0.2\nnode c clap.org.openjammer.test.crash after=10\n\
         node m audio.mix\nnode out audio.out\nnode quiet audio.sine freq=440 level=0\n\
         wire quiet.audio -> c.audio\nwire c.audio -> m.a\nwire saw.audio -> m.b\n\
         wire m.audio -> out.audio\n",
    );
    let (ok, said, got, _) = s.render(&patch, "1");
    assert!(
        !ok,
        "a stopped node fails the render, as a failed kind does"
    );
    assert!(
        said.contains("node 'c' stopped: its plugin host ended (signal 6 (abort))"),
        "{said}"
    );
    assert_eq!(got.len(), 48_000, "the whole second was rendered");
    let late = &got[got.len() - 4800..];
    assert!(
        late.iter().any(|x| x.abs() > 0.1),
        "the saw plays to the end"
    );
}

#[test]
fn a_patch_whose_plugin_is_missing_keeps_its_wires_values_and_state() {
    let s = Scratch::new("missing");
    s.scan();
    let patch = s.write(
        "wet.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.25\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let state = s.write("g.state", "ojtest1 value=0.25 shape=0 played=0");
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "g.state"]);
    assert!(ok, "{said}");
    let before = std::fs::read_to_string(&patch).unwrap();
    // On a computer without the plugin: an index that is empty.
    let elsewhere = [("OJ_PLUGINS", s.path("empty"))];
    let elsewhere: Vec<(&str, &str)> = elsewhere.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let (ok, said) = s.oj_with(&["check", &patch], &elsewhere);
    assert!(ok, "the stub compiles with its wires: {said}");
    let (ok, said) = s.oj_with(&["kinds", &patch], &elsewhere);
    assert!(
        ok && said.contains("(plugin missing here: Test Gain (Openjammer))"),
        "{said}"
    );
    let out = s.path("stub.wav");
    let (ok, said) = s.oj_with(
        &["render", &patch, "--seconds", "0.1", "--out", &out],
        &elsewhere,
    );
    assert!(ok, "a missing plugin is a note, not a failure: {said}");
    assert!(said.contains("Missing: Test Gain (Openjammer)"), "{said}");
    // An effect lets the sound through, widened to what its output gives.
    let (stub, channels) = read_wav(Path::new(&out));
    assert_eq!(channels, 2);
    assert!(
        stub.iter().any(|x| x.abs() > 0.4),
        "the dry sine, at full level"
    );
    // A value can still be set, and the file keeps what it held.
    let (ok, said) = s.oj_with(&["op", &patch, "set", "g.gain", "0.75"], &elsewhere);
    assert!(ok, "{said}");
    let after = std::fs::read_to_string(&patch).unwrap();
    assert_eq!(after, format!("{before}set g.gain 0.75\n"));
    // Back where the plugin is, it plays with the same values.
    let (ok, said, wet, _) = s.render(&patch, "0.1");
    assert!(ok, "{said}");
    assert!(wet.iter().all(|x| x.abs() <= 0.5 * 0.75 + 1e-6));
    assert!(wet.iter().any(|x| x.abs() > 0.3));
}

/// An `oj serve` with plugins that is ended when the test is.
struct Serving<'a> {
    child: Child,
    patch: String,
    scratch: &'a Scratch,
}

impl<'a> Serving<'a> {
    fn start(scratch: &'a Scratch, patch: &str, more: &[&str]) -> Serving<'a> {
        let mut args = vec!["serve", patch, "--device", "null"];
        args.extend_from_slice(more);
        let child = scratch
            .command(&args, &[("OJ_PLUGIN_DEADLINE_MS", "1000")])
            .stdout(Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let sock = format!("{patch}.sock");
        let started = Instant::now();
        while !Path::new(&sock).exists() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        Serving {
            child,
            patch: patch.to_string(),
            scratch,
        }
    }

    fn tell(&self, line: &[&str]) -> String {
        let mut args = vec!["tell", self.patch.as_str()];
        args.extend_from_slice(line);
        self.scratch.oj(&args).1
    }

    /// Ask until the answer holds `word`.
    fn wait_for(&self, ask: &str, word: &str, patience: Duration) -> String {
        let began = Instant::now();
        loop {
            let said = self.tell(&[ask]);
            if said.contains(word) {
                return said;
            }
            assert!(began.elapsed() < patience, "never '{word}': {said}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn stop(&mut self) {
        self.tell(&["stop"]);
        let began = Instant::now();
        while self.child.try_wait().unwrap().is_none() {
            assert!(began.elapsed().as_secs() < 30, "the engine did not stop");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Serving<'_> {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn a_served_plugin_plays_stops_when_its_host_is_killed_and_restarts() {
    let s = Scratch::new("serve");
    s.scan();
    let patch = s.write(
        "live.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.5\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let capture = s.path("live.wav");
    let mut served = Serving::start(&s, &patch, &["--capture", &capture]);
    let said = served.wait_for("plugins", "running", Duration::from_secs(20));
    let pid: u32 = said
        .split_whitespace()
        .find_map(|w| w.strip_prefix("pid="))
        .and_then(|p| p.parse().ok())
        .expect("the host's process");
    assert!(pid > 0, "{said}");
    // A value set from a client reaches the plugin.
    let said = served.tell(&["set", "g.gain", "0.25"]);
    assert!(said.contains("undo set g.gain 0.5"), "{said}");
    // Killing the host stops the node, and only it: time goes on.
    let killed = Command::new("kill").args(["-9", &pid.to_string()]).status();
    assert!(killed.is_ok_and(|s| s.success()));
    let said = served.wait_for("plugins", "stopped", Duration::from_secs(10));
    assert!(
        said.contains("its plugin host ended (signal 9 (killed))"),
        "{said}"
    );
    let before = served.tell(&["time"]);
    std::thread::sleep(Duration::from_millis(300));
    let after = served.tell(&["time"]);
    assert_ne!(before, after, "the engine plays on");
    // Restart brings it back, with the values the patch gives it.
    let said = served.tell(&["restart", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    let said = served.wait_for("plugins", "running", Duration::from_secs(20));
    assert!(!said.contains(&format!("pid={pid} ")), "a new host: {said}");
    std::thread::sleep(Duration::from_millis(300));
    served.stop();
    let (heard, channels) = read_wav(Path::new(&capture));
    assert_eq!(channels, 2);
    let quarter = heard.iter().filter(|x| x.abs() > 0.1).count();
    assert!(quarter > 1000, "the plugin was heard");
    // While it was stopped the effect let the sine through untouched (0.5),
    // and with the plugin it is never louder than that.
    assert!(heard.iter().all(|x| x.abs() <= 0.5 + 1e-6));
    assert!(
        heard.iter().any(|x| x.abs() > 0.45),
        "the sine went through while stopped"
    );
}

#[test]
fn a_late_plugin_is_let_go_for_its_block_and_counted() {
    let s = Scratch::new("late");
    s.scan();
    let patch = s.write(
        "slow.oj",
        "node osc audio.sine freq=440\nnode w clap.org.openjammer.test.slow delay=20\n\
         node out audio.out\nwire osc.audio -> w.audio\nwire w.audio -> out.audio\n",
    );
    let child = s
        .command(&["serve", &patch], &[("OJ_PLUGIN_DEADLINE_MS", "2")])
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut served = Serving {
        child,
        patch: patch.clone(),
        scratch: &s,
    };
    let sock = format!("{patch}.sock");
    let began = Instant::now();
    while !Path::new(&sock).exists() {
        assert!(began.elapsed().as_secs() < 60);
        std::thread::sleep(Duration::from_millis(20));
    }
    let said = served.wait_for("plugins", "late=", Duration::from_secs(20));
    std::thread::sleep(Duration::from_millis(500));
    let said2 = served.tell(&["plugins"]);
    let late = |text: &str| -> u64 {
        text.split_whitespace()
            .find_map(|w| w.strip_prefix("late="))
            .and_then(|n| n.parse().ok())
            .unwrap_or(0)
    };
    assert!(late(&said2) > 10, "{said}\n{said2}");
    assert!(
        said2.contains("running"),
        "a late plugin is not stopped: {said2}"
    );
    served.stop();
}

const DELAY: &str = "clap.org.openjammer.test.delay";

/// A sine of 240 Hz through the delay plugin, which plays it 100 frames (half
/// a cycle) late, mixed with the same sine straight from the oscillator.
/// Lined up, the two add to twice the sine; a hundred frames apart, they
/// cancel.
fn beside_a_delay() -> String {
    format!(
        "node osc audio.sine freq=240 level=0.25\nnode d {DELAY}\nnode m audio.mix\nnode out audio.out\n\
         wire osc.audio -> d.audio\nwire d.audio -> m.a\nwire osc.audio -> m.b\nwire m.audio -> out.audio\n"
    )
}

#[test]
fn a_plugin_that_reports_latency_has_the_paths_beside_it_lined_up() {
    let s = Scratch::new("latency");
    s.scan();
    let dry = s.write(
        "dry.oj",
        "node osc audio.sine freq=240 level=0.25\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let (ok, said, dry, _) = s.render(&dry, "0.5");
    assert!(ok, "{said}");
    let patch = s.write("lined.oj", &beside_a_delay());
    let (ok, said, got, channels) = s.render(&patch, "0.5");
    assert!(ok, "{said}");
    assert!(
        said.contains("comes out 100 frames late"),
        "the render says how late: {said}"
    );
    // The render runs 100 frames longer and leaves them out at its start,
    // so the file lines up with the patch's own time, to the sample.
    assert_eq!((channels, got.len()), (1, dry.len()));
    let differs = got.iter().zip(&dry).position(|(g, d)| *g != d + d);
    assert_eq!(differs, None, "the mix is twice the dry sine");
    assert!(got.iter().any(|x| x.abs() > 0.49));
}

#[test]
fn a_served_patch_lines_up_a_plugin_latency_too() {
    let s = Scratch::new("latency-live");
    s.scan();
    let patch = s.write("lined.oj", &beside_a_delay());
    let capture = s.path("lined.wav");
    let mut served = Serving::start(&s, &patch, &["--capture", &capture]);
    let said = served.wait_for("plugins", "running", Duration::from_secs(20));
    assert!(said.contains("latency=100"), "{said}");
    assert!(said.contains("latency 100"), "{said}");
    std::thread::sleep(Duration::from_millis(500));
    served.stop();
    let (heard, _) = read_wav(Path::new(&capture));
    assert!(heard.len() > 4800, "{}", heard.len());
    // Out of step by half a cycle the two would cancel; in step they make
    // twice the sine, all the way through: below the knee of the output's
    // soft clip, every cycle of 200 frames peaks at 0.5.
    let tail = &heard[heard.len() / 2..];
    for window in tail.chunks(200) {
        let peak = window.iter().fold(0f32, |m, x| m.max(x.abs()));
        assert!(
            window.len() < 200 || peak > 0.49,
            "a cycle peaked at {peak}"
        );
    }
}
