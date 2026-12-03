pub struct State {
    left: f32,
    right: f32,
    started: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Equal power: the sound is as loud in the middle as at either side.
    // `sine` takes turns, and a quarter turn takes pan from left to right.
    let turn = (p.value(IN_PAN) + 1.0) * 0.125;
    let (left, right) = (sine(turn + 0.25), sine(turn));
    if state.started == 0 {
        (state.left, state.right, state.started) = (left, right, 1);
    }
    // Move to the new place over the block, so that turning pan never clicks.
    let step = 1.0 / p.frames.max(1) as f32;
    let (by_left, by_right) = ((left - state.left) * step, (right - state.right) * step);
    let input = p.input(IN_AUDIO);
    for (i, x) in input.iter().enumerate() {
        state.left += by_left;
        state.right += by_right;
        p.output_channel(OUT_AUDIO, 0)[i] = x * state.left;
        p.output_channel(OUT_AUDIO, 1)[i] = x * state.right;
    }
}
