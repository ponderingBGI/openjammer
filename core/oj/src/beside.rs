//! Pictures made beside the sound.
//!
//! Working out a picture takes longer than the sound card can wait, so a
//! served patch does not do it on the engine's thread. The nodes of the main
//! clock, or of a clock of their own, whose kinds give or read pictures run
//! on a thread of their own, which holds the same program. The engine keeps
//! the time: when such a clock ticks it sends the thread what those nodes
//! read, and takes what they gave between two blocks, one tick later. While
//! the thread works no more is sent, and the frames add up: pictures that
//! take long come less often, and the sound never waits for one.
//!
//! A page does the same with a second engine (`oj-web/src/split.rs`). A
//! render waits for every picture and uses none of this.
//!
//! A node that leads to a job stays with the engine: a job must be asked
//! with inputs that belong together, not with a number of now and a picture
//! of a tick ago.

use crate::wasm::{unhurried, Source, Wasm, Watched};
use oj_core::abi::silence;
use oj_core::{Blob, Engine, Io, Program, Slot};
use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::Arc;

/// What a slot holds.
enum Held {
    Number(f32),
    Colour([f32; 4]),
    Blob(Blob),
}

impl Held {
    fn of(slot: Slot, engine: &Engine) -> Option<Held> {
        match slot {
            Slot::Value(_) => engine.value(slot).map(Held::Number),
            Slot::Colour(_) => engine.colour(slot).map(Held::Colour),
            Slot::Blob(_) => engine.blob(slot).cloned().map(Held::Blob),
            Slot::Stream(_) | Slot::Event(_) => None,
        }
    }

    fn put(self, slot: Slot, engine: &mut Engine) {
        match self {
            Held::Number(number) => engine.put(slot, &[number]),
            Held::Colour(colour) => engine.put(slot, &colour),
            Held::Blob(blob) => engine.put_blob(slot, blob),
        }
    }
}

/// What the engine says to the thread.
enum Ask {
    /// Run these nodes of this program from now on.
    Plan(Box<Program>, Vec<(u32, Arc<Source>)>),
    /// Run these clocks, each for so many frames, with these inputs.
    Tick {
        clocks: Vec<(u32, usize)>,
        sample_rate: f32,
        fed: Vec<(Slot, Held)>,
    },
    /// Run this node no more: its kind is no longer allowed.
    Stop(u32),
}

/// What a run of a node gave: its outputs in order, or why it failed.
pub(crate) struct Made {
    node: String,
    kind: String,
    gave: Result<Vec<Option<Held>>, String>,
}

/// Where a node that runs beside the engine is in its program.
struct Place {
    kind: String,
    clock: u32,
    /// Its index in the schedule of its clock.
    index: usize,
}

/// The engine's end: which nodes run on the thread, and what it was asked.
#[derive(Default)]
pub(crate) struct Beside {
    places: HashMap<String, Place>,
    /// What those nodes read that none of them gives.
    feeds: Vec<Slot>,
    /// The clocks that ticked since the thread was last asked, each with the
    /// frames that passed.
    owed: Vec<(u32, usize)>,
    /// Whether an answer is on its way.
    busy: bool,
    thread: Option<(Sender<Ask>, Receiver<Vec<Made>>)>,
}

impl Beside {
    /// Run `nodes` of `program` from now on, each a node by its index with
    /// its kind.
    pub(crate) fn prepare(
        &mut self,
        program: &Program,
        nodes: Vec<(u32, Arc<Source>)>,
        watched: &Watched,
        max_block: usize,
    ) {
        if nodes.is_empty() && self.thread.is_none() {
            return;
        }
        let ours: HashSet<u32> = nodes.iter().map(|(node, _)| *node).collect();
        let clocks = (program.ticks.iter().map(|tick| &tick.steps)).enumerate();
        let clocks = clocks.map(|(at, steps)| (at as u32 + 2, steps));
        let steps = std::iter::once((oj_core::MAIN, &program.main))
            .chain(clocks)
            .flat_map(|(clock, steps)| {
                let steps = steps.iter().enumerate();
                steps.map(move |(index, step)| (clock, index, step))
            })
            .filter(|(_, _, step)| ours.contains(&step.node));
        let mut places = HashMap::new();
        let mut known: HashSet<Slot> = HashSet::new();
        for (clock, index, step) in steps.clone() {
            known.extend(&step.outs);
            let kind = program.kinds[step.kind as usize].clone();
            let place = Place { kind, clock, index };
            places.insert(program.nodes[step.node as usize].clone(), place);
        }
        let reads = steps.flat_map(|(_, _, step)| step.ins.iter().flat_map(|input| input.slots()));
        self.feeds = reads.filter(|slot| known.insert(*slot)).collect();
        // A tick that is still owed is owed to the same clock, which may
        // have another number now.
        let before = std::mem::replace(&mut self.places, places);
        for (clock, frames) in std::mem::take(&mut self.owed) {
            let mut on_it = before.iter().filter(|(_, was)| was.clock == clock);
            if let Some(now) = on_it.find_map(|(node, _)| self.places.get(node)) {
                self.owed.push((now.clock, frames));
            }
        }
        if self.thread.is_none() {
            self.thread = start(watched.clone(), max_block);
            self.busy = false;
        }
        self.say(Ask::Plan(Box::new(program.clone()), nodes));
    }

