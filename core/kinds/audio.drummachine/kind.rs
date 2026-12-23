// Two drum machines, worked out from what their circuits do: oscillators
// that fall in pitch as they ring, noise and six squares out of tune through
// bands, and an envelope for each. README.md says how each drum is made.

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

/// Hits that can ring at once: each drum, and the last hit of it on its way out.
const VOICES: usize = 24;
/// Frames worked out at a time.
const CHUNK: usize = 32;
/// Below this a drum is silent and free (-90 dB).
const SILENCE: f32 = 3.0e-5;
/// Seconds in which a hit goes that another takes the place of.
const GIVES_WAY: f32 = 0.005;
/// How long a clap's hands are apart, and how fast each dies away, in seconds.
const HANDS: f32 = 0.010_5;
const HAND: f32 = 0.003_6;
/// The six squares of each kit's metal, in Hz: no two of them in tune.
const METAL: [[f32; 6]; 2] = [
    [205.3, 304.4, 369.6, 522.7, 540.0, 800.0],
    [401.3, 587.1, 731.9, 1013.7, 1327.0, 1839.3],
];
/// A one-way half-band filter, 90 dB down: twice the rate for the drive, so
/// that what it adds does not fold back.
const HALF: [f32; 6] = [0.049_357, 0.181_156_4, 0.358_327, 0.546_107_6, 0.727_328_7, 0.905_523_2];

/// An oscillator that is hit: it starts `fast` and `slow` times its pitch
/// too high, comes down in about the seconds beside them, and rings until it
/// is 60 dB down.
#[derive(Clone, Copy)]
struct Tone {
    loud: f32,
    hz: f32,
    fast: (f32, f32),
    slow: (f32, f32),
    seconds: f32,
}

/// Noise, or the squares, through a band around `hz` and past `above` Hz.
/// `strike` of it is gone after a short time of its own.
#[derive(Clone, Copy)]
struct Band {
    loud: f32,
    of: Source,
    hz: f32,
    /// 0.2 is a narrow band, 2 a wide one.
    width: f32,
    above: f32,
    seconds: f32,
    strike: (f32, f32),
}

#[derive(Clone, Copy, PartialEq)]
enum Source {
    Noise,
    /// The six squares; the two highest alone; and the six against each other.
    Metal,
    Bell,
    Clash,
}

#[derive(Clone, Copy)]
struct Drum {
    level: f32,
    /// Where it stands: -1 left, 1 right.
    side: f32,
    tones: [Tone; 3],
    bands: [Band; 3],
    /// The edge that sets it off, and how bright that is in Hz.
    click: (f32, f32),
    /// How hard its tones are pushed into their transistor.
    push: f32,
    /// Hands of a clap before the one that rings.
    hands: f32,
    /// Seconds it takes to rise.
    rise: f32,
}

const NONE: Tone = tone(0.0, 100.0, (0.0, 0.01), (0.0, 0.01), 0.01);
const STILL: Band = band(0.0, Source::Noise, (1000.0, 1.0, 20.0), 0.01, (0.0, 0.01));
const DRUM: Drum = Drum {
    level: 1.0,
    side: 0.0,
    tones: [NONE; 3],
    bands: [STILL; 3],
    click: (0.0, 3000.0),
    push: 0.0,
    hands: 0.0,
    rise: 0.0,
};

const fn tone(loud: f32, hz: f32, fast: (f32, f32), slow: (f32, f32), seconds: f32) -> Tone {
    Tone { loud, hz, fast, slow, seconds }
}

const fn band(loud: f32, of: Source, at: (f32, f32, f32), seconds: f32, strike: (f32, f32)) -> Band {
    Band { loud, of, hz: at.0, width: at.1, above: at.2, seconds, strike }
}

/// A tom of the first kit, and one of the second.
const fn soft_tom(hz: f32, seconds: f32, side: f32) -> Drum {
    Drum {
        level: 0.55,
        side,
        tones: [tone(1.0, hz, (0.6, 0.004), (0.22, 0.04), seconds), NONE, NONE],
        bands: [band(0.35, Source::Noise, (hz * 5.0, 1.4, 60.0), seconds * 0.6, (0.6, 0.03)), STILL, STILL],
        click: (0.3, 2500.0),
        ..DRUM
    }
}

