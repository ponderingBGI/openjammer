//! Following another clock.
//!
//! Something outside the patch may have a beat and a tempo that others play
//! to: a session of Ableton Link, a drum machine. While a transport follows
//! it, the tempo is that clock's, play and a seek wait for its bar, and the
//! playhead is kept on its beat.
//!
//! No two clocks run alike. The sound card's frames are not quite as long as
//! the other computer thinks, by some millionths, so the playhead is moved on
//! or back by a part of a frame in each block. The tempo stays the number the
//! clock says, and whoever plays recorded sound is told the part
//! ([`crate::Sink::ran`]), so that nothing skips.

use crate::tempo::Map;
use crate::{Command, Motion, Settings, Sink, Transport, OUT_CLICK};

/// Where the clock a transport follows is, on the first frame of a block.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Lead {
    /// Its tempo.
    pub bpm: f64,
    /// Its beat when that frame is heard, counted so that a bar of any
    /// length begins where this is a whole number of bars. `None` while it
    /// has a tempo and stands still, as a drum machine nobody started: then
    /// play, stop and a seek are the transport's own.
    pub beat: Option<f64>,
}

/// In seconds: how far the playhead may be off before it jumps rather than
/// catches up.
const JUMP: f64 = 0.02;
/// In seconds: how long the clock has to be elsewhere before it is believed.
/// When the sound card is asked for sound a moment late, it only seems so.
const SURE: f64 = 0.1;
/// In seconds: the time over which what is said of the clock is evened out,
/// and that in which the playhead catches up.
const EVEN: f64 = 0.25;
/// The most the playhead runs faster or slower to catch up.
const PULL: f64 = 0.01;
/// In beats: how late a start may be and still be this one, not the next bar's.
const LATE: f64 = 0.25;
/// In beats: what counts as the same place.
const HAIR: f64 = 1e-3;

/// A tempo on its way to another, asked of the clock step by step.
#[derive(Debug, Clone, Copy)]
struct Glide {
    now: f64,
    to: f64,
    beats: f64,
}

/// What a transport keeps while it follows a clock.
#[derive(Debug, Clone)]
pub(crate) struct Led {
    /// What was last said of the clock; `None` once it is to be let go.
    lead: Option<Lead>,
    /// The tempo the map was made with; not a number before the first block.
    bpm: f64,
    /// The clock's beat on the first frame of this block, evened out.
    beat: f64,
    /// Frames of the block that ran last, and for how many frames the clock
    /// has seemed to be elsewhere.
    frames: usize,
    elsewhere: usize,
    /// The clock's beat less the playhead's, but for whole bars: 0 after a
    /// start on a bar, something else once a loop of an odd length went round.
    apart: f64,
    /// How far past its frame the playhead is, from -0.5 to 0.5 of a frame.
    between: f64,
    /// A place to go to, and the beat of the clock to go on.
    jump: Option<(f64, f64)>,
    glide: Option<Glide>,
    wish: Option<f64>,
}

impl Led {
    fn new(lead: Option<Lead>) -> Led {
        Led {
            lead,
            bpm: f64::NAN,
            beat: lead.and_then(|lead| lead.beat).unwrap_or_default(),
            frames: 0,
            elsewhere: 0,
            apart: 0.0,
            between: 0.0,
            jump: None,
            glide: None,
            wish: None,
        }
    }

    /// The same clock, for a transport that starts anew at another rate.
    pub(crate) fn anew(self) -> Led {
        Led::new(self.lead)
    }

    /// How far past its frame the playhead is, in frames.
    pub(crate) fn between(&self) -> f64 {
        self.between
    }

    /// It does not go where a seek asked it to go. Whether one did.
    pub(crate) fn stays(&mut self) -> bool {
        self.jump.take().is_some()
    }

    /// The playhead was put so many beats back, and the clock went on.
    pub(crate) fn went(&mut self, back: f64) {
        self.apart += back;
    }
}

fn wrap(beats: f64, bar: f64) -> f64 {
    beats - (beats / bar).round() * bar
}

/// The first beat from `from` on, or a hair before it, that is at `phase` of
/// a bar.
fn first_at(phase: f64, from: f64, bar: f64) -> f64 {
    from - HAIR + (phase - from + HAIR).rem_euclid(bar)
}

/// How far into its bars `beat` is, counted from where its meter began, and
/// how long a bar is there.
fn phase(map: &Map, beat: f64) -> (f64, f64) {
    let meter = map.meter_at(beat);
    (beat - meter.beat, meter.bar_len())
}

