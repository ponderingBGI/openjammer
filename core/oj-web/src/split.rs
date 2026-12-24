//! One patch run by two engines of a page.
//!
//! Making a picture takes longer than a block of sound lasts, so a page
//! does not make one on its audio thread. It runs two engines that hold the
//! same patch: one runs the sound, the other, in a worker, the clocks that
//! carry pictures. Only values cross between clocks and the reader sees the
//! latest one, so what the two tell each other is little, and neither waits.
//!
//! The engine that sounds keeps the time. When a clock of the other one is
//! due it notes the tick ([`Stage::asks`]), with the numbers and colours the
//! nodes there read. The other engine runs it ([`Stage::tick`]) and answers
//! with what they gave ([`Stage::gives`]): numbers, colours, texts, and of a
//! picture its size alone, unless a node that sounds reads it. While an
//! answer is on its way no more is sent, and the frames add up: pictures
//! that take long come less often, and the sound never waits for one.

use super::{Stage, Target};
use oj_core::abi::picture_size;
use oj_core::{Blob, Input, Kinds, Program, Slot, Step, AUDIO};
use std::collections::BTreeMap;

/// Which clocks of the patch an engine runs.
#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub enum Half {
    /// All of them: a render, which waits for every picture.
    #[default]
    Both,
    /// Those that carry no picture, the audio clock among them.
    Sound,
    /// Those that do.
    Pictures,
}

/// A blob that the engine of the pictures makes: its slot, and the node and
/// the output it is at.
struct Made {
    slot: Slot,
    node: u32,
    out: usize,
    /// Its bytes go to the engine that sounds, not its size alone.
    whole: bool,
}

/// How a program is split, the same for both engines.
#[derive(Default)]
pub(super) struct Split {
    /// Whether the engine of the pictures runs each clock.
    away: Vec<bool>,
    /// The numbers and colours read there and made here, or set.
    feeds: Vec<Slot>,
    /// The numbers and colours made there.
    backs: Vec<Slot>,
    blobs: Vec<Made>,
    /// The stored blobs, and which nodes read each.
    stored: Vec<([u8; 32], u8)>,
    /// Two engines whose splits have one mark count slots alike.
    mark: u32,
    /// What [`Stage::gives`] last gave of each of `blobs`.
    given: Vec<Option<Blob>>,
}

/// What a blob is said to be: a picture of a size, so many bytes, or the
/// bytes themselves.
const PICTURE: u32 = 1;
const BYTES: u32 = 2;
const WHOLE: u32 = 3;

fn cells(slot: Slot) -> usize {
    match slot {
        Slot::Value(_) => 1,
        Slot::Colour(_) => 4,
        _ => 0,
    }
}

/// The slots an input reads: its own, and that of what moves it.
fn slots_of(input: &Input) -> impl Iterator<Item = Slot> {
    [Some(input.slot), input.offset.map(|offset| offset.slot)]
        .into_iter()
        .flatten()
}

/// What is known of each slot of a program: a few bits for each number (or
/// colour, at its first) and each blob.
#[derive(Default)]
struct Slots {
    values: Vec<u8>,
    blobs: Vec<u8>,
}

const MADE_THERE: u8 = 1;
const READ_THERE: u8 = 2;
const READ_HERE: u8 = 4;

impl Slots {
    /// Note `what` of a slot, and answer what was known before.
    fn note(&mut self, slot: Slot, what: u8) -> u8 {
        let (held, at) = match slot {
            Slot::Value(at) | Slot::Colour(at) => (&mut self.values, at as usize),
            Slot::Blob(at) => (&mut self.blobs, at as usize),
            _ => return 0,
        };
        if at >= held.len() {
            held.resize(at + 1, 0);
        }
        let was = held[at];
        held[at] |= what;
        was
    }
}

