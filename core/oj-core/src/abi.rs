//! How a node's inputs and outputs lie in the memory of its kind's module.
//!
//! A kind is a WebAssembly module that imports nothing. Whoever runs it owns
//! a part of its memory: a table of port addresses, then one buffer per
//! port, then the node states, then the texts, pictures and other bytes of
//! the current run. A stream port's buffer holds a block of samples per
//! channel, a number port's holds one number, a colour port's holds four, an
//! event port's holds a count followed by the events, and a port for bytes
//! holds their address and length.
//!
//! The `oj` host and a page in a browser both run kinds, and both lay a run
//! out with what is here, so a kind behaves the same in either. Every
//! function takes `data`, a part of the kind's memory, and `base`, the
//! address of its first byte: the host passes the whole memory, and a page
//! passes a copy of the part it sends over.

use crate::compile::{Failed, Slot, Step};
use crate::exec::{Blob, Event, Io, EVENTS_PER_BLOCK};
use crate::kind::{Flow, KindSpec};
use alloc::borrow::Cow;
use alloc::string::{String, ToString};
use alloc::sync::Arc;
use alloc::vec::Vec;
use core::ops::Range;

/// Bytes of one page of a module's memory.
pub const PAGE: usize = 65536;
/// Which interface between host and kind this is. It goes up when a module
/// built before would no longer be laid out or called the way it expects.
pub const VERSION: u32 = 1;
/// An event port's buffer starts with its count, padded so events are aligned.
pub const EVENT_HEAD: usize = 16;
/// Bytes of one event in a kind's memory: the frame and three words.
pub const EVENT_BYTES: usize = 16;
/// Bytes of a blob port's buffer: the address and the length of the blob.
pub const BLOB_HEAD: usize = 16;
/// The largest text, picture or untyped byte string one output may publish.
pub const MAX_BLOB: usize = 1 << 28;
/// Local files and typed values can carry larger data. This does not
/// change a kind's memory allowance or the limits on media and transfers.
pub const MAX_FILE: usize = 1 << 30;

/// The most bytes one output of this type may publish.
fn blob_limit(ty: &str) -> usize {
    if ty.contains('.') {
        MAX_FILE
    } else {
        MAX_BLOB
    }
}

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

fn word(data: &[u8], at: usize) -> u32 {
    let b = &data[at..at + 4];
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

fn number(bytes: &[u8]) -> f32 {
    let v = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// What was found when the outputs of a run were read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Read {
    /// An output was left out because it did not fit after all.
    pub outside: bool,
    /// A channel of sound had no number in it at all. A filter or an echo
    /// that took one bad number into its state sounds like this for ever.
    pub lost: bool,
}

/// Where the ports of one kind lie in its module's memory.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    /// Address of the table: one address per port, then the address where
    /// the blobs of the current run end, then how many channels each port
    /// has in this run.
    pub table: usize,
    /// Address of each port's buffer, inputs first.
    pub ports: Vec<usize>,
    /// For each port, inputs first: whether its events carry a number.
    pub triggers: Vec<bool>,
    /// For each port, inputs first: its type.
    pub types: Vec<String>,
    /// Whether a port carries a blob, so each run lays blobs out in memory.
    pub has_blobs: bool,
    /// Whether an output carries a blob. Such a kind makes its blobs after
    /// the shelf, so its shelf holds the blobs of one run only: blobs kept
    /// for other nodes would take the room its outputs need.
    pub publishes_blobs: bool,
    /// The first address after the port buffers, where node states start.
    pub end: usize,
}

