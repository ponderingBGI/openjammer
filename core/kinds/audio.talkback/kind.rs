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

/// How long one note of a signal is, in seconds, and how loud next to a voice.
const NOTE: f32 = 0.09;
const SOFT: f32 = 0.25;

/// How much is left of the mix while the assistant speaks, how fast it makes
/// room and comes back, and how long it waits for the next word, in seconds.
const UNDER: f32 = 0.4;
const DOWN: f32 = 0.05;
const UP: f32 = 0.4;
const NEXT: f32 = 0.5;

/// Quieter than this it does not speak.
const SPEAKS: f32 = 0.004;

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
    /// In a call and heard: a press mutes them, and the next one opens it again.
    calling: bool,
    /// The share of the mix that is heard, and the seconds since a word.
    room: f32,
    quiet: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    if !state.started {
        (state.at, state.started) = (NOTE * 2.0, true);
        (state.room, state.quiet) = (1.0, NEXT);
    }
    for _ in p.events(IN_PRESS) {
        state.pressed = !state.pressed;
        state.since = 0.0;
    }
    for _ in p.events(IN_CALL) {
        state.calling = !state.calling;
    }
    if !p.events(IN_ENDED).is_empty() {
        state.calling = false;
    }
    p.set(OUT_CALLING, if state.calling { 1.0 } else { 0.0 });
    // Openjammer hears it here, whatever turns it.
    p.set(OUT_THINKS, p.value(IN_THINKING));
    state.since += p.seconds();
    if state.since > LONGEST {
        state.pressed = false;
    }
    // A pad says how hard it is held, and a soft hand holds it too.
    let on = p.value(IN_HELD) > 0.0 || state.pressed || state.calling;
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
    ears(state, p);
}

/// What the one who talks hears: their mix, and over it the assistant and how
/// it went.
fn ears(state: &mut State, p: &Ports) {
    let second = 1.0 / p.sample_rate;
    let level = p.value(IN_LEVEL);
    let voice = p.input(IN_VOICE);
    let (room, quiet) = (state.room, state.quiet);
    let (at, phase) = (state.at, state.phase);
    for channel in 0..p.channels(OUT_EARS) {
        // Both sides hear the same.
        (state.room, state.quiet, state.at, state.phase) = (room, quiet, at, phase);
        let out = p.output_channel(OUT_EARS, channel);
        for ((out, mix), voice) in out.iter_mut().zip(p.input_channel(IN_MIX, channel)).zip(voice) {
            state.quiet = if voice.abs() > SPEAKS { 0.0 } else { state.quiet + second };
            let (to, takes) = if state.quiet < NEXT { (UNDER, DOWN) } else { (1.0, UP) };
            let step = (1.0 - UNDER) * second / takes;
            state.room += (to - state.room).clamp(-step, step);
            let mix = if mix.is_nan() { 0.0 } else { mix.clamp(-LOUDEST, LOUDEST) };
            *out = mix * state.room + (voice + note(state, second) * SOFT) * level;
        }
    }
}

/// The next sample of the signal that sounds.
fn note(state: &mut State, second: f32) -> f32 {
    let last = state.at >= NOTE;
    let along = (state.at - if last { NOTE } else { 0.0 }) / NOTE;
    if along >= 1.0 {
        return 0.0;
    }
    // Each note swells and falls: nothing in it clicks.
    let now = sine(state.phase) * sine(along * 0.5);
    state.phase += state.notes[last as usize] * second;
    state.phase -= state.phase as i32 as f32;
    state.at += second;
    now
}
