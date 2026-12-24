//! One `oj serve` process: started, waited for until it is ready, asked to stop.
//!
//! The engine publishes its WebSocket door the way it does for any page: once
//! it prints `serving <patch> at ...`, the file `<patch>.ws` holds
//! `ws://127.0.0.1:<port> <word>`, readable by its owner alone. The app reads
//! that file and hands the address and word to its own webview over IPC; the
//! word never goes into a URL.
//!
//! The engine ends with the app. It is stopped politely on exit (a `stop`
//! through its meeting point, so it tidies its files up) and killed when it
//! does not go. On Windows the process is put in a kill-on-close job.
//!
//! On Linux an app that crashes does not end the sound: the engine it started
//! plays on alone, and the app takes it over when it is opened again
//! ([`super::keeper`]). An engine nobody comes back for ends by itself. Until
//! the engine serves, the kernel kills it when the app dies
//! (`PR_SET_PDEATHSIG`).

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// How many of the engine's last error lines are kept to explain a failure.
const KEPT_LINES: usize = 40;

/// What it takes to start an engine.
#[derive(Debug, Clone)]
pub struct EngineSpec {
    /// The `oj` program.
    pub oj: PathBuf,
    /// The patch it serves.
    pub patch: PathBuf,
    /// The address of the WebSocket door: always one of this computer's.
    pub ws: String,
    /// More arguments after `serve <patch> --ws <address>`: `--play`, or
    /// `--device <name>`.
    pub args: Vec<OsString>,
    /// Variables added to the engine's environment (`OJ_HOME`, `OJ_PLUGHOST`).
    pub env: Vec<(OsString, OsString)>,
    /// How long the engine may take to say it is serving. The first start
    /// compiles the patch's kinds, which takes a while.
    pub ready_within: Duration,
    /// The file of the sound choice the app remembers, read at every start
    /// so that an engine started again plays where the person chose last
    /// ([`super::audio`]).
    pub audio: Option<PathBuf>,
}

/// Where a page reaches the engine and the word it says in its greeting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Door {
    /// `ws://127.0.0.1:<port>`.
    pub url: String,
    /// The secret word of this start of the engine.
    pub word: String,
}

/// Read a door from the text of a `<patch>.ws` file. Only an address of this
/// computer is taken.
pub fn parse_door(text: &str) -> Result<Door, String> {
    let mut parts = text.split_whitespace();
    let (Some(url), Some(word), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(format!(
            "the engine's door file is not `<address> <word>`: {text:?}"
        ));
    };
    let host = url
        .strip_prefix("ws://")
        .ok_or_else(|| format!("the engine's door is not a ws:// address: {url}"))?;
    let address: std::net::SocketAddr = host
        .parse()
        .map_err(|_| format!("the engine's door is not an address and port: {url}"))?;
    if !address.ip().is_loopback() {
        return Err(format!("the engine's door is not on this computer: {url}"));
    }
    if !word.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("the engine's word is not plain letters and digits".into());
    }
    Ok(Door {
        url: url.to_string(),
        word: word.to_string(),
    })
}

/// The file beside a patch with a suffix added (`song.oj.ws`, `song.oj.sock`).
pub fn beside(patch: &Path, suffix: &str) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// A running engine. Dropping it kills the process.
pub struct Engine {
    /// The process, when this app started it: one it took over is another's.
    child: Option<Child>,
    /// The conversation that keeps the engine this app's.
    #[cfg(target_os = "linux")]
    keeper: Option<super::keeper::Keeper>,
    /// Where pages reach it.
    pub door: Door,
    /// The patch it serves.
    pub patch: PathBuf,
    went_on: WentOn,
    lines: Arc<Mutex<VecDeque<String>>>,
    #[cfg(windows)]
    _job: Option<super::job::JobObject>,
}

