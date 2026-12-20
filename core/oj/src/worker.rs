//! Kinds run by a worker: a separate program the engine starts for jobs that
//! need what a sandboxed kind cannot have, such as the network, a GPU or a
//! large library.
//!
//! The engine starts the program in the kind's folder and keeps it for
//! every job of that kind, unless each job has a work folder of its own.
//! They talk over the program's standard input
//! and output. A request is
//!
//! ```text
//! run
//! work <bytes>                 (only for a kind that says resume)
//! <absolute path, then a new line>
//! in <port> <type> <bytes>
//! <that many bytes, then a new line>
//! end
//! ```
//!
//! and the answer is any number of `progress <0 to 1> [<word>]` lines (the
//! word, letters only and at most 16 of them, says what it is doing) and
//! `preview picture <bytes>` lines (picture bytes and a new line), then
//!
//! ```text
//! out <port> <type> <bytes>
//! <that many bytes, then a new line>
//! done
//! ```
//!
//! or `fail <reason>`. A number travels as text (`0.5`), a colour as four
//! numbers with commas, a text as UTF-8, and a picture as the engine keeps
//! it: width, height, the format word 1 and a spare word, each four bytes
//! with the low byte first, then four sRGB bytes a pixel.

use std::io::Read;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

mod preview;
pub(crate) mod work;

pub use preview::Preview;
pub(crate) use preview::Previews;

/// The first argument that makes `oj` confine itself and become a worker.
pub const WORKER_WORD: &str = "__worker";

/// What a worker is allowed, from the `needs` lines of its kind.
#[derive(Default, Debug, Clone, PartialEq)]
pub struct Allowed {
    /// Whether it may open network connections.
    pub net: bool,
    /// Folders (or single files) it may read, besides its own and the
    /// system's.
    pub read: Vec<PathBuf>,
    /// Folders (or single files) it may read and write, besides its scratch
    /// folder.
    pub write: Vec<PathBuf>,
    /// Environment variables it is given, such as the name of an API key.
    pub env: Vec<String>,
    /// Programs it may start, each by its name on the person's path.
    pub programs: Vec<String>,
}

impl Allowed {
    /// Read the `needs` lines of a manifest. A line this version does not
    /// know is an error, so that a kind never runs with less than it asked
    /// for and no one finds out.
    pub fn from_needs(needs: &[(String, String)]) -> Result<Allowed, String> {
        let mut allowed = Allowed::default();
        let folder = |path: &str| {
            let home = person_home(std::env::var_os("HOME"), std::env::var_os("USERPROFILE"));
            match (path.strip_prefix("~/"), home) {
                (Some(rest), Some(home)) => Ok(home.join(rest)),
                _ if Path::new(path).is_absolute() => Ok(PathBuf::from(path)),
                _ => Err(format!(
                    "'needs files' names a folder or a file from the root or from ~/, \
                     found '{path}'"
                )),
            }
        };
        for (what, detail) in needs {
            let words: Vec<&str> = detail.split_whitespace().collect();
            match (what.as_str(), words.as_slice()) {
                // The host named is for the person who allows it: the system
                // can only open or close the network as a whole.
                ("net", [] | [_]) => allowed.net = true,
                ("files", ["read", path]) => allowed.read.push(folder(path)?),
                ("files", ["write", path]) => allowed.write.push(folder(path)?),
                ("env", [name]) => allowed.env.push(name.to_string()),
                ("program", [name]) if is_program_name(name) => {
                    allowed.programs.push(name.to_string())
                }
                ("program", _) => {
                    return Err(format!(
                        "'needs program' names one program as it is called on the path, \
                         such as 'needs program codex', found 'needs program {detail}'"
                    ))
                }
                _ => {
                    return Err(format!(
                        "unknown line 'needs {what} {detail}' (expected: needs net [host], \
                         needs files read|write <folder or file>, needs env <NAME>, \
                         needs program <name>)"
                    ))
                }
            }
        }
        Ok(allowed)
    }
}

/// The person's folder that `~/` names in a `needs files` line: `HOME`, or
/// on Windows, which has none, `USERPROFILE`. An empty value is none, and
/// one that is not absolute is none either, so that `~/x` is never taken
/// from the kind's folder.
fn person_home(
    home: Option<std::ffi::OsString>,
    profile: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    let set = |value: Option<std::ffi::OsString>| value.filter(|v| !v.is_empty());
    let home = PathBuf::from(set(home).or_else(|| set(profile))?);
    home.is_absolute().then_some(home)
}

/// Whether `name` can be a program's name on the path: a plain file name.
fn is_program_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.starts_with('-')
        && !name.contains(['/', '\\', '\0'])
}

/// A program a worker may start (`needs program <name>`), as it is found on
/// the person's path now.
///
/// The worker is given a path that holds this program and nothing of the
/// person's but it, and may read the folder the program was installed in:
/// a program seldom works from its one file. When the program is a script
/// (`#!`), the program that runs it is given and opened the same way, since
/// the script cannot start without it.
#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    /// Its name, as the worker calls it.
    pub name: String,
    /// Where it was found on the path.
    pub found: PathBuf,
    /// The file that is, after following links.
    pub file: PathBuf,
    /// The program that runs it when it is a script: its name and file.
    pub runner: Option<(String, PathBuf)>,
    /// The folders the worker may read for it. When a program lies right in
    /// the root or the home folder, it is that one file instead.
    pub folders: Vec<PathBuf>,
}

impl Program {
    /// Look `name` up on `path` (a value like `PATH`'s). `None` when it is
    /// not there: the worker then finds no such program and says so itself.
    pub fn find(name: &str, path: Option<&std::ffi::OsStr>) -> Option<Program> {
        let found = on_path(name, path)?;
        let file = std::fs::canonicalize(&found).ok()?;
        let home = home_folder(std::env::var_os("HOME"));
        let mut folders = vec![install_folder(&file, home.as_deref())];
        let runner = runner_of(&file, path);
        if let Some((_, runner)) = &runner {
            let folder = install_folder(runner, home.as_deref());
            if !folders.contains(&folder) {
                folders.push(folder);
            }
        }
        Some(Program {
            name: name.to_string(),
            found,
            file,
            runner,
            folders,
        })
    }
}

/// The first file called `name` on `path` that may be run.
fn on_path(name: &str, path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    std::env::split_paths(path?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|file| runnable(file))
}

fn runnable(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        file.is_file()
    }
}

