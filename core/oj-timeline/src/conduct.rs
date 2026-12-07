//! The conductor: the notes of each track, sent on their exact frames.
//!
//! The transport tells the conductor where its playhead ran in each block
//! ([`oj_transport::Follower`]), with the tempo map in use for that
//! stretch. The conductor finds the notes of every track that follows that
//! transport whose frames fall in the stretch, and queues them for the
//! track's `timeline.track` node, which runs after the transport in the
//! same block (its `clock` input follows the transport's `beat`) and gives
//! them on its `notes` output. So a note falls on the very frame the
//! transport gives a beat trigger at the same beat, whatever the block
//! size, across tempo changes, glides, seeks and loops.
//!
//! No note is left sounding: a note that is on is let go at its end, when
//! the playhead jumps (a seek, the end of a loop, a stop and a play
//! elsewhere), when the transport stops or pauses, and when the song is
//! changed so that the note is gone or its track is no longer heard.
//!
//! A block allocates nothing: the queues and the lists of notes that sound
//! are made once, at their full size.

use crate::song::{Note, Song};
use oj_core::Event;
use oj_transport::tempo::Map;
use oj_transport::Follower;

/// The most notes one track holds on at once. A note past these is not
/// played.
pub const SOUNDING: usize = 256;

/// The most events a track keeps for its node, for this block and those
/// that its output had no room for.
pub const QUEUE: usize = 1024;

/// A note that is on.
#[derive(Debug, Clone, Copy)]
struct Sounding {
    key: u8,
    /// Where it started and ends, in beats.
    on: f64,
    off: f64,
}

/// An event waiting for the track's node.
#[derive(Debug, Clone, Copy)]
struct Queued {
    /// Frame of the block it is due on.
    frame: u32,
    /// On one frame: notes let go first, then notes begun, then a note that
    /// ends on the frame it began on.
    rank: u8,
    seq: u32,
    event: Event,
}

/// One `timeline.track` node and what it is doing.
#[derive(Debug)]
struct Player {
    node: String,
    /// The transport it follows.
    transport: Option<String>,
    sounding: Vec<Sounding>,
    queue: Vec<Queued>,
    seq: u32,
    /// Whether it plays on from the stretch before: false until the
    /// transport plays, and after it stops.
    following: bool,
    /// The beat of the last note start it came to while following: every
    /// note at or before it was begun, or passed by where the playhead was
    /// put. A change of tempo leaves it as it was, so a note still to come
    /// is begun even when the new map puts it behind the playhead.
    done: f64,
    /// Whether the song was changed since the last stretch: its notes
    /// behind the playhead are then passed, not due (a track unmuted, a
    /// note written in behind).
    changed: bool,
    /// For each key, how many notes it began on the node's output that it
    /// has not let go of. A note of a key another note still holds is let
    /// go with the last of them, not cutting the other short.
    voices: [u16; 128],
    /// The frame of this block where the last stretch it played ended.
    last_end: Option<usize>,
}

impl Player {
    fn new(node: &str, transport: Option<String>) -> Player {
        Player {
            node: node.to_string(),
            transport,
            sounding: Vec::with_capacity(SOUNDING),
            queue: Vec::with_capacity(QUEUE),
            seq: 0,
            following: false,
            done: f64::NEG_INFINITY,
            changed: false,
            voices: [0; 128],
            last_end: None,
        }
    }

    fn push(&mut self, frame: usize, rank: u8, event: Event) {
        // Room is kept for every note that is on to be let go, so an off is
        // never lost; see `can_start`.
        if self.queue.len() < QUEUE {
            self.seq = self.seq.wrapping_add(1);
            self.queue.push(Queued {
                frame: frame as u32,
                rank,
                seq: self.seq,
                event,
            });
        }
    }

    /// Let go of every note that is on, on `frame`.
    fn release_all(&mut self, frame: usize) {
        while let Some(note) = self.sounding.pop() {
            self.push(frame, 0, note_off(frame, note.key));
        }
    }

    /// Whether a note may start: it and its end fit, beside the end of every
    /// note that is on.
    fn can_start(&self) -> bool {
        self.sounding.len() < SOUNDING && self.queue.len() + 2 + self.sounding.len() <= QUEUE
    }
}

