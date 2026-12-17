//! Write a written kind from the app: the two files of a `kind.sig` or a
//! `kind.rs` kind, beside the patch the app's engine serves, and nothing else.
//!
//! A written kind (`made.<name>`) is a folder `kinds/made.<name>/` beside
//! the patch holding `kind.oj` (its ports) and one source: `kind.sig` (a
//! program `oj` compiles itself) or `kind.rs` (Rust, which `oj` builds with
//! the compiler the app installed, [`Language`]). The page hands over the id,
//! the language and the two texts; it never names a path:
//!
//! 1. The folder is always `<the served patch's folder>/kinds/<kind>/`, from
//!    the engine this app started ([`write_kind`]). No served patch, no write.
//! 2. The id is a kind id ([`super::allow::kind_ok`]) that starts with
//!    `made.`, so it never takes the place of a shipped kind and is never a
//!    path or an option ([`written_ok`]).
//! 3. Each text is at most 64 KiB, UTF-8 (it came as a string) with no NUL.
//!    What the manifest and the source may say is `oj`'s to decide: it
//!    refuses a `kind.rs` that reads files or the environment, and a kind with `needs`, `limit`, `clock`, `sends`, `costs`, a worker or
//!    ports that lead into a patch (`core/oj/src/sig.rs`, `kinds.rs`), and a
//!    folder whose name is not the manifest's id. Whatever the texts say,
//!    only these two files are written, and both stay what they are: data.
//! 4. Each file is written to a temporary file in the kind's folder and
//!    renamed over the old one; the source first, `kind.oj` last, since a
//!    folder without `kind.oj` is not a kind to `oj` yet.
//! 5. An existing folder is written into only when it is a written kind of
//!    the same language already: it holds that source and nothing beyond
//!    `kind.oj`, it and `README.md` (a `patch.oj`, a worker, a plugin or a
//!    frozen module make it another sort of kind). A kind's language is never
//!    changed: a `kind.sig` kind is not written as Rust, nor the other way
//!    round, since two files cannot be swapped at once and a folder with both
//!    is refused by `oj`; the page is told to give it another name. A folder is
//!    "existing" whenever `create_dir` finds it there, even one another made
//!    a moment before; a folder this write made must still be empty when it
//!    is looked into. A `kinds` or `kinds/<kind>` that is a symbolic link is
//!    refused, and the folder must resolve to a place under the patch's
//!    folder.
//! 6. One write at a time in this app ([`WRITING`]), from the first look to
//!    the last rename, so two writes never mix their pairs. A folder this
//!    write made and could not fill is taken away again when it is still
//!    empty (`remove_dir`, which takes no file of anyone's and follows no
//!    link); a folder that was there always stays.
//!
//! The lock holds only this app. Another program of the same person can
//! still change the folder between the look and the rename (add a file, or
//! put a link where the folder was); the two texts may then land beside its
//! files or where its link leads. That program could write those files
//! itself already, and the two files are only ever text that `oj` reads: it
//! decides what runs, and runs a written kind only in the version allowed.
//!
//! It starts no process and allows nothing: the served engine sees the
//! folder change by itself, and a written kind runs only once the person
//! allowed that version ([`super::allow::allow_written`]).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// How the id of a written kind starts (`WRITTEN_PREFIX` in
/// `core/oj/src/kinds.rs`).
pub const WRITTEN_PREFIX: &str = "made.";

/// The most a text may be: `kind.oj`, `kind.sig` or `kind.rs`. `oj` holds
/// a `kind.sig` to the same size.
pub const MOST_TEXT: usize = 64 * 1024;

/// The longest id taken: well under the 255 bytes a file name may have.
pub const MOST_ID: usize = 100;

/// The files a written kind's folder may hold besides its one source: its
/// ports, and a README a person may have added.
const KIND_FILES: [&str; 2] = ["kind.oj", "README.md"];

/// The temporary files this writes, as their names start and end, so that
/// one left by a write that was cut short does not bar the next.
const PART_START: [&str; 3] = [".kind.oj.", ".kind.sig.", ".kind.rs."];
const PART_END: &str = ".part";

/// What a written kind's source is written in: the page says it, and it
/// names the one source file. `sig` when the page says nothing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    /// `kind.sig`, which `oj` compiles itself.
    #[default]
    Sig,
    /// `kind.rs`, which `oj` builds with the Rust compiler the app installed.
    Rust,
}

impl Language {
    const ALL: [Language; 2] = [Language::Sig, Language::Rust];

    /// Its source file's name.
    pub fn file(self) -> &'static str {
        match self {
            Language::Sig => "kind.sig",
            Language::Rust => "kind.rs",
        }
    }
}

/// A written kind's id: a kind id the engine takes, never an option or a
/// path, that starts with `made.` and names something after it.
pub fn written_ok(kind: &str) -> Result<(), String> {
    let shown: String = kind.chars().take(40).collect();
    super::allow::kind_ok(kind).map_err(|_| format!("'{shown}' is not a written kind's id"))?;
    match kind.strip_prefix(WRITTEN_PREFIX) {
        _ if kind.len() > MOST_ID => Err(format!(
            "a written kind's id is at most {MOST_ID} letters long"
        )),
        Some(name) if !name.is_empty() => Ok(()),
        _ => Err(format!(
            "'{shown}' is not a written kind's id: it starts with {WRITTEN_PREFIX} and names the kind after it"
        )),
    }
}

/// A text the app writes: at most [`MOST_TEXT`] bytes, with no NUL.
pub fn text_ok(file: &str, text: &str) -> Result<(), String> {
    if text.len() > MOST_TEXT {
        return Err(format!("{file} is longer than 64 KiB"));
    }
    if text.contains('\0') {
        return Err(format!("{file} holds a NUL character"));
    }
    Ok(())
}

/// A symbolic link at `path` is refused; what is there, if anything, is
/// told: `Ok(true)` a folder, `Ok(false)` nothing.
fn folder_at(path: &Path, said: &str) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{said} is a link to another place: nothing was written"
        )),
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(format!("{said} is not a folder: nothing was written")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{said} cannot be read: {}", e.kind())),
    }
}

/// Whether this write made a folder, or found it there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Folder {
    /// This write made it, empty.
    Made,
    /// It was there: someone else's, made before or just now by another.
    There,
}

/// Make the folder at `path`, or find it there: `create_dir` is the one
/// look, so a folder another made just before counts as one that was there
/// ([`Folder::There`]). Then look again: a folder of its own, not a link.
fn make_folder(path: &Path, said: &str) -> Result<Folder, String> {
    meanwhile("make", path).map_err(|e| format!("{said} could not be made: {}", e.kind()))?;
    let made = match std::fs::create_dir(path) {
        Ok(()) => Folder::Made,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Folder::There,
        Err(e) => {
            folder_at(path, said)?;
            return Err(format!("{said} could not be made: {}", e.kind()));
        }
    };
    match folder_at(path, said)? {
        true => Ok(made),
        false => Err(format!(
            "{said} was taken away meanwhile: nothing was written"
        )),
    }
}

