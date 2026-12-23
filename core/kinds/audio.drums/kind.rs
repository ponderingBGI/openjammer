// A drum kit drawn from sines, squares and noise, one voice for each drum.
// The keys are those of General MIDI, so a drum pad or a drum clip plays it
// as it is; outside that range each octave is a kit of its own.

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

/// Below this a drum is silent and costs nothing (-80 dB).
const SILENCE: f32 = 1.0e-4;
/// The six squares of a cymbal, in Hz: no two of them in tune.
const METAL: [f32; 6] = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
/// A clap is three hands and the room: when each hand comes, in seconds.
const HANDS: [f32; 3] = [0.0, 0.011, 0.023];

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
    voices: [Voice; DRUMS],
    metal: [f32; 6],
    seed: u32,
}

impl State {
    /// Move the noise and the six squares on by one frame.
    fn run_on(&mut self, tune: f32, step: f32) {
        self.seed ^= self.seed << 13;
        self.seed ^= self.seed >> 17;
        self.seed ^= self.seed << 5;
        for (phase, hz) in self.metal.iter_mut().zip(METAL) {
            *phase += hz * tune * step;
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
    let rate = p.sample_rate;
    let step = 1.0 / rate;
    let longer = p.value(IN_DECAY);
    // 60 is where `key_hz` stands for the pitch as it is drawn.
    let tune = key_hz(60.0 + p.value(IN_TUNE)) / key_hz(60.0);
    let level = p.value(IN_LEVEL);
    let push = 1.0 + 5.0 * p.value(IN_DRIVE);
    // What a full hit comes to with that much drive, so that drive makes it denser and not only louder.
    let full = push / (1.0 + push) * 1.25;
    if state.seed == 0 {
        state.seed = 0x9e37_79b9;
    }
    // Nothing sounds and nothing starts: silence, for next to no work. The
    // noise and the metal run on, so that no two hits are quite the same.
    let events = p.events(IN_NOTES);
    if events.is_empty() && state.voices.iter().all(|v| v.hit == 0.0 && v.low == 0.0 && v.band == 0.0) {
        for _ in 0..p.frames {
            state.run_on(tune, step);
        }
        p.output(OUT_AUDIO).fill(0.0);
        return;
    }
    // Falls to a thousandth (-60 dB) in that many seconds.
    let fade = |seconds: f32| 1.0 - (6.9 / (seconds * rate)).min(1.0);
    let mut fades = [(0.0, 0.0, 0.0, 0.0); DRUMS];
    for (recipe, fades) in RECIPES.iter().zip(fades.iter_mut()) {
        let band = (recipe.band * tune).min(rate / 6.0);
        *fades = (
            fade(recipe.tone_seconds * longer),
            fade(recipe.fall),
            fade(recipe.seconds * longer),
            2.0 * sine(0.5 * band * step),
        );
    }

    let mut next = 0;
    for (frame, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        while next < events.len() && events[next].frame as usize <= frame {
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
                    // The foot closes the hat that rings.
                    if drum == HAT {
                        state.voices[OPEN_HAT].hit = 0.0;
                    }
                }
            }
            next += 1;
        }

        state.run_on(tune, step);
        let noise = state.seed as f32 / 2_147_483_648.0 - 1.0;
        let mut metal = 0.0;
        for phase in state.metal {
            metal += if phase < 0.5 { 1.0 / 6.0 } else { -1.0 / 6.0 };
        }
        // The bell is the two highest squares alone.
        let bell = (if state.metal[4] < 0.5 { 0.5 } else { -0.5 }) + (if state.metal[5] < 0.5 { 0.5 } else { -0.5 });

        let mut sum = 0.0;
        for (drum, voice) in state.voices.iter_mut().enumerate() {
            if voice.hit * voice.tone.max(voice.rest) < SILENCE {
                voice.hit = 0.0;
                voice.low = 0.0;
                voice.band = 0.0;
                continue;
            }
            let recipe = &RECIPES[drum];
            let (tone_fade, fall, rest_fade, turn) = fades[drum];
            let mut sound = 0.0;
            if recipe.tone > 0.0 {
                let hz = (recipe.to + (recipe.from - recipe.to) * voice.fall) * tune;
                sound += sine(voice.phase) * voice.tone * recipe.tone;
                voice.phase += hz * step;
                voice.phase -= (voice.phase as i32) as f32;
                voice.fall *= fall;
                voice.tone *= tone_fade;
            } else {
                voice.tone = 0.0;
            }
            let mut rough = noise * recipe.noise + if drum == BELL { bell } else { metal } * recipe.metal;
            if drum == CLAP {
                // Each hand is a burst of its own; the last one rings on as the room.
                let since = HANDS.iter().rev().find(|at| voice.heard >= **at).map_or(voice.heard, |at| voice.heard - at);
                let ringing = voice.heard >= HANDS[2];
                rough *= if ringing { 1.0 } else { (1.0 - since / 0.009).max(0.0) };
            }
            if drum == SHAKER {
                rough *= (voice.heard / 0.012).min(1.0);
            }
            // A filter that holds on to a band, as wide as the recipe says.
            voice.low += turn * voice.band;
            let high = rough - voice.low - recipe.width * voice.band;
            voice.band += turn * high;
            sound += voice.band * voice.rest;
            voice.rest *= rest_fade;
            voice.heard += step;
            sum += sound * voice.hit;
        }
        let pushed = sum * push;
        *out = pushed / (1.0 + abs(pushed)) / full * level;
    }
}
