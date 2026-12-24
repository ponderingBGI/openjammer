//! Stored bytes: what the `blob:` constants of a patch stand for.
//!
//! A patch names bytes it does not hold, such as a sample, by their SHA-256:
//! `set kick.sample blob:<hash>:kick.wav`. The bytes lie in a folder beside
//! the patch, `<patch>.blobs`, one file a blob, named by its hash. A folder
//! that many patches share is looked in after it: `OJ_BLOBS`, or
//! `~/.local/share/openjammer/blobs`. Last come the sounds that ship with
//! Openjammer ([`crate::kinds::shipped_sounds`]), which its instruments name.
//! Every file is checked against its name when it is read, so a damaged or
//! swapped file is never given to a kind.
//!
//! A patch whose bytes are not here still loads and runs: the input that
//! names them is empty until they come, and the engine says once what is
//! missing. That is how a patch arrives before its samples.

use crate::hash;
use oj_core::abi::MAX_FILE;
use oj_core::{Blob, Const, Kinds, Patch};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

/// The most bytes of a blob one line of the engine's conversation carries,
/// before base64. A line of base64 of this many bytes fits well inside the
/// longest line a client may send.
pub const PIECE: usize = 384 * 1024;

/// The folder of stored bytes beside a patch: `<patch>.blobs`.
pub fn own_dir(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".blobs");
    PathBuf::from(name)
}

/// The folder of stored bytes that patches share: `OJ_BLOBS`, or
/// `~/.local/share/openjammer/blobs`. An empty `OJ_BLOBS` means none.
pub fn shared_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_BLOBS") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            let home = std::env::var_os("HOME").filter(|h| !h.is_empty())?;
            Some(Path::new(&home).join(".local/share/openjammer/blobs"))
        }
    }
}

/// Why the bytes of a hash could not be had.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Lack {
    /// No folder holds a file of that name.
    Missing,
    /// The file is there and is not the bytes its name says, or is larger
    /// than a blob may be.
    Damaged(PathBuf),
}

/// What a patch says about one hash it names.
#[derive(Debug, Clone, Default)]
pub struct Named {
    /// The names written after the hash, such as `kick.wav`.
    pub names: BTreeSet<String>,
    /// The inputs that name it, as `node.port`.
    pub ports: Vec<String>,
}

/// Every hash the `blob:` constants of a patch name.
pub fn named(patch: &Patch) -> BTreeMap<[u8; 32], Named> {
    let mut all = BTreeMap::new();
    name_in(patch, "", &mut all);
    all
}

/// Every hash a patch names, and those named inside the kinds its nodes are
/// of when these are made of a patch: an instrument's sound is named there.
/// An input inside is written as the engine writes it, `piano/x.sound`.
pub fn named_within(patch: &Patch, kinds: &Kinds) -> BTreeMap<[u8; 32], Named> {
    fn look<'a>(
        patch: &'a Patch,
        kinds: &'a Kinds,
        at: &str,
        within: &mut Vec<&'a str>,
        all: &mut BTreeMap<[u8; 32], Named>,
    ) {
        name_in(patch, at, all);
        for node in &patch.nodes {
            // A kind that holds itself does not compile; it is not followed.
            if within.contains(&node.kind.as_str()) {
                continue;
            }
            if let Some(inner) = kinds.get(&node.kind).and_then(|kind| kind.patch.as_ref()) {
                within.push(&node.kind);
                look(inner, kinds, &format!("{at}{}/", node.id), within, all);
                within.pop();
            }
        }
    }
    let mut all = BTreeMap::new();
    look(patch, kinds, "", &mut Vec::new(), &mut all);
    all
}

/// Add the hashes the nodes of `patch` name to `all`, `at` before each node.
fn name_in(patch: &Patch, at: &str, all: &mut BTreeMap<[u8; 32], Named>) {
    for node in &patch.nodes {
        for (port, value) in &node.sets {
            if let Const::Blob { hash, name } = value {
                let named = all.entry(*hash).or_default();
                if !name.is_empty() {
                    named.names.insert(name.clone());
                }
                named.ports.push(format!("{at}{}.{port}", node.id));
            }
        }
    }
}

/// `blob:<hash>` with its first name, and the inputs that read it, for
/// messages.
pub fn describe(hash: &[u8; 32], named: Option<&Named>) -> String {
    let name = named
        .and_then(|n| n.names.iter().next())
        .map_or_else(String::new, |n| format!(":{n}"));
    let ports = named.map_or_else(String::new, |n| {
        format!(" (read by {})", n.ports.join(", "))
    });
    format!("blob:{}{name}{ports}", hash::hex(hash))
}

/// A name for people made from a file's name: the characters a name may
/// hold, others as `-`.
pub fn readable(file: &Path) -> String {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let kept: String = name
        .chars()
        .map(
            |c| match c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                true => c,
                false => '-',
            },
        )
        .collect();
    kept.trim_matches('-').to_string()
}

