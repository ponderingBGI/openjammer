// A room as a network of delay lines: what comes in is first smeared by four
// all-passes on its own side, then goes round eight lines that all feed each
// other, so that echoes soon come too thick to be heard one by one. Each line
// has an all-pass in it, which makes them thicker still, and gets a little
// longer and shorter all the time, so that no pitch stands out and rings.

use core::arch::wasm32::*;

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
    /// How many more samples of silence every line takes until nothing is left
    /// in it. None at the start: a reverb that has heard nothing yet touches
    /// none of its memory.
    rings: u32,
    /// What each line keeps of a sound and how much its low-pass holds back,
    /// how long it and its all-pass are, and those on the way in, in samples,
    /// and the dials and the rate they were worked out for.
    keep: [f32; LINES],
    damp: [f32; LINES],
    length: [f32; LINES],
    inner_length: [u32; LINES],
    smear_length: [[u32; SMEARS]; 2],
    known: [f32; 3],
}

/// True when every sample in `input` is zero (+0.0 or -0.0).
#[inline(always)]
fn quiet4(input: &[f32]) -> bool {
    let n = input.len();
    let n4 = n & !3;
    let ptr = input.as_ptr();
    let mut acc = i32x4_splat(0);
    let mut i = 0;
    while i < n4 {
        let v = unsafe { v128_load(ptr.add(i) as *const v128) };
        // Clear sign bit so -0.0 counts as silence, matching `*x == 0.0`.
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
    // Size 0 to 1 is a sound that falls to 0.7 to 0.98 of itself every 31 ms,
    // damping a low-pass that takes the highs down sooner, as in Freeverb,
    // which this replaced: a song's rooms ring as long as they did.
    let rate = p.sample_rate;
    let stereo = p.channels(IN_AUDIO) > 1;
    let left_in = p.input_channel(IN_AUDIO, 0);
    let right_in = p.input_channel(IN_AUDIO, if stereo { 1 } else { 0 });
    let left_out = p.output_channel(OUT_AUDIO, 0);
    let right_out = p.output_channel(OUT_AUDIO, 1);
    // Once every line has been filled with silence the tail is over, and more
    // silence gives silence: nothing to do until a sound comes in but to sway
    // on, so that a sound finds the same room whatever was heard in it before.
    if state.rings == 0 && quiet4(left_in) && (!stereo || quiet4(right_in)) {
        let dt = p.frames as f32 / rate;
        for (k, sway) in state.sway.iter_mut().enumerate() {
            *sway += (SLOWEST + (FASTEST - SLOWEST) * k as f32 / (LINES - 1) as f32) * dt;
            if *sway >= 1.0 {
                *sway -= (*sway as i32) as f32;
            }
        }
        left_out.fill(0.0);
        right_out.fill(0.0);
        return;
    }
    let keeps = 0.7 + 0.28 * p.value(IN_SIZE);
    let soft = 0.04 + 0.36 * p.value(IN_DAMPING);
    let mix = p.value(IN_MIX);
    let swing = SWAY * rate;
    if state.known != [keeps, soft, rate] {
        state.known = [keeps, soft, rate];
        let samples = |seconds: f32| ((seconds * rate) as usize).clamp(RUN, PASS - 1) as u32;
        // The highs that are left after 31 ms.
        let highs = (1.0 - soft) / (1.0 + soft);
        for k in 0..LINES {
            let inner = samples(INNER[k]);
            let length = (LENGTHS[k] * rate).clamp(RUN as f32 + swing + 2.0, LINE as f32 - swing - 3.0);
            let round = (length + inner as f32) / rate / 0.03125;
            state.keep[k] = power(keeps, round);
            let highs = power(highs, round);
            state.damp[k] = (1.0 - highs) / (1.0 + highs);
            state.length[k] = length;
            state.inner_length[k] = inner;
        }
        state.smear_length = SMEAR.map(|side| side.map(samples));
    }
    let mut start = 0;
    while start < p.frames {
        let run = RUN.min(p.frames - start);
        let sound = [&left_in[start..start + run], &right_in[start..start + run]];
        let out = [&mut left_out[start..start + run], &mut right_out[start..start + run]];
        // A whole run, which nearly all are, goes through code of its own, for
        // which the compiler knows how long everything is.
        match run {
            RUN => work_out(state, sound, out, mix, rate, RUN),
            run => work_out(state, sound, out, mix, rate, run),
        }
        start += run;
    }
}

/// The next `run` samples.
#[inline(always)]
fn work_out(state: &mut State, sound: [&[f32]; 2], out: [&mut [f32]; 2], mix: f32, rate: f32, run: usize) {
    let (keep, damp, length, swing) = (state.keep, state.damp, state.length, SWAY * rate);
    let at = state.at as usize;
    let mut dry = [[0.0f32; RUN]; 2];
    let pos_loud = f32x4_splat(LOUDEST);
    let neg_loud = f32x4_splat(-LOUDEST);
    let run4 = run & !3;
    for (dry, src) in dry.iter_mut().zip(sound) {
        let sp = src.as_ptr();
        let dp = dry.as_mut_ptr();
        let mut i = 0;
        while i < run4 {
            unsafe {
                let x = v128_load(sp.add(i) as *const v128);
                let valid = f32x4_eq(x, x);
                let clamped = f32x4_pmin(f32x4_pmax(x, neg_loud), pos_loud);
                v128_store(dp.add(i) as *mut v128, v128_and(clamped, valid));
            }
            i += 4;
        }
        while i < run {
            dry[i] = tame(src[i]);
            i += 1;
        }
    }
    let mut kept = 0u32;
    // On the way in.
    let mut first = dry;
    for side in 0..2 {
        for s in 0..SMEARS {
            let line = &mut state.smears[side][s];
            kept |= pass(line, at, state.smear_length[side][s] as usize, SMEAR_GAIN[s], &mut first[side], run, false);
        }
    }
    // What comes out of each line, dulled and as much quieter as its way
    // was long.
    let mut lines = [[0.0f32; RUN]; LINES];
    let mut wrap_buf = [0.0f32; RUN + SPAN];
    for k in 0..LINES {
        let line = &state.lines[k];
        let from = length[k] + swing * sine(state.sway[k]);
        state.sway[k] += pace(k, rate) * run as f32;
        if state.sway[k] >= 1.0 {
            state.sway[k] -= 1.0;
        }
        let to = length[k] + swing * sine(state.sway[k]);
        let step = (to - from) / run as f32;
        // The samples it may read: zero-copy borrow when not wrapping the ring.
        let least = from.min(to) as usize;
        let most = from.max(to) as usize + 1;
        let first_idx = (at + LINE - most) % LINE;
        let need = run + most - least;
        let near: &[f32] = if first_idx + need <= LINE {
            &line[first_idx..first_idx + need]
        } else {
            let tail = LINE - first_idx;
            wrap_buf[..tail].copy_from_slice(&line[first_idx..LINE]);
            wrap_buf[tail..need].copy_from_slice(&line[..need - tail]);
            &wrap_buf[..need]
        };
        let place = most as f32 - from;
        let last = place + (1.0 - step) * (run - 1) as f32;
        let whole = place as usize;
        let dst = &mut lines[k];
        if run == RUN && last as usize == whole + RUN - 1 && whole + RUN < need {
            // The place between two samples hardly moves: four at a time.
            let part = place - whole as f32;
            let mut tv = f32x4(part, part - step, part - 2.0 * step, part - 3.0 * step);
            let step4 = f32x4_splat(-4.0 * step);
            let np = unsafe { near.as_ptr().add(whole) };
            let dp = dst.as_mut_ptr();
            let mut i = 0;
            while i < RUN {
                unsafe {
                    let a = v128_load(np.add(i) as *const v128);
                    let b = v128_load(np.add(i + 1) as *const v128);
                    let y = f32x4_add(a, f32x4_mul(f32x4_sub(b, a), tv));
                    v128_store(dp.add(i) as *mut v128, y);
                }
                tv = f32x4_add(tv, step4);
                i += 4;
            }
        } else {
            for (i, sample) in dst[..run].iter_mut().enumerate() {
                let place = place + (1.0 - step) * i as f32;
                let whole = (place as usize).min(need - 2);
                *sample = near[whole] + (near[whole + 1] - near[whole]) * (place - whole as f32);
            }
        }
    }
    let mut wet = [[0.0f32; RUN]; 2];
    let mut into = [[0.0f32; RUN]; LINES];
    // The eight lines side by side in two vectors, a sample at a time; what
    // lies after a short run is silence and is not kept.
    let [mut low, mut high] = halves(&state.lows);
    let ([damp_low, damp_high], [keep_low, keep_high]) = (halves(&damp), halves(&keep));
    let mut i = 0;
    while i < run {
        let [a, b, c, d, e, f, g, h] = lines.each_ref().map(|line| four(line, i));
        let came = [turned([a, b, c, d]), turned([e, f, g, h])];
        let mut fed = [[f32x4_splat(0.0); 4]; 2];
        let limit = 4.min(run - i);
        for j in 0..limit {
            let dulled = |out: v128, last: v128, damp: v128| {
                flush4(f32x4_add(out, f32x4_mul(f32x4_sub(last, out), damp)))
            };
            low = dulled(came[0][j], low, damp_low);
            high = dulled(came[1][j], high, damp_high);
            let (left, right) = heard(low, high);
            let dry0 = first[0][i + j];
            let dry1 = first[1][i + j];
            wet[0][i + j] = dry0 * FIRST + left * AFTER;
            wet[1][i + j] = dry1 * FIRST + right * AFTER;
            // Every line feeds every other as much (a Hadamard matrix).
            let x = blend(f32x4_mul(low, keep_low), f32x4_mul(high, keep_high));
            let h0 = dry0 * 0.5;
            let h1 = dry1 * 0.5;
            let new = f32x4(h0, h1, h0, h1);
            fed[0][j] = flush4(f32x4_add(x[0], new));
            fed[1][j] = flush4(f32x4_add(x[1], new));
        }
        let [a, b, c, d] = turned(fed[0]);
        let [e, f, g, h] = turned(fed[1]);
        for (into, fed) in into.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            put(into, i, fed);
        }
        i += 4;
    }
    put(&mut state.lows, 0, low);
    put(&mut state.lows, 4, high);
    for k in 0..LINES {
        kept |= pass(&mut state.inner[k], at, state.inner_length[k] as usize, INNER_GAIN, &mut into[k], run, true);
        let line = &mut state.lines[k];
        let (end, begin) = into[k][..run].split_at(run.min(LINE - at));
        line[at..at + end.len()].copy_from_slice(end);
        line[..begin.len()].copy_from_slice(begin);
    }
    let dry_g = 1.0 - mix;
    let dry_v = f32x4_splat(dry_g);
    let wet_v = f32x4_splat(mix);
    for (side, out) in out.into_iter().enumerate() {
        let dp = dry[side].as_ptr();
        let wp = wet[side].as_ptr();
        let op = out.as_mut_ptr();
        let mut i = 0;
        while i < run4 {
            unsafe {
                let d = v128_load(dp.add(i) as *const v128);
                let w = v128_load(wp.add(i) as *const v128);
                v128_store(op.add(i) as *mut v128, f32x4_add(f32x4_mul(d, dry_v), f32x4_mul(w, wet_v)));
            }
            i += 4;
        }
        while i < run {
            out[i] = dry[side][i] * dry_g + wet[side][i] * mix;
            i += 1;
        }
    }
    state.at = ((at + run) % LINE) as u32;
    state.rings = if kept << 1 == 0 {
        state.rings.saturating_sub(run as u32)
    } else {
        LINE as u32
    };
}

