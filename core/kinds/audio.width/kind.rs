/// The width the sound is at now, which glides to the `width` input, and
/// whether it has started.
pub struct State {
    width: f32,
    started: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    // Mid and side: the middle is what both sides share, the side what
    // tells them apart. Width scales the side and leaves the middle.
    let target = p.value(IN_WIDTH);
    if state.started == 0 {
        (state.width, state.started) = (target, 1);
    }
    // Follows a move in about 5 ms, so turning it never clicks. The same
    // one-pole as the old engine's width: exp(-1 / (0.005 * rate)).
    let keep = exp(-1.0 / (0.005 * p.sample_rate));
    let (left, right) = (p.input_channel(IN_AUDIO, 0), p.input_channel(IN_AUDIO, 1));
    let (out_left, out_right) = (p.output_channel(OUT_AUDIO, 0), p.output_channel(OUT_AUDIO, 1));
    let toward = |w: f32| flush(target + (w - target) * keep);
    let widen = |l: f32, r: f32, w: f32| {
        let mid = (l + r) * 0.5;
        let side = (l - r) * 0.5 * w;
        (mid + side, mid - side)
    };
    let mut w = state.width;
    let outs = out_left.iter_mut().zip(out_right.iter_mut());
    let frames = outs.zip(left.iter().zip(right));
    // A width at rest takes four samples at a time.
    if toward(w) == w {
        for ((out_l, out_r), (l, r)) in frames {
            (*out_l, *out_r) = widen(*l, *r, w);
        }
        return;
    }
    for ((out_l, out_r), (l, r)) in frames {
        w = toward(w);
        (*out_l, *out_r) = widen(*l, *r, w);
    }
    state.width = w;
}

/// e to the power `x`, to about one part in ten million.
fn exp(x: f32) -> f32 {
    let x = x as f64 * core::f64::consts::LOG2_E;
    if x < -126.0 {
        return 0.0;
    }
    // The whole number nearest to x, rounding down from a half.
    let mut whole = (x + 0.5) as i64;
    if whole as f64 > x + 0.5 {
        whole -= 1;
    }
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.35 by its series to the ninth power.
    let mut sum = 1.0;
    let mut term = 1.0;
    for n in 1..10 {
        term *= f / n as f64;
        sum += term;
    }
    (sum * f64::from_bits(((whole + 1023) as u64) << 52)) as f32
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