const fn hard_tom(hz: f32, seconds: f32, side: f32) -> Drum {
    Drum {
        level: 0.39,
        side,
        tones: [
            tone(1.0, hz, (0.9, 0.006), (0.55, 0.035), seconds),
            tone(0.32, hz * 1.52, (0.9, 0.006), (0.5, 0.03), seconds * 0.55),
            tone(0.14, hz * 2.77, (0.6, 0.006), (0.4, 0.03), seconds * 0.3),
        ],
        bands: [band(0.5, Source::Noise, (hz * 9.0, 1.6, 200.0), 0.09, (0.6, 0.02)), STILL, STILL],
        click: (0.6, 5000.0),
        push: 0.8,
        ..DRUM
    }
}

static KITS: [[Drum; DRUMS]; 2] = [
    // The deep kit: resonators that ring on their own, and metal.
    [
        Drum {
            level: 0.47,
            tones: [tone(1.0, 49.5, (1.7, 0.004_5), (0.17, 0.05), 1.5), NONE, NONE],
            click: (0.5, 2200.0),
            push: 0.35,
            ..DRUM
        },
        Drum {
            level: 0.41,
            side: -0.25,
            tones: [
                tone(0.9, 1667.0, (0.1, 0.002), (0.0, 0.01), 0.032),
                tone(0.55, 455.0, (0.2, 0.002), (0.0, 0.01), 0.05),
                NONE,
            ],
            bands: [band(0.4, Source::Noise, (3500.0, 1.2, 1200.0), 0.012, (0.0, 0.01)), STILL, STILL],
            click: (0.6, 7000.0),
            push: 2.0,
            ..DRUM
        },
        Drum {
            level: 0.56,
            tones: [
                tone(0.62, 178.0, (0.7, 0.004), (0.06, 0.03), 0.24),
                tone(0.4, 331.0, (0.4, 0.004), (0.04, 0.03), 0.13),
                NONE,
            ],
            bands: [
                band(0.85, Source::Noise, (5200.0, 1.5, 1100.0), 0.3, (0.35, 0.05)),
                band(0.35, Source::Noise, (9500.0, 1.0, 5000.0), 0.17, (0.4, 0.03)),
                STILL,
            ],
            click: (0.25, 5000.0),
            ..DRUM
        },
        Drum {
            level: 1.74,
            side: 0.15,
            bands: [
                band(1.2, Source::Noise, (1080.0, 0.55, 500.0), 0.42, (0.62, 0.09)),
                band(0.35, Source::Noise, (2600.0, 1.2, 1500.0), 0.24, (0.6, 0.06)),
                STILL,
            ],
            hands: 3.0,
            ..DRUM
        },
        Drum {
            level: 2.03,
            side: 0.28,
            bands: [
                band(1.6, Source::Metal, (7600.0, 0.5, 6800.0), 0.14, (0.4, 0.025)),
                band(1.5, Source::Metal, (11000.0, 0.7, 8000.0), 0.1, (0.4, 0.015)),
                STILL,
            ],
            ..DRUM
        },
        Drum {
            level: 1.80,
            side: 0.28,
            bands: [
                band(1.6, Source::Metal, (7600.0, 0.5, 6800.0), 0.62, (0.25, 0.05)),
                band(1.3, Source::Metal, (11000.0, 0.7, 8000.0), 0.45, (0.4, 0.03)),
                STILL,
            ],
            ..DRUM
        },
        soft_tom(84.0, 0.52, -0.4),
        soft_tom(124.0, 0.44, -0.05),
        soft_tom(172.0, 0.38, 0.3),
        Drum {
            level: 1.54,
            side: -0.35,
            bands: [
                band(0.8, Source::Metal, (3440.0, 0.45, 2400.0), 0.9, (0.45, 0.08)),
                band(1.7, Source::Metal, (7100.0, 0.5, 5600.0), 2.3, (0.3, 0.12)),
                band(1.4, Source::Metal, (11000.0, 0.8, 8500.0), 1.3, (0.4, 0.06)),
            ],
            ..DRUM
        },
        Drum {
            level: 1.70,
            side: 0.4,
            bands: [
                band(0.9, Source::Metal, (3440.0, 0.35, 2600.0), 0.35, (0.5, 0.03)),
                band(1.5, Source::Metal, (7100.0, 0.4, 6000.0), 1.4, (0.55, 0.05)),
                band(1.0, Source::Metal, (10500.0, 0.8, 8500.0), 0.8, (0.6, 0.03)),
            ],
            ..DRUM
        },
        Drum {
            level: 0.55,
            side: 0.2,
            bands: [
                band(0.95, Source::Bell, (830.0, 0.9, 350.0), 0.55, (0.6, 0.06)),
                band(0.5, Source::Bell, (2640.0, 0.8, 1300.0), 0.4, (0.6, 0.04)),
                STILL,
            ],
            push: 0.0,
            ..DRUM
        },
        Drum {
            level: 0.76,
            side: 0.35,
            bands: [band(1.1, Source::Noise, (8000.0, 0.8, 5200.0), 0.07, (0.0, 0.01)), STILL, STILL],
            rise: 0.005,
            ..DRUM
        },
    ],
    // The punchy kit: oscillators swept by an envelope, and noise.
    [
        Drum {
            level: 0.51,
            tones: [tone(1.0, 51.0, (3.0, 0.007), (1.15, 0.026), 0.52), NONE, NONE],
            bands: [band(0.7, Source::Noise, (3200.0, 1.4, 700.0), 0.014, (0.0, 0.01)), STILL, STILL],
            click: (1.3, 6500.0),
            push: 1.1,
            ..DRUM
        },
        Drum {
            level: 0.39,
            side: -0.25,
            tones: [
                tone(0.5, 224.0, (0.0, 0.01), (0.0, 0.01), 0.04),
                tone(0.75, 498.0, (0.0, 0.01), (0.0, 0.01), 0.036),
                tone(0.7, 995.0, (0.0, 0.01), (0.0, 0.01), 0.032),
            ],
            click: (0.9, 9000.0),
            push: 4.0,
            ..DRUM
        },
        Drum {
            level: 0.39,
            tones: [
                tone(0.75, 186.0, (1.1, 0.005), (0.35, 0.02), 0.19),
                tone(0.42, 334.0, (0.8, 0.004), (0.25, 0.018), 0.12),
                NONE,
            ],
            bands: [
                band(0.95, Source::Noise, (3000.0, 1.7, 900.0), 0.36, (0.45, 0.05)),
                band(0.75, Source::Noise, (8500.0, 1.3, 5000.0), 0.24, (0.4, 0.04)),
                STILL,
            ],
            click: (0.5, 7000.0),
            push: 0.8,
            ..DRUM
        },
        Drum {
            level: 1.17,
            side: 0.15,
            bands: [
                band(1.2, Source::Noise, (1250.0, 0.7, 700.0), 0.3, (0.6, 0.06)),
                band(0.6, Source::Noise, (3800.0, 1.5, 1800.0), 0.2, (0.65, 0.04)),
                STILL,
            ],
            hands: 3.0,
            ..DRUM
        },
        Drum {
            level: 0.64,
            side: 0.28,
            bands: [
                band(0.8, Source::Noise, (9500.0, 0.8, 7000.0), 0.13, (0.45, 0.02)),
                band(1.3, Source::Clash, (6800.0, 0.8, 5800.0), 0.1, (0.45, 0.02)),
                STILL,
            ],
            ..DRUM
        },
        Drum {
            level: 0.52,
            side: 0.28,
            bands: [
                band(0.75, Source::Noise, (9500.0, 0.8, 7000.0), 0.55, (0.3, 0.04)),
                band(1.3, Source::Clash, (6800.0, 0.8, 5800.0), 0.5, (0.3, 0.04)),
                STILL,
            ],
            ..DRUM
        },
        hard_tom(80.0, 0.48, -0.4),
        hard_tom(118.0, 0.42, -0.05),
        hard_tom(164.0, 0.37, 0.3),
        Drum {
            level: 0.38,
            side: -0.35,
            bands: [
                band(0.95, Source::Clash, (4300.0, 1.0, 2600.0), 1.5, (0.5, 0.1)),
                band(0.75, Source::Noise, (6500.0, 1.2, 4000.0), 2.2, (0.5, 0.15)),
                band(0.6, Source::Noise, (11000.0, 0.9, 8500.0), 1.6, (0.4, 0.08)),
            ],
            ..DRUM
        },
        Drum {
            level: 0.52,
            side: 0.4,
            tones: [tone(0.1, 3170.0, (0.0, 0.01), (0.0, 0.01), 0.5), NONE, NONE],
            bands: [
                band(1.1, Source::Clash, (5200.0, 0.6, 3800.0), 1.5, (0.6, 0.04)),
                band(0.4, Source::Noise, (8500.0, 1.0, 6500.0), 1.1, (0.7, 0.03)),
                STILL,
            ],
            ..DRUM
        },
        Drum {
            level: 0.65,
            side: 0.2,
            bands: [
                band(0.9, Source::Bell, (900.0, 1.0, 420.0), 0.38, (0.55, 0.05)),
                band(0.65, Source::Bell, (3000.0, 1.0, 1500.0), 0.3, (0.55, 0.04)),
                STILL,
            ],
            ..DRUM
        },
        Drum {
            level: 0.59,
            side: 0.35,
            bands: [band(1.1, Source::Noise, (6800.0, 1.0, 4200.0), 0.085, (0.0, 0.01)), STILL, STILL],
            rise: 0.004,
            ..DRUM
        },
    ],
];

