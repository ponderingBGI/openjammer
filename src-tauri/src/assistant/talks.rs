//! The conversation each program was in last, so that the next start goes on
//! in it. Only the shell knows which one that is: the page says that it wants
//! to go on, and never in what, for a program keeps all the person ever said
//! to it, and that is not for the page to read.
//!
//! One is gone on in only where the reach and the tools are the same: what was
//! read in a folder of theirs stays out of a conversation that has Openjammer
//! alone, and Codex keeps the tools a thread began with.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::programs::Who;

/// How one begins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Begin {
    /// Where the last one was.
    On,
    /// A new one, which is the one to go on in from now on.
    Anew,
    /// Beside the one that is at something: nothing of it is kept.
    Aside,
    /// A long job beside the others, kept for itself so that it outlives a start.
    Job,
    /// Where the last job was.
    JobOn,
}

/// The conversation of one that runs.
#[derive(Debug, Clone, Default)]
pub struct Talk {
    /// Where its number is kept; `None` where nothing of it is.
    pub(super) key: Option<String>,
    pub(super) file: PathBuf,
    /// The one it goes on in.
    pub on: Option<String>,
    /// The number of a new one, for those that take one.
    pub new: Option<String>,
}

static WRITING: Mutex<()> = Mutex::new(());

fn read(file: &Path) -> BTreeMap<String, String> {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// A number, never an option or a path.
fn is_number(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

impl Talk {
    /// `home` is where Openjammer keeps its own things.
    pub fn begin(
        home: &Path,
        who: Who,
        folder: Option<&Path>,
        tools: &Value,
        begin: Begin,
    ) -> Self {
        // Codex keeps nothing of a thread that is closed off, and Antigravity
        // says all of an old one again as it is opened.
        let keeps = match who {
            Who::Claude | Who::Pi => true,
            Who::Codex => folder.is_some(),
            Who::Agy => false,
        };
        if !keeps || begin == Begin::Aside {
            return Self::default();
        }
        let file = home.join("assistant-talks.json");
        let tools: String = Sha256::digest(tools.to_string())
            .iter()
            .take(6)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let at = folder.map_or_else(String::new, |at| at.display().to_string());
        let job = if matches!(begin, Begin::Job | Begin::JobOn) {
            "-job"
        } else {
            ""
        };
        let key = format!("{}{job} {tools} {at}", who.name());
        let on = matches!(begin, Begin::On | Begin::JobOn)
            .then(|| read(&file).remove(&key))
            .flatten()
            .filter(|id| is_number(id))
            .filter(|id| match who {
                Who::Claude => claude_has(id),
                Who::Pi => pi_has(&pi_talks(home), id),
                _ => true,
            });
        let new = (on.is_none() && who != Who::Codex).then(|| uuid::Uuid::new_v4().to_string());
        let talk = Self {
            key: Some(key),
            file,
            on,
            new,
        };
        if let Some(new) = &talk.new {
            talk.keep(new);
        }
        talk
    }

    /// Whether it is there for the next start.
    pub fn is_kept(&self) -> bool {
        self.key.is_some()
    }

    /// The number of the one it is in, once it is known.
    pub fn id(&self) -> Option<&str> {
        self.on.as_deref().or(self.new.as_deref())
    }

    /// This is the one to go on in.
    pub fn keep(&self, id: &str) {
        let Some(key) = self.key.as_ref().filter(|_| is_number(id)) else {
            return;
        };
        let _one = WRITING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut all = read(&self.file);
        if all.get(key).is_some_and(|kept| kept == id) {
            return;
        }
        // The one with the tools of an older Openjammer is not gone on in any more.
        let (who, at) = parts(key);
        all.retain(|other, _| parts(other) != (who, at));
        all.insert(key.clone(), id.to_string());
        if let Some(folder) = self.file.parent() {
            let _ = std::fs::create_dir_all(folder);
        }
        let written = serde_json::to_vec_pretty(&all)
            .map_err(|e| e.to_string())
            .and_then(|bytes| {
                crate::fs::atomic_write_path(&self.file, &bytes).map_err(|e| e.to_string())
            });
        if let Err(why) = written {
            tracing::warn!(target: "assistant", "the next start does not go on from here: {why}");
        }
    }
}

/// A key without its tools.
fn parts(key: &str) -> (&str, &str) {
    let (who, rest) = key.split_once(' ').unwrap_or((key, ""));
    (who, rest.split_once(' ').map_or("", |(_, at)| at))
}

/// Where Pi keeps the conversations it has in Openjammer.
pub fn pi_talks(home: &Path) -> PathBuf {
    home.join("assistant-pi")
}

fn pi_has(folder: &Path, id: &str) -> bool {
    names(folder).any(|name| name.ends_with(&format!("_{id}.jsonl")))
}

fn names(folder: &Path) -> impl Iterator<Item = String> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
}

/// Whether Claude Code still has it: it lets old ones go, and does not start
/// with one that is gone.
fn claude_has(id: &str) -> bool {
    let own = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from);
    let home = std::env::home_dir().map(|home| home.join(".claude"));
    own.into_iter().chain(home).any(|at| {
        let all = at.join("projects");
        names(&all).any(|project| all.join(project).join(format!("{id}.jsonl")).is_file())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn it_goes_on_only_with_the_same_reach_and_tools() {
        let home = std::env::temp_dir().join(format!("oj-talks-{}", uuid::Uuid::new_v4()));
        let work = Path::new("/work");
        let begin =
            |folder, tools: &Value, begin| Talk::begin(&home, Who::Codex, folder, tools, begin);
        let tools = json!([{ "name": "edit" }]);
        let first = begin(Some(work), &tools, Begin::On);
        assert!(first.is_kept() && first.on.is_none());
        first.keep("t-1");
        assert_eq!(
            begin(Some(work), &tools, Begin::On).on.as_deref(),
            Some("t-1")
        );
        assert_eq!(begin(Some(Path::new("/other")), &tools, Begin::On).on, None);
        assert_eq!(begin(Some(work), &json!([]), Begin::On).on, None);
        // Closed off, beside another, or begun anew.
        assert!(!begin(None, &tools, Begin::On).is_kept());
        assert!(!begin(Some(work), &tools, Begin::Aside).is_kept());
        let anew = begin(Some(work), &tools, Begin::Anew);
        assert!(anew.is_kept() && anew.on.is_none());
        // A job is kept for itself, and leaves the conversation where it was.
        let job = begin(Some(work), &tools, Begin::Job);
        assert!(job.is_kept() && job.on.is_none());
        job.keep("j-1");
        let on = |how| begin(Some(work), &tools, how).on;
        assert_eq!(on(Begin::JobOn).as_deref(), Some("j-1"));
        assert_eq!(on(Begin::On).as_deref(), Some("t-1"));
        assert_eq!(on(Begin::Job), None);
        assert_eq!(
            serde_json::from_str::<Begin>("\"job-on\"").unwrap(),
            Begin::JobOn
        );
        // What is no number is not kept.
        for id in ["", "--yolo", "../x", "a b"] {
            anew.keep(id);
        }
        assert_eq!(
            begin(Some(work), &tools, Begin::On).on.as_deref(),
            Some("t-1")
        );
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn one_that_pi_has_no_more_is_not_gone_on_in() {
        let home = std::env::temp_dir().join(format!("oj-talks-{}", uuid::Uuid::new_v4()));
        let begin = || Talk::begin(&home, Who::Pi, None, &json!([]), Begin::On);
        let new = begin().new.unwrap();
        assert_ne!(begin().new.as_ref(), Some(&new));
        let new = begin().new.unwrap();
        std::fs::create_dir_all(pi_talks(&home)).unwrap();
        std::fs::write(pi_talks(&home).join(format!("2026_{new}.jsonl")), "").unwrap();
        assert_eq!(begin().on, Some(new));
        std::fs::remove_dir_all(&home).unwrap();
    }
}