impl Layout {
    /// The layout of `spec` with its table at `table`, which is where the
    /// memory the module brought with it ends, for blocks of up to
    /// `max_block` frames.
    pub fn new(spec: &KindSpec, table: usize, max_block: usize) -> Layout {
        let ports_of = || spec.ins.iter().chain(&spec.outs);
        let count = ports_of().count();
        // Sizes are added without wrapping: a kind that asks for more than
        // can be addressed gets a layout that ends at the last address,
        // which fits in no memory.
        let head = count.saturating_mul(8).saturating_add(4 + 15) / 16 * 16;
        let mut next = table.saturating_add(head);
        let mut ports = Vec::with_capacity(count);
        for p in ports_of() {
            // A stream port has room for the most channels it may carry.
            let counts = p.formats.iter().filter_map(|f| f.parse::<usize>().ok());
            let channels = counts.max().unwrap_or(1);
            ports.push(next);
            let size = match (p.flow, p.ty.as_str()) {
                (Flow::Stream, _) => max_block.saturating_mul(4).saturating_mul(channels),
                (Flow::Value, "colour") => 16,
                (Flow::Value, "number") => 4,
                (Flow::Value, _) => BLOB_HEAD,
                (Flow::Event, _) => EVENT_HEAD + EVENTS_PER_BLOCK * EVENT_BYTES,
            };
            next = next.saturating_add(size.saturating_add(15) / 16 * 16);
        }
        Layout {
            table,
            ports,
            triggers: ports_of()
                .map(|p| p.flow == Flow::Event && p.ty == "trigger")
                .collect(),
            types: ports_of().map(|p| p.ty.to_string()).collect(),
            has_blobs: spec.has_blobs(),
            publishes_blobs: spec.outs.iter().any(|p| p.is_blob()),
            end: next,
        }
    }

    /// Write the address of every port into the table. Done once, after the
    /// memory has grown to hold [`Layout::end`].
    pub fn write_table(&self, data: &mut [u8], base: usize) {
        for (port, at) in self.ports.iter().enumerate() {
            data[self.table - base + port * 4..][..4].copy_from_slice(&(*at as u32).to_le_bytes());
        }
    }

