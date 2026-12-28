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
//! A track also hears what is played into its `input` and gives that on
//! too, so the track's instrument is played through it. While the timeline
//! records ([`Conductor::record`]) and a track is armed, what it hears
//! while the transport plays is put down as [`Mark`]s in beats, each on the
//! beat of its own frame, worked out from the very map and frames the
//! transport played that block with. A host reads the marks between blocks
//! ([`Conductor::drain`]) and makes takes of them ([`crate::take`]).
//!
//! A track that plays recorded sound (clips of an `audio` source) gives it
//! on its `audio` output, on the frames the transport played its clips at,
//! from sounds the host decoded before ([`Conductor::give_sound`]). An armed
//! track also says where each pass begins and ends, on its frames, so that
//! an `audio.recorder` wired to its `start` and `stop` records each pass
//! ([`Conductor::edges`]).
//!
//! The song's lanes of automation are played against the same playheads.
//! A value input holds one number a block, so a lane gives each block the
//! value it has on that block's first frame, as the transport's own value
//! outputs do: the host tells the conductor where each transport stood
//! ([`Conductor::stood`]) and asks for a lane's value as the node it moves
//! runs ([`Conductor::lane_value`]), and a track's gain and pan follow the
//! lanes of its own ([`Conductor::mix`]).
//!
//! A block allocates nothing: the queues, the lists of notes that sound,
//! the beats of each frame, the marks of a take and the stretches of sound
//! to play are made once, at their full size, and a sound is only read.

use crate::song::{Curve, Lane, Note, Song, Target, STRIPS};
use oj_core::Event;
use oj_player::{Stretcher, Warp};
use oj_transport::tempo::Map;
use oj_transport::{Follower, Transport};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

/// The most notes one track holds on at once. A note past these is not
/// played.
pub const SOUNDING: usize = 256;

/// The most events a track keeps for its node, for this block and those
/// that its output had no room for.
pub const QUEUE: usize = 1024;

/// The most marks a recording track keeps until the host reads them, which
/// it does between blocks. Marks past these are lost, and counted.
pub const MARKS: usize = 16_384;

/// The longest block whose frames a recording can tell the beats of. A
/// longer block records nothing past this frame.
pub const MOST_FRAMES: usize = 4096;

/// The most stretches of sound a track plays in one block. Past these, a
/// stretch is not heard.
pub const SEGMENTS: usize = 64;

/// The most times a track says a pass begins or ends in one block.
pub const EDGES: usize = 16;

/// The most notes played into one track that it holds on at once. A note
/// past these is not given on, so that its end always is.
pub const LIVE: usize = 128;

/// Where one transport's playhead stands, for the lanes that follow it.
#[derive(Debug, Clone)]
struct Stand {
    node: String,
    /// The beat on the first frame of the last block it ran.
    now: f64,
    /// The beat on the first frame of the block after that one, as far as
    /// it knew then.
    next: f64,
    /// The block it last ran in, as [`Conductor::begin_block`] counts them.
    block: u64,
    /// Whether it ran at all yet.
    known: bool,
    /// Whether it plays.
    plays: bool,
}

/// A recorded sound, decoded, as a track plays it.
#[derive(Debug, Clone)]
pub struct Sound {
    /// For each frame one sample per channel.
    pub samples: Arc<Vec<f32>>,
    /// Samples a frame: 1 or 2.
    pub channels: usize,
    /// Frames a second.
    pub rate: f32,
    /// The frames its strong attacks begin on ([`oj_player::attacks`]): they
    /// stay whole where it is played at another tempo.
    pub attacks: Vec<u32>,
}

/// A sound a track plays, and the same as a clip reads it that follows the
/// song's tempo.
#[derive(Debug)]
struct Held {
    sound: Sound,
    /// None while its samples still come.
    song: Option<oj_player::Song>,
}

impl Held {
    fn whole(sound: Sound) -> Held {
        let song = oj_player::Song::whole_of(
            sound.rate as u32,
            sound.channels,
            sound.samples.clone(),
            sound.attacks.clone(),
        );
        Held {
            sound,
            song: Some(song),
        }
    }
}

/// Where a sound that follows the song's tempo is by the song's beats.
#[derive(Debug, Clone, Copy)]
struct Course {
    /// Beats from its origin to the first frame of a stretch.
    beat: f64,
    /// Beats a frame.
    per: f64,
    /// The beats a minute it was made at.
    bpm: f64,
}

/// A stretch of sound to play in this block.
#[derive(Debug, Clone, Copy)]
struct Segment {
    /// The frame of the block it starts on.
    at: u32,
    /// How many frames of the block it lasts.
    frames: u32,
    /// The frames of the patch from its origin (where its clip begins, or
    /// this round of one that repeats) to `at`.
    offset: f64,
    /// The frame of the sound heard at its origin.
    start: f64,
    sound: [u8; 32],
    /// None for a sound that plays at its own speed.
    course: Option<Course>,
    /// The clip's gain.
    gain: f32,
    /// The line that gain follows, straight as far as this stretch goes: the
    /// frame of the patch from its origin where it begins, the cube root of
    /// what the gain is multiplied by there, and what comes to it a frame.
    swell: Option<(f64, f32, f64)>,
    /// The frames of the patch from its origin to where the clip begins and
    /// to the end of its fade in (the same for none), and its curve.
    fade_in: (f64, f64, Curve),
    /// The frames of the patch from its origin to where the clip's fade
    /// out begins and to its end, and its curve.
    fade_out: (f64, f64, Curve),
    /// Which clip it is of, for its gain to move smoothly when it changes.
    clip: u64,
}

impl Segment {
    /// The gain of the frame `p` frames of the patch after its origin,
    /// fades and all, before the clip's own gain.
    fn fade(&self, p: f64) -> f32 {
        let mut g = 1.0;
        if let Some((from, root, by)) = self.swell {
            let root = root + ((p - from) * by) as f32;
            g = root * root * root;
        }
        let (from, to, curve) = self.fade_in;
        if p < to && to > from {
            g *= curve.gain(((p - from) / (to - from)) as f32);
        }
        let (from, to, curve) = self.fade_out;
        if p >= from && to > from {
            // Played backwards: the last frame is the first of a fade in.
            g *= curve.gain((((to - 1.0 - p) / (to - from)) as f32).max(0.0));
        }
        g
    }

    /// Both sides of `sound`, played at `ratio` of its frames a frame, on
    /// the frame `p` frames of the patch after its origin, through its
    /// fades; none before the sound begins and after it ends.
    fn heard(&self, sound: &Sound, ratio: f64, p: f64) -> Option<[f32; 2]> {
        let channels = sound.channels.max(1);
        let frames = sound.samples.len() / channels;
        let pos = self.start + p * ratio;
        let i = pos as usize;
        if pos < 0.0 || i >= frames {
            return None;
        }
        let next = (i + 1).min(frames - 1);
        let frac = (pos - i as f64) as f32;
        let fade = self.fade(p);
        let side = |channel: usize| {
            let read = |frame: usize| sound.samples[frame * channels + channel.min(channels - 1)];
            (read(i) + (read(next) - read(i)) * frac) * fade
        };
        Some([side(0), side(1)])
    }

    /// Add to both sides what is heard of a sound that follows the song's
    /// tempo, at the clip's gain and through its fades. What it begins with,
    /// unless that is the sound's own first frame, and what it would go on
    /// with; none when nothing of the sound is left.
    fn follow(
        &self,
        course: Course,
        song: &oj_player::Song,
        level: &mut Level,
        with: &mut Stretcher,
        rate: f64,
        (left, right): (&mut [f32], &mut [f32]),
    ) -> Option<(Option<[f32; 2]>, [f32; 2])> {
        const GO: usize = 128;
        // Frames of the sound in a beat, and for each frame that is heard.
        let long = 60.0 * song.rate() / course.bpm;
        let (goal, moves) = (self.start + course.beat * long, course.per * long);
        let over = libm::ceil((song.length() as f64 - goal) / moves.max(1e-9)).max(0.0);
        let frames = left.len().min(over as usize);
        if frames == 0 {
            level.warp = None;
            return None;
        }
        let mut warp = level.warp.unwrap_or_else(|| Warp::new(song, goal, rate));
        let (mut first, mut last) = ([0.0; 2], [0.0; 2]);
        let mut sound = [[0.0f32; 2]; GO];
        for from in (0..frames).step_by(GO) {
            let sound = &mut sound[..GO.min(frames - from)];
            warp.read(with, song, (goal + from as f64 * moves, moves), rate, sound);
            for (k, frame) in sound.iter().enumerate() {
                level.step(self.gain);
                let at = from + k;
                let gain = level.now * self.fade(self.offset + at as f64);
                last = frame.map(|side| side * gain);
                if at == 0 {
                    first = last;
                }
                left[at] += last[0];
                right[at] += last[1];
            }
        }
        level.warp = Some(warp);
        // Where the sound is over it stays where it was.
        let mut next = last;
        if frames as f64 != over {
            let gain = level.now + (self.gain - level.now).clamp(-GAIN_STEP, GAIN_STEP);
            let gain = gain * self.fade(self.offset + frames as f64);
            next = warp.next(with, song, rate).map(|side| side * gain);
        }
        Some(((goal >= moves).then_some(first), next))
    }
}

