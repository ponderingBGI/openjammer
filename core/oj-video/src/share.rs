//! Live video on macOS and Windows: their cameras, and the pictures programs
//! share under a name, one at a time as they are made (Syphon and Spout). The
//! system is a [`System`]; what is done with it is the same on both.

use crate::frame::{self, Frame};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub type Said<T> = Result<T, String>;

/// The program others see our pictures come from.
pub const APP: &str = "Openjammer";

/// Why pixels cannot be read: all others lie in ways that are.
pub const DEEP: &str = "its pixels are not of 8 bits a colour";

/// Why a camera does not open: the person did not let Openjammer.
pub const ALLOW: &str = "allow the camera for Openjammer in the system's privacy settings";
/// Why a camera does not open: only one program has it at a time.
pub const BUSY: &str = "another program uses it";

/// How long between two looks at what there is.
const LOOK: Duration = Duration::from_millis(250);
/// How long between two looks for a new frame, from the engine or a source.
const POLL: Duration = Duration::from_millis(3);
/// How often a picture that stands still is sent again, for a program that
/// has just begun to look.
const AGAIN: Duration = Duration::from_millis(200);

/// A camera, or a picture another program sends.
#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    /// What the system knows it by.
    pub key: String,
    /// What a person knows it by.
    pub name: String,
    /// It is one of ours.
    pub ours: bool,
}

/// What a source has for us.
pub enum Next {
    Frame(Frame),
    /// Nothing that was not given yet.
    Nothing,
    /// Nothing ever again.
    Gone,
    /// Pixels we cannot read: why.
    Unread(String),
}

/// Where the pictures are.
pub trait System: Sized {
    /// A source that is received.
    type From;
    /// A picture that is sent.
    type To;
    fn new() -> Said<Self>;
    /// Let the system tell what is new, for at most so long.
    fn turn(&mut self, patience: Duration);
    /// What there is to receive, the cameras first.
    fn sources(&mut self) -> Vec<Source>;
    /// Receive a source, in frames whose longest side need not be more than
    /// `side`.
    fn take(&mut self, key: &str, side: u32) -> Said<Self::From>;
    fn next(&mut self, from: &mut Self::From) -> Next;
    fn offer(&mut self, name: &str) -> Said<Self::To>;
    fn send(&mut self, to: &mut Self::To, frame: &Frame) -> Said<()>;
    /// Whether a program receives it.
    fn seen(&self, to: &Self::To) -> bool;
}

/// The sources with names told apart: the second of a name is `name (2)`.
fn named(mut sources: Vec<Source>) -> Vec<Source> {
    for at in 0..sources.len() {
        let called = match frame::one_line(&sources[at].name) {
            name if name.is_empty() => "Video".to_string(),
            name => name,
        };
        let taken = |name: &str| sources[..at].iter().any(|s| s.name == name);
        let mut names = (2..).map(|n| format!("{called} ({n})"));
        sources[at].name = match taken(&called) {
            false => called,
            true => names.find(|name| !taken(name)).unwrap_or(called),
        };
    }
    sources
}

/// Whether the engine still listens: set false when the standard input ends.
fn while_listened_to() -> Arc<AtomicBool> {
    let listening = Arc::new(AtomicBool::new(true));
    let told = listening.clone();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        told.store(false, Ordering::Relaxed);
    });
    listening
}

/// `oj-video look`.
pub fn look<S: System>() -> Said<()> {
    let listening = while_listened_to();
    looks(&mut S::new()?, &mut std::io::stdout(), &listening);
    Ok(())
}

fn looks(system: &mut impl System, out: &mut impl Write, listening: &AtomicBool) {
    // What is there answers within a moment of being asked: an empty list
    // is not said before.
    system.turn(LOOK);
    let mut told: Option<Vec<String>> = None;
    while listening.load(Ordering::Relaxed) {
        let names = named(system.sources()).into_iter().map(|s| s.name);
        let names: Vec<String> = names.collect();
        if told.as_ref() != Some(&names) {
            let mut lines = format!("sources {}\n", names.len());
            names.iter().for_each(|name| lines.extend([name, "\n"]));
            if (out.write_all(lines.as_bytes()).and_then(|()| out.flush())).is_err() {
                return;
            }
            told = Some(names);
        }
        system.turn(LOOK);
    }
}

