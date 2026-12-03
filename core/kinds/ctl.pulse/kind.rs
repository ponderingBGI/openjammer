/// Frames left until the next tick. It starts at zero, so the first tick is
/// on the first frame.
pub struct State {
    wait: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let period = p.sample_rate / p.value(IN_RATE);
    let mut frame = state.wait;
    while frame < p.frames as f32 {
        p.emit(OUT_TICK, Event::trigger(frame as usize, 1.0));
        frame += period;
    }
    state.wait = frame - p.frames as f32;
}