/// How long a step in a track's sound takes to die away to a third, in
/// seconds. A sound that is cut goes on from there to silence, instead of
/// jumping: that jump is a click.
const SETTLE: f32 = 0.0015;

/// How long before its first note the gain of a clip of notes is given, in
/// seconds: as long as a strip takes to go there, so that its first hit is
/// not softened.
const GAIN_LEAD: f64 = 0.01;

/// What is left of a step when it is silent.
const SETTLED: f32 = 1e-6;

/// How far a clip's gain moves in a frame when it is changed while it
/// plays: from 1 to 0 in 256 frames, so that the change does not click.
pub const GAIN_STEP: f32 = 1.0 / 256.0;

/// The gain a clip of a track is played at, moving towards its own.
#[derive(Debug, Clone, Copy)]
struct Level {
    clip: u64,
    now: f32,
    /// Where its sound is, for one that follows the song's tempo.
    warp: Option<Warp>,
    /// Whether it played in this block: one that did not starts at its
    /// own gain when it plays again.
    heard: bool,
}

impl Level {
    /// A frame further to `gain`.
    fn step(&mut self, gain: f32) {
        self.now += (gain - self.now).clamp(-GAIN_STEP, GAIN_STEP);
    }
}

/// Add to both sides what is left of the steps in them, as it dies away.
fn settle(
    steps: &mut [(u32, [f32; 2])],
    settling: &mut [f32; 2],
    rate: f32,
    left: &mut [f32],
    right: &mut [f32],
) {
    if steps.is_empty() && *settling == [0.0; 2] {
        return;
    }
    steps.sort_unstable_by_key(|(at, _)| *at);
    let keep = libm::expf(-1.0 / (SETTLE * rate.max(1.0)));
    let mut from = 0;
    let mut steps = steps.iter().peekable();
    while from < left.len() {
        // All that ends and begins on one frame is one step.
        let mut step = [0.0; 2];
        while let Some((_, by)) = steps.next_if(|(at, _)| *at as usize <= from) {
            step = [step[0] + by[0], step[1] + by[1]];
        }
        let to = steps.peek().map_or(left.len(), |(at, _)| *at as usize);
        for (side, (left_over, step)) in [&mut *left, &mut *right]
            .into_iter()
            .zip(settling.iter_mut().zip(step))
        {
            *left_over += step;
            for sample in &mut side[from..to] {
                if left_over.abs() < SETTLED {
                    *left_over = 0.0;
                    break;
                }
                *sample += *left_over;
                *left_over *= keep;
            }
        }
        from = to;
    }
}

/// A track's place in the mix, as the song gives it ([`Conductor::mix`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mix {
    /// Its level, from 0 to 4: 1 is as it is.
    pub gain: f32,
    /// Where it sits in stereo, from -1 (left) to 1 (right).
    pub pan: f32,
    /// Whether it is not heard: muted, or another track is soloed.
    pub muted: bool,
}

impl Mix {
    /// The level it is heard at: its gain, or 0 when it is not heard. One
    /// value for a gain stage that has no mute of its own, such as the
    /// `audio.gain` a track's strip puts on its own sound before it joins a
    /// bus that other sounds share.
    pub fn level(&self) -> f32 {
        if self.muted {
            0.0
        } else {
            self.gain
        }
    }
}

impl Default for Mix {
    fn default() -> Mix {
        Mix {
            gain: 1.0,
            pan: 0.0,
            muted: false,
        }
    }
}

/// What a recording track put down, in beats from the start of the song.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mark {
    /// A pass begins: recording, the transport playing, inside the punch.
    Begin {
        /// Where.
        beat: f64,
        /// Which pass, counted from 1 by the conductor across its tracks
        /// and never given twice: the number its track's `start` carries to
        /// a recorder, so that the recorder's take is known for this pass.
        pass: u32,
    },
    /// A key went down.
    On {
        /// Where.
        beat: f64,
        /// The MIDI key.
        key: u8,
        /// How hard, from 0 to 1.
        velocity: f32,
    },
    /// A key came up.
    Off {
        /// Where.
        beat: f64,
        /// The MIDI key.
        key: u8,
    },
    /// A strip of the keyboard is somewhere else.
    Strip {
        /// Where.
        beat: f64,
        /// Which, as [`STRIPS`] counts them.
        strip: u8,
        /// Where it is now.
        value: f32,
    },
    /// The pass ends: at a stop, a jump of the playhead (the wrap of a
    /// loop), the end of the punch, or when recording stops.
    End {
        /// Where: the beat after its last frame.
        beat: f64,
    },
}

/// The beats each frame of the block played at, for one transport, while
/// the timeline records.
#[derive(Debug)]
struct Clock {
    node: String,
    /// The beat of each frame, NaN where the playhead did not play.
    beats: Vec<f64>,
    /// The beat after each frame: where the playhead was once it had played it.
    after: Vec<f64>,
    /// Whether the playhead was put on each frame (a play, a seek, the end
    /// of a loop) rather than going on to it: a pass ends there. A change
    /// of tempo does not put it anywhere.
    moved: Vec<bool>,
    /// Frames of the block.
    frames: usize,
    /// The block has ended: the next one starts the lists again.
    done: bool,
    /// Whether it played on into the block that ran last.
    playing: bool,
    /// Whether it played any of the block being run.
    rolled: bool,
    /// Whether the timeline recorded when this block began.
    recording: bool,
}

impl Clock {
    fn new(node: &str, recording: bool) -> Clock {
        Clock {
            node: node.to_string(),
            beats: vec![f64::NAN; MOST_FRAMES],
            after: vec![f64::NAN; MOST_FRAMES],
            moved: vec![false; MOST_FRAMES],
            frames: 0,
            done: true,
            playing: false,
            rolled: false,
            recording,
        }
    }

