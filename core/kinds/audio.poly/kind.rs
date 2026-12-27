use core::arch::wasm32::*;

/// Voices that can sound at once.
const VOICES: usize = 8;
/// Below this loudness a voice that is let go is silent and free.
const QUIET: f32 = 0.0001;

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

/// One voice: its key and channel, where its wave is, how loud it is,
/// whether its key is down, whether the pedal holds it, and when it started.
#[derive(Clone, Copy)]
pub struct Voice {
    key: u32,
    channel: u32,
    phase: f32,
    loudness: f32,
    velocity: f32,
    down: u32,
    held: u32,
    started: u32,
}

pub struct State {
    /// Bit `i` is set while `voices[i]` is held or sounding.
    active: u32,
    /// Notes started so far, to find the oldest voice.
    count: u32,
    voices: [Voice; VOICES],
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    let events = p.events(IN_NOTES);
    let out = p.output(OUT_AUDIO);
    if events.is_empty() && state.active == 0 {
        out.fill(0.0);
        return;
    }
    let rate = p.sample_rate;
    let inv_rate = 1.0 / rate;
    let rise = 1.0 / (p.value(IN_ATTACK) * rate);
    // Falls to a thousandth (-60 dB) in `release` seconds.
    let fall = 1.0 - 6.9 * smoothing(p.value(IN_RELEASE), rate);
    let pedal = p.value(IN_SUSTAIN) >= 0.5;
    let bend = p.value(IN_BEND) * p.value(IN_RANGE);
    let level = p.value(IN_LEVEL);
    if !pedal && state.active != 0 {
        let mut mask = state.active;
        while mask != 0 {
            let i = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            state.voices[i].held = 0;
        }
    }

    let step_for = |key: u32| -> f32 {
        if bend == 0.0 && (key as usize) < 128 {
            KEY_HZ[key as usize] * inv_rate
        } else {
            key_hz(key as f32 + bend) * inv_rate
        }
    };

    let mut next = 0;
    let mut from = 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                let (key, channel) = (note.key as u32, note.channel as u32);
                if note.on {
                    let at = choose(state, key, channel);
                    state.count += 1;
                    let voice = &mut state.voices[at];
                    // A voice taken from another key starts its attack
                    // from silence, as a free one does.
                    if (voice.key, voice.channel) != (key, channel) {
                        voice.loudness = 0.0;
                    }
                    if voice.loudness <= 0.0 {
                        voice.phase = 0.0;
                    }
                    voice.key = key;
                    voice.channel = channel;
                    voice.velocity = note.velocity;
                    voice.down = 1;
                    voice.held = 0;
                    voice.started = state.count;
                    state.active |= 1u32 << at;
                } else {
                    let mut mask = state.active;
                    while mask != 0 {
                        let i = mask.trailing_zeros() as usize;
                        mask &= mask - 1;
                        let voice = &mut state.voices[i];
                        if (voice.key, voice.channel) == (key, channel) && voice.down == 1 {
                            voice.down = 0;
                            voice.held = pedal as u32;
                        }
                    }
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
        if state.active == 0 {
            slice.fill(0.0);
            from = to;
            continue;
        }
        let mut first = true;
        let mut mask = state.active;
        while mask != 0 {
            let i = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            let voice = &mut state.voices[i];
            let step = step_for(voice.key);
            let alive = render_voice(voice, step, rise, fall, level, slice, first);
            if !alive {
                state.active &= !(1u32 << i);
            }
            first = false;
        }
        if first {
            slice.fill(0.0);
        }
        from = to;
    }
}

/// Evaluate four samples of `sine(p) * sin_w + saw(p) * saw_w`, multiplied by `gain`.
#[inline(always)]
fn tone4(p: v128, sin_w: v128, saw_w: v128, gain: v128) -> v128 {
    let one = f32x4_splat(1.0);
    let s = f32x4_sub(f32x4_add(p, p), one);
    let y = f32x4_mul(f32x4_splat(-4.0), f32x4_mul(s, f32x4_sub(one, f32x4_abs(s))));
    let sn = f32x4_add(
        f32x4_mul(f32x4_splat(0.225), f32x4_sub(f32x4_mul(y, f32x4_abs(y)), y)),
        y,
    );
    f32x4_mul(f32x4_add(f32x4_mul(sn, sin_w), f32x4_mul(s, saw_w)), gain)
}

/// Evaluate one sample of `sine(p) * sin_w + saw(p) * saw_w` for `p` in `[0, 1)`.
#[inline(always)]
fn tone1(p: f32, sin_w: f32, saw_w: f32) -> f32 {
    let s = 2.0 * p - 1.0;
    let y = -4.0 * s * (1.0 - abs(s));
    let sn = 0.225 * (y * abs(y) - y) + y;
    sn * sin_w + s * saw_w
}

