//! The song file: what a timeline plays, kept beside the patch.
//!
//! A song is written in the core's own text format, the six ops a patch
//! and a layout are written in, and the engine never runs it. `song.oj`
//! keeps its song in `song.oj.song`:
//!
//! ```text
//! node song  song  name="First light" ppq=960
//! node bass  track name="Bass" order=0
//! node m0    midi  name="Riff" len=3840
//! node m0.n0 note  of="m0" at=0 len=480 key=40 vel=100
//! node c0    clip  track="bass" source="m0" at=0 len=3840
//! node l0    location type="loop" at=0 end=15360 name="Loop"
//! ```
//!
//! Positions and lengths are in ticks, `ppq` to a beat (a quarter note,
//! as the transport counts beats): whole numbers, which a number of the
//! core holds exactly up to 2^24, about 17,000 beats at 960 ticks a beat.
//! A track is played by the node of kind `timeline.track` of the patch
//! that has the track's id; what that node is wired to is the track's
//! instrument, so the patch keeps the routing and the song the music.
//! A `midi` node is the notes a clip shows a window onto: a clip plays the
//! notes of its `source` from `start` on, for `len` ticks, from `at` on the
//! timeline. Several clips may show the same source.
//!
//! An `audio` node is a recorded sound, named by the hash of its bytes
//! (`sound=blob:<hash>:<name>.wav`), with its frames, rate and channels and
//! a picture of it (`peaks`) for a page to draw. A clip of an audio source
//! plays the sound as it was recorded, whatever the tempo: from `start`
//! (in frames of the sound, not ticks) at `at` on, until `len` ticks end it.
//! The sound may be one recorded or a file brought into the song: a WAV
//! file kept beside the patch, as any blob is. Its `gain` (1 when it does
//! not say) scales it, and its `fade_in` and `fade_out` (ticks, from its
//! start and up to its end) rise from and fall to silence, each on a
//! [`Curve`] (`fade_in_curve`, `fade_out_curve`: `linear` when they do not
//! say). A clip of notes keeps them, and plays its notes as they are.
//!
//! Clips of a track that overlap all play, unless one has a higher `layer`:
//! where it lies, the clips under it are not heard. A take recorded over
//! what a track had is put on the layer above it, and loop recording puts
//! each pass on the layer above the last, so the newest take is the one
//! heard and the ones under it are kept.
//!
//! Nothing here belongs to the core: the kinds of a song are this
//! plugin's, written as manifests and checked by the core's compiler as
//! any manifest is.

use oj_core::{compile, parse_kind, Const, Kinds, Node, Patch};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The ticks a beat has when a song does not say.
pub const PPQ: f64 = 960.0;

/// The furthest tick a song may name: the largest whole number a number of
/// the core holds exactly.
pub const MAX_TICK: f64 = 16_777_216.0;

/// The manifests of the kinds a song is made of.
pub const SONG_KINDS: [&str; 7] = [
    "kind song
in ppq value default=960 min=1 max=100000
in name value text",
    "kind track
in name value text
in colour value colour default=0,0,0,0
in order value default=0 min=-1000000 max=1000000
in mute value default=0 min=0 max=1
in solo value default=0 min=0 max=1
in gain value default=1 min=0 max=4 unit=x
in pan value default=0 min=-1 max=1",
    "kind midi
in name value text
in len value default=3840 min=0 max=16777216 unit=ticks",
    "kind audio
in name value text
in sound value bytes
in frames value default=0 min=0 max=1000000000
in rate value default=48000 min=1 max=1000000
in channels value default=1 min=1 max=2
in peaks value text",
    "kind note
in of value text
in at value default=0 min=0 max=16777216 unit=ticks
in len value default=240 min=0 max=16777216 unit=ticks
in key value default=60 min=0 max=127
in vel value default=100 min=0 max=127",
    "kind clip
in track value text
in source value text
in at value default=0 min=0 max=16777216 unit=ticks
in len value default=3840 min=0 max=16777216 unit=ticks
in start value default=0 min=-16777216 max=16777216 unit=ticks
in mute value default=0 min=0 max=1
in name value text
in layer value default=0 min=0 max=1000000
in gain value default=1 min=0 max=4 unit=x
in fade_in value default=0 min=0 max=16777216 unit=ticks
in fade_out value default=0 min=0 max=16777216 unit=ticks
in fade_in_curve value text
in fade_out_curve value text",
    "kind location
in type value text
in at value default=0 min=0 max=16777216 unit=ticks
in end value default=-1 min=-1 max=16777216 unit=ticks
in name value text",
];

