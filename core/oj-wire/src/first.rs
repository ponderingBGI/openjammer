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
//!
//! A plugin host is confined and can ask nobody. Its thread says in the region
//! it shares with the engine that it wants to come first ([`Guest`]), and the
//! engine asks for it ([`bring_first`]). When it ran too long it steps down by
//! itself, in the signal the kernel sends to that very thread.

#[cfg(target_os = "linux")]
pub use linux::{
    bring_first, come_first, come_first_within, come_last, have_come, now_at, start, Guest,
};
#[cfg(not(target_os = "linux"))]
pub use other::{
    bring_first, come_first, come_first_within, come_last, have_come, now_at, start, Guest,
};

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
    /// least, when it did so again and again.
    const REST: Duration = Duration::from_secs(5);
    /// How long it does where it ran too long only once, and how many times
    /// longer each time it does so again within [`AGAIN`].
    const REST_LEAST: Duration = Duration::from_millis(20);
    const REST_LONGER: u32 = 4;
    const AGAIN: Duration = Duration::from_secs(10);
    /// How often to look whether a thread that rests has paused.
    const PAUSED: Duration = Duration::from_millis(5);
    /// How long a thread that is back from a rest has to pause once, how often
    /// that is tried, and when the kernel speaks up meanwhile: it still counts
    /// from before the rest.
    const TRIED: Duration = Duration::from_millis(20);
    const TRIED_MOST: u32 = 3;
    const TRIED_WARNS: Duration = Duration::from_millis(150);
    /// How long to look who runs without a pause.
    const WATCHED: Duration = Duration::from_millis(1);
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
        /// The plugin host it is a thread of, or 0 for this process.
        process: AtomicU32,
        priority: AtomicU32,
        raised: AtomicBool,
        /// How often it was asked for in vain, or, for a [`Guest`], how often
        /// it ran too long and has not paused ahead of others since.
        asked: AtomicU32,
    }

    static PLACES: [Place; 64] = [const {
        Place {
            thread: AtomicU32::new(0),
            process: AtomicU32::new(0),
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
    /// kernel counts from a thread's last pause, and forgets the count only
    /// when the thread wakes up at a real-time priority. So it is raised once
    /// it pauses again, and let rest again unless it does so soon after
    /// ([`come_back`]): a count that went on from rest to rest would end the
    /// process.
    #[derive(Clone)]
    struct Rest {
        thread: u32,
        priority: u32,
        since: Instant,
        /// How often it had paused by then.
        pauses: u64,
        least: Duration,
        tried: u32,
        over: bool,
    }

    impl Rest {
        fn is_due(&self) -> bool {
            !self.over
                && self.tried < TRIED_MOST
                && self.since.elapsed() >= self.least
                && pauses(self.thread) != Some(self.pauses)
        }
    }

    fn rests() -> MutexGuard<'static, Vec<Rest>> {
        RESTS.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the kernel says of a thread of this process.
    struct Task {
        thread: u32,
        name: String,
        /// The real-time priority it was given, or 0.
        priority: u32,
        /// Whether it runs at one, given or lent by a thread that waits for it.
        ahead: bool,
        sleeps: bool,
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
                ahead: fields.get(15)?.starts_with('-'),
                sleeps: matches!(*fields.first()?, "S" | "D"),
            })
        }

        /// The threads that run at a real-time priority without a pause right
        /// now: PipeWire's own may be among them.
        fn running() -> Vec<Task> {
            let all = std::fs::read_dir("/proc/self/task").into_iter().flatten();
            let ahead: Vec<_> = all
                .filter_map(|t| t.ok()?.file_name().to_str()?.parse().ok())
                .filter_map(Task::of)
                .filter(|t| t.ahead)
                .map(|t| (ran(t.thread), t))
                .collect();
            let began = Instant::now();
            std::thread::sleep(WATCHED);
            let most = began.elapsed() * 3 / 4;
            let ran = |(before, t): (Option<Duration>, Task)| {
                (ran(t.thread)?.checked_sub(before?)? >= most).then_some(t)
            };
            ahead.into_iter().filter_map(ran).collect()
        }
    }

    /// How long a thread of this process ran in all.
    fn ran(thread: u32) -> Option<Duration> {
        // What `pthread_getcpuclockid` gives: 4 is one thread, 2 what the
        // scheduler counted, up to now.
        let clock = (!(thread as libc::clockid_t) << 3) | 6;
        let mut time = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: the call is given a time that lives through it.
        match unsafe { libc::clock_gettime(clock, &mut time) } {
            0 => Some(Duration::new(time.tv_sec as u64, time.tv_nsec as u32)),
            _ => None,
        }
    }

    /// How often a thread of this process went to sleep by itself.
    fn pauses(thread: u32) -> Option<u64> {
        let status = std::fs::read_to_string(format!("/proc/self/task/{thread}/status")).ok()?;
        let line = status
            .lines()
            .find_map(|l| l.strip_prefix("voluntary_ctxt_switches:"));
        line?.trim().parse().ok()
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

    /// A free place, for a thread of `process`. It counts once its `thread` is
    /// stored.
    fn take_place(process: u32, carries: Carries) -> Option<&'static Place> {
        // This process's own threads always find one.
        let places = if process == 0 {
            &PLACES[..]
        } else {
            &PLACES[32..]
        };
        let place = places.iter().find(|p| {
            p.thread
                .compare_exchange(0, u32::MAX, SeqCst, SeqCst)
                .is_ok()
        })?;
        place.process.store(process, SeqCst);
        place.raised.store(false, SeqCst);
        place.asked.store(0, SeqCst);
        place.priority.store(carries as u32, SeqCst);
        Some(place)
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
            let Some(place) = take_place(0, carries) else {
                return;
            };
            held.0.set(Some(place));
            let raised =
                warn_at(RUNS_MOST).is_ok() && schedule(me, libc::SCHED_RR, carries as u32).is_ok();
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
            let _ = raise(me, WATCH, RUNS_MOST);
            // When the kernel spoke up and nobody ran that long any more.
            let mut nobody: Option<Instant> = None;
            for _ in signals.forever() {
                // Again at once: somebody does, only not all the time.
                let ran = let_rest(nobody.is_some_and(|at| at.elapsed() < RUNS_MOST));
                nobody = ran.is_empty().then(Instant::now);
                // The kernel moved it up by a second when it said so.
                let _ = warn_at(RUNS_MOST);
                if let Some(keeper) = KEEPER.get() {
                    keeper.unpark();
                }
                let at = AT.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let at = match at.is_empty() {
                    true => "nothing that was asked of it".to_string(),
                    false => format!("'{at}'"),
                };
                let (ran, then) = match ran.is_empty() {
                    true => (
                        "a thread that sound waits for".to_string(),
                        "it has paused since",
                    ),
                    false => (
                        ran.join(" and "),
                        "it goes on at ordinary priority until it has paused",
                    ),
                };
                // Whoever reads it may be gone.
                let _ = writeln!(
                    io::stderr(),
                    "{ran} ran {} ms without a pause, while the engine was at {at}: {then}",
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

    /// Let the thread that ran too long go on at ordinary priority. Where its
    /// priority was lent by threads that wait for it, those do, and where it is
    /// not clear which it is (`all`), all that asked. Gives the names of those
    /// that ran.
    fn let_rest(all: bool) -> Vec<String> {
        let ran = Task::running();
        let mut tired: Vec<(u32, u32)> = (ran.iter().filter(|t| t.priority > 0))
            .map(|t| (t.thread, t.priority))
            .collect();
        if ran.iter().any(|t| t.priority == 0) || all && ran.is_empty() {
            let raised = PLACES.iter().filter(|p| p.raised.load(SeqCst));
            tired.extend(raised.map(|p| (p.thread.load(SeqCst), p.priority.load(SeqCst))));
            // For the kernel, 0 is the thread that asks: this one.
            tired.retain(|&(thread, _)| thread != 0 && thread != u32::MAX);
        }
        tired.sort_unstable();
        tired.dedup_by_key(|t| t.0);
        // Before anything that may wait: the kernel goes on counting.
        for &(thread, _) in &tired {
            let _ = schedule(thread, libc::SCHED_OTHER, 0);
        }
        for &(thread, priority) in &tired {
            let pauses = pauses(thread).unwrap_or_default();
            let mut rests = rests();
            let before = rests.iter().find(|r| r.thread == thread);
            let before = before.filter(|r| !r.over || r.since.elapsed() < AGAIN);
            let least = before.map_or(REST_LEAST, |r| (r.least * REST_LONGER).min(REST));
            let tried = before.filter(|r| !r.over).map_or(0, |r| r.tried + 1);
            rests.retain(|r| r.thread != thread);
            rests.push(Rest {
                thread,
                priority,
                since: Instant::now(),
                pauses,
                least,
                tried,
                over: false,
            });
        }
        // Once they are in the list, so that none is raised early.
        for place in &PLACES {
            if is_resting(place.thread.load(SeqCst)) {
                place.raised.store(false, SeqCst);
            }
        }
        ran.into_iter().map(|t| format!("'{}'", t.name)).collect()
    }

    /// End the rests that are due. An error is RealtimeKit's refusal.
    fn end_rests() -> io::Result<()> {
        let now = rests().clone();
        for rest in now.iter().filter(|r| r.is_due()) {
            let back = match pauses(rest.thread) {
                Some(_) => come_back(rest),
                // It ended.
                None => Ok(true),
            };
            let paused = matches!(back, Ok(true));
            let mut rests = rests();
            // Not if it was let rest anew meanwhile.
            let same = |r: &&mut Rest| r.thread == rest.thread && r.since == rest.since;
            if let Some(r) = rests.iter_mut().find(same) {
                r.over = paused;
                if let Ok(false) = back {
                    r.tried += 1;
                    r.least = (r.least * REST_LONGER).min(REST);
                    r.since = Instant::now();
                }
            } else if paused {
                let _ = schedule(rest.thread, libc::SCHED_OTHER, 0);
                continue;
            }
            for place in &PLACES {
                if paused && place.thread.load(SeqCst) == rest.thread {
                    place.raised.store(true, SeqCst);
                }
            }
            back?;
        }
        rests().retain(|r| match r.over {
            true => r.since.elapsed() < AGAIN,
            false => r.tried < TRIED_MOST || pauses(r.thread).is_some(),
        });
        Ok(())
    }

    /// Raise a thread that rested, and see whether it pauses: then the kernel
    /// has forgotten how long it ran before. If not it goes on resting.
    fn come_back(rest: &Rest) -> io::Result<bool> {
        let done = raise(rest.thread, rest.priority, TRIED_WARNS);
        let before = pauses(rest.thread);
        let began = Instant::now();
        let mut paused = false;
        while done.is_ok() && !paused && began.elapsed() < TRIED {
            std::thread::sleep(WATCHED);
            // One that sleeps already, such as that of a knob nobody turns,
            // wakes up at this priority.
            paused =
                pauses(rest.thread) != before || Task::of(rest.thread).is_none_or(|t| t.sleeps);
        }
        if !paused {
            let _ = schedule(rest.thread, libc::SCHED_OTHER, 0);
        }
        let _ = warn_at(RUNS_MOST);
        match done {
            // It ended meanwhile, which is no refusal.
            Err(_) if pauses(rest.thread).is_none() => Ok(true),
            done => done.map(|()| paused),
        }
    }

    fn is_resting(thread: u32) -> bool {
        rests().iter().any(|r| r.thread == thread && !r.over)
    }

    /// Raise every thread that asked, and again after a rest.
    fn keep() {
        // When RealtimeKit may be asked again, after it refused.
        let mut again: Option<Instant> = None;
        loop {
            again = again.filter(|&again| Instant::now() < again);
            if again.is_none() && end_rests().is_err() {
                again = Some(Instant::now() + ASK_AGAIN);
            }
            let mut refused = false;
            for place in PLACES.iter().filter(|_| again.is_none()) {
                let thread = place.thread.load(SeqCst);
                if thread == 0
                    || thread == u32::MAX
                    || place.process.load(SeqCst) != 0
                    || place.raised.load(SeqCst)
                    || place.asked.load(SeqCst) >= ASKED_MOST
                    || is_resting(thread)
                {
                    continue;
                }
                match raise(thread, place.priority.load(SeqCst), RUNS_MOST) {
                    Ok(()) => {
                        place.asked.store(0, SeqCst);
                        place.raised.store(true, SeqCst);
                        // Let rest just now, before it was said to be raised,
                        // or ended, and another has its place.
                        if is_resting(thread) || place.thread.load(SeqCst) != thread {
                            place.raised.store(false, SeqCst);
                        }
                    }
                    // It ended meanwhile. Counted, for its place is given back
                    // a moment later.
                    Err(_) if pauses(thread).is_none() => {
                        place.asked.fetch_add(1, SeqCst);
                    }
                    Err(_) => {
                        place.asked.fetch_add(1, SeqCst);
                        refused = true;
                    }
                }
            }
            if refused {
                again = Some(Instant::now() + ASK_AGAIN);
            }
            // The threads of plugin hosts after this process's own, as
            // RealtimeKit takes only so many requests. Each is asked for once:
            // the engine asks again ([`bring_first`]), so that a refusal here
            // holds up none of its own.
            for place in PLACES.iter().filter(|_| again.is_none()) {
                let (process, thread) = (place.process.load(SeqCst), place.thread.load(SeqCst));
                if process != 0 && thread != 0 && thread != u32::MAX {
                    let _ = raise_theirs(process, thread, place.priority.load(SeqCst));
                    place.thread.store(0, SeqCst);
                }
            }
            while !wanted(again) {
                let rests =
                    again.is_none() && rests().iter().any(|r| !r.over && r.tried < TRIED_MOST);
                let raised = PLACES.iter().any(|p| p.raised.load(SeqCst));
                let _ = warned_within(RUNS_MOST);
                match again {
                    _ if rests => std::thread::park_timeout(PAUSED),
                    _ if raised => std::thread::park_timeout(LOOK),
                    // Once that time is over there may be nothing to ask for any
                    // more: a wait of no length would come round without end.
                    Some(again) if Instant::now() < again => {
                        std::thread::park_timeout(again.saturating_duration_since(Instant::now()))
                    }
                    _ => std::thread::park(),
                }
            }
        }
    }

    /// Whether [`keep`] has something to do: a rest that is over, or a thread
    /// to raise. Nothing before `again`, when RealtimeKit refused.
    fn wanted(again: Option<Instant>) -> bool {
        if again.is_some_and(|again| Instant::now() < again) {
            return false;
        }
        let now = rests().clone();
        now.iter().any(Rest::is_due)
            || PLACES.iter().any(|p| {
                let thread = p.thread.load(SeqCst);
                thread != 0
                    && thread != u32::MAX
                    && !p.raised.load(SeqCst)
                    && !now.iter().any(|r| r.thread == thread && !r.over)
                    && p.asked.load(SeqCst) < ASKED_MOST
            })
    }

    /// Set the limit anew when someone else in this process moved it up.
    fn warned_within(most: Duration) -> io::Result<()> {
        match limits()?.rlim_cur > most.as_micros() as libc::rlim_t {
            true => warn_at(most),
            false => Ok(()),
        }
    }

    /// Run `thread`, one of this process, at a real-time priority.
    fn raise(thread: u32, priority: u32, warns: Duration) -> io::Result<()> {
        limit(None, warns)?;
        match schedule(thread, libc::SCHED_RR, priority) {
            Err(e) if e.raw_os_error() == Some(libc::EPERM) => {
                limit(Some(GRANTED_MOST), warns)?;
                ask_realtime_kit(std::process::id(), thread, priority)
            }
            done => done,
        }
    }

    /// Run `thread` of the plugin host `process` at a real-time priority. The
    /// number comes from the host, where a plugin may have written it: it is
    /// taken only for a thread of that host.
    fn raise_theirs(process: u32, thread: u32, priority: u32) -> io::Result<()> {
        std::fs::metadata(format!("/proc/{process}/task/{thread}"))?;
        match schedule(thread, libc::SCHED_RR, priority) {
            Err(e) if e.raw_os_error() == Some(libc::EPERM) => {
                ask_realtime_kit(process, thread, priority)
            }
            done => done,
        }
    }

    /// Have `thread` of the plugin host `process`, which this one started, run
    /// ahead of ordinary ones soon: it said in its region that it wants to
    /// ([`Guest::wants`]). Takes no lock, so a thread that carries sound may
    /// call it. Gives false where it is not asked for now, as before [`start`].
    pub fn bring_first(process: u32, thread: u32, carries: Carries) -> bool {
        let Some(keeper) = KEEPER.get() else {
            return false;
        };
        // Not while it still waits to be asked for.
        let waits =
            |p: &Place| p.thread.load(SeqCst) == thread && p.process.load(SeqCst) == process;
        if process == 0 || thread == 0 || thread == u32::MAX || PLACES.iter().any(waits) {
            return false;
        }
        let Some(place) = take_place(process, carries) else {
            return false;
        };
        place.thread.store(thread, SeqCst);
        keeper.unpark();
        true
    }

    /// A thread of a plugin host that another process waits for, and that this
    /// process cannot raise itself. It never leaves the thread it was made on.
    pub struct Guest {
        /// None where the kernel's word would not be heard, which would end
        /// the process: then the thread stays an ordinary one.
        place: Option<&'static Place>,
        me: u32,
        /// How often it had paused when it was last seen to come first after a
        /// rest.
        paused: Option<i64>,
        _here: std::marker::PhantomData<*const ()>,
    }

    impl Guest {
        /// The calling thread, which carries this.
        pub fn new(carries: Carries) -> Guest {
            static HEARS: OnceLock<bool> = OnceLock::new();
            // SAFETY: `step_down` makes system calls and uses atomics, both
            // allowed in a signal.
            let hears = || unsafe { signal_hook::low_level::register(SIGXCPU, step_down) }.is_ok();
            // RealtimeKit looks for this limit in the process it helps.
            let ready = *HEARS.get_or_init(hears) && limit(Some(GRANTED_MOST), RUNS_MOST).is_ok();
            // SAFETY: takes nothing and gives the calling thread's number.
            let me = unsafe { libc::gettid() } as u32;
            let place = ready.then(|| take_place(0, carries)).flatten();
            if let Some(place) = place {
                HELD.with(|held| held.0.set(Some(place)));
                place.thread.store(me, SeqCst);
            }
            Guest {
                place,
                me,
                paused: None,
                _here: std::marker::PhantomData,
            }
        }

        /// Asked before each pause: this thread's number when it wants to be
        /// brought first, 0 when it is or shall stay an ordinary one.
        pub fn wants(&mut self) -> u32 {
            let Some(place) = self.place else { return 0 };
            let first = comes_first();
            let mut rests = place.asked.load(SeqCst);
            if rests > 0 && first {
                // Once it woke up ahead of others the kernel has forgotten how
                // long it ran before the rest.
                let now = own_pauses();
                if self.paused.is_some_and(|before| before != now) {
                    place.asked.store(0, SeqCst);
                    rests = 0;
                }
                self.paused = Some(now);
            } else {
                self.paused = None;
            }
            place.raised.store(first, SeqCst);
            // A library of the plugin may have moved the limit up. While the
            // kernel still counts from before a rest it speaks up later.
            let counts = PLACES.iter().any(|p| p.asked.load(SeqCst) > 0);
            let _ = warned_within(if counts { TRIED_WARNS } else { RUNS_MOST });
            match first || rests >= TRIED_MOST {
                true => 0,
                false => self.me,
            }
        }
    }

    /// What a plugin host does when the kernel says that a thread of it ran too
    /// long. The kernel says so to that thread, so this runs on it at once,
    /// however busy the computer is.
    fn step_down() {
        // SAFETY: takes nothing and gives the calling thread's number.
        let me = unsafe { libc::gettid() } as u32;
        // One that only had its priority lent gives it back when those that
        // wait for it have none.
        let lent = !comes_first();
        if !lent {
            let _ = schedule(me, libc::SCHED_OTHER, 0);
        }
        for place in &PLACES {
            let thread = place.thread.load(SeqCst);
            if thread == me || lent && place.raised.load(SeqCst) {
                let _ = schedule(thread, libc::SCHED_OTHER, 0);
                place.raised.store(false, SeqCst);
                place.asked.fetch_add(1, SeqCst);
            }
        }
        // The kernel moved it up by a second when it said so.
        let _ = warn_at(TRIED_WARNS);
    }

    /// Whether the calling thread was given a real-time priority.
    fn comes_first() -> bool {
        // SAFETY: asks how the calling thread is run. Not through libc's own
        // function, as in `schedule`.
        let policy = unsafe { libc::syscall(libc::SYS_sched_getscheduler, 0) };
        policy as i32 & !libc::SCHED_RESET_ON_FORK == libc::SCHED_RR
    }

    /// How often the calling thread went to sleep by itself.
    fn own_pauses() -> i64 {
        // SAFETY: all zero is a value of this plain struct, which lives
        // through the call that fills it.
        unsafe {
            let mut used: libc::rusage = std::mem::zeroed();
            libc::getrusage(libc::RUSAGE_THREAD, &mut used);
            used.ru_nvcsw as i64
        }
    }

    /// Have the kernel say when a real-time thread ran [`RUNS_MOST`], and end
    /// the process after `most`. Each time it says so it moves the first of
    /// the two up, so this is set anew before a thread is raised.
    fn limit(most: Option<Duration>, warns: Duration) -> io::Result<()> {
        if let Some(most) = most {
            let mut now = limits()?;
            now.rlim_max = now.rlim_max.min(most.as_micros() as libc::rlim_t);
            now.rlim_cur = now.rlim_cur.min(now.rlim_max);
            set(&now)?;
        }
        warn_at(warns)
    }

    /// Have the kernel say so after `most`.
    fn warn_at(most: Duration) -> io::Result<()> {
        let mut now = limits()?;
        now.rlim_cur = now.rlim_max.min(most.as_micros() as libc::rlim_t);
        set(&now)
    }

    fn set(limits: &libc::rlimit) -> io::Result<()> {
        // SAFETY: the call is given a limit that lives through it.
        match unsafe { libc::setrlimit(libc::RLIMIT_RTTIME, limits) } {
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
    fn ask_realtime_kit(process: u32, thread: u32, priority: u32) -> io::Result<()> {
        let kit = "org.freedesktop.RealtimeKit1";
        let asked = Command::new("busctl")
            .args(["--system", "--quiet", "--timeout=5"])
            // Nobody is asked for a password in the middle of playing.
            .arg("--allow-interactive-authorization=no")
            .args(["call", kit, "/org/freedesktop/RealtimeKit1", kit])
            .args(["MakeThreadRealtimeWithPID", "ttu"])
            .args([
                process.to_string(),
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
                raise(unsafe { libc::gettid() } as u32, 9, RUNS_MOST).unwrap();
                runs(Duration::from_millis(100));
                let rested = policy() == libc::SCHED_OTHER;
                rested && soon(|| policy() == libc::SCHED_RR)
            });
            // One that nobody needs for a while, let rest with the others,
            // comes back though it does nothing.
            let idle = std::thread::spawn(|| {
                come_first(Carries::Keys);
                assert!(soon(have_come));
                // SAFETY: gives the calling thread's number.
                let me = unsafe { libc::gettid() } as u32;
                schedule(me, libc::SCHED_OTHER, 0).unwrap();
                HELD.with(|h| h.0.get().unwrap().raised.store(false, SeqCst));
                rests().push(Rest {
                    thread: me,
                    priority: Carries::Keys as u32,
                    since: Instant::now(),
                    pauses: 0,
                    least: REST_LEAST,
                    tried: TRIED_MOST - 1,
                    over: false,
                });
                std::thread::sleep(Duration::from_millis(600));
                have_come()
            });
            // And one that pauses for a moment only, again and again: what the
            // kernel counts must not go on from one rest to the next.
            let hardly = std::thread::spawn(|| {
                come_first(Carries::Blocks);
                for _ in 0..30 {
                    runs(Duration::from_millis(70));
                    std::thread::sleep(Duration::from_micros(100));
                }
            });
            runs(Duration::from_millis(400));
            assert!(!have_come());
            assert_eq!(policy(), libc::SCHED_OTHER);
            let paused = Instant::now();
            assert!(soon(have_come), "it comes back after a rest");
            assert!(paused.elapsed() < REST / 2, "as soon as it has paused");
            assert_eq!(policy(), libc::SCHED_RR);
            assert!(library.join().unwrap(), "a library's thread comes back");
            assert!(idle.join().unwrap(), "one that sleeps comes back");
            hardly.join().unwrap();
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

    /// Nobody to ask for: a plugin host raises its own threads.
    pub fn bring_first(_: u32, _: u32, _: Carries) -> bool {
        false
    }

    /// A thread of a plugin host that another process waits for. It asks for
    /// itself.
    pub struct Guest;

    impl Guest {
        /// The calling thread, which carries this.
        pub fn new(carries: Carries) -> Guest {
            come_first(carries);
            Guest
        }

        /// Nothing the engine could do for it.
        pub fn wants(&mut self) -> u32 {
            0
        }
    }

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
        unsafe extern "system" {
            fn GetCurrentThread() -> *mut std::ffi::c_void;
            fn SetThreadPriority(thread: *mut std::ffi::c_void, priority: i32) -> i32;
        }
        // SAFETY: the handle stands for the calling thread and is not kept.
        unsafe { SetThreadPriority(GetCurrentThread(), priority) != 0 }
    }
}
