/// The sample each side holds, how far it is to the next one, and the mix it has glided to.
pub struct State {
    held: [f32; 2],
    phase: f32,
    mix: f32,
    started: u32,
}

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e4;

/// How far apart two steps are: a sound at full level has `bits` of them, half
/// above silence and half below.
fn step_of(bits: f32) -> f32 {
    let whole = bits as i32;
    let step = f32::from_bits(((128 - whole) as u32) << 23);
    step * (1.0 - 0.5 * (bits - whole as f32))
}

pub fn process(state: &mut State, p: &Ports) {
    let mix_to = p.value(IN_MIX);
    if state.started == 0 {
        // The first sample is taken at once.
        (state.phase, state.mix, state.started) = (1.0, mix_to, 1);
    }
    let glide = smoothing(0.02, p.sample_rate);
    let on = (p.value(IN_RATE) / p.sample_rate).min(1.0);
    let step = step_of(p.value(IN_BITS));
    let start = (state.phase, state.mix);
    for side in 0..p.channels(IN_AUDIO) {
        let (mut phase, mut mix) = start;
        let mut held = state.held[side];
        let input = p.input_channel(IN_AUDIO, side);
        for (out, x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            if phase >= 1.0 {
                phase -= 1.0;
                let half = if x < 0.0 { -0.5 } else { 0.5 };
                held = (x / step + half) as i32 as f32 * step;
            }
            phase += on;
            mix += glide * (mix_to - mix);
            *out = x * (1.0 - mix) + held * mix;
        }
        state.held[side] = held;
        (state.phase, state.mix) = (phase, mix);
    }
}
