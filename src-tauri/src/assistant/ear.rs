//! Hears what is said to the assistant, with ears that are on this computer
//! already.
//!
//! The first is Claude Code's own dictation. It takes a microphone and a
//! terminal, so it gets both: Claude Code runs in a terminal nobody sees and
//! its microphone is a sound source of ours, into which the page puts what the
//! person says while they say it. The words come back by a hook before Claude
//! Code does anything with them, and go no further there. So it hears what the
//! patch sends to the assistant and never the room. That needs PipeWire: it is
//! there on Linux alone.
//!
//! The second is Superwhisper, where the person has it: it is given the sound
//! when it is over, and puts nothing anywhere.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use super::{kept_in, lock, programs, reach, Assistants};

/// How long Superwhisper may take: a minute of speech, on a slow line.
const TRANSCRIBED_WITHIN: Duration = Duration::from_secs(20);

fn bytes(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(sent) => Ok(sent.clone()),
        InvokeBody::Json(_) => Err("a sound is sent as its bytes".into()),
    }
}

async fn away<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// Have Claude Code's dictation ready, anew when it was. It takes some seconds.
/// `language` is a language by its English name. `asks`: they talk now, so what it
/// has to know of them may be asked; nobody is disturbed by it before.
#[tauri::command]
pub async fn assistant_ear_open(
    app: AppHandle,
    language: String,
    asks: bool,
) -> Result<(), String> {
    let state = app.state::<Assistants>();
    let ears = state.ear.clone();
    let door = state.serve.hear(ears.hook()).await?;
    // In the person's own folder, which they may have let it into already.
    let folder = reach(&kept_in(&app)?).folder;
    let room = match folder {
        Some(folder) => folder,
        None => {
            let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
            cache.join("assistant").join("ear")
        }
    };
    away(move || {
        ears.open(&room, &language, &door, |room| {
            asks && app.dialog()
                .message(format!(
                    "To listen to you, Claude Code starts in {}. It asks once whether you trust that folder. It gets no tools there.",
                    room.display()
                ))
                .title("Claude Code asks: trust this folder?")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Yes, I trust it".into(),
                    "No".into(),
                ))
                .blocking_show()
        })
    })
    .await
}

/// What the person says, while they say it: 16-bit samples, one channel, 48 kHz.
#[tauri::command]
pub fn assistant_ear_hear(
    state: tauri::State<'_, Assistants>,
    request: Request<'_>,
) -> Result<(), String> {
    state.ear.hear(&bytes(&request)?)
}

/// They are done: the words.
#[tauri::command]
pub async fn assistant_ear_stop(state: tauri::State<'_, Assistants>) -> Result<String, String> {
    let ears = state.ear.clone();
    away(move || ears.stop()).await
}

#[tauri::command(async)]
pub fn assistant_ear_close(state: tauri::State<'_, Assistants>) {
    state.ear.close();
}

/// The words in a WAV file, by Superwhisper.
#[tauri::command]
pub async fn assistant_transcribe(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let wav = bytes(&request)?;
    let program = programs::named("superwhisper").ok_or("Superwhisper is not on this computer.")?;
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("assistant");
    away(move || {
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let file = folder.join(format!("said-{}.wav", uuid::Uuid::new_v4()));
        std::fs::write(&file, wav).map_err(|e| e.to_string())?;
        let words = superwhisper(&program, &file);
        let _ = std::fs::remove_file(&file);
        words
    })
    .await
}

fn superwhisper(program: &Path, file: &Path) -> Result<String, String> {
    let run = |args: &[&std::ffi::OsStr]| -> Option<Value> {
        let ran = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .ok()?;
        serde_json::from_slice(&ran.stdout).ok()
    };
    // Which one an answer is of: it counts from one again when it is restarted.
    let which = |of: &Value| (of["session_id"].clone(), of["createdAt"].clone());
    let last = run(&["read".as_ref()]).map(|last| which(&last));
    let asked = run(&["transcribe".as_ref(), file.as_ref()])
        .filter(|said| said["ok"] == true)
        .ok_or("Superwhisper did not take it.")?;
    let until = Instant::now() + TRANSCRIBED_WITHIN;
    while Instant::now() < until {
        std::thread::sleep(Duration::from_millis(60));
        let Some(said) = run(&["read".as_ref()]) else {
            continue;
        };
        if said["session_id"] == asked["session_id"] && Some(which(&said)) != last {
            let words = said["prepared"].as_str().or(said["raw"].as_str());
            return Ok(words.unwrap_or_default().trim().to_string());
        }
    }
    Err("Superwhisper did not answer.".into())
}

#[cfg(not(target_os = "linux"))]
pub use elsewhere::Ears;
#[cfg(target_os = "linux")]
pub use linux::Ears;

