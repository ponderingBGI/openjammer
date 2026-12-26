//! Running a compiled patch through time: the audio clock in blocks, and
//! the main clock and every clock of its own at their rates.

use crate::blobs::{Lack, Store};
use crate::kinds::Library;
use crate::looked::Looked;
use crate::sandbox::Sandbox;
use crate::{BLOCK, MAIN_RATE};
use oj_core::{Beat, Engine, Event, Program, MAIN};

/// A program that is being run, and how far it has come.
///
/// Time is counted in audio frames, and [`Beat`] says when the main clock
/// and every clock of its own tick.
pub struct Player {
    engine: Engine,
    /// The sandbox the nodes run in, with what they recorded.
    pub sandbox: Sandbox,
    sample_rate: u32,
    beat: Beat,
}

/// The song's lanes can move what a knob of a device turns.
fn part_hands(program: &mut Program, library: &Library) {
    let spec = |kind: &str| library.kinds.get(kind).map(|found| &found.spec);
    oj_timeline::host::part_hands(program, spec);
}

impl Player {
    /// Load the kinds of `program` and stand at its start.
    pub fn new(program: Program, library: &Library, sample_rate: u32) -> Result<Player, String> {
        Player::with_sandbox(program, library, sample_rate, Sandbox::new(BLOCK)?)
    }

    /// [`Player::new`] in a sandbox the caller made and set up (a live one
    /// for a served patch, one that only plans for `oj make --plan`).
    pub fn with_sandbox(
        mut program: Program,
        library: &Library,
        sample_rate: u32,
        mut sandbox: Sandbox,
    ) -> Result<Player, String> {
        part_hands(&mut program, library);
        sandbox.prepare(&program, library)?;
        let mut player = Player {
            beat: Beat::new(&program, sample_rate, MAIN_RATE),
            engine: Engine::new(program, sample_rate as f32, BLOCK),
            sandbox,
            sample_rate,
        };
        player.start_plugins(true);
        Ok(player)
    }

    /// Open the plugins that are not open yet and line the paths up with
    /// their latencies, before their first block with `wait`, and else as
    /// each is open.
    fn start_plugins(&mut self, wait: bool) {
        self.sandbox.plugins.start(self.sample_rate as f32, wait);
        self.line_up();
    }

    /// Tell the engine the latencies the plugin hosts reported.
    fn line_up(&mut self) {
        for (node, frames) in std::mem::take(&mut self.sandbox.plugins.latencies) {
            let at = self.engine.program().nodes.iter().position(|n| *n == node);
            if let Some(at) = at {
                self.engine.set_latency(at as u32, frames);
            }
        }
    }

    /// How late the patch's sound is, in frames, for what it lines up with
    /// the plugins in it.
    pub fn latency(&self) -> u32 {
        self.engine.latency()
    }

    /// The engine, to read what a port holds.
    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    /// What a stream or event output carries (see [`Engine::listen`]).
    pub fn listen(&mut self, node: u32, out: usize, notes: bool) -> Option<String> {
        Some(self.engine.listen(node, out, notes)?.say())
    }

    /// What was in a stream output from a frame on (see [`Engine::overhear`]).
    pub fn overhear(&mut self, node: u32, out: usize, since: u64) -> Option<oj_core::Piece> {
        self.engine.overhear(node, out, since)
    }

    /// Give an event to an input of the node with this id, on the first
    /// frame of the next block. See [`Engine::give_event`].
    pub fn give_event(&mut self, node: &str, input: usize, event: Event) -> bool {
        let at = self.engine.program().nodes.iter().position(|n| n == node);
        at.is_some_and(|at| self.engine.give_event(at as u32, input, event))
    }

    /// Give sound to a stream input nothing is wired into, or with `None` let
    /// go of what waits there. Returns how many samples wait. See
    /// [`Engine::pour`].
    pub fn pour(&mut self, node: &str, input: usize, samples: Option<&[f32]>) -> Option<usize> {
        let at = self.engine.program().nodes.iter().position(|n| n == node)? as u32;
        if samples.is_none() {
            self.engine.hush(at, input);
        }
        self.engine.pour(at, input, samples.unwrap_or_default())
    }

