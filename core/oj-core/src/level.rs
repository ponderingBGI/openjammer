//! What the host kinds at the edges of a patch do besides passing sound on:
//! a meter, which says how loud a stream is a few times a second, the fader
//! of `audio.out`, which turns it up, down or off without a click, the seam
//! between the sound before an edit and after it, and the soft ceiling under
//! which all of it reaches the card.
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
        let metered = has.min(2);
        // A steady muted outlet adds nothing to the output or meter.
        if start == 0.0 && target == 0.0 {
            if let Some(level) = self.meter.end(io.frames, has, io.sample_rate) {
                publish(&level, step, 0, io);
            }
            return;
        }
        for channel in 0..wide {
            let src_ch = channel.min(has - 1);
            let samples = io.channel(input, src_ch);
            // Most outputs of a long song are silent at any one time.
            if silent(samples) {
                continue;
            }
            let meter_this = channel < metered;
            // A fader that rests is one number for the whole block.
            if start == target {
                if meter_this {
                    let mut peak = self.meter.peak[channel];
                    let mut squares = 0.0f64;
                    for (frame, &raw) in heard.chunks_exact_mut(wide).zip(samples) {
                        let sample = faded(raw, target);
                        frame[channel] += sample;
                        let finite = if sample.is_finite() { sample } else { 0.0 };
                        peak = peak.max(finite.abs());
                        squares += finite as f64 * finite as f64;
                    }
                    self.meter.peak[channel] = peak;
                    self.meter.squares[channel] += squares;
                } else {
                    for (frame, &raw) in heard.chunks_exact_mut(wide).zip(samples) {
                        frame[channel] += faded(raw, target);
                    }
                }
                continue;
            }
            let mut gain = start;
            if meter_this {
                let mut peak = self.meter.peak[channel];
                let mut squares = 0.0f64;
                for (frame, &raw) in heard.chunks_exact_mut(wide).zip(samples) {
                    gain = toward(gain, target, pace);
                    let sample = faded(raw, gain);
                    frame[channel] += sample;
                    let finite = if sample.is_finite() { sample } else { 0.0 };
                    peak = peak.max(finite.abs());
                    squares += finite as f64 * finite as f64;
                }
                self.meter.peak[channel] = peak;
                self.meter.squares[channel] += squares;
            } else {
                for (frame, &raw) in heard.chunks_exact_mut(wide).zip(samples) {
                    gain = toward(gain, target, pace);
                    frame[channel] += faded(raw, gain);
                }
            }
        }
        // If output is narrower than stereo (e.g. mono card with stereo outlet),
        // meter remaining channels not visited in the mix loop above.
        for channel in wide..metered {
            let samples = io.channel(input, channel);
            if silent(samples) {
                continue;
            }
            if start == target {
                let samples = samples.iter().map(|sample| faded(*sample, target));
                self.meter.take(channel, samples);
            } else {
                let mut gain = start;
                let samples = samples.iter().map(|sample| {
                    gain = toward(gain, target, pace);
                    faded(*sample, gain)
                });
                self.meter.take(channel, samples);
            }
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

/// How long the sound before an edit takes to go over into the one after it,
/// in seconds.
pub const SEAM_SECONDS: f32 = 0.01;

/// How many times rougher than the sound itself a step in it has to be to be
/// mended. Below, it is the sound going on, or a step nobody hears in it.
const TORN: f32 = 1.5;

/// A sound louder than this counts as this loud at the seam: a patch that ran
/// away towards infinity leaves nothing here that stays.
const LOUDEST: f32 = 4.0;

/// The same, against how rough it is as a rule: a cut in a saw is no larger
/// than the saw's own edge, and still heard.
const TORN_AS_A_RULE: f32 = 8.0;

/// How many channels a seam mends. A card with more hears the others as they
/// are.
const SIDES: usize = 8;

/// The seam between what is heard before an edit and after it.
///
/// An edit puts another engine in the place of the one that played: a cable
/// pulled out, an effect put in between. Its first sample has nothing to do
/// with the last one before, and that step is a click. So where the sound is
/// torn, the step is laid over the new sound and dies away. Nothing is held
/// back for it, and a sound that goes on as it was is not touched, bit for
/// bit.
#[derive(Clone, Debug, Default)]
pub struct Seam {
    sides: [Side; SIDES],
    /// How many of them the last block had.
    had: usize,
    /// Whether the next block comes from another engine than the last.
    changed: bool,
}

/// One channel at the seam.
#[derive(Clone, Copy, Debug, Default)]
struct Side {
    /// The last two samples given, the newest first.
    last: [f32; 2],
    /// How far the sound lately strayed from going straight on: at most, and
    /// as a rule. A saw does so by far, but once in a wave.
    rough: f32,
    rule: f32,
    /// The step that dies away, and how much of its time is left, from 1 to 0.
    step: f32,
    left: f32,
}

impl Seam {
    /// The next block comes from another engine.
    pub fn changed(&mut self) {
        self.changed = true;
    }

    /// How many channels the last block had.
    pub fn wide(&self) -> usize {
        self.had
    }

    /// Pass on a block, the frames of its `wide` channels side by side.
    /// Makes no memory and takes the same time for every block.
    pub fn pass(&mut self, block: &mut [f32], wide: usize, sample_rate: f32) {
        let wide = wide.max(1);
        if block.len() < wide {
            return;
        }
        // A channel that is new was heard as the last one there was.
        let had = self.had.max(1);
        self.had = wide.min(SIDES);
        for side in had..self.had {
            self.sides[side] = self.sides[had - 1];
        }
        let changed = core::mem::take(&mut self.changed);
        let pace = 1.0 / (SEAM_SECONDS * sample_rate).max(1.0);
        for (channel, side) in self.sides[..self.had].iter_mut().enumerate() {
            if changed {
                side.mend(block[channel]);
            }
            for sample in block.iter_mut().skip(channel).step_by(wide) {
                *sample = side.pass(*sample, pace);
            }
        }
    }
}

impl Side {
    /// What the next sample is when the sound goes straight on.
    fn ahead(&self) -> f32 {
        2.0 * self.last[0] - self.last[1]
    }

    /// What is left of the step now: it starts and ends without a corner.
    fn over(&self) -> f32 {
        self.step * self.left * self.left * (3.0 - 2.0 * self.left)
    }

    /// Lay the step to `first`, the first sample of the new sound, over it.
    fn mend(&mut self, first: f32) {
        let first = held(first);
        let torn = self.ahead() - (first + self.over());
        if torn.abs() > (self.rough * TORN).min(self.rule * TORN_AS_A_RULE) + 1e-4 {
            self.step = self.ahead() - first;
            self.left = 1.0;
        }
    }

    fn pass(&mut self, sample: f32, pace: f32) -> f32 {
        // What is not a number is silence where it is heard, and must not stay here.
        let mut out = if sample.is_finite() { sample } else { 0.0 };
        if self.left > 0.0 {
            out += self.over();
            self.left = (self.left - pace).max(0.0);
        }
        // Forgotten in about the time of a low note's wave.
        let strayed = (held(out) - self.ahead()).abs();
        self.rough = (self.rough * 0.998).max(strayed);
        self.rule += (strayed - self.rule) * 0.002;
        self.last = [held(out), self.last[0]];
        out
    }
}

fn held(sample: f32) -> f32 {
    if sample.is_nan() {
        return 0.0;
    }
    sample.clamp(-LOUDEST, LOUDEST)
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

    /// A tone of `hz` at half level, `frames` long from frame `from` on.
    fn tone(hz: f32, from: usize, frames: usize) -> alloc::vec::Vec<f32> {
        // A turning pointer: the core has no sine.
        let (mut x, mut y) = (0.5f32, 0.0f32);
        let turn = 6.283_185_5 * hz / 48_000.0;
        let mut out = alloc::vec::Vec::new();
        for _ in 0..from + frames {
            out.push(y);
            y += turn * x;
            x -= turn * y;
        }
        out.split_off(from)
    }

    /// The largest step away from going straight on, between neighbours.
    fn roughest(sound: &[f32]) -> f32 {
        let step = |w: &[f32]| (w[2] - 2.0 * w[1] + w[0]).abs();
        sound.windows(3).map(step).fold(0.0, f32::max)
    }

    /// `before` and then, after an edit, `after`, as they reach the card.
    fn across(before: &[f32], after: &[f32], wide: usize) -> alloc::vec::Vec<f32> {
        let mut seam = Seam::default();
        let mut heard = alloc::vec::Vec::new();
        for (at, sound) in [before, after].into_iter().enumerate() {
            if at == 1 {
                seam.changed();
            }
            for block in sound.chunks(64 * wide) {
                let mut block = block.to_vec();
                seam.pass(&mut block, wide, 48_000.0);
                heard.extend(block);
            }
        }
        heard
    }

    #[test]
    fn an_edit_that_tears_the_sound_makes_no_click() {
        let before = tone(220.0, 0, 64 * 13);
        let plain = roughest(&before);
        // Pulled out, another tone, the same one from its start, louder, upside down.
        let flipped: alloc::vec::Vec<f32> = tone(220.0, 832, 960).iter().map(|s| -s).collect();
        for after in [
            alloc::vec![0.0; 960],
            tone(330.0, 70, 960),
            tone(220.0, 0, 960),
            flipped,
        ] {
            let torn = roughest(&[&before[..], &after[..]].concat());
            let heard = across(&before, &after, 1);
            let mended = roughest(&heard);
            // What is left is a bend in the wave, no step.
            assert!(
                torn > plain * 20.0 && mended < torn * 0.1,
                "{torn} {mended} {plain}"
            );
            // Ten milliseconds later it is the new sound and nothing else.
            assert_eq!(heard[832 + 481..], after[481..]);
        }
    }

    #[test]
    fn a_sound_that_goes_on_through_an_edit_is_not_touched() {
        for hz in [55.0, 220.0, 3000.0, 11_000.0] {
            let sound = tone(hz, 0, 64 * 20);
            assert_eq!(across(&sound[..64 * 9], &sound[64 * 9..], 1), sound, "{hz}");
        }
        // Something that starts in silence starts as it is.
        let kick = tone(60.0, 0, 640);
        assert_eq!(across(&[0.0; 640], &kick, 1)[640..], kick);
        // Without an edit nothing is a tear.
        let mut seam = Seam::default();
        let mut block = [0.0, 0.0, 0.9, 0.9, 0.0, 0.0];
        seam.pass(&mut block, 1, 48_000.0);
        assert_eq!(block, [0.0, 0.0, 0.9, 0.9, 0.0, 0.0]);
    }

    #[test]
    fn a_saw_that_is_pulled_out_goes_over_into_silence() {
        for wave in [218, 436, 873] {
            let saw = |at: usize| (at % wave) as f32 / wave as f32 - 0.5;
            // Cut anywhere in its wave but at its own edge.
            for cut in (wave / 8..wave).step_by(wave / 7) {
                let before: alloc::vec::Vec<f32> = (0..wave * 12 + cut).map(saw).collect();
                let heard = across(&before, &[0.0; 960], 1);
                let last = before[before.len() - 1];
                let first = heard[before.len()];
                assert!((first - last).abs() < 0.1, "{wave} {cut}: {last} {first}");
                assert_eq!(heard[before.len() + 481..], [0.0; 479]);
            }
        }
    }

    #[test]
    fn a_level_that_ran_away_leaves_nothing_behind() {
        let loud = [f32::MAX, f32::MIN, f32::INFINITY, 1e30].repeat(16);
        let mut seam = Seam::default();
        seam.pass(&mut loud.clone(), 1, 48_000.0);
        // Seconds later an edit is mended as ever.
        for _ in 0..200 {
            seam.pass(&mut [0.5; 128], 1, 48_000.0);
        }
        seam.changed();
        let mut after = [0.0; 960];
        seam.pass(&mut after, 1, 48_000.0);
        assert!((after[0] - 0.5).abs() < 0.01, "{}", after[0]);
        assert_eq!(after[481..], [0.0; 479]);
    }

    #[test]
    fn a_seam_takes_other_channels_and_no_numbers() {
        // One channel becomes two: each goes on from what both ears heard.
        let mut seam = Seam::default();
        let mut one = [0.5; 2048];
        seam.pass(&mut one, 1, 48_000.0);
        seam.changed();
        let mut two = [0.0; 128];
        seam.pass(&mut two, 2, 48_000.0);
        assert!((two[0] - 0.5).abs() < 0.01 && (two[1] - 0.5).abs() < 0.01);
        // What is not a number does not stay in it.
        seam.pass(&mut [f32::NAN; 128], 2, 48_000.0);
        seam.changed();
        let mut after = [0.25; 2048];
        seam.pass(&mut after, 2, 48_000.0);
        assert!(after.iter().all(|s| s.is_finite()));
        assert_eq!(after[2047], 0.25);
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
