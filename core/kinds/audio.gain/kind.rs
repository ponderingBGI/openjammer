pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let gain = p.value(IN_GAIN);
    // The output has as many channels as the input: one or two.
    for channel in 0..p.channels(IN_AUDIO) {
        let input = p.input_channel(IN_AUDIO, channel);
        for (out, x) in p.output_channel(OUT_AUDIO, channel).iter_mut().zip(input) {
            *out = x * gain;
        }
    }
}