/// A `note` event, as the kinds read it: a MIDI 2.0 channel voice message on
/// channel 0 with a 16-bit velocity.
fn voice(frame: usize, status: u32, key: u8, velocity: f32) -> Event {
    let first = 0x4000_0000 | status << 20 | (key as u32 & 0x7f) << 8;
    let second = ((velocity.clamp(0.0, 1.0) * 65535.0 + 0.5) as u32) << 16;
    Event {
        frame: frame as u32,
        data: [first, second, 0],
    }
}

fn note_on(frame: usize, key: u8, velocity: f32) -> Event {
    voice(frame, 0x9, key, velocity)
}

fn note_off(frame: usize, key: u8) -> Event {
    voice(frame, 0x8, key, 0.0)
}

/// Plays the song's tracks against the transports of a patch.
#[derive(Debug, Default)]
pub struct Conductor {
    song: Song,
    players: Vec<Player>,
}

/// Beats closer than this are the same place: a note moved by less is the
/// note that was begun. Far below a frame at any tempo.
const SAME: f64 = 1e-6;

impl Conductor {
    /// A conductor with no song and no tracks.
    pub fn new() -> Conductor {
        Conductor::default()
    }

    /// The song it plays.
    pub fn song(&self) -> &Song {
        &self.song
    }

    /// The `timeline.track` nodes of the patch that runs, each with the
    /// transport it follows. A node that stays keeps what it was doing; a
    /// node that is gone is forgotten. Not called while a block runs.
    pub fn prepare(&mut self, nodes: &[(String, Option<String>)]) {
        self.players
            .retain(|p| nodes.iter().any(|(node, _)| *node == p.node));
        for (node, transport) in nodes {
            match self.players.iter_mut().find(|p| p.node == *node) {
                Some(player) => {
                    if player.transport != *transport {
                        player.release_all(0);
                        player.following = false;
                    }
                    player.transport.clone_from(transport);
                }
                None => self.players.push(Player::new(node, transport.clone())),
            }
        }
    }

    /// Play another song from the next block on. A note that is on and is
    /// no longer in the song as it was begun (its clip went, its track was
    /// muted, it was moved) is let go on the first frame of the next block;
    /// one whose end moved ends at its new end. Not called while a block runs.
    pub fn set_song(&mut self, song: Song) {
        for player in &mut self.players {
            let notes: &[Note] = song
                .tracks
                .get(&player.node)
                .map_or(&[], |t| t.notes.as_slice());
            let mut i = 0;
            while i < player.sounding.len() {
                let on = player.sounding[i];
                let kept = notes
                    .iter()
                    .find(|n| n.key == on.key && (n.on - on.on).abs() <= SAME);
                match kept {
                    Some(note) => {
                        player.sounding[i].off = note.off;
                        i += 1;
                    }
                    None => {
                        player.sounding.swap_remove(i);
                        player.push(0, 0, note_off(0, on.key));
                    }
                }
            }
            player.changed = true;
        }
        self.song = song;
    }

    /// Give the events due for the track node `node` to `emit`, in order. An
    /// event that `emit` refuses (the output is full for this block) and
    /// those after it are given on the first frame of the next block.
    /// `connected` is false when the node's output leads nowhere: what is
    /// due is then let go of.
    pub fn emit(&mut self, node: &str, connected: bool, emit: &mut dyn FnMut(Event) -> bool) {
        let Some(player) = self.players.iter_mut().find(|p| p.node == node) else {
            return;
        };
        if !connected {
            player.queue.clear();
            player.voices = [0; 128];
            return;
        }
        player
            .queue
            .sort_unstable_by_key(|q| (q.frame, q.rank, q.seq));
        let mut given = 0;
        for queued in &player.queue {
            let mut event = queued.event;
            event.frame = queued.frame;
            let key = ((event.data[0] >> 8) & 0x7f) as usize;
            let on = (event.data[0] >> 20) & 0xf == 0x9;
            // An off while another note of its key is on lets go of
            // nothing: the last off lets go of the key.
            if !on && player.voices[key] > 1 {
                player.voices[key] -= 1;
                given += 1;
                continue;
            }
            if !emit(event) {
                break;
            }
            player.voices[key] = match on {
                true => player.voices[key].saturating_add(1),
                false => 0,
            };
            given += 1;
        }
        player.queue.drain(..given);
        for queued in &mut player.queue {
            queued.frame = 0;
            queued.rank = 0;
        }
    }

