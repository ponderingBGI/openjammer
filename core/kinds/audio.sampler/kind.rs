/// Voices that can sound at once, as in the old sampler.
const VOICES: usize = 16;
/// Zones: samples spread across the keyboard.
const ZONES: usize = 8;
/// Below this level a released voice is silent and free (-80 dB).
const SILENCE: f32 = 1.0e-4;

const IDLE: u32 = 0;
const ATTACK: u32 = 1;
const DECAY: u32 = 2;
const SUSTAIN: u32 = 3;
const RELEASE: u32 = 4;

/// One voice: the key that started it, the zone it plays, where it is in
/// the sample and how fast it moves, its envelope, how hard it was played,
/// the state of its two brightness filters, and whether its key is down or
/// held by the pedal.
#[derive(Clone, Copy)]
pub struct Voice {
    key: u32,
    zone: u32,
    at: f64,
    step: f64,
    stage: u32,
    level: f32,
    amp: f32,
    lp: [f32; 2],
    bright: f32,
    down: u32,
    held: u32,
    started: u32,
}

pub struct State {
    voices: [Voice; VOICES],
    /// Notes started so far, to find the oldest voice.
    count: u32,
    /// What tells each zone's WAV from any other: see `identity`.
    zones: [u64; ZONES],
}

/// What a WAV file holds: where its samples are, their format, and the
/// unity note and first loop of a `smpl` chunk when it has one.
#[derive(Clone, Copy)]
struct Wav {
    start: usize,
    frames: usize,
    channels: usize,
    rate: f32,
    float: bool,
    /// The key it sounds at, with the cents of the chunk; negative if none.
    root: f32,
    /// The first loop of the `smpl` chunk, as frames [start, end); end 0 if
    /// none.
    loop_start: usize,
    loop_end: usize,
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

/// Read the chunks of a RIFF WAVE file of 16-bit whole numbers or 32-bit
/// floats. Nothing for anything else.
fn wav(bytes: &[u8]) -> Option<Wav> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let (mut format, mut channels, mut rate, mut bits) = (0, 0, 0, 0);
    let (mut root, mut loop_start, mut loop_end) = (-1.0, 0, 0);
    let mut data = None;
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = word(bytes, at + 4) as usize;
        let body = at + 8;
        match bytes.get(at..at + 4)? {
            b"fmt " => {
                format = half(bytes, body);
                channels = half(bytes, body + 2) as usize;
                rate = word(bytes, body + 4);
                bits = half(bytes, body + 14);
                if format == 0xFFFE {
                    format = half(bytes, body + 24);
                }
            }
            b"smpl" if size >= 36 => {
                let unity = word(bytes, body + 12);
                if unity < 128 {
                    let cents = word(bytes, body + 16) as f32 / 4_294_967_296.0;
                    root = unity as f32 + cents;
                }
                if word(bytes, body + 28) > 0 && size >= 60 {
                    loop_start = word(bytes, body + 44) as usize;
                    // The chunk names the last frame of the loop.
                    loop_end = word(bytes, body + 48) as usize + 1;
                }
            }
            b"data" => data = Some((body, size.min(bytes.len() - body))),
            _ => {}
        }
        at = body.checked_add(size)?.checked_add(size & 1)?;
    }
    let (start, size) = data?;
    let float = match (format, bits) {
        (1, 16) => false,
        (3, 32) => true,
        _ => return None,
    };
    if channels == 0 || rate == 0 {
        return None;
    }
    let frames = size / ((if float { 4 } else { 2 }) * channels);
    if loop_end > frames || loop_start + 1 >= loop_end {
        (loop_start, loop_end) = (0, 0);
    }
    Some(Wav {
        start,
        frames,
        channels,
        rate: rate as f32,
        float,
        root,
        loop_start,
        loop_end,
    })
}

impl Wav {
    /// One sample of one channel, from -1 to 1. Past the end is silence.
    fn sample(&self, bytes: &[u8], frame: usize, channel: usize) -> f32 {
        if frame >= self.frames {
            return 0.0;
        }
        let index = frame * self.channels + channel.min(self.channels - 1);
        if self.float {
            let v = f32::from_bits(word(bytes, self.start + index * 4));
            if v.is_finite() {
                v
            } else {
                0.0
            }
        } else {
            half(bytes, self.start + index * 2) as u16 as i16 as f32 / 32768.0
        }
    }
}

