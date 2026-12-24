//! Side outputs: `audio.out` nodes heard on a sound device of their own, a
//! click on the headphones while the mix plays on the speakers.
//!
//! A served patch plays on one device, the main one ([`crate::sound`]): its
//! card's clock paces the engine. A node can be routed to another device
//! (`audio route <node> <device>`). What it receives then goes on a bus of
//! its own instead of into the main mix, and the bus is played on that
//! device. Nodes routed to one device are summed there. A node with no
//! route, or a route to the device the main output plays on, is heard on
//! the main output exactly as before, and a patch with no route makes no
//! side device at all: the main output's ring, callback and latency are
//! not touched by any of this.
//!
//! **Opened and closed off the engine's thread.** Each side device has a
//! thread of its own that opens it, starts it, asks once in a while whether
//! it is still there, and stops it. Asking a sound system for a device can
//! take longer than the main ring holds, so the engine never does: it only
//! hears what the thread says ([`Heard`]), and never waits for it.
//!
//! **Two clocks.** The engine makes blocks on the main device's clock; the
//! side device plays on its own, maybe at another rate, and two clocks are
//! never quite the same. The engine therefore writes the side's ring at the
//! side's rate itself: it resamples each block (four-point Hermite) by the
//! ratio of the two rates, corrected by how fast the side's clock is found
//! to run. It keeps the ring at a level ([`Lane::target`]): a little above
//! one latency, a period of each device and a spread for their periods to
//! meet in. Within that spread the correction is left alone; outside it the
//! engine writes a little more or less, taking the difference back in about
//! half a second, and learns the drift over a second or so. The correction
//! is at most half a percent ([`MOST_DRIFT`]). The side device's callback is
//! the main one's ([`crate::sound::Feed`]): it only copies what is ready,
//! takes no lock, makes no memory and waits for nothing. Too little on the
//! ring is played as silence and counted; a block that does not fit is left
//! out whole, never half written, and counted; an engine held up so long
//! that the ring is far above its level leaves blocks out until it is back,
//! rather than keep the delay.
//!
//! **A device that goes away.** Its thread finds it gone, stops it and
//! looks for it again every second. Meanwhile the nodes routed to it are
//! silent: a click meant for headphones is never sent to the speakers. When
//! it is back it is opened again, at whatever rate it now has, and plays.
//!
//! **What a render does.** Routes belong to the service on this computer,
//! never to the patch: `oj render` and a render a client asks for mix every
//! `audio.out` node into the file, as they always did.

use crate::sound::{self, Feed, Format, Sink, Stats};
use crate::BLOCK;
use oj_core::level::Seam;
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The most the engine writes faster or slower than the ratio of the two
/// rates, to follow a side device's clock: half a percent, as the input
/// side follows its clock ([`crate::input::MOST_DRIFT`]).
pub const MOST_DRIFT: f64 = crate::input::MOST_DRIFT;
/// How quickly the measured level follows the ring, in seconds.
const SMOOTHING_SECONDS: f64 = 0.25;
/// How quickly a difference of level is taken back, in seconds.
const FOLLOW_SECONDS: f64 = 0.5;
/// How quickly the drift of the side's clock is learnt, in seconds.
const LEARN_SECONDS: f64 = 1.0;
/// How often a side device's thread asks whether it is still there.
const LOOK: Duration = Duration::from_millis(250);
/// How often a side device's thread looks for the feed the engine gives
/// it, from when it is opened until it starts.
const FEED_LOOK: Duration = Duration::from_millis(2);
/// How long a side device's thread waits before it looks again for a
/// device that is not there.
const AGAIN: Duration = Duration::from_secs(1);

/// The engine's end of a side device: it resamples what the patch made to
/// the device's rate, follows its clock and writes its ring.
pub struct Lane {
    ring: rtrb::Producer<f32>,
    /// The reading end, until the device starts with it.
    feed: Option<Feed>,
    stats: Arc<Stats>,
    format: Format,
    /// The first of the two outputs of the device it is played on, from 0.
    first: usize,
    /// The patch's rate.
    rate: u32,
    /// The level the ring is kept at after each block, in frames, and the
    /// spread around it within which the clock is not corrected.
    target: f64,
    band: f64,
    /// What the ring holds the most, in frames.
    room: usize,
    /// Frames of the patch not resampled yet, two samples each, with the
    /// one before them; and where between them the next frame of the
    /// device falls, counted from the start.
    history: Vec<f32>,
    at: f64,
    /// A block resampled, two samples a frame, then laid out for the device.
    stereo: Vec<f32>,
    laid: Vec<f32>,
    /// The measured level, smoothed; the drift learnt, and the correction
    /// of the ratio now (both as parts of one).
    smooth: Option<f64>,
    drift: f64,
    fix: f64,
    /// What the last block ended on was multiplied by, once there was one:
    /// another gain is a ramp over a block.
    level: Option<f32>,
    /// Where the patch before an edit goes over into the one after it.
    seam: Seam,
    /// Frames of the device left out because they did not fit, and because
    /// the engine had been held up.
    dropped: u64,
    skipped: u64,
    /// Until when the device counts as sounding, as [`sound::Sound`] says.
    quiet_at: Option<Instant>,
}

impl Lane {
    /// A ring for a side device of `format`, fed by a patch at `rate` that
    /// plays on a main device whose period is `main_period` frames.
    pub fn new(format: Format, rate: u32, main_period: usize) -> Lane {
        let ratio = format.rate as f64 / rate as f64;
        // The main device takes the patch's blocks in bursts of its period:
        // the side's ring rises by a burst at once, and its own period
        // takes it down again.
        let burst = (main_period.max(BLOCK) as f64 * ratio).ceil();
        // The level is measured between the device's periods (see
        // `follow`), so it wanders by little more than a block or two.
        let band = 2.0 * BLOCK as f64 * ratio;
        let target = format.ahead as f64 + burst + band;
        let far = (format.rate as f64 / 10.0).max(4.0 * band);
        let room = (2.0 * target + far + 2.0 * burst).ceil() as usize;
        let stats = Arc::new(Stats::default());
        let (ring, feed) = sound::ring_of(format, room, &stats);
        let mut lane = Lane {
            ring,
            feed: Some(feed),
            stats,
            format,
            first: 0,
            rate,
            target,
            band,
            room,
            history: vec![0.0; 2],
            at: 1.0,
            stereo: Vec::new(),
            laid: Vec::new(),
            smooth: None,
            drift: 0.0,
            fix: 0.0,
            level: None,
            seam: Seam::default(),
            dropped: 0,
            skipped: 0,
            quiet_at: None,
        };
        lane.make_room();
        lane
    }

