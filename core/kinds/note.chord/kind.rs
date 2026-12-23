const SCALES: [[u8; 7]; 2] = [[0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10]];
/// As many chords as are held at once, and as many notes as one has.
const HELD: usize = 16;
const MOST: usize = 5;

pub struct State {
    /// The key each chord is held by, whether it is still down, and the notes
    /// it plays, each plus one.
    down: [bool; HELD],
    keys: [u8; HELD],
    plays: [[u8; MOST]; HELD],
}

/// The note `up` places above the key in the scale, two notes apart each. A
/// key between two notes of the scale is the lower one.
fn note_of(key: u8, root: u8, scale: &[u8; 7], up: usize) -> usize {
    let above = (key + 12 - root) % 12;
    let place = scale.iter().rposition(|step| *step <= above).unwrap_or(0) + 2 * up;
    (key + 12 * (place / 7) as u8 + scale[place % 7]).saturating_sub(above) as usize
}

impl State {
    fn sounds(&self, note: u8) -> bool {
        self.plays.iter().flatten().any(|one| *one == note)
    }

    /// End what the chord plays, but for the notes another one holds. What
    /// finds no room in this block stays, and ends in the next.
    fn end(&mut self, p: &Ports, frame: usize, chord: usize) {
        self.down[chord] = false;
        for i in 0..MOST {
            let note = core::mem::take(&mut self.plays[chord][i]);
            if note > 0 && !self.sounds(note) && !p.emit(OUT_NOTES, Event::note_off(frame, note - 1)) {
                self.plays[chord][i] = note;
            }
        }
    }

    fn free(&self, chord: usize) -> bool {
        !self.down[chord] && self.plays[chord] == [0; MOST]
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let chosen = |port: usize| (p.value(port) + 0.5) as usize;
    let root = chosen(IN_KEY) as u8;
    let scale = &SCALES[chosen(IN_SCALE)];
    let size = 3 + chosen(IN_SIZE);
    for chord in 0..HELD {
        if !state.down[chord] {
            state.end(p, 0, chord);
        }
    }
    for event in p.events(IN_NOTES) {
        let Some(note) = event.note() else { continue };
        let frame = event.frame as usize;
        for chord in 0..HELD {
            if state.down[chord] && state.keys[chord] == note.key {
                state.end(p, frame, chord);
            }
        }
        if !note.on {
            continue;
        }
        let Some(chord) = (0..HELD).find(|chord| state.free(*chord)) else { continue };
        state.down[chord] = true;
        state.keys[chord] = note.key;
        for up in 0..size {
            let tone = note_of(note.key, root, scale, up);
            if tone > 127 {
                break;
            }
            let plays = tone as u8 + 1;
            // Struck again by this chord, it still ends only with the last that holds it.
            if state.sounds(plays) && !p.emit(OUT_NOTES, Event::note_off(frame, tone as u8)) {
                continue;
            }
            if p.emit(OUT_NOTES, Event::note_on(frame, tone as u8, note.velocity)) {
                state.plays[chord][up] = plays;
            }
        }
    }
}
