//! `oj-plughost`: the process a plugin runs in, beside the `oj` engine.
//!
//! It hosts CLAP plugins, and, built with the `juce` feature, VST3 (and AU on
//! macOS) beside them: the engine sees no difference between them.
//!
//! A plugin is native code from someone else. It runs here and not in the
//! engine, so that when it crashes or hangs only this process goes, and the
//! engine plays on with the node stopped.
//!
//! Three ways to start it:
//!
//! - `oj-plughost formats` prints the formats this build hosts, by their
//!   slugs and split by spaces (`clap vst3`), so that a scan looks only for
//!   the files it can open.
//! - `oj-plughost probe <file>` loads one plugin file and prints what is in
//!   it, one line per plugin and one per parameter, then `end`. A scan starts
//!   one of these per file, so a file that crashes on loading takes only its
//!   own probe down.
//! - `oj-plughost serve` hosts plugins for an engine. Requests come on
//!   standard input and answers go to standard output, one line each with
//!   tab-separated fields; bytes follow a line that says how many. Audio and
//!   events never pass through here: each instance has a region of shared
//!   memory (`oj-wire`) and a thread of its own that waits on it.
//!
//! | Request | Answer |
//! |---|---|
//! | `open <n> <rate> <max block> <region> <plugin id> <file>` | `opened <n> <latency> <confined>` or `failed <n> <reason>` |
//! | `state-get <n>` | `state <n> <length>`, the bytes and a new line |
//! | `state-set <n> <length>`, the bytes and a new line | `ok <n>` or `failed <n> <reason>` |
//! | `close <n>` | `closed <n>` |
//! | `editor-open <n> <title>` | `ok <n>` or `failed <n> <reason>` |
//! | `editor-close <n>` | `ok <n>` |
//!
//! The host also says, between answers and whenever it happens:
//!
//! | Line | When |
//! |---|---|
//! | `param <n> <index> <value>` | the plugin changed a parameter itself, as its editor does |
//! | `gesture <n> begin\|end <index>` | a person took hold of a control in the editor, or let go |
//! | `editor <n> closed` | the person closed the editor's window |
//! | `value <n> <index> <value>` | the plugin set a parameter itself with no change told, as when it loads a preset |
//! | `changed <n>` | the plugin said its state changed: a preset, a sample |
//!
//! The main thread waits on requests, on the timers and descriptors that a
//! plugin's editor asks for, and on what the plugins did; each instance's
//! own thread runs its blocks. CLAP's main-thread calls (state, editor,
//! timers, descriptors) are made on the main thread, which holds the
//! instance's plugin for their length, but for `state-get`: a plugin may take
//! long to say its state, and its blocks run on meanwhile, as CLAP and VST3
//! have it. The main thread is also JUCE's message
//! thread: between requests it runs what JUCE has waiting (an editor's
//! drawing and mouse, a plugin's own timers), holding no plugin, at least
//! every few milliseconds.
//!
//! When standard input closes, the engine has gone, and so does this.

use oj_hosting::{HostedEvent, HostedPlugin, ParamGesture, PluginDescriptor, StateGiver};
use oj_wire::{kind, Region};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["formats"] => {
            println!("{}", formats().join(" "));
            0
        }
        ["probe", file] => probe(Path::new(file), &mut answers()),
        ["serve"] => serve(),
        _ => {
            eprintln!("usage: oj-plughost formats | oj-plughost probe <file> | oj-plughost serve");
            2
        }
    };
    std::process::exit(code);
}

