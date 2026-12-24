//! What a speaker played last: every sample of the last minute, how loud it
//! was along the way, and where the bars of the patch's transport began in
//! it, so that what was just heard can be kept though nobody recorded it.
//!
//! It is here, in the core, so that the `oj` host and a page that runs the
//! core keep the same samples of the same sound. Frames are counted from
//! when the speaker came. The memory is made once, before a block writes to
//! it, and a block copies its sound in and does nothing else.

use alloc::collections::VecDeque;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::{self, Write};

use crate::{Io, Step};

/// How much is held, in seconds.
pub const SECONDS: f32 = 60.0;
/// The most speakers of a patch that are held: a minute of one takes about
/// 23 MB at 48 kHz, and a song may have a speaker for each of a hundred
/// tracks, which is more than the memory of a page can be.
pub const SPEAKERS: usize = 8;
/// The channels held: a sound of one channel is on both, as a speaker plays it.
pub const SIDES: usize = 2;
/// How many frames one point of the drawing stands for.
pub const POINT: usize = 1024;
/// The most frames copied out at a time ([`Past::piece`]).
pub const PIECE: usize = 8192;

/// Frames held past what is said to be there, so that what was asked for is
/// still whole while it is copied out a piece at a time and the sound goes on.
const SPARE: usize = 2 * PIECE;
/// The most bar lines held: a minute of bars of a quarter of a second.
const LINES: usize = 256;
/// Quieter than this is silence: -50 dB.
const QUIET: f32 = 0.003_162_277_7;
/// A silence this long, in seconds, comes between two phrases.
const REST: f32 = 0.7;
/// How long a sound cut out of another takes to come and to go, in seconds.
const FADE: f32 = 0.003;
/// How long the end of a loop takes to go over into its start, in seconds.
const JOIN: f32 = 0.005;

/// Where a bar began.
#[derive(Clone, Copy)]
struct Line {
    frame: u64,
    /// How long a bar is at the tempo there, in frames.
    long: f32,
}

/// A stretch of what was played, to be copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cut {
    /// Its first frame.
    pub from: u64,
    /// The frame after its last.
    pub to: u64,
    /// It goes round: its end goes over into its start.
    pub round: bool,
}

impl Cut {
    /// How many frames it is long.
    pub fn frames(&self) -> usize {
        self.to.saturating_sub(self.from) as usize
    }
}

/// Which stretch to keep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Which {
    /// The last whole bars, up to the last bar line.
    Bars(usize),
    /// From the last silence to where the sound ends.
    Phrase,
    /// From one frame to another.
    Between(u64, u64),
}

impl Which {
    /// The words that ask for it: `bars <n>`, `phrase` or `<from> <to>`.
    pub fn parse(words: &[&str]) -> Option<Which> {
        match words {
            ["phrase"] => Some(Which::Phrase),
            ["bars", n] => n.parse().ok().filter(|n| *n > 0).map(Which::Bars),
            [from, to] => Some(Which::Between(from.parse().ok()?, to.parse().ok()?)),
            _ => None,
        }
    }

    /// How many bars it is; none for a phrase or a part.
    pub fn bars(&self) -> usize {
        match self {
            Which::Bars(n) => *n,
            Which::Phrase | Which::Between(..) => 0,
        }
    }
}

/// Why a stretch cannot be kept. It is worded where a request is answered:
/// a block that is asked for one makes no text.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refused {
    /// From this frame to that is no stretch of what was played, which is
    /// from the third to the fourth.
    NoStretch(u64, u64, u64, u64),
    /// This frame is no longer there: the first that is.
    Over(u64, u64),
    /// Nothing was heard yet.
    Silent,
    /// So many whole bars were not played yet, only this many.
    Bars(usize, usize),
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refused::NoStretch(from, to, first, next) => write!(
                f,
                "from {from} to {to} is no stretch of what was played, which is from {first} to {next}"
            ),
            Refused::Over(from, first) => write!(
                f,
                "what was played at {from} is no longer there: it begins at {first}"
            ),
            Refused::Silent => f.write_str("nothing was heard yet"),
            Refused::Bars(n, whole) => {
                write!(f, "{n} whole bars were not played yet, only {whole}")
            }
        }
    }
}

