// Plays a recorded instrument: many recordings of it, chosen by key, by how
// hard a key is hit and by whose turn it is. The recordings are read where
// they lie in the kind's memory and decoded while they play, so an
// instrument is ready the moment it is there. README.md has the format.

use core::arch::wasm32::*;

/// Notes that can sound at once.
const VOICES: usize = 64;
/// With this many sounding, the quietest fades, so that there is room for
/// the next one without cutting any off.
const CROWDED: usize = 56;
/// A voice below this is silent and free (-80 dB).
const SILENCE: f32 = 1.0e-4;
/// Frames rendered at a time: how often a voice's loudness is worked out.
const CHUNK: usize = 32;
/// Samples a slice holds, for one channel, in eight bytes.
const SLICE: usize = 20;
/// Samples each output sample is made of.
const TAPS: usize = 8;
/// Samples before the one a voice is at that its filter needs.
const BEFORE: usize = 3;
/// Samples a voice keeps from one chunk to the next, at most.
const KEPT: usize = TAPS + SLICE + 4;
/// The most a recording is sped up.
const FASTEST: f64 = 8.0;
/// Room for what one chunk reads.
const ROOM: usize = CHUNK * FASTEST as usize + KEPT + SLICE;
/// Seconds in which a voice that is in the way goes, and one that another
/// cuts off (an open hi-hat that closes).
const GIVES_WAY: f32 = 0.005;
const CUT: f32 = 0.04;

const HEAD: usize = 48;
const ZONE: usize = 24;
const SAMPLE: usize = 24;

// What a voice does.
const IDLE: u32 = 0;
const PLAYING: u32 = 1;
const RELEASING: u32 = 2;
/// Its recording is over and its key or the pedal still holds it: it is heard
/// again when they let go, in the sound the instrument makes then.
const ENDED: u32 = 3;
/// A recording with more to decode.
const GOES_ON: u32 = u32::MAX;
/// Semitones a recording is stretched beyond the keys it is for.
const STRETCH: u32 = 7;

/// The decoder of one channel: the last four samples, and how much each
/// counts for the next.
#[derive(Clone, Copy, Default)]
struct Lms {
    history: [i32; 4],
    weights: [i32; 4],
    /// The last sample played: what lies on top of it is stored.
    last: f32,
}

const START: Lms = Lms {
    history: [0; 4],
    weights: [0, 0, -(1 << 13), 1 << 14],
    last: 0.0,
};

#[derive(Clone, Copy)]
pub struct Voice {
    stage: u32,
    key: u32,
    channel: u32,
    /// The key is down; or it is up and the pedal holds the note.
    down: u32,
    held: u32,
    /// Plays to its end whatever the key does.
    once: u32,
    /// The sound of a key let go: no key stops it.
    after: u32,
    group: u32,
    sample: u32,
    /// The order in which voices started.
    started: u32,
    velocity: f32,
    /// Where its data starts, its channels, and slices to a channel.
    data: u32,
    channels: u32,
    slices: u32,
    /// The slice that comes next, and the loop (none when both are 0).
    slice: u32,
    loop_start: u32,
    loop_end: u32,
    lms: [Lms; 2],
    /// How much of a sample is in the next one already.
    lean: f32,
    /// The decoder as it was at the start of the loop.
    again: [Lms; 2],
    /// Samples decoded and not yet played, and where in them the voice is.
    kept: [[f32; KEPT]; 2],
    have: u32,
    /// How many of them are the recording's, once it has ended: the rest is
    /// silence. [`GOES_ON`] before.
    ends: u32,
    at: f64,
    step: f64,
    /// Loudness on each side, from the recording and the velocity.
    gain: [f32; 2],
    /// The envelope, what it is multiplied with in a second once the key is
    /// let go, and what a loop loses in a second.
    level: f32,
    rise: f32,
    release: f32,
    fall: f32,
    looped: u32,
    /// Seconds it has sounded.
    time: f32,
    /// The loudness the last chunk ended with.
    was: [f32; 2],
}

