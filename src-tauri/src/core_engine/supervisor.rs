//! Keeps one engine running: starts it, starts it again after a crash with a
//! growing wait, gives up after a few failures in a row (and says so, so the
//! interface can offer to try again), and stops it on exit.
//!
//! Every change of state is handed to a callback; the app turns it into the
//! `core-engine` event, which is how the page learns a new door after a
//! restart (each start of `oj serve` makes a new word, and may take a new port).

use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::process::{Door, Engine, EngineSpec};

/// The argument that starts `oj serve` in Safe Mode.
pub const SAFE_ARG: &str = "--safe";

/// How often the supervisor looks at its engine. One that crashed is silence
/// until it is noticed.
const TICK: Duration = Duration::from_millis(20);

/// What the engine process is doing, as the page is told it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum EngineStatus {
    /// `oj serve` was started and has not said it serves yet.
    Starting { patch: String, attempt: u32 },
    /// Serving: pages reach it at `door`.
    Running {
        patch: String,
        door: Door,
        pid: u32,
        /// How many times it was started again since it last ran well.
        restarts: u32,
        /// Started in Safe Mode (`oj serve --safe`): no plugin host and no
        /// worker program runs.
        safe: bool,
    },
    /// It stopped or could not start; it is started again in `in_ms`. That
    /// start is restart number `attempt` of at most `max_attempts`.
    Restarting {
        patch: String,
        attempt: u32,
        max_attempts: u32,
        in_ms: u64,
        reason: String,
    },
    /// It was started again `attempts` times in a row (counted like
    /// `Restarting::attempt`, so the first start is not among them), failed
    /// each time, and is left stopped until someone asks again.
    GaveUp {
        patch: String,
        attempts: u32,
        reason: String,
        /// It was being started in Safe Mode.
        safe: bool,
    },
    /// Stopped on purpose (the app is closing).
    Stopped { patch: String },
    /// The app has no engine to start: its program was not found (an install
    /// missing a part, or a development build with no `oj` built). Never set
    /// by a supervisor: the app says it in place of one. `patch` is empty.
    Missing { patch: String, reason: String },
}

impl EngineStatus {
    /// The patch this is about.
    #[cfg(test)]
    pub fn patch(&self) -> &str {
        match self {
            Self::Starting { patch, .. }
            | Self::Running { patch, .. }
            | Self::Restarting { patch, .. }
            | Self::GaveUp { patch, .. }
            | Self::Stopped { patch }
            | Self::Missing { patch, .. } => patch,
        }
    }
}

/// How long a stop waits for the engine before killing it. `oj` gives takes
/// that have ended up to 5 s to be written when asked to stop, then up to
/// 1 s more for the page to hear about them (`TAKES_PATIENCE` in
/// `core/src/serve.rs`); this leaves room for both.
pub const STOP_PATIENCE: Duration = Duration::from_secs(8);

/// When to start again and when to give up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    /// The wait before the first restart; it doubles each time. An engine
    /// that ran well, or for longer than `got_going`, is started again at
    /// once: a set may be on.
    pub first_delay: Duration,
    /// The longest wait.
    pub max_delay: Duration,
    /// Restarts in a row before giving up: the engine is started at most
    /// `1 + max_attempts` times before it is left stopped.
    pub max_attempts: u32,
    /// A run at least this long counts as good: the count starts over.
    pub healthy_after: Duration,
    /// An engine that ran this long did not end because of how it started,
    /// so waiting would mend nothing. It still counts as a restart in a row.
    pub got_going: Duration,
    /// How long a polite stop is waited for before the engine is killed.
    pub stop_patience: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Policy {
            first_delay: Duration::from_millis(500),
            max_delay: Duration::from_secs(8),
            max_attempts: 5,
            healthy_after: Duration::from_secs(30),
            got_going: Duration::from_secs(5),
            stop_patience: STOP_PATIENCE,
        }
    }
}

/// The count of failures in a row, and the wait each one earns.
#[derive(Debug, Clone)]
pub struct Backoff {
    policy: Policy,
    failures: u32,
}

impl Backoff {
    pub fn new(policy: Policy) -> Self {
        Backoff {
            policy,
            failures: 0,
        }
    }

    /// The engine failed after running for `ran_for`: the wait before the
    /// next start, or `None` to give up.
    pub fn failed(&mut self, ran_for: Duration) -> Option<Duration> {
        if ran_for >= self.policy.healthy_after {
            self.failures = 1;
            return Some(Duration::ZERO);
        }
        self.failures += 1;
        if self.failures > self.policy.max_attempts {
            return None;
        }
        if ran_for >= self.policy.got_going {
            return Some(Duration::ZERO);
        }
        let doubled = self
            .policy
            .first_delay
            .saturating_mul(1u32 << (self.failures - 1).min(16));
        Some(doubled.min(self.policy.max_delay))
    }

