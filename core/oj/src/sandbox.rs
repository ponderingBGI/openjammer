//! Running kinds as sandboxed WebAssembly.
//!
//! One module instance per kind serves every node of that kind. The host owns
//! the instance's memory layout: a table of port pointers, one scratch buffer
//! per port, then node states. A stream port's buffer holds a block of samples,
//! a number port's holds one number, a colour port's holds four, an event
//! port's holds a count followed by the events, and a port for a text, a
//! picture or other bytes holds their address and length. The bytes lie
//! after the node states and are put there for a run unless the run before
//! left the same ones there. A kind imports nothing, so it can only read its
//! inputs and write its outputs. A kind that traps or runs too long is
//! silenced and reported, and the rest of the patch keeps running.

use crate::hash;
use crate::kinds::Library;
use oj_core::{
    Blob, Event, Failed, Flow, Io, KindSpec, Program, Runner, Slot, Step, EVENTS_PER_BLOCK,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use wasmtime::{Config, Engine, Instance, Memory, Module, Store, TypedFunc};

const PAGE: usize = 65536;
/// An event port's buffer starts with its count, padded so events are aligned.
const EVENT_HEAD: usize = 16;
/// Bytes of one event in a kind's memory: the frame and three words.
const EVENT_BYTES: usize = 16;
/// Bytes of a blob port's buffer: the address and the length of the blob.
const BLOB_HEAD: usize = 16;
/// The largest blob one output may publish.
pub const MAX_BLOB: usize = 1 << 28;
/// Bytes before a picture's pixels: width, height, format and a spare word.
pub const PICTURE_HEAD: usize = 16;
/// The one pixel format so far: 8-bit sRGB with straight alpha.
pub const RGBA8: u32 = 1;

/// Whether `bytes` are a picture a kind may be given: empty, or a header
/// whose size matches the pixels that follow.
pub fn picture_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.is_empty() {
        return Some((0, 0));
    }
    let word = |i: usize| Some(u32::from_le_bytes(bytes.get(i..i + 4)?.try_into().ok()?));
    let (width, height) = (word(0)?, word(4)?);
    let pixels = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)?;
    let after = bytes.len().checked_sub(PICTURE_HEAD)?;
    (word(8)? == RGBA8 && after == pixels).then_some((width, height))
}
/// Seconds one run of a node may take unless its kind says otherwise.
const PATIENCE: f32 = 0.1;
/// Seconds a job may take unless its kind says otherwise: ten minutes.
const JOB_PATIENCE: f32 = 600.0;
/// Mebibytes a kind may use for all its nodes unless it says otherwise.
const MEMORY: u32 = 256;

/// How long one run of a node of this kind may take, in seconds: its
/// `limit time`, else the host's. `OJ_JOB_SECONDS` overrides both for a job.
fn time_limit(spec: &KindSpec) -> f32 {
    let said = std::env::var("OJ_JOB_SECONDS").ok();
    let said = said
        .and_then(|s| s.parse::<f32>().ok())
        .filter(|s| *s > 0.0);
    match (spec.job, said) {
        (true, Some(seconds)) => seconds,
        (true, None) => spec.time_limit.unwrap_or(JOB_PATIENCE),
        (false, _) => spec.time_limit.unwrap_or(PATIENCE),
    }
}