/// The folder a program was installed in, from the file it is.
///
/// - A program a Node package manager installed (npm, pnpm, bun) loads its
///   parts from beside its own package, so the outermost `node_modules`
///   folder above it is its install folder.
/// - A program in a `bin` folder outside the home folder (`/usr/local/bin`,
///   a Homebrew cellar) reads what lies beside that folder, so it is the
///   folder above `bin`. Inside the home folder it is the `bin` folder
///   alone: `~/.cargo` and `~/.local` hold more than programs.
/// - Otherwise it is the program's own folder.
///
/// `file` has its links followed, and `home` is the home folder in the same
/// form ([`home_folder`]). The root, the home folder and a folder that holds
/// it are never opened: a program in `/bin` or `~/bin` is given that folder
/// alone, and one that lies right in `/` or `~` is given its one file.
fn install_folder(file: &Path, home: Option<&Path>) -> PathBuf {
    let forbidden = |dir: &Path| dir.parent().is_none() || home.is_some_and(|h| h.starts_with(dir));
    let own = file.parent().unwrap_or(file);
    let node = file
        .ancestors()
        .filter(|dir| dir.file_name().is_some_and(|n| n == "node_modules"))
        .last();
    // Inside the home folder, the folder above `bin` holds more than the
    // program: `~/.cargo` has the registry's sign-in and `~/.local` the
    // person's data. There the `bin` folder alone is opened.
    let above_bin = own
        .file_name()
        .filter(|n| *n == "bin")
        .and_then(|_| own.parent())
        .filter(|dir| !home.is_some_and(|h| dir.starts_with(h)));
    [node, above_bin, Some(own)]
        .into_iter()
        .flatten()
        .find(|dir| !forbidden(dir))
        .unwrap_or(file)
        .to_path_buf()
}

/// The home folder from `HOME`'s value, with its links followed, so that it
/// compares with the real file of a program. A home folder that cannot be
/// resolved is taken as it is written.
fn home_folder(home: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let home = PathBuf::from(home.filter(|h| !h.is_empty())?);
    Some(std::fs::canonicalize(&home).unwrap_or(home))
}

/// The program named on a script's first line (`#!/usr/bin/env node` or
/// `#!/opt/node/bin/node`): its name and the file it is.
fn runner_of(file: &Path, path: Option<&std::ffi::OsStr>) -> Option<(String, PathBuf)> {
    let mut head = [0u8; 256];
    let read = std::io::Read::read(&mut std::fs::File::open(file).ok()?, &mut head).ok()?;
    let line = head[..read].strip_prefix(b"#!")?;
    let line = String::from_utf8_lossy(line.split(|b| *b == b'\n').next()?).into_owned();
    let mut words = line.split_whitespace();
    let first = words.next()?;
    let found = if Path::new(first).file_name().is_some_and(|n| n == "env") {
        // `env -S node --flag` or `env NAME=value node`: the first word that
        // is neither a flag nor a setting is the program.
        let name = words.find(|w| !w.starts_with('-') && !w.contains('='))?;
        on_path(name, path)?
    } else {
        PathBuf::from(first)
    };
    let name = found.file_name()?.to_string_lossy().into_owned();
    Some((name, std::fs::canonicalize(&found).ok()?))
}

/// Whether a folder on the person's path is one of the system's, which a
/// worker that names its programs keeps on its own path.
#[cfg(unix)]
fn system_folder(dir: &Path) -> bool {
    ["/usr", "/bin", "/sbin", "/nix/store", "/run/current-system"]
        .iter()
        .any(|system| dir.starts_with(system))
}

/// The path of a worker that names its programs: a folder in its scratch
/// folder that holds a link to each of them and to what runs them, then the
/// system's folders of the person's path. A program it did not name is not
/// on it, unless the system has it.
#[cfg(unix)]
fn worker_path(scratch: &Path, programs: &[Program]) -> Result<std::ffi::OsString, String> {
    let own = scratch.join("programs");
    std::fs::create_dir_all(&own).map_err(|e| format!("cannot create {}: {e}", own.display()))?;
    for program in programs {
        let runner = program.runner.iter().map(|(n, f)| (n.as_str(), f));
        for (name, file) in std::iter::once((program.name.as_str(), &program.file)).chain(runner) {
            let link = own.join(name);
            if !link.exists() {
                std::os::unix::fs::symlink(file, &link)
                    .map_err(|e| format!("cannot link {}: {e}", link.display()))?;
            }
        }
    }
    let system = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    let folders = std::iter::once(own).chain(system.into_iter().filter(|d| system_folder(d)));
    std::env::join_paths(folders).map_err(|e| format!("cannot make the worker's path: {e}"))
}

/// Elsewhere a worker is not confined, so a path of its own would hold
/// nothing back: it keeps the person's path, where its programs are found
/// as they are in a terminal (`codex.cmd` too).
#[cfg(not(unix))]
fn worker_path(_: &Path, _: &[Program]) -> Result<std::ffi::OsString, String> {
    Ok(std::env::var_os("PATH").unwrap_or_default())
}

/// The name of a worker's scratch folder: `oj-worker-<process>-<16 hex>`.
/// The process id lets a later engine tell whose it was
/// (`sweep_stale`); the rest cannot be guessed, so no one prepares a
/// folder under it, and a stale folder of an earlier engine that had the
/// same process id is not taken for this one's.
fn scratch_name() -> String {
    use std::hash::{BuildHasher, Hasher};
    static STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    // Each `RandomState` is keyed from the system's random source.
    let mut hash = std::collections::hash_map::RandomState::new().build_hasher();
    hash.write_u64(STARTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    hash.write_u128(now.map(|d| d.as_nanos()).unwrap_or_default());
    format!("oj-worker-{}-{:016x}", std::process::id(), hash.finish())
}

/// How many names `create_scratch` tries before it gives up.
const SCRATCH_TRIES: usize = 16;

/// Scratch and work folders are private from the moment they are made.
fn private_folder() -> std::fs::DirBuilder {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = std::fs::DirBuilder::new();
        builder.mode(0o700);
        builder
    }
    #[cfg(not(unix))]
    std::fs::DirBuilder::new()
}

/// Create a worker's scratch folder in `temp` under a name `name` gives, as a
/// new folder only this user can open: a folder already there under that
/// name (anyone's) is never used, the next name is tried instead.
fn create_scratch(temp: &Path, mut name: impl FnMut() -> String) -> Result<PathBuf, String> {
    let builder = private_folder();
    let mut last = None;
    for _ in 0..SCRATCH_TRIES {
        let scratch = temp.join(name());
        match builder.create(&scratch) {
            Ok(()) => return Ok(scratch),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = Some(scratch),
            Err(e) => return Err(format!("cannot create {}: {e}", scratch.display())),
        }
    }
    let tried = last.map(|p| p.display().to_string()).unwrap_or_default();
    Err(format!(
        "cannot create a scratch folder: {tried} and {SCRATCH_TRIES} others are taken"
    ))
}

