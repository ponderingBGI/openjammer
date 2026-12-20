//! A node's earlier results: what each job node of a served patch made,
//! newest first, with the inputs it made it from.
//!
//! The history belongs to the patch and lies beside it, in
//! `<patch>.results/`: a file `index` with one line for each result, oldest
//! first, and the pictures and bytes those lines name, one file each, named
//! by the SHA-256 of their bytes. It is apart from the shared results of
//! jobs (`~/.cache/openjammer/results`), which may be cleared at any time,
//! and apart from `<patch>.blobs`, whose files the patch names.
//!
//! A line is what a client is told for it:
//!
//! ```text
//! result <node> <key> at=<unix seconds> seconds=<s> kind=<kind> in.<port>=<value> ... out.<port>=<value> ...
//! ```
//!
//! `key` is the hash the result is kept under in the shared results. A
//! number is written as in a patch (`2`), a colour as four numbers with
//! commas, a text quoted as in a patch, a picture as
//! `picture:<hash>:<width>x<height>` and other bytes as
//! `<type>:<hash>:<length>`. The busy and progress outputs are left out.
//!
//! It is bounded: at most [`MOST_PER_NODE`] results a node, the oldest of
//! that node leaving first, and at most [`MOST_BYTES`] of files in all, the
//! oldest results of any node leaving first. A result whose files alone are
//! more than that is not kept. When a line leaves, the files no other line
//! names leave with it; nothing else in the folder is removed.
//!
//! The folder may come with a patch someone else made, so it is read and
//! written with care: a `<patch>.results` that is a link is neither read nor
//! written, files are written under a fresh name made only for them and
//! then moved into place, and only regular files of a bounded size are
//! read.

use crate::hash;
use crate::sandbox::{JobRecord, Kept};
use oj_core::{Blob, Const};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};

/// The most results kept for one node.
pub const MOST_PER_NODE: usize = 64;

/// The most bytes of pictures and other bytes kept for one patch.
pub const MOST_BYTES: u64 = 512 << 20;

/// The longest text written into a line as it is. A longer one is kept as
/// a file, named like bytes.
const LONGEST_TEXT: usize = 16 << 10;

/// The largest index read: 64 results of every node of a large patch.
const LARGEST_INDEX: u64 = 64 << 20;

/// Where a patch's history lies: `<patch>.results/`.
pub fn dir(patch: &Path) -> PathBuf {
    let mut name = patch.file_name().unwrap_or_default().to_os_string();
    name.push(".results");
    patch.with_file_name(name)
}

/// One result, as its line says it.
struct Entry {
    node: String,
    key: String,
    /// The files it names, by hash, with their sizes.
    files: Vec<([u8; 32], u64)>,
    line: String,
}

/// The history of one patch.
///
/// What is kept is hashed and written on a thread of its own (the writer),
/// not on the engine's thread, which makes the sound: [`History::record`]
/// hands a result over, and [`History::settle`], called as the engine
/// goes, takes in the results the writer has kept. The index is written
/// there too, and the files of results that left are removed there once
/// no result is on its way, so that a file a new result names is never
/// removed under it.
pub struct History {
    dir: PathBuf,
    /// Oldest first.
    entries: Vec<Entry>,
    /// The writer, when its thread could be made: otherwise all is done
    /// here, as it comes.
    writer: Option<(Sender<Task>, Receiver<Done>)>,
    /// Results handed to the writer and not yet back.
    pending: usize,
    /// Results that left whose files are still to be removed.
    doomed: Vec<Entry>,
}

/// What the writer is asked to do, in order.
enum Task {
    /// Keep a result's files and make its line.
    Keep(Box<JobRecord>, u64),
    /// Write the index, then remove these files.
    Index(String, Vec<[u8; 32]>),
    /// Answer when everything before is done.
    Flush(Sender<()>),
}

/// What the writer says back.
enum Done {
    /// A result it was handed: its entry, or why it was not kept.
    Kept(Result<Entry, String>),
    /// An index that could not be written.
    Problem(String),
}

