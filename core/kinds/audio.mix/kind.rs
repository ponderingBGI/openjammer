/// A mixer keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (a, b) = (p.input(IN_A), p.input(IN_B));
    for ((out, a), b) in p.output(OUT_AUDIO).iter_mut().zip(a).zip(b) {
        *out = a + b;
    }
}
