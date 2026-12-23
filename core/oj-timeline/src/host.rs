//! What a host does to play a song on a patch, the same on every host: the
//! `oj` engine on a computer and the engine in a page (`oj-web`) both call
//! these, so a track, a lane and a recorded sound sound the same on both.
//!
//! - [`tracks`] and [`feeds`]: which `timeline.track` nodes a program runs,
//!   the transport each follows, and what each plays into.
//! - [`Aims`]: the value inputs the song's lanes move, set before each node
//!   runs.
//! - [`run_track`] and [`give_mix`]: one block of a `timeline.track` node.
//! - [`decode`] and [`kept`]: a sound's bytes, as the conductor plays them
//!   and as the song says them.
//! - [`change`]: ops applied to a song, all or none; [`change_known`] for a
//!   host that knows whether its song is sound, and [`parse_ops`] for the
//!   ops of one `song ops` request.
//! - [`end`] and [`followed`]: where a song ends, and the transport a render
//!   of it follows there.
//! - [`Left`]: notes a track held on an instrument it no longer leads to,
//!   let go of there when the track or its wire goes.

use crate::conduct::{Conductor, Sound, MOST_FRAMES};
use crate::song::{check, check_part, Lane, Target};
use crate::take::{peaks, Kept};
use oj_core::{
    Engine, Event, Io, KindSpec, Node, Op, Patch, Program, Slot, Step, EVENTS_PER_BLOCK, NO_EVENTS,
    SILENCE,
};
use std::collections::{BTreeSet, HashMap, HashSet};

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
    // Looked up once for all tracks, so that a patch of many tracks is
    // planned in a time in proportion to it.
    let read: HashSet<Slot> = (program.all_steps())
        .flat_map(|step| step.ins.iter().map(|input| input.slot))
        .filter(|slot| *slot != Slot::Event(NO_EVENTS))
        .collect();
    let mut beats: HashMap<Slot, u32> = HashMap::new();
    for t in program.all_steps().filter(|t| is_transport(t.kind)) {
        if let Some(&beat) = t.outs.first() {
            // The first transport of a beat, as it is found in order.
            beats.entry(beat).or_insert(t.node);
        }
    }
    program
        .all_steps()
        .filter(|step| is_track(step.kind))
        .map(|step| {
            let clock = step.ins.first().map(|input| input.slot);
            let transport = clock
                .filter(|c| *c != Slot::Event(NO_EVENTS))
                .and_then(|c| beats.get(&c))
                .map(|&node| program.nodes[node as usize].clone());
            let connected = step.outs.first().is_some_and(|out| read.contains(out));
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
    all_feeds(program, [track])
        .remove(track)
        .unwrap_or_default()
}

/// [`feeds`] of each of `tracks`, found in one pass over the program.
fn all_feeds<'a>(
    program: &Program,
    tracks: impl IntoIterator<Item = &'a str>,
) -> HashMap<String, Vec<(String, String, usize)>> {
    let tracks: HashSet<&str> = tracks.into_iter().collect();
    let mut found: HashMap<String, Vec<(String, String, usize)>> = (tracks.iter())
        .map(|t| (t.to_string(), Vec::new()))
        .collect();
    // The `notes` output of each track: of the first node of its id.
    let mut outs: HashMap<Slot, Vec<&str>> = HashMap::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for step in program.all_steps() {
        let node = program.nodes[step.node as usize].as_str();
        if !tracks.contains(node) || !seen.insert(node) {
            continue;
        }
        match step.outs.first().copied() {
            Some(out) if out != Slot::Event(NO_EVENTS) => outs.entry(out).or_default().push(node),
            _ => {}
        }
    }
    for step in program.all_steps() {
        for (at, input) in step.ins.iter().enumerate() {
            for track in outs.get(&input.slot).into_iter().flatten() {
                if let Some(feeds) = found.get_mut(*track) {
                    feeds.push((
                        program.nodes[step.node as usize].clone(),
                        program.kinds[step.kind as usize].clone(),
                        at,
                    ));
                }
            }
        }
    }
    found
}

