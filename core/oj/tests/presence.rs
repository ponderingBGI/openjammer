//! Presence on a served patch: who else is on the engine, told with `here`
//! and `who`, never written to the patch, its layout or any file. And that an
//! edit of one client is heard whole: what it says from `hold` to `go`.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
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

    /// Every file in the folder with what it holds, but the meeting point.
    fn files(&self) -> Vec<(String, Vec<u8>)> {
        let mut found: Vec<(String, Vec<u8>)> = std::fs::read_dir(&self.0)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_none_or(|e| e != "sock"))
            .map(|path| {
                let bytes = std::fs::read(&path).unwrap_or_default();
                (path.display().to_string(), bytes)
            })
            .collect();
        found.sort();
        found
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

    /// Every line heard within `ms` milliseconds.
    fn quiet_for(&self, ms: u64) -> Vec<String> {
        let mut heard = Vec::new();
        loop {
            match self.heard.recv_timeout(Duration::from_millis(ms)) {
                Ok(line) => heard.push(line),
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return heard,
            }
        }
    }

    /// This client's number, as `who` says it.
    fn number(&mut self) -> String {
        let (ok, said) = self.ask("who");
        assert!(ok, "{said:?}");
        said[0]
            .strip_prefix("you ")
            .expect("who says you first")
            .to_string()
    }
}

const PATCH: &str = "node lfo ctl.lfo rate=2\nnode out ctl.scale\nwire lfo.value -> out.value\n";

