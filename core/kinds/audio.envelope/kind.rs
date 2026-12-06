/// The level the follower has reached.
pub struct State {
    level: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let up = smoothing(p.value(IN_ATTACK), p.sample_rate);
    let down = smoothing(p.value(IN_RELEASE), p.sample_rate);
    for sample in p.input(IN_AUDIO) {
        let loud = abs(*sample);
        let k = if loud > state.level { up } else { down };
        state.level += k * (loud - state.level);
    }
    p.set(OUT_LEVEL, state.level);
}