    /// Failures in a row so far.
    pub fn failures(&self) -> u32 {
        self.failures
    }

    /// Start counting again (someone asked for a restart).
    pub fn reset(&mut self) {
        self.failures = 0;
    }
}

enum Ctl {
    Stop,
    /// With the ask's number (see `Supervisor::asked`), and whether to start
    /// in Safe Mode.
    Restart(u64, bool),
    /// With the ask's number.
    Switch(PathBuf, u64),
    /// The engine's environment now, with the ask's number.
    Renew(Vec<(OsString, OsString)>, u64),
}

/// A status with its place in the order of changes: the page keeps the
/// newest it has seen, whether it came as an event or as an answer to asking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stamped {
    /// Counts up by one with each change.
    pub seq: u64,
    #[serde(flatten)]
    pub status: EngineStatus,
}

type Notify = Box<dyn Fn(&Stamped) + Send + Sync>;

struct Shared {
    status: Mutex<Stamped>,
    changed: Condvar,
    notify: Notify,
}

impl Shared {
    fn set(&self, status: EngineStatus) {
        let mut held = self.status.lock().unwrap_or_else(|p| p.into_inner());
        held.seq += 1;
        held.status = status;
        self.changed.notify_all();
        // Told while still held, so changes are told in the order they happen.
        (self.notify)(&held);
    }

    /// Set `status` unless `stale()` holds, decided under the status lock.
    /// Asks are numbered under the same lock (`Supervisor::ask`), so a status
    /// for a start that a newer ask has called off is never published.
    fn set_unless(&self, stale: &dyn Fn() -> bool, status: EngineStatus) -> bool {
        let mut held = self.status.lock().unwrap_or_else(|p| p.into_inner());
        if stale() {
            return false;
        }
        held.seq += 1;
        held.status = status;
        self.changed.notify_all();
        (self.notify)(&held);
        true
    }
}

