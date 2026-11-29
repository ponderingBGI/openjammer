//! Patches and the ops that change them.
//!
//! A patch file is a list of ops, one per line. Reading a patch is applying
//! its ops in order, so the file format and the edit language are one thing.

use crate::text::{is_name, key_value, number, words, Error};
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
    fn parse(word: &str) -> Result<PortRef, Error> {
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
    pub sets: Vec<(String, f32)>,
}

/// A connection from one output to one input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wire {
    /// The output the data comes from.
    pub from: PortRef,
    /// The input it goes to. An input has at most one wire.
    pub to: PortRef,
}

/// One change to a patch. These six are the only way a patch changes.
#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    /// `node <id> <kind> [port=value ...]`: add a node.
    Node {
        /// New node's id.
        id: String,
        /// Its kind.
        kind: String,
        /// Initial values for value inputs.
        sets: Vec<(String, f32)>,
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
        value: f32,
    },
    /// `unset <node.port>`: return a value input to its kind's default.
    Unset {
        /// The input.
        port: PortRef,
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
                    let v = number(v)
                        .ok_or_else(|| Error::new(format!("'{k}' needs a number, found '{v}'")))?;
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
                value: number(value)
                    .ok_or_else(|| Error::new(format!("set needs a number, found '{value}'")))?,
            },
            ["set", ..] => return Err(Error::new("expected: set <node.port> <value>")),
            ["unset", port] => Op::Unset {
                port: PortRef::parse(port)?,
            },
            ["unset", ..] => return Err(Error::new("expected: unset <node.port>")),
            [other, ..] => {
                return Err(Error::new(format!(
                    "unknown op '{other}' (expected node, del, wire, unwire, set or unset)"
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
        }
    }
}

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
        for (i, line) in text.lines().enumerate() {
            let applied =
                Op::parse(line).and_then(|op| op.map_or(Ok(()), |op| patch.apply(&op).map(|_| ())));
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

    /// Apply one op. On success returns the ops that undo it, in the order to
    /// apply them. On failure the patch is unchanged.
    pub fn apply(&mut self, op: &Op) -> Result<Vec<Op>, Error> {
        match op {
            Op::Node { id, kind, sets } => {
                if self.node(id).is_some() {
                    return Err(Error::new(format!("node '{id}' already exists")));
                }
                let mut node = Node {
                    id: id.clone(),
                    kind: kind.clone(),
                    sets: Vec::new(),
                };
                for (port, value) in sets {
                    finite(port, *value)?;
                    put(&mut node.sets, port, *value);
                }
                self.nodes.push(node);
                Ok(vec![Op::Del { id: id.clone() }])
            }
            Op::Del { id } => {
                let at = self.index(id)?;
                let node = self.nodes.remove(at);
                let mut undo = vec![Op::Node {
                    id: node.id,
                    kind: node.kind,
                    sets: node.sets,
                }];
                let (gone, kept) = core::mem::take(&mut self.wires)
                    .into_iter()
                    .partition(|w| w.from.node == *id || w.to.node == *id);
                self.wires = kept;
                undo.extend(Vec::into_iter(gone).map(Op::Wire));
                Ok(undo)
            }
            Op::Wire(wire) => {
                self.index(&wire.from.node)?;
                self.index(&wire.to.node)?;
                if let Some(old) = self.wires.iter().find(|w| w.to == wire.to) {
                    return Err(Error::new(format!(
                        "input '{}' is already wired from '{}' (unwire it first, or add a mix node)",
                        wire.to, old.from
                    )));
                }
                self.wires.push(wire.clone());
                Ok(vec![Op::Unwire {
                    to: wire.to.clone(),
                }])
            }
            Op::Unwire { to } => {
                let at = self
                    .wires
                    .iter()
                    .position(|w| w.to == *to)
                    .ok_or_else(|| Error::new(format!("input '{to}' has no wire")))?;
                Ok(vec![Op::Wire(self.wires.remove(at))])
            }
            Op::Set { port, value } => {
                let at = self.index(&port.node)?;
                finite(&port.port, *value)?;
                let old = put(&mut self.nodes[at].sets, &port.port, *value);
                Ok(vec![match old {
                    Some(value) => Op::Set {
                        port: port.clone(),
                        value,
                    },
                    None => Op::Unset { port: port.clone() },
                }])
            }
            Op::Unset { port } => {
                let at = self.index(&port.node)?;
                let sets = &mut self.nodes[at].sets;
                let i = sets
                    .iter()
                    .position(|(k, _)| *k == port.port)
                    .ok_or_else(|| Error::new(format!("'{port}' has no set value")))?;
                let (_, value) = sets.remove(i);
                Ok(vec![Op::Set {
                    port: port.clone(),
                    value,
                }])
            }
        }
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

    fn index(&self, id: &str) -> Result<usize, Error> {
        self.nodes
            .iter()
            .position(|n| n.id == id)
            .ok_or_else(|| Error::new(format!("no node named '{id}'")))
    }
}

/// A patch holds only numbers its text form can carry.
fn finite(port: &str, value: f32) -> Result<(), Error> {
    if value.is_finite() {
        Ok(())
    } else {
        Err(Error::new(format!("{port}={value} is not a finite number")))
    }
}

/// Set `port` in a node's values, returning what it held before.
fn put(sets: &mut Vec<(String, f32)>, port: &str, value: f32) -> Option<f32> {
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
        assert_eq!(p.node("lp").unwrap().sets, [("cutoff".to_string(), 800.0)]);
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
    fn a_value_text_cannot_carry_is_refused() {
        let mut patch = Patch::parse("node a gain").unwrap();
        let before = patch.ops();
        let port = PortRef::parse("a.gain").unwrap();
        for value in [f32::NAN, f32::INFINITY] {
            assert!(patch
                .apply(&Op::Set {
                    port: port.clone(),
                    value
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
}
