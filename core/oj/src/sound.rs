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

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The name of the device that plays nothing.
pub const NULL: &str = "null";
/// The latency when none is asked for, in milliseconds.
pub const LATENCY_MS: f32 = 40.0;
/// The shortest and longest latency that may be asked for, in milliseconds.
pub const LATENCY_RANGE: (f32, f32) = (3.0, 2000.0);
/// The lowest sample rate a device is opened at, and `--rate` takes.
pub const MIN_RATE: u32 = 8000;
/// Below this level a sample reaches the card untouched. Above it the soft
/// clip bends it towards full scale, which it never reaches.
pub const KNEE: f32 = 0.9;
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
        // The ring holds a whole period of the card and as much to spare
        // past it as was asked for, so that a callback never empties it.
        let spare = asked.ahead - asked.period;
        let ahead = asked.ahead.max(period + spare).div_ceil(crate::BLOCK) * crate::BLOCK;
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
    /// Frames of the patch the device played.
    pub played: AtomicU64,
    /// Times the device asked for more than was ready.
    pub underruns: AtomicU64,
    /// Frames of silence played for that.
    pub silent: AtomicU64,
    /// The longest run of silence, in frames.
    pub longest: AtomicU64,
}

impl Default for Stats {
    fn default() -> Stats {
        Stats {
            epoch: Instant::now(),
            called_at: AtomicU64::new(0),
            played: AtomicU64::new(0),
            underruns: AtomicU64::new(0),
            silent: AtomicU64::new(0),
            longest: AtomicU64::new(0),
        }
    }
}

/// The reading end of the ring, which the device's callback owns.
pub struct Feed {
    ring: rtrb::Consumer<f32>,
    stats: Arc<Stats>,
    channels: usize,
    /// Frames of silence played in a row so far.
    gap: u64,
}

impl Feed {
    /// Fill a buffer of the device with what is ready, and the rest with
    /// silence. This is the whole of the callback: it takes no lock, makes
    /// no memory and waits for nothing.
    pub fn fill<T: Copy>(&mut self, out: &mut [T], convert: impl Fn(f32) -> T, silence: T) {
        let channels = self.channels;
        let want = out.len() - out.len() % channels;
        let ready = self.ring.slots().min(want);
        let ready = ready - ready % channels;
        if let Ok(chunk) = self.ring.read_chunk(ready) {
            let (first, second) = chunk.as_slices();
            for (to, from) in out.iter_mut().zip(first.iter().chain(second)) {
                *to = convert(*from);
            }
            chunk.commit_all();
        }
        for to in &mut out[ready..] {
            *to = silence;
        }
        let stats = &self.stats;
        stats
            .played
            .fetch_add((ready / channels) as u64, Ordering::Relaxed);
        if ready < want {
            let missing = ((want - ready) / channels) as u64;
            stats.underruns.fetch_add(1, Ordering::Relaxed);
            stats.silent.fetch_add(missing, Ordering::Relaxed);
            self.gap = if ready > 0 {
                missing
            } else {
                self.gap + missing
            };
            stats.longest.fetch_max(self.gap, Ordering::Relaxed);
        } else {
            self.gap = 0;
        }
        // Reading the clock makes no memory and takes no lock.
        let now = stats.epoch.elapsed().as_nanos() as u64;
        stats.called_at.store(now, Ordering::Release);
    }
}

/// Where the sound goes.
pub trait Sink {
    /// The device's name, as `oj devices` lists it.
    fn name(&self) -> String;
    /// What it plays.
    fn format(&self) -> Format;
    /// Start playing what `feed` holds.
    fn start(&mut self, feed: Feed) -> Result<(), String>;
    /// Stop playing. Afterwards the callback is not called again.
    fn stop(&mut self) -> Result<(), String>;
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
}

