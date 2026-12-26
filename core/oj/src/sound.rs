//! Live sound: the blocks a served patch makes, played on a sound card.
//!
//! The engine thread makes blocks ahead of time and puts them on a ring with
//! one writer and one reader ([`rtrb`]). The device's callback only takes
//! samples off that ring: it never locks, never allocates and never waits
//! for the engine. When the ring is empty it plays silence and counts it.
//!
//! The graph is not run in the callback. A block of the patch calls into
//! sandboxed kinds that are swapped while the patch is edited, a job holds
//! the engine for as long as it runs, and a rebuilt kind is compiled on the
//! engine thread. None of that may happen on the card's clock, so the engine
//! runs ahead by the latency asked for and the card plays what is ready.
//!
//! A [`Sink`] is where the sound goes: a sound card through `cpal` (behind
//! the `cpal` feature), or the null device, which takes sound at the rate a
//! card would and plays nothing. The null device is how this is tested on a
//! computer without a sound card.
//!
//! The boundary is a [`Feed`] and a [`Format`]: a sink pulls `period` frames
//! every period and must have them by [`Format::deadline`]. It is the same
//! for anything that takes the engine's sound a block at a time against a
//! clock, such as a plugin host in another process: that would be a sink
//! whose thread hands each period across to the host, and the ring the
//! other way (a source) would bring the host's sound back into the patch.
//!
//! A device that goes away, or a default device that changes under a patch
//! that plays on the default, is opened again with the same settings: the
//! engine makes a new ring for it and starts it once the ring is full.

use crate::cover::Cover;
use crate::late::{Gap, Late, Log, Wants};
use oj_wire::first;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use oj_core::level::Seam;
pub use oj_core::level::{clip, KNEE};

/// The name of the device that plays nothing.
pub const NULL: &str = "null";
/// With this set in the environment, `oj serve` also knows the devices
/// [`UNSTARTABLE`] and [`LOSING`], for tests of what happens when a device
/// opens and then does not start, or is lost; set to `slow`, listing the
/// devices also takes ten seconds; set to `late`, a served patch is held
/// [`LATE_START`] before it first fills the ring to its device, as an
/// engine is on a busy computer.
pub const TEST_DEVICES: &str = "OJ_TEST_DEVICES";
/// A device that opens and never starts, known with [`TEST_DEVICES`] only.
pub const UNSTARTABLE: &str = "null-unstartable";
/// A null device that is lost a third of a second after it starts, and
/// comes back when it is opened again, known with [`TEST_DEVICES`] only.
pub const LOSING: &str = "null-losing";
/// Null devices for tests of a node played on a device of its own, known
/// and listed with [`TEST_DEVICES`] only: each plays at its own rate on a
/// clock that runs as much faster or slower as it says, in parts in a
/// million, as two sound cards' clocks do.
pub const CLOCKED: [(&str, u32, f64); 3] = [
    ("null-44100", 44_100, 0.0),
    ("null-96000-fast", 96_000, 2000.0),
    ("null-48000-slow", 48_000, -2000.0),
];
/// A null device for tests, known and listed with [`TEST_DEVICES`] only,
/// that is plugged in while the file [`PLUG_FILE`] names is there: it
/// cannot be opened without it, and is lost when the file goes.
pub const PLUGGED: &str = "null-plug";
/// The environment variable that names the file [`PLUGGED`] needs.
pub const PLUG_FILE: &str = "OJ_TEST_PLUG";
/// The environment variable that names a folder for tests: a [`CLOCKED`]
/// device writes what it took there when it is let go, as `<name>.wav`.
pub const TEST_CAPTURES: &str = "OJ_TEST_CAPTURES";

/// Whether the devices for tests are known: [`TEST_DEVICES`] is set, or this
/// is a test of the library itself.
pub(crate) fn testing() -> bool {
    cfg!(test) || std::env::var_os(TEST_DEVICES).is_some()
}

/// Wait as long as the sound system of a test is to take to list its
/// devices: ten seconds when [`TEST_DEVICES`] says `slow`, else nothing.
pub fn wait_as_tests_ask() {
    if std::env::var(TEST_DEVICES).as_deref() == Ok("slow") {
        std::thread::sleep(Duration::from_secs(10));
    }
}

/// How long a served patch is held before it first fills the ring to its
/// device when [`TEST_DEVICES`] says `late`: more than an input at the
/// usual latency needs to start being read, less than the fill.
pub const LATE_START: Duration = Duration::from_millis(25);

/// Hold a served patch before it first fills the ring to its device, as
/// long as a test asks: [`LATE_START`] when [`TEST_DEVICES`] says `late`,
/// else not at all.
pub fn start_as_tests_ask() {
    if std::env::var(TEST_DEVICES).as_deref() == Ok("late") {
        std::thread::sleep(LATE_START);
    }
}
/// The latency when none is asked for, in milliseconds.
pub const LATENCY_MS: f32 = 40.0;
/// The shortest and longest latency that may be asked for, in milliseconds.
pub const LATENCY_RANGE: (f32, f32) = (1.0, 2000.0);
/// The lowest sample rate a device is opened at, and `--rate` takes.
pub const MIN_RATE: u32 = oj_render::MIN_RATE;
/// The highest: no sound system plays faster, and the ring for a latency
/// grows with the rate.
pub const MAX_RATE: u32 = oj_render::MAX_RATE;

/// The rate a patch runs at when nothing else says.
pub const RATE: u32 = 48_000;

/// Whether a device may be opened at `rate`: before anything is made for it.
fn playable(rate: u32) -> Result<(), String> {
    if (MIN_RATE..=MAX_RATE).contains(&rate) {
        Ok(())
    } else {
        Err(format!(
            "a sound device plays at {MIN_RATE} to {MAX_RATE} Hz, not {rate}"
        ))
    }
}
/// How long the old card takes to fade out when a client moves the patch
/// to another device, in seconds: short enough that it is played before
/// [`PLAY_OUT`], long enough not to click.
pub const FADE_SECONDS: f64 = 0.005;
/// The most the null device keeps for `--capture`, in seconds.
pub const CAPTURE_SECONDS: usize = 600;

/// What was asked for on the command line.
#[derive(Clone, Debug, Default)]
pub struct Settings {
    /// The device by name: `null`, `default`, or a name `oj devices` lists.
    /// `None` is the computer's default output.
    pub device: Option<String>,
    /// How far ahead of the card the engine runs, in milliseconds.
    pub latency_ms: f32,
    /// The sample rate the patch must run at. `None` takes the device's own.
    pub rate: Option<u32>,
    /// For the null device: write what it took to this WAV file at the end.
    pub capture: Option<PathBuf>,
    /// Start muted: the patch runs and the card is given silence until a
    /// client says `audio unmute`.
    pub muted: bool,
}

/// The shortest period a sound card is asked for at `rate`, in frames.
/// PipeWire, which plays the sound of most Linux computers, wakes a program
/// for 64 frames at 48 kHz and never for fewer. One that asked for less,
/// with a buffer of two such periods, writes once and is never woken again.
#[cfg(any(feature = "cpal", test))]
fn least_period(rate: u32) -> u32 {
    if cfg!(target_os = "linux") {
        (u64::from(rate) * 64).div_ceil(48_000).next_power_of_two() as u32
    } else {
        1
    }
}

/// What the device plays.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    /// Frames a second.
    pub rate: u32,
    /// Samples a frame.
    pub channels: usize,
    /// Frames the device asks for at a time, as far as it is known.
    pub period: usize,
    /// Frames the ring holds: how far the engine runs ahead.
    pub ahead: usize,
}

impl Format {
    /// The period and the ring for a latency at a rate: the ring holds the
    /// latency, and the device asks for about a quarter of it at a time.
    pub fn new(rate: u32, channels: usize, latency_ms: f32) -> Format {
        let latency = (latency_ms as f64 * rate as f64 / 1000.0).round() as usize;
        let quarter = (latency / 4).max(1);
        let period = (1usize << (usize::BITS - 1 - quarter.leading_zeros())).clamp(32, 4096);
        let ahead = latency.max(period + crate::BLOCK).div_ceil(crate::BLOCK) * crate::BLOCK;
        Format {
            rate,
            channels: channels.max(1),
            period,
            ahead,
        }
    }

    /// The format for a card whose periods are `range` frames, from the
    /// least to the most, when it says: the period is brought into the
    /// range, and the ring is sized again for that period.
    pub fn for_card(
        rate: u32,
        channels: usize,
        latency_ms: f32,
        range: Option<(u32, u32)>,
    ) -> Format {
        let asked = Format::new(rate, channels, latency_ms);
        let Some((least, most)) = range else {
            return asked;
        };
        let period = (asked.period as u32).clamp(least, most.max(least)) as usize;
        // The ring holds a whole period of the card and a block past it, so
        // that a callback never empties it: the thread that fills it is
        // woken by the callback, and has until the next one.
        let least = (period + crate::BLOCK).div_ceil(crate::BLOCK) * crate::BLOCK;
        let ahead = asked.ahead.max(least);
        Format {
            period,
            ahead,
            ..asked
        }
    }

    /// The latency the ring adds, in milliseconds.
    pub fn ahead_ms(&self) -> f64 {
        self.ahead as f64 * 1000.0 / self.rate as f64
    }

    /// How long a sink has for one period: the time it takes to play.
    pub fn deadline(&self) -> Duration {
        Duration::from_secs_f64(self.period as f64 / self.rate as f64)
    }
}

/// What the callback counts. Written by the callback, read by the engine.
#[derive(Debug)]
pub struct Stats {
    /// The moment `called_at` counts from.
    epoch: Instant,
    /// When the callback last took sound, in nanoseconds after `epoch`.
    /// With `played` it says which frame the card plays at any moment.
    pub called_at: AtomicU64,
    /// How long after that the first frame the callback has not taken is
    /// heard, in nanoseconds, as the card says. Written before `called_at`.
    pub later: AtomicU64,
    /// Frames of the patch the device played.
    pub played: AtomicU64,
    /// Times the device asked for more than was ready.
    pub underruns: AtomicU64,
    /// Frames of silence played for that.
    pub silent: AtomicU64,
    /// The longest run of silence, in frames.
    pub longest: AtomicU64,
    /// When the last silence began, as `called_at`, and how long after the
    /// callback before that was, in nanoseconds.
    dropped_at: AtomicU64,
    dropped_after: AtomicU64,
    /// Frames the callback asked for then, and last.
    dropped_asked: AtomicU64,
    asked: AtomicU64,
    /// Since when there is room on the ring, as `called_at`: the first
    /// callback after the engine last looked. None is 0.
    room_since: AtomicU64,
    /// A stand-in takes the sound: nobody hears what it misses, so that is
    /// not counted.
    unheard: AtomicBool,
    /// The thread that fills the ring, woken when there is room on it.
    pub maker: std::sync::OnceLock<std::thread::Thread>,
    /// Set by the engine when it lets the card go: the callback fades what
    /// it plays to silence over [`FADE_SECONDS`], then plays silence.
    pub fade: AtomicBool,
    /// Set by the callback once it has faded to silence.
    pub faded: AtomicBool,
    /// Set by the first callback after the one that faded: the device took
    /// the faded sound and asked for more, so stopping it now cuts nothing.
    pub played_out: AtomicBool,
}

impl Stats {
    /// How long ago the callback last took sound: none before it first did.
    pub fn since_called(&self) -> Option<Duration> {
        let called = self.called_at.load(Ordering::Acquire);
        let at = self.epoch + Duration::from_nanos(called);
        (called != 0).then(|| Instant::now().saturating_duration_since(at))
    }

    /// When the card last ran dry, how many frames it asked for, and how long
    /// after the time before.
    pub fn dropped(&self) -> (Instant, u64, Duration) {
        let [at, asked, after] = [&self.dropped_at, &self.dropped_asked, &self.dropped_after]
            .map(|n| n.load(Ordering::Relaxed));
        let at = self.epoch + Duration::from_nanos(at);
        (at, asked, Duration::from_nanos(after))
    }
}

impl Default for Stats {
    fn default() -> Stats {
        Stats {
            epoch: Instant::now(),
            called_at: AtomicU64::new(0),
            later: AtomicU64::new(0),
            played: AtomicU64::new(0),
            underruns: AtomicU64::new(0),
            silent: AtomicU64::new(0),
            longest: AtomicU64::new(0),
            dropped_at: AtomicU64::new(0),
            dropped_after: AtomicU64::new(0),
            dropped_asked: AtomicU64::new(0),
            asked: AtomicU64::new(0),
            room_since: AtomicU64::new(0),
            unheard: AtomicBool::new(false),
            maker: Default::default(),
            fade: AtomicBool::new(false),
            faded: AtomicBool::new(false),
            played_out: AtomicBool::new(false),
        }
    }
}

/// The reading end of the ring, which the device's callback owns.
pub struct Feed {
    ring: rtrb::Consumer<f32>,
    stats: Arc<Stats>,
    channels: usize,
    /// Frames of silence played in a row so far, and whether the last
    /// buffer had some.
    gap: u64,
    dry: bool,
    /// The level while the card fades out, and how much it falls a frame.
    gain: f32,
    step: f32,
    cover: Cover,
}

impl Feed {
    /// What its callback counts, which the engine reads.
    pub fn stats(&self) -> Arc<Stats> {
        self.stats.clone()
    }

    /// Say, before a buffer is filled, how long from now what comes after it
    /// is heard.
    pub fn heard_after(&self, later: Duration) {
        let later = later.as_nanos() as u64;
        self.stats.later.store(later, Ordering::Relaxed);
    }

    /// Fill a buffer of the device with what is ready, and the rest with
    /// what covers a gap. This is the whole of the callback: it takes no
    /// lock, makes no memory and waits for nothing.
    pub fn fill<T: Copy>(&mut self, out: &mut [T], convert: impl Fn(f32) -> T) {
        if self.stats.fade.load(Ordering::Acquire) {
            self.fade(out, convert);
            return;
        }
        let channels = self.channels;
        let want = out.len() - out.len() % channels;
        let ready = self.give(out, |s, _| convert(s));
        let stats = &self.stats;
        stats
            .played
            .fetch_add((ready / channels) as u64, Ordering::Relaxed);
        let asked = (want / channels) as u64;
        stats.asked.store(asked, Ordering::Relaxed);
        if ready < want && !stats.unheard.load(Ordering::Relaxed) {
            let missing = ((want - ready) / channels) as u64;
            stats.silent.fetch_add(missing, Ordering::Relaxed);
            self.gap = match ready {
                0 => self.gap + missing,
                _ => missing,
            };
            stats.longest.fetch_max(self.gap, Ordering::Relaxed);
            let now = stats.epoch.elapsed().as_nanos() as u64;
            if !self.dry {
                self.dry = true;
                let after = match stats.called_at.load(Ordering::Relaxed) {
                    0 => 0,
                    before => now.saturating_sub(before),
                };
                stats.dropped_at.store(now, Ordering::Relaxed);
                stats.dropped_after.store(after, Ordering::Relaxed);
                stats.dropped_asked.store(asked, Ordering::Relaxed);
            }
            // Counted last: who sees it finds the rest.
            stats.underruns.fetch_add(1, Ordering::Release);
        } else {
            (self.gap, self.dry) = (0, false);
        }
        // Reading the clock makes no memory and takes no lock.
        let now = stats.epoch.elapsed().as_nanos() as u64;
        stats.called_at.store(now, Ordering::Release);
        let _ = (stats.room_since).compare_exchange(0, now, Ordering::Relaxed, Ordering::Relaxed);
        // Waking a thread takes no lock and makes no memory either.
        if let Some(maker) = stats.maker.get() {
            maker.unpark();
        }
    }