/// What its file is called.
impl fmt::Display for Which {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Which::Bars(1) => f.write_str("1-bar"),
            Which::Bars(n) => write!(f, "{n}-bars"),
            Which::Phrase => f.write_str("phrase"),
            Which::Between(..) => f.write_str("part"),
        }
    }
}

/// What one speaker played last.
pub struct Past {
    rate: u32,
    /// The samples, side by side for each frame. It grows into the memory it
    /// was given, and then goes round: frame `n` lies at `n` modulo its length.
    ring: Vec<f32>,
    /// How many frames it has room for.
    room: usize,
    /// The next frame.
    to: u64,
    /// The loudest sample of each [`POINT`] frames, as a ring too.
    points: Vec<f32>,
    lines: VecDeque<Line>,
    /// What was asked for at the speaker's `keep` input.
    asked: Option<Which>,
}

impl Past {
    /// How many frames are held at `rate`, and with the ones to spare.
    fn room(rate: u32) -> usize {
        let held = (SECONDS * rate as f32) as usize + SPARE;
        held.next_multiple_of(POINT)
    }

    /// How many samples of memory the past of a speaker takes at `rate`.
    pub fn samples(rate: u32) -> usize {
        Past::room(rate) * SIDES
    }

    /// Nothing played yet, at `rate`; none where there is no memory for it.
    pub fn new(rate: u32) -> Option<Past> {
        let mut ring = Vec::new();
        ring.try_reserve_exact(Past::samples(rate)).ok()?;
        Some(Past::with(rate, ring))
    }

    /// The same in memory made before, empty and with room for
    /// [`Past::samples`].
    pub fn with(rate: u32, ring: Vec<f32>) -> Past {
        let room = Past::room(rate).min(ring.capacity() / SIDES / POINT * POINT);
        Past {
            rate,
            ring,
            room,
            to: 0,
            points: alloc::vec![0.0; room / POINT],
            lines: VecDeque::with_capacity(LINES),
            asked: None,
        }
    }

    /// The frames a second it was played at.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// The speaker plays a block: its sound before its volume and its mute,
    /// and a press on its `keep`.
    pub fn step(&mut self, step: &Step, io: &Io<'_>) {
        let [input, _volume, _mute, more @ ..] = &step.ins[..] else {
            return;
        };
        let last = (input.channels.max(1) as usize - 1).min(1);
        self.hear(io.channel(input, 0), io.channel(input, last));
        if let [keep, bars] = more {
            if !io.events(keep).is_empty() {
                self.asked = Some(match io.value(bars) as usize {
                    0 => Which::Phrase,
                    n => Which::Bars(n),
                });
            }
        }
    }

    /// The stretch that was asked for at the speaker's `keep` since this was
    /// last called.
    pub fn asked(&mut self) -> Option<Which> {
        self.asked.take()
    }

    /// Take a block of what was played.
    fn hear(&mut self, left: &[f32], right: &[f32]) {
        // A sample that is not a number is silence where it is heard.
        let clean = |sample: f32| if sample.is_finite() { sample } else { 0.0 };
        let (mut left, mut right) = (left, right);
        while !left.is_empty() && !right.is_empty() && self.room > 0 {
            // As far as the next point of the drawing, which is never past
            // the end of the ring.
            let into = (self.to % POINT as u64) as usize;
            let n = left.len().min(right.len()).min(POINT - into);
            let at = (self.to % self.room as u64) as usize * SIDES;
            let pairs = left[..n].iter().zip(&right[..n]);
            let mut peak = 0.0f32;
            if at == self.ring.len() && self.ring.len() < self.room * SIDES {
                for (l, r) in pairs {
                    let (l, r) = (clean(*l), clean(*r));
                    self.ring.extend_from_slice(&[l, r]);
                    peak = peak.max(l.abs()).max(r.abs());
                }
            } else {
                let (held, _) = self.ring[at..at + n * SIDES].as_chunks_mut::<SIDES>();
                for (held, (l, r)) in held.iter_mut().zip(pairs) {
                    let (l, r) = (clean(*l), clean(*r));
                    held.copy_from_slice(&[l, r]);
                    peak = peak.max(l.abs()).max(r.abs());
                }
            }
            let point = (self.to / POINT as u64) as usize % self.points.len();
            let was = if into == 0 { 0.0 } else { self.points[point] };
            self.points[point] = was.max(peak);
            self.to += n as u64;
            (left, right) = (&left[n..], &right[n..]);
        }
    }

