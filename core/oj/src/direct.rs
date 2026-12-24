//! A sound card opened directly, with no sound server in between, and played
//! by the thread that makes the sound: the shortest way from what the card
//! takes to what it plays.
//!
//! Any other device asks for sound on a thread of its own, and between that
//! and the engine lies a ring, one for what is played and one for what is
//! heard. Here there is neither. The card's own buffer holds a few turns of
//! 32 or 64 frames, and once a turn the engine wakes, takes what the card
//! heard, makes the patch for just that many frames and gives them back
//! before the rest has played. What goes in comes out one buffer later, and
//! every turn the same, since both sides start together and run on the one
//! clock of the card.
//!
//! When the engine is late the card stops. It is started again with a full
//! buffer of what covers the gap ([`Feed`]), so the delay never grows.

use crate::input::Block;
use crate::sound::{name_of_pair, Bell, ByHand, Feed, Format, Sink};
use crate::BLOCK;
use std::time::{Duration, Instant};

/// How often the card may be started again without one turn in between
/// before it counts as gone.
const TRIES: u32 = 100;

/// What went wrong at the card.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Fault {
    /// The engine was late, and the card stopped.
    Late,
    /// It does not play any more.
    Gone(String),
}

/// How a card is opened.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Plan {
    pub rate: u32,
    pub channels: usize,
    /// The channels that are heard, when any are.
    pub hears: Option<usize>,
    /// The frames the card counts by, and those made each turn.
    pub period: usize,
    pub turn: usize,
    /// The frames its buffer is filled to, and those it can hold at least.
    pub ahead: usize,
    pub buffer: usize,
}

/// Both sides of an open card.
pub(crate) trait Lines: Send {
    /// How many frames it takes now, up to [`Plan::ahead`] in all.
    fn room(&mut self) -> Result<usize, Fault>;
    /// How many frames it heard that were not read yet.
    fn waiting(&mut self) -> Result<usize, Fault>;
    fn write(&mut self, frames: &[i32]) -> Result<(), Fault>;
    fn read(&mut self, frames: &mut [i32]) -> Result<(), Fault>;
    /// Start both sides from the beginning, with `frames` to play first.
    fn start(&mut self, frames: &[i32]) -> Result<(), Fault>;
    /// Its buffer is filled to `ahead` frames from now on.
    fn hold(&mut self, ahead: usize) -> Result<(), Fault>;
    fn bell(&self) -> Bell;
    /// For how long from now what it hears is not to be listened to.
    fn settles(&self) -> Duration {
        Duration::ZERO
    }
}

/// Silence a card plays before it is stopped, in seconds. A MOTU M4 that is
/// given no more goes on with the last two milliseconds it had, over and over
/// for 37: that must not be sound.
const ENDS_ON: f64 = 0.01;
/// And that one is given whose engine ended without a word, in milliseconds:
/// less than the next engine needs to come to the card.
#[cfg_attr(not(all(feature = "cpal", target_os = "linux")), allow(dead_code))]
const HUSHES_MS: f32 = 20.0;
/// How much longer than it takes a card is waited for to play that.
const SPARE: Duration = Duration::from_millis(50);

/// The frames a card's buffer holds where it can, so that a longer latency is a
/// turn more in it, and the card plays on: up to 20 ms at 48 kHz.
const HOLDS: usize = 1024;

type Opens = Box<dyn Fn(&Plan) -> Result<Box<dyn Lines>, String> + Send>;

/// Frames of a turn, of the card's period and of its buffer for a latency,
/// on a card with periods of `least` to `most` frames.
fn sizes(rate: u32, latency_ms: f32, (least, most): (usize, usize)) -> (usize, usize, usize) {
    let latency = (f64::from(latency_ms) * f64::from(rate) / 1000.0).max(1.0);
    // A third of it, so that two turns are still to play while one is made,
    // but no less than 32 frames, and 64 at the high rates: on a real card
    // (MOTU M4) two such turns held for minutes under load. With three of 16
    // it dropped out, and then took half a second of noise for its input.
    let third = (latency / 3.0) as usize;
    let turn = match third < BLOCK && rate <= 48_000 {
        true => BLOCK / 2,
        false => BLOCK,
    };
    // The kernel lets no core of the computer sleep so deeply that waking it
    // takes three quarters of a period of any open card. A core that sleeps
    // as deeply as it can needs 0.35 ms to wake (a Ryzen 6800H), which is half
    // a turn: so the card counts by thirds of a millisecond, whatever a turn is.
    let period = if rate <= 48_000 { 16 } else { 32 };
    let period = period.clamp(least.max(1), most.max(1));
    let turns = (latency / turn as f64).round() as usize;
    // Past a whole period of the card there is always a turn to spare.
    let ahead = (turns * turn).max((period + turn).next_multiple_of(turn));
    (turn, period, ahead)
}

/// The same for a card whose buffer has at most so many periods, and that
/// buffer. One that takes few of them, as those built into a computer do
/// (32), counts by longer ones for a long latency, where it has time.
fn fits(
    rate: u32,
    latency_ms: f32,
    (least, most): (usize, usize),
    periods: usize,
) -> (usize, usize, usize, usize) {
    let (turn, mut period, mut ahead) = sizes(rate, latency_ms, (least, most));
    let periods = periods.max(2);
    while period < most && period.saturating_mul(periods) < ahead {
        let longer = (period * 2).min(most);
        (_, period, ahead) = sizes(rate, latency_ms, (longer, most));
    }
    let holds = period.saturating_mul(periods).min(HOLDS);
    (turn, period, ahead, ahead.max(holds - holds % turn))
}

/// Keeps what a card hears when it is not sound. A MOTU M4 whose sample rate
/// changed gives half a second of noise as loud as can be on every input,
/// also where nothing is plugged in, one second after it was started
/// ([`Lines::settles`]). Played on, that would hurt whoever wears the
/// headphones, so noise that comes at another time is looked for as well.
struct Sane {
    channels: usize,
    /// The frame before, how many frames are still kept silent, and how loud
    /// the last one was let through.
    last: Vec<f32>,
    silent: usize,
    level: f32,
    /// The frames it takes to come in: a turn after a gap, [`COMES_IN`] after
    /// it was kept silent.
    rise: usize,
    /// How many of the last frames were as loud as can be, on each channel,
    /// and how many were counted.
    full: Vec<usize>,
    counted: usize,
}

/// Frames looked at together, and how many of them jump by more than half of
/// all there is, on every channel at once, when it is chance: music does not,
/// not even a cymbal that clips.
const LOOKED_AT: usize = 8;
const JUMPS: usize = 3;
/// Frames that must be sound before any is heard again.
const SANE_AGAIN: usize = 2400;

/// The frames a card that was kept silent comes in over, 10 ms at 48 kHz: it
/// may come into the middle of a sound.
const COMES_IN: usize = 480;
/// Over how many frames it is counted how many are as loud as can be. When
/// most are, on every channel at once, that is no sound either. Two inputs
/// may well clip together for a while; more than that do not.
const COUNTED: [usize; 2] = [2400, 64];

impl Sane {
    fn new(channels: usize) -> Sane {
        Sane {
            channels,
            last: vec![0.0; channels],
            silent: 0,
            level: 0.0,
            rise: 0,
            full: vec![0; channels],
            counted: 0,
        }
    }

    /// Listen to nothing for so many frames.
    fn settle(&mut self, frames: usize) {
        self.silent = self.silent.max(frames);
    }

    /// Whether the card has been stuck at its loudest up to the end of `turn`.
    fn is_stuck(&mut self, turn: &[f32]) -> bool {
        for frame in turn.chunks(self.channels) {
            for (full, sample) in self.full.iter_mut().zip(frame) {
                *full += usize::from(sample.abs() > 0.98);
            }
        }
        self.counted += turn.len() / self.channels;
        if self.counted < COUNTED[usize::from(self.channels > 2)] {
            return false;
        }
        let most = self.counted * 6 / 10;
        let stuck = self.full.iter().all(|full| *full >= most);
        self.full.fill(0);
        self.counted = 0;
        stuck
    }

    /// The card was started again: it comes in softly.
    fn again(&mut self) {
        self.last.fill(0.0);
        (self.level, self.rise) = (0.0, 0);
    }

    /// Whether `turn` is chance, wherever in it that begins.
    fn is_chance(&mut self, turn: &[f32]) -> bool {
        let channels = self.channels;
        let mut chance = false;
        for frames in turn.chunks(LOOKED_AT * channels) {
            chance |= (0..channels).all(|channel| {
                let mut last = self.last[channel];
                let mut jumps = 0;
                for sample in frames.iter().skip(channel).step_by(channels) {
                    jumps += usize::from((sample - last).abs() > 0.5);
                    last = *sample;
                }
                self.last[channel] = last;
                jumps >= JUMPS
            });
        }
        chance
    }

    fn pass(&mut self, turn: &mut [f32]) {
        if self.channels == 0 {
            return;
        }
        let frames = turn.len() / self.channels;
        let (chance, stuck) = (self.is_chance(turn), self.is_stuck(turn));
        if chance || stuck {
            self.settle(SANE_AGAIN);
        }
        if self.silent > 0 {
            self.silent = self.silent.saturating_sub(frames);
            (self.level, self.rise) = (0.0, COMES_IN);
            turn.fill(0.0);
        } else if self.level < 1.0 {
            let step = 1.0 / self.rise.max(frames) as f32;
            for frame in turn.chunks_mut(self.channels) {
                self.level = (self.level + step).min(1.0);
                frame.iter_mut().for_each(|sample| *sample *= self.level);
            }
        }
    }
}