    /// Give the engine the bytes of every `blob:` constant it has not been
    /// given yet, from `store`. Returns the hashes whose bytes the store
    /// could not give, with why: the inputs that name them stay empty.
    pub fn stock(&mut self, store: &mut Store) -> Vec<([u8; 32], Lack)> {
        let mut lacking = Vec::new();
        let stored = self.engine.stored();
        for (hash, given) in &stored {
            if *given {
                continue;
            }
            match store.get(hash) {
                Ok(blob) => drop(self.engine.give(hash, &blob)),
                Err(lack) => lacking.push((*hash, lack)),
            }
        }
        store.forget_all_but(&stored.into_keys().collect());
        lacking
    }

    /// Give the engine the bytes of every `blob:` constant it has not been
    /// given yet that `store` holds in memory already; nothing is read.
    /// Returns the hashes it still lacks.
    pub fn stock_held(&mut self, store: &mut Store) -> Vec<[u8; 32]> {
        let mut lacking = Vec::new();
        let stored = self.engine.stored();
        for (hash, given) in &stored {
            if *given {
                continue;
            }
            match store.held(hash) {
                Some(blob) => drop(self.engine.give(hash, &blob)),
                None => lacking.push(*hash),
            }
        }
        store.forget_all_but(&stored.into_keys().collect());
        lacking
    }

    /// Give every input that names `hash` these bytes, which the caller
    /// checked. Returns whether one does.
    pub fn give(&mut self, hash: &[u8; 32], blob: &oj_core::Blob) -> bool {
        self.engine.give(hash, blob)
    }

    /// Frames run so far.
    pub fn done(&self) -> usize {
        self.beat.done() as usize
    }

    fn run(&mut self, clock: u32, frames: usize) {
        match clock {
            MAIN => self.engine.main(&mut self.sandbox, frames),
            own => self
                .engine
                .tick(&mut self.sandbox, own as usize - 2, frames),
        }
        self.sandbox.ticked(clock, frames);
    }

    /// Before time starts, run every node on the main clock or on a clock of
    /// its own once for no frames, so its values exist: the first audio block
    /// reads them, and a rate that something drives is known before the
    /// first tick is timed.
    pub fn prime(&mut self) {
        for clock in self.beat.clocks() {
            self.run(clock, 0);
        }
        self.sandbox.ask_pictures(&self.engine, self.sample_rate);
    }

    /// Pre-stage audio-clock WASM input blobs and fault newly grown WASM
    /// memory pages up to `max_bytes`, so the audio thread takes no page
    /// faults when blocks start. Returns whether all warming is complete.
    pub fn warm_audio(&mut self, max_bytes: usize) -> bool {
        self.sandbox.warm_audio(&self.engine, max_bytes)
    }

    /// Stage a stored blob onto audio-clock WASM shelves in bounded chunks
    /// before exposing it to the engine via [`Player::give`]. Returns whether
    /// staging is complete.
    pub fn stage_blob(&mut self, hash: &[u8; 32], blob: &oj_core::Blob, max_bytes: usize) -> bool {
        self.sandbox.stage_blob(&self.engine, hash, blob, max_bytes)
    }

    /// Run `program` from now on in place of the one that was running. Nodes
    /// that are in both keep their state, what they last gave and the beat
    /// of their clocks. When the new program cannot be made ready, the old
    /// one keeps running and the reason comes back.
    pub fn swap(&mut self, program: Program, library: &Library) -> Result<(), String> {
        self.swap_stocked(program, library, None)
    }

    /// [`Player::swap`], giving the new program the bytes it names from
    /// `store` before a clock that is new runs: a node of it may read
    /// them on that first run, as it does when the patch starts.
    pub fn swap_stocked(
        &mut self,
        program: Program,
        library: &Library,
        store: Option<&mut Store>,
    ) -> Result<(), String> {
        let looked = self.sandbox.looker.look(&program, library);
        self.swap_with(program, library, &looked, |player| {
            if let Some(store) = store {
                // What it lacks is said by whoever stocks it again.
                let _ = player.stock(store);
            }
        })
    }

