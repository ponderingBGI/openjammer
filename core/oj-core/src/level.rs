//! What the host kinds at the edges of a patch do besides passing sound on:
//! a meter, which says how loud a stream is a few times a second, the fader
//! of `audio.out`, which turns it up, down or off without a click, and the
//! soft ceiling under which all of it reaches the card.
//!
//! They are here, in the core, so that the `oj` host and a page that runs
//! the core give the same numbers and the same samples.

use crate::compile::{Slot, Step};
use crate::exec::Io;

/// How many times a second a meter says its level.
pub const METER_RATE: f32 = 30.0;

/// How long the fader of `audio.out` takes to go from silence to full, in
/// seconds. A change of `volume` or `mute` moves at this pace, so it never
/// clicks; it goes from 0 to 4 in four times as long.
pub const FADE_SECONDS: f32 = 0.01;

/// Below this level a sample reaches the card untouched. Above it the soft
/// clip bends it towards full scale, which it never reaches.
pub const KNEE: f32 = 0.9;

/// The peak and the root mean square of one or two channels over a window
/// of about a thirtieth of a second.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Meter {
    peak: [f32; 2],
    squares: [f64; 2],
    frames: u32,
}

/// What a meter says at the end of a window: for each side, left then
/// right, the peak and the root mean square, as plain amplitudes where 1
/// is full scale. A mono stream says the same on both sides.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Level {
    /// The largest sample, without its sign.
    pub peak: [f32; 2],
    /// The square root of the mean of the squares.
    pub rms: [f32; 2],
}

impl Meter {
    /// Take one channel's samples of a block: channel 0 is the left (or
    /// the only one), channel 1 the right. Other channels are not metered.
    pub fn take(&mut self, channel: usize, samples: impl IntoIterator<Item = f32>) {
        let Some(peak) = self.peak.get_mut(channel) else {
            return;
        };
        let mut squares = 0.0f64;
        for sample in samples {
            // A sample that is not a number is silence where it is heard.
            let sample = if sample.is_finite() { sample } else { 0.0 };
            *peak = peak.max(sample.abs());
            squares += sample as f64 * sample as f64;
        }
        self.squares[channel] += squares;
    }

    /// End a block of `frames` frames of a stream of `channels` channels.
    /// At the end of a window, the level of the window comes back and the
    /// next window starts.
    pub fn end(&mut self, frames: usize, channels: usize, sample_rate: f32) -> Option<Level> {
        self.frames += frames as u32;
        let window = (sample_rate / METER_RATE).max(1.0) as u32;
        if self.frames < window {
            return None;
        }
        if channels < 2 {
            self.peak[1] = self.peak[0];
            self.squares[1] = self.squares[0];
        }
        let n = self.frames as f64;
        let level = Level {
            peak: self.peak,
            rms: [
                root((self.squares[0] / n) as f32),
                root((self.squares[1] / n) as f32),
            ],
        };
        *self = Meter::default();
        Some(level)
    }
}

