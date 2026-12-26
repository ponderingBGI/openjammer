//! What an output carries: for a display the wave of a stream and the notes
//! of an event output, which a cable on the canvas is drawn from, or a
//! stream's whole sound, every sample of it, for one who keeps it.
//!
//! Stream buffers are shared by nodes that never run at the same time, so a
//! stream cannot be read after its block. A tap takes a copy while the
//! block runs. Only outputs that somebody looks at have one.

use crate::compile::Slot;
use crate::exec::Event;
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write;

/// Samples a stream's tap holds: 43 ms at 48 kHz, longer than the time
/// between two looks of a display.
const HELD: usize = 2048;
/// Samples the wave shows, half of what is held, so that there is room to
/// find the place where it starts.
const SHOWN: usize = HELD / 2;
/// How many points the wave is written with.
pub const POINTS: usize = 64;
/// How many of the last notes are said, more than begin between two looks.
const BEGAN: usize = 8;

#[derive(Clone)]
enum Heard {
    /// The last samples, as a ring that is written at `at`.
    Wave { ring: Vec<f32>, at: usize },
    /// How many triggers there were.
    Triggers { count: u32 },
    /// How many notes there were, the keys held now, and the last notes that
    /// began, each a key and how hard it was struck, as a ring that `count`
    /// is the place in.
    Notes {
        count: u32,
        held: u128,
        began: [(u8, u8); BEGAN],
    },
    /// Every sample of the last frames, of one channel or of two in turn, as
    /// a ring in which the frame `n` lies at `n` modulo its length. It holds
    /// those from `from` on, up to but not with `to`.
    Whole {
        ring: Vec<f32>,
        channels: usize,
        from: u64,
        to: u64,
    },
}

/// A piece of a sound: its samples, channel by channel for each frame.
#[derive(Clone, Debug, PartialEq)]
pub struct Piece {
    /// The frame of the audio clock the first sample is of.
    pub frame: u64,
    /// One or two.
    pub channels: usize,
    /// The samples.
    pub samples: Vec<f32>,
}

impl Piece {
    /// The piece as the end of a `tap` line: `<frame> <rate> <channels>` and
    /// the samples as base64 of 32-bit floats, the lowest byte first, or `-`
    /// for none.
    pub fn say(&self, rate: u32) -> String {
        const LETTERS: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        if self.samples.is_empty() {
            return format!("{} {rate} {} -", self.frame, self.channels);
        }
        let byte_len = self.samples.len() * 4;
        let b64_len = byte_len.div_ceil(3) * 4;
        let mut out = String::with_capacity(40 + b64_len);
        let _ = write!(out, "{} {rate} {} ", self.frame, self.channels);
        let mut buf = Vec::with_capacity(b64_len);
        // Three f32 samples are 12 bytes, an exact multiple of 3 (16 base64 chars).
        let (triples, rem) = self.samples.as_chunks::<3>();
        for &[s0, s1, s2] in triples {
            let b0 = s0.to_le_bytes();
            let b1 = s1.to_le_bytes();
            let b2 = s2.to_le_bytes();
            let bytes = [
                b0[0], b0[1], b0[2], b0[3], b1[0], b1[1], b1[2], b1[3], b2[0], b2[1], b2[2], b2[3],
            ];
            for chunk in bytes.as_chunks::<3>().0 {
                let n = (u32::from(chunk[0]) << 16)
                    | (u32::from(chunk[1]) << 8)
                    | u32::from(chunk[2]);
                buf.extend_from_slice(&[
                    LETTERS[((n >> 18) & 63) as usize],
                    LETTERS[((n >> 12) & 63) as usize],
                    LETTERS[((n >> 6) & 63) as usize],
                    LETTERS[(n & 63) as usize],
                ]);
            }
        }
        if !rem.is_empty() {
            let mut tail = [0u8; 8];
            let mut len = 0;
            for &s in rem {
                tail[len..len + 4].copy_from_slice(&s.to_le_bytes());
                len += 4;
            }
            if let Ok(text) = core::str::from_utf8(&buf) {
                out.push_str(text);
            }
            crate::base64::encode_into(&tail[..len], &mut out);
        } else if let Ok(text) = core::str::from_utf8(&buf) {
            out.push_str(text);
        }
        out
    }
}

/// A copy of what one output of a step carries.
#[derive(Clone)]
pub struct Tap {
    pub(crate) step: usize,
    pub(crate) out: usize,
    /// The frame of the audio clock at which it was last asked for.
    pub(crate) asked: u64,
    heard: Heard,
}

impl Tap {
    pub(crate) fn new(step: usize, out: usize, slot: Slot, notes: bool) -> Option<Tap> {
        let heard = match slot {
            Slot::Stream(_) => Heard::Wave {
                ring: vec![0.0; HELD],
                at: 0,
            },
            Slot::Event(_) if notes => Heard::Notes {
                count: 0,
                held: 0,
                began: [(0, 0); BEGAN],
            },
            Slot::Event(_) => Heard::Triggers { count: 0 },
            _ => return None,
        };
        Some(Tap {
            step,
            out,
            asked: 0,
            heard,
        })
    }

    /// One that keeps every sample of the last `frames` frames of a stream,
    /// from the frame `next` on.
    pub(crate) fn whole(
        step: usize,
        out: usize,
        slot: Slot,
        wide: bool,
        frames: usize,
        next: u64,
    ) -> Option<Tap> {
        let channels = 1 + usize::from(wide);
        matches!(slot, Slot::Stream(_)).then(|| Tap {
            step,
            out,
            asked: 0,
            heard: Heard::Whole {
                ring: vec![0.0; frames.max(1) * channels],
                channels,
                from: next,
                to: next,
            },
        })
    }

