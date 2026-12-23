//! The one-time Rust install: the compiler for nodes the assistant writes in
//! Rust (`kind.rs`), in the app's own folder and nowhere else.
//!
//! The engine has no network and keeps none: this app downloads and installs
//! the compiler, once the person said yes in the system's own dialog, and
//! starts the engine again with `OJ_RUSTC` naming it.
//!
//! What an install does, in `<app local data>/`:
//! 1. Download `rustup-init` for this computer from
//!    `https://static.rust-lang.org/rustup/dist/<host>/rustup-init[.exe]` and
//!    the `.sha256` beside it: HTTPS only, no redirect to another host, at
//!    most [`MOST_INSTALLER_BYTES`], into `rust-installing/` (a `.part` file,
//!    renamed once whole).
//! 2. Run it only when its SHA-256 is the published one. It runs with no
//!    shell, with an environment of its own ([`installer_env`]): `RUSTUP_HOME`
//!    and `CARGO_HOME` inside `rust-installing/`, and `HOME` there too, so it
//!    has no profile of the person's to change even if it tried. Its
//!    arguments: `-y --no-modify-path --profile minimal --default-toolchain
//!    <PINNED> --default-host <host> -t wasm32-unknown-unknown`. No PATH,
//!    shell profile or registry is touched.
//! 3. Check the toolchain it made: `rustc -V` names [`PINNED`]. Then its
//!    `CARGO_HOME` (proxies the app does not use) and its leftovers are
//!    removed, and `rust-installing/` is renamed `rust/`.
//!
//! A failed or cancelled install removes `rust-installing/`. A folder is
//! installed only once it is `rust/`, so a half install never counts. Remove
//! renames `rust/` away and deletes it.
//!
//! Every copy of the app running uses the same folders, so an install, a
//! removal and the cleanup at launch each hold the lock file `rust.lock`
//! beside them (an OS file lock, let go when the copy holding it ends): the
//! cleanup leaves what another copy is making, and only one copy installs or
//! removes at a time.
//!
//! The engine is given the toolchain's own compiler,
//! `rust/rustup/toolchains/<PINNED>-<host>/bin/rustc`, not the rustup proxy:
//! it needs no `RUSTUP_HOME`, and a `rust-toolchain.toml` in a project folder
//! (where the engine runs) cannot steer it to another toolchain. Its folder is
//! the sysroot the confined compile on Linux reads (`oj __compile`).

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Poll, Waker};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::allow::{self, Ask, Dialog, Heard};

/// Whether the engine `oj` fences in the compiler on this system: it is
/// asked (`oj __compile --can-confine`), and tries on itself the limits a
/// build gets (Landlock and seccomp, `core/oj/src/confine.rs`). A Linux
/// kernel that cannot enforce them all (before 6.2, or Landlock off) gets
/// `no`; so does an engine that does not know the question. macOS and Windows
/// do not fence it in yet and are not asked. Where it is not fenced in, the
/// install dialog says so, and the engine builds a written kind.rs only once
/// it is allowed.
pub fn engine_confines(oj: &Path) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    let mut command = Command::new(oj);
    command
        .args(["__compile", "--can-confine"])
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    super::process::die_with_parent(&mut command);
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut said = String::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_string(&mut said);
                }
                return status.success() && said.trim() == "yes";
            }
            Ok(None) if std::time::Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// The Rust installed: the stable release of the day this was written. A
/// newer one here means the old install is not found and is installed anew.
pub const PINNED: &str = "1.100.1";

/// The event that carries every change of [`RustState`] to the page.
pub const EVENT: &str = "core-rust-progress";

/// The file in the app's config folder that remembers a no: while it is
/// there, the assistant cannot ask again; only Settings can.
pub const DECLINED_FILE: &str = "core-rust-declined";

/// The installer is about 20 MB; anything much larger is not it.
pub const MOST_INSTALLER_BYTES: u64 = 64 << 20;

/// A `.sha256` file is one line.
const MOST_SUM_BYTES: u64 = 1024;

/// About what an install takes on disk, to say how far it is.
const EXPECTED_BYTES: u64 = 720 << 20;

/// The share of the progress the installer's own download is.
const DOWNLOADED: f64 = 0.05;

/// The folders in the app's local data folder.
const INSTALLED: &str = "rust";
const INSTALLING: &str = "rust-installing";
const LEAVING: &str = "rust-removing";
/// The lock file every copy of the app takes before it changes the folders.
const LOCK: &str = "rust.lock";

/// Said when another copy of the app holds [`LOCK`].
const ELSEWHERE: &str = "Rust is being installed or removed in another window of the app";

/// The taken [`LOCK`]. Dropping it says so to the system instead of only closing the file: a program the app starts at that moment (the engine) has a copy
/// of every open file until it runs, and would keep the lock that long.
struct Held(std::fs::File);

impl Drop for Held {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// The host Rust is installed for here, which is also the installer's.
/// Windows takes the GNU host, so no Visual Studio is needed (a wasm build
/// links with `rust-lld`, which the toolchain carries).
pub fn host() -> Option<&'static str> {
    if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("x86_64-unknown-linux-gnu")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some("aarch64-unknown-linux-gnu")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("x86_64-apple-darwin")
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("aarch64-apple-darwin")
    } else if cfg!(all(windows, target_arch = "x86_64")) {
        Some("x86_64-pc-windows-gnu")
    } else if cfg!(all(windows, target_arch = "aarch64")) {
        // There is no aarch64 `windows-gnu`; `gnullvm` is its GNU host.
        Some("aarch64-pc-windows-gnullvm")
    } else {
        None
    }
}

/// A program's file name here.
fn exe(name: &str) -> String {
    match cfg!(windows) {
        true => format!("{name}.exe"),
        false => name.to_string(),
    }
}

/// What the person sees of the install, and the page follows.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum RustState {
    Absent,
    /// `fraction` from 0 to 1, a guess from what is on disk.
    Installing {
        fraction: f64,
    },
    Installed {
        version: String,
        bytes: u64,
    },
    /// The last install failed: one sentence. Nothing of it is left.
    Failed {
        sentence: String,
    },
}

/// What the page gets: the state, and whether the compiler is fenced in here
/// ([`engine_confines`]).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RustShown {
    #[serde(flatten)]
    pub state: RustState,
    pub confined: bool,
}

/// What came of asking to install or remove.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RustSaid {
    /// The person said yes: the install (or removal) runs; progress comes as
    /// [`EVENT`]s.
    Yes,
    /// Nothing to do: installed already (or nothing to remove). No dialog.
    Already,
    /// The person said no, or answered too quickly to have read it.
    No,
    /// The person said no before, and this ask did not come from Settings:
    /// no dialog was shown.
    Declined,
}

/// What came of asking to cancel an install.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RustCancel {
    /// Stopped: it will not be put in place, and what it made is removed.
    Cancelled,
    /// It is being put in place already: it ends installed, and Remove takes
    /// it away.
    TooLate,
    /// No install runs.
    Nothing,
}

/// Where the installer comes from. Only [`Source::official`] exists outside
/// tests: no setting and no variable points the app anywhere else.
#[derive(Debug, Clone)]
pub struct Source {
    /// `<base>/<host>/rustup-init[.exe]`.
    base: String,
    /// The only host a download, or a redirect, may reach.
    host: String,
    https: bool,
}

impl Source {
    pub fn official() -> Self {
        Source {
            base: "https://static.rust-lang.org/rustup/dist".into(),
            host: "static.rust-lang.org".into(),
            https: true,
        }
    }

    /// A stand-in server on this computer, for tests.
    #[cfg(test)]
    pub fn local(port: u16) -> Self {
        Source {
            base: format!("http://127.0.0.1:{port}/rustup/dist"),
            host: "127.0.0.1".into(),
            https: false,
        }
    }

    fn installer_url(&self, host: &str) -> String {
        format!("{}/{host}/{}", self.base, exe("rustup-init"))
    }

    /// Whether `url` is one this source may be reached at.
    fn allows(&self, url: &reqwest::Url) -> bool {
        let scheme = match self.https {
            true => url.scheme() == "https",
            false => url.scheme() == "http",
        };
        scheme && url.host_str() == Some(self.host.as_str())
    }
}

