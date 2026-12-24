//! The app that keeps this engine, and what happens when that app is gone.
//!
//! The desktop app starts the engine and ends it with `stop`. An app that
//! crashes in a set says nothing: the engine then plays on by itself, with
//! everything that is plugged in, until an app comes back for it. So the app
//! holds one conversation in which it said `keeper`. When that one ends and
//! nobody said `stop`, the engine is alone.
//!
//! Nobody is left with sound that does not end. The desktop says that the
//! engine plays on and offers to stop it ([`Notice`]). Alone, it ends once it
//! has been quiet for as long as the app asked, or once nobody has come back
//! or played a key for [`UNATTENDED`], whatever sounds. One that hangs with
//! its app gone is killed ([`watch`]).
//!
//! Only on Linux: elsewhere the app's end is the engine's, or nothing ties
//! the two together.

#[cfg(target_os = "linux")]
use std::sync::atomic::AtomicU32;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How often an engine that is alone looks whether it is still in use.
const LOOK: Duration = Duration::from_secs(1);
/// How long an engine that is alone sounds with nobody at its keys: a song
/// or a loop would go on for ever.
const UNATTENDED: Duration = Duration::from_secs(30 * 60);
/// How long the app may be gone before the desktop says so: one that is
/// opened again at once is no news.
#[cfg(target_os = "linux")]
const NEWS_AFTER: Duration = Duration::from_secs(2);
/// How many looks in a row, a second apart, an engine may stand still. Less
/// than an engine that comes next has to play the song on (`left_off.rs`).
#[cfg(any(target_os = "linux", test))]
const HANGS: u32 = 10;

/// What an engine that is alone is doing.
pub struct Now {
    /// It sounds, records or rolls.
    pub in_use: bool,
    /// When a key or a pedal was last played.
    pub played: Option<Instant>,
}

/// An engine without its app.
struct Alone {
    since: Instant,
    /// When it was last in use.
    used: Instant,
    looked: Option<Instant>,
    #[cfg(target_os = "linux")]
    notice: Option<Notice>,
}

impl Alone {
    fn new(now: Instant) -> Alone {
        Alone {
            since: now,
            used: now,
            looked: None,
            #[cfg(target_os = "linux")]
            notice: None,
        }
    }

    /// Whether nobody misses it any more.
    fn over(&mut self, at: Instant, now: &Now, stays: Duration) -> bool {
        if now.in_use {
            self.used = at;
        }
        let there = now.played.map_or(self.since, |key| key.max(self.since));
        at.duration_since(self.used) >= stays || at.saturating_duration_since(there) >= UNATTENDED
    }
}

/// Who keeps this engine.
#[derive(Default)]
pub struct Keeper {
    /// The client that is the app, while it is here.
    by: Option<u64>,
    /// How long the engine stays, alone and quiet.
    stays: Duration,
    /// `None` while an app keeps it, and in an engine no app ever kept.
    alone: Option<Alone>,
    /// Somebody pressed "Stop the sound" on the desktop.
    stop: Arc<AtomicBool>,
    /// What [`watch`] looks at, once an app kept the engine.
    #[cfg(target_os = "linux")]
    pulse: Option<Arc<Pulse>>,
    /// What the engine writes to, open for reading: a program whose reader
    /// is gone is ended by its next word, and so is a plugin host.
    #[cfg(target_os = "linux")]
    said: Vec<std::fs::File>,
}

impl Keeper {
    /// `client` is the app that keeps this engine from now on. The first one
    /// started it; one that comes back for it says so (`again`), so that an
    /// engine someone started by hand is never taken over. `app` is its
    /// process.
    pub fn take(
        &mut self,
        client: u64,
        again: bool,
        stays: Duration,
        app: u32,
    ) -> Result<String, String> {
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
            match &self.pulse {
                Some(pulse) => pulse.app.store(app, Ordering::Relaxed),
                None => {
                    let pulse = Arc::new(Pulse {
                        app: app.into(),
                        beat: 0.into(),
                    });
                    self.pulse = Some(pulse.clone());
                    let watch = std::thread::Builder::new().name("oj-watch".into());
                    let _ = watch.spawn(move || watch_over(&pulse));
                }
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
            let _ = (client, stays, app);
            Err("an engine outlives its app on Linux only".into())
        }
    }

