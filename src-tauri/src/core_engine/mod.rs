//! The desktop app's engine: the core (`core/`), in its own process.
//!
//! The app starts `oj serve <patch> --ws 127.0.0.1:0 --play` under a
//! [`Supervisor`], opens its window on `index.html?core=1&desktop=1`, and hands
//! the page the engine's door (address and word) over IPC: the
//! `core_engine_status` command and the `core-engine` event, which also brings
//! the new door after a restart. The engine stops when the app does.
//!
//! The page can ask to open or start a project, which the person chooses in the
//! system's folder chooser; it never names a path itself. It can ask to allow a
//! generator, which the person answers in the system's own dialog ([`allow`]).
//! It can write a written kind's two files beside the served patch ([`write`])
//! and ask to allow that kind in the same sort of dialog; it names no path.
//! It can hand over plugins dropped on it ([`plugin`]), which are installed
//! after a yes in such a dialog; it names no place.
//! It can ask to install the Rust compiler for nodes the assistant writes in
//! Rust ([`rust`]), which the person answers in the system's dialog too; the
//! engine is then started with `OJ_RUSTC` naming it.

pub mod allow;
pub mod audio;
mod download;
pub mod fetch_plugin;
#[cfg(windows)]
mod job;
#[cfg(target_os = "linux")]
mod keeper;
pub mod locate;
pub mod plugin;
pub mod process;
pub mod rust;
#[cfg(target_os = "linux")]
mod scope;
pub mod starters;
pub mod supervisor;
pub mod write;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager};

pub use locate::{launch_from, Launch};
use process::EngineSpec;
use supervisor::{EngineStatus, Policy, Stamped, Supervisor};

/// The event that carries every change of [`EngineStatus`] to the page.
pub const EVENT: &str = "core-engine";

/// The page the main window opens. It mirrors the browser's
/// `?core=1`; `desktop=1` says the door comes from the app, not the address.
pub const CORE_PAGE: &str = "index.html?core=1&desktop=1";

/// Names the sound device instead of the default one (`null` plays nothing,
/// for machines without a sound card).
pub const DEVICE_ENV: &str = "OPENJAMMER_CORE_DEVICE";

/// Hears every change of the engine's status.
type OnStatus = Arc<dyn Fn(&Stamped) + Send + Sync>;

/// The app's hold on the core, kept as Tauri state.
pub struct CoreState {
    /// Set once a patch is served; until then (no patch could be chosen at
    /// launch) the next project the person picks starts it.
    supervisor: Mutex<Option<Supervisor>>,
    /// The core found, when it was.
    files: Option<locate::CoreFiles>,
    /// Why there is no engine (no `oj` found, no patch).
    unavailable: Option<String>,
    /// Whether `oj` was found. It can be, and the core still not be made
    /// ready (the shipped kinds could not be copied): that is not "missing".
    found: bool,
    /// The file that remembers the project last served.
    remember: Option<PathBuf>,
    /// Where a new person's first project lives.
    documents: PathBuf,
    on_status: OnStatus,
    policy: Policy,
    /// `OPENJAMMER_CORE_DEVICE`, read once.
    device: Option<OsString>,
    /// The file that remembers the person's sound choice.
    audio: Option<PathBuf>,
    /// The Rust the app installs in its own folder, when it has one.
    rust: Option<Arc<rust::Rust>>,
}

impl CoreState {
    fn supervisor(&self) -> std::sync::MutexGuard<'_, Option<Supervisor>> {
        self.supervisor.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Supervise an engine serving `patch` (one that was never started, or
    /// another one now).
    fn serve(&self, patch: PathBuf) -> Result<(), String> {
        let mut held = self.supervisor();
        if let Some(supervisor) = held.as_ref() {
            supervisor.switch(patch);
            return Ok(());
        }
        let files = self
            .files
            .as_ref()
            .ok_or_else(|| self.unavailable.clone().unwrap_or_default())?;
        let on_status = self.on_status.clone();
        let remember_at = self.remember.clone();
        *held = Some(Supervisor::start(
            spec(
                files,
                patch,
                self.device.clone(),
                self.audio.clone(),
                self.rustc(),
            ),
            self.policy,
            Box::new(move |status| {
                remember_served(remember_at.as_deref(), &status.status);
                on_status(status);
            }),
        ));
        Ok(())
    }

    /// The compiler the engine is given (`OJ_RUSTC`): the one the app
    /// installed, when it is installed; otherwise none, and the engine's
    /// environment is as it was.
    fn rustc(&self) -> Option<PathBuf> {
        self.rust.as_ref().and_then(|rust| rust.rustc())
    }

    /// Start the engine again with the compiler as it is now (installed or
    /// removed). An engine not started yet starts with it anyway. The
    /// compiler is looked up while the supervisor is held, and sent before it
    /// is let go: of an install's renew and a removal's, the one that looked
    /// last reaches the engine last.
    fn renew(&self) {
        let Some(files) = &self.files else {
            return;
        };
        let held = self.supervisor();
        if let Some(supervisor) = held.as_ref() {
            let env = spec(
                files,
                PathBuf::new(),
                self.device.clone(),
                self.audio.clone(),
                self.rustc(),
            )
            .env;
            supervisor.renew(env);
        }
    }

    /// Whether a take is being recorded or a transport rolls, as the engine
    /// says in its `audio` line: a restart for the compiler waits for that.
    /// An engine that is not running, or cannot say, is not waited for.
    fn taking(&self) -> bool {
        match self.status().status {
            EngineStatus::Running { patch, .. } => audio::ask(Path::new(&patch), "audio")
                .and_then(|lines| audio::in_use(&lines))
                .is_ok_and(|now| now.recording > 0 || now.rolling > 0),
            _ => false,
        }
    }

    /// [`CoreState::renew`] now, unless a take is being recorded or a
    /// transport rolls ([`CoreState::taking`]): then nothing is done, and the
    /// answer is false.
    fn renew_unless_taking(&self) -> bool {
        if self.taking() {
            return false;
        }
        self.renew();
        true
    }

    /// Stop the engine; the app is closing.
    pub fn stop(&self) {
        if let Some(supervisor) = self.supervisor().as_ref() {
            supervisor.stop();
        }
    }

    /// Whether the engine is in use: sound reached the card in the last two
    /// seconds, a take is being recorded or a transport rolls, as it says in
    /// its `audio` line. An engine that is starting, or cannot be asked, is
    /// taken to be in use: a held note beats a glitch. One that is stopped,
    /// or gave up, is not.
    pub fn in_use(&self) -> bool {
        match self.status().status {
            EngineStatus::GaveUp { .. }
            | EngineStatus::Stopped { .. }
            | EngineStatus::Missing { .. } => false,
            EngineStatus::Running { patch, .. } => audio::ask(Path::new(&patch), "audio")
                .and_then(|lines| audio::in_use(&lines))
                .map_or_else(
                    |why| {
                        tracing::warn!(target: "core", "cannot ask the engine whether it plays: {why}");
                        true
                    },
                    |now| now.busy(),
                ),
            EngineStatus::Starting { .. } | EngineStatus::Restarting { .. } => true,
        }
    }

    fn status(&self) -> Stamped {
        let reason = self.unavailable.clone().unwrap_or_default();
        match (self.supervisor().as_ref(), &self.files) {
            (Some(supervisor), _) => supervisor.status(),
            // No program to start: nothing the page can retry.
            (None, None) if !self.found => Stamped {
                seq: 0,
                status: EngineStatus::Missing {
                    patch: String::new(),
                    reason,
                },
            },
            // The core is there but could not be made ready, or no patch
            // could be served at launch: the reason is said.
            (None, _) => Stamped {
                seq: 0,
                status: EngineStatus::GaveUp {
                    patch: String::new(),
                    attempts: 0,
                    reason,
                    safe: false,
                },
            },
        }
    }

    fn switch(&self, patch: PathBuf) -> Result<String, String> {
        self.serve(patch.clone())?;
        Ok(patch.display().to_string())
    }

    /// Serve a patch, or only name it: with `serve` false the page has the
    /// engine that runs go on to it (`next`), so that what plays is not cut.
    fn found(&self, patch: PathBuf, serve: bool) -> Result<String, String> {
        if serve {
            return self.switch(patch);
        }
        Ok(patch.display().to_string())
    }

    fn restart(&self, safe: bool) -> Result<(), String> {
        if let Some(supervisor) = self.supervisor().as_ref() {
            if safe {
                supervisor.restart_safe();
            } else {
                supervisor.restart();
            }
            return Ok(());
        }
        if self.files.is_none() {
            return Err(self.unavailable.clone().unwrap_or_default());
        }
        // No patch could be served at launch: try the default project, made
        // when missing, as a first run does.
        let patch = locate::patch_in(&locate::default_project(&self.documents), true)?;
        self.serve(patch)
    }
}

/// A project is remembered for the next launch once it serves, not when it
/// is asked for: one that never ran must not replace one that did.
fn remember_served(file: Option<&Path>, status: &EngineStatus) {
    if let (Some(file), EngineStatus::Running { patch, .. }) = (file, status) {
        remember(file, Path::new(patch));
        remember_recent(&recent_file(file), Path::new(patch));
    }
}

/// How many projects have a sheet among the songs: more than a person makes in
/// years, for one that fell off the list could be found by its folder only.
const RECENT: usize = 200;

/// The list of recent projects lives beside the file that remembers the last.
fn recent_file(last: &Path) -> PathBuf {
    last.with_file_name("core-recent-projects")
}

/// The projects served lately, the last first: one patch a line, those that
/// are still there.
fn recent(file: &Path) -> Vec<PathBuf> {
    let mut there = remembered(file);
    there.retain(|patch| patch.is_file());
    there
}

/// The same with those whose drive is not plugged in: they are among the songs
/// again when it is.
fn remembered(file: &Path) -> Vec<PathBuf> {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let mut seen = Vec::<PathBuf>::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let patch = PathBuf::from(line);
        if (patch.is_file() || drive_is_away(&patch)) && !seen.contains(&patch) {
            seen.push(patch);
        }
    }
    seen
}

