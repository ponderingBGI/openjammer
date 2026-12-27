use core::arch::wasm32::*;

/// Samples a line holds: a little over 85 ms at 96 kHz.
const LENGTH: usize = 1 << 13;

/// The loudest sample the chorus takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// A line of past samples for each side, where the next one is written, how
/// far the slow wave has gone, in turns, and the delay and how far it swings
/// that the lines have glided to, in samples.
pub struct State {
    rings: u32,
    write: u32,
    turn: f32,
    delay: f32,
    swing: f32,
    started: u32,
    lines: [[f32; LENGTH]; 2],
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

pub fn process(state: &mut State, p: &Ports) {
    let last = p.channels(IN_AUDIO) - 1;
    let in0 = p.input_channel(IN_AUDIO, 0);
    let in1 = p.input_channel(IN_AUDIO, 1.min(last));
    let delay_to = p.value(IN_DELAY) * p.sample_rate;
    let swing_to = delay_to * p.value(IN_DEPTH);
    if state.started == 0 {
        (state.delay, state.swing, state.started) = (delay_to, swing_to, 1);
    }
    let step = p.value(IN_RATE) / p.sample_rate;
    if state.rings == 0 && quiet4(in0) && (last == 0 || quiet4(in1)) {
        state.delay = delay_to;
        state.swing = swing_to;
        state.write = (state.write + p.frames as u32) & (LENGTH as u32 - 1);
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
    // As loud as what came in, whatever the mix: the copy is as strong as
    // its echoes add up to, and neither is in step with the sound.
    let (dry, wet) = (1.0 - p.value(IN_MIX), p.value(IN_MIX));
    let level = 1.0 / root(dry * dry + wet * wet / (1.0 - feedback * feedback));
    let (dry, wet) = (dry * level, wet * level);
    let start = (state.write, state.turn, state.delay, state.swing);
    let mut kept = 0u32;
    for side in 0..2 {
        let (mut write, mut turn, mut delay, mut swing) = start;
        let line = &mut state.lines[side];
        let input = if side == 0 { in0 } else { in1 };
        for (out, &x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            delay += glide * (delay_to - delay);
            swing += glide * (swing_to - swing);
            // The right side is a quarter of a turn ahead, which makes it wide.
            let away = delay + swing * sine(turn + 0.25 * side as f32);
            let copy = read(line, write, away.clamp(2.0, (LENGTH - 4) as f32));
            let stored = flush(x + feedback * copy);
            line[write as usize] = stored;
            kept |= stored.to_bits();
            write = (write + 1) & (LENGTH as u32 - 1);
            turn += step;
            if turn >= 1.0 {
                turn -= 1.0;
            }
            *out = x * dry + copy * wet;
        }
        if side == 1 {
            (state.write, state.turn, state.delay, state.swing) = (write, turn, delay, swing);
        }
    }
    state.rings = if kept << 1 == 0 {
        state.rings.saturating_sub(p.frames as u32)
    } else {
        LENGTH as u32
    };
}

/// What the line held `away` samples ago, on a curve through the four
/// samples around it: a straight line between two would dull a copy that
/// never rests on one.
fn read(line: &[f32; LENGTH], write: u32, away: f32) -> f32 {
    let back = write as f32 + LENGTH as f32 - away;
    let whole = back as usize;
    let t = back - whole as f32;
    let at = |n: usize| line[(whole + n) % LENGTH];
    let (a, b, c, d) = (at(LENGTH - 1), at(0), at(1), at(2));
    b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)))
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
