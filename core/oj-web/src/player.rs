//! `audio.player` in a page: the songs its players name, read off the audio
//! thread.
//!
//! The page reads a song in another engine, in a worker (`wave <hash>` with
//! the file's bytes, then `wave next` until its last part), and gives it to
//! the engine that sounds part by part (`wave <hash> part`). So the engine
//! that sounds never holds the file, and never waits for one.

use super::Stage;
use oj_core::hash::hex;
use oj_core::{Io, Program, Slot, Step};
use oj_player::{Grid, Head, Key};
use std::collections::BTreeMap;

/// The id of the kind.
pub(super) const PLAYER: &str = "audio.player";

/// The files that players of a program play, each with whether nothing else
/// reads it: the engine that sounds has no use for the bytes of such a one.
pub fn songs(program: &Program) -> BTreeMap<Key, bool> {
    let stored: BTreeMap<u32, Key> = program.stored.iter().copied().collect();
    let mut songs = BTreeMap::new();
    let mut others = Vec::new();
    for step in program.all_steps() {
        let player = program.kinds[step.kind as usize] == PLAYER;
        for (at, input) in step.ins.iter().enumerate() {
            let Slot::Blob(slot) = input.slot else {
                continue;
            };
            match stored.get(&slot) {
                Some(key) if player && at == 0 => drop(songs.insert(*key, true)),
                Some(key) => others.push(*key),
                None => {}
            }
        }
    }
    for key in others {
        songs.entry(key).and_modify(|alone| *alone = false);
    }
    songs
}

impl Stage {
    /// Keep the players of `program` and the songs they name, ask the page
    /// for those that are not here, and let go of those nobody plays.
    pub(super) fn keep_players(&mut self, program: &Program) {
        self.songs = songs(program);
        let stored: BTreeMap<u32, Key> = program.stored.iter().copied().collect();
        let players = program.all_steps().filter(|step| {
            program.kinds[step.kind as usize] == PLAYER && self.half != super::Half::Pictures
        });
        let players: Vec<(&str, Option<Key>)> = players
            .map(|step| {
                let key = match step.ins.first().map(|input| input.slot) {
                    Some(Slot::Blob(slot)) => stored.get(&slot).copied(),
                    _ => None,
                };
                (program.nodes[step.node as usize].as_str(), key)
            })
            .collect();
        self.players.prepare(players.iter().map(|(node, _)| *node));
        for (node, key) in players {
            self.players.name(node, key);
        }
        self.feed_songs();
    }

    /// Say once each song the players name that the page has not given:
    /// `missing wave:<hash>`.
    pub(super) fn feed_songs(&mut self) {
        if !self.players.news() {
            return;
        }
        self.players.forget();
        let wanted = self.players.wanted();
        self.said_songs.retain(|key| wanted.contains(key));
        for key in wanted {
            if self.said_songs.insert(key) {
                self.tell(format!("missing wave:{}", hex(&key)));
            }
        }
    }

    pub(super) fn run_player(&mut self, step: &Step, io: &mut Io<'_>) {
        let node = self.names[step.node as usize].as_str();
        self.players.run(node, step, io);
        self.feed_songs();
    }

    /// Whether the page has given this song, or said why it cannot.
    pub fn has_song(&self, key: &Key) -> bool {
        !self.players.lacks(key)
    }

    /// Whether only players read the file of this hash.
    pub(super) fn only_plays(&self, key: &Key) -> bool {
        self.songs.get(key) == Some(&true)
    }

    /// What the page read of a song: `<hash> <rate> <channels> <frames>`,
    /// then `<hash> part` with its samples, then `<hash> end <bpm> <first>`
    /// with the frames its attacks begin on; or `<hash> unplayable` with why.
    pub fn song_read(&mut self, words: &[&str], body: &[u8]) -> Result<(), String> {
        let (hash, rest) = words.split_first().ok_or("which song?")?;
        let key = oj_core::hash::parse_hex(hash).ok_or("that is not a hash")?;
        match rest {
            ["part"] => {
                let samples = body.as_chunks::<4>().0.iter();
                let part: Vec<f32> = samples.map(|b| f32::from_le_bytes(*b)).collect();
                self.players.part(&key, part.into());
            }
            ["end", bpm, first] => {
                let (Ok(bpm), Ok(first)) = (bpm.parse(), first.parse()) else {
                    return Err("a tempo and a time are numbers".to_string());
                };
                let onsets = body.as_chunks::<4>().0.iter();
                let onsets = onsets.map(|b| u32::from_le_bytes(*b)).collect();
                self.players.end(&key, Grid { bpm, first }, onsets);
            }
            ["unplayable"] => {
                let why = String::from_utf8_lossy(body).trim().to_string();
                for node in self.players.fail(key) {
                    self.tell(format!("failed node '{node}' cannot play its song: {why}"));
                }
            }
            [rate, channels, frames] => {
                let read = (rate.parse(), channels.parse(), frames.parse());
                let (Ok(rate @ 1..), Ok(channels @ 1..=2), Ok(frames)) = read else {
                    return Err("a song has a rate, 1 or 2 channels and frames".to_string());
                };
                let head = Head {
                    rate,
                    channels,
                    frames,
                };
                self.players.begin(key, head);
            }
            _ => return Err("expected: wave <hash> <rate> <channels> <frames>, part, end <bpm> <first> or unplayable".to_string()),
        }
        Ok(())
    }
}
