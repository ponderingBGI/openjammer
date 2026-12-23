/// How loud it is now, 0..1.
pub struct State {
    loud: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let (up, down) = (smoothing(0.005, p.sample_rate), smoothing(0.2, p.sample_rate));
    for sample in p.input(IN_AUDIO) {
        let now = abs(*sample);
        let k = if now > state.loud { up } else { down };
        state.loud += k * (now - state.loud);
    }
    // The root spreads what is quiet, as an ear hears it: a sound a quarter
    // as high moves the number half as far.
    let t = root(state.loud).min(1.0);
    p.set(OUT_LEVEL, p.value(IN_LOW) * (1.0 - t) + p.value(IN_HIGH) * t);
}