/// Which folder holds a stored file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lies {
    /// The patch's own.
    Here,
    /// The one patches share.
    Shared,
    /// The one that came with Openjammer.
    Shipped,
}

impl Lies {
    /// The word for it: `here`, `shared` or `shipped`.
    pub fn word(self) -> &'static str {
        match self {
            Lies::Here => "here",
            Lies::Shared => "shared",
            Lies::Shipped => "shipped",
        }
    }
}

/// The bytes of one patch: its own folder, the shared one, the shipped
/// sounds, and what was already read.
pub struct Store {
    /// `<patch>.blobs`.
    pub own: PathBuf,
    /// The shared folder, when there is one.
    pub shared: Option<PathBuf>,
    /// The sounds that ship with Openjammer. Nothing is written there.
    pub shipped: PathBuf,
    read: HashMap<[u8; 32], Blob>,
}

impl Store {
    /// The store of the patch at `patch`.
    pub fn beside(patch: &Path) -> Store {
        Store {
            own: own_dir(patch),
            shared: shared_dir(),
            shipped: crate::kinds::shipped_sounds(),
            read: HashMap::new(),
        }
    }

    /// The file that holds a hash, and which folder it lies in. The file is
    /// not read.
    pub fn locate(&self, hash: &[u8; 32]) -> Option<(PathBuf, Lies)> {
        let name = hash::hex(hash);
        let own = Some((self.own.join(&name), Lies::Here));
        let shared = (self.shared.as_ref()).map(|dir| (dir.join(&name), Lies::Shared));
        let shipped = Some((self.shipped.join(&name), Lies::Shipped));
        [own, shared, shipped]
            .into_iter()
            .flatten()
            .find(|(file, _)| file.is_file())
    }

    /// The bytes a hash names, checked. Bytes read once are kept in memory
    /// and handed out as the same blob, so every input that names them
    /// shares one.
    pub fn get(&mut self, hash: &[u8; 32]) -> Result<Blob, Lack> {
        if let Some(blob) = self.read.get(hash) {
            return Ok(blob.clone());
        }
        let (file, _) = self.locate(hash).ok_or(Lack::Missing)?;
        let blob = read_checked(&file, hash)?;
        self.read.insert(*hash, blob.clone());
        Ok(blob)
    }

    /// Hold bytes read and checked elsewhere ([`read_checked`]), as
    /// [`Store::get`] holds what it read.
    pub fn remember(&mut self, hash: [u8; 32], blob: Blob) {
        self.read.insert(hash, blob);
    }

    /// The bytes a hash names when they were read already; nothing is
    /// read here.
    pub fn held(&self, hash: &[u8; 32]) -> Option<Blob> {
        self.read.get(hash).cloned()
    }

    /// Let go of the bytes read for hashes not in `keep`.
    pub fn forget_all_but(&mut self, keep: &BTreeSet<[u8; 32]>) {
        self.read.retain(|hash, _| keep.contains(hash));
    }

    /// Hold `bytes` for this run only, in memory: an input that names their
    /// hash is given them, and nothing is written. Returns their hash.
    pub fn hold(&mut self, bytes: &[u8]) -> [u8; 32] {
        let hash = hash::of(bytes);
        self.read.insert(hash, Blob::from(bytes));
        hash
    }

    /// Keep `bytes` in the patch's own folder. Returns their hash.
    pub fn put(&mut self, bytes: &[u8]) -> Result<[u8; 32], String> {
        let hash = put_in(&self.own, bytes)?;
        self.read.insert(hash, Blob::from(bytes));
        Ok(hash)
    }
}

/// The bytes of the file `file`, checked against `hash`: what
/// [`Store::get`] does once it has found the file. A served patch does it on
/// a thread of its own: a stored file may be 1 GiB.
pub fn read_checked(file: &Path, hash: &[u8; 32]) -> Result<Blob, Lack> {
    let damaged = || Lack::Damaged(file.to_path_buf());
    let size = std::fs::metadata(file).map_err(|_| damaged())?.len();
    if size > MAX_FILE as u64 {
        return Err(damaged());
    }
    let bytes = std::fs::read(file).map_err(|_| damaged())?;
    if bytes.len() > MAX_FILE || hash::of(&bytes) != *hash {
        return Err(damaged());
    }
    Ok(Blob::from(bytes))
}

/// Keep `bytes` in `dir` under their hash. Bytes that are there already are
/// not written again. Returns their hash.
pub fn put_in(dir: &Path, bytes: &[u8]) -> Result<[u8; 32], String> {
    if bytes.len() > MAX_FILE {
        return Err(format!(
            "{} bytes is more than a stored file may hold ({MAX_FILE} bytes)",
            bytes.len()
        ));
    }
    write_in(dir, bytes)
}

