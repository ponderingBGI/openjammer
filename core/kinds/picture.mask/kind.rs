pub struct State;

// Use the same clipped pixel edges as picture.crop.
fn bounds(start: f32, length: f32, side: usize) -> (f32, f32) {
    let edge = |part: f32| (part.clamp(0.0, 1.0) * side as f32 + 0.5) as usize as f32;
    let (lo, hi) = (edge(start), edge(start + length));
    ((lo + hi) * 0.5, (hi - lo) * 0.5)
}

pub fn process(_: &mut State, p: &Ports) {
    let pic = p.picture(IN_PICTURE);
    if pic.pixels.is_empty() {
        p.set_text(OUT_SAID, "connect a picture to set the mask size");
        return;
    }
    let ellipse = match p.text(IN_SHAPE) {
        "box" => false,
        "ellipse" => true,
        _ => {
            p.set_text(OUT_SAID, "choose box or ellipse for shape");
            return;
        }
    };
    let (cx, rx) = bounds(p.value(IN_X), p.value(IN_W), pic.width);
    let (cy, ry) = bounds(p.value(IN_Y), p.value(IN_H), pic.height);
    let feather = p.value(IN_FEATHER).clamp(0.0, 0.25) * pic.width.min(pic.height) as f32;
    let out = p.new_picture(OUT_MASK, pic.width, pic.height);
    for (y, row) in out.chunks_exact_mut(pic.width * 4).enumerate() {
        let dy = (y as f32 + 0.5 - cy).abs();
        for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
            let dx = (x as f32 + 0.5 - cx).abs();
            let mut depth = (rx - dx).min(ry - dy);
            if ellipse && depth > 0.0 {
                let (u, v) = (dx / rx, dy / ry);
                let radius = root(u * u + v * v);
                // The slope of the normalised radius converts the distance
                // near the rim back to pixels, even on a long, thin ellipse.
                if radius > 0.0 {
                    let (a, b) = (u / rx, v / ry);
                    depth = depth.min((1.0 - radius) * radius / root(a * a + b * b));
                }
            }
            let grey = if depth <= 0.0 {
                0
            } else if depth >= feather {
                255
            } else {
                (255.0 * depth / feather + 0.5) as u8
            };
            pixel.copy_from_slice(&[grey, grey, grey, 255]);
        }
    }
}
