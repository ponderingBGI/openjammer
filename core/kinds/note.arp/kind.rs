/// As many keys as one chord holds.
const MOST: usize = 16;

pub struct State {
    /// The chord: its keys in the order they were pressed, how hard, and
    /// whether each is still down.
    keys: [u8; MOST],
    hard: [f32; MOST],
    down: [bool; MOST],
    count: usize,
    /// Where the song was a block ago, and where this node is, in beats.
    position: f32,
    at: f32,
    /// The step of the grid it is in, and how many steps this chord has had.
    step: i32,
    turn: usize,
    /// The key that sounds plus one, and the beat it ends on.
    sounding: u8,
    until: f32,
}

impl State {
    fn press(&mut self, key: u8, velocity: f32) {
        let place = self.keys[..self.count].iter().position(|one| *one == key);
        let place = place.unwrap_or(self.count);
        if place == MOST {
            return;
        }
        self.count = self.count.max(place + 1);
        self.keys[place] = key;
        self.hard[place] = velocity;
        self.down[place] = true;
    }

    /// Take out the keys that are up.
    fn sweep(&mut self) {
        let mut kept = 0;
        for i in 0..self.count {
            if self.down[i] {
                self.keys[kept] = self.keys[i];
                self.hard[kept] = self.hard[i];
                self.down[kept] = true;
                kept += 1;
            }
        }
        self.count = kept;
    }

    /// The key and the velocity of this turn.
    fn pick(&self, order: usize, octaves: usize) -> (usize, f32) {
        let all = self.count * octaves;
        let turn = match order {
            1 => all - 1 - self.turn % all,
            2 if all > 1 => {
                let there = self.turn % (2 * all - 2);
                there.min(2 * all - 2 - there)
            }
            _ => self.turn % all,
        };
        let (rank, octave) = (turn % self.count, turn / self.count);
        let below = |key: u8| self.keys[..self.count].iter().filter(|one| **one < key).count();
        let place = match order {
            3 => rank,
            _ => (0..self.count).find(|i| below(self.keys[*i]) == rank).unwrap_or(0),
        };
        (self.keys[place] as usize + 12 * octave, self.hard[place])
    }
}

fn whole(x: f32) -> i32 {
    let near = x as i32;
    if (near as f32) > x { near - 1 } else { near }
}

pub fn process(state: &mut State, p: &Ports) {
    let beats = p.value(IN_BEATS);
    let hold = p.value(IN_HOLD) >= 0.5;
    let position = p.value(IN_POSITION);
    let moves = position != state.position;
    state.position = position;
    let per_frame = p.value(IN_BPM) / 60.0 / p.sample_rate;
    let mut start = if moves { position } else { state.at };
    if !hold {
        state.sweep();
    }

    let mut events = p.events(IN_NOTES).iter().peekable();
    for frame in 0..p.frames {
        let mut now = false;
        while let Some(event) = events.next_if(|event| event.frame as usize <= frame) {
            let Some(note) = event.note() else { continue };
            if !note.on {
                for i in 0..state.count {
                    state.down[i] &= state.keys[i] != note.key;
                }
                if !hold {
                    state.sweep();
                }
                continue;
            }
            // With nothing pressed any more, a key begins a new chord.
            if !state.down[..state.count].contains(&true) {
                state.count = 0;
                state.turn = 0;
                if !moves {
                    // Nothing to keep time with: it begins now.
                    start = -(frame as f32) * per_frame;
                    state.step = 0;
                    now = true;
                } else {
                    // A hand that is a little late still gets the step it meant.
                    let late = start + frame as f32 * per_frame - state.step as f32 * beats;
                    now = late < beats * 0.25;
                }
            }
            state.press(note.key, note.velocity);
        }

        let at = start + frame as f32 * per_frame;
        let into = at - state.step as f32 * beats;
        if into >= beats || into < -0.01 {
            state.step = whole(at / beats + 0.001);
            now = true;
        }
        let ends = now || at >= state.until || state.until - at > 2.0 * beats;
        if state.sounding > 0
            && ends
            && p.emit(OUT_NOTES, Event::note_off(frame, state.sounding - 1))
        {
            state.sounding = 0;
        }
        if now && state.count > 0 && state.sounding == 0 {
            let (key, velocity) = state.pick(p.value(IN_ORDER) as usize, p.value(IN_OCTAVES) as usize);
            state.turn += 1;
            if key < 128 && p.emit(OUT_NOTES, Event::note_on(frame, key as u8, velocity)) {
                state.sounding = key as u8 + 1;
                state.until = at + beats * p.value(IN_GATE);
            }
        }
    }
    state.at = start + p.frames as f32 * per_frame;
}
