//! The songs `audio.player` nodes play.
//!
//! [`Songs`] holds the players of a sandbox (`oj-player`) and gives them
//! the songs they name. In a served patch a thread reads them, and hands
//! them over part by part while it does, so that the engine never waits for
//! a file and a song can start before it is read; a song nobody plays any
//! more is let go of on that thread too. A render reads a song at once, so
//! that it is there from the first frame.
//!
//! What was found in a song is kept in [`Waves`], where `wave` looks too.

use oj_core::{Blob, Io, Program, Slot, Step};
use oj_player::{Found, Grid, Head, Key, Players, Reading, Song};
use std::collections::{BTreeMap, HashMap};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, Weak};

/// What was found in the songs looked at last, so that none is looked at
/// again for each page that draws it.
#[derive(Clone, Default)]
pub struct Waves(Arc<Mutex<Vec<(Key, Arc<Found>)>>>);

/// How many songs [`Waves`] remembers: at about 27 KB a minute of music,
/// some megabytes.
const WAVES: usize = 64;

impl Waves {
    /// What was found in this song, if it is remembered.
    fn get(&self, key: &Key) -> Option<Arc<Found>> {
        let mut kept = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let at = kept.iter().position(|(k, _)| k == key)?;
        // The one asked for last is forgotten last.
        let found = kept.remove(at);
        kept.push(found.clone());
        Some(found.1)
    }

    fn keep(&self, key: Key, found: Arc<Found>) {
        let mut kept = self.0.lock().unwrap_or_else(|e| e.into_inner());
        kept.retain(|(k, _)| *k != key);
        if kept.len() == WAVES {
            kept.remove(0);
        }
        kept.push((key, found));
    }

    /// The answer to `wave <hash>` for the file with these bytes, which are
    /// read unless what is in them is remembered. Off the engine's thread.
    pub fn answer(
        &self,
        key: &Key,
        bytes: impl FnOnce() -> Result<Blob, String>,
    ) -> Result<Vec<String>, String> {
        let found = match self.get(key) {
            Some(found) => found,
            None => {
                let found = Arc::new(oj_player::find(bytes()?)?);
                self.keep(*key, found.clone());
                found
            }
        };
        Ok(found.lines(key))
    }
}

enum Job {
    /// Read this file, while anyone wants it.
    Read(Key, Blob, Weak<()>),
    /// Songs nobody plays, let go of here.
    Free(Vec<Song>),
}

/// What reading a file gives, in this order.
enum Said {
    Begin(Head),
    Part(Arc<[f32]>),
    End(Grid, Vec<u32>),
    Failed(String),
}

/// Read a song and say what it gives, until `say` wants no more.
fn read(key: Key, bytes: Blob, waves: &Waves, mut say: impl FnMut(Said) -> bool) {
    let all = || -> Result<(), String> {
        let mut reading = Reading::open(bytes)?;
        if !say(Said::Begin(reading.head())) {
            return Ok(());
        }
        while let Some(part) = reading.part()? {
            if !say(Said::Part(part)) {
                return Ok(());
            }
        }
        let found = Arc::new(reading.finish());
        waves.keep(key, found.clone());
        say(Said::End(found.grid, found.onsets.clone()));
        Ok(())
    };
    if let Err(why) = all() {
        say(Said::Failed(why));
    }
}

/// The thread that reads songs.
struct Reader {
    tx: Sender<Job>,
    rx: Receiver<(Key, Said)>,
}

impl Reader {
    fn start(waves: Waves) -> Option<Reader> {
        let (tx, jobs) = mpsc::channel();
        let (back, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("oj songs".into())
            .spawn(move || {
                for job in jobs {
                    match job {
                        Job::Read(key, bytes, wanted) => read(key, bytes, &waves, |said| {
                            wanted.strong_count() > 0 && back.send((key, said)).is_ok()
                        }),
                        Job::Free(songs) => drop(songs),
                    }
                }
            })
            .ok()?;
        Some(Reader { tx, rx })
    }
}

/// The players of a patch and what reads their songs.
#[derive(Default)]
pub struct Songs {
    players: Players,
    /// The hash of the file each blob slot of the patch holds.
    stored: HashMap<u32, Key>,
    /// Bytes that another node made, by the player they are wired to, and
    /// the name they go by here.
    made: BTreeMap<String, (Blob, Key)>,
    names: u64,
    reader: Option<Reader>,
    /// The songs asked for, each while a player holds it.
    asked: BTreeMap<Key, Arc<()>>,
    /// What was found in songs, for `wave`.
    pub waves: Waves,
}

impl Songs {
    /// Keep the players of the nodes named, and make those that are new.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>, program: &Program) {
        self.players.prepare(nodes);
        self.made.retain(|node, _| self.players.has(node));
        self.stored = program.stored.iter().copied().collect();
        self.tidy();
    }

