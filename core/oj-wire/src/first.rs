//! Which threads come first on the computer.
//!
//! The threads that carry sound have a few milliseconds for each block. At
//! ordinary priority any busy program may make them wait longer than that,
//! and the card hears a gap. Each of them says here what it carries
//! ([`come_first`]) and is run ahead of every ordinary thread from then on.
//!
//! On Linux that is `SCHED_RR`. A person whose account may not ask for it is
//! given it by RealtimeKit, the service every desktop has for this, on its
//! condition: a real-time thread that runs [`GRANTED_MOST`] without a pause
//! ends the process. So that this never happens, the kernel says so long
//! before ([`RUNS_MOST`]), and the thread that ran too long, that one alone,
//! goes on at ordinary priority until it has paused ([`Rest`]): a late block,
//! not a silent stage. PipeWire's library,
//! which cards are listed and opened through, sets the same limit for the whole
//! process and takes that early word away, so it is looked after for as long
//! as a thread comes first. Which thread ran too long, and what the engine was
//! at ([`now_at`]), is written down. On Windows and macOS a thread asks for
//! itself.

#[cfg(target_os = "linux")]
pub use linux::{come_first, come_first_within, come_last, have_come, now_at, start};
#[cfg(not(target_os = "linux"))]
pub use other::{come_first, come_first_within, come_last, have_come, now_at, start};

/// What a thread carries. A thread that the next one waits for comes before
/// it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Carries {
    /// Blocks of the patch, or of one plugin in it.
    Blocks = 10,
    /// The keys and knobs of a device, each with the time it came: read late,
    /// a note is heard late.
    Keys = 11,
    /// The samples a sound card takes or gives, from or to a ring.
    Card = 12,
}

#[cfg(target_os = "linux")]
mod linux {
    use super::Carries;
    use signal_hook::{consts::SIGXCPU, iterator::Signals};
    use std::cell::Cell;
    use std::io::{self, Write};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use std::thread::{Builder, Thread};
    use std::time::{Duration, Instant};

    /// How long a real-time thread may run without a pause before the
    /// threads rest: many times what a block takes.
    const RUNS_MOST: Duration = Duration::from_millis(50);
    /// The most RealtimeKit grants, after which the kernel ends the process.
    const GRANTED_MOST: Duration = Duration::from_millis(200);
    /// How long a thread that ran too long goes on at ordinary priority at
    /// most.
    const REST: Duration = Duration::from_secs(5);
    /// How long it does at least, where it ran too long only once, and how
    /// many times longer each time it does so again within [`AGAIN`].
    const REST_LEAST: Duration = Duration::from_millis(20);
    const REST_LONGER: u32 = 4;
    const AGAIN: Duration = Duration::from_secs(10);
    /// How often to look whether a thread that rests has paused.
    const PAUSED: Duration = Duration::from_millis(5);
    /// How long to wait after RealtimeKit refused: it takes so many requests
    /// in 20 seconds, and refuses the rest.
    const ASK_AGAIN: Duration = Duration::from_secs(21);
    /// How often one thread is asked for in all.
    const ASKED_MOST: u32 = 5;
    /// How often to look whether the kernel would still say so in time.
    const LOOK: Duration = Duration::from_millis(250);
    /// The thread that lets the others rest comes before all of them.
    const WATCH: u32 = 14;

    /// One thread that comes first. Made once, so that a thread of a sound
    /// card takes no lock and makes no memory to ask.
    struct Place {
        /// The thread's number, or 0 for a free place.
        thread: AtomicU32,
        priority: AtomicU32,
        raised: AtomicBool,
        asked: AtomicU32,
    }

    static PLACES: [Place; 64] = [const {
        Place {
            thread: AtomicU32::new(0),
            priority: AtomicU32::new(0),
            raised: AtomicBool::new(false),
            asked: AtomicU32::new(0),
        }
    }; 64];
    /// The threads that ran too long of late.
    static RESTS: Mutex<Vec<Rest>> = Mutex::new(Vec::new());
    static KEEPER: OnceLock<Thread> = OnceLock::new();
    /// What the engine is at, for whoever asks why a thread ran too long.
    static AT: Mutex<String> = Mutex::new(String::new());

