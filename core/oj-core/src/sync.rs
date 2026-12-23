//! Merging the edits of several peers into one patch.
//!
//! Every op gets a [`Stamp`] when it is made: a time, a counter and the name
//! of the peer that made it. A [`Doc`] is the set of stamped ops a peer knows,
//! and [`Doc::patch`] reads the patch out of that set. The answer depends on
//! the set alone, never on the order the ops arrived in, so two peers that
//! have seen the same ops hold the same patch.
//!
//! The rules:
//!
//! - **Nodes are an add-wins set.** A `del` names the additions it removes:
//!   the ones its author had seen. A `node` made at the same moment elsewhere
//!   is not among them and survives.
//! - **An input has two slots**, one for its wire and one for its constant,
//!   as in a patch. In each slot the op with the highest stamp wins.
//! - **An op is about the node it was made on.** A `set`, `unset`, `wire` or
//!   `unwire` names the additions of its node, and a `wire` those of its
//!   source too. When they are all removed the op has no effect, and it has
//!   none on a later node that takes the same id.
//!
//! The merged patch always exists, but it may not compile: two wires that are
//! each fine can close a loop. Whoever runs the patch keeps the last one that
//! compiled until an op mends it.

use crate::order::{gathered, sort_by_key};
use crate::patch::{finite, Node, Op, Patch, PortRef, Wire};
use crate::text::{is_name, Const, Error};
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

/// When an op was made and by whom. Stamps are ordered by time, then counter,
/// then peer, so any two differ and every peer orders them alike.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Stamp {
    /// Milliseconds since 1970 on the author's clock, never behind a stamp
    /// the author had seen.
    pub time: u64,
    /// Tells apart the ops of one millisecond.
    pub count: u32,
    /// The author's name.
    pub peer: String,
}

impl Stamp {
    /// Read `<time>.<count>@<peer>`.
    pub fn parse(word: &str) -> Result<Stamp, Error> {
        let read = || {
            let (clock, peer) = word.split_once('@')?;
            let (time, count) = clock.split_once('.')?;
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            (digits(time) && digits(count) && is_name(peer)).then_some(())?;
            Some(Stamp {
                time: time.parse().ok()?,
                count: count.parse().ok()?,
                peer: peer.to_string(),
            })
        };
        read().ok_or_else(|| {
            Error::new(format!(
                "expected a stamp <time>.<count>@<peer>, found '{word}'"
            ))
        })
    }
}

impl fmt::Display for Stamp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}@{}", self.time, self.count, self.peer)
    }
}

/// A peer's clock: it hands out stamps that are later than every stamp the
/// peer has made or seen, even when its wall clock is behind.
#[derive(Debug, Clone)]
pub struct Clock {
    time: u64,
    count: u32,
    peer: String,
}

impl Clock {
    /// A clock for the peer of this name, or `None` if the name has
    /// characters a stamp cannot carry.
    pub fn new(peer: &str) -> Option<Clock> {
        is_name(peer).then(|| Clock {
            time: 0,
            count: 0,
            peer: peer.to_string(),
        })
    }

    /// Take note of a stamp made elsewhere.
    pub fn see(&mut self, stamp: &Stamp) {
        if (stamp.time, stamp.count) > (self.time, self.count) {
            (self.time, self.count) = (stamp.time, stamp.count);
        }
    }

    /// The stamp for a new op. `now` is the wall clock in milliseconds.
    pub fn tick(&mut self, now: u64) -> Stamp {
        if now > self.time {
            (self.time, self.count) = (now, 0);
        } else {
            self.count += 1;
        }
        Stamp {
            time: self.time,
            count: self.count,
            peer: self.peer.clone(),
        }
    }
}

/// An op with its stamp and the node additions it is about.
#[derive(Debug, Clone, PartialEq)]
pub struct Stamped {
    /// When it was made and by whom.
    pub stamp: Stamp,
    /// For `del`, the additions it removes. For `set`, `unset`, `wire` and
    /// `unwire`, the additions of the node whose input it changes. Empty for
    /// `node`, which is an addition itself.
    pub about: Vec<Stamp>,
    /// For `wire`, the additions of the node the wire comes from.
    pub from: Vec<Stamp>,
    /// The op.
    pub op: Op,
}

fn list(word: &str) -> Result<Vec<Stamp>, Error> {
    if word == "-" {
        return Ok(Vec::new());
    }
    word.split(',').map(Stamp::parse).collect()
}

