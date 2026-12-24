//! Live sound in: a sound card's input (a microphone, a line) brought into
//! a served patch, where `audio.in` nodes hear it.
//!
//! It is the output side turned round. The device's callback puts what it
//! took on a ring with one writer and one reader ([`rtrb`]): it never locks,
//! never allocates and never waits for the engine, and when the ring is
//! full it drops what does not fit and counts it. The engine takes one
//! block of frames off the ring before it makes each block of the patch.
//!
//! **Two clocks.** The input runs on its device's clock and the engine on
//! the output device's (or, with no output, on the computer's). Two cards
//! never run at exactly the same rate: a hundred parts in a million apart
//! is common, which is five frames a second at 48 kHz. Left alone the ring
//! would fill up or run dry within minutes. And whatever piles up while a
//! device opens or the engine is held up is a delay that a drummer who
//! plays through the patch hears on every stroke.
//!
//! The engine therefore keeps the ring at a level, and reads a little
//! faster or slower when it drifts away from it, taking the difference back
//! in about half a second: by at most half a percent, by linear
//! interpolation between frames, until the level is back. Within a dead
//! band around the level it reads frame for frame and nothing is
//! interpolated, so an input and an output that share a clock (one card used
//! both ways) pass every sample through untouched.
//!
//! How high that level is, the ring itself says: what is still left on it
//! at its lowest, after a block was taken, is delay that nothing needs, but
//! for a small spare. A second after the start the engine leaves out what is
//! too much, one block fading into the other, and it does so again when it
//! was held up (a job, a compile) and far too much came meanwhile: better a
//! blend than a delay that stays. In between it lowers the level when it was
//! too high for a while, and raises it before the ring runs dry. When that
//! happens all the same the spare grows: a little later beats another gap.
//!
//! A file and the null input take their time from the computer's clock.
//! With an engine on that clock too, every frame of them is heard.
//!
//! A [`Source`] is where the sound comes from: a sound card through `cpal`
//! (behind the `cpal` feature), the null input, which takes silence at the
//! rate a card would, or a WAV file played in time as a card would (for
//! tests). A device that goes away is opened again once a second; until it
//! is back, a stand-in gives silence on the same clock, so the patch and its
//! time go on, as on the output side.

use crate::sound::{ask, patience, Asked, Format, Sound, MIN_RATE, NULL};
use crate::BLOCK;
use oj_wire::first;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The most the engine reads faster or slower than the input's clock to
/// follow it: half a percent, which no listener hears as a change of pitch
/// while it lasts and which covers clocks that differ fifty times more
/// than sound cards do.
pub const MOST_DRIFT: f64 = 0.005;
/// How often the engine looks at what was left on the ring at its lowest, in
/// seconds; how many looks it takes until the level is known at the start
/// or far too much is left out, and until a level a little too high is
/// lowered.
const LOOK_SECONDS: f64 = 0.25;
const SOON: usize = 4;
const LATER: usize = 16;
/// How quickly the measured level follows the ring, in seconds.
const SMOOTHING_SECONDS: f64 = 0.25;
/// How quickly the engine takes back a difference of level, in seconds.
const FOLLOW_SECONDS: f64 = 0.5;
/// The most the spare grows to, in seconds.
const MOST_SPARE: f64 = 0.02;
/// How much too much is far too much, in seconds: on two cards, and where
/// every frame is wanted (see [`Input::exact`]).
const FAR: f64 = 0.02;
const FAR_EXACT: f64 = 0.1;
/// How much faster or slower the engine reads at least while it comes back
/// to reading frame for frame.
const LANDING: f64 = 0.001;

/// What was asked for on the command line.
#[derive(Clone, Debug, Default)]
pub struct Settings {
    /// The input by name: `null`, `default`, or a name `oj devices` lists.
    /// `None` is the computer's default input.
    pub device: Option<String>,
    /// A WAV file to play in time as if a card took it, in place of a device.
    pub file: Option<PathBuf>,
    /// The latency asked for, in milliseconds: it sizes the device's periods
    /// as on the output side.
    pub latency_ms: f32,
}

/// What the device's callback counts. Written by the callback, read by the
/// engine.
#[derive(Debug)]
pub struct Stats {
    /// Frames the device put on the ring.
    pub taken: AtomicU64,
    /// Frames that did not fit on the ring, because the engine did not take
    /// them in time.
    pub dropped: AtomicU64,
    /// When the device last gave something, in nanoseconds since `epoch`; 0
    /// before it first did.
    called_at: AtomicU64,
    epoch: Instant,
}

impl Default for Stats {
    fn default() -> Stats {
        Stats {
            taken: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
            called_at: AtomicU64::new(0),
            epoch: Instant::now(),
        }
    }
}

/// The writing end of the ring, which the device's callback owns.
pub struct Catch {
    ring: rtrb::Producer<f32>,
    stats: Arc<Stats>,
    channels: usize,
}

impl Catch {
    /// Put what the device took on the ring, as much as fits: whole frames,
    /// each sample converted. This is the whole of the callback: it takes
    /// no lock, makes no memory and waits for nothing.
    pub fn put<T: Copy>(&mut self, data: &[T], convert: impl Fn(T) -> f32) {
        let channels = self.channels;
        let whole = data.len() - data.len() % channels;
        let fits = self.ring.slots().min(whole);
        let fits = fits - fits % channels;
        if let Ok(chunk) = self.ring.write_chunk_uninit(fits) {
            chunk.fill_from_iter(data[..fits].iter().map(|s| convert(*s)));
        }
        let stats = &self.stats;
        stats
            .taken
            .fetch_add((fits / channels) as u64, Ordering::Relaxed);
        if fits < whole {
            stats
                .dropped
                .fetch_add(((whole - fits) / channels) as u64, Ordering::Relaxed);
        }
        // Reading the clock makes no memory and takes no lock.
        let now = stats.epoch.elapsed().as_nanos() as u64;
        stats.called_at.store(now, Ordering::Release);
    }
}

/// Where the sound comes from.
pub trait Source: Send {
    /// The device's name, as `oj devices` lists it.
    fn name(&self) -> String;
    /// What it takes: its rate, channels and period.
    fn format(&self) -> Format;
    /// Start putting what it takes on `catch`.
    fn start(&mut self, catch: Catch) -> Result<(), String>;
    /// Stop. Afterwards the callback is not called again.
    fn stop(&mut self) -> Result<(), String>;
    /// What went wrong with the device since this was last asked.
    fn problems(&mut self) -> Vec<String> {
        Vec::new()
    }
    /// Whether the device is gone, or is no longer the one asked for (the
    /// default input changed), so that it must be opened again. Asked about
    /// once a second, off the device's clock.
    fn lost(&mut self) -> bool {
        false
    }
    /// Whether it takes sound on the computer's own clock, as a file or
    /// the null input does, rather than a card's.
    fn steady(&self) -> bool {
        false
    }
}

/// What the card the patch plays on hears: there is no ring to it.
struct OfCard(String, Format);

impl Source for OfCard {
    fn name(&self) -> String {
        self.0.clone()
    }