    /// A thread that ran too long and goes on at ordinary priority for it. The
    /// kernel counts from a thread's last pause, and forgets the count when it
    /// wakes up at a real-time priority: so it is raised while it sleeps.
    #[derive(Clone)]
    struct Rest {
        thread: u32,
        priority: u32,
        since: Instant,
        least: Duration,
        over: bool,
    }

    impl Rest {
        fn is_due(&self) -> bool {
            let rested = self.since.elapsed();
            !self.over
                && (rested >= REST
                    || rested >= self.least && Task::of(self.thread).is_none_or(|t| !t.runs))
        }
    }

    fn rests() -> MutexGuard<'static, Vec<Rest>> {
        RESTS.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the kernel says of a thread of this process.
    struct Task {
        thread: u32,
        name: String,
        /// Its real-time priority, or 0.
        priority: u32,
        /// Whether it runs, or would if a processor were free.
        runs: bool,
    }

    impl Task {
        fn of(thread: u32) -> Option<Task> {
            let stat = std::fs::read_to_string(format!("/proc/self/task/{thread}/stat")).ok()?;
            // The name is in brackets and may have any character in it.
            let (before, after) = stat.rsplit_once(')')?;
            let (_, name) = before.split_once('(')?;
            let fields: Vec<&str> = after.split_whitespace().collect();
            Some(Task {
                thread,
                name: name.to_string(),
                priority: fields.get(37)?.parse().ok()?,
                runs: *fields.first()? == "R",
            })
        }

        /// The real-time threads that run now, but for the calling one:
        /// PipeWire's own are among them.
        fn ahead(me: u32) -> Vec<Task> {
            let Ok(all) = std::fs::read_dir("/proc/self/task") else {
                return Vec::new();
            };
            all.filter_map(|t| t.ok()?.file_name().to_str()?.parse().ok())
                .filter(|&thread| thread != me)
                .filter_map(Task::of)
                .filter(|t| t.runs && t.priority > 0)
                .collect()
        }
    }

