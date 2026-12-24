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
/// password meanwhile, and gives up on that by itself.
#[tauri::command]
pub async fn job_hold(timer: String, held: tauri::State<'_, HeldJobs>) -> Result<(), String> {
    let held = held.0.clone();
    let asked = tauri::async_runtime::spawn_blocking(move || held.hold(&timer));
    asked.await.map_err(|e| e.to_string())?
}

/// The timers that are held back now, and which of `known` are not and run.
#[tauri::command]
pub async fn jobs_held(
    known: Vec<String>,
    held: tauri::State<'_, HeldJobs>,
) -> Result<Jobs, String> {
    let held = held.0.clone();
    let asked = tauri::async_runtime::spawn_blocking(move || held.look(&known));
    asked.await.map_err(|e| e.to_string())
}

#[derive(Default, serde::Serialize)]
pub struct Jobs {
    held: Vec<String>,
    free: Vec<String>,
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

        pub fn look(&self, _: &[String]) -> super::Jobs {
            super::Jobs::default()
        }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Mutex, PoisonError};
    use std::time::{Duration, Instant};
    use zbus::blocking::{Connection, Proxy};
    use zbus::proxy::MethodFlags;
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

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
            // One asked for earlier may still be on its way.
            held.retain(|_, by| told(by) != Told::Gone);
            if !held.contains_key(timer) {
                let (bus, own) = running(timer).ok_or("it can not be held back now")?;
                let holder = holder(timer, std::process::id());
                start(&bus, own, &holder, timer, std::process::id())?;
                held.insert(timer.to_string(), (holder, own));
            }
            let since = Instant::now();
            // The timer is stopped first, and then its holder begins.
            while told(&held[timer]) != Told::Active {
                if since.elapsed() > SOON {
                    return Err("the computer is slow to answer, look again soon".into());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(())
        }

        /// The timers that are held back now, and which of `known` run.
        pub fn look(&self, known: &[String]) -> super::Jobs {
            let held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            let active = held.iter().filter(|(_, by)| told(by) == Told::Active);
            let held: Vec<String> = active.map(|(timer, _)| timer.clone()).collect();
            let free = known.iter().filter(|timer| is_timer(timer));
            let free = free.filter(|timer| !held.contains(timer) && running(timer).is_some());
            super::Jobs {
                free: free.cloned().collect(),
                held,
            }
        }
    }

    /// What systemd says of a unit that holds a timer back.
    #[derive(PartialEq)]
    enum Told {
        Active,
        /// It has ended, and is forgotten.
        Gone,
        /// It is on its way, or nobody answered.
        Unsure,
    }

    fn told((holder, own): &(String, bool)) -> Told {
        let bus = match own {
            true => Connection::session(),
            false => Connection::system(),
        };
        let state = bus.and_then(|bus| state::<String>(&bus, holder, "ActiveState"));
        match state {
            Ok(state) if state == "active" => Told::Active,
            Err(zbus::Error::MethodError(name, _, _)) if name.ends_with(".NoSuchUnit") => {
                Told::Gone
            }
            _ => Told::Unsure,
        }
    }

    /// What systemd stops along with a timer that is stopped.
    const ALONG: [&str; 4] = ["RequiredBy", "RequisiteOf", "BoundBy", "ConsistsOf"];

    /// Where a timer runs that can be held back: among the system's, else
    /// among the person's own (`true`). It has a next time, and nothing would
    /// be stopped along with it, such as its own job at work.
    fn running(timer: &str) -> Option<(Connection, bool)> {
        let runs = |bus: &Connection| {
            let is = |what: &str| state::<String>(bus, timer, what).unwrap_or_default();
            let alone =
                |what: &str| state::<Vec<String>>(bus, timer, what).is_ok_and(|u| u.is_empty());
            // One that has done all it was for would begin anew.
            is("ActiveState") == "active"
                && is("SubState") != "elapsed"
                && ALONG.into_iter().all(alone)
        };
        let system = Connection::system().ok().filter(runs);
        system.map(|bus| (bus, false)).or_else(|| {
            let person = Connection::session().ok().filter(runs);
            person.map(|bus| (bus, true))
        })
    }

    /// A name systemd gives a timer, and nothing that could be anything else in
    /// a command.
    fn is_timer(name: &str) -> bool {
        let plain = |c: char| c.is_ascii_alphanumeric() || "_-.@:\\".contains(c);
        name.strip_suffix(".timer")
            .is_some_and(|job| !job.is_empty() && !job.starts_with('-') && job.chars().all(plain))
            && name.len() < 200
    }

    /// The unit that holds a timer back, by a name that the person reads when
    /// the password is asked for. It is another each time, since systemd may
    /// still know the last one.
    fn holder(timer: &str, app: u32) -> String {
        static NTH: AtomicU32 = AtomicU32::new(1);
        let job = timer
            .trim_end_matches(".timer")
            .replace(['@', '\\', ':'], "-");
        let nth = NTH.fetch_add(1, Ordering::Relaxed);
        format!("openjammer-holds-back-{job}-{app}-{nth}.service")
    }

    fn said(e: zbus::Error) -> String {
        match &e {
            zbus::Error::MethodError(name, _, _)
                if name.contains("AccessDenied") || name.contains("AuthorizationRequired") =>
            {
                "this computer did not allow it".to_string()
            }
            // The system waits half a minute for the password, and no longer.
            zbus::Error::MethodError(name, _, _)
                if name.contains("NoReply") || name.contains("Timeout") =>
            {
                "no password came, press again".to_string()
            }
            _ => e.to_string(),
        }
    }

    /// What systemd says of a unit it has loaded.
    fn state<T>(bus: &Connection, unit: &str, what: &str) -> zbus::Result<T>
    where
        T: TryFrom<OwnedValue>,
        T::Error: Into<zbus::Error>,
    {
        let manager = Proxy::new(bus, SYSTEMD, "/org/freedesktop/systemd1", MANAGER)?;
        let path: OwnedObjectPath = manager.call("GetUnit", &unit)?;
        Proxy::new(bus, SYSTEMD, path, UNIT)?.get_property(what)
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
            let known = [timer.clone()];
            assert_eq!(held.look(&known).free, known);
            held.hold(&timer).unwrap();
            held.hold(&timer).unwrap();
            assert_eq!(held.look(&known).held, known);
            assert!(held.look(&known).free.is_empty());
            let ms = std::env::var("OJ_HOLD_FOR").map_or(0, |ms| ms.parse().unwrap());
            std::thread::sleep(Duration::from_millis(ms));
        }

        #[test]
        fn the_unit_is_named_after_the_job_and_the_app() {
            let name = holder("backup@home.timer", 7);
            assert!(name.starts_with("openjammer-holds-back-backup-home-7-"));
            assert_ne!(name, holder("backup@home.timer", 7));
        }
    }
}
