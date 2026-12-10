//! Where `oj` meets the timeline, the first-party plugin in `oj-timeline`.
//!
//! Everything `oj` does with tracks, clips and songs goes through here: the
//! host kind `timeline.track`, the song file beside the patch, and the
//! tracks of a compiled program with the transport each one follows. The
//! sandbox runs the conductor and serve reads and writes the song; neither
//! knows what a song holds.

use oj_core::{Op, Patch, Program, Slot, NO_EVENTS};
use oj_timeline::take::Kept;
use std::path::Path;

pub use oj_timeline::song::{check, file, Lane, Target};
pub use oj_timeline::{Conductor, Song, KIND, TRACK_KIND};

/// A song file as it holds it now, parsed and not checked, so that an op
/// can mend it. A file that is not there is an empty song.
pub fn read_file(file: &Path) -> Result<(String, Patch), Vec<String>> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(vec![format!("{}: {e}", file.display())]),
    };
    let song = Patch::parse(&text).map_err(|errors| {
        let named = errors.iter().map(|e| format!("{}: {e}", file.display()));
        named.collect::<Vec<_>>()
    })?;
    Ok((text, song))
}

/// The song of the patch at `patch`, as the timeline plays it, with the
/// problems that kept it from being read. A song that cannot be read plays
/// nothing; a patch with no song file has an empty song.
pub fn load(patch: &Path) -> (Song, Vec<String>) {
    let (song, problems) = load_file(patch);
    (Song::from_patch(&song), problems)
}

/// The song file of the patch at `patch`, read and checked, with the
/// problems that kept it from being read: a song that cannot be read is
/// empty, as is one with no file.
pub fn load_file(patch: &Path) -> (Patch, Vec<String>) {
    let file = file(patch);
    match read_file(&file).and_then(|(_, song)| {
        check(&song).map_err(|problems| {
            let named = problems.iter().map(|p| format!("{}: {p}", file.display()));
            named.collect::<Vec<_>>()
        })?;
        Ok(song)
    }) {
        Ok(song) => (song, Vec::new()),
        Err(problems) => (Patch::default(), problems),
    }
}

/// [`load_file`] for the text of the song file of the patch at `patch`,
/// as a served patch holds it.
pub fn load_text(patch: &Path, text: &str) -> (Patch, Vec<String>) {
    let name = file(patch).display().to_string();
    match oj_timeline::song::read(&name, text) {
        Ok(song) => (song, Vec::new()),
        Err(problems) => (Patch::default(), problems),
    }
}

/// Where a song ends, in beats: the end of its last clip, muted ones too,
/// as the old app's export measured it. `None` for a song with no clip.
pub fn end(song: &Patch) -> Option<f64> {
    let ppq = song
        .nodes
        .iter()
        .find(|n| n.kind == "song")
        .and_then(|n| number(n, "ppq"))
        .unwrap_or(oj_timeline::song::PPQ)
        .max(1.0);
    song.nodes
        .iter()
        .filter(|n| n.kind == "clip")
        .map(|clip| {
            let at = number(clip, "at").unwrap_or(0.0);
            let len = number(clip, "len").unwrap_or(3840.0).max(0.0);
            (at + len) / ppq
        })
        .reduce(f64::max)
}

/// The constant a song node sets on `port`, as a number.
fn number(node: &oj_core::Node, port: &str) -> Option<f64> {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    set.and_then(|(_, value)| value.number()).map(f64::from)
}

/// What [`change`] made: the file's turn, still held, the text and the song
/// as written, and the ops that undo the change, last first.
pub type Changed = (crate::Turn, String, Patch, Vec<Op>);

