//! Takes: what a recording track put down, made into the song.
//!
//! The conductor puts down [`Mark`]s while it records; a host reads them
//! between blocks and hands them to [`Takes`], which pairs the keys into
//! notes and, when a pass ends, gives it as a [`Pass`]: a `midi` source of
//! its notes and a clip of it on the track, as song ops. A pass with no
//! note is let go. A pass recorded over clips of its track goes on the
//! layer above the highest of them, so it is the one heard there.
//!
//! Every mark is also a line of the take's journal (see [`crate::journal`]),
//! written beside the song as it comes, so that a take still recording when
//! the engine is killed is not lost: [`recover`] reads the journal back and
//! ends each pass that had not ended where its last mark was. A pass is
//! named once, when it begins, and that name is the id of its nodes in the
//! song, so a pass the song holds already is not made twice.
//!
//! A track whose `start` and `stop` lead to an `audio.recorder` records its
//! sound too. The host says so in the journal (`sound` line) and keeps the
//! sound beside it ([`crate::journal::spill_file`]); when the recorder's
//! take is made, [`Pass::sound_ops`] puts it in the song: an `audio` source
//! named by the hash of its bytes, and a clip of it where the pass lay.

use crate::conduct::Mark;
use crate::song::STRIPS;
use oj_core::order::sort_by;
use oj_core::{Const, Op, Patch};
use std::collections::BTreeMap;

/// A pass that ended: what one track recorded from one beat to another.
#[derive(Debug, Clone, PartialEq)]
pub struct Pass {
    /// The track's id.
    pub track: String,
    /// The name of the pass: the id of its source in the song, and with
    /// `.clip` that of its clip.
    pub id: String,
    /// Where it begins and ends, in beats.
    pub from: f64,
    /// Where it ends.
    pub to: f64,
    /// Its notes: start and end in beats, key, velocity from 0 to 1.
    pub notes: Vec<(f64, f64, u8, f32)>,
    /// Where each of [`STRIPS`] went, from the beat it was there on.
    pub strips: [Vec<(f64, f32)>; STRIPS.len()],
    /// The recorder that recorded its sound, if one did.
    pub sound: Option<Recorded>,
}

/// The recorder of a pass's sound, as the journal says it.
#[derive(Debug, Clone, PartialEq)]
pub struct Recorded {
    /// The `audio.recorder` node.
    pub recorder: String,
    /// Samples a frame.
    pub channels: u16,
    /// Frames a second.
    pub rate: u32,
}

/// A recorded sound, kept: what the song says of it.
#[derive(Debug, Clone, PartialEq)]
pub struct Kept {
    /// The SHA-256 of its bytes, a WAV file.
    pub hash: [u8; 32],
    /// The name the `blob:` constant gives it.
    pub file_name: String,
    /// How long it is, in frames.
    pub frames: u64,
    /// Frames a second.
    pub rate: u32,
    /// Samples a frame.
    pub channels: u16,
    /// Its picture: see [`peaks`].
    pub peaks: String,
}

/// How many peaks [`peaks`] gives.
pub const PEAKS: usize = 256;

