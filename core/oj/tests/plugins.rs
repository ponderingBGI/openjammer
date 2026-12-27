//! Plugins as kinds, with the test plugins of `oj-plugtest`: scanning,
//! rendering to the sample, parameters, notes, state, a plugin that crashes,
//! one that is late, and a patch whose plugin is missing.
//!
//! No plugin from anyone else is needed: the tests build `oj-plughost` and
//! the test plugin library with cargo, as the CLAP host's own tests build
//! their probes.

mod quiet;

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

    fn write_kind(&self, kind: &str, ports: &str, code: &str) {
        std::fs::create_dir_all(self.0.join("kinds").join(kind)).unwrap();
        self.write(&format!("kinds/{kind}/kind.oj"), ports);
        self.write(&format!("kinds/{kind}/kind.rs"), code);
        self.write(&format!("kinds/{kind}/README.md"), "A test kind.\n");
    }

    /// Hold the turn at every file changed here so far, as another writer
    /// would, until what this gives is dropped. The locks are in the home of
    /// the engine under test, which is not the home of the test itself.
    fn hold_turns(&self) -> Vec<std::fs::File> {
        let locks = self.0.join("home/.cache/openjammer/locks");
        let held: Vec<_> = (std::fs::read_dir(locks).unwrap())
            .map(|entry| {
                let file = std::fs::File::options()
                    .write(true)
                    .open(entry.unwrap().path());
                let file = file.unwrap();
                file.lock().unwrap();
                file
            })
            .collect();
        assert!(!held.is_empty(), "nothing was changed here yet");
        held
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
            .env("OJ_INSTALLED", self.0.join("installed"))
            .env("OJ_PLUGHOST", &built().0)
            .env_remove("OJ_TRUST")
            .env_remove("CLAP_PATH")
            .env_remove("OJ_CLAP_DIRS")
            .env_remove("OJ_PLUGIN_HOMES")
            .env_remove("XDG_CONFIG_HOME")
            // Editors are stubs without a display; a test that wants a
            // window names one.
            .env_remove("DISPLAY");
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

    /// Leave `kind` in the index as it was made before plugins were told of
    /// the bar and the meter, to be read anew by the next scan.
    fn read_as_before(&self, kind: &str) {
        let index = self.0.join("index");
        let manifest = index.join(kind).join("kind.oj");
        let text = std::fs::read_to_string(&manifest).unwrap();
        let since = [
            "song_bar ",
            "song_bar_start ",
            "song_per_bar ",
            "song_unit ",
        ];
        let old: String = (text.split_inclusive('\n'))
            .filter(|line| {
                !since
                    .iter()
                    .any(|port| line.get(4..).is_some_and(|l| l.starts_with(port)))
            })
            .collect();
        assert_eq!(text.lines().count(), old.lines().count() + since.len());
        std::fs::write(&manifest, old).unwrap();
        let files = index.join("files");
        let known = std::fs::read_to_string(&files).unwrap();
        std::fs::write(&files, known.replace("ok\t", "ok\tbefore-")).unwrap();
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

/// How a process that aborted is said to have ended: by its signal on Unix,
/// by its exit code elsewhere.
#[cfg(unix)]
const ABORTED: &str = " (signal 6 (abort))";
#[cfg(not(unix))]
const ABORTED: &str = " (";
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
        said.contains(&format!(
            "crash-on-scan.clap: it crashed while loading{ABORTED}"
        )),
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
            "in  ramp value default=0 min=0 max=1",
            "in  song_playing value default=0 min=0 max=1 from=ctl.transport.playing",
            "in  song_position value default=0 unit=beats from=ctl.transport.position",
            "in  song_bpm value default=0 min=0 max=999 unit=BPM from=ctl.transport.bpm",
            "in  song_bar value default=1 from=ctl.transport.bar_number",
            "in  song_bar_start value default=0 unit=beats from=ctl.transport.bar_start",
            "in  song_per_bar value default=4 min=1 max=64 from=ctl.transport.per_bar",
            "in  song_unit value default=4 min=1 max=64 from=ctl.transport.unit",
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
        kinds.contains("\"plugin\":{\"format\":\"clap\",\"id\":\"org.openjammer.test.tone\",\"name\":\"Test Tone\",\"vendor\":\"Openjammer\",\"instrument\":true,\"installed\":true,\"features\":[\"instrument\",\"synthesizer\",\"mono\"]}"),
        "{kinds}"
    );
    // A plugin is the computer's, not shipped with `oj`.
    let tone_line = kinds
        .lines()
        .find(|l| l.contains("\"plugin\":{\"format\":\"clap\",\"id\":\"org.openjammer.test.tone\""))
        .unwrap();
    assert!(!tone_line.contains("\"shipped\""), "{tone_line}");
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

/// Whether the index holds the kind `id`.
fn indexed(s: &Scratch, id: &str) -> bool {
    s.0.join("index").join(id).join("plugin").is_file()
}

#[test]
fn installing_a_plugin_tries_it_first_and_replaces_only_when_told() {
    let s = Scratch::new("install");
    let own = s.0.join("own");
    let dirs = own.display().to_string();
    let env = [("OJ_CLAP_DIRS", dirs.as_str())];
    let from = s.path("clap/oj-test.clap");
    let to = own.join("oj-test.clap");
    let listed = || -> Vec<_> {
        let entries = std::fs::read_dir(&own).into_iter().flatten().flatten();
        entries.map(|e| e.file_name()).collect()
    };

    let (ok, said) = s.oj_with(&["plugins", "install", &from, "--show", "--json"], &env);
    assert!(ok && said.contains("\"there\":\"none\""), "{said}");
    assert!(!own.exists(), "--show writes nothing");

    let (ok, said) = s.oj_with(&["plugins", "install", &from, "--json"], &env);
    assert!(ok && said.contains("\"clap.org.openjammer."), "{said}");
    assert_eq!(std::fs::read(&to).unwrap(), std::fs::read(&from).unwrap());
    assert_eq!(listed(), ["oj-test.clap"], "nothing else is left there");
    let (ok, said) = s.oj_with(&["plugins", "scan"], &env);
    assert!(ok && said.contains("clap.org.openjammer."), "{said}");

    // The same one again is no change.
    let (ok, said) = s.oj_with(&["plugins", "install", &from, "--json"], &env);
    assert!(ok && said.contains("\"there\":\"same\""), "{said}");

    // One that does not load never takes the place of one that does.
    std::fs::create_dir_all(s.0.join("bad")).unwrap();
    let bad = s.write("bad/oj-test.clap", "no plugin");
    let (ok, said) = s.oj_with(&["plugins", "install", &bad], &env);
    assert!(!ok && said.contains("--replace"), "{said}");
    let (ok, _) = s.oj_with(&["plugins", "install", &bad, "--replace"], &env);
    assert!(!ok);
    assert_eq!(std::fs::read(&to).unwrap(), std::fs::read(&from).unwrap());
    assert_eq!(listed(), ["oj-test.clap"]);

    // Another version is replaced when told so.
    std::fs::write(&to, "an older one").unwrap();
    let (ok, said) = s.oj_with(&["plugins", "install", &from, "--replace"], &env);
    assert!(ok, "{said}");
    assert_eq!(std::fs::read(&to).unwrap(), std::fs::read(&from).unwrap());
    assert_eq!(listed(), ["oj-test.clap"]);

    // One for another system is refused before anyone is asked about it.
    let (other, first): (_, &[u8]) = match cfg!(windows) {
        true => ("Linux", b"\x7fELF"),
        false => ("Windows", b"MZ\0\0"),
    };
    std::fs::write(&bad, first).unwrap();
    let (ok, said) = s.oj_with(&["plugins", "install", &bad, "--show"], &env);
    assert!(!ok && said.contains(&format!("made for {other}")), "{said}");

    let text = s.write("notes.txt", "no plugin");
    let (ok, said) = s.oj_with(&["plugins", "install", &text], &env);
    assert!(!ok && said.contains("no plugin"), "{said}");
}

#[test]
fn only_what_was_installed_from_here_is_taken_out_and_the_last_takes_its_sounds() {
    let s = Scratch::new("remove");
    let own = s.0.join("own");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::create_dir_all(s.0.join("sounds")).unwrap();
    s.write("sounds/pad.wav", "");
    let env = [("OJ_CLAP_DIRS", own.to_str().unwrap())];
    let oj = |args: &[&str]| s.oj_with(&[&["plugins"], args].concat(), &env);
    let from = s.path("clap/oj-test.clap");
    let twin = s.path("twin.clap");
    std::fs::copy(&from, &twin).unwrap();
    let mine = s.path("own/mine.clap");
    std::fs::copy(&from, &mine).unwrap();
    let sounds = s.path("sounds");
    for plugin in [&from, &twin] {
        let (ok, said) = oj(&["install", plugin, "--with", &sounds, "--in", "Twins"]);
        assert!(ok, "{said}");
    }
    // The person's own, and the same one installed over it, are not listed.
    let (ok, said) = oj(&["install", &{
        std::fs::create_dir_all(s.0.join("again")).unwrap();
        std::fs::copy(&from, s.0.join("again/mine.clap")).unwrap();
        s.path("again/mine.clap")
    }]);
    assert!(ok, "{said}");
    let (_, listed) = oj(&["installed", "--json"]);
    assert!(listed.contains("oj-test.clap") && listed.contains("twin.clap"));
    assert_eq!(listed.matches("\"in\":\"Twins\"").count(), 2);
    assert!(listed.contains("\"clap.org.openjammer.") && !listed.contains("mine.clap"));
    let (ok, said) = oj(&["remove", &mine]);
    assert!(!ok && said.contains("not installed from here"), "{said}");
    assert!(Path::new(&mine).exists());

    let (ok, said) = oj(&["remove", &s.path("own/oj-test.clap")]);
    assert!(ok, "{said}");
    assert!(!own.join("oj-test.clap").exists());
    assert!(Path::new(&sounds).exists(), "the other one has them still");
    // What the person saved in there keeps the folder.
    let kept = std::fs::read(s.0.join("installed")).unwrap();
    let saved = s.write("sounds/own.wav", "");
    let long_ago = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1);
    let file = std::fs::File::options().append(true).open(&saved).unwrap();
    file.set_modified(long_ago).unwrap();
    let (ok, said) = oj(&["remove", &s.path("own/twin.clap")]);
    assert!(ok, "{said}");
    assert!(Path::new(&saved).exists());
    std::fs::remove_file(&saved).unwrap();
    std::fs::copy(&twin, own.join("twin.clap")).unwrap();
    std::fs::write(s.0.join("installed"), kept).unwrap();
    let (ok, said) = oj(&["remove", &s.path("own/twin.clap")]);
    assert!(ok, "{said}");
    assert!(!Path::new(&sounds).exists());
    let left: Vec<_> = (std::fs::read_dir(&own).unwrap().flatten())
        .map(|e| e.file_name())
        .collect();
    assert_eq!(left, ["mine.clap"]);

    // Nor is it lost when the plugin is renewed after it was saved.
    std::fs::create_dir_all(&sounds).unwrap();
    let (ok, said) = oj(&["install", &twin, "--with", &sounds]);
    assert!(ok, "{said}");
    let saved = s.write("sounds/own.wav", "");
    let newer = [std::fs::read(&twin).unwrap(), vec![0]].concat();
    std::fs::write(&twin, newer).unwrap();
    let (ok, said) = oj(&["install", &twin, "--replace"]);
    assert!(ok, "{said}");
    let (ok, said) = oj(&["remove", &s.path("own/twin.clap")]);
    assert!(ok, "{said}");
    assert!(Path::new(&saved).exists());

    // One that its maker's installer replaced since is the person's.
    let (ok, said) = oj(&["install", &twin]);
    assert!(ok, "{said}");
    s.write("own/twin.clap", "a newer one");
    let (ok, said) = oj(&["remove", &s.path("own/twin.clap")]);
    assert!(!ok && said.contains("changed since"), "{said}");
    assert!(own.join("twin.clap").exists());
    assert_eq!(oj(&["installed", "--json"]).1.trim(), "[]");
    std::fs::remove_file(own.join("twin.clap")).unwrap();
    std::fs::write(&twin, std::fs::read(&from).unwrap()).unwrap();

    // The person's own needs the sounds then, whatever else came with them,
    // also when it is replaced from here.
    for again in [false, true] {
        for plugin in [&from, &twin] {
            let (ok, said) = oj(&["install", plugin, "--with", &sounds]);
            assert!(ok, "{said}");
        }
        s.write("own/twin.clap", "a newer one");
        let (ok, said) = match again {
            false => oj(&["remove", &s.path("own/twin.clap")]),
            true => oj(&["install", &twin, "--replace"]),
        };
        assert_eq!(ok, again, "{said}");
        let (ok, said) = oj(&["remove", &s.path("own/oj-test.clap")]);
        assert!(ok, "{said}");
        assert!(Path::new(&sounds).exists());
        std::fs::remove_file(own.join("twin.clap")).unwrap();
    }

    // Two at once are both in the list.
    std::thread::scope(|all| {
        for plugin in [&from, &twin] {
            all.spawn(|| assert!(oj(&["install", plugin]).0));
        }
    });
    let (_, listed) = oj(&["installed", "--json"]);
    assert!(
        listed.contains("oj-test.clap") && listed.contains("twin.clap"),
        "{listed}"
    );

    // A line that names no full path is another place in another folder.
    let named = s.path("own/twin.clap");
    let hash = std::fs::read_to_string(s.0.join("installed")).unwrap();
    let hash = hash.split('\t').next().unwrap();
    s.write("installed", &format!("{hash}\t{named}\t\tsounds\t\n"));
    assert_eq!(oj(&["installed", "--json"]).1.trim(), "[]");
    let (ok, _) = oj(&["remove", &named]);
    assert!(!ok && Path::new(&named).exists());
}

#[cfg(not(target_os = "macos"))]
#[test]
fn a_folder_named_as_a_clap_is_one_that_holds_it() {
    let s = Scratch::new("install-folder");
    std::fs::create_dir_all(s.0.join("new/Test.clap")).unwrap();
    std::fs::copy(&built().1, s.0.join("new/Test.clap/Test.clap")).unwrap();
    let own = s.path("own");
    let env = [("OJ_CLAP_DIRS", own.as_str())];
    let (ok, said) = s.oj_with(&["plugins", "install", &s.path("new/Test.clap")], &env);
    assert!(ok && said.contains("clap.org.openjammer."), "{said}");
    let (ok, said) = s.oj_with(&["plugins", "scan"], &env);
    assert!(ok && said.contains("clap.org.openjammer."), "{said}");
}

#[test]
fn installing_in_the_locked_mode_loads_and_writes_nothing() {
    let s = Scratch::new("install-locked");
    let own = s.path("own");
    let env = [("OJ_CLAP_DIRS", own.as_str()), ("OJ_TRUST", "locked")];
    let (ok, said) = s.oj_with(&["plugins", "install", &s.path("clap/oj-test.clap")], &env);
    assert!(!ok && said.contains("locked"), "{said}");
    assert!(!Path::new(&own).exists());
}

#[test]
fn a_scan_that_cannot_read_a_folder_keeps_the_kinds_it_did_not_see() {
    let s = Scratch::new("unread");
    s.scan();
    assert!(indexed(&s, GAIN));
    // A folder named that is a file, not a folder: nothing can be read.
    let not = s.write("not-a-folder", "");
    let (ok, said) = s.oj(&["plugins", "scan", "--dir", &not]);
    assert!(ok, "{said}");
    assert!(said.contains("could not read"), "{said}");
    assert!(indexed(&s, GAIN), "the kind is kept: {said}");
    // A folder that can be read and holds nothing does forget them.
    std::fs::create_dir_all(s.0.join("none")).unwrap();
    let (ok, said) = s.oj(&["plugins", "scan", "--dir", &s.path("none")]);
    assert!(ok, "{said}");
    assert!(!indexed(&s, GAIN), "{said}");
}

#[test]
fn a_scan_in_the_locked_mode_loads_no_plugin() {
    let s = Scratch::new("scan-locked");
    let (ok, said) = s.oj_with(
        &["plugins", "scan", "--dir", &s.path("clap")],
        &[("OJ_TRUST", "locked")],
    );
    assert!(!ok && said.contains("the trust mode is locked"), "{said}");
    assert!(!indexed(&s, GAIN));
}

#[test]
fn a_host_that_cannot_start_leaves_no_plugin_out() {
    let s = Scratch::new("no-host");
    let (ok, said) = s.oj_with(
        &["plugins", "scan", "--dir", &s.path("clap")],
        &[("OJ_PLUGHOST", &s.path("no-such-host"))],
    );
    assert!(!ok && said.contains("cannot start"), "{said}");
    // With the host back, the file is probed and not left out.
    let said = s.scan();
    assert!(said.contains("in 1 files probed now"), "{said}");
    assert!(!said.contains("left out"), "{said}");
    assert!(indexed(&s, GAIN));
}

#[test]
fn a_host_its_helper_cannot_run_leaves_no_plugin_out() {
    let s = Scratch::new("host-not-run");
    // There, but not a program: the helper that confines the host cannot
    // become it, and says so rather than look like a plugin that crashed.
    let host = s.write("not-a-program", "no");
    let (ok, said) = s.oj_with(
        &["plugins", "scan", "--dir", &s.path("clap")],
        &[("OJ_PLUGHOST", host.as_str())],
    );
    assert!(
        !ok && said.contains("the plugin host: cannot run"),
        "{said}"
    );
    let said = s.scan();
    assert!(said.contains("in 1 files probed now"), "{said}");
    assert!(!said.contains("left out"), "{said}");
    assert!(indexed(&s, GAIN));
}

#[test]
fn a_helper_a_plugin_leaves_behind_does_not_hold_up_a_scan() {
    let s = Scratch::new("helper");
    std::fs::rename(
        s.0.join("clap/oj-test.clap"),
        s.0.join("clap/helper-on-scan.clap"),
    )
    .unwrap();
    let began = Instant::now();
    let said = s.scan();
    assert!(
        began.elapsed() < Duration::from_secs(20),
        "the scan waited for the helper: {said}"
    );
    assert!(indexed(&s, GAIN), "what the probe said is read: {said}");
    // The helper was there to wait for: a `sleep` with the fixture's length.
    #[cfg(target_os = "linux")]
    {
        // `oj_plugtest::HELPER_SLEEP`.
        let wanted = "sleep\x0030.017\0";
        let helpers: Vec<u32> = std::fs::read_dir("/proc")
            .unwrap()
            .flatten()
            .filter(|e| {
                std::fs::read(e.path().join("cmdline")).is_ok_and(|c| c == wanted.as_bytes())
            })
            .filter_map(|e| e.file_name().to_string_lossy().parse().ok())
            .collect();
        assert!(!helpers.is_empty(), "the fixture started no helper");
        for pid in helpers {
            let _ = Command::new("kill").arg(pid.to_string()).status();
        }
    }
}

#[test]
fn a_plugin_in_two_files_is_found_in_the_other_when_one_goes() {
    let s = Scratch::new("twice");
    // The first file in order wins the plugins both hold.
    std::fs::copy(&built().1, s.0.join("clap/a-first.clap")).unwrap();
    s.scan();
    let plugin = || std::fs::read_to_string(s.0.join("index").join(GAIN).join("plugin")).unwrap();
    assert!(plugin().contains("a-first.clap"), "{}", plugin());
    // The file that won goes: the other one holds the same plugins.
    std::fs::remove_file(s.0.join("clap/a-first.clap")).unwrap();
    let said = s.scan();
    assert!(indexed(&s, GAIN), "{said}");
    assert!(plugin().contains("oj-test.clap"), "{}", plugin());
}

