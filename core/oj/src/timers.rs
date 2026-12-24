//! Which of the computer's own jobs ran when the card was given silence.
//!
//! A computer does things by the clock: it cleans up, makes snapshots,
//! looks for updates. Some of that stops every core for a few milliseconds,
//! however well the sound is protected, and no count of ours says why. So
//! after a gap systemd is asked, on a thread of its own, which job that a
//! timer starts was at work in that moment, so that it can be named. That
//! needs no rights and changes nothing. Without systemd nothing is named.

use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::time::{Duration, Instant};

/// How long after a gap systemd is asked: the sound comes first.
const AFTER: Duration = Duration::from_secs(1);
/// What runs for longer than this is no job that comes and goes.
const LONGEST: Duration = Duration::from_secs(60 * 60);

/// Silences closer than this are one gap.
const APART: Duration = Duration::from_secs(1);
/// An answer that takes longer than this comes too late to say anything.
const PATIENCE: Duration = Duration::from_secs(10);

/// When a gap was, and the timer whose job was at work then.
type Found = (Instant, Option<String>);

/// The jobs found at the gaps so far.
#[derive(Default)]
pub struct Timers {
    last: Option<Instant>,
    /// Gaps nobody was asked about yet.
    gaps: Vec<Instant>,
    asked: Option<(Receiver<Vec<Found>>, Instant)>,
    /// The timer whose job was at work at the last gap, at how many gaps in
    /// a row, and when the last was, in milliseconds since 1970.
    found: Option<(String, u64, u128)>,
}

impl Timers {
    /// The card was given silence at `at`.
    pub fn gap(&mut self, at: Instant) {
        if self.last.is_none_or(|last| at - last > APART) {
            self.gaps.push(at);
        }
        self.last = Some(at);
    }

    /// Ask about the gaps that are new, and take what was found; whether
    /// that was anything.
    pub fn news(&mut self) -> bool {
        let answer = self.asked.as_ref().map(|(asked, _)| asked.try_recv());
        let mut any = false;
        match answer {
            Some(Ok(found)) => {
                self.asked = None;
                for (at, timer) in found {
                    any |= timer.is_some() || self.found.is_some();
                    self.ran(at, timer);
                }
            }
            // Only one is asked at a time. When it does not answer, nobody
            // knows what ran at the last gap.
            Some(Err(TryRecvError::Empty)) => {
                let since = self.asked.as_ref().map(|(_, since)| since.elapsed());
                return since > Some(PATIENCE) && self.found.take().is_some();
            }
            Some(Err(_)) => self.asked = None,
            None => {}
        }
        if !self.gaps.is_empty() && cfg!(target_os = "linux") {
            let gaps = std::mem::take(&mut self.gaps);
            let (say, asked) = channel();
            let started = std::thread::Builder::new()
                .name("timers".into())
                .spawn(move || {
                    std::thread::sleep(AFTER);
                    let _ = say.send(at_work(&gaps));
                });
            self.asked = started.is_ok().then(|| (asked, Instant::now()));
        }
        any
    }

    fn ran(&mut self, at: Instant, timer: Option<String>) {
        let Some(timer) = timer else {
            self.found = None;
            return;
        };
        let gaps = match &self.found {
            Some((was, gaps, _)) if *was == timer => gaps + 1,
            _ => 1,
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let at = now.saturating_sub(at.elapsed());
        self.found = Some((timer, gaps, at.as_millis()));
    }

    /// ` job="<timer>" job_gaps=<n> job_at=<ms since 1970>` when a job was at
    /// work at the last gap, and at how many in a row it was.
    pub fn describe(&self) -> String {
        match &self.found {
            Some((timer, gaps, at)) => format!(" job={timer:?} job_gaps={gaps} job_at={at}"),
            None => String::new(),
        }
    }
}

/// The timer whose job was at work at each of the gaps.
#[cfg(target_os = "linux")]
fn at_work(gaps: &[Instant]) -> Vec<Found> {
    let now = rustix::time::clock_gettime(rustix::time::ClockId::Monotonic);
    let now = Duration::new(now.tv_sec as u64, now.tv_nsec as u32);
    // Before systemd is asked, which takes a while.
    let gaps: Vec<(Instant, Duration)> = gaps
        .iter()
        .map(|gap| (*gap, now.saturating_sub(gap.elapsed())))
        .collect();
    let jobs = [jobs("--system"), jobs("--user")].concat();
    gaps.into_iter()
        .map(|(gap, at)| (gap, at_work_at(&jobs, at).map(str::to_string)))
        .collect()
}

#[cfg(not(target_os = "linux"))]
fn at_work(_: &[Instant]) -> Vec<Found> {
    Vec::new()
}

/// A job that a timer starts, and from when to when it was last at work,
/// after the computer's start. It is still at work without an end.
#[derive(Clone, Debug, PartialEq)]
struct Job {
    timer: String,
    from: Duration,
    to: Option<Duration>,
}

/// The job that was at work at `gap`: of several, the one begun last.
fn at_work_at(jobs: &[Job], gap: Duration) -> Option<&str> {
    jobs.iter()
        .filter(|job| job.from <= gap && job.to.is_none_or(|to| gap <= to))
        .filter(|job| gap - job.from <= LONGEST)
        .max_by_key(|job| job.from)
        .map(|job| job.timer.as_str())
}

/// The jobs of the system's timers, or of the person's own.
#[cfg(target_os = "linux")]
fn jobs(whose: &str) -> Vec<Job> {
    let show = |units: &[&str], what: &str| {
        let said = std::process::Command::new("systemctl")
            .args([whose, "show", "--property", what, "--"])
            .args(units)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output();
        said.map(|said| String::from_utf8_lossy(&said.stdout).into_owned())
            .unwrap_or_default()
    };
    let timers = show(&["*.timer"], "Id,Unit");
    let timers: Vec<(&str, &str)> = timers
        .split("\n\n")
        .filter_map(|said| Some((property(said, "Id")?, property(said, "Unit")?)))
        .collect();
    if timers.is_empty() {
        return Vec::new();
    }
    let units: Vec<&str> = timers.iter().map(|(_, unit)| *unit).collect();
    read(
        &timers,
        &show(
            &units,
            "Id,InactiveExitTimestampMonotonic,InactiveEnterTimestampMonotonic",
        ),
    )
}

/// What `systemctl show` said of a property in the lines of one unit.
fn property<'a>(unit: &'a str, name: &str) -> Option<&'a str> {
    unit.lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
}

