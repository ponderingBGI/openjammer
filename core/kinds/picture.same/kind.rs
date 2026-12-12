pub struct State;

// Nearest sample at the centre of a common grid cell. On an axis that
// already fits, every source pixel is used.
fn centre(at: usize, side: usize, grid: usize) -> usize {
    ((2 * at + 1) as u64 * side as u64 / (2 * grid) as u64) as usize
}

fn pixel(pic: Picture, x: usize, y: usize, width: usize, height: usize) -> &[u8] {
    let index = centre(y, pic.height, height) * pic.width + centre(x, pic.width, width);
    &pic.pixels[4 * index..4 * index + 4]
}

pub fn process(_: &mut State, p: &Ports) {
    let (a, b) = (p.picture(IN_A), p.picture(IN_B));
    let width = a.width.min(b.width);
    let height = a.height.min(b.height);
    if width == 0 || height == 0 {
        p.set(OUT_VALID, 0.0);
        p.set(OUT_SAME, 0.0);
        p.set(OUT_SIMILARITY, 0.0);
        return;
    }

    p.set(OUT_VALID, 1.0);
    let same = a.width == b.width && a.height == b.height && a.pixels == b.pixels;
    p.set(OUT_SAME, if same { 1.0 } else { 0.0 });
    if same {
        p.set(OUT_SIMILARITY, 1.0);
        return;
    }

    let mut total = 0u64;
    for y in 0..height {
        for x in 0..width {
            let l = pixel(a, x, y, width, height);
            let r = pixel(b, x, y, width, height);
            let (la, ra) = (l[3] as u32, r[3] as u32);
            let mut delta = 0;
            for c in 0..3 {
                delta += (l[c] as u32 * la).abs_diff(r[c] as u32 * ra);
            }
            total += delta.max(la.abs_diff(ra) * 3 * 255) as u64;
        }
    }
    let full = (width * height) as u64 * 3 * 255 * 255;
    p.set(OUT_SIMILARITY, (1.0 - total as f64 / full as f64) as f32);
}
