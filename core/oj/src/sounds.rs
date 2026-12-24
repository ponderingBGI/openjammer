//! The song's recorded sound while a patch is served.
//!
//! [`Decoder`]: the sounds the song's audio clips play are read and decoded
//! on a thread of their own and handed to the conductor between blocks, so
//! that the engine never waits for a disk or a long sound; sounds the song
//! no longer plays are let go of on that thread too.
//!
//! [`Recording`]: a track whose `start` and `stop` lead to an
//! `audio.recorder` has each pass it records recorded as sound. A track's
//! `start` carries the number of the pass it begins to the recorder, and
//! the take the recorder begins with it carries that number back, so each
//! pass is paired with its own take however and whenever takes come; a take
//! the recorder made on its own is let go at once. When the pass ends, it
//! waits for its take (which is made on the recorder's own thread, and may
//! come first), or for its recorder to say that it makes none of it. The
//! take is read for what the song says of it on a thread, and the sound of
//! the passes goes into the song in the order they ended. While a pass
//! records, what the recorder holds so far for it is kept beside the
//! take's journal, so that a take is not lost when the engine is killed.

use crate::recorder::Take;
use oj_core::Patch;
use oj_timeline::conduct::Sound;
use oj_timeline::take::{Kept, Pass};
use oj_timeline::Conductor;
use std::collections::{BTreeMap, BTreeSet};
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
    /// let go of those its song no longer plays. One whose file is `missing`
    /// is asked for once it is here. What could not be played, in words.
    /// Called between blocks.
    pub fn feed(
        &mut self,
        conductor: &mut Conductor,
        missing: impl Fn(&[u8; 32]) -> bool,
    ) -> Vec<String> {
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
            let new =
                !self.asked.contains(&hash) && !self.failed.contains(&hash) && !missing(&hash);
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

/// A pass and what the song says of its sound, or why that could not be
/// read, with the bytes of that sound: kept again as it goes into the song,
/// when an `oj blob gc` took them away before a song named them.
pub type Read = (Pass, Result<Kept, String>, Option<oj_core::Blob>);

/// A pair read, with the number it is given under.
type Numbered = (u64, Read);

/// A pass whose sound is being kept beside the journal as it records.
#[derive(Debug)]
struct Spill {
    pass: String,
    /// Samples kept so far.
    done: usize,
}

/// A pass that ended, waiting for its recorder's take.
struct Waiting {
    pass: Pass,
    recorder: String,
    /// The number its sound is given under: the order passes ended in.
    number: u64,
}

/// Passes recorded as sound and the recorders' takes, paired by the pass
/// each take was begun for.
#[derive(Default)]
pub struct Recording {
    /// The pass each open or ended pass is, by its name: the number its
    /// track's `start` gave the recorder.
    passes: BTreeMap<String, u32>,
    /// The highest such number given yet.
    newest: u32,
    /// The recorder each open or ended pass was begun on, by number: the
    /// one its track's `start` led to when the pass began. Only its take
    /// is the pass's, however the patch is wired since.
    bound: BTreeMap<u32, String>,
    /// Passes that ended, waiting for their take, by pass number.
    waiting: BTreeMap<u32, Waiting>,
    /// Takes made before their pass ended, by pass number.
    takes: BTreeMap<u32, Take>,
    /// Passes whose recorder said it makes no take of them, before they
    /// ended.
    unmade: BTreeSet<u32>,
    /// The passes being kept beside the journal, by track.
    spilling: BTreeMap<String, Spill>,
    /// Pairs being read for what the song says of them.
    reading: usize,
    /// The number the next pass that ends gets, and the number of the next
    /// to give: sound is given in the order its passes ended, however its
    /// take comes and its reading ends.
    ended: u64,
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

impl Recording {
    /// Whether a pass waits for its sound, or its sound to be put in the
    /// song: the journal stays until then.
    pub fn waiting(&self) -> bool {
        self.reading > 0 || !self.ready.is_empty() || !self.waiting.is_empty()
    }

    /// Whether takes are being read for what the song says of them.
    pub fn reading(&self) -> bool {
        self.reading > 0
    }

    /// The pass named `pass` began, numbered `number` (see
    /// [`oj_timeline::Mark::Begin`]): a recorder's take for it carries
    /// that number.
    pub fn begun(&mut self, pass: &str, number: u32, recorder: Option<String>) {
        self.passes.insert(pass.to_string(), number);
        self.newest = self.newest.max(number);
        if let Some(recorder) = recorder {
            // A take that came first from another recorder is not its.
            if self.takes.get(&number).is_some_and(|t| t.node != recorder) {
                self.takes.remove(&number);
            }
            self.bound.insert(number, recorder);
        }
    }

    /// The recorder the pass named `pass` was begun on, if one was.
    pub fn recorder(&self, pass: &str) -> Option<&str> {
        let number = self.passes.get(pass)?;
        self.bound.get(number).map(String::as_str)
    }

    /// A pass recorded as sound by `recorder` ended.
    pub fn ended(&mut self, recorder: &str, pass: Pass) {
        let number = self.ended;
        self.ended += 1;
        match self.passes.get(&pass.id).copied() {
            Some(n) => {
                let waiting = Waiting {
                    pass,
                    recorder: recorder.to_string(),
                    number,
                };
                self.waiting.insert(n, waiting);
            }
            // Not begun here: no take can be known for it.
            None => {
                self.ready.insert(number, (pass, Self::untaken(), None));
            }
        }
    }

    /// A take of a recorder was made. One begun for no pass of a track is
    /// let go at once, and so is one for a pass that is not this one's.
    pub fn made(&mut self, take: Take) {
        let Some(n) = take.pass else {
            return;
        };
        // A take of another recorder the same `start` began is not its.
        if self.bound.get(&n).is_some_and(|r| *r != take.node) {
            return;
        }
        let known = self.passes.values().any(|p| *p == n);
        // One for a pass not begun yet is kept for it; one for a pass that
        // is gone, or not ours, is not.
        if known || n > self.newest {
            self.takes.insert(n, take);
        }
    }

    /// The pass named `pass` ended with no recorder to record its sound:
    /// nothing is kept for it.
    pub fn dropped(&mut self, pass: &str) {
        if let Some(n) = self.passes.remove(pass) {
            self.takes.remove(&n);
            self.unmade.remove(&n);
            self.bound.remove(&n);
        }
    }

    /// The recorder of the pass numbered `number` makes no take of it.
    pub fn unmade(&mut self, recorder: &str, number: u32) {
        // Another recorder the same `start` reached says nothing of it.
        if self.bound.get(&number).is_some_and(|r| r != recorder) {
            return;
        }
        if number > self.newest || self.passes.values().any(|p| *p == number) {
            self.unmade.insert(number);
        }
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

    /// The passes that ended and can be paired now: each with its take, or
    /// with none when it will not come. It does not come when its recorder
    /// said so, or made a take of a later pass first: a recorder makes its
    /// takes in the order they ended.
    fn pairs(&mut self) -> Vec<(u32, Option<Take>)> {
        let mut out = Vec::new();
        for (&n, waiting) in &self.waiting {
            if let Some(take) = self.takes.remove(&n) {
                out.push((n, Some(take)));
            } else if self.unmade.remove(&n) {
                out.push((n, None));
            } else {
                let later = (self.takes.iter()).any(|(m, t)| *m > n && t.node == waiting.recorder);
                if later {
                    out.push((n, None));
                }
            }
        }
        out
    }

    /// Forget the pass numbered `n`, paired now.
    fn forget(&mut self, n: u32) -> Option<Waiting> {
        let waiting = self.waiting.remove(&n)?;
        self.passes.remove(&waiting.pass.id);
        self.bound.remove(&n);
        Some(waiting)
    }

    /// Pair the passes and takes that are both here, and read each take on
    /// a thread of its own for what the song says of it.
    pub fn pair(&mut self) {
        for (n, take) in self.pairs() {
            let Some(Waiting {
                pass,
                number,
                recorder,
            }) = self.forget(n)
            else {
                continue;
            };
            let take = match take {
                Some(take) if !matches!(take.kept, Some(Err(_))) => take,
                Some(take) => {
                    self.ready
                        .insert(number, (pass, Self::read_now(&take), None));
                    continue;
                }
                None => {
                    self.ready.insert(number, (pass, Self::untaken(), None));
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
                    crate::background::give_way();
                    let pair = held.lock().unwrap_or_else(|e| e.into_inner()).take();
                    if let Some((pass, take)) = pair {
                        let kept = Self::read_now(&take);
                        let _ = tx.send((number, (pass, kept, Some(take.bytes))));
                    }
                });
            if started.is_ok() {
                self.reading += 1;
                continue;
            }
            // Read again next time.
            let back = both.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some((pass, take)) = back {
                self.passes.insert(pass.id.clone(), n);
                self.takes.insert(n, take);
                self.waiting.insert(
                    n,
                    Waiting {
                        pass,
                        recorder,
                        number,
                    },
                );
            }
        }
    }

    /// Pair and read at once, as a service that stops does: the passes
    /// that ended, with what the song says of each of their sound, after
    /// those being read; a pass whose take did not come has none.
    pub fn pair_now(&mut self) -> Vec<Read> {
        let numbers: Vec<u32> = self.waiting.keys().copied().collect();
        for n in numbers {
            let take = self.takes.remove(&n);
            if let Some(Waiting { pass, number, .. }) = self.forget(n) {
                let kept = take.as_ref().map_or_else(Self::untaken, Self::read_now);
                let bytes = take.map(|take| take.bytes);
                self.ready.insert(number, (pass, kept, bytes));
            }
        }
        self.read()
    }

    /// The pairs read since this was last asked, in the order their passes
    /// ended: one still waiting or being read holds back those after it.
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
    /// Only a take the recorder began for that pass is kept. `spill` is
    /// false between the few times a second the samples are kept. Called
    /// between blocks.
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
            let Some(number) = self.passes.get(&pass).copied() else {
                continue;
            };
            let Some(recorder) = self.bound.get(&number).cloned() else {
                continue;
            };
            let Some(live) = recorders.live(&recorder) else {
                continue;
            };
            if live.pass != Some(number) {
                continue;
            }
            let fresh = !self.spilling.contains_key(&track);
            if fresh {
                let recorded = oj_timeline::take::Recorded {
                    recorder: recorder.clone(),
                    channels: live.channels as u16,
                    rate,
                };
                lines.extend(takes.sound(&track, recorded));
                self.spilling.insert(track.clone(), Spill { pass, done: 0 });
            }
            let Some(state) = self.spilling.get_mut(&track) else {
                continue;
            };
            if (spill || fresh) && live.held.len() > state.done {
                samples.push((state.pass.clone(), live.held[state.done..].to_vec()));
                state.done = live.held.len();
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
            strips: Default::default(),
            sound: None,
        }
    }

    /// A take of the recorder `rec` for the pass numbered `n`, or for none,
    /// whose bytes are a WAV file of `frames` frames.
    fn take(n: Option<u32>, frames: usize, kept: Option<Result<(), String>>) -> Take {
        let samples = vec![0.25f32; frames];
        let bytes = crate::wav::bytes(&samples, 1, 48_000).unwrap_or_default();
        Take {
            node: "rec".into(),
            hash: oj_core::hash::of(&bytes),
            bytes: bytes.into(),
            seconds: frames as f32 / 48_000.0,
            kept,
            count: 1,
            pass: n,
            name: None,
        }
    }

    /// Read until `n` pairs came, or five seconds.
    fn read(recording: &mut Recording, n: usize) -> Vec<Read> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut out = Vec::new();
        while out.len() < n && std::time::Instant::now() < deadline {
            recording.pair();
            out.extend(recording.read());
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        out
    }

    #[test]
    fn a_pass_gets_the_take_begun_for_it_and_not_one_its_recorder_made_on_its_own() {
        let mut recording = Recording::default();
        recording.begun("p-1", 1, None);
        // The recorder's own take, from its gate, while the pass records.
        recording.made(take(None, 10, Some(Ok(()))));
        recording.ended("rec", pass("p-1"));
        recording.made(take(Some(1), 20, Some(Ok(()))));
        let out = read(&mut recording, 1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0.id, "p-1");
        assert_eq!(out[0].1.as_ref().unwrap().frames, 20);
        assert!(!recording.waiting());
        // Nothing of the take made on its own is kept.
        assert!(recording.takes.is_empty());
    }

    #[test]
    fn a_pass_whose_take_will_not_come_does_not_take_another() {
        let mut recording = Recording::default();
        recording.begun("p-1", 1, None);
        recording.ended("rec", pass("p-1"));
        recording.begun("p-2", 2, None);
        recording.ended("rec", pass("p-2"));
        // The recorder was recording something else when pass 1 began.
        recording.unmade("rec", 1);
        recording.made(take(Some(2), 20, Some(Ok(()))));
        let out = read(&mut recording, 2);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].0.id, "p-1");
        assert!(out[0].1.is_err());
        assert_eq!(out[1].0.id, "p-2");
        assert_eq!(out[1].1.as_ref().unwrap().frames, 20);
    }

    #[test]
    fn a_take_of_a_pass_still_open_is_not_given_to_one_that_ended() {
        let mut recording = Recording::default();
        // Pass 1 ends with no take of its own.
        recording.begun("p-1", 1, None);
        recording.ended("rec", pass("p-1"));
        // Pass 2's take ends at the recorder's limit while pass 2 is open:
        // pass 1 gets none of it, and none of its own will come.
        recording.begun("p-2", 2, None);
        recording.made(take(Some(2), 20, Some(Ok(()))));
        let out = read(&mut recording, 1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0.id, "p-1");
        assert!(out[0].1.is_err());
        // Pass 2 gets it when it ends.
        recording.ended("rec", pass("p-2"));
        let out = read(&mut recording, 1);
        assert_eq!(out[0].0.id, "p-2");
        assert_eq!(out[0].1.as_ref().unwrap().frames, 20);
    }

    #[test]
    fn a_take_that_comes_before_its_pass_began_is_kept_for_it_and_one_for_a_gone_pass_is_not() {
        let mut recording = Recording::default();
        recording.made(take(Some(1), 10, Some(Ok(()))));
        recording.begun("p-1", 1, None);
        recording.ended("rec", pass("p-1"));
        assert_eq!(read(&mut recording, 1).len(), 1);
        // A late take of pass 1, which was paired: let go.
        recording.made(take(Some(1), 10, Some(Ok(()))));
        assert!(recording.takes.is_empty());
    }

    #[test]
    fn a_pass_takes_only_from_the_recorder_it_began_on() {
        let other = |n: u32, frames: usize| Take {
            node: "rec2".into(),
            ..take(Some(n), frames, Some(Ok(())))
        };
        let mut recording = Recording::default();
        // Its `start` reaches two recorders; `rec` is the track's. The
        // other's take comes first, before the pass is known, then after.
        recording.made(other(1, 30));
        recording.begun("p-1", 1, Some("rec".into()));
        assert_eq!(recording.recorder("p-1"), Some("rec"));
        recording.made(take(Some(1), 20, Some(Ok(()))));
        recording.made(other(1, 40));
        // The other says it made none: that is not the pass's recorder.
        recording.unmade("rec2", 1);
        recording.ended("rec", pass("p-1"));
        let out = read(&mut recording, 1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].1.as_ref().unwrap().frames, 20);
    }

    #[test]
    fn a_take_whose_file_could_not_be_kept_is_not_put_in_the_song_and_order_holds() {
        let mut recording = Recording::default();
        recording.begun("p-1", 1, None);
        recording.ended("rec", pass("p-1"));
        recording.begun("p-2", 2, None);
        recording.ended("rec", pass("p-2"));
        // The first is read on a thread; the second is known at once to
        // have no file, and still comes after it.
        recording.made(take(Some(1), 48_000 * 4, Some(Ok(()))));
        recording.made(take(Some(2), 10, Some(Err("the disk is full".into()))));
        let out = read(&mut recording, 2);
        let ids: Vec<&str> = out.iter().map(|(p, ..)| p.id.as_str()).collect();
        assert_eq!(ids, ["p-1", "p-2"]);
        assert!(out[0].1.is_ok());
        let why = out[1].1.as_ref().unwrap_err();
        assert!(why.contains("the disk is full"), "{why}");
    }
}