/// A square root that gives the same bits on every machine: the core has
/// no `std`, and so no `sqrt`.
fn root(x: f32) -> f32 {
    if x.is_nan() || x <= 0.0 {
        return 0.0;
    }
    // Halving the exponent is a good first guess; Newton's steps finish it.
    let mut y = f32::from_bits((x.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..4 {
        y = 0.5 * (y + x / y);
    }
    y
}

/// Publish a level on four value outputs of a step, from `first` on: the
/// left peak, the right peak, the left and the right root mean square.
pub fn publish(level: &Level, step: &Step, first: usize, io: &mut Io<'_>) {
    let values = [level.peak[0], level.peak[1], level.rms[0], level.rms[1]];
    for (slot, value) in step.outs.iter().skip(first).zip(values) {
        if let Slot::Value(_) = slot {
            io.set_value(*slot, value);
        }
    }
}

/// One `audio.out` node: its fader and its meter.
///
/// Its inputs are `audio`, `volume` and `mute`, in that order, and its
/// outputs `peak_left`, `peak_right`, `rms_left` and `rms_right`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Outlet {
    /// The level the last frame was given at.
    gain: f32,
    /// Whether the node ran before: a new one starts at its level.
    ran: bool,
    meter: Meter,
}

impl Default for Outlet {
    fn default() -> Outlet {
        Outlet {
            gain: 1.0,
            ran: false,
            meter: Meter::default(),
        }
    }
}

impl Outlet {
    /// Run the node for one block: add its sound, at its volume and muted
    /// or not, into `heard`, where the frames of all `wide` channels lie
    /// side by side. A channel the node does not have is given its last
    /// one. The meter measures what the node adds, before anything bends
    /// it to full scale.
    pub fn hear(&mut self, step: &Step, io: &mut Io<'_>, heard: &mut [f32], wide: usize) {
        let Some(input) = step.ins.first() else {
            return;
        };
        let value = |i: usize| step.ins.get(i).map(|input| io.value(input));
        let volume = value(1).unwrap_or(1.0);
        let muted = value(2).unwrap_or(0.0) >= 0.5;
        let target = if muted { 0.0 } else { volume };
        let pace = 1.0 / (FADE_SECONDS * io.sample_rate).max(1.0);
        if !self.ran {
            (self.gain, self.ran) = (target, true);
        }
        let start = self.gain;
        let has = input.channels.max(1) as usize;
        let wide = wide.max(1);
        for channel in 0..wide {
            let samples = io.channel(input, channel.min(has - 1));
            // Most outputs of a long song are silent at any one time.
            if silent(samples) {
                continue;
            }
            // A fader that rests is one number for the whole block.
            if start == target {
                for (frame, sample) in heard.chunks_exact_mut(wide).zip(samples) {
                    frame[channel] += faded(*sample, target);
                }
                continue;
            }
            let mut gain = start;
            for (frame, sample) in heard.chunks_exact_mut(wide).zip(samples) {
                gain = toward(gain, target, pace);
                frame[channel] += faded(*sample, gain);
            }
        }
        for channel in 0..has.min(2) {
            let samples = io.channel(input, channel);
            if silent(samples) {
                continue;
            }
            if start == target {
                let samples = samples.iter().map(|sample| faded(*sample, target));
                self.meter.take(channel, samples);
                continue;
            }
            let mut gain = start;
            let samples = samples.iter().map(|sample| {
                gain = toward(gain, target, pace);
                faded(*sample, gain)
            });
            self.meter.take(channel, samples);
        }
        if start != target {
            for _ in 0..io.frames {
                self.gain = toward(self.gain, target, pace);
            }
        }
        if let Some(level) = self.meter.end(io.frames, has, io.sample_rate) {
            publish(&level, step, 0, io);
        }
    }
}

/// One `audio.in` node: the channels it takes of a sound input, and its
/// meter.
///
/// Its inputs are `channel` and `mute` and its outputs `audio`, `stereo`,
/// `peak` and `rms`, in that order.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Inlet {
    /// How much of the sound is taken away: 0 is all of it heard, 1 none.
    held: f32,
    /// Whether the node ran before: a new one starts muted or not.
    ran: bool,
    meter: Meter,
}

impl Inlet {
    /// Run the node for one block of what the input took, the samples of
    /// each frame's `channels` channels side by side: `audio` is the channel
    /// that `channel` names, counted from 1, and `stereo` that one and the
    /// next. A channel the input does not have is silent, except that an
    /// input with one channel is heard on both sides of `stereo`. `mute`
    /// fades both to silence and back. The meter measures `audio`.
    pub fn hear(&mut self, step: &Step, io: &mut Io<'_>, samples: &[f32], channels: usize) {
        let first = step.ins.first().map_or(1.0, |input| io.value(input));
        // Rounded by hand: the core has no `std`. A cast keeps to 0 and up.
        let first = ((first + 0.5) as usize).max(1) - 1;
        let read = |channel: usize, frame: usize| match channel < channels {
            true => samples.get(frame * channels + channel).copied(),
            false => None,
        };
        let muted = step.ins.get(1).is_some_and(|input| io.value(input) >= 0.5);
        let target = if muted { 1.0 } else { 0.0 };
        if !self.ran {
            (self.held, self.ran) = (target, true);
        }
        let start = self.held;
        let pace = 1.0 / (FADE_SECONDS * io.sample_rate).max(1.0);
        let sides = [first, if channels == 1 { first } else { first + 1 }];
        for (out, wanted) in [(0, &sides[..1]), (1, &sides[..])] {
            for (channel, &from) in wanted.iter().enumerate() {
                let into = io.channel_out(step, out, channel);
                let mut held = start;
                for (frame, sample) in into.iter_mut().enumerate() {
                    held = toward(held, target, pace);
                    *sample = faded(read(from, frame).unwrap_or(0.0), 1.0 - held);
                }
            }
        }
        let mut held = start;
        let heard = (0..io.frames).map(|frame| {
            held = toward(held, target, pace);
            faded(read(first, frame).unwrap_or(0.0), 1.0 - held)
        });
        self.meter.take(0, heard);
        self.held = held;
        if let Some(level) = self.meter.end(io.frames, 1, io.sample_rate) {
            for (slot, value) in step.outs.iter().skip(2).zip([level.peak[0], level.rms[0]]) {
                io.set_value(*slot, value);
            }
        }
    }
}

/// Whether every sample is zero: such a block adds nothing to what is heard
/// and nothing to a meter.
fn silent(samples: &[f32]) -> bool {
    // The sign is left out: a zero may have one.
    samples.iter().fold(0, |all, s| all | s.to_bits()) << 1 == 0
}

