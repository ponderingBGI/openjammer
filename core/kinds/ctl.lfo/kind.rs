/// Where the wave is in its cycle, 0..1.
pub struct State {
    phase: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    p.set(OUT_VALUE, 0.5 + 0.5 * sine(state.phase));
    state.phase += p.value(IN_RATE) * p.seconds();
    state.phase -= (state.phase as i32) as f32;
}
