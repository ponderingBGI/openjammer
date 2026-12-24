//! The steps of a served patch: written down line by line beside it, read
//! back in pieces, by one client at a time, and still there after the engine
//! was killed.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::Receiver;
use std::time::Duration;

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
        std::fs::write(&full, text).unwrap();
        full.display().to_string()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An `oj serve` that is ended when the test is.
struct Serving(std::process::Child);

impl Serving {
    fn start(patch: &str) -> Serving {
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch])
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let serving = Serving(child);
        let sock = format!("{patch}.sock");
        let started = std::time::Instant::now();
        while !Path::new(&sock).exists() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        serving
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.write.shutdown(std::net::Shutdown::Both);
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A client of the engine: what it hears arrives on a channel, so a test
/// can wait for a line or make sure none came. Dropped, its connection is
/// shut, as when a page is closed.
struct Client {
    write: std::os::unix::net::UnixStream,
    heard: Receiver<String>,
}

impl Client {
    fn new(patch: &str) -> Client {
        // The engine's socket file is there a moment before it listens: a
        // connection refused in that moment is asked again, for a second.
        let asked = std::time::Instant::now();
        let mut write = loop {
            match std::os::unix::net::UnixStream::connect(format!("{patch}.sock")) {
                Ok(stream) => break stream,
                Err(_) if asked.elapsed() < std::time::Duration::from_secs(1) => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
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
        let client = Client { write, heard };
        assert_eq!(client.next().as_deref(), Some("ok oj 1"));
        client
    }

    fn say(&mut self, line: &str) {
        self.write
            .write_all(format!("{line}\n").as_bytes())
            .unwrap();
        self.write.flush().unwrap();
    }

    /// Say one request and read its answer: whether it was taken, and the
    /// lines before `ok` or `refused`. Other lines said meanwhile (another
    /// client's `here`) are kept apart and returned too.
    fn ask(&mut self, line: &str) -> (bool, Vec<String>) {
        self.say(line);
        self.answer()
    }

    fn answer(&mut self) -> (bool, Vec<String>) {
        let mut said = Vec::new();
        loop {
            let line = self.next().expect("an answer");
            match line.as_str() {
                "ok" => return (true, said),
                "refused" => return (false, said),
                _ => said.push(line),
            }
        }
    }

    /// The next line heard, waiting at most ten seconds.
    fn next(&self) -> Option<String> {
        self.heard.recv_timeout(Duration::from_secs(10)).ok()
    }
}

const PATCH: &str = "node lfo ctl.lfo rate=2\n";

#[test]
fn steps_are_kept_by_the_client_with_the_pen_and_outlive_the_engine() {
    let scratch = Scratch::new("steps");
    let patch = scratch.write("song.oj", PATCH);
    let serving = Serving::start(&patch);

    let mut ann = Client::new(&patch);
    assert_eq!(ann.ask("steps"), (true, vec!["steps-pen yes".to_string()]));
    let mut bob = Client::new(&patch);
    assert_eq!(
        bob.ask("steps pen"),
        (true, vec!["steps-pen no".to_string()])
    );

    // A text in it keeps its spaces.
    let step = r#"{"k":"step","says":"two  spaces"}"#;
    assert_eq!(ann.ask(&format!("steps add {step}")), (true, vec![]));
    assert!(!bob.ask(&format!("steps add {step}")).0);
    assert!(!ann.ask("steps add not json").0);
    assert!(!ann.ask("steps what").0);
    let (_, said) = bob.ask("steps");
    assert_eq!(
        said,
        [format!("steps-line {step}"), "steps-pen no".to_string()]
    );

    // Many are read in pieces that follow each other.
    for n in 0..40 {
        let long = "x".repeat(9000);
        let line = format!(r#"{{"k":"step","n":{n},"x":"{long}"}}"#);
        assert!(ann.ask(&format!("steps add {line}")).0);
    }
    let (mut from, mut found) = (0, 0);
    loop {
        let (ok, said) = ann.ask(&format!("steps {from}"));
        assert!(ok);
        found += said
            .iter()
            .filter(|line| line.starts_with("steps-line "))
            .count();
        let next = said
            .iter()
            .find_map(|line| line.strip_prefix("steps-next "));
        let Some(next) = next else { break };
        assert!(next.parse::<u64>().unwrap() > from);
        from = next.parse().unwrap();
    }
    assert_eq!(found, 41);

    // The pen is free once its client is gone, and the others hear so.
    drop(ann);
    assert_eq!(bob.next().as_deref(), Some("steps free"));
    assert_eq!(
        bob.ask("steps pen"),
        (true, vec!["steps-pen yes".to_string()])
    );

    // Killed, not closed: nothing of it is lost.
    drop(serving);
    let _ = std::fs::remove_file(format!("{patch}.sock"));
    let _serving = Serving::start(&patch);
    let mut cat = Client::new(&patch);
    let (_, said) = cat.ask("steps");
    assert_eq!(said[0], format!("steps-line {step}"));
}