    /// Count `frames` more that the card stood still for: they belong to
    /// the gap that is filled next.
    pub fn was_silent(&mut self, frames: u64) {
        self.stats.silent.fetch_add(frames, Ordering::Relaxed);
        self.gap += frames;
    }

    /// Put what the ring holds on `out`, and what covers a gap after it.
    /// `convert` is told which sample it is given. Gives how many samples
    /// came from the ring: whole frames.
    fn give<T>(&mut self, out: &mut [T], mut convert: impl FnMut(f32, usize) -> T) -> usize {
        let channels = self.channels;
        let ready = self.ring.slots().min(out.len());
        let ready = ready - ready % channels;
        let cover = &mut self.cover;
        if let Ok(chunk) = self.ring.read_chunk(ready) {
            let (first, second) = chunk.as_slices();
            for (n, (to, from)) in out.iter_mut().zip(first.iter().chain(second)).enumerate() {
                *to = convert(cover.sample(n % channels, Some(*from)), n);
            }
            chunk.commit_all();
        }
        if ready < out.len() {
            cover.begin();
        }
        for (n, to) in out[ready..].iter_mut().enumerate() {
            *to = convert(cover.sample(n % channels, None), ready + n);
        }
        ready
    }

    /// The card is being let go: play what is ready, falling to silence
    /// frame by frame, and then silence. What runs short meanwhile is not
    /// an underrun: the card stops.
    fn fade<T: Copy>(&mut self, out: &mut [T], convert: impl Fn(f32) -> T) {
        if self.stats.faded.load(Ordering::Acquire) {
            self.stats.played_out.store(true, Ordering::Release);
            out.fill(convert(0.0));
            return;
        }
        let (channels, step) = (self.channels, self.step);
        let mut gain = self.gain;
        let ready = self.give(out, |s, n| {
            let faded = convert(s * gain);
            if (n + 1) % channels == 0 {
                gain = (gain - step).max(0.0);
            }
            faded
        });
        self.gain = gain;
        self.stats
            .played
            .fetch_add((ready / channels) as u64, Ordering::Relaxed);
        if self.gain == 0.0 {
            self.stats.faded.store(true, Ordering::Release);
        }
    }
}

/// Where the sound goes.
pub trait Sink: Send {
    /// The device's name, as `oj devices` lists it.
    fn name(&self) -> &str;
    /// What it plays.
    fn format(&self) -> Format;
    /// Start playing what `feed` holds.
    fn start(&mut self, feed: Feed) -> Result<(), String>;
    /// Stop playing for good, and finish what that finishes: a capture is
    /// written. Afterwards the callback is not called again.
    fn stop(&mut self) -> Result<(), String>;
    /// Stop playing, and keep what stopping for good would finish, so that
    /// it can start again as it was: a capture goes on. Afterwards the
    /// callback is not called again.
    fn halt(&mut self) -> Result<(), String> {
        self.stop()
    }
    /// What went wrong with the device since this was last asked.
    fn problems(&mut self) -> Vec<String> {
        Vec::new()
    }
    /// Whether the device is gone, or is no longer the one asked for (the
    /// default output changed), so that it must be opened again. Asked about
    /// once a second, off the device's clock.
    fn lost(&mut self) -> bool {
        false
    }
    /// The first of the two outputs that are played on, from 0.
    fn first(&self) -> usize {
        0
    }
    /// The card's other face, when the thread that makes the sound plays it
    /// itself rather than a callback.
    fn by_hand(&mut self) -> Option<&mut dyn ByHand> {
        None
    }
}

/// Waits until a card wants sound, for as long as it is told at most.
pub type Bell = Box<dyn FnMut(Duration) + Send>;

/// A card with no callback (`direct.rs`): the thread that makes the sound
/// waits for its bell, takes what it heard, makes one turn and gives it.
pub trait ByHand {
    /// Frames of one turn, at most a block.
    fn turn(&self) -> usize;
    /// What wakes the thread, while the card plays.
    fn bell(&self) -> Option<Bell>;
    /// Whether it wants a turn now, and until when plugins are waited for.
    fn ready(&mut self) -> Option<(Instant, Wants)>;
    /// The turn it heard.
    fn take(&mut self, block: &mut crate::input::Block);
    /// Play the turn that is on the ring.
    fn give(&mut self);
    /// When it was seen that the card had stopped, if it did since this was
    /// last asked: starting it again takes a while.
    fn stopped(&mut self) -> Option<Instant>;
    /// Be `latency_ms` ahead from now on, and play on meanwhile. `false`
    /// when it has to be opened again for that.
    fn hold(&mut self, latency_ms: f32) -> bool;
    /// What it hears, by name, if it can.
    fn input(&self) -> Option<(&str, Format)>;
    /// Hear with it too, or no more. It starts again for that.
    fn hear(&mut self, on: bool) -> Result<(), String>;
}

/// Open the device `settings` names. The null device runs at the rate asked
/// for, or at `rate` when none was; a sound card at the rate asked for, or
/// at its own.
pub fn open(settings: &Settings, rate: u32) -> Result<Box<dyn Sink>, String> {
    open_either(settings, rate, true)
}

/// [`open`] for a device beside the one the patch plays on: it always has a
/// callback of its own.
pub fn open_beside(settings: &Settings, rate: u32) -> Result<Box<dyn Sink>, String> {
    open_either(settings, rate, false)
}

fn open_either(settings: &Settings, rate: u32, by_hand: bool) -> Result<Box<dyn Sink>, String> {
    let latency = settings.latency_ms;
    if !(LATENCY_RANGE.0..=LATENCY_RANGE.1).contains(&latency) {
        return Err(format!(
            "--latency is {} to {} milliseconds, not {latency}",
            LATENCY_RANGE.0, LATENCY_RANGE.1
        ));
    }
    // The rate it will play at: the one asked for, or for a device of
    // the engine's own the patch's, and for a sound card its own.
    let at = settings.rate.or_else(|| {
        matches!(
            settings.device.as_deref(),
            Some(NULL | UNSTARTABLE | LOSING)
        )
        .then_some(rate)
    });
    if let Some(at) = at {
        playable(at)?;
    }
    if settings.capture.is_some() && settings.device.as_deref() != Some(NULL) {
        return Err("--capture keeps what the null device took: use it with --device null".into());
    }
    if let Some(path) = &settings.capture {
        // A capture that cannot be written is found before anything plays,
        // not when the device stops.
        std::fs::File::create(path).map_err(|e| format!("--capture {}: {e}", path.display()))?;
    }
    if let Some(sink) = settings
        .device
        .as_deref()
        .and_then(|name| for_tests(name, latency))
    {
        return sink;
    }
    match settings.device.as_deref() {
        Some(NULL) => Ok(Box::new(Null::new(
            Format::new(settings.rate.unwrap_or(rate), 2, latency),
            settings.capture.clone(),
        ))),
        Some(UNSTARTABLE) if testing() => Ok(Box::new(Unstartable(Format::new(
            settings.rate.unwrap_or(rate),
            2,
            latency,
        )))),
        Some(LOSING) if testing() => Ok(Box::new(Losing {
            null: Null::new(Format::new(settings.rate.unwrap_or(rate), 2, latency), None),
            started: None,
        })),
        name => card::open(name, settings, by_hand),
    }
}

/// How long the sound system is waited for before it counts as stuck. One
/// that is just starting, or lost its manager, may never answer.
pub const ANSWERS_WITHIN: Duration = Duration::from_secs(3);

/// Ask the sound system on a thread of its own, so that one that never
/// answers holds up nobody.
pub(crate) fn ask<T: Send + 'static>(
    what: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Asked<T> {
    let (tell, told) = mpsc::channel();
    let started = std::thread::Builder::new()
        .name("oj sound system".into())
        .spawn(move || {
            let _ = tell.send(what());
        });
    if let Err(e) = started {
        let (tell, told) = mpsc::channel();
        let _ = tell.send(Err(format!("the sound system cannot be asked: {e}")));
        return told;
    }
    told
}

pub(crate) type Asked<T> = mpsc::Receiver<Result<T, String>>;

/// How long a look for a device may take before the next is made, after
/// this many that the sound system did not answer.
pub(crate) fn patience(unanswered: u32) -> Duration {
    (ANSWERS_WITHIN * 2).saturating_mul(1 << unanswered.min(4))
}

/// The cards of the computer as the kernel lists them now, for
/// [`cards_change`]; nothing on a system that does not.
fn cards_now() -> String {
    std::fs::read_to_string("/proc/asound/cards").unwrap_or_default()
}

