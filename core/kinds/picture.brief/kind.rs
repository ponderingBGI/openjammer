pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    p.set_text(OUT_WORDS, p.text(IN_PROMPT));
    p.set_text(OUT_RATIO, p.text(IN_SHAPE));
    p.set_text(OUT_GENERATOR, p.text(IN_PROVIDER));
}
