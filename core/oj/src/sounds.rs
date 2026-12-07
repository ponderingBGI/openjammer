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
//! is made on the recorder's own thread, and may come first); the two are
//! paired in the order they came, and the take is read for what the song
//! says of it on a thread, then put in the song. While a pass records, what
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

/// A pass whose sound is being kept beside the journal as it records.
#[derive(Debug)]
struct Spill {
    pass: String,
    /// The recorder's take, by its count.
    take: u64,
    /// Samples kept so far.
    done: usize,
}

/// Passes recorded as sound and the recorders' takes, paired.
#[derive(Default)]
pub struct Recording {
    /// Passes that ended, waiting for their take, by recorder.
    passes: BTreeMap<String, VecDeque<Pass>>,
    /// Takes made before their pass was read, by recorder.
    takes: BTreeMap<String, VecDeque<Take>>,
    /// The passes being kept beside the journal, by track.
    spilling: BTreeMap<String, Spill>,
    /// Pairs being read for what the song says of them.
    reading: usize,
    read: Option<(Sender<Read>, Receiver<Read>)>,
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
        self.reading > 0 || self.passes.values().any(|q| !q.is_empty())
    }

    /// Whether takes are being read for what the song says of them.
    pub fn reading(&self) -> bool {
        self.reading > 0
    }

    /// A pass recorded as sound by `recorder` ended.
    pub fn ended(&mut self, recorder: &str, pass: Pass) {
        let queue = self.passes.entry(recorder.to_string()).or_default();
        queue.push_back(pass);
    }

    /// A take of a recorder that records a track was made.
    pub fn made(&mut self, take: Take) {
        let queue = self.takes.entry(take.node.clone()).or_default();
        queue.push_back(take);
    }

    /// Pair the passes and takes that are both here, oldest first, and read
    /// each take on a thread of its own for what the song says of it.
    pub fn pair(&mut self) {
        for (recorder, passes) in &mut self.passes {
            let Some(takes) = self.takes.get_mut(recorder) else {
                continue;
            };
            while !passes.is_empty() && !takes.is_empty() {
                let (Some(pass), Some(take)) = (passes.pop_front(), takes.pop_front()) else {
                    break;
                };
                let (tx, _) = self.read.get_or_insert_with(mpsc::channel);
                let tx = tx.clone();
                let started = std::thread::Builder::new()
                    .name("oj sound take".into())
                    .spawn(move || {
                        let file = take.constant();
                        let name = match &file {
                            oj_core::Const::Blob { name, .. } => name.clone(),
                            _ => String::new(),
                        };
                        let kept = crate::timeline::kept(take.hash, &name, &take.bytes);
                        let _ = tx.send((pass, kept));
                    });
                if started.is_ok() {
                    self.reading += 1;
                }
            }
        }
    }

    /// Pair and read at once, as a service that stops does: the takes
    /// paired, with what the song says of each.
    pub fn pair_now(&mut self) -> Vec<(Pass, Result<Kept, String>)> {
        let mut out = Vec::new();
        for (recorder, passes) in &mut self.passes {
            let Some(takes) = self.takes.get_mut(recorder) else {
                continue;
            };
            while let (Some(_), Some(_)) = (passes.front(), takes.front()) {
                let (Some(pass), Some(take)) = (passes.pop_front(), takes.pop_front()) else {
                    break;
                };
                let name = match take.constant() {
                    oj_core::Const::Blob { name, .. } => name,
                    _ => String::new(),
                };
                out.push((pass, crate::timeline::kept(take.hash, &name, &take.bytes)));
            }
        }
        out
    }

    /// The pairs read since this was last asked.
    pub fn read(&mut self) -> Vec<(Pass, Result<Kept, String>)> {
        let Some((_, rx)) = &self.read else {
            return Vec::new();
        };
        let out: Vec<_> = rx.try_iter().collect();
        self.reading -= out.len();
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