/// A picture of a sound, for a page to draw: for each of [`PEAKS`] equal
/// parts of it, the loudest sample of any channel there that plays (the
/// first two, as [`crate::host::decode`] plays them), from 0 to 255, in
/// two hex digits. A long sound is read a sample in a few.
pub fn peaks(samples: &[f32], channels: usize) -> String {
    let channels = channels.max(1);
    let frames = samples.len() / channels;
    let step = (frames / 1_000_000).max(1);
    let mut out = String::with_capacity(PEAKS * 2);
    for part in 0..PEAKS {
        let (from, to) = (part * frames / PEAKS, (part + 1) * frames / PEAKS);
        let mut most = 0.0f32;
        for frame in (from..to.max(from + 1).min(frames)).step_by(step) {
            for channel in 0..channels.min(2) {
                most = most.max(samples[frame * channels + channel].abs());
            }
        }
        let byte = (most.clamp(0.0, 1.0) * 255.0).round() as u8;
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// A pass being recorded.
#[derive(Debug, Clone)]
struct Open {
    id: String,
    from: f64,
    /// The keys that are down, with where and how hard each went down.
    down: BTreeMap<u8, (f64, f32)>,
    notes: Vec<(f64, f64, u8, f32)>,
    strips: [Vec<(f64, f32)>; STRIPS.len()],
    /// The furthest beat a mark was put down at.
    last: f64,
    sound: Option<Recorded>,
}

/// The passes being recorded, by track.
#[derive(Debug, Clone, Default)]
pub struct Takes {
    /// Names passes: `<prefix>-<n>`.
    prefix: String,
    count: u32,
    open: BTreeMap<String, Open>,
}

impl Takes {
    /// Takes whose passes are named from `prefix` on: one that no song
    /// has yet, such as one made of the time.
    pub fn new(prefix: &str) -> Takes {
        Takes {
            prefix: prefix.to_string(),
            count: 0,
            open: BTreeMap::new(),
        }
    }

    /// Whether a pass is being recorded.
    pub fn busy(&self) -> bool {
        !self.open.is_empty()
    }

    /// How many passes are being recorded.
    pub fn open(&self) -> usize {
        self.open.len()
    }

    /// The name of the pass `track` is recording, if it is recording one.
    pub fn open_id(&self, track: &str) -> Option<&str> {
        self.open.get(track).map(|o| o.id.as_str())
    }

    /// The pass `track` is recording is recorded as sound by `recorder` too:
    /// the line of the journal that says so.
    pub fn sound(&mut self, track: &str, recorded: Recorded) -> Option<String> {
        let open = self.open.get_mut(track)?;
        let line = format!(
            "sound {track} {} {} {}",
            recorded.recorder, recorded.channels, recorded.rate
        );
        open.sound = Some(recorded);
        Some(line)
    }

    /// Take a mark of `track`: the line of the journal it makes, and the
    /// pass it ended, if it ended one.
    pub fn take(&mut self, track: &str, mark: Mark) -> (String, Option<Pass>) {
        match mark {
            Mark::Begin { beat, .. } => {
                self.count += 1;
                let id = format!("{}-{}", self.prefix, self.count);
                let line = format!("begin {track} {id} {beat}");
                // A pass that had not ended ends where the new one begins.
                let ended = self.end(track, beat);
                self.begin(track, &id, beat);
                (line, ended)
            }
            Mark::On {
                beat,
                key,
                velocity,
            } => {
                self.on(track, beat, key, velocity);
                (format!("on {track} {beat} {key} {velocity}"), None)
            }
            Mark::Off { beat, key } => {
                self.off(track, beat, key);
                (format!("off {track} {beat} {key}"), None)
            }
            Mark::Strip { beat, strip, value } => {
                self.strip(track, beat, strip, value);
                let (name, ..) = STRIPS[strip as usize];
                (format!("{name} {track} {beat} {value}"), None)
            }
            Mark::End { beat } => (format!("end {track} {beat}"), self.end(track, beat)),
        }
    }

    fn begin(&mut self, track: &str, id: &str, beat: f64) {
        let open = Open {
            id: id.to_string(),
            from: beat,
            down: BTreeMap::new(),
            notes: Vec::new(),
            strips: Default::default(),
            last: beat,
            sound: None,
        };
        self.open.insert(track.to_string(), open);
    }

    fn on(&mut self, track: &str, beat: f64, key: u8, velocity: f32) {
        let Some(open) = self.open.get_mut(track) else {
            return;
        };
        open.last = open.last.max(beat);
        // A key that goes down again while down ends the note it was in.
        if let Some((on, v)) = open.down.remove(&key) {
            open.notes.push((on, beat, key, v));
        }
        open.down.insert(key, (beat, velocity));
    }

    fn off(&mut self, track: &str, beat: f64, key: u8) {
        let Some(open) = self.open.get_mut(track) else {
            return;
        };
        open.last = open.last.max(beat);
        // A key that went down before the pass began has no note in it.
        if let Some((on, v)) = open.down.remove(&key) {
            open.notes.push((on, beat, key, v));
        }
    }

    fn strip(&mut self, track: &str, beat: f64, strip: u8, value: f32) {
        if let Some(open) = self.open.get_mut(track) {
            open.last = open.last.max(beat);
            open.strips[strip as usize].push((beat, value));
        }
    }

    /// End the pass of `track` at `beat`: the keys still down end there.
    fn end(&mut self, track: &str, beat: f64) -> Option<Pass> {
        let mut open = self.open.remove(track)?;
        let to = beat.max(open.from);
        for (key, (on, v)) in std::mem::take(&mut open.down) {
            open.notes.push((on, to, key, v));
        }
        open.notes.retain(|n| n.0 < to);
        for note in &mut open.notes {
            note.1 = note.1.min(to);
        }
        sort_by(&mut open.notes, |a, b| {
            a.0.total_cmp(&b.0).then(a.2.cmp(&b.2))
        });
        Some(Pass {
            track: track.to_string(),
            id: open.id,
            from: open.from,
            to,
            notes: open.notes,
            strips: open.strips,
            sound: open.sound,
        })
    }

    /// End every pass where its last mark was: what is left of a journal
    /// whose engine was killed.
    pub fn end_all(&mut self) -> Vec<Pass> {
        let open: Vec<(String, f64)> = (self.open.iter())
            .map(|(track, open)| (track.clone(), open.last))
            .collect();
        open.into_iter()
            .filter_map(|(track, last)| self.end(&track, last))
            .collect()
    }

    /// The line of the journal that says how far the pass of `track` has
    /// got, at `beat`: should the engine be killed, the pass ends there.
    pub fn reached(&mut self, track: &str, beat: f64) -> Option<String> {
        let open = self.open.get_mut(track)?;
        open.last = open.last.max(beat);
        Some(format!("at {track} {beat}"))
    }

    /// Read back one line of a journal, as [`Takes::take`] made it. A line
    /// that cannot be read is left out.
    pub fn replay(&mut self, line: &str) -> Option<Pass> {
        let words: Vec<&str> = line.split_whitespace().collect();
        let n = |w: &str| w.parse::<f64>().ok().filter(|v| v.is_finite());
        match words.as_slice() {
            ["begin", track, id, beat] => {
                let beat = n(beat)?;
                // A pass still open was cut short by a kill, in a run before
                // this one: it ends at its last mark, not on this run's beat.
                let last = self.open.get(*track).map(|o| o.last);
                let ended = last.and_then(|last| self.end(track, last));
                self.begin(track, id, beat);
                ended
            }
            ["on", track, beat, key, velocity] => {
                self.on(track, n(beat)?, key.parse().ok()?, n(velocity)? as f32);
                None
            }
            ["off", track, beat, key] => {
                self.off(track, n(beat)?, key.parse().ok()?);
                None
            }
            [name, track, beat, value] if STRIPS.iter().any(|(strip, ..)| strip == name) => {
                let strip = STRIPS.iter().position(|(strip, ..)| strip == name)?;
                self.strip(track, n(beat)?, strip as u8, n(value)? as f32);
                None
            }
            ["end", track, beat] => self.end(track, n(beat)?),
            ["at", track, beat] => {
                self.reached(track, n(beat)?);
                None
            }
            ["sound", track, recorder, channels, rate] => {
                let recorded = Recorded {
                    recorder: recorder.to_string(),
                    channels: channels.parse().ok()?,
                    rate: rate.parse().ok()?,
                };
                self.sound(track, recorded);
                None
            }
            _ => None,
        }
    }
}

/// Read a journal back: the passes it holds, each ended where it ended or,
/// when the engine was killed while it was recorded, where its last mark
/// was. What a `kept` line says is in the song already is left out: its
/// notes, its sound, or the pass when both are.
pub fn recover(journal: &str) -> Vec<Pass> {
    let mut takes = Takes::default();
    // A line is whole once its newline is written: what follows the last
    // one is a line the engine was killed while writing, and is not read.
    let whole = journal.rfind('\n').map_or("", |at| &journal[..=at]);
    let mut passes: Vec<Pass> = whole.lines().filter_map(|l| takes.replay(l)).collect();
    passes.extend(takes.end_all());
    let mut in_song = std::collections::BTreeSet::new();
    for line in whole.lines() {
        if let ["kept", id, what @ ("notes" | "sound")] =
            line.split_whitespace().collect::<Vec<_>>().as_slice()
        {
            in_song.insert((id.to_string(), *what));
        }
    }
    let wavs = wavs(journal);
    passes.retain_mut(|pass| {
        let notes = in_song.contains(&(pass.id.clone(), "notes"));
        let sound = in_song.contains(&(pass.id.clone(), "sound"));
        if notes {
            pass.notes.clear();
        }
        if sound {
            pass.sound = None;
        }
        let wav = !sound && wavs.contains_key(&pass.id);
        !((notes || sound) && pass.notes.is_empty() && pass.sound.is_none() && !wav)
    });
    passes
}

/// The journal line that says the whole take of the pass `id` is the WAV
/// file of SHA-256 `hash` beside the patch, called `name`: written once it
/// is, and before it goes into the song, so that a pass whose sound waited
/// for the song when the engine was killed is recovered from it, whole.
pub fn wav_line(id: &str, hash: &[u8; 32], name: &str) -> String {
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    format!("wav {id} {hex} {name}")
}

/// What the `wav` lines of a journal say (see [`wav_line`]): the hash and
/// name of each pass's take, by pass.
pub fn wavs(journal: &str) -> std::collections::BTreeMap<String, ([u8; 32], String)> {
    let whole = journal.rfind('\n').map_or("", |at| &journal[..=at]);
    let mut out = std::collections::BTreeMap::new();
    for line in whole.lines() {
        if let ["wav", id, hex, name] = line.split_whitespace().collect::<Vec<_>>().as_slice() {
            let mut hash = [0u8; 32];
            let read = hex.len() == 64
                && (0..32).all(|i| {
                    u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)
                        .map(|b| hash[i] = b)
                        .is_ok()
                });
            if read {
                out.insert(id.to_string(), (hash, name.to_string()));
            }
        }
    }
    out
}

/// The journal line that says what of the pass `id` is in the song: its
/// sound, or (`sound` false) its notes. [`recover`] leaves that out, so
/// that a take the song had, and someone took away, does not come back.
pub fn kept_line(id: &str, sound: bool) -> String {
    format!("kept {id} {}", if sound { "sound" } else { "notes" })
}

fn number(patch: &Patch, node: &str, port: &str, default: f64) -> f64 {
    let found = patch.nodes.iter().find(|n| n.id == node);
    let set = found.and_then(|n| n.sets.iter().rev().find(|(name, _)| name == port));
    set.and_then(|(_, v)| v.number())
        .map_or(default, |v| v as f64)
}

fn text_of<'a>(patch: &'a Patch, node: &str, port: &str) -> &'a str {
    let found = patch.nodes.iter().find(|n| n.id == node);
    let set = found.and_then(|n| n.sets.iter().rev().find(|(name, _)| name == port));
    match set {
        Some((_, Const::Text(text))) => text,
        _ => "",
    }
}

