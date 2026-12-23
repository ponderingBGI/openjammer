//! A workflow somebody drops on the canvas, as a kind beside the patch.
//!
//! It is read as ComfyUI saves it or as it exports it, with what the
//! person's ComfyUI says of its nodes, so ComfyUI has to be open. Nothing is
//! written there and nothing runs: the workflow is kept with the patch, and
//! going inside its node opens it in ComfyUI, where it can be saved.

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

/// Add the workflow in `bytes`, called `title`, to `kinds`, the folder of
/// the kinds beside a patch, and answer with its kind. One that is there
/// already, or that the person has in ComfyUI, is that kind.
pub fn add(kinds: &Path, title: &str, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MOST_BYTES {
        return Err("too large for a ComfyUI workflow".into());
    }
    let title = title.trim().trim_end_matches(".json").trim();
    let title = if title.is_empty() { "Workflow" } else { title };
    // Said before a server is looked for, as it is so wherever that is.
    if serde_json::from_slice::<serde_json::Map<_, serde_json::Value>>(bytes).is_err() {
        return Err("not a ComfyUI workflow".into());
    }
    let index = index_dir().ok_or("there is no HOME to keep ComfyUI's workflows in")?;
    let drawn = draw(title, bytes, &classes(&find()?, Instant::now() + PATIENCE)?)?;

    let shelf = Shelf::read(&index);
    let own = shelf.kinds.iter().filter(|(_, on)| on.file.is_some());
    let ids = own.map(|(id, _)| id);
    if let Some(id) = ids.into_iter().find(|id| drawn.is_in(&index.join(id))) {
        return Ok(id.clone());
    }
    // Its name, or that with a mark of its own when the name is taken.
    let mark = crate::hash::hex(&crate::hash::of(bytes));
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
    Ok(id)
}