fn write_list(f: &mut fmt::Formatter<'_>, stamps: &[Stamp]) -> fmt::Result {
    if stamps.is_empty() {
        return write!(f, " -");
    }
    for (i, stamp) in stamps.iter().enumerate() {
        write!(f, "{}{stamp}", if i == 0 { ' ' } else { ',' })?;
    }
    Ok(())
}

impl Stamped {
    /// Read one line of a log: the stamp, the lists of additions the op is
    /// about (stamps joined by commas, or `-` for none), then the op as it is
    /// written in a patch. Returns `Ok(None)` for a blank or comment line.
    ///
    /// ```text
    /// 1764753600000.0@anna node osc audio.saw freq=110
    /// 1764753600001.0@anna 1764753600000.0@anna set osc.freq 220
    /// ```
    pub fn parse(line: &str) -> Result<Option<Stamped>, Error> {
        let mut rest = line.trim_start();
        if rest.is_empty() || rest.starts_with('#') {
            return Ok(None);
        }
        let mut heads: Vec<&str> = Vec::new();
        let lists = loop {
            let word = rest.split_whitespace().next().unwrap_or("");
            let lists = match word {
                "node" => Some(0),
                "del" | "set" | "unset" | "unwire" | "kind" => Some(1),
                "wire" => Some(2),
                _ => None,
            };
            if let Some(lists) = lists {
                break lists;
            }
            if word.is_empty() || heads.len() == 3 {
                return Err(Error::new(
                    "expected: <stamp> [<about>] [<from>] <op>, with the op as in a patch",
                ));
            }
            heads.push(word);
            rest = rest[word.len()..].trim_start();
        };
        if heads.len() != lists + 1 {
            return Err(Error::new(format!(
                "this op takes a stamp and {lists} list(s) of stamps before it, found {} word(s)",
                heads.len()
            )));
        }
        let op = Op::parse(rest)?.ok_or_else(|| Error::new("expected an op after the stamp"))?;
        if let Op::Node { sets, .. } = &op {
            sets.iter().try_for_each(|(port, v)| finite(port, v))?;
        }
        if let Op::Set { port, value } = &op {
            finite(&port.port, value)?;
        }
        Ok(Some(Stamped {
            stamp: Stamp::parse(heads[0])?,
            about: heads.get(1).map_or(Ok(Vec::new()), |w| list(w))?,
            from: heads.get(2).map_or(Ok(Vec::new()), |w| list(w))?,
            op,
        }))
    }
}

impl fmt::Display for Stamped {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.stamp)?;
        if !matches!(self.op, Op::Node { .. }) {
            write_list(f, &self.about)?;
        }
        if matches!(self.op, Op::Wire(_)) {
            write_list(f, &self.from)?;
        }
        write!(f, " {}", self.op)
    }
}

/// What a write puts in a slot.
enum Put<'a> {
    Value(Option<&'a Const>),
    Wire(Option<(&'a PortRef, &'a [Stamp])>),
}

/// One write to a slot of an input, as it is read out of an op.
struct Write<'a> {
    node: &'a str,
    port: &'a str,
    stamp: &'a Stamp,
    /// Place among the writes of one op, so a node's values keep their order.
    place: usize,
    about: &'a [Stamp],
    put: Put<'a>,
}

fn write<'a>(s: &'a Stamped, port: &'a PortRef, put: Put<'a>) -> Write<'a> {
    Write {
        node: &port.node,
        port: &port.port,
        stamp: &s.stamp,
        place: 0,
        about: &s.about,
        put,
    }
}

/// The slot an op writes, if it is a write on its own: the input and whether
/// it is the wire slot.
fn slot(op: &Op) -> Option<(&PortRef, bool)> {
    match op {
        Op::Set { port, .. } | Op::Unset { port } => Some((port, false)),
        Op::Wire(Wire { to, .. }) | Op::Unwire { to } => Some((to, true)),
        Op::Node { .. } | Op::Del { .. } | Op::Kind { .. } => None,
    }
}

/// Whether `new` makes `old` pointless: the same slot, a later stamp, and
/// about every addition `old` is about. Wherever `old` could count, `new`
/// counts too and wins.
fn covers(new: &Stamped, old: &Stamped) -> bool {
    new.stamp > old.stamp
        && slot(&new.op).is_some()
        && slot(&new.op) == slot(&old.op)
        && old.about.iter().all(|s| new.about.contains(s))
}

