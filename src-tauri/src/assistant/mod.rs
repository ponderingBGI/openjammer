//! The assistant a person uses already, at work in Openjammer: their own
//! Claude Code, Codex or Pi, started as it is on this computer and signed in
//! as it is there. Openjammer never sees who they are or what pays for it.
//!
//! The page talks to it line by line, as each of them speaks
//! (`src/ai/assistant/`). What it may do is decided here and not in the page:
//! by itself it is given the tools of Openjammer and nothing of the computer.
//! A person who wants more picks the folder it works in, in the system's own
//! dialog, and says there too when it need not ask before it acts.

pub mod call;
pub mod ear;
mod guard;
pub mod models;
mod programs;
mod serve;
mod talks;

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
#[cfg(unix)]
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use programs::Who;
use talks::{Begin, Talk};

/// What the page hears of an assistant: a line it wrote, a tool it uses, or
/// that it is gone.
const EVENT: &str = "assistant";

/// How far an assistant may reach. Without a folder: Openjammer alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Reach {
    folder: Option<PathBuf>,
    /// It acts without asking first.
    #[serde(default)]
    unasked: bool,
}

/// What the page is told about it.
#[derive(Debug, Serialize)]
pub struct Told {
    here: Vec<Who>,
    folder: Option<String>,
    unasked: bool,
}

/// One that runs.
struct Running {
    child: Child,
    /// Gone once its input was closed.
    input: Option<ChildStdin>,
    who: Who,
    reach: Reach,
    /// How a session of it begins ([`guard::session`]).
    session: Value,
    /// The conversation it is in.
    talk: Talk,
    /// Its instructions and what else it reads at its start.
    room: PathBuf,
}

/// How long one that was told to end may take to end what it has started.
#[cfg(unix)]
const ENDS_IN: Duration = Duration::from_millis(1500);

impl Running {
    fn tell(&mut self, line: &Value) -> Result<(), String> {
        let input = self.input.as_mut().ok_or("It does not listen any more.")?;
        writeln!(input, "{line}")
            .and_then(|()| input.flush())
            .map_err(|e| e.to_string())
    }

    /// Tell it to end, and all it has started: what is on the `PATH` may be
    /// a small program that runs the real one, and that would work on alone.
    fn tell_to_end(&mut self) {
        self.input.take();
        #[cfg(unix)]
        self.signal(libc::SIGTERM);
    }

    /// Whether any of its group is there to be signalled. It leads a group of
    /// its own ([`assistant_open`] starts it so).
    #[cfg(unix)]
    fn signal(&self, signal: libc::c_int) -> bool {
        let Ok(group) = libc::pid_t::try_from(self.child.id()) else {
            return false;
        };
        // SAFETY: `kill` takes two numbers and touches no memory of ours.
        unsafe { libc::kill(-group, signal) == 0 }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.tell_to_end();
        #[cfg(unix)]
        {
            let told = Instant::now();
            // Its leader is taken off the list once it has ended, so what is left of the group shows.
            while told.elapsed() < ENDS_IN {
                let _ = self.child.try_wait();
                if !self.signal(0) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            self.signal(libc::SIGKILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.room);
    }
}

#[derive(Default)]
pub struct Assistants {
    running: Arc<Mutex<HashMap<u64, Running>>>,
    count: AtomicU64,
    serve: serve::Served,
    ear: ear::Ears,
    call: call::Call,
}

impl Assistants {
    /// End them all without waiting for it: the page they were for is gone,
    /// and the next one may start its own at once.
    pub fn leave(&self) {
        let mut all = std::mem::take(&mut *lock(&self.running));
        all.values_mut().for_each(Running::tell_to_end);
        // Each is waited for as it goes, which must not hold up the window.
        std::thread::spawn(move || drop(all));
        self.ear.close();
        self.call.close();
    }

    /// End them all: the app closes.
    pub fn stop(&self) {
        let mut all = std::mem::take(&mut *lock(&self.running));
        // All at once, so the app waits for the slowest and not for each.
        all.values_mut().for_each(Running::tell_to_end);
        drop(all);
        self.ear.close();
        self.call.close();
    }
}

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

fn kept_in(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("assistant.json"))
}

/// How far it may reach. A file that is missing or broken gives it nothing,
/// and so does a folder that is gone.
fn reach(file: &Path) -> Reach {
    let kept: Reach = std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    match kept.folder {
        Some(ref folder) if folder.is_dir() => kept,
        _ => Reach::default(),
    }
}

fn keep(file: &Path, reach: &Reach) -> Result<(), String> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(reach).map_err(|e| e.to_string())?;
    crate::fs::atomic_write_path(file, &bytes).map_err(|e| e.to_string())
}

