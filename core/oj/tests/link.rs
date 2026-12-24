//! Playing in time with other programs, with a program that speaks as
//! `oj-link` does in its place, so that no test needs a network. That program
//! itself is tested where it is.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

/// A stand-in for `oj-link`: its session is what the file `session` says,
/// after `now=`, and it writes down what it is asked. Its clock is the
/// seconds since 1970, in microseconds.
const STAND_IN: &str = r#"#!/usr/bin/env python3
import os, select, sys, time
folder = os.environ["OJ_TEST_DIR"]
now = lambda: int(time.time() * 1e6)
start, was = now(), ""
open(folder + "/asked", "a").write("start " + sys.argv[1] + "\n")
def say(clock):
    at = now()
    words = open(folder + "/session").read().split()
    said = dict(word.split("=") for word in words)
    beat = float(said.pop("beat")) + (at - int(said["from"])) * float(said["bpm"]) / 60e6
    print(f"session clock={clock} now={at} peers={said['peers']} bpm={said['bpm']} "
          f"beat={beat} playing={said['playing']} since={said['since']}", flush=True)
    return words
buffered = b""
while True:
    if select.select([0], [], [], 0.005)[0]:
        got = os.read(0, 4096)
        if not got:
            break
        *lines, buffered = (buffered + got).split(b"\n")
        for line in lines:
            line = line.decode()
            if line.startswith("clock"):
                was = say(line.split()[1])
            else:
                open(folder + "/asked", "a").write(line + "\n")
    elif open(folder + "/session").read().split() != was:
        was = say(0)
"#;

struct Stage {
    dir: PathBuf,
    patch: String,
    engine: std::process::Child,
}

fn now() -> i64 {
    let since = std::time::UNIX_EPOCH.elapsed().unwrap();
    since.as_micros() as i64
}

impl Stage {
    fn new(name: &str, session: &str) -> Stage {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("oj-link-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let helper = dir.join("oj-link");
        std::fs::write(&helper, STAND_IN).unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
        let file = dir.join("live.oj");
        std::fs::write(&file, "node t ctl.transport bpm=100 autoplay=0\n").unwrap();
        let engine = Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("serve")
            .arg(&file)
            .env("OJ_STORE", "")
            .env("OJ_LINK", &helper)
            .env("OJ_TEST_DIR", &dir)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let patch = file.display().to_string();
        let stage = Stage { dir, patch, engine };
        stage.session(session);
        stage.until("the engine listens", || {
            PathBuf::from(format!("{}.sock", stage.patch)).exists()
        });
        stage
    }

    /// What the session is from now on. Read whole, never half written.
    fn session(&self, words: &str) {
        let next = self.dir.join("next");
        std::fs::write(&next, words).unwrap();
        std::fs::rename(next, self.dir.join("session")).unwrap();
    }

    fn asked(&self) -> String {
        std::fs::read_to_string(self.dir.join("asked")).unwrap_or_default()
    }

    fn tell(&self, line: &str) -> String {
        let told = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["tell", &self.patch, line])
            .output()
            .expect("oj tell runs");
        String::from_utf8_lossy(&told.stdout).into_owned()
    }

    fn until(&self, what: &str, mut is: impl FnMut() -> bool) {
        let since = Instant::now();
        while !is() {
            assert!(
                since.elapsed() < Duration::from_secs(60),
                "never: {what}; asked:\n{}",
                self.asked()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Wait until an answer to `line` holds `part`.
    fn hears(&self, line: &str, part: &str) {
        self.until(&format!("{line}: {part}"), || {
            self.tell(line).contains(part)
        });
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = self.engine.kill();
        let _ = self.engine.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn it_follows_the_others_and_passes_on_what_is_done_here() {
    let from = now();
    let session = |peers: u32, bpm: f64, playing: u32, since: i64| {
        format!("from={from} beat=0 peers={peers} bpm={bpm} playing={playing} since={since}")
    };
    let stage = Stage::new("both", &session(1, 125.0, 1, 1));
    assert!(stage.tell("link").contains("link off"));
    stage.tell("link on");
    // It brings its own tempo, and takes the others'. That they play already
    // starts nothing.
    stage.hears("link", "link on peers=1 bpm=125");
    stage.hears(
        "transport",
        "stopped position=0.000000 bar=1 beat=1 bpm=125",
    );
    assert!(stage.asked().starts_with("start 100\n"));

    // Play here is their play too, and waits for their bar.
    stage.tell("transport play");
    stage.until("play is passed on", || stage.asked().contains("play "));
    stage.hears("transport", " playing ");
    let line = stage.tell("transport");
    let time = stage.tell("time");
    let field = |name: &str| {
        let words = line.split_whitespace();
        let mut found = words.filter_map(|word| word.strip_prefix(name));
        found.next().unwrap().parse::<f64>().unwrap()
    };
    let words: Vec<f64> = (time.split_whitespace())
        .filter_map(|word| word.parse().ok())
        .collect();
    let heard = field("position=") + (words[0] - field("frame=")) / words[2] * 125.0 / 60.0;
    let theirs = (now() - from) as f64 * 125.0 / 60e6;
    let off = heard - theirs;
    let off = (off - (off / 4.0).round() * 4.0) * 60_000.0 / 125.0;
    // `oj tell` is a program that starts, so some time has passed.
    assert!((-1000.0..40.0).contains(&off), "{off} ms from the bar");

    // The tempo is everyone's: it is asked for, and changes when they agree.
    stage.tell("transport tempo 100");
    stage.until("the tempo is passed on", || {
        stage.asked().contains("tempo 100 ")
    });
    assert!(stage.tell("transport").contains("bpm=125"));
    stage.session(&session(1, 100.0, 1, 1));
    stage.hears("transport", "bpm=100");

    // Their stop stops it, and is not passed back.
    let asked = stage.asked();
    stage.session(&session(1, 100.0, 0, now()));
    stage.hears("transport", " stopped ");
    stage.session(&session(1, 100.0, 1, now()));
    stage.hears("transport", " playing ");
    assert_eq!(stage.asked(), asked);

    // Alone again it plays on, at a tempo of its own, and they who come
    // next are told where it is.
    stage.session(&session(0, 100.0, 1, 1));
    stage.until("they are gone", || stage.tell("link").contains("peers=0"));
    stage.tell("transport seek 1.5");
    stage.until("its place is told", || stage.asked().contains("place "));
    stage.tell("transport tempo 90");
    stage.hears("transport", "bpm=90");
    stage.until("its tempo is told", || stage.asked().contains("tempo 90 "));

    stage.tell("link off");
    assert!(stage.tell("link").contains("link off"));
    assert!(stage.tell("transport").contains(" playing "));
}

#[test]
fn a_program_that_ends_is_started_again_and_one_that_is_missing_is_said() {
    let stage = Stage::new("again", "from=0 beat=0 peers=0 bpm=100 playing=0 since=0");
    stage.tell("link on");
    stage.hears("link", "link on peers=0 bpm=100");
    // It ends on a session it cannot read.
    stage.session("");
    stage.hears("link", "why=");
    stage.session("from=0 beat=0 peers=0 bpm=100 playing=0 since=0");
    stage.hears("link", "link on peers=0 bpm=100");
    assert!(stage.asked().matches("start ").count() >= 2);

    stage.tell("link off");
    std::fs::remove_file(stage.dir.join("oj-link")).unwrap();
    stage.tell("link on");
    stage.hears("link", "does not start");
}
