//! Inputs that follow a shared node without a wire.
//!
//! A kind may say of an input `from=<kind>.<output>`: when the patch neither
//! wires nor sets that input, it reads that output of the patch's one node
//! of that kind. The core knows nothing of what such a node is; a host gives
//! a patch one transport this way, and every metronome and looper in the
//! patch follows it without a wire each.
//!
//! Where `<output>` is an input of that kind and no output, what is followed
//! is what goes into it: a recorder hears what the patch's one speaker does,
//! also what is wired there later.

use crate::inline::Made;
use crate::kind::{Kinds, PortSpec};
use crate::order::gathered;
use crate::patch::{Node, Patch, PortRef, Wire};
use crate::text::Error;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::vec;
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
    // Lazily built only if at least one node in the patch has a shared input.
    let mut wired_to: Option<BTreeSet<(&str, &str)>> = None;
    let mut by_kind: Option<BTreeMap<&str, Vec<&str>>> = None;
    let mut made_by_kind: Option<BTreeMap<&str, Vec<&Made>>> = None;
    let mut incoming: Option<BTreeMap<&str, Vec<&str>>> = None;
    let mut first_wire_to: Option<BTreeMap<(&str, &str), &PortRef>> = None;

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
            let set = node.sets.iter().any(|(p, _)| *p == input.name);
            if set {
                continue;
            }
            let wired = wired_to.get_or_insert_with(|| {
                gathered(
                    patch
                        .wires
                        .iter()
                        .map(|w| (w.to.node.as_str(), w.to.port.as_str())),
                )
            });
            // Wired itself, or the input that takes its place is.
            if wired.contains(&(node.id.as_str(), input.name.as_str()))
                || (!input.unless.is_empty()
                    && wired.contains(&(node.id.as_str(), input.unless.as_str())))
            {
                continue;
            }
            let nodes_of_kind = by_kind.get_or_insert_with(|| {
                let mut map: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
                for n in &patch.nodes {
                    let list = map.entry(n.kind.as_str()).or_default();
                    // At most 3 needed: even if one is `node.id` itself, two others prove ambiguity.
                    if list.len() < 3 {
                        list.push(n.id.as_str());
                    }
                }
                map
            });
            let followed = kinds.get(kind);
            let named = |ports: &[PortSpec]| ports.iter().any(|p| p.name == *port);
            if followed.is_some_and(|k| !named(&k.outs) && named(&k.ins)) {
                let one = match nodes_of_kind.get(kind.as_str()).map(Vec::as_slice) {
                    Some([only]) => Some(*only),
                    _ => None,
                };
                if let Some(one) = one {
                    let wire_map = first_wire_to.get_or_insert_with(|| {
                        let mut map = BTreeMap::new();
                        for w in &patch.wires {
                            map.entry((w.to.node.as_str(), w.to.port.as_str()))
                                .or_insert(&w.from);
                        }
                        map
                    });
                    if let Some(&from) = wire_map.get(&(one, port.as_str())) {
                        let adj = incoming.get_or_insert_with(|| {
                            let mut map: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
                            for w in &patch.wires {
                                map.entry(w.to.node.as_str())
                                    .or_default()
                                    .push(w.from.node.as_str());
                            }
                            map
                        });
                        // What it plays itself is not for it to hear.
                        if !comes_from(adj, &from.node, &node.id) {
                            wires.push(Wire {
                                from: from.clone(),
                                to: PortRef {
                                    node: node.id.clone(),
                                    port: input.name.clone(),
                                },
                            });
                        }
                    }
                }
                continue;
            }
            let made_map = made_by_kind.get_or_insert_with(|| {
                let mut map: BTreeMap<&str, Vec<&Made>> = BTreeMap::new();
                for m in made {
                    let list = map.entry(m.kind.as_str()).or_default();
                    if list.len() < 2 {
                        list.push(m);
                    }
                }
                map
            });
            // Each source as its name and the output to wire from.
            let run = nodes_of_kind
                .get(kind.as_str())
                .into_iter()
                .flatten()
                .copied()
                .filter(|&id| id != node.id)
                .map(|id| {
                    let from = PortRef {
                        node: id.into(),
                        port: port.clone(),
                    };
                    (id, Some(from))
                });
            let replaced = made_map
                .get(kind.as_str())
                .into_iter()
                .flatten()
                .copied()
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
            let out = followed.and_then(|k| k.outs.iter().find(|o| o.name == *port));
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

/// Whether anything of the node `source` reaches the node `node` along wires, or it is that node.
fn comes_from<'a>(incoming: &BTreeMap<&'a str, Vec<&'a str>>, node: &'a str, source: &str) -> bool {
    let mut seen = BTreeSet::new();
    let mut left = vec![node];
    while let Some(at) = left.pop() {
        if at == source {
            return true;
        }
        if seen.insert(at)
            && let Some(prev) = incoming.get(at)
        {
            left.extend(prev.iter().copied());
        }
    }
    false
}
