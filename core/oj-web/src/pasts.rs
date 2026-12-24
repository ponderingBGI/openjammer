//! What the speakers of a page played last ([`oj_core::past`]), as on the
//! `oj` host (`core/oj/src/pasts.rs`). A stretch that is kept is handed to
//! the page as a recorder's take is (`pieces.rs`): one piece after each
//! block, so that no block copies a long sound.

use super::pieces::{Sound, Then};
use super::{Half, Stage};
use oj_core::past::{Cut, Past, Which, PIECE, SIDES};
use oj_core::{Io, Program, Step};
use std::collections::{BTreeMap, VecDeque};

/// The most stretches that are copied out one after another.
const MOST: usize = 16;

/// A stretch on its way to the page.
struct Keep {
    node: String,
    /// What its file is called.
    name: String,
    sound: Sound,
    cut: Cut,
    /// How many of its frames were handed over.
    at: usize,
}

#[derive(Default)]
pub(super) struct Pasts {
    nodes: BTreeMap<String, Past>,
    keeps: VecDeque<Keep>,
    /// A piece on its way out, in memory used again.
    piece: Vec<f32>,
    /// What this engine plays is not heard: it renders a file.
    unheard: bool,
}

impl Pasts {
    /// Let go of all of it: another patch plays from now on.
    pub fn clear(&mut self) {
        self.nodes.clear();
        self.keeps.clear();
    }

    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(past) = self.nodes.remove(from) {
            self.nodes.insert(to.to_string(), past);
        }
    }

    /// One of the speakers, for the room its pieces take: one is handed
    /// over at a time.
    pub fn one(&self) -> Option<&str> {
        let longest = self.nodes.keys().max_by_key(|node| node.len());
        longest.map(String::as_str)
    }
}

impl Stage {
    /// What this engine plays is heard by nobody: no speaker holds it.
    pub(crate) fn unheard(&mut self) {
        self.pasts.unheard = true;
    }

    /// The speakers of the program that runs from now on. One that stays
    /// keeps what it played.
    pub(super) fn prepare_pasts(&mut self, program: &Program) {
        let quiet = self.pasts.unheard || self.half == Half::Pictures;
        let nodes: Vec<&str> = (program.steps.iter())
            .filter(|step| !quiet && program.kinds[step.kind as usize] == "audio.out")
            .map(|step| program.nodes[step.node as usize].as_str())
            .collect();
        let (pasts, pieces) = (&mut self.pasts, &mut self.pieces);
        pasts.nodes.retain(|node, _| nodes.contains(&node.as_str()));
        pasts.keeps.retain(|keep| {
            let stays = nodes.contains(&keep.node.as_str());
            if !stays {
                pieces.hand(&keep.node, keep.sound, &[], Then::Gone, "");
            }
            stays
        });
        for node in nodes {
            if !pasts.nodes.contains_key(node) {
                let past = Past::new(self.sample_rate);
                pasts.nodes.insert(node.to_string(), past);
                pasts.piece.reserve(PIECE * SIDES);
                pasts.keeps.reserve(MOST);
            }
        }
    }

    /// A speaker plays a block: its sound before its volume and its mute.
    pub(super) fn remember(&mut self, step: &Step, io: &Io<'_>) {
        let node = self.names[step.node as usize].as_str();
        let (Some(past), Some(input)) = (self.pasts.nodes.get_mut(node), step.ins.first()) else {
            return;
        };
        let last = (input.channels.max(1) as usize - 1).min(1);
        past.hear(io.channel(input, 0), io.channel(input, last));
    }

    /// After a block of `frames`, whose sound came `late` frames after its
    /// beats: where bars began in it, and the next piece of what is kept.
    pub(super) fn remembered(&mut self, frames: usize, late: u32) {
        let (bars, long) = self.transports.bars();
        let pasts = &mut self.pasts;
        for past in pasts.nodes.values_mut() {
            for bar in bars {
                past.bar(frames, *bar as usize + late as usize, long);
            }
        }
        let Some(keep) = pasts.keeps.front_mut() else {
            return;
        };
        pasts.piece.clear();
        let past = pasts.nodes.get(&keep.node);
        let n = past.and_then(|past| past.piece(&keep.cut, keep.at, &mut pasts.piece));
        keep.at += n.unwrap_or(0);
        let then = match n {
            None => Then::Gone,
            Some(_) if keep.at < keep.cut.frames() => Then::More,
            Some(_) => Then::End,
        };
        (self.pieces).hand(&keep.node, keep.sound, &pasts.piece, then, &keep.name);
        if !matches!(then, Then::More) {
            pasts.keeps.pop_front();
        }
    }

