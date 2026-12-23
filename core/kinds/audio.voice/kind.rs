// The old app's built-in instrument voices. For each of sixteen families it
// drew one note, middle C at 24 kHz, from a recipe of partials, and its
// sampler played that note across the keyboard with an envelope. This kind
// draws the same note and plays it the same way. When `family` changes the
// new note is drawn a little each block, beside the one that sounds.

/// Voices that can sound at once, as in the old sampler.
const VOICES: usize = 16;
/// The rate the notes are drawn at, and the key and pitch they are drawn at.
const RATE: f64 = 24_000.0;
const ROOT_KEY: f32 = 60.0;
const ROOT_HZ: f64 = 261.6256;
/// The longest note a recipe draws: 2.4 s.
const LONGEST: usize = 57_600;
/// Below this level a released voice is silent and free (-80 dB).
const SILENCE: f32 = 1.0e-4;

const IDLE: u32 = 0;
const ATTACK: u32 = 1;
const DECAY: u32 = 2;
const SUSTAIN: u32 = 3;
const RELEASE: u32 = 4;
/// Fading out in 5 ms, before its note is drawn over.
const STOPPING: u32 = 5;

/// A family's recipe, as `voiceSynth.ts` had it: length, attack, release
/// tail (0: its default of 0.05 s), stretch of the partials, vibrato rate
/// and depth, tremolo rate and depth, breath noise, and the partials as
/// (multiple of the pitch, level, decay per second; 0 holds).
struct Recipe {
    name: &'static [u8],
    seconds: f64,
    attack: f64,
    release: f64,
    stretch: f64,
    vibrato: (f64, f64),
    tremolo: (f64, f64),
    noise: f64,
    partials: &'static [(f64, f64, f64)],
}

