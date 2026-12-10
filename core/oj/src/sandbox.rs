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
use oj_core::{Blob, Io, KindSpec, Program, Runner, Slot, Step};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use wasmtime::{Config, Engine, Instance, Memory, Module, Store, TypedFunc};

pub use oj_core::abi::{picture_size, MAX_BLOB, PICTURE_HEAD, RGBA8};
use oj_core::abi::{silence, Layout, Placed, Shelf, PAGE};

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
    /// Where its ports lie in its memory.
    layout: Layout,
    /// The hash of everything the kind is built from. A job's results are
    /// kept under it, so a changed kind never answers with an old result.
    identity: [u8; 32],
    /// The input blobs runs left in memory. A run that reads one that is
    /// there does not copy it again.
    shelf: Shelf,
    /// Where the blobs of the run under way lie, kept so that a run makes
    /// no new memory.
    placed: Placed,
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
    /// The host's `keys.in` or `midi.in`: gives the notes played live.
    Notes(crate::notes::Source),
    /// The host's `audio.in`: gives what the sound input took.
    In,
    /// The host's `audio.recorder`: records a stream into stored bytes.
    Recorder,
    /// The host's `ctl.transport`: plays, and gives beats.
    Transport,
    /// The timeline's `timeline.track`: gives a track's notes, and whether
    /// its output leads anywhere.
    Track(bool),
    /// A job run by the worker program with this index.
    Worker(usize),
    /// A node of a plugin kind, run by a plugin host process.
    Plugin,
    /// A node whose kind trapped. It outputs silence from then on.
    Faulted,
}

/// A value input that a lane of the song moves.
#[derive(Clone, Copy, Debug)]
struct Aim {
    node: u32,
    slot: Slot,
    /// What the patch sets it to: what it is given back while its lane
    /// does not play.
    constant: f32,
    /// The lane, counted in the conductor's lanes; none once the lane is
    /// gone, until the program is compiled again.
    lane: Option<usize>,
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
    /// The fader and the meter of each `audio.out` node, by node id.
    outlets: HashMap<String, oj_core::level::Outlet>,
    /// What the sound input took for the block being made, which every
    /// `audio.in` node hears. Whoever runs the patch fills it.
    pub input: crate::input::Block,
    /// The meter of each `audio.in` node, by node id.
    in_meters: HashMap<String, oj_core::level::Meter>,
    /// The `audio.recorder` nodes and the takes they made.
    pub recorders: crate::recorder::Recorders,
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
    /// Notes played live, waiting for their block.
    pub notes: crate::notes::Inbox,
    /// The transports of the patch, by node.
    pub transports: crate::transport::Transports,
    /// The timeline's conductor: the song, and the notes of each
    /// `timeline.track` node.
    pub timeline: crate::timeline::Conductor,
    /// For each `timeline.track` node, the inputs its `notes` output leads
    /// to: the node, its kind and the input.
    track_feeds: HashMap<String, Vec<(String, String, usize)>>,
    /// Each `timeline.track` node with the transport it follows and its
    /// `arm` input, said to the conductor before the transport runs.
    track_arms: Vec<(String, String, Option<oj_core::Input>)>,
    /// Notes that a track node or wire taken away left on, to let go of on
    /// the instrument itself: the node, its input and the note off. Whoever
    /// prepared the program gives them to its engine and empties this.
    pub let_go: Vec<(String, usize, oj_core::Event)>,
    /// Every number value input of the program that nothing is wired to,
    /// by `node.port`: the node, where the input is read and the constant
    /// it holds. A lane of the song may move any of them.
    movable: HashMap<String, (u32, Slot, f32)>,
    /// The inputs the song's lanes move, in the order of their nodes.
    aims: Vec<Aim>,
    /// For each node of the program, where its inputs start in `aims` and
    /// how many it has there.
    aimed: Vec<(u32, u32)>,
    /// The nodes of plugin kinds and the processes that host them.
    pub plugins: crate::plugins::Hosts,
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
            outlets: HashMap::new(),
            input: crate::input::Block::default(),
            in_meters: HashMap::new(),
            recorders: Default::default(),
            channels: 1,
            probed: Vec::new(),
            printed: Vec::new(),
            pictured: Vec::new(),
            faults: Vec::new(),
            notes: crate::notes::Inbox::default(),
            transports: crate::transport::Transports::default(),
            timeline: crate::timeline::Conductor::new(),
            track_feeds: HashMap::new(),
            track_arms: Vec::new(),
            let_go: Vec::new(),
            movable: HashMap::new(),
            aims: Vec::new(),
            aimed: Vec::new(),
            plugins: crate::plugins::Hosts::new(max_block),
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
    ///
    /// A note a `timeline.track` node holds on, on an instrument that stays,
    /// is let go of when the node or its wire to the instrument goes: it is
    /// put in [`Sandbox::let_go`] for the engine to give.
    pub fn prepare(&mut self, program: &Program, library: &Library) -> Result<(), String> {
        self.prepare_tracks(program, library, true)
    }

