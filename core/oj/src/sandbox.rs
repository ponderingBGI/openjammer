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
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use wasmtime::{Config, Engine, Instance, Memory, Module, Store, TypedFunc};

pub use oj_core::abi::{picture_size, MAX_BLOB, PICTURE_HEAD, RGBA8};
use oj_core::abi::{silence, Layout, Placed, Shelf, PAGE};

/// A kind only `oj make` adds to its own library, never found in a folder:
/// a node of it gives the picture `oj make` read from a file, over a wire
/// into the input it was given for. A patch cannot hold a picture itself.
pub const GIVEN_KIND: &str = "oj.given";

/// Its manifest.
pub const GIVEN_MANIFEST: &str = "kind oj.given\nhost\nout picture value picture\n";

/// Seconds one run of a node may take unless its kind says otherwise.
const PATIENCE: f32 = 0.1;
/// Seconds a job may take unless its kind says otherwise: ten minutes.
const JOB_PATIENCE: f32 = 600.0;
/// Mebibytes a kind may use for all its nodes unless it says otherwise.
const MEMORY: u32 = 256;

/// How long one run of a node of this kind may take, in seconds: its
/// `limit time`, else the host's. `OJ_JOB_SECONDS` overrides both for a job.
fn time_limit(spec: &KindSpec) -> f32 {
    if spec.job {
        job_seconds(spec, std::env::var("OJ_JOB_SECONDS").ok().as_deref())
    } else {
        spec.time_limit.unwrap_or(PATIENCE)
    }
}

fn job_seconds(spec: &KindSpec, override_seconds: Option<&str>) -> f32 {
    override_seconds
        .and_then(|s| s.parse::<f32>().ok())
        .filter(|s| s.is_finite() && *s > 0.0)
        .or(spec.time_limit)
        .unwrap_or(JOB_PATIENCE)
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

/// How often a waiting job is looked at.
const TICK: Duration = Duration::from_millis(50);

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

/// The watchdog's ticks a run of `seconds` may take. The first tick may be
/// nearly over when the run starts, so one more makes sure a run is never
/// stopped early.
fn ticks(seconds: f32) -> u64 {
    (seconds / WATCH.as_secs_f32()).ceil() as u64 + 1
}

/// How long the inputs of a live node (`live <node> on`) must stay as they
/// are before the engine presses it by itself. Longer than the gap between
/// two keys of someone typing (about 100 to 300 ms) and than a slider's
/// ticks, so that a word or a drag asks one job at its end; short enough
/// that the job seems to follow the hand once it rests.
pub const LIVE_PAUSE: Duration = Duration::from_millis(600);

struct Loaded {
    memory: Memory,
    process: TypedFunc<(i32, i32, i32, f32), ()>,
    /// `oj_kept(state)`, which a module may export: called on a node's
    /// state when it is the state the module this one replaced left.
    kept: Option<TypedFunc<i32, ()>>,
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
    /// Its kind.
    kind: String,
    /// Whether its kind is written (see [`crate::kinds::Found::written`]):
    /// this version runs only while it is allowed here.
    written: bool,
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
    /// A job run by a worker that this computer has not allowed yet: each
    /// job fails with the reason that has this index, which says how to
    /// allow it. Only where the sandbox is told to run such a patch.
    NotAllowed(usize),
    /// A node of a written kind (see [`crate::kinds::Found::written`]) whose
    /// version this computer has not allowed: it plays nothing, or lets its
    /// sound through with `fail=bypass`, until it is allowed. The reason has
    /// this index. Only where the sandbox is told to run such a patch.
    Unallowed(usize),
    /// A node of a plugin kind, run by a plugin host process.
    Plugin,
    /// `oj make`'s [`GIVEN_KIND`]: gives the picture it was handed.
    Given,
    /// The host's `picture.file`: gives the picture a PNG or JPEG file it
    /// is given holds (see [`crate::picture_file`]).
    File,
    /// The host's `video.in` (true) and `video.out`: live video from a
    /// camera or another program, and to one (see [`crate::video`]).
    Video(bool),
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
    /// The job it runs now, beside the engine, in a live sandbox.
    job: Option<InFlight>,
}

/// A job a worker runs beside the engine, for one node.
struct InFlight {
    node: String,
    kind: String,
    /// The key its result is kept under.
    key: [u8; 32],
    /// The inputs it runs with.
    seen: Seen,
    /// The same, named, for the record of the job.
    inputs: Vec<(String, String, Kept)>,
    /// The files its pictures came from, as they were when it began: a
    /// pressed job runs to its end when a photo changes meanwhile.
    via: Vec<(String, String, [u8; 32])>,
    started: Instant,
    /// When it was stopped, in seconds after it started: its worker is
    /// ended, and the node is told at its next run.
    stopped: Option<f64>,
    /// What it last said of how far it is.
    amount: f32,
    word: Option<String>,
}

/// What is told of jobs as it happens (see [`Sandbox::on_job`]).
pub type TellJobs = Box<dyn FnMut(&JobNews) + Send>;

/// The ports of a job kind by name and type: its inputs, and the outputs
/// its manifest lists.
type JobPorts = (Vec<(String, String)>, Vec<(String, String)>);

/// A job that waits for its kind's worker, which runs another node's.
struct Queued {
    seen: Seen,
    key: [u8; 32],
    /// Whether the engine pressed it, for a live node (see
    /// [`Sandbox::latch`]): `live <node> off` takes it back.
    auto: bool,
}

/// A value a job was given or gave.
#[derive(Clone, Debug, PartialEq)]
pub enum Kept {
    /// A number.
    Number(f32),
    /// A colour.
    Colour([f32; 4]),
    /// A text, a picture or other bytes.
    Blob(Blob),
}

/// What a job that ran, or was answered from kept results, was given and
/// gave.
#[derive(Clone, Debug)]
pub struct JobRecord {
    /// The node, as the engine names it (`voice/gen` inside a kind made of
    /// a patch).
    pub node: String,
    /// Its kind.
    pub kind: String,
    /// The hash of everything the kind is made of: its version.
    pub version: [u8; 32],
    /// The key its result is kept under: the version, the inputs and the
    /// sample rate.
    pub key: [u8; 32],
    /// Each input: its port, its type and its value.
    pub inputs: Vec<(String, String, Kept)>,
    /// Each output the manifest lists: its port, its type and its value.
    pub outputs: Vec<(String, String, Kept)>,
    /// How long it took. An answer from kept results takes no time.
    pub seconds: f64,
    /// Whether it was answered from kept results instead of running.
    pub kept: bool,
    /// Each picture input that a `picture.file` node gave: the input, that
    /// node, and the hash of the file it read. Setting the node's `file`
    /// to that blob again gives the same picture, so the result is found.
    pub via: Vec<(String, String, [u8; 32])>,
}

/// A `picture.file` node: the file it was given and the picture it gives.
struct FileNode {
    /// The bytes it was last given.
    given: Blob,
    /// The hash of the file its picture was read from.
    hash: Option<[u8; 32]>,
    /// The picture it gives now, to know it again among a job's inputs.
    picture: Blob,
    /// The number of the read [`crate::picture_file::Reader`] does for it
    /// now, or 0.
    reading: u64,
    /// What was made of its bytes (with their hash), to be given at the
    /// node's next run.
    ready: Option<([u8; 32], crate::picture_file::Made)>,
}

/// What happened to a job, as it happens. `node` is the node as the
/// engine names it, `kind` its kind and `version` the kind's version hash.
#[derive(Clone, Debug)]
pub enum JobNews {
    /// It waits: its turn, while its kind's worker runs another node's
    /// job (a served patch only); the bytes of a `blob:` constant it is
    /// made from, which are not here yet; or a press, its kind costs a run
    /// and nothing kept answers its inputs. Said once, when it begins to
    /// wait.
    Waiting {
        /// The node.
        node: String,
        /// What it waits for.
        waits: Waits,
    },
    /// A worker began it.
    Started {
        /// The node.
        node: String,
        /// Its kind.
        kind: String,
    },
    /// Its worker said how far it is, and maybe a word for what it does.
    Progress {
        /// The node.
        node: String,
        /// How far, from 0 to 1.
        amount: f32,
        /// What it is doing, in a word of letters.
        word: Option<String>,
    },
    /// A sample of the work so far. Never a port or part of a result.
    Preview {
        /// The node.
        node: String,
        /// The worker's picture.
        picture: crate::worker::Preview,
    },
    /// It ran, or was answered from kept results.
    Finished(Box<JobRecord>),
    /// It failed, with the reason.
    Failed {
        /// The node.
        node: String,
        /// Its kind.
        kind: String,
        /// The kind's version.
        version: [u8; 32],
        /// How long it ran.
        seconds: f64,
        /// Why, as a person reads it.
        reason: String,
    },
    /// It was stopped before it finished: its result is not kept.
    Stopped {
        /// The node.
        node: String,
        /// Its kind.
        kind: String,
        /// The kind's version (zero for a job that only waited).
        version: [u8; 32],
        /// How long it ran.
        seconds: f64,
    },
    /// A plan only: it would run, nothing kept answering it.
    Would {
        /// The node.
        node: String,
        /// Its kind.
        kind: String,
        /// The kind's version.
        version: [u8; 32],
        /// The key looked up, unless the kind is not allowed yet.
        key: Option<[u8; 32]>,
    },
}

/// What a job waits for (see [`JobNews::Waiting`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waits {
    /// Its worker, busy with another node's job.
    Worker,
    /// The bytes of a `blob:` constant it is made from.
    Missing,
    /// A press (`make <node>`): its kind costs a run, so a served patch
    /// runs it only when a person asks.
    Press,
}

/// What a press (`make <node>`) came to, once the node ran with the inputs
/// it was pressed for (see [`Sandbox::press`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pressed {
    /// A job began for them.
    Started,
    /// It waits for its worker, busy with another node's job (or with
    /// this node's pressed job for the inputs it had), and runs next; or it
    /// came to nothing within a few seconds and runs once it can (see
    /// [`Sandbox::presses_late`]).
    Waiting,
    /// It waits for the bytes of a blob and runs once they come, still
    /// pressed.
    Missing,
    /// A kept result answered them: no job ran.
    Kept,
    /// A job for these very inputs runs already: none more began.
    Running,
    /// The node's outputs are for these inputs already: nothing began.
    Done,
    /// Its inputs changed before a job began: the press is let go, and the
    /// node waits for another.
    Dropped,
    /// The job could not begin (its program could not start, or its kind
    /// is not allowed): the job's failure says why.
    Failed,
    /// `cancel` took the press back before a job began.
    Stopped,
    /// The node is gone, or no longer a worker's job.
    Gone,
}

impl Pressed {
    /// How a served patch says it, after `making <node>`.
    pub fn word(self) -> &'static str {
        match self {
            Pressed::Started => "started",
            Pressed::Waiting => "waiting",
            Pressed::Missing => "waiting missing",
            Pressed::Kept => "kept",
            Pressed::Running => "running",
            Pressed::Done => "done",
            Pressed::Dropped => "waiting press",
            Pressed::Failed => "failed",
            Pressed::Stopped => "stopped",
            Pressed::Gone => "gone",
        }
    }
}

/// A press waiting for its node's next run (see [`Sandbox::press`]).
struct Arm {
    /// The inputs it is for: none until the node next runs, when it takes
    /// the ones the node has then, after every edit asked before the press.
    seen: Option<Seen>,
    /// Whether it was bound while bytes the node is made from were not
    /// here: then only its numbers and texts hold it, since the pictures
    /// change once the bytes come.
    lacked: bool,
    /// Whether what it came to was said already (it waits for bytes, or
    /// for its worker, or was a while coming to anything).
    told: bool,
    /// When it was pressed.
    since: Instant,
    /// The jobs above it that the same press armed: it runs once they are
    /// done, with what they made, and is let go when one of them fails, is
    /// stopped or is let go.
    after: Vec<String>,
    /// Which of its inputs come from those jobs (numbers, then blobs, in
    /// the order of [`Seen`]), or from a picture file read when it was
    /// bound: they may change before it runs, the others may not.
    loose: (Vec<bool>, Vec<bool>),
    /// Whether some of [`Arm::loose`] are for picture files read when it
    /// was bound: once they are read it is bound to what they gave.
    deferred: bool,
    /// What else reaches its inputs on the way from the jobs above it,
    /// as it was when it was bound: the other inputs of the nodes between
    /// (a text one of them joins to a job's words). Nobody confirmed a
    /// change of those, so the press is let go when one changes.
    fixed: Option<Seen>,
    /// Whether the engine pressed it, for a live node.
    auto: bool,
}

/// The inputs a job node last ran with, to see cheaply that nothing changed.
#[derive(Clone)]
struct Seen {
    /// The version of the kind that ran: a rebuilt kind runs again.
    identity: [u8; 32],
    numbers: Vec<u32>,
    blobs: Vec<Blob>,
}

/// How many pictures made elsewhere wait for their node at once.
const MOST_BROUGHT: usize = 32;

/// How many bytes of results are held in memory at once.
const RESULTS_BYTES: usize = 256 << 20;

/// The results of jobs, each under the hash of the kind and the inputs that
/// produced it. The same request is answered from here without running.
#[derive(Default)]
pub struct Results {
    /// The folder results are also kept in, so that they outlive a run.
    pub dir: Option<PathBuf>,
    /// The history beside a served patch (`<patch>.results`), asked when
    /// neither memory nor [`Results::dir`] holds a result: a node's earlier
    /// takes travel with the patch, so going back to one costs nothing on
    /// another computer, or after the shared folder was cleared.
    pub history: Option<PathBuf>,
    kept: HashMap<[u8; 32], Vec<Kept>>,
    /// The keys in the order they were taken in, and the bytes they hold.
    order: std::collections::VecDeque<[u8; 32]>,
    bytes: usize,
    /// How many jobs ran.
    pub ran: usize,
    /// How many were answered from the results instead.
    pub reused: usize,
    /// Reads and writes the folders beside the engine, in a served patch.
    keeper: Option<Keeper>,
    /// The keys being looked for in the folders now.
    looking: HashSet<[u8; 32]>,
    /// The keys the folders did not hold when they were looked for.
    absent: HashSet<[u8; 32]>,
    /// Keys made beside the engine since, by node and the number of the
    /// ask (see [`Results::make_key`]).
    keyed: Vec<(String, u64, [u8; 32])>,
    /// Holds the thread before each key it makes, until told to go on: for
    /// the tests, which make a key arrive late without timing it.
    #[cfg(test)]
    gate: Option<std::sync::mpsc::Receiver<()>>,
}

impl Results {
    /// Open the shared results before the first tick. A plan only looks.
    pub(crate) fn open(&mut self, plan: bool) {
        self.dir = crate::results_dir();
        if !plan {
            crate::worker::sweep_stale(self.dir.as_deref());
        }
    }

    /// The result kept under `key`, of these output types. In memory, it is
    /// given at once. Otherwise the folders are read: at once for a render
    /// or `oj make` (`live` false, they wait for jobs anyway), and beside
    /// the engine in a served patch, which is never held up by a file:
    /// there the answer is [`Found::Later`] until they have been read.
    fn get(&mut self, key: &[u8; 32], types: &[&str], live: bool) -> Found {
        if let Some(kept) = self.kept.get(key) {
            return Found::Kept(kept.clone());
        }
        if self.dir.is_none() && self.history.is_none() {
            return Found::No;
        }
        if live {
            self.settle();
            if let Some(kept) = self.kept.get(key) {
                return Found::Kept(kept.clone());
            }
            if self.absent.remove(key) {
                return Found::No;
            }
            if self.looking.contains(key) {
                return Found::Later;
            }
            self.start_keeper();
            let types = types.iter().map(|t| t.to_string()).collect();
            let task = Task::Look(*key, types, self.dir.clone(), self.history.clone());
            if self
                .keeper
                .as_ref()
                .is_some_and(|k| k.ask.send(task).is_ok())
            {
                self.looking.insert(*key);
                return Found::Later;
            }
        }
        match look(self.dir.as_deref(), self.history.as_deref(), key, types) {
            Some(kept) => {
                self.keep(*key, kept.clone());
                Found::Kept(kept)
            }
            None => Found::No,
        }
    }

    /// Take in what the folders were found to hold since.
    fn settle(&mut self) {
        let Some(keeper) = &self.keeper else {
            return;
        };
        let answers: Vec<Answer> = keeper.answers.try_iter().collect();
        for answer in answers {
            let (key, found) = match answer {
                Answer::Keyed(node, serial, key, found) => {
                    self.keyed.push((node, serial, key));
                    match found {
                        Some(found) => (key, found),
                        None => continue,
                    }
                }
                Answer::Found(key, found) => {
                    self.looking.remove(&key);
                    (key, found)
                }
            };
            match found {
                // One already in memory is the same, and stays.
                Some(kept) if !self.kept.contains_key(&key) => self.keep(key, kept),
                Some(_) => {}
                None => {
                    // Asked again only after a job ran for it: bounded.
                    if self.absent.len() >= 4096 {
                        self.absent.clear();
                    }
                    self.absent.insert(key);
                }
            }
        }
    }

