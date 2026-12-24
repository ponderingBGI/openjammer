// A synthesizer: two oscillators that can each be up to seven, a sub and
// noise, into a ladder filter for each side, sixteen notes at once. All of it
// runs at twice the sample rate, and one filter brings the sum back down.

use core::arch::wasm32::*;

/// Notes that sound at once.
const NOTES: usize = 16;
/// Places for them, and for those that fade to make room.
const VOICES: usize = 32;
/// Frames worked out at a time: how often envelopes and pitches move.
const CHUNK: usize = 32;
/// Samples in a chunk at twice the rate.
const TWICE: usize = 2 * CHUNK;
/// Oscillators in a voice.
const LANES: usize = 16;
/// The first and the second of each of a unison: where they are among a
/// voice's oscillators, 0 being the sub. Those used most share the first four.
const PLACED: [[usize; 2]; 7] = [[1, 3], [2, 5], [4, 6], [7, 8], [9, 10], [11, 12], [13, 14]];
/// Seconds in which a voice that is in the way goes.
const GIVES_WAY: f32 = 0.005;
/// A voice below this is silent and free (-80 dB).
const SILENCE: f32 = 1.0e-4;
/// The velocity a sound is made for: 100 of 127.
const MIDDLE: f32 = 100.0 / 127.0;
/// Keys a single voice remembers under the one that sounds.
const HELD: usize = 16;

// What a voice does.
const IDLE: u32 = 0;
const PLAYING: u32 = 1;
const RELEASING: u32 = 2;
const STOLEN: u32 = 3;

/// An envelope: up as a capacitor fills, down as it empties.
#[derive(Clone, Copy)]
struct Envelope {
    level: f32,
    /// 1 while it rises.
    rising: u32,
}

/// How far an envelope goes in a chunk: what is left of the way after it.
struct Pace {
    attack: f32,
    decay: f32,
    sustain: f32,
}

impl Pace {
    /// `attack` is the time to the top, `decay` the time to come within 1%
    /// of `sustain`.
    fn new(seconds: f32, attack: f32, decay: f32, sustain: f32) -> Pace {
        Pace { attack: exp2(-2.322 * seconds / attack), decay: exp2(-6.644 * seconds / decay), sustain }
    }
}

impl Envelope {
    fn walk(&mut self, pace: &Pace) {
        if self.rising == 1 {
            // Towards 1.25, as an analogue one aims past its top.
            self.level = 1.25 + (self.level - 1.25) * pace.attack;
            if self.level >= 1.0 {
                self.level = 1.0;
                self.rising = 0;
            }
        } else {
            self.level = pace.sustain + (self.level - pace.sustain) * pace.decay;
        }
    }
}

#[derive(Clone, Copy)]
pub struct Voice {
    stage: u32,
    key: u32,
    channel: u32,
    /// The key is up and the pedal holds the note.
    held: u32,
    /// The order in which voices started; also what its small differences
    /// are made from.
    started: u32,
    /// Chunks it has sounded in: 0 before its first.
    begun: u32,
    velocity: f32,
    seconds: f32,
    loud: Envelope,
    bright: Envelope,
    /// The key it sounds at now, and semitones a second towards its own.
    pitch: f32,
    slide: f32,
    /// Turns of the slow wave.
    slow: f32,
    phase: [u32; LANES],
    /// How much of each oscillator goes to each side.
    gain: [[f32; LANES]; 2],
    /// Where the filter stands for each side, in octaves above 1 Hz, and what
    /// that comes to at the end of the last chunk.
    open: [f32; 2],
    tuned: [f32; 2],
    /// The four stages of each side's filter and what it last took in.
    ladder: [[f32; 5]; 2],
    /// The loudness the last chunk ended with.
    was: f32,
}

/// A key held down for the single voice of `mono`.
#[derive(Clone, Copy)]
struct Key {
    key: u32,
    channel: u32,
    /// Only the pedal holds it.
    up: u32,
}

/// The knobs that glide to where they are set, in `State::knobs`.
const CUTOFF: usize = 0;
const RESONANCE: usize = 1;
const DRIVE: usize = 2;
const WAVE: usize = 3;
const WIDTH: usize = 4;
const LEVEL: usize = 5;
const SECOND: usize = 6;
const SUB: usize = 7;
const NOISE: usize = 8;
const DETUNE: usize = 9;
const SPREAD: usize = 10;
const TUNE: usize = 11;
const INTERVAL: usize = 12;
const SWEEP: usize = 13;
const WOBBLE: usize = 14;
const VIBRATO: usize = 15;
const FIRST: usize = 16;
const KNOBS: usize = 17;

/// Samples of each side the way down to the sample rate looks back on.
const TAPS: usize = 32;

pub struct State {
    voices: [Voice; VOICES],
    started: u32,
    pedal: u32,
    keys: [Key; HELD],
    down: u32,
    knobs: [f32; KNOBS],
    /// The knobs are where they are set.
    set: u32,
    dice: u32,
    /// Frames until the last of a sound has left the filter below.
    tail: u32,
    /// Every other sample of the sum, for each side, and those between.
    even: [[f32; TAPS + CHUNK]; 2],
    odd: [[f32; TAPS + CHUNK]; 2],
    /// What is taken off each side so that it rests at zero.
    rest: [f32; 2],
    /// The sum of the voices, by the same four lanes as `pairs`.
    mix: [v128; TWICE],
    hiss: [[f32; TWICE]; 2],
    /// The oscillators of the four voices that are filtered side by side, two
    /// and two: left and right of one, then of the other.
    pairs: [[v128; TWICE]; 2],
}

/// The settings of a block that do not glide.
struct Settings {
    rate: f32,
    touch: f32,
    tone: f32,
    follow: f32,
    attack: f32,
    decay: f32,
    sustain: f32,
    release: f32,
    filter_attack: f32,
    filter_decay: f32,
    filter_sustain: f32,
    slow: f32,
    onset: f32,
    glide: f32,
    unison: usize,
    mono: bool,
}

