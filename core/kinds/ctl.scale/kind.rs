/// A scaler keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (low, high) = (p.value(IN_LOW), p.value(IN_HIGH));
    p.set(OUT_VALUE, low + (high - low) * p.value(IN_VALUE));
}
