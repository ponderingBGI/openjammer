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

use crate::kinds::Library;
use oj_core::{Blob, Event, Flow, Io, KindSpec, Program, Runner, Slot, Step, EVENTS_PER_BLOCK};
use std::collections::HashMap;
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
const MAX_BLOB: usize = 1 << 28;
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
    /// For each port, inputs first: its type when it carries a blob.
    types: Vec<String>,
    /// The input blobs the last run left in memory, and where they start.
    /// A run that reads the same ones does not copy them again.
    laid: Vec<Blob>,
    laid_at: usize,
    state_bytes: usize,
    next_state: usize,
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
    /// A node whose kind trapped. It outputs silence from then on.
    Faulted,
}

#[derive(Clone, Copy)]
struct Plan {
    target: Target,
    state: usize,
}

/// The sandbox: a [`Runner`] for the core's engine.
pub struct Sandbox {
    engine: Engine,
    store: Store<()>,
    max_block: usize,
    loaded: Vec<Loaded>,
    by_kind: HashMap<String, usize>,
    states: HashMap<String, (usize, usize)>,
    plan: Vec<Plan>,
    node_ids: Vec<String>,
    /// Everything `audio.out` nodes received, in order.
    pub output: Vec<f32>,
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
        Ok(Sandbox {
            store: Store::new(&engine, ()),
            engine,
            max_block,
            loaded: Vec::new(),
            by_kind: HashMap::new(),
            states: HashMap::new(),
            plan: Vec::new(),
            node_ids: Vec::new(),
            output: Vec::new(),
            first_out: None,
            probed: Vec::new(),
            printed: Vec::new(),
            pictured: Vec::new(),
            faults: Vec::new(),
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
            targets.push(match (&found.dir, self.by_kind.get(id)) {
                (None, _) if id == "ctl.probe" => Target::Probe,
                (None, _) if id == "ctl.print" => Target::Print,
                (None, _) if id == "picture.out" => Target::Picture,
                (None, _) => Target::Out,
                (Some(_), Some(&k)) => Target::Wasm(k),
                (Some(_), None) => {
                    let (wasm, _) = library.wasm(id)?;
                    let loaded = self.load(id, &wasm, &found.spec)?;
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
                state: 0
            };
            program.nodes.len()
        ];
        for step in program.all_steps() {
            let target = targets[step.kind as usize];
            let state = match target {
                Target::Wasm(k) => self.state_for(&program.nodes[step.node as usize], k)?,
                _ => 0,
            };
            self.plan[step.node as usize] = Plan { target, state };
        }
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
        let instance = Instance::new(&mut self.store, &module, &[])
            .map_err(|e| format!("kind '{id}': {e}"))?;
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
        // texts of the current run end.
        let shapes: Vec<(Flow, &str)> = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| (p.flow, p.ty.as_str()))
            .collect();
        let mut next = table + ((shapes.len() + 1) * 4).next_multiple_of(16);
        let triggers = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| p.flow == Flow::Event && p.ty == "trigger")
            .collect();
        let mut ports = Vec::with_capacity(shapes.len());
        for shape in &shapes {
            ports.push(next);
            next += match shape {
                (Flow::Stream, _) => self.max_block * 4,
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
            .map_err(|e| format!("kind '{id}': {e}"))?;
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
            laid: Vec::new(),
            laid_at: 0,
            state_bytes,
            next_state: next,
        })
    }

    /// The address of a node's state, allocating zeroed memory the first time.
    fn state_for(&mut self, node: &str, kind: usize) -> Result<usize, String> {
        if let Some(&(k, at)) = self.states.get(node) {
            if k == kind {
                return Ok(at);
            }
        }
        let loaded = &mut self.loaded[kind];
        let at = loaded.next_state.next_multiple_of(16);
        let end = at + loaded.state_bytes;
        let have = loaded.memory.data_size(&self.store);
        if end > have {
            let pages = (end - have).div_ceil(PAGE) as u64;
            loaded
                .memory
                .grow(&mut self.store, pages)
                .map_err(|e| format!("out of memory for node '{node}': {e}"))?;
        }
        // Every node starts with a zeroed state. The memory past the last
        // state may have held the texts of an earlier run.
        loaded.memory.data_mut(&mut self.store)[at..end].fill(0);
        loaded.next_state = end;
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
                let block = io.stream(input);
                if self.first_out == Some(step.node) {
                    self.output.extend_from_slice(block);
                } else {
                    // A patch with several outputs hears their sum.
                    let start = self.output.len() - block.len();
                    for (sum, sample) in self.output[start..].iter_mut().zip(block) {
                        *sum += sample;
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
            Target::Faulted => return silence(step, io),
        };
        let loaded = &mut self.loaded[k];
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
                        return self.fault(step, io, "it was given more than its memory holds");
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
                    for (bytes, sample) in data[at..]
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(io.stream(input))
                    {
                        *bytes = sample.to_le_bytes();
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
        // starts unwritten.
        for (port, slot) in step.outs.iter().enumerate() {
            let at = loaded.ports[step.ins.len() + port];
            match slot {
                Slot::Event(_) => data[at..at + 4].fill(0),
                Slot::Blob(_) => data[at..at + 8].fill(0),
                _ => {}
            }
        }
        let arena_word = loaded.table + (step.ins.len() + step.outs.len()) * 4;
        data[arena_word..arena_word + 4].copy_from_slice(&(arena as u32).to_le_bytes());
        self.store.set_epoch_deadline(2);
        let call = (
            plan.state as i32,
            loaded.table as i32,
            io.frames as i32,
            io.sample_rate,
        );
        if let Err(trap) = loaded.process.call(&mut self.store, call) {
            let reason = trap.to_string();
            let reason = reason.lines().next().unwrap_or("trap");
            return self.fault(step, io, &format!("its kind failed ({reason})"));
        }
        let mut outside = false;
        // Every number a kind produces is checked before anything else sees it.
        let data = loaded.memory.data(&self.store);
        let first_out = step.ins.len();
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
                    for (sample, bytes) in io
                        .stream_out(*slot)
                        .iter_mut()
                        .zip(data[at..].as_chunks::<4>().0)
                    {
                        *sample = read(bytes);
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
                        continue; // not written: the output keeps its text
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
}

impl Sandbox {
    /// Silence a node for good and say why.
    fn fault(&mut self, step: &Step, io: &mut Io<'_>, reason: &str) {
        let node = &self.node_ids[step.node as usize];
        self.faults
            .push(format!("node '{node}' was silenced: {reason}"));
        self.plan[step.node as usize].target = Target::Faulted;
        silence(step, io);
    }
}

fn silence(step: &Step, io: &mut Io<'_>) {
    for slot in &step.outs {
        match slot {
            Slot::Stream(_) => io.stream_out(*slot).fill(0.0),
            Slot::Value(_) => io.set_value(*slot, 0.0),
            Slot::Colour(_) => io.set_colour(*slot, [0.0, 0.0, 0.0, 1.0]),
            Slot::Blob(_) => io.set_blob(*slot, Blob::from(&[][..])),
            // Event lists start every block empty, which is what a failed
            // kind emits.
            Slot::Event(_) => {}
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
