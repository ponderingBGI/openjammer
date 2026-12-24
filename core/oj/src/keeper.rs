//! The app that keeps this engine, and what happens when that app is gone.
//!
//! The desktop app starts the engine and ends it with `stop`. An app that
//! crashes in a set says nothing: the engine then plays on by itself, with
//! everything that is plugged in, until an app comes back for it. So the app
//! holds one conversation in which it said `keeper`. When that one ends and
//! nobody said `stop`, the engine is alone. It ends once it has been alone
//! and quiet for as long as the app asked.
//!
//! Only on Linux: elsewhere the app's end is the engine's, or nothing ties
//! the two together.

use std::time::{Duration, Instant};

/// How often an engine that is alone looks whether it is still in use.
const LOOK: Duration = Duration::from_secs(1);

/// Who keeps this engine.
#[derive(Default)]
pub struct Keeper {
    /// The client that is the app, while it is here.
    by: Option<u64>,
    /// How long the engine stays, alone and quiet.
    stays: Duration,
    /// Since when it is alone and quiet; `None` while an app keeps it, and
    /// in an engine no app ever kept.
    alone: Option<Instant>,
    looked: Option<Instant>,
    /// What the engine writes to, open for reading: a program whose reader
    /// is gone is ended by its next word, and so is a plugin host.
    #[cfg(target_os = "linux")]
    said: Vec<std::fs::File>,
}

impl Keeper {
    /// `client` is the app that keeps this engine from now on. The first one
    /// started it; one that comes back for it says so (`again`), so that an
    /// engine someone started by hand is never taken over.
    pub fn take(&mut self, client: u64, again: bool, stays: Duration) -> Result<String, String> {
        if self.by.is_some_and(|by| by != client) {
            return Err("another app keeps this engine".into());
        }
        if again && self.by.is_none() && self.alone.is_none() {
            return Err("no app kept this engine before".into());
        }
        #[cfg(target_os = "linux")]
        {
            if self.by.is_none() && self.alone.is_none() {
                untie()?;
                self.said = readers();
            }
            (self.by, self.stays, self.alone) = (Some(client), stays, None);
            Ok(format!(
                "keeper {} safe={} program={}",
                std::process::id(),
                match crate::native_code_held_back() {
                    true => "yes",
                    false => "no",
                },
                program()?
            ))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (client, stays);
            Err("an engine outlives its app on Linux only".into())
        }
    }

    /// `client` is gone. True when it was the app: the engine is alone now.
    pub fn left(&mut self, client: u64) -> bool {
        if self.by != Some(client) {
            return false;
        }
        self.by = None;
        self.alone = Some(Instant::now());
        #[cfg(target_os = "linux")]
        for mut said in self.said.drain(..) {
            // Read from now on, or the pipe fills and the next word waits.
            let _ = std::thread::Builder::new()
                .name("oj-said".into())
                .spawn(move || std::io::copy(&mut said, &mut std::io::sink()));
        }
        true
    }

    /// Whether the engine has been alone and quiet for long enough to end.
    pub fn done(&mut self, in_use: impl FnOnce() -> bool) -> bool {
        let Some(alone) = self.alone else {
            return false;
        };
        if self.looked.is_some_and(|at| at.elapsed() < LOOK) {
            return false;
        }
        self.looked = Some(Instant::now());
        if in_use() {
            self.alone = self.looked;
            return false;
        }
        alone.elapsed() >= self.stays
    }
}

/// The kernel no longer ends this process with the app that started it. The
/// app asked for that before the engine could speak for itself.
#[cfg(target_os = "linux")]
fn untie() -> Result<(), String> {
    // The kernel keeps this for each thread: only the first has it set.
    if rustix::thread::gettid() != rustix::process::getpid() {
        return Err("the engine does not run on its first thread".into());
    }
    rustix::process::set_parent_process_death_signal(None).map_err(|e| e.to_string())
}

/// The pipes the engine's words go to, opened for reading beside the app.
#[cfg(target_os = "linux")]
fn readers() -> Vec<std::fs::File> {
    use std::os::unix::fs::FileTypeExt;
    ["/proc/self/fd/1", "/proc/self/fd/2"]
        .into_iter()
        .filter(|at| std::fs::metadata(at).is_ok_and(|to| to.file_type().is_fifo()))
        .filter_map(|at| std::fs::File::open(at).ok())
        .collect()
}

/// Which program this is, for an app that may have been updated since: the
/// length of its file and when that was written.
#[cfg(target_os = "linux")]
fn program() -> Result<String, String> {
    use std::os::unix::fs::MetadataExt;
    let file = std::fs::metadata("/proc/self/exe").map_err(|e| e.to_string())?;
    Ok(format!(
        "{}-{}.{}",
        file.len(),
        file.mtime(),
        file.mtime_nsec()
    ))
}
