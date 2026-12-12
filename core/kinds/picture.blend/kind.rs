pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (a, b, mix) = (p.picture(IN_A), p.picture(IN_B), p.value(IN_MIX));
    // With one picture missing, the other passes through.
    let (a, b) = match (a.pixels.is_empty(), b.pixels.is_empty()) {
        (true, true) => return,
        (true, false) => (b, b),
        (false, true) => (a, a),
        (false, false) => (a, b),
    };
    let pixels = p.new_picture(OUT_PICTURE, a.width, a.height);
    for (i, out) in pixels.chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % a.width, i / a.width);
        let from = &a.pixels[i * 4..i * 4 + 4];
        // `b` is read at the nearest pixel when its size differs.
        let at = (y * b.height / a.height) * b.width + x * b.width / a.width;
        let to = &b.pixels[at * 4..at * 4 + 4];
        for c in 0..3 {
            let light = linear_light(from[c]) * (1.0 - mix) + linear_light(to[c]) * mix;
            out[c] = srgb_byte(light);
        }
        out[3] = (from[3] as f32 * (1.0 - mix) + to[3] as f32 * mix + 0.5) as u8;
    }
}