pub struct State {
    voices: [Voice; VOICES],
    /// Which voices are not idle, a bit for each: they lie far apart, and
    /// most of the time only a few of them sound.
    sounding: u64,
    started: u32,
    /// Whose turn it is among recordings of the same hit, by key.
    turns: [u8; 128],
    /// What tells the instrument from any other, and its [`Sound::keys`],
    /// which all its zones are read for.
    sound: u64,
    keys: Option<(u32, u32)>,
    pedal: u32,
    tone: f32,
    low: [f32; 2],
    mix: [[f32; CHUNK]; 2],
    room: [[f32; ROOM]; 2],
}

/// The instrument in `bytes`: its zones and samples, each (start, count).
#[derive(Clone, Copy)]
struct Sound {
    zones: (usize, usize),
    samples: (usize, usize),
    gain: f32,
    id: u64,
    /// The lowest and highest key it was recorded for; none for a kit, whose
    /// recordings are each for a key of their own.
    keys: Option<(u32, u32)>,
}

fn word(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 4) {
        Some(b) => u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        None => 0,
    }
}

fn half(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 2) {
        Some(b) => u16::from_le_bytes([b[0], b[1]]) as u32,
        None => 0,
    }
}

fn signed(bytes: &[u8], at: usize) -> f32 {
    half(bytes, at) as u16 as i16 as f32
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

/// The factor `db` decibels are.
fn gain_of(db: f32) -> f32 {
    exp2(db * 0.166_096_4)
}

fn sound(bytes: &[u8]) -> Option<Sound> {
    if bytes.get(0..8)? != b"OJSOUND1" {
        return None;
    }
    let table = |at: usize, size: usize| {
        let (start, count) = (word(bytes, at) as usize, word(bytes, at + 4) as usize);
        let end = count.checked_mul(size)?.checked_add(start)?;
        (start >= HEAD && end <= bytes.len()).then_some((start, count))
    };
    Some(Sound {
        zones: table(8, ZONE)?,
        keys: None,
        samples: table(16, SAMPLE)?,
        id: word(bytes, 24) as u64 | (word(bytes, 28) as u64) << 32 | 1,
        gain: gain_of(signed(bytes, 32) * 0.1),
    })
}

/// The keys the zones from `start` on were recorded for ([`Sound::keys`]).
fn keys_of(bytes: &[u8], (start, count): (usize, usize)) -> Option<(u32, u32)> {
    let (mut low, mut high, mut spread) = (127, 0, false);
    for z in bytes[start..][..count * ZONE].as_chunks::<ZONE>().0 {
        if z[20] != 1 {
            low = low.min(z[0]);
            high = high.max(z[1]);
            spread |= z[1] > z[0];
        }
    }
    (spread && low <= high && high < 128).then_some((low as u32, high as u32))
}

/// The voices whose bit is set in `which`, first to last.
fn each(mut which: u64) -> impl Iterator<Item = usize> {
    core::iter::from_fn(move || {
        let voice = (which != 0).then_some(which.trailing_zeros() as usize)?;
        which &= which - 1;
        Some(voice)
    })
}

/// The key whose recording `key` plays, and the key it sounds as. A key a
/// little outside the instrument stretches its last recording, one further
/// out plays the nearest octave of it: no key is silent.
fn within(keys: Option<(u32, u32)>, key: u32) -> (u32, u32) {
    let Some((low, high)) = keys else {
        return (key, key);
    };
    let mut sounds = key;
    while sounds + STRETCH < low {
        sounds += 12;
    }
    while sounds > high + STRETCH {
        sounds -= 12;
    }
    (sounds.clamp(low, high), sounds)
}

/// The knobs, once a block.
struct Knobs {
    rate: f32,
    transpose: f32,
    touch: f32,
    attack: f32,
    release: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let events = p.events(IN_NOTES);
    let pedal = (p.value(IN_PEDAL) >= 0.5) as u32;
    let wide = p.channels(OUT_AUDIO);
    // Nothing sounds and nothing starts: silence, for next to no work.
    if events.is_empty() && state.sounding == 0 {
        state.pedal = pedal;
        state.low = [0.0; 2];
        for channel in 0..wide {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    }
    let bytes = p.bytes(IN_SOUND);
    let mut found = sound(bytes);
    // Voices of another instrument read what is no longer there: they stop.
    let id = found.map_or(0, |s| s.id);
    if id != state.sound {
        state.sound = id;
        state.keys = found.and_then(|s| keys_of(bytes, s.zones));
        for i in each(state.sounding) {
            state.voices[i].stage = IDLE;
        }
        state.sounding = 0;
    }
    if let Some(sound) = &mut found {
        sound.keys = state.keys;
    }
    let knobs = Knobs {
        rate: p.sample_rate,
        transpose: p.value(IN_TRANSPOSE),
        touch: p.value(IN_TOUCH),
        attack: p.value(IN_ATTACK),
        release: p.value(IN_RELEASE),
    };
    if state.pedal == 1 && pedal == 0 {
        for i in each(state.sounding) {
            let v = &state.voices[i];
            if (v.stage == PLAYING || v.stage == ENDED) && v.held == 1 {
                let (key, channel) = (v.key, v.channel);
                let_go(state, bytes, found, &knobs, key, channel);
            }
        }
    }
    state.pedal = pedal;
    let bend = exp2(p.value(IN_BEND) * p.value(IN_RANGE) / 12.0) as f64;
    let level = p.value(IN_LEVEL) * found.map_or(1.0, |s| s.gain);
    // Below 800 Hz one way and above it the other, 12 dB at most.
    let tone = p.value(IN_TONE);
    let split = 1.0 - exp2(-800.0 * core::f32::consts::TAU / p.sample_rate * 1.442_695);
    let mut next = 0;
    let mut from = 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                hear(state, bytes, found, &knobs, note);
            }
            next += 1;
        }
        let mut to = (from + CHUNK).min(p.frames);
        if next < events.len() {
            to = to.min(events[next].frame as usize);
        }
        let frames = to - from;
        state.mix = [[0.0; CHUNK]; 2];
        for i in each(state.sounding) {
            let voice = &mut state.voices[i];
            play(voice, bytes, &mut state.room, &mut state.mix, frames, bend, level, knobs.rate);
            if voice.stage == IDLE {
                state.sounding &= !(1 << i);
            }
        }
        state.tone += (tone - state.tone) * 0.1;
        if abs(state.tone) > 1.0e-3 {
            let (low, high) = (gain_of(-12.0 * state.tone), gain_of(12.0 * state.tone));
            for (mix, held) in state.mix.iter_mut().zip(state.low.iter_mut()) {
                for x in mix[..frames].iter_mut() {
                    *held += (*x - *held) * split;
                    *x = *held * low.min(1.0) + (*x - *held) * high.min(1.0);
                }
            }
        }
        let [left, right] = &state.mix;
        if wide == 2 {
            p.output_channel(OUT_AUDIO, 0)[from..to].copy_from_slice(&left[..frames]);
            p.output_channel(OUT_AUDIO, 1)[from..to].copy_from_slice(&right[..frames]);
        } else {
            let out = &mut p.output(OUT_AUDIO)[from..to];
            for ((out, l), r) in out.iter_mut().zip(left).zip(right) {
                *out = (l + r) * 0.5;
            }
        }
        from = to;
    }
}