/// Open the device `settings` names. The null device runs at the rate asked
/// for, or at `rate` when none was; a sound card at the rate asked for, or
/// at its own.
pub fn open(settings: &Settings, rate: u32) -> Result<Box<dyn Sink>, String> {
    let latency = settings.latency_ms;
    if !(LATENCY_RANGE.0..=LATENCY_RANGE.1).contains(&latency) {
        return Err(format!(
            "--latency is {} to {} milliseconds, not {latency}",
            LATENCY_RANGE.0, LATENCY_RANGE.1
        ));
    }
    let at = settings.rate.unwrap_or(rate);
    if at < MIN_RATE {
        return Err(format!(
            "a sound device plays at {MIN_RATE} Hz or more, not {at}"
        ));
    }
    if settings.capture.is_some() && settings.device.as_deref() != Some(NULL) {
        return Err("--capture keeps what the null device took: use it with --device null".into());
    }
    if let Some(path) = &settings.capture {
        // A capture that cannot be written is found before anything plays,
        // not when the device stops.
        std::fs::File::create(path).map_err(|e| format!("--capture {}: {e}", path.display()))?;
    }
    match settings.device.as_deref() {
        Some(NULL) => Ok(Box::new(Null::new(
            Format::new(settings.rate.unwrap_or(rate), 2, latency),
            settings.capture.clone(),
        ))),
        name => card::open(name, settings),
    }
}

/// Every device that can play, one line each, the default marked.
pub fn devices() -> Vec<String> {
    let mut lines = vec![format!(
        "{NULL}\tplays nothing: takes sound at the rate a card would (for tests)"
    )];
    lines.extend(card::devices());
    lines
}

/// The sound a patch made, ready for the card: what the `audio.out` nodes
/// gave, laid out for the device's channels and held to full scale.
///
/// `from` has `patch` channels a frame. A mono patch is heard on the first
/// two channels of the device, a stereo patch is left and right, and a mono
/// device hears the mean of left and right. Channels after the second are
/// silent. Every sample goes through [`clip`].
pub fn lay_out(from: &[f32], patch: usize, to: &mut [f32], device: usize) {
    let patch = patch.max(1);
    for (into, frame) in to.chunks_exact_mut(device).zip(from.chunks_exact(patch)) {
        let left = frame[0];
        let right = frame.get(1).copied().unwrap_or(left);
        match into {
            [only] => *only = clip((left + right) * 0.5),
            [l, r, rest @ ..] => {
                *l = clip(left);
                *r = clip(right);
                rest.fill(0.0);
            }
            [] => {}
        }
    }
}

