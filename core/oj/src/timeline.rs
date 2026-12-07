//! Where `oj` meets the timeline, the first-party plugin in `oj-timeline`.
//!
//! Everything `oj` does with tracks, clips and songs goes through here: the
//! host kind `timeline.track`, the song file beside the patch, and the
//! tracks of a compiled program with the transport each one follows. The
//! sandbox runs the conductor and serve reads and writes the song; neither
//! knows what a song holds.

use oj_core::{Op, Patch, Program, Slot, NO_EVENTS};
use std::path::Path;

pub use oj_timeline::song::{check, file};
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
    let file = file(patch);
    match read_file(&file).and_then(|(_, song)| {
        check(&song).map_err(|problems| {
            let named = problems.iter().map(|p| format!("{}: {p}", file.display()));
            named.collect::<Vec<_>>()
        })?;
        Ok(song)
    }) {
        Ok(song) => (Song::from_patch(&song), Vec::new()),
        Err(problems) => (Song::default(), problems),
    }
}

/// What [`change`] made: the file's turn, still held, the text and the song
/// as written, and the ops that undo the change, last first.
pub type Changed = (crate::Turn, String, Patch, Vec<Op>);

/// Apply ops to a song file in its turn, all or none, and write it. A song
/// that was wrong before takes any op that applies, so that it can be
/// mended one op at a time; an op that makes a sound song wrong is refused.
pub fn change(file: &Path, ops: &[Op]) -> Result<Changed, Vec<String>> {
    let turn = crate::turn(file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    let (mut text, mut song) = read_file(file)?;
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
    Ok((turn, text, song, undo))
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

/// The name a pass gets in `song`: `Take <n>`, one more than the takes the
/// song names already.
pub fn take_name(song: &Patch) -> String {
    let takes = song
        .nodes
        .iter()
        .filter(|n| n.kind == "midi")
        .filter(|n| {
            n.sets.iter().any(|(port, value)| {
                port == "name" && matches!(value, oj_core::Const::Text(t) if t.starts_with("Take "))
            })
        })
        .count();
    format!("Take {}", takes + 1)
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
) -> Result<Option<Committed>, Vec<String>> {
    let (_, song) = read_file(file)?;
    let ops = pass.ops(&song, &take_name(&song));
    if ops.is_empty() {
        return Ok(None);
    }
    change(file, &ops).map(|(turn, text, song, _)| Some((turn, text, song, ops)))
}

/// A unique start for the names of the passes recorded from now on.
pub fn take_prefix() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("take{}{:03}", now.as_secs(), now.subsec_millis())
}

/// Put the passes of a take that was still being recorded when the engine
/// serving `patch` was killed into its song, from the journal it left, and
/// remove the journal. What happened, in words, one line each.
pub fn recover(patch: &Path) -> Vec<String> {
    let journal = oj_timeline::journal::file(patch);
    let text = match std::fs::read_to_string(&journal) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(e) => return vec![format!("{}: {e}", journal.display())],
    };
    let song = file(patch);
    let mut said = Vec::new();
    for pass in oj_timeline::take::recover(&text) {
        match commit(&song, &pass) {
            Ok(Some(_)) => said.push(format!(
                "a take on the track {} that was being recorded when the engine stopped was recovered into the song as {}.clip",
                pass.track, pass.id
            )),
            Ok(None) => {}
            Err(problems) => {
                // The journal stays for another try.
                said.extend(problems);
                return said;
            }
        }
    }
    if let Err(e) = std::fs::remove_file(&journal) {
        said.push(format!("{}: {e}", journal.display()));
    }
    said
}
