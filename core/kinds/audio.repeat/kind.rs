/// Samples a line holds: four beats at 60 BPM and 96 kHz, and more.
const LINE: usize = 1 << 19;

/// How long each choice of `length` is, in beats.
const BEATS: [f32; 6] = [4.0, 2.0, 1.0, 0.5, 0.25, 0.125];

/// How long the sound takes to go over into the piece and back, in seconds:
/// too short to hear, and long enough not to click.
const OVER: f32 = 0.003;

/// Who presses less than this before a line means that line, in seconds.
const EARLY: f32 = 0.06;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// What came out, for each of up to two sides: while a piece goes round it is
/// written again behind itself, so the last `length` samples always are the
/// piece, whatever its length is changed to.
pub struct State {
    lines: [[f32; LINE]; 2],
    now: Now,
}

/// Where both sides are.
#[derive(Clone, Copy)]
struct Now {
    write: usize,
    /// Samples until the piece has been heard once and begins to go round.
    left: usize,
    /// How long the piece is, how long it was, and how far it has gone over
    /// from one to the other.
    length: usize,
    before: usize,
    turned: f32,
    /// How much of what is heard is the piece.
    share: f32,
    choice: u32,
    beat: f32,
    held: bool,
}

/// How many samples a piece of so many beats has: half as many where the line
/// does not hold it.
fn samples(beats: f32, beat: f32) -> usize {
    let mut length = beats * beat;
    while length > (LINE - 1) as f32 {
        length *= 0.5;
    }
    (length + 0.5).max(1.0) as usize
}

/// How many samples there are from `position` to the next line of the piece.
fn to_line(p: &Ports, beats: f32, length: usize) -> usize {
    if p.value(IN_PLAYING) < 0.5 {
        return length;
    }
    let along = p.value(IN_POSITION).max(0.0) / beats;
    let left = ((1.0 - (along - along as i32 as f32)) * length as f32) as usize;
    let early = ((EARLY * p.sample_rate) as usize).min(length / 4);
    if left < early { left + length } else { left }
}

pub fn process(state: &mut State, p: &Ports) {
    // A pad says how hard it is held, and a soft hand holds it too.
    let held = p.value(IN_HELD) > 0.0;
    let choice = (p.value(IN_LENGTH) as u32).min(5);
    let beat = 60.0 / p.value(IN_BPM) * p.sample_rate;
    let beats = BEATS[choice as usize];
    let now = &mut state.now;
    if held && !now.held {
        now.length = samples(beats, beat);
        (now.before, now.turned) = (now.length, 1.0);
        now.left = to_line(p, beats, now.length);
        (now.choice, now.beat) = (choice, beat);
    } else if held && (choice != now.choice || abs(beat - now.beat) > now.beat * 0.005) {
        now.before = now.length;
        now.length = samples(beats, beat);
        now.turned = 0.0;
        if now.left > 0 {
            now.left = to_line(p, beats, now.length);
        }
        (now.choice, now.beat) = (choice, beat);
    }
    now.held = held;
    let step = (1.0 / (OVER * p.sample_rate)).min(1.0);
    let start = state.now;
    for side in 0..p.channels(IN_AUDIO).min(2) {
        let mut now = start;
        let line = &mut state.lines[side];
        let input = p.input_channel(IN_AUDIO, side);
        for (out, x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            let round = held && now.left == 0;
            now.share = if round {
                (now.share + step).min(1.0)
            } else {
                (now.share - step).max(0.0)
            };
            let ago = |samples: usize| line[(now.write + LINE - samples) % LINE];
            let piece = ago(now.before) + (ago(now.length) - ago(now.before)) * now.turned;
            let y = x + (piece - x) * now.share;
            line[now.write] = y;
            *out = y;
            now.write = (now.write + 1) % LINE;
            now.left = now.left.saturating_sub(1);
            now.turned = (now.turned + step).min(1.0);
        }
        state.now = now;
    }
}
