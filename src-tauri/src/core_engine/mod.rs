//! The desktop app on the new core (`core/`): core mode, opt-in for now.
//!
//! With `--core [PATCH]` or `OPENJAMMER_CORE=1` the app does not build the old
//! engine. It starts `oj serve <patch> --ws 127.0.0.1:0 --play` under a
//! [`Supervisor`], opens its window on `index.html?core=1&desktop=1`, and hands
//! the page the engine's door (address and word) over IPC: the
//! `core_engine_status` command and the `core-engine` event, which also brings
//! the new door after a restart. The engine stops when the app does.
//!
//! The page can ask to open or start a project, which the person chooses in the
//! system's folder chooser; it never names a path itself.

pub mod audio;
pub mod locate;
pub mod process;
pub mod supervisor;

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

/// The page the main window opens in core mode. It mirrors the browser's
/// `?core=1`; `desktop=1` says the door comes from the app, not the address.
pub const CORE_PAGE: &str = "index.html?core=1&desktop=1";

/// Names the sound device instead of the default one (`null` plays nothing,
/// for machines without a sound card).
pub const DEVICE_ENV: &str = "OPENJAMMER_CORE_DEVICE";

/// Hears every change of the engine's status.
type OnStatus = Arc<dyn Fn(&Stamped) + Send + Sync>;

/// The app's hold on the core, kept as Tauri state in core mode only.
pub struct CoreState {
    /// Set once a patch is served; until then (no patch could be chosen at
    /// launch) the next project the person picks starts it.
    supervisor: Mutex<Option<Supervisor>>,
    /// The core found, when it was.
    files: Option<locate::CoreFiles>,
    /// Why there is no engine (no `oj` found, no patch).
    unavailable: Option<String>,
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
            spec(files, patch, self.device.clone(), self.audio.clone()),
            self.policy,
            Box::new(move |status| {
                remember_served(remember_at.as_deref(), &status.status);
                on_status(status);
            }),
        ));
        Ok(())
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
            EngineStatus::GaveUp { .. } | EngineStatus::Stopped { .. } => false,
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
        match (self.supervisor().as_ref(), &self.unavailable) {
            (Some(supervisor), _) => supervisor.status(),
            (None, reason) => Stamped {
                seq: 0,
                status: EngineStatus::GaveUp {
                    patch: String::new(),
                    attempts: 0,
                    reason: reason.clone().unwrap_or_default(),
                },
            },
        }
    }

    fn switch(&self, patch: PathBuf) -> Result<String, String> {
        self.serve(patch.clone())?;
        Ok(patch.display().to_string())
    }

    fn restart(&self) -> Result<(), String> {
        match self.supervisor().as_ref() {
            Some(supervisor) => {
                supervisor.restart();
                Ok(())
            }
            None => Err(self.unavailable.clone().unwrap_or_default()),
        }
    }
}

/// A project is remembered for the next launch once it serves, not when it
/// is asked for: one that never ran must not replace one that did.
fn remember_served(file: Option<&Path>, status: &EngineStatus) {
    if let (Some(file), EngineStatus::Running { patch, .. }) = (file, status) {
        remember(file, Path::new(patch));
    }
}