/// The cancel of an install: a flag, and the download it wakes.
#[derive(Default)]
pub(crate) struct Stop {
    asked: AtomicBool,
    waker: Mutex<Option<Waker>>,
}

impl Stop {
    fn stop(&self) {
        self.asked.store(true, Ordering::SeqCst);
        let waker = self.waker.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    fn asked(&self) -> bool {
        self.asked.load(Ordering::SeqCst)
    }

    /// `work`, unless the cancel comes first: a download that waits for the
    /// network is dropped at once.
    async fn or_cancelled<T>(
        &self,
        work: impl std::future::Future<Output = T>,
    ) -> Result<T, String> {
        let mut work = std::pin::pin!(work);
        std::future::poll_fn(|cx| {
            if self.asked() {
                return Poll::Ready(Err(CANCELLED.to_string()));
            }
            *self.waker.lock().unwrap_or_else(|p| p.into_inner()) = Some(cx.waker().clone());
            // Asked between the look and the waker being kept: seen here.
            if self.asked() {
                return Poll::Ready(Err(CANCELLED.to_string()));
            }
            work.as_mut().poll(cx).map(Ok)
        })
        .await
    }
}

/// Start the install's thread. A test can make it fail
/// ([`tests::FAIL_START`]), as a system out of threads does.
fn start_install(run: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    // The tests are Unix's only, and so is their switch.
    #[cfg(all(test, unix))]
    if tests::FAIL_START.with(|f| f.get()) {
        drop(run);
        return Err(std::io::Error::other("no thread for it"));
    }
    std::thread::Builder::new()
        .name("oj-rust-install".into())
        .spawn(run)
        .map(drop)
}

const CANCELLED: &str = "the install was cancelled";

/// An install under way.
struct Running {
    stop: Arc<Stop>,
    fraction: f64,
    /// Past the point of no return: it is being put in place, and a cancel
    /// is too late.
    committed: bool,
}

/// What the install is doing, besides what is on disk.
#[derive(Default)]
struct Now {
    running: Option<Running>,
    failed: Option<String>,
    /// The size of `rust/`, measured once.
    bytes: Option<u64>,
}

/// Hears every change of [`RustState`], as the page gets it.
pub type OnChange = Arc<dyn Fn(&RustShown) + Send + Sync>;
/// Starts the engine again with the compiler now there (or gone).
pub type Renew = Arc<dyn Fn() + Send + Sync>;

/// The app's hold on its Rust.
pub struct Rust {
    /// The app's local data folder: `rust/` lives in it.
    data: PathBuf,
    /// The app's config folder: the remembered no lives in it.
    config: PathBuf,
    /// [`engine_confines`], once the engine was found and asked
    /// ([`Rust::learn_confined`]); not fenced in until then.
    confined: std::sync::OnceLock<bool>,
    source: Source,
    now: Mutex<Now>,
    tell: OnChange,
    renew: Renew,
}

impl Rust {
    /// The compiler fenced in or not, from a source of the test's.
    #[cfg(test)]
    pub(crate) fn for_tests(
        data: PathBuf,
        config: PathBuf,
        confined: bool,
        source: Source,
        tell: OnChange,
        renew: Renew,
    ) -> Arc<Self> {
        Arc::new(Rust {
            data,
            config,
            confined: std::sync::OnceLock::from(confined),
            source,
            now: Mutex::new(Now::default()),
            tell,
            renew,
        })
    }

    pub fn new(data: PathBuf, config: PathBuf, tell: OnChange, renew: Renew) -> Arc<Self> {
        Arc::new(Rust {
            data,
            config,
            confined: std::sync::OnceLock::new(),
            source: Source::official(),
            now: Mutex::new(Now::default()),
            tell,
            renew,
        })
    }

    /// Ask the engine `oj` whether it fences in the compiler here
    /// ([`engine_confines`]); asked once, the first answer stays.
    pub fn learn_confined(&self, oj: &Path) {
        let _ = self.confined.get_or_init(|| engine_confines(oj));
    }

    /// Whether the compiler is fenced in here, as the engine said.
    pub fn confined(&self) -> bool {
        self.confined.get().copied().unwrap_or(false)
    }

    fn now(&self) -> std::sync::MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn installed_dir(&self) -> PathBuf {
        self.data.join(INSTALLED)
    }

    fn installing_dir(&self) -> PathBuf {
        self.data.join(INSTALLING)
    }