/// One hit.
#[derive(Clone, Copy)]
struct Voice {
    /// It sounds, and it is on its way out.
    on: bool,
    going: bool,
    kit: u8,
    drum: u8,
    /// Loudness of the hit, how much of its edge there is, and its pitch
    /// beside the drum's own.
    hit: f32,
    edge: f32,
    ratio: f32,
    /// What is left of it once it is on its way out.
    left: f32,
    /// Seconds since it was hit.
    heard: f32,
    click: f32,
    click_low: f32,
    phase: [f32; 3],
    /// What is left of each tone, and of how much too high it started.
    ring: [f32; 3],
    fall: [[f32; 2]; 3],
    /// What is left of each band and of its strike, and what its two
    /// filters hold.
    stay: [f32; 3],
    strike: [f32; 3],
    held: [[f32; 4]; 3],
    seed: u32,
}

pub struct State {
    voices: [Voice; VOICES],
    ready: bool,
    metal: [[f32; 6]; 2],
    seed: u32,
    /// Frames since the last drum went quiet.
    quiet: u32,
    tune: f32,
    drive: f32,
    level: f32,
    up: [[[f32; 2]; 6]; 2],
    down: [[[f32; 2]; 6]; 2],
}

/// The drum a key plays, and how much higher than it is, in semitones.
fn drum_of(key: u8) -> (usize, f32) {
    match key {
        35 | 36 => (KICK, 0.0),
        37 => (RIM, 0.0),
        38 | 40 => (SNARE, 0.0),
        39 => (CLAP, 0.0),
        41 => (LOW_TOM, 0.0),
        43 => (LOW_TOM, 3.0),
        42 | 44 => (HAT, 0.0),
        45 => (MID_TOM, 0.0),
        47 => (MID_TOM, 3.0),
        46 => (OPEN_HAT, 0.0),
        48 => (HIGH_TOM, 0.0),
        50 => (HIGH_TOM, 3.0),
        49 | 52 => (CRASH, 0.0),
        55 => (CRASH, 5.0),
        57 => (CRASH, 2.0),
        51 | 53 | 59 => (RIDE, 0.0),
        54 | 70 | 82 => (SHAKER, 0.0),
        56 => (BELL, 0.0),
        _ => match key % 12 {
            0 => (KICK, 0.0),
            1 => (RIM, 0.0),
            2 | 4 => (SNARE, 0.0),
            3 => (CLAP, 0.0),
            5 => (LOW_TOM, 0.0),
            6 | 8 => (HAT, 0.0),
            7 => (MID_TOM, 0.0),
            9 => (HIGH_TOM, 0.0),
            10 => (OPEN_HAT, 0.0),
            _ => (CRASH, 0.0),
        },
    }
}