/// Every stamped op a peer knows. See the [module](self) for the rules.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Doc {
    ops: BTreeMap<Stamp, Stamped>,
    /// Which ops are about one thing (see [`about`]), so that an edit looks
    /// at those alone and not at the whole log: it is made on the audio
    /// thread of a page.
    of: BTreeMap<String, BTreeSet<Stamp>>,
    /// The additions a `del` has removed.
    removed: BTreeSet<Stamp>,
}

/// What an op adds or writes, by name: a node, a value or the wire into an
/// input. A `del` and a `kind` do neither.
fn about(op: &Op) -> Option<String> {
    match op {
        Op::Node { id, .. } => Some(format!("node {id}")),
        _ => slot(op).map(|(port, wire)| format!("{} {port}", if wire { "wire" } else { "set" })),
    }
}

impl Doc {
    /// A doc with no ops.
    pub fn new() -> Doc {
        Doc::default()
    }

    /// Read a log: one stamped op a line. Every bad line is reported.
    pub fn parse(text: &str) -> Result<Doc, Vec<Error>> {
        let mut doc = Doc::new();
        let mut errors = Vec::new();
        for (i, line) in text.lines().enumerate() {
            match Stamped::parse(line) {
                Ok(Some(op)) => drop(doc.merge(op)),
                Ok(None) => {}
                Err(e) => errors.push(e.at(i + 1)),
            }
        }
        if errors.is_empty() {
            Ok(doc)
        } else {
            Err(errors)
        }
    }

    /// The ops, oldest stamp first. Written one a line this is the log, and
    /// two peers that know the same ops write the same log.
    pub fn ops(&self) -> impl Iterator<Item = &Stamped> {
        self.ops.values()
    }

    /// The latest stamp in the doc, for [`Clock::see`].
    pub fn latest(&self) -> Option<&Stamp> {
        self.ops.keys().next_back()
    }

    /// Take in an op from any peer, in any order, any number of times.
    /// Returns whether the doc changed.
    ///
    /// A write that a later write to the same slot makes pointless is not
    /// kept, so moving one control for an hour does not grow the log.
    pub fn merge(&mut self, op: Stamped) -> bool {
        if self.ops.contains_key(&op.stamp) {
            return false;
        }
        if let Some(name) = about(&op.op) {
            let same = self.of.entry(name).or_default();
            // At least one is there when one covers the op, so no empty set stays.
            if same.iter().any(|s| covers(&self.ops[s], &op)) {
                return false;
            }
            same.retain(|s| {
                let gone = covers(&op, &self.ops[s]);
                if gone {
                    self.ops.remove(s);
                }
                !gone
            });
            same.insert(op.stamp.clone());
        }
        if let Op::Del { .. } = op.op {
            self.removed.extend(op.about.iter().cloned());
        }
        self.ops.insert(op.stamp.clone(), op);
        true
    }

    /// Stamp an op made here, on the patch as this doc holds it: the op is
    /// about the additions of its nodes that are alive now. Pass the result
    /// to [`Doc::merge`] and send it to the other peers.
    pub fn stamp(&self, op: &Op, stamp: Stamp) -> Stamped {
        let of = |node: &str| -> Vec<Stamp> {
            let added = self.of.get(&format!("node {node}"));
            let alive = added
                .into_iter()
                .flatten()
                .filter(|s| !self.removed.contains(s));
            alive.cloned().collect()
        };
        let (about, from) = match op {
            Op::Node { .. } => (Vec::new(), Vec::new()),
            Op::Del { id } | Op::Kind { id, .. } => (of(id), Vec::new()),
            Op::Wire(wire) => (of(&wire.to.node), of(&wire.from.node)),
            Op::Unwire { to: port } | Op::Set { port, .. } | Op::Unset { port } => {
                (of(&port.node), Vec::new())
            }
        };
        Stamped {
            stamp,
            about,
            from,
            op: op.clone(),
        }
    }

    /// The additions no `del` has removed: stamp, node id and kind.
    fn alive(&self) -> BTreeMap<&Stamp, (&str, &str)> {
        gathered(self.ops.values().filter_map(|s| match &s.op {
            Op::Node { id, kind, .. } if !self.removed.contains(&s.stamp) => {
                Some((&s.stamp, (id.as_str(), kind.as_str())))
            }
            _ => None,
        }))
    }

