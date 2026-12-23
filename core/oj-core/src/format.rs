//! Formats: which form of a type each wire carries, and where a converter
//! is needed. Audio has channel counts and a picture has pixel formats.
//!
//! The receiving side says what it takes, most wanted first, and the sending
//! side decides: an output gives the first format in its own list that every
//! reader takes. When no format suits all, it gives the one most readers
//! take, and each of the others gets a converter kind on its wire.

use crate::kind::{KindSpec, Kinds};
use crate::patch::{Node, Patch, PortRef, Wire};
use crate::text::Error;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// The format on each port of each node, indexed like the patch's nodes and
/// their kinds' ports. `None` for a type that has no formats.
pub(crate) struct Formats {
    pub ins: Vec<Vec<Option<String>>>,
    pub outs: Vec<Vec<Option<String>>>,
    /// Wires whose two ends share no format: the node and input they reach,
    /// and the kind that converts.
    pub converters: Vec<(usize, usize, String)>,
}

/// A format in words, for messages and listings.
pub(crate) fn words(ty: &str, format: &str) -> String {
    match (ty, format) {
        ("audio", "1") => "1 channel".to_string(),
        ("audio", count) => format!("{count} channels"),
        (_, other) => other.to_string(),
    }
}

/// Decide every format. `sources` gives, for each input of each node, the
/// node and output wired to it, and `order` runs sources before readers.
pub(crate) fn decide(
    patch: &Patch,
    specs: &[&KindSpec],
    sources: &[Vec<Option<(usize, usize)>>],
    order: &[usize],
    kinds: &Kinds,
) -> Result<Formats, Vec<Error>> {
    let mut errors = Vec::new();
    let mut found = Formats {
        // An input that nothing is wired to gets what it wants most.
        ins: specs
            .iter()
            .map(|s| s.ins.iter().map(|p| p.formats.first().cloned()).collect())
            .collect(),
        outs: specs.iter().map(|s| vec![None; s.outs.len()]).collect(),
        converters: Vec::new(),
    };
    let mut readers: Vec<Vec<Vec<(usize, usize)>>> = specs
        .iter()
        .map(|s| vec![Vec::new(); s.outs.len()])
        .collect();
    for (node, ins) in sources.iter().enumerate() {
        for (input, source) in ins.iter().enumerate() {
            if let Some((from, out)) = source {
                readers[*from][*out].push((node, input));
            }
        }
    }
    for &i in order {
        for (o, port) in specs[i].outs.iter().enumerate() {
            let supply: Vec<String> = match port.follows.is_empty() {
                true => port.formats.clone(),
                // The widest of the inputs it follows.
                false => {
                    let ins = specs[i].ins.iter().enumerate();
                    ins.filter(|(_, p)| port.follows.contains(&p.name))
                        .filter_map(|(at, _)| found.ins[i][at].clone())
                        .max_by_key(|format| format.parse::<u8>().unwrap_or(0))
                        .into_iter()
                        .collect()
                }
            };
            let takes = |reader: &(usize, usize)| &specs[reader.0].ins[reader.1].formats;
            let wanted = |format: &String| {
                let count = readers[i][o].iter().filter(|r| takes(r).contains(format));
                count.count()
            };
            // The first format most readers take; `max_by_key` gives the
            // last of equals, so the list is walked from its end.
            let Some(given) = supply.iter().rev().max_by_key(|f| wanted(f)) else {
                continue;
            };
            found.outs[i][o] = Some(given.clone());
            for reader in &readers[i][o] {
                let list = takes(reader);
                let (r, k) = *reader;
                if list.contains(given) {
                    found.ins[r][k] = Some(given.clone());
                    continue;
                }
                let converter = list.iter().find_map(|to| {
                    let fits = |kind: &&KindSpec| {
                        let wanted = (port.ty.clone(), given.clone(), to.clone());
                        kind.converts.as_ref() == Some(&wanted)
                    };
                    Some((kinds.values().find(fits)?, to))
                });
                match converter {
                    Some((kind, to)) => {
                        found.ins[r][k] = Some(to.clone());
                        found.converters.push((r, k, kind.id.clone()));
                    }
                    None => {
                        let takes: Vec<String> = list.iter().map(|f| words(&port.ty, f)).collect();
                        errors.push(Error::new(format!(
                            "wire {}.{} -> {}.{}: the output gives {} and the input takes {}, and no kind converts between them",
                            patch.nodes[i].id,
                            port.name,
                            patch.nodes[r].id,
                            specs[r].ins[k].name,
                            words(&port.ty, given),
                            takes.join(" or "),
                        )));
                    }
                }
            }
        }
    }
    match errors.is_empty() {
        true => Ok(found),
        false => Err(errors),
    }
}

/// `patch` with a converter node on each wire that needs one. The node on
/// the way to `out.audio` is `out/~audio`, a name no patch can write.
pub(crate) fn convert(
    patch: &Patch,
    specs: &[&KindSpec],
    converters: &[(usize, usize, String)],
    kinds: &Kinds,
) -> Patch {
    let mut with = patch.clone();
    for (node, input, kind) in converters {
        let Some(spec) = kinds.get(kind) else {
            continue;
        };
        let Some((ty, _, _)) = &spec.converts else {
            continue;
        };
        let port = |ports: &[crate::kind::PortSpec]| {
            let found = ports.iter().find(|p| p.ty == *ty);
            found.map_or_else(String::new, |p| p.name.clone())
        };
        let to = PortRef {
            node: patch.nodes[*node].id.clone(),
            port: specs[*node].ins[*input].name.clone(),
        };
        let id = format!("{}/~{}", to.node, to.port);
        let Some(wire) = with.wires.iter_mut().find(|w| w.to == to) else {
            continue;
        };
        let from = core::mem::replace(
            &mut wire.from,
            PortRef {
                node: id.clone(),
                port: port(&spec.outs),
            },
        );
        with.wires.push(Wire {
            from,
            to: PortRef {
                node: id.clone(),
                port: port(&spec.ins),
            },
        });
        with.nodes.push(Node {
            id,
            kind: kind.clone(),
            sets: Vec::new(),
        });
    }
    with
}
