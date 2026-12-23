//! How far kinds are trusted: the trust mode, and pinning kinds by hash.
//!
//! A patch can pin the kinds it uses: `<patch>.pins` lists each one with the
//! hash of everything it is built from. A pinned kind that is no longer the
//! version that was pinned does not run, so a kind cannot turn into
//! something else under a patch that was looked at.
//!
//! The trust mode says what must be pinned. It is the word in `OJ_TRUST`, or
//! in `~/.config/openjammer/trust`:
//!
//! - `open`, the default: pins are kept when a patch has them. Nothing has
//!   to be pinned.
//! - `cautious`: a kind that is not one of the shipped ones runs only when
//!   it is pinned, a plugin only when its file is allowed by its hash
//!   (`oj grant`), and nothing is built or run unconfined.
//! - `locked`, for a computer that runs other people's patches: every kind
//!   runs only when it is pinned, no plugin runs, nothing is built or run
//!   unconfined, and this computer neither pins nor allows a worker: both
//!   come with the patch from someone who looked.

use crate::kinds::{self, Library};
use oj_core::Patch;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// How far kinds are trusted on this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Kinds run as they are found.
    Open,
    /// Kinds from outside the shipped ones must be pinned.
    Cautious,
    /// Every kind must be pinned, and nothing is pinned or allowed here.
    Locked,
}

/// The trust mode: `OJ_TRUST`, or the word in `~/.config/openjammer/trust`,
/// or open. A word that is not a mode is an error, never a guess.
pub fn mode() -> Result<Mode, String> {
    let (word, from) = match std::env::var("OJ_TRUST") {
        Ok(word) => (word, "OJ_TRUST".to_string()),
        Err(_) => {
            let Some(home) = std::env::var_os("HOME") else {
                return Ok(Mode::Open);
            };
            let file = Path::new(&home).join(".config/openjammer/trust");
            match std::fs::read_to_string(&file) {
                Ok(word) => (word, file.display().to_string()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Mode::Open),
                Err(e) => return Err(format!("{}: {e}", file.display())),
            }
        }
    };
    match word.trim() {
        "open" => Ok(Mode::Open),
        "cautious" => Ok(Mode::Cautious),
        "locked" => Ok(Mode::Locked),
        other => Err(format!(
            "{from} holds '{other}', which is not a trust mode (open, cautious or locked)"
        )),
    }
}

/// Where the pins of a patch are kept: beside it, with `.pins` added.
pub fn pins_file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".pins");
    PathBuf::from(name)
}

/// The kinds the pins beside the patch at `path` name, whatever version
/// they pin. Empty when it has none or they cannot be read.
pub fn pinned(path: &Path) -> BTreeSet<String> {
    match read(&pins_file(path)) {
        Ok(Some(pins)) => pins.into_keys().collect(),
        _ => BTreeSet::new(),
    }
}

/// The kinds a patch uses that are made of files: its nodes' kinds, the
/// kinds inside a kind made of a patch, and the converters the compiler puts
/// on wires. A kind the host provides has no files and is not among them.
pub fn used(patch: &Patch, library: &Library) -> BTreeSet<String> {
    let mut ids: BTreeSet<String> = BTreeSet::new();
    let mut open: Vec<&str> = patch.nodes.iter().map(|n| n.kind.as_str()).collect();
    while let Some(id) = open.pop() {
        let Some(found) = library.kinds.get(id) else {
            continue;
        };
        if found.dir.is_some() && ids.insert(id.to_string()) {
            if let Some(inner) = &found.spec.patch {
                open.extend(inner.nodes.iter().map(|n| n.kind.as_str()));
            }
        }
    }
    if let Ok(program) = oj_core::compile(patch, &library.specs()) {
        let files = |id: &&String| library.kinds.get(*id).is_some_and(|f| f.dir.is_some());
        ids.extend(program.kinds.iter().filter(files).cloned());
    }
    ids
}

fn hashes(
    ids: &BTreeSet<String>,
    library: &Library,
) -> Result<BTreeMap<String, [u8; 32]>, Vec<String>> {
    let mut pins = BTreeMap::new();
    let mut problems = Vec::new();
    for id in ids {
        match library.identity(id) {
            Ok(hash) => drop(pins.insert(id.clone(), hash)),
            Err(problem) => problems.push(problem),
        }
    }
    match problems.is_empty() {
        true => Ok(pins),
        false => Err(problems),
    }
}