    /// Have a job's key made beside the engine, and its result looked for
    /// (see [`Results::keyed`]). False when there is no thread for it.
    fn make_key(&mut self, ask: KeyAsk) -> bool {
        self.start_keeper();
        let task = Task::Key(Box::new(ask), self.dir.clone(), self.history.clone());
        self.keeper
            .as_ref()
            .is_some_and(|k| k.ask.send(task).is_ok())
    }

    /// Start the thread beside the engine, unless it runs already.
    fn start_keeper(&mut self) {
        if self.keeper.is_some() {
            return;
        }
        #[cfg(test)]
        {
            self.keeper = Keeper::start(self.gate.take());
        }
        #[cfg(not(test))]
        {
            self.keeper = Keeper::start();
        }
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

    /// Keep a result that was just made: in memory, and in
    /// [`Results::dir`] so that it outlives the run, written beside the
    /// engine when `live`.
    fn put(&mut self, key: [u8; 32], kept: Vec<Kept>, live: bool, resume: bool) {
        self.absent.remove(&key);
        if let Some(dir) = self.dir.clone() {
            if live {
                self.start_keeper();
            }
            let task = Task::Write(dir.clone(), key, kept.clone(), resume);
            let handed = live
                && self
                    .keeper
                    .as_ref()
                    .is_some_and(|k| k.ask.send(task).is_ok());
            if !handed {
                write(&dir, &key, &kept, resume);
            }
        }
        self.keep(key, kept);
    }
}

/// What the results hold for a key.
enum Found {
    /// This result.
    Kept(Vec<Kept>),
    /// None: the job runs.
    No,
    /// Not known yet: the folders are being read.
    Later,
}

/// The key a job's result is kept under: a hash of its kind's version, the
/// sample rate (a kind is told it, so a result may depend on it), and every
/// input.
fn job_key(identity: &[u8; 32], rate: f32, seen: &Seen) -> [u8; 32] {
    key_of(identity, rate, &seen.numbers, &seen.blobs)
}

fn key_of(identity: &[u8; 32], rate: f32, numbers: &[u32], blobs: &[Blob]) -> [u8; 32] {
    let mut key = hash::Sha256::default();
    key.piece(identity);
    key.update(&rate.to_le_bytes());
    for number in numbers {
        key.update(&number.to_le_bytes());
    }
    for blob in blobs {
        key.piece(blob);
    }
    key.finish()
}

/// A job's key to be made beside the engine, and its result looked for in
/// the folders (unless `look` is false). `serial` numbers the ask: the
/// answer is taken only by the ask its node made last.
struct KeyAsk {
    node: String,
    serial: u64,
    identity: [u8; 32],
    rate: f32,
    numbers: Vec<u32>,
    blobs: Vec<Blob>,
    types: Vec<String>,
    look: bool,
}

/// What [`Keeper`] is asked: make a job's key (and look for its result),
/// look for a result (its key, its output types, the shared folder and the
/// history), or write one into the folder.
enum Task {
    Key(Box<KeyAsk>, Option<PathBuf>, Option<PathBuf>),
    Look([u8; 32], Vec<String>, Option<PathBuf>, Option<PathBuf>),
    Write(PathBuf, [u8; 32], Vec<Kept>, bool),
}

/// What [`Keeper`] answers: a job's key for its node and the number of its
/// ask (with what the folders hold for it, when looked for), or what they
/// hold for a key.
enum Answer {
    Keyed(String, u64, [u8; 32], Option<Option<Vec<Kept>>>),
    Found([u8; 32], Option<Vec<Kept>>),
}

/// Reads and writes kept results on a thread of its own, for a served
/// patch: a result's file can be hundreds of megabytes, and the engine's
/// thread reads and writes no file.
struct Keeper {
    ask: std::sync::mpsc::Sender<Task>,
    answers: std::sync::mpsc::Receiver<Answer>,
}

impl Keeper {
    /// Start the thread. None when no thread can be made.
    fn start(#[cfg(test)] gate: Option<std::sync::mpsc::Receiver<()>>) -> Option<Keeper> {
        let (ask, asked) = std::sync::mpsc::channel::<Task>();
        let (answer, answers) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("oj-results".to_string())
            .spawn(move || {
                for task in asked {
                    let told = match task {
                        Task::Key(ask, dir, history) => {
                            #[cfg(test)]
                            if let Some(gate) = &gate {
                                let _ = gate.recv();
                            }
                            let key = key_of(&ask.identity, ask.rate, &ask.numbers, &ask.blobs);
                            drop(ask.blobs);
                            let types: Vec<&str> = ask.types.iter().map(String::as_str).collect();
                            let found = (ask.look)
                                .then(|| look(dir.as_deref(), history.as_deref(), &key, &types));
                            answer.send(Answer::Keyed(ask.node, ask.serial, key, found))
                        }
                        Task::Look(key, types, dir, history) => {
                            let types: Vec<&str> = types.iter().map(String::as_str).collect();
                            let found = look(dir.as_deref(), history.as_deref(), &key, &types);
                            answer.send(Answer::Found(key, found))
                        }
                        Task::Write(dir, key, kept, resume) => {
                            write(&dir, &key, &kept, resume);
                            Ok(())
                        }
                    };
                    if told.is_err() {
                        break;
                    }
                }
            })
            .ok()?;
        Some(Keeper { ask, answers })
    }
}

/// The result kept under `key` in the shared folder `dir`, or else in the
/// history beside the patch, of these output types; None when neither has
/// one that fits.
fn look(
    dir: Option<&std::path::Path>,
    history: Option<&std::path::Path>,
    key: &[u8; 32],
    types: &[&str],
) -> Option<Vec<Kept>> {
    // A file can be damaged or changed by hand, so it is checked like
    // anything else from outside: a result that does not fit is not one.
    let file = dir.map(|dir| dir.join(hash::hex(key)));
    let Some(bytes) = file.and_then(|file| std::fs::read(file).ok()) else {
        return crate::history::recall(history?, key, types);
    };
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
    rest.is_empty().then_some(kept)
}

/// Write a result into the folder `dir` under its key. Written beside its
/// name and moved into place, so a reader never finds half a result. A
/// result that cannot be written is only not kept.
fn write(dir: &std::path::Path, key: &[u8; 32], kept: &[Kept], resume: bool) {
    use std::io::Write;
    let file = dir.join(hash::hex(key));
    // A single output can be hundreds of MiB. Write it from the blob
    // the job already holds, keeping the same length-prefixed format.
    let write = |file: &mut std::fs::File| {
        let mut part = |body: &[u8]| {
            file.write_all(&(body.len() as u64).to_le_bytes())?;
            file.write_all(body)
        };
        for item in kept {
            match item {
                Kept::Number(v) => part(&v.to_le_bytes())?,
                Kept::Colour(c) => part(c.map(f32::to_le_bytes).as_flattened())?,
                Kept::Blob(blob) => part(blob)?,
            }
        }
        Ok(())
    };
    let written =
        std::fs::create_dir_all(dir).and_then(|()| crate::blobs::write_with(dir, &file, write));
    // A failed write must not cost the worker its last checkpoint.
    if resume && written.is_ok() {
        crate::worker::work::finished(dir, key);
    }
}

/// The sandbox: a [`Runner`] for the core's engine.
pub struct Sandbox {
    engine: Engine,
    store: Store<Limits>,
    max_block: usize,
    /// Modules compiled before a node asked for them, by the hash of what
    /// they were compiled from ([`Sandbox::compile_ahead`]).
    compiled: Arc<Mutex<HashMap<[u8; 32], Module>>>,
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
    /// The `audio.out` node that runs first in a block among those heard
    /// on the main output. It starts the block's samples and every other
    /// one adds to them.
    first_out: Option<u32>,
    /// The `audio.out` nodes of the prepared program, by node index, in the
    /// order they run.
    out_nodes: Vec<u32>,
    /// Which `audio.out` nodes play on a device of their own, by node id:
    /// the index of their bus in [`Sandbox::buses`]. Whoever serves the
    /// patch says so ([`Sandbox::route`]); a render routes nothing.
    routes: HashMap<String, usize>,
    /// What the routed `audio.out` nodes received, one bus a device, laid
    /// out as [`Sandbox::output`] is, [`Sandbox::channels`] wide.
    pub buses: Vec<Vec<f32>>,
    /// The bus of each routed `audio.out` node, by node index, and the node
    /// of each bus that runs first in a block.
    out_bus: HashMap<u32, usize>,
    bus_first: Vec<Option<u32>>,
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
    /// Each `timeline.track` node with the transport it follows and its
    /// `arm` input, said to the conductor before the transport runs.
    track_arms: Vec<(String, String, Option<oj_core::Input>)>,
    /// What each `timeline.track` node leads to, and the notes a track node
    /// or wire taken away left on, to let go of on the instrument itself:
    /// whoever prepared the program gives them to its engine.
    pub left: oj_timeline::host::Left,
    /// The value inputs the song's lanes move.
    aims: oj_timeline::host::Aims,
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
    /// Whether worker jobs run beside the engine instead of holding it:
    /// a served patch. A node then shows `busy` and `progress` while its
    /// job runs, and its outputs keep what they had until it is done.
    pub live: bool,
    /// Whether a patch with a worker that is not allowed is refused, as a
    /// render refuses it. When not, its nodes are there and their jobs fail
    /// with how to allow the kind, so that a served patch can show them.
    pub refuse_unallowed: bool,
    /// A plan only: a job that kept results do not answer is not run, and
    /// [`JobNews::Would`] says it would be.
    pub plan_only: bool,
    /// Each job node runs at most once, as `oj make` evaluates its patch
    /// once: later changes of its inputs do not run it again.
    pub once: bool,
    /// The picture each node of the kind [`GIVEN_KIND`] gives, by node:
    /// `oj make image=@file.png`. A patch itself cannot name a picture.
    pub given: HashMap<String, Blob>,
    /// Set from anywhere to stop the jobs that run and start no more.
    pub halt: Arc<AtomicBool>,
    /// Whether [`Sandbox::job_news`] is filled.
    pub keep_news: bool,
    /// What happened to jobs since whoever reads it last emptied it.
    pub job_news: Vec<JobNews>,
    /// In a served patch only, the latest preview until the node starts
    /// another job or goes away. Independent of queued notifications.
    pub(crate) previews: HashMap<String, crate::worker::Preview>,
    /// Kinds whose next new node has its picture already, and that picture
    /// (see [`Sandbox::bring`]), the latest last.
    brought: Vec<(String, Blob)>,
    /// Told everything that happens to a job as it happens, also while the
    /// engine waits for one.
    pub on_job: Option<TellJobs>,
    /// The reasons of the [`Target::NotAllowed`] nodes.
    refusals: Vec<String>,
    /// The kind of each node of the program.
    kind_of: Vec<String>,
    /// The ports of each job kind, by name and type: its inputs and the
    /// outputs its manifest lists.
    job_ports: HashMap<String, JobPorts>,
    /// Jobs that wait for their worker, by node.
    queued: HashMap<String, Queued>,
    /// In [`Sandbox::once`] mode, the nodes each job comes after: a job is
    /// not run when one of them failed or was stopped.
    pub upstream: HashMap<String, Vec<String>>,
    /// The nodes that failed or were stopped, in [`Sandbox::once`] mode.
    ended_badly: HashSet<String>,
    /// In [`Sandbox::once`] mode, the nodes that are not jobs and were
    /// silenced, each with what [`Sandbox::faults`] says of it.
    pub silenced: Vec<(String, String)>,
    /// Nodes whose `busy` goes back to 0 at their next run: a job that
    /// waited was stopped.
    settle: HashSet<String>,
    /// The `picture.file` nodes, by node.
    files: HashMap<String, FileNode>,
    /// Reads their files beside the engine, in a live sandbox; started
    /// when a file is first given.
    reader: Option<crate::picture_file::Reader>,
    /// How many reads were asked of it: each read's number.
    file_reads: u64,
    /// The `video.in` and `video.out` nodes of a live sandbox.
    videos: crate::video::Videos,
    /// For each job node, by its index: the inputs set to a `blob:`
    /// constant that it or a node before it reads. A job is not asked
    /// while one of them lacks its bytes (see [`Sandbox::lacks_bytes`]).
    stored_before: Vec<Vec<Slot>>,
    /// The jobs that wait for the bytes of a blob, by node.
    lacking: HashSet<String>,
    /// The key of each job node's inputs that is being made beside the
    /// engine (see [`KeyAsk`]), by node, with the number of its ask and the
    /// inputs it is made of. Only the answer to that ask is taken: one to
    /// an earlier ask is for inputs the node had before.
    keying: HashMap<String, (u64, Seen)>,
    /// How many keys were asked for beside the engine: each ask's number.
    key_asks: u64,
    /// The keys made for jobs that are not answered yet, by node, with the
    /// inputs they were made of: not hashed again meanwhile.
    keys: HashMap<String, (Seen, [u8; 32])>,
    /// The nodes of a kind that costs a run that wait for a press, in a
    /// served patch, with the inputs they wait with and their key: nothing
    /// kept answered those, and no job runs for them until a press.
    held: HashMap<String, (Seen, [u8; 32])>,
    /// The presses not yet come to anything, by node.
    armed: HashMap<String, Arm>,
    /// What presses came to, for whoever pressed: by node, in order.
    pub pressed: Vec<(String, Pressed)>,
    /// The nodes whose last job, for the inputs they last ran with, failed
    /// or was stopped: a press runs them again.
    unfinished: HashSet<String>,
    /// For each node of the program, by its index: the nodes that read
    /// what it gives, by their index (a wire is a slot one writes and the
    /// others read).
    feeds: Vec<Vec<u32>>,
    /// For each node, by its index, and each of its inputs: the node that
    /// gives it, if a node does.
    given_by: Vec<Vec<Option<u32>>>,
    /// For each node, by its index: its inputs.
    ins_of: Vec<Vec<oj_core::Input>>,
    /// For each node, by its index: the workers' jobs above it.
    jobs_above: Vec<Vec<u32>>,
    /// The nodes waiting for jobs above them that the same press armed
    /// (see [`Arm::after`]): said `waiting`, busy.
    behind: HashSet<String>,
    /// How the last job of each node armed by a press ended, or what its
    /// press came to without a job: well (it made, or a kept result or its
    /// outputs answered) or not. The nodes after it read this.
    ended: HashMap<String, bool>,
    /// The live nodes: each is pressed by the engine itself once its inputs
    /// changed and then stayed as they are for [`LIVE_PAUSE`]. Set by the
    /// host only (`live <node> on`), never by the patch.
    pub latched: HashSet<String>,
    /// For each live node: since when its inputs are as they are now.
    still: HashMap<String, (Instant, Seen)>,
    /// Tests: time moved on by hand, for the pause of live nodes.
    #[cfg(test)]
    clock: Duration,
    /// Tests: every worker kind is taken as allowed, with no grants file
    /// (which is the whole process's).
    #[cfg(test)]
    allow_workers: bool,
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
                std::thread::sleep(WATCH);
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
            compiled: Arc::default(),
            loaded: Vec::new(),
            by_kind: HashMap::new(),
            states: HashMap::new(),
            plan: Vec::new(),
            node_ids: Vec::new(),
            output: Vec::new(),
            first_out: None,
            out_nodes: Vec::new(),
            routes: HashMap::new(),
            buses: Vec::new(),
            out_bus: HashMap::new(),
            bus_first: Vec::new(),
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
            track_arms: Vec::new(),
            left: oj_timeline::host::Left::default(),
            aims: oj_timeline::host::Aims::default(),
            plugins: crate::plugins::Hosts::new(max_block),
            results: Results::default(),
            seen: HashMap::new(),
            fresh: false,
            worked: Vec::new(),
            worked_by_kind: HashMap::new(),
            watchdog_stop: stop,
            live: false,
            given: HashMap::new(),
            refuse_unallowed: true,
            plan_only: false,
            once: false,
            // Ctrl-C and SIGTERM stop the jobs of a command that hears them.
            halt: crate::stop_flag(),
            keep_news: false,
            job_news: Vec::new(),
            previews: HashMap::new(),
            brought: Vec::new(),
            on_job: None,
            refusals: Vec::new(),
            kind_of: Vec::new(),
            job_ports: HashMap::new(),
            queued: HashMap::new(),
            upstream: HashMap::new(),
            ended_badly: HashSet::new(),
            silenced: Vec::new(),
            settle: HashSet::new(),
            files: HashMap::new(),
            reader: None,
            file_reads: 0,
            videos: Default::default(),
            stored_before: Vec::new(),
            lacking: HashSet::new(),
            keying: HashMap::new(),
            key_asks: 0,
            keys: HashMap::new(),
            held: HashMap::new(),
            armed: HashMap::new(),
            pressed: Vec::new(),
            unfinished: HashSet::new(),
            feeds: Vec::new(),
            given_by: Vec::new(),
            ins_of: Vec::new(),
            jobs_above: Vec::new(),
            behind: HashSet::new(),
            ended: HashMap::new(),
            latched: HashSet::new(),
            still: HashMap::new(),
            #[cfg(test)]
            clock: Duration::ZERO,
            #[cfg(test)]
            allow_workers: false,
        })
    }

    /// Load the kinds `program` uses and give every node its state. A node
    /// that already has state keeps it, so editing a patch never resets what
    /// is playing.
    ///
    /// A note a `timeline.track` node holds on, on an instrument that stays,
    /// is let go of when the node or its wire to the instrument goes: it is
    /// kept in [`Sandbox::left`] for the engine to be given.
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
        // The reasons of the nodes that may not run, taken only with the
        // plan they belong to: a prepare that stops half way leaves those of
        // the plan that runs.
        let mut refusals: Vec<String> = Vec::new();
        // The source of each written kind is read once, here: the version
        // whose grant is looked up is the text that is built and run.
        let written = library.held_written(&program.kinds);
        let lib_of = |id: &str| match written.kinds.contains_key(id) {
            true => &written,
            false => library,
        };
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
                (None, _) if id == GIVEN_KIND => Target::Given,
                (None, _) if id == "picture.file" => Target::File,
                (None, _) if id == "video.in" => Target::Video(true),
                (None, _) if id == "video.out" => Target::Video(false),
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
                    #[cfg(test)]
                    let allowed = self.allow_workers || library.allowed(id)?;
                    #[cfg(not(test))]
                    let allowed = library.allowed(id)?;
                    if !allowed {
                        let needs: Vec<String> = found
                            .spec
                            .needs
                            .iter()
                            .map(|(what, detail)| format!("{what} {detail}").trim().to_string())
                            .collect();
                        let why = format!(
                            "kind '{id}' is run by a program on this computer ('{}'){}. \
                             If you trust this version of it, allow it with: oj grant {id}",
                            found.spec.worker.join(" "),
                            if needs.is_empty() {
                                String::new()
                            } else {
                                format!(" and needs: {}", needs.join("; "))
                            }
                        );
                        if self.refuse_unallowed {
                            return Err(why);
                        }
                        refusals.push(why);
                        targets.push(Target::NotAllowed(refusals.len() - 1));
                        continue;
                    }
                    let worked = Worked {
                        spec: found.spec.clone(),
                        dir: dir.clone(),
                        identity,
                        folder,
                        allowed: crate::worker::Allowed::from_needs(&found.spec.needs)?,
                        running: None,
                        job: None,
                    };
                    // A changed worker is another program: the old one stops.
                    let at = match self.worked_by_kind.get(id) {
                        Some(&at) if self.worked[at].identity == identity => at,
                        Some(&at) => {
                            let old = std::mem::replace(&mut self.worked[at], worked);
                            if let Some(job) = old.job.filter(|job| job.stopped.is_none()) {
                                let seconds = job.started.elapsed().as_secs_f64();
                                self.news(JobNews::Stopped {
                                    node: job.node,
                                    kind: job.kind,
                                    version: old.identity,
                                    seconds,
                                });
                            }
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
                // A written kind runs only once this version of it is
                // allowed, as a worker does; a grant taken back stops it at
                // the next block.
                (Some(_), old) if found.written() && !self.allowed_written(&written, id)? => {
                    // A program that does not build says so first: there
                    // is nothing to allow in it yet. The patch then keeps
                    // the program it runs, as for any kind that does not
                    // build, unless that runs a version of this kind that
                    // is no longer allowed: it stops, as a revoke says.
                    // One the compiler here builds only once it is allowed
                    // waits for that, as one that builds does.
                    let built = match written.built_only_once_allowed(id) {
                        true => Ok(()),
                        false => written.wasm(id).map(drop),
                    };
                    let why = match built {
                        Ok(()) => format!(
                            "kind '{id}' was written (its {}) and runs only once this version \
                             of it is allowed. If you trust it, allow it with: oj grant {id}",
                            found.body()
                        ),
                        Err(why) if self.refuse_unallowed => return Err(why),
                        Err(why) => match old.map(|k| self.loaded[k].identity) {
                            Some(running) if !self.written_granted(id, &running) => why,
                            _ => return Err(why),
                        },
                    };
                    if self.refuse_unallowed {
                        return Err(why);
                    }
                    refusals.push(why);
                    Target::Unallowed(refusals.len() - 1)
                }
                (Some(_), Some(k)) if self.loaded[k].identity == lib_of(id).identity(id)? => {
                    Target::Wasm(k)
                }
                // A kind that is new, or whose files changed since it was
                // loaded. The changed one takes the place of the old between
                // two blocks, and its nodes keep their state when the new
                // source lays it out in as many bytes. A written kind is
                // built from the text whose grant was looked up.
                (Some(_), old) => {
                    let from = lib_of(id);
                    let (wasm, _) = from.wasm(id)?;
                    let mut loaded = self.load(id, &wasm, &found.spec)?;
                    loaded.identity = from.identity(id)?;
                    if found.written() {
                        loaded.written = true;
                        loaded.seconds = loaded.seconds.min(WRITTEN_PATIENCE);
                    }
                    loaded.replaces = old;
                    self.loaded.push(loaded);
                    self.by_kind.insert(id.clone(), self.loaded.len() - 1);
                    Target::Wasm(self.loaded.len() - 1)
                }
            });
        }
        self.node_ids = program.nodes.clone();
        self.refusals = refusals;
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
            // Said each time the patch is prepared while it waits, so that
            // whoever shows the node knows why it is quiet.
            if let Target::Unallowed(r) = target {
                let node = &program.nodes[step.node as usize];
                self.faults
                    .push(format!("node '{node}' waits: {}", self.refusals[r]));
            }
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
        self.previews.retain(|node, _| here.contains(node.as_str()));
        self.files.retain(|node, _| here.contains(node.as_str()));
        let videos: HashSet<&str> = program
            .all_steps()
            .filter(|step| matches!(targets[step.kind as usize], Target::Video(_)))
            .map(|step| program.nodes[step.node as usize].as_str())
            .collect();
        self.videos.retain(|node| videos.contains(node));
        self.lacking.retain(|node| here.contains(node.as_str()));
        self.keying.retain(|node, _| here.contains(node.as_str()));
        self.keys.retain(|node, _| here.contains(node.as_str()));
        self.stored_before = stored_before(program, &self.plan);
        self.kind_of = vec![String::new(); program.nodes.len()];
        self.job_ports.clear();
        for step in program.all_steps() {
            let kind = &program.kinds[step.kind as usize];
            self.kind_of[step.node as usize] = kind.clone();
            let spec = &library.kinds[kind].spec;
            if spec.job {
                let named = |ports: &[oj_core::PortSpec]| -> Vec<(String, String)> {
                    ports
                        .iter()
                        .map(|p| (p.name.clone(), p.ty.clone()))
                        .collect()
                };
                let declared = spec.outs.len().saturating_sub(2);
                self.job_ports.insert(
                    kind.clone(),
                    (named(&spec.ins), named(&spec.outs[..declared])),
                );
            }
        }
        // A job under way for a node that is gone, or that is no longer of
        // the kind its worker runs, is stopped: its result is for nothing.
        let workers_now: HashSet<(usize, &str)> = program
            .all_steps()
            .filter_map(|step| match targets[step.kind as usize] {
                Target::Worker(w) => Some((w, program.nodes[step.node as usize].as_str())),
                _ => None,
            })
            .collect();
        for w in 0..self.worked.len() {
            let stays = (self.worked[w].job.as_ref())
                .is_none_or(|job| workers_now.contains(&(w, job.node.as_str())));
            if !stays {
                self.end_job(w);
                self.worked[w].job = None;
            }
        }
        // A node waits for a worker only while it is still a worker's node.
        let waiting: HashSet<&str> = workers_now.iter().map(|(_, node)| *node).collect();
        self.queued
            .retain(|node, _| waiting.contains(node.as_str()));
        self.held.retain(|node, _| waiting.contains(node.as_str()));
        self.behind.retain(|node| waiting.contains(node.as_str()));
        self.ended.retain(|node, _| waiting.contains(node.as_str()));
        self.latched.retain(|node| here.contains(node.as_str()));
        self.still.retain(|node, _| waiting.contains(node.as_str()));
        self.wires(program);
        self.unfinished.retain(|node| here.contains(node.as_str()));
        // A press for a node that is gone, or no longer a worker's job,
        // comes to nothing, and whoever pressed hears so.
        let gone: Vec<String> = (self.armed.keys())
            .filter(|node| !waiting.contains(node.as_str()))
            .cloned()
            .collect();
        for node in gone {
            self.armed.remove(&node);
            self.pressed.push((node, Pressed::Gone));
        }
        self.settle.retain(|node| here.contains(node.as_str()));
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
            let nodes = tracks.iter().map(|(node, _, _)| node.as_str());
            self.left.settle(program, &self.timeline, nodes);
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
        let lanes = self.timeline.lanes();
        let spec = |kind: &str| library.kinds.get(kind).map(|found| &found.spec);
        self.aims.prepare(program, spec, lanes);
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
        self.out_nodes = program
            .steps
            .iter()
            .filter(|step| matches!(targets[step.kind as usize], Target::Out))
            .map(|step| step.node)
            .collect();
        self.place_outs();
        Ok(())
    }

    /// Whether this version of a written kind is allowed here.
    fn allowed_written(&self, library: &Library, id: &str) -> Result<bool, String> {
        #[cfg(test)]
        if self.allow_workers {
            return Ok(true);
        }
        library.allowed(id)
    }

    /// Whether `version` of a written kind is allowed here, whatever
    /// version its files hold now.
    fn written_granted(&self, id: &str, version: &[u8; 32]) -> bool {
        #[cfg(test)]
        if self.allow_workers {
            return true;
        }
        crate::kinds::granted(id, version)
    }

    /// Stop every node that runs a version of a written kind that is no
    /// longer allowed here, in the plan that runs now: from the next block
    /// it plays nothing, or lets its sound through with `fail=bypass`, as a
    /// node that waits for its grant. This looks at the grants only, so it
    /// holds whatever else keeps a new plan from being prepared (another
    /// kind that does not build, a pin, a patch that does not compile).
    /// Each node it stops is said in [`Sandbox::faults`]. Returns how many.
    pub fn withhold_revoked(&mut self) -> usize {
        // Each loaded version is looked up once.
        let mut revoked: Vec<(usize, Option<usize>)> = Vec::new();
        let mut stopped = 0;
        for node in 0..self.plan.len() {
            let Target::Wasm(k) = self.plan[node].target else {
                continue;
            };
            if !self.loaded[k].written {
                continue;
            }
            let reason = match revoked.iter().find(|(at, _)| *at == k) {
                Some(&(_, reason)) => reason,
                None => {
                    let loaded = &self.loaded[k];
                    let reason =
                        (!self.written_granted(&loaded.kind, &loaded.identity)).then(|| {
                            self.refusals.push(format!(
                                "kind '{id}' was written and the version that ran is \
                             no longer allowed. If you trust it, allow it with: oj grant {id}",
                                id = loaded.kind
                            ));
                            self.refusals.len() - 1
                        });
                    revoked.push((k, reason));
                    reason
                }
            };
            if let Some(r) = reason {
                self.plan[node].target = Target::Unallowed(r);
                let id = self.node_ids.get(node).map_or("", String::as_str);
                self.faults
                    .push(format!("node '{id}' waits: {}", self.refusals[r]));
                stopped += 1;
            }
        }
        stopped
    }

    /// Play the `audio.out` nodes `routes` names on buses of their own,
    /// from the next block on: each node's bus by its id, `buses` of them.
    /// Every other `audio.out` node is heard on [`Sandbox::output`] as
    /// before. A node that is not in the patch is kept, for when it is.
    pub fn route(&mut self, routes: HashMap<String, usize>, buses: usize) {
        self.routes = routes;
        self.buses.resize_with(buses, Vec::new);
        self.buses.truncate(buses);
        for bus in &mut self.buses {
            bus.clear();
        }
        self.place_outs();
    }

    /// Which output each `audio.out` node adds to, and which node starts
    /// each output's samples in a block.
    fn place_outs(&mut self) {
        self.out_bus.clear();
        self.first_out = None;
        self.bus_first = vec![None; self.buses.len()];
        // A block of each bus is made on the engine's thread: room for it
        // is made here, between blocks, never while one is made.
        for bus in &mut self.buses {
            bus.reserve(crate::BLOCK * self.channels);
        }
        for &node in &self.out_nodes {
            let id = self.node_ids[node as usize].as_str();
            match self.routes.get(id).filter(|bus| **bus < self.buses.len()) {
                Some(&bus) => {
                    self.out_bus.insert(node, bus);
                    self.bus_first[bus].get_or_insert(node);
                }
                None => {
                    self.first_out.get_or_insert(node);
                }
            }
        }
    }

    /// Compile the shipped kinds that were built ahead of time, beside the
    /// engine and one after another, so that the first node of a kind put
    /// into a patch that plays does not wait for it: compiling one takes
    /// longer than the card can wait. What this could not compile, or not
    /// yet, is compiled when a node asks for it.
    pub fn compile_ahead(&self, library: Library) {
        let (engine, compiled) = (self.engine.clone(), self.compiled.clone());
        let stop = self.watchdog_stop.clone();
        // Without the thread each kind is compiled when it is asked for.
        let _ = std::thread::Builder::new()
            .name("oj kinds ahead".into())
            .spawn(move || {
                for (id, found) in &library.kinds {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    let Ok(Some(key)) = crate::kinds::key_now(found) else {
                        continue;
                    };
                    let crate::kinds::Ahead::Module(wasm) = library.ahead(id, found, &key) else {
                        continue;
                    };
                    let hash = crate::hash::of(&wasm);
                    if compiled.lock().is_ok_and(|all| all.contains_key(&hash)) {
                        continue;
                    }
                    if let (Ok(module), Ok(mut all)) =
                        (Module::new(&engine, &wasm), compiled.lock())
                    {
                        all.insert(hash, module);
                    }
                }
            });
    }

    /// The module of `wasm`: the one compiled ahead, or compiled now.
    fn module(&self, id: &str, wasm: &[u8]) -> Result<Module, String> {
        let hash = crate::hash::of(wasm);
        // The lock is held to look or to put one in, never while compiling.
        let ahead = (self.compiled.lock().ok()).and_then(|all| all.get(&hash).cloned());
        match ahead {
            Some(module) => Ok(module),
            None => Module::new(&self.engine, wasm).map_err(|e| format!("kind '{id}': {e}")),
        }
    }

    fn load(&mut self, id: &str, wasm: &[u8], spec: &KindSpec) -> Result<Loaded, String> {
        let module = self.module(id, wasm)?;
        if let Some(import) = module.imports().next() {
            return Err(format!(
                "kind '{id}' imports '{}.{}': a kind may not import anything",
                import.module(),
                import.name()
            ));
        }
        self.store.set_epoch_deadline(ticks(TICK.as_secs_f32()));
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
        let kept = match instance.get_func(&mut self.store, "oj_kept") {
            Some(kept) => Some(kept.typed(&self.store).map_err(|_| {
                format!("kind '{id}' exports oj_kept, which must take a state and give nothing")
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
            kind: id.to_string(),
            written: false,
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
            self.store.set_epoch_deadline(ticks(seconds));
            kept.call(&mut self.store, at as i32)
                .map_err(|e| format!("node '{node}': its kind's oj_kept failed: {e}"))?;
        }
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
        self.aims.set(step.node, &self.timeline, io);
        let plan = self.plan[step.node as usize];
        let k = match plan.target {
            Target::Wasm(k) => k,
            Target::Out => {
                // The frames of all channels lie side by side. A patch with
                // several outputs hears their sum, and an output with fewer
                // channels than the patch has fills the rest with its last.
                // A node routed to a device of its own adds to its bus
                // instead of to what the main output plays.
                let wide = self.channels;
                let (output, first) = match self.out_bus.get(&step.node) {
                    Some(&bus) => (&mut self.buses[bus], self.bus_first[bus]),
                    None => (&mut self.output, self.first_out),
                };
                if first == Some(step.node) {
                    let more = output.len() + io.frames * wide;
                    output.resize(more, 0.0);
                }
                let start = output.len().saturating_sub(io.frames * wide);
                // At its volume, muted or not, and metered.
                let node = self.node_ids[step.node as usize].as_str();
                if let Some(outlet) = self.outlets.get_mut(node) {
                    outlet.hear(step, io, &mut output[start..], wide);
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
            Target::Track(connected) => {
                let node = &self.node_ids[step.node as usize];
                oj_timeline::host::run_track(&mut self.timeline, node, connected, step, io);
                return;
            }
            Target::Worker(_) | Target::NotAllowed(_) => return self.run_job(plan, step, io),
            Target::Plugin => {
                let node = &self.node_ids[step.node as usize];
                return self.plugins.run(node, step, io);
            }
            Target::Given => {
                let node = &self.node_ids[step.node as usize];
                if let (Some(blob), Some(slot)) = (self.given.get(node), step.outs.first()) {
                    io.set_blob(*slot, blob.clone());
                }
                return;
            }
            Target::File => return self.run_file(step, io),
            // A render has no camera, and shows nobody anything.
            Target::Video(_) if !self.live || io.frames == 0 => return,
            Target::Video(takes) => {
                let node = &self.node_ids[step.node as usize];
                return match takes {
                    true => self.videos.take(node, step, io),
                    false => self.videos.send(node, step, io),
                };
            }
            Target::Faulted | Target::Unallowed(_) => return silence(step, io),
        };
        if plan.job {
            return self.run_job(plan, step, io);
        }
        self.run_wasm(k, plan, step, io);
    }
}

/// How far a running job is, from 0 to 1, and its worker's word.
pub type Running = (f32, Option<String>);

impl Sandbox {
    /// Play another song from the next block on, its lanes moving the
    /// inputs they name. Not called while a block runs.
    pub fn set_song(&mut self, song: crate::timeline::Song) {
        self.timeline.set_song(song);
        self.aims.aim(self.timeline.lanes());
    }

    /// The song it plays.
    pub fn song(&self) -> &crate::timeline::Song {
        self.timeline.song()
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
        self.store.data_mut().refused = false;
        self.store.set_epoch_deadline(ticks(loaded.seconds));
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

    /// Say what happened to a job: to whoever is told at once, and to
    /// [`Sandbox::job_news`] when it is kept.
    fn news(&mut self, news: JobNews) {
        if self.once {
            if let JobNews::Failed { node, .. } | JobNews::Stopped { node, .. } = &news {
                self.ended_badly.insert(node.clone());
            }
        }
        if let Some(tell) = &mut self.on_job {
            tell(&news);
        }
        // `oj make` reports these as they come. Keeping hours of updates
        // here would keep every preview alive until its final report.
        let update = matches!(news, JobNews::Progress { .. } | JobNews::Preview { .. });
        if self.keep_news && !(self.once && update) {
            self.job_news.push(news);
        }
    }

    /// Whether anyone hears of jobs, so that what a job had and gave is
    /// gathered only then.
    fn heard(&self) -> bool {
        self.keep_news || self.on_job.is_some()
    }

    /// The inputs of a job node, named, for the record of the job.
    fn named_inputs(&self, kind: &str, step: &Step, io: &Io<'_>) -> Vec<(String, String, Kept)> {
        let Some((ins, _)) = self.job_ports.get(kind) else {
            return Vec::new();
        };
        ins.iter()
            .zip(&step.ins)
            .map(|((name, ty), input)| {
                let value = match input.slot {
                    Slot::Colour(_) => Kept::Colour(io.colour(input)),
                    Slot::Blob(_) => Kept::Blob(io.blob(input).clone()),
                    _ => Kept::Number(io.value(input)),
                };
                (name.clone(), ty.clone(), value)
            })
            .collect()
    }

    /// The outputs of a job node, named, as they are now.
    fn named_outputs(&self, kind: &str, step: &Step, io: &Io<'_>) -> Vec<(String, String, Kept)> {
        let Some((_, outs)) = self.job_ports.get(kind) else {
            return Vec::new();
        };
        outs.iter()
            .zip(&step.outs)
            .map(|((name, ty), slot)| (name.clone(), ty.clone(), kept_of(*slot, io)))
            .collect()
    }

    /// Set a job node's own outputs: `busy` and `progress`.
    fn own(step: &Step, io: &mut Io<'_>, busy: bool, progress: f32) {
        if let [.., b, p] = step.outs.as_slice() {
            io.set_value(*b, busy as u8 as f32);
            io.set_value(*p, progress);
        }
    }

    /// Stop the job a node's worker runs now, as a client asks: its worker
    /// is ended at once, its result is not kept, and the node keeps the
    /// outputs it had. A job that waits for its worker is taken out of the
    /// line. Returns the node's kind, or why there is nothing to stop.
    pub fn cancel_job(&mut self, node: &str) -> Result<String, String> {
        // A press not come to anything yet is taken back with the job.
        let unpressed = match self.armed.remove(node) {
            Some(arm) if !arm.told => {
                self.pressed.push((node.to_string(), Pressed::Stopped));
                true
            }
            Some(_) => true,
            None => false,
        };
        if unpressed {
            // The jobs after it that the same press armed are let go.
            self.ended.insert(node.to_string(), false);
        }
        // It waited for the jobs above it: no longer busy.
        if self.behind.remove(node) {
            self.settle.insert(node.to_string());
        }
        let running = (0..self.worked.len()).find(|&w| {
            (self.worked[w].job.as_ref()).is_some_and(|j| j.node == node && j.stopped.is_none())
        });
        if let Some(w) = running {
            self.end_job(w);
            return Ok(self.worked[w].spec.id.clone());
        }
        let at = self.node_ids.iter().position(|n| n == node);
        let kind = at.map(|at| self.kind_of.get(at).cloned().unwrap_or_default());
        if unpressed && !self.queued.contains_key(node) {
            let kind = kind.unwrap_or_default();
            self.news(JobNews::Stopped {
                node: node.to_string(),
                kind: kind.clone(),
                version: [0; 32],
                seconds: 0.0,
            });
            return Ok(kind);
        }
        // A job that waits for its worker is not asked.
        if let Some(seen) = self.queued.remove(node).map(|q| q.seen) {
            self.seen.insert(node.to_string(), seen);
            self.ends_badly(node);
            self.settle.insert(node.to_string());
            let kind = kind.unwrap_or_default();
            self.news(JobNews::Stopped {
                node: node.to_string(),
                kind: kind.clone(),
                version: [0; 32],
                seconds: 0.0,
            });
            return Ok(kind);
        }
        let Some(at) = at else {
            return Err(format!("there is no node '{node}'"));
        };
        let plan = self.plan.get(at).copied();
        match plan {
            Some(plan) if !plan.job => Err(format!(
                "node '{node}' is not a job: only a job runs long enough to be stopped"
            )),
            Some(Plan {
                target: Target::Worker(_),
                ..
            }) => Err(format!("node '{node}' has no job running")),
            Some(Plan {
                target: Target::NotAllowed(_),
                ..
            }) => Err(format!(
                "node '{node}' has no job running: its kind is not allowed on this computer yet"
            )),
            _ => Err(format!(
                "node '{node}' is a job of a kind that runs in the sandbox: it runs within one \
                 step of the engine and is over before a request is heard, so it cannot be stopped"
            )),
        }
    }

    /// Which node reads which: [`Sandbox::feeds`] and [`Sandbox::given_by`].
    fn wires(&mut self, program: &Program) {
        let count = program.nodes.len();
        self.feeds = vec![Vec::new(); count];
        self.given_by = vec![Vec::new(); count];
        self.ins_of = vec![Vec::new(); count];
        for step in program.all_steps() {
            self.ins_of[step.node as usize] = step.ins.clone();
            for giver in step.from.iter().flatten() {
                let readers = &mut self.feeds[*giver as usize];
                if !readers.contains(&step.node) {
                    readers.push(step.node);
                }
            }
            self.given_by[step.node as usize] = step.from.clone();
        }
        self.jobs_above = vec![Vec::new(); count];
        let jobs: Vec<usize> = (0..count).filter(|at| self.worker_job(*at)).collect();
        for job in jobs {
            for below in self.reach(job as u32).into_iter().skip(1) {
                self.jobs_above[below as usize].push(job as u32);
            }
        }
    }

    /// Which inputs of a node come from the jobs `after` (or from nodes
    /// they reach): numbers, then blobs, in the order of [`Seen`].
    fn loose_of(&self, step: &Step, after: &[String]) -> (Vec<bool>, Vec<bool>) {
        let from = self.reached_from(after);
        self.marks_of(step, &from)
    }

    /// The nodes the nodes `from` reach through their wires, as marks by
    /// index.
    fn reached_from(&self, from: &[String]) -> Vec<bool> {
        let mut marks = vec![false; self.node_ids.len()];
        for up in from {
            if let Some(at) = self.node_ids.iter().position(|n| n == up) {
                for n in self.reach(at as u32) {
                    marks[n as usize] = true;
                }
            }
        }
        marks
    }

    /// Which inputs of a node are given by the nodes marked in `from`:
    /// numbers, then blobs, in the order of [`Seen`].
    fn marks_of(&self, step: &Step, from: &[bool]) -> (Vec<bool>, Vec<bool>) {
        let givers = self.given_by.get(step.node as usize);
        let (mut numbers, mut blobs) = (Vec::new(), Vec::new());
        for (i, input) in step.ins.iter().enumerate() {
            let giver = givers.and_then(|g| g.get(i)).copied().flatten();
            let loose = giver.is_some_and(|g| from.get(g as usize) == Some(&true));
            match input.slot {
                Slot::Value(_) => numbers.push(loose),
                Slot::Colour(_) => numbers.extend([loose; 4]),
                Slot::Blob(_) => blobs.push(loose),
                Slot::Stream(_) | Slot::Event(_) => {}
            }
        }
        (numbers, blobs)
    }

    /// The picture files being read now, or read and not given yet: the
    /// inputs of a node they reach (see [`Arm::deferred`]).
    fn deferred_of(&self, step: &Step) -> (Vec<bool>, Vec<bool>) {
        let reading: Vec<String> = (self.files.iter())
            .filter(|(_, f)| f.reading != 0 || f.ready.is_some())
            .map(|(node, _)| node.clone())
            .collect();
        let from = self.reached_from(&reading);
        self.marks_of(step, &from)
    }

    /// The other inputs of the nodes on the way from the jobs `after` to
    /// node `node` (see [`Arm::fixed`]), as they are now.
    fn fixed_of(&self, node: u32, after: &[String], io: &Io<'_>) -> Seen {
        let from = self.reached_from(after);
        let count = self.node_ids.len();
        let mut above = vec![false; count];
        let mut stack = vec![node];
        while let Some(at) = stack.pop() {
            let givers = self.given_by.get(at as usize).into_iter().flatten();
            for &giver in givers.flatten() {
                if !above[giver as usize] {
                    above[giver as usize] = true;
                    stack.push(giver);
                }
            }
        }
        let mut fixed = Seen {
            identity: [0; 32],
            numbers: Vec::new(),
            blobs: Vec::new(),
        };
        for at in (0..count).filter(|at| above[*at] && from[*at] && *at != node as usize) {
            if after.contains(&self.node_ids[at]) {
                continue;
            }
            let givers = self.given_by.get(at);
            for (i, input) in self.ins_of.get(at).into_iter().flatten().enumerate() {
                let giver = givers.and_then(|g| g.get(i)).copied().flatten();
                if giver.is_some_and(|g| from[g as usize]) {
                    continue;
                }
                match input.slot {
                    Slot::Value(_) => fixed.numbers.push(io.value(input).to_bits()),
                    Slot::Colour(_) => fixed.numbers.extend(io.colour(input).map(f32::to_bits)),
                    Slot::Blob(_) => fixed.blobs.push(io.blob(input).clone()),
                    Slot::Stream(_) | Slot::Event(_) => {}
                }
            }
        }
        fixed
    }

    /// The engine's own press of a live node: once its inputs differ from
    /// those it last ran with (or its running job's) and stayed as they
    /// are for [`LIVE_PAUSE`], with no job above it under way (that would
    /// change them again). Each change starts the pause again, so typing
    /// asks one job, at its end. A job that failed is not run again by
    /// itself: its inputs are those it last ran with.
    fn live_press(
        &mut self,
        node: &str,
        at: u32,
        seen: &Seen,
        running: Option<(usize, bool, bool)>,
        same: &dyn Fn(&Seen) -> bool,
    ) {
        let changed = match running {
            Some((_, false, for_these)) => !for_these,
            _ => {
                !self.seen.get(node).is_some_and(same)
                    && !self.queued.get(node).is_some_and(|q| same(&q.seen))
            }
        };
        let above = (self.jobs_above.get(at as usize).into_iter().flatten())
            .any(|up| self.under_way(&self.node_ids[*up as usize]));
        if !changed || above {
            self.still.remove(node);
            return;
        }
        let now = self.now();
        let since = match self.still.get(node) {
            Some((since, before)) if same(before) => *since,
            _ => {
                self.still.insert(node.to_string(), (now, seen.clone()));
                now
            }
        };
        if now.duration_since(since) < LIVE_PAUSE {
            return;
        }
        self.still.remove(node);
        self.ended.remove(node);
        // Nobody waits for what it comes to: it is said as job news.
        self.armed.insert(
            node.to_string(),
            Arm {
                seen: None,
                lacked: false,
                told: true,
                since: Instant::now(),
                after: Vec::new(),
                loose: (Vec::new(), Vec::new()),
                deferred: false,
                fixed: None,
                auto: true,
            },
        );
    }

    /// The nodes `node` reaches through its wires, itself first, by index.
    fn reach(&self, node: u32) -> Vec<u32> {
        let mut known = vec![false; self.feeds.len().max(node as usize + 1)];
        known[node as usize] = true;
        let mut found = vec![node];
        let mut at = 0;
        while let Some(&next) = found.get(at) {
            at += 1;
            for &reader in self.feeds.get(next as usize).into_iter().flatten() {
                if !known[reader as usize] {
                    known[reader as usize] = true;
                    found.push(reader);
                }
            }
        }
        found
    }

    /// Whether node `at` is a worker's job: in a served patch, one that
    /// waits for a press.
    fn worker_job(&self, at: usize) -> bool {
        matches!(
            self.plan.get(at),
            Some(Plan {
                target: Target::Worker(_),
                job: true,
                ..
            })
        )
    }

    /// `picture` was made elsewhere by `kind`, a worker's job whose only
    /// output is a picture, from its inputs at their defaults. The next new
    /// node of that kind is answered with it, as with a kept result.
    pub fn bring(&mut self, kind: &str, picture: Blob) {
        self.brought.retain(|(of, _)| of != kind);
        // Those nobody makes a node of are not held for ever.
        if self.brought.len() >= MOST_BROUGHT {
            self.brought.remove(0);
        }
        self.brought.push((kind.to_string(), picture));
    }

    /// Press a node (`make <node>`): a confirm at that node, which flows
    /// on through its wires. Every worker's job it reaches (itself too, if
    /// it is one) is armed for the inputs it has at its next run, which
    /// come after every edit asked before the press; a job below another
    /// one the press armed waits for it, and runs once with what it made.
    /// A press also runs again a job that failed or was stopped. What each
    /// press came to is put in [`Sandbox::pressed`] once its node has run:
    /// a press whose inputs change before a job begins is let go, and one
    /// for inputs a job runs for already, or that the node's outputs are
    /// for, begins nothing. Returns the jobs armed, nearest first (none
    /// when no worker's job is below the node); refused, with why, for a
    /// node that is not there or a job whose kind is not allowed yet.
    pub fn press(&mut self, node: &str) -> Result<Vec<String>, String> {
        // A node of a kind made of a patch is the nodes inside it.
        let inside = format!("{node}/");
        let starts: Vec<u32> = (0..self.node_ids.len() as u32)
            .filter(|at| {
                let id = &self.node_ids[*at as usize];
                id == node || id.starts_with(&inside)
            })
            .collect();
        let Some(&at) = starts.first() else {
            return Err(format!("there is no node '{node}'"));
        };
        let at = at as usize;
        if let Some(Plan {
            target: Target::NotAllowed(r),
            job: true,
            ..
        }) = self.plan.get(at).copied()
        {
            let why = self.refusals.get(r).cloned().unwrap_or_default();
            return Err(format!(
                "node '{node}' is not made: its kind is not allowed on this computer yet ({why})"
            ));
        }
        let mut reached: Vec<u32> = Vec::new();
        let mut known = vec![false; self.node_ids.len()];
        for start in starts {
            for n in self.reach(start) {
                if !std::mem::replace(&mut known[n as usize], true) {
                    reached.push(n);
                }
            }
        }
        let jobs: Vec<u32> = (reached.iter().copied())
            .filter(|n| self.worker_job(*n as usize))
            .collect();
        // What each job reaches, once, as marks: which jobs come before
        // which.
        let below: Vec<Vec<bool>> = (jobs.iter())
            .map(|n| {
                let mut marks = vec![false; self.node_ids.len()];
                for r in self.reach(*n) {
                    marks[r as usize] = true;
                }
                marks
            })
            .collect();
        let mut armed = Vec::with_capacity(jobs.len());
        for (i, job) in jobs.iter().enumerate() {
            let after: Vec<String> = (jobs.iter().zip(&below).enumerate())
                .filter(|(k, (_, reach))| *k != i && reach[*job as usize])
                .map(|(_, (above, _))| self.node_ids[*above as usize].clone())
                .collect();
            let name = self.node_ids[*job as usize].clone();
            // Pressed again before the first came to anything: one press,
            // for the inputs the node has at its next run.
            self.ended.remove(&name);
            self.still.remove(&name);
            self.armed.insert(
                name.clone(),
                Arm {
                    seen: None,
                    lacked: false,
                    told: false,
                    since: Instant::now(),
                    after,
                    loose: (Vec::new(), Vec::new()),
                    deferred: false,
                    fixed: None,
                    auto: false,
                },
            );
            armed.push(name);
        }
        Ok(armed)
    }

    /// Turn a node live or not (`live <node> on|off`): a live node is
    /// pressed by the engine itself once its inputs changed and stayed as
    /// they are for [`LIVE_PAUSE`]. Only a worker's job can be live.
    pub fn latch(&mut self, node: &str, on: bool) -> Result<(), String> {
        let Some(at) = self.node_ids.iter().position(|n| n == node) else {
            return Err(format!("there is no node '{node}'"));
        };
        let job = matches!(
            self.plan.get(at),
            Some(Plan {
                target: Target::Worker(_) | Target::NotAllowed(_),
                job: true,
                ..
            })
        );
        if !job {
            return Err(format!(
                "node '{node}' is not a job a worker runs: only such a job waits for a press, so only it can be live"
            ));
        }
        self.still.remove(node);
        match on {
            true => self.latched.insert(node.to_string()),
            false => self.latched.remove(node),
        };
        // What the engine pressed and did not begin yet is taken back; a
        // person's press, and a job that began, stay.
        if !on {
            if self.armed.get(node).is_some_and(|arm| arm.auto) {
                self.armed.remove(node);
            }
            if self.queued.get(node).is_some_and(|q| q.auto) {
                self.queued.remove(node);
                self.settle.insert(node.to_string());
                let kind = self.kind_of.get(at).cloned().unwrap_or_default();
                self.news(JobNews::Stopped {
                    node: node.to_string(),
                    kind,
                    version: [0; 32],
                    seconds: 0.0,
                });
            }
        }
        Ok(())
    }

    /// The live nodes, for `jobs`.
    pub fn jobs_live(&self) -> Vec<String> {
        let mut nodes: Vec<String> = self.latched.iter().cloned().collect();
        nodes.sort();
        nodes
    }

    /// Now, as the pause of live nodes counts it.
    fn now(&self) -> Instant {
        #[cfg(test)]
        return Instant::now() + self.clock;
        #[cfg(not(test))]
        Instant::now()
    }

    /// Say of every press that came to nothing yet within `patience` that
    /// it waits (`Pressed::Waiting`): its node runs it once it can (the
    /// files it reads are read, its key is made, or the inputs of a free
    /// kind stop changing). It stays pressed; whoever pressed is not held
    /// for ever behind an answer that may not come.
    pub fn presses_late(&mut self, patience: Duration) {
        let late: Vec<String> = (self.armed.iter())
            .filter(|(_, arm)| !arm.told && arm.since.elapsed() >= patience)
            .map(|(node, _)| node.clone())
            .collect();
        for node in late {
            self.pressed_to(&node, Pressed::Waiting, true);
        }
    }

    /// Whether a press waits for its node to run, to take the inputs it
    /// has then.
    pub fn presses_unbound(&self) -> bool {
        self.armed.values().any(|arm| arm.seen.is_none())
    }

    /// Say what a press of `node` came to, and let it go unless `stays`
    /// (it waits for bytes, still pressed).
    fn pressed_to(&mut self, node: &str, came: Pressed, stays: bool) {
        let Some(arm) = self.armed.get_mut(node) else {
            return;
        };
        if !arm.told {
            self.pressed.push((node.to_string(), came));
        }
        arm.told = true;
        if !stays {
            self.armed.remove(node);
            // What the jobs after it read: its outputs answer its inputs,
            // or nothing will (a job that began, or waits for its worker,
            // ends later).
            match came {
                Pressed::Kept | Pressed::Done => {
                    self.ended.insert(node.to_string(), true);
                }
                Pressed::Dropped | Pressed::Failed | Pressed::Stopped | Pressed::Gone => {
                    self.ended.insert(node.to_string(), false);
                }
                _ => {}
            }
        }
    }

    /// The last job of `node` failed or was stopped: a press runs it
    /// again, and the jobs after it that the same press armed are let go.
    fn ends_badly(&mut self, node: &str) {
        self.unfinished.insert(node.to_string());
        self.ended.insert(node.to_string(), false);
    }

    /// The outputs of `node` answer its inputs: a job made them, or a kept
    /// result did.
    fn ends_well(&mut self, node: &str) {
        self.unfinished.remove(node);
        self.ended.insert(node.to_string(), true);
    }

    /// Whether a job of `node` is under way, or will be: pressed and not
    /// come to an end, waiting for its worker, or running.
    fn under_way(&self, node: &str) -> bool {
        self.armed.contains_key(node)
            || self.queued.contains_key(node)
            || (self.worked.iter())
                .filter_map(|w| w.job.as_ref())
                .any(|job| job.node == node && job.stopped.is_none())
    }

    /// End the job worker `w` runs: the worker is ended, and the job is
    /// marked stopped for its node to hear at its next run.
    fn end_job(&mut self, w: usize) {
        let worked = &mut self.worked[w];
        let Some(job) = worked.job.as_mut().filter(|job| job.stopped.is_none()) else {
            return;
        };
        if let Some(worker) = worked.running.take() {
            worker.end();
        }
        let seconds = job.started.elapsed().as_secs_f64();
        job.stopped = Some(seconds);
        let news = JobNews::Stopped {
            node: job.node.clone(),
            kind: job.kind.clone(),
            version: worked.identity,
            seconds,
        };
        self.news(news);
    }

    /// A plan looks up no results for a kind still waiting for its grant.
    /// It can still name the work folder from the version and inputs it saw.
    pub(crate) fn planned_key(
        &self,
        node: &str,
        version: &[u8; 32],
        rate: u32,
    ) -> Option<[u8; 32]> {
        self.seen
            .get(node)
            .map(|seen| job_key(version, rate as f32, seen))
    }

    /// The inputs of one job for its worker, as each type travels.
    fn worker_items(&self, w: usize, step: &Step, io: &Io<'_>) -> Vec<crate::worker::Item> {
        let join = |parts: [f32; 4]| parts.map(|v| v.to_string()).join(",");
        (self.worked[w].spec.ins.iter())
            .zip(&step.ins)
            .map(|(port, input)| crate::worker::Item {
                port: port.name.clone(),
                ty: port.ty.clone(),
                bytes: match input.slot {
                    Slot::Colour(_) => Blob::from(join(io.colour(input)).into_bytes()),
                    Slot::Blob(_) => io.blob(input).clone(),
                    _ => Blob::from(io.value(input).to_string().into_bytes()),
                },
            })
            .collect()
    }

    /// Hand one job to its worker program, starting the program when it is
    /// not running. Returns whether the job began; when it did not, the node
    /// has failed this job.
    fn start_job(
        &mut self,
        w: usize,
        step: &Step,
        io: &mut Io<'_>,
        key: [u8; 32],
        seen: Seen,
    ) -> bool {
        use crate::worker::{Launch, Previews, Worker};
        let node = self.node_ids[step.node as usize].clone();
        let kind = self.worked[w].spec.id.clone();
        let identity = self.worked[w].identity;
        let fail = |this: &mut Sandbox, io: &mut Io<'_>, why: String| {
            this.worked[w].running = None;
            this.fault(step, io, &why);
            Sandbox::own(step, io, false, 0.0);
            this.seen.insert(node.clone(), seen.clone());
            this.ends_badly(&node);
            this.news(JobNews::Failed {
                node: node.clone(),
                kind: kind.clone(),
                version: identity,
                seconds: 0.0,
                reason: why,
            });
            false
        };
        // Every worker program is started below: in Safe Mode none is, and
        // the job fails as one whose program could not start.
        if crate::native_code_held_back() {
            let why = format!("its worker program is {}", crate::HELD_BACK_WHY);
            return fail(self, io, why);
        }
        // Stopped before it began: no worker is asked.
        if self.halt.load(Ordering::SeqCst) {
            if !self.live {
                self.faults
                    .push(format!("node '{node}' failed a job: it was stopped"));
            }
            Sandbox::own(step, io, false, 0.0);
            self.seen.insert(node.clone(), seen);
            self.ends_badly(&node);
            self.news(JobNews::Stopped {
                node,
                kind,
                version: identity,
                seconds: 0.0,
            });
            return false;
        }
        let items = self.worker_items(w, step, io);
        let inputs = match self.heard() {
            true => self.named_inputs(&kind, step, io),
            false => Vec::new(),
        };
        let via = self.via(&inputs);
        let previews = match (self.heard(), self.live) {
            (false, _) => Previews::Ignore,
            (true, false) => Previews::Show,
            (true, true) => Previews::Serve,
        };
        let worked = &mut self.worked[w];
        let Ok(patience) = Duration::try_from_secs_f32(time_limit(&worked.spec)) else {
            return fail(self, io, "the worker's time limit is too large".to_string());
        };
        // A worker that ended while it waited (it failed, or was killed)
        // is not this job's fault: it gets one fresh program.
        let mut begun = Err(String::new());
        for again in [false, true] {
            let had = worked.running.is_some();
            begun = match &mut worked.running {
                Some(worker) => Ok(worker),
                // The program is started some time after the person's yes was
                // looked up, so the folder is looked at again just before.
                none => crate::kinds::folder_now(&worked.dir)
                    .and_then(|now| {
                        if now != worked.folder {
                            return Err("the files of its kind changed after they were allowed: run the patch again".to_string());
                        }
                        let helper = Library::helper().map(PathBuf::as_path);
                        let comfy = match crate::comfy::is_worker(&worked.spec.worker) {
                            true => Some(crate::comfy::command(helper)?),
                            false => None,
                        };
                        // It reads itself and where the server is, too.
                        let mut allowed = worked.allowed.clone();
                        for word in comfy.iter().flatten().filter(|w| Path::new(w).is_absolute()) {
                            allowed.read.push(PathBuf::from(word));
                        }
                        Worker::start_for(
                            helper,
                            &worked.dir,
                            comfy.as_ref().unwrap_or(&worked.spec.worker),
                            &allowed,
                            Launch {
                                store: self.results.dir.as_deref(),
                                resume: worked.spec.resume.then_some(&key),
                                previews,
                            },
                        )
                    })
                    .map(|worker| none.insert(worker)),
            }
            .and_then(|worker| worker.begin(&items, patience));
            match (&begun, had, again) {
                (Err(_), true, false) => worked.running = None,
                _ => break,
            }
        }
        if let Err(why) = begun {
            return fail(self, io, why);
        }
        self.worked[w].job = Some(InFlight {
            node: node.clone(),
            kind: kind.clone(),
            key,
            seen,
            inputs,
            via,
            started: Instant::now(),
            stopped: None,
            amount: 0.0,
            word: None,
        });
        Sandbox::own(step, io, true, 0.0);
        self.previews.remove(&node);
        self.news(JobNews::Started { node, kind });
        true
    }

    /// Hear what worker `w` says of the job it runs for the node of `step`,
    /// waiting up to `wait`, and publish it: how far it is, or what it made
    /// once it is done. Returns whether the job is over.
    fn poll_job(&mut self, w: usize, step: &Step, io: &mut Io<'_>, wait: Duration) -> bool {
        use crate::worker::Heard;
        if self.halt.load(Ordering::SeqCst) {
            self.end_job(w);
            if !self.live {
                let node = &self.node_ids[step.node as usize];
                self.faults
                    .push(format!("node '{node}' failed a job: it was stopped"));
            }
        }
        if self.worked[w]
            .job
            .as_ref()
            .is_some_and(|j| j.stopped.is_some())
        {
            if let Some(job) = self.worked[w].job.take() {
                Sandbox::own(step, io, false, 0.0);
                self.ends_badly(&job.node);
                self.seen.insert(job.node, job.seen);
            }
            return true;
        }
        let mut wait = wait;
        loop {
            let heard = match &mut self.worked[w].running {
                Some(worker) => worker.hear(wait),
                None => Heard::Failed("the worker stopped".to_string()),
            };
            wait = Duration::ZERO;
            match heard {
                Heard::Nothing => return false,
                Heard::Progress(amount, word) => {
                    if let [.., p] = step.outs.as_slice() {
                        io.set_value(*p, amount);
                    }
                    let Some(job) = &mut self.worked[w].job else {
                        return true;
                    };
                    if job.amount != amount || job.word != word {
                        job.amount = amount;
                        job.word.clone_from(&word);
                        let node = job.node.clone();
                        self.news(JobNews::Progress { node, amount, word });
                    }
                }
                Heard::Preview(picture) => {
                    let node = self.node_ids[step.node as usize].clone();
                    if self.live {
                        self.previews.insert(node.clone(), picture.clone());
                    }
                    self.news(JobNews::Preview { node, picture });
                }
                Heard::Done(outs) => {
                    let checked = self.check_outputs(w, step, outs);
                    return self.finish_job(w, step, io, checked);
                }
                Heard::Failed(reason) => return self.finish_job(w, step, io, Err(reason)),
            }
        }
    }

    /// Publish what a worker's job made, or fail the node with why it did
    /// not, and keep the result. The job is over.
    fn finish_job(
        &mut self,
        w: usize,
        step: &Step,
        io: &mut Io<'_>,
        made: Result<Vec<(Slot, Kept)>, String>,
    ) -> bool {
        let Some(job) = self.worked[w].job.take() else {
            return true;
        };
        let seconds = job.started.elapsed().as_secs_f64();
        let version = self.worked[w].identity;
        let publish = match made {
            Ok(publish) => publish,
            Err(reason) => {
                // Whatever went wrong, the next job gets a fresh program.
                self.worked[w].running = None;
                self.fault(step, io, &reason);
                Sandbox::own(step, io, false, 0.0);
                self.seen.insert(job.node.clone(), job.seen);
                self.ends_badly(&job.node);
                self.news(JobNews::Failed {
                    node: job.node,
                    kind: job.kind,
                    version,
                    seconds,
                    reason,
                });
                return true;
            }
        };
        for (slot, item) in publish {
            match item {
                Kept::Number(v) => io.set_value(slot, v),
                Kept::Colour(c) => io.set_colour(slot, c),
                Kept::Blob(blob) => io.set_blob(slot, blob),
            }
        }
        let declared = step.outs.len().saturating_sub(2);
        let kept = step.outs[..declared]
            .iter()
            .map(|slot| kept_of(*slot, io))
            .collect();
        let resume = self.worked[w].spec.resume;
        if resume {
            // The next key needs a different confinement rule.
            self.worked[w].running = None;
        }
        self.results.put(job.key, kept, self.live, resume);
        self.results.ran += 1;
        Sandbox::own(step, io, false, 1.0);
        if self.heard() {
            let outputs = self.named_outputs(&job.kind, step, io);
            self.news(JobNews::Finished(Box::new(JobRecord {
                node: job.node.clone(),
                kind: job.kind,
                version,
                key: job.key,
                via: job.via,
                inputs: job.inputs,
                outputs,
                seconds,
                kept: false,
            })));
        }
        self.ends_well(&job.node);
        self.seen.insert(job.node, job.seen);
        true
    }

    /// Check what a worker sent against the outputs its kind has: every one
    /// sent, each of its type. Nothing of an answer is published unless all
    /// of it fits.
    fn check_outputs(
        &self,
        w: usize,
        step: &Step,
        outs: Vec<crate::worker::Item>,
    ) -> Result<Vec<(Slot, Kept)>, String> {
        let spec = &self.worked[w].spec;
        // An output the worker left out would keep what an earlier job put
        // there, and that would be kept as this job's result.
        let sent = |port: &oj_core::PortSpec| outs.iter().any(|item| item.port == port.name);
        let declared = step.outs.len().saturating_sub(2);
        if let Some(port) = spec.outs.iter().take(declared).find(|port| !sent(port)) {
            return Err(format!(
                "its worker did not send the output '{}'",
                port.name
            ));
        }
        let mut publish: Vec<(Slot, Kept)> = Vec::new();
        for item in outs {
            let ports = spec.outs.iter().zip(&step.outs);
            let Some((port, slot)) = ports.into_iter().find(|(p, _)| p.name == item.port) else {
                return Err(format!(
                    "its worker sent an output '{}' it does not have",
                    item.port
                ));
            };
            // Only numbers, colours and texts are read as text: a picture
            // is not, so it is not copied for it.
            let wordy = matches!(port.ty.as_str(), "number" | "colour" | "text");
            let text = match wordy {
                true => String::from_utf8_lossy(&item.bytes),
                false => std::borrow::Cow::Borrowed(""),
            };
            let numbers: Vec<f32> = match port.ty.as_str() {
                "number" | "colour" => text
                    .split(',')
                    .filter_map(|word| word.trim().parse().ok())
                    .filter(|v: &f32| v.is_finite())
                    .collect(),
                _ => Vec::new(),
            };
            match (port.ty.as_str(), numbers.as_slice()) {
                ("number", [v]) => publish.push((*slot, Kept::Number(*v))),
                ("colour", [r, g, b, a]) => publish.push((*slot, Kept::Colour([*r, *g, *b, *a]))),
                ("number" | "colour", _) => {
                    return Err(format!(
                        "its worker sent '{text}' as the {} '{}'",
                        port.ty, port.name
                    ));
                }
                ("text", _) => publish.push((*slot, Kept::Blob(Blob::from(text.as_bytes())))),
                ("picture", _) if picture_size(&item.bytes).is_none() => {
                    return Err(format!(
                        "its worker sent a picture '{}' whose size does not match its pixels",
                        port.name
                    ));
                }
                _ => publish.push((*slot, Kept::Blob(item.bytes))),
            }
        }
        Ok(publish)
    }

    /// Run a job node if its inputs have changed since it last ran, or
    /// answer from the results when the same request was made before.
    ///
    /// A worker's job holds the engine until it is done, unless the sandbox
    /// is [`Sandbox::live`]: then it runs beside the engine, the node shows
    /// `busy` and `progress`, and each run of the node hears how it goes.
    /// A worker runs one job at a time, so a node whose worker is busy waits
    /// its turn, `busy` already. A job whose node's inputs change while it
    /// runs is stopped and the new one is asked for, unless its kind costs
    /// a run (it was pressed for): then it runs to its end, and the node is
    /// answered for its new inputs after.
    fn run_job(&mut self, plan: Plan, step: &Step, io: &mut Io<'_>) {
        let node = self.node_ids[step.node as usize].clone();
        if self.settle.remove(&node) {
            Sandbox::own(step, io, false, 0.0);
        }
        // `oj make` evaluates once: a node that ran is done.
        if self.once && self.seen.contains_key(&node) {
            return;
        }
        // Nor is a job run after one that failed or was stopped: it is
        // reported as not run.
        let after_bad = (self.upstream.get(&node))
            .is_some_and(|up| up.iter().any(|n| self.ended_badly.contains(n)));
        if self.once && after_bad {
            Sandbox::own(step, io, false, 0.0);
            let nothing = Seen {
                identity: [0; 32],
                numbers: Vec::new(),
                blobs: Vec::new(),
            };
            self.seen.insert(node, nothing);
            return;
        }
        let mut numbers = Vec::new();
        let mut blobs = Vec::new();
        // Which of the blobs are texts: a press made while bytes were
        // missing holds to those (see `Arm::lacked`).
        let mut texts = Vec::new();
        let in_types = self.job_ports.get(&self.kind_of[step.node as usize]);
        for (at, input) in step.ins.iter().enumerate() {
            match input.slot {
                Slot::Value(_) => numbers.push(io.value(input).to_bits()),
                Slot::Colour(_) => numbers.extend(io.colour(input).map(f32::to_bits)),
                Slot::Blob(_) => {
                    blobs.push(io.blob(input).clone());
                    let ty = in_types.and_then(|(ins, _)| ins.get(at)).map(|(_, ty)| ty);
                    texts.push(ty.is_some_and(|ty| ty == "text"));
                }
                Slot::Stream(_) | Slot::Event(_) => {}
            }
        }
        let kind = self.kind_of[step.node as usize].clone();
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
            // A kind not allowed yet is not looked at: what it is now is
            // not what runs once it is allowed, so its nodes run again then.
            Target::NotAllowed(_) => (hash::of(kind.as_bytes()), Vec::new()),
            _ => return,
        };
        let seen = Seen {
            identity,
            numbers,
            blobs,
        };
        let same = |other: &Seen| {
            let same = |(a, b): (&Blob, &Blob)| Blob::ptr_eq(a, b) || a == b;
            other.identity == seen.identity
                && other.numbers == seen.numbers
                && other.blobs.iter().zip(&seen.blobs).all(same)
        };
        // A worker's job, in a served patch: it runs only when a person
        // presses (`make` at it or at a node above it), or the engine
        // presses a live node, unless a kept result answers its inputs.
        let costs = self.live && matches!(plan.target, Target::Worker(_));
        // The job its worker runs for this node now: whether it was
        // stopped, and whether it is for the inputs the node has.
        let running = match plan.target {
            Target::Worker(w) => (self.worked[w].job.as_ref())
                .filter(|job| job.node == node)
                .map(|job| (w, job.stopped.is_some(), same(&job.seen))),
            _ => None,
        };
        if costs && self.latched.contains(&node) && !self.armed.contains_key(&node) {
            self.live_press(&node, step.node, &seen, running, &same);
        }
        // Whether it waited behind jobs above it and that wait ended now:
        // said, like any wait taken back, unless something else is said.
        let mut waited = false;
        // A press below jobs the same press armed: bound at once to what
        // is not theirs to change, it waits for them, then runs once with
        // what they made.
        if costs
            && self
                .armed
                .get(&node)
                .is_some_and(|arm| !arm.after.is_empty())
        {
            let reading = self.reading_files();
            let lacked = self.lacks_bytes(step, io);
            let mut arm = self.armed.remove(&node).expect("armed");
            if arm.seen.is_none() {
                // Bound at once to what is not theirs to change, nor a
                // picture file's being read.
                arm.loose = self.loose_of(step, &arm.after);
                if reading {
                    let (numbers, blobs) = self.deferred_of(step);
                    let or = |a: &mut Vec<bool>, b: Vec<bool>| {
                        a.iter_mut().zip(b).for_each(|(a, b)| *a |= b);
                    };
                    or(&mut arm.loose.0, numbers);
                    or(&mut arm.loose.1, blobs);
                }
                arm.seen = Some(seen.clone());
                arm.lacked = lacked;
                arm.fixed = Some(self.fixed_of(step.node, &arm.after, io));
            }
            let fixed = (arm.fixed.as_ref())
                .is_none_or(|was| same_seen(was, &self.fixed_of(step.node, &arm.after, io)));
            let held = holds(&arm, &seen, &texts) && fixed;
            if reading && held {
                self.armed.insert(node.clone(), arm);
                if let Some((w, _, _)) = running {
                    self.poll_job(w, step, io, Duration::ZERO);
                }
                return;
            }
            let above = arm.after.iter().any(|up| self.under_way(up));
            // Each job above must have made what it waits for: one that
            // failed, was stopped, let go, taken out of its worker's line
            // or is gone did not.
            let failed = (arm.after.iter()).any(|up| self.ended.get(up) != Some(&true));
            if held && above {
                match running {
                    // A job of its own for these very inputs runs on: once
                    // the jobs above are done it is seen whether the press
                    // needs another.
                    Some((w, false, true)) => {
                        self.armed.insert(node.clone(), arm);
                        self.poll_job(w, step, io, Duration::ZERO);
                        return;
                    }
                    // The latest press wins: a job of its own for older
                    // inputs is stopped.
                    Some((w, false, false)) => {
                        self.end_job(w);
                        self.worked[w].job = None;
                    }
                    _ => {}
                }
                self.armed.insert(node.clone(), arm);
                if self.behind.insert(node.clone()) {
                    self.held.remove(&node);
                    self.news(JobNews::Waiting {
                        node: node.clone(),
                        waits: Waits::Worker,
                    });
                }
                Sandbox::own(step, io, true, 0.0);
                return;
            }
            if self.behind.remove(&node) {
                Sandbox::own(step, io, false, 0.0);
                waited = true;
            }
            if held && !failed {
                // They made what it waited for: it is for that now.
                arm.after.clear();
                arm.loose = (Vec::new(), Vec::new());
                arm.fixed = None;
                arm.seen = Some(seen.clone());
                self.armed.insert(node.clone(), arm);
            } else {
                // Its own inputs changed after the press, or a job above it
                // did not make what it waited for: it is let go too, and its
                // wait ends, said as stopped.
                self.armed.insert(node.clone(), arm);
                self.pressed_to(&node, Pressed::Dropped, false);
                if std::mem::take(&mut waited) {
                    self.news(JobNews::Stopped {
                        node: node.clone(),
                        kind: kind.clone(),
                        version: [0; 32],
                        seconds: 0.0,
                    });
                }
            }
        }
        if let Some((w, stopped, for_these)) = running {
            if stopped || for_these {
                if !stopped {
                    // Pressed while it runs for these very inputs.
                    self.pressed_to(&node, Pressed::Running, false);
                }
                self.poll_job(w, step, io, Duration::ZERO);
                return;
            }
            // It is for inputs the node no longer has. A job a person
            // pressed for runs to its end when they change without a
            // press: its result is kept under the inputs it was pressed
            // for, and is put on the node's outputs (the last picture made,
            // as a node waiting for a press shows an older one). Once it is
            // done the node is answered for the inputs it has then: a kept
            // result, or `waiting press`. A press for the new inputs stops
            // it, and its job begins: the latest press wins. Otherwise only
            // `cancel`, the node going, or the engine ending stops it.
            let pressed = match self.armed.contains_key(&node) && !self.reading_files() {
                true => self.armed.get(&node).map(|arm| holds(arm, &seen, &texts)),
                false => None,
            };
            match pressed {
                Some(true) => {
                    self.end_job(w);
                    self.worked[w].job = None;
                    // Busy again only if a job begins for the new inputs.
                    Sandbox::own(step, io, false, 0.0);
                }
                Some(false) if costs => {
                    self.pressed_to(&node, Pressed::Dropped, false);
                    self.poll_job(w, step, io, Duration::ZERO);
                    return;
                }
                _ if costs => {
                    self.poll_job(w, step, io, Duration::ZERO);
                    return;
                }
                // Out of a served patch a job holds the engine until it is
                // done, so none is under way at a node's next run.
                _ => {
                    self.end_job(w);
                    self.worked[w].job = None;
                }
            }
        }
        // A press runs again a job that failed or was stopped for the
        // inputs the node last ran with.
        let again = self.armed.contains_key(&node) && self.unfinished.contains(&node);
        // A press made while bytes it is made from are not here yet (still
        // read beside the engine, or on another computer), or while picture
        // files are read, is for what they make: it waits for them, never
        // answered by the outputs it has.
        let early =
            self.armed.contains_key(&node) && (self.lacks_bytes(step, io) || self.reading_files());
        if !again && !early && self.seen.get(&node).is_some_and(same) {
            // Back to what the node last ran for: nothing is asked, and
            // nothing waits for its worker any more.
            self.pressed_to(&node, Pressed::Done, false);
            if self.queued.remove(&node).is_some() {
                Sandbox::own(step, io, false, 1.0);
            }
            if self.lacking.remove(&node) | self.held.remove(&node).is_some() | waited {
                // It no longer waits for bytes, for a press, or for the jobs
                // above it: said as a wait taken back.
                Sandbox::own(step, io, false, 1.0);
                self.news(JobNews::Stopped {
                    node: node.clone(),
                    kind: kind.clone(),
                    version: [0; 32],
                    seconds: 0.0,
                });
            }
            return;
        }
        // It waits for a press already, with these inputs: nothing to ask.
        let pressed = self.armed.contains_key(&node)
            || (self.queued.get(&node)).is_some_and(|waiting| same(&waiting.seen));
        if costs && !pressed && self.held.get(&node).is_some_and(|(b, _)| same(b)) {
            return;
        }
        // No job is asked while a picture file is being read: its picture
        // is on its way, and a job asked now would be asked again for it
        // (and might cost twice). A press is bound meanwhile to every input
        // no read gives, and let go when one of them changes.
        if self.reading_files() {
            if let Some(arm) = self.armed.get(&node).filter(|_| costs) {
                if arm.seen.is_none() {
                    let loose = self.deferred_of(step);
                    let lacked = self.lacks_bytes(step, io);
                    if let Some(arm) = self.armed.get_mut(&node) {
                        arm.loose = loose;
                        arm.deferred = true;
                        arm.seen = Some(seen.clone());
                        arm.lacked = lacked;
                    }
                } else if !holds(arm, &seen, &texts) {
                    self.pressed_to(&node, Pressed::Dropped, false);
                }
            }
            return;
        }
        // A press is for the inputs the node has at its first run after
        // it (once the files it reads are read), and is let go when they
        // change before a job begins.
        if let Some(arm) = self.armed.get(&node) {
            let holds = holds(arm, &seen, &texts);
            match (holds, arm.seen.is_some()) {
                // The files it waited for are read: it is for what they
                // gave.
                (true, true) if arm.deferred => {
                    if let Some(arm) = self.armed.get_mut(&node) {
                        arm.loose = (Vec::new(), Vec::new());
                        arm.deferred = false;
                        arm.seen = Some(seen.clone());
                    }
                }
                (true, true) => {}
                (false, _) if costs => self.pressed_to(&node, Pressed::Dropped, false),
                // Bound now; a free kind's press follows its inputs.
                _ => {
                    let lacked = self.lacks_bytes(step, io);
                    if let Some(arm) = self.armed.get_mut(&node) {
                        arm.seen = Some(seen.clone());
                        arm.lacked = lacked;
                    }
                }
            }
        }
        if let Target::NotAllowed(r) = plan.target {
            let why = self.refusals.get(r).cloned().unwrap_or_default();
            if !self.plan_only {
                self.fault(step, io, &why);
                Sandbox::own(step, io, false, 0.0);
                self.news(JobNews::Failed {
                    node: node.clone(),
                    kind,
                    version: identity,
                    seconds: 0.0,
                    reason: why,
                });
            } else {
                self.news(JobNews::Would {
                    node: node.clone(),
                    kind,
                    version: identity,
                    key: None,
                });
            }
            self.pressed_to(&node, Pressed::Failed, false);
            self.ends_badly(&node);
            self.seen.insert(node, seen);
            return;
        }
        // Nor while a `blob:` constant it is made from has no bytes yet: on
        // another computer, before a photo's bytes come, a generator would
        // run from the words alone (and might cost). It runs once they come.
        if self.lacks_bytes(step, io) {
            // Missing bytes are said over a press waited for; a press made
            // meanwhile waits for them, still pressed.
            self.held.remove(&node);
            self.pressed_to(&node, Pressed::Missing, true);
            if self.lacking.insert(node.clone()) {
                self.news(JobNews::Waiting {
                    node: node.clone(),
                    waits: Waits::Missing,
                });
            }
            return;
        }
        self.lacking.remove(&node);
        // The last two outputs are the job's own: busy and progress.
        let outs_len = step.outs.len().saturating_sub(2);
        let out_types: Vec<String> = types[step.ins.len()..][..outs_len].to_vec();
        // In Safe Mode a worker job fails as one whose program cannot start,
        // even when a run before kept its result: it is not looked up.
        let held = matches!(plan.target, Target::Worker(_)) && crate::native_code_held_back();
        let known = match self.queued.get(&node) {
            Some(waiting) if same(&waiting.seen) => Some(waiting.key),
            _ => (self.keys.get(&node))
                .or_else(|| self.held.get(&node))
                .filter(|(b, _)| same(b))
                .map(|(_, k)| *k),
        };
        let key = match known {
            Some(key) => key,
            None if self.live => {
                // The key is a hash of every input, a picture of 64 MiB too:
                // made beside the engine, with a look in the folders for it.
                self.take_keys();
                let made = self.keys.get(&node).filter(|(b, _)| same(b));
                if let Some((_, key)) = made {
                    *key
                } else {
                    let asked = self.keying.get(&node).is_some_and(|(_, b)| same(b));
                    if !asked {
                        self.key_asks += 1;
                        let serial = self.key_asks;
                        let ask = KeyAsk {
                            node: node.clone(),
                            serial,
                            identity,
                            rate: io.sample_rate,
                            numbers: seen.numbers.clone(),
                            blobs: seen.blobs.clone(),
                            types: out_types.clone(),
                            look: !held,
                        };
                        if !self.results.make_key(ask) {
                            let key = job_key(&identity, io.sample_rate, &seen);
                            self.keys.insert(node.clone(), (seen.clone(), key));
                            return;
                        }
                        self.keying.insert(node.clone(), (serial, seen));
                    }
                    return;
                }
            }
            None => job_key(&identity, io.sample_rate, &seen),
        };
        let (outs, _) = step.outs.split_at(outs_len);
        let types: Vec<&str> = out_types.iter().map(String::as_str).collect();
        let mut found = if held {
            Found::No
        } else {
            self.results.get(&key, &types, self.live)
        };
        let new = matches!(found, Found::No) && !held && !self.seen.contains_key(&node);
        if new && types == ["picture"] {
            if let Some(at) = self.brought.iter().position(|(of, _)| *of == kind) {
                let kept = vec![Kept::Blob(self.brought.remove(at).1)];
                self.results.keep(key, kept.clone());
                found = Found::Kept(kept);
            }
        }
        if let Found::Later = found {
            // The folders are read beside the engine: asked again at the
            // node's next run, with the key it has now.
            self.keys.insert(node, (seen, key));
            return;
        }
        self.keys.remove(&node);
        if let Found::Kept(kept) = found {
            self.queued.remove(&node);
            self.held.remove(&node);
            self.ends_well(&node);
            self.pressed_to(&node, Pressed::Kept, false);
            for (slot, item) in outs.iter().zip(kept) {
                match item {
                    Kept::Number(v) => io.set_value(*slot, v),
                    Kept::Colour(c) => io.set_colour(*slot, c),
                    Kept::Blob(blob) => io.set_blob(*slot, blob),
                }
            }
            self.results.reused += 1;
            Sandbox::own(step, io, false, 1.0);
            if self.heard() {
                let inputs = self.named_inputs(&kind, step, io);
                let record = JobRecord {
                    node: node.clone(),
                    kind: kind.clone(),
                    version: identity,
                    key,
                    via: self.via(&inputs),
                    inputs,
                    outputs: self.named_outputs(&kind, step, io),
                    seconds: 0.0,
                    kept: true,
                };
                self.news(JobNews::Finished(Box::new(record)));
            }
            self.seen.insert(node, seen);
            return;
        }
        if self.plan_only {
            self.news(JobNews::Would {
                node: node.clone(),
                kind,
                version: identity,
                key: Some(key),
            });
            self.seen.insert(node, seen);
            return;
        }
        // Nothing kept answers them, and nobody pressed: a kind that costs
        // a run waits, its outputs as they were, until a person asks.
        let pressed = self.armed.contains_key(&node)
            || (self.queued.get(&node)).is_some_and(|waiting| same(&waiting.seen));
        if costs && !pressed {
            // Out of the line for its worker too, if its inputs changed
            // while it waited there.
            self.queued.remove(&node);
            Sandbox::own(step, io, false, 0.0);
            self.held.insert(node.clone(), (seen, key));
            self.news(JobNews::Waiting {
                node,
                waits: Waits::Press,
            });
            return;
        }
        self.held.remove(&node);
        match plan.target {
            Target::Worker(w) if self.live => {
                // One job at a time: this one waits for the one before.
                if self.worked[w].job.is_some() {
                    if !self.queued.contains_key(&node) {
                        self.news(JobNews::Waiting {
                            node: node.clone(),
                            waits: Waits::Worker,
                        });
                    }
                    let auto = match self.armed.get(&node) {
                        Some(arm) => arm.auto,
                        None => self.queued.get(&node).is_some_and(|q| q.auto),
                    };
                    self.pressed_to(&node, Pressed::Waiting, false);
                    self.queued.insert(node, Queued { seen, key, auto });
                    Sandbox::own(step, io, true, 0.0);
                    return;
                }
                self.queued.remove(&node);
                let began = self.start_job(w, step, io, key, seen);
                let came = if began {
                    Pressed::Started
                } else {
                    Pressed::Failed
                };
                self.pressed_to(&node, came, false);
            }
            Target::Worker(w) => {
                if self.start_job(w, step, io, key, seen) {
                    while !self.poll_job(w, step, io, TICK) {}
                }
            }
            Target::Wasm(k) => {
                let faults = self.faults.len();
                let started = Instant::now();
                // A job is a function of its inputs: it starts from a clean
                // state every time, and may run for much longer than a block.
                let loaded = &self.loaded[k];
                let state = plan.state..plan.state + loaded.state_bytes;
                loaded.memory.data_mut(&mut self.store)[state].fill(0);
                self.fresh = true;
                self.run_wasm(k, plan, step, io);
                self.fresh = false;
                let seconds = started.elapsed().as_secs_f64();
                if self.faults.len() > faults {
                    // The same inputs would fail the same way: the node
                    // waits for other ones.
                    let reason = self.faults.last().cloned().unwrap_or_default();
                    self.news(JobNews::Failed {
                        node: node.clone(),
                        kind,
                        version: identity,
                        seconds,
                        reason,
                    });
                    self.seen.insert(node, seen);
                    return;
                }
                let kept = outs.iter().map(|slot| kept_of(*slot, io)).collect();
                self.results.put(key, kept, self.live, false);
                self.results.ran += 1;
                Sandbox::own(step, io, false, 1.0);
                if self.heard() {
                    let inputs = self.named_inputs(&kind, step, io);
                    let record = JobRecord {
                        node: node.clone(),
                        kind: kind.clone(),
                        version: identity,
                        key,
                        via: self.via(&inputs),
                        inputs,
                        outputs: self.named_outputs(&kind, step, io),
                        seconds,
                        kept: false,
                    };
                    self.news(JobNews::Finished(Box::new(record)));
                }
                self.seen.insert(node, seen);
            }
            _ => {}
        }
    }

    /// The job each node of a worker runs now, with how far it is and its
    /// word, or waits to run (none): for a client that comes in while jobs
    /// run.
    pub fn jobs_running(&self) -> Vec<(String, Option<Running>)> {
        let mut jobs: Vec<_> = (self.worked.iter())
            .filter_map(|w| w.job.as_ref())
            .filter(|job| job.stopped.is_none())
            .map(|job| (job.node.clone(), Some((job.amount, job.word.clone()))))
            .collect();
        jobs.extend(self.queued.keys().map(|node| (node.clone(), None)));
        // Those a press reached below a job it made run, which wait for it.
        jobs.extend(self.behind.iter().map(|node| (node.clone(), None)));
        jobs.sort_by(|a, b| a.0.cmp(&b.0));
        jobs
    }

    /// The nodes that wait for a press, for `jobs`.
    pub fn jobs_held(&self) -> Vec<String> {
        let mut nodes: Vec<String> = self.held.keys().cloned().collect();
        nodes.sort();
        nodes
    }
}

/// Whether two sets of inputs are the same.
fn same_seen(a: &Seen, b: &Seen) -> bool {
    a.identity == b.identity
        && a.numbers == b.numbers
        && a.blobs.len() == b.blobs.len()
        && (a.blobs.iter().zip(&b.blobs)).all(|(a, b)| Blob::ptr_eq(a, b) || a == b)
}

/// Whether a press still holds for the inputs a node has now (`seen`):
/// unbound, or bound to the same, but for the inputs that come from jobs
/// above it ([`Arm::loose`]) and, when it was bound while bytes the node
/// is made from were missing, the pictures (only its numbers and texts
/// hold it then; `texts` says which blobs are texts).
fn holds(arm: &Arm, seen: &Seen, texts: &[bool]) -> bool {
    let Some(at) = &arm.seen else {
        return true;
    };
    let (numbers, blobs) = &arm.loose;
    let free = |marks: &Vec<bool>, i: usize| marks.get(i).copied().unwrap_or(false);
    at.identity == seen.identity
        && at.numbers.len() == seen.numbers.len()
        && (at.numbers.iter().zip(&seen.numbers).enumerate())
            .all(|(i, (a, b))| free(numbers, i) || a == b)
        && (at.blobs.iter().zip(&seen.blobs).enumerate()).all(|(i, (a, b))| {
            let picture = arm.lacked && !texts.get(i).copied().unwrap_or(false);
            free(blobs, i) || picture || Blob::ptr_eq(a, b) || a == b
        })
}

/// For each job node of `program`, by its index: the inputs set to a
/// `blob:` constant that it or any node before it reads (a constant of no
/// bytes at all is left out: it is never lacking). Other nodes get none.
fn stored_before(program: &Program, plan: &[Plan]) -> Vec<Vec<Slot>> {
    let empty = hash::of(&[]);
    let stored: HashSet<u32> = (program.stored.iter())
        .filter(|(_, hash)| *hash != empty)
        .map(|(blob, _)| *blob)
        .collect();
    // A slot as a key: its pool and its index.
    let key = |slot: Slot| match slot {
        Slot::Stream(i) => (0u8, i),
        Slot::Value(i) => (1, i),
        Slot::Event(i) => (2, i),
        Slot::Colour(i) => (3, i),
        Slot::Blob(i) => (4, i),
    };
    let mut gives: HashMap<(u8, u32), u32> = HashMap::new();
    let mut steps: Vec<Option<&Step>> = vec![None; program.nodes.len()];
    for step in program.all_steps() {
        gives.extend(step.outs.iter().map(|slot| (key(*slot), step.node)));
        steps[step.node as usize] = Some(step);
    }
    let mut found = vec![Vec::new(); program.nodes.len()];
    for (at, slots) in found.iter_mut().enumerate() {
        if !plan.get(at).is_some_and(|p| p.job) {
            continue;
        }
        let (mut look, mut seen) = (vec![at as u32], HashSet::from([at as u32]));
        while let Some(node) = look.pop() {
            let Some(step) = steps.get(node as usize).copied().flatten() else {
                continue;
            };
            for input in &step.ins {
                match input.slot {
                    Slot::Blob(b) if stored.contains(&b) => {
                        if !slots.contains(&input.slot) {
                            slots.push(input.slot);
                        }
                    }
                    slot => {
                        let from = gives.get(&key(slot)).copied();
                        if let Some(from) = from.filter(|from| seen.insert(*from)) {
                            look.push(from);
                        }
                    }
                }
            }
        }
    }
    found
}

impl Sandbox {
    /// Run a `picture.file` node: give the picture of the file its `file`
    /// input holds. New bytes are read beside the engine in a live sandbox
    /// (the node keeps what it gave until they are read), and at once
    /// otherwise, as a render waits for a job. A file that cannot be read
    /// gives no picture, says why in `said`, and is said as a failure; the
    /// node is not silenced, so the next file is read.
    fn run_file(&mut self, step: &Step, io: &mut Io<'_>) {
        use crate::picture_file::Made;
        let node = self.node_ids[step.node as usize].clone();
        let Some(input) = step.ins.first() else {
            return;
        };
        let given = io.blob(input).clone();
        self.take_file_answers();
        // Bytes are known by where they lie: the same bytes in a new place
        // are handed to the reader, which knows them by their hash and
        // does not read them again. Nothing large is compared here.
        let new = (self.files.get(&node)).is_none_or(|file| !Blob::ptr_eq(&file.given, &given));
        if new {
            // What it gave stays until the new file is read.
            let (picture, hash) = (self.files.get(&node))
                .map_or((Blob::from(&[][..]), None), |f| (f.picture.clone(), f.hash));
            let mut file = FileNode {
                given: given.clone(),
                hash,
                picture,
                reading: 0,
                ready: None,
            };
            if given.is_empty() {
                // No file, or its bytes are not here yet: no picture.
                file.ready = Some(([0; 32], Made::Failed(String::new())));
            } else {
                if self.live && self.reader.is_none() {
                    self.reader = crate::picture_file::Reader::start();
                }
                self.file_reads += 1;
                let serial = self.file_reads;
                let reader = self.reader.as_ref().filter(|_| self.live);
                match reader {
                    Some(reader) if reader.ask(&node, serial, given.clone(), hash) => {
                        file.reading = serial;
                    }
                    _ => {
                        let made = match crate::picture_file::read(&given) {
                            Ok(read) => Made::Picture(Blob::from(read.picture), read.said),
                            Err(why) => Made::Failed(why),
                        };
                        file.ready = Some((hash::of(&given), made));
                    }
                }
            }
            self.files.insert(node.clone(), file);
        }
        let Some(file) = self.files.get_mut(&node) else {
            return;
        };
        let Some((hash, ready)) = file.ready.take() else {
            return;
        };
        let (picture, said) = match ready {
            Made::Same => return,
            Made::Picture(picture, said) => {
                file.picture = picture.clone();
                file.hash = Some(hash);
                (Some(picture), said)
            }
            Made::Failed(why) if why.is_empty() => {
                file.picture = Blob::from(&[][..]);
                file.hash = None;
                (Some(file.picture.clone()), String::new())
            }
            Made::Failed(why) => {
                let said = format!("node '{node}' cannot read its file: {why}");
                // `oj make` fails, and runs no job after it: its picture is
                // not what was asked for.
                if self.once {
                    self.silenced.push((node.clone(), said.clone()));
                    self.ended_badly.insert(node.clone());
                }
                self.faults.push(said);
                // The picture holds what it gave, as a value does when its
                // node fails: a job it leads to is not asked again for it.
                (None, format!("cannot read it: {why}"))
            }
        };
        let [out, rest @ ..] = step.outs.as_slice() else {
            return;
        };
        if let Some(picture) = picture {
            io.set_blob(*out, picture);
        }
        if let Some(said_out) = rest.first() {
            io.set_blob(*said_out, Blob::from(said.as_bytes()));
        }
    }

    /// Take in the files the reader has read since. A read for bytes a
    /// node no longer has (an older number) is let go.
    fn take_file_answers(&mut self) {
        let Some(reader) = &self.reader else {
            return;
        };
        for (node, serial, hash, made) in reader.answers() {
            let Some(file) = self.files.get_mut(&node) else {
                continue;
            };
            if file.reading == serial {
                file.reading = 0;
                file.ready = Some((hash, made));
            }
        }
    }

    /// Whether a `picture.file` node's file is being read now.
    fn reading_files(&mut self) -> bool {
        // A file read and not given yet counts: its node gives it at its
        // next run, and a job before then would see the picture before.
        let pending = |f: &FileNode| f.reading != 0 || f.ready.is_some();
        if !self.files.values().any(pending) {
            return false;
        }
        self.take_file_answers();
        self.files.values().any(pending)
    }

    /// Take in the keys made beside the engine since, each for the inputs
    /// it was asked for. A key asked for inputs the node has left since
    /// (an earlier ask) is let go: the node waits for the one it asked
    /// last.
    fn take_keys(&mut self) {
        self.results.settle();
        for (node, serial, key) in std::mem::take(&mut self.results.keyed) {
            if self.keying.get(&node).is_some_and(|(s, _)| *s == serial) {
                if let Some((_, seen)) = self.keying.remove(&node) {
                    self.keys.insert(node, (seen, key));
                }
            }
        }
    }

    /// Whether an input set to a `blob:` constant that this job node or a
    /// node before it reads has no bytes yet: they are not here.
    fn lacks_bytes(&self, step: &Step, io: &Io<'_>) -> bool {
        let slots = self.stored_before.get(step.node as usize);
        slots.is_some_and(|slots| {
            slots.iter().any(|slot| {
                let input = oj_core::Input {
                    slot: *slot,
                    min: 0.0,
                    max: 0.0,
                    channels: 1,
                };
                io.blob(&input).is_empty()
            })
        })
    }

    /// The jobs that wait for the bytes of a blob, for `jobs`.
    pub fn jobs_lacking(&self) -> Vec<String> {
        let mut nodes: Vec<String> = self.lacking.iter().cloned().collect();
        nodes.sort();
        nodes
    }

    /// The picture inputs of a job that a `picture.file` node gave: the
    /// input, the node, and the hash of the file.
    fn via(&self, inputs: &[(String, String, Kept)]) -> Vec<(String, String, [u8; 32])> {
        let mut via = Vec::new();
        for (port, ty, value) in inputs {
            let Kept::Blob(picture) = value else {
                continue;
            };
            if ty != "picture" || picture.is_empty() {
                continue;
            }
            let from = (self.files.iter())
                .find(|(_, f)| Blob::ptr_eq(&f.picture, picture) && f.hash.is_some());
            if let Some((node, file)) = from {
                via.push((port.clone(), node.clone(), file.hash.unwrap_or_default()));
            }
        }
        via.sort();
        via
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
            let said = format!("node '{node}' was silenced: {reason}");
            if self.once {
                self.silenced.push((node.clone(), said.clone()));
            }
            self.faults.push(said);
            plan.target = Target::Faulted;
        }
        if self.once {
            self.ended_badly.insert(node.clone());
        }
        silence(step, io);
    }
}

/// What an output of a job holds now, as it is kept.
fn kept_of(slot: Slot, io: &Io<'_>) -> Kept {
    match slot {
        Slot::Colour(_) => Kept::Colour(io.colour_out(slot)),
        Slot::Blob(_) => Kept::Blob(io.blob_out(slot).clone()),
        _ => Kept::Number(io.value_out(slot)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shipped_kind_is_compiled_before_a_node_asks_for_it() {
        let root = crate::kinds::shipped_root();
        let mut library = Library::discover(std::slice::from_ref(&root));
        library.kinds.retain(|id, _| id == "audio.delay");
        let dir = std::env::temp_dir().join(format!("oj-ahead-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        crate::prebuilt::build(library.clone(), &root, &dir).unwrap();
        library.prebuilt = Some(crate::kinds::Prebuilt {
            dir: dir.clone(),
            serves: root,
        });
        let sandbox = Sandbox::new(64).unwrap();
        sandbox.compile_ahead(library.clone());
        let (wasm, _) = library.wasm("audio.delay").unwrap();
        let hash = crate::hash::of(&wasm);
        let until = Instant::now() + Duration::from_secs(60);
        while !sandbox.compiled.lock().unwrap().contains_key(&hash) {
            assert!(Instant::now() < until, "it was not compiled ahead");
            std::thread::sleep(Duration::from_millis(5));
        }
        std::fs::remove_dir_all(&dir).unwrap();
        // The one compiled ahead is the one a node gets: with it kept under
        // the hash of bytes that are no module, those bytes give it.
        let module = sandbox.compiled.lock().unwrap()[&hash].clone();
        assert!(sandbox.module("k", b"no module").is_err());
        let other = crate::hash::of(b"no module");
        sandbox.compiled.lock().unwrap().insert(other, module);
        assert!(sandbox.module("k", b"no module").is_ok());
    }

    #[test]
    fn a_node_starts_from_nothing_where_another_was() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let mut sandbox = Sandbox::new(64).unwrap();
        let (wasm, _) = library.wasm("audio.delay").unwrap();
        let spec = library.kinds["audio.delay"].spec.clone();
        let loaded = sandbox.load("audio.delay", &wasm, &spec).unwrap();
        let bytes = loaded.state_bytes;
        sandbox.loaded.push(loaded);
        let held = |sandbox: &Sandbox, at: usize| {
            let data = sandbox.loaded[0].memory.data(&sandbox.store);
            data[at..at + bytes].iter().any(|b| *b != 0)
        };
        let first = sandbox.state_for("a", 0).unwrap();
        assert!(!held(&sandbox, first));
        // All of its memory is used: the state, and texts past it.
        let memory = sandbox.loaded[0].memory;
        memory.data_mut(&mut sandbox.store)[first..].fill(7);
        // One past it, partly in memory that was there, starts from nothing.
        let second = sandbox.state_for("b", 0).unwrap();
        assert!(second >= first + bytes);
        assert!(!held(&sandbox, second));
        // And one in the place of a node that is gone.
        sandbox.loaded[0].free.push(first);
        assert_eq!(sandbox.state_for("c", 0).unwrap(), first);
        assert!(!held(&sandbox, first));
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

    /// A plasma job of this seed, as a patch's program.
    fn plasma(library: &Library, seed: u32) -> Program {
        let text = format!("node p picture.plasma seed={seed} width=2 height=2\n");
        let patch = oj_core::Patch::parse_with(&text, &library.specs()).unwrap();
        oj_core::compile(&patch, &library.specs()).unwrap()
    }

    /// The jobs that finished since, with the key each was kept under and
    /// its picture.
    fn finished(sandbox: &mut Sandbox) -> Vec<([u8; 32], Kept)> {
        let news = std::mem::take(&mut sandbox.job_news);
        let done = news.into_iter().filter_map(|news| match news {
            JobNews::Finished(record) => Some((record.key, record.outputs[0].2.clone())),
            _ => None,
        });
        done.collect()
    }

    #[test]
    fn a_key_made_for_inputs_a_node_has_left_is_not_taken_for_the_ones_it_has() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        // What seed 2 is kept under, and makes, when nothing is late.
        let mut alone = Sandbox::new(crate::BLOCK).unwrap();
        alone.keep_news = true;
        let mut player =
            crate::play::Player::with_sandbox(plasma(&library, 2), &library, 48_000, alone)
                .unwrap();
        player.prime();
        let wanted = finished(&mut player.sandbox);
        assert_eq!(wanted.len(), 1);

        // Served: the key of seed 1 is held on its thread while the seed
        // turns to 2, so that it comes after the node asked for seed 2's.
        let mut live = Sandbox::new(crate::BLOCK).unwrap();
        live.live = true;
        live.keep_news = true;
        let (go, gate) = std::sync::mpsc::channel();
        live.results.gate = Some(gate);
        let mut player =
            crate::play::Player::with_sandbox(plasma(&library, 1), &library, 48_000, live).unwrap();
        player.prime();
        assert_eq!(player.sandbox.key_asks, 1);
        player.swap(plasma(&library, 2), &library).unwrap();
        player.prime();
        assert_eq!(player.sandbox.key_asks, 2);
        go.send(()).unwrap();
        go.send(()).unwrap();
        let made = finish(&mut player);
        // The job ran once, for seed 2, under seed 2's key.
        assert_eq!(made.len(), 1, "no job finished");
        assert_eq!(made[0].0, wanted[0].0, "kept under another input's key");
        assert!(
            matches!((&made[0].1, &wanted[0].1), (Kept::Blob(a), Kept::Blob(b)) if a == b),
            "not seed 2's picture"
        );
        // And never again: the answer for seed 1 asks nothing more.
        for _ in 0..100 {
            player.prime();
        }
        assert!(finished(&mut player.sandbox).is_empty());
        assert_eq!(player.sandbox.results.ran, 1);
        assert_eq!(player.sandbox.key_asks, 2);
    }

    /// A served sandbox, its keys held on their thread until `go` lets
    /// each one through, and a worker kind that costs a run (`test.costs`,
    /// in a folder of the test's own; its program is never started).
    fn pressed_kind(name: &str) -> (Library, Sandbox, std::sync::mpsc::Sender<()>, PathBuf) {
        let dir = std::env::temp_dir().join(format!("oj-press-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let kind = dir.join("test.costs");
        std::fs::create_dir_all(&kind).unwrap();
        std::fs::write(
            kind.join("kind.oj"),
            "kind test.costs\nclock job\nworker ./never\ncosts attempt\n\
             in prompt value text default=\"\"\nout said value text\n",
        )
        .unwrap();
        std::fs::write(kind.join("README.md"), "A kind that costs a run.\n").unwrap();
        // Not a program: it cannot start, and nothing outside is reached.
        std::fs::write(kind.join("never"), "not a program\n").unwrap();
        let library = Library::discover(&[crate::kinds::shipped_root(), dir.clone()]);
        let mut live = Sandbox::new(crate::BLOCK).unwrap();
        live.live = true;
        live.keep_news = true;
        live.allow_workers = true;
        let (go, gate) = std::sync::mpsc::channel();
        live.results.gate = Some(gate);
        (library, live, go, dir)
    }

    fn said(library: &Library, words: &str) -> Program {
        let text = format!("node gen test.costs prompt=\"{words}\"\n");
        let patch = oj_core::Patch::parse_with(&text, &library.specs()).unwrap();
        oj_core::compile(&patch, &library.specs()).unwrap()
    }

    /// Run blocks until `done` holds of the job news heard, for at most 30
    /// seconds; then a few more, to hear what would come after. Returns
    /// all the news heard.
    fn hear_until(
        player: &mut crate::play::Player,
        done: impl Fn(&[JobNews]) -> bool,
    ) -> Vec<JobNews> {
        let until = Instant::now() + Duration::from_secs(30);
        let mut news = Vec::new();
        while !done(&news) && Instant::now() < until {
            player.prime();
            news.append(&mut player.sandbox.job_news);
            std::thread::yield_now();
        }
        for _ in 0..20 {
            player.prime();
        }
        news.append(&mut player.sandbox.job_news);
        news
    }

    /// Run a few hundred blocks, far less than the pause in time: what
    /// is heard meanwhile.
    fn hear_a_while(player: &mut crate::play::Player) -> Vec<JobNews> {
        let mut news = Vec::new();
        for _ in 0..200 {
            player.prime();
            news.append(&mut player.sandbox.job_news);
        }
        news
    }

    fn asked(news: &[JobNews]) -> usize {
        (news.iter())
            .filter(|n| matches!(n, JobNews::Started { .. } | JobNews::Failed { .. }))
            .count()
    }

    fn waits_press(news: &[JobNews]) -> bool {
        news.iter().any(|n| {
            matches!(
                n,
                JobNews::Waiting {
                    waits: Waits::Press,
                    ..
                }
            )
        })
    }

    #[test]
    fn a_live_node_is_made_once_its_inputs_rest_not_at_each_change() {
        let (library, mut live, _go, dir) = pressed_kind("live");
        // Keys are made at once here: only the time of the pause is held.
        live.results.gate = None;
        let mut player =
            crate::play::Player::with_sandbox(said(&library, "b"), &library, 48_000, live).unwrap();
        let news = hear_until(&mut player, waits_press);
        assert!(waits_press(&news) && asked(&news) == 0, "{news:?}");
        assert!(player.sandbox.latch("nobody", true).is_err());
        player.sandbox.latch("gen", true).unwrap();
        // Typing: each change comes within the pause of the one before.
        for words in ["bo", "boa", "boat", "boat!"] {
            player.swap(said(&library, words), &library).unwrap();
            let news = hear_until(&mut player, waits_press);
            assert!(waits_press(&news), "{words}: {news:?}");
            assert_eq!(asked(&news), 0, "{words}: asked before the pause");
            player.sandbox.clock += LIVE_PAUSE / 2;
            let news = hear_a_while(&mut player);
            assert_eq!(asked(&news), 0, "{words}: asked within the pause");
        }
        // The words rest for the pause: one job is asked (its program
        // cannot start here, so it fails at once), for the last words.
        player.sandbox.clock += LIVE_PAUSE;
        let news = hear_until(&mut player, |news| asked(news) > 0);
        assert_eq!(asked(&news), 1, "{news:?}");
        assert!(
            player.sandbox.pressed.is_empty(),
            "nobody waits for its answer"
        );
        // A failed job is not run again by itself, however long it rests.
        player.sandbox.clock += LIVE_PAUSE * 10;
        let news = hear_a_while(&mut player);
        assert_eq!(asked(&news), 0, "{news:?}");
        // New words, at rest again: one more job.
        player.swap(said(&library, "ship"), &library).unwrap();
        hear_until(&mut player, waits_press);
        player.sandbox.clock += LIVE_PAUSE * 2;
        let news = hear_until(&mut player, |news| asked(news) > 0);
        assert_eq!(asked(&news), 1, "{news:?}");
        // Not live any more: new words wait for a press, however long.
        player.sandbox.latch("gen", false).unwrap();
        assert!(player.sandbox.jobs_live().is_empty());
        player.swap(said(&library, "shop"), &library).unwrap();
        let news = hear_until(&mut player, waits_press);
        assert!(waits_press(&news), "{news:?}");
        player.sandbox.clock += LIVE_PAUSE * 10;
        let news = hear_a_while(&mut player);
        assert_eq!(asked(&news), 0, "{news:?}");
        assert_eq!(player.sandbox.jobs_held(), ["gen"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A picture file being read for node `node`, as a photo still decoded.
    fn reading(sandbox: &mut Sandbox, node: &str) {
        let file = FileNode {
            given: Blob::from(&b"photo"[..]),
            hash: None,
            picture: Blob::from(&[][..]),
            reading: u64::MAX,
            ready: None,
        };
        sandbox.files.insert(node.to_string(), file);
    }

    #[test]
    fn a_file_read_and_not_given_yet_is_still_read() {
        let (_library, mut live, _go, dir) = pressed_kind("ready");
        reading(&mut live, "photo");
        let file = live.files.get_mut("photo").unwrap();
        file.reading = 0;
        file.ready = Some(([0; 32], crate::picture_file::Made::Same));
        // Read beside the engine, its picture not given yet: a press now
        // would be answered by the picture before.
        assert!(live.reading_files());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_press_made_while_a_photo_is_read_is_bound_to_the_rest_and_let_go_when_it_changes() {
        let (library, mut live, _go, dir) = pressed_kind("reading");
        live.results.gate = None;
        let mut player =
            crate::play::Player::with_sandbox(said(&library, "boat"), &library, 48_000, live)
                .unwrap();
        hear_until(&mut player, waits_press);
        reading(&mut player.sandbox, "photo");
        player.sandbox.press("gen").unwrap();
        player.prime();
        // Bound at once to its words, which no read gives.
        assert!(!player.sandbox.presses_unbound());
        // Words nobody confirmed: the press is let go.
        player.swap(said(&library, "ship"), &library).unwrap();
        reading(&mut player.sandbox, "photo");
        player.prime();
        assert_eq!(
            std::mem::take(&mut player.sandbox.pressed),
            [("gen".to_string(), Pressed::Dropped)]
        );
        // The read ends: nothing runs for "ship".
        player.sandbox.files.clear();
        let news = hear_until(&mut player, waits_press);
        assert_eq!(asked(&news), 0, "{news:?}");
        player.sandbox.clock += LIVE_PAUSE * 10;
        let news = hear_a_while(&mut player);
        assert_eq!(asked(&news), 0, "{news:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_press_whose_inputs_change_while_its_key_is_made_is_let_go_and_runs_nothing() {
        let (library, live, go, dir) = pressed_kind("key");
        let mut player =
            crate::play::Player::with_sandbox(said(&library, "boat"), &library, 48_000, live)
                .unwrap();
        // The key of "boat" is being made, held on its thread; then a press.
        player.prime();
        assert_eq!(player.sandbox.key_asks, 1);
        player.sandbox.press("gen").unwrap();
        assert!(player.sandbox.presses_unbound());
        // The node runs: the press takes "boat", its key still being made.
        player.prime();
        assert!(!player.sandbox.presses_unbound());
        assert!(player.sandbox.pressed.is_empty());
        assert_eq!(
            player.sandbox.key_asks, 1,
            "asked again for the same inputs"
        );
        // The words change before the key comes: the press is let go.
        player.swap(said(&library, "ship"), &library).unwrap();
        player.prime();
        assert_eq!(
            std::mem::take(&mut player.sandbox.pressed),
            [("gen".to_string(), Pressed::Dropped)]
        );
        assert_eq!(player.sandbox.key_asks, 2);
        // Both keys come, the late one of "boat" first: nothing runs, and
        // the node waits for a press for "ship".
        go.send(()).unwrap();
        go.send(()).unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        let mut news = Vec::new();
        while Instant::now() < until {
            player.prime();
            news.append(&mut player.sandbox.job_news);
            if news.iter().any(|n| {
                matches!(
                    n,
                    JobNews::Waiting {
                        waits: Waits::Press,
                        ..
                    }
                )
            }) {
                break;
            }
            std::thread::yield_now();
        }
        for _ in 0..50 {
            player.prime();
        }
        news.append(&mut player.sandbox.job_news);
        let waits = news.iter().filter(
            |n| matches!(n, JobNews::Waiting { node, waits: Waits::Press } if node == "gen"),
        );
        assert_eq!(waits.count(), 1);
        assert!(
            !news
                .iter()
                .any(|n| matches!(n, JobNews::Started { .. } | JobNews::Failed { .. })),
            "a job was asked"
        );
        assert!(player.sandbox.pressed.is_empty());
        assert_eq!(player.sandbox.jobs_held(), ["gen"]);
        assert_eq!(player.sandbox.key_asks, 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_press_made_while_its_key_is_made_is_for_those_inputs_and_asks_one_job() {
        let (library, live, go, dir) = pressed_kind("key-same");
        let mut player =
            crate::play::Player::with_sandbox(said(&library, "boat"), &library, 48_000, live)
                .unwrap();
        player.prime();
        player.sandbox.press("gen").unwrap();
        player.prime();
        // The same words again (an edit that changed nothing): the press holds.
        player.swap(said(&library, "boat"), &library).unwrap();
        player.prime();
        assert!(player.sandbox.pressed.is_empty());
        go.send(()).unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        while player.sandbox.pressed.is_empty() && Instant::now() < until {
            player.prime();
            std::thread::yield_now();
        }
        // One job was asked, for "boat": its program cannot start here, so it
        // failed, and says why. Nothing more is asked by itself.
        assert_eq!(
            std::mem::take(&mut player.sandbox.pressed),
            [("gen".to_string(), Pressed::Failed)]
        );
        for _ in 0..50 {
            player.prime();
        }
        let news = std::mem::take(&mut player.sandbox.job_news);
        let failed = news.iter().filter(|n| matches!(n, JobNews::Failed { .. }));
        assert_eq!(failed.count(), 1);
        assert!(!news.iter().any(|n| matches!(n, JobNews::Waiting { .. })));
        assert_eq!(player.sandbox.key_asks, 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The jobs a player finishes once its node's keys can come, the
    /// first of them within 30 seconds.
    fn finish(player: &mut crate::play::Player) -> Vec<([u8; 32], Kept)> {
        let mut made = Vec::new();
        let until = Instant::now() + Duration::from_secs(30);
        while made.is_empty() && Instant::now() < until {
            player.prime();
            made = finished(&mut player.sandbox);
            std::thread::yield_now();
        }
        made
    }

    #[test]
    fn a_late_key_whose_result_is_kept_does_not_answer_for_other_inputs() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let mut alone = Sandbox::new(crate::BLOCK).unwrap();
        alone.keep_news = true;
        let mut player =
            crate::play::Player::with_sandbox(plasma(&library, 3), &library, 48_000, alone)
                .unwrap();
        player.prime();
        let wanted = finished(&mut player.sandbox);

        let mut live = Sandbox::new(crate::BLOCK).unwrap();
        live.live = true;
        live.keep_news = true;
        let (go, gate) = std::sync::mpsc::channel();
        live.results.gate = Some(gate);
        let mut player =
            crate::play::Player::with_sandbox(plasma(&library, 1), &library, 48_000, live).unwrap();
        // Seeds 1 and 2 are made and kept.
        for seed in [1, 2] {
            player.swap(plasma(&library, seed), &library).unwrap();
            go.send(()).unwrap();
            assert_eq!(finish(&mut player).len(), 1);
        }
        // Back to seed 1, whose result is kept, and on to 3 before its key
        // comes: seed 1's key is not taken for seed 3.
        player.swap(plasma(&library, 1), &library).unwrap();
        player.prime();
        player.swap(plasma(&library, 3), &library).unwrap();
        player.prime();
        go.send(()).unwrap();
        go.send(()).unwrap();
        let made = finish(&mut player);
        assert_eq!(made.len(), 1, "no job finished");
        assert_eq!(made[0].0, wanted[0].0, "answered under another input's key");
        assert!(
            matches!((&made[0].1, &wanted[0].1), (Kept::Blob(a), Kept::Blob(b)) if a == b),
            "not seed 3's picture"
        );
        assert_eq!(player.sandbox.results.ran, 3);
        assert_eq!(player.sandbox.key_asks, 4);
    }
}
