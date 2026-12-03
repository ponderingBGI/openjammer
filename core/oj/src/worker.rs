//! Kinds run by a worker: a separate program the engine starts for jobs that
//! need what a sandboxed kind cannot have, such as the network, a GPU or a
//! large library.
//!
//! The engine starts the program once, in the kind's folder, and keeps it
//! for every job of that kind. They talk over the program's standard input
//! and output. A request is
//!
//! ```text
//! run
//! in <port> <type> <bytes>
//! <that many bytes, then a new line>
//! end
//! ```
//!
//! and the answer is any number of `progress <0 to 1>` lines, then
//!
//! ```text
//! out <port> <type> <bytes>
//! <that many bytes, then a new line>
//! done
//! ```
//!
//! or `fail <reason>`. A number travels as text (`0.5`), a colour as four
//! numbers with commas, a text as UTF-8, and a picture as the engine keeps
//! it: width, height, the format word 1 and a spare word, each four bytes
//! with the low byte first, then four sRGB bytes a pixel.

use std::io::Read;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// The first argument that makes `oj` confine itself and become a worker.
pub const WORKER_WORD: &str = "__worker";

/// What a worker is allowed, from the `needs` lines of its kind.
#[derive(Default, Debug, Clone, PartialEq)]
pub struct Allowed {
    /// Whether it may open network connections.
    pub net: bool,
    /// Folders it may read, besides its own and the system's.
    pub read: Vec<PathBuf>,
    /// Folders it may read and write, besides its scratch folder.
    pub write: Vec<PathBuf>,
    /// Environment variables it is given, such as the name of an API key.
    pub env: Vec<String>,
}

impl Allowed {
    /// Read the `needs` lines of a manifest. A line this version does not
    /// know is an error, so that a kind never runs with less than it asked
    /// for and no one finds out.
    pub fn from_needs(needs: &[(String, String)]) -> Result<Allowed, String> {
        let mut allowed = Allowed::default();
        let folder = |path: &str| {
            let home = std::env::var_os("HOME").map(PathBuf::from);
            match (path.strip_prefix("~/"), home) {
                (Some(rest), Some(home)) => Ok(home.join(rest)),
                _ if Path::new(path).is_absolute() => Ok(PathBuf::from(path)),
                _ => Err(format!(
                    "'needs files' names a folder from the root or from ~/, found '{path}'"
                )),
            }
        };
        for (what, detail) in needs {
            let words: Vec<&str> = detail.split_whitespace().collect();
            match (what.as_str(), words.as_slice()) {
                // The host named is for the person who allows it: the system
                // can only open or close the network as a whole.
                ("net", [] | [_]) => allowed.net = true,
                ("files", ["read", path]) => allowed.read.push(folder(path)?),
                ("files", ["write", path]) => allowed.write.push(folder(path)?),
                ("env", [name]) => allowed.env.push(name.to_string()),
                _ => {
                    return Err(format!(
                        "unknown line 'needs {what} {detail}' (expected: needs net [host], \
                         needs files read|write <folder>, needs env <NAME>)"
                    ))
                }
            }
        }
        Ok(allowed)
    }
}

/// One value on its way to or from a worker.
pub struct Item {
    /// The port's name.
    pub port: String,
    /// The port's type.
    pub ty: String,
    /// The value, as the module's description says each type travels.
    pub bytes: Vec<u8>,
}

/// How many answers of a worker wait to be read before it is made to wait.
const REPLIES: usize = 64;

/// The longest line a worker may send. The bytes of an output are not a line.
const LINE: usize = 4096;

enum Reply {
    Progress,
    Out(Item),
    Done,
    Fail(String),
}

/// A running worker program.
pub struct Worker {
    child: Child,
    requests: std::sync::mpsc::Sender<Vec<u8>>,
    replies: Receiver<Reply>,
    scratch: PathBuf,
}

