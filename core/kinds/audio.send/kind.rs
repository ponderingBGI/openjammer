/// The part of the sound that goes on now, as it moves to where `amount` puts
/// it. It begins with none, so that one put in under a held sound does not click.
pub struct State {
    now: f32,
}

/// How long a change from nothing to all of it takes, in seconds: the pace of
/// `audio.out`'s fader, so that a hand on it does not click.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    let to = p.value(IN_AMOUNT);
    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let from = state.now;
    let mut end = to;
    // The output has as many channels as the input, each given the same part.
    for channel in 0..p.channels(IN_AUDIO) {
        let mut now = from;
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            now += (to - now).clamp(-pace, pace);
            *out = x * now;
        }
        end = now;
    }
    state.now = end;
}
