//! Where things are on a canvas: the layout of a patch.
//!
//! A layout is a patch of its own, in the same six ops, that the engine never
//! runs. A node of kind `place` with the id of a patch node says where that
//! node is drawn; a node of a `draw.` kind is something drawn beside the
//! patch, like a note or an arrow. A patch needs no layout: `oj layout` makes
//! one, and a canvas may lay a patch out itself.
//!
//! One unit is one pixel at a zoom of one; `x` grows to the right and `y`
//! downwards. Items are drawn from the lowest `z` up, and items with the same
//! `z` in the order of their ids: the order of the file means nothing, as in a
//! patch, so a merge keeps what is on top.

use crate::compile::compile;
use crate::kind::{parse_kind, Kinds};
use crate::order::sort_by;
use crate::patch::{Node, Op, Patch};
use crate::text::Const;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// The manifests of the layout kinds.
pub const LAYOUT_KINDS: [&str; 5] = [
    "kind place
in x value default=0 min=-1000000 max=1000000
in y value default=0 min=-1000000 max=1000000
in z value default=0 min=-1000000 max=1000000
in w value default=0 min=0 max=100000
in h value default=0 min=0 max=100000
in colour value colour default=0,0,0,0
in folded value default=0 min=0 max=1
in key value default=0 min=0 max=9
in rows value default=0 min=0 max=123
in text value text",
    "kind draw.rect
in x value default=0 min=-1000000 max=1000000
in y value default=0 min=-1000000 max=1000000
in z value default=0 min=-1000000 max=1000000
in w value default=200 min=0 max=100000
in h value default=120 min=0 max=100000
in colour value colour default=0.5,0.5,0.5
in fill value colour default=0,0,0,0
in line value default=1 min=0 max=100
in round value default=0 min=0 max=10000
in text value text",
    "kind draw.text
in x value default=0 min=-1000000 max=1000000
in y value default=0 min=-1000000 max=1000000
in z value default=0 min=-1000000 max=1000000
in w value default=0 min=0 max=100000
in text value text
in size value default=16 min=1 max=1000
in colour value colour default=0.5,0.5,0.5",
    "kind draw.arrow
in x value default=0 min=-1000000 max=1000000
in y value default=0 min=-1000000 max=1000000
in z value default=0 min=-1000000 max=1000000
in x2 value default=100 min=-1000000 max=1000000
in y2 value default=0 min=-1000000 max=1000000
in from value text
in to value text
in colour value colour default=0.5,0.5,0.5
in line value default=1 min=0 max=100
in text value text",
    "kind draw.ink
in x value default=0 min=-1000000 max=1000000
in y value default=0 min=-1000000 max=1000000
in z value default=0 min=-1000000 max=1000000
in points value text
in colour value colour default=0.5,0.5,0.5
in line value default=2 min=0 max=100",
];

/// The furthest a coordinate may be from the middle of the canvas.
const EDGE: f32 = 1_000_000.0;

/// How far apart `oj layout` puts the columns and rows of a patch.
const COLUMN: f32 = 240.0;
const ROW: f32 = 140.0;

/// The layout kinds, as the compiler takes them.
pub fn layout_kinds() -> Kinds {
    let mut kinds = Kinds::new();
    for text in LAYOUT_KINDS {
        let kind = parse_kind(text).expect("the layout kinds are well formed");
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

/// What is wrong with a layout, if anything.
pub fn check_layout(layout: &Patch) -> Result<(), Vec<String>> {
    let mut problems: Vec<String> = layout
        .wires
        .iter()
        .map(|w| format!("wire {} -> {}: nothing in a layout is wired", w.from, w.to))
        .collect();
    if let Err(errors) = compile(layout, &layout_kinds()) {
        problems.extend(errors.iter().map(|e| {
            let text = e.to_string();
            match text.contains("unknown kind") {
                true => format!(
                    "{text} (a layout holds place, draw.rect, draw.text, draw.arrow and draw.ink)"
                ),
                false => text,
            }
        }));
    }
    match problems.is_empty() {
        true => Ok(()),
        false => Err(problems),
    }
}

/// The items of a layout in the order they are drawn, the last one on top:
/// by `z`, and by id where that is the same.
pub fn drawn(layout: &Patch) -> Vec<&Node> {
    let z = |node: &Node| {
        let set = node.sets.iter().find(|(k, _)| k == "z");
        set.and_then(|(_, v)| v.number()).unwrap_or(0.0)
    };
    let mut items: Vec<&Node> = layout.nodes.iter().collect();
    sort_by(&mut items, |a, b| {
        z(a).total_cmp(&z(b)).then_with(|| a.id.cmp(&b.id))
    });
    items
}

/// The places in a layout whose node is not in the patch.
pub fn stale_places<'a>(patch: &Patch, layout: &'a Patch) -> Vec<&'a str> {
    let places = layout.nodes.iter().filter(|n| n.kind == "place");
    places
        .filter(|n| patch.node(&n.id).is_none())
        .map(|n| n.id.as_str())
        .collect()
}

/// The drawings that have the id of a node of the patch. An id is used once
/// in a layout, so such a node can have no place until the drawing has
/// another id: [`tidy_layout`] leaves it out, and the caller says so.
pub fn taken_ids<'a>(patch: &Patch, layout: &'a Patch) -> Vec<&'a Node> {
    let drawings = layout.nodes.iter().filter(|n| n.kind != "place");
    drawings.filter(|n| patch.node(&n.id).is_some()).collect()
}

