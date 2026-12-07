//! The song's recorded sound while a patch is served.
//!
//! [`Decoder`]: the sounds the song's audio clips play are read and decoded
//! on a thread of their own and handed to the conductor between blocks, so
//! that the engine never waits for a disk or a long sound; sounds the song
//! no longer plays are let go of on that thread too.
//!
//! [`Recording`]: a track whose `start` and `stop` lead to an
//! `audio.recorder` has each pass it records recorded as sound. When the
//! pass ends, it waits for the recorder's take (or the take for it: the take
//! is made on the recorder's own thread, and may come first). Each pass is
//! paired with the take its recorder began for it, known by its number
//! once the recorder is seen recording it (else the first take no other
//! pass waits for); a pass whose take will not come keeps its sound beside
//! the journal. The take is read for what the song says of it on a thread,
//! and the pairs go into the song in the order they were paired. While a pass records, what
//! the recorder holds so far is kept beside the take's journal, so that a
//! take is not lost when the engine is killed.

use crate::recorder::Take;
use oj_core::Patch;
use oj_timeline::conduct::Sound;
use oj_timeline::take::{Kept, Pass};
use oj_timeline::Conductor;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};

enum Job {
    Decode([u8; 32]),
    /// Sounds no longer played, let go of here.
    Free(Vec<Sound>),
}

/// The thread that reads and decodes the song's sounds.
pub struct Decoder {
    tx: Sender<Job>,
    rx: Receiver<([u8; 32], Result<Sound, String>)>,
    /// Asked for and not back yet.
    asked: BTreeSet<[u8; 32]>,
    /// Could not be played: not asked for again while the song plays them.
    failed: BTreeSet<[u8; 32]>,
}

impl Decoder {
    /// Start the thread, which reads sounds where the patch at `patch`
    /// keeps its bytes.
    pub fn start(patch: &Path) -> Result<Decoder, String> {
        let (tx, jobs) = mpsc::channel();
        let (back, rx) = mpsc::channel();
        let mut store = crate::blobs::Store::beside(patch);
        std::thread::Builder::new()
            .name("oj song sounds".into())
            .spawn(move || {
                for job in jobs {
                    match job {
                        Job::Decode(hash) => {
                            let sound = store
                                .get(&hash)
                                .map_err(|lack| match lack {
                                    crate::blobs::Lack::Missing => {
                                        "its bytes are not here".to_string()
                                    }
                                    crate::blobs::Lack::Damaged(file) => {
                                        format!("{} is damaged", file.display())
                                    }
                                })
                                .and_then(|bytes| crate::timeline::decode(&bytes));
                            // Read once: the store need not keep it too.
                            store.forget_all_but(&BTreeSet::new());
                            if back.send((hash, sound)).is_err() {
                                return;
                            }
                        }
                        Job::Free(sounds) => drop(sounds),
                    }
                }
            })
            .map_err(|e| format!("cannot start a thread to read the song's sounds: {e}"))?;
        Ok(Decoder {
            tx,
            rx,
            asked: BTreeSet::new(),
            failed: BTreeSet::new(),
        })
    }

    /// Whether sounds asked for are still being decoded.
    pub fn busy(&self) -> bool {
        !self.asked.is_empty()
    }

    /// Ask for the sounds the conductor lacks, give it those decoded, and
    /// let go of those its song no longer plays. What could not be played,
    /// in words. Called between blocks.
    pub fn feed(&mut self, conductor: &mut Conductor) -> Vec<String> {
        let mut problems = Vec::new();
        for (hash, sound) in self.rx.try_iter() {
            self.asked.remove(&hash);
            match sound {
                Ok(sound) => conductor.give_sound(hash, sound),
                Err(why) => {
                    self.failed.insert(hash);
                    problems.push(format!(
                        "the song plays blob:{}, which cannot be played: {why}",
                        crate::hash::hex(&hash)
                    ));
                }
            }
        }
        // One that could not be played is tried again once the song has
        // let it go and plays it anew.
        let wanted = conductor.song().sounds();
        self.failed.retain(|hash| wanted.contains(hash));
        for hash in conductor.sounds_wanted() {
            let new = !self.asked.contains(&hash) && !self.failed.contains(&hash);
            if new && self.tx.send(Job::Decode(hash)).is_ok() {
                self.asked.insert(hash);
            }
        }
        let gone = conductor.forget_sounds();
        if !gone.is_empty() {
            let _ = self.tx.send(Job::Free(gone));
        }
        problems
    }
}

