// A SoundFont 2 player. The font is read where it lies in the kind's
// memory: nothing is copied out of it and nothing is worked out ahead. Each
// block finds the font's chunks again (a dozen headers), and each note-on
// walks the chosen preset's zones to start one voice per matching sample.

/// Voices that can sound at once. A stereo sample takes two.
const VOICES: usize = 32;
/// At or below this a voice past its attack is silent and free (-60 dB), as
/// in the old engine's synth.
const SILENCE: f32 = 1.0e-3;
/// The old SoundFont node's level: its synth's master volume (0.5) times the
/// square of a MIDI channel's default volume (100) and expression (127).
const OLD_GAIN: f32 = 0.5 * CHANNEL * CHANNEL;
const CHANNEL: f32 = 12_800.0 / 16_383.0 * 16_256.0 / 16_383.0;

// Generators of the SoundFont 2.04 specification, by number.
const START_OFFSET: usize = 0;
const END_OFFSET: usize = 1;
const LOOP_START_OFFSET: usize = 2;
const LOOP_END_OFFSET: usize = 3;
const START_COARSE: usize = 4;
const MOD_LFO_TO_PITCH: usize = 5;
const VIB_LFO_TO_PITCH: usize = 6;
const MOD_ENV_TO_PITCH: usize = 7;
const FILTER_FC: usize = 8;
const FILTER_Q: usize = 9;
const MOD_LFO_TO_FC: usize = 10;
const MOD_ENV_TO_FC: usize = 11;
const END_COARSE: usize = 12;
const MOD_LFO_TO_VOLUME: usize = 13;
const PAN: usize = 17;
const MOD_LFO_DELAY: usize = 21;
const MOD_LFO_FREQUENCY: usize = 22;
const VIB_LFO_DELAY: usize = 23;
const VIB_LFO_FREQUENCY: usize = 24;
const MOD_DELAY: usize = 25;
const MOD_ATTACK: usize = 26;
const MOD_HOLD: usize = 27;
const MOD_DECAY: usize = 28;
const MOD_SUSTAIN: usize = 29;
const MOD_RELEASE: usize = 30;
const KEY_TO_MOD_HOLD: usize = 31;
const KEY_TO_MOD_DECAY: usize = 32;
const DELAY: usize = 33;
const ATTACK: usize = 34;
const HOLD: usize = 35;
const DECAY: usize = 36;
const KEY_TO_HOLD: usize = 39;
const KEY_TO_DECAY: usize = 40;
const SUSTAIN: usize = 37;
const RELEASE: usize = 38;
const INSTRUMENT: usize = 41;
const KEY_RANGE: usize = 43;
const VELOCITY_RANGE: usize = 44;
const LOOP_START_COARSE: usize = 45;
const KEYNUM: usize = 46;
const VELOCITY: usize = 47;
const ATTENUATION: usize = 48;
const LOOP_END_COARSE: usize = 50;
const COARSE_TUNE: usize = 51;
const FINE_TUNE: usize = 52;
const SAMPLE: usize = 53;
const SAMPLE_MODES: usize = 54;
const SCALE_TUNING: usize = 56;
const EXCLUSIVE_CLASS: usize = 57;
const ROOT_KEY: usize = 58;
const GENERATORS: usize = 61;

// Stages of a voice's volume envelope.
const IDLE: u32 = 0;
const WAIT: u32 = 1;
const RISE: u32 = 2;
const HOLDING: u32 = 3;
const FALL: u32 = 4;
const SUSTAINING: u32 = 5;
const RELEASING: u32 = 6;
/// Frames between updates of a voice's modulation, as in the old engine's
/// synth, which worked in blocks of 64.
const CONTROL: u32 = 64;
/// A place between two samples is worked out from this many around it, so
/// many of them before it.
const TAPS: usize = 8;
const BEFORE: usize = 3;

