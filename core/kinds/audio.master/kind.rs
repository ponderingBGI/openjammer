/// How far the sound comes out behind what goes in, in frames: `latency` in
/// `kind.oj`. The limiter sees a peak this long before it is heard.
const BEHIND: usize = 64;
/// How many samples ahead of the one it looks at the peak between two is read.
const AHEAD: usize = 12;
/// Over how many frames the limiter goes down for a peak.
const REACH: usize = BEHIND - AHEAD + 1;
/// Room for what is behind, a power of two.
const RING: usize = 128;

/// What lies half way between two samples, from the twelve on each side of it,
/// the nearest first: a windowed sinc, long enough for a cymbal.
const BETWEEN: [f32; AHEAD] = [
    0.6387, -0.2093, 0.1214, -0.0823, 0.0597, -0.0446, 0.0337, -0.0255, 0.0191, -0.014, 0.01, -0.0068,
];

/// The loudest sample taken; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;
/// Decibels in a doubling.
const DOUBLE: f32 = 6.020_6;
/// How long the way from one sound to the other takes, in seconds.
const OVER: f32 = 0.01;
/// After so long without a sound beside, in seconds, the song is heard again.
const GONE: f32 = 0.5;

/// The steps of a tally: from -70 LUFS up, four to a decibel.
const STEPS: usize = 320;
/// What counts as silence, in LUFS.
const SILENCE: f32 = -70.0;
/// Tenths of a second after which a tally begins to forget: half a minute.
const REMEMBERED: f32 = 300.0;

pub struct State {
    /// The sample rate the filters are made for, 0 before the first block.
    rate: f32,
    filters: [Filter; 2],
    /// The song as it came in, turned up, and the one beside it.
    song: [[f32; RING]; 2],
    other: [[f32; RING]; 2],
    /// How far down each sample asks to go, before and after the way back up.
    asked: [f32; RING],
    held: [f32; RING],
    /// Where the next sample goes in the rings.
    at: usize,
    /// The peak between the last two samples looked at.
    between: f32,
    /// How many of the last samples asked for anything.
    pressed: usize,
    /// The loudest sample before the limiter, in the twentieth of a second that runs and in the one before it, and how long that has run.
    top: [f32; 2],
    ran: f32,
    /// How much was taken lately, from 0 to 1: a sound held down for long comes back slowly.
    lately: f32,
    /// The gain, as it glides, in times.
    gain: f32,
    tallies: [Tally; 2],
    /// The loudest sample of the other so far: it is made no louder than fits.
    tallest: f32,
    /// How many frames the one beside the song has been silent.
    still: f32,
    /// Which of the two is heard: 0 the song, 1 the one beside it.
    over: f32,
    /// How many times louder the other is made, and whether that is known.
    even: f32,
    known: bool,
}

/// Two poles and two zeros, the first of them 1 in the recursion.
#[derive(Clone, Copy)]
struct Filter {
    b: [f64; 3],
    a: [f64; 2],
}

/// How loud a sound is, as ITU-R BS.1770 measures it.
struct Tally {
    /// What the two filters remember, for each side.
    past: [[[f64; 2]; 2]; 2],
    power: f64,
    frames: u32,
    /// The last tenths of a second.
    tenths: [f32; 4],
    /// How loud it is now: the last 0.4 seconds.
    now: f32,
    /// How many times it was about so loud, and the sum of how loud.
    count: [f32; STEPS],
    sum: [f32; STEPS],
    total: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    if state.rate != p.sample_rate {
        state.rate = p.sample_rate;
        state.filters = weighting(p.sample_rate as f64);
    }
    let (turned, ceiling) = (times(p.value(IN_GAIN)), times(p.value(IN_CEILING)));
    if state.gain == 0.0 {
        // The first block: nothing is held down, and the gain is where it is set.
        state.gain = turned;
        (state.asked, state.held) = ([1.0; RING], [1.0; RING]);
        state.even = 1.0;
        state.still = f32::MAX;
    }
    let comparing = p.value(IN_COMPARE) >= 0.5;
    let sides = p.channels(IN_AUDIO).min(2);
    let others = p.channels(IN_AGAINST).min(2);
    let glide = smoothing(0.01, p.sample_rate);
    let memory = smoothing(0.5, p.sample_rate);
    // A single hit is let go at once, a chorus slowly, so that neither pumps.
    let back = smoothing(0.05 + 0.35 * (state.lately * 3.0).min(1.0), p.sample_rate);
    let pace = 1.0 / (OVER * p.sample_rate).max(1.0);
    let tenth = (p.sample_rate * 0.1) as u32;
    // Added up again for each block, so that nothing is left over.
    let mut lasting: f64 = (1..REACH).map(|k| state.held[back_by(state.at, k)] as f64).sum();
    let mut most = 1.0f32;

