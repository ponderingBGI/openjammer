//! What plays: the patch as it runs, the sound card it plays on, what it
//! hears and the MIDI devices it is played with. All that a block needs, and
//! nothing else, so that the thread that makes the blocks shares only this
//! with the service (`hold.rs`).

use crate::hold::Hold;
use crate::link::Link;
use crate::midi::{Midi, Seen};
use crate::notes::{Play, To};
use crate::play::Player;
use crate::sandbox::Sandbox;
use crate::side::Sides;
use crate::sound::{Bell, Sound};
use crate::transport::Command;
use crate::trial::Trial;
use crate::BLOCK;
use oj_core::pour::Voice;
use oj_core::Const;
use oj_wire::first;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The longest the sound's thread sleeps when its card does not wake it.
const LOOK: Duration = Duration::from_millis(2);

/// How long the card waits for the sound's thread to run ahead of others.
const ASKED: Duration = Duration::from_millis(100);

/// In seconds: how long a patch that another came after is heard once no key
/// is held any more, quieter and quieter; and at most, whatever is held.
const RINGS: f32 = 5.0;
const HELD: f32 = 60.0;
/// In seconds: how long it is silent before it is done.
const DONE: f32 = 0.5;
/// How long a song that was told to play may take to.
const STARTS: Duration = Duration::from_millis(100);
/// What is no sound any more: 90 dB under full scale.
const SILENT: f32 = 3e-5;

/// In seconds, of the way a sound takes through the card and back into the
/// patch: the longest that is made up for, how far off it is believed at
/// once, and else the time it is evened out over.
pub const MOST_TRIP: f64 = 1.0;
const TRIP_JUMP: f64 = 0.01;
const TRIP_EVEN: f64 = 0.5;

/// Counts the blocks made for a sound card, for who looks whether the engine
/// hangs (`keeper.rs`).
pub static BLOCKS: AtomicU32 = AtomicU32::new(0);

pub struct Stage {
    pub player: Player,
    /// The device the patch plays on, if any.
    pub sound: Option<Sound>,
    /// The sound input its `audio.in` nodes hear, if any.
    pub input: Option<crate::input::Input>,
    /// Frames from when a sound is heard to when what is played to it is in
    /// the patch, evened out; 0 without a card's sound and an input.
    trip: f64,
    /// What it hears, for one who listens with no node for it.
    pub ear: crate::ear::Ear,
    /// What is said to whoever plays, over all that the main output plays.
    pub voice: Voice,
    /// A sound that is heard by itself, over the same output: its left and right.
    pub heard: [Voice; 2],
    /// The instrument that is played before it is in the patch, last, and
    /// those before it while they fall silent. The service lets them go.
    pub trials: Vec<Trial>,
    /// The nodes routed to a device of their own.
    pub sides: Sides,
    /// MIDI devices, once the patch has a `midi.in` node.
    pub midi: Option<Midi>,
    /// Its place in an Ableton Link session, while it is in one.
    pub link: Option<Link>,
    /// The machines it plays in time with over MIDI's clock.
    pub clock: crate::clock::Clock,
    /// The sample rate the patch runs at.
    pub rate: u32,
    /// Without a device: when time started, and the frames of time that
    /// were let go because the engine was held up.
    pub started: Instant,
    pub dropped: usize,
    /// Messages taken off the MIDI rings, made once and used again.
    pub taken: Vec<(Instant, crate::midi::Message)>,
    /// When a key or a pedal of a MIDI device was last played.
    pub played: Option<Instant>,
    /// Whether a client wants to hear every MIDI message.
    pub hears: bool,
    /// What is to be told: to every client, and to those that hear MIDI.
    pub said: Vec<String>,
    pub heard_midi: Vec<String>,
    /// What the `ctl.print` nodes read, by node id: the program, and its
    /// numbers, may be another by the time it is told.
    pub printed: Vec<(String, oj_core::Blob)>,
    /// Whether the thread that makes the sound runs ahead of other programs.
    pub first: bool,
    /// How many more frames the card was given than the patch has made: a
    /// patch that came after another starts at frame 0.
    pub since: i64,
    /// It makes no block of its own accord: it is not heard yet, or it rings
    /// out behind the patch that came after it.
    pub waits: bool,
    /// The patch that comes after this one, once it is due.
    pub going: Option<Going>,
    /// It came: the service has not seen it yet, and the thread that makes
    /// the sound goes on there.
    pub gone: bool,
    goes_on: Option<Hold<Stage>>,
    /// The patch before this one, while it rings out.
    pub tail: Option<Tail>,
    /// One that has: the service lets it go, for that takes a while.
    pub spent: Option<Tail>,
    /// The block with what the patch before rings out with, where that has
    /// more channels than this patch; empty otherwise. Made once.
    mixed: Vec<f32>,
    /// It has rung out, or nobody hears it any more, or it ends. Beside the
    /// stage, so that the sound never waits for a patch that is ending.
    pub over: Arc<AtomicBool>,
}