#[derive(Clone, Copy)]
pub struct Voice {
    stage: u32,
    key: u32,
    down: u32,
    held: u32,
    started: u32,
    /// The note-on that started it, and its exclusive class.
    note: u32,
    class: i32,
    /// Sample frames in the font's sample data: the first, the end, and a
    /// loop.
    first: u32,
    end: u32,
    loop_start: u32,
    loop_end: u32,
    /// 0 plays once, 1 loops, 3 loops until the key is let go.
    mode: u32,
    /// Whether it went round its loop: what is before the loop's start is
    /// then the loop's end.
    round: u32,
    at: f64,
    step: f64,
    /// Gain on each side: attenuation, velocity and pan.
    gain: [f32; 2],
    level: f32,
    /// Frames left in the delay, attack or hold stage.
    left: u32,
    rise: f32,
    hold: u32,
    fall: f32,
    sustain: f32,
    release: f32,
    /// Low-pass: on or not, its coefficients and its two integrators.
    filter: u32,
    a: [f32; 4],
    ic: [f32; 2],
    /// The low-pass's own cutoff and Q, and the cutoff it last moved to.
    cutoff: f32,
    q: f32,
    moved: f32,
    /// Seconds since the voice started, and when it was let go (0: not yet).
    time: f32,
    let_go_at: f32,
    /// Frames until the modulation is worked out again.
    countdown: u32,
    /// What the modulation makes of the pitch (a factor on `step`) and of
    /// the loudness, until the next update.
    pitch: f64,
    swell: f32,
    /// The modulation envelope: delay, attack, hold, decay, sustain level
    /// and release, in seconds; its value when the voice was let go.
    shape: [f32; 6],
    shape_at_release: f32,
    /// The two LFOs, each a delay and a period in seconds.
    lfo: [[f32; 2]; 2],
    /// How far each source moves pitch (cents), cutoff (cents) and
    /// loudness (decibels): the modulation LFO, the vibrato LFO and the
    /// modulation envelope.
    to_pitch: [f32; 3],
    to_cutoff: [f32; 2],
    to_volume: f32,
}

pub struct State {
    voices: [Voice; VOICES],
    /// Voices and note-ons started so far.
    count: u32,
    notes: u32,
    /// What tells the font the voices play from any other: see `identity`.
    font: u64,
}

/// Where the parts of a font lie: each is (start, count of records).
#[derive(Clone, Copy, Default)]
struct Font {
    samples: (usize, usize),
    phdr: (usize, usize),
    pbag: (usize, usize),
    pgen: (usize, usize),
    inst: (usize, usize),
    ibag: (usize, usize),
    igen: (usize, usize),
    shdr: (usize, usize),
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

/// The chunks of an `sfbk` RIFF file, or nothing when it is not one or a
/// part is missing or cut short.
fn font(bytes: &[u8]) -> Option<Font> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"sfbk" {
        return None;
    }
    let mut font = Font::default();
    let mut found = 0u32;
    let end = (word(bytes, 4) as usize).saturating_add(8).min(bytes.len());
    let mut at = 12;
    while at + 12 <= end {
        let size = word(bytes, at + 4) as usize;
        let body_end = (at + 8).checked_add(size)?.min(end);
        if bytes.get(at..at + 4)? == b"LIST" {
            let list = bytes.get(at + 8..at + 12)?;
            let mut inner = at + 12;
            while inner + 8 <= body_end {
                let id = bytes.get(inner..inner + 4)?;
                let len = word(bytes, inner + 4) as usize;
                let start = inner + 8;
                if start.checked_add(len)? > body_end {
                    return None;
                }
                let part = |record: usize| (start, len / record);
                match (list, id) {
                    (b"sdta", b"smpl") => font.samples = (start, len / 2),
                    (b"pdta", b"phdr") => font.phdr = part(38),
                    (b"pdta", b"pbag") => font.pbag = part(4),
                    (b"pdta", b"pgen") => font.pgen = part(4),
                    (b"pdta", b"inst") => font.inst = part(22),
                    (b"pdta", b"ibag") => font.ibag = part(4),
                    (b"pdta", b"igen") => font.igen = part(4),
                    (b"pdta", b"shdr") => font.shdr = part(46),
                    _ => {}
                }
                if list == b"pdta" || id == b"smpl" {
                    found += 1;
                }
                inner = start + len + (len & 1);
            }
        }
        at = body_end + (size & 1);
    }
    let parts = [
        font.phdr, font.pbag, font.pgen, font.inst, font.ibag, font.igen, font.shdr,
    ];
    if found < 8 || font.samples.1 == 0 || parts.iter().any(|p| p.1 < 2) {
        return None;
    }
    Some(font)
}