    fn format(&self) -> Format {
        self.1
    }

    fn start(&mut self, _: Catch) -> Result<(), String> {
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
}

/// Open the input `settings` names, at the patch's rate: the engine does
/// not resample, so an input that cannot take sound at that rate is refused.
pub fn open(settings: &Settings, rate: u32) -> Result<Box<dyn Source>, String> {
    let latency = settings.latency_ms;
    let (least, most) = crate::sound::LATENCY_RANGE;
    if !(least..=most).contains(&latency) {
        return Err(format!(
            "--latency is {least} to {most} milliseconds, not {latency}"
        ));
    }
    if rate < MIN_RATE {
        return Err(format!(
            "a sound input takes {MIN_RATE} Hz or more, not {rate}"
        ));
    }
    if let Some(file) = &settings.file {
        let sound = read_file(file)?;
        if sound.rate != rate {
            return Err(format!(
                "{} is at {} Hz and the patch runs at {rate} Hz: oj does not resample",
                file.display(),
                sound.rate
            ));
        }
        let format = Format::new(rate, sound.channels, latency);
        let name = format!("file {}", file.display());
        return Ok(Box::new(Clocked::new(name, format, Some(sound.samples))));
    }
    match settings.device.as_deref() {
        Some(NULL) => Ok(Box::new(Clocked::new(
            NULL.into(),
            Format::new(rate, 2, latency),
            None,
        ))),
        Some(crate::sound::UNSTARTABLE)
            if std::env::var_os(crate::sound::TEST_DEVICES).is_some() =>
        {
            Ok(Box::new(Unstartable(Format::new(rate, 2, latency))))
        }
        name => card::open(name, settings, rate),
    }
}

/// An input for tests that opens and does not start, as a card that is
/// taken by another program can. Known with [`crate::sound::TEST_DEVICES`] only.
struct Unstartable(Format);

impl Source for Unstartable {
    fn name(&self) -> String {
        crate::sound::UNSTARTABLE.into()
    }

    fn format(&self) -> Format {
        self.0
    }

    fn start(&mut self, _: Catch) -> Result<(), String> {
        Err(format!(
            "{} does not start (a device for tests)",
            crate::sound::UNSTARTABLE
        ))
    }

    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
}

/// The most channels a sound file played as the input may have: as many
/// as `audio.in` can choose from.
pub const MOST_CHANNELS: usize = 64;

/// Read a sound file to play as the input. One with more channels than a
/// patch can choose from is refused: the engine would take every one.
pub fn read_file(file: &std::path::Path) -> Result<crate::wav::Sound, String> {
    let sound = crate::wav::read(file)?;
    if sound.channels > MOST_CHANNELS {
        return Err(format!(
            "{} has {} channels: an input has at most {MOST_CHANNELS}",
            file.display(),
            sound.channels
        ));
    }
    Ok(sound)
}

/// Every input a patch can hear, one line each, the default marked.
pub fn devices() -> Vec<String> {
    let mut lines = vec![format!(
        "input {NULL}\thears silence at the rate a card would (for tests); --input-file FILE.wav plays a file in its place"
    )];
    lines.extend(
        card::devices()
            .into_iter()
            .map(|line| format!("input {line}")),
    );
    lines
}

/// Every input a patch can hear, the null input first.
pub fn inputs() -> Vec<crate::sound::Device> {
    let mut all = vec![crate::sound::Device::null()];
    all.extend(crate::sound::listed_inputs());
    all
}

/// One block of what the input took, as the patch hears it.
#[derive(Debug, Default)]
pub struct Block {
    /// For each frame one sample per channel of the device.
    pub samples: Vec<f32>,
    /// The device's channels: 0 when nothing is heard.
    pub channels: usize,
}

/// A device that was looked for: it is started, and what it takes is on the
/// ring.
type Found = (Box<dyn Source>, rtrb::Consumer<f32>);

/// The engine's end of live sound in: the reading end of the ring, the
/// device, and how the engine follows the device's clock.
pub struct Input {
    ring: rtrb::Consumer<f32>,
    /// The writing end, until the device starts with it.
    catch: Option<Catch>,
    /// Whether the device was started and not stopped since.
    running: bool,
    /// Whether the engine runs on the computer's clock too, and the device
    /// does: then there is no drift to follow, only hold-ups.
    steady_out: bool,
    stats: Arc<Stats>,
    source: Box<dyn Source>,
    format: Format,
    settings: Settings,
    rate: u32,
    /// Frames the ring must hold before the engine starts reading: the
    /// device's period, the output's and a block to spare.
    prime: usize,
    /// Whether the engine reads: it waits for the ring to hold `prime`.
    primed: bool,
    /// The frame read last and the one after it, which the engine reads
    /// between when it follows the clock. `between` is how far, from 0 to 1.
    here: Vec<f32>,
    next: Vec<f32>,
    between: f64,
    /// How many frames of the device the engine reads for each frame of
    /// the patch: 1, or a little more or less while it follows the clock.
    ratio: f64,
    /// Whether the engine is about to read frame for frame again: it does
    /// once the reading falls on a frame.
    landing: bool,
    /// The level of the ring the engine keeps, in frames, once known, and
    /// the measured one, smoothed.
    level: Option<f64>,
    smooth: f64,
    /// The frames that are to be left on the ring at its lowest.
    spare: f64,
    /// The least that was left since the last look, how many frames were
    /// taken since then, and what the looks since the level was last
    /// changed found, the latest last.
    low: f64,
    taken: usize,
    lows: std::collections::VecDeque<f64>,
    /// What is heard of the place the engine leaves when it leaves frames
    /// out: it fades into the block at the new one.
    leaving: Vec<f32>,
    /// Times the engine found too little on the ring, and frames it left
    /// out because it had been held up.
    short: u64,
    skipped: u64,
    /// What was last said about frames the device dropped.
    said_dropped: u64,
    said_at: Option<Instant>,
    looked_at: Instant,
    last_loss: Option<String>,
    /// The device asked for was lost: a stand-in gives silence in its place
    /// while it is looked for.
    pending: bool,
    /// The name of the device that is away.
    gone: String,
    /// The look for it under way, and since when.
    look: Option<(Asked<Found>, Instant)>,
    /// How many looks in a row the sound system did not answer.
    unanswered: u32,
    /// The device changed without a client asking: it was lost, opened
    /// again or stood in for. Taken by [`Input::take_changed`].
    changed: bool,
    /// Whether the card the patch plays on is heard, with no ring.
    of_card: bool,
}

impl Input {
    /// Open the input `settings` names at `rate`, as [`open`] does. `out`
    /// is the period of the device the engine plays on, in frames (0 when
    /// it plays on none): the engine takes blocks in bursts of that size.
    /// Nothing is taken until [`Input::start`].
    pub fn open(settings: &Settings, rate: u32, out: usize) -> Result<Input, String> {
        let mut input = Input::new(open(settings, rate)?, rate, out);
        input.settings = settings.clone();
        Ok(input)
    }