/// `oj-video in`.
pub fn receive<S: System>(side: u32, name: &str) -> Said<()> {
    let listening = while_listened_to();
    let out = &mut std::io::stdout();
    receives(&mut S::new()?, (side, name), out, &listening);
    Ok(())
}

fn receives<S: System>(
    system: &mut S,
    (side, name): (u32, &str),
    out: &mut impl Write,
    listening: &AtomicBool,
) {
    let mut said = String::new();
    let mut tell = |out: &mut _, words: String| {
        if words != said {
            let line = frame::one_line(&words);
            let _ = Write::write_all(out, format!("said {line}\n").as_bytes());
            let _ = Write::flush(out);
            said = words;
        }
    };
    let mut now: Option<(Source, S::From)> = None;
    while listening.load(Ordering::Relaxed) {
        let Some((source, from)) = &mut now else {
            system.turn(LOOK / 5);
            let mut sources = named(system.sources()).into_iter();
            let chosen = sources.find(|source| match name {
                "" => !source.ours,
                name => source.name == name,
            });
            match (chosen.map(|s| (system.take(&s.key, side), s)), name) {
                (Some((Ok(from), source)), _) => now = Some((source, from)),
                (Some((Err(why), source)), _) => {
                    tell(out, format!("{}: {why}", source.name));
                    system.turn(LOOK);
                }
                (None, "") => tell(out, "no camera, and no program sends video".into()),
                (None, name) => tell(out, format!("waiting for {name}")),
            }
            continue;
        };
        match system.next(from) {
            Next::Frame(frame) => {
                let what = format!("{} {}x{}", source.name, frame.width, frame.height);
                if frame.within(side).write(out).is_err() {
                    return;
                }
                tell(out, what);
            }
            Next::Nothing => system.turn(POLL),
            Next::Gone => now = None,
            Next::Unread(why) => {
                tell(out, format!("{} does not send: {why}", source.name));
                system.turn(LOOK);
            }
        }
    }
}

/// What the thread that reads frames leaves: the newest one, and the memory
/// of one already sent.
#[derive(Default)]
struct Inbox {
    next: Option<Frame>,
    spare: Option<Frame>,
    over: bool,
}

/// `oj-video out`.
pub fn send<S: System>(name: &str) -> Said<()> {
    let from = std::io::BufReader::with_capacity(1 << 20, std::io::stdin());
    sends(&mut S::new()?, name, from, &mut std::io::stdout())
}