/// How far off the way a strip went the line drawn of it may be.
const NEAR: f64 = 0.004;
/// A strip that moves again after this many ticks rested until then.
const RESTED: f64 = 60.0;

/// The points of a line, as a source holds them, that goes where a strip
/// went: `went` are the ticks from its start and where the strip was from
/// there on. With as few points as draw it, and none when it never moved.
fn drawn(went: impl Iterator<Item = (f64, f32)>, len: f64) -> String {
    let mut way: Vec<(f64, f64)> = vec![(0.0, 0.0)];
    for (tick, value) in went {
        let (tick, value) = (
            tick.clamp(0.0, len),
            (value as f64 * 1000.0).round() / 1000.0,
        );
        let (last, was) = way[way.len() - 1];
        if tick <= last {
            way.pop();
        } else if tick - last > RESTED {
            way.push((tick - 1.0, was));
        }
        way.push((tick, value));
    }
    if way.iter().all(|(_, value)| *value == 0.0) {
        return String::new();
    }
    // From each point kept, the slopes a line may have that passes near all
    // that was left out since.
    let mut kept = vec![way[0]];
    let mut open = (f64::NEG_INFINITY, f64::INFINITY);
    for pair in way.windows(2) {
        let (last, (tick, value)) = (pair[0], pair[1]);
        let slopes = |from: (f64, f64)| {
            let run = tick - from.0;
            let to = |value: f64| (value - from.1) / run;
            (to(value - NEAR), to(value), to(value + NEAR))
        };
        let from = kept[kept.len() - 1];
        let mut now = slopes(from);
        if now.1 < open.0 || now.1 > open.1 {
            kept.push(last);
            now = slopes(last);
            open = (f64::NEG_INFINITY, f64::INFINITY);
        }
        open = (open.0.max(now.0), open.1.min(now.2));
    }
    kept.extend(way[1..].last());
    let words: Vec<String> = (kept.iter())
        .map(|(tick, value)| format!("{tick}:{value}"))
        .collect();
    words.join(" ")
}