/// A patch that comes after the one that plays.
pub struct Going {
    to: Hold<Stage>,
    /// Whether it has ended meanwhile.
    over: Arc<AtomicBool>,
    from: Hold<Stage>,
    play: bool,
    /// The beat of the song it is due at, and where the song was last, once
    /// it played.
    at: Option<f64>,
    last: Option<f64>,
    asked: Instant,
}

impl Going {
    /// `to` comes after `from`, now or once its song is at the beat `at`, and
    /// starts its own song with `play`. Neither end is held, and `over` is
    /// `to`'s.
    pub fn new(
        to: Hold<Stage>,
        over: Arc<AtomicBool>,
        from: Hold<Stage>,
        play: bool,
        at: Option<f64>,
    ) -> Going {
        Going {
            to,
            over,
            from,
            play,
            at,
            last: None,
            asked: Instant::now(),
        }
    }
}

/// A patch that rings out behind the one that came after it. It takes no
/// new notes, only the keys that are let go.
pub struct Tail {
    stage: Hold<Stage>,
    /// Its own: once it is set the stage is not touched any more.
    over: Arc<AtomicBool>,
    /// In frames: how long ago it was left, since when no key is held and
    /// since when it is silent.
    age: usize,
    free: usize,
    quiet: usize,
    /// How long its last block waited for plugins.
    waited: Duration,
}

/// How a patch that rings out went on with a block.
#[derive(PartialEq)]
enum Rings {
    On,
    /// It is silent now.
    Out,
    /// It ended while it was heard.
    Cut,
}

impl Tail {
    fn new(stage: Hold<Stage>, over: Arc<AtomicBool>) -> Tail {
        Tail {
            stage,
            over,
            age: 0,
            free: 0,
            quiet: 0,
            waited: Duration::ZERO,
        }
    }

    /// Nobody hears it any more.
    pub fn end(self) {
        self.over.store(true, Ordering::SeqCst);
    }

    /// Make a block and lay it over `into`, which has `channels` a frame. One
    /// with more channels keeps them: then both are in `mixed`.
    fn ring<'a>(
        &mut self,
        frames: usize,
        until: Option<Instant>,
        mut into: &'a mut Vec<f32>,
        mut channels: usize,
        mixed: &'a mut Vec<f32>,
    ) -> Rings {
        if self.over.load(Ordering::SeqCst) {
            return Rings::Cut;
        }
        let stage = &mut *self.stage;
        stage.player.sandbox.plugins.until = until;
        stage.player.sandbox.plugins.waited = Duration::ZERO;
        stage.make(frames, until);
        self.waited = stage.player.sandbox.plugins.waited;
        let rate = stage.rate as f32;
        let held = stage.player.sandbox.notes.any_held() && self.age < (HELD * rate) as usize;
        self.age += frames;
        let level = |free: usize| (1.0 - free as f32 / (RINGS * rate)).max(0.0).powi(2);
        let from = level(self.free);
        self.free = if held { self.free } else { self.free + frames };
        let to = level(self.free);
        let (sound, wide) = stage.sound();
        let loud = sound.iter().any(|sample| sample.abs() > SILENT);
        self.quiet = if loud || held { 0 } else { self.quiet + frames };
        if loud {
            into.resize(into.len().max(frames * channels), 0.0);
            if wide > channels {
                let own = into.chunks_exact(channels);
                mixed.extend(own.flat_map(|own| (0..wide).map(|n| own[n.min(channels - 1)])));
                (into, channels) = (mixed, wide);
            }
        }
        let step = (to - from) / frames as f32;
        let both = into.chunks_exact_mut(channels);
        for (n, (into, frame)) in both.zip(sound.chunks_exact(wide)).enumerate() {
            let level = from + step * (n + 1) as f32;
            let left = frame[0];
            let right = frame.get(1).copied().unwrap_or(left);
            match into {
                [only] => *only += (left + right) * 0.5 * level,
                [l, r, ..] => {
                    *l += left * level;
                    *r += right * level;
                }
                [] => {}
            }
        }
        stage.let_go();
        self.stage.leave();
        if to > 0.0 && self.quiet < (DONE * rate) as usize {
            return Rings::On;
        }
        self.over.store(true, Ordering::SeqCst);
        Rings::Out
    }

    /// A key of a device was let go `after` frames from the block that is
    /// made next.
    fn hear(&mut self, after: i64, to: To, play: Play) {
        if self.over.load(Ordering::SeqCst) {
            return;
        }
        let stage = &mut *self.stage;
        let frame = (stage.player.done() as i64 + after).max(0) as u64;
        if let Some(tail) = &mut stage.tail {
            tail.hear(after, to.clone(), play);
        }
        stage.player.sandbox.notes.let_go(frame, to, play, true);
        self.stage.leave();
    }
}

