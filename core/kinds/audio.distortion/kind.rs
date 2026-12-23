/// A distortion keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    // The curve of the old app's distortion, scaled so that a sample at full
    // level stays at full level: y = (1 + g) x / (1 + g |x|). At drive 0 it is
    // a straight line, at drive 1 a quiet sample is raised about 30 dB.
    let g = p.value(IN_DRIVE) * 31.830_99;
    let level = p.value(IN_LEVEL);
    for channel in 0..p.channels(IN_AUDIO) {
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            // Past full level the curve is flat, so every output stays within
            // `level`. A sample that is not a number is silence.
            let x = if x.is_nan() { 0.0 } else { x.clamp(-1.0, 1.0) };
            *out = (1.0 + g) * x / (1.0 + g * abs(x)) * level;
        }
    }
}
