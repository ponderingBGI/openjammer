//! The kinds that are WebAssembly, loaded and run.
//!
//! One module instance per kind serves every node of that kind, in a store
//! of the thread that runs them: the engine's ([`crate::sandbox`]) or the one
//! that makes pictures beside it ([`crate::beside`]).

use oj_core::abi::{Layout, Placed, Shelf, MORE_NODES, PAGE};
use oj_core::{Io, KindSpec, Slot, Step};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use wasmtime::{Config, Engine, Instance, Memory, Module, Store, TypedFunc, UpdateDeadline};

/// Seconds one run of a node may take unless its kind says otherwise.
const PATIENCE: f32 = 0.1;
/// Seconds one run of a node that gives or reads a picture may take where
/// no sound waits for it: beside the engine, and in a render.
pub const PICTURE_PATIENCE: f32 = 1.0;
/// Seconds a job may take unless its kind says otherwise: ten minutes.
const JOB_PATIENCE: f32 = 600.0;
/// Mebibytes a kind may use for all its nodes unless it says otherwise.
const MEMORY: u32 = 256;

/// How long one run of a node of this kind may take, in seconds: its
/// `limit time`, else the host's. `OJ_JOB_SECONDS` overrides both for a job.
pub fn time_limit(spec: &KindSpec) -> f32 {
    if spec.job {
        job_seconds(spec, std::env::var("OJ_JOB_SECONDS").ok().as_deref())
    } else {
        spec.time_limit.unwrap_or(PATIENCE)
    }
}

pub(crate) fn job_seconds(spec: &KindSpec, override_seconds: Option<&str>) -> f32 {
    override_seconds
        .and_then(|s| s.parse::<f32>().ok())
        .filter(|s| s.is_finite() && *s > 0.0)
        .or(spec.time_limit)
        .unwrap_or(JOB_PATIENCE)
}

/// Whether a kind gives or reads a picture.
pub fn pictures(spec: &KindSpec) -> bool {
    let mut ports = spec.ins.iter().chain(&spec.outs);
    ports.any(|port| port.ty == "picture")
}

/// How long one run of a node of a kind that is not a job may take where no
/// sound waits for it: its `limit time`, else [`PICTURE_PATIENCE`].
pub fn unhurried(spec: &KindSpec) -> f32 {
    spec.time_limit.unwrap_or(PICTURE_PATIENCE)
}

/// What a store holds its kinds to. Every growth of a kind's memory,
/// by the host or by the kind, is checked against the kind in turn.
pub struct Limits {
    /// Bytes the memory of the kind in turn may reach.
    memory: usize,
    /// Whether a growth was refused since this was last cleared.
    refused: bool,
    /// The processor time this thread had used when the run under way had
    /// been going for as long as it may, by the clock on the wall.
    spent: Option<Duration>,
}

/// Processor time a run is given once its time on the wall is up, before it
/// is stopped.
const GRACE: Duration = Duration::from_millis(20);

/// The processor time this thread has used, where the system says it.
pub fn spent() -> Option<Duration> {
    #[cfg(unix)]
    {
        let now = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
        Duration::try_from(now).ok()
    }
    #[cfg(not(unix))]
    None
}

/// The time of the run under way is up. A run that did not run (a busy
/// computer took the processor away, or memory came back from a slow disk)
/// did nothing wrong and goes on; one that keeps running is stopped.
fn time_up(limits: &mut Limits, seconds_used: Option<Duration>) -> UpdateDeadline {
    let Some(now) = seconds_used else {
        return UpdateDeadline::Interrupt;
    };
    let since = *limits.spent.get_or_insert(now);
    match now.saturating_sub(since) >= GRACE {
        true => UpdateDeadline::Interrupt,
        false => UpdateDeadline::Continue(1),
    }
}

impl wasmtime::ResourceLimiter for Limits {
    fn memory_growing(
        &mut self,
        _current: usize,
        desired: usize,
        _maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        self.refused |= desired > self.memory;
        Ok(desired <= self.memory)
    }

    fn table_growing(
        &mut self,
        _current: usize,
        desired: usize,
        _maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        Ok(desired <= 65_536)
    }
}

/// Seconds a node's sound may hold no numbers before the node is started
/// again: a filter or an echo that took one bad number into its state gives
/// nothing else for ever.
const LOST_AFTER: f32 = 0.1;