/// Whether nothing is where the project's folder lay: a drive that is out
/// leaves no folder, or an empty one. Beside a project that was deleted or
/// moved there is something still.
fn drive_is_away(patch: &Path) -> bool {
    let Some(beside) = patch.parent().and_then(Path::parent) else {
        return false;
    };
    std::fs::read_dir(beside).map_or(true, |mut entries| entries.next().is_none())
}

fn remember_recent(file: &Path, patch: &Path) {
    let mut list = vec![patch.to_path_buf()];
    list.extend(remembered(file).into_iter().filter(|p| p != patch));
    list.truncate(RECENT);
    if remembered(file) == list {
        return;
    }
    let text: Vec<String> = list.iter().map(|p| p.display().to_string()).collect();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(file, text.join("\n") + "\n") {
        tracing::warn!(target: "core", "cannot remember the recent projects: {e}");
    }
}

/// The files of a served project an export copies: every file and folder
/// beside the patch whose name starts with the patch's own (its layout, logs,
/// pins, stored bytes, plugin copies, frozen kinds) but its two doors (`.ws`
/// and `.sock`: where a running engine listens, with the word that lets a
/// client in) and where its song is just now (`.left`), and the `kinds/`
/// folder beside it.
fn project_parts(patch: &Path) -> Result<Vec<PathBuf>, String> {
    let dir = patch.parent().ok_or("the patch has no folder")?;
    let name = patch
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("the patch has no name")?;
    let running = [".ws", ".sock", ".left"].map(|end| format!("{name}{end}"));
    let mut parts: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| format!("cannot read {}: {e}", dir.display()))?
        .filter_map(Result::ok)
        .filter(|entry| {
            let file = entry.file_name();
            let file = file.to_string_lossy();
            (file == name || file.starts_with(&format!("{name}.")))
                && !running.iter().any(|its| file == *its)
        })
        .map(|entry| entry.path())
        .collect();
    let kinds = dir.join("kinds");
    if kinds.is_dir() {
        parts.push(kinds);
    }
    parts.sort();
    Ok(parts)
}

fn copy_all(from: &Path, to: &Path) -> Result<(), String> {
    if from.is_dir() {
        std::fs::create_dir_all(to).map_err(|e| format!("cannot make {}: {e}", to.display()))?;
        for entry in std::fs::read_dir(from)
            .map_err(|e| format!("cannot read {}: {e}", from.display()))?
            .filter_map(Result::ok)
        {
            copy_all(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else if from.is_file() {
        std::fs::copy(from, to)
            .map(|_| ())
            .map_err(|e| format!("cannot copy {}: {e}", from.display()))
    } else {
        // A socket or a pipe is nothing an export can carry.
        Ok(())
    }
}

/// A new folder named `name` inside `into`, or `name 2` and so on where that
/// is taken. Each name is taken by making it (`create_dir` fails on one that
/// is there), so two exports at once never share a folder.
fn fresh_folder(into: &Path, name: &str) -> Result<PathBuf, String> {
    for n in 1..1000 {
        let folder = into.join(if n == 1 {
            name.to_string()
        } else {
            format!("{name} {n}")
        });
        match std::fs::create_dir(&folder) {
            Ok(()) => return Ok(folder),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("cannot make {}: {e}", folder.display())),
        }
    }
    Err(format!(
        "{} has no free folder name for {name}",
        into.display()
    ))
}

/// Copy a served project into a new folder inside `into`, named after the
/// patch (`<name>`, else `<name> 2`, ...): never over anything. Returns the
/// new folder; the patch in it is `<name>.oj`, so it opens as a project.
fn export_project(patch: &Path, into: &Path) -> Result<PathBuf, String> {
    let stem = patch
        .file_stem()
        .and_then(|n| n.to_str())
        .ok_or("the patch has no name")?;
    let parts = project_parts(patch)?;
    // A folder the export copies cannot hold the copy: it would copy itself
    // into itself until the disk is full.
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let inside = real(into);
    if let Some(part) = parts
        .iter()
        .filter(|part| part.is_dir())
        .find(|part| inside.starts_with(real(part)))
    {
        return Err(format!(
            "{} is inside {}, which the export copies: choose a folder outside the project's own folders",
            into.display(),
            part.display()
        ));
    }
    let folder = fresh_folder(into, stem)?;
    let made = folder
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(stem)
        .to_string();
    let name = patch
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    for part in parts {
        let file = part
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        // `song.oj.layout` in a folder `song 2` is `song 2.oj.layout`.
        let target = match file.strip_prefix(name) {
            Some(rest) => format!("{made}.oj{rest}"),
            None => file.to_string(),
        };
        copy_all(&part, &folder.join(target))?;
    }
    Ok(folder)
}

/// Bring the core up during `setup`: find the core, choose the patch, and
/// start supervising the engine. Never fails the app: a core that cannot be
/// found is said on the page, which offers to try again.
pub fn setup(app: &tauri::App, launch: &Launch) -> CoreState {
    let resources = app.path().resource_dir().ok();
    let remember_at = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("core-last-project"));
    let audio_at = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(AUDIO_FILE));
    let documents = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .unwrap_or_else(|_| std::env::temp_dir());

    let places = locate::Places {
        env_oj: std::env::var_os("OPENJAMMER_OJ").map(PathBuf::from),
        env_oj_home: std::env::var_os("OJ_HOME").map(PathBuf::from),
        env_prebuilt: std::env::var_os("OJ_PREBUILT").map(PathBuf::from),
        env_sounds: std::env::var_os("OJ_SOUNDS").map(PathBuf::from),
        // Tauri puts sidecars beside the app's own program on every system.
        exe_dir: std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
        resources,
        dev_core: locate::dev_core(),
    };
    let handle = app.handle().clone();
    let on_status: OnStatus = Arc::new(move |status| {
        let _ = handle.emit(EVENT, status);
    });
    let rust = rust_setup(app);
    let unavailable = |files: Option<locate::CoreFiles>, found: bool, reason: String| {
        tracing::error!(target: "core", "there is no engine to start: {reason}");
        CoreState {
            supervisor: Mutex::new(None),
            files,
            unavailable: Some(reason),
            found,
            remember: remember_at.clone(),
            documents: documents.clone(),
            on_status: on_status.clone(),
            policy: Policy::default(),
            device: std::env::var_os(DEVICE_ENV),
            audio: audio_at.clone(),
            rust: rust.clone(),
        }
    };
    let mut files = match locate::find_core(&places) {
        Ok(files) => files,
        Err(reason) => return unavailable(None, false, reason),
    };
    // Installed kinds are read-only; `oj` keeps its builds beside them.
    let installed = places.resources.as_ref().map(|r| r.join("core"));
    if places.env_oj_home.is_none() && files.oj_home.is_some() && files.oj_home == installed {
        let mirrored = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())
            .and_then(|data| {
                locate::mirror_shipped(&installed.clone().unwrap_or_default(), &data.join("core"))
            });
        match mirrored {
            Ok(home) => files.oj_home = Some(home),
            Err(reason) => return unavailable(None, true, reason),
        }
    }
    // Whether the compiler is fenced in here is the engine's answer.
    if let Some(rust) = &rust {
        rust.learn_confined(&files.oj);
    }
    let patch = match first_patch(launch, remember_at.as_deref(), &documents) {
        Ok(patch) => patch,
        // The core is there: the person can still pick a project.
        Err(reason) => return unavailable(Some(files), true, reason),
    };
    tracing::info!(
        target: "core",
        oj = %files.oj.display(),
        patch = %patch.display(),
        "serving the patch"
    );
    // An app that crashed left its engine playing: this one plays instead.
    #[cfg(target_os = "linux")]
    if let Some(last) = remember_at.as_deref().and_then(last_served)
        && last != patch
    {
        keeper::Keeper::end_left(&last);
    }
    let state = CoreState {
        supervisor: Mutex::new(None),
        files: Some(files),
        unavailable: None,
        found: true,
        remember: remember_at,
        documents,
        on_status,
        policy: Policy::default(),
        device: std::env::var_os(DEVICE_ENV),
        audio: audio_at,
        rust,
    };
    if let Err(reason) = state.serve(patch) {
        tracing::error!(target: "core", "there is no engine to start: {reason}");
    }
    state
}

/// The app's Rust: in its local data folder, its remembered no in its config
/// folder. Each change is told to the page ([`rust::EVENT`]); an install or a
/// removal starts the engine again with the compiler as it is now.
fn rust_setup(app: &tauri::App) -> Option<Arc<rust::Rust>> {
    let data = app.path().app_local_data_dir().ok()?;
    let config = app.path().app_config_dir().ok()?;
    let tell_to = app.handle().clone();
    let renew_in = app.handle().clone();
    // Whether a restart waits for a take or a transport to end: it reads
    // the compiler when it restarts, so one waiting is enough.
    let waiting = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let rust = rust::Rust::new(
        data,
        config,
        Arc::new(move |shown| {
            let _ = tell_to.emit(rust::EVENT, shown);
        }),
        Arc::new(move || renew_when_free(&renew_in, &waiting)),
    );
    // What an app that stopped mid-install left.
    rust.tidy();
    Some(rust)
}

