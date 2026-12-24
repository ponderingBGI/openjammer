/// Where the wave is in its cycle, 0..1.
pub struct State {
    phase: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let wheel = p.value(IN_WHEEL).clamp(0.0, 1.0);
    if wheel == 0.0 {
        // With the wheel down it is the bend to the bit, and the next wave
        // begins where the pitch is.
        state.phase = 0.0;
        p.set(OUT_BEND, p.value(IN_BEND));
        return;
    }
    let wave = sine(state.phase) * wheel * p.value(IN_DEPTH);
    p.set(OUT_BEND, (p.value(IN_BEND) + wave).clamp(-1.0, 1.0));
    state.phase += p.value(IN_RATE) * p.seconds();
    state.phase -= (state.phase as i32) as f32;
}
