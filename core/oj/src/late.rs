//! What kept the engine from giving a card its sound in time.
//!
//! The thread that makes the sound notes how long everything took, from when
//! it woke until the card had all it takes: for each turn a few looks at the
//! clock, no lock and no memory. When the card ran dry, those numbers are the
//! gap's, and the service writes them down ([`Log`]): afterwards nobody could
//! say any more what it was.

use crate::sound::Stats;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How far apart the lines of the log are at least.
const APART: Duration = Duration::from_secs(10);
/// What a request sets going, it may still disturb so long after it.
const AFTER: Duration = Duration::from_millis(5);
/// A request that took less than this disturbs nothing.
const SHORT: Duration = Duration::from_micros(300);

/// What was made since the thread that makes the sound woke, in seconds.
#[derive(Clone, Copy, Debug, Default)]
pub struct Turn {
    /// What was left when the card had it: below 0 when it had run dry. Of
    /// several turns, the least.
    pub spare: f64,
    /// How late it was woken, and how long it waited for a request to the
    /// engine to end.
    pub woke: f64,
    pub waited: f64,
    /// How long it waited for plugins, and worked itself.
    pub plugins: f64,
    pub own: f64,
    pub turns: u32,
    /// How often it waited for its memory, and was put aside for something
    /// else to run, and how often the memory was on the disk
    /// ([`oj_wire::held_up`]).
    pub held_up: [i64; 3],
}

/// Who kept the card waiting.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum By {
    Woke,
    Waited,
    Made,
    /// The engine was in time: the card asked for more than it takes, or
    /// asked late and then for all of it.
    Card,
}

impl By {
    fn name(self) -> &'static str {
        ["woke", "waited", "made", "card"][self as usize]
    }
}

/// The card ran dry.
#[derive(Clone, Copy, Debug)]
pub struct Gap {
    pub at: Instant,
    pub by: By,
    pub turn: Turn,
    /// How many frames the card asked for then, and how long after the time
    /// before.
    pub asked: u64,
    pub apart: Duration,
}

/// A turn that a card wants, in seconds.
#[derive(Clone, Copy, Debug)]
pub struct Wants {
    /// How long what it has lasts, and since when it has wanted the turn.
    pub lasts: f64,
    pub since: f64,
}

/// What the thread that makes the sound notes.
#[derive(Default)]
pub struct Late {
    /// The longest it was woken late, waited for a request to the engine to
    /// end, and took to make a turn.
    woke: f64,
    waited: f64,
    made: f64,
    /// How often the card ran dry for each ([`By`]).
    dry: [u32; 4],
    now: Turn,
    /// The one that came closest to running the card dry, or ran it dry by
    /// the most.
    closest: Option<Turn>,
    /// The turn that is made: since when, what the card had left, and what
    /// held the thread up before.
    since: Option<(Instant, f64, [i64; 3])>,
    given: Option<Instant>,
    /// The underruns that were looked at, and a gap nobody was told of.
    counted: u64,
    gap: Option<Gap>,
}

impl Late {
    /// The thread is back from waiting for the card, and `waited` for a
    /// request to the engine to end.
    pub fn woken(&mut self, waited: Duration) {
        self.now = Turn::default();
        self.waited(waited);
    }

    /// Between two turns it `waited` for a request to end.
    pub fn waited(&mut self, waited: Duration) {
        let waited = waited.as_secs_f64();
        self.now.waited += waited;
        self.waited = self.waited.max(waited);
    }

    /// A turn is made from now on.
    pub fn begin(&mut self, wants: Wants) {
        if self.now.turns == 0 {
            self.now.woke = (wants.since - self.now.waited).max(0.0);
            self.now.spare = f64::INFINITY;
            self.woke = self.woke.max(self.now.woke);
        }
        self.since = Some((Instant::now(), wants.lasts, oj_wire::held_up()));
    }

