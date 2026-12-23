/// A picture is told by its input, counted from 1; 0 is none.
pub struct State {
    shown: u32,
    before: u32,
    /// How far the fade to the one shown is, 0..1.
    faded: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Only the inputs that hold a picture are counted.
    let mut there = [0; 6];
    let mut count = 0;
    for input in [IN_A, IN_B, IN_C, IN_D, IN_E, IN_F] {
        if !p.picture(input).pixels.is_empty() {
            there[count] = input;
            count += 1;
        }
    }
    if count == 0 {
        return;
    }
    let pick = (p.value(IN_PICK).max(1.0) - 0.5) as usize;
    let input = there[pick % count];
    if state.shown != input as u32 + 1 {
        state.before = state.shown;
        state.shown = input as u32 + 1;
        state.faded = 0.0;
    }
    let fade = p.value(IN_FADE);
    state.faded = if fade > 0.0 { (state.faded + p.seconds() / fade).min(1.0) } else { 1.0 };

    let to = p.picture(input);
    let pixels = p.new_picture(OUT_PICTURE, to.width, to.height);
    let from = match state.before {
        before if before > 0 && state.faded < 1.0 => p.picture(before as usize - 1),
        _ => to,
    };
    if state.faded >= 1.0 || state.before == 0 || from.pixels.is_empty() {
        pixels.copy_from_slice(to.pixels);
        return;
    }
    let mix = state.faded;
    for (i, out) in pixels.chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % to.width, i / to.width);
        // The one that goes is read at the nearest pixel when its size differs.
        let at = (y * from.height / to.height) * from.width + x * from.width / to.width;
        let (old, new) = (&from.pixels[at * 4..at * 4 + 4], &to.pixels[i * 4..i * 4 + 4]);
        for c in 0..3 {
            let light = linear_light(old[c]) * (1.0 - mix) + linear_light(new[c]) * mix;
            out[c] = srgb_byte(light);
        }
        out[3] = (old[3] as f32 * (1.0 - mix) + new[3] as f32 * mix + 0.5) as u8;
    }
}
