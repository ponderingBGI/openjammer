//! Wave-parallel WebAssembly execution across CPU cores for native `oj`.
//!
//! When a patch has wide independent audio-clock waves (for example 100–1,000
//! simultaneous instruments or effects at the same DAG depth), [`Pool`] runs
//! each wave across a small persistent pool of worker threads with:
//!
//! - Zero `unsafe` code (`#![forbid(unsafe_code)]`)
//! - Zero heap allocations on healthy audio blocks (every buffer and copy plan
//!   is allocated once in [`Pool::prepare`])
//! - One [`oj_wire::tiny::as_zero`] FTZ/DAZ guard per worker per wave instead
//!   of one per node call
//! - Bit-for-bit identical output to sequential execution.

use crate::wasm::{Wasm, Watched};
use oj_core::{Blob, Event, Input, Io, Program, Slot, Step, EVENTS_PER_BLOCK, NO_EVENTS, SILENCE};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

/// Minimum independent pure-WASM steps in one wave to dispatch across workers.
const MIN_WAVE_STEPS: usize = 96;

/// Maximum total execution threads (main thread + workers).
const MAX_THREADS: usize = 8;

/// Brief spin count before the main thread parks on its condvar.
/// Keep very small so `PAUSE` (~140 cycles on modern x86) never wastes CPU
/// under contention.
const JOIN_SPIN: u32 = 32;

/// One pre-mapped input copy from the engine's `Io` into a shard's local buffer.
#[derive(Clone, Copy)]
enum CopyIn {
    Stream {
        src_buf: u32,
        dst_buf: u32,
        channels: u8,
    },
    Value {
        src: u32,
        dst: u32,
    },
    Colour {
        src: u32,
        dst: u32,
    },
    Event {
        src: u32,
        dst: u32,
    },
}

/// One pre-mapped output copy from a shard's local buffer back to the engine's `Io`.
#[derive(Clone, Copy)]
enum CopyOut {
    Stream {
        src_buf: u32,
        dst_buf: u32,
        channels: u8,
    },
    Value {
        src: u32,
        dst: u32,
    },
    Colour {
        src: u32,
        dst: u32,
    },
    Event {
        src: u32,
        dst: u32,
    },
}

/// Pre-allocated local `Io` backing storage for one shard of one wave.
struct StageBuf {
    block: usize,
    streams: Vec<f32>,
    dirty: Vec<bool>,
    values: Vec<f32>,
    events: Vec<Event>,
    counts: Vec<u32>,
    blobs: Vec<Blob>,
}

impl StageBuf {
    fn new(block: usize, num_streams: usize, num_values: usize, num_events: usize) -> StageBuf {
        let streams_count = num_streams.max(1);
        StageBuf {
            block,
            // Slot 0 is SILENCE (all zeros).
            streams: vec![0.0; streams_count * block],
            dirty: vec![false; streams_count],
            values: vec![0.0; num_values],
            // List 0 is NO_EVENTS (empty).
            events: vec![Event::default(); num_events.max(1) * EVENTS_PER_BLOCK],
            counts: vec![0; num_events.max(1)],
            blobs: Vec::new(),
        }
    }

    fn copy_inputs(&mut self, copies: &[CopyIn], io: &Io<'_>) {
        let frames = io.frames.min(self.block);
        self.counts.fill(0);
        for &copy in copies {
            match copy {
                CopyIn::Stream {
                    src_buf,
                    dst_buf,
                    channels,
                } => {
                    for ch in 0..channels as usize {
                        let dst_idx = dst_buf as usize + ch;
                        if io.is_raw_stream_silent(src_buf, ch) {
                            if self.dirty[dst_idx] {
                                let start = dst_idx * self.block;
                                self.streams[start..start + self.block].fill(0.0);
                                self.dirty[dst_idx] = false;
                            }
                            continue;
                        }
                        let src = io.raw_stream(src_buf, ch);
                        let n = src.len().min(frames);
                        let start = dst_idx * self.block;
                        self.streams[start..start + n].copy_from_slice(&src[..n]);
                        self.dirty[dst_idx] = true;
                    }
                }
                CopyIn::Value { src, dst } => {
                    self.values[dst as usize] = io.held(Slot::Value(src));
                }
                CopyIn::Colour { src, dst } => {
                    let c = io.raw_colour(Slot::Colour(src));
                    let d = dst as usize;
                    self.values[d..d + 4].copy_from_slice(&c);
                }
                CopyIn::Event { src, dst } => {
                    let evs = io.raw_events(src);
                    let n = evs.len().min(EVENTS_PER_BLOCK);
                    let start = dst as usize * EVENTS_PER_BLOCK;
                    self.events[start..start + n].copy_from_slice(&evs[..n]);
                    self.counts[dst as usize] = n as u32;
                }
            }
        }
    }

