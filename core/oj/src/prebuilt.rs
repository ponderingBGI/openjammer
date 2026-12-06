//! Kinds built ahead of time: what an installed app carries so that the
//! shipped kinds run on a computer with no compiler.
//!
//! `oj prebuilt build <dir>` builds every shipped kind that is built from
//! source and writes `<dir>/<kind>.wasm` for each, with an index:
//!
//! ```text
//! oj prebuilt 1
//! interface <version of the interface between host and kind>
//! kind <id> <key> <sha-256 of the module>
//! ```
//!
//! The key is the hash of everything the module is built from: the prelude,
//! the manifest, the source, the wrapper `oj` puts around it, and the
//! interface. `oj` runs a shipped kind from this folder when the key of its
//! source now is the one in the index and the module is the one the index
//! names; otherwise it builds the kind as before, and refuses it with the
//! reason when there is no compiler. `oj prebuilt check <dir>` says which
//! kinds are missing or stale, without a compiler: it compares keys, not
//! modules, so it does not depend on the compiler building the same bytes
//! twice.

use crate::kinds::{self, key_now, read_index, Library, PREBUILT_HEADER, PREBUILT_INDEX};
use std::path::{Path, PathBuf};

/// The library of the shipped kinds alone, as a bundle is made of them.
pub fn shipped() -> Library {
    Library::discover(&[kinds::shipped_root()])
}

/// The kinds of a library that are built from source and so have a module:
/// those found under `serves`.
fn buildable(library: &Library, serves: &Path) -> Result<Vec<(String, [u8; 32])>, Vec<String>> {
    let mut out = Vec::new();
    let mut problems = Vec::new();
    for (id, found) in &library.kinds {
        if !found
            .dir
            .as_ref()
            .is_some_and(|dir| dir.starts_with(serves))
        {
            continue;
        }
        match key_now(found) {
            Ok(Some(key)) => out.push((id.clone(), key)),
            Ok(None) => {}
            Err(e) => problems.push(e),
        }
    }
    match problems.is_empty() {
        true => Ok(out),
        false => Err(problems),
    }
}

/// Build every shipped kind into `out`, replacing what is there. Each kind is
/// built by this computer: a module in a cache is taken only if this computer
/// built it from that source, and the folder's old modules are never read.
/// Returns each kind with the size of its module.
pub fn build(
    mut library: Library,
    serves: &Path,
    out: &Path,
) -> Result<Vec<(String, usize)>, Vec<String>> {
    if !library.problems.is_empty() {
        return Err(library.problems);
    }
    // Only a folder of prebuilt modules is ever replaced: one whose index
    // says so in its first line (of any version, so an old one can be built
    // again). A file that is merely named `index` is not enough.
    if out.exists() && !is_prebuilt_folder(out) {
        return Err(vec![format!(
            "{} is not a folder of prebuilt kinds: move it away first",
            out.display()
        )]);
    }
    let kinds = buildable(&library, serves)?;
    library.prebuilt = None;
    for (id, _) in &kinds {
        let version = library.identity(id).map_err(|e| vec![e])?;
        library.held.insert(id.clone(), version);
    }
    // Beside the folder, never in it: `prebuilt/` and `prebuilt` are one place.
    let Some(name) = out.file_name() else {
        return Err(vec![format!(
            "{} has no name of its own: name the folder to build into",
            out.display()
        )]);
    };
    let mut staged = name.to_owned();
    staged.push(format!(".{}.new", std::process::id()));
    let new: PathBuf = out.with_file_name(staged);
    let _ = std::fs::remove_dir_all(&new);
    std::fs::create_dir_all(&new).map_err(|e| vec![format!("{}: {e}", new.display())])?;
    let filled = fill(&library, &kinds, &new);
    let done = filled.and_then(|said| {
        if out.exists() {
            std::fs::remove_dir_all(out).map_err(|e| vec![format!("{}: {e}", out.display())])?;
        }
        std::fs::rename(&new, out).map_err(|e| vec![format!("{}: {e}", out.display())])?;
        Ok(said)
    });
    if done.is_err() {
        let _ = std::fs::remove_dir_all(&new);
    }
    done
}