    /// Make room for the most a block can come to at the two rates now, so
    /// that [`Lane::push`] makes no memory on the engine's thread. Between
    /// blocks `history` keeps at most three frames, and a block of the patch
    /// comes to at most a frame more than its length at the device's rate,
    /// made faster by the most the clock is corrected.
    fn make_room(&mut self) {
        let ratio = self.format.rate as f64 / self.rate as f64;
        let most = (BLOCK as f64 * ratio * (1.0 + MOST_DRIFT)).ceil() as usize + 2;
        self.history.reserve((BLOCK + 4) * 2);
        self.stereo.reserve(most * 2);
        self.laid.reserve(most * self.format.channels);
    }

    /// What the device plays.
    pub fn format(&self) -> Format {
        self.format
    }

    /// The level the ring is kept at, in frames of the device.
    pub fn target(&self) -> f64 {
        self.target
    }

    /// Frames on the ring now.
    pub fn held(&self) -> usize {
        let free = self.ring.slots() / self.format.channels;
        self.room - free
    }

    /// The reading end of the ring, once it holds the level it is kept at:
    /// the device starts with it then, and not with an underrun. Given once.
    pub fn ready(&mut self) -> Option<Feed> {
        if self.feed.is_some() && self.held() as f64 >= self.target {
            return self.feed.take();
        }
        None
    }

    /// Whether the device was given its feed.
    pub fn started(&self) -> bool {
        self.feed.is_none()
    }

    /// How much faster the device's clock runs than the main one's, as the
    /// engine has learnt it, in parts in a million.
    pub fn drift_ppm(&self) -> f64 {
        self.drift * 1e6
    }

    /// Put one block of the patch on the ring: `from` as the bus has it,
    /// `channels` a frame, `frames` frames (a bus that got less is silent
    /// for the rest). `gain` is how loud it is there, 0 for silence.
    /// `since_called` is how long ago the device last took a period, as
    /// its callback says ([`Stats::since_called`]).
    pub fn push(
        &mut self,
        from: &[f32],
        channels: usize,
        frames: usize,
        gain: f32,
        since_called: Option<Duration>,
    ) {
        let channels = channels.max(1);
        let from_level = self.level.unwrap_or(gain);
        let step = (gain - from_level) / frames.max(1) as f32;
        for n in 0..frames {
            let left = from.get(n * channels).copied().unwrap_or(0.0);
            let right = match channels {
                1 => left,
                _ => from.get(n * channels + 1).copied().unwrap_or(0.0),
            };
            let gain = from_level + step * (n + 1) as f32;
            self.history.extend_from_slice(&[left * gain, right * gain]);
        }
        self.level = Some(gain);
        let made = self.history.len() - 2 * frames;
        (self.seam).pass(&mut self.history[made..], 2, self.rate as f32);
        self.resample();
        let made = self.stereo.len() / 2;
        self.laid.clear();
        self.laid.resize(made * self.format.channels, 0.0);
        let channels = self.format.channels;
        self.laid.fill(0.0);
        sound::lay_out_at(&self.stereo, 2, &mut self.laid, channels, self.first);
        if self.laid.iter().any(|s| s.abs() > sound::silence_at(gain)) {
            let ring = Duration::from_secs_f64(self.target / self.format.rate as f64);
            let until = Instant::now() + sound::QUIET_AFTER + ring;
            self.quiet_at = Some(self.quiet_at.map_or(until, |at| at.max(until)));
        }
        // Held up: what was made meanwhile is left out until the ring is
        // back near its level, rather than heard that much later for good.
        let far = (self.format.rate as f64 / 10.0).max(4.0 * self.band);
        if self.started() && self.held() as f64 > self.target + far {
            self.skipped += made as u64;
        } else if let Ok(chunk) = self.ring.write_chunk_uninit(self.laid.len()) {
            chunk.fill_from_iter(self.laid.iter().copied());
        } else {
            self.dropped += made as u64;
        }
        if self.started() {
            self.follow(made, since_called);
        }
    }

    /// Resample what waits in `history` into `stereo`, at the device's rate
    /// with the correction now: four-point Hermite between the frames.
    fn resample(&mut self) {
        self.stereo.clear();
        // Frames of the patch a frame of the device moves on by.
        let step = self.rate as f64 / (self.format.rate as f64 * (1.0 + self.fix));
        let frames = self.history.len() / 2;
        let h = &self.history;
        while (self.at as usize) + 2 < frames {
            let i = self.at as usize;
            let t = (self.at - i as f64) as f32;
            for side in 0..2 {
                let y = |k: usize| h[k * 2 + side];
                let (a, b, c, d) = (y(i - 1), y(i), y(i + 1), y(i + 2));
                // Catmull-Rom: through b at 0 and c at 1, so a frame that
                // falls on a frame of the patch is that frame.
                let c1 = 0.5 * (c - a);
                let c2 = a - 2.5 * b + 2.0 * c - 0.5 * d;
                let c3 = 0.5 * (d - a) + 1.5 * (b - c);
                self.stereo.push(((c3 * t + c2) * t + c1) * t + b);
            }
            self.at += step;
        }
        // Keep the frame before the next one, and what comes after.
        let keep_from = (self.at as usize).saturating_sub(1).min(frames);
        self.history.drain(..keep_from * 2);
        self.at -= keep_from as f64;
    }

