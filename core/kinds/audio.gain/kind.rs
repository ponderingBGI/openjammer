/// The gain the sound is given now, as it moves to where `gain` puts it.
pub struct State {
    now: f32,
    started: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    let to = p.value(IN_GAIN);
    // How long a change from silence to 1 takes. None: the gain is the one
    // set, from the block it is set in.
    let glide = p.value(IN_GLIDE);
    if state.started == 0 || glide <= 0.0 {
        (state.now, state.started) = (to, 1);
    }
    // A gain at rest: one multiplication, which takes four samples at a time.
    if state.now == to {
        for channel in 0..p.channels(IN_AUDIO) {
            let input = p.input_channel(IN_AUDIO, channel);
            for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
                *out = x * to;
            }
        }
        return;
    }
    let pace = 1.0 / (glide * p.sample_rate).max(1.0);
    let from = state.now;
    let mut end = to;
    // The output has as many channels as the input: one or two, each given
    // the same gain.
    for channel in 0..p.channels(IN_AUDIO) {
        let mut now = from;
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            now += (to - now).clamp(-pace, pace);
            let gain = now;
            *out = x * gain;
        }
        end = now;
    }
    state.now = end;
}