    /// It slept `over` longer between two turns than it was to.
    pub fn overslept(&mut self, over: Duration) {
        self.now.woke += over.as_secs_f64();
        self.woke = self.woke.max(over.as_secs_f64());
    }

    /// The card has the turn since `at`, which waited for `plugins`.
    pub fn end(&mut self, plugins: Duration, at: Instant) {
        let Some((since, lasts, before)) = self.since.take() else {
            return;
        };
        let all = at.saturating_duration_since(since).as_secs_f64();
        let plugins = plugins.as_secs_f64();
        let now = &mut self.now;
        now.turns += 1;
        now.plugins += plugins;
        now.own += (all - plugins).max(0.0);
        now.spare = now.spare.min(lasts - all);
        let held_up = oj_wire::held_up();
        for ((now, after), before) in now.held_up.iter_mut().zip(held_up).zip(before) {
            *now += after - before;
        }
        self.made = self.made.max(all);
        if self.closest.is_none_or(|was| now.spare < was.spare) {
            self.closest = Some(*now);
        }
        self.given = Some(Instant::now());
    }

    /// Look whether the card ran dry, as was seen `seen`. The engine has `left`
    /// seconds from when it wants more until then, and it wants more every
    /// `period` seconds.
    pub fn look(&mut self, stats: &Stats, left: f64, period: f64, seen: Instant) {
        let underruns = stats.underruns.load(Ordering::Acquire);
        if underruns <= self.counted {
            self.counted = underruns;
            return;
        }
        self.counted = underruns;
        // The next gap is one of what comes from here on.
        let mut turn = std::mem::take(&mut self.now);
        if turn.turns == 0 {
            // It stopped before a turn was begun.
            let since = self
                .given
                .map_or(Duration::ZERO, |at| seen.saturating_duration_since(at));
            turn.woke = (since.as_secs_f64() - turn.waited - period).max(0.0);
            turn.spare = left - turn.woke - turn.waited;
            self.woke = self.woke.max(turn.woke);
            if self.closest.is_none_or(|was| turn.spare < was.spare) {
                self.closest = Some(turn);
            }
        }
        let took = [turn.woke, turn.waited, turn.plugins + turn.own];
        let by = match took {
            all if left == 0.0 || all.iter().sum::<f64>() < left => By::Card,
            [woke, waited, made] if made >= woke.max(waited) => By::Made,
            [woke, waited, _] if waited > woke => By::Waited,
            _ => By::Woke,
        };
        self.dry[by as usize] += 1;
        let (at, asked, apart) = stats.dropped();
        self.gap.get_or_insert(Gap {
            at,
            by,
            turn,
            asked,
            apart,
        });
    }

    /// The card was opened, or is another latency ahead: its `underruns` so
    /// far say nothing of how it plays now, and neither does the rest.
    pub fn begin_anew(&mut self, underruns: u64) {
        *self = Late {
            counted: underruns,
            ..Late::default()
        };
    }

    pub fn take_gap(&mut self) -> Option<Gap> {
        self.gap.take()
    }

    /// What the `audio` line says of it: fields after a space.
    pub fn says(&self) -> String {
        let ms = |seconds: f64| seconds * 1000.0;
        let [woke, waited, made, card] = self.dry;
        let closest = self.closest.unwrap_or_default();
        let [memory, aside, disk] = closest.held_up;
        format!(
            " woke_ms={:.2} waited_ms={:.2} made_ms={:.2} \
             late_by=woke:{woke},waited:{waited},made:{made},card:{card} \
             closest=spare:{:.2},woke:{:.2},plugins:{:.2},own:{:.2},memory:{memory},aside:{aside},disk:{disk}",
            ms(self.woke),
            ms(self.waited),
            ms(self.made),
            ms(closest.spare),
            ms(closest.woke),
            ms(closest.plugins),
            ms(closest.own),
        )
    }
}

/// The request that the engine answered last, of those that took a while.
#[derive(Default)]
pub struct Request {
    what: String,
    from: Option<Instant>,
    last: Option<(String, Instant, Instant)>,
}

