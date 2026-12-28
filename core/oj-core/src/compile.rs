//! The graph compiler: checks a patch against its kinds and turns it into a
//! flat schedule the executor can run without thinking.

use crate::kind::{Fail, Flow, Kinds, PortSpec};
use crate::offset::Offset;
use crate::order::gathered;
use crate::patch::{Node, Patch, PortRef};
use crate::text::{Const, Error};
use alloc::collections::{BTreeMap, BinaryHeap};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Reverse;

/// The stream buffer that is always silent. Unwired stream inputs read it and
/// nothing ever writes it.
pub const SILENCE: u32 = 0;

/// The event list that is always empty. Unwired event inputs read it and
/// nothing ever writes it.
pub const NO_EVENTS: u32 = 0;

/// The blob that is always empty. Nothing ever writes it.
pub const NO_BLOB: u32 = 0;

/// Where a port's data lives while a block runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Slot {
    /// Index of a buffer in the stream pool.
    Stream(u32),
    /// Index of a cell in the value pool.
    Value(u32),
    /// Index of a list in the event pool.
    Event(u32),
    /// Index of the first of four cells in the value pool: red, green, blue
    /// and alpha.
    Colour(u32),
    /// Index of a blob in the blob pool.
    Blob(u32),
}

/// One input of a step.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Input {
    /// Where to read it.
    pub slot: Slot,
    /// Lower bound from the kind's manifest. The executor clamps to it.
    pub min: f32,
    /// Upper bound from the kind's manifest.
    pub max: f32,
    /// What moves it around the value in its slot, which is then its own
    /// though it is wired.
    pub offset: Option<Offset>,
    /// For a stream: how many channels it has, in as many buffers one after
    /// another from the slot's. 1 for everything else.
    pub channels: u8,
}

impl Input {
    /// Every slot it reads: its own, and that of what moves it. Who works
    /// out which node needs what another gives has to look at both.
    pub fn slots(&self) -> impl Iterator<Item = Slot> + use<> {
        core::iter::once(self.slot).chain(self.offset.map(|offset| offset.slot))
    }

    /// The number of a value input, with what moves it, within the kind's
    /// range. `held` gives what a slot holds.
    pub(crate) fn number(&self, held: impl Fn(Slot) -> f32) -> f32 {
        let own = held(self.slot);
        let value = match &self.offset {
            Some(offset) => offset.moves(own, held(offset.slot)),
            None => own,
        };
        value.clamp(self.min, self.max)
    }
}

/// One node in running order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Step {
    /// Index into [`Program::nodes`].
    pub node: u32,
    /// Index into [`Program::kinds`].
    pub kind: u32,
    /// Inputs in the kind's manifest order.
    pub ins: Vec<Input>,
    /// The node each input is wired from, as an index into
    /// [`Program::nodes`], in the order of [`Step::ins`]; `None` when it is
    /// not wired. Slots do not say it: a stream buffer is used again once
    /// its last reader has run.
    pub from: Vec<Option<u32>>,
    /// Whether the patch gives each input its value, with a `set` or a wire,
    /// in the order of [`Step::ins`]: one it does not has the kind's default.
    pub given: Vec<bool>,
    /// Outputs in the kind's manifest order.
    pub outs: Vec<Slot>,
    /// Whether a wire takes each output, in the same order.
    pub taken: Vec<bool>,
    /// What each output does once the node has failed, in the same order.
    pub failed: Vec<Failed>,
    /// How many channels each output has, in the same order: as many
    /// buffers one after another from a stream's slot, and 1 for the rest.
    pub channels: Vec<u8>,
}

/// What one output of a failed node does on every block from then on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failed {
    /// It goes to nothing: silence, 0, black, the empty text.
    Zero,
    /// It keeps what it last held.
    Hold,
    /// It carries the stream of the input with this index in [`Step::ins`].
    Bypass(u32),
}

/// The clock every node with a stream or an event port runs on.
pub const AUDIO: u32 = 0;

/// The clock of jobs, and of nodes that carry blobs and that no node with a
/// clock of its own reads. The host ticks it a few dozen times a second, off
/// the audio thread, because these nodes make new memory while they run.
pub const MAIN: u32 = 1;

