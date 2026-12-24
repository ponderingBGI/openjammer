//! Where the song was, on the disk while it plays.
//!
//! An engine that crashes in a set is started again at once, and the song
//! goes on where it would be by then, in time with whoever played on. So
//! where each transport is stands in a small file beside the patch
//! (`<patch>.left`), written once a second while one plays and whenever one
//! is moved, by the thread of the takes' journal. An engine that ends as it
//! is asked to removes it: a patch opened then stands at its start.

use oj_timeline::journal::Journal;
use oj_transport::{Command, Left, Transports};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How often it is written while a transport plays.
const EVERY: Duration = Duration::from_secs(1);
/// An engine that comes this long after the last plays on. After longer
/// nobody plays along any more, and the transport stands where it was.
const PLAYS_ON: Duration = Duration::from_secs(15);
/// An engine that ends this soon after it played on may have ended because
/// of what plays there: the next one stands.
const TRIED: Duration = Duration::from_secs(5);

/// The file beside the patch at `patch`.
fn file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".left");
    PathBuf::from(name)
}

/// Milliseconds on the clock on the wall, which the next engine has too.
fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.unwrap_or_default().as_millis() as u64
}

/// What this engine keeps there.
#[derive(Default)]
pub struct LeftOff {
    /// When this engine played on, on the clock on the wall; 0 when it did not.
    went_on: u64,
    last: Option<Instant>,
    there: bool,
}

impl LeftOff {
    /// Write where the transports are, when one `moved` or a second went by
    /// while one plays.
    pub fn keep(
        &mut self,
        patch: &Path,
        transports: &Transports,
        journal: &mut Journal,
        moved: bool,
    ) {
        if !moved && self.last.is_none_or(|last| last.elapsed() < EVERY) {
            return;
        }
        let left: Vec<(&String, Left)> = (transports.nodes())
            .filter_map(|(node, transport)| Some((node, transport.left()?)))
            .collect();
        let plays = left.iter().any(|(_, left)| left.playing);
        self.last = plays.then(Instant::now);
        if !left.is_empty() {
            self.there = true;
            journal.put(file(patch), text(now(), self.went_on, &left));
        } else {
            self.ended(patch, journal);
        }
    }

    /// Nothing is to be gone on with.
    pub fn ended(&mut self, patch: &Path, journal: &mut Journal) {
        if std::mem::take(&mut self.there) {
            journal.remove(file(patch));
        }
    }
}

fn text(at: u64, went_on: u64, left: &[(&String, Left)]) -> String {
    let mut text = format!("{at} {went_on}\n");
    for (node, left) in left {
        let word = if left.playing { "playing" } else { "stood" };
        text += &format!("{node} {word} {} {}\n", left.beat, left.origin);
    }
    text
}

/// What a file says: when it was written, when that engine had played on
/// (or 0), and where each transport was.
type Said<'a> = (u64, u64, Vec<(&'a str, Left)>);

fn read(text: &str) -> Option<Said<'_>> {
    let mut lines = text.lines();
    let (at, went_on) = lines.next()?.split_once(' ')?;
    let left = lines.map(|line| {
        let mut words = line.split(' ');
        let node = words.next()?;
        let playing = words.next()? == "playing";
        let mut beat = || {
            let beat = words.next()?.parse::<f64>().ok()?;
            (0.0..=oj_transport::tempo::MAX_BEAT)
                .contains(&beat)
                .then_some(beat)
        };
        let (beat, origin) = (beat()?, beat()?);
        let left = Left {
            playing,
            beat,
            origin,
        };
        Some((node, left))
    });
    Some((
        at.parse().ok()?,
        went_on.parse().ok()?,
        left.collect::<Option<_>>()?,
    ))
}

/// A patch that is made ready to come after another starts at its beginning,
/// wherever an engine that crashed left it.
pub fn forget(patch: &Path) {
    let _ = std::fs::remove_file(file(patch));
}

/// Have the transports go on as an engine that ended without a word left
/// them. Asked just before the first block is made.
pub fn go_on(patch: &Path, transports: &mut Transports) -> LeftOff {
    let mut kept = LeftOff::default();
    let Ok(text) = std::fs::read_to_string(file(patch)) else {
        return kept;
    };
    kept.there = true;
    let Some((at, went_on, left)) = read(&text) else {
        return kept;
    };
    let gone = Duration::from_millis(now().saturating_sub(at));
    let tried = went_on > 0 && at.saturating_sub(went_on) < TRIED.as_millis() as u64;
    let after = (gone < PLAYS_ON && !tried).then_some(gone.as_secs_f64());
    for (node, left) in left {
        // A node that is gone from the patch has nowhere to go on.
        let asked = transports.ask(node, Command::Resume(left, after));
        if asked.is_ok() && left.playing && after.is_some() {
            kept.went_on = now();
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_written_is_read_and_anything_else_is_not() {
        let node = "band/clock".to_string();
        let left = Left {
            playing: true,
            beat: 12.345678901,
            origin: 4.0,
        };
        let said = text(1_000, 7, &[(&node, left)]);
        assert_eq!(read(&said), Some((1_000, 7, vec![("band/clock", left)])));
        assert_eq!(read("1000 7\n"), Some((1_000, 7, vec![])));
        for bad in ["", "x 7\n", "1 7\nt playing NaN 0\n", "1 7\nt playing 1\n"] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }
}
