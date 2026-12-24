//! The program that speaks Ableton Link, as the engine speaks to it.
#![cfg(feature = "link")]

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Programs of two tests at once would be in one session.
static ONE: Mutex<()> = Mutex::new(());

struct Program {
    child: Child,
    to: Option<ChildStdin>,
    from: Receiver<Said>,
    asked: u64,
}

/// A `session` line.
#[derive(Debug, Clone, Copy)]
struct Said {
    clock: u64,
    now: i64,
    peers: u32,
    bpm: f64,
    beat: f64,
    playing: bool,
    since: i64,
}

fn read(line: &str) -> Said {
    let field = |name: &str| {
        let words = line.strip_prefix("session ").expect(line);
        let mut fields = words.split(' ').filter_map(|word| word.split_once('='));
        fields.find(|(key, _)| *key == name).expect(line).1
    };
    Said {
        clock: field("clock").parse().unwrap(),
        now: field("now").parse().unwrap(),
        peers: field("peers").parse().unwrap(),
        bpm: field("bpm").parse().unwrap(),
        beat: field("beat").parse().unwrap(),
        playing: field("playing") == "1",
        since: field("since").parse().unwrap(),
    }
}

impl Program {
    fn start(bpm: f64) -> Program {
        let mut child = Command::new(env!("CARGO_BIN_EXE_oj-link"))
            .arg(bpm.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let from = BufReader::new(child.stdout.take().unwrap());
        let (say, said) = channel();
        std::thread::spawn(move || {
            for line in from.lines().map_while(Result::ok) {
                let _ = say.send(read(&line));
            }
        });
        Program {
            to: child.stdin.take(),
            child,
            from: said,
            asked: 0,
        }
    }

    fn tell(&mut self, line: &str) {
        let to = self.to.as_mut().unwrap();
        to.write_all(format!("{line}\n").as_bytes()).unwrap();
    }

    /// The session as it is now.
    fn now(&mut self) -> Said {
        self.asked += 1;
        self.tell(&format!("clock {}", self.asked));
        loop {
            let said = self.from.recv_timeout(Duration::from_secs(10)).unwrap();
            if said.clock == self.asked {
                return said;
            }
        }
    }

    fn until(&mut self, what: &str, is: impl Fn(&Said) -> bool) -> Said {
        let since = Instant::now();
        loop {
            let said = self.now();
            if is(&said) {
                return said;
            }
            assert!(
                since.elapsed() < Duration::from_secs(20),
                "never: {what}, but {said:?}"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn it_says_what_the_session_is_and_takes_what_the_engine_asks() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut program = Program::start(97.0);
    // Whoever else is on this network may have brought a tempo of its own.
    program.now();
    let now = program.now().now;
    program.tell(&format!("tempo 131.5 {now}"));
    let said = program.until("the tempo", |said| (said.bpm - 131.5).abs() < 0.001);
    let later = program.now();
    let beats = (later.now - said.now) as f64 * 131.5 / 60e6;
    assert!((later.beat - said.beat - beats).abs() < 1e-3);

    let at = later.now + 20_000;
    program.tell(&format!("play {at}"));
    let said = program.until("play", |said| said.playing);
    assert!((said.since - at).abs() <= 1, "{said:?}, not {at}");
    program.tell(&format!("stop {}", at + 50_000));
    program.until("stop", |said| !said.playing);

    // It leaves with the engine.
    program.to = None;
    let since = Instant::now();
    while program.child.try_wait().unwrap().is_none() {
        assert!(since.elapsed() < Duration::from_secs(10), "it goes on");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// On Linux only: the machines the other systems are tested on do not always
/// let two programs find each other.
#[cfg(target_os = "linux")]
#[test]
fn two_programs_share_a_beat() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut first = Program::start(100.0);
    // Alone it is told where a bar of three beats is.
    let now = first.now();
    if now.peers == 0 {
        first.tell(&format!("place 1.5 {} 3", now.now));
        first.until("the place", |said| {
            let beat = said.beat - (said.now - now.now) as f64 * said.bpm / 60e6;
            ((beat - 1.5) / 3.0 - ((beat - 1.5) / 3.0).round()).abs() < 1e-3
        });
    }
    std::thread::sleep(Duration::from_millis(300));
    let mut second = Program::start(133.0);
    second.until("the first is there", |said| said.peers > 0);
    let bpm = first
        .until("the second is there", |said| said.peers > 0)
        .bpm;
    second.until("one tempo", |said| (said.bpm - bpm).abs() < 0.001);
    std::thread::sleep(Duration::from_millis(200));
    let apart = |first: &mut Program, second: &mut Program| {
        let (a, b) = (first.now(), second.now());
        let off = b.beat - a.beat - (b.now - a.now) as f64 * a.bpm / 60e6;
        (off - (off / 4.0).round() * 4.0) * 60_000.0 / a.bpm
    };
    let ms = apart(&mut first, &mut second);
    assert!(ms.abs() < 2.0, "{ms} ms apart");

    let now = second.now().now;
    second.tell(&format!("tempo 90 {now}"));
    first.until("the other's tempo", |said| (said.bpm - 90.0).abs() < 0.001);
    first.tell(&format!("play {now}"));
    second.until("the other's play", |said| said.playing);
}