/// How old a scratch folder of a process that is gone must be before it is
/// removed: a process the system cannot see (another container sharing the
/// folder) is not known to be gone, so a folder that is still in use there
/// is very likely to have changed since.
#[cfg(unix)]
const STALE_AFTER: Duration = Duration::from_secs(60 * 60);

/// Check old work once before any job can resume. Scratch folders left
/// behind by an engine that was killed can be swept beside the engine:
/// only this user's, of a process that is gone, unchanged for an hour.
pub(crate) fn sweep_stale(store: Option<&Path>) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if let Some(store) = store {
            work::sweep(store);
        }
        let temp = std::env::temp_dir();
        let _ = std::thread::Builder::new()
            .name("oj-worker-sweep".to_string())
            .spawn(move || {
                for stale in stale_scratch(&temp, std::time::SystemTime::now()) {
                    let _ = std::fs::remove_dir_all(stale);
                }
            });
    });
}

/// The scratch folders in `temp` that `sweep_stale` removes.
#[cfg(unix)]
fn stale_scratch(temp: &Path, now: std::time::SystemTime) -> Vec<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let Ok(entries) = std::fs::read_dir(temp) else {
        return Vec::new();
    };
    let me = rustix::process::getuid().as_raw();
    let own = std::process::id();
    entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            let Some(pid) = name
                .to_str()
                .and_then(|n| n.strip_prefix("oj-worker-"))
                .and_then(|rest| rest.split_once('-'))
                .and_then(|(pid, _)| pid.parse::<u32>().ok())
            else {
                return false;
            };
            // Not followed: a link by that name is not a folder of ours.
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                return false;
            };
            let old = meta
                .modified()
                .ok()
                .and_then(|at| now.duration_since(at).ok())
                .is_some_and(|age| age >= STALE_AFTER);
            meta.is_dir() && meta.uid() == me && old && pid != own && gone(pid)
        })
        .map(|entry| entry.path())
        .collect()
}

/// Whether no process has the id `pid` (one of another user's still counts).
#[cfg(unix)]
fn gone(pid: u32) -> bool {
    let Some(pid) = i32::try_from(pid)
        .ok()
        .and_then(rustix::process::Pid::from_raw)
    else {
        return false;
    };
    rustix::process::test_kill_process(pid) == Err(rustix::io::Errno::SRCH)
}

/// Elsewhere the temporary folder is the person's own, and a process id is
/// not checked: nothing is swept.
#[cfg(not(unix))]
fn stale_scratch(_: &Path, _: std::time::SystemTime) -> Vec<PathBuf> {
    Vec::new()
}

/// How long a worker that is ended has to end what it started, after it is
/// told to stop (`SIGTERM`) and before everything left of it is killed.
const GRACE: Duration = Duration::from_secs(3);

/// Start a worker's command from one thread that lasts as long as the
/// engine. A confined worker asks the system to tell it to stop when the
/// thread that started it ends (Linux's parent-death signal), and that is
/// meant to be when the engine ends, not when a thread that ran a job does.
fn spawn(mut command: Command) -> std::io::Result<Child> {
    type Ask = (Command, std::sync::mpsc::Sender<std::io::Result<Child>>);
    type Starter = std::sync::Mutex<std::sync::mpsc::Sender<Ask>>;
    static STARTER: std::sync::OnceLock<Option<Starter>> = std::sync::OnceLock::new();
    let starter = STARTER.get_or_init(|| {
        let (ask, asked) = channel::<Ask>();
        std::thread::Builder::new()
            .name("oj-worker-starter".to_string())
            .spawn(move || {
                for (mut command, answer) in asked {
                    let _ = answer.send(command.spawn());
                }
            })
            .ok()
            .map(|_| std::sync::Mutex::new(ask))
    });
    if let Some(starter) = starter {
        let (answer, answered) = channel();
        let sent = starter
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .send((command, answer));
        match sent {
            Ok(()) => {
                return answered
                    .recv()
                    .unwrap_or_else(|_| Err(std::io::Error::other("the worker starter stopped")))
            }
            Err(back) => command = back.0 .0,
        }
    }
    // No thread could be made for it: started from this one.
    command.spawn()
}

/// One value on its way to or from a worker.
#[derive(Clone)]
pub struct Item {
    /// The port's name.
    pub port: String,
    /// The port's type.
    pub ty: String,
    /// The value, as the module's description says each type travels.
    /// Shared, not copied: a picture can be 64 MiB, and the engine's thread
    /// hands it over without copying it.
    pub bytes: oj_core::Blob,
}

/// How many answers of a worker wait to be read before it is made to wait.
const REPLIES: usize = 64;

/// The longest line a worker may send. The bytes of an output are not a line.
const LINE: usize = 4096;

/// The most letters a word beside a `progress` line may have.
pub const PROGRESS_WORD: usize = 16;

/// Progress and preview each keep the latest change until its turn.
pub(crate) struct Updates<T> {
    pub next: Instant,
    pub pending: Option<T>,
}

impl<T> Updates<T> {
    pub(crate) fn new(next: Instant) -> Self {
        Self {
            next,
            pending: None,
        }
    }

    pub(crate) fn take(&mut self, now: Instant, interval: Duration) -> Option<T> {
        if now < self.next {
            return None;
        }
        let value = self.pending.take()?;
        self.next = now + interval;
        Some(value)
    }
}

enum Reply {
    Progress(f32, Option<String>),
    Preview(Preview),
    Out(Item),
    Done,
    Fail(String),
}

/// What the host needs from a worker at startup.
#[derive(Default)]
pub(crate) struct Launch<'a> {
    pub store: Option<&'a Path>,
    pub resume: Option<&'a [u8; 32]>,
    pub previews: Previews,
}

/// What a worker said while a job runs.
pub enum Heard {
    /// How far it is, from 0 to 1, and a word for what it is doing.
    Progress(f32, Option<String>),
    /// A sample of the work so far, separate from the outputs.
    Preview(Preview),
    /// The job is done: every output it sent.
    Done(Vec<Item>),
    /// The job failed, with the reason. The next job needs a fresh program.
    Failed(String),
    /// Nothing yet.
    Nothing,
}