/// 2 to the power `x`, to 0.001%.
fn exp2(x: f32) -> f32 {
    let x = x.clamp(-120.0, 120.0);
    // To the nearest whole: a step so small that it is all but 1 is then exact.
    let whole = (x + if x < 0.0 { -0.5 } else { 0.5 }) as i32;
    let f = x - whole as f32;
    let part = 1.0
        + f * (0.693_147_2
            + f * (0.240_226_5 + f * (0.055_504_1 + f * (0.009_618_1 + f * 0.001_339_9))));
    part * f32::from_bits(((whole + 127) as u32) << 23)
}

/// The logarithm of `x` to the base 2, for x of 0.00001 to 4, to 0.003.
fn log2(x: f32) -> f32 {
    let bits = x.to_bits();
    let whole = (bits >> 23) as i32 - 127;
    let m = f32::from_bits(bits & 0x007f_ffff | 0x3f80_0000);
    whole as f32 + (-1.7196 + m * (2.4425 + m * (-0.8545 + m * 0.1319)))
}

/// Sine of a phase from 0 to 1, to 0.0001%.
#[inline(always)]
fn wave(phase: f32) -> f32 {
    let t = phase - 0.5;
    let a = t.abs();
    let x = a.min(0.5 - a) * core::f32::consts::TAU;
    let y = x * x;
    let s = x * (1.0 - y * (1.0 / 6.0 - y * (1.0 / 120.0 - y * (1.0 / 5040.0 - y * (1.0 / 362_880.0)))));
    -s.copysign(t)
}