/// Seconds a kind may take to load.
const LOADING: f32 = 0.05;

/// How often the watchdog ticks: a run is stopped within one tick of its
/// time running out. Fine enough for [`WRITTEN_PATIENCE`].
const WATCH: Duration = Duration::from_millis(5);

/// Seconds one run of a node of a written kind may take: a `kind.sig` or a
/// `kind.rs` whose id starts with `made.`. This deadline, not the language,
/// is what stops a slow one: a `kind.rs` may loop for ever, and the
/// watchdog stops it here. A `kind.sig`'s loops are bounded when it is
/// compiled, so an honest one takes well under a millisecond (see the test
/// `a_program_at_the_loop_caps_runs_well_inside_a_written_kinds_time`).
pub const WRITTEN_PATIENCE: f32 = 0.005;

/// The engine every module is compiled for, and the thread that counts the
/// time their runs may take. It counts for as long as one of its clones is
/// held, so a run on any thread is stopped.
#[derive(Clone)]
pub struct Watched {
    pub engine: Engine,
    stop: Arc<Stop>,
}

struct Stop(Arc<AtomicBool>);

impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

impl Watched {
    pub fn new() -> Result<Watched, String> {
        let mut config = Config::new();
        config.epoch_interruption(true);
        let engine =
            Engine::new(&config).map_err(|e| format!("cannot start the sandbox engine: {e}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let (ticker, flag) = (engine.clone(), stop.clone());
        std::thread::spawn(move || {
            while !flag.load(Ordering::Relaxed) {
                std::thread::sleep(WATCH);
                ticker.increment_epoch();
            }
        });
        Ok(Watched {
            engine,
            stop: Arc::new(Stop(stop)),
        })
    }

    /// Set once no clone is held any more.
    pub fn stopped(&self) -> Arc<AtomicBool> {
        self.stop.0.clone()
    }
}

/// The watchdog's ticks a run of `seconds` may take. The first tick may be
/// nearly over when the run starts, so one more makes sure a run is never
/// stopped early.
fn ticks(seconds: f32) -> u64 {
    (seconds / WATCH.as_secs_f32()).ceil() as u64 + 1
}

/// A kind to load: its module, and what it is.
pub struct Source {
    /// Its kind.
    pub kind: String,
    pub module: Module,
    pub spec: KindSpec,
    /// The hash of everything the kind is built from. A job's results are
    /// kept under it, so a changed kind never answers with an old result.
    pub identity: [u8; 32],
    /// Whether its kind is written (see [`crate::kinds::Found::written`]):
    /// this version runs only while it is allowed here.
    pub written: bool,
}

/// A kind that is loaded.
pub struct Loaded {
    pub from: Arc<Source>,
    pub memory: Memory,
    process: TypedFunc<(i32, i32, i32, f32), ()>,
    /// `oj_kept(state)`, which a module may export: called on a node's
    /// state when it is the state the module this one replaced left.
    kept: Option<TypedFunc<i32, ()>>,
    /// `oj_sound(state, number)`, which a kind that holds sound exports:
    /// where one of its sounds lies, or 0.
    sound: Option<TypedFunc<(i32, i32), i32>>,
    /// `oj_beats(state, number)`, which one that knows them exports: how many
    /// beats that sound has, or 0.
    beats: Option<TypedFunc<(i32, i32), f32>>,
    /// Where its ports lie in its memory.
    pub layout: Layout,
    /// The input blobs runs left in memory. A run that reads one that is
    /// there does not copy it again.
    shelf: Shelf,
    /// Where the blobs of the run under way lie, kept so that a run makes
    /// no new memory.
    placed: Placed,
    pub state_bytes: usize,
    next_state: usize,
    /// The module this one took the place of when the kind's files changed.
    replaces: Option<usize>,
    /// States of nodes that are gone, to be given to new ones.
    pub free: Vec<usize>,
    /// Bytes the kind's memory may reach, and the same in mebibytes.
    room: usize,
    mebibytes: u32,
    /// Seconds one run of a node may take.
    pub(crate) seconds: f32,
    /// The states whose sound holds no numbers now, and for how many frames.
    lost: Vec<(usize, usize)>,
    /// Bytes of `memory` already touched and backed by RAM.
    faulted: usize,
}

impl Loaded {
    /// Whether this kind exports `oj_sound` (e.g. a looper whose state is read
    /// directly by the host).
    pub(crate) fn has_sound(&self) -> bool {
        self.sound.is_some()
    }
}

/// A sound a node holds in its state, as its kind says (`pub fn sound`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Held {
    /// Where its samples lie: for each frame one per channel.
    at: usize,
    pub frames: usize,
    pub channels: usize,
    /// The frame it starts at and how many it has, round the end: the
    /// others are silence.
    from: usize,
    held: usize,
    /// Another number whenever it is another sound.
    mark: u32,
}

/// The most channels a held sound may have.
const HELD_CHANNELS: usize = 32;

/// Loaded kinds and the states of their nodes, in one store.
pub struct Wasm {
    pub store: Store<Limits>,
    /// Tells the time their runs may take.
    _watched: Watched,
    max_block: usize,
    pub loaded: Vec<Loaded>,
    by_kind: HashMap<String, usize>,
    /// Which loaded kind each node's state is of, and where it lies.
    states: HashMap<String, (usize, usize)>,
    /// Whether the run that failed last had used up its time.
    pub overran: bool,
}

impl Wasm {
    /// For blocks of up to `max_block` frames.
    pub fn new(watched: &Watched, max_block: usize) -> Wasm {
        let limits = Limits {
            memory: 0,
            refused: false,
            spent: None,
        };
        let mut store = Store::new(&watched.engine, limits);
        store.limiter(|limits| limits);
        store.epoch_deadline_callback(|mut store| Ok(time_up(store.data_mut(), spent())));
        Wasm {
            store,
            _watched: watched.clone(),
            max_block,
            loaded: Vec::new(),
            by_kind: HashMap::new(),
            states: HashMap::new(),
            overran: false,
        }
    }