/// Whether the folder this write made is still empty: nothing another put
/// there meanwhile is written beside.
fn empty_folder(folder: &Path, said: &str) -> Result<(), String> {
    let mut entries =
        std::fs::read_dir(folder).map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
    match entries.next() {
        None => Ok(()),
        Some(_) => Err(format!(
            "{said} was filled by another meanwhile: nothing was written"
        )),
    }
}

/// Whether a folder that is there already is a written kind's, the only
/// sort written over (or read, `done` says which), and in which language:
/// it holds one source (`kind.sig` or `kind.rs`, never both) and nothing but
/// the files a written kind has (and a temporary file of a write cut short).
fn written_folder(folder: &Path, said: &str, done: &str) -> Result<Language, String> {
    let entries =
        std::fs::read_dir(folder).map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
    let mut sources = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let part = PART_START.iter().any(|s| name.starts_with(s)) && name.ends_with(PART_END);
        let source = Language::ALL.into_iter().find(|l| l.file() == name);
        let kind_file = KIND_FILES.contains(&name.as_str()) || source.is_some();
        let plain = entry
            .file_type()
            .map(|t| t.is_file() && !t.is_symlink())
            .unwrap_or(false);
        if !(kind_file || part) || !plain {
            return Err(format!(
                "{said} is another sort of kind (it holds {}): only a written kind is {done}",
                name.chars().take(60).collect::<String>()
            ));
        }
        sources.extend(source);
    }
    match sources.as_slice() {
        [language] => Ok(*language),
        [] => Err(format!(
            "{said} is another sort of kind (it has no kind.sig or kind.rs): only a written kind is {done}"
        )),
        _ => Err(format!(
            "{said} holds both kind.sig and kind.rs: only a written kind with one source is {done}"
        )),
    }
}

/// Write `text` as `name` in `folder`: into a temporary file there, flushed
/// to the disk, then renamed over the file of that name.
fn put(folder: &Path, name: &str, text: &str) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let part = folder.join(format!(
        ".{name}.{}.{}{PART_END}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let written = (|| {
        meanwhile("put", &folder.join(name))?;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&part, folder.join(name))
    })();
    written.map_err(|e| {
        let _ = std::fs::remove_file(&part);
        format!("{name} could not be written: {}", e.kind())
    })
}

/// Held by every write, from its first look to its last file ([`write_kind`]).
static WRITING: Mutex<()> = Mutex::new(());

/// Write the written kind `kind` beside the patch the engine serves: its
/// ports `kind.oj` and its source in `language` (`kind.sig` or `kind.rs`),
/// and nothing else. `served` is the patch the app's engine serves, never a
/// path the page named.
pub fn write_kind(
    served: Option<&Path>,
    kind: &str,
    language: Language,
    ports: &str,
    source: &str,
) -> Result<(), String> {
    written_ok(kind)?;
    text_ok("kind.oj", ports)?;
    text_ok(language.file(), source)?;
    // One write at a time in this app, from the first look at the folders to
    // the last rename: two writes never mix their pairs, and none writes
    // into a folder in the time between another's look and its files.
    let _one = WRITING.lock().unwrap_or_else(|p| p.into_inner());
    let served = served
        .filter(|p| p.is_file())
        .ok_or("no project is served, so there is nowhere to write a kind")?;
    let parent = served
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let home: PathBuf = std::fs::canonicalize(parent)
        .map_err(|e| format!("the project's folder cannot be read: {}", e.kind()))?;
    let kinds = home.join("kinds");
    let kinds_made = make_folder(&kinds, "kinds")?;
    let written = write_into(&home, &kinds, kind, language, ports, source);
    if written.is_err() && kinds_made == Folder::Made {
        // Only when still empty: `remove_dir` takes away no file of anyone's.
        let _ = std::fs::remove_dir(&kinds);
    }
    written
}

/// Write the two files into `kinds/<kind>`, a folder this write makes, or
/// one that was there and is a written kind's in the same language. A
/// folder it made and could not fill goes again, when still empty.
fn write_into(
    home: &Path,
    kinds: &Path,
    kind: &str,
    language: Language,
    ports: &str,
    source: &str,
) -> Result<(), String> {
    let said = format!("kinds/{kind}");
    let folder = kinds.join(kind);
    let made = make_folder(&folder, &said)?;
    let filled = (|| {
        // Where it leads, after every link: still under the patch's folder.
        let real = std::fs::canonicalize(&folder)
            .map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
        if !real.starts_with(home) {
            return Err(format!(
                "{said} leads out of the project's folder: nothing was written"
            ));
        }
        meanwhile("check", &real).map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
        match made {
            Folder::Made => empty_folder(&real, &said)?,
            Folder::There => {
                let there = written_folder(&real, &said, "written over")?;
                if there != language {
                    return Err(format!(
                        "{said} is written in {}: a kind's language is not changed, so give the {} one another name",
                        there.file(),
                        language.file()
                    ));
                }
            }
        }
        put(&real, language.file(), source)?;
        meanwhile("between", &real)
            .map_err(|e| format!("kind.oj could not be written: {}", e.kind()))?;
        put(&real, "kind.oj", ports)
    })();
    if filled.is_err() && made == Folder::Made {
        // Only when still empty, and never through a link put in its place.
        let _ = std::fs::remove_dir(&folder);
    }
    filled
}

/// A written kind's two texts, as the source view shows them.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct KindText {
    /// Its `kind.oj`.
    pub ports: String,
    /// Its `kind.sig` or `kind.rs`.
    pub source: String,
    /// Which of the two.
    pub language: Language,
}

/// Read the written kind `kind` beside the patch the engine serves: its
/// `kind.oj` and its one source (`kind.sig` or `kind.rs`), and nothing else. The same rules as a write:
/// the folder is always `<the served patch's folder>/kinds/<kind>/` (never a
/// path the page named), the id starts with `made.`, the folder is a
/// written kind's, under the patch's folder and no link, each file a plain
/// file (no link) of at most [`MOST_TEXT`] bytes of UTF-8. It waits for a
/// write under way ([`WRITING`]), so the two texts are of one version.
///
/// Each file is opened without following a link and checked as opened
/// ([`read_text`]). The folders are looked at by name: another program of
/// the same person could still swap `kinds` or `kinds/<kind>` for a link
/// between that look and the open, and the read would then give a plain
/// `kind.oj` / `kind.sig` of at most 64 KiB from where that link leads.
/// Closing that needs opening each file from the folder's own handle
/// (`openat`), which the standard library does not offer. That program can
/// read such a file itself already, the text goes only to this app's own
/// page, and the link between two people never carries a read.
pub fn read_kind(served: Option<&Path>, kind: &str) -> Result<KindText, String> {
    written_ok(kind)?;
    let _one = WRITING.lock().unwrap_or_else(|p| p.into_inner());
    let served = served
        .filter(|p| p.is_file())
        .ok_or("no project is served, so there is no kind to read")?;
    let parent = served
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let home: PathBuf = std::fs::canonicalize(parent)
        .map_err(|e| format!("the project's folder cannot be read: {}", e.kind()))?;
    let said = format!("kinds/{kind}");
    for (path, said) in [
        (home.join("kinds"), "kinds".to_string()),
        (home.join("kinds").join(kind), said.clone()),
    ] {
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!(
                    "{said} is a link to another place: nothing was read"
                ))
            }
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(format!("{said} is not a folder: nothing was read")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(format!("there is no {said} beside the patch"))
            }
            Err(e) => return Err(format!("{said} cannot be read: {}", e.kind())),
        }
    }
    let real = std::fs::canonicalize(home.join("kinds").join(kind))
        .map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
    if !real.starts_with(&home) {
        return Err(format!(
            "{said} leads out of the project's folder: nothing was read"
        ));
    }
    let language = written_folder(&real, &said, "read")?;
    Ok(KindText {
        ports: read_text(&real, "kind.oj")?,
        source: read_text(&real, language.file())?,
        language,
    })
}

