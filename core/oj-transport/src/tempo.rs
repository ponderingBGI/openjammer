//! Tempo and meter: where beats fall in frames.
//!
//! A beat here is a quarter note, which is what a tempo in BPM counts, and
//! a position is a number of beats from the start. A tempo map is a list of
//! tempos, each from a beat on, and a list of meters, each from a bar line
//! on. Between two tempos the tempo either holds or glides, and a glide is
//! straight in beats per frame against beats, as in the app's old engine
//! (`crates/ojcore/src/tempo.rs`), whose numbers this keeps: a frame is
//! found from the tempo point before it, whose own frame is whole, so a
//! long song does not drift.

/// One tempo of a map, from `beat` on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tempo {
    /// The beat it starts on.
    pub beat: f64,
    /// The frame that beat falls on: whole, so that every beat after it is
    /// found from a whole frame.
    pub frame: i64,
    /// The tempo it starts at, in BPM.
    pub bpm: f64,
    /// Frames a beat takes at the start.
    spq0: f64,
    /// How fast beats per frame change per beat; 0 while the tempo holds.
    omega: f64,
}

/// One meter of a map, from `beat` on, which is a bar line.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Meter {
    /// The beat (quarter note) it starts on.
    pub beat: f64,
    /// The number of the bar it starts, 1 for the first.
    pub bar: i64,
    /// Beats of the meter in a bar: the 3 of 3/4.
    pub per_bar: u32,
    /// The note a beat of the meter is: the 4 of 3/4, 8 for eighths.
    pub unit: u32,
}

impl Meter {
    /// Quarter notes in one beat of this meter.
    pub fn beat_len(&self) -> f64 {
        4.0 / self.unit as f64
    }

    /// Quarter notes in one bar of this meter.
    pub fn bar_len(&self) -> f64 {
        self.beat_len() * self.per_bar as f64
    }
}

/// Where a position lies in the meter.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    /// The bar, 1 for the first.
    pub bar: i64,
    /// The beat of the meter in that bar, 1 for the first.
    pub beat: u32,
    /// How far through that beat, from 0 to below 1.
    pub phase: f64,
}

/// A beat of the meter: its position, and which bar and beat it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tick {
    /// Its position in quarter notes.
    pub at: f64,
    /// Which meter of the map it is in.
    meter: usize,
    /// How many beats of the meter after that meter's start.
    index: i64,
    /// Its bar.
    pub bar: i64,
    /// Its beat in the bar, 1 for the first.
    pub beat: u32,
}

/// A tempo map at one sample rate.
#[derive(Debug, Clone, PartialEq)]
pub struct Map {
    rate: f64,
    tempos: Vec<Tempo>,
    meters: Vec<Meter>,
}

/// The most meters a map keeps. A meter that is changed live adds one, so
/// a meter wired to something that moves cannot grow it without end: the
/// oldest go first.
const METERS: usize = 256;

/// The furthest beat a map, a seek or a meter may name: a hundred million
/// beats, a week at 10000 BPM. Past it a frame or the index of a beat of
/// the meter would no longer be a whole number that `f64` and `i64` hold
/// exactly, so such a beat is refused where it comes in.
pub const MAX_BEAT: f64 = 1e8;

/// The furthest frame a tempo of a map may fall on, pinned or worked out:
/// 2^52, past which an `f64` no longer holds every whole frame.
pub const MAX_FRAME: i64 = 1 << 52;

fn spq(rate: f64, bpm: f64) -> f64 {
    rate * 60.0 / bpm
}

impl Map {
    /// One tempo and one meter from the first beat on.
    pub fn constant(rate: f64, bpm: f64, per_bar: u32, unit: u32) -> Map {
        let mut map = Map {
            rate,
            tempos: Vec::new(),
            meters: vec![Meter {
                beat: 0.0,
                bar: 1,
                per_bar: per_bar.max(1),
                unit: unit.max(1),
            }],
        };
        map.anchor(0.0, 0, bpm, bpm, 0.0);
        map
    }

