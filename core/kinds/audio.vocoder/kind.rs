/// How many bands the voice and the synth are cut into, from the lowest to the
/// highest, evenly for the ear: from 110 Hz on, as MIDI keys. With 18 wider ones a
/// speech recogniser gets 69 of 100 words right out of a chord, with these 97.
const BANDS: usize = 24;
const LOWEST: f32 = 45.0;
const APART: f32 = 3.2;
/// How narrow one of the two filters of a band is, so that the bands meet.
const Q: f32 = 3.9;
/// Below this the synth is not made louder any more: what is silent stays so.
const FLOOR: f32 = 0.004;
/// Above this the voice itself is let through: an s or a t has no pitch.
const HISS: f32 = 5000.0;

pub struct State {
    voice: [Band; BANDS],
    synth: [Band; BANDS],
    hiss: Filter,
    /// How loud the synth is as a whole.
    plays: f32,
}

/// Two filters one after the other, and how loud what they let through is.
struct Band {
    filters: [Filter; 2],
    loud: f32,
}

struct Filter {
    ic1: f32,
    ic2: f32,
}

/// The factors of a filter at a frequency.
#[derive(Clone, Copy)]
struct Tuned {
    k: f32,
    a1: f32,
    a2: f32,
    a3: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let shift = p.value(IN_SHIFT);
    let bands = |from: f32| {
        core::array::from_fn(|band| tuned(key_hz(from + band as f32 * APART), Q, p.sample_rate))
    };
    let heard: [Tuned; BANDS] = bands(LOWEST);
    let played: [Tuned; BANDS] = bands(LOWEST + shift);
    let hiss = tuned(HISS, 0.707, p.sample_rate);
    let up = smoothing(0.002, p.sample_rate);
    let down = smoothing(p.value(IN_RELEASE), p.sample_rate);
    let even = smoothing(0.02, p.sample_rate);
    let consonants = p.value(IN_CONSONANTS);
    let level = p.value(IN_LEVEL);
    let voices = p.input(IN_VOICE).iter().zip(p.input(IN_SYNTH));
    for (out, (voice, synth)) in p.output(OUT_AUDIO).iter_mut().zip(voices) {
        let (voice, synth) = (sane(*voice), sane(*synth));
        // While the synth is silent an s is too.
        state.plays = flush(state.plays + even * (abs(synth) - state.plays));
        let open = state.plays / (state.plays + FLOOR);
        let mut sum = state.hiss.run(&hiss, voice).1 * consonants * open;
        for band in 0..BANDS {
            let said = &mut state.voice[band];
            let part = abs(said.run(&heard[band], voice));
            let k = if part > said.loud { up } else { down };
            said.loud = flush(said.loud + k * (part - said.loud));
            // The synth is as loud in every band, so that the words are heard whatever plays.
            let plays = &mut state.synth[band];
            let part = plays.run(&played[band], synth);
            plays.loud = flush(plays.loud + even * (abs(part) - plays.loud));
            sum += part / (plays.loud + FLOOR) * said.loud;
        }
        *out = sum * level;
    }
}

impl Band {
    fn run(&mut self, at: &Tuned, x: f32) -> f32 {
        let once = self.filters[0].run(at, x).0;
        self.filters[1].run(at, once).0
    }
}

impl Filter {
    /// What is around the frequency, and what is above it (see `audio.filter`).
    fn run(&mut self, at: &Tuned, x: f32) -> (f32, f32) {
        let v3 = x - self.ic2;
        let v1 = at.a1 * self.ic1 + at.a2 * v3;
        let v2 = self.ic2 + at.a2 * self.ic1 + at.a3 * v3;
        self.ic1 = flush(2.0 * v1 - self.ic1);
        self.ic2 = flush(2.0 * v2 - self.ic2);
        (at.k * v1, x - at.k * v1 - v2)
    }
}

fn tuned(frequency: f32, q: f32, sample_rate: f32) -> Tuned {
    let half = 3.141_592_7 * frequency.min(0.45 * sample_rate) / sample_rate;
    let g = tan(half);
    let k = 1.0 / q;
    let a1 = 1.0 / (1.0 + g * (g + k));
    Tuned {
        k,
        a1,
        a2: g * a1,
        a3: g * g * a1,
    }
}

/// Tangent of `x` radians from 0 to 1.42 (see `audio.filter`).
fn tan(x: f32) -> f32 {
    let x2 = x * x;
    let mut sin = 1.0;
    let mut cos = 1.0;
    for n in (1..7).rev() {
        let n = n as f32;
        sin = 1.0 - x2 / ((2.0 * n) * (2.0 * n + 1.0)) * sin;
        cos = 1.0 - x2 / ((2.0 * n - 1.0) * (2.0 * n)) * cos;
    }
    x * sin / cos
}

/// A sample that no filter is thrown off by.
fn sane(x: f32) -> f32 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(-1.0e6, 1.0e6)
    }
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 { 0.0 } else { x }
}