/// Wait until the kernel lists other cards than it did, for no longer than
/// `patience`: `true` when it does.
fn cards_change(was: &str, patience: Duration) -> bool {
    if was.is_empty() {
        return false;
    }
    let since = Instant::now();
    while since.elapsed() < patience {
        if cards_now() != was {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

/// What was asked of the sound system, once it answers.
fn answer<T>(asked: &Asked<T>) -> Result<T, String> {
    asked
        .recv_timeout(ANSWERS_WITHIN)
        .unwrap_or_else(|_| Err("the sound system does not answer".into()))
}

/// Open a device as [`open`] does and see that it plays, for no longer than
/// [`ANSWERS_WITHIN`].
pub fn open_tried(settings: &Settings, rate: u32) -> Result<Box<dyn Sink>, String> {
    let settings = settings.clone();
    answer(&ask(move || tried(open(&settings, rate)?)))
}

/// See that a device plays before the patch moves to it: it is started on
/// silence, and halted once it asked for some.
fn tried(mut sink: Box<dyn Sink>) -> Result<Box<dyn Sink>, String> {
    let stats = Arc::new(Stats::default());
    let (_ring, feed) = ring(sink.format(), &stats);
    sink.start(feed)?;
    let until = Instant::now() + ANSWERS_WITHIN;
    while stats.since_called().is_none() {
        if Instant::now() >= until {
            let _ = sink.stop();
            return Err(format!("{} does not ask for sound", sink.name()));
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    sink.halt()?;
    Ok(sink)
}

/// A device for tests of a node played on a device of its own, when
/// [`TEST_DEVICES`] is set and `name` is one: [`CLOCKED`] or [`PLUGGED`].
fn for_tests(name: &str, latency: f32) -> Option<Result<Box<dyn Sink>, String>> {
    if !testing() {
        return None;
    }
    if let Some((name, rate, ppm)) = CLOCKED.iter().find(|(n, ..)| *n == name) {
        let capture = std::env::var_os(TEST_CAPTURES)
            .map(|folder| PathBuf::from(folder).join(format!("{name}.wav")));
        let mut null = Null::new(Format::new(*rate, 2, latency), capture);
        null.name = name.to_string();
        null.speed = 1.0 + ppm / 1e6;
        return Some(Ok(Box::new(null)));
    }
    if name != PLUGGED {
        return None;
    }
    let file = std::env::var_os(PLUG_FILE).map(PathBuf::from);
    if !file.as_ref().is_some_and(|file| file.exists()) {
        return Some(Err(format!(
            "there is no sound device '{PLUGGED}' (it is unplugged)"
        )));
    }
    let mut null = Null::new(Format::new(RATE, 2, latency), None);
    null.name = PLUGGED.to_string();
    Some(Ok(Box::new(Plugged { null, file })))
}

/// Every device that can play, one line each, the default marked.
pub fn devices() -> Vec<String> {
    let mut lines = vec![format!(
        "{NULL}\tplays nothing: takes sound at the rate a card would (for tests)"
    )];
    lines.extend(card::devices());
    lines
}

/// The sample rates a device is offered at in a list: the usual ones that
/// it can play or take, and its own.
pub const RATES: [u32; 8] = [22050, 32000, 44100, 48000, 88200, 96000, 176400, 192000];

/// A sound device as the `devices` request tells of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    /// Its name, as `--device`, `--input` and the `audio` requests take it.
    pub name: String,
    /// Whether it is the computer's default.
    pub default: bool,
    /// Its own channels: what it is opened with.
    pub channels: u16,
    /// Its own rate: what it is opened at when no rate is asked for.
    pub rate: u32,
    /// The rates it can be opened at, from the least to the most.
    pub ranges: Vec<(u32, u32)>,
}

impl Device {
    /// The null device on either side: it takes any rate a card could.
    pub fn null() -> Device {
        Device {
            name: NULL.into(),
            default: false,
            channels: 2,
            rate: 48_000,
            ranges: vec![(MIN_RATE, MAX_RATE)],
        }
    }

    /// The usual rates it can be opened at, and its own, in order.
    pub fn rates(&self) -> Vec<u32> {
        let mut rates: Vec<u32> = RATES
            .into_iter()
            .chain([self.rate])
            .filter(|rate| self.ranges.iter().any(|(l, h)| (l..=h).contains(&rate)))
            .collect();
        rates.sort_unstable();
        rates.dedup();
        rates
    }

    /// The line the `devices` request answers for it: `output` or `input`,
    /// its quoted name, and whether it is the default and the one in use.
    pub fn line(&self, side: &str, current: bool) -> String {
        let rates: Vec<String> = self.rates().iter().map(u32::to_string).collect();
        let yes = |b: bool| if b { "yes" } else { "no" };
        format!(
            "{side} {:?} default={} current={} channels={} rate={} rates={}",
            self.name,
            yes(self.default),
            yes(current),
            self.channels,
            self.rate,
            rates.join(",")
        )
    }
}

/// A card and the first of the two outputs of it that a name means, from 0:
/// `M4 (USB) 3+4` is the outputs 3 and 4 of `M4 (USB)`, and a card's own name
/// is its first two.
pub fn pair(name: &str) -> (&str, usize) {
    let of = || {
        let (card, pair) = name.rsplit_once(' ')?;
        let (left, right) = pair.split_once('+')?;
        let (left, right): (usize, usize) = (left.parse().ok()?, right.parse().ok()?);
        (left >= 3 && right == left + 1).then_some((card, left - 1))
    };
    of().unwrap_or((name, 0))
}

/// What two outputs of a card are called ([`pair`]).
#[cfg_attr(not(feature = "cpal"), allow(dead_code))]
pub(crate) fn name_of_pair(card: &str, first: usize) -> String {
    match first {
        0 => card.to_string(),
        _ => format!("{card} {}+{}", first + 1, first + 2),
    }
}

/// Up to how many outputs of a card are offered two by two.
#[cfg_attr(not(feature = "cpal"), allow(dead_code))]
const MOST_PAIRED: u16 = 32;

/// The names of a card's outputs after the first two.
#[cfg_attr(not(feature = "cpal"), allow(dead_code))]
fn pairs(name: &str, channels: u16) -> impl Iterator<Item = String> + '_ {
    (3..channels.min(MOST_PAIRED))
        .step_by(2)
        .map(move |left| format!("{name} {left}+{}", left + 1))
}

/// Which device `wanted` names, of each its name in the list and the sound
/// system's own: the one listed so exactly, else the first whose listed name
/// holds it, else by the system's name, which a choice kept from before the
/// list had names of its own, or a person who knows ALSA, goes by.
pub fn wanted(names: &[(&str, String)], wanted: &str) -> Option<usize> {
    let lower = wanted.to_lowercase();
    let at = |fits: &dyn Fn(&str, &str) -> bool| {
        names
            .iter()
            .position(|(name, own)| fits(&name.to_lowercase(), &own.to_lowercase()))
    };
    names
        .iter()
        .position(|(name, _)| *name == wanted)
        .or_else(|| at(&|name, _| name.contains(&lower)))
        .or_else(|| at(&|_, own| own.contains(&lower) || !own.is_empty() && lower.starts_with(own)))
}

/// Names that tell devices apart: the first device of a name keeps it, and
/// the next ones of the same name are `<name> (2)`, `<name> (3)` and so on,
/// in the order the sound system lists them. `devices` lists them so, and
/// a device is opened by such a name.
pub fn distinct(names: &[String]) -> Vec<String> {
    // Every name a device has of its own is kept for it: a number given to
    // another of a name never takes one, `USB Audio (2)` of its own too.
    let mut taken: std::collections::HashSet<String> = names.iter().cloned().collect();
    let mut first: std::collections::HashSet<&str> = std::collections::HashSet::new();
    names
        .iter()
        .map(|name| {
            if first.insert(name) {
                return name.clone();
            }
            let numbered = (2..)
                .map(|n| format!("{name} ({n})"))
                .find(|numbered| !taken.contains(numbered))
                .expect("a free number");
            taken.insert(numbered.clone());
            numbered
        })
        .collect()
}

/// Which of `devices`, each its id when the sound system gives one and
/// its own name, is `wanted`: the one of its id, else the first of its
/// name. At most one is, so two devices of a name are never both it.
pub fn which(
    devices: &[(Option<String>, String)],
    wanted: &(Option<String>, String),
) -> Option<usize> {
    let by_id = wanted
        .0
        .as_ref()
        .and_then(|id| devices.iter().position(|(d, _)| d.as_ref() == Some(id)));
    by_id.or_else(|| devices.iter().position(|(_, name)| *name == wanted.1))
}

/// Every device a patch can play on, the null device first.
pub fn outputs() -> Vec<Device> {
    let mut all = vec![Device::null()];
    if testing() {
        let clocked = CLOCKED.iter().map(|(name, rate, _)| Device {
            name: name.to_string(),
            rate: *rate,
            ranges: vec![(*rate, *rate)],
            ..Device::null()
        });
        all.extend(clocked);
        let plugged = std::env::var_os(PLUG_FILE).is_some_and(|f| Path::new(&f).exists());
        if plugged {
            all.push(Device {
                name: PLUGGED.into(),
                ..Device::null()
            });
        }
    }
    all.extend(card::listed(false));
    all
}

/// Looks for an output again and again. Listing them opens each card for a
/// moment, so on Linux it is done only when the kernel lists other cards than
/// before, and twice more: the sound system hears of a card a moment later.
#[derive(Default)]
pub struct Look {
    cards: String,
    listed: u32,
    found: bool,
}

impl Look {
    /// Whether the output is there that [`Settings::device`] names so.
    pub fn finds(&mut self, name: &str) -> bool {
        let cards = cards_now();
        if cards != self.cards {
            (self.cards, self.listed) = (cards, 0);
        }
        if self.cards.is_empty() || self.listed < 3 || testing() {
            self.listed += 1;
            let names: Vec<String> = outputs().into_iter().map(|d| d.name).collect();
            // By the names of the list only, which `audio` gives.
            let names: Vec<_> = names.iter().map(|n| (n.as_str(), String::new())).collect();
            self.found = wanted(&names, pair(name).0).is_some();
        }
        self.found
    }
}

/// Every sound input of the computer, as cpal lists them.
pub(crate) fn listed_inputs() -> Vec<Device> {
    card::listed(true)
}

/// A device name as a client writes it after a request: the rest of the
/// line, in quotes when it was written as [`Device::line`] gives it.
pub fn unquote(name: &str) -> String {
    let name = name.trim();
    let Some(inner) = name.strip_prefix('"').and_then(|n| n.strip_suffix('"')) else {
        return name.to_string();
    };
    // The escapes `{:?}` writes: a name with a tab or another control
    // character in it comes back as it was.
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let mut ahead = chars.clone();
        let escaped = match ahead.next() {
            Some(c @ ('"' | '\\' | '\'')) => Some(c),
            Some('t') => Some('\t'),
            Some('n') => Some('\n'),
            Some('r') => Some('\r'),
            Some('0') => Some('\0'),
            Some('u') if ahead.next() == Some('{') => {
                let hex: String = ahead.by_ref().take_while(|c| *c != '}').collect();
                u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32)
            }
            _ => None,
        };
        match escaped {
            Some(c) => {
                out.push(c);
                chars = ahead;
            }
            None => out.push(c),
        }
    }
    out
}

/// The sound a patch made, ready for the card: what the `audio.out` nodes
/// gave, laid out for the device's channels and held to full scale.
///
/// `from` has `patch` channels a frame. A mono patch is heard on the first
/// two channels of the device, a stereo patch is left and right, and a mono
/// device hears the mean of left and right. Channels after the second are
/// silent. Every sample goes through [`clip`].
pub fn lay_out(from: &[f32], patch: usize, to: &mut [f32], device: usize) {
    to.fill(0.0);
    lay_out_at(from, patch, to, device, 0);
}

/// [`lay_out`] on two outputs of the device, `first` and the next, leaving
/// the others as they are.
pub fn lay_out_at(from: &[f32], patch: usize, to: &mut [f32], device: usize, first: usize) {
    let patch = patch.max(1);
    let frames = to
        .chunks_exact_mut(device)
        .map(|frame| &mut frame[first.min(device - 1)..]);
    for (into, frame) in frames.zip(from.chunks_exact(patch)) {
        let left = frame[0];
        let right = frame.get(1).copied().unwrap_or(left);
        match into {
            [only] => *only = clip((left + right) * 0.5),
            [l, r, ..] => {
                *l = clip(left);
                *r = clip(right);
            }
            [] => {}
        }
    }
}

/// The engine's end of live sound: the writing end of the ring, the device
/// and what has been said about it.
pub struct Sound {
    ring: rtrb::Producer<f32>,
    /// The reading end, until the device starts with it.
    feed: Option<Feed>,
    stats: Arc<Stats>,
    sink: Box<dyn Sink>,
    format: Format,
    /// What the device was opened with, to open it again when it is lost.
    settings: Settings,
    /// A block laid out for the device, made once.
    block: Vec<f32>,
    /// Frames made at a time: a block, or the turn of a card with no
    /// callback, `by_hand`.
    turn: usize,
    by_hand: bool,
    /// Whether such a card is to hear too.
    hearing: bool,
    /// What the thread that makes the sound is to wait for from now on, when
    /// that changed.
    bell: Option<Option<Bell>>,
    /// The underruns and the frames of silence already said.
    said: (u64, u64),
    said_at: Option<Instant>,
    /// When the device was last asked whether it is lost.
    looked_at: Instant,
    /// When the card had last taken sound the last time it was looked at,
    /// as [`Stats::called_at`] says, and how many looks that has stood.
    stood: (u64, u32),
    /// When that was last looked at, and when the card had last taken sound
    /// as it was started.
    stood_at: Instant,
    began: u64,
    /// The device that is away and how it went, as it is said.
    gone: String,
    /// The device that was lost while it played, until another plays.
    lost: Option<String>,
    /// What was said the last time it was lost.
    last_loss: Option<String>,
    /// The look for the device under way, and since when.
    look: Option<(Asked<Box<dyn Sink>>, Instant)>,
    /// How many looks in a row the sound system did not answer.
    unanswered: u32,
    /// How long the thread that makes the sound takes for everything, and
    /// the gaps to be written down: they go with the card to the next song.
    late: Late,
    pub(crate) gaps: Log,
    /// The longest one request to the engine held it, which the engine
    /// keeps here to say with the rest.
    pub held: Duration,
    /// Frames of the patch put on rings so far.
    pushed: u64,
    /// Frames of the patch that no card played: what a lost device's ring
    /// still held. The card plays frame `played + skipped` of the patch.
    skipped: u64,
    /// The device asked for could not be opened again after it was lost:
    /// a stand-in plays nothing in its place, and it is looked for again
    /// every second until it opens.
    pending: bool,
    /// No device could be opened since the start: there is none to call
    /// lost, and none is said until one plays.
    nowhere: bool,
    /// The device looked for plays, but not at the patch's rate: whoever
    /// runs the patch moves it. Taken by [`Sound::take_other_rate`].
    other_rate: bool,
    /// What was said the last time the device did not start, so that a
    /// device that keeps failing is said once.
    last_start: Option<String>,
    /// Whether the card is given silence while the patch runs on.
    muted: bool,
    /// How loud the patch is on the card, as a slider shows it, and what
    /// the sound is multiplied by for it now: it glides to a new one, in
    /// [`GLIDE`].
    volume: f32,
    gain: f32,
    /// The level the last block ended on: a mute or an unmute moves it
    /// over one block, so that it does not click.
    level: f32,
    /// Where the patch before an edit goes over into the one after it.
    seam: Seam,
    /// Until when the card counts as sounding: [`QUIET_AFTER`] past the
    /// moment the last loud block put on the ring plays out, as long as
    /// the ring it was put on is. Another card does not shorten it.
    quiet_at: Option<Instant>,
    /// The device changed without a client asking: it was lost and opened
    /// again, or stood in for. Taken by [`Sound::take_changed`].
    changed: bool,
}

/// A device [`Sound::replace`] took the place of: halted, not stopped.
pub struct Replaced {
    /// How loud the patch was on it.
    pub volume: f32,
    /// The device, which can start again.
    pub sink: Box<dyn Sink>,
    /// What it was opened with.
    pub settings: Settings,
}

/// How quiet a sample must be to count as silence for
/// [`Sound::sounding`]: -80 dB below full scale.
pub const SILENCE: f32 = 1e-4;
/// [`SILENCE`] for a patch that is played this loud: turned down, it is in
/// use all the same.
pub fn silence_at(gain: f32) -> f32 {
    if gain > 0.0 {
        SILENCE * gain
    } else {
        SILENCE
    }
}
/// How long the patch takes from silence to as loud as it can be when it is
/// turned up, in seconds, and how long back: what may be too loud is not for
/// long.
const GLIDE_UP: f32 = 0.5;
const GLIDE_DOWN: f32 = 0.05;
/// How long after its last sound the card counts as quiet.
pub const QUIET_AFTER: Duration = Duration::from_secs(2);
/// How many looks in a row, [`STALL_LOOK`] apart, find a card that asked for
/// no sound before it counts as stopped and is opened again. One that never
/// asked since it was started is given three times as long.
const STALLED: u32 = 4;
/// How long a look for a device that is not there waits for a card to be
/// plugged in, and between two looks.
const LOOK_WAITS: Duration = Duration::from_secs(1);
/// How often a card that plays is looked at for that.
const STALL_LOOK: Duration = Duration::from_millis(250);
/// The longest the engine waits for the old card to play out what it holds
/// when a client moves the patch to another device.
pub const PLAY_OUT: Duration = Duration::from_millis(250);

impl Sound {
    /// Open the device `settings` name, as [`open`] does, with a ring for
    /// what it plays. Nothing plays until [`Sound::start`].
    pub fn open(settings: &Settings, rate: u32) -> Result<Sound, String> {
        let mut sound = Sound::new(open(settings, rate)?);
        sound.settings = settings.clone();
        sound.muted = settings.muted;
        sound.level = if settings.muted { 0.0 } else { 1.0 };
        Ok(sound)
    }

    /// Open the device `settings` name and start it before its ring is
    /// filled, for no longer than [`ANSWERS_WITHIN`].
    pub fn open_started(settings: &Settings, rate: u32) -> Result<Sound, String> {
        let settings = settings.clone();
        answer(&ask(move || {
            let mut sound = Sound::open(&settings, rate)?;
            sound.start()?;
            Ok(sound)
        }))
    }

    /// Play on no device yet: a stand-in takes the sound, as for a device
    /// that was lost, and what `settings` name is looked for every second.
    pub fn nowhere(settings: &Settings, rate: u32) -> Sound {
        let format = Format::new(settings.rate.unwrap_or(rate), 2, settings.latency_ms);
        let mut sound = Sound::new(Box::new(Away {
            name: NOWHERE.to_string(),
            null: Null::new(format, None),
        }));
        sound.settings = settings.clone();
        sound.muted = settings.muted;
        sound.level = if settings.muted { 0.0 } else { 1.0 };
        (sound.pending, sound.nowhere) = (true, true);
        sound.stats.unheard.store(true, Ordering::Relaxed);
        sound
    }

    /// Whether a stand-in takes the sound while a device is looked for.
    pub fn standing_in(&self) -> bool {
        self.pending
    }

    /// The device that was lost while it played and is still away.
    pub fn lost(&self) -> Option<&str> {
        self.lost.as_deref().filter(|_| self.pending)
    }

    /// Whether no device was there since the start.
    pub fn is_nowhere(&self) -> bool {
        self.nowhere
    }

    /// Open the device looked for with this latency once it is there.
    pub fn set_latency(&mut self, ms: f32) {
        self.settings.latency_ms = ms;
        self.changed = true;
    }

    /// Whether the device looked for is there and plays at another rate
    /// than the patch, since this was last asked.
    pub fn take_other_rate(&mut self) -> bool {
        std::mem::take(&mut self.other_rate)
    }

    /// A ring for what `sink` plays. Nothing plays until [`Sound::start`].
    pub fn new(sink: Box<dyn Sink>) -> Sound {
        let format = sink.format();
        let stats = Arc::new(Stats::default());
        let (ring, feed) = ring(format, &stats);
        let mut sink = sink;
        let turn = sink.by_hand().map(|card| card.turn());
        Sound {
            turn: turn.unwrap_or(crate::BLOCK),
            by_hand: turn.is_some(),
            hearing: false,
            bell: None,
            ring,
            feed: Some(feed),
            stats,
            sink,
            format,
            settings: Settings::default(),
            block: vec![0.0; crate::BLOCK * format.channels],
            said: (0, 0),
            said_at: None,
            looked_at: Instant::now(),
            stood: (0, 0),
            stood_at: Instant::now(),
            began: 0,
            gone: String::new(),
            lost: None,
            last_loss: None,
            look: None,
            unanswered: 0,
            late: Late::default(),
            gaps: Log::default(),
            held: Duration::ZERO,
            pushed: 0,
            skipped: 0,
            pending: false,
            nowhere: false,
            other_rate: false,
            last_start: None,
            muted: false,
            volume: 1.0,
            gain: 1.0,
            level: 1.0,
            seam: Seam::default(),
            quiet_at: None,
            changed: false,
        }
    }

    /// What the device was opened with.
    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// The device's name, as `oj devices` lists it.
    pub fn name(&self) -> String {
        self.sink.name().to_string()
    }

    /// The device's name, borrowed: the engine asks it as it runs, and
    /// makes no memory for it.
    pub fn device(&self) -> &str {
        self.sink.name()
    }

    /// Whether sound above [`SILENCE`] was played within the last
    /// [`QUIET_AFTER`]. A block put on the ring plays up to the whole ring
    /// later, so the card is quiet only that long after the last loud one
    /// was put there, on the ring it was put on. A muted card is quiet.
    pub fn sounding(&self) -> bool {
        self.quiet_at.is_some_and(|at| Instant::now() < at)
    }

    /// Whether the device changed since this was last asked, without a
    /// client asking for it: it was lost, opened again, or stood in for.
    pub fn take_changed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }

    /// Fade the card out and stop it for good, as [`Sound::halt`] does, and
    /// then finish it: it returns what stopping said, a capture that could
    /// not be written.
    pub fn let_go(&mut self) -> Result<(), String> {
        self.halt()?;
        self.sink.stop()
    }

    /// Fade the card out and stop it, keeping it to start again: its
    /// callback fades what it plays to silence over [`FADE_SECONDS`],
    /// whatever the ring still holds, and the card is stopped once the
    /// device has taken the faded sound and asked for more, or after
    /// [`PLAY_OUT`] at most. What the ring held past the fade is not
    /// played: the next card starts with the next frame the patch makes. A
    /// card that was not started yet, or a stand-in, is stopped at once.
    pub fn halt(&mut self) -> Result<(), String> {
        let before = self.counts();
        if !self.waiting() && !self.pending {
            self.stats.fade.store(true, Ordering::Release);
            let until = Instant::now() + PLAY_OUT;
            while !self.stats.played_out.load(Ordering::Acquire) && Instant::now() < until {
                let Some(card) = self.sink.by_hand() else {
                    std::thread::sleep(Duration::from_millis(1));
                    continue;
                };
                // Nobody else plays it meanwhile.
                match card.ready() {
                    Some(_) => {
                        card.take(&mut crate::input::Block::default());
                        card.give();
                    }
                    None => std::thread::sleep(Duration::from_micros(100)),
                }
            }
        }
        let halted = self.sink.halt();
        // The callback is gone: what it played as it stopped is not the
        // engine's lateness.
        self.restore_counts(before);
        halted
    }

    /// Put back the underruns and silences counted as `before` says: a
    /// card started before the engine filled its ring plays silence that
    /// is not the engine's lateness.
    pub fn restore_counts(&mut self, before: [u64; 4]) {
        let s = &self.stats;
        s.underruns.store(before[1], Ordering::Relaxed);
        s.silent.store(before[2], Ordering::Relaxed);
        s.longest.store(before[3], Ordering::Relaxed);
        self.late.begin_anew(before[1]);
    }

    /// The first time the card ran dry since this was last asked, and what
    /// the engine was at.
    pub fn take_gap(&mut self) -> Option<Gap> {
        self.late.take_gap()
    }

    /// Play on `sink`, opened with `settings`, in place of the device that
    /// played. The old one must have been halted ([`Sound::halt`]), and is
    /// given back as it is, with what it was opened with: to stop for good
    /// once the new one plays, or to play on again in its place when the
    /// new one does not start. The new one has a new ring and starts once
    /// the engine has filled it; the sound fades in over its first block.
    /// Frames of the patch go on being counted from its start, whatever
    /// the new rate.
    pub fn replace(&mut self, sink: Box<dyn Sink>, settings: Settings) -> Replaced {
        let format = sink.format();
        let old = std::mem::replace(&mut self.sink, sink);
        self.format = format;
        self.block = vec![0.0; crate::BLOCK * format.channels];
        self.renew();
        (self.pending, self.nowhere) = (false, false);
        self.stats.unheard.store(false, Ordering::Relaxed);
        self.last_loss = None;
        self.look = None;
        self.last_start = None;
        self.level = 0.0;
        self.looked_at = Instant::now();
        Replaced {
            volume: self.volume,
            sink: old,
            settings: std::mem::replace(&mut self.settings, settings),
        }
    }

    /// The device could not be started and nothing else could be either:
    /// stand in for it and look for it again every second, as for a device
    /// that was lost.
    pub fn lose(&mut self) {
        let old = self.stand_in();
        self.gone = format!("{} does not start", old.name());
        self.lost = None;
        self.look_for(Some(old));
    }

    /// Whether the card is given silence while the patch runs on.
    pub fn muted(&self) -> bool {
        self.muted
    }

    /// Give the card silence, or the patch again. The patch runs either
    /// way, so values, notes and time go on; the change is a ramp over the
    /// next block. It returns whether anything changed.
    pub fn mute(&mut self, muted: bool) -> bool {
        let changed = self.muted != muted;
        self.muted = muted;
        changed
    }

    /// How loud the patch is on the card, from 0 to 1 as a slider shows it.
    pub fn volume(&self) -> f32 {
        self.volume
    }

    /// Play this loud from now on, without a jump.
    pub fn set_volume(&mut self, volume: f32) {
        self.volume = volume.clamp(0.0, 1.0);
    }

    /// Play this loud from the first block of a device that has had none. A
    /// glide up to this same level goes on there.
    pub fn begin_at(&mut self, volume: f32) {
        let was = self.volume;
        self.set_volume(volume);
        let gain = crate::card_level::linear(self.volume);
        self.gain = if self.volume == was {
            self.gain.min(gain)
        } else {
            gain
        };
        self.level = self.level.min(self.gain);
    }

    /// Whether the engine plays the card itself, with nothing in between.
    pub fn is_direct(&self) -> bool {
        self.by_hand
    }

    /// What the device plays.
    pub fn format(&self) -> Format {
        self.format
    }

    /// Start the device, if it is not playing yet. Fill the ring first, so
    /// that it starts with sound and not with an underrun.
    /// A device that did not start has a new ring, and is started again
    /// once the engine has filled it.
    pub fn start(&mut self) -> Result<(), String> {
        let Some(feed) = self.feed.take() else {
            return Ok(());
        };
        self.began = self.stats.called_at.load(Ordering::Acquire);
        if let Some(card) = self.sink.by_hand() {
            self.hearing = self.hearing && card.hear(true).is_ok();
        }
        let started = self.sink.start(feed);
        if started.is_err() {
            self.renew();
        }
        self.wake_by();
        started
    }

    fn wake_by(&mut self) {
        self.bell = Some(self.sink.by_hand().and_then(|card| card.bell()));
    }

    /// What the thread that makes the sound is to wait for from now on, when
    /// that changed: a bell, or to be woken by the callback.
    pub fn take_bell(&mut self) -> Option<Option<Bell>> {
        self.bell.take()
    }

    /// What the card hears itself, by name, when it can and is `wanted`: by
    /// that name, or with no name asked for.
    pub fn hears(&mut self, wanted: Option<&str>) -> Option<(String, Format)> {
        let (name, format) = self.sink.by_hand()?.input()?;
        let is = wanted.is_none_or(|wanted| wanted == "default" || wanted == name);
        is.then(|| (name.to_string(), format))
    }

    /// Hear with the card that plays, or no more.
    pub fn hear(&mut self, on: bool) -> Result<(), String> {
        let before = self.counts();
        let Some(card) = self.sink.by_hand() else {
            self.hearing = false;
            return Ok(());
        };
        let heard = card.hear(on);
        self.hearing = on && heard.is_ok();
        // It was asked for, and is no lateness of the engine's.
        self.restore_counts(before);
        if !self.waiting() {
            self.wake_by();
        }
        heard
    }

    /// Take the turn the card heard. Nothing while it does not hear, or a
    /// stand-in plays in its place.
    pub fn take_heard(&mut self, block: &mut crate::input::Block) -> bool {
        let hears = self.hearing && !self.waiting();
        let card = self.sink.by_hand().filter(|_| hears);
        card.map(|card| card.take(block)).is_some()
    }

    /// Play the turn just put on the ring, which `waited` so long for
    /// plugins: a card with no callback is given it here.
    pub fn give(&mut self, waited: Duration) {
        if self.waiting() {
            return;
        }
        if let Some(card) = self.sink.by_hand().filter(|_| self.by_hand) {
            card.give();
        }
        // What it wants from now on it has wanted since its next callback.
        self.stats.room_since.store(0, Ordering::Relaxed);
        let at = self.seen();
        self.late.end(waited, at);
        self.look_late(at);
    }

    /// When a turn was given, or the card was seen to have stopped.
    fn seen(&mut self) -> Instant {
        let stopped = self.sink.by_hand().and_then(|card| card.stopped());
        stopped.unwrap_or_else(Instant::now)
    }

    /// The thread that makes the sound slept `over` longer than it was to.
    pub fn overslept(&mut self, over: Duration) {
        self.late.overslept(over);
    }

    /// The thread that makes the sound is back from waiting for the card, and
    /// `waited` for the engine.
    pub fn woken(&mut self, waited: Duration) {
        self.late.woken(waited);
    }

    /// It `waited` for the engine between two turns.
    pub fn waited(&mut self, waited: Duration) {
        self.late.waited(waited);
    }

    /// Look whether the card ran dry, as was seen `at`, and why.
    fn look_late(&mut self, at: Instant) {
        let (ahead, turn) = (self.format.ahead as u64, self.turn as u64);
        // After a turn or a callback, what is left lasts so many frames.
        let (left, turn) = match self.by_hand {
            true => (ahead.saturating_sub(turn), turn),
            false => {
                let asked = self.stats.asked.load(Ordering::Relaxed).max(1);
                // The ring is full when no whole turn fits.
                let full = ahead.saturating_sub(turn - 1);
                (full / asked * asked, asked)
            }
        };
        let seconds = |frames: u64| frames as f64 / f64::from(self.format.rate);
        (self.late).look(&self.stats, seconds(left), seconds(turn), at);
    }

    /// How long what is on the ring lasts, and since when there is room.
    fn wants_on_ring(&self) -> Wants {
        let s = &self.stats;
        let now = s.epoch.elapsed().as_nanos() as u64;
        let since = |at: u64| match at {
            0 => 0.0,
            at => now.saturating_sub(at) as f64 / 1e9,
        };
        // Read until both are from the same callback.
        let (called, free) = loop {
            let called = s.called_at.load(Ordering::Acquire);
            let free = self.ring.slots() / self.format.channels;
            if s.called_at.load(Ordering::Acquire) == called {
                break (called, free);
            }
        };
        let on_it = self.format.ahead.saturating_sub(free);
        let asked = s.asked.load(Ordering::Relaxed).max(1);
        // It is short when the card asks for more than what is left then.
        let asks = on_it as u64 / asked + 1;
        let lasts = (asks * asked) as f64 / f64::from(self.format.rate);
        Wants {
            lasts: lasts - since(called),
            since: since(s.room_since.load(Ordering::Relaxed)),
        }
    }

    /// Move a card with no callback to another latency while it plays, where
    /// it can.
    pub fn hold(&mut self, latency_ms: f32) -> bool {
        let before = self.counts();
        let held = (LATENCY_RANGE.0..=LATENCY_RANGE.1).contains(&latency_ms)
            && !self.waiting()
            && (self.sink.by_hand()).is_some_and(|card| card.hold(latency_ms));
        if held {
            // The gap a longer one takes is covered, and was asked for.
            self.restore_counts(before);
            self.settings.latency_ms = latency_ms;
            self.format = self.sink.format();
        }
        held
    }

    /// Whether the device wants another turn, how many frames that is, and
    /// until when, for a card that says.
    pub fn wants(&mut self) -> Option<(usize, Option<Instant>)> {
        if self.waiting() {
            return self.room().then_some((self.turn, None));
        }
        if !self.by_hand {
            if !self.room() {
                self.stats.room_since.store(0, Ordering::Relaxed);
                // The callback may have come just before that.
                if !self.room() {
                    return None;
                }
            }
            self.late.begin(self.wants_on_ring());
            return Some((self.turn, None));
        }
        let Some((until, wants)) = self.sink.by_hand()?.ready() else {
            // It may have run dry before that.
            let at = self.seen();
            self.look_late(at);
            return None;
        };
        self.late.begin(wants);
        Some((self.turn, Some(until)))
    }

    /// Frames of one turn.
    pub fn turn(&self) -> usize {
        self.turn
    }

    /// How many frames past what is heard now the engine makes: what lies on
    /// the ring, and nothing for a card with none.
    pub fn lead(&self) -> usize {
        match self.by_hand {
            true => 0,
            false => self.format.ahead,
        }
    }

    /// A new ring for the device, which waits to start until the engine
    /// has filled it. What the old ring held is never played: the new one
    /// starts with the next frame the engine makes.
    fn renew(&mut self) {
        let (ring, feed) = ring(self.format, &self.stats);
        (self.ring, self.feed) = (ring, Some(feed));
        let turn = self.sink.by_hand().map(|card| card.turn());
        (self.turn, self.by_hand) = (turn.unwrap_or(crate::BLOCK), turn.is_some());
        self.stood.1 = 0;
        let played = self.stats.played.load(Ordering::Relaxed);
        self.skipped = self.pushed.saturating_sub(played);
        let [_, underruns, ..] = self.counts();
        self.late.begin_anew(underruns);
    }

    /// Whether the device waits for a full ring to start.
    pub fn waiting(&self) -> bool {
        self.feed.is_some()
    }

    /// Count on from here apart from a device that is left to itself.
    fn leave_counts(&mut self) {
        let before = self.counts();
        self.stats = Arc::new(Stats {
            played: AtomicU64::new(before[0]),
            ..Stats::default()
        });
        self.restore_counts(before);
    }

    /// Look for the device that is away, on a thread of its own: the patch,
    /// its clock and its notes go on whatever the sound system does. `old`
    /// is the device as it was, let go there first.
    fn look_for(&mut self, old: Option<Box<dyn Sink>>) {
        let (settings, rate) = (self.settings.clone(), self.format.rate);
        let asked = ask(move || {
            if let Some(mut old) = old {
                let _ = old.stop();
            }
            // At the rate of the patch, or else the device's own.
            let look = || {
                let mut wanted = settings.clone();
                wanted.rate = Some(rate);
                let sink = open(&wanted, rate).or_else(|e| {
                    wanted.rate = None;
                    open(&wanted, rate).map_err(|_| e)
                })?;
                tried(sink)
            };
            let cards = cards_now();
            let mut found = look();
            // One plugged in while this waits is played on at once, and not
            // at the next look: a loose cable costs as little as it can. The
            // system lists a card a moment before it can be opened.
            if found.is_err() && cards_change(&cards, LOOK_WAITS) {
                let since = Instant::now();
                while found.is_err() && since.elapsed() < LOOK_WAITS {
                    found = look();
                    if found.is_err() {
                        std::thread::sleep(Duration::from_millis(30));
                    }
                }
            }
            found
        });
        self.look = Some((asked, Instant::now()));
    }

    /// Play on the device that was looked for: it starts once the engine
    /// has filled its ring.
    fn settle(&mut self, sink: Box<dyn Sink>) {
        let _ = self.sink.stop();
        self.format = sink.format();
        self.sink = sink;
        self.block = vec![0.0; crate::BLOCK * self.format.channels];
        self.renew();
        (self.pending, self.nowhere, self.changed) = (false, false, true);
        self.stats.unheard.store(false, Ordering::Relaxed);
    }

    /// Play on a stand-in for a device that is away: it takes the sound at
    /// the device's rate and plays nothing, so that the patch, its clock and
    /// its notes go on until the device is back. The device as it was comes
    /// back, not stopped: that may take the sound system a while.
    fn stand_in(&mut self) -> Box<dyn Sink> {
        let away = Away {
            name: format!("{} (away)", self.sink.name()),
            null: Null::new(self.format, None),
        };
        let old = std::mem::replace(&mut self.sink, Box::new(away));
        // Its callback counts on until it is stopped, on counts of its own.
        self.leave_counts();
        self.stats.unheard.store(true, Ordering::Relaxed);
        self.renew();
        (self.pending, self.changed) = (true, true);
        old
    }

    /// How long the sound on the ring plays for: what the card has before
    /// it runs out.
    pub fn buffered(&self) -> Duration {
        let held = (self.format.ahead * self.format.channels).saturating_sub(self.ring.slots());
        let frames = held / self.format.channels;
        Duration::from_secs_f64(frames as f64 / self.format.rate as f64)
    }

    /// Wake the calling thread from now on when the device took some of what
    /// the ring holds: there is room for more.
    pub fn wakes_me(&self) {
        self.stats.maker.get_or_init(std::thread::current);
    }

    /// Whether the ring has room for one more block.
    pub fn room(&self) -> bool {
        self.ring.slots() >= self.turn * self.format.channels
    }

    /// Put one block of `frames` frames on the ring: `from` as the patch
    /// gave it, with `channels` a frame. A patch with no `audio.out` gives
    /// nothing, and that is a block of silence. Call it only when there is
    /// [`Sound::room`].
    pub fn push(&mut self, from: &[f32], channels: usize, frames: usize) {
        self.push_all(from, channels, frames, std::iter::empty());
    }

    /// Frames the card was given so far.
    pub fn pushed(&self) -> u64 {
        self.pushed
    }

    /// The next block comes from another engine than the last: what is heard
    /// goes over from one into the other without a click.
    pub fn swapped(&mut self) {
        self.seam.changed();
    }

    /// [`Sound::push`], with what other outputs of the same card play: the
    /// first of each two, from 0, their sound and its channels.
    pub fn push_all<'a>(
        &mut self,
        from: &[f32],
        channels: usize,
        frames: usize,
        others: impl Iterator<Item = (usize, &'a [f32], usize)>,
    ) {
        let frames = frames.min(crate::BLOCK);
        let block = &mut self.block[..frames * self.format.channels];
        block.fill(0.0);
        let step = |seconds: f32| frames as f32 / (seconds * self.format.rate as f32);
        let gain = crate::card_level::linear(self.volume);
        self.gain += (gain - self.gain).clamp(-step(GLIDE_DOWN), step(GLIDE_UP));
        let to = if self.muted { 0.0 } else { self.gain };
        if self.level > 0.0 || to > 0.0 {
            let device = self.format.channels;
            lay_out_at(from, channels, block, device, self.sink.first());
            for (first, bus, channels) in others.filter(|(first, ..)| first + 1 < device) {
                lay_out_at(bus, channels, block, device, first);
            }
        }
        (self.seam).pass(block, self.format.channels, self.format.rate as f32);
        if self.level != 1.0 || to != 1.0 {
            let step = (to - self.level) / frames as f32;
            for (n, frame) in block.chunks_mut(self.format.channels).enumerate() {
                let level = self.level + step * (n + 1) as f32;
                frame.iter_mut().for_each(|sample| *sample *= level);
            }
            self.level = to;
        }
        if block.iter().any(|s| s.abs() > silence_at(to)) {
            let ring = Duration::from_secs_f64(self.format.ahead_ms() / 1000.0);
            let until = Instant::now() + QUIET_AFTER + ring;
            self.quiet_at = Some(self.quiet_at.map_or(until, |at| at.max(until)));
        }
        if let Ok(chunk) = self.ring.write_chunk_uninit(block.len()) {
            chunk.fill_from_iter(block.iter().copied());
            self.pushed += frames as u64;
        }
    }

    /// The frame of the patch the card plays at the moment `at`, with a
    /// fraction: the frames it has taken, and the time since it last took
    /// some at the rate it plays. It is never put further than one period
    /// past what the card took, so a card that stopped is not run ahead of.
    /// A moment from before the card took its last ones is as much earlier:
    /// two keys struck apart are told apart, however late they are read.
    /// Before the card starts it is the first frame the card will play.
    pub fn heard(&self, at: Instant) -> f64 {
        let s = &self.stats;
        // The callback writes `played` and then `called_at`: read until
        // both are from the same call.
        let (played, called) = loop {
            let called = s.called_at.load(Ordering::Acquire);
            let played = s.played.load(Ordering::Acquire);
            if s.called_at.load(Ordering::Acquire) == called {
                break (played, called);
            }
        };
        let base = (played + self.skipped) as f64;
        if called == 0 {
            return base;
        }
        let called = s.epoch + Duration::from_nanos(called);
        let (rate, period) = (self.format.rate as f64, self.format.period as f64);
        match at.checked_duration_since(called) {
            Some(since) => base + (since.as_secs_f64() * rate).min(period),
            None => (base - ((called - at).as_secs_f64() * rate).min(period)).max(0.0),
        }
    }

    /// When the first frame of the block that is made next is heard, as
    /// far as the card says how long it takes.
    pub fn next_at(&self) -> Instant {
        let s = &self.stats;
        let (played, called, later) = loop {
            let called = s.called_at.load(Ordering::Acquire);
            let played = s.played.load(Ordering::Acquire);
            let later = s.later.load(Ordering::Acquire);
            if s.called_at.load(Ordering::Acquire) == called {
                break (played, called, later);
            }
        };
        let ahead = self.pushed.saturating_sub(played + self.skipped);
        let ahead = Duration::from_secs_f64(ahead as f64 / self.format.rate as f64);
        match called {
            0 => Instant::now() + ahead,
            _ => s.epoch + Duration::from_nanos(called + later) + ahead,
        }
    }

    /// What the device has done: `played`, `underruns`, `silent` and
    /// `longest`, in frames where it is a length.
    pub fn counts(&self) -> [u64; 4] {
        let s = &self.stats;
        [
            s.played.load(Ordering::Relaxed),
            s.underruns.load(Ordering::Relaxed),
            s.silent.load(Ordering::Relaxed),
            s.longest.load(Ordering::Relaxed),
        ]
    }

    /// Whether the card plays and has not asked for sound over the last
    /// [`STALLED`] looks. Looks are counted and not time, so that a
    /// computer that was held for a while does not count as a card that was.
    fn stalled(&mut self) -> bool {
        if self.stood_at.elapsed() < STALL_LOOK {
            return false;
        }
        self.stood_at = Instant::now();
        let called = self.stats.called_at.load(Ordering::Acquire);
        if self.waiting() || self.pending || called != self.stood.0 {
            self.stood = (called, 0);
            return false;
        }
        self.stood.1 += 1;
        let asked = called != self.began;
        self.stood.1 >= if asked { STALLED } else { STALLED * 3 }
    }

    /// The lines to say to every client: problems of the device, and at
    /// most once a second how often the card was given silence because the
    /// engine was late, as `underrun <times> <milliseconds of silence>`.
    pub fn news(&mut self) -> Vec<String> {
        let mut lines: Vec<String> = self
            .sink
            .problems()
            .into_iter()
            .map(|p| format!("problem the sound device: {p}"))
            .collect();
        let stalled = self.stalled();
        // A card played directly says so itself.
        let gone = !self.pending && self.sink.by_hand().is_some() && self.sink.lost();
        if stalled || gone || self.looked_at.elapsed() >= Duration::from_secs(1) {
            self.looked_at = Instant::now();
            if !self.pending && (stalled || self.sink.lost()) {
                let how = match stalled {
                    true => "stopped asking for sound",
                    false => "was lost",
                };
                self.gone = format!("{} {how}", self.sink.name());
                self.lost = Some(self.sink.name().to_string());
                (self.last_loss, self.unanswered) = (None, 0);
                let old = self.stand_in();
                self.look_for(Some(old));
            } else if self.pending {
                match &self.look {
                    None => self.look_for(None),
                    // One that never ends is left behind, and asked again
                    // ever more rarely.
                    Some((_, since)) if since.elapsed() > patience(self.unanswered) => {
                        self.unanswered += 1;
                        lines.extend(self.away("the sound system does not answer"));
                        self.look_for(None);
                    }
                    Some(_) => {}
                }
            }
        }
        let found = self
            .look
            .as_ref()
            .and_then(|(asked, _)| asked.try_recv().ok());
        if let Some(found) = found {
            let look = self.look.take();
            // It waited for a card to be plugged in: the next look does too.
            if look.is_some_and(|(_, since)| since.elapsed() >= LOOK_WAITS) {
                self.looked_at -= LOOK_WAITS;
            }
            self.unanswered = 0;
            match found {
                Ok(sink) if sink.format().rate != self.format.rate => self.other_rate = true,
                Ok(sink) => {
                    let gone = match self.nowhere {
                        true => String::new(),
                        false => format!("the sound device {}: ", self.gone),
                    };
                    self.settle(sink);
                    lines.push(format!(
                        "problem {gone}it plays on {} now",
                        self.sink.name()
                    ));
                }
                Err(e) => lines.extend(self.away(&e)),
            }
        }
        // A device opened again starts once the engine has filled its ring.
        if self.waiting() && !self.room() {
            match self.start() {
                Ok(()) => self.last_start = None,
                Err(e) => {
                    let line = format!("problem the sound device: {e}");
                    // A device that keeps failing is said once.
                    if self.last_start.as_deref() != Some(line.as_str()) {
                        lines.push(line.clone());
                    }
                    self.last_start = Some(line);
                }
            }
        }
        let [_, underruns, silent, _] = self.counts();
        if self.pending {
            // Nobody hears what a stand-in misses.
            self.said = (underruns, silent);
        }
        let quiet = self
            .said_at
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(1));
        if underruns > self.said.0 && quiet {
            let ms = (silent - self.said.1) as f64 * 1000.0 / self.format.rate as f64;
            lines.push(format!("underrun {} {ms:.1}", underruns - self.said.0));
            self.said = (underruns, silent);
            self.said_at = Some(Instant::now());
        }
        lines
    }

    /// Say why the device is still away: once, not every second, and not at
    /// all when none was there yet, which was said at the start.
    fn away(&mut self, why: &str) -> Option<String> {
        let line = format!("problem the sound device {}: {why}", self.gone);
        let new = !self.nowhere && self.last_loss.as_deref() != Some(line.as_str());
        self.last_loss = Some(line.clone());
        new.then_some(line)
    }

    /// The answer to `audio`: the device, its format and its counts.
    pub fn describe(&self) -> String {
        let f = &self.format;
        let [played, underruns, silent, longest] = self.counts();
        format!(
            "audio device={:?} rate={} channels={} period={} ahead={} latency_ms={:.1} \
             asked_ms={:.1} played={played} underruns={underruns} silent={silent} longest={longest} \
             held_ms={:.1} muted={} level={:.2} direct={}{}",
            self.sink.name(),
            f.rate,
            f.channels,
            f.period,
            f.ahead,
            f.ahead_ms(),
            self.settings.latency_ms,
            self.held.as_secs_f64() * 1000.0,
            if self.muted { "yes" } else { "no" },
            self.volume,
            if self.by_hand { "yes" } else { "no" },
            self.late.says(),
        )
    }

    /// Stop the device.
    pub fn stop(&mut self) -> Result<(), String> {
        self.sink.stop()
    }
}

