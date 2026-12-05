// Freeverb (Jezar at Dreampoint, public domain): eight feedback combs with a
// low-pass in their loop, then four all-passes in a row, for each side. The
// right side's lines are a little longer, which makes the two sides differ.

/// Samples a comb holds: room for its longest length at up to 220 kHz.
const COMB: usize = 8192;
/// Samples an all-pass holds.
const PASS: usize = 4096;

/// Lengths at 44.1 kHz, from the original.
const COMBS: [f32; 8] = [1116.0, 1188.0, 1277.0, 1356.0, 1422.0, 1491.0, 1557.0, 1617.0];
const PASSES: [f32; 4] = [556.0, 441.0, 341.0, 225.0];
/// How much longer the right side's lines are.
const SPREAD: f32 = 23.0;

/// How much of the input goes into the combs, from the original.
const INPUT: f32 = 0.03;
/// The loudest sample the reverb takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// The lines of both sides: combs 0 to 7 and all-passes 0 to 3 are the left.
pub struct State {
    combs: [[f32; COMB]; 16],
    comb_at: [u32; 16],
    /// The last output of each comb's low-pass.
    lows: [f32; 16],
    passes: [[f32; PASS]; 8],
    pass_at: [u32; 8],
}

pub fn process(state: &mut State, p: &Ports) {
    // The original's mapping: room size 0..1 is feedback 0.7..0.98, damping
    // 0..1 is a low-pass coefficient of 0..0.4.
    let feedback = 0.7 + 0.28 * p.value(IN_SIZE);
    let damp = 0.4 * p.value(IN_DAMPING);
    let mix = p.value(IN_MIX);
    let scale = p.sample_rate / 44_100.0;
    let mut comb_len = [0usize; 16];
    let mut pass_len = [0usize; 8];
    for (i, len) in comb_len.iter_mut().enumerate() {
        let spread = if i < 8 { 0.0 } else { SPREAD };
        *len = (((COMBS[i % 8] + spread) * scale) as usize).clamp(1, COMB);
    }
    for (i, len) in pass_len.iter_mut().enumerate() {
        let spread = if i < 4 { 0.0 } else { SPREAD };
        *len = (((PASSES[i % 4] + spread) * scale) as usize).clamp(1, PASS);
    }
    let stereo = p.channels(IN_AUDIO) > 1;
    let left_in = p.input_channel(IN_AUDIO, 0);
    let right_in = p.input_channel(IN_AUDIO, if stereo { 1 } else { 0 });
    let left_out = p.output_channel(OUT_AUDIO, 0);
    let right_out = p.output_channel(OUT_AUDIO, 1);
    for i in 0..p.frames {
        let left = tame(left_in[i]);
        let right = tame(right_in[i]);
        let into = (left + right) * 0.5 * INPUT;
        let mut wet = [0.0f32; 2];
        for (side, sum) in wet.iter_mut().enumerate() {
            for c in side * 8..side * 8 + 8 {
                let at = (state.comb_at[c] as usize) % comb_len[c];
                let out = state.combs[c][at];
                state.lows[c] = flush(out * (1.0 - damp) + state.lows[c] * damp);
                state.combs[c][at] = flush(into + state.lows[c] * feedback);
                state.comb_at[c] = ((at + 1) % comb_len[c]) as u32;
                *sum += out;
            }
            for a in side * 4..side * 4 + 4 {
                let at = (state.pass_at[a] as usize) % pass_len[a];
                let held = state.passes[a][at];
                state.passes[a][at] = flush(*sum + held * 0.5);
                state.pass_at[a] = ((at + 1) % pass_len[a]) as u32;
                *sum = held - *sum;
            }
        }
        left_out[i] = left * (1.0 - mix) + wet[0] * mix;
        right_out[i] = right * (1.0 - mix) + wet[1] * mix;
    }
}

/// A sample held to the loudest the reverb takes; one that is not a number
/// is silence.
fn tame(x: f32) -> f32 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(-LOUDEST, LOUDEST)
    }
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
