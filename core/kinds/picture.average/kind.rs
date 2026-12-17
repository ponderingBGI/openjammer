pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let picture = p.picture(IN_PICTURE);
    let count = picture.width * picture.height;
    if count == 0 {
        p.set_colour(OUT_COLOUR, [0.0, 0.0, 0.0, 0.0]);
        p.set(OUT_BRIGHTNESS, 0.0);
        return;
    }
    let mut sum = [0.0f32; 4];
    for pixel in picture.pixels.chunks_exact(4) {
        for c in 0..3 {
            sum[c] += linear_light(pixel[c]);
        }
        sum[3] += pixel[3] as f32 / 255.0;
    }
    let mean = sum.map(|total| total / count as f32);
    p.set_colour(OUT_COLOUR, mean);
    // How bright the eye finds it: green counts most and blue least.
    p.set(OUT_BRIGHTNESS, 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]);
}