/// A pass and what the song says of its sound, or why that could not be read.
pub type Read = (Pass, Result<Kept, String>);

/// A pair read, with the number it was paired under.
type Numbered = (u64, Read);

/// A pass whose sound is being kept beside the journal as it records.
#[derive(Debug)]
struct Spill {
    pass: String,
    /// The recorder's take, by its count.
    take: u64,
    /// Samples kept so far.
    done: usize,
}

/// A pass that ended, waiting for its recorder's take.
struct Waiting {
    pass: Pass,
    /// Which of the recorder's takes is its own, when the recorder was
    /// seen recording it.
    count: Option<u64>,
}

/// Passes recorded as sound and the recorders' takes, paired.
#[derive(Default)]
pub struct Recording {
    /// Passes that ended, waiting for their take, by recorder.
    passes: BTreeMap<String, VecDeque<Waiting>>,
    /// Takes made before their pass was read, by recorder.
    takes: BTreeMap<String, VecDeque<Take>>,
    /// The passes being kept beside the journal, by track.
    spilling: BTreeMap<String, Spill>,
    /// The take each pass kept beside the journal began with, by pass.
    counts: BTreeMap<String, u64>,
    /// Pairs being read for what the song says of them.
    reading: usize,
    /// The number the next pair gets, and the number of the next to give:
    /// pairs are given in the order they were made, however their reading
    /// ends.
    paired: u64,
    given: u64,
    /// Pairs read and not given yet, by number.
    ready: BTreeMap<u64, Read>,
    read: Option<(Sender<Numbered>, Receiver<Numbered>)>,
}

/// The `audio.recorder` that records the sound of the track node `track` of
/// `patch`: the one whose `start` its `start` leads to.
pub fn recorder_of(patch: &Patch, track: &str) -> Option<String> {
    let wire = patch.wires.iter().find(|w| {
        w.from.node == track
            && w.from.port == "start"
            && w.to.port == "start"
            && patch
                .node(&w.to.node)
                .is_some_and(|n| n.kind == "audio.recorder")
    })?;
    Some(wire.to.node.clone())
}

/// Whether `recorder` records the sound of a track of `patch`.
pub fn records_a_track(patch: &Patch, recorder: &str) -> bool {
    patch.wires.iter().any(|w| {
        w.to.node == recorder
            && w.to.port == "start"
            && w.from.port == "start"
            && patch
                .node(&w.from.node)
                .is_some_and(|n| n.kind == crate::timeline::TRACK_KIND)
    })
}

impl Recording {
    /// Whether a pass waits for its sound, or its sound to be put in the
    /// song: the journal stays until then.
    pub fn waiting(&self) -> bool {
        self.reading > 0 || !self.ready.is_empty() || self.passes.values().any(|q| !q.is_empty())
    }

    /// Whether takes are being read for what the song says of them.
    pub fn reading(&self) -> bool {
        self.reading > 0
    }

    /// The pass `pass` is recorded by its recorder's take `take`, counted
    /// as [`crate::recorder::Recorders::live`] counts them.
    pub fn began(&mut self, pass: &str, take: u64) {
        self.counts.insert(pass.to_string(), take);
    }

    /// A pass recorded as sound by `recorder` ended.
    pub fn ended(&mut self, recorder: &str, pass: Pass) {
        let count = self.counts.remove(&pass.id);
        let queue = self.passes.entry(recorder.to_string()).or_default();
        queue.push_back(Waiting { pass, count });
    }

    /// A take of a recorder that records a track was made.
    pub fn made(&mut self, take: Take) {
        let queue = self.takes.entry(take.node.clone()).or_default();
        queue.push_back(take);
    }

    /// The oldest pass of `recorder` that can be paired now, with its take,
    /// or with none when its take will not come: a later take of the
    /// recorder came first. A pass whose take is not known by its count
    /// gets the first take that no other pass waits for.
    fn next_pair(&mut self, recorder: &str) -> Option<(Pass, Option<Take>)> {
        let passes = self.passes.get_mut(recorder)?;
        let front = passes.front()?;
        let takes = self.takes.entry(recorder.to_string()).or_default();
        let at = match front.count {
            Some(count) => {
                // Takes from before it are no waiting pass's: its recorder
                // also records on its own.
                takes.retain(|t| t.count >= count);
                match takes.iter().position(|t| t.count == count) {
                    Some(at) => Some(at),
                    None if takes.iter().any(|t| t.count > count) => None,
                    None => return None,
                }
            }
            None => {
                let claimed: Vec<u64> = passes.iter().filter_map(|w| w.count).collect();
                Some(takes.iter().position(|t| !claimed.contains(&t.count))?)
            }
        };
        let pass = passes.pop_front()?.pass;
        Some((pass, at.and_then(|at| takes.remove(at))))
    }

