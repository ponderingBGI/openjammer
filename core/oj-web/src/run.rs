//! Running kinds in a page.
//!
//! A kind is a WebAssembly module of its own, and this module imports
//! nothing, so it cannot call one. The page does: it asks what to do next,
//! does it, and asks again until the block is done. There are four things
//! to do: copy bytes into a kind's memory, call the kind, copy bytes out,
//! and fill bytes with zero. Everything else is decided here, by the code
//! the `oj` host uses: where a node's inputs and outputs lie in the kind's
//! memory, how what a kind wrote is checked, and when each clock ticks.
//!
//! A page cannot stop a kind that runs on, and a kind may grow its own
//! memory as far as the browser lets it. A page that runs kinds it does not
//! trust runs this in a worker thread, which it can end.

use oj_core::abi::{self, Layout, Placed, Shelf, PICTURE_HEAD, RGBA8};
use oj_core::{Beat, Blob, Const, Engine, Io, Kinds, Program, Slot, Step, AUDIO, MAIN};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

#[path = "arriving.rs"]
mod arriving;
#[path = "camera.rs"]
mod camera;
#[path = "machines.rs"]
mod machines;
#[path = "pasts.rs"]
mod pasts;
#[path = "photo.rs"]
mod photo;
#[path = "pieces.rs"]
mod pieces;
#[path = "player.rs"]
mod player;
#[path = "recorder.rs"]
mod recorder;
#[path = "split.rs"]
mod split;
pub use player::songs;
pub use split::Half;

/// The most frames one block may have: the size a page's audio thread asks for.
pub const BLOCK: usize = 128;
/// The most channels of its input a page gives: more than that is left out.
pub const INPUTS: usize = 32;
/// How often the main clock ticks, in Hz.
pub const MAIN_RATE: f32 = 60.0;
/// Mebibytes this module asks of a kind's memory unless the kind says otherwise.
const MEMORY: u32 = 256;

/// How many lines are kept for a page that does not ask what happened.
const TOLD: usize = 1000;

/// Bytes of given blobs that the page keeps for no running patch: past this
/// the ones the running patch does not name are let go, and the page is
/// told they are missing if a patch names them again.
const KEPT: usize = if cfg!(test) { 1 << 20 } else { 256 << 20 };

/// Copy `len` bytes from this module's memory into the kind's.
const WRITE: u32 = 1;
/// Call the kind's `oj_process`.
const CALL: u32 = 2;
/// Copy `len` bytes from the kind's memory into this module's.
const READ: u32 = 3;
/// Fill `len` bytes of the kind's memory with zero.
const ZERO: u32 = 4;

/// One thing for the page to do, as six words: what, which module, and
/// three numbers. For a copy they are the address in the kind's memory, the
/// address in this module's and the length; for a call the node's state,
/// the kind's table and the frames, and the sixth word is the sample rate
/// as the bits of an `f32`; to fill with zero, the address, nothing and the
/// length.
pub type Todo = [u32; 6];

/// A kind's module as the page loaded it.
struct Module {
    layout: Layout,
    state_bytes: usize,
    next_state: usize,
    /// States of nodes that are gone, to be given to new ones.
    free: Vec<usize>,
    /// States that were not filled with zero yet, by their address: each is
    /// before the node it was given to runs for the first time.
    unclean: BTreeSet<usize>,
    /// Whether a run was brought all of the ports: the first one is, which
    /// grows the kind's memory to hold them.
    laid: bool,
    /// Bytes this module may ask of the kind's memory, and the same in mebibytes.
    room: usize,
    mebibytes: u32,
    /// A copy of the kind's memory from its table to the end of its ports.
    mirror: Vec<u8>,
    /// The input blobs runs left in the kind's memory.
    shelf: Shelf,
    /// Where the blobs of the run under way lie.
    placed: Placed,
}

/// The modules the page loaded, under the numbers the page keeps them by.
/// A number is never given twice, so one that is let go leaves nothing.
#[derive(Default)]
struct Modules {
    held: BTreeMap<usize, Module>,
    next: usize,
}

impl Modules {
    fn push(&mut self, module: Module) -> usize {
        self.held.insert(self.next, module);
        self.next += 1;
        self.next - 1
    }
}

impl core::ops::Index<usize> for Modules {
    type Output = Module;
    /// A module that a plan names is held for as long as the plan is.
    fn index(&self, k: usize) -> &Module {
        &self.held[&k]
    }
}

