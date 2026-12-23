/// How long it takes to get out of the way, in seconds.
const ATTACK: f32 = 0.003;

/// How far out of the way the sound is, from 0 to 1.
pub struct State {
    away: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let depth = p.value(IN_DEPTH);
    let level = p.value(IN_LEVEL);
    let attack = smoothing(ATTACK, p.sample_rate);
    let release = smoothing(p.value(IN_RELEASE), p.sample_rate);
    for n in 0..p.frames {
        let hit = (0..p.channels(IN_BY)).any(|side| abs(p.input_channel(IN_BY, side)[n]) >= level);
        state.away += if hit { attack * (1.0 - state.away) } else { -release * state.away };
        if state.away < 1.0e-9 {
            state.away = 0.0;
        }
        let gain = 1.0 - depth * state.away;
        for channel in 0..p.channels(IN_AUDIO) {
            p.output_channel(OUT_AUDIO, channel)[n] = p.input_channel(IN_AUDIO, channel)[n] * gain;
        }
    }
}