    pub(crate) fn is_whole(&self) -> bool {
        matches!(self.heard, Heard::Whole { .. })
    }

    /// Whether it can go on hearing this output.
    pub(crate) fn fits(&self, slot: Option<&Slot>) -> bool {
        matches!(
            (&self.heard, slot),
            (
                Heard::Wave { .. } | Heard::Whole { .. },
                Some(Slot::Stream(_))
            ) | (
                Heard::Notes { .. } | Heard::Triggers { .. },
                Some(Slot::Event(_))
            )
        )
    }

    /// Take the block of a stream that begins at frame `now`. A display
    /// sees the mean of its first two channels.
    pub(crate) fn stream(&mut self, now: u64, left: &[f32], right: &[f32]) {
        // A sample that is not a number is silence where it is heard.
        let clean = |sample: f32| if sample.is_finite() { sample } else { 0.0 };
        match &mut self.heard {
            Heard::Wave { ring, at } => {
                for (l, r) in left.iter().zip(right) {
                    ring[*at] = clean((l + r) * 0.5);
                    *at = (*at + 1) % HELD;
                }
            }
            Heard::Whole {
                ring,
                channels,
                from,
                to,
            } => {
                let held = ring.len() / *channels;
                // The first block it hears, or one after blocks it did not.
                if *to != now {
                    *from = now;
                }
                for (k, (l, r)) in left.iter().zip(right).enumerate() {
                    let at = ((now + k as u64) % held as u64) as usize * *channels;
                    ring[at] = clean(*l);
                    if *channels > 1 {
                        ring[at + 1] = clean(*r);
                    }
                }
                *to = now + left.len() as u64;
                *from = (*from).max(to.saturating_sub(held as u64));
            }
            _ => {}
        }
    }

    /// What it holds of the sound from frame `since` on, or from the first
    /// frame after that which it still has.
    pub(crate) fn piece(&self, since: u64) -> Option<Piece> {
        let Heard::Whole {
            ring,
            channels,
            from,
            to,
        } = &self.heard
        else {
            return None;
        };
        let held = (ring.len() / channels) as u64;
        let frame = since.clamp(*from, *to);
        let total = (*to - frame) as usize;
        let mut samples = Vec::with_capacity(total * channels);
        if total > 0 {
            let start = (frame % held) as usize;
            let first = total.min(held as usize - start);
            samples.extend_from_slice(&ring[start * channels..(start + first) * channels]);
            let rest = total - first;
            if rest > 0 {
                samples.extend_from_slice(&ring[..rest * channels]);
            }
        }
        Some(Piece {
            frame,
            channels: *channels,
            samples,
        })
    }

    /// Take a block of events.
    pub(crate) fn events(&mut self, events: &[Event]) {
        let (count, held, began) = match &mut self.heard {
            Heard::Wave { .. } | Heard::Whole { .. } => return,
            Heard::Triggers { count } => {
                *count = count.wrapping_add(events.len() as u32);
                return;
            }
            Heard::Notes { count, held, began } => (count, held, began),
        };
        for event in events {
            // A note is a MIDI 2.0 channel voice message (type 4) with its
            // key in the first word, and how hard it was struck on top of
            // the second.
            let first = event.data[0];
            let key = (first >> 8 & 0x7f) as u8;
            match (first >> 28, first >> 20 & 0xf) {
                (4, 0x8) => *held &= !(1u128 << key),
                (4, 0x9) => {
                    *held |= 1u128 << key;
                    began[*count as usize % BEGAN] = (key, (event.data[1] >> 25) as u8);
                    *count = count.wrapping_add(1);
                }
                _ => {}
            }
        }
    }

    /// What it carries, as a `value` line says it. A stream: its peak, then
    /// [`POINTS`] points of its wave from -99 to 99 as parts of that peak,
    /// starting where the wave rises through zero so that a steady sound
    /// stands still; `0` alone is silence. Triggers: how many there were.
    /// Notes: how many there were, the keys held, and the last of them that
    /// began, each `+<key>:<how hard, 0 to 127>`, the newest at the end.
    pub fn say(&self) -> String {
        let mut said = String::new();
        match &self.heard {
            // Not for a display.
            Heard::Whole { .. } => {}
            Heard::Triggers { count } => {
                let _ = write!(said, "{count}");
            }
            Heard::Notes { count, held, began } => {
                let _ = write!(said, "{count}");
                for key in (0..128).filter(|key| held >> key & 1 == 1) {
                    let _ = write!(said, " {key}");
                }
                for at in count.saturating_sub(BEGAN as u32)..*count {
                    let (key, hard) = began[at as usize % BEGAN];
                    let _ = write!(said, " +{key}:{hard}");
                }
            }
            Heard::Wave { ring, at } => {
                let sample = |k: usize| ring[(at + k) % HELD];
                let peak = ring.iter().fold(0.0f32, |peak, s| peak.max(s.abs()));
                if peak < 0.0001 {
                    return String::from("0");
                }
                let rises = |k: &usize| sample(*k) <= 0.0 && sample(k + 1) > 0.0;
                let start = (0..HELD - SHOWN).rev().find(rises).unwrap_or(0);
                let _ = write!(said, "{peak:.4}");
                const EACH: usize = SHOWN / POINTS;
                for point in 0..POINTS {
                    let from = start + point * EACH;
                    let sum: f32 = (from..from + EACH).map(sample).sum();
                    let _ = write!(said, " {}", (sum / EACH as f32 / peak * 99.0) as i32);
                }
            }
        }
        said
    }
}
