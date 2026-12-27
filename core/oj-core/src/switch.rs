//! Taking an effect out of a sound and putting it back in, and silencing what
//! makes a sound.
//!
//! Every effect has an input `on` beside those of its manifest
//! ([`crate::KindSpec::switched`]). A patch that sets or wires it gets a node
//! of the kind [`SWITCH`] before the effect, which sends the sound into it or
//! past it, and one of [`BOTH`] behind it, where the two come together. So
//! what still rings in a reverb rings out, nothing clicks, and any effect can
//! do it, a plugin too. They are nodes like any other: past an effect that is
//! late the sound is as late, and it comes back in on the very frame the
//! effect falls silent. What makes a sound out of none, an instrument, has the
//! same input: there the [`SWITCH`] stands behind it and lets the sound out or
//! not, and it plays on unheard. A patch that says nothing of `on` runs as if
//! there were no such thing.

use crate::kind::{Fail, Flow, Kinds, PortSpec, ON};
use crate::order::gathered;
use crate::patch::{Node, Patch, PortRef, Wire};
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// What stands before the effect, and what stands behind it.
const SWITCH: &str = "audio.switch";
const BOTH: &str = "audio.mix";

/// A node that got a switch: its name, the input an effect hears its sound at,
/// the output its sound came from, and the one it comes from now.
pub(crate) struct Moved {
    pub(crate) node: String,
    pub(crate) ear: Option<String>,
    pub(crate) out: String,
    pub(crate) sound: PortRef,
}

/// The place among the inputs of [`SWITCH`] of the one that says how far it was
/// on before it began.
pub(crate) const WAS: usize = 2;

/// The node that the node `node` of the kind `kind` switches, if it is a switch
/// that a patch got.
pub(crate) fn before<'a>(node: &'a str, kind: &str) -> Option<&'a str> {
    node.strip_suffix("/~on").filter(|_| kind == SWITCH)
}

/// The input that says whether `node` is on.
pub(crate) fn on(node: &str) -> PortRef {
    port(node, "/~on", ON)
}

/// The input that the sound for the effect `node` goes to.
pub(crate) fn ear(node: &str) -> PortRef {
    port(node, "/~on", "audio")
}

/// The output that the sound of the effect `node` comes from.
fn sound(node: &str) -> PortRef {
    port(node, "/~off", "audio")
}

/// Whether `patch` says of any node whether it is on.
fn says_any(patch: &Patch) -> bool {
    (patch.nodes.iter()).any(|n| n.sets.iter().any(|(port, _)| port == ON))
        || (patch.wires.iter()).any(|w| w.to.port == ON)
}

/// The output that the sound of the source `node` comes from.
fn gate(node: &str) -> PortRef {
    port(node, "/~on", "audio")
}

/// Whether `patch` may have a node to give a switch. `open` are
/// inputs that a patch around this one may set or wire.
pub(crate) fn needed(patch: &Patch, kinds: &Kinds, open: &[PortRef]) -> bool {
    kinds.contains_key(SWITCH)
        && kinds.contains_key(BOTH)
        && (says_any(patch) || open.iter().any(|p| p.port == ON))
}

fn port(node: &str, side: &str, port: &str) -> PortRef {
    let mut node = node.to_string();
    node.push_str(side);
    let port = port.to_string();
    PortRef { node, port }
}

/// `patch`, known to fit `kinds`, with a way past every effect that it says
/// of whether it is on, and a gate behind every source. What is before `verb`
/// is `verb/~on` and what is behind it `verb/~off`, names no patch can write. `made`: only around those
/// of a kind made of a patch, which are then replaced by what is inside
/// (`inline.rs`), or only around the others.
pub(crate) fn around(
    patch: &Patch,
    kinds: &Kinds,
    open: &[PortRef],
    made: bool,
) -> (Patch, Vec<Moved>) {
    let wired_on: BTreeSet<&str> = gathered(
        patch
            .wires
            .iter()
            .filter(|w| w.to.port == ON)
            .map(|w| w.to.node.as_str()),
    );
    let open_on: BTreeSet<&str> = gathered(
        open.iter()
            .filter(|p| p.port == ON)
            .map(|p| p.node.as_str()),
    );
    let mut with = patch.clone();
    let mut moved = Vec::new();
    // Per switched node: (output_port_name, replacement_sound, optional_heard_port_name, ear, on).
    let mut rewrites: BTreeMap<&str, (&str, PortRef, Option<&str>, PortRef, PortRef)> =
        BTreeMap::new();
    let mut added_wires: Vec<Wire> = Vec::new();
    for (at, node) in patch.nodes.iter().enumerate() {
        let id = node.id.as_str();
        let spec = kinds.get(&node.kind);
        let spec = spec.filter(|spec| spec.switched && spec.patch.is_some() == made);
        let asked = || {
            node.sets.iter().any(|(p, _)| p == ON) || wired_on.contains(id) || open_on.contains(id)
        };
        let Some(spec) = spec.filter(|_| asked()) else {
            continue;
        };
        let effect = spec.is_effect();
        let passes = |out: &&PortSpec| {
            out.ty == "audio"
                && out.flow == Flow::Stream
                && match effect {
                    true => made || out.fail == Fail::Bypass,
                    false => out.name == "audio",
                }
        };
        let Some(out) = spec.outs.iter().find(passes) else {
            continue;
        };
        let heard = spec
            .passes(out)
            .filter(|_| effect)
            .map(|at| spec.ins[at].name.as_str());
        let sound = if effect { sound(id) } else { gate(id) };
        let ear_ref = ear(id);
        let on_ref = on(id);
        rewrites.insert(
            id,
            (
                out.name.as_str(),
                sound.clone(),
                heard,
                ear_ref.clone(),
                on_ref.clone(),
            ),
        );
        let own = port(id, "", &out.name);
        let wires = match heard {
            Some(heard) => vec![
                (port(id, "/~on", "audio"), port(id, "", heard)),
                (own, port(id, "/~off", "a")),
                (port(id, "/~on", "past"), port(id, "/~off", "b")),
            ],
            None => vec![(own, ear_ref)],
        };
        added_wires.extend(wires.into_iter().map(|(from, to)| Wire { from, to }));
        let own = &mut with.nodes[at].sets;
        let set = own.iter().position(|(name, _)| name == ON);
        let set = set.map(|at| own.remove(at));
        let both = heard.map(|_| (sound.node.clone(), BOTH, Vec::new()));
        for (id, kind, sets) in [(on_ref.node, SWITCH, set.into_iter().collect())]
            .into_iter()
            .chain(both)
        {
            let kind = kind.to_string();
            with.nodes.push(Node { id, kind, sets });
        }
        moved.push(Moved {
            node: node.id.clone(),
            ear: heard.map(str::to_string),
            out: out.name.clone(),
            sound,
        });
    }
    if !rewrites.is_empty() {
        for Wire { from, to } in &mut with.wires {
            if let Some((out_name, sound, ..)) = rewrites.get(from.node.as_str())
                && from.port == *out_name
            {
                *from = sound.clone();
            }
            if let Some((_, _, heard, ear_ref, on_ref)) = rewrites.get(to.node.as_str()) {
                if *heard == Some(to.port.as_str()) {
                    *to = ear_ref.clone();
                } else if to.port == ON {
                    *to = on_ref.clone();
                }
            }
        }
        with.wires.extend(added_wires);
    }
    (with, moved)
}