fn told(reach: &Reach) -> Told {
    Told {
        here: programs::here(),
        folder: reach.folder.as_ref().map(|at| at.display().to_string()),
        unasked: reach.unasked,
    }
}

/// Which assistants are on this computer, and how far they may reach.
#[tauri::command(async)]
pub fn assistant_state(app: AppHandle) -> Result<Told, String> {
    Ok(told(&reach(&kept_in(&app)?)))
}

/// Have the person pick the folder it works in. Everything it may do from
/// then on it does as them, so it asks before it acts until they say
/// otherwise.
#[tauri::command(async)]
pub fn assistant_folder(app: AppHandle) -> Result<Told, String> {
    let file = kept_in(&app)?;
    let before = reach(&file);
    let mut dialog = app
        .dialog()
        .file()
        .set_title("The folder your assistant works in");
    if let Some(folder) = &before.folder {
        dialog = dialog.set_directory(folder);
    }
    let picked = dialog
        .blocking_pick_folder()
        .and_then(|picked| picked.into_path().ok());
    let Some(folder) = picked else {
        return Ok(told(&before));
    };
    let folder = folder.canonicalize().map_err(|e| e.to_string())?;
    let now = Reach {
        folder: Some(folder),
        unasked: before.unasked,
    };
    keep(&file, &now)?;
    Ok(told(&now))
}

/// Openjammer alone again.
#[tauri::command(async)]
pub fn assistant_sandbox(app: AppHandle) -> Result<Told, String> {
    let now = Reach::default();
    keep(&kept_in(&app)?, &now)?;
    Ok(told(&now))
}

/// Whether it acts without asking. Turning it on is asked about in a dialog of
/// the system, which nothing in the page can answer.
#[tauri::command(async)]
pub fn assistant_unasked(app: AppHandle, on: bool) -> Result<Told, String> {
    let file = kept_in(&app)?;
    let mut now = reach(&file);
    let Some(folder) = &now.folder else {
        return Err("Pick the folder it works in first.".into());
    };
    if on && !now.unasked {
        let yes = app
            .dialog()
            .message(format!(
                "It will run commands and change files as you, without asking first. It starts in {}, and nothing keeps it there.",
                folder.display()
            ))
            .title("Let your assistant act without asking?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Let it".into(),
                "Keep asking".into(),
            ))
            .blocking_show();
        if !yes {
            return Ok(told(&now));
        }
    }
    now.unasked = on;
    keep(&file, &now)?;
    Ok(told(&now))
}

/// More than the page ever keeps, and still nothing for a model to choke on.
const MOST_MEMORY: usize = 32 * 1024;

fn memory_in(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("assistant-memory.md"))
}

