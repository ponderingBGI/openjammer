//! When a render ends, block by block: after a length in seconds, or where
//! the transport the song's tracks follow reaches the end of the song's
//! last clip, and then after a tail of seconds or once the sound has died
//! away. The host runs blocks while [`Course::next`] gives their size and
//! tells [`Course::ran`] of each, so every host ends a render on the same
//! frame.
//!
//! Frames are counted as the host runs them, from the first: a host whose
//! sound comes out late (`late` frames, a plugin's latency) runs that much
//! longer and leaves the first `late` frames out of the file.

use crate::settings::{Length, Settings, Tail, QUIET_LEVEL, QUIET_SECONDS, TAIL_MOST};
use crate::MAX_FRAMES;
use oj_transport::{Transport, Transports};

/// Where a render is, and where it ends once that is known.
#[derive(Debug, Clone)]
pub struct Course {
    rate: u32,
    /// The most frames a block of the host runs.
    block: usize,
    /// Where the sound asked for ends, in frames of the file: known at once
    /// for a length in seconds, and when the transport gets there for a song.
    main: Option<usize>,
    /// Where the file ends: known once the main part is, for a tail of
    /// seconds, and when the sound has died away for an automatic one.
    stop: Option<usize>,
    fixed_tail: bool,
    tail_frames: usize,
    late: usize,
    /// The transport a render of the song follows and the beat it ends on.
    follow: Option<(String, f64)>,
    /// The beat it ends on when the song goes on after it.
    until: f64,
    quiet_needed: usize,
    quiet: usize,
    looked: usize,
    last_beat: f64,
    /// The most frames the render runs: what its file holds.
    most: usize,
}

impl Course {
    /// The course `settings` ask for, on a host that runs blocks of at most
    /// `block` frames; refused with why when its length or tail cannot be
    /// rendered. A render of the song learns where it ends from
    /// [`Course::follow`].
    pub fn new(settings: &Settings, block: usize) -> Result<Course, Vec<String>> {
        let rate = settings.rate;
        let frames_of = |seconds: f64| (seconds * rate as f64).round();
        let most = |seconds: f64| {
            format!(
                "cannot render {seconds} s at {rate} Hz: a render is at most {MAX_FRAMES} frames"
            )
        };
        let asked = match settings.length {
            Length::Seconds(seconds) => {
                let frames = frames_of(seconds);
                if !(frames >= 0.0 && frames <= MAX_FRAMES as f64) {
                    return Err(vec![most(seconds)]);
                }
                if frames < 1.0 {
                    return Err(vec![format!(
                        "{seconds} s at {rate} Hz is less than a frame: there is nothing to render"
                    )]);
                }
                Some(frames as usize)
            }
            Length::Song => None,
        };
        let tail_frames = match settings.tail {
            Tail::Seconds(seconds) => {
                let frames = frames_of(seconds);
                if !(frames >= 0.0 && frames <= MAX_FRAMES as f64) {
                    return Err(vec![most(seconds)]);
                }
                frames as usize
            }
            Tail::Auto => frames_of(TAIL_MOST) as usize,
        };
        let fixed_tail = matches!(settings.tail, Tail::Seconds(_));
        Ok(Course {
            rate,
            block: block.max(1),
            main: asked,
            stop: asked.filter(|_| fixed_tail).map(|m| m + tail_frames),
            fixed_tail,
            tail_frames,
            late: 0,
            follow: None,
            until: settings.until.unwrap_or(f64::INFINITY),
            quiet_needed: frames_of(QUIET_SECONDS) as usize,
            quiet: 0,
            looked: 0,
            last_beat: f64::NEG_INFINITY,
            most: MAX_FRAMES,
        })
    }

    /// Follow `transport` to the song's end at beat `end` (a render of the
    /// song), with the host's sound coming out `late` frames late. Refused
    /// when the length and tail already known are too long together.
    pub fn follow(
        &mut self,
        follow: Option<(String, f64)>,
        late: usize,
    ) -> Result<(), Vec<String>> {
        let until = self.until;
        self.follow = follow.map(|(transport, end)| (transport, end.min(until)));
        self.late = late;
        if self.stop.is_some_and(|stop| stop + late > self.most) {
            let most = self.most;
            return Err(vec![format!(
                "the render with its tail reaches more than {most} frames, the most a file holds"
            )]);
        }
        Ok(())
    }

    /// Hold the render to what its file holds with `channels` channels
    /// ([`Settings::most_frames`]), once the host knows them, before the
    /// block that would pass it runs rather than when the file is finished.
    /// Refused at once when the length already known is longer.
    pub fn fit(&mut self, settings: &Settings, channels: usize) -> Result<(), Vec<String>> {
        self.most = self.most.min(settings.most_frames(channels));
        let known = self.stop.or(self.main);
        if known.is_some_and(|frames| frames + self.late > self.most) {
            let (most, rate) = (self.most, self.rate);
            return Err(vec![format!(
                "a {} file of {channels} channels of {} bits holds at most {most} frames ({:.0} s at {rate} Hz): render less, or as FLAC",
                settings.format.word().to_uppercase(),
                8 * settings.bits.bytes(),
                most as f64 / rate as f64,
            )]);
        }
        Ok(())
    }

    /// The transport the render follows to the song's end, if it does.
    pub fn followed(&self) -> Option<&str> {
        self.follow
            .as_ref()
            .map(|(transport, _)| transport.as_str())
    }

