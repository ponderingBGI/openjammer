//! What a host does to play a song on a patch, the same on every host: the
//! `oj` engine on a computer and the engine in a page (`oj-web`) both call
//! these, so a track, a lane and a recorded sound sound the same on both.
//!
//! - [`tracks`]: which `timeline.track` nodes a program runs, and the
//!   transport each follows.
//! - [`part_hands`] and [`Aims`]: the value inputs the song's lanes move,
//!   those inside a kind made of a patch too, set before each node runs, and
//!   those a hand on a device turns too.
//! - [`run_track`] and [`give_mix`]: one block of a `timeline.track` node.
//! - [`decode`] and [`kept`]: a sound's bytes, as the conductor plays them
//!   and as the song says them.
//! - [`change`]: ops applied to a song, all or none; [`change_known`] for a
//!   host that knows whether its song is sound, and [`parse_ops`] for the
//!   ops of one `song ops` request.
//! - [`end`] and [`followed`]: where a song ends, and the transport a render
//!   of it follows there.

use crate::conduct::{Conductor, Sound, MOST_FRAMES};
use crate::song::{check, check_part, Lane, Target, STRIPS};
use crate::take::{peaks, Kept};
use oj_core::order::{gathered, sort_by};
use oj_core::{
    Engine, Event, Io, KindSpec, Node, Op, Patch, Program, Slot, Step, EVENTS_PER_BLOCK, NO_EVENTS,
    SILENCE,
};
use oj_notes::Inbox;
use std::collections::{BTreeSet, HashMap, HashSet};

/// The `timeline.track` nodes of a program, each with the transport it
/// follows, and whether its `notes` output leads anywhere. `is_track` and
/// `is_transport` say which kinds of the program those are, by index.
///
/// A track follows the transport whose `beat` its `clock` input reads: the
/// wire the patch has, or the one the compiler implies when the patch has
/// one transport. A track that reads no transport plays nothing.
pub fn tracks(
    program: &Program,
    is_track: &dyn Fn(u32) -> bool,
    is_transport: &dyn Fn(u32) -> bool,
) -> Vec<(String, Option<String>, bool)> {
    // Looked up once for all tracks, so that a patch of many tracks is
    // planned in a time in proportion to it.
    let read: HashSet<Slot> = (program.all_steps())
        .flat_map(|step| step.ins.iter().map(|input| input.slot))
        .filter(|slot| *slot != Slot::Event(NO_EVENTS))
        .collect();
    let mut beats: HashMap<Slot, u32> = HashMap::new();
    for t in program.all_steps().filter(|t| is_transport(t.kind)) {
        if let Some(&beat) = t.outs.first() {
            // The first transport of a beat, as it is found in order.
            beats.entry(beat).or_insert(t.node);
        }
    }
    program
        .all_steps()
        .filter(|step| is_track(step.kind))
        .map(|step| {
            let clock = step.ins.first().map(|input| input.slot);
            let transport = clock
                .filter(|c| *c != Slot::Event(NO_EVENTS))
                .and_then(|c| beats.get(&c))
                .map(|&node| program.nodes[node as usize].clone());
            let connected = step.outs.first().is_some_and(|out| read.contains(out));
            (
                program.nodes[step.node as usize].clone(),
                transport,
                connected,
            )
        })
        .collect()
}

/// A number value input a lane can move: the node, where it is read and the
/// constant it holds.
pub type Movable = (u32, Slot, f32);

/// Give the inputs that a hand on a device turns a value of their own, so
/// that a lane of the song can move them too ([`Aims::set`]). For a program
/// that was just compiled, before anything reads it.
pub fn part_hands<'k>(program: &mut Program, spec: impl Fn(&str) -> Option<&'k KindSpec>) {
    let spec = &spec;
    let mut turned = Vec::new();
    for step in program.all_steps() {
        let id = &program.kinds[step.kind as usize];
        for (slot, port) in step.outs.iter().zip(spec(id).iter().flat_map(|k| &k.outs)) {
            if let (Slot::Value(v), true) = (slot, oj_notes::by_hand(id, &port.name)) {
                turned.push(*v);
            }
        }
    }
    turned.extend(strips(program, spec));
    if !turned.is_empty() {
        program.part(&turned);
    }
}

/// The values of `program` that say where the strips of a keyboard are, or
/// those of two that play one instrument, added up.
fn strips<'k>(program: &Program, spec: impl Fn(&str) -> Option<&'k KindSpec>) -> Vec<u32> {
    let nvals = program.values.len();
    let mut given = vec![false; nvals];
    let mut has_add = false;
    for step in program.all_steps() {
        let id = &program.kinds[step.kind as usize];
        if id == "ctl.add" {
            has_add = true;
        }
        for slot in &step.outs {
            if let Slot::Value(v) = slot
                && let Some(g) = given.get_mut(*v as usize)
            {
                *g = true;
            }
        }
    }
    let parted: Vec<Option<u32>> = if has_add {
        let mut map = vec![None; nvals];
        for &(own, wire) in &program.parted {
            if let Some(entry) = map.get_mut(own as usize) {
                *entry = Some(wire);
            }
        }
        map
    } else {
        Vec::new()
    };
    let mut found = Vec::new();
    let mut found_set = vec![false; nvals];
    for step in program.all_steps() {
        let id = &program.kinds[step.kind as usize];
        if id == "ctl.add" {
            let mut wired_any = false;
            let mut all_found = true;
            for input in &step.ins {
                if let Slot::Value(v) = input.slot {
                    let wire = parted.get(v as usize).and_then(|&w| w).unwrap_or(v);
                    if given.get(wire as usize).copied().unwrap_or(false) {
                        wired_any = true;
                        if !found_set.get(wire as usize).copied().unwrap_or(false) {
                            all_found = false;
                            break;
                        }
                    }
                }
            }
            if wired_any && all_found {
                for v in step.outs.iter().filter_map(value) {
                    found.push(v);
                    if let Some(f) = found_set.get_mut(v as usize) {
                        *f = true;
                    }
                }
            }
        } else if matches!(id.as_str(), "midi.in" | "keys.in") {
            let kind = spec(id);
            let ports = kind.iter().flat_map(|k| &k.outs);
            for (slot, port) in step.outs.iter().zip(ports) {
                if oj_notes::is_strip(id, &port.name)
                    && let Some(v) = value(slot)
                {
                    found.push(v);
                    if let Some(f) = found_set.get_mut(v as usize) {
                        *f = true;
                    }
                }
            }
        }
    }
    found
}

