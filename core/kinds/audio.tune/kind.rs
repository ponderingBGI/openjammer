/// Samples a line holds: 42 ms at 192 kHz, three turns of the lowest voice.
const LENGTH: usize = 1 << 13;
/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// The voice is listened to as `note.sing` does, at about 12,000 samples a
/// second: `WINDOW` of them against the same up to `LAGS` later. That hears
/// from 70 Hz to 1,500 Hz, but 20 ms late. Once the turn is known it is followed
/// in the newest sound alone, every `HOP`.
const RATE: f32 = 12_000.0;
const WINDOW: usize = 256;
const LAGS: usize = 171;
const LEAST_LAG: usize = 8;
const HOP: usize = 32;
/// What is compared to follow a turn, and how far off it is looked for.
const NEWEST: usize = 72;
const ALL: usize = WINDOW + LAGS + 1;

/// The keys of each scale, from its first: bit 0 is the key itself.
const SCALES: [u32; 5] = [0xfff, 0xab5, 0x5ad, 0x295, 0x4a9];

pub struct State {
    lines: [[f32; LENGTH]; 2],
    write: u32,
    /// How far behind the copy is read, and the old place while it gives way.
    away: f32,
    old: f32,
    /// How much of the way from the old place is done, and what each sample adds.
    fade: f32,
    step: f32,
    /// How fast the copy is read, and how fast it is to be.
    speed: f32,
    speed_to: f32,
    /// One turn of the voice in samples; 0 while none is known.
    turn: f32,

    heard: [f32; ALL],
    filled: u32,
    sum: f32,
    summed: u32,
    /// One turn at the lower rate; 0 while none is known. For how many looks it was another one from afar.
    followed: f32,
    other: u32,
    looks: u32,
    /// The key it is drawn to, plus one, about what key is sung, whatever its vibrato, and by how much it is moved now, in semitones.
    target: u32,
    about: f32,
    moved: f32,
    /// For how many looks no pitch was clear.
    lost: u32,
    /// The keys that are held in `notes`, how often each.
    held: [u8; 128],
    started: u32,
}

/// The turn of the voice in samples of the lower rate, when it has a clear one.
fn listen(heard: &[f32; ALL]) -> Option<f32> {
    let mut alike = [0.0f32; LAGS + 1];
    let here: f32 = heard[..WINDOW].iter().map(|x| x * x).sum();
    // Under 80 dB there is nothing to put right.
    if here < WINDOW as f32 * 1.0e-8 {
        return None;
    }
    let mut there = here;
    let mut best = 0.0f32;
    let mut past = false;
    for lag in 1..=LAGS {
        let (gone, new) = (heard[lag - 1], heard[lag + WINDOW - 1]);
        there += new * new - gone * gone;
        let same: f32 = heard[..WINDOW].iter().zip(&heard[lag..lag + WINDOW]).map(|(a, b)| a * b).sum();
        alike[lag] = 2.0 * same / (here + there + 1.0e-9);
        past |= alike[lag] < 0.0;
        if past && lag >= LEAST_LAG {
            best = best.max(alike[lag]);
        }
    }
    if best < 0.85 {
        return None;
    }
    let hill = |lag: usize| {
        let (a, b, c) = (alike[lag - 1], alike[lag], alike[lag + 1]);
        (b >= a && b > c).then(|| lag as f32 + 0.5 * (a - c) / (a - 2.0 * b + c))
    };
    let first = alike.iter().position(|x| *x < 0.0).unwrap_or(1).max(LEAST_LAG);
    let mut turn = (first..LAGS).filter(|lag| alike[*lag] >= 0.9 * best).find_map(hill)?;
    for times in 2.. {
        // The hills after it stand at two, three, four turns: the further one is, the finer it tells the turn.
        let near = (turn * times as f32 + 0.5) as usize;
        if near + 2 > LAGS {
            break;
        }
        let Some(top) = (near - 1..=near + 1).find_map(hill).filter(|_| alike[near] >= 0.8 * best) else {
            break;
        };
        turn = top / times as f32;
    }
    Some(turn)
}

/// The turn in the newest sound, close to what it `was`.
fn follow(heard: &[f32; ALL], was: f32) -> Option<f32> {
    // Of a high voice several turns at once, which tells one more finely.
    let times = ((NEWEST as f32 / was) as usize).max(1) as f32;
    let from = ((was * times * 0.93) as usize).max(4);
    let end = ((was * times * 1.07) as usize + 2).min(LAGS);
    let new = &heard[ALL - NEWEST.max(was as usize)..];
    let here: f32 = new.iter().map(|x| x * x).sum();
    let alike = |lag: usize| {
        let old = &heard[ALL - new.len() - lag..];
        let (mut same, mut there) = (0.0, 1.0e-9);
        for (a, b) in new.iter().zip(old) {
            same += a * b;
            there += b * b;
        }
        2.0 * same / (here + there)
    };
    let (mut a, mut b) = (alike(from - 1), alike(from));
    let (mut best, mut turn) = (0.8, None);
    for lag in from..=end {
        let c = alike(lag + 1);
        if b > best && b >= a && b > c {
            (best, turn) = (b, Some((lag as f32 + 0.5 * (a - c) / (a - 2.0 * b + c)) / times));
        }
        (a, b) = (b, c);
    }
    turn
}

