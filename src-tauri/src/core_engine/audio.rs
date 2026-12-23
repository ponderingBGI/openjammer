//! The sound devices: the choice the app remembers, and what the
//! app asks a running engine about its sound.
//!
//! The engine changes its device, input, rate and latency while it runs (the
//! `audio device|input|rate|latency` requests, from the Settings Audio tab),
//! but forgets them when it ends. The app remembers the last choice the page
//! made in its own settings (`core-audio.json` in the app's config folder) and
//! starts each engine on it with `--device`, `--input`, `--rate` and
//! `--latency`. The engine is started with `--or-default`, so that a card
//! unplugged since gives way to the default device instead of keeping it from
//! starting.
//!
//! The updater asks the engine whether the patch is in use (`audio`'s
//! `sounding`, `recording` and `rolling`) over the engine's own meeting point
//! beside the patch, the socket `oj tell` uses, which is for this user alone.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

/// The longest name of a device the app keeps: names longer than any sound
/// system gives are not a choice but something else.
const LONGEST_NAME: usize = 256;
/// How long the app waits for the engine's answer to `audio`.
const PATIENCE: Duration = Duration::from_secs(2);

/// What the person chose in the Audio tab, as the app remembers it. A field
/// left out is the engine's own default.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioChoice {
    /// The output device by name; `None` is the computer's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    /// The input by name; `None` hears no input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    /// The sample rate; `None` is the device's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<u32>,
    /// How far ahead the engine runs, in milliseconds; `None` is 40.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<f32>,
    /// The latency the page found the card holds, when none was chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub found_ms: Option<f32>,
}

impl AudioChoice {
    /// Refuse what the engine would refuse, and anything that is not a plain
    /// name: each value becomes one argument of `oj serve`.
    pub fn check(&self) -> Result<(), String> {
        for name in [&self.device, &self.input].into_iter().flatten() {
            if name.is_empty() || name.len() > LONGEST_NAME {
                return Err(format!("a device name has 1 to {LONGEST_NAME} bytes"));
            }
            if name.chars().any(char::is_control) {
                return Err("a device name has no control characters".into());
            }
            if name.starts_with('-') {
                return Err("a device name does not start with '-'".into());
            }
        }
        if let Some(rate) = self.rate {
            if !(8_000..=384_000).contains(&rate) {
                return Err(format!("a sample rate is 8000 to 384000 Hz, not {rate}"));
            }
        }
        for ms in [self.latency_ms, self.found_ms].into_iter().flatten() {
            if !(3.0..=2000.0).contains(&ms) {
                return Err(format!("a latency is 3 to 2000 ms, not {ms}"));
            }
        }
        Ok(())
    }

    /// The arguments of `oj serve` that start an engine on this choice. Empty
    /// when nothing was chosen, so a first launch is as before.
    pub fn args(&self) -> Vec<OsString> {
        let mut args: Vec<OsString> = Vec::new();
        if let Some(device) = &self.device {
            args.extend(["--device".into(), device.into()]);
        }
        if let Some(input) = &self.input {
            args.extend(["--input".into(), input.into()]);
        }
        if let Some(rate) = self.rate {
            args.extend(["--rate".into(), rate.to_string().into()]);
        }
        if let Some(ms) = self.latency_ms.or(self.found_ms) {
            args.extend(["--latency".into(), ms.to_string().into()]);
        }
        args
    }
}

/// The choice remembered in `file`; nothing when there is none, or it cannot
/// be read or is not a choice the app would have written.
pub fn remembered(file: &Path) -> AudioChoice {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<AudioChoice>(&text).ok())
        .filter(|choice| choice.check().is_ok())
        .unwrap_or_default()
}

/// Remember `choice` in `file` for the next start of the engine.
pub fn remember(file: &Path, choice: &AudioChoice) -> Result<(), String> {
    choice.check()?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(choice).map_err(|e| e.to_string())?;
    std::fs::write(file, text).map_err(|e| format!("{}: {e}", file.display()))
}

