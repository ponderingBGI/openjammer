pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    p.set(OUT_MOVE, (p.value(IN_BY) - p.value(IN_REST)) * p.value(IN_DEPTH));
}