/// Bring core mode up during `setup`: find the core, choose the patch, and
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
    let unavailable = |files: Option<locate::CoreFiles>, reason: String| {
        tracing::error!(target: "core", "core mode has no engine: {reason}");
        CoreState {
            supervisor: Mutex::new(None),
            files,
            unavailable: Some(reason),
            remember: remember_at.clone(),
            documents: documents.clone(),
            on_status: on_status.clone(),
            policy: Policy::default(),
            device: std::env::var_os(DEVICE_ENV),
            audio: audio_at.clone(),
        }
    };
    let mut files = match locate::find_core(&places) {
        Ok(files) => files,
        Err(reason) => return unavailable(None, reason),
    };
    // Installed kinds are read-only; `oj` keeps its builds beside them.
    let installed = places.resources.as_ref().map(|r| r.join("core"));
    if places.env_oj_home.is_none() && files.oj_home.is_some() && files.oj_home == installed {
        let mirrored = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())
            .and_then(|data| {
                locate::mirror_kinds(&installed.clone().unwrap_or_default(), &data.join("core"))
            });
        match mirrored {
            Ok(home) => files.oj_home = Some(home),
            Err(reason) => return unavailable(None, reason),
        }
    }
    let patch = match first_patch(launch, remember_at.as_deref(), &documents) {
        Ok(patch) => patch,
        // The core is there: the person can still pick a project.
        Err(reason) => return unavailable(Some(files), reason),
    };
    tracing::info!(
        target: "core",
        oj = %files.oj.display(),
        patch = %patch.display(),
        "core mode: serving the patch"
    );
    let state = CoreState {
        supervisor: Mutex::new(None),
        files: Some(files),
        unavailable: None,
        remember: remember_at,
        documents,
        on_status,
        policy: Policy::default(),
        device: std::env::var_os(DEVICE_ENV),
        audio: audio_at,
    };
    if let Err(reason) = state.serve(patch) {
        tracing::error!(target: "core", "core mode has no engine: {reason}");
    }
    state
}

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
    let last = remembered
        .and_then(|file| std::fs::read_to_string(file).ok())
        .map(|text| PathBuf::from(text.trim()))
        .filter(|patch| patch.is_file());
    match last {
        Some(patch) => Ok(patch),
        None => locate::patch_in(&locate::default_project(documents), true),
    }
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
) -> EngineSpec {
    let (args, audio) = match device.filter(|d| !d.is_empty()) {
        Some(device) => (vec!["--device".into(), device], None),
        None => (vec!["--play".into()], audio),
    };
    let mut env = Vec::new();
    if let Some(home) = &files.oj_home {
        env.push(("OJ_HOME".into(), home.clone().into_os_string()));
    }
    if let Some(host) = &files.plughost {
        env.push(("OJ_PLUGHOST".into(), host.clone().into_os_string()));
    }
    if let Some(prebuilt) = &files.prebuilt {
        env.push(("OJ_PREBUILT".into(), prebuilt.clone().into_os_string()));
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

/// The sound the person chose last in core mode, which the next engine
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

/// Start the engine again now, counting from zero (after it gave up).
#[tauri::command]
pub fn core_engine_restart(state: tauri::State<'_, CoreState>) -> Result<(), String> {
    state.restart()
}

/// Which project to serve next, as the page asks for it.
#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectChoice {
    /// A folder the person picks that holds a patch.
    Open,
    /// A folder the person picks (or makes); its patch is made when missing.
    New,
    /// The default project, `<Documents>/OpenJammer/Untitled`.
    Default,
}

/// Serve another project. Open and New ask the person for a folder in the
/// system's chooser; the answer is the patch now served, or `None` when the
/// person cancelled. The page reloads on the `core-engine` event that names
/// the new patch.
#[tauri::command]
pub async fn core_project(
    app: tauri::AppHandle,
    choice: ProjectChoice,
) -> Result<Option<String>, String> {
    let documents = app
        .try_state::<CoreState>()
        .ok_or("the app is not in core mode")?
        .documents
        .clone();
    let folder = match choice {
        ProjectChoice::Default => Some(locate::default_project(&documents)),
        ProjectChoice::Open | ProjectChoice::New => {
            let ask = app.clone();
            let title = if choice == ProjectChoice::New {
                "Choose or make a folder for the new project"
            } else {
                "Open a project folder"
            };
            let start = locate::default_project(&documents)
                .parent()
                .map(Path::to_path_buf)
                .filter(|dir| dir.is_dir())
                .unwrap_or(documents);
            tauri::async_runtime::spawn_blocking(move || {
                use tauri_plugin_dialog::DialogExt;
                ask.dialog()
                    .file()
                    .set_title(title)
                    .set_directory(start)
                    .blocking_pick_folder()
                    .and_then(|picked| picked.into_path().ok())
            })
            .await
            .map_err(|e| e.to_string())?
        }
    };
    let Some(folder) = folder else {
        return Ok(None);
    };
    let patch = locate::patch_in(&folder, choice != ProjectChoice::Open)?;
    let state = app
        .try_state::<CoreState>()
        .ok_or("the app is not in core mode")?;
    state.switch(patch).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_plays_on_the_default_card_unless_a_device_is_named() {
        let files = locate::CoreFiles {
            oj: PathBuf::from("/app/bin/openjammer-oj"),
            plughost: Some(PathBuf::from("/app/bin/openjammer-oj-plughost")),
            oj_home: Some(PathBuf::from("/app/core")),
            prebuilt: Some(PathBuf::from("/app/core/prebuilt")),
        };
        let remembered = Some(PathBuf::from("/config/core-audio.json"));
        let played = spec(
            &files,
            PathBuf::from("/p/song.oj"),
            None,
            remembered.clone(),
        );
        assert_eq!(played.audio, remembered, "the choice is read at each start");
        assert_eq!(played.args, vec![OsString::from("--play")]);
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
                    OsString::from("OJ_PREBUILT"),
                    OsString::from("/app/core/prebuilt")
                ),
            ]
        );
        let null = spec(
            &files,
            PathBuf::from("/p/song.oj"),
            Some("null".into()),
            remembered,
        );
        assert_eq!(null.audio, None, "the device named overrides the choice");
        assert_eq!(
            null.args,
            vec![OsString::from("--device"), OsString::from("null")]
        );
        let bare = locate::CoreFiles {
            plughost: None,
            oj_home: None,
            prebuilt: None,
            ..files
        };
        assert!(
            spec(&bare, PathBuf::from("/p/song.oj"), Some("".into()), None)
                .env
                .is_empty()
        );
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
            remember: Some(dir.join("config/core-last-project")),
            documents: dir.join("Documents"),
            on_status: Arc::new(|_| {}),
            policy: Policy {
                first_delay: Duration::from_millis(50),
                max_delay: Duration::from_millis(200),
                max_attempts: 1,
                healthy_after: Duration::from_secs(10),
                stop_patience: Duration::from_secs(3),
            },
            device: Some("null".into()),
            audio: Some(dir.join("config/core-audio.json")),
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
        assert!(state.restart().is_err());
        let patch = a_patch(&dir, "picked", "");
        assert_eq!(state.switch(patch.clone()), Ok(patch.display().to_string()));
        let served = wait_for(&state, |s| matches!(s, EngineStatus::Running { .. }));
        assert!(matches!(served, EngineStatus::Running { .. }), "{served:?}");
        state.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_page_names_its_choice_in_kebab_case() {
        let open: ProjectChoice = serde_json::from_str("\"open\"").unwrap();
        assert_eq!(open, ProjectChoice::Open);
        let default: ProjectChoice = serde_json::from_str("\"default\"").unwrap();
        assert_eq!(default, ProjectChoice::Default);
        assert!(serde_json::from_str::<ProjectChoice>("\"/etc/passwd\"").is_err());
    }
}