/// What kept the engine from giving the card its turn in time.
#[derive(Default)]
struct Slow {
    /// The longest it was woken late, waited for a request to the engine to
    /// end, and took to make a turn.
    woke: Duration,
    waited: Duration,
    made: Duration,
    /// How often the card stopped for each.
    stops: [u32; 3],
    /// How long it waited before this turn, and since when it makes it.
    waits: Duration,
    since: Option<Instant>,
    /// The turn that is made now, and the one that came closest to running
    /// the card dry, or ran it dry by the most.
    now: Turn,
    closest: Option<Turn>,
}

/// What one turn took, in seconds.
#[derive(Clone, Copy, Default)]
struct Turn {
    /// What was left of it when the card had it; before that, what was left
    /// when it began.
    spare: f64,
    woke: f64,
    /// How long it waited for plugins, and worked itself.
    plugins: f64,
    own: f64,
    /// How often it waited for its memory, and was put aside for something
    /// else to run ([`oj_wire::held_up`]).
    held_up: [i64; 2],
}

impl Slow {
    fn stopped(&mut self, waited: bool, making: bool) {
        self.stops[if making { 2 } else { usize::from(waited) }] += 1;
    }

    /// The turn is made, or the card stopped before it was, after so long.
    fn took(&mut self, all: f64) {
        let mut turn = self.now;
        turn.spare -= all;
        turn.own = all - turn.plugins;
        let now = oj_wire::held_up();
        turn.held_up = [0, 1].map(|n| now[n] - turn.held_up[n]);
        if self.closest.is_none_or(|was| turn.spare < was.spare) {
            self.closest = Some(turn);
        }
    }
}

/// Until when a turn waits for plugins, and what it needs after that: a plugin
/// that is late is covered, the rest of the patch is made and the card is
/// given the turn. That takes as long however little time is left, so it is
/// measured each time a turn waited to the end.
struct Rest {
    /// The longest it took lately, in seconds.
    takes: f64,
    until: Instant,
}

impl Rest {
    /// What it takes before it was measured.
    const AT_FIRST: f64 = 0.0001;
    /// How much of what it took is remembered from one turn to the next: at
    /// turns of 32 frames half of it is forgotten in about a minute.
    const KEEPS: f64 = 0.999_99;

    fn new() -> Rest {
        Rest {
            takes: Rest::AT_FIRST,
            until: Instant::now(),
        }
    }

    /// How long plugins are waited for when the card runs dry in `left`
    /// seconds: a fifth of it is for the rest, or more where that takes more.
    fn waits(&self, left: f64) -> f64 {
        left - (left / 5.0).max(self.takes * 1.25).min(left / 2.0)
    }

    /// A turn was given `over` seconds after its wait had to end, on a card
    /// that holds `ahead` seconds. One that was held up by something else
    /// takes far longer, and says little about the next.
    fn took(&mut self, over: f64, ahead: f64) {
        self.takes = (self.takes * Rest::KEEPS).max(over.min(ahead / 4.0));
    }
}

/// When a card runs out of what it was given. It says how much it has taken,
/// but takes several frames at a time, and is asked a while after it did:
/// more seems to be left than is, by up to a quarter of a turn's time or
/// more. So the earliest it was ever at a frame is what counts.
struct Pace {
    rate: f64,
    began: Instant,
    /// Frames it was given since then.
    given: usize,
    /// When it was at its first frame, by the earliest it was seen at any,
    /// and when it was last looked at, in seconds.
    first: f64,
    looked: f64,
}

impl Pace {
    /// How far the clocks of a card and a computer may be apart: a slow card
    /// is followed that fast.
    const APART: f64 = 0.000_2;
    /// A card takes its first frames at once as it starts, and waits then:
    /// for so many seconds it is taken at its word.
    const STARTS: f64 = 0.02;

    fn new(rate: u32, given: usize) -> Pace {
        Pace {
            rate: f64::from(rate),
            began: Instant::now(),
            given,
            first: f64::INFINITY,
            looked: 0.0,
        }
    }

    /// The seconds until it runs dry, when `left` frames were not taken yet
    /// at `now`.
    fn lasts(&mut self, now: Instant, left: usize) -> f64 {
        let now = now.duration_since(self.began).as_secs_f64();
        let taken = self.given.saturating_sub(left) as f64 / self.rate;
        let slower = (now - self.looked) * Pace::APART;
        self.first = match now < Pace::STARTS {
            true => now - taken,
            false => (self.first + slower).min(now - taken),
        };
        self.looked = now;
        (self.first + self.given as f64 / self.rate - now).max(0.0)
    }
}

/// A card that is played directly.
pub(crate) struct Direct {
    name: String,
    /// The first of the two outputs the patch plays on, from 0.
    first: usize,
    /// The name and the channels of what the card hears, if it hears.
    input: Option<(String, usize)>,
    plan: Plan,
    opens: Opens,
    lines: Option<Box<dyn Lines>>,
    feed: Option<Feed>,
    /// A full buffer of what is played, and a turn of what is heard.
    out: Vec<i32>,
    heard: Vec<i32>,
    /// Frames it still hears for a longer latency than it has now.
    skip: usize,
    /// What it heard there, and how much of that was heard since, beside what
    /// comes after it: the one goes over into the other.
    was: Vec<f32>,
    gone_over: usize,
    /// That, while it is still being skipped.
    skipped: Vec<f32>,
    /// When sound was last given to the card, and how often it was started
    /// since.
    given: Instant,
    tries: u32,
    gone: bool,
    problem: Option<String>,
    sane: Sane,
    slow: Slow,
    rest: Rest,
    pace: Pace,
    /// When the card runs dry of what it has.
    dry: Instant,
}

impl Direct {
    pub(crate) fn new(
        (card, first): (&str, usize),
        input: Option<(String, usize)>,
        plan: Plan,
        opens: Opens,
    ) -> Direct {
        let heard = input.as_ref().map_or(0, |(_, channels)| *channels);
        Direct {
            out: vec![0; plan.buffer * plan.channels],
            heard: vec![0; plan.turn * heard],
            skip: 0,
            was: Vec::with_capacity(plan.buffer * heard),
            gone_over: 0,
            skipped: Vec::with_capacity(plan.buffer * heard),
            name: name_of_pair(card, first),
            first,
            input,
            pace: Pace::new(plan.rate, 0),
            plan,
            opens,
            lines: None,
            feed: None,
            given: Instant::now(),
            tries: 0,
            gone: false,
            problem: None,
            sane: Sane::new(heard),
            slow: Slow::default(),
            rest: Rest::new(),
            dry: Instant::now(),
        }
    }

    /// Start the card with what the feed holds, and what covers for the rest.
    fn begin(&mut self) -> Result<(), Fault> {
        let (Some(lines), Some(feed)) = (&mut self.lines, &mut self.feed) else {
            return Ok(());
        };
        let out = &mut self.out[..self.plan.ahead * self.plan.channels];
        feed.fill(out, whole);
        let started = lines.start(out);
        self.pace = Pace::new(self.plan.rate, self.plan.ahead);
        self.skip = 0;
        self.went_over();
        self.skipped.clear();
        self.sane.again();
        self.given = Instant::now();
        started
    }

    fn fault(&mut self, fault: Fault) {
        let mut fault = fault;
        if fault == Fault::Late {
            let making = self.slow.since.take();
            if let Some(since) = making {
                self.slow.took(since.elapsed().as_secs_f64());
            }
            let making = making.is_some();
            // Half of what the buffer holds is what a wait may take.
            let half = self.plan.ahead as f64 / f64::from(self.plan.rate) / 2.0;
            let waited = self.slow.waits.as_secs_f64() > half;
            self.slow.stopped(waited, making);
        }
        while fault == Fault::Late && self.tries < TRIES {
            self.tries += 1;
            // It was silent from when its buffer had run out.
            let silent = self.given.elapsed().as_secs_f64() * f64::from(self.plan.rate);
            let silent = (silent as u64).saturating_sub(self.plan.ahead as u64);
            if let Some(feed) = &mut self.feed {
                feed.was_silent(silent);
            }
            match self.begin() {
                Ok(()) => return,
                Err(again) => fault = again,
            }
        }
        self.gone = true;
        self.problem = Some(match fault {
            Fault::Late => format!("{} does not go on playing", self.name),
            Fault::Gone(why) => format!("{}: {why}", self.name),
        });
    }

    /// Let the card play what it has, fall silent and stay so for a moment:
    /// then it can be stopped.
    fn play_out(&mut self) {
        let (Some(lines), Some(feed), false) = (&mut self.lines, &mut self.feed, self.gone) else {
            return;
        };
        let rate = f64::from(self.plan.rate);
        let falls = ((crate::sound::FADE_SECONDS + ENDS_ON) * rate) as usize;
        let mut left = self.plan.ahead + falls;
        let until = Instant::now() + Duration::from_secs_f64(left as f64 / rate) + SPARE;
        let turn = &mut self.out[..self.plan.turn * self.plan.channels];
        while left > 0 && Instant::now() < until {
            // One side that is not seen to stops the other.
            let mut went = Ok(());
            if self.plan.hears.is_some() {
                went = lines.waiting().and_then(|heard| match heard {
                    heard if heard >= self.plan.turn => lines.read(&mut self.heard),
                    _ => Ok(()),
                });
            }
            let room = went.and_then(|()| lines.room());
            let went = room.and_then(|room| {
                if room < self.plan.turn {
                    std::thread::sleep(Duration::from_micros(100));
                    return Ok(());
                }
                feed.fill(turn, whole);
                left = left.saturating_sub(self.plan.turn);
                lines.write(turn)
            });
            if went.is_err() {
                return;
            }
        }
    }

