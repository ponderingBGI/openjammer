//! Live video in and out: what the host kinds `video.in` and `video.out`
//! run on.
//!
//! The engine speaks to no camera itself. Each node has a process of its own
//! (`oj-video`), and a thread here that reads or writes its pipe. Between
//! that thread and the engine there is room for one frame, the newest: the
//! engine takes it or leaves it and never waits, so neither a slow camera
//! nor a program that stopped looking holds up the sound. The process is
//! started again when it ends, a little later each time.

use oj_core::abi::{picture_size, PICTURE_HEAD, RGBA8};
use oj_core::{Blob, Io, Step};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

/// The longest side of a frame, as of any picture.
const MOST_SIDE: u32 = 4096;
/// How long a process that ended is left before it is started again: the
/// first wait, and the longest. Each is twice the one before.
const AGAIN: [Duration; 2] = [Duration::from_millis(500), Duration::from_secs(8)];
/// How long a source has to stay chosen before a process that runs is
/// ended for it: a name being typed or a size being turned is one change.
const SETTLED: Duration = Duration::from_millis(250);

/// The program that speaks to cameras and other programs: `OJ_VIDEO`, or
/// `oj-video` beside this program.
fn program() -> Result<PathBuf, String> {
    if crate::native_code_held_back() {
        return Err(crate::HELD_BACK_WHY.to_string());
    }
    if let Some(path) = std::env::var_os("OJ_VIDEO") {
        return Ok(PathBuf::from(path));
    }
    let me = std::env::current_exe().map_err(|e| format!("cannot find oj itself: {e}"))?;
    let beside = me.with_file_name(format!("oj-video{}", std::env::consts::EXE_SUFFIX));
    match beside.is_file() {
        true => Ok(beside),
        false => Err("this build has no live video".to_string()),
    }
}

/// What the engine and a node's thread leave for each other.
struct Shared {
    now: Mutex<Now>,
    changed: Condvar,
}

#[derive(Default)]
struct Now {
    /// What the process is started with.
    args: Vec<String>,
    /// The newest frame, not taken yet.
    frame: Option<Blob>,
    /// The last frame given to the process, for the next one.
    shown: Option<Blob>,
    /// What the node says now, when that changed.
    said: Option<String>,
    /// How many programs look, when that changed.
    seen: Option<f32>,
    /// The process that runs, to end it from the engine's side.
    child: Option<Child>,
    /// The process said its last word.
    ended: bool,
    /// The node is gone.
    over: bool,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Say `what`, unless a newer word already waits to be taken.
    fn say(&self, what: impl Into<String>) {
        self.lock().said = Some(what.into());
    }
}

/// One node's process and the thread that keeps it running.
struct Beside {
    shared: Arc<Shared>,
    args: Vec<String>,
    /// The last frame handed over (`video.out`).
    given: Option<Blob>,
}

impl Beside {
    fn start(args: Vec<String>) -> Beside {
        let shared = Arc::new(Shared {
            now: Mutex::new(Now {
                args: args.clone(),
                ..Now::default()
            }),
            changed: Condvar::new(),
        });
        let keeps = shared.clone();
        let started = std::thread::Builder::new()
            .name("oj-video".into())
            .spawn(move || keep_running(&keeps));
        if started.is_err() {
            shared.say("no thread is left for live video");
        }
        Beside {
            shared,
            args,
            given: None,
        }
    }

    /// Run with these words from now on.
    fn set(&mut self, args: Vec<String>) {
        if args != self.args {
            self.args.clone_from(&args);
            self.shared.lock().args = args;
            self.shared.changed.notify_all();
        }
    }
}

impl Drop for Beside {
    fn drop(&mut self) {
        let mut now = self.shared.lock();
        now.over = true;
        // The thread, which waits for it, takes its remains.
        if let Some(child) = &mut now.child {
            let _ = child.kill();
        }
        self.shared.changed.notify_all();
    }
}

/// Keep a node's process running with the words it is given, until the
/// node is gone.
fn keep_running(shared: &Arc<Shared>) {
    let mut wait = AGAIN[0];
    loop {
        let args = {
            let now = shared.lock();
            if now.over {
                return;
            }
            now.args.clone()
        };
        match run(shared, &args) {
            // It worked: when it ends, it is started again soon.
            Ok(true) => wait = AGAIN[0],
            Ok(false) => {}
            Err(why) => shared.say(why),
        }
        // Left alone for a while, unless other words come.
        let now = shared.lock();
        if now.over || now.args != args {
            wait = AGAIN[0];
            continue;
        }
        let same = |now: &mut Now| !now.over && now.args == args;
        let woken = shared.changed.wait_timeout_while(now, wait, same);
        let (now, _) = woken.unwrap_or_else(|e| e.into_inner());
        wait = match now.args == args {
            true => (wait * 2).min(AGAIN[1]),
            false => AGAIN[0],
        };
    }
}