/// A number that tells one WAV from another without reading all of it: its
/// length and 1,024 words spread over it.
fn identity(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |x: u64| {
        hash ^= x;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    };
    mix(bytes.len() as u64);
    let step = (bytes.len() / 1024).max(1);
    let mut at = 0;
    while at + 4 <= bytes.len() {
        mix(word(bytes, at) as u64);
        at += step;
    }
    hash
}

/// The loop a voice of this sample runs, as frames [start, end), or (0, 0)
/// for none: the file's own loop, or else the part `loop_start` to
/// `loop_end` of the whole.
fn looped(wav: &Wav, p: &Ports) -> (usize, usize) {
    if p.value(IN_LOOP) < 0.5 {
        return (0, 0);
    }
    if wav.loop_end > 0 {
        return (wav.loop_start, wav.loop_end);
    }
    let start = (p.value(IN_LOOP_START) * wav.frames as f32) as usize;
    let end = (p.value(IN_LOOP_END) * wav.frames as f32) as usize;
    if end.min(wav.frames) > start + 1 {
        (start, end.min(wav.frames))
    } else {
        (0, 0)
    }
}

/// The sample at `part` of the way from the second of four to the third, on a
/// curve through them (Catmull-Rom). A line would dull a sound that is played
/// faster or slower, and add tones that are not in it.
fn curve([before, a, b, after]: [f32; 4], part: f32) -> f32 {
    let bend = 3.0 * (a - b) + after - before;
    let turn = 2.0 * before - 5.0 * a + 4.0 * b - after;
    a + 0.5 * part * (b - before + part * (turn + part * bend))
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    if p.events(IN_NOTES).is_empty() && state.voices.iter().all(|v| v.stage == IDLE) {
        for channel in 0..p.channels(OUT_AUDIO) {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    }
    let zone_ports = [
        IN_ZONE1, IN_ZONE2, IN_ZONE3, IN_ZONE4, IN_ZONE5, IN_ZONE6, IN_ZONE7, IN_ZONE8,
    ];
    let root_ports = [
        IN_ROOT1, IN_ROOT2, IN_ROOT3, IN_ROOT4, IN_ROOT5, IN_ROOT6, IN_ROOT7, IN_ROOT8,
    ];
    let mut bytes: [&[u8]; ZONES] = [&[]; ZONES];
    let mut wavs: [Option<Wav>; ZONES] = [None; ZONES];
    let mut roots = [60.0f32; ZONES];
    let mut loops = [(0usize, 0usize); ZONES];
    for zone in 0..ZONES {
        bytes[zone] = p.bytes(zone_ports[zone]);
        wavs[zone] = wav(bytes[zone]);
        // A WAV set in place of another keeps the node, but the voices of
        // its zone were started on the other's rate and length: they stop.
        let id = identity(bytes[zone]);
        if id != state.zones[zone] {
            state.zones[zone] = id;
            for voice in state.voices.iter_mut() {
                if voice.zone == zone as u32 {
                    voice.stage = IDLE;
                }
            }
        }
        if let Some(wav) = &wavs[zone] {
            let set = p.value(root_ports[zone]);
            roots[zone] = if set >= 0.0 {
                set
            } else if wav.root >= 0.0 {
                wav.root
            } else {
                60.0
            };
            loops[zone] = looped(wav, p);
        }
    }
    let rate = p.sample_rate;
    // The old envelope's steps, worked out as it did.
    let attack = step_for(p.value(IN_ATTACK), rate);
    let sustain = p.value(IN_SUSTAIN);
    let decay = step_for(p.value(IN_DECAY), rate) * (1.0 - sustain);
    let release = p.value(IN_RELEASE);
    let fall = if release <= 0.0 {
        0.0
    } else {
        exp(-1.0 / (release * rate).max(1.0))
    };
    let pedal = p.value(IN_PEDAL) >= 0.5;
    let bend = exp2((p.value(IN_BEND) * p.value(IN_RANGE)) as f64 / 12.0);
    let transpose = p.value(IN_TRANSPOSE);
    let level = p.value(IN_LEVEL);
    let wide = p.channels(OUT_AUDIO);
    if !pedal {
        for voice in state.voices.iter_mut() {
            if voice.held == 1 {
                voice.held = 0;
                release_voice(voice);
            }
        }
    }
    let events = p.events(IN_NOTES);
    let mut next = 0;
    for frame in 0..p.frames {
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(note) = events[next].note() {
                let key = note.key as u32;
                if note.on {
                    let played = key as f32 + transpose;
                    if let Some(zone) = nearest(&wavs, &roots, played) {
                        let wav = wavs[zone].as_ref().unwrap();
                        let at = choose(state);
                        state.count += 1;
                        let ratio = exp2((played - roots[zone]) as f64 / 12.0);
                        state.voices[at] = Voice {
                            key,
                            zone: zone as u32,
                            at: 0.0,
                            step: ratio * wav.rate as f64 / rate as f64,
                            stage: ATTACK,
                            level: 0.0,
                            amp: note.velocity,
                            lp: [0.0; 2],
                            bright: brightness(note.velocity, rate),
                            down: 1,
                            held: 0,
                            started: state.count,
                        };
                    }
                } else {
                    // The newest voice of the key lets go, as in the old
                    // sampler; the pedal holds it instead while it is down.
                    let mut newest: Option<usize> = None;
                    for (at, voice) in state.voices.iter().enumerate() {
                        let newer = newest.is_none_or(|n| voice.started > state.voices[n].started);
                        if voice.key == key && voice.down == 1 && voice.stage != IDLE && newer {
                            newest = Some(at);
                        }
                    }
                    if let Some(at) = newest {
                        let voice = &mut state.voices[at];
                        voice.down = 0;
                        if pedal {
                            voice.held = 1;
                        } else {
                            release_voice(voice);
                        }
                    }
                }
            }
            next += 1;
        }
        let mut sum = [0.0f32; 2];
        for voice in state.voices.iter_mut() {
            if voice.stage == IDLE {
                continue;
            }
            let zone = voice.zone as usize;
            let Some(wav) = wavs[zone].as_ref() else {
                voice.stage = IDLE;
                continue;
            };
            let gain = envelope(voice, attack, decay, sustain, fall);
            let (loop_start, loop_end) = loops[zone];
            let whole = voice.at as usize;
            let part = (voice.at - whole as f64) as f32;
            // The frames around the place: round the loop, else the file's
            // first and last stand for those outside it. Past its end is
            // silence.
            let next = |frame: usize| match loop_end > 0 && frame >= loop_end {
                true => loop_start + (frame - loop_end) % (loop_end - loop_start),
                false => frame.min(whole.max(wav.frames.saturating_sub(1))),
            };
            let before = if whole < wav.frames { whole.saturating_sub(1) } else { whole };
            let around = [before, next(whole), next(whole + 1), next(whole + 2)];
            let read = |channel: usize| {
                curve(around.map(|frame| wav.sample(bytes[zone], frame, channel)), part)
            };
            let (left, right) = match (wav.channels, wide) {
                (1, _) => {
                    let x = read(0);
                    (x, x)
                }
                (_, 1) => {
                    let x = (read(0) + read(1)) * 0.5;
                    (x, x)
                }
                _ => (read(0), read(1)),
            };
            // Softer notes are darker: a one-pole low-pass per side.
            voice.lp[0] = flush(voice.lp[0] + voice.bright * (left - voice.lp[0]));
            voice.lp[1] = flush(voice.lp[1] + voice.bright * (right - voice.lp[1]));
            let scale = gain * voice.amp * level;
            sum[0] += voice.lp[0] * scale;
            sum[1] += voice.lp[1] * scale;
            voice.at += voice.step * bend;
            if loop_end > 0 {
                if voice.at >= loop_end as f64 {
                    voice.at = wrap(voice.at, loop_start as f64, loop_end as f64);
                }
            } else if voice.at >= wav.frames as f64 {
                // Past the end: the tail releases.
                release_voice(voice);
            }
        }
        if wide == 1 {
            p.output_channel(OUT_AUDIO, 0)[frame] = sum[0];
        } else {
            p.output_channel(OUT_AUDIO, 0)[frame] = sum[0];
            p.output_channel(OUT_AUDIO, 1)[frame] = sum[1];
        }
    }
}