impl Worker {
    /// Start `command` in the kind's folder `dir`. With `helper` (the `oj`
    /// program) the worker is confined to what `allowed` gives it where the
    /// system can do that; the second answer says whether it is.
    pub fn start(
        helper: Option<&Path>,
        dir: &Path,
        command: &[String],
        allowed: &Allowed,
    ) -> Result<Worker, String> {
        static STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let scratch = std::env::temp_dir().join(format!(
            "oj-worker-{}-{}",
            std::process::id(),
            STARTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&scratch)
            .map_err(|e| format!("cannot create {}: {e}", scratch.display()))?;
        let (program, arguments) = command.split_first().ok_or("the worker has no program")?;
        // `./name` is a file in the kind's folder; a bare name is found on
        // the path, like `python3`.
        let program = match program.strip_prefix("./") {
            Some(file) => dir.join(file),
            None => PathBuf::from(program),
        };
        // Only Linux can confine a worker, so only there is the helper used.
        // Without it nothing confines the worker, and a person who asked for
        // that to be refused is not given an unconfined one.
        let helper = helper.filter(|_| cfg!(target_os = "linux"));
        if helper.is_none() && std::env::var_os(crate::confine::REQUIRE).is_some() {
            let _ = std::fs::remove_dir_all(&scratch);
            return Err(format!(
                "{}, and {} is set, so it was not started",
                crate::confine::WORKER_UNCONFINED,
                crate::confine::REQUIRE
            ));
        }
        let mut run = match helper {
            Some(oj) => {
                let mut run = Command::new(oj);
                run.arg(WORKER_WORD).arg(&scratch).arg(dir);
                run.arg(if allowed.net { "net" } else { "no-net" });
                // Whether a worker that cannot be confined may run at all
                // is for the person to say, not for the kind. The helper
                // hears it as a word, so the setting itself reaches the
                // program only when its kind asked for it.
                let must = std::env::var_os(crate::confine::REQUIRE).is_some();
                run.arg(if must { "must" } else { "may" });
                for (flag, paths) in [("--read", &allowed.read), ("--write", &allowed.write)] {
                    for path in paths {
                        run.arg(flag).arg(path);
                    }
                }
                run.arg("--").arg(&program);
                run
            }
            None => Command::new(&program),
        };
        run.args(arguments)
            .current_dir(dir)
            .env_clear()
            .env("TMPDIR", &scratch)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        for name in ["PATH", "HOME", "LANG"]
            .iter()
            .copied()
            .chain(allowed.env.iter().map(String::as_str))
        {
            if let Some(value) = std::env::var_os(name) {
                run.env(name, value);
            }
        }
        let mut child = run
            .spawn()
            .map_err(|e| format!("cannot start {}: {e}", program.display()))?;
        let mut stdin = child.stdin.take().ok_or("the worker has no input")?;
        let stdout = child.stdout.take().ok_or("the worker has no output")?;
        // The worker waits when it says more than the engine has read, so
        // one that talks without being asked cannot fill the memory.
        let (send, replies) = sync_channel(REPLIES);
        // Requests are written on a thread of their own: a worker that
        // stops reading must not hold up the engine past the job's time.
        let (requests, to_write) = channel::<Vec<u8>>();
        let stopped = send.clone();
        std::thread::spawn(move || {
            for request in to_write {
                if let Err(e) = stdin.write_all(&request).and_then(|()| stdin.flush()) {
                    let _ =
                        stopped.try_send(Reply::Fail(format!("the worker stopped reading ({e})")));
                    return;
                }
            }
        });
        std::thread::spawn(move || {
            let mut from = BufReader::new(stdout);
            loop {
                let reply = read_reply(&mut from).unwrap_or_else(Reply::Fail);
                let last = matches!(reply, Reply::Fail(_));
                if send.send(reply).is_err() || last {
                    return;
                }
            }
        });
        Ok(Worker {
            child,
            requests,
            replies,
            scratch,
        })
    }

    /// Run one job: send the inputs and wait up to `patience` for the
    /// outputs.
    pub fn run(&mut self, inputs: &[Item], patience: Duration) -> Result<Vec<Item>, String> {
        // Whatever the worker said since its last answer was not asked for.
        match self.replies.try_recv() {
            Ok(Reply::Fail(reason)) => return Err(reason),
            Ok(_) => return Err("the worker spoke when no job was running".to_string()),
            Err(_) => {}
        }
        let mut request = b"run\n".to_vec();
        for item in inputs {
            request.extend_from_slice(
                format!("in {} {} {}\n", item.port, item.ty, item.bytes.len()).as_bytes(),
            );
            request.extend_from_slice(&item.bytes);
            request.push(b'\n');
        }
        request.extend_from_slice(b"end\n");
        self.requests
            .send(request)
            .map_err(|_| "the worker stopped reading".to_string())?;
        let until = Instant::now() + patience;
        let mut outs = Vec::new();
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.replies.recv_timeout(left) {
                Ok(Reply::Progress) => {}
                Ok(Reply::Out(item)) => outs.push(item),
                Ok(Reply::Done) => return Ok(outs),
                Ok(Reply::Fail(reason)) => return Err(reason),
                Err(RecvTimeoutError::Timeout) => {
                    return Err(format!(
                        "the worker did not finish in {} s",
                        patience.as_secs()
                    ))
                }
                Err(RecvTimeoutError::Disconnected) => return Err("the worker stopped".to_string()),
            }
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.scratch);
    }
}

/// Read one line of the worker's answer, with the bytes that follow an
/// `out` line. Anything unexpected ends the conversation.
fn read_reply(from: &mut impl BufRead) -> Result<Reply, String> {
    let mut line = String::new();
    match from.by_ref().take(LINE as u64).read_line(&mut line) {
        Ok(0) => return Err("the worker stopped before it answered".to_string()),
        Ok(_) if !line.ends_with('\n') && line.len() >= LINE => {
            return Err(format!("the worker sent a line longer than {LINE} bytes"))
        }
        Ok(_) => {}
        Err(e) => return Err(format!("the worker's answer could not be read ({e})")),
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    match words.as_slice() {
        ["progress", amount] if amount.parse::<f32>().is_ok() => Ok(Reply::Progress),
        ["done"] => Ok(Reply::Done),
        ["fail", ..] => {
            let reason = line.trim().strip_prefix("fail").unwrap_or("").trim();
            Err(format!("the worker failed: {reason}"))
        }
        ["out", port, ty, length] => {
            let length: usize = length
                .parse()
                .ok()
                .filter(|length| *length <= crate::sandbox::MAX_BLOB)
                .ok_or_else(|| format!("the worker sent an output of '{length}' bytes"))?;
            let mut bytes = vec![0; length + 1];
            from.read_exact(&mut bytes)
                .map_err(|_| "the worker stopped in the middle of an output".to_string())?;
            if bytes.pop() != Some(b'\n') {
                return Err(format!(
                    "the worker's output '{port}' is longer than it said"
                ));
            }
            Ok(Reply::Out(Item {
                port: port.to_string(),
                ty: ty.to_string(),
                bytes,
            }))
        }
        _ => Err(format!(
            "the worker sent a line that is not part of the conversation: '{}'",
            line.trim()
        )),
    }
}
