//! Where the attacks of a sound begin: what a splice keeps away from.
//!
//! [`Listener`] takes the sound frame by frame and gives how loud its lows,
//! mids and highs are, [`HOPS`] times a second. [`Rises`] makes of that how
//! much louder each gets, and [`attack`] finds in it what begins.
//!
//! A kind has this very file too, when it asks for it (`stretch::` in its
//! `kind.rs`, see `oj/src/kinds.rs`): it uses no standard library, makes no
//! memory, and takes what it needs of its crate from `crate::libm`.

use crate::libm;

/// Loudness is kept this many times a second.
pub(crate) const HOPS: u64 = 800;
/// Hops in a step of what attacks and the beat are looked for in, and steps
/// a second.
pub(crate) const STEP: usize = 4;
pub(crate) const STEPS: f64 = (HOPS as usize / STEP) as f64;

/// A filter of the second order.
#[derive(Clone, Copy)]
pub(crate) struct Filter {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Filter {
    /// What is below `hz`, or above it, with no bump.
    pub(crate) fn new(hz: f64, rate: f64, above: bool) -> Filter {
        let turn = core::f64::consts::TAU * (hz / rate).min(0.45);
        let (cos, slope) = (libm::cos(turn), libm::sin(turn) / core::f64::consts::SQRT_2);
        let whole = 1.0 + slope;
        let (side, middle) = match above {
            true => ((1.0 + cos) / 2.0, -(1.0 + cos)),
            false => ((1.0 - cos) / 2.0, 1.0 - cos),
        };
        Filter {
            b: [side, middle, side].map(|b| (b / whole) as f32),
            a: [-2.0 * cos, 1.0 - slope].map(|a| (a / whole) as f32),
            z: [0.0; 2],
        }
    }