#[test]
fn a_plugin_a_new_file_took_over_goes_back_when_that_file_goes() {
    let s = Scratch::new("taken-over");
    let plugin = || std::fs::read_to_string(s.0.join("index").join(GAIN).join("plugin")).unwrap();
    s.scan();
    assert!(plugin().contains("oj-test.clap"), "{}", plugin());
    // A file earlier in order comes, and takes the plugin over.
    std::fs::copy(&built().1, s.0.join("clap/a-first.clap")).unwrap();
    s.scan();
    assert!(plugin().contains("a-first.clap"), "{}", plugin());
    // It goes: the plugin is the first file's again, which is still there.
    std::fs::remove_file(s.0.join("clap/a-first.clap")).unwrap();
    s.scan();
    assert!(plugin().contains("oj-test.clap"), "{}", plugin());
}

#[test]
fn keeping_manifests_says_when_it_cannot_and_looks_inside_kinds_made_of_a_patch() {
    let s = Scratch::new("keep");
    s.scan();
    // A kind made of a patch with the gain plugin inside.
    std::fs::create_dir_all(s.0.join("kinds/wrap")).unwrap();
    s.write(
        "kinds/wrap/kind.oj",
        "kind wrap\nin audio stream -> g.audio\nout audio stream <- g.audio\n",
    );
    s.write("kinds/wrap/patch.oj", &format!("node g {GAIN}\n"));
    s.write("kinds/wrap/README.md", "The gain plugin, wrapped.\n");
    let patch = s.write(
        "outer.oj",
        "node osc audio.sine\nnode w wrap\nnode out audio.out\n\
         wire osc.audio -> w.audio\nwire w.audio -> out.audio\n",
    );
    let (ok, said) = s.oj(&["plugins", "keep", &patch]);
    assert!(ok, "{said}");
    assert!(
        s.0.join("outer.oj.plugins")
            .join(GAIN)
            .join("kind.oj")
            .is_file(),
        "{said}"
    );
    // Where the copies cannot be written, it says so and fails.
    let other = s.write("other.oj", &format!("node g {GAIN}\n"));
    s.write("other.oj.plugins", "a file where the folder would be");
    let (ok, said) = s.oj(&["plugins", "keep", &other]);
    assert!(!ok, "{said}");
    assert!(said.contains("other.oj.plugins"), "{said}");
}

