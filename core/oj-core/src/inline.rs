//! Kinds made of a patch. A node of such a kind is replaced by the nodes of
//! its patch before anything is scheduled, so it costs nothing while running.

use crate::kind::{Flow, KindSpec, Kinds, ON};
use crate::order::gathered;
use crate::patch::{put, Node, Patch, PortRef, Wire};
use crate::text::{Const, Error};
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

/// Whether `patch` has a node of a kind made of a patch.
pub(crate) fn needed(patch: &Patch, kinds: &Kinds) -> bool {
    let made = |node: &Node| kinds.get(&node.kind).is_some_and(|k| k.patch.is_some());
    patch.nodes.iter().any(made)
}

/// `patch` with every node of a kind made of a patch replaced by the nodes
/// inside it, however deep they go. A node `delay` inside the node `echo`
/// becomes `echo/delay`, a name no patch can write, so it never meets
/// another node.
///
/// `patch` itself must already be known to fit `kinds`. Beside the flat
/// patch come the nodes that were replaced, at every depth, so that an
/// input that follows a kind made of a patch can still find its node, and
/// where the ports of the patch's own nodes went.
pub(crate) fn flatten(patch: &Patch, kinds: &Kinds) -> Result<Flat, Vec<Error>> {
    let mut errors = Vec::new();
    let flat = replace(
        patch,
        &[],
        kinds,
        &mut Vec::new(),
        &mut BTreeSet::new(),
        &mut errors,
    );
    match errors.is_empty() {
        true => Ok(flat),
        false => Err(errors),
    }
}

pub(crate) type Port = (String, String);

fn key(port: &PortRef) -> Port {
    (port.node.clone(), port.port.clone())
}

/// A node of a kind made of a patch that was replaced: its name in the flat
/// patch, its kind, and the output inside each of its outputs leads from.
pub(crate) struct Made {
    pub(crate) id: String,
    pub(crate) kind: String,
    pub(crate) outs: BTreeMap<String, PortRef>,
}

/// A patch with its made-of-a-patch nodes replaced, and where each port of
/// those nodes went.
#[derive(Default)]
pub(crate) struct Flat {
    pub(crate) patch: Patch,
    pub(crate) ins: BTreeMap<Port, Vec<PortRef>>,
    outs: BTreeMap<Port, PortRef>,
    pub(crate) made: Vec<Made>,
    /// The lowest and highest of the dial that an input inside is wired
    /// through, for each wire that goes through one. The last of an input is
    /// the outermost, which is the one in sight. The input itself may go
    /// further or have no ends. A list and no map: a map of its own type would
    /// make the engine a page fetches larger.
    pub(crate) ways: Vec<(Port, (f32, f32))>,
}

/// `open` are the inputs of `patch` that the kind it is inside of lets out.
fn replace(
    patch: &Patch,
    open: &[PortRef],
    kinds: &Kinds,
    within: &mut Vec<String>,
    checked: &mut BTreeSet<String>,
    errors: &mut Vec<Error>,
) -> Flat {
    let mut flat = Flat::default();
    // What is taken out as one goes past everything inside it.
    let (switched, moved) = if crate::switch::needed(patch, kinds, open) {
        let (patch, moved) = crate::switch::around(patch, kinds, open, true);
        (Some(patch), moved)
    } else {
        Default::default()
    };
    let patch = switched.as_ref().unwrap_or(patch);
    for node in &patch.nodes {
        let made = kinds
            .get(&node.kind)
            .and_then(|spec| Some((spec, spec.patch.as_ref()?)));
        let Some((spec, body)) = made else {
            flat.patch.nodes.push(node.clone());
            continue;
        };
        if within.contains(&spec.id) {
            if checked.insert(format!("{}/", spec.id)) {
                errors.push(Error::new(format!(
                    "kind '{}' contains itself ({} > {})",
                    spec.id,
                    within.join(" > "),
                    spec.id
                )));
            }
            continue;
        }
        if checked.insert(spec.id.clone()) {
            check(spec, body, kinds, errors);
        }
        within.push(spec.id.clone());
        let open: Vec<PortRef> = spec.ins.iter().flat_map(|p| p.inner.clone()).collect();
        let sub = replace(body, &open, kinds, within, checked, errors);
        within.pop();

        let inside = |port: &PortRef| PortRef {
            node: format!("{}/{}", node.id, port.node),
            port: port.port.clone(),
        };
        let first = flat.patch.nodes.len();
        flat.patch
            .nodes
            .extend(sub.patch.nodes.into_iter().map(|n| Node {
                id: format!("{}/{}", node.id, n.id),
                ..n
            }));
        flat.patch
            .wires
            .extend(sub.patch.wires.iter().map(|w| Wire {
                from: inside(&w.from),
                to: inside(&w.to),
            }));
        for port in &spec.ins {
            // An input inside may itself belong to a node that was replaced.
            let mut targets = Vec::new();
            for target in &port.inner {
                match sub.ins.get(&key(target)) {
                    Some(deeper) => targets.extend(deeper.iter().map(inside)),
                    None => targets.push(inside(target)),
                }
            }
            if port.flow == Flow::Value {
                let set = node.sets.iter().find(|(name, _)| *name == port.name);
                let value = set.map_or(&port.default, |(_, value)| value);
                for target in targets.iter().filter(|_| *value != Const::Nothing) {
                    let nodes = flat.patch.nodes[first..].iter_mut();
                    if let Some(found) = nodes.into_iter().find(|n| n.id == target.node) {
                        put(&mut found.sets, &target.port, value.clone());
                    }
                }
            }
            flat.ins
                .insert((node.id.clone(), port.name.clone()), targets);
        }
        let ways = sub.ways.into_iter();
        flat.ways
            .extend(ways.map(|((id, port), way)| ((format!("{}/{id}", node.id), port), way)));
        let mut outs = BTreeMap::new();
        for port in &spec.outs {
            if let Some(source) = port.inner.first() {
                let source = sub.outs.get(&key(source)).unwrap_or(source);
                flat.outs
                    .insert((node.id.clone(), port.name.clone()), inside(source));
                outs.insert(port.name.clone(), inside(source));
            }
        }
        flat.made.push(Made {
            id: node.id.clone(),
            kind: spec.id.clone(),
            outs,
        });
        flat.made.extend(sub.made.into_iter().map(|m| Made {
            id: format!("{}/{}", node.id, m.id),
            kind: m.kind,
            outs: gathered(m.outs.iter().map(|(k, v)| (k.clone(), inside(v)))),
        }));
    }
    for wire in &patch.wires {
        let from = flat.outs.get(&key(&wire.from)).unwrap_or(&wire.from);
        let to = match flat.ins.get(&key(&wire.to)) {
            Some(targets) => {
                let spec = patch
                    .node(&wire.to.node)
                    .and_then(|node| kinds.get(&node.kind));
                let port = spec.and_then(|s| s.ins.iter().find(|p| p.name == wire.to.port));
                if let Some(port) = port.filter(|port| port.flow == Flow::Value) {
                    let way = (port.min, port.max);
                    flat.ways.extend(targets.iter().map(|to| (key(to), way)));
                }
                targets.clone()
            }
            None => vec![wire.to.clone()],
        };
        let wires = to.into_iter().map(|to| Wire {
            from: from.clone(),
            to,
        });
        flat.patch.wires.extend(wires);
    }
    // From outside its sound goes into the switch and comes from behind it.
    for crate::switch::Moved {
        node,
        ear,
        out,
        sound,
    } in moved
    {
        if let Some(made) = flat.made.iter_mut().find(|made| made.id == node) {
            made.outs.insert(out.clone(), sound.clone());
        }
        let heard = ear.map(|ear| (ear, crate::switch::ear(&node)));
        for (input, to) in [(ON.into(), crate::switch::on(&node))]
            .into_iter()
            .chain(heard)
        {
            flat.ins.insert((node.clone(), input), vec![to]);
        }
        flat.outs.insert((node, out), sound);
    }
    flat
}

