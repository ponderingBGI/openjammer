pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let ceiling = p.value(IN_CEILING);
    for channel in 0..p.channels(IN_AUDIO) {
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            *out = limit(*x, ceiling);
        }
    }
}

/// The old engine's master limiter: straight below half the ceiling, then a
/// curve that rises to three quarters of the ceiling as the sample rises to
/// the ceiling, and the ceiling itself from there up, a step of a quarter of
/// the ceiling. A sample that is not a number, or infinite, is silence.
fn limit(x: f32, ceiling: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    let knee = ceiling * 0.5;
    let size = abs(x);
    if size <= knee {
        return x;
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    if size >= ceiling {
        return sign * ceiling;
    }
    let span = ceiling - knee;
    let shaped = knee + span * (1.0 - 1.0 / (1.0 + (size - knee) / span));
    (sign * shaped).clamp(-ceiling, ceiling)
}
