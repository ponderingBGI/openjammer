/// Where the wave is in its cycle, 0..1.
pub struct State {
    phase: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let step = p.value(IN_FREQ) / p.sample_rate;
    let level = p.value(IN_LEVEL);
    for sample in p.output(OUT_AUDIO) {
        *sample = (2.0 * state.phase - 1.0) * level;
        state.phase += step;
        if state.phase >= 1.0 {
            // Drop the whole turns, however many one step added.
            state.phase -= (state.phase as i32) as f32;
        }
    }
}
