// A room as a network of delay lines: what comes in is first smeared by four
// all-passes on its own side, then goes round eight lines that all feed each
// other, so that echoes soon come too thick to be heard one by one. Each line
// has an all-pass in it, which makes them thicker still, and gets a little
// longer and shorter all the time, so that no pitch stands out and rings.

/// Lines of the room, and the samples one holds: the longest at 192 kHz.
const LINES: usize = 8;
const LINE: usize = 16_384;
/// Samples a line's all-pass holds, and one on the way in.
const PASS: usize = 4096;
/// All-passes on the way in, on each side.
const SMEARS: usize = 4;

/// Seconds round each line, all-pass left out; no two share an echo.
const LENGTHS: [f32; LINES] = [
    0.0379, 0.0423, 0.0467, 0.0521, 0.0571, 0.0631, 0.0701, 0.0773,
];
/// Seconds in the all-pass of each line.
const INNER: [f32; LINES] = [
    0.0089, 0.0101, 0.0067, 0.0113, 0.0079, 0.0127, 0.0059, 0.0097,
];
/// Seconds in the all-passes on the way in, left and right.
const SMEAR: [[f32; SMEARS]; 2] = [
    [0.0048, 0.0036, 0.0127, 0.0093],
    [0.0051, 0.0033, 0.0119, 0.0099],
];
/// How much of what an all-pass holds goes round in it.
const SMEAR_GAIN: [f32; SMEARS] = [0.7, 0.7, 0.6, 0.6];
const INNER_GAIN: f32 = 0.5;

/// Which way round each line is heard on the left and on the right: the two
/// have as much in common as not.
const HEARD: [[f32; LINES]; 2] = [
    [1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0],
    [1.0, -1.0, 1.0, -1.0, -1.0, 1.0, -1.0, 1.0],
];
/// How loud the first echoes are, and the room after them.
const FIRST: f32 = 0.2;
const AFTER: f32 = 0.56;

/// Seconds by which a line gets longer and shorter, and how often a second
/// the first and the last of them do.
const SWAY: f32 = 0.00012;
const SLOWEST: f32 = 0.31;
const FASTEST: f32 = 0.93;

/// The loudest sample the reverb takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// Samples worked out in one go. No line is shorter, so each goes through them
/// on its own, which lets the processor take four at a time.
const RUN: usize = 64;
/// How many more a line that sways reads in that time.
const SPAN: usize = 4;

pub struct State {
    lines: [[f32; LINE]; LINES],
    inner: [[f32; PASS]; LINES],
    smears: [[[f32; PASS]; SMEARS]; 2],
    /// Where the next sample goes, in every line.
    at: u32,
    /// The last output of each line's low-pass.
    lows: [f32; LINES],
    /// Where in its sway each line is, in turns.
    sway: [f32; LINES],
    /// Samples in a row in which every line took in silence.
    silent: u32,
    /// What each line keeps of a sound and how much its low-pass holds back,
    /// and the dials and the rate they were worked out for.
    keep: [f32; LINES],
    damp: [f32; LINES],
    known: [f32; 3],
}

