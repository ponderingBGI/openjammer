//! Kinds written in `kind.sig`, which `oj` compiles itself, or in `kind.rs`: they sound as
//! the shipped kinds they copy, every refusal says why, and a written kind
//! (`made.*`) plays only once this version of it is allowed, stops when its
//! grant is taken back, and asks again when it is edited.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

/// A folder of its own for one test: kinds, grants, patches.
struct Place(PathBuf);

impl Place {
    fn new(name: &str) -> Place {
        let dir = std::env::temp_dir().join(format!("oj-written-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Place(dir)
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }

    fn write(&self, name: &str, text: &str) -> String {
        let file = self.0.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        // In one move, as an editor saves: a served engine may look between
        // the emptying of a file and its new text.
        let part = file.with_extension("part");
        std::fs::write(&part, text).unwrap();
        std::fs::rename(&part, &file).unwrap();
        file.display().to_string()
    }

    /// A kind in the patch's own `kinds` folder, with `body` named `file`.
    fn kind(&self, id: &str, manifest: &str, file: &str, body: &str) {
        self.write(&format!("kinds/{id}/kind.oj"), manifest);
        self.write(&format!("kinds/{id}/{file}"), body);
        self.write(&format!("kinds/{id}/README.md"), "A kind for the tests.\n");
    }

    fn command(&self, args: &[&str], env: &[(&str, &str)]) -> Command {
        let mut run = Command::new(env!("CARGO_BIN_EXE_oj"));
        run.args(args)
            .current_dir(&self.0)
            .env("OJ_GRANTS", self.path("grants"))
            .env("OJ_BUILT", self.path("built"))
            .env("OJ_STORE", "")
            .env("OJ_TRUST", "open")
            .envs(env.iter().copied());
        run
    }

    /// Run `oj`: whether it ended well, and what it said on both outputs.
    fn oj_with(&self, args: &[&str], env: &[(&str, &str)]) -> (bool, String) {
        let output = self.command(args, env).output().expect("oj runs");
        let mut said = String::from_utf8_lossy(&output.stdout).into_owned();
        said.push_str(&String::from_utf8_lossy(&output.stderr));
        (output.status.success(), said)
    }

    fn oj(&self, args: &[&str]) -> (bool, String) {
        self.oj_with(args, &[])
    }

    /// Render a patch for `seconds`: its samples, one channel.
    fn render(&self, patch: &str, seconds: &str) -> Vec<f32> {
        self.render_at(patch, seconds, "48000")
    }

    /// Render a patch for `seconds` at `rate` Hz.
    fn render_at(&self, patch: &str, seconds: &str, rate: &str) -> Vec<f32> {
        let file = self.write("patch.oj", patch);
        let wav = self.path("out.wav");
        let (ok, said) = self.oj(&[
            "render",
            &file,
            "--seconds",
            seconds,
            "--out",
            &wav,
            "--rate",
            rate,
        ]);
        assert!(ok, "{said}");
        let bytes = std::fs::read(&wav).unwrap();
        bytes[44..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect()
    }

    /// Render a patch that should not render: what it said.
    fn refused(&self, patch: &str) -> String {
        let file = self.write("patch.oj", patch);
        let wav = self.path("out.wav");
        let (ok, said) = self.oj(&["render", &file, "--seconds", "0.05", "--out", &wav]);
        assert!(!ok, "it rendered: {said}");
        said
    }

    fn grant(&self, kind: &str) {
        let (ok, said) = self.oj(&["grant", kind, &self.path("patch.oj")]);
        assert!(ok, "{said}");
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const LOWPASS: &str = "kind made.lp\nin  audio  stream\nin  cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio  stream fail=bypass\n";
const TONE: &str = "kind made.tone\nin  freq   value default=440 min=0.01 max=20000 unit=Hz\nin  level  value default=0.5 min=0 max=1\nout audio  stream\n";
const ECHO: &str = "kind made.echo\nin  audio  stream\nin  time   value default=0.25 min=0.001 max=2 unit=s\nout audio  stream fail=bypass\n";
const CLICK: &str = "kind made.click\nout audio stream\n";

/// The largest difference between two renders, and that they are as long.
fn worst(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .fold(0.0, |most, (x, y)| most.max((x - y).abs()))
}

#[test]
fn written_kinds_render_as_the_shipped_kinds_they_copy() {
    let place = Place::new("golden");
    place.kind(
        "made.lp",
        LOWPASS,
        "kind.sig",
        "audio = onepole(audio, cutoff)\n",
    );
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "# the shipped sine, written\naudio = sine(freq) * level\n",
    );
    place.kind(
        "made.echo",
        ECHO,
        "kind.sig",
        "audio = delay(audio, time, 2)\n",
    );
    place.kind(
        "made.click",
        CLICK,
        "kind.sig",
        "let n = prev(n) + 1\naudio = select(n < 1.5, 1, 0)\n",
    );
    let through = |source: &str, fx: &str| {
        format!("node src {source}\nnode fx {fx}\nnode out audio.out\nwire src.audio -> fx.audio\nwire fx.audio -> out.audio\n")
    };
    place.write("patch.oj", "");
    for kind in ["made.lp", "made.tone", "made.echo", "made.click"] {
        place.grant(kind);
    }

    // A one-pole lowpass over a saw, both ways.
    let shipped = place.render(
        &through("audio.saw freq=220", "audio.lowpass cutoff=800"),
        "0.5",
    );
    let written = place.render(&through("audio.saw freq=220", "made.lp cutoff=800"), "0.5");
    let lowpass = worst(&shipped, &written);
    assert!(lowpass <= 1e-6, "the lowpass is {lowpass} away");
    assert!(written.iter().any(|s| s.abs() > 0.1), "it is not silence");

    // A sine.
    let tone = |kind: &str| {
        format!("node a {kind} freq=330 level=0.7\nnode out audio.out\nwire a.audio -> out.audio\n")
    };
    let sine = worst(
        &place.render(&tone("audio.sine"), "0.5"),
        &place.render(&tone("made.tone"), "0.5"),
    );
    assert!(sine <= 1e-6, "the sine is {sine} away");

    // A delay: the click comes back after its time, as audio.delay gives it
    // with no feedback and only the echo.
    let echo = place.render(&through("made.click", "made.echo time=0.1"), "0.3");
    assert_eq!(echo[4_800], 1.0, "0.1 s at 48 kHz is 4,800 samples");
    assert!(echo
        .iter()
        .enumerate()
        .all(|(i, s)| i == 4_800 || *s == 0.0));
    let shipped = place.render(
        &through("made.click", "audio.delay time=0.1 feedback=0 mix=1"),
        "0.3",
    );
    let delay = worst(&shipped, &echo);
    assert!(delay <= 1e-6, "the delay is {delay} away");
    eprintln!("lowpass {lowpass:e}, sine {sine:e}, delay {delay:e} from the shipped kinds");
}

#[test]
fn every_refusal_says_why_in_a_sentence() {
    let place = Place::new("refusals");
    let tone = "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n";
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );

    // Not allowed yet: a render is refused and says how to allow it.
    let said = place.refused(tone);
    assert!(
        said.contains("kind 'made.tone' was written") && said.contains("oj grant made.tone"),
        "{said}"
    );

    // Allowed, an error in the program names its line and column.
    place.grant("made.tone");
    place.write("kinds/made.tone/kind.sig", "\naudio = sine(freq) *\n");
    let said = place.refused(tone);
    assert!(
        said.contains("kind.sig line 2, column 21: a number, a name or '(' comes here"),
        "{said}"
    );
    place.write("kinds/made.tone/kind.sig", "audio = wobble(freq)\n");
    let said = place.refused(tone);
    assert!(
        said.contains("kind.sig line 1, column 9: 'wobble' is not a function of kind.sig"),
        "{said}"
    );

    // Too long a program.
    let long = format!(
        "audio = 0\n{}",
        "# a line that says nothing at all\n".repeat(2_000)
    );
    place.write("kinds/made.tone/kind.sig", &long);
    let said = place.refused(tone);
    assert!(
        said.contains("longer than the 64 KiB a kind.sig may hold"),
        "{said}"
    );

    // A limit line.
    place.write("kinds/made.tone/kind.sig", "audio = 0\n");
    place.write("kinds/made.tone/kind.oj", &format!("{TONE}limit time 1\n"));
    let said = place.refused(tone);
    assert!(
        said.contains("kind.oj line 5: a kind.sig kind has no 'limit' lines"),
        "{said}"
    );
    place.write("kinds/made.tone/kind.oj", TONE);

    // Both bodies at once.
    place.write("kinds/made.tone/kind.rs", "pub struct State;\n");
    let said = place.refused(tone);
    assert!(
        said.contains("kind.rs and kind.sig are both here"),
        "{said}"
    );
    std::fs::remove_file(place.path("kinds/made.tone/kind.rs")).unwrap();

    // A written kind's id starts with made., so it never stands in for a
    // shipped kind.
    let lowpass = LOWPASS.replace("made.lp", "audio.lowpass");
    place.kind("audio.lowpass", &lowpass, "kind.sig", "audio = audio\n");
    let (_, listed) = place.oj(&["kinds", &place.path("patch.oj")]);
    assert!(
        listed.contains("a kind written in kind.sig has an id that starts with 'made.'"),
        "{listed}"
    );
    // The shipped lowpass is still the one there is; the folder is a
    // problem, which a render names as for any broken kind folder.
    let (_, listed) = place.oj(&["kinds", &place.path("patch.oj"), "--json"]);
    let lowpass = listed
        .lines()
        .find(|l| l.contains(r#""id":"audio.lowpass""#))
        .unwrap();
    assert!(lowpass.contains(r#""shipped":true"#), "{lowpass}");
    let shipped = "node s audio.saw\nnode f audio.lowpass\nnode out audio.out\nwire s.audio -> f.audio\nwire f.audio -> out.audio\n";
    let said = place.refused(shipped);
    assert!(said.contains("starts with 'made.'"), "{said}");
    std::fs::remove_dir_all(place.path("kinds/audio.lowpass")).unwrap();
    assert!(place.render(shipped, "0.05").iter().any(|s| *s != 0.0));

    // The locked trust mode allows nothing, a written kind neither.
    let locked = [("OJ_TRUST", "locked")];
    let (ok, said) = place.oj_with(&["grant", "made.tone", &place.path("patch.oj")], &locked);
    assert!(!ok && said.contains("in locked mode"), "{said}");
}

#[test]
fn a_grant_is_shown_given_and_taken_back_for_one_version() {
    let place = Place::new("grant");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let patch = place.write(
        "patch.oj",
        "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let (ok, shown) = place.oj(&["grant", "made.tone", &patch, "--show", "--json"]);
    assert!(ok, "{shown}");
    for part in [
        r#""worker":false"#,
        r#""written":true"#,
        r#""allowed":false"#,
    ] {
        assert!(shown.contains(part), "{part} is not in {shown}");
    }
    let version = shown.split("\"version\":\"").nth(1).unwrap()[..64].to_string();
    // A shipped kind has nothing to allow, and says it is not written.
    let (_, shipped) = place.oj(&["grant", "audio.sine", &patch, "--show", "--json"]);
    assert!(
        shipped.contains(r#""written":false,"allowed":true"#),
        "{shipped}"
    );

    // Allowed for the version shown, and for no other.
    let (ok, said) = place.oj(&["grant", "made.tone", &patch, "--version", &"0".repeat(64)]);
    assert!(
        !ok && said.contains("no longer the version that was shown"),
        "{said}"
    );
    let (ok, said) = place.oj(&[
        "grant",
        "made.tone",
        &patch,
        "--json",
        "--version",
        &version,
    ]);
    assert!(ok && said.contains(r#""allowed":true"#), "{said}");
    let (_, listed) = place.oj(&["kinds", &patch, "--json"]);
    assert!(
        listed.contains(r#""written":true,"allowed":true"#),
        "{listed}"
    );
    let grants = std::fs::read_to_string(place.path("grants")).unwrap();
    assert_eq!(grants, format!("allow made.tone {version}\n"));
    assert!(!place
        .render(&std::fs::read_to_string(&patch).unwrap(), "0.05")
        .is_empty());

    // Taken back: every line of the kind goes, and nothing else.
    place.write(
        "grants",
        &format!(
            "allow other.kind {}\n{grants}allow made.tone {}\n",
            "1".repeat(64),
            "2".repeat(64)
        ),
    );
    let (ok, said) = place.oj(&["grant", "--revoke", "made.tone"]);
    assert!(
        ok && said.contains("made.tone is no longer allowed: 2 grants taken out"),
        "{said}"
    );
    let left = std::fs::read_to_string(place.path("grants")).unwrap();
    assert_eq!(left, format!("allow other.kind {}\n", "1".repeat(64)));
    let (ok, said) = place.oj(&["grant", "--revoke", "made.tone", "--json"]);
    assert!(ok && said.contains(r#""revoked":0"#), "{said}");
    // Taking back allows nothing, so the locked mode does it too.
    let (ok, said) = place.oj_with(
        &["grant", "--revoke", "other.kind"],
        &[("OJ_TRUST", "locked")],
    );
    assert!(ok, "{said}");
    assert_eq!(std::fs::read_to_string(place.path("grants")).unwrap(), "");

    // An edit is another version: allowed again.
    place.grant("made.tone");
    place.write(
        "kinds/made.tone/kind.sig",
        "audio = sine(freq) * level * 0.5\n",
    );
    let said = place.refused(&std::fs::read_to_string(&patch).unwrap());
    assert!(said.contains("oj grant made.tone"), "{said}");
}

#[test]
fn a_written_kind_is_pinned_frozen_and_built_for_a_page_like_any_kind() {
    let place = Place::new("paths");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let patch = place.write(
        "patch.oj",
        "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let text = std::fs::read_to_string(&patch).unwrap();

    // A page gets its module only once it is allowed here.
    let (ok, said) = place.oj(&["build", &patch, "--out", &place.path("page")]);
    assert!(ok, "{said}");
    assert!(
        said.contains("made.tone") && said.contains("not written to --out"),
        "{said}"
    );
    assert!(!Path::new(&place.path("page/made.tone.wasm")).exists());
    assert!(Path::new(&place.path("page/made.tone.oj")).exists());
    place.grant("made.tone");
    let (ok, said) = place.oj(&["build", &patch, "--out", &place.path("page")]);
    assert!(ok, "{said}");
    let module = std::fs::read(place.path("page/made.tone.wasm")).unwrap();
    assert_eq!(&module[..4], b"\0asm");
    // Compiled once, it is taken from the cache.
    let cached = std::fs::read_dir(place.path("kinds/.cache"))
        .unwrap()
        .count();
    assert_eq!(cached, 1);
    let (ok, said) = place.oj(&["build", &patch]);
    assert!(ok && said.contains("up to date"), "{said}");

    // A pin holds the kind.sig: an edit after it is refused.
    let (ok, said) = place.oj(&["pin", &patch]);
    assert!(ok, "{said}");
    let pinned = place.render(&text, "0.05");
    place.write(
        "kinds/made.tone/kind.sig",
        "audio = sine(freq) * level * 0.5\n",
    );
    let (ok, said) = place.oj(&["grant", "made.tone", &patch]);
    assert!(ok, "{said}");
    let said = place.refused(&text);
    assert!(said.contains("made.tone"), "{said}");
    place.write("kinds/made.tone/kind.sig", "audio = sine(freq) * level\n");
    assert_eq!(place.render(&text, "0.05"), pinned);
    std::fs::remove_file(place.path("patch.oj.pins")).unwrap();

    // Frozen, it keeps its kind.sig and its module, a version of its own to
    // be allowed as one; what runs is compiled from the kind.sig.
    let (ok, said) = place.oj(&["freeze", &patch]);
    assert!(ok, "{said}");
    let frozen = place.path("patch.oj.frozen/made.tone");
    assert!(Path::new(&format!("{frozen}/kind.sig")).is_file());
    assert!(Path::new(&format!("{frozen}/kind.wasm")).is_file());
    let said = place.refused(&text);
    assert!(said.contains("oj grant made.tone"), "{said}");
    place.grant("made.tone");
    assert_eq!(place.render(&text, "0.05"), pinned);
}

/// A written kind of its two files alone, as the desktop app writes one
/// (`core_write_kind`): no README, and it is found, asked about, allowed,
/// heard and frozen as any written kind.
#[test]
fn a_written_kind_needs_only_its_kind_oj_and_kind_sig() {
    let place = Place::new("two-files");
    place.write("kinds/made.tone/kind.oj", TONE);
    place.write("kinds/made.tone/kind.sig", "audio = sine(freq) * level\n");
    let text = "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n";
    let patch = place.write("patch.oj", text);
    let (ok, said) = place.oj(&["grant", "made.tone", &patch, "--show", "--json"]);
    assert!(ok, "{said}");
    assert!(
        said.contains(r#""written":true"#) && said.contains(r#""allowed":false"#),
        "{said}"
    );
    let said = place.refused(text);
    assert!(said.contains("oj grant made.tone"), "{said}");
    place.grant("made.tone");
    let heard = place.render(text, "0.05");
    assert!(heard.iter().any(|s| s.abs() > 0.1), "silent");
    let (ok, said) = place.oj(&["freeze", &patch]);
    assert!(ok, "{said}");
    let frozen = place.path("patch.oj.frozen/made.tone");
    assert!(Path::new(&format!("{frozen}/kind.sig")).is_file());
    assert!(!Path::new(&format!("{frozen}/README.md")).exists());
    // A kind of any other sort still needs its README.
    place.write("kinds/test.rs/kind.oj", "kind test.rs\nout v value\n");
    place.write("kinds/test.rs/kind.rs", "pub struct State;\n");
    let (ok, said) = place.oj(&["check", &place.write("other.oj", "node r test.rs\n")]);
    assert!(!ok && said.contains("README.md is missing"), "{said}");
}

/// An `oj serve` on the null device, with a client watching what it says.
#[cfg(unix)]
mod served {
    use super::*;
    use std::io::{BufRead, Write};
    use std::sync::mpsc::Receiver;

    /// A child that is ended and waited for when this goes, from the
    /// moment it is started: also when a test fails before it is served.
    struct Guard(std::process::Child);

    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    pub struct Served {
        _child: Guard,
        write: std::os::unix::net::UnixStream,
        pub heard: Receiver<String>,
    }

    impl Served {
        pub fn start(place: &Place, patch: &str) -> Served {
            Served::start_with(place, patch, &[])
        }

        pub fn start_with(place: &Place, patch: &str, env: &[(&str, &str)]) -> Served {
            let child = Guard(
                place
                    .command(&["serve", patch, "--device", "null"], env)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .expect("oj serve starts"),
            );
            let started = Instant::now();
            let mut write = loop {
                match std::os::unix::net::UnixStream::connect(format!("{patch}.sock")) {
                    Ok(stream) => break stream,
                    Err(_) if started.elapsed() < Duration::from_secs(60) => {
                        std::thread::sleep(Duration::from_millis(20))
                    }
                    Err(why) => panic!("{why}"),
                }
            };
            let read = std::io::BufReader::new(write.try_clone().unwrap());
            write.write_all(b"hello oj 1\n").unwrap();
            let (tx, heard) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                for line in read.lines() {
                    let Ok(line) = line else { return };
                    if tx.send(line).is_err() {
                        return;
                    }
                }
            });
            Served {
                _child: child,
                write,
                heard,
            }
        }

        pub fn say(&mut self, line: &str) {
            self.write
                .write_all(format!("{line}\n").as_bytes())
                .unwrap();
        }

        /// Wait at most `seconds` for a line: how long it took, and every
        /// line heard until then.
        pub fn until(&mut self, line: &str, seconds: f64) -> (Option<Duration>, Vec<String>) {
            self.until_that(|said| said == line, seconds)
        }

        /// Wait at most `seconds` for a line that `wanted` takes.
        pub fn until_that(
            &mut self,
            wanted: impl Fn(&str) -> bool,
            seconds: f64,
        ) -> (Option<Duration>, Vec<String>) {
            let started = Instant::now();
            let mut heard = Vec::new();
            while let Some(left) = Duration::from_secs_f64(seconds).checked_sub(started.elapsed()) {
                match self.heard.recv_timeout(left) {
                    Ok(said) if wanted(&said) => return (Some(started.elapsed()), heard),
                    Ok(said) => heard.push(said),
                    Err(_) => break,
                }
            }
            (None, heard)
        }
    }

    impl Drop for Served {
        fn drop(&mut self) {
            // Then the guard ends the child.
            let _ = self.write.write_all(b"stop\n");
        }
    }
}

#[cfg(unix)]
#[test]
fn a_served_written_kind_waits_for_its_grant_and_stops_when_it_is_taken_back() {
    use served::Served;
    let place = Place::new("served");
    // An effect that lets its sound through while it may not run, and a
    // number that is 0 while it may not.
    let manifest =
        "kind made.mute\nin  audio stream\nout audio stream fail=bypass\nout v value fail=zero\n";
    place.kind(
        "made.mute",
        manifest,
        "kind.sig",
        "audio = audio * 0\nv = 0.75\n",
    );
    let patch = place.write(
        "patch.oj",
        "node s audio.sine freq=440 level=0.5\nnode f made.mute\nnode out audio.out\n\
         wire s.audio -> f.audio\nwire f.audio -> out.audio\n",
    );
    let mut served = Served::start(&place, &patch);
    let peak = |near: f32| {
        move |line: &str| {
            line.strip_prefix("value out.peak_left ")
                .and_then(|v| v.parse::<f32>().ok())
                .is_some_and(|v| (v - near).abs() < 1e-3)
        }
    };
    served.say("watch f.v");
    served.say("watch out.peak_left");
    // Before the grant: dry, and its number 0.
    let (waited, heard) = served.until("value f.v 0", 30.0);
    assert!(waited.is_some(), "{heard:?}");
    let (dry, heard) = served.until_that(peak(0.5), 10.0);
    assert!(dry.is_some(), "the sound passes while it waits: {heard:?}");

    // Allowed: it runs, from the next look at the grants.
    let (ok, said) = place.oj(&["grant", "made.mute", &patch]);
    assert!(ok, "{said}");
    let (took, heard) = served.until("value f.v 0.75", 10.0);
    assert!(took.is_some(), "{heard:?}");
    assert!(heard.iter().any(|l| l == "allowed made.mute"), "{heard:?}");
    let (muted, heard) = served.until_that(peak(0.0), 10.0);
    assert!(muted.is_some(), "it runs and silences: {heard:?}");

    // Taken back: it stops within a look at the files (150 ms), and the
    // sound passes again.
    let (ok, said) = place.oj(&["grant", "--revoke", "made.mute"]);
    assert!(ok, "{said}");
    let (stopped, heard) = served.until("value f.v 0", 10.0);
    let stopped = stopped.unwrap_or_else(|| panic!("it did not stop: {heard:?}"));
    assert!(
        heard
            .iter()
            .any(|l| l.starts_with("failed node 'f' waits: kind 'made.mute' was written")),
        "{heard:?}"
    );
    let (dry, heard) = served.until_that(peak(0.5), 10.0);
    assert!(dry.is_some(), "{heard:?}");

    // Allowed, then edited: the new version waits for a grant of its own.
    place.grant("made.mute");
    assert!(served.until("value f.v 0.75", 10.0).0.is_some());
    place.write("kinds/made.mute/kind.sig", "audio = audio * 0\nv = 0.25\n");
    let (asked, heard) = served.until("value f.v 0", 10.0);
    assert!(
        asked.is_some(),
        "the edit runs before it is allowed: {heard:?}"
    );
    assert!(!heard.iter().any(|l| l == "value f.v 0.25"), "{heard:?}");
    place.grant("made.mute");
    assert!(served.until("value f.v 0.25", 10.0).0.is_some());
    eprintln!(
        "stopped {} ms after the grant was taken back",
        stopped.as_millis()
    );
    assert!(stopped < Duration::from_secs(2), "{stopped:?}");
}

#[cfg(unix)]
#[test]
fn a_grant_taken_back_stops_a_served_written_kind_whose_edit_does_not_build() {
    use served::Served;
    let place = Place::new("broken");
    let manifest = "kind made.half\nin  audio stream\nout audio stream fail=bypass\n\
                    out v value fail=zero\n";
    let good = "audio = audio * 0.5\nv = 0.75\n";
    place.kind("made.half", manifest, "kind.sig", good);
    let patch = place.write(
        "patch.oj",
        "node s audio.sine freq=440 level=0.5\nnode f made.half\nnode out audio.out\n\
         wire s.audio -> f.audio\nwire f.audio -> out.audio\n",
    );
    place.grant("made.half");
    let mut served = Served::start(&place, &patch);
    served.say("watch f.v");
    let (runs, heard) = served.until("value f.v 0.75", 30.0);
    assert!(runs.is_some(), "{heard:?}");

    // Edited half way: it does not build, and the version allowed plays on.
    place.write(
        "kinds/made.half/kind.sig",
        "audio = audio * 0.5\nv = 0.75 +\n",
    );
    let (told, heard) = served.until_that(
        |l| l.starts_with("problem kind 'made.half' did not compile"),
        10.0,
    );
    assert!(told.is_some(), "{heard:?}");
    let (_, heard) = served.until("never said", 0.5);
    assert!(!heard.iter().any(|l| l == "value f.v 0"), "{heard:?}");

    // Taken back meanwhile: the version that plays is no longer allowed,
    // so it stops now, not once the edit builds.
    let (ok, said) = place.oj(&["grant", "--revoke", "made.half"]);
    assert!(ok, "{said}");
    let (stopped, heard) = served.until("value f.v 0", 10.0);
    assert!(
        stopped.is_some(),
        "it plays on after its grant was taken back: {heard:?}"
    );
    assert!(
        heard
            .iter()
            .any(|l| { l.starts_with("failed node 'f' waits: kind 'made.half' did not compile") }),
        "{heard:?}"
    );

    // Mended to the version it was: still taken back, so it waits.
    place.write("kinds/made.half/kind.sig", good);
    let (_, heard) = served.until("never said", 1.0);
    assert!(!heard.iter().any(|l| l == "value f.v 0.75"), "{heard:?}");
    place.grant("made.half");
    assert!(served.until("value f.v 0.75", 10.0).0.is_some());
}

/// The hash a served `kinds` answer gives of a written kind's two texts.
fn texts(manifest: &str, source: &str) -> String {
    let mut hash = oj_core::hash::Sha256::default();
    hash.update(manifest.as_bytes())
        .update(b"\0")
        .update(source.as_bytes());
    oj_core::hash::hex(&hash.finish())
}

#[cfg(unix)]
#[test]
fn a_served_kinds_answer_says_each_written_versions_texts_and_its_build_error() {
    use served::Served;
    let place = Place::new("answer");
    let manifest = "kind made.half\nin  audio stream\nout audio stream fail=bypass\n";
    let broken = "audio = audio * 0.5 +\n";
    let good = "audio = audio * 0.5\n";
    place.kind("made.half", manifest, "kind.sig", broken);
    let patch = place.write(
        "patch.oj",
        "node s audio.sine freq=440 level=0.5\nnode out audio.out\nwire s.audio -> out.audio\n",
    );
    let mut served = Served::start(&place, &patch);
    // The `kind` line of made.half in a `kinds` answer.
    let half = |served: &mut Served| {
        served.say("kinds");
        let (_, heard) = served.until("ok", 10.0);
        let line = heard
            .iter()
            .find(|l| l.starts_with("kind ") && l.contains("\"id\":\"made.half\""));
        line.unwrap_or_else(|| panic!("{heard:?}")).clone()
    };
    // Broken before the engine started: nobody heard it said, the answer
    // says it, as the compiler said it, with the version's hash.
    let first = half(&mut served);
    assert!(
        first.contains("\"problem\":\"kind.sig line 1, column "),
        "{first}"
    );
    assert!(
        first.contains(&format!("\"texts\":\"{}\"", texts(manifest, broken))),
        "{first}"
    );
    // Mended: no problem any more, and the hash is the new version's.
    place.write("kinds/made.half/kind.sig", good);
    let want = format!("\"texts\":\"{}\"", texts(manifest, good));
    let started = Instant::now();
    let mended = loop {
        let line = half(&mut served);
        if line.contains(&want) || started.elapsed() > Duration::from_secs(10) {
            break line;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(
        mended.contains(&want) && !mended.contains("\"problem\""),
        "{mended}"
    );
    // Broken again while served: said once, and from then on in the answer.
    place.write("kinds/made.half/kind.sig", broken);
    let (told, heard) = served.until_that(
        |l| l.starts_with("problem kind 'made.half' did not compile: kind.sig line 1"),
        10.0,
    );
    assert!(told.is_some(), "{heard:?}");
    let again = half(&mut served);
    assert!(
        again.contains("\"problem\":\"kind.sig line 1, column ")
            && again.contains(&format!("\"texts\":\"{}\"", texts(manifest, broken))),
        "{again}"
    );
}

#[cfg(unix)]
#[test]
fn a_written_kind_plays_on_a_speaker_routed_to_a_device_of_its_own_and_stops_there() {
    use served::Served;
    let place = Place::new("routed");
    let manifest = "kind made.half\nin  audio stream\nout audio stream fail=bypass\n\
                    out v value fail=zero\n";
    place.kind(
        "made.half",
        manifest,
        "kind.sig",
        "audio = audio * 0.5\nv = 0.75\n",
    );
    let patch = place.write(
        "patch.oj",
        "node s audio.sine freq=440 level=0.5\nnode f made.half\nnode click audio.out\n\
         node main audio.out\nwire s.audio -> f.audio\nwire f.audio -> click.audio\n\
         wire s.audio -> main.audio\n",
    );
    place.grant("made.half");
    let routes = place.path("routes");
    let env = [("OJ_ROUTES", routes.as_str()), ("OJ_TEST_DEVICES", "1")];
    let mut served = Served::start_with(&place, &patch, &env);
    served.say("watch f.v");
    let (runs, heard) = served.until("value f.v 0.75", 30.0);
    assert!(runs.is_some(), "{heard:?}");
    let tell = |line: &str| place.oj(&["tell", &patch, line]);
    let (ok, said) = tell("devices");
    assert!(ok && said.contains("output \"null-44100\" "), "{said}");
    let (ok, said) = tell("audio route click \"null-44100\"");
    assert!(ok, "{said}");
    let route = || {
        let (ok, said) = tell("audio");
        assert!(ok, "{said}");
        (said.lines())
            .find(|l| l.starts_with("route click "))
            .unwrap_or_default()
            .to_string()
    };
    let started = Instant::now();
    while !route().contains("state=playing") {
        assert!(started.elapsed() < Duration::from_secs(30), "{}", route());
        std::thread::sleep(Duration::from_millis(50));
    }
    // A second on the side device: the written node is never stopped for
    // time by the 5 ms watchdog, and its sound reaches the device.
    let (_, heard) = served.until("never said", 1.0);
    assert!(
        !heard.iter().any(|l| l.starts_with("failed node 'f'")),
        "{heard:?}"
    );
    assert!(route().contains("sounding=yes"), "{}", route());

    // Taken back: it stops on the side device as anywhere, and the route
    // plays on, its sound passing through.
    let (ok, said) = place.oj(&["grant", "--revoke", "made.half"]);
    assert!(ok, "{said}");
    let (stopped, heard) = served.until("value f.v 0", 10.0);
    assert!(stopped.is_some(), "{heard:?}");
    assert!(route().contains("state=playing"), "{}", route());
}

/// A written kind that halves its sound and gives `v`, as `id`.
#[cfg(unix)]
fn halver(id: &str) -> String {
    format!("kind {id}\nin  audio stream\nout audio stream fail=bypass\nout v value fail=zero\n")
}

/// A served patch of two written kinds, `a` (`made.a`, v 0.75) into `b`
/// (`made.b`, v 0.25), both allowed and both heard running.
#[cfg(unix)]
fn serve_two(place: &Place) -> (String, served::Served) {
    place.kind("made.a", &halver("made.a"), "kind.sig", A_GOOD);
    place.kind("made.b", &halver("made.b"), "kind.sig", B_GOOD);
    let patch = place.write(
        "patch.oj",
        "node s audio.sine freq=440 level=0.5\nnode a made.a\nnode b made.b\nnode out audio.out\n\
         wire s.audio -> a.audio\nwire a.audio -> b.audio\nwire b.audio -> out.audio\n",
    );
    place.grant("made.a");
    place.grant("made.b");
    let mut served = served::Served::start(place, &patch);
    served.say("watch a.v");
    served.say("watch b.v");
    for line in ["value a.v 0.75", "value b.v 0.25"] {
        let (runs, heard) = served.until(line, 30.0);
        assert!(runs.is_some(), "{line}: {heard:?}");
    }
    (patch, served)
}

#[cfg(unix)]
const A_GOOD: &str = "audio = audio * 0.5\nv = 0.75\n";
#[cfg(unix)]
const B_GOOD: &str = "audio = audio * 0.5\nv = 0.25\n";

/// Take `made.a`'s grant back while something else keeps the patch from
/// being prepared: node `a` stops within the engine's look at the files
/// all the same, and says why. `b`, still allowed, plays on.
#[cfg(unix)]
fn revoke_stops_a(place: &Place, served: &mut served::Served) {
    // Whatever was said of the trouble is behind us.
    let _ = served.until("never said", 0.5);
    let (ok, said) = place.oj(&["grant", "--revoke", "made.a"]);
    assert!(ok, "{said}");
    let (stopped, heard) = served.until("value a.v 0", 10.0);
    let stopped =
        stopped.unwrap_or_else(|| panic!("it plays on after its grant was taken back: {heard:?}"));
    let (_, after) = served.until("never said", 0.5);
    let said: Vec<&String> = heard.iter().chain(&after).collect();
    assert!(
        said.iter()
            .any(|l| l.starts_with("failed node 'a' waits: kind 'made.a'")),
        "{said:?}"
    );
    assert!(
        !after
            .iter()
            .any(|l| l == "value a.v 0.75" || l == "value b.v 0"),
        "{after:?}"
    );
    eprintln!(
        "stopped {} ms after the grant was taken back",
        stopped.as_millis()
    );
    assert!(stopped < Duration::from_secs(2), "{stopped:?}");
}

#[cfg(unix)]
#[test]
fn a_revoke_stops_a_served_written_kind_while_another_kinds_edit_does_not_build() {
    let place = Place::new("other-broken");
    let (_, mut served) = serve_two(&place);
    // b is edited half way: it does not build, and its allowed version
    // plays on, which keeps the patch from being prepared anew.
    place.write("kinds/made.b/kind.sig", "audio = audio * 0.5\nv = 0.25 +\n");
    let (told, heard) = served.until_that(
        |l| l.starts_with("problem kind 'made.b' did not compile"),
        10.0,
    );
    assert!(told.is_some(), "{heard:?}");
    revoke_stops_a(&place, &mut served);
}

#[cfg(unix)]
#[test]
fn a_revoke_stops_a_served_written_kind_while_its_pin_refuses_its_edit() {
    let place = Place::new("pin-refuses");
    let (patch, mut served) = serve_two(&place);
    let (ok, said) = place.oj(&["pin", &patch]);
    assert!(ok, "{said}");
    // a is edited: the pin refuses the new version, so the patch is not
    // prepared anew and the pinned version plays on.
    place.write("kinds/made.a/kind.sig", "audio = audio * 0.5\nv = 0.5\n");
    let (told, heard) = served.until_that(
        |l| l.starts_with("problem kind 'made.a' is not the version this patch was pinned to"),
        10.0,
    );
    assert!(told.is_some(), "{heard:?}");
    revoke_stops_a(&place, &mut served);
}

#[cfg(unix)]
#[test]
fn a_revoke_stops_a_served_written_kind_while_the_patch_file_does_not_read() {
    let place = Place::new("patch-broken");
    let (patch, mut served) = serve_two(&place);
    // The file is saved half way: it does not read, and the patch as it
    // was plays on.
    std::fs::write(&patch, "node s audio.sine freq=\nwire nothing\n").unwrap();
    let (told, heard) = served.until_that(|l| l.starts_with("problem "), 10.0);
    assert!(told.is_some(), "{heard:?}");
    revoke_stops_a(&place, &mut served);
}

#[cfg(unix)]
#[test]
fn a_revoke_stops_a_served_written_kind_while_a_kind_of_the_patch_is_gone() {
    let place = Place::new("kind-gone");
    let (_, mut served) = serve_two(&place);
    // b's folder goes: the patch no longer compiles on the kinds there are,
    // and b plays on from the module it has.
    std::fs::remove_dir_all(place.path("kinds/made.b")).unwrap();
    let (told, heard) = served.until_that(|l| l.contains("made.b"), 10.0);
    assert!(told.is_some(), "{heard:?}");
    revoke_stops_a(&place, &mut served);
}

/// The tests' `oj` keeps to its folder: the trust mode is open whatever the
/// person's own trust file says, and what it builds is written down in the
/// folder, not in the person's record of builds.
#[test]
fn the_tests_oj_keeps_its_trust_and_its_record_of_builds_to_its_folder() {
    let place = Place::new("isolated");
    let home = place.path("home");
    place.write("home/.config/openjammer/trust", "locked\n");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let patch = place.write(
        "patch.oj",
        "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let env = [("HOME", home.as_str())];
    let (ok, said) = place.oj_with(&["grant", "made.tone", &patch], &env);
    assert!(ok, "{said}");
    let (ok, said) = place.oj_with(&["build", &patch], &env);
    assert!(ok, "{said}");
    let built = std::fs::read_to_string(place.path("built")).unwrap_or_default();
    assert!(built.starts_with("built "), "{built:?}");
    assert!(!Path::new(&format!("{home}/.cache/openjammer/built")).exists());
}

#[test]
fn a_build_for_a_page_takes_away_the_module_of_a_kind_it_withholds() {
    let place = Place::new("withheld");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let patch = place.write(
        "patch.oj",
        "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let page = place.path("page");
    let module = place.path("page/made.tone.wasm");
    let build = || place.oj(&["build", &patch, "--out", &page]);
    place.grant("made.tone");
    let (ok, said) = build();
    assert!(ok, "{said}");
    assert!(Path::new(&module).is_file(), "{said}");

    // Taken back: the module an earlier build left there goes.
    let (ok, said) = place.oj(&["grant", "--revoke", "made.tone"]);
    assert!(ok, "{said}");
    let (ok, said) = build();
    assert!(ok && said.contains("not written to --out"), "{said}");
    assert!(!Path::new(&module).exists(), "{said}");

    // Allowed, then edited into a program that does not build: that
    // version is not allowed, and the module of the one that was goes too.
    place.grant("made.tone");
    let (ok, said) = build();
    assert!(ok && Path::new(&module).is_file(), "{said}");
    place.write("kinds/made.tone/kind.sig", "audio = sine(freq) *\n");
    let (ok, said) = build();
    assert!(!ok && said.contains("did not compile"), "{said}");
    assert!(!Path::new(&module).exists(), "{said}");

    // A module that cannot be taken away is an error, never a quiet pass.
    place.write(
        "kinds/made.tone/kind.sig",
        "audio = sine(freq) * level * 0.5\n",
    );
    std::fs::create_dir_all(place.path("page/made.tone.wasm/inside")).unwrap();
    let (ok, said) = build();
    assert!(!ok && said.contains("made.tone.wasm"), "{said}");
}

/// What `oj` compiles from `body` as `made.tone`, in a folder of its own:
/// the name of its file in the cache and its bytes.
fn compiled_tone(name: &str, body: &str) -> (String, Vec<u8>) {
    let place = Place::new(name);
    place.kind("made.tone", TONE, "kind.sig", body);
    let patch = place.write(
        "patch.oj",
        "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
    );
    let (ok, said) = place.oj(&["build", &patch]);
    assert!(ok, "{said}");
    let mut cached = std::fs::read_dir(place.path("kinds/.cache")).unwrap();
    let file = cached.next().unwrap().unwrap();
    assert!(cached.next().is_none());
    let name = file.file_name().to_string_lossy().into_owned();
    (name, std::fs::read(file.path()).unwrap())
}

const TONE_PATCH: &str = "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n";

/// A module planted in the cache, under the name the allowed version's
/// build takes, never runs for a written kind: `oj` compiles the kind.sig
/// and puts its own module there. Once it did, the cache serves later runs.
#[test]
fn a_written_kind_runs_what_oj_compiled_not_a_module_planted_in_its_cache() {
    let (name, own) = compiled_tone("plant-own", "audio = sine(freq) * level\n");
    let (_, planted) = compiled_tone("plant-other", "audio = sine(freq * 2) * level\n");
    assert_ne!(own, planted);

    let place = Place::new("planted");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let cached = place.write(&format!("kinds/.cache/{name}"), "");
    std::fs::write(&cached, &planted).unwrap();
    let patch = place.write("patch.oj", TONE_PATCH);
    place.grant("made.tone");
    let heard = place.render(TONE_PATCH, "0.05");

    // The source's sound: a reference compiled and run in a folder of its own.
    let reference = Place::new("plant-ref");
    reference.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    reference.write("patch.oj", TONE_PATCH);
    reference.grant("made.tone");
    let wanted = reference.render(TONE_PATCH, "0.05");
    assert!(worst(&heard, &wanted) < 1e-6, "the planted module ran");
    assert_eq!(std::fs::read(&cached).unwrap(), own);

    // Compiled once here, it is taken from the cache.
    let (ok, said) = place.oj(&["build", &patch]);
    assert!(ok && said.contains("up to date"), "{said}");
}

/// A frozen written kind keeps its kind.wasm, but what runs is compiled
/// from its kind.sig: a module put in its place does not run, even under a
/// grant of that frozen folder.
#[test]
fn a_frozen_written_kind_runs_its_kind_sig_not_the_module_beside_it() {
    let (_, planted) = compiled_tone("frozen-other", "audio = sine(freq * 2) * level\n");
    let place = Place::new("frozen-plant");
    place.kind(
        "made.tone",
        TONE,
        "kind.sig",
        "audio = sine(freq) * level\n",
    );
    let patch = place.write("patch.oj", TONE_PATCH);
    place.grant("made.tone");
    let wanted = place.render(TONE_PATCH, "0.05");
    let (ok, said) = place.oj(&["freeze", &patch]);
    assert!(ok, "{said}");
    // Whoever ships the frozen folder ships its pins too.
    std::fs::write(place.path("patch.oj.frozen/made.tone/kind.wasm"), &planted).unwrap();
    let (ok, said) = place.oj(&["pin", &patch]);
    assert!(ok, "{said}");
    place.grant("made.tone");
    let heard = place.render(TONE_PATCH, "0.05");
    assert!(worst(&heard, &wanted) < 1e-6, "the frozen module ran");
}

/// A build for a page whose allowed written kind does not compile leaves
/// no module of it in the folder, whatever was there before.
#[test]
fn a_build_for_a_page_leaves_no_module_of_a_written_kind_that_did_not_compile() {
    let (_, planted) = compiled_tone("page-other", "audio = sine(freq * 2) * level\n");
    let place = Place::new("page-plant");
    place.kind("made.tone", TONE, "kind.sig", "audio = sine(freq) *\n");
    let patch = place.write("patch.oj", TONE_PATCH);
    place.grant("made.tone");
    let module = place.write("page/made.tone.wasm", "");
    std::fs::write(&module, &planted).unwrap();
    let (ok, said) = place.oj(&["build", &patch, "--out", &place.path("page")]);
    assert!(!ok && said.contains("did not compile"), "{said}");
    assert!(!Path::new(&module).exists(), "{said}");
}

/// A written kind in Rust: a `kind.rs` whose id starts with `made.`, as the
/// desktop app writes one (`kind.oj` and `kind.rs`, no README).
const DC: &str = "kind made.dc\nin  level value default=0.5 min=0 max=1\nout audio stream\n";
const DC_RS: &str = "pub struct State;\n\npub fn process(_: &mut State, p: &Ports) {\n    let level = p.value(IN_LEVEL);\n    for sample in p.output(OUT_AUDIO) {\n        *sample = level;\n    }\n}\n";
const DC_PATCH: &str = "node a made.dc\nnode out audio.out\nwire a.audio -> out.audio\n";

/// A written `kind.rs` is asked about, refused, withheld from a page,
/// allowed and asked again after an edit exactly as a written `kind.sig`.
#[test]
fn a_written_kind_rs_runs_only_once_this_version_of_it_is_allowed() {
    let place = Place::new("rs-grant");
    place.write("kinds/made.dc/kind.oj", DC);
    place.write("kinds/made.dc/kind.rs", DC_RS);
    let patch = place.write("patch.oj", DC_PATCH);
    let (ok, said) = place.oj(&["grant", "made.dc", &patch, "--show", "--json"]);
    assert!(ok, "{said}");
    for part in [
        r#""worker":false"#,
        r#""written":true"#,
        r#""allowed":false"#,
    ] {
        assert!(said.contains(part), "{part} is not in {said}");
    }
    let (ok, said) = place.oj(&["grant", "made.dc", &patch, "--show"]);
    assert!(
        ok && said.contains("made.dc was written in kind.rs"),
        "{said}"
    );

    let said = place.refused(DC_PATCH);
    assert!(
        said.contains("kind 'made.dc' was written (its kind.rs)")
            && said.contains("oj grant made.dc"),
        "{said}"
    );
    let page = place.path("page");
    let module = place.path("page/made.dc.wasm");
    let (ok, said) = place.oj(&["build", &patch, "--out", &page]);
    assert!(ok && said.contains("not written to --out"), "{said}");
    assert!(!Path::new(&module).exists(), "{said}");

    place.grant("made.dc");
    let heard = place.render(DC_PATCH, "0.05");
    assert!(
        heard.iter().all(|s| (s - 0.5).abs() < 1e-6),
        "not the kind's sound"
    );
    let (ok, said) = place.oj(&["build", &patch, "--out", &page]);
    assert!(ok && Path::new(&module).is_file(), "{said}");

    // Taken back, the module an earlier build left for the page goes.
    let (ok, said) = place.oj(&["grant", "--revoke", "made.dc"]);
    assert!(ok, "{said}");
    let (ok, said) = place.oj(&["build", &patch, "--out", &page]);
    assert!(ok && said.contains("not written to --out"), "{said}");
    assert!(!Path::new(&module).exists(), "{said}");

    // An edit is another version.
    place.grant("made.dc");
    place.write(
        "kinds/made.dc/kind.rs",
        &DC_RS.replace("= level;", "= level * 0.5;"),
    );
    let said = place.refused(DC_PATCH);
    assert!(said.contains("oj grant made.dc"), "{said}");

    // A kind.rs whose id does not start with made. is no written kind: it
    // has nothing to allow, and needs its README.
    place.write("kinds/test.dc/kind.oj", &DC.replace("made.dc", "test.dc"));
    place.write("kinds/test.dc/kind.rs", DC_RS);
    let (_, listed) = place.oj(&["kinds", &patch]);
    assert!(listed.contains("README.md is missing"), "{listed}");
    place.write("kinds/test.dc/README.md", "A kind for the tests.\n");
    let (_, said) = place.oj(&["grant", "test.dc", &patch, "--show", "--json"]);
    assert!(said.contains(r#""written":false,"allowed":true"#), "{said}");
}

/// A written kind has one source: a folder with both is refused, and says so.
#[test]
fn a_written_kind_with_both_a_kind_sig_and_a_kind_rs_is_refused() {
    let place = Place::new("rs-both");
    place.write("kinds/made.dc/kind.oj", DC);
    place.write("kinds/made.dc/kind.rs", DC_RS);
    place.write("kinds/made.dc/kind.sig", "audio = level\n");
    let said = place.refused(DC_PATCH);
    assert!(
        said.contains("kind.rs and kind.sig are both here: a written kind has one source"),
        "{said}"
    );
}

/// What `oj` builds from `source` as `made.dc`, in a folder of its own: the
/// name of its file in the cache and its bytes.
fn compiled_dc(name: &str, source: &str) -> (String, Vec<u8>) {
    let place = Place::new(name);
    place.write("kinds/made.dc/kind.oj", DC);
    place.write("kinds/made.dc/kind.rs", source);
    let patch = place.write("patch.oj", DC_PATCH);
    let (ok, said) = place.oj(&["build", &patch]);
    assert!(ok, "{said}");
    let mut cached = std::fs::read_dir(place.path("kinds/.cache")).unwrap();
    let file = cached.next().unwrap().unwrap();
    assert!(cached.next().is_none());
    let name = file.file_name().to_string_lossy().into_owned();
    (name, std::fs::read(file.path()).unwrap())
}

/// A module planted in the cache under the name of the allowed version's
/// build never runs for a written `kind.rs`: only one this computer's
/// record says it built from that version.
#[test]
fn a_written_kind_rs_runs_what_oj_built_not_a_module_planted_in_its_cache() {
    let (name, own) = compiled_dc("rs-plant-own", DC_RS);
    let (_, planted) = compiled_dc("rs-plant-other", &DC_RS.replace("= level;", "= -level;"));
    assert_ne!(own, planted);
    let place = Place::new("rs-planted");
    place.write("kinds/made.dc/kind.oj", DC);
    place.write("kinds/made.dc/kind.rs", DC_RS);
    let cached = place.write(&format!("kinds/.cache/{name}"), "");
    std::fs::write(&cached, &planted).unwrap();
    place.grant("made.dc");
    let heard = place.render(DC_PATCH, "0.05");
    assert!(
        heard.iter().all(|s| (s - 0.5).abs() < 1e-6),
        "the planted module ran"
    );
    // Built here, its own module took the planted one's place.
    assert_ne!(std::fs::read(&cached).unwrap(), planted);
    let (ok, said) = place.oj(&["build", &place.path("patch.oj")]);
    assert!(ok && said.contains("up to date"), "{said}");
}

/// A frozen written `kind.rs` is compiled again, never run from the module
/// beside it, so its source is checked as any other first: one that would
/// read a file while it is built is refused before a compiler runs, even
/// with a module beside it and before anyone allowed it.
#[cfg(unix)]
#[test]
fn a_frozen_written_kind_rs_that_reaches_outside_is_refused_before_it_is_compiled() {
    use std::os::unix::fs::PermissionsExt;
    let place = Place::new("rs-frozen-reach");
    place.write("kinds/made.dc/kind.oj", DC);
    place.write("kinds/made.dc/kind.rs", DC_RS);
    let patch = place.write("patch.oj", DC_PATCH);
    let (ok, said) = place.oj(&["freeze", &patch]);
    assert!(ok, "{said}");
    let module = place.path("patch.oj.frozen/made.dc/kind.wasm");
    assert!(Path::new(&module).is_file(), "{said}");
    let secret = place.write("secret.txt", "not the kind's\n");
    place.write(
        "patch.oj.frozen/made.dc/kind.rs",
        &format!(
            "const SECRET: &str = include_str!(\"{secret}\");\n\n{}",
            DC_RS.replace("= level;", "= level + SECRET.len() as f32;")
        ),
    );
    let (ok, said) = place.oj(&["pin", &patch]);
    assert!(ok, "{said}");
    // A toolchain whose compiler writes down each time it is asked to
    // compile, run confined or not.
    let asked = place.path("asked");
    let toolchain = place.path("toolchain");
    let rustc = place.write(
        "toolchain/bin/rustc",
        &format!(
            "#!/bin/sh\ncase \"$1\" in\n  --print) echo '{toolchain}' ;;\n  \
             -V) echo 'rustc 1.0.0 (a test)' ;;\n  *) echo \"$*\" >> '{asked}'; exit 1 ;;\nesac\n"
        ),
    );
    std::fs::set_permissions(&rustc, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (ok, said) = place.oj_with(&["build", &patch], &[("OJ_RUSTC", &rustc)]);
    assert!(
        !ok && said.contains("kind 'made.dc': kind.rs uses `include_str`"),
        "{said}"
    );
    assert!(!Path::new(&asked).exists(), "a compiler ran");
    // Nor does a render compile it.
    let wav = place.path("out.wav");
    let (ok, said) = place.oj_with(
        &["render", &patch, "--seconds", "0.05", "--out", &wav],
        &[("OJ_RUSTC", &rustc)],
    );
    assert!(!ok && said.contains("uses `include_str`"), "{said}");
    assert!(!Path::new(&asked).exists(), "a compiler ran");
}

const SPIN_RS: &str = "pub struct State;\n\npub fn process(_: &mut State, p: &Ports) {\n    let mut n = 0u32;\n    loop {\n        n = core::hint::black_box(n.wrapping_add(1));\n        if n == 0 && p.value(IN_LEVEL) > 2.0 {\n            break;\n        }\n    }\n}\n";

/// A written `kind.rs` has the written kinds' patience: its language may
/// loop for ever, and the deadline stops it after 5 ms, where a kind.rs
/// that is not written gets 0.1 s.
#[test]
fn a_written_kind_rs_is_stopped_after_the_written_kinds_patience() {
    let place = Place::new("rs-patience");
    let spin = |id: &str| {
        place.write(&format!("kinds/{id}/kind.oj"), &DC.replace("made.dc", id));
        place.write(&format!("kinds/{id}/kind.rs"), SPIN_RS);
        place.write(&format!("kinds/{id}/README.md"), "Spins.\n");
        let patch = place.write(
            "patch.oj",
            &format!("node a {id}\nnode out audio.out\nwire a.audio -> out.audio\n"),
        );
        let wav = place.path("out.wav");
        place
            .oj(&["render", &patch, "--seconds", "0.05", "--out", &wav])
            .1
    };
    let said = spin("test.spin");
    assert!(
        said.contains("longer than the 0.1 s one run may take"),
        "{said}"
    );
    place.write(
        "kinds/made.spin/kind.oj",
        &DC.replace("made.dc", "made.spin"),
    );
    place.write("kinds/made.spin/kind.rs", SPIN_RS);
    place.grant("made.spin");
    let said = spin("made.spin");
    assert!(
        said.contains("longer than the 0.005 s one run may take"),
        "{said}"
    );
}

/// The program under `# kinds/<id>/kind.sig` in `core/docs/kinds.md`, "Loops and
/// tables", as the reader sees it.
fn shown_program(id: &str) -> String {
    let readme = include_str!("../../docs/kinds.md");
    let start = readme
        .find(&format!("# kinds/{id}/kind.sig"))
        .unwrap_or_else(|| panic!("core/docs/kinds.md has no {id}"));
    let block = &readme[start..];
    block[..block.find("```").unwrap()].to_string()
}

/// The `kind.oj` that document gives beside the program of `id`, in its
/// first line: `(kind.oj: <port>, <port>, ...)`, a port a line here.
fn readme_manifest(id: &str) -> String {
    let program = shown_program(id);
    let first = program.lines().next().unwrap();
    let ports = first
        .split_once("(kind.oj: ")
        .and_then(|(_, rest)| rest.strip_suffix(')'))
        .unwrap_or_else(|| panic!("the README gives no kind.oj for {id}: {first}"));
    let mut manifest = format!("kind {id}\n");
    for port in ports.split(", ") {
        manifest.push_str(port);
        manifest.push('\n');
    }
    manifest
}

/// The largest sample, in magnitude.
fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |most, s| most.max(s.abs()))
}

#[test]
#[allow(clippy::disallowed_methods)] // std's maths to check against, not to make sound.
fn loops_and_tables_make_partials_echoes_a_wavetable_and_a_convolution() {
    let place = Place::new("loops");
    // Each as the README shows it: its kind.oj and its program.
    for id in ["made.partials", "made.taps", "made.wavetable", "made.fir"] {
        place.kind(id, &readme_manifest(id), "kind.sig", &shown_program(id));
    }
    // The same three partials, worked out at every sample.
    place.kind(
        "made.direct",
        &readme_manifest("made.wavetable").replace("made.wavetable", "made.direct"),
        "kind.sig",
        "let t = tau * phasor(freq)\naudio = (sin(t) + 0.5 * sin(2 * t) + 0.25 * sin(3 * t)) * level * 0.5\n",
    );
    place.kind(
        "made.click",
        CLICK,
        "kind.sig",
        "let n = prev(n) + 1\naudio = select(n < 1.5, 1, 0)\n",
    );
    place.write("patch.oj", "");
    for kind in [
        "made.partials",
        "made.taps",
        "made.wavetable",
        "made.direct",
        "made.fir",
        "made.click",
    ] {
        place.grant(kind);
    }
    let alone =
        |node: &str| format!("node a {node}\nnode out audio.out\nwire a.audio -> out.audio\n");
    let through = |source: &str, fx: &str| {
        format!("node src {source}\nnode fx {fx}\nnode out audio.out\nwire src.audio -> fx.audio\nwire fx.audio -> out.audio\n")
    };

    // Partials: a saw of 120 Hz, which repeats every 400 samples, close
    // to the sum of its 32 sines worked out here.
    let saw = place.render(&alone("made.partials freq=120 level=0.5"), "0.2");
    let mut far = 0.0f32;
    for (n, got) in saw.iter().enumerate() {
        let p = (n as f64 * 120.0 / 48_000.0).fract();
        let want: f64 = (1..=32)
            .map(|k| (std::f64::consts::TAU * p * k as f64).sin() / k as f64)
            .sum::<f64>()
            * 0.25;
        far = far.max((want as f32 - got).abs());
    }
    assert!(far < 0.005, "the partials are {far} from their sum");
    assert!((0.3..0.6).contains(&peak(&saw)), "{}", peak(&saw));
    let repeats = worst(&saw[400..4_400], &saw[800..4_800]);
    assert!(repeats < 0.01, "{repeats}");

    // Taps: a click comes back four times, 750 samples apart (1/64 s),
    // each half the one before, and nothing else.
    let taps = place.render(
        &through("made.click", "made.taps spacing=0.015625 decay=0.5"),
        "0.1",
    );
    let heard: Vec<(usize, f32)> = taps
        .iter()
        .enumerate()
        .filter(|(_, s)| **s != 0.0)
        .map(|(i, s)| (i, *s))
        .collect();
    assert_eq!(
        heard,
        [
            (0, 1.0),
            (750, 0.5),
            (1_500, 0.25),
            (2_250, 0.125),
            (3_000, 0.0625)
        ]
    );

    // A wavetable: as the partials worked out at every sample, within
    // what reading a table of 512 between its places loses.
    let table = place.render(&alone("made.wavetable freq=220 level=0.5"), "0.2");
    let direct = place.render(&alone("made.direct freq=220 level=0.5"), "0.2");
    let apart = worst(&table, &direct);
    assert!(apart < 2e-4, "the wavetable is {apart} from its partials");
    assert!(peak(&table) > 0.3, "{}", peak(&table));

    // Copied as they stand, each sounds: a tone at its defaults, and the
    // taps give echoes of a click.
    for tone in ["made.partials", "made.wavetable"] {
        let heard = peak(&place.render(&alone(tone), "0.1"));
        assert!(heard > 0.3, "{tone} at its defaults: {heard}");
    }
    let echoes = place.render(&through("made.click", "made.taps"), "0.3");
    let after: Vec<f32> = echoes[1..].iter().copied().filter(|s| *s != 0.0).collect();
    assert_eq!(after.first(), Some(&0.6), "made.taps at its defaults");
    // Its ring holds the longest echo, 4 x 0.25 s, at 192 kHz.
    let longest = place.render_at(
        &through("made.click", "made.taps spacing=0.25 decay=0.5"),
        "1.05",
        "192000",
    );
    let heard: Vec<(usize, f32)> = longest
        .iter()
        .enumerate()
        .filter(|(_, s)| **s != 0.0)
        .map(|(i, s)| (i, *s))
        .collect();
    assert_eq!(
        heard,
        [
            (0, 1.0),
            (48_000, 0.5),
            (96_000, 0.25),
            (144_000, 0.125),
            (192_000, 0.0625)
        ],
        "made.taps at 192 kHz"
    );

    // A convolution of 64 taps, a lowpass at 2.4 kHz: a sine of 200 Hz
    // passes, one of 12 kHz does not.
    let low = place.render(&through("audio.sine freq=200 level=0.5", "made.fir"), "0.2");
    let high = place.render(
        &through("audio.sine freq=12000 level=0.5", "made.fir"),
        "0.2",
    );
    let (low, high) = (peak(&low[2_000..]), peak(&high[2_000..]));
    assert!((0.45..0.55).contains(&low), "200 Hz comes out at {low}");
    assert!(high < 0.01, "12 kHz comes out at {high}");
    eprintln!(
        "partials {far:e} from their sum, wavetable {apart:e} from its partials, \
         lowpass passes 200 Hz at {low}, 12 kHz at {high}"
    );
}

/// Each program put in place runs its `once` blocks again, on the tables
/// its nodes kept: from A to B and back to A, A's once block runs twice in
/// all, though B's table lies over the word where A noted that it ran and
/// leaves it as A wrote it. Never twice for one program in place.
#[cfg(unix)]
#[test]
fn a_once_block_runs_again_whenever_its_program_comes_back() {
    let place = Place::new("onceback");
    let a = "let t = table(1)\nonce { t[0] += 1 }\nv = t[0]\n";
    let b = "let t = table(2)\nt[0] = 7\nv = t[0]\n";
    place.kind(
        "made.back",
        "kind made.back\nout v value fail=zero\n",
        "kind.sig",
        a,
    );
    let patch = place.write("patch.oj", "node x made.back\n");
    place.grant("made.back");
    let mut served = served::Served::start(&place, &patch);
    served.say("watch x.v");
    // 1 from A's once block, 7 from B, then A's once block adds 1 to the
    // 7 B left in the table.
    for (source, then) in [(a, "value x.v 1"), (b, "value x.v 7"), (a, "value x.v 8")] {
        place.write("kinds/made.back/kind.sig", source);
        place.grant("made.back");
        let (ran, heard) = served.until(then, 30.0);
        assert!(ran.is_some(), "{then}: {heard:?}");
    }
    let (_, heard) = served.until("never said", 1.0);
    assert!(
        !heard.iter().any(|l| l.starts_with("value x.v")),
        "{heard:?}"
    );
}

/// `oj __compile --can-confine` says only whether the compiler would be
/// confined here, the way a build is: `yes` or `no`, and builds nothing.
#[test]
fn the_engine_says_whether_it_can_confine_the_compiler() {
    let out = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["__compile", "--can-confine"])
        .env_clear()
        .output()
        .expect("oj runs");
    assert!(out.status.success(), "{out:?}");
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(matches!(said.trim(), "yes" | "no"), "{said}");
    if !cfg!(target_os = "linux") {
        assert_eq!(said.trim(), "no", "only Linux confines the compiler");
    }
    assert_eq!(
        oj::kinds::can_confine(Path::new(env!("CARGO_BIN_EXE_oj"))),
        said.trim() == "yes"
    );
}