impl Request {
    /// The engine is at `what` from now on.
    pub fn begin(&mut self, what: &str) {
        self.what.clear();
        self.what.push_str(what);
        self.from = Some(Instant::now());
    }

    pub fn end(&mut self) {
        let Some(from) = self.from.take() else { return };
        let took = from.elapsed();
        // Several are answered before a gap is looked at: the longest counts.
        let longer = (self.last.as_ref())
            .is_some_and(|(_, from, to)| to.elapsed() < AFTER && *to - *from > took);
        if took >= SHORT && !longer {
            self.last = Some((std::mem::take(&mut self.what), from, Instant::now()));
        }
    }

    /// The one that was answered at `at`, and how long it took.
    fn at(&self, at: Instant) -> Option<(&str, Duration)> {
        let (what, from, to) = self.last.as_ref()?;
        (*from <= at && at <= *to + AFTER).then(|| (what.as_str(), *to - *from))
    }
}

/// Writes gaps down, one line for those close together.
#[derive(Default)]
pub struct Log {
    /// A gap that is not written yet, and what was going on in the engine.
    gap: Option<(Gap, String)>,
    written: Option<Instant>,
    /// Whether the job that ran then was not written yet.
    job: bool,
    /// The underruns and the frames of silence written so far.
    said: [u64; 2],
}

impl Log {
    /// There was a gap. The first of those that share a line is in it.
    pub fn gap(&mut self, gap: Gap, request: &Request) {
        let request = request.at(gap.at).map_or(String::new(), |(what, took)| {
            let ms = took.as_secs_f64() * 1000.0;
            format!(" request={what:?} request_ms={ms:.1}")
        });
        self.gap.get_or_insert((gap, request));
    }

    /// Whether there is one to write now.
    pub fn is_due(&self) -> bool {
        self.gap.is_some() && self.written.is_none_or(|at| at.elapsed() >= APART)
    }

    /// Whether the job that ran at a gap is to be written: once for a line.
    pub fn takes_job(&mut self) -> bool {
        std::mem::take(&mut self.job)
    }

