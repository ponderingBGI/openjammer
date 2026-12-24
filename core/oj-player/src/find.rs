//! What is in a song: where its beats are, its attacks, and a drawing of it.
//!
//! [`Finder`] takes the song in parts, as it is read, and keeps only how loud
//! its lows, mids and highs are, 800 times a second. At the end
//! [`Finder::finish`] looks for the beat in that. All of it is worked out
//! with sums and with functions that give the same bits everywhere, so a
//! page and a computer find the same.

use crate::loud::Loud;
use crate::Grid;

/// Columns of the drawing in a second.
const COLUMNS: u64 = 150;
/// Loudness is kept this many times a second.
const HOPS: u64 = 800;
/// Hops in a step of what the beat is looked for in, and steps a second.
const STEP: usize = 4;
const STEPS: f64 = (HOPS as usize / STEP) as f64;
/// Notes are looked for in one of so many frames a second.
const NOTES: u32 = 4000;
/// The tempi looked for.
const SLOWEST: f64 = 60.0;
const QUICKEST: f64 = 200.0;
/// A file shorter than this may be a loop, in seconds.
const LOOP: f64 = 20.0;
/// Less sure than this, no beat was found.
const SURE: f64 = 0.15;

/// What was found in a song.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    /// Frames a second, samples a frame and frames of the song.
    pub rate: u32,
    /// Samples a frame.
    pub channels: usize,
    /// Frames.
    pub frames: u64,
    /// Where its beats are.
    pub grid: Grid,
    /// How sure that is, from 0 to 1.
    pub sure: f64,
    /// How loud it is by ear, in LUFS.
    pub loud: f64,
    /// Its highest sample, 1 at full scale.
    pub peak: f32,
    /// The frames its strong attacks begin on, in order.
    pub onsets: Vec<u32>,
    /// The same, the strongest first.
    pub hits: Vec<u32>,
    /// The drawing: for each 150th of a second the peak of the lows, the
    /// mids and the highs, 255 for full scale.
    pub bands: Vec<u8>,
}

/// A filter of the second order.
#[derive(Clone, Copy)]
struct Filter {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Filter {
    /// What is below `hz`, or above it, with no bump.
    fn new(hz: f64, rate: f64, above: bool) -> Filter {
        let turn = core::f64::consts::TAU * (hz / rate).min(0.45);
        let (cos, slope) = (libm::cos(turn), libm::sin(turn) / core::f64::consts::SQRT_2);
        let whole = 1.0 + slope;
        let (side, middle) = match above {
            true => ((1.0 + cos) / 2.0, -(1.0 + cos)),
            false => ((1.0 - cos) / 2.0, 1.0 - cos),
        };
        Filter {
            b: [side, middle, side].map(|b| (b / whole) as f32),
            a: [-2.0 * cos, 1.0 - slope].map(|a| (a / whole) as f32),
            z: [0.0; 2],
        }
    }

