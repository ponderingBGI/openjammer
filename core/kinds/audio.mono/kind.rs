pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (left, right) = (p.input_channel(IN_AUDIO, 0), p.input_channel(IN_AUDIO, 1));
    for ((out, left), right) in p.output(OUT_AUDIO).iter_mut().zip(left).zip(right) {
        *out = (left + right) * 0.5;
    }
}
