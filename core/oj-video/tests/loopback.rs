//! A picture sent by one `oj-video` and received by another, through the
//! system's own way (Syphon or Spout), as Resolume or OBS would.
#![cfg(any(
    target_os = "macos",
    all(target_os = "windows", target_arch = "x86_64", target_env = "msvc")
))]

use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

const SENT_AS: &str = "Loopback";
const LISTED_AS: &str = "Openjammer: Loopback";
const PATIENCE: Duration = Duration::from_secs(20);

/// What a process says: a line, or a frame with its size and pixels.
#[derive(Debug, PartialEq)]
enum Heard {
    Line(String),
    Frame(usize, usize, Vec<u8>),
}

struct Ran(Child);

impl Drop for Ran {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn run(args: &[&str]) -> (Ran, ChildStdin, Receiver<Heard>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_oj-video"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let (stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    let (tell, heard) = channel();
    std::thread::spawn(move || {
        let mut from: BufReader<ChildStdout> = BufReader::new(stdout);
        let mut line = String::new();
        while from.read_line(&mut line).is_ok_and(|n| n > 0) {
            let words: Vec<&str> = line.split_whitespace().collect();
            let next = match words[..] {
                ["frame", w, h] => {
                    let (w, h) = (w.parse().unwrap(), h.parse().unwrap());
                    let mut pixels = vec![0; w * h * 4];
                    from.read_exact(&mut pixels).unwrap();
                    Heard::Frame(w, h, pixels)
                }
                _ => Heard::Line(line.trim_end().to_string()),
            };
            if tell.send(next).is_err() {
                return;
            }
            line.clear();
        }
    });
    (Ran(child), stdin, heard)
}

/// Wait for something `wanted`; what was heard until then when it never comes.
fn wait_for(from: &Receiver<Heard>, what: &str, mut wanted: impl FnMut(&Heard) -> bool) {
    let until = Instant::now() + PATIENCE;
    let mut before = Vec::new();
    loop {
        let left = until.saturating_duration_since(Instant::now());
        match from.recv_timeout(left) {
            Ok(heard) if wanted(&heard) => return,
            Ok(Heard::Line(line)) => before.push(line),
            Ok(Heard::Frame(w, h, p)) => {
                before.truncate(40);
                before.push(format!("frame {w}x{h} {:?}", &p[..p.len().min(16)]));
            }
            Err(e) => panic!("no {what} ({e:?}); heard {before:#?}"),
        }
    }
}

/// A picture no turning over, mirroring or swapping of colours leaves alone.
fn picture(width: usize, height: usize, blue: u8) -> Vec<u8> {
    let pixel = |at: usize| {
        let (x, y) = (at % width, at / width);
        [(x * 255 / width) as u8, (y * 255 / height) as u8, blue, 255]
    };
    (0..width * height).flat_map(pixel).collect()
}

fn give(to: &mut ChildStdin, width: usize, height: usize, pixels: &[u8]) {
    writeln!(to, "frame {width} {height}").unwrap();
    to.write_all(pixels).unwrap();
    to.flush().unwrap();
}

#[test]
fn a_picture_sent_is_listed_and_received_as_it_was() {
    let (sender, mut frames, sent) = run(&["out", SENT_AS]);
    let first = picture(62, 34, 200);
    give(&mut frames, 62, 34, &first);
    wait_for(
        &sent,
        "first word of the sender",
        |heard| matches!(heard, Heard::Line(line) if line.starts_with("seen ")),
    );

    let (_looker, _looking, list) = run(&["look"]);
    let listed = Heard::Line(LISTED_AS.into());
    wait_for(&list, "source in the list", |heard| *heard == listed);

    // One that stands still comes too.
    let (_receiver, _receiving, got) = run(&["in", "4096", LISTED_AS]);
    let still = Heard::Frame(62, 34, first);
    wait_for(&got, "still picture", |heard| *heard == still);
    let seen = Heard::Line("seen 1".into());
    if cfg!(target_os = "macos") {
        wait_for(&sent, "word that it is received", |heard| *heard == seen);
    }

    // The next one, and one of another size.
    for (width, height, blue) in [(62, 34, 10), (128, 72, 90)] {
        let next = picture(width, height, blue);
        give(&mut frames, width, height, &next);
        let next = Heard::Frame(width, height, next);
        wait_for(&got, "next picture", |heard| *heard == next);
    }

    // The sender ends: the source goes from the list and is waited for.
    drop(frames);
    wait_for(
        &list,
        "empty list",
        |heard| matches!(heard, Heard::Line(line) if line == "sources 0"),
    );
    let waits = Heard::Line(format!("said waiting for {LISTED_AS}"));
    wait_for(&got, "word that it waits", |heard| *heard == waits);
    drop(sender);
}