impl History {
    /// The history beside the patch at `patch`, as far as it can be read.
    /// A line that cannot be read is left out.
    pub fn open(patch: &Path) -> History {
        let dir = dir(patch);
        let text = match folder(&dir) {
            Ok(true) => read_regular(&dir.join("index"), LARGEST_INDEX)
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default(),
            _ => String::new(),
        };
        let entries = text
            .lines()
            .filter_map(|line| read_line(&dir, line))
            .collect();
        let writer = writer(&dir);
        let mut history = History {
            dir,
            entries,
            writer,
            pending: 0,
            doomed: Vec::new(),
        };
        // An index written by hand, or by an older engine, is held to the
        // same bounds, and what a crash left half written is removed.
        let nodes: BTreeSet<String> = history.entries.iter().map(|e| e.node.clone()).collect();
        let before = history.entries.len();
        let gone: Vec<Entry> = nodes.iter().flat_map(|node| history.trim(node)).collect();
        if history.entries.len() != before && put_index(&history.dir, &history.text()).is_ok() {
            remove_files(&history.dir, &history.entries, &gone);
        }
        history.sweep();
        history
    }

    /// Keep what a job made. A result that was answered from kept results
    /// and is already in this node's history is not kept again: going back
    /// to an earlier take does not move it. Returns whether it is to be
    /// kept: it is in the history once the writer has kept it (see
    /// [`History::settle`]). A result larger than a history holds is
    /// refused at once.
    pub fn record(&mut self, job: &JobRecord, at: u64) -> Result<bool, String> {
        let key = hash::hex(&job.key);
        if (self.entries.iter()).any(|e| e.node == job.node && e.key == key) {
            return Ok(false);
        }
        // A result larger than the whole history may hold is not kept: it
        // would push out every other node's results.
        let size: u64 = (job.inputs.iter().chain(&job.outputs))
            .map(|(_, ty, value)| match value {
                Kept::Blob(blob) if !(ty == "text" && blob.len() <= LONGEST_TEXT) => {
                    blob.len() as u64
                }
                _ => 0,
            })
            .sum();
        if size > MOST_BYTES {
            return Err(format!(
                "its {} MiB are more than the {} MiB a patch keeps",
                size >> 20,
                MOST_BYTES >> 20
            ));
        }
        if let Some((send, _)) = &self.writer {
            if send.send(Task::Keep(Box::new(job.clone()), at)).is_ok() {
                self.pending += 1;
                return Ok(true);
            }
            self.writer = None;
        }
        let entry = entry_of(&self.dir, job, at)?;
        self.take_in(entry)?;
        Ok(true)
    }

    /// Take in what the writer has done since: the results it kept, and
    /// why any was not kept or an index could not be written. Nothing here
    /// waits.
    pub fn settle(&mut self) -> Vec<String> {
        let mut problems = Vec::new();
        while let Some(done) = self
            .writer
            .as_ref()
            .and_then(|(_, back)| back.try_recv().ok())
        {
            self.done(done, &mut problems);
        }
        problems
    }

    /// Wait until the writer has done everything it was given (when the
    /// engine ends, and in tests), and take it in.
    pub fn wait(&mut self) -> Vec<String> {
        let mut problems = Vec::new();
        while self.pending > 0 {
            let Some(done) = self.writer.as_ref().and_then(|(_, back)| back.recv().ok()) else {
                self.pending = 0;
                break;
            };
            self.done(done, &mut problems);
        }
        if let Some((send, back)) = &self.writer {
            let (flushed, wait) = channel();
            if send.send(Task::Flush(flushed)).is_ok() {
                let _ = wait.recv();
            }
            while let Ok(Done::Problem(why)) = back.try_recv() {
                problems.push(why);
            }
        }
        problems
    }

    fn done(&mut self, done: Done, problems: &mut Vec<String>) {
        match done {
            Done::Kept(kept) => {
                self.pending = self.pending.saturating_sub(1);
                if let Err(why) = kept.and_then(|entry| self.take_in(entry)) {
                    problems.push(why);
                }
            }
            Done::Problem(why) => problems.push(why),
        }
    }

    /// Add a kept result, let the oldest go, and have the index written
    /// and the files of those that left removed.
    fn take_in(&mut self, entry: Entry) -> Result<(), String> {
        if (self.entries.iter()).any(|e| e.node == entry.node && e.key == entry.key) {
            return Ok(());
        }
        let node = entry.node.clone();
        self.entries.push(entry);
        let gone = self.trim(&node);
        self.doomed.extend(gone);
        // While a result is on its way, its files may be among these: they
        // are removed once none is.
        let doomed = match self.pending {
            0 => std::mem::take(&mut self.doomed),
            _ => Vec::new(),
        };
        let named = named(&self.entries);
        let remove: Vec<[u8; 32]> = (doomed.iter().flat_map(|e| &e.files))
            .map(|(h, _)| *h)
            .filter(|h| !named.contains(h))
            .collect();
        let text = self.text();
        if let Some((send, _)) = &self.writer {
            if send.send(Task::Index(text.clone(), remove.clone())).is_ok() {
                return Ok(());
            }
            self.writer = None;
        }
        // The index first: a crash between the two leaves files no line
        // names, never a line whose file is gone.
        put_index(&self.dir, &text)?;
        for hash in remove {
            let _ = std::fs::remove_file(self.dir.join(hash::hex(&hash)));
        }
        Ok(())
    }

