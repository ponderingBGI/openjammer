//! Keeping an engine, and coming back for one (Linux).
//!
//! A crash of the app in a set must not end the sound. So the app holds one
//! conversation with its engine in which it said `keeper`: while it stands,
//! the engine is the app's, and when it ends without a `stop` the engine
//! plays on alone. The next app that serves the same patch finds it, says
//! `keeper again`, and has it as if it had started it.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::process::{beside, hear, parse_door, say_stop, Door, EngineSpec, WentOn};
use super::supervisor::{SAFE_ARG, STOP_PATIENCE};

/// How long an engine stays with no app and no sound, in seconds: longer
/// than the pause between two songs.
const STAYS: u32 = 300;
/// How long the engine may take to answer.
const PATIENCE: Duration = Duration::from_secs(2);

/// The conversation that keeps an engine this app's.
pub struct Keeper {
    pub pid: u32,
    /// Set when the engine ended the conversation: it is gone.
    gone: Arc<AtomicBool>,
    stream: UnixStream,
}

/// What an engine answers to `keeper`.
struct Kept {
    keeper: Keeper,
    safe: bool,
    program: String,
}

impl Keeper {
    /// Keep the engine this app started, `again` when it goes on with `patch`
    /// after another. What it goes on to later is put in `went_on`.
    pub fn keep(patch: &Path, again: bool, went_on: &WentOn) -> Result<Keeper, String> {
        ask(patch, again, went_on).map(|kept| kept.keeper)
    }

    /// Take over the engine that an app which is gone left playing `spec`'s
    /// patch, and where pages reach it. One that is not what `spec` starts (an
    /// older program, Safe Mode) is ended, and `None` when there is none.
    pub fn come_back(spec: &EngineSpec, went_on: &WentOn) -> Option<(Keeper, Door)> {
        let kept = ask(&spec.patch, true, went_on).ok()?;
        let safe = spec.args.iter().any(|arg| arg == SAFE_ARG);
        let door = std::fs::read_to_string(beside(&spec.patch, ".ws"))
            .map_err(|e| e.to_string())
            .and_then(|text| parse_door(&text));
        match door {
            Ok(door) if kept.safe == safe && program(&spec.oj) == Some(kept.program) => {
                Some((kept.keeper, door))
            }
            _ => {
                kept.keeper.stop(&spec.patch);
                None
            }
        }
    }

    /// End the engine an app that is gone left playing `patch`, if there is
    /// one: this app plays another.
    pub fn end_left(patch: &Path) {
        if let Ok(kept) = ask(patch, true, &WentOn::default()) {
            kept.keeper.stop(patch);
        }
    }

    fn stop(&self, patch: &Path) {
        if let Err(e) = say_stop(patch) {
            tracing::warn!(target: "core", "could not ask the engine to stop: {e}");
        }
        let asked = Instant::now();
        while !self.ended() {
            if asked.elapsed() > STOP_PATIENCE {
                return self.kill();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Whether the process is gone.
    pub fn ended(&self) -> bool {
        // The conversation ends a moment before the process does.
        self.gone.load(Ordering::SeqCst) && !runs(self.pid)
    }

    pub fn kill(&self) {
        // Never a process that has the number now because the engine is gone.
        if self.gone.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(pid) = i32::try_from(self.pid) {
            // SAFETY: takes no pointer; the engine still holds the
            // conversation, so the number is its own.
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
        let killed = Instant::now();
        while !self.ended() && killed.elapsed() < PATIENCE {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Keeper {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

/// This app as it is opened, the AppImage or the program itself: what the
/// desktop offers to open while the engine plays on without it.
pub fn app_program() -> Option<OsString> {
    let program = || std::env::current_exe().ok().map(PathBuf::into_os_string);
    std::env::var_os("APPIMAGE").or_else(program)
}

/// Whether a process runs. One that ended and is not collected yet does not.
fn runs(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
        let state = stat.rsplit(')').next().unwrap_or_default().trim_start();
        !state.starts_with(['Z', 'X'])
    })
}

/// The program at `oj` as the engine names its own: its length and when it
/// was written.
fn program(oj: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let file = std::fs::metadata(oj).ok()?;
    Some(format!(
        "{}-{}.{}",
        file.len(),
        file.mtime(),
        file.mtime_nsec()
    ))
}

/// Say `keeper` to the engine serving `patch` and stay in the conversation.
fn ask(patch: &Path, again: bool, went_on: &WentOn) -> Result<Kept, String> {
    let again = if again { "again " } else { "" };
    // What comes next is asked too, and read once this is answered: the engine
    // may have gone on again before this conversation began.
    let request = format!("keeper {again}{STAYS} {}\nnext", std::process::id());
    let said = |e: std::io::Error| e.to_string();
    let stream = UnixStream::connect(beside(patch, ".sock")).map_err(said)?;
    stream.set_read_timeout(Some(PATIENCE)).map_err(said)?;
    stream.set_write_timeout(Some(PATIENCE)).map_err(said)?;
    let mut read = BufReader::new(stream.try_clone().map_err(said)?);
    write!(&stream, "hello oj 1\n{request}\n").map_err(said)?;
    let mut found = None;
    let asked = Instant::now();
    loop {
        let mut line = String::new();
        if read.read_line(&mut line).map_err(said)? == 0 {
            return Err("the engine hung up".into());
        }
        let line = line.trim_end();
        if let Some(rest) = line.strip_prefix("keeper ") {
            let field = |name: &str| rest.split(' ').find_map(|word| word.strip_prefix(name));
            let pid = rest.split(' ').next().and_then(|word| word.parse().ok());
            if let (Some(pid), Some(safe), Some(program)) = (pid, field("safe="), field("program="))
            {
                found = Some((pid, safe == "yes", program.to_string()));
            }
        } else if line == "ok" {
            break;
        } else if line == "refused" || line.starts_with("refused:") {
            return Err("the engine refused".into());
        } else {
            // What everyone is told may come in between.
            hear(line.as_bytes(), went_on);
        }
        if asked.elapsed() > PATIENCE {
            return Err("the engine did not answer in time".into());
        }
    }
    let (pid, safe, program) = found.ok_or("the engine did not say who it is")?;
    // What everyone is told is read and let go: the engine hangs up on a
    // client that does not read.
    stream.set_read_timeout(None).map_err(said)?;
    let gone = Arc::new(AtomicBool::new(false));
    let (set, went_on) = (gone.clone(), went_on.clone());
    std::thread::Builder::new()
        .name("oj-keeper".into())
        .spawn(move || {
            hear(read, &went_on);
            set.store(true, Ordering::SeqCst);
        })
        .map_err(said)?;
    Ok(Kept {
        keeper: Keeper { pid, gone, stream },
        safe,
        program,
    })
}