/// A ring that holds what the device plays in `format`, and its reading end.
fn ring(format: Format, stats: &Arc<Stats>) -> (rtrb::Producer<f32>, Feed) {
    ring_of(format, format.ahead, stats)
}

/// A ring of `frames` frames for what the device plays in `format`, and
/// its reading end.
pub fn ring_of(format: Format, frames: usize, stats: &Arc<Stats>) -> (rtrb::Producer<f32>, Feed) {
    let (ring, reader) = rtrb::RingBuffer::new(frames * format.channels);
    // A new ring plays from the start: the card it feeds is not let go.
    stats.fade.store(false, Ordering::Release);
    stats.faded.store(false, Ordering::Release);
    stats.played_out.store(false, Ordering::Release);
    let fade = (FADE_SECONDS * format.rate as f64).max(1.0);
    let feed = Feed {
        ring: reader,
        stats: stats.clone(),
        channels: format.channels,
        gap: 0,
        dry: false,
        gain: 1.0,
        step: (1.0 / fade) as f32,
        cover: Cover::new(format.channels, format.rate as f32),
    };
    (ring, feed)
}

/// What the stand-in is called while no device was there yet.
pub const NOWHERE: &str = "No sound card";

/// What plays while a lost device is away: the null device's clock, under
/// a name that says whose place it keeps.
struct Away {
    name: String,
    null: Null,
}