pub fn process(state: &mut State, p: &Ports) {
    let events = p.events(IN_NOTES);
    let pedal = (p.value(IN_PEDAL) >= 0.5) as u32;
    if pedal == 0 && state.pedal == 1 {
        lift(state);
    }
    state.pedal = pedal;
    let (left, right) = (p.output_channel(OUT_AUDIO, 0), p.output_channel(OUT_AUDIO, 1));
    let rests = state.tail == 0 && state.rest.iter().all(|x| abs(*x) < 1.0e-6);
    if events.is_empty() && rests && state.voices.iter().all(|v| v.stage == IDLE) {
        // Nothing sounds and nothing starts: silence, for next to no work.
        state.set = 0;
        state.rest = [0.0; 2];
        left.fill(0.0);
        right.fill(0.0);
        return;
    }
    let s = Settings {
        rate: p.sample_rate,
        touch: p.value(IN_TOUCH),
        tone: p.value(IN_TONE),
        follow: p.value(IN_FOLLOW),
        attack: p.value(IN_ATTACK),
        decay: p.value(IN_DECAY),
        sustain: p.value(IN_SUSTAIN),
        release: p.value(IN_RELEASE),
        filter_attack: p.value(IN_FILTER_ATTACK),
        filter_decay: p.value(IN_FILTER_DECAY),
        filter_sustain: p.value(IN_FILTER_SUSTAIN),
        slow: p.value(IN_RATE),
        onset: p.value(IN_ONSET),
        glide: p.value(IN_GLIDE),
        unison: ((p.value(IN_UNISON) + 0.5) as usize).clamp(1, 7),
        mono: p.value(IN_MONO) >= 0.5,
    };
    let mut goal = [0.0; KNOBS];
    goal[CUTOFF] = log2(p.value(IN_CUTOFF)) + 2.0 * s.tone;
    goal[RESONANCE] = p.value(IN_RESONANCE);
    goal[DRIVE] = 0.25 * exp2(4.5 * p.value(IN_DRIVE));
    goal[FIRST] = p.value(IN_FIRST);
    goal[WAVE] = p.value(IN_WAVE);
    goal[WIDTH] = p.value(IN_WIDTH);
    goal[LEVEL] = p.value(IN_LEVEL);
    goal[SECOND] = p.value(IN_SECOND);
    goal[SUB] = p.value(IN_SUB);
    goal[NOISE] = p.value(IN_NOISE);
    goal[DETUNE] = p.value(IN_DETUNE);
    goal[SPREAD] = p.value(IN_SPREAD);
    goal[TUNE] = p.value(IN_TRANSPOSE) + p.value(IN_BEND) * p.value(IN_RANGE);
    goal[INTERVAL] = p.value(IN_INTERVAL);
    goal[SWEEP] = p.value(IN_SWEEP);
    goal[WOBBLE] = p.value(IN_WOBBLE);
    goal[VIBRATO] = p.value(IN_VIBRATO) * 0.01;
    if state.set == 0 {
        state.set = 1;
        state.knobs = goal;
    }
    let (mut from, mut next) = (0, 0);
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                hear(state, &s, note);
            }
            next += 1;
        }
        let mut to = (from + CHUNK).min(p.frames);
        if next < events.len() {
            to = to.min(events[next].frame as usize);
        }
        let toward = 1.0 - exp2(-300.0 * (to - from) as f32 / s.rate);
        for (knob, goal) in state.knobs.iter_mut().zip(goal) {
            *knob += (goal - *knob) * toward;
        }
        chunk(state, &s, &mut left[from..to], &mut right[from..to]);
        from = to;
    }
}

/// A key goes down or up.
fn hear(state: &mut State, s: &Settings, note: Note) {
    let (key, channel) = (note.key as u32 & 127, note.channel as u32);
    if !note.on || note.velocity <= 0.0 {
        let pedal = state.pedal;
        if pedal == 1 {
            for held in state.keys[..state.down as usize].iter_mut() {
                held.up |= (held.key == key && held.channel == channel) as u32;
            }
        } else {
            forget(state, |held| held.key == key && held.channel == channel);
        }
        let below = state.down.checked_sub(1).map(|top| state.keys[top as usize]);
        for voice in state.voices.iter_mut() {
            if voice.stage != PLAYING || voice.key != key || voice.channel != channel {
                continue;
            }
            match below {
                _ if pedal == 1 => voice.held = 1,
                // The key under it sounds again.
                Some(below) if s.mono => voice.turn_to(below.key, below.channel, s.glide),
                _ => voice.stage = RELEASING,
            }
        }
        return;
    }
    let strike = |voice: &mut Voice| {
        voice.stage = PLAYING;
        voice.held = 0;
        voice.velocity = note.velocity;
        voice.loud.rising = 1;
        voice.bright.rising = 1;
    };
    let sounds = |v: &Voice| v.stage == PLAYING || v.stage == RELEASING;
    if s.mono {
        forget(state, |held| held.key == key && held.channel == channel);
        if state.down as usize == HELD {
            state.keys.copy_within(1.., 0);
            state.down -= 1;
        }
        state.keys[state.down as usize] = Key { key, channel, up: 0 };
        state.down += 1;
        if let Some(voice) = state.voices.iter_mut().filter(|v| sounds(v)).max_by_key(|v| v.started) {
            if voice.stage == PLAYING {
                // One key after the other without a gap: it goes there.
                voice.turn_to(key, channel, s.glide);
                voice.velocity = note.velocity;
                voice.held = 0;
            } else {
                strike(voice);
                voice.turn_to(key, channel, 0.0);
                voice.seconds = 0.0;
            }
            return;
        }
    } else {
        state.down = 0;
        let same = |v: &&mut Voice| sounds(v) && v.key == key && v.channel == channel;
        if let Some(voice) = state.voices.iter_mut().find(same) {
            // It rises again from where it is, as an analogue one does.
            return strike(voice);
        }
    }
    let slot = free(&mut state.voices);
    let last = state.voices.iter().max_by_key(|v| v.started).map(|v| (v.started, v.key));
    state.started += 1;
    let started = state.started;
    let voice = &mut state.voices[slot];
    voice.started = started;
    voice.begun = 0;
    voice.seconds = 0.0;
    voice.loud.level = 0.0;
    voice.bright.level = 0.0;
    voice.slow = 0.0;
    voice.ladder = [[0.0; 5]; 2];
    voice.was = 0.0;
    // Alone, an oscillator starts where its wave crosses zero, each time the
    // same. Many start anywhere, or they would all rise as one.
    for (lane, phase) in voice.phase.iter_mut().enumerate() {
        *phase = match (s.unison, lane) {
            (1, 3) => 0xd000_0000,
            (1, _) | (_, 0) => 1 << 31,
            _ => scatter(started * 16 + lane as u32),
        };
    }
    strike(voice);
    voice.turn_to(key, channel, 0.0);
    if let Some((1.., from)) = last {
        if !s.mono && s.glide > 0.0 {
            voice.pitch = from as f32;
            voice.turn_to(key, channel, s.glide);
        }
    }
}

