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
//! oldest results of any node leaving first. A file no line names is
//! removed when a line leaves.

use crate::hash;
use crate::sandbox::{JobRecord, Kept};
use oj_core::{Blob, Const};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// The most results kept for one node.
pub const MOST_PER_NODE: usize = 64;

/// The most bytes of pictures and other bytes kept for one patch.
pub const MOST_BYTES: u64 = 512 << 20;

/// The longest text written into a line as it is. A longer one is kept as
/// a file, named like bytes.
const LONGEST_TEXT: usize = 16 << 10;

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
pub struct History {
    dir: PathBuf,
    /// Oldest first.
    entries: Vec<Entry>,
}

impl History {
    /// The history beside the patch at `patch`, as far as it can be read.
    /// A line that cannot be read is left out.
    pub fn open(patch: &Path) -> History {
        let dir = dir(patch);
        let text = std::fs::read_to_string(dir.join("index")).unwrap_or_default();
        let entries = text
            .lines()
            .filter_map(|line| read_line(&dir, line))
            .collect();
        History { dir, entries }
    }

    /// Keep what a job made. A result that was answered from kept results
    /// and is already in this node's history is not kept again: going back
    /// to an earlier take does not move it. Returns whether the history
    /// changed.
    pub fn record(&mut self, job: &JobRecord, at: u64) -> Result<bool, String> {
        let key = hash::hex(&job.key);
        if (self.entries.iter()).any(|e| e.node == job.node && e.key == key) {
            return Ok(false);
        }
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
                        // One line a result: no control character but the
                        // new line, which a quoted text escapes.
                        let text = text.chars().map(|c| match c.is_control() && c != '\n' {
                            true => ' ',
                            false => c,
                        });
                        Const::Text(text.collect()).to_string()
                    }
                    // An input left empty is not kept.
                    Kept::Blob(blob) if blob.is_empty() => format!("{ty}:-"),
                    Kept::Blob(blob) => {
                        let hash = self.keep_file(blob)?;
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
        self.entries.push(Entry {
            node: job.node.clone(),
            key,
            files,
            line,
        });
        self.trim(&job.node);
        self.write()?;
        Ok(true)
    }

    /// The lines of a node's results, newest first, at most `count`.
    pub fn list(&self, node: &str, count: usize) -> Vec<String> {
        (self.entries.iter().rev())
            .filter(|e| e.node == node)
            .take(count)
            .map(|e| e.line.clone())
            .collect()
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
        let file = self.dir.join(hash::hex(hash));
        let bytes = std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        if hash::of(&bytes) != *hash {
            return Err(format!("{} is damaged", file.display()));
        }
        Ok(Blob::from(bytes))
    }

    /// Keep `bytes` as a file of the history, named by their hash.
    fn keep_file(&self, bytes: &[u8]) -> Result<[u8; 32], String> {
        let hash = hash::of(bytes);
        let file = self.dir.join(hash::hex(&hash));
        if file.is_file() {
            return Ok(hash);
        }
        let beside = self
            .dir
            .join(format!("{}.{}.tmp", hash::hex(&hash), std::process::id()));
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::write(&beside, bytes))
            .and_then(|()| std::fs::rename(&beside, &file))
            .map_err(|e| {
                let _ = std::fs::remove_file(&beside);
                format!("{}: {e}", file.display())
            })?;
        Ok(hash)
    }

    /// Let the oldest results go: of `node` past [`MOST_PER_NODE`], then of
    /// any node while the files pass [`MOST_BYTES`]. The newest result
    /// always stays. Files no result names any more are removed.
    fn trim(&mut self, node: &str) {
        let mine = self.entries.iter().filter(|e| e.node == node).count();
        let mut over = mine.saturating_sub(MOST_PER_NODE);
        self.entries.retain(|e| {
            let goes = over > 0 && e.node == node;
            over -= goes as usize;
            !goes
        });
        while self.entries.len() > 1 && self.bytes() > MOST_BYTES {
            self.entries.remove(0);
        }
        let named: BTreeSet<String> = (self.entries.iter())
            .flat_map(|e| e.files.iter().map(|(h, _)| hash::hex(h)))
            .collect();
        let Ok(listed) = std::fs::read_dir(&self.dir) else {
            return;
        };
        for file in listed.flatten() {
            let name = file.file_name().to_string_lossy().into_owned();
            if hash::parse_hex(&name).is_some() && !named.contains(&name) {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }

    /// The bytes of the files the results name, each counted once.
    fn bytes(&self) -> u64 {
        let files: std::collections::BTreeMap<_, _> = (self.entries.iter())
            .flat_map(|e| e.files.iter().copied())
            .collect();
        files.values().sum()
    }

    /// Write the index, beside its name and moved into place, so that a
    /// reader never finds half of it.
    fn write(&self) -> Result<(), String> {
        let mut text = String::new();
        for entry in &self.entries {
            text.push_str(&entry.line);
            text.push('\n');
        }
        let file = self.dir.join("index");
        let beside = self.dir.join(format!("index.{}.tmp", std::process::id()));
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::write(&beside, text))
            .and_then(|()| std::fs::rename(&beside, &file))
            .map_err(|e| {
                let _ = std::fs::remove_file(&beside);
                format!("{}: {e}", file.display())
            })
    }
}

/// Read one line of the index: its node, key and the files it names.
fn read_line(dir: &Path, line: &str) -> Option<Entry> {
    let mut words = line.split_whitespace();
    let (Some("result"), Some(node), Some(key)) = (words.next(), words.next(), words.next()) else {
        return None;
    };
    hash::parse_hex(key)?;
    // A file is named after a colon, by 64 hex digits, as `picture:<hash>:`.
    let mut files = Vec::new();
    for part in line.split(':') {
        if let Some(hash) = part.get(..64).and_then(hash::parse_hex) {
            let size = std::fs::metadata(dir.join(&part[..64])).map_or(0, |m| m.len());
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(history
            .record(&job("gen", 2.0, picture(2, 1, 7)), 101)
            .unwrap());
        // The same result again, answered from kept results: not kept twice.
        assert!(!history
            .record(&job("gen", 1.0, picture(2, 1, 9)), 102)
            .unwrap());
        let lines = history.list("gen", 10);
        assert_eq!(lines.len(), 2);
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
        assert_eq!(history.list("gen", 1000).len(), MOST_PER_NODE);
        assert!(history.file(&hash).is_err());
        assert!(!dir(&patch).join(hash::hex(&hash)).exists());
        let _ = std::fs::remove_dir_all(&scratch);
    }
}