/// Whether a patch is in use, as its engine says in its `audio` line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InUse {
    /// Sound reached the card in the last two seconds.
    pub sounding: bool,
    /// Takes being recorded.
    pub recording: u32,
    /// Transports playing or counting in.
    pub rolling: u32,
}

impl InUse {
    /// Whether an install now could cut off sound or a take.
    pub fn busy(&self) -> bool {
        self.sounding || self.recording > 0 || self.rolling > 0
    }
}

/// Read whether the patch is in use from the engine's answer to `audio`.
/// An engine that plays nothing says `audio off`, and whether it records or
/// a transport rolls all the same; a bare `audio off` (an older engine) is
/// not in use. A device line without the fields (an older engine) cannot
/// say, and that is an error.
pub fn in_use(lines: &[String]) -> Result<InUse, String> {
    let rest = match lines.iter().find_map(|l| l.strip_prefix("audio off")) {
        Some("") => {
            return Ok(InUse {
                sounding: false,
                recording: 0,
                rolling: 0,
            })
        }
        Some(rest) => rest,
        None => {
            let line = lines
                .iter()
                .find_map(|l| l.strip_prefix("audio device="))
                .ok_or("the engine did not say how its sound is")?;
            // The fields come after the device's quoted name, which may
            // hold anything, `sounding=yes` too.
            after_quoted(line).ok_or("the engine's audio line names no device")?
        }
    };
    let field = |key: &str| {
        rest.split_whitespace()
            .find_map(|word| word.strip_prefix(key)?.strip_prefix('='))
            .ok_or_else(|| format!("the engine's audio line has no {key}"))
    };
    let count = |key: &str| -> Result<u32, String> {
        field(key)?
            .parse()
            .map_err(|_| format!("the engine's {key} is not a number"))
    };
    Ok(InUse {
        sounding: field("sounding")? == "yes",
        recording: count("recording")?,
        rolling: count("rolling")?,
    })
}

/// What follows a quoted name written as Rust's `{:?}` writes it: `None`
/// when `text` does not start with one, or it does not end.
fn after_quoted(text: &str) -> Option<&str> {
    let inner = text.strip_prefix('"')?;
    let mut escaped = false;
    for (at, c) in inner.char_indices() {
        match (escaped, c) {
            (false, '\\') => escaped = true,
            (false, '"') => return Some(&inner[at + 1..]),
            _ => escaped = false,
        }
    }
    None
}

/// How long the whole of [`ask`] may take: reading the meeting point,
/// connecting and the answer.
const DEADLINE: Duration = Duration::from_secs(3);

/// The most questions to engines that may wait at once: one that never
/// ends holds up a thread, and no more than this many are ever held.
const MOST_ASKING: usize = 4;

/// Questions to engines waiting for their answer now.
static ASKING: AtomicUsize = AtomicUsize::new(0);

