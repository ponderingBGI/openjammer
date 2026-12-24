/// The step the next trigger plays, and the key that is sounding plus one
/// (zero when nothing sounds).
pub struct State {
    next: u32,
    sounding: u32,
    /// The step that was played last, from 1; zero before the first and once
    /// the song has stopped.
    last: u32,
    /// The step of the song it is in plus one, zero while the song stands;
    /// where the song should be now, in beats; and how long a step was.
    place: i32,
    due: f32,
    beats: f32,
    /// Whether a step of the song began in the block before this one.
    fresh: bool,
}

impl State {
    /// End the note that sounds and play step `index`.
    fn play(&mut self, p: &Ports, frame: usize, index: u32) {
        let keys = [IN_S1, IN_S2, IN_S3, IN_S4, IN_S5, IN_S6, IN_S7, IN_S8];
        let length = p.value(IN_LENGTH) as u32;
        let index = index % length;
        self.hush(p, frame);
        let key = p.value(keys[index as usize]);
        if key >= 0.0
            && self.sounding == 0
            && p.emit(OUT_NOTES, Event::note_on(frame, key as u8, p.value(IN_VELOCITY)))
        {
            self.sounding = key as u32 + 1;
        }
        self.next = (index + 1) % length;
        self.last = index + 1;
    }

    fn hush(&mut self, p: &Ports, frame: usize) {
        // A full list drops the release, so it is tried again next step.
        if self.sounding > 0
            && p.emit(OUT_NOTES, Event::note_off(frame, (self.sounding - 1) as u8))
        {
            self.sounding = 0;
        }
    }
}

/// Where step `index` of the song begins, in beats: every second one is late
/// by up to half a step.
fn edge(index: i32, beats: f32, swing: f32) -> f32 {
    (index as f32 + (index & 1) as f32 * swing * 0.5) * beats
}

pub fn process(state: &mut State, p: &Ports) {
    let beats = p.value(IN_BEATS);
    let runs = beats > 0.0 && p.value(IN_PLAYING) >= 0.5;
    let swing = p.value(IN_SWING);
    let start = p.value(IN_POSITION);
    let per_frame = p.value(IN_BPM) / 60.0 / p.sample_rate;
    if !runs && state.place > 0 {
        // The song stopped: it begins again where the song does.
        state.hush(p, 0);
        state.place = 0;
        state.next = 0;
        state.last = 0;
    }
    if runs && p.frames > 0 {
        let jump = start - state.due;
        if state.place == 0 || beats != state.beats || jump > 0.01 || jump < -0.01 {
            // The song began or went elsewhere: the step it is in sounds at
            // once, unless most of it has gone by already.
            let mut step = (start / beats + 0.001) as i32;
            if step > 0 && start + 0.001 * beats < edge(step, beats, swing) {
                step -= 1;
            }
            let length = p.value(IN_LENGTH) as i32;
            // A loop that ends on a step's edge has begun this step already.
            let same = state.fresh && step % length == (state.place - 1) % length;
            state.place = step + 1;
            if !same {
                if start - edge(step, beats, swing) < beats * 0.25 {
                    state.play(p, 0, step as u32);
                } else {
                    state.hush(p, 0);
                }
            }
        }
        state.beats = beats;
        state.fresh = false;
        state.due = start + p.frames as f32 * per_frame;
    }

    let mut triggers = p.events(IN_STEP).iter().peekable();
    for frame in 0..p.frames {
        while triggers.next_if(|event| event.frame as usize <= frame).is_some() {
            state.play(p, frame, state.next);
        }
        if runs && start + frame as f32 * per_frame >= edge(state.place, beats, swing) {
            state.play(p, frame, state.place as u32);
            state.place += 1;
            state.fresh = true;
        }
    }
    p.set(OUT_AT, state.last as f32);
}