/// The nodes one own-clock node drives, in running order.
#[derive(Debug, Clone, PartialEq)]
pub struct Tick {
    /// The node that is the clock, as an index into [`Program::nodes`].
    pub node: u32,
    /// The nodes that run on each tick, sources first. The clock's own node
    /// is the last.
    pub steps: Vec<Step>,
}

/// A compiled patch.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Program {
    /// The nodes of the audio clock, in an order where every node runs after
    /// its sources.
    pub steps: Vec<Step>,
    /// The outputs of the audio clock whose events are notes, each as an
    /// index into [`Program::steps`] and one into [`Step::outs`], in order.
    pub notes: Vec<(u32, u32)>,
    /// The nodes of the main clock, in running order.
    pub main: Vec<Step>,
    /// One schedule per own-clock node. The host decides when each ticks.
    pub ticks: Vec<Tick>,
    /// The clock each node runs on, indexed like [`Program::nodes`]:
    /// [`AUDIO`], [`MAIN`], or two more than an index into
    /// [`Program::ticks`].
    pub clocks: Vec<u32>,
    /// Number of stream buffers needed, including [`SILENCE`].
    pub streams: u32,
    /// Number of event lists needed, including [`NO_EVENTS`].
    pub events: u32,
    /// Starting contents of the value pool: set values, defaults and zeros.
    pub values: Vec<f32>,
    /// Starting contents of the blob pool: [`NO_BLOB`], set texts, defaults
    /// and empties.
    pub blobs: Vec<Vec<u8>>,
    /// The blobs of the pool that a `blob:` constant names, with the hash of
    /// the bytes it stands for. They start empty: the host fills them with
    /// [`crate::Engine::give`] once it has the bytes.
    pub stored: Vec<(u32, [u8; 32])>,
    /// Node ids, indexed by [`Step::node`].
    pub nodes: Vec<String>,
    /// Kind ids in use, indexed by [`Step::kind`].
    pub kinds: Vec<String>,
    /// Where the outputs of the nodes that a patch was put in the place of
    /// come from: `<node>.<port>`, and the output inside that runs. The sound
    /// of an effect that is taken out and put back in
    /// ([`crate::KindSpec::switched`]) comes from behind it.
    pub leads: BTreeMap<String, PortRef>,
    /// Where the inputs of the patch's own nodes that a patch was put in the
    /// place of lead to: `<node>.<port>`, and every input inside that runs,
    /// however deep. That an effect is on leads to its switch.
    pub reaches: BTreeMap<String, Vec<PortRef>>,
    /// Every wire whose type has formats, with the one it carries: the
    /// output, the input, and the format in words.
    pub formats: Vec<(String, String, String)>,
    /// How many frames late each node's sound comes out, as its kind's
    /// manifest says, indexed like [`Program::nodes`].
    pub latencies: Vec<u32>,
    /// The number inputs that are wired and yet hold a value of their own,
    /// for a host that moves them between what comes through the wire and
    /// something else: each value with the one the wire carries. Empty until
    /// the host parts them.
    pub parted: Vec<(u32, u32)>,
}

impl Program {
    /// Every step of every clock. One loop over one list after the other, and
    /// not a chain of the three: of a chain the compiler writes what is done
    /// with a step three times over, in the engine that a page fetches too.
    pub fn all_steps(&self) -> impl Iterator<Item = &Step> {
        let mut now = self.steps.iter();
        let mut next = 0;
        core::iter::from_fn(move || loop {
            if let Some(step) = now.next() {
                return Some(step);
            }
            now = match next {
                0 => self.main.iter(),
                tick => self.ticks.get(tick - 1)?.steps.iter(),
            };
            next += 1;
        })
    }

    /// Give every number input wired to one of `values` a value of its own,
    /// which the host fills before the node runs ([`Program::parted`]). What
    /// a clock reads of its rate stays: it is read before the clock runs.
    pub fn part(&mut self, values: &[u32]) {
        let ticks = self.ticks.iter_mut().flat_map(|tick| {
            let clock = tick.node;
            tick.steps.iter_mut().filter(move |s| s.node != clock)
        });
        let steps = self.steps.iter_mut().chain(&mut self.main).chain(ticks);
        for input in steps.flat_map(|step| &mut step.ins) {
            if let Slot::Value(wired) = input.slot
                && values.contains(&wired)
            {
                let own = self.values.len() as u32;
                self.values.push(self.values[wired as usize]);
                self.parted.push((own, wired));
                input.slot = Slot::Value(own);
            }
        }
    }