impl Split {
    #[inline(never)]
    pub(super) fn new(program: &Program, kinds: &Kinds) -> Split {
        let spec = |step: &Step| kinds.get(&program.kinds[step.kind as usize]);
        let shows = |steps: &[Step]| {
            let mut ports = steps.iter().filter_map(spec);
            ports.any(|s| s.ins.iter().chain(&s.outs).any(|p| p.ty == "picture"))
        };
        let mut split = Split::default();
        let mut away = vec![false, shows(&program.main)];
        away.extend(program.ticks.iter().map(|tick| shows(&tick.steps)));
        // A text for a picture is made on the main clock, so it goes along.
        away[1] = away.contains(&true);
        if !away[1] {
            return split;
        }
        split.away = away;
        let steps: Vec<(&Step, bool)> = program
            .all_steps()
            .map(|step| (step, split.is_away(program.clocks[step.node as usize])))
            .collect();
        let mut slots = Slots::default();
        for (step, there) in &steps {
            let read = if *there { READ_THERE } else { READ_HERE };
            for slot in step.ins.iter().flat_map(slots_of) {
                slots.note(slot, read);
            }
            for &slot in step.outs.iter().filter(|_| *there) {
                slots.note(slot, MADE_THERE);
            }
        }
        // Once said it counts as made there, so each is said once.
        for (step, _) in steps.iter().filter(|(_, there)| *there) {
            for slot in step.ins.iter().flat_map(slots_of) {
                if cells(slot) > 0 && slots.note(slot, MADE_THERE) & MADE_THERE == 0 {
                    split.feeds.push(slot);
                }
            }
            for (out, &slot) in step.outs.iter().enumerate() {
                if cells(slot) > 0 {
                    split.backs.push(slot);
                } else if let Slot::Blob(_) = slot {
                    let port = spec(step).and_then(|spec| spec.outs.get(out));
                    split.blobs.push(Made {
                        slot,
                        node: step.node,
                        out,
                        whole: port.is_some_and(|port| port.ty == "text")
                            || slots.note(slot, 0) & READ_HERE != 0,
                    });
                }
            }
        }
        for (blob, hash) in &program.stored {
            split.stored.push((*hash, slots.note(Slot::Blob(*blob), 0)));
        }
        split.given.resize(split.blobs.len(), None);
        split.mark = split.marked(program);
        split
    }

    /// FNV-1a over the nodes that run there and every slot that crosses.
    fn marked(&self, program: &Program) -> u32 {
        let mut mark = 0x811c_9dc5u32;
        let mut mix = |bytes: &[u8]| {
            for byte in bytes {
                mark = (mark ^ *byte as u32).wrapping_mul(0x0100_0193);
            }
        };
        for (node, clock) in program.nodes.iter().zip(&program.clocks) {
            if self.is_away(*clock) {
                mix(node.as_bytes());
                mix(&clock.to_le_bytes());
            }
        }
        for slot in self
            .feeds
            .iter()
            .chain([&Slot::Stream(0)])
            .chain(&self.backs)
        {
            let (Slot::Value(at) | Slot::Colour(at) | Slot::Stream(at)) = *slot else {
                continue;
            };
            mix(&(at * 8 + cells(*slot) as u32).to_le_bytes());
        }
        for made in &self.blobs {
            mix(&[made.whole as u8, made.out as u8]);
            mix(&made.node.to_le_bytes());
        }
        mark
    }

    pub(super) fn is_away(&self, clock: u32) -> bool {
        self.away.get(clock as usize).is_some_and(|away| *away)
    }

    /// Whether the engine of this half runs the clock.
    pub(super) fn runs(&self, half: Half, clock: u32) -> bool {
        match half {
            Half::Both => true,
            Half::Sound => !self.is_away(clock),
            Half::Pictures => self.is_away(clock),
        }
    }

    /// Whether the engine of this half needs the bytes of a stored blob.
    pub(super) fn needs(&self, half: Half, hash: &[u8; 32]) -> bool {
        let of = self.stored.iter().filter(|(held, _)| held == hash);
        let read = of.fold(0, |read, (_, by)| read | by);
        match half {
            Half::Both => true,
            // One no node is known to read is asked for where it always was.
            Half::Sound => read & READ_HERE != 0 || read & READ_THERE == 0,
            Half::Pictures => read & READ_THERE != 0,
        }
    }
}

/// Words read one after another.
struct Words<'a>(&'a [u8]);

impl Words<'_> {
    fn next(&mut self) -> Option<u32> {
        let (word, rest) = self.0.split_first_chunk::<4>()?;
        self.0 = rest;
        Some(u32::from_le_bytes(*word))
    }

    fn value(&mut self, slot: Slot, into: &mut [f32; 4]) -> Option<usize> {
        let cells = cells(slot);
        for cell in &mut into[..cells] {
            *cell = f32::from_bits(self.next()?);
        }
        Some(cells)
    }
}