    pub(crate) fn run(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// The frame that the `count`th of `each` pieces a second ends before.
pub(crate) fn end_of(rate: u32, count: u64, each: u64) -> u64 {
    count * rate as u64 / each
}

/// Hears how loud the bands of a sound are.
#[derive(Clone, Copy)]
pub(crate) struct Listener {
    rate: u32,
    frames: u64,
    /// What makes the lows, the mids and the highs, one after the other.
    filters: [[Filter; 2]; 3],
    /// The power of the hop being made, the frames it began on and ends
    /// before, and how many there were.
    power: [f32; 3],
    from: u64,
    until: u64,
    hops: u64,
}

impl Listener {
    pub(crate) fn new(rate: u32) -> Listener {
        let filter = |hz, above| Filter::new(hz, rate as f64, above);
        Listener {
            rate,
            frames: 0,
            filters: [
                [filter(200.0, false); 2],
                [filter(200.0, true), filter(2500.0, false)],
                [filter(2500.0, true); 2],
            ],
            power: [0.0; 3],
            from: 0,
            until: end_of(rate, 1, HOPS),
            hops: 0,
        }
    }

    /// Hear the next frame: its bands, and the power of each in the hop that
    /// ends with it, if one does.
    pub(crate) fn hear(&mut self, mono: f32) -> ([f32; 3], Option<[f32; 3]>) {
        let mut bands = [0.0; 3];
        for (band, filters) in self.filters.iter_mut().enumerate() {
            let heard = filters.iter_mut().fold(mono, |x, filter| filter.run(x));
            bands[band] = heard;
            self.power[band] += heard * heard;
        }
        self.frames += 1;
        if self.frames != self.until {
            return (bands, None);
        }
        let long = (self.frames - self.from).max(1) as f32;
        let hop = self.power.map(|power| power / long);
        self.power = [0.0; 3];
        self.hops += 1;
        self.from = self.until;
        self.until = end_of(self.rate, self.hops + 1, HOPS);
        (bands, Some(hop))
    }
}

/// How much louder each band gets with each step, by ear.
#[derive(Clone, Copy)]
pub(crate) struct Rises {
    means: [f32; 3],
    before: [[f32; 3]; 6],
}

impl Rises {
    /// In a sound whose hops are so loud.
    pub(crate) fn new(loud: &[[f32; 3]]) -> Rises {
        let mut means = [1e-9f32; 3];
        for hop in loud {
            (means.iter_mut().zip(hop))
                .for_each(|(mean, p)| *mean += libm::sqrtf(*p) / loud.len() as f32);
        }
        // A band that is hardly there says nothing.
        let whole: f32 = means.iter().sum();
        Rises {
            means: means.map(|mean| mean.max(whole * 0.02).max(1e-5)),
            // Against the loudest just before: a low tone rises and falls with
            // its own waves, which are no attacks.
            before: [[0.0; 3]; 6],
        }
    }

    /// The next step: the next [`STEP`] hops.
    pub(crate) fn step(&mut self, hops: &[[f32; 3]]) -> [f32; 3] {
        let mut now = [0.0f32; 3];
        let mut rise = [0.0f32; 3];
        for band in 0..3 {
            let power = hops.iter().map(|hop| hop[band]).sum::<f32>() / STEP as f32;
            now[band] = libm::logf(1.0 + 4.0 * libm::sqrtf(power) / self.means[band]);
            let was = self.before[2 * band..]
                .iter()
                .map(|b| b[band])
                .fold(0.0, f32::max);
            rise[band] = (now[band] - was).max(0.0);
        }
        self.before.rotate_left(1);
        self.before[5] = now;
        rise
    }
}

/// An attack: the frame it begins on and how strong it is.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Attack {
    pub at: f64,
    pub strong: f32,
}

impl Attack {
    /// Whether it is one that a splice keeps away from.
    pub(crate) fn counts(&self) -> bool {
        self.strong > 1.0
    }
}

/// The attack in the step `at` of a sound, if there is one, put where its
/// rise begins. `last` is where the one before it is, if any.
pub(crate) fn attack(
    rate: u32,
    loud: &[[f32; 3]],
    steps: &[[f32; 3]],
    at: usize,
    last: Option<f64>,
) -> Option<Attack> {
    const NEAR: usize = (0.05 * STEPS) as usize;
    let rise = |at: usize| steps[at].iter().sum::<f32>();
    let around = at.saturating_sub(NEAR / 2)..(at + NEAR / 2 + 1).min(steps.len());
    let most = around.map(rise).fold(0.0, f32::max);
    if rise(at) < 0.3 || rise(at) < most {
        return None;
    }
    // Of two that are as strong the first counts.
    let begins = begins(rate, loud, at * STEP, &steps[at]);
    let near = begins - last.unwrap_or(f64::MIN) < 0.03 * rate as f64;
    (!near).then(|| Attack {
        at: begins,
        strong: rise(at),
    })
}

/// The frame that a rise around the hop `at` begins on, looked for in the
/// band that rises the most: in the others what sounded before may still
/// ring, and go up and down with its own waves.
fn begins(rate: u32, loud: &[[f32; 3]], at: usize, rises: &[f32; 3]) -> f64 {
    let band = (1..3).fold(0, |most, band| match rises[band] > rises[most] {
        true => band,
        false => most,
    });
    let from = at.saturating_sub(2 * STEP);
    let hops = &loud[from..(at + 2 * STEP).min(loud.len())];
    // By how loud it is and not by its power, so that the band's loudness
    // before counts for little.
    let level = |hop: &[f32; 3]| libm::sqrtf(hop[band]);
    let mut most = 0;
    for (n, hop) in hops.iter().enumerate() {
        if level(hop) > level(&hops[most]) {
            most = n;
        }
    }
    // Before the first of the song there was silence.
    let silence = if at < 2 * STEP { 0.0 } else { f32::MAX };
    let floor = hops[..=most].iter().map(level).fold(silence, f32::min);
    let line = floor + 0.15 * (level(&hops[most]) - floor);
    let first = (0..=most).rev().find(|n| level(&hops[*n]) <= line);
    let first = first.map_or(0, |n| n + 1).min(most);
    end_of(rate, (from + first) as u64, HOPS) as f64
}