/// A running worker program.
pub struct Worker {
    child: Option<Child>,
    requests: std::sync::mpsc::Sender<Vec<Item>>,
    replies: Receiver<Reply>,
    scratch: PathBuf,
    job: Option<Run>,
    /// For a worker that resumes: its key's lock, let go once it has ended.
    work_lock: Option<std::fs::File>,
}

/// Only the outputs belong to the result. News of a job never changes
/// its deadline.
struct Run {
    outs: Vec<Item>,
    until: Instant,
    patience: Duration,
}

impl Worker {
    /// Start `command` in the kind's folder `dir`. With `helper` (the `oj`
    /// program) the worker is confined to what `allowed` gives it where the
    /// system can do that.
    pub fn start(
        helper: Option<&Path>,
        dir: &Path,
        command: &[String],
        allowed: &Allowed,
    ) -> Result<Worker, String> {
        Self::start_for(helper, dir, command, allowed, Launch::default())
    }

    /// Landlock gives a program its folders at startup. A worker that
    /// resumes gets only this key's folder and lasts for this job alone.
    pub(crate) fn start_for(
        helper: Option<&Path>,
        dir: &Path,
        command: &[String],
        allowed: &Allowed,
        launch: Launch<'_>,
    ) -> Result<Worker, String> {
        let (program, arguments) = command.split_first().ok_or("the worker has no program")?;
        let temp = std::path::absolute(std::env::temp_dir()).map_err(|e| e.to_string())?;
        let scratch = create_scratch(&temp, scratch_name)?;
        let work_lock = launch
            .resume
            .map(|key| work::lock(launch.store.unwrap_or(&scratch), key))
            .transpose()
            .inspect_err(|_| {
                let _ = std::fs::remove_dir_all(&scratch);
            })?;
        let work = launch
            .resume
            .map(|key| work::prepare(launch.store.unwrap_or(&scratch), key))
            .transpose()
            .inspect_err(|_| {
                let _ = std::fs::remove_dir_all(&scratch);
            })?;
        // A kind that names the programs it starts gets a path of its own,
        // with those programs on it, and may read the folders they were
        // installed in. Its own program is found on the person's path first.
        let person = std::env::var_os("PATH");
        let programs: Vec<Program> = allowed
            .programs
            .iter()
            .filter_map(|name| Program::find(name, person.as_deref()))
            .collect();
        let path = match allowed.programs.is_empty() || cfg!(not(unix)) {
            true => person.clone(),
            false => Some(worker_path(&scratch, &programs).inspect_err(|_| {
                let _ = std::fs::remove_dir_all(&scratch);
            })?),
        };
        let mut read = allowed.read.clone();
        read.extend(programs.iter().flat_map(|p| p.folders.iter().cloned()));
        // `./name` is a file in the kind's folder; a bare name is found on
        // the path, like `python3`.
        let program = match program.strip_prefix("./") {
            Some(file) => dir.join(file),
            None if !allowed.programs.is_empty() => {
                on_path(program, person.as_deref()).unwrap_or_else(|| PathBuf::from(program))
            }
            None => PathBuf::from(program),
        };
        // Only Linux can confine a worker, so only there is the helper used.
        // Without it nothing confines the worker, and a person who asked for
        // that to be refused is not given an unconfined one.
        let helper = helper.filter(|_| cfg!(target_os = "linux"));
        if helper.is_none() && std::env::var_os(crate::confine::REQUIRE).is_some() {
            let _ = std::fs::remove_dir_all(&scratch);
            return Err(format!(
                "{}, and {} is set, so it was not started",
                crate::confine::WORKER_UNCONFINED,
                crate::confine::REQUIRE
            ));
        }
        let mut run = match helper {
            Some(oj) => {
                let mut run = Command::new(oj);
                run.arg(WORKER_WORD).arg(&scratch).arg(dir);
                run.arg(if allowed.net { "net" } else { "no-net" });
                // Whether a worker that cannot be confined may run at all
                // is for the person to say, not for the kind. The helper
                // hears it as a word, so the setting itself reaches the
                // program only when its kind asked for it.
                let must = std::env::var_os(crate::confine::REQUIRE).is_some();
                run.arg(if must { "must" } else { "may" });
                // The helper asks to be told to stop when the engine ends,
                // unless the engine has already ended by then.
                run.arg("--parent").arg(std::process::id().to_string());
                for (flag, paths) in [("--read", &read), ("--write", &allowed.write)] {
                    for path in paths {
                        run.arg(flag).arg(path);
                    }
                }
                if let Some(path) = &work {
                    run.arg("--write").arg(path);
                }
                run.arg("--").arg(&program);
                run
            }
            None => Command::new(&program),
        };
        run.args(arguments)
            .current_dir(dir)
            .env_clear()
            .env("TMPDIR", &scratch)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if let Some(path) = path {
            run.env("PATH", path);
        }
        // USERPROFILE is the home folder on Windows, where there is no HOME.
        for name in ["HOME", "USERPROFILE", "LANG"]
            .iter()
            .copied()
            .chain(allowed.env.iter().map(String::as_str))
            .filter(|name| *name != "PATH")
        {
            if let Some(value) = std::env::var_os(name) {
                run.env(name, value);
            }
        }
        // The worker leads a process group of its own, which every program
        // it starts joins unless it leaves it, so that ending the worker
        // ends them too (see `Worker::end`), and a Ctrl-C in the terminal
        // reaches the engine, which ends its workers, and not them. The
        // helper keeps the group when it becomes the program.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut run, 0);
        let mut child = spawn(run).map_err(|e| {
            let _ = std::fs::remove_dir_all(&scratch);
            format!("cannot start {}: {e}", program.display())
        })?;
        // A second Ctrl-C kills its group before the engine ends.
        crate::worker_group(child.id(), true);
        let mut stdin = child.stdin.take().ok_or("the worker has no input")?;
        let stdout = child.stdout.take().ok_or("the worker has no output")?;
        // The worker waits when it says more than the engine has read, so
        // one that talks without being asked cannot fill the memory.
        let (send, replies) = sync_channel(REPLIES);
        // Requests are written on a thread of their own: a worker that
        // stops reading must not hold up the engine past the job's time.
        let (requests, to_write) = channel::<Vec<Item>>();
        let stopped = send.clone();
        std::thread::spawn(move || {
            for request in to_write {
                // Written here, piece by piece: the engine's thread neither
                // copies nor joins the inputs.
                let mut write = || -> std::io::Result<()> {
                    stdin.write_all(b"run\n")?;
                    if let Some(path) = &work {
                        writeln!(stdin, "work {}", path.len())?;
                        stdin.write_all(path.as_bytes())?;
                        stdin.write_all(b"\n")?;
                    }
                    for item in &request {
                        let head = format!("in {} {} {}\n", item.port, item.ty, item.bytes.len());
                        stdin.write_all(head.as_bytes())?;
                        stdin.write_all(&item.bytes)?;
                        stdin.write_all(b"\n")?;
                    }
                    stdin.write_all(b"end\n")?;
                    stdin.flush()
                };
                if let Err(e) = write() {
                    let _ =
                        stopped.try_send(Reply::Fail(format!("the worker stopped reading ({e})")));
                    return;
                }
            }
        });
        let previews = launch.previews;
        std::thread::spawn(move || {
            let mut from = BufReader::new(stdout);
            let mut forward = None;
            loop {
                let reply = read_reply(&mut from).unwrap_or_else(Reply::Fail);
                if matches!(reply, Reply::Preview(_)) {
                    if matches!(previews, Previews::Ignore) {
                        continue;
                    }
                    // Only a worker that shows previews needs a timer.
                    if forward.is_none() {
                        match preview::timer(send.clone(), previews) {
                            Ok(feed) => forward = Some(feed),
                            Err(e) => {
                                let _ =
                                    send.send(Reply::Fail(format!("cannot show previews: {e}")));
                                return;
                            }
                        }
                    }
                }
                let last = matches!(reply, Reply::Fail(_));
                if forward.as_ref().unwrap_or(&send).send(reply).is_err() || last {
                    return;
                }
            }
        });
        Ok(Worker {
            child: Some(child),
            requests,
            replies,
            scratch,
            job: None,
            work_lock,
        })
    }

