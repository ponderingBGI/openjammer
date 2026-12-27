// A drum kit drawn from sines, squares and noise, one voice for each drum.
// The keys are those of General MIDI, so a drum pad or a drum clip plays it
// as it is; outside that range each octave is a kit of its own.

use core::arch::wasm32::*;

const KICK: usize = 0;
const RIM: usize = 1;
const SNARE: usize = 2;
const CLAP: usize = 3;
const HAT: usize = 4;
const OPEN_HAT: usize = 5;
const LOW_TOM: usize = 6;
const MID_TOM: usize = 7;
const HIGH_TOM: usize = 8;
const CRASH: usize = 9;
const RIDE: usize = 10;
const BELL: usize = 11;
const SHAKER: usize = 12;
const DRUMS: usize = 13;

/// Drums that use the six metallic square oscillators.
const METAL_MASK: u16 = (1 << HAT) | (1 << OPEN_HAT) | (1 << CRASH) | (1 << RIDE) | (1 << BELL);
/// Maximum frames processed per stack-buffered slice.
const CHUNK: usize = 64;

/// Below this a drum is silent and costs nothing (-80 dB).
const SILENCE: f32 = 1.0e-4;
/// The six squares of a cymbal, in Hz: no two of them in tune.
const METAL: [f32; 6] = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
/// A clap is three hands and the room: when each hand comes, in seconds.
const HANDS: [f32; 3] = [0.0, 0.011, 0.023];

/// One xorshift32 step.
#[inline(always)]
const fn xs1(mut s: u32) -> u32 {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    s
}

/// Apply a 32-bit GF(2) linear map represented by its 32 column images.
#[inline(always)]
const fn gf2_apply(mat: &[u32; 32], mut x: u32) -> u32 {
    let mut out = 0u32;
    let mut bit = 0usize;
    while x != 0 {
        if (x & 1) != 0 {
            out ^= mat[bit];
        }
        x >>= 1;
        bit += 1;
    }
    out
}

/// Exact 64-step xorshift32 GF(2) matrix, computed via 6 matrix squarings.
static XS64: [u32; 32] = {
    let mut m = [0u32; 32];
    let mut b = 0usize;
    while b < 32 {
        m[b] = xs1(1u32 << b);
        b += 1;
    }
    let mut sq = 0usize;
    while sq < 6 {
        let mut next = [0u32; 32];
        let mut i = 0usize;
        while i < 32 {
            next[i] = gf2_apply(&m, m[i]);
            i += 1;
        }
        m = next;
        sq += 1;
    }
    m
};

#[inline(always)]
fn advance_seed(seed: &mut u32, mut frames: usize) {
    let mut s = *seed;
    while frames >= 64 {
        let mut out = 0u32;
        let mut x = s;
        while x != 0 {
            let b = x.trailing_zeros() as usize;
            out ^= XS64[b];
            x &= x - 1;
        }
        s = out;
        frames -= 64;
    }
    while frames > 0 {
        s = xs1(s);
        frames -= 1;
    }
    *seed = s;
}

/// Fast sine for `p` already in `[0, 1)` (matches `kind_prelude::sine`).
#[inline(always)]
fn fast_sine(p: f32) -> f32 {
    let s = 2.0 * p - 1.0;
    let y = -4.0 * s * (1.0 - abs(s));
    0.225 * (y * abs(y) - y) + y
}

/// How a drum sounds: a tone that falls from `from` to `to` Hz, metal and
/// noise through a band at `band` Hz, each as loud as it says, and the
/// seconds until the tone and the rest are a thousandth of what they were.
struct Recipe {
    from: f32,
    to: f32,
    fall: f32,
    tone: f32,
    tone_seconds: f32,
    noise: f32,
    metal: f32,
    band: f32,
    width: f32,
    seconds: f32,
}

const fn drum(tone: (f32, f32, f32, f32, f32), noise: f32, metal: f32, band: (f32, f32), seconds: f32) -> Recipe {
    Recipe {
        from: tone.0,
        to: tone.1,
        fall: tone.2,
        tone: tone.3,
        tone_seconds: tone.4,
        noise,
        metal,
        band: band.0,
        width: band.1,
        seconds,
    }
}

