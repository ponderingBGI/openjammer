//! The OpenJammer native desktop shell (Tauri v2).
//!
//! The window shows the web interface (`bun run dev` in development, the bundled
//! `../dist` in a release build). The sound comes from the engine in `core/`:
//! `oj serve` in its own process, started and supervised by [`core_engine`]. The
//! page talks to that engine itself, over the door the shell hands it; the
//! commands below are what only the app can do (projects, updates, the agent).

mod agent_program;
mod ai;
mod auth;
mod backup;
mod bridge;
mod core_engine;
mod fs;
mod logging;
mod sandbox;
mod update_gate;
mod updater;

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::Manager;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, serde::Serialize)]
struct PluginWindowShellInfo {
    label: String,
    plugin_name: String,
    owner: String,
    has_gui: bool,
    bypassed: bool,
    dirty: bool,
}
#[derive(Default)]
struct PluginWindowShellState(Mutex<HashMap<String, PluginWindowShellInfo>>);

#[tauri::command]
fn plugin_window_shell_open(
    app: tauri::AppHandle,
    node_id: String,
    project_id: String,
    plugin_name: String,
    owner: String,
    has_gui: bool,
    state: tauri::State<'_, PluginWindowShellState>,
) -> Result<(), String> {
    let safe = node_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    let label = format!("plugin-{safe}");
    if let Some(window) = app.get_webview_window(&label) {
        window.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }
    state
        .0
        .lock()
        .map_err(|_| "plugin window mutex poisoned".to_string())?
        .insert(
            label.clone(),
            PluginWindowShellInfo {
                label: label.clone(),
                plugin_name: plugin_name.clone(),
                owner: owner.clone(),
                has_gui,
                bypassed: false,
                dirty: false,
            },
        );
    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "main window is unavailable".to_string())?;
    let geometry_key = format!("{project_id}:{node_id}");
    WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("index.html?plugin-window={label}&geometry={geometry_key}").into()),
    )
    .title(format!("{plugin_name} — {owner} — OpenJammer"))
    .inner_size(720.0, 520.0)
    .decorations(true)
    .parent(&main)
    .map_err(|error| error.to_string())?
    .build()
    .map_err(|error| error.to_string())?;
    Ok(())
}
#[tauri::command]
fn plugin_window_shell_info(
    label: String,
    state: tauri::State<'_, PluginWindowShellState>,
) -> Result<PluginWindowShellInfo, String> {
    state
        .0
        .lock()
        .map_err(|_| "plugin window mutex poisoned".to_string())?
        .get(&label)
        .cloned()
        .ok_or_else(|| "plugin window metadata is unavailable".to_string())
}
#[tauri::command]
fn plugin_window_shell_close(app: tauri::AppHandle, label: String) -> Result<(), String> {
    app.get_webview_window(&label)
        .ok_or_else(|| "plugin window is unavailable".to_string())?
        .close()
        .map_err(|error| error.to_string())
}
#[tauri::command]
fn plugin_window_always_on_top(
    app: tauri::AppHandle,
    label: String,
    always_on_top: bool,
) -> Result<(), String> {
    app.get_webview_window(&label)
        .ok_or_else(|| "plugin window is unavailable".to_string())?
        .set_always_on_top(always_on_top)
        .map_err(|error| error.to_string())
}
#[tauri::command]
fn plugin_window_focus_host(app: tauri::AppHandle) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or_else(|| "main window is unavailable".to_string())?
        .set_focus()
        .map_err(|error| error.to_string())
}

/// Snapshot the current user data before an update installs — the frontend passes
/// its exported `localStorage`; the Pi agent dir is copied natively. Best-effort:
/// a failed backup never fails the caller. Records the OUTGOING version + channel
/// so a later rollback knows its target.
#[tauri::command]
fn update_backup(
    webview_state: String,
    app: tauri::AppHandle,
    config: tauri::State<'_, updater::AutoUpdateConfig>,
) {
    let version = app.package_info().version.to_string();
    let channel = match config.0.lock().unwrap_or_else(|p| p.into_inner()).channel {
        updater::Channel::Stable => "stable",
        updater::Channel::Canary => "canary",
    };
    backup::snapshot(&app, &version, channel, &webview_state);
}

/// Restore the last-good snapshot for a rollback: copies the Pi agent dir back and
/// returns the version to pin to + the webview state for the frontend to re-import
/// (`null` when there's no snapshot). The UI then pins + turns auto-update off.
#[tauri::command]
fn update_rollback(app: tauri::AppHandle) -> Option<backup::RestoreData> {
    backup::restore(&app)
}

/// Tauri-managed holder for the `tracing` non-blocking writer's flush guard.
/// Held for the process lifetime: dropping it (on app teardown) flushes any
/// buffered NDJSON records out of the background writer. A newtype so it can be
/// `manage`d without leaking the `tracing_appender` type into command handlers.
struct LogGuard(#[allow(dead_code)] tracing_appender::non_blocking::WorkerGuard);

/// Install a process-wide panic hook that routes a host panic through the SAME
/// off-RT `tracing` channel as everything else, so the most catastrophic class
/// (a Rust panic on a control thread) is VISIBLE in the NDJSON record instead of
/// dying silently. The previous default hook (stderr only) is chained after ours
/// so a debug terminal still shows the backtrace. The audio thread never panics
/// through here — it owns the engine inside cpal and has no `tracing` dep.
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Best-effort structured capture: location + payload, no allocation on any
        // RT path (this is a control-thread panic by construction).
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "non-string panic payload".to_string());
        tracing::error!(target: "panic", location = %location, payload = %payload, "host panic");
        // Chain the original hook so stderr / debugger behaviour is preserved.
        default_hook(info);
    }));
}

