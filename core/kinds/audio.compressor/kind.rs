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

pub fn process(state: &mut State, p: &Ports) {
    let threshold = p.value(IN_THRESHOLD);
    // The part of every decibel over the threshold that is taken away.
    let taken = 1.0 - 1.0 / p.value(IN_RATIO);
    // What a sound of the usual loudness loses is given back to all of it.
    let back = taken * (USUAL - threshold).max(0.0);
    let attack = smoothing(p.value(IN_ATTACK), p.sample_rate);
    let release = smoothing(p.value(IN_RELEASE), p.sample_rate);
    let channels = p.channels(IN_AUDIO);
    for n in 0..p.frames {
        // Both sides are turned down by the louder one, so nothing moves sideways.
        let mut loud = 0.0f32;
        for channel in 0..channels {
            loud = loud.max(abs(clean(p.input_channel(IN_AUDIO, channel)[n])));
        }
        let over = decibels(loud) - threshold;
        let to = if over <= -0.5 * KNEE {
            0.0
        } else if over < 0.5 * KNEE {
            let into = over + 0.5 * KNEE;
            taken * into * into / (2.0 * KNEE)
        } else {
            taken * over
        };
        state.down += if to > state.down { attack } else { release } * (to - state.down);
        // What is given back never lifts a sudden sound over full level.
        let gain = times(back - state.down).min(loud.max(1.0) / loud.max(1.0e-6));
        for channel in 0..channels {
            p.output_channel(OUT_AUDIO, channel)[n] = clean(p.input_channel(IN_AUDIO, channel)[n]) * gain;
        }
    }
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
