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
//! The sound may be one recorded or a file brought into the song: a sound
//! file (`oj-sound`) kept beside the patch, as any blob is. Its `gain` (1 when it does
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
//! A clip that goes `through` effects of the patch, named by their ids with
//! a space between, has them switched on while it is heard: each is a node
//! with an input `on` ([`oj_core::KindSpec::switched`]) that the patch has
//! off (`on=0`), so its track is heard without it everywhere else.
//!
//! An `automation` node is a lane: points (`at:value`, ticks and the
//! value there) that move one value input of the patch, `target`
//! (`node.port`), or the `gain` or `pan` of its `track`, as the playhead
//! goes. Its `state` is `Play` (the default) or `Off`, which leaves the
//! input alone; its `interp` is `Discrete` (the default: each point holds
//! until the next) or `Linear` (a straight line from one point to the next,
//! in ticks). A lane of a track's `gain` is in decibels, as the old app's
//! were: -60 and below is silence.
//!
//! Nothing here belongs to the core: the kinds of a song are this
//! plugin's, written as manifests and checked by the core's compiler as
//! any manifest is.

use oj_core::order::{gathered, sort_by};
use oj_core::{parse_kind, Const, Kinds, Node, Patch, ON};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

/// The ticks a beat has when a song does not say.
pub const PPQ: f64 = 960.0;

/// The furthest tick a song may name: the largest whole number a number of
/// the core holds exactly.
pub const MAX_TICK: f64 = 16_777_216.0;

/// The manifests of the kinds a song is made of.
pub const SONG_KINDS: [&str; 8] = [
    "kind song
in ppq value default=960 min=1 max=100000
in name value text
in key value text",
    "kind track
in name value text
in colour value colour default=0,0,0,0
in order value default=0 min=-1000000 max=1000000
in mute value default=0 min=0 max=1
in solo value default=0 min=0 max=1
in gain value default=1 min=0 max=4 unit=x
in pan value default=0 min=-1 max=1
in into value text
in aside value default=0 min=0 max=1
in shared value default=0 min=0 max=1",
    "kind midi
in name value text
in len value default=3840 min=0 max=16777216 unit=ticks
in bend value text
in wheel value text",
    "kind audio
in name value text
in sound value bytes
in frames value default=0 min=0 max=1000000000
in rate value default=48000 min=1 max=1000000
in channels value default=1 min=1 max=2
in bpm value default=0 min=0 max=1000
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
in round value default=0 min=0 max=16777216 unit=ticks
in into value default=0 min=0 max=16777216 unit=ticks
in mute value default=0 min=0 max=1
in name value text
in layer value default=0 min=0 max=1000000
in gain value default=1 min=0 max=4 unit=x
in gain_points value text
in fade_in value default=0 min=0 max=16777216 unit=ticks
in fade_out value default=0 min=0 max=16777216 unit=ticks
in fade_in_curve value text
in fade_out_curve value text
in through value text",
    "kind location
in type value text
in at value default=0 min=0 max=16777216 unit=ticks
in end value default=-1 min=-1 max=16777216 unit=ticks
in name value text",
    "kind automation
in track value text
in target value text
in state value text
in interp value text
in points value text",
];

/// What a hand does beside the keys, by the output of the keyboard and the
/// input of the instrument it plays, and how far each goes: the pitch strip
/// and the modulation wheel. A `midi` source holds the line of each along its
/// notes under the same name.
pub const STRIPS: [(&str, f32, f32); 2] = [("bend", -1.0, 1.0), ("wheel", 0.0, 1.0)];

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
    (
        "clip",
        &["at", "len", "start", "round", "into", "fade_in", "fade_out"],
    ),
    ("location", &["at", "end"]),
];

/// What is wrong with a song, if anything: a kind that is not a song's,
/// a value out of its range, a tick that is not a whole number, a fade's
/// curve that is none of [`Curve`]'s, a lane whose target, state, way
/// between points or points cannot be read, a wire (nothing in a song is wired),
/// or more than one `song` node.
pub fn check(song: &Patch) -> Result<(), Vec<String>> {
    check_part(song, &[])
}