    fn copy_outputs(&self, copies: &[CopyOut], io: &mut Io<'_>) {
        let frames = io.frames.min(self.block);
        for &copy in copies {
            match copy {
                CopyOut::Stream {
                    src_buf,
                    dst_buf,
                    channels,
                } => {
                    for ch in 0..channels as usize {
                        let src_idx = src_buf as usize + ch;
                        if !self.dirty[src_idx] {
                            io.silence_raw_stream(dst_buf, ch);
                            continue;
                        }
                        let start = src_idx * self.block;
                        let dst = io.raw_stream_mut(dst_buf, ch);
                        let n = dst.len().min(frames);
                        dst[..n].copy_from_slice(&self.streams[start..start + n]);
                    }
                }
                CopyOut::Value { src, dst } => {
                    io.set_value(Slot::Value(dst), self.values[src as usize]);
                }
                CopyOut::Colour { src, dst } => {
                    let s = src as usize;
                    io.set_colour(
                        Slot::Colour(dst),
                        [
                            self.values[s],
                            self.values[s + 1],
                            self.values[s + 2],
                            self.values[s + 3],
                        ],
                    );
                }
                CopyOut::Event { src, dst } => {
                    let count = self.counts[src as usize] as usize;
                    let start = src as usize * EVENTS_PER_BLOCK;
                    io.copy_events(dst, &self.events[start..start + count]);
                }
            }
        }
    }
}

/// One prepared task inside a shard.
struct ShardTask {
    /// Node index in `Program::nodes` (for error reporting / silencing).
    node: u32,
    /// Loaded kind index inside the owning `Wasm`.
    kind: usize,
    /// State byte offset inside that `Wasm`'s kind memory.
    state: usize,
    /// Copy of the `Step` with local slot indices pointing into `StageBuf`.
    step: Step,
}

/// One shard's work for a single wave.
struct ShardWave {
    tasks: Vec<ShardTask>,
    copy_in: Vec<CopyIn>,
    copy_out: Vec<CopyOut>,
    buf: StageBuf,
    failed: Vec<(u32, String)>,
}

impl ShardWave {
    fn execute(&mut self, wasm: &mut Wasm, frames: usize, sample_rate: f32, hurry: bool) {
        self.failed.clear();
        if self.tasks.is_empty() {
            return;
        }
        let buf = &mut self.buf;
        let mut io = Io::new(
            frames,
            sample_rate,
            buf.block,
            &mut buf.streams,
            &mut buf.dirty,
            &mut buf.values,
            &mut buf.events,
            &mut buf.counts,
            &mut buf.blobs,
        );
        oj_wire::tiny::as_zero(|| {
            for task in &self.tasks {
                if let Err(reason) = wasm.run_in_as_zero(
                    (task.kind, task.state),
                    (false, hurry),
                    &task.step,
                    &mut io,
                ) {
                    for (p, &out) in task.step.outs.iter().enumerate() {
                        if matches!(out, Slot::Stream(_)) {
                            for ch in 0..task.step.channels[p] as usize {
                                io.channel_out(&task.step, p, ch).fill(0.0);
                            }
                        }
                    }
                    self.failed.push((task.node, reason));
                }
            }
        });
    }
}

/// State owned exclusively by one background worker thread (locked only while
/// the worker is `IDLE` or `DONE`, never contended during execution).
struct WorkerState {
    wasm: Wasm,
    waves: Vec<ShardWave>,
    active_wave: usize,
    frames: usize,
    sample_rate: f32,
    hurry: bool,
}

/// Shared single-condvar barrier for all background workers of a [`Pool`]:
/// one `notify_all()` wakes all workers simultaneously, and only the last
/// worker to finish (`remaining.fetch_sub(1) == 1`) signals `done_cv`.
struct SharedBarrier {
    req_gen: std::sync::atomic::AtomicU64,
    remaining: std::sync::atomic::AtomicUsize,
    stop: AtomicBool,
    req_lock: Mutex<u64>,
    req_cv: Condvar,
    done_waiting: AtomicBool,
    done_lock: Mutex<bool>,
    done_cv: Condvar,
}

impl SharedBarrier {
    fn new() -> SharedBarrier {
        SharedBarrier {
            req_gen: std::sync::atomic::AtomicU64::new(0),
            remaining: std::sync::atomic::AtomicUsize::new(0),
            stop: AtomicBool::new(false),
            req_lock: Mutex::new(0),
            req_cv: Condvar::new(),
            done_waiting: AtomicBool::new(false),
            done_lock: Mutex::new(false),
            done_cv: Condvar::new(),
        }
    }

    fn dispatch(&self, gen_id: u64, count: usize) {
        self.remaining.store(count, Ordering::SeqCst);
        self.req_gen.store(gen_id, Ordering::SeqCst);
        let mut guard = self.req_lock.lock().unwrap_or_else(|e| e.into_inner());
        *guard = gen_id;
        self.req_cv.notify_all();
    }