    /// The sample rate the map counts frames at.
    pub fn rate(&self) -> f64 {
        self.rate
    }

    /// The tempos, in order.
    pub fn tempos(&self) -> &[Tempo] {
        &self.tempos
    }

    /// The meters, in order.
    pub fn meters(&self) -> &[Meter] {
        &self.meters
    }

    /// Start the tempo again at `beat`, which falls on `frame`: from `from`
    /// BPM, gliding to `to` over `over` beats, then holding. What the map
    /// said before is forgotten: a tempo that is changed live runs on from
    /// where the transport is, and the beats before it are found at the new
    /// tempo when they are looked for.
    pub fn anchor(&mut self, beat: f64, frame: i64, from: f64, to: f64, over: f64) {
        self.tempos.clear();
        let mut first = Tempo {
            beat,
            frame,
            bpm: from,
            spq0: spq(self.rate, from),
            omega: 0.0,
        };
        if over > 0.0 && from != to {
            first.omega = (1.0 / spq(self.rate, to) - 1.0 / first.spq0) / over;
            let end = beat + over;
            self.tempos.push(first);
            let frame = self.frame_at(end);
            self.tempos.push(Tempo {
                beat: end,
                frame,
                bpm: to,
                spq0: spq(self.rate, to),
                omega: 0.0,
            });
        } else {
            first.bpm = to;
            first.spq0 = spq(self.rate, to);
            self.tempos.push(first);
        }
    }

    /// Change the meter from the bar line at or before `beat` on: that bar
    /// keeps its number and has the new meter. The meters after it are
    /// forgotten.
    pub fn set_meter(&mut self, beat: f64, per_bar: u32, unit: u32) {
        let (per_bar, unit) = (per_bar.max(1), unit.max(1));
        let at = self.meter_index(beat);
        let m = self.meters[at];
        let bars = ((beat - m.beat) / m.bar_len()).floor().max(0.0);
        let line = Meter {
            beat: m.beat + bars * m.bar_len(),
            bar: m.bar + bars as i64,
            per_bar,
            unit,
        };
        self.meters.truncate(at + 1);
        if self.meters[at].beat == line.beat {
            self.meters[at] = line;
        } else {
            self.meters.push(line);
        }
        if self.meters.len() > METERS {
            self.meters.drain(..self.meters.len() - METERS);
        }
    }

    /// Put meters in place of the map's own.
    pub fn take_meters(&mut self, from: &Map) {
        self.meters.clone_from(&from.meters);
    }