fn put(out: &mut Vec<u8>, word: u32) {
    out.extend_from_slice(&word.to_le_bytes());
}

impl Stage {
    fn put_cells(&self, slots: impl Fn(&Split) -> &[Slot], out: &mut Vec<u8>) {
        let Some(going) = &self.going else { return };
        for &slot in slots(&going.split) {
            match slot {
                Slot::Colour(_) => {
                    let colour = going.engine.colour(slot).unwrap_or_default();
                    colour.iter().for_each(|c| put(out, c.to_bits()));
                }
                _ => put(out, going.engine.value(slot).unwrap_or(0.0).to_bits()),
            }
        }
    }

    /// The ticks that are due on the clocks of the pictures and were not
    /// said yet, as words: the mark of the split, how many ticks, the clock
    /// and the frames of each, then the numbers and colours read there.
    /// Nothing when none is due.
    pub fn asks(&mut self) -> &[u8] {
        self.message.clear();
        if self.owed.is_empty() {
            return &self.message;
        }
        // What the song's lanes move there is worked out here, where the
        // song plays.
        if let Some(going) = &mut self.going {
            let clocks: Vec<u32> = self.owed.iter().map(|(clock, _)| *clock).collect();
            for clock in clocks {
                for at in 0..going.engine.schedule(clock).len() {
                    let (aims, timeline, notes) = (&mut self.aims, &self.timeline, &mut self.notes);
                    let run = |step: &Step, io: &mut oj_core::Io<'_>| {
                        aims.set(step.node, timeline, notes, io)
                    };
                    going.engine.step(clock, at, 0, run);
                }
            }
        }
        let mut out = std::mem::take(&mut self.message);
        put(&mut out, self.going.as_ref().map_or(0, |g| g.split.mark));
        put(&mut out, self.owed.len() as u32);
        for (clock, frames) in std::mem::take(&mut self.owed) {
            put(&mut out, clock);
            put(&mut out, frames as u32);
        }
        self.put_cells(|split| &split.feeds, &mut out);
        self.message = out;
        &self.message
    }

    /// Note a tick of a clock the other engine runs.
    pub(super) fn owe(&mut self, clock: u32, frames: usize) {
        match self.owed.iter_mut().find(|(c, _)| *c == clock) {
            Some((_, owed)) => *owed += frames,
            None => self.owed.push((clock, frames)),
        }
    }

    /// Start the ticks another engine asks for ([`Stage::asks`]). The page
    /// then asks [`Stage::todo`] until nothing is left, and says back
    /// [`Stage::gives`]. False when the two do not hold the same patch.
    pub fn tick(&mut self, asked: &[u8]) -> bool {
        self.stop_block();
        let Some(going) = &mut self.going else {
            return false;
        };
        let mut words = Words(asked);
        if going.split.away.is_empty() || words.next() != Some(going.split.mark) {
            return false;
        }
        let mut due = Vec::new();
        for _ in 0..words.next().unwrap_or(0) {
            let (Some(clock), Some(frames)) = (words.next(), words.next()) else {
                return false;
            };
            due.push((clock, frames as usize));
        }
        let mut cell = [0.0; 4];
        for &slot in &going.split.feeds {
            match words.value(slot, &mut cell) {
                Some(cells) => going.engine.put(slot, &cell[..cells]),
                None => return false,
            }
        }
        // As before a block: a clock that is new runs once for no frames.
        let fresh = match std::mem::replace(&mut going.primed, true) {
            true => std::mem::take(&mut self.unprimed),
            false => going.beat.clocks(),
        };
        self.unprimed.clear();
        let fresh = fresh.into_iter().map(|clock| (clock, 0));
        let ours = |(clock, _): &(u32, usize)| *clock != AUDIO && going.split.is_away(*clock);
        self.clocks = fresh.chain(due).filter(ours).collect();
        self.audio_done = false;
        true
    }

    /// What the ticks gave, for the engine that asked: words, and the bytes
    /// of the blobs it is given whole after them.
    pub fn gives(&mut self) -> &[u8] {
        let mut out = std::mem::take(&mut self.message);
        out.clear();
        put(&mut out, self.going.as_ref().map_or(0, |g| g.split.mark));
        self.put_cells(|split| &split.backs, &mut out);
        if let Some(going) = &mut self.going {
            let split = &mut going.split;
            for (at, (made, given)) in split.blobs.iter().zip(&mut split.given).enumerate() {
                let Some(blob) = going.engine.blob(made.slot) else {
                    continue;
                };
                if given.as_ref().is_some_and(|was| Blob::ptr_eq(was, blob)) {
                    continue;
                }
                let same = |was: &Blob| match made.whole {
                    true => was == blob,
                    false => was.len() == blob.len() && picture_size(was) == picture_size(blob),
                };
                let said = given.as_ref().is_some_and(same);
                *given = Some(blob.clone());
                if said {
                    continue;
                }
                put(&mut out, at as u32);
                match (made.whole, picture_size(blob)) {
                    (true, _) => {
                        put(&mut out, WHOLE);
                        put(&mut out, blob.len() as u32);
                        out.extend_from_slice(blob);
                    }
                    (false, Some((width, height))) => {
                        [PICTURE, width, height]
                            .iter()
                            .for_each(|w| put(&mut out, *w));
                    }
                    (false, None) => [BYTES, blob.len() as u32]
                        .iter()
                        .for_each(|w| put(&mut out, *w)),
                }
            }
        }
        self.message = out;
        &self.message
    }

    /// Take what the other engine gave ([`Stage::gives`]). An answer about a
    /// patch that is no longer this one is let go: the next one is not.
    pub fn take(&mut self, given: &[u8]) {
        let Some(going) = &mut self.going else { return };
        let mut words = Words(given);
        if words.next() != Some(going.split.mark) || going.split.away.is_empty() {
            return;
        }
        let mut cell = [0.0; 4];
        for &slot in &going.split.backs {
            let Some(cells) = words.value(slot, &mut cell) else {
                return;
            };
            going.engine.put(slot, &cell[..cells]);
        }
        while let Some(at) = words.next() {
            let Some(made) = going.split.blobs.get(at as usize) else {
                return;
            };
            let (Some(what), Some(a)) = (words.next(), words.next()) else {
                return;
            };
            let node = &going.engine.program().nodes[made.node as usize];
            match what {
                WHOLE => {
                    let Some((bytes, rest)) = words.0.split_at_checked(a as usize) else {
                        return;
                    };
                    words.0 = rest;
                    going.engine.put_blob(made.slot, Blob::from(bytes));
                }
                PICTURE => {
                    let size = format!("picture {a}x{}", words.next().unwrap_or(0));
                    self.sizes.insert(output(node, made.out), size);
                }
                _ => {
                    let size = format!("bytes {a} bytes");
                    self.sizes.insert(output(node, made.out), size);
                }
            }
        }
    }

    /// Whether the patch that runs has pictures for another engine to make.
    pub fn parts(&self) -> bool {
        self.half == Half::Sound
            && self
                .going
                .as_ref()
                .is_some_and(|g| !g.split.away.is_empty())
    }

    /// Whether the other engine runs this node.
    pub(super) fn is_elsewhere(&self, node: u32) -> bool {
        self.going.as_ref().is_some_and(|going| {
            let clock = going.engine.program().clocks.get(node as usize);
            clock.is_some_and(|clock| !going.split.runs(self.half, *clock))
        })
    }

    /// The bytes under this hash are for the other engine alone: they are
    /// not kept here, and not asked for again. False when a node here reads
    /// them, or none is known to.
    pub fn leave(&mut self, hash: [u8; 32]) -> bool {
        let going = self.going.as_ref();
        let left = going.is_some_and(|going| !going.split.needs(self.half, &hash));
        if left {
            self.elsewhere.insert(hash);
        }
        left
    }

    /// What to call a node the other engine runs.
    pub(super) fn plan_half(&self, split: &Split, clock: u32) -> Option<Target> {
        (!split.runs(self.half, clock)).then_some(Target::Silent)
    }

    /// The sizes of what the other engine holds, for the nodes that stay.
    pub(super) fn keep_sizes(&mut self, stays: impl Fn(&str) -> bool) {
        self.sizes
            .retain(|of, _| of.split_once(' ').is_some_and(|(_, node)| stays(node)));
        self.owed.clear();
    }
}

/// The size of each blob the other engine holds, by node and output.
pub(super) type Sizes = BTreeMap<String, String>;

/// The name `Sizes` has for an output of a node.
pub(super) fn output(node: &str, out: usize) -> String {
    format!("{out} {node}")
}