impl Font {
    /// A generator record: its number and its amount, as a signed number
    /// and as a range of two bytes.
    fn generator(
        &self,
        bytes: &[u8],
        list: (usize, usize),
        index: usize,
    ) -> (usize, i32, (u32, u32)) {
        let at = list.0 + index * 4;
        let amount = half(bytes, at + 2);
        (
            half(bytes, at) as usize,
            amount as u16 as i16 as i32,
            (amount & 0xff, amount >> 8),
        )
    }

    /// The first and the past-the-last generator of zone `bag` of a bag
    /// list, kept inside the generators there are.
    fn zone(
        &self,
        bytes: &[u8],
        bags: (usize, usize),
        gens: (usize, usize),
        bag: usize,
    ) -> (usize, usize) {
        let first = half(bytes, bags.0 + bag * 4) as usize;
        let last = half(bytes, bags.0 + (bag + 1) * 4) as usize;
        (first.min(gens.1), last.min(gens.1).max(first.min(gens.1)))
    }

    /// The preset of `bank` and `number`, or of `number` in bank 0, or the
    /// first one.
    fn preset(&self, bytes: &[u8], bank: u32, number: u32) -> usize {
        let count = self.phdr.1 - 1;
        let find = |bank: u32| {
            (0..count).find(|&i| {
                let at = self.phdr.0 + i * 38;
                half(bytes, at + 20) == number && half(bytes, at + 22) == bank
            })
        };
        find(bank).or_else(|| find(0)).unwrap_or(0)
    }
}

/// The amounts generators have when a font says nothing.
fn defaults() -> [i32; GENERATORS] {
    let mut g = [0; GENERATORS];
    g[FILTER_FC] = 13_500;
    for stage in [
        DELAY,
        ATTACK,
        HOLD,
        DECAY,
        RELEASE,
        MOD_DELAY,
        MOD_ATTACK,
        MOD_HOLD,
        MOD_DECAY,
        MOD_RELEASE,
        MOD_LFO_DELAY,
        VIB_LFO_DELAY,
    ] {
        g[stage] = -12_000;
    }
    g[KEYNUM] = -1;
    g[VELOCITY] = -1;
    g[SCALE_TUNING] = 100;
    g[ROOT_KEY] = -1;
    g[KEY_RANGE] = 127 << 8;
    g[VELOCITY_RANGE] = 127 << 8;
    g
}

/// Write the generators of a zone into `into`, each replacing what was
/// there. A preset zone (`preset`) may not move a sample's addresses or set
/// what only an instrument says. The key and velocity ranges are kept as
/// their two bytes.
fn apply(
    font: &Font,
    bytes: &[u8],
    gens: (usize, usize),
    zone: (usize, usize),
    into: &mut [i32; GENERATORS],
    preset: bool,
) {
    for index in zone.0..zone.1 {
        let (number, amount, (low, high)) = font.generator(bytes, gens, index);
        match number {
            KEY_RANGE | VELOCITY_RANGE => into[number] = (low | high << 8) as i32,
            START_OFFSET | END_OFFSET | LOOP_START_OFFSET | LOOP_END_OFFSET | START_COARSE
            | END_COARSE | LOOP_START_COARSE | LOOP_END_COARSE | KEYNUM | VELOCITY
            | SAMPLE_MODES | EXCLUSIVE_CLASS | ROOT_KEY
                if preset => {}
            n if n < GENERATORS => into[n] = amount,
            _ => {}
        }
    }
}

/// Whether the key and velocity ranges in `g` hold this note.
fn holds(g: &[i32; GENERATORS], key: u32, velocity: u32) -> bool {
    let inside = |range: i32, x: u32| (range as u32 & 0xff) <= x && x <= (range as u32 >> 8 & 0xff);
    inside(g[KEY_RANGE], key) && inside(g[VELOCITY_RANGE], velocity)
}

/// A number that tells one font from another without reading all of it:
/// its length, 1,024 words spread over it, and 256 spread over its sample
/// headers, which say where each voice reads.
fn identity(bytes: &[u8], found: Option<Font>) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |x: u64| {
        hash ^= x;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    };
    mix(bytes.len() as u64);
    let mut spread = |from: usize, to: usize, count: usize| {
        let step = ((to - from) / count).max(1);
        let mut at = from;
        while at + 4 <= to {
            mix(word(bytes, at) as u64);
            at += step;
        }
    };
    spread(0, bytes.len(), 1024);
    if let Some(font) = found {
        let (start, count) = font.shdr;
        spread(start, start + count * 46, 256);
    }
    hash
}

