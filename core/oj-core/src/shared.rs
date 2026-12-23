//! Inputs that follow a shared node without a wire.
//!
//! A kind may say of an input `from=<kind>.<output>`: when the patch neither
//! wires nor sets that input, it reads that output of the patch's one node
//! of that kind. The core knows nothing of what such a node is; a host gives
//! a patch one transport this way, and every metronome and looper in the
//! patch follows it without a wire each.

use crate::inline::Made;
use crate::kind::Kinds;
use crate::patch::{Node, Patch, PortRef, Wire};
use crate::text::Error;
use alloc::format;
use alloc::vec::Vec;

/// The wires the patch implies: one for each input that follows a shared
/// node and is neither wired nor set, when the patch has exactly one node
/// of that kind. `None` when there are none, so the patch compiles as it
/// is. An input whose kind the patch has two or more nodes of is a problem:
/// which one it follows is for the patch to say, with a wire.
///
/// `made` are the nodes of kinds made of a patch that were replaced by the
/// nodes inside them, at any depth: they count as nodes of their kind, and
/// the wire goes to the output inside that their port leads from.
pub(crate) fn implied(
    patch: &Patch,
    kinds: &Kinds,
    made: &[Made],
) -> Result<Option<Patch>, Vec<Error>> {
    implied_where(patch, kinds, made, &|_, _, _| true)
}

/// [`implied`] for the inputs `follows` is true of, given the node, the
/// input and the kind it follows; the others are left as they are.
pub(crate) fn implied_where(
    patch: &Patch,
    kinds: &Kinds,
    made: &[Made],
    follows: &dyn Fn(&Node, &str, &str) -> bool,
) -> Result<Option<Patch>, Vec<Error>> {
    let mut wires = Vec::new();
    let mut errors = Vec::new();
    for node in &patch.nodes {
        let Some(spec) = kinds.get(&node.kind) else {
            continue;
        };
        for input in &spec.ins {
            let Some((kind, port)) = &input.shared else {
                continue;
            };
            if !follows(node, &input.name, kind) {
                continue;
            }
            // Wired itself, or the input that takes its place is.
            let wired = |w: &Wire| {
                w.to.node == node.id && (w.to.port == input.name || w.to.port == input.unless)
            };
            let set = node.sets.iter().any(|(p, _)| *p == input.name);
            if set || patch.wires.iter().any(wired) {
                continue;
            }
            // Each source as its name and the output to wire from.
            let run = patch
                .nodes
                .iter()
                .filter(|n| n.kind == *kind && n.id != node.id)
                .map(|n| {
                    let from = PortRef {
                        node: n.id.clone(),
                        port: port.clone(),
                    };
                    (n.id.as_str(), Some(from))
                });
            let replaced = made
                .iter()
                .filter(|m| m.kind == *kind)
                .map(|m| (m.id.as_str(), m.outs.get(port).cloned()));
            let mut sources = run.chain(replaced);
            let Some((source, from)) = sources.next() else {
                continue;
            };
            if let Some((other, _)) = sources.next() {
                errors.push(Error::new(format!(
                    "node '{}': input '{}' follows the patch's {kind}, and the patch has more than one ('{source}' and '{other}'): wire it from the one it follows",
                    node.id, input.name
                )));
                continue;
            }
            let out = kinds
                .get(kind)
                .and_then(|k| k.outs.iter().find(|o| o.name == *port));
            match (out, from) {
                (Some(out), Some(from)) if out.flow == input.flow && out.ty == input.ty => wires.push(Wire {
                    from,
                    to: PortRef {
                        node: node.id.clone(),
                        port: input.name.clone(),
                    },
                }),
                _ => errors.push(Error::new(format!(
                    "node '{}': input '{}' follows {kind}.{port}, which is not an output that carries {} {}",
                    node.id,
                    input.name,
                    input.flow.name(),
                    input.ty
                ))),
            }
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    if wires.is_empty() {
        return Ok(None);
    }
    let mut with = patch.clone();
    with.wires.extend(wires);
    Ok(Some(with))
}