/// What the sandbox holds its kinds to. Every growth of a kind's memory,
/// by the host or by the kind, is checked against the kind in turn.
struct Limits {
    /// Bytes the memory of the kind in turn may reach.
    memory: usize,
    /// Whether a growth was refused since this was last cleared.
    refused: bool,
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

/// How often the watchdog ticks. A kind stuck for two ticks is stopped.
const TICK: Duration = Duration::from_millis(50);

struct Loaded {
    memory: Memory,
    process: TypedFunc<(i32, i32, i32, f32), ()>,
    table: usize,
    /// Address of each port's buffer, inputs first.
    ports: Vec<usize>,
    /// For each port, inputs first: whether its events carry a number.
    triggers: Vec<bool>,
    /// Whether a port carries a blob, so each run lays blobs out in memory.
    has_blobs: bool,
    /// The hash of everything the kind is built from. A job's results are
    /// kept under it, so a changed kind never answers with an old result.
    identity: [u8; 32],
    /// For each port, inputs first: its type when it carries a blob.
    types: Vec<String>,
    /// The input blobs the last run left in memory, and where they start.
    /// A run that reads the same ones does not copy them again.
    laid: Vec<Blob>,
    laid_at: usize,
    state_bytes: usize,
    next_state: usize,
    /// The module this one took the place of when the kind's files changed.
    replaces: Option<usize>,
    /// States of nodes that are gone, to be given to new ones.
    free: Vec<usize>,
    /// Bytes the kind's memory may reach, and the same in mebibytes.
    room: usize,
    mebibytes: u32,
    /// Seconds one run of a node may take.
    seconds: f32,
}

#[derive(Clone, Copy)]
enum Target {
    /// A node of the loaded kind with this index.
    Wasm(usize),
    /// The host's `audio.out`: collects the stream it is given.
    Out,
    /// The host's `ctl.probe`: records the numbers it is given on each tick.
    Probe,
    /// The host's `ctl.print`: records the text it is given on each tick.
    Print,
    /// The host's `picture.out`: records the picture it is given.
    Picture,
    /// A job run by the worker program with this index.
    Worker(usize),
    /// A node whose kind trapped. It outputs silence from then on.
    Faulted,
}

#[derive(Clone, Copy)]
struct Plan {
    target: Target,
    state: usize,
    /// A job runs only when its inputs have changed.
    job: bool,
}

/// A kind run by a worker program, which is started when it is first needed.
struct Worked {
    spec: KindSpec,
    dir: PathBuf,
    identity: [u8; 32],
    /// The hash of the folder, taken before the person's yes was looked up.
    folder: [u8; 32],
    allowed: crate::worker::Allowed,
    running: Option<crate::worker::Worker>,
}

/// What a job's outputs held when it finished.
#[derive(Clone)]
enum Kept {
    Number(f32),
    Colour([f32; 4]),
    Blob(Blob),
}

/// The inputs a job node last ran with, to see cheaply that nothing changed.
struct Seen {
    /// The version of the kind that ran: a rebuilt kind runs again.
    identity: [u8; 32],
    numbers: Vec<u32>,
    blobs: Vec<Blob>,
}

/// How many bytes of results are held in memory at once.
const RESULTS_BYTES: usize = 256 << 20;

/// The results of jobs, each under the hash of the kind and the inputs that
/// produced it. The same request is answered from here without running.
#[derive(Default)]
pub struct Results {
    /// The folder results are also kept in, so that they outlive a run.
    pub dir: Option<PathBuf>,
    kept: HashMap<[u8; 32], Vec<Kept>>,
    /// The keys in the order they were taken in, and the bytes they hold.
    order: std::collections::VecDeque<[u8; 32]>,
    bytes: usize,
    /// How many jobs ran.
    pub ran: usize,
    /// How many were answered from the results instead.
    pub reused: usize,
}

impl Results {
    fn get(&mut self, key: &[u8; 32], types: &[&str]) -> Option<Vec<Kept>> {
        if let Some(kept) = self.kept.get(key) {
            return Some(kept.clone());
        }
        // A file can be damaged or changed by hand, so it is checked like
        // anything else from outside: a result that does not fit is not one.
        let bytes = std::fs::read(self.dir.as_ref()?.join(hash::hex(key))).ok()?;
        let mut rest = bytes.as_slice();
        let mut kept = Vec::with_capacity(types.len());
        for ty in types {
            let (len, after) = rest.split_first_chunk::<8>()?;
            let (body, after) = after.split_at_checked(u64::from_le_bytes(*len) as usize)?;
            rest = after;
            let floats = || {
                let parts = body
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| f32::from_le_bytes(*b));
                parts.filter(|v| v.is_finite()).collect::<Vec<f32>>()
            };
            kept.push(match *ty {
                "number" if body.len() == 4 => Kept::Number(*floats().first()?),
                "colour" if body.len() == 16 => Kept::Colour(floats().try_into().ok()?),
                "number" | "colour" => return None,
                "text" if std::str::from_utf8(body).is_err() => return None,
                "picture" if picture_size(body).is_none() => return None,
                _ => Kept::Blob(Blob::from(body)),
            });
        }
        rest.is_empty().then(|| {
            self.keep(*key, kept.clone());
            kept
        })
    }

    /// Hold a result in memory, and let go of the oldest ones when together
    /// they pass [`RESULTS_BYTES`]. A result let go of is read from the
    /// folder again, or made again when nothing is kept there.
    fn keep(&mut self, key: [u8; 32], kept: Vec<Kept>) {
        let size = |kept: &[Kept]| -> usize {
            let one = |item: &Kept| match item {
                Kept::Number(_) => 4,
                Kept::Colour(_) => 16,
                Kept::Blob(blob) => blob.len(),
            };
            kept.iter().map(one).sum()
        };
        self.bytes += size(&kept);
        match self.kept.insert(key, kept) {
            Some(old) => self.bytes -= size(&old),
            None => self.order.push_back(key),
        }
        while self.bytes > RESULTS_BYTES && self.order.len() > 1 {
            let oldest = self
                .order
                .pop_front()
                .and_then(|key| self.kept.remove(&key));
            self.bytes -= oldest.map_or(0, |old| size(&old));
        }
    }

    fn put(&mut self, key: [u8; 32], kept: Vec<Kept>) {
        if let Some(dir) = &self.dir {
            let mut bytes = Vec::new();
            for item in &kept {
                let body: Vec<u8> = match item {
                    Kept::Number(v) => v.to_le_bytes().to_vec(),
                    Kept::Colour(c) => c.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    Kept::Blob(blob) => blob.to_vec(),
                };
                bytes.extend_from_slice(&(body.len() as u64).to_le_bytes());
                bytes.extend_from_slice(&body);
            }
            // Written beside its name and moved into place, so a reader
            // never finds half a result. A result that cannot be written is
            // only not kept.
            let name = hash::hex(&key);
            let beside = dir.join(format!("{name}.{}.tmp", std::process::id()));
            let written = std::fs::create_dir_all(dir)
                .and_then(|()| std::fs::write(&beside, bytes))
                .and_then(|()| std::fs::rename(&beside, dir.join(name)));
            if written.is_err() {
                let _ = std::fs::remove_file(&beside);
            }
        }
        self.keep(key, kept);
    }
}