/// The thread that makes the sound, for a patch that plays on a card.
pub struct Playing {
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}

impl Playing {
    /// Keep the card's ring full from now on. The service asks for what it
    /// needs of the stage in between, and must not hold it now. It returns
    /// once the thread runs ahead of other programs, or a moment later
    /// where it may not: the card starts after it.
    pub fn start(stage: Hold<Stage>) -> Result<Playing, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let (ready, readied) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("oj sound".into())
            .spawn(move || {
                first::come_first(first::Carries::Blocks);
                first::come_first_within(ASKED);
                let _ = ready.send(());
                keep_playing(stage, &stopped);
            })
            .map_err(|e| format!("the sound did not start: {e}"))?;
        let _ = readied.recv();
        Ok(Playing { stop, thread })
    }

    /// Stop making sound. Whoever calls it must not hold the stage.
    pub fn stop(self) {
        self.stop.store(true, Ordering::Relaxed);
        self.thread.thread().unpark();
        let _ = self.thread.join();
    }
}

/// What is heard of a block: `mixed` where the patch before is in it with more
/// channels than this one has.
fn heard<'a>(sandbox: &'a Sandbox, mixed: &'a [f32]) -> (&'a [f32], usize) {
    let channels = sandbox.channels.max(1);
    if mixed.is_empty() {
        return (&sandbox.output, channels);
    }
    (mixed, 2)
}

/// How long the sound is made without a pause, and the pause. A set that keeps
/// one core nearly busy makes block after block while the card's ring has
/// room; the kernel counts that as one long run and warns of it
/// (`oj-wire/src/first.rs`), though every block is in time.
const AWAKE_MOST: Duration = Duration::from_millis(10);
const NAP: Duration = Duration::from_micros(50);

fn keep_playing(mut stage: Hold<Stage>, stop: &AtomicBool) {
    // What a card with no callback is waited for by.
    let mut bell: Option<Bell> = None;
    let mut slept = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        let rung = Instant::now();
        stage.first = first::have_come();
        if let Some(sound) = &mut stage.sound {
            sound.wakes_me();
            sound.woken(rung.elapsed());
            if let Some(now) = sound.take_bell() {
                bell = now;
            }
        }
        // The service has its turn between two blocks.
        while !stop.load(Ordering::Relaxed) && stage.play_block() {
            stage.leave();
            let mut over = Duration::ZERO;
            if slept.elapsed() >= AWAKE_MOST {
                // Without the stage: a thread that comes first takes it again
                // ahead of the service, which would have it only here.
                let nap = Instant::now();
                std::thread::sleep(NAP);
                slept = Instant::now();
                over = (slept - nap).saturating_sub(NAP * 2);
            }
            let left = Instant::now();
            if let Some(sound) = &mut stage.sound {
                sound.overslept(over);
                sound.waited(left.elapsed());
            }
        }
        // Another patch came: the card is waited for there.
        if let Some(next) = stage.goes_on.take() {
            stage = next;
            continue;
        }
        stage.leave();
        let waits = Instant::now();
        match &mut bell {
            Some(bell) => bell(LOOK),
            None => std::thread::park_timeout(LOOK),
        }
        // It goes on at once when it was woken before it slept.
        if waits.elapsed() >= NAP {
            slept = Instant::now();
        }
    }
}