/// Start the engine again for the compiler, now, or once no take is being
/// recorded and no transport rolls: a restart ends a take and a render. Any
/// number of asks while one waits are that one.
fn renew_when_free(app: &tauri::AppHandle, waiting: &Arc<std::sync::atomic::AtomicBool>) {
    use std::sync::atomic::Ordering;
    if waiting.load(Ordering::SeqCst) {
        return;
    }
    let Some(core) = app.try_state::<CoreState>() else {
        return;
    };
    if core.renew_unless_taking() || waiting.swap(true, Ordering::SeqCst) {
        return;
    }
    tracing::info!(target: "core", "the engine starts again with the compiler once the take or transport ends");
    let (app, still) = (app.clone(), waiting.clone());
    let spawned = std::thread::Builder::new()
        .name("oj-rust-renew".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some(core) = app.try_state::<CoreState>() else {
                still.store(false, Ordering::SeqCst);
                return;
            };
            if !core.taking() {
                // Let go first: an ask from now on is not taken for this one.
                still.store(false, Ordering::SeqCst);
                core.renew();
                return;
            }
        });
    if spawned.is_err() {
        waiting.store(false, Ordering::SeqCst);
        core.renew();
    }
}

/// What a new default project holds: keys, a synth and the speakers, as in a page.
const START: &str = include_str!("../../../core/examples/start.oj");

/// The patch a launch serves: the one named on the command line, else the
/// project served last, else the default project (made when missing).
fn first_patch(
    launch: &Launch,
    remembered: Option<&Path>,
    documents: &Path,
) -> Result<PathBuf, String> {
    if let Some(named) = &launch.patch {
        return locate::patch_in(named, true);
    }
    match remembered.and_then(last_served) {
        Some(patch) => Ok(patch),
        None => {
            let project = locate::default_project(documents);
            let new = !project.exists();
            let patch = locate::patch_in(&project, true)?;
            if new {
                std::fs::write(&patch, START)
                    .map_err(|e| format!("cannot write {}: {e}", patch.display()))?;
            }
            Ok(patch)
        }
    }
}

/// The project served last, as `file` remembers it, when it is still there.
fn last_served(file: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(file).ok()?;
    Some(PathBuf::from(text.trim())).filter(|patch| patch.is_file())
}

fn remember(file: &Path, patch: &Path) {
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(file, patch.display().to_string()) {
        tracing::warn!(target: "core", "cannot remember the project: {e}");
    }
}

/// How the engine is started: `--play` on the default device, then on the
/// sound the person chose last ([`audio`]), or on the device named in
/// `OPENJAMMER_CORE_DEVICE`, which overrides the choice; with the shipped
/// kinds and plugin host the app found.
fn spec(
    files: &locate::CoreFiles,
    patch: PathBuf,
    device: Option<OsString>,
    audio: Option<PathBuf>,
    rustc: Option<PathBuf>,
) -> EngineSpec {
    let (args, audio) = match device.filter(|d| !d.is_empty()) {
        Some(device) => (vec!["--device".into(), device], None),
        // No card, or not the chosen one, is no reason not to start.
        None => (vec!["--play".into(), "--or-default".into()], audio),
    };
    let mut env = Vec::new();
    if let Some(home) = &files.oj_home {
        env.push(("OJ_HOME".into(), home.clone().into_os_string()));
    }
    if let Some(host) = &files.plughost {
        env.push(("OJ_PLUGHOST".into(), host.clone().into_os_string()));
    }
    if let Some(video) = &files.video {
        env.push(("OJ_VIDEO".into(), video.clone().into_os_string()));
    }
    if let Some(link) = &files.link {
        env.push(("OJ_LINK".into(), link.clone().into_os_string()));
    }
    if let Some(prebuilt) = &files.prebuilt {
        env.push(("OJ_PREBUILT".into(), prebuilt.clone().into_os_string()));
    }
    if let Some(sounds) = &files.sounds {
        env.push(("OJ_SOUNDS".into(), sounds.clone().into_os_string()));
    }
    // Only the compiler the app installed; without one the engine finds the
    // `rustc` on its path, as before.
    if let Some(rustc) = rustc {
        env.push(("OJ_RUSTC".into(), rustc.into_os_string()));
    }
    EngineSpec {
        oj: files.oj.clone(),
        patch,
        // This computer only; the engine refuses anything else as well.
        ws: "127.0.0.1:0".into(),
        args,
        env,
        // The first start compiles the patch's kinds.
        ready_within: Duration::from_secs(180),
        audio,
    }
}

/// The file in the app's config folder that remembers the sound choice.
pub const AUDIO_FILE: &str = "core-audio.json";

/// The sound the person chose last, which the next engine
/// starts on.
#[tauri::command]
pub fn core_audio_choice(state: tauri::State<'_, CoreState>) -> audio::AudioChoice {
    state
        .audio
        .as_deref()
        .map(audio::remembered)
        .unwrap_or_default()
}

/// Remember the sound the person chose in the Audio tab, for the next start
/// of the engine. The running engine was already moved there by the page.
#[tauri::command]
pub fn core_audio_remember(
    state: tauri::State<'_, CoreState>,
    choice: audio::AudioChoice,
) -> Result<(), String> {
    let file = state
        .audio
        .as_deref()
        .ok_or("the app has no folder to remember settings in")?;
    audio::remember(file, &choice)
}

/// What the engine is doing now; the page asks once and then follows the
/// `core-engine` event.
#[tauri::command]
pub fn core_engine_status(state: tauri::State<'_, CoreState>) -> Stamped {
    state.status()
}

/// Start the engine again now, counting from zero (after it gave up). With
/// `safe`, in Safe Mode: `oj serve --safe`, which starts no plugin host and
/// no worker program, for a patch that crashes the engine. The page chooses
/// nothing else: the patch, the program and every other argument stay the
/// app's.
#[tauri::command]
pub fn core_engine_restart(
    state: tauri::State<'_, CoreState>,
    safe: Option<bool>,
) -> Result<(), String> {
    state.restart(safe.unwrap_or(false))
}

/// A project the app served before.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct RecentProject {
    /// The patch's name, without `.oj`.
    pub name: String,
    /// The patch file.
    pub patch: String,
}

/// A project as it is kept, for the page to draw it without serving it.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct Kept {
    pub patch: String,
    /// Where the cards stand, and the song: empty for a project without.
    pub layout: String,
    pub song: String,
}

impl Kept {
    /// The patch, with what lies beside it under its name.
    fn read(patch: &Path) -> Result<Kept, String> {
        let beside = |ending: &str| {
            let mut name = patch.as_os_str().to_owned();
            name.push(ending);
            std::fs::read_to_string(name).unwrap_or_default()
        };
        Ok(Kept {
            patch: std::fs::read_to_string(patch)
                .map_err(|e| format!("cannot read {}: {e}", patch.display()))?,
            layout: beside(".layout"),
            song: beside(".song"),
        })
    }
}

/// What the page shows of projects: the recent ones and the default one.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Projects {
    /// The projects served lately, the last first.
    pub recent: Vec<RecentProject>,
    /// The default project's patch, which Close goes back to.
    pub default: String,
}

impl CoreState {
    fn recent(&self) -> Vec<PathBuf> {
        self.remember
            .as_deref()
            .map(|file| recent(&recent_file(file)))
            .unwrap_or_default()
    }

    fn projects(&self) -> Projects {
        let folder = locate::default_project(&self.documents);
        let default = locate::patch_in(&folder, false)
            .unwrap_or_else(|_| folder.join(format!("{}.oj", locate::folder_name(&folder))));
        Projects {
            recent: self
                .recent()
                .into_iter()
                .map(|patch| RecentProject {
                    name: patch
                        .file_stem()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    patch: patch.display().to_string(),
                })
                .collect(),
            default: default.display().to_string(),
        }
    }

    /// The patch of a project of the recent list; a path the app did not
    /// list is refused, so the page never names a file of its own.
    fn listed(&self, patch: &str) -> Result<PathBuf, String> {
        let asked = PathBuf::from(patch);
        if !self.recent().contains(&asked) {
            return Err(format!("{patch} is not among the recent projects"));
        }
        locate::patch_in(&asked, false)
    }

    /// Serve a project from the recent list again.
    fn open_recent(&self, patch: &str) -> Result<String, String> {
        self.switch(self.listed(patch)?)
    }

    /// The patch served now, if any.
    fn served(&self) -> Option<PathBuf> {
        let patch = match self.status().status {
            EngineStatus::Starting { patch, .. }
            | EngineStatus::Running { patch, .. }
            | EngineStatus::Restarting { patch, .. }
            | EngineStatus::GaveUp { patch, .. }
            | EngineStatus::Stopped { patch }
            | EngineStatus::Missing { patch, .. } => patch,
        };
        Some(PathBuf::from(patch)).filter(|p| p.is_file())
    }
}

/// The projects among the songs, and the default project.
#[tauri::command]
pub fn core_projects(state: tauri::State<'_, CoreState>) -> Projects {
    state.projects()
}

/// Serve a project from the recent list.
#[tauri::command]
pub fn core_open_recent(
    state: tauri::State<'_, CoreState>,
    patch: String,
) -> Result<String, String> {
    state.open_recent(&patch)
}

/// The files of a project from the recent list, to draw it.
#[tauri::command]
pub fn core_look(state: tauri::State<'_, CoreState>, patch: String) -> Result<Kept, String> {
    Kept::read(&state.listed(&patch)?)
}

/// The files a starter set makes a project of.
#[tauri::command]
pub fn core_look_at_starter(starter: String) -> Result<Kept, String> {
    starters::look(&starter)
}

/// Make a new project, plain (`song`) or of a starter set, in
/// `<Documents>/OpenJammer`, and serve it, or only name it
/// ([`CoreState::found`]).
#[tauri::command]
pub fn core_new_starter(
    state: tauri::State<'_, CoreState>,
    starter: String,
    serve: bool,
) -> Result<String, String> {
    let projects = locate::default_project(&state.documents);
    let projects = projects.parent().unwrap_or(&state.documents);
    state.found(starters::make(&starter, projects)?, serve)
}