/// A key goes down or up.
fn hear(state: &mut State, bytes: &[u8], found: Option<Sound>, knobs: &Knobs, note: Note) {
    let (key, channel) = (note.key as u32 & 127, note.channel as u32);
    if !note.on || note.velocity <= 0.0 {
        let mut down = false;
        for i in each(state.sounding) {
            let voice = &mut state.voices[i];
            let sounds = voice.stage == PLAYING || voice.stage == ENDED;
            if sounds && voice.down == 1 && voice.key == key && voice.channel == channel {
                voice.down = 0;
                voice.held = state.pedal;
                down = true;
            }
        }
        if down && state.pedal == 0 {
            let_go(state, bytes, found, knobs, key, channel);
        }
        return;
    }
    // A string struck again stops sounding as it did. What plays to its end
    // rings on.
    for i in each(state.sounding) {
        let voice = &mut state.voices[i];
        let same = voice.key == key && voice.channel == channel;
        if voice.stage == ENDED && same {
            voice.stage = IDLE;
            state.sounding &= !(1 << i);
        }
        if voice.stage == PLAYING && same && voice.once == 0 && voice.after == 0 {
            voice.stage = RELEASING;
            voice.release = voice.release.min(0.15);
            voice.down = 0;
            voice.held = 0;
        }
    }
    let velocity = if knobs.touch == 1.0 {
        note.velocity * 127.0
    } else {
        100.0 + (note.velocity * 127.0 - 100.0) * knobs.touch
    };
    let velocity = velocity.clamp(1.0, 127.0);
    let turn = state.turns[key as usize];
    state.turns[key as usize] = turn.wrapping_add(1);
    start(state, bytes, found, knobs, (key, channel), velocity, turn, None);
}

