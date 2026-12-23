//! ComfyUI beside Openjammer: the workflows a person's own ComfyUI holds
//! become kinds (`comfy.<name>`), and run there.
//!
//! [`scan`] asks the server for its workflows and writes a kind for each into
//! an index, as a scan for plugins does. A kind is its manifest, the workflow
//! as ComfyUI saved it, and the recipe `oj-comfy` made of the two, and is run
//! by [`run`], this program again as a worker. [`server`] is the one place
//! that talks to ComfyUI.
//!
//! Which server that is, is this computer's to say and never a patch's: a
//! patch from somebody else cannot send a picture anywhere.

use std::path::{Path, PathBuf};

pub mod gate;
pub mod run;
pub mod scan;
pub mod server;

/// The program a kind made from a workflow names as its worker: `oj` itself.
pub const WORKER: &str = "oj-comfy";

/// The first argument that makes `oj` that worker. The second is the file
/// that says where the server is.
pub const RUN_WORD: &str = "__comfy";

/// The start of the id of every such kind.
pub const PREFIX: &str = "comfy.";

/// The recipe beside a kind's manifest, and the workflow as it was saved.
pub const RECIPE: &str = "run.json";
/// See [`RECIPE`].
pub const WORKFLOW: &str = "workflow.json";

/// Where the kinds of the server's workflows are kept: the folder in
/// `OJ_COMFY_KINDS`, or `~/.cache/openjammer/comfy`.
pub fn index_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_COMFY_KINDS") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
            Some(Path::new(&home).join(".cache/openjammer/comfy"))
        }
    }
}

/// Whether a worker line names the ComfyUI worker.
pub fn is_worker(worker: &[String]) -> bool {
    worker.first().is_some_and(|program| program == WORKER)
}

/// What to start for such a kind: this program, told where to find the
/// server's address.
pub(crate) fn command(helper: Option<&Path>) -> Result<Vec<String>, String> {
    let program = match helper {
        Some(oj) => oj.to_path_buf(),
        None => std::env::current_exe().map_err(|e| format!("cannot find oj itself: {e}"))?,
    };
    let found = index_dir().ok_or("there is no HOME to keep ComfyUI's address in")?;
    let word = |path: PathBuf| path.to_string_lossy().into_owned();
    Ok(vec![
        word(program),
        RUN_WORD.to_string(),
        word(found.join("shelf").join(server::FOUND)),
    ])
}

/// The index as the roots of a library name it.
fn index_now() -> Option<PathBuf> {
    index_dir()?.canonicalize().ok()
}

/// Whether a kind in `dir` is one the scan of this computer's own ComfyUI
/// made. It runs without being allowed first: adding ComfyUI was the yes to
/// that server, the workflow is the person's own, and nothing runs before
/// somebody presses Make.
pub(crate) fn is_own(dir: &Path) -> bool {
    index_now().is_some_and(|index| dir.parent() == Some(&index))
}

/// Whether a kind in `dir`, kept beside a patch, is a copy of one that this
/// computer's index has too: the index then follows ComfyUI, and the copy
/// does not.
pub(crate) fn follows_index(id: &str, dir: &Path) -> bool {
    let Some(index) = index_now().filter(|index| id.starts_with(PREFIX) && !dir.starts_with(index))
    else {
        return false;
    };
    let recipe = std::fs::read(dir.join(RECIPE)).unwrap_or_default();
    let recipe: serde_json::Value = serde_json::from_slice(&recipe).unwrap_or_default();
    let from = recipe.get("home").and_then(serde_json::Value::as_str);
    from.is_some()
        && from == scan::home(&index).as_deref()
        && index.join(id).join("kind.oj").exists()
}

/// Keep beside a patch, in its `kinds` folder, the workflows of this
/// computer's ComfyUI it uses, so that it opens and runs on another one. A
/// copy that is the same is left alone. Returns why any could not be kept.
pub fn keep(patch_path: &Path, library: &crate::kinds::Library, used: &[&str]) -> Vec<String> {
    let Some(beside) = patch_path.parent() else {
        return Vec::new();
    };
    let mut failed = Vec::new();
    for id in used.iter().filter(|id| id.starts_with(PREFIX)) {
        let own = library.kinds.get(*id).and_then(|f| f.dir.as_deref());
        let Some(own) = own.filter(|dir| is_own(dir)) else {
            continue;
        };
        if let Err(why) = copy(own, &beside.join("kinds").join(id), id, library) {
            failed.push(format!("{id} could not be kept beside the patch: {why}"));
        }
    }
    failed
}

fn copy(from: &Path, to: &Path, id: &str, library: &crate::kinds::Library) -> Result<(), String> {
    let files = ["kind.oj", RECIPE, WORKFLOW, "README.md"];
    let same = |name: &&str| {
        let now = std::fs::read(to.join(name)).ok();
        now.is_some() && now == std::fs::read(from.join(name)).ok()
    };
    if files.iter().all(same) {
        return Ok(());
    }
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for name in files {
        std::fs::copy(from.join(name), to.join(name)).map_err(|e| format!("{name}: {e}"))?;
    }
    // The person's own workflow stays theirs once ComfyUI has it no more.
    library.allow(id)
}

/// What a page shows of such a kind beside its ports: the workflow's name,
/// the file it is in ComfyUI, what the server lacks for it, and the words
/// each choice has there. A kind that came with a patch has its name alone.
pub(crate) fn json(dir: Option<&Path>, on: Option<&scan::Shelved>) -> String {
    let recipe = || -> Option<serde_json::Value> {
        serde_json::from_slice(&std::fs::read(dir?.join(RECIPE)).ok()?).ok()
    };
    let said = match on {
        Some(on) => serde_json::json!({
            "title": on.title, "file": on.file, "missing": on.missing, "choices": on.choices,
            "sockets": on.sockets,
        }),
        None => {
            let recipe = recipe().unwrap_or_default();
            let sockets = oj_comfy::face::sockets(&recipe);
            serde_json::json!({ "title": recipe.get("title"), "sockets": sockets })
        }
    };
    said.to_string()
}

/// What the last look at this computer's ComfyUI left, for a library that
/// reads its kinds.
pub(crate) fn shelf(roots: &[PathBuf]) -> scan::Shelf {
    match index_now().filter(|index| roots.contains(index)) {
        Some(index) => scan::Shelf::read(&index),
        None => scan::Shelf::default(),
    }
}

/// Whether a page has to read the kinds again for the workflows in them.
pub(crate) fn differ(old: &crate::kinds::Library, new: &crate::kinds::Library) -> bool {
    let workflows = |library: &crate::kinds::Library| -> Vec<(String, String)> {
        let kinds = library.kinds.range(PREFIX.to_string()..);
        let kinds = kinds.take_while(|(id, _)| id.starts_with(PREFIX));
        kinds
            .map(|(id, found)| (id.clone(), found.manifest().to_string()))
            .collect()
    };
    old.shelf != new.shelf || workflows(old) != workflows(new)
}