    for n in 0..p.frames {
        let at = state.at;
        state.gain += glide * (turned - state.gain);
        if abs(turned - state.gain) < 1.0e-5 * turned {
            state.gain = turned;
        }
        for side in 0..sides {
            state.song[side][at] = clean(p.input_channel(IN_AUDIO, side)[n]) * state.gain;
        }
        for side in 0..others {
            state.other[side][at] = clean(p.input_channel(IN_AGAINST, side)[n]);
            state.tallest = state.tallest.max(abs(state.other[side][at]));
        }
        if state.even > 1.0 && state.even * state.tallest > 1.0 {
            state.even = (1.0 / state.tallest).max(1.0);
        }
        let sounds = state.other[..others].iter().any(|line| line[at] != 0.0);
        state.still = if sounds { 0.0 } else { state.still + 1.0 };

        // The largest of the sample looked at and what lies on both sides of it.
        let looked = back_by(at, AHEAD);
        let (mut peak, mut between) = (state.between, 0.0f32);
        for line in &state.song[..sides] {
            peak = peak.max(abs(line[looked]));
            let middle: f32 = (BETWEEN.iter().enumerate())
                .map(|(k, part)| part * (line[back_by(looked, k)] + line[(looked + 1 + k) % RING]))
                .sum();
            between = between.max(abs(middle));
        }
        peak = peak.max(between);
        state.between = between;
        state.top[0] = state.top[0].max(peak);

        // The lowest any sample of the reach asks for, then slowly up again,
        // and over the reach a straight way down: there when the peak is.
        let asks = if peak > ceiling { ceiling / peak } else { 1.0 };
        state.asked[at] = asks;
        state.pressed = if asks < 1.0 { REACH } else { state.pressed.saturating_sub(1) };
        let mut low = 1.0f32;
        if state.pressed > 0 {
            for k in 0..REACH {
                low = low.min(state.asked[back_by(at, k)]);
            }
        }
        let before = state.held[back_by(at, 1)];
        let held = if low < before { low } else { before + back * (low - before) };
        let held = if low == 1.0 && held > 0.99999 { 1.0 } else { held };
        state.held[at] = held;
        lasting += held as f64;
        let down = (lasting / REACH as f64) as f32;
        lasting -= state.held[back_by(at, REACH - 1)] as f64;
        most = most.min(down);
        state.lately += memory * (1.0 - down - state.lately);

        let heard = back_by(at, BEHIND);
        let mut song = [0.0f32; 2];
        for side in 0..sides {
            song[side] = (state.song[side][heard] * down).clamp(-ceiling, ceiling);
        }
        let other = [state.other[0][heard], state.other[others.max(1) - 1][heard]];
        state.tallies[0].take(&state.filters, &song[..sides]);
        state.tallies[1].take(&state.filters, &other[..others]);

        // The one beside it is made as loud as the song was, and stays so while it is heard.
        if state.tallies[0].frames >= tenth {
            let [song, other] = &mut state.tallies;
            song.end();
            other.end();
            if !comparing || !state.known {
                if let (Some(song), Some(other)) = (song.loudness(), other.loudness()) {
                    state.known = true;
                    state.even = root(song / other).clamp(0.05, 4.0);
                }
            }
        }
        // Past the end of the one beside, or with none, the song is not taken away.
        let to = if comparing && state.still < GONE * p.sample_rate { 1.0 } else { 0.0 };
        state.over += (to - state.over).clamp(-pace, pace);
        for side in 0..sides {
            let other = if sides == 1 { 0.5 * (other[0] + other[1]) } else { other[side] };
            let out = if state.over == 0.0 { song[side] } else { song[side] * (1.0 - state.over) + other * state.even * state.over };
            p.output_channel(OUT_AUDIO, side)[n] = out;
        }
        state.at = (at + 1) % RING;
    }
    p.set(OUT_LOUDNESS, units(state.tallies[0].now));
    p.set(OUT_DOWN, if most < 1.0 { 0.0 - decibels(most) } else { 0.0 });
    p.set(OUT_PEAK, decibels(state.top[0].max(state.top[1]).max(1.0e-6)));
    state.ran += p.frames as f32;
    if state.ran >= p.sample_rate * 0.05 {
        (state.top, state.ran) = ([0.0, state.top[0]], 0.0);
    }
}

/// The place `k` samples before `at` in a ring.
fn back_by(at: usize, k: usize) -> usize {
    (at + RING - k) % RING
}

