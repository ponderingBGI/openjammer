use core::arch::wasm32::*;

/// Below this loudness the note is over (-120 dB).
const SILENCE: f32 = 1.0e-6;

/// Equal-temperament frequencies for MIDI keys 0..128 (matches `key_hz`).
static KEY_HZ: [f32; 128] = {
    let mut table = [0.0f32; 128];
    let mut key = 0usize;
    while key < 128 {
        let octaves = (key as f32 - 69.0) / 12.0;
        let whole = if octaves < 0.0 { octaves as i32 - 1 } else { octaves as i32 };
        let f = octaves - whole as f32;
        let mut hz = 440.0
            * (1.0 + f * (0.693_147_2 + f * (0.240_226_5 + f * (0.055_504_1 + f * 0.011_122_1))));
        let mut n = whole;
        while n > 0 {
            hz *= 2.0;
            n -= 1;
        }
        while n < 0 {
            hz *= 0.5;
            n += 1;
        }
        table[key] = hz;
        key += 1;
    }
    table
};

/// One voice: where the wave is in its cycle, how fast it turns, and how
/// loud it is now.
pub struct State {
    phase: f32,
    turns_per_frame: f32,
    loudness: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    let events = p.events(IN_NOTES);
    let out = p.output(OUT_AUDIO);
    if events.is_empty() && state.loudness <= 0.0 {
        out.fill(0.0);
        return;
    }
    // Falls to a thousandth (-60 dB) in `decay` seconds.
    let rate = p.sample_rate;
    let inv_rate = 1.0 / rate;
    let fade = 1.0 - 6.9 * smoothing(p.value(IN_DECAY), rate);
    let level = p.value(IN_LEVEL);
    let one = f32x4_splat(1.0);
    let neg4 = f32x4_splat(-4.0);
    let c225 = f32x4_splat(0.225);
    let lvl_v = f32x4_splat(level);
    let f2 = fade * fade;
    let f3 = f2 * fade;
    let f4 = f2 * f2;
    let fade4 = f32x4_splat(f4);

    let mut next = 0;
    let mut from = 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                if note.on {
                    let key = note.key as usize;
                    let hz = if key < 128 { KEY_HZ[key] } else { key_hz(note.key as f32) };
                    state.turns_per_frame = hz * inv_rate;
                    state.loudness = note.velocity;
                    state.phase = 0.0;
                }
            }
            next += 1;
        }
        let to = if next < events.len() {
            (events[next].frame as usize).min(p.frames)
        } else {
            p.frames
        };
        let slice = &mut out[from..to];
        if state.loudness <= 0.0 {
            slice.fill(0.0);
            from = to;
            continue;
        }
        let step = state.turns_per_frame;
        let step4 = f32x4_splat(step * 4.0);
        let mut loud = state.loudness;
        let mut phase = state.phase;
        let mut ph = f32x4(phase, phase + step, phase + 2.0 * step, phase + 3.0 * step);
        let mut lv = f32x4(loud, loud * fade, loud * f2, loud * f3);
        let n = slice.len();
        let ptr = slice.as_mut_ptr();
        let mut i = 0;
        while i + 4 <= n && loud * f3 >= SILENCE {
            ph = f32x4_sub(ph, f32x4_floor(ph));
            // A saw that mellows as it fades, like a plucked string.
            let s = f32x4_sub(f32x4_add(ph, ph), one);
            let y = f32x4_mul(neg4, f32x4_mul(s, f32x4_sub(one, f32x4_abs(s))));
            let sn = f32x4_add(f32x4_mul(c225, f32x4_sub(f32x4_mul(y, f32x4_abs(y)), y)), y);
            let tone = f32x4_add(f32x4_mul(s, lv), f32x4_mul(sn, f32x4_sub(one, lv)));
            let sample = f32x4_mul(f32x4_mul(tone, lv), lvl_v);
            unsafe { v128_store(ptr.add(i) as *mut v128, sample) };
            ph = f32x4_add(ph, step4);
            lv = f32x4_mul(lv, fade4);
            loud *= f4;
            if loud < SILENCE {
                loud = 0.0;
            }
            i += 4;
        }
        phase = f32x4_extract_lane::<0>(f32x4_sub(ph, f32x4_floor(ph)));
        while i < n {
            if loud <= 0.0 {
                slice[i..].fill(0.0);
                break;
            }
            let s = 2.0 * phase - 1.0;
            let y = -4.0 * s * (1.0 - abs(s));
            let sn = 0.225 * (y * abs(y) - y) + y;
            slice[i] = (s * loud + sn * (1.0 - loud)) * loud * level;
            loud *= fade;
            if loud < SILENCE {
                loud = 0.0;
            }
            phase += step;
            if phase >= 1.0 {
                phase -= 1.0;
            }
            i += 1;
        }
        state.loudness = loud;
        state.phase = phase;
        from = to;
    }
}