    /// Read a tempo map from its text. Each line, or each part between
    /// `;`, is one of:
    ///
    /// ```text
    /// tempo <beat> <bpm>               the tempo holds from this beat
    /// tempo <beat> <bpm> -> <bpm2>     it glides to bpm2 by the next tempo
    /// tempo <beat> <bpm> ->            it glides to the next tempo's bpm
    /// meter <beat> <n>/<d>             a meter from this bar line on
    /// ```
    ///
    /// A tempo may end in `frame=<n>` to pin the frame its beat falls on;
    /// otherwise it is worked out from the tempo before. The first tempo is
    /// at beat 0 (and frame 0), and beats and frames rise. A meter starts on
    /// a bar line of the meter before. Without a meter line the map has
    /// none, and whoever reads it supplies one. `#` starts a comment, which
    /// runs to the end of its line, `;` and all. Beats are at most
    /// [`MAX_BEAT`] and frames at most [`MAX_FRAME`].
    pub fn parse(text: &str, rate: f64) -> Result<Map, String> {
        struct Point {
            beat: f64,
            bpm: f64,
            end: Option<Option<f64>>,
            frame: Option<i64>,
        }
        let mut points: Vec<Point> = Vec::new();
        let mut meters: Vec<Meter> = Vec::new();
        let parts = text
            .lines()
            .map(|line| line.split('#').next().unwrap_or(""))
            .flat_map(|line| line.split(';'));
        for (n, part) in parts.enumerate() {
            let words: Vec<&str> = part.split_whitespace().collect();
            let bad = |why: &str| format!("tempo map, part {}: {why}: '{}'", n + 1, part.trim());
            let number = |word: &str| word.parse::<f64>().ok().filter(|v| v.is_finite());
            match words.as_slice() {
                [] => {}
                ["tempo", beat, bpm, rest @ ..] => {
                    let (Some(beat), Some(bpm)) = (number(beat), number(bpm)) else {
                        return Err(bad("expected tempo <beat> <bpm>"));
                    };
                    let mut point = Point {
                        beat,
                        bpm,
                        end: None,
                        frame: None,
                    };
                    let mut rest = rest;
                    if let ["->", more @ ..] = rest {
                        match more.first().and_then(|w| number(w)) {
                            Some(to) => {
                                point.end = Some(Some(to));
                                rest = &more[1..];
                            }
                            None => {
                                point.end = Some(None);
                                rest = more;
                            }
                        }
                    }
                    for word in rest {
                        match word.strip_prefix("frame=").map(str::parse::<i64>) {
                            Some(Ok(frame)) if (0..=MAX_FRAME).contains(&frame) => {
                                point.frame = Some(frame)
                            }
                            _ => {
                                return Err(bad(&format!(
                                    "expected frame=<whole frames from 0 to {MAX_FRAME}>"
                                )))
                            }
                        }
                    }
                    let ok = |bpm: f64| (1.0..=10_000.0).contains(&bpm);
                    if !ok(point.bpm) || point.end.flatten().is_some_and(|b| !ok(b)) {
                        return Err(bad("a tempo is from 1 to 10000 BPM"));
                    }
                    if !(0.0..=MAX_BEAT).contains(&point.beat) {
                        return Err(bad(&format!("a beat is from 0 to {MAX_BEAT}")));
                    }
                    if points.last().is_some_and(|p| p.beat >= point.beat) {
                        return Err(bad("tempos are in the order of their beats"));
                    }
                    points.push(point);
                }
                ["meter", beat, meter] => {
                    let beat = number(beat).filter(|b| (0.0..=MAX_BEAT).contains(b));
                    let parts = meter.split_once('/');
                    let whole = |w: &str| w.parse::<u32>().ok().filter(|v| (1..=64).contains(v));
                    let (Some(beat), Some((n, d))) = (beat, parts) else {
                        return Err(bad(&format!(
                            "expected meter <beat> <n>/<d>, the beat from 0 to {MAX_BEAT}"
                        )));
                    };
                    let (Some(per_bar), Some(unit)) = (whole(n), whole(d)) else {
                        return Err(bad("a meter is <1 to 64>/<1 to 64>"));
                    };
                    let bar = match meters.last() {
                        None if beat != 0.0 => return Err(bad("the first meter is at beat 0")),
                        None => 1,
                        Some(m) => {
                            let bars = (beat - m.beat) / m.bar_len();
                            if bars <= 0.0 || (bars - bars.round()).abs() > 1e-9 {
                                return Err(bad("a meter starts on a bar line of the one before"));
                            }
                            m.bar + bars.round() as i64
                        }
                    };
                    meters.push(Meter {
                        beat,
                        bar,
                        per_bar,
                        unit,
                    });
                }
                _ => return Err(bad("expected tempo or meter")),
            }
        }
        let Some(first) = points.first() else {
            return Err("tempo map: it needs a tempo at beat 0".to_string());
        };
        if first.beat != 0.0 || first.frame.is_some_and(|f| f != 0) {
            return Err("tempo map: the first tempo is at beat 0 and frame 0".to_string());
        }
        let mut map = Map {
            rate,
            tempos: Vec::with_capacity(points.len()),
            meters,
        };
        for (i, point) in points.iter().enumerate() {
            let next = points.get(i + 1);
            let end = match (point.end, next) {
                (Some(Some(to)), Some(_)) => to,
                (Some(None), Some(next)) => next.bpm,
                _ => point.bpm,
            };
            let spq0 = spq(rate, point.bpm);
            let omega = match next {
                Some(next) if end != point.bpm => {
                    (1.0 / spq(rate, end) - 1.0 / spq0) / (next.beat - point.beat)
                }
                _ => 0.0,
            };
            let frame = match (point.frame, map.tempos.is_empty()) {
                (_, true) => 0,
                (Some(frame), false) => frame,
                (None, false) => map.frame_at(point.beat),
            };
            if frame > MAX_FRAME {
                return Err(format!(
                    "tempo map: the tempo at beat {} falls past frame {MAX_FRAME}",
                    point.beat
                ));
            }
            if map.tempos.last().is_some_and(|t| t.frame >= frame) {
                return Err(format!(
                    "tempo map: the tempo at beat {} falls on frame {frame}, which is not after the one before",
                    point.beat
                ));
            }
            map.tempos.push(Tempo {
                beat: point.beat,
                frame,
                bpm: point.bpm,
                spq0,
                omega,
            });
        }
        Ok(map)
    }