    /// Measure the ring after a block of `made` frames and decide how much
    /// faster or slower to write it from the next block on.
    ///
    /// The device takes a period at a time, so what the ring holds drops by
    /// a period at once; measured at moments the main device's clock sets,
    /// it would stay put for seconds and then jump, as the two clocks'
    /// periods slide past each other. So what the device has played of its
    /// last period since it took it is counted as gone too: the level is
    /// then as smooth as the two clocks.
    fn follow(&mut self, made: usize, since_called: Option<Duration>) {
        let rate = self.format.rate as f64;
        let playing = since_called.map_or(0.0, |since| {
            (since.as_secs_f64() * rate).min(self.format.period as f64)
        });
        let held = self.held() as f64 - playing;
        let alpha = (made as f64 / (SMOOTHING_SECONDS * rate)).min(1.0);
        let smooth = self.smooth.map_or(held, |s| s + (held - s) * alpha);
        self.smooth = Some(smooth);
        let off = smooth - self.target;
        // Within the spread the periods of the two devices meet in, the
        // level is where it should be.
        let beyond = off.signum() * (off.abs() - self.band).max(0.0);
        let seconds = made as f64 / rate;
        self.drift -= beyond * seconds / (rate * LEARN_SECONDS * LEARN_SECONDS);
        self.drift = self.drift.clamp(-MOST_DRIFT, MOST_DRIFT);
        let fix = self.drift - beyond / (FOLLOW_SECONDS * rate);
        self.fix = fix.clamp(-MOST_DRIFT, MOST_DRIFT);
    }

    /// Whether sound above [`sound::SILENCE`] was put on the ring lately.
    pub fn sounding(&self) -> bool {
        self.quiet_at.is_some_and(|at| Instant::now() < at)
    }

    /// The fields of the `route` line for a device that plays: its format,
    /// latency and counts.
    fn describe(&self) -> String {
        let f = &self.format;
        let s = &self.stats;
        format!(
            "rate={} channels={} period={} latency_ms={:.1} played={} underruns={} silent={} \
             dropped={} skipped={} drift_ppm={:.0} sounding={}",
            f.rate,
            f.channels,
            f.period,
            self.smooth.unwrap_or(self.target) * 1000.0 / f.rate as f64,
            s.played.load(Ordering::Relaxed),
            s.underruns.load(Ordering::Relaxed),
            s.silent.load(Ordering::Relaxed),
            self.dropped,
            self.skipped,
            self.drift_ppm(),
            if self.sounding() { "yes" } else { "no" },
        )
    }
}

/// The feeds the engine gives a side device's thread, each for the
/// opening of its number (`Heard::Opened`): a ring made with the thread,
/// so that giving one takes no lock, makes no memory and wakes nobody.
/// A feed for an opening before is let go on the thread.
type Feeds = rtrb::RingBuffer<(u64, Feed)>;
/// How many feeds can wait for the thread: one an opening, and it opens
/// one device at a time.
const FEEDS: usize = 4;

/// What a side device's thread tells the engine.
enum Heard {
    /// The device is open, as the opening of this number, and plays this.
    Opened(u64, Format),
    /// It could not be opened, or did not start: it is looked for again.
    Failed(String),
    /// It went away: it is looked for again.
    Lost,
    /// What the device said went wrong.
    Problem(String),
}

/// Open a side device by the name the engine listed, whole: at the patch's
/// rate when it plays at it, else at its own.
fn open_side(name: &str, latency_ms: f32, rate: u32) -> Result<Box<dyn Sink>, String> {
    open_side_by(sound::open_beside, name, latency_ms, rate)
}

/// [`open_side`] with `open` for [`sound::open_beside`].
fn open_side_by(
    open: impl Fn(&sound::Settings, u32) -> Result<Box<dyn Sink>, String>,
    name: &str,
    latency_ms: f32,
    rate: u32,
) -> Result<Box<dyn Sink>, String> {
    let mut settings = sound::Settings {
        device: Some(name.to_string()),
        latency_ms,
        rate: Some(rate),
        capture: None,
        muted: false,
    };
    let device = open(&settings, rate).or_else(|_| {
        settings.rate = None;
        open(&settings, rate)
    })?;
    // A sound card is found by a part of its name when none has the whole
    // of it: a route plays on the device it names or on none, also when it
    // is looked for again or taken up at the start.
    if device.name() != name {
        return Err(format!("there is no sound device '{name}' now"));
    }
    Ok(device)
}