impl Pass {
    /// The ops that put this pass in `song`: a `midi` source named by its
    /// id, its notes, and a clip of it on its track from where it began to
    /// where it ended, called `name`. On the layer above the highest clip
    /// of the track it lies over, or on none when it lies over nothing.
    /// Nothing when it has no note, no length, or is in the song already.
    pub fn ops(&self, song: &Patch, name: &str) -> Vec<Op> {
        if self.notes.is_empty() || song.nodes.iter().any(|n| n.id == self.id) {
            return Vec::new();
        }
        let ppq = song
            .nodes
            .iter()
            .find(|n| n.kind == "song")
            .map_or(crate::song::PPQ, |n| {
                number(song, &n.id, "ppq", crate::song::PPQ)
            })
            .max(1.0);
        let tick = |beat: f64| (beat * ppq).round().clamp(0.0, crate::song::MAX_TICK);
        let at = tick(self.from);
        let len = tick(self.to) - at;
        if len <= 0.0 {
            return Vec::new();
        }
        let num = |v: f64| Const::Number(v as f32);
        let txt = |v: &str| Const::Text(v.to_string());
        let node = |id: String, kind: &str, sets: Vec<(&str, Const)>| Op::Node {
            id,
            kind: kind.to_string(),
            sets: sets.into_iter().map(|(p, v)| (p.to_string(), v)).collect(),
        };
        let mut source = vec![("name", txt(name)), ("len", num(len))];
        for ((strip, ..), went) in STRIPS.iter().zip(&self.strips) {
            let line = drawn(went.iter().map(|(beat, v)| (tick(*beat) - at, *v)), len);
            if !line.is_empty() {
                source.push((strip, txt(&line)));
            }
        }
        let mut ops = vec![node(self.id.clone(), "midi", source)];
        for (i, (on, off, key, velocity)) in self.notes.iter().enumerate() {
            let start = tick(*on);
            let length = (tick(*off) - start).max(1.0);
            let vel = (velocity * 127.0).round().clamp(1.0, 127.0);
            ops.push(node(
                format!("{}.n{i}", self.id),
                "note",
                vec![
                    ("of", txt(&self.id)),
                    ("at", num((start - at).max(0.0))),
                    ("len", num(length)),
                    ("key", num(*key as f64)),
                    ("vel", num(vel as f64)),
                ],
            ));
        }
        let layer = pass_layer(song, &self.track, at, len, &self.sound_clip());
        let mut clip = vec![
            ("track", txt(&self.track)),
            ("source", txt(&self.id)),
            ("at", num(at)),
            ("len", num(len)),
            ("name", txt(name)),
        ];
        if let Some(layer) = layer {
            clip.push(("layer", num(layer)));
        }
        ops.push(node(format!("{}.clip", self.id), "clip", clip));
        ops
    }

    /// The id of the clip of the pass's sound: its own id and `.sound`.
    pub fn sound_clip(&self) -> String {
        format!("{}.sound", self.id)
    }

    /// The id a song gives a recorded sound: as an arrangement reads it,
    /// `src:audio:` and the hash of its bytes, written as a song's names
    /// are (`:` as `_3a`). The same bytes are one source.
    pub fn sound_source(hash: &[u8; 32]) -> String {
        let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
        format!("src_3aaudio_3a{hex}")
    }