    fn tempo_by_beat(&self, beat: f64) -> &Tempo {
        let at = self.tempos.partition_point(|t| t.beat <= beat);
        &self.tempos[at.saturating_sub(1)]
    }

    fn tempo_by_frame(&self, frame: f64) -> &Tempo {
        let at = self.tempos.partition_point(|t| t.frame as f64 <= frame);
        &self.tempos[at.saturating_sub(1)]
    }

    /// The frame a beat falls on, to the nearest whole frame. A beat before
    /// the first tempo is found at that tempo. A beat that its tempo would
    /// put on or after the frame the next tempo is pinned to falls on that
    /// frame: from there on the playhead is at the next tempo's beat
    /// ([`Map::beat_at`]), so it has reached this beat.
    pub fn frame_at(&self, beat: f64) -> i64 {
        let at = self.tempos.partition_point(|t| t.beat <= beat);
        let frame = self.frame_in(beat);
        match self.tempos.get(at) {
            Some(next) => frame.min(next.frame),
            None => frame,
        }
    }

    /// The frame a beat falls on at the tempo it is in.
    fn frame_in(&self, beat: f64) -> i64 {
        let t = self.tempo_by_beat(beat);
        let q = beat - t.beat;
        let frames = if t.omega == 0.0 || q <= 0.0 {
            t.spq0 * q
        } else {
            libm::log1p(t.spq0 * t.omega * q) / t.omega
        };
        // A beat far past the map's end may lie past what a frame holds:
        // it stays at the furthest frame rather than overflowing.
        t.frame.saturating_add(frames.round() as i64)
    }

    /// The beat at a frame, with its fraction.
    pub fn beat_at(&self, frame: f64) -> f64 {
        let t = self.tempo_by_frame(frame);
        let s = frame - t.frame as f64;
        let q = if t.omega == 0.0 || s <= 0.0 {
            s / t.spq0
        } else {
            libm::expm1(t.omega * s) / (t.spq0 * t.omega)
        };
        t.beat + q
    }

    /// The tempo at a beat, in BPM.
    pub fn bpm_at(&self, beat: f64) -> f64 {
        let t = self.tempo_by_beat(beat);
        let q = (beat - t.beat).max(0.0);
        self.rate * 60.0 * (1.0 / t.spq0 + t.omega * q)
    }

    /// The glide a beat is in: the beats left of it and the tempo it ends
    /// at. Where the tempo holds, no beats and the tempo there.
    pub fn glide_at(&self, beat: f64) -> (f64, f64) {
        let at = self.tempos.partition_point(|t| t.beat <= beat);
        let at = at.saturating_sub(1);
        match self.tempos.get(at + 1) {
            Some(next) if self.tempos[at].omega != 0.0 => ((next.beat - beat).max(0.0), next.bpm),
            _ => (0.0, self.bpm_at(beat)),
        }
    }