impl Transport {
    /// Follow a clock from the next block on, or, with `None`, go on alone at
    /// the tempo it has now.
    pub fn lead(&mut self, lead: Option<Lead>) {
        match (&mut self.led, lead) {
            (Some(led), lead) => {
                let beat = |lead: Option<Lead>| lead.and_then(|lead| lead.beat);
                if let (None, Some(beat)) = (beat(led.lead), beat(lead)) {
                    // It starts: nothing before it tells where it is.
                    (led.beat, led.frames, led.elsewhere) = (beat, 0, 0);
                    (led.jump, led.apart) = (None, 0.0);
                }
                led.lead = lead;
            }
            (None, None) => {}
            (None, lead) => self.led = Some(Led::new(lead)),
        }
    }

    /// Another transport follows the clock from now on.
    pub(crate) fn let_go(&mut self) {
        self.lead(None);
    }

    /// The tempo it would like the clock it follows to have, said once: what
    /// its input was changed to, or the next step of a glide there.
    pub fn wish(&mut self) -> Option<f64> {
        self.led.as_mut()?.wish.take()
    }

    /// Beats a frame at the clock's tempo.
    fn step(&self, bpm: f64) -> f64 {
        bpm / (60.0 * self.map.rate())
    }

    /// Take the clock's tempo in, at the start of a block, in place of the
    /// inputs' and of a map's.
    pub(crate) fn take_lead(&mut self, settings: &mut Settings) {
        let Some(led) = &mut self.led else { return };
        let at = self.map.beat_at(self.frame as f64);
        let Some(lead) = led.lead else {
            // Alone again. A map it was given takes over where the playhead
            // is; without one, the tempo stays as it is.
            self.led = None;
            if let Motion::Waiting { .. } = self.motion {
                self.motion = Motion::Playing;
                self.place();
            }
            if self.given_meters && settings.map.as_ref().is_none_or(|map| map.is_empty()) {
                self.given_meters = false;
                self.map.set_meter(at, settings.per_bar, settings.unit);
                self.retime(false);
            }
            self.news = 2;
            return;
        };
        settings.map = None;
        if lead.bpm == led.bpm && !self.given {
            return;
        }
        led.bpm = lead.bpm;
        let owed = self
            .next
            .is_some_and(|tick| self.map.frame_at(tick.at) < self.frame);
        if self.given {
            let mut map = Map::constant(self.map.rate(), lead.bpm, 4, 4);
            map.take_meters(&self.map);
            self.map = map;
            self.given = false;
        }
        // The text it was given is read again when the clock is gone.
        self.text = None;
        self.waiting = None;
        self.map.anchor(at, self.frame, lead.bpm, lead.bpm, 0.0);
        self.retime(owed);
        self.news = self.news.max(1);
    }

    /// The tempo input was changed, maybe: the clock is asked for it.
    pub(crate) fn wish_for(&mut self, settings: &Settings) {
        let rolls = self.motion == Motion::Playing;
        let changed = settings.bpm != self.seen.bpm && self.begun;
        let Some(led) = self.led.as_mut().filter(|led| changed && led.frames > 0) else {
            return;
        };
        let (to, beats) = (settings.bpm as f64, settings.ramp as f64);
        led.glide = (beats > 0.0 && rolls).then_some(Glide {
            now: led.bpm,
            to,
            beats,
        });
        if led.glide.is_none() {
            led.wish = Some(to);
        }
    }

