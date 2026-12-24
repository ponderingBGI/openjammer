//! What plays: the patch as it runs, the sound card it plays on, what it
//! hears and the MIDI devices it is played with. All that a block needs, and
//! nothing else, so that the thread that makes the blocks shares only this
//! with the service (`hold.rs`).

use crate::hold::Hold;
use crate::link::Link;
use crate::midi::{Midi, Seen};
use crate::notes::{Play, To};
use crate::play::Player;
use crate::side::Sides;
use crate::sound::{Bell, Sound};
use crate::BLOCK;
use oj_core::Const;
use oj_wire::first;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The longest the sound's thread sleeps when its card does not wake it.
const LOOK: Duration = Duration::from_millis(2);

/// How long the card waits for the sound's thread to run ahead of others.
const ASKED: Duration = Duration::from_millis(100);

/// Counts the blocks made for a sound card, for who looks whether the engine
/// hangs (`keeper.rs`).
pub static BLOCKS: AtomicU32 = AtomicU32::new(0);

pub struct Stage {
    pub player: Player,
    /// The device the patch plays on, if any.
    pub sound: Option<Sound>,
    /// The sound input its `audio.in` nodes hear, if any.
    pub input: Option<crate::input::Input>,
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

fn keep_playing(mut stage: Hold<Stage>, stop: &AtomicBool) {
    // What a card with no callback is waited for by.
    let mut bell: Option<Bell> = None;
    while !stop.load(Ordering::Relaxed) {
        let rung = Instant::now();
        stage.first = first::have_come();
        if let Some(sound) = &mut stage.sound {
            sound.wakes_me();
            sound.waited(rung.elapsed());
            if let Some(now) = sound.take_bell() {
                bell = now;
            }
        }
        // The service has its turn between two blocks.
        while !stop.load(Ordering::Relaxed) && stage.play_block() {
            stage.leave();
            let left = Instant::now();
            if let Some(sound) = &mut stage.sound {
                sound.waited(left.elapsed());
            }
        }
        stage.leave();
        match &mut bell {
            Some(bell) => bell(LOOK),
            None => std::thread::park_timeout(LOOK),
        }
    }
}

impl Stage {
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
        // When what is made now is heard, for those who play along.
        let heard = (self.link.is_some() || self.clock.works()).then(|| self.next_at());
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
            let pulses = self.player.sandbox.transports.pulses.as_ref();
            (self.clock).after(heard, frames, f64::from(self.rate), pulses);
        }
        let nodes = &self.player.engine().program().nodes;
        let named = (printed.into_iter()).map(|(node, blob)| (nodes[node as usize].clone(), blob));
        self.printed.extend(named);
    }

    /// Make one block and put it on the ring to the device, when there is
    /// room for it. The messages of MIDI devices are taken in just before,
    /// so that a note is in time for the block that holds its frame.
    pub fn play_block(&mut self) -> bool {
        let Some((frames, until)) = self.sound.as_mut().and_then(Sound::wants) else {
            return false;
        };
        self.player.sandbox.plugins.until = until;
        self.take_midi();
        self.block(frames);
        let sandbox = &mut self.player.sandbox;
        if let Some(sound) = &mut self.sound {
            let others = self.sides.on_main(&sandbox.buses);
            sound.push_all(&sandbox.output, sandbox.channels, frames, others);
            sound.give();
            BLOCKS.fetch_add(1, Ordering::Relaxed);
            // The nodes routed to a device of their own, after the main
            // output, so that it has its block first.
            let muted = sound.muted();
            (self.sides).push(&sandbox.buses, sandbox.channels, frames, muted);
        }
        self.let_go();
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
            self.take_midi();
            self.block(BLOCK);
            // Nobody listens: the sound is let go.
            self.let_go();
        }
    }

    fn let_go(&mut self) {
        self.player.sandbox.output.clear();
        self.player.sandbox.buses.iter_mut().for_each(Vec::clear);
    }

    /// The frame of the patch that is heard at the moment `at`, with a
    /// fraction. On a device it is the frame the card plays then; without
    /// one, the frame the computer's clock says.
    pub fn heard(&self, at: Instant) -> f64 {
        match &self.sound {
            Some(sound) => sound.heard(at),
            None => {
                let since = at.checked_duration_since(self.started).unwrap_or_default();
                (since.as_secs_f64() * self.rate as f64 - self.dropped as f64).max(0.0)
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
        (self.heard(at) + lead as f64).round() as u64
    }

    /// Take in what the MIDI devices played and what changed among them.
    pub fn take_midi(&mut self) {
        let Some(midi) = &mut self.midi else { return };
        let seen = midi.changes();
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
                    let notes = &mut self.player.sandbox.notes;
                    notes.let_go(now, To::Device(device), Play::Release, true);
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
                let n = listed.iter().position(|d| *d == message.device);
                let n = n.map_or(0, |n| n + 1);
                self.said.push(format!("played midi:{n} {}", play.words()));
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
            let notes = &mut self.player.sandbox.notes;
            notes.let_go(frame, To::Device(device), Play::Release, true);
        }
    }
}
