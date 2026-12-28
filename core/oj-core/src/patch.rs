//! Patches and the ops that change them.
//!
//! A patch file is a list of ops, one per line. Reading a patch is applying
//! its ops in order, so the file format and the edit language are one thing.

use crate::kind::{KindSpec, Kinds, PortSpec};
use crate::text::{is_name, key_value, words, Const, Error};
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::fmt;

/// A port on a node, written `node.port`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortRef {
    /// Node id.
    pub node: String,
    /// Port name on that node's kind.
    pub port: String,
}

impl PortRef {
    pub(crate) fn parse(word: &str) -> Result<PortRef, Error> {
        // Node ids may contain dots, port names may not: split at the last one.
        match word.rsplit_once('.') {
            Some((node, port)) if is_name(node) && is_name(port) => Ok(PortRef {
                node: node.to_string(),
                port: port.to_string(),
            }),
            _ => Err(Error::new(format!(
                "expected <node>.<port>, found '{word}'"
            ))),
        }
    }
}

impl fmt::Display for PortRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.node, self.port)
    }
}

/// One instance of a kind.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    /// Id, unique in the patch and stable across edits.
    pub id: String,
    /// Id of the node's kind.
    pub kind: String,
    /// Values given to unwired value inputs, in the order they were set.
    pub sets: Vec<(String, Const)>,
}

/// A connection from one output to one input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wire {
    /// The output the data comes from.
    pub from: PortRef,
    /// The input it goes to. An input has at most one wire.
    pub to: PortRef,
}

/// One change to a patch. These seven are the only way a patch changes.
#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    /// `node <id> <kind> [port=value ...]`: add a node.
    Node {
        /// New node's id.
        id: String,
        /// Its kind.
        kind: String,
        /// Initial values for value inputs.
        sets: Vec<(String, Const)>,
    },
    /// `del <id>`: remove a node and every wire touching it.
    Del {
        /// Node to remove.
        id: String,
    },
    /// `wire <node.port> -> <node.port>`: connect an output to an input.
    Wire(Wire),
    /// `unwire <node.port>`: remove the wire into an input.
    Unwire {
        /// The input to free.
        to: PortRef,
    },
    /// `set <node.port> <value>`: give a value input a value.
    Set {
        /// The input.
        port: PortRef,
        /// Its new value.
        value: Const,
    },
    /// `unset <node.port>`: return a value input to its kind's default.
    Unset {
        /// The input.
        port: PortRef,
    },
    /// `kind <id> <kind>`: give a node another kind, keeping its id, its
    /// place, and the values and wires of the ports the new kind has alike.
    /// What it drops is decided with the kinds known ([`Patch::apply_with`]);
    /// a patch alone keeps everything.
    Kind {
        /// The node.
        id: String,
        /// Its new kind.
        kind: String,
    },
}

impl Op {
    /// Parse one line. Returns `Ok(None)` for a blank or comment line.
    pub fn parse(line: &str) -> Result<Option<Op>, Error> {
        let w = words(line);
        let op = match w.as_slice() {
            [] => return Ok(None),
            ["node", id, kind, sets @ ..] if is_name(id) && is_name(kind) => {
                let mut parsed = Vec::new();
                for word in sets {
                    let (k, v) = key_value(word).filter(|(k, _)| is_name(k)).ok_or_else(|| {
                        Error::new(format!("expected port=value, found '{word}'"))
                    })?;
                    let v = Const::parse(v).map_err(|e| Error::new(format!("'{k}': {}", e.msg)))?;
                    parsed.push((k.to_string(), v));
                }
                Op::Node {
                    id: id.to_string(),
                    kind: kind.to_string(),
                    sets: parsed,
                }
            }
            ["node", ..] => return Err(Error::new("expected: node <id> <kind> [port=value ...]")),
            ["del", id] if is_name(id) => Op::Del { id: id.to_string() },
            ["del", ..] => return Err(Error::new("expected: del <id>")),
            ["wire", from, "->", to] => Op::Wire(Wire {
                from: PortRef::parse(from)?,
                to: PortRef::parse(to)?,
            }),
            ["wire", ..] => return Err(Error::new("expected: wire <node.port> -> <node.port>")),
            ["unwire", to] => Op::Unwire {
                to: PortRef::parse(to)?,
            },
            ["unwire", ..] => return Err(Error::new("expected: unwire <node.port>")),
            ["set", port, value] => Op::Set {
                port: PortRef::parse(port)?,
                value: Const::parse(value)?,
            },
            ["set", ..] => return Err(Error::new("expected: set <node.port> <value>")),
            ["unset", port] => Op::Unset {
                port: PortRef::parse(port)?,
            },
            ["unset", ..] => return Err(Error::new("expected: unset <node.port>")),
            ["kind", id, kind] if is_name(id) && is_name(kind) => Op::Kind {
                id: id.to_string(),
                kind: kind.to_string(),
            },
            ["kind", ..] => return Err(Error::new("expected: kind <id> <kind>")),
            [other, ..] => {
                return Err(Error::new(format!(
                    "unknown op '{other}' (expected node, del, wire, unwire, set, unset or kind)"
                )))
            }
        };
        Ok(Some(op))
    }
}