const RECIPES: [Recipe; 16] = [
    Recipe {
        name: b"keys",
        seconds: 1.6,
        attack: 0.004,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 3.0),
            (2.0, 0.45, 4.5),
            (3.0, 0.22, 6.0),
            (4.0, 0.12, 8.0),
            (6.0, 0.06, 11.0),
        ],
    },
    Recipe {
        name: b"piano",
        seconds: 2.0,
        attack: 0.003,
        release: 0.0,
        stretch: 0.0008,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 1.6),
            (2.0, 0.6, 2.4),
            (3.0, 0.4, 3.2),
            (4.0, 0.26, 4.0),
            (5.0, 0.16, 5.0),
            (6.0, 0.1, 6.5),
            (8.0, 0.05, 9.0),
        ],
    },
    Recipe {
        name: b"epiano",
        seconds: 1.8,
        attack: 0.004,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (5.0, 0.18),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 2.2),
            (2.0, 0.3, 3.5),
            (4.0, 0.5, 5.5),
            (5.0, 0.12, 7.0),
        ],
    },
    Recipe {
        name: b"organ",
        seconds: 1.8,
        attack: 0.006,
        release: 0.12,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (6.5, 0.08),
        noise: 0.0,
        partials: &[
            (0.5, 0.3, 0.0),
            (1.0, 1.0, 0.0),
            (2.0, 0.7, 0.0),
            (3.0, 0.5, 0.0),
            (4.0, 0.4, 0.0),
            (6.0, 0.25, 0.0),
            (8.0, 0.18, 0.0),
        ],
    },
    Recipe {
        name: b"mallet",
        seconds: 1.6,
        attack: 0.002,
        release: 0.0,
        stretch: 0.004,
        vibrato: (0.0, 0.0),
        tremolo: (5.5, 0.25),
        noise: 0.0,
        partials: &[(1.0, 1.0, 3.0), (4.0, 0.5, 5.0), (10.0, 0.18, 8.0)],
    },
    Recipe {
        name: b"bell",
        seconds: 2.4,
        attack: 0.002,
        release: 0.0,
        stretch: 0.006,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 0.7, 1.2),
            (2.76, 1.0, 1.6),
            (5.4, 0.5, 2.4),
            (8.9, 0.25, 3.5),
        ],
    },
    Recipe {
        name: b"pluck",
        seconds: 1.8,
        attack: 0.002,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 2.6),
            (2.0, 0.7, 3.4),
            (3.0, 0.5, 4.4),
            (4.0, 0.35, 5.6),
            (5.0, 0.22, 7.0),
            (6.0, 0.14, 9.0),
        ],
    },
    Recipe {
        name: b"bass",
        seconds: 1.8,
        attack: 0.004,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 2.0),
            (2.0, 0.5, 3.0),
            (3.0, 0.22, 4.5),
            (4.0, 0.1, 6.0),
        ],
    },
    Recipe {
        name: b"strings",
        seconds: 2.2,
        attack: 0.09,
        release: 0.2,
        stretch: 0.0,
        vibrato: (5.0, 0.005),
        tremolo: (0.0, 0.0),
        noise: 0.02,
        partials: &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (3.0, 0.28, 0.0),
            (4.0, 0.15, 0.0),
            (5.0, 0.08, 0.0),
            (6.0, 0.04, 0.0),
        ],
    },
    Recipe {
        name: b"brass",
        seconds: 2.0,
        attack: 0.03,
        release: 0.14,
        stretch: 0.0,
        vibrato: (5.0, 0.004),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 0.8, 0.0),
            (2.0, 1.0, 0.0),
            (3.0, 0.8, 0.0),
            (4.0, 0.6, 0.0),
            (5.0, 0.4, 0.0),
            (6.0, 0.25, 0.0),
        ],
    },
    Recipe {
        name: b"reed",
        seconds: 2.0,
        attack: 0.02,
        release: 0.14,
        stretch: 0.0,
        vibrato: (5.4, 0.005),
        tremolo: (0.0, 0.0),
        noise: 0.05,
        partials: &[
            (1.0, 1.0, 0.0),
            (3.0, 0.6, 0.0),
            (5.0, 0.4, 0.0),
            (7.0, 0.22, 0.0),
            (9.0, 0.12, 0.0),
        ],
    },
    Recipe {
        name: b"flute",
        seconds: 1.9,
        attack: 0.04,
        release: 0.12,
        stretch: 0.0,
        vibrato: (5.6, 0.006),
        tremolo: (0.0, 0.0),
        noise: 0.12,
        partials: &[(1.0, 1.0, 0.0), (2.0, 0.25, 0.0), (3.0, 0.08, 0.0)],
    },
    Recipe {
        name: b"lead",
        seconds: 1.8,
        attack: 0.008,
        release: 0.1,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (3.0, 0.33, 0.0),
            (4.0, 0.25, 0.0),
            (5.0, 0.2, 0.0),
            (6.0, 0.16, 0.0),
            (7.0, 0.13, 0.0),
        ],
    },
    Recipe {
        name: b"pad",
        seconds: 2.4,
        attack: 0.18,
        release: 0.3,
        stretch: 0.0,
        vibrato: (0.6, 0.004),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (2.01, 0.4, 0.0),
            (3.0, 0.3, 0.0),
            (4.0, 0.18, 0.0),
        ],
    },
    Recipe {
        name: b"percussion",
        seconds: 0.9,
        attack: 0.001,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.6,
        partials: &[(1.0, 1.0, 16.0), (2.4, 0.4, 22.0)],
    },
    Recipe {
        name: b"world",
        seconds: 1.8,
        attack: 0.003,
        release: 0.0,
        stretch: 0.0,
        vibrato: (0.0, 0.0),
        tremolo: (0.0, 0.0),
        noise: 0.0,
        partials: &[
            (1.0, 1.0, 3.0),
            (2.0, 0.6, 4.0),
            (3.0, 0.35, 5.5),
            (5.0, 0.16, 8.0),
        ],
    },
];

