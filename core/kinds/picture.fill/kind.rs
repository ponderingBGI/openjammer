pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (width, height) = (p.value(IN_WIDTH) as usize, p.value(IN_HEIGHT) as usize);
    let (from, to, blend) = (p.colour(IN_COLOUR), p.colour(IN_TO), p.value(IN_BLEND));
    let pixels = p.new_picture(OUT_PICTURE, width, height);
    for (row, line) in pixels.chunks_exact_mut(width * 4).enumerate() {
        // With `blend` at 0 every row is `colour`. At 1 the rows run from
        // `colour` at the top to `to` at the bottom.
        let down = blend * row as f32 / (height.max(2) - 1) as f32;
        let mut pixel = [0u8; 4];
        for i in 0..3 {
            pixel[i] = srgb_byte(from[i] + (to[i] - from[i]) * down);
        }
        let alpha = from[3] + (to[3] - from[3]) * down;
        pixel[3] = (alpha.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        for out in line.chunks_exact_mut(4) {
            out.copy_from_slice(&pixel);
        }
    }
}