    /// The lines of a node's results, newest first, at most `count`.
    pub fn list(&self, node: &str, count: usize) -> Vec<String> {
        (self.entries.iter().rev())
            .filter(|e| e.node == node)
            .take(count)
            .map(|e| e.line.clone())
            .collect()
    }

    /// Whether a result names the file of this hash.
    pub fn names(&self, hash: &[u8; 32]) -> bool {
        (self.entries.iter()).any(|e| e.files.iter().any(|(h, _)| h == hash))
    }

    /// The bytes of a picture or other bytes a result names, checked
    /// against their hash. Only what a line names is given.
    pub fn file(&self, hash: &[u8; 32]) -> Result<Blob, String> {
        let named = (self.entries.iter()).any(|e| e.files.iter().any(|(h, _)| h == hash));
        if !named {
            return Err(format!(
                "no result of this patch holds {}: ask results <node> for the ones it has",
                hash::hex(hash)
            ));
        }
        file_in(&self.dir, hash)
    }

    /// The index as it is now.
    fn text(&self) -> String {
        let mut text = String::new();
        for entry in &self.entries {
            text.push_str(&entry.line);
            text.push('\n');
        }
        text
    }

    /// Remove what a write cut short by a crash left: files named as this
    /// module names them while it writes them.
    fn sweep(&self) {
        if folder(&self.dir) != Ok(true) {
            return;
        }
        let Ok(listed) = std::fs::read_dir(&self.dir) else {
            return;
        };
        for file in listed.flatten() {
            let name = file.file_name().to_string_lossy().into_owned();
            if name.starts_with(".oj-") && name.ends_with(".tmp") {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }

    /// Let the oldest results go: of `node` past [`MOST_PER_NODE`], then of
    /// any node while the files pass [`MOST_BYTES`]. The newest result
    /// always stays. Returns the results that left, whose files are removed
    /// once the index no longer names them ([`History::remove_files`]).
    fn trim(&mut self, node: &str) -> Vec<Entry> {
        let mine = self.entries.iter().filter(|e| e.node == node).count();
        let mut over = mine.saturating_sub(MOST_PER_NODE);
        let mut gone = Vec::new();
        let mut kept = Vec::with_capacity(self.entries.len());
        for e in std::mem::take(&mut self.entries) {
            if over > 0 && e.node == node {
                over -= 1;
                gone.push(e);
            } else {
                kept.push(e);
            }
        }
        self.entries = kept;
        while self.entries.len() > 1 && self.bytes() > MOST_BYTES {
            gone.push(self.entries.remove(0));
        }
        gone
    }

    /// The bytes of the files the results name, each counted once.
    fn bytes(&self) -> u64 {
        let files: std::collections::BTreeMap<_, _> = (self.entries.iter())
            .flat_map(|e| e.files.iter().copied())
            .collect();
        files.values().sum()
    }
}

impl Drop for History {
    /// What was handed to the writer is written before the engine ends.
    fn drop(&mut self) {
        let _ = self.wait();
    }
}

/// Start the writer of the history in `dir`. None when no thread could be
/// made: then the history is written as results come.
fn writer(dir: &Path) -> Option<(Sender<Task>, Receiver<Done>)> {
    let (send, tasks) = channel::<Task>();
    let (tell, back) = channel::<Done>();
    let dir = dir.to_path_buf();
    std::thread::Builder::new()
        .name("oj-results-writer".to_string())
        .spawn(move || {
            for task in tasks {
                match task {
                    Task::Keep(job, at) => {
                        let _ = tell.send(Done::Kept(entry_of(&dir, &job, at)));
                    }
                    Task::Index(text, remove) => match put_index(&dir, &text) {
                        Ok(()) => {
                            for hash in remove {
                                let _ = std::fs::remove_file(dir.join(hash::hex(&hash)));
                            }
                        }
                        Err(why) => {
                            let _ = tell.send(Done::Problem(why));
                        }
                    },
                    Task::Flush(done) => {
                        let _ = done.send(());
                    }
                }
            }
        })
        .ok()
        .map(|_| (send, back))
}

/// Keep a result's files in `dir` and make its line.
fn entry_of(dir: &Path, job: &JobRecord, at: u64) -> Result<Entry, String> {
    let key = hash::hex(&job.key);
    folder(dir).and_then(|here| match here {
        true => Ok(()),
        false => std::fs::create_dir(dir).map_err(|e| format!("{}: {e}", dir.display())),
    })?;
    let mut line = format!(
        "result {} {key} at={at} seconds={:.3} kind={}",
        job.node, job.seconds, job.kind
    );
    let mut files = Vec::new();
    let sides = [("in", &job.inputs), ("out", &job.outputs)];
    for (side, values) in sides {
        for (port, ty, value) in values.iter() {
            let said = match value {
                Kept::Number(v) => v.to_string(),
                Kept::Colour([r, g, b, a]) => format!("{r},{g},{b},{a}"),
                Kept::Blob(blob) if ty == "text" && blob.len() <= LONGEST_TEXT => {
                    let text = String::from_utf8_lossy(blob);
                    // One line a result: no control character but the new
                    // line, which a quoted text escapes.
                    let text = text.chars().map(|c| match c.is_control() && c != '\n' {
                        true => ' ',
                        false => c,
                    });
                    Const::Text(text.collect()).to_string()
                }
                // An input left empty is not kept.
                Kept::Blob(blob) if blob.is_empty() => format!("{ty}:-"),
                Kept::Blob(blob) => {
                    let hash = keep_file(dir, blob)?;
                    files.push((hash, blob.len() as u64));
                    match (ty.as_str(), crate::sandbox::picture_size(blob)) {
                        ("picture", Some((w, h))) => {
                            format!("picture:{}:{w}x{h}", hash::hex(&hash))
                        }
                        _ => format!("{ty}:{}:{}", hash::hex(&hash), blob.len()),
                    }
                }
            };
            line.push_str(&format!(" {side}.{port}={said}"));
        }
    }
    // Where a picture input came from, when it was a file: setting that
    // node's `file` to the blob again gives the same picture.
    for (port, node, hash) in &job.via {
        line.push_str(&format!(" via.{port}={node}.file:blob:{}", hash::hex(hash)));
    }
    Ok(Entry {
        node: job.node.clone(),
        key,
        files,
        line,
    })
}

/// Keep `bytes` as a file of the history in `dir`, named by their hash.
fn keep_file(dir: &Path, bytes: &[u8]) -> Result<[u8; 32], String> {
    let hash = hash::of(bytes);
    let file = dir.join(hash::hex(&hash));
    // A file already there is taken when it is a regular file of the
    // right size; one cut short by a crash is written again.
    let there = std::fs::symlink_metadata(&file);
    if there.is_ok_and(|m| m.is_file() && m.len() == bytes.len() as u64) {
        return Ok(hash);
    }
    put(dir, &file, bytes)?;
    Ok(hash)
}

/// The files the results name.
fn named(entries: &[Entry]) -> BTreeSet<[u8; 32]> {
    (entries.iter())
        .flat_map(|e| e.files.iter().map(|(h, _)| *h))
        .collect()
}

/// Remove the files of results that left, unless a result still here
/// names them.
fn remove_files(dir: &Path, entries: &[Entry], gone: &[Entry]) {
    let named = named(entries);
    for (hash, _) in gone.iter().flat_map(|e| &e.files) {
        if !named.contains(hash) {
            let _ = std::fs::remove_file(dir.join(hash::hex(hash)));
        }
    }
}

/// Write the index of the history in `dir`.
fn put_index(dir: &Path, text: &str) -> Result<(), String> {
    put(dir, &dir.join("index"), text.as_bytes())
}

/// Whether `dir` is a folder here: `Ok(false)` when there is nothing, an
/// error when it is a link or anything but a folder, which is never read
/// nor written.
fn folder(dir: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(dir) {
        Ok(m) if m.is_dir() => Ok(true),
        Ok(_) => Err(format!(
            "{} is not a folder of its own (a link, or a file), so no result is kept in it",
            dir.display()
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}: {e}", dir.display())),
    }
}

/// Read a regular file of at most `most` bytes, not through a link.
fn read_regular(file: &Path, most: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let m = std::fs::symlink_metadata(file).map_err(|e| e.to_string())?;
    if !m.is_file() || m.len() > most {
        return Err("not a file of the history".to_string());
    }
    let mut bytes = Vec::with_capacity(m.len() as usize);
    std::fs::File::open(file)
        .and_then(|f| f.take(most + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    match bytes.len() as u64 > most {
        true => Err("not a file of the history".to_string()),
        false => Ok(bytes),
    }
}

/// Write `bytes` as `file` in `dir`: into a new file of a name made only
/// for it (created, never opened if anything is there, a link included),
/// then moved into place, so that a reader never finds half of it.
fn put(dir: &Path, file: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let fail = |e: &dyn std::fmt::Display| format!("{}: {e}", file.display());
    folder(dir)?;
    let nanos = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH))
        .map_or(0, |d| d.as_nanos());
    let fresh = hash::of(
        format!(
            "{}.{nanos}.{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        )
        .as_bytes(),
    );
    let beside = dir.join(format!(".oj-{}.tmp", &hash::hex(&fresh)[..24]));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&beside)
        .and_then(|mut f| f.write_all(bytes))
        .and_then(|()| std::fs::rename(&beside, file));
    written.map_err(|e| {
        let _ = std::fs::remove_file(&beside);
        fail(&e)
    })
}

/// Read one line of the index: its node, key and the files it names.
fn read_line(dir: &Path, line: &str) -> Option<Entry> {
    let mut words = line.split_whitespace();
    let (Some("result"), Some(node), Some(key)) = (words.next(), words.next(), words.next()) else {
        return None;
    };
    hash::parse_hex(key)?;
    // One line a result, with no control character in it.
    if line.chars().any(char::is_control) {
        return None;
    }
    // A file is named by a value `<type>:<hash>:<size>`, never inside a
    // quoted text.
    let mut files = Vec::new();
    for value in values(line) {
        let named = (value
            .strip_prefix("in.")
            .or_else(|| value.strip_prefix("out.")))
        .and_then(|v| v.split_once('='))
        .filter(|(_, v)| !v.starts_with('"'))
        .and_then(|(_, v)| v.split(':').nth(1))
        .and_then(hash::parse_hex);
        if let Some(hash) = named {
            let size = std::fs::symlink_metadata(dir.join(hash::hex(&hash))).map_or(0, |m| m.len());
            if !files.iter().any(|(h, _)| *h == hash) {
                files.push((hash, size));
            }
        }
    }
    Some(Entry {
        node: node.to_string(),
        key: key.to_string(),
        files,
        line: line.to_string(),
    })
}

/// The bytes of the file of this hash in the history in `dir`, checked
/// against it. Whether a result names it is for the caller to ask
/// ([`History::names`]).
pub fn file_in(dir: &Path, hash: &[u8; 32]) -> Result<Blob, String> {
    let file = dir.join(hash::hex(hash));
    let bytes = folder(dir)
        .and_then(|_| read_regular(&file, oj_core::abi::MAX_FILE as u64))
        .map_err(|e| format!("{}: {e}", file.display()))?;
    if hash::of(&bytes) != *hash {
        return Err(format!("{} is damaged", file.display()));
    }
    Ok(Blob::from(bytes))
}

/// A result the history in `dir` keeps under `key`, as the shared results
/// give one: each output the line names, in order, of the types asked for.
/// None when no line has that key, or a value or file does not fit: then
/// the job runs. Files are read as everything here is read, regular and
/// bounded and checked against their hash.
pub fn recall(dir: &Path, key: &[u8; 32], types: &[&str]) -> Option<Vec<Kept>> {
    if folder(dir) != Ok(true) {
        return None;
    }
    let index = read_regular(&dir.join("index"), LARGEST_INDEX).ok()?;
    let index = String::from_utf8_lossy(&index);
    let hex = hash::hex(key);
    let line = index.lines().rev().find(|line| {
        let mut words = line.split_whitespace();
        words.next() == Some("result") && words.nth(1) == Some(hex.as_str())
    })?;
    if line.chars().any(char::is_control) {
        return None;
    }
    let outs: Vec<&str> = values(line)
        .into_iter()
        .filter_map(|word| word.strip_prefix("out."))
        .filter_map(|word| word.split_once('=').map(|(_, value)| value))
        .collect();
    if outs.len() != types.len() {
        return None;
    }
    let file = |hash: &str| -> Option<Blob> {
        let hash = hash::parse_hex(hash)?;
        let bytes =
            read_regular(&dir.join(hash::hex(&hash)), oj_core::abi::MAX_FILE as u64).ok()?;
        (hash::of(&bytes) == hash).then(|| Blob::from(bytes))
    };
    let mut kept = Vec::with_capacity(types.len());
    for (ty, value) in types.iter().zip(outs) {
        let blob = |value: &str| -> Option<Blob> {
            let mut parts = value.splitn(3, ':');
            let (said, hash) = (parts.next()?, parts.next()?);
            if said != *ty {
                return None;
            }
            match hash {
                "-" => Some(Blob::from(&[][..])),
                _ => file(hash),
            }
        };
        kept.push(match *ty {
            "number" => Kept::Number(value.parse::<f32>().ok().filter(|v| v.is_finite())?),
            "colour" => {
                let parts: Vec<f32> = value.split(',').filter_map(|v| v.parse().ok()).collect();
                Kept::Colour(parts.try_into().ok()?)
            }
            "text" if value.starts_with('"') => match Const::parse(value).ok()? {
                Const::Text(text) => Kept::Blob(Blob::from(text.as_bytes())),
                _ => return None,
            },
            "picture" => {
                let picture = blob(value)?;
                if !picture.is_empty() && crate::sandbox::picture_size(&picture).is_none() {
                    return None;
                }
                Kept::Blob(picture)
            }
            _ => Kept::Blob(blob(value)?),
        });
    }
    Some(kept)
}

/// The files a history's results came from (`via.<port>=<node>.file:blob:<hash>`):
/// blobs beside the patch that going back to a result needs, so `oj blob
/// gc` keeps them. A history that is there but cannot be read is an error,
/// as a merge log is: what it names is not known, so nothing may be taken
/// for unused.
pub fn sources(patch: &Path) -> Result<BTreeSet<[u8; 32]>, String> {
    let dir = dir(patch);
    if !folder(&dir)? {
        return Ok(BTreeSet::new());
    }
    let file = dir.join("index");
    let index = match std::fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        _ => read_regular(&file, LARGEST_INDEX).map_err(|e| format!("{}: {e}", file.display()))?,
    };
    let index = String::from_utf8_lossy(&index);
    let mut found = BTreeSet::new();
    for line in index.lines() {
        for word in values(line) {
            let hash = word
                .strip_prefix("via.")
                .and_then(|w| w.split_once(":blob:"))
                .and_then(|(_, hash)| hash::parse_hex(hash.split(':').next().unwrap_or("")));
            found.extend(hash);
        }
    }
    Ok(found)
}

/// The words of a line, a quoted text (with its escapes) kept whole.
fn values(line: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let (mut start, mut quoted, mut escaped) = (None, false, false);
    for (at, c) in line.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ' ' if !quoted => {
                if let Some(from) = start.take() {
                    words.push(&line[from..at]);
                }
                continue;
            }
            _ => {}
        }
        start.get_or_insert(at);
    }
    if let Some(from) = start {
        words.push(&line[from..]);
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A typed output may be larger than a picture or a text (a LoRA of a
    /// few hundred MiB): the history must read back what it kept.
    #[test]
    fn a_kept_file_larger_than_a_picture_is_read_back() {
        let scratch = std::env::temp_dir().join(format!("oj-history-large-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        let bytes = vec![7u8; crate::sandbox::MAX_BLOB + 1];
        let hash = hash::of(&bytes);
        std::fs::write(scratch.join(hash::hex(&hash)), &bytes).unwrap();
        let read = file_in(&scratch, &hash).unwrap();
        assert_eq!(read.len(), bytes.len());
        let _ = std::fs::remove_dir_all(&scratch);
    }

    fn picture(width: u32, height: u32, shade: u8) -> Blob {
        let mut bytes = Vec::new();
        for word in [width, height, crate::sandbox::RGBA8, 0] {
            bytes.extend_from_slice(&word.to_le_bytes());
        }
        bytes.extend(std::iter::repeat_n(shade, (width * height * 4) as usize));
        Blob::from(bytes)
    }

    fn job(node: &str, take: f32, made: Blob) -> JobRecord {
        let key = hash::of(format!("{node}{take}").as_bytes());
        JobRecord {
            node: node.into(),
            kind: "picture.codex".into(),
            version: [1; 32],
            key,
            inputs: vec![
                (
                    "prompt".into(),
                    "text".into(),
                    Kept::Blob(Blob::from(&b"a \"red\" boat\non a pond"[..])),
                ),
                ("take".into(), "number".into(), Kept::Number(take)),
                (
                    "image".into(),
                    "picture".into(),
                    Kept::Blob(Blob::from(&[][..])),
                ),
            ],
            outputs: vec![
                ("picture".into(), "picture".into(), Kept::Blob(made)),
                (
                    "said".into(),
                    "text".into(),
                    Kept::Blob(Blob::from(&b"size 2x1"[..])),
                ),
            ],
            seconds: 1.5,
            kept: false,
            via: Vec::new(),
        }
    }

    #[test]
    fn a_nodes_results_are_kept_beside_the_patch_newest_first_and_bounded() {
        let scratch = std::env::temp_dir().join(format!("oj-history-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        let patch = scratch.join("song.oj");
        let mut history = History::open(&patch);
        assert!(history
            .record(&job("gen", 1.0, picture(2, 1, 9)), 100)
            .unwrap());
        assert!(history.wait().is_empty());
        assert!(history
            .record(&job("gen", 2.0, picture(2, 1, 7)), 101)
            .unwrap());
        assert!(history.wait().is_empty());
        // The same result again, answered from kept results: not kept twice.
        assert!(!history
            .record(&job("gen", 1.0, picture(2, 1, 9)), 102)
            .unwrap());
        let lines = history.list("gen", 10);
        assert_eq!(lines.len(), 2);
        drop(history);
        assert!(lines[0].contains(" at=101 ") && lines[0].contains("in.take=2"));
        let made = hash::hex(&hash::of(&picture(2, 1, 7)));
        assert!(
            lines[0].contains(&format!("out.picture=picture:{made}:2x1")),
            "{}",
            lines[0]
        );
        assert!(
            lines[0].contains(r#"in.prompt="a \"red\" boat\non a pond""#),
            "{}",
            lines[0]
        );
        assert!(lines[0].contains("in.image=picture:-"), "{}", lines[0]);
        assert!(lines[0].contains(r#"out.said="size 2x1""#), "{}", lines[0]);
        // It is read again after a restart, and its pictures are given.
        let again = History::open(&patch);
        assert_eq!(again.list("gen", 10), lines);
        let hash = hash::of(&picture(2, 1, 7));
        assert_eq!(again.file(&hash).unwrap(), picture(2, 1, 7));
        assert!(again.file(&[3; 32]).is_err());
        // At most so many a node: the oldest leave, with their files.
        let mut history = again;
        for take in 0..MOST_PER_NODE {
            let made = picture(1, 1, take as u8);
            history
                .record(&job("gen", 10.0 + take as f32, made), 200)
                .unwrap();
        }
        assert!(history.wait().is_empty());
        assert_eq!(history.list("gen", 1000).len(), MOST_PER_NODE);
        assert!(history.file(&hash).is_err());
        assert!(!dir(&patch).join(hash::hex(&hash)).exists());
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_result_says_which_file_its_picture_came_from_and_is_given_back_whole() {
        let scratch = std::env::temp_dir().join(format!("oj-history-via-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        let patch = scratch.join("song.oj");
        let mut made = job("gen", 3.0, picture(2, 1, 5));
        made.via = vec![("image".into(), "photo".into(), [7; 32])];
        made.outputs
            .push(("level".into(), "number".into(), Kept::Number(0.25)));
        let long = "x".repeat(LONGEST_TEXT + 1);
        made.outputs.push((
            "notes".into(),
            "text".into(),
            Kept::Blob(Blob::from(long.as_bytes())),
        ));
        let mut history = History::open(&patch);
        history.record(&made, 5).unwrap();
        assert!(history.wait().is_empty());
        let line = &history.list("gen", 1)[0];
        let via = format!(" via.image=photo.file:blob:{}", hash::hex(&[7; 32]));
        assert!(line.ends_with(&via), "{line}");
        drop(history);
        assert_eq!(sources(&patch), Ok(BTreeSet::from([[7; 32]])));
        // A history that cannot be read keeps everything from `oj blob gc`.
        let index = dir(&patch).join("index");
        let kept = std::fs::read(&index).unwrap();
        std::fs::remove_file(&index).unwrap();
        std::os::unix::fs::symlink("/etc/hostname", &index).unwrap();
        assert!(sources(&patch).is_err());
        std::fs::remove_file(&index).unwrap();
        std::fs::write(&index, kept).unwrap();
        // Given back as the shared results give one, for the job's key.
        let types = ["picture", "text", "number", "text"];
        let kept = recall(&dir(&patch), &made.key, &types).unwrap();
        let want: Vec<Kept> = made.outputs.iter().map(|(_, _, v)| v.clone()).collect();
        assert_eq!(kept, want);
        // Not for another key, nor for other types, nor from a damaged file.
        assert!(recall(&dir(&patch), &[1; 32], &types).is_none());
        assert!(recall(&dir(&patch), &made.key, &types[..3]).is_none());
        assert!(recall(
            &dir(&patch),
            &made.key,
            &["bytes", "text", "number", "text"]
        )
        .is_none());
        let file = dir(&patch).join(hash::hex(&hash::of(&picture(2, 1, 5))));
        std::fs::write(&file, picture(2, 1, 6)).unwrap();
        assert!(recall(&dir(&patch), &made.key, &types).is_none());
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_hash_in_a_quoted_text_names_no_file() {
        let h = "a".repeat(64);
        let line = format!(
            r#"result gen {h} at=1 kind=k in.prompt="x:{h}:1 out.p=picture:{h}:1x1 \" in.q=b:{h}:2" out.said="ok""#
        );
        let entry = read_line(Path::new("/nowhere"), &line).unwrap();
        assert!(entry.files.is_empty(), "{:?}", values(&line));
        let line = format!("result gen {h} at=1 kind=k out.picture=picture:{h}:1x1");
        assert_eq!(
            read_line(Path::new("/nowhere"), &line).unwrap().files.len(),
            1
        );
        // A line with a control character in it is not read.
        assert!(read_line(Path::new("/nowhere"), &format!("{line}\r")).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_results_folder_that_is_a_link_is_neither_read_nor_written() {
        let scratch = std::env::temp_dir().join(format!("oj-history-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        let elsewhere = scratch.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        // Someone's own files, named like a history's, and an index.
        let theirs = elsewhere.join("b".repeat(64));
        std::fs::write(&theirs, "mine").unwrap();
        std::fs::write(
            elsewhere.join("index"),
            format!("result gen {} at=1 kind=k\n", "c".repeat(64)),
        )
        .unwrap();
        let patch = scratch.join("song.oj");
        std::os::unix::fs::symlink(&elsewhere, dir(&patch)).unwrap();
        let mut history = History::open(&patch);
        assert!(history.list("gen", 10).is_empty());
        assert!(history
            .record(&job("gen", 1.0, picture(1, 1, 1)), 1)
            .unwrap());
        let refused = history.wait();
        assert!(
            refused[0].contains("not a folder of its own"),
            "{refused:?}"
        );
        assert!(history.list("gen", 10).is_empty());
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "mine");
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[cfg(unix)]
    #[test]
    fn files_are_written_fresh_and_only_a_results_own_files_leave() {
        let scratch = std::env::temp_dir().join(format!("oj-history-own-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        let patch = scratch.join("song.oj");
        let results = dir(&patch);
        std::fs::create_dir_all(&results).unwrap();
        // A file of the person's, named like a hash, a link where an old
        // engine wrote its index beside, and what a crash left.
        let other = results.join("d".repeat(64));
        std::fs::write(&other, "not a result").unwrap();
        let target = scratch.join("bashrc");
        std::fs::write(&target, "kept").unwrap();
        std::os::unix::fs::symlink(
            &target,
            results.join(format!("index.{}.tmp", std::process::id())),
        )
        .unwrap();
        std::fs::write(results.join(".oj-0123.tmp"), "half").unwrap();
        let mut history = History::open(&patch);
        assert!(!results.join(".oj-0123.tmp").exists());
        for take in 0..MOST_PER_NODE + 2 {
            let made = picture(1, 1, take as u8);
            history.record(&job("gen", take as f32, made), 1).unwrap();
        }
        assert!(history.wait().is_empty());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "kept");
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "not a result");
        assert!(!results
            .join(hash::hex(&hash::of(&picture(1, 1, 0))))
            .exists());
        assert!(results
            .join(hash::hex(&hash::of(&picture(1, 1, 65))))
            .exists());
        // An index with more than a node may hold is held to it on opening.
        let index = std::fs::read_to_string(results.join("index")).unwrap();
        let line = index.lines().last().unwrap().to_string();
        let more: String = (0..MOST_PER_NODE + 5)
            .map(|n| {
                line.replacen(
                    " gen ",
                    &format!(" gen {} ", hash::hex(&hash::of(&[n as u8]))),
                    1,
                )
            })
            .map(|l| {
                let mut w: Vec<&str> = l.split(' ').collect();
                w.remove(3);
                w.join(" ") + "\n"
            })
            .collect();
        drop(history);
        std::fs::write(results.join("index"), more).unwrap();
        assert_eq!(History::open(&patch).list("gen", 1000).len(), MOST_PER_NODE);
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_result_larger_than_the_history_is_not_kept() {
        let scratch = std::env::temp_dir().join(format!("oj-history-big-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        let mut history = History::open(&scratch.join("song.oj"));
        let mut big = job("gen", 1.0, picture(1, 1, 1));
        let huge = vec![0u8; MOST_BYTES as usize + 1];
        big.outputs
            .push(("data".into(), "bytes".into(), Kept::Blob(Blob::from(huge))));
        assert!(history.record(&big, 1).unwrap_err().contains("more than"));
        assert!(history.list("gen", 10).is_empty());
        let _ = std::fs::remove_dir_all(&scratch);
    }
}
