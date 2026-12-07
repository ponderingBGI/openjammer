//! Takes: what a recording track put down, made into the song.
//!
//! The conductor puts down [`Mark`]s while it records; a host reads them
//! between blocks and hands them to [`Takes`], which pairs the keys into
//! notes and, when a pass ends, gives it as a [`Pass`]: a `midi` source of
//! its notes and a clip of it on the track, as song ops. A pass with no
//! note is let go. A pass recorded over clips of its track goes on the
//! layer above the highest of them, so it is the one heard there.
//!
//! Every mark is also a line of the take's journal (see [`crate::journal`]),
//! written beside the song as it comes, so that a take still recording when
//! the engine is killed is not lost: [`recover`] reads the journal back and
//! ends each pass that had not ended where its last mark was. A pass is
//! named once, when it begins, and that name is the id of its nodes in the
//! song, so a pass the song holds already is not made twice.

use crate::conduct::Mark;
use oj_core::{Const, Op, Patch};
use std::collections::BTreeMap;

/// A pass that ended: what one track recorded from one beat to another.
#[derive(Debug, Clone, PartialEq)]
pub struct Pass {
    /// The track's id.
    pub track: String,
    /// The name of the pass: the id of its source in the song, and with
    /// `.clip` that of its clip.
    pub id: String,
    /// Where it begins and ends, in beats.
    pub from: f64,
    /// Where it ends.
    pub to: f64,
    /// Its notes: start and end in beats, key, velocity from 0 to 1.
    pub notes: Vec<(f64, f64, u8, f32)>,
}

/// A pass being recorded.
#[derive(Debug, Clone)]
struct Open {
    id: String,
    from: f64,
    /// The keys that are down, with where and how hard each went down.
    down: BTreeMap<u8, (f64, f32)>,
    notes: Vec<(f64, f64, u8, f32)>,
    /// The furthest beat a mark was put down at.
    last: f64,
}

/// The passes being recorded, by track.
#[derive(Debug, Clone, Default)]
pub struct Takes {
    /// Names passes: `<prefix>-<n>`.
    prefix: String,
    count: u32,
    open: BTreeMap<String, Open>,
}

impl Takes {
    /// Takes whose passes are named from `prefix` on: one that no song
    /// has yet, such as one made of the time.
    pub fn new(prefix: &str) -> Takes {
        Takes {
            prefix: prefix.to_string(),
            count: 0,
            open: BTreeMap::new(),
        }
    }

    /// Whether a pass is being recorded.
    pub fn busy(&self) -> bool {
        !self.open.is_empty()
    }

    /// Take a mark of `track`: the line of the journal it makes, and the
    /// pass it ended, if it ended one.
    pub fn take(&mut self, track: &str, mark: Mark) -> (String, Option<Pass>) {
        match mark {
            Mark::Begin { beat } => {
                self.count += 1;
                let id = format!("{}-{}", self.prefix, self.count);
                let line = format!("begin {track} {id} {beat}");
                // A pass that had not ended ends where the new one begins.
                let ended = self.end(track, beat);
                self.begin(track, &id, beat);
                (line, ended)
            }
            Mark::On {
                beat,
                key,
                velocity,
            } => {
                self.on(track, beat, key, velocity);
                (format!("on {track} {beat} {key} {velocity}"), None)
            }
            Mark::Off { beat, key } => {
                self.off(track, beat, key);
                (format!("off {track} {beat} {key}"), None)
            }
            Mark::End { beat } => (format!("end {track} {beat}"), self.end(track, beat)),
        }
    }

    fn begin(&mut self, track: &str, id: &str, beat: f64) {
        let open = Open {
            id: id.to_string(),
            from: beat,
            down: BTreeMap::new(),
            notes: Vec::new(),
            last: beat,
        };
        self.open.insert(track.to_string(), open);
    }

    fn on(&mut self, track: &str, beat: f64, key: u8, velocity: f32) {
        let Some(open) = self.open.get_mut(track) else {
            return;
        };
        open.last = open.last.max(beat);
        // A key that goes down again while down ends the note it was in.
        if let Some((on, v)) = open.down.remove(&key) {
            open.notes.push((on, beat, key, v));
        }
        open.down.insert(key, (beat, velocity));
    }