/// The last generator of a zone, which names its instrument or sample when
/// it is not a global zone.
fn last(
    font: &Font,
    bytes: &[u8],
    gens: (usize, usize),
    zone: (usize, usize),
) -> Option<(usize, i32)> {
    if zone.1 <= zone.0 {
        return None;
    }
    let (number, amount, _) = font.generator(bytes, gens, zone.1 - 1);
    Some((number, amount))
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    if p.events(IN_NOTES).is_empty() && state.voices.iter().all(|v| v.stage == IDLE) {
        for channel in 0..p.channels(OUT_AUDIO) {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    }
    let bytes = p.bytes(IN_FONT);
    let found = font(bytes);
    let rate = p.sample_rate;
    let pedal = p.value(IN_PEDAL) >= 0.5;
    let bend = exp2((p.value(IN_BEND) * p.value(IN_RANGE)) as f64 / 12.0);
    let level = p.value(IN_LEVEL);
    let wide = p.channels(OUT_AUDIO);
    if !pedal {
        for voice in state.voices.iter_mut() {
            if voice.held == 1 {
                voice.held = 0;
                let_go(voice);
            }
        }
    }
    // A font set in place of another keeps the node, but its voices read
    // where the other font's samples lay: they stop.
    let id = identity(bytes, found);
    if id != state.font {
        state.font = id;
        for voice in state.voices.iter_mut() {
            voice.stage = IDLE;
        }
    }
    let Some(font) = found else {
        for voice in state.voices.iter_mut() {
            voice.stage = IDLE;
        }
        for channel in 0..wide {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    };
    let events = p.events(IN_NOTES);
    let mut next = 0;
    for frame in 0..p.frames {
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(note) = events[next].note() {
                if note.on {
                    start(state, p, &font, bytes, note.key as u32, note.velocity);
                } else {
                    for voice in state.voices.iter_mut() {
                        if voice.key == note.key as u32 && voice.down == 1 {
                            voice.down = 0;
                            if pedal {
                                voice.held = 1;
                            } else {
                                let_go(voice);
                            }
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
            if voice.countdown == 0 {
                modulate(voice, rate);
                voice.countdown = CONTROL;
            }
            voice.countdown -= 1;
            voice.time += 1.0 / rate;
            let gain = envelope(voice) * voice.swell;
            let whole = voice.at as usize;
            let part = (voice.at - whole as f64) as f32;
            let looping = voice.mode == 1 || (voice.mode == 3 && voice.stage != RELEASING);
            let mut x = between(&bytes[font.samples.0..], voice, whole, part, looping);
            if voice.filter == 1 {
                // The state-variable low-pass of audio.filter.
                let v3 = x - voice.ic[1];
                let v1 = voice.a[0] * voice.ic[0] + voice.a[1] * v3;
                let v2 = voice.ic[1] + voice.a[1] * voice.ic[0] + voice.a[2] * v3;
                voice.ic[0] = flush(2.0 * v1 - voice.ic[0]);
                voice.ic[1] = flush(2.0 * v2 - voice.ic[1]);
                x = v2;
            }
            sum[0] += x * gain * voice.gain[0];
            sum[1] += x * gain * voice.gain[1];
            voice.at += voice.step * voice.pitch * bend;
            if looping && voice.at >= voice.loop_end as f64 {
                voice.at = wrap(voice.at, voice.loop_start as f64, voice.loop_end as f64);
                voice.round = 1;
            } else if voice.at >= voice.end as f64 {
                voice.stage = IDLE;
            }
        }
        if wide == 1 {
            p.output_channel(OUT_AUDIO, 0)[frame] = (sum[0] + sum[1]) * 0.5 * level;
        } else {
            p.output_channel(OUT_AUDIO, 0)[frame] = sum[0] * level;
            p.output_channel(OUT_AUDIO, 1)[frame] = sum[1] * level;
        }
    }
}

/// The sample at `part` of the way from the frame `whole` to the next. A line
/// between the two would dull a sound and add tones that are not in it.
fn between(samples: &[u8], voice: &Voice, whole: usize, part: f32, looping: bool) -> f32 {
    let row = part * PHASES as f32;
    let index = (row as usize).min(PHASES - 1);
    let blend = row - index as f32;
    let (low, high) = (&FILTER[index], &FILTER[index + 1]);
    let (first, end) = (voice.first as usize, voice.end as usize);
    let (from, to) = (voice.loop_start as usize, voice.loop_end as usize);
    // The first frame that may be read as it lies, and the end of those.
    let (floor, roof) = match looping {
        true if voice.round == 1 => (from.max(first), to.min(end)),
        true => (first, to.min(end)),
        false => (first, end),
    };
    let mut sum = 0.0;
    let number = |lies: &[u8]| i16::from_le_bytes([lies[0], lies[1]]) as f32;
    if whole >= floor + BEFORE && whole + TAPS - BEFORE <= roof {
        let at = (whole - BEFORE) * 2;
        if let Some(run) = samples.get(at..at + TAPS * 2) {
            for (k, lies) in run.chunks_exact(2).enumerate() {
                sum += number(lies) * (low[k] + (high[k] - low[k]) * blend);
            }
            return sum / 32768.0;
        }
    }
    for k in 0..TAPS {
        let mut frame = whole as i64 + k as i64 - BEFORE as i64;
        if looping {
            let length = (to - from) as i64;
            if frame >= to as i64 {
                frame = from as i64 + (frame - from as i64) % length;
            } else if voice.round == 1 && frame < from as i64 {
                frame = to as i64 - 1 - (from as i64 - 1 - frame) % length;
            }
        }
        if frame < first as i64 || frame >= end as i64 {
            continue;
        }
        let at = frame as usize * 2;
        if let Some(lies) = samples.get(at..at + 2) {
            sum += number(lies) * (low[k] + (high[k] - low[k]) * blend);
        }
    }
    sum / 32768.0
}

/// Start a voice for each sample the preset plays at this key and velocity.
fn start(state: &mut State, p: &Ports, font: &Font, bytes: &[u8], key: u32, velocity: f32) {
    let midi_velocity = ((velocity * 127.0 + 0.5) as u32).clamp(1, 127);
    let preset = font.preset(bytes, p.value(IN_BANK) as u32, p.value(IN_PRESET) as u32);
    let first_bag = half(bytes, font.phdr.0 + preset * 38 + 24) as usize;
    let last_bag =
        (half(bytes, font.phdr.0 + (preset + 1) * 38 + 24) as usize).min(font.pbag.1 - 1);
    // A global zone's generators are where its local zones start from, its
    // key and velocity ranges too; a local zone's own replace them. The
    // preset's then add to the instrument's, past the ranges.
    let mut preset_global = [0i32; GENERATORS];
    preset_global[KEY_RANGE] = 127 << 8;
    preset_global[VELOCITY_RANGE] = 127 << 8;
    state.notes += 1;
    for bag in first_bag..last_bag {
        let zone = font.zone(bytes, font.pbag, font.pgen, bag);
        let Some((INSTRUMENT, instrument)) = last(font, bytes, font.pgen, zone) else {
            if bag == first_bag {
                apply(font, bytes, font.pgen, zone, &mut preset_global, true);
            }
            continue;
        };
        let mut preset_gens = preset_global;
        apply(font, bytes, font.pgen, zone, &mut preset_gens, true);
        if !holds(&preset_gens, key, midi_velocity) {
            continue;
        }
        let instrument = instrument as u16 as usize;
        if instrument + 1 >= font.inst.1 {
            continue;
        }
        let first = half(bytes, font.inst.0 + instrument * 22 + 20) as usize;
        let past =
            (half(bytes, font.inst.0 + (instrument + 1) * 22 + 20) as usize).min(font.ibag.1 - 1);
        let mut global = defaults();
        for bag in first..past {
            let zone = font.zone(bytes, font.ibag, font.igen, bag);
            let Some((SAMPLE, sample)) = last(font, bytes, font.igen, zone) else {
                if bag == first {
                    apply(font, bytes, font.igen, zone, &mut global, false);
                }
                continue;
            };
            let mut gens = global;
            apply(font, bytes, font.igen, zone, &mut gens, false);
            if !holds(&gens, key, midi_velocity) {
                continue;
            }
            for (n, (g, add)) in gens.iter_mut().zip(preset_gens.iter()).enumerate() {
                if !matches!(n, KEY_RANGE | VELOCITY_RANGE | INSTRUMENT | SAMPLE) {
                    *g += add;
                }
            }
            let sample = sample as u16 as usize;
            if sample + 1 < font.shdr.1 {
                voice(state, p, font, bytes, sample, &gens, key, velocity);
            }
        }
    }
}

/// Start one voice of `sample` with the generators `g`.
#[allow(clippy::too_many_arguments)]
fn voice(
    state: &mut State,
    p: &Ports,
    font: &Font,
    bytes: &[u8],
    sample: usize,
    g: &[i32; GENERATORS],
    key: u32,
    velocity: f32,
) {
    let at = font.shdr.0 + sample * 46;
    let total = font.samples.1 as i64;
    let address = |base: usize, fine: usize, coarse: usize| {
        (word(bytes, at + base) as i64 + g[fine] as i64 + 32_768 * g[coarse] as i64).clamp(0, total)
            as u32
    };
    let begin = address(20, START_OFFSET, START_COARSE);
    let end = address(24, END_OFFSET, END_COARSE);
    let loop_start = address(28, LOOP_START_OFFSET, LOOP_START_COARSE);
    let loop_end = address(32, LOOP_END_OFFSET, LOOP_END_COARSE);
    let sample_rate = word(bytes, at + 36);
    if end <= begin + 1 || sample_rate == 0 {
        return;
    }
    let original = bytes.get(at + 40).copied().unwrap_or(60) as i32;
    let correction = bytes.get(at + 41).copied().unwrap_or(0) as i8 as f32;
    let root = if g[ROOT_KEY] >= 0 {
        g[ROOT_KEY]
    } else if original <= 127 {
        original
    } else {
        60
    };
    let played = if g[KEYNUM] >= 0 {
        g[KEYNUM] as f32
    } else {
        key as f32
    } + p.value(IN_TRANSPOSE);
    let semitones = (played - root as f32) * g[SCALE_TUNING] as f32 / 100.0
        + g[COARSE_TUNE] as f32
        + (g[FINE_TUNE] as f32 + correction) / 100.0;
    let rate = p.sample_rate;
    let step = exp2(semitones as f64 / 12.0) * sample_rate as f64 / rate as f64;
    // Loudness as the old engine's synth worked it out: velocity squared
    // (the specification's default velocity curve comes to that), 40% of the
    // zone's attenuation, and half the filter's resonance in decibels.
    let midi_velocity = if g[VELOCITY] > 0 {
        g[VELOCITY].min(127) as u32
    } else {
        ((velocity * 127.0 + 0.5) as u32).clamp(1, 127)
    };
    let velocity = midi_velocity as f32 / 127.0;
    let resonance = g[FILTER_Q].clamp(0, 960) as f32 / 10.0;
    let attenuation = 0.4 * g[ATTENUATION].clamp(0, 1440) as f32 / 10.0 + 0.5 * resonance;
    let loud = decibels(-attenuation) * velocity * velocity * OLD_GAIN;
    // Equal-power pan from -50% (left) to 50% (right).
    let pan = (g[PAN].clamp(-500, 500) as f32 / 1000.0 + 0.5) * 0.25;
    let gain = [loud * sine(pan + 0.25), loud * sine(pan)];
    let seconds = |tc: i32| exp2(tc.clamp(-12_000, 8_000) as f64 / 1200.0) as f32;
    // An LFO's period from its frequency in cents above 8.176 Hz; 0 for one
    // too slow to move.
    let period = |cents: i32| {
        let hz = 8.176 * exp2(cents.clamp(-16_000, 4_500) as f64 / 1200.0) as f32;
        if hz > 1.0e-3 {
            1.0 / hz
        } else {
            0.0
        }
    };
    // Decay and release fall by e^-9.226 (80 dB) in their time, as in the
    // old engine's synth; keys above 60 may shorten hold and decay.
    let per_frame = |s: f32| exp(-9.226 / (s * rate).max(1.0));
    let by_key = |gen: usize| exp2((g[gen] * (60 - key as i32)) as f64 / 1200.0) as f32;
    let mode = match g[SAMPLE_MODES] & 3 {
        1 => 1,
        3 => 3,
        _ => 0,
    };
    let loops = mode != 0 && loop_end > loop_start + 1 && loop_end <= end;
    let mut voice = Voice {
        stage: WAIT,
        key,
        down: 1,
        held: 0,
        started: state.count + 1,
        note: state.notes,
        class: g[EXCLUSIVE_CLASS],
        first: if loops { begin.min(loop_start) } else { begin },
        end,
        loop_start,
        loop_end,
        mode: if loops { mode } else { 0 },
        round: 0,
        at: begin as f64,
        step,
        gain,
        level: 0.0,
        left: (seconds(g[DELAY]) * rate) as u32,
        rise: 1.0 / (seconds(g[ATTACK]) * rate).max(1.0),
        hold: (seconds(g[HOLD]) * by_key(KEY_TO_HOLD) * rate) as u32,
        fall: per_frame(seconds(g[DECAY]) * by_key(KEY_TO_DECAY)),
        sustain: decibels(-(g[SUSTAIN].clamp(0, 1440) as f32) / 10.0),
        release: per_frame(seconds(g[RELEASE]).max(0.01)),
        filter: 0,
        a: [0.0; 4],
        ic: [0.0; 2],
        cutoff: 8.176 * exp2(g[FILTER_FC].clamp(1500, 13_500) as f64 / 1200.0) as f32,
        q: 0.707,
        moved: 0.0,
        time: 0.0,
        let_go_at: 0.0,
        countdown: 0,
        pitch: 1.0,
        swell: 1.0,
        // The old synth shortened the attack for harder notes.
        shape: [
            seconds(g[MOD_DELAY]),
            seconds(g[MOD_ATTACK]) * (145 - midi_velocity) as f32 / 144.0,
            seconds(g[MOD_HOLD]) * by_key(KEY_TO_MOD_HOLD),
            seconds(g[MOD_DECAY]) * by_key(KEY_TO_MOD_DECAY),
            1.0 - g[MOD_SUSTAIN].clamp(0, 1000) as f32 / 1000.0,
            seconds(g[MOD_RELEASE]),
        ],
        shape_at_release: 0.0,
        lfo: [
            [seconds(g[MOD_LFO_DELAY]), period(g[MOD_LFO_FREQUENCY])],
            [seconds(g[VIB_LFO_DELAY]), period(g[VIB_LFO_FREQUENCY])],
        ],
        to_pitch: [
            g[MOD_LFO_TO_PITCH] as f32,
            g[VIB_LFO_TO_PITCH] as f32,
            g[MOD_ENV_TO_PITCH] as f32,
        ],
        to_cutoff: [g[MOD_LFO_TO_FC] as f32, g[MOD_ENV_TO_FC] as f32],
        to_volume: g[MOD_LFO_TO_VOLUME] as f32 / 10.0,
    };
    // The initial low-pass, on below half the sample rate as in the old
    // engine's synth, with the Q that gives a peak of `resonance` decibels.
    if voice.cutoff < 0.499 * rate {
        let r = decibels(resonance);
        voice.q = r - (1.0 - core::f32::consts::FRAC_1_SQRT_2) / (1.0 + 6.0 * (r - 1.0));
        voice.filter = 1;
        voice.moved = voice.cutoff;
        lowpass(&mut voice, rate);
    }
    state.count += 1;
    // A new note of an exclusive class (a closed hi-hat) stops the others
    // of its class, an earlier note of the same key too, but not the other
    // layers of its own note-on.
    if voice.class != 0 {
        for other in state.voices.iter_mut() {
            if other.class == voice.class && other.stage != IDLE && other.note != voice.note {
                other.stage = RELEASING;
                other.release = exp(-9.226 / (0.005 * rate));
            }
        }
    }
    let slot = match state.voices.iter().position(|v| v.stage == IDLE) {
        Some(free) => free,
        None => {
            let mut oldest = 0;
            for (i, v) in state.voices.iter().enumerate() {
                if v.started < state.voices[oldest].started {
                    oldest = i;
                }
            }
            oldest
        }
    };
    state.voices[slot] = voice;
}

fn let_go(voice: &mut Voice) {
    if voice.stage != IDLE && voice.stage != RELEASING {
        voice.shape_at_release = mod_envelope(voice);
        voice.stage = RELEASING;
        voice.let_go_at = voice.time;
    }
}

/// The modulation envelope now, as the old engine's synth had it: straight
/// lines up, down to the sustain level, and down to 0 after release.
fn mod_envelope(v: &Voice) -> f32 {
    let [delay, attack, hold, decay, sustain, release] = v.shape;
    if v.let_go_at > 0.0 || v.stage == RELEASING {
        let gone = v.time - v.let_go_at;
        return (v.shape_at_release * (release - gone) / release).max(0.0);
    }
    let t = v.time;
    if t < delay {
        0.0
    } else if t < delay + attack {
        (t - delay) / attack
    } else if t < delay + attack + hold {
        1.0
    } else {
        ((delay + attack + hold + decay - t) / decay).max(sustain)
    }
}

/// A triangle from -1 to 1 starting at 0 and rising, after its delay.
fn triangle(lfo: [f32; 2], time: f32) -> f32 {
    let [delay, period] = lfo;
    if period <= 0.0 || time < delay {
        return 0.0;
    }
    let turns = (time - delay) / period;
    let phase = turns - (turns as u32) as f32;
    if phase < 0.25 {
        4.0 * phase
    } else if phase < 0.75 {
        4.0 * (0.5 - phase)
    } else {
        4.0 * (phase - 1.0)
    }
}

/// Work out what the envelope and the LFOs do to pitch, cutoff and loudness
/// for the next `CONTROL` frames.
fn modulate(v: &mut Voice, rate: f32) {
    let shape = mod_envelope(v);
    let (lfo, vibrato) = (triangle(v.lfo[0], v.time), triangle(v.lfo[1], v.time));
    let cents = v.to_pitch[0] * lfo + v.to_pitch[1] * vibrato + v.to_pitch[2] * shape;
    v.pitch = exp2(cents as f64 / 1200.0);
    v.swell = if abs(v.to_volume) > 0.05 {
        decibels(v.to_volume * lfo)
    } else {
        1.0
    };
    if v.filter == 1 && (v.to_cutoff[0] != 0.0 || v.to_cutoff[1] != 0.0) {
        let cents = v.to_cutoff[0] * lfo + v.to_cutoff[1] * shape;
        let wanted = v.cutoff * exp2(cents as f64 / 1200.0) as f32;
        // A move is held to between half and twice the last, against pops.
        v.moved = wanted.clamp(0.5 * v.moved, 2.0 * v.moved);
        lowpass(v, rate);
    }
}

/// Set a voice's low-pass coefficients for its cutoff `moved` and its Q.
fn lowpass(v: &mut Voice, rate: f32) {
    // tan is tame up to 45% of the rate; above that the filter is all but open.
    let t = tan(core::f32::consts::PI * v.moved.min(0.45 * rate) / rate);
    let k = 1.0 / v.q;
    let a1 = 1.0 / (1.0 + t * (t + k));
    v.a = [a1, t * a1, t * t * a1, 0.0];
}

/// One frame of the volume envelope: delay, a straight rise, hold, a fall
/// in decibels to the sustain level, and a fall in decibels after release.
fn envelope(voice: &mut Voice) -> f32 {
    match voice.stage {
        WAIT => {
            if voice.left == 0 {
                voice.stage = RISE;
            } else {
                voice.left -= 1;
            }
        }
        RISE => {
            voice.level += voice.rise;
            if voice.level >= 1.0 {
                voice.level = 1.0;
                voice.stage = HOLDING;
            }
        }
        HOLDING => {
            if voice.hold == 0 {
                voice.stage = FALL;
            } else {
                voice.hold -= 1;
            }
        }
        FALL => {
            voice.level *= voice.fall;
            if voice.level <= voice.sustain {
                voice.level = voice.sustain;
                voice.stage = SUSTAINING;
            }
            if voice.level <= SILENCE {
                voice.level = 0.0;
                voice.stage = IDLE;
            }
        }
        SUSTAINING => {}
        _ => {
            voice.level *= voice.release;
            if voice.level <= SILENCE {
                voice.level = 0.0;
                voice.stage = IDLE;
            }
        }
    }
    if voice.stage == SUSTAINING && voice.level <= SILENCE {
        voice.stage = IDLE;
    }
    voice.level
}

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

/// e to the power `x`.
fn exp(x: f32) -> f32 {
    exp2(x as f64 * core::f64::consts::LOG2_E) as f32
}

/// The gain of `db` decibels.
fn decibels(db: f32) -> f32 {
    exp2(db as f64 * (core::f64::consts::LOG2_10 / 20.0)) as f32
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

/// Tangent of `x` radians from 0 to 1.42 (as in audio.filter).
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
