/// The kind keeps nothing between blocks.
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    for event in p.events(IN_NOTES) {
        let Some(note) = event.note().filter(|note| note.on) else {
            continue;
        };
        p.emit(OUT_PRESS, Event::trigger(event.frame as usize, note.velocity));
    }
}