impl fmt::Display for Op {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Op::Node { id, kind, sets } => {
                write!(f, "node {id} {kind}")?;
                sets.iter().try_for_each(|(k, v)| write!(f, " {k}={v}"))
            }
            Op::Del { id } => write!(f, "del {id}"),
            Op::Wire(w) => write!(f, "wire {} -> {}", w.from, w.to),
            Op::Unwire { to } => write!(f, "unwire {to}"),
            Op::Set { port, value } => write!(f, "set {port} {value}"),
            Op::Unset { port } => write!(f, "unset {port}"),
            Op::Kind { id, kind } => write!(f, "kind {id} {kind}"),
        }
    }
}

/// What one op did: what a `kind` op dropped, as `unset` and `unwire` ops, and
/// the ops that undo it all, in the order to apply them.
pub type Made = (Vec<Op>, Vec<Op>);

/// A graph of nodes and wires.
///
/// The patch checks structure only: ids exist, an input has one wire. Whether
/// kinds and ports exist and types match is [`crate::compile`]'s job, because
/// only it knows the kinds.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Patch {
    /// Nodes in the order they were added.
    pub nodes: Vec<Node>,
    /// Wires in the order they were added.
    pub wires: Vec<Wire>,
}

impl Patch {
    /// Read a patch from its text. Every bad line is reported.
    pub fn parse(text: &str) -> Result<Patch, Vec<Error>> {
        let mut patch = Patch::default();
        let mut errors = Vec::new();
        // One batch for the whole text: a line that fails changes nothing,
        // and a large patch reads in a time in proportion to it.
        let mut batch = Batch::new(&mut patch);
        for (i, line) in text.lines().enumerate() {
            let applied =
                Op::parse(line).and_then(|op| op.map_or(Ok(()), |op| batch.apply(&op).map(|_| ())));
            if let Err(e) = applied {
                errors.push(e.at(i + 1));
            }
        }
        batch.finish();
        if errors.is_empty() {
            Ok(patch)
        } else {
            Err(errors)
        }
    }

    /// Read a patch from its text, knowing the kinds: a `kind` line drops
    /// what does not fit the new kind, as [`Patch::apply_with`] does.
    pub fn parse_with(text: &str, kinds: &Kinds) -> Result<Patch, Vec<Error>> {
        let mut patch = Patch::default();
        let mut errors = Vec::new();
        for (i, line) in text.lines().enumerate() {
            let applied = Op::parse(line)
                .and_then(|op| op.map_or(Ok(()), |op| patch.apply_with(&op, kinds).map(|_| ())));
            if let Err(e) = applied {
                errors.push(e.at(i + 1));
            }
        }
        if errors.is_empty() {
            Ok(patch)
        } else {
            Err(errors)
        }
    }

    /// Apply one op, knowing the kinds. A `kind` op also drops the values
    /// and wires of the node that do not fit its new kind (see [`fit`]).
    /// Returns the ops it dropped, as `unset` and `unwire` ops, and the ops
    /// that undo the whole: the old kind, then the dropped values and wires
    /// put back. On failure the patch is unchanged.
    pub fn apply_with(&mut self, op: &Op, kinds: &Kinds) -> Result<(Vec<Op>, Vec<Op>), Error> {
        let Op::Kind { id, kind } = op else {
            return self.apply(op).map(|undo| (Vec::new(), undo));
        };
        let old = self.node(id).map(|n| n.kind.clone());
        let undo_kind = self.apply(op)?;
        let (Some(old), Some(new)) = (old, kinds.get(kind)) else {
            return Ok((Vec::new(), undo_kind));
        };
        let dropped = fit(self, id, kinds.get(&old), new);
        // The old kind first, so that each value and wire put back has its
        // port again.
        let mut undo = undo_kind;
        for drop in &dropped {
            undo.extend(self.apply(drop).expect("fit names what the node has"));
        }
        Ok((dropped, undo))
    }

    /// Apply one op. On success returns the ops that undo it, in the order to
    /// apply them. On failure the patch is unchanged.
    pub fn apply(&mut self, op: &Op) -> Result<Vec<Op>, Error> {
        // Each op checks all it can fail on before it changes anything, so
        // one op alone needs nothing kept to be put back.
        let mut batch = Batch::new(self);
        batch.keep = false;
        let undo = batch.apply(op);
        batch.finish();
        undo
    }

    /// Apply ops in order, all or none, as [`Patch::apply`] applies each,
    /// in a time in proportion to the ops and the patch rather than to their
    /// product: a node is found by its id in a map once there are many to
    /// find, and the nodes deleted go in one pass at the end. On success
    /// returns the ops that undo them all, last first, in the order to apply
    /// them. On failure returns which op failed, counted from 0, and why,
    /// and the patch is as it was.
    pub fn apply_all(&mut self, ops: &[Op]) -> Result<Vec<Op>, (usize, Error)> {
        let undos = self.apply_each(ops)?;
        Ok(undos.into_iter().rev().flatten().collect())
    }

    /// [`Patch::apply_all`], with what undoes each op by itself, in the
    /// order of the ops.
    fn apply_each(&mut self, ops: &[Op]) -> Result<Vec<Vec<Op>>, (usize, Error)> {
        let mut batch = Batch::for_ops(self, ops);
        let mut undos = Vec::with_capacity(ops.len());
        for (at, op) in ops.iter().enumerate() {
            match batch.apply(op) {
                Ok(undo) => undos.push(undo),
                Err(e) => {
                    batch.restore();
                    return Err((at, e));
                }
            }
        }
        batch.finish();
        Ok(undos)
    }

