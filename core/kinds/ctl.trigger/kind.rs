/// Where the number was: 0 not looked at yet, 1 down, 2 up. It has to fall
/// well under the half it rose past before it can press again, so that a knob
/// that trembles there presses once.
pub struct State {
    at: u32,
}

const DOWN: u32 = 1;
const UP: u32 = 2;

pub fn process(state: &mut State, p: &Ports) {
    let value = p.value(IN_VALUE);
    if value > 0.5 {
        // One that is up from the start was not pressed now.
        if state.at == DOWN {
            p.emit(OUT_PRESS, Event::trigger(0, 1.0));
        }
        state.at = UP;
    } else if value < 0.4 || state.at == 0 {
        state.at = DOWN;
    }
}