/// The part of its sway line `k` goes through in a sample.
fn pace(k: usize, rate: f32) -> f32 {
    (SLOWEST + (FASTEST - SLOWEST) * k as f32 / (LINES - 1) as f32) / rate
}

/// Four numbers from `at` on.
#[inline(always)]
fn four(from: &[f32], at: usize) -> v128 {
    unsafe { v128_load(from.as_ptr().add(at) as *const v128) }
}

#[inline(always)]
fn put(into: &mut [f32], at: usize, x: v128) {
    unsafe { v128_store(into.as_mut_ptr().add(at) as *mut v128, x) };
}

/// The bits that are set in any of the four.
#[inline(always)]
fn any(x: v128) -> u32 {
    let x = v128_or(x, i32x4_shuffle::<2, 3, 0, 1>(x, x));
    i32x4_extract_lane::<0>(x) as u32 | i32x4_extract_lane::<1>(x) as u32
}

#[inline(always)]
fn halves(all: &[f32; LINES]) -> [v128; 2] {
    [four(all, 0), four(all, 4)]
}

/// Four rows of four as their columns.
#[inline(always)]
fn turned([a, b, c, d]: [v128; 4]) -> [v128; 4] {
    let (ab, cd) = (i32x4_shuffle::<0, 4, 1, 5>(a, b), i32x4_shuffle::<0, 4, 1, 5>(c, d));
    let (ab_end, cd_end) = (i32x4_shuffle::<2, 6, 3, 7>(a, b), i32x4_shuffle::<2, 6, 3, 7>(c, d));
    [
        i32x4_shuffle::<0, 1, 4, 5>(ab, cd),
        i32x4_shuffle::<2, 3, 6, 7>(ab, cd),
        i32x4_shuffle::<0, 1, 4, 5>(ab_end, cd_end),
        i32x4_shuffle::<2, 3, 6, 7>(ab_end, cd_end),
    ]
}

