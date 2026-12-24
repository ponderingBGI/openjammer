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
}

pub const HOUSE: [&str; 3] = ["x...x...x...x...", "....x.......x...", "..x...x...x...x."];
pub const ROCK: [&str; 3] = ["x.......x.x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
pub const HOP: [&str; 3] = ["x......x..x.....", "....x.......x...", "x.x.x.x.x.x.x.x."];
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
            let long = [0.25, 0.15, 0.04][drum];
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
                    _ => 0.15 * hiss * fall * (n % 2) as f64,
                } as f32;
            }
        };
        let step = 15.0 / self.bpm;
        let bars = ((self.seconds - self.first) / step / 16.0) as usize + 1;
        for bar in self.intro..bars {
            for (drum, pattern) in self.drums.iter().enumerate() {
                for (n, at) in pattern.bytes().enumerate() {
                    if at == b'x' {
                        let late = (n % 2) as f64 * self.swing;
                        let place = (bar * 16 + n) as f64 + late;
                        hit(&mut out, self.first + place * step, drum);
                    }
                }
            }
        }
        // Chords that change with the bar.
        for (n, out) in out.iter_mut().enumerate() {
            let t = n as f64 / rate - self.first;
            if t >= 0.0 {
                let bar = (t / step / 16.0) as usize;
                let root = [220.0, 174.6, 261.6, 196.0][bar % 4];
                let chord = [1.0, 1.2599, 1.4983]
                    .iter()
                    .map(|up| (TAU * root * up * t).sin());
                *out += (chord.sum::<f64>() * 0.04) as f32;
            }
        }
        out
    }
}