/// What is left after one frame of something that falls by 60 dB in `seconds`.
fn fade(seconds: f32, rate: f32) -> f32 {
    exp2(-9.965_8 / (seconds * rate))
}

/// What a one-pole filter goes of its way in `frames`, when `seconds` take
/// it 63% of it.
fn part(frames: f32, seconds: f32, rate: f32) -> f32 {
    1.0 - exp2(-1.442_695 * frames / (seconds * rate))
}

pub fn process(state: &mut State, p: &Ports) {
    let rate = p.sample_rate;
    let events = p.events(IN_NOTES);
    if !state.ready {
        state.ready = true;
        state.seed = 0x9e37_79b9;
        state.quiet = u32::MAX;
        for (i, phase) in state.metal.iter_mut().flatten().enumerate() {
            *phase = (i as f32 * 0.618_034) % 1.0;
        }
    }
    let [left, right] = [0, 1].map(|c| p.output_channel(OUT_AUDIO, c));
    if events.is_empty() && state.quiet > 512 {
        // Nothing sounds: the squares run on, so that no two hits are quite
        // the same, and the knobs may jump.
        for (phases, hz) in state.metal.iter_mut().zip(&METAL) {
            for (phase, hz) in phases.iter_mut().zip(hz) {
                *phase = (*phase + hz * p.seconds()) % 1.0;
            }
        }
        state.tune = p.value(IN_TUNE);
        state.drive = p.value(IN_DRIVE);
        state.level = p.value(IN_LEVEL);
        left.fill(0.0);
        right.fill(0.0);
        return;
    }
    let mut next = 0;
    let mut from = 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                if note.on && note.velocity > 0.0 {
                    hit(state, p, note);
                }
            }
            next += 1;
        }
        let mut to = (from + CHUNK).min(p.frames);
        if next < events.len() {
            to = to.min(events[next].frame as usize);
        }
        chunk(state, p, &mut left[from..to], &mut right[from..to]);
        from = to;
    }
}

/// A drum is hit.
fn hit(state: &mut State, p: &Ports, note: Note) {
    let (drum, higher) = drum_of(note.key);
    for voice in state.voices.iter_mut().filter(|v| v.on) {
        // The same drum starts again, and the foot closes the hat that rings.
        if voice.drum as usize == drum || (drum == HAT && voice.drum as usize == OPEN_HAT) {
            voice.going = true;
        }
    }
    let mut at = 0;
    for (i, voice) in state.voices.iter().enumerate() {
        if !voice.on {
            at = i;
            break;
        }
        if voice.left * voice.hit < state.voices[at].left * state.voices[at].hit {
            at = i;
        }
    }
    // An accent: louder, and with more of an edge.
    let hard = (0.787 + (note.velocity - 0.787) * p.value(IN_TOUCH)).clamp(0.02, 1.0);
    state.seed = state.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    state.voices[at] = Voice {
        on: true,
        going: false,
        kit: (p.value(IN_KIT) >= 0.5) as u8,
        drum: drum as u8,
        hit: exp2(1.35 * log2(hard)),
        edge: 0.45 + 0.7 * hard,
        ratio: exp2(higher / 12.0),
        left: 1.0,
        heard: 0.0,
        click: 1.0,
        click_low: 0.0,
        phase: [0.0; 3],
        ring: [1.0; 3],
        fall: [[1.0; 2]; 3],
        stay: [1.0; 3],
        strike: [1.0; 3],
        held: [[0.0; 4]; 3],
        seed: state.seed,
    };
}

/// What the noise and the squares are for a few frames.
struct Sources {
    metal: [f32; CHUNK],
    bell: [f32; CHUNK],
    clash: [f32; CHUNK],
}

/// Knobs and what follows from them, for a few frames.
struct Knobs {
    rate: f32,
    tune: f32,
    decay: f32,
    snap: f32,
}