/// `O_NOFOLLOW` and `O_NONBLOCK` (so that a FIFO put in a file's place never
/// holds the read): from `libc` on Linux, where they differ between
/// architectures, and the values every BSD and macOS share elsewhere.
#[cfg(target_os = "linux")]
const NO_LINK: i32 = libc::O_NOFOLLOW | libc::O_NONBLOCK;
#[cfg(all(unix, not(target_os = "linux")))]
const NO_LINK: i32 = 0x0100 | 0x0004;

/// `FILE_FLAG_OPEN_REPARSE_POINT`: a link (or any reparse point) is opened
/// itself, never what it leads to; the handle's metadata then says it.
#[cfg(windows)]
const NO_LINK: u32 = 0x0020_0000;

/// Open `path` to read it, never through a link in its last part: a link
/// put there after it was looked at is refused (Unix) or opened as itself
/// (Windows), so the handle is what lies at that name.
fn open_no_link(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, NO_LINK);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, NO_LINK);
    options.open(path)
}

/// One text of a written kind: a plain file, at most [`MOST_TEXT`] bytes of
/// UTF-8. The file is opened without following a link, the opened handle is
/// checked (a plain file, not too long) and the text read from that handle,
/// so a file swapped for a link or another sort of file after the look is
/// never read.
fn read_text(folder: &Path, name: &str) -> Result<String, String> {
    use std::io::Read;
    let path = folder.join(name);
    match std::fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
            return Err(format!("{name} is not a plain file: nothing was read"))
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("there is no {name} in this kind"))
        }
        Err(e) => return Err(format!("{name} cannot be read: {}", e.kind())),
    }
    meanwhile("read", &path).map_err(|e| format!("{name} cannot be read: {}", e.kind()))?;
    let file = open_no_link(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("there is no {name} in this kind"),
        // A link in its place since the look: `O_NOFOLLOW` refuses it.
        _ => format!("{name} is not a plain file or cannot be read: nothing was read"),
    })?;
    let meta = file
        .metadata()
        .map_err(|e| format!("{name} cannot be read: {}", e.kind()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("{name} is not a plain file: nothing was read"));
    }
    if meta.len() > MOST_TEXT as u64 {
        return Err(format!("{name} is longer than 64 KiB"));
    }
    let mut bytes = Vec::new();
    file.take(MOST_TEXT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("{name} cannot be read: {}", e.kind()))?;
    if bytes.len() > MOST_TEXT {
        return Err(format!("{name} is longer than 64 KiB"));
    }
    String::from_utf8(bytes).map_err(|_| format!("{name} is not text"))
}

/// Where a test plays another writer: at `"make"` just before a folder is
/// made, `"check"` just before a folder is looked into, `"put"` just before a
/// file is written, `"between"` between the two files, `"read"` just before
/// a file that was looked at is opened to be read. Nothing happens there outside the tests.
#[cfg(test)]
fn meanwhile(at: &str, path: &Path) -> std::io::Result<()> {
    tests::MEANWHILE.with(|hook| match hook.borrow_mut().as_mut() {
        Some(hook) => hook(at, path),
        None => Ok(()),
    })
}

