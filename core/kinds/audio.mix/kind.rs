/// A mixer keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    // As wide as the wider of the two: a mono sound is as loud on both sides.
    let side = |port, channel: usize| p.input_channel(port, channel.min(p.channels(port) - 1));
    for channel in 0..p.channels(OUT_AUDIO) {
        let (a, b) = (side(IN_A, channel), side(IN_B, channel));
        for ((out, a), b) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(a).zip(b) {
            *out = a + b;
        }
    }
}