fn chunk(state: &mut State, p: &Ports, left: &mut [f32], right: &mut [f32]) {
    let rate = p.sample_rate;
    let n = left.len();
    let slow = part(n as f32, 0.015, rate);
    state.tune += (p.value(IN_TUNE) - state.tune) * slow;
    let knobs = Knobs { rate, tune: exp2(state.tune / 12.0), decay: p.value(IN_DECAY), snap: p.value(IN_SNAP) };

    let mut sources = Sources { metal: [0.0; CHUNK], bell: [0.0; CHUNK], clash: [0.0; CHUNK] };
    for kit in 0..2 {
        let wanted = |of: Source| {
            state.voices.iter().any(|v| {
                v.on && v.kit as usize == kit && KITS[kit][v.drum as usize].bands.iter().any(|b| b.of == of)
            })
        };
        // The bell of both kits is the first kit's two highest squares.
        let bell = kit == 0 && state.voices.iter().any(|v| v.on && v.drum as usize == BELL);
        let any = bell || wanted(Source::Metal) || wanted(Source::Clash);
        squares(&mut state.metal[kit], &METAL[kit], knobs.tune / rate, any, kit == 1, &mut sources, n);
    }

    let mut mix = [[0.0f32; CHUNK]; 2];
    let mut playing = false;
    for voice in state.voices.iter_mut().filter(|v| v.on) {
        play(voice, &knobs, &sources, &mut mix, n);
        playing = true;
    }

    let was = state.drive;
    state.drive += (p.value(IN_DRIVE) - state.drive) * slow;
    let drive = (was, state.drive);
    let was = state.level;
    state.level += (p.value(IN_LEVEL) - state.level) * slow;
    for (side, out) in [left, right].into_iter().enumerate() {
        press(&mut state.up[side], &mut state.down[side], drive, &mut mix[side][..n]);
        let step = (state.level - was) / n as f32;
        let mut level = was;
        for (out, x) in out.iter_mut().zip(&mix[side]) {
            level += step;
            *out = x * level;
        }
    }
    state.quiet = if playing { 0 } else { state.quiet.saturating_add(n as u32) };
    if state.quiet > 512 {
        state.up = [[[0.0; 2]; 6]; 2];
        state.down = [[[0.0; 2]; 6]; 2];
    }
}

/// Six squares, their edges rounded so that they do not fold back; with
/// `clash` every two of them against each other, which makes far more tones.
#[inline(never)]
fn squares(phases: &mut [f32; 6], hz: &[f32; 6], step: f32, any: bool, clash: bool, to: &mut Sources, n: usize) {
    let mut all = [[0.0f32; CHUNK]; 6];
    for ((phase, hz), out) in phases.iter_mut().zip(hz).zip(all.iter_mut()) {
        let step = (hz * step).min(0.25);
        if !any {
            *phase = (*phase + step * n as f32) % 1.0;
            continue;
        }
        let mut t = *phase;
        for out in out[..n].iter_mut() {
            t += step;
            t -= (t as i32) as f32;
            let half = if t < 0.5 { t + 0.5 } else { t - 0.5 };
            *out = (if t < 0.5 { 1.0 } else { -1.0 }) + edge(t, step) - edge(half, step);
        }
        *phase = t;
    }
    if !any {
        return;
    }
    let [a, b, c, d, e, f] = &all;
    for i in 0..n {
        if clash {
            to.clash[i] = (a[i] * f[i] + b[i] * e[i] + c[i] * d[i]) * 0.28 + (d[i] + e[i] + f[i]) * 0.12;
        } else {
            to.metal[i] = (a[i] + b[i] + c[i] + d[i] + e[i] + f[i]) * (1.0 / 6.0);
            to.bell[i] = (e[i] + f[i]) * 0.5;
        }
    }
}

/// What rounds the edge a square has at a phase of 0.
#[inline(always)]
fn edge(t: f32, step: f32) -> f32 {
    if t < step {
        let x = t / step - 1.0;
        -x * x
    } else if t > 1.0 - step {
        let x = (t - 1.0) / step + 1.0;
        x * x
    } else {
        0.0
    }
}

