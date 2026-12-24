/// Samples a line holds: 85 ms at 192 kHz.
const LENGTH: usize = 1 << 14;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// How far the copy may jump, in seconds: from a little over the lowest note
/// of a bass down to what is too short to be worth it.
const LONGEST: f32 = 0.032;
const SHORTEST: f32 = 0.01;
/// How much of the sound is compared to find where to jump to, in seconds.
const COMPARED: f32 = 0.016;

/// The last sound on each side, where the next sample is written, how far
/// behind it the copy is read, and, while one place gives way to the next, how
/// far behind the old place is, how much of the way is done and how alike the
/// two are. Then how fast the copy is read, the filters before the line, and
/// how much of the copy is heard.
pub struct State {
    lines: [[f32; LENGTH]; 2],
    write: u32,
    away: f32,
    old: f32,
    fade: f32,
    alike: f32,
    speed: f32,
    mix: f32,
    filters: [[[f32; 2]; 2]; 2],
    started: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    // One octave is twice as fast.
    let speed_to = key_hz(69.0 + p.value(IN_SHIFT) + 0.01 * p.value(IN_FINE)) / 440.0;
    let mix_to = p.value(IN_MIX);
    let rate = p.sample_rate;
    if state.started == 0 {
        (state.speed, state.mix, state.fade, state.started) = (speed_to, mix_to, 1.0, 1);
        state.away = 4.0;
    }
    let glide = smoothing(0.02, rate);
    let channels = p.channels(IN_AUDIO).min(2);
    let (longest, shortest) = (LONGEST * rate, SHORTEST * rate);

    // What is read faster than it was written comes out higher, and what would
    // come out above the highest tone there is must not go in.
    let g = tan(3.141_592_7 * 0.45 / state.speed.max(1.0));
    let filtered = ((state.speed - 1.0) * 20.0).clamp(0.0, 1.0);

    for i in 0..p.frames {
        state.speed += glide * (speed_to - state.speed);
        if abs(speed_to - state.speed) < 1.0e-5 {
            state.speed = speed_to;
        }
        state.mix += glide * (mix_to - state.mix);
        let slip = 1.0 - state.speed;
        // One place gives way to the next in 7 ms, sooner when the next jump is near.
        let length = (0.007 * rate).min(0.7 * shortest / abs(slip).max(0.01));
        // The nearest the copy comes: it must not run into what is not there yet.
        let near = 4.0 + length * (-slip).max(0.0);
        let far = near + if slip == 0.0 { shortest } else { longest };

        for channel in 0..channels {
            let x = p.input_channel(IN_AUDIO, channel)[i];
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            let low = lowpass(&mut state.filters[channel], g, x);
            state.lines[channel][state.write as usize] = x + filtered * (low - x);
        }
        state.write = (state.write + 1) % LENGTH as u32;
        state.away += slip;
        state.old += slip;

        if state.fade >= 1.0 && (state.away < near && slip < 0.0 || state.away > far) {
            let back = state.away < near;
            let (jump, alike) = place(state, channels, back, shortest, longest.min(if back { longest } else { state.away - 4.0 }), rate);
            state.old = state.away;
            state.away += if back { jump } else { -jump };
            (state.fade, state.alike) = (0.0, alike);
        }

        let (mut new, mut old) = (1.0, 0.0);
        if state.fade < 1.0 {
            state.fade += 1.0 / length;
            let t = state.fade.min(1.0);
            // As loud on the way as before and after, however alike the two are.
            let t = t * t * (3.0 - 2.0 * t);
            let loud = 1.0 / root(t * t + (1.0 - t) * (1.0 - t) + 2.0 * t * (1.0 - t) * state.alike);
            (new, old) = (t * loud, (1.0 - t) * loud);
        }
        let dry = 1.0 - state.mix;
        let level = 1.0 / root(dry * dry + state.mix * state.mix);
        for channel in 0..channels {
            let line = &state.lines[channel];
            let mut copy = new * read(line, state.write, state.away);
            if old > 0.0 {
                copy += old * read(line, state.write, state.old.max(3.0));
            }
            let x = p.input_channel(IN_AUDIO, channel)[i];
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            p.output_channel(OUT_AUDIO, channel)[i] = level * (dry * x + state.mix * copy);
        }
    }
}

