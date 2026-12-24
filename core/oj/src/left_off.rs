//! Where the song was, on the disk while it plays.
//!
//! An engine that crashes in a set is started again at once, and the song
//! goes on where it would be by then, in time with whoever played on, and
//! its loops with it. So where each transport is, and each node that says so
//! (a `resume` input and output, see `docs/kinds.md`), stands in a small file
//! beside the patch (`<patch>.left`), written once a second while something
//! plays and whenever a transport is moved, by the thread of the takes'
//! journal. An engine that ends as it is asked to removes it: a patch opened
//! then stands at its start.

use crate::play::Player;
use oj_core::{Event, Kinds, Slot};
use oj_timeline::journal::Journal;
use oj_transport::{Command, Left};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How often it is written while something plays.
const EVERY: Duration = Duration::from_secs(1);
/// How often it is looked at what plays, so that a node that was stopped is
/// not gone on with.
const LOOK: Duration = Duration::from_millis(50);
/// An engine that comes this long after the last plays on. After longer
/// nobody plays along any more, and all stands where it was.
const PLAYS_ON: Duration = Duration::from_secs(15);
/// An engine that ends this soon after it played on may have ended because
/// of what plays there: the next one stands.
const TRIED: Duration = Duration::from_secs(5);

/// The longest a node can say it is along, in seconds: a day.
const MOST_ALONG: f32 = 86_400.0;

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

/// Where one node was.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Was {
    Transport(Left),
    /// So many seconds along what it plays.
    Along(f32),
}

/// The nodes that say where they are and can be told where to go on: each
/// with its `resume` input and what its `resume` output says.
fn along(player: &Player, kinds: &Kinds) -> Vec<(String, usize, f32)> {
    let engine = player.engine();
    let program = engine.program();
    let found = program.steps.iter().filter_map(|step| {
        let kind = kinds.get(&program.kinds[step.kind as usize])?;
        let input = kind.ins.iter().position(|p| p.name == "resume")?;
        let output = kind.outs.iter().position(|p| p.name == "resume")?;
        match step.outs.get(output)? {
            slot @ Slot::Value(_) => Some((
                program.nodes[step.node as usize].clone(),
                input,
                engine.value(*slot)?,
            )),
            _ => None,
        }
    });
    found.collect()
}

/// What this engine keeps there.
#[derive(Default)]
pub struct LeftOff {
    /// When this engine played on, on the clock on the wall; 0 when it did not.
    went_on: u64,
    looked: Option<Instant>,
    last: Option<Instant>,
    there: bool,
    /// The nodes that played something when it was written last.
    played: Vec<String>,
}

impl LeftOff {
    /// Write where everything is, when a transport `moved`, a node began or
    /// ended to play or a second went by.
    pub fn keep(
        &mut self,
        patch: &Path,
        player: &Player,
        kinds: &Kinds,
        journal: &mut Journal,
        moved: bool,
    ) {
        let within = |last: Option<Instant>, time| last.is_some_and(|l| l.elapsed() < time);
        if !moved && within(self.looked, LOOK) {
            return;
        }
        self.looked = Some(Instant::now());
        let mut along = along(player, kinds);
        along.retain(|(_, _, seconds)| (0.0..=MOST_ALONG).contains(seconds));
        let played = along.iter().map(|(node, _, _)| node);
        let moved = moved || !played.clone().eq(&self.played);
        if !moved && within(self.last, EVERY) {
            return;
        }
        self.played = played.cloned().collect();
        self.last = self.looked;
        let mut left: Vec<(String, Was)> = (player.sandbox.transports.nodes())
            .filter_map(|(node, transport)| Some((node.clone(), Was::Transport(transport.left()?))))
            .collect();
        left.extend((along.into_iter()).map(|(node, _, seconds)| (node, Was::Along(seconds))));
        if left.is_empty() {
            return self.ended(patch, journal);
        }
        let plays = |was: &Was| !matches!(was, Was::Transport(left) if !left.playing);
        // What stands is written once.
        if moved || !self.there || left.iter().any(|(_, was)| plays(was)) {
            self.there = true;
            journal.put(file(patch), text(now(), self.went_on, &left));
        }
    }