/// Apply ops to a song file in its turn, all or none, and write it. A song
/// that was wrong before takes any op that applies, so that it can be
/// mended one op at a time; an op that makes a sound song wrong is refused.
pub fn change(file: &Path, ops: &[Op]) -> Result<Changed, Vec<String>> {
    let turn = crate::turn(file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    let (text, song) = read_file(file)?;
    let (text, song, undo) = apply(file, text, song, ops)?;
    Ok((turn, text, song, undo))
}

/// Apply the ops `build` makes of the song as it is in the file's turn, so
/// that what they say (its ticks, its layers, what it has already) is the
/// song they change: what [`commit`] made, or nothing when they are none.
/// The turn is `turn` when one is held already, or waited for.
pub fn change_with(
    file: &Path,
    turn: Option<crate::Turn>,
    build: impl FnOnce(&Patch) -> Result<Vec<Op>, Vec<String>>,
) -> Result<Option<Committed>, Vec<String>> {
    let turn = match turn {
        Some(turn) => turn,
        None => crate::turn(file).map_err(|e| vec![format!("{}: {e}", file.display())])?,
    };
    let (text, song) = read_file(file)?;
    let ops = build(&song)?;
    if ops.is_empty() {
        return Ok(None);
    }
    let (text, song, _) = apply(file, text, song, &ops)?;
    Ok(Some((turn, text, song, ops)))
}

/// Apply ops to a song read from `file` and write it, in its turn.
fn apply(
    file: &Path,
    mut text: String,
    mut song: Patch,
    ops: &[Op],
) -> Result<(String, Patch, Vec<Op>), Vec<String>> {
    let was_wrong = check(&song).is_err();
    let mut undo = Vec::new();
    for op in ops {
        let back = song.apply(op).map_err(|e| vec![e.to_string()])?;
        undo.splice(0..0, back);
    }
    if let Err(problems) = check(&song) {
        if !was_wrong {
            return Err(problems);
        }
    }
    for op in ops {
        crate::add_op(&mut text, op);
    }
    crate::replace(file, &text).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    Ok((text, song, undo))
}

/// The `timeline.track` nodes of a program, each with the transport it
/// follows, and whether its `notes` output leads anywhere. `is_track` and
/// `is_transport` say which kinds of the program those are, by index.
///
/// A track follows the transport whose `beat` its `clock` input reads: the
/// wire the patch has, or the one the compiler implies when the patch has
/// one transport. A track that reads no transport plays nothing.
pub fn tracks(
    program: &Program,
    is_track: &dyn Fn(u32) -> bool,
    is_transport: &dyn Fn(u32) -> bool,
) -> Vec<(String, Option<String>, bool)> {
    let read = |slot: Slot| {
        slot != Slot::Event(NO_EVENTS)
            && program
                .all_steps()
                .any(|step| step.ins.iter().any(|input| input.slot == slot))
    };
    program
        .all_steps()
        .filter(|step| is_track(step.kind))
        .map(|step| {
            let clock = step.ins.first().map(|input| input.slot);
            let transport = program
                .all_steps()
                .filter(|t| is_transport(t.kind))
                .find(|t| {
                    clock.is_some_and(|c| c != Slot::Event(NO_EVENTS))
                        && t.outs.first().copied() == clock
                })
                .map(|t| program.nodes[t.node as usize].clone());
            let connected = step.outs.first().is_some_and(|&out| read(out));
            (
                program.nodes[step.node as usize].clone(),
                transport,
                connected,
            )
        })
        .collect()
}

/// The inputs that the `notes` output of the track node `track` leads to,
/// each as the node, its kind and the input's place among its kind's
/// inputs. Empty when the node is not there or leads nowhere.
pub fn feeds(program: &Program, track: &str) -> Vec<(String, String, usize)> {
    let Some(out) = program
        .all_steps()
        .find(|step| program.nodes[step.node as usize] == track)
        .and_then(|step| step.outs.first().copied())
    else {
        return Vec::new();
    };
    if out == Slot::Event(NO_EVENTS) {
        return Vec::new();
    }
    let mut feeds = Vec::new();
    for step in program.all_steps() {
        for (at, input) in step.ins.iter().enumerate() {
            if input.slot == out {
                feeds.push((
                    program.nodes[step.node as usize].clone(),
                    program.kinds[step.kind as usize].clone(),
                    at,
                ));
            }
        }
    }
    feeds
}

/// What `oj check` notes of the lanes of `song` against `patch`: a lane
/// whose target is no number value input of the patch moves nothing, and
/// one whose input is wired is not heard, since the wire wins.
pub fn lane_notes(patch: &Patch, kinds: &oj_core::Kinds, song: &Patch) -> Vec<String> {
    let mut notes = Vec::new();
    for lane in song.nodes.iter().filter(|n| n.kind == "automation") {
        let target = lane.sets.iter().rev().find(|(port, _)| port == "target");
        let Some((_, oj_core::Const::Text(target))) = target else {
            continue;
        };
        let Ok(Some(Target::Input(target))) = Target::parse(target) else {
            continue;
        };
        let (node, port) = target.rsplit_once('.').unwrap_or((target.as_str(), ""));
        let kind = (patch.nodes.iter().find(|n| n.id == node)).and_then(|n| kinds.get(&n.kind));
        let spec = kind.and_then(|kind| kind.ins.iter().find(|p| p.name == port));
        let number = spec.is_some_and(|p| p.flow == oj_core::Flow::Value && p.ty == "number");
        if kind.is_some_and(|kind| kind.patch.is_some()) {
            // A kind made of a patch plays as the nodes inside it, and a lane
            // moves only an input of one that runs.
            notes.push(format!(
                "note: lane {} moves {target}, an input of a group: a lane cannot move one yet, it moves nothing",
                lane.id
            ));
        } else if !number {
            notes.push(format!(
                "note: lane {} moves {target}, which is no number value input of the patch: it moves nothing",
                lane.id
            ));
        } else if patch.wires.iter().any(|w| w.to.to_string() == target) {
            notes.push(format!(
                "note: lane {} moves {target}, which is wired: the wire wins and the lane is not heard",
                lane.id
            ));
        }
    }
    notes
}

/// The name a pass gets in `song`: `Take <n>`, one more than the highest
/// take its sources and clips are named after.
pub fn take_name(song: &Patch) -> String {
    let most = song
        .nodes
        .iter()
        .filter(|n| matches!(n.kind.as_str(), "midi" | "audio" | "clip"))
        .flat_map(|n| n.sets.iter())
        .filter_map(|(port, value)| match value {
            oj_core::Const::Text(t) if port == "name" => {
                t.strip_prefix("Take ")?.parse::<u32>().ok()
            }
            _ => None,
        })
        .max()
        .unwrap_or(0);
    format!("Take {}", most + 1)
}

/// What the song says of a recorded sound: its bytes, a WAV file named by
/// `hash`, read for their length, rate, channels and picture.
pub fn kept(hash: [u8; 32], file_name: &str, bytes: &[u8]) -> Result<Kept, String> {
    let sound = crate::wav::parse(bytes)?;
    let channels = sound.channels.max(1);
    Ok(Kept {
        hash,
        file_name: file_name.to_string(),
        frames: (sound.samples.len() / channels) as u64,
        rate: sound.rate,
        channels: channels as u16,
        peaks: oj_timeline::take::peaks(&sound.samples, channels),
    })
}

/// A sound a song plays, decoded from its bytes for the conductor.
pub fn decode(bytes: &[u8]) -> Result<oj_timeline::conduct::Sound, String> {
    let sound = crate::wav::parse(bytes)?;
    Ok(oj_timeline::conduct::Sound {
        channels: sound.channels.clamp(1, 2),
        samples: match sound.channels {
            1 | 2 => sound.samples.into(),
            // More than two channels: the first two are played.
            n => (sound.samples.chunks(n))
                .flat_map(|frame| [frame[0], frame[1]])
                .collect::<Vec<f32>>()
                .into(),
        },
        rate: sound.rate as f32,
    })
}

/// Give the conductor the sounds its song plays that it lacks, read from
/// `store`: what could not be read, in words.
pub fn give_sounds(conductor: &mut Conductor, store: &mut crate::blobs::Store) -> Vec<String> {
    let mut problems = Vec::new();
    for hash in conductor.sounds_wanted() {
        match store
            .get(&hash)
            .map_err(|lack| match lack {
                crate::blobs::Lack::Missing => "its bytes are not here".to_string(),
                crate::blobs::Lack::Damaged(file) => format!("{} is damaged", file.display()),
            })
            .and_then(|b| decode(&b))
        {
            Ok(sound) => conductor.give_sound(hash, sound),
            Err(why) => problems.push(format!(
                "the song plays blob:{}, which cannot be played: {why}",
                crate::hash::hex(&hash)
            )),
        }
    }
    problems
}

/// Put the sound a recorder recorded for a pass into the song file, as
/// [`commit`] does a pass's notes, once its bytes are in `blobs`: a song
/// never names a sound that is not there. `oj blob gc` takes the song's
/// turn too, and may have taken away bytes kept before this turn that no
/// song named yet: `bytes`, when given, are kept again here, in the turn
/// that names them.
pub fn commit_sound(
    file: &Path,
    blobs: &Path,
    pass: &oj_timeline::take::Pass,
    kept: &Kept,
    bytes: Option<&[u8]>,
    turn: Option<crate::Turn>,
) -> Result<Option<Committed>, Vec<String>> {
    change_with(file, turn, |song| {
        let ops = pass.sound_ops(song, &take_name(song), kept);
        let stored = blobs.join(crate::hash::hex(&kept.hash));
        if !ops.is_empty() && !stored.is_file() {
            let put = bytes.map(|bytes| crate::blobs::put_in(blobs, bytes));
            match put {
                Some(Ok(hash)) if hash == kept.hash => {}
                Some(Err(why)) => return Err(vec![why]),
                _ => return Err(vec![format!("its sound is not in {}", blobs.display())]),
            }
        }
        Ok(ops)
    })
}

/// What [`commit`] made: the file's turn, still held, the text and the
/// song as written, and the ops that made the pass.
pub type Committed = (crate::Turn, String, Patch, Vec<Op>);

/// Put a pass that ended into the song file: the song as written then and
/// the ops that did it, or nothing when the pass makes nothing (no note,
/// or in the song already).
pub fn commit(
    file: &Path,
    pass: &oj_timeline::take::Pass,
    turn: Option<crate::Turn>,
) -> Result<Option<Committed>, Vec<String>> {
    change_with(file, turn, |song| Ok(pass.ops(song, &take_name(song))))
}

/// A unique start for the names of the passes recorded from now on.
pub fn take_prefix() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("take{}{:03}", now.as_secs(), now.subsec_millis())
}