    /// The nodes, without their values, in stamp order: a node stands
    /// where its first addition does and has the kind of its latest
    /// addition or `kind` op about one that lives. With them, for each
    /// node whose kind a `kind` op gave, the kind it had before that op.
    fn nodes(&self, alive: &BTreeMap<&Stamp, (&str, &str)>) -> (Vec<Node>, Vec<(String, String)>) {
        let mut nodes: Vec<Node> = Vec::new();
        let mut swapped: Vec<(String, String)> = Vec::new();
        for s in self.ops.values() {
            match &s.op {
                Op::Node { .. } => {
                    let Some((id, kind)) = alive.get(&s.stamp) else {
                        continue;
                    };
                    swapped.retain(|(n, _)| n != id);
                    match nodes.iter_mut().find(|n| n.id == *id) {
                        Some(node) => node.kind = kind.to_string(),
                        None => nodes.push(Node {
                            id: id.to_string(),
                            kind: kind.to_string(),
                            sets: Vec::new(),
                        }),
                    }
                }
                Op::Kind { id, kind } => {
                    let lives = s
                        .about
                        .iter()
                        .any(|a| alive.get(a).is_some_and(|(n, _)| n == id));
                    let Some(node) = nodes.iter_mut().find(|n| n.id == *id).filter(|_| lives)
                    else {
                        continue;
                    };
                    let was = core::mem::replace(&mut node.kind, kind.clone());
                    swapped.retain(|(n, _)| n != id);
                    swapped.push((id.clone(), was));
                }
                _ => {}
            }
        }
        (nodes, swapped)
    }

    /// The patch these ops make, knowing the kinds: a node whose kind a
    /// `kind` op changed keeps only what fits its new kind (see
    /// [`crate::fit`]), whoever set it and whenever. So a value set at the
    /// same time on a port the new kind lacks is dropped, and one on a port
    /// it has alike is kept.
    pub fn patch_with(&self, kinds: &crate::Kinds) -> Patch {
        let mut patch = self.patch();
        for (id, was) in self.nodes(&self.alive()).1 {
            let Some(new) = patch.node(&id).and_then(|n| kinds.get(&n.kind)) else {
                continue;
            };
            for drop in crate::fit(&patch, &id, kinds.get(&was), new) {
                let _ = patch.apply(&drop);
            }
        }
        patch
    }

    /// The patch these ops make.
    ///
    /// A node that was added more than once has the kind of its latest
    /// addition. Nodes are in the order of their first addition, values and
    /// wires in the order they were last written.
    pub fn patch(&self) -> Patch {
        let alive = self.alive();
        let lives = |about: &[Stamp], node: &str| {
            about
                .iter()
                .any(|s| alive.get(s).is_some_and(|(id, _)| *id == node))
        };

        // Each write that counts, and of those the latest in its slot.
        let mut writes: Vec<Write> = Vec::new();
        for s in self.ops.values() {
            let one = |port, put| write(s, port, put);
            match &s.op {
                Op::Node { id, sets, .. } => {
                    writes.extend(sets.iter().enumerate().map(|(place, (port, v))| Write {
                        node: id,
                        port,
                        stamp: &s.stamp,
                        place,
                        about: core::slice::from_ref(&s.stamp),
                        put: Put::Value(Some(v)),
                    }));
                }
                Op::Del { .. } | Op::Kind { .. } => {}
                Op::Set { port, value } => writes.push(one(port, Put::Value(Some(value)))),
                Op::Unset { port } => writes.push(one(port, Put::Value(None))),
                Op::Wire(w) => writes.push(one(&w.to, Put::Wire(Some((&w.from, &s.from))))),
                Op::Unwire { to } => writes.push(one(to, Put::Wire(None))),
            }
        }
        writes.retain(|w| lives(w.about, w.node));
        let mut latest: BTreeMap<(&str, &str, bool), Write> = BTreeMap::new();
        for w in writes {
            let key = (w.node, w.port, matches!(w.put, Put::Wire(_)));
            // Later ops come later in `ops`, and a node's own values do not
            // share a port, so the last write seen for a slot is its latest.
            latest.insert(key, w);
        }
        let mut latest: Vec<Write> = latest.into_values().collect();
        sort_by_key(&mut latest, |w| (w.stamp, w.place));

        let mut nodes = self.nodes(&alive).0;
        let mut wires = Vec::new();
        for w in latest {
            match w.put {
                Put::Value(Some(value)) => {
                    if let Some(node) = nodes.iter_mut().find(|n| n.id == w.node) {
                        node.sets.push((w.port.to_string(), value.clone()));
                    }
                }
                Put::Wire(Some((from, sources))) if lives(sources, &from.node) => {
                    wires.push(Wire {
                        from: from.clone(),
                        to: PortRef {
                            node: w.node.to_string(),
                            port: w.port.to_string(),
                        },
                    });
                }
                Put::Value(None) | Put::Wire(_) => {}
            }
        }
        Patch { nodes, wires }
    }
}