/// The jobs of `timers`, each with the unit it starts, from what `systemctl
/// show` said of those units.
fn read(timers: &[(&str, &str)], said: &str) -> Vec<Job> {
    said.split("\n\n")
        .filter_map(|said| {
            let moment = |name: &str| {
                let at: u64 = property(said, name)?.parse().ok()?;
                (at > 0).then(|| Duration::from_micros(at))
            };
            let unit = property(said, "Id")?;
            let (timer, _) = timers.iter().find(|(_, starts)| *starts == unit)?;
            let from = moment("InactiveExitTimestampMonotonic")?;
            let to = moment("InactiveEnterTimestampMonotonic");
            Some(Job {
                timer: timer.to_string(),
                from,
                to: to.filter(|to| *to >= from),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TIMERS: [(&str, &str); 3] = [
        ("snapper-cleanup.timer", "snapper-cleanup.service"),
        ("fstrim.timer", "fstrim.service"),
        ("man-db.timer", "man-db.service"),
    ];

    #[test]
    fn the_job_at_work_at_a_gap_is_named() {
        let jobs = read(
            &TIMERS,
            "Id=snapper-cleanup.service\n\
             InactiveExitTimestampMonotonic=5000000\n\
             InactiveEnterTimestampMonotonic=14000000\n\
             \n\
             InactiveExitTimestampMonotonic=20000000\n\
             InactiveEnterTimestampMonotonic=9000000\n\
             Id=fstrim.service\n\
             \n\
             Id=man-db.service\n\
             InactiveExitTimestampMonotonic=0\n\
             InactiveEnterTimestampMonotonic=0\n",
        );
        let named = |ms| at_work_at(&jobs, Duration::from_millis(ms));
        assert_eq!(named(4_999), None);
        assert_eq!(named(13_500), Some("snapper-cleanup.timer"));
        assert_eq!(named(14_001), None);
        // One that began again since it last ended is still at work.
        assert_eq!(named(21_000), Some("fstrim.timer"));
        // What has run for days is no job.
        assert_eq!(named(90_000_000), None);
    }

    #[test]
    fn nothing_said_names_nothing() {
        assert_eq!(read(&TIMERS, ""), []);
        assert_eq!(Timers::default().describe(), "");
    }

    #[test]
    fn silences_close_together_are_one_gap() {
        let mut timers = Timers::default();
        let at = Instant::now();
        for ms in [0, 700, 1_400, 2_500, 2_600] {
            timers.gap(at + Duration::from_millis(ms));
        }
        assert_eq!(timers.gaps, [at, at + Duration::from_millis(2_500)]);
    }

    #[test]
    fn gaps_in_the_same_job_are_counted() {
        let mut timers = Timers::default();
        for timer in ["a.timer", "b.timer", "b.timer"] {
            timers.ran(Instant::now(), Some(timer.to_string()));
        }
        let said = timers.describe();
        assert!(
            said.starts_with(" job=\"b.timer\" job_gaps=2 job_at="),
            "{said}"
        );
        // A gap with no job at work is not that job's.
        timers.ran(Instant::now(), None);
        assert_eq!(timers.describe(), "");
    }
}