    /// The first word of a block about this transport: the lists start
    /// again.
    fn begin(&mut self, recording: bool) {
        if self.done {
            if self.recording || recording {
                self.beats.fill(f64::NAN);
                self.moved.fill(false);
            }
            self.recording = recording;
            self.rolled = false;
            self.done = false;
        }
    }
}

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
    /// The gain of the clip whose note began last, which the track's whole
    /// sound is played at: a tail keeps the gain it began with until
    /// another clip's note begins. 1 for what is played in by hand while
    /// the transport stands.
    clip_gain: f32,
    /// For each channel and key, how many notes it began on the node's
    /// output that it has not let go of. A note of a key another note of
    /// its channel still holds is let go with the last of them, not
    /// cutting the other short.
    voices: [[u16; 128]; 16],
    /// The notes played into it that it gave on, or will, and whose end
    /// it has not taken yet, by channel and key: room is kept for each
    /// end, and a host that takes the track away lets go of them.
    live: Vec<(u8, u8)>,
    /// The frame of this block where the last stretch it played ended.
    last_end: Option<usize>,
    /// Whether its `arm` was up when it last ran.
    armed: bool,
    /// Whether a pass is being recorded.
    capturing: bool,
    /// Where the playhead was after the last frame it recorded, while it
    /// records.
    taken_to: Option<f64>,
    /// What it recorded since the host last read it.
    marks: Vec<Mark>,
    /// Marks lost since the host last read them: there was no room.
    lost: usize,
    /// Where the strips of the keyboard that plays its instrument are, and
    /// what of that the pass knows.
    strips: [f32; STRIPS.len()],
    said: [f32; STRIPS.len()],
    /// The stretches of sound to play in this block.
    segments: Vec<Segment>,
    /// The gain each clip that plays is at, as it moves.
    levels: Vec<Level>,
    /// The steps in its sound in this block, by frame: up by what ends,
    /// down by what begins. What goes on under another clip or in another
    /// block is as much of both, so it is played as it is.
    steps: Vec<(u32, [f32; 2])>,
    /// What the stretches that ran to the end of the last block would have
    /// gone on to.
    due: [f32; 2],
    /// What is left of the steps it came to, as it dies away.
    settling: [f32; 2],
    /// Where passes began (true) and ended in this block, by frame, each
    /// with its pass.
    edges: Vec<(u32, bool, u32)>,
    /// The pass it records or recorded last.
    pass: u32,
    /// Its arm was said for this block before its transport ran: what
    /// its transport played knows it, and what it records follows that.
    arm_said: bool,
    /// A pass ended between blocks: its end is said on the next block's
    /// first frame.
    ended_between: bool,
    /// Cursor into `track.notes`: index of the first note with `on > done`
    /// while playing forward without jumps or song edits.
    note_cursor: usize,
    /// Cursor into `track.audio`: index of the first audio clip whose
    /// prefix-max end is past `from`.
    audio_cursor: usize,
    /// Whether any count in `voices` is non-zero, avoiding a 4 KiB clear on
    /// every block of unconnected tracks.
    voices_active: bool,
    /// Index of its transport in `Conductor::clocks`, if any.
    clock_idx: Option<usize>,
    /// Earliest beat at which any note start, held-note end, or audio clip
    /// start can affect this track while playing forward uninterrupted.
    next_wake_beat: f64,
    /// Cached track metadata from `Conductor::song`, updated off the hot path
    /// (and allocation-free in `comes`).
    has_track: bool,
    audible: bool,
    track_gain: f32,
    track_pan: f32,
    has_notes: bool,
    has_audio: bool,
    /// First playing gain/pan lane with points for this track, if any.
    gain_lane: Option<usize>,
    pan_lane: Option<usize>,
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
            clip_gain: 1.0,
            voices: [[0; 128]; 16],
            live: Vec::with_capacity(LIVE),
            last_end: None,
            armed: false,
            capturing: false,
            taken_to: None,
            marks: Vec::with_capacity(MARKS),
            lost: 0,
            strips: [0.0; STRIPS.len()],
            said: [0.0; STRIPS.len()],
            segments: Vec::with_capacity(SEGMENTS),
            levels: Vec::with_capacity(SEGMENTS),
            // Its start and its end for each, and what the last block owes.
            steps: Vec::with_capacity(2 * SEGMENTS + 1),
            due: [0.0; 2],
            settling: [0.0; 2],
            edges: Vec::with_capacity(EDGES),
            pass: 0,
            arm_said: false,
            ended_between: false,
            note_cursor: 0,
            audio_cursor: 0,
            voices_active: false,
            clock_idx: None,
            next_wake_beat: f64::NEG_INFINITY,
            has_track: false,
            audible: false,
            track_gain: 1.0,
            track_pan: 0.0,
            has_notes: false,
            has_audio: false,
            gain_lane: None,
            pan_lane: None,
        }
    }

    /// Put down a mark. One is always kept for the end of a pass, so that
    /// a pass that begun always ends.
    fn mark(&mut self, mark: Mark) {
        let room = match mark {
            Mark::End { .. } => MARKS,
            _ => MARKS - 1,
        };
        if self.marks.len() < room {
            self.marks.push(mark);
        } else {
            self.lost += 1;
        }
    }

    /// End the pass being recorded, at `beat`.
    fn end_pass(&mut self, beat: f64) {
        if self.capturing {
            self.capturing = false;
            self.mark(Mark::End { beat });
        }
    }

    /// Say that a pass begins (true) or ends on `frame` of this block.
    fn edge(&mut self, frame: usize, begins: bool) {
        if self.edges.len() < EDGES {
            self.edges.push((frame as u32, begins, self.pass));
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

    /// Room in the queue beside the end kept for every note that is on,
    /// of the song or played in.
    fn room(&self) -> usize {
        QUEUE.saturating_sub(self.queue.len() + self.sounding.len() + self.live.len())
    }

    /// Whether a note may start: it and its end fit, beside the end of every
    /// note that is on.
    fn can_start(&self) -> bool {
        self.sounding.len() < SOUNDING && self.room() >= 2
    }

    /// Take an event played into the track, to give on in the order it
    /// came, after what the song gives on its frame. A note begun is given
    /// only when its end will fit; its end always fits.
    fn hear(&mut self, event: Event) {
        let status = (event.data[0] >> 20) & 0xf;
        let channel = ((event.data[0] >> 16) & 0xf) as u8;
        let key = ((event.data[0] >> 8) & 0x7f) as u8;
        let frame = event.frame as usize;
        let begins = status == 0x9 && velocity_of(&event) > 0.0;
        let ends = status == 0x8 || (status == 0x9 && !begins);
        if begins {
            if !self.following {
                self.clip_gain = 1.0;
            }
            if self.live.len() < LIVE && self.room() >= 2 {
                self.live.push((channel, key));
                self.push(frame, 1, event);
            }
        } else if ends {
            match self.live.iter().position(|&n| n == (channel, key)) {
                // Its room was kept when it began.
                Some(i) => {
                    self.live.swap_remove(i);
                    self.push(frame, 1, event);
                }
                None if self.room() >= 1 => self.push(frame, 1, event),
                None => {}
            }
        } else if self.room() >= 1 {
            self.push(frame, 1, event);
        }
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

/// Plays the song's tracks against the transports of a patch, and records
/// what armed tracks hear.
#[derive(Debug, Default)]
pub struct Conductor {
    song: Song,
    players: Vec<Player>,
    /// Where each track node's player is in `players`, so that a block of
    /// many tracks finds each without looking through all of them. Made
    /// again whenever `players` changes, in [`Conductor::prepare`].
    at: HashMap<String, usize>,
    /// The lanes of each track that play and move its gain or its pan, as
    /// they are counted in the song: a track in a song of many finds its
    /// own without looking through all of them in every block. Made again
    /// with the song.
    mixing: HashMap<String, Vec<usize>>,
    /// The beats of the frames of each transport the tracks follow.
    clocks: Vec<Clock>,
    /// Index of each transport in `clocks`, rebuilt in [`Conductor::prepare`].
    clock_at: HashMap<String, usize>,
    /// For each transport in `clocks`, the indices in `players` that follow it,
    /// sorted by `player.node` so `Follower::ran` can merge-walk `song.tracks`.
    transport_players: Vec<Vec<usize>>,
    /// Whether the timeline records.
    recording: bool,
    /// Where it records, in beats: from and to. `None` is everywhere.
    punch: Option<(f64, f64)>,
    /// A transport stopped while it recorded, so it stopped recording:
    /// for the host to say.
    stopped: bool,
    /// The sounds the host decoded, by the hash of their bytes.
    sounds: BTreeMap<[u8; 32], Held>,
    /// What sounds that follow the song's tempo are read with: made with the
    /// first sound there is.
    stretcher: Option<Box<Stretcher>>,
    /// The marks of tracks that went while they recorded, their passes
    /// ended, for the host to read.
    orphans: Vec<(String, Mark)>,
    /// The last pass begun by any of its tracks.
    passes: u32,
    /// Where each transport of the patch stands.
    stands: Vec<Stand>,
    /// Index of each transport in `stands`, rebuilt in [`Conductor::transports`].
    stand_at: HashMap<String, usize>,
    /// For each lane in `song.lanes`, the index of its transport in `stands`.
    lane_stand: Vec<Option<usize>>,
    /// The song that comes on a beat, if one waits.
    cue: Option<Cue>,
    /// The blocks begun so far.
    block: u64,
    /// The frames begun so far, this block's among them.
    now: u64,
}

/// How long before its beat a track that comes in is let through, in seconds:
/// an output opens in 10 ms, which would take the edge off the first note.
const OPENS: f64 = 0.012;

/// A song that comes in place of the one that plays, on a beat.
#[derive(Debug)]
struct Cue {
    beat: f64,
    /// The one that comes, and once it came the one that went, for the host
    /// to free where it likes.
    song: Song,
    /// Its lanes that mix, as [`Conductor::mixing`] has them.
    mixing: HashMap<String, Vec<usize>>,
    /// Its lane-to-stand indices, swapped in [`Conductor::comes`] without allocation.
    lane_stand: Vec<Option<usize>>,
    /// Where the playhead was before the last block, once it rolled.
    last: Option<f64>,
    /// Whether its beat is near enough for the tracks that come in to open.
    opens: bool,
    came: bool,
}

/// The lanes of each track of `song` that play and move its gain or its pan.
fn mixing(song: &Song) -> HashMap<String, Vec<usize>> {
    let mut mixing: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, lane) in song.lanes.iter().enumerate() {
        if lane.playing && matches!(lane.target, Target::Gain | Target::Pan) {
            mixing.entry(lane.track.clone()).or_default().push(i);
        }
    }
    mixing
}

/// What a velocity on a note event is, from 0 to 1.
fn velocity_of(event: &Event) -> f32 {
    (event.data[1] >> 16) as f32 / 65535.0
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
    #[inline(never)]
    pub fn prepare(&mut self, nodes: &[(String, Option<String>)]) {
        // A track that goes while it records ends its pass where it got to,
        // and what it recorded is still read.
        let staying: BTreeSet<&str> = nodes.iter().map(|(node, _)| node.as_str()).collect();
        for player in &mut self.players {
            if staying.contains(player.node.as_str()) {
                continue;
            }
            let at = player.taken_to.unwrap_or(0.0);
            player.end_pass(at);
            let node = player.node.clone();
            self.orphans
                .extend(player.marks.drain(..).map(|m| (node.clone(), m)));
        }
        self.players.retain(|p| staying.contains(p.node.as_str()));
        self.index();
        for (node, transport) in nodes {
            match self.at.get(node.as_str()).map(|&at| &mut self.players[at]) {
                Some(player) => {
                    if player.transport != *transport {
                        player.release_all(0);
                        player.following = false;
                    }
                    player.transport.clone_from(transport);
                }
                None => {
                    self.at.insert(node.clone(), self.players.len());
                    self.players.push(Player::new(node, transport.clone()));
                }
            }
        }
        let followed: BTreeSet<&str> = self
            .players
            .iter()
            .filter_map(|p| p.transport.as_deref())
            .collect();
        self.clocks.retain(|c| followed.contains(c.node.as_str()));
        self.clock_at.clear();
        for (i, clock) in self.clocks.iter().enumerate() {
            self.clock_at.insert(clock.node.clone(), i);
        }
        for player in &self.players {
            if let Some(node) = player.transport.as_deref()
                && !self.clock_at.contains_key(node)
            {
                let idx = self.clocks.len();
                self.clocks.push(Clock::new(node, self.recording));
                self.clock_at.insert(node.to_string(), idx);
            }
        }
        self.transport_players.clear();
        self.transport_players
            .resize_with(self.clocks.len(), Vec::new);
        for (idx, player) in self.players.iter_mut().enumerate() {
            player.clock_idx = player
                .transport
                .as_deref()
                .and_then(|t| self.clock_at.get(t).copied());
            if let Some(c) = player.clock_idx {
                self.transport_players[c].push(idx);
            }
        }
        for group in &mut self.transport_players {
            group.sort_unstable_by(|&a, &b| self.players[a].node.cmp(&self.players[b].node));
        }
        self.sync_song();
        self.sync_lane_stands();
    }

    /// The `ctl.transport` nodes of the patch that runs, whose playheads
    /// the lanes follow. One that stays keeps where it stood. Not called
    /// while a block runs.
    pub fn transports(&mut self, nodes: &[String]) {
        let wanted: BTreeSet<&str> = nodes.iter().map(String::as_str).collect();
        self.stands.retain(|s| wanted.contains(s.node.as_str()));
        self.stand_at.clear();
        for (i, stand) in self.stands.iter().enumerate() {
            self.stand_at.insert(stand.node.clone(), i);
        }
        for node in nodes {
            if !self.stand_at.contains_key(node.as_str()) {
                let idx = self.stands.len();
                self.stands.push(Stand {
                    node: node.clone(),
                    now: 0.0,
                    next: 0.0,
                    block: 0,
                    known: false,
                    plays: false,
                });
                self.stand_at.insert(node.clone(), idx);
            }
        }
        self.sync_lane_stands();
    }

    /// Precompute each lane's transport stand index for `song`.
    fn compute_lane_stands(&self, song: &Song) -> Vec<Option<usize>> {
        song.lanes
            .iter()
            .map(|lane| {
                let transport = self.lane_transport(lane)?;
                self.stand_at.get(transport).copied()
            })
            .collect()
    }

    /// Refresh lane-to-stand indices for the current song and any cued song.
    fn sync_lane_stands(&mut self) {
        self.lane_stand = self.compute_lane_stands(&self.song);
        if let Some(cue) = self.cue.as_ref() {
            let stands = self.compute_lane_stands(&cue.song);
            if let Some(cue) = self.cue.as_mut() {
                cue.lane_stand = stands;
            }
        }
    }

    /// Refresh cached track and gain/pan lane metadata on every player.
    /// Allocates nothing, so [`Conductor::comes`] may call it on the audio thread.
    #[inline(never)]
    fn sync_song(&mut self) {
        for player in &mut self.players {
            match self.song.tracks.get(&player.node) {
                Some(track) => {
                    player.has_track = true;
                    player.audible = track.audible;
                    player.track_gain = track.gain;
                    player.track_pan = track.pan;
                    player.has_notes = !track.notes.is_empty();
                    player.has_audio = !track.audio.is_empty();
                }
                None => {
                    player.has_track = false;
                    player.audible = false;
                    player.track_gain = 1.0;
                    player.track_pan = 0.0;
                    player.has_notes = false;
                    player.has_audio = false;
                }
            }
            let mut gain_lane = None;
            let mut pan_lane = None;
            if let Some(lanes) = self.mixing.get(&player.node) {
                for &i in lanes {
                    let lane = &self.song.lanes[i];
                    if lane.points.is_empty() {
                        continue;
                    }
                    match lane.target {
                        Target::Gain if gain_lane.is_none() => gain_lane = Some(i),
                        Target::Pan if pan_lane.is_none() => pan_lane = Some(i),
                        _ => {}
                    }
                }
            }
            player.gain_lane = gain_lane;
            player.pan_lane = pan_lane;
            player.next_wake_beat = f64::NEG_INFINITY;
        }
    }

    /// A block begins: what each transport says of where it stands from now
    /// on is this block's. It has `frames` frames.
    pub fn begin_block(&mut self, frames: usize) {
        self.block = self.block.wrapping_add(1);
        self.now += frames as u64;
    }

    /// How many frames were begun, whether anything played or not.
    pub fn now(&self) -> u64 {
        self.now
    }

    /// The transport `node` ran this block: its playhead was on beat `now`
    /// on the block's first frame (after what was asked on that frame: a
    /// play, a seek), and is on beat `next` once it has run the block,
    /// playing or not.
    pub fn stood(&mut self, node: &str, now: f64, next: f64) {
        let block = self.block;
        if let Some(&idx) = self.stand_at.get(node) {
            let stand = &mut self.stands[idx];
            stand.now = now;
            stand.next = next;
            stand.block = block;
            stand.known = true;
        }
    }

    /// The beat the playhead of the transport `node` is on, on the first
    /// frame of the block under way: where it stood when it ran in this
    /// block, or, when it has not run yet in this block, where it went on
    /// to at the end of the last one.
    pub fn beat_of(&self, node: &str) -> Option<f64> {
        let &idx = self.stand_at.get(node)?;
        let stand = &self.stands[idx];
        if !stand.known {
            return None;
        }
        Some(match stand.block == self.block {
            true => stand.now,
            false => stand.next,
        })
    }

    /// Index of the player for `node`, so [`crate::host::run_track`] resolves
    /// it once per block instead of hashing `node` on every method call.
    pub(crate) fn player_index(&self, node: &str) -> Option<usize> {
        self.at.get(node).copied()
    }

    /// Where each player is, made again after `players` changed.
    fn index(&mut self) {
        self.at.clear();
        for (at, player) in self.players.iter().enumerate() {
            // The first player of a node, as a search in order finds it.
            self.at.entry(player.node.clone()).or_insert(at);
        }
    }

    /// The player of the track node `node`.
    fn player(&self, node: &str) -> Option<&Player> {
        self.at.get(node).map(|&at| &self.players[at])
    }

    /// The player of the track node `node`, to change.
    fn player_mut(&mut self, node: &str) -> Option<&mut Player> {
        self.at.get(node).map(|&at| &mut self.players[at])
    }

    /// The transport a lane follows: the one its track's node follows, or
    /// the patch's one transport when its track has no node.
    fn lane_transport(&self, lane: &Lane) -> Option<&str> {
        match self.player(&lane.track) {
            Some(player) => player.transport.as_deref(),
            None if self.stands.len() == 1 => Some(self.stands[0].node.as_str()),
            None => None,
        }
    }

    /// The lanes of the song it plays, in the order [`Conductor::lane_value`]
    /// counts them.
    pub fn lanes(&self) -> &[Lane] {
        &self.song.lanes
    }

    /// What the lane `lane` (counted in [`Conductor::lanes`]) gives its
    /// target on the first frame of the block under way, or nothing: the
    /// lane is `Off`, has no points, or follows no transport that ran yet.
    /// It plays whether the transport plays or not: a playhead that stands
    /// still, or is put somewhere, gives the value where it is. But a strip
    /// that the song bends ([`Target::Played`]) it bends only while it
    /// plays, with the notes: who plays along with a song that stands is in
    /// tune.
    pub fn lane_value(&self, lane: usize) -> Option<f32> {
        let lane_obj = self.song.lanes.get(lane).filter(|l| l.playing)?;
        let stand_idx = self.lane_stand.get(lane).copied().flatten()?;
        let stand = &self.stands[stand_idx];
        if !stand.known || (matches!(lane_obj.target, Target::Played(_)) && !stand.plays) {
            return None;
        }
        let beat = match stand.block == self.block {
            true => stand.now,
            false => stand.next,
        };
        lane_obj.value(beat)
    }

    /// The value the first lane of `track` that plays and moves `target`,
    /// its gain or its pan, gives now.
    fn track_lane(&self, track: &str, target: &Target) -> Option<f32> {
        let ours = self.mixing.get(track)?.iter();
        ours.filter(|&&i| self.song.lanes[i].target == *target)
            .find_map(|&i| self.lane_value(i))
    }

    /// Record, or stop recording. While it records, each armed track puts
    /// down what it hears while its transport plays, inside `punch` (from
    /// and to, in beats) when one is given, and does not play its own notes
    /// there: a take replaces what was there as it is recorded. A pass
    /// under way ends where its playhead got to. A transport that stops or
    /// pauses while it records stops the recording. Not called while a
    /// block runs.
    pub fn record(&mut self, on: bool, punch: Option<(f64, f64)>) {
        self.recording = on;
        self.punch = punch.filter(|(from, to)| to > from);
        for clock in &mut self.clocks {
            clock.recording = on;
        }
        if !on {
            for player in &mut self.players {
                let at = player.taken_to.unwrap_or(0.0);
                if player.capturing {
                    player.ended_between = true;
                }
                player.end_pass(at);
                player.taken_to = None;
            }
        }
    }

    /// The sounds of its song, and of the one that waits.
    fn sounds_played(&self) -> BTreeSet<[u8; 32]> {
        let mut all = self.song.sounds();
        all.extend(self.cue.iter().flat_map(|cue| cue.song.sounds()));
        all
    }

    /// The sounds its song plays that it was not given yet, for the host
    /// to decode and give with [`Conductor::give_sound`].
    pub fn sounds_wanted(&self) -> Vec<[u8; 32]> {
        self.sounds_played()
            .into_iter()
            .filter(|hash| !self.sounds.contains_key(hash))
            .collect()
    }

    /// Whether it holds nothing of this sound.
    pub fn lacks_sound(&self, hash: &[u8; 32]) -> bool {
        !self.sounds.contains_key(hash)
    }

    /// A sound its song plays, decoded, by the hash of its bytes. One with no
    /// samples yet gets them with [`Conductor::more_sound`]. Not called while
    /// a block runs.
    pub fn give_sound(&mut self, hash: [u8; 32], sound: Sound) {
        self.stretcher.get_or_insert_default();
        let held = match sound.samples.is_empty() {
            true => Held { sound, song: None },
            false => Held::whole(sound),
        };
        self.sounds.insert(hash, held);
    }

    /// More of a sound it was given the beginning of: the samples from the
    /// one at `from` on, for each frame one per channel. It plays what is
    /// here, and what is here already is not taken again. How many are here
    /// now, or none when it plays no such sound, or lacks what comes before.
    /// Not called while a block runs.
    pub fn more_sound(
        &mut self,
        hash: &[u8; 32],
        from: usize,
        samples: impl ExactSizeIterator<Item = f32>,
    ) -> Option<usize> {
        let here = &mut self.sounds.get_mut(hash)?.sound.samples;
        let there = here.len().checked_sub(from)?;
        if there < samples.len() {
            Arc::get_mut(here)?.extend(samples.skip(there));
        }
        Some(here.len())
    }

    /// All samples of a sound that came in pieces are here, and its strong
    /// attacks begin on these frames: a clip of it can follow the song's tempo
    /// from the next block on. False when it plays no such sound. Not called
    /// while a block runs.
    pub fn end_sound(&mut self, hash: &[u8; 32], attacks: Vec<u32>) -> bool {
        let Some(mut held) = self.sounds.remove(hash) else {
            return false;
        };
        if held.song.is_none() {
            held.sound.attacks = attacks;
            held = Held::whole(held.sound);
        }
        self.sounds.insert(*hash, held);
        true
    }

    /// Let go of the sounds its song no longer plays, and give them, so
    /// that a host frees them where it likes. Not called while a block runs.
    pub fn forget_sounds(&mut self) -> Vec<Sound> {
        let used = self.sounds_played();
        let gone: Vec<[u8; 32]> = (self.sounds.keys())
            .filter(|hash| !used.contains(*hash))
            .copied()
            .collect();
        gone.iter()
            .filter_map(|hash| Some(self.sounds.remove(hash)?.sound))
            .collect()
    }

    /// Where the passes of the track node `node` began (true) and ended in
    /// the block that ran last, by frame, in order, each with its pass (see
    /// [`Mark::Begin`]): for its `start` and `stop` outputs.
    pub fn edges(&self, node: &str) -> &[(u32, bool, u32)] {
        self.player(node).map_or(&[], |p| p.edges.as_slice())
    }

    /// [`Conductor::edges`] for a pre-resolved player index.
    pub(crate) fn edges_at(&self, at: usize) -> &[(u32, bool, u32)] {
        self.players[at].edges.as_slice()
    }

    /// Whether the player at `at` has any audio segments, pending edge step,
    /// or settling tail to render in this block.
    pub(crate) fn has_sound_work(&self, at: usize) -> bool {
        let p = &self.players[at];
        !p.segments.is_empty() || p.due != [0.0; 2] || p.settling != [0.0; 2]
    }

    /// Clear any clip gain trackers left over when a track produces no audio
    /// in this block.
    pub(crate) fn clear_silent_sound(&mut self, at: usize) {
        let levels = &mut self.players[at].levels;
        if !levels.is_empty() {
            levels.clear();
        }
    }

    /// Play the recorded sound of the track node `node` in this block into
    /// `left` and `right`, the samples of the patch at `rate`, adding to
    /// what they hold. A sound at another rate is played at its own speed.
    /// Each clip is played at its gain, through its fades, on the frames
    /// the transport played them at; a gain changed while the clip plays
    /// moves to its new value by [`GAIN_STEP`] a frame. Where its sound is
    /// cut, by the end of a clip, a stop, a seek, a loop or an edit, what
    /// was heard dies away in a few milliseconds, so it does not click; a
    /// sound that goes on after a cut as it did before is played as it is,
    /// and so is a sound from its own first frame. Called once a block for
    /// each track, after its transport ran.
    pub fn sound(&mut self, node: &str, rate: f32, left: &mut [f32], right: &mut [f32]) {
        let Some(&at) = self.at.get(node) else {
            return;
        };
        self.sound_at(at, rate, left, right);
    }

    /// [`Conductor::sound`] for a pre-resolved player index.
    pub(crate) fn sound_at(&mut self, at: usize, rate: f32, left: &mut [f32], right: &mut [f32]) {
        let Player {
            segments,
            levels,
            steps,
            due,
            settling,
            ..
        } = &mut self.players[at];
        if segments.is_empty() && *due == [0.0; 2] && *settling == [0.0; 2] {
            if !levels.is_empty() {
                levels.clear();
            }
            return;
        }
        // The levels of clips this block does not play go first, so that a
        // clip that begins as as many others end finds room.
        levels.retain(|l| segments.iter().any(|s| s.clip == l.clip));
        let block = left.len().min(right.len());
        steps.clear();
        if *due != [0.0; 2] {
            steps.push((0, std::mem::take(due)));
        }
        for segment in segments.drain(..) {
            let Some(Held { sound, song }) = self.sounds.get(&segment.sound) else {
                continue;
            };
            let ratio = sound.rate as f64 / rate.max(1.0) as f64;
            let mut segment = segment;
            // One that follows the song's tempo can be read at another than its
            // own once all of it is here. At its own, what is here is heard.
            let course = match (segment.course, song) {
                (None, _) => None,
                (Some(course), Some(song)) => Some((course, song)),
                (Some(course), None) => {
                    let long = 60.0 * sound.rate as f64 / course.bpm;
                    if (course.per * long / ratio - 1.0).abs() > 1e-6 {
                        continue;
                    }
                    segment.start += course.beat * long - segment.offset * ratio;
                    if ratio == 1.0 {
                        // On its own frames, as they are given once all are here.
                        let here = segment.start + segment.offset;
                        segment.start = here.round() - segment.offset;
                    }
                    None
                }
            };
            let level = match levels.iter().position(|l| l.clip == segment.clip) {
                Some(i) => i,
                None if levels.len() < SEGMENTS => {
                    levels.push(Level {
                        clip: segment.clip,
                        now: segment.gain,
                        warp: None,
                        heard: false,
                    });
                    levels.len() - 1
                }
                None => continue,
            };
            let level = &mut levels[level];
            level.heard = true;
            let end = (segment.at as usize + segment.frames as usize).min(block);
            if let (Some((course, song)), Some(with)) = (course, &mut self.stretcher) {
                let from = segment.at as usize;
                let sides = (&mut left[from..end], &mut right[from..end]);
                let edges = segment.follow(course, song, level, with, rate as f64, sides);
                let Some((first, next)) = edges else { continue };
                if let Some(first) = first {
                    steps.push((segment.at, first.map(|side| -side)));
                }
                if end < block {
                    steps.push((end as u32, next));
                } else {
                    *due = [due[0] + next[0], due[1] + next[1]];
                }
                continue;
            }
            level.warp = None;
            let mut last = None;
            for at in segment.at as usize..end {
                level.step(segment.gain);
                let p = segment.offset + (at - segment.at as usize) as f64;
                let Some(here) = segment.heard(sound, ratio, p) else {
                    if last.is_some() {
                        break;
                    }
                    continue;
                };
                let here = here.map(|side| side * level.now);
                // The sound's own first frame is played as it was made.
                if last.is_none() && at == segment.at as usize && segment.start + p * ratio >= ratio
                {
                    steps.push((at as u32, here.map(|side| -side)));
                }
                left[at] += here[0];
                right[at] += here[1];
                last = Some((at, here));
            }
            let Some((at, last)) = last else { continue };
            let mut then = *level;
            then.step(segment.gain);
            let p = segment.offset + (at + 1 - segment.at as usize) as f64;
            // Where the sound is over it stays where it was.
            let next = (segment.heard(sound, ratio, p))
                .map_or(last, |next| next.map(|side| side * then.now));
            if at + 1 < block {
                steps.push((at as u32 + 1, next));
            } else {
                *due = [due[0] + next[0], due[1] + next[1]];
            }
        }
        levels.retain(|l| l.heard);
        for level in levels.iter_mut() {
            level.heard = false;
        }
        settle(
            steps,
            settling,
            rate,
            &mut left[..block],
            &mut right[..block],
        );
    }

    /// Whether it records, and where.
    pub fn recording(&self) -> (bool, Option<(f64, f64)>) {
        (self.recording, self.punch)
    }

    /// Whether a transport stopped the recording since this was last asked.
    pub fn stopped_recording(&mut self) -> bool {
        std::mem::take(&mut self.stopped)
    }

    /// The mix the song gives the track node `node`: its gain (0 to 4),
    /// its pan (-1 to 1) and whether it is muted, by its own `mute` or
    /// because another track is soloed and it is not. The node gives them
    /// on its `gain`, `pan` and `muted` outputs, which a page wires to the
    /// `audio.out` and `audio.pan` its sound goes through, so that what is
    /// heard after the instrument (a tail, what is played in live) follows
    /// the mix too. A node whose id is no track of the song is as it is:
    /// gain 1, pan 0, not muted.
    ///
    /// A lane of the track's `gain` or `pan` that plays gives that value in
    /// place of the song's, as it has it on the first frame of the block.
    /// On top of either comes the gain of the clip of notes that is heard.
    pub fn mix(&self, node: &str) -> Mix {
        if let Some(&at) = self.at.get(node) {
            return self.mix_at(at);
        }
        match self.song.tracks.get(node) {
            Some(track) => Mix {
                gain: self
                    .track_lane(node, &Target::Gain)
                    .unwrap_or(track.gain)
                    .min(4.0),
                pan: self.track_lane(node, &Target::Pan).unwrap_or(track.pan),
                muted: !track.audible && !self.opens(node),
            },
            None => Mix::default(),
        }
    }

    /// [`Conductor::mix`] for a pre-resolved player index, avoiding HashMap
    /// and BTreeMap lookups on every block.
    pub(crate) fn mix_at(&self, at: usize) -> Mix {
        let player = &self.players[at];
        if !player.has_track {
            return Mix::default();
        }
        let gain = player
            .gain_lane
            .and_then(|i| self.lane_value(i))
            .unwrap_or(player.track_gain);
        let pan = player
            .pan_lane
            .and_then(|i| self.lane_value(i))
            .unwrap_or(player.track_pan);
        Mix {
            gain: (gain * player.clip_gain).min(4.0),
            pan,
            muted: !player.audible && !self.opens(&player.node),
        }
    }

    /// Whether `node` is a track that comes in on a beat that is almost here.
    fn opens(&self, node: &str) -> bool {
        let cue = self.cue.as_ref().filter(|cue| cue.opens && !cue.came);
        cue.and_then(|cue| cue.song.tracks.get(node))
            .is_some_and(|track| track.audible)
    }

    /// Whether the track node `node` is recording a pass now.
    pub fn capturing(&self, node: &str) -> bool {
        self.player(node).is_some_and(|p| p.capturing)
    }

    /// [`Conductor::capturing`] for a pre-resolved player index.
    pub(crate) fn capturing_at(&self, at: usize) -> bool {
        self.players[at].capturing
    }

    /// How far each track that records a pass has got, in beats: the
    /// beat after the last frame it recorded.
    pub fn progress(&self) -> Vec<(String, f64)> {
        (self.players.iter())
            .filter(|p| p.capturing)
            .filter_map(|p| Some((p.node.clone(), p.taken_to?)))
            .collect()
    }

    /// Move what the tracks recorded since this was last called to `out`,
    /// each mark with its track's node, in the order they were put down,
    /// and give how many were lost for want of room. Not called while a
    /// block runs: `out` grows.
    pub fn drain(&mut self, out: &mut Vec<(String, Mark)>) -> usize {
        let mut lost = 0;
        out.append(&mut self.orphans);
        for player in &mut self.players {
            out.extend(player.marks.drain(..).map(|m| (player.node.clone(), m)));
            lost += std::mem::take(&mut player.lost);
        }
        lost
    }

    /// Whether the track node `node` is armed, said before its transport
    /// runs in a block, so that what the transport plays already knows.
    pub fn arm(&mut self, node: &str, armed: bool) {
        if let Some(idx) = self.player_index(node) {
            self.arm_at(idx, armed);
        }
    }

    /// [`Conductor::arm`] by pre-resolved player index, avoiding a map lookup
    /// on the audio thread.
    pub fn arm_at(&mut self, idx: usize, armed: bool) {
        if let Some(player) = self.players.get_mut(idx) {
            if armed && !player.armed {
                player.next_wake_beat = f64::NEG_INFINITY;
            }
            player.armed = armed;
            player.arm_said = true;
        }
    }

    /// The frames of `from..to` (frames of the transport) where `player`'s
    /// own sound gives way to what it records, if any.
    fn replaced_frames(
        recording: bool,
        punch: Option<(f64, f64)>,
        armed: bool,
        map: &Map,
        from: i64,
        to: i64,
    ) -> Option<(i64, i64)> {
        if !(recording && armed) {
            return None;
        }
        let (a, b) = match punch {
            None => (from, to),
            Some((p, q)) => (map.frame_at(p).max(from), map.frame_at(q).min(to)),
        };
        (a < b).then_some((a, b))
    }

    /// Whether the playing of `player`'s own notes at `beat` gives way to
    /// what it records.
    fn replaced(recording: bool, punch: Option<(f64, f64)>, armed: bool, beat: f64) -> bool {
        recording && armed && punch.is_none_or(|(from, to)| beat >= from && beat < to)
    }

    /// The song was moved `beats` along under the transport `transport`, and
    /// its playhead with it: what is on is on where it lies now. Said before
    /// the song that has it there is played. A pass that is recorded ends.
    /// Not called while a block runs.
    pub fn along(&mut self, transport: &str, beats: f64) {
        if let Some(&clock_idx) = self.clock_at.get(transport) {
            for &idx in &self.transport_players[clock_idx] {
                let player = &mut self.players[idx];
                for note in &mut player.sounding {
                    note.on += beats;
                    note.off += beats;
                }
                player.done += beats;
                player.changed = true;
                player.next_wake_beat = f64::NEG_INFINITY;
                if player.capturing {
                    player.end_pass(player.taken_to.unwrap_or(0.0));
                    player.ended_between = true;
                }
                player.taken_to = None;
            }
        }
        if let Some(&stand_idx) = self.stand_at.get(transport) {
            let stand = &mut self.stands[stand_idx];
            stand.now += beats;
            stand.next += beats;
        }
        if let Some(cue) = &mut self.cue {
            cue.beat += beats;
            cue.last = cue.last.map(|last| last + beats);
        }
    }

    /// Have `song` come in place of the one that plays on `beat`, in place of
    /// what waited, or have nothing come. Not called while a block runs.
    pub fn cue(&mut self, next: Option<(f64, Song)>) {
        self.cue = next.map(|(beat, song)| {
            let lane_stand = self.compute_lane_stands(&song);
            Cue {
                beat,
                mixing: mixing(&song),
                lane_stand,
                song,
                last: None,
                opens: false,
                came: false,
            }
        });
    }

    /// The lanes of the song that waits, while it does.
    pub fn coming(&self) -> Option<&[Lane]> {
        let cue = self.cue.as_ref().filter(|cue| !cue.came)?;
        Some(&cue.song.lanes)
    }

    /// Whether the song that waited came. The host then says so, and lets go
    /// of the one before with [`Conductor::cue`].
    pub fn came(&self) -> bool {
        self.cue.as_ref().is_some_and(|cue| cue.came)
    }

    /// A block of `frames` is next, in which `transport` goes on: the song
    /// that waits comes with the block that holds its beat, so that its notes
    /// begin on their own frames. At the end of a loop and where the transport
    /// goes elsewhere before that beat it comes there, and at once when the
    /// transport stands or was moved back. Whether it comes now; nothing is
    /// made or freed here.
    pub fn comes(&mut self, transport: Option<&Transport>, frames: usize) -> bool {
        let Some(cue) = self.cue.as_mut().filter(|cue| !cue.came) else {
            return false;
        };
        if let Some((transport, here)) = transport.and_then(|t| Some((t, t.ahead(0)?))) {
            let line = transport.line(cue.beat);
            let past = |frames: i64| transport.ahead(frames).is_some_and(|beat| beat > line);
            let back = cue.last.is_some_and(|last| here < last - SAME);
            cue.last = Some(here);
            let opening = (OPENS * transport.map().rate()) as i64;
            cue.opens = past(frames as i64 + opening);
            if !back && !past(frames as i64) {
                return false;
            }
        }
        cue.came = true;
        std::mem::swap(&mut self.song, &mut cue.song);
        std::mem::swap(&mut self.mixing, &mut cue.mixing);
        std::mem::swap(&mut self.lane_stand, &mut cue.lane_stand);
        self.sync_song();
        self.keep_sounding();
        true
    }

    /// Play another song from the next block on. A note that is on and is
    /// no longer in the song as it was begun (its clip went, its track was
    /// muted, it was moved) is let go on the first frame of the next block;
    /// one whose end moved ends at its new end. Gives the song before, to be
    /// let go of where nothing waits. Not called while a block runs.
    pub fn set_song(&mut self, song: Song) -> Song {
        self.mixing = mixing(&song);
        self.lane_stand = self.compute_lane_stands(&song);
        let before = std::mem::replace(&mut self.song, song);
        self.sync_song();
        self.keep_sounding();
        before
    }

    /// The song is another one: let go of the notes that are on and not in it.
    fn keep_sounding(&mut self) {
        for player in &mut self.players {
            player.changed = true;
            if player.sounding.is_empty() {
                continue;
            }
            let track = self.song.tracks.get(&player.node);
            let notes: &[Note] = track.map_or(&[], |t| t.notes.as_slice());
            let mut i = 0;
            while i < player.sounding.len() {
                let on = player.sounding[i];
                let start = notes.partition_point(|n| n.on < on.on - SAME);
                let kept = notes[start..]
                    .iter()
                    .take_while(|n| n.on <= on.on + SAME)
                    .find(|n| n.key == on.key);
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
        }
    }

    /// Give the events due for the track node `node` to `emit`, in order. An
    /// event that `emit` refuses (the output is full for this block) and
    /// those after it are given on the first frame of the next block.
    /// `connected` is false when the node's output leads nowhere: what is
    /// due is then let go of.
    pub fn emit(&mut self, node: &str, connected: bool, emit: &mut dyn FnMut(Event) -> bool) {
        self.play(node, connected, &[], false, emit);
    }

    /// As [`Conductor::emit`], for a track that hears `input` (notes on
    /// frames of this block) and is `armed` or not: what it hears is given
    /// on with its own notes, and recorded while the timeline records. It
    /// runs after its transport in the block.
    pub fn play(
        &mut self,
        node: &str,
        connected: bool,
        input: &[Event],
        armed: bool,
        emit: &mut dyn FnMut(Event) -> bool,
    ) {
        let Some(&at) = self.at.get(node) else {
            return;
        };
        self.play_at(at, connected, input, armed, emit);
    }

    /// [`Conductor::play`] for a pre-resolved player index.
    pub(crate) fn play_at(
        &mut self,
        at: usize,
        connected: bool,
        input: &[Event],
        armed: bool,
        emit: &mut dyn FnMut(Event) -> bool,
    ) {
        let player = &mut self.players[at];
        // The arm its transport played by, when it was said, is the one it
        // records by too: one value for the block.
        if !std::mem::take(&mut player.arm_said) {
            player.armed = armed;
        }
        let armed = player.armed;
        player.edges.clear();
        if std::mem::take(&mut player.ended_between) {
            player.edge(0, false);
        }
        let clock = player.clock_idx.and_then(|idx| self.clocks.get(idx));
        if let Some(clock) = clock.filter(|c| c.recording || player.capturing) {
            let punch = self.punch;
            let recording = clock.recording;
            let mut next = 0;
            let mut last_played = None;
            for f in 0..clock.frames.min(MOST_FRAMES) {
                let beat = clock.beats[f];
                let playing = !beat.is_nan();
                let jumped = playing && player.taken_to.is_some() && clock.moved[f];
                let wanted = playing && Self::replaced(recording, punch, armed, beat);
                if player.capturing && (!wanted || jumped) {
                    let to = player.taken_to.unwrap_or(beat);
                    let to = punch.map_or(to, |(_, end)| to.min(end));
                    player.end_pass(to);
                    player.edge(f, false);
                }
                if wanted && !player.capturing {
                    // A punch that begins between two frames begins on its beat.
                    let begin = match punch {
                        Some((from, _)) if beat - from < clock.after[f] - beat => from.min(beat),
                        _ => beat,
                    };
                    player.capturing = true;
                    self.passes = self.passes.checked_add(1).unwrap_or(1);
                    player.pass = self.passes;
                    player.mark(Mark::Begin {
                        beat: begin,
                        pass: player.pass,
                    });
                    player.edge(f, true);
                    player.said = [0.0; STRIPS.len()];
                }
                if player.capturing {
                    for strip in 0..STRIPS.len() {
                        let value = player.strips[strip];
                        if value != player.said[strip] {
                            player.said[strip] = value;
                            let strip = strip as u8;
                            player.mark(Mark::Strip { beat, strip, value });
                        }
                    }
                }
                while next < input.len() && input[next].frame as usize <= f {
                    let event = input[next];
                    next += 1;
                    if !player.capturing {
                        continue;
                    }
                    let status = (event.data[0] >> 20) & 0xf;
                    let key = ((event.data[0] >> 8) & 0x7f) as u8;
                    let velocity = velocity_of(&event);
                    match status {
                        0x9 if velocity > 0.0 => player.mark(Mark::On {
                            beat,
                            key,
                            velocity,
                        }),
                        0x9 | 0x8 => player.mark(Mark::Off { beat, key }),
                        _ => {}
                    }
                }
                player.taken_to = playing.then(|| clock.after[f]);
                if playing {
                    last_played = Some(f);
                }
            }
            if !clock.playing && player.capturing {
                let to = player.taken_to.unwrap_or(0.0);
                player.end_pass(to);
                let frame = last_played.map_or(0, |f| f + 1);
                player.edge(frame.min(clock.frames.saturating_sub(1)), false);
            }
        }
        // What it hears goes on to its instrument, in the order it came,
        // after the song's notes of its frame.
        for event in input {
            player.hear(*event);
        }
        if !connected {
            player.queue.clear();
            if player.voices_active {
                player.voices = [[0; 128]; 16];
                player.voices_active = false;
            }
            player.live.clear();
            return;
        }
        if player.queue.is_empty() {
            return;
        }
        if player.queue.len() > 1 {
            player
                .queue
                .sort_unstable_by_key(|q| (q.frame, q.rank, q.seq));
        }
        let mut given = 0;
        for queued in &player.queue {
            let mut event = queued.event;
            event.frame = queued.frame;
            let key = ((event.data[0] >> 8) & 0x7f) as usize;
            let channel = ((event.data[0] >> 16) & 0xf) as usize;
            let status = (event.data[0] >> 20) & 0xf;
            let on = status == 0x9 && velocity_of(&event) > 0.0;
            let off = status == 0x8 || (status == 0x9 && !on);
            let voices = &mut player.voices[channel][key];
            // An off while another note of its key is on lets go of
            // nothing: the last off lets go of the key.
            if off && *voices > 1 {
                *voices -= 1;
                given += 1;
                continue;
            }
            if !emit(event) {
                break;
            }
            if on {
                *voices = voices.saturating_add(1);
                player.voices_active = true;
            } else if off {
                *voices = 0;
            }
            given += 1;
        }
        player.queue.drain(..given);
        for queued in &mut player.queue {
            queued.frame = 0;
            queued.rank = 0;
        }
    }

    /// Where the strips of the keyboard are that plays the instrument of the
    /// track node `node`, for the pass it records.
    pub fn stripped(&mut self, node: &str, strips: [f32; STRIPS.len()]) {
        if let Some(player) = self.player_mut(node) {
            player.strips = strips;
        }
    }

    /// [`Conductor::stripped`] for a pre-resolved player index.
    pub(crate) fn stripped_at(&mut self, at: usize, strips: [f32; STRIPS.len()]) {
        self.players[at].strips = strips;
    }

    /// A key that sounds on the instrument the track node `node` plays was
    /// put down before the track was there, and is held on its input: it is
    /// the track's now, so a note of the song on that key does not cut it.
    /// Not called while a block runs.
    pub fn take(&mut self, node: &str, channel: u8, key: u8) {
        if let Some(player) = self.player_mut(node)
            && player.live.len() < LIVE
        {
            player.live.push((channel, key));
            let voices = &mut player.voices[channel as usize & 0xf][key as usize & 0x7f];
            *voices = voices.saturating_add(1);
            player.voices_active = true;
        }
    }

    /// Sound a note on the instrument the track node `node` plays, from the
    /// first frame of the next block it runs: a person hearing a note of the
    /// track as they draw or click it. It is given on as a note played into
    /// the track is, and never recorded, armed or not. Its end is said the
    /// same way; the engine lets go of it when the track is taken away.
    /// `event` is a note on or off. Refused for a node that plays no track.
    pub fn audition(&mut self, node: &str, mut event: Event) -> Result<(), String> {
        let Some(player) = self.player_mut(node) else {
            return Err(format!("node '{node}' plays no track of the song yet"));
        };
        event.frame = 0;
        player.hear(event);
        Ok(())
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
    fn ran(
        &mut self,
        node: &str,
        at: usize,
        map: &Map,
        from: i64,
        frames: usize,
        moved: bool,
        between: f64,
    ) {
        let Some(&clock_idx) = self.clock_at.get(node) else {
            return;
        };
        let to = from + frames as i64;
        let frame_of = |beat: f64| at as i64 + (map.frame_at(beat) - from).max(0);
        let recording = self.recording;
        {
            let clock = &mut self.clocks[clock_idx];
            clock.begin(recording);
            clock.rolled |= frames > 0;
            if clock.recording {
                let mut beat = map.beat_at(from as f64);
                if let Some(slot) = clock.moved.get_mut(at) {
                    *slot |= moved;
                }
                for k in 0..frames {
                    let after = map.beat_at((from + k as i64 + 1) as f64);
                    if let Some(slot) = clock.beats.get_mut(at + k) {
                        *slot = beat;
                        clock.after[at + k] = after;
                    }
                    beat = after;
                }
            }
        }
        let punch = self.punch;
        let soon = to + (map.rate() * GAIN_LEAD) as i64;
        // Two-frame safety margin above `soon` ensures rounding in `map.frame_at`
        // can never cause an event or GAIN_LEAD window to be skipped.
        let soon_beat = map.beat_at((soon + 2) as f64);
        let player_indices = &self.transport_players[clock_idx];
        let players = &mut self.players;
        let tracks = &self.song.tracks;
        for &idx in player_indices {
            let player = &mut players[idx];
            // A playhead put elsewhere (a seek, a play, the end of a loop)
            // jumped: what was on is let go where it lands. A change of
            // tempo does not move it.
            let jumped = moved || !player.following;
            let reset_cursors = jumped || player.changed;
            if !reset_cursors && !recording && !player.armed && soon_beat < player.next_wake_beat {
                player.last_end = Some(at + frames);
                continue;
            }
            if jumped {
                player.release_all(at);
            }
            // What a take records over is not played while it records: from
            // the frame where that begins, in this stretch.
            let replaced = Self::replaced_frames(recording, punch, player.armed, map, from, to);
            let cut = replaced.map(|(a, _)| (at as i64 + a - from) as usize);
            // Notes that end in this stretch: one that began before the take
            // and ends inside it ends where the take begins.
            let mut i = 0;
            while i < player.sounding.len() {
                let note = player.sounding[i];
                if map.frame_at(note.off) < to {
                    player.sounding.swap_remove(i);
                    let mut off = frame_of(note.off) as usize;
                    if let (Some(cut), Some((a, _))) = (cut, replaced)
                        && map.frame_at(note.on) < a
                    {
                        off = off.min(cut);
                    }
                    player.push(off, 0, note_off(0, note.key));
                } else {
                    i += 1;
                }
            }
            // Only look up `self.song.tracks` when this track actually has notes or audio.
            let track = (player.has_notes || player.has_audio)
                .then(|| tracks.get(&player.node))
                .flatten();
            let notes: &[Note] = track.map_or(&[], |t| t.notes.as_slice());
            let swells = track.map_or(&[][..], |t| t.swells.as_slice());
            if reset_cursors {
                // Where it lands, the notes that fall before it are passed,
                // and so are those a change of the song put behind it.
                let passed = notes.partition_point(|n| map.frame_at(n.on) < from);
                let behind = passed
                    .checked_sub(1)
                    .map_or(f64::NEG_INFINITY, |i| notes[i].on);
                if jumped {
                    player.done = behind;
                    player.note_cursor = passed;
                } else {
                    player.done = player.done.max(behind);
                    player.note_cursor = notes.partition_point(|n| n.on <= player.done);
                }
                player.changed = false;
            }
            // Every note after the last one come to whose frame is before
            // the stretch's end, on its frame or, put behind the playhead
            // by a change of tempo, on the first.
            let mut cursor = player.note_cursor;
            while cursor < notes.len() {
                let note = &notes[cursor];
                let f = map.frame_at(note.on);
                if f >= to {
                    break;
                }
                player.done = note.on;
                cursor += 1;
                if !player.can_start() {
                    continue;
                }
                if Self::replaced(recording, punch, player.armed, note.on) {
                    continue;
                }
                let on_frame = (at as i64 + f.max(from) - from) as usize;
                player.push(on_frame, 1, note_on(0, note.key, note.velocity));
                let off = map.frame_at(note.off);
                if off < to {
                    let mut off_frame = (at as i64 + off - from).max(on_frame as i64) as usize;
                    // One that runs into where the take begins ends there.
                    if let Some(cut) = cut.filter(|c| on_frame < *c && *c < off_frame) {
                        off_frame = cut;
                    }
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
            player.note_cursor = cursor;
            // The gain of the clip that is heard: of the note about to
            // begin, or else of the last one begun or passed; where the clip
            // draws a line for it, as that has it on the stretch's first frame.
            let mut has_active_swell = false;
            if !notes.is_empty() {
                let next = player.note_cursor;
                let near = notes.get(next).filter(|n| map.frame_at(n.on) < soon);
                if near.is_some() {
                    // Stay awake while anticipating an upcoming clip gain so a
                    // tempo decrease can restore the previous clip's gain.
                    has_active_swell = true;
                }
                if let Some(note) = near.or_else(|| notes[..next].last()) {
                    player.clip_gain = match note.swell {
                        Some(at) => {
                            has_active_swell = true;
                            let beat = map.beat_at(from as f64).max(note.on);
                            note.gain * swells[at].gain(beat)
                        }
                        None => note.gain,
                    };
                }
            }
            // What is on where the take begins is let go there: what began
            // before it, not what begins after a punch that ends in the
            // stretch, which ends when it ends.
            if let (Some(cut), Some((a, _))) = (cut, replaced) {
                let mut i = 0;
                while i < player.sounding.len() {
                    let note = player.sounding[i];
                    if map.frame_at(note.on) < a {
                        player.sounding.swap_remove(i);
                        player.push(cut, 0, note_off(0, note.key));
                    } else {
                        i += 1;
                    }
                }
            }
            // The stretches of its sound that the playhead runs through,
            // where its own sound is not replaced by what it records.
            let mut audio_active = false;
            if let Some(track) = track.filter(|t| !t.audio.is_empty()) {
                let sounds = track.audio.as_slice();
                let max_off = track.audio_max_off.as_slice();
                if max_off.len() == sounds.len() {
                    if reset_cursors
                        || player.audio_cursor > sounds.len()
                        || (player.audio_cursor > 0
                            && map.frame_at(max_off[player.audio_cursor - 1]) > from)
                    {
                        player.audio_cursor = max_off.partition_point(|&m| map.frame_at(m) <= from);
                    } else {
                        while player.audio_cursor < sounds.len()
                            && map.frame_at(max_off[player.audio_cursor]) <= from
                        {
                            player.audio_cursor += 1;
                        }
                    }
                } else {
                    player.audio_cursor = 0;
                }
                for audio in &sounds[player.audio_cursor..] {
                    let on = map.frame_at(audio.on);
                    if on >= to {
                        break;
                    }
                    let off = map.frame_at(audio.off);
                    if off <= from {
                        continue;
                    }
                    audio_active = true;
                    let (first, last) = (on.max(from), off.min(to));
                    let pieces = match replaced {
                        Some((a, b)) => [(first, last.min(a)), (first.max(b), last)],
                        None => [(first, last), (0, 0)],
                    };
                    let origin = map.frame_at(audio.origin);
                    let since = |beat: f64| (map.frame_at(beat) - origin) as f64;
                    let end = since(audio.end);
                    let begin = since(audio.from);
                    let fade_in = (begin, since(audio.from + audio.fade_in.0), audio.fade_in.1);
                    let fade_out = (since(audio.end - audio.fade_out.0), end, audio.fade_out.1);
                    let line = audio.swell.map(|at| &swells[at]);
                    for (mut first, end) in pieces {
                        while first < end && player.segments.len() < SEGMENTS {
                            // As far as the line of its gain goes straight on.
                            let (last, swell) = match line {
                                None => (end, None),
                                Some(line) => {
                                    let points = line.points();
                                    let on = |(beat, root): (f64, f32)| (map.frame_at(beat), root);
                                    let next = points.partition_point(|p| on(*p).0 <= first);
                                    let (at, root) = on(points[next.saturating_sub(1)]);
                                    let (to, by) = match points.get(next).map(|p| on(*p)) {
                                        None => (end, 0.0),
                                        Some((to, _)) if next == 0 => (to, 0.0),
                                        Some((to, then)) => {
                                            (to, (then - root) as f64 / (to - at) as f64)
                                        }
                                    };
                                    (end.min(to), Some(((at - origin) as f64, root, by)))
                                }
                            };
                            let course = (audio.bpm > 0.0).then(|| {
                                let beat = map.beat_at(first as f64 + between);
                                let to = map.beat_at(last as f64 + between);
                                Course {
                                    beat: beat - audio.origin,
                                    per: (to - beat) / (last - first) as f64,
                                    bpm: audio.bpm,
                                }
                            });
                            player.segments.push(Segment {
                                course,
                                at: (at as i64 + first - from) as u32,
                                frames: (last - first) as u32,
                                offset: (first - origin) as f64 + between,
                                start: audio.start,
                                sound: audio.sound,
                                gain: audio.gain,
                                swell,
                                fade_in,
                                fade_out,
                                clip: audio.clip,
                            });
                            first = last;
                        }
                    }
                }
            }
            if recording || player.armed || audio_active || has_active_swell {
                player.next_wake_beat = f64::NEG_INFINITY;
            } else {
                let mut wake = f64::INFINITY;
                for s in &player.sounding {
                    wake = wake.min(s.off);
                }
                if let Some(next_note) = notes.get(player.note_cursor) {
                    wake = wake.min(next_note.on);
                }
                if let Some(next_audio) = track.and_then(|t| t.audio.get(player.audio_cursor)) {
                    wake = wake.min(next_audio.on);
                }
                player.next_wake_beat = wake;
            }
            player.following = true;
            player.last_end = Some(at + frames);
        }
    }

    fn ended(&mut self, node: &str, frames: usize, playing: bool) {
        let recording = self.recording;
        if let Some(&stand_idx) = self.stand_at.get(node) {
            self.stands[stand_idx].plays = playing;
        }
        let Some(&clock_idx) = self.clock_at.get(node) else {
            return;
        };
        let clock = &mut self.clocks[clock_idx];
        clock.begin(recording);
        clock.done = true;
        clock.frames = frames;
        // A transport that stops or pauses while recording stops the
        // recording, from the next block on: this one is recorded to
        // where it stopped.
        if (clock.playing || clock.rolled) && !playing && self.recording {
            self.recording = false;
            self.stopped = true;
        }
        clock.playing = playing;
        for &idx in &self.transport_players[clock_idx] {
            let player = &mut self.players[idx];
            if !playing {
                let frame = player.last_end.unwrap_or(0).min(frames.saturating_sub(1));
                player.release_all(frame);
                player.following = false;
                player.next_wake_beat = f64::NEG_INFINITY;
            }
            player.last_end = None;
        }
    }
}
