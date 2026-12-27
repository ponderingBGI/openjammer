use core::arch::wasm32::*;

/// How many decibels around the threshold the ratio comes in over.
const KNEE: f32 = 6.0;

/// How loud a sound usually is at its peaks, in decibels.
const USUAL: f32 = -12.0;

/// Decibels in a doubling.
const DOUBLE: f32 = 6.020_6;

/// The loudest sample the compressor takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// How far the sound is turned down now, in decibels.
pub struct State {
    down: f32,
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
    let channels = p.channels(IN_AUDIO);
    let in0 = p.input_channel(IN_AUDIO, 0);
    let in1 = if channels >= 2 { Some(p.input_channel(IN_AUDIO, 1)) } else { None };
    if state.down == 0.0 && quiet4(in0) && in1.is_none_or(quiet4) {
        for ch in 0..channels {
            p.output_channel(OUT_AUDIO, ch).fill(0.0);
        }
        return;
    }
    let threshold = p.value(IN_THRESHOLD);
    // The part of every decibel over the threshold that is taken away.
    let taken = 1.0 - 1.0 / p.value(IN_RATIO);
    // What a sound of the usual loudness loses is given back to all of it.
    let back = taken * (USUAL - threshold).max(0.0);
    let back_gain = times(back);
    let attack = smoothing(p.value(IN_ATTACK), p.sample_rate);
    let release = smoothing(p.value(IN_RELEASE), p.sample_rate);
    let mut down = state.down;
    let out0 = p.output_channel(OUT_AUDIO, 0);
    if channels == 1 {
        for n in 0..p.frames {
            let x0 = clean(in0[n]);
            let loud = abs(x0);
            let over = decibels(loud) - threshold;
            let to = if over <= -0.5 * KNEE {
                0.0
            } else if over < 0.5 * KNEE {
                let into = over + 0.5 * KNEE;
                taken * into * into / (2.0 * KNEE)
            } else {
                taken * over
            };
            down += if to > down { attack } else { release } * (to - down);
            if down < 1.0e-9 && to == 0.0 {
                down = 0.0;
            }
            let raw_gain = if down == 0.0 { back_gain } else { times(back - down) };
            let gain = raw_gain.min(loud.max(1.0) / loud.max(1.0e-6));
            out0[n] = x0 * gain;
        }
    } else {
        let in1 = in1.unwrap();
        let out1 = p.output_channel(OUT_AUDIO, 1);
        for n in 0..p.frames {
            let x0 = clean(in0[n]);
            let x1 = clean(in1[n]);
            let loud = abs(x0).max(abs(x1));
            let over = decibels(loud) - threshold;
            let to = if over <= -0.5 * KNEE {
                0.0
            } else if over < 0.5 * KNEE {
                let into = over + 0.5 * KNEE;
                taken * into * into / (2.0 * KNEE)
            } else {
                taken * over
            };
            down += if to > down { attack } else { release } * (to - down);
            if down < 1.0e-9 && to == 0.0 {
                down = 0.0;
            }
            let raw_gain = if down == 0.0 { back_gain } else { times(back - down) };
            let gain = raw_gain.min(loud.max(1.0) / loud.max(1.0e-6));
            out0[n] = x0 * gain;
            out1[n] = x1 * gain;
        }
    }
    state.down = down;
}

/// A sample that is a number, and no louder than the loudest.
fn clean(x: f32) -> f32 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(-LOUDEST, LOUDEST)
    }
}

/// How loud a level from 0 up is in decibels, to 0.03 of one; -120 for silence.
fn decibels(level: f32) -> f32 {
    if level < 1.0e-6 {
        return -120.0;
    }
    // The whole doublings are in the exponent, the rest is a curve.
    let bits = level.to_bits();
    let whole = (bits >> 23) as i32 - 127;
    let part = f32::from_bits(bits & 0x007f_ffff | 0x3f80_0000);
    let rest = -2.153_620_7 + part * (3.047_884 + part * (-1.051_875 + part * 0.158_248_7));
    DOUBLE * (whole as f32 + rest)
}

/// How many times louder so many decibels are.
fn times(decibels: f32) -> f32 {
    key_hz(69.0 + 12.0 / DOUBLE * decibels) / 440.0
}