impl Stage {
    /// What a patch plays with: `sound` and `input` from the start, or
    /// nothing while another patch has the card (`waits`).
    pub fn new(
        player: Player,
        sound: Option<Sound>,
        input: Option<crate::input::Input>,
        rate: u32,
        waits: bool,
    ) -> Stage {
        Stage {
            player,
            sound,
            input,
            trip: 0.0,
            sides: Sides::new(rate),
            midi: None,
            link: None,
            clock: Default::default(),
            rate,
            started: Instant::now(),
            dropped: 0,
            taken: Vec::new(),
            played: None,
            hears: false,
            said: Vec::new(),
            heard_midi: Vec::new(),
            printed: Vec::new(),
            first: false,
            ear: crate::ear::Ear::default(),
            voice: Voice::default(),
            heard: Default::default(),
            trials: Vec::with_capacity(crate::trial::MOST),
            since: 0,
            waits,
            going: None,
            gone: false,
            goes_on: None,
            tail: None,
            spent: None,
            mixed: Vec::with_capacity(BLOCK * 2),
            over: Arc::default(),
        }
    }

    /// Whether the patch that comes after this one is due with the next
    /// block: at its beat, or when the song stops or jumps back before it.
    fn is_due(&mut self) -> bool {
        let Some(going) = &mut self.going else {
            return false;
        };
        let (Some(at), Some(transport)) = (going.at, self.player.sandbox.transports.first()) else {
            return true;
        };
        let here = transport.position();
        let half = BLOCK as f64 / 2.0 / f64::from(self.rate) * transport.bpm() / 60.0;
        if !transport.motion().rolls() {
            // One that was told to play a moment ago does so soon.
            return going.last.is_some() || going.asked.elapsed() > STARTS;
        }
        let back = going.last.is_some_and(|last| here < last);
        going.last = Some(here);
        back || here + half >= at
    }

    /// Give the card, what it hears and the devices to the patch that comes
    /// after this one, between two blocks. This one's song stops, a pass that
    /// was recorded ends, and what sounds rings out behind the other. False,
    /// and nothing changes, when the other has ended meanwhile.
    pub fn go(&mut self, going: Going) -> bool {
        let Going {
            mut to,
            over,
            from,
            play,
            ..
        } = going;
        // Asked before it is taken hold of, for one that ends may keep it a
        // while, and after, for then it cannot end before it is heard.
        if over.load(Ordering::SeqCst) || to.over.load(Ordering::SeqCst) {
            return false;
        }
        self.player.sandbox.timeline.record(false, None);
        self.player.sandbox.transports.stop_all();
        let next = &mut *to;
        next.sound = self.sound.take();
        next.input = self.input.take();
        next.midi = self.midi.take();
        next.link = self.link.take();
        // One of its own is kept here: it ends with this patch, as ending is
        // waited for.
        std::mem::swap(&mut next.clock, &mut self.clock);
        self.clock.leave();
        // What this patch held on a machine is let go of there.
        let before = &mut self.player.sandbox.outbox;
        next.player.sandbox.outbox.follow(before);
        (next.first, next.played) = (self.first, self.played);
        next.tail = Some(Tail::new(from, self.over.clone()));
        let done = next.player.done();
        if let Some(sound) = &mut next.sound {
            next.since = sound.pushed() as i64 - done as i64;
            sound.swapped();
        }
        next.keep_time();
        next.waits = false;
        if let Some(song) = next.player.sandbox.transports.first() {
            // Whoever plays along follows this song's tempo now.
            song.insist(Command::Retune);
            if play {
                song.insist(Command::Play);
            }
        }
        let sounds = next.sound.is_some();
        to.leave();
        self.goes_on = sounds.then_some(to);
        (self.since, self.waits, self.gone) = (0, true, true);
        self.keep_time();
        true
    }