/// How far to jump, and how alike the sound is there (0 to 1): where the
/// waves before the two places fit each other best, so that a note goes on
/// through the jump.
fn place(state: &State, channels: usize, back: bool, least: f32, most: f32, rate: f32) -> (f32, f32) {
    let from = (state.write as usize + 2 * LENGTH) - state.away as usize;
    let count = (COMPARED * rate) as usize;
    let last = channels - 1;
    let at = |n: usize| state.lines[0][n % LENGTH] + state.lines[last][n % LENGTH];

    // A rough look all the way, at every `rough`th sample, laid in a row: the
    // one that is read now, and all that the other may be.
    let rough = ((rate / 12_000.0) as usize).max(1);
    let (first, end) = ((least as usize / rough).max(1), most as usize / rough);
    let long = (count / rough).min(ROW / 3);
    let end = end.min(ROW - long).max(first);
    let place = |jump: usize| if back { from - jump * rough } else { from + jump * rough };
    let mut now = [0.0; ROW / 3];
    for (n, now) in now[..long].iter_mut().enumerate() {
        *now = at(from - (long - n) * rough);
    }
    let mut row = [0.0; ROW];
    let start = place(if back { end } else { first }) - long * rough;
    for (n, held) in row[..end - first + long].iter_mut().enumerate() {
        *held = at(start + n * rough);
    }
    // Of two that fit as well the longer jump is taken: the next one is
    // further off then.
    let (mut best, mut score) = (end, -2.0);
    for jump in first..=end {
        let other = &row[if back { end - jump } else { jump - first }..];
        let s = fit(now[..long].iter().zip(other).step_by(2).map(|(a, b)| (*a, *b))) + 0.05 * jump as f32 / end as f32;
        if s > score {
            (best, score) = (jump, s);
        }
    }

    // Then a close one around the best.
    let middle = best * rough;
    let (mut best, mut alike) = (middle, -2.0);
    for jump in middle - rough + 1..middle + rough {
        let other = if back { from - jump } else { from + jump };
        let s = fit((1..count).step_by(2).map(|n| (at(from - n), at(other - n))));
        if s > alike {
            (best, alike) = (jump, s);
        }
    }
    (best as f32, alike.clamp(0.0, 1.0))
}

/// Room for the longest jump and what is compared, at every rate.
const ROW: usize = 1_536;

/// How alike two stretches of sound are: 1 is the same wave, however loud.
fn fit(pairs: impl Iterator<Item = (f32, f32)>) -> f32 {
    let (mut both, mut one, mut two) = (0.0, 1.0e-12, 1.0e-12);
    for (a, b) in pairs {
        both += a * b;
        one += a * a;
        two += b * b;
    }
    both / root(one) / root(two)
}

/// What the line held `away` samples ago, on a curve through the four
/// samples around it.
fn read(line: &[f32; LENGTH], write: u32, away: f32) -> f32 {
    let whole = away as usize;
    let t = 1.0 - (away - whole as f32);
    let back = write as usize + LENGTH - whole - 1;
    let at = |n: usize| line[(back + n) % LENGTH];
    let (a, b, c, d) = (at(LENGTH - 1), at(0), at(1), at(2));
    b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)))
}

/// Two filters after each other, together a Butterworth of the fourth order.
fn lowpass(filters: &mut [[f32; 2]; 2], g: f32, x: f32) -> f32 {
    let mut x = x;
    for (held, k) in filters.iter_mut().zip([1.847_759, 0.765_366_9]) {
        let a1 = 1.0 / (1.0 + g * (g + k));
        let v3 = x - held[1];
        let v1 = a1 * held[0] + g * a1 * v3;
        let v2 = held[1] + g * v1;
        held[0] = flush(2.0 * v1 - held[0]);
        held[1] = flush(2.0 * v2 - held[1]);
        x = v2;
    }
    x
}

/// Tangent of `x` radians from 0 to 1.42.
fn tan(x: f32) -> f32 {
    let x2 = x * x;
    // Taylor series of sine to x^13 and cosine to x^12.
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