    /// What the song says of `take`, read now.
    fn read_now(take: &Take) -> Result<Kept, String> {
        if let Some(Err(why)) = &take.kept {
            return Err(format!("its file could not be kept: {why}"));
        }
        let name = match take.constant() {
            oj_core::Const::Blob { name, .. } => name,
            _ => String::new(),
        };
        crate::timeline::kept(take.hash, &name, &take.bytes)
    }

    /// A pass whose take will not come.
    fn untaken() -> Result<Kept, String> {
        Err("its recorder made no take of it".to_string())
    }

    /// Pair the passes and takes that are both here, oldest first, and read
    /// each take on a thread of its own for what the song says of it.
    pub fn pair(&mut self) {
        let recorders: Vec<String> = self.passes.keys().cloned().collect();
        for recorder in recorders {
            while let Some((pass, take)) = self.next_pair(&recorder) {
                let number = self.paired;
                let take = match take {
                    Some(take) if !matches!(take.kept, Some(Err(_))) => take,
                    Some(take) => {
                        self.paired += 1;
                        self.ready.insert(number, (pass, Self::read_now(&take)));
                        continue;
                    }
                    None => {
                        self.paired += 1;
                        self.ready.insert(number, (pass, Self::untaken()));
                        continue;
                    }
                };
                let (tx, _) = self.read.get_or_insert_with(mpsc::channel);
                let tx = tx.clone();
                // Taken back when no thread can be started for it.
                let both = Arc::new(Mutex::new(Some((pass, take))));
                let held = both.clone();
                let started = std::thread::Builder::new()
                    .name("oj sound take".into())
                    .spawn(move || {
                        let pair = held.lock().unwrap_or_else(|e| e.into_inner()).take();
                        if let Some((pass, take)) = pair {
                            let kept = Self::read_now(&take);
                            let _ = tx.send((number, (pass, kept)));
                        }
                    });
                if started.is_ok() {
                    self.paired += 1;
                    self.reading += 1;
                    continue;
                }
                let back = both.lock().unwrap_or_else(|e| e.into_inner()).take();
                if let Some((pass, take)) = back {
                    let count = Some(take.count);
                    let queue = self.passes.entry(recorder.clone()).or_default();
                    queue.push_front(Waiting { pass, count });
                    let queue = self.takes.entry(recorder.clone()).or_default();
                    queue.push_front(take);
                }
                break;
            }
        }
    }

    /// Pair and read at once, as a service that stops does: the takes
    /// paired, with what the song says of each, after those being read.
    pub fn pair_now(&mut self) -> Vec<Read> {
        let recorders: Vec<String> = self.passes.keys().cloned().collect();
        for recorder in recorders {
            while let Some((pass, take)) = self.next_pair(&recorder) {
                let kept = take.as_ref().map_or_else(Self::untaken, Self::read_now);
                self.ready.insert(self.paired, (pass, kept));
                self.paired += 1;
            }
        }
        self.read()
    }

    /// The pairs read since this was last asked, in the order they were
    /// paired: one still being read holds back those after it.
    pub fn read(&mut self) -> Vec<Read> {
        if let Some((_, rx)) = &self.read {
            for (number, read) in rx.try_iter() {
                self.reading -= 1;
                self.ready.insert(number, read);
            }
        }
        let mut out = Vec::new();
        while let Some(read) = self.ready.remove(&self.given) {
            out.push(read);
            self.given += 1;
        }
        out
    }

