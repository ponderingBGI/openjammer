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
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::allow::{self, Ask, Dialog, Heard};

/// Whether the engine fences in the compiler on this system: on Linux
/// `oj __compile` runs it under Landlock and seccomp
/// (`core/oj/src/confine.rs`). macOS and Windows offer Rust nodes too, with
/// the compiler not fenced in yet, and the install dialog says so. On a Linux
/// kernel before 6.2 the engine finds it cannot fence it in, and says so in
/// its own words; this is the system's answer, not the kernel's.
pub const CONFINED: bool = cfg!(target_os = "linux");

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
/// ([`CONFINED`]).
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

/// An install under way.
struct Running {
    cancel: Arc<AtomicBool>,
    fraction: f64,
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
    /// [`CONFINED`], or a test's.
    confined: bool,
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
            confined,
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
            confined: CONFINED,
            source: Source::official(),
            now: Mutex::new(Now::default()),
            tell,
            renew,
        })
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
            confined: self.confined,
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
        match allow::show(
            &install_dialog(self.confined),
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
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut now = self.now();
            if now.running.is_some() {
                return Err("Rust is being installed already".into());
            }
            now.failed = None;
            now.running = Some(Running {
                cancel: cancel.clone(),
                fraction: 0.0,
            });
        }
        self.told();
        let me = self.clone();
        let started = std::thread::Builder::new()
            .name("oj-rust-install".into())
            .spawn(move || me.install(&cancel));
        if let Err(e) = started {
            self.finish(Err(format!("cannot start the install: {e}")));
        }
        Ok(RustSaid::Yes)
    }

    /// Stop an install under way; what it made is removed. Nothing to stop
    /// is no error.
    pub fn cancel(&self) {
        if let Some(running) = &self.now().running {
            running.cancel.store(true, Ordering::SeqCst);
        }
    }

    /// Ask the person in the system's dialog, and on a yes delete `rust/`.
    /// The engine starts again without it.
    pub fn remove(&self, ask: &dyn Ask, quickest: Duration) -> Result<RustSaid, String> {
        if self.now().running.is_some() {
            return Err("Rust is being installed: cancel the install instead".into());
        }
        if !self.installed_dir().exists() {
            return Ok(RustSaid::Already);
        }
        if allow::show(&remove_dialog(), ask, quickest, "another question is open")? != Heard::Yes {
            return Ok(RustSaid::No);
        }
        // Renamed first, so a removal that stops halfway never looks installed.
        let leaving = self.data.join(LEAVING);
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
    /// left behind.
    pub fn tidy(&self) {
        if self.now().running.is_none() {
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
            let cancelled = now
                .running
                .take()
                .is_some_and(|r| r.cancel.load(Ordering::SeqCst));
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

    fn install(&self, cancel: &AtomicBool) {
        let result = self.install_steps(cancel);
        if let Err(why) = &result {
            tracing::warn!(target: "core", "Rust was not installed: {why}");
        }
        self.finish(result);
    }

    fn install_steps(&self, cancel: &AtomicBool) -> Result<(), String> {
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
        stopped(cancel)?;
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
/// ([`CONFINED`]), it says so in one more line.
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

fn stopped(cancel: &AtomicBool) -> Result<(), String> {
    match cancel.load(Ordering::SeqCst) {
        true => Err("the install was cancelled".into()),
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
    cancel: &AtomicBool,
    progress: &dyn Fn(f64),
) -> Result<[u8; 32], String> {
    let said = |e: reqwest::Error| format!("cannot download {url}: {e}");
    let mut response = client.get(url).send().await.map_err(said)?;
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
    while let Some(chunk) = response.chunk().await.map_err(said)? {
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
    cancel: &AtomicBool,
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
    cancel: &AtomicBool,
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
    let _job = crate::ai::JobObject::create_kill_on_close().filter(|job| job.assign(&child));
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
    cancel: &AtomicBool,
    progress: &dyn Fn(u64),
) -> Result<std::process::ExitStatus, String> {
    let mut ticks = 0u32;
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(status);
        }
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("the install was cancelled".into());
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

    /// The state once no install runs.
    pub(crate) fn settled(rust: &Rust) -> RustState {
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            let state = rust.state();
            if !matches!(state, RustState::Installing { .. }) || Instant::now() > until {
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

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .map(|d| {
                d.filter_map(Result::ok)
                    .map(|e| e.file_name().to_string_lossy().into_owned())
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
        let state = settled(&at.rust);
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
        let state = settled(&at.rust);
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
            matches!(settled(&at2.rust), RustState::Failed { sentence } if sentence.contains("checksum")),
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
        let state = settled(&at.rust);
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
        let state = settled(&at2.rust);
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
            settled(&at.rust),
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
        at.rust.cancel();
        assert_eq!(settled(&at.rust), RustState::Absent);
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
        assert!(matches!(settled(&at.rust), RustState::Installed { .. }));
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
        assert!(matches!(settled(&at.rust), RustState::Installed { .. }));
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
        assert!(matches!(settled(&at.rust), RustState::Installed { .. }));
        assert!(at.rust.rustc().is_some());
        assert!(at.told.lock().unwrap().iter().all(|s| !s.confined));
        std::fs::remove_dir_all(&at.dir).unwrap();
        std::fs::remove_dir_all(&log_dir).unwrap();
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
        // Linux fences it in; macOS and Windows do not yet.
        assert_eq!(CONFINED, cfg!(target_os = "linux"));
    }
}