    fn wait_all(&self) {
        for _ in 0..JOIN_SPIN {
            if self.remaining.load(Ordering::Acquire) == 0 {
                return;
            }
            std::hint::spin_loop();
        }
        self.done_waiting.store(true, Ordering::SeqCst);
        if self.remaining.load(Ordering::SeqCst) == 0 {
            self.done_waiting.store(false, Ordering::Relaxed);
            return;
        }
        let mut guard = self.done_lock.lock().unwrap_or_else(|e| e.into_inner());
        while self.remaining.load(Ordering::Acquire) != 0 {
            guard = self.done_cv.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
        *guard = false;
        self.done_waiting.store(false, Ordering::Relaxed);
    }

    fn worker_done(&self) {
        if self.remaining.fetch_sub(1, Ordering::SeqCst) == 1
            && self.done_waiting.load(Ordering::SeqCst)
        {
            let mut guard = self.done_lock.lock().unwrap_or_else(|e| e.into_inner());
            *guard = true;
            self.done_cv.notify_one();
        }
    }

    fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let mut guard = self.req_lock.lock().unwrap_or_else(|e| e.into_inner());
        *guard = guard.wrapping_add(1);
        self.req_cv.notify_all();
    }
}

struct Worker {
    inner: Arc<Mutex<WorkerState>>,
    handle: Option<JoinHandle<()>>,
}

impl Worker {
    fn spawn(
        barrier: &Arc<SharedBarrier>,
        watched: &Watched,
        max_block: usize,
        id: usize,
    ) -> Option<Worker> {
        let inner = Arc::new(Mutex::new(WorkerState {
            wasm: Wasm::new(watched, max_block),
            waves: Vec::new(),
            active_wave: 0,
            frames: 0,
            sample_rate: 48_000.0,
            hurry: false,
        }));
        let worker_inner = inner.clone();
        let worker_barrier = barrier.clone();
        let handle = thread::Builder::new()
            .name(format!("oj-audio-{id}"))
            .spawn(move || worker_loop(worker_barrier, worker_inner))
            .ok()?;
        Some(Worker {
            inner,
            handle: Some(handle),
        })
    }
}

fn worker_loop(barrier: Arc<SharedBarrier>, inner: Arc<Mutex<WorkerState>>) {
    let mut seen: u64 = 0;
    loop {
        let mut next = barrier.req_gen.load(Ordering::Acquire);
        if next == seen {
            let mut guard = barrier.req_lock.lock().unwrap_or_else(|e| e.into_inner());
            while barrier.req_gen.load(Ordering::Acquire) == seen
                && !barrier.stop.load(Ordering::Acquire)
            {
                guard = barrier
                    .req_cv
                    .wait(guard)
                    .unwrap_or_else(|e| e.into_inner());
            }
            next = barrier.req_gen.load(Ordering::Acquire);
        }
        if barrier.stop.load(Ordering::Acquire) {
            return;
        }
        {
            let mut st = inner.lock().unwrap_or_else(|e| e.into_inner());
            let wave_idx = st.active_wave;
            let frames = st.frames;
            let sample_rate = st.sample_rate;
            let hurry = st.hurry;
            let WorkerState { wasm, waves, .. } = &mut *st;
            if let Some(shard) = waves.get_mut(wave_idx) {
                shard.execute(wasm, frames, sample_rate, hurry);
            }
        }
        seen = next;
        barrier.worker_done();
    }
}

/// Lookup status for a wave starting at `steps[0]`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WaveStatus {
    /// No active prepared wave starts here.
    None,
    /// A prepared wave starts here and fits within `steps.len()`.
    Ready(usize, usize),
    /// A prepared wave starts here, but `steps` was truncated (e.g. a dynamic
    /// tap/watch landed inside the wave); caller must reclaim worker states
    /// before falling back to sequential execution.
    Truncated(usize),
}

/// Metadata for one prepared parallel wave.
struct WaveMeta {
    /// First step's `node` id (used to match `steps[0].node` in O(1)).
    first_node: u32,
    /// Number of consecutive steps in `program.steps` covered by this wave.
    len: usize,
    /// Whether this wave is still valid (cleared if a node in it fails or is reclaimed).
    valid: bool,
    /// All `(node_id, node_name)` entries owned by background workers in this wave.
    worker_nodes: Vec<(u32, String)>,
    /// `(step_offset, input_index)` pairs that were unwired `Slot::Stream(SILENCE)`
    /// when prepared, so `Player::pour` (`Engine::seat`) replacing a slot with a
    /// poured stream buffer invalidates the wave and reclaims cleanly.
    unwired_streams: Vec<(usize, usize)>,
    /// Shard 0 (runs on the main thread concurrently with background workers).
    main: ShardWave,
}

/// Persistent worker pool and precomputed wave schedules for one [`crate::Sandbox`].
pub(crate) struct Pool {
    enabled: bool,
    threads: usize,
    max_block: usize,
    barrier: Arc<SharedBarrier>,
    workers: Vec<Worker>,
    /// Sticky shard assignment per node id (`0` = main `Wasm`, `1..threads` = worker `w - 1`).
    owner: HashMap<String, usize>,
    next_shard: usize,
    /// Map from `first_node` to index in `waves` for O(1) lookup in `run_wave`.
    wave_by_first_node: Vec<Option<usize>>,
    /// Map from worker-owned `node` id to its prepared wave index, so any
    /// direct sequential `run_step` (e.g. a tap on step 0 or 1 bypassing
    /// `run_wave`) reclaims worker state in O(1) before running on `main_wasm`.
    worker_wave_of_node: Vec<Option<usize>>,
    waves: Vec<WaveMeta>,
    /// Pre-allocated scratch buffer for reporting failed nodes back to `Sandbox`.
    failures: Vec<(u32, String)>,
    /// Monotonic wave dispatch generation counter.
    gen_id: u64,
}

