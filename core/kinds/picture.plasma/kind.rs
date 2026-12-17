pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (width, height) = (p.value(IN_WIDTH) as usize, p.value(IN_HEIGHT) as usize);
    let (low, high) = (p.colour(IN_LOW), p.colour(IN_HIGH));
    let (seed, size) = (p.value(IN_SEED), p.value(IN_SIZE));
    // Four waves across the picture, each turned and shifted by the seed.
    let turn = |n: f32| sine(seed * 0.618 + n * 0.25);
    let pixels = p.new_picture(OUT_PICTURE, width, height);
    for (i, out) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (i % width) as f32 / width as f32 * size;
        let y = (i / width) as f32 / width as f32 * size;
        let mut sum = 0.0;
        for n in 0..4 {
            let n = n as f32;
            let along = x * turn(n) + y * turn(n + 1.0);
            sum += sine(along * (0.5 + 0.35 * n) + seed * (0.37 + n));
        }
        let mix = sum / 8.0 + 0.5;
        for c in 0..3 {
            out[c] = srgb_byte(low[c] + (high[c] - low[c]) * mix);
        }
        out[3] = ((low[3] + (high[3] - low[3]) * mix).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    }
}