    /// A node goes on under another name.
    pub fn rename(&mut self, from: &str, to: &str) {
        self.players.rename(from, to);
        if let Some(made) = self.made.remove(from) {
            self.made.insert(to.to_string(), made);
        }
    }

    /// The name of the song a node is given: the hash of a file the patch
    /// names, or a name made up here for bytes another node made.
    fn key(&mut self, node: &str, slot: Slot, given: &Blob) -> Option<Key> {
        if given.is_empty() {
            return None;
        }
        if let Slot::Blob(slot) = slot {
            if let Some(key) = self.stored.get(&slot) {
                return Some(*key);
            }
        }
        if let Some((blob, key)) = self.made.get(node) {
            if Blob::ptr_eq(blob, given) {
                return Some(*key);
            }
        }
        self.names += 1;
        let mut key = [0; 32];
        key[..8].copy_from_slice(&self.names.to_le_bytes());
        self.made.insert(node.to_string(), (given.clone(), key));
        Some(key)
    }

    /// Run an `audio.player` node. In a `live` sandbox its song is read
    /// beside the engine. What could not be played is said in `faults`.
    pub fn run(
        &mut self,
        node: &str,
        live: bool,
        step: &Step,
        io: &mut Io<'_>,
        faults: &mut Vec<String>,
    ) {
        let Some(input) = step.ins.first() else {
            return;
        };
        let given = io.blob(input).clone();
        let key = self.key(node, input.slot, &given);
        self.take(faults);
        self.players.name(node, key);
        if self.players.news() {
            self.tidy();
            if let Some(key) = key.filter(|key| self.players.wanted().contains(key)) {
                self.ask(key, given, live, faults);
            }
        }
        self.players.run(node, step, io);
    }

    /// Have a song read: beside the engine in a `live` sandbox, else now.
    fn ask(&mut self, key: Key, bytes: Blob, live: bool, faults: &mut Vec<String>) {
        if self.asked.contains_key(&key) {
            return;
        }
        if live && self.reader.is_none() {
            self.reader = Reader::start(self.waves.clone());
        }
        let wanted = Arc::new(());
        if let Some(reader) = self.reader.as_ref().filter(|_| live) {
            let job = Job::Read(key, bytes.clone(), Arc::downgrade(&wanted));
            if reader.tx.send(job).is_ok() {
                self.asked.insert(key, wanted);
                return;
            }
        }
        let players = &mut self.players;
        read(key, bytes, &self.waves, |said| {
            give(players, key, said, faults);
            true
        });
    }

    /// Give the players what the thread has read since.
    fn take(&mut self, faults: &mut Vec<String>) {
        let Some(reader) = &self.reader else {
            return;
        };
        for (key, said) in reader.rx.try_iter() {
            // One let go of meanwhile.
            if !self.asked.contains_key(&key) {
                continue;
            }
            give(&mut self.players, key, said, faults);
        }
    }

    /// Let go of the songs nobody plays any more.
    fn tidy(&mut self) {
        let players = &self.players;
        self.asked.retain(|key, _| players.holds(key));
        let gone = self.players.forget();
        if let (false, Some(reader)) = (gone.is_empty(), &self.reader) {
            let _ = reader.tx.send(Job::Free(gone));
        }
    }
}

/// Give the players what reading a song gave.
fn give(players: &mut Players, key: Key, said: Said, faults: &mut Vec<String>) {
    match said {
        Said::Begin(head) => players.begin(key, head),
        Said::Part(part) => players.part(&key, part),
        Said::End(grid, onsets) => players.end(&key, grid, onsets),
        Said::Failed(why) => {
            for node in players.fail(key) {
                faults.push(format!("node '{node}' cannot play its song: {why}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use oj_core::hash::hex;

    #[test]
    fn a_song_is_looked_at_once_and_the_oldest_is_forgotten() {
        let waves = Waves::default();
        let sound = crate::wav::bytes(&vec![0.1; 9_600], 1, 48_000).unwrap();
        let bytes = || Ok(Blob::from(sound.as_slice()));
        let lines = waves.answer(&[1; 32], bytes).unwrap();
        let first = format!(
            "wave {} frames=9600 rate=48000 channels=1 bpm=0",
            hex(&[1; 32])
        );
        assert!(lines[0].starts_with(&first), "{}", lines[0]);
        assert!(lines[1].starts_with("bands 0 "));
        let again = waves.answer(&[1; 32], || Err("read again".into()));
        assert_eq!(again.unwrap(), lines);
        for n in 2..=WAVES as u8 + 1 {
            waves.answer(&[n; 32], bytes).unwrap();
        }
        assert!(waves.answer(&[1; 32], || Err("gone".into())).is_err());
    }
}
