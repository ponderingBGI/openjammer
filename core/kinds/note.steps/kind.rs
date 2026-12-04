/// The step the next trigger plays, and the key that is sounding plus one
/// (zero when nothing sounds).
pub struct State {
    next: u32,
    sounding: u32,
}

pub fn process(state: &mut State, p: &Ports) {
    let keys = [IN_S1, IN_S2, IN_S3, IN_S4, IN_S5, IN_S6, IN_S7, IN_S8];
    let length = p.value(IN_LENGTH) as u32;
    for trigger in p.events(IN_STEP) {
        let frame = trigger.frame as usize;
        if state.sounding > 0 {
            // A full list drops the release, so it is tried again next step.
            if p.emit(OUT_NOTES, Event::note_off(frame, (state.sounding - 1) as u8)) {
                state.sounding = 0;
            }
        }
        let key = p.value(keys[(state.next % length) as usize]);
        if key >= 0.0
            && state.sounding == 0
            && p.emit(OUT_NOTES, Event::note_on(frame, key as u8, p.value(IN_VELOCITY)))
        {
            state.sounding = key as u32 + 1;
        }
        state.next = (state.next + 1) % length;
    }
}