impl Voice {
    /// Go to another key in `glide` seconds.
    fn turn_to(&mut self, key: u32, channel: u32, glide: f32) {
        (self.key, self.channel) = (key, channel);
        if glide < 0.002 {
            self.pitch = key as f32;
        }
        self.slide = (key as f32 - self.pitch) / glide.max(0.002);
    }
}

/// Take the keys that `gone` names out of those held down.
fn forget(state: &mut State, gone: impl Fn(&Key) -> bool) {
    let mut kept = 0;
    for i in 0..state.down as usize {
        if !gone(&state.keys[i]) {
            state.keys[kept] = state.keys[i];
            kept += 1;
        }
    }
    state.down = kept as u32;
}

/// The pedal goes up: what only it held is let go.
fn lift(state: &mut State) {
    forget(state, |held| held.up == 1);
    for voice in state.voices.iter_mut() {
        if voice.stage == PLAYING && voice.held == 1 {
            voice.stage = RELEASING;
        }
    }
}

/// A place for a new voice. When all sound, the quietest of those that die
/// away goes, or else the oldest.
fn free(voices: &mut [Voice; VOICES]) -> usize {
    let sounding = voices.iter().filter(|v| v.stage == PLAYING || v.stage == RELEASING).count();
    if sounding >= NOTES {
        let quiet = voices.iter_mut().filter(|v| v.stage == RELEASING).min_by(|a, b| a.was.total_cmp(&b.was));
        let goes = match quiet {
            Some(voice) => Some(voice),
            None => voices.iter_mut().filter(|v| v.stage == PLAYING).min_by_key(|v| v.started),
        };
        if let Some(voice) = goes {
            voice.stage = STOLEN;
            voice.loud.level = voice.was;
            voice.seconds = 0.0;
        }
    }
    let rank = |v: &Voice| if v.stage == STOLEN { v.was } else { f32::MAX };
    let mut best = 0;
    for (i, voice) in voices.iter().enumerate() {
        if voice.stage == IDLE {
            return i;
        }
        if rank(voice) < rank(&voices[best]) {
            best = i;
        }
    }
    best
}

/// What all voices of a chunk share.
struct Shared {
    seconds: f32,
    /// How much sine, triangle, saw and second saw make each oscillator, by
    /// four lanes; the second saw makes the square.
    shape: [[Four; 4]; 4],
    lanes: usize,
    /// How far out of tune each oscillator is, as a factor, and its gain on
    /// each side.
    off: [f32; LANES],
    gain: [[f32; LANES]; 2],
    /// What the filter takes in is multiplied with, what it feeds back, and
    /// what it gives out.
    into: f32,
    back: f32,
    out: f32,
    loud: Pace,
    bright: Pace,
    ends: Pace,
}

type Four = [f32; 4];

/// Work out up to `CHUNK` frames.
fn chunk(state: &mut State, s: &Settings, left: &mut [f32], right: &mut [f32]) {
    let frames = left.len();
    let twice = frames * 2;
    let k = state.knobs;
    let seconds = frames as f32 / s.rate;
    let shared = share(&k, s, seconds);
    if k[NOISE] > 1.0e-4 {
        hiss(&mut state.hiss, &mut state.dice, k[NOISE], k[SPREAD]);
    }
    let mut going = [0usize; VOICES];
    let mut count = 0;
    for (i, voice) in state.voices.iter().enumerate() {
        if voice.stage != IDLE {
            going[count] = i;
            count += 1;
        }
    }
    let nothing = f32x4_splat(0.0);
    state.mix = [nothing; TWICE];
    for some in going[..count].chunks(4) {
        let mut filters = [Filter::new(), Filter::new()];
        for (at, &i) in some.iter().enumerate() {
            let (pair, filter, at) = (&mut state.pairs[at / 2][..twice], &mut filters[at / 2], at % 2);
            if at == 0 {
                pair.fill(nothing);
            }
            let voice = &mut state.voices[i];
            let gain = control(voice, s, &shared, &k);
            let mut step = [0.0f32; LANES];
            let key = turns_of(voice, s, &shared, &k, &mut step);
            let toward = if voice.begun == 0 { 1.0 } else { 0.1 };
            for (own, shared) in voice.gain.iter_mut().zip(&shared.gain) {
                for (own, goal) in own.iter_mut().zip(shared) {
                    *own += (goal - *own) * toward;
                }
            }
            for four in 0..shared.lanes.div_ceil(4) {
                oscillate(voice, four, &step, &shared.shape[four], k[WIDTH], pair, at);
            }
            if k[NOISE] > 1.0e-4 {
                add_hiss(pair, &state.hiss, at);
            }
            let tuned = tune(voice, s, &shared, &k, key);
            filter.take(voice, at, tuned, gain, frames);
            voice.begun = 1;
        }
        let mix = &mut state.mix[..twice];
        if some.len() > 2 {
            ladder(&mut filters, &state.pairs, &shared, mix);
        } else {
            let ([one, _], [pair, _]) = (&mut filters, &state.pairs);
            ladder(core::array::from_mut(one), core::array::from_ref(pair), &shared, mix);
        }
        for (at, &i) in some.iter().enumerate() {
            filters[at / 2].give(&mut state.voices[i], at % 2);
        }
    }
    state.tail = if count > 0 { TAPS as u32 } else { state.tail.saturating_sub(frames as u32) };
    for (side, out) in [left, right].into_iter().enumerate() {
        let (even, odd) = (&mut state.even[side], &mut state.odd[side]);
        for (i, two) in state.mix[..twice].as_chunks::<2>().0.iter().enumerate() {
            let [a, b] = two.map(store);
            even[TAPS + i] = a[side] + a[side + 2];
            odd[TAPS + i] = b[side] + b[side + 2];
        }
        down(even, odd, out);
        even.copy_within(frames..frames + TAPS, 0);
        odd.copy_within(frames..frames + TAPS, 0);
        // A pulse that is not half and half pushes the filter to one side.
        let slip = 40.0 / s.rate;
        let mut rest = state.rest[side];
        for x in out.iter_mut() {
            rest += (*x - rest) * slip;
            *x -= rest;
        }
        state.rest[side] = if rest.is_finite() { rest } else { 0.0 };
    }
}