    /// A bar began `at` frames into the last block, which had `frames`, and
    /// is `long` frames at the tempo there. A sound that comes late is as
    /// many frames later than its beat: `at` says when it is heard.
    pub fn bar(&mut self, frames: usize, at: usize, long: f32) {
        let frame = self.to.saturating_sub(frames as u64) + at as u64;
        if self.lines.len() == LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(Line { frame, long });
    }

    /// The first frame that is there.
    pub fn from(&self) -> u64 {
        self.to
            .saturating_sub((self.room.saturating_sub(SPARE)) as u64)
    }

    /// The frame that is played next.
    pub fn to(&self) -> u64 {
        self.to
    }

    /// The bar lines that are there.
    fn lines(&self) -> impl DoubleEndedIterator<Item = &Line> {
        let there = self.from()..=self.to;
        (self.lines.iter()).filter(move |line| there.contains(&line.frame))
    }

    /// How many whole bars, one after another, end at the last bar line.
    pub fn whole(&self) -> usize {
        let mut lines = self.lines().rev();
        let Some(mut next) = lines.next() else {
            return 0;
        };
        let mut whole = 0;
        for line in lines {
            // As long as a bar is, whatever the tempo did in it. A stop or a
            // jump in it makes it longer or shorter.
            let long = (next.frame - line.frame) as f32;
            let (least, most) = (line.long.min(next.long), line.long.max(next.long));
            if long < least - 2.0 || long > most + 2.0 {
                break;
            }
            whole += 1;
            next = line;
        }
        whole
    }

    fn sample(&self, frame: u64, side: usize) -> f32 {
        let at = (frame % self.room.max(1) as u64) as usize * SIDES + side;
        self.ring.get(at).copied().unwrap_or(0.0)
    }

    fn loud(&self, frame: u64) -> bool {
        self.sample(frame, 0).abs() > QUIET || self.sample(frame, 1).abs() > QUIET
    }

    /// Where the last phrase begins and ends: the sound after the last
    /// silence between two sounds, or nothing when all of it is silent.
    pub fn phrase(&self) -> Option<(u64, u64)> {
        let from = self.from();
        // The first of these may have begun before what is there.
        let first = from.div_ceil(POINT as u64);
        let points = (first..self.to.div_ceil(POINT as u64)).rev();
        let rest = (REST * self.rate as f32) as u64 / POINT as u64;
        let mut ends: Option<(u64, u64)> = None;
        for point in points {
            let loud = self.points[point as usize % self.points.len()] > QUIET;
            ends = match (ends, loud) {
                (None, true) => Some((point, point)),
                (Some((_, last)), true) => Some((point, last)),
                (Some((begins, _)), false) if begins - point > rest => break,
                _ => ends,
            };
        }
        let (begins, last) = ends?;
        // To the frame, with as much before it as it takes to come.
        let fade = (FADE * self.rate as f32) as u64;
        let begins = begins * POINT as u64..((begins + 1) * POINT as u64).min(self.to);
        let ends = last * POINT as u64..((last + 1) * POINT as u64).min(self.to);
        let begins = begins.clone().find(|f| self.loud(*f))?;
        let ends = ends.clone().rev().find(|f| self.loud(*f))? + 1;
        let ends = (ends + fade).min(self.to);
        Some((begins.saturating_sub(fade).max(from), ends))
    }

