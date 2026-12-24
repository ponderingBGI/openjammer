//! What the speakers of a page played last ([`oj_core::past`]), as on the
//! `oj` host (`core/oj/src/pasts.rs`). A stretch that is kept is handed to
//! the page as a recorder's take is (`pieces.rs`): one piece after each
//! block, so that no block copies a long sound.

use super::pieces::{Sound, Then};
use super::{Half, Stage};
use oj_core::past::{Cut, Past, Which, PIECE, SIDES, SPEAKERS};
use oj_core::{Io, Program, Step};
use std::collections::{BTreeMap, VecDeque};
use std::rc::Rc;

/// The most stretches that are copied out one after another.
const MOST: usize = 16;

/// A stretch on its way to the page.
struct Keep {
    node: Rc<str>,
    which: Which,
    /// It was asked for at the speaker's `keep`, and not by a request.
    by_hand: bool,
    sound: Sound,
    cut: Cut,
    /// The frame of the engine it ended at, as `time` counts them.
    until: u64,
    /// How many of its frames were handed over.
    at: usize,
}

impl Keep {
    fn new(
        node: &Rc<str>,
        (which, cut): (Which, Cut),
        (rate, until): (u32, u64),
        number: u32,
        by_hand: bool,
    ) -> Keep {
        let sound = Sound {
            number,
            channels: SIDES,
            rate,
        };
        Keep {
            node: node.clone(),
            which,
            by_hand,
            sound,
            cut,
            until,
            at: 0,
        }
    }
}

#[derive(Default)]
pub(super) struct Pasts {
    /// Nothing for a speaker past the first [`SPEAKERS`], or one the browser
    /// gave no memory for.
    nodes: BTreeMap<Rc<str>, Option<Past>>,
    keeps: VecDeque<Keep>,
    /// A piece on its way out, in memory used again.
    piece: Vec<f32>,
    /// What this engine plays is not heard: it renders a file.
    pub(super) unheard: bool,
}

impl Pasts {
    /// Let go of all of it: another patch plays from now on.
    pub fn clear(&mut self) {
        self.nodes.clear();
        self.keeps.clear();
    }

    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(past) = self.nodes.remove(from) {
            self.nodes.insert(to.into(), past);
        }
    }

    /// One of the speakers, for the room its pieces take: one is handed
    /// over at a time.
    pub fn one(&self) -> Option<&str> {
        let longest = self.nodes.keys().max_by_key(|node| node.len());
        longest.map(|node| &**node)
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
        pasts.nodes.retain(|node, _| nodes.contains(&&**node));
        pasts.keeps.retain(|keep| {
            let stays = nodes.contains(&&*keep.node);
            if !stays {
                pieces.hand(&keep.node, keep.sound, &[], Then::Gone, None);
            }
            stays
        });
        let mut held = pasts.nodes.values().flatten().count();
        for node in nodes {
            if !matches!(pasts.nodes.get(node), Some(Some(_))) {
                let room = held < SPEAKERS;
                let past = room.then(|| Past::new(self.sample_rate)).flatten();
                held += usize::from(past.is_some());
                pasts.nodes.insert(node.into(), past);
                pasts.piece.reserve(PIECE * SIDES);
                pasts.keeps.reserve(MOST);
            }
        }
    }

    /// A speaker plays a block.
    pub(super) fn remember(&mut self, step: &Step, io: &Io<'_>) {
        let node = self.names[step.node as usize].as_str();
        if let Some(Some(past)) = self.pasts.nodes.get_mut(node) {
            past.step(step, io);
        }
    }

    /// After a block of `frames`, whose sound came `late` frames after its
    /// beats: where bars began in it, and the next piece of what is kept.
    pub(super) fn remembered(&mut self, frames: usize, late: u32) {
        let done = self.done();
        let (bars, long) = self.transports.bars();
        let pasts = &mut self.pasts;
        for (node, past) in &mut pasts.nodes {
            let Some(past) = past else { continue };
            for bar in bars {
                past.bar(frames, *bar as usize + late as usize, long);
            }
            // Refused as a request is, when it was not played yet.
            let Some((which, Ok(cut))) = past.asked().map(|which| (which, past.cut(which))) else {
                continue;
            };
            if pasts.keeps.len() < MOST {
                let number = self.pieces.number();
                let at = (past.rate(), done.saturating_sub(past.to() - cut.to));
                pasts
                    .keeps
                    .push_back(Keep::new(node, (which, cut), at, number, true));
            }
        }
        let Some(keep) = pasts.keeps.front_mut() else {
            return;
        };
        pasts.piece.clear();
        let past = pasts.nodes.get(&keep.node).and_then(Option::as_ref);
        let n = past.and_then(|past| past.piece(&keep.cut, keep.at, &mut pasts.piece));
        keep.at += n.unwrap_or(0);
        let then = match n {
            None => Then::Gone,
            Some(_) if keep.at < keep.cut.frames() => Then::More,
            Some(_) => Then::End,
        };
        let (which, until, bars) = (keep.which, keep.until, keep.which.bars());
        let name = match keep.by_hand {
            true => format_args!("{which} {until} {bars}"),
            false => format_args!("{which} {until}"),
        };
        (self.pieces).hand(&keep.node, keep.sound, &pasts.piece, then, Some(name));
        if !matches!(then, Then::More) {
            pasts.keeps.pop_front();
        }
    }

    fn past_of(&self, node: &str) -> Result<&Past, String> {
        match self.pasts.nodes.get(node) {
            Some(Some(past)) => Ok(past),
            Some(None) => Err(format!("there was no memory to hold what {node} plays")),
            None => Err(format!("{node} is not an audio.out node that plays")),
        }
    }

    /// What a speaker played last, for one who was told all up to `since`.
    pub fn past(&self, node: &str, since: u64) -> Result<String, String> {
        Ok(format!("past {node} {}", self.past_of(node)?.say(since)))
    }

    /// Keep a stretch of what a speaker played: the number its sound is
    /// handed over under.
    pub fn keep_past(&mut self, node: &str, which: Which) -> Result<u32, String> {
        let past = self.past_of(node)?;
        let cut = past.cut(which).map_err(|why| why.to_string())?;
        let at = (past.rate(), self.done().saturating_sub(past.to() - cut.to));
        if self.pasts.keeps.len() >= MOST {
            return Err(format!("{MOST} are being kept already"));
        }
        let number = self.pieces.number();
        let keep = Keep::new(&node.into(), (which, cut), at, number, false);
        self.pasts.keeps.push_back(keep);
        Ok(number)
    }
}

