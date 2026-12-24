//! The key a song is in.
//!
//! How much of each half tone is heard is added up over the whole song and
//! laid beside what a song in each of the 24 keys has of them. A song that
//! fits two of them alike, or has no notes, such as a beat alone, is in none.

use core::f64::consts::TAU;

/// The half tones listened to, from the lowest A of a bass on.
const TONES: usize = 48;
/// The notes are looked at in pieces this long, in seconds.
const PIECE: f64 = 0.5;
/// A song may be tuned a little beside the usual: by these parts of a half
/// tone it is looked at too.
const BESIDE: [f64; 3] = [0.0, -0.33, 0.33];

/// How often each step above the first is heard in a song in major and in
/// minor: Albrecht and Shanahan, "The Use of Large Corpora to Train a New Type
/// of Key-Finding Algorithm", Music Perception 31 (2013).
const MAJOR: [f64; 12] = [
    0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081,
];
const MINOR: [f64; 12] = [
    0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052,
];

/// The keys as they are mostly written, from A on.
const MAJORS: [&str; 12] = [
    "A", "Bb", "B", "C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab",
];
const MINORS: [&str; 12] = [
    "Am", "Bbm", "Bm", "Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m",
];

/// The key of a song of which `notes` are the lows and low mids, `rate` of
/// them a second. None where it cannot be told.
pub(crate) fn key(notes: &[f32], rate: f64) -> Option<&'static str> {
    // A file may say any rate. The highest tone needs this much.
    if rate < 2000.0 {
        return None;
    }
    // In tune the tones are the loudest.
    let heard = BESIDE.map(|beside| steps(notes, rate, beside));
    let best = |a: ([f64; 12], f64), b: ([f64; 12], f64)| if b.1 > a.1 * 1.02 { b } else { a };
    let steps = &heard.into_iter().reduce(best)?.0;
    // Of a song without notes no step stands out.
    let apart = steps
        .iter()
        .map(|s| (12.0 * s - 1.0) * (12.0 * s - 1.0))
        .sum::<f64>()
        / 12.0;
    if apart < 0.01 {
        return None;
    }
    let mut fits: Vec<(f64, &'static str)> = Vec::with_capacity(24);
    for first in 0..12 {
        fits.push((alike(steps, &MAJOR, first), MAJORS[first]));
        fits.push((alike(steps, &MINOR, first), MINORS[first]));
    }
    fits.sort_by(|a, b| b.0.total_cmp(&a.0));
    let [(best, key), (next, _), ..] = fits[..] else {
        return None;
    };
    (best >= FITS && best - next >= APART).then_some(key)
}

/// A song in a key is at least as much like it, and by so much more than like any other.
const FITS: f64 = 0.6;
const APART: f64 = 0.01;

/// How much of each of the twelve half tones is heard, from A on, together 1,
/// and how loud they are among all that is heard.
fn steps(notes: &[f32], rate: f64, beside: f64) -> ([f64; 12], f64) {
    let twice: [f64; TONES] = core::array::from_fn(|n| {
        let hz = 55.0 * libm::exp2((n as f64 + beside) / 12.0);
        2.0 * libm::cos(TAU * hz / rate)
    });
    let (mut sums, mut loud) = ([0.0f64; 12], 0.0);
    let long = (PIECE * rate) as usize;
    let window: Vec<f64> = (0..long)
        .map(|n| 0.5 - 0.5 * libm::cos(TAU * n as f64 / long as f64))
        .collect();
    for piece in notes.chunks_exact(long) {
        let (mut now, mut last) = ([0.0f64; TONES], [0.0f64; TONES]);
        for (note, share) in piece.iter().zip(&window) {
            let note = *note as f64 * share;
            for n in 0..TONES {
                (now[n], last[n]) = (note + twice[n] * now[n] - last[n], now[n]);
            }
        }
        let (mut here, mut strong) = ([0.0f64; 12], 0.0);
        for n in 0..TONES {
            let (a, b) = (now[n], last[n]);
            let tone = (a * a + b * b - twice[n] * a * b).max(0.0);
            here[n % 12] += libm::sqrt(tone);
            strong += tone;
        }
        // A quiet part says as much as a loud one, silence nothing.
        let whole: f64 = here.iter().sum();
        let power: f64 = piece.iter().map(|x| *x as f64 * *x as f64).sum();
        if whole > 1e-3 * long as f64 {
            loud += strong / power;
            for (sum, here) in sums.iter_mut().zip(here) {
                *sum += here / whole;
            }
        }
    }
    let whole = sums.iter().sum::<f64>().max(1e-9);
    (sums.map(|sum| sum / whole), loud)
}

/// How alike the steps heard are to those of a key that begins on `first`, up to 1.
fn alike(steps: &[f64; 12], key: &[f64; 12], first: usize) -> f64 {
    let mean = |of: &[f64; 12]| of.iter().sum::<f64>() / 12.0;
    let (x, y) = (mean(steps), mean(key));
    let (mut xy, mut xx, mut yy) = (0.0, 0.0, 1e-12);
    for (n, k) in key.iter().enumerate() {
        let (a, b) = (steps[(first + n) % 12] - x, k - y);
        (xy, xx, yy) = (xy + a * b, xx + a * a, yy + b * b);
    }
    xy / libm::sqrt(xx * yy).max(1e-12)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 4000.0;

    /// Chords one after the other, each for a second: their tones, counted in
    /// half tones from the lowest A, with some of what sounds above each.
    fn song(chords: &[[i32; 3]], beside: f64) -> Vec<f32> {
        let mut notes = Vec::new();
        for chord in chords.iter().cycle().take(16) {
            notes.extend((0..RATE as usize).map(|at| {
                let turn = TAU * at as f64 / RATE;
                let tones = chord.iter().flat_map(|tone| {
                    let hz = 110.0 * libm::exp2((*tone as f64 + beside) / 12.0);
                    [1.0, 2.0, 3.0].map(|n| libm::sin(turn * hz * n) / n)
                });
                (tones.sum::<f64>() / 6.0) as f32
            }));
        }
        notes
    }

    #[test]
    fn tells_minor_from_major_and_a_song_beside_the_usual_tuning() {
        let minor = [[0, 3, 7], [5, 8, 12], [7, 11, 14], [0, 3, 7]];
        assert_eq!(key(&song(&minor, 0.0), RATE), Some("Am"));
        let major = [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]];
        assert_eq!(key(&song(&major, 0.0), RATE), Some("A"));
        let up = major.map(|chord| chord.map(|tone| tone + 4));
        assert_eq!(key(&song(&up, -0.4), RATE), Some("Db"));
    }

    #[test]
    fn a_song_at_an_odd_rate_is_in_none() {
        assert_eq!(key(&[0.5; 64], 1.0), None);
        assert_eq!(key(&[0.5; 64], 0.0), None);
    }

    #[test]
    fn a_song_without_notes_is_in_none() {
        assert_eq!(key(&[], RATE), None);
        assert_eq!(key(&vec![0.0; 40_000], RATE), None);
        // Every tone alike.
        let mut seed = 1u32;
        let noise: Vec<f32> = (0..80_000)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                seed as f32 / u32::MAX as f32 - 0.5
            })
            .collect();
        assert_eq!(key(&noise, RATE), None);
    }
}