    /// The stretch that is asked for, or why there is none.
    pub fn cut(&self, which: Which) -> Result<Cut, Refused> {
        let (from, to, round) = match which {
            Which::Between(from, to) => {
                let first = self.from();
                if from >= to || to > self.to {
                    return Err(Refused::NoStretch(from, to, first, self.to));
                }
                if from < first {
                    return Err(Refused::Over(from, first));
                }
                (from, to, false)
            }
            Which::Phrase => {
                let (from, to) = self.phrase().ok_or(Refused::Silent)?;
                (from, to, false)
            }
            Which::Bars(n) => {
                let whole = self.whole();
                if n > whole {
                    return Err(Refused::Bars(n, whole));
                }
                let mut lines = self.lines().rev().map(|line| line.frame);
                let to = lines.next().unwrap_or(0);
                (lines.nth(n - 1).unwrap_or(to), to, true)
            }
        };
        Ok(Cut { from, to, round })
    }

    /// Put the next samples of a stretch behind those `into` holds, from its
    /// frame `at` on, at most [`PIECE`] frames: how many frames. Nothing when
    /// they are no longer there.
    pub fn piece(&self, cut: &Cut, at: usize, into: &mut Vec<f32>) -> Option<usize> {
        let frames = cut.frames();
        let n = frames.saturating_sub(at).min(PIECE);
        // What lies before its start is read for its end.
        let before = if cut.round { self.join(cut) } else { 0 };
        let first = match at + n > frames - before {
            true => cut.from - before as u64,
            false => cut.from + at as u64,
        };
        if cut.to > self.to || self.to.saturating_sub(first) > self.room as u64 {
            return None;
        }
        let fade = ((FADE * self.rate as f32) as usize).min(frames / 2);
        for at in at..at + n {
            let left = frames - at;
            for side in 0..SIDES {
                let mut sample = self.sample(cut.from + at as u64, side);
                if left <= before {
                    let way = (before - left + 1) as f32 / before as f32;
                    let ahead = self.sample(cut.from - left as u64, side);
                    sample += (ahead - sample) * way;
                } else if !cut.round && at.min(left - 1) < fade {
                    sample *= (at.min(left - 1) as f32 + 0.5) / fade as f32;
                }
                into.push(sample);
            }
        }
        Some(n)
    }

    /// Over how many frames the end of a loop goes over into its start: into
    /// what was played before it, as far as that is there.
    fn join(&self, cut: &Cut) -> usize {
        let there = cut.from.min((SPARE - PIECE) as u64) as usize;
        ((JOIN * self.rate as f32) as usize)
            .min(cut.frames() / 2)
            .min(there)
    }