/// Render one voice over `out`. Overwrites `out` when `first` is true, else accumulates.
/// Returns `false` if the voice became silent and idle.
fn render_voice(
    voice: &mut Voice,
    step: f32,
    rise: f32,
    fall: f32,
    level: f32,
    out: &mut [f32],
    first: bool,
) -> bool {
    let n = out.len();
    let bright = 0.5 * voice.velocity;
    let scale = voice.velocity * level;
    let sin_w = (1.0 - bright) * scale;
    let saw_w = bright * scale;
    let sin_wv = f32x4_splat(sin_w);
    let saw_wv = f32x4_splat(saw_w);
    let step4 = f32x4_splat(step * 4.0);
    let mut phase = voice.phase;
    let mut loud = voice.loudness;

    // Steady sustain or pedal hold: constant loudness, full SIMD.
    if (voice.down == 1 && loud >= 1.0) || (voice.down == 0 && voice.held == 1) {
        if loud <= 0.0 {
            if first {
                out.fill(0.0);
            }
            return voice.down == 1;
        }
        let g = f32x4_splat(loud);
        let mut ph = f32x4(phase, phase + step, phase + 2.0 * step, phase + 3.0 * step);
        let n4 = n & !3;
        let ptr = out.as_mut_ptr();
        let mut i = 0;
        while i < n4 {
            ph = f32x4_sub(ph, f32x4_floor(ph));
            let v = tone4(ph, sin_wv, saw_wv, g);
            unsafe {
                let p = ptr.add(i) as *mut v128;
                v128_store(p, if first { v } else { f32x4_add(v128_load(p), v) });
            }
            ph = f32x4_add(ph, step4);
            i += 4;
        }
        phase = f32x4_extract_lane::<0>(f32x4_sub(ph, f32x4_floor(ph)));
        while i < n {
            let s = tone1(phase, sin_w, saw_w) * loud;
            if first {
                out[i] = s;
            } else {
                out[i] += s;
            }
            phase += step;
            if phase >= 1.0 {
                phase -= 1.0;
            }
            i += 1;
        }
        voice.phase = phase;
        return true;
    }

    // Attacking: linear ramp toward 1.0, SIMD.
    if voice.down == 1 {
        let one = f32x4_splat(1.0);
        let rise4 = f32x4_splat(rise * 4.0);
        let mut lv = f32x4(loud + rise, loud + 2.0 * rise, loud + 3.0 * rise, loud + 4.0 * rise);
        let mut ph = f32x4(phase, phase + step, phase + 2.0 * step, phase + 3.0 * step);
        let n4 = n & !3;
        let ptr = out.as_mut_ptr();
        let mut i = 0;
        while i < n4 {
            let g = f32x4_min(lv, one);
            ph = f32x4_sub(ph, f32x4_floor(ph));
            let v = tone4(ph, sin_wv, saw_wv, g);
            unsafe {
                let p = ptr.add(i) as *mut v128;
                v128_store(p, if first { v } else { f32x4_add(v128_load(p), v) });
            }
            ph = f32x4_add(ph, step4);
            lv = f32x4_add(g, rise4);
            i += 4;
        }
        loud = (loud + rise * i as f32).min(1.0);
        phase = f32x4_extract_lane::<0>(f32x4_sub(ph, f32x4_floor(ph)));
        while i < n {
            loud = (loud + rise).min(1.0);
            let s = tone1(phase, sin_w, saw_w) * loud;
            if first {
                out[i] = s;
            } else {
                out[i] += s;
            }
            phase += step;
            if phase >= 1.0 {
                phase -= 1.0;
            }
            i += 1;
        }
        voice.loudness = loud;
        voice.phase = phase;
        return true;
    }

    // Releasing: exponential decay with QUIET cutoff.
    if loud <= 0.0 {
        if first {
            out.fill(0.0);
        }
        return false;
    }
    let f1 = fall;
    let f2 = f1 * f1;
    let f3 = f2 * f1;
    let f4 = f2 * f2;
    let fall4 = f32x4_splat(f4);
    let mut lv = f32x4(loud * f1, loud * f2, loud * f3, loud * f4);
    let mut ph = f32x4(phase, phase + step, phase + 2.0 * step, phase + 3.0 * step);
    let ptr = out.as_mut_ptr();
    let mut i = 0;
    while i + 4 <= n && loud * f4 >= QUIET {
        ph = f32x4_sub(ph, f32x4_floor(ph));
        let v = tone4(ph, sin_wv, saw_wv, lv);
        unsafe {
            let p = ptr.add(i) as *mut v128;
            v128_store(p, if first { v } else { f32x4_add(v128_load(p), v) });
        }
        ph = f32x4_add(ph, step4);
        lv = f32x4_mul(lv, fall4);
        loud *= f4;
        i += 4;
    }
    phase = f32x4_extract_lane::<0>(f32x4_sub(ph, f32x4_floor(ph)));
    while i < n {
        loud *= fall;
        if loud < QUIET {
            loud = 0.0;
            if first {
                out[i..].fill(0.0);
            }
            voice.loudness = 0.0;
            voice.phase = phase;
            return false;
        }
        let s = tone1(phase, sin_w, saw_w) * loud;
        if first {
            out[i] = s;
        } else {
            out[i] += s;
        }
        phase += step;
        if phase >= 1.0 {
            phase -= 1.0;
        }
        i += 1;
    }
    voice.loudness = loud;
    voice.phase = phase;
    true
}

/// The voice for a new note of `key` on `channel`: the one already playing
/// that key there, a silent one, or else the one that started first.
fn choose(state: &State, key: u32, channel: u32) -> usize {
    let voices = &state.voices;
    let mut mask = state.active;
    while mask != 0 {
        let at = mask.trailing_zeros() as usize;
        mask &= mask - 1;
        let v = &voices[at];
        if v.key == key && v.channel == channel && (v.loudness > 0.0 || v.down == 1) {
            return at;
        }
    }
    let free = (!state.active) & ((1u32 << VOICES) - 1);
    if free != 0 {
        return free.trailing_zeros() as usize;
    }
    let mut oldest = 0;
    for (at, voice) in voices.iter().enumerate() {
        if voice.started < voices[oldest].started {
            oldest = at;
        }
    }
    oldest
}
