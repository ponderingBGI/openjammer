//! Tracks that come in and go out on a beat to come: what waits, in the words
//! of the `cue` request, the song it makes, and the ops that keep it.

use crate::host::change_known;
use crate::song::Song;
use oj_core::{Op, Patch};
use std::fmt;

/// What a `cue` request looks like.
const USAGE: &str = "cue [<beat> <track>.mute=0|1 [<track>.solo=0|1 ...]|off]";

/// What waits for one beat: which tracks are muted or soloed from then on.
#[derive(Debug, Clone, PartialEq)]
pub struct Waits {
    /// The beat it waits for.
    pub beat: f64,
    /// Each track with its `mute` or `solo`, and what that is from then on.
    sets: Vec<(String, &'static str, bool)>,
}

impl Waits {
    /// Read the words after `cue`: nothing waits after `off`.
    pub fn parse(words: &[&str]) -> Result<Option<Waits>, Vec<String>> {
        let wrong = |word: &str| vec![format!("expected {USAGE}, not '{word}'")];
        let (beat, tracks) = match words {
            ["off"] => return Ok(None),
            [beat, tracks @ ..] if !tracks.is_empty() => (beat, tracks),
            _ => return Err(wrong(&words.join(" "))),
        };
        let at = beat.parse::<f64>().ok();
        let at = at.filter(|beat| beat.is_finite() && *beat >= 0.0);
        let set = |word: &&str| {
            let (port, on) = word.rsplit_once('=')?;
            let (track, port) = port
                .rsplit_once('.')
                .filter(|(track, _)| !track.is_empty())?;
            let port = ["mute", "solo"].into_iter().find(|name| *name == port)?;
            let on = [("0", false), ("1", true)]
                .into_iter()
                .find(|(is, _)| *is == on)?;
            Some((track.to_string(), port, on.1))
        };
        let sets = (tracks.iter()).map(|word| set(word).ok_or_else(|| wrong(word)));
        Ok(Some(Waits {
            beat: at.ok_or_else(|| wrong(beat))?,
            sets: sets.collect::<Result<_, _>>()?,
        }))
    }

    /// The ops that make the song `patch` so. What is off is not set at all, as
    /// a page writes it.
    pub fn ops(&self, patch: &Patch) -> Vec<Op> {
        let is = |track: &str, port: &str| {
            let node = patch.nodes.iter().find(|n| n.id == track);
            node.is_some_and(|n| n.sets.iter().any(|(name, _)| name == port))
        };
        let line = |(track, port, on): &(String, &str, bool)| match on {
            true => Some(format!("set {track}.{port} 1")),
            false => is(track, port).then(|| format!("unset {track}.{port}")),
        };
        let lines = self.sets.iter().filter_map(line);
        lines.filter_map(|line| Op::parse(&line).ok()?).collect()
    }

    /// The song from that beat on: `playing`, which plays the sound song
    /// `patch`, with these tracks as they are then. `patch` stays as it was.
    pub fn song(&self, patch: &mut Patch, playing: &Song) -> Result<Song, Vec<String>> {
        for (track, ..) in &self.sets {
            if !(patch.nodes.iter()).any(|n| n.kind == "track" && n.id == *track) {
                return Err(vec![format!("the song has no track '{track}'")]);
            }
        }
        let changed = change_known(patch, &self.ops(patch), true)?;
        let mut song = playing.clone();
        match &changed.touched {
            Some((before, after)) => song.update(patch, before, after),
            None => song = Song::from_patch(patch),
        }
        let back = patch.apply_all(&changed.undo);
        back.map_err(|(_, why)| vec![why.to_string()])?;
        Ok(song)
    }
}

impl fmt::Display for Waits {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "cue {}", self.beat)?;
        (self.sets.iter())
            .try_for_each(|(track, port, on)| write!(f, " {track}.{port}={}", *on as u8))
    }
}

/// What waits, as every client is told it.
pub fn line(waits: Option<&Waits>) -> String {
    waits.map_or_else(|| "cue off".to_string(), Waits::to_string)
}
