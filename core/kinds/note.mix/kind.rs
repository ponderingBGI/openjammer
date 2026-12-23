/// How many times each key is held, on the two inputs together.
pub struct State {
    held: [u8; 128],
}

pub fn process(state: &mut State, p: &Ports) {
    let (mut a, mut b) = (p.events(IN_A), p.events(IN_B));
    loop {
        // The earlier of the two next notes.
        let from = match (a.first(), b.first()) {
            (None, None) => return,
            (Some(x), Some(y)) if y.frame < x.frame => &mut b,
            (None, _) => &mut b,
            _ => &mut a,
        };
        let event = from[0];
        *from = &from[1..];
        let Some(note) = event.note() else { continue };
        let held = &mut state.held[(note.key & 127) as usize];
        if note.on {
            *held = held.saturating_add(1);
            p.emit(OUT_NOTES, event);
        } else {
            // A key held on both ends with the last of them.
            *held = held.saturating_sub(1);
            if *held == 0 {
                p.emit(OUT_NOTES, event);
            }
        }
    }
}