    /// The line for it, with the underruns and the frames of silence so far
    /// at `rate`.
    pub fn line(&mut self, counts: [u64; 2], rate: u32) -> Option<String> {
        // One that came as the line before was written is in that.
        let (gap, request) = self.gap.take().filter(|_| counts[0] != self.said[0])?;
        (self.written, self.job) = (Some(Instant::now()), true);
        let [underruns, silent] = [0, 1].map(|n| match counts[n] >= self.said[n] {
            true => counts[n] - self.said[n],
            // Another card counts anew.
            false => counts[n],
        });
        self.said = counts;
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let at = now.unwrap_or_default().saturating_sub(gap.at.elapsed());
        let ms = |seconds: f64| seconds * 1000.0;
        let turn = gap.turn;
        let [memory, aside, disk] = turn.held_up;
        Some(format!(
            "gap at={} silent_ms={:.1} underruns={underruns} by={} woke_ms={:.2} waited_ms={:.2} \
             plugins_ms={:.2} own_ms={:.2} turns={} memory={memory} aside={aside} disk={disk} asked={} \
             asked_after_ms={:.2}{request}",
            at.as_millis(),
            ms(silent as f64 / f64::from(rate)),
            gap.by.name(),
            ms(turn.woke),
            ms(turn.waited),
            ms(turn.plugins),
            ms(turn.own),
            turn.turns,
            gap.asked,
            ms(gap.apart.as_secs_f64()),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound::{ring_of, Format};
    use std::sync::Arc;

    const fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    /// One turn for a card that is 20 ms ahead and runs dry meanwhile: the
    /// thread was woken after `woke`, waited for a request, and took `makes`,
    /// `plugins` of it for plugins.
    fn gap(woke: Duration, waited: Duration, makes: Duration, plugins: Duration) -> Gap {
        let stats = Arc::new(Stats::default());
        let (_ring, mut feed) = ring_of(Format::new(48_000, 1, 20.0), 64, &stats);
        let mut late = Late::default();
        late.woken(waited);
        late.begin(Wants {
            lasts: 0.0,
            since: (woke + waited).as_secs_f64(),
        });
        std::thread::sleep(makes);
        feed.fill(&mut [0.0f32; 48], |s| s);
        late.end(plugins, Instant::now());
        late.look(&stats, 0.020, 0.001, Instant::now());
        let gap = late.take_gap().expect("the card ran dry");
        assert!(late.take_gap().is_none(), "said once");
        late.look(&stats, 0.020, 0.001, Instant::now());
        assert!(late.take_gap().is_none(), "looked at once");
        gap
    }

    #[test]
    fn a_gap_is_put_down_to_what_took_longest() {
        let none = Duration::ZERO;
        assert_eq!(gap(ms(30), ms(1), none, none).by, By::Woke);
        assert_eq!(gap(ms(1), ms(30), none, none).by, By::Waited);
        let made = gap(ms(1), ms(1), ms(30), ms(25));
        assert_eq!(made.by, By::Made);
        assert!(made.turn.plugins == 0.025 && made.turn.own >= 0.005);
        assert!(made.turn.spare <= -0.030, "{made:?}");
        // The engine was quick: the card asked for more than it said.
        let card = gap(ms(1), ms(1), none, none);
        assert_eq!((card.by, card.asked), (By::Card, 48));
    }

    #[test]
    fn a_card_that_stops_before_a_turn_is_begun_was_waited_for_or_slept_through() {
        let stats = Arc::new(Stats::default());
        let (_ring, mut feed) = ring_of(Format::new(48_000, 1, 2.0), 64, &stats);
        let mut late = Late::default();
        late.woken(Duration::ZERO);
        let wants = Wants {
            lasts: 0.002,
            since: 0.0,
        };
        late.begin(wants);
        late.end(Duration::ZERO, Instant::now());
        std::thread::sleep(ms(10));
        feed.fill(&mut [0.0f32; 32], |s| s);
        late.woken(Duration::ZERO);
        late.look(&stats, 0.002, 0.001, Instant::now());
        let gap = late.take_gap().unwrap();
        assert!(gap.by == By::Woke && gap.turn.woke >= 0.009, "{gap:?}");
        // What was asked for is no lateness.
        feed.fill(&mut [0.0f32; 32], |s| s);
        late.begin_anew(stats.underruns.load(Ordering::Relaxed));
        late.look(&stats, 0.002, 0.001, Instant::now());
        assert!(late.take_gap().is_none());
    }

    #[test]
    fn gaps_close_together_share_a_line_that_names_the_request() {
        let mut request = Request::default();
        request.begin("node add");
        std::thread::sleep(ms(2));
        let first = gap(ms(1), ms(30), Duration::ZERO, Duration::ZERO);
        request.end();
        // One that took no time does not take its place.
        request.begin("audio");
        request.end();
        let mut log = Log::default();
        log.gap(first, &request);
        assert!(log.is_due());
        let line = log.line([3, 480], 48_000).unwrap();
        assert!(line.starts_with("gap at=1"), "{line}");
        assert!(line.contains(" silent_ms=10.0 underruns=3 by=waited "));
        assert!(line.contains(" request=\"node add\" request_ms="), "{line}");
        std::thread::sleep(ms(10));
        for _ in 0..2 {
            let next = gap(ms(30), Duration::ZERO, Duration::ZERO, Duration::ZERO);
            log.gap(next, &request);
        }
        assert!(!log.is_due(), "soon after the last");
        let line = log.line([5, 576], 48_000).unwrap();
        assert!(line.contains(" silent_ms=2.0 underruns=2 by=woke "));
        assert!(!line.contains("request="), "{line}");
        assert_eq!(log.line([5, 576], 48_000), None);
    }
}