/// The life of one side device, on a thread of its own: open it, start it
/// when the engine gives it a full ring, look whether it is still there,
/// and when it is not, look for it again every second. Ends when told
/// (`end`, or its sender let go), fading what it plays out first.
fn run_device(
    name: String,
    latency_ms: f32,
    rate: u32,
    end: Receiver<()>,
    mut feeds: rtrb::Consumer<(u64, Feed)>,
    said: Sender<Heard>,
) {
    let mut sink: Option<Box<dyn Sink>> = None;
    let mut stats: Option<Arc<Stats>> = None;
    let mut opened = 0;
    let mut last_failure: Option<String> = None;
    let mut looked = Instant::now();
    // A device that stays away for one reason is said once.
    let fail = |why: String, last: &mut Option<String>, said: &Sender<Heard>| {
        if last.as_deref() != Some(why.as_str()) {
            let _ = said.send(Heard::Failed(why.clone()));
        }
        *last = Some(why);
    };
    loop {
        let Some(device) = sink.as_mut() else {
            match open_side(&name, latency_ms, rate) {
                Ok(device) => {
                    opened += 1;
                    // The engine hears this opening fail too, whatever the
                    // last failure was: it plays nothing until it starts.
                    last_failure = None;
                    if said.send(Heard::Opened(opened, device.format())).is_err() {
                        return;
                    }
                    sink = Some(device);
                    looked = Instant::now();
                }
                Err(why) => {
                    fail(why, &mut last_failure, &said);
                    match end.recv_timeout(AGAIN) {
                        Err(RecvTimeoutError::Timeout) => {}
                        Ok(()) | Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            }
            continue;
        };
        // Until it starts, the feed is looked for often: the engine gives
        // it as soon as the ring holds its level.
        let wait = if stats.is_some() { LOOK } else { FEED_LOOK };
        if !matches!(end.recv_timeout(wait), Err(RecvTimeoutError::Timeout)) {
            if let Some(stats) = &stats {
                stats.fade.store(true, Ordering::Release);
                let until = Instant::now() + sound::PLAY_OUT;
                while !stats.played_out.load(Ordering::Acquire) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
            let _ = device.stop();
            return;
        }
        let mut given = None;
        while let Ok((number, feed)) = feeds.pop() {
            if number == opened && stats.is_none() {
                given = Some(feed);
            }
        }
        if let Some(feed) = given {
            let counted = feed.stats();
            match device.start(feed) {
                Ok(()) => {
                    stats = Some(counted);
                    last_failure = None;
                }
                Err(why) => {
                    let _ = device.stop();
                    sink = None;
                    fail(why, &mut last_failure, &said);
                    std::thread::sleep(AGAIN);
                    continue;
                }
            }
        }
        if looked.elapsed() < LOOK {
            continue;
        }
        looked = Instant::now();
        for problem in device.problems() {
            let _ = said.send(Heard::Problem(problem));
        }
        if device.lost() {
            let _ = device.stop();
            (sink, stats) = (None, None);
            if said.send(Heard::Lost).is_err() {
                return;
            }
            std::thread::sleep(AGAIN);
        }
    }
}

/// Where a side device is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Being opened, or its ring being filled.
    Opening,
    /// Playing.
    Playing,
    /// Not there, or it did not start: looked for every second.
    Away,
}

impl State {
    fn word(self) -> &'static str {
        match self {
            State::Opening => "opening",
            State::Playing => "playing",
            State::Away => "away",
        }
    }
}

/// One side device, on the engine's side.
struct Side {
    name: String,
    /// Tells the thread to end; letting it go does too.
    end: Sender<()>,
    feeds: rtrb::Producer<(u64, Feed)>,
    heard: Receiver<Heard>,
    thread: Option<std::thread::JoinHandle<()>>,
    lane: Option<Lane>,
    /// The number of the opening the lane is for.
    opened: u64,
    state: State,
    /// What was said of its last failure, until it plays: a device that
    /// opens and does not start again for one reason is said once.
    failure: Option<String>,
    /// Whether it went away since it last played: it is said to be back
    /// when it plays again.
    gone: bool,
    /// How loud its card is played.
    gain: f32,
}

impl Side {
    fn open(name: &str, latency_ms: f32, rate: u32) -> Side {
        let (end, ended) = mpsc::channel();
        let (feeds, given) = Feeds::new(FEEDS);
        let (says, heard) = mpsc::channel();
        let device = name.to_string();
        let thread = std::thread::Builder::new()
            .name("oj side device".into())
            .spawn(move || run_device(device, latency_ms, rate, ended, given, says));
        let (thread, state) = match thread {
            Ok(thread) => (Some(thread), State::Opening),
            Err(_) => (None, State::Away),
        };
        Side {
            name: name.to_string(),
            end,
            feeds,
            heard,
            thread,
            lane: None,
            opened: 0,
            state,
            failure: None,
            gone: false,
            gain: 1.0,
        }
    }

    /// Fade out and stop, on its own thread: the engine does not wait.
    fn quit(&mut self) -> Option<std::thread::JoinHandle<()>> {
        let _ = self.end.send(());
        self.thread.take()
    }
}

/// The side devices of a served patch and the nodes routed to them.
pub struct Sides {
    /// The device each routed node was asked to play on, by node.
    routes: BTreeMap<String, String>,
    sides: Vec<Side>,
    /// The other outputs of the card the patch plays on that nodes are routed
    /// to, and the first of each two, from 0. They are no devices of their
    /// own: the card plays them in the same block as the main two.
    own: Vec<(String, usize)>,
    /// The device the main output plays on: a node routed to it is heard
    /// on the main output.
    main: Option<String>,
    rate: u32,
    latency_ms: f32,
    main_period: usize,
    main_channels: usize,
    changed: bool,
}

impl Sides {
    /// No routes yet, for a patch at `rate`.
    pub fn new(rate: u32) -> Sides {
        Sides {
            routes: BTreeMap::new(),
            sides: Vec::new(),
            own: Vec::new(),
            main: None,
            rate,
            latency_ms: sound::LATENCY_MS,
            main_period: 0,
            main_channels: 0,
            changed: false,
        }
    }

    /// Whether a node is routed or a side device is open: with neither,
    /// nothing here needs to follow the main output.
    pub fn in_use(&self) -> bool {
        !self.routes.is_empty() || !self.sides.is_empty()
    }

    /// The routes asked for, by node.
    pub fn routes(&self) -> &BTreeMap<String, String> {
        &self.routes
    }

    /// Route `node` to `device`, or back to the main output with `None`.
    /// It returns whether anything changed.
    pub fn set(&mut self, node: &str, device: Option<String>) -> bool {
        let was = match device {
            Some(device) => self.routes.insert(node.to_string(), device.clone()) != Some(device),
            None => self.routes.remove(node).is_some(),
        };
        if was {
            self.place();
        }
        was
    }

    /// Follow the main output, which plays on `main` (none when the patch
    /// is not played), with this rate, latency and format.
    /// It makes no memory unless the main output moved.
    pub fn follow_main(&mut self, main: Option<&str>, rate: u32, latency_ms: f32, plays: Format) {
        let period = plays.period;
        self.main_channels = plays.channels;
        // A side device is opened again for another latency, for other
        // bursts of the main device, or for the patch at another rate: its
        // ring is sized for them all.
        let reopen =
            latency_ms != self.latency_ms || period != self.main_period || rate != self.rate;
        let moved = main != self.main.as_deref();
        if moved {
            self.main = main.map(str::to_string);
        }
        self.main_period = period;
        self.latency_ms = latency_ms;
        self.rate = rate;
        if reopen {
            self.let_go();
        }
        if reopen || moved {
            self.place();
        }
    }

    /// Open the side devices the routes need and let go of the others.
    fn place(&mut self) {
        let Some(main) = self.main.clone() else {
            // Nothing is played: no side device either.
            self.let_go();
            return;
        };
        let card = sound::pair(&main).0;
        self.own.clear();
        let mut wanted: Vec<&String> = Vec::new();
        for device in self.routes.values().filter(|device| **device != main) {
            let (of, first) = sound::pair(device);
            if of != card {
                wanted.push(device);
            } else if !self.own.iter().any(|(_, at)| *at == first) {
                self.own.push((device.clone(), first));
            }
        }
        let mut kept = Vec::new();
        for mut side in self.sides.drain(..) {
            if wanted.contains(&&side.name) {
                kept.push(side);
            } else {
                side.quit();
            }
        }
        for device in wanted {
            if !kept.iter().any(|s| s.name == *device) {
                kept.push(Side::open(device, self.latency_ms, self.rate));
            }
        }
        self.sides = kept;
        self.changed = true;
    }

    /// Let every side device go: they fade out on their own threads.
    pub fn let_go(&mut self) {
        self.own.clear();
        for mut side in self.sides.drain(..) {
            side.quit();
        }
    }

    /// Let every side device go and wait for each to fade out and stop:
    /// when the service ends.
    pub fn end(&mut self) {
        for thread in self.quit() {
            let _ = thread.join();
        }
    }

    /// Let every side device go, and have the threads on which they fade out
    /// and stop, to wait for.
    pub fn quit(&mut self) -> Vec<std::thread::JoinHandle<()>> {
        self.own.clear();
        let mut sides = std::mem::take(&mut self.sides);
        sides.iter_mut().filter_map(Side::quit).collect()
    }

    /// The bus of each node routed to a side device or to other outputs of the
    /// main card, by node id, and how
    /// many buses there are: for [`crate::sandbox::Sandbox::route`].
    pub fn buses(&self) -> (std::collections::HashMap<String, usize>, usize) {
        let names = (self.sides.iter().map(|side| &side.name)).chain(self.own.iter().map(|o| &o.0));
        let at = |device: &String| names.clone().position(|name| name == device);
        let routes = (self.routes.iter())
            .filter_map(|(node, device)| Some((node.clone(), at(device)?)))
            .collect();
        (routes, self.sides.len() + self.own.len())
    }

    /// What nodes play on other outputs of the main card, of all `buses`: the
    /// first of each two outputs, from 0, and the bus with its `channels`.
    pub fn on_main<'a>(
        &'a self,
        buses: &'a [Vec<f32>],
        channels: usize,
    ) -> impl Iterator<Item = (usize, &'a [f32], usize)> + 'a {
        let own = buses.iter().skip(self.sides.len());
        (self.own.iter().zip(own)).map(move |((_, first), bus)| (*first, bus.as_slice(), channels))
    }

    /// Whether which nodes go to which bus changed since this was asked.
    pub fn take_placed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }

    /// Put one block of each bus on its device's ring: `channels` a frame.
    /// A device that is not playing gets nothing: its nodes are silent.
    pub fn push(&mut self, buses: &[Vec<f32>], channels: usize, frames: usize, muted: bool) {
        for (side, bus) in self.sides.iter_mut().zip(buses) {
            let Some(lane) = side.lane.as_mut() else {
                continue;
            };
            let since = lane.stats.since_called();
            let gain = if muted { 0.0 } else { side.gain };
            lane.push(bus, channels, frames, gain, since);
            if let Some(feed) = lane.ready() {
                // Never full: one feed an opening, taken within a few ms.
                let _ = side.feeds.push((side.opened, feed));
            }
        }
    }

    /// Play each device as loud as its card is to be played.
    pub fn turn(&mut self, gain_of: impl Fn(&str) -> f32) {
        for side in &mut self.sides {
            side.gain = gain_of(&side.name);
        }
    }

    /// The next block comes from another engine ([`sound::Sound::swapped`]).
    pub fn swapped(&mut self) {
        let lanes = self.sides.iter_mut().filter_map(|side| side.lane.as_mut());
        lanes.for_each(|lane| lane.seam.changed());
    }

    /// Hear the side devices' threads: lines to say to every client, and
    /// whether what `audio` says of them changed.
    pub fn news(&mut self) -> (Vec<String>, bool) {
        let mut lines = Vec::new();
        let mut changed = false;
        let (rate, main_period) = (self.rate, self.main_period);
        for side in &mut self.sides {
            loop {
                let heard = match side.heard.try_recv() {
                    Ok(heard) => heard,
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        if side.state != State::Away {
                            (side.state, side.lane, changed) = (State::Away, None, true);
                            side.gone = true;
                        }
                        break;
                    }
                };
                match heard {
                    Heard::Opened(number, format) => {
                        let mut lane = Lane::new(format, rate, main_period);
                        lane.first = sound::pair(&side.name).1;
                        side.lane = Some(lane);
                        side.opened = number;
                        side.state = State::Opening;
                        changed = true;
                    }
                    // Said once: not again while it stays away.
                    Heard::Failed(_) if side.state == State::Away => {}
                    Heard::Failed(why) => {
                        if side.failure.as_deref() != Some(why.as_str()) {
                            lines.push(format!(
                                "problem the sound device {:?}: {why}: what is routed to it is \
                                 silent until it plays",
                                side.name
                            ));
                            side.failure = Some(why);
                        }
                        (side.state, side.lane, changed) = (State::Away, None, true);
                        side.gone = true;
                    }
                    Heard::Lost => {
                        lines.push(format!(
                            "problem the sound device {:?} was lost: what is routed to it is \
                             silent until it is back",
                            side.name
                        ));
                        (side.state, side.lane, changed) = (State::Away, None, true);
                        side.gone = true;
                    }
                    Heard::Problem(problem) => {
                        lines.push(format!(
                            "problem the sound device {:?}: {problem}",
                            side.name
                        ));
                    }
                }
            }
            let started = side.lane.as_ref().is_some_and(Lane::started);
            if side.state == State::Opening && started {
                // Back once it plays, not when it opens: one that opens
                // and does not start is not back.
                if side.gone {
                    lines.push(format!("problem the sound device {:?} is back", side.name));
                }
                side.state = State::Playing;
                (side.failure, side.gone) = (None, false);
                changed = true;
            }
        }
        (lines, changed)
    }

    /// The `route` lines `audio` answers, one for each routed node: the
    /// device asked for and where it is, and for one that plays, its
    /// format, latency and counts.
    pub fn describe(&self) -> Vec<String> {
        (self.routes.iter())
            .map(|(node, device)| {
                let head = format!("route {node} device={device:?}");
                if self.main.as_ref() == Some(device) {
                    return format!("{head} state=main");
                }
                if let Some((_, first)) = self.own.iter().find(|(name, _)| name == device) {
                    let there = first + 1 < self.main_channels;
                    let state = if there { State::Playing } else { State::Away };
                    return format!("{head} state={}", state.word());
                }
                let Some(side) = self.sides.iter().find(|s| s.name == *device) else {
                    return format!("{head} state=off");
                };
                match (&side.lane, side.state) {
                    (Some(lane), State::Playing) => {
                        format!("{head} state=playing {}", lane.describe())
                    }
                    (_, state) => format!("{head} state={}", state.word()),
                }
            })
            .collect()
    }

    /// Whether a side device sounded lately.
    pub fn sounding(&self) -> bool {
        let lanes = self.sides.iter().filter_map(|s| s.lane.as_ref());
        lanes.clone().any(Lane::sounding)
    }
}