    /// Apply ops in order, all or none, knowing the kinds: for each op what
    /// it dropped and what undoes it, as [`Patch::apply_with`] says them. On
    /// failure returns which op failed, counted from 0, and why, and the
    /// patch is as it was, its wires in their order too.
    pub fn apply_all_with(
        &mut self,
        ops: &[Op],
        kinds: &Kinds,
    ) -> Result<Vec<Made>, (usize, Error)> {
        if !ops.iter().any(|op| matches!(op, Op::Kind { .. })) {
            let undos = self.apply_each(ops)?;
            return Ok(undos.into_iter().map(|undo| (Vec::new(), undo)).collect());
        }
        let before = self.clone();
        let mut made = Vec::with_capacity(ops.len());
        for (at, op) in ops.iter().enumerate() {
            match self.apply_with(op, kinds) {
                Ok(done) => made.push(done),
                Err(e) => {
                    *self = before;
                    return Err((at, e));
                }
            }
        }
        Ok(made)
    }

    /// The shortest list of ops that builds this patch: nodes, then wires.
    pub fn ops(&self) -> Vec<Op> {
        let nodes = self.nodes.iter().map(|n| Op::Node {
            id: n.id.clone(),
            kind: n.kind.clone(),
            sets: n.sets.clone(),
        });
        nodes
            .chain(self.wires.iter().cloned().map(Op::Wire))
            .collect()
    }

    /// Find a node by id.
    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|n| n.id == id)
    }
}

/// How many nodes a [`Batch`] looks for in the list before it makes a map
/// of them: one op looks once or twice, and a patch read or a batch of
/// many ops would look through the whole list for each.
const LOOKS_IN_THE_LIST: usize = 8;

/// Ops applied to a patch one after another, each as [`Patch::apply`]
/// applies it: an op that fails changes nothing. A node deleted stays in
/// its place, marked, until [`Batch::finish`] takes the marked ones out in
/// one pass, so that deleting many does not move the rest once for each;
/// what the ops changed can be put back exactly ([`Batch::restore`]).
struct Batch<'p> {
    patch: &'p mut Patch,
    /// How many nodes the patch had before: those after were made here.
    had: usize,
    /// Which places hold a deleted node; empty until one is deleted.
    dead: Vec<bool>,
    /// Where each node that is not deleted is, by id, once many were
    /// looked for.
    places: Option<BTreeMap<String, usize>>,
    /// How many nodes were looked for in the list.
    looked: usize,
    /// The nodes there before, as they were before their first change.
    saved: BTreeMap<usize, Node>,
    /// The wires as they were before their first change.
    wires: Option<Vec<Wire>>,
    /// Whether what is changed is kept first, to be put back
    /// ([`Batch::restore`]). Not for one op alone: it fails before it
    /// changes anything.
    keep: bool,
}