    /// Run one job: send the inputs and wait up to `patience` for the
    /// outputs.
    pub fn run(&mut self, inputs: &[Item], patience: Duration) -> Result<Vec<Item>, String> {
        self.begin(inputs, patience)?;
        loop {
            match self.hear(patience) {
                Heard::Done(outs) => return Ok(outs),
                Heard::Failed(reason) => return Err(reason),
                Heard::Progress(..) | Heard::Preview(_) | Heard::Nothing => {}
            }
        }
    }

    /// Start one job: send the inputs. Its time, `patience`, runs from now.
    /// What the worker answers is heard with [`Worker::hear`].
    pub fn begin(&mut self, inputs: &[Item], patience: Duration) -> Result<(), String> {
        // Whatever the worker said since its last answer was not asked for.
        match self.replies.try_recv() {
            Ok(Reply::Fail(reason)) => return Err(reason),
            Ok(_) => return Err("the worker spoke when no job was running".to_string()),
            Err(_) => {}
        }
        let now = Instant::now();
        let until = now
            .checked_add(patience)
            .ok_or("the worker's time limit is too large")?;
        self.requests
            .send(inputs.to_vec())
            .map_err(|_| "the worker stopped reading".to_string())?;
        self.job = Some(Run {
            outs: Vec::new(),
            until,
            patience,
        });
        Ok(())
    }

    /// Hear what the worker says about the job under way, waiting up to
    /// `wait` for something to happen (no longer than the job's time).
    /// Outputs are gathered until it is done; a job whose time is up has
    /// failed.
    pub fn hear(&mut self, wait: Duration) -> Heard {
        let Some(job) = &mut self.job else {
            return Heard::Nothing;
        };
        let now = Instant::now();
        let end = now + wait.min(job.until.saturating_duration_since(now));
        loop {
            let now = Instant::now();
            // Even a worker that always has another update ready must
            // finish within the time it was given.
            if now >= job.until {
                let seconds = job.patience.as_secs_f32();
                self.job = None;
                return Heard::Failed(format!("the worker did not finish in {seconds} s"));
            }
            let left = end.saturating_duration_since(now);
            let reply = match left.is_zero() {
                true => self.replies.try_recv().map_err(|e| match e {
                    std::sync::mpsc::TryRecvError::Empty => RecvTimeoutError::Timeout,
                    std::sync::mpsc::TryRecvError::Disconnected => RecvTimeoutError::Disconnected,
                }),
                false => self.replies.recv_timeout(left),
            };
            let heard = match reply {
                Ok(Reply::Progress(amount, word)) => Heard::Progress(amount, word),
                Ok(Reply::Preview(picture)) => Heard::Preview(picture),
                Ok(Reply::Out(item)) => {
                    job.outs.push(item);
                    continue;
                }
                Ok(Reply::Done) => Heard::Done(std::mem::take(&mut job.outs)),
                Ok(Reply::Fail(reason)) => Heard::Failed(reason),
                Err(RecvTimeoutError::Timeout) if end == job.until => continue,
                Err(RecvTimeoutError::Timeout) => Heard::Nothing,
                Err(RecvTimeoutError::Disconnected) => {
                    Heard::Failed("the worker stopped".to_string())
                }
            };
            if matches!(heard, Heard::Done(_) | Heard::Failed(_)) {
                self.job = None;
            }
            return heard;
        }
    }

    /// End the worker: it and the programs it started are asked to stop
    /// (SIGTERM to its process group), and killed when they have not after
    /// a grace of a few seconds. Nothing here waits: they are seen to on a
    /// thread of their own, which also removes the scratch folder.
    pub fn end(mut self) {
        self.let_go();
    }

    fn let_go(&mut self) {
        #[cfg_attr(unix, allow(unused_mut))]
        let Some(mut child) = self.child.take() else {
            return;
        };
        let scratch = std::mem::take(&mut self.scratch);
        // Elsewhere there are no groups to tell: the worker alone is killed.
        #[cfg(not(unix))]
        let _ = child.kill();
        #[cfg(unix)]
        let _ = rustix::process::kill_process_group(
            rustix::process::Pid::from_child(&child),
            rustix::process::Signal::TERM,
        );
        ENDING.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let ending = Ending {
            child,
            scratch,
            work_lock: self.work_lock.take(),
            until: Instant::now() + GRACE,
        };
        // Seen to by the thread that ends workers, so that the engine never
        // waits here.
        let sent = match ender() {
            Some(ender) => ender.send(ending).map_err(|e| e.0),
            None => Err(ending),
        };
        // Without that thread the worker is not given its grace: waiting
        // here would hold up the engine, so what is left of it is killed.
        if let Err(ending) = sent {
            ending.finish();
        }
    }
}

/// A worker that was told to stop, and when what is left of it is killed.
struct Ending {
    child: Child,
    scratch: PathBuf,
    /// Let go only once the group is killed and the worker reaped.
    work_lock: Option<std::fs::File>,
    until: Instant,
}

