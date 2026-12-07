//! Groups: some nodes of a patch made into a kind made of a patch, and such
//! a node made into its nodes again.
//!
//! Grouping moves the chosen nodes and the wires among them inside a new
//! kind. Each wire that crossed the edge of the group becomes a port of that
//! kind: a wire into a chosen node an input that leads to it, a wire out of
//! one an output that comes from it. One node of the new kind takes the
//! nodes' place, and the crossing wires come to it. The layout keeps where
//! things stood: the places of the nodes go inside with them, and the new
//! node stands where the node nearest the group's top left stood.
//!
//! These are plain functions over a patch, its layout and the kinds. The
//! service writes the kind's files and makes the ops as one edit.

use oj_core::{Const, Flow, KindSpec, Kinds, Op, Patch, PortRef, PortSpec, Wire};
use std::collections::{BTreeMap, BTreeSet};

/// A group, ready to be made.
#[derive(Debug, Clone, PartialEq)]
pub struct Grouped {
    /// The new kind's `kind.oj`: its id and its ports, each with where it
    /// leads inside.
    pub manifest: String,
    /// Its `patch.oj`: the nodes and the wires among them.
    pub inner: String,
    /// Its layout inside, `patch.oj.layout`: the places the nodes had.
    /// Empty when none of them had one.
    pub inner_layout: String,
    /// The ops on the patch: the nodes go, the node of the new kind comes,
    /// and the wires that crossed come to it.
    pub ops: Vec<Op>,
    /// The ops on the layout: the places of the nodes go and the new node
    /// is put where the group stood.
    pub layout_ops: Vec<Op>,
}

/// A node of a kind made of a patch, ready to be made into its nodes.
#[derive(Debug, Clone, PartialEq)]
pub struct Ungrouped {
    /// The ops on the patch: the node goes, and its nodes and wires come,
    /// with the wires it had.
    pub ops: Vec<Op>,
    /// The ops on the layout: its place goes, and its nodes are put where
    /// they stood inside, moved to where it stood.
    pub layout_ops: Vec<Op>,
    /// The new name of each node that came out, by its name inside.
    pub names: BTreeMap<String, String>,
}

/// The `README.md` of a kind made by grouping.
pub fn readme(kind: &str, patch: &str) -> String {
    format!(
        "# {kind}\n\n\
         A group of nodes, made from `{patch}` by `group`. Its ports are the wires that crossed the \
         edge of the group: each input leads to the input inside that the wire went to, and each \
         output comes from the output inside that the wire came from.\n\n\
         Change it by going inside it on the canvas, or by saying `inside {kind} <op>` to the engine \
         that serves the patch (`core/README.md`, \"A kind made of a patch\"). Its places inside are \
         in `patch.oj.layout`.\n"
    )
}

fn number(sets: &[(String, Const)], key: &str) -> f32 {
    sets.iter()
        .find(|(k, _)| k == key)
        .and_then(|(_, v)| v.number())
        .unwrap_or(0.0)
}

