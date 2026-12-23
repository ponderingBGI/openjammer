//! A workflow somebody drops on the canvas, as a kind beside the patch.
//!
//! It is read as ComfyUI saves it or as it exports it, with what the
//! person's ComfyUI says of its nodes, so ComfyUI has to be open. Nothing is
//! written there and nothing runs: the workflow is kept with the patch, and
//! going inside its node opens it in ComfyUI, where it can be saved.
//!
//! A picture ComfyUI made carries its workflow, and is taken as that: the
//! picture is what the kind makes from its inputs as they come, so a node of
//! it shows it at once and Make goes on from there.

use super::index_dir;
use super::scan::{classes, draw, find, kind_id, Shelf, MOST_BYTES};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How long ComfyUI may take to say what it has.
const PATIENCE: Duration = Duration::from_secs(60);

/// Where a kind is made before it is moved into `kinds`: beside them, on the
/// same disk, where nobody looks for one.
pub(super) fn aside(kinds: &Path) -> PathBuf {
    let project = kinds.parent().unwrap_or(Path::new("."));
    let thread = std::thread::current().id();
    project.join(format!(".oj-workflow-{}-{thread:?}", std::process::id()))
}

/// A workflow that is a kind now.
pub struct Added {
    /// Its id.
    pub kind: String,
    /// The picture it was read from, as the engine holds one: what the kind
    /// makes from its inputs as they come.
    pub made: Option<Vec<u8>>,
}

/// Whether some text is a workflow, as far as that shows without a server.
fn is_workflow(text: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Map<_, serde_json::Value>>(text).is_ok()
}

/// The name of a picture without the number ComfyUI put behind it:
/// `fox` for `fox_00004_`.
fn uncounted(name: &str) -> &str {
    let numbered = name.strip_suffix('_').and_then(|n| n.rsplit_once('_'));
    match numbered {
        Some((plain, n)) if n.len() == 5 && n.bytes().all(|b| b.is_ascii_digit()) => plain,
        _ => name,
    }
}

/// Add the workflow in `bytes`, called `title`, to `kinds`, the folder of
/// the kinds beside a patch, and answer with its kind. One that is there
/// already, or that the person has in ComfyUI, is that kind. `bytes` may be
/// a PNG file ComfyUI made, which is taken only when its picture is all that
/// its workflow makes: a node could not show one of several.
pub fn add(kinds: &Path, title: &str, bytes: &[u8]) -> Result<Added, String> {
    if bytes.len() > MOST_BYTES {
        return Err("too large for a ComfyUI workflow".into());
    }
    let title = title.trim();
    let title = [".json", ".png"]
        .iter()
        .find_map(|ending| title.strip_suffix(ending))
        .unwrap_or(title)
        .trim();
    let title = uncounted(title);
    let title = if title.is_empty() { "Workflow" } else { title };
    let picture = bytes.starts_with(b"\x89PNG");
    // Both are said before a server is looked for, as they are so wherever
    // that is. The workflow as it was drawn opens in ComfyUI as such; what
    // ran is there without it.
    let text = match picture {
        true => ["workflow", "prompt"]
            .iter()
            .filter_map(|key| crate::png::said(bytes, key))
            .map(str::as_bytes)
            .find(|text| is_workflow(text))
            .ok_or("this picture holds no ComfyUI workflow")?,
        false => bytes,
    };
    if !is_workflow(text) {
        return Err("not a ComfyUI workflow".into());
    }
    let made = match picture {
        true => Some(crate::picture_file::read(bytes)?.picture),
        false => None,
    };
    let index = index_dir().ok_or("there is no HOME to keep ComfyUI's workflows in")?;
    let drawn = draw(title, text, &classes(&find()?, Instant::now() + PATIENCE)?)?;
    let outs = drawn.recipe["outs"].as_array();
    if picture && !outs.is_some_and(|o| o.len() == 1 && o[0]["data"] == "picture") {
        return Err("this picture is not all that its workflow makes".into());
    }

    let shelf = Shelf::read(&index);
    let own = shelf.kinds.iter().filter(|(_, on)| on.file.is_some());
    let ids = own.map(|(id, _)| id);
    if let Some(id) = ids.into_iter().find(|id| drawn.is_in(&index.join(id))) {
        let kind = id.clone();
        return Ok(Added { kind, made });
    }
    // Its name, or that with a mark of its own when the name is taken.
    let mark = crate::hash::hex(&crate::hash::of(text));
    let plain = kind_id(title, &mark, &shelf);
    let taken = |id: &str| kinds.join(id).exists() && !drawn.is_in(&kinds.join(id));
    let id = match taken(&plain) {
        true => format!("{plain}-{}", &mark[..6]),
        false => plain,
    };
    if !drawn.is_in(&kinds.join(&id)) {
        std::fs::create_dir_all(kinds).map_err(|e| format!("{}: {e}", kinds.display()))?;
        drawn.write(&id, kinds, &aside(kinds))?;
    }
    drawn.keep_as_guest(&index)?;
    Ok(Added { kind: id, made })
}