impl Drop for Sides {
    fn drop(&mut self) {
        self.end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A side device played in simulated time: the engine makes a block of
    /// the patch each time the main device, at `rate`, has taken one, and
    /// the side device, at its own rate and `speed`, takes a period each
    /// time its clock says. A sine of `hz` is played. What the device took
    /// comes back, with the lane.
    // The sine played is only measured, never heard: the platform's sine
    // is close enough.
    #[allow(clippy::disallowed_methods)]
    fn simulate(rate: u32, side_rate: u32, speed: f64, seconds: f64, hz: f64) -> (Lane, Vec<f32>) {
        let main = Format::new(rate, 2, sound::LATENCY_MS);
        let side = Format::new(side_rate, 2, sound::LATENCY_MS);
        let mut lane = Lane::new(side, rate, main.period);
        let mut feed = None;
        let mut heard = Vec::new();
        let mut buffer = vec![0.0f32; side.period * side.channels];
        let (mut made, mut next_main, mut next_side) = (0u64, 0.0f64, 0.0f64);
        let mut called: Option<f64> = None;
        let main_each = main.period as f64 / rate as f64;
        let side_each = side.period as f64 / side_rate as f64 / speed;
        let mut block = vec![0.0f32; BLOCK * 2];
        while next_main.min(next_side) < seconds {
            if next_main <= next_side {
                // The main device took a period: the engine makes as many
                // blocks as fit in it.
                for _ in 0..main.period / BLOCK {
                    for (n, frame) in block.chunks_mut(2).enumerate() {
                        let t = (made + n as u64) as f64 / rate as f64;
                        let s = (std::f64::consts::TAU * hz * t).sin() as f32 * 0.5;
                        frame.fill(s);
                    }
                    made += BLOCK as u64;
                    let since = called.map(|at| Duration::from_secs_f64(next_main - at));
                    lane.push(&block, 2, BLOCK, 1.0, since);
                    if let Some(f) = lane.ready() {
                        feed = Some(f);
                    }
                }
                next_main += main_each;
            } else {
                if let Some(feed) = feed.as_mut() {
                    feed.fill(&mut buffer, |s| s);
                    heard.extend(buffer.chunks(2).map(|f| f[0]));
                    called = Some(next_side);
                }
                next_side += side_each;
            }
        }
        (lane, heard)
    }

    fn underruns(lane: &Lane) -> u64 {
        lane.stats.underruns.load(Ordering::Relaxed)
    }

    /// The largest step from one sample to the next: a gap or a jump
    /// stands out against a sine's steady slope.
    fn largest_step(samples: &[f32]) -> f32 {
        samples
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max)
    }

