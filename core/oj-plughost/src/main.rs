//! `oj-plughost`: the process a plugin runs in, beside the `oj` engine.
//!
//! It hosts CLAP plugins, and, built with the `juce` feature, VST3 (and AU on
//! macOS) beside them: the engine sees no difference between them.
//!
//! A plugin is native code from someone else. It runs here and not in the
//! engine, so that when it crashes or hangs only this process goes, and the
//! engine plays on with the node stopped.
//!
//! Four ways to start it:
//!
//! - `oj-plughost formats` prints the formats this build hosts, by their
//!   slugs and split by spaces (`clap vst3`), so that a scan looks only for
//!   the files it can open.
//! - `oj-plughost probe <file>` loads one plugin file and prints what is in
//!   it, one line per plugin and one per parameter, then `end`. A scan starts
//!   one of these per file, so a file that crashes on loading takes only its
//!   own probe down.
//! - `oj-plughost sounds <file>` prints the sounds its plugins say they have,
//!   one line each, or `none` when they can say nothing of it, then `end`: it
//!   reads every one of them, thousands for some.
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
//! | `editor-open <n> <title> <place>` | none: `editor <n> open` or `editor <n> failed <reason>` below; the place is `<x> <y> <width> <height>` as `place` said it, or nothing |
//! | `sound <n> <file> <key>` | none: `sound` below; an empty file is the plugin itself, an empty key none |
//! | `editor-close <n>` | none: `editor <n> closed` below |
//!
//! The host also says, between answers and whenever it happens:
//!
//! | Line | When |
//! |---|---|
//! | `param <n> <index> <value> [<was>]` | the plugin changed a parameter itself, as its editor does; `was` is the value before, where it is known |
//! | `gesture <n> begin\|end <index>` | a person took hold of a control in the editor, or let go |
//! | `editor <n> open\|closed` | the editor's window is open now, or closed: asked for, or by the person |
//! | `editor <n> failed <reason>` | the editor did not open |
//! | `sound <n> loaded`, `sound <n> failed <reason>` | the plugin took the sound it was asked to, or did not |
//! | `place <n> <place>` | where the editor's window is, once it stands still there |
//! | `value <n> <index> <value> new\|same` | the plugin set its parameters itself with no change told, as when it loads a preset: what each is now, and whether that is new since they were last told, or since it was given a state |
//! | `changed <n>` | the plugin said its state changed: a preset, a sample |
//!
//! The main thread waits on requests, on the timers and descriptors that a
//! plugin's editor asks for, and on what the plugins did; each instance's
//! own thread runs its blocks. What belongs to a plugin's main thread
//! (its state asked for, its editor, its timers and descriptors) is done
//! there without holding the plugin, however long it takes: its blocks run
//! on meanwhile, as CLAP and VST3 have it. Only `state-set` holds it. The
//! main thread is also JUCE's message thread: between requests it runs what
//! JUCE has waiting (an editor's drawing and mouse, a plugin's own timers),
//! at least every few milliseconds.
//!
//! When standard input closes, the engine has gone, and so does this.

