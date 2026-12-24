//! Takes started by hand, on the disk as they record.
//!
//! An `audio.recorder` holds a take in memory until it ends. A set recorded
//! whole would be lost with an engine that ends before that. So what a take
//! holds is added a few times a second to a file beside the patch
//! (`<patch>.recording.<began>.<rate>.<channels>.<node>.f32`, samples as
//! 32-bit floats), written by the thread of the takes' journal
//! ([`oj_timeline::journal`]), and the file goes once the take is kept. One
//! that is there when a patch is opened is what was left of a take: it is
//! made a WAV file and kept like any other.
//!
//! A take of a timeline's pass is kept by the journal itself.

use crate::recorder::{Recorders, Take};
use oj_timeline::journal::Journal;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How often what was recorded since is added to the files.
const EVERY: Duration = Duration::from_millis(100);

/// The start of the name of each file of the patch at `patch`.
fn prefix(patch: &Path) -> String {
    let name = patch.file_name().unwrap_or_default().to_string_lossy();
    format!("{name}.recording.")
}

/// The takes being recorded by hand: their files, by recorder and which of
/// its takes it is, with how many samples each has.
#[derive(Default)]
pub struct Kept {
    files: BTreeMap<(String, u64), (PathBuf, usize)>,
    last: Option<Instant>,
}

impl Kept {
    /// Add what each recorder recorded since the last time to its file; a
    /// few times a second, or `now`. Called between blocks.
    pub fn keep(
        &mut self,
        patch: &Path,
        recorders: &Recorders,
        rate: u32,
        journal: &mut Journal,
        now: bool,
    ) {
        if !now && self.last.is_some_and(|last| last.elapsed() < EVERY) {
            return;
        }
        self.last = Some(Instant::now());
        for (node, live) in recorders.all_live() {
            if live.pass.is_some() || live.held.is_empty() {
                continue;
            }
            let key = (node.to_string(), live.count);
            let (file, done) = self.files.entry(key).or_insert_with(|| {
                let began = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis();
                let name = format!(
                    "{}{began}.{rate}.{}.{}.f32",
                    prefix(patch),
                    live.channels,
                    node.replace('/', "+")
                );
                (patch.with_file_name(name), 0)
            });
            journal.spill(file.clone(), &live.held[*done..]);
            *done = live.held.len();
        }
    }

    /// A take ended and was made: its file goes, unless the take could not
    /// be kept.
    pub fn made(&mut self, take: &Take, journal: &mut Journal) {
        if matches!(take.kept, Some(Err(_))) {
            return;
        }
        if let Some((file, _)) = self.files.remove(&(take.node.clone(), take.count)) {
            journal.remove(file);
        }
    }
}

/// Keep what is left of the takes an engine that ended was recording: what
/// to say to whoever opens the patch, as lines of the protocol. A file that
/// cannot be kept stays for the next time.
pub fn recover(patch: &Path) -> Vec<String> {
    let folder = patch.parent().filter(|p| !p.as_os_str().is_empty());
    let Ok(there) = std::fs::read_dir(folder.unwrap_or(Path::new("."))) else {
        return Vec::new();
    };
    let start = prefix(patch);
    let mut names: Vec<String> = there
        .filter_map(|file| file.ok()?.file_name().into_string().ok())
        .filter(|name| name.starts_with(&start))
        .collect();
    names.sort();
    let mut said = Vec::new();
    for name in names {
        let file = patch.with_file_name(&name);
        match of_name(&name[start.len()..]).map(|(node, channels, rate)| {
            let kept = left(patch, &file, channels, rate)?;
            Ok::<_, String>((node, kept))
        }) {
            None => {}
            Some(Ok((node, Some((hash, seconds))))) => {
                let own = node.rsplit('/').next().unwrap_or_default();
                let sound = oj_core::Const::Blob {
                    hash,
                    name: format!("{own}.wav"),
                };
                let whole = seconds as u32;
                said.push(format!(
                    "problem the recording of node '{node}' was cut short: the first {}:{:02} is kept",
                    whole / 60,
                    whole % 60
                ));
                said.push(format!("recorded {node} {sound} {seconds:.3}"));
            }
            Some(Ok((_, None))) => {}
            Some(Err(e)) => said.push(format!(
                "problem a recording that was cut short could not be kept, and stays in {}: {e}",
                file.display()
            )),
        }
    }
    said
}

/// The recorder, channels and rate that the end of a file's name says.
fn of_name(name: &str) -> Option<(String, u16, u32)> {
    let mut parts = name.strip_suffix(".f32")?.splitn(4, '.');
    parts.next()?.parse::<u128>().ok()?;
    let rate = parts.next()?.parse().ok().filter(|rate| *rate > 0)?;
    let channels = parts.next()?.parse().ok().filter(|n| *n > 0)?;
    Some((parts.next()?.replace('+', "/"), channels, rate))
}

/// Make the samples in `file` a WAV file kept beside the patch, and remove
/// it: its hash and its seconds, or `None` when it holds no whole frame.
fn left(
    patch: &Path,
    file: &Path,
    channels: u16,
    rate: u32,
) -> Result<Option<([u8; 32], f32)>, String> {
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let samples = crate::wav::whole_frames(&bytes, channels);
    let mut kept = None;
    if !samples.is_empty() {
        let wav = crate::wav::bytes(&samples, channels, rate).map_err(|e| e.to_string())?;
        let hash = crate::blobs::put_in(&crate::blobs::own_dir(patch), &wav)?;
        let frames = samples.len() / channels as usize;
        kept = Some((hash, frames as f32 / rate as f32));
    }
    std::fs::remove_file(file).map_err(|e| e.to_string())?;
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_left_of_a_take_is_kept_once_and_what_is_no_take_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("oj-kept-takes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let patch = dir.join("set.oj");
        let samples: Vec<u8> = (0..4800).flat_map(|n| (n as f32).to_le_bytes()).collect();
        // Cut in the middle of a frame, as a disk that filled up leaves it.
        let cut = &samples[..samples.len() - 6];
        std::fs::write(dir.join("set.oj.recording.17.48000.2.band+rec.f32"), cut).unwrap();
        std::fs::write(dir.join("set.oj.recording.18.48000.2.rec.f32"), "").unwrap();
        for other in [
            "set.oj.recording.txt",
            "other.oj.recording.17.48000.2.rec.f32",
        ] {
            std::fs::write(dir.join(other), "mine").unwrap();
        }
        let said = recover(&patch);
        assert_eq!(said.len(), 2, "{said:?}");
        assert!(said[0].contains("of node 'band/rec' was"), "{said:?}");
        assert!(said[1].starts_with("recorded band/rec blob:"), "{said:?}");
        assert!(said[1].ends_with(":rec.wav 0.050"), "{said:?}");
        let hash = said[1].split(':').nth(1).unwrap();
        let sound = crate::wav::read(&crate::blobs::own_dir(&patch).join(hash)).unwrap();
        assert_eq!(sound.samples.len(), 4798);
        assert_eq!(sound.samples[4797], 4797.0);
        assert!(recover(&patch).is_empty());
        assert!(dir.join("set.oj.recording.txt").exists());
        assert!(dir.join("other.oj.recording.17.48000.2.rec.f32").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