    /// `client` is gone. True when it was the app: the engine is alone now.
    pub fn left(&mut self, client: u64) -> bool {
        if self.by != Some(client) {
            return false;
        }
        self.by = None;
        self.alone = Some(Alone::new(Instant::now()));
        true
    }

    /// The engine goes on with another patch, at another door: the app comes
    /// back for it there. Until it does the engine is alone.
    pub fn handed(mut self) -> Keeper {
        if self.by.take().is_some() {
            self.alone = Some(Alone::new(Instant::now()));
        }
        self
    }

    /// Whether an engine that is alone is to end. Asked on every turn of the
    /// service, app or not.
    pub fn done(&mut self, now: impl FnOnce() -> Now) -> bool {
        #[cfg(target_os = "linux")]
        if let Some(pulse) = &self.pulse {
            pulse.beat.fetch_add(1, Ordering::Relaxed);
        }
        let Some(alone) = &mut self.alone else {
            return false;
        };
        if self.stop.load(Ordering::Relaxed) {
            return true;
        }
        let at = Instant::now();
        if alone.looked.is_some_and(|looked| at - looked < LOOK) {
            return false;
        }
        alone.looked = Some(at);
        // An app that is there still reads what the engine says itself.
        #[cfg(target_os = "linux")]
        if (self.pulse.as_ref()).is_none_or(|pulse| !runs(pulse.app.load(Ordering::Relaxed))) {
            for mut said in self.said.drain(..) {
                // Read from now on, or the pipe fills and the next word waits.
                let _ = std::thread::Builder::new()
                    .name("oj-said".into())
                    .spawn(move || std::io::copy(&mut said, &mut std::io::sink()));
            }
        }
        #[cfg(target_os = "linux")]
        if alone.notice.is_none() && at - alone.since >= NEWS_AFTER {
            alone.notice = Some(Notice::show(self.stop.clone()));
        }
        alone.over(at, &now(), self.stays)
    }
}

/// What the desktop says while the engine plays on alone, taken back when an
/// app has it again or it ends. `notify-send` shows it and waits for the
/// answer; a desktop without it says nothing.
#[cfg(target_os = "linux")]
struct Notice(Option<rustix::process::Pid>);

#[cfg(target_os = "linux")]
impl Notice {
    fn show(stop: Arc<AtomicBool>) -> Notice {
        use std::process::{Command, Stdio};
        // Where to open the app, as it named itself when it started us.
        let app = std::env::var_os("OJ_APP");
        let mut say = Command::new("notify-send");
        say.args(["--app-name=OpenJammer", "--icon=openjammer"])
            // It stays until it is answered: it is the way to stop the sound.
            .args(["--urgency=critical", "--expire-time=0", "--wait"])
            .arg("--action=stop=Stop the sound");
        if app.is_some() {
            // What a click on the notice itself does.
            say.arg("--action=default=Open OpenJammer");
        }
        say.args([
            "OpenJammer is gone, the sound plays on",
            "Open it again to go on playing. Closing its window ends the sound.",
        ])
        // An AppImage's libraries are not the desktop's.
        .env_remove("LD_LIBRARY_PATH")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        let Ok(mut shown) = say.spawn() else {
            return Notice(None);
        };
        let pid = rustix::process::Pid::from_child(&shown);
        let _ = std::thread::Builder::new()
            .name("oj-notice".into())
            .spawn(move || {
                let mut answer = String::new();
                if let Some(mut said) = shown.stdout.take() {
                    let _ = std::io::Read::read_to_string(&mut said, &mut answer);
                }
                let _ = shown.wait();
                match (answer.trim(), app) {
                    ("stop", _) => stop.store(true, Ordering::Relaxed),
                    ("default", Some(app)) => {
                        let mut open = Command::new(app);
                        // What the app that is gone named to us, it finds anew.
                        for (name, _) in std::env::vars_os() {
                            if name.to_string_lossy().starts_with("OJ_") {
                                open.env_remove(name);
                            }
                        }
                        let opened = open
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn();
                        // Collected when it ends, should that be before us.
                        let _ = opened.and_then(|mut app| app.wait());
                    }
                    _ => {}
                }
            });
        Notice(Some(pid))
    }
}

#[cfg(target_os = "linux")]
impl Drop for Notice {
    fn drop(&mut self) {
        // Interrupted, it takes the notice back.
        if let Some(pid) = self.0 {
            let _ = rustix::process::kill_process(pid, rustix::process::Signal::INT);
        }
    }
}

