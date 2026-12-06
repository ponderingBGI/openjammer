//! Patches and the ops that change them.
//!
//! A patch file is a list of ops, one per line. Reading a patch is applying
//! its ops in order, so the file format and the edit language are one thing.

use crate::kind::{KindSpec, Kinds, PortSpec};
use crate::text::{is_name, key_value, words, Const, Error};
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
        match op {
            Op::Kind { id, kind } => {
                let at = self.index(id)?;
                let old = core::mem::replace(&mut self.nodes[at].kind, kind.clone());
                Ok(vec![Op::Kind {
                    id: id.clone(),
                    kind: old,
                }])
            }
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
                    finite(port, value)?;
                    put(&mut node.sets, port, value.clone());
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
                finite(&port.port, value)?;
                let old = put(&mut self.nodes[at].sets, &port.port, value.clone());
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
    if let Const::Blob { name, .. } = value {
        if !name.is_empty() && !crate::text::is_name(name) {
            return Err(Error::new(format!(
                "{port}: the name after a blob's hash is letters, digits, '.', '_' and '-' \
                 (found '{name}')"
            )));
        }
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
}