    /// What the card the patch plays on hears itself, called `name`.
    pub fn of(name: String, format: Format, settings: &Settings) -> Input {
        let mut input = Input::new(Box::new(OfCard(name, format)), format.rate, format.period);
        input.settings = settings.clone();
        // What it hears is in the block made next: the way through is as long
        // as the card's buffer, which the output says.
        input.smooth = 0.0;
        input.of_card = true;
        input
    }

    /// Whether it is the card the patch plays on.
    pub fn of_card(&self) -> bool {
        self.of_card
    }

    /// Hear one turn of the card the patch plays on, or silence while it
    /// is away.
    pub fn hear(&self, sound: Option<&mut Sound>, frames: usize, block: &mut Block) {
        if sound.is_some_and(|sound| sound.take_heard(block)) {
            let taken = &self.stats.taken;
            taken.fetch_add(frames as u64, Ordering::Relaxed);
            return;
        }
        block.channels = self.format.channels;
        block.samples.clear();
        block.samples.resize(frames * block.channels, 0.0);
    }

    /// A ring for what `source` takes.
    pub fn new(source: Box<dyn Source>, rate: u32, out: usize) -> Input {
        let format = source.format();
        let stats = Arc::new(Stats::default());
        let prime = format.period + out.max(BLOCK) + BLOCK;
        let (ring, catch) = ring(format, prime, &stats);
        Input {
            ring,
            catch: Some(catch),
            running: false,
            steady_out: false,
            stats,
            here: vec![0.0; format.channels],
            next: vec![0.0; format.channels],
            source,
            format,
            settings: Settings::default(),
            rate,
            prime,
            primed: false,
            between: 0.0,
            ratio: 1.0,
            landing: false,
            level: None,
            smooth: prime as f64,
            spare: BLOCK as f64,
            low: f64::INFINITY,
            taken: 0,
            lows: std::collections::VecDeque::with_capacity(LATER + 1),
            leaving: Vec::with_capacity(BLOCK * format.channels),
            short: 0,
            skipped: 0,
            said_dropped: 0,
            said_at: None,
            looked_at: Instant::now(),
            last_loss: None,
            pending: false,
            gone: String::new(),
            look: None,
            unanswered: 0,
            changed: false,
            of_card: false,
        }
    }

    /// Whether the device changed since this was last asked, without a
    /// client asking for it: it was lost, opened again, or stood in for.
    pub fn take_changed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }

    /// The output plays on at another latency: this is opened with it too
    /// when it is lost and comes back.
    pub fn set_latency(&mut self, latency_ms: f32) {
        self.settings.latency_ms = latency_ms;
    }

    /// Go on reading as the engine plays on another output of the same
    /// rate: `out` is its period, `steady` whether it is the null device,
    /// and `latency_ms` the latency it was opened with, which the input is
    /// opened with too when it is lost and comes back. The device and what
    /// it has read are kept, a file's place in it too; how much must be on
    /// the ring is found again for the new bursts.
    pub fn follow_output(&mut self, out: usize, steady: bool, latency_ms: f32) {
        let room = self.ring.buffer().capacity() / self.format.channels;
        self.prime = (self.format.period + out.max(BLOCK) + BLOCK).min(room / 2);
        self.steady_out = steady;
        self.settings.latency_ms = latency_ms;
        self.look_anew();
        // Read frame for frame from now on, once the reading falls on a
        // frame: from one between two frames it lands first, as when it
        // stops following a clock, else it would read between two frames
        // of a file for ever.
        if self.between == 0.0 {
            (self.ratio, self.landing) = (1.0, false);
        } else {
            (self.ratio, self.landing) = (1.0 + LANDING, true);
        }
    }

    /// Say whether the engine runs on the computer's own clock: with no
    /// device to play on, or the null one. A device on that clock too, a
    /// file or the null input, is then read frame for frame, never faster
    /// or slower: what moves its level is a thread held up, not drift.
    /// It is said before the device starts, while nothing was followed.
    pub fn one_clock(&mut self, engine_steady: bool) -> Result<(), String> {
        if self.running || self.catch.is_none() {
            return Err("an input's clock is said before it starts".into());
        }
        self.steady_out = engine_steady;
        Ok(())
    }

    /// What the device takes.
    pub fn format(&self) -> Format {
        self.format
    }

    /// Start the device. Starting it again while it runs changes nothing;
    /// once it was stopped, or did not start, it cannot start again.
    pub fn start(&mut self) -> Result<(), String> {
        if self.running {
            return Ok(());
        }
        let Some(catch) = self.catch.take() else {
            return Err(format!(
                "the sound input {} cannot start again once it stopped",
                self.source.name()
            ));
        };
        self.source.start(catch)?;
        self.running = true;
        Ok(())
    }

    /// Stop the device.
    pub fn stop(&mut self) -> Result<(), String> {
        self.running = false;
        self.source.stop()
    }

    /// Frames on the ring now.
    fn held(&self) -> usize {
        self.ring.slots() / self.format.channels
    }

    fn pop(&mut self) {
        std::mem::swap(&mut self.here, &mut self.next);
        if let Ok(chunk) = self.ring.read_chunk(self.format.channels) {
            let (first, second) = chunk.as_slices();
            for (to, from) in self.next.iter_mut().zip(first.iter().chain(second)) {
                *to = *from;
            }
            chunk.commit_all();
        }
    }

    /// Whether every frame is heard as it was taken: the device and the
    /// engine are both on the computer's clock, so there is nothing to
    /// follow, only hold-ups.
    fn exact(&self) -> bool {
        self.steady_out && self.source.steady()
    }

    /// Find out from the start how much must be on the ring.
    fn look_anew(&mut self) {
        self.level = None;
        self.smooth = self.prime as f64;
        self.spare = BLOCK as f64;
        self.look_again();
    }

    fn look_again(&mut self) {
        (self.low, self.taken) = (f64::INFINITY, 0);
        self.lows.clear();
    }

    /// Take one block of `frames` frames off the ring into `block`, as the
    /// patch hears it. Before the ring holds enough to start, and when the
    /// engine finds too little on it, the block is silent.
    pub fn take(&mut self, frames: usize, block: &mut Block) {
        let channels = self.format.channels;
        block.channels = channels;
        block.samples.clear();
        block.samples.resize(frames * channels, 0.0);
        let held = self.held();
        if !self.primed {
            // Once it ran dry it starts again at the level that is kept now.
            let start = (self.level.unwrap_or(0.0) as usize).max(self.prime);
            if held < start {
                return;
            }
            self.primed = true;
            self.between = 0.0;
            if !self.exact() {
                // What came while the output was opening.
                self.leave_out(held - start);
            }
            self.pop();
            self.pop();
        }
        let held = self.held();
        let needed = (frames as f64 * self.ratio + self.between).ceil() as usize;
        if held < needed {
            // Too little: silence, and wait until the ring holds enough.
            // From now on more is kept on it.
            self.short += 1;
            self.primed = false;
            let most = MOST_SPARE * self.rate as f64;
            let more = (BLOCK as f64 / 2.0).min(most - self.spare);
            self.spare += more;
            // Dry before the level was known: it is known now, from below.
            self.level = Some(self.level.unwrap_or(self.prime as f64) + more);
            self.look_again();
            return;
        }
        let extra = self.too_much(held - needed, frames);
        self.follow(held);
        if extra < frames {
            self.read(&mut block.samples);
            return;
        }
        // The block at the place it leaves fades into the one further on.
        let mut leaving = std::mem::take(&mut self.leaving);
        leaving.clear();
        leaving.resize(frames * channels, 0.0);
        self.read(&mut leaving);
        self.leave_out(extra - frames);
        self.skipped += extra as u64;
        self.read(&mut block.samples);
        let fading = block.samples.iter_mut().zip(&leaving).enumerate();
        for (n, (to, from)) in fading {
            let t = (n / channels) as f32 / frames as f32;
            *to = from + (*to - from) * t;
        }
        self.leaving = leaving;
    }