/// Where the song of a patch is kept: beside it, with `.song` added.
pub fn file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".song");
    PathBuf::from(name)
}

/// The song kinds, as the compiler takes them.
pub fn song_kinds() -> Kinds {
    let mut kinds = Kinds::new();
    for text in SONG_KINDS {
        let kind = parse_kind(text).expect("the song kinds are well formed");
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

/// The ports of the song kinds that count ticks, which are whole numbers.
const TICKS: [(&str, &[&str]); 4] = [
    ("midi", &["len"]),
    ("note", &["at", "len"]),
    ("clip", &["at", "len", "start", "fade_in", "fade_out"]),
    ("location", &["at", "end"]),
];

/// What is wrong with a song, if anything: a kind that is not a song's,
/// a value out of its range, a tick that is not a whole number, a fade's
/// curve that is none of [`Curve`]'s, a wire (nothing in a song is wired),
/// or more than one `song` node.
pub fn check(song: &Patch) -> Result<(), Vec<String>> {
    let mut problems: Vec<String> = song
        .wires
        .iter()
        .map(|w| format!("wire {} -> {}: nothing in a song is wired", w.from, w.to))
        .collect();
    let heads: Vec<&str> = song
        .nodes
        .iter()
        .filter(|n| n.kind == "song")
        .map(|n| n.id.as_str())
        .collect();
    if heads.len() > 1 {
        problems.push(format!(
            "a song has one node of kind song, and this one has {} ({})",
            heads.len(),
            heads.join(", ")
        ));
    }
    for node in song.nodes.iter().filter(|n| n.kind == "clip") {
        for port in ["fade_in_curve", "fade_out_curve"] {
            let set = node.sets.iter().rev().find(|(name, _)| name == port);
            if let Some((_, Const::Text(name))) = set {
                if Curve::parse(name).is_none() {
                    problems.push(format!(
                        "{}.{port} is \"{name}\": a fade's curve is one of {}",
                        node.id,
                        Curve::NAMES.join(", ")
                    ));
                }
            }
        }
    }
    for node in &song.nodes {
        let Some((_, ports)) = TICKS.iter().find(|(kind, _)| *kind == node.kind) else {
            continue;
        };
        for port in *ports {
            let set = node.sets.iter().rev().find(|(name, _)| name == port);
            let fraction = set.and_then(|(_, value)| value.number().filter(|v| v.fract() != 0.0));
            if let Some(v) = fraction {
                problems.push(format!(
                    "{}.{port} is {v}: ticks are whole numbers",
                    node.id
                ));
            }
        }
    }
    if let Err(errors) = compile(song, &song_kinds()) {
        problems.extend(errors.iter().map(|e| {
            let text = e.to_string();
            match text.contains("unknown kind") {
                true => format!(
                    "{text} (a song holds song, track, midi, audio, note, clip and location)"
                ),
                false => text,
            }
        }));
    }
    match problems.is_empty() {
        true => Ok(()),
        false => Err(problems),
    }
}

/// Read a song's text and check it. Problems start with `name`.
pub fn read(name: &str, text: &str) -> Result<Patch, Vec<String>> {
    let song = Patch::parse(text).map_err(|errors| {
        let named = errors.iter().map(|e| format!("{name}: {e}"));
        named.collect::<Vec<_>>()
    })?;
    check(&song).map_err(|problems| {
        let named = problems.iter().map(|p| format!("{name}: {p}"));
        named.collect::<Vec<_>>()
    })?;
    Ok(song)
}

/// One note as a track plays it, in beats from the start of the song.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Note {
    /// Where it starts.
    pub on: f64,
    /// Where it ends, after `on`.
    pub off: f64,
    /// The MIDI key.
    pub key: u8,
    /// How hard, from just above 0 to 1.
    pub velocity: f32,
}

/// The shape of a clip's fade, by the names the old timeline gave them.
///
/// A fade in rises from silence at the clip's start to the clip's gain at
/// its end; a fade out is the same curve played backwards, so that the last
/// frame of a fade out is as loud as the first of a fade in of its length.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Curve {
    /// Straight: the gain rises as the fade goes. The default.
    #[default]
    Linear,
    /// A quarter of a sine: the power stays even when two clips cross.
    ConstantPower,
    /// Rises fast, then slows down: `1 - (1 - x)²`.
    Fast,
    /// Rises slowly, then fast: `x²`.
    Slow,
    /// An S, slow at both ends: half a cosine.
    Symmetric,
}

