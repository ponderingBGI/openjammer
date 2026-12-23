/// How finely linear light is looked up. The darkest two bytes are further
/// apart than one step, so a step never holds more than one change of byte.
const STEPS: usize = 4096;

pub struct State {
    /// The byte nearest to the light where each step begins, once `ready`.
    bytes: [u8; STEPS + 1],
    ready: bool,
}

impl State {
    /// `srgb_byte`, without its search: a video asks for millions a second.
    #[inline(always)]
    fn byte(&self, light: f32) -> u8 {
        let byte = self.bytes[((light * STEPS as f32) as usize).min(STEPS)];
        let next = byte.saturating_add(1);
        let nearer_next = linear_light(next) - light < light - linear_light(byte);
        byte + (nearer_next && next != byte) as u8
    }
}

pub fn process(s: &mut State, p: &Ports) {
    if !s.ready {
        for (step, byte) in s.bytes.iter_mut().enumerate() {
            *byte = srgb_byte(step as f32 / STEPS as f32);
        }
        s.ready = true;
    }
    let (a, b, mix) = (p.picture(IN_A), p.picture(IN_B), p.value(IN_MIX));
    // With one picture missing, the other passes through.
    let (a, b) = match (a.pixels.is_empty(), b.pixels.is_empty()) {
        (true, true) => return,
        (true, false) => (b, b),
        (false, true) => (a, a),
        (false, false) => (a, b),
    };
    let pixels = p.new_picture(OUT_PICTURE, a.width, a.height);
    let same_size = (a.width, a.height) == (b.width, b.height);
    if mix == 0.0 || (mix == 1.0 && same_size) {
        pixels.copy_from_slice(if mix == 0.0 { a.pixels } else { b.pixels });
        return;
    }
    let (row_a, row_b) = (a.width * 4, b.width * 4);
    let rows = pixels.chunks_exact_mut(row_a).zip(a.pixels.chunks_exact(row_a));
    for (y, (out, from)) in rows.enumerate() {
        // `b` is read at the nearest pixel when its size differs.
        let to = &b.pixels[y * b.height / a.height * row_b..][..row_b];
        let pixels = out.chunks_exact_mut(4).zip(from.chunks_exact(4));
        if a.width == b.width {
            for ((out, from), to) in pixels.zip(to.chunks_exact(4)) {
                blend(s, out, from, to, mix);
            }
        } else {
            for (x, (out, from)) in pixels.enumerate() {
                let at = x * b.width / a.width * 4;
                blend(s, out, from, &to[at..at + 4], mix);
            }
        }
    }
}

#[inline(always)]
fn blend(s: &State, out: &mut [u8], from: &[u8], to: &[u8], mix: f32) {
    for c in 0..3 {
        out[c] = s.byte(linear_light(from[c]) * (1.0 - mix) + linear_light(to[c]) * mix);
    }
    out[3] = (from[3] as f32 * (1.0 - mix) + to[3] as f32 * mix + 0.5) as u8;
}