/// The value a slot is.
fn value(slot: &Slot) -> Option<u32> {
    match slot {
        Slot::Value(v) => Some(*v),
        _ => None,
    }
}

/// Give the tracks the keys held down through them since before they were
/// there: a track put between a keyboard and its instrument, as the first
/// Play does, cuts no note. After an edit, once `engine` carried the last.
pub fn take_held(conductor: &mut Conductor, engine: &mut Engine) {
    // Its `input` and its `notes`.
    for (node, channel, key) in engine.hand_over(|kind| kind == crate::TRACK_KIND, 1, 0) {
        conductor.take(&engine.program().nodes[node as usize], channel, key);
    }
}

/// Every number value input of `program` that nothing is wired to, or only
/// a hand on a device ([`part_hands`]), by `node.port`, and by the same name
/// every input of a kind made of a patch that leads to some of them, with all
/// it leads to. `spec` gives the manifest of a kind by its id.
pub fn movable<'k>(
    program: &Program,
    spec: impl Fn(&str) -> Option<&'k KindSpec>,
) -> HashMap<String, Vec<Movable>> {
    let wired: std::collections::HashSet<u32> = (program.all_steps())
        .flat_map(|step| step.outs.iter())
        .filter_map(|slot| match slot {
            Slot::Value(v) => Some(*v),
            _ => None,
        })
        .collect();
    let mut found = HashMap::new();
    for step in program.all_steps() {
        let Some(kind) = spec(&program.kinds[step.kind as usize]) else {
            continue;
        };
        let node = &program.nodes[step.node as usize];
        for (input, port) in step.ins.iter().zip(&kind.ins) {
            let Slot::Value(v) = input.slot else { continue };
            if wired.contains(&v) {
                continue;
            }
            let constant = program.values.get(v as usize).copied().unwrap_or(0.0);
            found.insert(
                format!("{node}.{}", port.name),
                vec![(step.node, input.slot, constant)],
            );
        }
    }
    // An input of a kind made of a patch is the inputs inside that it leads
    // to. A wire into it is a wire into each of them, so they are not found.
    for (input, inside) in &program.reaches {
        let to: Vec<Movable> = (inside.iter())
            .filter_map(|port| found.get(&port.to_string()))
            .flatten()
            .copied()
            .collect();
        if !to.is_empty() {
            found.insert(input.clone(), to);
        }
    }
    found
}

/// How long a hand still has an input after it last moved, in seconds: a
/// hand that turns a knob slowly rests between two of its steps.
const HOLDS: f64 = 0.6;
/// How long the input then takes back to its lane.
const BACK: f64 = 0.2;

/// What a hand on a device does to an input a lane may move.
#[derive(Clone, Copy, Debug)]
struct Hand {
    /// The value the knob gives.
    wire: u32,
    /// Nothing else hears the knob, so that it can go along with the lane.
    alone: bool,
    /// Where it was in the block before, for a strip, which is where the
    /// hand has it: a song that bends does not leave it bent.
    strip: Option<f32>,
    /// The frame it has the input until, the way back counted in.
    until: u64,
    /// Where the hand left the input that its lane has now.
    left: Option<f32>,
}

impl Hand {
    /// What the input holds: what the knob gives while a hand moves it, and
    /// what `lane` says once it rests. The knob goes along with the lane, so
    /// that a hand takes the input on from where the lane has it, wherever
    /// the knob stands itself.
    fn gives(
        &mut self,
        lane: Option<f32>,
        conductor: &Conductor,
        notes: &mut Inbox,
        io: &Io<'_>,
    ) -> f32 {
        let (now, rate) = (conductor.now(), io.sample_rate as f64);
        let back = BACK * rate;
        let own = io.held(Slot::Value(self.wire));
        let moved = match &mut self.strip {
            Some(was) => std::mem::replace(was, own) != own,
            None => notes.turned(self.wire),
        };
        if moved {
            self.until = now + ((HOLDS + BACK) * rate) as u64;
            self.left = None;
        }
        let Some(lane) = lane else {
            let Some(left) = self.left.take() else {
                return own;
            };
            notes.leave_at(self.wire, left);
            return left;
        };
        let rest = self.until.saturating_sub(now) as f64;
        if rest >= back {
            return own;
        }
        if !self.alone {
            return lane + (own - lane) * (rest / back) as f32;
        }
        self.left.get_or_insert(own);
        let value = if self.until <= now {
            lane
        } else {
            own + (lane - own) * (io.frames as f64 / (rest + io.frames as f64)) as f32
        };
        notes.leave_at(self.wire, value);
        value
    }
}

/// A value input that a lane of the song moves, or a hand on a device.
#[derive(Clone, Copy, Debug)]
struct Aim {
    node: u32,
    slot: Slot,
    /// What the patch sets it to: what it is given back while its lane
    /// does not play.
    constant: f32,
    /// The hand that turns it, whose value it then has in place of the
    /// constant.
    hand: Option<Hand>,
    /// The lane, counted in the conductor's lanes; none once the lane is
    /// gone, until the program is compiled again.
    lane: Option<usize>,
    /// Whether the lane only turns it up from its constant
    /// ([`Lane::lifts`]).
    lifts: bool,
}

/// The value inputs the song's lanes move, by node, for the program that
/// runs.
#[derive(Default)]
pub struct Aims {
    movable: HashMap<String, Vec<Movable>>,
    now: Aimed,
    /// What is moved once the song that waits for a beat comes.
    coming: Option<Aimed>,
    nodes: usize,
    /// What the notes of each `timeline.track` play.
    played: Vec<Reached>,
    /// Indices into `played` by track node name, for O(1) lookup.
    played_by_track: HashMap<String, usize>,
    /// Keyboard strip value slots per program node index, for O(1) lookup in
    /// [`run_track`] without hashing the node name.
    strips_by_node: Vec<[Option<u32>; STRIPS.len()]>,
}

/// Where the lanes of one song go.
#[derive(Default)]
struct Aimed {
    /// In the order of their nodes.
    aims: Vec<Aim>,
    /// For each node of the program, where its inputs start in `aims` and
    /// how many there are.
    at: Vec<(u32, u32)>,
}

