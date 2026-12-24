//! A set is not ended by the computer going to sleep, by its screen locking,
//! or by a window closed by accident.
//!
//! The page says when something plays ([`core_playing`], every few seconds
//! while it does, and once when it is quiet again). From then on the screen stays on and unlocked until
//! nothing has played for [`AWAKE_FOR`]: a break between two songs is part of
//! the set. While it plays, closing the lid does nothing on Linux, and a first
//! close of the window is taken for an accident ([`Awake::holds_close`]).

use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the screen stays on after the last sound.
const AWAKE_FOR: Duration = Duration::from_secs(30 * 60);
/// How long after the page last said so something counts as playing: it says
/// so every few seconds.
const PLAYING_FOR: Duration = Duration::from_secs(12);
/// A second close within this long is meant.
const MEANT_WITHIN: Duration = Duration::from_secs(5);

/// Event: the first close while something plays was held back.
pub const CLOSE_HELD: &str = "close-held";

/// What keeps the computer from sleeping and its window open.
pub struct Awake {
    keeper: Mutex<Option<Sender<()>>>,
    times: Mutex<Times>,
}

#[derive(Default)]
struct Times {
    played: Option<Instant>,
    held: Option<Instant>,
}

impl Times {
    fn holds_close(&mut self, now: Instant) -> bool {
        let within = |at: Option<Instant>, long| at.is_some_and(|at| now.duration_since(at) < long);
        if !within(self.played, PLAYING_FOR) || within(self.held, MEANT_WITHIN) {
            return false;
        }
        self.held = Some(now);
        true
    }
}

impl Default for Awake {
    fn default() -> Awake {
        let (tell, told) = mpsc::channel();
        // A thread of its own: asking the system can take a while, and on
        // Windows what is asked holds for the thread that asked.
        let started = std::thread::Builder::new()
            .name("oj-awake".into())
            .spawn(move || {
                let (screen, lid) = (system::hold_screen, system::hold_lid);
                keep(&told, screen, lid, PLAYING_FOR, AWAKE_FOR);
            });
        Awake {
            keeper: Mutex::new(started.ok().map(|_| tell)),
            times: Mutex::default(),
        }
    }
}

impl Awake {
    /// Something plays now, or nothing does any more: then a close is meant.
    fn playing(&self, playing: bool) {
        let mut times = self.times.lock().unwrap_or_else(|e| e.into_inner());
        times.played = playing.then(Instant::now);
        drop(times);
        if !playing {
            return;
        }
        let keeper = self.keeper.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(keeper) = &*keeper {
            let _ = keeper.send(());
        }
    }

    /// Whether to keep the window open though it was asked to close:
    /// something plays, and it was not asked twice.
    pub fn holds_close(&self) -> bool {
        let mut times = self.times.lock().unwrap_or_else(|e| e.into_inner());
        times.holds_close(Instant::now())
    }
}

/// Something plays, is recorded or rolls: the page says so every few seconds
/// while it does, and once when it no longer does.
#[tauri::command]
pub fn core_playing(playing: bool, awake: tauri::State<'_, Awake>) {
    awake.playing(playing);
}