impl<'p> Batch<'p> {
    fn new(patch: &'p mut Patch) -> Batch<'p> {
        Batch {
            had: patch.nodes.len(),
            patch,
            dead: Vec::new(),
            places: None,
            looked: 0,
            saved: BTreeMap::new(),
            wires: None,
            keep: true,
        }
    }

    /// Build a batch pre-indexed only for the node IDs referenced by `ops`
    /// when a small batch targets a large patch (avoiding cloning every node
    /// id in a 100k-node song into a full `BTreeMap`).
    fn for_ops(patch: &'p mut Patch, ops: &[Op]) -> Batch<'p> {
        let mut batch = Batch::new(patch);
        if ops.len() >= 2 && ops.len().saturating_mul(16) < batch.patch.nodes.len() {
            let mut wanted: alloc::collections::BTreeSet<&str> =
                alloc::collections::BTreeSet::new();
            for op in ops {
                match op {
                    Op::Node { id, .. } | Op::Del { id } | Op::Kind { id, .. } => {
                        wanted.insert(id.as_str());
                    }
                    Op::Set { port, .. } | Op::Unset { port } => {
                        wanted.insert(port.node.as_str());
                    }
                    Op::Wire(wire) => {
                        wanted.insert(wire.from.node.as_str());
                        wanted.insert(wire.to.node.as_str());
                    }
                    Op::Unwire { to } => {
                        wanted.insert(to.node.as_str());
                    }
                }
            }
            let mut places = BTreeMap::new();
            for (at, node) in batch.patch.nodes.iter().enumerate() {
                if wanted.contains(node.id.as_str()) {
                    places.insert(node.id.clone(), at);
                }
            }
            batch.places = Some(places);
        }
        batch
    }

    fn is_dead(&self, at: usize) -> bool {
        self.dead.get(at).copied().unwrap_or(false)
    }

    /// Where the node `id` is, if it is there and not deleted.
    fn find(&mut self, id: &str) -> Option<usize> {
        if self.places.is_none() && self.looked >= LOOKS_IN_THE_LIST {
            let mut places = BTreeMap::new();
            for (at, node) in self.patch.nodes.iter().enumerate() {
                if !self.is_dead(at) {
                    places.insert(node.id.clone(), at);
                }
            }
            self.places = Some(places);
        }
        if let Some(places) = &self.places {
            return places.get(id).copied();
        }
        self.looked += 1;
        (self.patch.nodes.iter().enumerate()).position(|(at, n)| n.id == id && !self.is_dead(at))
    }

    fn place(&mut self, id: &str) -> Result<usize, Error> {
        self.find(id)
            .ok_or_else(|| Error::new(format!("no node named '{id}'")))
    }

    /// The node at `at`, to be changed: as it was is kept first.
    fn change(&mut self, at: usize) -> &mut Node {
        if self.keep && at < self.had && !self.saved.contains_key(&at) {
            self.saved.insert(at, self.patch.nodes[at].clone());
        }
        &mut self.patch.nodes[at]
    }

    /// The wires, to be changed: as they were is kept first.
    fn change_wires(&mut self) -> &mut Vec<Wire> {
        if self.keep && self.wires.is_none() {
            self.wires = Some(self.patch.wires.clone());
        }
        &mut self.patch.wires
    }

    fn apply(&mut self, op: &Op) -> Result<Vec<Op>, Error> {
        match op {
            Op::Kind { id, kind } => {
                let at = self.place(id)?;
                let old = core::mem::replace(&mut self.change(at).kind, kind.clone());
                Ok(vec![Op::Kind {
                    id: id.clone(),
                    kind: old,
                }])
            }
            Op::Node { id, kind, sets } => {
                if self.find(id).is_some() {
                    return Err(Error::new(format!("node '{id}' already exists")));
                }
                let mut node = Node {
                    id: id.clone(),
                    kind: kind.clone(),
                    sets: Vec::new(),
                };
                for (port, value) in sets {
                    finite(port, value)?;
                    put(&mut node.sets, port, value.clone());
                }
                if let Some(places) = &mut self.places {
                    places.insert(id.clone(), self.patch.nodes.len());
                }
                self.patch.nodes.push(node);
                Ok(vec![Op::Del { id: id.clone() }])
            }
            Op::Del { id } => {
                let at = self.place(id)?;
                let node = &self.patch.nodes[at];
                let mut undo = vec![Op::Node {
                    id: node.id.clone(),
                    kind: node.kind.clone(),
                    sets: node.sets.clone(),
                }];
                if self.dead.len() <= at {
                    self.dead.resize(self.patch.nodes.len(), false);
                }
                self.dead[at] = true;
                if let Some(places) = &mut self.places {
                    places.remove(id.as_str());
                }
                let touches = |w: &Wire| w.from.node == *id || w.to.node == *id;
                if self.patch.wires.iter().any(touches) {
                    let (gone, kept) = core::mem::take(self.change_wires())
                        .into_iter()
                        .partition(touches);
                    self.patch.wires = kept;
                    undo.extend(Vec::into_iter(gone).map(Op::Wire));
                }
                Ok(undo)
            }
            Op::Wire(wire) => {
                self.place(&wire.from.node)?;
                self.place(&wire.to.node)?;
                if let Some(old) = self.patch.wires.iter().find(|w| w.to == wire.to) {
                    return Err(Error::new(format!(
                        "input '{}' is already wired from '{}' (unwire it first, or add a mix node)",
                        wire.to, old.from
                    )));
                }
                self.change_wires().push(wire.clone());
                Ok(vec![Op::Unwire {
                    to: wire.to.clone(),
                }])
            }
            Op::Unwire { to } => {
                let at = self
                    .patch
                    .wires
                    .iter()
                    .position(|w| w.to == *to)
                    .ok_or_else(|| Error::new(format!("input '{to}' has no wire")))?;
                Ok(vec![Op::Wire(self.change_wires().remove(at))])
            }
            Op::Set { port, value } => {
                let at = self.place(&port.node)?;
                finite(&port.port, value)?;
                let old = put(&mut self.change(at).sets, &port.port, value.clone());
                Ok(vec![match old {
                    Some(value) => Op::Set {
                        port: port.clone(),
                        value,
                    },
                    None => Op::Unset { port: port.clone() },
                }])
            }
            Op::Unset { port } => {
                let at = self.place(&port.node)?;
                let i = (self.patch.nodes[at].sets.iter())
                    .position(|(k, _)| *k == port.port)
                    .ok_or_else(|| Error::new(format!("'{port}' has no set value")))?;
                let (_, value) = self.change(at).sets.remove(i);
                Ok(vec![Op::Set {
                    port: port.clone(),
                    value,
                }])
            }
        }
    }

    /// Take the deleted nodes out, in one pass.
    fn finish(self) {
        if !self.dead.contains(&true) {
            return;
        }
        let mut at = 0;
        self.patch.nodes.retain(|_| {
            at += 1;
            !self.dead.get(at - 1).copied().unwrap_or(false)
        });
    }

    /// Put the patch back as it was before the first op.
    fn restore(self) {
        debug_assert!(self.keep, "a batch that keeps nothing cannot be put back");
        self.patch.nodes.truncate(self.had);
        for (at, node) in self.saved {
            self.patch.nodes[at] = node;
        }
        if let Some(wires) = self.wires {
            self.patch.wires = wires;
        }
    }
}

/// What a node given the kind `new` cannot keep, as the ops that drop it:
/// `unset` for a value on an input that the new kind does not have, and
/// `unwire` for a wire into or out of a port it does not have. A port is
/// kept where the new kind has one of its name, unless the old kind (`old`,
/// when it is known) had one of that name of another flow or type.
pub fn fit(patch: &Patch, id: &str, old: Option<&KindSpec>, new: &KindSpec) -> Vec<Op> {
    let same = |was: Option<&[PortSpec]>, now: &[PortSpec], name: &str| {
        let Some(now) = now.iter().find(|p| p.name == name) else {
            return false;
        };
        // A port the old kind did not have was set or wired for the new
        // one, whenever that was: it fits. One the old kind had in another
        // form was meant for that and does not.
        match was.and_then(|was| was.iter().find(|p| p.name == name)) {
            None => true,
            Some(p) => p.flow == now.flow && p.ty == now.ty,
        }
    };
    let ins = old.map(|k| k.ins.as_slice());
    let outs = old.map(|k| k.outs.as_slice());
    let mut drop = Vec::new();
    if let Some(node) = patch.node(id) {
        for (port, _) in &node.sets {
            if !same(ins, &new.ins, port) {
                drop.push(Op::Unset {
                    port: PortRef {
                        node: id.to_string(),
                        port: port.clone(),
                    },
                });
            }
        }
    }
    for wire in &patch.wires {
        let into = wire.to.node == id && !same(ins, &new.ins, &wire.to.port);
        let out_of = wire.from.node == id && !same(outs, &new.outs, &wire.from.port);
        if into || out_of {
            drop.push(Op::Unwire {
                to: wire.to.clone(),
            });
        }
    }
    drop
}

/// A patch holds only numbers and blob names its text form can carry.
pub(crate) fn finite(port: &str, value: &Const) -> Result<(), Error> {
    if let Const::Blob { name, .. } = value
        && !name.is_empty()
        && !crate::text::is_name(name)
    {
        return Err(Error::new(format!(
            "{port}: the name after a blob's hash is letters, digits, '.', '_' and '-' \
                 (found '{name}')"
        )));
    }
    let ok = match value {
        Const::Number(v) => v.is_finite(),
        Const::Colour(parts) => parts.iter().all(|v| v.is_finite()),
        Const::Text(_) | Const::Blob { .. } | Const::Nothing => true,
    };
    if ok {
        Ok(())
    } else {
        Err(Error::new(format!("{port}={value} is not a finite number")))
    }
}

/// Set `port` in a node's values, returning what it held before.
pub(crate) fn put(sets: &mut Vec<(String, Const)>, port: &str, value: Const) -> Option<Const> {
    match sets.iter_mut().find(|(k, _)| k == port) {
        Some((_, v)) => Some(core::mem::replace(v, value)),
        None => {
            sets.push((port.to_string(), value));
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "\
# a comment
node osc audio.saw freq=110 level=0.4
node lp audio.lowpass   # trailing comment
node out audio.out
wire osc.audio -> lp.audio
wire lp.audio -> out.audio
set lp.cutoff 800
";

    #[test]
    fn reads_a_patch() {
        let p = Patch::parse(TEXT).unwrap();
        assert_eq!(p.nodes.len(), 3);
        assert_eq!(p.wires.len(), 2);
        assert_eq!(
            p.node("lp").unwrap().sets,
            [("cutoff".to_string(), Const::Number(800.0))]
        );
    }

    #[test]
    fn reports_every_bad_line() {
        let errors =
            Patch::parse("node a\nwire a.x -> b.y\nfrob\nnode ok k\nnode ok k").unwrap_err();
        let lines: Vec<usize> = errors.iter().map(|e| e.line).collect();
        assert_eq!(lines, [1, 2, 3, 5]);
    }

    #[test]
    fn printing_then_parsing_is_the_same_patch() {
        let p = Patch::parse(TEXT).unwrap();
        let text: Vec<String> = p.ops().iter().map(|op| op.to_string()).collect();
        assert_eq!(Patch::parse(&text.join("\n")).unwrap(), p);
    }

    #[test]
    fn every_op_is_undone_by_its_inverse() {
        let start = Patch::parse(TEXT).unwrap();
        let edits = [
            "node extra audio.gain gain=2",
            "set osc.freq 220",
            "set lp.resonance 0.3",
            "unset lp.cutoff",
            "unwire out.audio",
            "wire osc.audio -> extra.audio",
            "del lp",
            "del osc",
        ];
        let mut p = start.clone();
        let mut undo: Vec<Vec<Op>> = Vec::new();
        for line in edits {
            let op = Op::parse(line).unwrap().unwrap();
            undo.push(p.apply(&op).unwrap());
        }
        assert_ne!(p, start);
        for ops in undo.iter().rev() {
            for op in ops {
                p.apply(op).unwrap();
            }
        }
        // Undo restores the same graph. Order inside the lists may differ.
        let sorted = |p: &Patch| {
            let mut nodes: Vec<String> = p
                .nodes
                .iter()
                .map(|n| {
                    let mut sets = n.sets.clone();
                    sets.sort_by(|a, b| a.0.cmp(&b.0));
                    format!("{} {} {sets:?}", n.id, n.kind)
                })
                .collect();
            let mut wires: Vec<String> = p
                .wires
                .iter()
                .map(|w| format!("{} {}", w.from, w.to))
                .collect();
            nodes.sort();
            wires.sort();
            (nodes, wires)
        };
        assert_eq!(sorted(&p), sorted(&start));
    }

    #[test]
    fn a_failed_op_changes_nothing() {
        let mut p = Patch::parse(TEXT).unwrap();
        let before = p.clone();
        for line in [
            "node osc audio.saw",
            "wire osc.audio -> lp.audio",
            "del nope",
            "unwire osc.freq",
            "unset osc.pan",
        ] {
            let op = Op::parse(line).unwrap().unwrap();
            assert!(p.apply(&op).is_err(), "{line} should fail");
            assert_eq!(p, before);
        }
    }

    #[test]
    fn text_and_colour_values_survive_a_round_trip() {
        let text = "node say text.join a=\"a red fox # not a comment\" b=\"say \\\"hi\\\"\\n\" # comment\nnode lamp light.par colour=1,0.5,0 dim=0.25,0.5,1,0.5\nset say.b \"x y\"";
        let patch = Patch::parse(text).unwrap();
        let say = patch.node("say").unwrap();
        assert_eq!(
            say.sets[0].1,
            Const::Text("a red fox # not a comment".into())
        );
        assert_eq!(say.sets[1].1, Const::Text("x y".into()));
        let lamp = patch.node("lamp").unwrap();
        assert_eq!(lamp.sets[0].1, Const::Colour([1.0, 0.5, 0.0, 1.0]));
        assert_eq!(lamp.sets[1].1, Const::Colour([0.25, 0.5, 1.0, 0.5]));
        let written: Vec<String> = patch.ops().iter().map(ToString::to_string).collect();
        let again = Patch::parse(&written.join("\n")).unwrap();
        assert_eq!(again, patch);
        let tricky = Const::Text("say \"hi\"\\\n".into());
        assert_eq!(Const::parse(&tricky.to_string()).unwrap(), tricky);
        for bad in [
            "node a k t=\"open",
            "node a k t=\"a\"b",
            "node a k c=1,2",
            "node a k c=1,x,3",
        ] {
            assert!(Patch::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_value_text_cannot_carry_is_refused() {
        let mut patch = Patch::parse("node a gain").unwrap();
        let before = patch.ops();
        let port = PortRef::parse("a.gain").unwrap();
        for value in [
            Const::Number(f32::NAN),
            Const::Number(f32::INFINITY),
            Const::Colour([0.0, f32::NAN, 0.0, 1.0]),
        ] {
            assert!(patch
                .apply(&Op::Set {
                    port: port.clone(),
                    value: value.clone(),
                })
                .is_err());
            let node = Op::Node {
                id: "b".into(),
                kind: "gain".into(),
                sets: vec![("gain".into(), value)],
            };
            assert!(patch.apply(&node).is_err());
        }
        assert_eq!(patch.ops(), before);
    }

    #[test]
    fn a_blob_names_bytes_by_their_hash_and_is_written_back_as_it_was_read() {
        let hex = "e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c";
        let patch = Patch::parse(&alloc::format!(
            "node kick audio.sample sample=blob:{hex}:kick.wav\nnode hat audio.sample\nset hat.sample blob:{hex}"
        ))
        .unwrap();
        let ops: alloc::vec::Vec<alloc::string::String> = patch
            .ops()
            .iter()
            .map(alloc::string::ToString::to_string)
            .collect();
        assert_eq!(
            ops,
            [
                alloc::format!("node kick audio.sample sample=blob:{hex}:kick.wav"),
                alloc::format!("node hat audio.sample sample=blob:{hex}"),
            ]
        );
        let Const::Blob { hash, name } = &patch.nodes[0].sets[0].1 else {
            panic!("not a blob");
        };
        assert_eq!(crate::hash::hex(hash), hex);
        assert_eq!(name, "kick.wav");
        assert_eq!(patch.nodes[0].sets[0].1.type_name(), "bytes");
        // A name its text form cannot carry is refused when it is set too.
        let mut held = patch.clone();
        for name in ["a name", "a/b"] {
            let set = Op::Set {
                port: PortRef::parse("kick.sample").unwrap(),
                value: Const::Blob {
                    hash: *hash,
                    name: name.into(),
                },
            };
            assert!(held.apply(&set).is_err(), "{name}");
        }
        let set = Op::Set {
            port: PortRef::parse("kick.sample").unwrap(),
            value: Const::Blob {
                hash: *hash,
                name: "snare.wav".into(),
            },
        };
        assert!(held.apply(&set).is_ok());
        for wrong in [
            "blob:12ab",
            &alloc::format!("blob:{}", hex.to_uppercase()),
            &alloc::format!("blob:{hex}:a name"),
            &alloc::format!("blob:{hex}:a/b"),
        ] {
            assert!(Const::parse(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_kind_on_the_audio_clock_may_take_a_blob_in_but_not_make_one() {
        use crate::parse_kind;
        assert!(parse_kind("kind t.a\nin sample value bytes\nout audio stream").is_ok());
        let made = parse_kind("kind t.b\nin audio stream\nout copy value bytes").unwrap_err();
        assert!(
            made[0].msg.contains("gives a text, picture or bytes"),
            "{made:?}"
        );
        let hex = "e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c";
        let manifest = alloc::format!("kind t.c\nin sample value bytes default=blob:{hex}");
        let said = parse_kind(&manifest).unwrap_err();
        assert!(said[0].msg.contains("cannot name stored bytes"), "{said:?}");
    }

    fn kinds() -> Kinds {
        [
            "kind audio.saw\nin freq value\nin level value\nout audio stream",
            "kind audio.noise\nin level value\nin seed value\nout audio stream",
            "kind ctl.lfo\nin rate value\nout value value",
            "kind audio.lowpass\nin audio stream\nin cutoff value\nout audio stream",
            "kind ctl.step\nin cutoff value text\nout audio value",
            "kind audio.out\nin audio stream",
        ]
        .into_iter()
        .map(|text| {
            let kind = crate::parse_kind(text).unwrap();
            (kind.id.clone(), kind)
        })
        .collect()
    }

    const SWAP: &str = "\
node osc audio.saw freq=110 level=0.4
node mod ctl.lfo
node lp audio.lowpass cutoff=800
node out audio.out
wire osc.audio -> lp.audio
wire mod.value -> osc.freq
wire lp.audio -> out.audio
";

    #[test]
    fn a_kind_swap_keeps_the_id_place_and_what_fits() {
        let kinds = kinds();
        let mut p = Patch::parse(SWAP).unwrap();
        let before = p.clone();
        let swap = Op::parse("kind osc audio.noise").unwrap().unwrap();
        assert_eq!(swap.to_string(), "kind osc audio.noise");
        let (dropped, undo) = p.apply_with(&swap, &kinds).unwrap();
        // The level is kept, the freq value and the wire into it dropped, and
        // the audio wire out kept: noise has a level and an audio output.
        assert_eq!(
            dropped.iter().map(ToString::to_string).collect::<Vec<_>>(),
            ["unset osc.freq", "unwire osc.freq"]
        );
        let osc = &p.nodes[0];
        assert_eq!((osc.id.as_str(), osc.kind.as_str()), ("osc", "audio.noise"));
        assert_eq!(osc.sets, [("level".to_string(), Const::Number(0.4))]);
        assert_eq!(p.wires.len(), 2);
        // Undone: the old kind first, then what was dropped.
        assert_eq!(
            undo.iter().map(ToString::to_string).collect::<Vec<_>>(),
            [
                "kind osc audio.saw",
                "set osc.freq 110",
                "wire mod.value -> osc.freq"
            ]
        );
        for op in &undo {
            p.apply_with(op, &kinds).unwrap();
        }
        // The same patch, a value put back last among its node's.
        let sorted = |p: &Patch| {
            let mut nodes = p.nodes.clone();
            for n in &mut nodes {
                n.sets.sort_by(|a, b| a.0.cmp(&b.0));
            }
            nodes
        };
        assert_eq!(sorted(&p), sorted(&before));
        let mut wires = p.wires.clone();
        wires.sort_by_key(|w| w.to.to_string());
        let mut was = before.wires.clone();
        was.sort_by_key(|w| w.to.to_string());
        assert_eq!(wires, was);
    }

    #[test]
    fn a_port_of_the_same_name_and_another_type_is_dropped() {
        let kinds = kinds();
        let mut p = Patch::parse(SWAP).unwrap();
        // ctl.step has a `cutoff` that takes text and an `audio` output that
        // is a value: neither fits what the lowpass had.
        let (dropped, _) = p
            .apply_with(&Op::parse("kind lp ctl.step").unwrap().unwrap(), &kinds)
            .unwrap();
        assert_eq!(
            dropped.iter().map(ToString::to_string).collect::<Vec<_>>(),
            ["unset lp.cutoff", "unwire lp.audio", "unwire out.audio"]
        );
    }

    #[test]
    fn a_kind_line_is_one_line_and_reads_back_the_same() {
        let kinds = kinds();
        let text = alloc::format!("{SWAP}kind osc audio.noise\n");
        let read = Patch::parse_with(&text, &kinds).unwrap();
        let mut made = Patch::parse(SWAP).unwrap();
        made.apply_with(&Op::parse("kind osc audio.noise").unwrap().unwrap(), &kinds)
            .unwrap();
        assert_eq!(read, made);
        // Without the kinds a patch keeps everything: only the kind changes.
        let blind = Patch::parse(&text).unwrap();
        assert_eq!(blind.nodes[0].kind, "audio.noise");
        assert_eq!(blind.nodes[0].sets.len(), 2);
        // A kind no one knows drops nothing, and does not compile.
        let mut p = Patch::parse(SWAP).unwrap();
        let (dropped, _) = p
            .apply_with(&Op::parse("kind osc no.such").unwrap().unwrap(), &kinds)
            .unwrap();
        assert!(dropped.is_empty());
        assert!(crate::compile(&p, &kinds).is_err());
        assert!(p
            .apply(&Op::parse("kind nobody audio.saw").unwrap().unwrap())
            .is_err());
        for bad in ["kind osc", "kind osc a b", "kind a.b! x"] {
            assert!(Op::parse(bad).is_err(), "{bad}");
        }
    }

    /// Ops of every kind, some of which fail on the patch they meet: made
    /// from a seed, the same each run.
    fn mixed_ops(seed: u64, count: usize) -> Vec<Op> {
        let mut state = seed;
        let mut next = move |n: u64| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) % n
        };
        (0..count)
            .map(|_| {
                let id = format!("n{}", next(12));
                let other = format!("n{}", next(12));
                let line = match next(9) {
                    0 | 1 => format!("node {id} k a={}", next(5)),
                    2 => format!("del {id}"),
                    3 => format!("set {id}.a {}", next(7)),
                    4 => format!("set {id}.b \"t{}\"", next(3)),
                    5 => format!("unset {id}.a"),
                    6 => format!("wire {id}.out -> {other}.in{}", next(2)),
                    7 => format!("unwire {other}.in{}", next(2)),
                    _ => format!("kind {id} k{}", next(2)),
                };
                Op::parse(&line).unwrap().unwrap()
            })
            .collect()
    }

    #[test]
    fn ops_applied_together_do_what_they_do_one_by_one() {
        for seed in 0..200 {
            let ops = mixed_ops(seed, 60);
            // One by one, each that fails left out; then the same ops that
            // applied, together, from the same start.
            let mut one = Patch::parse("node n0 k\nnode n1 k\nwire n0.out -> n1.in0").unwrap();
            let start = one.clone();
            let (mut took, mut undo) = (Vec::new(), Vec::new());
            for op in &ops {
                if let Ok(back) = one.apply(op) {
                    took.push(op.clone());
                    undo.splice(0..0, back);
                }
            }
            let mut all = start.clone();
            assert_eq!(all.apply_all(&took), Ok(undo.clone()), "seed {seed}");
            assert_eq!(all, one, "seed {seed}");
            // Undone, together, it is the patch it was, but for the order
            // of what was deleted and made again.
            all.apply_all(&undo).unwrap();
            let sorted = |p: &Patch| {
                let mut ops: Vec<String> = p.ops().iter().map(ToString::to_string).collect();
                ops.sort();
                ops
            };
            assert_eq!(sorted(&all), sorted(&start), "seed {seed}");
        }
    }

    #[test]
    fn ops_that_fail_together_leave_the_patch_exactly_as_it_was() {
        let mut refused = 0;
        for seed in 0..200 {
            let ops = mixed_ops(seed, 40);
            let mut patch =
                Patch::parse("node n0 k a=1\nnode n1 k\nnode n2 k\nwire n0.out -> n1.in0").unwrap();
            let start = patch.clone();
            let mut one = start.clone();
            let first_bad = ops.iter().position(|op| one.apply(op).is_err());
            match (patch.apply_all(&ops), first_bad) {
                (Err((at, e)), Some(bad)) => {
                    refused += 1;
                    assert_eq!(at, bad, "seed {seed}");
                    let mut again = start.clone();
                    again.apply_all(&ops[..at]).unwrap();
                    assert_eq!(Err(e), again.apply(&ops[at]), "seed {seed}");
                    assert_eq!(patch, start, "seed {seed}: the patch changed");
                }
                (Ok(_), None) => assert_eq!(patch, one, "seed {seed}"),
                (got, want) => panic!("seed {seed}: {got:?}, the first bad op is {want:?}"),
            }
        }
        assert!(refused > 100, "only {refused} of the batches were refused");
    }

    #[test]
    fn a_large_patch_is_read_and_emptied_in_a_time_in_proportion_to_it() {
        // Fifty thousand nodes: looked for one by one in the list, reading
        // them would compare ids more than a billion times.
        let count = 50_000;
        let text: String = (0..count)
            .map(|i| format!("node n{i} k a={i}\nset n{i}.a 1\n"))
            .collect();
        let mut patch = Patch::parse(&text).unwrap();
        assert_eq!(patch.nodes.len(), count);
        let gone: Vec<Op> = (0..count)
            .map(|i| Op::Del {
                id: format!("n{i}"),
            })
            .collect();
        let undo = patch.apply_all(&gone).unwrap();
        assert!(patch.nodes.is_empty());
        assert_eq!(undo.len(), count);
        // The last deleted is made again first.
        assert_eq!(undo[0].to_string(), format!("node n{} k a=1", count - 1));
    }

    #[test]
    fn a_small_batch_on_a_large_patch_indexes_only_touched_nodes() {
        let count = 50_000;
        let mut patch = Patch::default();
        patch.nodes.reserve(count);
        for i in 0..count {
            patch.nodes.push(Node {
                id: format!("n{i}"),
                kind: "note".into(),
                sets: vec![("key".into(), Const::Number(60.0))],
            });
        }
        // 50 ops touching existing nodes + creating/updating/deleting a new node.
        let mut ops = Vec::with_capacity(53);
        for i in 0..50 {
            ops.push(Op::Set {
                port: PortRef {
                    node: format!("n{}", i * 997),
                    port: "key".into(),
                },
                value: Const::Number(64.0),
            });
        }
        ops.push(Op::Node {
            id: "fresh".into(),
            kind: "note".into(),
            sets: vec![("key".into(), Const::Number(72.0))],
        });
        ops.push(Op::Del { id: "fresh".into() });
        ops.push(Op::Node {
            id: "fresh".into(),
            kind: "note".into(),
            sets: vec![("key".into(), Const::Number(74.0))],
        });
        let undo = patch.apply_all(&ops).unwrap();
        assert_eq!(patch.nodes.len(), count + 1);
        assert_eq!(patch.node("n997").unwrap().sets[0].1, Const::Number(64.0));
        assert_eq!(patch.node("fresh").unwrap().sets[0].1, Const::Number(74.0));
        // Rollback via undo restores exact initial state.
        patch.apply_all(&undo).unwrap();
        assert_eq!(patch.nodes.len(), count);
        assert_eq!(patch.node("n997").unwrap().sets[0].1, Const::Number(60.0));
        assert!(patch.node("fresh").is_none());
        // Failed batch leaves patch untouched.
        let mut bad = ops[..20].to_vec();
        bad.push(Op::Del {
            id: "missing".into(),
        });
        assert!(patch.apply_all(&bad).is_err());
        assert_eq!(patch.node("n997").unwrap().sets[0].1, Const::Number(60.0));
    }
}