/// Add a few frames of one hit to `mix`.
fn play(voice: &mut Voice, knobs: &Knobs, sources: &Sources, mix: &mut [[f32; CHUNK]; 2], n: usize) {
    let drum = &KITS[voice.kit as usize][voice.drum as usize];
    let rate = knobs.rate;
    let pitch = knobs.tune * voice.ratio;
    let mut sound = [0.0f32; CHUNK];
    // How loud what is left of it still is.
    let mut most = 0.0f32;

    for (k, tone) in drum.tones.iter().enumerate() {
        if tone.loud > 0.0 && voice.ring[k] > SILENCE {
            ring(voice, k, tone, (tone.hz * pitch / rate).min(0.45), knobs, &mut sound[..n]);
            most = most.max(voice.ring[k] * tone.loud);
        }
    }
    if drum.click.0 > 0.0 && voice.click > SILENCE {
        let soft = part(1.0, 1.0 / (core::f32::consts::TAU * drum.click.1), rate);
        let less = fade(0.003, rate);
        let loud = drum.click.0 * 2.0 * knobs.snap * voice.edge;
        for x in sound[..n].iter_mut() {
            voice.click_low += (voice.click - voice.click_low) * soft;
            voice.click *= less;
            *x += voice.click_low * loud;
        }
        most = most.max(voice.click);
    }
    if drum.push > 0.0 {
        let push = 1.0 + drum.push;
        let back = 1.0 / bent(push);
        for x in sound[..n].iter_mut() {
            *x = bent(*x * push) * back;
        }
    }
    for (k, band) in drum.bands.iter().enumerate() {
        if band.loud > 0.0 && voice.stay[k].max(voice.strike[k]) > SILENCE {
            brush(voice, k, band, drum, pitch, knobs, sources, &mut sound[..n]);
            let left = voice.stay[k] * (1.0 - band.strike.0) + voice.strike[k] * band.strike.0;
            most = most.max(left * band.loud);
        }
    }

    let less = if voice.going { fade(GIVES_WAY, rate) } else { 1.0 };
    let loud = drum.level * voice.hit;
    // Two sides of equal power, the middle at full on both.
    let sides = [loud * (1.0 - drum.side).min(1.0), loud * (1.0 + drum.side).min(1.0)];
    let mut left = voice.left;
    let [l, r] = mix;
    for ((x, l), r) in sound[..n].iter().zip(l.iter_mut()).zip(r.iter_mut()) {
        left *= less;
        *l += x * sides[0] * left;
        *r += x * sides[1] * left;
    }
    voice.left = left;
    voice.heard += n as f32 / rate;
    let waits = drum.hands > 0.0 && voice.heard < (drum.hands + 1.0) * HANDS;
    voice.on = left > SILENCE && (most * loud > SILENCE || waits);
}

/// One oscillator of a hit.
#[inline(never)]
fn ring(voice: &mut Voice, k: usize, tone: &Tone, step: f32, knobs: &Knobs, sound: &mut [f32]) {
    let rate = knobs.rate;
    let less = fade(tone.seconds * knobs.decay, rate);
    // The seconds of a fall are to a third, 60 dB take seven of them.
    let falls = [fade(tone.fast.1 * 6.9, rate), fade(tone.slow.1 * 6.9, rate)];
    let (mut phase, mut ring) = (voice.phase[k], voice.ring[k]);
    let [mut fast, mut slow] = voice.fall[k];
    for x in sound.iter_mut() {
        phase += (step * (1.0 + tone.fast.0 * fast + tone.slow.0 * slow)).min(0.49);
        phase -= (phase as i32) as f32;
        *x += wave(phase) * ring * tone.loud;
        ring *= less;
        fast *= falls[0];
        slow *= falls[1];
    }
    voice.phase[k] = phase;
    voice.ring[k] = ring;
    voice.fall[k] = [flush(fast), flush(slow)];
}

