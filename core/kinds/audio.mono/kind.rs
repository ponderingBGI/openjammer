pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (left, right) = (p.input_channel(IN_AUDIO, 0), p.input_channel(IN_AUDIO, 1));
    for (i, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        *out = (left[i] + right[i]) * 0.5;
    }
}