/// [`check`] of a part of a song: `part` holds some of its nodes, and
/// `heads` are the ids of the nodes of kind `song` the rest of it holds.
/// Nothing in a sound song is wired, so a node of it is wrong or not by
/// itself, but for there being one `song` node: a song that was sound is
/// sound after a change when the nodes the change touched are, checked
/// here with the heads of the rest.
pub fn check_part(part: &Patch, heads: &[&str]) -> Result<(), Vec<String>> {
    let song = part;
    let mut problems: Vec<String> = song
        .wires
        .iter()
        .map(|w| format!("wire {} -> {}: nothing in a song is wired", w.from, w.to))
        .collect();
    let mut heads: Vec<&str> = heads.to_vec();
    for node in &song.nodes {
        match node.kind.as_str() {
            "song" => heads.push(node.id.as_str()),
            "clip" => {
                for port in ["fade_in_curve", "fade_out_curve"] {
                    let set = node.sets.iter().rev().find(|(name, _)| name == port);
                    if let Some((_, Const::Text(name))) = set
                        && Curve::parse(name).is_none()
                    {
                        problems.push(format!(
                            "{}.{port} is \"{name}\": a fade's curve is one of {}",
                            node.id,
                            Curve::NAMES.join(", ")
                        ));
                    }
                }
                let wrong = match parse_points(text(node, "gain_points")) {
                    Err(why) => Some(why),
                    Ok(points) => (points.iter())
                        .find(|(_, by)| !(0.0..=4.0).contains(by))
                        .map(|(at, by)| format!("the point {at}:{by} is no gain from 0 to 4")),
                };
                problems.extend(wrong.map(|why| format!("{}.gain_points: {why}", node.id)));
            }
            "automation" => problems.extend(lane_problems(node)),
            "midi" => {
                for (port, min, max) in STRIPS {
                    let wrong = match parse_points(text(node, port)) {
                        Err(why) => Some(why),
                        Ok(points) => (points.iter()).find(|(_, v)| !(min..=max).contains(v)).map(
                            |(at, v)| format!("the point {at}:{v} is not from {min} to {max}"),
                        ),
                    };
                    problems.extend(wrong.map(|why| format!("{}.{port}: {why}", node.id)));
                }
            }
            _ => {}
        }
        if let Some((_, ports)) = TICKS.iter().find(|(kind, _)| *kind == node.kind) {
            for port in *ports {
                let set = node.sets.iter().rev().find(|(name, _)| name == port);
                let fraction =
                    set.and_then(|(_, value)| value.number().filter(|v| v.fract() != 0.0));
                if let Some(v) = fraction {
                    problems.push(format!(
                        "{}.{port} is {v}: ticks are whole numbers",
                        node.id
                    ));
                }
            }
        }
    }
    if heads.len() > 1 {
        problems.push(format!(
            "a song has one node of kind song, and this one has {} ({})",
            heads.len(),
            heads.join(", ")
        ));
    }
    // Read once: each edit of a song comes through here.
    static KINDS: LazyLock<Kinds> = LazyLock::new(song_kinds);
    if let Err(errors) = oj_core::check_unwired(song, &KINDS) {
        problems.extend(errors.iter().map(|e| {
            let text = e.to_string();
            match text.contains("unknown kind") {
                true => format!(
                    "{text} (a song holds song, track, midi, audio, note, clip, location and automation)"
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
    /// The gain of the clip it is in, from 0 to 4: what the track is
    /// played at from here until a note of another clip begins.
    pub gain: f32,
    /// The line that gain follows along its clip: which of its track's
    /// [`Swell`]s, for a clip that has one.
    pub swell: Option<usize>,
}

/// The line a clip's gain follows along the clip.
#[derive(Debug, Clone, PartialEq)]
pub struct Swell {
    /// For each of its points its beat in the song, and the cube root of
    /// what the clip's gain is multiplied by there. In order; at least one.
    points: Vec<(f64, f32)>,
}

impl Swell {
    /// The line a checked clip's `gain_points` draw, for a clip of `gain`
    /// that begins at the tick `at`: with both, no more than four times.
    fn of(points: &str, gain: f32, at: f64, ppq: f64) -> Option<Swell> {
        let most = 4.0 / gain.max(1.0);
        let points: Vec<(f64, f32)> = (parse_points(points).ok()?.into_iter())
            .map(|(tick, by)| ((at + tick) / ppq, libm::cbrtf(by.clamp(0.0, most))))
            .collect();
        (!points.is_empty()).then_some(Swell { points })
    }

    /// Its points. Between two of them the cube root goes straight from one
    /// to the other, so a line is heard to rise as evenly as it is drawn;
    /// before the first and after the last it stays as it is there.
    pub fn points(&self) -> &[(f64, f32)] {
        &self.points
    }

    /// What the gain is multiplied by at `beat`.
    pub fn gain(&self, beat: f64) -> f32 {
        let next = self.points.partition_point(|(at, _)| *at <= beat);
        let (from, a) = self.points[next.saturating_sub(1)];
        let root = match self.points.get(next) {
            Some((to, b)) if next > 0 => a + (b - a) * ((beat - from) / (to - from)) as f32,
            _ => a,
        };
        root * root * root
    }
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

/// What a lane moves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// The gain of its track, which its `timeline.track` node gives on its
    /// `gain` output. The lane's values are decibels.
    Gain,
    /// The pan of its track, from -1 (left) to 1 (right): its node's `pan`.
    Pan,
    /// A value input of the patch, written `node.port` as an op names it.
    Input(String),
    /// The input of this name, one of [`STRIPS`], of whatever the notes of
    /// its track play: a lane made of the clips on it ([`strips`]).
    Played(&'static str),
}

impl Target {
    /// The target a lane's `target` names: `gain`, `pan` or `node.port`.
    /// Nothing for an empty text, which moves nothing, and an error for a
    /// text that is none of those.
    pub fn parse(text: &str) -> Result<Option<Target>, String> {
        match text {
            "" => Ok(None),
            "gain" => Ok(Some(Target::Gain)),
            "pan" => Ok(Some(Target::Pan)),
            _ => {
                // Node ids may hold dots, port names may not.
                let fine = |c: char| c.is_ascii_alphanumeric() || "_.-".contains(c);
                match text.rsplit_once('.') {
                    Some((node, port))
                        if !node.is_empty()
                            && !port.is_empty()
                            && node.chars().all(fine)
                            && port.chars().all(|c| c != '.' && fine(c)) =>
                    {
                        Ok(Some(Target::Input(text.to_string())))
                    }
                    _ => Err(format!(
                        "\"{text}\" is no target: a lane moves `gain` or `pan` of its track, or a value input `node.port`"
                    )),
                }
            }
        }
    }
}

/// The lowest gain a lane of a track's gain gives, in decibels: at or
/// below it the track is silent, as in the old app.
pub const LANE_FLOOR_DB: f64 = -60.0;

/// One lane of automation, as the timeline plays it.
#[derive(Debug, Clone, PartialEq)]
pub struct Lane {
    /// The id of its `automation` node.
    pub id: String,
    /// The track it belongs to: its gain and pan, and the transport its
    /// node follows.
    pub track: String,
    /// What it moves.
    pub target: Target,
    /// Whether it plays (`Play`); a lane that is `Off` leaves its target
    /// alone.
    pub playing: bool,
    /// Whether it goes in a straight line from one point to the next
    /// (`Linear`) rather than holding each until the next (`Discrete`).
    pub linear: bool,
    /// Its points, in beats and the value there, in the order of their
    /// beats; points on the same beat in the order the song wrote them.
    pub points: Vec<(f64, f32)>,
    /// Whether it only ever turns its target up from what the patch sets it
    /// to: a lane made of the clips that go through an effect ([`through`]).
    pub lifts: bool,
}

impl Lane {
    /// The lane's own value at `beat`, as its points say: before the first
    /// point the first one's, after the last the last one's. On a point's
    /// beat it has that point's value (the last one's, where several share
    /// it), and so a step of a `Discrete` lane falls on its beat. Nothing
    /// for a lane of no points.
    pub fn at(&self, beat: f64) -> Option<f32> {
        on_line(&self.points, self.linear, beat)
    }

    /// Whether the line lies at 0 around `beat`, and says nothing there.
    fn rests(&self, beat: f64) -> bool {
        let k = self.points.partition_point(|(at, _)| *at <= beat);
        let around = &self.points[k.saturating_sub(1)..(k + 1).min(self.points.len())];
        around.iter().all(|(_, v)| *v == 0.0)
    }

    /// What the lane gives its target at `beat`: a gain from its decibels
    /// (0 at [`LANE_FLOOR_DB`] and below, 4 at most), a pan from -1 to 1,
    /// and an input's value as it is (the input clamps it to its range).
    pub fn value(&self, beat: f64) -> Option<f32> {
        let v = self.at(beat)?;
        Some(match self.target {
            Target::Gain => gain_of_db(v as f64),
            Target::Pan => v.clamp(-1.0, 1.0),
            Target::Input(_) => v,
            // Between two bends the strip is the hand's.
            Target::Played(_) if self.rests(beat) => return None,
            Target::Played(_) => v,
        })
    }
}

/// What a line of points gives at `at`: see [`Lane::at`].
fn on_line(points: &[(f64, f32)], linear: bool, at: f64) -> Option<f32> {
    let first = points.first()?;
    let k = points.partition_point(|(point, _)| *point <= at);
    if k == 0 {
        return Some(first.1);
    }
    let (a, va) = points[k - 1];
    let Some(&(b, vb)) = points.get(k) else {
        return Some(va);
    };
    if !linear || b <= a {
        return Some(va);
    }
    let x = (at - a) / (b - a);
    Some((va as f64 + (vb as f64 - va as f64) * x) as f32)
}

/// A gain from decibels, as the old app's mixer and lanes read them.
pub fn gain_of_db(db: f64) -> f32 {
    if db <= LANE_FLOOR_DB {
        return 0.0;
    }
    (libm::pow(10.0, db / 20.0) as f32).clamp(0.0, 4.0)
}

/// A lane's points as `points` writes them: `at:value` words, the tick
/// first. An error says which word cannot be read.
pub fn parse_points(text: &str) -> Result<Vec<(f64, f32)>, String> {
    let mut points = Vec::new();
    for word in text.split_whitespace() {
        let read = word.split_once(':').and_then(|(at, value)| {
            let at: f64 = at.parse().ok()?;
            let value: f32 = value.parse().ok()?;
            (at.is_finite() && value.is_finite()).then_some((at, value))
        });
        match read {
            Some((at, _)) if at.fract() != 0.0 || !(0.0..=MAX_TICK).contains(&at) => {
                return Err(format!(
                    "the point \"{word}\" is at no whole tick from 0 to {MAX_TICK}"
                ))
            }
            // A tick of -0 is the tick 0: it sorts with the others on 0, in
            // the order they are written.
            Some((at, value)) => points.push((at + 0.0, value)),
            None => {
                return Err(format!(
                    "\"{word}\" is no point: a point is `tick:value`, such as 960:0.5"
                ))
            }
        }
    }
    sort_by(&mut points, |a, b| a.0.total_cmp(&b.0));
    Ok(points)
}

/// What is wrong with the `automation` node `node`, if anything.
fn lane_problems(node: &Node) -> Vec<String> {
    let mut problems = Vec::new();
    let id = &node.id;
    if let Err(why) = Target::parse(text(node, "target")) {
        problems.push(format!("{id}.target: {why}"));
    }
    let state = text(node, "state");
    if !["", "Play", "Off"].contains(&state) {
        problems.push(format!(
            "{id}.state is \"{state}\": a lane is \"Play\" or \"Off\""
        ));
    }
    let interp = text(node, "interp");
    if !["", "Discrete", "Linear"].contains(&interp) {
        problems.push(format!(
            "{id}.interp is \"{interp}\": a lane is \"Discrete\" or \"Linear\""
        ));
    }
    if let Err(why) = parse_points(text(node, "points")) {
        problems.push(format!("{id}.points: {why}"));
    }
    problems
}

/// A stretch of a recorded sound as a track plays it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Audio {
    /// Where it is heard from, in beats.
    pub on: f64,
    /// Where it stops being heard, after `on`.
    pub off: f64,
    /// The beat the sound's frame `start` falls on, and the sound plays on
    /// at its own rate from it: where its clip begins, or for a clip that
    /// repeats where this round of it does.
    pub origin: f64,
    /// The frame of the sound heard at `origin`.
    pub start: f64,
    /// Where its clip begins, in beats: where its fade in starts.
    pub from: f64,
    /// Where its clip ends, in beats: where its fade out ends.
    pub end: f64,
    /// The beats a minute the sound was made at, for one that follows the
    /// song's tempo and keeps its key; 0 for one that plays at its own speed.
    pub bpm: f64,
    /// The clip's gain: 1 plays the sound as it is.
    pub gain: f32,
    /// The line that gain follows along the clip, as a [`Note`]'s.
    pub swell: Option<usize>,
    /// How long the clip's fade in lasts from `from`, in beats (0 for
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
    /// Whether it is heard: not muted, and soloed when any track is, or the
    /// group it is in is, or a track in it. A solo leaves one that stands
    /// beside the song (`aside`) as it is.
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
    /// The lines the gains of its clips follow, for the clips that have one.
    pub swells: Vec<Swell>,
    /// Prefix maximum of `Audio::off` over `audio`, so the conductor can skip
    /// finished audio clips in O(log N) on seeks and O(1) amortized while playing.
    pub(crate) audio_max_off: Vec<f64>,
}

/// Whether the track `n` is soloed. An effect that tracks share is not: alone
/// there would be nothing to hear of it.
fn soloed(n: &Node) -> bool {
    number(n, "solo", 0.0) >= 0.5 && !shared(n)
}

/// Whether the track `n` is an effect that other tracks share, each sending a
/// part of its sound there: soloed, a track is heard with its part of it.
fn shared(n: &Node) -> bool {
    number(n, "shared", 0.0) >= 0.5
}

/// Whether the track `n` stands beside the song, to compare it with: it is no
/// part of it, plays on when another is soloed, and the song does not wait for
/// its end.
pub(crate) fn aside(n: &Node) -> bool {
    number(n, "aside", 0.0) >= 0.5
}

/// Leave only the track `track` to be heard, or a few with a comma between
/// them (`kick,bass`), for a file of their own: through
/// its effects, its level, the groups it is in and what it shares with others,
/// as in the song, and past the master, which is for all of it together. So
/// the files of all tracks, one on the other, are the song before its master.
pub fn only(patch: &mut Patch, song: &mut Patch, track: &str) -> Result<(), Vec<String>> {
    let some: BTreeSet<&str> = track.split(',').collect();
    let is = |id: &str| (song.nodes.iter()).any(|n| n.kind == "track" && n.id == id);
    if let Some(track) = some.iter().find(|id| !is(id)) {
        return Err(vec![format!("the song has no track '{track}'")]);
    }
    for n in song.nodes.iter_mut().filter(|n| n.kind == "track") {
        n.sets.retain(|(name, _)| name != "solo");
        if some.contains(&*n.id) {
            n.sets.push(("solo".to_string(), Const::Number(1.0)));
        }
    }
    let masters: BTreeSet<String> = (patch.nodes.iter_mut())
        .filter(|n| n.kind == "audio.master")
        .map(|n| {
            n.sets.retain(|(name, _)| name != ON);
            n.sets.push((ON.to_string(), Const::Number(0.0)));
            n.id.clone()
        })
        .collect();
    (patch.wires).retain(|w| w.to.port != ON || !masters.contains(&w.to.node));
    leave_out_the_silent(patch, &Solo::of(song));
    Ok(())
}

/// Take out of `patch` what no speaker hears once the tracks that `solo` does
/// not let are muted, so that it is not worked out: what a track's `level` or
/// `muted` silences gives nothing on, and what only leads there is heard nowhere. The
/// tracks and what keeps their time stay, for the song is as long as all of them.
fn leave_out_the_silent(patch: &mut Patch, solo: &Solo) {
    let kind: BTreeMap<&str, &str> = (patch.nodes.iter()).map(|n| (&*n.id, &*n.kind)).collect();
    let is = |id: &str, kinds: &[&str]| kind.get(id).is_some_and(|kind| kinds.contains(kind));
    let silent: BTreeSet<&str> = (patch.wires.iter())
        .filter(|w| {
            matches!(
                (&*w.from.port, &*w.to.port),
                ("level", "gain" | "volume") | ("muted", "mute")
            )
        })
        .filter(|w| is(&w.from.node, &[crate::TRACK_KIND]) && !solo.lets(&w.from.node))
        .map(|w| &*w.to.node)
        .collect();
    let mut into: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for w in &patch.wires {
        into.entry(&w.to.node).or_default().push(&w.from.node);
    }
    let ends = ["audio.out", "ctl.transport", crate::TRACK_KIND];
    let mut to_do: Vec<&str> = kind.keys().copied().filter(|id| is(id, &ends)).collect();
    let mut needed: BTreeSet<String> = BTreeSet::new();
    while let Some(id) = to_do.pop() {
        if !silent.contains(id) && needed.insert(id.to_string()) {
            to_do.extend(into.get(id).into_iter().flatten());
        }
    }
    (patch.nodes).retain(|n| needed.contains(&n.id));
    (patch.wires).retain(|w| needed.contains(&w.from.node) && needed.contains(&w.to.node));
}

/// Which tracks the solos of a song leave to be heard.
struct Solo<'a>(Option<BTreeSet<&'a str>>);

impl<'a> Solo<'a> {
    /// With none soloed, all. Else those that are, with all that is in them,
    /// and what tracks share, each with every group it is in, which its sound
    /// goes through.
    fn of(song: &'a Patch) -> Solo<'a> {
        let tracks = || song.nodes.iter().filter(|n| n.kind == "track");
        if !tracks().any(soloed) {
            return Solo(None);
        }
        let own: BTreeSet<&str> = tracks().filter(|n| soloed(n)).map(|n| &*n.id).collect();
        let into: BTreeMap<&str, &str> = tracks().map(|n| (&*n.id, text(n, "into"))).collect();
        let mut heard = own.clone();
        let goes_along: BTreeSet<&str> = tracks().filter(|n| shared(n)).map(|n| &*n.id).collect();
        for id in into.keys() {
            // A group that would be in itself goes round once.
            let mut way = vec![*id];
            while let Some(up) = into.get(way[way.len() - 1]) {
                if up.is_empty() || way.contains(up) {
                    break;
                }
                way.push(up);
            }
            if own.contains(id) || goes_along.contains(id) {
                heard.extend(&way);
            } else if way.iter().any(|up| own.contains(up)) {
                heard.insert(id);
            }
        }
        Solo(Some(heard))
    }

    fn lets(&self, id: &str) -> bool {
        self.0.as_ref().is_none_or(|heard| heard.contains(id))
    }
}

/// A song as the timeline plays it: each track's notes in beats, worked
/// out from its clips and their sources. The song of no song file is the
/// one of an empty file, so that [`Song::update`] can start from it.
#[derive(Debug, Clone, PartialEq)]
pub struct Song {
    /// The ticks of a beat.
    pub ppq: f64,
    /// The tracks, by id.
    pub tracks: BTreeMap<String, Track>,
    /// The lanes of automation, in the order of their ids. A lane whose
    /// target is empty is left out. After them those of the effects its
    /// clips go through.
    pub lanes: Vec<Lane>,
}

fn number(node: &Node, port: &str, default: f64) -> f64 {
    let set = node.sets.iter().rev().find(|(name, _)| name == port);
    match set.and_then(|(_, value)| value.number()) {
        Some(value) => value as f64,
        None => default,
    }
}

pub(crate) fn text<'a>(node: &'a Node, port: &str) -> &'a str {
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

/// The most rounds a clip that repeats plays: enough for hours of a beat,
/// and a bound on what a few words of a song file can ask for.
const MOST_ROUNDS: u32 = 4096;

/// One time a clip plays its source through, in ticks of the song.
struct Round {
    /// Where its source's `start` falls, which can lie before the clip.
    origin: f64,
    /// What of it is in the clip.
    from: f64,
    to: f64,
}

/// The rounds of the clip `clip`. One of no `round` plays its source once,
/// from `start` for its length. One that repeats plays the `round` ticks from
/// `start` again and again for its length, and begins `into` the first.
fn rounds(clip: &Node) -> impl Iterator<Item = Round> + use<> {
    let at = number(clip, "at", 0.0);
    let end = at + number(clip, "len", 3840.0);
    let round = number(clip, "round", 0.0);
    let repeats = round >= 1.0;
    let first = match repeats {
        true => at - number(clip, "into", 0.0) % round,
        false => at,
    };
    (0..if repeats { MOST_ROUNDS } else { 1 })
        .map(move |k| {
            let origin = first + f64::from(k) * round;
            let to = if repeats {
                end.min(origin + round)
            } else {
                end
            };
            Round {
                origin,
                from: origin.max(at),
                to,
            }
        })
        .take_while(move |round| round.from < end)
}

/// What is left of `from..to` once each of `over` is taken out of it.
fn uncovered(from: f64, to: f64, over: &[(f64, f64)]) -> Vec<(f64, f64)> {
    if over.is_empty() {
        return if to > from {
            vec![(from, to)]
        } else {
            Vec::new()
        };
    }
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

/// Unmuted clips on one track (`(clip, from, to, layer)`) and the highest
/// layer among them, so clips on the top layer skip occlusion scans in O(1).
struct TrackClips<'a> {
    clips: Vec<(&'a Node, f64, f64, f64)>,
    max_layer: f64,
}

impl<'a> TrackClips<'a> {
    fn above(&self, layer: f64) -> Vec<(f64, f64)> {
        if layer >= self.max_layer {
            return Vec::new();
        }
        self.clips
            .iter()
            .filter(|(_, _, _, other_layer)| *other_layer > layer)
            .map(|(_, from, to, _)| (*from, *to))
            .collect()
    }
}

/// The tracks of `song` that are heard, and every unmuted clip grouped by track.
fn heard_and_clips<'a>(
    song: &'a Patch,
    solo: &Solo,
) -> (BTreeSet<&'a str>, BTreeMap<&'a str, TrackClips<'a>>) {
    let mut audible = BTreeSet::new();
    let mut by_track: BTreeMap<&'a str, TrackClips<'a>> = BTreeMap::new();
    for n in &song.nodes {
        match n.kind.as_str() {
            "track" => {
                if number(n, "mute", 0.0) < 0.5 && (aside(n) || solo.lets(&n.id)) {
                    audible.insert(n.id.as_str());
                }
            }
            "clip" if number(n, "mute", 0.0) < 0.5 => {
                let at = number(n, "at", 0.0);
                let to = at + number(n, "len", 3840.0);
                let layer = number(n, "layer", 0.0);
                let entry = by_track
                    .entry(text(n, "track"))
                    .or_insert_with(|| TrackClips {
                        clips: Vec::new(),
                        max_layer: f64::NEG_INFINITY,
                    });
                entry.max_layer = entry.max_layer.max(layer);
                entry.clips.push((n, at, to, layer));
            }
            _ => {}
        }
    }
    (audible, by_track)
}

/// The lanes that switch on the effects that clips of `song` go `through`:
/// one for each effect, at 1 while a clip that names it is heard and at 0
/// while none is.
fn through(
    song: &Patch,
    audible: &BTreeSet<&str>,
    by_track: &BTreeMap<&str, TrackClips<'_>>,
    ppq: f64,
) -> Vec<Lane> {
    /// The track an effect of clips is on, and the ticks it is heard in.
    type On<'a> = (&'a str, Vec<(f64, f64)>);
    let mut on: BTreeMap<&str, On> = BTreeMap::new();
    for clip in &song.nodes {
        if clip.kind != "clip" || number(clip, "mute", 0.0) >= 0.5 {
            continue;
        }
        let through_str = text(clip, "through");
        if through_str.is_empty() {
            continue;
        }
        let track = text(clip, "track");
        let at = number(clip, "at", 0.0);
        let to = at + number(clip, "len", 3840.0);
        let layer = number(clip, "layer", 0.0);
        let heard = audible.contains(track).then(|| {
            let over = by_track
                .get(track)
                .map_or_else(Vec::new, |tc| tc.above(layer));
            uncovered(at, to, &over)
        });
        for effect in through_str.split_whitespace() {
            let (_, spans) = on.entry(effect).or_insert((track, Vec::new()));
            spans.extend(heard.iter().flatten().filter(|(from, to)| to > from));
        }
    }
    let lane = |(effect, (track, mut spans)): (&str, On)| {
        sort_by(&mut spans, |a, b| a.0.total_cmp(&b.0));
        let mut points: Vec<(f64, f32)> = vec![(0.0, 0.0)];
        for (from, to) in spans {
            let (from, to) = (from / ppq, to / ppq);
            match points.last_mut() {
                // It goes on from the clip before, or lies in it.
                Some((end, _)) if *end >= from && *end > 0.0 => *end = end.max(to),
                _ => points.extend([(from, 1.0), (to, 0.0)]),
            }
        }
        Lane {
            id: String::new(),
            track: track.to_string(),
            target: Target::Input(format!("{effect}.{}", oj_core::ON)),
            playing: true,
            linear: false,
            points,
            lifts: true,
        }
    };
    on.into_iter().map(lane).collect()
}

/// The lanes of what was bent and wheeled as the notes of the song were
/// played: for each track and each of [`STRIPS`] the lines its clips' sources
/// hold, where the clips play them and in every round, and 0 between them.
fn strips(
    song: &Patch,
    audible: &BTreeSet<&str>,
    by_track: &BTreeMap<&str, TrackClips<'_>>,
    sources: &BTreeMap<&str, &Node>,
    ppq: f64,
) -> Vec<Lane> {
    let mut lanes = Vec::new();
    if sources.is_empty() {
        return lanes;
    }
    for track in song.nodes.iter().filter(|n| n.kind == "track") {
        if !audible.contains(track.id.as_str()) {
            continue;
        }
        let Some(tc) = by_track.get(track.id.as_str()) else {
            continue;
        };
        // Where the source of each clip is heard, and its first tick falls.
        let mut parts: Vec<(f64, f64, f64, &Node)> = Vec::new();
        for &(clip, _, _, layer) in &tc.clips {
            let Some(&source) = sources.get(text(clip, "source")) else {
                continue;
            };
            let over = tc.above(layer);
            let start = number(clip, "start", 0.0);
            for round in rounds(clip) {
                let origin = round.origin - start;
                for (from, to) in uncovered(round.from, round.to, &over) {
                    parts.push((from, to, origin, source));
                }
            }
        }
        sort_by(&mut parts, |a, b| a.0.total_cmp(&b.0));
        for (strip, ..) in STRIPS {
            let points = strip_line(&parts, strip, ppq);
            if !points.is_empty() {
                lanes.push(Lane {
                    id: String::new(),
                    track: track.id.clone(),
                    target: Target::Played(strip),
                    playing: true,
                    linear: true,
                    points,
                    lifts: false,
                });
            }
        }
    }
    lanes
}

/// The line of one strip along `parts` ([`strips`]), in beats.
fn strip_line(parts: &[(f64, f64, f64, &Node)], strip: &str, ppq: f64) -> Vec<(f64, f32)> {
    let mut points: Vec<(f64, f32)> = Vec::new();
    // The rounds of a loop read one line.
    let mut read: (&str, Vec<(f64, f32)>) = ("", Vec::new());
    let mut end = 0.0f64;
    for (from, to, origin, source) in parts {
        // Of two that lie on each other the first is bent to its end.
        let from = from.max(end);
        if text(source, strip).is_empty() || from >= *to {
            continue;
        }
        if read.0 != source.id {
            read = (
                &source.id,
                parse_points(text(source, strip)).unwrap_or_default(),
            );
        }
        let line = &read.1;
        let mut put = |tick: f64, value: f32| points.push((tick / ppq, value));
        put(from, 0.0);
        put(from, on_line(line, true, from - origin).unwrap_or(0.0));
        let mut last = on_line(line, true, to - origin).unwrap_or(0.0);
        for (tick, value) in line {
            let tick = origin + tick;
            if tick > from && tick < *to {
                put(tick, *value);
            } else if tick == *to {
                last = *value;
                break;
            }
        }
        // Cut in the middle of a bend, the strip is let go there.
        put(*to, last);
        put(*to, 0.0);
        end = *to;
    }
    points
}

impl Default for Song {
    fn default() -> Song {
        Song {
            ppq: PPQ,
            tracks: BTreeMap::new(),
            lanes: Vec::new(),
        }
    }
}

impl Song {
    /// The sounds the song's tracks play, by the hash of their bytes.
    pub fn sounds(&self) -> std::collections::BTreeSet<[u8; 32]> {
        gathered((self.tracks.values().flat_map(|t| t.audio.iter())).map(|audio| audio.sound))
    }

    /// The song a checked song file holds, as tracks of notes.
    ///
    /// A clip plays the notes of its source that sound inside its window,
    /// from `start` for `len` ticks: a note that began before the window is
    /// played from the clip's start, and one that runs past its end is cut
    /// there, as the old timeline did. A clip with a `round` plays that much
    /// of its source again and again ([`rounds`]). A clip of an audio source plays its
    /// sound where no clip of a higher layer lies, with its gain, the line that
    /// follows and its fades, which run over the whole clip whatever covers part of it. A muted clip, a clip of
    /// no length and a clip whose source is missing play nothing.
    pub fn from_patch(song: &Patch) -> Song {
        Song::build(song, None, true)
    }

    /// The song after a change of `song`, a checked song file, from this
    /// one, which it played before: `before` are the nodes the change
    /// touched as they were (those that were there), `after` as they are
    /// now. Only the tracks whose clips, sources or notes it touched are
    /// worked out again, so an edit of a large song costs in proportion to
    /// what it touched and to looking through the song once: the same song
    /// as [`Song::from_patch`] makes of it.
    pub fn update(&mut self, song: &Patch, before: &[Node], after: &[Node]) {
        let touched = || before.iter().chain(after);
        // The beat's ticks, or which tracks are heard, change them all.
        let heard = |nodes: &[Node]| -> BTreeSet<(String, bool, String)> {
            let tracks = nodes.iter().filter(|n| n.kind == "track");
            tracks
                .map(|n| (n.id.clone(), soloed(n), text(n, "into").to_string()))
                .filter(|(_, solo, into)| *solo || !into.is_empty())
                .collect()
        };
        if touched().any(|n| n.kind == "song") || heard(before) != heard(after) {
            *self = Song::from_patch(song);
            return;
        }
        let mut tracks: BTreeSet<&str> = BTreeSet::new();
        let mut sources: BTreeSet<&str> = BTreeSet::new();
        let mut rebuild_lanes = false;
        for node in touched() {
            if node.kind != "note" {
                rebuild_lanes = true;
            }
            let (set, id) = match node.kind.as_str() {
                "track" => (&mut tracks, node.id.as_str()),
                "clip" => (&mut tracks, text(node, "track")),
                "midi" | "audio" => (&mut sources, node.id.as_str()),
                "note" => (&mut sources, text(node, "of")),
                _ => continue,
            };
            set.insert(id);
        }
        // The tracks that show a source touched, through a clip.
        if !sources.is_empty() {
            for clip in song.nodes.iter().filter(|n| n.kind == "clip") {
                if sources.contains(text(clip, "source")) {
                    tracks.insert(text(clip, "track"));
                }
            }
        }
        let made = Song::build(song, Some(&tracks), rebuild_lanes);
        for id in &tracks {
            self.tracks.remove(*id);
        }
        self.tracks.extend(made.tracks);
        if rebuild_lanes {
            self.lanes = made.lanes;
        }
    }

    /// The song `song` holds, with only the tracks `only` when given.
    fn build(song: &Patch, only: Option<&BTreeSet<&str>>, build_lanes: bool) -> Song {
        let head = song.nodes.iter().find(|n| n.kind == "song");
        let ppq = head.map_or(PPQ, |n| number(n, "ppq", PPQ)).max(1.0);
        let solo = Solo::of(song);
        let built = |track: &str| only.is_none_or(|only| only.contains(track));
        // The notes of the sources a clip of a track built shows.
        let mut shown: BTreeSet<&str> = BTreeSet::new();
        if only.is_some() {
            for clip in song.nodes.iter().filter(|n| n.kind == "clip") {
                if built(text(clip, "track")) {
                    shown.insert(text(clip, "source"));
                }
            }
        }
        let mut notes_of: BTreeMap<&str, Vec<&Node>> = BTreeMap::new();
        let mut sources: BTreeMap<&str, &Node> = BTreeMap::new();
        let mut tracks: BTreeMap<String, Track> = BTreeMap::new();
        let mut bent_sources: BTreeMap<&str, &Node> = BTreeMap::new();
        let mut has_through = false;
        let mut lanes: Vec<Lane> = Vec::new();
        for n in &song.nodes {
            match n.kind.as_str() {
                "note" => {
                    let of = text(n, "of");
                    if only.is_none() || shown.contains(of) {
                        notes_of.entry(of).or_default().push(n);
                    }
                }
                "midi" => {
                    sources.insert(n.id.as_str(), n);
                    if build_lanes && STRIPS.iter().any(|(s, ..)| !text(n, s).is_empty()) {
                        bent_sources.insert(n.id.as_str(), n);
                    }
                }
                "audio" => {
                    if blob(n, "sound").is_some() {
                        sources.insert(n.id.as_str(), n);
                    }
                }
                "track" if built(&n.id) => {
                    let muted = number(n, "mute", 0.0) >= 0.5;
                    let audible = !muted && (aside(n) || solo.lets(&n.id));
                    let track = Track {
                        audible,
                        gain: number(n, "gain", 1.0).clamp(0.0, 4.0) as f32,
                        pan: number(n, "pan", 0.0).clamp(-1.0, 1.0) as f32,
                        notes: Vec::new(),
                        audio: Vec::new(),
                        swells: Vec::new(),
                        audio_max_off: Vec::new(),
                    };
                    tracks.insert(n.id.clone(), track);
                }
                "clip" if build_lanes && !has_through => {
                    if number(n, "mute", 0.0) < 0.5 && !text(n, "through").is_empty() {
                        has_through = true;
                    }
                }
                "automation" if build_lanes => {
                    if let Ok(Some(target)) = Target::parse(text(n, "target")) {
                        lanes.push(Lane {
                            id: n.id.clone(),
                            track: text(n, "track").to_string(),
                            target,
                            playing: text(n, "state") != "Off",
                            linear: text(n, "interp") == "Linear",
                            points: (parse_points(text(n, "points")).unwrap_or_default())
                                .into_iter()
                                .map(|(at, value)| (at / ppq, value))
                                .collect(),
                            lifts: false,
                        });
                    }
                }
                _ => {}
            }
        }
        // Group active clips by track so higher-layer occlusion only checks
        // clips on the same track (and skips entirely when all share one layer).
        let mut clips_by_track: BTreeMap<&str, TrackClips<'_>> = BTreeMap::new();
        for n in &song.nodes {
            if n.kind != "clip" {
                continue;
            }
            let track_id = text(n, "track");
            if !tracks.get(track_id).is_some_and(|t| t.audible)
                || number(n, "mute", 0.0) >= 0.5
                || !sources.contains_key(text(n, "source"))
            {
                continue;
            }
            let len = number(n, "len", 3840.0);
            if len <= 0.0 {
                continue;
            }
            let at = number(n, "at", 0.0);
            let layer = number(n, "layer", 0.0);
            let entry = clips_by_track
                .entry(track_id)
                .or_insert_with(|| TrackClips {
                    clips: Vec::new(),
                    max_layer: f64::NEG_INFINITY,
                });
            entry.max_layer = entry.max_layer.max(layer);
            entry.clips.push((n, at, at + len, layer));
        }
        for (track_id, tc) in &clips_by_track {
            let Some(track) = tracks.get_mut(*track_id) else {
                continue;
            };
            for &(clip, at, end, layer) in &tc.clips {
                let source = text(clip, "source");
                let len = end - at;
                let start = number(clip, "start", 0.0);
                let gain = number(clip, "gain", 1.0).clamp(0.0, 4.0) as f32;
                let swell = Swell::of(text(clip, "gain_points"), gain, at, ppq).map(|swell| {
                    track.swells.push(swell);
                    track.swells.len() - 1
                });
                // Where clips of a higher layer on the same track lie: this one
                // is not heard there.
                let over = tc.above(layer);
                if let Some((n, sound)) =
                    (sources.get(source)).and_then(|n| Some((n, blob(n, "sound")?)))
                {
                    let bpm = number(n, "bpm", 0.0);
                    // A fade lasts at most as long as its clip.
                    let fade = |port: &str, curve: &str| {
                        let ticks = number(clip, port, 0.0).clamp(0.0, len);
                        let curve = Curve::parse(text(clip, curve)).unwrap_or_default();
                        (ticks / ppq, curve)
                    };
                    for round in rounds(clip) {
                        for (on, off) in uncovered(round.from, round.to, &over) {
                            track.audio.push(Audio {
                                on: on / ppq,
                                off: off / ppq,
                                origin: round.origin / ppq,
                                start: start.max(0.0),
                                from: at / ppq,
                                end: end / ppq,
                                bpm,
                                gain,
                                swell,
                                fade_in: fade("fade_in", "fade_in_curve"),
                                fade_out: fade("fade_out", "fade_out_curve"),
                                sound,
                                clip: clip_key(&clip.id),
                            });
                        }
                    }
                    continue;
                }
                let notes = notes_of.get(source).map_or(&[][..], Vec::as_slice);
                // A round is played as a clip of its own that stands there.
                for Round { origin, from, to } in rounds(clip) {
                    let start = start + (from - origin);
                    for note in notes {
                        let tick = number(note, "at", 0.0);
                        let note_end = tick + number(note, "len", 240.0).max(1.0);
                        if note_end <= start || tick >= start + (to - from) {
                            continue;
                        }
                        let on = from + (tick - start).max(0.0);
                        let mut off = to.min(from + (note_end - start));
                        if !over.is_empty() {
                            if over.iter().any(|(from, to)| on >= *from && on < *to) {
                                continue;
                            }
                            // A note that runs under a higher layer stops where it begins.
                            for (from, _) in &over {
                                if *from > on && *from < off {
                                    off = *from;
                                }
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
                            gain,
                            swell,
                        });
                    }
                }
            }
        }
        if build_lanes {
            sort_by(&mut lanes, |a, b| a.id.cmp(&b.id));
            if has_through || !bent_sources.is_empty() {
                let (audible, by_track) = heard_and_clips(song, &solo);
                if has_through {
                    lanes.extend(through(song, &audible, &by_track, ppq));
                }
                if !bent_sources.is_empty() {
                    lanes.extend(strips(song, &audible, &by_track, &bent_sources, ppq));
                }
            }
        }
        for track in tracks.values_mut() {
            sort_by(&mut track.notes, |a, b| {
                a.on.total_cmp(&b.on).then(a.key.cmp(&b.key))
            });
            sort_by(&mut track.audio, |a, b| a.on.total_cmp(&b.on));
            let mut max_off = f64::NEG_INFINITY;
            track.audio_max_off = track
                .audio
                .iter()
                .map(|a| {
                    max_off = max_off.max(a.off);
                    max_off
                })
                .collect();
        }
        Song { ppq, tracks, lanes }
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
    fn an_effect_is_on_while_a_clip_that_goes_through_it_is_heard() {
        let text = "node t track
node u track
node m midi
node a clip track=\"t\" source=\"m\" at=0 len=960 through=\"verb\"
node b clip track=\"t\" source=\"m\" at=960 len=960 through=\"echo verb\"
node c clip track=\"t\" source=\"m\" at=3840 len=3840 through=\"verb\"
node d clip track=\"t\" source=\"m\" at=4800 len=960 layer=1
node e clip track=\"u\" source=\"m\" at=9600 len=960 through=\"echo\"";
        let at = |song: &Song, effect: &str, beat: f64| {
            let target = Target::Input(format!("{effect}.on"));
            let mut lanes = song.lanes.iter().filter(|l| l.target == target);
            let on = lanes.next().unwrap().at(beat).unwrap();
            assert!(lanes.next().is_none());
            on
        };
        let whole = song(text);
        let heard = |song: &Song, effect: &str| -> Vec<f64> {
            let beats = (0..12).map(f64::from);
            beats.filter(|b| at(song, effect, *b) == 1.0).collect()
        };
        // One take after another, and not where a take lies over it.
        assert_eq!(heard(&whole, "verb"), [0.0, 1.0, 4.0, 6.0, 7.0]);
        assert_eq!(heard(&whole, "echo"), [1.0, 10.0]);
        assert!(whole.lanes.iter().all(|l| l.lifts && l.playing));
        // One nobody hears switches nothing on, and an effect of no clip
        // that is heard is off.
        assert_eq!(
            heard(&song(&format!("{text}\nset c.mute 1")), "verb"),
            [0.0, 1.0]
        );
        assert_eq!(heard(&song(&format!("{text}\nset t.mute 1")), "verb"), []);
        assert_eq!(
            heard(&song(&format!("{text}\nset t.solo 1")), "echo"),
            [1.0]
        );
        // An edit of one track leaves what the others switch.
        let (mut kept, one) = (whole.clone(), read("s", text).unwrap());
        let clip = |patch: &Patch| patch.nodes.iter().find(|n| n.id == "e").unwrap().clone();
        let two = read("s", &format!("{text}\nset e.at 0")).unwrap();
        kept.update(&two, &[clip(&one)], &[clip(&two)]);
        assert_eq!(kept, Song::from_patch(&two));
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
    fn a_clip_with_a_round_plays_it_again_and_again() {
        let played = |clip: &str| -> Vec<(f64, f64, u8)> {
            let s = song(&format!(
                "node t track
node m midi len=3840
node a note of=\"m\" at=0 len=480 key=60
node b note of=\"m\" at=960 len=1920 key=62
node c note of=\"m\" at=2400 len=480 key=64
node k clip track=\"t\" source=\"m\" {clip}"
            ));
            let notes = s.tracks["t"].notes.iter();
            notes.map(|n| (n.on, n.off, n.key)).collect()
        };
        // Two beats of the source, two and a half times: a note that runs
        // past the round is cut at its end, one after it is never heard.
        assert_eq!(
            played("at=960 len=4800 round=1920"),
            [
                (1.0, 1.5, 60),
                (2.0, 3.0, 62),
                (3.0, 3.5, 60),
                (4.0, 5.0, 62),
                (5.0, 5.5, 60)
            ]
        );
        // One that begins in the middle of a round goes on from there, and
        // counts only what is left of whole rounds.
        for into in ["960", "2880"] {
            assert_eq!(
                played(&format!("at=960 len=2880 round=1920 into={into}")),
                [(1.0, 2.0, 62), (2.0, 2.5, 60), (3.0, 4.0, 62)]
            );
        }
        // A round begins where the window does in the source.
        assert_eq!(
            played("at=0 len=1920 start=2400 round=960"),
            [
                (0.0, 0.5, 62),
                (0.0, 0.5, 64),
                (1.0, 1.5, 62),
                (1.0, 1.5, 64)
            ]
        );
        // A round of no length is none, and one tick for ever ends.
        assert_eq!(played("at=0 len=480 round=0").len(), 1);
        assert_eq!(played("at=0 len=16777216 round=1").len(), 4096);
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
    fn a_solo_reaches_through_groups() {
        let base = "node all track
node drums track into=\"all\"
node kick track into=\"drums\"
node snare track into=\"drums\"
node bass track";
        let heard = |more: &str| -> Vec<String> {
            let s = song(&format!("{base}{more}"));
            let on = s.tracks.iter().filter(|(_, t)| t.audible);
            on.map(|(id, _)| id.clone()).collect()
        };
        assert_eq!(heard(""), ["all", "bass", "drums", "kick", "snare"]);
        assert_eq!(heard("\nset kick.solo 1"), ["all", "drums", "kick"]);
        assert_eq!(
            heard("\nset drums.solo 1"),
            ["all", "drums", "kick", "snare"]
        );
        assert_eq!(
            heard("\nset drums.solo 1\nset kick.mute 1"),
            ["all", "drums", "snare"]
        );
        assert_eq!(heard("\nset bass.solo 1"), ["bass"]);
        // One in itself, and one in a group that is not there, are as any other.
        assert_eq!(heard("\nset all.into \"drums\"\nset bass.solo 1"), ["bass"]);
        assert_eq!(heard("\nset bass.into \"gone\"\nset bass.solo 1"), ["bass"]);
    }

    #[test]
    fn a_soloed_track_is_heard_with_what_it_shares() {
        let heard = |lines: &str| {
            let s = song(&format!(
                "node t track\nnode u track\nnode room track shared=1 into=\"wet\"\nnode wet track{lines}"
            ));
            let on = (s.tracks.iter()).filter(|(_, track)| track.audible);
            on.map(|(id, _)| id.clone()).collect::<Vec<_>>()
        };
        assert_eq!(heard(""), ["room", "t", "u", "wet"]);
        assert_eq!(heard("\nset t.solo 1"), ["room", "t", "wet"]);
        assert_eq!(heard("\nset t.solo 1\nset room.mute 1"), ["t", "wet"]);
        // On its own it would be silent, so its solo changes nothing.
        assert_eq!(heard("\nset room.solo 1"), ["room", "t", "u", "wet"]);
    }

    #[test]
    fn what_stands_beside_a_song_is_no_part_of_it() {
        let s = song("node t track solo=1\nnode u track\nnode done track aside=1\nnode off track aside=1 mute=1");
        let heard = |id: &str| s.tracks[id].audible;
        assert_eq!(
            ["t", "u", "done", "off"].map(heard),
            [true, false, true, false]
        );
        // The song ends with its own last clip.
        let clips = "node t track\nnode done track aside=1\nnode m midi\n\
                     node a clip track=\"t\" source=\"m\" at=960 len=960\n\
                     node b clip track=\"done\" source=\"m\" at=0 len=9600";
        let end = |lines: &str| crate::host::end(&read("s", lines).unwrap());
        assert_eq!(end(clips), Some(2.0));
        assert_eq!(end(&clips.replace(" aside=1", "")), Some(10.0));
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
    fn an_audio_clip_with_a_round_plays_its_sound_from_the_start_each_time() {
        let hash = "ab".repeat(32);
        let s = song(&format!(
            "node t track
node a audio sound=blob:{hash}:beat.wav frames=96000
node m midi
node c clip track=\"t\" source=\"a\" at=960 len=4320 start=480 round=1920 into=960 fade_in=960
node over clip track=\"t\" source=\"m\" at=2880 len=960 layer=1"
        ));
        let audio = &s.tracks["t"].audio;
        let pieces: Vec<(f64, f64, f64, f64)> = audio
            .iter()
            .map(|a| (a.on, a.off, a.origin, a.start))
            .collect();
        assert_eq!(
            pieces,
            [
                (1.0, 2.0, 0.0, 480.0),
                (2.0, 3.0, 2.0, 480.0),
                (4.0, 5.5, 4.0, 480.0)
            ]
        );
        // The fades are the clip's, not each round's.
        assert!(audio.iter().all(|a| (a.from, a.end) == (1.0, 5.5)));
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

    #[test]
    fn points_are_read_in_every_form_of_a_float_and_the_page_reads_the_same() {
        // The same words as `readPoints` in `src/core/coreAutomation.ts`
        // and its test: what one takes, the other takes.
        assert_eq!(
            parse_points("0:1e+3 960:2E3").unwrap(),
            vec![(0.0, 1000.0), (960.0, 2000.0)]
        );
        assert_eq!(
            parse_points("+960:-.5 0.0:5. 9.6e2:1e-3").unwrap(),
            vec![(0.0, 5.0), (960.0, -0.5), (960.0, 0.001)]
        );
        assert_eq!(parse_points("").unwrap(), vec![]);
        // A tick of -0 is the tick 0, in the order the points are written:
        // the last one on a beat holds from it.
        let zero = parse_points("0:1 -0:2").unwrap();
        assert_eq!(zero, vec![(0.0, 1.0), (0.0, 2.0)]);
        assert!(zero.iter().all(|p| p.0.is_sign_positive()));
        assert_eq!(lane(false, &zero).at(0.0), Some(2.0));
        let first = parse_points("-0:2 0:1").unwrap();
        assert_eq!(first, vec![(0.0, 2.0), (0.0, 1.0)]);
        assert_eq!(
            parse_points("16777216:1").unwrap(),
            vec![(16_777_216.0, 1.0)]
        );
        for bad in [
            "960:1 x",
            "0:abc",
            "0.5:1",
            "-960:1",
            "16777217:1",
            "0:1e39",
            "0:inf",
            "0:NaN",
            "0:1_000",
            "0:0x10",
            ":1",
            "0:",
        ] {
            assert!(parse_points(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_lane_is_read_and_checked() {
        let s = song(
            "node t track
node b automation track=\"t\" target=\"lp.cutoff\" interp=\"Linear\" points=\"960:2000 0:200 1920:2000\"
node a automation track=\"t\" target=\"gain\" state=\"Off\"
node c automation track=\"t\"",
        );
        // In the order of their ids; one with no target is left out.
        assert_eq!(s.lanes.len(), 2);
        let (a, b) = (&s.lanes[0], &s.lanes[1]);
        assert_eq!(
            (a.id.as_str(), &a.target, a.playing, a.linear),
            ("a", &Target::Gain, false, false)
        );
        assert_eq!(b.target, Target::Input("lp.cutoff".into()));
        assert!(b.playing && b.linear);
        // Points in beats, in order.
        assert_eq!(b.points, [(0.0, 200.0), (1.0, 2000.0), (2.0, 2000.0)]);
        for (bad, why) in [
            ("target=\"cutoff\"", "is no target"),
            ("target=\"lp.\"", "is no target"),
            ("target=\"a b.c\"", "is no target"),
            ("state=\"Latch\"", "\"Play\" or \"Off\""),
            ("interp=\"Curved\"", "\"Discrete\" or \"Linear\""),
            ("points=\"0:1 960\"", "\"960\" is no point"),
            ("points=\"0.5:1\"", "no whole tick"),
            ("points=\"-960:1\"", "no whole tick"),
            ("points=\"0:inf\"", "is no point"),
        ] {
            let problems = read("s", &format!("node a automation {bad}"))
                .unwrap_err()
                .join("\n");
            assert!(problems.contains(why), "{bad}: {problems}");
        }
        assert!(read(
            "s",
            "node a automation target=\"group.inner.port\" points=\"\""
        )
        .is_ok());
    }

    fn lane(linear: bool, points: &[(f64, f32)]) -> Lane {
        Lane {
            id: "a".into(),
            track: "t".into(),
            target: Target::Input("x.y".into()),
            playing: true,
            linear,
            points: points.to_vec(),
            lifts: false,
        }
    }

    #[test]
    fn a_lane_holds_or_slides_between_its_points() {
        let points = [(1.0, 10.0), (2.0, 20.0), (2.0, 5.0), (4.0, 15.0)];
        let step = lane(false, &points);
        let slide = lane(true, &points);
        // Before the first point its value, after the last the last one's.
        assert_eq!(step.at(0.0), Some(10.0));
        assert_eq!(slide.at(9.0), Some(15.0));
        // A discrete lane holds each until the next, which it has on its beat.
        assert_eq!(step.at(1.999), Some(10.0));
        assert_eq!(step.at(2.0), Some(5.0));
        assert_eq!(step.at(3.9), Some(5.0));
        // A linear one goes in a straight line; two points on one beat are a
        // jump, the last one written holding from that beat.
        assert_eq!(slide.at(1.5), Some(15.0));
        assert_eq!(slide.at(2.0), Some(5.0));
        assert_eq!(slide.at(3.0), Some(10.0));
        assert_eq!(lane(true, &[]).at(1.0), None);
        // A lane of a track's gain is in decibels; -60 and below are silence.
        let mut gain = lane(true, &[(0.0, -60.0), (1.0, 0.0), (2.0, 12.0), (3.0, 20.0)]);
        gain.target = Target::Gain;
        assert_eq!(gain.value(0.0), Some(0.0));
        assert_eq!(gain.value(1.0), Some(1.0));
        assert!((gain.value(0.5).unwrap() - 0.031_622_78).abs() < 1e-7);
        assert!((gain.value(2.0).unwrap() - 3.981_071_7).abs() < 1e-5);
        assert_eq!(gain.value(3.0), Some(4.0));
        gain.target = Target::Pan;
        assert_eq!(gain.value(2.0), Some(1.0));
    }

    #[test]
    fn a_track_by_itself_needs_nothing_of_the_others() {
        let mut patch = Patch::parse(
            "node t ctl.transport\nnode lead timeline.track\nnode bass timeline.track\n\
             node l audio.poly\nnode b audio.poly\nnode room audio.reverb\nnode duck audio.duck\n\
             node ll audio.gain\nnode bl audio.gain\nnode mix audio.mix\nnode out audio.out\n\
             node own audio.out\nnode tape audio.recorder\n\
             wire t.beat -> lead.beat\nwire t.beat -> bass.beat\n\
             wire lead.notes -> l.notes\nwire bass.notes -> b.notes\n\
             wire l.audio -> duck.audio\nwire b.audio -> duck.key\nwire duck.audio -> ll.audio\n\
             wire b.audio -> room.audio\nwire room.audio -> bl.audio\n\
             wire lead.level -> ll.gain\nwire bass.level -> bl.gain\n\
             wire ll.audio -> mix.a\nwire bl.audio -> mix.b\nwire mix.audio -> out.audio\n\
             wire b.audio -> own.audio\nwire bass.muted -> own.mute\nwire mix.audio -> tape.audio",
        )
        .unwrap();
        let mut song = Patch::parse("node lead track\nnode bass track").unwrap();
        only(&mut patch, &mut song, "lead").unwrap();
        let left: Vec<&str> = patch.nodes.iter().map(|n| &*n.id).collect();
        // What a sidechain listens to makes the sound too, and the song is
        // as long as all its tracks.
        let needed = ["t", "lead", "bass", "l", "b", "duck", "ll", "mix", "out"];
        assert_eq!(left, needed);
        assert!((patch.wires.iter()).all(|w| patch.node(&w.to.node).is_some()));
        // A few of them, each as it is beside the others.
        only(&mut patch, &mut song, "lead,bass").unwrap();
        let solo = |song: &Patch| {
            song.nodes
                .iter()
                .filter(|n| number(n, "solo", 0.0) > 0.0)
                .count()
        };
        assert_eq!(solo(&song), 2);
        let refused = only(&mut patch, &mut song, "lead,horn").unwrap_err();
        assert_eq!(refused, ["the song has no track 'horn'"]);
        assert_eq!(solo(&song), 2);
    }

    #[test]
    fn layered_clips_through_and_strips_build_and_update_equivalently_at_scale() {
        // Two tracks share a `through` effect: the track appearing first in song.nodes owns it.
        let mut text = String::from("node song song ppq=960\n");
        text.push_str(
            "node z_first track\nnode a_second track\n\
             node mz midi len=3840 bend=\"0:0 960:0.5\"\n\
             node nz note of=\"mz\" at=0 len=960 key=60\n\
             node nz2 note of=\"mz\" at=960 len=960 key=64\n\
             node cz0 clip track=\"z_first\" source=\"mz\" at=0 len=3840 layer=0 through=\"fx\"\n\
             node cz1 clip track=\"z_first\" source=\"mz\" at=960 len=960 layer=1\n\
             node ca0 clip track=\"a_second\" source=\"mz\" at=1920 len=960 layer=0 through=\"fx\"\n\
             node auto1 automation track=\"z_first\" target=\"gain\" points=\"0:0 960:-6\"\n",
        );
        // Add 200 more tracks with 16 clips each (3,200 clips) to exercise O(N) build.
        for t in 0..200 {
            text.push_str(&format!(
                "node t{t} track\nnode m{t} midi len=960\nnode n{t} note of=\"m{t}\" at=0 len=480 key=60\n"
            ));
            for c in 0..16 {
                text.push_str(&format!(
                    "node c{t}_{c} clip track=\"t{t}\" source=\"m{t}\" at={} len=960\n",
                    c * 960
                ));
            }
        }
        let mut patch = read("song", &text).unwrap();
        let mut song = Song::from_patch(&patch);
        let fx_lane = song
            .lanes
            .iter()
            .find(|l| l.target == Target::Input(format!("fx.{}", oj_core::ON)))
            .expect("through lane exists");
        // First track in song.nodes (`z_first`, NOT alphabetical `a_second`) owns `fx`.
        assert_eq!(fx_lane.track, "z_first");
        assert_eq!(song.tracks.len(), 202);
        // Note-only edit via Song::update must match Song::from_patch identically.
        let before = vec![patch.node("nz").unwrap().clone()];
        let op = oj_core::Op::parse("set nz.key 67").unwrap().unwrap();
        patch.apply(&op).unwrap();
        let after = vec![patch.node("nz").unwrap().clone()];
        song.update(&patch, &before, &after);
        assert_eq!(song, Song::from_patch(&patch));
    }
}