/// Whether a word is a name a patch can write: a node id, a kind or a port.
fn is_name(word: &str) -> bool {
    !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// A port name of `base` that `taken` does not have yet, and take it.
/// Taken is checked as the kind parser compares the ports of one side: case
/// and punctuation folded, so `cut-off` and `cut_off` are one name.
fn port_name(base: &str, node: &str, taken: &mut BTreeSet<String>) -> String {
    let clean = |word: &str| word.replace('.', "_");
    let fold = |word: &str| -> String {
        word.chars()
            .map(|c| match c.is_ascii_alphanumeric() {
                true => c.to_ascii_uppercase(),
                false => '_',
            })
            .collect()
    };
    let is_taken = |name: &str, taken: &BTreeSet<String>| {
        let key = fold(name);
        taken.iter().any(|t| fold(t) == key)
    };
    let mut name = clean(base);
    if is_taken(&name, taken) {
        name = clean(&format!("{node}_{base}"));
    }
    let stem = name.clone();
    let mut n = 2;
    while is_taken(&name, taken) {
        name = format!("{stem}{n}");
        n += 1;
    }
    taken.insert(name.clone());
    name
}

/// One port line of a kind made of a patch. A number, colour or text input
/// states its default, which the inputs it leads to are set to.
pub fn port_line(
    spec: &PortSpec,
    input: bool,
    default: Option<&Const>,
    leads: &[PortRef],
) -> String {
    let mut line = format!(
        "{} {} {} {}",
        if input { "in" } else { "out" },
        spec.name,
        spec.flow.name(),
        spec.ty
    );
    if input && spec.flow == Flow::Value && matches!(spec.ty.as_str(), "number" | "colour" | "text")
    {
        let value = default.unwrap_or(&spec.default);
        line.push_str(&format!(" default={value}"));
        if spec.min.is_finite() {
            line.push_str(&format!(" min={}", spec.min));
        }
        if spec.max.is_finite() {
            line.push_str(&format!(" max={}", spec.max));
        }
        if !spec.unit.is_empty() && !spec.unit.contains(char::is_whitespace) {
            line.push_str(&format!(" unit={}", spec.unit));
        }
    }
    line.push_str(if input { " ->" } else { " <-" });
    for lead in leads {
        line.push_str(&format!(" {lead}"));
    }
    line
}

/// Make `members` of `patch` into the kind `kind`, with one node `id` of it
/// in their place. `layout` is the patch's layout and `kinds` the kinds the
/// patch is checked with. No member is a group with none: an empty kind
/// made of a patch, to put nodes into.
pub fn group(
    patch: &Patch,
    layout: &Patch,
    kinds: &Kinds,
    kind: &str,
    id: &str,
    members: &[&str],
) -> Result<Grouped, Vec<String>> {
    let mut problems = Vec::new();
    // Each part between dots has something in it: `..` and `.x` name folders, not kinds.
    if !is_name(kind) || !kind.contains('.') || kind.split('.').any(str::is_empty) {
        problems.push(format!(
            "'{kind}' cannot be a kind's id: a kind of a project is named with a dot, such as group.1"
        ));
    }
    if !is_name(id) {
        problems.push(format!("'{id}' cannot be a node's id"));
    }
    let chosen: BTreeSet<&str> = members.iter().copied().collect();
    if chosen.len() != members.len() {
        problems.push("a node is named twice".to_string());
    }
    for member in members {
        match patch.node(member) {
            None => problems.push(format!("no node named '{member}'")),
            Some(node) if !kinds.contains_key(&node.kind) => problems.push(format!(
                "node '{member}' is of the kind '{}', which is not here: its ports are not known",
                node.kind
            )),
            Some(_) => {}
        }
    }
    if patch.node(id).is_some() && !chosen.contains(id) {
        problems.push(format!("node '{id}' already exists"));
    }
    if let Some(item) = layout.node(id) {
        if !(item.kind == "place" && chosen.contains(id)) {
            problems.push(format!("the layout has an item named '{id}' already"));
        }
    }
    if !problems.is_empty() {
        return Err(problems);
    }
    let member = |name: &str| chosen.contains(name);
    let spec_of = |node: &str| -> &KindSpec {
        let kind = &patch.node(node).expect("checked above").kind;
        kinds.get(kind).expect("checked above")
    };

    // The ports: a wire into the group is an input, one out of it an output.
    let mut manifest = format!("kind {kind}\n");
    let mut ops: Vec<Op> = Vec::new();
    let mut ins_taken = BTreeSet::new();
    let mut wires_in = Vec::new();
    // In one order, by where they go, whatever order the wires are in: a
    // group undone puts its wires back in another order, and made again it
    // must name its ports as before.
    let mut incoming: Vec<&Wire> = (patch.wires.iter())
        .filter(|w| member(&w.to.node) && !member(&w.from.node))
        .collect();
    incoming.sort_by_key(|w| w.to.to_string());
    for wire in incoming {
        let spec = spec_of(&wire.to.node);
        let inner = spec.ins.iter().find(|p| p.name == wire.to.port);
        let Some(inner) = inner else {
            problems.push(format!(
                "'{}' has no input '{}'",
                wire.to.node, wire.to.port
            ));
            continue;
        };
        let name = port_name(&wire.to.port, &wire.to.node, &mut ins_taken);
        let node = patch.node(&wire.to.node).expect("a member");
        let set = node
            .sets
            .iter()
            .find(|(k, _)| *k == wire.to.port)
            .map(|(_, v)| v);
        let mut port = inner.clone();
        port.name = name.clone();
        manifest.push_str(&port_line(&port, true, set, std::slice::from_ref(&wire.to)));
        manifest.push('\n');
        wires_in.push(Op::Wire(Wire {
            from: wire.from.clone(),
            to: PortRef {
                node: id.to_string(),
                port: name,
            },
        }));
    }
    let mut outs_taken = BTreeSet::new();
    let mut outs: Vec<(PortRef, String)> = Vec::new();
    let mut wires_out = Vec::new();
    let mut outgoing: Vec<&Wire> = (patch.wires.iter())
        .filter(|w| member(&w.from.node) && !member(&w.to.node))
        .collect();
    outgoing.sort_by_key(|w| (w.from.to_string(), w.to.to_string()));
    for wire in outgoing {
        let name = match outs.iter().find(|(from, _)| *from == wire.from) {
            Some((_, name)) => name.clone(),
            None => {
                let spec = spec_of(&wire.from.node);
                let Some(inner) = spec.outs.iter().find(|p| p.name == wire.from.port) else {
                    problems.push(format!(
                        "'{}' has no output '{}'",
                        wire.from.node, wire.from.port
                    ));
                    continue;
                };
                let name = port_name(&wire.from.port, &wire.from.node, &mut outs_taken);
                let mut port = inner.clone();
                port.name = name.clone();
                manifest.push_str(&port_line(
                    &port,
                    false,
                    None,
                    std::slice::from_ref(&wire.from),
                ));
                manifest.push('\n');
                outs.push((wire.from.clone(), name.clone()));
                name
            }
        };
        wires_out.push(Op::Wire(Wire {
            from: PortRef {
                node: id.to_string(),
                port: name,
            },
            to: wire.to.clone(),
        }));
    }
    if !problems.is_empty() {
        return Err(problems);
    }

    // Inside: the nodes and the wires among them, and their places.
    let mut inner = Patch::default();
    for node in patch.nodes.iter().filter(|n| member(&n.id)) {
        inner.nodes.push(node.clone());
    }
    for wire in patch
        .wires
        .iter()
        .filter(|w| member(&w.from.node) && member(&w.to.node))
    {
        inner.wires.push(wire.clone());
    }
    let inner_text: String = inner.ops().iter().map(|op| format!("{op}\n")).collect();
    let mut inner_layout = String::new();
    let mut layout_ops = Vec::new();
    let mut corner: Option<(f32, f32)> = None;
    for node in patch.nodes.iter().filter(|n| member(&n.id)) {
        let Some(place) = layout.node(&node.id).filter(|p| p.kind == "place") else {
            continue;
        };
        let (x, y) = (number(&place.sets, "x"), number(&place.sets, "y"));
        // Where the member nearest the top left stood: a place a node had,
        // so the group does not land on a node outside that stood in the
        // corner of the members' bounds.
        if corner.is_none_or(|(cx, cy)| x + y < cx + cy) {
            corner = Some((x, y));
        }
        let put = Op::Node {
            id: node.id.clone(),
            kind: "place".to_string(),
            sets: place.sets.clone(),
        };
        inner_layout.push_str(&format!("{put}\n"));
        layout_ops.push(Op::Del {
            id: node.id.clone(),
        });
    }
    if let Some((x, y)) = corner {
        layout_ops.push(Op::Node {
            id: id.to_string(),
            kind: "place".to_string(),
            sets: vec![
                ("x".to_string(), Const::Number(x.round())),
                ("y".to_string(), Const::Number(y.round())),
            ],
        });
    }

    // Outside: the nodes go, the group comes, the wires come to it.
    for node in patch.nodes.iter().filter(|n| member(&n.id)) {
        ops.push(Op::Del {
            id: node.id.clone(),
        });
    }
    ops.push(Op::Node {
        id: id.to_string(),
        kind: kind.to_string(),
        sets: Vec::new(),
    });
    ops.extend(wires_in);
    ops.extend(wires_out);
    Ok(Grouped {
        manifest,
        inner: inner_text,
        inner_layout,
        ops,
        layout_ops,
    })
}

/// Make the node `id`, of a kind made of a patch, into the nodes inside it.
/// A node inside keeps its name when the patch has none of it, and is
/// called `<id>_<name>` otherwise. Each input of the node gives its wire, or
/// its value, to the inputs inside it leads to; each wire from an output of
/// the node comes from the output inside instead. `inner_layout` is the
/// kind's layout inside, if it has one.
pub fn ungroup(
    patch: &Patch,
    layout: &Patch,
    kinds: &Kinds,
    id: &str,
    inner_layout: Option<&Patch>,
) -> Result<Ungrouped, Vec<String>> {
    let node = patch
        .node(id)
        .ok_or_else(|| vec![format!("no node named '{id}'")])?;
    let spec = kinds
        .get(&node.kind)
        .ok_or_else(|| vec![format!("the kind '{}' is not here", node.kind)])?;
    let inner = spec
        .patch
        .as_ref()
        .ok_or_else(|| vec![format!("'{}' is not a kind made of a patch", node.kind)])?;
    let mut taken: BTreeSet<String> = patch.nodes.iter().map(|n| n.id.clone()).collect();
    taken.extend(layout.nodes.iter().map(|n| n.id.clone()));
    taken.remove(id);
    let mut names = BTreeMap::new();
    for inside in &inner.nodes {
        let mut name = inside.id.clone();
        if taken.contains(&name) {
            name = format!("{id}_{}", inside.id);
            let stem = name.clone();
            let mut n = 2;
            while taken.contains(&name) {
                name = format!("{stem}{n}");
                n += 1;
            }
        }
        taken.insert(name.clone());
        names.insert(inside.id.clone(), name);
    }
    // A lead to a node that is not inside (a kind.oj changed by hand) is
    // refused, never followed.
    let mut problems = Vec::new();
    for port in spec.ins.iter().chain(&spec.outs) {
        for lead in &port.inner {
            if !names.contains_key(&lead.node) {
                problems.push(format!(
                    "the port '{}' of '{}' leads to {lead}, which is not inside it",
                    port.name, node.kind
                ));
            }
        }
    }
    if !problems.is_empty() {
        return Err(problems);
    }
    let rename = |port: &PortRef| PortRef {
        node: names.get(&port.node).cloned().unwrap_or_default(),
        port: port.port.clone(),
    };
    // Where an output of the node comes from inside, renamed.
    let source = |port: &str| -> Option<PortRef> {
        let found = spec.outs.iter().find(|p| p.name == port)?;
        found.inner.first().map(rename)
    };
    let mut ops = vec![Op::Del { id: id.to_string() }];
    for inside in &inner.nodes {
        ops.push(Op::Node {
            id: names[&inside.id].clone(),
            kind: inside.kind.clone(),
            sets: inside.sets.clone(),
        });
    }
    for wire in &inner.wires {
        ops.push(Op::Wire(Wire {
            from: rename(&wire.from),
            to: rename(&wire.to),
        }));
    }
    for port in &spec.ins {
        let wired = patch
            .wires
            .iter()
            .find(|w| w.to.node == id && w.to.port == port.name);
        let set = node
            .sets
            .iter()
            .find(|(k, _)| *k == port.name)
            .map(|(_, v)| v);
        // A wire from the node's own output comes from inside it too.
        let from = match wired {
            Some(wire) if wire.from.node == id => match source(&wire.from.port) {
                Some(from) => Some(from),
                None => {
                    return Err(vec![format!(
                        "the wire {} -> {} comes from an output that leads nowhere inside",
                        wire.from, wire.to
                    )])
                }
            },
            Some(wire) => Some(wire.from.clone()),
            None => None,
        };
        for lead in &port.inner {
            let to = rename(lead);
            // The value behind a wire too, as the kind gives it: what the
            // input holds when the wire is taken away.
            if let Some(value) = set {
                ops.push(Op::Set {
                    port: to.clone(),
                    value: value.clone(),
                });
            } else if port.flow == Flow::Value && port.default != Const::Nothing {
                // The kind set the inputs it leads to to its default.
                ops.push(Op::Set {
                    port: to.clone(),
                    value: port.default.clone(),
                });
            }
            if let Some(from) = &from {
                ops.push(Op::Wire(Wire {
                    from: from.clone(),
                    to,
                }));
            }
        }
    }
    // A wire into the node's own input was made above, from inside.
    for wire in (patch.wires.iter()).filter(|w| w.from.node == id && w.to.node != id) {
        let Some(port) = spec.outs.iter().find(|p| p.name == wire.from.port) else {
            continue;
        };
        let Some(from) = port.inner.first() else {
            continue;
        };
        ops.push(Op::Wire(Wire {
            from: rename(from),
            to: wire.to.clone(),
        }));
    }
    let mut layout_ops = Vec::new();
    let here = layout.node(id).filter(|p| p.kind == "place");
    if here.is_some() {
        layout_ops.push(Op::Del { id: id.to_string() });
    }
    let places: Vec<_> = inner_layout
        .map(|l| {
            l.nodes
                .iter()
                .filter(|n| n.kind == "place" && names.contains_key(&n.id))
                .collect()
        })
        .unwrap_or_default();
    if !places.is_empty() {
        // The node nearest the top left inside comes where the group stands,
        // as grouping put the group where that node stood, and the rest keep
        // where they stand from it.
        let (left, top) = places
            .iter()
            .map(|p| (number(&p.sets, "x"), number(&p.sets, "y")))
            .fold(None, |best: Option<(f32, f32)>, (x, y)| match best {
                Some((bx, by)) if bx + by <= x + y => Some((bx, by)),
                _ => Some((x, y)),
            })
            .unwrap_or_default();
        let (dx, dy) = match here {
            Some(place) => (
                number(&place.sets, "x") - left,
                number(&place.sets, "y") - top,
            ),
            None => (0.0, 0.0),
        };
        for place in places {
            let mut sets = place.sets.clone();
            // Both, an axis left out standing at 0: moved, it is not 0 any more.
            for (axis, by) in [("x", dx), ("y", dy)] {
                let value = Const::Number((number(&place.sets, axis) + by).round());
                match sets.iter_mut().find(|(k, _)| k == axis) {
                    Some((_, v)) => *v = value,
                    None => sets.push((axis.to_string(), value)),
                }
            }
            layout_ops.push(Op::Node {
                id: names[&place.id].clone(),
                kind: "place".to_string(),
                sets,
            });
        }
    }
    Ok(Ungrouped {
        ops,
        layout_ops,
        names,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use oj_core::parse_kind;

    fn kinds() -> Kinds {
        let mut kinds = Kinds::new();
        for text in [
            "kind ctl.lfo\nin rate value default=1 min=0.01 max=100 unit=Hz\nout value value",
            "kind audio.saw\nin freq value default=220 min=20 max=20000 unit=Hz\nout audio stream",
            "kind audio.lowpass\nin audio stream\nin cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio stream",
            "kind audio.out\nin audio stream",
        ] {
            let spec = parse_kind(text).unwrap();
            kinds.insert(spec.id.clone(), spec);
        }
        kinds
    }

    const SONG: &str = "node lfo ctl.lfo rate=0.5
node osc audio.saw freq=110
node lp audio.lowpass cutoff=800
node out audio.out
wire lfo.value -> lp.cutoff
wire osc.audio -> lp.audio
wire lp.audio -> out.audio
";

    #[test]
    fn the_wires_that_cross_the_edge_become_ports() {
        let patch = Patch::parse(SONG).unwrap();
        let layout = Patch::parse(
            "node osc place x=100 y=40\nnode lp place x=340 y=10\nnode out place x=600 y=0",
        )
        .unwrap();
        let made = group(
            &patch,
            &layout,
            &kinds(),
            "group.1",
            "voice",
            &["osc", "lp"],
        )
        .unwrap();
        assert_eq!(
            made.manifest,
            "kind group.1\nin cutoff value number default=800 min=20 max=20000 unit=Hz -> lp.cutoff\nout audio stream audio <- lp.audio\n"
        );
        assert_eq!(made.inner, "node osc audio.saw freq=110\nnode lp audio.lowpass cutoff=800\nwire osc.audio -> lp.audio\n");
        assert_eq!(
            made.inner_layout,
            "node osc place x=100 y=40\nnode lp place x=340 y=10\n"
        );
        let ops: Vec<String> = made.ops.iter().map(ToString::to_string).collect();
        assert_eq!(
            ops,
            [
                "del osc",
                "del lp",
                "node voice group.1",
                "wire lfo.value -> voice.cutoff",
                "wire voice.audio -> out.audio"
            ]
        );
        let layout_ops: Vec<String> = made.layout_ops.iter().map(ToString::to_string).collect();
        assert_eq!(
            layout_ops,
            ["del osc", "del lp", "node voice place x=100 y=40"]
        );
        // The kind reads as a kind made of a patch.
        let spec = parse_kind(&made.manifest).unwrap();
        assert!(spec.is_patch());
    }

    #[test]
    fn grouping_then_ungrouping_gives_the_patch_back() {
        let patch = Patch::parse(SONG).unwrap();
        let layout = Patch::parse("node osc place x=100 y=40\nnode lp place x=340 y=10").unwrap();
        let mut kinds = kinds();
        let made = group(&patch, &layout, &kinds, "group.1", "voice", &["osc", "lp"]).unwrap();
        let mut spec = parse_kind(&made.manifest).unwrap();
        spec.patch = Some(Patch::parse(&made.inner).unwrap());
        kinds.insert(spec.id.clone(), spec);
        let mut grouped = patch.clone();
        for op in &made.ops {
            grouped.apply(op).unwrap();
        }
        let mut laid = layout.clone();
        for op in &made.layout_ops {
            laid.apply(op).unwrap();
        }
        assert!(oj_core::compile(&grouped, &kinds).is_ok());
        let inner_layout = Patch::parse(&made.inner_layout).unwrap();
        let back = ungroup(&grouped, &laid, &kinds, "voice", Some(&inner_layout)).unwrap();
        let mut again = grouped.clone();
        for op in &back.ops {
            again.apply(op).unwrap();
        }
        // The same nodes, values and wires, whatever their order. The cutoff
        // the port held comes back as a value of the input it led to.
        let sorted = |p: &Patch| {
            let mut lines: Vec<String> = p.ops().iter().map(ToString::to_string).collect();
            lines.sort();
            lines
        };
        assert_eq!(sorted(&again), sorted(&patch));
        for op in &back.layout_ops {
            laid.apply(op).unwrap();
        }
        assert_eq!(sorted(&laid), sorted(&layout));
    }

    #[test]
    fn a_name_taken_outside_is_named_after_the_group() {
        let mut kinds = kinds();
        let mut spec = parse_kind("kind group.2\nout audio stream <- osc.audio").unwrap();
        spec.patch = Some(Patch::parse("node osc audio.saw").unwrap());
        kinds.insert(spec.id.clone(), spec);
        let patch = Patch::parse(
            "node osc audio.saw\nnode g group.2\nnode o audio.out\nwire g.audio -> o.audio",
        )
        .unwrap();
        let back = ungroup(&patch, &Patch::default(), &kinds, "g", None).unwrap();
        assert_eq!(back.names["osc"], "g_osc");
        let ops: Vec<String> = back.ops.iter().map(ToString::to_string).collect();
        assert_eq!(
            ops,
            [
                "del g",
                "node g_osc audio.saw",
                "wire g_osc.audio -> o.audio"
            ]
        );
    }

    #[test]
    fn a_kind_named_like_a_folder_is_refused() {
        let patch = Patch::parse("").unwrap();
        for kind in ["..", ".", "group.", ".group", "group..1"] {
            let said = group(&patch, &patch, &kinds(), kind, "g", &[]).unwrap_err();
            assert!(
                said[0].contains("cannot be a kind's id"),
                "{kind}: {said:?}"
            );
        }
    }

    #[test]
    fn an_empty_group_has_no_ports_and_a_bad_request_says_why() {
        let patch = Patch::parse(SONG).unwrap();
        let made = group(&patch, &Patch::default(), &kinds(), "group.3", "box", &[]).unwrap();
        assert_eq!(made.manifest, "kind group.3\n");
        assert_eq!(made.inner, "");
        assert!(made.layout_ops.is_empty());
        let refused = group(
            &patch,
            &Patch::default(),
            &kinds(),
            "nodot",
            "lfo",
            &["ghost", "osc", "osc"],
        )
        .unwrap_err();
        assert_eq!(refused.len(), 4, "{refused:?}");
    }

    #[test]
    fn two_wires_into_one_name_get_two_ports() {
        let patch = Patch::parse(
            "node a ctl.lfo\nnode b ctl.lfo\nnode x audio.saw\nnode y audio.saw\nwire a.value -> x.freq\nwire b.value -> y.freq",
        )
        .unwrap();
        let made = group(
            &patch,
            &Patch::default(),
            &kinds(),
            "group.4",
            "pair",
            &["x", "y"],
        )
        .unwrap();
        assert!(
            made.manifest.contains("in freq value number default=220"),
            "{}",
            made.manifest
        );
        assert!(
            made.manifest.contains("in y_freq value number default=220"),
            "{}",
            made.manifest
        );
    }

    /// A kind made of a patch, for the tests of ungrouping.
    fn with_group(kinds: &mut Kinds, manifest: &str, inner: &str) {
        let mut spec = parse_kind(manifest).unwrap();
        spec.patch = Some(Patch::parse(inner).unwrap());
        kinds.insert(spec.id.clone(), spec);
    }

    fn applied(patch: &Patch, ops: &[Op]) -> Patch {
        let mut patch = patch.clone();
        for op in ops {
            patch.apply(op).unwrap();
        }
        patch
    }

    #[test]
    fn a_wired_input_keeps_its_value_behind_the_wire_when_ungrouped() {
        let mut kinds = kinds();
        with_group(
            &mut kinds,
            "kind group.5\nin freq value number default=220 -> osc.freq\nout audio stream audio <- osc.audio",
            "node osc audio.saw freq=50",
        );
        let patch =
            Patch::parse("node lfo ctl.lfo\nnode g group.5 freq=330\nwire lfo.value -> g.freq")
                .unwrap();
        let back = ungroup(&patch, &Patch::default(), &kinds, "g", None).unwrap();
        let again = applied(&patch, &back.ops);
        let osc = again.node("osc").unwrap();
        assert_eq!(osc.sets, [("freq".to_string(), Const::Number(330.0))]);
        assert!(again
            .wires
            .iter()
            .any(|w| w.to.to_string() == "osc.freq" && w.from.to_string() == "lfo.value"));
    }

    #[test]
    fn a_lead_to_a_node_that_is_not_inside_is_refused_not_a_panic() {
        let mut kinds = kinds();
        with_group(
            &mut kinds,
            "kind group.6\nin freq value number default=220 -> ghost.freq\nout audio stream audio <- osc.audio",
            "node osc audio.saw",
        );
        let patch = Patch::parse("node g group.6").unwrap();
        let said = ungroup(&patch, &Patch::default(), &kinds, "g", None).unwrap_err();
        assert!(said.iter().any(|s| s.contains("ghost.freq")), "{said:?}");
        let mut kinds = self::kinds();
        with_group(
            &mut kinds,
            "kind group.7\nout audio stream audio <- ghost.audio",
            "node osc audio.saw",
        );
        let patch =
            Patch::parse("node g group.7\nnode o audio.out\nwire g.audio -> o.audio").unwrap();
        let said = ungroup(&patch, &Patch::default(), &kinds, "g", None).unwrap_err();
        assert!(said.iter().any(|s| s.contains("ghost.audio")), "{said:?}");
    }

    #[test]
    fn port_names_that_fold_alike_are_told_apart() {
        let mut kinds = kinds();
        for text in [
            "kind t.a\nin cut-off value default=1",
            "kind t.b\nin cut_off value default=1",
        ] {
            let spec = parse_kind(text).unwrap();
            kinds.insert(spec.id.clone(), spec);
        }
        let patch = Patch::parse(
            "node l ctl.lfo\nnode a t.a\nnode b t.b\nwire l.value -> a.cut-off\nwire l.value -> b.cut_off",
        )
        .unwrap();
        let made = group(
            &patch,
            &Patch::default(),
            &kinds,
            "group.8",
            "g",
            &["a", "b"],
        )
        .unwrap();
        assert!(parse_kind(&made.manifest).is_ok(), "{}", made.manifest);
    }

    #[test]
    fn crossing_ports_are_named_in_one_order_whatever_order_the_wires_are_in() {
        let one = "node a ctl.lfo\nnode x audio.saw\nnode y audio.saw\nwire a.value -> x.freq\nwire a.value -> y.freq";
        let two = "node a ctl.lfo\nnode x audio.saw\nnode y audio.saw\nwire a.value -> y.freq\nwire a.value -> x.freq";
        let made = |text: &str| {
            let patch = Patch::parse(text).unwrap();
            group(
                &patch,
                &Patch::default(),
                &kinds(),
                "group.9",
                "g",
                &["x", "y"],
            )
            .unwrap()
            .manifest
        };
        assert_eq!(made(one), made(two));
        assert!(
            made(two)
                .contains("in freq value number default=220 min=20 max=20000 unit=Hz -> x.freq"),
            "{}",
            made(two)
        );
    }

    #[test]
    fn a_place_inside_without_an_x_is_moved_too() {
        let mut kinds = kinds();
        with_group(
            &mut kinds,
            "kind group.10\nout audio stream audio <- osc.audio",
            "node osc audio.saw",
        );
        let patch = Patch::parse("node g group.10").unwrap();
        let layout = Patch::parse("node g place x=100 y=40").unwrap();
        let inner_layout = Patch::parse("node osc place y=40").unwrap();
        let back = ungroup(&patch, &layout, &kinds, "g", Some(&inner_layout)).unwrap();
        let ops: Vec<String> = back.layout_ops.iter().map(ToString::to_string).collect();
        assert_eq!(ops, ["del g", "node osc place y=40 x=100"]);
    }

    #[test]
    fn a_group_whose_output_feeds_its_own_input_ungroups() {
        let mut kinds = kinds();
        with_group(
            &mut kinds,
            "kind group.11\nin freq value number default=220 -> osc.freq\nout value value number <- lfo.value\nout audio stream audio <- osc.audio",
            "node lfo ctl.lfo\nnode osc audio.saw",
        );
        let patch = Patch::parse(
            "node g group.11\nnode o audio.out\nwire g.value -> g.freq\nwire g.audio -> o.audio",
        )
        .unwrap();
        assert!(oj_core::compile(&patch, &kinds).is_ok());
        let back = ungroup(&patch, &Patch::default(), &kinds, "g", None).unwrap();
        let again = applied(&patch, &back.ops);
        assert!(oj_core::compile(&again, &kinds).is_ok());
        let wires: Vec<String> = again
            .wires
            .iter()
            .map(|w| format!("{} -> {}", w.from, w.to))
            .collect();
        assert_eq!(
            wires
                .iter()
                .filter(|w| *w == "lfo.value -> osc.freq")
                .count(),
            1,
            "{wires:?}"
        );
    }
}
