//! Playing in time with drum machines and synthesizers, over MIDI's clock.
//!
//! A machine sends 24 pulses in every beat, and says when it starts, stops
//! and where in its song it is. One that leads has the patch's first
//! `ctl.transport` follow it ([`Lead`]): [`Ear`] makes its tempo and its beat
//! out of the moments its pulses came. One that follows is sent the
//! transport's pulses ([`Pulse`]), each at the moment the sound made with it
//! is heard, by a thread of its own.
//!
//! Which machines these are is this computer's business, not the patch's: it
//! is not written to the patch and is not in undo. They are known by name, so
//! one that is pulled out goes on when it is back.

use crate::midi::{plain, Midi, Opened, Out};
use crate::transport::{Command, Lead, Motion, Pulse, Pulses, Transport, PER_BEAT};
use oj_core::Const;
use oj_wire::first;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::mpsc::{Receiver, Sender};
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
/// Pulses on their way to the thread that sends them.
const RING: usize = 1024;
/// How long that thread sleeps when it has nothing to send.
const REST: Duration = Duration::from_millis(200);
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
    /// Whether the transport follows the machine that leads now.
    leads: bool,
    /// Whether the machine paused the transport, which then begins anew when
    /// it does.
    paused: bool,
    sender: Option<Outs>,
    /// When the block to come is heard, evened out.
    due: Option<Instant>,
}

struct Outs {
    pulses: rtrb::Producer<(Instant, Pulse)>,
    opened: Sender<Opened>,
    thread: std::thread::Thread,
}

impl Clock {
    /// Whether there is anything to do for a block.
    pub fn works(&self) -> bool {
        self.leads || self.from.is_some() || !self.to.is_empty()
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
        if !changed {
            return;
        }
        if self.sender.is_none() {
            self.sender = Outs::start();
        }
        let opened = self.sender.as_ref().map(|outs| outs.opened.clone());
        midi.open(self.to.clone(), opened);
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
    /// its pulses.
    pub fn after(&mut self, heard: Instant, frames: usize, rate: f64, pulses: Option<&Pulses>) {
        let (Some(outs), Some(pulses)) = (&mut self.sender, pulses) else {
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
        for (frame, pulse) in &pulses.said {
            // A thread that is far behind is not waited for.
            let _ = outs.pulses.push((after(due, *frame as f64 / rate), *pulse));
        }
        if !pulses.said.is_empty() {
            outs.thread.unpark();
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
        let (pulses, taken) = rtrb::RingBuffer::new(RING);
        let (opened, outs) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("oj clock".into())
            .spawn(move || {
                first::come_first(first::Carries::Blocks);
                send(taken, &outs);
            })
            .ok()?;
        Some(Outs {
            pulses,
            opened,
            thread: thread.thread().clone(),
        })
    }
}

/// One machine that follows, and whether it plays.
struct Machine {
    id: String,
    out: Out,
    plays: bool,
}

impl Machine {
    fn stop(&mut self) {
        if std::mem::take(&mut self.plays) {
            (self.out)(&[0xfc]);
        }
    }
}

/// Send each pulse at its moment, to every machine that is open, until the
/// engine lets go of the other end of the ring.
fn send(mut pulses: rtrb::Consumer<(Instant, Pulse)>, opened: &Receiver<Opened>) {
    let mut machines: Vec<Machine> = Vec::new();
    loop {
        for change in opened.try_iter() {
            match change {
                Opened::Out(id, out) => machines.push(Machine {
                    id,
                    out,
                    plays: false,
                }),
                Opened::Gone(id) => machines.retain_mut(|machine| {
                    if machine.id == id {
                        machine.stop();
                    }
                    machine.id != id
                }),
            }
        }
        let Ok(&(at, pulse)) = pulses.peek() else {
            if pulses.is_abandoned() {
                break;
            }
            std::thread::park_timeout(REST);
            continue;
        };
        let starts = matches!(pulse, Pulse::Tick(Some(_))) && machines.iter().any(|m| !m.plays);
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
        match pulse {
            Pulse::Stop => machines.iter_mut().for_each(Machine::stop),
            Pulse::Tick(place) => {
                if let Some(place) = place.filter(|_| starts) {
                    let still = machines.iter_mut().filter(|machine| !machine.plays);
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
                machines.iter_mut().for_each(|m| (m.out)(&[0xf8]));
            }
        }
        let _ = pulses.pop();
    }
    machines.iter_mut().for_each(Machine::stop);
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
}