    /// [`Player::swap_stocked`], giving only the bytes `store` holds in
    /// memory and those in files of at most `most` bytes: larger ones are
    /// for the caller to read elsewhere and give (a served patch reads them
    /// beside its engine). `looked` is what the kinds of the program are now.
    pub fn swap_stocked_within(
        &mut self,
        program: Program,
        library: &Library,
        looked: &Looked,
        store: &mut Store,
        most: u64,
    ) -> Result<(), String> {
        self.swap_with(program, library, looked, |player| {
            for hash in player.stock_held(store) {
                let small = (store.locate(&hash)).is_some_and(|(file, _)| {
                    std::fs::metadata(file).is_ok_and(|m| m.len() <= most)
                });
                if small && let Ok(blob) = store.get(&hash) {
                    player.give(&hash, &blob);
                }
            }
        })
    }

    fn swap_with(
        &mut self,
        mut program: Program,
        library: &Library,
        looked: &Looked,
        stock: impl FnOnce(&mut Player),
    ) -> Result<(), String> {
        part_hands(&mut program, library);
        // One that went into a group or came out of one plays on.
        let plays = |kind: &str| library.kinds.get(kind).is_some_and(|k| !k.spec.job);
        let moved = oj_core::moved(self.engine.program(), &program, plays);
        self.rename(&moved);
        if let Err(reason) = self.sandbox.prepare_looked(&program, library, looked) {
            // Getting ready may have stopped half way: put the old plan back.
            let back: Vec<_> = moved.into_iter().map(|(from, to)| (to, from)).collect();
            self.rename(&back);
            let _ = self.sandbox.prepare(self.engine.program(), library);
            return Err(reason);
        }
        let fresh = self.beat.swap(self.engine.program(), &program);
        let mut engine = Engine::new(program, self.sample_rate as f32, BLOCK);
        engine.carry(&self.engine);
        oj_timeline::host::take_held(&mut self.sandbox.timeline, &mut engine);
        self.engine = engine;
        stock(self);
        self.start_plugins(!self.sandbox.plugins.live);
        // A clock that is new has not run yet: like at the start, it runs
        // once for no frames so that its rate is known.
        for clock in fresh {
            self.run(clock, 0);
        }
        Ok(())
    }

    /// Call nodes by other names, each old one with its new one.
    fn rename(&mut self, moved: &[(String, String)]) {
        self.engine.rename(moved);
        for (from, to) in moved {
            self.sandbox.rename(from, to);
        }
    }

    /// The sample rate the patch runs at.
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Run on at another sample rate, between blocks: the nodes keep their
    /// state and are told the new rate from their next block on, each
    /// clock's next tick stays as far away in seconds, and the plugins are
    /// started again at the new rate with the state and values the patch
    /// gives them. Frames go on being counted from the start.
    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        if sample_rate == self.sample_rate {
            return;
        }
        self.sample_rate = sample_rate;
        self.engine.set_sample_rate(sample_rate as f32);
        self.beat.set_sample_rate(sample_rate);
        self.sandbox.plugins.restart_all();
        self.start_plugins(true);
    }

    /// Run one audio block of `frames` frames, at most [`BLOCK`], and then
    /// every tick of another clock that fell inside it, the earliest first,
    /// so a clock that reads another sees what it had at that moment.
    /// `after_tick` is called after each of those with the sandbox and the
    /// tick's time in seconds.
    pub fn advance(&mut self, frames: usize, after_tick: &mut dyn FnMut(&mut Sandbox, f64)) {
        // Notes played live are given in the block that holds their frame.
        self.sandbox.notes.begin(self.beat.done(), frames);
        self.sandbox.transports.begin(self.beat.done(), frames);
        self.sandbox.song_comes(frames);
        self.sandbox.timeline.begin_block(frames);
        self.engine.block(&mut self.sandbox, frames);
        self.sandbox.notes.end();
        let (bars, late) = (self.sandbox.transports.bars(), self.engine.latency());
        self.sandbox.pasts.bars(bars, frames, late);
        if !self.sandbox.plugins.latencies.is_empty() {
            self.line_up();
        }
        // What was made beside the engine is there for the clocks that tick.
        self.sandbox.take_pictures(&mut self.engine);
        self.beat.pass(frames);
        while let Some(due) = self.beat.tick(&self.engine) {
            self.run(due.clock, due.frames);
            after_tick(&mut self.sandbox, due.seconds);
        }
        self.sandbox.ask_pictures(&self.engine, self.sample_rate);
    }
}