impl Drop for Pool {
    fn drop(&mut self) {
        if !self.workers.is_empty() {
            self.barrier.shutdown();
            for worker in &mut self.workers {
                if let Some(handle) = worker.handle.take() {
                    let _ = handle.join();
                }
            }
        }
    }
}

impl Pool {
    pub(crate) fn new(max_block: usize) -> Pool {
        let env_enabled = std::env::var("OJ_PARALLEL")
            .ok()
            .is_none_or(|v| v != "0" && v != "false");
        let cpus = thread::available_parallelism().map_or(1, |n| n.get());
        let threads = if env_enabled {
            cpus.min(MAX_THREADS)
        } else {
            1
        };
        Pool {
            enabled: env_enabled && threads >= 2,
            threads,
            max_block,
            barrier: Arc::new(SharedBarrier::new()),
            workers: Vec::new(),
            owner: HashMap::new(),
            next_shard: 0,
            wave_by_first_node: Vec::new(),
            worker_wave_of_node: Vec::new(),
            waves: Vec::new(),
            failures: Vec::new(),
            gen_id: 0,
        }
    }

    pub(crate) fn set_enabled(&mut self, enabled: bool, main_wasm: &mut Wasm) {
        let cpus = thread::available_parallelism().map_or(1, |n| n.get());
        self.threads = if enabled { cpus.min(MAX_THREADS) } else { 1 };
        self.enabled = enabled && self.threads >= 2;
        if !self.enabled {
            self.reclaim_all_to_main(main_wasm);
        }
    }

    /// Reclaim every worker-owned node's live state back into `main_wasm` and
    /// clear all prepared waves.
    pub(crate) fn reclaim_all_to_main(&mut self, main_wasm: &mut Wasm) {
        self.clear_waves();
        let owned: Vec<(String, usize)> = self
            .owner
            .iter()
            .filter(|(_, shard)| **shard > 0)
            .map(|(node, shard)| (node.clone(), *shard))
            .collect();
        for (node, shard) in owned {
            let migrated = self.workers.get(shard - 1).and_then(|worker| {
                let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
                let state = inner.wasm.read_state_bytes(&node);
                inner.wasm.remove_state(&node);
                state
            });
            if let Some((src, bytes)) = migrated
                && let Some(main_k) = main_wasm.of(&src.kind)
                && main_wasm.loaded[main_k].from.identity == src.identity
            {
                let _ = main_wasm.write_state_bytes(&node, main_k, &bytes);
            }
            self.owner.remove(&node);
        }
    }

    /// Reclaim every worker-owned node in `wave_idx` back into `main_wasm`,
    /// invalidate that wave, and return `(node_id, new_main_state_offset)` pairs
    /// so the caller can refresh `Plan::state` before sequential fallback.
    pub(crate) fn reclaim_wave_to_main(
        &mut self,
        wave_idx: usize,
        main_wasm: &mut Wasm,
    ) -> Vec<(u32, usize)> {
        let mut updated = Vec::new();
        let Some(wave) = self.waves.get_mut(wave_idx) else {
            return updated;
        };
        wave.valid = false;
        let nodes = std::mem::take(&mut wave.worker_nodes);
        for (node_id, node_name) in nodes {
            let Some(&shard) = self.owner.get(&node_name) else {
                continue;
            };
            if shard == 0 {
                continue;
            }
            let migrated = self.workers.get(shard - 1).and_then(|worker| {
                let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
                let state = inner.wasm.read_state_bytes(&node_name);
                inner.wasm.remove_state(&node_name);
                state
            });
            if let Some((src, bytes)) = migrated
                && let Some(main_k) = main_wasm.of(&src.kind)
                && main_wasm.loaded[main_k].from.identity == src.identity
                && let Ok(at) = main_wasm.write_state_bytes(&node_name, main_k, &bytes)
            {
                updated.push((node_id, at));
            }
            if let Some(entry) = self.worker_wave_of_node.get_mut(node_id as usize) {
                *entry = None;
            }
            self.owner.remove(&node_name);
        }
        updated
    }

    /// If `node` currently lives on a background worker shard, return its wave index.
    #[inline]
    pub(crate) fn worker_wave(&self, node: u32) -> Option<usize> {
        self.worker_wave_of_node
            .get(node as usize)
            .copied()
            .flatten()
    }

    pub(crate) fn is_active(&self) -> bool {
        self.enabled && !self.waves.is_empty()
    }

    fn clear_waves(&mut self) {
        self.waves.clear();
        self.wave_by_first_node.clear();
        self.worker_wave_of_node.clear();
        for worker in &self.workers {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.waves.clear();
        }
    }

    pub(crate) fn forget(&mut self, node: &str) {
        if let Some(&shard) = self.owner.get(node)
            && shard > 0
            && let Some(worker) = self.workers.get(shard - 1)
        {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.wasm.forget(node);
        }
    }

    pub(crate) fn rename(&mut self, from: &str, to: &str) {
        if let Some(shard) = self.owner.remove(from) {
            self.owner.insert(to.to_string(), shard);
            if shard > 0
                && let Some(worker) = self.workers.get(shard - 1)
            {
                let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
                inner.wasm.rename(from, to);
            }
        }
    }