impl Tally {
    fn take(&mut self, filters: &[Filter; 2], sound: &[f32]) {
        for (past, sample) in self.past.iter_mut().zip(sound) {
            let mut x = *sample as f64;
            for (past, filter) in past.iter_mut().zip(filters) {
                let y = filter.b[0] * x + past[0];
                past[0] = still(filter.b[1] * x - filter.a[0] * y + past[1]);
                past[1] = still(filter.b[2] * x - filter.a[1] * y);
                x = y;
            }
            // A sound of one side is heard on both.
            self.power += x * x * if sound.len() == 1 { 2.0 } else { 1.0 };
        }
        self.frames += 1;
    }

    /// A tenth of a second is over.
    fn end(&mut self) {
        self.tenths.rotate_left(1);
        self.tenths[3] = (self.power / self.frames.max(1) as f64) as f32;
        (self.power, self.frames) = (0.0, 0);
        self.now = self.tenths.iter().sum::<f32>() / 4.0;
        let loud = units(self.now);
        if loud <= SILENCE {
            return;
        }
        let step = (((loud - SILENCE) * 4.0) as usize).min(STEPS - 1);
        self.count[step] += 1.0;
        self.sum[step] += self.now;
        self.total += 1.0;
        if self.total >= 2.0 * REMEMBERED {
            self.total *= 0.5;
            for part in self.count.iter_mut().chain(&mut self.sum) {
                *part *= 0.5;
            }
        }
    }

    /// How loud it was all in all, without its silences and without what is
    /// ten decibels softer than the rest: `None` before a second of it was heard.
    fn loudness(&self) -> Option<f32> {
        if self.total < 10.0 {
            return None;
        }
        let gate = 0.1 * self.sum.iter().sum::<f32>() / self.total;
        let (mut sum, mut count) = (0.0, 0.0);
        for (part, times) in self.sum.iter().zip(&self.count) {
            if *part > gate * times {
                sum += part;
                count += times;
            }
        }
        Some(sum / count.max(1.0e-6))
    }
}

/// The two filters of BS.1770 at a sample rate: the head, which lifts what is
/// high, and the ear, which takes away what is very low.
fn weighting(rate: f64) -> [Filter; 2] {
    let shape = |hz: f64, q: f64| {
        let w = tangent(core::f64::consts::PI * hz / rate);
        (w, w / q, 1.0 + w / q + w * w)
    };
    let (w, wide, all) = shape(1681.974450955533, 0.7071752369554196);
    let (high, middle) = (1.584864701130855, 1.258720930232562);
    let head = Filter {
        b: [(high + middle * wide + w * w) / all, 2.0 * (w * w - high) / all, (high - middle * wide + w * w) / all],
        a: [2.0 * (w * w - 1.0) / all, (1.0 - wide + w * w) / all],
    };
    let (w, wide, all) = shape(38.13547087602444, 0.5003270373238773);
    let ear = Filter {
        b: [1.0, -2.0, 1.0],
        a: [2.0 * (w * w - 1.0) / all, (1.0 - wide + w * w) / all],
    };
    [head, ear]
}

/// The tangent of an angle up to 0.7, by the sine and the cosine as sums.
fn tangent(x: f64) -> f64 {
    let (mut sine, mut cosine) = (0.0, 0.0);
    let mut part = 1.0;
    for k in 0..16 {
        match k % 4 {
            0 => cosine += part,
            1 => sine += part,
            2 => cosine -= part,
            _ => sine -= part,
        }
        part *= x / (k + 1) as f64;
    }
    sine / cosine
}

/// Zero for a number so small that the processor would slow down on it.
fn still(x: f64) -> f64 {
    if x < 1.0e-20 && x > -1.0e-20 {
        0.0
    } else {
        x
    }
}

/// A sample that is a number, and no louder than the loudest.
fn clean(x: f32) -> f32 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(-LOUDEST, LOUDEST)
    }
}

/// A power as loudness, in LUFS; silence is -70.
fn units(power: f32) -> f32 {
    (0.5 * decibels(power) - 0.691).max(SILENCE)
}

/// How loud a level from 0 up is in decibels, to 0.03 of one; -200 for silence.
fn decibels(level: f32) -> f32 {
    if level < 1.0e-10 {
        return -200.0;
    }
    // The whole doublings are in the exponent, the rest is a curve.
    let bits = level.to_bits();
    let whole = (bits >> 23) as i32 - 127;
    let part = f32::from_bits(bits & 0x007f_ffff | 0x3f80_0000);
    let rest = -2.153_620_7 + part * (3.047_884 + part * (-1.051_875 + part * 0.158_248_7));
    DOUBLE * (whole as f32 + rest)
}

/// How many times louder so many decibels are.
fn times(decibels: f32) -> f32 {
    if decibels == 0.0 {
        1.0
    } else {
        key_hz(69.0 + 12.0 / DOUBLE * decibels) / 440.0
    }
}
