//! Where `oj` meets the timeline, the first-party plugin in `oj-timeline`.
//!
//! Everything `oj` does with tracks, clips and songs goes through here: the
//! host kind `timeline.track`, the song file beside the patch, and the
//! tracks of a compiled program with the transport each one follows. The
//! sandbox runs the conductor and serve reads and writes the song; neither
//! knows what a song holds.

use oj_core::{Op, Patch};
use oj_timeline::take::Kept;
use std::path::Path;

pub use oj_timeline::host::{decode, end, followed, kept, take_name, tracks};
pub use oj_timeline::song::{check, file, Lane, Target};
pub use oj_timeline::{Conductor, Song, KIND, TRACK_KIND};

/// A song file as it holds it now, parsed and not checked, so that an op
/// can mend it. A file that is not there is an empty song.
pub fn read_file(file: &Path) -> Result<(String, Patch), Vec<String>> {
    let text = read_text(file)?;
    let song = parse(file, &text)?;
    Ok((text, song))
}

fn read_text(file: &Path) -> Result<String, Vec<String>> {
    match std::fs::read_to_string(file) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(vec![format!("{}: {e}", file.display())]),
    }
}

fn parse(file: &Path, text: &str) -> Result<Patch, Vec<String>> {
    Patch::parse(text).map_err(|errors| {
        let named = errors.iter().map(|e| format!("{}: {e}", file.display()));
        named.collect()
    })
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

/// A song file as [`change`] wrote it last, and whether its song is sound.
pub struct Written {
    /// What the file reads.
    pub text: String,
    /// The song that text is.
    pub song: Patch,
    sound: bool,
}

/// What [`change`] made: the file's turn, still held, the file as written,
/// and what the change did ([`oj_timeline::host::Changed`]): the ops that
/// undo it, last first, and the nodes it touched.
pub type Changed = (crate::Turn, Written, oj_timeline::host::Changed);

/// Apply ops to a song file in its turn, all or none, and write it. A song
/// that was wrong before takes any op that applies, so that it can be
/// mended one op at a time; an op that makes a sound song wrong is refused,
/// and when there are several, which one is said.
///
/// `last` is what the change before gave. While the file still reads as that
/// left it, a long song is not parsed and checked whole for each op.
pub fn change(file: &Path, last: Option<Written>, ops: &[Op]) -> Result<Changed, Vec<String>> {
    let turn = crate::turn(file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    let text = read_text(file)?;
    let mut now = match last {
        Some(last) if last.text == text => last,
        _ => {
            let song = parse(file, &text)?;
            let sound = check(&song).is_ok();
            Written { text, song, sound }
        }
    };
    let changed = oj_timeline::host::change_known(&mut now.song, ops, now.sound)?;
    now.sound = changed.sound;
    write(file, &mut now.text, ops)?;
    Ok((turn, now, changed))
}

/// Add ops to a song file's text and write it.
fn write(file: &Path, text: &mut String, ops: &[Op]) -> Result<(), Vec<String>> {
    crate::add_ops(text, ops);
    crate::replace(file, text).map_err(|e| vec![format!("{}: {e}", file.display())])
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

/// Apply ops to a song read from `file` and write it, in its turn, as
/// [`oj_timeline::host::change`] applies them.
fn apply(
    file: &Path,
    mut text: String,
    mut song: Patch,
    ops: &[Op],
) -> Result<(String, Patch, Vec<Op>), Vec<String>> {
    let undo = oj_timeline::host::change(&mut song, ops)?;
    write(file, &mut text, ops)?;
    Ok((text, song, undo))
}

/// What `oj check` notes of the lanes of `song` against `patch`: a lane
/// whose target is no number value input of the patch moves nothing, and
/// one whose input is wired is not heard, since the wire wins. So of a clip
/// that goes `through` what is no effect of the patch, or one it has on.
pub fn lane_notes(patch: &Patch, kinds: &oj_core::Kinds, song: &Patch) -> Vec<String> {
    let mut notes = Vec::new();
    // A hand on a device, and what only moves an input around where it is,
    // unless that says where it is too and is no hand.
    let shares = |from: &oj_core::PortRef| {
        let by_hand = |from: &oj_core::PortRef| {
            let source = patch.nodes.iter().find(|n| n.id == from.node);
            source.is_some_and(|n| oj_notes::by_hand(&n.kind, &from.port))
        };
        let source = patch.nodes.iter().find(|n| n.id == from.node);
        let kind = source.and_then(|n| kinds.get(&n.kind));
        by_hand(from)
            || kind.is_some_and(|kind| {
                let moves = |out: &oj_core::PortSpec| out.offset && out.name == from.port;
                let mut holds = patch.wires.iter().filter(|wire| {
                    let own = |port: &oj_core::PortSpec| port.own && port.name == wire.to.port;
                    wire.to.node == from.node && kind.ins.iter().any(own)
                });
                kind.outs.iter().any(moves) && holds.all(|wire| by_hand(&wire.from))
            })
    };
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
        if !number {
            notes.push(format!(
                "note: lane {} moves {target}, which is no number value input of the patch: it moves nothing",
                lane.id
            ));
        } else if (patch.wires.iter()).any(|w| w.to.to_string() == target && !shares(&w.from)) {
            notes.push(format!(
                "note: lane {} moves {target}, which is wired: the wire wins and the lane is not heard",
                lane.id
            ));
        }
    }
    for clip in song.nodes.iter().filter(|n| n.kind == "clip") {
        let through = clip.sets.iter().rev().find(|(port, _)| port == "through");
        let Some((_, oj_core::Const::Text(through))) = through else {
            continue;
        };
        for effect in through.split_whitespace() {
            let node = patch.nodes.iter().find(|n| n.id == effect);
            let set = node.and_then(|n| n.sets.iter().rev().find(|(port, _)| port == oj_core::ON));
            let is_effect = node
                .and_then(|n| kinds.get(&n.kind))
                .is_some_and(|k| k.is_effect());
            if !is_effect {
                notes.push(format!(
                    "note: clip {} goes through {effect}, which is no effect of the patch",
                    clip.id
                ));
            } else if set.and_then(|(_, value)| value.number()) != Some(0.0) {
                notes.push(format!(
                    "note: clip {} goes through {effect}, which is on all the time: `set {effect}.on 0` leaves it to the clips",
                    clip.id
                ));
            }
        }
    }
    notes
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
    let samples = crate::wav::whole_frames(&bytes, channels);
    if samples.is_empty() {
        return Ok(None);
    }
    let wav = crate::wav::bytes(&samples, channels, recorded.rate).map_err(|e| e.to_string())?;
    let hash = crate::blobs::put_in(&crate::blobs::own_dir(patch), &wav)?;
    let own = recorded.recorder.rsplit('/').next().unwrap_or_default();
    let kept = kept(hash, &format!("{own}.wav"), &wav)?;
    Ok(Some((kept, wav)))
}
