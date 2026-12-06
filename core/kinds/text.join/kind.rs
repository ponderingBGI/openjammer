pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let (a, b) = (p.text(IN_A), p.text(IN_B));
    let between = if a.is_empty() || b.is_empty() { "" } else { p.text(IN_BETWEEN) };
    p.write(OUT_TEXT, format_args!("{a}{between}{b}"));
}
