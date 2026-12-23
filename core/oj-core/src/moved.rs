//! Nodes that went into a group or came out of one.

use crate::order::gathered;
use crate::Program;
use alloc::{collections::BTreeMap, string::String, vec::Vec};

/// The nodes of `old` that run on in `new` under another name because they
/// were put into a group (`tone` is `robot/tone` now) or taken out of one:
/// each old name with the new one. A host that keeps something for a node by
/// its name gives it the new name before the swap, so the node plays on
/// instead of starting again. `keeps` says whether a kind is one of those.
///
/// Such a node is gone under its old name and new under the other, is of the
/// same kind, and one of the two names is the other with one group more in
/// it. Where two could be meant, none is.
pub fn moved(old: &Program, new: &Program, keeps: impl Fn(&str) -> bool) -> Vec<(String, String)> {
    let (was, is) = (kinds_of(old), kinds_of(new));
    let mut pairs: Vec<(String, String)> = Vec::new();
    for (inner, outer, into) in [(&is, &was, true), (&was, &is, false)] {
        for (node, kind) in inner {
            if outer.contains_key(node) || !node.contains('/') || !keeps(kind) {
                continue;
            }
            for name in shorter(node) {
                let there = outer.get(name.as_str()) == Some(kind);
                if there && !inner.contains_key(name.as_str()) {
                    let node = String::from(*node);
                    pairs.push(if into { (name, node) } else { (node, name) });
                }
            }
        }
    }
    let alone = |pair: &&(String, String)| {
        let same = |other: &&(String, String)| other.0 == pair.0 || other.1 == pair.1;
        pairs.iter().filter(same).count() == 1
    };
    pairs.iter().filter(alone).cloned().collect()
}

/// The kind of each node that runs.
fn kinds_of(program: &Program) -> BTreeMap<&str, &str> {
    gathered(program.all_steps().map(|step| {
        (
            program.nodes[step.node as usize].as_str(),
            program.kinds[step.kind as usize].as_str(),
        )
    }))
}

/// A name inside groups with one of the groups left out, for each of them.
fn shorter(name: &str) -> impl Iterator<Item = String> + '_ {
    let parts: Vec<&str> = name.split('/').collect();
    let mut names: Vec<String> = (0..parts.len() - 1)
        .map(|out| {
            let mut left = parts.clone();
            left.remove(out);
            left.join("/")
        })
        .collect();
    // `a/a/x` is `a/x` whichever is left out.
    names.dedup();
    names.into_iter()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A program that is only names: each node with its kind.
    fn program(nodes: &[(&str, &str)]) -> Program {
        let step = |at: usize| crate::Step {
            node: at as u32,
            kind: at as u32,
            ..Default::default()
        };
        Program {
            main: (0..nodes.len()).map(step).collect(),
            nodes: nodes.iter().map(|n| n.0.into()).collect(),
            kinds: nodes.iter().map(|n| n.1.into()).collect(),
            ..Default::default()
        }
    }

    #[track_caller]
    fn check(old: &[(&str, &str)], new: &[(&str, &str)], expected: &[(&str, &str)]) {
        let mut found = moved(&program(old), &program(new), |kind| kind != "job");
        found.sort();
        let mut expected: Vec<(String, String)> = (expected.iter())
            .map(|(a, b)| (String::from(*a), String::from(*b)))
            .collect();
        expected.sort();
        assert_eq!(found, expected);
    }

    #[test]
    fn a_node_that_goes_into_a_group_or_out_of_one_is_found() {
        let (loose, grouped) = (
            [("tone", "saw"), ("lp", "filter"), ("out", "out")],
            [("g/tone", "saw"), ("g/lp", "filter"), ("out", "out")],
        );
        check(&loose, &grouped, &[("tone", "g/tone"), ("lp", "g/lp")]);
        check(&grouped, &loose, &[("g/tone", "tone"), ("g/lp", "lp")]);
        // Inside a group, and a group that goes into another.
        check(&[("a/x", "saw")], &[("a/g/x", "saw")], &[("a/x", "a/g/x")]);
        check(&[("a/x", "saw")], &[("g/a/x", "saw")], &[("a/x", "g/a/x")]);
        check(&[("a/x", "saw")], &[("a/a/x", "saw")], &[("a/x", "a/a/x")]);
    }

    #[test]
    fn a_node_that_only_looks_like_one_that_went_is_new() {
        // The first is still there, is another kind, or keeps nothing.
        check(&[("x", "saw")], &[("x", "saw"), ("g/x", "saw")], &[]);
        check(&[("x", "saw")], &[("g/x", "sine")], &[]);
        check(&[("x", "job")], &[("g/x", "job")], &[]);
        // Renamed, or two groups deep at once.
        check(&[("x", "saw")], &[("y", "saw")], &[]);
        check(&[("x", "saw")], &[("g/h/x", "saw")], &[]);
        // Two could be meant.
        check(&[("x", "saw")], &[("g/x", "saw"), ("h/x", "saw")], &[]);
        check(&[("g/x", "saw"), ("h/x", "saw")], &[("x", "saw")], &[]);
    }
}
