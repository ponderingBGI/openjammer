/// A gain keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let gain = p.value(IN_GAIN);
    for (out, sample) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {
        *out = sample * gain;
    }
}