impl Sink for Away {
    fn name(&self) -> &str {
        &self.name
    }

    fn format(&self) -> Format {
        self.null.format()
    }

    fn start(&mut self, feed: Feed) -> Result<(), String> {
        self.null.start(feed)
    }

    fn stop(&mut self) -> Result<(), String> {
        self.null.stop()
    }

    fn halt(&mut self) -> Result<(), String> {
        self.null.halt()
    }
}

/// A device for tests that opens and does not start, as a card that is
/// taken by another program can.
struct Unstartable(Format);

impl Sink for Unstartable {
    fn name(&self) -> &str {
        UNSTARTABLE
    }

    fn format(&self) -> Format {
        self.0
    }

    fn start(&mut self, _: Feed) -> Result<(), String> {
        Err(format!("{UNSTARTABLE} does not start (a device for tests)"))
    }

    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
}

/// A null device for tests that is lost a third of a second after it
/// starts.
struct Losing {
    null: Null,
    started: Option<Instant>,
}

impl Sink for Losing {
    fn name(&self) -> &str {
        LOSING
    }

    fn format(&self) -> Format {
        self.null.format()
    }

    fn start(&mut self, feed: Feed) -> Result<(), String> {
        self.started = Some(Instant::now());
        self.null.start(feed)
    }

    fn stop(&mut self) -> Result<(), String> {
        self.null.stop()
    }

    fn halt(&mut self) -> Result<(), String> {
        self.null.halt()
    }

    fn lost(&mut self) -> bool {
        self.started
            .is_some_and(|at| at.elapsed() > Duration::from_millis(330))
    }
}

/// A null device for tests that is there while a file is.
struct Plugged {
    null: Null,
    file: Option<PathBuf>,
}

impl Sink for Plugged {
    fn name(&self) -> &str {
        self.null.name()
    }

    fn format(&self) -> Format {
        self.null.format()
    }

    fn start(&mut self, feed: Feed) -> Result<(), String> {
        self.null.start(feed)
    }

    fn stop(&mut self) -> Result<(), String> {
        self.null.stop()
    }

    fn lost(&mut self) -> bool {
        !self.file.as_ref().is_some_and(|file| file.exists())
    }
}

/// The device that plays nothing. A thread takes a period of sound from the
/// ring each time a card would, on a steady clock, and keeps it for
/// `--capture` if asked.
pub struct Null {
    format: Format,
    /// The name it is listed under: [`NULL`], or a device for tests.
    name: String,
    /// How much faster its clock runs than the computer's: 1, or a little
    /// more or less for a device for tests ([`CLOCKED`]).
    speed: f64,
    capture: Option<PathBuf>,
    running: Option<(Arc<AtomicBool>, std::thread::JoinHandle<Vec<f32>>)>,
    /// What it took for `--capture` before it was last halted.
    kept: Vec<f32>,
}

impl Null {
    /// A null device of this format, that writes what it took to `capture`.
    pub fn new(format: Format, capture: Option<PathBuf>) -> Null {
        Null {
            format,
            name: NULL.to_string(),
            speed: 1.0,
            capture,
            running: None,
            kept: Vec::new(),
        }
    }
}

impl Sink for Null {
    fn name(&self) -> &str {
        &self.name
    }

    fn format(&self) -> Format {
        self.format
    }

    fn start(&mut self, mut feed: Feed) -> Result<(), String> {
        let format = self.format;
        let keep = self.capture.is_some();
        // A capture goes on after a halt, up to the most it holds.
        let most = (CAPTURE_SECONDS * format.rate as usize * format.channels)
            .saturating_sub(self.kept.len());
        let done = Arc::new(AtomicBool::new(false));
        let stop = done.clone();
        let speed = self.speed;
        let thread = std::thread::Builder::new()
            .name("oj null device".into())
            .spawn(move || {
                first::come_first(first::Carries::Card);
                let mut buffer = vec![0.0f32; format.period * format.channels];
                let mut kept = Vec::new();
                let each =
                    Duration::from_secs_f64(format.period as f64 / format.rate as f64 / speed);
                let mut next = Instant::now();
                while !stop.load(Ordering::Relaxed) {
                    // A card's clock is steady: a late period is taken at
                    // once, so that the rate holds on average.
                    next += each;
                    if let Some(wait) = next.checked_duration_since(Instant::now()) {
                        std::thread::sleep(wait);
                    }
                    feed.fill(&mut buffer, |s| s);
                    if keep && kept.len() < most {
                        kept.extend_from_slice(&buffer);
                    }
                }
                kept
            })
            .map_err(|e| format!("the null device did not start: {e}"))?;
        self.running = Some((done, thread));
        Ok(())
    }

