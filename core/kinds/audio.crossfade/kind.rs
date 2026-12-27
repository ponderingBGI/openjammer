use core::arch::wasm32::*;

/// The level each sound is given now, as it moves to where `fade` puts it.
pub struct State {
    levels: [f32; 2],
    started: u32,
}

/// How long a level takes to go from silence to full, in seconds: the pace
/// of `audio.out`'s fader.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    // Equal power. `sine` takes turns, and a quarter turn takes one sound to the other.
    let turn = p.value(IN_FADE) * 0.25;
    let to = [sine(turn + 0.25), sine(turn)];
    if state.started == 0 {
        (state.levels, state.started) = (to, 1);
    }
    let ch_a = p.channels(IN_A) - 1;
    let ch_b = p.channels(IN_B) - 1;
    let out_ch = p.channels(OUT_AUDIO);
    let n = p.frames;
    let n4 = n & !3;
    if state.levels == to {
        let [la, lb] = to;
        let va_g = f32x4_splat(la);
        let vb_g = f32x4_splat(lb);
        for channel in 0..out_ch {
            let a = p.input_channel(IN_A, channel.min(ch_a));
            let b = p.input_channel(IN_B, channel.min(ch_b));
            let out = p.output_channel(OUT_AUDIO, channel);
            if lb == 0.0 && la == 1.0 {
                out.copy_from_slice(a);
                continue;
            }
            if la == 0.0 && lb == 1.0 {
                out.copy_from_slice(b);
                continue;
            }
            let pa = a.as_ptr();
            let pb = b.as_ptr();
            let po = out.as_mut_ptr();
            let mut i = 0;
            while i < n4 {
                unsafe {
                    let sa = v128_load(pa.add(i) as *const v128);
                    let sb = v128_load(pb.add(i) as *const v128);
                    v128_store(
                        po.add(i) as *mut v128,
                        f32x4_add(f32x4_mul(sa, va_g), f32x4_mul(sb, vb_g)),
                    );
                }
                i += 4;
            }
            while i < n {
                out[i] = a[i] * la + b[i] * lb;
                i += 1;
            }
        }
        return;
    }

    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let from = state.levels;
    for channel in 0..out_ch {
        let mut levels = from;
        let a = p.input_channel(IN_A, channel.min(ch_a));
        let b = p.input_channel(IN_B, channel.min(ch_b));
        for ((out, a), b) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(a).zip(b) {
            levels[0] += (to[0] - levels[0]).clamp(-pace, pace);
            levels[1] += (to[1] - levels[1]).clamp(-pace, pace);
            *out = a * levels[0] + b * levels[1];
        }
        state.levels = levels;
    }
}
