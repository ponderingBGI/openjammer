//! Playing in time with drum machines and synthesizers, over MIDI's clock.
//!
//! A machine sends 24 pulses in every beat, and says when it starts, stops
//! and where in its song it is. One that leads has the patch's first
//! `ctl.transport` follow it ([`Lead`]): [`Ear`] makes its tempo and its beat
//! out of the moments its pulses came. One that follows is sent the
//! transport's pulses ([`Pulse`]), each at the moment the sound made with it
//! is heard, by a thread of its own. That thread sends what `midi.out` nodes
//! play too ([`Said`]), so that a machine has its notes and its clock in time
//! with each other.
//!
//! Which machines these are is this computer's business, not the patch's: it
//! is not written to the patch and is not in undo. They are known by name, so
//! one that is pulled out goes on when it is back.

use crate::midi::{plain, Midi, Opened, Out};
use crate::pads::Lit;
use crate::transport::{Command, Lead, Motion, Pulse, Pulses, Transport, PER_BEAT};
use oj_core::Const;
use oj_notes::out::{at_rest, silence, Said, WHEEL};
use oj_wire::first;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The pulses a machine's tempo is taken from at most: two bars or so.
const PULSES: usize = 192;
/// How many it takes to tell a tempo at all.
const FEWEST: usize = 4;
/// Without a pulse for this long a machine has no clock any more.
const SILENT: Duration = Duration::from_millis(500);
/// In seconds: how late or early a pulse may be, at least and at most,
/// before two of them in a row say that the tempo is another.
const OFF: [f64; 2] = [0.0015, 0.004];
/// How long before the pulse it starts on a machine is told to start: the
/// MIDI standard asks for a millisecond.
const BEFORE: Duration = Duration::from_millis(1);
/// Pulses and messages on their way to the thread that sends them.
const RING: usize = 4096;
/// How long that thread sleeps when it has nothing to send.
const REST: Duration = Duration::from_millis(200);
/// How long it is waited for when the engine ends: longer than any sound is
/// ahead of its card.
const LAST: Duration = Duration::from_secs(1);
/// In seconds: how far the moment a block is heard may be from the one
/// expected before it is believed at once, and else the time it is evened
/// out over.
const JUMP: f64 = 0.02;
const EVEN: f64 = 0.25;

/// What a machine did that the transport is to do too.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Did {
    /// It starts from the beginning of its song.
    Start,
    /// It goes on from this beat.
    Continue(f64),
    Stop,
    /// It was moved to this beat.
    Seek(f64),
}

/// One machine's clock, as its pulses tell it.
#[derive(Debug)]
struct Ear {
    epoch: Instant,
    /// When the last pulses came, in seconds, one after the other, and the
    /// number of the next, counted from the first ever heard.
    pulses: VecDeque<f64>,
    next: i64,
    last: Option<Instant>,
    /// A pulse that came far off, as it came: the next says whether it was
    /// alone in that.
    odd: Option<f64>,
    /// The line through them: when pulse 0 was, and the seconds from one to
    /// the next.
    line: Option<(f64, f64)>,
    /// The tempo said: a number that holds still.
    bpm: f64,
    /// The number of the pulse its song begins with, once it was started.
    zero: i64,
    playing: bool,
    /// In sixteenth notes: where it goes on from.
    place: i64,
    did: Vec<Did>,
}

impl Ear {
    fn new() -> Ear {
        Ear {
            epoch: Instant::now(),
            pulses: VecDeque::with_capacity(PULSES),
            next: 0,
            last: None,
            odd: None,
            line: None,
            bpm: f64::NAN,
            zero: 0,
            playing: false,
            place: 0,
            did: Vec::new(),
        }
    }

    /// Whether it sends a clock now.
    fn runs(&self, now: Instant) -> bool {
        self.line.is_some()
            && (self.last).is_some_and(|last| now.saturating_duration_since(last) < SILENT)
    }