impl Ending {
    /// Whether the worker has ended. It is not reaped here, so its number
    /// cannot be given to another process, and so to another group, before
    /// its group is killed in [`Ending::finish`].
    fn over(&mut self) -> bool {
        #[cfg(unix)]
        {
            use rustix::process::{waitid, Pid, WaitId, WaitIdOptions};
            let ended = WaitIdOptions::EXITED | WaitIdOptions::NOWAIT | WaitIdOptions::NOHANG;
            !matches!(
                waitid(WaitId::Pid(Pid::from_child(&self.child)), ended),
                Ok(None)
            )
        }
        #[cfg(not(unix))]
        {
            !matches!(self.child.try_wait(), Ok(None))
        }
    }

    /// Kill whatever is left of the worker's group, the programs it started
    /// too, reap the worker and remove its scratch folder.
    fn finish(mut self) {
        #[cfg(unix)]
        let _ = rustix::process::kill_process_group(
            rustix::process::Pid::from_child(&self.child),
            rustix::process::Signal::KILL,
        );
        // Before it is reaped: its number is not anyone else's yet.
        crate::worker_group(self.child.id(), false);
        let _ = self.child.kill();
        let _ = self.child.wait();
        if !self.scratch.as_os_str().is_empty() {
            let _ = std::fs::remove_dir_all(&self.scratch);
        }
        drop(self.work_lock.take());
        ENDING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The one thread that sees to the workers that were ended: each is given
/// [`GRACE`] from when it was told to stop, and the thread waits for none
/// of them in turn, so two workers ended together are both killed after
/// their grace, not one after the other.
fn ender() -> Option<&'static std::sync::mpsc::Sender<Ending>> {
    static ENDER: std::sync::OnceLock<Option<std::sync::mpsc::Sender<Ending>>> =
        std::sync::OnceLock::new();
    ENDER
        .get_or_init(|| {
            let (send, asked) = channel::<Ending>();
            std::thread::Builder::new()
                .name("oj-worker-ender".to_string())
                .spawn(move || {
                    let mut ending: Vec<Ending> = Vec::new();
                    loop {
                        let next = match ending.is_empty() {
                            true => asked.recv().map_err(|_| RecvTimeoutError::Disconnected),
                            false => asked.recv_timeout(Duration::from_millis(10)),
                        };
                        match next {
                            Ok(one) => ending.push(one),
                            Err(RecvTimeoutError::Timeout) => {}
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                        let now = Instant::now();
                        let mut at = 0;
                        while at < ending.len() {
                            if ending[at].over() || now >= ending[at].until {
                                ending.swap_remove(at).finish();
                            } else {
                                at += 1;
                            }
                        }
                    }
                })
                .ok()
                .map(|_| send)
        })
        .as_ref()
}

/// How many ended workers are still being seen to.
static ENDING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Wait until every worker that was ended has stopped (at most the grace
/// they are given, and a little more), so that a command that ends does not
/// leave one running.
pub fn settle() {
    let until = Instant::now() + GRACE + Duration::from_secs(1);
    while ENDING.load(std::sync::atomic::Ordering::SeqCst) > 0 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
}

impl Drop for Worker {
    /// Ending a worker ends everything it started: its process group is told
    /// to stop, the worker has [`GRACE`] to end the programs it put in groups
    /// of their own (as `picture.codex` does with Codex), and then whatever
    /// is left of its group is killed. Nothing here waits for it.
    fn drop(&mut self) {
        self.let_go();
    }
}

/// Whether `word` may stand beside a `progress` line: letters only, at most
/// [`PROGRESS_WORD`] of them.
pub fn is_progress_word(word: &str) -> bool {
    (1..=PROGRESS_WORD).contains(&word.chars().count()) && word.chars().all(char::is_alphabetic)
}

/// Read one line of the worker's answer, with the bytes that follow an
/// `out` or `preview` line. Anything unexpected ends the conversation.
fn read_reply(from: &mut impl BufRead) -> Result<Reply, String> {
    let mut line = String::new();
    match from.by_ref().take(LINE as u64).read_line(&mut line) {
        Ok(0) => return Err("the worker stopped before it answered".to_string()),
        Ok(_) if !line.ends_with('\n') && line.len() >= LINE => {
            return Err(format!("the worker sent a line longer than {LINE} bytes"))
        }
        Ok(_) => {}
        Err(e) => return Err(format!("the worker's answer could not be read ({e})")),
    }
    // The helper that confines the worker could not start its program.
    let refused = format!("{}\t", crate::confine::WORKER_REFUSED);
    if let Some(why) = line.strip_prefix(&refused) {
        return Ok(Reply::Fail(why.trim().to_string()));
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    match words.as_slice() {
        ["progress", amount] if amount.parse::<f32>().is_ok_and(f32::is_finite) => Ok(
            Reply::Progress(amount.parse::<f32>().unwrap_or(0.0).clamp(0.0, 1.0), None),
        ),
        ["progress", amount, word]
            if amount.parse::<f32>().is_ok_and(f32::is_finite) && is_progress_word(word) =>
        {
            Ok(Reply::Progress(
                amount.parse::<f32>().unwrap_or(0.0).clamp(0.0, 1.0),
                Some(word.to_string()),
            ))
        }
        ["progress", ..] => Err(format!(
            "the worker sent '{}': a progress line is a number from 0 to 1 and at most one word of letters only, at most {PROGRESS_WORD} of them",
            line.trim()
        )),
        ["preview", rest @ ..] => preview::read(from, rest).map(Reply::Preview),
        ["done"] => Ok(Reply::Done),
        ["fail", ..] => {
            let reason = line.trim().strip_prefix("fail").unwrap_or("").trim();
            Err(format!("the worker failed: {reason}"))
        }
        ["out", port, ty, length] => {
            let length: usize = length
                .parse()
                .ok()
                .filter(|length| *length <= crate::sandbox::MAX_BLOB)
                .ok_or_else(|| format!("the worker sent an output of '{length}' bytes"))?;
            let mut bytes = vec![0; length + 1];
            from.read_exact(&mut bytes)
                .map_err(|_| "the worker stopped in the middle of an output".to_string())?;
            if bytes.pop() != Some(b'\n') {
                return Err(format!(
                    "the worker's output '{port}' is longer than it said"
                ));
            }
            Ok(Reply::Out(Item {
                port: port.to_string(),
                ty: ty.to_string(),
                // Made shared here, on the thread that reads the worker.
                bytes: oj_core::Blob::from(bytes),
            }))
        }
        _ => Err(format!(
            "the worker sent a line that is not part of the conversation: '{}'",
            line.trim()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_six_hour_job_still_takes_replies_after_ten_minutes() {
        let (requests, _reader) = channel();
        let (writer, replies) = sync_channel(1);
        let mut worker = Worker {
            child: None,
            requests,
            replies,
            scratch: PathBuf::new(),
            job: None,
            work_lock: None,
        };
        let before = Instant::now();
        let six_hours = Duration::from_secs(21_600);
        worker.begin(&[], six_hours).unwrap();
        let job = worker.job.as_mut().unwrap();
        assert!(job.until >= before + six_hours);
        // Move the actual deadline nearer, as if 601 seconds had passed.
        job.until -= Duration::from_secs(601);
        assert!(matches!(worker.hear(Duration::ZERO), Heard::Nothing));
        writer.send(Reply::Done).unwrap();
        assert!(matches!(worker.hear(Duration::ZERO), Heard::Done(_)));
    }

    #[test]
    fn a_preview_is_one_complete_nonempty_rgba_picture() {
        let frame = |width: u32, height: u32, format: u32, pixels: usize| {
            let mut msg = format!("preview picture {}\n", 16 + pixels * 4).into_bytes();
            msg.extend(
                [width, height, format, 0]
                    .into_iter()
                    .flat_map(u32::to_le_bytes),
            );
            msg.extend([1, 2, 3, 255].repeat(pixels));
            msg.push(b'\n');
            msg
        };
        let read = |msg: Vec<u8>| read_reply(&mut std::io::Cursor::new(msg));
        assert!(matches!(
            read(frame(1, 1024, 1, 1024)),
            Ok(Reply::Preview(_))
        ));
        let mut short = frame(1, 1, 1, 1);
        short.pop();
        let mut extra = frame(1, 1, 1, 1);
        extra.insert(extra.len() - 1, 0);
        for wrong in [
            b"preview\n".to_vec(),
            b"preview text 4\ntext\n".to_vec(),
            b"preview picture 20 more\n".to_vec(),
            b"preview picture nope\n".to_vec(),
            b"preview picture 4194321\n".to_vec(),
            b"preview picture 20\nx".to_vec(),
            frame(1, 1025, 1, 1025),
            frame(1, 0, 1, 0),
            frame(1, 1, 2, 1),
            frame(2, 1, 1, 1),
            short,
            extra,
        ] {
            let Err(why) = read(wrong) else {
                panic!("accepted a malformed preview")
            };
            assert!(why.contains("preview") && why.contains("1024"), "{why}");
        }
    }

    #[test]
    fn a_program_is_read_from_the_folder_it_was_installed_in() {
        let home = Path::new("/home/a");
        let folder = |file: &str| install_folder(Path::new(file), Some(home));
        // A Node package loads its parts from beside it.
        assert_eq!(
            folder("/home/a/.bun/install/global/node_modules/@openai/codex/bin/codex.js"),
            Path::new("/home/a/.bun/install/global/node_modules")
        );
        assert_eq!(
            folder("/p/global/5/node_modules/.pnpm/x@1/node_modules/@openai/codex/bin/codex.js"),
            Path::new("/p/global/5/node_modules")
        );
        // A program in a bin folder reads what lies beside it.
        assert_eq!(folder("/usr/local/bin/codex"), Path::new("/usr/local"));
        assert_eq!(
            folder("/opt/homebrew/bin/codex"),
            Path::new("/opt/homebrew")
        );
        assert_eq!(folder("/opt/codex/codex"), Path::new("/opt/codex"));
        // Never the root: a bin folder right under it alone, and a program
        // right in it is its one file.
        assert_eq!(folder("/bin/codex"), Path::new("/bin"));
        assert_eq!(folder("/codex"), Path::new("/codex"));
        // Never the home folder, nor a folder that holds it.
        assert_eq!(folder("/home/a/bin/codex"), Path::new("/home/a/bin"));
        assert_eq!(folder("/home/a/codex"), Path::new("/home/a/codex"));
        assert_eq!(folder("/home/codex"), Path::new("/home/codex"));
        assert_eq!(folder("/home/bin/codex"), Path::new("/home/bin"));
        // Nor what lies beside a bin folder inside it: `~/.cargo` holds a
        // sign-in, `~/.local` the person's data.
        for inside in [".cargo/bin", ".local/bin"] {
            let file = home.join(inside).join("codex");
            assert_eq!(install_folder(&file, Some(home)), home.join(inside));
        }
        // Without a home folder, only the root is held back.
        assert_eq!(
            install_folder(Path::new("/home/a/bin/codex"), None),
            Path::new("/home/a")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_home_folder_is_compared_as_the_folder_it_is() {
        // A program's file has its links followed, so the home folder is
        // too: `HOME=/tmp/link` to `/tmp/real` holds back `/tmp/real`.
        let scratch = std::env::temp_dir().join(format!("oj-home-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        let real = scratch.join("real");
        std::fs::create_dir_all(real.join(".local/bin")).unwrap();
        std::fs::create_dir_all(real.join("bin")).unwrap();
        let link = scratch.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let home = home_folder(Some(link.clone().into_os_string())).unwrap();
        let real = std::fs::canonicalize(&real).unwrap();
        assert_eq!(home, real);
        let folder = |file: &str| install_folder(&real.join(file), Some(&home));
        assert_eq!(folder(".local/bin/codex"), real.join(".local/bin"));
        assert_eq!(folder("bin/codex"), real.join("bin"));
        assert_eq!(folder("codex"), real.join("codex"));
        // Taken as it was written, the link would let these through.
        assert_eq!(
            install_folder(&real.join(".local/bin/codex"), Some(&link)),
            real.join(".local")
        );
        assert_eq!(install_folder(&real.join("codex"), Some(&link)), real);
        // A HOME that names nothing is taken as written; an empty one is none.
        assert_eq!(
            home_folder(Some("/no/such/home".into())),
            Some(PathBuf::from("/no/such/home"))
        );
        assert_eq!(home_folder(Some("".into())), None);
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_home_that_is_empty_or_not_absolute_is_no_home() {
        let absolute = std::env::temp_dir();
        let some = |v: &str| Some(std::ffi::OsString::from(v));
        let given = Some(absolute.clone().into_os_string());
        assert_eq!(person_home(given.clone(), None), Some(absolute.clone()));
        // Windows has no HOME: USERPROFILE is the person's folder there.
        assert_eq!(person_home(None, given.clone()), Some(absolute.clone()));
        assert_eq!(person_home(some(""), given.clone()), Some(absolute));
        // Never a folder taken from where the kind runs.
        assert_eq!(person_home(None, None), None);
        assert_eq!(person_home(some(""), some("")), None);
        assert_eq!(person_home(None, some("")), None);
        assert_eq!(person_home(some("home/a"), None), None);
        assert_eq!(person_home(None, some("a")), None);
        assert_eq!(person_home(some("."), given), None);
    }

    #[test]
    fn needs_files_names_a_folder_or_a_file() {
        let needs = |detail: &str| Allowed::from_needs(&[("files".into(), detail.into())]);
        let file = needs("read /etc/hostname").unwrap();
        assert_eq!(file.read, [PathBuf::from("/etc/hostname")]);
        let wrong = needs("read .gemini/token").unwrap_err();
        assert_eq!(
            wrong,
            "'needs files' names a folder or a file from the root or from ~/, found '.gemini/token'"
        );
        let unknown = Allowed::from_needs(&[("file".into(), "read /x".into())]).unwrap_err();
        assert!(
            unknown.contains("needs files read|write <folder or file>"),
            "{unknown}"
        );
    }

    #[test]
    fn a_progress_line_may_carry_one_word() {
        let read = |line: &str| read_reply(&mut std::io::Cursor::new(line.as_bytes()));
        // An old worker's line still reads.
        assert!(matches!(read("progress 0.5\n"), Ok(Reply::Progress(a, None)) if a == 0.5));
        assert!(matches!(
            read("progress 0.25 making\n"),
            Ok(Reply::Progress(a, Some(w))) if a == 0.25 && w == "making"
        ));
        // Held to 0 to 1.
        assert!(matches!(read("progress 7 fetching\n"), Ok(Reply::Progress(a, _)) if a == 1.0));
        for wrong in [
            "progress 0.5 two words\n",
            "progress 0.5 step2\n",
            "progress 0.5 abcdefghijklmnopq\n",
            "progress 0.5 with-dash\n",
            "progress NaN\n",
            "progress soon\n",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
        assert!(is_progress_word("abcdefghijklmnop") && !is_progress_word(""));
        // The helper's own refusal is said as it is.
        let refused = format!(
            "{}\tcannot run nosuch: not found\n",
            crate::confine::WORKER_REFUSED
        );
        assert!(
            matches!(read(&refused), Ok(Reply::Fail(why)) if why == "cannot run nosuch: not found")
        );
    }

    #[test]
    fn a_program_is_named_as_it_is_on_the_path() {
        let needs = |detail: &str| Allowed::from_needs(&[("program".into(), detail.into())]);
        assert_eq!(needs("codex").unwrap().programs, ["codex"]);
        for wrong in ["", "../codex", "/usr/bin/codex", "codex node", "-x", ".."] {
            assert!(needs(wrong).is_err(), "{wrong}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_stale_folder_under_the_old_name_does_not_stop_a_worker_starting() {
        // The old name was the process id and a count, so an earlier engine
        // that had the same process id left a folder this one would take,
        // with a link that points nowhere now: `cannot link …: File exists`.
        let temp = std::env::temp_dir();
        let stale: Vec<PathBuf> = (0..4)
            .map(|n| temp.join(format!("oj-worker-{}-{n}", std::process::id())))
            .filter(|old| !old.exists())
            .collect();
        for old in &stale {
            std::fs::create_dir_all(old.join("programs")).unwrap();
            std::os::unix::fs::symlink("/no/such/sh", old.join("programs/sh")).unwrap();
        }
        let allowed = Allowed {
            programs: vec!["sh".into()],
            ..Allowed::default()
        };
        let worker = Worker::start(
            None,
            &temp,
            &["sh".into(), "-c".into(), "cat".into()],
            &allowed,
        );
        let started = worker
            .as_ref()
            .map(|w| w.scratch.clone())
            .map_err(String::clone);
        if let Ok(worker) = worker {
            worker.end();
        }
        for old in &stale {
            let _ = std::fs::remove_dir_all(old);
        }
        let scratch = started.unwrap();
        assert!(!stale.contains(&scratch), "{}", scratch.display());
    }

    #[cfg(unix)]
    #[test]
    fn a_scratch_folder_is_new_and_its_own_and_a_taken_name_is_passed_over() {
        use std::os::unix::fs::PermissionsExt;
        let temp = std::env::temp_dir().join(format!("oj-scratch-test-{}", scratch_name()));
        std::fs::create_dir_all(temp.join("taken/programs")).unwrap();
        let mut names = ["taken", "taken", "fresh"].into_iter().map(String::from);
        let scratch = create_scratch(&temp, || names.next().unwrap()).unwrap();
        assert_eq!(scratch, temp.join("fresh"));
        let mode = std::fs::metadata(&scratch).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        // What was there under the taken name is left as it was.
        assert!(temp.join("taken/programs").is_dir());
        // Every name taken: refused, nothing used.
        let full = create_scratch(&temp, || "taken".into()).unwrap_err();
        assert!(full.contains("are taken"), "{full}");
        // Names are not repeated, nor guessable from the process id alone.
        let (a, b) = (scratch_name(), scratch_name());
        assert_ne!(a, b);
        assert!(a.starts_with(&format!("oj-worker-{}-", std::process::id())));
        assert_eq!(a.rsplit('-').next().unwrap().len(), 16);
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[cfg(unix)]
    #[test]
    fn only_an_old_folder_of_a_process_that_is_gone_is_swept() {
        let temp = std::env::temp_dir().join(format!("oj-sweep-test-{}", scratch_name()));
        let mut child = Command::new("true").spawn().unwrap();
        let dead = child.id();
        child.wait().unwrap();
        let alive = std::process::id();
        let make = |name: String, old: bool| {
            let dir = temp.join(name);
            std::fs::create_dir_all(dir.join("programs")).unwrap();
            if old {
                let at = std::time::SystemTime::now() - STALE_AFTER - Duration::from_secs(60);
                std::fs::File::open(&dir).unwrap().set_modified(at).unwrap();
            }
            dir
        };
        let swept = make(format!("oj-worker-{dead}-0"), true);
        let swept_new_name = make(format!("oj-worker-{dead}-00ff00ff00ff00ff"), true);
        let recent = make(format!("oj-worker-{dead}-1"), false);
        let mine = make(format!("oj-worker-{alive}-0"), true);
        let other = make("oj-workers-1-0".into(), true);
        let mut found = stale_scratch(&temp, std::time::SystemTime::now());
        found.sort();
        let mut want = vec![swept, swept_new_name];
        want.sort();
        assert_eq!(found, want);
        for kept in [recent, mine, other] {
            assert!(kept.is_dir());
        }
        let _ = std::fs::remove_dir_all(&temp);
    }
}