    /// A render of the song plays it from its start: the transport it
    /// follows is told to play on the first block, as if its autoplay were
    /// on (a transport the app made waits for a person to press play). One
    /// that plays already is not changed by it. Its loop, its count-in
    /// and its click are for practising, and are left out, and it pauses on
    /// the song's end. The host calls this once its transports are made,
    /// before the first block runs.
    pub fn play_from_start(&self, transports: &mut Transports) -> Result<(), Vec<String>> {
        match &self.follow {
            Some((name, end)) => transports.play_once(name, *end).map_err(|e| vec![e]),
            None => Ok(()),
        }
    }

    /// The frames the next block runs, `done` frames having run; none when
    /// the render is done. Refused when the render would grow past what a
    /// file holds before its end.
    pub fn next(&self, done: usize) -> Result<Option<usize>, Vec<String>> {
        let made = done.saturating_sub(self.late);
        if self.stop.is_some_and(|stop| made >= stop) {
            return Ok(None);
        }
        let room = match self.stop {
            Some(stop) => stop + self.late - done,
            None => self.block,
        };
        let frames = room.min(self.block);
        if done + frames > self.most {
            let most = self.most;
            return Err(vec![format!(
                "the render reached {most} frames, the most its file holds, before its end"
            )]);
        }
        Ok(Some(frames))
    }

    /// A block of `frames` frames ran, and `done` frames have run in all.
    /// `transport` is the one [`Course::followed`] names, as it stands after
    /// the block; `sound` is what the block gave, for each frame one sample
    /// per channel. Refused with why when a render of the song cannot reach
    /// its end.
    pub fn ran(
        &mut self,
        done: usize,
        frames: usize,
        transport: Option<&Transport>,
        sound: &[f32],
        channels: usize,
    ) -> Result<(), Vec<String>> {
        // A song ends where its transport reaches the end of its last clip,
        // on the frame the transport plays that beat on.
        if let (None, Some((name, end))) = (self.main, &self.follow) {
            let found = transport.ok_or_else(|| {
                vec![format!(
                    "the transport {name} does not run, so the song has no time"
                )]
            })?;
            let beat = found.position();
            let playing = found.motion().rolls();
            if beat < self.last_beat - 1e-9 {
                return Err(vec![format!(
                    "the transport {name} went back to beat {beat:.3} before the song's end at beat {end:.3} (a seek): take out what seeks it, or render a length in seconds"
                )]);
            }
            self.last_beat = beat;
            if let Some(on) = found.ended() {
                let at = done - frames + on;
                self.main = Some(at);
                if self.fixed_tail {
                    self.stop = Some(at + self.tail_frames);
                }
            } else if !playing {
                return Err(vec![format!(
                    "the transport {name} stopped at beat {beat:.3}, before the song's end at beat {end:.3}: a render of the song needs it to play to the end (render a length in seconds instead)"
                )]);
            }
        }
        // An automatic tail ends once the sound past the main part has been
        // quiet long enough, or at its longest.
        if let (Some(m), false) = (self.main, self.fixed_tail) {
            let made = done.saturating_sub(self.late);
            let channels = channels.max(1);
            // The frames looked at, as the host ran them: those of this
            // block past the main part and past what was looked at before.
            let first = done - frames;
            let from = (self.late + m.max(self.looked)).max(first);
            if from < done && sound.len() >= frames * channels {
                let peak = sound[(from - first) * channels..frames * channels]
                    .iter()
                    .fold(0f32, |p, s| p.max(s.abs()));
                if peak < QUIET_LEVEL {
                    self.quiet += done - from;
                } else {
                    self.quiet = 0;
                }
                self.looked = made;
            }
            if made >= m && (self.quiet >= self.quiet_needed || made >= m + self.tail_frames) {
                self.stop = Some(made.min(m + self.tail_frames));
            }
        }
        Ok(())
    }

    /// How far the render has got, `done` frames having run: the frames of
    /// the file made, and how many it will have in all when that is known,
    /// else a guess. `transport` is the one it follows, if any.
    pub fn progress(&self, done: usize, transport: Option<&Transport>) -> (usize, usize) {
        let made = done.saturating_sub(self.late);
        let guess = match (self.stop, self.main, &self.follow) {
            (Some(stop), _, _) => stop,
            (None, Some(m), _) => {
                m + self
                    .tail_frames
                    .min((2.0 * self.rate as f64).round() as usize)
            }
            (None, None, Some((_, end))) => {
                let beat = transport.map_or(0.0, |t| t.position());
                let more = if self.fixed_tail { self.tail_frames } else { 0 };
                if beat > 0.0 {
                    (done as f64 * end / beat) as usize + more
                } else {
                    made + more + 1
                }
            }
            (None, None, None) => made + 1,
        };
        (made, guess.max(made))
    }

    /// Where the sound asked for ends, in frames of the file, once known.
    pub fn main(&self) -> Option<usize> {
        self.main
    }

    /// The frames of the file, once the render is done.
    pub fn length(&self) -> usize {
        self.stop.unwrap_or(0)
    }

    /// The frames the host's sound comes out late, left out of the file.
    pub fn late(&self) -> usize {
        self.late
    }
}

#[cfg(test)]
mod until {
    use super::*;

    #[test]
    fn a_part_ends_on_its_beat_and_never_after_the_song() {
        for (said, ends) in [("8", 8.0), ("64", 32.0)] {
            let mut settings = Settings::new(48_000);
            settings.take("length", "song").unwrap();
            settings.take("until", said).unwrap();
            settings.take("from", "2.5").unwrap();
            let mut course = Course::new(&settings, 64).unwrap();
            course.follow(Some(("t".into(), 32.0)), 0).unwrap();
            assert_eq!(course.follow, Some(("t".to_string(), ends)));
        }
        assert!(Settings::new(48_000).take("until", "-1").is_err());
    }
}
