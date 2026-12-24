//! `encode <list>`: each line of the list is `<channels> <in> <out>`, with a
//! tab between them. `in` holds 16-bit samples, `out` gets slices as
//! `audio.multisample` reads them: eight bytes for 20 samples of a channel,
//! one channel after the other. A slice is as in the Quite OK Audio format,
//! but the decoder's state is never written down: a recording is always read
//! from its start.

use std::sync::atomic::{AtomicUsize, Ordering};

const SLICE: usize = 20;
const SIZES: [i32; 16] = [
    1, 7, 21, 45, 84, 138, 211, 304, 421, 562, 731, 928, 1157, 1419, 1715, 2048,
];
const QUARTERS: [i32; 4] = [3, 10, 18, 28];

#[derive(Clone, Copy)]
struct Lms {
    history: [i32; 4],
    weights: [i32; 4],
}

impl Lms {
    fn guess(&self) -> i32 {
        let sum = (0..4).fold(0i32, |s, k| {
            s.wrapping_add(self.history[k].wrapping_mul(self.weights[k]))
        });
        sum >> 13
    }

    fn update(&mut self, sample: i32, off: i32) {
        let nudge = off >> 4;
        for k in 0..4 {
            self.weights[k] += if self.history[k] < 0 { -nudge } else { nudge };
        }
        self.history = [self.history[1], self.history[2], self.history[3], sample];
    }
}

/// What the three bits `q` stand for at step size `s`.
fn offset(s: usize, q: usize) -> i32 {
    let size = (SIZES[s] * QUARTERS[q / 2] + 2) / 4;
    if q % 2 == 0 { size } else { -size }
}

/// The best slice for 20 samples: for each step size the nearest offset to
/// every sample, and of those the one with the least error.
fn slice(lms: &mut Lms, samples: &[i32; SLICE]) -> u64 {
    let mut best = (u64::MAX, 0u64, *lms);
    for s in 0..16 {
        let offsets: [i32; 8] = std::array::from_fn(|q| offset(s, q));
        let (mut error, mut bits, mut state) = (0u64, s as u64, *lms);
        for &sample in samples {
            let guess = state.guess();
            let (q, made) = (0..8)
                .map(|q| (q, (guess + offsets[q]).clamp(-32768, 32767)))
                .min_by_key(|&(_, made)| (made - sample).unsigned_abs())
                .expect("eight of them");
            // Weights that grow too large would no longer fit when decoded.
            let weights: i64 = state.weights.iter().map(|&w| w as i64 * w as i64).sum();
            let heavy = ((weights >> 18) - 0x8ff).max(0) as u64;
            error += ((made - sample) as i64 * (made - sample) as i64) as u64 + heavy * heavy;
            if error >= best.0 {
                break;
            }
            state.update(made, offsets[q]);
            bits = bits << 3 | q as u64;
        }
        if error < best.0 {
            best = (error, bits, state);
        }
    }
    *lms = best.2;
    best.1
}

fn encode(samples: &[i16], channels: usize) -> Vec<u8> {
    let mut lms = vec![
        Lms {
            history: [0; 4],
            weights: [0, 0, -(1 << 13), 1 << 14]
        };
        channels
    ];
    let mut out = Vec::with_capacity(samples.len() / 2);
    for frame in samples.chunks(SLICE * channels) {
        for (c, lms) in lms.iter_mut().enumerate() {
            let part = std::array::from_fn(|k| {
                frame.get(k * channels + c).copied().unwrap_or(0) as i32
            });
            out.extend(slice(lms, &part).to_le_bytes());
        }
    }
    out
}

fn main() {
    let list = std::env::args().nth(1).expect("encode <list>");
    let list = std::fs::read_to_string(list).expect("the list");
    let lines: Vec<&str> = list.lines().collect();
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, |n| n.get()) {
            scope.spawn(|| {
                while let Some(line) = lines.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let mut parts = line.split('\t');
                    let mut part = || parts.next().expect("three parts");
                    let (channels, from, to) = (part(), part(), part());
                    let bytes = std::fs::read(from).expect(from);
                    let samples: Vec<i16> = bytes
                        .chunks_exact(2)
                        .map(|b| i16::from_le_bytes([b[0], b[1]]))
                        .collect();
                    let channels = channels.parse().expect("how many channels");
                    std::fs::write(to, encode(&samples, channels)).expect(to);
                }
            });
        }
    });
}
