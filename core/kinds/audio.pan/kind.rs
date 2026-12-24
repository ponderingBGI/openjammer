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
    // The middle leaves both sides as they are, and pan turns down the side
    // it moves away from, along a quarter of a sine: `sine` takes turns, and
    // an eighth of one is the middle.
    let turn = (p.value(IN_PAN) + 1.0) * 0.125;
    let middle = sine(0.125);
    let left = (sine(turn + 0.25) / middle).min(1.0);
    let right = (sine(turn) / middle).min(1.0);
    if state.started == 0 {
        (state.left, state.right, state.started) = (left, right, 1);
    }
    let first = p.input_channel(IN_AUDIO, 0);
    let second = p.input_channel(IN_AUDIO, if p.channels(IN_AUDIO) >= 2 { 1 } else { 0 });
    side(&mut state.left, left, first, p.output_channel(OUT_AUDIO, 0), p.sample_rate);
    side(&mut state.right, right, second, p.output_channel(OUT_AUDIO, 1), p.sample_rate);
}

/// Give one side its sound at the level `now`, on its way to `to`.
fn side(now: &mut f32, to: f32, input: &[f32], output: &mut [f32], rate: f32) {
    // A level at rest: one multiplication, which takes four samples at a time.
    if *now == to {
        for (out, x) in output.iter_mut().zip(input) {
            *out = x * to;
        }
        return;
    }
    let pace = 1.0 / (GLIDE * rate).max(1.0);
    for (out, x) in output.iter_mut().zip(input) {
        *now += (to - *now).clamp(-pace, pace);
        *out = x * *now;
    }
}