/// Copy the served project into a new folder inside one the person picks in
/// the system's chooser. The answer is that folder, or `None` when the person
/// cancelled.
#[tauri::command]
pub async fn core_export_project(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let patch = state.served().ok_or("no project is served")?;
    let start = state.documents.clone();
    let ask = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        ask.dialog()
            .file()
            .set_title("Choose where to export the project")
            .set_directory(start)
            .blocking_pick_folder()
            .and_then(|picked| picked.into_path().ok())
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(into) = picked else {
        return Ok(None);
    };
    export_project(&patch, &into).map(|folder| Some(folder.display().to_string()))
}

/// The rendered file a page may have copied out: a file named by its hash
/// (64 hex digits) directly in the served patch's folder of stored bytes,
/// `<patch>.blobs`. Anything else is refused, so the page can copy nothing
/// but a render (or another stored file) of the patch it is served. The hash
/// alone names it too: a page knows a take by nothing else.
fn rendered_file(patch: &Path, file: &Path) -> Result<PathBuf, String> {
    let mut blobs = patch.as_os_str().to_owned();
    blobs.push(".blobs");
    let blobs = std::fs::canonicalize(PathBuf::from(blobs))
        .map_err(|_| "the patch has no folder of stored bytes".to_string())?;
    let file = std::fs::canonicalize(if file.components().count() == 1 {
        blobs.join(file)
    } else {
        file.to_path_buf()
    })
    .map_err(|_| format!("there is no rendered file at {}", file.display()))?;
    let named = file
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.len() == 64 && n.bytes().all(|b| b.is_ascii_hexdigit()));
    if !named || file.parent() != Some(blobs.as_path()) || !file.is_file() {
        return Err(format!(
            "{} is not a file in the patch's folder of stored bytes",
            file.display()
        ));
    }
    Ok(file)
}

/// A rendered file's name as the save dialog offers it: no folders.
fn save_name(name: &str) -> String {
    let plain: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':'))
        .collect();
    let plain = plain.trim().trim_start_matches('.').to_string();
    if plain.is_empty() {
        "song.wav".into()
    } else {
        plain
    }
}

/// Copy a song the served engine rendered (`rendered ... "<path>"`) to where
/// the person chooses in the system's save dialog. Only a file of the served
/// patch's `<patch>.blobs` folder is copied. The answer is the place it was
/// copied to, or `None` when the person cancelled.
#[tauri::command]
pub async fn core_save_render(
    app: tauri::AppHandle,
    file: String,
    name: String,
) -> Result<Option<String>, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let patch = state.served().ok_or("no project is served")?;
    let from = rendered_file(&patch, Path::new(&file))?;
    let name = save_name(&name);
    let extension = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("wav")
        .to_string();
    let start = state.documents.clone();
    let ask = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        ask.dialog()
            .file()
            .set_title("Save as")
            .set_directory(start)
            .set_file_name(name)
            .add_filter(extension.to_uppercase(), &[extension.as_str()])
            .blocking_save_file()
            .and_then(|picked| picked.into_path().ok())
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(to) = picked else {
        return Ok(None);
    };
    copy_render(&from, &to)?;
    Ok(Some(to.display().to_string()))
}

/// One rendered file the page asks to have copied out, and its name there.
#[derive(serde::Deserialize)]
pub struct SaveRender {
    file: String,
    name: String,
}

/// A file the page made itself, to go beside rendered ones: the notes of a song,
/// or the words of a project.
#[derive(serde::Deserialize)]
pub struct WrittenFile {
    name: String,
    base64: String,
}

impl WrittenFile {
    fn bytes(&self) -> Result<Vec<u8>, String> {
        use base64::prelude::{Engine, BASE64_STANDARD};
        BASE64_STANDARD
            .decode(&self.base64)
            .map_err(|e| format!("{} did not arrive whole: {e}", self.name))
    }
}