    pub(crate) fn keep(&mut self, here: &HashSet<&str>) {
        self.owner.retain(|node, _| here.contains(node.as_str()));
        for worker in &self.workers {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.wasm.keep(here);
        }
    }

    /// Move any node state held by background workers back into `main_wasm`
    /// when a node is no longer scheduled in a parallel wave, or discard its
    /// worker state and ownership when its new target is ineligible for waves.
    fn reclaim_to_main(
        &mut self,
        node: &str,
        main_kind: Option<usize>,
        main_wasm: &mut Wasm,
    ) -> Result<(), String> {
        let Some(&shard) = self.owner.get(node) else {
            return Ok(());
        };
        if shard == 0 {
            self.owner.remove(node);
            return Ok(());
        }
        let migrated = self.workers.get(shard - 1).and_then(|worker| {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            let state = inner.wasm.read_state_bytes(node);
            inner.wasm.remove_state(node);
            state
        });
        if let (Some(main_kind), Some((src, bytes))) = (main_kind, migrated) {
            let dest = &main_wasm.loaded[main_kind].from;
            if src.kind == dest.kind && src.identity == dest.identity {
                main_wasm.write_state_bytes(node, main_kind, &bytes)?;
            }
        }
        self.owner.remove(node);
        Ok(())
    }

    /// Reclaim every node across all clocks not in `in_any_wave`, and drop
    /// worker ownership for any other surviving `self.owner` entries whose
    /// new targets are ineligible (e.g. `audio.gain`, `audio.out`, jobs, plugins).
    fn reclaim_unassigned(
        &mut self,
        program: &Program,
        wasm_kind_of: &[Option<usize>],
        in_any_wave: Option<&HashSet<u32>>,
        main_wasm: &mut Wasm,
    ) -> Result<(), String> {
        for step in program.all_steps() {
            if in_any_wave.is_some_and(|set| set.contains(&step.node)) {
                continue;
            }
            let node = &program.nodes[step.node as usize];
            self.reclaim_to_main(node, wasm_kind_of[step.node as usize], main_wasm)?;
        }
        let wave_names: HashSet<&str> = in_any_wave
            .map(|set| {
                set.iter()
                    .filter_map(|&n| program.nodes.get(n as usize).map(String::as_str))
                    .collect()
            })
            .unwrap_or_default();
        let leftover: Vec<String> = self
            .owner
            .keys()
            .filter(|name| !wave_names.contains(name.as_str()))
            .cloned()
            .collect();
        for name in leftover {
            self.reclaim_to_main(&name, None, main_wasm)?;
        }
        Ok(())
    }

