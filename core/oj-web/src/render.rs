//! A render in a page: the patch and its song run from the start, block by
//! block as fast as the page can, and written to a file a piece at a time,
//! as `oj render` writes it (`oj-render`). A page renders in a session of
//! its own, off its audio thread, so the session that plays goes on.
//!
//! The page drives it: `render <settings>` starts it; then, until the
//! answer says `rendered`, `render next` says how many frames the next block
//! runs and the page runs it (`oj_run`, `oj_next`). The bytes of the file
//! made since come at `oj_bytes` after each `render next`; the last answer
//! gives the head of the file, which goes before them all, and its last
//! bytes. The samples are never held whole: one block is held back, since
//! the end of a render may fall inside the last block run.

use crate::{Answer, Session};
use oj_render::course::Course;
use oj_render::stream::Writer;
use oj_render::{Settings, BLOCK};

/// A render under way.
pub(crate) struct Render {
    settings: Settings,
    course: Course,
    /// Made with the first block, once the channels are known.
    writer: Option<Writer>,
    channels: usize,
    /// The samples of the last block, not written yet: the end may fall
    /// inside it.
    held: Vec<f32>,
    /// The frame run that `held` starts on.
    held_at: usize,
    /// How many frames after it is run a sound comes out.
    late: usize,
    /// Frames of the block the page was last told to run.
    asked: usize,
    /// Bytes of the file given to the page so far.
    written: usize,
}

impl Render {
    /// The part of the block held that is in the file, which ends after
    /// `length` frames: what comes before the sound is there is not.
    fn kept(&self, length: usize) -> &[f32] {
        let at = |frame: usize| {
            let samples = frame
                .saturating_sub(self.held_at)
                .saturating_mul(self.channels);
            samples.min(self.held.len())
        };
        &self.held[at(self.late)..at(length.saturating_add(self.late))]
    }
}

impl Session {
    /// `render <seconds>|song [tail=] [rate=] [bits=] [format=]`.
    pub(crate) fn render_start(&mut self, words: &[&str]) -> Answer {
        const USAGE: &str = "expected: render <seconds>|song [tail=<seconds>|auto] [rate=<hz>] [bits=16|24|32f] [format=wav|flac] [only=<track>]";
        if self.render.is_some() || self.stage.running() {
            return Err(vec![
                "a page renders in a session of its own, which has not run: one render at a time"
                    .to_string(),
            ]);
        }
        let Some((first, rest)) = words.split_first() else {
            return Err(vec![USAGE.to_string()]);
        };
        let mut settings = Settings::new(48_000);
        settings.length = oj_render::length(first).map_err(|e| vec![e])?;
        for word in rest {
            let Some((key, value)) = word.split_once('=') else {
                return Err(vec![format!(
                    "'{word}' is not a setting: settings are <key>=<value>"
                )]);
            };
            match key {
                "name" | "out" | "to" | "path" | "file" | "dir" => {
                    return Err(vec![
                        "a page's render is handed to the person as a download; it names no file"
                            .to_string(),
                    ])
                }
                _ => settings.take(key, value).map_err(|e| vec![e])?,
            }
        }
        settings.check().map_err(|e| vec![e])?;
        let mut course = Course::new(&settings, BLOCK)?;
        if let Some(track) = &settings.only {
            // This session is the render's own: its patch and its song are too.
            oj_timeline::song::only(&mut self.main.patch, &mut self.song, track)?;
            self.compiled = None;
            self.play_song(oj_timeline::Song::from_patch(&self.song));
        }
        let program = self.program()?;
        // A song that cannot be read has no length: a render of it is
        // refused. A render of seconds plays the patch with what there is.
        let follow = match settings.length {
            oj_render::Length::Seconds(_) => None,
            oj_render::Length::Song => {
                oj_timeline::song::check(&self.song).map_err(|problems| problems.to_vec())?;
                Some(oj_timeline::host::followed(&program, &self.song)?)
            }
        };
        self.stage.unheard();
        self.stage
            .start(program, &self.kinds, settings.rate, crate::Half::Both);
        self.changed = false;
        // The sound comes out as late as the latest path, a master's look
        // ahead say: that much more is run, and left out at the start.
        let late = self.stage.latency() as usize;
        course.follow(follow, late)?;
        course.play_from_start(self.stage.transports())?;
        let asked = settings.request();
        self.render = Some(Render {
            settings,
            course,
            writer: None,
            channels: 0,
            held: Vec::new(),
            held_at: 0,
            late,
            asked: 0,
            written: 0,
        });
        Ok(vec![format!(
            "rendering {}",
            asked.trim_start_matches("render ")
        )])
    }