pub fn process(state: &mut State, p: &Ports) {
    // Size 0 to 1 is a sound that falls to 0.7 to 0.98 of itself every 31 ms,
    // damping a low-pass that takes the highs down sooner, as in Freeverb,
    // which this replaced: a song's rooms ring as long as they did.
    let keeps = 0.7 + 0.28 * p.value(IN_SIZE);
    let soft = 0.04 + 0.36 * p.value(IN_DAMPING);
    let mix = p.value(IN_MIX);
    let rate = p.sample_rate;
    let stereo = p.channels(IN_AUDIO) > 1;
    let left_in = p.input_channel(IN_AUDIO, 0);
    let right_in = p.input_channel(IN_AUDIO, if stereo { 1 } else { 0 });
    let left_out = p.output_channel(OUT_AUDIO, 0);
    let right_out = p.output_channel(OUT_AUDIO, 1);
    // Once every line has been filled with silence the tail is over, and more
    // silence gives silence: nothing to do until a sound comes in but to sway
    // on, so that a sound finds the same room whatever was heard in it before.
    let quiet = |input: &[f32]| input.iter().all(|x| *x == 0.0);
    if state.silent as usize >= LINE && quiet(left_in) && quiet(right_in) {
        for (k, sway) in state.sway.iter_mut().enumerate() {
            let mut left = p.frames;
            while left > 0 {
                let run = RUN.min(left);
                *sway += pace(k, rate) * run as f32;
                if *sway >= 1.0 {
                    *sway -= 1.0;
                }
                left -= run;
            }
        }
        left_out.fill(0.0);
        right_out.fill(0.0);
        return;
    }
    let samples = |seconds: f32, room: usize| ((seconds * rate) as usize).clamp(RUN, room - 1);
    let mut inner = [0usize; LINES];
    let mut length = [0.0f32; LINES];
    let swing = SWAY * rate;
    let turned = state.known != [keeps, soft, rate];
    state.known = [keeps, soft, rate];
    // The highs that are left after 31 ms.
    let highs = (1.0 - soft) / (1.0 + soft);
    for k in 0..LINES {
        inner[k] = samples(INNER[k], PASS);
        length[k] = (LENGTHS[k] * rate).clamp(RUN as f32 + swing + 2.0, LINE as f32 - swing - 3.0);
        if turned {
            let round = (length[k] + inner[k] as f32) / rate / 0.03125;
            state.keep[k] = power(keeps, round);
            let highs = power(highs, round);
            state.damp[k] = (1.0 - highs) / (1.0 + highs);
        }
    }
    let (keep, damp) = (state.keep, state.damp);
    let mut smear = [[0usize; SMEARS]; 2];
    for (side, smear) in smear.iter_mut().enumerate() {
        for (smear, seconds) in smear.iter_mut().zip(SMEAR[side]) {
            *smear = samples(seconds, PASS);
        }
    }
    let mut start = 0;
    while start < p.frames {
        let run = RUN.min(p.frames - start);
        let at = state.at as usize;
        let mut dry = [[0.0f32; RUN]; 2];
        for i in 0..run {
            dry[0][i] = tame(left_in[start + i]);
            dry[1][i] = tame(right_in[start + i]);
        }
        let mut kept = 0;
        // On the way in.
        let mut first = dry;
        for side in 0..2 {
            for s in 0..SMEARS {
                let line = &mut state.smears[side][s];
                kept |= pass(line, at, smear[side][s], SMEAR_GAIN[s], &mut first[side], run);
            }
        }
        // What comes out of each line, dulled and as much quieter as its way
        // was long.
        let mut out = [[0.0f32; LINES]; RUN];
        for k in 0..LINES {
            let line = &state.lines[k];
            let from = length[k] + swing * sine(state.sway[k]);
            state.sway[k] += pace(k, rate) * run as f32;
            if state.sway[k] >= 1.0 {
                state.sway[k] -= 1.0;
            }
            let to = length[k] + swing * sine(state.sway[k]);
            let step = (to - from) / run as f32;
            // The samples it may read, in one piece, then between them.
            let least = from.min(to) as usize;
            let most = from.max(to) as usize + 1;
            let mut near = [0.0f32; RUN + SPAN];
            let first = (at + LINE - most) % LINE;
            let need = run + most - least;
            if first + need <= LINE {
                near[..need].copy_from_slice(&line[first..first + need]);
            } else {
                for (i, near) in near[..need].iter_mut().enumerate() {
                    *near = line[(first + i) % LINE];
                }
            }
            let place = most as f32 - from;
            let last = place + (1.0 - step) * (run - 1) as f32;
            let whole = place as usize;
            let mut sound = [0.0f32; RUN];
            if last as usize == whole + run - 1 {
                // The place between two samples hardly moves: four at a time.
                let part = place - whole as f32;
                let (near, far) = (&near[whole..whole + RUN], &near[whole + 1..whole + 1 + RUN]);
                for i in 0..RUN {
                    sound[i] = near[i] + (far[i] - near[i]) * (part - step * i as f32);
                }
            } else {
                for (i, sound) in sound[..run].iter_mut().enumerate() {
                    let place = place + (1.0 - step) * i as f32;
                    let whole = (place as usize).min(RUN + SPAN - 2);
                    *sound = near[whole] + (near[whole + 1] - near[whole]) * (place - whole as f32);
                }
            }
            for (out, sound) in out.iter_mut().zip(sound) {
                out[k] = sound;
            }
        }
        let mut lows = state.lows;
        let mut wet = [[0.0f32; RUN]; 2];
        let mut into = [[0.0f32; RUN]; LINES];
        for i in 0..run {
            for k in 0..LINES {
                lows[k] = flush(out[i][k] + (lows[k] - out[i][k]) * damp[k]);
            }
            let (mut left, mut right) = (0.0, 0.0);
            let mut x = [0.0f32; LINES];
            for k in 0..LINES {
                left += lows[k] * HEARD[0][k];
                right += lows[k] * HEARD[1][k];
                x[k] = lows[k] * keep[k];
            }
            wet[0][i] = first[0][i] * FIRST + left * AFTER;
            wet[1][i] = first[1][i] * FIRST + right * AFTER;
            // Every line feeds every other as much (a Hadamard matrix).
            let x = blend(x);
            for k in 0..LINES {
                into[k][i] = flush(x[k] + first[k % 2][i] * 0.5);
            }
        }
        state.lows = lows;
        for k in 0..LINES {
            kept |= pass(&mut state.inner[k], at, inner[k], INNER_GAIN, &mut into[k], run);
            let line = &mut state.lines[k];
            for (i, x) in into[k][..run].iter().enumerate() {
                line[(at + i) % LINE] = *x;
                kept |= x.to_bits();
            }
        }
        for i in 0..run {
            left_out[start + i] = dry[0][i] * (1.0 - mix) + wet[0][i] * mix;
            right_out[start + i] = dry[1][i] * (1.0 - mix) + wet[1][i] * mix;
        }
        state.at = ((at + run) % LINE) as u32;
        state.silent = if kept << 1 == 0 {
            state.silent.saturating_add(run as u32)
        } else {
            0
        };
        start += run;
    }
}