    /// Build wave plans for `program.steps` and ensure every worker has the
    /// required module instances and pre-allocated node states.
    ///
    /// Parallel waves use blocking worker synchronization and are therefore
    /// disabled in live real-time audio mode (`live == true`) so live audio
    /// callbacks take zero locks and never block on OS threads.
    pub(crate) fn prepare(
        &mut self,
        program: &Program,
        watched: &Watched,
        main_wasm: &mut Wasm,
        wasm_kind_of: &[Option<usize>],
        live: bool,
    ) -> Result<(), String> {
        self.clear_waves();
        self.wave_by_first_node = vec![None; program.nodes.len()];
        self.worker_wave_of_node = vec![None; program.nodes.len()];
        if live || !self.enabled || program.steps.len() < MIN_WAVE_STEPS {
            return self.reclaim_unassigned(program, wasm_kind_of, None, main_wasm);
        }

        // 1. Identify maximal independent pure-WASM waves.
        let is_eligible = |step: &Step| -> Option<usize> {
            let k = wasm_kind_of[step.node as usize]?;
            let loaded = &main_wasm.loaded[k];
            if loaded.layout.has_blobs || loaded.layout.publishes_blobs || loaded.has_sound() {
                return None;
            }
            if step.ins.iter().any(|i| matches!(i.slot, Slot::Blob(_)))
                || step.outs.iter().any(|o| matches!(o, Slot::Blob(_)))
            {
                return None;
            }
            Some(k)
        };

        let mut raw_waves: Vec<(usize, usize)> = Vec::new();
        let steps = &program.steps;
        let mut i = 0;
        while i < steps.len() {
            if is_eligible(&steps[i]).is_none() {
                i += 1;
                continue;
            }
            let start = i;
            let mut in_wave_nodes: HashSet<u32> = HashSet::new();
            let mut written_out_slots: HashSet<(u8, u32)> = HashSet::new();
            while i < steps.len() {
                let step = &steps[i];
                if is_eligible(step).is_none() {
                    break;
                }
                // Stop wave before any true data dependency on an earlier step in this wave.
                let depends_on_wave = step
                    .from
                    .iter()
                    .flatten()
                    .any(|n| in_wave_nodes.contains(n));
                if depends_on_wave {
                    break;
                }
                // Stop wave if any input offset reads a value slot written inside this wave.
                let offset_dep = step.ins.iter().any(|inp| {
                    inp.offset.is_some_and(|off| match off.slot {
                        Slot::Value(v) => written_out_slots.contains(&(1, v)),
                        _ => false,
                    })
                });
                if offset_dep {
                    break;
                }
                // Stop wave if any output slot collides with another step's output in this wave.
                let out_collision = step.outs.iter().enumerate().any(|(p, out)| match *out {
                    Slot::Stream(b) if b != SILENCE => (0..step.channels[p] as u32)
                        .any(|ch| written_out_slots.contains(&(0, b + ch))),
                    Slot::Value(v) => written_out_slots.contains(&(1, v)),
                    Slot::Colour(c) => (0..4).any(|k| written_out_slots.contains(&(1, c + k))),
                    Slot::Event(e) if e != NO_EVENTS => written_out_slots.contains(&(2, e)),
                    _ => false,
                });
                if out_collision {
                    break;
                }
                in_wave_nodes.insert(step.node);
                for (p, out) in step.outs.iter().enumerate() {
                    match *out {
                        Slot::Stream(b) if b != SILENCE => {
                            for ch in 0..step.channels[p] as u32 {
                                written_out_slots.insert((0, b + ch));
                            }
                        }
                        Slot::Value(v) => {
                            written_out_slots.insert((1, v));
                        }
                        Slot::Colour(c) => {
                            for k in 0..4 {
                                written_out_slots.insert((1, c + k));
                            }
                        }
                        Slot::Event(e) if e != NO_EVENTS => {
                            written_out_slots.insert((2, e));
                        }
                        _ => {}
                    }
                }
                i += 1;
            }
            if i - start >= MIN_WAVE_STEPS {
                raw_waves.push((start, i));
            }
        }

        if raw_waves.is_empty() {
            return self.reclaim_unassigned(program, wasm_kind_of, None, main_wasm);
        }

        // 2. Lazily spawn background worker threads (threads - 1).
        while self.workers.len() + 1 < self.threads {
            let id = self.workers.len() + 1;
            match Worker::spawn(&self.barrier, watched, self.max_block, id) {
                Some(worker) => self.workers.push(worker),
                None => break,
            }
        }
        if self.workers.is_empty() {
            return self.reclaim_unassigned(program, wasm_kind_of, None, main_wasm);
        }

        // Track which nodes are placed in any parallel wave so any node NOT in
        // a wave (on any clock, or whose new target is ineligible) releases its
        // worker state and ownership cleanly.
        let mut in_any_wave: HashSet<u32> = HashSet::new();
        for &(start, end) in &raw_waves {
            for step in &steps[start..end] {
                in_any_wave.insert(step.node);
            }
        }
        self.reclaim_unassigned(program, wasm_kind_of, Some(&in_any_wave), main_wasm)?;

        // 3. Build shard plans for each wave and provision worker Wasm instances/states.
        let num_shards = self.workers.len() + 1;
        let mut worker_waves: Vec<Vec<ShardWave>> = (0..self.workers.len())
            .map(|_| Vec::with_capacity(raw_waves.len()))
            .collect();

        for (wave_idx, &(start, end)) in raw_waves.iter().enumerate() {
            let mut per_shard: Vec<Vec<&Step>> = (0..num_shards).map(|_| Vec::new()).collect();
            for step in &steps[start..end] {
                let node_name = &program.nodes[step.node as usize];
                let shard = match self.owner.get(node_name).copied() {
                    Some(s) if s < num_shards => s,
                    _ => {
                        let s = self.next_shard % num_shards;
                        self.next_shard = self.next_shard.wrapping_add(1);
                        self.owner.insert(node_name.clone(), s);
                        s
                    }
                };
                per_shard[shard].push(step);
            }

            // Build shard 0 (main thread) and shards 1..num_shards (workers).
            let main_shard = build_shard_wave(
                &per_shard[0],
                program,
                wasm_kind_of,
                main_wasm,
                None,
                self.max_block,
            )?;

            for w in 0..self.workers.len() {
                let mut inner = self.workers[w]
                    .inner
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let shard_wave = build_shard_wave(
                    &per_shard[w + 1],
                    program,
                    wasm_kind_of,
                    main_wasm,
                    Some(&mut inner.wasm),
                    self.max_block,
                )?;
                worker_waves[w].push(shard_wave);
            }

            let mut worker_nodes = Vec::new();
            for shard_steps in &per_shard[1..] {
                for step in shard_steps {
                    self.worker_wave_of_node[step.node as usize] = Some(wave_idx);
                    worker_nodes.push((step.node, program.nodes[step.node as usize].clone()));
                }
            }
            let mut unwired_streams = Vec::new();
            for (rel, step) in steps[start..end].iter().enumerate() {
                for (inp_idx, inp) in step.ins.iter().enumerate() {
                    if inp.slot == Slot::Stream(SILENCE) {
                        unwired_streams.push((rel, inp_idx));
                    }
                }
            }
            let first_node = steps[start].node;
            self.wave_by_first_node[first_node as usize] = Some(wave_idx);
            self.waves.push(WaveMeta {
                first_node,
                len: end - start,
                valid: true,
                worker_nodes,
                unwired_streams,
                main: main_shard,
            });
        }

        for (w, waves) in worker_waves.into_iter().enumerate() {
            let mut inner = self.workers[w]
                .inner
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            inner.waves = waves;
        }
        Ok(())
    }

