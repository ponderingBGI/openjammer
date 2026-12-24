//! A job of the computer's own that stops the sound is held back while the
//! app is open (Linux).
//!
//! Some jobs that systemd starts by a timer stop every core for a few
//! milliseconds, which no setting of the sound survives at a short latency
//! (`core/oj/src/timers.rs` finds out which). When the person says so, their
//! timer is stopped until the app ends.
//!
//! Nothing of this can stay behind. The app asks systemd for one unit, which
//! conflicts with the timer, waits for this process to end in whatever way,
//! and starts the timer again. It lives in `/run`, so a power cut forgets it
//! and the timer starts with the computer as always. The timer is never
//! disabled, no file of the system is written, and a job that is at work is
//! left to finish. For a timer of the system, the system asks for the
//! password first.

use std::sync::Arc;

/// Hold a timer back while the app is open. The system may ask for the
/// password meanwhile, so this can take as long as the person does.
#[tauri::command]
pub async fn job_hold(timer: String, held: tauri::State<'_, HeldJobs>) -> Result<(), String> {
    let held = held.0.clone();
    let asked = tauri::async_runtime::spawn_blocking(move || held.hold(&timer));
    asked.await.map_err(|e| e.to_string())?
}

/// The timers that are held back now.
#[tauri::command]
pub async fn jobs_held(held: tauri::State<'_, HeldJobs>) -> Result<Vec<String>, String> {
    let held = held.0.clone();
    let asked = tauri::async_runtime::spawn_blocking(move || held.list());
    asked.await.map_err(|e| e.to_string())
}

/// What is held back.
#[derive(Default)]
pub struct HeldJobs(Arc<system::Held>);

#[cfg(not(target_os = "linux"))]
mod system {
    /// Only Linux says which of its jobs ran at a gap.
    #[derive(Default)]
    pub struct Held;

    impl Held {
        pub fn hold(&self, _: &str) -> Result<(), String> {
            Err("jobs are held back on Linux only".into())
        }

        pub fn list(&self) -> Vec<String> {
            Vec::new()
        }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::collections::HashMap;
    use std::sync::{Mutex, PoisonError};
    use std::time::{Duration, Instant};
    use zbus::blocking::{Connection, Proxy};
    use zbus::proxy::MethodFlags;
    use zbus::zvariant::{OwnedObjectPath, Value};

    /// A set is over by then, and an app left open for days holds nothing back.
    const AT_MOST: Duration = Duration::from_secs(12 * 60 * 60);
    /// How long systemd may take to stop the timer.
    const SOON: Duration = Duration::from_secs(5);

    const SYSTEMD: &str = "org.freedesktop.systemd1";
    const MANAGER: &str = "org.freedesktop.systemd1.Manager";
    const UNIT: &str = "org.freedesktop.systemd1.Unit";

    /// The timers held back, each with the unit that holds it and whether that is
    /// the system's or the person's own.
    #[derive(Default)]
    pub struct Held(Mutex<HashMap<String, (String, bool)>>);

