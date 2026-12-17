pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let [red, green, blue, alpha] = p.colour(IN_COLOUR);
    p.set(OUT_RED, red);
    p.set(OUT_GREEN, green);
    p.set(OUT_BLUE, blue);
    p.set(OUT_ALPHA, alpha);
}