/// Frames of a note drawn for each frame a block plays, while a new family
/// is drawn: 1,024 in a block of 64, a small part of its time.
const DRAWN_PER_FRAME: usize = 16;

/// One voice: its key, the drawn note it plays, where it is in the note and
/// how fast it moves, its envelope, how hard it was played, its brightness
/// filter, and whether its key is down or held by the pedal.
#[derive(Clone, Copy)]
pub struct Voice {
    key: u32,
    buffer: u32,
    at: f64,
    step: f64,
    stage: u32,
    level: f32,
    amp: f32,
    lp: f32,
    bright: f32,
    down: u32,
    held: u32,
    started: u32,
}

/// A note being drawn: its family plus one (0: none), the next frame to
/// draw, where each partial's decay has got to, the breath noise, the
/// peak so far and the noise generator.
#[derive(Clone, Copy)]
pub struct Drawing {
    family: u32,
    at: u32,
    fade: [f64; 8],
    breath: f64,
    peak: f64,
    random: u32,
}

pub struct State {
    /// Two drawn notes, each with its length and the gain that brings its
    /// peak to 0.9. New notes play `current`, whose family plus one is
    /// `drawn` (0: none yet); a new family is drawn into the other.
    notes: [[f32; LONGEST]; 2],
    lengths: [u32; 2],
    gains: [f32; 2],
    current: u32,
    drawn: u32,
    drawing: Drawing,
    voices: [Voice; VOICES],
    count: u32,
}

/// Start drawing `family`'s note from its first frame.
fn begin(family: usize) -> Drawing {
    Drawing {
        family: family as u32 + 1,
        at: 0,
        fade: [1.0; 8],
        breath: 0.0,
        peak: 0.0,
        random: seed(RECIPES[family].name),
    }
}

/// Draw up to `budget` more frames of a family's note into `note`, as
/// `synthesize` in `voiceSynth.ts` did: partials of middle C under an
/// envelope, with vibrato, tremolo and breath where the recipe has them.
/// Returns true when the note is whole; its peak is then `drawing.peak`.
fn draw(recipe: &Recipe, note: &mut [f32; LONGEST], drawing: &mut Drawing, budget: usize) -> bool {
    let frames = ((RATE * recipe.seconds) as usize).min(LONGEST);
    let from = drawing.at as usize;
    let to = frames.min(from.saturating_add(budget));
    let mut random = Mulberry(drawing.random);
    let sustained = recipe.partials.iter().any(|p| p.2 == 0.0);
    let release = if recipe.release > 0.0 {
        recipe.release
    } else {
        0.05
    };
    let release_start = recipe.seconds - release;
    // Each partial's decay over one frame.
    let mut fall = [1.0f64; 8];
    for (f, p) in fall.iter_mut().zip(recipe.partials) {
        *f = if p.2 > 0.0 { exp(-p.2 / RATE) } else { 1.0 };
    }
    let mut breath = drawing.breath;
    let mut peak = drawing.peak;
    for (i, out) in note.iter_mut().enumerate().take(to).skip(from) {
        let t = i as f64 / RATE;
        let mut shape = if t < recipe.attack {
            t / recipe.attack
        } else if sustained && t > release_start {
            ((recipe.seconds - t) / release).max(0.0)
        } else {
            1.0
        };
        if recipe.tremolo.0 > 0.0 {
            shape *= 1.0 - recipe.tremolo.1 * 0.5 * (1.0 - cos_turns(recipe.tremolo.0 * t));
        }
        let vibrato = if recipe.vibrato.0 > 0.0 {
            1.0 + recipe.vibrato.1 * sin_turns(recipe.vibrato.0 * t)
        } else {
            1.0
        };
        let mut sum = 0.0;
        for ((fade, fall), &(multiple, amount, _)) in
            drawing.fade.iter_mut().zip(fall).zip(recipe.partials)
        {
            let stretch = if recipe.stretch > 0.0 {
                1.0 + recipe.stretch * multiple * multiple
            } else {
                1.0
            };
            let hz = ROOT_HZ * multiple * stretch * vibrato;
            sum += amount * *fade * sin_turns(hz * t);
            *fade *= fall;
        }
        if recipe.noise > 0.0 {
            let white = random.next() * 2.0 - 1.0;
            breath += 0.25 * (white - breath);
            sum += recipe.noise * breath;
        }
        let v = shape * sum;
        *out = v as f32;
        if v.abs() > peak {
            peak = v.abs();
        }
    }
    drawing.at = to as u32;
    drawing.breath = breath;
    drawing.peak = peak;
    drawing.random = random.0;
    to == frames
}