    /// Have what moves an input inside a kind go the way of the dial it is
    /// wired to, and not the one of the input behind it.
    fn go_the_way_of(&mut self, dials: &[(crate::inline::Port, (f32, f32))], kinds: &Kinds) {
        let ticks = self.ticks.iter_mut().flat_map(|tick| &mut tick.steps);
        for step in self.steps.iter_mut().chain(&mut self.main).chain(ticks) {
            if step.ins.iter().all(|input| input.offset.is_none()) {
                continue;
            }
            let Some(kind) = kinds.get(&self.kinds[step.kind as usize]) else {
                continue;
            };
            for (input, port) in step.ins.iter_mut().zip(&kind.ins) {
                let Some(offset) = &mut input.offset else {
                    continue;
                };
                let node = &self.nodes[step.node as usize];
                let mut dials = dials.iter().rev();
                if let Some((_, (min, max))) =
                    dials.find(|((id, name), _)| id == node && *name == port.name)
                {
                    *offset = Offset::new(offset.slot, *min, *max);
                }
            }
        }
    }
}

/// Check `patch` against `kinds` and build its schedules.
///
/// A node with a stream or an event port runs on the audio clock. A node of
/// a `clock own` kind is a clock itself. Any other node runs on the clock of
/// the nodes that read it; when they are on different clocks, or nothing
/// reads it, it runs on the audio clock and the others see its latest value.
/// A node of a kind with a blob port and no stream or event port never runs
/// on the audio clock: it takes the main clock instead. A job is always on the main clock, where the host
/// runs it only when its inputs have changed.
///
/// Every problem is reported at once, each naming its node and port. Stream
/// buffers are assigned by liveness: a buffer returns to the free list after
/// its last reader has run, so large patches need few of them.
///
/// A node of a kind made of a patch is replaced by the nodes inside it, named
/// `<node>/<inner node>`, so the program holds only kinds that run.
pub fn compile(patch: &Patch, kinds: &Kinds) -> Result<Program, Vec<Error>> {
    if crate::inline::needed(patch, kinds) {
        // The patch as written is checked first, so that a mistake is
        // reported in the words its author used.
        build(patch, kinds, true)?;
        // Inputs that follow a node of a kind find it in the flat patch,
        // which holds the nodes inside kinds too, at every depth. A node of
        // a kind made of a patch was replaced, so it is counted from what
        // was replaced, and the wire goes to the output inside.
        let flat = crate::inline::flatten(patch, kinds)?;
        let mut program = scheduled(&flat.patch, kinds, &flat.made)?;
        program.go_the_way_of(&flat.ways, kinds);
        // A port that leads to an effect with a switch leads to the switch.
        for ((node, port), to) in flat.ins {
            let mut inside = Vec::new();
            for to in to {
                match program.reaches.get(&to.to_string()) {
                    Some(switch) => inside.extend_from_slice(switch),
                    None => inside.push(to),
                }
            }
            program.reaches.insert(format!("{node}.{port}"), inside);
        }
        for node in flat.made {
            for (port, from) in node.outs {
                let from = program
                    .leads
                    .get(&from.to_string())
                    .unwrap_or(&from)
                    .clone();
                program.leads.insert(format!("{}.{port}", node.id), from);
            }
        }
        return Ok(program);
    }
    scheduled(patch, kinds, &[])
}