    /// Give the call that comes next `seconds`.
    fn allow(&mut self, seconds: f32) {
        self.store.data_mut().spent = None;
        self.store.set_epoch_deadline(ticks(seconds));
    }

    /// Have a node start from nothing at its next run.
    pub fn forget(&mut self, node: &str) {
        if let Some(&(k, at)) = self.states.get(node) {
            let loaded = &self.loaded[k];
            let state = at..at + loaded.state_bytes;
            loaded.memory.data_mut(&mut self.store)[state].fill(0);
        }
    }

    /// Where the sound `number` (from 0) of a node lies, if it holds one.
    pub fn sound(&mut self, node: &str, number: usize) -> Option<Held> {
        let &(k, state) = self.states.get(node)?;
        let loaded = &self.loaded[k];
        let (sound, memory) = (loaded.sound.clone()?, loaded.memory);
        let seconds = loaded.seconds;
        self.allow(seconds);
        let number = i32::try_from(number).ok()?;
        let said = sound.call(&mut self.store, (state as i32, number)).ok()?;
        let data = memory.data(&self.store);
        let words = data
            .get(said as u32 as usize..)?
            .get(..24)?
            .as_chunks::<4>();
        let word = |i: usize| u32::from_le_bytes(words.0[i]) as usize;
        let held = Held {
            at: word(0),
            frames: word(1),
            channels: word(2),
            from: word(3),
            held: word(4),
            mark: word(5) as u32,
        };
        let samples = held.frames.checked_mul(held.channels)?;
        let there = samples.checked_mul(4)?.checked_add(held.at)? <= data.len();
        let sound = (1..=HELD_CHANNELS).contains(&held.channels) && held.frames > 0;
        (said != 0 && there && sound).then_some(held)
    }

    /// How many beats the sound `number` (from 0) of a node has, 0 when that
    /// is not known.
    pub fn beats(&mut self, node: &str, number: usize) -> f32 {
        let Some(&(k, state)) = self.states.get(node) else {
            return 0.0;
        };
        let (Some(beats), Ok(number)) = (self.loaded[k].beats.clone(), i32::try_from(number))
        else {
            return 0.0;
        };
        self.allow(self.loaded[k].seconds);
        let said = beats.call(&mut self.store, (state as i32, number));
        said.ok().filter(|beats| beats.is_finite()).unwrap_or(0.0)
    }