/// The key and the pedal let a note go: it dies away, with the sound the
/// instrument makes then.
fn let_go(state: &mut State, bytes: &[u8], found: Option<Sound>, knobs: &Knobs, key: u32, channel: u32) {
    let mut went = None;
    for i in each(state.sounding) {
        let voice = &mut state.voices[i];
        let its = voice.key == key && voice.channel == channel && voice.after == 0;
        let sounds = voice.stage == PLAYING || voice.stage == ENDED;
        if sounds && its && voice.down == 0 {
            voice.held = 0;
            if voice.once == 0 {
                if voice.stage == ENDED {
                    voice.stage = IDLE;
                    state.sounding &= !(1 << i);
                } else {
                    voice.stage = RELEASING;
                }
                went = Some((voice.velocity, voice.time));
            }
        }
    }
    if let Some((velocity, time)) = went {
        let turn = state.turns[key as usize];
        start(state, bytes, found, knobs, (key, channel), velocity, turn, Some(time));
    }
}

/// Start a voice for every zone the note falls in. `after` says the note was
/// let go, that many seconds after it began.
#[allow(clippy::too_many_arguments)]
fn start(
    state: &mut State,
    bytes: &[u8],
    found: Option<Sound>,
    knobs: &Knobs,
    (key, channel): (u32, u32),
    velocity: f32,
    turn: u8,
    after: Option<f32>,
) {
    let Some(sound) = found else { return };
    let hit = velocity as u8;
    let (from, sounds) = within(sound.keys, key);
    let from = from as u8;
    for index in 0..sound.zones.1 {
        let Some(z) = bytes.get(sound.zones.0 + index * ZONE..).and_then(|z| z.get(..ZONE)) else {
            return;
        };
        let turns = z[5].max(1);
        if from < z[0]
            || from > z[1]
            || hit < z[2]
            || hit > z[3]
            || turn % turns != z[4]
            || (z[20] == 1) != after.is_some()
        {
            continue;
        }
        let sample = half(z, 8) as usize;
        if sample >= sound.samples.1 {
            continue;
        }
        let s = &bytes[sound.samples.0 + sample * SAMPLE..][..SAMPLE];
        let (data, frames) = (word(s, 0), word(s, 4));
        let (loop_start, loop_end) = (word(s, 8), word(s, 12));
        let channels = (s[20] as u32).clamp(1, 2);
        let slices = frames.div_ceil(SLICE as u32);
        let end = data as u64 + slices as u64 * channels as u64 * 8;
        if frames == 0 || end > bytes.len() as u64 || loop_end > slices || loop_start > loop_end {
            continue;
        }
        // An open hi-hat goes when it is closed.
        if z[7] != 0 {
            for i in each(state.sounding) {
                let voice = &mut state.voices[i];
                if voice.stage != ENDED && voice.group == z[7] as u32 && voice.started < state.started {
                    voice.stage = RELEASING;
                    voice.release = CUT;
                }
            }
        }
        // Loudness goes with the logarithm of the velocity, as it is heard.
        let place = |v: f32| log2(v + 6.0);
        let (soft, hard) = (place(z[2] as f32), place(z[3] as f32));
        let between = (place(velocity) - soft) / (hard - soft).max(0.01);
        let mut loud = signed(z, 12) + (signed(z, 14) - signed(z, 12)) * between.clamp(0.0, 1.0);
        loud *= 0.1;
        if let Some(time) = after {
            loud -= signed(z, 18) * 0.01 * time;
            if loud < -80.0 {
                continue;
            }
        }
        let gain = gain_of(loud);
        let pan = (z[22] as i8 as f32 / 100.0).clamp(-1.0, 1.0);
        let track = z[21] as f32 / 100.0;
        let semitones = (sounds as f32 - signed(z, 10) / 100.0) * track + knobs.transpose;
        let step = exp2(semitones / 12.0) as f64 * word(s, 16) as f64 / knobs.rate as f64;
        let slot = free(&mut state.voices, state.sounding);
        state.sounding |= 1 << slot;
        state.started += 1;
        let voice = &mut state.voices[slot];
        voice.stage = PLAYING;
        voice.key = key;
        voice.channel = channel;
        voice.down = after.is_none() as u32;
        voice.held = 0;
        voice.once = (z[23] == 1) as u32;
        voice.after = after.is_some() as u32;
        voice.group = z[6] as u32;
        voice.sample = sample as u32;
        voice.started = state.started;
        voice.velocity = velocity;
        voice.data = data;
        voice.channels = channels;
        voice.slices = slices;
        voice.slice = 0;
        voice.loop_start = loop_start;
        voice.loop_end = loop_end;
        voice.lms = [START; 2];
        voice.lean = s[21] as f32 * 0.01;
        voice.again = [START; 2];
        voice.kept = [[0.0; KEPT]; 2];
        voice.have = BEFORE as u32;
        voice.ends = GOES_ON;
        voice.at = 0.0;
        voice.step = step;
        voice.gain = [gain * (1.0 - pan).min(1.0), gain * (1.0 + pan).min(1.0)];
        let attack = if after.is_some() { 0.0 } else { knobs.attack };
        voice.rise = 1.0 / (attack * knobs.rate).max(1.0);
        voice.level = if voice.rise < 1.0 { 0.0 } else { 1.0 };
        voice.was = [f32::NAN; 2];
        voice.release = half(z, 16) as f32 * 0.001 * knobs.release;
        voice.fall = half(s, 22) as f32 * 0.01;
        voice.looped = 0;
        voice.time = 0.0;
        // More than a few of one recording at once only muddies it.
        let (mut same, mut oldest) = (0, slot);
        for i in each(state.sounding) {
            let other = &state.voices[i];
            if other.stage == PLAYING && other.key == key && other.once == 1 {
                same += 1;
                if other.started < state.voices[oldest].started {
                    oldest = i;
                }
            }
        }
        if same > 6 && oldest != slot {
            state.voices[oldest].stage = RELEASING;
            state.voices[oldest].release = CUT;
        }
    }
}

