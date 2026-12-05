/// Samples a line holds: a little over 2 seconds at 96 kHz.
const LENGTH: usize = 1 << 18;

/// The loudest sample the delay takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// A line of past samples for each of up to two channels, where the next one
/// is written, and the delay time the line has glided to, in samples.
pub struct State {
    lines: [[f32; LENGTH]; 2],
    write: u32,
    delay: f32,
    started: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    let target = (p.value(IN_TIME) * p.sample_rate).clamp(1.0, (LENGTH - 2) as f32);
    if state.started == 0 {
        (state.delay, state.started) = (target, 1);
    }
    // The time glides to a new setting over about 50 ms. Reading between two
    // samples makes the glide a change of pitch, as on tape, never a click.
    let glide = smoothing(0.05, p.sample_rate);
    let feedback = p.value(IN_FEEDBACK);
    let mix = p.value(IN_MIX);
    let channels = p.channels(IN_AUDIO).min(2);
    let start = (state.write, state.delay);
    for channel in 0..channels {
        let (mut write, mut delay) = start;
        let line = &mut state.lines[channel];
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            delay += glide * (target - delay);
            let back = write as f32 + LENGTH as f32 - delay;
            let whole = back as usize;
            let part = back - whole as f32;
            let a = line[whole % LENGTH];
            let b = line[(whole + 1) % LENGTH];
            let delayed = a + part * (b - a);
            line[write as usize] = flush(x + feedback * delayed);
            write = (write + 1) % LENGTH as u32;
            *out = x * (1.0 - mix) + delayed * mix;
        }
        if channel + 1 == channels {
            (state.write, state.delay) = (write, delay);
        }
    }
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
