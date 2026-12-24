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
//! A [`Listener`] looks at the songs that `wave` asks about and nobody plays.

use oj_core::hash::hex;
use oj_core::{Blob, Io, Program, Slot, Step};
use oj_player::{Found, Grid, Head, Key, Players, Reading, Song};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, Weak};

/// What is known of a song.
#[derive(Clone)]
enum Wave {
    /// A thread is looking.
    Looking,
    Found(Arc<Found>),
    /// It cannot be read, and why.
    Failed(String),
}

#[derive(Default)]
struct Known {
    /// The one asked for or found last is at the end.
    songs: Vec<(Key, Wave)>,
    /// Those looked at since this was last asked.
    news: Vec<Key>,
}

/// What was found in the songs looked at last, whoever looked, so that none
/// is looked at again for each page that draws it.
#[derive(Clone, Default)]
pub struct Waves(Arc<Mutex<Known>>);

/// How many songs [`Waves`] remembers: at about 27 KB a minute of music,
/// some megabytes.
const WAVES: usize = 64;

impl Waves {
    fn known(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The answer to `wave <hash>`: `wave <hash> waits` while a thread looks,
    /// and nothing when none does yet.
    fn answer(&self, key: &Key) -> Option<Result<Vec<String>, String>> {
        let mut known = self.known();
        let at = known.songs.iter().position(|(k, _)| k == key)?;
        let song = known.songs.remove(at);
        known.songs.push(song.clone());
        drop(known);
        Some(match song.1 {
            Wave::Looking => Ok(vec![format!("wave {} waits", hex(key))]),
            Wave::Found(found) => Ok(found.lines(key)),
            Wave::Failed(why) => Err(why),
        })
    }

    fn put(&self, key: Key, wave: Option<Wave>) {
        let mut known = self.known();
        known.songs.retain(|(k, _)| *k != key);
        if !matches!(wave, Some(Wave::Looking)) {
            known.news.push(key);
        }
        if let Some(wave) = wave {
            if known.songs.len() == WAVES {
                known.songs.remove(0);
            }
            known.songs.push((key, wave));
        }
    }

    /// The songs of which something can be said now that could not before:
    /// those asked about are asked about again.
    pub fn news(&self) -> Vec<Key> {
        std::mem::take(&mut self.known().news)
    }
}

/// Looks at songs that are only drawn, on a thread of its own, so that a
/// song to be played never waits for them.
pub struct Listener {
    waves: Waves,
    tx: Sender<Key>,
}

impl Listener {
    /// Start the thread, which reads songs where the patch at `patch` keeps
    /// its bytes.
    pub fn start(patch: &Path, waves: Waves) -> Result<Listener, String> {
        let (tx, asked) = mpsc::channel();
        let mut store = crate::blobs::Store::beside(patch);
        let known = waves.clone();
        std::thread::Builder::new()
            .name("oj waves".into())
            .spawn(move || {
                crate::background::give_way();
                for key in asked {
                    let bytes = store.get(&key).map_err(|lack| match lack {
                        crate::blobs::Lack::Missing => "its bytes are not here".to_string(),
                        crate::blobs::Lack::Damaged(file) => {
                            format!("{} is damaged", file.display())
                        }
                    });
                    store.forget_all_but(&BTreeSet::new());
                    let found = bytes.and_then(oj_player::find);
                    let wave = found.map_or_else(Wave::Failed, |found| Wave::Found(found.into()));
                    known.put(key, Some(wave));
                }
            })
            .map_err(|e| format!("cannot start a thread to look at songs: {e}"))?;
        Ok(Listener { waves, tx })
    }

    /// The answer to `wave <hash>`. What is not known yet is looked at.
    pub fn wave(&self, key: &Key) -> Result<Vec<String>, String> {
        if let Some(answer) = self.waves.answer(key) {
            return answer;
        }
        self.waves.put(*key, Some(Wave::Looking));
        let _ = self.tx.send(*key);
        Ok(vec![format!("wave {} waits", hex(key))])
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
    Part(Arc<Vec<f32>>),
    End(Grid, Vec<u32>),
    Failed(String),
}

/// Read a song and say what it gives, until `say` wants no more. What is
/// found in it is kept in `waves` too.
fn read(key: Key, bytes: Blob, waves: &Waves, mut say: impl FnMut(Said) -> bool) {
    waves.put(key, Some(Wave::Looking));
    let all = || -> Result<Option<Found>, String> {
        let mut reading = Reading::open(bytes)?;
        if !say(Said::Begin(reading.head())) {
            return Ok(None);
        }
        while let Some(part) = reading.part()? {
            if !say(Said::Part(part)) {
                return Ok(None);
            }
        }
        Ok(Some(reading.finish()))
    };
    let (wave, last) = match all() {
        // Let go of half way: who asks about it now has it looked at.
        Ok(None) => return waves.put(key, None),
        Ok(Some(found)) => {
            let last = Said::End(found.grid, found.onsets.clone());
            (Wave::Found(Arc::new(found)), last)
        }
        Err(why) => (Wave::Failed(why.clone()), Said::Failed(why)),
    };
    waves.put(key, Some(wave));
    say(last);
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

    #[test]
    fn a_song_is_looked_at_once_and_the_oldest_is_forgotten() {
        let waves = Waves::default();
        let sound = crate::wav::bytes(&vec![0.1; 9_600], 1, 48_000).unwrap();
        let look = |n| read([n; 32], Blob::from(sound.as_slice()), &waves, |_| true);
        assert!(waves.answer(&[1; 32]).is_none());
        look(1);
        let lines = waves.answer(&[1; 32]).unwrap().unwrap();
        let first = format!("wave {} frames=9600 rate=48000", hex(&[1; 32]));
        assert!(lines[0].starts_with(&first), "{}", lines[0]);
        // It begins at once, and its one hit is found at the first step of the look.
        assert!(lines[1].starts_with("hits "), "{}", lines[1]);
        assert!(lines[2].starts_with("bands 0 "));
        assert_eq!(waves.news(), [[1; 32]]);
        (2..=WAVES as u8 + 1).for_each(look);
        assert!(waves.answer(&[1; 32]).is_none());
        // One let go of half way is as one never looked at, and is news.
        waves.news();
        let bytes = Blob::from(sound.as_slice());
        read([0; 32], bytes, &waves, |said| {
            matches!(said, Said::Begin(_))
        });
        assert!(waves.answer(&[0; 32]).is_none());
        assert_eq!(waves.news(), [[0; 32]]);
    }
}