    /// The frequency of a sine, by its crossings of zero upwards.
    fn frequency(samples: &[f32], rate: u32) -> f64 {
        let ups: Vec<usize> = (1..samples.len())
            .filter(|&n| samples[n - 1] < 0.0 && samples[n] >= 0.0)
            .collect();
        let (first, last) = (ups[0], ups[ups.len() - 1]);
        (ups.len() - 1) as f64 * rate as f64 / (last - first) as f64
    }

    #[test]
    fn a_device_at_another_rate_hears_the_sine_at_its_pitch_without_a_gap() {
        let (lane, heard) = simulate(48_000, 44_100, 1.0, 10.0, 441.0);
        assert_eq!(underruns(&lane), 0);
        assert_eq!((lane.dropped, lane.skipped), (0, 0));
        // Past the first second, in which the clock is learnt.
        let settled = &heard[44_100..];
        let hz = frequency(settled, 44_100);
        assert!((hz - 441.0).abs() < 0.2, "{hz}");
        // A sine of 441 Hz at 0.5 moves by at most 0.0315 a sample at
        // 44.1 kHz: a gap or a jump would be far more.
        let step = largest_step(settled);
        assert!(step < 0.035, "{step}");
    }

    #[test]
    fn a_faster_or_slower_clock_is_learnt_and_followed_without_underruns() {
        // A small drift moves the level slowly, and is learnt once it has
        // moved it out of the spread the two periods meet in: later.
        let cases = [
            (96_000, 2000.0, 30.0),
            (48_000, -2000.0, 30.0),
            (44_100, 100.0, 240.0),
        ];
        for (side_rate, ppm, seconds) in cases {
            let speed = 1.0 + ppm / 1e6;
            let (lane, heard) = simulate(48_000, side_rate, speed, seconds, 440.0);
            let learnt = lane.drift_ppm();
            // Learnt to a tenth, or to 30 parts in a million for a small
            // drift, whose level sits at the edge of the spread.
            let close = (ppm.abs() * 0.1).max(30.0);
            assert!((learnt - ppm).abs() < close, "{ppm}: learnt {learnt}");
            assert_eq!(underruns(&lane), 0, "{ppm}");
            assert_eq!((lane.dropped, lane.skipped), (0, 0), "{ppm}");
            // The level is held near where it should be, not run up or down.
            let off = lane.smooth.unwrap() - lane.target();
            assert!(off.abs() < 3.0 * lane.band, "{ppm}: {off}");
            // Heard at its pitch, the drift of the side's clock taken out:
            // the device plays a sine of 440 Hz at its own rate.
            let settled = &heard[side_rate as usize * 5..];
            let hz = frequency(settled, side_rate) * speed;
            assert!((hz - 440.0).abs() < 0.3, "{ppm}: {hz}");
            assert!(largest_step(settled) < 0.04, "{ppm}");
        }
    }

