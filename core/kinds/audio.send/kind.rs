use core::arch::wasm32::*;

/// The part of the sound that goes on now, as it moves to where `amount` puts
/// it. It begins with none, so that one put in under a held sound does not click.
pub struct State {
    now: f32,
}

/// How long a change from nothing to all of it takes, in seconds: the pace of
/// `audio.out`'s fader, so that a hand on it does not click.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    let to = p.value(IN_AMOUNT);
    let channels = p.channels(IN_AUDIO);
    if state.now == to {
        if to == 0.0 {
            for channel in 0..channels {
                p.output_channel(OUT_AUDIO, channel).fill(0.0);
            }
            return;
        }
        if to == 1.0 {
            for channel in 0..channels {
                p.output_channel(OUT_AUDIO, channel)
                    .copy_from_slice(p.input_channel(IN_AUDIO, channel));
            }
            return;
        }
        let g = f32x4_splat(to);
        for channel in 0..channels {
            let input = p.input_channel(IN_AUDIO, channel);
            let output = p.output_channel(OUT_AUDIO, channel);
            let n = output.len().min(input.len());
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
        return;
    }

    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let from = state.now;
    let rising = to > from;
    let step = if rising { pace } else { -pace };
    let to_v = f32x4_splat(to);
    let step4 = f32x4_splat(step * 4.0);
    let mut end = to;
    // The output has as many channels as the input, each given the same part.
    for channel in 0..channels {
        let input = p.input_channel(IN_AUDIO, channel);
        let output = p.output_channel(OUT_AUDIO, channel);
        let n = output.len().min(input.len());
        let n4 = n & !3;
        let src = input.as_ptr();
        let dst = output.as_mut_ptr();
        let mut gv = f32x4(from + step, from + 2.0 * step, from + 3.0 * step, from + 4.0 * step);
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
            let mut c = (from + pace * i as f32).min(to);
            while i < n {
                c = (c + pace).min(to);
                output[i] = input[i] * c;
                i += 1;
            }
            end = c;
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
            let mut c = (from - pace * i as f32).max(to);
            while i < n {
                c = (c - pace).max(to);
                output[i] = input[i] * c;
                i += 1;
            }
            end = c;
        }
    }
    state.now = end;
}
