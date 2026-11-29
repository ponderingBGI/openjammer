/// A mixer keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (a, b) = (p.input(IN_A), p.input(IN_B));
    for (i, out) in p.output(OUT_AUDIO).iter_mut().enumerate() {
        *out = a[i] + b[i];
    }
}