    impl Held {
        /// Hold `timer` back until this process ends.
        pub fn hold(&self, timer: &str) -> Result<(), String> {
            if !is_timer(timer) {
                return Err(format!("{timer} is no timer"));
            }
            // One at a time: the password is asked for once.
            let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            if held.get(timer).is_some_and(holds) {
                return Ok(());
            }
            // The system's timers, then the person's own.
            let runs = |bus: &Connection| state(bus, timer).as_deref() == Some("active");
            let system = Connection::system().ok().filter(runs);
            let (bus, own) = match system {
                Some(system) => (system, false),
                None => {
                    let person = Connection::session().ok().filter(runs);
                    (person.ok_or(format!("{timer} does not run"))?, true)
                }
            };
            let holder = holder(timer, std::process::id(), held.len());
            start(&bus, own, &holder, timer, std::process::id())?;
            let since = Instant::now();
            // The timer is stopped first, and then its holder begins.
            while runs(&bus) || state(&bus, &holder).as_deref() != Some("active") {
                if since.elapsed() > SOON {
                    return Err(format!("{timer} goes on"));
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            held.insert(timer.to_string(), (holder, own));
            Ok(())
        }

        /// The timers that are held back now.
        pub fn list(&self) -> Vec<String> {
            let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            held.retain(|_, by| holds(by));
            held.keys().cloned().collect()
        }
    }

    fn holds((holder, own): &(String, bool)) -> bool {
        let bus = match own {
            true => Connection::session(),
            false => Connection::system(),
        };
        bus.is_ok_and(|bus| state(&bus, holder).as_deref() == Some("active"))
    }

    /// A name systemd gives a timer, and nothing that could be anything else in
    /// a command.
    fn is_timer(name: &str) -> bool {
        let plain = |c: char| c.is_ascii_alphanumeric() || "_-.@:\\".contains(c);
        name.strip_suffix(".timer")
            .is_some_and(|job| !job.is_empty() && !job.starts_with('-') && job.chars().all(plain))
            && name.len() < 200
    }

    /// The unit that holds a timer back: one name for each time, since systemd
    /// may still know the last one.
    fn holder(timer: &str, app: u32, nth: usize) -> String {
        let job = timer
            .trim_end_matches(".timer")
            .replace(['@', '\\', ':'], "-");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        format!(
            "openjammer-holds-{job}-{app}-{nth}-{}.service",
            now.as_millis()
        )
    }

    fn said(e: zbus::Error) -> String {
        match &e {
            zbus::Error::MethodError(name, _, _)
                if name.contains("AccessDenied") || name.contains("AuthorizationRequired") =>
            {
                "this computer did not allow it".to_string()
            }
            _ => e.to_string(),
        }
    }

    /// What systemd says of a unit it has loaded: `active` when it runs.
    fn state(bus: &Connection, unit: &str) -> Option<String> {
        let manager = Proxy::new(bus, SYSTEMD, "/org/freedesktop/systemd1", MANAGER).ok()?;
        let path: OwnedObjectPath = manager.call("GetUnit", &unit).ok()?;
        let unit = Proxy::new(bus, SYSTEMD, path, UNIT).ok()?;
        unit.get_property("ActiveState").ok()
    }

    /// Ask for the unit that waits for `app` in the timer's place.
    fn start(
        bus: &Connection,
        own: bool,
        holder: &str,
        timer: &str,
        app: u32,
    ) -> Result<(), String> {
        let program = |name: &str| {
            let path = format!("/usr/bin/{name}");
            match std::path::Path::new(&path).exists() {
                true => Ok(path),
                false => Err(format!("{path} is not there")),
            }
        };
        let (tail, systemctl) = (program("tail")?, program("systemctl")?);
        let whose = if own { "--user" } else { "--system" };
        let app = format!("--pid={app}");
        // What is run, and whether its failure is passed over.
        let runs = |words: &[&str], failing: bool| {
            let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
            (words[0].clone(), words, failing)
        };
        let again = vec![
            // One that was started too often in a short time would not start.
            runs(&[&systemctl, whose, "reset-failed", timer], true),
            runs(&[&systemctl, whose, "start", "--no-block", timer], false),
        ];
        let why = format!("OpenJammer is open: {timer} waits until it is closed");
        let properties = [
            ("Description", Value::from(why)),
            ("Type", Value::from("exec")),
            ("CollectMode", Value::from("inactive-or-failed")),
            ("Conflicts", Value::from(vec![timer])),
            ("After", Value::from(vec![timer])),
            (
                "ExecStart",
                Value::from(vec![runs(&[&tail, &app, "-f", "/dev/null"], false)]),
            ),
            ("ExecStopPost", Value::from(again)),
            // Should that fail, systemd starts it itself.
            ("OnFailure", Value::from(vec![timer])),
            ("RuntimeMaxUSec", Value::from(AT_MOST.as_micros() as u64)),
        ];
        let others: [(&str, Vec<(&str, Value)>); 0] = [];
        let manager =
            Proxy::new(bus, SYSTEMD, "/org/freedesktop/systemd1", MANAGER).map_err(said)?;
        manager
            .call_with_flags::<_, _, OwnedObjectPath>(
                "StartTransientUnit",
                MethodFlags::AllowInteractiveAuth.into(),
                &(holder, "fail", &properties[..], &others[..]),
            )
            .map_err(said)?;
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_name_of_a_timer_is_taken() {
            for name in ["snapper-cleanup.timer", "fstrim.timer", "backup@home.timer"] {
                assert!(is_timer(name), "{name}");
            }
            for name in [
                "",
                ".timer",
                "sshd.service",
                "--now.timer",
                "a b.timer",
                "../a.timer",
                "a;b.timer",
                "a%n.timer",
                "$A.timer",
            ] {
                assert!(!is_timer(name), "{name}");
            }
        }

        /// `OJ_HOLD=<timer>` with a systemd to try it on, best one that can be
        /// broken: the timer waits for `OJ_HOLD_FOR` ms, until the test ends.
        #[test]
        #[ignore = "stops a timer of this computer"]
        fn a_timer_waits_until_this_process_ends() {
            let timer = std::env::var("OJ_HOLD").unwrap();
            let held = Held::default();
            assert_eq!(held.list(), Vec::<String>::new());
            held.hold(&timer).unwrap();
            held.hold(&timer).unwrap();
            assert_eq!(held.list(), [timer]);
            let ms = std::env::var("OJ_HOLD_FOR").map_or(0, |ms| ms.parse().unwrap());
            std::thread::sleep(Duration::from_millis(ms));
        }

        #[test]
        fn the_unit_is_named_after_the_job_and_the_app() {
            let name = holder("backup@home.timer", 7, 0);
            assert!(
                name.starts_with("openjammer-holds-backup-home-7-0-"),
                "{name}"
            );
            assert!(name.ends_with(".service"), "{name}");
        }
    }
}