/// Every number value input of `program` that nothing is wired to, by
/// `node.port`: the node, where it is read and the constant it holds.
/// `spec` gives the manifest of a kind by its id.
pub fn movable<'k>(
    program: &Program,
    spec: impl Fn(&str) -> Option<&'k KindSpec>,
) -> HashMap<String, (u32, Slot, f32)> {
    let wired: std::collections::HashSet<u32> = (program.all_steps())
        .flat_map(|step| step.outs.iter())
        .filter_map(|slot| match slot {
            Slot::Value(v) => Some(*v),
            _ => None,
        })
        .collect();
    let mut found = HashMap::new();
    for step in program.all_steps() {
        let Some(kind) = spec(&program.kinds[step.kind as usize]) else {
            continue;
        };
        let node = &program.nodes[step.node as usize];
        for (input, port) in step.ins.iter().zip(&kind.ins) {
            let Slot::Value(v) = input.slot else { continue };
            if wired.contains(&v) {
                continue;
            }
            let constant = program.values.get(v as usize).copied().unwrap_or(0.0);
            found.insert(
                format!("{node}.{}", port.name),
                (step.node, input.slot, constant),
            );
        }
    }
    found
}

/// A value input that a lane of the song moves.
#[derive(Clone, Copy, Debug)]
struct Aim {
    node: u32,
    slot: Slot,
    /// What the patch sets it to: what it is given back while its lane
    /// does not play.
    constant: f32,
    /// The lane, counted in the conductor's lanes; none once the lane is
    /// gone, until the program is compiled again.
    lane: Option<usize>,
}

/// The value inputs the song's lanes move, by node, for the program that
/// runs.
#[derive(Default)]
pub struct Aims {
    movable: HashMap<String, (u32, Slot, f32)>,
    aims: Vec<Aim>,
    /// For each node of the program, where its inputs start in `aims` and
    /// how many there are.
    aimed: Vec<(u32, u32)>,
    nodes: usize,
}

impl Aims {
    /// A program was compiled: what its lanes can move is found again, and
    /// the lanes of the song are aimed at it.
    pub fn prepare<'k>(
        &mut self,
        program: &Program,
        spec: impl Fn(&str) -> Option<&'k KindSpec>,
        lanes: &[Lane],
    ) {
        self.movable = movable(program, spec);
        self.nodes = program.nodes.len();
        self.aims.clear();
        self.aim(lanes);
    }

    /// Work out which inputs the song's lanes move. An input whose lane is
    /// gone is given its constant back on its next run, and kept so until
    /// the program is compiled again.
    pub fn aim(&mut self, lanes: &[Lane]) {
        let mut aims: Vec<Aim> = (self.aims.iter())
            .map(|aim| Aim { lane: None, ..*aim })
            .collect();
        for (i, lane) in lanes.iter().enumerate() {
            let Target::Input(target) = &lane.target else {
                continue;
            };
            let Some(&(node, slot, constant)) = self.movable.get(target) else {
                continue;
            };
            match aims.iter_mut().find(|a| a.slot == slot) {
                // The first lane of an input moves it.
                Some(aim) if aim.lane.is_some() => {}
                Some(aim) => aim.lane = Some(i),
                None => aims.push(Aim {
                    node,
                    slot,
                    constant,
                    lane: Some(i),
                }),
            }
        }
        crate::sort_by(&mut aims, |a, b| a.node.cmp(&b.node));
        let mut aimed = vec![(0, 0); self.nodes];
        for (at, aim) in aims.iter().enumerate() {
            if let Some(entry) = aimed.get_mut(aim.node as usize) {
                if entry.1 == 0 {
                    entry.0 = at as u32;
                }
                entry.1 += 1;
            }
        }
        self.aims = aims;
        self.aimed = aimed;
    }

    /// Before a node runs: the inputs the song's lanes move hold the lanes'
    /// values for this block, or their own constants where a lane does not
    /// play.
    pub fn set(&self, node: u32, conductor: &Conductor, io: &mut Io<'_>) {
        if let Some(&(start, count)) = self.aimed.get(node as usize) {
            for aim in &self.aims[start as usize..(start + count) as usize] {
                let lane = aim.lane.and_then(|lane| conductor.lane_value(lane));
                io.set_value(aim.slot, lane.unwrap_or(aim.constant));
            }
        }
    }
}

/// Give a `timeline.track` node's place in the mix, from the song, on its
/// `gain`, `pan`, `muted` and `level` outputs.
pub fn give_mix(conductor: &Conductor, node: &str, step: &Step, io: &mut Io<'_>) {
    let mix = conductor.mix(node);
    let values = [
        (5, mix.gain),
        (6, mix.pan),
        (7, mix.muted as u8 as f32),
        (8, mix.level()),
    ];
    for (at, value) in values {
        if let Some(slot @ Slot::Value(_)) = step.outs.get(at).copied() {
            io.set_value(slot, value);
        }
    }
}