/// The part of its sway line `k` goes through in a sample.
fn pace(k: usize, rate: f32) -> f32 {
    (SLOWEST + (FASTEST - SLOWEST) * k as f32 / (LINES - 1) as f32) / rate
}

/// Each of eight as a sum of all of them, half of the signs turned, and all
/// together as loud as before.
fn blend(x: [f32; LINES]) -> [f32; LINES] {
    let [a, b, c, d, e, f, g, h] = x;
    let (a, b, c, d) = (a + e, b + f, c + g, d + h);
    let (e, f, g, h) = (x[0] - x[4], x[1] - x[5], x[2] - x[6], x[3] - x[7]);
    let [a, b, c, d, e, f, g, h] = [a + c, b + d, a - c, b - d, e + g, f + h, e - g, f - h];
    [a + b, a - b, c + d, c - d, e + f, e - f, g + h, g - h].map(|x| x * 0.353_553_4)
}

/// An all-pass of `length` samples over `sound`, in place. Gives 0 when
/// nothing but silence went into its line.
fn pass(line: &mut [f32; PASS], at: usize, length: usize, gain: f32, sound: &mut [f32; RUN], run: usize) -> u32 {
    let (from, to) = ((at + PASS - length) % PASS, at % PASS);
    // Seldom does either end of the line lie inside: then one by one.
    if from + run > PASS || to + run > PASS {
        let mut kept = 0;
        for (i, x) in sound[..run].iter_mut().enumerate() {
            let was = line[(from + i) % PASS];
            let held = flush(*x + was * gain);
            line[(to + i) % PASS] = held;
            kept |= held.to_bits();
            *x = was - held * gain;
        }
        return kept;
    }
    let mut held = [0.0f32; RUN];
    held[..run].copy_from_slice(&line[from..from + run]);
    let mut kept = 0;
    for (x, was) in sound.iter_mut().zip(&mut held) {
        let new = flush(*x + *was * gain);
        *x = *was - new * gain;
        *was = new;
    }
    for new in &held[..run] {
        kept |= new.to_bits();
    }
    line[to..to + run].copy_from_slice(&held[..run]);
    kept
}

/// `base`, from 0.1 to 1, to the power `x`.
fn power(base: f32, x: f32) -> f32 {
    // Its logarithm, by the series of the inverse hyperbolic tangent.
    let z = (base - 1.0) as f64 / (base + 1.0) as f64;
    let (mut sum, mut term) = (0.0, z);
    let mut n = 1.0;
    while n < 60.0 {
        sum += term / n;
        term *= z * z;
        n += 2.0;
    }
    exp2(2.0 * sum * core::f64::consts::LOG2_E * x as f64) as f32
}

/// 2 to the power `x`, to about one part in ten million.
fn exp2(x: f64) -> f64 {
    if x < -1000.0 {
        return 0.0;
    }
    // The whole number nearest to x, rounding down from a half.
    let mut whole = (x + 0.5) as i64;
    if whole as f64 > x + 0.5 {
        whole -= 1;
    }
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.35 by its series to the ninth power.
    let mut sum = 1.0;
    let mut term = 1.0;
    for n in 1..10 {
        term *= f / n as f64;
        sum += term;
    }
    if whole < -1022 {
        return 0.0;
    }
    sum * f64::from_bits(((whole.min(1023) + 1023) as u64) << 52)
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