    /// Count on by the computer's clock from what was made so far.
    fn keep_time(&mut self) {
        let made = Duration::from_secs_f64(self.player.done() as f64 / f64::from(self.rate));
        let now = Instant::now();
        (self.started, self.dropped) = (now.checked_sub(made).unwrap_or(now), 0);
    }

    /// Make a block, and lay over it what the patch before rings out with.
    fn make(&mut self, frames: usize, until: Option<Instant>) {
        self.block(frames);
        let Some(tail) = &mut self.tail else { return };
        let sandbox = &mut self.player.sandbox;
        let channels = sandbox.channels.max(1);
        let output = &mut sandbox.output;
        let rings = tail.ring(frames, until, output, channels, &mut self.mixed);
        // The service lets one go at a time: another waits, silent.
        if rings == Rings::On || self.spent.is_some() {
            return;
        }
        self.spent = self.tail.take();
        if let (Rings::Cut, Some(sound)) = (rings, &mut self.sound) {
            sound.swapped();
        }
    }

    /// Put what is tried and what is said over the block that was made.
    fn say(&mut self, frames: usize) {
        let sandbox = &mut self.player.sandbox;
        let (made, channels) = match self.mixed.is_empty() {
            true => (&mut sandbox.output, sandbox.channels.max(1)),
            false => (&mut self.mixed, 2),
        };
        for trial in &mut self.trials {
            trial.play(frames, self.rate as f32, made, channels);
        }
        let [left, right] = &mut self.heard;
        if [&self.voice, left, right].iter().all(|one| one.silent()) {
            return;
        }
        let rate = self.rate as f32;
        let mut said = [[0.0; BLOCK]; 2];
        let mut both = [0.0; BLOCK];
        self.voice.fill(&mut both[..frames], rate);
        for (voice, side) in [left, right].into_iter().zip(&mut said) {
            voice.fill(&mut side[..frames], rate);
            side.iter_mut()
                .zip(&both)
                .for_each(|(side, both)| *side += both);
        }
        let sandbox = &mut self.player.sandbox;
        let (made, channels) = match self.mixed.is_empty() {
            true => (&mut sandbox.output, sandbox.channels.max(1)),
            false => (&mut self.mixed, 2),
        };
        // A patch with no output makes nothing: it is heard there too.
        made.resize(frames * channels, 0.0);
        for (at, frame) in made.chunks_exact_mut(channels).enumerate() {
            match frame {
                [one] => *one += (said[0][at] + said[1][at]) / 2.0,
                [left, right, ..] => {
                    *left += said[0][at];
                    *right += said[1][at];
                }
                [] => {}
            }
        }
    }

    /// How many transports play or count in.
    pub fn rolling(&self) -> usize {
        let transports = self.player.sandbox.transports.nodes();
        transports.filter(|(_, t)| t.motion().rolls()).count()
    }

    /// Whether sound reached a card in the last two seconds.
    pub fn sounding(&self) -> bool {
        let sound = self.sound.as_ref();
        sound.is_some_and(|sound| sound.sounding() || self.sides.sounding())
    }

    /// What would be missed if the engine ended.
    pub fn now(&self) -> crate::keeper::Now {
        let recording = self.player.sandbox.recorders.recording() > 0;
        crate::keeper::Now {
            in_use: self.sounding() || self.rolling() > 0 || recording,
            played: self.played,
        }
    }