    fn run(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// Listens to a song while it is read.
pub struct Finder {
    rate: u32,
    channels: usize,
    frames: u64,
    /// What makes the lows, the mids and the highs, one after the other.
    filters: [[Filter; 2]; 3],
    /// The peaks of the column being made, and the frame it ends before.
    peaks: [f32; 3],
    column: u64,
    bands: Vec<u8>,
    /// The power of the hop being made, and the frame it ends before.
    power: [f32; 3],
    hop: u64,
    loud: Vec<[f32; 3]>,
    /// Takes away what is above the notes, of which one of `every` frames is
    /// kept.
    deep: [Filter; 2],
    every: u32,
    notes: Vec<f32>,
    ear: Loud,
}

/// The frames the strong attacks of a sound begin on, in order: what a splice
/// keeps away from.
pub fn attacks(rate: u32, channels: usize, samples: &[f32]) -> Vec<u32> {
    let mut finder = Finder::new(rate, channels);
    finder.push(samples);
    strong(&finder.attacks(&steps(&finder.loud)))
}

/// An attack: the frame it begins on and how strong it is.
#[derive(Debug, Clone, Copy)]
struct Attack {
    at: f64,
    strong: f32,
}

fn strong(attacks: &[Attack]) -> Vec<u32> {
    let strong = attacks.iter().filter(|a| a.strong > 1.0);
    strong.map(|a| a.at as u32).collect()
}

impl Finder {
    /// To listen to a song of so many frames a second and samples a frame.
    pub fn new(rate: u32, channels: usize) -> Finder {
        let filter = |hz, above| Filter::new(hz, rate as f64, above);
        let mut finder = Finder {
            rate,
            channels,
            frames: 0,
            filters: [
                [filter(200.0, false); 2],
                [filter(200.0, true), filter(2500.0, false)],
                [filter(2500.0, true); 2],
            ],
            peaks: [0.0; 3],
            column: 0,
            bands: Vec::new(),
            power: [0.0; 3],
            hop: 0,
            loud: Vec::new(),
            deep: [filter(900.0, false); 2],
            every: (rate / NOTES).max(1),
            notes: Vec::new(),
            ear: Loud::new(rate),
        };
        finder.column = finder.end_of(1, COLUMNS);
        finder.hop = finder.end_of(1, HOPS);
        finder
    }

    /// The frame that the `count`th of `each` pieces a second ends before.
    fn end_of(&self, count: u64, each: u64) -> u64 {
        count * self.rate as u64 / each
    }

    /// The next samples of the song.
    pub fn push(&mut self, samples: &[f32]) {
        for frame in samples.chunks_exact(self.channels) {
            self.ear.push(frame);
            let mono = frame.iter().sum::<f32>() / self.channels as f32;
            for (band, filters) in self.filters.iter_mut().enumerate() {
                let heard = filters.iter_mut().fold(mono, |x, filter| filter.run(x));
                self.peaks[band] = self.peaks[band].max(heard.abs());
                self.power[band] += heard * heard;
            }
            let deep = self.deep.iter_mut().fold(mono, |x, filter| filter.run(x));
            if self.frames.is_multiple_of(self.every as u64) {
                self.notes.push(deep);
            }
            self.frames += 1;
            if self.frames == self.column {
                self.draw();
            }
            if self.frames == self.hop {
                self.keep();
            }
        }
    }

    fn draw(&mut self) {
        let column = self.peaks.map(|peak| (peak.min(1.0) * 255.0).round() as u8);
        self.bands.extend(column);
        self.peaks = [0.0; 3];
        self.column = self.end_of(self.bands.len() as u64 / 3 + 1, COLUMNS);
    }

    fn keep(&mut self) {
        let from = self.end_of(self.loud.len() as u64, HOPS);
        let long = (self.frames - from).max(1) as f32;
        self.loud.push(self.power.map(|power| power / long));
        self.power = [0.0; 3];
        self.hop = self.end_of(self.loud.len() as u64 + 1, HOPS);
    }

    /// The song is over: what is in it.
    pub fn finish(mut self) -> Found {
        if self.frames > self.end_of(self.bands.len() as u64 / 3, COLUMNS) {
            self.draw();
        }
        let steps = steps(&self.loud);
        let attacks = self.attacks(&steps);
        let (grid, sure) = self.beat(&steps, &attacks).unwrap_or_default();
        let mut strong: Vec<Attack> = attacks.into_iter().filter(|a| a.strong > 1.0).collect();
        let onsets = strong.iter().map(|a| a.at as u32).collect();
        strong.sort_by(|a, b| b.strong.total_cmp(&a.strong));
        Found {
            rate: self.rate,
            channels: self.channels,
            frames: self.frames,
            grid,
            sure,
            loud: self.ear.whole(),
            peak: self.ear.peak(),
            onsets,
            hits: strong.iter().map(|a| a.at as u32).collect(),
            bands: self.bands,
        }
    }

    fn seconds(&self) -> f64 {
        self.frames as f64 / self.rate as f64
    }

    /// The attacks in a song, in order, each put where its rise begins.
    fn attacks(&self, steps: &[[f32; 3]]) -> Vec<Attack> {
        let rise = |at: usize| steps[at].iter().sum::<f32>();
        let mut attacks: Vec<Attack> = Vec::new();
        let near = (0.05 * STEPS) as usize;
        for at in 0..steps.len() {
            let around = at.saturating_sub(near / 2)..(at + near / 2 + 1).min(steps.len());
            let most = around.map(rise).fold(0.0, f32::max);
            if rise(at) < 0.3 || rise(at) < most {
                continue;
            }
            // Of two that are as strong the first counts.
            let last = attacks.last().map_or(f64::MIN, |a| a.at);
            let begins = self.begins(at * STEP, &steps[at]);
            if (begins - last) < 0.03 * self.rate as f64 {
                continue;
            }
            attacks.push(Attack {
                at: begins,
                strong: rise(at),
            });
        }
        attacks
    }

    /// The frame that a rise around the hop `at` begins on, looked for in the
    /// band that rises the most: in the others what sounded before may still
    /// ring, and go up and down with its own waves.
    fn begins(&self, at: usize, rises: &[f32; 3]) -> f64 {
        let band = (1..3).fold(0, |most, band| match rises[band] > rises[most] {
            true => band,
            false => most,
        });
        let from = at.saturating_sub(2 * STEP);
        let hops = &self.loud[from..(at + 2 * STEP).min(self.loud.len())];
        // By how loud it is and not by its power, so that the band's loudness
        // before counts for little.
        let level = |hop: &[f32; 3]| hop[band].sqrt();
        let mut most = 0;
        for (n, hop) in hops.iter().enumerate() {
            if level(hop) > level(&hops[most]) {
                most = n;
            }
        }
        // Before the first of the song there was silence.
        let silence = if at < 2 * STEP { 0.0 } else { f32::MAX };
        let floor = hops[..=most].iter().map(level).fold(silence, f32::min);
        let line = floor + 0.15 * (level(&hops[most]) - floor);
        let first = (0..=most).rev().find(|n| level(&hops[*n]) <= line);
        let first = first.map_or(0, |n| n + 1).min(most);
        self.end_of((from + first) as u64, HOPS) as f64
    }

    /// Where the beats are, and how sure that is.
    fn beat(&self, steps: &[[f32; 3]], attacks: &[Attack]) -> Option<(Grid, f64)> {
        let rises = level(steps);
        let heard = tempo(&rises);
        if let Some(found) = self.whole(heard) {
            return Some(found);
        }
        let rate = self.rate as f64;
        let bpm = keen(&rises, heard?);
        // A slow song may be one that goes twice as fast, as drum and bass
        // does, with its snare on what is every beat here: it is looked at
        // by its half beats, any of which may begin its bars.
        let slow = bpm < 0.475 * QUICKEST;
        let split = if slow { 2.0 } else { 1.0 };
        let beat = 60.0 / bpm * rate / split;
        // Where the beat may be, and of those the one that has the most of
        // what a beat and what a bar are told by.
        let mut best: Option<(f32, Grid, f64)> = None;
        for (place, struck) in phases(steps, beat / rate * STEPS) {
            let (mut from, mut long) = (place / STEPS * rate, beat);
            // By the attacks that are near a beat, nearer each time.
            for near in [0.12, 0.06, 0.03, 0.03] {
                (from, long) = line(attacks, from, long, near * long);
            }
            let bpm = 60.0 * rate / long / split;
            // Music is made at whole tempi: one that is off from here by less
            // than can be told is what it is.
            let whole = bpm.round();
            if (bpm - whole).abs() / whole * self.seconds() < 0.01 {
                long = 60.0 * rate / whole / split;
                from = line_through(attacks, from, long);
            }
            let (first, clear, told) = match slow {
                true => self.first::<8>(steps, attacks, from, long),
                false => self.first::<4>(steps, attacks, from, long),
            };
            let told = told + 2.0 * struck;
            if best.is_none_or(|(most, ..)| told > most) {
                // Beats without a doubt are worth something with bars in doubt.
                let sure = self.sure(attacks, from, long) * (0.5 + 0.5 * clear);
                best = Some((told, tidy(60.0 * rate / long / split, first / rate), sure));
            }
        }
        let (_, grid, sure) = best?;
        (sure >= SURE).then_some((grid, sure))
    }

    /// A loop: short, and a whole number of beats long at a tempo that is
    /// heard in it, or that is a whole number.
    fn whole(&self, heard: Option<f64>) -> Option<(Grid, f64)> {
        let seconds = self.seconds();
        if !(0.25..LOOP).contains(&seconds) {
            return None;
        }
        let mut best: Option<(f64, f64)> = None;
        for beats in [1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 64.0] {
            let bpm = 60.0 * beats / seconds;
            if !(SLOWEST..=QUICKEST).contains(&bpm) {
                continue;
            }
            // Off by a frame or so, its length still says the tempo.
            let round = (bpm - bpm.round()).abs() * seconds * self.rate as f64 / bpm < 2.0;
            let heard = heard.is_some_and(|tempo| {
                let ratio = libm::log2(tempo / bpm);
                (ratio - ratio.round()).abs() < 0.03
            });
            let sure = match (round, heard) {
                (true, true) => 1.0,
                (false, true) => 0.8,
                (true, false) => 0.6,
                _ => continue,
            };
            let better = best.is_none_or(|(had, was)| likely(bpm) * sure > likely(had) * was);
            if better {
                best = Some((bpm, sure));
            }
        }
        best.map(|(bpm, sure)| (Grid { bpm, first: 0.0 }, sure))
    }

    /// How sure a beat is: how much more of what attacks is on it than would
    /// be by chance, and how many of the beats are heard.
    fn sure(&self, attacks: &[Attack], from: f64, long: f64) -> f64 {
        let near = (0.015 * self.rate as f64).min(long / 16.0);
        let (mut on, mut all, mut hit, mut last) = (0.0, 0.0, 0.0, f64::MIN);
        for attack in attacks {
            let beat = ((attack.at - from) / long).round();
            all += attack.strong as f64;
            if (attack.at - from - beat * long).abs() < near {
                on += attack.strong as f64;
                hit += (beat != last) as u8 as f64;
                last = beat;
            }
        }
        let chance = 2.0 * near / long;
        let beats = (self.frames as f64 / long).max(1.0);
        let enough = (hit / 8.0).min(1.0);
        let share = ((on / f64::max(all, 1e-9) - chance) / (0.45 - chance)).clamp(0.0, 1.0);
        share * libm::sqrt((hit / beats * 1.5).min(1.0)) * enough
    }

    /// The first beat of the first bar that is heard, how sure that is, from 0
    /// to 1, and how much tells it. A bar has `BAR` of what is `long`, and each
    /// of these is one place in it. The bar begins where the most of all this is:
    /// the chord changes, there and between the halves of a bar, a new part of
    /// the song begins, and the lows attack. Each counts by how much more of it
    /// a place has than is usual, times its `WORTH`: what it was worth in
    /// recorded songs of which the bars are known.
    fn first<const BAR: usize>(
        &self,
        steps: &[[f32; 3]],
        attacks: &[Attack],
        from: f64,
        long: f64,
    ) -> (f64, f64, f32) {
        const WORTH: [f32; 4] = [2.0, 3.0, 1.0, 1.25];
        let rate = self.rate as f64;
        let ends = |a: Option<&Attack>| a.map_or(0.0, |a| a.at);
        let begin = libm::ceil((ends(attacks.first()) - 0.03 * rate - from) / long);
        // What fades after the last attack is no part of its own.
        let beats = ((ends(attacks.last()) - from) / long - begin).max(0.0) as usize;
        // Where the beat begins, counted in so many pieces a second.
        let place = |beat: usize, each: f64| {
            let at = from + (begin + beat as f64) * long;
            (at / rate * each).max(0.0) as usize
        };
        let means: Vec<[f32; 3]> = (0..beats)
            .map(|beat| {
                let end = place(beat + 1, HOPS as f64).min(self.loud.len());
                let hops = &self.loud[place(beat, HOPS as f64).min(end)..end];
                mean(hops)
            })
            .collect();
        // By ear, and what is far below the rest is silence.
        let usual = mean(&means).map(|power| power.max(1e-9));
        let heard = |beats: &[[f32; 3]]| -> [f32; 3] {
            [0, 1, 2].map(|band| {
                let logs = beats
                    .iter()
                    .map(|m| libm::logf(0.03 + m[band] / usual[band]));
                logs.sum::<f32>() / beats.len() as f32
            })
        };
        // How much the music changes from the bar before to the one after.
        let changes: Vec<f32> = (0..beats)
            .map(|beat| {
                if beat < BAR || beat + BAR > beats {
                    return 0.0;
                }
                let before = heard(&means[beat - BAR..beat]);
                let after = heard(&means[beat..beat + BAR]);
                before.iter().zip(after).map(|(a, b)| (a - b).abs()).sum()
            })
            .collect();
        let each = rate / self.every as f64;
        let notes: Vec<[f32; TONES]> = (0..beats)
            .map(|beat| {
                let end = place(beat + 1, each).min(self.notes.len());
                tones(&self.notes[place(beat, each).min(end)..end], each)
            })
            .collect();

        // What each place in a bar has of each: one line a thing.
        let mut cues = [[0.0f32; BAR]; 4];
        let mut parts = vec![0.0f32; BAR * PHRASE];
        for beat in 0..beats {
            let at = beat % BAR;
            // The chord changes: against the beat before, and half a bar
            // before and after.
            cues[0][at] += other(&notes, beat, BAR / 2);
            cues[1][at] += other(&notes, beat, 1);
            // The lows attack.
            let step = place(beat, STEPS);
            let around = step.saturating_sub(2).min(steps.len())..(step + 3).min(steps.len());
            cues[3][at] += steps[around].iter().map(|s| s[0]).fold(0.0, f32::max);
            // A part of the song begins where the change is the most of all
            // around.
            let around = beat.saturating_sub(BAR / 2)..(beat + BAR / 2 + 1).min(beats);
            let most = changes[around].iter().fold(0.0f32, |a, b| a.max(*b));
            if changes[beat] == most {
                parts[beat % (BAR * PHRASE)] += most.min(4.0) * most.min(4.0);
            }
        }
        // Most parts begin so many bars after one another: a bar begins on
        // whatever beat the most of them share.
        for (at, part) in parts.iter().enumerate() {
            cues[2][at % BAR] = cues[2][at % BAR].max(*part);
        }
        // How often each place is heard differs by one at the most, but in a
        // short song that counts.
        for (at, times) in (0..BAR).map(|at| (at, (beats + BAR - 1 - at) / BAR)) {
            for cue in [0, 1, 3] {
                cues[cue][at] /= times.max(1) as f32;
            }
        }
        // A song that begins with its file begins with a bar.
        let begins = if place(0, 1000.0) < 100 { 2.5 } else { 0.75 };
        let score = |at: usize| -> f32 {
            let more = cues.iter().zip(WORTH).map(|(cue, worth)| {
                let usual = cue.iter().sum::<f32>() / BAR as f32;
                worth * (cue[at] / usual.max(1e-3) - 1.0)
            });
            more.sum::<f32>() + if at == 0 { begins } else { 0.0 }
        };
        let best = (1..BAR).fold(
            0,
            |best, at| if score(at) > score(best) { at } else { best },
        );
        let all: f32 = (0..BAR).map(|at| libm::expf(score(at) - score(best))).sum();
        // None is as likely as another by chance.
        let chance = 1.0 / BAR as f32;
        let clear = (1.0 / all - chance) / (1.0 - chance);
        (
            from + (begin + best as f64) * long,
            clear as f64,
            score(best),
        )
    }
}

/// Bars from one part of a song to the next, or some other power of two.
const PHRASE: usize = 4;

/// The half tones listened to, from the lowest A of a bass on.
const TONES: usize = 48;

/// How unlike the notes of the `wide` beats before a beat and of those from it
/// on are, from 0 to 1.
fn other(notes: &[[f32; TONES]], beat: usize, wide: usize) -> f32 {
    if beat < wide || beat + wide > notes.len() {
        return 0.0;
    }
    let sum = |tone: usize, beats: &[[f32; TONES]]| beats.iter().map(|b| b[tone]).sum::<f32>();
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 1e-9);
    for tone in 0..TONES {
        let a = sum(tone, &notes[beat - wide..beat]);
        let b = sum(tone, &notes[beat..beat + wide]);
        (ab, aa, bb) = (ab + a * b, aa + a * a, bb + b * b);
    }
    1.0 - ab / libm::sqrtf(aa * bb).max(1e-9)
}

/// How loud each half tone is in a beat, all of them together 1.
fn tones(notes: &[f32], rate: f64) -> [f32; TONES] {
    // The attack is left out: it holds every tone.
    let notes = &notes[notes.len() / 6..];
    let twice: [f64; TONES] = core::array::from_fn(|n| {
        let hz = 55.0 * libm::exp2(n as f64 / 12.0);
        2.0 * libm::cos(core::f64::consts::TAU * hz / rate)
    });
    // All of them side by side, which a computer does several at a time.
    let (mut now, mut last) = ([0.0f64; TONES], [0.0f64; TONES]);
    for (at, note) in notes.iter().enumerate() {
        // Faded in and out, so that a tone is not heard in the next.
        let x = at as f64 / notes.len() as f64;
        let note = *note as f64 * x * (1.0 - x);
        for n in 0..TONES {
            (now[n], last[n]) = (note + twice[n] * now[n] - last[n], now[n]);
        }
    }
    let tones: [f32; TONES] = core::array::from_fn(|n| {
        let (a, b) = (now[n], last[n]);
        libm::sqrt((a * a + b * b - twice[n] * a * b).max(0.0)) as f32
    });
    let whole = tones.iter().map(|t| t * t).sum::<f32>().sqrt().max(1e-9);
    tones.map(|tone| tone / whole)
}

/// The mean of each band.
fn mean(powers: &[[f32; 3]]) -> [f32; 3] {
    let count = powers.len().max(1) as f32;
    [0, 1, 2].map(|band| powers.iter().map(|p| p[band]).sum::<f32>() / count)
}

/// How much louder each band gets with each step, by ear.
fn steps(loud: &[[f32; 3]]) -> Vec<[f32; 3]> {
    let count = loud.len() / STEP;
    let mut means = [1e-9f32; 3];
    for hop in loud {
        (means.iter_mut().zip(hop)).for_each(|(mean, p)| *mean += p.sqrt() / loud.len() as f32);
    }
    // A band that is hardly there says nothing.
    let whole: f32 = means.iter().sum();
    let means = means.map(|mean| mean.max(whole * 0.02).max(1e-5));
    // Against the loudest just before: a low tone rises and falls with its
    // own waves, which are no attacks.
    let mut before = [[0.0f32; 3]; 6];
    let mut steps = Vec::with_capacity(count);
    for hops in loud.as_chunks::<STEP>().0 {
        let mut now = [0.0f32; 3];
        let mut rise = [0.0f32; 3];
        for band in 0..3 {
            let power = hops.iter().map(|hop| hop[band]).sum::<f32>() / STEP as f32;
            now[band] = libm::logf(1.0 + 4.0 * power.sqrt() / means[band]);
            let was = before[2 * band..]
                .iter()
                .map(|b| b[band])
                .fold(0.0, f32::max);
            rise[band] = (now[band] - was).max(0.0);
        }
        before.rotate_left(1);
        before[5] = now;
        steps.push(rise);
    }
    steps
}

/// The rises of all bands, less what is usual around them.
fn level(steps: &[[f32; 3]]) -> Vec<f32> {
    let half = (0.25 * STEPS) as usize;
    let rises: Vec<f32> = steps.iter().map(|s| s.iter().sum()).collect();
    let mut sums = vec![0.0f64; rises.len() + 1];
    for (at, rise) in rises.iter().enumerate() {
        sums[at + 1] = sums[at] + *rise as f64;
    }
    let around = |at: usize| {
        let (from, to) = (at.saturating_sub(half), (at + half + 1).min(rises.len()));
        ((sums[to] - sums[from]) / (to - from) as f64) as f32
    };
    (0..rises.len())
        .map(|at| (rises[at] - around(at)).max(0.0))
        .collect()
}

/// Where in a beat of `long` steps the beat is: where the lows, the mids and
/// the highs attack the most at once over the whole song. A kick and a snare
/// are in all three. A hat or a bass between the beats is in one or two, however
/// loud it is.
fn phases(steps: &[[f32; 3]], long: f64) -> Vec<(f64, f32)> {
    const PLACES: usize = 48;
    let mut sums = [0.0f32; PLACES];
    // An attack is up to three steps wide.
    for (at, around) in steps.windows(3).enumerate() {
        let most = |band: usize| around.iter().map(|s| s[band]).fold(0.1, f32::max);
        let place = ((at + 1) as f64 / long).fract() * PLACES as f64;
        sums[place as usize] += most(0) * most(1) * most(2);
    }
    let near = |at: usize| -> f32 {
        let shares = [0.3, 0.7, 1.0, 0.7, 0.3].iter().enumerate();
        shares
            .map(|(n, share)| sums[(at + PLACES - 2 + n) % PLACES] * share)
            .sum()
    };
    let most = (1..PLACES).fold(0, |most, at| if near(at) > near(most) { at } else { most });
    (0..4)
        .map(|quarter| (most + quarter * PLACES / 4) % PLACES)
        .map(|at| {
            (
                (at as f64 + 0.5) / PLACES as f64 * long,
                libm::logf(near(at) / near(most)),
            )
        })
        .filter(|(_, struck)| *struck > -1.5)
        .collect()
}

/// How likely a tempo is before anything is heard: from 80 to 160 any is,
/// and further off less and less.
fn likely(bpm: f64) -> f64 {
    let off = match bpm {
        _ if bpm < 80.0 => libm::log2(80.0 / bpm),
        _ if bpm > 160.0 => libm::log2(bpm / 160.0),
        _ => 0.0,
    };
    1.0 / (1.0 + 4.0 * off)
}

/// The tempo a song goes at, to about one part in a hundred.
fn tempo(rises: &[f32]) -> Option<f64> {
    let most = (4.0 * 60.0 / SLOWEST * STEPS) as usize + 2;
    let alike = |lag: usize| -> f64 {
        let Some(on) = rises.get(lag..) else {
            return 0.0;
        };
        let sum: f64 = rises.iter().zip(on).map(|(a, b)| (a * b) as f64).sum();
        // As if the song were as long at every lag.
        sum * rises.len() as f64 / on.len().max(rises.len() / 4).max(1) as f64
    };
    let alike: Vec<f64> = (0..most).map(alike).collect();
    if alike[0] <= 0.0 {
        return None;
    }
    // Within a step of a lag, for beats that fall between steps.
    let near = |lag: f64| {
        let at = lag.round() as usize;
        (at.saturating_sub(1)..=at + 1)
            .map(|at| alike.get(at).copied().unwrap_or(0.0))
            .fold(0.0, f64::max)
    };
    let mut best = (0.0, 0.0);
    let mut bpm = SLOWEST;
    while bpm <= QUICKEST {
        let beat = 60.0 / bpm * STEPS;
        let score = near(beat) + near(2.0 * beat) + 0.5 * near(3.0 * beat) + near(4.0 * beat);
        let score = score * likely(bpm);
        if score > best.1 {
            best = (bpm, score);
        }
        bpm *= 1.004;
    }
    (best.1 > 0.0).then_some(best.0)
}

/// The tempo near `bpm` at which the whole song keeps time.
fn keen(rises: &[f32], bpm: f64) -> f64 {
    let seconds = rises.len() as f64 / STEPS;
    // A quarter of the least difference that shows over the song's length.
    let fine = (15.0 / seconds).min(0.5);
    let count = libm::ceil(0.015 * bpm / fine) as i64;
    let score = |bpm: f64| -> f64 {
        // As strong as it is at the beat, at the half and at the quarter.
        [1.0, 2.0, 4.0]
            .iter()
            .map(|times| {
                let turn = core::f64::consts::TAU * bpm / 60.0 * times / STEPS;
                let (sin, cos) = (libm::sin(turn), libm::cos(turn));
                let (mut x, mut y) = (1.0f64, 0.0f64);
                let (mut a, mut b) = (0.0, 0.0);
                for rise in rises {
                    a += x * *rise as f64;
                    b += y * *rise as f64;
                    (x, y) = (x * cos - y * sin, x * sin + y * cos);
                }
                libm::sqrt(a * a + b * b)
            })
            .sum()
    };
    let mut best = (bpm, 0.0);
    for n in -count..=count {
        let bpm = bpm + n as f64 * fine;
        let score = score(bpm);
        if score > best.1 {
            best = (bpm, score);
        }
    }
    best.0
}

/// The straight line through the attacks that are nearer than `near` to a
/// beat: where beat 0 is, and how long a beat is.
fn line(attacks: &[Attack], from: f64, long: f64, near: f64) -> (f64, f64) {
    let (mut w, mut x, mut y, mut xx, mut xy) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let mut count = 0;
    for attack in attacks {
        let beat = ((attack.at - from) / long).round();
        let off = attack.at - from - beat * long;
        if off.abs() < near {
            let weight = attack.strong as f64;
            w += weight;
            x += weight * beat;
            y += weight * off;
            xx += weight * beat * beat;
            xy += weight * beat * off;
            count += 1;
        }
    }
    let spread = w * xx - x * x;
    if count < 8 || spread <= 0.0 {
        return (from, long);
    }
    let slope = (w * xy - x * y) / spread;
    let (from, long) = (from + (y - slope * x) / w, long + slope);
    (from, long)
}

/// Where beat 0 is when a beat is `long`, by the attacks near the beats.
fn line_through(attacks: &[Attack], from: f64, long: f64) -> f64 {
    let (mut w, mut y) = (1e-9, 0.0);
    for attack in attacks {
        let off = attack.at - from;
        let off = off - (off / long).round() * long;
        if off.abs() < 0.03 * long {
            w += attack.strong as f64;
            y += attack.strong as f64 * off;
        }
    }
    from + y / w
}

/// A grid in millionths, which every computer writes alike.
fn tidy(bpm: f64, first: f64) -> Grid {
    let millionths = |x: f64| (x * 1e6).round() / 1e6;
    Grid {
        bpm: millionths(bpm),
        first: millionths(first.max(0.0)),
    }
}