/// The eight lines as they are heard on the left and on the right.
/// `HEARD[0] = [+, +, -, -, +, +, -, -]`, `HEARD[1] = [+, -, +, -, -, +, -, +]`.
#[inline(always)]
fn heard(low: v128, high: v128) -> (f32, f32) {
    let s = f32x4_add(low, high);
    let d = f32x4_sub(low, high);
    let left = (f32x4_extract_lane::<0>(s) + f32x4_extract_lane::<1>(s))
        - (f32x4_extract_lane::<2>(s) + f32x4_extract_lane::<3>(s));
    let right = (f32x4_extract_lane::<0>(d) - f32x4_extract_lane::<1>(d))
        + (f32x4_extract_lane::<2>(d) - f32x4_extract_lane::<3>(d));
    (left, right)
}

/// Each of eight as a sum of all of them, half of the signs turned, and all
/// together as loud as before.
#[inline(always)]
fn blend(low: v128, high: v128) -> [v128; 2] {
    [f32x4_add(low, high), f32x4_sub(low, high)].map(|x| {
        let (ab, cd) = (i32x4_shuffle::<0, 1, 0, 1>(x, x), i32x4_shuffle::<2, 3, 2, 3>(x, x));
        let x = i32x4_shuffle::<0, 1, 4, 5>(f32x4_add(ab, cd), f32x4_sub(ab, cd));
        let (ac, bd) = (i32x4_shuffle::<0, 2, 0, 2>(x, x), i32x4_shuffle::<1, 3, 1, 3>(x, x));
        let x = i32x4_shuffle::<0, 4, 1, 5>(f32x4_add(ac, bd), f32x4_sub(ac, bd));
        f32x4_mul(x, f32x4_splat(0.353_553_4))
    })
}

