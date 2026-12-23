/// Which white key each of the twelve is, or lies above.
const WHITE: [u8; 12] = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];

pub struct State {
    value: f32,
    played: bool,
}

pub fn process(state: &mut State, p: &Ports) {
    let (low, high) = (p.value(IN_LOW), p.value(IN_HIGH));
    for event in p.events(IN_NOTES) {
        let Some(note) = event.note().filter(|note| note.on) else {
            continue;
        };
        state.played = true;
        state.value = if p.value(IN_WHOLE) >= 0.5 {
            let steps = (high - low).max(0.0) as usize + 1;
            low + (WHITE[(note.key % 12) as usize] as usize % steps) as f32
        } else {
            // Four octaves, from C2 to C6: what most keyboards have.
            low + (high - low) * ((note.key as f32 - 36.0) / 48.0).clamp(0.0, 1.0)
        };
    }
    p.set(OUT_VALUE, if state.played { state.value } else { p.value(IN_FIRST) });
}
