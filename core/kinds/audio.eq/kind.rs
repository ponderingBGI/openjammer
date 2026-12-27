use core::arch::wasm32::*;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// How many samples a moving dial keeps its place for, before the next step.
const STEP: usize = 16;

/// The inputs in the order of `State::at`.
const DIALS: [usize; 7] = [IN_LOW, IN_LOW_FREQ, IN_MID, IN_MID_FREQ, IN_MID_Q, IN_HIGH, IN_HIGH_FREQ];

/// Where the dials have glided to, what the three bands do there, and the
/// integrators of each band for up to two channels.
pub struct State {
    at: [f32; 7],
    bands: [Band; 3],
    memory: [[[f32; 2]; 3]; 2],
    started: u32,
}

/// One band: a state-variable filter with trapezoid integrators (Simper), and
/// how much of the sound, its middle and its low part it gives.
#[derive(Clone, Copy)]
struct Band {
    a: [f32; 3],
    m: [f32; 3],
}

#[inline(always)]
fn quiet4(input: &[f32]) -> bool {
    let n = input.len();
    let n4 = n & !3;
    let ptr = input.as_ptr();
    let mut acc = i32x4_splat(0);
    let mut i = 0;
    while i < n4 {
        let v = unsafe { v128_load(ptr.add(i) as *const v128) };
        acc = v128_or(acc, i32x4_shl(v, 1));
        i += 4;
    }
    if v128_any_true(acc) {
        return false;
    }
    while i < n {
        if input[i] != 0.0 {
            return false;
        }
        i += 1;
    }
    true
}

#[inline(always)]
fn memory_zero(memory: &[[[f32; 2]; 3]; 2], channels: usize) -> bool {
    for ch in 0..channels {
        for b in 0..3 {
            if memory[ch][b][0] != 0.0 || memory[ch][b][1] != 0.0 {
                return false;
            }
        }
    }
    true
}

pub fn process(state: &mut State, p: &Ports) {
    let channels = p.channels(IN_AUDIO).min(2);
    let to = DIALS.map(|dial| p.value(dial));
    if state.started == 0 {
        (state.at, state.started) = (to, 1);
        state.bands = bands(&to, p.sample_rate);
    }
    if state.at == to {
        if memory_zero(&state.memory, channels)
            && (0..channels).all(|c| quiet4(p.input_channel(IN_AUDIO, c)))
        {
            for channel in 0..channels {
                p.output_channel(OUT_AUDIO, channel).fill(0.0);
            }
            return;
        }
        let b = state.bands;
        for channel in 0..channels {
            let input = p.input_channel(IN_AUDIO, channel);
            let output = p.output_channel(OUT_AUDIO, channel);
            let mut memory = state.memory[channel];
            for (out, &x) in output.iter_mut().zip(input) {
                let mut x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                for (band, held) in b.iter().zip(&mut memory) {
                    let [a1, a2, a3] = band.a;
                    let v3 = x - held[1];
                    let v1 = a1 * held[0] + a2 * v3;
                    let v2 = held[1] + a2 * held[0] + a3 * v3;
                    held[0] = flush(2.0 * v1 - held[0]);
                    held[1] = flush(2.0 * v2 - held[1]);
                    x = band.m[0] * x + band.m[1] * v1 + band.m[2] * v2;
                }
                *out = x;
            }
            state.memory[channel] = memory;
        }
        return;
    }
    let glide = smoothing(0.02, p.sample_rate / STEP as f32);
    let mut from = 0;
    while from < p.frames {
        let until = (from + STEP).min(p.frames);
        if state.at != to {
            for (at, to) in state.at.iter_mut().zip(to) {
                *at += glide * (to - *at);
                // Close enough to be there, and then exactly there: at 0 dB a
                // band leaves the sound as it is.
                if abs(to - *at) < 1.0e-4 * (1.0 + abs(to)) {
                    *at = to;
                }
            }
            state.bands = bands(&state.at, p.sample_rate);
        }
        for channel in 0..channels {
            let input = &p.input_channel(IN_AUDIO, channel)[from..until];
            let output = &mut p.output_channel(OUT_AUDIO, channel)[from..until];
            let mut memory = state.memory[channel];
            for (out, &x) in output.iter_mut().zip(input) {
                let mut x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                for (band, held) in state.bands.iter().zip(&mut memory) {
                    let [a1, a2, a3] = band.a;
                    let v3 = x - held[1];
                    let v1 = a1 * held[0] + a2 * v3;
                    let v2 = held[1] + a2 * held[0] + a3 * v3;
                    held[0] = flush(2.0 * v1 - held[0]);
                    held[1] = flush(2.0 * v2 - held[1]);
                    x = band.m[0] * x + band.m[1] * v1 + band.m[2] * v2;
                }
                *out = x;
            }
            state.memory[channel] = memory;
        }
        from = until;
    }
}

/// What the three bands do with the dials at these places.
fn bands(at: &[f32; 7], sample_rate: f32) -> [Band; 3] {
    let [low, low_freq, mid, mid_freq, mid_q, high, high_freq] = *at;
    // Under 45% of the sample rate, where tan is still tame.
    let turn = |hz: f32| tan(3.141_592_7 * hz.min(0.45 * sample_rate) / sample_rate);
    // A shelf as steep as it gets without a bump beside it.
    const FLAT: f32 = 1.414_213_6;
    let a = half(low);
    let low = band(turn(low_freq) / root(a), FLAT, [1.0, FLAT * (a - 1.0), a * a - 1.0]);
    let a = half(mid);
    let k = 1.0 / (mid_q * a);
    let mid = band(turn(mid_freq), k, [1.0, k * (a * a - 1.0), 0.0]);
    let a = half(high);
    let high = band(turn(high_freq) * root(a), FLAT, [a * a, FLAT * (1.0 - a) * a, 1.0 - a * a]);
    [low, mid, high]
}

fn band(g: f32, k: f32, m: [f32; 3]) -> Band {
    let a1 = 1.0 / (1.0 + g * (g + k));
    Band { a: [a1, g * a1, g * g * a1], m }
}

/// Half of so many decibels, as a factor. Exactly 1 at 0.
fn half(decibels: f32) -> f32 {
    key_hz(69.0 + 12.0 * 0.083_048_2 * decibels) / 440.0
}

/// Tangent of `x` radians from 0 to 1.42, to about one part in a million. The prelude's
/// `sine` is off by about 1% near zero, which would move a low band.
fn tan(x: f32) -> f32 {
    let x2 = x * x;
    // Taylor series of sine to x^13 and cosine to x^12.
    let mut sin = 1.0;
    let mut cos = 1.0;
    for n in (1..7).rev() {
        let n = n as f32;
        sin = 1.0 - x2 / ((2.0 * n) * (2.0 * n + 1.0)) * sin;
        cos = 1.0 - x2 / ((2.0 * n - 1.0) * (2.0 * n)) * cos;
    }
    x * sin / cos
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