    #[test]
    #[allow(clippy::disallowed_methods)]
    fn one_clock_and_one_rate_passes_every_frame_as_it_was_made() {
        let (lane, heard) = simulate(48_000, 48_000, 1.0, 5.0, 300.0);
        assert_eq!(lane.drift_ppm(), 0.0);
        assert_eq!(underruns(&lane), 0);
        // The device starts with the patch's first frame and every frame it
        // plays is the patch's own, as it was made: nothing interpolated.
        let rate = 48_000.0;
        let sine = |n: usize| {
            let t = n as f64 / rate;
            (std::f64::consts::TAU * 300.0 * t).sin() as f32 * 0.5
        };
        let wrong = (0..heard.len()).filter(|&n| heard[n] != sine(n)).count();
        assert_eq!(wrong, 0);
    }

    #[test]
    fn a_muted_side_fades_to_silence_and_back() {
        let format = Format::new(48_000, 2, sound::LATENCY_MS);
        let mut lane = Lane::new(format, 48_000, 256);
        let loud = vec![0.5f32; BLOCK * 2];
        lane.push(&loud, 2, BLOCK, 1.0, None);
        lane.push(&loud, 2, BLOCK, 0.0, None);
        lane.push(&loud, 2, BLOCK, 0.0, None);
        let mut feed = lane.feed.take().unwrap();
        let mut out = vec![0.0f32; BLOCK * 6];
        feed.fill(&mut out, |s| s);
        let left: Vec<f32> = out.chunks(2).map(|f| f[0]).collect();
        // Full, then a ramp down over a block with no jump, then silence.
        assert!(left[10..60].iter().all(|s| (*s - 0.5).abs() < 1e-6));
        assert!(largest_step(&left[..BLOCK * 2]) < 0.02);
        assert!(left[BLOCK * 2..BLOCK * 3 - 4]
            .iter()
            .all(|s| s.abs() < 1e-6));
    }

    #[test]
    fn a_block_that_does_not_fit_is_left_out_whole() {
        let format = Format::new(48_000, 2, sound::LATENCY_MS);
        let mut lane = Lane::new(format, 48_000, 256);
        let loud = vec![0.25f32; BLOCK * 2];
        for _ in 0..lane.room / BLOCK + 4 {
            lane.push(&loud, 2, BLOCK, 1.0, None);
        }
        // Every block was written whole or left out whole: no part of one
        // is on the ring, and the ring is as full as whole blocks make it.
        assert!(lane.dropped > 0);
        assert_eq!(lane.dropped % BLOCK as u64, 0);
        assert!(lane.held() <= lane.room && lane.held() + BLOCK > lane.room);
    }

    /// A device of this name, as a sound system would open it.
    struct Named(String);

    impl Sink for Named {
        fn name(&self) -> &str {
            &self.0
        }
        fn format(&self) -> Format {
            Format::new(48_000, 2, sound::LATENCY_MS)
        }
        fn start(&mut self, _: Feed) -> Result<(), String> {
            Ok(())
        }
        fn stop(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    #[test]
    fn a_side_device_is_opened_by_its_whole_name_or_not_at_all() {
        // A sound system that, as cards are found by a part of their name,
        // opens "USB Headphones" for "Headphones" once that is unplugged.
        let near = |_: &sound::Settings, _: u32| -> Result<Box<dyn Sink>, String> {
            Ok(Box::new(Named("USB Headphones".into())))
        };
        let refused = open_side_by(near, "Headphones", 40.0, 48_000).err();
        assert!(
            refused
                .as_deref()
                .is_some_and(|e| e.contains("'Headphones'")),
            "{refused:?}"
        );
        let exact = |settings: &sound::Settings, _: u32| -> Result<Box<dyn Sink>, String> {
            Ok(Box::new(Named(settings.device.clone().unwrap())))
        };
        let opened = open_side_by(exact, "Headphones", 40.0, 48_000).ok();
        assert_eq!(
            opened.map(|d| d.name().to_string()).as_deref(),
            Some("Headphones")
        );
    }

    #[test]
    fn a_device_that_opens_again_and_again_does_not_start_is_said_away_each_time() {
        std::env::set_var(sound::TEST_DEVICES, "1");
        let (end, ended) = mpsc::channel();
        let (mut give, feeds) = Feeds::new(FEEDS);
        let (says, heard) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            run_device(sound::UNSTARTABLE.into(), 40.0, 48_000, ended, feeds, says)
        });
        // Each opening is given its feed, as the engine gives one when the
        // ring is full; it never starts.
        let mut said = Vec::new();
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until && said.iter().filter(|s| **s == "opened").count() < 3 {
            match heard.recv_timeout(Duration::from_millis(50)) {
                Ok(Heard::Opened(number, format)) => {
                    let mut lane = Lane::new(format, 48_000, format.period);
                    give.push((number, lane.feed.take().unwrap())).unwrap();
                    said.push("opened");
                }
                Ok(Heard::Failed(_)) => said.push("failed"),
                Ok(Heard::Lost) => said.push("lost"),
                Ok(Heard::Problem(_)) | Err(_) => {}
            }
        }
        // The last opening's failure too.
        if let Ok(Heard::Failed(_)) = heard.recv_timeout(Duration::from_secs(1)) {
            said.push("failed");
        }
        end.send(()).unwrap();
        thread.join().unwrap();
        assert_eq!(said, ["opened", "failed"].repeat(3));
    }