    /// Lay out the inputs of one run of a node, the address where its blobs
    /// end and the channels of each port.
    ///
    /// The input blobs lie where [`Shelf::place`] put them; one that is not
    /// all there yet is empty for the kind. They are not written here:
    /// [`Placed::copy_into`] does it, or the host's own way.
    pub fn write_inputs(
        &self,
        step: &Step,
        io: &Io<'_>,
        data: &mut [u8],
        base: usize,
        placed: &Placed,
    ) {
        let mut places = placed.at.iter();
        for (port, input) in step.ins.iter().enumerate() {
            let at = self.ports[port] - base;
            match input.slot {
                Slot::Stream(_) => {
                    // Channels lie one after another, each `frames` long.
                    let frames = io.frames;
                    if io.is_stream_silent(input) {
                        data[at..at + input.channels as usize * frames * 4].fill(0);
                    } else {
                        for channel in 0..input.channels as usize {
                            let src = io.channel(input, channel);
                            let n = src.len().min(frames);
                            let start = at + channel * frames * 4;
                            let dst = data[start..start + n * 4].as_chunks_mut::<4>().0;
                            for (bytes, &sample) in dst.iter_mut().zip(&src[..n]) {
                                *bytes = sample.to_le_bytes();
                            }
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
                    let (place, len) = places.next().copied().unwrap_or((placed.end, 0));
                    data[at..at + 4].copy_from_slice(&(place as u32).to_le_bytes());
                    data[at + 4..at + 8].copy_from_slice(&(len as u32).to_le_bytes());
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
        let arena_word = self.table - base + (step.ins.len() + step.outs.len()) * 4;
        data[arena_word..arena_word + 4].copy_from_slice(&(placed.end as u32).to_le_bytes());
        let counts = step.ins.iter().map(|input| input.channels);
        for (port, count) in counts.chain(step.channels.iter().copied()).enumerate() {
            let at = arena_word + 4 + port * 4;
            data[at..at + 4].copy_from_slice(&(count as u32).to_le_bytes());
        }
    }

    /// The parts of the ports that [`Layout::write_inputs`] and
    /// [`Layout::clear_outputs`] wrote for one run: address and length, for
    /// a host that keeps a copy of the ports and has to bring them to the
    /// kind. The room for channels and events that this run does not have,
    /// and for the samples the kind will write, is left out.
    pub fn for_written(&self, step: &Step, io: &Io<'_>, each: &mut dyn FnMut(usize, usize)) {
        let count = step.ins.len() + step.outs.len();
        let mut parts = Parts::new(self.table, count * 8 + 4, each);
        for (port, input) in step.ins.iter().enumerate() {
            let events = io.events(input).len();
            let channels = input.channels as usize;
            parts.add(self.ports[port], used(&input.slot, io, channels, events));
        }
        for (port, slot) in step.outs.iter().enumerate() {
            parts.add(self.ports[step.ins.len() + port], used(slot, io, 0, 0));
        }
        parts.end();
    }

    /// The parts of the ports a kind may have written in one run, which
    /// [`Layout::read_outputs`] reads: address and length.
    pub fn for_outputs(&self, step: &Step, io: &Io<'_>, each: &mut dyn FnMut(usize, usize)) {
        let mut parts = Parts::new(self.table, 0, each);
        for (port, slot) in step.outs.iter().enumerate() {
            let channels = step.channels[port] as usize;
            let len = used(slot, io, channels, EVENTS_PER_BLOCK);
            parts.add(self.ports[step.ins.len() + port], len);
        }
        parts.end();
    }

    /// Make the outputs of one run of a node ready. An event output starts
    /// every block empty, and a text output starts unwritten. The nodes of a
    /// kind share the place their numbers are written to, so each finds its
    /// own there: what it last put out, or nothing if it is a job, which
    /// starts clean (`fresh`).
    pub fn clear_outputs(
        &self,
        step: &Step,
        io: &Io<'_>,
        data: &mut [u8],
        base: usize,
        fresh: bool,
    ) {
        for (port, slot) in step.outs.iter().enumerate() {
            let at = self.ports[step.ins.len() + port] - base;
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
    }

    /// Address, length and limit of every blob the run published, in output
    /// order. A page checks the limit before allocating space for the bytes.
    pub fn published(&self, step: &Step, data: &[u8], base: usize) -> Vec<(usize, usize, usize)> {
        let first_out = step.ins.len();
        let outs = step.outs.iter().enumerate();
        outs.filter(|(_, slot)| matches!(slot, Slot::Blob(_)))
            .map(|(port, _)| {
                let at = self.ports[first_out + port] - base;
                (
                    word(data, at) as usize,
                    word(data, at + 4) as usize,
                    blob_limit(&self.types[first_out + port]),
                )
            })
            .filter(|(start, _, _)| *start != 0)
            .collect()
    }

    /// Whether everything the run published is there and is what its port
    /// says. `bytes` gives the bytes at an address of the kind's memory, or
    /// nothing when they are not all inside it. Nothing of a call is
    /// published unless all of it fits: an output that holds its value on
    /// failure holds the last good one.
    pub fn fits<'a>(
        &self,
        step: &Step,
        data: &[u8],
        base: usize,
        bytes: &dyn Fn(usize, usize) -> Option<&'a [u8]>,
    ) -> bool {
        let first_out = step.ins.len();
        step.outs.iter().enumerate().all(|(port, slot)| {
            let at = self.ports[first_out + port] - base;
            if !matches!(slot, Slot::Blob(_)) || word(data, at) == 0 {
                return true;
            }
            let (start, len) = (word(data, at) as usize, word(data, at + 4) as usize);
            let ty = self.types[first_out + port].as_str();
            match bytes(start, len).filter(|_| len <= blob_limit(ty)) {
                Some(found) if ty == "picture" => picture_size(found).is_some(),
                found => found.is_some(),
            }
        })
    }

    /// Publish what a run wrote, each number checked before anything else
    /// sees it. Call it only when [`Layout::fits`].
    pub fn read_outputs<'a>(
        &self,
        step: &Step,
        io: &mut Io<'_>,
        data: &[u8],
        base: usize,
        fresh: bool,
        bytes: &dyn Fn(usize, usize) -> Option<&'a [u8]>,
    ) -> Read {
        let mut outside = false;
        let mut lost = false;
        let first_out = step.ins.len();
        for (port, slot) in step.outs.iter().enumerate() {
            let at = self.ports[first_out + port] - base;
            match slot {
                Slot::Stream(b) => {
                    let frames = io.frames;
                    for channel in 0..step.channels[port] as usize {
                        let start = at + channel * frames * 4;
                        let raw = &data[start..start + frames * 4];
                        if *b != crate::SILENCE && frames > 0 && raw.iter().all(|&byte| byte == 0) {
                            io.silence_channel_out(step, port, channel);
                            continue;
                        }
                        let out = io.channel_out(step, port, channel);
                        let n = out.len().min(frames);
                        let src = raw[..n * 4].as_chunks::<4>().0;
                        let mut numbers = frames == 0;
                        for (sample, bytes) in out[..n].iter_mut().zip(src) {
                            let made = f32::from_le_bytes(*bytes);
                            let ok = made.is_finite();
                            numbers |= ok;
                            *sample = if ok { made } else { 0.0 };
                        }
                        lost |= !numbers;
                    }
                }
                Slot::Value(_) => io.set_value(*slot, number(&data[at..at + 4])),
                Slot::Colour(_) => {
                    let parts = data[at..at + 16].as_chunks::<4>().0;
                    let part = |i: usize| number(&parts[i]);
                    io.set_colour(*slot, [part(0), part(1), part(2), part(3)]);
                }
                Slot::Blob(_) => {
                    let (start, len) = (word(data, at) as usize, word(data, at + 4) as usize);
                    if start == 0 {
                        // Not written: the output keeps its text, but a job
                        // made nothing.
                        if fresh {
                            io.set_blob(*slot, Blob::from(&[][..]));
                        }
                        continue;
                    }
                    let ty = self.types[first_out + port].as_str();
                    let Some(found) = bytes(start, len).filter(|_| len <= blob_limit(ty)) else {
                        outside = true;
                        continue;
                    };
                    // What a kind produces is checked like its numbers: a text
                    // is repaired, and a picture must be as large as it says.
                    let checked = match ty {
                        "text" => String::from_utf8_lossy(found),
                        "picture" if picture_size(found).is_none() => {
                            outside = true;
                            continue;
                        }
                        _ => Cow::Borrowed(""),
                    };
                    let found = match &checked {
                        Cow::Borrowed("") => found,
                        text => text.as_bytes(),
                    };
                    // The same bytes again keep the blob readers already hold.
                    if **io.blob_out(*slot) != *found {
                        io.set_blob(*slot, Blob::from(found));
                    }
                }
                Slot::Event(_) => {
                    // The count is the kind's word, so it is capped, and the
                    // engine puts the events in frame order inside the block.
                    let count = (word(data, at) as usize).min(EVENTS_PER_BLOCK);
                    let trigger = self.triggers[first_out + port];
                    for n in 0..count {
                        let e = at + EVENT_HEAD + n * EVENT_BYTES;
                        // A trigger carries a number, checked like any other.
                        // A note's words are bit fields and pass as they are.
                        let first = match trigger {
                            true if !f32::from_bits(word(data, e + 4)).is_finite() => 0,
                            _ => word(data, e + 4),
                        };
                        io.emit(
                            *slot,
                            Event {
                                frame: word(data, e),
                                data: [first, word(data, e + 8), word(data, e + 12)],
                            },
                        );
                    }
                }
            }
        }
        Read { outside, lost }
    }
}

/// The bytes one run uses of a port that carries so many channels or events.
fn used(slot: &Slot, io: &Io<'_>, channels: usize, events: usize) -> usize {
    match slot {
        Slot::Stream(_) => channels * io.frames * 4,
        Slot::Value(_) => 4,
        Slot::Colour(_) => 16,
        Slot::Blob(_) => 8,
        Slot::Event(_) => EVENT_HEAD + events * EVENT_BYTES,
    }
}

/// Parts of a memory in the order of their addresses, given out with those
/// that lie close together as one: a second copy costs more than a few
/// hundred bytes that need not have come along.
struct Parts<'a> {
    from: usize,
    to: usize,
    each: &'a mut dyn FnMut(usize, usize),
}

impl<'a> Parts<'a> {
    const GAP: usize = 256;

    fn new(from: usize, len: usize, each: &'a mut dyn FnMut(usize, usize)) -> Parts<'a> {
        Parts {
            from,
            to: from + len,
            each,
        }
    }

    fn add(&mut self, at: usize, len: usize) {
        if len == 0 {
            return;
        }
        if self.to == self.from || at > self.to + Self::GAP {
            self.end();
            self.from = at;
        }
        self.to = at + len;
    }

    fn end(&mut self) {
        if self.to > self.from {
            (self.each)(self.from, self.to - self.from);
        }
        self.from = self.to;
    }
}

/// The input blobs a kind's memory holds between runs, after the last node
/// state. A blob that is there already is not copied again, so nodes of one
/// kind that read different blobs (two samples, two pictures) do not copy
/// them on every run. A blob that nothing outside the shelf holds any more
/// gives its place to the next one that needs it.
///
/// A kind reads its input blobs and does not write them: they are held for
/// the next node of its kind that reads the same bytes. A host empties the
/// shelf when a run fails, since a kind that failed may have written over
/// them.
///
/// Where the sound waits, a large blob comes in pieces, one a run, and is
/// empty for the kind until it is all there: a song dropped in while others
/// play costs no block more than a piece.
#[derive(Debug, Clone, Default)]
pub struct Shelf {
    /// Where the shelf starts: the first address after the node states.
    start: usize,
    /// Each blob, in the order of their addresses.
    held: Vec<Held>,
    /// The kind has no room to keep any free for more node states.
    tight: bool,
}

/// A blob on the shelf.
#[derive(Debug, Clone)]
struct Held {
    blob: Blob,
    at: usize,
    /// How many of its bytes are copied.
    there: usize,
    /// It was all there before the shelf was emptied: something may be
    /// playing it, so it is not left empty again.
    whole: bool,
}

impl Held {
    fn new(blob: &Blob, at: usize) -> Held {
        Held {
            blob: blob.clone(),
            at,
            there: 0,
            whole: false,
        }
    }

    fn end(&self) -> usize {
        self.at + self.blob.len().next_multiple_of(16)
    }
}

/// A blob up to this large is copied in one run, whoever waits.
const AT_ONCE: usize = 64 << 10;

/// How much of a larger one is copied in a run that the sound waits for.
pub const PIECE: usize = 64 << 10;

/// How many more nodes of a kind find room below its shelf ([`Shelf::place`]).
pub const MORE_NODES: usize = 16;

/// Where the input blobs of one run lie, from [`Shelf::place`].
#[derive(Debug, Clone, Default)]
pub struct Placed {
    /// The address and length of each blob input of the run, in the order of
    /// its inputs. The length is 0 while the blob is not all there.
    pub at: Vec<(usize, usize)>,
    /// What to copy in before the run: the address, the blob, and which of
    /// its bytes go there.
    pub copy: Vec<(usize, Blob, Range<usize>)>,
    /// The first address after the shelf: the kind makes its own blobs from
    /// here.
    pub end: usize,
}

impl Placed {
    /// Write the blobs the run needs that are not there from an earlier one
    /// into the kind's memory.
    pub fn copy_into(&self, memory: &mut [u8]) {
        for (at, blob, part) in &self.copy {
            memory[*at..*at + part.len()].copy_from_slice(&blob[part.clone()]);
        }
    }
}

/// Whether the node of `step` can wait for a large blob that is new, where the
/// sound waits: not when a note came for it. That note would start nothing and
/// be lost, so it gets the whole blob at once.
pub fn can_wait(step: &Step, io: &Io<'_>) -> bool {
    step.ins.iter().all(|input| io.events(input).is_empty())
}

impl Shelf {
    /// Forget what the shelf holds: the memory may have been written over.
    pub fn clear(&mut self) {
        self.held.clear();
        self.start = 0;
    }

    /// The first address after everything on the shelf.
    fn end(&self) -> usize {
        self.held.last().map_or(self.start, Held::end)
    }

    /// Find a place for each of `blobs`, the blob inputs of one run, on a
    /// shelf after the node states, which end at `states`, and write them
    /// into `placed`. It starts `spare` bytes further up, so that nodes put in
    /// later have their states below it: were they to move the shelf, every
    /// blob on it would be copied again in one block, and an instrument has
    /// megabytes. Blobs
    /// that are there keep their place. When the shelf would end past
    /// `room`, it is emptied and holds this run's blobs alone. False when
    /// even those end past `room`. A run whose blobs are all there makes no
    /// new memory, so a kind on the audio clock may read blobs. With
    /// `hurry`, a large blob that is new comes in pieces.
    pub fn place<'a>(
        &mut self,
        states: usize,
        spare: usize,
        blobs: impl Iterator<Item = &'a Blob> + Clone,
        room: usize,
        hurry: bool,
        placed: &mut Placed,
    ) -> bool {
        let start = match self.tight {
            true => states,
            false if self.start >= states => self.start,
            false => match spare.min(room / 16) {
                0 => states,
                spare => (states + spare).next_multiple_of(16),
            },
        };
        // What the run before copied is let go first, so that it does not
        // count as read.
        placed.at.clear();
        placed.copy.clear();
        let used = |blob: &Blob| blobs.clone().any(|b| Blob::ptr_eq(b, blob));
        // Only the shelf holds it: no input reads it any more.
        self.held
            .retain(|held| Arc::strong_count(&held.blob) > 1 || used(&held.blob));
        if start != self.start {
            // The states grew: everything moves up, in the same order.
            self.start = start;
            let mut at = start;
            for held in &mut self.held {
                held.whole |= held.there == held.blob.len();
                (held.at, held.there) = (at, 0);
                at = held.end();
            }
        }
        for blob in blobs.clone() {
            if self.held.iter().any(|h| Blob::ptr_eq(&h.blob, blob)) {
                continue;
            }
            let size = blob.len().next_multiple_of(16);
            // The first gap it fits in, or the end.
            let mut at = self.start;
            let mut index = 0;
            for held in &self.held {
                if held.at >= at + size {
                    break;
                }
                at = held.end();
                index += 1;
            }
            self.held.insert(index, Held::new(blob, at));
        }
        if self.end() > room && start > states {
            self.tight = true;
            return self.place(states, 0, blobs, room, hurry, placed);
        }
        if self.end() > room {
            // This run's alone, with what is there of each.
            let had = core::mem::take(&mut self.held);
            let mut at = start;
            for blob in blobs.clone() {
                if self.held.iter().any(|h| Blob::ptr_eq(&h.blob, blob)) {
                    continue;
                }
                let mut held = Held::new(blob, at);
                let was = had.iter().find(|h| Blob::ptr_eq(&h.blob, blob));
                held.whole = was.is_some_and(|h| h.whole || h.there == blob.len());
                at = held.end();
                self.held.push(held);
            }
            if at > room {
                self.clear();
                return false;
            }
        }
        let mut piece = PIECE;
        for blob in blobs {
            let Some(held) = self.held.iter_mut().find(|h| Blob::ptr_eq(&h.blob, blob)) else {
                continue;
            };
            let left = blob.len() - held.there;
            if left > 0 {
                let slowly = hurry && !held.whole && blob.len() > AT_ONCE;
                let now = if slowly { left.min(piece) } else { left };
                if slowly {
                    piece -= now;
                }
                if now > 0 {
                    let part = held.there..held.there + now;
                    placed.copy.push((held.at + part.start, blob.clone(), part));
                    held.there += now;
                }
            }
            let all = held.there == blob.len();
            placed.at.push((held.at, if all { blob.len() } else { 0 }));
        }
        placed.end = self.end();
        true
    }

    /// Put `blobs` on the shelf ahead of the audio thread, copying at most
    /// `max_bytes` in this call. Returns `(fits, all_copied, copied_bytes)`.
    pub fn stage<'a>(
        &mut self,
        states: usize,
        spare: usize,
        blobs: impl Iterator<Item = &'a Blob> + Clone,
        room: usize,
        max_bytes: usize,
        placed: &mut Placed,
    ) -> (bool, bool, usize) {
        let start = match self.tight {
            true => states,
            false if self.start >= states => self.start,
            false => match spare.min(room / 16) {
                0 => states,
                spare => (states + spare).next_multiple_of(16),
            },
        };
        placed.at.clear();
        placed.copy.clear();
        let used = |blob: &Blob| blobs.clone().any(|b| Blob::ptr_eq(b, blob));
        self.held
            .retain(|held| Arc::strong_count(&held.blob) > 1 || used(&held.blob));
        if start != self.start {
            self.start = start;
            let mut at = start;
            for held in &mut self.held {
                held.whole |= held.there == held.blob.len();
                (held.at, held.there) = (at, 0);
                at = held.end();
            }
        }
        for blob in blobs.clone() {
            if self.held.iter().any(|h| Blob::ptr_eq(&h.blob, blob)) {
                continue;
            }
            let size = blob.len().next_multiple_of(16);
            let mut at = self.start;
            let mut index = 0;
            for held in &self.held {
                if held.at >= at + size {
                    break;
                }
                at = held.end();
                index += 1;
            }
            self.held.insert(index, Held::new(blob, at));
        }
        if self.end() > room && start > states {
            self.tight = true;
            return self.stage(states, 0, blobs, room, max_bytes, placed);
        }
        if self.end() > room {
            return (false, true, 0);
        }
        let mut budget = max_bytes;
        let mut copied = 0;
        let mut all_done = true;
        for blob in blobs {
            let Some(held) = self.held.iter_mut().find(|h| Blob::ptr_eq(&h.blob, blob)) else {
                continue;
            };
            let left = blob.len() - held.there;
            if left > 0 {
                let now = left.min(budget);
                budget -= now;
                copied += now;
                if now > 0 {
                    let part = held.there..held.there + now;
                    placed.copy.push((held.at + part.start, blob.clone(), part));
                    held.there += now;
                }
            }
            let all = held.there == blob.len();
            all_done &= all;
            placed.at.push((held.at, if all { blob.len() } else { 0 }));
        }
        placed.end = self.end();
        (true, all_done, copied)
    }
}

/// What a failed node gives on every block: each output does what its kind
/// said it does on failure.
pub fn silence(step: &Step, io: &mut Io<'_>) {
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
    use crate::parse_kind;
    use alloc::vec;

    #[test]
    fn a_node_put_in_later_moves_no_blob_while_there_is_room() {
        let mut shelf = Shelf::default();
        let mut placed = Placed::default();
        let song = Blob::from(vec![1u8; 4000]);
        let room = 16_000;
        let mut place = |states: usize, spare: usize| {
            assert!(shelf.place(states, spare, [&song].into_iter(), room, false, &mut placed));
            (placed.at[0].0, placed.copy.len())
        };
        assert_eq!(place(100, 500), (608, 1));
        // The states of nodes put in later end below it.
        assert_eq!(place(400, 500), (608, 0));
        assert_eq!(place(608, 500), (608, 0));
        // One more, and it moves on, with room for the next.
        assert_eq!(place(609, 500), (1120, 1));
        // Little of the room is kept free, and none where all is needed.
        assert_eq!(place(1200, 9000), (2208, 1));
        assert_eq!(place(11_500, 9000), (11_500, 1));
        assert_eq!(place(11_600, 9000), (11_600, 1));
    }

    #[test]
    fn a_shelf_keeps_blobs_that_are_read_and_lets_go_of_the_others() {
        let mut shelf = Shelf::default();
        let mut placed = Placed::default();
        let (a, b) = (Blob::from(&[1u8; 20][..]), Blob::from(&[2u8; 40][..]));
        let mut place = |shelf: &mut Shelf, start, blobs: &[&Blob], room| {
            let fits = shelf.place(start, 0, blobs.iter().copied(), room, false, &mut placed);
            let at: Vec<usize> = placed.at.iter().map(|(at, _)| *at).collect();
            fits.then_some((at, placed.copy.len(), placed.end))
        };
        assert_eq!(
            place(&mut shelf, 1000, &[&a], 10_000),
            Some((vec![1000], 1, 1032))
        );
        // Another node reads another blob: the first stays where it is.
        assert_eq!(
            place(&mut shelf, 1000, &[&b], 10_000),
            Some((vec![1032], 1, 1080))
        );
        assert_eq!(
            place(&mut shelf, 1000, &[&a], 10_000),
            Some((vec![1000], 0, 1080))
        );
        // Once nothing else holds the first, its place goes to the next.
        drop(a);
        let c = Blob::from(&[3u8; 16][..]);
        assert_eq!(
            place(&mut shelf, 1000, &[&c], 10_000),
            Some((vec![1000], 1, 1080))
        );
        // A shelf that would grow past the room holds this run's alone.
        let big = Blob::from(&[4u8; 100][..]);
        let crowded = place(&mut shelf, 1000, &[&big, &b], 1170);
        assert_eq!(crowded, Some((vec![1000, 1112], 2, 1160)));
        assert_eq!(place(&mut shelf, 1000, &[&big, &b], 1100), None);
        // States that grow move the shelf: everything is copied again.
        assert_eq!(
            place(&mut shelf, 2000, &[&b], 10_000),
            Some((vec![2000], 1, 2048))
        );
    }

    #[test]
    fn a_large_blob_comes_in_pieces_where_the_sound_waits() {
        let mut shelf = Shelf::default();
        let mut placed = Placed::default();
        let small = Blob::from(&[1u8; 40][..]);
        let song = Blob::from(vec![2u8; AT_ONCE + 10]);
        let room = 1 << 30;
        let runs = (AT_ONCE + 10).div_ceil(PIECE);
        let mut copied = 0;
        for run in 1..=runs {
            assert!(shelf.place(0, 0, [&small, &song].into_iter(), room, true, &mut placed));
            // The small one is there from the first run on.
            assert_eq!(placed.at[0], (0, 40));
            let song_now = placed.copy.iter().find(|(_, b, _)| Blob::ptr_eq(b, &song));
            let (at, _, part) = song_now.unwrap();
            assert_eq!((*at, part.start), (48 + copied, copied));
            assert!(part.len() <= PIECE);
            copied = part.end;
            let there = if run == runs { song.len() } else { 0 };
            assert_eq!(placed.at[1], (48, there));
        }
        assert_eq!(copied, song.len());
        assert!(shelf.place(0, 0, [&small, &song].into_iter(), room, true, &mut placed));
        assert!(placed.copy.is_empty());
        // What plays does not fall silent when it has to move.
        assert!(shelf.place(64, 0, [&song].into_iter(), room, true, &mut placed));
        assert_eq!(placed.at, [(64 + 48, song.len())]);
        assert_eq!(placed.copy.len(), 1);
        // A render waits for all of it.
        let mut shelf = Shelf::default();
        assert!(shelf.place(0, 0, [&song].into_iter(), room, false, &mut placed));
        assert_eq!(placed.at, [(0, song.len())]);
    }

    #[test]
    fn parts_that_lie_close_are_one_and_empty_ones_are_none() {
        let mut said = Vec::new();
        let mut each = |at, len| said.push((at, len));
        let mut parts = Parts::new(100, 20, &mut each);
        parts.add(128, 0);
        parts.add(128, 512);
        parts.add(128 + 512 + Parts::GAP, 4);
        parts.add(2000, 16);
        parts.end();
        assert_eq!(said, [(100, 28 + 512 + Parts::GAP + 4), (2000, 16)]);
        said.clear();
        let mut each = |at, len| said.push((at, len));
        let mut parts = Parts::new(100, 0, &mut each);
        parts.add(5000, 8);
        parts.end();
        assert_eq!(said, [(5000, 8)]);
    }

    #[test]
    fn a_layout_larger_than_can_be_addressed_ends_at_the_last_address() {
        let small =
            parse_kind("kind t.small\nin audio stream formats=1,2\nout audio stream").unwrap();
        let layout = Layout::new(&small, 65536, 128);
        assert_eq!(layout.ports, [65536 + 32, 65536 + 32 + 1024]);
        assert_eq!(layout.end, 65536 + 32 + 1024 + 512);
        // Sizes that do not fit in an address do not wrap to a small one.
        let far = Layout::new(&small, usize::MAX - 100, 128);
        assert_eq!(far.end, usize::MAX);
    }
}