    /// Status of any prepared wave starting at `steps[0]`.
    #[inline]
    pub(crate) fn wave_status(&self, steps: &[Step]) -> WaveStatus {
        let Some(first) = steps.first() else {
            return WaveStatus::None;
        };
        let Some(&Some(wave_idx)) = self.wave_by_first_node.get(first.node as usize) else {
            return WaveStatus::None;
        };
        let wave = &self.waves[wave_idx];
        if !wave.valid || wave.first_node != first.node {
            return WaveStatus::None;
        }
        if wave.len > steps.len() {
            return WaveStatus::Truncated(wave_idx);
        }
        // If `Player::pour` (`Engine::seat`) replaced an unwired `SILENCE` slot
        // with a poured stream buffer after `prepare()`, reclaim and run sequentially.
        if wave
            .unwired_streams
            .iter()
            .any(|&(rel, inp_idx)| steps[rel].ins[inp_idx].slot != Slot::Stream(SILENCE))
        {
            return WaveStatus::Truncated(wave_idx);
        }
        WaveStatus::Ready(wave_idx, wave.len)
    }

    /// Execute the wave starting at `steps[0]` if one is prepared and fits
    /// within `steps.len()`. Returns `(steps_completed, failures)` where
    /// `steps_completed == 0` signals the caller to fall back to sequential execution.
    pub(crate) fn run_wave(
        &mut self,
        steps: &[Step],
        io: &mut Io<'_>,
        main_wasm: &mut Wasm,
        hurry: bool,
    ) -> (usize, &[(u32, String)]) {
        self.failures.clear();
        let Some(&Some(wave_idx)) = self.wave_by_first_node.get(steps[0].node as usize) else {
            return (0, &[]);
        };
        let wave = &mut self.waves[wave_idx];
        if !wave.valid || wave.len > steps.len() || wave.first_node != steps[0].node {
            return (0, &[]);
        }
        let len = wave.len;
        let frames = io.frames;
        let sample_rate = io.sample_rate;

        // 1. Stage inputs for background workers and wake all in one broadcast.
        self.gen_id = self.gen_id.wrapping_add(1).max(1);
        let gen_id = self.gen_id;
        for worker in &self.workers {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.active_wave = wave_idx;
            inner.frames = frames;
            inner.sample_rate = sample_rate;
            inner.hurry = hurry;
            if let Some(shard) = inner.waves.get_mut(wave_idx) {
                shard.buf.copy_inputs(&shard.copy_in, io);
            }
        }
        self.barrier.dispatch(gen_id, self.workers.len());

        // 2. Stage and execute shard 0 concurrently on the main thread.
        wave.main.buf.copy_inputs(&wave.main.copy_in, io);
        wave.main.execute(main_wasm, frames, sample_rate, hurry);
        wave.main.buf.copy_outputs(&wave.main.copy_out, io);
        if !wave.main.failed.is_empty() {
            self.failures.append(&mut wave.main.failed);
        }

        // 3. Join all background workers once and commit their outputs to `io`.
        self.barrier.wait_all();
        for worker in &self.workers {
            let mut inner = worker.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(shard) = inner.waves.get_mut(wave_idx) {
                shard.buf.copy_outputs(&shard.copy_out, io);
                if !shard.failed.is_empty() {
                    self.failures.append(&mut shard.failed);
                }
            }
        }

        if !self.failures.is_empty() {
            self.waves[wave_idx].valid = false;
        }
        (len, &self.failures)
    }
}