    /// The keys the track node `node` holds on, or will let go of in a
    /// block to come: what an instrument it led to still sounds. A host
    /// that takes the node or its wire away lets go of these on the
    /// instrument itself, with [`Conductor::note_off`].
    pub fn held(&self, node: &str) -> Vec<u8> {
        let Some(player) = self.players.iter().find(|p| p.node == node) else {
            return Vec::new();
        };
        let offs = player
            .queue
            .iter()
            .filter(|q| (q.event.data[0] >> 20) & 0xf == 0x8)
            .map(|q| ((q.event.data[0] >> 8) & 0x7f) as u8);
        let mut keys: Vec<u8> = player.sounding.iter().map(|s| s.key).chain(offs).collect();
        keys.sort_unstable();
        keys.dedup();
        keys
    }

    /// The event that lets go of `key`, as a track gives it, on frame 0.
    pub fn note_off(key: u8) -> Event {
        note_off(0, key)
    }

    /// Whether any track holds a note on: a test's way to see that none is
    /// left sounding.
    pub fn sounding(&self) -> usize {
        self.players.iter().map(|p| p.sounding.len()).sum()
    }
}

impl Follower for Conductor {
    fn ran(&mut self, node: &str, at: usize, map: &Map, from: i64, frames: usize, moved: bool) {
        let to = from + frames as i64;
        let frame_of = |beat: f64| at as i64 + (map.frame_at(beat) - from).max(0);
        for player in &mut self.players {
            if player.transport.as_deref() != Some(node) {
                continue;
            }
            // A playhead put elsewhere (a seek, a play, the end of a loop)
            // jumped: what was on is let go where it lands. A change of
            // tempo does not move it.
            let jumped = moved || !player.following;
            if jumped {
                player.release_all(at);
            }
            // Notes that end in this stretch.
            let mut i = 0;
            while i < player.sounding.len() {
                let note = player.sounding[i];
                if map.frame_at(note.off) < to {
                    player.sounding.swap_remove(i);
                    player.push(frame_of(note.off) as usize, 0, note_off(0, note.key));
                } else {
                    i += 1;
                }
            }
            // Notes that start in it.
            let notes: &[Note] = self
                .song
                .tracks
                .get(&player.node)
                .map_or(&[], |t| t.notes.as_slice());
            if jumped || player.changed {
                // Where it lands, the notes that fall before it are passed,
                // and so are those a change of the song put behind it.
                let passed = notes.partition_point(|n| map.frame_at(n.on) < from);
                let behind = passed
                    .checked_sub(1)
                    .map_or(f64::NEG_INFINITY, |i| notes[i].on);
                player.done = if jumped {
                    behind
                } else {
                    player.done.max(behind)
                };
                player.changed = false;
            }
            // Every note after the last one come to whose frame is before
            // the stretch's end, on its frame or, put behind the playhead
            // by a change of tempo, on the first.
            let first = notes.partition_point(|n| n.on <= player.done);
            for note in &notes[first..] {
                let f = map.frame_at(note.on);
                if f >= to {
                    break;
                }
                player.done = note.on;
                if !player.can_start() {
                    continue;
                }
                let on_frame = (at as i64 + f.max(from) - from) as usize;
                player.push(on_frame, 1, note_on(0, note.key, note.velocity));
                let off = map.frame_at(note.off);
                if off < to {
                    let off_frame = (at as i64 + off - from).max(on_frame as i64) as usize;
                    let rank = if off_frame == on_frame { 2 } else { 0 };
                    player.push(off_frame, rank, note_off(0, note.key));
                } else {
                    player.sounding.push(Sounding {
                        key: note.key,
                        on: note.on,
                        off: note.off,
                    });
                }
            }
            player.following = true;
            player.last_end = Some(at + frames);
        }
    }

    fn ended(&mut self, node: &str, frames: usize, playing: bool) {
        for player in &mut self.players {
            if player.transport.as_deref() != Some(node) {
                continue;
            }
            if !playing {
                let frame = player.last_end.unwrap_or(0).min(frames.saturating_sub(1));
                player.release_all(frame);
                player.following = false;
            }
            player.last_end = None;
        }
    }
}
