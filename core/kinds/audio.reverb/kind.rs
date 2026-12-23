// Freeverb (Jezar at Dreampoint, public domain): eight feedback combs with a
// low-pass in their loop, then four all-passes in a row, for each side. The
// right side's lines are a little longer, which makes the two sides differ.

/// Samples a comb holds: room for its longest length at up to 220 kHz.
const COMB: usize = 8192;
/// Samples an all-pass holds.
const PASS: usize = 4096;

/// Lengths at 44.1 kHz, from the original.
const COMBS: [f32; 8] = [
    1116.0, 1188.0, 1277.0, 1356.0, 1422.0, 1491.0, 1557.0, 1617.0,
];
const PASSES: [f32; 4] = [556.0, 441.0, 341.0, 225.0];
/// How much longer the right side's lines are.
const SPREAD: f32 = 23.0;

/// How much of the input goes into the combs, from the original.
const INPUT: f32 = 0.03;
/// The loudest sample the reverb takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// Samples worked out in one go. Each line goes through them on its own, which
/// lets the processor take four at a time.
const RUN: usize = 64;

/// The lines of both sides: combs 0 to 7 and all-passes 0 to 3 are the left.
pub struct State {
    combs: [[f32; COMB]; 16],
    comb_at: [u32; 16],
    /// The last output of each comb's low-pass.
    lows: [f32; 16],
    passes: [[f32; PASS]; 8],
    pass_at: [u32; 8],
    /// Samples in a row in which every line took in silence.
    silent: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    // The original's mapping: room size 0..1 is feedback 0.7..0.98, damping
    // 0..1 is a low-pass coefficient of 0..0.4.
    let feedback = 0.7 + 0.28 * p.value(IN_SIZE);
    let damp = 0.4 * p.value(IN_DAMPING);
    let mix = p.value(IN_MIX);
    let scale = p.sample_rate / 44_100.0;
    let length = |at_44k: f32, right: bool, room: usize| {
        let spread = if right { SPREAD } else { 0.0 };
        (((at_44k + spread) * scale) as usize).clamp(1, room)
    };
    let stereo = p.channels(IN_AUDIO) > 1;
    let left_in = p.input_channel(IN_AUDIO, 0);
    let right_in = p.input_channel(IN_AUDIO, if stereo { 1 } else { 0 });
    let left_out = p.output_channel(OUT_AUDIO, 0);
    let right_out = p.output_channel(OUT_AUDIO, 1);
    // Once every line has been filled with silence the tail is over, and more
    // silence gives silence: nothing to do until a sound comes in.
    let longest = length(COMBS[7], true, COMB) as u32;
    let quiet = |input: &[f32]| input.iter().all(|x| *x == 0.0);
    if state.silent >= longest && quiet(left_in) && quiet(right_in) {
        left_out.fill(0.0);
        right_out.fill(0.0);
        return;
    }
    let mut start = 0;
    while start < p.frames {
        let run = RUN.min(p.frames - start);
        let mut dry = [[0.0f32; RUN]; 2];
        let mut into = [0.0f32; RUN];
        for i in 0..run {
            dry[0][i] = tame(left_in[start + i]);
            dry[1][i] = tame(right_in[start + i]);
            into[i] = (dry[0][i] + dry[1][i]) * 0.5 * INPUT;
        }
        let mut kept = 0;
        for (side, out) in [&mut *left_out, &mut *right_out].into_iter().enumerate() {
            let mut wet = [0.0f32; RUN];
            for four in 0..2 {
                let c = side * 8 + four * 4;
                let mut len = [0; 4];
                for (len, at_44k) in len.iter_mut().zip(&COMBS[four * 4..]) {
                    *len = length(*at_44k, side == 1, COMB);
                }
                kept |= combs(
                    &mut state.combs[c..c + 4],
                    &mut state.comb_at[c..c + 4],
                    &mut state.lows[c..c + 4],
                    len,
                    (damp, feedback),
                    &into[..run],
                    &mut wet[..run],
                );
            }
            for (i, at_44k) in PASSES.iter().enumerate() {
                let a = side * 4 + i;
                let line = &mut state.passes[a][..length(*at_44k, side == 1, PASS)];
                kept |= pass(line, &mut state.pass_at[a], &mut wet[..run]);
            }
            for i in 0..run {
                out[start + i] = dry[side][i] * (1.0 - mix) + wet[i] * mix;
            }
        }
        state.silent = if kept == 0 {
            state.silent.saturating_add(run as u32)
        } else {
            0
        };
        start += run;
    }
}

/// Four combs side by side: each takes in `into` and adds what comes out to
/// `wet`. Gives 0 when nothing but silence went into their lines.
fn combs(
    lines: &mut [[f32; COMB]],
    at: &mut [u32],
    lows: &mut [f32],
    len: [usize; 4],
    (damp, feedback): (f32, f32),
    into: &[f32],
    wet: &mut [f32],
) -> u32 {
    let ([a, b, c, d], [at_a, at_b, at_c, at_d]) = (lines, at) else {
        return 0;
    };
    let mut low = [lows[0], lows[1], lows[2], lows[3]];
    let mut kept = 0;
    let mut done = 0;
    while done < into.len() {
        // As far as the first of the four goes before it starts over.
        let from = [*at_a, *at_b, *at_c, *at_d].map(|at| at as usize);
        let mut run = into.len() - done;
        for i in 0..4 {
            run = run.min(len[i] - from[i]);
        }
        let a = &mut a[from[0]..from[0] + run];
        let b = &mut b[from[1]..from[1] + run];
        let c = &mut c[from[2]..from[2] + run];
        let d = &mut d[from[3]..from[3] + run];
        let into = &into[done..done + run];
        let wet = &mut wet[done..done + run];
        for i in 0..run {
            let out = [a[i], b[i], c[i], d[i]];
            let mut keep = [0.0f32; 4];
            for k in 0..4 {
                low[k] = flush(out[k] * (1.0 - damp) + low[k] * damp);
                keep[k] = flush(into[i] + low[k] * feedback);
            }
            [a[i], b[i], c[i], d[i]] = keep;
            kept |= keep[0].to_bits() | keep[1].to_bits() | keep[2].to_bits() | keep[3].to_bits();
            wet[i] = wet[i] + out[0] + out[1] + out[2] + out[3];
        }
        for (at, (from, len)) in [&mut *at_a, at_b, at_c, at_d]
            .into_iter()
            .zip(from.iter().zip(len))
        {
            *at = ((from + run) % len) as u32;
        }
        done += run;
    }
    lows.copy_from_slice(&low);
    kept
}

/// One all-pass over `wet`, in place. Gives 0 when nothing but silence went
/// into its line.
fn pass(line: &mut [f32], at: &mut u32, wet: &mut [f32]) -> u32 {
    let mut kept = 0;
    let mut done = 0;
    while done < wet.len() {
        let from = *at as usize;
        let run = (wet.len() - done).min(line.len() - from);
        for (held, sum) in line[from..from + run]
            .iter_mut()
            .zip(&mut wet[done..done + run])
        {
            let was = *held;
            *held = flush(*sum + was * 0.5);
            kept |= held.to_bits();
            *sum = was - *sum;
        }
        *at = ((from + run) % line.len()) as u32;
        done += run;
    }
    kept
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