    /// The patch was made ready beside another and plays from here on, from
    /// its beginning: what an engine that crashed left of it is void now, and
    /// not before, for it may be called off.
    pub fn begins(&mut self) {
        self.there = true;
    }

    /// Nothing is to be gone on with.
    pub fn ended(&mut self, patch: &Path, journal: &mut Journal) {
        if std::mem::take(&mut self.there) {
            journal.remove(file(patch));
        }
    }
}

fn text(at: u64, went_on: u64, left: &[(String, Was)]) -> String {
    let mut text = format!("{at} {went_on}\n");
    for (node, was) in left {
        text += &match was {
            Was::Transport(left) => {
                let word = if left.playing { "playing" } else { "stood" };
                format!("{node} {word} {} {}\n", left.beat, left.origin)
            }
            Was::Along(seconds) => format!("{node} along {seconds}\n"),
        };
    }
    text
}

/// What a file says: when it was written, when that engine had played on
/// (or 0), and where each node was.
type Said<'a> = (u64, u64, Vec<(&'a str, Was)>);

fn read(text: &str) -> Option<Said<'_>> {
    let mut lines = text.lines();
    let (at, went_on) = lines.next()?.split_once(' ')?;
    let left = lines.map(|line| {
        let mut words = line.split(' ');
        let node = words.next()?;
        let word = words.next()?;
        if word == "along" {
            let seconds = words.next()?.parse::<f32>().ok()?;
            return (0.0..=MOST_ALONG)
                .contains(&seconds)
                .then_some((node, Was::Along(seconds)));
        }
        let mut beat = || {
            let beat = words.next()?.parse::<f64>().ok()?;
            (0.0..=oj_transport::tempo::MAX_BEAT)
                .contains(&beat)
                .then_some(beat)
        };
        let (beat, origin) = (beat()?, beat()?);
        let left = Left {
            playing: word == "playing",
            beat,
            origin,
        };
        Some((node, Was::Transport(left)))
    });
    Some((
        at.parse().ok()?,
        went_on.parse().ok()?,
        left.collect::<Option<_>>()?,
    ))
}

/// Have everything go on as an engine that ended without a word left it.
/// Asked just before the first block is made.
pub fn go_on(patch: &Path, player: &mut Player, kinds: &Kinds) -> LeftOff {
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
    let resumes = along(player, kinds);
    for (node, was) in left {
        // A node that is gone from the patch has nowhere to go on.
        let went_on = match (was, after) {
            (Was::Transport(left), after) => {
                let transports = &mut player.sandbox.transports;
                let asked = transports.ask(node, Command::Resume(left, after));
                asked.is_ok() && left.playing && after.is_some()
            }
            (Was::Along(seconds), Some(after)) => {
                let after = after as f32;
                let trigger = Event {
                    frame: 0,
                    data: [(seconds + after).to_bits(), after.to_bits(), 0],
                };
                let found = resumes.iter().find(|(id, _, _)| id == node);
                found.is_some_and(|(_, input, _)| player.give_event(node, *input, trigger))
            }
            (Was::Along(_), None) => false,
        };
        if went_on {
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
        let (clock, looper) = (Was::Transport(left), Was::Along(3.25));
        let said = text(1_000, 7, &[(node, clock), ("loop".to_string(), looper)]);
        let both = vec![("band/clock", clock), ("loop", looper)];
        assert_eq!(read(&said), Some((1_000, 7, both)));
        assert_eq!(read("1000 7\n"), Some((1_000, 7, vec![])));
        for bad in [
            "",
            "x 7\n",
            "1 7\nt playing NaN 0\n",
            "1 7\nt playing 1\n",
            "1 7\nt along -1\n",
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }
}
