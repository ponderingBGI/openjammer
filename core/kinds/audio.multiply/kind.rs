pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    // One sound times another, sample by sample: a VCA when `b` is slow and
    // at or above zero, ring modulation when both are tones.
    let (a, b) = (p.input(IN_A), p.input(IN_B));
    for ((out, a), b) in p.output(OUT_AUDIO).iter_mut().zip(a).zip(b) {
        *out = a * b;
    }
}
