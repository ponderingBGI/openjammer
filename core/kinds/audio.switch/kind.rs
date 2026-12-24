/// How far it is on now, as it moves to `on`.
pub struct State {
    level: f32,
    started: u32,
}

/// How long it takes from off to on, in seconds: the pace of `audio.out`'s
/// fader.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    if state.started == 0 {
        // Until it was there, the sound went through.
        (state.level, state.started) = (1.0, 1);
    }
    let on = p.value(IN_ON);
    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let from = state.level;
    for channel in 0..p.channels(IN_AUDIO) {
        state.level = from;
        let (audio, past) = (p.output_channel(OUT_AUDIO, channel), p.output_channel(OUT_PAST, channel));
        for ((audio, past), sound) in audio.iter_mut().zip(past).zip(p.input_channel(IN_AUDIO, channel)) {
            state.level += (on - state.level).clamp(-pace, pace);
            *audio = sound * state.level;
            *past = sound * (1.0 - state.level);
        }
    }
}