/// Where the seven of a unison stand, from low to high: uneven, so that they
/// do not beat in step.
const PLACES: [[f32; 7]; 7] = [
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    [-1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    [0.06, -1.0, 0.94, 0.0, 0.0, 0.0, 0.0],
    [-1.0, 1.0, 0.31, -0.36, 0.0, 0.0, 0.0],
    [0.03, -1.0, 0.97, 0.46, -0.52, 0.0, 0.0],
    [-1.0, 1.0, 0.57, -0.61, -0.17, 0.2, 0.0],
    [0.02, -1.0, 0.98, 0.62, -0.57, -0.23, 0.18],
];
/// And where in stereo.
const SIDES: [[f32; 7]; 7] = [
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    [-1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    [0.0, -1.0, 1.0, 0.0, 0.0, 0.0, 0.0],
    [-1.0, 1.0, -0.4, 0.4, 0.0, 0.0, 0.0],
    [0.0, -1.0, 1.0, -0.6, 0.6, 0.0, 0.0],
    [-1.0, 1.0, -0.7, 0.7, 0.3, -0.3, 0.0],
    [0.0, -1.0, 1.0, -0.75, 0.75, 0.4, -0.4],
];

fn share(k: &[f32; KNOBS], s: &Settings, seconds: f32) -> Shared {
    let wave = k[WAVE].clamp(0.0, 3.0);
    let square = (wave - 2.0).max(0.0);
    let trim = 1.0 - 0.35 * square;
    let main = [
        (1.0 - wave).max(0.0),
        (1.0 - abs(wave - 1.0)).max(0.0),
        (wave - 1.0).clamp(0.0, 1.0) * trim,
        square * trim,
    ];
    // The sub is a triangle.
    let sub = [0.0, if k[SUB] > 1.0e-4 { 1.0 } else { main[1] }, 0.0, 0.0];
    let mut shape = [[[0.0; 4]; 4]; 4];
    for (four, shape) in shape.iter_mut().enumerate() {
        for (part, lanes) in shape.iter_mut().enumerate() {
            *lanes = [main[part]; 4];
            if four == 0 {
                lanes[0] = sub[part];
            }
        }
    }
    // One in the middle is louder than those beside it, so that they never
    // cancel each other out.
    let many = s.unison as f32;
    let odd = s.unison > 1 && s.unison % 2 == 1;
    let each = if odd { root((1.0 - 1.7 / many) / (many - 1.0)) } else { 1.0 / root(many) };
    let mut off = [1.0; LANES];
    let second = exp2(k[INTERVAL] / 12.0);
    let mut gain = [[0.0; LANES]; 2];
    gain[0][0] = k[SUB];
    gain[1][0] = k[SUB];
    for n in 0..s.unison {
        let (at, side) = (PLACES[s.unison - 1][n], SIDES[s.unison - 1][n] * k[SPREAD]);
        // The second leans the other way.
        let [one, two] = PLACED[n];
        off[one] = exp2(at * k[DETUNE] / 2400.0);
        off[two] = second * exp2(-at * k[DETUNE] / 2400.0);
        let each = if odd && n == 0 { root(1.7 / many) } else { each };
        for (lane, side, level) in [(one, side, each * k[FIRST]), (two, -side, each * k[SECOND])] {
            // Equal power from side to side, 1 on both in the middle.
            gain[0][lane] = level * root(1.0 - side);
            gain[1][lane] = level * root(1.0 + side);
        }
    }
    // Low resonance thins the bass of a ladder; some of it is given back.
    let back = 4.15 * k[RESONANCE];
    let given = 1.0 + 0.15 * back;
    Shared {
        seconds,
        shape,
        lanes: 1 + PLACED[s.unison - 1][(k[SECOND] > 1.0e-4) as usize],
        off,
        gain,
        into: k[DRIVE] * given,
        back,
        out: given * (1.0 + k[DRIVE]) / (1.5 * k[DRIVE]),
        loud: Pace::new(seconds, s.attack, s.decay, s.sustain),
        bright: Pace::new(seconds, s.filter_attack, s.filter_decay, s.filter_sustain),
        ends: Pace::new(seconds, 1.0, s.release, 0.0),
    }
}

/// Move a voice's envelopes and its glide on by a chunk, and give how loud it
/// is at the end of it.
fn control(voice: &mut Voice, s: &Settings, shared: &Shared, k: &[f32; KNOBS]) -> f32 {
    let seconds = shared.seconds;
    voice.seconds += seconds;
    if voice.stage == STOLEN {
        // In a line to nothing.
        let left = (1.0 - voice.seconds / GIVES_WAY).max(0.0);
        if left == 0.0 {
            voice.stage = IDLE;
        }
        return voice.loud.level * left;
    }
    if voice.stage == RELEASING {
        voice.loud.rising = 0;
        voice.bright.rising = 0;
        voice.loud.walk(&shared.ends);
        voice.bright.walk(&shared.ends);
    } else {
        voice.loud.walk(&shared.loud);
        voice.bright.walk(&shared.bright);
    }
    let goal = voice.key as f32;
    let away = goal - voice.pitch;
    let move_by = voice.slide * seconds;
    voice.pitch = if abs(move_by) >= abs(away) { goal } else { voice.pitch + move_by };
    voice.slow += s.slow * (1.0 + 0.05 * odds(voice.started, 3)) * seconds;
    voice.slow -= voice.slow as i32 as f32;
    // Loudness goes with the logarithm of the velocity, as it is heard.
    let hit = exp2(1.2 * s.touch * log2(voice.velocity.max(0.008) / MIDDLE * 128.0) - 8.4 * s.touch);
    let ends = voice.loud.rising == 0 && voice.loud.level < SILENCE;
    if ends && (voice.stage == RELEASING || s.sustain < SILENCE) {
        voice.stage = IDLE;
        return 0.0;
    }
    let goal = voice.loud.level * hit * k[LEVEL] * shared.out;
    // A key struck again may be harder: over a few chunks, not at once.
    if voice.begun == 0 { goal } else { voice.was + (goal - voice.was) * 0.7 }
}

/// How far each oscillator turns in a sample at twice the rate; and the key
/// the voice sounds at.
fn turns_of(voice: &Voice, s: &Settings, shared: &Shared, k: &[f32; KNOBS], step: &mut [f32; LANES]) -> f32 {
    // A cent or so of drift: where the voice stands, and a slow walk.
    let (own, time) = (voice.started, voice.seconds);
    let walk = sine(time * (0.11 + 0.05 * odds(own, 1)) + 0.5 + 0.5 * odds(own, 2));
    let drift = 0.006 * odds(own, 0) + 0.006 * walk;
    let grown = if s.onset > 0.0 { (time / s.onset).min(1.0) } else { 1.0 };
    let key = voice.pitch + k[TUNE] + drift + k[VIBRATO] * grown * grown * sine(voice.slow);
    let turns = key_hz(key) / (2.0 * s.rate);
    for (step, off) in step.iter_mut().zip(shared.off) {
        *step = (turns * off).clamp(1.0e-6, 0.24);
    }
    step[0] = 0.5 * turns;
    key
}

/// Where each side's filter goes in this chunk: its coefficient.
fn tune(voice: &mut Voice, s: &Settings, shared: &Shared, k: &[f32; KNOBS], key: f32) -> [f32; 2] {
    let over = voice.velocity - MIDDLE;
    let hit = (1.0 + 1.2 * s.touch * over).max(0.0);
    let middle = k[CUTOFF]
        + s.follow * (key - 60.0) / 12.0
        + k[SWEEP] * voice.bright.level * hit
        + 1.6 * s.touch * over
        + 0.03 * odds(voice.started, 4);
    let mut tuned = [0.0; 2];
    for (side, tuned) in tuned.iter_mut().enumerate() {
        // The right side's slow wave is a quarter turn off, as far as spread
        // goes, so that the sound moves from side to side.
        let slow = voice.slow + side as f32 * 0.25 * k[SPREAD];
        let goal = middle + k[WOBBLE] * sine(slow);
        let toward = if voice.begun == 0 { 1.0 } else { 1.0 - exp2(-2000.0 * shared.seconds) };
        voice.open[side] += (goal - voice.open[side]) * toward;
        // The bends slow a ladder that sings: a little higher puts it right.
        let sings = 1.0 + 0.11 * k[RESONANCE] * k[RESONANCE] * k[RESONANCE];
        let hz = (exp2(voice.open[side].clamp(4.0, 14.4)) * sings).min(0.45 * s.rate);
        *tuned = tan(core::f32::consts::PI * hz / (2.0 * s.rate));
        if voice.begun == 0 {
            voice.tuned[side] = *tuned;
        }
    }
    tuned
}

/// Two voices' filters, as they go through a chunk: lanes 0 and 1 are the
/// first voice's left and right, 2 and 3 the second's.
struct Filter {
    tuned: Four,
    tuning: Four,
    gain: Four,
    slope: Four,
    held: [Four; 5],
}

impl Filter {
    fn new() -> Filter {
        let none = [0.0; 4];
        Filter { tuned: [0.1; 4], tuning: none, gain: none, slope: none, held: [none; 5] }
    }

    fn take(&mut self, voice: &mut Voice, at: usize, tuned: [f32; 2], gain: f32, frames: usize) {
        let part = 0.5 / frames as f32;
        for side in 0..2 {
            let lane = at * 2 + side;
            self.tuned[lane] = voice.tuned[side];
            self.tuning[lane] = (tuned[side] - voice.tuned[side]) * part;
            self.gain[lane] = voice.was;
            self.slope[lane] = (gain - voice.was) * part;
            for (held, own) in self.held.iter_mut().zip(voice.ladder[side]) {
                held[lane] = own;
            }
        }
        voice.tuned = tuned;
        voice.was = gain;
    }

    fn give(&self, voice: &mut Voice, at: usize) {
        for side in 0..2 {
            for (own, held) in voice.ladder[side].iter_mut().zip(self.held) {
                let x = held[at * 2 + side];
                // What is not a number is let go of, and so is what runs off.
                *own = if abs(x) < 30.0 { x } else { 0.0 };
            }
        }
    }
}

fn load(x: &[f32; 4]) -> v128 {
    f32x4(x[0], x[1], x[2], x[3])
}

fn store(x: v128) -> [f32; 4] {
    [
        f32x4_extract_lane::<0>(x),
        f32x4_extract_lane::<1>(x),
        f32x4_extract_lane::<2>(x),
        f32x4_extract_lane::<3>(x),
    ]
}

/// How much is left of `x` once it is bent as a transistor pair bends it: its
/// hyperbolic tangent over itself, as what goes over a line and under it.
#[inline(always)]
fn bent(x: v128) -> (v128, v128) {
    let c = f32x4_splat;
    let a = f32x4_mul(x, x);
    let over = f32x4_add(f32x4_mul(f32x4_add(a, c(105.0)), a), c(945.0));
    let under = f32x4_add(f32x4_mul(f32x4_add(f32x4_mul(a, c(15.0)), c(420.0)), a), c(945.0));
    (over, under)
}

/// One over `a` and one over `b`, for the price of one division.
#[inline(always)]
fn under_one(a: v128, b: v128) -> (v128, v128) {
    let both = f32x4_div(f32x4_splat(1.0), f32x4_mul(a, b));
    (f32x4_mul(both, b), f32x4_mul(both, a))
}

/// What a ladder holds from one sample to the next: its coefficient, its
/// loudness, its four stages and what it last took in.
#[derive(Clone, Copy)]
struct Rung {
    f: v128,
    gain: v128,
    held: [v128; 4],
    last: v128,
}

/// One sample of a ladder: four one-pole stages in a row, each bent, and the
/// last fed back to the first with no delay in the loop (the equations are
/// solved for each sample, with the bend of the sample before; after Teemu
/// Voipio).
#[inline(always)]
fn climb(rung: &mut Rung, x: v128, tuning: v128, slope: v128, into: v128, back: v128) -> v128 {
    let (add, sub, mul) = (f32x4_add, f32x4_sub, f32x4_mul);
    let f = add(rung.f, tuning);
    let gain = add(rung.gain, slope);
    let [a, b, c, d] = rung.held;
    let x = mul(x, into);
    let between = mul(f32x4_splat(0.5), add(x, rung.last));
    let (n0, d0) = bent(sub(between, mul(back, d)));
    let ((n1, d1), (n2, d2), (n3, d3), (n4, d4)) = (bent(a), bent(b), bent(c), bent(d));
    // Each stage gives y = t (s + f x) / (1 + f t), where t = n / d is its
    // bend: g is what it holds counts for, and f g what comes in.
    let (i1, i2) = under_one(add(d1, mul(f, n1)), add(d2, mul(f, n2)));
    let (i3, i4) = under_one(add(d3, mul(f, n3)), add(d4, mul(f, n4)));
    let (g1, g2, g3, g4) = (mul(n1, i1), mul(n2, i2), mul(n3, i3), mul(d4, i4));
    // The last stage from what all four hold, then with the feedback.
    let (f1, f2, f3, f4) = (mul(f, g1), mul(f, g2), mul(f, g3), mul(f, g4));
    let kept = add(mul(g3, c), mul(f3, add(mul(g2, b), mul(f2, mul(g1, a)))));
    let kept = add(mul(f4, kept), mul(g4, d));
    let through = mul(mul(mul(f1, f2), mul(f3, f4)), n0);
    let (i0, whole) = under_one(d0, add(d0, mul(back, through)));
    let y4 = mul(add(mul(kept, d0), mul(through, x)), whole);
    let x0 = mul(mul(n0, i0), sub(x, mul(back, y4)));
    let y1 = mul(g1, add(a, mul(f, x0)));
    let y2 = mul(g2, add(b, mul(f, y1)));
    let y3 = mul(g3, add(c, mul(f, y2)));
    let y5 = mul(mul(n4, i4), add(d, mul(f, y3)));
    let twice = add(f, f);
    let held = [
        add(a, mul(twice, sub(x0, y1))),
        add(b, mul(twice, sub(y1, y2))),
        add(c, mul(twice, sub(y2, y3))),
        add(d, mul(twice, sub(y3, y5))),
    ];
    *rung = Rung { f, gain, held, last: x };
    mul(y4, gain)
}

/// `N` pairs of voices through their ladders, added to `mix`. Two pairs at
/// once take little longer than one: each waits for its own last sample.
#[inline(never)]
fn ladder<const N: usize>(filters: &mut [Filter; N], pairs: &[[v128; TWICE]; N], shared: &Shared, mix: &mut [v128]) {
    let (into, back) = (f32x4_splat(shared.into), f32x4_splat(shared.back));
    let mut rungs: [Rung; N] = core::array::from_fn(|n| {
        let [a, b, c, d, last] = filters[n].held.map(|x| load(&x));
        Rung { f: load(&filters[n].tuned), gain: load(&filters[n].gain), held: [a, b, c, d], last }
    });
    let tuning: [v128; N] = core::array::from_fn(|n| load(&filters[n].tuning));
    let slope: [v128; N] = core::array::from_fn(|n| load(&filters[n].slope));
    for (i, mix) in mix.iter_mut().enumerate() {
        for n in 0..N {
            *mix = f32x4_add(*mix, climb(&mut rungs[n], pairs[n][i], tuning[n], slope[n], into, back));
        }
    }
    for (filter, rung) in filters.iter_mut().zip(rungs) {
        let [a, b, c, d] = rung.held;
        filter.held = [a, b, c, d, rung.last].map(store);
    }
}

/// Four of a voice's oscillators, with the waves they are made of and no
/// others.
#[inline(never)]
fn oscillate(voice: &mut Voice, four: usize, step: &[f32; LANES], shape: &[Four; 4], width: f32, pair: &mut [v128], at: usize) {
    let [sine, triangle, saw, square] = shape.map(|part| part.iter().any(|x| *x > 0.0));
    match (sine, triangle, saw, square) {
        (false, false, true, false) => waves::<false, false, true, false>(voice, four, step, shape, width, pair, at),
        (false, false, true, true) => waves::<false, false, true, true>(voice, four, step, shape, width, pair, at),
        (false, true, true, false) => waves::<false, true, true, false>(voice, four, step, shape, width, pair, at),
        (false, true, true, true) => waves::<false, true, true, true>(voice, four, step, shape, width, pair, at),
        (_, _, false, false) => waves::<true, true, false, false>(voice, four, step, shape, width, pair, at),
        _ => waves::<true, true, true, true>(voice, four, step, shape, width, pair, at),
    }
}

/// Four of a voice's oscillators, added to its lanes of `pair`.
///
/// A saw jumps, and a jump between two samples sounds as tones that are not
/// there. So each jump is the integral of a cubic B-spline, four samples wide,
/// and each corner of the triangle the integral of that. At twice the rate
/// what folds back is far below what is heard.
#[inline(always)]
fn waves<const SINE: bool, const TRIANGLE: bool, const SAW: bool, const SQUARE: bool>(
    voice: &mut Voice,
    four: usize,
    step: &[f32; LANES],
    shape: &[Four; 4],
    width: f32,
    pair: &mut [v128],
    at: usize,
) {
    let (add, sub, mul) = (f32x4_add, f32x4_sub, f32x4_mul);
    let c = f32x4_splat;
    let lanes = four * 4..four * 4 + 4;
    let lane = |x: &[f32]| f32x4(x[four * 4], x[four * 4 + 1], x[four * 4 + 2], x[four * 4 + 3]);
    let turn = 4_294_967_296.0;
    let step = lane(step);
    let steps = store(mul(step, c(turn)));
    let steps = u32x4(steps[0] as u32, steps[1] as u32, steps[2] as u32, steps[3] as u32);
    let near = f32x4_div(c(1.0), step);
    let ph = &voice.phase[lanes.clone()];
    let mut phase = u32x4(ph[0], ph[1], ph[2], ph[3]);
    let shift = u32x4_splat((width * turn) as u32);
    let (sines, triangles) = (load(&shape[0]), load(&shape[1]));
    let (saws, squares) = (load(&shape[2]), load(&shape[3]));
    let (to_left, to_right) = (lane(&voice.gain[0]), lane(&voice.gain[1]));
    let corner = mul(step, c(8.0));
    let turns = |phase: v128| mul(f32x4_convert_i32x4(u32x4_shr(phase, 8)), c(1.0 / 16_777_216.0));
    let zero = c(0.0);
    for out in pair.iter_mut() {
        let p = turns(phase);
        let mut sum = zero;
        if SAW {
            sum = mul(saws, saw(p, near));
        }
        if SQUARE {
            sum = sub(sum, mul(squares, saw(turns(i32x4_sub(phase, shift)), near)));
        }
        if SINE || TRIANGLE {
            // Both are the same in the second half, upside down.
            let from_middle = sub(p, c(0.5));
            let sign = v128_and(from_middle, c(-0.0));
            let b = sub(c(0.25), f32x4_abs(sub(f32x4_abs(from_middle), c(0.25))));
            let mut upside = zero;
            if TRIANGLE {
                let away = mul(sub(c(0.25), b), near);
                upside = mul(b, c(4.0));
                if v128_any_true(f32x4_lt(away, c(2.0))) {
                    upside = sub(upside, mul(corner, rounded(away)));
                }
                upside = mul(triangles, upside);
            }
            if SINE {
                let x = mul(b, c(core::f32::consts::TAU));
                let x2 = mul(x, x);
                let poly = add(c(-1.0 / 5040.0), mul(x2, c(1.0 / 362_880.0)));
                let poly = add(c(1.0 / 120.0), mul(x2, poly));
                let poly = add(c(-1.0 / 6.0), mul(x2, poly));
                upside = add(upside, mul(sines, mul(x, add(c(1.0), mul(x2, poly)))));
            }
            sum = sub(sum, v128_xor(upside, sign));
        }
        let (l, r) = (mul(sum, to_left), mul(sum, to_right));
        // [l0+l2, l1+l3, r0+r2, r1+r3], then the pairs.
        let pairs = add(i32x4_shuffle::<0, 1, 4, 5>(l, r), i32x4_shuffle::<2, 3, 6, 7>(l, r));
        let both = add(i32x4_shuffle::<0, 2, 0, 2>(pairs, pairs), i32x4_shuffle::<1, 3, 1, 3>(pairs, pairs));
        let both = if at == 0 {
            i32x4_shuffle::<0, 1, 4, 5>(both, zero)
        } else {
            i32x4_shuffle::<4, 5, 0, 1>(both, zero)
        };
        *out = add(*out, both);
        phase = i32x4_add(phase, steps);
    }
    let phases = [
        u32x4_extract_lane::<0>(phase),
        u32x4_extract_lane::<1>(phase),
        u32x4_extract_lane::<2>(phase),
        u32x4_extract_lane::<3>(phase),
    ];
    voice.phase[lanes].copy_from_slice(&phases);
}

/// A saw that falls from 1 to -1 in a turn, its jump made smooth over two
/// samples on each side. `near` is samples in a turn.
#[inline(always)]
fn saw(p: v128, near: v128) -> v128 {
    let (add, sub, mul) = (f32x4_add, f32x4_sub, f32x4_mul);
    let c = f32x4_splat;
    let plain = sub(c(1.0), add(p, p));
    let after = f32x4_lt(p, c(0.5));
    let a = mul(f32x4_pmin(p, sub(c(1.0), p)), near);
    if !v128_any_true(f32x4_lt(a, c(2.0))) {
        // No jump is near, which for most notes is most of the time.
        return plain;
    }
    // What the smooth jump lacks: a quartic for the first sample, another for
    // the second, nothing beyond.
    let a2 = mul(a, a);
    let first = add(sub(c(0.5), mul(a, c(2.0 / 3.0))), mul(mul(a2, a), sub(c(1.0 / 3.0), mul(a, c(0.125)))));
    let u = f32x4_pmax(sub(c(2.0), a), c(0.0));
    let u2 = mul(u, u);
    let second = mul(mul(u2, u2), c(1.0 / 24.0));
    let lack = v128_bitselect(first, second, f32x4_lt(a, c(1.0)));
    let twice = add(lack, lack);
    let signed = v128_bitselect(f32x4_neg(twice), twice, after);
    add(plain, signed)
}

/// How much a corner is rounded, `a` samples away from it.
#[inline(always)]
fn rounded(a: v128) -> v128 {
    let (add, sub, mul) = (f32x4_add, f32x4_sub, f32x4_mul);
    let c = f32x4_splat;
    let a2 = mul(a, a);
    let inner = mul(a2, add(c(1.0 / 3.0), mul(a2, sub(mul(a, c(1.0 / 40.0)), c(1.0 / 12.0)))));
    let first = add(sub(c(7.0 / 30.0), mul(a, c(0.5))), inner);
    let u = f32x4_pmax(sub(c(2.0), a), c(0.0));
    let u2 = mul(u, u);
    let second = mul(mul(mul(u2, u2), u), c(1.0 / 120.0));
    v128_bitselect(first, second, f32x4_lt(a, c(1.0)))
}

/// White noise for the chunk, the same on both sides as far as `spread` is 0.
#[inline(never)]
fn hiss(hiss: &mut [[f32; TWICE]; 2], dice: &mut u32, level: f32, spread: f32) {
    let [left, right] = hiss;
    let mut roll = || {
        *dice = dice.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        *dice as i32 as f32 * (level / 2_147_483_648.0)
    };
    for (left, right) in left.iter_mut().zip(right.iter_mut()) {
        let (a, b) = (roll(), roll());
        *left = a;
        *right = a + (b - a) * spread;
    }
}

fn add_hiss(pair: &mut [v128], hiss: &[[f32; TWICE]; 2], at: usize) {
    for (i, out) in pair.iter_mut().enumerate() {
        let (l, r) = (hiss[0][i], hiss[1][i]);
        let both = if at == 0 { f32x4(l, r, 0.0, 0.0) } else { f32x4(0.0, 0.0, l, r) };
        *out = f32x4_add(*out, both);
    }
}

/// From twice the rate to the sample rate: every other sample of a filter that
/// leaves nothing above half of it (15 frames, 0.3 ms, late).
#[inline(never)]
fn down(even: &[f32; TAPS + CHUNK], odd: &[f32; TAPS + CHUNK], out: &mut [f32]) {
    for (i, out) in out.iter_mut().enumerate() {
        let past = &odd[i + 1..i + 1 + TAPS];
        let mut sum = f32x4_splat(0.0);
        for (x, h) in past.as_chunks::<4>().0.iter().zip(HALF.as_chunks::<4>().0) {
            sum = f32x4_add(sum, f32x4_mul(load(x), load(h)));
        }
        let [a, b, c, d] = store(sum);
        *out = 0.5 * even[i + TAPS - 15] + a + b + c + d;
    }
}

/// The taps of that filter that are not zero or a half: a sinc in a Kaiser
/// window.
static HALF: [f32; TAPS] = {
    const fn bessel(quarter_square: f64) -> f64 {
        let (mut term, mut sum, mut n) = (1.0, 1.0, 1.0);
        while n < 30.0 {
            term *= quarter_square / (n * n);
            sum += term;
            n += 1.0;
        }
        sum
    }
    let mut taps = [0.0f64; TAPS];
    let (mut j, mut sum) = (0, 0.0);
    while j < TAPS {
        let away = 2.0 * j as f64 - 31.0;
        let sign = if (j as i32 - 15) % 2 == 0 { 1.0 } else { -1.0 };
        let sign = if away < 0.0 { sign } else { -sign };
        let edge = away / 32.0;
        let window = bessel(7.5 * 7.5 * (1.0 - edge * edge) / 4.0);
        taps[j] = sign * window / (if away < 0.0 { -away } else { away });
        sum += taps[j];
        j += 1;
    }
    let mut table = [0.0; TAPS];
    j = 0;
    while j < TAPS {
        table[j] = (taps[j] / sum * 0.5) as f32;
        j += 1;
    }
    table
};

/// A number that looks like chance and is the same for the same `seed`.
fn scatter(seed: u32) -> u32 {
    let mut x = seed.wrapping_mul(0x9e37_79b9) ^ 0x5bf0_3635;
    x = (x ^ x >> 15).wrapping_mul(0x2c1b_3c6d);
    x = (x ^ x >> 12).wrapping_mul(0x297a_2d39);
    x ^ x >> 15
}

/// The same from -1 to 1, one for each `what` of a voice.
fn odds(voice: u32, what: u32) -> f32 {
    scatter(voice.wrapping_mul(64) + 32 + what) as i32 as f32 / 2_147_483_648.0
}

/// 2 to the power `x`, to 0.001%.
fn exp2(x: f32) -> f32 {
    let x = x.clamp(-120.0, 120.0);
    let whole = if x < 0.0 { x as i32 - 1 } else { x as i32 };
    let f = x - whole as f32;
    let part = 1.0
        + f * (0.693_147_2
            + f * (0.240_226_5 + f * (0.055_504_1 + f * (0.009_618_1 + f * 0.001_339_9))));
    part * f32::from_bits(((whole + 127) as u32) << 23)
}

/// The logarithm of `x` to the base 2, for x of 1 and up, to 0.003.
fn log2(x: f32) -> f32 {
    let bits = x.to_bits();
    let whole = (bits >> 23) as i32 - 127;
    let m = f32::from_bits(bits & 0x007f_ffff | 0x3f80_0000);
    whole as f32 + (-1.7196 + m * (2.4425 + m * (-0.8545 + m * 0.1319)))
}

/// Tangent of `x` radians from 0 to 1.42, to 0.01%.
fn tan(x: f32) -> f32 {
    let x2 = x * x;
    x * (945.0 + x2 * (x2 - 105.0)) / (945.0 + x2 * (15.0 * x2 - 420.0))
}