fn sends<S: System>(
    system: &mut S,
    name: &str,
    mut from: impl std::io::BufRead + Send + 'static,
    out: &mut impl Write,
) -> Said<()> {
    let inbox = Arc::new(Mutex::new(Inbox::default()));
    let fills = inbox.clone();
    std::thread::spawn(move || {
        let mut frame = Frame::default();
        loop {
            let more = matches!(frame.read(&mut from), Ok(true));
            let mut inbox = fills.lock().unwrap_or_else(|e| e.into_inner());
            if !more {
                inbox.over = true;
                return;
            }
            let kept = inbox.next.replace(std::mem::take(&mut frame));
            frame = kept.or(inbox.spare.take()).unwrap_or_default();
        }
    });
    let mut current: Option<Frame> = None;
    let mut to: Option<S::To> = None;
    let mut sent = Instant::now();
    let mut seen = None;
    loop {
        let next = {
            let mut inbox = inbox.lock().unwrap_or_else(|e| e.into_inner());
            let next = inbox.next.take();
            match next {
                None if inbox.over => return Ok(()),
                None => false,
                Some(next) => {
                    inbox.spare = current.replace(next);
                    true
                }
            }
        };
        match &current {
            Some(frame) if next || sent.elapsed() >= AGAIN => {
                // Its name is there once it has a picture.
                let to = match &mut to {
                    Some(to) => to,
                    none => none.insert(system.offer(&frame::one_line(name))?),
                };
                system.send(to, frame)?;
                sent = Instant::now();
            }
            _ => system.turn(POLL),
        }
        let now = to.as_ref().is_some_and(|to| system.seen(to));
        if current.is_some() && seen != Some(now) {
            seen = Some(now);
            let line = if now { "seen 1\n" } else { "seen 0\n" };
            let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    /// A system that has what a test puts there.
    #[derive(Default)]
    struct Fake {
        sources: Vec<Source>,
        frames: VecDeque<Option<Frame>>,
        sent: Vec<Frame>,
        refuses: bool,
        /// Turned so often, it says that nobody listens any more.
        turns: usize,
        listening: Arc<AtomicBool>,
    }

    impl System for Fake {
        type From = String;
        type To = String;
        fn new() -> Said<Fake> {
            Ok(Fake::default())
        }
        fn turn(&mut self, _: Duration) {
            self.turns += 1;
            if self.turns > 5 {
                self.listening.store(false, Ordering::Relaxed);
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        fn sources(&mut self) -> Vec<Source> {
            self.sources.clone()
        }
        fn take(&mut self, key: &str, _: u32) -> Said<String> {
            match self.refuses {
                true => Err(BUSY.into()),
                false => Ok(key.to_string()),
            }
        }
        fn next(&mut self, _: &mut String) -> Next {
            match self.frames.pop_front() {
                Some(Some(frame)) => Next::Frame(frame),
                Some(None) => {
                    self.sources.clear();
                    Next::Gone
                }
                None => Next::Nothing,
            }
        }
        fn offer(&mut self, name: &str) -> Said<String> {
            Ok(name.to_string())
        }
        fn send(&mut self, _: &mut String, frame: &Frame) -> Said<()> {
            self.sent.push(frame.clone());
            Ok(())
        }
        fn seen(&self, _: &String) -> bool {
            self.sent.len() > 1
        }
    }

    fn fake(names: &[(&str, bool)]) -> Fake {
        let sources = names.iter().enumerate().map(|(at, (name, ours))| Source {
            key: at.to_string(),
            name: name.to_string(),
            ours: *ours,
        });
        Fake {
            sources: sources.collect(),
            listening: Arc::new(AtomicBool::new(true)),
            ..Fake::default()
        }
    }

    fn plain(width: u32, height: u32, byte: u8) -> Frame {
        Frame {
            width,
            height,
            rgba: vec![byte; (width * height * 4) as usize],
        }
    }

    #[test]
    fn sources_of_one_name_are_told_apart_and_listed_once() {
        let mut system = fake(&[("Arena", false), ("Arena", false), ("a\nb", false)]);
        let (mut out, listening) = (Vec::new(), system.listening.clone());
        looks(&mut system, &mut out, &listening);
        let said = String::from_utf8(out).unwrap();
        assert_eq!(said, "sources 3\nArena\nArena (2)\na b\n");
    }

    #[test]
    fn a_source_is_received_by_name_made_smaller_and_waited_for_when_it_goes() {
        let mut system = fake(&[("One", false), ("Two", false)]);
        system.frames = [Some(plain(8, 4, 7)), None].into();
        let (mut out, listening) = (Vec::new(), system.listening.clone());
        receives(&mut system, (4, "Two"), &mut out, &listening);
        let wanted = [
            b"frame 4 2\n".as_slice(),
            &[7; 32],
            b"said Two 8x4\nsaid waiting for Two\n",
        ];
        assert_eq!(out, wanted.concat());
    }

    #[test]
    fn any_source_is_never_one_of_ours() {
        let mut system = fake(&[("Openjammer", true)]);
        let (mut out, listening) = (Vec::new(), system.listening.clone());
        receives(&mut system, (64, ""), &mut out, &listening);
        assert_eq!(out, b"said no camera, and no program sends video\n");
    }

    #[test]
    fn a_camera_another_program_uses_is_asked_again() {
        let mut system = fake(&[("Webcam", false)]);
        system.refuses = true;
        let (mut out, listening) = (Vec::new(), system.listening.clone());
        receives(&mut system, (64, ""), &mut out, &listening);
        assert_eq!(out, b"said Webcam: another program uses it\n");
    }

    #[test]
    fn frames_are_sent_until_the_input_ends_and_who_looks_is_said() {
        let (mut pipe, mut out) = (Vec::new(), Vec::new());
        plain(2, 2, 1).write(&mut pipe).unwrap();
        plain(4, 2, 2).write(&mut pipe).unwrap();
        let mut system = fake(&[]);
        sends(&mut system, "Wall", std::io::Cursor::new(pipe), &mut out).unwrap();
        // The newest always goes out; one before it may be passed over.
        assert_eq!(system.sent.last(), Some(&plain(4, 2, 2)));
        assert!(out.starts_with(b"seen "));
    }
}