impl Curve {
    /// The names a song gives the curves, as `fade_in_curve` and
    /// `fade_out_curve` take them.
    pub const NAMES: [&'static str; 5] = ["linear", "constantPower", "fast", "slow", "symmetric"];

    /// The curve a name gives, or nothing when it names none. No name is
    /// a straight fade.
    pub fn parse(name: &str) -> Option<Curve> {
        match name {
            "" | "linear" => Some(Curve::Linear),
            "constantPower" => Some(Curve::ConstantPower),
            "fast" => Some(Curve::Fast),
            "slow" => Some(Curve::Slow),
            "symmetric" => Some(Curve::Symmetric),
            _ => None,
        }
    }

    /// The gain of a fade in when `x` of it has gone, from 0 (its start,
    /// silent) to 1 (its end, the clip's own gain).
    pub fn gain(self, x: f32) -> f32 {
        let x = x.clamp(0.0, 1.0);
        match self {
            Curve::Linear => x,
            Curve::ConstantPower => libm::sinf(x * std::f32::consts::FRAC_PI_2),
            Curve::Fast => 1.0 - (1.0 - x) * (1.0 - x),
            Curve::Slow => x * x,
            Curve::Symmetric => 0.5 - 0.5 * libm::cosf(x * std::f32::consts::PI),
        }
    }
}

/// A stretch of a recorded sound as a track plays it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Audio {
    /// Where it is heard from, in beats.
    pub on: f64,
    /// Where it stops being heard, after `on`.
    pub off: f64,
    /// Where its clip begins, in beats: the sound's frame `start` is heard
    /// there, and the sound plays on at its own rate from it.
    pub origin: f64,
    /// The frame of the sound heard at `origin`.
    pub start: f64,
    /// Where its clip ends, in beats: where its fade out ends.
    pub end: f64,
    /// The clip's gain: 1 plays the sound as it is.
    pub gain: f32,
    /// How long the clip's fade in lasts from `origin`, in beats (0 for
    /// none), and its curve.
    pub fade_in: (f64, Curve),
    /// How long the clip's fade out lasts up to `end`, in beats (0 for
    /// none), and its curve.
    pub fade_out: (f64, Curve),
    /// The hash of the sound's bytes.
    pub sound: [u8; 32],
    /// Which clip it is a stretch of: the same for every stretch of one
    /// clip and for that clip in the next song made of an edit, different
    /// for two clips (see [`clip_key`]).
    pub clip: u64,
}