/// Start the process and stay with it until it ends or has to. Whether it
/// did anything.
fn run(shared: &Arc<Shared>, args: &[String]) -> Result<bool, String> {
    let program = program()?;
    let mut child = Command::new(&program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{} does not start: {e}", program.display()))?;
    let (Some(to), Some(from)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("live video does not start".into());
    };
    {
        let mut now = shared.lock();
        now.child = Some(child);
        now.ended = false;
        if now.frame.is_none() {
            now.frame = now.shown.take();
        }
    }
    // One thread hears the process and this one writes to it, and ends it
    // when the node has other words for it or is gone.
    let hears = shared.clone();
    let ear = std::thread::spawn(move || {
        let worked = listen(&hears, from);
        hears.lock().ended = true;
        hears.changed.notify_all();
        worked
    });
    feed(shared, args, to);
    let worked = ear.join().unwrap_or(false);
    let child = shared.lock().child.take();
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
    if args.first().is_some_and(|word| word == "out") {
        shared.lock().seen = Some(0.0);
    }
    Ok(worked)
}

/// Write each new frame to the process, and end it once the node is gone or
/// has had other words for [`SETTLED`].
fn feed(shared: &Shared, args: &[String], to: impl Write) {
    let mut to = Some(to);
    let sends = args.first().is_some_and(|word| word == "out");
    let runs = |now: &Now| !now.over && !now.ended;
    loop {
        let mut now = shared.lock();
        while runs(&now) && now.args == args && !(sends && now.frame.is_some()) {
            now = shared.changed.wait(now).unwrap_or_else(|e| e.into_inner());
        }
        while runs(&now) && now.args != args {
            let words = now.args.clone();
            let same = |now: &mut Now| runs(now) && now.args == words;
            let left = shared.changed.wait_timeout_while(now, SETTLED, same);
            let (left, settled) = left.unwrap_or_else(|e| e.into_inner());
            now = left;
            if settled.timed_out() {
                break;
            }
        }
        if !runs(&now) || now.args != args {
            if let Some(child) = &mut now.child {
                let _ = child.kill();
            }
            return;
        }
        let Some(frame) = now.frame.take().filter(|_| sends) else {
            continue;
        };
        now.shown = Some(frame.clone());
        drop(now);
        // A process that ended is heard to end by the thread beside this.
        let written = to.as_mut().map(|to| write_frame(to, &frame));
        if written.is_some_and(|written| written.is_err()) {
            to = None;
        }
    }
}

fn write_frame(to: &mut impl Write, picture: &Blob) -> std::io::Result<()> {
    let Some((width, height)) = picture_size(picture) else {
        return Ok(());
    };
    writeln!(to, "frame {width} {height}")?;
    to.write_all(&picture[PICTURE_HEAD..])?;
    to.flush()
}

/// Take in what the process says until it ends. Whether it said anything
/// that worked.
fn listen(shared: &Shared, from: impl Read) -> bool {
    let mut from = BufReader::with_capacity(1 << 20, from);
    let mut pool = Pool::default();
    let mut worked = false;
    let mut line = String::new();
    loop {
        line.clear();
        if !matches!((&mut from).take(4096).read_line(&mut line), Ok(1..)) {
            return worked;
        }
        let (word, rest) = line
            .trim_end()
            .split_once(' ')
            .unwrap_or((line.trim_end(), ""));
        match word {
            "said" => shared.say(rest),
            "seen" => {
                worked = true;
                let mut now = shared.lock();
                now.seen = rest.parse().ok();
                now.said = Some(String::new());
            }
            "frame" => {
                let side = |word: &str| {
                    let side = word.parse::<u32>().ok();
                    side.filter(|side| (1..=MOST_SIDE).contains(side))
                };
                let size = rest.split_once(' ').and_then(|(w, h)| side(w).zip(side(h)));
                let Some(frame) = size.and_then(|size| pool.read(size, &mut from)) else {
                    return worked;
                };
                worked = true;
                shared.lock().frame = Some(frame);
            }
            // Not a line of ours: nothing after it can be told apart.
            _ => return worked,
        }
    }
}

/// The memory of frames nobody holds any more, used again: a frame is
/// megabytes, and the engine's thread neither makes nor frees one.
#[derive(Default)]
struct Pool(Vec<Blob>);

impl Pool {
    fn read(&mut self, (width, height): (u32, u32), from: &mut impl Read) -> Option<Blob> {
        let size = PICTURE_HEAD + width as usize * height as usize * 4;
        self.0.retain(|blob| blob.len() == size);
        let free = self.0.iter_mut().position(|b| Arc::get_mut(b).is_some());
        let mut blob = match free {
            Some(at) => self.0.swap_remove(at),
            None => Blob::from(vec![0; size]),
        };
        let bytes = Arc::get_mut(&mut blob)?;
        let (head, pixels) = bytes.split_at_mut(PICTURE_HEAD);
        for (at, word) in (head.as_chunks_mut::<4>().0.iter_mut()).zip([width, height, RGBA8, 0]) {
            at.copy_from_slice(&word.to_le_bytes());
        }
        from.read_exact(pixels).ok()?;
        self.0.push(blob.clone());
        Some(blob)
    }
}

/// The nodes of a patch that take live video or send it.
#[derive(Default)]
pub struct Videos {
    nodes: HashMap<String, Beside>,
}

impl Videos {
    /// Let go of the nodes that are gone, with their processes.
    pub fn retain(&mut self, here: impl Fn(&str) -> bool) {
        self.nodes.retain(|node, _| here(node));
    }

    /// Run a `video.in` node: give the newest frame, unless it is told to
    /// hold the one it has.
    pub fn take(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let [from, live, side, ..] = step.ins.as_slice() else {
            return;
        };
        let from = name_of(io.blob(from));
        let side = (io.value(side).round() as u32).clamp(16, MOST_SIDE);
        let holds = io.value(live) < 0.5;
        let beside = self.beside(node, vec!["in".into(), side.to_string(), from]);
        let (frame, said) = {
            let mut now = beside.shared.lock();
            let frame = if holds { None } else { now.frame.take() };
            (frame, now.said.take())
        };
        if let (Some(frame), Some(out)) = (frame, step.outs.first()) {
            io.set_blob(*out, frame);
        }
        if let (Some(said), Some(out)) = (said, step.outs.get(1)) {
            io.set_blob(*out, Blob::from(said.as_bytes()));
        }
    }

    /// Run a `video.out` node: hand over the picture it is given, when it
    /// is another one.
    pub fn send(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let [picture, name, ..] = step.ins.as_slice() else {
            return;
        };
        let picture = io.blob(picture).clone();
        let name = match name_of(io.blob(name)) {
            name if name.is_empty() => "Openjammer".to_string(),
            name => name,
        };
        let beside = self.beside(node, vec!["out".into(), name]);
        let new = !(beside.given.as_ref()).is_some_and(|was| Blob::ptr_eq(was, &picture));
        let (seen, said) = {
            let mut now = beside.shared.lock();
            if new && !picture.is_empty() {
                now.frame = Some(picture.clone());
            }
            (now.seen.take(), now.said.take())
        };
        if new {
            beside.given = Some(picture);
            beside.shared.changed.notify_all();
        }
        if let (Some(seen), Some(out)) = (seen, step.outs.first()) {
            io.set_value(*out, seen);
        }
        if let (Some(said), Some(out)) = (said, step.outs.get(1)) {
            io.set_blob(*out, Blob::from(said.as_bytes()));
        }
    }

    fn beside(&mut self, node: &str, args: Vec<String>) -> &mut Beside {
        if !self.nodes.contains_key(node) {
            let started = Beside::start(args.clone());
            self.nodes.insert(node.to_string(), started);
        }
        let beside = self.nodes.get_mut(node).expect("just put there");
        beside.set(args);
        beside
    }
}

/// A name a patch gives, as one argument of a program: one line, and never
/// taken for anything but a name.
fn name_of(blob: &Blob) -> String {
    let text = String::from_utf8_lossy(blob);
    let line = text.chars().filter(|c| !c.is_control()).take(200);
    line.collect::<String>().trim().to_string()
}

/// Look at what there is to receive from a thread of its own, and give
/// `tell` the names now and at every change, or why nobody can look, until
/// it says it had enough.
pub fn look(mut tell: impl FnMut(Result<Vec<String>, String>) -> bool + Send + 'static) {
    std::thread::spawn(move || {
        let mut wait = AGAIN[0];
        loop {
            let ended = look_once(&mut |names| {
                wait = AGAIN[0];
                tell(Ok(names))
            });
            match ended {
                Ok(()) => return,
                Err(why) => {
                    if !tell(Err(why)) {
                        return;
                    }
                }
            }
            std::thread::sleep(wait);
            wait = (wait * 2).min(AGAIN[1]);
        }
    });
}

/// The sources of live video, a line each, as `oj devices` prints them.
pub fn devices() -> Vec<String> {
    let mut found = Vec::new();
    let looked = look_once(&mut |names| {
        found = names.iter().map(|name| format!("video {name}")).collect();
        false
    });
    match looked {
        Ok(()) => found,
        Err(why) => vec![format!("video: {why}")],
    }
}

/// Look until `tell` says it had enough (`Ok`), or the process ends.
fn look_once(tell: &mut dyn FnMut(Vec<String>) -> bool) -> Result<(), String> {
    let mut child = Command::new(program()?)
        .arg("look")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("live video does not start: {e}"))?;
    let mut why = "live video ended".to_string();
    let mut enough = false;
    if let Some(from) = child.stdout.take() {
        let mut lines = BufReader::new(from).lines().map_while(Result::ok);
        while let Some(line) = lines.next().filter(|_| !enough) {
            match line.split_once(' ') {
                Some(("said", said)) => why = said.to_string(),
                Some(("sources", count)) => {
                    let count = count.parse().unwrap_or(0);
                    enough = !tell(lines.by_ref().take(count).collect());
                }
                _ => break,
            }
            if enough {
                break;
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    if enough {
        Ok(())
    } else {
        Err(why)
    }
}