/// Signs of life, for [`watch_over`].
#[cfg(target_os = "linux")]
struct Pulse {
    /// The process of the app that has the engine, or had it last.
    app: AtomicU32,
    /// Counts the turns of the service.
    beat: AtomicU32,
}

/// Kill this process once it hangs ([`Still`]). It would hold the sound card
/// and the patch, and hear no `stop`; and an app that is there starts it
/// again at once, with the song where it would be.
#[cfg(target_os = "linux")]
fn watch_over(pulse: &Pulse) {
    let mut still = Still::default();
    loop {
        std::thread::sleep(LOOK);
        let beat = pulse.beat.load(Ordering::Relaxed);
        let blocks = crate::stage::BLOCKS.load(Ordering::Relaxed);
        if still.hangs(beat, blocks, || runs(pulse.app.load(Ordering::Relaxed))) {
            let me = rustix::process::getpid();
            let _ = rustix::process::kill_process(me, rustix::process::Signal::KILL);
        }
    }
}

/// How long nothing has moved. Looks are counted and not the clock's time, so
/// that a computer that slept, or a process that was halted, is no hang.
#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
struct Still {
    beat: u32,
    blocks: u32,
    /// Looks since the service moved on, and since a block was made.
    service: u32,
    sound: u32,
}

#[cfg(any(target_os = "linux", test))]
impl Still {
    /// Whether the engine hangs: its service stands still, and nobody is there
    /// to end it or nothing is heard any more. With sound and an app it is
    /// let be: a held note beats a gap.
    fn hangs(&mut self, beat: u32, blocks: u32, app: impl Fn() -> bool) -> bool {
        let since = |moved: bool, looks: u32| if moved { 0 } else { looks + 1 };
        self.service = since(beat != self.beat, self.service);
        // An engine that plays on no card makes no blocks of its own.
        self.sound = since(blocks != self.blocks || blocks == 0, self.sound);
        (self.beat, self.blocks) = (beat, blocks);
        self.service >= HANGS && (self.sound >= HANGS || !app())
    }
}

/// Whether a process runs. One that ended and is not collected yet does not.
#[cfg(target_os = "linux")]
fn runs(pid: u32) -> bool {
    std::fs::read_link(format!("/proc/{pid}/exe")).is_ok()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_engine_hangs_when_nothing_moves_or_nobody_can_end_it() {
        // Whether it is killed within a minute of standing still like that.
        let hangs = |service: bool, sound: bool, app: bool| {
            let mut still = Still::default();
            let moves = |stands: bool, at: u32| if stands { 7 } else { at };
            (1..60).find(|at| still.hangs(moves(service, *at), moves(sound, *at), || app))
        };
        assert_eq!(hangs(true, true, true), Some(HANGS + 1));
        assert_eq!(hangs(true, true, false), Some(HANGS + 1));
        assert_eq!(hangs(true, false, false), Some(HANGS + 1), "no app");
        assert_eq!(hangs(true, false, true), None, "it is still heard");
        assert_eq!(hangs(false, true, true), None, "the card stands still");
        // One that plays on no card is not taken to be silent.
        let mut still = Still::default();
        assert!((1..60).all(|_| !still.hangs(7, 0, || true)));
    }

    #[test]
    fn alone_it_ends_when_it_is_quiet_or_when_nobody_is_there() {
        let start = Instant::now();
        let at = |minutes: u64| start + Duration::from_secs(minutes * 60);
        let stays = Duration::from_secs(5 * 60);
        let now = |in_use, played: Option<u64>| Now {
            in_use,
            played: played.map(at),
        };
        let mut quiet = Alone::new(at(0));
        assert!(!quiet.over(at(4), &now(false, None), stays));
        assert!(!quiet.over(at(5), &now(true, None), stays));
        assert!(!quiet.over(at(9), &now(false, None), stays));
        assert!(quiet.over(at(10), &now(false, None), stays));
        // A song goes round and round, and nobody comes.
        let mut left = Alone::new(at(0));
        assert!(!left.over(at(29), &now(true, None), stays));
        assert!(left.over(at(30), &now(true, None), stays));
        // Somebody plays.
        let mut played = Alone::new(at(0));
        assert!(!played.over(at(59), &now(true, Some(30)), stays));
        assert!(played.over(at(60), &now(true, Some(30)), stays));
    }
}
