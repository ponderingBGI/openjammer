//! Running kinds as sandboxed WebAssembly.
//!
//! One module instance per kind serves every node of that kind. The host owns
//! the instance's memory layout: a table of port pointers, one scratch buffer
//! per port, then node states. A stream port's buffer holds a block of samples,
//! a value port's holds one number, and an event port's holds a count followed
//! by the events. A kind imports nothing, so it can only read its
//! inputs and write its outputs. A kind that traps or runs too long is
//! silenced and reported, and the rest of the patch keeps running.

use crate::kinds::Library;
use oj_core::{Event, Flow, Io, KindSpec, Program, Runner, Slot, Step, EVENTS_PER_BLOCK};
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
        let flows: Vec<Flow> = spec.ins.iter().chain(&spec.outs).map(|p| p.flow).collect();
        let mut next = table + (flows.len() * 4).next_multiple_of(16);
        let triggers = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .map(|p| p.flow == Flow::Event && p.ty == "trigger")
            .collect();
        let mut ports = Vec::with_capacity(flows.len());
        for flow in &flows {
            ports.push(next);
            next += match flow {
                Flow::Stream => self.max_block * 4,
                Flow::Value => 4,
                Flow::Event => EVENT_HEAD + EVENTS_PER_BLOCK * EVENT_BYTES,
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
            // Fresh pages are zero, which is the state every node starts with.
            let pages = (end - have).div_ceil(PAGE) as u64;
            loaded
                .memory
                .grow(&mut self.store, pages)
                .map_err(|e| format!("out of memory for node '{node}': {e}"))?;
        }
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
            Target::Faulted => return silence(step, io),
        };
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
        // An event output starts every block empty.
        for (port, slot) in step.outs.iter().enumerate() {
            if let Slot::Event(_) = slot {
                let at = loaded.ports[step.ins.len() + port];
                data[at..at + 4].fill(0);
            }
        }
        self.store.set_epoch_deadline(2);
        let call = (
            plan.state as i32,
            loaded.table as i32,
            io.frames as i32,
            io.sample_rate,
        );
        if let Err(trap) = loaded.process.call(&mut self.store, call) {
            let node = &self.node_ids[step.node as usize];
            let reason = trap.to_string();
            let reason = reason.lines().next().unwrap_or("trap");
            self.faults.push(format!(
                "node '{node}' was silenced: its kind failed ({reason})"
            ));
            self.plan[step.node as usize].target = Target::Faulted;
            return silence(step, io);
        }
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
    }
}

fn silence(step: &Step, io: &mut Io<'_>) {
    for slot in &step.outs {
        match slot {
            Slot::Stream(_) => io.stream_out(*slot).fill(0.0),
            Slot::Value(_) => io.set_value(*slot, 0.0),
            // Event lists start every block empty, which is what a failed
            // kind emits.
            Slot::Event(_) => {}
        }
    }
}