/// The gain that scales a drawn note's peak to 0.9.
fn gain_for(peak: f64) -> f32 {
    if peak > 0.0 {
        (0.9 / peak) as f32
    } else {
        1.0
    }
}

/// The FNV-1a hash of a name, as `stableSeed` worked it out.
fn seed(name: &[u8]) -> u32 {
    let mut h: u32 = 2_166_136_261;
    for &c in name {
        h ^= c as u32;
        h = h.wrapping_mul(16_777_619);
    }
    h
}

/// The mulberry32 generator of `voiceSynth.ts`, for the same breath noise.
struct Mulberry(u32);

impl Mulberry {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let a = self.0;
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let family = (p.value(IN_FAMILY) + 0.5) as usize % RECIPES.len();
    let wanted = family as u32 + 1;
    if state.drawn == 0 {
        // Nothing has played yet, so nothing can be cut short: the first
        // note is drawn whole, and a note on the first frame sounds.
        let mut drawing = begin(family);
        let current = state.current as usize;
        draw(
            &RECIPES[family],
            &mut state.notes[current],
            &mut drawing,
            LONGEST,
        );
        state.lengths[current] = drawing.at;
        state.gains[current] = gain_for(drawing.peak);
        state.drawn = wanted;
    } else if state.drawn == wanted {
        // Back to the family that sounds: stop any drawing.
        state.drawing.family = 0;
    } else {
        // Another family is drawn into the other note a little each block,
        // while new notes still play the family that sounds. Voices still
        // playing the other note, from two families ago, fade out first,
        // and the drawing starts once they are silent.
        let other = 1 - state.current;
        if state.drawing.family != wanted {
            let mut sounding = false;
            for voice in state.voices.iter_mut() {
                if voice.buffer == other && voice.stage != IDLE {
                    voice.stage = STOPPING;
                    sounding = true;
                }
            }
            if !sounding {
                state.drawing = begin(family);
            }
        }
        let budget = p.frames.max(1) * DRAWN_PER_FRAME;
        let note = &mut state.notes[other as usize];
        if state.drawing.family == wanted
            && draw(&RECIPES[family], note, &mut state.drawing, budget)
        {
            state.lengths[other as usize] = state.drawing.at;
            state.gains[other as usize] = gain_for(state.drawing.peak);
            state.current = other;
            state.drawn = wanted;
            state.drawing.family = 0;
        }
    }
    // Nothing sounds and nothing starts: silence, for next to no work.
    if p.events(IN_NOTES).is_empty() && state.voices.iter().all(|v| v.stage == IDLE) {
        p.output(OUT_AUDIO).fill(0.0);
        return;
    }
    let rate = p.sample_rate;
    let attack = step_for(p.value(IN_ATTACK), rate);
    let sustain = p.value(IN_SUSTAIN);
    let decay = step_for(p.value(IN_DECAY), rate) * (1.0 - sustain);
    let release = p.value(IN_RELEASE);
    let fall = if release <= 0.0 {
        0.0
    } else {
        exp(-1.0 / (release * rate).max(1.0) as f64) as f32
    };
    let quick = exp(-9.21 / (0.005 * rate).max(1.0) as f64) as f32;
    let pedal = p.value(IN_PEDAL) >= 0.5;
    let bend = exp2((p.value(IN_BEND) * p.value(IN_RANGE)) as f64 / 12.0);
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
                    let semitones = key as f32 + transpose - ROOT_KEY;
                    state.voices[at] = Voice {
                        key,
                        buffer: state.current,
                        at: 0.0,
                        step: exp2(semitones as f64 / 12.0) * RATE / rate as f64,
                        stage: ATTACK,
                        level: 0.0,
                        amp: n.velocity,
                        lp: 0.0,
                        bright: brightness(n.velocity, rate),
                        down: 1,
                        held: 0,
                        started: count,
                    };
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
            let buffer = voice.buffer as usize;
            let note = &state.notes[buffer][..state.lengths[buffer] as usize];
            let gain = envelope(voice, attack, decay, sustain, fall, quick) * state.gains[buffer];
            let whole = voice.at as usize;
            let part = (voice.at - whole as f64) as f32;
            // Past the end is checked first: `whole` may be as large as a
            // usize goes, after a long release far past the end.
            let x = if whole >= note.len() {
                0.0
            } else if whole + 1 < note.len() {
                note[whole] * (1.0 - part) + note[whole + 1] * part
            } else {
                note[whole]
            };
            voice.lp = flush(voice.lp + voice.bright * (x - voice.lp));
            sum += voice.lp * gain * voice.amp * level;
            voice.at += voice.step * bend;
            if voice.at >= note.len() as f64 {
                let_go(voice);
            }
        }
        *out = sum;
    }
    state.count = count;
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
    if voice.stage != IDLE && voice.stage != STOPPING {
        voice.stage = RELEASE;
    }
}