/// Schedule a patch that has no node of a kind made of a patch; `made` are
/// the nodes replaced to make it so.
fn scheduled(
    patch: &Patch,
    kinds: &Kinds,
    made: &[crate::inline::Made],
) -> Result<Program, Vec<Error>> {
    // Inputs that follow the patch's one node of a kind get their wire.
    let implied = crate::shared::implied(patch, kinds, made)?;
    let patch = implied.as_ref().unwrap_or(patch);
    // Effects that are taken out and put back in get a way past them, and what is silent a gate.
    let (switched, moved) = if crate::switch::needed(patch, kinds, &[]) {
        // A mistake is reported in the words its author used.
        build(patch, kinds, true)?;
        let (patch, moved) = crate::switch::around(patch, kinds, &[], false);
        (Some(patch), moved)
    } else {
        Default::default()
    };
    let patch = switched.as_ref().unwrap_or(patch);
    let mut program = match build(patch, kinds, false)? {
        Built::Program(program) => *program,
        // Wires whose ends share no format got a converter each. With
        // those in place every wire has a format, so this ends here.
        Built::Converted(with) => match build(&with, kinds, false)? {
            Built::Program(program) => *program,
            _ => {
                return Err(vec![Error::new(
                    "the converters did not settle the formats",
                )])
            }
        },
        Built::Checked => return Err(Vec::new()),
    };
    for crate::switch::Moved {
        node, out, sound, ..
    } in moved
    {
        let port = |port: &str| format!("{node}.{port}");
        let on = vec![crate::switch::on(&node)];
        program.reaches.insert(port(crate::kind::ON), on);
        program.leads.insert(port(&out), sound);
    }
    Ok(program)
}

/// What [`build`] came to.
enum Built {
    /// The patch fits its kinds; nothing more was asked.
    Checked,
    /// The patch needs converters on some wires: here it is with them.
    Converted(Patch),
    Program(alloc::boxed::Box<Program>),
}

/// What is wrong with `patch` as it is written: its kinds, the values it
/// sets and its wires. A kind made of a patch counts as a kind like any
/// other here. `open` are inputs that a patch around this one may wire or
/// set (the patch is inside a kind, which lets them out): which node they
/// follow is not asked of them here, but once that patch is known.
pub(crate) fn problems(patch: &Patch, kinds: &Kinds, open: &[PortRef]) -> Vec<Error> {
    let mut errors = build(patch, kinds, true).err().unwrap_or_default();
    let shut = |node: &Node, input: &str, _: &str| {
        !open.iter().any(|p| p.node == node.id && p.port == input)
    };
    errors.extend(
        crate::shared::implied_where(patch, kinds, &[], &shut)
            .err()
            .unwrap_or_default(),
    );
    errors
}

