//! What is in a song: where its beats are, its attacks, and a drawing of it.
//!
//! [`Finder`] takes the song in parts, as it is read, and keeps only how loud
//! its lows, mids and highs are, 800 times a second. At the end
//! [`Finder::finish`] looks for the beat in that. All of it is worked out
//! with sums and with functions that give the same bits everywhere, so a
//! page and a computer find the same.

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
    /// The frames its strong attacks begin on, in order.
    pub onsets: Vec<u32>,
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
}

/// An attack: the frame it begins on, how strong it is, and how much of that
/// is in the lows.
#[derive(Debug, Clone, Copy)]
struct Attack {
    at: f64,
    strong: f32,
    low: f32,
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
        let strong = attacks.iter().filter(|a| a.strong > 1.0);
        Found {
            rate: self.rate,
            channels: self.channels,
            frames: self.frames,
            grid,
            sure,
            onsets: strong.map(|a| a.at as u32).collect(),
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
            let begins = self.begins(at * STEP);
            if (begins - last) < 0.03 * self.rate as f64 {
                continue;
            }
            attacks.push(Attack {
                at: begins,
                strong: rise(at),
                low: steps[at][0],
            });
        }
        attacks
    }

    /// The frame that a rise around the hop `at` begins on.
    fn begins(&self, at: usize) -> f64 {
        let from = at.saturating_sub(2 * STEP);
        let hops = &self.loud[from..(at + 2 * STEP).min(self.loud.len())];
        // In the band where it rises the most, by how loud it is and not by
        // its power, so that the band's loudness before counts for little.
        let level = |hop: &[f32; 3]| -> f32 { hop.iter().map(|p| p.sqrt()).sum() };
        let mut most = 0;
        for (n, hop) in hops.iter().enumerate() {
            if level(hop) > level(&hops[most]) {
                most = n;
            }
        }
        let floor = hops[..=most].iter().map(level).fold(f32::MAX, f32::min);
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
        let mut long = 60.0 / bpm * rate / split;
        let mut from = self.phase(attacks, long);
        // Then by the attacks that are near a beat, nearer each time.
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
        let first = match slow {
            true => self.first::<8>(steps, attacks, from, long),
            false => self.first::<4>(steps, attacks, from, long),
        };
        let sure = self.sure(attacks, from, long);
        let grid = tidy(60.0 * rate / long / split, first / rate);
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

    /// Where in a beat of `long` frames the beat is: where the most attacks
    /// are, those of the lows above all.
    fn phase(&self, attacks: &[Attack], long: f64) -> f64 {
        const PLACES: usize = 96;
        let mut sums = [0.0f32; PLACES];
        for attack in attacks {
            let place = (attack.at / long).fract() * PLACES as f64;
            let weight = attack.strong + 2.0 * attack.low;
            // Shared by the places next to it.
            for (away, share) in [
                (PLACES - 2, 0.3),
                (PLACES - 1, 0.7),
                (0, 1.0),
                (1, 0.7),
                (2, 0.3),
            ] {
                sums[(place as usize + away) % PLACES] += weight * share;
            }
        }
        let most = (0..PLACES).fold(0, |most, at| if sums[at] > sums[most] { at } else { most });
        (most as f64 + 0.5) / PLACES as f64 * long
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

    /// The first beat of the first bar that is heard. A bar begins where the
    /// lows attack and the snare does not, where the chord changes, and above
    /// all where the music does. A bar has `BAR` of what is `long`.
    fn first<const BAR: usize>(
        &self,
        steps: &[[f32; 3]],
        attacks: &[Attack],
        from: f64,
        long: f64,
    ) -> f64 {
        let audible = attacks.first().map_or(0.0, |a| a.at) - 0.03 * self.rate as f64;
        let begin = libm::ceil((audible - from) / long);
        let beats = ((self.frames as f64 - from) / long - begin).max(0.0) as usize;
        // Where the beat begins, counted in so many pieces a second.
        let place = |beat: usize, each: f64| {
            let at = from + (begin + beat as f64) * long;
            (at / self.rate as f64 * each).max(0.0) as usize
        };
        let means: Vec<[f32; 3]> = (0..beats)
            .map(|beat| {
                let end = place(beat + 1, HOPS as f64).min(self.loud.len());
                let hops = &self.loud[place(beat, HOPS as f64).min(end)..end];
                let mut sums = [1e-6f32; 3];
                for hop in hops {
                    (sums.iter_mut().zip(hop)).for_each(|(sum, p)| *sum += p / hops.len() as f32);
                }
                sums.map(libm::logf)
            })
            .collect();
        // How the music changes from the bar before to the one after.
        let changes = |beat: usize| -> f32 {
            if beat < BAR || beat + BAR > beats {
                return 0.0;
            }
            let change = (0..3).map(|band| {
                let sum = |beats: &[[f32; 3]]| beats.iter().map(|m| m[band]).sum::<f32>();
                let (before, after) = (&means[beat - BAR..beat], &means[beat..beat + BAR]);
                (sum(after) - sum(before)).abs() / BAR as f32
            });
            let change = change.sum::<f32>().min(6.0);
            change * change
        };
        // The notes of the beats, one after the other.
        let each = self.rate as f64 / self.every as f64;
        let mut before = [0.0; TONES];
        // For each beat of a bar: changes, chords, lows and mids.
        let mut cues = [[0.0f32; BAR]; 4];
        for beat in 0..beats {
            let end = place(beat + 1, each).min(self.notes.len());
            let tones = tones(&self.notes[place(beat, each).min(end)..end], each);
            let same: f32 = tones.iter().zip(before).map(|(a, b)| a * b).sum();
            before = tones;
            let at = place(beat, STEPS);
            let around = &steps[at.saturating_sub(2).min(steps.len())..(at + 3).min(steps.len())];
            let most = |band: usize| around.iter().map(|s| s[band]).fold(0.0, f32::max);
            let heard = [changes(beat), 1.0 - same.min(1.0), most(0), most(1)];
            (cues.iter_mut().zip(heard)).for_each(|(cue, heard)| cue[beat % BAR] += heard);
        }
        // What tells the beats of a bar apart, each cue by its share.
        let score = |at: usize| -> f32 {
            let share = |cue: &[f32; BAR]| cue[at] / cue.iter().sum::<f32>().max(1e-3);
            let tells = 2.0 * share(&cues[0]) + 2.0 * share(&cues[1]) + share(&cues[2]);
            match BAR {
                // Of half beats those that are the beats attack the most.
                8 => {
                    let heard = |at: usize| cues[2][at] + cues[3][at];
                    let beats: f32 = (at % 2..BAR).step_by(2).map(heard).sum();
                    tells + beats / (0..BAR).map(heard).sum::<f32>().max(1e-3)
                }
                _ => tells - share(&cues[3]),
            }
        };
        // The song begins with a bar unless another beat stands out.
        let begins = score(0) + 0.2 / BAR as f32;
        let bar = (1..BAR).fold((0, begins), |best, at| match score(at) > best.1 {
            true => (at, score(at)),
            false => best,
        });
        from + (begin + bar.0 as f64) * long
    }
}

/// The half tones listened to, from the lowest A of a bass on.
const TONES: usize = 48;

/// How loud each half tone is in a beat, all of them together 1.
fn tones(notes: &[f32], rate: f64) -> [f32; TONES] {
    // The attack is left out: it holds every tone.
    let notes = &notes[notes.len() / 6..];
    let mut tones = [0.0f32; TONES];
    for (n, tone) in tones.iter_mut().enumerate() {
        let hz = 55.0 * libm::exp2(n as f64 / 12.0);
        let twice = 2.0 * libm::cos(core::f64::consts::TAU * hz / rate);
        let (mut a, mut b) = (0.0f64, 0.0f64);
        for (at, note) in notes.iter().enumerate() {
            // Faded in and out, so that a tone is not heard in the next.
            let x = at as f64 / notes.len() as f64;
            (a, b) = (*note as f64 * x * (1.0 - x) + twice * a - b, a);
        }
        *tone = libm::sqrt((a * a + b * b - twice * a * b).max(0.0)) as f32;
    }
    let whole = tones.iter().map(|t| t * t).sum::<f32>().sqrt().max(1e-9);
    tones.map(|tone| tone / whole)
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