    /// Run one audio block of `frames` and every tick that falls in it.
    pub fn block(&mut self, frames: usize) {
        self.follow_trip(frames);
        match &mut self.input {
            Some(input) if input.of_card() => {
                input.hear(self.sound.as_mut(), frames, &mut self.player.sandbox.input)
            }
            Some(input) => input.take(frames, &mut self.player.sandbox.input),
            // With no input the `audio.in` nodes hear nothing, not the last
            // block an input that was let go took.
            None => {
                let heard = &mut self.player.sandbox.input;
                heard.samples.clear();
                heard.channels = 0;
            }
        }
        self.ear.take(&self.player.sandbox.input, frames);
        let rate = self.rate;
        (self.ear).keep_back(&mut self.player.sandbox.input, frames, rate);
        self.player.sandbox.recorders.trip = self.trip.round() as usize;
        // When what is made now is heard, for those who play along.
        let told = self.link.is_some() || self.clock.works() || self.player.sandbox.outbox.speaks();
        let heard = told.then(|| self.next_at());
        let transports = &mut self.player.sandbox.transports;
        self.clock.wants(&mut transports.pulses);
        if let Some(heard) = heard {
            (self.clock).before(heard, self.midi.as_ref(), transports.first());
        }
        if let (Some(link), Some(heard)) = (&mut self.link, heard) {
            link.before(heard, self.player.sandbox.transports.first());
        }
        let mut printed = Vec::new();
        self.player.advance(frames, &mut |sandbox, _seconds| {
            sandbox.probed.clear();
            sandbox.pictured.clear();
            printed.append(&mut sandbox.printed);
        });
        if let (Some(link), Some(heard)) = (&mut self.link, heard) {
            let seconds = frames as f64 / f64::from(self.rate);
            link.after(heard, seconds, self.player.sandbox.transports.first());
        }
        if let Some(heard) = heard {
            let sandbox = &mut self.player.sandbox;
            let pulses = sandbox.transports.pulses.as_ref();
            let rate = f64::from(self.rate);
            (self.clock).after(heard, frames, rate, pulses, sandbox.outbox.said());
        }
        let nodes = &self.player.engine().program().nodes;
        let named = (printed.into_iter()).map(|(node, blob)| (nodes[node as usize].clone(), blob));
        self.printed.extend(named);
    }

    /// Follow how long a sound takes from being heard to the patch, where
    /// what is played to it comes in: the block made next is heard then, and
    /// what comes in with it was taken before.
    fn follow_trip(&mut self, frames: usize) {
        let (Some(_), Some(input)) = (&self.sound, &self.input) else {
            self.trip = 0.0;
            return;
        };
        // One that gives nothing for a moment is as far away as before.
        let Some(taken) = input.taken_at(frames) else {
            return;
        };
        let trip = self.next_at().saturating_duration_since(taken);
        let rate = f64::from(self.rate);
        let trip = trip.as_secs_f64().min(MOST_TRIP) * rate;
        let off = trip - self.trip;
        // Each look is some milliseconds off, as the card and the engine
        // come to their turns: they are evened out.
        self.trip += match off.abs() < TRIP_JUMP * rate {
            true => off * frames as f64 / (TRIP_EVEN * rate),
            false => off,
        };
    }

    /// Make one block and put it on the ring to the device, when there is
    /// room for it. The messages of MIDI devices are taken in just before,
    /// so that a note is in time for the block that holds its frame.
    pub fn play_block(&mut self) -> bool {
        let Some((frames, until)) = self.sound.as_mut().and_then(Sound::wants) else {
            if let Some(costs) = &mut self.player.sandbox.costs {
                costs.rest();
            }
            return false;
        };
        if self.is_due() && self.going.take().is_some_and(|going| self.go(going)) {
            return false;
        }
        if let Some(costs) = &mut self.player.sandbox.costs {
            costs.begin();
        }
        self.player.sandbox.plugins.until = until;
        self.player.sandbox.plugins.waited = Duration::ZERO;
        self.take_midi();
        self.make(frames, until);
        self.say(frames);
        let sandbox = &self.player.sandbox;
        let (made, channels) = heard(sandbox, &self.mixed);
        let rang = self
            .tail
            .as_ref()
            .map_or(Duration::ZERO, |tail| tail.waited);
        let waited = sandbox.plugins.waited + rang;
        if let Some(sound) = &mut self.sound {
            let others = self.sides.on_main(&sandbox.buses, sandbox.channels);
            sound.push_all(made, channels, frames, others);
            sound.give(waited);
            BLOCKS.fetch_add(1, Ordering::Relaxed);
            // The nodes routed to a device of their own, after the main
            // output, so that it has its block first.
            let muted = sound.muted();
            (self.sides).push(&sandbox.buses, sandbox.channels, frames, muted);
        }
        self.let_go();
        if let Some(costs) = &mut self.player.sandbox.costs {
            costs.end(frames, self.rate);
        }
        true
    }

