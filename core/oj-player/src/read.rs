//! Reading a song at any place and any pace.

use crate::Song;

/// Zero crossings of the kernel on each side of the place read.
const SIDE: usize = 32;
/// Steps of the table between two zero crossings: read with a straight line
/// between two of them, which is off by less than -95 dB.
const FINE: usize = 256;
/// The Kaiser window's shape: what the kernel should not let through is held
/// to about -90 dB.
const SHAPE: f64 = 9.0;
/// The most frames of the song that one frame of sound may move on by.
pub(crate) const FASTEST: f64 = 8.0;
/// The most frames made in one go, and the frames of the song that takes.
pub(crate) const GO: usize = 128;
pub(crate) const REACH: usize = 2 * SIDE * FASTEST as usize + GO * FASTEST as usize + 2;

/// A sound at a place between its frames: a sinc under a Kaiser window, 64
/// frames of the song wide. Where the song is read faster than it is played
/// it is wider and lets through less, so that nothing folds back below 20 kHz:
/// what does, above it, nobody hears.
pub(crate) struct Kernel {
    /// For each step between two crossings, the kernel at each crossing on
    /// from there.
    table: Vec<[f32; SIDE]>,
    /// The frames of the song around what is being made.
    around: Vec<[f32; 2]>,
}

/// The modified Bessel function of order 0.
fn bessel(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..32 {
        term *= (x / 2.0 / k as f64) * (x / 2.0 / k as f64);
        sum += term;
    }
    sum
}

impl Kernel {
    pub(crate) fn new() -> Kernel {
        let mut table = vec![[0.0; SIDE]; FINE + 1];
        let whole = bessel(SHAPE);
        for (step, row) in table.iter_mut().enumerate() {
            let part = step as f64 / FINE as f64;
            let sine = libm::sin(core::f64::consts::PI * part);
            for (crossing, value) in row.iter_mut().enumerate() {
                let x = crossing as f64 + part;
                let sinc = match x == 0.0 {
                    true => 1.0,
                    false => sine / (core::f64::consts::PI * x),
                };
                let turned = if crossing % 2 == 1 { -sinc } else { sinc };
                let inside = x / SIDE as f64;
                let inside = libm::sqrt((1.0 - inside * inside).max(0.0));
                *value = (turned * bessel(SHAPE * inside) / whole) as f32;
            }
        }
        Kernel {
            table,
            around: vec![[0.0; 2]; REACH],
        }
    }

    /// Fill `out` with the song from the frame `at` on, `pace` frames of it
    /// for each frame of sound. At a pace of 1 from a whole frame on these
    /// are the song's own samples, untouched.
    pub(crate) fn read(
        &mut self,
        song: &Song,
        round: bool,
        at: f64,
        pace: f64,
        out: &mut [[f32; 2]],
    ) {
        let from = libm::floor(at);
        if pace == 1.0 && at == from {
            return song.copy(from as i64, round, out);
        }
        let pace = pace.clamp(0.0, FASTEST);
        let narrow = if pace > 1.0 { 1.0 / pace } else { 1.0 };
        let side = libm::ceil(SIDE as f64 / narrow) as usize;
        let first = from as i64 + 1 - side as i64;
        let count = 2 * side + 1 + libm::ceil(out.len() as f64 * pace) as usize;
        let around = &mut self.around[..count.min(REACH)];
        song.copy(first, round, around);
        for (n, frame) in out.iter_mut().enumerate() {
            let place = at - first as f64 + n as f64 * pace;
            let base = place as usize;
            // How far the frame before the place is from it, and the one after.
            let part = place - base as f64;
            let [mut left, mut right] = [0.0f32; 2];
            for (away, step) in [(part, -1isize), (1.0 - part, 1)] {
                let mut index = if step < 0 { base } else { base + 1 };
                let mut x = (away * narrow * FINE as f64) as f32;
                let on = (narrow * FINE as f64) as f32;
                for _ in 0..side {
                    let whole = x as usize;
                    let (crossing, fine) = (whole / FINE, whole % FINE);
                    if crossing >= SIDE {
                        break;
                    }
                    let (a, b) = (self.table[fine][crossing], self.table[fine + 1][crossing]);
                    let weight = a + (b - a) * (x - whole as f32);
                    let [l, r] = around[index];
                    left += l * weight;
                    right += r * weight;
                    x += on;
                    index = index.wrapping_add_signed(step);
                }
            }
            let narrow = narrow as f32;
            *frame = [left * narrow, right * narrow];
        }
    }
}