/// Keep a render's file in `dir` under its hash, as [`put_in`] keeps a
/// blob, of any size: a render is a file for people to take away, not
/// bytes a kind reads, so it is not held to what a blob may hold. One
/// larger than that is not fetched; it is copied from where it lies.
pub fn put_render_in(dir: &Path, bytes: &[u8]) -> Result<[u8; 32], String> {
    write_in(dir, bytes)
}

/// Keep `bytes` in `dir` as [`put_in`] does if they are the ones `hash`
/// names: whether they are.
pub fn put_named(dir: &Path, hash: &[u8; 32], bytes: &[u8]) -> Result<bool, String> {
    let same = hash::of(bytes) == *hash;
    if same {
        write_hashed(dir, bytes, hash)?;
    }
    Ok(same)
}

fn write_in(dir: &Path, bytes: &[u8]) -> Result<[u8; 32], String> {
    let hash = hash::of(bytes);
    write_hashed(dir, bytes, &hash)?;
    Ok(hash)
}

fn write_hashed(dir: &Path, bytes: &[u8], hash: &[u8; 32]) -> Result<(), String> {
    let file = dir.join(hash::hex(hash));
    let there = std::fs::read(&file).is_ok_and(|was| hash::of(&was) == *hash);
    if !there {
        let written = std::fs::create_dir_all(dir).and_then(|()| write_beside(dir, &file, bytes));
        if let Err(e) = written {
            return Err(format!("{}: {e}", file.display()));
        }
    }
    Ok(())
}

/// Write `bytes` to `file` in `dir`: into a new file of a name no one else
/// writes (made only if nothing lies at that name, so never through a link
/// someone left there), moved into place, so that a reader never finds half
/// of it and two writers never write into one file.
pub(crate) fn write_beside(dir: &Path, file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    write_with(dir, file, |f| f.write_all(bytes))
}

/// Write a file in pieces with the same guarantees as [`write_beside`].
pub(crate) fn write_with(
    dir: &Path,
    file: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH))
        .map_or(0, |d| d.as_nanos());
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let fresh = hash::of(format!("{}.{nanos}.{n}", std::process::id()).as_bytes());
    let beside = dir.join(format!(".oj-{}.tmp", &hash::hex(&fresh)[..24]));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&beside)
        .and_then(|mut f| write(&mut f))
        .and_then(|()| std::fs::rename(&beside, file));
    if written.is_err() {
        let _ = std::fs::remove_file(&beside);
    }
    written
}

/// The hashes whose files lie in `dir`, whatever they hold.
pub fn listed(dir: &Path) -> Vec<[u8; 32]> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<[u8; 32]> = entries
        .flatten()
        .filter_map(|entry| hash::parse_hex(entry.file_name().to_str()?))
        .collect();
    found.sort();
    found
}

/// Every hash a patch, its song, the project's own kinds made of a patch
/// (its groups, and the kinds frozen beside it) and its merge log name. Content that only the log
/// names may still come back with a merge, so it counts as used. A log
/// that is there but cannot be read is an error: what it names is not
/// known, so nothing may be taken for unused.
pub fn used(path: &Path, patch: &Patch) -> Result<BTreeSet<[u8; 32]>, String> {
    let mut all: BTreeSet<[u8; 32]> = named(patch).into_keys().collect();
    // The sounds the song beside the patch plays are used too. A song that
    // cannot be read stops it, as a log does.
    let (_, song) =
        crate::timeline::read_file(&crate::timeline::file(path)).map_err(|e| e.join("; "))?;
    all.extend(named(&song).into_keys());
    // What a node inside a group names is written in the group's kind, and
    // the sound of a frozen instrument in the frozen one.
    let kept = [
        path.with_file_name("kinds"),
        crate::kinds::frozen_root(path),
    ];
    let kinds = kept.iter().flat_map(std::fs::read_dir).flatten();
    for kind in kinds.flatten() {
        let file = kind.path().join("patch.oj");
        if !file.is_file() {
            continue;
        }
        let inner =
            std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        let inner = Patch::parse(&inner).map_err(|errors| {
            let first = errors.first().map(ToString::to_string).unwrap_or_default();
            format!("{}: cannot be read: {first}", file.display())
        })?;
        all.extend(named(&inner).into_keys());
    }
    // The files the history's results were made from: going back to a
    // result sets a `picture.file` to one of them again.
    all.extend(crate::history::sources(path)?);
    // An earlier moment of the project may be gone back to at any time.
    all.extend(crate::steps::blobs(path)?);
    let file = crate::sync::log_file(path);
    let log = match std::fs::read_to_string(&file) {
        Ok(log) => log,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("{}: {e}", file.display())),
    };
    let doc = oj_core::Doc::parse(&log).map_err(|errors| {
        let first = errors.first().map(ToString::to_string).unwrap_or_default();
        format!("{}: cannot be read: {first}", file.display())
    })?;
    for stamped in doc.ops() {
        let value = match &stamped.op {
            oj_core::Op::Set { value, .. } => Some(value),
            _ => None,
        };
        let sets = match &stamped.op {
            oj_core::Op::Node { sets, .. } => sets.iter().map(|(_, v)| v).collect(),
            _ => Vec::new(),
        };
        for value in value.into_iter().chain(sets) {
            if let Const::Blob { hash, .. } = value {
                all.insert(*hash);
            }
        }
    }
    Ok(all)
}

