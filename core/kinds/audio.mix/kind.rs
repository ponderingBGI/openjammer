use core::arch::wasm32::*;

/// A mixer keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    // As wide as the wider of the two: a mono sound is as loud on both sides.
    let ch_a = p.channels(IN_A) - 1;
    let ch_b = p.channels(IN_B) - 1;
    let out_ch = p.channels(OUT_AUDIO);
    let n = p.frames;
    let n4 = n & !3;
    for channel in 0..out_ch {
        let a = p.input_channel(IN_A, channel.min(ch_a));
        let b = p.input_channel(IN_B, channel.min(ch_b));
        let out = p.output_channel(OUT_AUDIO, channel);
        let pa = a.as_ptr();
        let pb = b.as_ptr();
        let po = out.as_mut_ptr();
        let mut i = 0;
        while i < n4 {
            unsafe {
                let va = v128_load(pa.add(i) as *const v128);
                let vb = v128_load(pb.add(i) as *const v128);
                v128_store(po.add(i) as *mut v128, f32x4_add(va, vb));
            }
            i += 4;
        }
        while i < n {
            out[i] = a[i] + b[i];
            i += 1;
        }
    }
}
