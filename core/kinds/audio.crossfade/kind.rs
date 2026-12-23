/// The level each sound is given now, as it moves to where `fade` puts it.
pub struct State {
    levels: [f32; 2],
    started: u32,
}

/// How long a level takes to go from silence to full, in seconds: the pace
/// of `audio.out`'s fader.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    // Equal power. `sine` takes turns, and a quarter turn takes one sound to the other.
    let turn = p.value(IN_FADE) * 0.25;
    let to = [sine(turn + 0.25), sine(turn)];
    if state.started == 0 {
        (state.levels, state.started) = (to, 1);
    }
    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let from = state.levels;
    // As wide as the wider of the two: a mono sound is as loud on both sides.
    let side = |port, channel: usize| p.input_channel(port, channel.min(p.channels(port) - 1));
    for channel in 0..p.channels(OUT_AUDIO) {
        state.levels = from;
        let (a, b) = (side(IN_A, channel), side(IN_B, channel));
        for ((out, a), b) in p
            .output_channel(OUT_AUDIO, channel)
            .iter_mut()
            .zip(a)
            .zip(b)
        {
            for (level, to) in state.levels.iter_mut().zip(to) {
                *level += (to - *level).clamp(-pace, pace);
            }
            *out = a * state.levels[0] + b * state.levels[1];
        }
    }
}