/// A sample at a level. At full level it is passed on as it is, bit for bit.
fn faded(sample: f32, gain: f32) -> f32 {
    if gain == 1.0 {
        sample
    } else {
        sample * gain
    }
}

/// One step of a fader from `from` towards `to`, at most `pace` a frame.
fn toward(from: f32, to: f32, pace: f32) -> f32 {
    if from < to {
        (from + pace).min(to)
    } else {
        (from - pace).max(to)
    }
}

/// One sample, held to full scale. What is not a finite number becomes
/// silence. Up to [`KNEE`] a sample is untouched; above it the curve bends
/// smoothly towards 1, so a patch that is too loud is softened, not cut.
pub fn clip(sample: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    let level = sample.abs();
    if level <= KNEE {
        return sample;
    }
    // u / (1 + u) leaves the knee at the slope of a straight line and
    // never reaches 1, with no function that differs between machines.
    let room = 1.0 - KNEE;
    let over = (level - KNEE) / room;
    let bent = KNEE + room * over / (1.0 + over);
    bent.min(1.0).copysign(sample)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_reaches_the_card_is_finite_and_never_past_full_scale() {
        for x in [0.0, 0.5, -0.5, KNEE, -KNEE] {
            assert_eq!(clip(x), x, "below the knee a sample is untouched");
        }
        for x in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert_eq!(clip(x), 0.0);
        }
        let mut last = 0.0;
        for i in 0..2000 {
            let x = i as f32 * 0.01;
            let y = clip(x);
            assert!((0.0..=1.0).contains(&y) && y >= last, "{x} -> {y}");
            assert_eq!(clip(-x), -y);
            last = y;
        }
        assert!(clip(1e30) <= 1.0 && clip(1.0) < 1.0 && clip(1.0) > KNEE);
    }

    #[test]
    fn only_zeros_of_either_sign_are_silent() {
        assert!(silent(&[]) && silent(&[0.0, -0.0, 0.0]));
        for sample in [1e-45f32, -1.0, f32::NAN, f32::INFINITY] {
            assert!(!silent(&[0.0, sample]), "{sample}");
        }
    }

    #[test]
    fn the_root_is_close_to_the_true_one() {
        for x in [1e-12f32, 1e-6, 0.01, 0.25, 0.5, 1.0, 2.0, 16.0, 1e6] {
            let want = (x as f64).sqrt();
            let got = root(x) as f64;
            assert!((got - want).abs() <= want * 1e-6, "{x}: {got} != {want}");
        }
        assert_eq!(root(0.0), 0.0);
        assert_eq!(root(-1.0), 0.0);
        assert_eq!(root(f32::NAN), 0.0);
    }

    #[test]
    fn a_meter_says_the_peak_and_rms_of_each_window() {
        let mut meter = Meter::default();
        // 1600 frames is a thirtieth of a second at 48 kHz: 25 blocks of 64.
        let mut said = None;
        for block in 0..25 {
            let left: alloc::vec::Vec<f32> = (0..64).map(|_| 0.5).collect();
            let right: alloc::vec::Vec<f32> = (0..64)
                .map(|i| if i % 2 == 0 { 1.0 } else { -1.0 })
                .collect();
            meter.take(0, left.iter().copied());
            meter.take(1, right.iter().copied());
            said = meter.end(64, 2, 48_000.0);
            assert_eq!(said.is_some(), block == 24, "block {block}");
        }
        let level = said.unwrap();
        assert_eq!(level.peak, [0.5, 1.0]);
        assert!((level.rms[0] - 0.5).abs() < 1e-6 && (level.rms[1] - 1.0).abs() < 1e-6);
        // A mono stream says the same on both sides, and the next window
        // starts from nothing.
        let mut said = None;
        for _ in 0..25 {
            meter.take(
                0,
                [0.25f32, -0.25, f32::NAN, 0.0].into_iter().cycle().take(64),
            );
            said = meter.end(64, 1, 48_000.0).or(said);
        }
        let level = said.unwrap();
        assert_eq!(level.peak, [0.25, 0.25]);
        let rms = root(0.0625 / 2.0);
        assert!((level.rms[0] - rms).abs() < 1e-6 && level.rms[1] == level.rms[0]);
    }

    #[test]
    fn a_fader_moves_at_its_pace_and_stops_where_it_was_sent() {
        let pace = 1.0 / (FADE_SECONDS * 48_000.0);
        let mut gain = 1.0;
        let mut frames = 0;
        while gain > 0.0 {
            gain = toward(gain, 0.0, pace);
            frames += 1;
        }
        assert!((479..=481).contains(&frames), "{frames}");
        assert_eq!(toward(0.999_999, 1.0, pace), 1.0);
        assert_eq!(faded(0.123, 1.0).to_bits(), 0.123f32.to_bits());
    }
}