    /// The ops that put the sound `kept` recorded for this pass in `song`:
    /// an `audio` source of it, unless the song has those bytes already,
    /// and a clip of it on its track from where the pass began to where it
    /// ended, called `name`, on the layer above what it lies over. Nothing
    /// when it has no length or its clip is in the song already.
    pub fn sound_ops(&self, song: &Patch, name: &str, kept: &Kept) -> Vec<Op> {
        let clip_id = self.sound_clip();
        if song.nodes.iter().any(|n| n.id == clip_id) {
            return Vec::new();
        }
        let ppq = song
            .nodes
            .iter()
            .find(|n| n.kind == "song")
            .map_or(crate::song::PPQ, |n| {
                number(song, &n.id, "ppq", crate::song::PPQ)
            })
            .max(1.0);
        let tick = |beat: f64| (beat * ppq).round().clamp(0.0, crate::song::MAX_TICK);
        let at = tick(self.from);
        let len = tick(self.to) - at;
        if len <= 0.0 {
            return Vec::new();
        }
        let num = |v: f64| Const::Number(v as f32);
        let txt = |v: &str| Const::Text(v.to_string());
        let node = |id: String, kind: &str, sets: Vec<(&str, Const)>| Op::Node {
            id,
            kind: kind.to_string(),
            sets: sets.into_iter().map(|(p, v)| (p.to_string(), v)).collect(),
        };
        let source = Self::sound_source(&kept.hash);
        let mut ops = Vec::new();
        if !song.nodes.iter().any(|n| n.id == source) {
            let sound = Const::Blob {
                hash: kept.hash,
                name: kept.file_name.clone(),
            };
            ops.push(node(
                source.clone(),
                "audio",
                vec![
                    ("name", txt(name)),
                    ("sound", sound),
                    ("frames", num(kept.frames as f64)),
                    ("rate", num(kept.rate as f64)),
                    ("channels", num(kept.channels as f64)),
                    ("peaks", txt(&kept.peaks)),
                ],
            ));
        }
        let mut clip = vec![
            ("track", txt(&self.track)),
            ("source", txt(&source)),
            ("at", num(at)),
            ("len", num(len)),
            ("name", txt(name)),
        ];
        let own = format!("{}.clip", self.id);
        if let Some(layer) = pass_layer(song, &self.track, at, len, &own) {
            clip.push(("layer", num(layer)));
        }
        ops.push(node(clip_id, "clip", clip));
        ops
    }
}

/// The layer a clip of a pass goes on, to set, or none for the lowest: that
/// of the pass's other clip `other` when it is in the song already, however
/// much was put over it meanwhile, so that a pass's sound and its notes stay
/// on one layer; else the one above what `at..at + len` lies over.
fn pass_layer(song: &Patch, track: &str, at: f64, len: f64, other: &str) -> Option<f64> {
    if song.nodes.iter().any(|n| n.id == other) {
        let layer = number(song, other, "layer", 0.0);
        return (layer != 0.0).then_some(layer);
    }
    layer_under(song, track, at, len, other).map(|layer| layer + 1.0)
}