impl Aimed {
    /// The inputs of a node.
    fn of(&mut self, node: u32) -> &mut [Aim] {
        let (start, count) = self.at.get(node as usize).copied().unwrap_or_default();
        &mut self.aims[start as usize..(start + count) as usize]
    }
}

/// What the notes of a `timeline.track` node play.
struct Reached {
    /// See [`instruments`].
    nodes: Vec<String>,
    /// The keyboard's strips that bend it: the values they give.
    strips: [Option<u32>; STRIPS.len()],
}

/// Every node the notes of the `timeline.track` that is `track` in `program`
/// reach, through what makes notes of them (chords, an arpeggio) too, and
/// every node it is inside of that the track is not in, for its inputs may be
/// the ones that count. Uses pre-indexed `event_readers` and `note_outs` so
/// preparing N tracks is O(N) instead of O(N^2).
#[inline(never)]
fn instruments(
    program: &Program,
    track: &Step,
    event_readers: &[Vec<usize>],
    note_outs: &[Vec<Slot>],
) -> Vec<String> {
    let name = &program.nodes[track.node as usize];
    let mut names: Vec<String> = Vec::new();
    let mut to_follow: Vec<Slot> = track.outs.first().copied().into_iter().collect();
    let mut seen: Vec<u32> = Vec::new();
    while let Some(slot) = to_follow.pop() {
        let Slot::Event(e) = slot else { continue };
        if e == NO_EVENTS {
            continue;
        }
        let Some(readers) = event_readers.get(e as usize) else {
            continue;
        };
        for &step_idx in readers {
            let step = &program.steps[step_idx];
            if seen.contains(&step.node) {
                continue;
            }
            seen.push(step.node);
            let mut node = program.nodes[step.node as usize].as_str();
            names.push(node.to_string());
            while let Some((holder, _)) = node.rsplit_once('/') {
                if name
                    .strip_prefix(holder)
                    .is_some_and(|n| n.starts_with('/'))
                {
                    break;
                }
                names.push(holder.to_string());
                node = holder;
            }
            if let Some(outs) = note_outs.get(step.node as usize) {
                to_follow.extend(outs.iter().copied());
            }
        }
    }
    names
}

