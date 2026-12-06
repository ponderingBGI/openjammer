/// The two integrators of the filter, for each of up to two channels.
pub struct State {
    ic1: [f32; 2],
    ic2: [f32; 2],
}

/// The loudest sample the filter takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

pub fn process(state: &mut State, p: &Ports) {
    // A state-variable filter with trapezoid integrators (Zavalishin, Simper).
    // It has the responses of the cookbook biquad and stays stable when the
    // cutoff or the resonance moves, which a biquad does not promise.
    let mode = (p.value(IN_MODE) + 0.5) as u32;
    // Keep the cutoff under 45% of the sample rate, where tan is still tame.
    let cutoff = p.value(IN_CUTOFF).min(0.45 * p.sample_rate);
    let g = tan(3.141_592_7 * cutoff / p.sample_rate);
    let k = 1.0 / p.value(IN_RESONANCE);
    let a1 = 1.0 / (1.0 + g * (g + k));
    let (a2, a3) = (g * a1, g * g * a1);
    for channel in 0..p.channels(IN_AUDIO).min(2) {
        let (mut ic1, mut ic2) = (state.ic1[channel], state.ic2[channel]);
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            let v0 = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            let v3 = v0 - ic2;
            let v1 = a1 * ic1 + a2 * v3;
            let v2 = ic2 + a2 * ic1 + a3 * v3;
            ic1 = flush(2.0 * v1 - ic1);
            ic2 = flush(2.0 * v2 - ic2);
            *out = match mode {
                0 => v2,
                1 => v0 - k * v1 - v2,
                // Scaled by k so that the peak at the cutoff is at 0 dB.
                2 => k * v1,
                _ => v0 - k * v1,
            };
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
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