    /// Bring the playhead to where the clock is, at the start of a block of
    /// `frames` frames.
    pub(crate) fn keep_up(&mut self, frames: usize) {
        let Some(led) = &self.led else { return };
        let Some(Lead {
            bpm,
            beat: Some(said),
        }) = led.lead
        else {
            return;
        };
        let (rate, step) = (self.map.rate(), self.step(bpm));
        let at = self.position();
        let (place, bar) = phase(&self.map, at);
        let playing = self.motion == Motion::Playing;
        let Some(led) = &mut self.led else { return };

        // The clock, evened out: it went on by the block before.
        led.beat += led.frames as f64 * step;
        let off = said - led.beat;
        if off.abs() < JUMP * rate * step {
            led.elsewhere = 0;
            led.beat += off * (led.frames as f64 / (EVEN * rate)).min(1.0);
        } else {
            led.elsewhere += led.frames;
            if led.elsewhere as f64 >= SURE * rate {
                led.elsewhere = 0;
                led.beat = said;
            }
        }
        led.frames = frames;
        let beat = led.beat;

        if let (Some(glide), true) = (&mut led.glide, playing) {
            let passed = frames as f64 * step;
            glide.now += (glide.to - glide.now) * (passed / glide.beats).min(1.0);
            glide.beats -= passed;
            led.wish = Some(glide.now);
            if glide.beats <= 0.0 {
                led.glide = None;
            }
        }

        // What waits for a beat the clock no longer comes to waits for another.
        let astray = |until: f64, bars: f64| {
            let left = until - beat;
            left < -LATE || left > bar * (bars + 1.0) + HAIR
        };
        if let Some((to, until)) = led.jump {
            if astray(until, 0.0) {
                let (phase, bar) = phase(&self.map, to);
                led.jump = Some((to, first_at(phase, beat, bar)));
            }
        }
        if let Motion::Waiting { until, clicks } = self.motion {
            let bars = clicks as f64 * self.map.meter_at(at).beat_len() / bar;
            if astray(until, bars) {
                self.wait_from(beat, at);
            }
            return;
        }
        if !playing {
            return;
        }

        // The playhead: a little faster or slower, or elsewhere at once.
        let off = wrap(beat - led.apart - place, bar) - led.between * step;
        if off.abs() > JUMP * rate * step {
            let there = at + off;
            let there = there + if there < 0.0 { bar } else { 0.0 };
            led.between = 0.0;
            let goes = self.goes;
            self.seek(there);
            self.goes = goes;
            return;
        }
        let most = PULL * frames as f64;
        let pull = off / step * frames as f64 / (EVEN * rate);
        led.between += pull.clamp(-most, most);
        let whole = led.between.round();
        led.between -= whole;
        self.frame += whole as i64;
    }

    /// Play from `at` on the clock's next bar from its beat `from` on.
    fn wait_from(&mut self, from: f64, at: f64) {
        let meter = self.map.meter_at(at);
        let (place, bar) = phase(&self.map, at);
        let bars = self.seen.count_in;
        self.motion = Motion::Waiting {
            until: first_at(place, from, bar) + bars as f64 * bar,
            clicks: bars as i64 * meter.per_bar as i64,
        };
    }

    /// A command that goes another way while it follows a clock. Whether it
    /// was one.
    pub(crate) fn apply_led(&mut self, command: Command, at: f64) -> bool {
        let Some(led) = &mut self.led else {
            return false;
        };
        if led.lead.is_some_and(|lead| lead.beat.is_none()) && command != Command::Retune {
            return false;
        }
        match (command, self.motion) {
            (Command::Play | Command::PlayOn(_), Motion::Stopped | Motion::Paused) => {
                let from = match command {
                    // Another program played, a moment ago or in a moment.
                    Command::PlayOn(beat) if (beat - led.beat).abs() < LATE => beat,
                    _ => led.beat,
                };
                self.origin = at;
                self.place();
                self.wait_from(from, at);
            }
            (Command::Seek(to), Motion::Playing) => {
                let (place, bar) = phase(&self.map, to);
                led.jump = Some((to, first_at(place, led.beat, bar)));
                self.goes = None;
            }
            (Command::Seek(to), Motion::Waiting { .. }) => {
                let beat = led.beat;
                self.seek(to);
                self.origin = self.position();
                self.wait_from(beat, self.origin);
            }
            // It has not begun: the round begins on the clock's next bar.
            (Command::Round(from, ..), Motion::Waiting { .. }) => {
                let beat = led.beat;
                self.seek(from);
                self.origin = self.position();
                self.wait_from(beat, self.origin);
            }
            (Command::Retune, _) => {
                led.glide = None;
                led.wish = Some(self.seen.bpm as f64);
            }
            (Command::Stop | Command::Pause, _) => {
                led.jump = None;
                return false;
            }
            _ => return false,
        }
        true
    }

    /// The place to go to in frames `t` to `end` of the block, and the frame
    /// to go on.
    pub(crate) fn jump_due(&self, t: usize, end: usize) -> Option<(f64, usize)> {
        let led = self.led.as_ref()?;
        let (to, until) = led.jump?;
        let on = ((until - led.beat) / self.step(led.bpm))
            .round()
            .max(t as f64);
        (on < end as f64).then_some((to, on as usize))
    }

