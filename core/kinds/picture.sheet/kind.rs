pub struct State;

fn fit(pic: Picture, width: usize, height: usize) -> (usize, usize) {
    let scale = (width as f64 / pic.width as f64)
        .min(height as f64 / pic.height as f64)
        .min(1.0);
    let scaled = |side: usize| ((side as f64 * scale + 0.5) as usize).max(1);
    (scaled(pic.width), scaled(pic.height))
}

// Give each source pixel to exactly one output pixel. Average in premultiplied
// linear light so a colour behind fully transparent pixels cannot bleed out.
fn tile(pic: Picture, width: usize, height: usize, stride: usize, out: &mut [u8]) {
    let row = |y: usize| (y as u64 * pic.height as u64 / height as u64) as usize;
    let col = |x: usize| (x as u64 * pic.width as u64 / width as u64) as usize;
    for y in 0..height {
        let dst = &mut out[y * stride..y * stride + width * 4];
        if width == pic.width && height == pic.height {
            dst.copy_from_slice(&pic.pixels[y * width * 4..(y + 1) * width * 4]);
            continue;
        }
        for (x, pixel) in dst.chunks_exact_mut(4).enumerate() {
            let mut light = [0.0f64; 3];
            let mut alpha = 0u64;
            let (left, right) = (col(x), col(x + 1));
            for line in row(y)..row(y + 1) {
                let at = line * pic.width;
                for src in pic.pixels[4 * (at + left)..4 * (at + right)].chunks_exact(4) {
                    alpha += src[3] as u64;
                    for c in 0..3 {
                        light[c] += (linear_light(src[c]) * src[3] as f32) as f64;
                    }
                }
            }
            let area = ((right - left) * (row(y + 1) - row(y))) as u64;
            for c in 0..3 {
                pixel[c] = srgb_byte((light[c] / alpha.max(1) as f64) as f32);
            }
            pixel[3] = ((alpha + area / 2) / area) as u8;
        }
    }
}

pub fn process(_: &mut State, p: &Ports) {
    let photos = [IN_IMAGE, IN_IMAGE2, IN_IMAGE3, IN_IMAGE4]
        .into_iter()
        .map(|port| p.picture(port))
        .filter(|pic| !pic.pixels.is_empty());
    let count = photos.clone().count();
    p.set(OUT_COUNT, count as f32);
    if count == 0 {
        return;
    }

    let gap = p.value(IN_GAP).clamp(0.0, 128.0) as usize;
    let gaps = (count - 1) * gap;
    let max_width = (4096 - gaps) / count;
    let max_height = (p.value(IN_HEIGHT) as usize).clamp(1, 1024);
    let tiles = photos.map(|pic| (pic, fit(pic, max_width, max_height)));
    let (width, height) = tiles
        .clone()
        .fold((gaps, 0), |(w, h), (_, (tw, th))| (w + tw, h.max(th)));
    let pixels = p.new_picture(OUT_PICTURE, width, height);
    pixels.fill(255);
    let mut left = 0;
    for (pic, (tw, th)) in tiles {
        let top = (height - th) / 2;
        tile(
            pic,
            tw,
            th,
            width * 4,
            &mut pixels[4 * (top * width + left)..],
        );
        left += tw + gap;
    }
}
