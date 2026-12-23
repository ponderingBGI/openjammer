/// For each key that is held and was let through, the key it plays plus one.
pub struct State {
    plays: [u8; 128],
}

pub fn process(state: &mut State, p: &Ports) {
    let low = p.value(IN_LOW);
    let high = p.value(IN_HIGH);
    let transpose = p.value(IN_TRANSPOSE) as i32;
    for event in p.events(IN_NOTES) {
        let Some(note) = event.note() else { continue };
        let frame = event.frame as usize;
        let held = &mut state.plays[(note.key & 127) as usize];
        // The key it played ends, whatever the range and the transposing are by now.
        if *held > 0 && p.emit(OUT_NOTES, Event::note_off(frame, *held - 1)) {
            *held = 0;
        }
        let key = note.key as i32 + transpose;
        if note.on
            && (low..=high).contains(&(note.key as f32))
            && (0..=127).contains(&key)
            && p.emit(OUT_NOTES, Event::note_on(frame, key as u8, note.velocity))
        {
            *held = key as u8 + 1;
        }
    }
}