impl core::ops::IndexMut<usize> for Modules {
    fn index_mut(&mut self, k: usize) -> &mut Module {
        self.held.get_mut(&k).expect("a planned module is held")
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Target {
    /// A node of the module with this index.
    Wasm(usize),
    /// `audio.out`: what the page hears.
    Out,
    /// `audio.in`: what the page's microphone hears.
    In,
    /// `ctl.print`: says its text when it changes.
    Print,
    /// `picture.out`: keeps the picture it reads, for the page to show.
    Picture,
    /// `picture.file`: gives the picture of a file the page decoded.
    Photo,
    /// `video.in`: gives what a camera of the page sees.
    Camera,
    /// `audio.recorder`: hands what it records to the page.
    Recorder,
    /// `ctl.probe`, which a page reads with `watch`.
    Quiet,
    /// `ctl.transport`: plays, and gives beats, as on the `oj` host.
    Transport,
    /// `audio.player`: plays a song the page read, in time with the transport.
    Player,
    /// `keys.in` or `midi.in`: gives the notes the page plays to it, as on
    /// the `oj` host (`note`).
    Notes(oj_notes::Source),
    /// `midi.out`: what it is given goes to a machine, through the page.
    Machine,
    /// `timeline.track`: plays a track of the song, as on the `oj` host;
    /// whether its `notes` output leads anywhere.
    Track(bool),
    /// A node that failed, or whose kind cannot run here.
    Silent,
}

#[derive(Clone, Copy)]
struct Plan {
    target: Target,
    state: usize,
    job: bool,
}

/// Where a node's state is.
struct State {
    module: usize,
    at: usize,
}

/// The inputs a job node last ran with, to see that nothing changed.
struct Seen {
    /// The module that ran: one loaded anew runs again.
    module: usize,
    numbers: Vec<u32>,
    blobs: Vec<Blob>,
}

/// What was noted for a node when the page was given work for it.
struct Pending {
    /// The node, as the running program counts them.
    node: u32,
    module: usize,
    job: bool,
    /// Its state, when it had not been filled with zero before.
    unclean: Option<usize>,
}

#[derive(Clone, Copy, PartialEq, Default)]
enum Phase {
    /// Between two nodes.
    #[default]
    Idle,
    /// The kind was called and its ports were read back.
    Ports,
    /// The blobs it published were read.
    Blobs,
}

/// Target of an O(1) in-place constant parameter update on a running stage.
pub(crate) struct FastTarget {
    pub clock: u32,
    pub step_index: usize,
    pub node: u32,
    pub input_index: usize,
    pub slot: Slot,
}

/// New constant value for an O(1) in-place parameter update.
#[derive(Clone, Copy)]
pub(crate) enum FastValue {
    Number(f32),
    Colour([f32; 4]),
}

/// What is running.
struct Going {
    engine: Engine,
    beat: Beat,
    plan: Vec<Plan>,
    /// How many channels the page hears: the most any `audio.out` is
    /// given, and none when the patch has no `audio.out`.
    channels: usize,
    primed: bool,
    /// The outputs of each kind as the running program was compiled with
    /// them: the name and the type, in the order of its slots.
    outs: BTreeMap<String, Vec<(String, String)>>,
    /// Which of its clocks another engine runs.
    split: split::Split,
    /// Map from node id to node index (reuses `HashMap<String, usize>`).
    node_idx: HashMap<String, usize>,
    /// Per-node `(clock, step_index)` for O(1) in-place parameter updates.
    step_of: Vec<(u32, usize)>,
    /// Dense flags for value/colour slots driven by a wire or MIDI hand that
    /// cannot be mutated as plain unwired constants.
    wired_values: Vec<bool>,
}

/// The kinds a page loaded and the patch it runs with them.
#[derive(Default)]
pub struct Stage {
    sample_rate: u32,
    modules: Modules,
    by_kind: BTreeMap<String, usize>,
    /// Modules that another took the place of while a program planned
    /// with them may still run.
    retired: Vec<usize>,
    states: BTreeMap<String, State>,
    /// Boxed: each step of a block takes it out and puts it back, which
    /// then moves a pointer, not the engine.
    going: Option<Box<Going>>,
    /// The ids of the nodes that run, as the program counts them.
    names: Vec<String>,
    /// A module was loaded since the program was planned: it is planned
    /// again before the next block.
    stale: bool,
    /// Samples of the last audio block: for each frame one per channel.
    heard: Vec<f32>,
    /// The same as it reaches the speakers, see [`Stage::card`].
    card: Vec<f32>,
    /// It holds the last block.
    carded: bool,
    /// Where the sound of the program before an edit goes over into the new one's.
    seam: oj_core::level::Seam,
    /// How many frames the last block of sound had.
    length: usize,
    /// The fader and the meter of each `audio.out` node.
    outlets: BTreeMap<String, oj_core::level::Outlet>,
    /// What the page's input took for the next block: for each frame one
    /// sample per channel, at [`Stage::input`].
    input: Vec<f32>,
    /// How many channels it has: none when the page gave nothing.
    input_channels: usize,
    /// The page gave it since the last block.
    input_new: bool,
    /// What each `audio.in` node takes of it.
    inlets: BTreeMap<String, oj_core::level::Inlet>,
    /// Lines for the page, in the words of a service: `print` and `failed`.
    told: Vec<String>,
    shown: BTreeMap<String, Blob>,
    /// The picture the page last asked for, held while the page reads it.
    pixels: Option<Blob>,
    seen: BTreeMap<String, Seen>,
    /// Nodes that failed while they ran, with the module they ran in. Such
    /// a node stays silent until its module is loaded anew or the patch is
    /// run again.
    failed: BTreeMap<String, usize>,
    /// The node the page is doing work for, so a block that is let go
    /// leaves nothing half done.
    pending: Option<Pending>,
    /// Nodes whose kind cannot run here and that were said so.
    absent: BTreeMap<String, String>,
    /// Clocks still to run in this call: the clock and its frames.
    clocks: VecDeque<(u32, usize)>,
    /// Clocks an edit made new, in the order they tick in: each runs once
    /// for no frames before the next block, and a block let go keeps them.
    unprimed: Vec<u32>,
    /// The clock being run: its number, its frames and the node it is at.
    at: Option<(u32, usize, usize)>,
    audio_done: bool,
    phase: Phase,
    queue: VecDeque<Todo>,
    todo: Todo,
    /// Whether the node being run is a job, which starts clean.
    fresh: bool,
    /// The blobs the node being run published: where, and the bytes.
    got: Vec<(usize, Vec<u8>)>,
    /// The bytes of `blob:` constants the page gave, checked, by hash.
    given: BTreeMap<[u8; 32], Blob>,
    /// Such bytes that come a piece at a time.
    arriving: BTreeMap<[u8; 32], arriving::Arriving>,
    /// The hashes whose bytes the page was told are missing.
    said_missing: BTreeSet<[u8; 32]>,
    /// The transports of the patch, by node, which go on across an edit.
    transports: oj_transport::Transports,
    /// The players of the patch, by node, and the songs they play.
    players: oj_player::Players,
    /// The files its players name, each with whether only they read it.
    songs: BTreeMap<[u8; 32], bool>,
    /// The songs the page was told are missing.
    said_songs: BTreeSet<[u8; 32]>,
    /// Notes the page played, waiting for the block that holds their frame.
    notes: oj_notes::Inbox,
    /// The song and what each `timeline.track` node plays of it, as the
    /// `oj` host plays them (`oj_timeline::host`).
    timeline: oj_timeline::Conductor,
    /// The value inputs the song's lanes move.
    aims: oj_timeline::host::Aims,
    /// Each `timeline.track` node with the transport it follows and its
    /// `arm` input, said to the conductor before the transport runs.
    track_arms: Vec<(String, String, Option<oj_core::Input>)>,
    /// Sounds of the song that could not be played, said once each, and
    /// whether that is because the page does not hold their bytes.
    said_unplayable: BTreeMap<[u8; 32], bool>,
    /// Which clocks this engine runs; the page has another for the rest.
    half: Half,
    /// The ticks the other engine was not asked for yet: the clock and its
    /// frames.
    owed: Vec<(u32, usize)>,
    /// What is said to the other engine, kept for its room.
    message: Vec<u8>,
    sizes: split::Sizes,
    /// Stored blobs the other engine holds and this one does not.
    elsewhere: BTreeSet<[u8; 32]>,
    /// The last picture shown of each output, and the number it was given.
    marks: Vec<(String, Blob, u32)>,
    marked: u32,
    /// The pictures of the photo files the patch reads, decoded by the page.
    photos: photo::Photos,
    /// What the page's cameras see, for the nodes that take it.
    cameras: camera::Cameras,
    recorders: recorder::Recorders,
    /// What each `audio.out` node played last.
    pasts: pasts::Pasts,
    /// What its `midi.out` nodes say, for the page to send.
    machines: machines::Machines,
    /// Sound its nodes made, for the page to take away and keep.
    pieces: pieces::Pieces,
}

/// A picture of so many pixels, four bytes each, as the engine holds one.
fn picture_of(width: u32, height: u32, pixels: &[u8]) -> Result<Blob, String> {
    if width as u64 * height as u64 * 4 != pixels.len() as u64 {
        return Err("the pixels are not as many as the size says".to_string());
    }
    let mut blob = Vec::with_capacity(PICTURE_HEAD + pixels.len());
    for word in [width, height, RGBA8, 0] {
        blob.extend_from_slice(&word.to_le_bytes());
    }
    blob.extend_from_slice(pixels);
    Ok(Blob::from(blob))
}

impl Stage {
    /// The events due on an input of a node in the next block, for tests.
    #[cfg(test)]
    pub(crate) fn due(&self, node: &str, input: usize) -> Vec<oj_core::Event> {
        let Some(going) = &self.going else {
            return Vec::new();
        };
        let program = going.engine.program();
        let Some(at) = program.nodes.iter().position(|n| n == node) else {
            return Vec::new();
        };
        going.engine.due(at as u32, input).collect()
    }

    /// Take in a kind's module that the page instantiated: how large its
    /// memory is now and what its `oj_state_bytes()` says. Returns the
    /// number the page keeps it under.
    pub fn module(
        &mut self,
        kinds: &Kinds,
        id: &str,
        memory: usize,
        state_bytes: usize,
    ) -> Result<usize, String> {
        let spec = kinds.get(id).ok_or_else(|| {
            format!("kind '{id}' is not known: say 'kind' with its kind.oj first")
        })?;
        if spec.is_patch() || !spec.worker.is_empty() {
            return Err(format!("kind '{id}' is not made of a module"));
        }
        let mebibytes = spec.memory_limit.unwrap_or(MEMORY);
        let room = (mebibytes as usize).saturating_mul(1 << 20);
        // How much the ports take is counted from nothing first, so that a
        // memory near the largest address cannot wrap around the check.
        let ports = Layout::new(spec, 0, BLOCK).end as u64;
        let fits = memory as u64 + 16 + ports <= room as u64 && state_bytes <= room;
        let table = memory.saturating_add(15) / 16 * 16;
        let layout = Layout::new(spec, if fits { table } else { 0 }, BLOCK);
        if !fits {
            return Err(format!(
                "kind '{id}' needs more than the {mebibytes} MiB it may use for its ports \
                 (a 'limit memory' line in its kind.oj sets another size)"
            ));
        }
        let mut mirror = vec![0; layout.end - table];
        layout.write_table(&mut mirror, table);
        let number = self.modules.push(Module {
            next_state: layout.end,
            layout,
            state_bytes,
            free: Vec::new(),
            unclean: BTreeSet::new(),
            laid: false,
            room,
            mebibytes,
            mirror,
            shelf: Shelf::default(),
            placed: Placed::default(),
        });
        // A block under way may point into what is let go here.
        self.stop_block();
        let before = self.by_kind.insert(id.to_string(), number);
        if let Some(old) = before {
            // The program that runs may be planned with the module this
            // one takes the place of, and a patch that does not compile
            // keeps that program going: then the old module stays whole
            // until the next program is in place. Otherwise it goes now.
            let plans = self.going.iter().flat_map(|going| &going.plan);
            match plans
                .into_iter()
                .any(|plan| plan.target == Target::Wasm(old))
            {
                true => self.retired.push(old),
                false => self.release(old),
            }
        }
        self.stale = true;
        Ok(number)
    }

    /// Let go of a module that no plan names any more, and of what was
    /// noted of nodes in it.
    fn release(&mut self, k: usize) {
        self.states.retain(|_, state| state.module != k);
        self.failed.retain(|_, module| *module != k);
        self.modules.held.remove(&k);
    }

    /// How many modules are held.
    #[cfg(test)]
    pub fn modules_held(&self) -> usize {
        self.modules.held.len()
    }

    /// How many outputs keep a volume and a meter.
    #[cfg(test)]
    pub fn outlets_held(&self) -> usize {
        self.outlets.len()
    }

    /// Whether a module was loaded since the program was planned, so that
    /// it wants planning again before the next block.
    pub fn stale(&self) -> bool {
        self.stale
    }

    /// Run `program`, the patch compiled, from now on, at this sample rate.
    pub fn start(&mut self, program: Program, kinds: &Kinds, sample_rate: u32, half: Half) {
        self.sample_rate = sample_rate;
        self.half = half;
        self.going = None;
        self.unprimed.clear();
        self.states.clear();
        self.seen.clear();
        self.shown.clear();
        self.absent.clear();
        self.failed.clear();
        self.sizes.clear();
        self.marks.clear();
        // An output starts again at its volume, with its meter at rest.
        self.outlets.clear();
        self.inlets.clear();
        self.drop_recorders(|_| false);
        self.pasts.clear();
        self.pending = None;
        for module in self.modules.held.values_mut() {
            module.next_state = module.layout.end;
            module.free.clear();
            module.unclean.clear();
            module.shelf.clear();
        }
        self.stop_block();
        self.swap(program, kinds);
        self.stale = false;
    }

    /// Take in an edit before the next block: the patch or the kinds
    /// changed, or a module was loaded. `program` is the patch compiled
    /// now, or nothing when it does not compile, which leaves the program
    /// before running.
    pub fn edited(&mut self, program: Option<Program>, kinds: &Kinds) {
        if self.going.is_none() {
            return;
        }
        // A block the page did not finish is let go.
        self.stop_block();
        if let Some(program) = program {
            self.swap(program, kinds);
        }
        self.stale = false;
    }

    /// Let go of the block under way. What was noted for a node the page
    /// had not finished is taken back: a job runs again, the blobs are
    /// copied again, and a state that was to be filled with zero still is.
    fn stop_block(&mut self) {
        if let Some(pending) = self.pending.take() {
            let node = self
                .names
                .get(pending.node as usize)
                .map_or("", String::as_str);
            if pending.job {
                self.seen.remove(node);
            }
            if let Some(module) = self.modules.held.get_mut(&pending.module) {
                module.shelf.clear();
                module.unclean.extend(pending.unclean);
            }
        }
        self.clocks.clear();
        self.queue.clear();
        self.got.clear();
        self.at = None;
        self.phase = Phase::Idle;
        self.fresh = false;
    }

    /// Put `program` in the place of the one that runs. Nodes that are in
    /// both keep their state, what they last gave and the beat of their clocks.
    fn swap(&mut self, mut program: Program, kinds: &Kinds) {
        // The song's lanes can move what a knob of a device turns.
        let spec = |kind: &str| kinds.get(kind);
        oj_timeline::host::part_hands(&mut program, spec);
        let mut plan = vec![
            Plan {
                target: Target::Silent,
                state: 0,
                job: false
            };
            program.nodes.len()
        ];
        // Each node by its id, so that planning takes a time in proportion
        // to the patch.
        let mut named: HashMap<&str, usize> = HashMap::new();
        for (at, node) in program.nodes.iter().enumerate() {
            named.entry(node.as_str()).or_insert(at);
        }
        // One that went into a group or came out of one plays on.
        if let Some(going) = &mut self.going {
            let plays = |kind: &str| kinds.get(kind).is_some_and(|spec| !spec.job);
            let moved = oj_core::moved(going.engine.program(), &program, plays);
            going.engine.rename(&moved);
            for (from, to) in moved {
                self.players.rename(&from, &to);
                if let Some(state) = self.states.remove(&from) {
                    self.states.insert(to.clone(), state);
                }
                self.pasts.rename(&from, &to);
                self.machines.outbox.rename(&from, &to);
                if let Some(module) = self.failed.remove(&from) {
                    self.failed.insert(to, module);
                }
            }
        }
        // A node that is gone gives its state back, so that a node added
        // later under its id starts new and a long session does not grow.
        let modules = &mut self.modules.held;
        self.states.retain(|node, state| {
            let stays = named.contains_key(node.as_str());
            if let (false, Some(module)) = (stays, modules.get_mut(&state.module)) {
                module.free.push(state.at);
            }
            stays
        });
        self.failed
            .retain(|node, _| named.contains_key(node.as_str()));
        self.seen
            .retain(|node, _| named.contains_key(node.as_str()));
        self.shown
            .retain(|node, _| named.contains_key(node.as_str()));
        // An output keeps its fader and meter only while its node is still
        // an output: one that was another kind meanwhile starts again.
        let of = |kind: &str| -> HashSet<&str> {
            (program.all_steps())
                .filter(|step| program.kinds[step.kind as usize] == kind)
                .map(|step| program.nodes[step.node as usize].as_str())
                .collect()
        };
        let (outs, ins) = (of("audio.out"), of("audio.in"));
        self.outlets.retain(|node, _| outs.contains(node.as_str()));
        self.inlets.retain(|node, _| ins.contains(node.as_str()));
        self.marks.retain(|(what, ..)| {
            let node = what
                .rsplit_once('.')
                .map_or(what.as_str(), |(node, _)| node);
            named.contains_key(node) || named.contains_key(what.as_str())
        });
        self.keep_sizes(|node| named.contains_key(node));
        self.cameras.keep(|node| named.contains_key(node));
        let split = match self.half {
            Half::Both => Default::default(),
            _ => split::Split::new(&program, kinds),
        };
        let mut absent = BTreeMap::new();
        let mut outs = BTreeMap::new();
        // Whether each module still fits its kind, found once per module.
        let mut fits: HashMap<usize, bool> = HashMap::new();
        for step in program.all_steps() {
            let node = &program.nodes[step.node as usize];
            let id = &program.kinds[step.kind as usize];
            let spec = kinds.get(id);
            let job = spec.is_some_and(|spec| spec.job);
            if let Some(spec) = spec.filter(|_| !outs.contains_key(id)) {
                let ports = spec.outs.iter();
                let named: Vec<_> = ports.map(|p| (p.name.clone(), p.ty.clone())).collect();
                outs.insert(id.clone(), named);
            }
            if let Some(target) = self.plan_half(&split, program.clocks[step.node as usize]) {
                plan[step.node as usize].target = target;
                continue;
            }
            // A module is used only for the kind it was loaded for: after
            // its kind.oj changed, its ports lie elsewhere.
            let module = self.by_kind.get(id).copied();
            let same = module.is_some_and(|k| {
                *fits.entry(k).or_insert_with(|| {
                    let loaded = &self.modules[k].layout;
                    spec.is_some_and(|spec| *loaded == Layout::new(spec, loaded.table, BLOCK))
                })
            });
            let mut why = None;
            let mut target = match (id.as_str(), module) {
                ("audio.out", _) => Target::Out,
                ("ctl.print", _) => Target::Print,
                ("picture.out", _) => Target::Picture,
                ("ctl.probe", _) => Target::Quiet,
                ("audio.in", _) => Target::In,
                (recorder::KIND, _) => Target::Recorder,
                // A page has no way to other programs.
                ("video.out", _) => Target::Silent,
                // Nor to lamps.
                ("light.out", _) => Target::Silent,
                // A page plays on one output, and the room hears that.
                ("audio.cue", _) => Target::Silent,
                ("video.in", _) => Target::Camera,
                ("picture.file", _) => Target::Photo,
                // Notes the page plays (`note`): the keys of the computer,
                // and the browser's MIDI devices passed on by the page.
                ("keys.in", _) => Target::Notes(oj_notes::Source::Keys),
                ("midi.in", _) => Target::Notes(oj_notes::Source::Midi),
                (machines::KIND, _) => Target::Machine,
                ("ctl.transport", _) => Target::Transport,
                (player::PLAYER, _) => Target::Player,
                // Whether its notes lead anywhere is known below.
                (oj_timeline::TRACK_KIND, _) => Target::Track(false),
                (_, Some(_)) if !same => {
                    why = Some(format!(
                        "its kind '{id}' changed since its module was loaded: load the module again"
                    ));
                    Target::Silent
                }
                // It failed in this module and was said so then.
                (_, Some(k)) if self.failed.get(node) == Some(&k) => Target::Silent,
                (_, Some(k)) => Target::Wasm(k),
                (_, None) if spec.is_some_and(|spec| !spec.worker.is_empty()) => {
                    why = Some(format!(
                        "its kind '{id}' is run by a program on a computer and cannot run in a page"
                    ));
                    Target::Silent
                }
                (_, None) => {
                    why = Some(format!("its kind '{id}' has no module in this page"));
                    Target::Silent
                }
            };
            let mut state = 0;
            if let Target::Wasm(k) = target {
                match self.state_for(node, k) {
                    Some(at) => state = at,
                    None => {
                        target = Target::Silent;
                        let mebibytes = self.modules[k].mebibytes;
                        why = Some(format!(
                            "it does not fit, its kind may use {mebibytes} MiB for all its nodes"
                        ));
                    }
                }
            }
            if let Some(why) = why {
                absent.insert(node.clone(), format!("node '{node}' was silenced: {why}"));
            }
            plan[step.node as usize] = Plan { target, state, job };
        }
        for (node, why) in &absent {
            if self.absent.get(node) != Some(why) {
                self.tell(format!("failed {why}"));
            }
        }
        self.absent = absent;
        // No node is planned with a module that another took the place
        // of, so what those held is let go and a long session of loading
        // modules again does not grow.
        for k in core::mem::take(&mut self.retired) {
            self.release(k);
        }
        self.names = program.nodes.clone();
        let transports = program.all_steps().filter_map(|step| {
            let id = &program.kinds[step.kind as usize];
            (id == "ctl.transport").then(|| program.nodes[step.node as usize].as_str())
        });
        let transports: Vec<String> = transports.map(str::to_string).collect();
        self.transports
            .prepare(transports.iter().map(String::as_str));
        self.timeline.transports(&transports);
        self.keep_players(&program);
        let tracks = oj_timeline::host::tracks(
            &program,
            &|kind| program.kinds[kind as usize] == oj_timeline::TRACK_KIND,
            &|kind| program.kinds[kind as usize] == "ctl.transport",
        );
        for (node, _, connected) in &tracks {
            if let Some(&at) = named.get(node.as_str()) {
                plan[at].target = Target::Track(*connected);
            }
        }
        // The step of each node, the first of its id.
        let mut steps: HashMap<u32, &Step> = HashMap::new();
        for step in program.all_steps() {
            steps.entry(step.node).or_insert(step);
        }
        self.track_arms = (tracks.iter())
            .filter_map(|(node, transport, _)| {
                let step = steps.get(&(*named.get(node.as_str())? as u32))?;
                Some((node.clone(), transport.clone()?, step.ins.get(2).copied()))
            })
            .collect();
        let followed: Vec<_> = tracks.into_iter().map(|(n, t, _)| (n, t)).collect();
        self.timeline.prepare(&followed);
        self.prepare_pasts(&program);
        self.prepare_recorders(&program);
        self.prepare_machines(&program);
        let lanes = self.timeline.lanes();
        // What a hand or a lane gives the pictures comes with their numbers.
        if self.half != Half::Pictures {
            let coming = self.timeline.coming();
            self.aims
                .prepare(&program, |kind| kinds.get(kind), lanes, coming);
        }
        let sources = program.all_steps().filter_map(|step| {
            let id = &program.kinds[step.kind as usize];
            (id == "keys.in" || id == "midi.in").then(|| program.nodes[step.node as usize].as_str())
        });
        self.notes.prepare(sources);
        let heard = program
            .steps
            .iter()
            .filter(|step| program.kinds[step.kind as usize] == "audio.out");
        let channels = heard
            .filter_map(|step| Some(step.ins.first()?.channels as usize))
            .max()
            .unwrap_or(0);
        let mut node_idx: HashMap<String, usize> = HashMap::with_capacity(program.nodes.len());
        let mut step_of: Vec<(u32, usize)> = vec![(u32::MAX, 0); program.nodes.len()];
        let mut wired_values: Vec<bool> = vec![false; program.values.len()];
        for (clock, steps_slice) in [
            (AUDIO, program.steps.as_slice()),
            (MAIN, program.main.as_slice()),
        ]
        .into_iter()
        .chain(
            program
                .ticks
                .iter()
                .enumerate()
                .map(|(k, c)| (k as u32 + 2, c.steps.as_slice())),
        ) {
            for (step_idx, step) in steps_slice.iter().enumerate() {
                let n = step.node as usize;
                if step_of[n].0 == u32::MAX {
                    step_of[n] = (clock, step_idx);
                    node_idx.insert(program.nodes[n].clone(), n);
                }
                for out in &step.outs {
                    if let Slot::Value(v) | Slot::Colour(v) = out
                        && let Some(flag) = wired_values.get_mut(*v as usize)
                    {
                        *flag = true;
                    }
                }
            }
        }
        for &(own, wire) in &program.parted {
            if let Some(flag) = wired_values.get_mut(own as usize) {
                *flag = true;
            }
            if let Some(flag) = wired_values.get_mut(wire as usize) {
                *flag = true;
            }
        }
        let mut engine = Engine::new(program, self.sample_rate as f32, BLOCK);
        self.stock(&mut engine, &split);
        match self.going.take() {
            Some(mut going) => {
                self.seam.changed();
                let fresh = going.beat.swap(going.engine.program(), engine.program());
                engine.carry(&going.engine);
                oj_timeline::host::take_held(&mut self.timeline, &mut engine);
                // A clock that is new has not run yet: like at the start, it
                // runs once for no frames so that its rate is known.
                self.unprimed.extend(fresh);
                self.going = Some(Box::new(Going {
                    engine,
                    beat: going.beat,
                    plan,
                    channels,
                    primed: going.primed,
                    outs,
                    split,
                    node_idx,
                    step_of,
                    wired_values,
                }));
            }
            None => {
                self.going = Some(Box::new(Going {
                    beat: Beat::new(engine.program(), self.sample_rate, MAIN_RATE),
                    engine,
                    plan,
                    channels,
                    primed: false,
                    outs,
                    split,
                    node_idx,
                    step_of,
                    wired_values,
                }));
            }
        }
        // One of its recorders may be read now that was not.
        self.want_takes();
    }

    /// Check whether `(node, input_index)` can be updated in place as an
    /// unwired constant number or colour input without recompiling the patch.
    pub(crate) fn plan_fast_set(
        &self,
        node: &str,
        input_index: usize,
        is_colour: bool,
    ) -> Option<FastTarget> {
        if self.half != Half::Both || self.stale || self.at.is_some() {
            return None;
        }
        let going = self.going.as_ref()?;
        let &n = going.node_idx.get(node)?;
        let (clock, step_index) = *going.step_of.get(n)?;
        let node_u32 = n as u32;
        let step = going.engine.schedule(clock).get(step_index)?;
        let inp = step.ins.get(input_index)?;
        if inp.offset.is_some() {
            return None;
        }
        match (is_colour, inp.slot) {
            (false, Slot::Value(v))
                if !going.wired_values.get(v as usize).copied().unwrap_or(true) =>
            {
                Some(FastTarget {
                    clock,
                    step_index,
                    node: node_u32,
                    input_index,
                    slot: inp.slot,
                })
            }
            (true, Slot::Colour(c))
                if !going.wired_values.get(c as usize).copied().unwrap_or(true) =>
            {
                Some(FastTarget {
                    clock,
                    step_index,
                    node: node_u32,
                    input_index,
                    slot: inp.slot,
                })
            }
            _ => None,
        }
    }

    /// Apply a previously validated O(1) constant parameter update in place.
    pub(crate) fn commit_fast_set(
        &mut self,
        target: &FastTarget,
        port_key: &str,
        value: FastValue,
        given: bool,
    ) {
        let Some(going) = self.going.as_mut() else {
            return;
        };
        match value {
            FastValue::Number(v) => {
                going.engine.set_value_in_place(
                    target.clock,
                    target.step_index,
                    target.input_index,
                    target.slot,
                    v,
                    given,
                );
                self.aims
                    .set_constant(port_key, target.node, target.slot, v);
            }
            FastValue::Colour(c) => {
                going.engine.set_colour_in_place(
                    target.clock,
                    target.step_index,
                    target.input_index,
                    target.slot,
                    c,
                    given,
                );
            }
        }
        self.seam.changed();
    }

    /// The module a node runs in and the address of its state there, once it
    /// has run.
    pub fn state_of(&self, node: &str) -> Option<(usize, usize)> {
        let state = self.states.get(node)?;
        let module = self.modules.held.get(&state.module)?;
        (!module.unclean.contains(&state.at)).then_some((state.module, state.at))
    }

    /// The address of a node's state, or nothing when it does not fit.
    fn state_for(&mut self, node: &str, k: usize) -> Option<usize> {
        if let Some(state) = self.states.get(node) {
            if state.module == k {
                return Some(state.at);
            }
            // Its kind's module was loaded anew: the node starts new in it.
            if let Some(old) = self.modules.held.get_mut(&state.module) {
                old.free.push(state.at);
            }
        }
        let module = &mut self.modules[k];
        let at = match module.free.pop() {
            Some(at) => at,
            None => {
                let at = module.next_state.next_multiple_of(16);
                if at + module.state_bytes > module.room {
                    self.states.remove(node);
                    return None;
                }
                module.next_state = at + module.state_bytes;
                at
            }
        };
        module.unclean.insert(at);
        let state = State { module: k, at };
        self.states.insert(node.to_string(), state);
        Some(at)
    }

    /// Room for what the page's input took for the next block, `channels`
    /// samples for each of its frames, side by side. A block the page writes
    /// nothing for hears silence.
    pub fn input(&mut self, channels: usize) -> &mut [f32] {
        self.input_channels = channels.min(INPUTS);
        self.input_new = true;
        self.input.resize(INPUTS * BLOCK, 0.0);
        &mut self.input[..self.input_channels * BLOCK]
    }

    /// Start a block of `frames` frames of sound, at most [`BLOCK`], and
    /// every tick of another clock that falls inside it. The page then asks
    /// [`Stage::todo`] until it says there is nothing left. An edit is taken
    /// in before, with [`Stage::edited`].
    pub fn run(&mut self, frames: usize) {
        if self.going.is_none() {
            return;
        }
        // A block the page did not finish is let go.
        self.stop_block();
        if !std::mem::take(&mut self.input_new) {
            self.input_channels = 0;
        }
        let Some(going) = &mut self.going else { return };
        // Before time starts, every node on the main clock or on a clock of
        // its own runs once for no frames, so its values exist. So does a
        // clock an edit made new, before the block that may hear it.
        let unprimed = self.unprimed.drain(..).map(|c| (c, 0));
        if !going.primed {
            going.primed = true;
            self.clocks = going.beat.clocks().into_iter().map(|c| (c, 0)).collect();
        } else {
            self.clocks.extend(unprimed);
        }
        let (half, split) = (self.half, &going.split);
        self.clocks.retain(|(clock, _)| split.runs(half, *clock));
        self.clocks.push_back((AUDIO, frames.min(BLOCK)));
        self.audio_done = false;
    }

    /// What the page does next, or nothing when the block is done.
    pub fn todo(&mut self) -> Option<&Todo> {
        loop {
            if let Some(todo) = self.queue.pop_front() {
                self.todo = todo;
                return Some(&self.todo);
            }
            if !self.advance() {
                return None;
            }
        }
    }

    /// The page could not do what it was last told: 1 when the kind failed
    /// while it ran, 2 when its memory would not grow, 3 when the bytes are
    /// not inside its memory.
    pub fn failed(&mut self, why: u32) {
        if self.phase == Phase::Idle {
            return;
        }
        let reason = match why {
            1 => "its kind failed",
            2 => "the memory of its kind could not grow",
            _ => "it published a text, picture or bytes that do not fit what it said",
        };
        self.queue.clear();
        // The copy of its blobs may be among what was not done, so the next
        // node that is given the same ones copies them again.
        let pending = self.pending.as_ref().map(|pending| pending.module);
        if let Some(module) = pending.and_then(|k| self.modules.held.get_mut(&k)) {
            module.shelf.clear();
        }
        self.with_step(|stage, plan, step, io| stage.fault(plan, step, io, reason));
        self.finish_step();
    }

    fn finish_step(&mut self) {
        self.phase = Phase::Idle;
        self.fresh = false;
        self.pending = None;
        self.got.clear();
        if let Some((_, _, index)) = &mut self.at {
            *index += 1;
        }
    }

    /// Give `run` the node being run. The engine is taken out for the call,
    /// so `run` has the whole stage besides.
    fn with_step<R>(
        &mut self,
        run: impl FnOnce(&mut Stage, &mut Vec<Plan>, &Step, &mut Io<'_>) -> R,
    ) -> Option<R> {
        let (clock, frames, index) = self.at?;
        let mut going = self.going.take()?;
        let plan = &mut going.plan;
        let done = going
            .engine
            .step(clock, index, frames, |step, io| run(self, plan, step, io));
        self.going = Some(going);
        done
    }

    /// Go one step on. False when there is nothing left to do in this block.
    fn advance(&mut self) -> bool {
        match self.phase {
            Phase::Ports => {
                let ready = self.with_step(|stage, plan, step, io| stage.ports(plan, step, io));
                match ready {
                    Some(true) => self.phase = Phase::Blobs,
                    _ => self.finish_step(),
                }
                return true;
            }
            Phase::Blobs => {
                self.with_step(|stage, plan, step, io| stage.publish(plan, step, io));
                self.finish_step();
                return true;
            }
            Phase::Idle => {}
        }
        let Some(going) = &mut self.going else {
            return false;
        };
        let Some((clock, frames, index)) = self.at else {
            // The next clock: one that is waiting, or a tick that fell
            // inside the sound run so far, the earliest first.
            let next = self.clocks.pop_front().or_else(|| {
                let due = self.audio_done.then(|| going.beat.tick(&going.engine))??;
                Some((due.clock, due.frames))
            });
            let Some((clock, frames)) = next else {
                return false;
            };
            if !going.split.runs(self.half, clock) {
                self.owe(clock, frames);
                return true;
            }
            going.engine.begin(clock, frames);
            if clock == AUDIO {
                // Notes are given in the block of sound that holds their frame.
                self.notes.begin(going.beat.done(), frames);
                // A transport tells the frame its status holds from, as on the `oj` host.
                self.transports.begin(going.beat.done(), frames);
                // What each transport says of where it stands is this block's.
                let transport = self.transports.first();
                if self.timeline.comes(transport.as_deref(), frames) {
                    self.aims.comes();
                }
                self.timeline.begin_block(frames);
                self.heard.clear();
                self.heard.resize(frames * going.channels, 0.0);
                self.length = frames;
                self.carded = false;
            }
            self.at = Some((clock, frames, 0));
            return true;
        };
        if index >= going.engine.schedule(clock).len() {
            if clock == AUDIO {
                self.notes.end();
                going.beat.pass(frames);
                self.audio_done = true;
                let late = going.engine.latency();
                self.remembered(frames, late);
            }
            self.at = None;
            return true;
        }
        let waits = self.with_step(|stage, plan, step, io| stage.begin(plan, step, io));
        match waits {
            Some(true) => self.phase = Phase::Ports,
            _ => self.finish_step(),
        }
        true
    }

    /// Start one node. True when the page has work to do for it.
    fn begin(&mut self, plan: &mut [Plan], step: &Step, io: &mut Io<'_>) -> bool {
        // The inputs the song's lanes move hold the lanes' values for this
        // block, or their own constants where a lane does not play.
        (self.aims).set(step.node, &self.timeline, &mut self.notes, io);
        let planned = plan[step.node as usize];
        let k = match planned.target {
            Target::Wasm(k) => k,
            Target::Out => {
                self.remember(step, io);
                // The frames of all channels lie side by side. A patch with
                // several outputs hears their sum, and an output with fewer
                // channels than the patch has fills the rest with its last.
                // At its volume, muted or not, and metered.
                let wide = (self.heard.len() / io.frames.max(1)).max(1);
                let node = self.names[step.node as usize].as_str();
                // Its name is copied only the first time, not every block.
                let outlet = match self.outlets.get_mut(node) {
                    Some(outlet) => outlet,
                    None => self.outlets.entry(node.to_string()).or_default(),
                };
                outlet.hear(step, io, &mut self.heard, wide);
                return false;
            }
            Target::In => {
                let node = self.names[step.node as usize].as_str();
                if !self.inlets.contains_key(node) {
                    self.inlets.insert(node.to_string(), Default::default());
                }
                if let Some(inlet) = self.inlets.get_mut(node) {
                    inlet.hear(step, io, &self.input, self.input_channels);
                }
                return false;
            }
            Target::Print => {
                // Input 0 is the rate. The run for no frames before time
                // starts is not a reading.
                if let Some(input) = step.ins.get(1).filter(|_| io.frames > 0) {
                    let blob = io.blob(input);
                    let node = self.node(step);
                    if self.shown.get(&node) != Some(blob) {
                        let text = String::from_utf8_lossy(blob).into_owned();
                        self.tell(format!("print {node} {}", Const::Text(text)));
                        self.shown.insert(node, blob.clone());
                    }
                }
                return false;
            }
            Target::Picture => {
                // Input 0 is the rate, as with a print.
                if let Some(input) = step.ins.get(1).filter(|_| io.frames > 0) {
                    let blob = io.blob(input).clone();
                    self.shown.insert(self.node(step), blob);
                }
                return false;
            }
            Target::Photo => {
                self.run_photo(step, io);
                return false;
            }
            Target::Camera => {
                self.run_camera(step, io);
                return false;
            }
            Target::Recorder => {
                self.run_recorder(step, io);
                return false;
            }
            Target::Quiet => return false,
            Target::Transport => {
                let node = self.node(step);
                // Whether each of its tracks is armed in this block, before
                // what it plays is worked out.
                for (track, transport, arm) in &self.track_arms {
                    if *transport == node {
                        let armed = arm.is_some_and(|i| io.value(&i) >= 0.5);
                        self.timeline.arm(track, armed);
                    }
                }
                let timeline: &mut dyn oj_transport::Follower = &mut self.timeline;
                self.transports.run_with(&node, step, io, Some(timeline));
                // Where it stood, for the lanes that follow it.
                if let Some(transport) = self.transports.get(&node) {
                    let (now, next) = (transport.head().position, transport.position());
                    self.timeline.stood(&node, now, next);
                }
                for problem in core::mem::take(&mut self.transports.problems) {
                    self.tell(format!("problem {problem}"));
                }
                return false;
            }
            Target::Player => {
                self.run_player(step, io);
                return false;
            }
            Target::Notes(source) => {
                let node = self.names[step.node as usize].as_str();
                self.notes.run(node, source, step, io);
                return false;
            }
            Target::Machine => {
                let node = self.names[step.node as usize].as_str();
                self.machines.outbox.run(node, step, io);
                return false;
            }
            Target::Track(connected) => {
                let node = self.names[step.node as usize].as_str();
                oj_timeline::host::run_track(
                    &mut self.timeline,
                    &self.aims,
                    node,
                    connected,
                    step,
                    io,
                );
                return false;
            }
            Target::Silent => {
                abi::silence(step, io);
                return false;
            }
        };
        // Its name is looked at where it is, not copied every block.
        let node = self.names[step.node as usize].as_str();
        if planned.job {
            let seen = job_inputs(k, step, io);
            let same = |(a, b): (&Blob, &Blob)| Blob::ptr_eq(a, b) || a == b;
            if self.seen.get(node).is_some_and(|was| {
                was.module == k
                    && was.numbers == seen.numbers
                    && was.blobs.len() == seen.blobs.len()
                    && was.blobs.iter().zip(&seen.blobs).all(same)
            }) {
                return false;
            }
            // The same inputs give the same result, also when it is a
            // failure: the node waits for other ones either way.
            self.seen.insert(node.to_string(), seen);
            self.fresh = true;
        }
        let fresh = self.fresh;
        // Where the sound waits, a large blob comes over several runs; a
        // render and the engine of the pictures wait for all of it.
        let hurry = self.half == Half::Sound && !fresh && abi::can_wait(step, io);
        let module = &mut self.modules[k];
        let table = module.layout.table;
        // Blobs go after the last node state, and stay there while
        // something reads them. The kind writes its own after them.
        let arena = module.next_state.next_multiple_of(16);
        module.placed.end = arena;
        if module.layout.has_blobs {
            let blobs = step
                .ins
                .iter()
                .filter(|i| matches!(i.slot, Slot::Blob(_)))
                .map(|i| io.blob(i));
            // What it makes lies over what it read, so it reads it whole.
            let hurry = hurry && !module.layout.publishes_blobs;
            if module.layout.publishes_blobs {
                module.shelf.clear();
            }
            // Room below them for the states of nodes put in later.
            let spare = match module.layout.publishes_blobs {
                true => 0,
                false => abi::MORE_NODES * module.state_bytes,
            };
            let (room, placed) = (module.room, &mut module.placed);
            if !(module.shelf).place(arena, spare, blobs, room, hurry, placed) {
                let reason = format!(
                    "it was given more than the {} MiB its kind may use",
                    module.mebibytes
                );
                self.fault(plan, step, io, &reason);
                return false;
            }
        } else {
            module.placed.at.clear();
            module.placed.copy.clear();
        }
        let layout = &module.layout;
        layout.clear_outputs(step, io, &mut module.mirror, table, fresh);
        layout.write_inputs(step, io, &mut module.mirror, table, &module.placed);
        let k = k as u32;
        // A node starts with a state of zeros, and a job starts with one
        // every time: it is a function of its inputs.
        let unclean = module.unclean.take(&planned.state);
        if (unclean.is_some() || fresh) && module.state_bytes > 0 {
            let state = [planned.state as u32, 0, module.state_bytes as u32];
            self.queue.push_back(order(ZERO, k, state, 0));
        }
        self.pending = Some(Pending {
            node: step.node,
            module: k as usize,
            job: planned.job,
            unclean,
        });
        let at = module.mirror.as_ptr() as usize;
        let place = |from: usize, len: usize| [from as u32, (at + from - table) as u32, len as u32];
        let queue = &mut self.queue;
        if module.laid {
            layout.for_written(step, io, &mut |from, len| {
                queue.push_back(order(WRITE, k, place(from, len), 0));
            });
        } else {
            let all = place(table, layout.end - table);
            queue.push_back(order(WRITE, k, all, 0));
        }
        // A blob goes over from where it lies, with no copy between: the
        // shelf holds it until the page has copied it.
        for (to, blob, part) in &module.placed.copy {
            let bytes = [
                *to as u32,
                blob[part.clone()].as_ptr() as u32,
                part.len() as u32,
            ];
            queue.push_back(order(WRITE, k, bytes, 0));
        }
        let call = [planned.state as u32, table as u32, io.frames as u32];
        queue.push_back(order(CALL, k, call, io.sample_rate.to_bits()));
        // Only what the kind may have written comes back: its outputs.
        layout.for_outputs(step, io, &mut |from, len| {
            queue.push_back(order(READ, k, place(from, len), 0));
        });
        true
    }

    /// The kind ran and its ports are back. Ask for the blobs it published.
    /// True when there are any to wait for.
    fn ports(&mut self, plan: &mut [Plan], step: &Step, io: &mut Io<'_>) -> bool {
        let Target::Wasm(k) = plan[step.node as usize].target else {
            return false;
        };
        let module = &mut self.modules[k];
        module.laid = true;
        let table = module.layout.table;
        let published = module.layout.published(step, &module.mirror, table);
        for (start, len, limit) in published {
            let mut bytes = Vec::new();
            if len > limit || bytes.try_reserve_exact(len).is_err() {
                self.queue.clear();
                self.got.clear();
                let reason = "it published a text, picture or bytes that do not fit what it said";
                self.fault(plan, step, io, reason);
                return false;
            }
            bytes.resize(len, 0);
            let read = [start as u32, bytes.as_ptr() as u32, len as u32];
            self.got.push((start, bytes));
            if len > 0 {
                self.queue.push_back(order(READ, k as u32, read, 0));
            }
        }
        if self.got.is_empty() {
            self.publish(plan, step, io);
            return false;
        }
        true
    }

    /// Everything a run wrote is here: check it and hand it on.
    fn publish(&mut self, plan: &mut [Plan], step: &Step, io: &mut Io<'_>) {
        let planned = plan[step.node as usize];
        let Target::Wasm(k) = planned.target else {
            return;
        };
        let module = &self.modules[k];
        let table = module.layout.table;
        let got = &self.got;
        let bytes = |start: usize, len: usize| {
            let found = got.iter().find(|(at, b)| *at == start && b.len() == len);
            found.map(|(_, bytes)| &bytes[..])
        };
        let layout = &module.layout;
        let fits = layout.fits(step, &module.mirror, table, &bytes);
        let outside = !fits
            || (layout.read_outputs(step, io, &module.mirror, table, self.fresh, &bytes)).outside;
        if outside {
            let reason = "it published a text, picture or bytes that do not fit what it said";
            return self.fault(plan, step, io, reason);
        }
        // The last two outputs of a job are its own: busy and progress.
        if let (true, [.., busy, progress]) = (planned.job, step.outs.as_slice()) {
            io.set_value(*busy, 0.0);
            io.set_value(*progress, 1.0);
        }
    }

    fn node(&self, step: &Step) -> String {
        self.names[step.node as usize].clone()
    }

    /// Say why a node failed and put its outputs where they go on failure.
    /// A node is stopped for good. A job only loses this run: it is a
    /// function of its inputs, so it runs again when they change.
    fn fault(&mut self, plan: &mut [Plan], step: &Step, io: &mut Io<'_>, reason: &str) {
        let node = self.node(step);
        let planned = &mut plan[step.node as usize];
        if planned.job {
            self.tell(format!("failed node '{node}' failed a job: {reason}"));
        } else {
            self.tell(format!("failed node '{node}' was silenced: {reason}"));
            if let Target::Wasm(k) = planned.target {
                self.failed.insert(node, k);
            }
            planned.target = Target::Silent;
        }
        abi::silence(step, io);
    }

    /// Keep a line for the page. A page that never asks loses the oldest.
    /// Give `engine` the bytes the page gave for its `blob:` constants, and
    /// tell the page once about each it has not given.
    fn stock(&mut self, engine: &mut Engine, split: &split::Split) {
        for (hash, given) in engine.stored() {
            // What only the other engine reads is asked for there, and a
            // song is read elsewhere (`player.rs`).
            if !split.needs(self.half, &hash) || self.only_plays(&hash) {
                continue;
            }
            match self.given.get(&hash) {
                Some(blob) => drop(engine.give(&hash, blob)),
                None if !given && !self.holds(&hash) && self.said_missing.insert(hash) => {
                    self.tell(format!("missing blob:{}", oj_core::hash::hex(&hash)));
                }
                None => {}
            }
        }
        let mut held: usize = self.given.values().map(|blob| blob.len()).sum();
        if held > KEPT {
            let named = engine.stored();
            let sounds = self.timeline.song().sounds();
            self.given.retain(|hash, blob| {
                let keep = named.contains_key(hash) || sounds.contains(hash) || held <= KEPT;
                if !keep {
                    held -= blob.len();
                }
                keep
            });
        }
    }

    /// Put a note the page played in line for its frame: as soon as it can
    /// be heard (the next block), or at a frame of the patch. Playing is not
    /// editing: nothing is stamped or kept. Refused while nothing plays.
    pub fn note(
        &mut self,
        node: &str,
        play: oj_notes::Play,
        when: oj_notes::When,
        row: u8,
    ) -> Result<(), String> {
        let Some(going) = &self.going else {
            return Err("the patch does not play yet: say `run` first".to_string());
        };
        let to = oj_notes::To::Node(node.to_string());
        match when {
            oj_notes::When::Now => self.notes.put_row(going.beat.done(), to, play, row, true),
            oj_notes::When::At(frame) => self.notes.put_row(frame, to, play, row, false),
        }
    }

    /// Sound a note on the instrument a `timeline.track` node plays, from
    /// the next block: never recorded. Refused while nothing plays.
    pub fn audition(&mut self, node: &str, event: oj_core::Event) -> Result<(), String> {
        if self.going.is_none() {
            return Err("the patch does not play yet: say `run` first".to_string());
        }
        self.timeline.audition(node, event)
    }

    /// Give an event to each of these inputs, on the first frame of the next
    /// block, beside whatever is wired there. Refused while nothing plays.
    pub fn give_event(
        &mut self,
        reached: &[oj_group::InputAt],
        event: oj_core::Event,
    ) -> Result<(), String> {
        let Some(going) = &mut self.going else {
            return Err("the patch does not play yet: say `run` first".to_string());
        };
        for to in reached {
            let at = going
                .engine
                .program()
                .nodes
                .iter()
                .position(|n| *n == to.node);
            if !at.is_some_and(|at| going.engine.give_event(at as u32, to.input, event)) {
                return Err(format!(
                    "{} cannot take this now: it is not on the audio clock, or it holds as many as it can until the next block",
                    to.node
                ));
            }
        }
        Ok(())
    }

    /// Take the bytes of a `blob:` constant, which the caller checked
    /// against their hash. Inputs that name them hold them from the next
    /// node that runs on.
    pub fn give(&mut self, hash: [u8; 32], bytes: Blob) {
        if let Some(going) = &mut self.going {
            going.engine.give(&hash, &bytes);
        }
        self.said_missing.remove(&hash);
        self.said_unplayable.remove(&hash);
        self.given.insert(hash, bytes);
        self.feed_sounds();
    }

    /// The song moves along under the transport `node`, and what plays goes
    /// on where `command` has it: said before that song is given.
    pub fn along(&mut self, node: &str, command: oj_transport::Command) -> Result<f64, String> {
        let found = self.transports.get(node);
        let Some(beats) = found.and_then(|transport| transport.along(command)) else {
            return Ok(0.0);
        };
        self.transports
            .ask(node, oj_transport::Command::Along(beats))?;
        self.timeline.along(node, beats);
        Ok(beats)
    }

    /// Play `song` from the next block on, its lanes moving the inputs they
    /// name, as the `oj` host plays a song.
    pub fn set_song(&mut self, song: oj_timeline::Song) {
        self.timeline.set_song(song);
        self.aims.aim(self.timeline.lanes(), self.timeline.coming());
        self.timeline.forget_sounds();
        self.feed_sounds();
    }

    /// Have `song` come in place of the one that plays on a beat, or nothing.
    pub fn cue(&mut self, next: Option<(f64, oj_timeline::Song)>) {
        self.timeline.cue(next);
        self.aims.wait(self.timeline.coming());
        self.timeline.forget_sounds();
        self.feed_sounds();
    }

    /// Whether the song that waited came (see [`oj_timeline::Conductor::came`]).
    pub fn came(&self) -> bool {
        self.timeline.came()
    }

    /// The song that plays.
    pub fn song(&self) -> &oj_timeline::Song {
        self.timeline.song()
    }

    /// Say once each sound the song plays that the page has not given
    /// decoded: `missing sound:<hash>`. A page decodes a sound off its audio
    /// thread and gives it with [`Stage::give_sound`].
    fn feed_sounds(&mut self) {
        for hash in self.sounds_wanted() {
            if self.said_missing.insert(hash) {
                self.tell(format!("missing sound:{}", oj_core::hash::hex(&hash)));
            }
        }
    }

    /// A sound the song plays, decoded by the page: its samples from the one
    /// at `from` on, of a rate, channels and how many samples in all
    /// (`shape`). Room for all of them is made with the first ones, so that
    /// those that follow take no longer than their copy.
    pub fn give_sound(
        &mut self,
        hash: [u8; 32],
        (rate, channels, size): (f32, usize, usize),
        from: usize,
        samples: impl ExactSizeIterator<Item = f32>,
    ) -> Result<(), String> {
        if from == 0 && self.timeline.lacks_sound(&hash) {
            let mut room = Vec::new();
            room.try_reserve_exact(size)
                .map_err(|_| "there is no room for it".to_string())?;
            let sound = oj_timeline::conduct::Sound {
                samples: room.into(),
                channels,
                rate,
                attacks: Vec::new(),
            };
            self.said_missing.remove(&hash);
            self.said_unplayable.remove(&hash);
            self.timeline.give_sound(hash, sound);
        }
        match self.timeline.more_sound(&hash, from, samples) {
            Some(_) => Ok(()),
            None => Err("the song no longer plays it, or lacks what comes before".into()),
        }
    }

    /// All samples of a sound are here, and its strong attacks begin on these
    /// frames.
    pub fn end_sound(&mut self, hash: &[u8; 32], attacks: Vec<u32>) -> Result<(), String> {
        match self.timeline.end_sound(hash, attacks) {
            true => Ok(()),
            false => Err("the song no longer plays it".into()),
        }
    }

    /// A sound the song plays that the page could not decode: said once,
    /// and not asked for again. One whose bytes it does not hold (`absent`)
    /// is said once too, and stays missing.
    pub fn unplayable(&mut self, hash: [u8; 32], why: &str, absent: bool) {
        if self.said_unplayable.insert(hash, absent) != Some(absent) {
            self.tell(format!(
                "problem the song plays blob:{}, which cannot be played: {why}",
                oj_core::hash::hex(&hash)
            ));
        }
    }

    /// The sounds the song plays that the page has not given decoded, less
    /// the ones it could not: those come back once their bytes are given anew.
    pub fn sounds_wanted(&self) -> Vec<[u8; 32]> {
        let mut wanted = self.timeline.sounds_wanted();
        wanted.retain(|hash| self.said_unplayable.get(hash) != Some(&false));
        wanted
    }

    /// Whether the patch runs (`run` was said).
    pub fn running(&self) -> bool {
        self.going.is_some()
    }

    /// How many frames late the sound comes out, for the kinds in the patch
    /// that are late.
    pub fn latency(&self) -> u32 {
        self.going
            .as_ref()
            .map_or(0, |going| going.engine.latency())
    }

    /// Record from now on (inside `punch`, in beats, when one is given), or
    /// stop: the armed tracks record what is played into them while their
    /// transport plays.
    pub fn record(&mut self, on: bool, punch: Option<(f64, f64)>) {
        self.timeline.record(on, punch);
    }

    /// Whether the song records, and where.
    pub fn recording(&self) -> (bool, Option<(f64, f64)>) {
        self.timeline.recording()
    }

    /// What the tracks recorded since this was last asked, whether a
    /// transport stopped the recording, and how many marks were lost.
    pub fn recorded(&mut self, out: &mut Vec<(String, oj_timeline::Mark)>) -> (bool, usize) {
        let lost = self.timeline.drain(out);
        (self.timeline.stopped_recording(), lost)
    }

    /// The transports of the patch that runs.
    pub fn transports(&mut self) -> &mut oj_transport::Transports {
        &mut self.transports
    }

    /// The frames of sound made so far.
    pub fn done(&self) -> u64 {
        self.going.as_ref().map_or(0, |going| going.beat.done())
    }

    /// The sample rate the patch runs at; none before `run`.
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Whether the page gave the bytes of this hash, here or to the other
    /// engine when that one alone reads them.
    pub fn has(&self, hash: &[u8; 32]) -> bool {
        let split = self.going.as_ref().map(|going| &going.split);
        let left = split.is_some_and(|split| !split.needs(self.half, hash));
        let there = self.half == Half::Pictures || self.elsewhere.contains(hash);
        self.holds(hash) || (left && there)
    }

    fn tell(&mut self, line: String) {
        if self.told.len() >= TOLD {
            self.told.remove(0);
        }
        self.told.push(line);
    }

    /// The samples of the last block of sound: for each frame one per channel.
    pub fn heard(&self) -> &[f32] {
        &self.heard
    }

    /// [`Stage::heard`] as the speakers take it: an edit does not tear it,
    /// and the soft ceiling of `oj serve` holds it to full scale. A render
    /// writes what was heard.
    pub fn card(&mut self) -> &[f32] {
        if self.carded {
            return &self.card;
        }
        self.carded = true;
        self.card.clear();
        self.card.extend_from_slice(&self.heard);
        let mut wide = self.going.as_ref().map_or(1, |going| going.channels);
        // A patch whose last output went is silent, but not from one sample to the next.
        if wide == 0 {
            wide = self.seam.wide();
            self.card.resize(self.length * wide, 0.0);
        }
        (self.seam).pass(&mut self.card, wide, self.sample_rate as f32);
        for sample in &mut self.card {
            *sample = oj_core::level::clip(*sample);
        }
        &self.card
    }

    /// What happened since this was last asked, in the words of a service:
    /// `print <node> <text>` and `failed <reason>`.
    pub fn told(&mut self) -> Vec<String> {
        std::mem::take(&mut self.told)
    }

    /// The type and the slot of an output of the program that runs.
    fn output(&self, port: &str) -> Result<(&Going, &str, Slot, u32, usize), String> {
        let going = self
            .going
            .as_ref()
            .ok_or("nothing runs: say 'run <sample rate>' first")?;
        let program = going.engine.program();
        // An output of a group is the output inside that it comes from.
        let (node, name) = match program.leads.get(port) {
            Some(inside) => (inside.node.as_str(), inside.port.as_str()),
            None => port
                .rsplit_once('.')
                .ok_or_else(|| format!("expected <node>.<port>, found '{port}'"))?,
        };
        let step = program
            .all_steps()
            .find(|step| program.nodes[step.node as usize] == node)
            .ok_or_else(|| format!("there is no node '{node}' that runs"))?;
        let kind = &program.kinds[step.kind as usize];
        // The outputs are the ones the running program was compiled with:
        // a kind.oj said since is not in use before the next block.
        let outs = going.outs.get(kind).map(|outs| &outs[..]).unwrap_or(&[]);
        let at = outs.iter().position(|(n, _)| n == name).ok_or_else(|| {
            let names: Vec<&str> = outs.iter().map(|(n, _)| n.as_str()).collect();
            format!(
                "kind '{kind}' has no output '{name}' (it has: {})",
                names.join(", ")
            )
        })?;
        Ok((going, &outs[at].1, step.outs[at], step.node, at))
    }

    /// Hold the picture `what` names for the page to show, and say how
    /// large it is: the one a `picture.out` node last read, by the node's
    /// id, or the one an output holds now, as `<node>.<port>`. Its pixels
    /// are at [`Stage::pixels`] until this is asked again. A picture that
    /// was never made has no pixels.
    pub fn picture(&mut self, what: &str) -> Result<(u32, u32), String> {
        self.pixels = Some(self.held(what)?);
        let held = self
            .pixels
            .as_ref()
            .and_then(|blob| abi::picture_size(blob));
        held.ok_or("it is not a picture the page can show".to_string())
    }

    /// The picture `what` names, as [`Stage::picture`] holds it, and a number
    /// that tells it from the ones shown before: nothing when it is still the
    /// one of the number `since`.
    pub fn picture_since(
        &mut self,
        what: &str,
        since: u32,
    ) -> Result<Option<(u32, u32, u32)>, String> {
        let (width, height) = self.picture(what)?;
        let held = self.pixels.clone().unwrap_or_default();
        let last = self.marks.iter().position(|(of, ..)| of == what);
        let mark = match last.map(|at| &self.marks[at]) {
            Some((_, was, mark)) if Blob::ptr_eq(was, &held) || *was == held => *mark,
            _ => {
                self.marked = self.marked.wrapping_add(1).max(1);
                last.map(|at| self.marks.swap_remove(at));
                self.marks.push((what.to_string(), held, self.marked));
                self.marked
            }
        };
        Ok((mark != since).then_some((width, height, mark)))
    }

    /// Whether another engine holds the picture `what` names.
    pub fn picture_elsewhere(&self, what: &str) -> bool {
        let node = self.names.iter().position(|name| name == what);
        let node = node.map(|at| at as u32);
        let of = node.or_else(|| self.output(what).ok().map(|(_, _, _, node, _)| node));
        of.is_some_and(|node| self.is_elsewhere(node))
    }

    fn held(&self, what: &str) -> Result<Blob, String> {
        let going = self.going.as_ref();
        let going = going.ok_or("nothing runs: say 'run <sample rate>' first")?;
        // An id may hold dots, so a node of that very name comes first.
        let at = self.names.iter().position(|name| name == what);
        let shows = at.is_some_and(|at| going.plan[at].target == Target::Picture);
        let blob = match (shows, what.contains('.')) {
            (true, _) => self.shown.get(what).cloned(),
            (false, true) => {
                let (going, ty, slot, ..) = self.output(what)?;
                if ty != "picture" {
                    return Err(format!("{what} has the type '{ty}', not picture"));
                }
                going.engine.blob(slot).cloned()
            }
            (false, false) => {
                at.ok_or_else(|| format!("there is no node '{what}' that runs"))?;
                return Err(format!(
                    "'{what}' is not a picture.out: name an output, as <node>.<port>"
                ));
            }
        };
        Ok(blob.unwrap_or_else(|| Blob::from(&[][..])))
    }

    /// The pixels of the picture [`Stage::picture`] last held: four bytes
    /// a pixel, red, green, blue and alpha, rows from the top.
    pub fn pixels(&self) -> &[u8] {
        let held = self.pixels.as_deref().unwrap_or_default();
        held.get(abi::PICTURE_HEAD..).unwrap_or_default()
    }

    /// What was in a stream output from the frame `since` on, as it is
    /// written in a `tap` line.
    pub fn tap(&mut self, port: &str, since: u64) -> Result<String, String> {
        let (.., node, at) = self.output(port)?;
        let engine = self.going.as_mut().map(|going| &mut going.engine);
        let piece = engine.and_then(|engine| engine.overhear(node, at, since));
        piece
            .map(|piece| piece.say(self.sample_rate))
            .ok_or_else(|| format!("{port} is no stream on the audio clock"))
    }

    /// What an output holds or carries now, as it is written in a `value` line.
    pub fn read(&mut self, port: &str) -> Result<String, String> {
        let (going, ty, slot, node, at) = self.output(port)?;
        if ty != "text" && matches!(slot, Slot::Blob(_)) && self.is_elsewhere(node) {
            let of = split::output(&self.names[node as usize], at);
            let held = self.sizes.get(&of).cloned();
            return Ok(held.unwrap_or_else(|| match ty {
                "picture" => "picture 0x0".to_string(),
                _ => format!("{ty} 0 bytes"),
            }));
        }
        if matches!(slot, Slot::Stream(_) | Slot::Event(_)) {
            let notes = ty == "note";
            let engine = self.going.as_mut().map(|going| &mut going.engine);
            let heard = engine.and_then(|engine| engine.listen(node, at, notes));
            return heard
                .map(|tap| tap.say())
                .ok_or_else(|| format!("{port} is not on the audio clock"));
        }
        let engine = &going.engine;
        Ok(match (slot, ty) {
            (slot @ Slot::Value(_), _) => engine.value(slot).unwrap_or(0.0).to_string(),
            (slot @ Slot::Colour(_), _) => {
                let [r, g, b, a] = engine.colour(slot).unwrap_or_default();
                format!("{r},{g},{b},{a}")
            }
            (slot @ Slot::Blob(_), ty) => {
                let blob = engine.blob(slot).map(|b| &b[..]).unwrap_or_default();
                match (ty, abi::picture_size(blob)) {
                    ("text", _) => {
                        Const::Text(String::from_utf8_lossy(blob).into_owned()).to_string()
                    }
                    ("picture", Some((width, height))) => format!("picture {width}x{height}"),
                    _ => format!("{ty} {} bytes", blob.len()),
                }
            }
            (Slot::Stream(_) | Slot::Event(_), _) => String::new(),
        })
    }
}

fn order(what: u32, module: u32, [a, b, c]: [u32; 3], last: u32) -> Todo {
    [what, module, a, b, c, last]
}

/// The inputs a job reads, to see whether it has to run again.
fn job_inputs(module: usize, step: &Step, io: &Io<'_>) -> Seen {
    let mut seen = Seen {
        module,
        numbers: Vec::new(),
        blobs: Vec::new(),
    };
    for input in &step.ins {
        match input.slot {
            Slot::Value(_) => seen.numbers.push(io.value(input).to_bits()),
            Slot::Colour(_) => seen.numbers.extend(io.colour(input).map(f32::to_bits)),
            Slot::Blob(_) => seen.blobs.push(io.blob(input).clone()),
            Slot::Stream(_) | Slot::Event(_) => {}
        }
    }
    seen
}
