/// How far the slow wave has gone, in turns, and the depth it has glided to.
pub struct State {
    turn: f32,
    depth: f32,
    started: u32,
}

/// How steep the edges are when `shape` is 1: 3 ms at 5 Hz, which chops and does not click.
const STEEP: f32 = 20.0;

/// The loudest sample the tremolo takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

pub fn process(state: &mut State, p: &Ports) {
    let depth_to = p.value(IN_DEPTH);
    if state.started == 0 {
        (state.depth, state.started) = (depth_to, 1);
    }
    let glide = smoothing(0.02, p.sample_rate);
    let step = p.value(IN_RATE) / p.sample_rate;
    let shape = p.value(IN_SHAPE);
    // How strong the slow wave is, from the sine's and the chopped one's
    // strengths and what they have in common.
    let round = 1.0 - shape;
    let strong = 0.5 * round * round + 1.27 * round * shape + 0.98 * shape * shape;
    let last = p.channels(IN_AUDIO) - 1;
    let start = (state.turn, state.depth);
    for side in 0..2 {
        let (mut turn, mut depth) = start;
        let ahead = 0.5 * p.value(IN_SPREAD) * side as f32;
        let input = p.input_channel(IN_AUDIO, side.min(last));
        for (out, x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            depth += glide * (depth_to - depth);
            let wave = sine(turn + ahead);
            let wave = round * wave + shape * (STEEP * wave).clamp(-1.0, 1.0);
            turn += step;
            if turn >= 1.0 {
                turn -= 1.0;
            }
            // As much louder as softer, so it is as loud as what came in.
            let gain = (1.0 + depth * wave) / root(1.0 + depth * depth * strong);
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            *out = x * gain;
        }
        if side == 1 {
            (state.turn, state.depth) = (turn, depth);
        }
    }
}