impl Engine {
    /// Start `oj serve` and wait until it serves, or until `cancel` says to
    /// stop waiting (the app is closing, or another patch or a restart was
    /// asked for). A start that fails says why, with the engine's own last lines.
    pub fn start(spec: &EngineSpec, cancel: &dyn Fn() -> bool) -> Result<Engine, String> {
        // The engine works in the patch's folder; the app reads the files
        // beside the patch from its own. Absolute paths name the same files
        // for both, and the same program whatever the working folder.
        let absolute = |path: &Path| {
            std::path::absolute(path).map_err(|e| format!("cannot resolve {}: {e}", path.display()))
        };
        let spec = &EngineSpec {
            oj: absolute(&spec.oj)?,
            patch: absolute(&spec.patch)?,
            ..spec.clone()
        };
        let went_on = WentOn::default();
        #[cfg(target_os = "linux")]
        if let Some((keeper, door)) = super::keeper::Keeper::come_back(spec, &went_on) {
            tracing::info!(target: "core", "the engine of an app that is gone plays on: taken over");
            return Ok(Engine {
                child: None,
                keeper: Some(keeper),
                door,
                patch: spec.patch.clone(),
                went_on,
                lines: Arc::default(),
            });
        }
        let mut command = Command::new(&spec.oj);
        command
            .arg("serve")
            .arg(&spec.patch)
            .arg("--ws")
            .arg(&spec.ws)
            .args(&spec.args)
            .args(
                spec.audio
                    .as_deref()
                    .map(|file| super::audio::remembered(file).args())
                    .unwrap_or_default(),
            )
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = spec.patch.parent().filter(|d| d.is_dir()) {
            command.current_dir(dir);
        }
        die_with_parent(&mut command);
        #[cfg(target_os = "linux")]
        if let Some(app) = super::keeper::app_program() {
            command.env("OJ_APP", app);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("cannot start {}: {e}", spec.oj.display()))?;
        #[cfg(target_os = "linux")]
        super::scope::own(child.id());
        #[cfg(windows)]
        let job = super::job::JobObject::create_kill_on_close().filter(|job| job.assign(&child));

        let lines = Arc::new(Mutex::new(VecDeque::new()));
        let (ready_tx, ready_rx) = mpsc::channel();
        if let Some(out) = child.stdout.take() {
            follow(out, lines.clone(), Some(ready_tx), false);
        }
        if let Some(err) = child.stderr.take() {
            follow(err, lines.clone(), None, true);
        }
        let mut engine = Engine {
            child: Some(child),
            #[cfg(target_os = "linux")]
            keeper: None,
            door: Door {
                url: String::new(),
                word: String::new(),
            },
            patch: spec.patch.clone(),
            went_on,
            lines,
            #[cfg(windows)]
            _job: job,
        };

        let deadline = Instant::now() + spec.ready_within;
        loop {
            if cancel() {
                engine.kill();
                return Err("the start was called off".into());
            }
            match ready_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(()) => break,
                Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {}
            }
            if let Some(how) = engine.exited() {
                return Err(format!(
                    "the engine stopped before it served ({how}){}",
                    engine.last_words()
                ));
            }
            if Instant::now() >= deadline {
                engine.kill();
                return Err(format!(
                    "the engine did not serve within {} s{}",
                    spec.ready_within.as_secs(),
                    engine.last_words()
                ));
            }
        }
        let door_file = beside(&spec.patch, ".ws");
        let text = std::fs::read_to_string(&door_file)
            .map_err(|e| format!("cannot read {}: {e}", door_file.display()));
        match text.and_then(|t| parse_door(&t)) {
            Ok(door) => {
                engine.door = door;
                engine.stay_in_touch(false);
                Ok(engine)
            }
            Err(e) => {
                engine.kill();
                Err(e)
            }
        }
    }

    /// Hold a conversation with the engine: it says there which patch it goes
    /// on to, and on Linux it is what keeps it this app's, `again` where it
    /// was before.
    fn stay_in_touch(&mut self, again: bool) {
        #[cfg(target_os = "linux")]
        match super::keeper::Keeper::keep(&self.patch, again, &self.went_on) {
            Ok(keeper) => {
                self.keeper = Some(keeper);
                return;
            }
            // It ends with the app, then, as the kernel sees to.
            Err(e) => {
                tracing::warn!(target: "core", "the engine will not outlive a crash of the app: {e}");
            }
        }
        let _ = again;
        // It may have gone on again before this conversation began: asked once.
        let talk = talk(&self.patch, None).and_then(|mut talk| {
            let asked = writeln!(talk.write, "next");
            asked.map(|()| talk).map_err(|e| e.to_string())
        });
        match talk {
            Ok(talk) => {
                let went_on = self.went_on.clone();
                let _ = std::thread::Builder::new()
                    .name("oj-hears".into())
                    .spawn(move || {
                        // The conversation lasts as long as both its ends.
                        let _write = talk.write;
                        hear(BufReader::new(talk.read), &went_on);
                    });
            }
            Err(e) => {
                tracing::warn!(target: "core", "the engine's next patch would not be followed: {e}");
            }
        }
    }

    /// The patch the engine went on to since this was asked last. The engine
    /// is that patch's from then on, at its door. While the door cannot be
    /// read there is none yet: nobody is sent to the door before.
    pub fn went_on(&mut self) -> Option<PathBuf> {
        let heard = self.went_on.lock().unwrap_or_else(|p| p.into_inner());
        let patch = heard.clone()?;
        drop(heard);
        let door = std::fs::read_to_string(beside(&patch, ".ws"))
            .map_err(|e| e.to_string())
            .and_then(|text| parse_door(&text));
        match door {
            Ok(door) => self.door = door,
            Err(e) => {
                tracing::debug!(target: "core", "the door of the next patch cannot be read yet: {e}");
                return None;
            }
        }
        // One it went on to meanwhile is followed the next time.
        let mut went_on = self.went_on.lock().unwrap_or_else(|p| p.into_inner());
        went_on.take_if(|heard| *heard == patch);
        drop(went_on);
        self.patch.clone_from(&patch);
        self.stay_in_touch(true);
        Some(patch)
    }

    /// The patch it plays, or played last: also one that was not followed yet.
    /// It only looks at what was heard, so it never waits.
    pub fn plays(&mut self) -> &Path {
        let mut went_on = self.went_on.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(patch) = went_on.take() {
            self.patch = patch;
        }
        &self.patch
    }

    /// The engine's process id.
    pub fn pid(&self) -> u32 {
        #[cfg(target_os = "linux")]
        if let (None, Some(keeper)) = (&self.child, &self.keeper) {
            return keeper.pid;
        }
        self.child.as_ref().map_or(0, Child::id)
    }

    /// How the process ended, once it has.
    pub fn exited(&mut self) -> Option<String> {
        let Some(child) = &mut self.child else {
            #[cfg(target_os = "linux")]
            if self.keeper.as_ref().is_some_and(|keeper| !keeper.ended()) {
                return None;
            }
            return Some("exited".into());
        };
        match child.try_wait() {
            Ok(Some(status)) => Some(describe(status)),
            Ok(None) => None,
            Err(e) => Some(format!("cannot watch it: {e}")),
        }
    }

    /// The engine's last lines, for a reason a person reads: empty, or
    /// `: <line> / <line>`.
    pub fn last_words(&self) -> String {
        // Lines still on their way through the pipe come in a moment later:
        // the threads that read them let go of the lines at its end.
        let until = Instant::now() + Duration::from_millis(100);
        while Arc::strong_count(&self.lines) > 1 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(1));
        }
        let lines = self.lines.lock().unwrap_or_else(|p| p.into_inner());
        let said: Vec<&str> = lines.iter().rev().take(3).map(String::as_str).collect();
        if said.is_empty() {
            String::new()
        } else {
            format!(
                ": {}",
                said.into_iter().rev().collect::<Vec<_>>().join(" / ")
            )
        }
    }

    /// Ask the engine to stop through its meeting point, as `oj tell <patch>
    /// stop` does, so it removes its files; kill it when it has not gone
    /// within `patience`. Says how it ended. What it played is asked of
    /// [`Engine::plays`] after it.
    pub fn stop(&mut self, patience: Duration) -> String {
        let deadline = Instant::now() + patience;
        let mut told: Option<PathBuf> = None;
        loop {
            if let Some(how) = self.exited() {
                return how;
            }
            if Instant::now() >= deadline {
                break;
            }
            // The word that it went on to another patch may come only now:
            // the one before was asked then, which ends only what rings out.
            let patch = self.plays().to_path_buf();
            if told.as_ref() != Some(&patch) {
                told = Some(patch.clone());
                // Said on a thread of its own: reading the meeting point or
                // connecting to it can block (a FIFO, a hung network folder, a
                // full backlog), and the engine is killed at the deadline
                // whatever happens to the asking.
                let _ = std::thread::Builder::new()
                    .name("oj-stop".into())
                    .spawn(move || {
                        if let Err(e) = say_stop(&patch) {
                            tracing::warn!(target: "core", "could not ask the engine to stop: {e}");
                        }
                    });
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        self.kill();
        "killed: it did not stop when asked".into()
    }

    fn kill(&mut self) {
        match &mut self.child {
            Some(child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            None =>
            {
                #[cfg(target_os = "linux")]
                if let Some(keeper) = &self.keeper {
                    keeper.kill();
                }
            }
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        if self.exited().is_none() {
            self.kill();
        }
    }
}

fn describe(status: std::process::ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return format!("ended by signal {signal}");
        }
    }
    match status.code() {
        Some(0) => "exited".into(),
        Some(code) => format!("exit code {code}"),
        None => "ended".into(),
    }
}

/// Read an engine's output a line at a time on a thread of its own: logged,
/// the last error lines kept, and the first `serving ` line of standard output signalled.
fn follow(
    stream: impl Read + Send + 'static,
    lines: Arc<Mutex<VecDeque<String>>>,
    ready: Option<mpsc::Sender<()>>,
    errors: bool,
) {
    std::thread::spawn(move || {
        let mut ready = ready;
        for line in BufReader::new(stream).lines() {
            let Ok(line) = line else { break };
            if errors {
                tracing::warn!(target: "core", "oj: {line}");
            } else {
                tracing::info!(target: "core", "oj: {line}");
            }
            if line.starts_with("serving ") {
                if let Some(tx) = ready.take() {
                    let _ = tx.send(());
                }
            }
            // Only what it says on standard error explains a failure.
            if !errors {
                continue;
            }
            let mut kept = lines.lock().unwrap_or_else(|p| p.into_inner());
            if kept.len() == KEPT_LINES {
                kept.pop_front();
            }
            kept.push_back(line);
        }
    });
}

/// A conversation with the engine serving a patch, greeted.
struct Talk {
    read: Box<dyn Read + Send>,
    write: Box<dyn Write + Send>,
}

/// Reach the engine serving `patch` through its meeting point `<patch>.sock`:
/// a socket file, or (`--tcp`, and on Windows) a file with a TCP address and
/// the word to greet with. What it says is waited for as long as `patience`.
fn talk(patch: &Path, patience: Option<Duration>) -> Result<Talk, String> {
    let at = beside(patch, ".sock");
    let mut word = String::new();
    let said = |e: std::io::Error| e.to_string();
    let mut talk = match std::fs::read_to_string(&at) {
        Ok(text) if !text.trim().is_empty() => {
            let mut parts = text.split_whitespace();
            let address = parts.next().unwrap_or_default();
            word = parts.next().unwrap_or_default().to_string();
            let address: std::net::SocketAddr = address
                .parse()
                .map_err(|_| format!("{} holds no address", at.display()))?;
            if !address.ip().is_loopback() {
                return Err(format!("{} names another computer", at.display()));
            }
            let stream = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(1))
                .map_err(said)?;
            stream.set_read_timeout(patience).map_err(said)?;
            Talk {
                read: Box::new(stream.try_clone().map_err(said)?),
                write: Box::new(stream),
            }
        }
        _ => {
            #[cfg(unix)]
            {
                let stream = std::os::unix::net::UnixStream::connect(&at).map_err(said)?;
                stream.set_read_timeout(patience).map_err(said)?;
                Talk {
                    read: Box::new(stream.try_clone().map_err(said)?),
                    write: Box::new(stream),
                }
            }
            #[cfg(not(unix))]
            return Err(format!("{} is not there", at.display()));
        }
    };
    writeln!(talk.write, "hello oj 1 {word}").map_err(said)?;
    Ok(talk)
}