/// Run a `timeline.track` node for a block: the notes of its track and
/// what is played into it, whether it records, where its passes begin and
/// end, its place in the mix, and its recorded sound. `connected` says
/// whether its `notes` output leads anywhere ([`tracks`]). Before time
/// starts (no frames) only its place in the mix is given, so that an output
/// it leads to starts at its level.
pub fn run_track(
    conductor: &mut Conductor,
    node: &str,
    connected: bool,
    step: &Step,
    io: &mut Io<'_>,
) {
    if io.frames == 0 {
        return give_mix(conductor, node, step, io);
    }
    // Inputs: clock, input, arm, sound, monitor. Outputs: notes, recording, start, stop,
    // audio, gain, pan, muted, level.
    let input = step.ins.get(1).map_or(&[][..], |i| io.events(i));
    // Copied, so that the output can be written while it is read: at most
    // one block's events, on the stack.
    let mut heard = [Event::default(); EVENTS_PER_BLOCK];
    let count = input.len().min(heard.len());
    heard[..count].copy_from_slice(&input[..count]);
    let armed = step.ins.get(2).is_some_and(|i| io.value(i) >= 0.5);
    let out = step.outs.first().copied();
    let mut give = |event| out.is_some_and(|slot| io.emit(slot, event));
    conductor.play(node, connected, &heard[..count], armed, &mut give);
    if let Some(slot @ Slot::Value(_)) = step.outs.get(1).copied() {
        io.set_value(slot, conductor.capturing(node) as u8 as f32);
    }
    give_mix(conductor, node, step, io);
    // Where a pass began and ended, for a recorder of sound: a trigger of
    // 1, which also carries the pass beside its number, so that a
    // recorder's take is known for its pass.
    let (start, stop) = (step.outs.get(2).copied(), step.outs.get(3).copied());
    for &(frame, begins, pass) in conductor.edges(node) {
        let slot = if begins { start } else { stop };
        if let Some(slot) = slot {
            let event = Event {
                frame,
                data: [1.0f32.to_bits(), pass, 0],
            };
            io.emit(slot, event);
        }
    }
    // Its recorded sound, on both sides of `audio`. A block is most often
    // short: only as much room as it needs is cleared, every block, for
    // every track.
    let frames = io.frames.min(MOST_FRAMES);
    match frames <= SHORT {
        true => give_sound::<SHORT>(conductor, node, step, io, frames),
        false => give_sound::<MOST_FRAMES>(conductor, node, step, io, frames),
    }
}

/// The frames of a block short enough to make its sound on a small stack.
const SHORT: usize = 256;

/// A track's recorded sound for `frames` frames, made in room for `N`, on
/// both sides of its `audio` output, and with it the sound that comes into
/// its `sound` input while `monitor` is on, as its instrument's live notes
/// go with those of the song.
fn give_sound<const N: usize>(
    conductor: &mut Conductor,
    node: &str,
    step: &Step,
    io: &mut Io<'_>,
    frames: usize,
) {
    let mut sides = [[0.0f32; N]; 2];
    let [left, right] = &mut sides;
    conductor.sound(
        node,
        io.sample_rate,
        &mut left[..frames],
        &mut right[..frames],
    );
    let live = step.ins.get(3).filter(|i| i.slot != Slot::Stream(SILENCE));
    if let Some(live) = live.filter(|_| step.ins.get(4).is_some_and(|i| io.value(i) >= 0.5)) {
        for (channel, side) in sides.iter_mut().enumerate() {
            // A mono sound is in the middle.
            let from = io.channel(live, channel.min(live.channels as usize - 1));
            for (out, sample) in side.iter_mut().zip(from) {
                *out += sample;
            }
        }
    }
    for (channel, side) in sides.iter().enumerate() {
        let out = io.channel_out(step, 4, channel);
        let n = out.len().min(frames);
        out[..n].copy_from_slice(&side[..n]);
    }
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
        peaks: peaks(&sound.samples, channels),
    })
}