    fn past_of(&self, node: &str) -> Result<&Past, String> {
        let none = || format!("{node} is not an audio.out node that plays");
        self.pasts.nodes.get(node).ok_or_else(none)
    }

    /// What a speaker played last, for one who was told all up to `since`.
    pub fn past(&self, node: &str, since: u64) -> Result<String, String> {
        Ok(format!("past {node} {}", self.past_of(node)?.say(since)))
    }

    /// Keep a stretch of what a speaker played: the number its sound is
    /// handed over under.
    pub fn keep_past(&mut self, node: &str, which: Which) -> Result<u32, String> {
        let past = self.past_of(node)?;
        let (cut, rate) = (past.cut(which)?, past.rate());
        if self.pasts.keeps.len() >= MOST {
            return Err(format!("{MOST} are being kept already"));
        }
        let sound = Sound {
            number: self.pieces.number(),
            channels: SIDES,
            rate,
        };
        self.pasts.keeps.push_back(Keep {
            node: node.to_string(),
            name: which.name(node),
            sound,
            cut,
            at: 0,
        });
        Ok(sound.number)
    }
}

#[cfg(test)]
mod tests {
    use crate::Session;

    /// What is kept while the sound goes on, over an edit elsewhere, is what
    /// the page heard, piece by piece.
    #[test]
    fn what_a_speaker_played_is_handed_over_while_it_plays_on() {
        let mut s = Session::new();
        for kind in [
            "kind audio.out\nin audio stream formats=1,2\nin volume value default=1\nin mute value default=0",
            "kind audio.in\nin channel value default=1\nin mute value default=0\nout audio stream\nout stereo stream formats=2",
            "kind ctl.one\nout value value",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        let patch =
            "load\nnode mic audio.in\nnode out audio.out mute=1\nwire mic.audio -> out.audio";
        assert!(s.say(patch, 0).ends_with("ok"));
        assert!(s.say("run 48000", 0).ends_with("ok"));
        let mut kept: Vec<f32> = Vec::new();
        let mut heads: Vec<String> = Vec::new();
        let mut at = 0u32;
        let mut run =
            |s: &mut Session, blocks: usize, kept: &mut Vec<f32>, heads: &mut Vec<String>| {
                for _ in 0..blocks {
                    for sample in s.stage().input(1) {
                        *sample = (at % 4096) as f32 / 4096.0 - 0.5;
                        at += 1;
                    }
                    s.run(128);
                    while s.stage().todo().is_some() {}
                    loop {
                        let piece = s.stage().made();
                        let Some(end) = piece.iter().position(|b| *b == b'\n') else {
                            break;
                        };
                        heads.push(String::from_utf8_lossy(&piece[..end]).into_owned());
                        let samples = piece[end + 1..].as_chunks::<4>().0;
                        kept.extend(samples.iter().map(|b| f32::from_le_bytes(*b)));
                    }
                }
            };
        run(&mut s, 400, &mut kept, &mut heads);
        let said = s.say("past out", 0);
        assert!(
            said.starts_with("past out rate=48000 from=0 to=51200 phrase="),
            "{said}"
        );
        let said = s.say("past out keep 10000 40000", 0);
        assert!(said.starts_with("keeping 1"), "{said}");
        // An edit elsewhere while it is on its way.
        run(&mut s, 2, &mut kept, &mut heads);
        assert!(s.say("node x ctl.one", 0).ends_with("ok"));
        run(&mut s, 10, &mut kept, &mut heads);
        assert_eq!(heads.len(), 4, "{heads:?}");
        assert_eq!(heads[0], "out 1 2 48000 more out-part");
        assert_eq!(heads[3], "out 1 2 48000 end out-part");
        assert_eq!(kept.len(), 60_000);
        for i in 200..29_800 {
            let played = ((10_000 + i as u32) % 4096) as f32 / 4096.0 - 0.5;
            assert_eq!(kept[i * 2..i * 2 + 2], [played, played], "{i}");
        }
        // One whose speaker goes is let go.
        assert!(s.say("past out keep 0 50000", 0).starts_with("keeping 2"));
        run(&mut s, 1, &mut kept, &mut heads);
        assert!(s.say("del out", 0).ends_with("ok"));
        run(&mut s, 1, &mut kept, &mut heads);
        assert_eq!(heads.last().unwrap(), "out 2 2 48000 gone");
        assert!(s.say("past out", 0).ends_with("refused"));
    }
}