    /// Read on into `samples`, whole frames, at the speed the engine reads.
    fn read(&mut self, samples: &mut [f32]) {
        for frame in samples.chunks_exact_mut(self.format.channels) {
            if self.between == 0.0 {
                frame.copy_from_slice(&self.here);
            } else {
                let t = self.between as f32;
                for ((to, a), b) in frame.iter_mut().zip(&self.here).zip(&self.next) {
                    *to = a + (b - a) * t;
                }
            }
            self.between += self.ratio;
            while self.between >= 1.0 {
                self.between -= 1.0;
                self.pop();
            }
            // On a frame again, as near as a step goes: from here on frame
            // for frame. What it moves by is less than a hundredth of one.
            if self.landing && self.between <= (self.ratio - 1.0).abs() {
                (self.ratio, self.between, self.landing) = (1.0, 0.0, false);
            }
        }
    }

    /// Take `frames` frames off the ring that nobody hears.
    fn leave_out(&mut self, frames: usize) {
        if let Ok(chunk) = self.ring.read_chunk(frames * self.format.channels) {
            chunk.commit_all();
        }
    }

    /// Look at what is `left` on the ring once a block of `frames` is taken,
    /// and decide which level to keep. Gives how many frames to leave out
    /// now: mostly none.
    fn too_much(&mut self, left: usize, frames: usize) -> usize {
        let rate = self.rate as f64;
        self.low = self.low.min(left as f64);
        self.taken += frames;
        if (self.taken as f64) < LOOK_SECONDS * rate {
            return 0;
        }
        let low = std::mem::replace(&mut self.low, f64::INFINITY);
        self.taken = 0;
        if self.lows.len() == LATER {
            self.lows.pop_front();
        }
        self.lows.push_back(low);
        let least = |looks: usize| match self.lows.len() >= looks {
            true => (self.lows.iter().rev().take(looks)).fold(f64::INFINITY, |a, b| a.min(*b)),
            false => 0.0,
        };
        let (soon, later) = (least(SOON) - self.spare, least(LATER) - self.spare);
        let Some(level) = self.level else {
            if self.lows.len() == SOON {
                let soon = if self.exact() { 0.0 } else { soon };
                self.level = Some(self.smooth - soon);
                self.look_again();
                return self.leave(soon);
            }
            return 0;
        };
        if self.exact() {
            let far = soon + self.spare > FAR_EXACT * rate;
            return if far { self.leave(soon) } else { 0 };
        }
        if soon > FAR * rate {
            self.look_again();
            return self.leave(soon);
        }
        // Raised before the ring runs dry, a second apart: raising it takes
        // that long.
        if low < self.spare / 2.0 && self.lows.len() >= SOON {
            self.level = Some(level + self.spare - low);
            self.look_again();
        } else if later > BLOCK as f64 {
            self.level = Some(level - later);
            self.look_again();
        }
        0
    }

    /// Leave out `frames` frames now, when they are a block at least.
    fn leave(&mut self, frames: f64) -> usize {
        if frames < BLOCK as f64 {
            return 0;
        }
        self.smooth -= frames.floor();
        frames as usize
    }

    /// Measure the ring and decide how fast to read it: frame for frame
    /// while its level is near the one kept, a little faster or slower
    /// while it is not.
    fn follow(&mut self, held: usize) {
        let rate = self.rate as f64;
        let alpha = BLOCK as f64 / (SMOOTHING_SECONDS * rate);
        self.smooth += (held as f64 - self.smooth) * alpha;
        let Some(level) = self.level.filter(|_| !self.exact()) else {
            return;
        };
        let off = self.smooth - level;
        // The level wanders by a period as the two clocks' periods meet:
        // that is no drift.
        let band = (self.format.period.max(BLOCK) as f64) / 2.0;
        // Too little is worse than too much: it is made up for sooner.
        let following = self.ratio != 1.0;
        if !following && (-band / 2.0..=band).contains(&off) {
            return;
        }
        if self.landing {
            return;
        }
        if following && off.abs() <= band / 8.0 {
            // Back where it should be: frame for frame again, from the
            // moment the reading next falls on a frame. To get there soon
            // it moves at least a thousandth faster or slower meanwhile.
            let by = (self.ratio - 1.0).abs().max(LANDING);
            self.ratio = 1.0 + by.copysign(self.ratio - 1.0);
            self.landing = true;
            return;
        }
        // Take the difference back in about half a second.
        self.ratio = 1.0 + (off / (FOLLOW_SECONDS * rate)).clamp(-MOST_DRIFT, MOST_DRIFT);
    }

    /// How far behind the device the patch hears it, in frames.
    pub fn behind(&self) -> f64 {
        self.smooth
    }

    /// When the device took the first frame of the block of `frames` that is
    /// read next, as near as its period says; `None` before it gave any.
    pub fn taken_at(&self, frames: usize) -> Option<Instant> {
        let long = |frames: f64| Duration::from_secs_f64(frames / self.rate as f64);
        if self.of_card {
            // It is given as soon as its last frame was taken.
            return Instant::now().checked_sub(long(frames as f64));
        }
        // What was given last was taken just then, and what is on the ring
        // before it.
        let called = self.stats.called_at.load(Ordering::Acquire);
        let at = self.stats.epoch + Duration::from_nanos(called);
        (self.primed && called > 0)
            .then(|| at.checked_sub(long(self.held() as f64)))
            .flatten()
    }