    /// Say something to the thread. One that is gone is started again with
    /// the next plan.
    fn say(&mut self, ask: Ask) {
        let gone = |(asks, _): &(Sender<Ask>, _)| asks.send(ask).is_err();
        if self.thread.as_ref().is_some_and(gone) {
            self.thread = None;
        }
    }

    /// Run a node no more.
    pub(crate) fn stop(&mut self, node: &str, at: u32) {
        if self.places.remove(node).is_some() {
            self.say(Ask::Stop(at));
        }
    }

    /// Note that a clock ticked, `frames` after it last did.
    pub(crate) fn owe(&mut self, clock: u32, frames: usize) {
        if !self.places.values().any(|place| place.clock == clock) {
            return;
        }
        match self.owed.iter_mut().find(|(c, _)| *c == clock) {
            Some((_, owed)) => *owed += frames,
            None => self.owed.push((clock, frames)),
        }
    }

    /// Ask the thread for the ticks that are owed, unless it still works on
    /// the last ones.
    pub(crate) fn ask(&mut self, engine: &Engine, sample_rate: f32) {
        if self.busy || self.owed.is_empty() || self.thread.is_none() {
            return;
        }
        let fed = self.feeds.iter();
        let fed = fed.filter_map(|slot| Some((*slot, Held::of(*slot, engine)?)));
        let ask = Ask::Tick {
            fed: fed.collect(),
            clocks: std::mem::take(&mut self.owed),
            sample_rate,
        };
        self.busy = true;
        self.say(ask);
    }

    /// Put what the thread gave since the last call where `engine` holds it.
    /// `failed` is told of each node that failed, by its clock and its index
    /// there, with why.
    pub(crate) fn take(
        &mut self,
        engine: &mut Engine,
        mut failed: impl FnMut(&mut Engine, u32, usize, &str),
    ) {
        let Some((_, answers)) = &self.thread else {
            return;
        };
        let made = match answers.try_recv() {
            Ok(made) => made,
            Err(TryRecvError::Empty) => return,
            Err(TryRecvError::Disconnected) => {
                self.thread = None;
                return;
            }
        };
        self.busy = false;
        for Made { node, kind, gave } in made {
            // An answer to the program before an edit holds for the nodes
            // that are still the same.
            let Some(place) = self.places.get(&node).filter(|place| place.kind == kind) else {
                continue;
            };
            let (clock, index) = (place.clock, place.index);
            match gave {
                Ok(gave) => {
                    let step = engine.schedule(clock).get(index);
                    let outs = step.map_or(Vec::new(), |step| step.outs.clone());
                    for (slot, held) in outs.into_iter().zip(gave) {
                        if let Some(held) = held {
                            held.put(slot, engine);
                        }
                    }
                }
                Err(reason) => {
                    self.places.remove(&node);
                    failed(engine, clock, index, &reason);
                }
            }
        }
    }
}

/// Start the thread. Without one the nodes keep what they last gave.
fn start(watched: Watched, max_block: usize) -> Option<(Sender<Ask>, Receiver<Vec<Made>>)> {
    let ((asks, asked), (tell, told)) = (channel(), channel());
    let thread = std::thread::Builder::new().name("oj pictures".into());
    let started = thread.spawn(move || work(&watched, max_block, &asked, &tell));
    started.is_ok().then_some((asks, told))
}

/// A node on the thread: its loaded kind and its state.
enum Runs {
    At(usize, usize),
    /// Its kind cannot be loaded, for this reason.
    Not(String),
    /// It failed, and is silent from then on.
    No,
}