const RECIPES: [Recipe; DRUMS] = [
    drum((260.0, 48.0, 0.09, 1.0, 0.55), 0.25, 0.0, (2500.0, 1.4), 0.02),
    drum((1750.0, 1700.0, 0.02, 0.5, 0.05), 0.3, 0.0, (2600.0, 0.6), 0.03),
    drum((280.0, 185.0, 0.05, 0.55, 0.18), 0.75, 0.0, (3200.0, 1.5), 0.26),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 1.1, 0.0, (1300.0, 0.7), 0.28),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 0.2, 0.4, (6200.0, 1.0), 0.09),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 0.17, 0.34, (6000.0, 1.0), 0.7),
    drum((150.0, 82.0, 0.12, 0.8, 0.5), 0.12, 0.0, (1200.0, 1.2), 0.05),
    drum((210.0, 120.0, 0.12, 0.75, 0.42), 0.12, 0.0, (1500.0, 1.2), 0.05),
    drum((290.0, 170.0, 0.12, 0.7, 0.36), 0.12, 0.0, (1900.0, 1.2), 0.05),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 0.3, 0.24, (5000.0, 1.3), 2.4),
    drum((3150.0, 3150.0, 1.0, 0.06, 0.5), 0.05, 0.28, (5600.0, 1.0), 1.5),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 0.0, 0.4, (850.0, 0.5), 0.35),
    drum((0.0, 0.0, 1.0, 0.0, 0.01), 0.4, 0.0, (5600.0, 0.9), 0.08),
];

/// One drum. `heard` is how long ago it was hit, `rest` the loudness of its
/// noise and metal, and `low` and `band` what its filter holds.
#[derive(Clone, Copy)]
struct Voice {
    hit: f32,
    heard: f32,
    phase: f32,
    tone: f32,
    fall: f32,
    rest: f32,
    low: f32,
    band: f32,
}

pub struct State {
    /// Bit `d` is set while `voices[d]` is sounding.
    active: u16,
    seed: u32,
    metal: [f32; 6],
    cached_tune: f32,
    cached_longer: f32,
    cached_rate: f32,
    fades: [(f32, f32, f32, f32); DRUMS],
    voices: [Voice; DRUMS],
}

impl State {
    /// Advance the six metallic squares by `frames` in O(1).
    #[inline(always)]
    fn advance_metal(&mut self, tune: f32, step: f32, frames: usize) {
        let dt = tune * step * frames as f32;
        for (phase, hz) in self.metal.iter_mut().zip(METAL) {
            *phase += hz * dt;
            *phase -= (*phase as i32) as f32;
        }
    }
}

/// The drum a key plays.
fn drum_of(key: u8) -> usize {
    match key {
        35 | 36 => KICK,
        37 => RIM,
        38 | 40 => SNARE,
        39 => CLAP,
        41 | 43 => LOW_TOM,
        42 | 44 => HAT,
        45 | 47 => MID_TOM,
        46 => OPEN_HAT,
        48 | 50 => HIGH_TOM,
        49 | 57 => CRASH,
        51 | 53 | 59 => RIDE,
        54 | 70 | 82 => SHAKER,
        56 => BELL,
        _ => match key % 12 {
            0 => KICK,
            1 => RIM,
            2 | 4 => SNARE,
            3 => CLAP,
            5 => LOW_TOM,
            6 | 8 => HAT,
            7 => MID_TOM,
            9 => HIGH_TOM,
            10 => OPEN_HAT,
            _ => CRASH,
        },
    }
}

