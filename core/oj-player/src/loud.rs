//! How loud a song is by ear: its integrated loudness as ITU-R BS.1770-5
//! measures it, in LUFS, and its highest sample.

/// A block is this many pieces long, and one begins with each piece.
const PIECES: usize = 4;
/// Pieces in a second.
const EACH: u64 = 10;
/// As quiet as this, in LUFS, is silence.
pub const SILENCE: f64 = -70.0;
/// So far under the mean a block counts for nothing, as a power.
const GATE: f64 = 0.1;

/// A filter of the second order, at 64 bits: it turns at 38 Hz.
#[derive(Clone, Copy)]
struct Filter {
    b: [f64; 3],
    a: [f64; 2],
}

impl Filter {
    fn run(&self, z: &mut [f64; 2], x: f64) -> f64 {
        let y = self.b[0] * x + z[0];
        z[0] = self.b[1] * x - self.a[0] * y + z[1];
        z[1] = self.b[2] * x - self.a[1] * y;
        y
    }

    /// The two filters of K-weighting. The standard gives them for 48 kHz;
    /// these are the analogue ones behind them, for any rate.
    fn weighting(rate: f64) -> [Filter; 2] {
        let turn = |hz: f64| libm::tan(core::f64::consts::PI * hz / rate);
        let (k, q) = (turn(1_681.974_450_955_533), 0.707_175_236_955_419_6);
        // 4 dB more above, as a head in the way of the sound makes it.
        let high = libm::pow(10.0, 3.999_843_853_973_347 / 20.0);
        let mid = libm::pow(high, 0.499_666_774_154_541_6);
        let whole = 1.0 + k / q + k * k;
        let shelf = Filter {
            b: [
                (high + mid * k / q + k * k) / whole,
                2.0 * (k * k - high) / whole,
                (high - mid * k / q + k * k) / whole,
            ],
            a: [2.0 * (k * k - 1.0) / whole, (1.0 - k / q + k * k) / whole],
        };
        let (k, q) = (turn(38.135_470_876_024_44), 0.500_327_037_323_877_3);
        let whole = 1.0 + k / q + k * k;
        let pass = Filter {
            b: [1.0, -2.0, 1.0],
            a: [2.0 * (k * k - 1.0) / whole, (1.0 - k / q + k * k) / whole],
        };
        [shelf, pass]
    }
}

/// Listens to how loud a song is while it is read.
pub struct Loud {
    rate: u64,
    weighting: [Filter; 2],
    /// What each side's two filters hold.
    held: [[[f64; 2]; 2]; 2],
    /// The power of the piece being made, and the frame it ends before.
    power: f64,
    frames: u64,
    end: u64,
    pieces: Vec<f32>,
    peak: f32,
}

impl Loud {
    pub fn new(rate: u32) -> Loud {
        Loud {
            rate: rate as u64,
            weighting: Filter::weighting(rate as f64),
            held: [[[0.0; 2]; 2]; 2],
            power: 0.0,
            frames: 0,
            end: rate as u64 / EACH,
            pieces: Vec::new(),
            peak: 0.0,
        }
    }

    /// The next frame, of one or two samples. One is heard from both sides.
    pub fn push(&mut self, frame: &[f32]) {
        for (x, held) in frame.iter().zip(&mut self.held) {
            self.peak = self.peak.max(x.abs());
            let [shelf, pass] = &self.weighting;
            let bright = shelf.run(&mut held[0], *x as f64);
            let y = pass.run(&mut held[1], bright);
            self.power += y * y * (3 - frame.len().min(2)) as f64;
        }
        self.frames += 1;
        if self.frames == self.end {
            let from = self.pieces.len() as u64 * self.rate / EACH;
            self.pieces
                .push((self.power / (self.end - from) as f64) as f32);
            self.power = 0.0;
            self.end = (self.pieces.len() as u64 + 1) * self.rate / EACH;
        }
    }

    /// The highest sample.
    pub fn peak(&self) -> f32 {
        self.peak
    }

    /// The loudness of all that was heard, in LUFS, and [`SILENCE`] for
    /// what is that quiet or shorter than a block.
    pub fn whole(&self) -> f64 {
        let blocks = || {
            let sums = self.pieces.windows(PIECES);
            sums.map(|block| block.iter().map(|p| *p as f64).sum::<f64>() / PIECES as f64)
        };
        let over = |least: f64| {
            let (sum, count) = blocks()
                .filter(|power| *power > least)
                .fold((0.0, 0.0), |(sum, count), power| (sum + power, count + 1.0));
            if count > 0.0 {
                sum / count
            } else {
                0.0
            }
        };
        let silence = libm::pow(10.0, (SILENCE + 0.691) / 10.0);
        let mean = over(silence.max(over(silence) * GATE));
        if mean <= silence {
            return SILENCE;
        }
        -0.691 + 10.0 * libm::log10(mean)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// So many seconds of a tone, its height in dB under full scale.
    fn tone(loud: &mut Loud, rate: u32, sides: usize, hertz: f64, db: f64, seconds: f64) {
        for n in 0..(rate as f64 * seconds) as usize {
            let turn = core::f64::consts::TAU * hertz * n as f64 / rate as f64;
            let x = (libm::pow(10.0, db / 20.0) * libm::sin(turn)) as f32;
            loud.push(&[x; 2][..sides]);
        }
    }

    #[test]
    fn a_tone_is_as_loud_as_the_standard_says_at_any_rate() {
        for rate in [44_100, 48_000, 96_000] {
            for sides in [1, 2] {
                let mut loud = Loud::new(rate);
                tone(&mut loud, rate, sides, 1000.0, -20.0, 5.0);
                assert!(
                    (loud.whole() + 20.0).abs() < 0.05,
                    "{rate}: {}",
                    loud.whole()
                );
                assert!((loud.peak() - 0.1).abs() < 1e-3);
            }
        }
    }

    #[test]
    fn what_is_far_quieter_than_the_rest_counts_for_nothing() {
        // As in EBU Tech 3341, case 3: only the 60 seconds at -23 count.
        let mut loud = Loud::new(48_000);
        for (db, seconds) in [(-36.0, 10.0), (-23.0, 60.0), (-36.0, 10.0)] {
            tone(&mut loud, 48_000, 2, 1000.0, db, seconds);
        }
        assert!((loud.whole() + 23.0).abs() < 0.1, "{}", loud.whole());
        let mut quiet = Loud::new(48_000);
        tone(&mut quiet, 48_000, 2, 1000.0, -80.0, 2.0);
        assert_eq!(quiet.whole(), SILENCE);
    }
}
