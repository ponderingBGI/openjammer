//! The OpenJammer native desktop shell (Tauri v2).
//!
//! The window shows the web interface (`bun run dev` in development, the bundled
//! `../dist` in a release build). The sound comes from the engine in `core/`:
//! `oj serve` in its own process, started and supervised by [`core_engine`]. The
//! page talks to that engine itself, over the door the shell hands it; the
//! commands below are what only the app can do (projects, the person's sample folders, updates, an
//! agent outside the app).

mod agent_program;
mod assistant;
mod awake;
mod backup;
mod chatgpt;
mod core_engine;
mod folder_watch;
mod folders;
mod fs;
mod held_jobs;
mod logging;
mod media;
mod paper;
mod update_gate;
mod updater;

use tauri::{Emitter, Manager};
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn plugin_window_focus_host(app: tauri::AppHandle) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or_else(|| "main window is unavailable".to_string())?
        .set_focus()
        .map_err(|error| error.to_string())
}

/// Snapshot the current user data before an update installs — the frontend passes
/// its exported `localStorage`. Best-effort:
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

/// Restore the last-good snapshot for a rollback: returns the version to pin to + the webview state for the frontend to re-import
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
        // The page begins anew: what the one before had started has nobody to
        // talk to any more.
        .on_page_load(|webview, load| {
            if webview.label() == "main" && load.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<assistant::Assistants>().leave();
            }
        })
        // Ableton-style install-after-close: if the user has auto-update on and
        // a verified update is staged, apply it silently on the way out (no
        // relaunch, no mid-session interruption). Best-effort; never blocks
        // quitting. macOS: no-op until the build is notarized.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<awake::Awake>().holds_close() {
                    api.prevent_close();
                    let _ = window.emit(awake::CLOSE_HELD, ());
                    return;
                }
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
            if let Ok(log_dir) = app.path().app_log_dir()
                && std::fs::create_dir_all(&log_dir).is_ok()
            {
                let guard = logging::init_logging(&log_dir);
                app.manage(LogGuard(guard));
                install_panic_hook();
            }

            let core = core_engine::setup(app, &launch);
            app.manage(core);
            app.manage(folder_watch::Watched::default());
            #[cfg(target_os = "linux")]
            quit_when_asked(app.handle().clone());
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
        .manage(chatgpt::ChatGpt::default())
        .manage(assistant::Assistants::default())
        .manage(awake::Awake::default())
        .manage(held_jobs::HeldJobs::default())
        .manage(std::sync::Arc::new(
            core_engine::fetch_plugin::Fetches::default(),
        ))
        .invoke_handler(tauri::generate_handler![
            plugin_window_focus_host,
            updater::update_check_and_stage,
            updater::update_install_if_idle,
            updater::update_set_config,
            updater::update_status,
            update_backup,
            update_rollback,
            agent_program::agent_program,
            agent_program::agent_extension_open,
            assistant::assistant_state,
            assistant::assistant_folder,
            assistant::models::assistant_models,
            media::media_plays,
            assistant::assistant_sandbox,
            assistant::assistant_unasked,
            assistant::assistant_memory,
            assistant::assistant_memory_keep,
            assistant::assistant_open,
            assistant::assistant_say,
            assistant::assistant_answer,
            assistant::assistant_close,
            assistant::call::assistant_call_open,
            assistant::call::assistant_call_answer,
            assistant::call::assistant_call_hear,
            assistant::call::assistant_call_close,
            assistant::ear::assistant_ear_open,
            assistant::ear::assistant_ear_hear,
            assistant::ear::assistant_ear_stop,
            assistant::ear::assistant_ear_close,
            assistant::ear::assistant_transcribe,
            awake::core_playing,
            held_jobs::job_hold,
            held_jobs::jobs_held,
            folders::folder_pick,
            folders::folder_songs,
            folders::folder_list,
            folders::folder_read,
            folders::folder_add,
            folders::folder_watch,
            folders::folder_hear,
            chatgpt::chatgpt_sign_in,
            chatgpt::chatgpt_stop,
            chatgpt::chatgpt_token,
            chatgpt::chatgpt_sign_out,
            core_engine::core_engine_status,
            core_engine::core_engine_restart,
            core_engine::core_project,
            core_engine::core_projects,
            core_engine::core_open_recent,
            core_engine::core_new_starter,
            core_engine::core_look,
            core_engine::core_look_at_starter,
            core_engine::core_export_project,
            core_engine::core_save_render,
            core_engine::core_save_renders,
            core_engine::core_save_packed,
            core_engine::core_audio_choice,
            core_engine::core_audio_remember,
            core_engine::core_allow_worker,
            core_engine::core_allow_written,
            core_engine::core_install_plugins,
            core_engine::core_plugin_list,
            core_engine::core_plugin_files,
            core_engine::core_plugins_installed,
            core_engine::core_remove_plugin,
            core_engine::core_fetch_plugin,
            core_engine::core_fetch_plugin_stop,
            core_engine::core_write_kind,
            core_engine::core_read_kind,
            core_engine::core_rust_state,
            core_engine::core_rust_install,
            core_engine::core_rust_install_from_settings,
            core_engine::core_rust_cancel,
            core_engine::core_rust_remove,
            paper::window_paper
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenJammer tauri application")
        .run(move |app, event| {
            // The engine ends with the app: stopped politely here (it tidies
            // its files up). Only an app that crashes never gets here, and
            // on Linux the engine then plays on until the app is back.
            if let tauri::RunEvent::Exit = event
                && let Some(core) = app.try_state::<core_engine::CoreState>()
            {
                core.stop();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(assistants) = app.try_state::<assistant::Assistants>()
            {
                assistants.stop();
            }
        });
}

/// Quit as File > Quit does when the system or a person asks the process to
/// end (SIGTERM, SIGINT, SIGHUP): only a crash leaves the engine playing.
#[cfg(target_os = "linux")]
fn quit_when_asked(app: tauri::AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static ASKED: AtomicBool = AtomicBool::new(false);
    extern "C" fn asked(_: libc::c_int) {
        ASKED.store(true, Ordering::SeqCst);
    }
    let handler = asked as extern "C" fn(libc::c_int);
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        // SAFETY: the handler only sets a flag, which is async-signal-safe.
        unsafe { libc::signal(signal, handler as libc::sighandler_t) };
    }
    let waits = std::thread::Builder::new().name("oj-quit".into());
    let _ = waits.spawn(move || {
        while !ASKED.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        app.exit(0);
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
    let mut window = WebviewWindowBuilder::from_config(app.handle(), &config)?
        .background_color(paper::last(app.handle()));
    if holds_no_picture(|name| std::env::var_os(name)) {
        // `index.html` reads it.
        window = window.initialization_script("window.__ojHoldsNoPicture = true;");
    }
    let window = window.build()?;
    load_again_after_a_crash(&window)?;
    Ok(())
}

/// Whether the last page cannot stay in sight while the next song loads.
/// WebKitGTK (2.52.6) ends the app, not only the page, when it is to hold a
/// picture and draws without DMA-BUF or without compositing. People set these
/// where a graphics driver shows an empty window otherwise.
fn holds_no_picture(var: impl Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    cfg!(target_os = "linux")
        && [
            "WEBKIT_DISABLE_DMABUF_RENDERER",
            "WEBKIT_DISABLE_COMPOSITING_MODE",
        ]
        .iter()
        .any(|name| var(name).is_some_and(|value| value != "0"))
}

/// The page runs in a process of its own. When that ends the engine plays on,
/// and the page is loaded again and finds the engine as it is. Linux only so
/// far.
#[cfg(target_os = "linux")]
fn load_again_after_a_crash(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use std::cell::Cell;
    use std::time::{Duration, Instant};
    use webkit2gtk::WebViewExt;
    window.with_webview(|webview| {
        // A page that ends as soon as it is loaded is left after a few times.
        let crashes = Cell::new((0u32, Instant::now()));
        webview
            .inner()
            .connect_web_process_terminated(move |view, why| {
                tracing::error!(target: "page", "the page's process ended: {why:?}");
                let (times, last) = crashes.get();
                let times = match last.elapsed() < Duration::from_secs(30) {
                    true => times + 1,
                    false => 1,
                };
                crashes.set((times, Instant::now()));
                if times <= 3 {
                    view.reload();
                }
            });
    })
}

#[cfg(not(target_os = "linux"))]
fn load_again_after_a_crash(_: &tauri::WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::holds_no_picture;

    #[test]
    fn a_window_that_draws_another_way_holds_no_picture() {
        let set = |set: &'static str, to: &'static str| {
            move |name: &str| (name == set).then(|| std::ffi::OsString::from(to))
        };
        assert!(!holds_no_picture(|_| None));
        assert!(holds_no_picture(set("WEBKIT_DISABLE_DMABUF_RENDERER", "1")));
        assert!(holds_no_picture(set(
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "1"
        )));
        // To WebKit this is not set.
        assert!(!holds_no_picture(set(
            "WEBKIT_DISABLE_DMABUF_RENDERER",
            "0"
        )));
    }
}