#[cfg(not(target_os = "linux"))]
mod elsewhere {
    use super::super::serve::Door;
    use super::{Path, Value};

    const NONE: &str = "Claude Code can only be spoken to from here on Linux.";

    #[derive(Clone, Default)]
    pub struct Ears;

    impl Ears {
        pub fn hook(&self) -> impl Fn(Value) -> Value + Send + Sync + 'static {
            |_| Value::Null
        }
        pub fn open(
            &self,
            _: &Path,
            _: &str,
            _: &Door,
            _: impl Fn(&Path) -> bool,
        ) -> Result<(), String> {
            Err(NONE.into())
        }
        pub fn hear(&self, _: &[u8]) -> Result<(), String> {
            Err(NONE.into())
        }
        pub fn stop(&self) -> Result<String, String> {
            Err(NONE.into())
        }
        pub fn close(&self) {}
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::VecDeque;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::process::CommandExt;
    use std::process::Child;
    use std::sync::{mpsc, Arc, Mutex};

    use serde_json::json;

    use super::super::serve::Door;
    use super::{lock, programs, Command, Duration, Instant, Path, Stdio, Value};

    /// 20 milliseconds of 16-bit samples at 48 kHz.
    const PIECE: usize = 1920;
    /// Silence before the first word, while the microphone opens there.
    const BEFORE: usize = 5 * PIECE;
    /// What the sound system still holds when the last of it was written.
    const AFTER: Duration = Duration::from_millis(250);
    /// How long its start may take.
    const READY_WITHIN: Duration = Duration::from_secs(15);
    /// What Claude Code shows while it listens.
    const LISTENS: &str = "REC";

    #[derive(Clone, Default)]
    pub struct Ears {
        ear: Arc<Mutex<Option<Ear>>>,
        /// Where the hook puts the words.
        said: Arc<Mutex<Option<mpsc::Sender<String>>>>,
    }

    struct Ear {
        claude: Child,
        source: Child,
        terminal: File,
        /// What it showed since it was last looked at.
        shown: Arc<Mutex<Vec<u8>>>,
        /// What it has not heard yet.
        sound: Arc<Mutex<VecDeque<u8>>>,
        said: mpsc::Receiver<String>,
        talking: bool,
    }