    fn meter_index(&self, beat: f64) -> usize {
        self.meters
            .partition_point(|m| m.beat <= beat)
            .saturating_sub(1)
    }

    /// The meter at a beat.
    pub fn meter_at(&self, beat: f64) -> Meter {
        self.meters[self.meter_index(beat)]
    }

    fn tick(&self, meter: usize, index: i64) -> Tick {
        let m = self.meters[meter];
        Tick {
            at: m.beat + index as f64 * m.beat_len(),
            meter,
            index,
            bar: m.bar + index.div_euclid(m.per_bar as i64),
            beat: index.rem_euclid(m.per_bar as i64) as u32 + 1,
        }
    }

    /// The meter a bar is in, by the bar's number.
    pub fn meter_of_bar(&self, bar: i64) -> Meter {
        let at = self
            .meters
            .partition_point(|m| m.bar <= bar)
            .saturating_sub(1);
        self.meters[at]
    }

    /// The position of a beat of the meter, by its bar and its beat in that
    /// bar (1 for the first of each), in the meter that bar is in: what a
    /// `bar.beat` a person types means. `None` when the bar has no such
    /// beat or the position is not from 0 to [`MAX_BEAT`].
    pub fn beat_of(&self, bar: i64, beat: u32) -> Option<f64> {
        let m = self.meter_of_bar(bar);
        if beat == 0 || beat > m.per_bar {
            return None;
        }
        let index = (bar - m.bar) * m.per_bar as i64 + (beat - 1) as i64;
        Some(m.beat + index as f64 * m.beat_len()).filter(|at| (0.0..=MAX_BEAT).contains(at))
    }

    /// Where a position lies in the meter.
    pub fn place(&self, beat: f64) -> Place {
        let at = self.meter_index(beat);
        let m = self.meters[at];
        let beats = (beat - m.beat) / m.beat_len();
        let index = beats.floor();
        let tick = self.tick(at, index as i64);
        Place {
            bar: tick.bar,
            beat: tick.beat,
            phase: (beats - index).clamp(0.0, 1.0 - f64::EPSILON),
        }
    }

    /// The first beat of the meter at `beat` or after it. One a hair
    /// before it, which a meter worked out anew puts there, is that beat.
    pub fn tick_at(&self, beat: f64) -> Tick {
        let at = self.meter_index(beat);
        let m = self.meters[at];
        let index = ((beat - m.beat) / m.beat_len() - 1e-9).ceil() as i64;
        // Past the next meter's start, the beat is that meter's first.
        self.after(self.tick(at, index), 0)
    }

    /// The first beat of the meter that the playhead has not passed on
    /// `frame`: one that falls on that frame or after it, and is not behind
    /// the beat the playhead reads there by more than a frame. A pin puts
    /// every beat before its own on its frame; those are behind it.
    pub fn tick_from(&self, frame: i64) -> Tick {
        let beat = self.beat_at(frame as f64);
        let hair = self.bpm_at(beat) / (self.rate * 60.0);
        let mut tick = self.tick_at(beat - hair);
        // Rounding may still put that beat on the frame before; the one
        // after it is past the playhead, so this takes one step at most.
        if self.frame_at(tick.at) < frame {
            tick = self.after(tick, 1);
        }
        tick
    }