/// Say `stop` to the engine serving `patch`.
pub(super) fn say_stop(patch: &Path) -> Result<(), String> {
    let mut talk = talk(patch, Some(Duration::from_secs(1)))?;
    let mut greeting = [0u8; 16];
    let _ = talk.read.read(&mut greeting);
    writeln!(talk.write, "stop").map_err(|e| e.to_string())?;
    talk.write.flush().map_err(|e| e.to_string())
}

/// The patch the engine went on to, once it said so and until it is asked.
pub(super) type WentOn = Arc<Mutex<Option<PathBuf>>>;

/// Read all an engine tells its clients, to the end of the conversation, and
/// note the patch it goes on to: it changes from one song of a set to the next
/// by itself (`next go`), at the word of a page or of a pedal.
pub(super) fn hear(said: impl BufRead, went_on: &WentOn) {
    for line in said.split(b'\n') {
        let Ok(line) = line else { return };
        if let Some(patch) = next_on(&String::from_utf8_lossy(&line)) {
            *went_on.lock().unwrap_or_else(|p| p.into_inner()) = Some(patch);
        }
    }
}

/// The patch of a line `next on "<patch>" <door>`.
fn next_on(line: &str) -> Option<PathBuf> {
    let mut chars = line.strip_prefix("next on \"")?.chars();
    let mut patch = String::new();
    loop {
        match chars.next()? {
            '"' => return Some(PathBuf::from(patch)),
            '\\' => patch.push(match chars.next()? {
                'n' => '\n',
                other => other,
            }),
            other => patch.push(other),
        }
    }
}