/// Copy several files the served engine rendered (a song and each of its
/// tracks) into a new folder named `folder`, inside one the person picks in
/// the system's chooser. As [`core_save_render`], only files of the served
/// patch's `<patch>.blobs` folder are copied. The answer is the new folder, or
/// `None` when the person cancelled.
#[tauri::command]
pub async fn core_save_renders(
    app: tauri::AppHandle,
    files: Vec<SaveRender>,
    written: Vec<WrittenFile>,
    folder: String,
) -> Result<Option<String>, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let patch = state.served().ok_or("no project is served")?;
    let files = files
        .iter()
        .map(|one| {
            Ok((
                rendered_file(&patch, Path::new(&one.file))?,
                save_name(&one.name),
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let start = state.documents.clone();
    let ask = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let picked = ask
            .dialog()
            .file()
            .set_title("Choose where to save the exported files")
            .set_directory(start)
            .blocking_pick_folder()
            .and_then(|picked| picked.into_path().ok());
        let Some(into) = picked else {
            return Ok(None);
        };
        let made = copy_renders(&files, &into, &save_name(&folder))?;
        for one in &written {
            let to = made.join(save_name(&one.name));
            std::fs::write(&to, one.bytes()?)
                .map_err(|e| format!("could not write {}: {e}", to.display()))?;
        }
        Ok(Some(made.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Save one file that is a zip of others (a DAWproject): `written` by the page,
/// and `files` of the served patch's `<patch>.blobs` folder, as in
/// [`core_save_render`]. A name is a path in the zip. The answer is the place
/// it was saved at, or `None` when the person cancelled.
#[tauri::command]
pub async fn core_save_packed(
    app: tauri::AppHandle,
    files: Vec<SaveRender>,
    written: Vec<WrittenFile>,
    name: String,
) -> Result<Option<String>, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let patch = state.served().ok_or("no project is served")?;
    let files = files
        .into_iter()
        .map(|one| Ok((rendered_file(&patch, Path::new(&one.file))?, one.name)))
        .collect::<Result<Vec<_>, String>>()?;
    let start = state.documents.clone();
    let ask = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let picked = ask
            .dialog()
            .file()
            .set_title("Save the exported song")
            .set_directory(start)
            .set_file_name(save_name(&name))
            .blocking_save_file()
            .and_then(|picked| picked.into_path().ok());
        let Some(to) = picked else {
            return Ok(None);
        };
        pack(&files, &written, &to)?;
        Ok(Some(to.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Zip files into `to`: the words first and packed, sounds as they are, for
/// they hardly pack. It is made beside `to` and takes its place once it is
/// whole, so a full disk leaves the file that was there.
fn pack(files: &[(PathBuf, String)], written: &[WrittenFile], to: &Path) -> Result<(), String> {
    use zip::{write::SimpleFileOptions, CompressionMethod};
    let mut part = to.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let make = || -> Result<(), String> {
        let cannot = |e: &dyn std::fmt::Display| format!("could not write {}: {e}", to.display());
        let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(
            std::fs::File::create(&part).map_err(|e| cannot(&e))?,
        ));
        for one in written {
            zip.start_file(&one.name, SimpleFileOptions::default())
                .map_err(|e| cannot(&e))?;
            std::io::Write::write_all(&mut zip, &one.bytes()?).map_err(|e| cannot(&e))?;
        }
        for (from, name) in files {
            let mut sound = std::fs::File::open(from).map_err(|e| cannot(&e))?;
            let size = sound.metadata().map_err(|e| cannot(&e))?.len();
            let as_it_is = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)
                .large_file(size >= u64::from(u32::MAX));
            zip.start_file(name, as_it_is).map_err(|e| cannot(&e))?;
            std::io::copy(&mut sound, &mut zip).map_err(|e| cannot(&e))?;
        }
        let mut whole = zip.finish().map_err(|e| cannot(&e))?;
        std::io::Write::flush(&mut whole).map_err(|e| cannot(&e))?;
        std::fs::rename(&part, to).map_err(|e| cannot(&e))
    };
    make().inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })
}

/// Copy rendered files, each under its name, into a new folder `name` inside `into`.
fn copy_renders(files: &[(PathBuf, String)], into: &Path, name: &str) -> Result<PathBuf, String> {
    let folder = fresh_folder(into, name)?;
    for (from, name) in files {
        copy_render(from, &folder.join(name))?;
    }
    Ok(folder)
}

/// Whether `to` names the file `from` is: the same path once resolved (for a
/// file not made yet, its folder resolved and its name joined), or the same
/// file under another name (a hard link), on Unix and Windows alike.
fn same_file(from: &Path, to: &Path) -> bool {
    let resolved = std::fs::canonicalize(to).ok().or_else(|| {
        let folder = to
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        Some(std::fs::canonicalize(folder).ok()?.join(to.file_name()?))
    });
    let from_resolved = std::fs::canonicalize(from).unwrap_or_else(|_| from.to_path_buf());
    if resolved.as_deref() == Some(from_resolved.as_path()) {
        return true;
    }
    // The same file under another name (a hard link): its device and inode on
    // Unix, its volume and file index on Windows. A place with no file yet is
    // no link to it.
    same_file::is_same_file(from, to).unwrap_or(false)
}

/// Copy a render to where the person chose. Copying a file onto itself would
/// empty it (the copy truncates the place it writes to before it reads), and
/// the render with it, so that is refused.
fn copy_render(from: &Path, to: &Path) -> Result<(), String> {
    if same_file(from, to) {
        return Err(format!(
            "{} is the rendered file itself: choose another place to save it",
            to.display()
        ));
    }
    std::fs::copy(from, to).map_err(|e| format!("could not copy to {}: {e}", to.display()))?;
    Ok(())
}

/// The system's own dialog: drawn by the system, over the app's window, where
/// no script in the webview can draw or click.
struct NativeAsk {
    app: tauri::AppHandle,
    /// The two buttons' words.
    yes: &'static str,
    no: &'static str,
}

impl NativeAsk {
    fn allow(app: &tauri::AppHandle) -> Self {
        NativeAsk {
            app: app.clone(),
            yes: "Allow",
            no: "Not now",
        }
    }
}

impl allow::Ask for NativeAsk {
    fn ask(&self, dialog: &allow::Dialog) -> bool {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        let mut shown = self
            .app
            .dialog()
            .message(dialog.message())
            .title(&dialog.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                self.yes.into(),
                self.no.into(),
            ));
        if let Some(window) = self.app.get_webview_window("main") {
            shown = shown.parent(&window);
        }
        shown.blocking_show()
    }
}

/// Allow a generator (a worker kind) the served engine has, after the person
/// said yes in the system's dialog. The page names only the kind and the
/// patch its engine serves; both are checked against the engine this app
/// started, and the dialog's words come from `oj grant --show --json`. The
/// answer is `"yes"` (the person said yes to this dialog), `"already"` (no
/// dialog: allowed already) or `"no"`.
#[tauri::command]
pub async fn core_allow_worker(
    app: tauri::AppHandle,
    kind: String,
    patch: String,
) -> Result<allow::Said, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let files = state
        .files
        .clone()
        .ok_or_else(|| state.unavailable.clone().unwrap_or_default())?;
    let served = state.served();
    // The environment the engine is started with: the same kinds, the same grants.
    let env = spec(&files, PathBuf::new(), None, None, state.rustc()).env;
    let ask = NativeAsk::allow(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        allow::allow(
            &oj,
            served.as_deref(),
            &patch,
            &kind,
            &ask,
            allow::QUICKEST_YES,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Allow a written kind (`made.<name>`) beside the served patch, after the
/// person said yes in the system's dialog. The page names only the kind; the
/// patch is the one this app's engine serves. The answer is `"yes"`,
/// `"already"` (no dialog: allowed already) or `"no"`.
#[tauri::command]
pub async fn core_allow_written(
    app: tauri::AppHandle,
    kind: String,
) -> Result<allow::Said, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let files = state
        .files
        .clone()
        .ok_or_else(|| state.unavailable.clone().unwrap_or_default())?;
    let served = state.served();
    // The environment the engine is started with: the same kinds, the same grants.
    let env = spec(&files, PathBuf::new(), None, None, state.rustc()).env;
    let ask = NativeAsk::allow(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        allow::allow_written(&oj, served.as_deref(), &kind, &ask, allow::QUICKEST_YES)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What a plugin is installed with: the engine's files, and the environment
/// it is started with, for the same plugin host.
fn installs_with(
    app: &tauri::AppHandle,
) -> Result<(locate::CoreFiles, Vec<(OsString, OsString)>), String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let files = state
        .files
        .clone()
        .ok_or_else(|| state.unavailable.clone().unwrap_or_default())?;
    let env = spec(&files, PathBuf::new(), None, None, state.rustc()).env;
    Ok((files, env))
}

/// Install the plugins dropped on the page, after the person said yes in the
/// system's dialog ([`plugin::install`]). The body is their files, as
/// [`plugin`] reads them.
#[tauri::command]
pub async fn core_install_plugins(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<plugin::Installed, String> {
    let tauri::ipc::InvokeBody::Raw(sent) = request.body() else {
        return Err("plugins are sent as their bytes".to_string());
    };
    let sent = sent.clone();
    let (files, env) = installs_with(&app)?;
    let ask = NativeAsk {
        yes: "Install",
        ..NativeAsk::allow(&app)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        plugin::install(&oj, &sent, &ask, allow::QUICKEST_YES)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The free plugins this computer can fetch by name ([`fetch_plugin`]).
#[tauri::command]
pub fn core_plugin_list() -> Vec<fetch_plugin::Offered> {
    fetch_plugin::offered()
}

/// The plugin files on this computer, by format, none of them loaded
/// (`oj plugins files`).
#[tauri::command]
pub async fn core_plugin_files(app: tauri::AppHandle) -> Result<Vec<(String, String)>, String> {
    let (files, env) = installs_with(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        let words = ["plugins", "files", "--json"];
        oj.tell(words.into_iter().map(std::ffi::OsStr::new), None)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The plugins this app installed ([`plugin::ours`]).
#[tauri::command]
pub async fn core_plugins_installed(app: tauri::AppHandle) -> Result<Vec<plugin::Ours>, String> {
    let (files, env) = installs_with(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        plugin::ours(&allow::Oj {
            program: &files.oj,
            env: &env,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Take one of them out, after the person said yes in the system's dialog
/// ([`plugin::remove`]). False after a no.
#[tauri::command]
pub async fn core_remove_plugin(app: tauri::AppHandle, file: String) -> Result<bool, String> {
    let (files, env) = installs_with(&app)?;
    let songs = app.state::<CoreState>().recent();
    let ask = NativeAsk {
        yes: "Take out",
        ..NativeAsk::allow(&app)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        plugin::remove(&oj, &file, &songs, &ask, allow::QUICKEST_YES)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fetch a plugin of that list and install it, after the person said yes in
/// the system's dialog ([`fetch_plugin::get`]). The page names only the
/// plugin. How far it is, is told as [`fetch_plugin::EVENT`].
#[tauri::command]
pub async fn core_fetch_plugin(
    app: tauri::AppHandle,
    fetches: tauri::State<'_, Arc<fetch_plugin::Fetches>>,
    id: String,
) -> Result<plugin::Installed, String> {
    let (files, env) = installs_with(&app)?;
    let ask = NativeAsk {
        yes: "Install",
        ..NativeAsk::allow(&app)
    };
    let fetches = fetches.inner().clone();
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Emitter;
        let oj = allow::Oj {
            program: &files.oj,
            env: &env,
        };
        let said = std::cell::Cell::new(-1.0);
        let progress = |done: f64| {
            // A hundred steps are enough to see it move.
            if done - said.get() >= 0.01 || done >= 1.0 {
                said.set(done);
                let told = serde_json::json!({ "id": id, "done": done });
                let _ = app.emit(fetch_plugin::EVENT, told);
            }
        };
        fetch_plugin::get(
            &oj,
            &home.join(".local/share"),
            &id,
            &fetches,
            &ask,
            allow::QUICKEST_YES,
            &progress,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stop fetching a plugin: the person no longer waits for it.
#[tauri::command]
pub fn core_fetch_plugin_stop(fetches: tauri::State<'_, Arc<fetch_plugin::Fetches>>, id: String) {
    fetches.stop(&id);
}

/// Write a written kind beside the served patch: `ports` as its `kind.oj`
/// and `source` as its `kind.sig`, or its `kind.rs` when `language` is
/// `"rust"` (`"sig"` when not said), in `<the patch's folder>/kinds/<kind>/`,
/// and nothing else ([`write::write_kind`]). The page names no path. It
/// starts no process and allows nothing: the engine sees the folder change by
/// itself, and the kind runs once the person allowed this version
/// ([`core_allow_written`]). The answer is nothing, or why the write stopped:
/// before the source was renamed nothing changed; after it, the new source
/// may stand beside the old `kind.oj` (or alone, in a new folder). A kind's
/// language is never changed: a `kind.sig` kind written as Rust (or the other
/// way round) is refused whole. One write at a time ([`write::write_kind`]).
#[tauri::command]
pub async fn core_write_kind(
    app: tauri::AppHandle,
    kind: String,
    ports: String,
    source: String,
    language: Option<write::Language>,
) -> Result<(), String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let served = state.served();
    tauri::async_runtime::spawn_blocking(move || {
        write::write_kind(
            served.as_deref(),
            &kind,
            language.unwrap_or_default(),
            &ports,
            &source,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Read a written kind beside the served patch, for its source view: its
/// `kind.oj`, its source and which language that is ([`write::read_kind`]). The page names only the
/// kind (a `made.` id); the folder is the served patch's, never a path the
/// page named. It reads nothing else, starts nothing and allows nothing.
#[tauri::command]
pub async fn core_read_kind(
    app: tauri::AppHandle,
    kind: String,
) -> Result<write::KindText, String> {
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    let served = state.served();
    tauri::async_runtime::spawn_blocking(move || write::read_kind(served.as_deref(), &kind))
        .await
        .map_err(|e| e.to_string())?
}

fn rust_of(app: &tauri::AppHandle) -> Result<Arc<rust::Rust>, String> {
    app.try_state::<CoreState>()
        .ok_or("the app is still starting")?
        .rust
        .clone()
        .ok_or_else(|| "the app has no folder to install Rust in".into())
}

/// Whether the Rust compiler for nodes the assistant writes is installed,
/// being installed, failed or absent, and whether it is fenced in on this
/// system (`confined`); the page asks once and then follows the
/// `core-rust-progress` event, which carries the same.
#[tauri::command]
pub fn core_rust_state(app: tauri::AppHandle) -> rust::RustShown {
    match rust_of(&app) {
        Ok(rust) => rust.shown(),
        Err(sentence) => rust::RustShown {
            state: rust::RustState::Failed { sentence },
            confined: false,
        },
    }
}

async fn rust_install(
    app: tauri::AppHandle,
    from_settings: bool,
) -> Result<rust::RustSaid, String> {
    let rust = rust_of(&app)?;
    let ask = NativeAsk {
        app: app.clone(),
        yes: "Install",
        no: "Not now",
    };
    tauri::async_runtime::spawn_blocking(move || {
        rust.begin(from_settings, &ask, allow::QUICKEST_YES)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Install the Rust compiler in the app's own folder, as the assistant asks
/// for it: the person is asked in the system's dialog, whose words are the
/// app's. After a no, the answer is `"declined"` and no dialog is shown,
/// until the person starts it from Settings
/// ([`core_rust_install_from_settings`]). `"yes"`: the install runs, and
/// says how it goes as `core-rust-progress` events.
#[tauri::command]
pub async fn core_rust_install(app: tauri::AppHandle) -> Result<rust::RustSaid, String> {
    rust_install(app, false).await
}

/// The same install, started by the person in Settings: the dialog is shown
/// even after a no. A command of its own, never a flag of the assistant's
/// call: the page's assistant tools reach only `core_rust_install`.
#[tauri::command]
pub async fn core_rust_install_from_settings(
    app: tauri::AppHandle,
) -> Result<rust::RustSaid, String> {
    rust_install(app, true).await
}

/// Stop the install under way; what it made is removed. `"too-late"`: it
/// is being put in place already, and ends installed; `"nothing"`: no
/// install runs.
#[tauri::command]
pub fn core_rust_cancel(app: tauri::AppHandle) -> Result<rust::RustCancel, String> {
    Ok(rust_of(&app)?.cancel())
}

/// Remove the installed Rust after the person confirmed it in the system's
/// dialog; the engine starts again without it.
#[tauri::command]
pub async fn core_rust_remove(app: tauri::AppHandle) -> Result<rust::RustSaid, String> {
    let rust = rust_of(&app)?;
    let ask = NativeAsk {
        app: app.clone(),
        yes: "Remove",
        no: "Keep",
    };
    tauri::async_runtime::spawn_blocking(move || rust.remove(&ask, allow::QUICKEST_YES))
        .await
        .map_err(|e| e.to_string())?
}

/// Serve another project: the person picks its folder in the system's
/// chooser. The answer is its patch, served now or only named
/// ([`CoreState::found`]), or `None` when they cancelled. The page reloads on
/// the `core-engine` event that names the new patch.
#[tauri::command]
pub async fn core_project(app: tauri::AppHandle, serve: bool) -> Result<Option<String>, String> {
    let documents = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?
        .documents
        .clone();
    let start = locate::default_project(&documents)
        .parent()
        .map(Path::to_path_buf)
        .filter(|dir| dir.is_dir())
        .unwrap_or(documents);
    let ask = app.clone();
    let folder = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        ask.dialog()
            .file()
            .set_title("Open a project folder")
            .set_directory(start)
            .blocking_pick_folder()
            .and_then(|picked| picked.into_path().ok())
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(folder) = folder else {
        return Ok(None);
    };
    let patch = locate::patch_in(&folder, false)?;
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is still starting")?;
    state.found(patch, serve).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_of_the_patchs_stored_bytes_is_copied_out() {
        let dir = std::env::temp_dir().join(format!("oj-save-render-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("song.oj.blobs")).unwrap();
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "").unwrap();
        let hash = "a".repeat(64);
        let kept = dir.join("song.oj.blobs").join(&hash);
        std::fs::write(&kept, b"RIFF").unwrap();
        std::fs::write(dir.join("secret.txt"), b"no").unwrap();
        std::fs::write(dir.join(&hash), b"no").unwrap();
        assert_eq!(
            rendered_file(&patch, &kept).unwrap(),
            std::fs::canonicalize(&kept).unwrap()
        );
        assert_eq!(
            rendered_file(&patch, Path::new(&hash)).unwrap(),
            std::fs::canonicalize(&kept).unwrap()
        );
        assert!(rendered_file(&patch, Path::new("..")).is_err());
        assert!(rendered_file(&patch, Path::new(&"b".repeat(64))).is_err());
        // Not in the folder, not named by a hash, or leading out of it: refused.
        assert!(rendered_file(&patch, &dir.join(&hash)).is_err());
        assert!(rendered_file(&patch, &dir.join("secret.txt")).is_err());
        let out = dir.join("song.oj.blobs").join("..").join("secret.txt");
        assert!(rendered_file(&patch, &out).is_err());
        assert!(rendered_file(&patch, &dir.join("song.oj.blobs")).is_err());
        assert!(rendered_file(&dir.join("other.oj"), &kept).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_render_is_never_copied_onto_itself() {
        let dir = std::env::temp_dir().join(format!("oj-copy-render-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("song.oj.blobs")).unwrap();
        let from = dir.join("song.oj.blobs").join("b".repeat(64));
        std::fs::write(&from, b"RIFF....WAVE").unwrap();
        // The file itself, by another spelling of its path, and a hard link to it: refused, and kept whole.
        let again = dir
            .join("song.oj.blobs")
            .join("..")
            .join("song.oj.blobs")
            .join("b".repeat(64));
        assert!(copy_render(&from, &from).is_err());
        assert!(copy_render(&from, &again).is_err());
        let link = dir.join("linked.wav");
        std::fs::hard_link(&from, &link).unwrap();
        assert!(copy_render(&from, &link).is_err());
        assert_eq!(std::fs::read(&from).unwrap(), b"RIFF....WAVE");
        // Anywhere else, new or there already, it is copied.
        let out = dir.join("First light.wav");
        copy_render(&from, &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), b"RIFF....WAVE");
        std::fs::write(&out, b"old").unwrap();
        copy_render(&from, &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), b"RIFF....WAVE");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_files_of_an_export_go_into_a_folder_of_their_own() {
        let dir = std::env::temp_dir().join(format!("oj-copy-renders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let files: Vec<(PathBuf, String)> = ["Song.wav", "01 Bass.wav"]
            .iter()
            .map(|name| {
                let from = dir.join(format!("kept {name}"));
                std::fs::write(&from, name).unwrap();
                (from, name.to_string())
            })
            .collect();
        // A second export of the same name leaves the first as it is.
        for folder in ["Song", "Song 2"] {
            let made = copy_renders(&files, &dir, "Song").unwrap();
            assert_eq!(made, dir.join(folder));
            for (_, name) in &files {
                assert_eq!(std::fs::read(made.join(name)).unwrap(), name.as_bytes());
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_for_another_program_is_a_zip_of_words_and_sounds() {
        let dir = std::env::temp_dir().join(format!("oj-pack-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let from = dir.join("kept");
        std::fs::write(&from, b"RIFF....WAVE").unwrap();
        let words = |base64: &str| WrittenFile {
            name: "project.xml".into(),
            base64: base64.into(),
        };
        let to = dir.join("Song.dawproject");
        let files = [(from, "audio/Bass.wav".to_string())];
        pack(&files, &[words("PFByb2plY3QvPg==")], &to).unwrap();
        let read = || {
            let mut zip = zip::ZipArchive::new(std::fs::File::open(&to).unwrap()).unwrap();
            ["project.xml", "audio/Bass.wav"].map(|name| {
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut zip.by_name(name).unwrap(), &mut bytes).unwrap();
                bytes
            })
        };
        assert_eq!(read(), [b"<Project/>".to_vec(), b"RIFF....WAVE".to_vec()]);
        // One that cannot be made leaves the file that was there, and nothing beside it.
        assert!(pack(&files, &[words("no base64!")], &to).is_err());
        assert_eq!(read()[0], b"<Project/>");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_save_dialog_offers_a_name_without_folders() {
        assert_eq!(save_name("First light.flac"), "First light.flac");
        assert_eq!(save_name("../../etc/passwd"), "etcpasswd");
        assert_eq!(save_name("  "), "song.wav");
    }

    #[test]
    fn the_engine_plays_on_the_default_card_unless_a_device_is_named() {
        let files = locate::CoreFiles {
            oj: PathBuf::from("/app/bin/openjammer-oj"),
            plughost: Some(PathBuf::from("/app/bin/openjammer-oj-plughost")),
            video: Some(PathBuf::from("/app/bin/openjammer-oj-video")),
            link: Some(PathBuf::from("/app/bin/openjammer-oj-link")),
            oj_home: Some(PathBuf::from("/app/core")),
            prebuilt: Some(PathBuf::from("/app/core/prebuilt")),
            sounds: Some(PathBuf::from("/app/core/sounds")),
        };
        let remembered = Some(PathBuf::from("/config/core-audio.json"));
        let played = spec(
            &files,
            PathBuf::from("/p/song.oj"),
            None,
            remembered.clone(),
            None,
        );
        assert_eq!(played.audio, remembered, "the choice is read at each start");
        assert_eq!(played.args, ["--play", "--or-default"].map(OsString::from));
        assert_eq!(played.ws, "127.0.0.1:0");
        assert_eq!(
            played.env,
            vec![
                (OsString::from("OJ_HOME"), OsString::from("/app/core")),
                (
                    OsString::from("OJ_PLUGHOST"),
                    OsString::from("/app/bin/openjammer-oj-plughost")
                ),
                (
                    OsString::from("OJ_VIDEO"),
                    OsString::from("/app/bin/openjammer-oj-video")
                ),
                (
                    OsString::from("OJ_LINK"),
                    OsString::from("/app/bin/openjammer-oj-link")
                ),
                (
                    OsString::from("OJ_PREBUILT"),
                    OsString::from("/app/core/prebuilt")
                ),
                (
                    OsString::from("OJ_SOUNDS"),
                    OsString::from("/app/core/sounds")
                ),
            ]
        );
        let null = spec(
            &files,
            PathBuf::from("/p/song.oj"),
            Some("null".into()),
            remembered,
            None,
        );
        assert_eq!(null.audio, None, "the device named overrides the choice");
        assert_eq!(
            null.args,
            vec![OsString::from("--device"), OsString::from("null")]
        );
        let bare = locate::CoreFiles {
            plughost: None,
            video: None,
            link: None,
            oj_home: None,
            prebuilt: None,
            sounds: None,
            ..files
        };
        assert!(spec(
            &bare,
            PathBuf::from("/p/song.oj"),
            Some("".into()),
            None,
            None
        )
        .env
        .is_empty());
    }

    #[test]
    fn the_first_patch_is_the_named_one_then_the_last_then_the_default() {
        let dir = process::tests::scratch("first-patch");
        let documents = dir.join("Documents");
        let remembered = dir.join("config/core-last-project");
        // Nothing named, nothing remembered: the default project is made.
        let first = first_patch(&Launch { patch: None }, Some(&remembered), &documents).unwrap();
        assert_eq!(first, documents.join("OpenJammer/Untitled/Untitled.oj"));
        assert!(first.is_file());
        // A project served before comes back.
        let set = dir.join("set/set.oj");
        std::fs::create_dir_all(set.parent().unwrap()).unwrap();
        std::fs::write(&set, "").unwrap();
        remember(&remembered, &set);
        assert_eq!(
            first_patch(&Launch { patch: None }, Some(&remembered), &documents).unwrap(),
            set
        );
        // One that was deleted since does not.
        std::fs::remove_file(&set).unwrap();
        assert_eq!(
            first_patch(&Launch { patch: None }, Some(&remembered), &documents).unwrap(),
            first
        );
        // The command line wins.
        let named = dir.join("named");
        assert_eq!(
            first_patch(
                &Launch {
                    patch: Some(named.clone())
                },
                Some(&remembered),
                &documents
            )
            .unwrap(),
            named.join("named.oj")
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A core state as `setup` makes it, on the core this repository built.
    fn state_on_real_core(dir: &Path, unavailable: Option<String>) -> Option<CoreState> {
        process::tests::real_oj()?;
        let files = locate::find_core(&locate::Places {
            env_oj: std::env::var_os("OPENJAMMER_OJ").map(PathBuf::from),
            dev_core: locate::dev_core(),
            ..Default::default()
        })
        .ok()?;
        Some(CoreState {
            supervisor: Mutex::new(None),
            files: Some(files),
            unavailable,
            found: true,
            remember: Some(dir.join("config/core-last-project")),
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy {
                first_delay: Duration::from_millis(50),
                max_delay: Duration::from_millis(200),
                max_attempts: 1,
                healthy_after: Duration::from_secs(10),
                got_going: Duration::from_secs(5),
                stop_patience: Duration::from_secs(3),
            },
            device: Some("null".into()),
            audio: Some(dir.join("config/core-audio.json")),
            rust: None,
        })
    }

    fn wait_for(state: &CoreState, test: impl Fn(&EngineStatus) -> bool) -> EngineStatus {
        let until = std::time::Instant::now() + Duration::from_secs(120);
        loop {
            let now = state.status().status;
            if test(&now) || std::time::Instant::now() > until {
                return now;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn a_patch(dir: &Path, name: &str, text: &str) -> PathBuf {
        let patch = dir.join(name).join(format!("{name}.oj"));
        std::fs::create_dir_all(patch.parent().unwrap()).unwrap();
        std::fs::write(&patch, text).unwrap();
        patch
    }

    #[test]
    fn a_project_is_remembered_once_it_serves_not_when_asked_for() {
        let dir = process::tests::scratch("remember-served");
        let Some(state) = state_on_real_core(&dir, None) else {
            return;
        };
        let good = a_patch(&dir, "good", "");
        let broken = a_patch(&dir, "broken", "node a no.such.kind\n");
        let remembered = || std::fs::read_to_string(dir.join("config/core-last-project")).ok();

        state.serve(good.clone()).unwrap();
        let served = wait_for(&state, |s| matches!(s, EngineStatus::Running { .. }));
        assert!(matches!(served, EngineStatus::Running { .. }), "{served:?}");
        assert_eq!(remembered(), Some(good.display().to_string()));

        state.switch(broken.clone()).unwrap();
        let gave_up = wait_for(&state, |s| matches!(s, EngineStatus::GaveUp { .. }));
        assert!(
            matches!(gave_up, EngineStatus::GaveUp { .. }),
            "{gave_up:?}"
        );
        assert_eq!(
            remembered(),
            Some(good.display().to_string()),
            "a project that never ran is not the next launch's"
        );
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_project_picked_after_a_launch_without_one_starts_the_engine() {
        let dir = process::tests::scratch("late-start");
        let Some(state) = state_on_real_core(&dir, Some("not a patch".into())) else {
            return;
        };
        assert!(!state.in_use());
        assert!(matches!(
            state.status().status,
            EngineStatus::GaveUp { attempts: 0, .. }
        ));
        // Start again serves the default project, made as a first run makes it.
        state.restart(false).unwrap();
        let default = dir.join("Documents/OpenJammer/Untitled/Untitled.oj");
        let served = wait_for(
            &state,
            |s| matches!(s, EngineStatus::Running { patch, .. } if Path::new(patch) == default),
        );
        assert!(matches!(served, EngineStatus::Running { .. }), "{served:?}");
        let patch = a_patch(&dir, "picked", "");
        assert_eq!(state.switch(patch.clone()), Ok(patch.display().to_string()));
        let served = wait_for(
            &state,
            |s| matches!(s, EngineStatus::Running { patch: p, .. } if Path::new(p) == patch),
        );
        assert!(matches!(served, EngineStatus::Running { .. }), "{served:?}");
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_app_without_its_engine_says_so_and_starts_nothing_else() {
        let dir = process::tests::scratch("missing");
        let reason = "the core engine (oj) was not found".to_string();
        let state = CoreState {
            supervisor: Mutex::new(None),
            files: None,
            unavailable: Some(reason.clone()),
            found: false,
            remember: Some(dir.join("config/core-last-project")),
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy::default(),
            device: None,
            audio: None,
            rust: None,
        };
        assert_eq!(
            state.status().status,
            EngineStatus::Missing {
                patch: String::new(),
                reason: reason.clone()
            }
        );
        assert_eq!(
            serde_json::to_value(state.status()).unwrap()["state"],
            "missing"
        );
        assert!(!state.in_use(), "an update may install");
        assert_eq!(state.served(), None);
        // Nothing to start: no engine, no project made.
        assert_eq!(state.restart(false), Err(reason.clone()));
        assert_eq!(state.restart(true), Err(reason.clone()));
        assert!(state.switch(dir.join("set.oj")).is_err());
        assert!(state.supervisor().is_none());
        assert!(!dir.join("Documents").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_core_found_but_not_made_ready_says_why_and_is_not_missing() {
        let dir = process::tests::scratch("unready");
        // `oj` was found, but the shipped kinds could not be copied.
        let reason = "cannot copy the shipped kinds: No space left on device".to_string();
        let state = CoreState {
            supervisor: Mutex::new(None),
            files: None,
            unavailable: Some(reason.clone()),
            found: true,
            remember: Some(dir.join("config/core-last-project")),
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy::default(),
            device: None,
            audio: None,
            rust: None,
        };
        assert_eq!(
            state.status().status,
            EngineStatus::GaveUp {
                patch: String::new(),
                attempts: 0,
                reason: reason.clone(),
                safe: false,
            }
        );
        assert!(!state.in_use());
        // Still nothing to start without the core made ready.
        assert_eq!(state.restart(false), Err(reason.clone()));
        assert!(state.switch(dir.join("set.oj")).is_err());
        assert!(state.supervisor().is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recent_projects_are_the_last_first_and_only_those_still_there() {
        let dir = process::tests::scratch("recent");
        let file = dir.join("config/core-recent-projects");
        let patches: Vec<PathBuf> = (0..RECENT + 2)
            .map(|n| a_patch(&dir, &format!("p{n}"), ""))
            .collect();
        for patch in &patches {
            remember_recent(&file, patch);
        }
        // Served again: to the front, not twice.
        remember_recent(&file, &patches[5]);
        let listed = recent(&file);
        assert_eq!(listed.len(), RECENT);
        assert_eq!(listed[0], patches[5]);
        assert_eq!(listed[1], patches[RECENT + 1]);
        assert_eq!(listed.iter().filter(|p| **p == patches[5]).count(), 1);
        // One deleted since is not listed.
        std::fs::remove_file(&patches[RECENT + 1]).unwrap();
        assert!(!recent(&file).contains(&patches[RECENT + 1]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_project_on_a_drive_that_is_out_is_there_again_with_it() {
        let dir = process::tests::scratch("drive");
        let file = dir.join("config/core-recent-projects");
        let drive = dir.join("drive");
        let [away, gone, here] = [
            a_patch(&drive, "away", ""),
            a_patch(&dir, "gone", ""),
            a_patch(&dir, "here", ""),
        ];
        for patch in [&away, &gone] {
            remember_recent(&file, patch);
        }
        std::fs::rename(&drive, dir.join("in a pocket")).unwrap();
        std::fs::remove_dir_all(gone.parent().unwrap()).unwrap();
        // Another is served meanwhile, and the list written again. Where a drive
        // is always put in the same place, that is empty without it.
        remember_recent(&file, &here);
        assert_eq!(recent(&file), std::slice::from_ref(&here));
        std::fs::create_dir(&drive).unwrap();
        remember_recent(&file, &here);
        assert_eq!(remembered(&file), [here.clone(), away.clone()]);
        std::fs::remove_dir(&drive).unwrap();
        std::fs::rename(dir.join("in a pocket"), &drive).unwrap();
        assert_eq!(recent(&file), [here, away]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_recent_project_opens_from_the_list_only() {
        let dir = process::tests::scratch("open-recent");
        let Some(state) = state_on_real_core(&dir, None) else {
            return;
        };
        let first = a_patch(&dir, "first", "");
        let second = a_patch(&dir, "second", "");
        assert!(
            state.open_recent(&first.display().to_string()).is_err(),
            "not served yet, so not listed"
        );
        state.serve(first.clone()).unwrap();
        wait_for(
            &state,
            |s| matches!(s, EngineStatus::Running { patch, .. } if Path::new(patch) == first),
        );
        state.switch(second.clone()).unwrap();
        wait_for(
            &state,
            |s| matches!(s, EngineStatus::Running { patch, .. } if Path::new(patch) == second),
        );
        let projects = state.projects();
        let names: Vec<&str> = projects.recent.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["second", "first"]);
        assert_eq!(
            PathBuf::from(&projects.default),
            dir.join("Documents/OpenJammer/Untitled/Untitled.oj")
        );
        assert!(state.open_recent("/etc/passwd").is_err());
        assert!(state.listed("/etc/passwd").is_err());
        let look = Kept::read(&state.listed(&first.display().to_string()).unwrap()).unwrap();
        assert_eq!(look.patch, std::fs::read_to_string(&first).unwrap());
        assert_eq!(
            state.open_recent(&first.display().to_string()),
            Ok(first.display().to_string())
        );
        let back = wait_for(
            &state,
            |s| matches!(s, EngineStatus::Running { patch, .. } if Path::new(patch) == first),
        );
        assert!(matches!(back, EngineStatus::Running { .. }), "{back:?}");
        assert_eq!(state.served(), Some(first));
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_export_copies_the_project_into_a_new_folder_never_over_one() {
        let dir = process::tests::scratch("export");
        let patch = a_patch(&dir, "set", "node out audio.out\n");
        let home = patch.parent().unwrap();
        std::fs::write(home.join("set.oj.layout"), "node out place x=1 y=2\n").unwrap();
        std::fs::write(home.join("set.oj.ws"), "ws://127.0.0.1:1 secret\n").unwrap();
        std::fs::write(home.join("set.oj.sock"), "127.0.0.1:1 secret\n").unwrap();
        std::fs::create_dir_all(home.join("set.oj.blobs")).unwrap();
        std::fs::write(home.join("set.oj.blobs/abc"), [1u8, 2, 3]).unwrap();
        std::fs::create_dir_all(home.join("kinds/my.kind")).unwrap();
        std::fs::write(home.join("kinds/my.kind/kind.toml"), "").unwrap();
        std::fs::write(home.join("other.txt"), "not the project's").unwrap();
        let into = dir.join("out");
        std::fs::create_dir_all(&into).unwrap();

        let made = export_project(&patch, &into).unwrap();
        assert_eq!(made, into.join("set"));
        assert_eq!(
            std::fs::read_to_string(made.join("set.oj")).unwrap(),
            "node out audio.out\n"
        );
        assert!(made.join("set.oj.layout").is_file());
        assert_eq!(
            std::fs::read(made.join("set.oj.blobs/abc")).unwrap(),
            [1, 2, 3]
        );
        assert!(made.join("kinds/my.kind/kind.toml").is_file());
        assert!(
            !made.join("set.oj.ws").exists(),
            "the door's word stays home"
        );
        assert!(!made.join("set.oj.sock").exists());
        assert!(!made.join("other.txt").exists());
        assert_eq!(locate::patch_in(&made, false).unwrap(), made.join("set.oj"));

        // Never into a folder the export copies.
        let refused = export_project(&patch, &home.join("set.oj.blobs")).unwrap_err();
        assert!(refused.contains("inside"), "{refused}");
        assert!(!home.join("set.oj.blobs/set").exists());
        assert!(export_project(&patch, &home.join("kinds/my.kind")).is_err());

        // Again: a second folder, whose patch carries its name.
        let again = export_project(&patch, &into).unwrap();
        assert_eq!(again, into.join("set 2"));
        assert!(again.join("set 2.oj").is_file());
        assert!(again.join("set 2.oj.blobs/abc").is_file());
        assert_eq!(
            locate::patch_in(&again, false).unwrap(),
            again.join("set 2.oj")
        );
        assert_eq!(
            std::fs::read_to_string(made.join("set.oj")).unwrap(),
            "node out audio.out\n"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The engine gets `OJ_RUSTC` only once the app's Rust is installed, and
    /// is started again with it after an install and without it after a
    /// removal; the grant dialogs' `oj` gets the same.
    #[cfg(unix)]
    #[test]
    fn the_engine_is_given_the_installed_compiler_and_only_then() {
        let _turn = allow::tests::TURN.lock().unwrap_or_else(|p| p.into_inner());
        let dir = process::tests::scratch("rust-engine");
        let log = dir.join("starts");
        // A stand-in engine: notes the compiler it was given, then serves.
        let engine = process::tests::script(
            &dir,
            "engine.sh",
            &format!(
                "echo \"${{OJ_RUSTC:-none}}\" >> '{}'\nprintf 'ws://127.0.0.1:1 w\\n' > \"$2.ws\"\necho \"serving $2 at ws://127.0.0.1:1\"\nexec sleep 30\n",
                log.display()
            ),
        );
        let log_dir = dir.join("installer-log");
        std::fs::create_dir_all(&log_dir).unwrap();
        let port = rust::tests::serve(rust::tests::routes(
            rust::tests::fake_installer(&log_dir, "exit 0"),
            None,
        ));
        // The renew hook reaches the state the way the app's does.
        let held: Arc<Mutex<Option<Arc<CoreState>>>> = Arc::new(Mutex::new(None));
        let reach = held.clone();
        let rust = rust::Rust::for_tests(
            dir.join("data"),
            dir.join("config"),
            true,
            rust::Source::local(port),
            Arc::new(|_| {}),
            Arc::new(move || {
                if let Some(core) = reach.lock().unwrap().as_ref() {
                    core.renew();
                }
            }),
        );
        let state = Arc::new(CoreState {
            supervisor: Mutex::new(None),
            files: Some(locate::CoreFiles {
                oj: engine,
                plughost: None,
                video: None,
                link: None,
                oj_home: None,
                prebuilt: None,
                sounds: None,
            }),
            unavailable: None,
            found: true,
            remember: None,
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy {
                first_delay: Duration::from_millis(50),
                max_delay: Duration::from_millis(200),
                max_attempts: 3,
                healthy_after: Duration::from_secs(10),
                got_going: Duration::from_secs(5),
                stop_patience: Duration::from_millis(200),
            },
            device: Some("null".into()),
            audio: None,
            rust: Some(rust.clone()),
        });
        *held.lock().unwrap() = Some(state.clone());
        let starts = || -> Vec<String> {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .map(String::from)
                .collect()
        };
        let wait_starts = |n: usize| {
            let until = std::time::Instant::now() + Duration::from_secs(30);
            while starts().len() < n && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(20));
            }
            starts()
        };

        let patch = a_patch(&dir, "song", "");
        state.serve(patch).unwrap();
        assert_eq!(wait_starts(1), ["none"], "no compiler before an install");
        let files = state.files.clone().unwrap();
        let env = |s: &CoreState| spec(&files, PathBuf::new(), None, None, s.rustc()).env;
        assert!(!env(&state).iter().any(|(k, _)| k == "OJ_RUSTC"));

        rust.begin(false, &rust::tests::answer(true), Duration::ZERO)
            .unwrap();
        assert!(matches!(
            rust::tests::settled(&rust),
            rust::RustState::Installed { .. }
        ));
        let rustc = rust.rustc().unwrap();
        assert_eq!(
            wait_starts(2),
            ["none".to_string(), rustc.display().to_string()],
            "started again with the compiler"
        );
        assert!(env(&state)
            .iter()
            .any(|(k, v)| k == "OJ_RUSTC" && *v == rustc.clone().into_os_string()));

        rust.remove(&rust::tests::answer(true), Duration::ZERO)
            .unwrap();
        assert_eq!(
            wait_starts(3).last().map(String::as_str),
            Some("none"),
            "started again without it"
        );
        assert!(!env(&state).iter().any(|(k, _)| k == "OJ_RUSTC"));
        *held.lock().unwrap() = None;
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A restart for the compiler waits while a take is recorded or a
    /// transport rolls, as the engine says, and happens once it ends.
    #[cfg(unix)]
    #[test]
    fn a_restart_for_the_compiler_waits_for_a_take_to_end() {
        use std::io::{BufRead, BufReader, Write};
        use std::sync::atomic::{AtomicU32, Ordering};
        let dir = process::tests::scratch("renew-take");
        let log = dir.join("starts");
        let engine = process::tests::script(
            &dir,
            "engine.sh",
            &format!(
                "echo start >> '{}'\nprintf 'ws://127.0.0.1:1 w\\n' > \"$2.ws\"\necho \"serving $2 at ws://127.0.0.1:1\"\nexec sleep 30\n",
                log.display()
            ),
        );
        let state = CoreState {
            supervisor: Mutex::new(None),
            files: Some(locate::CoreFiles {
                oj: engine,
                plughost: None,
                video: None,
                link: None,
                oj_home: None,
                prebuilt: None,
                sounds: None,
            }),
            unavailable: None,
            found: true,
            remember: None,
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy {
                first_delay: Duration::from_millis(50),
                max_delay: Duration::from_millis(200),
                max_attempts: 3,
                healthy_after: Duration::from_secs(10),
                got_going: Duration::from_secs(5),
                stop_patience: Duration::from_millis(200),
            },
            device: Some("null".into()),
            audio: None,
            rust: None,
        };
        let starts = || {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .count()
        };
        let patch = a_patch(&dir, "song", "");
        state.serve(patch.clone()).unwrap();
        let running = wait_for(&state, |s| matches!(s, EngineStatus::Running { .. }));
        assert!(
            matches!(running, EngineStatus::Running { .. }),
            "{running:?}"
        );
        // The engine's meeting point, saying how many takes are recorded.
        let recording = Arc::new(AtomicU32::new(1));
        let says = recording.clone();
        let listener =
            std::os::unix::net::UnixListener::bind(format!("{}.sock", patch.display())).unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let mut out = stream.try_clone().unwrap();
                let mut lines = BufReader::new(stream).lines();
                let _hello = lines.next();
                let _ask = lines.next();
                let _ = write!(
                    out,
                    "ok oj 1\naudio off sounding=no recording={} rolling=0\nok\n",
                    says.load(Ordering::SeqCst)
                );
            }
        });
        assert!(state.taking());
        assert!(!state.renew_unless_taking(), "a take is cut off");
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(starts(), 1, "started again during a take");
        recording.store(0, Ordering::SeqCst);
        assert!(!state.taking());
        assert!(state.renew_unless_taking());
        let until = std::time::Instant::now() + Duration::from_secs(30);
        while starts() < 2 && std::time::Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(starts(), 2, "not started again once the take ended");
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
