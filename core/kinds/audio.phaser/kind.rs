use core::arch::wasm32::*;

/// Filters in a row. Two of them take one tone out of the mix, so three are gone.
const STAGES: usize = 6;

/// The tone in the middle, as a key: 800 Hz.
const MIDDLE: f32 = 79.35;

/// How many keys it goes up and down at the full depth: two and a half octaves.
const FAR: f32 = 30.0;

/// The loudest sample the phaser takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// What each filter keeps and the last sample of the row, for each side, how
/// far the slow wave has gone, in turns, and the depth it has glided to.
pub struct State {
    kept: [[f32; STAGES]; 2],
    last: [f32; 2],
    turn: f32,
    depth: f32,
    started: u32,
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
fn state_silent(state: &State) -> bool {
    state.last[0] == 0.0
        && state.last[1] == 0.0
        && state.kept[0].iter().all(|&x| x == 0.0)
        && state.kept[1].iter().all(|&x| x == 0.0)
}

pub fn process(state: &mut State, p: &Ports) {
    let depth_to = p.value(IN_DEPTH);
    if state.started == 0 {
        (state.depth, state.started) = (depth_to, 1);
    }
    let step = p.value(IN_RATE) / p.sample_rate;
    let last = p.channels(IN_AUDIO) - 1;
    let in0 = p.input_channel(IN_AUDIO, 0);
    let in1 = p.input_channel(IN_AUDIO, 1.min(last));
    if state_silent(state) && quiet4(in0) && (last == 0 || quiet4(in1)) {
        state.depth = depth_to;
        state.turn += step * p.frames as f32;
        if state.turn >= 1.0 {
            state.turn -= (state.turn as i32) as f32;
        }
        p.output_channel(OUT_AUDIO, 0).fill(0.0);
        p.output_channel(OUT_AUDIO, 1).fill(0.0);
        return;
    }
    let glide = smoothing(0.05, p.sample_rate);
    let feedback = p.value(IN_FEEDBACK);
    // As loud as what came in, on the average of all tones.
    let (dry, wet) = (1.0 - p.value(IN_MIX), p.value(IN_MIX));
    let level = 1.0 / root(dry * dry + wet * wet / (1.0 - feedback * feedback));
    let (dry, wet) = (dry * level, wet * level);
    let inv_rate = 1.0 / p.sample_rate;
    let start = (state.turn, state.depth);
    for side in 0..2 {
        let (mut turn, mut depth) = start;
        let kept = &mut state.kept[side];
        let mut back = state.last[side];
        let input = if side == 0 { in0 } else { in1 };
        for (out, &x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            depth += glide * (depth_to - depth);
            // The right side is a quarter of a turn ahead, which makes it wide.
            let key = MIDDLE + FAR * depth * sine(turn + 0.25 * side as f32);
            let hold = hold(key_hz(key) * inv_rate);
            let mut through = x + feedback * back;
            for kept in kept.iter_mut() {
                let next = hold * through + *kept;
                *kept = flush(through - hold * next);
                through = next;
            }
            back = flush(through);
            turn += step;
            if turn >= 1.0 {
                turn -= 1.0;
            }
            *out = x * dry + through * wet;
        }
        state.last[side] = back;
        if side == 1 {
            (state.turn, state.depth) = (turn, depth);
        }
    }
}

/// What turns a filter by a quarter at a tone, given as turns a sample.
fn hold(tone: f32) -> f32 {
    let half = 0.5 * tone.min(0.45);
    let bend = sine(half) / sine(half + 0.25);
    (bend - 1.0) / (bend + 1.0)
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