    /// Read past what is heard for a longer latency than it has now.
    fn skip_heard(&mut self) {
        while self.skip > 0 {
            let Some(lines) = &mut self.lines else { return };
            let is_there = lines.waiting().is_ok_and(|n| n >= self.plan.turn);
            if !is_there || lines.read(&mut self.heard).is_err() {
                return;
            }
            self.skip = self.skip.saturating_sub(self.plan.turn);
            // There is always room: no more is skipped than a buffer holds.
            let mut skipped = std::mem::take(&mut self.skipped);
            let at = skipped.len();
            if at + self.heard.len() <= skipped.capacity() {
                skipped.extend(self.heard.iter().map(|s| part(*s)));
                self.sane.pass(&mut skipped[at..]);
                // As it would have been heard: it may still go over from
                // the latency before.
                self.go_over(&mut skipped[at..]);
            }
            self.skipped = skipped;
        }
        if !self.skipped.is_empty() {
            self.went_over();
            std::mem::swap(&mut self.was, &mut self.skipped);
        }
    }

    /// Lay what the card heard just before a shorter latency under what it
    /// hears since, less and less of it.
    fn go_over(&mut self, turn: &mut [f32]) {
        let channels = self.plan.hears.unwrap_or(1).max(1);
        if self.sane.silent > 0 {
            self.went_over();
        }
        let all = self.was.len() / channels;
        let was = self.was[self.gone_over..].chunks(channels);
        let first = self.gone_over / channels;
        for (n, (now, was)) in turn.chunks_mut(channels).zip(was).enumerate() {
            let share = (all - first - n) as f32 / (all + 1) as f32;
            for (now, was) in now.iter_mut().zip(was) {
                *now += (was - *now) * share;
            }
        }
        self.gone_over += turn.len();
        if self.gone_over >= self.was.len() {
            self.went_over();
        }
    }

    fn went_over(&mut self) {
        self.was.clear();
        self.gone_over = 0;
    }

    fn open(&mut self) -> Result<(), String> {
        self.lines = None;
        let lines = (self.opens)(&self.plan).map_err(|e| format!("{}: {e}", self.name))?;
        let settles = lines.settles().as_secs_f64() * f64::from(self.plan.rate);
        self.sane.settle(settles as usize);
        self.lines = Some(lines);
        (self.gone, self.tries) = (false, 0);
        self.begin().map_err(|fault| {
            self.lines = None;
            match fault {
                Fault::Late => format!("{} did not start", self.name),
                Fault::Gone(why) => format!("{} did not start: {why}", self.name),
            }
        })
    }
}

/// A sample as the card takes it, and as the engine does.
fn whole(sample: f32) -> i32 {
    (sample * 2_147_483_648.0) as i32
}

fn part(sample: i32) -> f32 {
    sample as f32 / 2_147_483_648.0
}

impl Sink for Direct {
    fn name(&self) -> &str {
        &self.name
    }

    fn format(&self) -> Format {
        Format {
            rate: self.plan.rate,
            channels: self.plan.channels,
            period: self.plan.turn,
            ahead: self.plan.ahead,
        }
    }

    fn start(&mut self, feed: Feed) -> Result<(), String> {
        self.feed = Some(feed);
        self.open()
    }

    fn stop(&mut self) -> Result<(), String> {
        self.play_out();
        (self.lines, self.feed) = (None, None);
        Ok(())
    }

    fn problems(&mut self) -> Vec<String> {
        self.problem.take().into_iter().collect()
    }

    fn lost(&mut self) -> bool {
        self.gone
    }

    fn first(&self) -> usize {
        self.first
    }

    fn says(&self) -> String {
        let ms = |d: Duration| d.as_secs_f64() * 1000.0;
        let slow = &self.slow;
        let [woke, waited, made] = slow.stops;
        let closest = slow.closest.unwrap_or_default();
        let [spare, late, plugins, own] =
            [closest.spare, closest.woke, closest.plugins, closest.own].map(|s| s * 1000.0);
        let [memory, aside] = closest.held_up;
        format!(
            " woke_ms={:.2} waited_ms={:.2} made_ms={:.2} late_by=woke:{woke},waited:{waited},made:{made} \
             closest=spare:{spare:.2},woke:{late:.2},plugins:{plugins:.2},own:{own:.2},memory:{memory},aside:{aside}",
            ms(slow.woke),
            ms(slow.waited),
            ms(slow.made),
        )
    }

    fn by_hand(&mut self) -> Option<&mut dyn ByHand> {
        Some(self)
    }
}

impl ByHand for Direct {
    fn turn(&self) -> usize {
        self.plan.turn
    }

    fn bell(&self) -> Option<Bell> {
        self.lines.as_ref().map(|lines| lines.bell())
    }

    fn ready(&mut self) -> Option<Instant> {
        if self.gone {
            return None;
        }
        self.skip_heard();
        let lines = self.lines.as_mut()?;
        let heard = match self.plan.hears {
            Some(_) => lines.waiting(),
            None => Ok(self.plan.turn),
        };
        let room = lines.room();
        let now = Instant::now();
        // One that has more than it is to have does not say how much.
        let lasts = match room {
            Ok(room) if room > 0 => (self.pace).lasts(now, self.plan.ahead.saturating_sub(room)),
            _ => 0.0,
        };
        match (room, heard) {
            (Err(fault), _) | (_, Err(fault)) => {
                self.fault(fault);
                None
            }
            (Ok(room), Ok(heard)) if room >= self.plan.turn && heard >= self.plan.turn => {
                let rate = f64::from(self.plan.rate);
                let most = (self.plan.ahead - self.plan.turn) as f64 / rate;
                let late = Duration::from_secs_f64((most - lasts).max(0.0));
                let slow = &mut self.slow;
                slow.waited = slow.waited.max(slow.waits);
                let woke = late.saturating_sub(slow.waits);
                slow.woke = slow.woke.max(woke);
                slow.now = Turn {
                    spare: lasts,
                    woke: woke.as_secs_f64(),
                    held_up: oj_wire::held_up(),
                    ..Turn::default()
                };
                slow.since = Some(now);
                self.rest.until = now + Duration::from_secs_f64(self.rest.waits(lasts));
                self.dry = now + Duration::from_secs_f64(lasts);
                Some(self.rest.until)
            }
            _ => None,
        }
    }

    fn take(&mut self, block: &mut Block) {
        let Some(channels) = self.plan.hears else {
            return;
        };
        block.channels = channels;
        block.samples.clear();
        let Some(lines) = &mut self.lines else {
            block.samples.resize(self.plan.turn * channels, 0.0);
            return;
        };
        match lines.read(&mut self.heard) {
            Ok(()) => {
                block.samples.extend(self.heard.iter().map(|s| part(*s)));
                self.sane.pass(&mut block.samples);
                self.go_over(&mut block.samples);
            }
            Err(fault) => {
                block.samples.resize(self.plan.turn * channels, 0.0);
                self.fault(fault);
            }
        }
    }

    fn give(&mut self, waited: Duration) {
        let (Some(lines), Some(feed)) = (&mut self.lines, &mut self.feed) else {
            return;
        };
        let lasts = Duration::from_secs_f64(self.plan.turn as f64 / f64::from(self.plan.rate));
        feed.heard_after(self.dry.saturating_duration_since(Instant::now()) + lasts);
        let turn = &mut self.out[..self.plan.turn * self.plan.channels];
        feed.fill(turn, whole);
        let given = lines.write(turn);
        let over = self.rest.until.elapsed().as_secs_f64();
        let ahead = self.plan.ahead as f64 / f64::from(self.plan.rate);
        self.rest.took(over, ahead);
        if let Some(since) = self.slow.since {
            let all = since.elapsed().as_secs_f64();
            self.slow.now.plugins = waited.as_secs_f64();
            self.slow.took(all);
        }
        match given {
            Ok(()) => {
                self.pace.given += self.plan.turn;
                (self.given, self.tries) = (Instant::now(), 0);
                let made = self
                    .slow
                    .since
                    .take()
                    .map_or(Duration::ZERO, |s| s.elapsed());
                self.slow.made = self.slow.made.max(made);
            }
            Err(fault) => self.fault(fault),
        }
    }

    fn waited(&mut self, waited: Duration) {
        self.slow.waits = waited;
    }

    fn hold(&mut self, latency_ms: f32) -> bool {
        let turn = self.plan.turn;
        let frames = f64::from(latency_ms) * f64::from(self.plan.rate) / 1000.0;
        let ahead = (frames / turn as f64).round() as usize * turn;
        let ahead = ahead.max((self.plan.period + turn).next_multiple_of(turn));
        let (Some(lines), Some(feed)) = (&mut self.lines, &mut self.feed) else {
            return false;
        };
        // One as short as this may need shorter turns, and they stay the same.
        let shorter = sizes(self.plan.rate, latency_ms, (self.plan.period, usize::MAX)).0 < turn;
        if self.gone || shorter || ahead > self.plan.buffer {
            return false;
        }
        let was = std::mem::replace(&mut self.plan.ahead, ahead);
        let mut held = lines.hold(ahead);
        if ahead > was && held.is_ok() {
            // What is made next comes that much later: the gap is covered.
            // One made shorter a moment ago still plays what it had, and
            // only the rest is missing.
            held = lines.room().and_then(|room| {
                let more = room.min(ahead - was);
                // Whole turns, as those it still skips are.
                let more = more - more % turn;
                self.skip = self.skip.saturating_sub(ahead - was - more);
                let more = &mut self.out[..more * self.plan.channels];
                feed.fill(more, whole);
                self.pace.given += more.len() / self.plan.channels;
                lines.write(more)
            });
        }
        if self.plan.hears.is_some() {
            // What it has heard since is played that much sooner.
            self.skip += was.saturating_sub(ahead);
        }
        if let Err(fault) = held {
            self.fault(fault);
        }
        if self.gone {
            self.plan.ahead = was;
        }
        !self.gone
    }