/// A place for a new voice. When it gets crowded the quietest voice goes.
fn free(voices: &mut [Voice; VOICES], sounding: u64) -> usize {
    if (sounding.count_ones() as usize) < CROWDED {
        return sounding.trailing_ones() as usize;
    }
    let loud = |v: &Voice| v.level * v.gain[0].max(v.gain[1]) * if v.stage == RELEASING { 0.25 } else { 1.0 };
    let empty = |v: &Voice| v.stage == IDLE || v.stage == ENDED;
    let sounding = voices.iter().filter(|v| !empty(v)).count();
    if sounding >= CROWDED {
        let mut quietest: Option<usize> = None;
        for (i, v) in voices.iter().enumerate() {
            let going = v.stage == RELEASING && v.release <= GIVES_WAY;
            if !empty(v) && !going && quietest.is_none_or(|q| loud(v) < loud(&voices[q])) {
                quietest = Some(i);
            }
        }
        if let Some(q) = quietest {
            voices[q].stage = RELEASING;
            voices[q].release = GIVES_WAY;
        }
    }
    let mut best = 0;
    for (i, v) in voices.iter().enumerate() {
        if v.stage == IDLE {
            return i;
        }
        if empty(&voices[best]) {
            continue;
        }
        if empty(v) || loud(v) < loud(&voices[best]) {
            best = i;
        }
    }
    best
}