#[cfg(not(test))]
fn meanwhile(_: &str, _: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::RefCell;

    type Hook = Box<dyn FnMut(&str, &Path) -> std::io::Result<()>>;

    thread_local! {
        /// Another writer, played on this thread only ([`meanwhile`]).
        pub(crate) static MEANWHILE: RefCell<Option<Hook>> = RefCell::new(None);
    }

    /// Run `f` while `hook` plays another writer on this thread.
    fn with_meanwhile<T>(
        hook: impl FnMut(&str, &Path) -> std::io::Result<()> + 'static,
        f: impl FnOnce() -> T,
    ) -> T {
        MEANWHILE.with(|m| *m.borrow_mut() = Some(Box::new(hook)));
        let out = f();
        MEANWHILE.with(|m| *m.borrow_mut() = None);
        out
    }

    const PORTS: &str =
        "kind made.tone\nin  freq  value default=440 min=20 max=2000 unit=Hz\nout audio stream\n";
    const SOURCE: &str = "audio = sine(freq) * 0.5\n";

    const RUST_PORTS: &str = "kind made.lp\nin  audio  stream\nin  cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio  stream fail=bypass\n";
    /// The one-pole lowpass the assistant's docs show.
    const RUST_SOURCE: &str = "pub struct State {\n    last: f32,\n}\n\npub fn process(state: &mut State, p: &Ports) {\n    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;\n    let k = w / (1.0 + w);\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        state.last += k * (x - state.last);\n        *out = state.last;\n    }\n}\n";

    /// A patch in a folder of its own: the folder, and the patch.
    fn project(name: &str) -> (PathBuf, PathBuf) {
        let dir = super::super::process::tests::scratch(name);
        let patch = dir.join("set/set.oj");
        std::fs::create_dir_all(patch.parent().unwrap()).unwrap();
        std::fs::write(&patch, "").unwrap();
        (dir, patch)
    }

    /// Every file under `dir`, by its path from there, sorted.
    fn files(dir: &Path) -> Vec<String> {
        let mut all = Vec::new();
        let mut folders = vec![dir.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() && !path.is_symlink() {
                    folders.push(path.clone());
                }
                all.push(path.strip_prefix(dir).unwrap().display().to_string());
            }
        }
        all.sort();
        all
    }

    #[test]
    fn only_a_written_kinds_id_is_taken_never_a_path_an_option_or_a_shipped_kind() {
        for ok in ["made.tone", "made.my-lp_2", "made.a.b", "made.X"] {
            assert!(written_ok(ok).is_ok(), "{ok}");
        }
        let long = format!("made.{}", "a".repeat(MOST_ID));
        for bad in [
            "",
            "made.",
            "made",
            "audio.gain",
            "picture.codex",
            "../x",
            "made./x",
            "made.a/b",
            "made.a\\b",
            "/made.x",
            "/tmp/made.x",
            "C:\\made.x",
            "-made.x",
            "--json",
            ".made.x",
            "made.a b",
            "made.a\nb",
            "made.a\0b",
            "made.ï",
            "MADE.x",
            long.as_str(),
        ] {
            assert!(written_ok(bad).is_err(), "{bad:?}");
        }
        assert!(written_ok(&format!("made.{}", "a".repeat(MOST_ID - 5))).is_ok());
    }

    #[test]
    fn each_text_is_at_most_64_kib_and_holds_no_nul() {
        assert!(text_ok("kind.sig", SOURCE).is_ok());
        assert!(text_ok("kind.sig", "").is_ok());
        assert!(text_ok("kind.sig", &"a".repeat(MOST_TEXT)).is_ok());
        let over = text_ok("kind.sig", &"a".repeat(MOST_TEXT + 1)).unwrap_err();
        assert_eq!(over, "kind.sig is longer than 64 KiB");
        // Counted in bytes, as on the disk: 2 bytes a letter here.
        assert!(text_ok("kind.oj", &"é".repeat(MOST_TEXT / 2 + 1)).is_err());
        assert_eq!(
            text_ok("kind.oj", "kind made.x\0").unwrap_err(),
            "kind.oj holds a NUL character"
        );
        // Each of the two is held to it by the write.
        let (dir, patch) = project("write-sizes");
        let big = "a".repeat(MOST_TEXT + 1);
        assert!(write_kind(Some(&patch), "made.tone", Language::Sig, &big, SOURCE).is_err());
        assert!(write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, &big).is_err());
        assert!(write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, "a\0").is_err());
        assert_eq!(files(&dir), ["set", "set/set.oj"], "nothing was written");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn it_writes_the_two_files_beside_the_served_patch_and_nothing_else() {
        let (dir, patch) = project("write-two");
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        assert_eq!(
            files(&dir),
            [
                "set",
                "set/kinds",
                "set/kinds/made.tone",
                "set/kinds/made.tone/kind.oj",
                "set/kinds/made.tone/kind.sig",
                "set/set.oj",
            ]
        );
        let folder = dir.join("set/kinds/made.tone");
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.oj")).unwrap(),
            PORTS
        );
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            SOURCE
        );
        // Written again: the new texts take the old ones' place, whole.
        let louder = "audio = sine(freq) * 0.9\n";
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, louder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            louder
        );
        assert_eq!(
            files(&folder),
            ["kind.oj", "kind.sig"],
            "no temporary file is left"
        );
        // A README a person added, or a temporary file of a write cut short,
        // does not make it another sort of kind.
        std::fs::write(folder.join("README.md"), "Mine.\n").unwrap();
        std::fs::write(folder.join(".kind.sig.1.2.part"), "half").unwrap();
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("README.md")).unwrap(),
            "Mine.\n"
        );
        // Whatever the manifest says, it is two files of text: what runs is
        // oj's to decide.
        let worker = "kind made.tone\nworker ./run.sh\nneeds net\nout audio stream\n";
        write_kind(Some(&patch), "made.tone", Language::Sig, worker, SOURCE).unwrap();
        assert!(!folder.join("run.sh").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_rust_kind_is_its_kind_oj_and_kind_rs_and_reads_back_as_rust() {
        let (dir, patch) = project("write-rust");
        write_kind(
            Some(&patch),
            "made.lp",
            Language::Rust,
            RUST_PORTS,
            RUST_SOURCE,
        )
        .unwrap();
        let folder = dir.join("set/kinds/made.lp");
        assert_eq!(files(&folder), ["kind.oj", "kind.rs"]);
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.rs")).unwrap(),
            RUST_SOURCE
        );
        assert_eq!(
            read_kind(Some(&patch), "made.lp"),
            Ok(KindText {
                ports: RUST_PORTS.into(),
                source: RUST_SOURCE.into(),
                language: Language::Rust,
            })
        );
        // Written again in Rust: the new source in the old one's place. A
        // README, or a temporary file of a write cut short, stays allowed.
        std::fs::write(folder.join("README.md"), "Mine.\n").unwrap();
        std::fs::write(folder.join(".kind.rs.1.2.part"), "half").unwrap();
        let again = RUST_SOURCE.replace("1.0 + w", "1.0 + 2.0 * w");
        write_kind(Some(&patch), "made.lp", Language::Rust, RUST_PORTS, &again).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.rs")).unwrap(),
            again
        );
        // Its source is held to 64 KiB and no NUL, named as kind.rs.
        let big = "a".repeat(MOST_TEXT + 1);
        assert_eq!(
            write_kind(Some(&patch), "made.lp", Language::Rust, RUST_PORTS, &big).unwrap_err(),
            "kind.rs is longer than 64 KiB"
        );
        assert_eq!(
            write_kind(Some(&patch), "made.lp", Language::Rust, RUST_PORTS, "a\0").unwrap_err(),
            "kind.rs holds a NUL character"
        );
        // The page says the language as a word; nothing said is kind.sig.
        assert_eq!(
            serde_json::from_str::<Language>(r#""rust""#).unwrap(),
            Language::Rust
        );
        assert_eq!(
            serde_json::from_str::<Language>(r#""sig""#).unwrap(),
            Language::Sig
        );
        assert!(serde_json::from_str::<Language>(r#""kind.rs""#).is_err());
        assert!(serde_json::from_str::<Language>(r#""Rust""#).is_err());
        assert_eq!(Language::default(), Language::Sig);
        assert_eq!(
            serde_json::to_value(read_kind(Some(&patch), "made.lp").unwrap()).unwrap()["language"],
            "rust"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A kind's language is never changed by a write: the folder would hold
    /// both sources between two renames, which `oj` refuses. The write is
    /// refused whole, and says to give the other one another name.
    #[test]
    fn a_kinds_language_is_never_changed_and_nothing_of_it_is_touched() {
        let (dir, patch) = project("write-switch");
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        write_kind(
            Some(&patch),
            "made.lp",
            Language::Rust,
            RUST_PORTS,
            RUST_SOURCE,
        )
        .unwrap();
        let before: Vec<(String, Vec<u8>)> = files(&dir)
            .into_iter()
            .filter(|f| dir.join(f).is_file())
            .map(|f| (f.clone(), std::fs::read(dir.join(&f)).unwrap()))
            .collect();
        assert_eq!(
            write_kind(Some(&patch), "made.tone", Language::Rust, PORTS, RUST_SOURCE).unwrap_err(),
            "kinds/made.tone is written in kind.sig: a kind's language is not changed, so give the kind.rs one another name"
        );
        assert_eq!(
            write_kind(Some(&patch), "made.lp", Language::Sig, RUST_PORTS, SOURCE).unwrap_err(),
            "kinds/made.lp is written in kind.rs: a kind's language is not changed, so give the kind.sig one another name"
        );
        let after: Vec<(String, Vec<u8>)> = files(&dir)
            .into_iter()
            .filter(|f| dir.join(f).is_file())
            .map(|f| (f.clone(), std::fs::read(dir.join(&f)).unwrap()))
            .collect();
        assert_eq!(after, before, "not a file added, changed or taken away");
        // Under another name, the other language is written beside it.
        let ports = RUST_PORTS.replace("made.lp", "made.tone-rs");
        write_kind(
            Some(&patch),
            "made.tone-rs",
            Language::Rust,
            &ports,
            RUST_SOURCE,
        )
        .unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone").unwrap().language,
            Language::Sig
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Another program puts the other source into the folder between the
    /// look and the write: the write never leaves its own source beside it
    /// unchecked. (The look and the rename are not one step: this is the
    /// window the module's doc names, where the two may then stand together,
    /// which `oj` refuses to build.)
    #[test]
    fn a_folder_another_makes_of_the_other_language_meanwhile_is_not_written_over() {
        let (dir, patch) = project("write-switch-meanwhile");
        std::fs::create_dir_all(dir.join("set/kinds")).unwrap();
        let theirs = |at: &str, path: &Path| {
            if at == "make" && path.ends_with("made.lp") && !path.exists() {
                std::fs::create_dir(path)?;
                std::fs::write(path.join("kind.oj"), "kind made.lp\n")?;
                std::fs::write(path.join("kind.sig"), "audio = 0\n")?;
            }
            Ok(())
        };
        let refused = with_meanwhile(theirs, || {
            write_kind(
                Some(&patch),
                "made.lp",
                Language::Rust,
                RUST_PORTS,
                RUST_SOURCE,
            )
        })
        .unwrap_err();
        assert!(refused.contains("is written in kind.sig"), "{refused}");
        assert_eq!(
            files(&dir.join("set/kinds/made.lp")),
            ["kind.oj", "kind.sig"]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_folder_is_always_the_served_patchs_and_without_one_nothing_is_written() {
        let (dir, patch) = project("write-served");
        let refused = write_kind(None, "made.tone", Language::Sig, PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "no project is served, so there is nowhere to write a kind"
        );
        // A served patch that is no longer there is none.
        let gone = dir.join("gone/gone.oj");
        assert!(write_kind(Some(&gone), "made.tone", Language::Sig, PORTS, SOURCE).is_err());
        assert_eq!(files(&dir), ["set", "set/set.oj"]);
        // An id that would lead elsewhere is refused before any folder is made.
        for bad in [
            "../x",
            "made./../../x",
            "/tmp/made.x",
            "audio.gain",
            "made.",
        ] {
            assert!(
                write_kind(Some(&patch), bad, Language::Sig, PORTS, SOURCE).is_err(),
                "{bad}"
            );
        }
        assert_eq!(files(&dir), ["set", "set/set.oj"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_kind_of_another_sort_is_never_written_over() {
        let (dir, patch) = project("write-other");
        let kinds = dir.join("set/kinds");
        let other = |id: &str, files: &[(&str, &str)]| {
            let folder = kinds.join(id);
            std::fs::create_dir_all(&folder).unwrap();
            for (name, text) in files {
                std::fs::write(folder.join(name), text).unwrap();
            }
        };
        // Both sources: refused by `oj` too.
        other(
            "made.both",
            &[
                ("kind.oj", "kind made.both\n"),
                ("kind.sig", ""),
                ("kind.rs", "pub struct State;\n"),
            ],
        );
        // Rust, with a worker beside it.
        other(
            "made.rswork",
            &[("kind.oj", ""), ("kind.rs", ""), ("run.sh", "")],
        );
        // Made of a patch.
        other(
            "made.group",
            &[
                ("kind.oj", "kind made.group\n"),
                ("patch.oj", ""),
                ("README.md", ""),
            ],
        );
        // A worker, with a kind.sig beside it.
        other(
            "made.work",
            &[
                ("kind.oj", "kind made.work\n"),
                ("kind.sig", ""),
                ("run.sh", ""),
            ],
        );
        // Frozen.
        other(
            "made.frozen",
            &[("kind.oj", ""), ("kind.sig", ""), ("kind.wasm", "")],
        );
        // A plugin.
        other("made.plug", &[("plugin", ""), ("kind.sig", "")]);
        // An empty folder, and one with only a manifest.
        other("made.empty", &[]);
        other("made.bare", &[("kind.oj", "kind made.bare\n")]);
        let before: Vec<(String, Vec<u8>)> = files(&dir)
            .into_iter()
            .filter(|f| dir.join(f).is_file())
            .map(|f| (f.clone(), std::fs::read(dir.join(&f)).unwrap()))
            .collect();
        for id in [
            "made.both",
            "made.rswork",
            "made.group",
            "made.work",
            "made.frozen",
            "made.plug",
            "made.empty",
            "made.bare",
        ] {
            for language in Language::ALL {
                let refused = write_kind(Some(&patch), id, language, PORTS, SOURCE).unwrap_err();
                let other = refused.contains("another sort of kind")
                    || (id == "made.both" && refused.contains("holds both kind.sig and kind.rs"));
                assert!(other, "{id}: {refused}");
                assert!(!refused.contains(&dir.display().to_string()), "{refused}");
            }
        }
        // A folder inside, a kind.sig that is a folder: another sort too.
        other("made.deep", &[("kind.sig", "")]);
        std::fs::create_dir(kinds.join("made.deep/inner")).unwrap();
        assert!(write_kind(Some(&patch), "made.deep", Language::Sig, PORTS, SOURCE).is_err());
        std::fs::create_dir_all(kinds.join("made.dir/kind.sig")).unwrap();
        assert!(write_kind(Some(&patch), "made.dir", Language::Sig, PORTS, SOURCE).is_err());
        // Not a byte of them changed.
        for (file, bytes) in before {
            assert_eq!(std::fs::read(dir.join(&file)).unwrap(), bytes, "{file}");
        }
        // A file where the folder would be.
        std::fs::write(kinds.join("made.file"), "").unwrap();
        assert!(write_kind(Some(&patch), "made.file", Language::Sig, PORTS, SOURCE).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn it_never_follows_a_link_out_of_the_patchs_folder() {
        use std::os::unix::fs::symlink;
        let (dir, patch) = project("write-links");
        let outside = dir.join("outside");
        std::fs::create_dir_all(outside.join("made.tone")).unwrap();
        std::fs::write(outside.join("made.tone/kind.sig"), "").unwrap();
        // `kinds` is a link elsewhere.
        symlink(&outside, dir.join("set/kinds")).unwrap();
        let refused =
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "kinds is a link to another place: nothing was written"
        );
        std::fs::remove_file(dir.join("set/kinds")).unwrap();
        // `kinds/<kind>` is a link elsewhere, and one that stays inside.
        std::fs::create_dir(dir.join("set/kinds")).unwrap();
        symlink(outside.join("made.tone"), dir.join("set/kinds/made.tone")).unwrap();
        let refused =
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "kinds/made.tone is a link to another place: nothing was written"
        );
        std::fs::create_dir(dir.join("set/kinds/made.real")).unwrap();
        std::fs::write(dir.join("set/kinds/made.real/kind.sig"), "").unwrap();
        symlink(
            dir.join("set/kinds/made.real"),
            dir.join("set/kinds/made.near"),
        )
        .unwrap();
        assert!(write_kind(Some(&patch), "made.near", Language::Sig, PORTS, SOURCE).is_err());
        // A dangling link is a link too: nothing is made where it points.
        symlink(dir.join("nowhere"), dir.join("set/kinds/made.dangling")).unwrap();
        assert!(write_kind(Some(&patch), "made.dangling", Language::Sig, PORTS, SOURCE).is_err());
        assert!(!dir.join("nowhere").exists());
        // A kind.sig that is a link is not a file of the kind's own.
        std::fs::create_dir(dir.join("set/kinds/made.linked")).unwrap();
        symlink(
            outside.join("made.tone/kind.sig"),
            dir.join("set/kinds/made.linked/kind.sig"),
        )
        .unwrap();
        assert!(write_kind(Some(&patch), "made.linked", Language::Sig, PORTS, SOURCE).is_err());
        assert_eq!(
            std::fs::read(outside.join("made.tone/kind.sig")).unwrap(),
            b""
        );
        assert_eq!(
            files(&outside),
            ["made.tone", "made.tone/kind.sig"],
            "nothing was written outside"
        );
        // The patch's own folder may be reached through a link: that is
        // where the person keeps it, and the kind goes under it.
        let elsewhere = dir.join("via");
        symlink(dir.join("set"), &elsewhere).unwrap();
        let via = PORTS.replace("made.tone", "made.via");
        write_kind(
            Some(&elsewhere.join("set.oj")),
            "made.via",
            Language::Sig,
            &via,
            SOURCE,
        )
        .unwrap();
        assert!(dir.join("set/kinds/made.via/kind.sig").is_file());
        // The link at kinds/made.tone is still refused, and still a link.
        assert!(std::fs::symlink_metadata(dir.join("set/kinds/made.tone"))
            .unwrap()
            .file_type()
            .is_symlink());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_another_makes_just_before_this_does_is_checked_as_one_that_was_there() {
        let (dir, patch) = project("write-meanwhile");
        let kinds = dir.join("set/kinds");
        std::fs::create_dir(&kinds).unwrap();
        // Another program makes a kind of another sort where this one would
        // make its folder, between the look and the making.
        let other = |files: &'static [(&'static str, &'static str)]| {
            move |at: &str, path: &Path| {
                if at == "make" && path.ends_with("made.tone") && !path.exists() {
                    std::fs::create_dir(path)?;
                    for (name, text) in files {
                        std::fs::write(path.join(name), text)?;
                    }
                }
                Ok(())
            }
        };
        let rust: &[(&str, &str)] = &[("kind.oj", "kind made.tone\n"), ("kind.rs", "x\n")];
        let refused = with_meanwhile(other(rust), || {
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE)
        })
        .unwrap_err();
        assert!(refused.contains("is written in kind.rs"), "{refused}");
        let folder = kinds.join("made.tone");
        assert_eq!(
            files(&folder),
            ["kind.oj", "kind.rs"],
            "nothing added, nothing removed"
        );
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.oj")).unwrap(),
            "kind made.tone\n"
        );
        // An empty folder made meanwhile is someone's too: refused, and kept.
        std::fs::remove_dir_all(&folder).unwrap();
        let refused = with_meanwhile(other(&[]), || {
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE)
        })
        .unwrap_err();
        assert!(refused.contains("has no kind.sig"), "{refused}");
        assert!(folder.is_dir());
        // A written kind made meanwhile is written over, as one that was there.
        std::fs::remove_dir_all(&folder).unwrap();
        with_meanwhile(other(&[("kind.sig", "old\n")]), || {
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE)
        })
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            SOURCE
        );
        // A file another puts into the folder this write just made: nothing
        // is written beside it, and the folder and the file stay.
        std::fs::remove_dir_all(&folder).unwrap();
        let fills = |at: &str, path: &Path| {
            if at == "check" && path.ends_with("made.tone") {
                std::fs::write(path.join("kind.rs"), "x\n")?;
            }
            Ok(())
        };
        let refused = with_meanwhile(fills, || {
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE)
        })
        .unwrap_err();
        assert_eq!(
            refused,
            "kinds/made.tone was filled by another meanwhile: nothing was written"
        );
        assert_eq!(files(&folder), ["kind.rs"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_this_write_made_and_could_not_fill_is_taken_away_and_no_other() {
        let (dir, patch) = project("write-unmade");
        let kinds = dir.join("set/kinds");
        let fail_at = |file: &'static str| {
            move |at: &str, path: &Path| match at == "put" && path.ends_with(file) {
                true => Err(std::io::Error::other("full")),
                false => Ok(()),
            }
        };
        let write = || write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE);
        // The first file cannot be written: the folders this call made go.
        let refused = with_meanwhile(fail_at("kind.sig"), write).unwrap_err();
        assert_eq!(refused, "kind.sig could not be written: other error");
        assert_eq!(files(&dir), ["set", "set/set.oj"]);
        // So the next try, once the disk has room, is not barred.
        write().unwrap();
        // A folder that was there stays, with all it held.
        let folder = kinds.join("made.tone");
        let before = files(&dir);
        assert!(with_meanwhile(fail_at("kind.sig"), write).is_err());
        assert_eq!(files(&dir), before);
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            SOURCE
        );
        // A `kinds` that was there stays, though empty.
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(with_meanwhile(fail_at("kind.sig"), write).is_err());
        assert_eq!(files(&dir), ["set", "set/kinds", "set/set.oj"]);
        // Another writer's file in the folder this call made: never taken away.
        let theirs = move |at: &str, path: &Path| match at == "put" && path.ends_with("kind.sig") {
            true => {
                std::fs::write(path.with_file_name("README.md"), "theirs\n")?;
                Err(std::io::Error::other("full"))
            }
            false => Ok(()),
        };
        assert!(with_meanwhile(theirs, write).is_err());
        assert_eq!(
            std::fs::read_to_string(folder.join("README.md")).unwrap(),
            "theirs\n"
        );
        // The second file cannot be written: the new kind.sig stays alone,
        // which `oj` does not take for a kind until its kind.oj lands.
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(with_meanwhile(fail_at("kind.oj"), write).is_err());
        assert_eq!(files(&folder), ["kind.sig"]);
        write().unwrap();
        assert_eq!(files(&folder), ["kind.oj", "kind.sig"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn two_writes_of_one_kind_at_once_never_leave_a_mixed_pair() {
        use std::rc::Rc;
        use std::sync::mpsc;
        use std::time::Duration;
        let (dir, patch) = project("write-twice");
        let (ports_b, source_b) = (
            PORTS.replace("440", "220"),
            "audio = sine(freq) * 0.25\n".to_string(),
        );
        let (tx, rx) = mpsc::channel();
        let rx = Rc::new(rx);
        let early = Rc::new(RefCell::new(None));
        let (hook_rx, hook_early, hook_patch) = (rx.clone(), early.clone(), patch.clone());
        // The second write starts while the first is between its two files,
        // and is given time to finish there if nothing holds it back.
        let second = move |at: &str, _: &Path| {
            if at == "between" {
                let (patch, tx) = (hook_patch.clone(), tx.clone());
                let (ports, source) = (ports_b.clone(), source_b.clone());
                std::thread::spawn(move || {
                    tx.send(write_kind(
                        Some(&patch),
                        "made.tone",
                        Language::Sig,
                        &ports,
                        &source,
                    ))
                    .unwrap()
                });
                *hook_early.borrow_mut() = hook_rx.recv_timeout(Duration::from_secs(2)).ok();
            }
            Ok(())
        };
        with_meanwhile(second, || {
            write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE)
        })
        .unwrap();
        let waited = early.borrow_mut().take();
        let b = waited.unwrap_or_else(|| rx.recv().unwrap());
        b.unwrap();
        let folder = dir.join("set/kinds/made.tone");
        let pair = (
            std::fs::read_to_string(folder.join("kind.oj")).unwrap(),
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
        );
        let first = (PORTS.to_string(), SOURCE.to_string());
        let then = (
            PORTS.replace("440", "220"),
            "audio = sine(freq) * 0.25\n".to_string(),
        );
        assert!(pair == first || pair == then, "a mixed pair: {pair:?}");
        assert_eq!(pair, then, "the second write, held back, came last");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The kind the app wrote is the kind `oj` finds, asks about, refuses to
    /// play until this version is allowed, and plays once it is: on the real
    /// `oj` this repository built.
    #[test]
    fn oj_finds_the_written_kind_refuses_it_until_allowed_and_then_plays_its_source() {
        use super::super::allow::{allow_written, Ask, Dialog, Oj, Said};
        use std::ffi::OsString;
        use std::process::{Command, Stdio};
        use std::time::Duration;

        struct Yes;
        impl Ask for Yes {
            fn ask(&self, _: &Dialog) -> bool {
                true
            }
        }

        // The one-dialog guard is shared with the allow tests: take turns.
        let _turn = super::super::allow::tests::TURN
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let Some(oj) = super::super::process::tests::real_oj() else {
            return;
        };
        let (dir, patch) = project("write-oj");
        std::fs::write(
            &patch,
            "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
        )
        .unwrap();
        let env: Vec<(OsString, OsString)> = vec![
            ("OJ_GRANTS".into(), dir.join("grants").into_os_string()),
            ("OJ_BUILT".into(), dir.join("built").into_os_string()),
            ("OJ_STORE".into(), OsString::new()),
            ("OJ_TRUST".into(), "open".into()),
        ];
        let run = |args: &[&str]| {
            let out = Command::new(&oj)
                .args(args)
                .current_dir(patch.parent().unwrap())
                .envs(env.iter().map(|(k, v)| (k, v)))
                .stdin(Stdio::null())
                .output()
                .unwrap();
            let mut said = String::from_utf8_lossy(&out.stdout).into_owned();
            said.push_str(&String::from_utf8_lossy(&out.stderr));
            (out.status.success(), said)
        };
        let wav = dir.join("out.wav");
        let render = || {
            let _ = std::fs::remove_file(&wav);
            let (ok, said) = run(&[
                "render",
                &patch.display().to_string(),
                "--seconds",
                "0.05",
                "--out",
                &wav.display().to_string(),
            ]);
            let samples: Vec<f32> = match std::fs::read(&wav) {
                Ok(bytes) if ok && bytes.len() > 44 => bytes[44..]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| f32::from_le_bytes(*b))
                    .collect(),
                _ => Vec::new(),
            };
            (ok, said, samples)
        };
        let loud = |samples: &[f32]| samples.iter().fold(0f32, |most, s| most.max(s.abs()));

        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        let (ok, shown) = run(&[
            "grant",
            "made.tone",
            &patch.display().to_string(),
            "--show",
            "--json",
        ]);
        assert!(ok, "{shown}");
        assert!(
            shown.contains(r#""written":true"#) && shown.contains(r#""allowed":false"#),
            "{shown}"
        );
        // Before the grant: refused, or silent.
        let (ok, said, samples) = render();
        assert!(
            !ok || loud(&samples) == 0.0,
            "it played before it was allowed: {said}"
        );
        if !ok {
            assert!(said.contains("oj grant made.tone"), "{said}");
        }

        // Allowed in the app's way: the version `oj grant --show` showed.
        let oj_run = Oj {
            program: &oj,
            env: &env,
        };
        let said = allow_written(&oj_run, Some(&patch), "made.tone", &Yes, Duration::ZERO);
        assert_eq!(said, Ok(Said::Yes));
        let (ok, said, samples) = render();
        assert!(ok, "{said}");
        // The source's sound: a sine of 440 Hz at half its height.
        let peak = loud(&samples);
        assert!((0.45..=0.5001).contains(&peak), "peak {peak}: {said}");

        // Written again: the new version is not allowed until asked again.
        write_kind(
            Some(&patch),
            "made.tone",
            Language::Sig,
            PORTS,
            "audio = sine(freq) * 0.25\n",
        )
        .unwrap();
        let (ok, said, samples) = render();
        assert!(
            !ok || loud(&samples) == 0.0,
            "a changed one played unasked: {said}"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A Rust kind the app wrote is a written kind to the real `oj`: it asks
    /// before it plays. With a Rust compiler for wasm32 on this computer, it
    /// plays the lowpass once allowed.
    #[test]
    fn oj_takes_a_rust_kind_the_app_wrote_as_a_written_kind() {
        use super::super::allow::{allow_written, Ask, Dialog, Oj, Said};
        use std::ffi::OsString;
        use std::process::{Command, Stdio};
        use std::time::Duration;

        struct Yes;
        impl Ask for Yes {
            fn ask(&self, _: &Dialog) -> bool {
                true
            }
        }
        let _turn = super::super::allow::tests::TURN
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let Some(oj) = super::super::process::tests::real_oj() else {
            return;
        };
        let (dir, patch) = project("write-oj-rust");
        std::fs::write(
            &patch,
            "node a audio.sine\nnode lp made.lp\nnode out audio.out\nwire a.audio -> lp.audio\nwire lp.audio -> out.audio\n",
        )
        .unwrap();
        let env: Vec<(OsString, OsString)> = vec![
            ("OJ_GRANTS".into(), dir.join("grants").into_os_string()),
            ("OJ_BUILT".into(), dir.join("built").into_os_string()),
            ("OJ_STORE".into(), OsString::new()),
            ("OJ_TRUST".into(), "open".into()),
        ];
        let run = |args: &[&str]| {
            let out = Command::new(&oj)
                .args(args)
                .current_dir(patch.parent().unwrap())
                .envs(env.iter().map(|(k, v)| (k, v)))
                .stdin(Stdio::null())
                .output()
                .unwrap();
            let mut said = String::from_utf8_lossy(&out.stdout).into_owned();
            said.push_str(&String::from_utf8_lossy(&out.stderr));
            (out.status.success(), said)
        };
        write_kind(
            Some(&patch),
            "made.lp",
            Language::Rust,
            RUST_PORTS,
            RUST_SOURCE,
        )
        .unwrap();
        let shown = || {
            run(&[
                "grant",
                "made.lp",
                &patch.display().to_string(),
                "--show",
                "--json",
            ])
        };
        let (ok, said) = shown();
        assert!(ok, "{said}");
        assert!(
            said.contains(r#""written":true"#) && said.contains(r#""allowed":false"#),
            "{said}"
        );
        let wav = dir.join("out.wav");
        let render = || {
            let _ = std::fs::remove_file(&wav);
            let (ok, said) = run(&[
                "render",
                &patch.display().to_string(),
                "--seconds",
                "0.05",
                "--out",
                &wav.display().to_string(),
            ]);
            (ok, said, wav.is_file())
        };
        let (ok, said, _) = render();
        assert!(
            !ok,
            "a written Rust kind rendered before it was allowed: {said}"
        );
        assert!(said.contains("oj grant made.lp"), "{said}");

        let wasm32 = Command::new("rustc")
            .args([
                "--print",
                "target-libdir",
                "--target",
                "wasm32-unknown-unknown",
            ])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()).is_dir())
            .unwrap_or(false);
        if !wasm32 {
            eprintln!("no rustc for wasm32 here: the Rust kind is not played");
            std::fs::remove_dir_all(dir).unwrap();
            return;
        }
        let oj_run = Oj {
            program: &oj,
            env: &env,
        };
        let said = allow_written(&oj_run, Some(&patch), "made.lp", &Yes, Duration::ZERO);
        assert_eq!(said, Ok(Said::Yes));
        let (ok, said, wrote) = render();
        assert!(ok && wrote, "{said}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_written_kind_is_read_from_beside_the_served_patch_and_only_one() {
        let (dir, patch) = project("read-kind");
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone"),
            Ok(KindText {
                ports: PORTS.into(),
                source: SOURCE.into(),
                language: Language::Sig,
            })
        );
        // A README a person added stays theirs, and is not read.
        let folder = dir.join("set/kinds/made.tone");
        std::fs::write(folder.join("README.md"), "Mine.\n").unwrap();
        assert!(read_kind(Some(&patch), "made.tone").is_ok());
        // Never a path, an option or a shipped kind; never without a served patch.
        for bad in [
            "../set",
            "made./x",
            "audio.gain",
            "-made.x",
            "/tmp/made.x",
            "made.",
        ] {
            assert!(read_kind(Some(&patch), bad).is_err(), "{bad}");
        }
        assert_eq!(
            read_kind(None, "made.tone").unwrap_err(),
            "no project is served, so there is no kind to read"
        );
        assert_eq!(
            read_kind(Some(&patch), "made.none").unwrap_err(),
            "there is no kinds/made.none beside the patch"
        );
        // Another sort of kind is not read: made of a patch, or both sources.
        let other = dir.join("set/kinds/made.group");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("kind.oj"), "kind made.group\n").unwrap();
        std::fs::write(other.join("patch.oj"), "").unwrap();
        let refused = read_kind(Some(&patch), "made.group").unwrap_err();
        assert!(
            refused.ends_with("only a written kind is read"),
            "{refused}"
        );
        std::fs::write(other.join("kind.sig"), "").unwrap();
        std::fs::write(other.join("kind.rs"), "").unwrap();
        std::fs::remove_file(other.join("patch.oj")).unwrap();
        let refused = read_kind(Some(&patch), "made.group").unwrap_err();
        assert!(
            refused.contains("holds both kind.sig and kind.rs"),
            "{refused}"
        );
        // A text over 64 KiB, or not UTF-8, is not read.
        std::fs::write(folder.join("kind.sig"), "a".repeat(MOST_TEXT + 1)).unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone").unwrap_err(),
            "kind.sig is longer than 64 KiB"
        );
        std::fs::write(folder.join("kind.sig"), [0xff, 0xfe]).unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone").unwrap_err(),
            "kind.sig is not text"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_read_follows_no_link_out_of_the_project() {
        use std::os::unix::fs::symlink;
        let (dir, patch) = project("read-links");
        let outside = dir.join("outside");
        std::fs::create_dir_all(outside.join("made.tone")).unwrap();
        std::fs::write(outside.join("made.tone/kind.oj"), PORTS).unwrap();
        std::fs::write(outside.join("made.tone/kind.sig"), SOURCE).unwrap();
        // `kinds` a link.
        symlink(&outside, dir.join("set/kinds")).unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone").unwrap_err(),
            "kinds is a link to another place: nothing was read"
        );
        std::fs::remove_file(dir.join("set/kinds")).unwrap();
        // `kinds/<kind>` a link.
        std::fs::create_dir_all(dir.join("set/kinds")).unwrap();
        symlink(outside.join("made.tone"), dir.join("set/kinds/made.tone")).unwrap();
        assert_eq!(
            read_kind(Some(&patch), "made.tone").unwrap_err(),
            "kinds/made.tone is a link to another place: nothing was read"
        );
        std::fs::remove_file(dir.join("set/kinds/made.tone")).unwrap();
        // A file of it a link: not a plain file.
        std::fs::create_dir_all(dir.join("set/kinds/made.tone")).unwrap();
        std::fs::write(dir.join("set/kinds/made.tone/kind.oj"), PORTS).unwrap();
        symlink(
            outside.join("made.tone/kind.sig"),
            dir.join("set/kinds/made.tone/kind.sig"),
        )
        .unwrap();
        assert!(read_kind(Some(&patch), "made.tone").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Another program of the same person swaps a file for a link between
    /// the look and the read: the read refuses it, and never gives what the
    /// link leads to.
    #[cfg(unix)]
    #[test]
    fn a_file_swapped_for_a_link_after_the_look_is_not_read() {
        use std::os::unix::fs::symlink;
        let (dir, patch) = project("read-swapped");
        write_kind(Some(&patch), "made.tone", Language::Sig, PORTS, SOURCE).unwrap();
        let secret = dir.join("secret.txt");
        std::fs::write(&secret, "not the patch's\n").unwrap();
        for name in ["kind.sig", "kind.oj"] {
            let secret = secret.clone();
            let read = with_meanwhile(
                move |at, path| {
                    if at == "read" && path.file_name().is_some_and(|n| n == name) {
                        std::fs::remove_file(path)?;
                        symlink(&secret, path)?;
                    }
                    Ok(())
                },
                || read_kind(Some(&patch), "made.tone"),
            );
            let refused = read.expect_err(name);
            assert!(!refused.contains("not the patch's"), "{refused}");
            assert!(refused.starts_with(name), "{refused}");
            // Put back for the next.
            let file = dir.join("set/kinds/made.tone").join(name);
            std::fs::remove_file(&file).unwrap();
            std::fs::write(&file, if name == "kind.oj" { PORTS } else { SOURCE }).unwrap();
        }
        // A FIFO in its place never holds the read.
        #[cfg(target_os = "linux")]
        {
            let read = with_meanwhile(
                |at, path| {
                    if at == "read" && path.file_name().is_some_and(|n| n == "kind.sig") {
                        std::fs::remove_file(path)?;
                        let c = std::ffi::CString::new(path.as_os_str().as_encoded_bytes())
                            .map_err(std::io::Error::other)?;
                        // SAFETY: a valid C string; mkfifo reads it only.
                        if unsafe { libc::mkfifo(c.as_ptr(), 0o600) } != 0 {
                            return Err(std::io::Error::last_os_error());
                        }
                    }
                    Ok(())
                },
                || read_kind(Some(&patch), "made.tone"),
            );
            assert_eq!(
                read.unwrap_err(),
                "kind.sig is not a plain file: nothing was read"
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
