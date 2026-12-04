/// A scaler keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (low, high) = (p.value(IN_LOW), p.value(IN_HIGH));
    // Weighted ends, not `low + (high - low) * t`: the difference of two large
    // ends of opposite sign is not a finite number.
    let t = p.value(IN_VALUE);
    p.set(OUT_VALUE, low * (1.0 - t) + high * t);
}