/// Add a chunk of one voice to `mix`.
#[allow(clippy::too_many_arguments)]
fn play(
    voice: &mut Voice,
    bytes: &[u8],
    room: &mut [[f32; ROOM]; 2],
    mix: &mut [[f32; CHUNK]; 2],
    frames: usize,
    bend: f64,
    level: f32,
    rate: f32,
) {
    if voice.stage == ENDED {
        voice.time += frames as f32 / rate;
        return;
    }
    let step = (voice.step * bend).min(FASTEST);
    let channels = voice.channels as usize;
    // What this chunk reads: what was kept, and as many slices as it takes.
    let reach = voice.at + step * frames as f64;
    let need = reach as usize + TAPS;
    let mut have = voice.have as usize;
    for c in 0..channels {
        room[c][..have].copy_from_slice(&voice.kept[c][..have]);
    }
    while have < need {
        if voice.loop_end > 0 {
            if voice.slice == voice.loop_end {
                voice.slice = voice.loop_start;
                voice.lms = voice.again;
            }
            if voice.slice == voice.loop_start {
                voice.again = voice.lms;
                voice.looped = 1;
            }
        }
        if voice.slice >= voice.slices {
            voice.ends = voice.ends.min(have as u32);
        }
        for c in 0..channels {
            let into = &mut room[c][have..have + SLICE];
            if voice.slice >= voice.slices {
                into.fill(0.0);
                continue;
            }
            let at = voice.data as usize + (voice.slice as usize * channels + c) * 8;
            let slice = word(bytes, at) as u64 | (word(bytes, at + 4) as u64) << 32;
            decode(&mut voice.lms[c], slice, voice.lean, into);
        }
        voice.slice = (voice.slice + 1).min(voice.slices);
        have += SLICE;
    }
    // Its loudness at the end of the chunk; it goes there in a line.
    let seconds = frames as f32 / rate;
    voice.time += seconds;
    if voice.looped == 1 && voice.fall > 0.0 {
        voice.level *= gain_of(-voice.fall * seconds);
    } else if voice.stage == PLAYING && voice.rise < 1.0 {
        voice.level += voice.rise * frames as f32;
        if voice.level >= 1.0 {
            voice.level = 1.0;
            voice.rise = 1.0;
        }
    }
    if voice.stage == RELEASING {
        // `release` is the time to fall by 60 dB.
        voice.level *= exp2(-9.966 * seconds / voice.release.max(0.001));
    }
    let goal = [voice.gain[0] * voice.level * level, voice.gain[1] * voice.level * level];
    if voice.was[0].is_nan() {
        voice.was = if voice.rise < 1.0 { [0.0; 2] } else { goal };
    }
    let slope = [0, 1].map(|c| (goal[c] - voice.was[c]) / frames as f32);
    blend(room, channels, mix, frames, (voice.at, step), voice.was, slope);
    voice.was = goal;
    // What the next chunk needs again.
    let done = reach as usize;
    voice.at = reach - done as f64;
    voice.have = (have - done) as u32;
    if voice.ends != GOES_ON {
        voice.ends = voice.ends.saturating_sub(done as u32);
    }
    for c in 0..channels {
        voice.kept[c][..have - done].copy_from_slice(&room[c][done..have]);
    }
    let gone = voice.level * voice.gain[0].max(voice.gain[1]) < SILENCE;
    if gone && voice.rise >= 1.0 {
        voice.stage = IDLE;
    } else if voice.ends == 0 {
        let holds = voice.stage == PLAYING && voice.once == 0 && voice.after == 0;
        voice.stage = if holds { ENDED } else { IDLE };
    }
}

