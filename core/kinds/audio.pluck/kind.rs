/// Below this loudness the note is over (-120 dB).
const SILENCE: f32 = 1.0e-6;

/// One voice: where the wave is in its cycle, how fast it turns, and how
/// loud it is now.
pub struct State {
    phase: f32,
    turns_per_frame: f32,
    loudness: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Nothing sounds and nothing starts: silence, for next to no work.
    let events = p.events(IN_NOTES);
    if events.is_empty() && state.loudness <= 0.0 {
        p.output(OUT_AUDIO).fill(0.0);
        return;
    }
    // Falls to a thousandth (-60 dB) in `decay` seconds.
    let fade = 1.0 - 6.9 * smoothing(p.value(IN_DECAY), p.sample_rate);
    let level = p.value(IN_LEVEL);
    let mut next = 0;
    for (frame, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        // Notes take effect on their own frame, not at the block's start.
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(note) = events[next].note() {
                if note.on {
                    state.turns_per_frame = key_hz(note.key as f32) / p.sample_rate;
                    state.loudness = note.velocity;
                    state.phase = 0.0;
                }
            }
            next += 1;
        }
        // A saw that mellows as it fades, like a plucked string.
        let saw = 2.0 * state.phase - 1.0;
        let tone = saw * state.loudness + sine(state.phase) * (1.0 - state.loudness);
        *out = tone * state.loudness * level;
        state.loudness *= fade;
        if state.loudness < SILENCE {
            state.loudness = 0.0;
        }
        state.phase += state.turns_per_frame;
        state.phase -= (state.phase as i32) as f32;
    }
}
