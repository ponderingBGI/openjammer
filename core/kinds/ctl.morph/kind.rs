/// Where the fader is on its way to `at`.
pub struct State {
    now: f32,
    started: u32,
}

/// What a place holds at either end, and where it goes.
macro_rules! places {
    ($p:ident, $log:ident, $now:ident, $($n:literal $a:ident $b:ident $v:ident)*) => {
        $($p.set($v, between($p.value($a), $p.value($b), $now, $log >> ($n - 1) & 1 == 1));)*
    };
}

pub fn process(state: &mut State, p: &Ports) {
    let at = p.value(IN_AT);
    if state.started == 0 {
        (state.now, state.started) = (at, 1);
    }
    // All of the way takes `glide` seconds, a part of it as much less.
    let (time, glide) = (p.seconds(), p.value(IN_GLIDE));
    let step = if glide > time { time / glide } else { 1.0 };
    state.now += (at - state.now).clamp(-step, step);
    let (now, log) = (state.now, p.value(IN_LOG) as u32);
    p.set(OUT_NOW, now);
    places!(p, log, now,
        1 IN_A1 IN_B1 OUT_V1
        2 IN_A2 IN_B2 OUT_V2
        3 IN_A3 IN_B3 OUT_V3
        4 IN_A4 IN_B4 OUT_V4
        5 IN_A5 IN_B5 OUT_V5
        6 IN_A6 IN_B6 OUT_V6
        7 IN_A7 IN_B7 OUT_V7
        8 IN_A8 IN_B8 OUT_V8
        9 IN_A9 IN_B9 OUT_V9
        10 IN_A10 IN_B10 OUT_V10
        11 IN_A11 IN_B11 OUT_V11
        12 IN_A12 IN_B12 OUT_V12
        13 IN_A13 IN_B13 OUT_V13
        14 IN_A14 IN_B14 OUT_V14
        15 IN_A15 IN_B15 OUT_V15
        16 IN_A16 IN_B16 OUT_V16
    );
}

/// `t` of the way from `a` to `b`: exactly `a` and `b` at its ends. By equal
/// ratios with `log`, as the ear hears pitch, where neither is zero or below.
fn between(a: f32, b: f32, t: f32, log: bool) -> f32 {
    if log && a > 0.0 && b > 0.0 && t > 0.0 && t < 1.0 {
        return (a as f64 * exp2(t as f64 * log2(b as f64 / a as f64))) as f32;
    }
    a * (1.0 - t) + b * t
}

/// The power of 2 that a number above zero is, to about one part in ten million.
fn log2(x: f64) -> f64 {
    let bits = x.to_bits();
    let whole = (bits >> 52) as i64 - 1023;
    // 1 to 2, whose logarithm is 2 atanh((m - 1) / (m + 1)).
    let m = f64::from_bits(bits & ((1 << 52) - 1) | 1023 << 52);
    let z = (m - 1.0) / (m + 1.0);
    let (mut sum, mut term) = (0.0, z);
    for n in 0..8 {
        sum += term / (2 * n + 1) as f64;
        term *= z * z;
    }
    whole as f64 + 2.0 * core::f64::consts::LOG2_E * sum
}

/// 2 to the power `x`, to about one part in ten million.
fn exp2(x: f64) -> f64 {
    let whole = x as i64;
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.7 by its series.
    let (mut sum, mut term) = (1.0, 1.0);
    for n in 1..12 {
        term *= f / n as f64;
        sum += term;
    }
    sum * f64::from_bits(((whole.clamp(-1022, 1023) + 1023) as u64) << 52)
}
