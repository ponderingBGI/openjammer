/// The filter's last output sample.
pub struct State {
    last: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    // One pole: move a fraction k of the way to the input on every sample.
    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;
    let k = w / (1.0 + w);
    for (out, sample) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {
        state.last += k * (sample - state.last);
        *out = state.last;
    }
}
