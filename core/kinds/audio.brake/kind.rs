/// Samples a line holds: more than the tape falls behind in four seconds at 96 kHz.
const LINE: usize = 1 << 18;

/// How long the sound takes to come back, in seconds: it does not click.
const BACK: f32 = 0.005;

/// Below this speed the tape gets quieter, so that it ends in silence.
const SLOW: f32 = 0.12;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// The last samples of up to two sides, and where the tape is.
pub struct State {
    lines: [[f32; LINE]; 2],
    now: Now,
}

#[derive(Clone, Copy)]
struct Now {
    write: usize,
    /// How far the tape is behind, in whole samples and the part of one.
    behind: usize,
    part: f32,
    /// How much it has lost of its speed: at 1 it stands.
    lost: f32,
    /// How much of what is heard is the tape.
    share: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    // A pad says how hard it is held, and a soft hand holds it too.
    let held = p.value(IN_HELD) > 0.0;
    let slower = 1.0 / (p.value(IN_TIME) * p.sample_rate);
    let back = (1.0 / (BACK * p.sample_rate)).min(1.0);
    let start = state.now;
    for side in 0..p.channels(IN_AUDIO).min(2) {
        let mut now = start;
        let line = &mut state.lines[side];
        let input = p.input_channel(IN_AUDIO, side);
        for (out, x) in p.output_channel(OUT_AUDIO, side).iter_mut().zip(input) {
            let x = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
            line[now.write] = x;
            if held {
                now.share = (now.share + back).min(1.0);
            } else {
                now.share = (now.share - back).max(0.0);
                if now.share == 0.0 {
                    (now.behind, now.part, now.lost) = (0, 0.0, 0.0);
                }
            }
            let ago = |samples: usize| line[(now.write + LINE - samples) % LINE];
            let near = ago(now.behind);
            let tape = near + (ago((now.behind + 1).min(LINE - 1)) - near) * now.part;
            let loud = ((1.0 - now.lost) / SLOW).min(1.0);
            *out = x + (tape * loud - x) * now.share;
            if now.share > 0.0 {
                // It falls behind by as much as it is slower than the sound.
                now.lost = (now.lost + slower).min(1.0);
                now.part += now.lost;
                if now.part >= 1.0 {
                    now.part -= 1.0;
                    now.behind = (now.behind + 1).min(LINE - 1);
                }
            }
            now.write = (now.write + 1) % LINE;
        }
        state.now = now;
    }
}