/// What [`recover`] did: what happened, in words, one line each, and
/// whether the journal is gone. One that stays is for another try, and is
/// kept until then.
pub struct Recovered {
    /// What happened.
    pub said: Vec<String>,
    /// Whether every pass it held is in the song, and it is gone.
    pub done: bool,
}

/// Put the passes of a take that was still being recorded when the engine
/// serving `patch` was killed into its song, from the journal it left, and
/// remove the journal and what was kept beside it. Whatever cannot be put
/// in the song leaves all of it for another try.
pub fn recover(patch: &Path) -> Recovered {
    let journal = oj_timeline::journal::file(patch);
    let text = match std::fs::read_to_string(&journal) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Recovered {
                said: Vec::new(),
                done: true,
            }
        }
        Err(e) => {
            return Recovered {
                said: vec![format!("{}: {e}", journal.display())],
                done: false,
            }
        }
    };
    // What is put in the song now is said so in the journal when it stays,
    // so that another try does not put it there again after someone took it
    // away.
    let in_song = std::cell::RefCell::new(Vec::new());
    let kept_for_later = |mut said: Vec<String>| {
        if let Err(e) = oj_timeline::journal::add(&journal, &in_song.borrow()) {
            said.push(format!("{}: {e}", journal.display()));
        }
        said.push(format!(
            "{} and what is kept beside it stay for another try",
            journal.display()
        ));
        Recovered { said, done: false }
    };
    let blobs = crate::blobs::own_dir(patch);
    let song = file(patch);
    let mut said = Vec::new();
    let mut spills = Vec::new();
    let wavs = oj_timeline::take::wavs(&text);
    for pass in oj_timeline::take::recover(&text) {
        let notes = commit(&song, &pass, None);
        if notes.is_ok() {
            in_song
                .borrow_mut()
                .push(oj_timeline::take::kept_line(&pass.id, false));
        }
        let mut committed = notes.map(|made| made.map(|_| format!("{}.clip", pass.id)));
        // Its sound: the whole take, when it was made and is still there,
        // or what was kept of it beside the journal as it recorded.
        let whole = wavs.get(&pass.id).and_then(|(hash, name)| {
            let bytes = std::fs::read(blobs.join(crate::hash::hex(hash))).ok()?;
            let kept = (crate::hash::of(&bytes) == *hash)
                .then(|| kept(*hash, name, &bytes).ok())
                .flatten()?;
            Some((kept, bytes))
        });
        let spill = oj_timeline::journal::spill_file(&journal, &pass.id);
        if pass.sound.is_some() || whole.is_some() {
            spills.push(spill.clone());
        }
        let found = match (whole, &pass.sound) {
            (Some(whole), _) => Ok(Some(whole)),
            (None, Some(recorded)) => recover_sound(patch, &spill, recorded),
            (None, None) => Ok(None),
        };
        match found {
            Ok(Some((kept, wav))) => {
                let sound = commit_sound(&song, &blobs, &pass, &kept, Some(&wav), None);
                if sound.is_ok() {
                    in_song
                        .borrow_mut()
                        .push(oj_timeline::take::kept_line(&pass.id, true));
                }
                committed = match (committed, sound) {
                    (Err(e), _) | (_, Err(e)) => Err(e),
                    (Ok(_), Ok(Some(_))) => Ok(Some(pass.sound_clip())),
                    (made, Ok(None)) => made,
                };
            }
            Ok(None) => {}
            Err(why) => {
                said.push(format!(
                    "the sound of a take on the track {} could not be recovered: {why}",
                    pass.track
                ));
                return kept_for_later(said);
            }
        }
        match committed {
            Ok(Some(clip)) => said.push(format!(
                "a take on the track {} that was being recorded when the engine stopped was recovered into the song as {clip}",
                pass.track
            )),
            Ok(None) => {}
            Err(problems) => {
                said.extend(problems);
                return kept_for_later(said);
            }
        }
    }
    // The journal goes last: a spill without it is never read again, so
    // one whose removal fails is said, and the journal kept for its sake.
    for spill in spills {
        match std::fs::remove_file(&spill) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                said.push(format!("{}: {e}", spill.display()));
                return kept_for_later(said);
            }
            _ => {}
        }
    }
    let done = match std::fs::remove_file(&journal) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
        Err(e) => {
            said.push(format!("{}: {e}", journal.display()));
            // It is read again next time: what is in the song now is not
            // put there again, after someone took it away.
            if let Err(e) = oj_timeline::journal::add(&journal, &in_song.borrow()) {
                said.push(format!("{}: {e}", journal.display()));
            }
            false
        }
    };
    Recovered { said, done }
}

/// The sound kept beside a journal for a pass, made a WAV file and kept
/// beside the patch: what the song says of it and the WAV file's bytes, or
/// nothing when none was kept.
fn recover_sound(
    patch: &Path,
    spill: &Path,
    recorded: &oj_timeline::take::Recorded,
) -> Result<Option<(Kept, Vec<u8>)>, String> {
    let bytes = match std::fs::read(spill) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", spill.display())),
    };
    let channels = recorded.channels.max(1);
    let whole = bytes.len() / (4 * channels as usize) * channels as usize;
    if whole == 0 {
        return Ok(None);
    }
    let samples: Vec<f32> = (bytes.as_chunks::<4>().0.iter().take(whole))
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let wav = crate::wav::bytes(&samples, channels, recorded.rate).map_err(|e| e.to_string())?;
    let hash = crate::blobs::put_in(&crate::blobs::own_dir(patch), &wav)?;
    let own = recorded.recorder.rsplit('/').next().unwrap_or_default();
    let kept = kept(hash, &format!("{own}.wav"), &wav)?;
    Ok(Some((kept, wav)))
}