    /// Take the lock every copy of the app takes before it changes the
    /// folders ([`LOCK`]), without waiting: `None` while another holds it.
    /// It is let go when the [`Held`] is dropped, or the copy ends.
    fn hold(&self) -> Result<Option<Held>, String> {
        let at = self.data.join(LOCK);
        let said = |e: std::io::Error| format!("cannot use {}: {e}", at.display());
        std::fs::create_dir_all(&self.data).map_err(said)?;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(&at)
            .map_err(said)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Held(file))),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(said(e)),
        }
    }

    /// [`Rust::hold`], with another copy holding it an error.
    fn hold_or_say(&self) -> Result<Held, String> {
        self.hold()?.ok_or_else(|| ELSEWHERE.to_string())
    }

    /// The compiler the engine is given (`OJ_RUSTC`), once installed.
    pub fn rustc(&self) -> Option<PathBuf> {
        let host = host()?;
        let rustc = toolchain_rustc(&self.installed_dir(), host);
        rustc.is_file().then_some(rustc)
    }

    /// The state as the page gets it.
    pub fn shown(&self) -> RustShown {
        RustShown {
            state: self.state(),
            confined: self.confined(),
        }
    }

    pub fn state(&self) -> RustState {
        let mut now = self.now();
        if let Some(running) = &now.running {
            return RustState::Installing {
                fraction: running.fraction,
            };
        }
        if let Some(sentence) = &now.failed {
            return RustState::Failed {
                sentence: sentence.clone(),
            };
        }
        if self.rustc().is_none() {
            return RustState::Absent;
        }
        let bytes = *now
            .bytes
            .get_or_insert_with(|| folder_bytes(&self.installed_dir()));
        RustState::Installed {
            version: PINNED.into(),
            bytes,
        }
    }

    fn told(&self) {
        (self.tell)(&self.shown());
    }

    fn declined_file(&self) -> PathBuf {
        self.config.join(DECLINED_FILE)
    }

    /// Whether the person said no, and has not started an install from
    /// Settings since.
    pub fn declined(&self) -> bool {
        self.declined_file().is_file()
    }

    fn remember_declined(&self) {
        let _ = std::fs::create_dir_all(&self.config);
        if let Err(e) = std::fs::write(self.declined_file(), "no\n") {
            tracing::warn!(target: "core", "cannot remember the no to Rust: {e}");
        }
    }

    fn forget_declined(&self) {
        let _ = std::fs::remove_file(self.declined_file());
    }

    /// Ask the person in the system's dialog, and on a yes start the install
    /// on a thread of its own. `from_settings` only says whether a no given
    /// before stops the ask: the dialog is shown either way.
    pub fn begin(
        self: &Arc<Self>,
        from_settings: bool,
        ask: &dyn Ask,
        quickest: Duration,
    ) -> Result<RustSaid, String> {
        if self.now().running.is_some() {
            return Err("Rust is being installed already".into());
        }
        if self.rustc().is_some() {
            return Ok(RustSaid::Already);
        }
        if !from_settings && self.declined() {
            return Ok(RustSaid::Declined);
        }
        // Not asked while another copy of the app installs or removes.
        drop(self.hold_or_say()?);
        match allow::show(
            &install_dialog(self.confined()),
            ask,
            quickest,
            "another question is open",
        )? {
            Heard::Yes => {}
            Heard::Quick => return Ok(RustSaid::No),
            Heard::No => {
                self.remember_declined();
                return Ok(RustSaid::No);
            }
        }
        self.forget_declined();
        let held = self.hold_or_say()?;
        // Another copy of the app may have installed it while the person
        // read the dialog.
        if self.rustc().is_some() {
            return Ok(RustSaid::Already);
        }
        let stop = Arc::new(Stop::default());
        {
            let mut now = self.now();
            if now.running.is_some() {
                return Err("Rust is being installed already".into());
            }
            now.failed = None;
            now.running = Some(Running {
                stop: stop.clone(),
                fraction: 0.0,
                committed: false,
            });
        }
        self.told();
        let me = self.clone();
        // The lock is shared with the thread, so that when the thread cannot
        // be started (and its closure is dropped with its share) this call
        // still holds it through that install's cleanup.
        let held = Arc::new(Mutex::new(Some(held)));
        let in_thread = held.clone();
        let started = start_install(move || {
            me.install(&stop);
            // Held until the install has ended, renew included.
            drop(in_thread.lock().unwrap_or_else(|p| p.into_inner()).take());
        });
        if let Err(e) = started {
            self.finish(Err(format!("cannot start the install: {e}")));
        }
        drop(held);
        Ok(RustSaid::Yes)
    }

    /// Stop an install under way; what it made is removed. Decided under
    /// the same lock as the install's point of no return ([`Rust::commit`]):
    /// a cancel it answers `Cancelled` to is never put in place, and one
    /// that comes after that point is told it is too late.
    pub fn cancel(&self) -> RustCancel {
        match self.now().running.as_mut() {
            None => RustCancel::Nothing,
            Some(running) if running.committed => RustCancel::TooLate,
            Some(running) => {
                running.stop.stop();
                RustCancel::Cancelled
            }
        }
    }

    /// The install's point of no return: from here it is put in place and a
    /// cancel is too late; a cancel asked for before stops it here.
    fn commit(&self) -> Result<(), String> {
        match self.now().running.as_mut() {
            Some(running) if !running.stop.asked() => {
                running.committed = true;
                Ok(())
            }
            _ => Err(CANCELLED.into()),
        }
    }

    /// Ask the person in the system's dialog, and on a yes delete `rust/`.
    /// The engine starts again without it.
    pub fn remove(&self, ask: &dyn Ask, quickest: Duration) -> Result<RustSaid, String> {
        if self.now().running.is_some() {
            return Err("Rust is being installed: cancel the install instead".into());
        }
        let leaving = self.data.join(LEAVING);
        {
            let _held = self.hold_or_say()?;
            if !self.installed_dir().exists() {
                // A removal whose delete failed before is finished now.
                remove_all(&leaving)?;
                return Ok(RustSaid::Already);
            }
        }
        if allow::show(&remove_dialog(), ask, quickest, "another question is open")? != Heard::Yes {
            return Ok(RustSaid::No);
        }
        let _held = self.hold_or_say()?;
        if !self.installed_dir().exists() {
            // Another copy of the app removed it while the person read.
            remove_all(&leaving)?;
            return Ok(RustSaid::Already);
        }
        // Renamed first, so a removal that stops halfway never looks installed.
        let _ = remove_all(&leaving);
        std::fs::rename(self.installed_dir(), &leaving)
            .map_err(|e| format!("cannot remove Rust: {e}"))?;
        let removed = remove_all(&leaving);
        {
            let mut now = self.now();
            now.bytes = None;
            now.failed = None;
        }
        // Removed in Settings: the assistant does not offer it again unasked.
        self.remember_declined();
        self.told();
        (self.renew)();
        removed.map(|()| RustSaid::Yes)
    }

    /// Remove what a run of the app that stopped mid-install (or mid-removal)
    /// left behind: only while no copy of the app holds the lock, so what
    /// another copy is making stays.
    pub fn tidy(&self) {
        if self.now().running.is_some() {
            return;
        }
        if let Ok(Some(_held)) = self.hold() {
            let _ = remove_all(&self.installing_dir());
            let _ = remove_all(&self.data.join(LEAVING));
        }
    }

    fn set_fraction(&self, fraction: f64) {
        let changed = match self.now().running.as_mut() {
            Some(running) if (fraction - running.fraction).abs() >= 0.005 => {
                running.fraction = fraction;
                true
            }
            _ => false,
        };
        if changed {
            self.told();
        }
    }

    /// The end of an install: what it made is kept (`Ok`) or removed.
    fn finish(&self, result: Result<(), String>) {
        let ok = result.is_ok();
        if !ok {
            let _ = remove_all(&self.installing_dir());
        }
        {
            let mut now = self.now();
            let cancelled = now.running.take().is_some_and(|r| r.stop.asked());
            now.bytes = None;
            now.failed = match result {
                Err(_) if cancelled => None,
                Err(sentence) => Some(sentence),
                Ok(()) => None,
            };
        }
        self.told();
        if ok {
            (self.renew)();
        }
    }

    fn install(&self, cancel: &Stop) {
        let result = self.install_steps(cancel);
        if let Err(why) = &result {
            tracing::warn!(target: "core", "Rust was not installed: {why}");
        }
        self.finish(result);
    }

    fn install_steps(&self, cancel: &Stop) -> Result<(), String> {
        let host = host().ok_or("Rust cannot be installed on this system")?;
        let staging = self.installing_dir();
        remove_all(&staging)?;
        std::fs::create_dir_all(staging.join("tmp"))
            .map_err(|e| format!("cannot make {}: {e}", staging.display()))?;
        let installer = download_installer(&self.source, host, &staging, cancel, &|f| {
            self.set_fraction(f * DOWNLOADED)
        })?;
        run_installer(&installer, &staging, host, cancel, &|bytes| {
            let part = (bytes as f64 / EXPECTED_BYTES as f64).min(1.0);
            self.set_fraction(DOWNLOADED + part * (0.99 - DOWNLOADED));
        })?;
        let rustc = toolchain_rustc(&staging, host);
        check_rustc(&rustc)?;
        // Only the toolchain is used: not the installer, not rustup's proxies.
        for leftover in [
            installer.clone(),
            staging.join("tmp"),
            staging.join("cargo"),
            staging.join("rustup").join("downloads"),
            staging.join("rustup").join("tmp"),
        ] {
            remove_all(&leftover)?;
        }
        self.commit()?;
        let installed = self.installed_dir();
        if installed.exists() {
            // Another version, from an app before this one.
            let leaving = self.data.join(LEAVING);
            remove_all(&leaving)?;
            std::fs::rename(&installed, &leaving)
                .map_err(|e| format!("cannot replace the Rust installed before: {e}"))?;
            remove_all(&leaving)?;
        }
        std::fs::rename(&staging, &installed).map_err(|e| format!("cannot put Rust in place: {e}"))
    }
}

/// The toolchain's own compiler in an install folder.
pub(crate) fn toolchain_rustc(folder: &Path, host: &str) -> PathBuf {
    folder
        .join("rustup")
        .join("toolchains")
        .join(format!("{PINNED}-{host}"))
        .join("bin")
        .join(exe("rustc"))
}

/// The install's question; where the compiler is not fenced in
/// ([`engine_confines`]), it says so in one more line.
pub fn install_dialog(confined: bool) -> Dialog {
    let mut lines = vec![
        "For nodes the assistant writes in Rust. About 700 MB, from rust-lang.org.".into(),
        "Only the app's own folder changes. Remove it in Settings.".into(),
    ];
    if !confined {
        lines.push(NOT_FENCED.into());
    }
    Dialog {
        title: "Install Rust?".into(),
        lines,
    }
}

/// The install dialog's line where the compiler is not fenced in.
pub const NOT_FENCED: &str =
    "On this computer the Rust compiler is not fenced in yet: only allow nodes you trust.";

pub fn remove_dialog() -> Dialog {
    Dialog {
        title: "Remove Rust?".into(),
        lines: vec![
            "Nodes the assistant wrote in Rust stop building until it is installed again.".into(),
        ],
    }
}

fn stopped(cancel: &Stop) -> Result<(), String> {
    match cancel.asked() {
        true => Err(CANCELLED.into()),
        false => Ok(()),
    }
}

