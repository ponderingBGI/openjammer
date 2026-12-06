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

pub mod locate;
pub mod process;
pub mod supervisor;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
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

/// The app's hold on the core, kept as Tauri state in core mode only.
pub struct CoreState {
    supervisor: Option<Supervisor>,
    /// Why there is no engine at all (no `oj` found, no patch).
    unavailable: Option<String>,
    /// The file that remembers the project last served.
    remember: Option<PathBuf>,
    /// Where a new person's first project lives.
    documents: PathBuf,
}

impl CoreState {
    /// Stop the engine; the app is closing.
    pub fn stop(&self) {
        if let Some(supervisor) = &self.supervisor {
            supervisor.stop();
        }
    }

    /// Whether an engine process is up or being brought back.
    pub fn engine_alive(&self) -> bool {
        !matches!(
            self.status().status,
            EngineStatus::GaveUp { .. } | EngineStatus::Stopped { .. }
        )
    }

    fn status(&self) -> Stamped {
        match (&self.supervisor, &self.unavailable) {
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
        let supervisor = self
            .supervisor
            .as_ref()
            .ok_or_else(|| self.unavailable.clone().unwrap_or_default())?;
        if let Some(file) = &self.remember {
            remember(file, &patch);
        }
        supervisor.switch(patch.clone());
        Ok(patch.display().to_string())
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
    let documents = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .unwrap_or_else(|_| std::env::temp_dir());

    let places = locate::Places {
        env_oj: std::env::var_os("OPENJAMMER_OJ").map(PathBuf::from),
        env_oj_home: std::env::var_os("OJ_HOME").map(PathBuf::from),
        resources,
        dev_core: locate::dev_core(),
    };
    let unavailable = |reason: String| {
        tracing::error!(target: "core", "core mode has no engine: {reason}");
        CoreState {
            supervisor: None,
            unavailable: Some(reason),
            remember: remember_at.clone(),
            documents: documents.clone(),
        }
    };
    let mut files = match locate::find_core(&places) {
        Ok(files) => files,
        Err(reason) => return unavailable(reason),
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
            Err(reason) => return unavailable(reason),
        }
    }
    let patch = match first_patch(launch, remember_at.as_deref(), &documents) {
        Ok(patch) => patch,
        Err(reason) => return unavailable(reason),
    };
    if let Some(file) = &remember_at {
        remember(file, &patch);
    }
    tracing::info!(
        target: "core",
        oj = %files.oj.display(),
        patch = %patch.display(),
        "core mode: serving the patch"
    );
    let handle = app.handle().clone();
    let supervisor = Supervisor::start(
        spec(&files, patch, std::env::var_os(DEVICE_ENV)),
        Policy::default(),
        Box::new(move |status| {
            let _ = handle.emit(EVENT, status);
        }),
    );
    CoreState {
        supervisor: Some(supervisor),
        unavailable: None,
        remember: remember_at,
        documents,
    }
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

/// How the engine is started: `--play` on the default device, or on the one
/// named in `OPENJAMMER_CORE_DEVICE`; with the shipped kinds and plugin host
/// the app found.
fn spec(files: &locate::CoreFiles, patch: PathBuf, device: Option<OsString>) -> EngineSpec {
    let args = match device.filter(|d| !d.is_empty()) {
        Some(device) => vec!["--device".into(), device],
        None => vec!["--play".into()],
    };
    let mut env = Vec::new();
    if let Some(home) = &files.oj_home {
        env.push(("OJ_HOME".into(), home.clone().into_os_string()));
    }
    if let Some(host) = &files.plughost {
        env.push(("OJ_PLUGHOST".into(), host.clone().into_os_string()));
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
    }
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
    match &state.supervisor {
        Some(supervisor) => {
            supervisor.restart();
            Ok(())
        }
        None => Err(state.unavailable.clone().unwrap_or_default()),
    }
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
            oj: PathBuf::from("/app/core/bin/oj"),
            plughost: Some(PathBuf::from("/app/core/bin/oj-plughost")),
            oj_home: Some(PathBuf::from("/app/core")),
        };
        let played = spec(&files, PathBuf::from("/p/song.oj"), None);
        assert_eq!(played.args, vec![OsString::from("--play")]);
        assert_eq!(played.ws, "127.0.0.1:0");
        assert_eq!(
            played.env,
            vec![
                (OsString::from("OJ_HOME"), OsString::from("/app/core")),
                (
                    OsString::from("OJ_PLUGHOST"),
                    OsString::from("/app/core/bin/oj-plughost")
                ),
            ]
        );
        let null = spec(&files, PathBuf::from("/p/song.oj"), Some("null".into()));
        assert_eq!(
            null.args,
            vec![OsString::from("--device"), OsString::from("null")]
        );
        let bare = locate::CoreFiles {
            plughost: None,
            oj_home: None,
            ..files
        };
        assert!(spec(&bare, PathBuf::from("/p/song.oj"), Some("".into()))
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

    #[test]
    fn the_page_names_its_choice_in_kebab_case() {
        let open: ProjectChoice = serde_json::from_str("\"open\"").unwrap();
        assert_eq!(open, ProjectChoice::Open);
        let default: ProjectChoice = serde_json::from_str("\"default\"").unwrap();
        assert_eq!(default, ProjectChoice::Default);
        assert!(serde_json::from_str::<ProjectChoice>("\"/etc/passwd\"").is_err());
    }
}