/// The ops that tidy a layout for a patch: a place for every node that has
/// none, and no place for a node that is gone. Places that exist stay where
/// they are.
///
/// New nodes stand in columns from left to right, each one column after the
/// last node it reads from, and below what already stands in its column.
pub fn tidy_layout(patch: &Patch, layout: &Patch) -> Vec<Op> {
    let mut ops: Vec<Op> = stale_places(patch, layout)
        .into_iter()
        .map(|id| Op::Del { id: id.to_string() })
        .collect();
    // How many wires lead to each node at most. A patch that compiles has no
    // loop; one that does not is cut off after as many rounds as it has nodes.
    let mut column = vec![0usize; patch.nodes.len()];
    let at = |id: &str| patch.nodes.iter().position(|n| n.id == id);
    for _ in 0..patch.nodes.len() {
        let mut moved = false;
        for wire in &patch.wires {
            if let (Some(from), Some(to)) = (at(&wire.from.node), at(&wire.to.node)) {
                if column[to] <= column[from] && column[from] + 1 < patch.nodes.len() {
                    column[to] = column[from] + 1;
                    moved = true;
                }
            }
        }
        if !moved {
            break;
        }
    }
    let number = |node: &Node, port: &str| {
        let set = node.sets.iter().find(|(k, _)| k == port);
        set.and_then(|(_, v)| v.number()).unwrap_or(0.0)
    };
    // The lowest edge of what stands in each column already.
    let mut floor = vec![0.0f32; patch.nodes.len() + 1];
    let gone = stale_places(patch, layout);
    for item in layout
        .nodes
        .iter()
        .filter(|n| !gone.contains(&n.id.as_str()))
    {
        let c = (number(item, "x") / COLUMN + 0.5).max(0.0) as usize;
        let h = number(item, "h");
        let below = number(item, "y") + if h > 0.0 { h + 20.0 } else { ROW };
        let c = c.min(patch.nodes.len());
        floor[c] = floor[c].max(below);
    }
    for (node, c) in patch.nodes.iter().zip(column) {
        if layout.node(&node.id).is_some() {
            continue;
        }
        // A column that is full to the edge of the canvas takes more nodes
        // on its last row, so a layout that was valid stays valid.
        let y = floor[c].min(EDGE);
        floor[c] = y + ROW;
        ops.push(Op::Node {
            id: node.id.clone(),
            kind: "place".to_string(),
            sets: vec![
                (
                    "x".to_string(),
                    Const::Number((c as f32 * COLUMN).min(EDGE)),
                ),
                ("y".to_string(), Const::Number(y)),
            ],
        });
    }
    ops
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_column_keeps_the_layout_valid() {
        let patch = Patch::parse("node a k\nnode b k").unwrap();
        let mut layout = Patch::parse("node a place y=1000000").unwrap();
        for op in tidy_layout(&patch, &layout) {
            layout.apply(&op).unwrap();
        }
        check_layout(&layout).unwrap();
    }

    #[test]
    fn a_place_keeps_the_number_key_that_plays_its_node() {
        check_layout(
            &Patch::parse("node keys place x=0 y=0 key=2\nnode lead place key=9").unwrap(),
        )
        .unwrap();
        assert!(check_layout(&Patch::parse("node keys place key=10").unwrap()).is_err());
    }

    #[test]
    fn what_is_on_top_does_not_depend_on_the_order_of_the_file() {
        let one =
            Patch::parse("node box draw.rect z=2\nnode note draw.text\nnode ink draw.ink").unwrap();
        let other =
            Patch::parse("node note draw.text\nnode ink draw.ink\nnode box draw.rect z=2").unwrap();
        let ids = |layout: &Patch| -> Vec<String> {
            drawn(layout).iter().map(|n| n.id.clone()).collect()
        };
        assert_eq!(ids(&one), ["ink", "note", "box"]);
        assert_eq!(ids(&one), ids(&other));
    }

    #[test]
    fn tidy_places_new_nodes_and_drops_places_of_nodes_that_are_gone() {
        let patch = Patch::parse(
            "node osc k\nnode lfo k\nnode lp k\nnode out k\nwire osc.o -> lp.i\nwire lfo.o -> lp.c\nwire lp.o -> out.i",
        )
        .unwrap();
        let mut layout =
            Patch::parse("node gone place x=5\nnode note draw.text text=\"hi\"").unwrap();
        for op in tidy_layout(&patch, &layout) {
            layout.apply(&op).unwrap();
        }
        check_layout(&layout).unwrap();
        let text: Vec<String> = layout.ops().iter().map(ToString::to_string).collect();
        assert_eq!(
            text,
            [
                "node note draw.text text=\"hi\"",
                "node osc place x=0 y=140",
                "node lfo place x=0 y=280",
                "node lp place x=240 y=0",
                "node out place x=480 y=0",
            ]
        );
        // A place that exists stays; only what is new is placed.
        layout
            .apply(&Op::parse("set lp.y 900").unwrap().unwrap())
            .unwrap();
        let mut patch = patch;
        patch
            .apply(&Op::parse("node hat k").unwrap().unwrap())
            .unwrap();
        patch
            .apply(&Op::parse("wire osc.o -> hat.i").unwrap().unwrap())
            .unwrap();
        let ops: Vec<String> = tidy_layout(&patch, &layout)
            .iter()
            .map(ToString::to_string)
            .collect();
        assert_eq!(ops, ["node hat place x=240 y=1040"]);
        assert!(tidy_layout(
            &patch,
            &Patch::parse(&[text.join("\n"), ops.join("\n")].join("\n")).unwrap()
        )
        .is_empty());
    }
}