/// Check `patch` when it has no wires, no patch-backed kinds, and no shared
/// inputs (such as a timeline song): validates every node's kind and every
/// `set` port/type/range with identical error messages to [`compile`], without
/// building a node-index `BTreeMap`, wire adjacency, or a compiled [`Program`].
/// Falls back to [`compile`] if any wire, patch-kind, or shared input is present.
pub fn check_unwired(patch: &Patch, kinds: &Kinds) -> Result<(), Vec<Error>> {
    if !patch.wires.is_empty() {
        return compile(patch, kinds).map(|_| ());
    }
    let mut errors = Vec::new();
    let mut set_errors = Vec::new();
    for node in &patch.nodes {
        let Some(spec) = kinds.get(&node.kind) else {
            errors.push(Error::new(format!(
                "node '{}': unknown kind '{}'",
                node.id, node.kind
            )));
            continue;
        };
        if spec.is_patch()
            || spec.patch.is_some()
            || spec.switched
            || spec.ins.iter().any(|p| p.shared.is_some())
        {
            return compile(patch, kinds).map(|_| ());
        }
        check_node_sets(node, spec, &mut set_errors);
    }
    errors.append(&mut set_errors);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Validate every `set` value on `node` against `spec`.
fn check_node_sets(node: &Node, spec: &crate::KindSpec, errors: &mut Vec<Error>) {
    for (port, value) in &node.sets {
        match spec.ins.iter().find(|p| p.name == *port) {
            None => errors.push(Error::new(format!(
                "node '{}': kind '{}' has no input '{port}'{}",
                node.id,
                spec.id,
                list(&spec.ins)
            ))),
            Some(p) if p.flow != Flow::Value => errors.push(Error::new(format!(
                "node '{}': input '{port}' is {} {} and cannot be set",
                node.id,
                article(p.flow),
                p.flow.name()
            ))),
            Some(p) if p.ty != value.type_name() => errors.push(Error::new(format!(
                "node '{}': input '{port}' carries {} and {value} is a {}{}",
                node.id,
                p.ty,
                value.type_name(),
                match p.ty.as_str() {
                    "text" => " (write a text in double quotes)",
                    "colour" => " (write a colour as red,green,blue such as 1,0.5,0)",
                    "number" => "",
                    "bytes" => " (name stored bytes as blob:<hash>, which `oj blob add` gives)",
                    _ => " (it cannot be written in a patch: wire one in)",
                }
            ))),
            Some(p) => {
                if let Some(v) = value.number().filter(|v| *v < p.min || *v > p.max) {
                    errors.push(Error::new(format!(
                        "node '{}': {port}={v} is outside {}..{}",
                        node.id, p.min, p.max
                    )));
                }
            }
        }
    }
}

/// Check `patch` and, unless only the check is wanted, schedule it.
fn build(patch: &Patch, kinds: &Kinds, check: bool) -> Result<Built, Vec<Error>> {
    let mut errors = Vec::new();
    let index: BTreeMap<&str, usize> =
        gathered((patch.nodes.iter().enumerate()).map(|(i, n)| (n.id.as_str(), i)));
    let specs: Vec<_> = patch
        .nodes
        .iter()
        .map(|n| {
            let spec = kinds.get(&n.kind);
            if spec.is_none() {
                errors.push(Error::new(format!(
                    "node '{}': unknown kind '{}'",
                    n.id, n.kind
                )));
            }
            spec
        })
        .collect();

    // Values given by `set` must name a value input of their own type and,
    // for a number, sit inside its range.
    for (node, spec) in patch.nodes.iter().zip(&specs) {
        if let Some(spec) = spec {
            check_node_sets(node, spec, &mut errors);
        }
    }

    // Resolve wires to (source node, output index) per (node, input index).
    let mut sources: Vec<Vec<Option<(usize, usize)>>> = specs
        .iter()
        .map(|s| vec![None; s.map_or(0, |s| s.ins.len())])
        .collect();
    let mut readers: Vec<Vec<u32>> = vec![Vec::new(); patch.nodes.len()];
    for wire in &patch.wires {
        let (Some(&from), Some(&to)) = (
            index.get(wire.from.node.as_str()),
            index.get(wire.to.node.as_str()),
        ) else {
            continue; // Patch::apply refuses wires to missing nodes.
        };
        let (Some(from_spec), Some(to_spec)) = (specs[from], specs[to]) else {
            continue;
        };
        let out = from_spec.outs.iter().position(|p| p.name == wire.from.port);
        let inp = to_spec.ins.iter().position(|p| p.name == wire.to.port);
        if out.is_none() {
            errors.push(Error::new(format!(
                "wire {} -> {}: kind '{}' has no output '{}'{}",
                wire.from,
                wire.to,
                from_spec.id,
                wire.from.port,
                list(&from_spec.outs)
            )));
        }
        if inp.is_none() {
            errors.push(Error::new(format!(
                "wire {} -> {}: kind '{}' has no input '{}'{}",
                wire.from,
                wire.to,
                to_spec.id,
                wire.to.port,
                list(&to_spec.ins)
            )));
        }
        let (Some(out), Some(inp)) = (out, inp) else {
            continue;
        };
        let (a, b) = (from_spec.outs[out].flow, to_spec.ins[inp].flow);
        if a != b {
            errors.push(Error::new(format!(
                "wire {} -> {}: {} {} output cannot feed {} {} input (put a converter node between them)",
                wire.from,
                wire.to,
                article(a),
                a.name(),
                article(b),
                b.name()
            )));
            continue;
        }
        let (a, b) = (&from_spec.outs[out].ty, &to_spec.ins[inp].ty);
        if a != b {
            errors.push(Error::new(format!(
                "wire {} -> {}: the output carries '{a}' and the input takes '{b}' (put a converter node between them)",
                wire.from, wire.to
            )));
            continue;
        }
        sources[to][inp] = Some((from, out));
        readers[from].push(to as u32);
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    if check {
        return Ok(Built::Checked);
    }
    let specs: Vec<_> = specs.into_iter().flatten().collect();

    // Order: Kahn's algorithm, lowest node index first so the result is stable.
    // A node that works beside the engine is begun before any that waits for
    // another such: those that can work at the same time do.
    let n = patch.nodes.len();
    let mut waiting: Vec<u32> = sources
        .iter()
        .map(|s| s.iter().flatten().count() as u32)
        .collect();
    let mut after = vec![0u32; n];
    let mut depth = vec![0u32; n];
    let key = |i: u32, a: u32, d: u32| -> (u32, u32, u32) {
        if readers[i as usize].is_empty() && !specs[i as usize].beside {
            (u32::MAX, u32::MAX, i)
        } else {
            (a, d, i)
        }
    };
    let mut ready: BinaryHeap<Reverse<(u32, u32, u32)>> = (0..n as u32)
        .filter(|&i| waiting[i as usize] == 0)
        .map(|i| Reverse(key(i, 0, 0)))
        .collect();
    let mut order = Vec::with_capacity(n);
    while let Some(Reverse((_, _, i))) = ready.pop() {
        order.push(i as usize);
        let next_after = after[i as usize] + u32::from(specs[i as usize].beside);
        let next_depth = depth[i as usize] + 1;
        for &r in &readers[i as usize] {
            after[r as usize] = after[r as usize].max(next_after);
            depth[r as usize] = depth[r as usize].max(next_depth);
            waiting[r as usize] -= 1;
            if waiting[r as usize] == 0 {
                ready.push(Reverse(key(r, after[r as usize], depth[r as usize])));
            }
        }
    }
    if order.len() < n {
        return Err(vec![cycle(patch, &sources, &waiting)]);
    }

    // Formats: what each wire carries, and the wires that need a converter.
    let formats = crate::format::decide(patch, &specs, &sources, &order, kinds)?;
    if !formats.converters.is_empty() {
        let with = crate::format::convert(patch, &specs, &formats.converters, kinds);
        return Ok(Built::Converted(with));
    }
    let channels = |format: &Option<String>| -> u8 {
        let count = format.as_ref().and_then(|f| f.parse().ok());
        count.unwrap_or(1)
    };
    let mut carried = Vec::new();
    for wire in &patch.wires {
        let to = index[wire.to.node.as_str()];
        let at = specs[to].ins.iter().position(|p| p.name == wire.to.port);
        if let Some((port, Some(format))) = at.map(|at| (&specs[to].ins[at], &formats.ins[to][at]))
        {
            let words = crate::format::words(&port.ty, format);
            carried.push((format!("{}", wire.from), format!("{}", wire.to), words));
        }
    }

    // Clocks, readers before their sources.
    let mut ticks: Vec<Tick> = Vec::new();
    let mut clocks = vec![AUDIO; n];
    for (i, spec) in specs.iter().enumerate() {
        if spec.own_clock {
            ticks.push(Tick {
                node: i as u32,
                steps: Vec::new(),
            });
            clocks[i] = ticks.len() as u32 + 1;
        }
    }
    for &i in order.iter().rev() {
        let spec = specs[i];
        let timed = spec
            .ins
            .iter()
            .chain(&spec.outs)
            .any(|p| p.flow != Flow::Value);
        if spec.own_clock || timed {
            continue;
        }
        if spec.job {
            // The host looks at every job in one place, on the main clock.
            clocks[i] = MAIN;
            continue;
        }
        let mut read_by = readers[i].iter().map(|&r| clocks[r as usize]);
        let common = match read_by.next() {
            Some(first) if read_by.all(|c| c == first) => first,
            _ => AUDIO,
        };
        clocks[i] = match common {
            AUDIO if spec.has_blobs() => MAIN,
            clock => clock,
        };
    }

    // Slots. Value outputs and unwired value inputs each get their own cell.
    // Stream outputs take a buffer from the free list and give it back after
    // the last reader.
    let mut kind_index: BTreeMap<&str, u32> = BTreeMap::new();
    let mut kind_ids = Vec::new();
    let mut values: Vec<f32> = Vec::new();
    let mut blobs: Vec<Vec<u8>> = vec![Vec::new()]; // blob 0 is NO_BLOB
    let mut stored = Vec::new();
    let mut main = Vec::new();
    let mut out_slots: Vec<Vec<Slot>> = vec![Vec::new(); n];
    let mut out_widths: Vec<Vec<u8>> = vec![Vec::new(); n];
    let mut uses: Vec<Vec<u32>> = specs.iter().map(|s| vec![0; s.outs.len()]).collect();
    for node_sources in &sources {
        for &(from, out) in node_sources.iter().flatten() {
            uses[from][out] += 1;
        }
    }
    // Free buffers by how many channels they hold: a stream of several
    // channels is as many buffers in a row.
    let mut free: BTreeMap<u8, Vec<u32>> = BTreeMap::new();
    let mut streams = 1; // buffer 0 is SILENCE
    let mut events = 1; // list 0 is NO_EVENTS
    let mut steps = Vec::with_capacity(n);
    let mut notes = Vec::new();
    for &i in &order {
        let (node, spec) = (&patch.nodes[i], specs[i]);
        let kind = *kind_index.entry(spec.id.as_str()).or_insert_with(|| {
            kind_ids.push(spec.id.clone());
            kind_ids.len() as u32 - 1
        });
        let ins: Vec<Input> = spec
            .ins
            .iter()
            .enumerate()
            .map(|(k, port)| {
                let moves = |(from, out): &(usize, usize)| specs[*from].outs[*out].offset;
                let offset = sources[i][k].filter(moves);
                // What moves it may say too where it is. The kind between
                // reads none of that: a hand on a device that turns this
                // input is still alone with it.
                let base = |(from, _): (usize, usize)| {
                    let own = specs[from].ins.iter().position(|port| port.own)?;
                    sources[from][own].filter(|source| !moves(source))
                };
                let source = match offset {
                    Some(offset) => base(offset),
                    None => sources[i][k].filter(|_| !port.own),
                };
                let slot = match (source, port.flow) {
                    (Some((from, out)), _) => out_slots[from][out],
                    (None, Flow::Stream) => Slot::Stream(SILENCE),
                    (None, Flow::Event) => Slot::Event(NO_EVENTS),
                    (None, Flow::Value) => {
                        let set = node.sets.iter().find(|(name, _)| *name == port.name);
                        match set.map_or(&port.default, |(_, v)| v) {
                            Const::Number(v) => {
                                values.push(*v);
                                Slot::Value(values.len() as u32 - 1)
                            }
                            Const::Colour(parts) => {
                                values.extend_from_slice(parts);
                                Slot::Colour(values.len() as u32 - 4)
                            }
                            Const::Text(text) => {
                                blobs.push(text.as_bytes().to_vec());
                                Slot::Blob(blobs.len() as u32 - 1)
                            }
                            Const::Blob { hash, .. } => {
                                blobs.push(Vec::new());
                                stored.push((blobs.len() as u32 - 1, *hash));
                                Slot::Blob(blobs.len() as u32 - 1)
                            }
                            Const::Nothing => Slot::Blob(NO_BLOB),
                        }
                    }
                };
                Input {
                    slot,
                    min: port.min,
                    max: port.max,
                    offset: offset
                        .filter(|_| !port.own)
                        .map(|(from, out)| Offset::new(out_slots[from][out], port.min, port.max)),
                    channels: match port.flow {
                        Flow::Stream => channels(&formats.ins[i][k]),
                        _ => 1,
                    },
                }
            })
            .collect();
        // Outputs are assigned before this node's inputs are freed, so an
        // output never shares a buffer with an input of the same node.
        let widths: Vec<u8> = spec
            .outs
            .iter()
            .enumerate()
            .map(|(k, port)| match port.flow {
                Flow::Stream => channels(&formats.outs[i][k]),
                _ => 1,
            })
            .collect();
        let outs: Vec<Slot> = spec
            .outs
            .iter()
            .zip(&widths)
            .map(|(port, &width)| match port.flow {
                Flow::Value if port.is_blob() => {
                    blobs.push(Vec::new());
                    Slot::Blob(blobs.len() as u32 - 1)
                }
                Flow::Value if port.ty == "colour" => {
                    values.extend_from_slice(&[0.0, 0.0, 0.0, 1.0]);
                    Slot::Colour(values.len() as u32 - 4)
                }
                Flow::Value => {
                    values.push(0.0);
                    Slot::Value(values.len() as u32 - 1)
                }
                Flow::Stream => {
                    let again = free.get_mut(&width).and_then(Vec::pop);
                    Slot::Stream(again.unwrap_or_else(|| {
                        streams += width as u32;
                        streams - width as u32
                    }))
                }
                // An event list is cleared at the start of every block, so
                // each output keeps its own.
                Flow::Event => {
                    events += 1;
                    Slot::Event(events - 1)
                }
            })
            .collect();
        for &(from, out) in sources[i].iter().flatten() {
            uses[from][out] -= 1;
            if let (0, Slot::Stream(b)) = (uses[from][out], out_slots[from][out]) {
                free.entry(out_widths[from][out]).or_default().push(b);
            }
        }
        for (k, slot) in outs.iter().enumerate() {
            if let (0, Slot::Stream(b)) = (uses[i][k], *slot) {
                free.entry(widths[k]).or_default().push(b); // nothing reads this output
            }
        }
        out_slots[i] = outs.clone();
        out_widths[i] = widths.clone();
        let failed = spec
            .outs
            .iter()
            .map(|port| match port.fail {
                Fail::Zero => Failed::Zero,
                Fail::Hold => Failed::Hold,
                // The kind's manifest was checked to have one.
                Fail::Bypass => {
                    (spec.passes(port)).map_or(Failed::Zero, |at| Failed::Bypass(at as u32))
                }
            })
            .collect();
        let step = Step {
            node: i as u32,
            kind,
            ins,
            from: sources[i]
                .iter()
                .map(|s| s.map(|(from, _)| from as u32))
                .collect(),
            given: (spec.ins.iter().zip(&sources[i]))
                .map(|(port, from)| {
                    from.is_some() || node.sets.iter().any(|(name, _)| *name == port.name)
                })
                .collect(),
            outs,
            taken: uses[i].iter().map(|readers| *readers > 0).collect(),
            failed,
            channels: widths,
        };
        match clocks[i] {
            AUDIO => {
                let gives = |port: &PortSpec| port.flow == Flow::Event && port.ty == "note";
                let outs = spec.outs.iter().enumerate().filter(|(_, port)| gives(port));
                notes.extend(outs.map(|(out, _)| (steps.len() as u32, out as u32)));
                steps.push(step);
            }
            MAIN => main.push(step),
            tick => ticks[tick as usize - 2].steps.push(step),
        }
    }
    Ok(Built::Program(alloc::boxed::Box::new(Program {
        steps,
        notes,
        main,
        ticks,
        clocks,
        streams,
        events,
        values,
        blobs,
        stored,
        nodes: patch.nodes.iter().map(|n| n.id.clone()).collect(),
        kinds: kind_ids,
        leads: BTreeMap::new(),
        reaches: BTreeMap::new(),
        formats: carried,
        latencies: specs.iter().map(|spec| spec.latency).collect(),
        parted: Vec::new(),
    })))
}

/// "a" or "an", to go before a flow's name.
fn article(flow: Flow) -> &'static str {
    if flow == Flow::Event {
        "an"
    } else {
        "a"
    }
}

/// " (it has: a, b)" for error messages, so the fix is in the message.
fn list(ports: &[PortSpec]) -> String {
    if ports.is_empty() {
        return String::from(" (it has none)");
    }
    let names: Vec<&str> = ports.iter().map(|p| p.name.as_str()).collect();
    format!(" (it has: {})", names.join(", "))
}

/// Name one cycle among the nodes the sort could not place.
fn cycle(patch: &Patch, sources: &[Vec<Option<(usize, usize)>>], waiting: &[u32]) -> Error {
    // Every stuck node has a stuck source, so walking sources must repeat.
    let stuck = |i: usize| waiting[i] > 0;
    let mut at = (0..waiting.len()).find(|&i| stuck(i)).unwrap_or(0);
    let mut seen: Vec<usize> = Vec::new();
    while !seen.contains(&at) {
        seen.push(at);
        at = sources[at]
            .iter()
            .flatten()
            .map(|&(from, _)| from)
            .find(|&f| stuck(f))
            .unwrap_or(at);
    }
    let start = seen.iter().position(|&i| i == at).unwrap_or(0);
    let mut names: Vec<&str> = seen[start..]
        .iter()
        .map(|&i| patch.nodes[i].id.as_str())
        .collect();
    names.reverse(); // sources were walked backwards
    Error::new(format!(
        "feedback loop through: {} (a loop is only allowed through a delay node, which is not built yet)",
        names.join(" -> ")
    ))
}