    fn hear(&mut self, at: Instant, bytes: &[u8]) {
        match *bytes {
            [0xf8, ..] => self.pulse(at),
            [0xf2, low, high] => {
                self.place = i64::from(low & 0x7f) | i64::from(high & 0x7f) << 7;
                self.did.push(Did::Seek(self.place as f64 / 4.0));
            }
            [0xfa, ..] => {
                (self.zero, self.playing, self.place) = (self.next, true, 0);
                self.did.push(Did::Start);
            }
            [0xfb, ..] => {
                self.zero = self.next - self.place * PER_BEAT / 4;
                self.playing = true;
                self.did.push(Did::Continue(self.place as f64 / 4.0));
            }
            [0xfc, ..] if self.playing => {
                // It goes on from here when it is told to, unless it is
                // moved: from the sixteenth note that comes next.
                let six = PER_BEAT / 4;
                self.place = (self.next - self.zero + six - 1).div_euclid(six).max(0);
                self.playing = false;
                self.did.push(Did::Stop);
            }
            _ => {}
        }
    }

    fn pulse(&mut self, at: Instant) {
        if self
            .last
            .is_some_and(|last| at.saturating_duration_since(last) >= SILENT)
        {
            self.pulses.clear();
            (self.line, self.odd) = (None, None);
        }
        self.last = Some(at);
        let at = at.saturating_duration_since(self.epoch).as_secs_f64();
        let mut said = at;
        if let Some((zero, long)) = self.line {
            let due = zero + self.next as f64 * long;
            let off = at - due;
            let most = self.off(zero, long);
            match self.odd {
                _ if off.abs() <= most => self.odd = None,
                // Two in a row, the same way: the tempo is another, and what
                // came before says nothing of it.
                Some(odd) if (odd - (due - long)) * off > 0.0 => {
                    if let Some(last) = self.pulses.back_mut() {
                        *last = odd;
                    }
                    let kept = self.pulses.len().saturating_sub(FEWEST - 1);
                    self.pulses.drain(..kept);
                    self.odd = None;
                }
                _ => {
                    self.odd = Some(at);
                    said = due + most * off.signum();
                }
            }
        }
        if self.pulses.len() == PULSES {
            self.pulses.pop_front();
        }
        self.pulses.push_back(said);
        self.next += 1;
        self.fit();
    }

    /// How far off a pulse may be: some times what they are off by mostly.
    fn off(&self, zero: f64, long: f64) -> f64 {
        let first = self.next - self.pulses.len() as i64;
        let square =
            |(k, at): (usize, &f64)| (at - zero - (first + k as i64) as f64 * long).powi(2);
        let sum: f64 = self.pulses.iter().enumerate().map(square).sum();
        let mostly = (sum / self.pulses.len().max(1) as f64).sqrt();
        // A line through few pulses says little of the next.
        let few = 1.0 + 4.0 / self.pulses.len().max(1) as f64;
        (mostly * 5.0).clamp(OFF[0], OFF[1]) * few
    }

    /// The straight line that is closest to the pulses.
    fn fit(&mut self) {
        let n = self.pulses.len();
        if n < FEWEST {
            return;
        }
        let first = self.next - n as i64;
        let count = n as f64;
        let middle = (count - 1.0) / 2.0;
        let mean = self.pulses.iter().sum::<f64>() / count;
        let (mut along, mut across) = (0.0, 0.0);
        for (k, at) in self.pulses.iter().enumerate() {
            let k = k as f64 - middle;
            along += k * k;
            across += k * (at - mean);
        }
        let long = across / along;
        // From 10 to 1000 beats a minute, as the transport.
        if !(0.002..0.3).contains(&long) {
            self.line = None;
            return;
        }
        self.line = Some((mean - (first as f64 + middle) * long, long));
        // A tempo is a round number on every machine: one is said, and
        // another only when it cannot be that. The beat is not taken from
        // it, so nothing drifts.
        let bpm = 60.0 / (long * PER_BEAT as f64);
        let unsure = 0.055 + 10.0 / (count * count.sqrt());
        if self.bpm.is_nan() || (bpm - self.bpm).abs() > unsure {
            self.bpm = (bpm * 10.0).round() / 10.0;
        }
    }

    /// Where it is at a moment.
    fn lead(&self, at: Instant) -> Option<Lead> {
        let (zero, long) = self.line?;
        let at = match at.checked_duration_since(self.epoch) {
            Some(after) => after.as_secs_f64(),
            None => -(self.epoch - at).as_secs_f64(),
        };
        let beat = ((at - zero) / long - self.zero as f64) / PER_BEAT as f64;
        Some(Lead {
            bpm: self.bpm,
            beat: self.playing.then_some(beat),
        })
    }
}