    /// What there is, for one who draws it and was told all up to frame
    /// `since`: `rate=<hz> from=<frame> to=<frame> phrase=<from>-<to>|-
    /// whole=<bars> lines=<frame>,...|- points=<n>:<base64>`. The points are
    /// a byte each, 255 for the loudest, from the `n`th on, [`POINT`] frames
    /// apart; the one that was not full at `since` is said again.
    pub fn say(&self, since: u64) -> String {
        let from = self.from();
        let since = if since > self.to { 0 } else { since };
        let mut said = format!("rate={} from={from} to={} phrase=", self.rate, self.to);
        // Writing into a `String` does not fail.
        let _ = match self.phrase() {
            Some((from, to)) => write!(said, "{from}-{to}"),
            None => write!(said, "-"),
        };
        let _ = write!(said, " whole={} lines=", self.whole());
        let mut none = true;
        for line in self.lines().filter(|line| line.frame >= since) {
            let _ = write!(said, "{}{}", if none { "" } else { "," }, line.frame);
            none = false;
        }
        let first = since.max(from) / POINT as u64;
        let points: Vec<u8> = (first..self.to.div_ceil(POINT as u64))
            .map(|point| {
                let peak = self.points[point as usize % self.points.len()];
                (peak.min(1.0) * 255.0 + 0.999) as u8
            })
            .collect();
        let _ = write!(
            said,
            "{} points={first}:{}",
            if none { "-" } else { "" },
            crate::base64::encode(&points)
        );
        said
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    /// Noise that is the same each time: what channel `side` has at `frame`.
    fn noise(frame: u64, side: usize) -> f32 {
        let mut x = (frame * 2 + side as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        x = (x ^ (x >> 29)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        ((x >> 40) as f32 / (1u64 << 23) as f32) - 1.0
    }

    /// Play `frames` more, in blocks of 128, and tell where bars of `long`
    /// frames begin, as a transport does.
    fn play(past: &mut Past, frames: u64, long: Option<f64>, sound: impl Fn(u64, usize) -> f32) {
        let end = past.to + frames;
        while past.to < end {
            let (at, n) = (past.to, (end - past.to).min(128) as usize);
            let side = |s: usize| -> Vec<f32> { (0..n).map(|i| sound(at + i as u64, s)).collect() };
            past.hear(&side(0), &side(1));
            let Some(long) = long else { continue };
            let mut bar = (at as f64 / long) as u64;
            loop {
                let line = (bar as f64 * long + 0.5) as u64;
                if line >= at + n as u64 {
                    break;
                }
                if line >= at {
                    past.bar(n, (line - at) as usize, long as f32);
                }
                bar += 1;
            }
        }
    }

    fn all(past: &Past, cut: &Cut) -> Vec<f32> {
        let (mut got, mut at) = (Vec::new(), 0);
        while at < cut.frames() {
            at += past.piece(cut, at, &mut got).expect("it is there");
        }
        assert_eq!(got.len(), cut.frames() * SIDES);
        got
    }

    #[test]
    fn the_samples_kept_are_the_ones_played_also_once_it_went_round() {
        let mut past = Past::new(RATE).unwrap();
        let memory = (past.ring.capacity(), past.lines.capacity());
        for minute in 1..4u64 {
            play(&mut past, 61 * RATE as u64 + 77, None, noise);
            let (from, to) = (past.from(), past.to());
            assert_eq!(to, minute * (61 * RATE as u64 + 77));
            assert!(to - from >= 60 * RATE as u64);
            let cut = past.cut(Which::Between(from, to)).unwrap();
            let got = all(&past, &cut);
            let fade = (FADE * RATE as f32) as usize;
            for i in fade..cut.frames() - fade {
                let frame = from + i as u64;
                assert_eq!(got[i * 2..i * 2 + 2], [noise(frame, 0), noise(frame, 1)]);
            }
            // It comes from silence and goes to it.
            assert!(got[0].abs() < 0.01 && got[got.len() - 1].abs() < 0.01);
            assert!(past.cut(Which::Between(from - 1, to)).is_err());
            assert!(past.cut(Which::Between(from, to + 1)).is_err());
        }
        // A block makes no memory.
        assert_eq!((past.ring.capacity(), past.lines.capacity()), memory);
    }

    #[test]
    fn what_is_copied_while_the_sound_goes_on_is_whole_or_refused() {
        let mut past = Past::new(RATE).unwrap();
        play(&mut past, 70 * RATE as u64, None, noise);
        let cut = past
            .cut(Which::Between(past.from(), past.from() + 200_000))
            .unwrap();
        let (mut got, mut at) = (Vec::new(), 0);
        while at < cut.frames() {
            play(&mut past, 128, None, noise);
            at += past.piece(&cut, at, &mut got).expect("it is still there");
        }
        let fade = (FADE * RATE as f32) as usize;
        for i in fade..cut.frames() - fade {
            assert_eq!(got[i * 2], noise(cut.from + i as u64, 0));
        }
        play(&mut past, SPARE as u64, None, noise);
        assert_eq!(past.piece(&cut, 0, &mut got), None);
    }

    #[test]
    fn bars_are_kept_to_the_frame_at_a_tempo_of_no_whole_frames() {
        let mut past = Past::new(RATE).unwrap();
        // 173.3 beats a minute: a bar is 66474.32 frames.
        let long = 4.0 * 60.0 / 173.3 * RATE as f64;
        play(&mut past, 30 * RATE as u64, Some(long), noise);
        assert_eq!(past.whole(), 21);
        for n in [1, 2, 4, 8] {
            let cut = past.cut(Which::Bars(n)).unwrap();
            let line = |bar: usize| (bar as f64 * long + 0.5) as u64;
            assert_eq!((cut.from, cut.to), (line(21 - n), line(21)));
            assert!((cut.frames() as f64 - n as f64 * long).abs() <= 1.0);
            let got = all(&past, &cut);
            let join = (JOIN * RATE as f32) as usize;
            for i in 0..cut.frames() - join {
                assert_eq!(got[i * 2 + 1], noise(cut.from + i as u64, 1));
            }
            // Its last frame is the one before its first, so it goes round.
            assert_eq!(got[got.len() - 2], noise(cut.from - 1, 0));
        }
        assert!(past.cut(Which::Bars(22)).is_err());
    }

    #[test]
    fn a_loop_of_a_steady_tone_goes_round_without_a_step() {
        let mut past = Past::new(RATE).unwrap();
        let tone = |frame: u64, _: usize| {
            // A triangle of 997 frames, which no bar is a whole number of.
            let at = (frame % 997) as f32 / 997.0;
            if at < 0.5 {
                4.0 * at - 1.0
            } else {
                3.0 - 4.0 * at
            }
        };
        play(&mut past, 10 * RATE as u64, Some(88_200.0), tone);
        let got = all(&past, &past.cut(Which::Bars(2)).unwrap());
        let left: Vec<f32> = got.iter().step_by(2).copied().collect();
        let step = |a: f32, b: f32| (a - b).abs();
        let most = (left.windows(2).map(|w| step(w[0], w[1]))).fold(0.0, f32::max);
        assert!(most < 0.02, "{most}");
        assert!(step(left[left.len() - 1], left[0]) < 0.005);
    }

    #[test]
    fn a_bar_with_a_stop_in_it_is_not_whole() {
        let mut past = Past::new(RATE).unwrap();
        let long = 96_000.0;
        play(&mut past, 3 * 96_000 + 5_000, Some(long), noise);
        assert_eq!(past.whole(), 3);
        // Stopped in the fourth bar, and played again later.
        play(&mut past, 200_000, None, noise);
        assert_eq!(past.whole(), 3);
        past.bar(128, 0, long as f32);
        assert_eq!(past.whole(), 0);
        play(&mut past, 96_000, None, noise);
        past.bar(128, 0, long as f32);
        assert_eq!(past.whole(), 1);
        // The tempo went up within a bar.
        play(&mut past, 80_000, None, noise);
        past.bar(128, 0, 70_000.0);
        assert_eq!(past.whole(), 2);
    }

    #[test]
    fn the_last_phrase_is_what_came_after_the_last_silence() {
        let mut past = Past::new(RATE).unwrap();
        assert_eq!(past.phrase(), None);
        assert!(past.cut(Which::Phrase).is_err());
        let sounds = [(10_000, 60_000), (150_001, 170_000), (190_000, 230_003)];
        let sound = move |frame: u64, _: usize| {
            let on = sounds.iter().any(|(a, b)| (*a..*b).contains(&frame));
            if on {
                0.5
            } else {
                0.001
            }
        };
        play(&mut past, 300_000, None, sound);
        // The two that are less than 0.7 s apart are one phrase.
        let fade = (FADE * RATE as f32) as u64;
        assert_eq!(past.phrase(), Some((150_001 - fade, 230_003 + fade)));
        let cut = past.cut(Which::Phrase).unwrap();
        // The first loud frame is as loud as it was played.
        assert_eq!(all(&past, &cut)[fade as usize * 2], 0.5);
    }

    #[test]
    fn only_what_is_new_is_said() {
        let mut past = Past::new(RATE).unwrap();
        play(&mut past, 100_000, Some(48_000.0), noise);
        let said = past.say(0);
        assert!(
            said.starts_with(
                "rate=48000 from=0 to=100000 phrase=0-100000 whole=2 lines=0,48000,96000 points=0:"
            ),
            "{said}"
        );
        let more = past.say(100_000);
        assert!(more.contains(" lines=- points=97:"), "{more}");
        assert!(more.len() < 120, "{more}");
        assert_eq!(past.say(100_000_000), said);
    }
}
