//! Taking an effect out of a sound and putting it back in.
//!
//! Every effect has an input `on` beside those of its manifest
//! ([`crate::KindSpec::switched`]). A patch that sets or wires it gets a node
//! of the kind [`SWITCH`] before the effect, which sends the sound into it or
//! past it, and one of [`BOTH`] behind it, where the two come together. So
//! what still rings in a reverb rings out, nothing clicks, and any effect can
//! do it, a plugin too. They are nodes like any other: past an effect that is
//! late the sound is as late, and it comes back in on the very frame the
//! effect falls silent. A patch that says nothing of `on` runs as if there
//! were no such thing.

use crate::kind::{Fail, Kinds, PortSpec, ON};
use crate::patch::{Node, Patch, PortRef, Wire};
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// What stands before the effect, and what stands behind it.
const SWITCH: &str = "audio.switch";
const BOTH: &str = "audio.mix";

/// An effect that got a switch: its name, the input its sound goes in at, and
/// the output it came from.
pub(crate) struct Moved {
    pub(crate) node: String,
    pub(crate) ear: String,
    pub(crate) out: String,
}

/// The place among the inputs of [`SWITCH`] of the one that says how far it was
/// on before it began.
pub(crate) const WAS: usize = 2;

/// The effect that the node `node` of the kind `kind` stands before, if it is
/// a switch that a patch got.
pub(crate) fn before<'a>(node: &'a str, kind: &str) -> Option<&'a str> {
    node.strip_suffix("/~on").filter(|_| kind == SWITCH)
}

/// The input that says whether the effect `node` is on.
pub(crate) fn on(node: &str) -> PortRef {
    port(node, "/~on", ON)
}

/// The input that the sound for the effect `node` goes to.
pub(crate) fn ear(node: &str) -> PortRef {
    port(node, "/~on", "audio")
}

/// The output that the sound of the effect `node` comes from.
pub(crate) fn sound(node: &str) -> PortRef {
    port(node, "/~off", "audio")
}

/// Whether `patch` says of `node`, or of any node, whether it is on.
fn says(patch: &Patch, node: Option<&str>) -> bool {
    let this = |id: &str| node.is_none_or(|node| node == id);
    (patch.nodes.iter()).any(|n| this(&n.id) && n.sets.iter().any(|(port, _)| port == ON))
        || (patch.wires.iter()).any(|w| w.to.port == ON && this(&w.to.node))
}

/// Whether `patch` may have an effect to put a switch around. `open` are
/// inputs that a patch around this one may set or wire.
pub(crate) fn needed(patch: &Patch, kinds: &Kinds, open: &[PortRef]) -> bool {
    kinds.contains_key(SWITCH)
        && kinds.contains_key(BOTH)
        && (says(patch, None) || open.iter().any(|p| p.port == ON))
}

fn port(node: &str, side: &str, port: &str) -> PortRef {
    let mut node = node.to_string();
    node.push_str(side);
    let port = port.to_string();
    PortRef { node, port }
}

/// `patch`, known to fit `kinds`, with a way past every effect that it says
/// of whether it is on. What is before `verb` is `verb/~on` and what is
/// behind it `verb/~off`, names no patch can write. `made`: only around those
/// of a kind made of a patch, which are then replaced by what is inside
/// (`inline.rs`), or only around the others.
pub(crate) fn around(
    patch: &Patch,
    kinds: &Kinds,
    open: &[PortRef],
    made: bool,
) -> (Patch, Vec<Moved>) {
    let mut with = patch.clone();
    let mut moved = Vec::new();
    for (at, node) in patch.nodes.iter().enumerate() {
        let id = node.id.as_str();
        let effect = kinds.get(&node.kind);
        let effect = effect.filter(|spec| spec.switched && spec.patch.is_some() == made);
        let asked = || says(patch, Some(id)) || open.iter().any(|p| p.node == id && p.port == ON);
        let Some(spec) = effect.filter(|_| asked()) else {
            continue;
        };
        let passes = |out: &&PortSpec| out.ty == "audio" && (made || out.fail == Fail::Bypass);
        let out = spec.outs.iter().find(passes);
        let Some((out, input)) = out.and_then(|out| Some((out, spec.passes(out)?))) else {
            continue;
        };
        let heard = &spec.ins[input].name;
        for Wire { from, to } in &mut with.wires {
            // What hears the effect hears what is behind it.
            if from.node == id && from.port == out.name {
                *from = sound(id);
            }
            // What it hears, and whether it is on, goes to what is before it.
            if to.node == id && to.port == *heard {
                *to = ear(id);
            } else if to.node == id && to.port == ON {
                *to = on(id);
            }
        }
        for (from, to) in [
            (port(id, "/~on", "audio"), port(id, "", heard)),
            (port(id, "", &out.name), port(id, "/~off", "a")),
            (port(id, "/~on", "past"), port(id, "/~off", "b")),
        ] {
            with.wires.push(Wire { from, to });
        }
        let own = &mut with.nodes[at].sets;
        let set = own.iter().position(|(name, _)| name == ON);
        let set = set.map(|at| own.remove(at));
        for (id, kind, sets) in [
            (on(id).node, SWITCH, set.into_iter().collect()),
            (sound(id).node, BOTH, Vec::new()),
        ] {
            let kind = kind.to_string();
            with.nodes.push(Node { id, kind, sets });
        }
        moved.push(Moved {
            node: node.id.clone(),
            ear: heard.clone(),
            out: out.name.clone(),
        });
    }
    (with, moved)
}