/// [`diff`], for a patch read knowing its kinds ([`Patch::parse_with`]):
/// an `unset` or `unwire` that a `kind` op before it already does is left
/// out, so that the ops read back as the same patch.
pub fn diff_with(from: &Patch, to: &Patch, kinds: &crate::Kinds) -> Vec<Op> {
    let mut patch = from.clone();
    let mut ops: Vec<Op> = diff(from, to)
        .into_iter()
        .filter(|op| patch.apply_with(op, kinds).is_ok())
        .collect();
    // A wire both ends keep can be dropped on the way, by a swap that
    // changes one end before the other's swap makes it fit again: it is
    // made again after them.
    for wire in &to.wires {
        if !patch.wires.contains(wire) {
            let op = Op::Wire(wire.clone());
            if patch.apply_with(&op, kinds).is_ok() {
                ops.push(op);
            }
        }
    }
    ops
}

/// The ops that turn one patch into another, in an order in which each one
/// applies. This is how an edit made in a text editor becomes ops.
///
/// A node whose kind changed is given the new kind with a `kind` op, and
/// keeps its place.
pub fn diff(from: &Patch, to: &Patch) -> Vec<Op> {
    let same = |a: &Node| to.node(&a.id).is_some();
    let stays = |id: &str| from.node(id).is_some_and(same);
    let mut ops: Vec<Op> = Vec::new();
    for node in from.nodes.iter().filter(|n| !same(n)) {
        ops.push(Op::Del {
            id: node.id.clone(),
        });
    }
    for node in to.nodes.iter().filter(|n| !stays(&n.id)) {
        ops.push(Op::Node {
            id: node.id.clone(),
            kind: node.kind.clone(),
            sets: node.sets.clone(),
        });
    }
    for old in from.nodes.iter().filter(|n| same(n)) {
        let Some(new) = to.node(&old.id) else {
            continue;
        };
        if new.kind != old.kind {
            ops.push(Op::Kind {
                id: old.id.clone(),
                kind: new.kind.clone(),
            });
        }
        let port = |name: &str| PortRef {
            node: old.id.clone(),
            port: name.to_string(),
        };
        for (name, _) in &old.sets {
            if !new.sets.iter().any(|(k, _)| k == name) {
                ops.push(Op::Unset { port: port(name) });
            }
        }
        for (name, value) in &new.sets {
            if !old.sets.iter().any(|(k, v)| k == name && v == value) {
                ops.push(Op::Set {
                    port: port(name),
                    value: value.clone(),
                });
            }
        }
    }
    // A wire that touched a removed node went with it.
    let kept: Vec<&Wire> = from
        .wires
        .iter()
        .filter(|w| stays(&w.from.node) && stays(&w.to.node))
        .collect();
    for wire in &kept {
        if !to.wires.contains(*wire) {
            ops.push(Op::Unwire {
                to: wire.to.clone(),
            });
        }
    }
    for wire in &to.wires {
        if !kept.contains(&wire) {
            ops.push(Op::Wire(wire.clone()));
        }
    }
    ops
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op(line: &str) -> Op {
        Op::parse(line).unwrap().unwrap()
    }

    /// A peer for tests: a doc, a clock, and a wall clock that is set by hand.
    struct Peer {
        doc: Doc,
        clock: Clock,
        sent: Vec<Stamped>,
    }

    impl Peer {
        fn new(name: &str) -> Peer {
            Peer {
                doc: Doc::new(),
                clock: Clock::new(name).unwrap(),
                sent: Vec::new(),
            }
        }

        fn does(&mut self, now: u64, line: &str) {
            let stamped = self.doc.stamp(&op(line), self.clock.tick(now));
            assert!(self.doc.merge(stamped.clone()));
            self.sent.push(stamped);
        }

        fn hears(&mut self, other: &Peer) {
            for s in &other.sent {
                self.clock.see(&s.stamp);
                self.doc.merge(s.clone());
            }
        }

        fn text(&self) -> Vec<String> {
            self.doc
                .patch()
                .ops()
                .iter()
                .map(|o| o.to_string())
                .collect()
        }
    }

    #[test]
    fn a_stamp_and_a_log_line_survive_a_round_trip() {
        let mut anna = Peer::new("anna");
        let mut ben = Peer::new("ben.2");
        anna.does(5, "node osc audio.saw freq=110 name=\"a b\"");
        anna.does(5, "node out audio.out");
        ben.hears(&anna);
        ben.does(3, "wire osc.audio -> out.audio");
        ben.does(3, "set osc.freq 220");
        ben.does(9, "unwire out.audio");
        ben.does(9, "unset osc.freq");
        ben.does(9, "del osc");
        anna.hears(&ben);
        let log: Vec<String> = anna.doc.ops().map(|s| s.to_string()).collect();
        assert!(log.contains(&"5.0@anna node osc audio.saw freq=110 name=\"a b\"".to_string()));
        assert!(log.contains(&"9.2@ben.2 5.0@anna del osc".to_string()));
        assert_eq!(Doc::parse(&log.join("\n")).unwrap(), anna.doc);
        for bad in [
            "5.0@anna",
            "5.0@anna del osc",
            "5.0@anna - node a k",
            "5@anna node a k",
            "5.0@an,na node a k",
            "5.0@anna - - set a.x 1",
            "5.0@anna - wire a.x -> b.y",
            "5.0@anna - frob",
            "5.0@anna - set a.x NaN",
        ] {
            assert!(Stamped::parse(bad).is_err(), "{bad}");
        }
        assert_eq!(Stamped::parse("  # a note").unwrap(), None);
    }

    #[test]
    fn a_clock_never_runs_backwards() {
        let mut clock = Clock::new("a").unwrap();
        let first = clock.tick(100);
        let second = clock.tick(100);
        let third = clock.tick(50);
        assert!(first < second && second < third);
        clock.see(&Stamp {
            time: 900,
            count: 7,
            peer: "b".into(),
        });
        let fourth = clock.tick(120);
        assert_eq!((fourth.time, fourth.count), (900, 8));
        assert_eq!(clock.tick(901).count, 0);
        assert!(Clock::new("a b").is_none());
    }

    #[test]
    fn ops_made_in_one_place_give_the_patch_they_give_a_patch() {
        let lines = [
            "node osc audio.saw freq=110 level=0.4",
            "node lp audio.lowpass",
            "node out audio.out",
            "wire osc.audio -> lp.audio",
            "wire lp.audio -> out.audio",
            "set lp.cutoff 800",
            "set osc.freq 220",
            "unset osc.level",
            "node lfo ctl.lfo",
            "wire lfo.out -> lp.cutoff",
            "unwire out.audio",
            "del osc",
            "node osc audio.sine",
            "wire osc.audio -> out.audio",
            "del lfo",
        ];
        let mut patch = Patch::default();
        let mut peer = Peer::new("me");
        for line in lines {
            patch.apply(&op(line)).unwrap();
            peer.does(1, line);
            assert_eq!(diff(&patch, &peer.doc.patch()), [], "after {line}");
            assert_eq!(diff(&peer.doc.patch(), &patch), [], "after {line}");
        }
        // The old node's value and wires did not come back with its id.
        assert_eq!(peer.doc.patch().node("osc").unwrap().sets, []);
        assert_eq!(peer.doc.patch().wires.len(), 1);
    }

    #[test]
    fn a_node_added_while_it_is_deleted_elsewhere_survives() {
        let mut anna = Peer::new("anna");
        let mut ben = Peer::new("ben");
        anna.does(1, "node osc audio.saw freq=110");
        ben.hears(&anna);
        anna.does(2, "del osc");
        ben.does(3, "del osc");
        ben.does(4, "node osc audio.sine freq=330");
        anna.does(9, "node pad audio.saw");
        anna.hears(&ben);
        ben.hears(&anna);
        assert_eq!(anna.text(), ben.text());
        assert_eq!(
            anna.text(),
            ["node osc audio.sine freq=330", "node pad audio.saw"]
        );
    }

    #[test]
    fn the_later_of_two_writes_to_one_input_wins_everywhere() {
        let mut anna = Peer::new("anna");
        let mut ben = Peer::new("ben");
        anna.does(1, "node osc audio.saw");
        anna.does(1, "node lfo ctl.lfo");
        anna.does(1, "node env ctl.env");
        ben.hears(&anna);
        anna.does(10, "set osc.freq 220");
        ben.does(11, "set osc.freq 330");
        anna.does(12, "wire lfo.out -> osc.freq");
        ben.does(13, "wire env.out -> osc.freq");
        anna.does(20, "set osc.level 0.5");
        ben.does(15, "unset osc.level");
        anna.hears(&ben);
        ben.hears(&anna);
        assert_eq!(anna.text(), ben.text());
        assert_eq!(
            anna.text(),
            [
                "node osc audio.saw freq=330 level=0.5",
                "node lfo ctl.lfo",
                "node env ctl.env",
                "wire env.out -> osc.freq",
            ]
        );
    }

    #[test]
    fn an_op_on_a_deleted_node_is_kept_and_does_nothing() {
        let mut anna = Peer::new("anna");
        let mut ben = Peer::new("ben");
        anna.does(1, "node osc audio.saw");
        anna.does(1, "node out audio.out");
        ben.hears(&anna);
        anna.does(2, "del osc");
        ben.does(3, "set osc.freq 330");
        ben.does(3, "wire osc.audio -> out.audio");
        anna.hears(&ben);
        ben.hears(&anna);
        assert_eq!(anna.text(), ["node out audio.out"]);
        assert_eq!(ben.text(), anna.text());
        assert!(anna.doc.ops().any(|s| s.op == op("set osc.freq 330")));
        // A new node of that id starts clean.
        anna.does(4, "node osc audio.saw");
        assert_eq!(anna.text(), ["node out audio.out", "node osc audio.saw"]);
    }

    #[test]
    fn moving_one_control_does_not_grow_the_log() {
        let mut peer = Peer::new("me");
        peer.does(1, "node osc audio.saw freq=110");
        for i in 0..500 {
            peer.does(2 + i, &format!("set osc.freq {}", 200 + i));
        }
        assert_eq!(peer.doc.ops().count(), 2);
        assert_eq!(peer.text(), ["node osc audio.saw freq=699"]);
        // An old write that arrives late is not taken in again.
        let late = peer.sent[3].clone();
        assert!(!peer.doc.merge(late));
    }

    #[test]
    fn diff_gives_ops_that_apply_in_order() {
        let from = Patch::parse(
            "node a k x=1 y=2\nnode b k\nnode c k\nnode d other\nwire a.o -> b.i\nwire b.o -> c.i\nwire a.o -> d.i\nwire d.o -> c.j",
        )
        .unwrap();
        let to = Patch::parse(
            "node a k x=3 z=4\nnode c k\nnode d changed\nnode e k\nwire a.o -> c.i\nwire e.o -> d.i\nwire d.o -> c.j",
        )
        .unwrap();
        for (from, to) in [(&from, &to), (&to, &from), (&from, &from)] {
            let mut patch = from.clone();
            for op in diff(from, to) {
                patch.apply(&op).unwrap_or_else(|e| panic!("{op}: {e}"));
            }
            assert_eq!(diff(&patch, to), []);
            assert_eq!(patch.nodes.len(), to.nodes.len());
            assert_eq!(patch.wires.len(), to.wires.len());
        }
        assert_eq!(diff(&from, &from), []);
    }

    fn kinds() -> crate::Kinds {
        [
            "kind saw\nin freq value\nin level value\nout audio stream",
            "kind sine\nin freq value\nin level value\nin phase value\nout audio stream",
            "kind noise\nin level value\nin seed value\nout audio stream",
            "kind lfo\nout value value",
            "kind out\nin audio stream",
        ]
        .into_iter()
        .map(|text| {
            let kind = crate::parse_kind(text).unwrap();
            (kind.id.clone(), kind)
        })
        .collect()
    }

    #[test]
    fn a_value_set_after_a_swap_on_a_port_only_the_new_kind_has_is_kept() {
        let kinds = kinds();
        let mut anna = Peer::new("anna");
        anna.does(1, "node osc saw");
        anna.does(2, "kind osc sine");
        // A saw has no phase: the set is for the sine, and fits it.
        anna.does(3, "set osc.phase 0.5");
        anna.does(3, "node l lfo");
        anna.does(4, "wire l.value -> osc.phase");
        let merged = anna.doc.patch_with(&kinds);
        assert_eq!(
            merged
                .ops()
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>(),
            [
                "node osc sine phase=0.5",
                "node l lfo",
                "wire l.value -> osc.phase"
            ]
        );
    }

    #[test]
    fn a_kind_swap_and_a_set_made_at_once_merge_by_what_the_new_kind_has() {
        let kinds = kinds();
        for (first, second) in [(1u64, 2u64), (2, 1)] {
            let mut anna = Peer::new("anna");
            let mut ben = Peer::new("ben");
            anna.does(1, "node osc saw freq=110 level=0.5");
            anna.does(1, "node out out");
            anna.does(1, "wire osc.audio -> out.audio");
            ben.hears(&anna);
            // Anna swaps the saw for noise, which has a level and no freq,
            // and drops its freq as a served patch would.
            anna.does(10 + first, "kind osc noise");
            anna.does(10 + first, "unset osc.freq");
            // At the same moment Ben sets both, not knowing.
            ben.does(10 + second, "set osc.freq 220");
            ben.does(10 + second, "set osc.level 0.25");
            anna.hears(&ben);
            ben.hears(&anna);
            assert_eq!(anna.doc, ben.doc);
            let merged = anna.doc.patch_with(&kinds);
            // The kind and the wire stay, the level Ben set is kept (noise
            // has one), and his freq is dropped (it has none), whichever
            // came later.
            assert_eq!(
                merged
                    .ops()
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>(),
                [
                    "node osc noise level=0.25",
                    "node out out",
                    "wire osc.audio -> out.audio",
                ],
                "{first} {second}"
            );
            // The swap is one op in the log, about the node it was made on.
            let swaps: Vec<&Stamped> = anna
                .doc
                .ops()
                .filter(|s| matches!(s.op, Op::Kind { .. }))
                .collect();
            assert_eq!(swaps.len(), 1);
            let line = swaps[0].to_string();
            assert_eq!(Stamped::parse(&line).unwrap().unwrap(), *swaps[0]);
        }
    }

    #[test]
    fn a_swap_on_a_deleted_node_does_nothing() {
        let mut anna = Peer::new("anna");
        let mut ben = Peer::new("ben");
        anna.does(1, "node osc saw");
        ben.hears(&anna);
        anna.does(2, "del osc");
        ben.does(3, "kind osc sine");
        anna.hears(&ben);
        ben.hears(&anna);
        assert_eq!(anna.text(), Vec::<String>::new());
        // A node added again later is not swapped by it.
        anna.does(4, "node osc saw");
        assert_eq!(anna.text(), ["node osc saw"]);
    }

    #[test]
    fn diff_gives_a_swapped_node_a_kind_op_and_keeps_its_place() {
        let kinds = kinds();
        let from = Patch::parse(
            "node osc saw freq=110 level=0.5\nnode l lfo\nnode out out\nwire osc.audio -> out.audio\nwire l.value -> osc.freq",
        )
        .unwrap();
        let mut to = from.clone();
        let (dropped, _) = to.apply_with(&op("kind osc noise"), &kinds).unwrap();
        assert_eq!(dropped, [op("unset osc.freq"), op("unwire osc.freq")]);
        let ops = diff(&from, &to);
        assert_eq!(ops[0], op("kind osc noise"));
        // Read back knowing the kinds, the kind op already drops what does
        // not fit: those ops are left out of what is written.
        let written = diff_with(&from, &to, &kinds);
        assert_eq!(written, [op("kind osc noise")]);
        let mut text: Vec<String> = from.ops().iter().map(ToString::to_string).collect();
        text.extend(written.iter().map(ToString::to_string));
        assert_eq!(Patch::parse_with(&text.join("\n"), &kinds).unwrap(), to);
        assert_eq!(to.nodes[0].id, "osc");
    }

    #[test]
    fn a_wire_both_swaps_keep_is_written_again_when_a_swap_drops_it() {
        let mut kinds = kinds();
        for text in ["kind ctl\nout audio value", "kind meter\nin audio value"] {
            let kind = crate::parse_kind(text).unwrap();
            kinds.insert(kind.id.clone(), kind);
        }
        let from = Patch::parse("node a saw\nnode b out\nwire a.audio -> b.audio").unwrap();
        // The same wire, between value ports now: the first swap alone
        // drops it, the second makes it fit again.
        let to = Patch::parse("node a ctl\nnode b meter\nwire a.audio -> b.audio").unwrap();
        let written = diff_with(&from, &to, &kinds);
        let mut text: Vec<String> = from.ops().iter().map(ToString::to_string).collect();
        text.extend(written.iter().map(ToString::to_string));
        assert_eq!(
            Patch::parse_with(&text.join("\n"), &kinds).unwrap(),
            to,
            "{written:?}"
        );
        // Swaps that keep the wire's ports as they are write no wire again.
        let to = Patch::parse("node a sine\nnode b out\nwire a.audio -> b.audio").unwrap();
        assert_eq!(diff_with(&from, &to, &kinds), [op("kind a sine")]);
    }
}
