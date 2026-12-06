//! The merge log beside a patch: `<patch>.log`.
//!
//! The patch file stays clean text. The log holds the same edits as stamped
//! ops (see [`oj_core::Doc`]), which is what lets two copies of a patch that
//! were edited apart be merged. A patch that is edited by hand, by `oj op` or
//! by `oj serve` does not touch its log: the next `oj merge` sees what the
//! file holds that the log does not and stamps it then, with the time the
//! file was last written.

use oj_core::{diff, Clock, Doc, Op, Patch};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Where the log of a patch is kept: beside it, with `.log` added.
pub fn log_file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".log");
    PathBuf::from(name)
}

/// The name this computer signs its ops with: `OJ_PEER`, or the name kept in
/// `~/.config/openjammer/peer`, which is made up on first use. It says
/// nothing about the person or the computer.
pub fn peer() -> Result<String, String> {
    let fits = |name: &str, from: &str| match Clock::new(name) {
        Some(_) => Ok(name.to_string()),
        None => Err(format!(
            "{from} holds '{name}', which is not a name: use letters, digits, '.', '_' and '-'"
        )),
    };
    if let Ok(name) = std::env::var("OJ_PEER") {
        return fits(name.trim(), "OJ_PEER");
    }
    let home = std::env::var_os("HOME")
        .ok_or("set OJ_PEER to a name for this computer: there is no home folder to keep one in")?;
    let file = Path::new(&home).join(".config/openjammer/peer");
    if let Ok(text) = std::fs::read_to_string(&file) {
        return fits(text.trim(), &file.display().to_string());
    }
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    let name = format!("p{:08x}", hasher.finish() as u32);
    let kept = file
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&file, format!("{name}\n")));
    kept.map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(name)
}

/// A patch file with its log, brought up to date with the file.
pub struct Kept {
    /// The patch as the file holds it.
    pub patch: Patch,
    /// Every stamped op: the log, and what the file held that it did not.
    pub doc: Doc,
    /// This computer's clock, past every stamp in the doc.
    pub clock: Clock,
    /// Whether a log was found.
    pub had_log: bool,
    /// The ops the file held that the log did not know.
    pub caught_up: Vec<Op>,
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Read the log of the patch at `path`, whose text is `text`, and stamp as
/// `peer` whatever the file holds that the log does not. `extra` are the
/// folders of kinds given besides the patch's own (`--kinds`).
pub fn open(path: &Path, text: &str, peer: &str, extra: &[PathBuf]) -> Result<Kept, Vec<String>> {
    open_beside(path, text, peer, None, extra)
}

/// Like [`open`], for a copy that is about to be merged into `beside`: what
/// is stamped now gets no stamp that `beside` already holds. Two files
/// without a log that were written in the same millisecond on one computer
/// would otherwise give different edits the same stamp, and one would be
/// taken for a copy of the other.
pub fn open_beside(
    path: &Path,
    text: &str,
    peer: &str,
    beside: Option<&Doc>,
    extra: &[PathBuf],
) -> Result<Kept, Vec<String>> {
    let kinds = crate::kinds_of(path, extra);
    let patch = crate::read_patch(path, text, &kinds)?;
    let log = log_file(path);
    let (mut doc, had_log) = match std::fs::read_to_string(&log) {
        Ok(text) => {
            let doc = Doc::parse(&text).map_err(|errors| {
                let log = log.display();
                errors
                    .iter()
                    .map(|e| format!("{log}: {e}"))
                    .collect::<Vec<_>>()
            })?;
            (doc, true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Doc::new(), false),
        Err(e) => return Err(vec![format!("{}: {e}", log.display())]),
    };
    let mut clock = Clock::new(peer).ok_or_else(|| vec![format!("'{peer}' is not a name")])?;
    if let Some(latest) = doc.latest() {
        clock.see(latest);
    }
    // The file was edited no later than it was last written.
    let written = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .unwrap_or_else(|_| SystemTime::now());
    // The time the next stamp made here will carry.
    let now = millis(written).max(doc.latest().map_or(0, |stamp| stamp.time));
    for taken in beside.iter().flat_map(|doc| doc.ops()) {
        if taken.stamp.peer == peer && taken.stamp.time == now {
            clock.see(&taken.stamp);
        }
    }
    // A value a swap made pointless is not taken for an edit of this file.
    let caught_up = diff(&doc.patch_with(&kinds), &patch);
    for op in &caught_up {
        let stamped = doc.stamp(op, clock.tick(millis(written)));
        doc.merge(stamped);
    }
    Ok(Kept {
        patch,
        doc,
        clock,
        had_log,
        caught_up,
    })
}

/// Write the log of the patch at `path`.
pub fn save(path: &Path, doc: &Doc) -> std::io::Result<()> {
    let mut text = String::from(
        "# The merge log of the patch beside it: every edit with who made it and when.\n\
         # Written by `oj merge` and by an engine that syncs. Without it the patch still\n\
         # runs, but a copy that was edited elsewhere can no longer be merged into it\n\
         # cleanly.\n",
    );
    for op in doc.ops() {
        text.push_str(&format!("{op}\n"));
    }
    crate::replace(&log_file(path), &text)
}