    /// Gives a thread's place back when the thread ends.
    struct Held(Cell<Option<&'static Place>>);

    impl Drop for Held {
        fn drop(&mut self) {
            if let Some(place) = self.0.get() {
                place.raised.store(false, SeqCst);
                place.thread.store(0, SeqCst);
            }
        }
    }

    thread_local! {
        static HELD: Held = const { Held(Cell::new(None)) };
    }

    /// Run the calling thread ahead of every ordinary one: at once where it
    /// may ask for that itself, else soon, when another thread has asked
    /// RealtimeKit. Asking again costs next to nothing, so a sound card's
    /// callback may ask in every call.
    pub fn come_first(carries: Carries) {
        HELD.with(|held| {
            if held.0.get().is_some() {
                return;
            }
            let Some(keeper) = KEEPER.get() else { return };
            // SAFETY: takes nothing and gives the calling thread's number.
            let me = unsafe { libc::gettid() } as u32;
            let free = PLACES.iter().find(|p| {
                p.thread
                    .compare_exchange(0, u32::MAX, SeqCst, SeqCst)
                    .is_ok()
            });
            let Some(place) = free else { return };
            place.raised.store(false, SeqCst);
            place.asked.store(0, SeqCst);
            place.priority.store(carries as u32, SeqCst);
            held.0.set(Some(place));
            let raised =
                limit(None).is_ok() && schedule(me, libc::SCHED_RR, carries as u32).is_ok();
            place.raised.store(raised, SeqCst);
            place.thread.store(me, SeqCst);
            keeper.unpark();
        });
    }

    /// Whether the calling thread is ahead of ordinary ones now.
    pub fn have_come() -> bool {
        HELD.with(|held| held.0.get().is_some_and(|p| p.raised.load(SeqCst)))
    }

    /// Wait until the calling thread, which asked, is ahead of ordinary ones
    /// or was refused, but no longer than `most`.
    pub fn come_first_within(most: Duration) {
        let began = Instant::now();
        let waits = || {
            HELD.with(|held| {
                (held.0.get()).is_some_and(|p| !p.raised.load(SeqCst) && p.asked.load(SeqCst) == 0)
            })
        };
        while waits() && began.elapsed() < most {
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Run the calling thread only when no other needs the processor: work
    /// made ahead of time, which nobody waits for.
    pub fn come_last() {
        // SAFETY: a plain call; 0 is the calling thread, whose niceness is
        // its own on Linux.
        unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, 19) };
    }

    /// Say what the thread that serves is at from now on; empty is nothing.
    /// Not for a thread that carries sound: it takes a lock.
    pub fn now_at(what: &str) {
        let mut at = AT.lock().unwrap_or_else(|e| e.into_inner());
        at.clear();
        at.push_str(what);
    }

    /// Start the threads that see to [`come_first`]. Called once, at the
    /// start of a process that carries sound; without it nothing comes first.
    pub fn start() {
        if KEEPER.get().is_some() {
            return;
        }
        // The kernel's word that a thread ran too long ends a process that
        // does not listen for it: so listening comes before any limit.
        let Ok(mut signals) = Signals::new([SIGXCPU]) else {
            return;
        };
        let watch = Builder::new().name("oj rest".into()).spawn(move || {
            // SAFETY: as in `come_first`.
            let me = unsafe { libc::gettid() } as u32;
            let _ = raise(me, WATCH);
            for _ in signals.forever() {
                let ran = let_rest(me);
                // The kernel moved it up by a second when it said so.
                let _ = limit(None);
                if let Some(keeper) = KEEPER.get() {
                    keeper.unpark();
                }
                let at = AT.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let at = match at.is_empty() {
                    true => "nothing that was asked of it".to_string(),
                    false => format!("'{at}'"),
                };
                let ran = match ran.is_empty() {
                    true => "a thread that sound waits for".to_string(),
                    false => ran.join(" or "),
                };
                // Whoever reads it may be gone.
                let _ = writeln!(
                    io::stderr(),
                    "{ran} ran {} ms without a pause, while the engine was at {at}: it goes on at ordinary priority until it has paused",
                    RUNS_MOST.as_millis(),
                );
            }
        });
        if watch.is_err() {
            return;
        }
        if let Ok(keeper) = Builder::new().name("oj first".into()).spawn(keep) {
            let _ = KEEPER.set(keeper.thread().clone());
        }
    }

    /// Let the thread that ran too long go on at ordinary priority: one that
    /// runs right now. Where none does, it ran at a priority that another lent
    /// it, so all that asked rest. Gives the names of those that ran.
    fn let_rest(me: u32) -> Vec<String> {
        let ran = Task::ahead(me);
        let names = ran.iter().map(|t| format!("'{}'", t.name)).collect();
        let mut tired: Vec<(u32, u32)> = ran.iter().map(|t| (t.thread, t.priority)).collect();
        if tired.is_empty() {
            let raised = PLACES.iter().filter(|p| p.raised.load(SeqCst));
            tired = raised
                .map(|p| (p.thread.load(SeqCst), p.priority.load(SeqCst)))
                // For the kernel, 0 is the thread that asks: this one.
                .filter(|&(thread, _)| thread != 0 && thread != u32::MAX)
                .collect();
        }
        // Before anything that may wait: the kernel goes on counting.
        for &(thread, _) in &tired {
            let _ = schedule(thread, libc::SCHED_OTHER, 0);
        }
        let mut rests = rests();
        for &(thread, priority) in &tired {
            let before = rests.iter().find(|r| r.thread == thread);
            let least = before
                .filter(|r| r.since.elapsed() < AGAIN)
                .map_or(REST_LEAST, |r| (r.least * REST_LONGER).min(REST));
            rests.retain(|r| r.thread != thread);
            rests.push(Rest {
                thread,
                priority,
                since: Instant::now(),
                least,
                over: false,
            });
        }
        // In the list of those that rest first, so that none is raised early.
        for place in &PLACES {
            let thread = place.thread.load(SeqCst);
            if tired.iter().any(|&(t, _)| t == thread) {
                place.raised.store(false, SeqCst);
            }
        }
        names
    }

    /// End the rests that are due. A thread that asked is raised with the
    /// others that did; one of a library is raised here.
    fn end_rests() {
        let now = rests().clone();
        for rest in now.iter().filter(|r| r.is_due()) {
            if !PLACES.iter().any(|p| p.thread.load(SeqCst) == rest.thread) {
                let _ = raise(rest.thread, rest.priority);
            }
            for r in rests().iter_mut() {
                r.over |= r.thread == rest.thread && r.since == rest.since;
            }
        }
        rests().retain(|r| !r.over || r.since.elapsed() < AGAIN);
    }

    fn is_resting(thread: u32) -> bool {
        rests().iter().any(|r| r.thread == thread && !r.over)
    }

    /// Raise every thread that asked, and again after a rest.
    fn keep() {
        loop {
            end_rests();
            let mut refused = false;
            for place in &PLACES {
                let thread = place.thread.load(SeqCst);
                if thread == 0
                    || thread == u32::MAX
                    || place.raised.load(SeqCst)
                    || place.asked.load(SeqCst) >= ASKED_MOST
                    || is_resting(thread)
                {
                    continue;
                }
                match raise(thread, place.priority.load(SeqCst)) {
                    Ok(()) => {
                        place.asked.store(0, SeqCst);
                        place.raised.store(true, SeqCst);
                    }
                    Err(_) => {
                        place.asked.fetch_add(1, SeqCst);
                        refused = true;
                    }
                }
            }
            let again = refused.then(|| Instant::now() + ASK_AGAIN);
            while !wanted(again) {
                let rests = rests().iter().any(|r| !r.over);
                if rests || PLACES.iter().any(|p| p.raised.load(SeqCst)) {
                    let _ = warned_in_time();
                    std::thread::park_timeout(if rests { PAUSED } else { LOOK });
                } else if let Some(again) = again {
                    std::thread::park_timeout(again.saturating_duration_since(Instant::now()));
                } else {
                    std::thread::park();
                }
            }
        }
    }

    /// Whether [`keep`] has something to do: a rest that is over, or a thread
    /// to raise. One that was refused is asked for once more when `again` has
    /// come.
    fn wanted(again: Option<Instant>) -> bool {
        let again = again.is_some_and(|again| Instant::now() >= again);
        let now = rests().clone();
        now.iter().any(Rest::is_due)
            || PLACES.iter().any(|p| {
                let (thread, asked) = (p.thread.load(SeqCst), p.asked.load(SeqCst));
                thread != 0
                    && thread != u32::MAX
                    && !p.raised.load(SeqCst)
                    && !now.iter().any(|r| r.thread == thread && !r.over)
                    && (asked == 0 || again && asked < ASKED_MOST)
            })
    }

    /// Set the limit anew when someone else in this process moved it up.
    fn warned_in_time() -> io::Result<()> {
        match limits()?.rlim_cur > RUNS_MOST.as_micros() as libc::rlim_t {
            true => limit(None),
            false => Ok(()),
        }
    }

    /// Run `thread`, one of this process, at a real-time priority.
    fn raise(thread: u32, priority: u32) -> io::Result<()> {
        limit(None)?;
        match schedule(thread, libc::SCHED_RR, priority) {
            Err(e) if e.raw_os_error() == Some(libc::EPERM) => {
                limit(Some(GRANTED_MOST))?;
                ask_realtime_kit(thread, priority)
            }
            done => done,
        }
    }

    /// Have the kernel say when a real-time thread ran [`RUNS_MOST`], and end
    /// the process after `most`. Each time it says so it moves the first of
    /// the two up, so this is set anew before a thread is raised.
    fn limit(most: Option<Duration>) -> io::Result<()> {
        let mut now = limits()?;
        if let Some(most) = most {
            now.rlim_max = now.rlim_max.min(most.as_micros() as libc::rlim_t);
        }
        now.rlim_cur = now.rlim_max.min(RUNS_MOST.as_micros() as libc::rlim_t);
        // SAFETY: the call is given a limit that lives through it.
        match unsafe { libc::setrlimit(libc::RLIMIT_RTTIME, &now) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// When the kernel says that a thread ran too long, and when it ends the
    /// process.
    fn limits() -> io::Result<libc::rlimit> {
        let mut now = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: the call is given a limit that lives through it.
        match unsafe { libc::getrlimit(libc::RLIMIT_RTTIME, &mut now) } {
            0 => Ok(now),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// Set how `thread` is run. What it starts itself is run as ordinary
    /// threads are.
    fn schedule(thread: u32, policy: i32, priority: u32) -> io::Result<()> {
        let param = priority as i32;
        // SAFETY: the kernel reads one `sched_param`, a single int on Linux,
        // that lives through the call. Not through libc's own function, which
        // does nothing in musl.
        let done = unsafe {
            libc::syscall(
                libc::SYS_sched_setscheduler,
                thread as libc::pid_t,
                policy | libc::SCHED_RESET_ON_FORK,
                &param as *const i32,
            )
        };
        match done {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// Ask RealtimeKit over the system's bus, with the program systemd has
    /// for that: one short question at the start needs no bus of our own.
    fn ask_realtime_kit(thread: u32, priority: u32) -> io::Result<()> {
        let kit = "org.freedesktop.RealtimeKit1";
        let asked = Command::new("busctl")
            .args(["--system", "--quiet", "--timeout=5"])
            // Nobody is asked for a password in the middle of playing.
            .arg("--allow-interactive-authorization=no")
            .args(["call", kit, "/org/freedesktop/RealtimeKit1", kit])
            .args(["MakeThreadRealtimeWithPID", "ttu"])
            .args([
                std::process::id().to_string(),
                thread.to_string(),
                priority.to_string(),
            ])
            // The libraries an AppImage brings are not the system's.
            .env_remove("LD_LIBRARY_PATH")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        match asked.success() {
            true => Ok(()),
            false => Err(io::ErrorKind::PermissionDenied.into()),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::Arc;

        fn policy() -> i32 {
            // SAFETY: asks how the calling thread is run.
            unsafe { libc::sched_getscheduler(0) & !libc::SCHED_RESET_ON_FORK }
        }

        fn runs(long: Duration) {
            let began = Instant::now();
            while began.elapsed() < long {
                std::hint::spin_loop();
            }
        }

        fn soon(what: impl Fn() -> bool) -> bool {
            let began = Instant::now();
            while !what() {
                if began.elapsed() > Duration::from_secs(8) {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            true
        }

        /// A thread that runs too long goes on as an ordinary one, and the
        /// process with it. Where this computer grants no priority there is
        /// nothing to test.
        #[test]
        fn a_thread_that_runs_too_long_rests_and_comes_back() {
            start();
            come_first(Carries::Blocks);
            let began = Instant::now();
            while !have_come() && began.elapsed() < Duration::from_secs(2) {
                std::thread::sleep(Duration::from_millis(5));
            }
            if !have_come() {
                return;
            }
            assert_eq!(policy(), libc::SCHED_RR);
            // What PipeWire's library does on opening a card: the kernel would
            // end this process without a word before.
            let theirs = libc::rlimit {
                rlim_cur: GRANTED_MOST.as_micros() as libc::rlim_t,
                rlim_max: GRANTED_MOST.as_micros() as libc::rlim_t,
            };
            // SAFETY: the call is given a limit that lives through it.
            assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_RTTIME, &theirs) }, 0);
            let early = RUNS_MOST.as_micros() as libc::rlim_t;
            assert!(soon(|| limits().unwrap().rlim_cur == early));
            let child = std::thread::spawn(policy).join().unwrap();
            assert_eq!(child, libc::SCHED_OTHER, "what it starts is ordinary");
            // Beside it one thread that pauses, and one of a library, which
            // never asked here and runs too long as well.
            let stop = Arc::new(AtomicBool::new(false));
            let stops = stop.clone();
            let pauses = std::thread::spawn(move || {
                come_first(Carries::Card);
                let mut kept = soon(have_come);
                while !stops.load(SeqCst) {
                    std::thread::sleep(Duration::from_millis(1));
                    kept &= policy() == libc::SCHED_RR;
                }
                kept
            });
            let library = std::thread::spawn(|| {
                // SAFETY: gives the calling thread's number.
                raise(unsafe { libc::gettid() } as u32, 9).unwrap();
                runs(Duration::from_millis(100));
                let rested = policy() == libc::SCHED_OTHER;
                rested && soon(|| policy() == libc::SCHED_RR)
            });
            runs(Duration::from_millis(400));
            assert!(!have_come());
            assert_eq!(policy(), libc::SCHED_OTHER);
            let paused = Instant::now();
            assert!(soon(have_come), "it comes back after a rest");
            assert!(paused.elapsed() < REST / 2, "as soon as it has paused");
            assert_eq!(policy(), libc::SCHED_RR);
            assert!(library.join().unwrap(), "a library's thread comes back");
            stop.store(true, SeqCst);
            assert!(pauses.join().unwrap(), "one that pauses never rests");
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod other {
    use super::Carries;
    use std::cell::Cell;

    thread_local! {
        static COME: Cell<Option<bool>> = const { Cell::new(None) };
    }

    /// Run the calling thread ahead of ordinary ones. The system runs the
    /// threads of a sound card and of a MIDI device so itself.
    pub fn come_first(carries: Carries) {
        if carries != Carries::Blocks || COME.get().is_some() {
            return;
        }
        COME.set(Some(ask()));
    }

    /// Whether the calling thread is ahead of ordinary ones now.
    pub fn have_come() -> bool {
        COME.get() == Some(true)
    }

    /// Nothing to wait for: a thread that asks is answered at once.
    pub fn come_first_within(_: std::time::Duration) {}

    /// Run the calling thread only when no other needs the processor.
    pub fn come_last() {
        #[cfg(target_os = "macos")]
        // SAFETY: a plain call about the calling thread.
        unsafe {
            libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_BACKGROUND, 0);
        }
        #[cfg(windows)]
        windows(-15);
    }

    /// Nobody asks: only Linux ends a process over this.
    pub fn now_at(_: &str) {}

    /// Nothing to start: each thread asks for itself.
    pub fn start() {}

    #[cfg(target_os = "macos")]
    fn ask() -> bool {
        // SAFETY: a plain call about the calling thread.
        let done = unsafe {
            libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INTERACTIVE, 0)
        };
        done == 0
    }

    #[cfg(windows)]
    fn ask() -> bool {
        windows(15)
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    fn ask() -> bool {
        false
    }

    /// Set the calling thread's priority: 15 is "time critical", -15 "idle".
    #[cfg(windows)]
    fn windows(priority: i32) -> bool {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentThread() -> *mut std::ffi::c_void;
            fn SetThreadPriority(thread: *mut std::ffi::c_void, priority: i32) -> i32;
        }
        // SAFETY: the handle stands for the calling thread and is not kept.
        unsafe { SetThreadPriority(GetCurrentThread(), priority) != 0 }
    }
}