/// Ask the engine serving `patch` one request through its meeting point, as
/// `oj tell` does, and return the lines of its answer before `ok`. The
/// whole of it is held to [`DEADLINE`]: a meeting point that blocks is an
/// error then, not a wait for ever. Only a file or a socket is read or
/// connected to, never a FIFO, and every read and write has a timeout, so
/// the thread that asks ends too; and no more than [`MOST_ASKING`] ever
/// wait at once, so that threads cannot pile up behind an engine that
/// hangs. Too many waiting is an error, as a late answer is.
pub fn ask(patch: &Path, request: &str) -> Result<Vec<String>, String> {
    if ASKING.fetch_add(1, Ordering::AcqRel) >= MOST_ASKING {
        ASKING.fetch_sub(1, Ordering::AcqRel);
        return Err("earlier questions to the engine are still waiting".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let (patch, request) = (patch.to_path_buf(), request.to_string());
    let spawned = std::thread::Builder::new()
        .name("oj-tauri ask engine".into())
        .spawn(move || {
            let said = ask_now(&patch, &request);
            ASKING.fetch_sub(1, Ordering::AcqRel);
            let _ = tx.send(said);
        });
    if let Err(e) = spawned {
        ASKING.fetch_sub(1, Ordering::AcqRel);
        return Err(e.to_string());
    }
    rx.recv_timeout(DEADLINE)
        .map_err(|_| "the engine did not answer in time".to_string())?
}

fn ask_now(patch: &Path, request: &str) -> Result<Vec<String>, String> {
    let at = PathBuf::from(format!("{}.sock", patch.display()));
    // Opening anything else, a FIFO above all, could wait for ever.
    let kind = std::fs::metadata(&at)
        .map_err(|e| format!("the engine's meeting point: {e}"))?
        .file_type();
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        if !kind.is_file() && !kind.is_socket() {
            return Err("the engine's meeting point is neither a file nor a socket".into());
        }
    }
    let text = match kind.is_file() {
        true => std::fs::read_to_string(&at),
        false => Ok(String::new()),
    };
    let (read, mut write): (Box<dyn Read>, Box<dyn Write>) = match text {
        // A file with text in it holds a TCP address of this computer and the
        // word to say (`--tcp`, and every engine on Windows).
        Ok(text) if !text.is_empty() => {
            let mut parts = text.split_whitespace();
            let address: std::net::SocketAddr = parts
                .next()
                .and_then(|a| a.parse().ok())
                .ok_or("the engine's meeting point holds no address")?;
            if !address.ip().is_loopback() {
                return Err("the engine's meeting point is not on this computer".into());
            }
            let word = parts.next().unwrap_or_default().to_string();
            let stream = std::net::TcpStream::connect_timeout(&address, PATIENCE)
                .map_err(|e| e.to_string())?;
            stream
                .set_read_timeout(Some(PATIENCE))
                .and_then(|()| stream.set_write_timeout(Some(PATIENCE)))
                .map_err(|e| e.to_string())?;
            let other = stream.try_clone().map_err(|e| e.to_string())?;
            let mut write: Box<dyn Write> = Box::new(stream);
            writeln!(write, "hello oj 1 {word}").map_err(|e| e.to_string())?;
            (Box::new(other), write)
        }
        _ => {
            #[cfg(unix)]
            {
                let stream =
                    std::os::unix::net::UnixStream::connect(&at).map_err(|e| e.to_string())?;
                stream
                    .set_read_timeout(Some(PATIENCE))
                    .and_then(|()| stream.set_write_timeout(Some(PATIENCE)))
                    .map_err(|e| e.to_string())?;
                let other = stream.try_clone().map_err(|e| e.to_string())?;
                let mut write: Box<dyn Write> = Box::new(stream);
                writeln!(write, "hello oj 1").map_err(|e| e.to_string())?;
                (Box::new(other), write)
            }
            #[cfg(not(unix))]
            return Err("the engine has no meeting point".into());
        }
    };
    writeln!(write, "{request}").map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(read).lines();
    let mut next = || -> Result<String, String> {
        lines
            .next()
            .ok_or("the engine hung up")?
            .map_err(|e| e.to_string())
    };
    let greeting = next()?;
    if greeting.trim() != "ok oj 1" {
        return Err(format!("the engine did not take the greeting: {greeting}"));
    }
    let mut answer = Vec::new();
    loop {
        let line = next()?;
        match line.as_str() {
            "ok" => break,
            "refused" => return Err(answer.join("; ")),
            _ => answer.push(line),
        }
    }
    let _ = writeln!(write, "bye");
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_becomes_the_arguments_of_serve_and_nothing_is_nothing() {
        assert!(AudioChoice::default().args().is_empty());
        let found: AudioChoice = serde_json::from_str(r#"{"foundMs":10}"#).unwrap();
        assert_eq!(found.args(), ["--latency", "10"].map(OsString::from));
        let choice = AudioChoice {
            device: Some("USB Audio".into()),
            input: Some("default".into()),
            rate: Some(96_000),
            latency_ms: Some(8.0),
            // What was chosen wins over what was found.
            found_ms: Some(10.0),
        };
        assert_eq!(
            choice.args(),
            [
                "--device",
                "USB Audio",
                "--input",
                "default",
                "--rate",
                "96000",
                "--latency",
                "8",
            ]
            .map(OsString::from)
        );
    }

    #[test]
    fn a_choice_that_is_not_a_plain_name_or_in_range_is_refused() {
        let bad = [
            AudioChoice {
                device: Some("--capture".into()),
                ..Default::default()
            },
            AudioChoice {
                input: Some("a\nb".into()),
                ..Default::default()
            },
            AudioChoice {
                device: Some("x".repeat(300)),
                ..Default::default()
            },
            AudioChoice {
                rate: Some(1000),
                ..Default::default()
            },
            AudioChoice {
                latency_ms: Some(0.5),
                ..Default::default()
            },
        ];
        for choice in bad {
            assert!(choice.check().is_err(), "{choice:?}");
        }
    }

    #[test]
    fn a_choice_is_remembered_and_a_broken_file_is_no_choice() {
        let dir = super::super::process::tests::scratch("audio-choice");
        let file = dir.join("config/core-audio.json");
        assert_eq!(remembered(&file), AudioChoice::default());
        let choice = AudioChoice {
            device: Some("Card".into()),
            rate: Some(48_000),
            ..Default::default()
        };
        remember(&file, &choice).unwrap();
        assert_eq!(remembered(&file), choice);
        std::fs::write(&file, "{\"device\":\"--x\"}").unwrap();
        assert_eq!(remembered(&file), AudioChoice::default());
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(remembered(&file), AudioChoice::default());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_audio_line_says_whether_the_patch_is_in_use() {
        let line = |rest: &str| {
            vec![format!(
                "audio device=\"null\" rate=48000 channels=2 muted=no {rest}"
            )]
        };
        let idle = in_use(&line("sounding=no recording=0 rolling=0")).unwrap();
        assert!(!idle.busy());
        assert!(in_use(&line("sounding=yes recording=0 rolling=0"))
            .unwrap()
            .busy());
        assert!(in_use(&line("sounding=no recording=1 rolling=0"))
            .unwrap()
            .busy());
        assert!(in_use(&line("sounding=no recording=0 rolling=2"))
            .unwrap()
            .busy());
        assert!(!in_use(&["audio off".to_string()]).unwrap().busy());
        // With no card, a take or a transport is still use.
        let off = |rest: &str| vec![format!("audio off {rest}")];
        assert!(!in_use(&off("sounding=no recording=0 rolling=0"))
            .unwrap()
            .busy());
        assert!(in_use(&off("sounding=no recording=1 rolling=0"))
            .unwrap()
            .busy());
        assert!(in_use(&off("sounding=no recording=0 rolling=1"))
            .unwrap()
            .busy());
        // An engine that does not say cannot be taken to be idle.
        assert!(in_use(&line("")).is_err());
        assert!(in_use(&[]).is_err());
        // What a device's name holds is not what the engine says.
        let named =
            |name: &str, rest: &str| vec![format!("audio device={name:?} rate=48000 {rest}")];
        let busy = named(
            "USB sounding=yes \"x\" Interface",
            "sounding=no recording=0 rolling=0",
        );
        assert!(!in_use(&busy).unwrap().busy());
        let idle = named(
            "sounding=no recording=0 rolling=0",
            "sounding=yes recording=0 rolling=0",
        );
        assert!(in_use(&idle).unwrap().busy());
    }

    #[cfg(unix)]
    #[test]
    fn a_meeting_point_that_blocks_is_an_error_in_time() {
        let dir = super::super::process::tests::scratch("audio-fifo");
        let patch = dir.join("p.oj");
        let fifo = dir.join("p.oj.sock");
        let made = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(made.success());
        // A FIFO is not opened at all: nothing waits on it, now or later,
        // however often it is asked.
        let began = std::time::Instant::now();
        for _ in 0..2 * MOST_ASKING {
            let said = ask(&patch, "audio");
            assert!(said.is_err(), "{said:?}");
        }
        assert!(
            began.elapsed() < Duration::from_secs(1),
            "{:?}",
            began.elapsed()
        );
        assert_eq!(ASKING.load(Ordering::Acquire), 0, "a thread still waits");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