/// A clip's key: FNV-1a of its node's id, the same on every machine and in
/// every song the clip is in.
pub fn clip_key(id: &str) -> u64 {
    id.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// What one track plays.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Track {
    /// Whether it is heard: not muted, and soloed when any track is.
    pub audible: bool,
    /// Its level in the mix, from 0 to 4 (1 is as it is): what its
    /// `timeline.track` node gives on its `gain` output.
    pub gain: f32,
    /// Where it sits in stereo, from -1 (left) to 1 (right): its node's
    /// `pan` output.
    pub pan: f32,
    /// Its notes in the order they start, by key where two start together.
    /// Empty when it is not heard.
    pub notes: Vec<Note>,
    /// The stretches of sound it plays, in the order they start. Empty
    /// when it is not heard.
    pub audio: Vec<Audio>,
}

/// A song as the timeline plays it: each track's notes in beats, worked
/// out from its clips and their sources.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Song {
    /// The ticks of a beat.
    pub ppq: f64,
    /// The tracks, by id.
    pub tracks: BTreeMap<String, Track>,
}

fn number(node: &Node, port: &str, default: f64) -> f64 {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    match set.and_then(|(_, value)| value.number()) {
        Some(value) => value as f64,
        None => default,
    }
}

fn text<'a>(node: &'a Node, port: &str) -> &'a str {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    match set {
        Some((_, Const::Text(text))) => text,
        _ => "",
    }
}

fn blob(node: &Node, port: &str) -> Option<[u8; 32]> {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    match set {
        Some((_, Const::Blob { hash, .. })) => Some(*hash),
        _ => None,
    }
}

/// What is left of `from..to` once each of `over` is taken out of it.
fn uncovered(from: f64, to: f64, over: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut left = vec![(from, to)];
    for (a, b) in over {
        left = left
            .into_iter()
            .flat_map(|(x, y)| {
                let before = (x, y.min(*a));
                let after = (x.max(*b), y);
                [before, after]
            })
            .filter(|(x, y)| y > x)
            .collect();
    }
    left
}

impl Song {
    /// The sounds the song's tracks play, by the hash of their bytes.
    pub fn sounds(&self) -> std::collections::BTreeSet<[u8; 32]> {
        let all = self.tracks.values().flat_map(|t| t.audio.iter());
        all.map(|a| a.sound).collect()
    }

