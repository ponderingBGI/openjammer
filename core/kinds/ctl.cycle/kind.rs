pub struct State {
    /// Where the wave is in its cycle, 0..1.
    phase: f32,
    /// Where the song was a block ago, in beats.
    at: f32,
}

/// What is left of `x` over the last whole number, also below zero.
fn part(x: f32) -> f32 {
    let left = x - (x as i32) as f32;
    if left < 0.0 { left + 1.0 } else { left }
}

pub fn process(state: &mut State, p: &Ports) {
    let beats = p.value(IN_BEATS).max(0.0625);
    let at = p.value(IN_POSITION);
    // While the song moves the wave is where the song is, after a seek or a
    // loop too. While it stands still the wave goes on at the song's tempo.
    if at != state.at {
        state.phase = part(at / beats);
        state.at = at;
    }
    let phase = state.phase;
    let up = match p.value(IN_SHAPE) as i32 {
        1 => phase,
        2 => 1.0 - phase,
        3 => {
            if phase < 0.5 {
                1.0
            } else {
                0.0
            }
        }
        // Lowest on the beat.
        _ => 0.5 - 0.5 * sine(part(phase + 0.25)),
    };
    let (low, high) = (p.value(IN_LOW), p.value(IN_HIGH));
    p.set(OUT_VALUE, low + (high - low) * up);
    state.phase = part(phase + p.value(IN_BPM) / 60.0 * p.seconds() / beats);
}
