//! Edits of the song that wait for a beat: tracks that come in and go out
//! together, or music written anew while it plays. What waits, in the words
//! of the `cue` request, and the song it makes.

use crate::host::{change_known, parse_ops};
use crate::song::Song;
use oj_core::{Op, Patch};
use std::fmt;

/// What a `cue` request looks like.
const USAGE: &str = "cue [<beat> [<op>; <op>; ...]|off]";

/// How many beats can have something wait for them.
const MOST: usize = 64;

/// The edit that waits for one beat.
#[derive(Debug, Clone, PartialEq)]
pub struct Waits {
    /// The beat it waits for.
    pub beat: f64,
    /// Ops of the song as it is then.
    pub ops: Vec<Op>,
}

/// The beat that something waits for, and the song from there on.
pub type Next = Option<(f64, Song)>;

/// All that waits, the nearest beat first: each edit is one of the song that
/// those before it made.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Cue(Vec<Waits>);

impl Cue {
    /// What waits after the request with the words `asked` after `cue`: an edit
    /// takes the place of what waited for its beat, and no ops leave none there.
    pub fn after(&self, asked: &str) -> Result<Cue, Vec<String>> {
        let asked = asked.trim();
        if asked == "off" {
            return Ok(Cue::default());
        }
        let (beat, ops) = asked.split_once(char::is_whitespace).unwrap_or((asked, ""));
        let at = beat.parse::<f64>().ok();
        let beat = at
            .filter(|beat| beat.is_finite() && *beat >= 0.0)
            .ok_or_else(|| vec![format!("expected {USAGE}, not '{beat}'")])?;
        let mut all = self.0.clone();
        all.retain(|waits| waits.beat != beat);
        if !ops.trim().is_empty() {
            let ops = parse_ops(ops)?;
            if all.len() == MOST {
                return Err(vec![format!("edits wait for {MOST} beats already")]);
            }
            let at = all.partition_point(|waits| waits.beat < beat);
            all.insert(at, Waits { beat, ops });
        }
        Ok(Cue(all))
    }

    /// The edit that comes next.
    pub fn next(&self) -> Option<&Waits> {
        self.0.first()
    }

    /// Take the edit that came.
    pub fn take_next(&mut self) -> Option<Waits> {
        (!self.0.is_empty()).then(|| self.0.remove(0))
    }

    /// All of it moves along with the song.
    pub fn along(&mut self, beats: f64) {
        for waits in &mut self.0 {
            waits.beat += beats;
        }
    }

    /// Whether nothing waits.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The edits that can still be made of `patch`, a sound song, each once
    /// those before it are, and why the others cannot.
    pub fn fitting(&self, patch: &Patch) -> (Cue, Vec<String>) {
        if self.is_empty() {
            return Default::default();
        }
        let (mut then, mut problems) = (patch.clone(), Vec::new());
        let mut fits = |waits: &&Waits| match change_known(&mut then, &waits.ops, true) {
            Ok(_) => true,
            Err(mut why) => {
                problems.append(&mut why);
                false
            }
        };
        let all = self.0.iter().filter(|waits| fits(waits)).cloned().collect();
        (Cue(all), problems)
    }

    /// The beat of the edit that comes next and the song from there on, once
    /// `playing` plays `patch`: what a host has wait with [`Conductor::cue`]
    /// whenever it puts a song in, or that beat would bring back the song from
    /// before. `None` when nothing waits.
    ///
    /// [`Conductor::cue`]: crate::Conductor::cue
    pub fn ready(&self, patch: &mut Patch, playing: &Song) -> Result<Next, Vec<String>> {
        let next = self.next();
        next.map(|waits| Ok((waits.beat, waits.song(patch, playing)?)))
            .transpose()
    }

    /// What waits, as every client is told it: `cue off`, for what was said
    /// before no longer holds, and then a line for each beat.
    pub fn lines(&self) -> Vec<String> {
        let all = self.0.iter().map(Waits::to_string);
        std::iter::once("cue off".to_string()).chain(all).collect()
    }
}

impl Waits {
    /// The song from its beat on: `playing`, which plays the sound song
    /// `patch`, with this edit made. `patch` stays as it was.
    pub fn song(&self, patch: &mut Patch, playing: &Song) -> Result<Song, Vec<String>> {
        let changed = change_known(patch, &self.ops, true)?;
        let song = match &changed.touched {
            Some((before, after)) => {
                let mut song = playing.clone();
                song.update(patch, before, after);
                song
            }
            None => Song::from_patch(patch),
        };
        let back = patch.apply_all(&changed.undo);
        back.map_err(|(_, why)| vec![why.to_string()])?;
        Ok(song)
    }
}

impl fmt::Display for Waits {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "cue {}", self.beat)?;
        (self.ops.iter().enumerate())
            .try_for_each(|(n, op)| write!(f, "{} {op}", if n > 0 { ";" } else { "" }))
    }
}