/// The key of a frequency, with its fraction.
fn key_of(hz: f32) -> f32 {
    let (mut low, mut high) = (0.0f32, 127.0f32);
    for _ in 0..18 {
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
    /// The keys of the octave it may sing: those that are held, else those of the scale.
    fn allowed(&self, p: &Ports) -> u32 {
        let held = self.held.iter().enumerate().filter(|(_, times)| **times > 0).fold(0, |all, (key, _)| all | 1 << (key % 12));
        if held != 0 {
            return held;
        }
        let from = (p.value(IN_KEY) + 0.5) as u32 % 12;
        let scale = SCALES[((p.value(IN_SCALE) + 0.5) as usize).min(SCALES.len() - 1)];
        (scale << from | scale >> (12 - from)) & 0xfff
    }

    fn look(&mut self, p: &Ports, rate: f32) {
        let mut turn = if self.followed > 0.0 { follow(&self.heard, self.followed) } else { None };
        self.looks += 1;
        // From afar it is told which turn it is: a voice that has leapt is lost by who only looks near by.
        if self.looks % 2 == 0 || turn.is_none() {
            let far = listen(&self.heard);
            let apart = turn.zip(far).is_some_and(|(near, far)| abs(near - far) > 0.12 * far);
            self.other = if apart { self.other + 1 } else { 0 };
            if turn.is_none() || self.other >= 3 {
                turn = far;
                self.other = 0;
            }
        }
        self.followed = turn.unwrap_or(0.0);
        let Some(turn) = turn else {
            self.lost += 1;
            // A consonant or a breath goes through as it is.
            if self.lost >= 4 {
                (self.speed_to, self.target) = (1.0, 0);
            }
            return;
        };
        self.turn = turn * p.sample_rate / rate;
        let key = key_of(rate / turn);
        let hop = rate / HOP as f32;
        // The middle of what wavers is the note; another one is there at once.
        if self.target == 0 || abs(key - self.about) > 0.7 {
            self.about = key;
        } else {
            self.about += smoothing(0.1, hop) * (key - self.about);
        }
        let allowed = self.allowed(p);
        let near = |key: f32| {
            let middle = (key + 0.5) as i32;
            (middle - 6..=middle + 6)
                .filter(|k| (0..=127).contains(k) && allowed >> (k % 12) & 1 == 1)
                .min_by(|a, b| abs(*a as f32 - key).total_cmp(&abs(*b as f32 - key)))
                .unwrap_or(middle)
        };
        let mut to = near(self.about);
        let was = self.target as i32 - 1;
        if self.target > 0 && allowed >> (was % 12) & 1 == 1 && abs(was as f32 - self.about) < abs(to as f32 - self.about) + 0.1 {
            to = was;
        }
        let wanted = p.value(IN_AMOUNT) * (to as f32 - key);
        // A note that begins is right from the start; after that it is drawn there, and keeps what is quicker, as a vibrato.
        let time = p.value(IN_TIME);
        let part = if self.target == 0 { 1.0 } else { 1.0 - smoothing(time, hop) };
        self.moved = if self.target == 0 { wanted } else { wanted + part * (self.moved - wanted) };
        self.target = to as u32 + 1;
        self.lost = 0;
        self.speed_to = key_hz(69.0 + self.moved) / 440.0;
    }
}

pub fn process(state: &mut State, p: &Ports) {
    if state.started == 0 {
        (state.started, state.speed, state.speed_to, state.away, state.fade) = (1, 1.0, 1.0, 4.0, 1.0);
    }
    for event in p.events(IN_NOTES) {
        if let Some(note) = event.note() {
            let held = &mut state.held[note.key as usize & 127];
            *held = if note.on { held.saturating_add(1) } else { held.saturating_sub(1) };
        }
    }
    let each = ((p.sample_rate / RATE + 0.5) as u32).max(1);
    let rate = p.sample_rate / each as f32;
    let glide = smoothing(0.004, p.sample_rate);
    let channels = p.channels(IN_AUDIO).min(2);

    for i in 0..p.frames {
        let mut both = 0.0;
        for channel in 0..channels {
            let x = p.input_channel(IN_AUDIO, channel)[i];
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            state.lines[channel][state.write as usize] = x;
            both += x;
        }
        state.write = (state.write + 1) % LENGTH as u32;
        state.sum += both;
        state.summed += 1;
        if state.summed == each {
            state.heard[state.filled as usize] = state.sum / (each * channels.max(1) as u32) as f32;
            (state.sum, state.summed) = (0.0, 0);
            state.filled += 1;
            if state.filled as usize == ALL {
                state.look(p, rate);
                state.heard.copy_within(HOP.., 0);
                state.filled = (ALL - HOP) as u32;
            }
        }

        state.speed += glide * (state.speed_to - state.speed);
        if abs(state.speed_to - state.speed) < 1.0e-6 {
            state.speed = state.speed_to;
        }
        let slip = 1.0 - state.speed;
        state.away += slip;
        state.old += slip;
        // One turn of the voice is as good as the next: when the copy has caught up, or is one behind, it goes on in the other.
        if state.fade >= 1.0 && state.turn > 0.0 {
            let length = (0.5 * state.turn).min(0.004 * p.sample_rate);
            let near = 4.0 + length * (-slip).max(0.0);
            let turn = state.turn.min((LENGTH - 8) as f32 / 3.0);
            let jump = if state.away < near { turn } else if state.away >= near + 1.05 * turn { -turn } else { 0.0 };
            if jump != 0.0 {
                state.old = state.away;
                state.away += jump;
                (state.fade, state.step) = (0.0, 1.0 / length);
            }
        }
        // With no turn known yet, it never runs into what is not there.
        state.away = state.away.max(3.0);
        let mut t = 1.0;
        if state.fade < 1.0 {
            state.fade += state.step;
            t = state.fade.min(1.0);
            t = t * t * (3.0 - 2.0 * t);
        }
        for channel in 0..channels {
            let line = &state.lines[channel];
            let mut copy = read(line, state.write, state.away);
            if t < 1.0 {
                copy = t * copy + (1.0 - t) * read(line, state.write, state.old.max(3.0));
            }
            p.output_channel(OUT_AUDIO, channel)[i] = copy;
        }
    }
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