    fn input(&self) -> Option<(&str, Format)> {
        let (name, channels) = self.input.as_ref()?;
        let format = Format {
            channels: *channels,
            ..self.format()
        };
        Some((name, format))
    }

    fn hear(&mut self, on: bool) -> Result<(), String> {
        let hears = match (&self.input, on) {
            (Some((_, channels)), true) => Some(*channels),
            (None, true) => return Err(format!("{} has no input", self.name)),
            (_, false) => None,
        };
        if hears == self.plan.hears {
            return Ok(());
        }
        self.play_out();
        let was = std::mem::replace(&mut self.plan.hears, hears);
        if self.lines.is_none() {
            return Ok(());
        }
        self.open().inspect_err(|_| {
            self.plan.hears = was;
            if let Err(why) = self.open() {
                (self.gone, self.problem) = (true, Some(why));
            }
        })
    }
}

/// The fewest outputs a USB card plays on at once, as the system describes
/// its streams.
#[cfg_attr(not(all(feature = "cpal", target_os = "linux")), allow(dead_code))]
fn usb_outputs(said: &str) -> Option<u16> {
    let plays = said.split_once("Playback:")?.1;
    let plays = plays.split("Capture:").next()?;
    (plays.lines())
        .filter_map(|line| line.trim().strip_prefix("Channels:")?.trim().parse().ok())
        .min()
}

