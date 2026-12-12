/// The level each side is given now, as it moves to where `pan` puts it.
pub struct State {
    left: f32,
    right: f32,
    started: u32,
}

/// How long a side's level takes to go from silence to full, in seconds:
/// the pace of `audio.out`'s fader, so that turning pan never clicks.
const GLIDE: f32 = 0.01;

pub fn process(state: &mut State, p: &Ports) {
    // Equal power: the sound is as loud in the middle as at either side.
    // `sine` takes turns, and a quarter turn takes pan from left to right.
    let turn = (p.value(IN_PAN) + 1.0) * 0.125;
    let (left, right) = (sine(turn + 0.25), sine(turn));
    let stereo = p.channels(IN_AUDIO) >= 2;
    // A stereo sound keeps both sides in the middle, and pan turns down the
    // side it moves away from: the same curve, made full in the middle.
    let (left, right) = match stereo {
        true => {
            let middle = sine(0.125);
            ((left / middle).min(1.0), (right / middle).min(1.0))
        }
        false => (left, right),
    };
    if state.started == 0 {
        (state.left, state.right, state.started) = (left, right, 1);
    }
    let pace = 1.0 / (GLIDE * p.sample_rate).max(1.0);
    let toward = |from: f32, to: f32| from + (to - from).clamp(-pace, pace);
    let first = p.input_channel(IN_AUDIO, 0);
    let second = p.input_channel(IN_AUDIO, if stereo { 1 } else { 0 });
    for i in 0..first.len() {
        state.left = toward(state.left, left);
        state.right = toward(state.right, right);
        p.output_channel(OUT_AUDIO, 0)[i] = first[i] * state.left;
        p.output_channel(OUT_AUDIO, 1)[i] = second[i] * state.right;
    }
}