    /// The lines to say to every client: problems of the device, frames it
    /// dropped (at most once a second), and a device that was lost.
    pub fn news(&mut self) -> Vec<String> {
        let mut lines: Vec<String> = self
            .source
            .problems()
            .into_iter()
            .map(|p| format!("problem the sound input: {p}"))
            .collect();
        if self.looked_at.elapsed() >= Duration::from_secs(1) {
            self.looked_at = Instant::now();
            if !self.pending && self.source.lost() {
                (self.gone, self.unanswered) = (self.source.name(), 0);
                self.last_loss = None;
                let old = self.stand_in();
                self.look_for(Some(old));
            } else if self.pending {
                match &self.look {
                    None => self.look_for(None),
                    // One that never ends is left behind.
                    Some((_, since)) if since.elapsed() > patience(self.unanswered) => {
                        self.unanswered += 1;
                        lines.extend(self.away("the sound system does not answer".into()));
                        self.look_for(None);
                    }
                    Some(_) => {}
                }
            }
        }
        let found = (self.look.as_ref()).and_then(|(asked, _)| asked.try_recv().ok());
        if let Some(found) = found {
            (self.look, self.unanswered) = (None, 0);
            match found {
                Ok((source, ring)) => {
                    let _ = self.source.stop();
                    self.put(source, ring);
                    (self.pending, self.changed) = (false, true);
                    let now = self.source.name();
                    lines.extend(self.away(format!("it is heard from {now} now")));
                }
                Err(e) => lines.extend(self.away(e)),
            }
        }
        let dropped = self.stats.dropped.load(Ordering::Relaxed);
        let quiet = self
            .said_at
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(1));
        if dropped > self.said_dropped && quiet {
            let ms = (dropped - self.said_dropped) as f64 * 1000.0 / self.rate as f64;
            lines.push(format!(
                "problem the sound input dropped {ms:.1} ms that the engine did not take in time"
            ));
            self.said_dropped = dropped;
            self.said_at = Some(Instant::now());
        }
        lines
    }

    /// Say what became of a device that was lost: once, not every second.
    fn away(&mut self, what: String) -> Option<String> {
        let line = format!("problem the sound input {} was lost: {what}", self.gone);
        let new = self.last_loss.as_deref() != Some(line.as_str());
        self.last_loss = Some(line.clone());
        new.then_some(line)
    }

    /// Hear a source that was started on `ring`, which the engine primes and
    /// measures from the start. The source before it comes back.
    fn put(&mut self, source: Box<dyn Source>, ring: rtrb::Consumer<f32>) -> Box<dyn Source> {
        let was = std::mem::replace(&mut self.source, source);
        self.format = self.source.format();
        self.ring = ring;
        self.here = vec![0.0; self.format.channels];
        self.next = vec![0.0; self.format.channels];
        (self.primed, self.between, self.ratio) = (false, 0.0, 1.0);
        self.landing = false;
        self.look_anew();
        self.running = true;
        was
    }

    /// Look for the device that was lost, on a thread of its own: the patch
    /// plays on whatever the sound system does. `old` is the device as it
    /// was, let go there first. One that comes back at another rate is
    /// refused, since the patch runs at the rate it started with.
    fn look_for(&mut self, old: Option<Box<dyn Source>>) {
        let (settings, rate, prime) = (self.settings.clone(), self.rate, self.prime);
        let stats = self.stats.clone();
        let asked = ask(move || {
            if let Some(mut old) = old {
                let _ = old.stop();
            }
            let mut source = open(&settings, rate)?;
            let format = source.format();
            if format.rate != rate {
                return Err(format!(
                    "{} came back at {} Hz and the patch runs at {rate} Hz: serve it again to hear it",
                    source.name(),
                    format.rate
                ));
            }
            let (ring, catch) = ring(format, prime, &stats);
            source.start(catch)?;
            Ok((source, ring))
        });
        self.look = Some((asked, Instant::now()));
    }

    /// Hear silence on a stand-in for a device that is away, on the device's
    /// clock, until it is back. The device as it was comes back, not
    /// stopped: that may take the sound system a while.
    fn stand_in(&mut self) -> Box<dyn Source> {
        let name = format!("{} (away)", self.source.name());
        let mut stand_in = Clocked::new(name, self.format, None);
        let (ring, catch) = ring(self.format, self.prime, &self.stats);
        let _ = stand_in.start(catch);
        (self.pending, self.changed) = (true, true);
        self.put(Box::new(stand_in), ring)
    }

    /// What the input was opened with.
    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// The input's name, as `oj devices` lists it.
    pub fn name(&self) -> String {
        self.source.name()
    }

    /// The line `audio` says of the input: the device, its format, how far
    /// behind it the patch hears it and what was lost on the way.
    pub fn describe(&self) -> String {
        let f = &self.format;
        let behind = self.behind();
        format!(
            "input device={:?} rate={} channels={} period={} behind={:.0} latency_ms={:.1} \
             taken={} dropped={} short={} skipped={} drift_ppm={:.0}",
            self.source.name(),
            f.rate,
            f.channels,
            f.period,
            behind,
            behind * 1000.0 / f.rate as f64,
            self.stats.taken.load(Ordering::Relaxed),
            self.stats.dropped.load(Ordering::Relaxed),
            self.short,
            self.skipped,
            (self.ratio - 1.0) * 1e6,
        )
    }
}

/// A ring for what a device of `format` takes, with room for half a second
/// past what the engine keeps on it, and its writing end.
fn ring(format: Format, prime: usize, stats: &Arc<Stats>) -> (rtrb::Consumer<f32>, Catch) {
    let frames = (format.rate as usize / 2).max(4 * prime);
    let (writer, reader) = rtrb::RingBuffer::new(frames * format.channels);
    let catch = Catch {
        ring: writer,
        stats: stats.clone(),
        channels: format.channels,
    };
    (reader, catch)
}

/// An input that is not a card: a thread takes a period each time a card
/// would, on a steady clock, from a file or of silence.
struct Clocked {
    name: String,
    format: Format,
    /// What it plays, for each frame one sample per channel, and then
    /// silence. Nothing is silence from the start.
    samples: Option<Vec<f32>>,
    running: Option<(Arc<AtomicBool>, std::thread::JoinHandle<()>)>,
}

impl Clocked {
    fn new(name: String, format: Format, samples: Option<Vec<f32>>) -> Clocked {
        Clocked {
            name,
            format,
            samples,
            running: None,
        }
    }
}

impl Source for Clocked {
    fn name(&self) -> String {
        self.name.clone()
    }

    fn steady(&self) -> bool {
        true
    }

    fn format(&self) -> Format {
        self.format
    }

    fn start(&mut self, mut catch: Catch) -> Result<(), String> {
        let format = self.format;
        let samples = self.samples.take().unwrap_or_default();
        let done = Arc::new(AtomicBool::new(false));
        let stop = done.clone();
        let thread = std::thread::Builder::new()
            .name("oj input".into())
            .spawn(move || {
                first::come_first(first::Carries::Card);
                let width = format.period * format.channels;
                let silence = vec![0.0f32; width];
                let each = Duration::from_secs_f64(format.period as f64 / format.rate as f64);
                let mut at = 0;
                let mut next = Instant::now();
                while !stop.load(Ordering::Relaxed) {
                    // A card's clock is steady: a late period is taken at
                    // once, so that the rate holds on average.
                    next += each;
                    if let Some(wait) = next.checked_duration_since(Instant::now()) {
                        std::thread::sleep(wait);
                    }
                    let end = (at + width).min(samples.len());
                    let played = &samples[at..end];
                    catch.put(played, |s| s);
                    catch.put(&silence[played.len()..], |s| s);
                    at = end;
                }
            })
            .map_err(|e| format!("the input did not start: {e}"))?;
        self.running = Some((done, thread));
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        if let Some((done, thread)) = self.running.take() {
            done.store(true, Ordering::Relaxed);
            thread.join().map_err(|_| "the input failed".to_string())?;
        }
        Ok(())
    }
}

