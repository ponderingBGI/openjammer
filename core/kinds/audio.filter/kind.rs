use core::arch::wasm32::*;

/// The two integrators of the filter, for each of up to two channels, plus
/// cached filter coefficients for the last `(cutoff, resonance, rate)`.
pub struct State {
    ic1: [f32; 2],
    ic2: [f32; 2],
    cached_cutoff: f32,
    cached_res: f32,
    cached_rate: f32,
    k: f32,
    a1: f32,
    a2: f32,
    a3: f32,
}

/// The loudest sample the filter takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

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

pub fn process(state: &mut State, p: &Ports) {
    let channels = p.channels(IN_AUDIO).min(2);
    if state.ic1[0] == 0.0 && state.ic2[0] == 0.0 && (channels < 2 || (state.ic1[1] == 0.0 && state.ic2[1] == 0.0)) {
        let silent = (0..channels).all(|c| quiet4(p.input_channel(IN_AUDIO, c)));
        if silent {
            for channel in 0..channels {
                p.output_channel(OUT_AUDIO, channel).fill(0.0);
            }
            return;
        }
    }
    // A state-variable filter with trapezoid integrators (Zavalishin, Simper).
    // It has the responses of the cookbook biquad and stays stable when the
    // cutoff or the resonance moves, which a biquad does not promise.
    let mode = (p.value(IN_MODE) + 0.5) as u32;
    // Keep the cutoff under 45% of the sample rate, where tan is still tame.
    let rate = p.sample_rate;
    let cutoff = p.value(IN_CUTOFF).min(0.45 * rate);
    let resonance = p.value(IN_RESONANCE);
    if state.cached_rate != rate || state.cached_cutoff != cutoff || state.cached_res != resonance {
        state.cached_rate = rate;
        state.cached_cutoff = cutoff;
        state.cached_res = resonance;
        let g = tan(3.141_592_7 * cutoff / rate);
        let k = 1.0 / resonance;
        let a1 = 1.0 / (1.0 + g * (g + k));
        state.k = k;
        state.a1 = a1;
        state.a2 = g * a1;
        state.a3 = g * g * a1;
    }
    let (k, a1, a2, a3) = (state.k, state.a1, state.a2, state.a3);
    for channel in 0..channels {
        let (mut ic1, mut ic2) = (state.ic1[channel], state.ic2[channel]);
        let input = p.input_channel(IN_AUDIO, channel);
        let output = p.output_channel(OUT_AUDIO, channel);
        match mode {
            0 => {
                for (out, &x) in output.iter_mut().zip(input) {
                    let v0 = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                    let v3 = v0 - ic2;
                    let v1 = a1 * ic1 + a2 * v3;
                    let v2 = ic2 + a2 * ic1 + a3 * v3;
                    ic1 = flush(2.0 * v1 - ic1);
                    ic2 = flush(2.0 * v2 - ic2);
                    *out = v2;
                }
            }
            1 => {
                for (out, &x) in output.iter_mut().zip(input) {
                    let v0 = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                    let v3 = v0 - ic2;
                    let v1 = a1 * ic1 + a2 * v3;
                    let v2 = ic2 + a2 * ic1 + a3 * v3;
                    ic1 = flush(2.0 * v1 - ic1);
                    ic2 = flush(2.0 * v2 - ic2);
                    *out = v0 - k * v1 - v2;
                }
            }
            2 => {
                for (out, &x) in output.iter_mut().zip(input) {
                    let v0 = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                    let v3 = v0 - ic2;
                    let v1 = a1 * ic1 + a2 * v3;
                    let v2 = ic2 + a2 * ic1 + a3 * v3;
                    ic1 = flush(2.0 * v1 - ic1);
                    ic2 = flush(2.0 * v2 - ic2);
                    // Scaled by k so that the peak at the cutoff is at 0 dB.
                    *out = k * v1;
                }
            }
            _ => {
                for (out, &x) in output.iter_mut().zip(input) {
                    let v0 = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                    let v3 = v0 - ic2;
                    let v1 = a1 * ic1 + a2 * v3;
                    let v2 = ic2 + a2 * ic1 + a3 * v3;
                    ic1 = flush(2.0 * v1 - ic1);
                    ic2 = flush(2.0 * v2 - ic2);
                    *out = v0 - k * v1;
                }
            }
        }
        state.ic1[channel] = ic1;
        state.ic2[channel] = ic2;
    }
}

/// Tangent of `x` radians from 0 to 1.42, to about one part in a million. The prelude's
/// `sine` is off by about 1% near zero, which would move a low cutoff.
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
#[inline(always)]
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