/// The sandbox: a [`Runner`] for the core's engine.
pub struct Sandbox {
    engine: Engine,
    store: Store<Limits>,
    max_block: usize,
    loaded: Vec<Loaded>,
    by_kind: HashMap<String, usize>,
    states: HashMap<String, (usize, usize)>,
    plan: Vec<Plan>,
    node_ids: Vec<String>,
    /// Everything `audio.out` nodes received, in order: for each frame one
    /// sample per channel.
    pub output: Vec<f32>,
    /// How many channels [`Sandbox::output`] has: the most that any
    /// `audio.out` node of the prepared program is given.
    pub channels: usize,
    /// The `audio.out` node that runs first in a block. It starts the block's
    /// samples and every other one adds to them.
    first_out: Option<u32>,
    /// What `ctl.probe` nodes read: the node and its four inputs, one entry
    /// per tick, in order.
    pub probed: Vec<(u32, [f32; 4])>,
    /// What `ctl.print` nodes read: the node and its text, one entry per
    /// tick, in order.
    pub printed: Vec<(u32, Blob)>,
    /// What `picture.out` nodes read: the node and its picture, one entry
    /// per tick, in order.
    pub pictured: Vec<(u32, Blob)>,
    /// Nodes that were silenced, with the reason.
    pub faults: Vec<String>,
    /// The results of jobs.
    pub results: Results,
    seen: HashMap<String, Seen>,
    /// Whether the kind being run is a job, whose outputs start clean.
    fresh: bool,
    worked: Vec<Worked>,
    worked_by_kind: HashMap<String, usize>,
    watchdog_stop: Arc<AtomicBool>,
}