/// Delete a folder or file, if there; a few tries, as Windows may still hold
/// a file of a program that just ended.
fn remove_all(path: &Path) -> Result<(), String> {
    let mut last = None;
    for _ in 0..5 {
        let done = match std::fs::symlink_metadata(path) {
            Err(_) => return Ok(()),
            Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(path),
            Ok(_) => std::fs::remove_file(path),
        };
        match done {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err(format!(
        "cannot remove {}: {}",
        path.display(),
        last.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// The bytes the files in a folder take, a file linked twice counted once.
fn folder_bytes(dir: &Path) -> u64 {
    let mut seen = std::collections::HashSet::new();
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                #[cfg(unix)]
                let first = {
                    use std::os::unix::fs::MetadataExt;
                    seen.insert((meta.dev(), meta.ino()))
                };
                #[cfg(not(unix))]
                let first = seen.insert(entry.path());
                if first {
                    total += meta.len();
                }
            }
        }
    }
    total
}

/// The client every download uses: the source's scheme only, a redirect
/// only to the source's own host, and time limits.
fn client(source: &Source) -> Result<reqwest::Client, String> {
    let allowed = source.clone();
    reqwest::Client::builder()
        .https_only(source.https)
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() < 5 && allowed.allows(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .user_agent("openjammer")
        .build()
        .map_err(|e| format!("cannot download: {e}"))
}

/// Download `url` into `to`, at most `most` bytes: the SHA-256 of what was
/// written. `progress` hears the share done when the size is known.
async fn fetch(
    client: &reqwest::Client,
    source: &Source,
    url: &str,
    to: &mut dyn std::io::Write,
    most: u64,
    cancel: &Stop,
    progress: &dyn Fn(f64),
) -> Result<[u8; 32], String> {
    let said = |e: reqwest::Error| format!("cannot download {url}: {e}");
    let mut response = cancel
        .or_cancelled(client.get(url).send())
        .await?
        .map_err(said)?;
    if !source.allows(response.url()) {
        return Err(format!(
            "{url} led to {}, which is not {}",
            response.url(),
            source.host
        ));
    }
    if !response.status().is_success() {
        return Err(format!("cannot download {url}: {}", response.status()));
    }
    let size = response.content_length();
    if size.is_some_and(|n| n > most) {
        return Err(format!("{url} is larger than it should be"));
    }
    let mut hash = Sha256::new();
    let mut got = 0u64;
    while let Some(chunk) = cancel.or_cancelled(response.chunk()).await?.map_err(said)? {
        stopped(cancel)?;
        got += chunk.len() as u64;
        if got > most {
            return Err(format!("{url} is larger than it should be"));
        }
        hash.update(&chunk);
        to.write_all(&chunk)
            .map_err(|e| format!("cannot save the download: {e}"))?;
        if let Some(size) = size.filter(|n| *n > 0) {
            progress(got as f64 / size as f64);
        }
    }
    Ok(hash.finalize().into())
}

/// The SHA-256 a `.sha256` file publishes: its first word, 64 hex digits.
fn published_sum(text: &str) -> Result<[u8; 32], String> {
    let word = text.split_whitespace().next().unwrap_or_default();
    let mut sum = [0u8; 32];
    if word.len() != 64 || !word.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("the installer's published checksum could not be read".into());
    }
    for (i, byte) in sum.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&word[i * 2..i * 2 + 2], 16)
            .map_err(|_| "the installer's published checksum could not be read")?;
    }
    Ok(sum)
}

/// Download the installer and its published SHA-256 into `staging`: the
/// installer, ready to run, only when they match.
fn download_installer(
    source: &Source,
    host: &str,
    staging: &Path,
    cancel: &Stop,
    progress: &dyn Fn(f64),
) -> Result<PathBuf, String> {
    let url = source.installer_url(host);
    let part = staging.join(format!("{}.part", exe("rustup-init")));
    let installer = staging.join(exe("rustup-init"));
    let client = client(source)?;
    let (published, got) = tauri::async_runtime::block_on(async {
        let mut text = Vec::new();
        fetch(
            &client,
            source,
            &format!("{url}.sha256"),
            &mut text,
            MOST_SUM_BYTES,
            cancel,
            &|_| {},
        )
        .await?;
        let published = published_sum(&String::from_utf8_lossy(&text))?;
        let mut file = std::fs::File::create(&part)
            .map_err(|e| format!("cannot write {}: {e}", part.display()))?;
        let got = fetch(
            &client,
            source,
            &url,
            &mut file,
            MOST_INSTALLER_BYTES,
            cancel,
            progress,
        )
        .await?;
        file.sync_all()
            .map_err(|e| format!("cannot write {}: {e}", part.display()))?;
        Ok::<_, String>((published, got))
    })?;
    if got != published {
        let _ = std::fs::remove_file(&part);
        return Err(
            "the downloaded installer is not the one rust-lang.org published, so it was not run"
                .into(),
        );
    }
    std::fs::rename(&part, &installer)
        .map_err(|e| format!("cannot write {}: {e}", installer.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&installer, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("cannot make the installer runnable: {e}"))?;
    }
    Ok(installer)
}

/// The installer's arguments.
pub fn installer_args(host: &str) -> Vec<String> {
    [
        "-y",
        "--no-modify-path",
        "--profile",
        "minimal",
        "--default-toolchain",
        PINNED,
        "--default-host",
        host,
        "-t",
        "wasm32-unknown-unknown",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// The installer's whole environment: its homes, and its temporary and home
/// folders, all in `staging`; a proxy the person set; on Windows the system
/// folder, without which nothing reaches the network. Nothing else of the
/// app's environment (no `PATH`, no `RUSTUP_DIST_SERVER`).
pub fn installer_env(staging: &Path) -> Vec<(String, std::ffi::OsString)> {
    let mut env = vec![
        (
            "RUSTUP_HOME".into(),
            staging.join("rustup").into_os_string(),
        ),
        ("CARGO_HOME".into(), staging.join("cargo").into_os_string()),
        ("HOME".into(), staging.as_os_str().to_owned()),
        ("RUSTUP_TERM_COLOR".into(), "never".into()),
        ("RUSTUP_INIT_SKIP_PATH_CHECK".into(), "yes".into()),
    ];
    for temp in ["TMPDIR", "TEMP", "TMP"] {
        env.push((temp.into(), staging.join("tmp").into_os_string()));
    }
    if cfg!(windows) {
        env.push(("USERPROFILE".into(), staging.as_os_str().to_owned()));
    }
    let kept: &[&str] = &[
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "SYSTEMROOT",
        "SystemRoot",
        "WINDIR",
    ];
    for name in kept {
        if let Some(value) = std::env::var_os(name) {
            env.push((name.to_string(), value));
        }
    }
    env
}

/// Run the checked installer, no shell, and wait for it; `cancel` kills it.
/// `progress` hears the bytes in `staging` now and then.
fn run_installer(
    installer: &Path,
    staging: &Path,
    host: &str,
    cancel: &Stop,
    progress: &dyn Fn(u64),
) -> Result<(), String> {
    let mut command = Command::new(installer);
    command
        .args(installer_args(host))
        .env_clear()
        .envs(installer_env(staging))
        .current_dir(staging)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::process::die_with_parent(&mut command);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    // A file just written may be held open for a moment by a program another
    // thread of the app starts ("text file busy"): wait that out.
    let mut tries = 0;
    let mut child = loop {
        match command.spawn() {
            Err(e) if e.raw_os_error() == Some(26) && tries < 50 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(20));
            }
            started => break started.map_err(|e| format!("cannot start the installer: {e}"))?,
        }
    };
    #[cfg(windows)]
    let _job = super::job::JobObject::create_kill_on_close().filter(|job| job.assign(&child));
    let said = Arc::new(Mutex::new(Vec::<String>::new()));
    let readers: Vec<_> = [
        child
            .stdout
            .take()
            .map(|o| Box::new(o) as Box<dyn Read + Send>),
        child
            .stderr
            .take()
            .map(|e| Box::new(e) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    .map(|out| {
        let said = said.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let mut held = said.lock().unwrap_or_else(|p| p.into_inner());
                held.push(line);
                let over = held.len().saturating_sub(20);
                held.drain(..over);
            }
        })
    })
    .collect();
    let status = wait(&mut child, staging, cancel, progress);
    for reader in readers {
        let _ = reader.join();
    }
    let status = status?;
    if status.success() {
        return Ok(());
    }
    let held = said.lock().unwrap_or_else(|p| p.into_inner());
    let last = held
        .iter()
        .rev()
        .find(|l| l.contains("error"))
        .or(held.last())
        .map(|l| l.trim().trim_start_matches("error: ").to_string())
        .unwrap_or_else(|| status.to_string());
    Err(format!("the Rust installer stopped: {last}"))
}