    /// Put back the plan of a program that ran before, after
    /// [`Sandbox::prepare`] failed half way: as that, but no note is let go,
    /// since the program the engine runs did not change.
    pub fn restore(&mut self, program: &Program, library: &Library) -> Result<(), String> {
        self.prepare_tracks(program, library, false)
    }

    fn prepare_tracks(
        &mut self,
        program: &Program,
        library: &Library,
        settle: bool,
    ) -> Result<(), String> {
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
                (None, _) if id == "audio.in" => Target::In,
                (None, _) if id == "audio.recorder" => Target::Recorder,
                (None, _) if id == "keys.in" => Target::Notes(crate::notes::Source::Keys),
                (None, _) if id == "midi.in" => Target::Notes(crate::notes::Source::Midi),
                (None, _) if id == "ctl.transport" => Target::Transport,
                (None, _) if id == crate::timeline::TRACK_KIND => Target::Track(false),
                (None, _) if found.plugin.is_some() => {
                    // A plugin is native code no sandbox holds. The cautious
                    // mode runs one only when the person allowed that very
                    // file; the locked mode none. A plugin that is missing
                    // here runs no code: its stub plays in every mode.
                    let file = found.plugin.as_ref().and_then(|p| p.file.as_deref());
                    match (crate::trust::mode()?, file) {
                        (crate::trust::Mode::Open, _) | (_, None) => {}
                        (crate::trust::Mode::Cautious, Some(file)) => {
                            if !crate::plugins::granted(file)? {
                                return Err(format!(
                                    "kind '{id}' is a plugin, which runs as native code outside the sandbox, and the trust mode is cautious: this file ({}) is not allowed. If you trust it, allow it with: oj grant {id}",
                                    file.display()
                                ));
                            }
                        }
                        (crate::trust::Mode::Locked, Some(_)) => {
                            return Err(format!(
                                "kind '{id}' is a plugin, which runs as native code outside the sandbox, and the trust mode is locked: plugins do not run"
                            ));
                        }
                    }
                    Target::Plugin
                }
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
        let sources = program.all_steps().filter_map(|step| {
            let source = matches!(targets[step.kind as usize], Target::Notes(_));
            source.then(|| program.nodes[step.node as usize].as_str())
        });
        self.notes.prepare(sources);
        let transports: Vec<String> = program
            .all_steps()
            .filter(|step| matches!(targets[step.kind as usize], Target::Transport))
            .map(|step| program.nodes[step.node as usize].clone())
            .collect();
        self.transports
            .prepare(transports.iter().map(String::as_str));
        self.timeline.transports(&transports);
        let tracks = crate::timeline::tracks(
            program,
            &|kind| matches!(targets[kind as usize], Target::Track(_)),
            &|kind| matches!(targets[kind as usize], Target::Transport),
        );
        for (node, _, connected) in &tracks {
            if let Some(at) = program.nodes.iter().position(|n| n == node) {
                if let Some(plan) = self.plan.get_mut(at) {
                    plan.target = Target::Track(*connected);
                }
            }
        }
        if settle {
            let feeds: HashMap<_, _> = tracks
                .iter()
                .map(|(node, _, _)| (node.clone(), crate::timeline::feeds(program, node)))
                .collect();
            self.let_go_of_left(program, &feeds);
            self.track_feeds = feeds;
        }
        self.track_arms = (tracks.iter())
            .filter_map(|(node, transport, _)| {
                let step = program
                    .all_steps()
                    .find(|step| program.nodes[step.node as usize] == *node)?;
                Some((node.clone(), transport.clone()?, step.ins.get(2).copied()))
            })
            .collect();
        let followed: Vec<_> = tracks.into_iter().map(|(n, t, _)| (n, t)).collect();
        self.timeline.prepare(&followed);
        self.movable = movable(program, library);
        self.aims.clear();
        self.aim();
        let plugged: Vec<_> = program
            .all_steps()
            .filter(|step| matches!(targets[step.kind as usize], Target::Plugin))
            .filter_map(|step| {
                let kind = &program.kinds[step.kind as usize];
                let found = library.kinds.get(kind)?;
                Some((
                    program.nodes[step.node as usize].clone(),
                    kind.clone(),
                    found.plugin.clone()?,
                    &found.spec,
                ))
            })
            .collect();
        self.plugins.prepare(&plugged);
        let outs = program
            .steps
            .iter()
            .filter(|step| matches!(targets[step.kind as usize], Target::Out));
        let widest = outs.filter_map(|step| Some(step.ins.first()?.channels as usize));
        self.channels = widest.max().unwrap_or(1);
        let outs: Vec<&str> = program
            .steps
            .iter()
            .filter(|step| matches!(targets[step.kind as usize], Target::Out))
            .map(|step| program.nodes[step.node as usize].as_str())
            .collect();
        self.outlets.retain(|node, _| outs.contains(&node.as_str()));
        for node in outs {
            self.outlets.entry(node.to_string()).or_default();
        }
        let ins: Vec<&str> = program
            .steps
            .iter()
            .filter(|step| matches!(targets[step.kind as usize], Target::In))
            .map(|step| program.nodes[step.node as usize].as_str())
            .collect();
        let recorders = program.all_steps().filter_map(|step| {
            let recorder = matches!(targets[step.kind as usize], Target::Recorder);
            recorder.then(|| program.nodes[step.node as usize].as_str())
        });
        self.recorders.prepare(recorders);
        self.in_meters
            .retain(|node, _| ins.contains(&node.as_str()));
        for node in ins {
            self.in_meters.entry(node.to_string()).or_default();
        }
        self.first_out = program
            .steps
            .iter()
            .find(|step| matches!(targets[step.kind as usize], Target::Out))
            .map(|step| step.node);
        Ok(())
    }