    /// Go there: it is on the clock's bar.
    pub(crate) fn jump(&mut self, to: f64) {
        if let Some(led) = &mut self.led {
            (led.jump, led.apart, led.between) = (None, 0.0, 0.0);
        }
        self.seek(to);
    }

    /// Wait through frames `t` to `end`, or to the one it starts on. Returns
    /// where it got to.
    pub(crate) fn wait(
        &mut self,
        until: f64,
        clicks: i64,
        t: usize,
        end: usize,
        sink: &mut dyn Sink,
    ) -> usize {
        let Some(led) = &self.led else { return end };
        let step = self.step(led.bpm);
        let beat = led.beat;
        let start = (until - beat) / step;
        let on = start.round().max(t as f64);
        let stop = on.min(end as f64) as usize;
        let meter = self.map.meter_at(self.position());
        let long = meter.beat_len();
        // The click counts down to the bar it starts on.
        let first = (((until - beat - t as f64 * step) / long).ceil() as i64).min(clicks);
        for k in (1..=first).rev() {
            let frame = ((until - k as f64 * long - beat) / step).round();
            if frame >= stop as f64 {
                break;
            }
            if frame >= t as f64 && self.room > 0 {
                let of = meter.per_bar as i64;
                sink.trigger(OUT_CLICK, frame as usize, (of - (k - 1) % of) as f32);
                self.room -= 1;
            }
        }
        for frame in t..stop {
            let beats = (beat + frame as f64 * step - until) / long;
            sink.phase(frame, (beats - beats.floor()) as f32);
        }
        if on < end as f64 {
            self.motion = Motion::Playing;
            self.place();
            self.news = 2;
            if let Some(led) = &mut self.led {
                led.apart = 0.0;
                led.between = (on - start).clamp(-0.5, 0.5);
            }
        }
        stop
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{OUT_BAR, OUT_BEAT};

    const RATE: f64 = 48_000.0;
    const BLOCK: usize = 64;

    /// Another program's clock, and a transport that follows it on a sound
    /// card whose second is `slow` longer than that program's.
    struct Both {
        t: Transport,
        s: Settings,
        slow: f64,
        bpm: f64,
        /// The clock's beat on the first frame of the next block.
        beat: f64,
        /// How far off what is said of it is, in seconds, block after block.
        shaky: f64,
        blocks: usize,
        heard: Heard,
    }

    #[derive(Default)]
    struct Heard {
        /// The clock's beat and a frame's worth of it in the block being run.
        beat: f64,
        step: f64,
        /// The number of each beat, and the clock's beat as it was given.
        beats: Vec<(f32, f64)>,
        bars: Vec<(f32, f64)>,
        clicks: Vec<(f32, f64)>,
        /// Where each stretch began, exactly, how long it was, and whether
        /// the playhead was put there.
        ran: Vec<(f64, usize, bool)>,
        jumps: usize,
    }

    impl Sink for Heard {
        fn trigger(&mut self, out: usize, frame: usize, value: f32) {
            let at = (value, self.beat + frame as f64 * self.step);
            match out {
                OUT_BEAT => self.beats.push(at),
                OUT_BAR => self.bars.push(at),
                _ => self.clicks.push(at),
            }
        }
        fn phase(&mut self, _: usize, _: f32) {}
        fn ran(&mut self, _: usize, _: &Map, from: i64, n: usize, moved: bool, between: f64) {
            self.ran.push((from as f64 + between, n, moved));
            self.jumps += usize::from(moved);
        }
    }

    impl Both {
        fn new(bpm: f64, own: f32) -> Both {
            Both {
                t: Transport::new(RATE),
                s: Settings {
                    bpm: own,
                    per_bar: 4,
                    unit: 4,
                    ..Settings::default()
                },
                slow: 0.0,
                bpm,
                beat: 100.3,
                shaky: 0.0,
                blocks: 0,
                heard: Heard::default(),
            }
        }

        fn run(&mut self, seconds: f64) {
            for _ in 0..(seconds * RATE / BLOCK as f64) as usize {
                let step = self.bpm / 60.0 / RATE * (1.0 + self.slow);
                self.blocks += 1;
                let shake = ((self.blocks * 7919) % 101) as f64 / 50.0 - 1.0;
                self.t.lead(Some(Lead {
                    bpm: self.bpm,
                    beat: Some(self.beat + shake * self.shaky * self.bpm / 60.0),
                }));
                (self.heard.beat, self.heard.step) = (self.beat, step);
                self.t.block(self.s.clone(), &[], BLOCK, &mut self.heard);
                self.beat += BLOCK as f64 * step;
            }
        }

        /// The furthest a beat of the last given fell from the clock's, in
        /// milliseconds; each has to be the one of that number.
        fn furthest(&self, last: usize) -> f64 {
            let beats = &self.heard.beats[self.heard.beats.len() - last..];
            let off = beats.iter().map(|(n, at)| {
                let off = wrap(at - (*n as f64 - 1.0), 4.0);
                off.abs() * 60_000.0 / self.bpm
            });
            off.fold(0.0, f64::max)
        }
    }

    #[test]
    fn play_waits_for_the_bar_and_stays_on_the_beat() {
        // A card that is 100 millionths off and a clock said a millisecond
        // wrong either way: over a minute the beats stay within a quarter of
        // a millisecond, and nothing jumps.
        let mut both = Both::new(126.0, 90.0);
        (both.slow, both.shaky) = (1e-4, 1e-3);
        both.run(0.5);
        both.t.ask(Command::Play).unwrap();
        both.run(0.01);
        assert_eq!(both.t.motion().word(), "waiting");
        both.run(60.0);
        let (first, at) = both.heard.bars[0];
        assert_eq!(first, 1.0);
        assert!((at - 104.0).abs() < 1e-3, "{at}");
        assert_eq!(both.heard.beats.len(), 124);
        assert!(both.furthest(120) < 0.25, "{} ms", both.furthest(120));
        assert_eq!(both.heard.jumps, 1);
        assert_eq!(both.t.bpm(), 126.0);
        // Read exactly, the playhead never went more than a hundredth of a
        // frame a frame off its course.
        for pair in both.heard.ran.windows(2) {
            let went = pair[1].0 - pair[0].0 - pair[0].1 as f64;
            assert!(went.abs() <= 0.65, "{went}");
        }
    }

    #[test]
    fn it_starts_in_the_middle_of_a_bar_where_it_stands_there() {
        let mut both = Both::new(120.0, 120.0);
        both.t.ask(Command::Seek(6.0)).unwrap();
        both.t.ask(Command::Play).unwrap();
        both.run(3.0);
        // Beat 6 is the third of its bar, and so is the clock's 102nd.
        let (beat, at) = both.heard.beats[0];
        assert_eq!(beat, 3.0);
        assert!((at - 102.0).abs() < 1e-3, "{at}");
    }

    #[test]
    fn another_part_comes_next_and_the_clock_is_still_kept_to() {
        let mut both = Both::new(120.0, 120.0);
        (both.slow, both.shaky) = (1e-4, 1e-3);
        both.t.ask(Command::Play).unwrap();
        both.run(5.0);
        both.t.ask(Command::SeekAt(32.0, 8.0)).unwrap();
        both.run(20.0);
        let ninth = both.heard.bars.iter().position(|bar| bar.0 == 9.0);
        let ninth = ninth.expect("it went there");
        // On the clock's bar, two bars after the first, and on from there.
        let (first, on) = (both.heard.bars[0].1, both.heard.bars[ninth].1);
        assert!((on - first - 8.0).abs() < 1e-3, "{first} {on}");
        assert_eq!(both.heard.bars[ninth + 1].0, 10.0);
        assert!(both.furthest(8) < 0.5, "{} ms", both.furthest(8));
        assert_eq!(both.heard.jumps, 2);
    }

    #[test]
    fn a_count_in_is_the_bar_before_the_one_it_starts_on() {
        let mut both = Both::new(120.0, 120.0);
        both.s.count_in = 1;
        both.t.ask(Command::Play).unwrap();
        both.run(6.0);
        let clicks: Vec<f32> = both.heard.clicks.iter().take(4).map(|c| c.0).collect();
        assert_eq!(clicks, [1.0, 2.0, 3.0, 4.0]);
        assert!((both.heard.clicks[0].1 - 104.0).abs() < 1e-3);
        assert!((both.heard.beats[0].1 - 108.0).abs() < 1e-3);
    }

    #[test]
    fn a_tempo_changed_by_the_clock_is_followed_without_a_jump() {
        let mut both = Both::new(120.0, 120.0);
        both.t.ask(Command::Play).unwrap();
        both.run(5.0);
        for step in 1..=40 {
            both.bpm = 120.0 + step as f64 * 0.5;
            both.run(0.05);
        }
        both.run(5.0);
        assert_eq!(both.t.bpm(), 140.0);
        assert_eq!(both.heard.jumps, 1);
        assert!(both.furthest(8) < 0.1, "{} ms", both.furthest(8));
    }

    #[test]
    fn a_patch_that_plays_already_joins_on_the_nearest_beat_of_the_bar() {
        let mut t = Transport::new(RATE);
        let mut both = Both::new(120.0, 100.0);
        t.ask(Command::Play).unwrap();
        for _ in 0..2_000 {
            t.block(both.s.clone(), &[], BLOCK, &mut Heard::default());
        }
        let before = t.position();
        both.t = t;
        both.run(3.0);
        assert!(both.furthest(5) < 0.1, "{} ms", both.furthest(5));
        assert!((both.t.position() - before - 6.0).abs() <= 2.0);
        // Alone again it goes on where it is, at the tempo it has.
        let at = both.t.position();
        both.t.lead(None);
        both.t
            .block(both.s.clone(), &[], BLOCK, &mut Heard::default());
        assert_eq!(both.t.bpm(), 120.0);
        assert!((both.t.position() - at).abs() < 0.01);
        assert_eq!(both.t.motion(), Motion::Playing);
    }

    #[test]
    fn a_loop_of_an_odd_length_goes_round_and_a_seek_waits_for_the_bar() {
        let mut both = Both::new(120.0, 120.0);
        both.slow = -1e-4;
        both.s.looped = Some((0.0, 3.0));
        both.t.ask(Command::Play).unwrap();
        both.run(20.0);
        // Every third beat is the first of its loop, on the clock's beat.
        for (i, (beat, at)) in both.heard.beats.iter().enumerate() {
            assert_eq!(*beat as usize, i % 3 + 1);
            assert!((at - 104.0 - i as f64).abs() < 1e-3, "{i} at {at}");
        }
        both.s.looped = None;
        let jumps = both.heard.jumps;
        both.t.ask(Command::Seek(32.0)).unwrap();
        both.run(3.0);
        assert_eq!(both.heard.jumps, jumps + 1);
        assert_eq!(both.heard.bars.last().unwrap().0, 9.0);
        assert!(both.furthest(2) < 0.1);
    }

    #[test]
    fn a_loop_closed_by_hand_begins_on_the_clocks_bar_and_stays_on_its_beat() {
        // Two bars played by hand while it stood, and the loop closed a
        // little after they were over.
        let mut both = Both::new(120.0, 120.0);
        both.slow = -1e-4;
        both.s.looped = Some((8.0, 16.0));
        for command in [
            Command::Seek(16.2),
            Command::Play,
            Command::Round(8.0, 16.0, true),
        ] {
            both.t.ask(command).unwrap();
        }
        both.run(12.0);
        let (first, at) = both.heard.bars[0];
        assert_eq!(first, 3.0);
        assert!((at / 4.0 - (at / 4.0).round()).abs() < 1e-3, "bar at {at}");
        assert!(
            both.heard.ran.iter().all(|(_, frames, _)| *frames > 0),
            "nothing is late"
        );
        // Closed while it plays, after its end: by whole rounds, on the beat.
        let mut both = Both::new(120.0, 120.0);
        both.t.ask(Command::Play).unwrap();
        both.run(9.0);
        both.s.looped = Some((0.0, 3.0));
        both.t.ask(Command::Round(0.0, 3.0, false)).unwrap();
        both.run(8.0);
        for (beat, at) in &both.heard.beats {
            assert!((at - at.round()).abs() < 1e-3, "beat {beat} at {at}");
        }
        assert!(both.t.position() < 3.0);
    }

    #[test]
    fn a_tempo_set_here_is_asked_of_the_clock_and_never_taken_alone() {
        let mut both = Both::new(120.0, 97.0);
        both.run(0.1);
        assert_eq!(both.t.wish(), None);
        both.s.bpm = 130.0;
        both.run(0.01);
        assert_eq!(both.t.wish(), Some(130.0));
        assert_eq!(both.t.wish(), None);
        assert_eq!(both.t.bpm(), 120.0);
        // A glide is asked for step by step, while it plays.
        both.t.ask(Command::Play).unwrap();
        both.run(3.0);
        (both.s.bpm, both.s.ramp) = (140.0, 4.0);
        let mut wishes = Vec::new();
        for _ in 0..2_000 {
            both.run(0.0014);
            if let Some(wish) = both.t.wish() {
                wishes.push(wish);
                both.bpm = wish;
            }
        }
        assert!(wishes.len() > 1_000);
        assert!(wishes.windows(2).all(|w| w[0] <= w[1]));
        assert_eq!(wishes.last(), Some(&140.0));
        assert_eq!(both.heard.jumps, 1);
        // The one it has already, said again.
        both.t.ask(Command::Retune).unwrap();
        both.run(0.01);
        assert_eq!(both.t.wish(), Some(140.0));
    }

    #[test]
    fn a_map_of_tempos_waits_until_the_clock_is_gone() {
        let map = "tempo 0 90\ntempo 8 60\nmeter 0 3/4";
        let mut both = Both::new(120.0, 100.0);
        both.s.map = Some(map.as_bytes().into());
        both.t
            .block(both.s.clone(), &[], BLOCK, &mut Heard::default());
        assert_eq!(both.t.bpm(), 90.0);
        both.t.ask(Command::Play).unwrap();
        both.run(4.0);
        assert_eq!(both.t.bpm(), 120.0);
        // Its meters hold: the bar it waited for is one of three beats.
        assert!((both.heard.bars[0].1 - 102.0).abs() < 1e-3);
        both.t.lead(None);
        both.t
            .block(both.s.clone(), &[], BLOCK, &mut Heard::default());
        assert_eq!(both.t.bpm(), 90.0);
    }

    #[test]
    fn a_clock_that_seems_elsewhere_for_a_moment_moves_nothing() {
        let mut both = Both::new(120.0, 120.0);
        both.t.ask(Command::Play).unwrap();
        both.run(3.0);
        // The card was late by 60 ms once.
        both.beat += 0.12;
        both.run(0.05);
        both.beat -= 0.12;
        both.run(1.0);
        assert_eq!(both.heard.jumps, 1);
        // The clock did go elsewhere: so does the playhead, once.
        both.beat += 1.5;
        both.run(3.0);
        assert_eq!(both.heard.jumps, 2);
        assert!(both.furthest(4) < 0.1, "{} ms", both.furthest(4));
    }

    #[test]
    fn it_starts_with_another_program_that_said_when() {
        // It is told 5 ms after that program's first beat, and plays from
        // its own, whole, catching up at once.
        let mut both = Both::new(120.0, 120.0);
        both.beat = 104.01;
        both.t.ask(Command::PlayOn(104.0)).unwrap();
        both.run(2.0);
        assert_eq!(both.heard.beats[0].0, 1.0);
        assert!((both.heard.beats[0].1 - 104.01).abs() < 2e-3);
        assert!(both.furthest(1) < 0.1, "{} ms", both.furthest(1));
    }
    #[test]
    fn a_clock_that_stands_still_gives_its_tempo_alone() {
        let mut both = Both::new(120.0, 97.0);
        let still = |both: &mut Both, blocks: usize| {
            for _ in 0..blocks {
                (both.t).lead(Some(Lead {
                    bpm: 133.0,
                    beat: None,
                }));
                (both.t).block(both.s.clone(), &[], BLOCK, &mut both.heard);
            }
        };
        still(&mut both, 100);
        assert_eq!(both.t.bpm(), 133.0);
        // Play is at once, and so is a seek.
        both.t.ask(Command::Play).unwrap();
        still(&mut both, 1);
        assert_eq!(both.t.motion(), Motion::Playing);
        both.t.ask(Command::Seek(17.0)).unwrap();
        still(&mut both, 1);
        assert!((both.t.position() - 17.0).abs() < 0.01);
        // It starts: what plays goes to its beat at once.
        both.bpm = 133.0;
        both.beat = 0.0;
        both.run(3.0);
        assert!(both.furthest(5) < 0.1, "{} ms", both.furthest(5));
        // And from a stop, play is on its first beat, wherever it was before.
        both.t.ask(Command::Stop).unwrap();
        still(&mut both, 10);
        both.t.ask(Command::Stop).unwrap();
        still(&mut both, 10);
        both.heard.beats.clear();
        both.beat = -0.04;
        both.t.ask(Command::PlayOn(0.0)).unwrap();
        both.run(2.0);
        let (beat, at) = both.heard.beats[0];
        assert_eq!(beat, 1.0);
        assert!(at.abs() < 1e-3, "{at}");
    }
}