/// An all-pass of `length` samples over `sound`, in place. Gives 0 when
/// nothing but silence went into its line (and, when `track_out` is true,
/// nothing but silence came out into `sound`).
fn pass(
    line: &mut [f32; PASS],
    at: usize,
    length: usize,
    gain: f32,
    sound: &mut [f32; RUN],
    run: usize,
    track_out: bool,
) -> u32 {
    let (from, to) = ((at + PASS - length) % PASS, at % PASS);
    // Seldom does either end of the line lie inside: then one by one, as at
    // the end of a render that is no whole number of fours.
    if from + run > PASS || to + run > PASS || run % 4 != 0 {
        let mut kept = 0u32;
        for (i, x) in sound[..run].iter_mut().enumerate() {
            let was = line[(from + i) % PASS];
            let held = flush(*x + was * gain);
            line[(to + i) % PASS] = held;
            let out = was - held * gain;
            kept |= held.to_bits();
            if track_out {
                kept |= out.to_bits();
            }
            *x = out;
        }
        return kept;
    }
    // What it gives at a place it reads before it writes there: no line is
    // shorter than a run.
    let (gain, mut kept) = (f32x4_splat(gain), f32x4_splat(0.0));
    let mut i = 0;
    while i < run {
        let (x, was) = (four(sound, i), four(line, from + i));
        let new = flush4(f32x4_add(x, f32x4_mul(was, gain)));
        let out = f32x4_sub(was, f32x4_mul(new, gain));
        put(sound, i, out);
        put(line, to + i, new);
        kept = v128_or(kept, new);
        if track_out {
            kept = v128_or(kept, out);
        }
        i += 4;
    }
    any(kept)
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

/// [`flush`] for four.
#[inline(always)]
fn flush4(x: v128) -> v128 {
    v128_andnot(x, f32x4_lt(f32x4_abs(x), f32x4_splat(1.0e-20)))
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