/// The thread, until the engine's end is gone.
fn work(watched: &Watched, max_block: usize, asked: &Receiver<Ask>, tell: &Sender<Vec<Made>>) {
    let mut wasm = Wasm::new(watched, max_block);
    let mut engine: Option<Engine> = None;
    let mut nodes: HashMap<u32, Runs> = HashMap::new();
    for ask in asked {
        match ask {
            Ask::Plan(program, plan) => {
                let name = |node: &u32| program.nodes[*node as usize].as_str();
                wasm.keep(&plan.iter().map(|(node, _)| name(node)).collect());
                let ready = |(node, source): (u32, Arc<Source>)| {
                    let runs = match load(&mut wasm, name(&node), source) {
                        Ok((kind, state)) => Runs::At(kind, state),
                        Err(reason) => Runs::Not(reason),
                    };
                    (node, runs)
                };
                nodes = plan.into_iter().map(ready).collect();
                let rate = engine.as_ref().map_or(0.0, Engine::sample_rate);
                let mut next = Engine::new(*program, rate, max_block);
                if let Some(engine) = &engine {
                    next.carry(engine);
                }
                engine = Some(next);
            }
            Ask::Stop(node) => drop(nodes.insert(node, Runs::No)),
            Ask::Tick {
                clocks,
                sample_rate,
                fed,
            } => {
                let mut made = Vec::new();
                if let Some(engine) = &mut engine {
                    if engine.sample_rate() != sample_rate {
                        engine.set_sample_rate(sample_rate);
                    }
                    for (slot, held) in fed {
                        held.put(slot, engine);
                    }
                    for (clock, frames) in clocks {
                        tick(engine, &mut wasm, &mut nodes, (clock, frames), &mut made);
                    }
                }
                if tell.send(made).is_err() {
                    return;
                }
            }
        }
    }
}

/// The loaded kind of a node, and where its state lies.
fn load(wasm: &mut Wasm, node: &str, source: Arc<Source>) -> Result<(usize, usize), String> {
    let same = |k: &usize| wasm.loaded[*k].from.identity == source.identity;
    let kind = match wasm.of(&source.kind).filter(same) {
        Some(kind) => kind,
        None => {
            let seconds = unhurried(&source.spec);
            wasm.add(source, seconds)?
        }
    };
    Ok((kind, wasm.state_for(node, kind)?))
}

/// Run the nodes of one clock, in order.
fn tick(
    engine: &mut Engine,
    wasm: &mut Wasm,
    nodes: &mut HashMap<u32, Runs>,
    (clock, frames): (u32, usize),
    made: &mut Vec<Made>,
) {
    for index in 0..engine.schedule(clock).len() {
        let ran = engine.step(clock, index, frames, |step, io: &mut Io<'_>| {
            let runs = nodes.get_mut(&step.node)?;
            let ran = match std::mem::replace(runs, Runs::No) {
                Runs::At(kind, state) => match wasm.run((kind, state), (false, false), step, io) {
                    Ok(()) => {
                        *runs = Runs::At(kind, state);
                        Ok(step.outs.clone())
                    }
                    Err(reason) => Err(reason),
                },
                Runs::Not(reason) => Err(reason),
                Runs::No => {
                    silence(step, io);
                    return None;
                }
            };
            if ran.is_err() {
                silence(step, io);
            }
            Some((step.node as usize, step.kind as usize, ran))
        });
        let Some((node, kind, ran)) = ran.flatten() else {
            continue;
        };
        let gave = ran.map(|outs| outs.iter().map(|slot| Held::of(*slot, engine)).collect());
        let program = engine.program();
        made.push(Made {
            node: program.nodes[node].clone(),
            kind: program.kinds[kind].clone(),
            gave,
        });
    }
}

#[cfg(test)]
mod tests {
    use crate::kinds::Library;
    use crate::play::Player;
    use crate::sandbox::Sandbox;
    use crate::BLOCK;
    use oj_core::Program;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    fn compiled(library: &Library, text: &str) -> Program {
        let patch = oj_core::Patch::parse_with(text, &library.specs()).unwrap();
        oj_core::compile(&patch, &library.specs()).unwrap()
    }

    fn live(library: &Library, text: &str) -> Player {
        let mut sandbox = Sandbox::new(BLOCK).unwrap();
        sandbox.live = true;
        let mut player =
            Player::with_sandbox(compiled(library, text), library, 48_000, sandbox).unwrap();
        player.prime();
        player
    }