/// Remap a shard's steps into compact local `StageBuf` slots and ensure its
/// `Wasm` store holds every needed module instance and node state.
fn build_shard_wave(
    shard_steps: &[&Step],
    program: &Program,
    wasm_kind_of: &[Option<usize>],
    main_wasm: &mut Wasm,
    mut worker_wasm: Option<&mut Wasm>,
    max_block: usize,
) -> Result<ShardWave, String> {
    let mut next_stream: u32 = 1; // 0 is SILENCE
    let mut next_value: u32 = 0;
    let mut next_event: u32 = 1; // 0 is NO_EVENTS

    let mut in_streams: HashMap<(u32, u8), u32> = HashMap::new();
    let mut in_values: HashMap<u32, u32> = HashMap::new();
    let mut in_colours: HashMap<u32, u32> = HashMap::new();
    let mut in_events: HashMap<u32, u32> = HashMap::new();

    let mut copy_in: Vec<CopyIn> = Vec::new();
    let mut copy_out: Vec<CopyOut> = Vec::new();
    let mut tasks: Vec<ShardTask> = Vec::with_capacity(shard_steps.len());

    for &step in shard_steps {
        let main_k = wasm_kind_of[step.node as usize].expect("eligible step has wasm kind");
        let node_name = &program.nodes[step.node as usize];
        let (target_k, state) = match worker_wasm.as_deref_mut() {
            None => {
                let state = main_wasm.state_for(node_name, main_k)?;
                (main_k, state)
            }
            Some(worker) => {
                let from = main_wasm.loaded[main_k].from.clone();
                let seconds = main_wasm.loaded[main_k].seconds;
                let wk = match worker.of(&from.kind) {
                    Some(k) if worker.loaded[k].from.identity == from.identity => k,
                    _ => worker.add(from.clone(), seconds)?,
                };
                // If main_wasm holds live state for this node and worker doesn't yet,
                // migrate the raw state bytes across seamlessly.
                let state = if worker.read_state_bytes(node_name).is_none()
                    && let Some((src_from, bytes)) = main_wasm.read_state_bytes(node_name)
                    && src_from.kind == from.kind
                    && src_from.identity == from.identity
                {
                    let at = worker.write_state_bytes(node_name, wk, &bytes)?;
                    main_wasm.remove_state(node_name);
                    at
                } else {
                    worker.state_for(node_name, wk)?
                };
                (wk, state)
            }
        };

        let mut local_ins: Vec<Input> = Vec::with_capacity(step.ins.len());
        for inp in &step.ins {
            let local_slot = match inp.slot {
                Slot::Stream(SILENCE) => Slot::Stream(SILENCE),
                Slot::Stream(b) => {
                    let ch = inp.channels.max(1);
                    let dst = *in_streams.entry((b, ch)).or_insert_with(|| {
                        let d = next_stream;
                        next_stream += ch as u32;
                        copy_in.push(CopyIn::Stream {
                            src_buf: b,
                            dst_buf: d,
                            channels: ch,
                        });
                        d
                    });
                    Slot::Stream(dst)
                }
                Slot::Value(v) => {
                    let dst = *in_values.entry(v).or_insert_with(|| {
                        let d = next_value;
                        next_value += 1;
                        copy_in.push(CopyIn::Value { src: v, dst: d });
                        d
                    });
                    Slot::Value(dst)
                }
                Slot::Colour(c) => {
                    let dst = *in_colours.entry(c).or_insert_with(|| {
                        let d = next_value;
                        next_value += 4;
                        copy_in.push(CopyIn::Colour { src: c, dst: d });
                        d
                    });
                    Slot::Colour(dst)
                }
                Slot::Event(NO_EVENTS) => Slot::Event(NO_EVENTS),
                Slot::Event(e) => {
                    let dst = *in_events.entry(e).or_insert_with(|| {
                        let d = next_event;
                        next_event += 1;
                        copy_in.push(CopyIn::Event { src: e, dst: d });
                        d
                    });
                    Slot::Event(dst)
                }
                Slot::Blob(_) => unreachable!("blob inputs excluded from parallel waves"),
            };
            let local_offset = inp.offset.map(|off| match off.slot {
                Slot::Value(v) => {
                    let dst = *in_values.entry(v).or_insert_with(|| {
                        let d = next_value;
                        next_value += 1;
                        copy_in.push(CopyIn::Value { src: v, dst: d });
                        d
                    });
                    off.with_slot(Slot::Value(dst))
                }
                _ => off,
            });
            local_ins.push(Input {
                slot: local_slot,
                offset: local_offset,
                ..*inp
            });
        }

        let mut local_outs: Vec<Slot> = Vec::with_capacity(step.outs.len());
        for (p, &out) in step.outs.iter().enumerate() {
            let local_slot = match out {
                Slot::Stream(SILENCE) => Slot::Stream(SILENCE),
                Slot::Stream(b) => {
                    let ch = step.channels[p].max(1);
                    let src = next_stream;
                    next_stream += ch as u32;
                    copy_out.push(CopyOut::Stream {
                        src_buf: src,
                        dst_buf: b,
                        channels: ch,
                    });
                    Slot::Stream(src)
                }
                Slot::Value(v) => {
                    let src = next_value;
                    next_value += 1;
                    // Seed with the engine's held output value so kinds that only
                    // write conditionally preserve their last value across blocks/swaps.
                    copy_in.push(CopyIn::Value { src: v, dst: src });
                    copy_out.push(CopyOut::Value { src, dst: v });
                    Slot::Value(src)
                }
                Slot::Colour(c) => {
                    let src = next_value;
                    next_value += 4;
                    copy_in.push(CopyIn::Colour { src: c, dst: src });
                    copy_out.push(CopyOut::Colour { src, dst: c });
                    Slot::Colour(src)
                }
                Slot::Event(NO_EVENTS) => Slot::Event(NO_EVENTS),
                Slot::Event(e) => {
                    let src = next_event;
                    next_event += 1;
                    copy_out.push(CopyOut::Event { src, dst: e });
                    Slot::Event(src)
                }
                Slot::Blob(_) => unreachable!("blob outputs excluded from parallel waves"),
            };
            local_outs.push(local_slot);
        }

        let local_step = Step {
            ins: local_ins,
            outs: local_outs,
            ..step.clone()
        };
        tasks.push(ShardTask {
            node: step.node,
            kind: target_k,
            state,
            step: local_step,
        });
    }

    let buf = StageBuf::new(
        max_block,
        next_stream as usize,
        next_value as usize,
        next_event as usize,
    );
    Ok(ShardWave {
        tasks,
        copy_in,
        copy_out,
        buf,
        failed: Vec::new(),
    })
}