/// Check the patch inside a kind as any patch is checked, and that every
/// port of the kind leads to a port inside that carries the same thing.
fn check(spec: &KindSpec, body: &Patch, kinds: &Kinds, errors: &mut Vec<Error>) {
    // The nodes inside are held to their kinds' manifests before they are
    // replaced: afterwards a value on a port that does not exist, or a wire
    // to one, would be dropped without a word.
    // An input the kind lets out may be wired or set by the patch around
    // it, so which node it follows is asked once that patch is flat.
    let open: Vec<PortRef> = spec.ins.iter().flat_map(|p| p.inner.clone()).collect();
    for problem in crate::compile::problems(body, kinds, &open) {
        errors.push(Error::new(format!(
            "kind '{}': inside its patch: {problem}",
            spec.id
        )));
    }
    let mut fail = |port: &str, what: String| {
        errors.push(Error::new(format!(
            "kind '{}': port '{port}' {what}",
            spec.id
        )));
    };
    let mut taken: BTreeSet<Port> = BTreeSet::new();
    let ins = spec.ins.iter().map(|p| (p, true));
    let outs = spec.outs.iter().map(|p| (p, false));
    let leads = ins
        .chain(outs)
        .flat_map(|(p, is_in)| p.inner.iter().map(move |target| (p, is_in, target)));
    for (port, is_in, target) in leads {
        let (side, arrow) = if is_in {
            ("input", "->")
        } else {
            ("output", "<-")
        };
        let Some(node) = body.node(&target.node) else {
            fail(
                &port.name,
                format!("{arrow} {target}: the patch has no node '{}'", target.node),
            );
            continue;
        };
        // A node of an unknown kind is reported when the patch is checked.
        let Some(kind) = kinds.get(&node.kind) else {
            continue;
        };
        let ports = if is_in { &kind.ins } else { &kind.outs };
        let Some(found) = ports.iter().find(|p| p.name == target.port) else {
            fail(
                &port.name,
                format!(
                    "{arrow} {target}: kind '{}' has no {side} '{}'",
                    kind.id, target.port
                ),
            );
            continue;
        };
        if (found.flow, &found.ty) != (port.flow, &port.ty) {
            fail(
                &port.name,
                format!(
                    "is a {} of {} and {target} is a {} of {}",
                    port.flow.name(),
                    port.ty,
                    found.flow.name(),
                    found.ty
                ),
            );
        }
        if port.offset && !found.offset {
            fail(
                &port.name,
                format!("says as=offset and {target} gives a value: lead it through a ctl.sway"),
            );
        }
        if let Some(v) = port.default.number().filter(|_| is_in) {
            if v < found.min || v > found.max {
                fail(
                    &port.name,
                    format!(
                        "has the default {v}, outside the {}..{} of {target}",
                        found.min, found.max
                    ),
                );
            }
        }
        if !is_in {
            continue;
        }
        if body.wires.iter().any(|w| w.to == *target) {
            fail(
                &port.name,
                format!("{arrow} {target}: that input is wired inside the patch"),
            );
        }
        if !taken.insert(key(target)) {
            fail(
                &port.name,
                format!("{arrow} {target}: another port leads there already"),
            );
        }
    }
}
