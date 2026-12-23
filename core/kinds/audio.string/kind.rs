// The old app's Karplus-Strong string (`builtin.karplus` in
// `crates/ojinstrument`, its string in `crates/ojcore-dsp`): each note
// fills a delay line one period long with a low-passed noise burst, and the
// line is read round and round, each sample replaced by the average of it
// and the next, times the damping. A short gate envelope takes the clicks
// off the start and end of a note.

/// Voices that can sound at once, as in the old instrument.
const VOICES: usize = 16;
/// The longest string: enough for the lowest keys at 96 kHz.
const LONGEST: usize = 16_384;
/// Below this level a released voice is silent and free (-80 dB).
const SILENCE: f32 = 1.0e-4;
/// The old string's floor against subnormal numbers.
const FLOOR: f32 = 1.0e-30;

const IDLE: u32 = 0;
const ATTACK: u32 = 1;
const HOLD: u32 = 2;
const RELEASE: u32 = 3;

/// One voice: its key, its string (the delay line, its length and the read
/// point), its gate envelope, how hard it was played, whether its key is
/// down or held by the pedal, and when it started.
#[derive(Clone, Copy)]
pub struct Voice {
    key: u32,
    line: [f32; LONGEST],
    length: u32,
    at: u32,
    stage: u32,
    level: f32,
    amp: f32,
    down: u32,
    held: u32,
    started: u32,
}

pub struct State {
    voices: [Voice; VOICES],
    count: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    if p.events(IN_NOTES).is_empty() && state.voices.iter().all(|v| v.stage == IDLE) {
        p.output(OUT_AUDIO).fill(0.0);
        return;
    }
    let rate = p.sample_rate;
    let attack = step_for(p.value(IN_ATTACK), rate);
    let release = p.value(IN_RELEASE);
    let fall = if release <= 0.0 {
        0.0
    } else {
        exp(-1.0 / (release * rate).max(1.0) as f64) as f32
    };
    let damping = p.value(IN_DAMPING);
    let pedal = p.value(IN_PEDAL) >= 0.5;
    let transpose = p.value(IN_TRANSPOSE);
    let level = p.value(IN_LEVEL);
    if !pedal {
        for voice in state.voices.iter_mut() {
            if voice.held == 1 {
                voice.held = 0;
                let_go(voice);
            }
        }
    }
    let events = p.events(IN_NOTES);
    let mut next = 0;
    let mut count = state.count;
    for (frame, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(n) = events[next].note() {
                let key = n.key as u32;
                if n.on {
                    let at = choose(&state.voices);
                    count += 1;
                    let voice = &mut state.voices[at];
                    let hz = 440.0 * exp2((key as f32 + transpose - 69.0) as f64 / 12.0) as f32;
                    voice.length = pluck(&mut voice.line, hz, rate);
                    voice.key = key;
                    voice.at = 0;
                    voice.stage = ATTACK;
                    voice.level = 0.0;
                    voice.amp = n.velocity;
                    voice.down = 1;
                    voice.held = 0;
                    voice.started = count;
                } else {
                    let mut newest: Option<usize> = None;
                    for (at, v) in state.voices.iter().enumerate() {
                        let newer = newest.is_none_or(|n| v.started > state.voices[n].started);
                        if v.key == key && v.down == 1 && v.stage != IDLE && newer {
                            newest = Some(at);
                        }
                    }
                    if let Some(at) = newest {
                        let voice = &mut state.voices[at];
                        voice.down = 0;
                        if pedal {
                            voice.held = 1;
                        } else {
                            let_go(voice);
                        }
                    }
                }
            }
            next += 1;
        }
        let mut sum = 0.0;
        for voice in state.voices.iter_mut() {
            if voice.stage == IDLE {
                continue;
            }
            let gain = envelope(voice, attack, fall);
            let here = voice.at as usize;
            let after = if here + 1 == voice.length as usize {
                0
            } else {
                here + 1
            };
            let x = voice.line[here];
            voice.line[here] = flush(0.5 * (x + voice.line[after]) * damping);
            voice.at = after as u32;
            sum += x * gain * voice.amp * level;
        }
        *out = sum;
    }
    state.count = count;
}

/// Fill one period of the line with noise, low-passed and scaled so its peak
/// is 0.9, seeded by the period so a key always sounds the same. Returns the
/// period in samples.
fn pluck(line: &mut [f32; LONGEST], hz: f32, rate: f32) -> u32 {
    let length = ((rate / hz) as usize).clamp(2, LONGEST);
    let mut seed: u32 = (0x2545_f491 ^ (length as u32).wrapping_mul(2_654_435_761)) | 1;
    let mut lp = 0.0f32;
    let mut peak = 0.0f32;
    for s in line[..length].iter_mut() {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let white = (seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
        lp += 0.35 * (white - lp);
        *s = lp;
        if abs(lp) > peak {
            peak = abs(lp);
        }
    }
    if peak > 0.0 {
        let gain = 0.9 / peak;
        for s in line[..length].iter_mut() {
            *s *= gain;
        }
    }
    length as u32
}

/// A free voice, or else the one that started first.
fn choose(voices: &[Voice; VOICES]) -> usize {
    if let Some(at) = voices.iter().position(|v| v.stage == IDLE) {
        return at;
    }
    let mut oldest = 0;
    for (at, v) in voices.iter().enumerate() {
        if v.started < voices[oldest].started {
            oldest = at;
        }
    }
    oldest
}

fn let_go(voice: &mut Voice) {
    if voice.stage != IDLE {
        voice.stage = RELEASE;
    }
}

/// One step of the old gate: a straight rise to full, held there while the
/// key is down, then a fall by a factor of e every `release` seconds.
fn envelope(voice: &mut Voice, attack: f32, fall: f32) -> f32 {
    match voice.stage {
        ATTACK => {
            voice.level += attack;
            if voice.level >= 1.0 {
                voice.level = 1.0;
                voice.stage = HOLD;
            }
        }
        HOLD => voice.level = 1.0,
        _ => {
            voice.level *= fall;
            if voice.level <= SILENCE {
                voice.level = 0.0;
                voice.stage = IDLE;
            }
        }
    }
    voice.level
}

fn step_for(time: f32, rate: f32) -> f32 {
    if time <= 0.0 {
        1.0
    } else {
        1.0 / (time * rate).max(1.0)
    }
}

/// 2 to the power `x`, to about one part in 10^15.
fn exp2(x: f64) -> f64 {
    if x < -1000.0 {
        return 0.0;
    }
    let mut whole = (x + 0.5) as i64;
    if whole as f64 > x + 0.5 {
        whole -= 1;
    }
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.35 by its series to the fourteenth power.
    let mut sum = 1.0;
    let mut term = 1.0;
    for n in 1..15 {
        term *= f / n as f64;
        sum += term;
    }
    if whole < -1022 {
        return 0.0;
    }
    sum * f64::from_bits(((whole.min(1023) + 1023) as u64) << 52)
}

fn exp(x: f64) -> f64 {
    exp2(x * core::f64::consts::LOG2_E)
}

fn flush(x: f32) -> f32 {
    if abs(x) < FLOOR { 0.0 } else { x }
}