/// A sound a song plays, decoded from its bytes for the conductor.
pub fn decode(bytes: &[u8]) -> Result<Sound, String> {
    let sound = crate::wav::parse(bytes)?;
    Ok(Sound {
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

/// The most ops one `song ops` request may hold. A client with more sends
/// them in several requests, each taken all or none: so one request holds
/// the engine (in a page, its audio thread) for a bounded time.
pub const MOST_OPS: usize = 4096;

/// The most bytes the ops of one `song ops` request may take, well inside
/// the longest line an engine reads (a MiB).
pub const MOST_BYTES: usize = 512 * 1024;

/// The ops of a `song ops` request: ops of the song file, each as a line
/// of it, separated by `;` (outside a text in quotes, where an op never has
/// one). At most [`MOST_OPS`] of them in [`MOST_BYTES`] bytes, not counting
/// the space around them; an op that cannot be read is said by its place.
///
/// A request takes no comment: a `#` outside quotes is refused. In a line
/// of the song file it makes the rest of the line a comment, so here it
/// would hide every op after it, and a quote in the comment would hide the
/// `;` that ends it. A `#` in a text is in quotes, and is text.
pub fn parse_ops(text: &str) -> Result<Vec<Op>, Vec<String>> {
    let text = text.trim();
    if text.len() > MOST_BYTES {
        return Err(vec![format!(
            "song ops takes at most {MOST_BYTES} bytes of ops, and these are {}: send them in several requests",
            text.len()
        )]);
    }
    let pieces = split_ops(text).map_err(|why| vec![why])?;
    if pieces.len() > MOST_OPS {
        return Err(vec![format!(
            "song ops takes at most {MOST_OPS} ops, and these are {}: send them in several requests",
            pieces.len()
        )]);
    }
    let count = pieces.len();
    let mut ops = Vec::with_capacity(count);
    for (at, piece) in pieces.into_iter().enumerate() {
        let what = |why: &str| vec![format!("op {} of {count} ('{piece}'): {why}", at + 1)];
        match Op::parse(piece) {
            Ok(Some(op)) => ops.push(op),
            Ok(None) => return Err(what("there is no op there")),
            Err(e) => return Err(what(&e.to_string())),
        }
    }
    Ok(ops)
}

/// `text` split at each `;` outside a text in quotes, each piece trimmed;
/// or why not, for a `#` outside quotes.
fn split_ops(text: &str) -> Result<Vec<&str>, String> {
    let mut pieces = Vec::new();
    let (mut quoted, mut escaped, mut from) = (false, false, 0);
    for (i, c) in text.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ';' if !quoted => {
                pieces.push(text[from..i].trim());
                from = i + 1;
            }
            '#' if !quoted => {
                return Err(format!(
                    "op {} ('{}'): song ops takes no comment, and a # outside quotes starts one (put a # that is text in quotes)",
                    pieces.len() + 1,
                    text[from..=i].trim()
                ))
            }
            _ => {}
        }
    }
    pieces.push(text[from..].trim());
    Ok(pieces)
}

/// Apply ops to `song`, all or none: the ops that undo them, last first. A
/// song that was wrong before takes any op that applies, so that it can be
/// mended one op at a time; ops that make a sound song wrong are refused
/// and leave it as it was.
pub fn change(song: &mut Patch, ops: &[Op]) -> Result<Vec<Op>, Vec<String>> {
    let sound = check(song).is_ok();
    change_known(song, ops, sound).map(|changed| changed.undo)
}

/// What [`change_known`] did to a song.
pub struct Changed {
    /// The ops that undo it, last first.
    pub undo: Vec<Op>,
    /// Whether the song is sound now.
    pub sound: bool,
    /// The nodes the ops touched as they were (those there before) and as
    /// they are (those there now), when nothing else changed and the song
    /// was sound: what [`crate::Song::update`] works out the song from.
    pub touched: Option<(Vec<Node>, Vec<Node>)>,
}

/// [`change`], for a host that knows whether `song` is sound (`sound`):
/// it is not checked whole again. Also says whether it is sound after.
///
/// What one op costs is in proportion to the ops and to finding their
/// nodes, not to checking and copying the whole song: in a sound song a
/// node is wrong or not by itself ([`check_part`]), so only the nodes the
/// ops touch are checked, on a copy of them, before the song is changed.
/// When more than one op is given, a refusal says which op it was.
pub fn change_known(song: &mut Patch, ops: &[Op], sound: bool) -> Result<Changed, Vec<String>> {
    let named = |at: usize, why: String| match ops.len() {
        1 => why,
        n => format!("op {} of {n} ('{}'): {why}", at + 1, ops[at]),
    };
    let wires = |op: &Op| matches!(op, Op::Wire(_) | Op::Unwire { .. });
    if !sound {
        // Wrong before: any op that applies is taken.
        let undo = (song.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
        let sound = check(song).is_ok();
        return Ok(Changed {
            undo,
            sound,
            touched: None,
        });
    }
    if ops.iter().any(wires) {
        // Nothing in a song is wired: the song is checked whole, on a copy.
        let mut changed = song.clone();
        let undo = (changed.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
        if let Err(problems) = check(&changed) {
            if ops.len() == 1 {
                return Err(problems);
            }
            // Only a refusal pays for finding the op: the song is sound
            // before them all and wrong after them all.
            return Err(first_wrong(song, ops, &[], problems));
        }
        *song = changed;
        return Ok(Changed {
            undo,
            sound: true,
            touched: None,
        });
    }
    let touched: BTreeSet<&str> = ops.iter().map(op_node).collect();
    let mut part = Patch::default();
    let mut heads = Vec::new();
    for node in &song.nodes {
        if touched.contains(node.id.as_str()) {
            part.nodes.push(node.clone());
        } else if node.kind == "song" {
            heads.push(node.id.as_str());
        }
    }
    // The song has no wires: the ops apply to the part as to the song.
    let before = part.clone();
    (part.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
    if let Err(problems) = check_part(&part, &heads) {
        if ops.len() == 1 {
            return Err(problems);
        }
        return Err(first_wrong(&before, ops, &heads, problems));
    }
    let undo = (song.apply_all(ops)).map_err(|(at, e)| vec![named(at, e.to_string())])?;
    Ok(Changed {
        undo,
        sound: true,
        touched: Some((before.nodes, part.nodes)),
    })
}

/// The node an op without a wire changes.
fn op_node(op: &Op) -> &str {
    match op {
        Op::Node { id, .. } | Op::Del { id } | Op::Kind { id, .. } => id,
        Op::Set { port, .. } | Op::Unset { port } => &port.node,
        Op::Wire(wire) => &wire.to.node,
        Op::Unwire { to } => &to.node,
    }
}

/// Which op of `ops` made `part` (a sound part of a song, with the song's
/// other `heads`; or a whole sound song, with none) wrong: one whose ops up
/// to it leave it wrong and those before it do not, found by halves. Its
/// problems, each said with the op. Only a refusal pays for this, and for
/// a request with no wire on the part, not the song.
fn first_wrong(part: &Patch, ops: &[Op], heads: &[&str], problems: Vec<String>) -> Vec<String> {
    let wrong_after = |count: usize| {
        let mut tried = part.clone();
        let applied = tried.apply_all(&ops[..count]).is_ok();
        match applied.then(|| check_part(&tried, heads)) {
            Some(Err(problems)) => Some(problems),
            _ => None,
        }
    };
    // Sound after none of them, wrong after all of them.
    let (mut sound, mut wrong, mut found) = (0, ops.len(), problems);
    while wrong - sound > 1 {
        let middle = (sound + wrong) / 2;
        match wrong_after(middle) {
            Some(problems) => (wrong, found) = (middle, problems),
            None => sound = middle,
        }
    }
    let at = wrong - 1;
    let op = &ops[at];
    (found.into_iter())
        .map(|p| {
            format!(
                "op {} of {} ('{op}') leaves the song wrong: {p}",
                at + 1,
                ops.len()
            )
        })
        .collect()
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
                t.strip_prefix("Take ")?.parse::<u64>().ok()
            }
            _ => None,
        })
        .max()
        .unwrap_or(0);
    // Counted in u64, so a take after `Take 4294967296` gets the next number too.
    format!("Take {}", most.saturating_add(1))
}

/// What each `timeline.track` node led to, kept from one program to the
/// next, and the notes let go of when that changed: a note a track holds on
/// an instrument that stays is let go of there when the track or its wire to
/// the instrument goes, or it would sound on.
#[derive(Default)]
pub struct Left {
    feeds: HashMap<String, Vec<(String, String, usize)>>,
    /// The notes let go of by swaps since the last block, each on the input
    /// of the instrument it is for: a swap that follows before the block,
    /// rewiring that input, gives them again when the engine it makes does
    /// not carry them.
    releases: Vec<(String, usize, Event)>,
    /// Whether a block ran since: the releases were given, and are forgotten
    /// at the next swap (not in the block, which frees nothing).
    released: bool,
}

impl Left {
    /// Take in the program to come, before the conductor forgets a track
    /// that is gone: what each track holds on an instrument it no longer
    /// leads to, where the instrument stays as the same kind, is let go of
    /// at the next [`Left::give`]. `tracks` are its `timeline.track` nodes.
    pub fn settle<'a>(
        &mut self,
        program: &Program,
        conductor: &Conductor,
        tracks: impl IntoIterator<Item = &'a str>,
    ) {
        let feeds = all_feeds(program, tracks);
        if std::mem::take(&mut self.released) {
            self.releases.clear();
        }
        for (track, was) in &self.feeds {
            let offs = conductor.held(track);
            if offs.is_empty() {
                continue;
            }
            let now = feeds.get(track);
            for (node, kind, input) in was {
                let fed = (node.clone(), kind.clone(), *input);
                if now.is_some_and(|now| now.contains(&fed)) {
                    continue;
                }
                let stays = program.all_steps().any(|step| {
                    program.nodes[step.node as usize] == *node
                        && program.kinds[step.kind as usize] == *kind
                });
                if !stays {
                    continue;
                }
                for &off in &offs {
                    self.releases.push((node.clone(), *input, off));
                }
            }
        }
        self.feeds = feeds;
    }

    /// Give the new `engine` the notes let go of, on the first frame of its
    /// next block, after it carried what the engine before it held. Those of
    /// a swap before this one that it dropped, its input being wired anew,
    /// are given again: each as often as it was let go of.
    pub fn give(&self, engine: &mut Engine) {
        for (i, (node, input, off)) in self.releases.iter().enumerate() {
            let Some(at) = engine.program().nodes.iter().position(|n| n == node) else {
                continue;
            };
            let wanted = self.releases[..=i]
                .iter()
                .filter(|(n, k, e)| n == node && k == input && e == off)
                .count();
            let there = engine.due(at as u32, *input).filter(|e| e == off).count();
            if there < wanted {
                let _ = engine.give_event(at as u32, *input, *off);
            }
        }
    }

    /// Say a block ran: the notes let go of were given.
    pub fn ran(&mut self) {
        self.released = true;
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
        .unwrap_or(crate::song::PPQ)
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

/// The transport a render of the song follows, and the beat the song ends
/// on: the one transport the song's tracks follow, or the patch's one
/// transport. Refused with why when the song has no clip, the patch no
/// transport, or the song's tracks follow more than one.
pub fn followed(program: &Program, song: &Patch) -> Result<(String, f64), Vec<String>> {
    let end = end(song).ok_or_else(|| {
        vec!["the song has no clip, so it has no length: render a length in seconds".to_string()]
    })?;
    let kind = |k: u32| program.kinds[k as usize].as_str();
    let tracks = tracks(program, &|k| kind(k) == crate::TRACK_KIND, &|k| {
        kind(k) == "ctl.transport"
    });
    // Only a track of the song counts: another timeline.track in the patch
    // plays nothing of it.
    let in_song = |node: &str| (song.nodes.iter()).any(|n| n.kind == "track" && n.id == node);
    let mut followed: Vec<String> = (tracks.into_iter())
        .filter(|(node, _, _)| in_song(node))
        .filter_map(|(_, transport, _)| transport)
        .collect();
    followed.sort();
    followed.dedup();
    // A render follows one transport to the song's end: tracks on another
    // would be left where they stand, or cut off before their last clip.
    if let [first, second, ..] = followed.as_slice() {
        return Err(vec![format!(
            "the song's tracks follow more than one transport ({first} and {second}), so the song has no one end: render a length in seconds"
        )]);
    }
    let followed = followed.pop();
    let transports: Vec<&String> = program
        .all_steps()
        .filter(|step| kind(step.kind) == "ctl.transport")
        .map(|step| &program.nodes[step.node as usize])
        .collect();
    let transport = match (followed, transports.as_slice()) {
        (Some(t), _) => t,
        (None, [one]) => (*one).clone(),
        (None, []) => {
            return Err(vec![
                "the patch has no ctl.transport, so the song has no time: render a length in seconds"
                    .to_string(),
            ])
        }
        (None, _) => {
            return Err(vec![
                "the patch has several transports and no timeline.track follows one: render a length in seconds"
                    .to_string(),
            ])
        }
    };
    Ok((transport, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_take_is_named_one_past_the_largest_take_even_the_largest_number() {
        let song = |text: &str| Patch::parse(text).unwrap();
        assert_eq!(take_name(&song("node a track")), "Take 1");
        assert_eq!(
            take_name(&song(
                "node a midi name=\"Take 7\"\nnode b clip name=\"Take 3\""
            )),
            "Take 8"
        );
        assert_eq!(
            take_name(&song("node a midi name=\"Take 4294967295\"")),
            "Take 4294967296"
        );
        assert_eq!(
            take_name(&song("node a midi name=\"Take 4294967296\"")),
            "Take 4294967297"
        );
    }
}