    /// Fill the ring, for a card that is about to start. At most one ring
    /// of blocks is made: an engine slower than the card would otherwise
    /// always find room.
    pub fn fill(&mut self) {
        let most = self
            .sound
            .as_ref()
            .map_or(0, |s| s.format().ahead / s.turn());
        for _ in 0..most {
            if !self.play_block() {
                break;
            }
        }
    }

    /// Without a device, make the blocks that are due by the computer's
    /// clock.
    pub fn catch_up(&mut self) {
        if self.waits {
            return;
        }
        let now = (self.started.elapsed().as_secs_f64() * self.rate as f64) as usize;
        let mut due = now.saturating_sub(self.dropped);
        // After a long hold-up (a job, a build) time moves on without the
        // engine rather than being caught up in a rush.
        if due > self.player.done() + self.rate as usize / 2 {
            let skipped = due - self.player.done() - BLOCK;
            self.dropped += skipped;
            due = self.player.done() + BLOCK;
            // Notes that came while it was held up were given frames of the
            // clock before it skipped.
            self.player.sandbox.notes.rebase(skipped as u64);
        }
        while self.player.done() + BLOCK <= due {
            if self.is_due() && self.going.take().is_some_and(|going| self.go(going)) {
                return;
            }
            self.take_midi();
            self.make(BLOCK, None);
            self.say(BLOCK);
            // Nobody listens: the sound is let go.
            self.let_go();
        }
    }

    /// The block that was made, and how many channels a frame of it has.
    fn sound(&self) -> (&[f32], usize) {
        heard(&self.player.sandbox, &self.mixed)
    }

    fn let_go(&mut self) {
        self.mixed.clear();
        self.player.sandbox.output.clear();
        self.player.sandbox.buses.iter_mut().for_each(Vec::clear);
    }

    /// The frame of the patch that is heard at the moment `at`, with a
    /// fraction. On a device it is the frame the card plays then; without
    /// one, the frame the computer's clock says.
    pub fn heard(&self, at: Instant) -> f64 {
        self.counted(at).max(0.0)
    }

    /// The same, and less than 0 while the patch before is still heard: the
    /// card holds up to one ring of it as this one comes.
    fn counted(&self, at: Instant) -> f64 {
        match &self.sound {
            Some(sound) => sound.heard(at) - self.since as f64,
            None => {
                let since = at.checked_duration_since(self.started).unwrap_or_default();
                since.as_secs_f64() * self.rate as f64 - self.dropped as f64
            }
        }
    }

    /// When the first frame of the next block is heard, with what the plugins
    /// in the patch make it late by.
    fn next_at(&self) -> Instant {
        let rate = f64::from(self.rate);
        let late = Duration::from_secs_f64(f64::from(self.player.latency()) / rate);
        let next = match &self.sound {
            Some(sound) => sound.next_at(),
            None => {
                let frame = (self.player.done() + self.dropped) as f64;
                self.started + Duration::from_secs_f64(frame / rate)
            }
        };
        next + late
    }

    /// The frame a note that arrived at `at` is heard at: one ring later,
    /// which is the frame the block made now will be heard at. Every note
    /// is late by the same time, so playing is steady.
    pub fn due(&self, at: Instant) -> u64 {
        let lead = self.sound.as_ref().map_or(0, Sound::lead);
        (self.counted(at) + lead as f64).round().max(0.0) as u64
    }

