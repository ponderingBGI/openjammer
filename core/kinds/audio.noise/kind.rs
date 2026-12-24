/// How far the row of chance numbers of each side has come, the filters that
/// colour it, and the level that is glided to.
pub struct State {
    chance: [u32; 2],
    pink: [[f32; 7]; 2],
    brown: [f32; 2],
    level: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    if state.chance[0] == 0 {
        // Two rows that have nothing to do with each other: noise all round.
        state.chance = [0x9e37_79b9, 0x2545_f491];
        state.level = p.value(IN_LEVEL);
    }
    let colour = (p.value(IN_COLOUR) + 0.5) as u32;
    let to = p.value(IN_LEVEL);
    let glide = smoothing(0.01, p.sample_rate);
    let start = state.level;
    // Brown noise falls by 6 dB an octave from 30 Hz on, at every rate.
    let slow = 6.283_185_3 * 30.0 / p.sample_rate;
    let brown_level = BROWN * root(p.sample_rate / 48_000.0);
    for side in 0..2 {
        let mut level = start;
        let mut chance = state.chance[side];
        let mut b = state.pink[side];
        let mut brown = state.brown[side];
        for out in p.output_channel(OUT_AUDIO, side).iter_mut() {
            chance ^= chance << 13;
            chance ^= chance >> 17;
            chance ^= chance << 5;
            let white = chance as i32 as f32 / 2_147_483_648.0;
            level += glide * (to - level);
            *out = level
                * match colour {
                    0 => WHITE * white,
                    1 => {
                        // Paul Kellet's filter: 3 dB an octave, to 0.05 dB from 10 Hz on.
                        b[0] = 0.998_86 * b[0] + white * 0.055_517_9;
                        b[1] = 0.993_32 * b[1] + white * 0.075_075_9;
                        b[2] = 0.969 * b[2] + white * 0.153_852;
                        b[3] = 0.866_5 * b[3] + white * 0.310_485_6;
                        b[4] = 0.55 * b[4] + white * 0.532_952_2;
                        b[5] = -0.761_6 * b[5] - white * 0.016_898;
                        let sum = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + white * 0.536_2;
                        b[6] = white * 0.115_926;
                        PINK * sum
                    }
                    _ => {
                        brown += slow * (white - brown);
                        brown_level * brown
                    }
                };
        }
        state.chance[side] = chance;
        state.pink[side] = b;
        state.brown[side] = brown;
        if side == 1 {
            state.level = level;
        }
    }
}

/// What makes each colour as loud to the ear as the others (ITU-R BS.1770),
/// and as loud as an instrument at the level a new one has.
const WHITE: f32 = 0.5;
const PINK: f32 = 0.245;
const BROWN: f32 = 30.0;