    /// Read on in a sound a node holds, at most `most` samples, behind what
    /// is in `samples` already. False when it is not the same sound any more.
    pub fn read_sound(
        &mut self,
        (node, number): (&str, usize),
        held: &Held,
        most: usize,
        samples: &mut Vec<f32>,
    ) -> bool {
        if self.sound(node, number) != Some(*held) {
            return false;
        }
        let k = self.states[node].0;
        let data = self.loaded[k].memory.data(&self.store);
        let from = samples.len();
        let to = (from + most).min(held.frames * held.channels);
        let bytes = data[held.at + from * 4..held.at + to * 4]
            .as_chunks::<4>()
            .0;
        samples.extend(bytes.iter().enumerate().map(|(i, bytes)| {
            let frame = (from + i) / held.channels;
            let into = (frame + held.frames - held.from % held.frames) % held.frames;
            let sample = f32::from_le_bytes(*bytes);
            match into < held.held && sample.is_finite() {
                true => sample,
                false => 0.0,
            }
        }));
        true
    }

    /// The version of a kind that new nodes of it get.
    pub fn of(&self, kind: &str) -> Option<usize> {
        self.by_kind.get(kind).copied()
    }

    /// Load a kind, whose nodes may each run for `seconds` at a time. One
    /// that is loaded already is replaced: a node of it keeps its state when
    /// the new source lays it out in as many bytes.
    pub fn add(&mut self, from: Arc<Source>, seconds: f32) -> Result<usize, String> {
        let kind = from.kind.clone();
        let mut loaded = self.load(from, seconds)?;
        loaded.replaces = self.of(&kind);
        self.loaded.push(loaded);
        self.by_kind.insert(kind, self.loaded.len() - 1);
        Ok(self.loaded.len() - 1)
    }

    /// Take back the states of the nodes that are not `here`, so that a node
    /// added later under its id starts new and a long session does not grow.
    pub fn keep(&mut self, here: &HashSet<&str>) {
        let loaded = &mut self.loaded;
        self.states.retain(|node, (kind, at)| {
            let stays = here.contains(node.as_str());
            if !stays {
                loaded[*kind].free.push(*at);
            }
            stays
        });
    }

    /// Give a node a state of nothing, as a job starts from every time.
    pub fn clear(&mut self, k: usize, state: usize) {
        let loaded = &self.loaded[k];
        let state = state..state + loaded.state_bytes;
        loaded.memory.data_mut(&mut self.store)[state].fill(0);
    }

    fn load(&mut self, from: Arc<Source>, seconds: f32) -> Result<Loaded, String> {
        let (id, module, spec) = (from.kind.as_str(), &from.module, &from.spec);
        if let Some(import) = module.imports().next() {
            return Err(format!(
                "kind '{id}' imports '{}.{}': a kind may not import anything",
                import.module(),
                import.name()
            ));
        }
        self.allow(LOADING);
        let mebibytes = spec.memory_limit.unwrap_or(MEMORY);
        let room = mebibytes as usize * (1 << 20);
        self.store.data_mut().memory = room;
        let full = |what: &str| {
            format!(
                "kind '{id}' needs more than the {mebibytes} MiB it may use for {what} \
                 (a 'limit memory' line in its kind.oj sets another size)"
            )
        };
        let instance =
            Instance::new(&mut self.store, module, &[]).map_err(|e| match e.to_string() {
                e if e.contains("memory") => full("what it starts with"),
                e => format!("kind '{id}': {e}"),
            })?;
        let missing = |what: &str| format!("kind '{id}' does not export {what}");
        let memory = instance
            .get_memory(&mut self.store, "memory")
            .ok_or_else(|| missing("its memory"))?;
        let state_bytes = instance
            .get_typed_func::<(), i32>(&mut self.store, "oj_state_bytes")
            .map_err(|_| missing("oj_state_bytes"))?
            .call(&mut self.store, ())
            .map_err(|e| format!("kind '{id}': {e}"))? as usize;
        let process = instance
            .get_typed_func(&mut self.store, "oj_process")
            .map_err(|_| missing("oj_process"))?;
        let kept = match instance.get_func(&mut self.store, "oj_kept") {
            Some(kept) => Some(kept.typed(&self.store).map_err(|_| {
                format!("kind '{id}' exports oj_kept, which must take a state and give nothing")
            })?),
            None => None,
        };
        let sound = match instance.get_func(&mut self.store, "oj_sound") {
            Some(sound) => Some(sound.typed(&self.store).map_err(|_| {
                format!("kind '{id}' exports oj_sound, which must take a state and a number")
            })?),
            None => None,
        };
        let beats = match instance.get_func(&mut self.store, "oj_beats") {
            Some(beats) => Some(beats.typed(&self.store).map_err(|_| {
                format!("kind '{id}' exports oj_beats, which must take a state and a number")
            })?),
            None => None,
        };
        // Layout, placed after everything the module brought with it.
        let table = memory.data_size(&self.store);
        let layout = Layout::new(spec, table, self.max_block);
        let next = layout.end;
        let grow = (next - table).div_ceil(PAGE) as u64;
        memory
            .grow(&mut self.store, grow)
            .map_err(|_| full("its ports"))?;
        layout.write_table(memory.data_mut(&mut self.store), 0);
        Ok(Loaded {
            memory,
            process,
            kept,
            sound,
            beats,
            layout,
            replaces: None,
            free: Vec::new(),
            shelf: Shelf::default(),
            placed: Placed::default(),
            state_bytes,
            next_state: next,
            room,
            mebibytes,
            seconds,
            lost: Vec::with_capacity(16),
            faulted: 0,
            from,
        })
    }