    fn off(&mut self, track: &str, beat: f64, key: u8) {
        let Some(open) = self.open.get_mut(track) else {
            return;
        };
        open.last = open.last.max(beat);
        // A key that went down before the pass began has no note in it.
        if let Some((on, v)) = open.down.remove(&key) {
            open.notes.push((on, beat, key, v));
        }
    }

    /// End the pass of `track` at `beat`: the keys still down end there.
    fn end(&mut self, track: &str, beat: f64) -> Option<Pass> {
        let mut open = self.open.remove(track)?;
        let to = beat.max(open.from);
        for (key, (on, v)) in std::mem::take(&mut open.down) {
            open.notes.push((on, to, key, v));
        }
        open.notes.retain(|n| n.0 < to);
        for note in &mut open.notes {
            note.1 = note.1.min(to);
        }
        open.notes
            .sort_by(|a, b| a.0.total_cmp(&b.0).then(a.2.cmp(&b.2)));
        Some(Pass {
            track: track.to_string(),
            id: open.id,
            from: open.from,
            to,
            notes: open.notes,
        })
    }

    /// End every pass where its last mark was: what is left of a journal
    /// whose engine was killed.
    pub fn end_all(&mut self) -> Vec<Pass> {
        let open: Vec<(String, f64)> = (self.open.iter())
            .map(|(track, open)| (track.clone(), open.last))
            .collect();
        open.into_iter()
            .filter_map(|(track, last)| self.end(&track, last))
            .collect()
    }

    /// The line of the journal that says how far the pass of `track` has
    /// got, at `beat`: should the engine be killed, the pass ends there.
    pub fn reached(&mut self, track: &str, beat: f64) -> Option<String> {
        let open = self.open.get_mut(track)?;
        open.last = open.last.max(beat);
        Some(format!("at {track} {beat}"))
    }

    /// Read back one line of a journal, as [`Takes::take`] made it. A line
    /// that cannot be read is left out.
    pub fn replay(&mut self, line: &str) -> Option<Pass> {
        let words: Vec<&str> = line.split_whitespace().collect();
        let n = |w: &str| w.parse::<f64>().ok().filter(|v| v.is_finite());
        match words.as_slice() {
            ["begin", track, id, beat] => {
                let beat = n(beat)?;
                let ended = self.end(track, beat);
                self.begin(track, id, beat);
                ended
            }
            ["on", track, beat, key, velocity] => {
                self.on(track, n(beat)?, key.parse().ok()?, n(velocity)? as f32);
                None
            }
            ["off", track, beat, key] => {
                self.off(track, n(beat)?, key.parse().ok()?);
                None
            }
            ["end", track, beat] => self.end(track, n(beat)?),
            ["at", track, beat] => {
                self.reached(track, n(beat)?);
                None
            }
            _ => None,
        }
    }
}

/// Read a journal back: the passes it holds, each ended where it ended or,
/// when the engine was killed while it was recorded, where its last mark
/// was.
pub fn recover(journal: &str) -> Vec<Pass> {
    let mut takes = Takes::default();
    let mut passes: Vec<Pass> = journal.lines().filter_map(|l| takes.replay(l)).collect();
    passes.extend(takes.end_all());
    passes
}

fn number(patch: &Patch, node: &str, port: &str, default: f64) -> f64 {
    let found = patch.nodes.iter().find(|n| n.id == node);
    let set = found.and_then(|n| n.sets.iter().rev().find(|(name, _)| name == port));
    set.and_then(|(_, v)| v.number())
        .map_or(default, |v| v as f64)
}

fn text_of<'a>(patch: &'a Patch, node: &str, port: &str) -> &'a str {
    let found = patch.nodes.iter().find(|n| n.id == node);
    let set = found.and_then(|n| n.sets.iter().rev().find(|(name, _)| name == port));
    match set {
        Some((_, Const::Text(text))) => text,
        _ => "",
    }
}