/// The zone whose root is nearest to `key`, the lower one on a tie, among
/// the zones that hold a sample.
fn nearest(wavs: &[Option<Wav>; ZONES], roots: &[f32; ZONES], key: f32) -> Option<usize> {
    let mut best: Option<usize> = None;
    for zone in 0..ZONES {
        if wavs[zone].is_none() {
            continue;
        }
        let distance = abs(roots[zone] - key);
        best = match best {
            Some(b) => {
                let was = abs(roots[b] - key);
                if distance < was || (distance == was && roots[zone] < roots[b]) {
                    Some(zone)
                } else {
                    Some(b)
                }
            }
            None => Some(zone),
        };
    }
    best
}

/// A free voice, or else the one that started first.
fn choose(state: &State) -> usize {
    if let Some(at) = state.voices.iter().position(|v| v.stage == IDLE) {
        return at;
    }
    let mut oldest = 0;
    for (at, voice) in state.voices.iter().enumerate() {
        if voice.started < state.voices[oldest].started {
            oldest = at;
        }
    }
    oldest
}

fn release_voice(voice: &mut Voice) {
    if voice.stage != IDLE {
        voice.stage = RELEASE;
    }
}

/// One step of the old sampler's envelope: a straight rise to 1, a straight
/// fall to the sustain level, and after the release a curve that falls by
/// `fall` each frame until it is silent.
fn envelope(voice: &mut Voice, attack: f32, decay: f32, sustain: f32, fall: f32) -> f32 {
    match voice.stage {
        ATTACK => {
            voice.level += attack;
            if voice.level >= 1.0 {
                voice.level = 1.0;
                voice.stage = DECAY;
            }
        }
        DECAY => {
            voice.level -= decay;
            if voice.level <= sustain {
                voice.level = sustain;
                voice.stage = SUSTAIN;
            }
        }
        SUSTAIN => voice.level = sustain,
        _ => {
            voice.level *= fall;
            if voice.level <= SILENCE {
                voice.level = 0.0;
                voice.stage = IDLE;
            }
        }
    }
    voice.level
}

