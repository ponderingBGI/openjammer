pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let behind = p.picture(IN_BEHIND);
    let empty = behind.pixels.is_empty();
    let (width, height) = match empty {
        true => (p.value(IN_WIDTH) as usize, p.value(IN_HEIGHT) as usize),
        false => (behind.width, behind.height),
    };
    let pixels = p.new_picture(OUT_PICTURE, width, height);
    if empty {
        let back = p.colour(IN_BACK);
        let mut pixel = [0, 0, 0, (back[3].clamp(0.0, 1.0) * 255.0 + 0.5) as u8];
        for c in 0..3 {
            pixel[c] = srgb_byte(back[c]);
        }
        for out in pixels.chunks_exact_mut(4) {
            out.copy_from_slice(&pixel);
        }
    } else {
        pixels.copy_from_slice(behind.pixels);
    }

    let radius = p.value(IN_SIZE) * 0.5 * width.min(height) as f32;
    if radius <= 0.0 {
        return;
    }
    let (cx, cy) = (p.value(IN_X) * width as f32, p.value(IN_Y) * height as f32);
    // The edge fades over a pixel at least, inwards from the rim.
    let fade = (p.value(IN_SOFT) * radius).max(1.0);
    let sides = p.value(IN_SIDES) as usize;
    // Where each side of a polygon faces, and how far from the middle it is.
    let turn = p.value(IN_TURN);
    let mut faces = [(0.0, 0.0); 12];
    let faces = &mut faces[..if sides < 3 { 0 } else { sides }];
    let part = 1.0 / sides.max(3) as f32;
    for (i, face) in faces.iter_mut().enumerate() {
        // The first corner points up.
        let at = turn - 0.25 + (i as f32 + 0.5) * part;
        *face = (sine(at + 0.25), sine(at));
    }
    let near = radius * sine(0.25 + part * 0.5);

    let colour = p.colour(IN_COLOUR);
    let within = |middle: f32, side: usize| {
        let from = (middle - radius).max(0.0) as usize;
        from.min(side)..((middle + radius).max(0.0) as usize + 1).min(side)
    };
    let columns = within(cx, width);
    for y in within(cy, height) {
        let dy = y as f32 + 0.5 - cy;
        for x in columns.clone() {
            let dx = x as f32 + 0.5 - cx;
            // How far inside the rim, in pixels.
            let depth = if faces.is_empty() {
                radius - root(dx * dx + dy * dy)
            } else {
                let mut depth = f32::MAX;
                for (nx, ny) in faces.iter() {
                    depth = depth.min(near - (dx * nx + dy * ny));
                }
                depth
            };
            let cover = (depth / fade).min(1.0) * colour[3];
            if cover <= 0.0 {
                continue;
            }
            let at = (y * width + x) * 4;
            let out = &mut pixels[at..at + 4];
            for c in 0..3 {
                let light = linear_light(out[c]);
                out[c] = srgb_byte(light + (colour[c] - light) * cover);
            }
            out[3] = (out[3] as f32 + (255.0 - out[3] as f32) * cover + 0.5) as u8;
        }
    }
}
