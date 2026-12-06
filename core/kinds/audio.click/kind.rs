/// The click that sounds: how many frames are left of it and how long it
/// is, where its tone is in its cycle and how fast it turns, and how loud
/// it started.
pub struct State {
    left: f32,
    length: f32,
    phase: f32,
    turns_per_frame: f32,
    loudness: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let level = p.value(IN_LEVEL);
    let accent = p.value(IN_ACCENT);
    let pitch = p.value(IN_PITCH);
    let length = (p.value(IN_LENGTH) * p.sample_rate).max(1.0);
    let events = p.events(IN_CLICK);
    let mut next = 0;
    for (frame, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        // A click starts on its own frame. The first beat of a bar (a
        // trigger of 1) is louder by `accent` and a fifth higher.
        while next < events.len() && events[next].frame as usize <= frame {
            let first = events[next].value() == 1.0;
            state.left = length;
            state.length = length;
            state.phase = 0.0;
            state.turns_per_frame = pitch * if first { 1.5 } else { 1.0 } / p.sample_rate;
            state.loudness = if first { level } else { level / accent };
            next += 1;
        }
        if state.left <= 0.0 {
            *out = 0.0;
            continue;
        }
        // A tone that starts at its peak and falls in a straight line to
        // silence, so that each click is heard on its very frame.
        *out = sine(state.phase + 0.25) * state.loudness * state.left / state.length;
        state.left -= 1.0;
        state.phase += state.turns_per_frame;
        state.phase -= (state.phase as i32) as f32;
    }
}