    impl Drop for Ear {
        fn drop(&mut self) {
            for child in [&mut self.claude, &mut self.source] {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    fn until(most: Duration, mut done: impl FnMut() -> bool) -> bool {
        let end = Instant::now() + most;
        while Instant::now() < end {
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        done()
    }

    impl Ears {
        /// What is done with the words: they are kept, and Claude Code is told
        /// to do nothing with them.
        pub fn hook(&self) -> impl Fn(Value) -> Value + Send + Sync + 'static {
            let said = self.said.clone();
            move |heard| {
                if let (Some(words), Some(to)) = (heard["prompt"].as_str(), &*lock(&said)) {
                    let _ = to.send(words.trim().to_string());
                }
                json!({ "decision": "block", "reason": "Heard." })
            }
        }

        pub fn open(
            &self,
            room: &Path,
            language: &str,
            door: &Door,
            trust: impl Fn(&Path) -> bool,
        ) -> Result<(), String> {
            let mut ear = lock(&self.ear);
            *ear = None;
            let (to, said) = mpsc::channel();
            *lock(&self.said) = Some(to);
            *ear = Some(Ear::open(room, language, door, said, trust)?);
            Ok(())
        }

        pub fn hear(&self, sound: &[u8]) -> Result<(), String> {
            let mut ear = lock(&self.ear);
            let ear = ear.as_mut().ok_or("Nobody listens.")?;
            if !ear.talking {
                lock(&ear.shown).clear();
                while ear.said.try_recv().is_ok() {}
                ear.press(b" ")?;
                lock(&ear.sound).extend([0; BEFORE]);
                ear.talking = true;
            }
            lock(&ear.sound).extend(sound);
            Ok(())
        }

        pub fn stop(&self) -> Result<String, String> {
            let mut ear = lock(&self.ear);
            let ear = ear.as_mut().ok_or("Nobody listens.")?;
            if !std::mem::take(&mut ear.talking) {
                return Ok(String::new());
            }
            let sound = ear.sound.clone();
            until(Duration::from_secs(5), || lock(&sound).is_empty());
            std::thread::sleep(AFTER);
            let shown = String::from_utf8_lossy(&lock(&ear.shown)).into_owned();
            let words = if shown.contains(LISTENS) {
                ear.press(b" ")?;
                // Two words or fewer it writes down and waits: Enter sends them.
                ear.said
                    .recv_timeout(Duration::from_millis(700))
                    .or_else(|_| {
                        let _ = ear.press(b"\r");
                        ear.said.recv_timeout(Duration::from_millis(2500))
                    })
                    .map_err(|_| "Claude Code heard no words.".to_string())
            } else {
                Err("Claude Code did not listen.".into())
            };
            // What it was told it writes back into its line: that is emptied.
            std::thread::sleep(Duration::from_millis(120));
            ear.press(b"\x15")?;
            words
        }

        pub fn close(&self) {
            *lock(&self.ear) = None;
        }
    }

    impl Ear {
        fn open(
            room: &Path,
            language: &str,
            door: &Door,
            said: mpsc::Receiver<String>,
            trust: impl Fn(&Path) -> bool,
        ) -> Result<Self, String> {
            let claude = programs::named("claude").ok_or("Claude Code is not on this computer.")?;
            let player = programs::named("pw-cat").ok_or("PipeWire is not on this computer.")?;
            std::fs::create_dir_all(room).map_err(|e| e.to_string())?;

            let name = format!("openjammer-voice-{}", std::process::id());
            let mut source = Command::new(player)
                .args([
                    "--playback", "--raw", "--rate", "48000", "--channels", "1", "--format", "s16",
                    "--properties",
                    &format!(
                        "{{ media.class = \"Audio/Source\" node.name = \"{name}\" node.description = \"What is said to Openjammer\" priority.session = 1 }}"
                    ),
                    "-",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let sound = Arc::new(Mutex::new(VecDeque::new()));
            if let Some(into) = source.stdin.take() {
                let sound = sound.clone();
                let _ = std::thread::Builder::new()
                    .name("oj-voice".into())
                    .spawn(move || feed(into, &sound));
            }

            let settings = json!({
                "language": language,
                "voice": { "enabled": true, "mode": "tap" },
                "hooks": { "UserPromptSubmit": [{ "hooks": [{
                    "type": "http",
                    "url": door.url,
                    "timeout": 5,
                    "headers": { "Authorization": "Bearer $OPENJAMMER_TOOLS_KEY" },
                    "allowedEnvVars": ["OPENJAMMER_TOOLS_KEY"],
                }] }] },
            });
            let mut command = Command::new(claude);
            command
                .args(["--restricted", "--strict-mcp-config", "--tools", ""])
                .args(["--settings", &settings.to_string()])
                .current_dir(room)
                .env("PATH", programs::path())
                .env("TERM", "xterm-256color")
                .env("OPENJAMMER_TOOLS_KEY", &door.key)
                // The microphone it finds, by either way it looks for one.
                .env("PULSE_SOURCE", &name)
                .env("PIPEWIRE_ALSA", format!("{{ target.object = \"{name}\" }}"));
            let started = in_terminal(command);
            let (claude, terminal) = match started {
                Ok(started) => started,
                Err(e) => {
                    let _ = source.kill();
                    let _ = source.wait();
                    return Err(e.to_string());
                }
            };
            let shown = Arc::new(Mutex::new(Vec::new()));
            let mut ear = Ear {
                claude,
                source,
                terminal,
                shown: shown.clone(),
                sound,
                said,
                talking: false,
            };
            let mut from = ear.terminal.try_clone().map_err(|e| e.to_string())?;
            let _ = std::thread::Builder::new()
                .name("oj-ear".into())
                .spawn(move || {
                    let mut piece = [0; 4096];
                    while let Ok(read @ 1..) = from.read(&mut piece) {
                        lock(&shown).extend(&piece[..read]);
                    }
                });
            ear.settle(room, trust)?;
            Ok(ear)
        }

        /// Wait until it stands there and has nothing more to show.
        fn settle(&mut self, room: &Path, trust: impl Fn(&Path) -> bool) -> Result<(), String> {
            let mut asked = false;
            let mut end = Instant::now() + READY_WITHIN;
            let mut before = 0;
            let mut still = Instant::now();
            while Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
                if let Ok(Some(how)) = self.claude.try_wait() {
                    tracing::debug!(target: "assistant", "{}", plain(&lock(&self.shown)));
                    return Err(format!("Claude Code ended ({how})."));
                }
                let shown = lock(&self.shown).len();
                if shown != before {
                    (before, still) = (shown, Instant::now());
                }
                if shown < 500 || still.elapsed() < Duration::from_millis(500) {
                    continue;
                }
                let text = plain(&lock(&self.shown));
                // What it asks once about a folder it does not know is for the
                // person to answer. Its cursor is on No.
                if !asked && text.contains("Trust") && text.contains("folder?") {
                    asked = true;
                    if !trust(room) {
                        return Err("Claude Code was not let into its folder.".into());
                    }
                    lock(&self.shown).clear();
                    before = 0;
                    self.press(b"\x1b[B")?;
                    std::thread::sleep(Duration::from_millis(150));
                    self.press(b"\r")?;
                    end = Instant::now() + READY_WITHIN;
                    continue;
                }
                return Ok(());
            }
            Err("Claude Code did not get ready.".into())
        }

        fn press(&mut self, keys: &[u8]) -> Result<(), String> {
            self.terminal.write_all(keys).map_err(|e| e.to_string())
        }
    }

    /// The letters of what a terminal was shown, without what moves the cursor.
    fn plain(shown: &[u8]) -> String {
        let text = String::from_utf8_lossy(shown);
        let mut plain = String::new();
        let mut letters = text.chars();
        while let Some(letter) = letters.next() {
            if letter != '\x1b' {
                plain.push(letter);
            } else if letters.next() == Some('[') {
                // A word that is drawn in parts is one still.
                letters.by_ref().find(|c| ('@'..='~').contains(c));
            }
        }
        plain
    }

    /// Play what there is to hear, at the pace it was said, and silence else.
    fn feed(mut into: impl Write, sound: &Mutex<VecDeque<u8>>) {
        let mut next = Instant::now();
        loop {
            let mut piece = [0; PIECE];
            {
                let mut sound = lock(sound);
                let there = sound.len().min(PIECE);
                for (to, from) in piece.iter_mut().zip(sound.drain(..there)) {
                    *to = from;
                }
            }
            if into.write_all(&piece).and_then(|()| into.flush()).is_err() {
                return;
            }
            next += Duration::from_millis(20);
            std::thread::sleep(next.saturating_duration_since(Instant::now()));
        }
    }

    /// Start `command` in a terminal of its own, and give back our end of it.
    fn in_terminal(mut command: Command) -> std::io::Result<(Child, File)> {
        let size = libc::winsize {
            ws_row: 40,
            ws_col: 120,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        let (mut ours, mut theirs) = (-1, -1);
        // SAFETY: both numbers are written by the call, and the name and the
        // settings may be null.
        let opened = unsafe {
            libc::openpty(
                &mut ours,
                &mut theirs,
                std::ptr::null_mut(),
                std::ptr::null(),
                &size,
            )
        };
        if opened != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: the call gave us both, and nothing else has them.
        let (ours, theirs) = unsafe { (OwnedFd::from_raw_fd(ours), OwnedFd::from_raw_fd(theirs)) };
        // SAFETY: a number we own. No other program that is started gets it.
        unsafe { libc::fcntl(ours.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
        command
            .stdin(theirs.try_clone()?)
            .stdout(theirs.try_clone()?)
            .stderr(theirs);
        // SAFETY: only calls that are allowed between fork and exec.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Ok((command.spawn()?, File::from(ours)))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_terminal_shows_what_it_is_told_and_its_letters_are_read() {
            let mut command = Command::new("sh");
            command.args([
                "-c",
                "printf '\\033[1mDo you \\033[31mtrust\\033[0m it'; read x; printf \"<$x>\"; tty",
            ]);
            let (mut child, mut terminal) = in_terminal(command).unwrap();
            terminal.write_all(b"yes\r").unwrap();
            let mut shown = Vec::new();
            let mut piece = [0; 256];
            while let Ok(read @ 1..) = terminal.read(&mut piece) {
                shown.extend(&piece[..read]);
            }
            child.wait().unwrap();
            let text = plain(&shown);
            assert!(text.contains("Do you trust it"), "{text}");
            assert!(
                text.contains("<yes>") && text.contains("/dev/pts/"),
                "{text}"
            );
        }

        /// Speaks to the Claude Code of whoever runs it, so only by hand:
        /// `OJ_ROOM=<folder> OJ_SAY=<raw s16 mono 48k> cargo test -p oj-tauri real_ear -- --ignored --nocapture`
        #[tokio::test]
        #[ignore = "needs Claude Code, signed in"]
        async fn a_real_ear_hears() {
            let sound = std::fs::read(std::env::var("OJ_SAY").unwrap()).unwrap();
            let served = super::super::super::serve::Served::default();
            let ears = Ears::default();
            let door = served.hear(ears.hook()).await.unwrap();
            // One it is let into already: nobody is there to be asked.
            let room = std::path::PathBuf::from(std::env::var("OJ_ROOM").unwrap());
            tokio::task::spawn_blocking(move || {
                let begun = Instant::now();
                ears.open(&room, "english", &door, |_| false).unwrap();
                println!("ready after {:?}", begun.elapsed());
                for _ in 0..3 {
                    for piece in sound.chunks(PIECE) {
                        ears.hear(piece).unwrap();
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    let over = Instant::now();
                    println!("{:?} after {:?}", ears.stop(), over.elapsed());
                }
            })
            .await
            .unwrap();
        }
    }
}
