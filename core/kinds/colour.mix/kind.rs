pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (a, b, mix) = (p.colour(IN_A), p.colour(IN_B), p.value(IN_MIX));
    let mut out = [0.0; 4];
    for i in 0..4 {
        out[i] = a[i] + (b[i] - a[i]) * mix;
    }
    p.set_colour(OUT_COLOUR, out);
}
