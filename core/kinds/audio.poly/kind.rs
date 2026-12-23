/// Voices that can sound at once.
const VOICES: usize = 8;
/// Below this loudness a voice that is let go is silent and free.
const QUIET: f32 = 0.0001;

/// One voice: its key and channel, where its wave is, how loud it is,
/// whether its key is down, whether the pedal holds it, and when it started.
#[derive(Clone, Copy)]
pub struct Voice {
    key: u32,
    channel: u32,
    phase: f32,
    loudness: f32,
    velocity: f32,
    down: u32,
    held: u32,
    started: u32,
}

pub struct State {
    voices: [Voice; VOICES],
    /// Notes started so far, to find the oldest voice.
    count: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    let rate = p.sample_rate;
    let rise = 1.0 / (p.value(IN_ATTACK) * rate);
    // Falls to a thousandth (-60 dB) in `release` seconds.
    let fall = 1.0 - 6.9 * smoothing(p.value(IN_RELEASE), rate);
    let pedal = p.value(IN_SUSTAIN) >= 0.5;
    let bend = p.value(IN_BEND) * p.value(IN_RANGE);
    let level = p.value(IN_LEVEL);
    if !pedal {
        for voice in state.voices.iter_mut() {
            voice.held = 0;
        }
    }
    // Nothing sounds and nothing starts: silence, for next to no work.
    let events = p.events(IN_NOTES);
    if events.is_empty() && state.voices.iter().all(|v| v.down == 0 && v.loudness <= 0.0) {
        p.output(OUT_AUDIO).fill(0.0);
        return;
    }
    let mut steps = [0.0f32; VOICES];
    for (step, voice) in steps.iter_mut().zip(state.voices.iter()) {
        *step = key_hz(voice.key as f32 + bend) / rate;
    }
    let mut next = 0;
    for (frame, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        // Notes take effect on their own frame, not at the block's start.
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(note) = events[next].note() {
                let (key, channel) = (note.key as u32, note.channel as u32);
                if note.on {
                    let at = choose(state, key, channel);
                    state.count += 1;
                    let voice = &mut state.voices[at];
                    // A voice taken from another key starts its attack
                    // from silence, as a free one does.
                    if (voice.key, voice.channel) != (key, channel) {
                        voice.loudness = 0.0;
                    }
                    if voice.loudness <= 0.0 {
                        voice.phase = 0.0;
                    }
                    voice.key = key;
                    voice.channel = channel;
                    voice.velocity = note.velocity;
                    voice.down = 1;
                    voice.held = 0;
                    voice.started = state.count;
                    steps[at] = key_hz(key as f32 + bend) / rate;
                } else {
                    for voice in state.voices.iter_mut() {
                        if (voice.key, voice.channel) == (key, channel) && voice.down == 1 {
                            voice.down = 0;
                            voice.held = pedal as u32;
                        }
                    }
                }
            }
            next += 1;
        }
        let mut sum = 0.0;
        for (voice, step) in state.voices.iter_mut().zip(steps.iter()) {
            if voice.down == 1 {
                voice.loudness = (voice.loudness + rise).min(1.0);
            } else if voice.held == 0 && voice.loudness > 0.0 {
                voice.loudness *= fall;
                if voice.loudness < QUIET {
                    voice.loudness = 0.0;
                }
            }
            if voice.loudness <= 0.0 {
                continue;
            }
            // A sine with some saw in it: brighter the harder it is played.
            let saw = 2.0 * voice.phase - 1.0;
            let bright = 0.5 * voice.velocity;
            let tone = sine(voice.phase) * (1.0 - bright) + saw * bright;
            sum += tone * voice.loudness * voice.velocity;
            voice.phase += step;
            voice.phase -= (voice.phase as i32) as f32;
        }
        *out = sum * level;
    }
}

/// The voice for a new note of `key` on `channel`: the one already playing
/// that key there, a silent one, or else the one that started first.
fn choose(state: &State, key: u32, channel: u32) -> usize {
    let voices = &state.voices;
    let sounding = |v: &Voice| v.loudness > 0.0 || v.down == 1;
    let same = |v: &Voice| v.key == key && v.channel == channel;
    if let Some(at) = voices.iter().position(|v| same(v) && sounding(v)) {
        return at;
    }
    if let Some(at) = voices.iter().position(|v| !sounding(v)) {
        return at;
    }
    let mut oldest = 0;
    for (at, voice) in voices.iter().enumerate() {
        if voice.started < voices[oldest].started {
            oldest = at;
        }
    }
    oldest
}
