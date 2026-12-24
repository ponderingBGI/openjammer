// The functions that `oj-player`'s files call by the name of the `libm` crate,
// for a kind: it is built with no crate. The host puts this file in a kind
// that stretches sound.

/// Every number from here on is whole.
const WHOLE: f64 = 4_503_599_627_370_496.0;

pub fn floor(x: f64) -> f64 {
    if !(x > -WHOLE && x < WHOLE) {
        return x;
    }
    let whole = x as i64 as f64;
    whole - (whole > x) as u8 as f64
}

pub fn ceil(x: f64) -> f64 {
    -floor(-x)
}

/// Halves away from 0.
pub fn round(x: f64) -> f64 {
    let away = floor(x.abs());
    let near = away + (x.abs() - away >= 0.5) as u8 as f64;
    if x < 0.0 { -near } else { near }
}

/// Square root, by Newton's method.
pub fn sqrt(x: f64) -> f64 {
    if !(x > 0.0 && x < f64::INFINITY) {
        return if x < 0.0 { f64::NAN } else { x };
    }
    // Halving the exponent gives a first guess within a sixteenth.
    let mut r = f64::from_bits((x.to_bits() >> 1) + 0x1ff8_0000_0000_0000);
    for _ in 0..4 {
        r = 0.5 * (r + x / r);
    }
    r
}

pub fn sqrtf(x: f32) -> f32 {
    sqrt(x as f64) as f32
}

/// Natural logarithm.
pub fn logf(x: f32) -> f32 {
    if !(x > 0.0 && x < f32::INFINITY) {
        return if x == 0.0 { f32::NEG_INFINITY } else { x };
    }
    // x is 2 to the power e, times m from 1 to 2, and the logarithm of m is a
    // series in (m - 1) / (m + 1).
    let bits = (x as f64).to_bits();
    let e = (bits >> 52) as i64 - 1023;
    let m = f64::from_bits(bits & 0x000f_ffff_ffff_ffff | 0x3ff0_0000_0000_0000);
    let t = (m - 1.0) / (m + 1.0);
    let (mut sum, mut power) = (0.0, t);
    for n in 0..9 {
        sum += power / (2 * n + 1) as f64;
        power *= t * t;
    }
    (2.0 * sum + e as f64 * core::f64::consts::LN_2) as f32
}

/// Sine, for up to a few turns.
pub fn sin(x: f64) -> f64 {
    let x = x - core::f64::consts::TAU * round(x / core::f64::consts::TAU);
    let (mut sum, mut term) = (0.0, x);
    for n in 1..16 {
        sum += term;
        term *= -x * x / ((2 * n) * (2 * n + 1)) as f64;
    }
    sum
}

pub fn cos(x: f64) -> f64 {
    sin(x + core::f64::consts::FRAC_PI_2)
}