impl Aims {
    /// A program was compiled: what its lanes can move is found again, and
    /// the lanes of the song are aimed at it, and those of the one that waits.
    pub fn prepare<'k>(
        &mut self,
        program: &Program,
        spec: impl Fn(&str) -> Option<&'k KindSpec>,
        lanes: &[Lane],
        coming: Option<&[Lane]>,
    ) {
        // A hand that is on a knob while the patch changes stays on it.
        let held_aims = std::mem::take(&mut self.now).aims;
        let mut held_by_val: Vec<Option<Hand>> = Vec::new();
        for a in held_aims {
            if let (Slot::Value(v), Some(hand)) = (a.slot, a.hand) {
                let idx = v as usize;
                if held_by_val.len() <= idx {
                    held_by_val.resize(idx + 1, None);
                }
                held_by_val[idx] = Some(hand);
            }
        }
        let before = std::mem::replace(&mut self.movable, movable(program, &spec));
        self.nodes = program.nodes.len();
        let nvals = program.values.len();
        let strips_vec = strips(program, &spec);
        let mut strips_set = vec![false; nvals];
        for v in strips_vec {
            if let Some(entry) = strips_set.get_mut(v as usize) {
                *entry = true;
            }
        }
        if !program.parted.is_empty() {
            let mut movable_by_val: Vec<Option<(&str, usize, Movable)>> = vec![None; nvals];
            for (name, to) in &self.movable {
                for (at, &m) in to.iter().enumerate() {
                    if let Slot::Value(v) = m.1
                        && let Some(entry) = movable_by_val.get_mut(v as usize)
                        && entry.is_none()
                    {
                        *entry = Some((name.as_str(), at, m));
                    }
                }
            }
            let mut read_values = vec![false; nvals];
            for step in program.all_steps() {
                for input in &step.ins {
                    if let Slot::Value(v) = input.slot
                        && let Some(r) = read_values.get_mut(v as usize)
                    {
                        *r = true;
                    }
                }
            }
            let mut parted_counts = vec![0u32; nvals];
            for &(_, wire) in &program.parted {
                if let Some(c) = parted_counts.get_mut(wire as usize) {
                    *c = c.saturating_add(1);
                }
            }
            for (own, wire) in &program.parted {
                let Some(&(name, at, (node, slot, constant))) =
                    movable_by_val.get(*own as usize).and_then(|e| e.as_ref())
                else {
                    continue;
                };
                let was = before.get(name).and_then(|was| {
                    let Slot::Value(v) = was.get(at)?.1 else {
                        return None;
                    };
                    held_by_val.get(v as usize).copied().flatten()
                });
                let is_strip = strips_set.get(*wire as usize).copied().unwrap_or(false);
                let hand = Hand {
                    wire: *wire,
                    strip: is_strip.then(|| was.and_then(|was| was.strip).unwrap_or(0.0)),
                    alone: !is_strip
                        && !read_values.get(*wire as usize).copied().unwrap_or(false)
                        && parted_counts.get(*wire as usize).copied().unwrap_or(0) == 1,
                    until: was.map_or(0, |was| was.until),
                    left: was.and_then(|was| was.left),
                };
                self.now.aims.push(Aim {
                    node,
                    slot,
                    constant,
                    hand: Some(hand),
                    lane: None,
                    lifts: false,
                });
            }
        }
        let mut strip_wire_by_val: Vec<Option<u32>> = vec![None; nvals];
        let mut has_strips = false;
        for a in &self.now.aims {
            if let (Slot::Value(v), Some(hand)) = (a.slot, a.hand)
                && strips_set.get(hand.wire as usize).copied().unwrap_or(false)
                && let Some(entry) = strip_wire_by_val.get_mut(v as usize)
            {
                *entry = Some(hand.wire);
                has_strips = true;
            }
        }
        // Pre-index event readers and note outputs once so finding each
        // track's reachable instruments is O(edges) instead of O(tracks * steps).
        let mut event_readers: Vec<Vec<usize>> = vec![Vec::new(); program.events as usize];
        for (step_idx, step) in program.steps.iter().enumerate() {
            for input in &step.ins {
                if let Slot::Event(e) = input.slot
                    && e != NO_EVENTS
                    && let Some(list) = event_readers.get_mut(e as usize)
                {
                    list.push(step_idx);
                }
            }
        }
        let mut note_outs: Vec<Vec<Slot>> = vec![Vec::new(); self.nodes];
        for &(at, out) in &program.notes {
            let from = &program.steps[at as usize];
            if let Some(list) = note_outs.get_mut(from.node as usize) {
                list.push(from.outs[out as usize]);
            }
        }
        let wire = |node: &str, strip: &str| -> Option<u32> {
            if !has_strips {
                return None;
            }
            let to = self.movable.get(&format!("{node}.{strip}"))?;
            to.iter().find_map(|m| match m.1 {
                Slot::Value(v) => strip_wire_by_val.get(v as usize).copied().flatten(),
                _ => None,
            })
        };
        let mut played = Vec::new();
        let mut played_by_track = HashMap::new();
        let mut strips_by_node = vec![[None; STRIPS.len()]; self.nodes];
        for step in &program.steps {
            if program.kinds[step.kind as usize] == crate::TRACK_KIND {
                let nodes = instruments(program, step, &event_readers, &note_outs);
                let of = |(strip, ..): (&str, f32, f32)| nodes.iter().find_map(|n| wire(n, strip));
                let track_strips = STRIPS.map(of);
                if let Some(entry) = strips_by_node.get_mut(step.node as usize) {
                    *entry = track_strips;
                }
                let track = program.nodes[step.node as usize].clone();
                played_by_track.entry(track).or_insert(played.len());
                played.push(Reached {
                    strips: track_strips,
                    nodes,
                });
            }
        }
        self.played = played;
        self.played_by_track = played_by_track;
        self.strips_by_node = strips_by_node;
        self.aim(lanes, coming);
    }

    /// Work out which inputs the song's lanes move, and which those of the
    /// song that waits will.
    pub fn aim(&mut self, lanes: &[Lane], coming: Option<&[Lane]>) {
        self.now = self.aimed(lanes);
        self.wait(coming);
    }

    /// Another song waits for a beat, or none does any more.
    pub fn wait(&mut self, coming: Option<&[Lane]>) {
        self.coming = coming.map(|lanes| self.aimed(lanes));
    }

    /// The song that waited came. Nothing is made or freed here.
    pub fn comes(&mut self) {
        let Some(coming) = &mut self.coming else {
            return;
        };
        // Hands are where they are now, not where they were when it began to wait.
        for aim in coming.aims.iter_mut().filter(|aim| aim.hand.is_some()) {
            let now = self.now.of(aim.node).iter().find(|a| a.slot == aim.slot);
            aim.hand = now.and_then(|now| now.hand).or(aim.hand);
        }
        std::mem::swap(&mut self.now, coming);
    }

    /// Where the strips of the keyboard are that bends what the notes of the
    /// track node `track` play.
    pub fn stripped(&self, track: &str, io: &Io<'_>) -> [f32; STRIPS.len()] {
        let played = self.played_by_track.get(track).map(|&i| &self.played[i]);
        played
            .map_or([None; STRIPS.len()], |p| p.strips)
            .map(|wire| wire.map_or(0.0, |v| io.held(Slot::Value(v))))
    }

    /// [`Aims::stripped`] indexed directly by program node id (O(1), no hash).
    fn stripped_node(&self, node: u32, io: &Io<'_>) -> [f32; STRIPS.len()] {
        self.strips_by_node
            .get(node as usize)
            .copied()
            .unwrap_or([None; STRIPS.len()])
            .map(|wire| wire.map_or(0.0, |v| io.held(Slot::Value(v))))
    }

    /// Which inputs `lanes` move. An input whose lane is
    /// gone is given its constant back on its next run, and kept so until
    /// the program is compiled again.
    #[inline(never)]
    fn aimed(&self, lanes: &[Lane]) -> Aimed {
        let mut aims: Vec<Aim> = (self.now.aims.iter())
            .map(|aim| Aim { lane: None, ..*aim })
            .collect();
        let mut val_index: Vec<Option<usize>> = Vec::new();
        for (idx, aim) in aims.iter().enumerate() {
            if let Slot::Value(v) = aim.slot {
                let at = v as usize;
                if val_index.len() <= at {
                    val_index.resize(at + 1, None);
                }
                val_index[at] = Some(idx);
            }
        }
        let mut add = |node: u32, slot: Slot, constant: f32, i: usize, lifts: bool| {
            let existing = match slot {
                Slot::Value(v) => val_index.get(v as usize).copied().flatten(),
                _ => aims.iter().position(|a| a.slot == slot),
            };
            match existing {
                // The first lane of an input moves it.
                Some(idx) if aims[idx].lane.is_some() => {}
                Some(idx) => {
                    aims[idx].lane = Some(i);
                    aims[idx].lifts = lifts;
                }
                None => {
                    let new_idx = aims.len();
                    if let Slot::Value(v) = slot {
                        let at = v as usize;
                        if val_index.len() <= at {
                            val_index.resize(at + 1, None);
                        }
                        val_index[at] = Some(new_idx);
                    }
                    aims.push(Aim {
                        node,
                        slot,
                        constant,
                        hand: None,
                        lane: Some(i),
                        lifts,
                    });
                }
            }
        };
        for (i, lane) in lanes.iter().enumerate() {
            match &lane.target {
                Target::Input(target) => {
                    if let Some(to) = self.movable.get(target) {
                        for &(node, slot, constant) in to {
                            add(node, slot, constant, i, lane.lifts);
                        }
                    }
                }
                Target::Played(strip) => {
                    if let Some(&played_idx) = self.played_by_track.get(&lane.track) {
                        for node_name in &self.played[played_idx].nodes {
                            let key = format!("{node_name}.{strip}");
                            if let Some(to) = self.movable.get(&key) {
                                for &(node, slot, constant) in to {
                                    add(node, slot, constant, i, lane.lifts);
                                }
                            }
                        }
                    }
                }
                _ => continue,
            }
        }
        sort_by(&mut aims, |a, b| a.node.cmp(&b.node));
        let mut at = vec![(0, 0); self.nodes];
        for (i, aim) in aims.iter().enumerate() {
            if let Some(entry) = at.get_mut(aim.node as usize) {
                if entry.1 == 0 {
                    entry.0 = i as u32;
                }
                entry.1 += 1;
            }
        }
        Aimed { aims, at }
    }

    /// Before a node runs: the inputs the song's lanes move hold the lanes'
    /// values for this block, or their own constants where a lane does not
    /// play. One that a hand on a device turns too goes with the hand for as
    /// long as it moves, and back to its lane when it rests. An effect that
    /// clips go through is on while one is heard, and else as it is set.
    pub fn set(&mut self, node: u32, conductor: &Conductor, notes: &mut Inbox, io: &mut Io<'_>) {
        for aim in self.now.of(node) {
            let lane = aim.lane.and_then(|lane| conductor.lane_value(lane));
            let along = lane.filter(|_| !aim.lifts);
            let own = match &mut aim.hand {
                Some(hand) => hand.gives(along, conductor, notes, io),
                None => along.unwrap_or(aim.constant),
            };
            let value = match lane {
                Some(lane) if aim.lifts => lane.max(own),
                _ => own,
            };
            io.set_value(aim.slot, value);
        }
    }

    /// Update the fallback constant for a movable number input when its patch
    /// value changes in place without a full program recompile.
    pub fn set_constant(&mut self, target: &str, node: u32, slot: Slot, value: f32) {
        if let Some(to) = self.movable.get_mut(target) {
            for m in to.iter_mut() {
                if m.1 == slot {
                    m.2 = value;
                }
            }
        }
        for aim in self.now.of(node) {
            if aim.slot == slot {
                aim.constant = value;
            }
        }
        if let Some(coming) = &mut self.coming {
            for aim in coming.of(node) {
                if aim.slot == slot {
                    aim.constant = value;
                }
            }
        }
    }
}