/// On Linux, have the kernel kill the engine when the thread that started it
/// ends, and refuse to start one whose parent is already gone. The supervisor's
/// thread lives as long as the app does, so this is the app dying. The engine
/// lets go of this once the app keeps it ([`super::keeper`]).
#[cfg(target_os = "linux")]
pub(super) fn die_with_parent(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: getpid is async-signal-safe and called before the fork.
    let parent = unsafe { libc::getpid() };
    // SAFETY: the closure runs in the child between fork and exec and calls
    // only prctl and getppid, which are async-signal-safe; it allocates
    // nothing except on the error path, which returns at once.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::getppid() != parent {
                return Err(std::io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn die_with_parent(_command: &mut Command) {}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// The `oj` the tests run: built in the repo's `core/` (`cd core && cargo
    /// build -p oj`). Tests that need it say so and pass without it, so the
    /// shell's test job does not have to build the core.
    pub(crate) fn real_oj() -> Option<PathBuf> {
        let found = super::super::locate::find_core(&super::super::locate::Places {
            env_oj: std::env::var_os("OPENJAMMER_OJ").map(PathBuf::from),
            dev_core: super::super::locate::dev_core(),
            ..Default::default()
        });
        match found {
            Ok(files) => Some(files.oj),
            Err(e) => {
                eprintln!("skipped: {e}");
                None
            }
        }
    }

    #[test]
    fn the_patch_the_engine_goes_on_to_is_heard_among_all_it_says() {
        let said = concat!(
            "op set a.b 1\n",
            "next ready \"/set/two.oj\"\n",
            "next on \"/set/the \\\"last\\\" \\\\ one.oj\" /set/one.oj.sock\n",
            "next on \"unended\n",
        );
        let went_on = WentOn::default();
        hear(said.as_bytes(), &went_on);
        let heard = went_on.lock().unwrap().take();
        assert_eq!(heard, Some(PathBuf::from("/set/the \"last\" \\ one.oj")));
    }

    /// A shell script to stand in for the engine, ready to be started.
    ///
    /// Tests run on threads of one process, so another test's `fork` can hold
    /// this file open for writing for a moment after it is written, and a
    /// start in that moment fails with "Text file busy". Wait that out here,
    /// so that no test sees it as a failed start.
    #[cfg(unix)]
    pub(crate) fn script(dir: &std::path::Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        let text = format!("#!/bin/sh\n[ \"$1\" = --probe ] && exit 0\n{body}");
        std::fs::write(&path, text).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            match std::process::Command::new(&path).arg("--probe").status() {
                Ok(_) => return path,
                Err(e) if e.raw_os_error() == Some(26) && Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => panic!("cannot start {}: {e}", path.display()),
            }
        }
    }

    pub(crate) fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oj-tauri-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    pub(crate) fn spec(oj: PathBuf, patch: PathBuf) -> EngineSpec {
        EngineSpec {
            oj,
            patch,
            ws: "127.0.0.1:0".into(),
            // No sound card here: the null device takes sound at a card's
            // pace and plays nothing, which is what `--play` does elsewhere.
            args: vec!["--device".into(), "null".into()],
            env: Vec::new(),
            ready_within: Duration::from_secs(120),
            audio: None,
        }
    }

    /// Whether a process is still there. Unix only: the tests that look are
    /// gated to it (CI runs this crate's tests on Linux; Windows only builds).
    #[cfg(target_os = "linux")]
    pub(crate) fn alive(pid: u32) -> bool {
        // A zombie still has a /proc entry; its state says it is dead.
        match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            Ok(stat) => !stat
                .rsplit(')')
                .next()
                .is_some_and(|rest| rest.trim_start().starts_with('Z')),
            Err(_) => false,
        }
    }

    #[cfg(all(unix, not(target_os = "linux")))]
    pub(crate) fn alive(pid: u32) -> bool {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    #[test]
    fn a_door_is_an_address_of_this_computer_and_a_word() {
        assert_eq!(
            parse_door("ws://127.0.0.1:41234 abc123\n").unwrap(),
            Door {
                url: "ws://127.0.0.1:41234".into(),
                word: "abc123".into()
            }
        );
        assert!(parse_door("ws://[::1]:41234 abc").is_ok());
        assert!(parse_door("ws://10.0.0.2:41234 abc")
            .unwrap_err()
            .contains("not on this computer"));
        assert!(parse_door("http://127.0.0.1:1 abc").is_err());
        assert!(parse_door("ws://127.0.0.1:1").is_err());
        assert!(parse_door("ws://127.0.0.1:1 a b").is_err());
        assert!(parse_door("ws://127.0.0.1:1 a\"b").is_err());
        assert!(parse_door("ws://localhost:1 a").is_err());
    }

    #[test]
    fn files_beside_a_patch_keep_its_whole_name() {
        assert_eq!(
            beside(Path::new("/x/song.oj"), ".ws"),
            PathBuf::from("/x/song.oj.ws")
        );
    }

    #[test]
    fn a_real_engine_starts_publishes_its_door_and_stops_when_asked() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("start");
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "").unwrap();
        // A door file left by an engine that was killed is not taken for the new one.
        std::fs::write(beside(&patch, ".ws"), "ws://127.0.0.1:9 stale\n").unwrap();
        let mut engine = Engine::start(&spec(oj, patch.clone()), &|| false).unwrap();
        assert_ne!(engine.door.word, "stale");
        assert!(engine.door.url.starts_with("ws://127.0.0.1:"));
        let written = std::fs::read_to_string(beside(&patch, ".ws")).unwrap();
        assert_eq!(parse_door(&written).unwrap(), engine.door);
        // The page's door answers the word.
        let port = engine
            .door
            .url
            .rsplit(':')
            .next()
            .unwrap()
            .parse::<u16>()
            .unwrap();
        assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_ok());

        let pid = engine.pid();
        let how = engine.stop(Duration::from_secs(5));
        assert_eq!(how, "exited", "asked politely, it stops by itself");
        #[cfg(unix)]
        assert!(!alive(pid));
        // A polite stop tidies up the engine's files.
        assert!(!beside(&patch, ".ws").exists());
        assert!(!beside(&patch, ".sock").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_start_that_fails_says_why_in_the_engines_words() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("fail");
        let patch = dir.join("broken.oj");
        std::fs::write(&patch, "node a no.such.kind\n").unwrap();
        let error = match Engine::start(&spec(oj, patch), &|| false) {
            Ok(_) => panic!("a patch that does not compile is not served"),
            Err(e) => e,
        };
        assert!(error.contains("stopped before it served"), "{error}");
        assert!(error.contains("no.such.kind"), "{error}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_missing_program_is_a_reason_not_a_panic() {
        let dir = scratch("missing");
        let error = match Engine::start(&spec(dir.join("no-oj"), dir.join("song.oj")), &|| false) {
            Ok(_) => panic!("there is no program"),
            Err(e) => e,
        };
        assert!(error.contains("cannot start"), "{error}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_start_can_be_called_off() {
        // A program that never says it serves stands in for a slow first start.
        let dir = scratch("cancel");
        let slow = script(&dir, "slow.sh", "exec sleep 30\n");
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let error = match Engine::start(&spec(slow, dir.join("song.oj")), &|| {
            cancel.load(Ordering::SeqCst)
        }) {
            Ok(_) => panic!("the script never serves"),
            Err(e) => e,
        };
        assert!(error.contains("called off"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A patch named relative to the app's folder is the same file for the
    /// engine, whose working folder is the patch's own.
    #[test]
    fn a_relative_patch_is_served_from_where_the_app_names_it() {
        let Some(oj) = real_oj() else { return };
        let here = std::env::current_dir().unwrap();
        let name = format!(".oj-tauri-relative-{}", std::process::id());
        let dir = here.join(&name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("song.oj"), "").unwrap();
        let relative = PathBuf::from(&name).join("song.oj");
        let started = Engine::start(&spec(oj, relative), &|| false);
        let result = started.map(|mut engine| {
            let patch = engine.patch.clone();
            engine.stop(Duration::from_secs(5));
            patch
        });
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(result.unwrap(), dir.join("song.oj"));
    }

    /// A meeting point that blocks whoever reads it (a FIFO; a hung network
    /// folder) does not keep the engine alive past the patience.
    #[cfg(unix)]
    #[test]
    fn a_stop_that_cannot_be_said_still_ends_within_the_patience() {
        let dir = scratch("stuck");
        // A stand-in engine: it says it serves, writes its door and never stops.
        let fake = script(
            &dir,
            "fake-oj.sh",
            "printf 'ws://127.0.0.1:9 w0rd\\n' > \"$2.ws\"\necho serving it\nexec sleep 60\n",
        );
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "").unwrap();
        let mut engine = Engine::start(&spec(fake, patch.clone()), &|| false).unwrap();
        let fifo = beside(&patch, ".sock");
        let made = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(made.success());
        let pid = engine.pid();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(engine.stop(Duration::from_millis(500)));
        });
        let how = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("stop returned within its patience");
        assert!(how.starts_with("killed"), "{how}");
        assert!(!alive(pid));
        // Let the reader blocked on the FIFO go.
        let _ = std::fs::OpenOptions::new().write(true).open(&fifo);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The kernel kills a program when the thread that started it ends: what
    /// happens to an engine that does not serve yet when the app is killed.
    #[cfg(target_os = "linux")]
    #[test]
    fn on_linux_a_start_dies_with_the_thread_that_started_it() {
        let starter = std::thread::spawn(|| {
            let mut slow = Command::new("sleep");
            slow.arg("60");
            die_with_parent(&mut slow);
            // Left as a killed app leaves it: no stop, no kill.
            slow.spawn().unwrap().id()
        });
        let pid = starter.join().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        // Nobody collects it; a zombie counts as dead.
        assert!(!alive(pid), "{pid} outlived the thread that started it");
    }
}
