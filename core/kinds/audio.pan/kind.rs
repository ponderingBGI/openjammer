use core::arch::wasm32::*;

/// The level each side is given now, as it moves to where `pan` puts it.
pub struct State {
    left: f32,
    right: f32,
    started: u32,
}

/// How long a side's level takes to go from silence to full, in seconds:
/// the pace of `audio.out`'s fader, so that turning pan never clicks.
const GLIDE: f32 = 0.01;

/// `1.0 / sine(0.125)` computed at compile time (matches `kind_prelude::sine(0.125)`).
const INV_MIDDLE: f32 = {
    let s = 2.0 * 0.125 - 1.0;
    let abs_s = if s < 0.0 { -s } else { s };
    let y = -4.0 * s * (1.0 - abs_s);
    let abs_y = if y < 0.0 { -y } else { y };
    1.0 / (0.225 * (y * abs_y - y) + y)
};

pub fn process(state: &mut State, p: &Ports) {
    // The middle leaves both sides as they are, and pan turns down the side
    // it moves away from, along a quarter of a sine: `sine` takes turns, and
    // an eighth of one is the middle.
    let pan = p.value(IN_PAN);
    let (left, right) = if pan == 0.0 {
        (1.0, 1.0)
    } else {
        let turn = (pan + 1.0) * 0.125;
        ((sine(turn + 0.25) * INV_MIDDLE).min(1.0), (sine(turn) * INV_MIDDLE).min(1.0))
    };
    if state.started == 0 {
        (state.left, state.right, state.started) = (left, right, 1);
    }
    let first = p.input_channel(IN_AUDIO, 0);
    let second = p.input_channel(IN_AUDIO, if p.channels(IN_AUDIO) >= 2 { 1 } else { 0 });
    side(&mut state.left, left, first, p.output_channel(OUT_AUDIO, 0), p.sample_rate);
    side(&mut state.right, right, second, p.output_channel(OUT_AUDIO, 1), p.sample_rate);
}

#[inline(always)]
fn scale_const(to: f32, input: &[f32], output: &mut [f32]) {
    let n = output.len().min(input.len());
    if to == 1.0 {
        output[..n].copy_from_slice(&input[..n]);
        return;
    }
    if to == 0.0 {
        output[..n].fill(0.0);
        return;
    }
    let g = f32x4_splat(to);
    let n4 = n & !3;
    let src = input.as_ptr();
    let dst = output.as_mut_ptr();
    let mut i = 0;
    while i < n4 {
        unsafe {
            let x = v128_load(src.add(i) as *const v128);
            v128_store(dst.add(i) as *mut v128, f32x4_mul(x, g));
        }
        i += 4;
    }
    while i < n {
        output[i] = input[i] * to;
        i += 1;
    }
}

/// Give one side its sound at the level `now`, on its way to `to`.
fn side(now: &mut f32, to: f32, input: &[f32], output: &mut [f32], rate: f32) {
    if *now == to {
        scale_const(to, input, output);
        return;
    }
    let n = output.len().min(input.len());
    let pace = 1.0 / (GLIDE * rate).max(1.0);
    let cur = *now;
    let rising = to > cur;
    let step = if rising { pace } else { -pace };
    let to_v = f32x4_splat(to);
    let step4 = f32x4_splat(step * 4.0);
    let mut gv = f32x4(cur + step, cur + 2.0 * step, cur + 3.0 * step, cur + 4.0 * step);
    let n4 = n & !3;
    let src = input.as_ptr();
    let dst = output.as_mut_ptr();
    let mut i = 0;
    if rising {
        while i < n4 {
            let g = f32x4_min(gv, to_v);
            unsafe {
                let x = v128_load(src.add(i) as *const v128);
                v128_store(dst.add(i) as *mut v128, f32x4_mul(x, g));
            }
            gv = f32x4_add(g, step4);
            i += 4;
        }
        let mut c = (cur + pace * i as f32).min(to);
        while i < n {
            c = (c + pace).min(to);
            output[i] = input[i] * c;
            i += 1;
        }
        *now = c;
    } else {
        while i < n4 {
            let g = f32x4_max(gv, to_v);
            unsafe {
                let x = v128_load(src.add(i) as *const v128);
                v128_store(dst.add(i) as *mut v128, f32x4_mul(x, g));
            }
            gv = f32x4_add(g, step4);
            i += 4;
        }
        let mut c = (cur - pace * i as f32).max(to);
        while i < n {
            c = (c - pace).max(to);
            output[i] = input[i] * c;
            i += 1;
        }
        *now = c;
    }
}
