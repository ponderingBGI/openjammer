//! Where things are on a canvas: the layout file `<patch>.layout`.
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

use oj_core::Patch;
pub use oj_core::{
    check_layout as check, layout_kinds as kinds, stale_places as stale, taken_ids as taken,
    tidy_layout as tidy,
};
use std::path::{Path, PathBuf};

/// Where the layout of a patch is kept: beside it, with `.layout` added.
pub fn file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".layout");
    PathBuf::from(name)
}

/// Whether a file is a layout, by its name.
pub fn is_layout(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "layout")
}

/// Read a layout and check it like a patch, against the layout kinds: every
/// kind is one of them, every value fits its port, and nothing is wired.
pub fn read(name: &str, text: &str) -> Result<Patch, Vec<String>> {
    let layout = Patch::parse(text).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })?;
    check(&layout).map_err(|problems| {
        let named = problems.iter().map(|p| format!("{name}: {p}"));
        named.collect::<Vec<_>>()
    })?;
    Ok(layout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_layout_is_checked_against_the_layout_kinds() {
        let good = "node osc place x=40 y=80\nnode note draw.text x=10 y=10 text=\"the bass\" colour=1,0.8,0\nnode a draw.arrow from=\"note\" to=\"osc\"\nnode box draw.rect w=300 h=200 fill=0,0,0,0.2\nnode ink draw.ink points=\"0,0 4,2 9,3\"";
        assert_eq!(read("l", good).unwrap().nodes.len(), 5);
        for (bad, why) in [
            ("node osc audio.saw", "unknown kind"),
            ("node osc place depth=1", "depth"),
            ("node osc place x=hello", "x"),
            ("node osc place w=-5", "w"),
            (
                "node a place\nnode b place\nwire a.x -> b.x",
                "nothing in a layout is wired",
            ),
        ] {
            let problems = read("l", bad).unwrap_err().join("\n");
            assert!(problems.contains(why), "{bad}: {problems}");
        }
    }
}
