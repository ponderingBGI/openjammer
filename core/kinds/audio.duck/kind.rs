/// How long it takes to get out of the way, in seconds.
const ATTACK: f32 = 0.003;

/// How far out of the way the sound is, from 0 to 1.
pub struct State {
    away: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let depth = p.value(IN_DEPTH);
    let level = p.value(IN_LEVEL);
    let by_ch = p.channels(IN_BY);
    let aud_ch = p.channels(IN_AUDIO);
    let by0 = p.input_channel(IN_BY, 0);
    let by1 = if by_ch >= 2 { Some(p.input_channel(IN_BY, 1)) } else { None };
    // Fast bypass when not ducking and sidechain stays below threshold all block.
    if state.away == 0.0 {
        let mut triggered = false;
        for &s in by0 {
            if abs(s) >= level {
                triggered = true;
                break;
            }
        }
        if !triggered {
            if let Some(b1) = by1 {
                for &s in b1 {
                    if abs(s) >= level {
                        triggered = true;
                        break;
                    }
                }
            }
        }
        if !triggered {
            for ch in 0..aud_ch {
                p.output_channel(OUT_AUDIO, ch).copy_from_slice(p.input_channel(IN_AUDIO, ch));
            }
            return;
        }
    }

    let attack = smoothing(ATTACK, p.sample_rate);
    let release = smoothing(p.value(IN_RELEASE), p.sample_rate);
    let mut away = state.away;
    let in0 = p.input_channel(IN_AUDIO, 0);
    let out0 = p.output_channel(OUT_AUDIO, 0);
    if aud_ch == 1 {
        for n in 0..p.frames {
            let hit = abs(by0[n]) >= level || by1.is_some_and(|b1| abs(b1[n]) >= level);
            away += if hit { attack * (1.0 - away) } else { -release * away };
            if away < 1.0e-9 {
                away = 0.0;
            }
            out0[n] = in0[n] * (1.0 - depth * away);
        }
    } else {
        let in1 = p.input_channel(IN_AUDIO, 1);
        let out1 = p.output_channel(OUT_AUDIO, 1);
        for n in 0..p.frames {
            let hit = abs(by0[n]) >= level || by1.is_some_and(|b1| abs(b1[n]) >= level);
            away += if hit { attack * (1.0 - away) } else { -release * away };
            if away < 1.0e-9 {
                away = 0.0;
            }
            let gain = 1.0 - depth * away;
            out0[n] = in0[n] * gain;
            out1[n] = in1[n] * gain;
        }
    }
    state.away = away;
}