/// Read `room` at `at` and every `step` after it, and add it to `mix` at a
/// loudness on each side that starts at `gain` and grows by `slope`.
#[inline(never)]
fn blend(
    room: &[[f32; ROOM]; 2],
    channels: usize,
    mix: &mut [[f32; CHUNK]; 2],
    frames: usize,
    (at, step): (f64, f64),
    gain: [f32; 2],
    slope: [f32; 2],
) {
    // Places in 32 bits before the point and 32 after it.
    let mut at = (at * 4_294_967_296.0) as u64;
    let step = (step * 4_294_967_296.0) as u64;
    let mut gain = f32x4(gain[0], gain[1], 0.0, 0.0);
    let slope = f32x4(slope[0], slope[1], 0.0, 0.0);
    let [left, right] = mix;
    for (left, right) in left[..frames].iter_mut().zip(right[..frames].iter_mut()) {
        let index = ((at >> 32) as usize).min(ROOM - TAPS);
        let row = (at as u32 >> 25) as usize;
        let part = f32x4_splat((at as u32 & 0x1ff_ffff) as f32 * (1.0 / 33_554_432.0));
        // Inside both tables: `index` and `row` are held to their sizes.
        let four = |from: *const f32| unsafe { v128_load(from as *const v128) };
        let (a, b) = (FILTER[row].as_ptr(), FILTER[row + 1].as_ptr());
        let (a0, a1) = (four(a), four(unsafe { a.add(4) }));
        let (b0, b1) = (four(b), four(unsafe { b.add(4) }));
        let low = f32x4_add(a0, f32x4_mul(f32x4_sub(b0, a0), part));
        let high = f32x4_add(a1, f32x4_mul(f32x4_sub(b1, a1), part));
        let sum = |c: usize| {
            let x = unsafe { room[c].as_ptr().add(index) };
            f32x4_add(f32x4_mul(four(x), low), f32x4_mul(four(unsafe { x.add(4) }), high))
        };
        let l = sum(0);
        let r = if channels == 2 { sum(1) } else { l };
        // Both sums at once: [l0+l2, l1+l3, r0+r2, r1+r3], then the pairs.
        let pairs = f32x4_add(i32x4_shuffle::<0, 1, 4, 5>(l, r), i32x4_shuffle::<2, 3, 6, 7>(l, r));
        let both = f32x4_add(i32x4_shuffle::<0, 2, 0, 2>(pairs, pairs), i32x4_shuffle::<1, 3, 1, 3>(pairs, pairs));
        gain = f32x4_add(gain, slope);
        let out = f32x4_mul(both, gain);
        *left += f32x4_extract_lane::<0>(out);
        *right += f32x4_extract_lane::<1>(out);
        at += step;
    }
}