/// Whether a folder is one `oj prebuilt build` made: its index opens with
/// `oj prebuilt <version>`.
fn is_prebuilt_folder(dir: &Path) -> bool {
    let marker = PREBUILT_HEADER
        .rsplit_once(' ')
        .map_or(PREBUILT_HEADER, |(words, _)| words);
    std::fs::read_to_string(dir.join(PREBUILT_INDEX)).is_ok_and(|text| {
        text.lines()
            .next()
            .and_then(|line| line.trim().strip_prefix(marker))
            .is_some_and(|rest| rest.starts_with(' '))
    })
}

fn fill(
    library: &Library,
    kinds: &[(String, [u8; 32])],
    new: &Path,
) -> Result<Vec<(String, usize)>, Vec<String>> {
    let mut index = format!("{PREBUILT_HEADER}\ninterface {}\n", oj_core::abi::VERSION);
    let mut said = Vec::new();
    let mut problems = Vec::new();
    for (id, key) in kinds {
        let found = &library.kinds[id];
        let built = library.wasm(id).and_then(|(module, _)| {
            // The key is of the source that was built: one that changed
            // while it was built is not kept.
            if key_now(found)? != Some(*key) {
                return Err(format!(
                    "kind '{id}' changed while it was built: build again"
                ));
            }
            let file = new.join(format!("{id}.wasm"));
            std::fs::write(&file, &module).map_err(|e| format!("{}: {e}", file.display()))?;
            Ok(module)
        });
        match built {
            Ok(module) => {
                index.push_str(&format!(
                    "kind {id} {} {}\n",
                    crate::hash::hex(key),
                    crate::hash::hex(&crate::hash::of(&module))
                ));
                said.push((id.clone(), module.len()));
            }
            Err(e) => problems.push(e),
        }
    }
    let file = new.join(PREBUILT_INDEX);
    if let Err(e) = std::fs::write(&file, index) {
        problems.push(format!("{}: {e}", file.display()));
    }
    match problems.is_empty() {
        true => Ok(said),
        false => Err(problems),
    }
}

/// What is wrong with the folder `dir` as the prebuilt modules of the kinds
/// under `serves`: kinds with no module, modules built from other source,
/// modules that are not the ones listed, and modules of kinds that are not
/// there. Empty when the folder is up to date.
pub fn check(library: &Library, serves: &Path, dir: &Path) -> Vec<String> {
    let kinds = match buildable(library, serves) {
        Ok(kinds) => kinds,
        Err(problems) => return problems,
    };
    let entries = match read_index(dir) {
        Ok(entries) => entries,
        Err(e) => return vec![e],
    };
    let mut problems = library.problems.clone();
    for (id, key) in &kinds {
        let Some(entry) = entries.get(id) else {
            problems.push(format!("{id}: not built ahead of time"));
            continue;
        };
        if entry.key != crate::hash::hex(key) {
            problems.push(format!(
                "{id}: stale, its source changed since it was built ahead of time"
            ));
            continue;
        }
        let file = dir.join(format!("{id}.wasm"));
        match std::fs::read(&file) {
            Ok(bytes) if crate::hash::hex(&crate::hash::of(&bytes)) == entry.module => {}
            Ok(_) => problems.push(format!(
                "{id}: {} is not the module the index lists",
                file.display()
            )),
            Err(e) => problems.push(format!("{id}: {}: {e}", file.display())),
        }
    }
    for id in entries.keys() {
        if !kinds.iter().any(|(kind, _)| kind == id) {
            problems.push(format!(
                "{id}: built ahead of time, but not a shipped kind built from source"
            ));
        }
    }
    problems
}