    /// `render next`: take in the block the page ran, and say the next one.
    pub(crate) fn render_next(&mut self) -> Answer {
        let Some(mut render) = self.render.take() else {
            return Err(vec!["no render is under way: say render first".to_string()]);
        };
        match self.render_step(&mut render) {
            Ok((lines, true)) => Ok(lines),
            Ok((lines, false)) => {
                self.render = Some(render);
                Ok(lines)
            }
            Err(why) => Err(why),
        }
    }

    /// One step of `render`: the lines, and whether it is done.
    fn render_step(&mut self, render: &mut Render) -> Result<(Vec<String>, bool), Vec<String>> {
        let done = self.stage.done() as usize;
        let mut body = Vec::new();
        if render.asked > 0 {
            let frames = render.asked;
            let heard = self.stage.heard();
            let channels = heard.len() / frames;
            if render.writer.is_none() {
                if channels == 0 {
                    return Err(vec![
                        "nothing reached an audio.out node, so there is no sound to write"
                            .to_string(),
                    ]);
                }
                render.channels = channels;
                (render.course).fit(&render.settings, channels)?;
                render.writer = Some(Writer::new(&render.settings, channels).map_err(|e| vec![e])?);
            }
            let heard = heard.to_vec();
            // The block before is whole: the end falls in this one at most.
            if let Some(mut writer) = render.writer.take() {
                writer.push(render.kept(usize::MAX), &mut body);
                render.writer = Some(writer);
            }
            render.held = heard;
            render.held_at = done - frames;
            let followed = render.course.followed().map(str::to_string);
            let transport = followed
                .as_deref()
                .and_then(|t| self.stage.transports().get(t));
            (render.course).ran(done, frames, transport, &render.held, render.channels)?;
        }
        match render.course.next(done)? {
            Some(frames) => {
                render.asked = frames;
                let followed = render.course.followed().map(str::to_string);
                let transport = followed
                    .as_deref()
                    .and_then(|t| self.stage.transports().get(t));
                let (made, total) = render.course.progress(done, transport);
                render.written += body.len();
                self.bytes = body;
                Ok((
                    vec![format!("frames {frames} made={made} total={total}")],
                    false,
                ))
            }
            None => {
                let length = render.course.length();
                if length == 0 {
                    return Err(vec!["the render is no frame long".to_string()]);
                }
                let Some(mut writer) = render.writer.take() else {
                    return Err(vec![
                        "nothing reached an audio.out node, so there is no sound to write"
                            .to_string(),
                    ]);
                };
                writer.push(render.kept(length), &mut body);
                let level = writer.level();
                let head = writer.finish(&mut body).map_err(|e| vec![e])?;
                let s = &render.settings;
                let rate = s.rate as f64;
                let main = render.course.main().unwrap_or(length);
                let line = format!(
                    "rendered seconds={:.6} main={:.6} frames={length} rate={} channels={} bits={} format={} head={} bytes={} peak={:.6} peak_db={:.2} clipped={}",
                    length as f64 / rate,
                    main as f64 / rate,
                    s.rate,
                    render.channels,
                    s.bits.word(),
                    s.format.word(),
                    head.len(),
                    head.len() + render.written + body.len(),
                    level.peak,
                    level.peak_db(),
                    level.clipped,
                );
                let mut bytes = head;
                bytes.extend(body);
                self.bytes = bytes;
                Ok((vec![line], true))
            }
        }
    }
}