/// One slice: a step size, then twenty differences of three bits from what
/// the four samples before foretell. `lean` of the last sample is added to
/// each, which keeps the noise of the coding under the sound: most of both is
/// low then.
#[inline(never)]
fn decode(lms: &mut Lms, slice: u64, lean: f32, out: &mut [f32]) {
    let steps = &STEPS_OF[(slice >> 60) as usize];
    let mut slice = slice << 4;
    let [a, b, c, d] = lms.history;
    let mut history = i32x4(a, b, c, d);
    let [a, b, c, d] = lms.weights;
    let mut weights = i32x4(a, b, c, d);
    let mut last = lms.last;
    for out in out.iter_mut() {
        let products = i32x4_mul(history, weights);
        let pairs = i32x4_add(products, i32x4_shuffle::<2, 3, 0, 1>(products, products));
        let sum = i32x4_add(pairs, i32x4_shuffle::<1, 0, 3, 2>(pairs, pairs));
        let off = steps[(slice >> 61) as usize];
        slice <<= 3;
        let sample = (i32x4_extract_lane::<0>(sum) >> 13).wrapping_add(off).clamp(-32768, 32767);
        // Each weight goes the way of its sample's sign.
        let sign = i32x4_shr(history, 31);
        let nudge = i32x4_splat(off >> 4);
        weights = i32x4_add(weights, i32x4_sub(v128_xor(nudge, sign), sign));
        history = i32x4_shuffle::<1, 2, 3, 4>(history, i32x4_splat(sample));
        last = sample as f32 * (1.0 / 32768.0) + last * lean;
        *out = last;
    }
    lms.history = [
        i32x4_extract_lane::<0>(history),
        i32x4_extract_lane::<1>(history),
        i32x4_extract_lane::<2>(history),
        i32x4_extract_lane::<3>(history),
    ];
    lms.weights = [
        i32x4_extract_lane::<0>(weights),
        i32x4_extract_lane::<1>(weights),
        i32x4_extract_lane::<2>(weights),
        i32x4_extract_lane::<3>(weights),
    ];
    lms.last = last;
}

/// What three bits stand for at each of the sixteen step sizes, as in the
/// Quite OK Audio format.
static STEPS_OF: [[i32; 8]; 16] = {
    let mut table = [[0; 8]; 16];
    let sizes = [1, 7, 21, 45, 84, 138, 211, 304, 421, 562, 731, 928, 1157, 1419, 1715, 2048];
    // Quarters: 0.75, 2.5, 4.5 and 7 steps.
    let quarters = [3, 10, 18, 28];
    let mut s = 0;
    while s < 16 {
        let mut q = 0;
        while q < 4 {
            let size = (sizes[s] * quarters[q] + 2) / 4;
            table[s][q * 2] = size;
            table[s][q * 2 + 1] = -size;
            q += 1;
        }
        s += 1;
    }
    table
};

/// Steps between two samples that the filter is worked out for; between
/// them it is blended.
const PHASES: usize = 128;

/// A sinc in a Kaiser window: what each of the eight samples around a place
/// between two of them counts for.
static FILTER: [[f32; TAPS]; PHASES + 1] = {
    const fn sin(x: f64) -> f64 {
        // Inside a half turn, then the series.
        let pi = core::f64::consts::PI;
        let turns = (x / (2.0 * pi) + if x < 0.0 { -0.5 } else { 0.5 }) as i64;
        let x = x - turns as f64 * 2.0 * pi;
        let (mut term, mut sum, mut n) = (x, x, 1.0);
        while n < 25.0 {
            term *= -x * x / ((2.0 * n) * (2.0 * n + 1.0));
            sum += term;
            n += 1.0;
        }
        sum
    }
    const fn bessel(quarter_square: f64) -> f64 {
        let (mut term, mut sum, mut n) = (1.0, 1.0, 1.0);
        while n < 30.0 {
            term *= quarter_square / (n * n);
            sum += term;
            n += 1.0;
        }
        sum
    }
    let mut table = [[0.0; TAPS]; PHASES + 1];
    let (beta, cutoff) = (5.0f64, 0.93f64);
    let mut row = 0;
    while row <= PHASES {
        let mut taps = [0.0f64; TAPS];
        let mut sum = 0.0;
        let mut k = 0;
        while k < TAPS {
            let away = k as f64 - BEFORE as f64 - row as f64 / PHASES as f64;
            let x = away * cutoff * core::f64::consts::PI;
            let sinc = if x < 1.0e-9 && x > -1.0e-9 { 1.0 } else { sin(x) / x };
            let edge = away / (TAPS as f64 / 2.0);
            let inside = 1.0 - edge * edge;
            let window = if inside <= 0.0 { 0.0 } else { bessel(beta * beta * inside / 4.0) };
            taps[k] = sinc * window;
            sum += taps[k];
            k += 1;
        }
        k = 0;
        while k < TAPS {
            table[row][k] = (taps[k] / sum) as f32;
            k += 1;
        }
        row += 1;
    }
    table
};