    #[test]
    fn a_failure_said_again_puts_the_device_away_and_is_said_once() {
        let format = Format::new(48_000, 2, sound::LATENCY_MS);
        let (end, _ended) = mpsc::channel();
        let (feeds, _given) = Feeds::new(FEEDS);
        let (says, heard) = mpsc::channel();
        let mut sides = Sides::new(48_000);
        sides.sides.push(Side {
            name: "Headphones".into(),
            end,
            feeds,
            heard,
            thread: None,
            lane: None,
            opened: 0,
            state: State::Opening,
            failure: None,
            gone: false,
            gain: 1.0,
        });
        let mut problems = 0;
        for number in 1..=3 {
            says.send(Heard::Opened(number, format)).unwrap();
            problems += sides.news().0.len();
            assert_eq!(sides.sides[0].state, State::Opening);
            says.send(Heard::Failed("it does not start".into()))
                .unwrap();
            let (lines, changed) = sides.news();
            assert!(changed);
            assert_eq!(sides.sides[0].state, State::Away);
            assert!(sides.sides[0].lane.is_none());
            problems += lines.len();
        }
        assert_eq!(problems, 1, "said once while it stays away for one reason");
        // It opens and plays: back, and said so once.
        says.send(Heard::Opened(4, format)).unwrap();
        assert!(sides.news().0.is_empty(), "not back until it plays");
        sides.sides[0].lane.as_mut().unwrap().feed.take();
        let (lines, _) = sides.news();
        assert_eq!(lines, ["problem the sound device \"Headphones\" is back"]);
        assert_eq!(sides.sides[0].state, State::Playing);
    }

    #[test]
    fn a_patch_at_another_rate_gives_its_side_devices_rings_sized_for_it() {
        let mut sides = Sides::new(96_000);
        let plays = |rate| Format {
            period: 4096,
            ..Format::new(rate, 2, 40.0)
        };
        sides.follow_main(Some("Speakers"), 96_000, 40.0, plays(96_000));
        sides.set("click", Some("Headphones".into()));
        let side = Format::new(48_000, 2, 40.0);
        sides.sides[0].lane = Some(Lane::new(side, 96_000, 4096));
        // The main device plays the patch at 8 kHz now, in periods of as
        // many frames: eleven times as long.
        sides.follow_main(Some("Speakers"), 8_000, 40.0, plays(8_000));
        let fresh = Lane::new(side, 8_000, 4096);
        assert_eq!(sides.sides.len(), 1, "the route is kept");
        for lane in sides.sides.iter().filter_map(|s| s.lane.as_ref()) {
            assert_eq!((lane.target, lane.room), (fresh.target, fresh.room));
        }
    }

    #[test]
    fn other_outputs_of_the_main_card_play_in_its_own_block() {
        let mut sides = Sides::new(48_000);
        let four = Format::new(48_000, 4, 2.0);
        sides.follow_main(Some("M4 (USB)"), 48_000, 2.0, four);
        sides.set("drums", Some("M4 (USB) 3+4".into()));
        sides.set("bass", Some("M4 (USB) 3+4".into()));
        sides.set("main", Some("M4 (USB)".into()));
        assert!(sides.sides.is_empty(), "no device is opened twice");
        let (routes, buses) = sides.buses();
        assert_eq!((routes["drums"], routes["bass"], buses), (0, 0, 1));
        assert!(!routes.contains_key("main"));
        let bus = vec![vec![0.5, 0.25]];
        let on: Vec<_> = sides.on_main(&bus, 2).collect();
        assert_eq!(on, [(2, &[0.5, 0.25][..], 2)]);
        assert_eq!(
            sides.describe()[1],
            "route drums device=\"M4 (USB) 3+4\" state=playing"
        );
        // A card with two outputs only, as a stand-in has while it is away.
        sides.follow_main(
            Some("M4 (USB)"),
            48_000,
            2.0,
            Format {
                channels: 2,
                ..four
            },
        );
        assert!(sides.describe()[1].ends_with("state=away"));
        // The main output moved to 3 and 4: what was routed there is on it,
        // and 1 and 2 are the others now.
        sides.follow_main(Some("M4 (USB) 3+4"), 48_000, 2.0, four);
        assert!(sides.describe()[1].ends_with("state=main"));
        assert_eq!(sides.own, [("M4 (USB)".to_string(), 0)]);
    }

    #[test]
    fn routes_to_the_main_device_or_none_open_no_side_device() {
        let mut sides = Sides::new(48_000);
        sides.follow_main(Some("null"), 48_000, 40.0, Format::new(48_000, 2, 40.0));
        assert!(sides.set("click", Some("null".into())));
        assert!(!sides.set("click", Some("null".into())));
        assert_eq!(sides.buses().1, 0);
        assert_eq!(sides.describe(), ["route click device=\"null\" state=main"]);
        assert!(sides.set("click", None));
        assert!(sides.describe().is_empty());
        // Not played: a route is kept, and opens nothing.
        let mut quiet = Sides::new(48_000);
        quiet.set("click", Some("Headphones".into()));
        assert_eq!(quiet.buses().1, 0);
        assert_eq!(
            quiet.describe(),
            ["route click device=\"Headphones\" state=off"]
        );
    }
}