    /// Let go of the notes each track holds on the instruments it no longer
    /// leads to, the track or the wire being gone, where the instrument
    /// stays as the same kind. It runs before the conductor forgets a track
    /// that is gone.
    fn let_go_of_left(
        &mut self,
        program: &Program,
        feeds: &HashMap<String, Vec<(String, String, usize)>>,
    ) {
        for (track, was) in &self.track_feeds {
            let offs = self.timeline.held(track);
            if offs.is_empty() {
                continue;
            }
            let now = feeds.get(track);
            for (node, kind, input) in was {
                let fed = (node.clone(), kind.clone(), *input);
                if now.is_some_and(|now| now.contains(&fed)) {
                    continue;
                }
                let stays = program.all_steps().any(|step| {
                    program.nodes[step.node as usize] == *node
                        && program.kinds[step.kind as usize] == *kind
                });
                if !stays {
                    continue;
                }
                for &off in &offs {
                    self.let_go.push((node.clone(), *input, off));
                }
            }
        }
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
            layout,
            identity: [0; 32],
            replaces: None,
            free: Vec::new(),
            shelf: Shelf::default(),
            placed: Placed::default(),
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
        // The inputs the song's lanes move hold the lanes' values for this
        // block, or their own constants where a lane does not play.
        if let Some(&(start, count)) = self.aimed.get(step.node as usize) {
            for aim in &self.aims[start as usize..(start + count) as usize] {
                let lane = aim.lane.and_then(|lane| self.timeline.lane_value(lane));
                io.set_value(aim.slot, lane.unwrap_or(aim.constant));
            }
        }
        let plan = self.plan[step.node as usize];
        let k = match plan.target {
            Target::Wasm(k) => k,
            Target::Out => {
                // The frames of all channels lie side by side. A patch with
                // several outputs hears their sum, and an output with fewer
                // channels than the patch has fills the rest with its last.
                let wide = self.channels;
                if self.first_out == Some(step.node) {
                    let more = self.output.len() + io.frames * wide;
                    self.output.resize(more, 0.0);
                }
                let start = self.output.len().saturating_sub(io.frames * wide);
                // At its volume, muted or not, and metered.
                let node = self.node_ids[step.node as usize].as_str();
                if let Some(outlet) = self.outlets.get_mut(node) {
                    outlet.hear(step, io, &mut self.output[start..], wide);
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
            Target::Notes(source) => {
                let node = &self.node_ids[step.node as usize];
                return self.notes.run(node, source, step, io);
            }
            Target::In => return self.hear_input(step, io),
            Target::Recorder => {
                let node = &self.node_ids[step.node as usize];
                return self.recorders.run(node, step, io);
            }
            Target::Transport => {
                let node = &self.node_ids[step.node as usize];
                // Whether each of its tracks is armed in this block, before
                // what it plays is worked out.
                for (track, transport, arm) in &self.track_arms {
                    if transport == node {
                        let armed = arm.is_some_and(|i| io.value(&i) >= 0.5);
                        self.timeline.arm(track, armed);
                    }
                }
                let timeline: &mut dyn crate::transport::Follower = &mut self.timeline;
                self.transports.run_with(node, step, io, Some(timeline));
                // Where it stood, for the lanes that follow it.
                if let Some(transport) = self.transports.get(node) {
                    let (now, next) = (transport.head().position, transport.position());
                    self.timeline.stood(node, now, next);
                }
                return;
            }
            // Before time starts, only its place in the mix: an output it
            // leads to starts at its level.
            Target::Track(_) if io.frames == 0 => return self.give_mix(step, io),
            Target::Track(connected) => {
                let node = &self.node_ids[step.node as usize];
                // Inputs: clock, input, arm. Outputs: notes, recording, start,
                // stop, audio, gain, pan, muted, level.
                let input = step.ins.get(1).map_or(&[][..], |i| io.events(i));
                // Copied, so that the output can be written while it is read:
                // at most one block's events, on the stack.
                let mut heard = [oj_core::Event::default(); oj_core::EVENTS_PER_BLOCK];
                let count = input.len().min(heard.len());
                heard[..count].copy_from_slice(&input[..count]);
                let armed = step.ins.get(2).is_some_and(|i| io.value(i) >= 0.5);
                let out = step.outs.first().copied();
                let mut give = |event| out.is_some_and(|slot| io.emit(slot, event));
                self.timeline
                    .play(node, connected, &heard[..count], armed, &mut give);
                if let Some(slot @ Slot::Value(_)) = step.outs.get(1).copied() {
                    io.set_value(slot, self.timeline.capturing(node) as u8 as f32);
                }
                self.give_mix(step, io);
                // Where a pass began and ended, for a recorder of sound: a
                // trigger of 1, which also carries the pass beside its
                // number, so that a recorder's take is known for its pass.
                let (start, stop) = (step.outs.get(2).copied(), step.outs.get(3).copied());
                for &(frame, begins, pass) in self.timeline.edges(node) {
                    let slot = if begins { start } else { stop };
                    if let Some(slot) = slot {
                        let event = oj_core::Event {
                            frame,
                            data: [1.0f32.to_bits(), pass, 0],
                        };
                        io.emit(slot, event);
                    }
                }
                // Its recorded sound, on both sides of `audio`.
                let rate = io.sample_rate;
                let mut sides = [[0.0f32; oj_timeline::conduct::MOST_FRAMES]; 2];
                let frames = io.frames.min(oj_timeline::conduct::MOST_FRAMES);
                let [left, right] = &mut sides;
                self.timeline
                    .sound(node, rate, &mut left[..frames], &mut right[..frames]);
                for (channel, side) in sides.iter().enumerate() {
                    let out = io.channel_out(step, 4, channel);
                    let n = out.len().min(frames);
                    out[..n].copy_from_slice(&side[..n]);
                }
                return;
            }
            Target::Worker(_) => return self.run_job(plan, step, io),
            Target::Plugin => {
                let node = &self.node_ids[step.node as usize];
                return self.plugins.run(node, step, io);
            }
            Target::Faulted => return silence(step, io),
        };
        if plan.job {
            return self.run_job(plan, step, io);
        }
        self.run_wasm(k, plan, step, io);
    }
}

impl Sandbox {
    /// Play another song from the next block on, its lanes moving the
    /// inputs they name. Not called while a block runs.
    pub fn set_song(&mut self, song: crate::timeline::Song) {
        self.timeline.set_song(song);
        self.aim();
    }

    /// Work out which inputs the song's lanes move. An input whose lane is
    /// gone is given its constant back on its next run, and kept so until
    /// the program is compiled again.
    fn aim(&mut self) {
        let mut aims: Vec<Aim> = (self.aims.iter())
            .map(|aim| Aim { lane: None, ..*aim })
            .collect();
        for (i, lane) in self.timeline.lanes().iter().enumerate() {
            let crate::timeline::Target::Input(target) = &lane.target else {
                continue;
            };
            let Some(&(node, slot, constant)) = self.movable.get(target) else {
                continue;
            };
            match aims.iter_mut().find(|a| a.slot == slot) {
                // The first lane of an input moves it.
                Some(aim) if aim.lane.is_some() => {}
                Some(aim) => aim.lane = Some(i),
                None => aims.push(Aim {
                    node,
                    slot,
                    constant,
                    lane: Some(i),
                }),
            }
        }
        aims.sort_by_key(|a| a.node);
        let mut aimed = vec![(0, 0); self.node_ids.len()];
        for (at, aim) in aims.iter().enumerate() {
            if let Some(entry) = aimed.get_mut(aim.node as usize) {
                if entry.1 == 0 {
                    entry.0 = at as u32;
                }
                entry.1 += 1;
            }
        }
        self.aims = aims;
        self.aimed = aimed;
    }

    /// Give a `timeline.track` node's place in the mix, from the song, on
    /// its `gain`, `pan` and `muted` outputs.
    fn give_mix(&self, step: &Step, io: &mut Io<'_>) {
        let node = &self.node_ids[step.node as usize];
        let mix = self.timeline.mix(node);
        let values = [
            (5, mix.gain),
            (6, mix.pan),
            (7, mix.muted as u8 as f32),
            (8, mix.level()),
        ];
        for (at, value) in values {
            if let Some(slot @ Slot::Value(_)) = step.outs.get(at).copied() {
                io.set_value(slot, value);
            }
        }
    }

    /// Run an `audio.in` node: its `audio` is the device's channel that
    /// `channel` names, counted from 1, and its `stereo` that channel and
    /// the next. A channel the device does not have is silent, except that
    /// a device with one channel is heard on both sides of `stereo`. Its
    /// `peak` and `rms` meter `audio`.
    fn hear_input(&mut self, step: &Step, io: &mut Io<'_>) {
        let block = &self.input;
        let channels = block.channels;
        let first = step.ins.first().map_or(1.0, |input| io.value(input));
        let first = (first.round() as usize).max(1) - 1;
        let read = |channel: usize, frame: usize| match channel < channels {
            true => block.samples.get(frame * channels + channel).copied(),
            false => None,
        };
        // A mono device gives the channel chosen to both sides.
        let sides = [first, if channels == 1 { first } else { first + 1 }];
        for (out, wanted) in [(0, &sides[..1]), (1, &sides[..])] {
            for (channel, &from) in wanted.iter().enumerate() {
                let into = io.channel_out(step, out, channel);
                for (frame, sample) in into.iter_mut().enumerate() {
                    *sample = read(from, frame).unwrap_or(0.0);
                }
            }
        }
        let node = self.node_ids[step.node as usize].as_str();
        let Some(meter) = self.in_meters.get_mut(node) else {
            return;
        };
        meter.take(
            0,
            (0..io.frames).map(|frame| read(first, frame).unwrap_or(0.0)),
        );
        if let Some(level) = meter.end(io.frames, 1, io.sample_rate) {
            for (slot, value) in step.outs.iter().skip(2).zip([level.peak[0], level.rms[0]]) {
                io.set_value(*slot, value);
            }
        }
    }

    /// Run one node of a loaded kind: lay out its inputs, call it, and check
    /// and publish what it wrote.
    fn run_wasm(&mut self, k: usize, plan: Plan, step: &Step, io: &mut Io<'_>) {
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
            if loaded.layout.publishes_blobs {
                loaded.shelf.clear();
            }
            let mut grown = false;
            // Blobs kept for other nodes may leave no room to grow into:
            // then this run's blobs are placed again, alone.
            for compact in [false, true] {
                if compact {
                    loaded.shelf.clear();
                }
                let have = loaded.memory.data_size(&self.store);
                let fits =
                    loaded
                        .shelf
                        .place(arena, blobs.clone(), loaded.room, &mut loaded.placed);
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
                return self.fault(step, io, &reason);
            }
        } else {
            loaded.placed.at.clear();
            loaded.placed.copy.clear();
        }
        let loaded = &self.loaded[k];
        let data = loaded.memory.data_mut(&mut self.store);
        let fresh = self.fresh;
        loaded.layout.clear_outputs(step, io, data, 0, fresh);
        loaded
            .layout
            .write_inputs(step, io, data, 0, &loaded.placed);
        // The watchdog counts whole ticks and the first may be nearly over,
        // so one more makes sure a kind is never stopped early.
        let ticks = (loaded.seconds / TICK.as_secs_f32()).ceil() as u64 + 1;
        self.store.data_mut().refused = false;
        self.store.set_epoch_deadline(ticks);
        let call = (
            plan.state as i32,
            loaded.layout.table as i32,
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
            // A kind that failed may have written over the blobs it holds.
            self.loaded[k].shelf.clear();
            return self.fault(step, io, &reason);
        }
        // Every number a kind produces is checked before anything else sees it.
        let data = loaded.memory.data(&self.store);
        let bytes = |start: usize, len: usize| data.get(start..start.checked_add(len)?);
        // Nothing of a call is published unless all of it fits: an output
        // that holds its value on failure holds the last good one.
        if !loaded.layout.fits(step, data, 0, &bytes) {
            return self.fault(
                step,
                io,
                "it published a text, picture or bytes that do not fit what it said",
            );
        }
        let outside = loaded.layout.read_outputs(step, io, data, 0, fresh, &bytes);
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
        // Every worker program is started below: in Safe Mode none is, and
        // the job fails as one whose program could not start.
        if crate::native_code_held_back() {
            self.worked[w].running = None;
            let why = format!("its worker program is {}", crate::HELD_BACK_WHY);
            return self.fault(step, io, &why);
        }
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
            Target::Wasm(k) => (self.loaded[k].identity, self.loaded[k].layout.types.clone()),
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
        // In Safe Mode a worker job fails as one whose program cannot start,
        // even when a run before kept its result: it is not looked up.
        let held = matches!(plan.target, Target::Worker(_)) && crate::native_code_held_back();
        let kept = if held {
            None
        } else {
            self.results.get(&key, &types)
        };
        match kept {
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

/// Every number value input of `program` that nothing is wired to, by
/// `node.port`: the node, where it is read and the constant it holds.
fn movable(program: &Program, library: &Library) -> HashMap<String, (u32, Slot, f32)> {
    let wired: std::collections::HashSet<u32> = (program.all_steps())
        .flat_map(|step| step.outs.iter())
        .filter_map(|slot| match slot {
            Slot::Value(v) => Some(*v),
            _ => None,
        })
        .collect();
    let mut found = HashMap::new();
    for step in program.all_steps() {
        let Some(kind) = library.kinds.get(&program.kinds[step.kind as usize]) else {
            continue;
        };
        let node = &program.nodes[step.node as usize];
        for (input, port) in step.ins.iter().zip(&kind.spec.ins) {
            let Slot::Value(v) = input.slot else { continue };
            if wired.contains(&v) {
                continue;
            }
            let constant = program.values.get(v as usize).copied().unwrap_or(0.0);
            found.insert(
                format!("{node}.{}", port.name),
                (step.node, input.slot, constant),
            );
        }
    }
    found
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