/// One band of noise or metal of a hit.
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn brush(
    voice: &mut Voice,
    k: usize,
    band: &Band,
    drum: &Drum,
    pitch: f32,
    knobs: &Knobs,
    sources: &Sources,
    sound: &mut [f32],
) {
    let rate = knobs.rate;
    let n = sound.len();
    let mut rough = [0.0f32; CHUNK];
    match band.of {
        Source::Noise => {
            let mut seed = voice.seed;
            for x in rough[..n].iter_mut() {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                *x = seed as i32 as f32 * (1.0 / 2_147_483_648.0);
            }
            voice.seed = seed;
        }
        Source::Metal => rough = sources.metal,
        Source::Bell => rough = sources.bell,
        Source::Clash => rough = sources.clash,
    }
    let turn = |hz: f32| {
        let t = (hz * pitch / rate).min(0.45) * 0.5;
        wave(t) / wave(t + 0.25)
    };
    // A band, then all of it that is high enough.
    let (g, h) = (turn(band.hz), turn(band.above));
    let (scale, scale_high) = (1.0 / (1.0 + g * (g + band.width)), 1.0 / (1.0 + h * (h + 1.414)));
    let less = fade(band.seconds * knobs.decay, rate);
    let less_strike = fade(band.strike.1, rate);
    let (some, rest) = (band.strike.0, 1.0 - band.strike.0);
    let loud = band.loud
        * if band.of == Source::Noise {
            // At a higher rate the same noise is spread over more of what is not heard.
            (0.4 + 1.2 * knobs.snap) * voice.edge * root(rate / 48_000.0)
        } else {
            1.0
        };
    // The squares were on their way before the hit; the filters were not, and
    // need a moment that is not to be heard.
    let rise = drum.rise.max(if band.of == Source::Noise { 0.0 } else { 0.000_5 });
    let last = drum.hands * HANDS;
    let hand_less = fade(HAND * 6.9, rate);
    let since = voice.heard - ((voice.heard / HANDS) as i32) as f32 * HANDS;
    let mut hand = if drum.hands > 0.0 { exp2(-1.442_695 * since / HAND) } else { 0.0 };
    let [mut a, mut b, mut c, mut d] = voice.held[k];
    let (mut stay, mut strike) = (voice.stay[k], voice.strike[k]);
    for (i, (x, rough)) in sound.iter_mut().zip(&rough).enumerate() {
        let time = voice.heard + i as f32 / rate;
        let to = time + 1.0 / rate;
        let mut open = stay * rest + strike * some;
        if time < last {
            // A hand that claps; each is there at once and soon gone.
            open = hand * 0.9;
            let was = (time * rate) as u32;
            hand = if (to / HANDS) as i32 != (time / HANDS) as i32 && was > 0 { 1.0 } else { hand * hand_less };
        } else {
            stay *= less;
            strike *= less_strike;
        }
        if time < rise {
            open *= to / rise;
        }
        let top = (rough - (g + band.width) * a - b) * scale;
        let mid = g * top + a;
        a = g * top + mid;
        let bottom = g * mid + b;
        b = g * mid + bottom;
        let through = mid * band.width;
        let top = (through - (h + 1.414) * c - d) * scale_high;
        let mid = h * top + c;
        c = h * top + mid;
        let bottom = h * mid + d;
        d = h * mid + bottom;
        *x += top * open * loud;
    }
    voice.held[k] = [flush(a), flush(b), flush(c), flush(d)];
    voice.stay[k] = stay;
    voice.strike[k] = flush(strike);
}

/// A curve that holds what is loud: 1 at most.
#[inline(always)]
fn bent(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    x * (27.0 + x * x) / (27.0 + 9.0 * x * x)
}

/// The drive, on all drums together and at twice the rate.
#[inline(never)]
fn press(up: &mut [[f32; 2]; 6], down: &mut [[f32; 2]; 6], drive: (f32, f32), sound: &mut [f32]) {
    let set = |drive: f32| {
        let push = 1.0 + 6.0 * drive * drive;
        (push, 0.6 * (1.0 - 0.2 * drive) / bent(0.6 * push))
    };
    let (mut push, mut back) = set(drive.0);
    let (push_to, back_to) = set(drive.1);
    let n = sound.len() as f32;
    let steps = ((push_to - push) / n, (back_to - back) / n);
    let (mut ups, mut downs) = (*up, *down);
    for x in sound.iter_mut() {
        push += steps.0;
        back += steps.1;
        let mut two = [*x * push; 2];
        halves(&mut ups, &mut two);
        two = [bent(two[1]), bent(two[0])];
        halves(&mut downs, &mut two);
        *x = 0.5 * (two[0] + two[1]) * back;
    }
    for held in ups.iter_mut().chain(downs.iter_mut()).flatten() {
        *held = flush(*held);
    }
    (*up, *down) = (ups, downs);
}

/// The two halves of the half-band filter, side by side.
#[inline(always)]
fn halves(held: &mut [[f32; 2]; 6], x: &mut [f32; 2]) {
    for i in 0..6 {
        let side = i & 1;
        let out = HALF[i] * (x[side] - held[i][1]) + held[i][0];
        held[i] = [x[side], out];
        x[side] = out;
    }
}

/// Zero for a number so small that the processor would slow down on it, and
/// for one that is none.
fn flush(x: f32) -> f32 {
    if abs(x) > 1.0e-15 && abs(x) < 1.0e6 {
        x
    } else {
        0.0
    }
}