pub fn process(state: &mut State, p: &Ports) {
    if state.seed == 0 {
        state.seed = 0x9e37_79b9;
    }
    let rate = p.sample_rate;
    let step = 1.0 / rate;
    let raw_tune = p.value(IN_TUNE);
    // 60 is where `key_hz` stands for the pitch as it is drawn.
    let tune = if raw_tune == 0.0 {
        1.0
    } else {
        key_hz(60.0 + raw_tune) / key_hz(60.0)
    };
    let events = p.events(IN_NOTES);
    let out = p.output(OUT_AUDIO);
    // Nothing sounds and nothing starts: silence, for next to no work. The
    // noise and the metal advance in O(1), so no two hits are quite the same.
    if events.is_empty() && state.active == 0 {
        advance_seed(&mut state.seed, p.frames);
        state.advance_metal(tune, step, p.frames);
        out.fill(0.0);
        return;
    }

    let longer = p.value(IN_DECAY);
    let level = p.value(IN_LEVEL);
    let push = 1.0 + 5.0 * p.value(IN_DRIVE);
    // What a full hit comes to with that much drive, so that drive makes it denser and not only louder.
    let full = push / (1.0 + push) * 1.25;
    let scale = level / full;

    if state.cached_rate != rate || state.cached_tune != tune || state.cached_longer != longer {
        state.cached_rate = rate;
        state.cached_tune = tune;
        state.cached_longer = longer;
        let fade = |seconds: f32| 1.0 - (6.9 / (seconds * rate)).min(1.0);
        for (recipe, fades) in RECIPES.iter().zip(state.fades.iter_mut()) {
            let band = (recipe.band * tune).min(rate / 6.0);
            *fades = (
                fade(recipe.tone_seconds * longer),
                fade(recipe.fall),
                fade(recipe.seconds * longer),
                2.0 * sine(0.5 * band * step),
            );
        }
    }

    let mut next = 0;
    let mut from = 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                if note.on {
                    let drum = drum_of(note.key);
                    let voice = &mut state.voices[drum];
                    *voice = Voice {
                        hit: note.velocity,
                        heard: 0.0,
                        phase: 0.0,
                        tone: 1.0,
                        fall: 1.0,
                        rest: 1.0,
                        ..*voice
                    };
                    if note.velocity >= SILENCE {
                        state.active |= 1u16 << drum;
                    } else {
                        voice.hit = 0.0;
                        voice.low = 0.0;
                        voice.band = 0.0;
                        state.active &= !(1u16 << drum);
                    }
                    // The foot closes the hat that rings.
                    if drum == HAT {
                        state.voices[OPEN_HAT].hit = 0.0;
                        state.voices[OPEN_HAT].low = 0.0;
                        state.voices[OPEN_HAT].band = 0.0;
                        state.active &= !(1u16 << OPEN_HAT);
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
        let mut cur = from;
        while cur < to {
            let n = (to - cur).min(CHUNK);
            if state.active == 0 {
                advance_seed(&mut state.seed, n);
                state.advance_metal(tune, step, n);
                out[cur..cur + n].fill(0.0);
            } else {
                render_chunk(state, tune, step, push, scale, &mut out[cur..cur + n]);
            }
            cur += n;
        }
        from = to;
    }
}

fn render_chunk(state: &mut State, tune: f32, step: f32, push: f32, scale: f32, out: &mut [f32]) {
    let n = out.len();
    let mut noise_buf = [0.0f32; CHUNK];
    let mut seed = state.seed;
    for dst in noise_buf[..n].iter_mut() {
        seed = xs1(seed);
        *dst = seed as f32 * (1.0 / 2_147_483_648.0) - 1.0;
    }
    state.seed = seed;

    let need_metal = (state.active & METAL_MASK) != 0;
    let mut metal_buf = [0.0f32; CHUNK];
    let mut bell_buf = [0.0f32; CHUNK];
    if need_metal {
        let mut m = state.metal;
        let inc = [
            METAL[0] * tune * step,
            METAL[1] * tune * step,
            METAL[2] * tune * step,
            METAL[3] * tune * step,
            METAL[4] * tune * step,
            METAL[5] * tune * step,
        ];
        for i in 0..n {
            let mut sum = 0.0;
            for k in 0..6 {
                let mut ph = m[k] + inc[k];
                if ph >= 1.0 {
                    ph -= (ph as i32) as f32;
                }
                m[k] = ph;
                sum += if ph < 0.5 { 1.0 / 6.0 } else { -1.0 / 6.0 };
            }
            metal_buf[i] = sum;
            bell_buf[i] = (if m[4] < 0.5 { 0.5 } else { -0.5 }) + (if m[5] < 0.5 { 0.5 } else { -0.5 });
        }
        state.metal = m;
    } else {
        state.advance_metal(tune, step, n);
    }

    let mut sum_buf = [0.0f32; CHUNK];
    let mut mask = state.active;
    while mask != 0 {
        let drum = mask.trailing_zeros() as usize;
        mask &= mask - 1;
        let recipe = &RECIPES[drum];
        let (tone_fade, fall, rest_fade, turn) = state.fades[drum];
        let voice = &mut state.voices[drum];
        let hit = voice.hit;
        let mut tone_env = voice.tone;
        let mut fall_env = voice.fall;
        let mut rest_env = voice.rest;
        let mut phase = voice.phase;
        let mut low = voice.low;
        let mut band = voice.band;
        let mut heard = voice.heard;
        let has_tone = recipe.tone > 0.0;
        let has_metal = recipe.metal > 0.0;
        let metal_src = if drum == BELL { &bell_buf } else { &metal_buf };
        let tune_step = tune * step;
        let span = recipe.from - recipe.to;
        let mut died = false;

        for i in 0..n {
            if hit * tone_env.max(rest_env) < SILENCE {
                died = true;
                break;
            }
            let mut sound = 0.0;
            if has_tone {
                let hz_step = (recipe.to + span * fall_env) * tune_step;
                sound += fast_sine(phase) * tone_env * recipe.tone;
                phase += hz_step;
                if phase >= 1.0 {
                    phase -= (phase as i32) as f32;
                }
                fall_env *= fall;
                tone_env *= tone_fade;
            } else {
                tone_env = 0.0;
            }
            let mut rough = noise_buf[i] * recipe.noise;
            if has_metal {
                rough += metal_src[i] * recipe.metal;
            }
            if drum == CLAP {
                let ringing = heard >= HANDS[2];
                if !ringing {
                    let since = if heard >= HANDS[1] {
                        heard - HANDS[1]
                    } else {
                        heard
                    };
                    rough *= (1.0 - since * (1.0 / 0.009)).max(0.0);
                }
            } else if drum == SHAKER {
                rough *= (heard * (1.0 / 0.012)).min(1.0);
            }
            low += turn * band;
            let high = rough - low - recipe.width * band;
            band += turn * high;
            sound += band * rest_env;
            rest_env *= rest_fade;
            heard += step;
            sum_buf[i] += sound * hit;
        }

        if died {
            voice.hit = 0.0;
            voice.low = 0.0;
            voice.band = 0.0;
            state.active &= !(1u16 << drum);
        } else {
            voice.tone = tone_env;
            voice.fall = fall_env;
            voice.rest = rest_env;
            voice.phase = phase;
            voice.low = low;
            voice.band = band;
            voice.heard = heard;
        }
    }

    // Soft clip and scale, 4 samples at a time.
    let push_v = f32x4_splat(push);
    let one = f32x4_splat(1.0);
    let scale_v = f32x4_splat(scale);
    let n4 = n & !3;
    let src_ptr = sum_buf.as_ptr();
    let dst_ptr = out.as_mut_ptr();
    let mut i = 0;
    while i < n4 {
        unsafe {
            let s = v128_load(src_ptr.add(i) as *const v128);
            let pushed = f32x4_mul(s, push_v);
            let shaped = f32x4_mul(f32x4_div(pushed, f32x4_add(one, f32x4_abs(pushed))), scale_v);
            v128_store(dst_ptr.add(i) as *mut v128, shaped);
        }
        i += 4;
    }
    while i < n {
        let pushed = sum_buf[i] * push;
        out[i] = pushed / (1.0 + abs(pushed)) * scale;
        i += 1;
    }
}