/// The machines the engine plays in time with.
#[derive(Default)]
pub struct Clock {
    /// The clock of every input that ever sent one, by its number.
    ears: BTreeMap<u16, Ear>,
    /// The machine that leads, and those that follow, by plain name.
    from: Option<String>,
    to: BTreeSet<String>,
    /// The machines that `midi.out` nodes play, by plain name.
    plays: BTreeSet<String>,
    /// The controllers whose lights somebody sets, by plain name.
    lit: BTreeSet<String>,
    /// Whether the transport follows the machine that leads now.
    leads: bool,
    /// Whether the machine paused the transport, which then begins anew when
    /// it does.
    paused: bool,
    sender: Option<Outs>,
    /// When the block to come is heard, evened out.
    due: Option<Instant>,
}

/// What is sent at a moment.
enum Send {
    /// To every machine that follows.
    Pulse(Pulse),
    /// To the machine it names.
    Said(Said),
}

struct Outs {
    /// `None` once it ends.
    ring: Option<rtrb::Producer<(Instant, Send)>>,
    /// Whether the ring was full: a key may have been let go in what was
    /// lost.
    lost: Arc<AtomicBool>,
    opened: Sender<Opened>,
    thread: std::thread::JoinHandle<()>,
}

/// The thread is waited for: it lets go of what is down, and a program that
/// ended before it did would leave that on.
impl Drop for Outs {
    fn drop(&mut self) {
        self.ring = None;
        self.thread.thread().unpark();
        let until = Instant::now() + LAST;
        while !self.thread.is_finished() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

impl Clock {
    /// Whether there is anything to do for a block.
    pub fn works(&self) -> bool {
        self.leads || self.from.is_some() || !self.to.is_empty() || !self.plays.is_empty()
    }

    /// Play with no machine any more.
    pub fn leave(&mut self) {
        self.from = None;
        self.to.clear();
        self.plays.clear();
    }

    /// A message of a clock came from an input.
    pub fn heard(&mut self, device: u16, at: Instant, bytes: &[u8]) {
        self.ears
            .entry(device)
            .or_insert_with(Ear::new)
            .hear(at, bytes);
    }

    /// An input went away.
    pub fn gone(&mut self, device: u16) {
        self.ears.remove(&device);
    }

    /// Have this machine lead, or none.
    pub fn lead_by(&mut self, name: Option<&str>, midi: &Midi) {
        self.from = name.map(String::from);
        if let Some(ear) = self.ear(midi) {
            // What it did before is no reason to start or stop.
            ear.did.clear();
        }
        if let Some(name) = name {
            self.follow(name, false, midi);
        }
    }

    /// Have this machine follow, or not.
    pub fn follow(&mut self, name: &str, on: bool, midi: &Midi) {
        let changed = match on {
            true => self.to.insert(name.to_string()),
            false => self.to.remove(name),
        };
        if on && self.from.as_deref() == Some(name) {
            self.from = None;
        }
        if changed {
            self.open(midi);
        }
    }

    /// The machines that `midi.out` nodes play from now on.
    pub fn play(&mut self, machines: &BTreeSet<String>, midi: &Midi) {
        if *machines != self.plays {
            self.plays.clone_from(machines);
            self.open(midi);
        }
    }

    /// Set lights of the device of this plain name, there or not.
    pub fn light(&mut self, name: &str, lights: Vec<Vec<u8>>, midi: &Midi) {
        if self.lit.insert(name.to_string()) {
            self.open(midi);
        }
        if let Some(outs) = &self.sender {
            let _ = outs.opened.send(Opened::Lights(name.to_string(), lights));
            outs.thread.thread().unpark();
        }
    }

    /// Have every machine that is sent something open, and no other.
    fn open(&mut self, midi: &Midi) {
        if self.sender.is_none() {
            self.sender = Outs::start();
        }
        let opened = self.sender.as_ref().map(|outs| outs.opened.clone());
        if let Some(outs) = &self.sender {
            let _ = outs
                .opened
                .send(Opened::For(self.to.clone(), self.plays.clone()));
            outs.thread.thread().unpark();
        }
        let played = self.to.union(&self.plays);
        midi.open(played.chain(&self.lit).cloned().collect(), opened);
    }

    /// The machine that leads, there or not.
    pub fn led_by(&self) -> Option<&str> {
        self.from.as_deref()
    }

    /// The ear of the machine that leads, once it is there.
    fn ear(&mut self, midi: &Midi) -> Option<&mut Ear> {
        let from = self.from.as_deref()?;
        let is = |device: &u16| {
            midi.names
                .get(device)
                .is_some_and(|name| plain(name) == from)
        };
        let (_, ear) = self.ears.iter_mut().find(|(device, _)| is(device))?;
        Some(ear)
    }

    /// Before a block whose first frame is heard at `heard`: have the
    /// patch's transport follow the machine that leads.
    pub fn before(
        &mut self,
        heard: Instant,
        midi: Option<&Midi>,
        transport: Option<&mut Transport>,
    ) {
        let Some(transport) = transport else { return };
        let now = Instant::now();
        let (led, mut paused) = (self.leads, self.paused);
        let ear = midi
            .and_then(|midi| self.ear(midi))
            .filter(|ear| ear.runs(now));
        let lead = ear.as_ref().and_then(|ear| ear.lead(heard));
        if lead.is_some() || led {
            transport.lead(lead);
            // It leads the tempo: one set here is not asked of it.
            let _ = transport.wish();
        }
        for did in ear.into_iter().flat_map(|ear| ear.did.drain(..)) {
            let motion = transport.motion();
            let asked = match did {
                Did::Stop if motion.rolls() => {
                    paused = true;
                    transport.ask(Command::Pause)
                }
                Did::Seek(beat) if !motion.rolls() => {
                    paused = false;
                    transport.ask(Command::Seek(beat))
                }
                Did::Start if !motion.rolls() => {
                    // From where it stood when it was last played.
                    let back = match std::mem::take(&mut paused) && motion == Motion::Paused {
                        true => transport.ask(Command::Stop),
                        false => Ok(()),
                    };
                    back.and(transport.ask(Command::PlayOn(0.0)))
                }
                Did::Continue(beat) if !motion.rolls() => {
                    paused = false;
                    transport.ask(Command::PlayOn(beat))
                }
                _ => Ok(()),
            };
            let _ = asked;
        }
        (self.leads, self.paused) = (lead.is_some(), paused);
    }

    /// The transport's pulses, while a machine follows.
    pub fn wants(&self, pulses: &mut Option<Pulses>) {
        match self.to.is_empty() {
            true => *pulses = None,
            false => drop(pulses.get_or_insert_default()),
        }
    }

    /// After that block of `frames` frames, `rate` of them a second: pass on
    /// its pulses, and what its nodes said.
    pub fn after(
        &mut self,
        heard: Instant,
        frames: usize,
        rate: f64,
        pulses: Option<&Pulses>,
        said: &mut Vec<Said>,
    ) {
        let Some(outs) = &mut self.sender else {
            // What nodes said waits for it: it is started before the block to
            // come.
            said.truncate(RING);
            self.due = None;
            return;
        };
        // The card says when it plays with some milliseconds of doubt, and a
        // machine plays every one of them.
        let long = frames as f64 / rate;
        let due = match self.due {
            Some(due) => {
                let off = match heard.checked_duration_since(due) {
                    Some(late) => late.as_secs_f64(),
                    None => -(due - heard).as_secs_f64(),
                };
                match off.abs() < JUMP {
                    true => after(due, off * (long / EVEN).min(1.0)),
                    false => heard,
                }
            }
            None => heard,
        };
        let pulses = pulses.map_or(&[][..], |pulses| &pulses.said);
        let any = !pulses.is_empty() || !said.is_empty();
        // By their frames, a pulse before the notes on it: a cable takes a
        // millisecond for each.
        let (mut pulses, mut said) = (pulses.iter().peekable(), said.drain(..).peekable());
        loop {
            let note = said.peek().map(|said| said.frame as usize);
            let pulse = pulses.next_if(|(frame, _)| note.is_none_or(|note| *frame <= note));
            let (frame, send) = match pulse {
                Some((frame, pulse)) => (*frame, Send::Pulse(*pulse)),
                None => match said.next() {
                    Some(said) => (said.frame as usize, Send::Said(said)),
                    None => break,
                },
            };
            // A thread that is far behind is not waited for.
            let at = after(due, frame as f64 / rate);
            let ring = outs.ring.as_mut();
            if ring.is_some_and(|ring| ring.push((at, send)).is_err()) {
                outs.lost.store(true, Ordering::Release);
            }
        }
        if any {
            outs.thread.thread().unpark();
        }
        self.due = Some(after(due, long));
    }

    /// What a client is told of each machine, by its plain name: what comes
    /// after `clock "<name>" `.
    pub fn status(&self, midi: &Midi) -> BTreeMap<String, String> {
        let now = Instant::now();
        let mut lines = BTreeMap::new();
        let ears = self.ears.iter().filter(|(_, ear)| ear.runs(now));
        let clocks: BTreeMap<&str, &Ear> = ears
            .filter_map(|(device, ear)| Some((plain(midi.names.get(device)?), ear)))
            .collect();
        let outputs: BTreeSet<&str> = midi.outputs.iter().map(String::as_str).collect();
        let chosen = self.from.iter().chain(&self.to).map(String::as_str);
        let names: BTreeSet<&str> = (clocks.keys().copied())
            .chain(outputs.iter().copied())
            .chain(chosen)
            .collect();
        for name in names {
            let word = |on: bool, can: bool| match (on, can) {
                (true, _) => "on",
                (_, true) => "off",
                _ => "no",
            };
            let clock = clocks.get(name);
            let leads = self.from.as_deref() == Some(name);
            let mut line = format!(
                "leads={} follows={}",
                word(leads, clock.is_some()),
                word(self.to.contains(name), outputs.contains(name)),
            );
            let here = clock.is_some() || outputs.contains(name);
            if !here || (leads && clock.is_none()) {
                line += " waits=1";
            }
            lines.insert(name.to_string(), line);
        }
        lines
    }
}

/// So many seconds after a moment, or before it.
fn after(at: Instant, seconds: f64) -> Instant {
    let by = Duration::from_secs_f64(seconds.abs());
    match seconds >= 0.0 {
        true => at + by,
        false => at.checked_sub(by).unwrap_or(at),
    }
}

/// The line that says how a machine is.
pub fn line(name: &str, status: &str) -> String {
    format!("clock {} {status}", Const::Text(name.to_string()))
}

impl Outs {
    fn start() -> Option<Outs> {
        let (ring, taken) = rtrb::RingBuffer::new(RING);
        let (opened, outs) = std::sync::mpsc::channel();
        let lost = Arc::new(AtomicBool::new(false));
        let gaps = lost.clone();
        let thread = std::thread::Builder::new()
            .name("oj clock".into())
            .spawn(move || {
                first::come_first(first::Carries::Blocks);
                send(taken, &outs, &gaps);
            })
            .ok()?;
        Some(Outs {
            ring: Some(ring),
            lost,
            opened,
            thread,
        })
    }
}

/// One machine that is open.
struct Machine {
    id: String,
    name: String,
    out: Out,
    /// Whether it follows the clock, and whether it plays.
    clocked: bool,
    plays: bool,
}

impl Machine {
    fn stop(&mut self) {
        if std::mem::take(&mut self.plays) {
            (self.out)(&[0xfc]);
        }
    }

    /// It is played no more: nothing sounds on it, and its wheel is down.
    fn close(&mut self, known: &Known) {
        self.let_go(known);
        for [status, first, second] in known.set.iter().copied() {
            if (status >> 4, first) == (0xb, WHEEL) && second > 0 {
                (self.out)(&[status, WHEEL, 0]);
            }
        }
    }

    /// Let go of what is down on it.
    fn let_go(&mut self, known: &Known) {
        for (c, held) in (0u8..).zip(known.held) {
            for key in (0..128u8).filter(|key| held & 1 << key != 0) {
                (self.out)(&[0x80 | c, key, 0]);
            }
        }
        for rest in known.set.iter().copied().filter_map(at_rest) {
            (self.out)(&rest);
        }
    }
}

/// What a machine was told, there or not: what sounds on it, and the program
/// and controllers it has once it is back.
#[derive(Default)]
struct Known {
    held: [u128; 16],
    /// The last message of each controller, pitch bend and program.
    set: Vec<[u8; 3]>,
}

impl Known {
    fn hear(&mut self, [status, first, second]: [u8; 3]) {
        let held = &mut self.held[usize::from(status & 0xf)];
        let bit = 1u128 << (first & 0x7f);
        match status >> 4 {
            0x9 => *held |= bit,
            0x8 => *held &= !bit,
            _ => {
                let same = |set: &&mut [u8; 3]| {
                    set[0] == status && (status >> 4 != 0xb || set[1] == first)
                };
                match self.set.iter_mut().find(same) {
                    Some(set) => *set = [status, first, second],
                    None => self.set.push([status, first, second]),
                }
            }
        }
    }

    /// Nothing sounds on it.
    fn rest(&mut self) {
        self.held = [0; 16];
        self.set.retain(|set| at_rest(*set).is_none());
    }
}

/// The machines that are open, and what those that ever were are to know.
#[derive(Default)]
struct Machines {
    open: Vec<Machine>,
    known: BTreeMap<String, Known>,
    clocked: BTreeSet<String>,
    played: BTreeSet<String>,
    lit: BTreeMap<String, Lit>,
}

/// A machine is to be sent notes: it lets go of what an engine that ended in
/// the middle of a note left on, and is told what it was told before.
fn begin(out: &mut Out, known: Option<&Known>) {
    silence().for_each(|message| out(&message));
    for set in known.iter().flat_map(|known| &known.set) {
        out(&set[..length(set[0])]);
    }
}

impl Machines {
    fn change(&mut self, change: Opened) {
        match change {
            Opened::Out(id, name, mut out) => {
                if self.played.contains(&name) {
                    begin(&mut out, self.known.get(&name));
                }
                for light in self.lit.get(&name).iter().flat_map(|lit| lit.all()) {
                    out(light);
                }
                self.open.push(Machine {
                    id,
                    clocked: self.clocked.contains(&name),
                    name,
                    out,
                    plays: false,
                });
            }
            Opened::Gone(id) => {
                let known = &mut self.known;
                self.open.retain_mut(|machine| {
                    if machine.id != id {
                        return true;
                    }
                    machine.stop();
                    if let Some(known) = known.get_mut(&machine.name) {
                        machine.close(known);
                        known.rest();
                    }
                    false
                });
            }
            Opened::For(clocked, played) => {
                for machine in &mut self.open {
                    let name = &machine.name;
                    machine.clocked = clocked.contains(name);
                    if played.contains(name) && !self.played.contains(name) {
                        begin(&mut machine.out, self.known.get(name));
                    }
                    if !machine.clocked {
                        machine.stop();
                    }
                }
                (self.clocked, self.played) = (clocked, played);
            }
            Opened::Lights(name, lights) => {
                for machine in self.open.iter_mut().filter(|m| m.name == name) {
                    lights.iter().for_each(|light| (machine.out)(light));
                }
                let lit = self.lit.entry(name).or_default();
                lights.iter().for_each(|light| lit.hear(light));
            }
        }
    }

    fn say(&mut self, said: &Said) {
        if !self.known.contains_key(&*said.to) {
            self.known.insert(said.to.to_string(), Known::default());
        }
        if let Some(known) = self.known.get_mut(&*said.to) {
            known.hear(said.bytes);
        }
        let to = self.open.iter_mut().filter(|m| m.name == *said.to);
        to.for_each(|machine| (machine.out)(said.message()));
    }

    /// Nothing sounds any more.
    fn let_go(&mut self) {
        for machine in &mut self.open {
            if let Some(known) = self.known.get(&machine.name) {
                machine.let_go(known);
            }
        }
        self.known.values_mut().for_each(Known::rest);
    }

    /// Those that follow the clock.
    fn followers(&mut self) -> impl Iterator<Item = &mut Machine> {
        self.open.iter_mut().filter(|machine| machine.clocked)
    }
}

/// How many bytes a message with this first byte has.
fn length(status: u8) -> usize {
    match status >> 4 {
        0xc | 0xd => 2,
        _ => 3,
    }
}

/// Send everything at its moment, to every machine that is open, until the
/// engine lets go of the other end of the ring.
fn send(mut ring: rtrb::Consumer<(Instant, Send)>, opened: &Receiver<Opened>, lost: &AtomicBool) {
    let mut machines = Machines::default();
    // The messages still to be sent before everything is let go of: those
    // that were on the ring when it was seen that it had been full, as one of
    // them may press a key.
    let mut before: Option<usize> = None;
    loop {
        opened.try_iter().for_each(|change| machines.change(change));
        if lost.swap(false, Ordering::Acquire) {
            before = Some(ring.slots());
        }
        if before == Some(0) {
            machines.let_go();
            before = None;
        }
        let Ok((at, next)) = ring.peek() else {
            if ring.is_abandoned() {
                break;
            }
            std::thread::park_timeout(REST);
            continue;
        };
        let at = *at;
        let starts = matches!(next, Send::Pulse(Pulse::Tick(Some(_))))
            && machines.followers().any(|m| !m.plays);
        let due = if starts {
            after(at, -BEFORE.as_secs_f64())
        } else {
            at
        };
        let left = due.saturating_duration_since(Instant::now());
        if !left.is_zero() {
            std::thread::park_timeout(left.min(REST));
            continue;
        }
        let Ok((_, next)) = ring.pop() else { continue };
        before = before.map(|left| left - 1);
        match next {
            Send::Said(said) => machines.say(&said),
            Send::Pulse(Pulse::Stop) => machines.followers().for_each(Machine::stop),
            Send::Pulse(Pulse::Tick(place)) => {
                if let Some(place) = place.filter(|_| starts) {
                    let still = machines.followers().filter(|machine| !machine.plays);
                    still.for_each(|machine| {
                        machine.plays = true;
                        if place == 0 {
                            return (machine.out)(&[0xfa]);
                        }
                        (machine.out)(&[0xf2, (place & 0x7f) as u8, (place >> 7 & 0x7f) as u8]);
                        (machine.out)(&[0xfb]);
                    });
                    std::thread::sleep(at.saturating_duration_since(Instant::now()));
                }
                machines.followers().for_each(|m| (m.out)(&[0xf8]));
            }
        }
    }
    for machine in &mut machines.open {
        machine.stop();
        if let Some(known) = machines.known.get(&machine.name) {
            machine.close(known);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A machine whose pulses come up to `shaky` seconds late, each a
    /// different time.
    struct Machine {
        ear: Ear,
        at: f64,
        bpm: f64,
        shaky: f64,
        n: usize,
    }

    impl Machine {
        fn new(bpm: f64, shaky: f64) -> Machine {
            Machine {
                ear: Ear::new(),
                at: 1.0,
                bpm,
                shaky,
                n: 0,
            }
        }

        fn moment(&self, at: f64) -> Instant {
            self.ear.epoch + Duration::from_secs_f64(at)
        }

        fn pulses(&mut self, n: usize) {
            for _ in 0..n {
                self.n += 1;
                let late = ((self.n * 7919) % 101) as f64 / 100.0 * self.shaky;
                self.ear.hear(self.moment(self.at + late), &[0xf8]);
                self.at += 60.0 / self.bpm / 24.0;
            }
        }
    }

    #[test]
    fn a_shaky_clock_gives_a_tempo_that_holds_still_and_a_steady_beat() {
        for bpm in [48.0, 97.5, 126.0, 174.0] {
            let mut m = Machine::new(bpm, 0.001);
            m.pulses(100);
            m.ear.hear(m.moment(m.at), &[0xfa]);
            let start = m.at;
            for n in 1..1_000 {
                m.pulses(1);
                assert_eq!(m.ear.bpm, bpm, "after {n} pulses");
                // Where it is 20 ms from now, as the engine asks. Every pulse
                // is half a millisecond late on average.
                let lead = m.ear.lead(m.moment(m.at + 0.02)).unwrap();
                let beat = (m.at + 0.02 - 0.0005 - start) * bpm / 60.0;
                let off = (lead.beat.unwrap() - beat) * 60.0 / bpm;
                assert!(off.abs() < 0.0003, "{bpm}: {} ms at {n}", off * 1000.0);
            }
        }
    }

    #[test]
    fn another_tempo_is_followed_within_a_beat() {
        let mut m = Machine::new(120.0, 0.001);
        m.pulses(200);
        m.bpm = 140.0;
        m.pulses(24);
        assert!((m.ear.bpm - 140.0).abs() < 0.5, "{}", m.ear.bpm);
        m.pulses(72);
        assert_eq!(m.ear.bpm, 140.0);
        // Turned slowly, its beat is never lost.
        m.ear.hear(m.moment(m.at), &[0xfa]);
        let mut beats = 0.0;
        for _ in 0..600 {
            m.bpm -= 0.05;
            m.pulses(1);
            beats += 1.0 / 24.0;
            let lead = m.ear.lead(m.moment(m.at)).unwrap();
            let off = (lead.beat.unwrap() - beats) * 60.0 / m.bpm;
            assert!(off.abs() < 0.005, "{} ms", off * 1000.0);
        }
        assert!((m.ear.bpm - m.bpm).abs() < 1.5, "{} {}", m.ear.bpm, m.bpm);
    }

    #[test]
    fn one_late_pulse_moves_nothing() {
        let mut m = Machine::new(120.0, 0.0);
        m.pulses(100);
        let before = m.ear.line.unwrap();
        m.ear.hear(m.moment(m.at + 0.012), &[0xf8]);
        m.at += 60.0 / 120.0 / 24.0;
        m.pulses(20);
        let after = m.ear.line.unwrap();
        assert_eq!(m.ear.bpm, 120.0);
        assert!((after.1 - before.1).abs() < 1e-6);
    }

    #[test]
    fn it_goes_on_from_where_it_was_stopped_or_moved_to() {
        let mut m = Machine::new(120.0, 0.0);
        m.pulses(10);
        assert_eq!(m.ear.lead(m.moment(m.at)).unwrap().beat, None);
        m.ear.hear(m.moment(m.at), &[0xfa]);
        m.pulses(24 * 5 + 7);
        m.ear.hear(m.moment(m.at), &[0xfc]);
        m.pulses(30);
        m.ear.hear(m.moment(m.at), &[0xfb]);
        let on = m.ear.lead(m.moment(m.at)).unwrap().beat.unwrap();
        assert!((on - 5.5).abs() < 1e-6, "{on}");
        m.ear.hear(m.moment(m.at), &[0xfc]);
        // Bar 9 is 128 sixteenth notes in.
        m.ear.hear(m.moment(m.at), &[0xf2, 0, 1]);
        m.ear.hear(m.moment(m.at), &[0xfb]);
        let on = m.ear.lead(m.moment(m.at)).unwrap().beat.unwrap();
        assert!((on - 32.0).abs() < 1e-6, "{on}");
        assert_eq!(
            m.ear.did,
            [
                Did::Start,
                Did::Stop,
                Did::Continue(5.5),
                Did::Stop,
                Did::Seek(32.0),
                Did::Continue(32.0)
            ]
        );
        // Without pulses for a while it has no clock.
        assert!(!m.ear.runs(m.moment(m.at + 1.0)));
    }

    type Heard = Arc<std::sync::Mutex<Vec<Vec<u8>>>>;

    /// A machine that plays, and what it was sent since it was opened.
    fn heard() -> (Vec<Opened>, Heard) {
        let heard = Heard::default();
        let hears = heard.clone();
        let out: Out = Box::new(move |bytes| hears.lock().unwrap().push(bytes.to_vec()));
        let names = |names: &[&str]| names.iter().map(|name| name.to_string()).collect();
        let opened = vec![
            Opened::Out("1".into(), "Bass".into(), out),
            Opened::For(names(&[]), names(&["Bass"])),
        ];
        (opened, heard)
    }

    fn key(status: u8) -> Send {
        Send::Said(Said {
            frame: 0,
            to: "Bass".into(),
            bytes: [status, 60, 100],
            len: 3,
        })
    }

    #[test]
    fn a_key_that_was_still_to_be_pressed_when_messages_were_lost_is_let_go() {
        let (mut ring, taken) = rtrb::RingBuffer::new(8);
        let (tell, opened) = std::sync::mpsc::channel();
        let (changes, heard) = heard();
        changes
            .into_iter()
            .for_each(|change| tell.send(change).unwrap());
        assert!(ring.push((Instant::now(), key(0x90))).is_ok());
        let lost = Arc::new(AtomicBool::new(true));
        let (seen, sends) = (lost.clone(), heard.clone());
        let thread = std::thread::spawn(move || send(taken, &opened, &lost));
        let since = Instant::now();
        while heard
            .lock()
            .unwrap()
            .last()
            .is_none_or(|last| last[..] != [0x80, 60, 0])
        {
            assert!(
                since.elapsed() < Duration::from_secs(10),
                "{:02x?}",
                sends.lock()
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(!seen.load(Ordering::Relaxed));
        drop(ring);
        thread.join().unwrap();
        // It is let go once.
        let offs = heard
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m[0] == 0x80)
            .count();
        assert_eq!(offs, 1);
    }

    #[test]
    fn the_engine_ends_only_when_the_last_key_is_let_go() {
        let mut outs = Outs::start().unwrap();
        let (changes, heard) = heard();
        changes
            .into_iter()
            .for_each(|change| outs.opened.send(change).unwrap());
        let soon = Instant::now() + Duration::from_millis(50);
        assert!(outs.ring.as_mut().unwrap().push((soon, key(0x90))).is_ok());
        drop(outs);
        let heard = heard.lock().unwrap();
        assert_eq!(
            heard[heard.len() - 2..],
            [vec![0x90, 60, 100], vec![0x80, 60, 0]]
        );
    }
}