use oj_hosting::{
    HostedEvent, HostedPlugin, MainSide, ParamGesture, Place, PluginDescriptor, Song,
};
use oj_wire::{first, kind, Door, Region};
use std::cell::UnsafeCell;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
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
        ["sounds", file] => sounds(Path::new(file), &mut answers()),
        ["serve"] => serve(),
        _ => {
            eprintln!("usage: oj-plughost formats | probe <file> | sounds <file> | serve");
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
        unsafe extern "system" {
            fn SetStdHandle(which: u32, handle: *mut std::ffi::c_void) -> i32;
        }
        unsafe extern "C" {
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
            "plugin\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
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
            desc.note_ports.audio_out,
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

/// Print every sound the plugins in a file say they have: the plugin's id, the
/// sound's file and its key (empty for none), its name and its words.
fn sounds(file: &Path, answers: &mut dyn Write) -> i32 {
    let mut out = String::new();
    let (last, code) = match oj_hosting::sounds(file) {
        Ok(None) => ("none\nend\n".to_string(), 0),
        Ok(Some(found)) => {
            for s in &found {
                let at = s.file.as_deref().map(Path::to_string_lossy);
                let fields = [
                    s.uid.as_str(),
                    at.as_deref().unwrap_or_default(),
                    s.key.as_deref().unwrap_or_default(),
                    &s.name,
                    &s.words.join(" "),
                ];
                out.push_str(&format!("sound\t{}\n", fields.map(field).join("\t")));
            }
            ("end\n".to_string(), 0)
        }
        Err(e) => (format!("failed\t{}\n", field(&e.to_string())), 1),
    };
    out.push_str(&last);
    let said = answers.write_all(out.as_bytes());
    match said.and_then(|()| answers.flush()) {
        Ok(()) => code,
        Err(_) => 1,
    }
}

/// Fixed-capacity, lock-free, zero-allocation SPSC ring buffer for parameter
/// gestures moving from one instance's real-time audio thread to the main
/// thread. Capacity is a power of two for bitmask indexing.
const GESTURE_CAP: usize = 512;
const GESTURE_MASK: usize = GESTURE_CAP - 1;

const KIND_BEGIN: u8 = 1;
const KIND_END: u8 = 2;
const KIND_ADJUST: u8 = 3;

struct AtomicGestureSlot {
    kind: AtomicU8,
    id: AtomicU32,
    value_bits: AtomicU64,
    was_bits: AtomicU64,
    has_was: AtomicBool,
}

impl AtomicGestureSlot {
    const fn empty() -> Self {
        Self {
            kind: AtomicU8::new(0),
            id: AtomicU32::new(0),
            value_bits: AtomicU64::new(0),
            was_bits: AtomicU64::new(0),
            has_was: AtomicBool::new(false),
        }
    }
}

/// Per-instance SPSC queue: audio thread calls [`push`] (wait-free, zero alloc);
/// main thread calls [`drain`] to emit protocol lines.
struct GestureQueue {
    slots: Box<[AtomicGestureSlot; GESTURE_CAP]>,
    head: AtomicUsize,
    tail: AtomicUsize,
    /// Set by the audio thread if a gesture was dropped because the ring filled;
    /// cleared by the main thread when it reconciles parameter values & closes
    /// any dangling gesture boundaries.
    overflowed: AtomicBool,
}

impl GestureQueue {
    fn new() -> Self {
        Self {
            slots: Box::new(std::array::from_fn(|_| AtomicGestureSlot::empty())),
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
            overflowed: AtomicBool::new(false),
        }
    }

    /// Push one gesture from the audio thread. Returns `false` if full (marks
    /// `overflowed` for main-thread reconciliation without blocking or allocating).
    fn push(&self, gesture: ParamGesture) -> bool {
        let head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        if head.wrapping_sub(tail) >= GESTURE_CAP {
            self.overflowed.store(true, Ordering::Release);
            return false;
        }
        let slot = &self.slots[head & GESTURE_MASK];
        match gesture {
            ParamGesture::Begin { id } => {
                slot.id.store(id, Ordering::Relaxed);
                slot.kind.store(KIND_BEGIN, Ordering::Relaxed);
            }
            ParamGesture::End { id } => {
                slot.id.store(id, Ordering::Relaxed);
                slot.kind.store(KIND_END, Ordering::Relaxed);
            }
            ParamGesture::Adjust { id, value, was } => {
                slot.id.store(id, Ordering::Relaxed);
                slot.value_bits.store(value.to_bits(), Ordering::Relaxed);
                match was {
                    Some(w) => {
                        slot.was_bits.store(w.to_bits(), Ordering::Relaxed);
                        slot.has_was.store(true, Ordering::Relaxed);
                    }
                    None => slot.has_was.store(false, Ordering::Relaxed),
                }
                slot.kind.store(KIND_ADJUST, Ordering::Relaxed);
            }
        }
        self.head.store(head.wrapping_add(1), Ordering::Release);
        true
    }

    /// Returns `true` once if any gesture was dropped since the last check.
    fn take_overflow(&self) -> bool {
        self.overflowed.swap(false, Ordering::AcqRel)
    }

    /// Drain all pending gestures on the main thread.
    fn drain(&self, mut f: impl FnMut(ParamGesture)) {
        let mut tail = self.tail.load(Ordering::Relaxed);
        let head = self.head.load(Ordering::Acquire);
        while tail != head {
            let slot = &self.slots[tail & GESTURE_MASK];
            let id = slot.id.load(Ordering::Relaxed);
            let gesture = match slot.kind.load(Ordering::Relaxed) {
                KIND_BEGIN => Some(ParamGesture::Begin { id }),
                KIND_END => Some(ParamGesture::End { id }),
                KIND_ADJUST => {
                    let value = f64::from_bits(slot.value_bits.load(Ordering::Relaxed));
                    let was = slot
                        .has_was
                        .load(Ordering::Relaxed)
                        .then(|| f64::from_bits(slot.was_bits.load(Ordering::Relaxed)));
                    Some(ParamGesture::Adjust { id, value, was })
                }
                _ => None,
            };
            tail = tail.wrapping_add(1);
            if let Some(g) = gesture {
                f(g);
            }
        }
        self.tail.store(tail, Ordering::Release);
    }
}

/// How an instance's blocks are run: either pinned to one shard of the host's
/// bounded [`WorkerPool`] (when the engine created a shared [`Door`]) or on a
/// dedicated fallback thread.
enum RunnerHandle {
    Pooled {
        door: Arc<Door>,
        lane: usize,
        state: Arc<LaneState>,
        stopped: Arc<AtomicBool>,
    },
    Dedicated(std::thread::JoinHandle<()>),
}

struct PoolSlot {
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    gestures: Arc<GestureQueue>,
    stop: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    ins: Vec<Vec<f32>>,
    outs: Vec<Vec<f32>>,
    last: u32,
    lost: usize,
}

/// Fixed-capacity per-shard SPSC inbox capacity (power of two). With 4–8
/// shards this covers 256–512 simultaneous pooled instances per host process;
/// any overflow falls back to a dedicated thread on the main thread without
/// locking or allocating on an audio lane.
const LANE_CAP: usize = 64;
const LANE_MASK: usize = LANE_CAP - 1;

/// Lock-free, zero-allocation SPSC ring buffer transferring [`PoolSlot`]s
/// between the single main thread and one sharded audio worker lane.
struct SlotQueue<T> {
    cells: Box<[UnsafeCell<Option<T>>; LANE_CAP]>,
    head: AtomicUsize,
    tail: AtomicUsize,
}

// SAFETY: Each `SlotQueue` is strictly single-producer and single-consumer
// (main -> lane for `inbox`, lane -> main for `retired`); each slot index is
// exclusively owned by producer or consumer as synchronized by Acquire/Release
// ordering on `head` and `tail`.
unsafe impl<T: Send> Sync for SlotQueue<T> {}

impl<T> SlotQueue<T> {
    fn new() -> Self {
        Self {
            cells: Box::new(std::array::from_fn(|_| UnsafeCell::new(None))),
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
        }
    }

    /// Push one item from the single producer thread. Returns `Err(item)` if full.
    fn try_push(&self, item: T) -> Result<(), T> {
        let head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        if head.wrapping_sub(tail) >= LANE_CAP {
            return Err(item);
        }
        // SAFETY: `head - tail < LANE_CAP`, so this cell is not read by the
        // consumer until `self.head` advances with `Ordering::Release`.
        unsafe {
            *self.cells[head & LANE_MASK].get() = Some(item);
        }
        self.head.store(head.wrapping_add(1), Ordering::Release);
        Ok(())
    }

    /// Pop one item from the single consumer thread without locking or allocating.
    fn try_pop(&self) -> Option<T> {
        let tail = self.tail.load(Ordering::Relaxed);
        let head = self.head.load(Ordering::Acquire);
        if tail == head {
            return None;
        }
        // SAFETY: `tail != head`, so the producer has finished writing this
        // cell and will not touch it again until `self.tail` advances.
        let item = unsafe { (*self.cells[tail & LANE_MASK].get()).take() };
        self.tail.store(tail.wrapping_add(1), Ordering::Release);
        item
    }

    /// True if at least one item is waiting to be popped.
    fn has_pending(&self) -> bool {
        self.tail.load(Ordering::Relaxed) != self.head.load(Ordering::Acquire)
    }
}

struct LaneState {
    /// Main thread -> audio lane: newly opened slots.
    inbox: SlotQueue<PoolSlot>,
    /// Audio lane -> main thread: stopped slots returned for main-thread drop
    /// so the audio worker never frees `Vec`s or `Arc`s.
    retired: SlotQueue<PoolSlot>,
    /// Total instances across `inbox + active + retired` (capped at `LANE_CAP`
    /// so neither the audio worker's `slots` Vec nor `retired` ever overflows).
    active: AtomicUsize,
}

impl LaneState {
    /// Drain retired slots on the main thread, marking each stopped and
    /// releasing its `Vec`/`Arc` memory off the audio thread.
    fn drain_retired(&self) {
        while let Some(slot) = self.retired.try_pop() {
            slot.stopped.store(true, Ordering::Release);
            self.active.fetch_sub(1, Ordering::AcqRel);
            drop(slot);
        }
    }
}

/// Bounded audio worker pool sharded by `instance % lanes`.
///
/// Every plugin instance is permanently pinned to one shard thread so CLAP's
/// `process()` and `stop_processing()` always execute on the exact same audio
/// thread, while capping total OS audio threads at `min(cores, 8)` instead of
/// spawning one thread per instance.
struct WorkerPool {
    door: Arc<Door>,
    stop: Arc<AtomicBool>,
    lanes: Vec<Arc<LaneState>>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl WorkerPool {
    fn new(door: Door) -> Result<Self, String> {
        let door = Arc::new(door);
        let stop = Arc::new(AtomicBool::new(false));
        let count = door.lanes();
        let mut lanes = Vec::with_capacity(count);
        let mut threads: Vec<std::thread::JoinHandle<()>> = Vec::with_capacity(count);
        for lane in 0..count {
            let state = Arc::new(LaneState {
                inbox: SlotQueue::new(),
                retired: SlotQueue::new(),
                active: AtomicUsize::new(0),
            });
            let (d, s, st) = (Arc::clone(&door), Arc::clone(&stop), Arc::clone(&state));
            let handle = match std::thread::Builder::new()
                .name("oj-plughost-audio".into())
                .spawn(move || run_lane(lane, d, s, st))
            {
                Ok(handle) => handle,
                Err(e) => {
                    stop.store(true, Ordering::Release);
                    door.ring_all();
                    for thread in threads {
                        let _ = thread.join();
                    }
                    return Err(e.to_string());
                }
            };
            lanes.push(state);
            threads.push(handle);
        }
        Ok(Self {
            door,
            stop,
            lanes,
            threads,
        })
    }

    /// Hand `slot` to its shard lane without blocking the audio thread.
    /// Returns `Err(slot)` if the lane is already at its fixed `LANE_CAP` so
    /// the caller can fall back to a dedicated thread without allocating on
    /// the audio worker.
    fn try_add(&self, instance: u32, slot: PoolSlot) -> Result<RunnerHandle, PoolSlot> {
        let lane = self.door.lane_for(instance);
        let state = &self.lanes[lane];
        state.drain_retired();
        if state.active.load(Ordering::Acquire) >= LANE_CAP {
            return Err(slot);
        }
        let stopped = Arc::clone(&slot.stopped);
        state.active.fetch_add(1, Ordering::AcqRel);
        if let Err(slot) = state.inbox.try_push(slot) {
            state.active.fetch_sub(1, Ordering::AcqRel);
            return Err(slot);
        }
        self.door.ring_lane(lane);
        Ok(RunnerHandle::Pooled {
            door: Arc::clone(&self.door),
            lane,
            state: Arc::clone(state),
            stopped,
        })
    }

    fn shutdown(self) {
        self.stop.store(true, Ordering::Release);
        self.door.ring_all();
        for thread in self.threads {
            let _ = thread.join();
        }
        for state in &self.lanes {
            state.drain_retired();
        }
    }
}

/// One plugin instance and how its blocks are run.
struct Instance {
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    stop: Arc<AtomicBool>,
    runner: Option<RunnerHandle>,
    /// Lock-free SPSC queue carrying gestures from the audio thread to the main thread.
    gestures: Arc<GestureQueue>,
    /// Parameter ids that emitted `gesture begin` without a matching `end` yet.
    open_gestures: HashSet<u32>,
    /// CLAP parameter id -> 0-based parameter index for O(1) lookup on gestures & presets.
    id_to_index: HashMap<u32, usize>,
    /// When each of the plugin's timers is next due.
    timers: HashMap<u32, Instant>,
    /// The plugin's main-thread half: used without `plugin`, so that nothing
    /// done there holds up the thread that runs its blocks.
    main: Box<dyn MainSide>,
    /// Where the editor's window was last seen, and since when, until the
    /// engine is told.
    place: Option<Place>,
    moved: Option<Instant>,
    /// The engine asked for a place, and the window has not come to rest
    /// since: where it does is that place, though a desktop may count its
    /// frame in and be a title bar off, which would add up.
    asked: bool,
}

/// How long a window stands still before the engine is told where.
const STILL: Duration = Duration::from_millis(500);

impl Instance {
    fn close(mut self) {
        self.stop.store(true, Ordering::Release);
        let audio_stopped = match self.runner.take() {
            Some(RunnerHandle::Pooled {
                door,
                lane,
                state,
                stopped,
            }) => {
                // Wait until the shard audio thread has called `stop_processing()`
                // and retired the slot so CLAP audio-thread affinity is preserved
                // and teardown never races an active audio block.
                door.ring_lane(lane);
                loop {
                    state.drain_retired();
                    if stopped.load(Ordering::Acquire) {
                        break;
                    }
                    door.ring_lane(lane);
                    std::thread::sleep(Duration::from_micros(100));
                }
                true
            }
            Some(RunnerHandle::Dedicated(thread)) => {
                self.region.nudge();
                let _ = thread.join();
                false
            }
            None => false,
        };
        self.main.editor_close();
        let mut plugin = self.plugin.lock().unwrap_or_else(|e| e.into_inner());
        if !audio_stopped {
            plugin.stop_processing();
        }
        plugin.deactivate();
    }
}

/// How many frames a plugin's sound may be broken before it is given up: a
/// tenth of a second at 48 kHz.
const LOST_AFTER: usize = 4800;

/// Non-blocking plugin lock for sharded audio workers: returns `None` while the
/// main thread holds the plugin mutex (e.g. during `state-set`) so sibling
/// instances on the same shard never stall.
fn try_lock_plugin(plugin: &Mutex<HostedPlugin>) -> Option<MutexGuard<'_, HostedPlugin>> {
    match plugin.try_lock() {
        Ok(guard) => Some(guard),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Process one block `seq` of an already-locked plugin instance using
/// caller-owned scratch buffers. Drops `plugin` before writing shared outputs.
#[allow(clippy::too_many_arguments)]
fn process_block_locked(
    seq: u32,
    region: &Region,
    mut plugin: MutexGuard<'_, HostedPlugin>,
    gesture_queue: &GestureQueue,
    ins: &mut [Vec<f32>],
    outs: &mut [Vec<f32>],
    lost: &mut usize,
    gestures: &mut Vec<ParamGesture>,
    made: &mut Vec<HostedEvent>,
    notes: &mut Vec<oj_wire::Event>,
) {
    let frames = region.frames() as usize;
    let (n_ins, n_outs) = (ins.len(), outs.len());
    for i in 0..region.events() {
        let e = region.event(i);
        let at_frame = e.frame.min(frames.saturating_sub(1) as u32);
        let note = |on: bool| {
            let (port, channel, key, note_id) = (0, e.b.min(15) as i16, e.a.min(127) as i16, -1);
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
            kind::PARAM if e.a <= u16::MAX as u32 && e.value.is_finite() => HostedEvent::Param {
                at_frame,
                id: e.a as u16,
                value: e.value,
            },
            kind::NOTE_ON => note(true),
            kind::NOTE_OFF => note(false),
            kind::MIDI if e.a & !0x7f == 0x80 && e.b & !0x7f7f == 0 => HostedEvent::Midi {
                at_frame,
                port: 0,
                data: [e.a as u8, e.b as u8, (e.b >> 8) as u8],
            },
            _ => continue,
        };
        plugin.queue_event(event);
    }
    let song = region.song();
    plugin.set_song(
        song.map(|s| Song {
            playing: s.playing,
            bpm: f64::from(s.bpm),
            beats: f64::from(s.beats),
            bar: s.bar as i32 - 1,
            bar_start: f64::from(s.bar_start),
            meter: (s.per_bar as u16, s.unit as u16),
        }),
        frames,
    );
    for (channel, buffer) in ins.iter_mut().enumerate() {
        region.read_in(channel, &mut buffer[..frames]);
    }
    {
        let mut in_refs: [&[f32]; oj_wire::MAX_CHANNELS as usize] =
            [&[]; oj_wire::MAX_CHANNELS as usize];
        for (slot, buffer) in in_refs.iter_mut().zip(ins.iter()) {
            *slot = &buffer[..frames];
        }
        let mut out_refs: [&mut [f32]; oj_wire::MAX_CHANNELS as usize] =
            std::array::from_fn(|_| &mut [][..]);
        for (slot, buffer) in out_refs.iter_mut().zip(outs.iter_mut()) {
            *slot = &mut buffer[..frames];
        }
        // As every host does: many plugins count on it.
        oj_wire::tiny::as_zero(|| {
            plugin.process(&in_refs[..n_ins], &mut out_refs[..n_outs], frames)
        });
    }
    // A filter or an echo that took one such number in gives nothing else
    // for ever: the engine starts the plugin again.
    *lost = match plugin.take_output_fault() {
        true => *lost + frames,
        false => 0,
    };
    if *lost > LOST_AFTER {
        region.set_status(oj_wire::LOST);
    }
    plugin.drain_param_gestures(gestures);
    plugin.drain_output_events(made);
    // Before the plugin is let go of: whoever holds it next knows that
    // everything this block did has been said. Wait-free, zero-alloc push
    // into the per-instance SPSC ring buffer.
    for gesture in gestures.drain(..) {
        let _ = gesture_queue.push(gesture);
    }
    drop(plugin);
    for (channel, buffer) in outs.iter().enumerate() {
        region.write_out(channel, &buffer[..frames]);
    }
    notes.extend(made.drain(..).filter_map(|event| note_made(&event)));
    region.set_notes(notes);
    notes.clear();
    region.finish(seq);
}

/// Sharded worker thread: runs all instances assigned to `lane` with zero
/// audio-thread allocations and zero blocking locks (busy instances whose
/// plugin lock is held by `state-set` are skipped until released so sibling
/// plugins on the same shard never stall).
fn run_lane(lane: usize, door: Arc<Door>, pool_stop: Arc<AtomicBool>, state: Arc<LaneState>) {
    let mut gestures: Vec<ParamGesture> = Vec::with_capacity(256);
    let mut made: Vec<HostedEvent> = Vec::with_capacity(oj_wire::MAX_EVENTS);
    let mut notes: Vec<oj_wire::Event> = Vec::with_capacity(oj_wire::MAX_EVENTS);
    let mut guest = first::Guest::new(first::Carries::Blocks);
    // Pre-allocated to LANE_CAP; `WorkerPool::try_add` caps `active <= LANE_CAP`
    // so `slots.push` never reallocates on this audio thread.
    let mut slots: Vec<PoolSlot> = Vec::with_capacity(LANE_CAP);
    let mut busy_flags = [false; LANE_CAP];

    'outer: loop {
        while let Some(slot) = state.inbox.try_pop() {
            slots.push(slot);
        }

        let mut did_work = false;
        let mut had_busy = false;
        let mut idx = 0;
        while idx < slots.len() {
            busy_flags[idx] = false;
            if slots[idx].stop.load(Ordering::Acquire) {
                let Some(mut guard) = try_lock_plugin(&slots[idx].plugin) else {
                    busy_flags[idx] = true;
                    had_busy = true;
                    idx += 1;
                    continue;
                };
                // CLAP audio-thread affinity: stop_processing on the exact thread that ran process().
                guard.stop_processing();
                drop(guard);
                let slot = slots.swap_remove(idx);
                // Return slot to main thread for Drop so no Vec/Arc deallocation runs on the audio lane.
                // `active <= LANE_CAP` guarantees `retired` has room.
                let _ = state.retired.try_push(slot);
                did_work = true;
                continue;
            }
            let req = slots[idx].region.request();
            if req != slots[idx].last {
                let slot = &mut slots[idx];
                let Some(guard) = try_lock_plugin(&slot.plugin) else {
                    busy_flags[idx] = true;
                    had_busy = true;
                    idx += 1;
                    continue;
                };
                slot.last = req;
                process_block_locked(
                    req,
                    &slot.region,
                    guard,
                    &slot.gestures,
                    &mut slot.ins,
                    &mut slot.outs,
                    &mut slot.lost,
                    &mut gestures,
                    &mut made,
                    &mut notes,
                );
                did_work = true;
            }
            idx += 1;
        }
        if did_work {
            continue;
        }
        if pool_stop.load(Ordering::Acquire) && slots.is_empty() && !state.inbox.has_pending() {
            break;
        }
        if let Some(first_slot) = slots.first() {
            first_slot.region.set_wants_first(guest.wants());
        }
        // Read door sequence BEFORE rechecking inbox and non-busy slots so no wakeup can be lost.
        let seen = door.seq_lane(lane);
        if state.inbox.has_pending() {
            continue;
        }
        for (i, slot) in slots.iter().enumerate() {
            if busy_flags[i] {
                continue;
            }
            if slot.stop.load(Ordering::Acquire) || slot.region.request() != slot.last {
                continue 'outer;
            }
        }
        // If only busy (state-restoring) slot(s) remain pending, wait briefly until
        // either `Request::State` rings this lane on unlock or a sibling receives a block.
        let patience = if had_busy {
            Duration::from_micros(200)
        } else {
            Duration::from_millis(100)
        };
        let _ = door.wait_lane(lane, seen, patience);
    }
    for slot in slots.drain(..) {
        slot.plugin
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .stop_processing();
        let _ = state.retired.try_push(slot);
    }
}

/// Fallback dedicated thread for one instance when no shared [`Door`] is present.
fn run(
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    stop: Arc<AtomicBool>,
    gesture_queue: Arc<GestureQueue>,
) {
    let mut gestures: Vec<ParamGesture> = Vec::with_capacity(256);
    let mut made: Vec<HostedEvent> = Vec::with_capacity(oj_wire::MAX_EVENTS);
    let mut notes: Vec<oj_wire::Event> = Vec::with_capacity(oj_wire::MAX_EVENTS);
    let shape = region.shape();
    let block = shape.max_block as usize;
    let mut ins = vec![vec![0.0f32; block]; shape.ins as usize];
    let mut outs = vec![vec![0.0f32; block]; shape.outs as usize];
    let mut guest = first::Guest::new(first::Carries::Blocks);
    let mut last = 0;
    let mut lost = 0;
    while !stop.load(Ordering::Relaxed) {
        region.set_wants_first(guest.wants());
        let Some(seq) = region.wait_request(last, Duration::from_millis(100)) else {
            continue;
        };
        last = seq;
        let guard = plugin.lock().unwrap_or_else(|e| e.into_inner());
        process_block_locked(
            seq,
            &region,
            guard,
            &gesture_queue,
            &mut ins,
            &mut outs,
            &mut lost,
            &mut gestures,
            &mut made,
            &mut notes,
        );
    }
    plugin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .stop_processing();
}

/// A note a plugin made, as the engine takes it. A voice that ended by itself
/// is no news to whoever plays its notes.
fn note_made(event: &HostedEvent) -> Option<oj_wire::Event> {
    let (frame, channel, key, on) = match *event {
        HostedEvent::NoteOn {
            at_frame,
            channel,
            key,
            velocity,
            ..
        } => (at_frame, channel, key, Some(velocity)),
        HostedEvent::NoteOff {
            at_frame,
            channel,
            key,
            ..
        }
        | HostedEvent::NoteChoke {
            at_frame,
            channel,
            key,
            ..
        } => (at_frame, channel, key, None),
        _ => return None,
    };
    let on = match on {
        Some(_) if !(0..128).contains(&key) => return None,
        on => on,
    };
    Some(oj_wire::Event {
        frame,
        kind: if on.is_some() {
            kind::NOTE_ON
        } else {
            kind::NOTE_OFF
        },
        // What names no key or no channel ends all of them.
        a: u32::try_from(key).unwrap_or(u32::MAX),
        b: match on {
            Some(_) => channel.clamp(0, 15) as u32,
            None => u32::try_from(channel).unwrap_or(u32::MAX),
        },
        value: on.unwrap_or(0.0),
    })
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
    let mut known: HashMap<(String, String), PluginDescriptor> = HashMap::new();
    let mut instances: HashMap<u32, Instance> = HashMap::new();
    let mut pool: Option<WorkerPool> = None;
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
            said = answer(request, &mut known, &mut instances, &regions, &mut pool);
        }
        said.extend(main_thread_work(&mut instances));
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
    if let Some(pool) = pool {
        pool.shutdown();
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
    pool: &mut Option<WorkerPool>,
) -> Vec<u8> {
    let words = match request {
        Request::State(n, bytes) => {
            return match instances.get(&n.parse().unwrap_or(u32::MAX)) {
                Some(instance) => {
                    let ok = {
                        let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                        plugin.restore_state_checked(&bytes)
                    };
                    if let Some(RunnerHandle::Pooled { door, lane, .. }) = &instance.runner {
                        door.ring_lane(*lane);
                    }
                    match ok {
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
            match open(known, n, rate, block, region, id, file, pool) {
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
            Some(instance) => match instance.main.save_state() {
                Ok(state) => state_answer(n, &state),
                Err(why) => format!("failed\t{n}\t{}\n", field(&why)).into_bytes(),
            },
            None => format!("failed\t{n}\tno such instance\n").into_bytes(),
        },
        ["editor-open", n, title, at] => match instances.get_mut(&number(n)) {
            Some(instance) => {
                if instance.main.editor_place().is_none() {
                    (instance.place, instance.asked) = (None, place(at).is_some());
                }
                match instance.main.editor_open(title, place(at)) {
                    Ok(()) => format!("editor\t{n}\topen\n").into_bytes(),
                    Err(why) => format!("editor\t{n}\tfailed\t{}\n", field(&why)).into_bytes(),
                }
            }
            None => format!("editor\t{n}\tfailed\tno such instance\n").into_bytes(),
        },
        ["editor-close", n] => {
            if let Some(instance) = instances.get(&number(n)) {
                instance.main.editor_close();
            }
            format!("editor\t{n}\tclosed\n").into_bytes()
        }
        ["sound", n, file, key] => {
            let given = |text: &str| (!text.is_empty()).then(|| text.to_string());
            let (at, which) = (given(file), given(key));
            let loaded = match instances.get(&number(n)) {
                Some(i) => (i.main).load_sound(at.as_deref().map(Path::new), which.as_deref()),
                None => Err("no such instance".to_string()),
            };
            match loaded {
                Ok(()) => format!("sound\t{n}\tloaded\t{file}\t{key}\n").into_bytes(),
                Err(why) => format!("sound\t{n}\tfailed\t{}\n", field(&why)).into_bytes(),
            }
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

/// A window's place, as `editor-open` has it.
fn place(said: &str) -> Option<Place> {
    let numbers: Option<Vec<i32>> = said.split(' ').map(|n| n.parse().ok()).collect();
    match numbers?[..] {
        [x, y, width, height] => Some(Place {
            x,
            y,
            width,
            height,
        }),
        _ => None,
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
fn main_thread_work(instances: &mut HashMap<u32, Instance>) -> Vec<u8> {
    let mut said = String::new();
    let now = Instant::now();
    for instance in instances.values_mut() {
        let main = &instance.main;
        if main.idle() {
            let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
            plugin.flush_params();
        }
        let (fds, timers) = main.waits();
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
            if fired && !main.waits().1.iter().any(|(t, _)| *t == id) {
                instance.timers.remove(&id);
                continue;
            }
            *due = now + period;
            main.on_timer(id);
            fired = true;
        }
        for (fd, flags) in ready(&fds) {
            main.on_fd(fd, flags);
        }
    }
    // A preset sets its values between two blocks or while one runs. The
    // block that runs may have moved a control before that, which must not
    // be told after the preset's values: it is waited for, and told first.
    let mut preset = Vec::new();
    for (n, instance) in instances.iter() {
        if instance.main.take_values_changed() {
            drop(instance.plugin.lock());
            preset.push(*n);
        }
    }
    for (n, instance) in instances.iter_mut() {
        let open_gestures = &mut instance.open_gestures;
        let id_to_index = &instance.id_to_index;
        let main = &mut instance.main;
        instance.gestures.drain(|gesture| match gesture {
            ParamGesture::Begin { id } | ParamGesture::End { id } => {
                let Some(&at) = id_to_index.get(&id) else {
                    return;
                };
                let what = match gesture {
                    ParamGesture::Begin { .. } => {
                        open_gestures.insert(id);
                        "begin"
                    }
                    _ => {
                        open_gestures.remove(&id);
                        "end"
                    }
                };
                said.push_str(&format!("gesture\t{n}\t{what}\t{at}\n"));
            }
            ParamGesture::Adjust { id, value, was } => {
                let Some(&at) = id_to_index.get(&id) else {
                    return;
                };
                if value.is_finite() {
                    said.push_str(&format!("param\t{n}\t{at}\t{value}"));
                    let was = was.or_else(|| main.moved(id, value));
                    if let Some(was) = was.filter(|was| was.is_finite()) {
                        said.push_str(&format!("\t{was}"));
                    }
                    said.push('\n');
                }
            }
        });
        if instance.gestures.take_overflow() {
            // Reconcile after ring overflow: close any dangling gesture boundaries
            // and push current parameter values from the plugin to the engine.
            let mut dangling: Vec<usize> = instance
                .open_gestures
                .drain()
                .filter_map(|id| instance.id_to_index.get(&id).copied())
                .collect();
            dangling.sort_unstable();
            for at in dangling {
                said.push_str(&format!("gesture\t{n}\tend\t{at}\n"));
            }
            drop(instance.plugin.lock());
            if !preset.contains(n) {
                preset.push(*n);
            }
        }
    }
    for n in preset {
        let instance = &instances[&n];
        for (id, value, new) in instance.main.values() {
            let Some(&at) = instance.id_to_index.get(&id) else {
                continue;
            };
            if value.is_finite() {
                let new = if new { "new" } else { "same" };
                said.push_str(&format!("value\t{n}\t{at}\t{value}\t{new}\n"));
            }
        }
    }
    for (n, instance) in instances.iter_mut() {
        if instance.main.take_state_changed() {
            said.push_str(&format!("changed\t{n}\n"));
        }
        // A window in a person's hand is somewhere else at every look.
        let at = instance.main.editor_place();
        if at.is_some() && at != instance.place {
            (instance.place, instance.moved) = (at, Some(now));
        }
        let still = |moved: Instant| at.is_none() || now.duration_since(moved) > STILL;
        if let (Some(p), true) = (instance.place, instance.moved.is_some_and(still)) {
            instance.moved = None;
            if !std::mem::take(&mut instance.asked) {
                let (x, y, width, height) = (p.x, p.y, p.width, p.height);
                said.push_str(&format!("place\t{n}\t{x} {y} {width} {height}\n"));
            }
        }
        if instance.main.editor_was_closed() {
            said.push_str(&format!("editor\t{n}\tclosed\n"));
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

/// Load a plugin, activate it and attach it to the host's sharded worker pool
/// (or a dedicated fallback thread when no shared wake door is present).
#[allow(clippy::too_many_arguments)]
fn open(
    known: &mut HashMap<(String, String), PluginDescriptor>,
    n: u32,
    rate: &str,
    block: &str,
    region: &str,
    id: &str,
    file: &str,
    pool: &mut Option<WorkerPool>,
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
    let region_path = Path::new(region);
    let region = Region::open(region_path).map_err(|e| format!("{region}: {e}"))?;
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
    let main = plugin.main_side();
    let region = Arc::new(region);
    let plugin = Arc::new(Mutex::new(plugin));
    let stop = Arc::new(AtomicBool::new(false));
    let gestures = Arc::new(GestureQueue::new());
    // First-seen index wins (matching `Vec::iter().position(...)`).
    let mut id_to_index = HashMap::with_capacity(desc.params.len());
    for (idx, param) in desc.params.iter().enumerate() {
        id_to_index.entry(param.id).or_insert(idx);
    }
    if pool.is_none()
        && let Some(parent) = region_path.parent()
        && let Ok(door) = Door::open(&parent.join("door"))
        && let Ok(created) = WorkerPool::new(door)
    {
        *pool = Some(created);
    }
    let pooled = if let Some(pool) = pool.as_ref() {
        let max_block = shape.max_block as usize;
        let slot = PoolSlot {
            region: Arc::clone(&region),
            plugin: Arc::clone(&plugin),
            gestures: Arc::clone(&gestures),
            stop: Arc::clone(&stop),
            stopped: Arc::new(AtomicBool::new(false)),
            ins: vec![vec![0.0f32; max_block]; shape.ins as usize],
            outs: vec![vec![0.0f32; max_block]; shape.outs as usize],
            last: 0,
            lost: 0,
        };
        pool.try_add(n, slot).ok()
    } else {
        None
    };
    let runner = if let Some(handle) = pooled {
        handle
    } else {
        let (region, plugin, stop, gestures) = (
            Arc::clone(&region),
            Arc::clone(&plugin),
            Arc::clone(&stop),
            Arc::clone(&gestures),
        );
        let thread = std::thread::Builder::new()
            .name("oj-plughost-audio".into())
            .spawn(move || run(region, plugin, stop, gestures))
            .map_err(|e| e.to_string())?;
        RunnerHandle::Dedicated(thread)
    };
    Ok(Instance {
        region,
        plugin,
        stop,
        runner: Some(runner),
        gestures,
        open_gestures: HashSet::new(),
        id_to_index,
        timers: HashMap::new(),
        main,
        place: None,
        moved: None,
        asked: false,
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

    #[test]
    fn gesture_queue_roundtrips_variants_wraps_and_drops_overflow_without_blocking() {
        let q = GestureQueue::new();
        assert!(q.push(ParamGesture::Begin { id: 7 }));
        assert!(q.push(ParamGesture::Adjust {
            id: 7,
            value: 0.75,
            was: Some(0.25),
        }));
        assert!(q.push(ParamGesture::Adjust {
            id: 9,
            value: 0.5,
            was: None,
        }));
        assert!(q.push(ParamGesture::End { id: 7 }));

        let mut out = Vec::new();
        q.drain(|g| out.push(g));
        assert_eq!(
            out,
            vec![
                ParamGesture::Begin { id: 7 },
                ParamGesture::Adjust {
                    id: 7,
                    value: 0.75,
                    was: Some(0.25),
                },
                ParamGesture::Adjust {
                    id: 9,
                    value: 0.5,
                    was: None,
                },
                ParamGesture::End { id: 7 },
            ]
        );

        // Fill to capacity, verify overflow returns false and marks `overflowed`, drain, and wrap cleanly.
        assert!(!q.take_overflow());
        for i in 0..GESTURE_CAP {
            assert!(q.push(ParamGesture::Begin { id: i as u32 }));
        }
        assert!(!q.take_overflow());
        assert!(!q.push(ParamGesture::End { id: 9999 }));
        assert!(q.take_overflow());
        assert!(!q.take_overflow());
        let mut drained = 0usize;
        q.drain(|g| {
            assert_eq!(g, ParamGesture::Begin { id: drained as u32 });
            drained += 1;
        });
        assert_eq!(drained, GESTURE_CAP);
        assert!(q.push(ParamGesture::End { id: 42 }));
        assert!(!q.take_overflow());
        let mut tail = Vec::new();
        q.drain(|g| tail.push(g));
        assert_eq!(tail, vec![ParamGesture::End { id: 42 }]);
    }

    #[test]
    fn slot_queue_roundtrips_wraps_and_rejects_overflow_lock_free() {
        let q: SlotQueue<usize> = SlotQueue::new();
        assert!(!q.has_pending());
        assert_eq!(q.try_pop(), None);
        for i in 0..LANE_CAP {
            assert_eq!(q.try_push(i), Ok(()));
        }
        assert!(q.has_pending());
        assert_eq!(q.try_push(999), Err(999));
        for i in 0..LANE_CAP {
            assert_eq!(q.try_pop(), Some(i));
        }
        assert!(!q.has_pending());
        assert_eq!(q.try_pop(), None);
        // Verify wrap-around after a full cycle.
        assert_eq!(q.try_push(77), Ok(()));
        assert_eq!(q.try_pop(), Some(77));
    }
}
