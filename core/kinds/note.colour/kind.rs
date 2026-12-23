/// How long after its first note a note still belongs to a chord, in seconds.
const TOGETHER: f32 = 0.06;

pub struct State {
    /// How long ago the chord began.
    since: f32,
    /// Its notes, each a place on a circle of twelve, added up.
    sum: [f32; 2],
    /// Where the colour goes, and whether any note came yet.
    to: [f32; 3],
    played: bool,
    now: [f32; 3],
}

pub fn process(state: &mut State, p: &Ports) {
    let first = p.colour(IN_FIRST);
    state.since += p.seconds();
    for event in p.events(IN_NOTES) {
        let Some(note) = event.note().filter(|note| note.on) else {
            continue;
        };
        if !state.played {
            state.now = [first[0], first[1], first[2]];
        }
        if !state.played || state.since > TOGETHER {
            state.since = 0.0;
            state.sum = [0.0; 2];
        }
        state.played = true;
        let at = (note.key % 12) as f32 / 12.0;
        state.sum[0] += sine(at + 0.25);
        state.sum[1] += sine(at);
        let length = root(state.sum[0] * state.sum[0] + state.sum[1] * state.sum[1]);
        // Notes evenly round the circle point nowhere: the ones before do.
        if length > 0.05 {
            for (c, to) in state.to.iter_mut().enumerate() {
                let toward = c as f32 / 3.0;
                let part = state.sum[0] * sine(toward + 0.25) + state.sum[1] * sine(toward);
                let light = 0.5 + 0.5 * part / length;
                *to = light * light;
            }
        }
    }
    if !state.played {
        p.set_colour(OUT_COLOUR, first);
        return;
    }
    // It turns to the next colour in a moment, not in a jump.
    let k = smoothing(0.04, 1.0 / p.seconds());
    for (now, to) in state.now.iter_mut().zip(state.to) {
        *now += k * (to - *now);
    }
    p.set_colour(OUT_COLOUR, [state.now[0], state.now[1], state.now[2], first[3]]);
}