#[test]
fn presence_is_told_to_the_others_listed_by_who_and_gone_with_its_client() {
    let scratch = Scratch::new("presence");
    let patch = scratch.write("live.oj", PATCH);
    let _serving = Serving::start(&patch);
    let before = scratch.files();

    let mut ann = Client::new(&patch);
    let mut bob = Client::new(&patch);
    let ann_n = ann.number();
    let bob_n = bob.number();
    assert_ne!(ann_n, bob_n);

    // Ann says who she is: Bob hears it with her number, she hears only `ok`.
    let shown = r#"name="Ann" colour=#3b82f6 at=120,40 view=- chosen=lfo"#;
    assert_eq!(ann.ask(&format!("here {shown}")), (true, vec![]));
    assert_eq!(bob.next().unwrap(), format!("here {ann_n} {shown}"));
    assert_eq!(ann.quiet_for(200), Vec::<String>::new());

    // A client that comes later asks `who` and hears both, itself first.
    let mut cat = Client::new(&patch);
    assert_eq!(bob.ask(r#"here name="Bob""#), (true, vec![]));
    assert_eq!(ann.next().unwrap(), format!(r#"here {bob_n} name="Bob""#));
    // Cat is in already, so it hears Bob as he says it.
    assert_eq!(cat.next().unwrap(), format!(r#"here {bob_n} name="Bob""#));
    let (ok, said) = cat.ask("who");
    assert!(ok);
    assert_eq!(
        said[1..],
        [
            format!("here {ann_n} {shown}"),
            format!(r#"here {bob_n} name="Bob""#)
        ]
    );
    assert!(said[0].starts_with("you "), "{said:?}");

    // The last thing said counts.
    assert!(ann.ask(r#"here name="Ann" at=-"#).0);
    assert!(bob.next().unwrap().ends_with("at=-"));
    assert!(cat.next().unwrap().ends_with("at=-"));
    let (_, said) = cat.ask("who");
    assert!(
        said.contains(&format!(r#"here {ann_n} name="Ann" at=-"#)),
        "{said:?}"
    );

    // Presence is no edit: no `op`, no `layout`, nothing written.
    assert!(!bob
        .quiet_for(200)
        .iter()
        .any(|l| l.starts_with("op ") || l.starts_with("layout ")));
    assert_eq!(scratch.files(), before, "nothing was written");

    // Ann says bye: everyone else hears she is gone. A client that never
    // showed itself leaves without a word.
    ann.say("bye");
    assert_eq!(bob.next().unwrap(), format!("gone {ann_n}"));
    assert_eq!(cat.next().unwrap(), format!("gone {ann_n}"));
    drop(cat);
    assert_eq!(bob.quiet_for(300), Vec::<String>::new());

    // Bob's connection breaks without a bye: the same.
    let mut dan = Client::new(&patch);
    drop(bob);
    assert_eq!(dan.next().unwrap(), format!("gone {bob_n}"));
    let (_, said) = dan.ask("who");
    assert_eq!(said.len(), 1, "nobody is left: {said:?}");
    assert_eq!(scratch.files(), before, "nothing was written");
}

#[test]
fn presence_is_held_to_its_size_and_rate() {
    let scratch = Scratch::new("presence-limits");
    let patch = scratch.write("live.oj", PATCH);
    let _serving = Serving::start(&patch);
    let mut ann = Client::new(&patch);
    let bob = Client::new(&patch);
    let ann_n = ann.number();

    // Too long, empty or with a control character: refused, and nobody hears it.
    let long = format!("here name=\"{}\"", "a".repeat(1100));
    let (ok, why) = ann.ask(&long);
    assert!(!ok && why[0].contains("at most 1024 bytes"), "{why:?}");
    let (ok, why) = ann.ask("here");
    assert!(!ok && why[0].contains("expected: here"), "{why:?}");
    let (ok, why) = ann.ask("here name=\"a\tb\"");
    assert!(!ok && why[0].contains("control"), "{why:?}");
    // Exactly 1024 bytes is taken.
    let full = format!("n={}", "b".repeat(1022));
    assert!(ann.ask(&format!("here {full}")).0);
    assert_eq!(bob.next().unwrap(), format!("here {ann_n} {full}"));

    // Forty at once: the first twenty are told, then they are refused until
    // time has passed. Bob hears exactly the ones taken.
    let burst: String = (0..40).map(|i| format!("here at={i},0\n")).collect();
    ann.write.write_all(burst.as_bytes()).unwrap();
    ann.write.flush().unwrap();
    let answers: Vec<bool> = (0..40).map(|_| ann.answer().0).collect();
    let taken = answers.iter().filter(|ok| **ok).count();
    assert!((19..30).contains(&taken), "{taken} taken: {answers:?}");
    assert!(answers[..18].iter().all(|ok| *ok), "{answers:?}");
    let heard = bob.quiet_for(300);
    assert_eq!(heard.len(), taken, "{heard:?}");
    assert!(heard
        .iter()
        .all(|l| l.starts_with(&format!("here {ann_n} at="))));

    // A second later the budget is back.
    std::thread::sleep(Duration::from_millis(1100));
    for i in 0..20 {
        assert!(ann.ask(&format!("here at={i},1")).0, "{i}");
    }
}

/// Whether the node plays: only what runs can be watched.
fn plays(client: &mut Client, port: &str) -> bool {
    client.ask(&format!("watch {port}")).0
}

#[test]
fn an_edit_of_many_lines_plays_at_its_go_and_not_before() {
    let scratch = Scratch::new("hold");
    let patch = scratch.write("live.oj", PATCH);
    let _serving = Serving::start(&patch);
    let mut ann = Client::new(&patch);
    assert!(ann.ask("hold").0);
    assert!(ann.ask("node b ctl.lfo rate=3").0);
    // A line that does not fit is refused at once, as without a hold.
    assert!(!ann.ask("wire b.nothing -> out.value").0);
    assert!(!plays(&mut ann, "b.value"));
    assert!(ann.ask("go").0);
    assert!(plays(&mut ann, "b.value"));

    // Two at once: it plays when both are done, one of them by leaving.
    let mut bob = Client::new(&patch);
    assert!(ann.ask("hold").0);
    assert!(bob.ask("hold").0);
    assert!(bob.ask("node c ctl.lfo").0);
    assert!(ann.ask("go").0);
    assert!(!plays(&mut ann, "c.value"));
    drop(bob);
    let began = std::time::Instant::now();
    while !plays(&mut ann, "c.value") {
        assert!(began.elapsed().as_secs() < 4, "it never played");
        std::thread::sleep(Duration::from_millis(20));
    }

    // One who never says it holds it for five seconds.
    assert!(ann.ask("hold").0);
    assert!(ann.ask("node d ctl.lfo").0);
    std::thread::sleep(Duration::from_secs(4));
    assert!(!plays(&mut ann, "d.value"));
    std::thread::sleep(Duration::from_millis(1500));
    assert!(plays(&mut ann, "d.value"));
}

#[test]
fn the_song_plays_on_as_it_was_until_an_edit_of_it_is_whole() {
    let scratch = Scratch::new("hold-song");
    let patch = scratch.write(
        "live.oj",
        "node clock ctl.transport\nnode bass timeline.track\nnode out audio.poly\n\
         wire clock.beat -> bass.clock\nwire bass.notes -> out.notes\n",
    );
    scratch.write(
        "live.oj.song",
        "node song song ppq=960\nnode bass track\nnode m0 midi len=960000\n\
         node m0.n0 note of=\"m0\" at=960 len=950000 key=60\n\
         node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=960000\n",
    );
    let _serving = Serving::start(&patch);
    let mut ann = Client::new(&patch);
    // Whether the key is held some time on.
    let held = |ann: &mut Client| {
        std::thread::sleep(Duration::from_millis(300));
        let (ok, lines) = ann.ask("watch bass.notes");
        assert!(ok, "{lines:?}");
        let said = lines.iter().rfind(|l| l.starts_with("value bass.notes"));
        said.is_some_and(|line| line.split(' ').any(|word| word == "60"))
    };
    let began = std::time::Instant::now();
    while !held(&mut ann) {
        assert!(began.elapsed().as_secs() < 10, "it never sounded");
    }
    assert!(ann.ask("hold").0);
    let (ok, undo) = ann.ask("song del c0");
    assert!(ok, "{undo:?}");
    assert!(held(&mut ann), "before the edit is whole");
    for line in undo.iter().filter_map(|line| line.strip_prefix("undo ")) {
        assert!(ann.ask(&format!("song {line}")).0, "{line}");
    }
    assert!(ann.ask("go").0);
    assert!(held(&mut ann), "after one that changed nothing");
    assert!(ann.ask("hold").0);
    assert!(ann.ask("song del c0").0);
    assert!(ann.ask("go").0);
    assert!(!held(&mut ann), "after the clip went");
}

#[test]
fn an_edit_that_cannot_play_is_refused_at_its_go_and_can_be_taken_back() {
    let scratch = Scratch::new("hold-refused");
    let patch = scratch.write("live.oj", PATCH);
    let bad = scratch.0.join("kinds/t.bad");
    std::fs::create_dir_all(&bad).unwrap();
    std::fs::write(bad.join("kind.oj"), "kind t.bad\nout value value\n").unwrap();
    std::fs::write(bad.join("kind.rs"), "this is no program\n").unwrap();
    std::fs::write(bad.join("README.md"), "A kind that does not build.\n").unwrap();
    let _serving = Serving::start(&patch);
    let mut ann = Client::new(&patch);
    assert!(ann.ask("hold").0);
    assert!(ann.ask("node b ctl.lfo").0);
    assert!(ann.ask("node bad t.bad").0);
    let (ok, why) = ann.ask("go");
    assert!(!ok && !why.is_empty(), "{why:?}");
    assert!(plays(&mut ann, "lfo.value"));
    assert!(ann.ask("del bad").0);
    assert!(plays(&mut ann, "b.value"));
}