/// Where this process's answers go: the standard output it was started
/// with. A plugin's own prints (Surge XT says its errors there) would break
/// the lines the engine reads, so the answers keep a copy of the standard
/// output for themselves and the plugin's go to standard error.
fn answers() -> Box<dyn Write> {
    #[cfg(unix)]
    {
        use std::os::fd::FromRawFd;
        // SAFETY: plain descriptor calls on this process's own standard
        // output and error; the copy is owned by the file made from it, and
        // closed on exec so that what a plugin starts does not hold it.
        unsafe {
            let own = libc::dup(1);
            if own >= 0 {
                if libc::dup2(2, 1) >= 0 {
                    libc::fcntl(own, libc::F_SETFD, libc::FD_CLOEXEC);
                    return Box::new(std::fs::File::from_raw_fd(own));
                }
                libc::close(own);
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::{AsHandle, AsRawHandle};
        extern "system" {
            fn SetStdHandle(which: u32, handle: *mut std::ffi::c_void) -> i32;
        }
        extern "C" {
            fn _dup2(from: std::ffi::c_int, to: std::ffi::c_int) -> std::ffi::c_int;
        }
        const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
        // A copy of the standard output, not inherited by what a plugin
        // starts, for the answers.
        if let Ok(own) = std::io::stdout().as_handle().try_clone_to_owned() {
            let error = std::io::stderr().as_raw_handle();
            // SAFETY: plain calls on this process's own standard handles and
            // the C runtime's descriptors 1 and 2. The process's handle is
            // what a plugin's own C runtime starts from when it loads (after
            // this); the shared runtime's descriptor 1 is moved as on Unix.
            unsafe {
                if SetStdHandle(STD_OUTPUT_HANDLE, error) != 0 {
                    _dup2(2, 1);
                    return Box::new(std::fs::File::from(own));
                }
            }
        }
    }
    Box::new(std::io::stdout())
}

/// The slugs of the formats this build hosts.
fn formats() -> Vec<&'static str> {
    oj_hosting::HostingBackend::current()
        .formats()
        .iter()
        .map(|f| f.slug())
        .collect()
}

/// A field of a line: tabs and new lines would split it, so they become
/// spaces.
fn field(text: &str) -> String {
    text.replace(['\t', '\n', '\r'], " ")
}

/// Print every plugin in a file, with its ports and parameters.
fn probe(file: &Path, answers: &mut dyn Write) -> i32 {
    let found = match oj_hosting::probe_candidate(file) {
        Ok(found) => found,
        Err(e) => {
            let _ = writeln!(answers, "failed\t{}", field(&e.to_string()));
            let _ = answers.flush();
            return 1;
        }
    };
    let mut out = String::new();
    for desc in &found {
        let main = |input: bool| -> u32 {
            let ports = desc.audio_ports.iter().filter(|p| p.is_input == input);
            let mut ports = ports.peekable();
            if ports.peek().is_none() {
                return match input {
                    true => desc.ports.audio_in as u32,
                    false => desc.ports.audio_out as u32,
                };
            }
            let ports: Vec<_> = ports.collect();
            let main = ports.iter().find(|p| p.is_main).unwrap_or(&ports[0]);
            main.channel_count
        };
        out.push_str(&format!(
            "plugin\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            field(&desc.uid),
            field(&desc.name),
            field(&desc.vendor),
            u8::from(desc.is_instrument),
            main(true),
            main(false),
            desc.ports.audio_in,
            desc.ports.audio_out,
            desc.note_ports.audio_in,
            field(&desc.features.join(" ")),
            desc.format.slug(),
        ));
        for (index, param) in desc.params.iter().enumerate() {
            out.push_str(&format!(
                "param\t{index}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                param.id,
                param.flags,
                param.min,
                param.max,
                param.default,
                field(&param.unit),
                field(&param.name),
            ));
        }
    }
    out.push_str("end\n");
    match answers
        .write_all(out.as_bytes())
        .and_then(|()| answers.flush())
    {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

/// One plugin instance and the thread that runs its blocks.
struct Instance {
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
    /// The CLAP id of each parameter, by index: the engine names a
    /// parameter by its index.
    ids: Vec<u32>,
    /// When each of the plugin's timers is next due.
    timers: HashMap<u32, Instant>,
    /// Gives the plugin's state while its thread runs blocks.
    state: Option<StateGiver>,
}

impl Instance {
    fn close(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.region.nudge();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let mut plugin = self.plugin.lock().unwrap_or_else(|e| e.into_inner());
        plugin.editor_close();
        plugin.stop_processing();
        plugin.deactivate();
    }
}

/// What a plugin did on its own, from the thread of an instance to the
/// main thread.
type Did = (u32, Vec<ParamGesture>);

/// Run blocks of one instance as the engine posts them, until told to stop.
/// The gestures the plugin makes go to the main thread, which tells the
/// engine.
fn run(
    n: u32,
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    stop: Arc<AtomicBool>,
    did: Sender<Did>,
) {
    let mut gestures: Vec<ParamGesture> = Vec::with_capacity(256);
    let shape = region.shape();
    let block = shape.max_block as usize;
    let mut ins = vec![vec![0.0f32; block]; shape.ins as usize];
    let mut outs = vec![vec![0.0f32; block]; shape.outs as usize];
    let (n_ins, n_outs) = (ins.len(), outs.len());
    // A new region starts at block 0: the engine may post the first block
    // before this thread looks.
    let mut last = 0;
    while !stop.load(Ordering::Relaxed) {
        let Some(seq) = region.wait_request(last, Duration::from_millis(100)) else {
            continue;
        };
        last = seq;
        let frames = region.frames() as usize;
        let mut plugin = plugin.lock().unwrap_or_else(|e| e.into_inner());
        for i in 0..region.events() {
            let e = region.event(i);
            let at_frame = e.frame.min(frames.saturating_sub(1) as u32);
            let note = |on: bool| {
                let (port, channel, key, note_id) =
                    (0, e.b.min(15) as i16, e.a.min(127) as i16, -1);
                let velocity = e.value.clamp(0.0, 1.0);
                match on {
                    true => HostedEvent::NoteOn {
                        at_frame,
                        port,
                        channel,
                        key,
                        note_id,
                        velocity,
                    },
                    false => HostedEvent::NoteOff {
                        at_frame,
                        port,
                        channel,
                        key,
                        note_id,
                        velocity,
                    },
                }
            };
            let event = match e.kind {
                kind::PARAM if e.a <= u16::MAX as u32 && e.value.is_finite() => {
                    HostedEvent::Param {
                        at_frame,
                        id: e.a as u16,
                        value: e.value,
                    }
                }
                kind::NOTE_ON => note(true),
                kind::NOTE_OFF => note(false),
                _ => continue,
            };
            plugin.queue_event(event);
        }
        for (channel, buffer) in ins.iter_mut().enumerate() {
            region.read_in(channel, &mut buffer[..frames]);
        }
        {
            let mut in_refs: [&[f32]; oj_wire::MAX_CHANNELS as usize] =
                [&[]; oj_wire::MAX_CHANNELS as usize];
            for (slot, buffer) in in_refs.iter_mut().zip(&ins) {
                *slot = &buffer[..frames];
            }
            let mut out_refs: [&mut [f32]; oj_wire::MAX_CHANNELS as usize] =
                std::array::from_fn(|_| &mut [][..]);
            for (slot, buffer) in out_refs.iter_mut().zip(outs.iter_mut()) {
                *slot = &mut buffer[..frames];
            }
            plugin.process(&in_refs[..n_ins], &mut out_refs[..n_outs], frames);
        }
        plugin.drain_param_gestures(&mut gestures);
        drop(plugin);
        if !gestures.is_empty() {
            let _ = did.send((n, std::mem::replace(&mut gestures, Vec::with_capacity(256))));
        }
        for (channel, buffer) in outs.iter().enumerate() {
            region.write_out(channel, &buffer[..frames]);
        }
        region.finish(seq);
    }
    // CLAP has a plugin stop processing on the thread that processed, so
    // it is done here, before this thread is joined, and not by `close`.
    plugin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .stop_processing();
}

/// A request from the engine, as the reader thread hands it on.
enum Request {
    Line(Vec<String>),
    /// `state-set`, with its bytes.
    State(String, Vec<u8>),
}

/// Read requests from standard input and hand them to the main thread,
/// until the engine goes.
fn read_requests(to: Sender<Request>) {
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let mut line = String::new();
    loop {
        line.clear();
        match input.read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let words: Vec<String> = line
            .trim_end_matches(['\n', '\r'])
            .split('\t')
            .map(str::to_string)
            .collect();
        let request = match words.as_slice() {
            [verb, n, len] if verb == "state-set" => {
                let len: usize = len.parse().unwrap_or(0);
                let mut bytes = vec![0u8; len + 1];
                if input.read_exact(&mut bytes).is_err() {
                    return;
                }
                bytes.pop();
                Request::State(n.clone(), bytes)
            }
            _ => Request::Line(words),
        };
        if to.send(request).is_err() {
            return;
        }
    }
}

/// The host proper: take requests until the engine goes, and between them
/// do the main-thread work of the plugins: their timers, their descriptors,
/// their callbacks, and telling the engine what their editors did.
fn serve() -> i32 {
    let regions: Arc<Mutex<Vec<Arc<Region>>>> = Arc::default();
    // The engine tells a hung host from a busy one by this beat.
    let beating = Arc::clone(&regions);
    std::thread::spawn(move || loop {
        for region in beating.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            region.beat();
        }
        std::thread::sleep(Duration::from_millis(10));
    });
    let (requests, asked) = std::sync::mpsc::channel();
    std::thread::spawn(move || read_requests(requests));
    let (did, done) = std::sync::mpsc::channel::<Did>();
    let mut known: HashMap<(String, String), PluginDescriptor> = HashMap::new();
    let mut instances: HashMap<u32, Instance> = HashMap::new();
    let mut answers = answers();
    loop {
        // JUCE's waiting work first, holding no plugin; while JUCE runs, its
        // editors are looked at every few milliseconds.
        let looping = oj_hosting::main_loop_idle();
        let mut wait = next_wait(&instances);
        if looping {
            wait = wait.min(LOOP_EVERY);
        }
        let request = match asked.recv_timeout(wait) {
            Ok(request) => Some(request),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let mut said: Vec<u8> = Vec::new();
        if let Some(request) = request {
            said = answer(request, &mut known, &mut instances, &regions, &did);
        }
        said.extend(main_thread_work(&mut instances, &done));
        if said.is_empty() {
            continue;
        }
        if answers
            .write_all(&said)
            .and_then(|()| answers.flush())
            .is_err()
        {
            break;
        }
    }
    for (_, instance) in instances.drain() {
        instance.close();
    }
    0
}

/// The longest the main thread waits between two runs of JUCE's messages,
/// once JUCE runs: an editor drawn and moved at 250 frames a second.
const LOOP_EVERY: Duration = Duration::from_millis(4);

/// How long the main thread may wait for a request: until the next timer
/// of a plugin, and never more than 10 ms, so that descriptors and what the
/// plugins did are looked at often enough for an editor to feel at once.
fn next_wait(instances: &HashMap<u32, Instance>) -> Duration {
    let now = Instant::now();
    let soonest = instances
        .values()
        .flat_map(|i| i.timers.values())
        .map(|due| due.saturating_duration_since(now))
        .min();
    soonest.map_or(Duration::from_millis(10), |d| {
        d.min(Duration::from_millis(10))
    })
}

/// Answer one request.
fn answer(
    request: Request,
    known: &mut HashMap<(String, String), PluginDescriptor>,
    instances: &mut HashMap<u32, Instance>,
    regions: &Arc<Mutex<Vec<Arc<Region>>>>,
    did: &Sender<Did>,
) -> Vec<u8> {
    let words = match request {
        Request::State(n, bytes) => {
            return match instances.get(&n.parse().unwrap_or(u32::MAX)) {
                Some(instance) => {
                    let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                    match plugin.restore_state_checked(&bytes) {
                        true => format!("ok\t{n}\n").into_bytes(),
                        false => {
                            format!("failed\t{n}\tthe plugin refused the state\n").into_bytes()
                        }
                    }
                }
                None => format!("failed\t{n}\tno such instance\n").into_bytes(),
            };
        }
        Request::Line(words) => words,
    };
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let number = |n: &str| n.parse::<u32>().unwrap_or(u32::MAX);
    match words.as_slice() {
        ["open", n, rate, block, region, id, file] => {
            let n: u32 = n.parse().unwrap_or(0);
            match open(known, n, rate, block, region, id, file, did) {
                Ok(instance) => {
                    let latency = instance.region.latency();
                    regions
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .push(Arc::clone(&instance.region));
                    if let Some(old) = instances.insert(n, instance) {
                        old.close();
                    }
                    // Whether `oj` confined this process before it became
                    // this program, as its helper said.
                    let confined = std::env::var("OJ_CONFINED").unwrap_or_default() == "yes";
                    let confined = if confined { "confined" } else { "unconfined" };
                    format!("opened\t{n}\t{latency}\t{confined}\n").into_bytes()
                }
                Err(why) => format!("failed\t{n}\t{}\n", field(&why)).into_bytes(),
            }
        }
        ["state-get", n] => match instances.get(&number(n)) {
            Some(instance) => state_answer(
                n,
                &match &instance.state {
                    Some(give) => give(),
                    None => {
                        let plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                        plugin.save_state()
                    }
                },
            ),
            None => format!("failed\t{n}\tno such instance\n").into_bytes(),
        },
        ["editor-open", n, title] => match instances.get(&number(n)) {
            Some(instance) => {
                let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                match plugin.editor_open(title) {
                    Ok(()) => format!("ok\t{n}\n").into_bytes(),
                    Err(why) => format!("failed\t{n}\t{}\n", field(&why)).into_bytes(),
                }
            }
            None => format!("failed\t{n}\tno such instance\n").into_bytes(),
        },
        ["editor-close", n] => {
            if let Some(instance) = instances.get(&number(n)) {
                let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                plugin.editor_close();
            }
            format!("ok\t{n}\n").into_bytes()
        }
        ["close", n] => {
            if let Some(instance) = instances.remove(&number(n)) {
                let region = Arc::clone(&instance.region);
                instance.close();
                regions
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .retain(|r| !Arc::ptr_eq(r, &region));
            }
            format!("closed\t{n}\n").into_bytes()
        }
        _ => format!("failed\t0\tunknown request '{}'\n", field(&words.join(" "))).into_bytes(),
    }
}

/// The most bytes of state the engine takes in one answer: a state is kept
/// as a blob, and the engine's reader stops at a longer one.
const MAX_STATE: usize = oj_wire::MAX_STATE;

/// The answer to `state-get`: the bytes, or a failure when there are more
/// than the engine takes, so that the engine stays able to read the answers
/// that follow.
fn state_answer(n: &str, bytes: &[u8]) -> Vec<u8> {
    if bytes.len() > MAX_STATE {
        return format!(
            "failed\t{n}\tthe plugin's state is {} bytes, more than {MAX_STATE}\n",
            bytes.len()
        )
        .into_bytes();
    }
    let mut answer = format!("state\t{n}\t{}\n", bytes.len()).into_bytes();
    answer.extend_from_slice(bytes);
    answer.push(b'\n');
    answer
}

/// The main-thread work of every instance, and the lines that tell the
/// engine what the plugins did.
fn main_thread_work(instances: &mut HashMap<u32, Instance>, done: &Receiver<Did>) -> Vec<u8> {
    let mut said = String::new();
    let now = Instant::now();
    for (n, instance) in instances.iter_mut() {
        let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
        plugin.main_thread_idle();
        let (fds, timers) = plugin.main_thread_waits();
        // Timers: those that are new start now, those that are gone go.
        instance
            .timers
            .retain(|id, _| timers.iter().any(|(t, _)| t == id));
        let mut fired = false;
        for (id, period) in timers {
            let period = Duration::from_millis(period as u64);
            // A new timer counts from when it is seen, not from the start
            // of this pass, which the work above may have made long.
            let due = instance
                .timers
                .entry(id)
                .or_insert_with(|| Instant::now() + period);
            if *due > now {
                continue;
            }
            // A timer an earlier one of this pass took away is not called.
            if fired && !plugin.main_thread_waits().1.iter().any(|(t, _)| *t == id) {
                instance.timers.remove(&id);
                continue;
            }
            *due = now + period;
            plugin.on_timer(id);
            fired = true;
        }
        for (fd, flags) in ready(&fds) {
            plugin.on_fd(fd, flags);
        }
        for (id, value) in plugin.take_changed_values() {
            let Some(at) = instance.ids.iter().position(|known| *known == id) else {
                continue;
            };
            if value.is_finite() {
                said.push_str(&format!("value\t{n}\t{at}\t{value}\n"));
            }
        }
        if plugin.take_state_changed() {
            said.push_str(&format!("changed\t{n}\n"));
        }
        if plugin.editor_was_closed() {
            said.push_str(&format!("editor\t{n}\tclosed\n"));
        }
    }
    while let Ok((n, gestures)) = done.try_recv() {
        let Some(instance) = instances.get(&n) else {
            continue;
        };
        let index = |id: u32| instance.ids.iter().position(|known| *known == id);
        for gesture in gestures {
            match gesture {
                ParamGesture::Begin { id } | ParamGesture::End { id } => {
                    let Some(at) = index(id) else { continue };
                    let what = match gesture {
                        ParamGesture::Begin { .. } => "begin",
                        _ => "end",
                    };
                    said.push_str(&format!("gesture\t{n}\t{what}\t{at}\n"));
                }
                ParamGesture::Adjust { id, value } => {
                    let Some(at) = index(id) else { continue };
                    if value.is_finite() {
                        said.push_str(&format!("param\t{n}\t{at}\t{value}\n"));
                    }
                }
            }
        }
    }
    said.into_bytes()
}

/// Which of these descriptors are ready now, with what happened (1 read,
/// 2 write, 4 error), without waiting.
#[cfg(unix)]
fn ready(fds: &[(i32, u32)]) -> Vec<(i32, u32)> {
    if fds.is_empty() {
        return Vec::new();
    }
    let mut polled: Vec<libc::pollfd> = fds
        .iter()
        .map(|&(fd, flags)| libc::pollfd {
            fd,
            events: (if flags & 1 != 0 { libc::POLLIN } else { 0 })
                | (if flags & 2 != 0 { libc::POLLOUT } else { 0 }),
            revents: 0,
        })
        .collect();
    // SAFETY: `polled` is a live array of as many pollfd as is said.
    let count = unsafe { libc::poll(polled.as_mut_ptr(), polled.len() as libc::nfds_t, 0) };
    if count <= 0 {
        return Vec::new();
    }
    polled
        .iter()
        .filter(|p| p.revents != 0)
        .map(|p| {
            let mut flags = 0;
            if p.revents & libc::POLLIN != 0 {
                flags |= 1;
            }
            if p.revents & libc::POLLOUT != 0 {
                flags |= 2;
            }
            if p.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                flags |= 4;
            }
            (p.fd, flags)
        })
        .collect()
}

#[cfg(not(unix))]
fn ready(_fds: &[(i32, u32)]) -> Vec<(i32, u32)> {
    Vec::new()
}

/// Load a plugin, activate it and start the thread that runs its blocks.
#[allow(clippy::too_many_arguments)]
fn open(
    known: &mut HashMap<(String, String), PluginDescriptor>,
    n: u32,
    rate: &str,
    block: &str,
    region: &str,
    id: &str,
    file: &str,
    did: &Sender<Did>,
) -> Result<Instance, String> {
    let rate: f32 = rate.parse().map_err(|_| "bad rate".to_string())?;
    let block: usize = block.parse().map_err(|_| "bad block".to_string())?;
    let key = (file.to_string(), id.to_string());
    if !known.contains_key(&key) {
        let found = oj_hosting::probe_candidate(Path::new(file)).map_err(|e| e.to_string())?;
        for desc in found {
            known.insert((file.to_string(), desc.uid.clone()), desc);
        }
    }
    let desc = known
        .get(&key)
        .ok_or_else(|| format!("{file} holds no plugin '{id}'"))?;
    let region = Region::open(Path::new(region)).map_err(|e| format!("{region}: {e}"))?;
    let shape = region.shape();
    if shape.ins != desc.ports.audio_in as u32 || shape.outs != desc.ports.audio_out as u32 {
        return Err(format!(
            "the plugin has {} channels in and {} out, not {} and {}: scan the plugins again",
            desc.ports.audio_in, desc.ports.audio_out, shape.ins, shape.outs
        ));
    }
    let mut plugin = HostedPlugin::load(desc, rate, block).map_err(|e| e.to_string())?;
    plugin.activate(rate, block);
    if !plugin.is_active() {
        return Err(format!(
            "the plugin would not start at {rate} Hz in blocks of {block} frames"
        ));
    }
    region.set_latency(plugin.latency_samples());
    let state = plugin.state_giver();
    let region = Arc::new(region);
    let plugin = Arc::new(Mutex::new(plugin));
    let stop = Arc::new(AtomicBool::new(false));
    let ids = desc.params.iter().map(|p| p.id).collect();
    let thread = {
        let (region, plugin, stop) = (Arc::clone(&region), Arc::clone(&plugin), Arc::clone(&stop));
        let did = did.clone();
        std::thread::Builder::new()
            .name("oj-plughost-audio".into())
            .spawn(move || run(n, region, plugin, stop, did))
            .map_err(|e| e.to_string())?
    };
    Ok(Instance {
        region,
        plugin,
        stop,
        thread: Some(thread),
        ids,
        timers: HashMap::new(),
        state,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_state_too_large_for_the_engine_is_a_failure_not_bytes() {
        // Zeroed and never touched: the pages are not made.
        let big = vec![0u8; MAX_STATE + 1];
        let said = String::from_utf8(state_answer("3", &big)).unwrap();
        assert!(
            said.starts_with("failed\t3\t"),
            "{}",
            &said[..said.len().min(80)]
        );
        assert!(said.ends_with('\n') && said.lines().count() == 1);
        assert_eq!(state_answer("3", b"ab"), b"state\t3\t2\nab\n");
    }
}