    /// The song a checked song file holds, as tracks of notes.
    ///
    /// A clip plays the notes of its source that sound inside its window,
    /// from `start` for `len` ticks: a note that began before the window is
    /// played from the clip's start, and one that runs past its end is cut
    /// there, as the old timeline did. A clip of an audio source plays its
    /// sound where no clip of a higher layer lies, with its gain and fades,
    /// which run over the whole clip whatever covers part of it. A muted clip, a clip of
    /// no length and a clip whose source is missing play nothing.
    pub fn from_patch(song: &Patch) -> Song {
        let head = song.nodes.iter().find(|n| n.kind == "song");
        let ppq = head.map_or(PPQ, |n| number(n, "ppq", PPQ)).max(1.0);
        let any_solo = song
            .nodes
            .iter()
            .any(|n| n.kind == "track" && number(n, "solo", 0.0) >= 0.5);
        let mut notes_of: BTreeMap<&str, Vec<&Node>> = BTreeMap::new();
        for node in song.nodes.iter().filter(|n| n.kind == "note") {
            notes_of.entry(text(node, "of")).or_default().push(node);
        }
        let sources: BTreeMap<&str, &Node> = song
            .nodes
            .iter()
            .filter(|n| n.kind == "midi" || (n.kind == "audio" && blob(n, "sound").is_some()))
            .map(|n| (n.id.as_str(), n))
            .collect();
        let mut tracks: BTreeMap<String, Track> = song
            .nodes
            .iter()
            .filter(|n| n.kind == "track")
            .map(|n| {
                let muted = number(n, "mute", 0.0) >= 0.5;
                let solo = number(n, "solo", 0.0) >= 0.5;
                let audible = !muted && (!any_solo || solo);
                (
                    n.id.clone(),
                    Track {
                        audible,
                        gain: number(n, "gain", 1.0).clamp(0.0, 4.0) as f32,
                        pan: number(n, "pan", 0.0).clamp(-1.0, 1.0) as f32,
                        notes: Vec::new(),
                        audio: Vec::new(),
                    },
                )
            })
            .collect();
        // The clips each track plays, with where they lie and their layer.
        let clips: Vec<&Node> = song
            .nodes
            .iter()
            .filter(|n| n.kind == "clip")
            .filter(|clip| {
                tracks.get(text(clip, "track")).is_some_and(|t| t.audible)
                    && number(clip, "mute", 0.0) < 0.5
                    && number(clip, "len", 3840.0) > 0.0
                    && sources.contains_key(text(clip, "source"))
            })
            .collect();
        let layer = |clip: &Node| number(clip, "layer", 0.0);
        for clip in &clips {
            let Some(track) = tracks.get_mut(text(clip, "track")) else {
                continue;
            };
            let source = text(clip, "source");
            let len = number(clip, "len", 3840.0);
            let at = number(clip, "at", 0.0);
            let start = number(clip, "start", 0.0);
            let window_end = start + len;
            // Where clips of a higher layer on the same track lie: this one
            // is not heard there.
            let over: Vec<(f64, f64)> = clips
                .iter()
                .filter(|other| {
                    text(other, "track") == text(clip, "track") && layer(other) > layer(clip)
                })
                .map(|other| {
                    let from = number(other, "at", 0.0);
                    (from, from + number(other, "len", 3840.0))
                })
                .collect();
            if let Some(sound) = sources.get(source).and_then(|n| blob(n, "sound")) {
                // A fade lasts at most as long as its clip.
                let fade = |port: &str, curve: &str| {
                    let ticks = number(clip, port, 0.0).clamp(0.0, len);
                    let curve = Curve::parse(text(clip, curve)).unwrap_or_default();
                    (ticks / ppq, curve)
                };
                for (on, off) in uncovered(at, at + len, &over) {
                    track.audio.push(Audio {
                        on: on / ppq,
                        off: off / ppq,
                        origin: at / ppq,
                        start: start.max(0.0),
                        end: (at + len) / ppq,
                        gain: number(clip, "gain", 1.0).clamp(0.0, 4.0) as f32,
                        fade_in: fade("fade_in", "fade_in_curve"),
                        fade_out: fade("fade_out", "fade_out_curve"),
                        sound,
                        clip: clip_key(&clip.id),
                    });
                }
                continue;
            }
            for note in notes_of.get(source).into_iter().flatten() {
                let tick = number(note, "at", 0.0);
                let end = tick + number(note, "len", 240.0).max(1.0);
                if end <= start || tick >= window_end {
                    continue;
                }
                let on = at + (tick - start).max(0.0);
                let mut off = at + len.min(end - start);
                if over.iter().any(|(from, to)| on >= *from && on < *to) {
                    continue;
                }
                // A note that runs under a higher layer stops where it begins.
                for (from, _) in &over {
                    if *from > on && *from < off {
                        off = *from;
                    }
                }
                if off <= on {
                    continue;
                }
                let vel = number(note, "vel", 100.0).round().clamp(1.0, 127.0);
                track.notes.push(Note {
                    on: on / ppq,
                    off: off / ppq,
                    key: number(note, "key", 60.0).round().clamp(0.0, 127.0) as u8,
                    velocity: (vel / 127.0) as f32,
                });
            }
        }
        for track in tracks.values_mut() {
            track
                .notes
                .sort_by(|a, b| a.on.total_cmp(&b.on).then(a.key.cmp(&b.key)));
            track.audio.sort_by(|a, b| a.on.total_cmp(&b.on));
        }
        Song { ppq, tracks }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_song_is_checked_against_the_song_kinds() {
        let good = "node song song ppq=960 name=\"Demo\"\nnode bass track name=\"Bass\" colour=1,0.5,0\nnode m0 midi len=3840\nnode m0.n0 note of=\"m0\" at=0 len=480 key=40\nnode c0 clip track=\"bass\" source=\"m0\" at=3840\nnode l0 location type=\"loop\" at=0 end=7680";
        assert_eq!(read("s", good).unwrap().nodes.len(), 6);
        for (bad, why) in [
            ("node osc audio.saw", "unknown kind"),
            ("node n note key=200", "key"),
            ("node n note at=-5", "at"),
            ("node t track depth=1", "depth"),
            ("node a song\nnode b song", "one node of kind song"),
            (
                "node a track\nnode b track\nwire a.mute -> b.mute",
                "nothing in a song is wired",
            ),
        ] {
            let problems = read("s", bad).unwrap_err().join("\n");
            assert!(problems.contains(why), "{bad}: {problems}");
            assert!(problems.starts_with("s: "), "{problems}");
        }
    }

    #[test]
    fn ticks_are_whole_numbers() {
        let base = "node m midi len=3840\nnode a note of=\"m\" at=0 len=960\nnode c clip start=-960\nnode l location end=-1";
        assert!(check(&Patch::parse(base).unwrap()).is_ok());
        let half = Patch::parse(&format!("{base}\nset a.at 0.5")).unwrap();
        let problems = check(&half).unwrap_err();
        assert_eq!(problems, ["a.at is 0.5: ticks are whole numbers"]);
        let half = Patch::parse(&format!("{base}\nset l.end 1.25")).unwrap();
        assert!(check(&half).is_err());
    }

    #[test]
    fn the_file_lies_beside_the_patch() {
        assert_eq!(
            file(Path::new("/x/set.oj")),
            PathBuf::from("/x/set.oj.song")
        );
    }

    fn song(text: &str) -> Song {
        Song::from_patch(&read("s", text).unwrap())
    }

    #[test]
    fn a_clip_plays_the_notes_in_its_window_in_beats() {
        // A source of four notes, a beat apart; the clip shows beats 1 to 3
        // of it from bar 2 (beat 4) on.
        let s = song(
            "node t track
node m midi len=3840
node a note of=\"m\" at=0 len=960 key=60
node b note of=\"m\" at=960 len=960 key=62 vel=127
node c note of=\"m\" at=1920 len=1440 key=64
node d note of=\"m\" at=2880 len=960 key=65
node k clip track=\"t\" source=\"m\" at=3840 start=960 len=1920",
        );
        let notes = &s.tracks["t"].notes;
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert_eq!((notes[0].on, notes[0].off, notes[0].key), (4.0, 5.0, 62));
        assert_eq!(notes[0].velocity, 1.0);
        // The third note runs past the window, and is cut at its end.
        assert_eq!((notes[1].on, notes[1].off, notes[1].key), (5.0, 6.0, 64));
        assert!((notes[1].velocity - 100.0 / 127.0).abs() < 1e-6);
    }

    #[test]
    fn a_note_begun_before_the_window_starts_with_the_clip() {
        let s = song(
            "node t track
node m midi
node a note of=\"m\" at=0 len=1920 key=60
node k clip track=\"t\" source=\"m\" at=0 start=960 len=3840",
        );
        assert_eq!(s.tracks["t"].notes[0].on, 0.0);
        assert_eq!(s.tracks["t"].notes[0].off, 1.0);
    }

    #[test]
    fn muted_soloed_and_missing_play_nothing() {
        let base = "node m midi
node a note of=\"m\" at=0 len=960
node t1 track
node t2 track
node c1 clip track=\"t1\" source=\"m\"
node c2 clip track=\"t2\" source=\"m\"
node c3 clip track=\"t2\" source=\"gone\" at=7680
node c4 clip track=\"t1\" source=\"m\" at=3840 mute=1
node c5 clip track=\"nobody\" source=\"m\"";
        let s = song(base);
        assert_eq!(s.tracks["t1"].notes.len(), 1);
        assert_eq!(s.tracks["t2"].notes.len(), 1);
        assert_eq!(s.tracks.len(), 2);
        let s = song(&format!("{base}\nset t2.solo 1"));
        assert!(!s.tracks["t1"].audible && s.tracks["t1"].notes.is_empty());
        assert_eq!(s.tracks["t2"].notes.len(), 1);
        let s = song(&format!("{base}\nset t1.mute 1"));
        assert!(s.tracks["t1"].notes.is_empty());
    }

    #[test]
    fn a_track_keeps_its_place_in_the_mix() {
        let s = song("node t track gain=0.5 pan=-0.25\nnode u track");
        assert_eq!((s.tracks["t"].gain, s.tracks["t"].pan), (0.5, -0.25));
        assert_eq!((s.tracks["u"].gain, s.tracks["u"].pan), (1.0, 0.0));
        for bad in [
            "node t track gain=5",
            "node t track gain=-1",
            "node t track pan=2",
        ] {
            assert!(read("s", bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_higher_layer_is_heard_where_it_lies() {
        // Two takes over beats 0 to 4, the second on the layer above, and a
        // first clip that runs on past them.
        let s = song(
            "node t track
node m midi
node a note of=\"m\" at=0 len=960 key=60
node b note of=\"m\" at=1920 len=3840 key=61
node w midi
node x note of=\"w\" at=960 len=960 key=70
node c0 clip track=\"t\" source=\"m\" at=0 len=7680
node c1 clip track=\"t\" source=\"w\" at=1920 len=1920 layer=1
node o clip track=\"u\" source=\"w\" at=1920 len=1920 layer=1
node u track",
        );
        let notes: Vec<(f64, f64, u8)> = s.tracks["t"]
            .notes
            .iter()
            .map(|n| (n.on, n.off, n.key))
            .collect();
        // Key 61 starts under the higher layer: not heard. Key 60 is before
        // it. The take's note sounds; a clip on another track does not cover.
        assert_eq!(notes, [(0.0, 1.0, 60), (3.0, 4.0, 70)]);
        // A note that runs into a higher layer stops where it begins.
        let s = song(
            "node t track
node m midi
node a note of=\"m\" at=0 len=3840 key=60
node w midi
node c0 clip track=\"t\" source=\"m\" at=0 len=7680
node c1 clip track=\"t\" source=\"w\" at=1920 len=1920 layer=2",
        );
        assert_eq!(s.tracks["t"].notes[0].off, 2.0);
        // A muted take does not cover what is under it.
        let s = song(
            "node t track
node m midi
node a note of=\"m\" at=1920 len=960 key=60
node w midi
node c0 clip track=\"t\" source=\"m\" at=0 len=7680
node c1 clip track=\"t\" source=\"w\" at=1920 len=1920 layer=1 mute=1",
        );
        assert_eq!(s.tracks["t"].notes.len(), 1);
    }

    #[test]
    fn an_audio_clip_plays_its_sound_where_no_higher_layer_lies() {
        let hash = "ab".repeat(32);
        let s = song(&format!(
            "node t track
node a audio name=\"Take 1\" sound=blob:{hash}:rec.wav frames=96000 rate=48000 channels=1
node m midi
node c0 clip track=\"t\" source=\"a\" at=960 len=3840 start=480
node c1 clip track=\"t\" source=\"m\" at=1920 len=960 layer=1
node c2 clip track=\"t\" source=\"a\" at=7680 len=960 mute=1"
        ));
        let audio = &s.tracks["t"].audio;
        let pieces: Vec<(f64, f64, f64, f64)> = audio
            .iter()
            .map(|a| (a.on, a.off, a.origin, a.start))
            .collect();
        assert_eq!(pieces, [(1.0, 2.0, 1.0, 480.0), (3.0, 5.0, 1.0, 480.0)]);
        assert_eq!(audio[0].sound, [0xab; 32]);
        assert_eq!(s.sounds().len(), 1);
        assert!(s.tracks["t"].notes.is_empty());
        // An audio node without a sound is no source.
        let s = song("node t track\nnode a audio\nnode c clip track=\"t\" source=\"a\"");
        assert!(s.tracks["t"].audio.is_empty());
    }

    #[test]
    fn an_audio_clip_carries_its_gain_and_fades_in_beats() {
        let hash = "cd".repeat(32);
        let s = song(&format!(
            "node t track
node a audio sound=blob:{hash}:f.wav frames=48000
node w midi
node c0 clip track=\"t\" source=\"a\" at=960 len=3840 gain=0.5 fade_in=480 fade_out=9000 fade_out_curve=\"constantPower\"
node c1 clip track=\"t\" source=\"w\" at=1920 len=960 layer=1"
        ));
        let audio = &s.tracks["t"].audio;
        // Two pieces around the layer above, each with the whole clip's
        // fades and gain; a fade longer than its clip lasts as long as it.
        assert_eq!(audio.len(), 2);
        for piece in audio {
            assert_eq!((piece.origin, piece.end, piece.gain), (1.0, 5.0, 0.5));
            assert_eq!(piece.fade_in, (0.5, Curve::Linear));
            assert_eq!(piece.fade_out, (4.0, Curve::ConstantPower));
            // Both pieces are of one clip, by its id.
            assert_eq!(piece.clip, clip_key("c0"));
        }
        assert_ne!(clip_key("c0"), clip_key("c1"));
        // No gain is 1, and no fade is none.
        let s = song(&format!(
            "node t track\nnode a audio sound=blob:{hash}:f.wav\nnode c clip track=\"t\" source=\"a\""
        ));
        let piece = s.tracks["t"].audio[0];
        assert_eq!(piece.gain, 1.0);
        assert_eq!((piece.fade_in.0, piece.fade_out.0), (0.0, 0.0));
    }

    #[test]
    fn a_fade_has_a_curve_the_song_names() {
        let base = "node t track\nnode c clip track=\"t\" fade_in=10 fade_in_curve=\"slow\"";
        assert!(read("s", base).is_ok());
        let problems = read("s", &format!("{base}\nset c.fade_out_curve \"wobbly\""))
            .unwrap_err()
            .join("\n");
        assert!(
            problems.contains("c.fade_out_curve is \"wobbly\""),
            "{problems}"
        );
        assert!(read("s", &format!("{base}\nset c.fade_in 0.5")).is_err());
        assert!(read("s", &format!("{base}\nset c.gain 5")).is_err());
        assert!(read("s", &format!("{base}\nset c.gain -1")).is_err());
    }

    #[test]
    fn the_curves_rise_from_silence_to_the_full_gain() {
        for name in Curve::NAMES {
            let curve = Curve::parse(name).unwrap();
            assert_eq!(curve.gain(0.0), 0.0, "{name}");
            assert!((curve.gain(1.0) - 1.0).abs() < 1e-6, "{name}");
            // Each rises all the way.
            let mut last = 0.0;
            for k in 1..=100 {
                let g = curve.gain(k as f32 / 100.0);
                assert!(g >= last, "{name} at {k}");
                last = g;
            }
        }
        let half = |name| Curve::parse(name).unwrap().gain(0.5);
        assert_eq!(half("linear"), 0.5);
        assert!((half("constantPower") - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-6);
        assert_eq!(half("fast"), 0.75);
        assert_eq!(half("slow"), 0.25);
        assert!((half("symmetric") - 0.5).abs() < 1e-6);
        assert_eq!(Curve::parse(""), Some(Curve::Linear));
        assert_eq!(Curve::parse("Linear"), None);
    }

    #[test]
    fn ppq_says_how_long_a_beat_is() {
        let s = song(
            "node song song ppq=96
node t track
node m midi
node a note of=\"m\" at=48 len=96
node k clip track=\"t\" source=\"m\" len=960",
        );
        assert_eq!(
            (s.tracks["t"].notes[0].on, s.tracks["t"].notes[0].off),
            (0.5, 1.5)
        );
    }
}