    /// Keep what each recorder that records an open pass holds so far
    /// beside the journal: the lines the journal gains (a pass recorded as
    /// sound says so once), and the samples to add to each pass's file.
    /// `spill` is false between the few times a second the samples are
    /// kept. Called between blocks.
    pub fn keep(
        &mut self,
        patch: &Patch,
        takes: &mut oj_timeline::take::Takes,
        recorders: &crate::recorder::Recorders,
        rate: u32,
        spill: bool,
    ) -> (Vec<String>, Vec<(String, Vec<f32>)>) {
        let mut lines = Vec::new();
        let mut samples = Vec::new();
        self.spilling
            .retain(|track, s| takes.open_id(track) == Some(s.pass.as_str()));
        let tracks: Vec<String> = (patch.nodes.iter())
            .filter(|n| n.kind == crate::timeline::TRACK_KIND)
            .map(|n| n.id.clone())
            .collect();
        for track in tracks {
            let Some(pass) = takes.open_id(&track).map(str::to_string) else {
                continue;
            };
            let Some(recorder) = recorder_of(patch, &track) else {
                continue;
            };
            let Some((take, held, channels)) = recorders.live(&recorder) else {
                continue;
            };
            let fresh = self.spilling.get(&track).is_none_or(|s| s.take != take);
            if fresh {
                // A take of the recorder that began with this pass: kept
                // from its first sample.
                if self.spilling.get(&track).is_some_and(|s| s.pass == pass) {
                    continue;
                }
                self.began(&pass, take);
                let recorded = oj_timeline::take::Recorded {
                    recorder: recorder.clone(),
                    channels: channels as u16,
                    rate,
                };
                lines.extend(takes.sound(&track, recorded));
                self.spilling.insert(
                    track.clone(),
                    Spill {
                        pass: pass.clone(),
                        take,
                        done: 0,
                    },
                );
            }
            let Some(state) = self.spilling.get_mut(&track) else {
                continue;
            };
            if (spill || fresh) && held.len() > state.done {
                samples.push((state.pass.clone(), held[state.done..].to_vec()));
                state.done = held.len();
            }
        }
        (lines, samples)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pass(id: &str) -> Pass {
        Pass {
            track: "bass".into(),
            id: id.into(),
            from: 0.0,
            to: 1.0,
            notes: Vec::new(),
            sound: None,
        }
    }

    /// A take of the recorder `rec`, its `count`th, whose bytes are a WAV
    /// file of `frames` frames, or none.
    fn take(count: u64, frames: usize, kept: Option<Result<(), String>>) -> Take {
        let samples = vec![0.25f32; frames];
        let bytes = crate::wav::bytes(&samples, 1, 48_000).unwrap_or_default();
        Take {
            node: "rec".into(),
            hash: oj_core::hash::of(&bytes),
            bytes: bytes.into(),
            seconds: frames as f32 / 48_000.0,
            kept,
            count,
        }
    }

    /// Read until `n` pairs came, or five seconds.
    fn read(recording: &mut Recording, n: usize) -> Vec<Read> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut out = Vec::new();
        while out.len() < n && std::time::Instant::now() < deadline {
            out.extend(recording.read());
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        out
    }

    #[test]
    fn a_pass_gets_the_take_its_recorder_began_for_it() {
        let mut recording = Recording::default();
        // The recorder's first take was its own, from its gate.
        recording.made(take(1, 10, Some(Ok(()))));
        recording.began("p-1", 2);
        recording.ended("rec", pass("p-1"));
        recording.made(take(2, 20, Some(Ok(()))));
        recording.pair();
        let out = read(&mut recording, 1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0.id, "p-1");
        assert_eq!(out[0].1.as_ref().unwrap().frames, 20);
        assert!(!recording.waiting());
    }

    #[test]
    fn a_pass_whose_take_will_not_come_does_not_take_the_next() {
        let mut recording = Recording::default();
        recording.began("p-1", 1);
        recording.ended("rec", pass("p-1"));
        recording.began("p-2", 2);
        recording.ended("rec", pass("p-2"));
        // Take 1 held nothing and was not made.
        recording.made(take(2, 20, Some(Ok(()))));
        recording.pair();
        let out = read(&mut recording, 2);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].0.id, "p-1");
        assert!(out[0].1.is_err());
        assert_eq!(out[1].0.id, "p-2");
        assert_eq!(out[1].1.as_ref().unwrap().frames, 20);
    }

    #[test]
    fn a_take_whose_file_could_not_be_kept_is_not_put_in_the_song_and_order_holds() {
        let mut recording = Recording::default();
        recording.began("p-1", 1);
        recording.ended("rec", pass("p-1"));
        recording.began("p-2", 2);
        recording.ended("rec", pass("p-2"));
        // The first is read on a thread; the second is known at once to
        // have no file, and still comes after it.
        recording.made(take(1, 48_000 * 4, Some(Ok(()))));
        recording.made(take(2, 10, Some(Err("the disk is full".into()))));
        recording.pair();
        let out = read(&mut recording, 2);
        let ids: Vec<&str> = out.iter().map(|(p, _)| p.id.as_str()).collect();
        assert_eq!(ids, ["p-1", "p-2"]);
        assert!(out[0].1.is_ok());
        let why = out[1].1.as_ref().unwrap_err();
        assert!(why.contains("the disk is full"), "{why}");
    }
}
