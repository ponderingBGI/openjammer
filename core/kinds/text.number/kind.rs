pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    let digits = p.value(IN_DIGITS) as usize;
    p.write(OUT_TEXT, format_args!("{:.*}", digits, p.value(IN_VALUE)));
}
