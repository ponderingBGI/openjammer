/// The kind keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let value = p.value(IN_A) + p.value(IN_B);
    // Two large numbers can give more than an f32 holds. Keep to the largest
    // finite number instead of publishing an infinity.
    p.set(OUT_VALUE, value.clamp(-f32::MAX, f32::MAX));
}