    /// The beat of the meter `by` beats after `tick`, across meter changes.
    pub fn after(&self, tick: Tick, by: u32) -> Tick {
        let mut at = tick.meter;
        let mut index = tick.index + by as i64;
        loop {
            let m = self.meters[at];
            let beat = m.beat + index as f64 * m.beat_len();
            match self.meters.get(at + 1) {
                Some(next) if beat >= next.beat - 1e-9 => {
                    index = ((beat - next.beat) / next.beat_len()).round() as i64;
                    at += 1;
                }
                _ => return self.tick(at, index),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    //! The tests of the app's old `crates/ojcore/src/tempo.rs` and
    //! `transport.rs`, with its ticks (960 to a quarter note) as beats.
    use super::*;

    const PPQ: f64 = 960.0;

    fn map(text: &str) -> Map {
        let mut map = Map::parse(text, 48_000.0).unwrap();
        if map.meters.is_empty() {
            map.meters.push(Meter {
                beat: 0.0,
                bar: 1,
                per_bar: 4,
                unit: 4,
            });
        }
        map
    }

    fn sample_at_tick(map: &Map, tick: u64) -> i64 {
        map.frame_at(tick as f64 / PPQ)
    }

    fn tick_at_sample(map: &Map, sample: i64) -> u64 {
        (map.beat_at(sample as f64) * PPQ).round() as u64
    }

    #[test]
    fn constant_segment_is_exact_at_quarter_boundaries() {
        let rt = map("tempo 0 120");
        assert_eq!(sample_at_tick(&rt, 960), 24_000);
        assert_eq!(tick_at_sample(&rt, 24_000), 960);
        assert_eq!(sample_at_tick(&rt, 3_840), 96_000);
    }

    #[test]
    fn ramped_segment_uses_next_tempo_when_continuing() {
        let rt = map("tempo 0 120 ->; tempo 4 180 frame=83178");
        let halfway = sample_at_tick(&rt, 1_920);
        assert!(halfway > 40_000 && halfway < 48_000, "{halfway}");
        assert_eq!(sample_at_tick(&rt, 3_840), 83_178);
        // The old map's bpm_end was not heard when continuing; here a
        // glide names its end or takes the next tempo's, so the same map
        // is written as `->` alone.
    }

    #[test]
    fn tick_sample_round_trip_is_monotonic() {
        let rt = map("tempo 0 90 -> 150; tempo 8 150 frame=215342");
        let mut previous = 0;
        for tick in 0..12_000 {
            let sample = sample_at_tick(&rt, tick);
            assert!(sample >= previous);
            previous = sample;
            assert!(tick_at_sample(&rt, sample).abs_diff(tick) <= 1);
        }
    }

    #[test]
    fn lookups_in_any_order_agree() {
        // The old test held a cursor's hint to a cold search. There is no
        // hint here; a lookup in any order must give what one in order does.
        // The old test's map pinned its tempos to frames (103783, 190258)
        // that are not where its glides end (105017 and 195258), so a frame
        // just before a pin belongs to the tempo after it there and a tick
        // does not come back from its frame; the old test asked no round
        // trip. The pins are checked on that map, and the lookups on the
        // same tempos with the frames worked out.
        let pinned =
            map("tempo 0 120 -> 100; tempo 4 100 -> 160 frame=103783; tempo 8 160 frame=190258");
        assert_eq!(sample_at_tick(&pinned, 3_840), 103_783);
        assert_eq!(sample_at_tick(&pinned, 7_680), 190_258);
        let rt = map("tempo 0 120 -> 100; tempo 4 100 -> 160; tempo 8 160");
        let mut seed = 0x2545_f491_u64;
        let mut queries = Vec::new();
        for _ in 0..256 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            queries.push(seed % 20_000);
        }
        let in_order: Vec<_> = {
            let mut sorted = queries.clone();
            sorted.sort();
            sorted
                .iter()
                .map(|t| (*t, sample_at_tick(&rt, *t)))
                .collect()
        };
        for tick in queries {
            let sample = sample_at_tick(&rt, tick);
            let found = in_order.iter().find(|(t, _)| *t == tick).unwrap().1;
            assert_eq!(sample, found);
            assert!(tick_at_sample(&rt, sample).abs_diff(tick) <= 1);
            let a = rt.place(tick as f64 / PPQ);
            let b = rt.place(tick_at_sample(&rt, sample) as f64 / PPQ);
            assert!(a.bar == b.bar || a.phase > 0.99 || b.phase > 0.99);
        }
        assert_eq!(sample_at_tick(&rt, 3_840), 105_017);
        assert_eq!(sample_at_tick(&rt, 7_680), 195_258);
    }

    #[test]
    fn one_point_map_drives_position() {
        let rt = map("tempo 0 120");
        let beat = rt.beat_at(96_000.0 + 48_000.0);
        let place = rt.place(beat);
        assert_eq!((place.bar, place.beat, (beat * PPQ) as u64), (2, 3, 5_760));
        assert!(place.phase < 1e-6);
    }

    #[test]
    fn meters_count_bars_across_changes() {
        let rt = map("tempo 0 120; meter 0 4/4; meter 8 6/8; meter 14 3/4");
        assert_eq!(rt.meters()[1].bar, 3);
        assert_eq!(rt.meters()[2].bar, 5);
        let place = rt.place(8.5);
        assert_eq!((place.bar, place.beat), (3, 2));
        // Beats of the meter, one after another, across the changes.
        let mut tick = rt.tick_from(0);
        let mut seen = Vec::new();
        while tick.at < 17.0 {
            seen.push((tick.bar, tick.beat));
            tick = rt.after(tick, 1);
        }
        assert_eq!(seen.len(), 8 + 12 + 3);
        assert_eq!(seen[8], (3, 1));
        assert_eq!(seen[14], (4, 1));
        assert_eq!(seen[20], (5, 1));
        assert!(Map::parse("tempo 0 120; meter 0 4/4; meter 3 3/4", 48_000.0).is_err());
    }

    #[test]
    fn a_bad_map_says_where() {
        for (text, says) in [
            ("tempo 4 120", "beat 0"),
            ("tempo 0 120; tempo 0 130", "order"),
            ("tempo 0 0", "BPM"),
            ("tempo 0 120 frame=x", "frame"),
            ("swing 0 1", "expected tempo or meter"),
        ] {
            let why = Map::parse(text, 48_000.0).unwrap_err();
            assert!(why.contains(says), "{text}: {why}");
        }
    }

    #[test]
    fn a_comment_runs_to_the_end_of_its_line() {
        let read = Map::parse("tempo 0 120 # rehearsal; pickup\ntempo 4 90", 48_000.0).unwrap();
        assert_eq!(read.tempos().len(), 2);
        assert_eq!(read.tempos()[1].bpm, 90.0);
        // A `;` before the comment still parts the line.
        let read = Map::parse("tempo 0 120; tempo 4 90 # slower", 48_000.0).unwrap();
        assert_eq!(read.tempos().len(), 2);
    }

    #[test]
    fn numbers_past_what_a_frame_holds_are_refused_not_overflowed() {
        // Each of these overflowed an i64 while it was read, or later
        // while beats were counted: now each is a map that cannot be read.
        for (text, says) in [
            ("tempo 0 120; meter 0 4/4; meter 1e20 4/4", "meter <beat>"),
            ("tempo 0 120; tempo 1e20 120", "a beat is from 0"),
            (
                "tempo 0 120; tempo 1 120 frame=9223372036854775807; tempo 2 120",
                "frame=<whole frames",
            ),
            (
                "tempo 0 120; tempo 1 120 frame=4503599627370496; tempo 2 120",
                "past frame",
            ),
        ] {
            let why = Map::parse(text, 48_000.0).unwrap_err();
            assert!(why.contains(says), "{text}: {why}");
        }
        // The furthest that may be said is read.
        let far = Map::parse("tempo 0 120; meter 0 4/4; meter 1e8 3/4", 48_000.0).unwrap();
        assert_eq!(far.meters()[1].bar, 25_000_001);
        // A beat past the map is found at its furthest frame, not a panic.
        assert_eq!(far.frame_at(1e300), i64::MAX);
    }
}
