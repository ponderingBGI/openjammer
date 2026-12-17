pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let input = p.input(IN_AUDIO);
    p.output_channel(OUT_AUDIO, 0).copy_from_slice(input);
    p.output_channel(OUT_AUDIO, 1).copy_from_slice(input);
}