    fn halt(&mut self) -> Result<(), String> {
        let Some((done, thread)) = self.running.take() else {
            return Ok(());
        };
        done.store(true, Ordering::Relaxed);
        let kept = thread
            .join()
            .map_err(|_| "the null device failed".to_string())?;
        self.kept.extend(kept);
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        let halted = self.halt();
        let Some(path) = self.capture.take() else {
            return halted;
        };
        let kept = std::mem::take(&mut self.kept);
        halted?;
        crate::wav::write(&path, &kept, self.format.channels as u16, self.format.rate)
            .map_err(|e| format!("{}: {e}", path.display()))
    }
}

impl Drop for Null {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// Sound cards through `cpal`. The choice of a config, the classing of
/// errors that mean the device is gone and the watch on the default device
/// are taken from the app's old native host.
#[cfg(feature = "cpal")]
pub(crate) mod card {
    use super::{Feed, Format, Settings, Sink};
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{
        BufferSize, SampleFormat, StreamConfig, SupportedBufferSize, SupportedStreamConfig,
    };
    use oj_wire::first;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::Arc;
    use std::time::Duration;

    struct Card {
        name: String,
        first: usize,
        device: cpal::Device,
        config: StreamConfig,
        sample_format: SampleFormat,
        format: Format,
        stream: Option<cpal::Stream>,
        errors: (Sender<String>, Receiver<String>),
        /// Set by cpal's error thread when the device went away.
        gone: Arc<AtomicBool>,
        /// When the patch plays on the default output: which device that
        /// was, to notice that the default changed.
        default: Option<Followed>,
    }

    /// Which device is the default output, cheaply compared: its id, rate
    /// and channels.
    #[derive(PartialEq, Eq)]
    struct Identity(String, u32, u16);

    fn identity(device: &cpal::Device, input: bool) -> Option<Identity> {
        let config = match input {
            true => device.default_input_config().ok()?,
            false => device.default_output_config().ok()?,
        };
        let id = device.id().ok()?.to_string();
        Some(Identity(id, config.sample_rate(), config.channels()))
    }

    /// Whether the default device is still the one it was. The sound system
    /// is asked once a second on a thread of its own: it can take ten
    /// milliseconds to answer, which the sound does not wait for.
    pub(crate) struct Followed(Arc<AtomicBool>);

    impl Followed {
        /// Watch that the default stays `device`, which is it now.
        pub(crate) fn watch(device: &cpal::Device, input: bool) -> Followed {
            let changed = Arc::new(AtomicBool::new(false));
            // ALSA's default has one name whatever it leads to, and PipeWire
            // or PulseAudio behind it moves what plays by itself. To ask
            // opens it anew each time.
            if cfg!(target_os = "linux") {
                return Followed(changed);
            }
            let Some(was) = identity(device, input) else {
                return Followed(changed);
            };
            let told = Arc::downgrade(&changed);
            let watch = move || loop {
                std::thread::sleep(Duration::from_secs(1));
                let Some(told) = told.upgrade() else { return };
                let host = cpal::default_host();
                let now = match input {
                    true => host.default_input_device(),
                    false => host.default_output_device(),
                };
                let now = now.and_then(|device| identity(&device, input));
                if now.is_some_and(|now| now != was) {
                    told.store(true, Ordering::Relaxed);
                    return;
                }
            };
            // Without the thread the patch plays on where it does.
            let _ = std::thread::Builder::new()
                .name("oj default device".into())
                .spawn(watch);
            Followed(changed)
        }

        pub(crate) fn has_changed(&self) -> bool {
            self.0.load(Ordering::Relaxed)
        }
    }

    /// Whether an error means there is no usable device any more.
    pub(crate) fn is_device_absent(error: &cpal::Error) -> bool {
        matches!(
            error.kind(),
            cpal::ErrorKind::DeviceNotAvailable
                | cpal::ErrorKind::HostUnavailable
                | cpal::ErrorKind::DeviceBusy
        )
    }

    pub(crate) fn name_of(device: &cpal::Device) -> String {
        device
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|_| "(a device with no name)".into())
    }

    /// Whether the engine plays or takes samples of this format.
    pub(crate) fn usable(format: SampleFormat) -> bool {
        matches!(
            format,
            SampleFormat::F32 | SampleFormat::I16 | SampleFormat::U16 | SampleFormat::I32
        )
    }

    /// The devices of one side with the names that tell them apart
    /// ([`super::distinct`]), in the order cpal lists them: on Linux those a
    /// person would choose from, by the names they would know (`cards.rs`).
    pub(crate) fn named(
        devices: impl Iterator<Item = cpal::Device>,
        input: bool,
    ) -> Vec<(String, cpal::Device)> {
        let (names, devices): (Vec<String>, Vec<cpal::Device>) = offered(devices, input).unzip();
        super::distinct(&names).into_iter().zip(devices).collect()
    }

    #[cfg(target_os = "linux")]
    fn offered(
        devices: impl Iterator<Item = cpal::Device>,
        input: bool,
    ) -> impl Iterator<Item = (String, cpal::Device)> {
        use crate::cards::{monitor, names, Entry};
        let devices: Vec<cpal::Device> = devices.collect();
        let said: Vec<(String, String)> =
            devices.iter().map(|d| (alsa_id(d), name_of(d))).collect();
        let entries: Vec<Entry> = said.iter().map(|(id, says)| Entry { id, says }).collect();
        let names = names(&entries, input, monitor);
        names
            .into_iter()
            .zip(devices)
            .filter_map(|(name, device)| Some((name?, device)))
    }

    #[cfg(not(target_os = "linux"))]
    fn offered(
        devices: impl Iterator<Item = cpal::Device>,
        _input: bool,
    ) -> impl Iterator<Item = (String, cpal::Device)> {
        devices.map(|device| (name_of(&device), device))
    }

    /// What ALSA calls a device: `plughw:CARD=0,DEV=3`.
    #[cfg(target_os = "linux")]
    fn alsa_id(device: &cpal::Device) -> String {
        device
            .id()
            .map(|id| id.id().to_string())
            .unwrap_or_default()
    }

    /// The device `wanted` names ([`super::wanted`]).
    pub(crate) fn find(
        named: Vec<(String, cpal::Device)>,
        wanted: &str,
    ) -> Option<(String, cpal::Device)> {
        let names: Vec<(&str, String)> = named
            .iter()
            .map(|(name, device)| (name.as_str(), name_of(device)))
            .collect();
        let at = super::wanted(&names, wanted)?;
        named.into_iter().nth(at)
    }

    /// A device as [`super::which`] tells devices apart: its id, when the
    /// sound system gives one, and its own name.
    fn known(device: &cpal::Device) -> (Option<String>, String) {
        (device.id().ok().map(|id| id.to_string()), name_of(device))
    }

    /// Which of `devices` is `wanted`, at most one: by the id the sound
    /// system gives, which two devices of one name do not share, else the
    /// first of its name.
    fn which_of(devices: &[(String, cpal::Device)], wanted: &cpal::Device) -> Option<usize> {
        let known_all: Vec<_> = devices.iter().map(|(_, d)| known(d)).collect();
        super::which(&known_all, &known(wanted))
    }

    /// The devices of one side, outputs or inputs, as cpal lists them.
    /// Only the rates of the formats the engine can open are offered.
    pub(crate) fn listed(input: bool) -> Vec<super::Device> {
        let host = cpal::default_host();
        let (default, devices) = match input {
            false => (host.default_output_device(), host.output_devices()),
            true => (host.default_input_device(), host.input_devices()),
        };
        let Ok(devices) = devices else {
            return Vec::new();
        };
        let named = named(devices, input);
        let default = default.and_then(|d| which_of(&named, &d));
        let mut all = Vec::new();
        for (at, (name, device)) in named.into_iter().enumerate() {
            let own = match input {
                false => device.default_output_config(),
                true => device.default_input_config(),
            };
            // The converting entry of a card takes any number of channels: the
            // card itself says how many outputs it has.
            #[cfg(target_os = "linux")]
            let has = (!input).then(|| crate::direct::alsa_card::outputs(&alsa_id(&device)));
            #[cfg(target_os = "linux")]
            let has = has.flatten();
            #[cfg(not(target_os = "linux"))]
            let has: Option<u16> = None;
            let own = match own {
                Ok(own) => (own.channels(), own.sample_rate()),
                // A card that something plays on cannot be asked, and is still there.
                Err(e) if e.kind() == cpal::ErrorKind::DeviceBusy => (2, 48_000),
                Err(_) => continue, // one that cannot say how it plays is not offered
            };
            let usable_range = |format: SampleFormat, low: u32, high: u32| {
                let (low, high) = (low.max(super::MIN_RATE), high.min(super::MAX_RATE));
                (usable(format) && low <= high).then_some((low, high))
            };
            let ranges: Vec<(u32, u32)> = match input {
                false => device.supported_output_configs().map(|r| {
                    r.filter_map(|r| {
                        usable_range(r.sample_format(), r.min_sample_rate(), r.max_sample_rate())
                    })
                    .collect()
                }),
                true => device.supported_input_configs().map(|r| {
                    r.filter_map(|r| {
                        usable_range(r.sample_format(), r.min_sample_rate(), r.max_sample_rate())
                    })
                    .collect()
                }),
            }
            .unwrap_or_else(|_| vec![(own.1, own.1)]);
            let channels = has.unwrap_or(own.0);
            let card = super::Device {
                default: default == Some(at),
                name,
                channels: own.0,
                rate: own.1,
                ranges,
            };
            let more = (!input).then(|| super::pairs(&card.name, channels));
            let more: Vec<super::Device> = (more.into_iter().flatten())
                .map(|name| super::Device {
                    default: false,
                    name,
                    ..card.clone()
                })
                .collect();
            all.push(card);
            all.extend(more);
        }
        all
    }

    /// The devices of one side as `oj devices` prints them.
    pub(crate) fn lines(input: bool) -> Vec<String> {
        let (verb, none) = match input {
            false => ("plays", "(no sound card was found)"),
            true => ("takes", "(no sound input was found)"),
        };
        let mut lines: Vec<String> = listed(input)
            .into_iter()
            .map(|d| {
                let mut line = format!("{}\t{} channels at {} Hz", d.name, d.channels, d.rate);
                let low = d.ranges.iter().map(|r| r.0).min();
                let high = d.ranges.iter().map(|r| r.1).max();
                if let (Some(low), Some(high)) = (low, high) {
                    line.push_str(&format!(", {verb} {low} to {high} Hz"));
                }
                if d.default {
                    line.push_str(" (default)");
                }
                line
            })
            .collect();
        if lines.is_empty() {
            lines.push(none.into());
        }
        lines
    }

    pub fn devices() -> Vec<String> {
        lines(false)
    }

    /// The periods a device can be opened with, from the least to the most,
    /// when it says.
    pub(crate) fn periods(
        device: &cpal::Device,
        config: &SupportedStreamConfig,
        input: bool,
    ) -> Option<(u32, u32)> {
        let listed = match config.buffer_size() {
            SupportedBufferSize::Range { min, max } => (*min, *max),
            SupportedBufferSize::Unknown => return None,
        };
        #[cfg(target_os = "linux")]
        let (least, most) = at_rate(device, config, input).unwrap_or(listed);
        #[cfg(not(target_os = "linux"))]
        let (least, most) = {
            let _ = (device, input);
            listed
        };
        let wakes = super::least_period(config.sample_rate());
        Some((least.max(wakes).min(most), most))
    }

    /// The periods an ALSA device takes at the very rate it is opened at.
    /// cpal lists them for all its rates together: a card behind ALSA's
    /// mixer, which has one period only, seems to take shorter ones there
    /// and is then refused.
    #[cfg(target_os = "linux")]
    fn at_rate(
        device: &cpal::Device,
        config: &SupportedStreamConfig,
        input: bool,
    ) -> Option<(u32, u32)> {
        use alsa::pcm::{Access, Format, HwParams, PCM};
        let format = match config.sample_format() {
            SampleFormat::F32 => Format::float(),
            SampleFormat::I16 => Format::s16(),
            SampleFormat::U16 => Format::u16(),
            SampleFormat::I32 => Format::s32(),
            _ => return None,
        };
        let side = match input {
            true => alsa::Direction::Capture,
            false => alsa::Direction::Playback,
        };
        // Not blocking: a card in use says so at once, as cpal asks too.
        let pcm = PCM::new(device.id().ok()?.id(), side, true).ok()?;
        let hw = HwParams::any(&pcm).ok()?;
        hw.set_access(Access::RWInterleaved).ok()?;
        hw.set_format(format).ok()?;
        hw.set_channels(config.channels().into()).ok()?;
        hw.set_rate(config.sample_rate(), alsa::ValueOr::Nearest)
            .ok()?;
        // cpal opens a card with a buffer of two periods.
        let most = hw
            .get_period_size_max()
            .ok()?
            .min(hw.get_buffer_size_max().ok()? / 2);
        let least = hw.get_period_size_min().ok()?.max(1);
        let most = u32::try_from(most).unwrap_or(u32::MAX);
        let least = u32::try_from(least).ok()?;
        (least <= most).then_some((least, most))
    }