    /// Touch newly grown pages of loaded kinds so the audio thread does not
    /// take minor page faults on first access. Returns `(all_done, bytes_touched)`.
    pub fn prefault_all(&mut self, max_bytes: usize) -> (bool, usize) {
        const OS_PAGE: usize = 4096;
        let mut remaining = max_bytes;
        let mut touched = 0;
        for loaded in &mut self.loaded {
            let len = loaded.memory.data_size(&self.store);
            if loaded.faulted >= len {
                continue;
            }
            if remaining == 0 {
                return (false, touched);
            }
            let data = loaded.memory.data_mut(&mut self.store);
            let start = loaded.faulted;
            let end = len.min(start.saturating_add(remaining));
            let mut at = start;
            while at < end {
                // Read-modify-write of the existing byte faults the page into
                // writable RAM without altering live state. A compiler that saw
                // the same byte go back would leave the write out.
                data[at] = std::hint::black_box(data[at]);
                at = at.saturating_add(OS_PAGE);
            }
            let done = end - start;
            loaded.faulted = end;
            touched += done;
            remaining = remaining.saturating_sub(done);
            if loaded.faulted < len {
                return (false, touched);
            }
        }
        (true, touched)
    }

    /// Stage `blobs` onto kind `k`'s shelf off the audio thread, copying at
    /// most `max_bytes`. Returns `(all_copied, bytes_copied)`.
    pub fn stage_blobs(
        &mut self,
        k: usize,
        blobs: &[&oj_core::Blob],
        max_bytes: usize,
    ) -> (bool, usize) {
        let Some(loaded) = self.loaded.get_mut(k) else {
            return (true, 0);
        };
        if !loaded.layout.has_blobs || loaded.layout.publishes_blobs || blobs.is_empty() {
            return (true, 0);
        }
        self.store.data_mut().memory = loaded.room;
        let arena = loaded.next_state.next_multiple_of(16);
        let spare = MORE_NODES * loaded.state_bytes;
        let have = loaded.memory.data_size(&self.store);
        let (fits, all_done, copied) = loaded.shelf.stage(
            arena,
            spare,
            blobs.iter().copied(),
            loaded.room,
            max_bytes,
            &mut loaded.placed,
        );
        if !fits {
            return (true, 0);
        }
        let pages = loaded.placed.end.saturating_sub(have).div_ceil(PAGE) as u64;
        if pages > 0 && loaded.memory.grow(&mut self.store, pages).is_err() {
            return (true, 0);
        }
        let data = loaded.memory.data_mut(&mut self.store);
        loaded.placed.copy_into(data);
        (all_done, copied)
    }

