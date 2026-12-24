/// The most lamps, as `kind.oj` says.
const LAMPS: usize = 64;
/// The shortest step in seconds, whatever the tempo: three changes a second
/// is as fast as light may flash without harming people it can harm.
const STEP: f32 = 1.0 / 3.0;
/// How far the hue goes on at a change: never back to one just seen.
const ON: f32 = 0.381966;
/// The steady light on a singer: a warm white.
const WARM: [f32; 3] = [1.0, 0.72, 0.42];

pub struct State {
    /// Beats counted here while no song plays.
    beats: f32,
    /// The look and the count of colour changes that show now, plus one: 0
    /// before the first block.
    look: u32,
    turn: i32,
    /// What showed when they last changed, and how much of it is left.
    from: [[f32; 3]; LAMPS],
    left: f32,
    /// What shows now.
    shown: [[f32; 3]; LAMPS],
}

pub fn process(state: &mut State, p: &Ports) {
    let bpm = p.value(IN_BPM).max(1.0);
    if p.value(IN_PLAYING) > 0.5 {
        // It goes on from here when the song stops.
        state.beats = p.value(IN_POSITION).max(0.0);
    } else {
        state.beats += p.seconds() * bpm / 60.0;
        // Far along, a number this size no longer counts in small steps.
        if state.beats > 65536.0 {
            state.beats -= 65536.0;
        }
    }
    let mut step = p.value(IN_SPEED).max(0.25);
    while step * 60.0 / bpm < STEP {
        step *= 2.0;
    }
    let bars = p.value(IN_CHANGE) * p.value(IN_PER_BAR).max(1.0);
    let turn = if bars >= 1.0 { (state.beats / bars) as i32 } else { 0 };
    let look = (p.value(IN_LOOK) + 0.5) as u32 + 1;
    if look != state.look || turn != state.turn {
        // The first look is there at once.
        state.left = if state.look == 0 { 0.0 } else { 1.0 };
        state.from = state.shown;
        (state.look, state.turn) = (look, turn);
    }

    let at = state.beats / step;
    let now = Now { look: look - 1, step: at as i32, into: at - (at as i32) as f32 };
    let hue = p.value(IN_HUE) + turn as f32 * ON;
    let (one, two) = (colour(hue), colour(hue + p.value(IN_SPREAD)));
    let lamps = (p.value(IN_LAMPS) as usize).clamp(1, LAMPS);
    let singer = p.value(IN_SINGER) as usize;
    let level = p.value(IN_LEVEL);
    let pixels = p.new_picture(OUT_PICTURE, lamps, 1);
    for lamp in 0..lamps {
        let new = if lamp < singer {
            WARM
        } else {
            let (mix, light) = now.lamp(lamp - singer, lamps - singer);
            let mut new = [0.0; 3];
            for i in 0..3 {
                new[i] = (one[i] + (two[i] - one[i]) * mix) * light * level;
            }
            new
        };
        for i in 0..3 {
            let is = new[i] + (state.from[lamp][i] - new[i]) * state.left;
            state.shown[lamp][i] = is;
            pixels[lamp * 4 + i] = (is.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
        pixels[lamp * 4 + 3] = 255;
    }
    let fade = p.value(IN_FADE);
    state.left = if fade > 0.0 { (state.left - p.seconds() / fade).max(0.0) } else { 0.0 };
}

/// Where a look is in its movement.
struct Now {
    look: u32,
    step: i32,
    /// How far into the step, 0 to 1.
    into: f32,
}

impl Now {
    /// How much of the second colour a lamp has, and how bright it is. No
    /// look ever goes all dark: the stage stays in sight.
    fn lamp(&self, lamp: usize, lamps: usize) -> (f32, f32) {
        let other = (lamp % 2) as f32;
        match self.look {
            // still
            0 => (other, 1.0),
            // breathe: up and down over eight steps, one lamp after another.
            1 => {
                let at = ((self.step % 8) as f32 + self.into) / 8.0 - lamp as f32 / (2 * lamps) as f32;
                (other, 0.65 + 0.35 * sine(at - (at as i32) as f32 + 1.0))
            }
            // pulse: bright on the step, and down until the next.
            2 => {
                let left = 1.0 - self.into;
                (other, 0.3 + 0.7 * left * left)
            }
            // swap: the lamps give each other their colours.
            3 => {
                let now = (lamp as i32 + self.step) % 2;
                let come = (self.into / 0.15).min(1.0);
                (now as f32 * come + (1 - now) as f32 * (1.0 - come), 1.0)
            }
            // chase: one lamp after another, each fading behind.
            4 => {
                let ago = (self.step - lamp as i32).rem_euclid(lamps as i32) as f32 + self.into;
                let left = (1.0 - ago / 2.0).max(0.0);
                (1.0 - left, 0.25 + 0.75 * left * left)
            }
            // wave: the second colour goes through the row in eight steps.
            _ => {
                let at = ((self.step % 8) as f32 + self.into) / 8.0 + 1.0 - lamp as f32 / lamps as f32;
                (0.5 + 0.5 * sine(at - (at as i32) as f32), 1.0)
            }
        }
    }
}

/// The full colour of a hue, a turn of the wheel being 1.
fn colour(hue: f32) -> [f32; 3] {
    let hue = (hue - (hue as i32) as f32) * 6.0;
    let part = |offset: f32| {
        let k = (offset + hue) % 6.0;
        1.0 - k.min(4.0 - k).clamp(0.0, 1.0)
    };
    [part(5.0), part(3.0), part(1.0)]
}