/// The card as ALSA gives it, through its converting entry (`plughw`): that
/// one lays the samples out as the card wants them and changes nothing else.
#[cfg(all(feature = "cpal", target_os = "linux"))]
pub(crate) mod alsa_card {
    use super::{fits, Direct, Fault, Lines, Plan, HUSHES_MS};
    use crate::sound::{Bell, Sink};
    use alsa::pcm::{Access, Format, Frames, HwParams, PCM};
    use alsa::poll::{pollfd, Descriptors, Flags};
    use alsa::{Direction, ValueOr};
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader, Write};
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::sync::{mpsc, Arc, Mutex, Weak};
    use std::time::{Duration, Instant};

    /// How long the sound server has to let a card go.
    const LETS_GO_WITHIN: Duration = Duration::from_secs(2);

    /// How long after a card was started at another rate than before it may
    /// hear noise: on a MOTU M4 until 1.5 s, and half a second to calm down.
    const SETTLES_WITHIN: Duration = Duration::from_millis(2500);

    /// The rates a card is asked for.
    const RATES: [u32; 4] = [48_000, 44_100, 96_000, 88_200];

    const EAGAIN: i32 = 11;
    const EBUSY: i32 = 16;
    const EPIPE: i32 = 32;
    const EBADFD: i32 = 77;
    const ESTRPIPE: i32 = 86;

    /// What one side of a card can do at a rate.
    #[derive(Clone, Copy)]
    struct Can {
        channels: (usize, usize),
        periods: (usize, usize),
        /// The most periods its buffer has.
        most: usize,
    }

    enum Not {
        Busy,
        /// It is not one that can be played directly at this rate.
        Fit,
    }

    /// What a side of a card can do. A card that plays cannot be asked, and
    /// one whose other side is at work only knows the rate of that: so it is
    /// asked for all rates at once while it is free, and what it said is kept.
    fn can(id: &str, side: Direction, rate: u32) -> Result<Can, Not> {
        type Side = (String, bool);
        static SAID: Mutex<Option<HashMap<Side, HashMap<u32, Can>>>> = Mutex::new(None);
        let key = (id.to_string(), side == Direction::Capture);
        let mut said = SAID.lock().unwrap_or_else(|e| e.into_inner());
        let said = said.get_or_insert_default();
        let until = Instant::now() + LETS_GO_WITHIN;
        while at_work(id) {
            if let Some(known) = said.get(&key) {
                return known.get(&rate).copied().ok_or(Not::Fit);
            }
            if Instant::now() > until {
                return Err(Not::Busy);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let first = patiently(|| ask(id, side, rate));
        let others = RATES.into_iter().filter(|other| *other != rate);
        let others = others.filter_map(|rate| Some((rate, ask(id, side, rate).ok()?)));
        let mut known: HashMap<u32, Can> = others.collect();
        known.extend(first.as_ref().ok().map(|can| (rate, *can)));
        said.insert(key, known);
        first.map_err(|e| match e.errno() {
            EBUSY => Not::Busy,
            _ => Not::Fit,
        })
    }

    /// Whether a side of a card is open, by whatever program.
    fn at_work(id: &str) -> bool {
        let of = id.strip_prefix("plughw:CARD=");
        of.and_then(|id| id.split_once(",DEV="))
            .is_some_and(|(card, device)| {
                ["p", "c"].iter().any(|side| {
                    let says = format!("/proc/asound/card{card}/pcm{device}{side}/sub0/status");
                    std::fs::read_to_string(says).is_ok_and(|says| says.trim() != "closed")
                })
            })
    }

    fn ask(id: &str, side: Direction, rate: u32) -> alsa::Result<Can> {
        let pcm = PCM::new(id, side, true)?;
        let hw = fitting(&pcm, rate)?;
        // The converting entry takes any number of channels: the card itself
        // is asked how many it has.
        let bare = id.replacen("plughw:", "hw:", 1);
        drop(hw);
        drop(pcm);
        let card = PCM::new(&bare, side, true)?;
        let hw = HwParams::any(&card)?;
        hw.set_rate(rate, ValueOr::Nearest)?;
        let channels = (
            hw.get_channels_min()? as usize,
            hw.get_channels_max()? as usize,
        );
        let periods = (
            usize::try_from(hw.get_period_size_min()?).unwrap_or(1),
            usize::try_from(hw.get_period_size_max()?).unwrap_or(usize::MAX),
        );
        let most = hw.set_periods_max(4096, ValueOr::Nearest)? as usize;
        Ok(Can {
            channels,
            periods,
            most,
        })
    }

    /// What a side can be opened with at a rate: whole numbers of 32 bits,
    /// and never at another rate than the card's.
    fn fitting(pcm: &PCM, rate: u32) -> alsa::Result<HwParams<'_>> {
        let hw = HwParams::any(pcm)?;
        hw.set_rate_resample(false)?;
        hw.set_access(Access::RWInterleaved)?;
        hw.set_format(Format::s32())?;
        hw.set_rate(rate, ValueOr::Nearest)?;
        Ok(hw)
    }

    /// Stereo where the card has it, else as many channels as it wants.
    fn channels(can: &Can) -> usize {
        2.clamp(can.channels.0, can.channels.1.max(can.channels.0))
    }

    /// How many outputs a card has, when it can be played directly. One that
    /// something plays on tells it only when it is a USB card, or was asked
    /// before.
    pub(crate) fn outputs(id: &str) -> Option<u16> {
        let (card, device) = id.strip_prefix("plughw:CARD=")?.split_once(",DEV=")?;
        let said = std::fs::read_to_string(format!("/proc/asound/card{card}/stream{device}"));
        if let Some(has) = said.ok().as_deref().and_then(super::usb_outputs) {
            return Some(has);
        }
        let can = ask(id, Direction::Playback, 48_000).ok()?;
        // One that takes two as well sends them to all its sockets.
        u16::try_from(can.channels.0.max(2)).ok()
    }

    /// The card `id` (`plughw:CARD=2,DEV=0`) played directly, or `None` for
    /// one that has to be opened another way. `input` is what its other side
    /// is called, when it has one.
    pub(crate) fn open(
        id: &str,
        (name, first): (&str, usize),
        input: Option<String>,
        rate: Option<u32>,
        latency_ms: f32,
    ) -> Option<Result<Box<dyn Sink>, String>> {
        let number = id.strip_prefix("plughw:CARD=")?.split(',').next()?;
        let kept = Kept::card(number);
        let rates = rate.map_or(RATES.to_vec(), |rate| vec![rate]);
        let mut found = None;
        for rate in rates {
            match can(id, Direction::Playback, rate) {
                Ok(can) => {
                    found = Some((rate, can));
                    break;
                }
                Err(Not::Busy) => return Some(Err(format!("{name} is in use by another program"))),
                Err(Not::Fit) => {}
            }
        }
        let (rate, plays) = found?;
        let mut most = plays.most;
        let input = input.and_then(|name| {
            let can = can(id, Direction::Capture, rate).ok()?;
            most = most.min(can.most);
            Some((name, channels(&can).min(crate::input::MOST_CHANNELS)))
        });
        if first + 2 > plays.channels.1.max(2) {
            let has = plays.channels.1;
            return Some(Err(format!(
                "{name} has {has} outputs, and none that are {} and {}",
                first + 1,
                first + 2
            )));
        }
        let (turn, period, ahead, buffer) = fits(rate, latency_ms, plays.periods, most);
        let plan = Plan {
            rate,
            channels: channels(&plays).max(first + 2),
            hears: None,
            period,
            turn,
            ahead,
            buffer,
        };
        let id = id.to_string();
        let opens = Box::new(move |plan: &Plan| {
            patiently(|| Card::open(&id, plan))
                .map(|card| {
                    let settles = kept.settles(&id, plan.rate, plan.channels);
                    Box::new(Card { settles, ..card }) as Box<dyn Lines>
                })
                .map_err(|e| match e.errno() {
                    EBUSY => "it is in use by another program".to_string(),
                    _ => e.to_string(),
                })
        });
        let direct = Direct::new((name, first), input, plan, opens);
        Some(Ok(Box::new(direct)))
    }

    /// Open what the sound server is letting go of just now.
    fn patiently<T>(open: impl Fn() -> alsa::Result<T>) -> alsa::Result<T> {
        let until = Instant::now() + LETS_GO_WITHIN;
        loop {
            match open() {
                Err(e) if e.errno() == EBUSY && Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                done => return done,
            }
        }
    }

    /// A card the computer's sound server leaves to this program for as long
    /// as this is kept: other programs then play on another card, and get
    /// this one back afterwards. PipeWire has a program of its own to ask
    /// for that, and without it the card is opened if it is free.
    ///
    /// When this program ends without a word it is kept for a moment more:
    /// an engine that crashed is started again, and has the card at once
    /// where the sound server would otherwise be given it in between.
    struct Reserved {
        asks: Child,
        /// The process that holds it.
        by: u32,
    }

    /// A card this program plays on, or is about to.
    struct Kept {
        number: String,
        reserved: Option<Reserved>,
        /// The rate it was last opened at, and since when it has that. A card
        /// that another program had before may have had any.
        rate: Mutex<Option<(u32, Instant)>>,
    }

    impl Kept {
        /// One for as long as anything plays on the card, or moves from one
        /// way to play on it to another.
        fn card(number: &str) -> Arc<Kept> {
            static ALL: Mutex<Vec<(String, Weak<Kept>)>> = Mutex::new(Vec::new());
            let mut all = ALL.lock().unwrap_or_else(|e| e.into_inner());
            all.retain(|(_, kept)| kept.strong_count() > 0);
            let known = all.iter().find(|(of, _)| of == number);
            if let Some(kept) = known.and_then(|(_, kept)| kept.upgrade()) {
                return kept;
            }
            let left = Left::find(number);
            let reserved = Reserved::ask(number, left.as_ref());
            // Nobody else had it since: it is as the engine before left it.
            let rate = left.filter(|_| reserved.is_some()).and_then(|left| {
                let since = Instant::now().checked_sub(left.age)?;
                Some((left.rate, since))
            });
            let kept = Arc::new(Kept {
                number: number.to_string(),
                reserved,
                rate: Mutex::new(rate),
            });
            all.push((number.to_string(), Arc::downgrade(&kept)));
            kept
        }

        /// For how long the card may still hear noise, now that it was
        /// opened as `id` at `rate`, to play `channels`.
        fn settles(&self, id: &str, rate: u32, channels: usize) -> Duration {
            let mut was = self.rate.lock().unwrap_or_else(|e| e.into_inner());
            let since = match *was {
                Some((had, since)) if had == rate => since,
                _ => Instant::now(),
            };
            *was = Some((rate, since));
            if let Some(reserved) = &self.reserved {
                let left = Left {
                    by: reserved.by,
                    rate,
                    age: since.elapsed(),
                    id: id.to_string(),
                    channels,
                };
                left.keep(&self.number);
            }
            SETTLES_WITHIN.saturating_sub(since.elapsed())
        }
    }

    impl Reserved {
        /// Ask for a card, which `left` may hold still: it is told to go once
        /// this waits in line, so that nobody comes in between.
        ///
        /// When this engine ends without a word the card is hushed at once
        /// ([`hush`]), and kept a while for the next one.
        fn ask(number: &str, left: Option<&Left>) -> Option<Reserved> {
            let asks = r#"pw-reserve -r -n "Audio$0" -a OpenJammer -p 20 & echo "by $!"
                exec >/dev/null
                read -r _ || { LD_LIBRARY_PATH="$OJ_LIBRARIES" "$1" hush "$0" $!; sleep 5; }
                kill $!"#;
            let mut asks = Command::new("sh")
                .args(["-c", asks, number])
                .arg(std::env::current_exe().unwrap_or_default())
                // The libraries an AppImage brings are not the system's.
                .env_remove("LD_LIBRARY_PATH")
                .env(
                    "OJ_LIBRARIES",
                    std::env::var_os("LD_LIBRARY_PATH").unwrap_or_default(),
                )
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            let says = asks.stdout.take()?;
            let mut reserved = Reserved { asks, by: 0 };
            let (tell, told) = mpsc::channel();
            let reads = move || {
                for line in BufReader::new(says).lines().map_while(Result::ok) {
                    // Read on when nobody listens: it writes until it ends.
                    let _ = tell.send(line);
                }
            };
            std::thread::Builder::new()
                .name("oj card reserved".into())
                .spawn(reads)
                .ok()?;
            let until = Instant::now() + LETS_GO_WITHIN;
            loop {
                let line = told.recv_timeout(until.saturating_duration_since(Instant::now()));
                let line = line.ok()?;
                if let Some(by) = line.strip_prefix("by ") {
                    reserved.by = by.parse().ok()?;
                } else if line.contains("is busy") {
                    if let Some(left) = left {
                        let by = left.by.to_string();
                        let _ = Command::new("kill").arg(by).status();
                    }
                } else if line.contains("reserve acquired") {
                    return Some(reserved);
                }
            }
        }
    }

    impl Drop for Reserved {
        fn drop(&mut self) {
            if let Some(mut asks) = self.asks.stdin.take() {
                let _ = asks.write_all(b"done\n");
            }
            let _ = self.asks.wait();
        }
    }

    /// How an engine that ended without a word left a card, beside the
    /// process that still holds it for the next one.
    #[derive(Debug, PartialEq)]
    struct Left {
        by: u32,
        rate: u32,
        /// How long the card had been at that rate.
        age: Duration,
        /// How it was opened, and the channels it played.
        id: String,
        channels: usize,
    }

    impl Left {
        fn file(number: &str) -> Option<PathBuf> {
            let dir = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?);
            Some(dir.join(format!("openjammer-card-{number}")))
        }

        /// Where the card is plugged in: another place, or a higher number at
        /// the same, once it was unplugged.
        fn place(number: &str) -> String {
            let place = std::fs::read_to_string(format!("/proc/asound/card{number}/usbbus"));
            place.map_or("-".into(), |place| place.trim().to_string())
        }

        /// Seconds since the computer started.
        fn now() -> Option<f64> {
            let says = std::fs::read_to_string("/proc/uptime").ok()?;
            says.split_whitespace().next()?.parse().ok()
        }

        fn keep(&self, number: &str) {
            if let (Some(file), Some(now)) = (Left::file(number), Left::now()) {
                let since = now - self.age.as_secs_f64();
                let place = Left::place(number);
                let Left {
                    by,
                    rate,
                    id,
                    channels,
                    ..
                } = self;
                let says = format!("{by} {rate} {since} {place} {id} {channels}\n");
                let _ = std::fs::write(file, says);
            }
        }

        fn find(number: &str) -> Option<Left> {
            let left = std::fs::read_to_string(Left::file(number)?).ok()?;
            let left = Left::read(&left, &Left::place(number), Left::now()?)?;
            // Its number may be another program's by now.
            let runs = std::fs::read(format!("/proc/{}/cmdline", left.by)).ok()?;
            runs.starts_with(b"pw-reserve\0").then_some(left)
        }

        fn read(says: &str, place: &str, now: f64) -> Option<Left> {
            let words: Vec<&str> = says.split_whitespace().collect();
            let [by, rate, since, was, id, channels] = words[..] else {
                return None;
            };
            let age = Duration::try_from_secs_f64(now - since.parse::<f64>().ok()?).ok()?;
            let (by, rate) = (by.parse().ok()?, rate.parse().ok()?);
            let (id, channels) = (id.to_string(), channels.parse().ok()?);
            (was == place).then_some(Left {
                by,
                rate,
                age,
                id,
                channels,
            })
        }
    }

    /// Play a moment of silence on the card an engine left without a word:
    /// a MOTU M4 goes on with the last two milliseconds it was given, over and
    /// over, until somebody plays on it. `by` keeps the card since: when the
    /// next engine keeps it already, it is left alone.
    pub fn hush(number: &str, by: &str) -> Result<(), String> {
        let left = Left::find(number).filter(|left| left.by.to_string() == by);
        let left = left.ok_or("no engine left this card")?;
        silence(&left.id, left.rate, left.channels)
    }

    /// The card is given all of it at once and let go after the time that
    /// takes, whatever the card does: one that hangs is not waited for.
    fn silence(id: &str, rate: u32, channels: usize) -> Result<(), String> {
        let can = patiently(|| ask(id, Direction::Playback, rate)).map_err(|e| e.to_string())?;
        let (turn, period, ahead, buffer) = fits(rate, HUSHES_MS, can.periods, can.most);
        let plan = Plan {
            rate,
            channels,
            hears: None,
            period,
            turn,
            ahead,
            buffer,
        };
        let mut card = patiently(|| Card::open(id, &plan)).map_err(|e| e.to_string())?;
        let started = card.start(&vec![0; ahead * channels]);
        started.map_err(|fault| format!("{fault:?}"))?;
        std::thread::sleep(Duration::from_secs_f64(ahead as f64 / f64::from(rate)));
        Ok(())
    }

    struct Card {
        plays: PCM,
        hears: Option<PCM>,
        /// Whether one start starts both sides.
        linked: bool,
        /// The frames its buffer has, and those past what is filled.
        buffer: usize,
        spare: usize,
        turn: usize,
        settles: Duration,
    }

    impl Card {
        fn open(id: &str, plan: &Plan) -> alsa::Result<Card> {
            let plays = PCM::new(id, Direction::Playback, true)?;
            let buffer = set(&plays, plan.channels, plan)?;
            let spare = buffer.saturating_sub(plan.ahead);
            wakes(&plays, plan.turn + spare)?;
            let hears = match plan.hears {
                Some(channels) => {
                    let hears = PCM::new(id, Direction::Capture, true)?;
                    set(&hears, channels, plan)?;
                    wakes(&hears, plan.turn)?;
                    Some(hears)
                }
                None => None,
            };
            let linked = hears.as_ref().is_some_and(|h| plays.link(h).is_ok());
            Ok(Card {
                plays,
                hears,
                linked,
                buffer,
                spare,
                turn: plan.turn,
                settles: Duration::ZERO,
            })
        }
    }

    fn set(pcm: &PCM, channels: usize, plan: &Plan) -> alsa::Result<usize> {
        let hw = fitting(pcm, plan.rate)?;
        hw.set_channels(channels as u32)?;
        hw.set_period_size_near(plan.period as Frames, ValueOr::Nearest)?;
        hw.set_buffer_size_min(plan.buffer as Frames)?;
        hw.set_buffer_size_near(plan.buffer as Frames)?;
        pcm.hw_params(&hw)?;
        Ok(usize::try_from(hw.get_buffer_size()?).unwrap_or(plan.buffer))
    }

    /// When the thread that plays it is woken. It is started by hand.
    fn wakes(pcm: &PCM, frames: usize) -> alsa::Result<()> {
        let sw = pcm.sw_params_current()?;
        sw.set_start_threshold(sw.get_boundary()?)?;
        sw.set_avail_min(frames as Frames)?;
        pcm.sw_params(&sw)
    }

    fn fault(e: alsa::Error) -> Fault {
        match e.errno() {
            EPIPE | ESTRPIPE | EBADFD | EAGAIN => Fault::Late,
            _ => Fault::Gone(e.to_string()),
        }
    }

    fn avail(pcm: &PCM) -> Result<usize, Fault> {
        pcm.avail_update()
            .map(|frames| usize::try_from(frames).unwrap_or(0))
            .map_err(fault)
    }

    impl Lines for Card {
        fn settles(&self) -> Duration {
            self.settles
        }

        fn hold(&mut self, ahead: usize) -> Result<(), Fault> {
            self.spare = self.buffer.saturating_sub(ahead);
            wakes(&self.plays, self.turn + self.spare).map_err(fault)
        }

        fn room(&mut self) -> Result<usize, Fault> {
            Ok(avail(&self.plays)?.saturating_sub(self.spare))
        }

        fn waiting(&mut self) -> Result<usize, Fault> {
            self.hears.as_ref().map_or(Ok(0), avail)
        }

        fn write(&mut self, mut frames: &[i32]) -> Result<(), Fault> {
            let io = self.plays.io_i32().map_err(fault)?;
            let samples = |n: usize| self.plays.frames_to_bytes(n as Frames) as usize / 4;
            while !frames.is_empty() {
                let done = io.writei(frames).map_err(fault)?;
                frames = &frames[samples(done).min(frames.len())..];
            }
            Ok(())
        }

        fn read(&mut self, frames: &mut [i32]) -> Result<(), Fault> {
            let Some(hears) = &self.hears else {
                frames.fill(0);
                return Ok(());
            };
            let io = hears.io_i32().map_err(fault)?;
            let mut at = 0;
            while at < frames.len() {
                let done = io.readi(&mut frames[at..]).map_err(fault)?;
                at += hears.frames_to_bytes(done as Frames) as usize / 4;
            }
            Ok(())
        }

        fn start(&mut self, frames: &[i32]) -> Result<(), Fault> {
            // Stopped already, or not started yet: both are fine.
            let _ = self.plays.drop();
            if let Some(hears) = &self.hears {
                let _ = hears.drop();
                hears.prepare().map_err(fault)?;
            }
            self.plays.prepare().map_err(fault)?;
            self.write(frames)?;
            if let Some(hears) = self.hears.as_ref().filter(|_| !self.linked) {
                hears.start().map_err(fault)?;
            }
            self.plays.start().map_err(fault)
        }

        fn bell(&self) -> Bell {
            let of = |pcm: &PCM| pcm.get().unwrap_or_default();
            let mut sides: Vec<Vec<pollfd>> = vec![of(&self.plays)];
            sides.extend(self.hears.as_ref().map(of));
            let mut rang = Instant::now();
            Box::new(move |most| {
                // Rung over and over by a card that wants nothing, it would
                // keep everything else from running.
                if rang.elapsed() < Duration::from_micros(20) {
                    std::thread::sleep(Duration::from_micros(100));
                }
                let most = most.as_millis().max(1) as i32;
                let gone = Flags::ERR | Flags::HUP | Flags::NVAL;
                for side in &mut sides {
                    let _ = alsa::poll::poll(side, most);
                    let says = side.iter().map(|fd| Flags::from_bits_truncate(fd.revents));
                    if says.fold(Flags::empty(), |a, b| a | b).intersects(gone) {
                        // Seen to at once, but not over and over.
                        std::thread::sleep(Duration::from_micros(200));
                        break;
                    }
                }
                rang = Instant::now();
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_card_that_was_left_is_known_while_it_stays_plugged_in() {
            let says = "4711 48000 100.5 001/005 plughw:CARD=2,DEV=0 4\n";
            let left = Left {
                by: 4711,
                rate: 48_000,
                age: Duration::from_secs(20),
                id: "plughw:CARD=2,DEV=0".into(),
                channels: 4,
            };
            assert_eq!(Left::read(says, "001/005", 120.5), Some(left));
            assert_eq!(Left::read(says, "001/006", 120.5), None, "unplugged since");
            assert_eq!(Left::read(says, "001/005", 3.0), None, "another start");
            assert_eq!(Left::read("4711 48000", "001/005", 120.5), None);
        }

        #[test]
        #[ignore = "needs ALSA's own files"]
        fn a_card_is_given_silence_and_let_go() {
            let began = Instant::now();
            assert_eq!(silence("null", 48_000, 4), Ok(()));
            let took = began.elapsed();
            assert!(took >= Duration::from_millis(20) && took < Duration::from_millis(500));
            assert!(silence("plughw:CARD=77,DEV=0", 48_000, 4).is_err());
        }

        /// `XDG_RUNTIME_DIR` is a folder of the test's own, and
        /// `DBUS_SESSION_BUS_ADDRESS` a bus with no sound server on it.
        #[test]
        #[ignore = "needs pw-reserve and a session bus"]
        fn a_card_goes_from_an_engine_that_crashed_to_the_next() {
            let owner = || {
                let asked = Command::new("dbus-send")
                    .args(["--session", "--print-reply=literal"])
                    .args(["--dest=org.freedesktop.DBus", "/"])
                    .arg("org.freedesktop.DBus.GetNameOwner")
                    .arg("string:org.freedesktop.ReserveDevice1.Audio77")
                    .output()
                    .unwrap();
                String::from_utf8(asked.stdout).unwrap()
            };
            let first = Kept::card("77");
            assert!(first.settles("plughw:CARD=77,DEV=0", 48_000, 4) > Duration::from_millis(2400));
            let had = owner();
            // A crash: its end of the pipe is closed, and nothing is said.
            let mut first = Arc::into_inner(first).unwrap();
            drop(first.reserved.as_mut().unwrap().asks.stdin.take());
            std::thread::sleep(Duration::from_millis(300));
            assert_eq!(owner(), had, "it is kept for the next engine");
            let began = Instant::now();
            let next = Kept::card("77");
            assert!(began.elapsed() < Duration::from_millis(300));
            assert!(owner() != had && !owner().is_empty());
            let left = next.settles("plughw:CARD=77,DEV=0", 48_000, 4);
            assert!(left < SETTLES_WITHIN - Duration::from_millis(300));
            // One that ends as it should gives the card back at once.
            drop(next);
            assert_eq!(owner(), "");
            assert!(Left::find("77").is_none());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound::Sound;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    #[test]
    fn a_turn_keeps_the_time_the_rest_takes_after_a_late_plugin() {
        let ahead = 64.0 / 48_000.0;
        let mut rest = Rest::new();
        // Woken in time, a fifth is enough; woken late, less is left of the
        // turn and the rest takes as long as ever.
        let kept = |rest: &Rest, left: f64| left - rest.waits(left);
        assert!((kept(&rest, 0.000_667) - 0.000_133).abs() < 1e-6);
        assert!(kept(&rest, 0.000_4) > 0.000_12);
        rest.took(0.000_15, ahead);
        assert!(kept(&rest, 0.000_667) > 0.000_18);
        // It is never more than half, and a turn held up for long by
        // something else is not what the next ones are held to.
        rest.took(0.2, ahead);
        assert!(rest.takes <= ahead / 4.0);
        assert!(rest.waits(0.000_4) >= 0.000_2);
        // A minute without one, and half of it is forgotten.
        let before = rest.takes;
        (0..90_000).for_each(|_| rest.took(0.0, ahead));
        assert!((0.35..0.5).contains(&(rest.takes / before)));
    }

    #[test]
    fn what_a_card_takes_at_once_as_it_starts_says_nothing_of_its_pace() {
        let mut pace = Pace::new(48_000, 64);
        let began = pace.began;
        // Half a turn at once.
        pace.lasts(began + Duration::from_micros(10), 48);
        let mut left = 0.0;
        for turn in 1..60 {
            let now = began + Duration::from_secs_f64(f64::from(32 * turn) / 48_000.0);
            left = pace.lasts(now, 32);
            pace.given += 32;
        }
        assert!((left - 32.0 / 48_000.0).abs() < 2e-5, "{left}");
    }

    #[test]
    fn a_card_runs_dry_when_it_does_and_not_when_it_seems_to() {
        // A turn of 32 frames at a time, 64 ahead. The card takes 16 frames at
        // once, its clock is faster or slower, and it is looked at late.
        for apart in [-1e-4, 0.0, 1e-4] {
            let rate = 48_000.0 * (1.0 + apart);
            let mut pace = Pace::new(48_000, 64);
            let began = pace.began;
            let mut worst = 0.0f64;
            for turn in 1..60_000 {
                let given = 32 * (turn + 1);
                let ripe = f64::from(32 * turn) / rate;
                let late = f64::from(turn * 7919 % 100) * 2e-6;
                let now = began + Duration::from_secs_f64(ripe + late);
                let left = pace.lasts(now, 32);
                pace.given += 32;
                let truly = f64::from(given) / rate - ripe - late;
                if turn > 200 {
                    assert!(left < truly + 2.5e-5, "{apart}: {left} for {truly}");
                    worst = worst.max(truly - left);
                }
            }
            assert!(worst < 5e-5, "{apart}: {worst} too careful");
        }
    }

    /// A card on a clock that the test moves.
    #[derive(Default)]
    struct Clock {
        buffer: VecDeque<i32>,
        heard: VecDeque<i32>,
        /// Everything it played.
        played: Vec<f32>,
        stopped: bool,
        starts: usize,
        unplugged: bool,
        /// It goes on a little each time it is looked at.
        runs: bool,
        /// How much it had played when it was let go.
        ended: Option<usize>,
    }

    impl Clock {
        /// Play and hear `sounds`, one sample a frame.
        fn pass(&mut self, sounds: &[f32]) {
            for sound in sounds {
                let Some(frame) = self.buffer.pop_front().filter(|_| !self.stopped) else {
                    self.stopped = true;
                    self.played.push(0.0);
                    continue;
                };
                self.played.push(part(frame));
                self.heard.push_back(whole(*sound));
            }
        }
    }

    struct Fake(Arc<Mutex<Clock>>, usize);

    impl Fake {
        fn asked<T>(&self, tell: impl Fn(&mut Clock) -> T) -> Result<T, Fault> {
            let mut clock = self.0.lock().unwrap();
            match (clock.unplugged, clock.stopped) {
                (true, _) => Err(Fault::Gone("unplugged".into())),
                (_, true) => Err(Fault::Late),
                _ => Ok(tell(&mut clock)),
            }
        }
    }

    impl Lines for Fake {
        fn room(&mut self) -> Result<usize, Fault> {
            let mut clock = self.0.lock().unwrap();
            if clock.runs {
                clock.pass(&[0.0; 16]);
            }
            drop(clock);
            self.asked(|clock| self.1.saturating_sub(clock.buffer.len()))
        }
        fn waiting(&mut self) -> Result<usize, Fault> {
            self.asked(|clock| clock.heard.len())
        }
        fn write(&mut self, frames: &[i32]) -> Result<(), Fault> {
            self.asked(|clock| clock.buffer.extend(frames))
        }
        fn read(&mut self, frames: &mut [i32]) -> Result<(), Fault> {
            let mut clock = self.0.lock().unwrap();
            frames.fill_with(|| clock.heard.pop_front().expect("only what is waiting"));
            Ok(())
        }
        fn start(&mut self, frames: &[i32]) -> Result<(), Fault> {
            let mut clock = self.0.lock().unwrap();
            if clock.unplugged {
                return Err(Fault::Gone("unplugged".into()));
            }
            clock.buffer = frames.iter().copied().collect();
            clock.heard.clear();
            (clock.stopped, clock.starts) = (false, clock.starts + 1);
            Ok(())
        }
        fn hold(&mut self, ahead: usize) -> Result<(), Fault> {
            self.1 = ahead;
            Ok(())
        }
        fn bell(&self) -> Bell {
            Box::new(|_| {})
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let mut clock = self.0.lock().unwrap();
            clock.ended = Some(clock.played.len());
        }
    }

    fn card(latency_ms: f32) -> (Sound, Arc<Mutex<Clock>>, usize) {
        let clock = Arc::new(Mutex::new(Clock::default()));
        let (turn, period, ahead, buffer) = fits(48_000, latency_ms, (16, 1024), 1024);
        let plan = Plan {
            rate: 48_000,
            channels: 1,
            hears: None,
            period,
            turn,
            ahead,
            buffer,
        };
        let given = clock.clone();
        let opens = Box::new(move |plan: &Plan| {
            Ok(Box::new(Fake(given.clone(), plan.ahead)) as Box<dyn Lines>)
        });
        let direct = Direct::new(("card", 0), Some(("card".into(), 1)), plan, opens);
        (Sound::new(Box::new(direct)), clock, ahead)
    }

    /// Give back what is heard, as a patch from `audio.in` to `audio.out`
    /// does, for as many turns as the card wants.
    fn through(sound: &mut Sound) -> usize {
        let mut turns = 0;
        while let Some((frames, _)) = sound.wants() {
            let mut heard = Block::default();
            if !sound.take_heard(&mut heard) {
                heard.samples = vec![0.0; frames];
            }
            sound.push(&heard.samples, 1, frames);
            sound.give(Duration::ZERO);
            turns += 1;
        }
        turns
    }

    fn click(at: usize, frames: usize) -> Vec<f32> {
        let mut sounds = vec![0.0; frames];
        sounds[at] = 0.5;
        sounds
    }

    #[test]
    fn what_a_card_hears_is_played_one_buffer_later() {
        for (latency, turn, frames) in
            [(1.0, 32, 64), (2.0, 32, 96), (3.0, 32, 160), (5.0, 64, 256)]
        {
            let (mut sound, clock, ahead) = card(latency);
            assert_eq!((sound.turn(), ahead), (turn, frames), "{latency} ms");
            sound.hear(true).unwrap();
            through(&mut sound);
            sound.start().unwrap();
            let sounds = click(3 * turn + 5, 20 * turn);
            for turn in sounds.chunks(turn) {
                clock.lock().unwrap().pass(turn);
                assert_eq!(through(&mut sound), 1);
            }
            let played = &clock.lock().unwrap().played;
            let heard = played.iter().position(|s| *s > 0.4).unwrap();
            assert_eq!(heard, 3 * turn + 5 + ahead);
            assert_eq!(sound.counts()[1..], [0, 0, 0]);
        }
    }

    #[test]
    fn a_turn_or_two_late_is_made_up_for_and_one_too_late_is_a_gap_that_adds_no_delay() {
        let (mut sound, clock, ahead) = card(2.0);
        sound.hear(true).unwrap();
        through(&mut sound);
        sound.start().unwrap();
        clock.lock().unwrap().pass(&[0.0; 70]);
        assert_eq!(through(&mut sound), 2);
        assert_eq!(sound.counts()[1], 0);
        // Its buffer runs out: it is started again, once, and is as near as
        // before.
        clock.lock().unwrap().pass(&[0.0; 200]);
        assert_eq!(through(&mut sound), 0);
        assert_eq!(sound.counts()[1], 1);
        assert_eq!(clock.lock().unwrap().starts, 2);
        clock.lock().unwrap().played.clear();
        for turn in click(40, 320).chunks(32) {
            clock.lock().unwrap().pass(turn);
            through(&mut sound);
        }
        let heard = |clock: &Clock| clock.played.iter().position(|s| *s > 0.4);
        assert_eq!(heard(&clock.lock().unwrap()), Some(40 + ahead));
        assert_eq!(sound.counts()[1], 1);
    }

    #[test]
    fn another_latency_is_a_turn_more_or_less_and_the_card_plays_on() {
        let (mut sound, clock, ahead) = card(1.34);
        assert_eq!(ahead, 64);
        sound.hear(true).unwrap();
        through(&mut sound);
        sound.start().unwrap();
        let later = |sound: &mut Sound| {
            clock.lock().unwrap().played.clear();
            for turn in click(10 * 32 + 5, 24 * 32).chunks(32) {
                clock.lock().unwrap().pass(turn);
                through(sound);
            }
            let clock = clock.lock().unwrap();
            clock.played.iter().position(|s| *s > 0.4).unwrap() - (10 * 32 + 5)
        };
        assert_eq!(later(&mut sound), 64);
        for (latency, frames) in [(2.0, 96), (5.0, 256), (3.4, 160), (1.34, 64)] {
            assert!(sound.hold(latency), "{latency} ms");
            assert_eq!((sound.format().ahead, later(&mut sound)), (frames, frames));
        }
        assert_eq!(clock.lock().unwrap().starts, 1);
        // All the steps the app takes, without a stop.
        assert!(sound.hold(10.0) && sound.hold(20.0));
        assert_eq!(sound.format().ahead, 960);
        assert!(sound.hold(1.34));
        for _ in 0..70 {
            clock.lock().unwrap().pass(&[0.0; 32]);
            through(&mut sound);
        }
        assert_eq!(later(&mut sound), 64);
        // More than its buffer holds: it has to be opened anew.
        assert!(!sound.hold(40.0));
        assert_eq!(sound.format().ahead, 64);
        // Longer again before what it had is played: only the rest is added,
        // and it is as near as if it had been so all along.
        assert!(sound.hold(5.0) && sound.hold(1.34));
        clock.lock().unwrap().pass(&[0.0; 32]);
        through(&mut sound);
        assert!(sound.hold(5.0));
        assert_eq!(clock.lock().unwrap().buffer.len(), 256);
        assert_eq!(later(&mut sound), 256);
        // And also when that is in the middle of a turn.
        assert!(sound.hold(1.34));
        clock.lock().unwrap().pass(&[0.0; 17]);
        through(&mut sound);
        assert!(sound.hold(5.0));
        through(&mut sound);
        clock.lock().unwrap().pass(&[0.0; 15]);
        through(&mut sound);
        assert_eq!(later(&mut sound), 256);
        assert!(sound.hold(1.34));
        // While it goes over a click is softer.
        for _ in 0..12 {
            clock.lock().unwrap().pass(&[0.0; 32]);
            through(&mut sound);
        }
        assert_eq!(later(&mut sound), 64);
        clock.lock().unwrap().pass(&[0.0; 32]);
        assert!(sound.wants().is_some(), "it has all its time for a turn");
        assert_eq!(clock.lock().unwrap().buffer.len(), 32);
        assert_eq!(clock.lock().unwrap().starts, 1);
        // What it missed as it became longer was asked for.
        assert_eq!(sound.counts()[1..], [0, 0, 0]);
    }

    /// A tone, from its frame `at`, and the most it moves from one to the next.
    #[allow(clippy::disallowed_methods)]
    fn tone(at: usize, frames: usize) -> Vec<f32> {
        let sample = |n: usize| (n as f32 * 220.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.2;
        (at..at + frames).map(sample).collect()
    }
    const MOVES: f32 = 0.2 * 220.0 * std::f32::consts::TAU / 48_000.0;

    fn jumps(played: &[f32]) -> f32 {
        let steps = played.windows(2).map(|two| (two[1] - two[0]).abs());
        steps.fold(0.0, f32::max)
    }

    #[test]
    fn what_a_card_hears_goes_over_into_what_it_hears_a_shorter_latency_later() {
        // Wherever in the tone it happens.
        for turns in 20..30 {
            let (mut sound, clock, _) = card(1.34);
            sound.hear(true).unwrap();
            through(&mut sound);
            sound.start().unwrap();
            assert!(sound.hold(5.0));
            let mut at = 0;
            let mut pass = |sound: &mut Sound, turns: usize| {
                for _ in 0..turns {
                    clock.lock().unwrap().pass(&tone(at, 32));
                    through(sound);
                    at += 32;
                }
                std::mem::take(&mut clock.lock().unwrap().played)
            };
            pass(&mut sound, turns);
            assert!(sound.hold(1.34));
            let played = pass(&mut sound, 30);
            assert!(jumps(&played) < 2.0 * MOVES, "{turns}: {}", jumps(&played));
            // And then it is what is heard, 64 frames later.
            let from = turns * 32 + 20 * 32;
            let heard = tone(from - 64, 10 * 32);
            let off = |(a, b): (&f32, &f32)| (a - b).abs() > 1e-6;
            assert!(!played[20 * 32..].iter().zip(&heard).any(off), "{turns}");
        }
    }

    #[test]
    fn two_shorter_latencies_in_a_row_go_over_too() {
        for turns in 1..12 {
            let (mut sound, clock, _) = card(1.34);
            sound.hear(true).unwrap();
            through(&mut sound);
            sound.start().unwrap();
            let mut at = 0;
            for (latency, turns) in [(5.0, 25), (3.4, turns), (1.34, 30)] {
                assert!(sound.hold(latency));
                for _ in 0..turns {
                    clock.lock().unwrap().pass(&tone(at, 32));
                    through(&mut sound);
                    at += 32;
                }
            }
            let played = &clock.lock().unwrap().played[20 * 32..];
            assert!(jumps(played) < 2.0 * MOVES, "{turns}: {}", jumps(played));
        }
    }

    #[test]
    fn a_card_that_takes_few_periods_is_opened_at_every_latency() {
        for rate in [44_100, 48_000, 96_000, 192_000] {
            for latency in [1.3, 2.0, 3.0, 5.0, 10.0, 20.0, 40.0, 80.0, 500.0] {
                for (periods, most) in [((16, 1 << 20), 32), ((16, 1 << 20), 1024), ((1, 4096), 2)]
                {
                    let (turn, period, ahead, buffer) = fits(rate, latency, periods, most);
                    if ahead <= periods.1 * most {
                        assert!(buffer <= period * most, "{rate} {latency} {most}");
                    }
                    assert!(ahead <= buffer && ahead > period && turn >= 32);
                }
            }
        }
        // It counts by thirds of a millisecond where time is short, on one
        // built into a computer as well.
        assert_eq!(fits(48_000, 1.34, (16, 1 << 20), 32), (32, 16, 64, 512));
        assert_eq!(fits(48_000, 1.34, (6, 1 << 20), 1024), (32, 16, 64, 1024));
        assert_eq!(fits(48_000, 40.0, (16, 1 << 20), 32), (64, 64, 1920, 1920));
    }

    #[test]
    fn a_card_plays_out_what_it_has_and_falls_silent_before_it_is_stopped() {
        for (latency, again) in [(1.34, false), (5.0, false), (5.0, true)] {
            let (mut sound, clock, _) = card(latency);
            let mut at = 0;
            let mut push = |sound: &mut Sound| {
                while let Some((frames, _)) = sound.wants() {
                    sound.push(&tone(at, frames), 1, frames);
                    sound.give(Duration::ZERO);
                    at += frames;
                }
            };
            push(&mut sound);
            sound.start().unwrap();
            for _ in 0..40 {
                clock.lock().unwrap().pass(&[0.0; 32]);
                push(&mut sound);
            }
            clock.lock().unwrap().runs = true;
            let counts = sound.counts();
            match again {
                true => sound.hear(true).unwrap(),
                false => sound.let_go().unwrap(),
            }
            let clock = clock.lock().unwrap();
            let played = &clock.played[..clock.ended.unwrap()];
            assert!(jumps(played) < 2.0 * MOVES, "{latency}: {}", jumps(played));
            let quiet = played.iter().rev().take_while(|s| **s == 0.0).count();
            assert!(quiet >= 400, "{latency}: silent for {quiet} frames");
            assert_eq!(sound.counts()[1..], counts[1..]);
        }
    }

    #[test]
    fn a_latency_that_needs_shorter_turns_opens_the_card_anew() {
        let (mut sound, _clock, ahead) = card(5.0);
        assert_eq!((sound.turn(), ahead), (64, 256));
        through(&mut sound);
        sound.start().unwrap();
        assert!(sound.hold(8.0));
        assert!(!sound.hold(1.34));
        assert_eq!(sound.format().ahead, 384);
        assert!(sound.hold(5.0));
    }

    #[test]
    fn chance_is_never_heard_and_music_always_is() {
        let mut seed = 7u32;
        let mut chance = move || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            part(seed as i32)
        };
        let mut sane = Sane::new(4);
        sane.pass(&mut [0.0; 128]);
        // Loud music on one input, clipping, and quiet ones beside it.
        for n in 0..300 {
            let mut turn: Vec<f32> = (0..32)
                .flat_map(|_| [(chance() * 3.0).clamp(-1.0, 1.0), 0.01, 0.0, 0.0])
                .collect();
            let was = turn.clone();
            sane.pass(&mut turn);
            assert_eq!(turn, was, "{n}");
        }
        // As loud as can be for long on one input: an amplifier, turned up.
        for n in 0..300 {
            let mut turn: Vec<f32> = (0..32).flat_map(|_| [1.0, 1.0, 0.2, 0.0]).collect();
            let was = turn.clone();
            sane.pass(&mut turn);
            assert_eq!(turn, was, "{n}");
        }
        // Stuck there on all of them.
        for n in 0..300 {
            let mut turn = [-1.0; 128];
            sane.pass(&mut turn);
            assert!(n < 2 || turn == [0.0; 128], "{n}");
        }
        for _ in 0..80 {
            sane.pass(&mut [0.0; 128]);
        }
        // Noise from the middle of a turn on.
        let mut turn: Vec<f32> = (0..128)
            .map(|n| if n < 40 { 0.0 } else { chance() })
            .collect();
        sane.pass(&mut turn);
        assert_eq!(turn, [0.0; 128]);
        for _ in 0..700 {
            let mut turn: Vec<f32> = (0..128).map(|_| chance()).collect();
            sane.pass(&mut turn);
            assert_eq!(turn, [0.0; 128]);
        }
        // Then sound again: soon, and softly.
        let mut turns = 0;
        let first = loop {
            let mut turn = [0.5; 128];
            sane.pass(&mut turn);
            turns += 1;
            if turn != [0.0; 128] {
                break turn;
            }
        };
        assert!((70..80).contains(&turns), "{turns}");
        assert!(first[0] < 0.002 && first[127] < 0.04);
        for _ in 0..COMES_IN / 32 {
            sane.pass(&mut [0.5; 128]);
        }
        let mut turn = [0.5; 128];
        sane.pass(&mut turn);
        assert_eq!(turn, [0.5; 128]);
        // After a gap it is there again within a turn.
        sane.again();
        sane.pass(&mut turn);
        assert!(turn[0] < 0.02 && turn[127] == 0.5);
    }

    #[test]
    fn a_usb_card_says_its_outputs_while_it_plays() {
        let m4 = "MOTU M4 at usb-0000:04:00.3-2 : USB Audio\n\nPlayback:\n  Status: Running\n  \
                  Interface 1\n    Altset 1\n    Format: S32_LE\n    Channels: 4\n    Rates: \
                  44100, 48000\nCapture:\n  Interface 2\n    Channels: 6\n";
        assert_eq!(usb_outputs(m4), Some(4));
        assert_eq!(
            usb_outputs("Mic : USB Audio\n\nCapture:\n  Channels: 2\n"),
            None
        );
    }

    #[test]
    fn a_card_that_is_unplugged_is_said_and_wants_nothing_more() {
        let (mut sound, clock, _) = card(2.0);
        through(&mut sound);
        sound.start().unwrap();
        clock.lock().unwrap().unplugged = true;
        clock.lock().unwrap().pass(&[0.0; 32]);
        assert!(sound.wants().is_none());
        assert_eq!(sound.news()[0], "problem the sound device: card: unplugged");
    }

    #[test]
    fn a_card_let_go_fades_out_by_itself() {
        let (mut sound, clock, _) = card(5.0);
        while let Some((frames, _)) = sound.wants() {
            sound.push(&[0.5; 64], 1, frames);
        }
        sound.start().unwrap();
        let ended = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !ended.load(std::sync::atomic::Ordering::Relaxed) {
                    clock.lock().unwrap().pass(&[0.0; 64]);
                    std::thread::sleep(Duration::from_micros(1333));
                }
            });
            sound.halt().unwrap();
            ended.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        let played = clock.lock().unwrap().played.clone();
        let steps = played.windows(2).map(|w| (w[1] - w[0]).abs());
        assert!(steps.fold(0.0, f32::max) < 0.05, "it clicked");
    }
}
