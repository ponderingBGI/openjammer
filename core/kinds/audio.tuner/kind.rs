/// The sound is listened to at about 12,000 samples a second: `WINDOW` of
/// them against the same `WINDOW` up to `LAGS` later. That hears from 28 Hz,
/// under the low B of a bass, to 1,500 Hz.
const RATE: f32 = 12_000.0;
const WINDOW: usize = 512;
const LAGS: usize = 430;
const SHORTEST: usize = 8;
const ALL: usize = WINDOW + LAGS + 1;
/// How many of the lags are worked out in one block, so that no block has all the work.
const EACH: usize = 24;

pub struct State {
    /// The last `ALL` samples, a ring: the next goes to `at`.
    heard: [f32; ALL],
    at: usize,
    sum: f32,
    summed: usize,
    /// What is listened to now, a copy of the ring in order.
    held: [f32; ALL],
    alike: [f32; LAGS + 1],
    /// The next lag to work out; 0 is a new start.
    lag: usize,
    here: f32,
    there: f32,
    /// The key that is shown, with its fraction, and one that is heard instead; 0 is none.
    key: f32,
    other: f32,
    quiet: u32,
}

/// The key of a frequency, with its fraction.
fn key_of(hz: f32) -> f32 {
    let (mut low, mut high) = (0.0f32, 127.0f32);
    for _ in 0..24 {
        let middle = 0.5 * (low + high);
        if key_hz(middle) < hz {
            low = middle;
        } else {
            high = middle;
        }
    }
    0.5 * (low + high)
}

impl State {
    /// The top of the hill at `lag`, between the samples, when there is one.
    fn hill(&self, lag: usize, least: f32) -> Option<f32> {
        let (a, b, c) = (self.alike[lag - 1], self.alike[lag], self.alike[lag + 1]);
        (b >= least && b >= a && b > c).then(|| lag as f32 + 0.5 * (a - c) / (a - 2.0 * b + c))
    }

    /// How long one round of the sound is, in samples, when it has a clear one.
    fn round(&self) -> Option<f32> {
        // The first hill is the sound beside itself: it counts from the first valley on.
        let from = self.alike.iter().position(|x| *x < 0.0)?.max(SHORTEST);
        let best = self.alike[from..].iter().fold(0.0f32, |a, b| a.max(*b));
        if best < 0.85 {
            return None;
        }
        // The first hill about as high as the highest: the ones after it are its octaves below.
        let one = (from..LAGS).find_map(|lag| self.hill(lag, 0.9 * best))?;
        // Many rounds are measured more exactly than one.
        let (mut round, mut rounds) = (one, 1.0f32);
        loop {
            let next = (round * (rounds + 1.0) + 0.5) as usize;
            if next + 2 > LAGS {
                return Some(round);
            }
            let Some(top) = (next - 1..=next + 1).find_map(|lag| self.hill(lag, 0.8 * best)) else {
                return Some(round);
            };
            rounds += 1.0;
            round = top / rounds;
        }
    }

    /// One more step of the listening.
    fn listen(&mut self, rate: f32, a4: f32) {
        if self.lag == 0 {
            let (new, old) = self.heard.split_at(self.at);
            self.held[..old.len()].copy_from_slice(old);
            self.held[old.len()..].copy_from_slice(new);
            self.here = self.held[..WINDOW].iter().map(|x| x * x).sum();
            self.there = self.here;
            self.alike[0] = 1.0;
        }
        for _ in 0..EACH {
            self.lag += 1;
            let lag = self.lag;
            let (gone, new) = (self.held[lag - 1], self.held[lag + WINDOW - 1]);
            self.there += new * new - gone * gone;
            let mut same = 0.0;
            for (a, b) in self.held[..WINDOW].iter().zip(&self.held[lag..lag + WINDOW]) {
                same += a * b;
            }
            self.alike[lag] = 2.0 * same / (self.here + self.there + 1e-9);
            if lag == LAGS {
                self.lag = 0;
                let loud = self.here / WINDOW as f32;
                let round = if loud > 1e-6 { self.round() } else { None };
                self.show(round.map(|round| key_of(rate / round * 440.0 / a4)));
                return;
            }
        }
    }

    fn show(&mut self, key: Option<f32>) {
        let Some(key) = key else {
            self.quiet += 1;
            // The pick and a string that is damped have no pitch: the last one stays a moment.
            if self.quiet > 20 {
                self.key = 0.0;
                self.other = 0.0;
            }
            return;
        };
        self.quiet = 0;
        if abs(key - self.key) < 0.6 {
            self.key += 0.35 * (key - self.key);
            self.other = 0.0;
        } else if abs(key - self.other) < 0.6 {
            self.key = key;
        } else {
            // Another string is shown once it is heard twice.
            self.other = key;
        }
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let each = ((p.sample_rate / RATE + 0.5) as usize).max(1);
    for sample in p.input(IN_AUDIO) {
        state.sum += sample;
        state.summed += 1;
        if state.summed < each {
            continue;
        }
        state.heard[state.at] = state.sum / each as f32;
        state.at = (state.at + 1) % ALL;
        state.sum = 0.0;
        state.summed = 0;
    }
    state.listen(p.sample_rate / each as f32, p.value(IN_A4));
    let near = (state.key + 0.5) as u32 as f32;
    p.set(OUT_KEY, near);
    p.set(OUT_CENTS, 100.0 * (state.key - near));
}