/// One sample, held to full scale. What is not a finite number becomes
/// silence. Up to [`KNEE`] a sample is untouched; above it the curve bends
/// smoothly towards 1, so a patch that is too loud is softened, not cut.
pub fn clip(sample: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    let level = sample.abs();
    if level <= KNEE {
        return sample;
    }
    // u / (1 + u) leaves the knee at the slope of a straight line and
    // never reaches 1, with no function that differs between machines.
    let room = 1.0 - KNEE;
    let over = (level - KNEE) / room;
    let bent = KNEE + room * over / (1.0 + over);
    bent.min(1.0).copysign(sample)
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
    /// The underruns and the frames of silence already said.
    said: (u64, u64),
    said_at: Option<Instant>,
    /// When the device was last asked whether it is lost.
    looked_at: Instant,
    /// What was said the last time it was lost.
    last_loss: Option<String>,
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
    /// What was said the last time the device did not start, so that a
    /// device that keeps failing is said once.
    last_start: Option<String>,
    /// Whether the card is given silence while the patch runs on.
    muted: bool,
    /// The level the last block ended on: a mute or an unmute moves it
    /// over one block, so that it does not click.
    level: f32,
}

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

    /// A ring for what `sink` plays. Nothing plays until [`Sound::start`].
    pub fn new(sink: Box<dyn Sink>) -> Sound {
        let format = sink.format();
        let stats = Arc::new(Stats::default());
        let (ring, feed) = ring(format, &stats);
        Sound {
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
            last_loss: None,
            held: Duration::ZERO,
            pushed: 0,
            skipped: 0,
            pending: false,
            last_start: None,
            muted: false,
            level: 1.0,
        }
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
        let started = self.sink.start(feed);
        if started.is_err() {
            self.renew();
        }
        started
    }

    /// A new ring for the device, which waits to start until the engine
    /// has filled it. What the old ring held is never played: the new one
    /// starts with the next frame the engine makes.
    fn renew(&mut self) {
        let (ring, feed) = ring(self.format, &self.stats);
        (self.ring, self.feed) = (ring, Some(feed));
        let played = self.stats.played.load(Ordering::Relaxed);
        self.skipped = self.pushed.saturating_sub(played);
    }

    /// Whether the device waits for a full ring to start.
    pub fn waiting(&self) -> bool {
        self.feed.is_some()
    }

    /// Open the device again, with a new ring, after it was lost. It starts
    /// once the engine has filled the ring. A device that comes back at
    /// another rate or with other channels is refused: the patch runs at
    /// the rate it started with.
    fn reopen(&mut self) -> Result<(), String> {
        // A stand-in plays on while the device is looked for; a lost
        // device is let go before it is opened again.
        if !self.pending {
            let _ = self.sink.stop();
        }
        let mut settings = self.settings.clone();
        settings.rate = Some(self.format.rate);
        let sink = open(&settings, self.format.rate)?;
        let format = sink.format();
        if (format.rate, format.channels) != (self.format.rate, self.format.channels) {
            return Err(format!(
                "{} came back at {} Hz with {} channels, and the patch runs at {} Hz with {}: \
                 serve it again to play there",
                sink.name(),
                format.rate,
                format.channels,
                self.format.rate,
                self.format.channels
            ));
        }
        let _ = self.sink.stop();
        (self.sink, self.format) = (sink, format);
        self.renew();
        Ok(())
    }

    /// Play on a stand-in for a device that could not be opened again: it
    /// takes the sound at the device's rate and plays nothing, so that the
    /// patch, its clock and its notes go on until the device is back.
    fn stand_in(&mut self) {
        let _ = self.sink.stop();
        let name = format!("{} (away)", self.sink.name());
        self.sink = Box::new(Away {
            name,
            null: Null::new(self.format, None),
        });
        self.renew();
    }

    /// How long the sound on the ring plays for: what the card has before
    /// it runs out.
    pub fn buffered(&self) -> Duration {
        let held = (self.format.ahead * self.format.channels).saturating_sub(self.ring.slots());
        let frames = held / self.format.channels;
        Duration::from_secs_f64(frames as f64 / self.format.rate as f64)
    }

    /// Whether the ring has room for one more block.
    pub fn room(&self) -> bool {
        self.ring.slots() >= self.block.len()
    }

    /// Put one block of `frames` frames on the ring: `from` as the patch
    /// gave it, with `channels` a frame. A patch with no `audio.out` gives
    /// nothing, and that is a block of silence. Call it only when there is
    /// [`Sound::room`].
    pub fn push(&mut self, from: &[f32], channels: usize, frames: usize) {
        let frames = frames.min(crate::BLOCK);
        let block = &mut self.block[..frames * self.format.channels];
        block.fill(0.0);
        let to = if self.muted { 0.0 } else { 1.0 };
        if self.level > 0.0 || to > 0.0 {
            lay_out(from, channels, block, self.format.channels);
        }
        if self.level != 1.0 || to != 1.0 {
            let step = (to - self.level) / frames as f32;
            for (n, frame) in block.chunks_mut(self.format.channels).enumerate() {
                let level = self.level + step * (n + 1) as f32;
                frame.iter_mut().for_each(|sample| *sample *= level);
            }
            self.level = to;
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
        let since = at
            .checked_duration_since(s.epoch + Duration::from_nanos(called))
            .unwrap_or_default();
        let more = since.as_secs_f64() * self.format.rate as f64;
        base + more.min(self.format.period as f64)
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
        if self.looked_at.elapsed() >= Duration::from_secs(1) {
            self.looked_at = Instant::now();
            if self.pending || self.sink.lost() {
                let name = self.sink.name();
                let line = match self.reopen() {
                    Ok(()) => {
                        self.pending = false;
                        format!(
                            "problem the sound device {name} was lost: it plays on {} now",
                            self.sink.name()
                        )
                    }
                    Err(e) => {
                        if !self.pending {
                            self.stand_in();
                            self.pending = true;
                        }
                        format!("problem the sound device {name} was lost: {e}")
                    }
                };
                // A device that stays away is said once, not every second.
                if self.last_loss.as_deref() != Some(line.as_str()) {
                    lines.push(line.clone());
                }
                self.last_loss = Some(line);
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

    /// The answer to `audio`: the device, its format and its counts.
    pub fn describe(&self) -> String {
        let f = &self.format;
        let [played, underruns, silent, longest] = self.counts();
        format!(
            "audio device={:?} rate={} channels={} period={} ahead={} latency_ms={:.1} \
             played={played} underruns={underruns} silent={silent} longest={longest} \
             held_ms={:.1} muted={}",
            self.sink.name(),
            f.rate,
            f.channels,
            f.period,
            f.ahead,
            f.ahead_ms(),
            self.held.as_secs_f64() * 1000.0,
            if self.muted { "yes" } else { "no" },
        )
    }

    /// Stop the device.
    pub fn stop(&mut self) -> Result<(), String> {
        self.sink.stop()
    }
}

/// A ring that holds what the device plays in `format`, and its reading end.
fn ring(format: Format, stats: &Arc<Stats>) -> (rtrb::Producer<f32>, Feed) {
    let (ring, reader) = rtrb::RingBuffer::new(format.ahead * format.channels);
    let feed = Feed {
        ring: reader,
        stats: stats.clone(),
        channels: format.channels,
        gap: 0,
    };
    (ring, feed)
}

/// What plays while a lost device is away: the null device's clock, under
/// a name that says whose place it keeps.
struct Away {
    name: String,
    null: Null,
}

impl Sink for Away {
    fn name(&self) -> String {
        self.name.clone()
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
}

/// The device that plays nothing. A thread takes a period of sound from the
/// ring each time a card would, on a steady clock, and keeps it for
/// `--capture` if asked.
pub struct Null {
    format: Format,
    capture: Option<PathBuf>,
    running: Option<(Arc<AtomicBool>, std::thread::JoinHandle<Vec<f32>>)>,
}

impl Null {
    /// A null device of this format, that writes what it took to `capture`.
    pub fn new(format: Format, capture: Option<PathBuf>) -> Null {
        Null {
            format,
            capture,
            running: None,
        }
    }
}

impl Sink for Null {
    fn name(&self) -> String {
        NULL.to_string()
    }

    fn format(&self) -> Format {
        self.format
    }

    fn start(&mut self, mut feed: Feed) -> Result<(), String> {
        let format = self.format;
        let keep = self.capture.is_some();
        let most = CAPTURE_SECONDS * format.rate as usize * format.channels;
        let done = Arc::new(AtomicBool::new(false));
        let stop = done.clone();
        let thread = std::thread::Builder::new()
            .name("oj null device".into())
            .spawn(move || {
                let mut buffer = vec![0.0f32; format.period * format.channels];
                let mut kept = Vec::new();
                let each = Duration::from_secs_f64(format.period as f64 / format.rate as f64);
                let mut next = Instant::now();
                while !stop.load(Ordering::Relaxed) {
                    // A card's clock is steady: a late period is taken at
                    // once, so that the rate holds on average.
                    next += each;
                    if let Some(wait) = next.checked_duration_since(Instant::now()) {
                        std::thread::sleep(wait);
                    }
                    feed.fill(&mut buffer, |s| s, 0.0);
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

    fn stop(&mut self) -> Result<(), String> {
        let Some((done, thread)) = self.running.take() else {
            return Ok(());
        };
        done.store(true, Ordering::Relaxed);
        let kept = thread
            .join()
            .map_err(|_| "the null device failed".to_string())?;
        match &self.capture {
            Some(path) => {
                crate::wav::write(path, &kept, self.format.channels as u16, self.format.rate)
                    .map_err(|e| format!("{}: {e}", path.display()))
            }
            None => Ok(()),
        }
    }
}

impl Drop for Null {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// Sound cards through `cpal`. The choice of a config, the classing of
/// errors that mean the device is gone and the watch on the default device
/// are taken from the app's native host (`crates/ojcore-native`), without
/// its engine.
#[cfg(feature = "cpal")]
pub(crate) mod card {
    use super::{Feed, Format, Settings, Sink};
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{BufferSize, SampleFormat, StreamConfig, SupportedBufferSize};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::Arc;

    struct Card {
        name: String,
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
        default: Option<Identity>,
    }

    /// Which device is the default output, cheaply compared: its id, rate
    /// and channels (`DeviceIdentity` in `ojcore-native`).
    #[derive(PartialEq, Eq)]
    struct Identity(String, u32, u16);

    fn default_identity(host: &cpal::Host) -> Option<Identity> {
        identity(&host.default_output_device()?)
    }

    fn identity(device: &cpal::Device) -> Option<Identity> {
        let config = device.default_output_config().ok()?;
        let id = device.id().ok()?.to_string();
        Some(Identity(id, config.sample_rate(), config.channels()))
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

    pub fn devices() -> Vec<String> {
        let host = cpal::default_host();
        let default = host.default_output_device().map(|d| name_of(&d));
        let Ok(devices) = host.output_devices() else {
            return vec!["(the sound system lists no devices)".into()];
        };
        let mut lines = Vec::new();
        for device in devices {
            let name = name_of(&device);
            let mut line = name.clone();
            if let Ok(config) = device.default_output_config() {
                line.push_str(&format!(
                    "\t{} channels at {} Hz",
                    config.channels(),
                    config.sample_rate()
                ));
            }
            if let Ok(ranges) = device.supported_output_configs() {
                let (mut low, mut high) = (u32::MAX, 0);
                for range in ranges {
                    low = low.min(range.min_sample_rate());
                    high = high.max(range.max_sample_rate());
                }
                if low <= high {
                    line.push_str(&format!(", plays {low} to {high} Hz"));
                }
            }
            if default.as_deref() == Some(name.as_str()) {
                line.push_str(" (default)");
            }
            lines.push(line);
        }
        if lines.is_empty() {
            lines.push("(no sound card was found)".into());
        }
        lines
    }

    pub fn open(name: Option<&str>, settings: &Settings) -> Result<Box<dyn Sink>, String> {
        let host = cpal::default_host();
        let follows_default = matches!(name, None | Some("default"));
        let device = match name {
            None | Some("default") => host
                .default_output_device()
                .ok_or("this computer has no sound card to play on (oj devices lists them)")?,
            Some(wanted) => {
                let all: Vec<cpal::Device> = host
                    .output_devices()
                    .map_err(|e| format!("the sound system: {e}"))?
                    .collect();
                let exact = all.iter().position(|d| name_of(d) == wanted);
                let lower = wanted.to_lowercase();
                let near = || {
                    all.iter()
                        .position(|d| name_of(d).to_lowercase().contains(&lower))
                };
                let at = exact.or_else(near).ok_or_else(|| {
                    format!("there is no sound device '{wanted}' (oj devices lists them)")
                })?;
                all.into_iter().nth(at).expect("found above")
            }
        };
        let name = name_of(&device);
        let default = device
            .default_output_config()
            .map_err(|e| format!("{name}: {e}"))?;
        let rate = settings.rate.unwrap_or(default.sample_rate());
        let ranges: Vec<_> = device
            .supported_output_configs()
            .map_err(|e| format!("{name}: {e}"))?
            .collect();
        let playable = |f: SampleFormat| {
            matches!(
                f,
                SampleFormat::F32 | SampleFormat::I16 | SampleFormat::U16 | SampleFormat::I32
            )
        };
        let best = ranges
            .iter()
            .filter(|r| r.min_sample_rate() <= rate && rate <= r.max_sample_rate())
            .filter(|r| playable(r.sample_format()))
            .max_by_key(|r| {
                (
                    r.channels() == default.channels(),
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
        let range = match best.buffer_size() {
            SupportedBufferSize::Range { min, max } => Some((*min, *max)),
            SupportedBufferSize::Unknown => None,
        };
        let format = Format::for_card(rate, best.channels() as usize, settings.latency_ms, range);
        let buffer_size = match range {
            Some(_) => BufferSize::Fixed(format.period as u32),
            None => BufferSize::Default,
        };
        // The device it plays on, not whatever is the default by now: a
        // default that changed while it opened is noticed.
        let default = follows_default.then(|| identity(&device)).flatten();
        Ok(Box::new(Card {
            name,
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
        card.device
            .build_output_stream::<T, _, _>(
                config,
                move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                    feed.fill(
                        data,
                        <T as cpal::Sample>::from_sample,
                        <T as cpal::Sample>::EQUILIBRIUM,
                    )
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
        fn name(&self) -> String {
            self.name.clone()
        }

        fn format(&self) -> Format {
            self.format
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
            let Some(was) = &self.default else {
                return false;
            };
            default_identity(&cpal::default_host()).is_some_and(|now| now != *was)
        }
    }
}

/// Without the `cpal` feature there are no sound cards, only the null device.
#[cfg(not(feature = "cpal"))]
mod card {
    use super::{Settings, Sink};

    pub fn devices() -> Vec<String> {
        vec!["(this oj was built without sound cards: build it with --features cpal)".into()]
    }

    pub fn open(_: Option<&str>, _: &Settings) -> Result<Box<dyn Sink>, String> {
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
        fn name(&self) -> String {
            "flaky".into()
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

    fn fill(sound: &mut Sound) {
        let block = vec![0.0; crate::BLOCK * 2];
        while sound.room() {
            sound.push(&block, 2, crate::BLOCK);
        }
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
        let said = sound.news();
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
        let said = sound.news();
        assert_eq!(sound.sink.name(), NULL, "{said:?}");
    }

    #[test]
    fn what_reaches_the_card_is_finite_and_never_past_full_scale() {
        for x in [0.0, 0.5, -0.5, KNEE, -KNEE] {
            assert_eq!(clip(x), x, "below the knee a sample is untouched");
        }
        for x in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert_eq!(clip(x), 0.0);
        }
        let mut last = 0.0;
        for i in 0..2000 {
            let x = i as f32 * 0.01;
            let y = clip(x);
            assert!((0.0..=1.0).contains(&y) && y >= last, "{x} -> {y}");
            assert_eq!(clip(-x), -y);
            last = y;
        }
        assert!(clip(1e30) <= 1.0 && clip(1.0) < 1.0 && clip(1.0) > KNEE);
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
    fn an_empty_ring_plays_silence_and_counts_it_without_waiting() {
        let mut sound = Sound::new(Box::new(Null::new(Format::new(48_000, 2, 10.0), None)));
        let mut feed = sound.feed.take().unwrap();
        let block: Vec<f32> = (0..crate::BLOCK).map(|i| i as f32 / 1000.0).collect();
        sound.push(&block, 1, crate::BLOCK);
        let mut out = vec![1.0; 2 * 100];
        feed.fill(&mut out, |s| s, 0.0);
        assert_eq!(out[0], 0.0);
        assert_eq!(out[2 * 63 + 1], 0.063);
        assert!(out[2 * 64..].iter().all(|s| *s == 0.0));
        assert_eq!(sound.counts(), [64, 1, 36, 36]);
        feed.fill(&mut out, |s| s, 0.0);
        assert_eq!(sound.counts(), [64, 2, 136, 136], "a gap runs on");
        let lines = sound.news();
        assert_eq!(lines, ["underrun 2 2.8"]);
        assert!(sound.news().is_empty(), "said once, not again at once");
        for _ in 0..3 {
            sound.push(&block, 1, crate::BLOCK);
        }
        feed.fill(&mut out, |s| s, 0.0);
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
        // 3 ms at 48 kHz asks for 32-frame periods and a ring of 192, with
        // 160 frames to spare past a period.
        let asked = Format::new(48_000, 2, 3.0);
        assert_eq!((asked.period, asked.ahead), (32, 192));
        let card = Format::for_card(48_000, 2, 3.0, Some((512, 8192)));
        assert_eq!(card.period, 512);
        assert!(
            card.ahead >= card.period + (asked.ahead - asked.period),
            "a ring of {} for periods of {}",
            card.ahead,
            card.period
        );
        assert_eq!(card.ahead % crate::BLOCK, 0);
        // A card that takes what was asked keeps the ring asked for, and
        // one that takes only shorter periods never shrinks it.
        assert_eq!(Format::for_card(48_000, 2, 3.0, Some((16, 4096))), asked);
        assert_eq!(Format::for_card(48_000, 2, 3.0, None), asked);
        let long = Format::new(48_000, 2, 200.0);
        let short = Format::for_card(48_000, 2, 200.0, Some((64, 256)));
        assert_eq!((short.period, short.ahead), (256, long.ahead));
    }
}
