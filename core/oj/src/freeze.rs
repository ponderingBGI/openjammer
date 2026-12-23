//! Freezing a patch: keeping the kinds it uses, built, beside it.
//!
//! `oj freeze` writes `<patch>.frozen`, a folder of kinds like any other,
//! with one difference: a kind built from source has its built module
//! beside its source, and that module is what runs. A frozen patch plays the
//! same on a computer with no compiler, and keeps playing the same while
//! the kinds it was made from are edited further. The patch is pinned to
//! what was frozen, so a module that is swapped afterwards does not run.
//!
//! A frozen module is still a sandboxed one. Native code was measured and
//! not chosen: see the build plan.

use crate::kinds::{self, Library, FROZEN_FOR};
use crate::trust;
use oj_core::Patch;
use std::path::{Path, PathBuf};

/// Freeze the patch at `path`: build every kind it uses, keep them in
/// `<patch>.frozen` and pin the patch to them. Says what happened to each
/// kind: `frozen`, `kept` for one that is found nowhere but among the kinds
/// frozen before, or `not frozen` for one run by a worker.
///
/// Kinds are taken from where they are edited, not from an earlier freeze,
/// so freezing again takes in what changed since.
pub fn freeze(
    path: &Path,
    patch: &Patch,
    extra_kinds: &[PathBuf],
) -> Result<Vec<(String, &'static str)>, Vec<String>> {
    if trust::mode().map_err(|e| vec![e])? == trust::Mode::Locked {
        return Err(vec![
            "in locked mode this computer does not freeze: a frozen patch comes with its pins, from someone who looked at its kinds".to_string(),
        ]);
    }
    let frozen = kinds::frozen_root(path);
    let old = frozen.canonicalize().unwrap_or_else(|_| frozen.clone());
    // The kinds as they are edited come first, and the ones frozen before
    // last: those stand in for a kind that is nowhere else any more.
    let mut roots = kinds::roots(Some(path), extra_kinds);
    roots.retain(|root| *root != old && *root != frozen);
    roots.push(frozen.clone());
    // A kind that is edited and broken is not passed over for the one
    // frozen before. What is wrong with the old frozen folder itself does
    // not stop a new freeze: freezing again is how it is mended.
    let edited = Library::discover(&roots[..roots.len() - 1]);
    if !edited.problems.is_empty() {
        return Err(edited.problems);
    }
    let mut library = Library::discover(&roots);
    // Every kind is held to what it is now, as a pinned one is: a module
    // that lies in a cache is frozen only if this computer built it from
    // this source, and any other is built again.
    let mut held = std::collections::BTreeMap::new();
    for id in trust::used(patch, &library) {
        held.insert(id.clone(), library.identity(&id).map_err(|e| vec![e])?);
    }
    library.held = held;
    oj_core::compile(patch, &library.specs()).map_err(|errors| {
        let name = path.display();
        let lines = errors.iter().map(|e| format!("{name}: {e}"));
        lines.collect::<Vec<_>>()
    })?;

    let mut new = frozen.as_os_str().to_owned();
    new.push(format!(".{}.new", std::process::id()));
    let new = PathBuf::from(new);
    std::fs::create_dir(&new).map_err(|e| vec![format!("{}: {e}", new.display())])?;
    let filled = fill(&new, patch, &library);
    let said = filled.and_then(|said| {
        swap(&new, &frozen).map_err(|e| vec![e])?;
        Ok(said)
    });
    if said.is_err() {
        let _ = std::fs::remove_dir_all(&new);
    }
    let said = said?;
    // The pins are of the kinds the patch now finds: the frozen ones.
    let library = Library::discover(&kinds::roots(Some(path), extra_kinds));
    trust::pin(path, patch, &library)?;
    Ok(said)
}

