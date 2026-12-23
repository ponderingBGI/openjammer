/// Below this the sound is low, in hertz.
const LOW: f32 = 250.0;
/// Above this it is high.
const HIGH: f32 = 2500.0;
/// The damping of a Butterworth filter: two in a row make a Linkwitz-Riley
/// filter, whose low and high halves add up to a flat sound.
const K: f32 = core::f32::consts::SQRT_2;
/// How long a level takes from silence to as it was, in seconds: the pace of
/// `audio.out`'s fader.
const GLIDE: f32 = 0.01;
/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// The two integrators of a state-variable filter with trapezoid steps, as in
/// `audio.filter`.
#[derive(Clone, Copy)]
struct Filter {
    ic1: f32,
    ic2: f32,
}

/// One side of the sound: what splits it twice, and what turns the low band
/// as the second split turns the rest.
#[derive(Clone, Copy)]
struct Side {
    split: Filter,
    low: Filter,
    rest: Filter,
    turn: Filter,
    again: Filter,
    mid: Filter,
    high: Filter,
}

pub struct State {
    sides: [Side; 2],
    /// The level each band is given now, on its way to where its knob is.
    levels: [f32; 3],
    started: u32,
}

/// What a filter at one frequency multiplies by.
#[derive(Clone, Copy)]
struct Cut {
    a1: f32,
    a2: f32,
    a3: f32,
}

fn cut(hertz: f32, rate: f32) -> Cut {
    let g = tan(core::f32::consts::PI * hertz.min(0.45 * rate) / rate);
    let a1 = 1.0 / (1.0 + g * (g + K));
    Cut {
        a1,
        a2: g * a1,
        a3: g * g * a1,
    }
}

impl Filter {
    /// What is under the cut, at it and over it.
    fn step(&mut self, cut: Cut, x: f32) -> [f32; 3] {
        let v3 = x - self.ic2;
        let v1 = cut.a1 * self.ic1 + cut.a2 * v3;
        let v2 = self.ic2 + cut.a2 * self.ic1 + cut.a3 * v3;
        self.ic1 = flush(2.0 * v1 - self.ic1);
        self.ic2 = flush(2.0 * v2 - self.ic2);
        [v2, v1, x - K * v1 - v2]
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let to = [p.value(IN_LOW), p.value(IN_MID), p.value(IN_HIGH)];
    if state.started == 0 {
        (state.levels, state.started) = (to, 1);
    }
    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let (under, over) = (cut(LOW, p.sample_rate), cut(HIGH, p.sample_rate));
    let from = state.levels;
    for channel in 0..p.channels(IN_AUDIO).min(2) {
        state.levels = from;
        let side = &mut state.sides[channel];
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            for (level, to) in state.levels.iter_mut().zip(to) {
                *level += (to - *level).clamp(-pace, pace);
            }
            let [below, _, above] = side.split.step(under, x);
            let [low, _, _] = side.low.step(under, below);
            let [_, _, rest] = side.rest.step(under, above);
            // The second split turns the rest in time by a little at every
            // pitch; the low band is turned as much, or the two would not
            // add up where they meet.
            let [_, band, _] = side.turn.step(over, low);
            let low = low - 2.0 * K * band;
            let [below, _, above] = side.again.step(over, rest);
            let [mid, _, _] = side.mid.step(over, below);
            let [_, _, high] = side.high.step(over, above);
            *out = low * state.levels[0] + mid * state.levels[1] + high * state.levels[2];
        }
    }
}

/// Tangent of `x` radians from 0 to 1.42, to about one part in a million, as
/// in `audio.filter`.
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

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