/// Build and run the Tauri application. Shared between the desktop binary
/// (`main.rs`) and any future mobile entry point (the Tauri convention).
///
/// `setup` starts the engine under a supervisor. A missing engine or sound card
/// never fails the app: the page says what is wrong.
pub fn run() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let launch = core_engine::launch_from(&args);
    // The native auto-updater plugin is registered on Win + Linux, and on macOS
    // once the build is notarized (the `apple-notarized` feature — see
    // OWNER-PROVISIONING.md §4). A non-notarized macOS build ships a manual `.dmg`
    // and leaves the updater commands inert.
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(any(
        windows,
        target_os = "linux",
        all(target_os = "macos", feature = "apple-notarized")
    ))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    // The folder chooser behind Open and New. Used from Rust only.
    let builder = builder.plugin(tauri_plugin_dialog::init());
    // Justified panic (Phase-4 scoped panic guard): top-level app bring-up. A
    // failure to generate the Tauri context / start the event loop is a fatal
    // startup bug with no recoverable in-app fallback — there is no instrument yet
    // to keep playing — so a clear panic at the entry point is the honest outcome.
    #[allow(clippy::expect_used)]
    builder
        // Ableton-style install-after-close: if the user has auto-update on and
        // a verified update is staged, apply it silently on the way out (no
        // relaunch, no mid-session interruption). Best-effort; never blocks
        // quitting. macOS: no-op until the build is notarized.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                updater::install_on_quit(window.app_handle());
            }
        })
        .setup(move |app| {
            // Bring up the off-RT structured logging sink (human stderr + a
            // daily-rolling NDJSON file under the platform log dir) and PARK its
            // flush guard in managed state for the process lifetime — dropping the
            // guard flushes the non-blocking writer, so it must outlive `setup`.
            // The file is fed ONLY by the off-RT path (tracing call sites on the
            // control thread + this panic hook); the audio callback never touches
            // it. Best-effort: if the log dir is unavailable we skip the file sink
            // rather than fail startup.
            if let Ok(log_dir) = app.path().app_log_dir() {
                if std::fs::create_dir_all(&log_dir).is_ok() {
                    let guard = logging::init_logging(&log_dir);
                    app.manage(LogGuard(guard));
                    install_panic_hook();
                }
            }

            let core = core_engine::setup(app, &launch);
            app.manage(core);
            app.manage(PluginWindowShellState::default());
            // The at-most-one warm Pi child for the session (Phase 1: instant feel).
            app.manage(ai::WarmChildState::default());
            // The loopback tool bridge (Phase 3: real graph reads round-trip to Pi).
            app.manage(bridge::BridgeState::default());
            // The audio-safe update gate: the updater stages into it, and the
            // install is refused while audio plays.
            app.manage::<updater::UpdateGateState>(std::sync::Arc::new(
                update_gate::UpdateGate::new(),
            ));
            // The staged-update holder the native updater downloads into before
            // the audio-idle install (Win/Linux, and macOS when notarized).
            #[cfg(any(
                windows,
                target_os = "linux",
                all(target_os = "macos", feature = "apple-notarized")
            ))]
            app.manage(updater::PendingUpdate::default());
            // The native mirror of the auto-update preference (toggle + channel),
            // read by the install-after-close handler. Synced from the UI on mount.
            app.manage(updater::AutoUpdateConfig::default());
            open_main_window(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            plugin_window_shell_open,
            plugin_window_shell_info,
            plugin_window_shell_close,
            plugin_window_always_on_top,
            plugin_window_focus_host,
            ai::ai_run,
            ai::ai_command,
            ai::ai_prewarm,
            ai::ai_restart,
            ai::ai_set_learning,
            ai::ai_get_learning,
            ai::ai_forget,
            ai::ai_sessions,
            ai::ai_session_messages,
            bridge::ai_tool_result,
            ai::ai_save_self_package,
            auth::auth_status,
            auth::auth_store_key,
            auth::auth_clear,
            auth::auth_begin_oauth,
            auth::auth_validate_key,
            updater::update_check_and_stage,
            updater::update_install_if_idle,
            updater::update_set_config,
            updater::update_status,
            update_backup,
            update_rollback,
            agent_program::agent_program,
            agent_program::agent_extension_open,
            core_engine::core_engine_status,
            core_engine::core_engine_restart,
            core_engine::core_project,
            core_engine::core_projects,
            core_engine::core_open_recent,
            core_engine::core_export_project,
            core_engine::core_save_render,
            core_engine::core_audio_choice,
            core_engine::core_audio_remember,
            core_engine::core_allow_worker,
            core_engine::core_allow_written,
            core_engine::core_write_kind,
            core_engine::core_read_kind,
            core_engine::core_rust_state,
            core_engine::core_rust_install,
            core_engine::core_rust_install_from_settings,
            core_engine::core_rust_cancel,
            core_engine::core_rust_remove
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenJammer tauri application")
        .run(move |app, event| {
            // The engine never outlives the app: stopped politely here (it
            // tidies its files up), and on Linux killed by the kernel if the
            // app dies without getting here.
            if let tauri::RunEvent::Exit = event {
                if let Some(core) = app.try_state::<core_engine::CoreState>() {
                    core.stop();
                }
            }
        });
}

/// Open the main window from its `tauri.conf.json` entry (which has
/// `create: false`, so it is made here) on [`core_engine::CORE_PAGE`], which
/// tells the page its engine is the app's.
fn open_main_window(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or("tauri.conf.json names no main window")?;
    config.url = WebviewUrl::App(core_engine::CORE_PAGE.into());
    WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?;
    Ok(())
}