    /// Take in what the MIDI devices played and what changed among them.
    pub fn take_midi(&mut self) {
        let Some(midi) = &mut self.midi else { return };
        let seen = midi.changes();
        let outbox = &mut self.player.sandbox.outbox;
        if !(outbox.names.iter().map(|(_, name)| name)).eq(&midi.outputs) {
            outbox.names = (0..).zip(midi.outputs.iter().cloned()).collect();
        }
        if let Some(machines) = outbox.wants() {
            self.clock.play(machines, midi);
        }
        let notes = &mut self.player.sandbox.notes;
        if !seen.is_empty() || notes.listed != midi.listed {
            // The names a `midi.in` node's `name` is looked for in, in the
            // order the inputs are listed.
            let open = midi
                .listed
                .iter()
                .filter_map(|d| Some((*d, midi.names.get(d)?.clone())));
            notes.names = open.collect();
        }
        notes.listed.clone_from(&midi.listed);
        let mut taken = std::mem::take(&mut self.taken);
        let lost = midi.take(&mut taken);
        // Mostly nothing came: then nothing is made.
        if seen.is_empty() && taken.is_empty() && lost.is_empty() {
            self.taken = taken;
            return;
        }
        let listed = midi.listed.clone();
        let hears = self.hears;
        let names = if hears {
            midi.names.clone()
        } else {
            Default::default()
        };
        let lost: Vec<(u16, String)> = lost
            .into_iter()
            .map(|d| (d, midi.names.get(&d).cloned().unwrap_or_default()))
            .collect();
        for change in seen {
            match change {
                Seen::Opened(device, name, here) => {
                    let n = listed
                        .iter()
                        .position(|d| *d == device)
                        .map_or(0, |n| n + 1);
                    let how = if here { "here" } else { "opened" };
                    self.said
                        .push(format!("midi {how} {n} {}", Const::Text(name)));
                }
                Seen::Closed(device, name) => {
                    self.clock.gone(device);
                    // A device pulled out with keys down lets them go.
                    let now = self.due(Instant::now());
                    self.release(now, device, Play::Release);
                    self.said.push(format!("midi closed {}", Const::Text(name)));
                }
                Seen::Problem(problem) => self.said.push(format!("problem {problem}")),
            }
        }
        for (at, message) in taken.drain(..) {
            let bytes = &message.bytes[..message.len as usize];
            if bytes[0] >= 0xf0 {
                self.clock.heard(message.device, at, bytes);
                continue;
            }
            let Some(play) = Play::from_midi(bytes) else {
                continue;
            };
            if hears {
                let name = Const::Text(names.get(&message.device).cloned().unwrap_or_default());
                let hex: Vec<String> = bytes.iter().map(|b| format!("{b:02x}")).collect();
                self.heard_midi
                    .push(format!("heard {name} {}", hex.join(" ")));
            }
            let frame = self.due(at);
            // A key that was held as the patch before was left is let go
            // there, and the pedal too, and all of them by a device that says
            // so.
            if matches!(play, Play::Off(..) | Play::Control(_, 120 | 123, _))
                || matches!(play, Play::Control(_, 64, down) if down < 0.5)
            {
                self.tail_hears(frame, message.device, play);
            }
            let after = frame as i64 - self.player.done() as i64;
            let tries = |own, trial: &mut Trial| trial.takes(after, play) || own;
            if self.trials.iter_mut().fold(false, tries) {
                self.played = Some(at);
                continue;
            }
            if self
                .player
                .sandbox
                .notes
                .put_arrived(frame, To::Device(message.device), play)
                .is_err()
            {
                continue;
            }
            if matches!(play, Play::On(..) | Play::Off(..) | Play::Control(_, 64, _)) {
                self.played = Some(at);
            }
            if play.is_told() {
                let n = listed.iter().position(|d| *d == message.device);
                let n = n.map_or(0, |n| n + 1);
                let heard = self.heard(at) as u64;
                self.said
                    .push(format!("played midi:{n} {} heard={heard}", play.words()));
            }
        }
        self.taken = taken;
        for (device, name) in lost {
            // Its ring was full and messages were lost, a note-off maybe:
            // the keys it holds are let go after what did come.
            self.said.push(format!(
                "problem the MIDI input {name} sent more than was taken in time: its keys are let go"
            ));
            let frame = self.due(Instant::now());
            self.release(frame, device, Play::Release);
        }
    }

    /// Let go of what a device holds down, here and in the patch before.
    fn release(&mut self, frame: u64, device: u16, play: Play) {
        self.tail_hears(frame, device, play);
        let notes = &mut self.player.sandbox.notes;
        notes.let_go(frame, To::Device(device), play, true);
    }

    fn tail_hears(&mut self, frame: u64, device: u16, play: Play) {
        let after = frame as i64 - self.player.done() as i64;
        if let Some(tail) = &mut self.tail {
            tail.hear(after, To::Device(device), play);
        }
    }
}