    pub fn open(
        name: Option<&str>,
        settings: &Settings,
        by_hand: bool,
    ) -> Result<Box<dyn Sink>, String> {
        // ALSA prints what it tried on the way to every answer: a card that
        // is away would fill the log, asked for each second. What matters
        // comes back as the error.
        #[cfg(target_os = "linux")]
        let _ = alsa::Output::local_error_handler();
        let host = cpal::default_host();
        let follows_default = matches!(name, None | Some("default"));
        let name_asked = name;
        let (name, device) = match name {
            None | Some("default") => {
                let device = host
                    .default_output_device()
                    .ok_or("this computer has no sound card to play on (oj devices lists them)")?;
                // Named as `devices` lists it, among others of its name.
                let all = host
                    .output_devices()
                    .map(|all| named(all, false))
                    .unwrap_or_default();
                let name = which_of(&all, &device)
                    .and_then(|at| all.into_iter().nth(at))
                    .map_or_else(|| name_of(&device), |(name, _)| name);
                (name, device)
            }
            Some(wanted) => {
                let all = host
                    .output_devices()
                    .map_err(|e| format!("the sound system: {e}"))?;
                find(named(all, false), super::pair(wanted).0).ok_or_else(|| {
                    format!("there is no sound device '{wanted}' (oj devices lists them)")
                })?
            }
        };
        let first = name_asked.map_or(0, |name| super::pair(name).1);
        // A card asked for by its name is played directly.
        #[cfg(target_os = "linux")]
        if by_hand && !follows_default {
            let id = alsa_id(&device);
            let inputs = host.input_devices().ok();
            let input = inputs.and_then(|all| {
                let same = |(_, device): &(String, cpal::Device)| alsa_id(device) == id;
                named(all, true).into_iter().find(same)
            });
            let input = input.map(|(name, _)| name);
            let (rate, latency) = (settings.rate, settings.latency_ms);
            let asked = (name.as_str(), first);
            let opened = crate::direct::alsa_card::open(&id, asked, input, rate, latency);
            if let Some(opened) = opened {
                return opened;
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = by_hand;
        let default = device
            .default_output_config()
            .map_err(|e| format!("{name}: {e}"))?;
        let rate = settings.rate.unwrap_or(default.sample_rate());
        super::playable(rate).map_err(|e| format!("{name}: {e}"))?;
        let ranges: Vec<_> = device
            .supported_output_configs()
            .map_err(|e| format!("{name}: {e}"))?
            .collect();
        let best = ranges
            .iter()
            .filter(|r| r.min_sample_rate() <= rate && rate <= r.max_sample_rate())
            .filter(|r| usable(r.sample_format()))
            .filter(|r| first == 0 || usize::from(r.channels()) >= first + 2)
            .max_by_key(|r| {
                (
                    r.channels() == default.channels(),
                    // No more than it takes to reach the outputs asked for.
                    std::cmp::Reverse(if first == 0 { 0 } else { r.channels() }),
                    r.sample_format() == SampleFormat::F32,
                    r.channels() >= 2,
                )
            })
            .ok_or_else(|| {
                let rates: Vec<String> = ranges
                    .iter()
                    .map(|r| format!("{} to {} Hz", r.min_sample_rate(), r.max_sample_rate()))
                    .collect();
                format!(
                    "{name} does not play at {rate} Hz (it plays {}). Leave out --rate to run \
                     the patch at the device's {} Hz; oj does not resample",
                    rates.join(", "),
                    default.sample_rate()
                )
            })?
            .with_sample_rate(rate);
        let range = periods(&device, &best, false);
        let format = Format::for_card(rate, best.channels() as usize, settings.latency_ms, range);
        let buffer_size = match range {
            Some(_) => BufferSize::Fixed(format.period as u32),
            None => BufferSize::Default,
        };
        // The device it plays on, not whatever is the default by now: a
        // default that changed while it opened is noticed.
        let default = follows_default.then(|| Followed::watch(&device, false));
        Ok(Box::new(Card {
            name: super::name_of_pair(&name, first),
            first,
            device,
            config: StreamConfig {
                channels: best.channels(),
                sample_rate: rate,
                buffer_size,
            },
            sample_format: best.sample_format(),
            format,
            stream: None,
            errors: mpsc::channel(),
            gone: Arc::new(AtomicBool::new(false)),
            default,
        }))
    }

    fn build<T>(card: &Card, config: StreamConfig, mut feed: Feed) -> Result<cpal::Stream, String>
    where
        T: cpal::SizedSample + cpal::FromSample<f32>,
    {
        let errors = card.errors.0.clone();
        let gone = card.gone.clone();
        let (channels, rate) = (config.channels as usize, config.sample_rate as f64);
        card.device
            .build_output_stream::<T, _, _>(
                config,
                move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
                    first::come_first(first::Carries::Card);
                    let at = info.timestamp();
                    let lasts = Duration::from_secs_f64((data.len() / channels) as f64 / rate);
                    feed.heard_after(at.playback.duration_since(at.callback) + lasts);
                    feed.fill(data, <T as cpal::Sample>::from_sample)
                },
                // On cpal's error thread, not the device's clock.
                move |e| {
                    if is_device_absent(&e) {
                        gone.store(true, Ordering::Relaxed);
                    }
                    let _ = errors.send(e.to_string());
                },
                None,
            )
            .map_err(|e| format!("{}: {e}", card.name))
    }

    impl Sink for Card {
        fn name(&self) -> &str {
            &self.name
        }

        fn format(&self) -> Format {
            self.format
        }

        fn first(&self) -> usize {
            self.first
        }

        fn start(&mut self, feed: Feed) -> Result<(), String> {
            let config = self.config;
            let stream = match self.sample_format {
                SampleFormat::F32 => build::<f32>(self, config, feed),
                SampleFormat::I16 => build::<i16>(self, config, feed),
                SampleFormat::U16 => build::<u16>(self, config, feed),
                SampleFormat::I32 => build::<i32>(self, config, feed),
                other => Err(format!(
                    "{}: samples of {other:?} are not played",
                    self.name
                )),
            }?;
            stream
                .play()
                .map_err(|e| format!("{}: did not start: {e}", self.name))?;
            self.stream = Some(stream);
            Ok(())
        }

        fn stop(&mut self) -> Result<(), String> {
            // Dropping the stream stops the callback.
            drop(self.stream.take());
            Ok(())
        }

        fn problems(&mut self) -> Vec<String> {
            self.errors.1.try_iter().collect()
        }

        fn lost(&mut self) -> bool {
            if self.gone.load(Ordering::Relaxed) {
                return true;
            }
            self.default.as_ref().is_some_and(Followed::has_changed)
        }
    }
}

/// Without the `cpal` feature there are no sound cards, only the null device.
#[cfg(not(feature = "cpal"))]
mod card {
    use super::{Device, Settings, Sink};

    pub fn devices() -> Vec<String> {
        vec!["(this oj was built without sound cards: build it with --features cpal)".into()]
    }

    pub(crate) fn listed(_input: bool) -> Vec<Device> {
        Vec::new()
    }