impl Sandbox {
    /// A sandbox for blocks of up to `max_block` frames.
    pub fn new(max_block: usize) -> Result<Sandbox, String> {
        let mut config = Config::new();
        config.epoch_interruption(true);
        let engine =
            Engine::new(&config).map_err(|e| format!("cannot start the sandbox engine: {e}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let (ticker, flag) = (engine.clone(), stop.clone());
        std::thread::spawn(move || {
            while !flag.load(Ordering::Relaxed) {
                std::thread::sleep(TICK);
                ticker.increment_epoch();
            }
        });
        let mut store = Store::new(
            &engine,
            Limits {
                memory: 0,
                refused: false,
            },
        );
        store.limiter(|limits| limits);
        Ok(Sandbox {
            store,
            engine,
            max_block,
            loaded: Vec::new(),
            by_kind: HashMap::new(),
            states: HashMap::new(),
            plan: Vec::new(),
            node_ids: Vec::new(),
            output: Vec::new(),
            first_out: None,
            channels: 1,
            probed: Vec::new(),
            printed: Vec::new(),
            pictured: Vec::new(),
            faults: Vec::new(),
            results: Results::default(),
            seen: HashMap::new(),
            fresh: false,
            worked: Vec::new(),
            worked_by_kind: HashMap::new(),
            watchdog_stop: stop,
        })
    }

    /// Load the kinds `program` uses and give every node its state. A node
    /// that already has state keeps it, so editing a patch never resets what
    /// is playing.
    pub fn prepare(&mut self, program: &Program, library: &Library) -> Result<(), String> {
        let mut targets = Vec::with_capacity(program.kinds.len());
        for id in &program.kinds {
            let found = library
                .kinds
                .get(id)
                .ok_or_else(|| format!("unknown kind '{id}'"))?;
            targets.push(match (&found.dir, self.by_kind.get(id).copied()) {
                (None, _) if id == "ctl.probe" => Target::Probe,
                (None, _) if id == "ctl.print" => Target::Print,
                (None, _) if id == "picture.out" => Target::Picture,
                (None, _) => Target::Out,
                (Some(dir), _) if !found.spec.worker.is_empty() => {
                    let folder = crate::kinds::folder_now(dir)?;
                    let identity = library.identity(id)?;
                    if !library.allowed(id)? {
                        let needs: Vec<String> = found
                            .spec
                            .needs
                            .iter()
                            .map(|(what, detail)| format!("{what} {detail}").trim().to_string())
                            .collect();
                        return Err(format!(
                            "kind '{id}' is run by a program on this computer ('{}'){}. \
                             If you trust this version of it, allow it with: oj grant {id}",
                            found.spec.worker.join(" "),
                            if needs.is_empty() {
                                String::new()
                            } else {
                                format!(" and needs: {}", needs.join("; "))
                            }
                        ));
                    }
                    let worked = Worked {
                        spec: found.spec.clone(),
                        dir: dir.clone(),
                        identity,
                        folder,
                        allowed: crate::worker::Allowed::from_needs(&found.spec.needs)?,
                        running: None,
                    };
                    // A changed worker is another program: the old one stops.
                    let at = match self.worked_by_kind.get(id) {
                        Some(&at) if self.worked[at].identity == identity => at,
                        Some(&at) => {
                            self.worked[at] = worked;
                            at
                        }
                        None => {
                            self.worked.push(worked);
                            self.worked_by_kind
                                .insert(id.clone(), self.worked.len() - 1);
                            self.worked.len() - 1
                        }
                    };
                    Target::Worker(at)
                }
                (Some(_), Some(k)) if self.loaded[k].identity == library.identity(id)? => {
                    Target::Wasm(k)
                }
                // A kind that is new, or whose files changed since it was
                // loaded. The changed one takes the place of the old between
                // two blocks, and its nodes keep their state when the new
                // source lays it out in as many bytes.
                (Some(_), old) => {
                    let (wasm, _) = library.wasm(id)?;
                    let mut loaded = self.load(id, &wasm, &found.spec)?;
                    loaded.identity = library.identity(id)?;
                    loaded.replaces = old;
                    self.loaded.push(loaded);
                    self.by_kind.insert(id.clone(), self.loaded.len() - 1);
                    Target::Wasm(self.loaded.len() - 1)
                }
            });
        }
        self.node_ids = program.nodes.clone();
        self.plan = vec![
            Plan {
                target: Target::Faulted,
                state: 0,
                job: false,
            };
            program.nodes.len()
        ];
        for step in program.all_steps() {
            let target = targets[step.kind as usize];
            let state = match target {
                Target::Wasm(k) => self.state_for(&program.nodes[step.node as usize], k)?,
                _ => 0,
            };
            let job = library.kinds[&program.kinds[step.kind as usize]].spec.job;
            self.plan[step.node as usize] = Plan { target, state, job };
        }
        // A node that is gone gives its state back, so that a node added
        // later under its id starts new and a long session does not grow.
        let here: std::collections::HashSet<&str> =
            program.nodes.iter().map(String::as_str).collect();
        let loaded = &mut self.loaded;
        self.states.retain(|node, (kind, at)| {
            let stays = here.contains(node.as_str());
            if !stays {
                loaded[*kind].free.push(*at);
            }
            stays
        });
        self.seen.retain(|node, _| here.contains(node.as_str()));
        let outs = program
            .steps
            .iter()
            .filter(|step| matches!(targets[step.kind as usize], Target::Out));
        let widest = outs.filter_map(|step| Some(step.ins.first()?.channels as usize));
        self.channels = widest.max().unwrap_or(1);
        self.first_out = program
            .steps
            .iter()
            .find(|step| matches!(targets[step.kind as usize], Target::Out))
            .map(|step| step.node);
        Ok(())
    }

    fn load(&mut self, id: &str, wasm: &[u8], spec: &KindSpec) -> Result<Loaded, String> {
        let module = Module::new(&self.engine, wasm).map_err(|e| format!("kind '{id}': {e}"))?;
        if let Some(import) = module.imports().next() {
            return Err(format!(
                "kind '{id}' imports '{}.{}': a kind may not import anything",
                import.module(),
                import.name()
            ));
        }
        self.store.set_epoch_deadline(2);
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
            Instance::new(&mut self.store, &module, &[]).map_err(|e| match e.to_string() {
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
        // Layout, placed after everything the module brought with it.
        let table = memory.data_size(&self.store);
        // The table holds one address per port, then the address where the
        // texts of the current run end, then how many channels each port
        // has in this run.
        let shapes: Vec<(Flow, &str)> = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| (p.flow, p.ty.as_str()))
            .collect();
        let mut next = table + ((shapes.len() * 2 + 1) * 4).next_multiple_of(16);
        // A stream port has room for the most channels it may carry.
        let most: Vec<usize> = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| {
                let counts = p.formats.iter().filter_map(|f| f.parse::<usize>().ok());
                counts.max().unwrap_or(1)
            })
            .collect();
        let triggers = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| p.flow == Flow::Event && p.ty == "trigger")
            .collect();
        let mut ports = Vec::with_capacity(shapes.len());
        for (shape, channels) in shapes.iter().zip(&most) {
            ports.push(next);
            next += match shape {
                (Flow::Stream, _) => self.max_block * 4 * channels,
                (Flow::Value, "colour") => 16,
                (Flow::Value, "number") => 4,
                (Flow::Value, _) => BLOB_HEAD,
                (Flow::Event, _) => EVENT_HEAD + EVENTS_PER_BLOCK * EVENT_BYTES,
            }
            .next_multiple_of(16);
        }
        let grow = (next - table).div_ceil(PAGE) as u64;
        memory
            .grow(&mut self.store, grow)
            .map_err(|_| full("its ports"))?;
        let data = memory.data_mut(&mut self.store);
        for (port, at) in ports.iter().enumerate() {
            data[table + port * 4..][..4].copy_from_slice(&(*at as u32).to_le_bytes());
        }
        Ok(Loaded {
            memory,
            process,
            table,
            ports,
            triggers,
            has_blobs: spec.has_blobs(),
            types: shapes.iter().map(|(_, ty)| ty.to_string()).collect(),
            identity: [0; 32],
            replaces: None,
            free: Vec::new(),
            laid: Vec::new(),
            laid_at: 0,
            state_bytes,
            next_state: next,
            room,
            mebibytes,
            seconds: time_limit(spec),
        })
    }

    /// The address of a node's state, allocating zeroed memory the first time.
    fn state_for(&mut self, node: &str, kind: usize) -> Result<usize, String> {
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
        // state may have held the texts of an earlier run.
        let state = &mut loaded.memory.data_mut(&mut self.store)[at..end];
        match kept {
            Some(bytes) => state.copy_from_slice(&bytes),
            None => state.fill(0),
        }
        loaded.next_state = loaded.next_state.max(end);
        self.states.insert(node.to_string(), (kind, at));
        Ok(at)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        self.watchdog_stop.store(true, Ordering::Relaxed);
    }
}

impl Runner for Sandbox {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        let plan = self.plan[step.node as usize];
        let k = match plan.target {
            Target::Wasm(k) => k,
            Target::Out => {
                let Some(input) = step.ins.first() else {
                    return;
                };
                // The frames of all channels lie side by side. A patch with
                // several outputs hears their sum, and an output with fewer
                // channels than the patch has fills the rest with its last.
                let wide = self.channels;
                if self.first_out == Some(step.node) {
                    let more = self.output.len() + io.frames * wide;
                    self.output.resize(more, 0.0);
                }
                let start = self.output.len().saturating_sub(io.frames * wide);
                for channel in 0..wide {
                    let of = channel.min(input.channels.max(1) as usize - 1);
                    let frames = self.output[start..].chunks_exact_mut(wide);
                    for (frame, sample) in frames.zip(io.channel(input, of)) {
                        frame[channel] += sample;
                    }
                }
                return;
            }
            // The run for no frames before time starts is not a reading.
            Target::Probe if io.frames == 0 => return,
            Target::Probe => {
                // Input 0 is the rate, which the host reads to time the ticks.
                let mut read = [0.0; 4];
                for (value, input) in read.iter_mut().zip(&step.ins[1..]) {
                    *value = io.value(input);
                }
                self.probed.push((step.node, read));
                return;
            }
            Target::Print | Target::Picture if io.frames == 0 => return,
            Target::Print | Target::Picture => {
                // Input 0 is the rate, like a probe's.
                if let Some(input) = step.ins.get(1) {
                    let read = (step.node, io.blob(input).clone());
                    match plan.target {
                        Target::Print => self.printed.push(read),
                        _ => self.pictured.push(read),
                    }
                }
                return;
            }
            Target::Worker(_) => return self.run_job(plan, step, io),
            Target::Faulted => return silence(step, io),
        };
        if plan.job {
            return self.run_job(plan, step, io);
        }
        self.run_wasm(k, plan, step, io);
    }
}