#[cfg(test)]
mod tests {
    use crate::Session;
    use oj_core::past::SPEAKERS;

    /// What is kept while the sound goes on, over an edit elsewhere, is what
    /// the page heard, piece by piece.
    #[test]
    fn what_a_speaker_played_is_handed_over_while_it_plays_on() {
        let mut s = Session::new();
        for kind in [
            "kind audio.out\nin audio stream formats=1,2\nin volume value default=1\nin mute value default=0\nin keep event trigger\nin bars value default=0",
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
        assert_eq!(heads[0], "out 1 2 48000 more part 40000");
        assert_eq!(heads[3], "out 1 2 48000 end part 40000");
        assert_eq!(kept.len(), 60_000);
        for i in 200..29_800 {
            let played = ((10_000 + i as u32) % 4096) as f32 / 4096.0 - 0.5;
            assert_eq!(kept[i * 2..i * 2 + 2], [played, played], "{i}");
        }
        // A press on the speaker keeps what its bars say: with none, the phrase.
        assert!(s.say("fire out.keep", 0).ends_with("ok"));
        run(&mut s, 12, &mut kept, &mut heads);
        let head = heads.last().unwrap();
        let until = head.strip_prefix("out 2 2 48000 end phrase ").unwrap();
        // It went on to the block it was asked for in.
        assert_eq!(until, "52864 0", "{head}");
        // One whose speaker goes is let go.
        assert!(s.say("past out keep 0 50000", 0).starts_with("keeping 3"));
        run(&mut s, 1, &mut kept, &mut heads);
        assert!(s.say("del out", 0).ends_with("ok"));
        run(&mut s, 1, &mut kept, &mut heads);
        assert_eq!(heads.last().unwrap(), "out 3 2 48000 gone");
        assert!(s.say("past out", 0).ends_with("refused"));
    }

    /// A song with a speaker for each of its tracks: the first ones are held,
    /// and one that goes makes room for another.
    #[test]
    fn no_more_speakers_are_held_than_there_is_room_for() {
        let mut s = Session::new();
        let kind = "kind audio.out\nin audio stream formats=1,2\nin volume value default=1\nin mute value default=0\nin keep event trigger\nin bars value default=0";
        assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        let nodes: String = (0..SPEAKERS + 3)
            .map(|i| format!("\nnode out{i} audio.out"))
            .collect();
        assert!(s.say(&format!("load{nodes}"), 0).ends_with("ok"));
        assert!(s.say("run 48000", 0).ends_with("ok"));
        let held = |s: &mut Session| -> Vec<String> {
            let nodes = &s.stage().pasts.nodes;
            (nodes.iter().filter(|(_, past)| past.is_some()))
                .map(|(node, _)| node.to_string())
                .collect()
        };
        let first = held(&mut s);
        assert_eq!(first.len(), SPEAKERS);
        assert!(s.say(&format!("del {}", first[0]), 0).ends_with("ok"));
        let then = held(&mut s);
        assert_eq!(then.len(), SPEAKERS);
        assert!(first[1..].iter().all(|node| then.contains(node)));
    }

    /// A speaker the browser gives no memory for plays, and says why
    /// nothing of it can be kept; the next edit asks for it again.
    #[test]
    fn a_speaker_without_memory_plays_and_has_no_past() {
        let mut s = Session::new();
        for kind in [
            "kind audio.out\nin audio stream formats=1,2\nin volume value default=1\nin mute value default=0\nin keep event trigger\nin bars value default=0",
            "kind audio.in\nin channel value default=1\nin mute value default=0\nout audio stream\nout stereo stream formats=2",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        let patch = "load\nnode mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio";
        assert!(s.say(patch, 0).ends_with("ok"));
        assert!(s.say("run 48000", 0).ends_with("ok"));
        s.stage().pasts.nodes.insert("out".into(), None);
        assert!(s.say("fire out.keep", 0).ends_with("ok"));
        let run = |s: &mut Session| {
            for _ in 0..4 {
                s.run(128);
                while s.stage().todo().is_some() {}
            }
        };
        run(&mut s);
        let why = "why there was no memory to hold what out plays\nrefused";
        assert_eq!(s.say("past out", 0), why);
        assert_eq!(s.say("past out keep phrase", 0), why);
        assert!(s.stage().made().is_empty());
        assert!(s.say("node other audio.in", 0).ends_with("ok"));
        run(&mut s);
        assert!(s.say("past out", 0).starts_with("past out rate=48000 "));
    }
}