/// What [`bring`] did: a line for each blob it copied, and one for each
/// it could not.
#[derive(Debug, Default)]
pub struct Brought {
    /// The blobs copied.
    pub said: Vec<String>,
    /// The blobs that were to be copied and could not be.
    pub failed: Vec<String>,
}

/// Copy into the folder of the patch at `path` the bytes in `named` that lie
/// only in `from`, a folder of stored bytes such as the shared one or
/// another copy's, or that lie damaged in its own. Each is checked.
pub fn bring(path: &Path, named: &BTreeMap<[u8; 32], Named>, from: &Path) -> Brought {
    let own = own_dir(path);
    let mut brought = Brought::default();
    for (hash, named) in named {
        let name = hash::hex(hash);
        let whole = std::fs::read(own.join(&name)).is_ok_and(|b| hash::of(&b) == *hash);
        if whole {
            continue;
        }
        let Ok(bytes) = std::fs::read(from.join(&name)) else {
            continue;
        };
        if hash::of(&bytes) != *hash {
            continue;
        }
        let what = describe(hash, Some(named));
        match put_in(&own, &bytes) {
            Ok(_) => brought
                .said
                .push(format!("took {what} from {}", from.display())),
            Err(e) => brought.failed.push(format!(
                "{what} was not copied beside {}: {e}",
                path.display()
            )),
        }
    }
    brought
}

/// A line for each hash in `named` whose bytes could not be had.
pub fn lacking(path: &Path, named: &BTreeMap<[u8; 32], Named>, store: &mut Store) -> Vec<String> {
    let mut lines = Vec::new();
    for hash in named.keys() {
        if let Err(lack) = store.get(hash) {
            lines.push(say_lack(path, store, hash, named.get(hash), &lack));
        }
    }
    lines
}

/// What is wrong with the bytes of one hash, in words.
pub fn say_lack(
    path: &Path,
    store: &Store,
    hash: &[u8; 32],
    named: Option<&Named>,
    lack: &Lack,
) -> String {
    let what = describe(hash, named);
    match lack {
        Lack::Missing => {
            let shared = store
                .shared
                .as_ref()
                .map_or_else(String::new, |dir| format!(" or {}", dir.display()));
            format!(
                "{}: {what} is not in {}{shared}: the input is empty until it comes",
                path.display(),
                store.own.display()
            )
        }
        Lack::Damaged(file) => format!(
            "{}: {what}: {} is not the bytes its name says, so the input is empty",
            path.display(),
            file.display()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bytes_are_written_beside_their_name_never_through_a_link_left_there() {
        let scratch = std::env::temp_dir().join(format!("oj-blobs-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        let dir = scratch.join("song.oj.blobs");
        std::fs::create_dir_all(&dir).unwrap();
        let outside = scratch.join("outside");
        std::fs::write(&outside, "not to be written").unwrap();
        let bytes = b"a picture kept beside the patch";
        let name = dir.join(hash::hex(&hash::of(bytes)));
        // A link at the blob's own name, to a file elsewhere.
        std::os::unix::fs::symlink(&outside, &name).unwrap();
        assert_eq!(put_in(&dir, bytes).unwrap(), hash::of(bytes));
        assert_eq!(
            std::fs::read_to_string(&outside).unwrap(),
            "not to be written"
        );
        let m = std::fs::symlink_metadata(&name).unwrap();
        assert!(m.is_file(), "the link is replaced by the file");
        assert_eq!(std::fs::read(&name).unwrap(), bytes);
        // Two writers of the same bytes at once each write a file of their
        // own: the one in place is whole.
        let big: Vec<u8> = (0..4u32 << 20).map(|i| (i % 253) as u8).collect();
        let writers: Vec<_> = (0..4)
            .map(|_| {
                let (dir, big) = (dir.clone(), big.clone());
                std::thread::spawn(move || {
                    let file = dir.join(hash::hex(&hash::of(&big)));
                    write_beside(&dir, &file, &big)
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap().unwrap();
        }
        let kept = std::fs::read(dir.join(hash::hex(&hash::of(&big)))).unwrap();
        assert_eq!(kept, big);
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "no file is left half written");
        let _ = std::fs::remove_dir_all(&scratch);
    }
}