/// Write `mix` to a `timeline.track` node's `gain`, `pan`, `muted`, and `level` outputs.
fn write_mix(mix: crate::Mix, step: &Step, io: &mut Io<'_>) {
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

/// Give a `timeline.track` node's place in the mix, from the song, on its
/// `gain`, `pan`, `muted` and `level` outputs.
pub fn give_mix(conductor: &Conductor, node: &str, step: &Step, io: &mut Io<'_>) {
    write_mix(conductor.mix(node), step, io);
}

/// Run a `timeline.track` node for a block: the notes of its track and
/// what is played into it, whether it records, where its passes begin and
/// end, its place in the mix, and its recorded sound. `connected` says
/// whether its `notes` output leads anywhere ([`tracks`]). Before time
/// starts (no frames) only its place in the mix is given, so that an output
/// it leads to starts at its level.
pub fn run_track(
    conductor: &mut Conductor,
    aims: &Aims,
    node: &str,
    connected: bool,
    step: &Step,
    io: &mut Io<'_>,
) {
    if io.frames == 0 {
        return give_mix(conductor, node, step, io);
    }
    let Some(player_idx) = conductor.player_index(node) else {
        if let Some(slot @ Slot::Value(_)) = step.outs.get(1).copied() {
            io.set_value(slot, 0.0);
        }
        give_mix(conductor, node, step, io);
        let frames = io.frames.min(MOST_FRAMES);
        give_live_only(step, io, frames);
        return;
    };
    run_track_at(conductor, aims, player_idx, connected, step, io);
}

/// [`run_track`] using a pre-resolved [`Conductor::player_index`], avoiding a
/// per-block `HashMap` lookup on the audio thread.
pub fn run_track_at(
    conductor: &mut Conductor,
    aims: &Aims,
    player_idx: usize,
    connected: bool,
    step: &Step,
    io: &mut Io<'_>,
) {
    if io.frames == 0 {
        return write_mix(conductor.mix_at(player_idx), step, io);
    }
    // Inputs: clock, input, arm, sound, monitor. Outputs: notes, recording, start, stop,
    // audio, gain, pan, muted, level.
    let armed = step.ins.get(2).is_some_and(|i| io.value(i) >= 0.5);
    conductor.stripped_at(player_idx, aims.stripped_node(step.node, io));
    let out = step.outs.first().copied();
    let input = step.ins.get(1).map_or(&[][..], |i| io.events(i));
    if input.is_empty() {
        let mut give = |event| out.is_some_and(|slot| io.emit(slot, event));
        conductor.play_at(player_idx, connected, &[], armed, &mut give);
    } else {
        // Copied, so that the output can be written while it is read: at most
        // one block's events, on the stack.
        let mut heard = [Event::default(); EVENTS_PER_BLOCK];
        let count = input.len().min(heard.len());
        heard[..count].copy_from_slice(&input[..count]);
        let mut give = |event| out.is_some_and(|slot| io.emit(slot, event));
        conductor.play_at(player_idx, connected, &heard[..count], armed, &mut give);
    }
    if let Some(slot @ Slot::Value(_)) = step.outs.get(1).copied() {
        io.set_value(slot, conductor.capturing_at(player_idx) as u8 as f32);
    }
    write_mix(conductor.mix_at(player_idx), step, io);
    // Where a pass began and ended, for a recorder of sound: a trigger of
    // 1, which also carries the pass beside its number, so that a
    // recorder's take is known for its pass.
    if !conductor.edges_at(player_idx).is_empty() {
        let (start, stop) = (step.outs.get(2).copied(), step.outs.get(3).copied());
        for &(frame, begins, pass) in conductor.edges_at(player_idx) {
            let slot = if begins { start } else { stop };
            if let Some(slot) = slot {
                let event = Event {
                    frame,
                    data: [1.0f32.to_bits(), pass, 0],
                };
                io.emit(slot, event);
            }
        }
    }
    // Its recorded sound, on both sides of `audio`. When the track has no
    // active audio clips or settling tail, skip the stack scratch buffer and
    // settle pass completely.
    let frames = io.frames.min(MOST_FRAMES);
    if !conductor.has_sound_work(player_idx) {
        conductor.clear_silent_sound(player_idx);
        give_live_only(step, io, frames);
        return;
    }
    match frames <= SHORT {
        true => give_sound::<SHORT>(conductor, player_idx, step, io, frames),
        false => give_sound::<MOST_FRAMES>(conductor, player_idx, step, io, frames),
    }
}

/// The frames of a block short enough to make its sound on a small stack.
const SHORT: usize = 256;

/// Output only monitored live audio (or silence) onto `step`'s `audio` output
/// without touching the stack scratch buffer or calling `settle`.
fn give_live_only(step: &Step, io: &mut Io<'_>, frames: usize) {
    if matches!(step.outs.get(4), None | Some(Slot::Stream(SILENCE))) {
        return;
    }
    let live = step.ins.get(3).filter(|i| i.slot != Slot::Stream(SILENCE));
    let monitoring = live.is_some() && step.ins.get(4).is_some_and(|i| io.value(i) >= 0.5);
    if monitoring && let Some(live) = live {
        // Copy live input directly into the output channels.
        let live_channels = live.channels.max(1) as usize;
        for channel in 0..2 {
            let src_ch = channel.min(live_channels - 1);
            let mut buf = [0.0f32; SHORT];
            let mut offset = 0;
            while offset < frames {
                let chunk = (frames - offset).min(SHORT);
                {
                    let from = io.channel(live, src_ch);
                    let avail = from.len().saturating_sub(offset).min(chunk);
                    buf[..avail].copy_from_slice(&from[offset..offset + avail]);
                    buf[avail..chunk].fill(0.0);
                }
                let out = io.channel_out(step, 4, channel);
                if offset >= out.len() {
                    break;
                }
                let n = (out.len() - offset).min(chunk);
                out[offset..offset + n].copy_from_slice(&buf[..n]);
                offset += chunk;
            }
        }
        return;
    }
    for channel in 0..2 {
        let out = io.channel_out(step, 4, channel);
        let n = out.len().min(frames);
        out[..n].fill(0.0);
    }
}

/// A track's recorded sound for `frames` frames, made in room for `N`, on
/// both sides of its `audio` output, and with it the sound that comes into
/// its `sound` input while `monitor` is on, as its instrument's live notes
/// go with those of the song.
fn give_sound<const N: usize>(
    conductor: &mut Conductor,
    player_idx: usize,
    step: &Step,
    io: &mut Io<'_>,
    frames: usize,
) {
    let mut sides = [[0.0f32; N]; 2];
    let [left, right] = &mut sides;
    conductor.sound_at(
        player_idx,
        io.sample_rate,
        &mut left[..frames],
        &mut right[..frames],
    );
    let live = step.ins.get(3).filter(|i| i.slot != Slot::Stream(SILENCE));
    if let Some(live) = live.filter(|_| step.ins.get(4).is_some_and(|i| io.value(i) >= 0.5)) {
        for (channel, side) in sides.iter_mut().enumerate() {
            // A mono sound is in the middle.
            let from = io.channel(live, channel.min(live.channels as usize - 1));
            for (out, sample) in side.iter_mut().zip(from) {
                *out += sample;
            }
        }
    }
    for (channel, side) in sides.iter().enumerate() {
        let out = io.channel_out(step, 4, channel);
        let n = out.len().min(frames);
        out[..n].copy_from_slice(&side[..n]);
    }
}

/// What the song says of a recorded sound: its bytes, a sound file named by
/// `hash`, read for their length, rate, channels and picture.
pub fn kept(hash: [u8; 32], file_name: &str, bytes: &[u8]) -> Result<Kept, String> {
    Ok(kept_of(hash, file_name, &decode(bytes)?))
}

/// [`kept`] of a sound decoded already.
pub fn kept_of(hash: [u8; 32], file_name: &str, sound: &Sound) -> Kept {
    Kept {
        hash,
        file_name: file_name.to_string(),
        frames: (sound.samples.len() / sound.channels) as u64,
        rate: sound.rate as u32,
        channels: sound.channels as u16,
        peaks: peaks(&sound.samples, sound.channels),
    }
}

/// A sound a song plays, decoded from its bytes for the conductor: of more
/// than two channels the first two are played.
pub fn decode(bytes: &[u8]) -> Result<Sound, String> {
    let sound = oj_sound::decode(bytes, 2)?;
    let rate = sound.rate as u32;
    Ok(Sound {
        attacks: oj_player::attacks(rate, sound.channels, &sound.samples),
        channels: sound.channels,
        samples: sound.samples.into(),
        rate: sound.rate as f32,
    })
}

/// The most ops one `ops` or `song ops` request may hold. A client with more sends
/// them in several requests, each taken all or none: so one request holds
/// the engine (in a page, its audio thread) for a bounded time.
pub const MOST_OPS: usize = 4096;

/// The most bytes the ops of one such request may take, well inside
/// the longest line an engine reads (a MiB).
pub const MOST_BYTES: usize = 512 * 1024;

/// The ops of an `ops` or a `song ops` request: ops of the patch or of the
/// song, each as a line of its file, separated by `;` (outside a text in quotes, where an op never has
/// one). At most [`MOST_OPS`] of them in [`MOST_BYTES`] bytes, not counting
/// the space around them; an op that cannot be read is said by its place.
///
/// A request takes no comment: a `#` outside quotes is refused. In a line
/// of the song file it makes the rest of the line a comment, so here it
/// would hide every op after it, and a quote in the comment would hide the
/// `;` that ends it. A `#` in a text is in quotes, and is text.
pub fn parse_ops(text: &str) -> Result<Vec<Op>, Vec<String>> {
    let text = text.trim();
    if text.len() > MOST_BYTES {
        return Err(vec![format!(
            "one request takes at most {MOST_BYTES} bytes of ops, and these are {}: send them in several requests",
            text.len()
        )]);
    }
    let pieces = split_ops(text).map_err(|why| vec![why])?;
    if pieces.len() > MOST_OPS {
        return Err(vec![format!(
            "one request takes at most {MOST_OPS} ops, and these are {}: send them in several requests",
            pieces.len()
        )]);
    }
    let count = pieces.len();
    let mut ops = Vec::with_capacity(count);
    for (at, piece) in pieces.into_iter().enumerate() {
        let what = |why: &str| vec![format!("op {} of {count} ('{piece}'): {why}", at + 1)];
        match Op::parse(piece) {
            Ok(Some(op)) => ops.push(op),
            Ok(None) => return Err(what("there is no op there")),
            Err(e) => return Err(what(&e.to_string())),
        }
    }
    Ok(ops)
}

/// How many of the `undo` lines of an edit are each op's, in the order of the
/// ops (`undos 1 3 1`): the lines themselves are those of the last op first.
/// Nothing for one op, whose lines they all are.
pub fn undos_line(counts: impl ExactSizeIterator<Item = usize>) -> Option<String> {
    (counts.len() > 1).then(|| {
        let mut line = String::from("undos");
        for count in counts {
            line.push(' ');
            line.push_str(&count.to_string());
        }
        line
    })
}

/// `text` split at each `;` outside a text in quotes, each piece trimmed;
/// or why not, for a `#` outside quotes.
fn split_ops(text: &str) -> Result<Vec<&str>, String> {
    let mut pieces = Vec::new();
    let (mut quoted, mut escaped, mut from) = (false, false, 0);
    for (i, c) in text.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ';' if !quoted => {
                pieces.push(text[from..i].trim());
                from = i + 1;
            }
            '#' if !quoted => {
                return Err(format!(
                    "op {} ('{}'): a request takes no comment, and a # outside quotes starts one (put a # that is text in quotes)",
                    pieces.len() + 1,
                    text[from..=i].trim()
                ))
            }
            _ => {}
        }
    }
    pieces.push(text[from..].trim());
    Ok(pieces)
}

