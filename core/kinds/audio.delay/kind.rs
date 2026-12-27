use core::arch::wasm32::*;

/// Samples a line holds: a little over 2 seconds at 96 kHz.
const LENGTH: usize = 1 << 18;

/// The loudest sample the delay takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// A line of past samples for each of up to two channels, where the next one
/// is written, and the delay time the line has glided to, in samples.
pub struct State {
    rings: u32,
    write: u32,
    delay: f32,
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
    let target = (p.value(IN_TIME) * p.sample_rate).clamp(1.0, (LENGTH - 2) as f32);
    if state.started == 0 {
        (state.delay, state.started) = (target, 1);
    }
    let channels = p.channels(IN_AUDIO).min(2);
    if state.rings == 0 && (0..channels).all(|c| quiet4(p.input_channel(IN_AUDIO, c))) {
        state.delay = target;
        state.write = (state.write + p.frames as u32) & (LENGTH as u32 - 1);
        for channel in 0..channels {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    }
    // The time glides to a new setting over about 50 ms. Reading between two
    // samples makes the glide a change of pitch, as on tape, never a click.
    let glide = smoothing(0.05, p.sample_rate);
    let feedback = p.value(IN_FEEDBACK);
    let mix = p.value(IN_MIX);
    let dry = 1.0 - mix;
    let start = (state.write, state.delay);
    let mut kept = 0u32;
    for channel in 0..channels {
        let (mut write, mut delay) = start;
        let line = &mut state.lines[channel];
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, &x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            delay += glide * (target - delay);
            let back = write as f32 + LENGTH as f32 - delay;
            let whole = back as usize;
            let part = back - whole as f32;
            let a = line[whole & (LENGTH - 1)];
            let b = line[(whole + 1) & (LENGTH - 1)];
            let delayed = a + part * (b - a);
            let stored = flush(x + feedback * delayed);
            line[write as usize] = stored;
            kept |= stored.to_bits();
            write = (write + 1) & (LENGTH as u32 - 1);
            *out = x * dry + delayed * mix;
        }
        if channel + 1 == channels {
            (state.write, state.delay) = (write, delay);
        }
    }
    state.rings = if kept << 1 == 0 {
        state.rings.saturating_sub(p.frames as u32)
    } else {
        LENGTH as u32
    };
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