/// Read a pins file. `Ok(None)` when the patch has none.
fn read(file: &Path) -> Result<Option<BTreeMap<String, String>>, Vec<String>> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(vec![format!("{}: {e}", file.display())]),
    };
    let mut pins = BTreeMap::new();
    let mut problems = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let line = line.split('#').next().unwrap_or("");
        match line.split_whitespace().collect::<Vec<_>>().as_slice() {
            [] => {}
            ["pin", id, hash] if hash.len() == 64 => {
                pins.insert(id.to_string(), hash.to_string());
            }
            _ => problems.push(format!(
                "{}: line {}: expected: pin <kind> <hash>",
                file.display(),
                i + 1
            )),
        }
    }
    match problems.is_empty() {
        true => Ok(Some(pins)),
        false => Err(problems),
    }
}

/// Pin every kind the patch at `path` uses to what it is now, and say what
/// changed: each kind with `new`, `changed` or `same`.
pub fn pin(
    path: &Path,
    patch: &Patch,
    library: &Library,
) -> Result<Vec<(String, &'static str)>, Vec<String>> {
    if mode().map_err(|e| vec![e])? == Mode::Locked {
        return Err(vec![
            "in locked mode this computer does not pin: pins come with the patch, from someone who looked at its kinds".to_string(),
        ]);
    }
    let file = pins_file(path);
    let before = read(&file)?.unwrap_or_default();
    let now = hashes(&used(patch, library), library)?;
    let mut text = String::from(
        "# The kinds this patch was looked at with. A kind that is no longer the version\n\
         # pinned here does not run; `oj pin` pins what is there now.\n",
    );
    let mut said = Vec::new();
    for (id, hash) in &now {
        let hash = &crate::hash::hex(hash);
        text.push_str(&format!("pin {id} {hash}\n"));
        let what = match before.get(id) {
            Some(old) if old == hash => "same",
            Some(_) => "changed",
            None => "new",
        };
        said.push((id.clone(), what));
    }
    crate::replace(&file, &text).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    Ok(said)
}

/// Keep the pin of a kind that the service wrote itself (a group made of
/// nodes, an edit inside a kind made of a patch) with what it is now, so
/// that the patch's own edit is not refused as a kind that changed. A pin
/// is written only where one is kept or wanted: when the patch pins that
/// kind, or when the trust mode is cautious, which wants every kind of a
/// patch's own pinned. A locked computer decides nothing itself, so there
/// such an edit is refused.
///
/// Returns `None` when the pins file was left alone, and otherwise its text
/// before (`None` when there was none), to put back when the edit is not
/// made after all.
pub fn repin(
    path: &Path,
    id: &str,
    library: &Library,
) -> Result<Option<Option<String>>, Vec<String>> {
    let mode = mode().map_err(|e| vec![e])?;
    if mode == Mode::Locked {
        return Err(vec![LOCKED.to_string()]);
    }
    let file = pins_file(path);
    let pins = read(&file)?;
    let pinned = pins.as_ref().is_some_and(|pins| pins.contains_key(id));
    if !pinned && mode != Mode::Cautious {
        return Ok(None);
    }
    let before = match std::fs::read_to_string(&file) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(vec![format!("{}: {e}", file.display())]),
    };
    let hash = crate::hash::hex(&library.identity(id).map_err(|e| vec![e])?);
    let line = format!("pin {id} {hash}");
    let mut text = String::new();
    let mut put = false;
    for old in before.as_deref().unwrap_or("").lines() {
        let words: Vec<&str> = old
            .split('#')
            .next()
            .unwrap_or("")
            .split_whitespace()
            .collect();
        if matches!(words.as_slice(), ["pin", kind, _] if *kind == id) {
            if !put {
                text.push_str(&line);
                text.push('\n');
                put = true;
            }
            continue;
        }
        text.push_str(old);
        text.push('\n');
    }
    if !put {
        text.push_str(&line);
        text.push('\n');
    }
    crate::replace(&file, &text).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    Ok(Some(before))
}