/// The supervisor of one engine. Stopping it (or dropping it) stops the engine.
pub struct Supervisor {
    shared: Arc<Shared>,
    tx: Mutex<mpsc::Sender<Ctl>>,
    cancel: Arc<AtomicBool>,
    /// Counts restarts and switches asked for: a start in flight when it
    /// changes is called off, so the newer ask does not wait for it.
    asked: Arc<AtomicU64>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Supervisor {
    /// Start supervising: the engine is started at once, on the supervisor's
    /// own thread (which also makes it the engine's parent thread, see
    /// `process::die_with_parent`).
    pub fn start(spec: EngineSpec, policy: Policy, notify: Notify) -> Supervisor {
        let shared = Arc::new(Shared {
            status: Mutex::new(Stamped {
                seq: 0,
                status: EngineStatus::Starting {
                    patch: spec.patch.display().to_string(),
                    attempt: 1,
                },
            }),
            changed: Condvar::new(),
            notify,
        });
        let (tx, rx) = mpsc::channel();
        let cancel = Arc::new(AtomicBool::new(false));
        let asked = Arc::new(AtomicU64::new(0));
        let thread = {
            let shared = shared.clone();
            let cancel = cancel.clone();
            let asked = asked.clone();
            std::thread::Builder::new()
                .name("oj-supervisor".into())
                .spawn(move || run(spec, policy, &shared, &rx, &cancel, &asked))
                .ok()
        };
        if thread.is_none() {
            shared.set(EngineStatus::GaveUp {
                patch: String::new(),
                attempts: 0,
                reason: "could not start the supervisor's thread".into(),
                safe: false,
            });
        }
        Supervisor {
            shared,
            tx: Mutex::new(tx),
            cancel,
            asked,
            thread: Mutex::new(thread),
        }
    }

    /// What the engine is doing now.
    pub fn status(&self) -> Stamped {
        self.shared
            .status
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// Wait until the status passes `test`, or `timeout` runs out; the status
    /// then.
    #[cfg(test)]
    pub fn wait_for(
        &self,
        timeout: Duration,
        test: impl Fn(&EngineStatus) -> bool,
    ) -> EngineStatus {
        let held = self.shared.status.lock().unwrap_or_else(|p| p.into_inner());
        let (held, _) = self
            .shared
            .changed
            .wait_timeout_while(held, timeout, |s| !test(&s.status))
            .unwrap_or_else(|p| p.into_inner());
        held.status.clone()
    }

    fn send(&self, ctl: Ctl) {
        let tx = self.tx.lock().unwrap_or_else(|p| p.into_inner());
        let _ = tx.send(ctl);
    }

    /// Number a restart or switch and send it. Numbered under the status
    /// lock, so no status of a start it calls off is published after it.
    fn ask(&self, ctl: impl FnOnce(u64) -> Ctl) {
        let _held = self.shared.status.lock().unwrap_or_else(|p| p.into_inner());
        let number = self.asked.fetch_add(1, Ordering::SeqCst) + 1;
        self.send(ctl(number));
    }

    /// Start the engine again now, counting from zero: after giving up, or
    /// when a person asks.
    pub fn restart(&self) {
        self.ask(|number| Ctl::Restart(number, false));
    }

    /// Start the engine again now in Safe Mode, counting from zero: with
    /// `--safe`, so no plugin host and no worker program is started. It
    /// stays in Safe Mode through its own restarts, until [`restart`] or
    /// [`switch`] starts it normally.
    ///
    /// [`restart`]: Supervisor::restart
    /// [`switch`]: Supervisor::switch
    pub fn restart_safe(&self) {
        self.ask(|number| Ctl::Restart(number, true));
    }

    /// Serve another patch: the engine is stopped and started on it.
    pub fn switch(&self, patch: PathBuf) {
        self.ask(|number| Ctl::Switch(patch, number));
    }

    /// Start the engine again now with the environment `env` (a compiler
    /// installed or removed), counting from zero, in the mode it is in.
    pub fn renew(&self, env: Vec<(OsString, OsString)>) {
        self.ask(|number| Ctl::Renew(env, number));
    }

    /// Stop the engine and the supervisor; waits for both. Safe to call twice.
    pub fn stop(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        self.send(Ctl::Stop);
        let thread = self.thread.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run(
    mut spec: EngineSpec,
    policy: Policy,
    shared: &Shared,
    rx: &mpsc::Receiver<Ctl>,
    cancel: &AtomicBool,
    asked: &AtomicU64,
) {
    let mut engine: Option<Engine> = None;
    let mut backoff = Backoff::new(policy);
    let mut started_at = Instant::now();
    let mut next_start = Some(Instant::now());
    // The number of the last restart or switch read from `rx`. While a newer
    // one waits there, nothing is started for the older.
    let mut heard: u64 = 0;
    // Safe Mode is the person's ask after a crash loop; it is never chosen
    // here. It only adds `--safe` to the arguments, which only takes away.
    let mut safe = false;
    let patch_of = |spec: &EngineSpec| spec.patch.display().to_string();
    loop {
        if engine.is_none()
            && next_start.is_some_and(|at| Instant::now() >= at)
            && !cancel.load(Ordering::SeqCst)
            && asked.load(Ordering::SeqCst) == heard
        {
            next_start = None;
            // A stop, or a restart or switch newer than the one this start is
            // for (read from `rx` below), calls this start off.
            let ask = heard;
            let called_off =
                || cancel.load(Ordering::SeqCst) || asked.load(Ordering::SeqCst) != ask;
            shared.set(EngineStatus::Starting {
                patch: patch_of(&spec),
                attempt: backoff.failures() + 1,
            });
            let mut now = with_compiler_present(&spec);
            if safe {
                now.args.push(SAFE_ARG.into());
            }
            let started = Engine::start(&now, &called_off);
            match started {
                Ok(mut started) if called_off() => {
                    started.stop(policy.stop_patience);
                }
                Ok(mut started) => {
                    started_at = Instant::now();
                    let running = EngineStatus::Running {
                        patch: patch_of(&spec),
                        door: started.door.clone(),
                        pid: started.pid(),
                        restarts: backoff.failures(),
                        safe,
                    };
                    if shared.set_unless(&called_off, running) {
                        engine = Some(started);
                    } else {
                        started.stop(policy.stop_patience);
                    }
                }
                Err(reason) if !called_off() => {
                    tracing::warn!(target: "core", "the engine could not start: {reason}");
                    next_start = failed(
                        &mut backoff,
                        &policy,
                        shared,
                        &spec,
                        reason,
                        Duration::ZERO,
                        safe,
                    );
                }
                Err(_) => {}
            }
        }
        match rx.recv_timeout(TICK) {
            Ok(Ctl::Stop) | Err(RecvTimeoutError::Disconnected) => {
                if let Some(mut running) = engine.take() {
                    let how = running.stop(policy.stop_patience);
                    tracing::info!(target: "core", "the engine stopped: {how}");
                    spec.patch = running.plays().to_path_buf();
                }
                shared.set(EngineStatus::Stopped {
                    patch: patch_of(&spec),
                });
                return;
            }
            Ok(Ctl::Restart(number, in_safe_mode)) => {
                heard = number;
                safe = in_safe_mode;
                if let Some(mut running) = engine.take() {
                    running.stop(policy.stop_patience);
                    // It may have gone on to another just now.
                    spec.patch = running.plays().to_path_buf();
                }
                backoff.reset();
                next_start = Some(Instant::now());
            }
            Ok(Ctl::Renew(env, number)) => {
                heard = number;
                if let Some(mut running) = engine.take() {
                    running.stop(policy.stop_patience);
                    // It may have gone on to another just now.
                    spec.patch = running.plays().to_path_buf();
                }
                spec.env = env;
                backoff.reset();
                next_start = Some(Instant::now());
            }
            Ok(Ctl::Switch(patch, number)) => {
                heard = number;
                if let Some(mut running) = engine.take() {
                    running.stop(policy.stop_patience);
                }
                spec.patch = patch;
                safe = false;
                backoff.reset();
                next_start = Some(Instant::now());
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        if let Some(running) = engine.as_mut() {
            // Before it is looked whether it still runs: one that crashes right
            // after the change is started again with the patch it played.
            if let Some(patch) = running.went_on() {
                spec.patch = patch;
                shared.set(EngineStatus::Running {
                    patch: patch_of(&spec),
                    door: running.door.clone(),
                    pid: running.pid(),
                    restarts: backoff.failures(),
                    safe,
                });
            }
            if let Some(how) = running.exited() {
                // Measured before `last_words`, which waits a little.
                let ran_for = started_at.elapsed();
                let reason = format!("the engine stopped ({how}){}", running.last_words());
                tracing::warn!(target: "core", "{reason}");
                spec.patch = running.plays().to_path_buf();
                engine = None;
                next_start = failed(&mut backoff, &policy, shared, &spec, reason, ran_for, safe);
            }
        }
    }
}

/// The spec as an engine starts now: a compiler (`OJ_RUSTC`) that is gone
/// since, removed by another copy of the app, is not passed on, so the engine
/// looks for the one on its path as it would without one.
fn with_compiler_present(spec: &EngineSpec) -> EngineSpec {
    let mut now = spec.clone();
    now.env
        .retain(|(name, value)| name != "OJ_RUSTC" || std::path::Path::new(value).is_file());
    now
}

/// Count a failure, say what comes next, and return when to start again.
fn failed(
    backoff: &mut Backoff,
    policy: &Policy,
    shared: &Shared,
    spec: &EngineSpec,
    reason: String,
    ran_for: Duration,
    safe: bool,
) -> Option<Instant> {
    let patch = spec.patch.display().to_string();
    match backoff.failed(ran_for) {
        Some(wait) => {
            shared.set(EngineStatus::Restarting {
                patch,
                attempt: backoff.failures(),
                max_attempts: policy.max_attempts,
                in_ms: u64::try_from(wait.as_millis()).unwrap_or(u64::MAX),
                reason,
            });
            Some(Instant::now() + wait)
        }
        None => {
            shared.set(EngineStatus::GaveUp {
                patch,
                attempts: backoff.failures() - 1,
                reason,
                safe,
            });
            None
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::super::process::tests::alive;
    #[cfg(unix)]
    use super::super::process::tests::script;
    use super::super::process::tests::{real_oj, scratch, spec};
    use super::*;

    #[test]
    fn a_compiler_removed_since_is_not_passed_to_a_new_start() {
        let dir = scratch("gone-rustc");
        let rustc = dir.join("rustc");
        std::fs::write(&rustc, "").unwrap();
        let mut given = spec(PathBuf::from("oj"), dir.join("p.oj"));
        given.env = vec![
            ("OJ_HOME".into(), dir.clone().into_os_string()),
            ("OJ_RUSTC".into(), rustc.clone().into_os_string()),
        ];
        assert_eq!(with_compiler_present(&given).env, given.env);
        std::fs::remove_file(&rustc).unwrap();
        assert_eq!(
            with_compiler_present(&given).env,
            [("OJ_HOME".into(), dir.clone().into_os_string())]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn quick() -> Policy {
        Policy {
            first_delay: Duration::from_millis(50),
            max_delay: Duration::from_millis(200),
            max_attempts: 3,
            healthy_after: Duration::from_secs(10),
            got_going: Duration::from_secs(5),
            stop_patience: Duration::from_secs(3),
        }
    }

    #[test]
    fn waits_double_up_to_a_cap_then_it_gives_up() {
        let mut backoff = Backoff::new(Policy {
            first_delay: Duration::from_millis(500),
            max_delay: Duration::from_secs(2),
            max_attempts: 4,
            healthy_after: Duration::from_secs(30),
            got_going: Duration::from_secs(5),
            stop_patience: Duration::from_secs(1),
        });
        let quickly = Duration::from_secs(1);
        assert_eq!(backoff.failed(quickly), Some(Duration::from_millis(500)));
        assert_eq!(backoff.failed(quickly), Some(Duration::from_secs(1)));
        assert_eq!(backoff.failed(quickly), Some(Duration::from_secs(2)));
        assert_eq!(backoff.failed(quickly), Some(Duration::from_secs(2)));
        assert_eq!(backoff.failed(quickly), None);
        backoff.reset();
        assert_eq!(backoff.failed(quickly), Some(Duration::from_millis(500)));
    }

    #[test]
    fn a_long_good_run_forgives_earlier_failures() {
        let mut backoff = Backoff::new(Policy::default());
        for _ in 0..4 {
            backoff.failed(Duration::ZERO);
        }
        assert_eq!(backoff.failures(), 4);
        assert_eq!(
            backoff.failed(Duration::from_secs(60)),
            Some(Duration::ZERO)
        );
        assert_eq!(backoff.failures(), 1);
        assert_eq!(backoff.failed(Duration::ZERO), Some(Duration::from_secs(1)));
    }

    #[test]
    fn an_engine_that_had_got_going_is_started_again_at_once_but_not_for_ever() {
        let mut backoff = Backoff::new(Policy::default());
        for _ in 0..5 {
            assert_eq!(backoff.failed(Duration::from_secs(6)), Some(Duration::ZERO));
        }
        assert_eq!(backoff.failed(Duration::from_secs(6)), None);
    }

    #[test]
    fn the_status_the_page_reads_is_tagged_and_camel_cased() {
        let status = EngineStatus::Restarting {
            patch: "/x/song.oj".into(),
            attempt: 2,
            max_attempts: 5,
            in_ms: 1000,
            reason: "the engine stopped".into(),
        };
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            serde_json::json!({
                "state": "restarting", "patch": "/x/song.oj", "attempt": 2,
                "maxAttempts": 5, "inMs": 1000, "reason": "the engine stopped"
            })
        );
        let running = EngineStatus::Running {
            patch: "/x/song.oj".into(),
            door: Door {
                url: "ws://127.0.0.1:1".into(),
                word: "w".into(),
            },
            pid: 7,
            restarts: 0,
            safe: true,
        };
        assert_eq!(
            serde_json::to_value(&running).unwrap()["door"],
            serde_json::json!({ "url": "ws://127.0.0.1:1", "word": "w" })
        );
        assert_eq!(serde_json::to_value(&running).unwrap()["safe"], true);
        assert_eq!(
            serde_json::to_value(EngineStatus::GaveUp {
                patch: "p".into(),
                attempts: 5,
                reason: "r".into(),
                safe: false,
            })
            .unwrap()["state"],
            "gave-up"
        );
        assert_eq!(
            serde_json::to_value(EngineStatus::Missing {
                patch: String::new(),
                reason: "r".into(),
            })
            .unwrap(),
            serde_json::json!({ "state": "missing", "patch": "", "reason": "r" })
        );
        assert_eq!(
            serde_json::to_value(Stamped {
                seq: 3,
                status: EngineStatus::Stopped { patch: "p".into() }
            })
            .unwrap(),
            serde_json::json!({ "seq": 3, "state": "stopped", "patch": "p" })
        );
    }

    fn running(status: &EngineStatus) -> Option<(Door, u32)> {
        match status {
            EngineStatus::Running { door, pid, .. } => Some((door.clone(), *pid)),
            _ => None,
        }
    }

    fn recorder() -> (Arc<Mutex<Vec<EngineStatus>>>, Notify) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let into = seen.clone();
        (
            seen,
            Box::new(move |s: &Stamped| into.lock().unwrap().push(s.status.clone())),
        )
    }

    /// An app that crashed says nothing to its engine: its conversation ends.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_engine_of_an_app_that_is_gone_plays_on_and_is_taken_over() {
        use std::io::{BufRead, Write};
        let Some(oj) = real_oj() else { return };
        let dir = scratch("come-back");
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "node t ctl.transport bpm=120\n").unwrap();
        // Started by hand, as an app does it, by a shell that is gone at once.
        let start = |ask: &str| {
            let _ = std::fs::remove_file(super::super::process::beside(&patch, ".sock"));
            let mut shell = std::process::Command::new("sh")
                .args([
                    "-c",
                    "\"$0\" serve \"$1\" --ws 127.0.0.1:0 --device null >/dev/null 2>&1 & echo $!",
                ])
                .args([&oj, &patch])
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            let mut pid = String::new();
            std::io::BufReader::new(shell.stdout.take().unwrap())
                .read_line(&mut pid)
                .unwrap();
            shell.wait().unwrap();
            let sock = super::super::process::beside(&patch, ".sock");
            let app = loop {
                match std::os::unix::net::UnixStream::connect(&sock) {
                    Ok(app) => break app,
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            };
            write!(&app, "hello oj 1\n{ask}").unwrap();
            let lines = std::io::BufReader::new(app).lines();
            if !ask.is_empty() {
                let mut said = lines.map(Result::unwrap);
                let last = said.find(|l| l == "ok" || l.starts_with("refused"));
                assert_eq!(last.as_deref(), Some("ok"), "{ask}");
            }
            // The app is gone here.
            pid.trim().parse::<u32>().unwrap()
        };
        let pid = start("keeper 60 1\n");
        let (_, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj.clone(), patch.clone()), quick(), notify);
        let serves = supervisor.wait_for(Duration::from_secs(120), |s| running(s).is_some());
        assert_eq!(running(&serves).unwrap().1, pid, "the one that plays on");
        // It is as good as one this app started: gone, another is started.
        unsafe_kill(pid);
        let again = supervisor.wait_for(Duration::from_secs(120), |s| {
            running(s).is_some_and(|(_, p)| p != pid)
        });
        assert!(running(&again).is_some(), "{again:?}");
        supervisor.stop();

        // Closing the app ends one that was taken over.
        let pid = start("keeper 60 1\n");
        let (_, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj.clone(), patch.clone()), quick(), notify);
        supervisor.wait_for(Duration::from_secs(120), |s| running(s).is_some());
        supervisor.stop();
        assert!(!alive(pid));

        // One that no app started is left alone.
        let pid = start("");
        let (_, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj, patch), quick(), notify);
        let gave_up = supervisor.wait_for(Duration::from_secs(120), |s| {
            matches!(s, EngineStatus::GaveUp { .. })
        });
        assert!(
            matches!(gave_up, EngineStatus::GaveUp { .. }),
            "{gave_up:?}"
        );
        assert!(alive(pid));
        unsafe_kill(pid);
        supervisor.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    // `kill` and `alive` are Unix fixtures; Windows CI only builds this crate.
    #[cfg(unix)]
    /// From one song of a set to the next, at the word of a page or a pedal.
    #[cfg(unix)]
    #[test]
    fn the_app_goes_on_with_its_engine_to_the_next_patch() {
        use std::io::{BufRead, Write};
        let Some(oj) = real_oj() else { return };
        let dir = scratch("next");
        let patch = |name: &str| {
            let patch = dir.join(name);
            // It sounds for ever, so it rings out as long as one may.
            let text = "node osc audio.sine\nnode out audio.out\nwire osc.audio -> out.audio\n";
            std::fs::write(&patch, text).unwrap();
            std::fs::canonicalize(patch).unwrap()
        };
        let [one, two, three] = ["one.oj", "two.oj", "three.oj"].map(patch);
        // Say `lines` to the engine at `patch`, each once the one before it
        // was heard of in these words.
        let say = |patch: &std::path::Path, lines: &[(&str, &str)]| {
            let sock = super::super::process::beside(patch, ".sock");
            let page = std::os::unix::net::UnixStream::connect(sock).unwrap();
            let mut said = std::io::BufReader::new(page.try_clone().unwrap()).lines();
            writeln!(&page, "hello oj 1").unwrap();
            for (line, heard) in lines {
                writeln!(&page, "{line}").unwrap();
                let found = said.find(|l| l.as_ref().unwrap().starts_with(heard));
                assert!(found.is_some(), "{line}");
            }
        };
        let on = |supervisor: &Supervisor, patch: &std::path::Path, not: u32| {
            let here = patch.display().to_string();
            let found = supervisor.wait_for(Duration::from_secs(120), |s| {
                matches!(s, EngineStatus::Running { patch, pid, .. } if *patch == here && *pid != not)
            });
            let (door, pid) = running(&found).expect("it serves");
            let file = super::super::process::beside(patch, ".ws");
            let said = std::fs::read_to_string(file).unwrap();
            assert_eq!(said.trim(), format!("{} {}", door.url, door.word));
            pid
        };
        let (_, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj.clone(), one.clone()), quick(), notify);
        let first = on(&supervisor, &one, 0);
        let go = |from, to: &std::path::Path| {
            let next = format!("next \"{}\"", to.display());
            say(from, &[(&next, "next ready"), ("next go", "next on")]);
        };
        go(&one, &two);
        assert_eq!(on(&supervisor, &two, 0), first, "the same engine");
        go(&two, &three);
        assert_eq!(on(&supervisor, &three, 0), first, "and once more");
        // One that crashes comes back with the patch that played.
        unsafe_kill(first);
        let second = on(&supervisor, &three, first);
        // Started again right after a change, before the app looked: with the
        // patch that plays, too.
        go(&three, &two);
        supervisor.restart();
        let second = on(&supervisor, &two, second);
        go(&two, &three);
        assert_eq!(on(&supervisor, &three, 0), second);
        // Closed right after a change, before the app looked: the song that
        // rings out holds nothing up, and nothing is left.
        go(&three, &one);
        let asked = Instant::now();
        supervisor.stop();
        assert!(asked.elapsed() < quick().stop_patience, "{asked:?}");
        assert!(!alive(second));
        assert!(!super::super::process::beside(&one, ".sock").exists());
    }

    #[test]
    fn a_crashed_engine_is_started_again_with_a_new_door() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("supervise");
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "").unwrap();
        let (seen, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj, patch.clone()), quick(), notify);
        let first = supervisor.wait_for(Duration::from_secs(120), |s| running(s).is_some());
        let (door, pid) = running(&first).expect("the engine serves");

        // The engine crashes.
        unsafe_kill(pid);
        let again = supervisor.wait_for(Duration::from_secs(120), |s| {
            running(s).is_some_and(|(_, p)| p != pid)
        });
        let (new_door, new_pid) = running(&again).expect("it serves again");
        assert_ne!(new_pid, pid);
        assert_ne!(new_door.word, door.word, "each start makes a new word");
        assert!(
            matches!(again, EngineStatus::Running { restarts: 1, .. }),
            "{again:?}"
        );
        {
            let seen = seen.lock().unwrap();
            assert!(
                seen.iter().any(|s| matches!(
                    s,
                    EngineStatus::Restarting {
                        attempt: 1,
                        max_attempts: 3,
                        in_ms: 50,
                        ..
                    }
                )),
                "{seen:?}"
            );
        }

        supervisor.stop();
        assert!(matches!(
            supervisor.status().status,
            EngineStatus::Stopped { .. }
        ));
        assert!(!alive(new_pid), "stopping the supervisor stops the engine");
        assert!(!crate::core_engine::process::beside(&patch, ".ws").exists());
        supervisor.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_engine_that_never_starts_is_given_up_and_can_be_tried_again() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("giveup");
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "node a no.such.kind\n").unwrap();
        let (seen, notify) = recorder();
        let supervisor = Supervisor::start(spec(oj, patch.clone()), quick(), notify);
        let gave_up = supervisor.wait_for(Duration::from_secs(60), |s| {
            matches!(s, EngineStatus::GaveUp { .. })
        });
        match &gave_up {
            EngineStatus::GaveUp {
                attempts, reason, ..
            } => {
                assert_eq!(*attempts, 3);
                assert!(reason.contains("no.such.kind"), "{reason}");
            }
            other => panic!("expected to give up, got {other:?}"),
        }
        let starts = seen
            .lock()
            .unwrap()
            .iter()
            .filter(|s| matches!(s, EngineStatus::Starting { .. }))
            .count();
        assert_eq!(starts, 4, "one start and three restarts");
        // It stays given up: nothing more is tried.
        std::thread::sleep(Duration::from_millis(400));
        assert!(matches!(
            supervisor.status().status,
            EngineStatus::GaveUp { .. }
        ));

        // The patch is mended and someone asks again.
        std::fs::write(&patch, "").unwrap();
        supervisor.restart();
        let back = supervisor.wait_for(Duration::from_secs(120), |s| running(s).is_some());
        assert!(running(&back).is_some(), "{back:?}");
        supervisor.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn safe_mode_is_asked_for_kept_through_restarts_and_left_on_a_normal_start() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("safe");
        let patch = dir.join("song.oj");
        std::fs::write(&patch, "").unwrap();
        let supervisor = Supervisor::start(spec(oj, patch.clone()), quick(), Box::new(|_| {}));
        let is_running = |safe: bool| move |s: &EngineStatus| matches!(s, EngineStatus::Running { safe: now, .. } if *now == safe);
        let first = supervisor.wait_for(Duration::from_secs(120), is_running(false));
        assert!(
            matches!(first, EngineStatus::Running { safe: false, .. }),
            "{first:?}"
        );
        let args =
            |pid: u32| std::fs::read_to_string(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        supervisor.restart_safe();
        let safe = supervisor.wait_for(Duration::from_secs(120), is_running(true));
        let (_, pid) = running(&safe).expect("it runs in Safe Mode");
        assert!(
            args(pid).split('\0').any(|a| a == SAFE_ARG),
            "{:?}",
            args(pid)
        );
        // A crash starts it again in Safe Mode.
        assert!(alive(pid));
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
        let again = supervisor.wait_for(
            Duration::from_secs(120),
            |s| matches!(s, EngineStatus::Running { pid: p, safe: true, .. } if *p != pid),
        );
        assert!(
            matches!(again, EngineStatus::Running { safe: true, .. }),
            "{again:?}"
        );
        // Asked to start normally, it does.
        supervisor.restart();
        let normal = supervisor.wait_for(Duration::from_secs(120), is_running(false));
        let (_, pid) = running(&normal).expect("it runs normally");
        assert!(
            !args(pid).split('\0').any(|a| a == SAFE_ARG),
            "{:?}",
            args(pid)
        );
        supervisor.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn switching_serves_another_patch_and_lets_the_first_go() {
        let Some(oj) = real_oj() else { return };
        let dir = scratch("switch");
        let first = dir.join("a.oj");
        let second = dir.join("b.oj");
        std::fs::write(&first, "").unwrap();
        std::fs::write(&second, "").unwrap();
        let supervisor = Supervisor::start(spec(oj, first.clone()), quick(), Box::new(|_| {}));
        let (_, pid) =
            running(&supervisor.wait_for(Duration::from_secs(120), |s| running(s).is_some()))
                .unwrap();
        supervisor.switch(second.clone());
        let now = supervisor.wait_for(Duration::from_secs(120), |s| {
            running(s).is_some() && s.patch() == second.display().to_string()
        });
        assert_eq!(now.patch(), second.display().to_string());
        #[cfg(unix)]
        assert!(!alive(pid));
        assert!(!crate::core_engine::process::beside(&first, ".ws").exists());
        drop(supervisor);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A program that never says it serves: a first start that takes long.
    #[cfg(unix)]
    fn never_serves(dir: &std::path::Path) -> PathBuf {
        script(dir, "slow.sh", "exec sleep 30\n")
    }

    #[cfg(unix)]
    #[test]
    fn a_switch_does_not_wait_for_a_start_in_flight() {
        let dir = scratch("inflight");
        let mut slow = spec(never_serves(&dir), dir.join("a.oj"));
        slow.ready_within = Duration::from_secs(30);
        let (seen, notify) = recorder();
        let supervisor = Supervisor::start(slow, quick(), notify);
        supervisor.wait_for(Duration::from_secs(5), |s| {
            matches!(s, EngineStatus::Starting { .. })
        });
        std::thread::sleep(Duration::from_millis(200));
        let b = dir.join("b.oj").display().to_string();
        let asked = Instant::now();
        supervisor.switch(dir.join("b.oj"));
        let now = supervisor.wait_for(
            Duration::from_secs(10),
            |s| matches!(s, EngineStatus::Starting { patch, .. } if *patch == b),
        );
        assert_eq!(now.patch(), b, "{now:?}");
        assert!(
            asked.elapsed() < Duration::from_secs(3),
            "the switch waited {:?}",
            asked.elapsed()
        );
        // The start that was called off is not a failure and does not restart.
        assert!(
            !seen
                .lock()
                .unwrap()
                .iter()
                .any(|s| matches!(s, EngineStatus::Restarting { .. })),
            "{:?}",
            seen.lock().unwrap()
        );
        let stopping = Instant::now();
        supervisor.stop();
        assert!(stopping.elapsed() < Duration::from_secs(3));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Two switches asked for one after the other: the start for the first
    /// does not hold the second up.
    #[cfg(unix)]
    #[test]
    fn a_second_switch_does_not_wait_for_the_first() {
        let dir = scratch("twoswitches");
        let mut slow = spec(never_serves(&dir), dir.join("a.oj"));
        slow.ready_within = Duration::from_secs(30);
        let (_seen, notify) = recorder();
        let supervisor = Supervisor::start(slow, quick(), notify);
        supervisor.wait_for(Duration::from_secs(5), |s| {
            matches!(s, EngineStatus::Starting { .. })
        });
        std::thread::sleep(Duration::from_millis(200));
        let c = dir.join("c.oj").display().to_string();
        let asked = Instant::now();
        supervisor.switch(dir.join("b.oj"));
        supervisor.switch(dir.join("c.oj"));
        let now = supervisor.wait_for(
            Duration::from_secs(10),
            |s| matches!(s, EngineStatus::Starting { patch, .. } if *patch == c),
        );
        assert_eq!(now.patch(), c, "{now:?}");
        assert!(
            asked.elapsed() < Duration::from_secs(3),
            "the second switch waited {:?}",
            asked.elapsed()
        );
        supervisor.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    fn unsafe_kill(pid: u32) {
        let status = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .unwrap();
        assert!(status.success());
    }
}