/// Hold the screen and the lid from the first word on, and let each go once
/// nothing was said for long enough: the lid after `playing`, and the screen
/// `awake` later.
fn keep<S, L>(
    told: &mpsc::Receiver<()>,
    hold_screen: impl Fn() -> Result<S, String>,
    hold_lid: impl Fn() -> Result<L, String>,
    playing: Duration,
    awake: Duration,
) {
    let (mut screen, mut lid) = (None, None);
    loop {
        let quiet = match (&lid, &screen) {
            (Some(_), _) => playing,
            (None, Some(_)) => awake,
            (None, None) => Duration::MAX,
        };
        let heard = match quiet {
            Duration::MAX => told.recv().map_err(|_| RecvTimeoutError::Disconnected),
            quiet => told.recv_timeout(quiet),
        };
        match heard {
            Ok(()) => {
                screen = screen.or_else(|| logged(hold_screen()));
                lid = lid.or_else(|| logged(hold_lid()));
                // One that could not be held is not asked for again and again.
                screen = screen.or(Some(None));
                lid = lid.or(Some(None));
            }
            Err(RecvTimeoutError::Timeout) if lid.is_some() => lid = None,
            Err(RecvTimeoutError::Timeout) => screen = None,
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// What is held, or nothing with a line in the log.
fn logged<T>(held: Result<T, String>) -> Option<Option<T>> {
    match held {
        Ok(held) => Some(Some(held)),
        Err(e) => {
            tracing::warn!(target: "awake", "the computer may go to sleep in a set: {e}");
            None
        }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use zbus::blocking::Connection;
    use zbus::zvariant::OwnedFd;

    /// What the system shows of it (`systemd-inhibit --list`).
    const WHY_SCREEN: &str = "A set: until 30 minutes after the last sound";
    const WHY_LID: &str = "Something plays";

    /// The desktop's own way, which it forgets when the connection closes,
    /// and the system's, which it forgets when the descriptor does. Desktops
    /// listen to one or the other.
    pub struct Held {
        _desktop: Option<Connection>,
        _system: Option<OwnedFd>,
    }

    pub fn hold_screen() -> Result<Held, String> {
        let desktop = desktop();
        let system = inhibit("idle", WHY_SCREEN);
        match (desktop, system) {
            (Err(a), Err(b)) => Err(format!("{a}; {b}")),
            (desktop, system) => Ok(Held {
                _desktop: desktop.ok(),
                _system: system.ok(),
            }),
        }
    }

    pub fn hold_lid() -> Result<OwnedFd, String> {
        inhibit("handle-lid-switch", WHY_LID)
    }

    fn desktop() -> Result<Connection, String> {
        let said = |e: zbus::Error| e.to_string();
        let bus = Connection::session().map_err(said)?;
        bus.call_method(
            Some("org.freedesktop.ScreenSaver"),
            "/org/freedesktop/ScreenSaver",
            Some("org.freedesktop.ScreenSaver"),
            "Inhibit",
            &("OpenJammer", WHY_SCREEN),
        )
        .map_err(said)?;
        Ok(bus)
    }

    fn inhibit(what: &str, why: &str) -> Result<OwnedFd, String> {
        let said = |e: zbus::Error| e.to_string();
        Connection::system()
            .and_then(|bus| {
                bus.call_method(
                    Some("org.freedesktop.login1"),
                    "/org/freedesktop/login1",
                    Some("org.freedesktop.login1.Manager"),
                    "Inhibit",
                    &(what, "OpenJammer", why, "block"),
                )
            })
            .and_then(|answer| answer.body().deserialize::<OwnedFd>())
            .map_err(said)
    }
}

#[cfg(target_os = "macos")]
mod system {
    /// `caffeinate` runs until it is ended, or the app does.
    pub struct Held(std::process::Child);

    impl Drop for Held {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    pub fn hold_screen() -> Result<Held, String> {
        std::process::Command::new("/usr/bin/caffeinate")
            .args(["-d", "-i", "-w", &std::process::id().to_string()])
            .spawn()
            .map(Held)
            .map_err(|e| e.to_string())
    }

    /// A Mac sleeps when its lid is closed, whatever an app says.
    pub fn hold_lid() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };

    /// Holds for the thread that asked.
    pub struct Held;

    impl Drop for Held {
        fn drop(&mut self) {
            // SAFETY: it takes flags and no pointer.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }

    pub fn hold_screen() -> Result<Held, String> {
        let flags = ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED;
        // SAFETY: it takes flags and no pointer.
        match unsafe { SetThreadExecutionState(flags) } {
            0 => Err("Windows refused it".into()),
            _ => Ok(Held),
        }
    }

    /// What closing the lid does is the person's setting on Windows.
    pub fn hold_lid() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_close_while_something_plays_is_held_back() {
        let start = Instant::now();
        let at = |s| start + Duration::from_secs(s);
        let mut times = Times::default();
        assert!(!times.holds_close(at(0)), "nothing played");
        times.played = Some(at(10));
        assert!(times.holds_close(at(12)));
        assert!(!times.holds_close(at(14)), "asked twice");
        times.played = Some(at(30));
        assert!(times.holds_close(at(31)), "another accident");
        assert!(!times.holds_close(at(60)), "the page says nothing any more");
        let awake = Awake {
            keeper: Mutex::default(),
            times: Mutex::default(),
        };
        awake.playing(true);
        awake.playing(false);
        assert!(!awake.holds_close(), "it was stopped");
        awake.playing(true);
        assert!(awake.holds_close());
    }

    #[test]
    fn the_lid_and_then_the_screen_are_let_go_after_the_last_sound() {
        /// Says when it is let go.
        struct Held(&'static str, Sender<&'static str>);
        impl Drop for Held {
            fn drop(&mut self) {
                let _ = self.1.send(self.0);
            }
        }
        let (tell, told) = mpsc::channel();
        let (let_go, gone) = mpsc::channel();
        let (screen, lid) = (let_go.clone(), let_go);
        let ms = Duration::from_millis;
        let keeper = std::thread::spawn(move || {
            let screen = || Ok(Held("screen", screen.clone()));
            let lid = || Ok(Held("lid", lid.clone()));
            keep(&told, screen, lid, ms(50), ms(100));
        });
        // Twice: a second set is held like the first.
        for _ in 0..2 {
            tell.send(()).unwrap();
            let within = Duration::from_secs(10);
            assert_eq!(gone.recv_timeout(within), Ok("lid"));
            assert_eq!(gone.recv_timeout(within), Ok("screen"));
        }
        drop(tell);
        keeper.join().unwrap();
    }
}