/// Put a pins file back as [`repin`] found it. An error says the pins file
/// could not be put back, and so may pin what was refused.
pub fn unpin(path: &Path, before: Option<String>) -> Result<(), String> {
    let file = pins_file(path);
    match before {
        Some(text) => crate::replace(&file, &text),
        None => match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
    .map_err(|e| {
        format!(
            "{}: the pins file could not be put back, and may pin the change that was refused: {e}",
            file.display()
        )
    })
}

/// Whether the service may change a kind of the patch at `path` whose files
/// are now `identity` (see [`kinds::patch_identity`]), and pin the change it
/// makes ([`repin`]). It may only when the change starts from what was looked
/// at: a kind the patch pins must still be the version pinned, so a change
/// made to its files from outside is never pinned by an edit made here; and
/// in cautious mode, where every kind of a patch's own is pinned, a kind
/// with no pin is refused too. Locked mode changes no kind.
pub fn may_change(path: &Path, id: &str, identity: &[u8; 32]) -> Result<(), Vec<String>> {
    let mode = mode().map_err(|e| vec![e])?;
    if mode == Mode::Locked {
        return Err(vec![LOCKED.to_string()]);
    }
    let pins = read(&pins_file(path))?;
    match (pins.as_ref().and_then(|pins| pins.get(id)), mode) {
        (Some(pinned), _) if *pinned == crate::hash::hex(identity) => Ok(()),
        (Some(_), _) => Err(vec![format!(
            "kind '{id}' is not the version this patch was pinned to, so it is not changed or pinned from here. Look at what changed, then pin it again with: oj pin {}",
            path.display()
        )]),
        (None, Mode::Cautious) => Err(vec![format!(
            "kind '{id}' is not pinned, and the trust mode is cautious: it is not changed or pinned from here. Look at it, then pin it with: oj pin {}",
            path.display()
        )]),
        (None, _) => Ok(()),
    }
}

/// Whether this computer changes kinds at all: not in locked mode.
pub fn may_change_kinds() -> Result<(), Vec<String>> {
    match mode().map_err(|e| vec![e])? {
        Mode::Locked => Err(vec![LOCKED.to_string()]),
        _ => Ok(()),
    }
}

const LOCKED: &str = "in locked mode this computer changes no kind: its kinds and pins come with the patch, from someone who looked at them";

/// What stops the patch at `path` from running under the trust mode and its
/// pins. Empty when nothing does.
pub fn problems(path: &Path, patch: &Patch, library: &Library) -> Vec<String> {
    looked_at(path, &pins_file(path), patch, library).0
}

/// Check a patch like [`problems`], and hold the library to what was
/// checked: a kind that was looked at here is built only from the version
/// that was looked at, even if its file changes before it is built.
pub fn hold(path: &Path, patch: &Patch, library: &mut Library) -> Vec<String> {
    hold_to(path, &pins_file(path), patch, library)
}

/// [`hold`], with the pins read from `file` in place of those beside the
/// patch: `oj make --pins`, for a program that wrote them itself.
pub fn hold_to(path: &Path, file: &Path, patch: &Patch, library: &mut Library) -> Vec<String> {
    let (problems, held) = looked_at(path, file, patch, library);
    library.held = held;
    problems
}

/// The problems, and the version of every kind that was checked, with the
/// pins in `file`.
fn looked_at(
    path: &Path,
    file: &Path,
    patch: &Patch,
    library: &Library,
) -> (Vec<String>, BTreeMap<String, [u8; 32]>) {
    let none = BTreeMap::new;
    let mode = match mode() {
        Ok(mode) => mode,
        Err(problem) => return (vec![problem], none()),
    };
    let pins = match read(file) {
        Ok(pins) => pins,
        Err(problems) => return (problems, none()),
    };
    // With no pins in open mode there is nothing to hold a kind to, and a
    // patch is checked with the manifests alone, as before.
    if mode == Mode::Open && pins.is_none() {
        return (Vec::new(), none());
    }
    let shipped = kinds::shipped_root();
    let is_ours = |id: &str| {
        let dir = library.kinds.get(id).and_then(|found| found.dir.as_ref());
        dir.is_some_and(|dir| dir.starts_with(&shipped))
    };
    // Only a kind that is held to something is hashed: one that is pinned,
    // or one the mode wants pinned.
    let mut held = used(patch, library);
    held.retain(|id| {
        let pinned = pins.as_ref().is_some_and(|pins| pins.contains_key(id));
        pinned
            || match mode {
                Mode::Open => false,
                Mode::Cautious => !is_ours(id),
                Mode::Locked => true,
            }
    });
    let now = match hashes(&held, library) {
        Ok(now) => now,
        Err(problems) => return (problems, none()),
    };
    let mut problems = Vec::new();
    for (id, hash) in &now {
        let hash = &crate::hash::hex(hash);
        let pinned = pins.as_ref().and_then(|pins| pins.get(id));
        let ours = is_ours(id);
        match (pinned, mode) {
            (Some(pinned), _) if pinned == hash => {}
            (Some(_), _) => problems.push(format!(
                "kind '{id}' is not the version this patch was pinned to. Look at what changed, then pin it again with: oj pin {}",
                path.display()
            )),
            (None, Mode::Open) => {}
            (None, Mode::Cautious) if ours => {}
            (None, Mode::Cautious) => problems.push(format!(
                "kind '{id}' is not a shipped kind and is not pinned, and the trust mode is cautious. Look at it, then pin it with: oj pin {}",
                path.display()
            )),
            (None, Mode::Locked) => problems.push(format!(
                "kind '{id}' is not pinned in {}, and the trust mode is locked",
                file.display()
            )),
        }
    }
    (problems, now)
}