/// How far a straight stage moves in a frame to cross 0..1 in `time`
/// seconds; a time of 0 crosses in one frame.
/// A position past the end of the loop [start, end), wrapped back into it
/// by whole lengths of the loop, however many a step went past.
fn wrap(at: f64, start: f64, end: f64) -> f64 {
    let length = end - start;
    if length <= 0.0 {
        return start;
    }
    let over = at - start;
    let mut at = start + (over - (over / length) as u64 as f64 * length);
    if at >= end {
        at -= length;
    }
    if at < start {
        at = start;
    }
    at
}

fn step_for(time: f32, rate: f32) -> f32 {
    if time <= 0.0 {
        1.0
    } else {
        1.0 / (time * rate).max(1.0)
    }
}

/// The old sampler's brightness for a velocity: a one-pole low-pass whose
/// cutoff runs from 500 Hz for the softest note up past the top of hearing
/// for the hardest, seven octaves higher.
fn brightness(velocity: f32, rate: f32) -> f32 {
    let cutoff = 500.0 * exp2(velocity as f64 * 7.0) as f32;
    (1.0 - exp(-2.0 * core::f32::consts::PI * cutoff / rate.max(1.0))).clamp(0.0, 1.0)
}

/// 2 to the power `x`, to about one part in ten million.
fn exp2(x: f64) -> f64 {
    if x < -1000.0 {
        return 0.0;
    }
    // The whole number nearest to x, rounding down from a half.
    let mut whole = (x + 0.5) as i64;
    if whole as f64 > x + 0.5 {
        whole -= 1;
    }
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.35 by its series to the ninth power.
    let mut sum = 1.0;
    let mut term = 1.0;
    for n in 1..10 {
        term *= f / n as f64;
        sum += term;
    }
    if whole < -1022 {
        return 0.0;
    }
    sum * f64::from_bits(((whole.min(1023) + 1023) as u64) << 52)
}

/// e to the power `x`.
fn exp(x: f32) -> f32 {
    exp2(x as f64 * core::f64::consts::LOG2_E) as f32
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