/// Write every kind the patch uses into the folder `new`.
fn fill(
    new: &Path,
    patch: &Patch,
    library: &Library,
) -> Result<Vec<(String, &'static str)>, Vec<String>> {
    let put = |file: PathBuf, bytes: &[u8]| {
        std::fs::write(&file, bytes).map_err(|e| format!("{}: {e}", file.display()))
    };
    let read = |file: PathBuf| std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()));
    let mut said = Vec::new();
    let mut problems = Vec::new();
    for id in trust::used(patch, library) {
        let found = &library.kinds[&id];
        let Some(dir) = &found.dir else { continue };
        if !found.spec.worker.is_empty() {
            // A worker is a program of the computer it runs on.
            said.push((id, "not frozen"));
            continue;
        }
        let to = new.join(&id);
        let one = || -> Result<(), String> {
            std::fs::create_dir(&to).map_err(|e| format!("{}: {e}", to.display()))?;
            put(to.join("kind.oj"), found.manifest().as_bytes())?;
            // A written kind may have no README (`kinds::read`).
            let readme = dir.join("README.md");
            if !(found.written() && !readme.exists()) {
                put(to.join("README.md"), &read(readme)?)?;
            }
            if let Some(inner) = found.inner() {
                return put(to.join("patch.oj"), inner.as_bytes());
            }
            // The source kept is the source that was built: one that
            // changed while it was built is not frozen.
            let body = found.body();
            let source = read(dir.join(body))?;
            let (module, _) = library.wasm(&id)?;
            if read(dir.join(body))? != source {
                return Err(format!(
                    "kind '{id}' changed while it was frozen: freeze again"
                ));
            }
            put(to.join(body), &source)?;
            put(to.join("kind.wasm"), &module)
        };
        match one() {
            Ok(()) if found.frozen() => said.push((id, "kept")),
            Ok(()) => said.push((id, "frozen")),
            Err(problem) => problems.push(problem),
        }
    }
    let marked = put(
        new.join(FROZEN_FOR),
        format!("{}\n", oj_core::abi::VERSION).as_bytes(),
    );
    problems.extend(marked.err());
    match problems.is_empty() {
        true => Ok(said),
        false => Err(problems),
    }
}

/// Whether a folder is one `oj freeze` made: it says which interface its
/// modules were built for. Nothing else is ever removed.
fn is_ours(frozen: &Path) -> bool {
    frozen.join(FROZEN_FOR).is_file()
}

/// Why a folder at the place of frozen kinds cannot be replaced or
/// removed, if it cannot. `Ok(false)` when nothing is there.
fn there(frozen: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(frozen) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}: {e}", frozen.display())),
        Ok(found) if !found.is_dir() || !is_ours(frozen) => Err(format!(
            "{} is not a folder of frozen kinds: move it away first",
            frozen.display()
        )),
        Ok(_) => Ok(true),
    }
}

/// Put the folder `new` where the frozen kinds of a patch are kept, in
/// place of the ones frozen before. Those are moved aside first and removed
/// last, so that a freeze that is cut short leaves one of the two whole.
fn swap(new: &Path, frozen: &Path) -> Result<(), String> {
    let cannot = |e: std::io::Error| format!("{}: {e}", frozen.display());
    let mut aside = frozen.as_os_str().to_owned();
    aside.push(format!(".{}.old", std::process::id()));
    let aside = PathBuf::from(aside);
    let had = there(frozen)?;
    if had {
        std::fs::rename(frozen, &aside).map_err(cannot)?;
    }
    if let Err(e) = std::fs::rename(new, frozen) {
        let back = match had {
            true => std::fs::rename(&aside, frozen),
            false => Ok(()),
        };
        return Err(match back {
            Ok(()) => cannot(e),
            Err(_) => format!(
                "{}; the kinds frozen before are in {}",
                cannot(e),
                aside.display()
            ),
        });
    }
    if had {
        let _ = std::fs::remove_dir_all(&aside);
    }
    Ok(())
}

/// Remove the frozen kinds of a patch, if it has any. Says whether it had.
fn remove(frozen: &Path) -> Result<bool, String> {
    if !there(frozen)? {
        return Ok(false);
    }
    std::fs::remove_dir_all(frozen)
        .map(|()| true)
        .map_err(|e| format!("{}: {e}", frozen.display()))
}

/// Let a patch go back to the kinds as they are edited: remove its frozen
/// kinds. Says whether it had any. Its pins are of the frozen kinds and are
/// left for the person to renew with `oj pin`.
pub fn thaw(path: &Path) -> Result<bool, String> {
    if trust::mode()? == trust::Mode::Locked {
        return Err(
            "in locked mode this computer does not thaw: it runs a frozen patch as it came"
                .to_string(),
        );
    }
    remove(&kinds::frozen_root(path))
}