/// The highest layer of the clips of `track` that `at..at + len` (ticks)
/// lies over, or none when it lies over nothing, leaving out the clip
/// `besides`: the other clip of the same pass, which goes on the same
/// layer, so that a pass's sound and its notes do not hide each other.
fn layer_under(song: &Patch, track: &str, at: f64, len: f64, besides: &str) -> Option<f64> {
    song.nodes
        .iter()
        .filter(|n| n.kind == "clip" && n.id != besides && text_of(song, &n.id, "track") == track)
        .filter(|n| {
            let from = number(song, &n.id, "at", 0.0);
            let to = from + number(song, &n.id, "len", 3840.0);
            from < at + len && at < to
        })
        .map(|n| number(song, &n.id, "layer", 0.0))
        .fold(None, |most: Option<f64>, l| {
            Some(most.map_or(l, |m| m.max(l)))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pass_of(marks: &[Mark]) -> (Vec<String>, Vec<Pass>) {
        let mut takes = Takes::new("t1");
        let mut lines = Vec::new();
        let mut passes = Vec::new();
        for mark in marks {
            let (line, pass) = takes.take("bass", *mark);
            lines.push(line);
            passes.extend(pass);
        }
        (lines, passes)
    }

    #[test]
    fn marks_pair_into_notes_and_a_pass_ends_its_keys() {
        let (lines, passes) = pass_of(&[
            Mark::Begin { beat: 4.0, pass: 1 },
            Mark::Off { beat: 4.1, key: 50 },
            Mark::On {
                beat: 4.5,
                key: 60,
                velocity: 1.0,
            },
            Mark::On {
                beat: 5.0,
                key: 62,
                velocity: 0.5,
            },
            Mark::Off { beat: 5.5, key: 60 },
            // Down again while down: the first ends here.
            Mark::On {
                beat: 6.0,
                key: 62,
                velocity: 0.25,
            },
            Mark::End { beat: 8.0 },
        ]);
        assert_eq!(passes.len(), 1);
        let p = &passes[0];
        assert_eq!((p.id.as_str(), p.from, p.to), ("t1-1", 4.0, 8.0));
        assert_eq!(
            p.notes,
            [
                (4.5, 5.5, 60, 1.0),
                (5.0, 6.0, 62, 0.5),
                (6.0, 8.0, 62, 0.25)
            ]
        );
        // The journal says the same, and reads back to the same pass.
        assert_eq!(recover(&(lines.join("\n") + "\n")), passes);
    }

    #[test]
    fn a_pass_keeps_where_the_strips_went_in_as_few_points_as_draw_it() {
        let strip = |beat: f64, strip: u8, value: f32| Mark::Strip { beat, strip, value };
        let mut marks = vec![
            Mark::Begin { beat: 4.0, pass: 1 },
            Mark::On {
                beat: 4.0,
                key: 60,
                velocity: 1.0,
            },
        ];
        // Up in a straight line over a quarter of a beat, held there for a
        // beat, and let go at once. The wheel was up before the pass began.
        marks.push(strip(4.0, 1, 0.5));
        marks.extend((1..=60).map(|i| strip(4.5 + i as f64 / 240.0, 0, i as f32 / 60.0)));
        marks.push(strip(5.75, 0, 0.0));
        marks.push(Mark::End { beat: 8.0 });
        let (lines, passes) = pass_of(&marks);
        assert_eq!(recover(&(lines.join("\n") + "\n")), passes);
        let ops = passes[0].ops(&Patch::default(), "Take 1");
        let Op::Node { sets, .. } = &ops[0] else {
            panic!("{ops:?}");
        };
        let of = |port: &str| {
            let set = sets.iter().find(|(name, _)| name == port);
            set.map(|(_, line)| line.to_string())
        };
        // At rest until the tick before it moves, and there until it is let go.
        assert_eq!(
            of("bend").unwrap(),
            "\"0:0 483:0 484:0.017 720:1 1679:1 1680:0\"",
            "{sets:?}"
        );
        assert_eq!(of("wheel").unwrap(), "\"0:0.5\"");
    }

    #[test]
    fn a_journal_cut_short_ends_its_pass_at_its_last_mark() {
        let (lines, _) = pass_of(&[
            Mark::Begin { beat: 0.0, pass: 1 },
            Mark::On {
                beat: 1.0,
                key: 60,
                velocity: 1.0,
            },
            Mark::Off { beat: 2.0, key: 60 },
            Mark::On {
                beat: 3.0,
                key: 64,
                velocity: 1.0,
            },
            Mark::End { beat: 4.0 },
            Mark::Begin { beat: 0.0, pass: 1 },
            Mark::On {
                beat: 0.5,
                key: 67,
                velocity: 1.0,
            },
            Mark::Off {
                beat: 1.25,
                key: 67,
            },
            Mark::On {
                beat: 1.5,
                key: 69,
                velocity: 1.0,
            },
        ]);
        // Killed half way through a line, too.
        let text = format!("{}\noff bass 1.7", lines.join("\n"));
        let passes = recover(&text[..text.len() - 2]);
        assert_eq!(passes.len(), 2);
        assert_eq!((passes[0].from, passes[0].to), (0.0, 4.0));
        assert_eq!(passes[1].id, "t1-2");
        assert_eq!((passes[1].from, passes[1].to), (0.0, 1.5));
        // The key still down when it was cut has no length in it.
        assert_eq!(passes[1].notes, [(0.5, 1.25, 67, 1.0)]);
        // With a line that says how far it got, the pass and the key held
        // run to there.
        let text = format!("{}\nat bass 1.875\n", lines.join("\n"));
        let passes = recover(&text);
        assert_eq!(passes[1].to, 1.875);
        assert_eq!(passes[1].notes[1], (1.5, 1.875, 69, 1.0));
    }

    #[test]
    fn a_pass_goes_on_the_layer_above_what_it_covers() {
        let song = Patch::parse(
            "node song song ppq=960
node bass track
node m midi
node c0 clip track=\"bass\" source=\"m\" at=0 len=3840
node c1 clip track=\"bass\" source=\"m\" at=3840 len=3840 layer=3
node c2 clip track=\"keys\" source=\"m\" at=0 len=3840 layer=9",
        )
        .unwrap();
        let pass = Pass {
            track: "bass".into(),
            id: "t1-1".into(),
            from: 2.0,
            to: 5.0,
            notes: vec![(2.25, 3.0, 60, 0.5)],
            strips: Default::default(),
            sound: None,
        };
        let ops: Vec<String> = pass
            .ops(&song, "Take 1")
            .iter()
            .map(|o| o.to_string())
            .collect();
        assert_eq!(ops[0], "node t1-1 midi name=\"Take 1\" len=2880");
        assert_eq!(
            ops[1],
            "node t1-1.n0 note of=\"t1-1\" at=240 len=720 key=60 vel=64"
        );
        assert_eq!(
            ops[2],
            "node t1-1.clip clip track=\"bass\" source=\"t1-1\" at=1920 len=2880 name=\"Take 1\" layer=4"
        );
        // Over nothing it has no layer; in the song already, or empty, it is
        // not made.
        let alone = Pass {
            from: 20.0,
            to: 21.0,
            ..pass.clone()
        };
        let ops = alone.ops(&song, "Take 2");
        assert!(!ops[2].to_string().contains("layer"), "{}", ops[2]);
        let mut there = song.clone();
        for op in pass.ops(&song, "Take 1") {
            there.apply(&op).unwrap();
        }
        assert!(pass.ops(&there, "Take 1").is_empty());
        let empty = Pass {
            notes: Vec::new(),
            ..pass
        };
        assert!(empty.ops(&song, "Take 3").is_empty());
    }

    #[test]
    fn a_pass_with_sound_reads_back_and_puts_its_sound_in_the_song() {
        let mut takes = Takes::new("t1");
        let (begin, _) = takes.take("bass", Mark::Begin { beat: 1.0, pass: 1 });
        assert_eq!(takes.open_id("bass"), Some("t1-1"));
        let recorded = Recorded {
            recorder: "rec".into(),
            channels: 2,
            rate: 48_000,
        };
        let line = takes.sound("bass", recorded.clone()).unwrap();
        assert_eq!(line, "sound bass rec 2 48000");
        let (end, pass) = takes.take("bass", Mark::End { beat: 3.0 });
        let pass = pass.unwrap();
        assert_eq!(pass.sound, Some(recorded));
        assert_eq!(
            recover(&([begin, line, end].join("\n") + "\n")),
            std::slice::from_ref(&pass)
        );
        let song = Patch::parse("node song song ppq=960\nnode bass track").unwrap();
        let kept = Kept {
            hash: [0x0f; 32],
            file_name: "rec.wav".into(),
            frames: 96_000,
            rate: 48_000,
            channels: 2,
            peaks: "00ff".into(),
        };
        let ops: Vec<String> = pass
            .sound_ops(&song, "Take 1", &kept)
            .iter()
            .map(|o| o.to_string())
            .collect();
        let source = format!("src_3aaudio_3a{}", "0f".repeat(32));
        assert_eq!(
            ops,
            [
                format!("node {source} audio name=\"Take 1\" sound=blob:{}:rec.wav frames=96000 rate=48000 channels=2 peaks=\"00ff\"", "0f".repeat(32)),
                format!("node t1-1.sound clip track=\"bass\" source=\"{source}\" at=960 len=1920 name=\"Take 1\""),
            ]
        );
        // The song reads them; the same bytes again make no second source.
        let mut there = song.clone();
        for op in pass.sound_ops(&song, "Take 1", &kept) {
            there.apply(&op).unwrap();
        }
        crate::song::check(&there).unwrap();
        assert!(pass.sound_ops(&there, "Take 1", &kept).is_empty());
        let again = Pass {
            id: "t1-2".into(),
            ..pass
        };
        let ops = again.sound_ops(&there, "Take 2", &kept);
        assert_eq!(ops.len(), 1);
        assert!(ops[0].to_string().contains("layer=1"), "{}", ops[0]);
    }

    #[test]
    fn what_the_journal_says_is_in_the_song_is_not_recovered_again() {
        let mut takes = Takes::new("t1");
        let mut lines = Vec::new();
        let note = Mark::On {
            beat: 0.5,
            key: 60,
            velocity: 1.0,
        };
        for track in ["bass", "keys", "drums"] {
            lines.push(takes.take(track, Mark::Begin { beat: 0.0, pass: 1 }).0);
            lines.push(takes.take(track, note).0);
            let recorded = Recorded {
                recorder: format!("{track}.rec"),
                channels: 1,
                rate: 48_000,
            };
            lines.extend(takes.sound(track, recorded));
            lines.push(takes.take(track, Mark::End { beat: 1.0 }).0);
        }
        let all = recover(&(lines.join("\n") + "\n"));
        assert_eq!(all.len(), 3);
        // The bass is in the song whole; the keys' notes are, and their
        // sound is not yet.
        lines.push(kept_line(&all[0].id, false));
        lines.push(kept_line(&all[0].id, true));
        lines.push(kept_line(&all[1].id, false));
        let left = recover(&(lines.join("\n") + "\n"));
        assert_eq!(left.len(), 2, "{left:?}");
        assert_eq!(left[0].id, all[1].id);
        assert!(left[0].notes.is_empty());
        assert_eq!(left[0].sound, all[1].sound);
        assert_eq!(left[1], all[2]);
    }

    #[test]
    fn a_line_cut_short_by_a_kill_is_not_read() {
        let mut takes = Takes::new("t1");
        let (begin, _) = takes.take("bass", Mark::Begin { beat: 0.0, pass: 1 });
        let (on, _) = takes.take(
            "bass",
            Mark::On {
                beat: 10.0,
                key: 60,
                velocity: 1.0,
            },
        );
        let reached = takes.reached("bass", 11.0).unwrap();
        // `end bass 12` was being written when the engine was killed.
        let journal = format!("{begin}\n{on}\n{reached}\nend bass 1");
        let passes = recover(&journal);
        assert_eq!(passes.len(), 1);
        assert_eq!(passes[0].to, 11.0);
        assert_eq!(passes[0].notes.len(), 1);
    }

    #[test]
    fn a_pass_with_notes_and_sound_puts_both_on_one_layer_and_both_are_heard() {
        let song = Patch::parse(
            "node song song ppq=960
node bass track
node m midi
node c0 clip track=\"bass\" source=\"m\" at=0 len=7680",
        )
        .unwrap();
        let pass = Pass {
            track: "bass".into(),
            id: "t1-1".into(),
            from: 1.0,
            to: 3.0,
            notes: vec![(1.5, 2.0, 60, 0.5)],
            strips: Default::default(),
            sound: None,
        };
        let kept = Kept {
            hash: [0x0f; 32],
            file_name: "rec.wav".into(),
            frames: 96_000,
            rate: 48_000,
            channels: 1,
            peaks: "00".into(),
        };
        let mut there = song.clone();
        for op in pass.ops(&song, "Take 1") {
            there.apply(&op).unwrap();
        }
        let ops = pass.sound_ops(&there, "Take 1", &kept);
        for op in &ops {
            there.apply(op).unwrap();
        }
        let clip = ops.last().unwrap().to_string();
        assert!(clip.contains("layer=1"), "{clip}");
        // Put in the other way round, as a recovery may, the same.
        let mut other = song.clone();
        for op in pass.sound_ops(&song, "Take 1", &kept) {
            other.apply(&op).unwrap();
        }
        let notes = pass.ops(&other, "Take 1");
        assert!(notes.last().unwrap().to_string().contains("layer=1"));
        let played = crate::song::Song::from_patch(&there);
        let bass = &played.tracks["bass"];
        assert_eq!(bass.notes.len(), 1, "{bass:?}");
        assert_eq!(bass.audio.len(), 1, "{bass:?}");
    }

    #[test]
    fn the_sound_of_a_pass_put_in_after_a_newer_pass_shares_its_notes_layer() {
        let song = Patch::parse(
            "node song song ppq=960
node bass track
node m midi
node c0 clip track=\"bass\" source=\"m\" at=0 len=7680",
        )
        .unwrap();
        let pass = |id: &str| Pass {
            track: "bass".into(),
            id: id.into(),
            from: 1.0,
            to: 3.0,
            notes: vec![(1.5, 2.0, 60, 0.5)],
            strips: Default::default(),
            sound: None,
        };
        let kept = Kept {
            hash: [0x0f; 32],
            file_name: "rec.wav".into(),
            frames: 96_000,
            rate: 48_000,
            channels: 1,
            peaks: "00".into(),
        };
        let mut there = song.clone();
        // Pass A's notes, then a newer pass over them, then A's sound.
        for op in pass("a-1").ops(&song, "A") {
            there.apply(&op).unwrap();
        }
        for op in pass("a-2").ops(&there.clone(), "B") {
            there.apply(&op).unwrap();
        }
        let ops = pass("a-1").sound_ops(&there, "A", &kept);
        let clip = ops.last().unwrap().to_string();
        assert!(clip.contains("layer=1"), "{clip}");
        // The other way round: A's notes after a newer pass over its sound.
        let mut other = song.clone();
        for op in pass("a-1").sound_ops(&song, "A", &kept) {
            other.apply(&op).unwrap();
        }
        for op in pass("a-2").ops(&other.clone(), "B") {
            other.apply(&op).unwrap();
        }
        let notes = pass("a-1").ops(&other, "A");
        assert!(notes.last().unwrap().to_string().contains("layer=1"));
    }

    #[test]
    fn a_pass_cut_short_by_a_kill_ends_at_its_last_mark_when_another_run_follows() {
        // A journal kept for another try holds the next run's passes too.
        let journal =
            "begin bass k-1 2\non bass 2.5 60 1\nat bass 3\nbegin bass j-1 0\nend bass 1\n";
        let passes = recover(journal);
        assert_eq!(passes.len(), 2);
        assert_eq!(
            (passes[0].id.as_str(), passes[0].from, passes[0].to),
            ("k-1", 2.0, 3.0)
        );
        assert_eq!(passes[0].notes, [(2.5, 3.0, 60, 1.0)]);
        assert_eq!((passes[1].id.as_str(), passes[1].to), ("j-1", 1.0));
    }

    #[test]
    fn peaks_picture_the_loudest_of_each_part() {
        let mut samples = vec![0.0f32; 2 * 512];
        samples[2 + 1] = -1.0;
        samples[2 * 300] = 0.5;
        let p = peaks(&samples, 2);
        assert_eq!(p.len(), 2 * PEAKS);
        assert_eq!(&p[0..2], "ff");
        assert_eq!(&p[2..4], "00");
        assert_eq!(&p[2 * 150..2 * 150 + 2], "80");
        assert_eq!(peaks(&[], 1), "00".repeat(PEAKS));
        // A third channel is not played, so it is not pictured.
        let mut three = vec![0.0f32; 3 * 512];
        three[2] = 1.0;
        three[3 * 300 + 1] = 0.5;
        let p = peaks(&three, 3);
        assert_eq!(&p[0..2], "00");
        assert_eq!(&p[300 * PEAKS / 512 * 2..][..2], "80");
    }
}