    /// A node goes on under another name, with its state.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(state) = self.states.remove(from) {
            self.states.insert(to.to_string(), state);
        }
    }

    /// The address of a node's state, allocating zeroed memory the first time.
    pub fn state_for(&mut self, node: &str, kind: usize) -> Result<usize, String> {
        // What the node's state held under the module this one replaced.
        let mut kept = None;
        if let Some(&(k, at)) = self.states.get(node) {
            if k == kind {
                return Ok(at);
            }
            let old = &self.loaded[k];
            if self.loaded[kind].replaces == Some(k)
                && old.state_bytes == self.loaded[kind].state_bytes
            {
                kept = Some(old.memory.data(&self.store)[at..at + old.state_bytes].to_vec());
            }
        }
        let loaded = &mut self.loaded[kind];
        let reused = loaded.free.pop();
        let at = reused.unwrap_or(loaded.next_state.next_multiple_of(16));
        let end = at + loaded.state_bytes;
        let have = loaded.memory.data_size(&self.store);
        if end > have {
            let pages = (end - have).div_ceil(PAGE) as u64;
            self.store.data_mut().memory = loaded.room;
            loaded.memory.grow(&mut self.store, pages).map_err(|_| {
                format!(
                    "node '{node}' does not fit: its kind may use {} MiB for all its nodes \
                     (a 'limit memory' line in its kind.oj sets another size)",
                    loaded.mebibytes
                )
            })?;
        }
        // Every node starts with a zeroed state. The memory past the last
        // state may have held the texts of an earlier run; what was added
        // just now is zero as it comes, and writing a looper's megabytes
        // again would hold the engine longer than the card waits.
        let state = &mut loaded.memory.data_mut(&mut self.store)[at..end];
        let told = match kept {
            Some(bytes) => {
                state.copy_from_slice(&bytes);
                loaded.kept.clone()
            }
            None => {
                state[..have.clamp(at, end) - at].fill(0);
                None
            }
        };
        loaded.next_state = loaded.next_state.max(end);
        self.states.insert(node.to_string(), (kind, at));
        // The module is told that the state is another's, so that what it
        // does once for a node it does again.
        if let Some(kept) = told {
            let seconds = self.loaded[kind].seconds;
            self.allow(seconds);
            kept.call(&mut self.store, at as i32)
                .map_err(|e| format!("node '{node}': its kind's oj_kept failed: {e}"))?;
        }
        Ok(at)
    }
    /// Current byte offset of `node`'s state in this store, if present.
    pub(crate) fn state_offset(&self, node: &str) -> Option<usize> {
        self.states.get(node).map(|&(_, at)| at)
    }

    /// Read a node's raw state bytes, if present in this store.
    pub(crate) fn read_state_bytes(&self, node: &str) -> Option<(Arc<Source>, Vec<u8>)> {
        let &(k, at) = self.states.get(node)?;
        let loaded = &self.loaded[k];
        let bytes = loaded.memory.data(&self.store)[at..at + loaded.state_bytes].to_vec();
        Some((loaded.from.clone(), bytes))
    }

    /// Remove a node's state entry from this store and return its state slot
    /// to the kind's free list (used when migrating ownership to another store).
    pub(crate) fn remove_state(&mut self, node: &str) {
        if let Some((k, at)) = self.states.remove(node) {
            let loaded = &mut self.loaded[k];
            let range = at..at + loaded.state_bytes;
            loaded.memory.data_mut(&mut self.store)[range].fill(0);
            loaded.free.push(at);
        }
    }

    /// Copy `bytes` into `node`'s state (creating it first if needed) when its
    /// size matches, and notify `oj_kept` if the module exports it.
    pub(crate) fn write_state_bytes(
        &mut self,
        node: &str,
        kind: usize,
        bytes: &[u8],
    ) -> Result<usize, String> {
        let at = self.state_for(node, kind)?;
        let loaded = &self.loaded[kind];
        if bytes.len() == loaded.state_bytes {
            loaded.memory.data_mut(&mut self.store)[at..at + loaded.state_bytes]
                .copy_from_slice(bytes);
            if let Some(kept) = loaded.kept.clone() {
                let seconds = loaded.seconds;
                self.allow(seconds);
                kept.call(&mut self.store, at as i32)
                    .map_err(|e| format!("node '{node}': its kind's oj_kept failed: {e}"))?;
            }
        }
        Ok(at)
    }

    /// Run one node of a loaded kind: lay out its inputs, call it, and check
    /// and publish what it wrote. The outputs of a `fresh` run start clean.
    /// When it fails it says why, and has published nothing it may not. In
    /// a `hurry`, as where the sound waits for it, a large blob it reads is
    /// copied over several runs and is empty until then.
    pub fn run(
        &mut self,
        (k, state): (usize, usize),
        (fresh, hurry): (bool, bool),
        step: &Step,
        io: &mut Io<'_>,
    ) -> Result<(), String> {
        oj_wire::tiny::as_zero(|| self.run_in_as_zero((k, state), (fresh, hurry), step, io))
    }

    /// Same as [`Wasm::run`], assuming the caller has already entered
    /// [`oj_wire::tiny::as_zero`] for the enclosing batch of WASM calls.
    pub(crate) fn run_in_as_zero(
        &mut self,
        (k, state): (usize, usize),
        (fresh, hurry): (bool, bool),
        step: &Step,
        io: &mut Io<'_>,
    ) -> Result<(), String> {
        let loaded = &mut self.loaded[k];
        self.store.data_mut().memory = loaded.room;
        // Blobs go after the last node state, and stay there while
        // something reads them. The kind writes its own after them.
        let arena = loaded.next_state.next_multiple_of(16);
        loaded.placed.end = arena;
        if loaded.layout.has_blobs {
            let blobs = step
                .ins
                .iter()
                .filter(|i| matches!(i.slot, Slot::Blob(_)))
                .map(|i| io.blob(i));
            // What it makes lies over what it read, so it reads it whole.
            let hurry = hurry && !loaded.layout.publishes_blobs;
            if loaded.layout.publishes_blobs {
                loaded.shelf.clear();
            }
            // Room below them for the states of nodes put in later.
            let spare = match loaded.layout.publishes_blobs {
                true => 0,
                false => MORE_NODES * loaded.state_bytes,
            };
            let mut grown = false;
            // Blobs kept for other nodes may leave no room to grow into:
            // then this run's blobs are placed again, alone.
            for compact in [false, true] {
                if compact {
                    loaded.shelf.clear();
                }
                let have = loaded.memory.data_size(&self.store);
                let (room, placed) = (loaded.room, &mut loaded.placed);
                let fits = (loaded.shelf).place(arena, spare, blobs.clone(), room, hurry, placed);
                let pages = loaded.placed.end.saturating_sub(have).div_ceil(PAGE) as u64;
                grown = fits && (pages == 0 || loaded.memory.grow(&mut self.store, pages).is_ok());
                if grown || !fits {
                    break;
                }
            }
            if !grown {
                loaded.shelf.clear();
                let reason = format!(
                    "it was given more than the {} MiB its kind may use",
                    loaded.mebibytes
                );
                return Err(reason);
            }
        } else {
            loaded.placed.at.clear();
            loaded.placed.copy.clear();
        }
        let loaded = &self.loaded[k];
        let data = loaded.memory.data_mut(&mut self.store);
        loaded.layout.clear_outputs(step, io, data, 0, fresh);
        loaded.placed.copy_into(data);
        loaded
            .layout
            .write_inputs(step, io, data, 0, &loaded.placed);
        self.store.data_mut().refused = false;
        let seconds = loaded.seconds;
        self.allow(seconds);
        let loaded = &self.loaded[k];
        let call = (
            state as i32,
            loaded.layout.table as i32,
            io.frames as i32,
            io.sample_rate,
        );
        let ran = loaded.process.call(&mut self.store, call);
        if let Err(trap) = ran {
            let trapped = trap.downcast_ref::<wasmtime::Trap>();
            self.overran = matches!(trapped, Some(wasmtime::Trap::Interrupt));
            let reason = match trapped {
                Some(wasmtime::Trap::Interrupt) => format!(
                    "it ran for longer than the {} s one run may take",
                    loaded.seconds
                ),
                _ if self.store.data().refused => format!(
                    "it needs more than the {} MiB its kind may use",
                    loaded.mebibytes
                ),
                _ => {
                    let reason = trap.to_string();
                    let reason = reason.lines().next().unwrap_or("trap");
                    format!("its kind failed ({reason})")
                }
            };
            // A kind that failed may have written over the blobs it holds.
            self.loaded[k].shelf.clear();
            return Err(reason);
        }
        // Every number a kind produces is checked before anything else sees it.
        let data = loaded.memory.data(&self.store);
        let bytes = |start: usize, len: usize| data.get(start..start.checked_add(len)?);
        // Nothing of a call is published unless all of it fits: an output
        // that holds its value on failure holds the last good one.
        let fits = !loaded.layout.publishes_blobs || loaded.layout.fits(step, data, 0, &bytes);
        let read = fits.then(|| loaded.layout.read_outputs(step, io, data, 0, fresh, &bytes));
        let lost = match read {
            Some(read) if !read.outside => read.lost,
            _ => {
                return Err(
                    "it published a text, picture or bytes that do not fit what it said".into(),
                );
            }
        };
        if (!lost && self.loaded[k].lost.is_empty())
            || self.lost(k, state, lost, io.frames) as f32 <= LOST_AFTER * io.sample_rate
        {
            return Ok(());
        }
        // What broke it is in its state.
        self.loaded[k].lost.retain(|(at, _)| *at != state);
        self.clear(k, state);
        self.overran = false;
        Err("its sound broke: it gave no numbers any more".into())
    }

    /// For how many frames on end the sound of the node with this state has
    /// held no numbers, with the block it just made.
    fn lost(&mut self, k: usize, state: usize, lost: bool, frames: usize) -> usize {
        let all = &mut self.loaded[k].lost;
        let had = all.iter().position(|(at, _)| *at == state);
        match (had, lost) {
            (Some(i), true) => {
                all[i].1 += frames;
                all[i].1
            }
            (Some(i), false) => {
                all.swap_remove(i);
                0
            }
            (None, true) => {
                all.push((state, frames));
                frames
            }
            (None, false) => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kinds::Library;

    #[test]
    fn only_a_run_that_kept_running_is_stopped_when_its_time_is_up() {
        let mut limits = Limits {
            memory: 0,
            refused: false,
            spent: None,
        };
        let mut up = |ms| {
            let up = time_up(&mut limits, Some(Duration::from_millis(ms)));
            !matches!(up, UpdateDeadline::Continue(_))
        };
        // Its time is up, and the processor was someone else's meanwhile.
        assert!(!up(70));
        assert!(!up(71));
        assert!(!up(89));
        // It has run on for as long as it is let.
        assert!(up(90));
        // Where the system does not say, the clock on the wall counts.
        limits.spent = None;
        assert!(matches!(
            time_up(&mut limits, None),
            UpdateDeadline::Interrupt
        ));
    }

    #[test]
    fn a_node_starts_from_nothing_where_another_was() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let watched = Watched::new().unwrap();
        let mut wasm = Wasm::new(&watched, 64);
        let (bytes, _) = library.wasm("audio.delay").unwrap();
        let source = Source {
            kind: "audio.delay".into(),
            module: Module::new(&watched.engine, &*bytes).unwrap(),
            spec: library.kinds["audio.delay"].spec.clone(),
            identity: [0; 32],
            written: false,
        };
        wasm.add(Arc::new(source), PATIENCE).unwrap();
        let bytes = wasm.loaded[0].state_bytes;
        let held = |wasm: &Wasm, at: usize| {
            let data = wasm.loaded[0].memory.data(&wasm.store);
            data[at..at + bytes].iter().any(|b| *b != 0)
        };
        let first = wasm.state_for("a", 0).unwrap();
        assert!(!held(&wasm, first));
        // All of its memory is used: the state, and texts past it.
        let memory = wasm.loaded[0].memory;
        memory.data_mut(&mut wasm.store)[first..].fill(7);
        // One past it, partly in memory that was there, starts from nothing.
        let second = wasm.state_for("b", 0).unwrap();
        assert!(second >= first + bytes);
        assert!(!held(&wasm, second));
        // And one in the place of a node that is gone.
        wasm.loaded[0].free.push(first);
        assert_eq!(wasm.state_for("c", 0).unwrap(), first);
        assert!(!held(&wasm, first));
    }

    #[test]
    fn a_workers_time_limit_overrides_the_ten_minute_default() {
        let manifest = "kind test.long\nclock job\nworker ./work\n";
        let job = oj_core::parse_kind(manifest).unwrap();
        let default = Duration::from_secs_f32(job_seconds(&job, None));
        assert_eq!(default, Duration::from_secs(600));
        for limit in ["6h", "360m", "21600"] {
            let spec = oj_core::parse_kind(&format!("{manifest}limit time {limit}")).unwrap();
            let patience = Duration::from_secs_f32(job_seconds(&spec, None));
            assert_eq!(patience, Duration::from_secs(21_600));
            assert_eq!(job_seconds(&spec, Some("0.25")), 0.25);
        }
    }
}