/// What the assistant knows of the person, whichever program it runs on: a
/// text of theirs, which they can change by hand.
#[tauri::command(async)]
pub fn assistant_memory(app: AppHandle) -> Result<String, String> {
    match std::fs::read(memory_in(&app)?) {
        Ok(bytes) => {
            Ok(String::from_utf8_lossy(&bytes[..bytes.len().min(MOST_MEMORY)]).into_owned())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn assistant_memory_keep(app: AppHandle, text: String) -> Result<(), String> {
    if text.len() > MOST_MEMORY {
        return Err("That is too much to remember.".into());
    }
    let file = memory_in(&app)?;
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    crate::fs::atomic_write_path(&file, text.as_bytes()).map_err(|e| e.to_string())
}

/// One that was started.
#[derive(Debug, Serialize)]
pub struct Opened {
    id: u64,
    /// It knows what was said before: it goes on in its last conversation.
    on: bool,
}

/// Start one. `tools` is what Openjammer lets it do, as the page describes it;
/// each use of one comes to the page as an event and waits for
/// [`assistant_answer`].
// Each is what the page says by its name.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn assistant_open(
    app: AppHandle,
    state: tauri::State<'_, Assistants>,
    who: Who,
    model: String,
    level: String,
    instructions: String,
    tools: Value,
    begin: Begin,
) -> Result<Opened, String> {
    let program =
        programs::find(who).ok_or_else(|| format!("{} is not on this computer.", who.name()))?;
    let reach = reach(&kept_in(&app)?);
    let id = state.count.fetch_add(1, Ordering::Relaxed) + 1;
    let asks = who == Who::Claude && reach.folder.is_some() && !reach.unasked;
    let teller = app.clone();
    let door = state
        .serve
        .open(id, &tools, asks, move |call, name, args| {
            let _ = teller.emit(
                EVENT,
                json!({ "id": id, "call": call, "name": name, "args": args }),
            );
        })
        .await?;

    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let room = room_in(&cache, &instructions, &tools).map_err(|e| e.to_string())?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let talk = Talk::begin(&data, who, reach.folder.as_deref(), &tools, begin);
    let on = talk.on.is_some();
    let session = guard::session(
        reach
            .folder
            .as_deref()
            .unwrap_or(&room.join(programs::EMPTY)),
        reach.folder.as_deref(),
        (reach.folder.is_some() && !reach.unasked)
            .then(|| room.join(programs::GATE))
            .as_deref(),
        &door,
        &instructions,
    );
    let folder = reach.folder.clone();
    let started = programs::command(
        who, &program, &model, &level, &room, &reach, &door, &talk, &data,
    )
    .and_then(|mut command| {
        #[cfg(unix)]
        command.process_group(0);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("{} did not start: {e}", who.name()))
    });
    let mut child = match started {
        Ok(child) => child,
        Err(why) => {
            state.serve.close(id);
            let _ = std::fs::remove_dir_all(&room);
            return Err(why);
        }
    };
    let (input, out, err) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    lock(&state.running).insert(
        id,
        Running {
            child,
            input,
            who,
            reach,
            session,
            talk: talk.clone(),
            room,
        },
    );
    let last = Arc::new(Mutex::new(String::new()));
    if let Some(err) = err {
        let last = last.clone();
        listen("oj-assistant-err", err, move |line| {
            tracing::debug!(target: "assistant", "{}: {line}", who.name());
            if !line.trim().is_empty() {
                *lock(&last) = line;
            }
        });
    }
    if let Some(out) = out {
        let running = state.running.clone();
        let _ = std::thread::Builder::new()
            .name("oj-assistant".into())
            .spawn(move || {
                for line in lines(out) {
                    // Some print a word of greeting before they speak JSON.
                    if let Ok(line @ Value::Object(_)) = serde_json::from_str(&line) {
                        if who == Who::Codex
                            && let Some(id) = line["result"]["thread"]["id"].as_str()
                        {
                            talk.keep(id);
                        }
                        let answer = (who == Who::Agy)
                            .then(|| guard::answered(folder.as_deref(), &line))
                            .flatten();
                        if let Some(answer) = answer {
                            if let Some(one) = lock(&running).get_mut(&id) {
                                let _ = one.tell(&answer);
                            }
                            continue;
                        }
                        let _ = app.emit(EVENT, json!({ "id": id, "line": line }));
                    }
                }
                if let Some(state) = app.try_state::<Assistants>() {
                    state.serve.close(id);
                }
                let gone = lock(&running).remove(&id);
                drop(gone);
                let why = lock(&last).clone();
                let _ = app.emit(EVENT, json!({ "id": id, "ended": why }));
            });
    }
    Ok(Opened { id, on })
}

/// A folder of its own for one start: what it is told, and an empty one to be
/// in when it has none of the person's.
fn room_in(cache: &Path, instructions: &str, tools: &Value) -> std::io::Result<PathBuf> {
    let room = cache
        .join("assistant")
        .join(uuid::Uuid::new_v4().to_string());
    let agent = room.join(programs::EMPTY).join(programs::AGENT);
    std::fs::create_dir_all(agent.parent().unwrap_or(&room))?;
    std::fs::write(agent, programs::agent(instructions))?;
    let hooks = room.join(programs::HOOKS);
    std::fs::create_dir_all(hooks.parent().unwrap_or(&room))?;
    std::fs::write(hooks, programs::hooks())?;
    std::fs::write(room.join(programs::INSTRUCTIONS), instructions)?;
    std::fs::write(room.join(programs::TOOLS), serde_json::to_vec(tools)?)?;
    std::fs::write(room.join(programs::PI_EXTENSION), programs::PI)?;
    Ok(room)
}

/// The lines of what a program writes, split at `\n` alone: a JSON string may
/// hold any other end of a line.
fn lines(from: impl Read) -> impl Iterator<Item = String> {
    BufReader::new(from)
        .split(b'\n')
        .map_while(Result::ok)
        .map(|line| String::from_utf8_lossy(&line).trim_end().to_string())
}

fn listen(
    name: &str,
    from: impl Read + Send + 'static,
    mut hear: impl FnMut(String) + Send + 'static,
) {
    let _ = std::thread::Builder::new()
        .name(name.into())
        .spawn(move || lines(from).for_each(&mut hear));
}

/// Say a line to one. What would widen its reach is refused ([`guard`]).
#[tauri::command(async)]
pub fn assistant_say(
    state: tauri::State<'_, Assistants>,
    id: u64,
    line: Value,
) -> Result<(), String> {
    let mut running = lock(&state.running);
    let one = running.get_mut(&id).ok_or("It is not running any more.")?;
    let line = guard::pass(
        one.who,
        one.reach.folder.as_deref(),
        one.reach.unasked,
        &one.session,
        &one.talk,
        line,
    )?;
    one.tell(&line)
}

/// What a tool answered, for the assistant that used it.
#[tauri::command]
pub fn assistant_answer(state: tauri::State<'_, Assistants>, call: u64, ok: bool, text: String) {
    state.serve.answer(call, ok, text);
}

#[tauri::command(async)]
pub fn assistant_close(state: tauri::State<'_, Assistants>, id: u64) {
    state.serve.close(id);
    let gone = lock(&state.running).remove(&id);
    drop(gone);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_missing_or_broken_or_gone_gives_it_nothing() {
        let room = std::env::temp_dir().join(format!("oj-reach-{}", uuid::Uuid::new_v4()));
        let file = room.join("data/assistant.json");
        assert_eq!(reach(&file), Reach::default());
        let full = Reach {
            folder: Some(room.clone()),
            unasked: true,
        };
        keep(&file, &full).unwrap();
        assert_eq!(reach(&file), full);
        // Without its folder it is not let loose somewhere else.
        let gone = Reach {
            folder: Some(room.join("gone")),
            unasked: true,
        };
        keep(&file, &gone).unwrap();
        assert_eq!(reach(&file), Reach::default());
        std::fs::write(&file, "{").unwrap();
        assert_eq!(reach(&file), Reach::default());
        std::fs::remove_dir_all(&room).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn what_it_has_started_ends_with_it() {
        let room = std::env::temp_dir().join(format!("oj-ends-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&room).unwrap();
        // A small program that runs the real one, which does not listen.
        let mut child = std::process::Command::new("sh")
            .args([
                "-c",
                "sh -c 'trap \"\" TERM; echo $$; while :; do sleep 0.1; done' & wait",
            ])
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut said = lines(child.stdout.take().unwrap());
        let real: libc::pid_t = said.next().unwrap().parse().unwrap();
        // SAFETY: as in `Running::signal`.
        let there = || unsafe { libc::kill(real, 0) == 0 };
        assert!(there());
        drop(Running {
            input: child.stdin.take(),
            child,
            who: Who::Claude,
            reach: Reach::default(),
            session: Value::Null,
            talk: Talk::default(),
            room: room.clone(),
        });
        // Whoever takes it off the list now may need a moment.
        let killed = Instant::now();
        while there() && killed.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!there());
        assert!(!room.exists());
    }

    #[test]
    fn a_line_ends_only_where_the_program_ended_it() {
        let said = "{\"a\":\"one\u{2028}two\"}\r\n\nlast";
        let heard: Vec<_> = lines(said.as_bytes()).collect();
        assert_eq!(heard, ["{\"a\":\"one\u{2028}two\"}", "", "last"]);
    }
}