#[test]
fn a_kind_of_source_may_keep_a_file_named_plugin() {
    let s = Scratch::new("source-plugin-file");
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../kinds/audio.gain");
    let to = s.0.join("kinds/my.gain");
    std::fs::create_dir_all(&to).unwrap();
    for entry in std::fs::read_dir(&src).unwrap() {
        let entry = entry.unwrap();
        if entry.path().is_file() {
            std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
    let manifest = std::fs::read_to_string(to.join("kind.oj")).unwrap();
    std::fs::write(
        to.join("kind.oj"),
        manifest.replacen("kind audio.gain", "kind my.gain", 1),
    )
    .unwrap();
    std::fs::write(to.join("plugin"), "notes of this kind's own").unwrap();
    let patch = s.write("p.oj", "node g my.gain\n");
    let (ok, said) = s.oj(&["check", &patch]);
    assert!(ok, "{said}");
}

#[test]
fn a_plugin_whose_file_is_gone_plays_as_the_copy_the_patch_keeps() {
    let s = Scratch::new("gone");
    s.scan();
    let patch = s.write(
        "gone.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.5\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let (ok, said) = s.oj(&["plugins", "keep", &patch]);
    assert!(ok, "{said}");
    // Uninstalled, and not scanned since.
    std::fs::remove_file(s.0.join("clap/oj-test.clap")).unwrap();
    let (ok, said, got, _) = s.render(&patch, "0.1");
    assert!(ok, "the stub plays: {said}");
    assert!(said.contains("Missing: Test Gain"), "{said}");
    assert!(!said.contains("stopped"), "{said}");
    assert!(got.iter().any(|x| x.abs() > 0.1), "the sound goes through");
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
fn a_plugin_hears_where_the_song_is_with_no_wire() {
    const SONG: &str = "clap.org.openjammer.test.song";
    let s = Scratch::new("song");
    s.scan();
    // What it hears: the beat on the left, and on the right in turn the tempo,
    // the bar, where that starts, and the meter.
    let heard = |name: &str, clock: &str| {
        let patch = s.write(
            name,
            &format!("{clock}node p {SONG}\nnode out audio.out\nwire p.audio -> out.audio\n"),
        );
        let (ok, said, got, channels) = s.render(&patch, "1");
        assert!(ok, "{said}");
        assert_eq!((got.len(), channels), (96_000, 2), "{said}");
        got
    };
    let plays = heard("plays.oj", "node clock ctl.transport bpm=90\n");
    for (frame, at) in plays.as_chunks::<2>().0.iter().enumerate() {
        let beat = frame as f32 * 90.0 / 60.0 / 48_000.0;
        assert!((at[0] * 100.0 - beat).abs() < 1e-4, "frame {frame}: {at:?}");
    }
    // What is said in the block of 64 frames that `second` is in.
    let said = |got: &[f32], second: f32| -> Vec<f32> {
        let block = (second * 48_000.0) as usize / 64 * 64;
        let right = got.iter().skip(1).step_by(2).skip(block);
        right.take(5).map(|x| (x * 1000.0).round()).collect()
    };
    assert_eq!(said(&plays, 0.0), [90.0, 0.0, 0.0, 4.0, 4.0]);
    // A bar of two quarters, then one of six eighths.
    let odd = heard(
        "odd.oj",
        "node clock ctl.transport map=\"tempo 0 180; meter 0 2/4; meter 2 6/8\"\n",
    );
    assert_eq!(said(&odd, 0.6), [180.0, 0.0, 0.0, 2.0, 4.0]);
    assert_eq!(said(&odd, 0.7), [180.0, 1.0, 2.0, 6.0, 8.0]);
    let stands = heard("stands.oj", "node clock ctl.transport bpm=90 autoplay=0\n");
    assert!(stands.as_chunks::<2>().0.iter().all(|at| at[0] == 0.0));
    assert_eq!(said(&stands, 0.9), [90.0, 0.0, 0.0, 4.0, 4.0]);
    // Nothing keeps time: no tempo is made up.
    assert!(heard("none.oj", "").iter().all(|x| *x == -1.0));
    // A kind made before plugins were told of the bar hears the rest.
    s.read_as_before(SONG);
    let before = heard("before.oj", "node clock ctl.transport bpm=90\n");
    assert_eq!(said(&before, 0.9), [90.0, 0.0, 0.0, 4.0, 4.0]);
}

#[test]
fn a_plugin_that_plays_keeps_its_dials_when_a_scan_gives_its_kind_more_inputs() {
    let s = Scratch::new("read-anew");
    s.scan();
    s.read_as_before(GAIN);
    let patch = s.write(
        "p.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.25\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let (capture, clap, addons) = (s.path("p.wav"), s.path("clap"), s.path("addons"));
    let env = [
        ("OJ_CLAP_DIRS", clap.as_str()),
        ("OJ_ADDONS", addons.as_str()),
    ];
    let mut served = Serving::start_with(&s, &patch, &["--capture", &capture], &env);
    let listener = Listener::join(&patch);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    served.tell(&["addon", "add", "clap"]);
    std::thread::sleep(Duration::from_millis(300));
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(heard.iter().any(|l| l.contains(" probed=1 ")), "{heard:#?}");
    std::thread::sleep(Duration::from_millis(500));
    served.stop();
    let (samples, _) = read_wav(Path::new(&capture));
    // The sine is at 0.5: what is heard last is a quarter of that.
    let last = samples[samples.len() - 9_600..].iter();
    let level = last.fold(0.0f32, |most, x| most.max(x.abs()));
    assert!((level - 0.125).abs() < 0.002, "{level}");
}

#[test]
fn the_notes_a_plugin_makes_play_an_instrument() {
    const CHORD: &str = "clap.org.openjammer.test.chord";
    let s = Scratch::new("chord");
    s.scan();
    let manifest = std::fs::read_to_string(s.0.join("index").join(CHORD).join("kind.oj")).unwrap();
    assert!(manifest.contains("in  notes event note\n"), "{manifest}");
    assert!(manifest.ends_with("out notes event note\n"), "{manifest}");
    assert!(!manifest.contains("audio"), "{manifest}");
    // One with a sound of its own gives both.
    let synth = s.0.join("index/clap.org.openjammer.test.miditone/kind.oj");
    let synth = std::fs::read_to_string(synth).unwrap();
    assert!(synth.contains("out audio stream"), "{synth}");
    assert!(synth.ends_with("out notes event note\n"), "{synth}");
    // One key of what comes out of `lines`, whose last node is `c`.
    let heard = |name: &str, lines: &str, key: u32| {
        let patch = s.write(
            name,
            &format!(
                "node beat ctl.pulse rate=4\n\
                 node seq note.steps s1=60 s2=-1 length=2 velocity=0.8\n\
                 {lines}\nnode r note.range low={key} high={key}\n\
                 node tone audio.poly\nnode out audio.out\n\
                 wire beat.tick -> seq.step\nwire seq.notes -> c.notes\n\
                 wire c.notes -> r.notes\nwire r.notes -> tone.notes\n\
                 wire tone.audio -> out.audio\n"
            ),
        );
        let (ok, said, got, _) = s.render(&patch, "2");
        // A render says so when a plugin stopped.
        assert_eq!(ok, !lines.contains("after="), "{said}");
        got
    };
    let level = |part: &[f32]| part.iter().fold(0.0f32, |most, x| most.max(x.abs()));
    // The key itself and the third are to the sample what a kind of our own
    // makes of them; the fifth came as MIDI 1.0, whose velocity is coarser.
    for (up, off) in [(0, 0.0), (4, 0.0), (7, 0.01)] {
        let plugin = heard("chord.oj", &format!("node c {CHORD}"), 60 + up);
        let own = heard(
            "own.oj",
            &format!("node c note.range transpose={up}"),
            60 + up,
        );
        assert!(level(&own) > 0.05);
        assert_eq!(plugin.len(), own.len());
        let apart = plugin.iter().zip(&own).map(|(a, b)| (a - b).abs());
        assert!(apart.fold(0.0, f32::max) <= off, "{up} half steps up");
    }
    // Its plugin stops in the middle of the first chord: what it made ends,
    // and what is played goes on without it.
    let stops = format!("node c {CHORD} after=20");
    let third = heard("third.oj", &stops, 64);
    let (before, after) = third.split_at(third.len() / 2);
    assert!(level(before) > 0.05);
    assert!(level(after) < 1e-3, "a note hangs: {}", level(after));
    let key = heard("key.oj", &stops, 60);
    assert!(level(&key[key.len() / 2..]) > 0.05, "silent without it");
}

#[test]
fn a_plugin_that_will_not_start_is_said_and_not_played_silent() {
    let s = Scratch::new("inactive");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    // The test plugins refuse to activate above 192 kHz.
    let out = s.path("p.wav");
    let (_, said) = s.oj(&[
        "render",
        &patch,
        "--seconds",
        "0.1",
        "--rate",
        "384000",
        "--out",
        &out,
    ]);
    assert!(
        said.contains("did not open: the plugin would not start at 384000 Hz"),
        "{said}"
    );
}

#[test]
fn a_plugin_stops_processing_on_the_thread_that_processed() {
    let s = Scratch::new("threads");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    let log = s.path("threads.txt");
    let env = [
        ("OJ_TEST_THREADS", log.as_str()),
        ("OJ_PLUGINS_UNCONFINED", "1"),
    ];
    let served = Serving::start_with(&s, &patch, &[], &env);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    // Taking the node away closes its plugin in the host, which goes on.
    served.tell(&["del", "g"]);
    let since = Instant::now();
    let mut told = String::new();
    while told.is_empty() && since.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(20));
        told = std::fs::read_to_string(&log).unwrap_or_default();
    }
    assert!(!told.is_empty(), "the plugin never stopped processing");
    assert_eq!(told, "stop on the processing thread: yes\n");
}

/// The plugin hosts a process started, by pid.
#[cfg(target_os = "linux")]
fn hosts_of(parent: u32) -> Vec<u32> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir("/proc").unwrap().flatten() {
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // pid (comm) state ppid ...
        let Some((head, rest)) = stat.rsplit_once(") ") else {
            continue;
        };
        let ppid = rest.split(' ').nth(1).and_then(|p| p.parse::<u32>().ok());
        if ppid == Some(parent) && head.contains("(oj-plughost") {
            found.push(entry.file_name().to_string_lossy().parse().unwrap());
        }
    }
    found
}

#[cfg(target_os = "linux")]
#[test]
fn a_host_no_node_plays_in_ends() {
    let s = Scratch::new("host-ends");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let pid = served.child.id();
    assert_eq!(hosts_of(pid).len(), 1, "one host plays the gain");
    served.tell(&["del", "g"]);
    let since = Instant::now();
    while !hosts_of(pid).is_empty() && since.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(hosts_of(pid).is_empty(), "the host lives on with no node");
}

/// Of the thread that runs a host's blocks: whether it comes before ordinary
/// ones, and the processor time its whole process has used.
#[cfg(target_os = "linux")]
fn sound_thread(host: u32) -> (bool, Duration) {
    let fields = |path: PathBuf| -> Vec<String> {
        let stat = std::fs::read_to_string(path.join("stat")).unwrap_or_default();
        let (_, after) = stat.rsplit_once(')').unwrap_or_default();
        after.split_whitespace().map(String::from).collect()
    };
    let process = PathBuf::from(format!("/proc/{host}"));
    let tasks = std::fs::read_dir(process.join("task")).expect("the host lives");
    let sound = tasks.flatten().map(|task| task.path()).find(|task| {
        let name = std::fs::read_to_string(task.join("comm")).unwrap_or_default();
        name.starts_with("oj-plughost-aud")
    });
    let sound = fields(sound.expect("a thread runs the blocks"));
    let ticks = |at: usize| fields(process.clone())[at].parse::<u64>().unwrap();
    // 2 is SCHED_RR; a tick is a hundredth of a second.
    let used = Duration::from_millis(10 * (ticks(11) + ticks(12)));
    (sound[38] == "2", used)
}

#[cfg(target_os = "linux")]
#[test]
fn a_plugin_comes_first_and_one_that_runs_too_long_steps_down_and_lives() {
    let s = Scratch::new("first");
    s.scan();
    let patch = s.write(
        "p.oj",
        "node osc audio.sine freq=440\nnode w clap.org.openjammer.test.slow delay=0\n\
         node out audio.out\nwire osc.audio -> w.audio\nwire w.audio -> out.audio\n",
    );
    let mut served = Serving::start_with(&s, &patch, &[], &[("OJ_TEST_SPINS", "4")]);
    let said = served.wait_for("plugins", "running", Duration::from_secs(20));
    assert!(said.contains("confined=yes"), "{said}");
    if !served.tell(&["audio"]).contains("first=yes") {
        // This computer grants no priority: there is nothing to test.
        return;
    }
    let host = hosts_of(served.child.id())[0];
    // RealtimeKit takes so many requests of one user in 20 seconds, and the
    // engines of the tests beside this one ask it too. The engine asks again
    // a while after it was refused, the last time after 102 seconds.
    let comes = |first: bool| {
        let since = Instant::now();
        while sound_thread(host).0 != first {
            assert!(since.elapsed().as_secs() < 110, "first is never {first}");
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    comes(true);
    // 400 ms in each block: the kernel would end the process after 200.
    served.tell(&["set", "w.delay", "100"]);
    comes(false);
    std::thread::sleep(Duration::from_secs(1));
    served.tell(&["set", "w.delay", "0"]);
    comes(true);
    std::thread::sleep(Duration::from_secs(1));
    assert!(sound_thread(host).0, "it stays first once it is well");
    let said = served.tell(&["plugins"]);
    let same = said.contains(&format!("pid={host} "));
    assert!(same && said.contains("running"), "{said}");
    served.stop();
}

#[cfg(target_os = "linux")]
#[test]
fn a_plugin_plays_as_an_ordinary_program_where_none_may_come_first() {
    let s = Scratch::new("not-first");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    // RealtimeKit is asked with this program, which refuses all but the
    // engine's own threads, and writes down what it was asked.
    let asked = s.path("asked");
    std::fs::create_dir_all(s.0.join("bin")).unwrap();
    let busctl = s.write(
        "bin/busctl",
        &format!(
            "#!/bin/sh\necho \"$*\" >> '{asked}'\n\
             case \"$*\" in *\" ttu $PPID \"*) exit 0;; esac\nexit 1\n"
        ),
    );
    let runs = std::os::unix::fs::PermissionsExt::from_mode(0o755);
    std::fs::set_permissions(busctl, runs).unwrap();
    let path = std::env::var("PATH").unwrap_or_default();
    let path = format!("{}:{path}", s.path("bin"));
    let mut served = Serving::start_with(&s, &patch, &[], &[("PATH", &path)]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    if !Path::new(&asked).exists() {
        // The account may do so itself: nobody has to be asked.
        return;
    }
    let host = hosts_of(served.child.id())[0];
    let before = sound_thread(host).1;
    std::thread::sleep(Duration::from_secs(4));
    let (first, used) = sound_thread(host);
    assert!(!first);
    let used = used - before;
    assert!(used < Duration::from_secs(1), "it took {used:?} of 4 s");
    let asked = std::fs::read_to_string(asked).unwrap();
    let times = asked.matches(&format!(" ttu {host} ")).count();
    assert!((1..=2).contains(&times), "{asked}");
    let said = served.tell(&["plugins"]);
    assert!(said.contains("running"), "{said}");
    served.stop();
}

#[test]
fn a_time_setting_that_is_no_duration_is_left_at_its_default() {
    let s = Scratch::new("bad-times");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    let out = s.path("p.wav");
    for (name, value) in [
        ("OJ_PLUGIN_STALL_MS", "inf"),
        ("OJ_PLUGIN_DEADLINE_MS", "1e300"),
    ] {
        let (ok, said) = s.oj_with(
            &["render", &patch, "--seconds", "0.1", "--out", &out],
            &[(name, value)],
        );
        assert!(ok, "{name}={value}: {said}");
    }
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

#[test]
fn a_ramp_moves_a_parameter_over_its_block_to_the_sample() {
    let s = Scratch::new("ramp");
    s.scan();
    let body = |ramp: &str| {
        format!(
            "node osc audio.sine freq=440\nnode lfo ctl.lfo rate=3\nnode to ctl.scale low=0 high=2\n\
             node g {GAIN} ramp={ramp}\nnode out audio.out\nwire lfo.value -> to.value\n\
             wire to.value -> g.gain\nwire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        )
    };
    let dry = s.write(
        "dry.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let (ok, said, dry, _) = s.render(&dry, "1");
    assert!(ok, "{said}");
    let stepped = s.write("stepped.oj", &body("0"));
    let (ok, said, stepped, _) = s.render(&stepped, "1");
    assert!(ok, "{said}");
    let ramped = s.write("ramped.oj", &body("1"));
    let (ok, said, ramped, _) = s.render(&ramped, "1");
    assert!(ok, "{said}");
    let left = |all: &[f32]| -> Vec<f32> { all.iter().step_by(2).copied().collect() };
    let (stepped, ramped) = (left(&stepped), left(&ramped));
    assert_eq!(ramped.len(), dry.len());
    // Each block's value, from the plugin without a ramp, where it is one
    // number for the whole block: read where the sine is loudest.
    let blocks = dry.len() / 64;
    let value: Vec<f64> = (0..blocks)
        .map(|b| {
            let i = (b * 64..b * 64 + 64)
                .max_by(|x, y| dry[*x].abs().total_cmp(&dry[*y].abs()))
                .unwrap();
            stepped[i] as f64 / dry[i] as f64
        })
        .collect();
    // With the ramp, frame f of a block is a straight line from the value
    // before to the block's own, which it reaches on the block's last frame.
    let mut worst = 0.0f64;
    for b in 1..blocks {
        for f in 0..64 {
            let i = b * 64 + f;
            let want = value[b - 1] + (value[b] - value[b - 1]) * (f + 1) as f64 / 64.0;
            worst = worst.max((ramped[i] as f64 - dry[i] as f64 * want).abs());
        }
        assert_eq!(
            ramped[b * 64 + 63],
            stepped[b * 64 + 63],
            "block {b} ends on its value"
        );
    }
    assert!(worst < 1e-5, "{worst}");
    // And it does move within a block: not one number, as without it.
    let within: Vec<f32> = (100 * 64..101 * 64)
        .filter(|&i| dry[i].abs() > 0.05)
        .map(|i| ramped[i] / dry[i])
        .collect();
    assert!(
        within.windows(2).any(|w| (w[0] - w[1]).abs() > 1e-5),
        "{within:?}"
    );
}

const MANY: &str = "clap.org.openjammer.test.many";

#[test]
fn a_plugin_with_more_parameters_than_ports_reaches_the_rest_by_name() {
    let s = Scratch::new("many");
    s.scan();
    // 200 parameters: the first 128 are ports, the rest are reached by name
    // in `more`.
    let manifest = std::fs::read_to_string(s.0.join("index").join(MANY).join("kind.oj")).unwrap();
    let ports = manifest
        .lines()
        .filter(|l| l.starts_with("in  level_"))
        .count();
    assert_eq!(ports, 128, "{manifest}");
    assert!(manifest.contains("in  more value text\n"), "{manifest}");
    assert!(!manifest.contains("level_150"), "{manifest}");
    let dry = s.write(
        "dry.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let (ok, said, dry, _) = s.render(&dry, "0.1");
    assert!(ok, "{said}");
    // The plugin's gain is Level 1 times Level 150: by its port name, or
    // the name the plugin gives it, or its index.
    for more in ["level_150=0.5", "Level 150 = 0.5", "149=0.5; level_151=1"] {
        let patch = s.write(
            "many.oj",
            &format!(
                "node osc audio.sine freq=440\nnode m {MANY} more=\"{more}\"\nnode out audio.out\n\
                 wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
            ),
        );
        let (ok, said, got, _) = s.render(&patch, "0.1");
        assert!(ok, "{said}");
        let left: Vec<f32> = got.iter().step_by(2).copied().collect();
        assert_eq!(left.len(), dry.len(), "{more}: the whole render");
        let differs = left.iter().zip(&dry).position(|(g, d)| *g != d * 0.5);
        assert_eq!(differs, None, "{more}");
    }
    // A name that is no parameter is said, and the rest still plays.
    let patch = s.write(
        "typo.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY} more=\"levle_150=0.5\"\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let (ok, said, _, _) = s.render(&patch, "0.1");
    assert!(ok, "{said}");
    assert!(said.contains("has no parameter 'levle_150=0.5'"), "{said}");
    // What no port reaches is in the plugin's state too: one saved with
    // Level 150 at a quarter plays at a quarter.
    let state = s.write(
        "quarter.state",
        "ojtest1 value=1 other=0.25 shape=0 played=0",
    );
    let patch = s.write(
        "kept.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY}\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "m.state"]);
    assert!(ok, "{said}");
    let (ok, said, got, _) = s.render(&patch, "0.1");
    assert!(ok, "{said}");
    let left: Vec<f32> = got.iter().step_by(2).copied().collect();
    assert_eq!(left.len(), dry.len());
    let differs = left.iter().zip(&dry).position(|(g, d)| *g != d * 0.25);
    assert_eq!(differs, None, "the state's Level 150");
}

#[test]
fn touching_a_control_while_learning_makes_it_a_port_the_patch_keeps() {
    let s = Scratch::new("learn");
    s.scan();
    let patch = s.write(
        "learn.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY}\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let said = served.tell(&["params", "m"]);
    assert!(said.contains("param m 0 level_1 port"), "{said}");
    assert!(said.contains("param m 149 level_150 more"), "{said}");
    let said = served.tell(&["learn", "m"]);
    assert!(said.contains("learning m"), "{said}");
    // The editor's hand turns Level 150, which has no port, to 0.75.
    served.tell(&["editor-open", "m"]);
    let heard = listener.until("edited m ", Duration::from_secs(10));
    assert!(
        heard.contains(&"learned m.level_150".to_string()),
        "{heard:#?}"
    );
    assert!(
        heard.contains(&"exposed m.level_150".to_string()),
        "{heard:#?}"
    );
    assert_eq!(heard.last().unwrap(), "edited m set m.level_150 1");
    assert!(
        heard.iter().any(|l| l == "op set m.level_150 0.75"),
        "{heard:#?}"
    );
    // The plugin played on through it: its editor is still open.
    let said = served.tell(&["plugins"]);
    assert!(
        said.contains("running") && said.contains("editor=open"),
        "{said}"
    );
    let said = served.tell(&["params", "m"]);
    assert!(said.contains("param m 149 level_150 port"), "{said}");
    // A port with a value cannot be hidden.
    let said = served.tell(&["hide", "m", "level_150"]);
    assert!(said.contains("unset or unwire it first"), "{said}");
    drop(served);
    // The patch keeps the choice beside it, and it holds where the plugin
    // is missing: the value on the new port is kept.
    let kept = s.0.join("learn.oj.plugins").join(MANY);
    let ports = std::fs::read_to_string(kept.join("ports")).unwrap();
    assert!(ports.lines().any(|l| l == "149"), "{ports}");
    assert!(std::fs::read_to_string(kept.join("kind.oj"))
        .unwrap()
        .contains("in  level_150 value"),);
    let (ok, said) = s.oj(&["check", &patch]);
    assert!(ok, "{said}");
    let elsewhere = [("OJ_PLUGINS", s.path("empty"))];
    let elsewhere: Vec<(&str, &str)> = elsewhere.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let (ok, said) = s.oj_with(&["check", &patch], &elsewhere);
    assert!(ok, "the stub has the chosen port: {said}");
    let (ok, said) = s.oj_with(&["op", &patch, "set", "m.level_150", "0.5"], &elsewhere);
    assert!(ok, "{said}");
}

#[test]
fn a_plugin_plays_on_with_its_editor_open_when_it_goes_into_a_group() {
    let s = Scratch::new("grouped");
    s.scan();
    let patch = s.write(
        "grouped.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY}\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    served.tell(&["editor-open", "m"]);
    served.wait_for("plugins", "editor=open", Duration::from_secs(10));
    let said = served.tell(&["group group.1 g m"]);
    assert!(said.contains("undo del g"), "{said}");
    let said = served.tell(&["plugins"]);
    assert!(
        said.contains("g/m") && said.contains("running") && said.contains("editor=open"),
        "{said}"
    );
    let said = served.tell(&["ungroup g"]);
    assert!(said.contains("undo "), "{said}");
    let said = served.tell(&["plugins"]);
    assert!(
        !said.contains("g/m") && said.contains("running") && said.contains("editor=open"),
        "{said}"
    );
}

#[test]
fn a_learn_taken_back_leaves_the_next_control_touched_in_more() {
    let s = Scratch::new("unlearn");
    s.scan();
    let patch = s.write(
        "unlearn.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY}\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    // Not waiting yet: said so, and nobody else is told anything.
    let said = served.tell(&["unlearn", "m"]);
    assert!(said.contains("learning m already off"), "{said}");
    let said = served.tell(&["learn", "m"]);
    assert!(said.contains("learning m"), "{said}");
    let said = served.tell(&["unlearn", "m"]);
    assert!(said.contains("learning m off"), "{said}");
    let heard = listener.until("unlearned m", Duration::from_secs(10));
    assert_eq!(heard, ["unlearned m"], "only the take-back is heard");
    // The editor's hand turns Level 150, which has no port: it goes into
    // `more`, and no port is made for it.
    served.tell(&["editor-open", "m"]);
    let heard = listener.until("edited m ", Duration::from_secs(10));
    assert!(
        !heard
            .iter()
            .any(|l| l.starts_with("learned ") || l.starts_with("exposed ")),
        "{heard:#?}"
    );
    assert!(
        heard
            .iter()
            .any(|l| l == "op set m.more \"level_150=0.75\""),
        "{heard:#?}"
    );
    let said = served.tell(&["params", "m"]);
    assert!(said.contains("param m 149 level_150 more"), "{said}");
    // Taken back twice, it is already off; a node that is no plugin is refused.
    let said = served.tell(&["unlearn", "m"]);
    assert!(said.contains("learning m already off"), "{said}");
    let said = served.tell(&["unlearn", "osc"]);
    assert!(said.contains("node 'osc' is not a plugin"), "{said}");
}

/// The state a served node's plugin saves now, as text.
fn saved_state(s: &Scratch, served: &Serving, patch: &str, node: &str) -> String {
    let saved = served.tell(&["save", node]);
    assert!(
        saved.contains(&format!("op set {node}.state blob:")),
        "{saved}"
    );
    let text = std::fs::read_to_string(patch).unwrap();
    let last = text.lines().rev().find(|l| l.contains("blob:")).unwrap();
    let hash = last
        .split("blob:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap();
    let name = Path::new(patch).file_name().unwrap().to_string_lossy();
    std::fs::read_to_string(s.0.join(format!("{name}.blobs")).join(hash)).unwrap()
}

#[test]
fn a_value_set_by_name_comes_back_when_its_port_is_hidden_again() {
    let s = Scratch::new("more-back");
    s.scan();
    let patch = s.write(
        "back.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY} more=\"level_150=0.5\"\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let settle = || std::thread::sleep(Duration::from_millis(300));
    settle();
    assert!(saved_state(&s, &served, &patch, "m").contains(" other=0.5"));
    // Exposed, the port plays its own value, not the one set by name.
    let said = served.tell(&["expose", "m", "level_150"]);
    assert!(!said.contains("problem"), "{said}");
    settle();
    let state = saved_state(&s, &served, &patch, "m");
    assert!(state.contains(" other=1"), "{state}");
    // Hidden again, the value set by name is sent again.
    let said = served.tell(&["hide", "m", "level_150"]);
    assert!(!said.contains("problem"), "{said}");
    settle();
    let state = saved_state(&s, &served, &patch, "m");
    assert!(state.contains(" other=0.5"), "{state}");
}

#[test]
fn the_kinds_after_an_expose_or_a_hide_are_never_those_from_before() {
    // The thread that looks at the files reads the kinds again after each
    // change it sees; one it began before a `hide` must not put the port
    // back after it, in the engine or in what `kinds` says.
    let s = Scratch::new("ports-race");
    s.scan();
    let patch = s.write(
        "race.oj",
        &format!("node osc audio.sine freq=440\nnode m {MANY}\nnode out audio.out\nwire osc.audio -> m.audio\nwire m.audio -> out.audio\n"),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let port = "\"name\":\"level_140\"";
    for round in 0..16u64 {
        let said = served.tell(&["expose", "m", "level_140"]);
        assert!(said.trim_end().ends_with("ok"), "{said}");
        // Each round waits a little longer, to meet the thread at another point of its look.
        std::thread::sleep(Duration::from_millis(round * 23 % 170));
        assert!(
            served.tell(&["kinds"]).contains(port),
            "round {round}: exposed, and not a port"
        );
        let said = served.tell(&["hide", "m", "level_140"]);
        assert!(said.trim_end().ends_with("ok"), "{said}");
        std::thread::sleep(Duration::from_millis(round * 31 % 170));
        assert!(
            !served.tell(&["kinds"]).contains(port),
            "round {round}: hidden, and a port again"
        );
    }
}

#[test]
fn the_patch_values_go_again_over_a_state_given_while_playing() {
    let s = Scratch::new("state-again");
    s.scan();
    let patch = gain_patch(&s, "again.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let settle = || std::thread::sleep(Duration::from_millis(300));
    settle();
    let saved = served.tell(&["save", "g"]);
    let blob = saved
        .split("op set g.state ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or_else(|| panic!("{saved}"))
        .to_string();
    served.tell(&["set", "g.gain", "0.75"]);
    settle();
    let state = saved_state(&s, &served, &patch, "g");
    assert!(state.starts_with("ojtest1 value=0.75 "), "{state}");
    // A state saved at 0.5, given back: the patch still says 0.75.
    let said = served.tell(&["set", "g.state", &blob]);
    assert!(!said.contains("problem"), "{said}");
    settle();
    let state = saved_state(&s, &served, &patch, "g");
    assert!(state.starts_with("ojtest1 value=0.75 "), "{state}");
}

#[test]
fn a_control_with_no_port_turned_in_the_editor_goes_into_more() {
    let s = Scratch::new("more-edit");
    s.scan();
    let patch = s.write(
        "more.oj",
        &format!(
            "node osc audio.sine freq=440\nnode m {MANY} more=\"level_151=1\"\nnode out audio.out\n\
             wire osc.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    served.tell(&["editor-open", "m"]);
    let heard = listener.until("edited m ", Duration::from_secs(10));
    assert!(
        heard
            .iter()
            .any(|l| l == "op set m.more \"level_151=1; level_150=0.75\""),
        "{heard:#?}"
    );
    assert_eq!(
        heard.last().unwrap(),
        "edited m set m.more \"level_151=1; level_150=1\""
    );
    // Exposed by a client, by name, it is a port from then on.
    let said = served.tell(&["expose", "m", "level_160"]);
    assert!(!said.contains("problem"), "{said}");
    let said = served.tell(&["params", "m"]);
    assert!(said.contains("param m 159 level_160 port"), "{said}");
    let said = served.tell(&["hide", "m", "level_160"]);
    assert!(!said.contains("problem"), "{said}");
    let said = served.tell(&["params", "m"]);
    assert!(said.contains("param m 159 level_160 more"), "{said}");
}

/// What the gain plugin could reach, served with `env`: the words its saved
/// state adds, and the `plugins` line.
fn reached(s: &Scratch, name: &str, env: &[(&str, &str)]) -> (String, String) {
    let patch = gain_patch(s, name, false);
    let served = Serving::start_with(s, &patch, &[], env);
    let report = served.wait_for("plugins", "running", Duration::from_secs(20));
    let saved = served.tell(&["save", "g"]);
    assert!(saved.contains("op set g.state blob:"), "{saved}");
    let text = std::fs::read_to_string(&patch).unwrap();
    let hash = text.lines().last().unwrap().split("blob:").nth(1).unwrap();
    let hash = hash.split(':').next().unwrap();
    let blobs = s.0.join(format!("{name}.blobs"));
    let state = std::fs::read_to_string(blobs.join(hash)).unwrap();
    (state, report)
}

#[test]
fn a_plugin_host_reads_only_its_folder_and_opens_no_network() {
    let s = Scratch::new("confined");
    s.scan();
    let secret = s.write("secret.txt", "not for plugins");
    let snoop = [("OJ_TEST_SNOOP", secret.as_str())];
    let (state, report) = reached(&s, "shut.oj", &snoop);
    if report.contains("confined=no") {
        eprintln!("skipped: this kernel cannot confine the plugin host");
        return;
    }
    assert!(report.contains("confined=yes"), "{report}");
    assert!(
        state.ends_with(" read=denied write=denied net=denied"),
        "{state}"
    );
    // The same plugin unconfined, as the open mode allows when asked:
    // the checks above are real.
    let open = [
        ("OJ_TEST_SNOOP", secret.as_str()),
        ("OJ_PLUGINS_UNCONFINED", "1"),
    ];
    let (state, report) = reached(&s, "open.oj", &open);
    assert!(report.contains("confined=no"), "{report}");
    assert!(state.ends_with(" read=ok write=ok net=ok"), "{state}");
}

/// The test plugin under the file name of `sfizz`, which has folders it
/// shares with other programs.
fn as_sfizz(s: &Scratch) {
    let to = s.0.join("clap/sfizz.clap");
    std::fs::rename(s.0.join("clap/oj-test.clap"), to).unwrap();
    s.scan();
}

#[test]
#[cfg(target_os = "linux")]
fn a_confined_plugin_has_a_home_that_lasts() {
    let s = Scratch::new("home");
    s.scan();
    let homes = s.0.join("home/.local/share/openjammer/plugin-homes");
    assert!(!homes.exists(), "a scan leaves nothing behind");
    // The plugin reads the file, then writes it: only the second engine
    // finds it.
    let kept = [("OJ_TEST_SNOOP", "~/Documents/kept.written")];
    let (state, report) = reached(&s, "first.oj", &kept);
    assert!(state.contains(" read=denied write=ok "), "{state}");
    let (state, _) = reached(&s, "second.oj", &kept);
    assert!(state.contains(" read=ok write=ok "), "{state}");
    assert!(homes.join("oj-test/Documents/kept.written").is_file());
    assert!(!s.0.join("home/Documents").exists());

    // An empty OJ_PLUGIN_HOMES means a home that goes with the host.
    let none = [("OJ_PLUGIN_HOMES", ""), kept[0]];
    for patch in ["third.oj", "fourth.oj"] {
        let (state, _) = reached(&s, patch, &none);
        assert!(state.contains(" read=denied write=ok "), "{state}");
    }

    // Unconfined, the plugin has the person's home, as in any other program.
    std::fs::write(s.0.join("home/own.txt"), "the person's").unwrap();
    let own = ("OJ_TEST_SNOOP", "~/own.txt");
    let (state, _) = reached(&s, "open.oj", &[own, ("OJ_PLUGINS_UNCONFINED", "1")]);
    assert!(state.contains(" read=ok write=ok "), "{state}");

    if report.contains("confined=no") {
        eprintln!("skipped the rest: this kernel cannot confine the plugin host");
        return;
    }
    let own = s.path("home/own.txt");
    let (state, _) = reached(&s, "shut.oj", &[("OJ_TEST_SNOOP", &own)]);
    assert!(state.contains(" read=denied write=denied "), "{state}");
}

#[test]
#[cfg(target_os = "linux")]
fn a_plugin_shares_the_folders_it_has_in_other_programs() {
    let s = Scratch::new("shared-home");
    as_sfizz(&s);
    let person = s.0.join("home");
    let settings = person.join(".config/SFZTools/sfizz");
    let sounds = person.join("Dokumente/SFZ instruments");
    for folder in [&settings, &sounds] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("theirs.txt"), "from another program").unwrap();
    }
    std::fs::write(person.join(".config/SFZTools/beside.txt"), "not its").unwrap();
    // The person's desktop names the documents folder in their language.
    let dirs = "# made by xdg-user-dirs-update\nXDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n";
    std::fs::write(person.join(".config/user-dirs.dirs"), dirs).unwrap();

    let snoop = "~/.config/SFZTools/sfizz/theirs.txt";
    let (state, report) = reached(&s, "a.oj", &[("OJ_TEST_SNOOP", snoop)]);
    assert!(state.contains(" read=ok write=ok "), "{state}");
    assert!(settings.join("theirs.written").is_file(), "in the person's");
    let snoop = "~/Documents/SFZ instruments/theirs.txt";
    let (state, _) = reached(&s, "b.oj", &[("OJ_TEST_SNOOP", snoop)]);
    assert!(state.contains(" read=ok write=ok "), "{state}");
    assert!(sounds.join("theirs.written").is_file(), "in the person's");
    if report.contains("confined=no") {
        eprintln!("skipped the rest: this kernel cannot confine the plugin host");
        return;
    }

    // The folder beside the one it shares is not open to it.
    let beside = s.path("home/.config/SFZTools/beside.txt");
    let (state, _) = reached(&s, "c.oj", &[("OJ_TEST_SNOOP", &beside)]);
    assert!(state.contains(" read=denied write=denied "), "{state}");

    // A plugin that puts a link in its home does not get anything made
    // where that leads.
    let private = person.join("private");
    std::fs::create_dir(&private).unwrap();
    let home = person.join(".local/share/openjammer/plugin-homes/sfizz");
    std::fs::remove_dir_all(home.join(".config")).unwrap();
    std::os::unix::fs::symlink(&private, home.join(".config")).unwrap();
    let (state, _) = reached(&s, "d.oj", &[("OJ_TEST_SNOOP", "~/.config/x.txt")]);
    assert!(state.contains(" read=denied write=denied "), "{state}");
    assert_eq!(std::fs::read_dir(&private).unwrap().count(), 0);
}

#[test]
fn in_cautious_mode_a_plugin_runs_only_when_its_file_is_allowed() {
    let s = Scratch::new("cautious");
    s.scan();
    let patch = gain_patch(&s, "c.oj", false);
    let grants = s.path("grants");
    let out = s.path("c.wav");
    let render = |env: &[(&str, &str)]| {
        s.oj_with(&["render", &patch, "--seconds", "0.1", "--out", &out], env)
    };
    let cautious = [("OJ_TRUST", "cautious"), ("OJ_GRANTS", grants.as_str())];
    let (ok, said) = render(&cautious);
    assert!(!ok, "{said}");
    assert!(
        said.contains("the trust mode is cautious: this file")
            && said.contains(&format!("oj grant {GAIN}")),
        "{said}"
    );
    // The desktop app's dialog flags are for a worker: for a plugin they
    // are refused, and nothing is allowed.
    for flags in [
        &["--show"][..],
        &["--json"],
        &["--version", &"0".repeat(64)],
    ] {
        let mut asked = vec!["grant", GAIN, &patch];
        asked.extend_from_slice(flags);
        let (ok, said) = s.oj_with(&asked, &cautious);
        assert!(
            !ok && said.contains("nothing was allowed"),
            "{flags:?}: {said}"
        );
        assert!(!Path::new(&grants).exists(), "{flags:?}");
    }
    // Allowed by the SHA-256 of the file, as `oj grant` writes it (the test
    // writes the line itself, into a grants file of its own).
    let file = s.0.join("clap/oj-test.clap");
    let hash = oj::hash::hex(&oj::hash::of(&std::fs::read(&file).unwrap()));
    std::fs::write(&grants, format!("allow-plugin {hash} {GAIN}\n")).unwrap();
    let (ok, said) = render(&cautious);
    if said.contains("cannot be confined") {
        // Cautious runs nothing unconfined: on a kernel that cannot confine
        // the host, the plugin does not run, and says why.
        assert!(!ok, "{said}");
        eprintln!("skipped the rest: this kernel cannot confine the plugin host");
        return;
    }
    assert!(ok, "{said}");
    // Another file under the same name is not the one allowed.
    let mut bytes = std::fs::read(&file).unwrap();
    bytes.extend_from_slice(b"changed");
    std::fs::write(&file, bytes).unwrap();
    let (ok, said) = render(&cautious);
    assert!(!ok && said.contains("is not allowed"), "{said}");
    // Locked runs no plugin at all.
    let (ok, said) = render(&[("OJ_TRUST", "locked"), ("OJ_GRANTS", grants.as_str())]);
    assert!(!ok && said.contains("the trust mode is locked"), "{said}");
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
fn notes_reach_an_instrument_that_takes_only_midi_on_their_frames() {
    let s = Scratch::new("midi-notes");
    s.scan();
    let patch = s.write(
        "melody.oj",
        &melody("").replace(TONE, "clap.org.openjammer.test.miditone"),
    );
    let (ok, said, got, channels) = s.render(&patch, "1");
    assert!(ok, "{said}");
    assert_eq!((channels, got.len()), (1, 48_000));
    // The same notes as for the tone, as MIDI: the velocity in seven bits.
    let velocity = ((0.8f32 * 65535.0 + 0.5) as u32) as f64 / 65535.0;
    let velocity = (velocity * 127.0).round() / 127.0;
    let note = tone(0.5, velocity, false, 12_000);
    assert_eq!(&got[..12_000], &note[..], "the first note");
    assert!(got[12_000..24_000].iter().all(|x| *x == 0.0), "the rest");
    assert_eq!(&got[24_000..36_000], &note[..], "the second note");
    assert!(got[36_000..].iter().all(|x| *x == 0.0));
}

/// Without them a player who holds a chord on the pedal hears it stop, and the
/// strips beside the keys do nothing.
#[test]
fn the_pedal_and_the_wheels_reach_an_instrument() {
    let s = Scratch::new("hands");
    s.scan();
    let velocity = ((0.8f32 * 65535.0 + 0.5) as u32) as f64 / 65535.0;
    for plugin in [TONE, "clap.org.openjammer.test.miditone"] {
        let kind = s.0.join("index").join(plugin).join("kind.oj");
        let kind = std::fs::read_to_string(kind).unwrap();
        for port in [
            "in  pedal value default=0 min=0 max=1\n",
            "in  bend value default=0 min=-1 max=1\n",
            "in  wheel value default=0 min=0 max=1\n",
        ] {
            assert!(kind.contains(port), "{kind}");
        }
        let heard = |sets: &str| {
            let text = melody(sets).replace(TONE, plugin);
            let patch = s.write("melody.oj", &text);
            let (ok, said, got, _) = s.render(&patch, "0.5");
            assert!(ok, "{said}");
            got
        };
        let loudest = |sound: &[f32]| sound.iter().fold(0.0f32, |most, x| most.max(x.abs()));
        let turns = |sound: &[f32]| {
            let pairs = sound.windows(2);
            pairs.filter(|p| p[0] < 0.0 && p[1] >= 0.0).count() as f64
        };
        let plain = heard("");
        // The key comes up at frame 12000, and the pedal holds its note.
        assert_eq!(loudest(&plain[12_000..]), 0.0);
        let held = heard(" pedal=1");
        assert_eq!(held[..12_000], plain[..12_000], "a pedal changes no note");
        assert!(loudest(&held[12_000..]) > 0.39);
        // Two half steps up and down from 440 Hz, counted in a quarter of a second.
        for (bend, hz) in [(1.0, 493.88), (-1.0, 392.0), (0.0, 440.0)] {
            let bent = turns(&heard(&format!(" bend={bend}"))[..12_000]) * 4.0;
            assert!((bent - hz).abs() < 5.0, "bend {bend}: {bent} Hz");
        }
        // The wheel turns this one down: half way, and all the way.
        let half = f64::from(loudest(&heard(" wheel=0.5")[..12_000]));
        assert!((half - 0.5 * velocity * (1.0 - 64.0 / 127.0)).abs() < 0.01);
        assert_eq!(loudest(&heard(" wheel=1")), 0.0);
    }
}

/// The MIDI tone says its level is 0 by default and starts at 0.5. Surge XT
/// and Dexed do that for every value they have, and were silent for it.
#[test]
fn a_plugin_that_misreports_its_default_plays_as_it_starts() {
    let s = Scratch::new("own-default");
    s.scan();
    let plugin = "clap.org.openjammer.test.miditone";
    let kind = std::fs::read_to_string(s.0.join("index").join(plugin).join("kind.oj")).unwrap();
    assert!(
        kind.contains("in  level value default=0.5 min=0 max=1\n"),
        "{kind}"
    );
    // A list from before says 0. What the patch does not set is not sent.
    let file = s.0.join("index").join(plugin).join("kind.oj");
    std::fs::write(&file, kind.replace("default=0.5", "default=0")).unwrap();
    let heard = |sets: &str| {
        let text = melody("").replace(TONE, plugin).replace("level=0.5", sets);
        let patch = s.write("melody.oj", &text);
        let (ok, said, got, _) = s.render(&patch, "0.1");
        assert!(ok, "{said}");
        got.iter().fold(0.0f32, |most, x| most.max(x.abs()))
    };
    let own = heard("");
    assert!((0.35..=0.5).contains(&own), "{own}");
    let set = heard("level=0.25");
    assert!((set * 2.0 - own).abs() < 0.01, "{set} is half of {own}");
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
        said.contains(&format!("node 'c' stopped: its plugin host ended{ABORTED}")),
        "{said}"
    );
    // The plugin is stereo, and so is what it is mixed with.
    assert_eq!(got.len(), 2 * 48_000, "the whole second was rendered");
    let late = &got[got.len() - 4800..];
    assert!(
        late.iter().any(|x| x.abs() > 0.1),
        "the saw plays to the end"
    );
}

#[test]
fn a_plugin_whose_sound_breaks_for_good_is_stopped_and_not_left_silent() {
    let s = Scratch::new("breaks");
    s.scan();
    let patch = s.write(
        "breaks.oj",
        "node quiet audio.sine freq=440\nnode c clap.org.openjammer.test.crash after=10\n\
         node out audio.out\nwire quiet.audio -> c.audio\nwire c.audio -> out.audio\n",
    );
    let out = format!("{patch}.wav");
    let render = ["render", &patch, "--seconds", "1", "--out", &out];
    let (ok, said) = s.oj_with(&render, &[("OJ_TEST_BREAKS", "1")]);
    assert!(!ok, "{said}");
    assert!(
        said.contains("node 'c' stopped: its sound broke: it gave no numbers any more"),
        "{said}"
    );
}

const HANG: &str = "clap.org.openjammer.test.hang";

/// A sine through the plugin that hangs in its tenth block, beside a saw.
fn hanging() -> String {
    format!(
        "node saw audio.saw freq=110 level=0.2\nnode h {HANG} after=10\n\
         node m audio.mix\nnode out audio.out\nnode quiet audio.sine freq=440 level=0\n\
         wire quiet.audio -> h.audio\nwire h.audio -> m.a\nwire saw.audio -> m.b\n\
         wire m.audio -> out.audio\n"
    )
}

#[test]
fn a_plugin_that_hangs_in_a_render_stops_its_node_and_the_render_ends() {
    let s = Scratch::new("hang-render");
    s.scan();
    let patch = s.write("hang.oj", &hanging());
    let out = format!("{patch}.wav");
    let mut child = s
        .command(
            &[
                "render",
                &patch,
                "--seconds",
                "1",
                "--rate",
                "48000",
                "--out",
                &out,
            ],
            &[("OJ_PLUGIN_STALL_MS", "500")],
        )
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("oj runs");
    // The host beats on from its other threads: without a watch on the
    // block itself the render would wait for ever.
    let began = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if began.elapsed() > Duration::from_secs(60) {
            let _ = child.kill();
            let _ = child.wait();
            panic!("the render waited for ever on a plugin that hangs");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output().unwrap();
    let mut said = String::from_utf8_lossy(&output.stdout).into_owned();
    said.push_str(&String::from_utf8_lossy(&output.stderr));
    assert!(
        !output.status.success(),
        "a stopped node fails the render: {said}"
    );
    assert!(
        said.contains("node 'h' stopped: its plugin hung: a block did not come back in 0.5 s"),
        "{said}"
    );
    let (got, _) = read_wav(Path::new(&out));
    // The plugin is stereo, and so is what it is mixed with.
    assert_eq!(got.len(), 2 * 48_000, "the whole second was rendered");
    assert!(
        got[got.len() - 4800..].iter().any(|x| x.abs() > 0.1),
        "the saw plays to the end"
    );
}

#[test]
fn a_served_plugin_that_hangs_is_stopped_and_restarts() {
    let s = Scratch::new("hang-serve");
    s.scan();
    let patch = s.write("hang.oj", &hanging());
    let mut served = Serving::start_with(&s, &patch, &[], &[("OJ_PLUGIN_STALL_MS", "500")]);
    let said = served.wait_for("plugins", "stopped", Duration::from_secs(20));
    assert!(
        said.contains("its plugin hung: a block did not come back in 0.5 s"),
        "{said}"
    );
    let before = served.tell(&["time"]);
    std::thread::sleep(Duration::from_millis(300));
    assert_ne!(before, served.tell(&["time"]), "the engine plays on");
    // The person recovers: the plugin is told not to hang so soon, and a
    // restart starts a new host that keeps running.
    let said = served.tell(&["set", "h.after", "100000"]);
    assert!(said.contains("undo set h.after 10"), "{said}");
    let said = served.tell(&["restart", "h"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    served.wait_for("plugins", "running", Duration::from_secs(20));
    std::thread::sleep(Duration::from_secs(1));
    let said = served.tell(&["plugins"]);
    assert!(said.contains("running"), "{said}");
    served.stop();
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
        Serving::start_with(scratch, patch, more, &[])
    }

    fn start_with(
        scratch: &'a Scratch,
        patch: &str,
        more: &[&str],
        env: &[(&str, &str)],
    ) -> Serving<'a> {
        let mut args = vec!["serve", patch, "--device", "null"];
        args.extend_from_slice(more);
        let mut env = env.to_vec();
        if !env.iter().any(|(name, _)| *name == "OJ_PLUGIN_DEADLINE_MS") {
            env.push(("OJ_PLUGIN_DEADLINE_MS", "1000"));
        }
        let child = scratch
            .command(&args, &env)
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
        self.ended();
    }

    /// Wait until the engine, told to stop, has.
    fn ended(&mut self) {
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

// Killed with a Unix signal.
#[cfg(unix)]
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
    let before = served.tell(&["time"]);
    // It comes back by itself, with the values the patch gives it.
    let until = Instant::now() + Duration::from_secs(20);
    let kill = loop {
        let said = served.tell(&["plugins"]);
        let pid_now = said
            .split_whitespace()
            .find_map(|w| w.strip_prefix("pid="))
            .and_then(|p| p.parse::<u32>().ok())
            .unwrap_or_default();
        if said.contains("running") && pid_now != pid {
            break pid_now;
        }
        assert!(Instant::now() < until, "{said}");
        std::thread::sleep(Duration::from_millis(20));
    };
    let after = served.tell(&["time"]);
    assert_ne!(before, after, "the engine plays on");
    // Killed again at once it waits longer; a person need not.
    let killed = Command::new("kill")
        .args(["-9", &kill.to_string()])
        .status();
    assert!(killed.is_ok_and(|s| s.success()));
    let said = served.wait_for("plugins", "stopped", Duration::from_secs(10));
    assert!(
        said.contains("its plugin host ended (signal 9 (killed))"),
        "{said}"
    );
    let said = served.tell(&["restart", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    served.wait_for("plugins", "running", Duration::from_secs(20));
    std::thread::sleep(Duration::from_millis(300));
    served.stop();
    let (heard, channels) = read_wav(Path::new(&capture));
    assert_eq!(channels, 2);
    let quarter = heard.iter().filter(|x| x.abs() > 0.1).count();
    assert!(quarter > 1000, "the plugin was heard");
    // While it was stopped the effect let the sine through untouched (0.5),
    // and with the plugin it is never louder than that, but for what is
    // left of the sound before where one goes over into the other.
    assert!(heard.iter().all(|x| x.abs() <= 0.55));
    assert!(
        heard.iter().any(|x| x.abs() > 0.45),
        "the sine went through while stopped"
    );
}

#[test]
fn the_plugins_of_the_next_patch_are_open_before_it_plays_and_stay() {
    let _quiet = quiet::alone();
    let s = Scratch::new("next");
    s.scan();
    let song = |name: &str, gain: &str| {
        s.write(
            name,
            &format!(
                "node osc audio.sine freq=440\nnode g {GAIN} gain={gain}\nnode out audio.out\n\
                 wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
            ),
        )
    };
    let (first, second) = (song("a.oj", "0.2"), song("b.oj", "0.7"));
    let capture = s.path("set.wav");
    let mut served = Serving::start(&s, &first, &["--capture", &capture]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let said = served.tell(&[&format!("next \"{second}\"")]);
    assert!(said.contains("next opens"), "{said}");
    served.wait_for("next", "next ready", Duration::from_secs(30));
    served.tell(&["next go"]);
    served.patch = second;
    // Its host lives on after the first patch and its own have ended.
    let ended = Instant::now();
    while Path::new(&format!("{first}.sock")).exists() {
        assert!(ended.elapsed().as_secs() < 30, "the first patch rings on");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(500));
    let said = served.tell(&["plugins"]);
    assert!(said.contains("running"), "{said}");
    let audio = served.tell(&["audio"]);
    served.stop();
    let (heard, channels) = read_wav(Path::new(&capture));
    let peak = |sound: &[f32]| sound.iter().fold(0.0f32, |most, x| most.max(x.abs()));
    let from = heard.iter().position(|x| x.abs() > 0.05).unwrap();
    let blocks = heard[from..].chunks_exact(480 * channels);
    let loud: Vec<f32> = blocks.map(peak).collect();
    let loud = &loud[..loud.len() - 10];
    // Never the sine as it is without its plugin (0.5), which would be a
    // block the plugin was not there for.
    assert!(loud.iter().all(|peak| *peak < 0.46), "{loud:?}");
    // Never silent where the one goes over into the other. Before and after
    // that a busy machine may leave the card short: the engine counts it, and
    // nothing else is silent.
    let change = loud.iter().position(|peak| *peak > 0.2).unwrap();
    let silent = |loud: &[f32]| loud.iter().filter(|peak| **peak <= 0.08).count() as u64;
    let near = &loud[change.saturating_sub(10)..change + 10];
    assert_eq!(silent(near), 0, "{near:?}");
    let short = count(&audio, "silent").div_ceil(480);
    assert!(silent(loud) <= short, "{audio}: {loud:?}");
    let last = loud[loud.len() - 1];
    assert!((last - 0.35).abs() < 0.01, "{last}");
}

#[test]
fn an_unconfined_host_says_so_whatever_its_engine_was_told() {
    let s = Scratch::new("said-confined");
    s.scan();
    let patch = s.write(
        "p.oj",
        &format!("node osc audio.sine\nnode g {GAIN}\nnode out audio.out\nwire osc.audio -> g.audio\nwire g.audio -> out.audio\n"),
    );
    let served = Serving::start_with(
        &s,
        &patch,
        &[],
        &[("OJ_PLUGINS_UNCONFINED", "1"), ("OJ_CONFINED", "yes")],
    );
    let said = served.wait_for("plugins", "running", Duration::from_secs(20));
    assert!(said.contains("confined=no"), "{said}");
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

#[test]
fn a_plugin_that_is_late_now_and_then_is_heard_without_a_click() {
    let _quiet = quiet::beside();
    let s = Scratch::new("late-soft");
    s.scan();
    // The furthest a sound went from one sample to the next, so far.
    s.write_kind(
        "test.jump",
        "kind test.jump\nin audio stream\nout most value\n",
        "pub struct State {\n    last: f32,\n    most: f32,\n}\n\
         pub fn process(state: &mut State, p: &Ports) {\n\
             for sample in p.input(IN_AUDIO) {\n\
                 state.most = state.most.max((*sample - state.last).abs());\n\
                 state.last = *sample;\n\
             }\n\
             p.set(OUT_MOST, state.most);\n\
         }\n",
    );
    // Upside down when it is done in time, and as it came when it is not.
    let patch = s.write(
        "soft.oj",
        "node osc audio.sine freq=440 level=1\nnode w clap.org.openjammer.test.slow delay=0\n\
         node jump test.jump\nnode words text.number digits=3\nnode say ctl.print\n\
         node out audio.out\nwire osc.audio -> w.audio\nwire w.audio -> out.audio\n\
         wire w.audio -> jump.audio\nwire jump.most -> words.value\nwire words.text -> say.text\n",
    );
    let deadline = [("OJ_PLUGIN_DEADLINE_MS", "2")];
    let mut served = Serving::start_with(&s, &patch, &[], &deadline);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    // One block at a time: a sleep of 5 ms is over long before the next set.
    for _ in 0..6 {
        served.tell(&["set", "w.delay", "5"]);
        served.tell(&["set", "w.delay", "0"]);
        std::thread::sleep(Duration::from_millis(100));
    }
    let said = served.tell(&["plugins"]);
    // The furthest may have been said before anyone listened, and is said
    // again only when it grows. A new node says what it is now: it comes with
    // its wire, or it says that it has heard nothing.
    served.tell(&["ops node after ctl.print; wire words.text -> after.text"]);
    let heard = listener.until("print after ", Duration::from_secs(10));
    served.stop();
    assert!(!said.contains("late=0"), "it was late: {said}");
    let most = (heard.iter().filter(|l| l.starts_with("print ")))
        .filter_map(|l| l.split('"').nth(1)?.parse::<f32>().ok())
        .fold(0.0, f32::max);
    // The sine itself goes 0.058 from one sample to the next. A cut goes up
    // to 2.
    assert!((0.05..0.2).contains(&most), "{most}: {heard:#?}");
}

#[test]
fn plugins_that_do_not_wait_for_each_other_work_at_the_same_time() {
    let s = Scratch::new("beside");
    s.scan();
    // Each takes 20 ms for a block of 64 frames, 38 blocks in all.
    let took = |count: usize| {
        let mut patch = "node osc audio.sine freq=440\n".to_string();
        for n in 0..count {
            patch += &format!(
                "node w{n} clap.org.openjammer.test.slow delay=20\nnode out{n} audio.out\n\
                 wire osc.audio -> w{n}.audio\nwire w{n}.audio -> out{n}.audio\n"
            );
        }
        let patch = s.write(&format!("beside{count}.oj"), &patch);
        let wav = s.path("beside.wav");
        let began = Instant::now();
        let (ok, said) = s.oj(&["render", &patch, "--seconds", "0.05", "--out", &wav]);
        assert!(ok, "{said}");
        began.elapsed().as_secs_f64()
    };
    let (one, four) = (took(1), took(4));
    assert!(four < one * 2.5, "one {one:.2} s, four {four:.2} s");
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
fn a_render_with_latency_gives_values_only_for_the_time_asked() {
    let s = Scratch::new("late-values");
    s.scan();
    let probed = |name: &str, patch: String| {
        let patch = s.write(
            name,
            &format!("{patch}node lfo ctl.lfo rate=1\nnode read ctl.probe rate=1000\nwire lfo.value -> read.a\n"),
        );
        let csv = s.path(&format!("{name}.csv"));
        let out = s.path(&format!("{name}.wav"));
        let (ok, said) = s.oj(&[
            "render",
            &patch,
            "--seconds",
            "0.1",
            "--rate",
            "48000",
            "--out",
            &out,
            "--values",
            &csv,
        ]);
        assert!(ok, "{said}");
        std::fs::read_to_string(&csv).unwrap()
    };
    let plain = "node osc audio.sine\nnode out audio.out\nwire osc.audio -> out.audio\n";
    // The delay makes the render run 100 frames longer, for the sound only.
    assert_eq!(
        probed("late.oj", beside_a_delay()),
        probed("plain.oj", plain.to_string())
    );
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
    // The plugin gives two channels, each of them the sine.
    assert_eq!((channels, got.len()), (2, 2 * dry.len()));
    let both = dry.iter().flat_map(|d| [d + d; 2]);
    let differs = got.iter().zip(both).position(|(g, want)| *g != want);
    assert_eq!(differs, None, "the mix is twice the dry sine");
    assert!(got.iter().any(|x| x.abs() > 0.49));
}

#[test]
fn a_served_patch_lines_up_a_plugin_latency_too() {
    let _quiet = quiet::alone();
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

/// A client of a served patch that hears everything the engine tells.
struct Listener {
    heard: std::sync::mpsc::Receiver<String>,
    write: Box<dyn std::io::Write + Send>,
}

impl Listener {
    fn join(patch: &str) -> Listener {
        use std::io::BufRead;
        let (read, write) = oj::serve::connect(Path::new(patch)).expect("a client joins");
        let (tx, heard) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in read.lines() {
                let Ok(line) = line else { return };
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
        Listener { heard, write }
    }

    /// Every line heard until one holds `word`, that one included.
    fn until(&self, word: &str, patience: Duration) -> Vec<String> {
        let began = Instant::now();
        let mut lines = Vec::new();
        loop {
            let left = patience.saturating_sub(began.elapsed());
            match self.heard.recv_timeout(left) {
                Ok(line) => {
                    let found = line.contains(word);
                    lines.push(line);
                    if found {
                        return lines;
                    }
                }
                Err(_) => panic!("never heard '{word}': {lines:#?}"),
            }
        }
    }

    /// Say a line, whose answer is heard like all else.
    fn ask(&mut self, line: &str) {
        writeln!(self.write, "{line}").expect("the engine is there");
    }

    /// What is heard in the next while.
    fn during(&self, time: Duration) -> Vec<String> {
        let began = Instant::now();
        let mut lines = Vec::new();
        while let Ok(line) = self
            .heard
            .recv_timeout(time.saturating_sub(began.elapsed()))
        {
            lines.push(line);
        }
        lines
    }
}

fn gain_patch(s: &Scratch, name: &str, wired: bool) -> String {
    let more = if wired {
        "node lfo ctl.lfo rate=0.01\nnode to ctl.scale low=0.5 high=0.5\nwire lfo.value -> to.value\nwire to.value -> g.gain\n"
    } else {
        ""
    };
    s.write(
        name,
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN} gain=0.5\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n{more}"
        ),
    )
}

#[test]
fn a_change_made_in_a_plugin_editor_comes_back_as_one_undoable_edit() {
    let s = Scratch::new("editor");
    s.scan();
    let patch = gain_patch(&s, "edit.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    // No display here: the test plugin's editor is a stub with no window,
    // and its hand turns the gain from 0.5 to 0.25 in a gesture of four
    // steps, 20 ms apart, on a timer the plugin host runs.
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    let heard = listener.until("edited g ", Duration::from_secs(10));
    assert!(heard.contains(&"editor g open".to_string()), "{heard:#?}");
    // The values became ops, at most one every tenth of a second: fewer than
    // the editor's steps, and the last is where the hand stopped.
    let ops: Vec<&String> = heard
        .iter()
        .filter(|l| l.starts_with("op set g.gain"))
        .collect();
    assert!(!ops.is_empty() && ops.len() < 4, "{heard:#?}");
    assert_eq!(ops.last().unwrap().as_str(), "op set g.gain 0.25");
    // One line tells how to undo the whole gesture: back to where it began.
    assert_eq!(heard.last().unwrap(), "edited g set g.gain 0.5");
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(text.ends_with("set g.gain 0.25\n"), "{text}");
    // The plugin holds the value it set, and the patch did not send its
    // old one back: what the plugin saves says 0.25, long after.
    std::thread::sleep(Duration::from_millis(1500));
    let saved = served.tell(&["save", "g"]);
    assert!(saved.contains("op set g.state blob:"), "{saved}");
    let quiet = listener.during(Duration::from_millis(300));
    assert!(
        quiet.iter().all(|l| !l.starts_with("op set g.gain")),
        "no echo: {quiet:#?}"
    );
    let text = std::fs::read_to_string(&patch).unwrap();
    let hash = text
        .lines()
        .last()
        .unwrap()
        .split("blob:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap()
        .to_string();
    let state = std::fs::read_to_string(s.0.join("edit.oj.blobs").join(hash)).unwrap();
    assert!(state.starts_with("ojtest1 value=0.25 "), "{state}");
    // Undoing the edit as a client would: the plugin follows the patch.
    let said = served.tell(&["set", "g.gain", "0.5"]);
    assert!(said.contains("undo set g.gain 0.25"), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    served.tell(&["save", "g"]);
    let text = std::fs::read_to_string(&patch).unwrap();
    let hash = text.lines().last().unwrap().split("blob:").nth(1).unwrap();
    let hash = hash.split(':').next().unwrap();
    let state = std::fs::read_to_string(s.0.join("edit.oj.blobs").join(hash)).unwrap();
    assert!(state.starts_with("ojtest1 value=0.5 "), "{state}");
    // Closed by a client: every client hears it, and the plugin list says so.
    let said = served.tell(&["editor-close", "g"]);
    assert!(said.contains("editor g closed"), "{said}");
    let said = served.tell(&["plugins"]);
    assert!(said.contains("editor=closed"), "{said}");
}

#[test]
fn a_control_only_the_plugins_state_set_goes_back_to_where_it_was() {
    let s = Scratch::new("editor-state");
    s.scan();
    let patch = s.write(
        "state.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN}\nnode m {MANY}\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> m.audio\nwire m.audio -> out.audio\n"
        ),
    );
    let own = s.write("own.state", "ojtest1 value=1.5 shape=0 played=0");
    let (ok, said) = s.oj(&["blob", "add", &patch, &own, "g.state"]);
    assert!(ok, "{said}");
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    // The state the patch names may be another by the time this is undone,
    // so the line says the value itself: `unset` would not bring it back.
    served.tell(&["editor-open", "g"]);
    let heard = listener.until("edited g ", Duration::from_secs(10));
    assert_eq!(heard.last().unwrap(), "edited g set g.gain 1.5");
    // The same for one that has no port, which taking its name out of
    // `more` would leave where the hand put it.
    served.tell(&["editor-open", "m"]);
    let heard = listener.until("edited m ", Duration::from_secs(10));
    let last = heard.last().unwrap();
    assert!(
        last.starts_with("edited m set m.more \"level_150="),
        "{last}"
    );
    assert!(!last.contains("0.75"), "{last}");
}

#[test]
fn a_step_is_told_to_the_client_whose_window_it_was_done_in() {
    let s = Scratch::new("editor-whose");
    s.scan();
    let patch = s.write(
        "whose.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN}\nnode p {PRESET}\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> p.audio\nwire p.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let patience = Duration::from_secs(20);
    let mut mine = Listener::join(&patch);
    let other = Listener::join(&patch);
    mine.ask("editor-open g");
    let heard = mine.until("edited g ", patience);
    let from = heard.iter().position(|l| l.starts_with("step ")).unwrap();
    assert_eq!(heard[from], "step g 1 bare=gain");
    // Its state follows by itself, which is said to be nobody's doing right
    // before it does.
    mine.until("named g next", patience);
    let next = mine.until("op ", patience);
    assert!(next[0].starts_with("op set g.state blob:"), "{next:#?}");
    let heard = other.until("named g next", patience);
    assert!(heard.iter().any(|l| l.starts_with("edited g ")));
    assert!(!heard.iter().any(|l| l.starts_with("step ")), "{heard:#?}");
    // A preset is its values and the state from before, at once, and what
    // state it left is told as its own only to who picked it.
    mine.ask("editor-open p");
    let heard = mine.until("edited p set p.state blob:", patience);
    assert!(
        heard.contains(&"step p 2 owes bare=gain,state".to_string()),
        "{heard:#?}"
    );
    mine.until("named p next", patience);
    mine.until("op set p.state blob:", patience);
    let mut heard = other.until("op set p.state blob:", patience);
    heard.extend(other.during(Duration::from_millis(500)));
    assert!(
        !heard.iter().any(|l| l.starts_with("named p")),
        "{heard:#?}"
    );
}

#[test]
fn a_sound_is_a_step_of_the_client_that_asked_for_it_once_it_is_there() {
    let s = Scratch::new("editor-sound");
    s.scan();
    let patch = preset_patch(&s);
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let patience = Duration::from_secs(20);
    // The window is one client's, the sound another's.
    let mut theirs = Listener::join(&patch);
    theirs.ask("editor-open p");
    theirs.until("named p", patience);
    served.tell(&["unset", "p.gain"]);
    // What that leaves is named too, however long it takes.
    theirs.until("named p", patience);
    theirs.until("op set p.state blob:", patience);
    let mut mine = Listener::join(&patch);
    mine.ask("sound p \"\" \"warm\"");
    mine.until("sounded p \"\" \"warm\"", patience);
    // Not when the plugin has been still for a while, but now.
    let heard = mine.until("edited p set p.state blob:", Duration::from_millis(300));
    assert!(heard.contains(&"step p 1 owes".to_string()), "{heard:#?}");
    // The values it moved are part of it, and no op comes long before that.
    let heard = mine.until("op set p.gain 0.25", Duration::from_secs(2));
    assert!(!heard.iter().any(|l| l.starts_with("step ")), "{heard:#?}");
    let heard = mine.until("edited p ", Duration::from_millis(300));
    let step = heard.iter().find(|l| l.starts_with("step "));
    assert_eq!(step.unwrap(), "step p 1 more owes bare=gain");
    let heard = mine.until("named p", patience);
    assert!(!heard.iter().any(|l| l.starts_with("step ")), "{heard:#?}");
    let heard = theirs.during(Duration::from_secs(1));
    assert!(
        !heard
            .iter()
            .any(|l| l.starts_with("step ") || l.starts_with("named ")),
        "{heard:#?}"
    );
}

#[test]
fn a_sound_right_after_another_is_a_step_of_its_own() {
    let s = Scratch::new("editor-sounds");
    s.scan();
    let patience = Duration::from_secs(20);
    let two = |patch: &str, node: &str| {
        let served = Serving::start(&s, patch, &["--latency", "40"]);
        served.wait_for("plugins", "running", patience);
        let mut mine = Listener::join(patch);
        mine.ask(&format!("sound {node} \"\" \"warm\""));
        mine.until(&format!("sounded {node} \"\" \"warm\""), patience);
        // Long before what the first one left would be named by itself.
        mine.ask(&format!("sound {node} \"\" \"wide\""));
        let before = mine.until(&format!("sounded {node} \"\" \"wide\""), patience);
        let step = mine.until(&format!("edited {node} set {node}.state "), patience);
        (before, step)
    };
    let (before, step) = two(&gain_patch(&s, "two.oj", false), "g");
    let left = (before.iter()).find_map(|l| l.strip_prefix("op set g.state "));
    let left = left.unwrap_or_else(|| panic!("the first is not named: {before:#?}"));
    assert!(step.contains(&"step g 1 owes".to_string()), "{step:#?}");
    assert_eq!(
        step.last().unwrap(),
        &format!("edited g set g.state {left}")
    );
    // One that takes long to say what it holds is not waited for: both are one step.
    let (before, step) = two(&preset_patch(&s), "p");
    assert!(
        !before.iter().any(|l| l.starts_with("op set p.state ")),
        "{before:#?}"
    );
    assert!(
        step.contains(&"step p 1 more owes bare=state".to_string()),
        "{step:#?}"
    );
}

#[test]
fn a_state_named_in_the_file_a_moment_ago_is_not_saved_over() {
    let s = Scratch::new("state-outside");
    s.scan();
    let patch = gain_patch(&s, "outside.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let mut mine = Listener::join(&patch);
    for shape in 1..=8 {
        // Another program names a state, as `oj blob add` does, and the
        // engine is asked to save before it has looked at the file.
        let state = format!("ojtest1 value=0.5 shape={shape} played=0");
        let file = s.write("a.state", &state);
        let (ok, said) = s.oj(&["blob", "add", &patch, &file, "g.state"]);
        assert!(ok, "{said}");
        mine.ask("save g");
        // Taken, or refused while the plugin takes the new one.
        let asked = Instant::now();
        while !served.tell(&["save", "g"]).trim_end().ends_with("ok") {
            assert!(asked.elapsed() < Duration::from_secs(20), "never saved");
            std::thread::sleep(Duration::from_millis(50));
        }
        let kept = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
        assert!(
            kept.contains(&format!(" shape={shape} ")),
            "{state}: {kept}"
        );
    }
}

#[test]
fn a_default_never_takes_the_place_of_a_state_the_plugin_is_without() {
    let s = Scratch::new("state-without");
    s.scan();
    let patience = Duration::from_secs(20);
    // One names bytes the plugin does not take, the other bytes that are
    // not here.
    let gone = format!("blob:{}:gone", "ab".repeat(32));
    for (name, there) in [("refused", true), ("missing", false)] {
        let without = |patch: &str, node: &str| {
            match there {
                true => {
                    let file = s.write("other.state", "a state of another version");
                    let (ok, said) = s.oj(&["blob", "add", patch, &file, &format!("{node}.state")]);
                    assert!(ok, "{said}");
                }
                false => {
                    let text = std::fs::read_to_string(patch).unwrap();
                    std::fs::write(patch, format!("{text}set {node}.state {gone}\n")).unwrap();
                }
            }
            let text = std::fs::read_to_string(patch).unwrap();
            let line = text.lines().rfind(|l| l.contains(".state blob:"));
            line.unwrap().to_string()
        };
        let last = |patch: &str| {
            let text = std::fs::read_to_string(patch).unwrap();
            let line = text.lines().rfind(|l| l.contains(".state blob:"));
            line.unwrap().to_string()
        };

        let patch = gain_patch(&s, &format!("{name}.oj"), false);
        let named = without(&patch, "g");
        let mut served = Serving::start(&s, &patch, &[]);
        served.wait_for("plugins", "running", patience);
        let said = served.tell(&["save", "g"]);
        assert!(said.contains("plays without the state"), "{name}: {said}");
        // A knob turned in its window is kept as a value, and is no sound:
        // what else it holds is said not to be kept.
        let listener = Listener::join(&patch);
        served.tell(&["editor-open", "g"]);
        listener.until("edited g ", patience);
        served.tell(&["editor-close", "g"]);
        listener.until("problem what the plugin of g holds is not kept", patience);
        served.stop();
        assert_eq!(last(&patch), named, "{name}");

        // A sound picked for it is the person's, and is kept.
        let patch = gain_patch(&s, &format!("{name}-pick.oj"), false);
        let named = without(&patch, "g");
        let served = Serving::start(&s, &patch, &[]);
        served.wait_for("plugins", "running", patience);
        let mut mine = Listener::join(&patch);
        mine.ask("sound g \"\" \"warm\"");
        mine.until("op set g.state blob:", patience);
        assert_ne!(last(&patch), named, "{name}");
        // From then on that is what it has.
        let said = served.tell(&["save", "g"]);
        assert!(said.trim_end().ends_with("ok"), "{name}: {said}");
    }
}

#[test]
fn a_value_outside_its_range_stays_in_the_plugin_and_is_no_trouble() {
    let s = Scratch::new("editor-sound-wide");
    s.scan();
    let patch = preset_patch(&s);
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let patience = Duration::from_secs(20);
    let mut mine = Listener::join(&patch);
    mine.ask("sound p \"\" \"wide\"");
    let mut heard = mine.until("named p next", patience);
    heard.extend(mine.during(Duration::from_secs(1)));
    assert!(
        heard.contains(&"step p 1 owes bare=state".to_string()),
        "{heard:#?}"
    );
    let wrong = |l: &String| l.contains("not made") || l.starts_with("op set p.gain");
    assert!(!heard.iter().any(wrong), "{heard:#?}");
}

#[test]
fn a_preset_picked_after_a_sound_was_taken_back_at_once_is_a_step() {
    let s = Scratch::new("editor-sound-back");
    s.scan();
    let patch = preset_patch(&s);
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let patience = Duration::from_secs(20);
    let mut mine = Listener::join(&patch);
    mine.during(Duration::from_secs(1));
    mine.ask("sound p \"\" \"warm\"");
    let heard = mine.until("edited p set p.state blob:", patience);
    let held = heard.last().unwrap()["edited p ".len()..].to_string();
    mine.ask("unset p.gain");
    mine.ask(&held);
    mine.during(Duration::from_secs(4));
    mine.ask("editor-open p");
    let heard = mine.until("edited p set p.state blob:", patience);
    assert!(
        heard.iter().any(|l| l.starts_with("step p 2 ")),
        "{heard:#?}"
    );
}

#[test]
fn what_another_client_sets_just_after_a_window_is_no_part_of_its_step() {
    let s = Scratch::new("editor-after");
    s.scan();
    let patch = preset_patch(&s);
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let mut mine = Listener::join(&patch);
    mine.ask("editor-open p");
    let patience = Duration::from_secs(20);
    // The preset's value is not still for long enough to be told yet.
    mine.until("op set p.gain 0.25", patience);
    served.tell(&["set", "p.gain", "0.9"]);
    let mut heard = mine.until("op set p.gain 0.9", patience);
    heard.extend(mine.during(Duration::from_secs(4)));
    let at = |line: &str| heard.iter().position(|l| l == line);
    let theirs = at("op set p.gain 0.9").unwrap();
    // Told before it, or, if the rest of the step was not known yet, not at all.
    assert!(
        at("edited p unset p.gain").is_none_or(|told| told < theirs),
        "{heard:#?}"
    );
    assert!(
        heard.iter().any(|l| l.starts_with("edited p set p.state ")),
        "{heard:#?}"
    );
}

#[test]
fn what_a_plugin_says_of_the_state_it_was_just_given_is_no_edit() {
    let s = Scratch::new("editor-late");
    s.scan();
    let patch = gain_patch(&s, "late.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    served.tell(&["editor-open", "g"]);
    listener.until("edited g ", Duration::from_secs(10));
    listener.during(Duration::from_secs(2));
    served.tell(&["unset", "g.gain"]);
    // It takes the value on its own time and says so, with its editor open.
    // An op made of that would stand in the way of the next undo.
    let own = s.write("own.state", "ojtest1 value=1 late=1.5 shape=0 played=0");
    let (ok, said) = s.oj(&["blob", "add", &patch, &own, "g.state"]);
    assert!(ok, "{said}");
    let heard = listener.during(Duration::from_secs(3));
    assert!(
        heard.iter().all(|l| !l.contains("g.gain 1.5")),
        "{heard:#?}"
    );
    let state = saved_state(&s, &served, &patch, "g");
    assert!(state.starts_with("ojtest1 value=1.5 "), "{state}");
}

#[test]
fn a_change_made_in_a_plugin_editor_counts_while_something_moves_the_dial() {
    let s = Scratch::new("editor-moved");
    s.scan();
    let mut patch = std::fs::read_to_string(gain_patch(&s, "plain.oj", false)).unwrap();
    patch.push_str("node still ctl.scale high=0\nnode sway ctl.sway\nwire still.value -> sway.by\nwire sway.move -> g.gain\n");
    let patch = s.write("moved.oj", &patch);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    let heard = listener.until("edited g ", Duration::from_secs(10));
    assert_eq!(heard.last().unwrap(), "edited g set g.gain 0.5");
    // With what says where the dial is, the change is not one: it comes back.
    served.tell(&["wire", "still.value", "->", "sway.at"]);
    served.tell(&["editor-close", "g"]);
    listener.during(Duration::from_millis(300));
    served.tell(&["editor-open", "g"]);
    let heard = listener.during(Duration::from_millis(1500));
    assert!(
        heard.iter().all(|l| !l.contains("set g.gain")),
        "{heard:#?}"
    );
}

#[test]
fn what_a_plugin_says_of_itself_as_it_starts_is_no_edit() {
    let s = Scratch::new("starts");
    s.scan();
    let kind = "clap.org.openjammer.test.miditone";
    let patch = s.write(
        "starts.oj",
        &format!("node m {kind}\nnode out audio.out\nwire m.audio -> out.audio\n"),
    );
    let before = std::fs::read_to_string(&patch).unwrap();
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let heard = listener.during(Duration::from_millis(1500));
    assert!(heard.iter().all(|l| !l.contains("m.level")), "{heard:#?}");
    // Nobody turned anything: the patch is as it was written.
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), before);
}

const PRESET: &str = "clap.org.openjammer.test.preset";

/// The stored files beside a patch, but for one being written.
fn stored(patch: &str) -> Vec<PathBuf> {
    let files = std::fs::read_dir(format!("{patch}.blobs"));
    (files.into_iter().flatten().flatten().map(|f| f.path()))
        .filter(|f| f.extension().is_none())
        .collect()
}

/// The first line of the state that `text`, a patch, names last.
fn named_state(patch: &str, text: &str) -> String {
    let line = (text.lines().rev())
        .find(|l| l.contains(".state blob:"))
        .unwrap_or_else(|| panic!("no state is named: {text}"));
    let hash = line.split("blob:").nth(1).unwrap().split(':').next();
    let file = Path::new(&format!("{patch}.blobs")).join(hash.unwrap());
    let state = std::fs::read_to_string(file).unwrap();
    state.split('.').take(3).collect::<Vec<_>>().join(".")
}

/// What `line` says of `word=<n>`.
fn count(line: &str, word: &str) -> u64 {
    line.split_whitespace()
        .find_map(|w| w.strip_prefix(word)?.strip_prefix('=')?.parse().ok())
        .unwrap_or_else(|| panic!("no {word}= in {line}"))
}

/// A sine through the preset plugin, whose editor picks a preset.
fn preset_patch(s: &Scratch) -> String {
    s.write(
        "preset.oj",
        &format!(
            "node osc audio.sine freq=440\nnode p {PRESET}\nnode out audio.out\n\
             wire osc.audio -> p.audio\nwire p.audio -> out.audio\n"
        ),
    )
}

#[test]
fn a_preset_picked_in_a_plugin_is_kept_by_itself_and_costs_no_block() {
    let s = Scratch::new("preset");
    s.scan();
    let patch = preset_patch(&s);
    // The plugin takes 600 ms to say its 8 MB of state, and as long to open
    // its editor and to close it. A block that waited for it would be late
    // after 200 ms, and an engine that did would leave the card without sound
    // after 300.
    let mut served = Serving::start_with(
        &s,
        &patch,
        &["--latency", "300"],
        &[("OJ_PLUGIN_DEADLINE_MS", "200")],
    );
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let sound = || {
        let audio = served.tell(&["audio"]);
        let plugins = served.tell(&["plugins"]);
        assert!(plugins.contains("running"), "{plugins}");
        let late = plugins.contains("late=").then(|| count(&plugins, "late"));
        (count(&audio, "underruns"), late.unwrap_or(0))
    };
    let before = sound();
    // Whoever asks for the editor is answered once it is open; the engine
    // hears everyone else meanwhile.
    std::thread::scope(|scope| {
        let asked = scope.spawn(|| served.tell(&["editor-open", "p"]));
        std::thread::sleep(Duration::from_millis(100));
        assert!(served.tell(&["plugins"]).contains("editor=closed"));
        assert!(!asked.is_finished());
        let said = asked.join().unwrap();
        assert!(said.trim_end().ends_with("ok"), "{said}");
    });
    assert!(served.tell(&["plugins"]).contains("editor=open"));
    let heard = listener.until("op set p.state blob:", Duration::from_secs(20));
    // The value it moved is set too: the patch's values go over a state.
    assert!(
        heard.contains(&"op set p.gain 0.25".to_string()),
        "{heard:#?}"
    );
    // Kept once, and not given back: nothing changes any more.
    let after = listener.during(Duration::from_millis(2500));
    assert!(after.iter().all(|l| !l.starts_with("op ")), "{after:#?}");
    // What takes the pick back is told as well, though the patch named
    // nothing before: what the plugin held as its window opened.
    let undo = (heard.iter()).find_map(|l| l.strip_prefix("edited p set "));
    let first = named_state(&patch, undo.unwrap_or_else(|| panic!("{heard:#?}")));
    assert!(first.starts_with("ojtest1 value=1 shape=0 "), "{first}");
    let said = served.tell(&["editor-close", "p"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    assert!(served.tell(&["plugins"]).contains("editor=closed"));
    assert_eq!(sound(), before, "underruns, late blocks");
    let text = std::fs::read_to_string(&patch).unwrap();
    let state = named_state(&patch, &text);
    assert!(
        state.starts_with("ojtest1 value=0.25 shape=1 played=0 given=0 "),
        "{state}"
    );
    // The engine ends: what it kept is what it holds, and stays as it is.
    served.stop();
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), text);
    assert_eq!(stored(&patch).len(), 1);
    // And it is there when the patch is opened again.
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    std::thread::sleep(Duration::from_millis(300));
    served.tell(&["save", "p"]);
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert!(
        state.starts_with("ojtest1 value=0.25 shape=1 played=0 given=1 "),
        "{state}"
    );
}

#[test]
fn the_sounds_a_plugin_says_it_has_are_listed_and_loaded_by_name() {
    let s = Scratch::new("sounds");
    // A sound the person saved, in the home its plugin sees, and one more file.
    let (home, homes) = (s.path("homes/oj-test"), s.path("homes"));
    std::fs::create_dir_all(format!("{home}/sounds/Basses")).unwrap();
    s.write("homes/oj-test/sounds/Basses/My \"low\" one.sound", "");
    s.write("homes/oj-test/sounds/Basses/notes.txt", "");
    let env = [("OJ_PLUGIN_HOMES", homes.as_str())];
    let (ok, said) = s.oj_with(&["plugins", "scan", "--dir", &s.path("clap")], &env);
    assert!(ok, "{said}");
    let patch = preset_patch(&s);
    let served = Serving::start_with(&s, &patch, &[], &env);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let sounds = served.tell(&["sounds"]);
    let lines: Vec<&str> = sounds.lines().filter(|l| l.starts_with("sound ")).collect();
    let [warm, low] = lines[..] else {
        panic!("{sounds}");
    };
    assert_eq!(
        warm,
        format!("sound {PRESET} \"Warm Pad\" \"Openjammer pad\" \"\" \"warm\"")
    );
    let begins = format!(r#"sound {PRESET} "My \"low\" one" "Basses Openjammer pad" ""#);
    let file = low.strip_prefix(&begins).unwrap_or_else(|| panic!("{low}"));

    // One that is not there is said to be missing.
    let listener = Listener::join(&patch);
    served.tell(&["sound", "p", "\"/not/there.sound\"", "\"\""]);
    let heard = listener.until("problem", Duration::from_secs(10));
    assert_eq!(heard.last().unwrap(), "problem node 'p': no such sound");
    // Its window was never opened, and what it holds is kept all the same;
    // so is what it held before, to go back to.
    served.tell(&["sound", "p", "\"\"", "\"warm\""]);
    let mut heard = listener.until("op set p.state blob:", Duration::from_secs(20));
    let back = |l: &String| l.strip_prefix("edited p ").map(str::to_string);
    let before = heard.iter().filter_map(back).find(|l| l.contains(".state"));
    let state = named_state(&patch, &before.expect("what takes it back"));
    assert!(state.starts_with("ojtest1 value=1 shape=0 "), "{state}");
    heard.retain(|l| l.starts_with("op "));
    assert!(
        heard.contains(&"op set p.gain 0.25".to_string()),
        "{heard:#?}"
    );
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert!(state.starts_with("ojtest1 value=0.25 shape=1 "), "{state}");
    // From a file, by what the list said.
    served.tell(&["set", "p.gain", "0.5"]);
    listener.until("op set p.gain 0.5", Duration::from_secs(10));
    served.tell(&[&format!(r#"sound p "{file}"#)]);
    listener.until("op set p.gain 0.25", Duration::from_secs(20));
}

#[test]
#[cfg(target_os = "linux")]
fn a_plugin_asked_for_its_sounds_changes_nothing_of_the_persons() {
    let s = Scratch::new("sounds-read");
    as_sfizz(&s);
    // It has a home from when it played, and a folder of the person's.
    let own = s.0.join("homes/sfizz/sounds");
    let shared = s.0.join("home/.config/SFZTools/sfizz");
    for folder in [&own, &shared] {
        std::fs::create_dir_all(folder).unwrap();
    }
    std::fs::write(own.join("Mine.sound"), "").unwrap();
    // A folder that leads back to itself is read once.
    std::os::unix::fs::symlink(&own, own.join("again")).unwrap();
    let homes = s.path("homes");
    let env = [
        ("OJ_PLUGIN_HOMES", homes.as_str()),
        ("OJ_REQUIRE_SANDBOX", "1"),
    ];
    let (ok, said) = s.oj_with(&["plugins", "scan", "--dir", &s.path("clap")], &env);
    if said.contains("cannot be confined") {
        eprintln!("skipped: this kernel cannot confine the plugin host");
        return;
    }
    assert!(ok, "{said}");
    let listed = std::fs::read_to_string(s.0.join("index/sounds")).unwrap();
    assert_eq!(listed.matches("\tMine\t").count(), 1, "{listed}");
    assert!(!own.join("looked").exists() && !shared.join("looked").exists());
    // The folder was there to be read, by the link in its home.
    let link = s.0.join("homes/sfizz/.config/SFZTools/sfizz");
    assert_eq!(std::fs::read_link(link).unwrap(), shared);
}

#[test]
fn a_preset_is_kept_in_its_turn_and_never_over_what_came_after_it() {
    let s = Scratch::new("preset-turns");
    s.scan();
    let patch = preset_patch(&s);
    let own = s.write("own.state", "ojtest1 value=1 shape=0 played=0");
    let (ok, said) = s.oj(&["blob", "add", &patch, &own, "p.state"]);
    assert!(ok, "{said}");
    let text = std::fs::read_to_string(&patch).unwrap();
    let own = text.lines().find(|l| l.contains("p.state blob:")).unwrap();
    let own = own.trim_start_matches("set ").to_string();
    let served = Serving::start_with(
        &s,
        &patch,
        &["--latency", "300"],
        &[("OJ_PLUGIN_DEADLINE_MS", "200")],
    );
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let patience = Duration::from_secs(20);
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.gain 0.25", patience);
    // Someone else has the patch's turn when the state is to be named: it
    // is named later, and the sound has not waited.
    let underruns = || count(&served.tell(&["audio"]), "underruns");
    let before = underruns();
    let turn = s.hold_turns();
    let heard = listener.during(Duration::from_millis(2500));
    assert!(!heard.iter().any(|l| l.starts_with("op ")), "{heard:#?}");
    assert_eq!(underruns(), before);
    drop(turn);
    listener.until("op set p.state blob:", patience);

    // The same preset once more, after the patch moved its value: the value
    // is the preset's again, though it is what the plugin last told.
    served.tell(&["editor-close", "p"]);
    served.tell(&["set", "p.gain", "0.5"]);
    listener.during(Duration::from_millis(1500));
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.gain 0.25", patience);
    // The plugin is saying its state when the patch gives it another: that
    // one stays.
    std::thread::sleep(Duration::from_millis(1300));
    let said = served.tell(&["set", &own]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    listener.during(Duration::from_millis(2500));
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert_eq!(state, "ojtest1 value=1 shape=0 played=0");
}

#[test]
fn a_preset_picked_just_after_the_plugin_was_given_one_is_kept_too() {
    let s = Scratch::new("preset-soon");
    s.scan();
    let patch = preset_patch(&s);
    // The value is the picked preset's already, so all the plugin says of
    // the pick is that its state changed.
    let own = s.write("own.state", "ojtest1 value=0.25 shape=0 played=0");
    let served = Serving::start(&s, &patch, &["--latency", "300"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let patience = Duration::from_secs(20);
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.state blob:", patience);
    served.tell(&["editor-close", "p"]);
    listener.during(Duration::from_millis(2500));
    // As an undo gives it back, with the next pick right behind it: the
    // editor opens and picks 600 ms after the plugin took it.
    let (ok, said) = s.oj(&["blob", "add", &patch, &own, "p.state"]);
    assert!(ok, "{said}");
    listener.until("reloaded", patience);
    std::thread::sleep(Duration::from_millis(100));
    served.wait_for("plugins", "running", patience);
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.state blob:", patience);
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert!(state.starts_with("ojtest1 value=0.25 shape=1 "), "{state}");
}

#[test]
fn a_plugin_that_takes_long_leaves_the_rest_of_the_patch_playing() {
    let s = Scratch::new("takes-long");
    s.scan();
    let patch = s.write(
        "long.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    let served = Serving::start_with(&s, &patch, &["--latency", "300"], &[]);
    let underruns = || count(&served.tell(&["audio"]), "underruns");
    let before = underruns();
    // It is put in, given one state and then another, and starts anew with
    // that: each takes it 600 ms, twice as long as the sound is ahead.
    let said = served.tell(&["node", "p", PRESET]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    served.wait_for("plugins", "running", Duration::from_secs(20));
    for value in ["0.5", "0.75"] {
        let file = s.write(
            "a.state",
            &format!("ojtest1 value={value} shape=1 played=0"),
        );
        let (ok, said) = s.oj(&["blob", "add", &patch, &file, "p.state"]);
        assert!(ok, "{said}");
        std::thread::sleep(Duration::from_millis(1500));
    }
    assert_eq!(underruns(), before);
    served.tell(&["restart", "p"]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(underruns(), before);
    // It has taken the last of them: until then there is nothing to save.
    let asked = Instant::now();
    loop {
        let said = served.tell(&["save", "p"]);
        if said.trim_end().ends_with("ok") {
            break;
        }
        assert!(asked.elapsed() < Duration::from_secs(20), "{said}");
        std::thread::sleep(Duration::from_millis(100));
    }
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert!(
        state.starts_with("ojtest1 value=0.75 shape=1 played=0 given=1"),
        "{state}"
    );
}

#[test]
fn a_key_let_go_while_a_plugin_takes_a_state_is_let_go() {
    let s = Scratch::new("let-go");
    s.scan();
    let patch = s.write(
        "keys.oj",
        &format!(
            "node k keys.in\nnode t {TONE} level=0.5\nnode out audio.out\n\
             wire k.notes -> t.notes\nwire t.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    served.tell(&["note", "k", "on", "69"]);
    served.wait_for("audio", "sounding=yes", Duration::from_secs(5));
    let state = s.write("slow.state", "ojtest1 value=0.5 shape=1 takes=800");
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "t.state"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(300));
    served.tell(&["note", "k", "off", "69"]);
    served.wait_for("audio", "sounding=no", Duration::from_secs(20));
    // It plays on: the next key is heard.
    served.tell(&["note", "k", "on", "57"]);
    served.wait_for("audio", "sounding=yes", Duration::from_secs(5));
}

#[test]
fn a_plugin_is_kept_when_the_engine_ends_and_only_what_stayed_is() {
    let s = Scratch::new("preset-stop");
    s.scan();
    let patch = preset_patch(&s);
    // Another state the patch named before: a person's own, not touched.
    let own = s.write("own.state", "ojtest1 value=1 shape=0 played=0");
    let (ok, said) = s.oj(&["blob", "add", &patch, &own, "p.state"]);
    assert!(ok, "{said}");
    let mut served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    // The preset is picked 20 ms after the editor opens, and the engine
    // ends before that has settled.
    served.tell(&["editor-open", "p"]);
    std::thread::sleep(Duration::from_millis(300));
    served.stop();
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(text.contains("set p.gain 0.25\n"), "{text}");
    let state = named_state(&patch, &text);
    assert!(state.contains(" shape=1 "), "{state}");
    assert_eq!(stored(&patch).len(), 2);

    // Its window is opened and closed: what it holds is kept at once, and
    // of the states kept on the way only the last one stays.
    let patch = gain_patch(&s, "closed.oj", false);
    let mut served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    for level in ["0.5", "0.75"] {
        served.tell(&["editor-open", "g"]);
        listener.until("edited g ", Duration::from_secs(10));
        served.tell(&["set", "g.gain", level]);
        // The value the editor gave can hold against the patch's for a second.
        std::thread::sleep(Duration::from_millis(1200));
        served.tell(&["editor-close", "g"]);
        listener.until("op set g.state blob:", Duration::from_secs(10));
    }
    assert_eq!(stored(&patch).len(), 2);
    served.stop();
    assert_eq!(stored(&patch).len(), 1);
    let state = named_state(&patch, &std::fs::read_to_string(&patch).unwrap());
    assert!(state.starts_with("ojtest1 value=0.75 "), "{state}");
}

#[test]
fn a_port_the_patch_says_nothing_of_is_as_the_state_has_it() {
    let s = Scratch::new("state-ports");
    s.scan();
    // A plugin that loaded a preset may say nothing of the ports it moved.
    let state = s.write("quiet.state", "ojtest1 value=0.25 shape=0 played=0");
    let patch = s.write(
        "quiet.oj",
        &format!(
            "node osc audio.sine freq=440\nnode g {GAIN}\nnode out audio.out\n\
             wire osc.audio -> g.audio\nwire g.audio -> out.audio\n"
        ),
    );
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "g.state"]);
    assert!(ok, "{said}");
    let loudest = || {
        let (ok, said, got, _) = s.render(&patch, "0.1");
        assert!(ok, "{said}");
        got.iter().fold(0.0f32, |most, x| most.max(x.abs()))
    };
    let quiet = loudest();
    assert!((0.0..0.26).contains(&quiet) && quiet > 0.0, "{quiet}");
    // The patch has the last word on one it gives a value, the default too.
    let mut served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let settle = || std::thread::sleep(Duration::from_millis(300));
    let value = || saved_state(&s, &served, &patch, "g");
    settle();
    assert!(value().starts_with("ojtest1 value=0.25 "));
    served.tell(&["set", "g.gain", "1"]);
    settle();
    assert!(value().starts_with("ojtest1 value=1 "));
    served.tell(&["set", "g.gain", "0.5"]);
    settle();
    assert!(value().starts_with("ojtest1 value=0.5 "));
    // Taken back, it is the default, and the state that said 0.5 is kept
    // again by itself, so that it is the default when opened again too.
    let listener = Listener::join(&patch);
    served.tell(&["unset", "g.gain"]);
    listener.until("op set g.state blob:", Duration::from_secs(10));
    served.stop();
    let text = std::fs::read_to_string(&patch).unwrap();
    let state = named_state(&patch, &text);
    assert!(state.starts_with("ojtest1 value=1 "), "{state}");
    assert!((loudest() - 4.0 * quiet).abs() < 0.01);
}

#[test]
fn a_preset_picked_in_a_plugin_inside_a_group_is_kept_there() {
    let s = Scratch::new("preset-group");
    s.scan();
    std::fs::create_dir_all(s.0.join("kinds/wrap")).unwrap();
    s.write(
        "kinds/wrap/kind.oj",
        "kind wrap\nin audio stream -> p.audio\nout audio stream <- p.audio\n",
    );
    s.write("kinds/wrap/patch.oj", &format!("node p {PRESET}\n"));
    s.write("kinds/wrap/README.md", "The preset plugin, wrapped.\n");
    let patch = s.write(
        "outer.oj",
        "node osc audio.sine\nnode w wrap\nnode out audio.out\n\
         wire osc.audio -> w.audio\nwire w.audio -> out.audio\n",
    );
    let mut served = Serving::start_with(
        &s,
        &patch,
        &["--latency", "300"],
        &[("OJ_PLUGIN_DEADLINE_MS", "200")],
    );
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    let said = served.tell(&["editor-open", "w/p"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    // Said right after the op that names what it holds.
    let word = "named w/p";
    let heard = listener.until(word, Duration::from_secs(20));
    assert!(
        heard.contains(&"inside wrap set p.gain 0.25".to_string()),
        "{heard:#?}"
    );
    let after = listener.during(Duration::from_millis(2500));
    assert!(
        after.iter().all(|l| !l.starts_with("inside ")),
        "{after:#?}"
    );
    let inner = std::fs::read_to_string(s.0.join("kinds/wrap/patch.oj")).unwrap();
    let state = named_state(&patch, &inner);
    assert!(
        state.starts_with("ojtest1 value=0.25 shape=1 played=0 given=0 "),
        "{state}"
    );
    // What it holds next takes the place of that once the engine ends.
    served.tell(&["inside", "wrap", "set", "p.gain", "0.5"]);
    std::thread::sleep(Duration::from_millis(200));
    served.tell(&["editor-close", "w/p"]);
    listener.until(word, Duration::from_secs(20));
    // Both, and what it held before anything was done, to go back to.
    assert_eq!(stored(&patch).len(), 3);
    // The plugin starts anew while its preset's value waits for someone
    // else's turn at the patch: neither the restart nor the sound, which
    // the same thread makes, waits with it. The value is set after.
    let turn = s.hold_turns();
    served.tell(&["editor-open", "w/p"]);
    std::thread::sleep(Duration::from_millis(900));
    let (go, waited) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let given_up = waited.recv_timeout(Duration::from_secs(20)).is_err();
        drop(turn);
        given_up
    });
    let said = served.tell(&["restart", "w/p"]);
    let _ = go.send(());
    assert!(said.trim_end().ends_with("ok"), "{said}");
    assert!(!holder.join().unwrap(), "the restart waited for the turn");
    listener.until("inside wrap set p.gain 0.25", Duration::from_secs(20));
    served.stop();
    assert_eq!(stored(&patch).len(), 1);
    let inner = std::fs::read_to_string(s.0.join("kinds/wrap/patch.oj")).unwrap();
    let state = named_state(&patch, &inner);
    assert!(state.starts_with("ojtest1 value=0.5 "), "{state}");
    // The bytes are the patch's to keep, though only the kind names them.
    let (ok, said) = s.oj(&["blob", "gc", &patch]);
    assert!(ok && said.contains("0 file(s) removed"), "{said}");
}

/// A patch with a plugin of `kind` as `p` inside the group `w`, of its kind.
fn wrapped(s: &Scratch, wrap: &str, kind: &str) -> String {
    std::fs::create_dir_all(s.0.join("kinds").join(wrap)).unwrap();
    s.write(
        &format!("kinds/{wrap}/kind.oj"),
        &format!("kind {wrap}\nin audio stream -> p.audio\nout audio stream <- p.audio\n"),
    );
    s.write(
        &format!("kinds/{wrap}/patch.oj"),
        &format!("node p {kind}\n"),
    );
    s.write(
        &format!("kinds/{wrap}/README.md"),
        "A plugin, wrapped, for a test.\n",
    );
    s.write(
        &format!("{wrap}.oj"),
        &format!(
            "node osc audio.sine\nnode w {wrap}\nnode out audio.out\n\
             wire osc.audio -> w.audio\nwire w.audio -> out.audio\n"
        ),
    )
}

#[test]
fn what_is_done_to_a_plugin_inside_a_group_is_a_step_too() {
    let s = Scratch::new("group-steps");
    s.scan();
    let patience = Duration::from_secs(20);
    let edited = |heard: &[String]| -> Vec<String> {
        (heard.iter())
            .filter_map(|l| l.strip_prefix("edited w/p "))
            .map(String::from)
            .collect()
    };

    // A knob turned in its window, one that is an input and one that is not.
    for (wrap, kind, port, set) in [
        ("knob", GAIN, "gain", "0.25"),
        ("many", MANY, "more", "\"level_150=0.75\""),
    ] {
        let patch = wrapped(&s, wrap, kind);
        let served = Serving::start(&s, &patch, &[]);
        served.wait_for("plugins", "running", patience);
        let mut mine = Listener::join(&patch);
        mine.ask("editor-open w/p");
        let heard = mine.until("edited w/p ", patience);
        assert!(
            heard.contains(&format!("inside {wrap} set p.{port} {set}")),
            "{heard:#?}"
        );
        assert!(
            heard.contains(&format!("step w/p 1 bare={port}")),
            "{heard:#?}"
        );
        let undo = edited(&heard);
        assert_eq!(undo.len(), 1, "{heard:#?}");
        assert!(
            undo[0].starts_with(&format!("inside {wrap} set p.{port} ")),
            "{undo:?}"
        );
        // What it holds is named by itself, and is nobody's step.
        let later = mine.until("named w/p", patience);
        assert!(edited(&later).is_empty(), "{later:#?}");
        mine.ask(&undo[0]);
        mine.until(&undo[0], patience);
    }

    // A sound asked for, and another right after it: each goes back to what
    // was there before it.
    let patch = wrapped(&s, "sound", GAIN);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", patience);
    let mut mine = Listener::join(&patch);
    let state = |line: &str| {
        let hash = line.split("blob:").nth(1).unwrap().split(':').next();
        let file = Path::new(&format!("{patch}.blobs")).join(hash.unwrap());
        std::fs::read_to_string(file).unwrap()
    };
    let word = "edited w/p inside sound set p.state blob:";
    mine.ask("sound w/p \"\" \"warm\"");
    let first = mine.until(word, patience);
    let before = edited(&first).pop().unwrap();
    assert!(state(&before).contains(" shape=0 "), "{first:#?}");
    mine.ask("sound w/p \"\" \"wide\"");
    let second = mine.until(word, patience);
    let warm = edited(&second).pop().unwrap();
    assert!(state(&warm).contains(" shape=1 "), "{second:#?}");
    assert!(!second.iter().any(|l| l.contains(" more")), "{second:#?}");
    mine.until("named w/p", patience);
    for undo in [&warm, &before] {
        mine.ask(undo);
        mine.until(undo, patience);
        mine.during(Duration::from_millis(1500));
        let inner = std::fs::read_to_string(s.0.join("kinds/sound/patch.oj")).unwrap();
        assert!(
            inner.trim_end().ends_with(undo.rsplit(' ').next().unwrap()),
            "{undo}: {inner}"
        );
    }
}

/// A knob that a group has on its front is that one's in the plugin's window
/// too: turned there, it is turned on the group, and stays where it is.
#[test]
fn a_knob_on_the_front_of_a_group_is_turned_in_the_window_of_its_plugin() {
    let s = Scratch::new("group-front");
    s.scan();
    let patience = Duration::from_secs(20);
    let turn = "in turn value number default=1 min=0 max=2 ->";
    let audio = "in audio stream -> g.audio\nout audio stream <- g.audio\n";
    let front = wrapped(&s, "front", GAIN);
    let kind = s.0.join("kinds/front/kind.oj");
    let said = std::fs::read_to_string(&kind).unwrap();
    std::fs::write(&kind, format!("{said}{turn} p.gain\n")).unwrap();
    // The same in a group around it, that has it on its own front, or not.
    let around = |wrap: &str, more: &str| {
        let patch = wrapped(&s, wrap, "front");
        s.write(
            &format!("kinds/{wrap}/kind.oj"),
            &format!("kind {wrap}\n{audio}{more}"),
        );
        s.write(&format!("kinds/{wrap}/patch.oj"), "node g front\n");
        patch
    };
    let deep = around("deep", &format!("{turn} g.turn\n"));
    let half = around("half", "");
    for (patch, window, set, told, bare) in [
        (&front, "w/p", "set w.turn", "op ", "w.turn"),
        (&deep, "w/g/p", "set w.turn", "op ", "w.turn"),
        (&half, "w/g/p", "inside half set g.turn", "", "w/g.turn"),
    ] {
        let served = Serving::start(&s, patch, &[]);
        served.wait_for("plugins", "running", patience);
        let mut mine = Listener::join(patch);
        mine.ask(&format!("editor-open {window}"));
        let word = format!("edited {window} ");
        let heard = mine.until(&word, patience);
        assert!(heard.contains(&format!("{told}{set} 0.25")), "{heard:#?}");
        let step = format!("step {window} 1 bare={bare}");
        assert!(heard.contains(&step), "{heard:#?}");
        let undo = heard.last().unwrap().strip_prefix(&word).unwrap();
        assert_eq!(undo, set.replace("set ", "unset "));
        // Nothing sets it back.
        let later = mine.during(Duration::from_millis(1500));
        assert!(!later.iter().any(|l| l.contains(set)), "{later:#?}");
        mine.ask(undo);
        mine.until(&format!("{told}{undo}"), patience);
    }
}

#[test]
fn a_sound_taken_back_at_once_inside_a_group_leaves_none_of_its_values() {
    let s = Scratch::new("group-back");
    s.scan();
    let patience = Duration::from_secs(20);
    let patch = wrapped(&s, "wrap", PRESET);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", patience);
    let mut mine = Listener::join(&patch);
    let pad = "sound w/p \"\" \"warm\"";
    let word = "edited w/p inside wrap set p.state blob:";
    mine.ask(pad);
    let heard = mine.until(word, patience);
    let before = heard.last().unwrap().split("w/p ").nth(1).unwrap();
    mine.until("named w/p", patience);
    // As it was, with nothing said of the gain.
    mine.ask(before);
    mine.during(Duration::from_millis(1500));
    mine.ask("inside wrap unset p.gain");
    mine.during(Duration::from_millis(1500));
    // The last that was said of an input: each op is a line at the end.
    let last = |port: &str| {
        let inner = std::fs::read_to_string(s.0.join("kinds/wrap/patch.oj")).unwrap();
        let lines = inner.lines().rev();
        lines
            .map(String::from)
            .find(|l| l.contains(&format!("set p.{port}")))
    };
    assert_eq!(last("gain").as_deref(), Some("unset p.gain"));

    // Its value has come, and is not set before it is still.
    let state = before.strip_prefix("inside wrap ");
    for wait in [100, 250, 400] {
        mine.ask(pad);
        let mut heard = mine.during(Duration::from_millis(wait));
        mine.ask(before);
        heard.extend(mine.during(Duration::from_millis(3000)));
        assert_eq!(last("state").as_deref(), state, "{wait}: {heard:#?}");
        let gain = last("gain");
        assert_eq!(gain.as_deref(), Some("unset p.gain"), "{wait}: {heard:#?}");
    }
}

#[cfg(unix)]
#[test]
fn a_kind_that_is_not_changed_from_here_gives_no_step() {
    let s = Scratch::new("group-shared");
    s.scan();
    let patience = Duration::from_secs(20);
    let patch = wrapped(&s, "shared", GAIN);
    // Another project's, reached through a link.
    std::fs::create_dir_all(s.0.join("elsewhere")).unwrap();
    std::fs::rename(s.0.join("kinds/shared"), s.0.join("elsewhere/shared")).unwrap();
    std::os::unix::fs::symlink(s.0.join("elsewhere/shared"), s.0.join("kinds/shared")).unwrap();
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", patience);
    let mut mine = Listener::join(&patch);
    mine.ask("sound w/p \"\" \"warm\"");
    let mut heard = mine.until("sounded w/p", patience);
    heard.extend(mine.during(Duration::from_millis(2500)));
    let undone = |l: &String| l.starts_with("step ") || l.starts_with("edited ");
    assert!(!heard.iter().any(undone), "{heard:#?}");
}

#[test]
fn a_kept_preset_outlives_an_engine_that_ends_while_its_plugin_opens() {
    let s = Scratch::new("ends-opening");
    s.scan();
    let patch = s.write(
        "p.oj",
        &format!(
            "node osc audio.sine\nnode p {PRESET}\nnode out audio.out\n\
             wire osc.audio -> p.audio\nwire p.audio -> out.audio\n"
        ),
    );
    let mut served = Serving::start_with(
        &s,
        &patch,
        &["--latency", "300"],
        &[("OJ_PLUGIN_DEADLINE_MS", "200")],
    );
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.state blob:", Duration::from_secs(20));
    let kept = |patch: &str| named_state(patch, &std::fs::read_to_string(patch).unwrap());
    let before = kept(&patch);
    assert!(before.contains(" shape=1 "), "{before}");
    // It starts anew, an edit has it open while the patch plays on, and the
    // engine ends before its next block: what it holds then is its default.
    let mut listener = listener;
    let said = b"restart p\nnode more audio.sine\nstop\n";
    listener.write.write_all(said).unwrap();
    listener.write.flush().unwrap();
    served.ended();
    let after = kept(&patch);
    assert!(after.contains(" shape=1 "), "{after}");
}

#[test]
fn a_state_named_as_the_engine_ends_is_not_undone_by_the_one_before_it() {
    let s = Scratch::new("ends-given");
    s.scan();
    let patch = preset_patch(&s);
    let mut served = Serving::start_with(
        &s,
        &patch,
        &["--latency", "300"],
        &[("OJ_PLUGIN_DEADLINE_MS", "200")],
    );
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let mut listener = Listener::join(&patch);
    served.tell(&["editor-open", "p"]);
    listener.until("op set p.state blob:", Duration::from_secs(20));
    let text = std::fs::read_to_string(&patch).unwrap();
    let line = (text.lines())
        .find(|l| l.contains("p.state blob:"))
        .unwrap();
    let picked = line.to_string();
    // The plugin is still taking one state when the picked one is named
    // again, and gets no block to take that in.
    let other = s.write("other.state", "ojtest1 value=0.75 shape=0 ");
    let (ok, said) = s.oj(&["blob", "add", &patch, &other, "p.state"]);
    assert!(ok, "{said}");
    std::thread::sleep(Duration::from_millis(150));
    let said = format!("{picked}\nstop\n");
    listener.write.write_all(said.as_bytes()).unwrap();
    listener.write.flush().unwrap();
    served.ended();
    let text = std::fs::read_to_string(&patch).unwrap();
    let after = named_state(&patch, &text);
    assert!(after.starts_with("ojtest1 value=0.25 "), "{after}");
}

#[test]
fn a_patch_starts_once_its_plugins_have_their_states() {
    let s = Scratch::new("starts-given");
    s.scan();
    let patch = s.write(
        "slow.oj",
        &format!("node t {TONE}\nnode out audio.out\nwire t.audio -> out.audio\n"),
    );
    let state = s.write("slow.state", "ojtest1 value=0.5 shape=1 takes=3000");
    let (ok, said) = s.oj(&["blob", "add", &patch, &state, "t.state"]);
    assert!(ok, "{said}");
    let began = Instant::now();
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let took = began.elapsed();
    assert!(took >= Duration::from_secs(3), "it started after {took:?}");
}

/// A display no X server is on: no socket for it in the file system, none
/// in the abstract namespace and no TCP port.
fn unused_display() -> String {
    let unix = std::fs::read_to_string("/proc/net/unix").unwrap_or_default();
    let tcp = std::fs::read_to_string("/proc/net/tcp").unwrap_or_default()
        + &std::fs::read_to_string("/proc/net/tcp6").unwrap_or_default();
    (90..1000)
        .find(|n| {
            let socket = format!("/tmp/.X11-unix/X{n}");
            let port = format!(":{:04X} ", 6000 + n);
            !Path::new(&socket).exists() && !unix.contains(&socket) && !tcp.contains(&port)
        })
        .map(|n| format!(":{n}"))
        .expect("a display number nothing uses")
}

#[test]
fn an_editor_opens_as_a_stub_when_the_display_cannot_be_reached() {
    let s = Scratch::new("no-display");
    s.scan();
    let patch = gain_patch(&s, "g.oj", false);
    // A display is named, and nothing answers there.
    let display = unused_display();
    let served = Serving::start_with(&s, &patch, &[], &[("DISPLAY", display.as_str())]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    let said = served.tell(&["plugins"]);
    assert!(
        said.contains("running") && said.contains("editor=open"),
        "{said}"
    );
}

#[test]
fn an_editor_window_the_person_closes_is_told_closed() {
    let s = Scratch::new("editor-closes");
    s.scan();
    // The delay's editor turns its level to 0.5 and then closes itself, as
    // a person closing the window does.
    let patch = s.write(
        "d.oj",
        &format!(
            "node osc audio.sine freq=440\nnode d {DELAY}\nnode out audio.out\n\
             wire osc.audio -> d.audio\nwire d.audio -> out.audio\n"
        ),
    );
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    served.tell(&["editor-open", "d"]);
    let heard = listener.until("editor d closed", Duration::from_secs(10));
    let heard = [heard, listener.during(Duration::from_millis(800))].concat();
    // The patch gave the level nothing: undoing gives it what it had.
    assert!(
        heard.contains(&"edited d set d.level 1".to_string()),
        "{heard:#?}"
    );
    let said = served.tell(&["plugins"]);
    assert!(said.contains("editor=closed"), "{said}");
}

#[test]
fn a_wired_parameter_keeps_its_wire_when_the_editor_turns_it() {
    let s = Scratch::new("editor-wired");
    s.scan();
    let patch = gain_patch(&s, "wired.oj", true);
    let before = std::fs::read_to_string(&patch).unwrap();
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    // The editor opens, so that it does turn its control.
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    let heard = listener.during(Duration::from_millis(2500));
    assert!(heard.contains(&"editor g open".to_string()), "{heard:#?}");
    assert!(
        heard
            .iter()
            .all(|l| !l.starts_with("op ") && !l.starts_with("edited ")),
        "the wire has the last word: {heard:#?}"
    );
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), before);
    // And the plugin is back on the wire's value once the editor's has had
    // its moment.
    served.tell(&["save", "g"]);
    let text = std::fs::read_to_string(&patch).unwrap();
    let hash = text.lines().last().unwrap().split("blob:").nth(1).unwrap();
    let hash = hash.split(':').next().unwrap();
    let state = std::fs::read_to_string(s.0.join("wired.oj.blobs").join(hash)).unwrap();
    assert!(state.starts_with("ojtest1 value=0.5 "), "{state}");
}

#[test]
#[ignore = "needs Xvfb, which CI does not have: run with `cargo test -- --ignored`"]
fn an_editor_floats_in_a_window_of_its_own_on_a_display() {
    let s = Scratch::new("editor-x11");
    s.scan();
    // A display of its own, on a number no one else uses.
    let number = 90 + std::process::id() % 100;
    let display = format!(":{number}");
    let mut xvfb = Command::new("Xvfb")
        .args([display.as_str(), "-screen", "0", "640x480x24"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("Xvfb starts");
    struct Ends<'a>(&'a mut Child);
    impl Drop for Ends<'_> {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let _ends = Ends(&mut xvfb);
    let examples = built().0.parent().unwrap().join("examples");
    let status = Command::new(env!("CARGO"))
        .args(["build", "-q", "-p", "oj-plugtest", "--example", "xwindows"])
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
        .status()
        .unwrap();
    assert!(status.success());
    let windows = || -> String {
        let out = Command::new(examples.join("xwindows"))
            .env("DISPLAY", &display)
            .output()
            .unwrap();
        // A list it could not get is not an empty one.
        assert!(out.status.success(), "{out:?}");
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    let began = Instant::now();
    while Command::new(examples.join("xwindows"))
        .env("DISPLAY", &display)
        .output()
        .map_or(true, |o| !o.status.success())
    {
        assert!(began.elapsed().as_secs() < 10, "Xvfb never answered");
        std::thread::sleep(Duration::from_millis(50));
    }
    let patch = gain_patch(&s, "x.oj", false);
    let child = s
        .command(
            &["serve", &patch, "--device", "null"],
            &[("OJ_PLUGIN_DEADLINE_MS", "1000"), ("DISPLAY", &display)],
        )
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let served = Serving {
        child,
        patch: patch.clone(),
        scratch: &s,
    };
    let sock = format!("{patch}.sock");
    while !Path::new(&sock).exists() {
        assert!(began.elapsed().as_secs() < 60);
        std::thread::sleep(Duration::from_millis(20));
    }
    served.wait_for("plugins", "running", Duration::from_secs(20));
    assert!(!windows().contains("Test Gain"));
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.trim_end().ends_with("ok"), "{said}");
    // A window of the plugin's own, titled with the node and the plugin.
    assert!(
        windows().lines().any(|w| w == "g - Test Gain (Openjammer)"),
        "{}",
        windows()
    );
    served.tell(&["editor-close", "g"]);
    assert!(!windows().contains("Test Gain"), "{}", windows());
}

#[test]
fn a_served_patch_scans_for_plugins_and_tries_a_left_out_file_again() {
    let s = Scratch::new("served-scan");
    let crashing = s.0.join("clap/crash-on-scan.clap");
    std::fs::copy(&built().1, &crashing).unwrap();
    let patch = s.write(
        "p.oj",
        "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n",
    );
    // Only the scratch folder: the plugins installed on this computer are
    // not scanned, so the counts below are the test's own. A folder of
    // `CLAP_PATH` is passed over too.
    let clap = s.path("clap");
    std::fs::create_dir_all(s.0.join("elsewhere")).unwrap();
    std::fs::copy(&built().1, s.0.join("elsewhere/other.clap")).unwrap();
    let elsewhere = s.path("elsewhere");
    let addons = s.path("addons");
    let served = Serving::start_with(
        &s,
        &patch,
        &[],
        &[
            ("OJ_CLAP_DIRS", clap.as_str()),
            ("CLAP_PATH", elsewhere.as_str()),
            ("OJ_ADDONS", addons.as_str()),
        ],
    );
    let listener = Listener::join(&patch);
    // With no plugin add-on on there is nothing to look for.
    let refused = served.tell(&["scan"]);
    assert!(refused.contains("why add the CLAP, VST3"), "{refused}");
    served.tell(&["addon", "add", "clap"]);
    // Nothing is known yet: the kinds have no plugin.
    assert!(!served.tell(&["kinds"]).contains(GAIN));
    let said = served.tell(&["scan"]);
    assert!(
        said.contains("scanning") && said.trim_end().ends_with("ok"),
        "{said}"
    );
    let heard = listener.until("scanned ", Duration::from_secs(60));
    // The file as the scan names it: found, made canonical, said as text.
    let named = crashing.canonicalize().unwrap_or_else(|_| crashing.clone());
    let left_out = format!(
        "left-out {} \"it crashed while loading",
        oj_core::Const::Text(named.display().to_string())
    );
    assert!(heard.iter().any(|l| l.starts_with(&left_out)), "{heard:#?}");
    assert!(
        heard.contains(&"scanned kinds=11 probed=2 known=0 left-out=1".to_string()),
        "{heard:#?}"
    );
    // The patch runs on the kinds the scan made, with their features.
    let kinds = served.tell(&["kinds"]);
    assert!(
        kinds.contains("\"id\":\"org.openjammer.test.gain\"")
            && kinds.contains("\"features\":[\"audio-effect\",\"stereo\"]"),
        "{kinds}"
    );
    let added = served.tell(&["node", "g", GAIN]);
    assert!(added.trim_end().ends_with("ok"), "{added}");
    // Again: nothing that did not change is probed, the left-out file
    // neither, until it is named to be tried again, or all are.
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.contains(&"scanned kinds=11 probed=0 known=2 left-out=1".to_string()),
        "{heard:#?}"
    );
    let file = named.display().to_string();
    served.tell(&["scan", "retry", &file]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.contains(&"scanned kinds=11 probed=1 known=1 left-out=1".to_string()),
        "{heard:#?}"
    );
    served.tell(&["scan", "retry", "all"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.contains(&"scanned kinds=11 probed=1 known=1 left-out=1".to_string()),
        "{heard:#?}"
    );
    // A file that is fixed comes back on a retry.
    std::fs::copy(&built().1, s.0.join("clap/fixed.clap")).unwrap();
    std::fs::remove_file(&crashing).unwrap();
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.iter().all(|l| !l.starts_with("left-out")),
        "{heard:#?}"
    );
    assert!(served.tell(&["plugins"]).contains(GAIN));
    // With another format's add-on in its place, the CLAPs found stay: a
    // patch runs with what it uses, on or off.
    served.tell(&["addon", "add", "vst3"]);
    served.tell(&["addon", "remove", "clap"]);
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.contains(&"scanned kinds=0 probed=0 known=0 left-out=0".to_string()),
        "{heard:#?}"
    );
    assert!(served.tell(&["kinds"]).contains("\"addon\":\"clap\""));
    assert!(served.tell(&["check"]).trim_end().ends_with("ok"));
    // And they are known still once it is back.
    served.tell(&["addon", "add", "clap"]);
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(
        heard.contains(&"scanned kinds=11 probed=0 known=2 left-out=0".to_string()),
        "{heard:#?}"
    );
}

#[test]
fn a_plugin_that_is_waited_for_is_there_before_the_scan_ends() {
    let s = Scratch::new("served-scan-first");
    // Two files with one plugin: which of them wins stays as it is.
    let wanted = s.0.join("clap/z last.clap");
    std::fs::copy(&built().1, &wanted).unwrap();
    let wanted = wanted.canonicalize().unwrap().display().to_string();
    // The other one, by a name that is not the one the scan has for it.
    let other = format!("{}/../clap/oj-test.clap", s.path("clap"));
    let clap = s.path("clap");
    let addons = s.path("addons");
    // Its name is known without loading it.
    let (ok, files) = s.oj(&["plugins", "files", "--json", "--dir", &clap]);
    let named = format!("[\"clap\",{}]", oj_core::json::quote(&wanted));
    assert!(ok && files.contains(&named), "{files}");
    let patch = s.write("p.oj", "node out audio.out\n");
    let envs = [("OJ_CLAP_DIRS", &*clap), ("OJ_ADDONS", &*addons)];
    let served = Serving::start_with(&s, &patch, &[], &envs);
    let listener = Listener::join(&patch);
    served.tell(&["addon", "add", "clap"]);
    for probed in [2, 0] {
        let [first, second] =
            [&wanted, &other].map(|file| oj_core::Const::Text(file.clone()).to_string());
        served.tell(&["scan", "first", &first, &second]);
        for file in [first, second] {
            let heard = listener.until("found ", Duration::from_secs(60));
            let found = heard.last().unwrap();
            assert!(
                found.starts_with(&format!("found {file} "))
                    && found.split(' ').any(|kind| kind == GAIN),
                "{found}"
            );
        }
        let heard = listener.until("scanned ", Duration::from_secs(60));
        assert_eq!(
            heard.last().unwrap(),
            &format!(
                "scanned kinds=11 probed={probed} known={} left-out=0",
                2 - probed
            )
        );
    }
    let added = served.tell(&["node", "g", GAIN]);
    assert!(added.trim_end().ends_with("ok"), "{added}");
    // One that is not there is not waited for.
    served.tell(&["scan", "first", "\"/not/there.clap\""]);
    let heard = listener.until("scanned ", Duration::from_secs(60));
    assert!(heard.iter().all(|l| !l.starts_with("found ")), "{heard:#?}");
}

#[test]
fn a_served_scan_in_the_locked_mode_says_why_it_did_not_scan() {
    let s = Scratch::new("served-scan-locked");
    // An empty patch: the locked mode runs no kind it was not told to pin.
    let patch = s.write("p.oj", "");
    let addons = s.write("addons", "add clap\n");
    let served = Serving::start_with(
        &s,
        &patch,
        &[],
        &[("OJ_TRUST", "locked"), ("OJ_ADDONS", addons.as_str())],
    );
    let listener = Listener::join(&patch);
    served.tell(&["scan"]);
    let heard = listener.until("scanned ", Duration::from_secs(20));
    assert!(
        heard
            .last()
            .is_some_and(|l| l.starts_with("scanned failed \"the trust mode is locked")),
        "{heard:#?}"
    );
}

#[test]
fn opening_an_open_editor_shows_it_again() {
    let s = Scratch::new("editor-again");
    s.scan();
    let patch = gain_patch(&s, "g.oj", false);
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    let listener = Listener::join(&patch);
    for _ in 0..2 {
        let said = served.tell(&["editor-open", "g"]);
        assert!(said.trim_end().ends_with("ok"), "{said}");
        listener.until("editor g open", Duration::from_secs(10));
    }
    let said = served.tell(&["plugins"]);
    assert!(said.contains("editor=open"), "{said}");
    served.tell(&["editor-close", "g"]);
    listener.until("editor g closed", Duration::from_secs(10));
}

/// `from`, a file or a folder with all in it, copied to `to`.
#[cfg(not(unix))]
fn copy_all(from: &Path, to: &Path) {
    if from.is_dir() {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            copy_all(&entry.path(), &to.join(entry.file_name()));
        }
    } else {
        std::fs::copy(from, to).unwrap();
    }
}

/// Free plugins people use, each as a node with nothing set: an instrument is
/// heard when it is played, and an effect lets a sound through.
/// `OJ_FREE_PLUGINS` names a folder with one folder for each project
/// (`scripts/ci/fetch-plugins.sh` with `tests/fixtures/free-plugins.toml`),
/// and `OJ_TEST_JUCE_HOST` the host for the VST3s among them. Without the
/// first it says so and passes: no such plugin ships with the tests.
#[test]
fn a_free_plugin_with_nothing_set_is_heard() {
    let Some(folder) = std::env::var_os("OJ_FREE_PLUGINS") else {
        eprintln!("OJ_FREE_PLUGINS is not set: no free plugin to play");
        return;
    };
    let host = std::env::var("OJ_TEST_JUCE_HOST").ok();
    let env: Vec<(&str, &str)> = host.iter().map(|h| ("OJ_PLUGHOST", h.as_str())).collect();
    let mut wrong = Vec::new();
    let mut played = 0;
    for project in std::fs::read_dir(&folder).unwrap() {
        let project = project.unwrap().path();
        let s = Scratch::new("free");
        let (ok, said) = s.oj_with(
            &["plugins", "scan", "--dir", &project.display().to_string()],
            &env,
        );
        assert!(ok, "{said}");
        let kinds: Vec<(&str, bool)> = said
            .lines()
            .filter(|line| line.starts_with("clap.") || line.starts_with("vst3."))
            .map(|line| {
                let kind = line.split_whitespace().next().unwrap();
                (kind, line.ends_with(", an instrument"))
            })
            .collect();
        if kinds.is_empty() {
            wrong.push(format!("{}: no plugin in it: {said}", project.display()));
        }
        for (kind, instrument) in kinds {
            let into = match instrument {
                true => {
                    "node beat ctl.pulse rate=4\nnode steps note.steps s1=57 s2=60 s3=64 s4=69\n\
                     wire beat.tick -> steps.step\nwire steps.notes -> it.notes\n"
                }
                false => "node saw audio.saw freq=110 level=0.2\nwire saw.audio -> it.audio\n",
            };
            let patch = s.write(
                "free.oj",
                &format!("node it {kind}\nnode out audio.out\n{into}wire it.audio -> out.audio\n"),
            );
            let out = s.path("free.wav");
            let (ok, said) = s.oj_with(&["render", &patch, "--seconds", "3", "--out", &out], &env);
            if !ok || said.contains("stopped:") {
                wrong.push(format!("{kind}: {said}"));
                continue;
            }
            let (samples, _) = read_wav(Path::new(&out));
            let loudest = samples.iter().fold(0.0f32, |most, s| most.max(s.abs()));
            // NaN is no loudness either.
            if !samples.iter().all(|s| s.is_finite()) || loudest < 0.01 {
                wrong.push(format!(
                    "{kind} is not heard: its loudest sample is {loudest}"
                ));
            }
            played += 1;
        }
    }
    eprintln!("{played} plugins played");
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert!(played > 0, "no plugin in {}", folder.display());
}

/// A real VST3 instrument as a node, through a plugin host built with JUCE:
/// `OJ_TEST_VST3` names the bundle and `OJ_TEST_JUCE_HOST` the host
/// (`cargo build -p oj-plughost --features juce`, copied out of the target
/// folder: these tests build `oj-plughost` without JUCE over it). Without
/// them it says so and passes: no VST3 ships with the tests.
#[test]
fn a_real_vst3_instrument_is_a_node_like_any_other() {
    let (Some(bundle), Some(host)) = (
        std::env::var_os("OJ_TEST_VST3"),
        std::env::var_os("OJ_TEST_JUCE_HOST"),
    ) else {
        eprintln!("OJ_TEST_VST3 and OJ_TEST_JUCE_HOST are not set: no VST3 to play");
        return;
    };
    let host = host.to_string_lossy().into_owned();
    let s = Scratch::new("vst3");
    let bundle = PathBuf::from(bundle);
    let dir = s.0.join("vst3");
    std::fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&bundle, dir.join(bundle.file_name().unwrap())).unwrap();
    // A symbolic link needs a privilege on Windows: a copy of the bundle (a
    // folder, or one file in the old layout) instead.
    #[cfg(not(unix))]
    copy_all(&bundle, &dir.join(bundle.file_name().unwrap()));
    let env = [("OJ_PLUGHOST", host.as_str())];
    let (ok, said) = s.oj_with(&["plugins", "scan", "--dir", &s.path("vst3")], &env);
    assert!(ok, "{said}");
    let (ok, listed) = s.oj_with(&["plugins"], &env);
    assert!(ok, "{listed}");
    let kind = listed
        .split_whitespace()
        .find(|word| word.starts_with("vst3."))
        .unwrap_or_else(|| panic!("a vst3 kind: {said}{listed}"))
        .to_string();
    let rms = |samples: &[f32]| {
        (samples.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>() / samples.len().max(1) as f64)
            .sqrt()
    };
    for (name, notes) in [
        ("silent", ""),
        ("played", "wire steps.notes -> voice.notes\n"),
    ] {
        let patch = s.write(
            &format!("{name}.oj"),
            &format!(
                "node beat ctl.pulse rate=4\n\
                 node steps note.steps s1=57 s2=60 s3=64 s4=69\n\
                 node voice {kind}\n\
                 node out audio.out\n\
                 wire beat.tick -> steps.step\n\
                 {notes}wire voice.audio -> out.audio\n"
            ),
        );
        for rate in ["44100", "96000"] {
            let out = format!("{patch}.{rate}.wav");
            let (ok, said) = s.oj_with(
                &[
                    "render",
                    &patch,
                    "--seconds",
                    "1",
                    "--rate",
                    rate,
                    "--out",
                    &out,
                ],
                &env,
            );
            assert!(ok, "{said}");
            let (samples, _) = read_wav(Path::new(&out));
            assert!(samples.iter().all(|s| s.is_finite()));
            let level = rms(&samples);
            match notes.is_empty() {
                true => assert!(
                    level < 1e-4,
                    "{kind} at {rate} is silent with no notes: {level}"
                ),
                false => assert!(level > 1e-3, "{kind} at {rate} sounds with notes: {level}"),
            }
        }
    }
}

// Safe Mode: the engine of a patch that keeps crashing is started with
// `--safe`, and starts no plugin host at all. The patch keeps its plugin
// nodes, values and wires; an effect lets its sound through.
#[cfg(target_os = "linux")]
#[test]
fn a_patch_served_in_safe_mode_starts_no_plugin_host() {
    let s = Scratch::new("safe");
    s.scan();
    let patch = gain_patch(&s, "p.oj", false);
    let capture = s.path("safe.wav");
    let mut served = Serving::start(&s, &patch, &["--safe", "--capture", &capture]);
    let said = served.wait_for("plugins", "plugin g", Duration::from_secs(20));
    assert!(said.contains(&format!("plugin g {GAIN} held ")), "{said}");
    assert!(
        said.contains("\"Held back in Safe Mode: Test Gain (Openjammer)\""),
        "{said}"
    );
    assert!(said.contains("pid=0 "), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        hosts_of(served.child.id()).is_empty(),
        "no host was started"
    );
    // Nothing a client asks starts one either.
    let said = served.tell(&["restart", "g"]);
    assert!(said.contains("held back in Safe Mode"), "{said}");
    let said = served.tell(&["editor-open", "g"]);
    assert!(said.contains("refused"), "{said}");
    let said = served.tell(&["scan"]);
    assert!(said.contains("held back in Safe Mode"), "{said}");
    // An edit still reaches the patch, and the node stays held.
    let said = served.tell(&["set", "g.gain", "0.25"]);
    assert!(said.contains("undo set g.gain 0.5"), "{said}");
    let said = served.tell(&["plugins"]);
    assert!(said.contains(" held "), "{said}");
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        hosts_of(served.child.id()).is_empty(),
        "no host was started"
    );
    served.stop();
    // The effect let the sine through untouched (0.5 is the sine's level).
    let (heard, _) = read_wav(Path::new(&capture));
    assert!(
        heard.iter().any(|x| x.abs() > 0.45),
        "the dry sine was heard"
    );
    // Without --safe the same patch plays its plugin.
    let served = Serving::start(&s, &patch, &[]);
    served.wait_for("plugins", "running", Duration::from_secs(20));
    assert_eq!(hosts_of(served.child.id()).len(), 1);
}
