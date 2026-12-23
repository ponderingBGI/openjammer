pub struct State;

const LIMIT: usize = 4096;

fn scaled(pic: Picture, scale: f64) -> (usize, usize) {
    let side = |n: usize| ((n as f64 * scale + 0.5) as usize).clamp(1, LIMIT);
    (side(pic.width), side(pic.height))
}

// The source interval under one output pixel. When enlarging, a one-pixel
// interval centred on the sample gives the two linear interpolation weights.
// Using this on both axes also handles shrinking one while enlarging the other.
fn samples(
    at: usize,
    count: usize,
    source: usize,
    step: f64,
) -> impl Iterator<Item = (usize, f64)> + Clone {
    let centre = source as f64 * 0.5 + (at as f64 + 0.5 - count as f64 * 0.5) * step;
    let span = step.max(1.0);
    let start = (centre - span * 0.5).clamp(0.0, source as f64 - span);
    let end = start + span;
    (start as usize..=(end as usize).min(source - 1))
        .take_while(move |&i| (i as f64) < end)
        .map(move |i| (i, end.min((i + 1) as f64) - start.max(i as f64)))
}

pub fn process(_: &mut State, p: &Ports) {
    let pic = p.picture(IN_PICTURE);
    if pic.pixels.is_empty() {
        p.set_text(OUT_SAID, "connect a picture to resize");
        return;
    }
    let fit = p.text(IN_FIT);
    if !matches!(fit, "stretch" | "contain" | "cover") {
        p.set_text(OUT_SAID, "choose stretch, contain or cover for fit");
        return;
    }

    let side = |port| ((p.value(port) + 0.5) as usize).min(LIMIT);
    let (mut width, mut height) = (side(IN_WIDTH), side(IN_HEIGHT));
    let (sw, sh) = (pic.width as f64, pic.height as f64);
    let auto = width == 0 || height == 0;
    if auto {
        let scale = match (width, height) {
            (0, 0) => 1.0,
            (0, h) => h as f64 / sh,
            (w, _) => w as f64 / sw,
        };
        (width, height) = scaled(pic, scale.min(LIMIT as f64 / sw.max(sh)));
    }

    // Contain centres a smaller destination. Cover samples a smaller,
    // centred region of the source without ever allocating the oversize frame.
    let (mut w, mut h) = (width, height);
    if !auto && fit == "contain" {
        (w, h) = scaled(pic, (width as f64 / sw).min(height as f64 / sh));
    }
    let (mut sx, mut sy) = (sw / w as f64, sh / h as f64);
    if !auto && fit == "cover" {
        sx = sx.min(sy);
        sy = sx;
    }
    let (left, top) = ((width - w) / 2, (height - h) / 2);
    let out = p.new_picture(OUT_PICTURE, width, height);
    for y in 0..h {
        let offset = ((top + y) * width + left) * 4;
        let row = &mut out[offset..offset + w * 4];
        if (w, h) == (pic.width, pic.height) {
            row.copy_from_slice(&pic.pixels[y * w * 4..(y + 1) * w * 4]);
            continue;
        }
        let rows = samples(y, h, pic.height, sy);
        for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
            let cols = samples(x, w, pic.width, sx);
            let mut light = [0.0; 3];
            let mut alpha = 0.0;
            for (j, dy) in rows.clone() {
                for (i, dx) in cols.clone() {
                    let at = (j * pic.width + i) * 4;
                    let src = &pic.pixels[at..at + 4];
                    let weight = dx * dy * src[3] as f64;
                    alpha += weight;
                    for c in 0..3 {
                        light[c] += weight * linear_light(src[c]) as f64;
                    }
                }
            }
            if alpha > 0.0 {
                for c in 0..3 {
                    pixel[c] = srgb_byte((light[c] / alpha) as f32);
                }
                pixel[3] = (alpha / (sx.max(1.0) * sy.max(1.0)) + 0.5) as u8;
            }
        }
    }
}