impl Pass {
    /// The ops that put this pass in `song`: a `midi` source named by its
    /// id, its notes, and a clip of it on its track from where it began to
    /// where it ended, called `name`. On the layer above the highest clip
    /// of the track it lies over, or on none when it lies over nothing.
    /// Nothing when it has no note, no length, or is in the song already.
    pub fn ops(&self, song: &Patch, name: &str) -> Vec<Op> {
        if self.notes.is_empty() || song.nodes.iter().any(|n| n.id == self.id) {
            return Vec::new();
        }
        let ppq = song
            .nodes
            .iter()
            .find(|n| n.kind == "song")
            .map_or(crate::song::PPQ, |n| {
                number(song, &n.id, "ppq", crate::song::PPQ)
            })
            .max(1.0);
        let tick = |beat: f64| (beat * ppq).round().clamp(0.0, crate::song::MAX_TICK);
        let at = tick(self.from);
        let len = tick(self.to) - at;
        if len <= 0.0 {
            return Vec::new();
        }
        let num = |v: f64| Const::Number(v as f32);
        let txt = |v: &str| Const::Text(v.to_string());
        let node = |id: String, kind: &str, sets: Vec<(&str, Const)>| Op::Node {
            id,
            kind: kind.to_string(),
            sets: sets.into_iter().map(|(p, v)| (p.to_string(), v)).collect(),
        };
        let mut ops = vec![node(
            self.id.clone(),
            "midi",
            vec![("name", txt(name)), ("len", num(len))],
        )];
        for (i, (on, off, key, velocity)) in self.notes.iter().enumerate() {
            let start = tick(*on);
            let length = (tick(*off) - start).max(1.0);
            let vel = (velocity * 127.0).round().clamp(1.0, 127.0);
            ops.push(node(
                format!("{}.n{i}", self.id),
                "note",
                vec![
                    ("of", txt(&self.id)),
                    ("at", num((start - at).max(0.0))),
                    ("len", num(length)),
                    ("key", num(*key as f64)),
                    ("vel", num(vel as f64)),
                ],
            ));
        }
        // The highest layer of the track's clips this one lies over.
        let under = song
            .nodes
            .iter()
            .filter(|n| n.kind == "clip" && text_of(song, &n.id, "track") == self.track)
            .filter(|n| {
                let from = number(song, &n.id, "at", 0.0);
                let to = from + number(song, &n.id, "len", 3840.0);
                from < at + len && at < to
            })
            .map(|n| number(song, &n.id, "layer", 0.0))
            .fold(None, |most: Option<f64>, l| {
                Some(most.map_or(l, |m| m.max(l)))
            });
        let mut clip = vec![
            ("track", txt(&self.track)),
            ("source", txt(&self.id)),
            ("at", num(at)),
            ("len", num(len)),
            ("name", txt(name)),
        ];
        if let Some(layer) = under {
            clip.push(("layer", num(layer + 1.0)));
        }
        ops.push(node(format!("{}.clip", self.id), "clip", clip));
        ops
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pass_of(marks: &[Mark]) -> (Vec<String>, Vec<Pass>) {
        let mut takes = Takes::new("t1");
        let mut lines = Vec::new();
        let mut passes = Vec::new();
        for mark in marks {
            let (line, pass) = takes.take("bass", *mark);
            lines.push(line);
            passes.extend(pass);
        }
        (lines, passes)
    }

    #[test]
    fn marks_pair_into_notes_and_a_pass_ends_its_keys() {
        let (lines, passes) = pass_of(&[
            Mark::Begin { beat: 4.0 },
            Mark::Off { beat: 4.1, key: 50 },
            Mark::On {
                beat: 4.5,
                key: 60,
                velocity: 1.0,
            },
            Mark::On {
                beat: 5.0,
                key: 62,
                velocity: 0.5,
            },
            Mark::Off { beat: 5.5, key: 60 },
            // Down again while down: the first ends here.
            Mark::On {
                beat: 6.0,
                key: 62,
                velocity: 0.25,
            },
            Mark::End { beat: 8.0 },
        ]);
        assert_eq!(passes.len(), 1);
        let p = &passes[0];
        assert_eq!((p.id.as_str(), p.from, p.to), ("t1-1", 4.0, 8.0));
        assert_eq!(
            p.notes,
            [
                (4.5, 5.5, 60, 1.0),
                (5.0, 6.0, 62, 0.5),
                (6.0, 8.0, 62, 0.25)
            ]
        );
        // The journal says the same, and reads back to the same pass.
        assert_eq!(recover(&lines.join("\n")), passes);
    }

    #[test]
    fn a_journal_cut_short_ends_its_pass_at_its_last_mark() {
        let (lines, _) = pass_of(&[
            Mark::Begin { beat: 0.0 },
            Mark::On {
                beat: 1.0,
                key: 60,
                velocity: 1.0,
            },
            Mark::Off { beat: 2.0, key: 60 },
            Mark::On {
                beat: 3.0,
                key: 64,
                velocity: 1.0,
            },
            Mark::End { beat: 4.0 },
            Mark::Begin { beat: 0.0 },
            Mark::On {
                beat: 0.5,
                key: 67,
                velocity: 1.0,
            },
            Mark::Off {
                beat: 1.25,
                key: 67,
            },
            Mark::On {
                beat: 1.5,
                key: 69,
                velocity: 1.0,
            },
        ]);
        // Killed half way through a line, too.
        let text = format!("{}\noff bass 1.7", lines.join("\n"));
        let passes = recover(&text[..text.len() - 2]);
        assert_eq!(passes.len(), 2);
        assert_eq!((passes[0].from, passes[0].to), (0.0, 4.0));
        assert_eq!(passes[1].id, "t1-2");
        assert_eq!((passes[1].from, passes[1].to), (0.0, 1.5));
        // The key still down when it was cut has no length in it.
        assert_eq!(passes[1].notes, [(0.5, 1.25, 67, 1.0)]);
        // With a line that says how far it got, the pass and the key held
        // run to there.
        let text = format!("{}\nat bass 1.875", lines.join("\n"));
        let passes = recover(&text);
        assert_eq!(passes[1].to, 1.875);
        assert_eq!(passes[1].notes[1], (1.5, 1.875, 69, 1.0));
    }

    #[test]
    fn a_pass_goes_on_the_layer_above_what_it_covers() {
        let song = Patch::parse(
            "node song song ppq=960
node bass track
node m midi
node c0 clip track=\"bass\" source=\"m\" at=0 len=3840
node c1 clip track=\"bass\" source=\"m\" at=3840 len=3840 layer=3
node c2 clip track=\"keys\" source=\"m\" at=0 len=3840 layer=9",
        )
        .unwrap();
        let pass = Pass {
            track: "bass".into(),
            id: "t1-1".into(),
            from: 2.0,
            to: 5.0,
            notes: vec![(2.25, 3.0, 60, 0.5)],
        };
        let ops: Vec<String> = pass
            .ops(&song, "Take 1")
            .iter()
            .map(|o| o.to_string())
            .collect();
        assert_eq!(ops[0], "node t1-1 midi name=\"Take 1\" len=2880");
        assert_eq!(
            ops[1],
            "node t1-1.n0 note of=\"t1-1\" at=240 len=720 key=60 vel=64"
        );
        assert_eq!(
            ops[2],
            "node t1-1.clip clip track=\"bass\" source=\"t1-1\" at=1920 len=2880 name=\"Take 1\" layer=4"
        );
        // Over nothing it has no layer; in the song already, or empty, it is
        // not made.
        let alone = Pass {
            from: 20.0,
            to: 21.0,
            ..pass.clone()
        };
        let ops = alone.ops(&song, "Take 2");
        assert!(!ops[2].to_string().contains("layer"), "{}", ops[2]);
        let mut there = song.clone();
        for op in pass.ops(&song, "Take 1") {
            there.apply(&op).unwrap();
        }
        assert!(pass.ops(&there, "Take 1").is_empty());
        let empty = Pass {
            notes: Vec::new(),
            ..pass
        };
        assert!(empty.ops(&song, "Take 3").is_empty());
    }
}
