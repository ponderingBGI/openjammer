/// The sound is listened to at about 12,000 samples a second: `WINDOW` of
/// them against the same `WINDOW` up to `LAGS` later, every `HOP`. That hears
/// from 70 Hz, under a deep voice, to 2,400 Hz, a high whistle.
const RATE: f32 = 12_000.0;
const WINDOW: usize = 256;
const LAGS: usize = 171;
const SHORTEST: usize = 5;
const HOP: usize = 128;
const ALL: usize = WINDOW + LAGS + 1;

pub struct State {
    heard: [f32; ALL],
    filled: usize,
    /// What has come of the next sample at the lower rate.
    sum: f32,
    summed: usize,
    /// The key that is sung and the one that was sent for it, each plus one.
    sung: u32,
    sent: u32,
    /// The key that is heard instead, plus one, and for how many hops.
    other: u32,
    hops: u32,
    quiet: u32,
    /// The loudest and, once the note has gone down by half, the softest it has been.
    top: f32,
    low: f32,
}

/// How loud the window is, and its key when it has a clear one.
fn listen(heard: &[f32; ALL], rate: f32) -> (f32, Option<f32>) {
    let mut alike = [0.0f32; LAGS + 1];
    let here: f32 = heard[..WINDOW].iter().map(|x| x * x).sum();
    let mut there = here;
    let mut best = 0.0f32;
    let mut past = false;
    for lag in 1..=LAGS {
        let (gone, new) = (heard[lag - 1], heard[lag + WINDOW - 1]);
        there += new * new - gone * gone;
        let mut same = 0.0;
        for (a, b) in heard[..WINDOW].iter().zip(&heard[lag..lag + WINDOW]) {
            same += a * b;
        }
        alike[lag] = 2.0 * same / (here + there + 1e-9);
        // The first hill is the sound beside itself: it counts from the first valley on.
        past |= alike[lag] < 0.0;
        if past && lag >= SHORTEST {
            best = best.max(alike[lag]);
        }
    }
    let loud = root(here / WINDOW as f32);
    if best < 0.8 {
        return (loud, None);
    }
    // The first hill about as high as the highest: the ones after it are its octaves below.
    let first = alike.iter().position(|x| *x < 0.0).unwrap_or(1).max(SHORTEST);
    for lag in first..LAGS {
        let (a, b, c) = (alike[lag - 1], alike[lag], alike[lag + 1]);
        if b >= 0.9 * best && b >= a && b > c {
            let top = lag as f32 + 0.5 * (a - c) / (a - 2.0 * b + c);
            return (loud, Some(key_of(rate / top)));
        }
    }
    (loud, None)
}

/// The key of a frequency, with its fraction.
fn key_of(hz: f32) -> f32 {
    let (mut low, mut high) = (0.0f32, 127.0f32);
    for _ in 0..16 {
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
    fn end(&mut self, p: &Ports, frame: usize) {
        if self.sent > 0 && p.emit(OUT_NOTES, Event::note_off(frame, (self.sent - 1) as u8)) {
            self.sent = 0;
        }
        self.sung = 0;
    }

    fn begin(&mut self, p: &Ports, frame: usize, key: u32, loud: f32) {
        self.end(p, frame);
        let sent = key as f32 + p.value(IN_TRANSPOSE);
        let velocity = root(loud * 3.0).clamp(0.2, 1.0);
        if self.sent == 0
            && (0.0..=127.0).contains(&sent)
            && p.emit(OUT_NOTES, Event::note_on(frame, sent as u8, velocity))
        {
            self.sent = sent as u32 + 1;
        }
        self.sung = key + 1;
        self.hops = 0;
        self.top = loud;
        self.low = 0.0;
    }

    fn hop(&mut self, p: &Ports, frame: usize, rate: f32) {
        let (loud, key) = listen(&self.heard, rate);
        let Some(key) = key.filter(|_| loud >= p.value(IN_LEVEL)) else {
            self.quiet += 1;
            // A breath or a consonant inside a note does not end it.
            if self.quiet >= 3 {
                self.end(p, frame);
                self.hops = 0;
            }
            return;
        };
        self.quiet = 0;
        let near = (key + 0.5) as u32;
        // A voice wavers: a note is left only well past half way to the next.
        if self.sung > 0 && abs(key - (self.sung - 1) as f32) < 0.7 {
            self.hops = 0;
            self.top = self.top.max(loud);
            if loud < 0.5 * self.top && (self.low == 0.0 || loud < self.low) {
                self.low = loud;
            }
            // The same note again: it had gone down and comes back.
            if self.low > 0.0 && loud > 2.0 * self.low {
                self.begin(p, frame, self.sung - 1, loud);
            }
            return;
        }
        self.hops = if self.other == near + 1 { self.hops + 1 } else { 1 };
        self.other = near + 1;
        // A slide is not a note for every key it passes.
        if self.hops >= if self.sung > 0 { 3 } else { 2 } {
            self.begin(p, frame, near, loud);
        }
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let each = ((p.sample_rate / RATE + 0.5) as usize).max(1);
    let rate = p.sample_rate / each as f32;
    for (frame, sample) in p.input(IN_AUDIO).iter().enumerate() {
        state.sum += sample;
        state.summed += 1;
        if state.summed < each {
            continue;
        }
        state.heard[state.filled] = state.sum / each as f32;
        state.filled += 1;
        state.sum = 0.0;
        state.summed = 0;
        if state.filled == ALL {
            state.hop(p, frame, rate);
            state.heard.copy_within(HOP.., 0);
            state.filled = ALL - HOP;
        }
    }
}
