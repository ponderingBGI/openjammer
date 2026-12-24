//! Songs made here, of which the beat is known.

use super::noise;
use std::f64::consts::TAU;

/// A drum pattern of sixteenths, a bar long: kick, snare and hat.
pub struct Song {
    pub rate: u32,
    pub bpm: f64,
    /// Where the first downbeat is.
    pub first: f64,
    pub seconds: f64,
    pub drums: [&'static str; 3],
    /// How late every second sixteenth is, in sixteenths.
    pub swing: f64,
    /// How far a hit is off, in seconds.
    pub loose: f64,
    /// Bars before the drums come in.
    pub intro: usize,
    /// The sixteenths a bass plays in a bar.
    pub bass: &'static str,
    /// Sixteenths of drums before the first downbeat.
    pub pickup: usize,
    /// The hats ring on, as open ones do.
    pub open: bool,
    /// Each 8 bars begin on a crash, and the drums rest in the last 8 of 32.
    pub parts: bool,
    /// One chord all the way.
    pub still: bool,
}

pub const HOUSE: [&str; 3] = ["x...x...x...x...", "....x.......x...", "..x...x...x...x."];
pub const ROCK: [&str; 3] = ["x.......x.x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
pub const HOP: [&str; 3] = ["x......x..x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
pub const AMEN: [&str; 3] = ["x.x.......xx....", "....x..x.x..x..x", "x.x.x.x.x.x.x.x."];
pub const HALF: [&str; 3] = ["x.....x.........", "........x.......", "x.x.x.x.x.x.x.x."];
pub const BREAK: [&str; 3] = ["x.........x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];

impl Default for Song {
    fn default() -> Song {
        Song {
            rate: 44_100,
            bpm: 120.0,
            first: 0.0,
            seconds: 100.0,
            drums: HOUSE,
            swing: 0.0,
            loose: 0.0,
            intro: 0,
            bass: "",
            pickup: 0,
            open: false,
            parts: false,
            still: false,
        }
    }
}

impl Song {
    pub fn make(&self) -> Vec<f32> {
        let rate = self.rate as f64;
        let mut out = vec![0.0f32; (self.seconds * rate) as usize];
        let white = noise(40_000);
        let mut seed = 7u32;
        let mut hit = |out: &mut [f32], at: f64, drum: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let off = (seed >> 8) as f64 / (1u32 << 24) as f64 * 2.0 - 1.0;
            let start = ((at + off * self.loose) * rate).round().max(0.0) as usize;
            let long = [0.25, 0.15, if self.open { 0.2 } else { 0.04 }, 1.2][drum];
            for n in 0..(long * rate) as usize {
                let Some(out) = out.get_mut(start + n) else {
                    return;
                };
                let t = n as f64 / rate;
                let fall = (-t * 5.0 / long).exp();
                let hiss = white[(n + (seed as usize >> 20) * 7) % white.len()] as f64;
                *out += match drum {
                    0 => 0.6 * (TAU * (50.0 * t + 4.0 * (1.0 - (-t * 40.0).exp()))).sin() * fall,
                    1 => 0.35 * ((TAU * 190.0 * t).sin() * 0.5 + hiss) * fall,
                    3 => 0.3 * hiss * fall,
                    _ => 0.15 * hiss * fall * (n % 2) as f64,
                } as f32;
            }
        };
        let step = 15.0 / self.bpm;
        let bars = ((self.seconds - self.first) / step / 16.0) as usize + 1;
        let roots = match self.still {
            true => [220.0; 4],
            false => [220.0, 174.6, 261.6, 196.0],
        };
        for bar in 0..bars {
            let rests = bar < self.intro || self.parts && bar % 32 >= 24;
            for (drum, pattern) in self.drums.iter().enumerate() {
                for (n, at) in pattern.bytes().enumerate() {
                    let late = (n % 2) as f64 * self.swing;
                    let place = (bar * 16 + n) as f64 + late;
                    if at == b'x' && !rests {
                        hit(&mut out, self.first + place * step, drum);
                    }
                    if at == b'x' && bar == 0 && n + self.pickup >= 16 {
                        hit(&mut out, self.first + (place - 16.0) * step, drum);
                    }
                }
            }
            if self.parts && bar % 8 == 0 {
                hit(&mut out, self.first + (bar * 16) as f64 * step, 3);
            }
            for (n, _) in self.bass.bytes().enumerate().filter(|(_, at)| *at == b'x') {
                let start = ((self.first + (bar * 16 + n) as f64 * step) * rate) as usize;
                for (n, out) in out
                    .iter_mut()
                    .skip(start)
                    .take((step * rate * 1.6) as usize)
                    .enumerate()
                {
                    let t = n as f64 / rate;
                    let swell = (t * 200.0).min(1.0) * (-t * 6.0).exp();
                    *out += (0.35 * (TAU * roots[bar % 4] / 4.0 * t).sin() * swell) as f32;
                }
            }
        }
        // Chords that change with the bar.
        for (n, out) in out.iter_mut().enumerate() {
            let t = n as f64 / rate - self.first;
            if t >= 0.0 {
                let bar = (t / step / 16.0) as usize;
                let root = roots[bar % 4];
                let chord = [1.0, 1.2599, 1.4983]
                    .iter()
                    .map(|up| (TAU * root * up * t).sin());
                *out += (chord.sum::<f64>() * 0.04) as f32;
            }
        }
        out
    }
}