/// One step of the old sampler's envelope, or of a voice fading out by
/// `quick` a frame.
fn envelope(
    voice: &mut Voice,
    attack: f32,
    decay: f32,
    sustain: f32,
    fall: f32,
    quick: f32,
) -> f32 {
    match voice.stage {
        ATTACK => {
            voice.level += attack;
            if voice.level >= 1.0 {
                voice.level = 1.0;
                voice.stage = DECAY;
            }
        }
        DECAY => {
            voice.level -= decay;
            if voice.level <= sustain {
                voice.level = sustain;
                voice.stage = SUSTAIN;
            }
        }
        SUSTAIN => voice.level = sustain,
        STOPPING => {
            voice.level *= quick;
            if voice.level <= SILENCE {
                voice.level = 0.0;
                voice.stage = IDLE;
            }
        }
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

/// The old sampler's brightness for a velocity: a one-pole low-pass from
/// 500 Hz for the softest note to seven octaves higher for the hardest.
fn brightness(velocity: f32, rate: f32) -> f32 {
    let cutoff = 500.0 * exp2(velocity as f64 * 7.0) as f32;
    (1.0 - exp((-2.0 * core::f32::consts::PI * cutoff / rate.max(1.0)) as f64) as f32)
        .clamp(0.0, 1.0)
}

/// Sine of a phase in turns, to about one part in 10^14.
fn sin_turns(turns: f64) -> f64 {
    // Into -0.5..0.5 turns, then -0.25..0.25 by the symmetry about 0.25.
    let mut x = turns - (turns as i64) as f64;
    if x > 0.5 {
        x -= 1.0;
    } else if x < -0.5 {
        x += 1.0;
    }
    if x > 0.25 {
        x = 0.5 - x;
    } else if x < -0.25 {
        x = -0.5 - x;
    }
    let r = x * core::f64::consts::TAU;
    let r2 = r * r;
    // Taylor series to r^17.
    let mut sum = 1.0;
    for n in (1..9).rev() {
        let n = n as f64;
        sum = 1.0 - r2 / ((2.0 * n) * (2.0 * n + 1.0)) * sum;
    }
    r * sum
}

fn cos_turns(turns: f64) -> f64 {
    sin_turns(turns + 0.25)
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
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
