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

use crate::kind::{Fail, Kinds, ON};
use crate::patch::{Node, Patch, PortRef, Wire};
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// What stands before the effect, and what stands behind it.
const SWITCH: &str = "audio.switch";
const BOTH: &str = "audio.mix";

/// An effect that got a switch: its name, and the output its sound came from.
pub(crate) type Moved = (String, String);

/// The input that says whether the effect `node` is on.
pub(crate) fn on(node: &str) -> PortRef {
    port(node, "/~on", ON)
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

/// Whether `patch` may have an effect to put a switch around.
pub(crate) fn needed(patch: &Patch, kinds: &Kinds) -> bool {
    kinds.contains_key(SWITCH) && kinds.contains_key(BOTH) && says(patch, None)
}

fn port(node: &str, side: &str, port: &str) -> PortRef {
    let mut node = node.to_string();
    node.push_str(side);
    let port = port.to_string();
    PortRef { node, port }
}

/// `patch`, known to fit `kinds`, with a way past every effect that it says
/// of whether it is on. What is before `verb` is `verb/~on` and what is
/// behind it `verb/~off`, names no patch can write.
pub(crate) fn around(patch: &Patch, kinds: &Kinds) -> (Patch, Vec<Moved>) {
    let mut with = patch.clone();
    let mut moved = Vec::new();
    for (at, node) in patch.nodes.iter().enumerate() {
        let id = node.id.as_str();
        let effect = kinds.get(&node.kind).filter(|spec| spec.switched);
        let Some(spec) = effect.filter(|_| says(patch, Some(id))) else {
            continue;
        };
        let out = spec
            .outs
            .iter()
            .find(|out| out.fail == Fail::Bypass && out.ty == "audio");
        let Some((out, input)) = out.and_then(|out| Some((out, spec.passes(out)?))) else {
            continue;
        };
        let ear = &spec.ins[input].name;
        for Wire { from, to } in &mut with.wires {
            // What hears the effect hears what is behind it.
            if from.node == id && from.port == out.name {
                *from = sound(id);
            }
            // What it hears, and whether it is on, goes to what is before it.
            if to.node == id && to.port == *ear {
                *to = port(id, "/~on", "audio");
            } else if to.node == id && to.port == ON {
                *to = on(id);
            }
        }
        for (from, to) in [
            (port(id, "/~on", "audio"), port(id, "", ear)),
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
        moved.push((node.id.clone(), out.name.clone()));
    }
    (with, moved)
}