impl Sandbox {
    /// Run one node of a loaded kind: lay out its inputs, call it, and check
    /// and publish what it wrote.
    fn run_wasm(&mut self, k: usize, plan: Plan, step: &Step, io: &mut Io<'_>) {
        let loaded = &mut self.loaded[k];
        self.store.data_mut().memory = loaded.room;
        // Blobs go after the last node state, one after another. The kind
        // writes its own after them.
        let mut arena = loaded.next_state.next_multiple_of(16);
        let mut copy = false;
        if loaded.has_blobs {
            let blobs = || {
                let ins = step.ins.iter();
                ins.filter(|i| matches!(i.slot, Slot::Blob(_)))
                    .map(|i| io.blob(i))
            };
            // A kind that scribbles on its inputs sees its own scribbles
            // again until an input changes. Nothing else ever does.
            copy = loaded.laid_at != arena
                || loaded.laid.len() != blobs().count()
                || !loaded
                    .laid
                    .iter()
                    .zip(blobs())
                    .all(|(a, b)| Blob::ptr_eq(a, b));
            if copy {
                loaded.laid = blobs().cloned().collect();
                loaded.laid_at = arena;
                let need: usize = blobs().map(|b| b.len().next_multiple_of(16)).sum();
                let have = loaded.memory.data_size(&self.store);
                if arena + need > have {
                    let pages = (arena + need - have).div_ceil(PAGE) as u64;
                    if loaded.memory.grow(&mut self.store, pages).is_err() {
                        loaded.laid.clear();
                        let reason = format!(
                            "it was given more than the {} MiB its kind may use",
                            loaded.mebibytes
                        );
                        return self.fault(step, io, &reason);
                    }
                }
            }
        }
        let loaded = &self.loaded[k];
        let data = loaded.memory.data_mut(&mut self.store);
        for (port, input) in step.ins.iter().enumerate() {
            let at = loaded.ports[port];
            match input.slot {
                Slot::Stream(_) => {
                    // Channels lie one after another, each `frames` long.
                    for channel in 0..input.channels as usize {
                        for (bytes, sample) in data[at + channel * io.frames * 4..]
                            .as_chunks_mut::<4>()
                            .0
                            .iter_mut()
                            .zip(io.channel(input, channel))
                        {
                            *bytes = sample.to_le_bytes();
                        }
                    }
                }
                Slot::Value(_) => data[at..at + 4].copy_from_slice(&io.value(input).to_le_bytes()),
                Slot::Colour(_) => {
                    for (bytes, part) in data[at..at + 16]
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(io.colour(input))
                    {
                        *bytes = part.to_le_bytes();
                    }
                }
                Slot::Blob(_) => {
                    let blob = io.blob(input);
                    if copy {
                        data[arena..arena + blob.len()].copy_from_slice(blob);
                    }
                    data[at..at + 4].copy_from_slice(&(arena as u32).to_le_bytes());
                    data[at + 4..at + 8].copy_from_slice(&(blob.len() as u32).to_le_bytes());
                    arena += blob.len().next_multiple_of(16);
                }
                Slot::Event(_) => {
                    let events = io.events(input);
                    data[at..at + 4].copy_from_slice(&(events.len() as u32).to_le_bytes());
                    let slots = data[at + EVENT_HEAD..].as_chunks_mut::<EVENT_BYTES>().0;
                    for (slot, event) in slots.iter_mut().zip(events) {
                        let words = [event.frame, event.data[0], event.data[1], event.data[2]];
                        for (bytes, word) in slot.as_chunks_mut::<4>().0.iter_mut().zip(words) {
                            *bytes = word.to_le_bytes();
                        }
                    }
                }
            }
        }
        // An event output starts every block empty, and a text output
        // starts unwritten. The nodes of a kind share the place their
        // numbers are written to, so each finds its own there: what it last
        // put out, or nothing if it is a job, which starts clean.
        let fresh = self.fresh;
        for (port, slot) in step.outs.iter().enumerate() {
            let at = loaded.ports[step.ins.len() + port];
            match slot {
                Slot::Event(_) => data[at..at + 4].fill(0),
                Slot::Blob(_) => data[at..at + 8].fill(0),
                Slot::Value(_) if fresh => data[at..at + 4].fill(0),
                Slot::Colour(_) if fresh => data[at..at + 16].fill(0),
                Slot::Value(_) => {
                    data[at..at + 4].copy_from_slice(&io.value_out(*slot).to_le_bytes());
                }
                Slot::Colour(_) => {
                    for (bytes, part) in data[at..at + 16]
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(io.colour_out(*slot))
                    {
                        *bytes = part.to_le_bytes();
                    }
                }
                Slot::Stream(_) => {}
            }
        }
        let arena_word = loaded.table + (step.ins.len() + step.outs.len()) * 4;
        data[arena_word..arena_word + 4].copy_from_slice(&(arena as u32).to_le_bytes());
        let counts = step.ins.iter().map(|input| input.channels);
        for (port, count) in counts.chain(step.channels.iter().copied()).enumerate() {
            let at = arena_word + 4 + port * 4;
            data[at..at + 4].copy_from_slice(&(count as u32).to_le_bytes());
        }
        // The watchdog counts whole ticks and the first may be nearly over,
        // so one more makes sure a kind is never stopped early.
        let ticks = (loaded.seconds / TICK.as_secs_f32()).ceil() as u64 + 1;
        self.store.data_mut().refused = false;
        self.store.set_epoch_deadline(ticks);
        let call = (
            plan.state as i32,
            loaded.table as i32,
            io.frames as i32,
            io.sample_rate,
        );
        if let Err(trap) = loaded.process.call(&mut self.store, call) {
            let reason = match trap.downcast_ref::<wasmtime::Trap>() {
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
            return self.fault(step, io, &reason);
        }
        let mut outside = false;
        // Every number a kind produces is checked before anything else sees it.
        let data = loaded.memory.data(&self.store);
        let first_out = step.ins.len();
        // Nothing of a call is published unless all of it fits: an output
        // that holds its value on failure holds the last good one.
        let fits = step.outs.iter().enumerate().all(|(port, slot)| {
            let at = loaded.ports[first_out + port];
            let word = |i: usize| {
                let b = &data[at + i..at + i + 4];
                u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize
            };
            if !matches!(slot, Slot::Blob(_)) || word(0) == 0 {
                return true;
            }
            let (start, len) = (word(0), word(4));
            let bytes = start.checked_add(len).and_then(|end| data.get(start..end));
            match bytes.filter(|_| len <= MAX_BLOB) {
                Some(bytes) if loaded.types[first_out + port] == "picture" => {
                    picture_size(bytes).is_some()
                }
                found => found.is_some(),
            }
        });
        if !fits {
            return self.fault(
                step,
                io,
                "it published a text, picture or bytes that do not fit what it said",
            );
        }
        for (port, slot) in step.outs.iter().enumerate() {
            let at = loaded.ports[first_out + port];
            let read = |bytes: &[u8]| {
                let v = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                if v.is_finite() {
                    v
                } else {
                    0.0
                }
            };
            match slot {
                Slot::Stream(_) => {
                    let frames = io.frames;
                    for channel in 0..step.channels[port] as usize {
                        for (sample, bytes) in io
                            .channel_out(step, port, channel)
                            .iter_mut()
                            .zip(data[at + channel * frames * 4..].as_chunks::<4>().0)
                        {
                            *sample = read(bytes);
                        }
                    }
                }
                Slot::Value(_) => io.set_value(*slot, read(&data[at..at + 4])),
                Slot::Colour(_) => {
                    let parts = data[at..at + 16].as_chunks::<4>().0;
                    let part = |i: usize| read(&parts[i]);
                    io.set_colour(*slot, [part(0), part(1), part(2), part(3)]);
                }
                Slot::Blob(_) => {
                    let word = |i: usize| {
                        let b = &data[at + i..at + i + 4];
                        u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize
                    };
                    let (start, len) = (word(0), word(4));
                    if start == 0 {
                        // Not written: the output keeps its text, but a job
                        // made nothing.
                        if fresh {
                            io.set_blob(*slot, Blob::from(&[][..]));
                        }
                        continue;
                    }
                    let Some(bytes) = data.get(start..start + len).filter(|_| len <= MAX_BLOB)
                    else {
                        outside = true;
                        continue;
                    };
                    // What a kind produces is checked like its numbers: a text
                    // is repaired, and a picture must be as large as it says.
                    let checked = match loaded.types[first_out + port].as_str() {
                        "text" => String::from_utf8_lossy(bytes),
                        "picture" if picture_size(bytes).is_none() => {
                            outside = true;
                            continue;
                        }
                        _ => std::borrow::Cow::Borrowed(""),
                    };
                    let bytes = match &checked {
                        std::borrow::Cow::Borrowed("") => bytes,
                        text => text.as_bytes(),
                    };
                    // The same bytes again keep the blob readers already hold.
                    if **io.blob_out(*slot) != *bytes {
                        io.set_blob(*slot, Blob::from(bytes));
                    }
                }
                Slot::Event(_) => {
                    // The count is the kind's word, so it is capped, and the
                    // engine puts the events in frame order inside the block.
                    let word = |i: usize| {
                        let b = &data[at + i..at + i + 4];
                        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
                    };
                    let count = (word(0) as usize).min(EVENTS_PER_BLOCK);
                    let trigger = loaded.triggers[first_out + port];
                    for n in 0..count {
                        let e = EVENT_HEAD + n * EVENT_BYTES;
                        // A trigger carries a number, checked like any other.
                        // A note's words are bit fields and pass as they are.
                        let first = match trigger {
                            true if !f32::from_bits(word(e + 4)).is_finite() => 0,
                            _ => word(e + 4),
                        };
                        io.emit(
                            *slot,
                            Event {
                                frame: word(e),
                                data: [first, word(e + 8), word(e + 12)],
                            },
                        );
                    }
                }
            }
        }
        if outside {
            self.fault(
                step,
                io,
                "it published a text, picture or bytes that do not fit what it said",
            );
        }
    }

    /// Hand one job to its worker program and publish what comes back,
    /// checked like the outputs of any kind.
    fn run_worker(&mut self, w: usize, step: &Step, io: &mut Io<'_>) {
        use crate::worker::{Item, Worker};
        let worked = &mut self.worked[w];
        let join = |parts: [f32; 4]| parts.map(|v| v.to_string()).join(",");
        let inputs: Vec<Item> = worked
            .spec
            .ins
            .iter()
            .zip(&step.ins)
            .map(|(port, input)| Item {
                port: port.name.clone(),
                ty: port.ty.clone(),
                bytes: match input.slot {
                    Slot::Colour(_) => join(io.colour(input)).into_bytes(),
                    Slot::Blob(_) => io.blob(input).to_vec(),
                    _ => io.value(input).to_string().into_bytes(),
                },
            })
            .collect();
        let answer = match &mut worked.running {
            Some(worker) => Ok(worker),
            // The program is started some time after the person's yes was
            // looked up, so the folder is looked at again just before.
            none => crate::kinds::folder_now(&worked.dir)
                .and_then(|now| {
                    match now == worked.folder {
                    true => Ok(()),
                    false => Err(
                        "the files of its kind changed after they were allowed: run the patch again"
                            .to_string(),
                    ),
                }
                })
                .and_then(|()| {
                    Worker::start(
                        Library::helper().map(PathBuf::as_path),
                        &worked.dir,
                        &worked.spec.worker,
                        &worked.allowed,
                    )
                })
                .map(|worker| none.insert(worker)),
        }
        .and_then(|worker| worker.run(&inputs, Duration::from_secs_f32(time_limit(&worked.spec))));
        let outs = match answer {
            Ok(outs) => outs,
            Err(reason) => {
                // Whatever went wrong, the next job gets a fresh program.
                self.worked[w].running = None;
                return self.fault(step, io, &reason);
            }
        };
        // An output the worker left out would keep what an earlier job put
        // there, and that would be kept as this job's result.
        let sent = |port: &oj_core::PortSpec| outs.iter().any(|item| item.port == port.name);
        let declared = step.outs.len().saturating_sub(2);
        let mut wrong = worked
            .spec
            .outs
            .iter()
            .take(declared)
            .find(|port| !sent(port))
            .map(|port| format!("its worker did not send the output '{}'", port.name));
        // Nothing of an answer is published unless all of it fits.
        let mut publish: Vec<(Slot, Kept)> = Vec::new();
        for item in outs {
            if wrong.is_some() {
                break;
            }
            let ports = worked.spec.outs.iter().zip(&step.outs);
            let Some((port, slot)) = ports.into_iter().find(|(p, _)| p.name == item.port) else {
                wrong = Some(format!(
                    "its worker sent an output '{}' it does not have",
                    item.port
                ));
                break;
            };
            let text = String::from_utf8_lossy(&item.bytes);
            let numbers: Vec<f32> = text
                .split(',')
                .filter_map(|word| word.trim().parse().ok())
                .filter(|v: &f32| v.is_finite())
                .collect();
            match (port.ty.as_str(), numbers.as_slice()) {
                ("number", [v]) => publish.push((*slot, Kept::Number(*v))),
                ("colour", [r, g, b, a]) => publish.push((*slot, Kept::Colour([*r, *g, *b, *a]))),
                ("number" | "colour", _) => {
                    wrong = Some(format!(
                        "its worker sent '{text}' as the {} '{}'",
                        port.ty, port.name
                    ));
                }
                ("text", _) => publish.push((*slot, Kept::Blob(Blob::from(text.as_bytes())))),
                ("picture", _) if picture_size(&item.bytes).is_none() => {
                    wrong = Some(format!(
                        "its worker sent a picture '{}' whose size does not match its pixels",
                        port.name
                    ));
                }
                _ => publish.push((*slot, Kept::Blob(Blob::from(item.bytes)))),
            }
        }
        if let Some(reason) = wrong {
            return self.fault(step, io, &reason);
        }
        for (slot, item) in publish {
            match item {
                Kept::Number(v) => io.set_value(slot, v),
                Kept::Colour(c) => io.set_colour(slot, c),
                Kept::Blob(blob) => io.set_blob(slot, blob),
            }
        }
    }

    /// Run a job node if its inputs have changed since it last ran, or
    /// answer from the results when the same request was made before.
    fn run_job(&mut self, plan: Plan, step: &Step, io: &mut Io<'_>) {
        let mut numbers = Vec::new();
        let mut blobs = Vec::new();
        for input in &step.ins {
            match input.slot {
                Slot::Value(_) => numbers.push(io.value(input).to_bits()),
                Slot::Colour(_) => numbers.extend(io.colour(input).map(f32::to_bits)),
                Slot::Blob(_) => blobs.push(io.blob(input).clone()),
                Slot::Stream(_) | Slot::Event(_) => {}
            }
        }
        let node = self.node_ids[step.node as usize].clone();
        let (identity, types): (_, Vec<String>) = match plan.target {
            Target::Wasm(k) => (self.loaded[k].identity, self.loaded[k].types.clone()),
            Target::Worker(w) => {
                let spec = &self.worked[w].spec;
                let ports = spec.ins.iter().chain(&spec.outs);
                (
                    self.worked[w].identity,
                    ports.map(|p| p.ty.clone()).collect(),
                )
            }
            _ => return,
        };
        if let Some(seen) = self.seen.get(&node) {
            let same = |(a, b): (&Blob, &Blob)| Blob::ptr_eq(a, b) || a == b;
            if seen.identity == identity
                && seen.numbers == numbers
                && seen.blobs.iter().zip(&blobs).all(same)
            {
                return;
            }
        }
        let mut key = hash::Sha256::default();
        key.piece(&identity);
        // A kind is told the sample rate, so a result may depend on it.
        key.update(&io.sample_rate.to_le_bytes());
        for number in &numbers {
            key.update(&number.to_le_bytes());
        }
        for blob in &blobs {
            key.piece(blob);
        }
        let key = key.finish();
        // The last two outputs are the job's own: busy and progress.
        let (outs, own) = step.outs.split_at(step.outs.len().saturating_sub(2));
        let types: Vec<&str> = types[step.ins.len()..][..outs.len()]
            .iter()
            .map(String::as_str)
            .collect();
        let faults = self.faults.len();
        match self.results.get(&key, &types) {
            Some(kept) => {
                for (slot, item) in outs.iter().zip(kept) {
                    match item {
                        Kept::Number(v) => io.set_value(*slot, v),
                        Kept::Colour(c) => io.set_colour(*slot, c),
                        Kept::Blob(blob) => io.set_blob(*slot, blob),
                    }
                }
                self.results.reused += 1;
            }
            None => {
                match plan.target {
                    Target::Worker(w) => self.run_worker(w, step, io),
                    Target::Wasm(k) => {
                        // A job is a function of its inputs: it starts from a
                        // clean state every time, and may run for much longer
                        // than a block.
                        let loaded = &self.loaded[k];
                        let state = plan.state..plan.state + loaded.state_bytes;
                        loaded.memory.data_mut(&mut self.store)[state].fill(0);
                        self.fresh = true;
                        self.run_wasm(k, plan, step, io);
                        self.fresh = false;
                    }
                    _ => {}
                }
                if self.faults.len() > faults {
                    // The same inputs would fail the same way: the node
                    // waits for other ones.
                    self.seen.insert(
                        node,
                        Seen {
                            identity,
                            numbers,
                            blobs,
                        },
                    );
                    return;
                }
                let kept = outs
                    .iter()
                    .map(|slot| match slot {
                        Slot::Colour(_) => Kept::Colour(io.colour_out(*slot)),
                        Slot::Blob(_) => Kept::Blob(io.blob_out(*slot).clone()),
                        _ => Kept::Number(io.value_out(*slot)),
                    })
                    .collect();
                self.results.put(key, kept);
                self.results.ran += 1;
            }
        }
        if let [busy, progress] = own {
            io.set_value(*busy, 0.0);
            io.set_value(*progress, 1.0);
        }
        self.seen.insert(
            node,
            Seen {
                identity,
                numbers,
                blobs,
            },
        );
    }
}

impl Sandbox {
    /// Say why a node failed and put its outputs where they go on failure.
    /// A node is stopped for good. A job only loses this run: it is a
    /// function of its inputs, so it runs again when they change.
    fn fault(&mut self, step: &Step, io: &mut Io<'_>, reason: &str) {
        let node = &self.node_ids[step.node as usize];
        let plan = &mut self.plan[step.node as usize];
        if plan.job {
            self.faults
                .push(format!("node '{node}' failed a job: {reason}"));
        } else {
            self.faults
                .push(format!("node '{node}' was silenced: {reason}"));
            plan.target = Target::Faulted;
        }
        silence(step, io);
    }
}

/// What a failed node gives on every block: each output does what its kind
/// said it does on failure.
fn silence(step: &Step, io: &mut Io<'_>) {
    for (out, (slot, failed)) in step.outs.iter().zip(&step.failed).enumerate() {
        match (slot, failed) {
            (Slot::Stream(_), Failed::Bypass(input)) => io.pass(step, *input as usize, out),
            // A stream buffer is shared with other nodes, so there is
            // nothing of this node's to hold.
            (Slot::Stream(_), _) => {
                for channel in 0..step.channels[out] as usize {
                    io.channel_out(step, out, channel).fill(0.0);
                }
            }
            // Event lists start every block empty, which is what a failed
            // kind emits.
            (Slot::Event(_), _) | (_, Failed::Hold) => {}
            (Slot::Value(_), _) => io.set_value(*slot, 0.0),
            (Slot::Colour(_), _) => io.set_colour(*slot, [0.0, 0.0, 0.0, 1.0]),
            (Slot::Blob(_), _) => io.set_blob(*slot, Blob::from(&[][..])),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_cut_short_in_its_header_is_refused() {
        let mut bytes = Vec::new();
        for word in [0u32, 0, RGBA8] {
            bytes.extend_from_slice(&word.to_le_bytes());
        }
        assert_eq!(picture_size(&bytes), None);
        bytes.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(picture_size(&bytes), Some((0, 0)));
        assert_eq!(picture_size(&[]), Some((0, 0)));
    }
}