    /// The colour of the first pixel `picture.out` last read.
    fn shown(player: &mut Player) -> Option<[u8; 4]> {
        let (_, picture) = player.sandbox.pictured.pop()?;
        player.sandbox.pictured.clear();
        let head = oj_core::abi::PICTURE_HEAD;
        picture.get(head..head + 4)?.try_into().ok()
    }

    /// Play until `done`, for at most 30 seconds. Returns the longest that
    /// one block took.
    fn play_until(player: &mut Player, mut done: impl FnMut(&mut Player) -> bool) -> Duration {
        let (until, mut longest) = (Instant::now() + Duration::from_secs(30), Duration::ZERO);
        while !done(player) {
            assert!(Instant::now() < until, "it never came");
            let began = Instant::now();
            player.advance(BLOCK, &mut |_, _| {});
            longest = longest.max(began.elapsed());
            std::thread::sleep(Duration::from_millis(1));
        }
        longest
    }

    const MIX: &str = "node a picture.fill width=1280 height=720 colour=1,0,0\n\
        node b picture.fill width=1280 height=720 colour=0,0,1\n\
        node mix picture.blend mix=0\n\
        node show picture.out\n\
        wire a.picture -> mix.a\nwire b.picture -> mix.b\nwire mix.picture -> show.picture\n";

    #[test]
    fn a_large_picture_is_made_beside_the_engine_and_follows_what_it_reads() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let mut player = live(&library, MIX);
        play_until(&mut player, |p| shown(p) == Some([255, 0, 0, 255]));
        // An edit reaches the thread, and what it gave stays meanwhile.
        let edited = compiled(&library, &MIX.replace("mix=0", "mix=1"));
        player.swap(edited, &library).unwrap();
        play_until(&mut player, |p| match shown(p) {
            Some([0, 0, 255, 255]) => true,
            Some([255, 0, 0, 255]) | None => false,
            Some(other) => panic!("neither picture: {other:?}"),
        });
        assert!(
            player.sandbox.faults.is_empty(),
            "{:?}",
            player.sandbox.faults
        );
    }

    #[test]
    fn what_moves_an_input_reaches_a_picture_made_beside_the_engine() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let text = format!(
            "{MIX}node still ctl.scale value=1 high=1\nnode sway ctl.sway depth=1\n\
             wire still.value -> sway.by\nwire sway.move -> mix.mix\n"
        );
        let mut player = live(&library, &text);
        assert!(player.sandbox.runs_beside("mix"));
        play_until(&mut player, |p| shown(p) == Some([0, 0, 255, 255]));
    }

    /// A library with the shipped kinds and `test.stuck`, which never ends.
    fn with_stuck(name: &str) -> (Library, PathBuf) {
        let dir = std::env::temp_dir().join(format!("oj-beside-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let kind = dir.join("test.stuck");
        std::fs::create_dir_all(&kind).unwrap();
        let manifest = "kind test.stuck\nin a value picture\nout picture value picture\n";
        std::fs::write(kind.join("kind.oj"), manifest).unwrap();
        let source = "pub struct State;\npub fn process(_: &mut State, _: &Ports) {\n    \
                      loop {\n        core::hint::black_box(());\n    }\n}\n";
        std::fs::write(kind.join("kind.rs"), source).unwrap();
        std::fs::write(kind.join("README.md"), "A test kind.\n").unwrap();
        let library = Library::discover(&[crate::kinds::shipped_root(), dir.clone()]);
        (library, dir)
    }

    #[test]
    fn a_picture_that_never_ends_is_silenced_and_holds_no_block() {
        let (library, dir) = with_stuck("ends");
        let mut player = live(
            &library,
            "node a test.stuck\nnode show picture.out\nwire a.picture -> show.picture\n",
        );
        let longest = play_until(&mut player, |p| !p.sandbox.faults.is_empty());
        let said = player.sandbox.faults.join("\n");
        assert!(
            said.contains("node 'a' was silenced: it ran for longer than the 1 s"),
            "{said}"
        );
        // It ran for a second, beside every block.
        assert!(longest < Duration::from_millis(500), "{longest:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_node_before_a_job_stays_with_the_engine() {
        let library = Library::discover(&[crate::kinds::shipped_root()]);
        let text = format!(
            "{MIX}node small picture.resize width=8 height=8\nwire b.picture -> small.picture\n"
        );
        let player = live(&library, &text);
        assert!(player.sandbox.runs_beside("a") && player.sandbox.runs_beside("mix"));
        assert!(!player.sandbox.runs_beside("b"));
    }
}
