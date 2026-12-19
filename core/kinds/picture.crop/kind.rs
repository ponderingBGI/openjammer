pub struct State;

// Round the two edges independently so adjacent crops meet at the same pixel.
fn edges(start: f32, length: f32, side: usize) -> (usize, usize) {
    let edge = |part: f32| (part.clamp(0.0, 1.0) * side as f32 + 0.5) as usize;
    (edge(start), edge(start + length))
}

pub fn process(_: &mut State, p: &Ports) {
    let pic = p.picture(IN_PICTURE);
    if pic.pixels.is_empty() {
        p.set_text(OUT_SAID, "connect a picture to crop");
        return;
    }
    let (left, right) = edges(p.value(IN_X), p.value(IN_W), pic.width);
    let (top, bottom) = edges(p.value(IN_Y), p.value(IN_H), pic.height);
    if left >= right || top >= bottom {
        p.set_text(
            OUT_SAID,
            "empty crop. Move x or y inside the picture or increase w or h",
        );
        return;
    }
    let width = right - left;
    let out = p.new_picture(OUT_PICTURE, width, bottom - top);
    for (y, row) in (top..bottom).zip(out.chunks_exact_mut(width * 4)) {
        let start = (y * pic.width + left) * 4;
        row.copy_from_slice(&pic.pixels[start..start + width * 4]);
    }
}