fn wait(
    child: &mut Child,
    staging: &Path,
    cancel: &Stop,
    progress: &dyn Fn(u64),
) -> Result<std::process::ExitStatus, String> {
    let mut ticks = 0u32;
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(status);
        }
        if cancel.asked() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CANCELLED.into());
        }
        ticks += 1;
        if ticks.is_multiple_of(10) {
            progress(folder_bytes(staging));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The installed compiler runs, and is the pinned version.
fn check_rustc(rustc: &Path) -> Result<(), String> {
    let mut command = Command::new(rustc);
    command.arg("-V").env_clear().stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = command
        .output()
        .map_err(|_| "the installer did not make the Rust compiler it should have".to_string())?;
    let said = String::from_utf8_lossy(&out.stdout);
    match out.status.success() && said.starts_with(&format!("rustc {PINNED} ")) {
        true => Ok(()),
        false => Err(format!(
            "the installed compiler is not Rust {PINNED}: {}",
            said.trim()
        )),
    }
}

#[cfg(test)]
#[cfg(unix)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::AtomicUsize;
    use std::time::Instant;

    thread_local! {
        /// Whether [`start_install`] fails on this thread.
        pub(crate) static FAIL_START: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    /// What the stand-in server answers for a path: status line, extra
    /// headers, body.
    type Route = (String, String, String, Vec<u8>);

    /// A plain HTTP server on this computer that answers each path from a
    /// fixed list, and 404 for any other.
    pub(crate) fn serve(routes: Vec<Route>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut seen = Vec::new();
                let mut byte = [0u8; 1];
                while !seen.ends_with(b"\r\n\r\n") {
                    match stream.read(&mut byte) {
                        Ok(1) => seen.push(byte[0]),
                        _ => break,
                    }
                }
                let text = String::from_utf8_lossy(&seen);
                let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
                let (status, headers, body) = routes
                    .iter()
                    .find(|(p, ..)| *p == path)
                    .map(|(_, s, h, b)| (s.clone(), h.clone(), b.clone()))
                    .unwrap_or(("404 Not Found".into(), String::new(), Vec::new()));
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        port
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn host_now() -> &'static str {
        host().unwrap()
    }

    /// A stand-in `rustup-init`: it notes its arguments and environment in
    /// `log`, then makes the folders rustup makes, with a `rustc` that says
    /// it is the pinned version. `then` runs last (`exec sleep 30` to be
    /// cancelled, `exit 1` to fail).
    pub(crate) fn fake_installer(log: &Path, then: &str) -> Vec<u8> {
        let host = host_now();
        format!(
            r#"#!/bin/sh
printf '%s\n' "$@" > '{log}/args'
env > '{log}/env'
chain="$RUSTUP_HOME/toolchains/{PINNED}-{host}"
mkdir -p "$chain/bin" "$chain/lib/rustlib/wasm32-unknown-unknown/lib" "$CARGO_HOME/bin" "$RUSTUP_HOME/downloads"
printf '#!/bin/sh\necho "rustc {PINNED} (fake 2026-11-25)"\n' > "$chain/bin/rustc"
chmod +x "$chain/bin/rustc"
echo proxy > "$CARGO_HOME/bin/rustup"
head -c 4096 /dev/zero > "$chain/lib/rustlib/wasm32-unknown-unknown/lib/libstd.rlib"
echo "info: installing component 'rustc'" >&2
{then}
"#,
            log = log.display()
        )
        .into_bytes()
    }

    /// The installer and its sum (`sum` as published, `None` for the right
    /// one) at the path the app asks for.
    pub(crate) fn routes(installer: Vec<u8>, sum: Option<String>) -> Vec<Route> {
        let path = format!("/rustup/dist/{}/rustup-init", host_now());
        let sum = sum.unwrap_or_else(|| {
            let mut hash = Sha256::new();
            hash.update(&installer);
            format!("{} *./rustup-init\n", hex(&hash.finalize()))
        });
        vec![
            (
                format!("{path}.sha256"),
                "200 OK".into(),
                String::new(),
                sum.into_bytes(),
            ),
            (path, "200 OK".into(), String::new(), installer),
        ]
    }

    pub(crate) struct Answer {
        pub yes: bool,
        pub asked: AtomicUsize,
        /// Every dialog shown, in order.
        pub seen: Mutex<Vec<Dialog>>,
    }

    impl Ask for Answer {
        fn ask(&self, dialog: &Dialog) -> bool {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.seen.lock().unwrap().push(dialog.clone());
            self.yes
        }
    }

    pub(crate) fn answer(yes: bool) -> Answer {
        Answer {
            yes,
            asked: AtomicUsize::new(0),
            seen: Mutex::new(Vec::new()),
        }
    }

    pub(crate) struct Place {
        pub dir: PathBuf,
        pub rust: Arc<Rust>,
        pub told: Arc<Mutex<Vec<RustShown>>>,
        pub renewed: Arc<AtomicUsize>,
    }

    pub(crate) fn place(name: &str, confined: bool, routes: Vec<Route>) -> Place {
        let dir = super::super::process::tests::scratch(name);
        let port = serve(routes);
        let told = Arc::new(Mutex::new(Vec::new()));
        let renewed = Arc::new(AtomicUsize::new(0));
        let (t, r) = (told.clone(), renewed.clone());
        let rust = Rust::for_tests(
            dir.join("data"),
            dir.join("config"),
            confined,
            Source::local(port),
            Arc::new(move |shown: &RustShown| t.lock().unwrap().push(shown.clone())),
            Arc::new(move || {
                r.fetch_add(1, Ordering::SeqCst);
            }),
        );
        Place {
            dir,
            rust,
            told,
            renewed,
        }
    }

    /// The longest a test waits for an install to end.
    const PATIENCE: Duration = Duration::from_secs(60);

    /// The state once no install runs.
    pub(crate) fn settled(rust: &Rust) -> RustState {
        settled_by(rust, Instant::now() + PATIENCE)
    }

    fn settled_by(rust: &Rust, until: Instant) -> RustState {
        loop {
            let state = rust.state();
            if !matches!(state, RustState::Installing { .. }) || Instant::now() > until {
                return state;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// [`settled`], and then, by the same deadline, the page told that
    /// state and the engine started again `renews` times in all: the install
    /// tells and renews after it stopped counting as running.
    pub(crate) fn settled_at(at: &Place, renews: usize) -> RustState {
        let until = Instant::now() + PATIENCE;
        let state = settled_by(&at.rust, until);
        loop {
            let told = at.told.lock().unwrap().last().map(|s| s.state.clone());
            let renewed = at.renewed.load(Ordering::SeqCst);
            if (told.as_ref() == Some(&state) && renewed == renews) || Instant::now() > until {
                return state;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn turn() -> std::sync::MutexGuard<'static, ()> {
        super::super::allow::tests::TURN
            .lock()
            .unwrap_or_else(|p| p.into_inner())
    }

    /// What is in a folder, but the lock file, which stays by design.
    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .map(|d| {
                d.filter_map(Result::ok)
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|name| name != LOCK)
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    #[test]
    fn an_install_downloads_checks_runs_and_puts_the_toolchain_in_place() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-good-log");
        let at = place(
            "rust-good",
            true,
            routes(fake_installer(&log_dir, "exit 0"), None),
        );
        assert_eq!(at.rust.state(), RustState::Absent);
        assert_eq!(at.rust.rustc(), None);
        let yes = answer(true);
        assert_eq!(
            at.rust.begin(false, &yes, Duration::ZERO),
            Ok(RustSaid::Yes)
        );
        let state = settled_at(&at, 1);
        let RustState::Installed { version, bytes } = &state else {
            panic!("{state:?}");
        };
        assert_eq!(version, PINNED);
        assert!(*bytes >= 4096, "{bytes}");
        // The toolchain's own compiler, in the app's folder.
        let rustc = at.rust.rustc().unwrap();
        assert_eq!(
            rustc,
            at.dir
                .join("data/rust/rustup/toolchains")
                .join(format!("{PINNED}-{}", host_now()))
                .join("bin/rustc")
        );
        // Only the toolchain is kept: no installer, no proxies, no staging.
        assert_eq!(entries(&at.dir.join("data")), ["rust"]);
        assert_eq!(entries(&at.dir.join("data/rust")), ["rustup"]);
        assert_eq!(entries(&at.dir.join("data/rust/rustup")), ["toolchains"]);
        // Its arguments, and an environment of its own, all in the staging folder.
        let args = std::fs::read_to_string(log_dir.join("args")).unwrap();
        assert_eq!(args.lines().collect::<Vec<_>>(), installer_args(host_now()));
        assert!(args.contains("--no-modify-path\n"));
        let env = std::fs::read_to_string(log_dir.join("env")).unwrap();
        let staging = at.dir.join("data/rust-installing");
        for want in [
            format!("RUSTUP_HOME={}", staging.join("rustup").display()),
            format!("CARGO_HOME={}", staging.join("cargo").display()),
            format!("HOME={}", staging.display()),
            format!("TMPDIR={}", staging.join("tmp").display()),
        ] {
            assert!(env.lines().any(|l| l == want), "{want} not in {env}");
        }
        for name in env.lines().filter_map(|l| l.split('=').next()) {
            assert!(
                !matches!(
                    name,
                    "PATH" | "RUSTUP_DIST_SERVER" | "RUSTUP_UPDATE_ROOT" | "USER"
                ),
                "{name} reached the installer"
            );
        }
        // The page heard it go, and the engine was started again once.
        let told: Vec<RustState> = at
            .told
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.state.clone())
            .collect();
        assert!(matches!(told.first(), Some(RustState::Installing { .. })));
        assert_eq!(told.last(), Some(&state));
        assert_eq!(at.renewed.load(Ordering::SeqCst), 1);
        // Installed: asking again shows nothing.
        let again = answer(true);
        assert_eq!(
            at.rust.begin(false, &again, Duration::ZERO),
            Ok(RustSaid::Already)
        );
        assert_eq!(again.asked.load(Ordering::SeqCst), 0);
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    #[test]
    fn an_installer_that_is_not_the_published_one_is_never_run() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-sum-log");
        let wrong = format!("{} *./rustup-init\n", "ab".repeat(32));
        let at = place(
            "rust-sum",
            true,
            routes(fake_installer(&log_dir, "exit 0"), Some(wrong)),
        );
        assert_eq!(
            at.rust.begin(false, &answer(true), Duration::ZERO),
            Ok(RustSaid::Yes)
        );
        let state = settled_at(&at, 0);
        assert_eq!(
            state,
            RustState::Failed {
                sentence: "the downloaded installer is not the one rust-lang.org published, so it was not run".into()
            }
        );
        assert!(!log_dir.join("args").exists(), "the installer ran");
        assert!(
            entries(&at.dir.join("data")).is_empty(),
            "{:?}",
            entries(&at.dir.join("data"))
        );
        assert_eq!(at.rust.rustc(), None);
        assert_eq!(at.renewed.load(Ordering::SeqCst), 0);
        // A sum that is not one is refused as well.
        let log2 = super::super::process::tests::scratch("rust-sum2-log");
        let at2 = place(
            "rust-sum2",
            true,
            routes(fake_installer(&log2, "exit 0"), Some("<html>".into())),
        );
        at2.rust
            .begin(false, &answer(true), Duration::ZERO)
            .unwrap();
        assert!(
            matches!(settled_at(&at2, 0), RustState::Failed { sentence } if sentence.contains("checksum")),
        );
        assert!(!log2.join("args").exists());
        for dir in [&at.dir, &log_dir, &at2.dir, &log2] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_download_that_leads_elsewhere_or_is_too_large_is_refused() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-elsewhere-log");
        let mut sent = routes(fake_installer(&log_dir, "exit 0"), None);
        // The installer moved to another host (`localhost` is not `127.0.0.1`).
        let path = sent[1].0.clone();
        sent[1] = (
            path.clone(),
            "302 Found".into(),
            format!("Location: http://localhost:1{path}\r\n"),
            Vec::new(),
        );
        let at = place("rust-elsewhere", true, sent);
        at.rust.begin(false, &answer(true), Duration::ZERO).unwrap();
        let state = settled_at(&at, 0);
        assert!(matches!(&state, RustState::Failed { .. }), "{state:?}");
        assert!(!log_dir.join("args").exists());
        assert!(entries(&at.dir.join("data")).is_empty());

        // A published sum longer than a sum is.
        let mut big = routes(fake_installer(&log_dir, "exit 0"), None);
        big[0].3 = vec![b'a'; 4096];
        let at2 = place("rust-too-big", true, big);
        at2.rust
            .begin(false, &answer(true), Duration::ZERO)
            .unwrap();
        let state = settled_at(&at2, 0);
        assert!(
            matches!(&state, RustState::Failed { sentence } if sentence.contains("larger than it should be")),
            "{state:?}"
        );
        assert!(!log_dir.join("args").exists());
        for dir in [&at.dir, &at2.dir, &log_dir] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn a_failed_installer_leaves_nothing_and_says_why() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-fail-log");
        let at = place(
            "rust-fail",
            true,
            routes(
                fake_installer(
                    &log_dir,
                    "echo 'error: could not download component' >&2; exit 1",
                ),
                None,
            ),
        );
        at.rust.begin(false, &answer(true), Duration::ZERO).unwrap();
        assert_eq!(
            settled_at(&at, 0),
            RustState::Failed {
                sentence: "the Rust installer stopped: could not download component".into()
            }
        );
        assert!(log_dir.join("args").exists());
        assert!(entries(&at.dir.join("data")).is_empty());
        // Trying again is allowed, and a failure is not a no.
        assert!(!at.rust.declined());
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    #[test]
    fn a_cancelled_install_is_stopped_and_removed() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-cancel-log");
        let at = place(
            "rust-cancel",
            true,
            routes(fake_installer(&log_dir, "exec sleep 30"), None),
        );
        at.rust.begin(false, &answer(true), Duration::ZERO).unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        while !log_dir.join("args").exists() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        // Wait for the folders it makes before the sleep.
        std::thread::sleep(Duration::from_millis(300));
        assert!(matches!(at.rust.state(), RustState::Installing { .. }));
        assert!(at
            .dir
            .join("data/rust-installing/rustup/toolchains")
            .is_dir());
        // A second install or a removal is refused meanwhile.
        assert!(at.rust.begin(true, &answer(true), Duration::ZERO).is_err());
        assert!(at.rust.remove(&answer(true), Duration::ZERO).is_err());
        let began = Instant::now();
        assert_eq!(at.rust.cancel(), RustCancel::Cancelled);
        assert_eq!(settled_at(&at, 0), RustState::Absent);
        assert!(
            began.elapsed() < Duration::from_secs(10),
            "the installer was not stopped"
        );
        assert!(entries(&at.dir.join("data")).is_empty());
        assert_eq!(at.renewed.load(Ordering::SeqCst), 0);
        assert!(!at.rust.declined(), "a cancel is not a no");
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    #[test]
    fn remove_asks_then_deletes_the_folder_and_the_engine_starts_without_it() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-remove-log");
        let at = place(
            "rust-remove",
            true,
            routes(fake_installer(&log_dir, "exit 0"), None),
        );
        // Nothing installed: nothing to ask.
        let nothing = answer(true);
        assert_eq!(
            at.rust.remove(&nothing, Duration::ZERO),
            Ok(RustSaid::Already)
        );
        assert_eq!(nothing.asked.load(Ordering::SeqCst), 0);
        at.rust.begin(true, &answer(true), Duration::ZERO).unwrap();
        assert!(matches!(settled_at(&at, 1), RustState::Installed { .. }));
        // A no keeps it.
        assert_eq!(
            at.rust.remove(&answer(false), Duration::ZERO),
            Ok(RustSaid::No)
        );
        assert!(at.rust.rustc().is_some());
        // A quick yes keeps it too.
        assert_eq!(
            at.rust.remove(&answer(true), Duration::from_secs(3600)),
            Ok(RustSaid::No)
        );
        assert!(at.rust.rustc().is_some());
        let renewed = at.renewed.load(Ordering::SeqCst);
        assert_eq!(
            at.rust.remove(&answer(true), Duration::ZERO),
            Ok(RustSaid::Yes)
        );
        assert_eq!(at.rust.state(), RustState::Absent);
        assert_eq!(at.rust.rustc(), None);
        assert!(entries(&at.dir.join("data")).is_empty());
        assert_eq!(at.renewed.load(Ordering::SeqCst), renewed + 1);
        assert_eq!(
            at.told.lock().unwrap().last().map(|s| &s.state),
            Some(&RustState::Absent)
        );
        // Removed by the person: the assistant does not offer it again unasked.
        assert!(at.rust.declined());
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    #[test]
    fn a_lock_let_go_is_free_though_a_starting_program_has_a_copy_of_the_file() {
        let at = place("rust-lock-copy", true, routes(Vec::new(), None));
        let held = at.rust.hold().unwrap().unwrap();
        // What a process has between its start and its program.
        let copy = held.0.try_clone().unwrap();
        assert!(at.rust.hold().unwrap().is_none());
        drop(held);
        assert!(at.rust.hold().unwrap().is_some());
        drop(copy);
        std::fs::remove_dir_all(&at.dir).unwrap();
    }

    #[test]
    fn a_no_is_remembered_until_the_person_starts_it_from_settings() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-no-log");
        let at = place(
            "rust-no",
            true,
            routes(fake_installer(&log_dir, "exit 0"), None),
        );
        // A yes too quick to have been read is no yes, and not remembered.
        let quick = answer(true);
        assert_eq!(
            at.rust.begin(false, &quick, Duration::from_secs(3600)),
            Ok(RustSaid::No)
        );
        assert_eq!(quick.asked.load(Ordering::SeqCst), 1);
        assert!(!at.rust.declined());
        // A no is.
        let no = answer(false);
        assert_eq!(at.rust.begin(false, &no, Duration::ZERO), Ok(RustSaid::No));
        assert!(at.rust.declined());
        assert!(at.dir.join("config").join(DECLINED_FILE).is_file());
        // The assistant asking again gets `declined`, with no dialog.
        let again = answer(true);
        assert_eq!(
            at.rust.begin(false, &again, Duration::ZERO),
            Ok(RustSaid::Declined)
        );
        assert_eq!(again.asked.load(Ordering::SeqCst), 0);
        // Settings shows the dialog; a no there keeps the no.
        let settings_no = answer(false);
        assert_eq!(
            at.rust.begin(true, &settings_no, Duration::ZERO),
            Ok(RustSaid::No)
        );
        assert_eq!(settings_no.asked.load(Ordering::SeqCst), 1);
        assert!(at.rust.declined());
        // A yes there installs, and forgets the no.
        assert_eq!(
            at.rust.begin(true, &answer(true), Duration::ZERO),
            Ok(RustSaid::Yes)
        );
        assert!(!at.rust.declined());
        assert!(matches!(settled_at(&at, 1), RustState::Installed { .. }));
        // Nothing was installed before the yes.
        assert_eq!(at.renewed.load(Ordering::SeqCst), 1);
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    #[test]
    fn where_the_compiler_is_not_fenced_in_the_dialog_says_so_and_rust_installs() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-unfenced-log");
        let at = place(
            "rust-unfenced",
            false,
            routes(fake_installer(&log_dir, "exit 0"), None),
        );
        assert_eq!(
            serde_json::to_value(at.rust.shown()).unwrap(),
            serde_json::json!({ "state": "absent", "confined": false })
        );
        let yes = answer(true);
        assert_eq!(
            at.rust.begin(false, &yes, Duration::ZERO),
            Ok(RustSaid::Yes)
        );
        assert_eq!(yes.seen.lock().unwrap().as_slice(), [install_dialog(false)]);
        assert!(matches!(settled_at(&at, 1), RustState::Installed { .. }));
        assert!(at.rust.rustc().is_some());
        assert!(at.told.lock().unwrap().iter().all(|s| !s.confined));
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    /// The install's thread cannot be started: the install fails with that
    /// sentence, and the lock every copy of the app takes is still held while
    /// that install is cleaned up and the page is told, then let go.
    #[test]
    fn an_install_whose_thread_cannot_start_keeps_the_lock_through_its_cleanup() {
        let _turn = turn();
        let held_when_told = Arc::new(Mutex::new(Vec::new()));
        let dir = super::super::process::tests::scratch("rust-no-thread");
        let data = dir.join("data");
        let (seen, lock) = (held_when_told.clone(), data.join(LOCK));
        let rust = Rust::for_tests(
            data.clone(),
            dir.join("config"),
            true,
            Source::local(1),
            Arc::new(move |shown: &RustShown| {
                // Another copy of the app tries the lock as each state is told.
                let file = std::fs::OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(false)
                    .open(&lock)
                    .unwrap();
                let held = matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock));
                seen.lock().unwrap().push((shown.state.clone(), held));
            }),
            Arc::new(|| {}),
        );
        // A half install a run before left behind: this one's cleanup takes it.
        std::fs::create_dir_all(data.join(INSTALLING).join("tmp")).unwrap();
        FAIL_START.with(|f| f.set(true));
        let said = rust.begin(false, &answer(true), Duration::ZERO);
        FAIL_START.with(|f| f.set(false));
        assert_eq!(said, Ok(RustSaid::Yes));
        let failed = RustState::Failed {
            sentence: "cannot start the install: no thread for it".into(),
        };
        assert_eq!(rust.state(), failed);
        assert_eq!(
            held_when_told.lock().unwrap().as_slice(),
            [
                (RustState::Installing { fraction: 0.0 }, true),
                (failed, true),
            ],
            "the lock is held until the failed install was cleaned up and told"
        );
        assert!(!data.join(INSTALLING).exists());
        // And let go afterwards.
        assert!(rust.hold().unwrap().is_some());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A second copy of the app, on the same folders: its cleanup at launch
    /// leaves what the first is installing, and it neither installs nor
    /// removes meanwhile; once the first is done, its cleanup runs again.
    #[test]
    fn another_copy_of_the_app_leaves_an_install_under_way_alone() {
        let _turn = turn();
        let log_dir = super::super::process::tests::scratch("rust-copies-log");
        let first = place(
            "rust-copies",
            true,
            routes(fake_installer(&log_dir, "exec sleep 30"), None),
        );
        first
            .rust
            .begin(false, &answer(true), Duration::ZERO)
            .unwrap();
        let staging = first.dir.join("data").join(INSTALLING);
        let until = Instant::now() + Duration::from_secs(30);
        while !log_dir.join("args").exists() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(staging.is_dir());
        let second = Rust::for_tests(
            first.dir.join("data"),
            first.dir.join("config"),
            true,
            Source::local(1),
            Arc::new(|_| {}),
            Arc::new(|| {}),
        );
        second.tidy();
        assert!(
            staging.is_dir(),
            "the second copy removed the first's install"
        );
        let asked = answer(true);
        assert_eq!(
            second.begin(true, &asked, Duration::ZERO),
            Err(ELSEWHERE.to_string())
        );
        assert_eq!(asked.asked.load(Ordering::SeqCst), 0, "asked for nothing");
        std::fs::create_dir_all(first.dir.join("data").join(INSTALLED)).unwrap();
        assert_eq!(
            second.remove(&asked, Duration::ZERO),
            Err(ELSEWHERE.to_string())
        );
        std::fs::remove_dir(first.dir.join("data").join(INSTALLED)).unwrap();
        assert_eq!(first.rust.cancel(), RustCancel::Cancelled);
        assert_eq!(settled_at(&first, 0), RustState::Absent);
        // Left behind by a copy that ended mid-install: cleaned up now.
        std::fs::create_dir_all(&staging).unwrap();
        second.tidy();
        assert!(!staging.exists());
        std::fs::remove_dir_all(&first.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
    }

    /// A removal whose delete failed left `rust-removing/`: asking again
    /// deletes it before it says there is nothing to remove.
    #[test]
    fn remove_finishes_a_removal_that_stopped_halfway() {
        let _turn = turn();
        let at = place("rust-leftover", true, Vec::new());
        let leaving = at.dir.join("data").join(LEAVING);
        std::fs::create_dir_all(leaving.join("rustup/toolchains")).unwrap();
        std::fs::write(leaving.join("rustup/toolchains/x"), "x").unwrap();
        let asked = answer(true);
        assert_eq!(
            at.rust.remove(&asked, Duration::ZERO),
            Ok(RustSaid::Already)
        );
        assert_eq!(asked.asked.load(Ordering::SeqCst), 0);
        assert!(!leaving.exists());
        std::fs::remove_dir_all(&at.dir).unwrap();
    }

    /// A cancel and the install's point of no return are decided under one
    /// lock: before it, the install never commits; after it, the cancel is
    /// told it is too late.
    #[test]
    fn a_cancel_is_bound_to_the_point_of_no_return() {
        let at = place("rust-commit", true, Vec::new());
        assert_eq!(at.rust.cancel(), RustCancel::Nothing);
        let running = |committed: bool| Running {
            stop: Arc::new(Stop::default()),
            fraction: 0.5,
            committed,
        };
        at.rust.now().running = Some(running(false));
        assert_eq!(at.rust.cancel(), RustCancel::Cancelled);
        assert_eq!(at.rust.commit(), Err(CANCELLED.to_string()));
        at.rust.now().running = Some(running(false));
        assert_eq!(at.rust.commit(), Ok(()));
        assert_eq!(at.rust.cancel(), RustCancel::TooLate);
        let now = at.rust.now();
        let stop = &now.running.as_ref().unwrap().stop;
        assert!(!stop.asked(), "a cancel too late stops nothing");
        drop(now);
        assert_eq!(
            serde_json::to_value(RustCancel::TooLate).unwrap(),
            "too-late"
        );
        std::fs::remove_dir_all(&at.dir).unwrap();
    }

    /// A server that stops sending mid-download: Cancel ends the install at
    /// once, not when the network gives up.
    #[test]
    fn a_cancel_stops_a_download_that_hangs() {
        let _turn = turn();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let hanging = Arc::new(AtomicBool::new(false));
        let seen = hanging.clone();
        std::thread::spawn(move || {
            let mut kept = Vec::new();
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    match stream.read(&mut byte) {
                        Ok(1) => head.push(byte[0]),
                        _ => break,
                    }
                }
                let text = String::from_utf8_lossy(&head).into_owned();
                if text.contains(".sha256") {
                    let body = format!("{} *./rustup-init\n", "ab".repeat(32));
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                } else {
                    // A part of what it promised, then nothing.
                    let _ = stream
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\nsome bytes");
                    let _ = stream.flush();
                    seen.store(true, Ordering::SeqCst);
                    kept.push(stream);
                }
            }
        });
        let at = place("rust-hang", true, Vec::new());
        let rust = Rust::for_tests(
            at.dir.join("data"),
            at.dir.join("config"),
            true,
            Source::local(port),
            Arc::new(|_| {}),
            Arc::new(|| {}),
        );
        rust.begin(false, &answer(true), Duration::ZERO).unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        while !hanging.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(300));
        assert!(matches!(rust.state(), RustState::Installing { .. }));
        let began = Instant::now();
        assert_eq!(rust.cancel(), RustCancel::Cancelled);
        assert_eq!(settled(&rust), RustState::Absent);
        assert!(
            began.elapsed() < Duration::from_secs(5),
            "the download was not stopped: {:?}",
            began.elapsed()
        );
        assert!(entries(&at.dir.join("data")).is_empty());
        std::fs::remove_dir_all(&at.dir).unwrap();
    }

    #[test]
    fn the_state_is_said_as_the_page_reads_it() {
        assert_eq!(
            serde_json::to_value(RustShown {
                state: RustState::Installing { fraction: 0.5 },
                confined: true
            })
            .unwrap(),
            serde_json::json!({ "state": "installing", "fraction": 0.5, "confined": true })
        );
        assert_eq!(
            serde_json::to_value(RustState::Installing { fraction: 0.5 }).unwrap(),
            serde_json::json!({ "state": "installing", "fraction": 0.5 })
        );
        assert_eq!(
            serde_json::to_value(RustState::Installed {
                version: PINNED.into(),
                bytes: 7
            })
            .unwrap(),
            serde_json::json!({ "state": "installed", "version": PINNED, "bytes": 7 })
        );
        assert_eq!(
            serde_json::to_value(RustState::Failed {
                sentence: "x".into()
            })
            .unwrap(),
            serde_json::json!({ "state": "failed", "sentence": "x" })
        );
        assert_eq!(
            serde_json::to_value(RustSaid::Declined).unwrap(),
            "declined"
        );
        assert_eq!(
            serde_json::to_value(RustState::Absent).unwrap()["state"],
            "absent"
        );
    }

    #[test]
    fn a_published_sum_is_read_with_or_without_a_name() {
        let sum = "dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13";
        let read = published_sum(&format!("{sum} *./rustup-init\n")).unwrap();
        assert_eq!(hex(&read), sum);
        assert_eq!(published_sum(sum).unwrap(), read);
        assert!(published_sum("").is_err());
        assert!(published_sum(&sum[1..]).is_err());
        assert!(published_sum(&format!("{}zz", &sum[2..])).is_err());
    }

    #[test]
    fn only_the_official_host_over_https_is_reached() {
        let official = Source::official();
        let ok = |u: &str| official.allows(&reqwest::Url::parse(u).unwrap());
        assert!(ok("https://static.rust-lang.org/rustup/dist/x/rustup-init"));
        assert!(!ok("http://static.rust-lang.org/rustup/dist/x/rustup-init"));
        assert!(!ok("https://static.rust-lang.org.evil.example/x"));
        assert!(!ok("https://evil.example/static.rust-lang.org"));
        assert_eq!(
            official.installer_url("x86_64-unknown-linux-gnu"),
            "https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init"
        );
    }

    #[test]
    fn the_dialog_says_the_owners_words() {
        let words = install_dialog(true);
        assert_eq!(words.title, "Install Rust?");
        assert_eq!(
            words.lines,
            [
                "For nodes the assistant writes in Rust. About 700 MB, from rust-lang.org.",
                "Only the app's own folder changes. Remove it in Settings."
            ]
        );
        // Where the compiler is not fenced in, one short line more says so.
        let unfenced = install_dialog(false);
        assert_eq!(unfenced.title, words.title);
        assert_eq!(unfenced.lines[..2], words.lines[..]);
        assert_eq!(
            unfenced.lines[2..],
            ["On this computer the Rust compiler is not fenced in yet: only allow nodes you trust."]
        );
    }

    /// The page and the dialog follow the engine's own answer: `yes` only
    /// from an engine that says it, asked as a build is.
    #[test]
    fn whether_the_compiler_is_fenced_in_is_the_engines_answer() {
        let dir = super::super::process::tests::scratch("rust-confines");
        let engine = |name: &str, body: &str| {
            super::super::process::tests::script(&dir, name, &format!("{body}\n"))
        };
        let says_yes = engine(
            "yes.sh",
            r#"[ "$1 $2" = "__compile --can-confine" ] && [ -z "$HOME" ] && echo yes"#,
        );
        let says_no = engine("no.sh", "echo no");
        let older = engine(
            "older.sh",
            "echo 'oj __compile is run by oj itself' >&2; exit 2",
        );
        let linux = cfg!(target_os = "linux");
        assert_eq!(engine_confines(&says_yes), linux);
        assert!(!engine_confines(&says_no));
        assert!(!engine_confines(&older));
        assert!(!engine_confines(&dir.join("not-there")));
        // Not fenced in until the engine was asked; then its answer stays.
        let rust = Rust::new(
            dir.join("data"),
            dir.join("config"),
            Arc::new(|_| {}),
            Arc::new(|| {}),
        );
        assert!(!rust.shown().confined);
        rust.learn_confined(&says_yes);
        rust.learn_confined(&says_no);
        assert_eq!(rust.shown().confined, linux);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