impl Drop for Clocked {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// Sound card inputs through `cpal`, chosen and watched as the outputs are.
#[cfg(feature = "cpal")]
mod card {
    use super::{Catch, Format, Settings, Source};
    use crate::sound::card::{find, is_device_absent, name_of, named, periods, usable, Followed};
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{BufferSize, SampleFormat, StreamConfig};
    use oj_wire::first;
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
        /// When the patch hears the default input: which device that was,
        /// to notice that the default changed.
        default: Option<Followed>,
    }

    pub fn devices() -> Vec<String> {
        crate::sound::card::lines(true)
    }

    pub fn open(
        name: Option<&str>,
        settings: &Settings,
        rate: u32,
    ) -> Result<Box<dyn Source>, String> {
        let host = cpal::default_host();
        let follows_default = matches!(name, None | Some("default"));
        let (name, device) = match name {
            None | Some("default") => {
                let device = host
                    .default_input_device()
                    .ok_or("this computer has no sound input (oj devices lists them)")?;
                // Named as `devices` lists it, among others of its name.
                let id = device.id().ok();
                let all = host
                    .input_devices()
                    .map(|all| named(all, true))
                    .unwrap_or_default();
                let name = all
                    .into_iter()
                    .find(|(_, d)| id.is_some() && d.id().ok() == id)
                    .map_or_else(|| name_of(&device), |(name, _)| name);
                (name, device)
            }
            Some(wanted) => {
                let all = host
                    .input_devices()
                    .map_err(|e| format!("the sound system: {e}"))?;
                find(named(all, true), wanted).ok_or_else(|| {
                    format!("there is no sound input '{wanted}' (oj devices lists them)")
                })?
            }
        };
        let default = device
            .default_input_config()
            .map_err(|e| format!("{name}: {e}"))?;
        let ranges: Vec<_> = device
            .supported_input_configs()
            .map_err(|e| format!("{name}: {e}"))?
            .collect();
        let best = ranges
            .iter()
            .filter(|r| r.min_sample_rate() <= rate && rate <= r.max_sample_rate())
            .filter(|r| usable(r.sample_format()))
            .max_by_key(|r| {
                (
                    r.channels() == default.channels(),
                    r.sample_format() == SampleFormat::F32,
                )
            })
            .ok_or_else(|| {
                let rates: Vec<String> = ranges
                    .iter()
                    .map(|r| format!("{} to {} Hz", r.min_sample_rate(), r.max_sample_rate()))
                    .collect();
                format!(
                    "{name} does not take sound at {rate} Hz, the rate the patch runs at (it takes {}): oj does not resample",
                    rates.join(", ")
                )
            })?
            .with_sample_rate(rate);
        let range = periods(&device, &best, true);
        let format = Format::for_card(rate, best.channels() as usize, settings.latency_ms, range);
        let buffer_size = match range {
            Some(_) => BufferSize::Fixed(format.period as u32),
            None => BufferSize::Default,
        };
        let default = follows_default.then(|| Followed::watch(&device, true));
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

    fn build<T>(card: &Card, config: StreamConfig, mut catch: Catch) -> Result<cpal::Stream, String>
    where
        T: cpal::SizedSample,
        f32: cpal::FromSample<T>,
    {
        let errors = card.errors.0.clone();
        let gone = card.gone.clone();
        card.device
            .build_input_stream::<T, _, _>(
                config,
                move |data: &[T], _: &cpal::InputCallbackInfo| {
                    first::come_first(first::Carries::Card);
                    catch.put(data, <T as cpal::Sample>::to_sample::<f32>)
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

    impl Source for Card {
        fn name(&self) -> String {
            self.name.clone()
        }

        fn format(&self) -> Format {
            self.format
        }

        fn start(&mut self, catch: Catch) -> Result<(), String> {
            let config = self.config;
            let stream = match self.sample_format {
                SampleFormat::F32 => build::<f32>(self, config, catch),
                SampleFormat::I16 => build::<i16>(self, config, catch),
                SampleFormat::U16 => build::<u16>(self, config, catch),
                SampleFormat::I32 => build::<i32>(self, config, catch),
                other => Err(format!("{}: samples of {other:?} are not taken", self.name)),
            }?;
            stream
                .play()
                .map_err(|e| format!("{}: did not start: {e}", self.name))?;
            self.stream = Some(stream);
            Ok(())
        }

        fn stop(&mut self) -> Result<(), String> {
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

/// Without the `cpal` feature there are no sound cards, only the null input
/// and files.
#[cfg(not(feature = "cpal"))]
mod card {
    use super::{Settings, Source};

    pub fn devices() -> Vec<String> {
        vec!["(this oj was built without sound cards: build it with --features cpal)".into()]
    }

    pub fn open(_: Option<&str>, _: &Settings, _: u32) -> Result<Box<dyn Source>, String> {
        Err(
            "this oj was built without sound cards: build it with `cargo build --release \
             --features cpal` (on Linux that needs the ALSA headers, libasound2-dev), or hear \
             --input null or --input-file FILE.wav"
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// A device for the tests: the test itself puts what it takes.
    struct Hand {
        format: Format,
        catch: Arc<Mutex<Option<Catch>>>,
        losses: usize,
        steady: bool,
    }

    impl Source for Hand {
        fn name(&self) -> String {
            "hand".into()
        }
        fn format(&self) -> Format {
            self.format
        }
        fn start(&mut self, catch: Catch) -> Result<(), String> {
            *self.catch.lock().unwrap() = Some(catch);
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
        fn steady(&self) -> bool {
            self.steady
        }
    }

    const RATE: u32 = 48_000;

    fn hand(channels: usize, losses: usize) -> (Input, Arc<Mutex<Option<Catch>>>) {
        hand_on(channels, losses, false)
    }

    /// A device for the tests, on the computer's clock when `steady`, with
    /// an engine on that clock too.
    fn hand_on(channels: usize, losses: usize, steady: bool) -> (Input, Arc<Mutex<Option<Catch>>>) {
        let catch = Arc::new(Mutex::new(None));
        let source = Hand {
            format: Format::new(RATE, channels, 10.0),
            catch: catch.clone(),
            losses,
            steady,
        };
        let mut input = Input::new(Box::new(source), RATE, 256);
        input.one_clock(steady).unwrap();
        input.start().unwrap();
        (input, catch)
    }

    /// Put `frames` frames of a mono ramp that counts on from `from`.
    fn put(catch: &Arc<Mutex<Option<Catch>>>, from: &mut u64, frames: usize) {
        put_wave(catch, from, frames, |n| n as f32);
    }

    /// Put `frames` frames of a mono wave, frame `n` of it being `wave(n)`.
    fn put_wave(
        catch: &Arc<Mutex<Option<Catch>>>,
        from: &mut u64,
        frames: usize,
        wave: fn(u64) -> f32,
    ) {
        let samples: Vec<f32> = (0..frames).map(|i| wave(*from + i as u64)).collect();
        *from += frames as u64;
        catch.lock().unwrap().as_mut().unwrap().put(&samples, |s| s);
    }

    /// Run the device and the engine for `seconds`: the device puts a
    /// period whenever its clock says, the engine takes blocks in bursts of
    /// an output period whenever its own says. `faster` is how much faster
    /// the device's clock runs, as a fraction.
    fn run(seconds: f64, faster: f64, wave: fn(u64) -> f32) -> (Input, Vec<f32>) {
        let (mut input, catch) = hand(1, 0);
        let period = input.format().period;
        let (mut made, mut taken_frames) = (0u64, 0u64);
        let mut heard = Vec::new();
        let mut block = Block::default();
        let step = 1.0 / RATE as f64;
        let mut t = 0.0;
        while t < seconds {
            // The device's clock: a period at a time.
            let due = (t * RATE as f64 * (1.0 + faster)) as u64;
            while made + period as u64 <= due {
                let mut from = made;
                put_wave(&catch, &mut from, period, wave);
                made = from;
            }
            // The engine's clock: 256 frames (four blocks) at a time.
            let due = (t * RATE as f64) as u64;
            while taken_frames + 256 <= due {
                for _ in 0..4 {
                    input.take(BLOCK, &mut block);
                    heard.extend_from_slice(&block.samples);
                }
                taken_frames += 256;
            }
            t += 64.0 * step;
        }
        (input, heard)
    }

    /// A device that was pulled out, and takes long to be let go.
    struct Pulled(Format);

    impl Source for Pulled {
        fn name(&self) -> String {
            "pulled".into()
        }

        fn format(&self) -> Format {
            self.0
        }

        fn start(&mut self, _: Catch) -> Result<(), String> {
            Ok(())
        }

        fn stop(&mut self) -> Result<(), String> {
            std::thread::sleep(Duration::from_millis(400));
            Ok(())
        }

        fn lost(&mut self) -> bool {
            true
        }
    }

    #[test]
    fn an_input_that_was_lost_is_looked_for_beside_the_sound() {
        let mut input = Input::new(Box::new(Pulled(Format::new(48_000, 2, 5.0))), 48_000, 64);
        input.settings = Settings {
            device: Some(NULL.into()),
            file: None,
            latency_ms: 5.0,
        };
        input.start().unwrap();
        let began = Instant::now();
        let mut longest = Duration::ZERO;
        let mut said = Vec::new();
        while said.is_empty() && began.elapsed() < Duration::from_secs(5) {
            let asked = Instant::now();
            said = input.news();
            longest = longest.max(asked.elapsed());
            if input.pending {
                assert_eq!(input.name(), "pulled (away)");
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            said,
            ["problem the sound input pulled was lost: it is heard from null now"]
        );
        assert!(longest < Duration::from_millis(200), "{longest:?}");
        assert!(!input.pending && input.take_changed());
    }

    #[test]
    fn a_device_on_the_engines_own_clock_is_heard_frame_for_frame_through_a_hold_up() {
        let (mut input, catch) = hand_on(1, 0, true);
        let period = input.format().period;
        let (mut made, mut taken) = (0u64, 0u64);
        let mut heard = Vec::new();
        let mut block = Block::default();
        // Every frame is a frame of time; the device is held up for 40 ms
        // once a second, and then takes what it missed at once, as a thread
        // on the computer's clock does.
        for frame in (0..20 * RATE as u64).step_by(64) {
            let held = frame % RATE as u64 >= 6_000 && frame % RATE as u64 <= 7_920;
            while !held && made + period as u64 <= frame {
                let mut from = made;
                put(&catch, &mut from, period);
                made = from;
            }
            while taken + 256 <= frame {
                for _ in 0..4 {
                    input.take(BLOCK, &mut block);
                    heard.extend_from_slice(&block.samples);
                }
                taken += 256;
            }
        }
        // Nothing between two frames is ever made.
        let whole = heard.iter().all(|s| s.fract() == 0.0);
        assert!(whole && input.ratio == 1.0, "ratio {}", input.ratio);
    }

    #[test]
    fn an_input_moved_to_the_engines_own_clock_lands_on_a_frame_and_reads_frame_for_frame() {
        let (mut input, catch) = hand_on(1, 0, true);
        let mut from = 0;
        put(&catch, &mut from, 4_096);
        let mut block = Block::default();
        for _ in 0..8 {
            input.take(BLOCK, &mut block);
            put(&catch, &mut from, BLOCK);
        }
        // It was following a card's clock, halfway between two frames, when
        // the output moved to one on the computer's clock.
        (input.ratio, input.between) = (1.003, 0.5);
        input.follow_output(256, true, 10.0);
        for _ in 0..200 {
            input.take(BLOCK, &mut block);
            put(&catch, &mut from, BLOCK);
        }
        assert_eq!(input.ratio, 1.0);
        assert!(
            block.samples.iter().all(|s| s.fract() == 0.0),
            "read between frames: {:?}",
            &block.samples[..4]
        );
    }

    #[test]
    fn on_one_clock_every_frame_is_heard_as_it_was_taken() {
        let (input, heard) = run(20.0, 0.0, |n| n as f32);
        // Silence until the ring held enough to start, then the ramp, frame
        // for frame and untouched.
        // Once it is known how much must be on the ring.
        let heard = &heard[8 * RATE as usize..];
        for (n, s) in heard.iter().enumerate() {
            assert_eq!(*s as u64, heard[0] as u64 + n as u64, "frame {n}");
        }
        assert_eq!((input.short, input.ratio), (0, 1.0));
    }

    #[test]
    // The tone is made with the standard sine: a test, not sound a patch makes.
    #[allow(clippy::disallowed_methods)]
    fn a_device_on_a_faster_or_slower_clock_is_followed_without_a_gap() {
        for faster in [0.0002, -0.0002, 0.001, -0.001, 0.004, -0.004] {
            // A tone of 50 Hz, which a frame left out or heard twice would
            // bend by a hundred times more than its own curve does.
            let tone =
                |n: u64| (n as f64 * 50.0 / RATE as f64 * std::f64::consts::TAU).sin() as f32;
            let (input, heard) = run(60.0, faster, tone);
            // Two cards differ by a fifth of a thousandth at the very most.
            let most = if faster.abs() > 0.0002 { 2 } else { 0 };
            assert!(input.short <= most, "{faster}: {} gaps", input.short);
            // Once it is known how much must be on the ring.
            let from = if most == 0 { 2 } else { 40 };
            let bend = heard[from * RATE as usize..]
                .windows(3)
                .map(|w| (w[2] - 2.0 * w[1] + w[0]).abs())
                .fold(0.0, f32::max);
            assert!(bend < 2e-4, "{faster}: bent by {bend}");
            // No more is kept on the ring than the bursts of both need.
            assert!(
                input.behind() < 1.5 * input.prime as f64,
                "{faster}: {} behind",
                input.behind()
            );
        }
    }

    #[test]
    fn what_came_while_the_output_opened_is_no_delay() {
        for (late, burst) in [(1_300, 1), (1_300, 4), (4_000, 4)] {
            let (mut input, catch) = hand(1, 0);
            let mut from = 0;
            let mut block = Block::default();
            put(&catch, &mut from, late);
            for _ in 0..(2 * RATE as usize / (burst * BLOCK)) {
                for _ in 0..burst {
                    input.take(BLOCK, &mut block);
                }
                put(&catch, &mut from, burst * BLOCK);
            }
            // What it hears now was taken as long ago as the burst and the
            // spare are.
            let behind = from - block.samples[BLOCK - 1] as u64;
            let needed = ((2 * burst + 2) * BLOCK) as u64;
            assert!(behind <= needed, "{late}, {burst}: {behind} behind");
            assert_eq!(input.short, 0);
        }
    }

    #[test]
    fn a_ring_that_runs_dry_is_kept_fuller_from_then_on() {
        let (mut input, catch) = hand(1, 0);
        let mut from = 0;
        let mut block = Block::default();
        // From the third second on the device is late by 4 ms, twice a
        // second.
        let mut late = 0;
        for n in 0..(60 * RATE as usize / BLOCK) {
            match n > 2_250 && n % 375 < 3 {
                true => late += BLOCK,
                false => put(&catch, &mut from, BLOCK + std::mem::take(&mut late)),
            }
            input.take(BLOCK, &mut block);
        }
        assert!((1..=5).contains(&input.short), "{} times dry", input.short);
        assert!(input.behind() < 600.0, "{} behind", input.behind());
    }

    #[test]
    fn an_engine_held_up_leaves_out_what_came_meanwhile() {
        let (mut input, catch) = hand(1, 0);
        let mut from = 0;
        let mut block = Block::default();
        // Started and measured for a second, a period in for a block out.
        for _ in 0..(RATE as usize / BLOCK + 10) {
            put(&catch, &mut from, BLOCK);
            input.take(BLOCK, &mut block);
        }
        let before = input.held();
        let skipped = input.skipped;
        // Held up for a fifth of a second.
        put(&catch, &mut from, RATE as usize / 5);
        // Within the next few looks at the ring.
        for _ in 0..(2 * RATE as usize / BLOCK) {
            put(&catch, &mut from, BLOCK);
            input.take(BLOCK, &mut block);
        }
        let fifth = RATE as usize / 5;
        assert!(
            // Some was read faster before.
            (fifth - 6 * BLOCK..=fifth + BLOCK).contains(&((input.skipped - skipped) as usize)),
            "{} left out",
            input.skipped - skipped
        );
        assert!(
            input.held() <= before + BLOCK,
            "{} > {before}",
            input.held()
        );
        // And the ring had room for it all: nothing was dropped.
        assert_eq!(input.stats.dropped.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn an_engine_that_finds_too_little_hears_silence_and_starts_again() {
        let (mut input, catch) = hand(2, 0);
        let mut block = Block::default();
        input.take(BLOCK, &mut block);
        assert_eq!(block.samples, vec![0.0; 2 * BLOCK], "nothing yet");
        let frame = [0.25f32, -0.5];
        let frames: Vec<f32> = frame
            .iter()
            .cycle()
            .take(2 * input.prime)
            .copied()
            .collect();
        catch.lock().unwrap().as_mut().unwrap().put(&frames, |s| s);
        input.take(BLOCK, &mut block);
        assert_eq!(&block.samples[..2], &frame, "both channels, in order");
        // The rest is read until it runs out.
        while input.held() >= BLOCK {
            input.take(BLOCK, &mut block);
        }
        input.take(BLOCK, &mut block);
        assert_eq!(input.short, 1);
        assert!(block.samples.iter().all(|s| *s == 0.0));
    }

    /// The next thing that is said of an input's device.
    fn heard_of(input: &mut Input) -> Vec<String> {
        let began = Instant::now();
        loop {
            let said = input.news();
            if !said.is_empty() || began.elapsed() > Duration::from_secs(5) {
                return said;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_device_lost_and_not_found_again_is_stood_in_for_until_it_is() {
        let (mut input, _catch) = hand(1, 1);
        input.looked_at = Instant::now() - Duration::from_secs(2);
        // The test's settings name nothing that opens: a latency of 0.
        let said = heard_of(&mut input);
        assert!(said[0].contains("was lost"), "{said:?}");
        assert_eq!(input.source.name(), "hand (away)");
        // The stand-in takes silence on the device's clock meanwhile.
        std::thread::sleep(Duration::from_millis(100));
        assert!(input.held() > 0, "the stand-in takes nothing");
        input.settings = Settings {
            device: Some(NULL.into()),
            latency_ms: 10.0,
            ..Settings::default()
        };
        input.looked_at = Instant::now() - Duration::from_secs(2);
        let said = heard_of(&mut input);
        assert_eq!(input.source.name(), NULL, "{said:?}");
        assert!(said[0].contains("heard from null"), "{said:?}");
    }

    #[test]
    fn a_full_ring_drops_what_does_not_fit_and_says_so_once() {
        let (mut input, catch) = hand(1, 0);
        let mut from = 0;
        put(&catch, &mut from, RATE as usize * 2);
        let dropped = input.stats.dropped.load(Ordering::Relaxed);
        assert!(dropped > 0);
        let said = input.news();
        assert_eq!(said.len(), 1, "{said:?}");
        assert!(said[0].contains("dropped"), "{said:?}");
        put(&catch, &mut from, 10);
        assert!(input.news().is_empty(), "said again at once");
    }

    #[test]
    fn an_inputs_clock_is_said_before_it_starts() {
        let (mut input, _catch) = hand_on(1, 0, true);
        let late = input.one_clock(false).unwrap_err();
        assert!(late.contains("before it starts"), "{late}");
        assert!(input.steady_out, "the clock said first stays");
    }

    #[test]
    fn a_device_starts_once_and_not_again_once_stopped() {
        let (mut input, _catch) = hand(1, 0);
        // Started by `hand`: again changes nothing.
        assert!(input.start().is_ok());
        input.stop().unwrap();
        let again = input.start().unwrap_err();
        assert!(again.contains("cannot start again"), "{again}");
    }

    #[test]
    fn a_file_with_more_channels_than_are_read_is_refused() {
        let dir = std::env::temp_dir().join(format!("oj-input-wide-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let settings = |channels: usize| {
            let file = dir.join(format!("{channels}.wav"));
            let samples = vec![0.0; channels * 4];
            crate::wav::write(&file, &samples, channels as u16, RATE).unwrap();
            Settings {
                file: Some(file),
                latency_ms: 10.0,
                ..Settings::default()
            }
        };
        let wide = open(&settings(27), RATE).err().unwrap();
        assert!(wide.contains("more than the 26"), "{wide}");
        for channels in [1, 2, 26] {
            let format = open(&settings(channels), RATE).unwrap().format();
            assert_eq!(format.channels, channels);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