/// Apply ops to `song`, all or none: the ops that undo them, last first. A
/// song that was wrong before takes any op that applies, so that it can be
/// mended one op at a time; ops that make a sound song wrong are refused
/// and leave it as it was.
pub fn change(song: &mut Patch, ops: &[Op]) -> Result<Vec<Op>, Vec<String>> {
    let sound = check(song).is_ok();
    change_known(song, ops, sound).map(|changed| changed.undo)
}

/// What [`change_known`] did to a song.
pub struct Changed {
    /// The ops that undo it, last first.
    pub undo: Vec<Op>,
    /// Whether the song is sound now.
    pub sound: bool,
    /// The nodes the ops touched as they were (those there before) and as
    /// they are (those there now), when nothing else changed and the song
    /// was sound: what [`crate::Song::update`] works out the song from.
    pub touched: Option<(Vec<Node>, Vec<Node>)>,
}

/// [`change`], for a host that knows whether `song` is sound (`sound`):
/// it is not checked whole again. Also says whether it is sound after.
///
/// What one op costs is in proportion to the ops and to finding their
/// nodes, not to checking and copying the whole song: in a sound song a
/// node is wrong or not by itself ([`check_part`]), so only the nodes the
/// ops touch are checked, on a copy of them, before the song is changed.
/// When more than one op is given, a refusal says which op it was.
pub fn change_known(song: &mut Patch, ops: &[Op], sound: bool) -> Result<Changed, Vec<String>> {
    let named = |at: usize, why: String| match ops.len() {
        1 => why,
        n => format!("op {} of {n} ('{}'): {why}", at + 1, ops[at]),
    };
    let wires = |op: &Op| matches!(op, Op::Wire(_) | Op::Unwire { .. });
    if !sound {
        // Wrong before: any op that applies is taken.
        let undo = (song.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
        let sound = check(song).is_ok();
        return Ok(Changed {
            undo,
            sound,
            touched: None,
        });
    }
    if ops.iter().any(wires) {
        // Nothing in a song is wired: the song is checked whole, on a copy.
        let mut changed = song.clone();
        let undo = (changed.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
        if let Err(problems) = check(&changed) {
            if ops.len() == 1 {
                return Err(problems);
            }
            // Only a refusal pays for finding the op: the song is sound
            // before them all and wrong after them all.
            return Err(first_wrong(song, ops, &[], problems));
        }
        *song = changed;
        return Ok(Changed {
            undo,
            sound: true,
            touched: None,
        });
    }
    let touched: BTreeSet<&str> = gathered(ops.iter().map(op_node));
    let mut part = Patch::default();
    let mut heads = Vec::new();
    for node in &song.nodes {
        if touched.contains(node.id.as_str()) {
            part.nodes.push(node.clone());
        } else if node.kind == "song" {
            heads.push(node.id.as_str());
        }
    }
    // The song has no wires: the ops apply to the part as to the song.
    let before = part.clone();
    (part.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
    if let Err(problems) = check_part(&part, &heads) {
        if ops.len() == 1 {
            return Err(problems);
        }
        return Err(first_wrong(&before, ops, &heads, problems));
    }
    let undo = (song.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
    Ok(Changed {
        undo,
        sound: true,
        touched: Some((before.nodes, part.nodes)),
    })
}

/// The node an op without a wire changes.
fn op_node(op: &Op) -> &str {
    match op {
        Op::Node { id, .. } | Op::Del { id } | Op::Kind { id, .. } => id,
        Op::Set { port, .. } | Op::Unset { port } => &port.node,
        Op::Wire(wire) => &wire.to.node,
        Op::Unwire { to } => &to.node,
    }
}

/// Which op of `ops` made `part` (a sound part of a song, with the song's
/// other `heads`; or a whole sound song, with none) wrong: one whose ops up
/// to it leave it wrong and those before it do not, found by halves. Its
/// problems, each said with the op. Only a refusal pays for this, and for
/// a request with no wire on the part, not the song.
fn first_wrong(part: &Patch, ops: &[Op], heads: &[&str], problems: Vec<String>) -> Vec<String> {
    let wrong_after = |count: usize| {
        let mut tried = part.clone();
        let applied = tried.apply_all(&ops[..count]).is_ok();
        match applied.then(|| check_part(&tried, heads)) {
            Some(Err(problems)) => Some(problems),
            _ => None,
        }
    };
    // Sound after none of them, wrong after all of them.
    let (mut sound, mut wrong, mut found) = (0, ops.len(), problems);
    while wrong - sound > 1 {
        let middle = (sound + wrong) / 2;
        match wrong_after(middle) {
            Some(problems) => (wrong, found) = (middle, problems),
            None => sound = middle,
        }
    }
    let at = wrong - 1;
    let op = &ops[at];
    (found.into_iter())
        .map(|p| {
            format!(
                "op {} of {} ('{op}') leaves the song wrong: {p}",
                at + 1,
                ops.len()
            )
        })
        .collect()
}

/// The name a pass gets in `song`: `Take <n>`, one more than the highest
/// take its sources and clips are named after.
pub fn take_name(song: &Patch) -> String {
    let most = song
        .nodes
        .iter()
        .filter(|n| matches!(n.kind.as_str(), "midi" | "audio" | "clip"))
        .flat_map(|n| n.sets.iter())
        .filter_map(|(port, value)| match value {
            oj_core::Const::Text(t) if port == "name" => {
                t.strip_prefix("Take ")?.parse::<u64>().ok()
            }
            _ => None,
        })
        .max()
        .unwrap_or(0);
    // Counted in u64, so a take after `Take 4294967296` gets the next number too.
    format!("Take {}", most.saturating_add(1))
}

/// Where a song ends, in beats: the end of its last clip, muted ones too,
/// as the old app's export measured it, and none of a track that stands
/// beside the song. `None` for a song with no clip.
pub fn end(song: &Patch) -> Option<f64> {
    let ppq = song
        .nodes
        .iter()
        .find(|n| n.kind == "song")
        .and_then(|n| number(n, "ppq"))
        .unwrap_or(crate::song::PPQ)
        .max(1.0);
    let beside: Vec<&str> = (song.nodes.iter())
        .filter(|n| n.kind == "track" && crate::song::aside(n))
        .map(|n| n.id.as_str())
        .collect();
    song.nodes
        .iter()
        .filter(|n| n.kind == "clip" && !beside.contains(&crate::song::text(n, "track")))
        .map(|clip| {
            let at = number(clip, "at").unwrap_or(0.0);
            let len = number(clip, "len").unwrap_or(3840.0).max(0.0);
            (at + len) / ppq
        })
        .reduce(f64::max)
}

/// The constant a song node sets on `port`, as a number.
fn number(node: &oj_core::Node, port: &str) -> Option<f64> {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    set.and_then(|(_, value)| value.number()).map(f64::from)
}

/// The transport a render of the song follows, and the beat the song ends
/// on: the one transport the song's tracks follow, or the patch's one
/// transport. Refused with why when the song has no clip, the patch no
/// transport, or the song's tracks follow more than one.
pub fn followed(program: &Program, song: &Patch) -> Result<(String, f64), Vec<String>> {
    let end = end(song).ok_or_else(|| {
        vec!["the song has no clip, so it has no length: render a length in seconds".to_string()]
    })?;
    let kind = |k: u32| program.kinds[k as usize].as_str();
    let tracks = tracks(program, &|k| kind(k) == crate::TRACK_KIND, &|k| {
        kind(k) == "ctl.transport"
    });
    // Only a track of the song counts: another timeline.track in the patch
    // plays nothing of it.
    let in_song = |node: &str| (song.nodes.iter()).any(|n| n.kind == "track" && n.id == node);
    let mut followed: Vec<String> = (tracks.into_iter())
        .filter(|(node, _, _)| in_song(node))
        .filter_map(|(_, transport, _)| transport)
        .collect();
    sort_by(&mut followed, String::cmp);
    followed.dedup();
    // A render follows one transport to the song's end: tracks on another
    // would be left where they stand, or cut off before their last clip.
    if let [first, second, ..] = followed.as_slice() {
        return Err(vec![format!(
            "the song's tracks follow more than one transport ({first} and {second}), so the song has no one end: render a length in seconds"
        )]);
    }
    let followed = followed.pop();
    let transports: Vec<&String> = program
        .all_steps()
        .filter(|step| kind(step.kind) == "ctl.transport")
        .map(|step| &program.nodes[step.node as usize])
        .collect();
    let transport = match (followed, transports.as_slice()) {
        (Some(t), _) => t,
        (None, [one]) => (*one).clone(),
        (None, []) => {
            return Err(vec![
                "the patch has no ctl.transport, so the song has no time: render a length in seconds"
                    .to_string(),
            ])
        }
        (None, _) => {
            return Err(vec![
                "the patch has several transports and no timeline.track follows one: render a length in seconds"
                    .to_string(),
            ])
        }
    };
    Ok((transport, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_take_is_named_one_past_the_largest_take_even_the_largest_number() {
        let song = |text: &str| Patch::parse(text).unwrap();
        assert_eq!(take_name(&song("node a track")), "Take 1");
        assert_eq!(
            take_name(&song(
                "node a midi name=\"Take 7\"\nnode b clip name=\"Take 3\""
            )),
            "Take 8"
        );
        assert_eq!(
            take_name(&song("node a midi name=\"Take 4294967295\"")),
            "Take 4294967296"
        );
        assert_eq!(
            take_name(&song("node a midi name=\"Take 4294967296\"")),
            "Take 4294967297"
        );
    }

    #[test]
    fn a_lane_of_a_group_aims_at_every_input_inside_that_nothing_is_wired_to() {
        let mut kinds = oj_core::Kinds::new();
        for (manifest, patch) in [
            (
                "kind ctl.one\nin value value default=0 min=0 max=10\nout value value",
                None,
            ),
            (
                "kind group.1\nin both value default=3 -> a.value b.value",
                Some("node a ctl.one\nnode b ctl.one\nnode c ctl.one value=7"),
            ),
            (
                "kind group.2\nin all value default=5 -> in.both own.value",
                Some("node in group.1\nnode own ctl.one"),
            ),
        ] {
            let mut spec = oj_core::parse_kind(manifest).unwrap();
            spec.patch = patch.map(|text| Patch::parse(text).unwrap());
            kinds.insert(spec.id.clone(), spec);
        }
        let found = |patch: &str| {
            let program = oj_core::compile(&Patch::parse(patch).unwrap(), &kinds).unwrap();
            let found = movable(&program, |kind| kinds.get(kind));
            let mut all: Vec<_> = (found.get("g.all").into_iter().flatten())
                .map(|&(node, _, constant)| (program.nodes[node as usize].clone(), constant))
                .collect();
            all.sort_by(|a, b| a.0.cmp(&b.0));
            all
        };
        let names = ["g/in/a", "g/in/b", "g/own"].map(String::from);
        let with = |constant: f32| names.clone().map(|name| (name, constant)).to_vec();
        assert_eq!(found("node g group.2"), with(5.0));
        assert_eq!(found("node g group.2 all=2"), with(2.0));
        assert_eq!(
            found("node g group.2\nnode k ctl.one\nwire k.value -> g.all"),
            []
        );
    }
}
