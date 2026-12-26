/// How long the way over from one side to the other takes, in seconds.
const OVER: f32 = 0.008;

/// People let go on the last sound of the last word: it still goes where the
/// others went.
const TAIL: f32 = 0.2;

/// A press nobody ends is over after this long, in seconds: a microphone must
/// not stay away from the audience because a foot missed the switch.
const LONGEST: f32 = 60.0;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// How long one note of a signal is, in seconds.
const NOTE: f32 = 0.09;

pub struct State {
    /// How much of the sound goes to the one who is talked to.
    share: f32,
    /// Talking since a press, and for how many seconds.
    pressed: bool,
    since: f32,
    /// Seconds that are left after it was let go.
    tail: f32,
    /// The two notes of the signal that sounds, in Hz, and how far it is, in
    /// seconds; past its end nothing sounds.
    notes: [f32; 2],
    at: f32,
    phase: f32,
    started: bool,
}

pub fn process(state: &mut State, p: &Ports) {
    if !state.started {
        (state.at, state.started) = (NOTE * 2.0, true);
    }
    for _ in p.events(IN_PRESS) {
        state.pressed = !state.pressed;
        state.since = 0.0;
    }
    state.since += p.seconds();
    if state.since > LONGEST {
        state.pressed = false;
    }
    // A pad says how hard it is held, and a soft hand holds it too.
    let on = p.value(IN_HELD) > 0.0 || state.pressed;
    state.tail = if on { TAIL } else { (state.tail - p.seconds()).max(0.0) };
    let talking = state.tail > 0.0;
    p.set(OUT_TALKING, if talking { 1.0 } else { 0.0 });

    let step = (1.0 / (OVER * p.sample_rate)).min(1.0);
    let to = if talking { 1.0 } else { 0.0 };
    let kept = if p.value(IN_THROUGH) >= 0.5 { 1.0 } else { 0.0 };
    let from = state.share;
    let channels = p.channels(IN_AUDIO);
    let said = p.output(OUT_SAID);
    said.fill(0.0);
    for channel in 0..channels {
        state.share = from;
        let out = p.output_channel(OUT_AUDIO, channel);
        for ((out, said), x) in out.iter_mut().zip(said.iter_mut()).zip(p.input_channel(IN_AUDIO, channel)) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            state.share += (to - state.share).clamp(-step, step);
            *out = x * (1.0 - state.share * (1.0 - kept));
            *said += x * state.share / channels as f32;
        }
    }

    for (port, notes) in [(IN_HEARD, [1320.0, 1320.0]), (IN_DONE, [880.0, 1320.0]), (IN_FAILED, [440.0, 330.0])] {
        if !p.events(port).is_empty() {
            (state.notes, state.at, state.phase) = (notes, if port == IN_HEARD { NOTE } else { 0.0 }, 0.0);
        }
    }
    let level = p.value(IN_LEVEL);
    for out in p.output(OUT_SIGNAL) {
        let second = state.at >= NOTE;
        let along = (state.at - if second { NOTE } else { 0.0 }) / NOTE;
        if along >= 1.0 {
            *out = 0.0;
            continue;
        }
        // Each note swells and falls: nothing in it clicks.
        *out = sine(state.phase) * sine(along * 0.5) * level;
        state.phase += state.notes[second as usize] / p.sample_rate;
        state.phase -= state.phase as i32 as f32;
        state.at += 1.0 / p.sample_rate;
    }
}