    pub fn open(_: Option<&str>, _: &Settings, _: bool) -> Result<Box<dyn Sink>, String> {
        Err(
            "this oj was built without sound cards: build it with `cargo build --release \
             --features cpal` (on Linux that needs the ALSA headers, libasound2-dev), or play \
             on --device null"
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A card for the tests: it fails to start as often as it is told, says
    /// it is lost as often as it is told, and takes nothing.
    struct Flaky {
        fails: Arc<std::sync::atomic::AtomicUsize>,
        losses: usize,
        started: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl Sink for Flaky {
        fn name(&self) -> &str {
            "flaky"
        }
        fn format(&self) -> Format {
            Format::new(48_000, 2, 40.0)
        }
        fn start(&mut self, _: Feed) -> Result<(), String> {
            if self.fails.load(Ordering::Relaxed) > 0 {
                self.fails.fetch_sub(1, Ordering::Relaxed);
                return Err("busy".into());
            }
            self.started.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn stop(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn lost(&mut self) -> bool {
            let lost = self.losses > 0;
            self.losses = self.losses.saturating_sub(1);
            lost
        }
    }

    fn flaky(fails: usize, losses: usize) -> (Sound, Arc<std::sync::atomic::AtomicUsize>) {
        let started = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let sink = Flaky {
            fails: Arc::new(std::sync::atomic::AtomicUsize::new(fails)),
            losses,
            started: started.clone(),
        };
        (Sound::new(Box::new(sink)), started)
    }

    #[test]
    fn a_glide_up_goes_on_where_the_card_opens_again() {
        let (mut sound, _) = flaky(0, 0);
        sound.begin_at(0.2);
        assert_eq!(sound.gain, crate::card_level::linear(0.2));
        sound.set_volume(1.0);
        sound.push(&[0.0; 128], 2, 64);
        let glides = sound.gain;
        assert!(glides < 0.1, "it is on its way: {glides}");
        sound.begin_at(1.0);
        assert_eq!(sound.gain, glides);
        // Turned down on its way, it begins there.
        sound.begin_at(0.1);
        assert_eq!(sound.gain, crate::card_level::linear(0.1));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_card_is_never_asked_for_a_period_pipewire_does_not_wake_for() {
        for (rate, least) in [(44_100, 64), (48_000, 64), (96_000, 128), (192_000, 256)] {
            assert_eq!(least_period(rate), least);
        }
    }

    #[test]
    fn a_card_that_stops_asking_for_sound_is_said_and_opened_again() {
        let mut sound = Sound::open(
            &Settings {
                device: Some(NULL.into()),
                latency_ms: 40.0,
                ..Settings::default()
            },
            48_000,
        )
        .unwrap();
        // A card that starts and never asks.
        let (sink, _) = flaky(0, 0);
        sound.sink = sink.sink;
        fill(&mut sound);
        sound.start().unwrap();
        for _ in 0..STALLED * 3 {
            assert!(!sound.standing_in());
            sound.stood_at = Instant::now() - STALL_LOOK;
            assert!(sound.news().is_empty());
        }
        assert_eq!(
            next_news(&mut sound),
            ["problem the sound device flaky stopped asking for sound: it plays on null now"]
        );
        // The one opened again waits for a full ring, and then plays.
        fill(&mut sound);
        assert!(sound.news().is_empty());
        std::thread::sleep(Duration::from_millis(60));
        assert!(sound.counts()[0] > 0);
        sound.sink.stop().unwrap();
    }

    /// What is said next, once the sound system has answered.
    fn next_news(sound: &mut Sound) -> Vec<String> {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let said = sound.news();
            if !said.is_empty() {
                return said;
            }
            assert!(Instant::now() < until, "nothing is said");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn a_sound_system_that_never_answers_holds_up_nothing() {
        let (mut sound, _) = flaky(0, 1);
        fill(&mut sound);
        sound.news();
        sound.looked_at = Instant::now() - Duration::from_secs(2);
        sound.news();
        assert!(sound.standing_in());
        // The look is stuck for good: it is said, and asked again.
        let (_stuck, asked) = mpsc::channel();
        sound.settings = Settings {
            device: Some(NULL.into()),
            latency_ms: 40.0,
            ..Settings::default()
        };
        sound.look = Some((asked, Instant::now() - ANSWERS_WITHIN * 3));
        sound.looked_at = Instant::now() - Duration::from_secs(2);
        let said = sound.news();
        assert!(said[0].contains("does not answer"), "{said:?}");
        let said = next_news(&mut sound);
        assert!(said[0].contains("it plays on null now"), "{said:?}");
    }

    fn fill(sound: &mut Sound) {
        let block = vec![0.0; crate::BLOCK * 2];
        while sound.room() {
            sound.push(&block, 2, crate::BLOCK);
        }
    }

    #[test]
    fn a_device_is_offered_at_the_usual_rates_it_plays_and_its_own() {
        let card = Device {
            name: "Card \"2\"".into(),
            default: true,
            channels: 2,
            rate: 47_999,
            ranges: vec![(44_100, 48_000)],
        };
        assert_eq!(card.rates(), [44_100, 47_999, 48_000]);
        let line = card.line("output", false);
        assert_eq!(
            line,
            "output \"Card \\\"2\\\"\" default=yes current=no channels=2 rate=47999 rates=44100,47999,48000"
        );
        // The name comes back as it was from the line, quoted or not.
        let quoted = line
            .split(" default=")
            .next()
            .unwrap()
            .trim_start_matches("output ");
        assert_eq!(unquote(quoted), "Card \"2\"");
        // What `{:?}` escapes comes back too.
        for name in ["USB\tAudio", "a\u{7}b", "it's \\ \"here\"\n"] {
            assert_eq!(unquote(&format!("{name:?}")), name);
        }
        assert_eq!(unquote("\"a\\qb\""), "a\\qb");
        assert_eq!(unquote("  USB Audio "), "USB Audio");
        assert!(Device::null().rates().contains(&192_000));
    }

    #[test]
    fn a_card_let_go_fades_at_once_and_the_next_one_counts_on_from_the_same_frame() {
        let settings = Settings {
            device: Some(NULL.into()),
            latency_ms: 10.0,
            ..Settings::default()
        };
        let mut sound = Sound::open(&settings, 48_000).unwrap();
        let tone = vec![0.5; crate::BLOCK * 2];
        while sound.room() {
            sound.push(&tone, 2, crate::BLOCK);
        }
        sound.start().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        assert!(sound.sounding());
        while sound.room() {
            sound.push(&tone, 2, crate::BLOCK);
        }
        let pushed = sound.pushed;
        let late = sound.counts()[1];
        sound.let_go().unwrap();
        // It faded, and the silence after it is not counted as the
        // engine's lateness.
        assert!(sound.stats.faded.load(Ordering::Acquire));
        assert!(sound.counts()[0] <= pushed);
        assert_eq!(sound.counts()[1], late);
        let faster = Settings {
            rate: Some(96_000),
            ..settings.clone()
        };
        let old = sound.replace(open(&faster, 96_000).unwrap(), faster);
        assert_eq!(old.settings.rate, None);
        assert_eq!(sound.format().rate, 96_000);
        assert!(sound.waiting(), "it waits for a full ring");
        // Frames go on from the next one the patch makes: what the old ring
        // held past the fade is not played.
        let heard = sound.heard(Instant::now()) - pushed as f64;
        assert!(
            (0.0..=sound.format().period as f64).contains(&heard),
            "{heard}"
        );
        // It fades in over its first block.
        sound.push(&tone, 2, crate::BLOCK);
        let mut feed = sound.feed.take().unwrap();
        let mut out = vec![1.0; crate::BLOCK * 2];
        feed.fill(&mut out, |s| s);
        assert!(
            out[0] < 0.05 && (out[out.len() - 1] - 0.5).abs() < 1e-6,
            "{out:?}"
        );
    }

    #[test]
    fn the_callback_fades_what_it_plays_and_then_plays_silence_that_is_not_late() {
        let format = Format::new(48_000, 2, 40.0);
        let stats = Arc::new(Stats::default());
        let (mut ring, mut feed) = ring(format, &stats);
        let frames = format.ahead;
        for _ in 0..frames * 2 {
            ring.push(0.5).unwrap();
        }
        stats.fade.store(true, Ordering::Release);
        let mut out = vec![1.0f32; 512 * 2];
        feed.fill(&mut out, |s| s);
        let fade = (FADE_SECONDS * 48_000.0) as usize;
        assert!((out[0] - 0.5).abs() < 0.01, "{}", out[0]);
        assert!(out[2 * (fade / 2)] > 0.1 && out[2 * (fade / 2)] < 0.4);
        assert!(out[2 * fade + 2..].iter().all(|s| *s == 0.0));
        assert!(stats.faded.load(Ordering::Acquire));
        feed.fill(&mut out, |s| s);
        assert!(out.iter().all(|s| *s == 0.0));
        assert_eq!(stats.underruns.load(Ordering::Relaxed), 0);
        // A new ring plays again.
        let (_ring, _feed) = super::ring(format, &stats);
        assert!(!stats.fade.load(Ordering::Acquire));
    }

    #[test]
    fn a_card_at_the_longest_latency_fades_before_it_is_stopped() {
        let settings = Settings {
            device: Some(NULL.into()),
            latency_ms: LATENCY_RANGE.1,
            ..Settings::default()
        };
        let mut sound = Sound::open(&settings, 48_000).unwrap();
        let tone = vec![0.5; crate::BLOCK * 2];
        while sound.room() {
            sound.push(&tone, 2, crate::BLOCK);
        }
        sound.start().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        sound.let_go().unwrap();
        // Asked of the card and not of the clock: a busy machine wakes this
        // thread late.
        assert!(sound.stats.played_out.load(Ordering::Acquire), "gave up");
        assert!(sound.stats.faded.load(Ordering::Acquire), "it was cut off");
    }

    #[test]
    fn a_card_is_stopped_only_once_it_took_the_faded_sound_and_asked_for_more() {
        // The callback that fades fills a period the device has yet to
        // play: the card is stopped after the next one, on the null
        // card's clock a period later, not at once.
        let settings = Settings {
            device: Some(NULL.into()),
            latency_ms: 200.0,
            ..Settings::default()
        };
        let mut sound = Sound::open(&settings, 48_000).unwrap();
        let tone = vec![0.5; crate::BLOCK * 2];
        while sound.room() {
            sound.push(&tone, 2, crate::BLOCK);
        }
        sound.start().unwrap();
        std::thread::sleep(Duration::from_millis(60));
        let period = Duration::from_secs_f64(sound.format().period as f64 / 48_000.0);
        let began = Instant::now();
        sound.let_go().unwrap();
        assert!(sound.stats.played_out.load(Ordering::Acquire), "cut off");
        assert!(began.elapsed() >= period / 2, "{:?}", began.elapsed());
    }

    #[test]
    fn a_card_that_does_not_start_gives_back_the_old_one_at_its_own_rate() {
        let settings = Settings {
            device: Some(NULL.into()),
            latency_ms: LATENCY_MS,
            ..Settings::default()
        };
        let mut sound = Sound::open(&settings, 48_000).unwrap();
        sound.start().unwrap();
        sound.halt().unwrap();
        let faster = Box::new(Unstartable(Format::new(96_000, 2, LATENCY_MS)));
        let old = sound.replace(faster, settings.clone());
        assert!(sound.start().is_err());
        // The old card is put back, and when it cannot start either the
        // stand-in runs at the rate the patch runs at, not the refused one.
        sound.replace(old.sink, old.settings);
        sound.lose();
        assert_eq!(sound.format().rate, 48_000);
        assert_eq!(sound.settings().rate, None);
    }

    #[test]
    fn a_card_counts_as_sounding_until_its_ring_has_played_out() {
        let tone = vec![0.5; crate::BLOCK * 2];
        let loud = |latency_ms: f32| {
            let settings = Settings {
                device: Some(NULL.into()),
                latency_ms,
                ..Settings::default()
            };
            let mut sound = Sound::open(&settings, 48_000).unwrap();
            sound.push(&tone, 2, crate::BLOCK);
            // As if it had been put on the ring two and a half seconds ago.
            sound.quiet_at = sound
                .quiet_at
                .map(|at| at - QUIET_AFTER - Duration::from_millis(500));
            sound
        };
        assert!(!loud(40.0).sounding());
        let mut sound = loud(1500.0);
        assert!(sound.sounding(), "the last loud block is still on the ring");
        // A card with a short ring takes its place: the block put on the
        // long one still plays out on the card that had it.
        let short = Settings {
            device: Some(NULL.into()),
            latency_ms: 10.0,
            ..Settings::default()
        };
        sound.halt().unwrap();
        sound.replace(open(&short, 48_000).unwrap(), short);
        assert!(sound.sounding(), "a shorter ring shortened it");
    }

    #[test]
    fn a_number_given_to_a_device_never_takes_another_one_s_own_name() {
        let names = ["USB Audio", "USB Audio", "USB Audio (2)", "USB Audio (2)"].map(String::from);
        assert_eq!(
            distinct(&names),
            [
                "USB Audio",
                "USB Audio (3)",
                "USB Audio (2)",
                "USB Audio (2) (2)"
            ]
        );
    }

    #[test]
    fn at_most_one_device_is_the_default_whether_or_not_ids_are_given() {
        let both = |a: Option<&str>, b: Option<&str>| {
            vec![
                (a.map(String::from), "USB Audio".to_string()),
                (b.map(String::from), "USB Audio".to_string()),
            ]
        };
        // By its id when it has one, the second too.
        let wanted = (Some("2".to_string()), "USB Audio".to_string());
        assert_eq!(which(&both(Some("1"), Some("2")), &wanted), Some(1));
        // Without ids, the first of its name, and only that one.
        let nameless = (None, "USB Audio".to_string());
        assert_eq!(which(&both(None, None), &nameless), Some(0));
        assert_eq!(which(&both(Some("1"), None), &nameless), Some(0));
        assert_eq!(which(&both(None, None), &(None, "Other".into())), None);
    }

    #[test]
    fn devices_of_one_name_are_told_apart_in_the_order_listed() {
        let names = ["USB Audio", "Speakers", "USB Audio", "USB Audio"].map(String::from);
        assert_eq!(
            distinct(&names),
            ["USB Audio", "Speakers", "USB Audio (2)", "USB Audio (3)"]
        );
    }

    #[test]
    fn a_device_is_found_by_its_listed_name_and_by_the_sound_system_s() {
        let devices = [
            ("System Default", "Default ALSA Output"),
            (
                "Built-in speakers or headphones",
                "HD-Audio Generic, ALC257 Analog",
            ),
            ("M4 (USB)", "M4, USB Audio"),
        ]
        .map(|(name, own)| (name, own.to_string()));
        assert_eq!(wanted(&devices, "M4 (USB)"), Some(2));
        assert_eq!(wanted(&devices, "speakers"), Some(1));
        assert_eq!(wanted(&devices, "USB Audio"), Some(2));
        // Kept from a list that numbered a card's many entries.
        assert_eq!(
            wanted(&devices, "HD-Audio Generic, ALC257 Analog (2)"),
            Some(1)
        );
        assert_eq!(wanted(&devices, "Focusrite"), None);
    }

    #[test]
    fn no_rate_past_the_highest_is_opened() {
        let null = Settings {
            device: Some(NULL.into()),
            latency_ms: 40.0,
            rate: Some(MAX_RATE + 1),
            ..Settings::default()
        };
        assert!(open(&null, 48_000).err().unwrap().contains("384000"));
        let highest = Settings {
            rate: Some(MAX_RATE),
            ..null
        };
        assert!(open(&highest, 48_000).is_ok());
    }

    #[test]
    fn no_device_is_opened_at_no_rate() {
        let null = Settings {
            device: Some(NULL.into()),
            latency_ms: 40.0,
            ..Settings::default()
        };
        assert!(open(&null, 0).is_err());
        let zero = Settings {
            rate: Some(0),
            ..null.clone()
        };
        assert!(open(&zero, 48_000).is_err());
        assert!(open(&null, 48_000).is_ok());
    }

    #[test]
    fn a_card_that_did_not_start_is_started_again() {
        let (mut sound, started) = flaky(1, 0);
        fill(&mut sound);
        let said = sound.news();
        assert!(said.iter().any(|l| l.contains("busy")), "{said:?}");
        // It waits for a full ring again, and is started once it is.
        assert!(sound.waiting(), "it gave up");
        fill(&mut sound);
        sound.news();
        assert_eq!(started.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn a_card_lost_and_not_found_again_is_looked_for_until_it_is() {
        let (mut sound, _) = flaky(0, 1);
        fill(&mut sound);
        sound.news();
        // It is lost, and what it was opened with cannot be opened again
        // (a test's settings name no latency).
        sound.looked_at = Instant::now() - Duration::from_secs(2);
        let said = next_news(&mut sound);
        assert!(said.iter().any(|l| l.contains("was lost")), "{said:?}");
        // While it is away the patch plays on: the ring is taken from, at
        // the card's rate, so the engine keeps making blocks.
        fill(&mut sound);
        sound.news();
        std::thread::sleep(Duration::from_millis(100));
        assert!(
            sound.room(),
            "nothing takes the sound while the card is away"
        );
        // The card says it is not lost any more, but it was never opened
        // again: it is still looked for, and found once it can be opened.
        sound.settings = Settings {
            device: Some(NULL.into()),
            latency_ms: 40.0,
            ..Settings::default()
        };
        sound.looked_at = Instant::now() - Duration::from_secs(2);
        let said = next_news(&mut sound);
        assert_eq!(sound.sink.name(), NULL, "{said:?}");
    }

    #[test]
    fn two_outputs_of_a_card_are_named_and_played_alone() {
        assert_eq!(pair("M4 (USB)"), ("M4 (USB)", 0));
        assert_eq!(pair("M4 (USB) 3+4"), ("M4 (USB)", 2));
        assert_eq!(pair("Desk 1+1"), ("Desk 1+1", 0), "a name of its own");
        let all: Vec<String> = pairs("Desk", 8).collect();
        assert_eq!(all, ["Desk 3+4", "Desk 5+6", "Desk 7+8"]);
        assert_eq!(pairs("Desk", 2).count() + pairs("Desk", 3).count(), 0);
        for name in &all {
            let (card, first) = pair(name);
            assert_eq!(&name_of_pair(card, first), name);
        }
        let mut to = [0.0; 8];
        lay_out(&[0.1, 0.2, 0.3, 0.4], 2, &mut to, 4);
        lay_out_at(&[0.5, 0.6, 0.7, 0.8], 2, &mut to, 4, 2);
        assert_eq!(to, [0.1, 0.2, 0.5, 0.6, 0.3, 0.4, 0.7, 0.8]);
    }

    #[test]
    fn mono_is_heard_on_both_sides_and_stereo_is_mixed_for_one_speaker() {
        let mut stereo = [9.0; 8];
        lay_out(&[0.1, 0.2], 1, &mut stereo[..4], 2);
        assert_eq!(&stereo[..4], &[0.1, 0.1, 0.2, 0.2]);
        let mut four = [9.0; 8];
        lay_out(&[0.1, 0.2, 0.3, 0.4], 2, &mut four, 4);
        assert_eq!(four, [0.1, 0.2, 0.0, 0.0, 0.3, 0.4, 0.0, 0.0]);
        let mut mono = [9.0; 2];
        lay_out(&[0.1, 0.3, 0.5, f32::NAN], 2, &mut mono, 1);
        assert!((mono[0] - 0.2).abs() < 1e-6 && mono[1] == 0.0, "{mono:?}");
    }

    #[test]
    fn a_gap_falls_and_rises_without_a_click_whatever_plays() {
        let format = Format::new(48_000, 2, 40.0);
        let stats = Arc::new(Stats::default());
        let (mut ring, mut feed) = ring(format, &stats);
        let mut at = 0;
        let mut played = Vec::new();
        // Gaps of a few frames and of many, one just after another too.
        for (sound, gap) in [(700, 30), (20, 5), (900, 1000), (700, 0)] {
            for _ in 0..sound {
                let turn = (at as f32 * 440.0 / 48_000.0).fract();
                let tone = 1.0 - (turn * 4.0 - 2.0).abs(); // a triangle
                ring.push(tone * 0.5).unwrap();
                ring.push(tone * -0.5).unwrap();
                at += 1;
            }
            let mut out = vec![9.0f32; (sound + gap) * 2];
            feed.fill(&mut out, |s| s);
            played.extend(out);
        }
        for side in 0..2 {
            let one: Vec<f32> = played.iter().skip(side).step_by(2).copied().collect();
            let steps = one.windows(2).map(|w| (w[1] - w[0]).abs());
            // The tone itself moves by 0.018 a frame.
            let most = steps.fold(0.0, f32::max);
            assert!(most < 0.06, "{most}");
        }
        assert!(played[2 * 2400..2 * 2500].iter().all(|s| *s == 0.0));
        assert_eq!(stats.underruns.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn what_a_stand_in_misses_is_no_dropout() {
        let mut sound = Sound::nowhere(&Settings::default(), 48_000);
        let mut out = [1.0f32; 200];
        sound.feed.take().unwrap().fill(&mut out, |s| s);
        assert_eq!(sound.counts()[1..], [0, 0, 0]);
        // The card that comes is heard.
        let card = Null::new(Format::new(48_000, 2, 10.0), None);
        sound.settle(Box::new(card));
        sound.feed.take().unwrap().fill(&mut out, |s| s);
        assert_eq!(sound.counts()[1..], [1, 100, 100]);
        sound.stand_in();
        sound.feed.take().unwrap().fill(&mut out, |s| s);
        assert_eq!(sound.counts()[1..], [1, 100, 100]);
    }

    #[test]
    fn a_thread_that_sleeps_through_a_long_callback_is_what_was_late() {
        // 480 frames at a time of a ring that holds 960, but only 928 once
        // it is filled again in whole turns: one callback is all it covers.
        let mut sound = Sound::new(Box::new(Null::new(Format::new(48_000, 1, 20.0), None)));
        let mut feed = sound.feed.take().unwrap();
        let make = |sound: &mut Sound| {
            sound.woken(Duration::ZERO);
            while let Some((frames, _)) = sound.wants() {
                sound.push(&[0.0; crate::BLOCK], 1, frames);
                sound.give(Duration::ZERO);
            }
        };
        for _ in 0..2 {
            make(&mut sound);
            feed.fill(&mut [0.0f32; 480], |s| s);
        }
        assert!(sound.take_gap().is_none());
        std::thread::sleep(Duration::from_millis(12));
        feed.fill(&mut [0.0f32; 480], |s| s);
        make(&mut sound);
        let gap = sound.take_gap().unwrap();
        assert_eq!((gap.by, gap.asked), (crate::late::By::Woke, 480), "{gap:?}");
        assert!(gap.apart >= Duration::from_millis(12), "{gap:?}");
    }

    #[test]
    fn an_empty_ring_is_covered_and_counted_without_waiting() {
        let mut sound = Sound::new(Box::new(Null::new(Format::new(48_000, 2, 10.0), None)));
        let mut feed = sound.feed.take().unwrap();
        let block: Vec<f32> = (0..crate::BLOCK).map(|i| i as f32 / 1000.0).collect();
        sound.push(&block, 1, crate::BLOCK);
        let mut out = vec![1.0; 2 * 100];
        feed.fill(&mut out, |s| s);
        assert_eq!(out[0], 0.0);
        assert_eq!(out[2 * 63 + 1], 0.063);
        // The last sound again, backwards and falling.
        assert!((out[2 * 64] - 0.063).abs() < 1e-6 && out[2 * 99] < 0.03);
        assert_eq!(sound.counts(), [64, 1, 36, 36]);
        feed.fill(&mut out, |s| s);
        assert_eq!(sound.counts(), [64, 2, 136, 136], "a gap runs on");
        let lines = sound.news();
        assert_eq!(lines, ["underrun 2 2.8"]);
        assert!(sound.news().is_empty(), "said once, not again at once");
        for _ in 0..3 {
            sound.push(&block, 1, crate::BLOCK);
        }
        feed.fill(&mut out, |s| s);
        assert_eq!(sound.counts()[1], 2, "a full buffer is no underrun");
    }

    #[test]
    fn the_ring_holds_the_latency_and_the_card_asks_for_a_quarter() {
        let f = Format::new(48_000, 2, 40.0);
        assert_eq!((f.period, f.ahead), (256, 1920));
        let short = Format::new(48_000, 2, 3.0);
        assert!(short.ahead >= short.period + crate::BLOCK);
        assert_eq!(short.ahead % crate::BLOCK, 0);
    }

    #[test]
    fn a_card_that_takes_longer_periods_gets_a_ring_that_holds_them() {
        // 3 ms at 48 kHz asks for 32-frame periods and a ring of 192.
        let asked = Format::new(48_000, 2, 3.0);
        assert_eq!((asked.period, asked.ahead), (32, 192));
        let card = Format::for_card(48_000, 2, 3.0, Some((512, 8192)));
        assert_eq!(card.period, 512);
        assert_eq!(card.ahead, 512 + crate::BLOCK);
        // The shortest a card behind PipeWire gives: a period and a block.
        let least = Format::for_card(48_000, 2, 1.0, Some((64, 8192)));
        assert_eq!((least.period, least.ahead), (64, 128));
        // A card that takes what was asked keeps the ring asked for, and
        // one that takes only shorter periods never shrinks it.
        assert_eq!(Format::for_card(48_000, 2, 3.0, Some((16, 4096))), asked);
        assert_eq!(Format::for_card(48_000, 2, 3.0, None), asked);
        let long = Format::new(48_000, 2, 200.0);
        let short = Format::for_card(48_000, 2, 200.0, Some((64, 256)));
        assert_eq!((short.period, short.ahead), (256, long.ahead));
    }
}
