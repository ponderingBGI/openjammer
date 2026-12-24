//! Where a plugin's window was, so that it opens there again.
//!
//! This computer's own, kept in [`file`] and never in a patch: another
//! computer has other screens. A line is `<kind> <node> <place>`, the place as
//! the plugin's host says it: `<x> <y> <width> <height>`.

use crate::kinds;
use std::path::{Path, PathBuf};

/// The most windows remembered: the one longest unmoved is forgotten first.
const MOST: usize = 500;

/// The file they are in: `OJ_PLUGIN_WINDOWS`, or
/// `~/.config/openjammer/plugin-windows`.
pub(crate) fn file() -> PathBuf {
    kinds::config_file("OJ_PLUGIN_WINDOWS", "plugin-windows")
}

/// The place of the window of a node of this kind, if it had one.
pub(crate) fn place(file: &Path, kind: &str, node: &str) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    let start = format!("{kind} {node} ");
    (text.lines().find_map(|l| l.strip_prefix(&start))).map(str::to_string)
}

/// Keep where it is now.
pub(crate) fn keep(file: &Path, kind: &str, node: &str, place: &str) -> Result<(), String> {
    let start = format!("{kind} {node} ");
    let line = format!("{start}{place}");
    crate::change_file(file, |text| {
        let mut lines: Vec<&str> = text.lines().filter(|l| !l.starts_with(&start)).collect();
        lines.push(&line);
        let first = lines.len().saturating_sub(MOST);
        Ok(Some(lines[first..].join("\n") + "\n"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_found_where_it_was_last_and_the_oldest_is_forgotten() {
        let dir = std::env::temp_dir().join(format!("oj-windows-{}", std::process::id()));
        let file = dir.join("plugin-windows");
        assert_eq!(place(&file, "clap.a", "synth"), None);
        keep(&file, "clap.a", "synth", "10 20 300 200").unwrap();
        keep(&file, "clap.a", "synth2", "1 2 3 4").unwrap();
        keep(&file, "clap.a", "synth", "-50 20 300 200").unwrap();
        let at = |node: &str| place(&file, "clap.a", node);
        assert_eq!(at("synth").as_deref(), Some("-50 20 300 200"));
        assert_eq!(at("synth2").as_deref(), Some("1 2 3 4"));
        assert_eq!(place(&file, "clap.b", "synth"), None);
        for k in 0..MOST - 1 {
            keep(&file, "clap.c", &format!("n{k}"), "0 0 1 1").unwrap();
        }
        assert_eq!(at("synth2"), None);
        assert!(at("synth").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
