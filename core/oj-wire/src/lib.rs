//! The real-time wire between the `oj` engine and a plugin host.
//!
//! A plugin runs in a host process of its own, beside the engine. Each node
//! of a plugin kind has one region of memory that both processes map: a
//! header, the events of one block, the notes the plugin made in it, the
//! block's audio in and the audio the plugin gave back. The engine fills a block and posts its number; the host
//! processes it and says it is done with the same number. Each side wakes the
//! other through a futex in the region on Linux, and by looking every 50 µs
//! elsewhere. Nobody takes a lock and nothing is allocated per block.
//!
//! The two sides take turns: the engine writes the inputs only while no block
//! is posted, and the host writes the outputs only while one is. The engine
//! never trusts what it reads back: every count is clamped to the shape the
//! engine created the region with, and samples are copied out, never lent.
//!
//! This crate holds all the unsafe code of the plugin path (mapping memory and
//! the futex calls), and that of [`first`] and [`tiny`], which both processes
//! use, so that `oj` itself keeps `#![forbid(unsafe_code)]`.

pub mod first;
pub mod tiny;

use memmap2::MmapRaw;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// The first word of every region: "OJPW".
pub const MAGIC: u32 = 0x4f4a_5057;
/// The layout of the region. A host built for another one refuses it.
pub const VERSION: u32 = 5;
/// The most events one block carries to the plugin, and the most notes it
/// carries back.
pub const MAX_EVENTS: usize = 256;
/// The most channels on each side.
pub const MAX_CHANNELS: u32 = 64;
/// The longest block, in frames.
pub const MAX_BLOCK: u32 = 8192;
/// The most bytes of state a plugin host sends in one answer: a state is
/// kept as a blob, and a blob holds at most this (`oj_core::abi::MAX_BLOB`).
pub const MAX_STATE: usize = 1 << 28;

/// The host's word for a plugin whose sound has not been numbers for a while
/// and will not be again until it starts anew.
pub const LOST: u32 = 1;

const INS_AT: usize = 8;
const OUTS_AT: usize = 12;
const BLOCK_AT: usize = 16;
// Each word that one side waits on has a cache line of its own, paired with a
// waiter counter in the same cache line so fast blocks elide FUTEX_WAKE syscalls.
const REQUEST_AT: usize = 64;
const REQUEST_WAITERS_AT: usize = 68;
const DONE_AT: usize = 128;
const DONE_WAITERS_AT: usize = 132;
const BEAT_AT: usize = 192;
const LATENCY_AT: usize = 196;
const FRAMES_AT: usize = 256;
const COUNT_AT: usize = 260;
const STATUS_AT: usize = 264;
const SONG_AT: usize = 268;
const BPM_AT: usize = 272;
const BEAT_AT_FRAME_0: usize = 276;
const NOTES_AT: usize = 280;
const BAR_AT: usize = 284;
const BAR_START_AT: usize = 288;
const PER_BAR_AT: usize = 292;
const UNIT_AT: usize = 296;
const FIRST_AT: usize = 300;
const EVENTS_AT: usize = 320;
const EVENT_BYTES: usize = 24;
const MADE_AT: usize = EVENTS_AT + MAX_EVENTS * EVENT_BYTES;
const AUDIO_AT: usize = MADE_AT + MAX_EVENTS * EVENT_BYTES;

/// What one event is. The meaning of `a`, `b` and `value` depends on it.
pub mod kind {
    /// A parameter takes a value: `a` is the parameter's index in the plugin's
    /// list, `value` the value.
    pub const PARAM: u32 = 1;
    /// A note starts: `a` is the key, `b` the MIDI channel, `value` the
    /// velocity from 0 to 1.
    pub const NOTE_ON: u32 = 2;
    /// A note ends, with the same fields as [`NOTE_ON`]. In what a plugin
    /// made, a key over 127 is every key, and a channel over 15 every channel.
    pub const NOTE_OFF: u32 = 3;
    /// A message of MIDI 1.0 that is no note, a pedal or a pitch bend: `a` is
    /// its status byte, `b` its two data bytes, the second one eight bits up.
    pub const MIDI: u32 = 4;
}

/// One event of a block, on its frame.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Event {
    /// The frame of the block it happens on.
    pub frame: u32,
    /// What it is: one of [`kind`].
    pub kind: u32,
    /// The first field.
    pub a: u32,
    /// The second field.
    pub b: u32,
    /// The value.
    pub value: f64,
}

/// Where the song is on the first frame of a block.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Song {
    /// Whether it plays, or stands still.
    pub playing: bool,
    /// Its tempo there, in quarter notes a minute.
    pub bpm: f32,
    /// Quarter notes since its start.
    pub beats: f32,
    /// The bar it is in, 1 for the first.
    pub bar: f32,
    /// Where that bar starts, in quarter notes since the song's start.
    pub bar_start: f32,
    /// Beats of the meter in that bar: the 3 of 3/4.
    pub per_bar: f32,
    /// The note a beat of the meter is: the 4 of 3/4.
    pub unit: f32,
}

/// How many channels go in and out, and the longest block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shape {
    /// Channels of audio given to the plugin.
    pub ins: u32,
    /// Channels of audio the plugin gives back.
    pub outs: u32,
    /// The longest block, in frames.
    pub max_block: u32,
}

impl Shape {
    fn valid(&self) -> bool {
        self.ins <= MAX_CHANNELS
            && self.outs <= MAX_CHANNELS
            && (1..=MAX_BLOCK).contains(&self.max_block)
    }

    /// Bytes the region takes.
    pub fn size(&self) -> usize {
        AUDIO_AT + (self.ins + self.outs) as usize * self.max_block as usize * 4
    }
}

/// One region, mapped into this process.
pub struct Region {
    map: MmapRaw,
    shape: Shape,
    path: PathBuf,
}

impl Region {
    /// Make a new region in a file that must not exist yet, readable and
    /// writable by this user alone. The engine does this.
    pub fn create(path: &Path, shape: Shape) -> std::io::Result<Region> {
        if !shape.valid() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("a region of {shape:?} is not one this wire carries"),
            ));
        }
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(path)?;
        file.set_len(shape.size() as u64)?;
        let map = MmapRaw::map_raw(&file)?;
        let region = Region {
            map,
            shape,
            path: path.to_path_buf(),
        };
        region.put(INS_AT, shape.ins);
        region.put(OUTS_AT, shape.outs);
        region.put(BLOCK_AT, shape.max_block);
        region.put(4, VERSION);
        // The magic word last, so a host never takes a region half made.
        region.word(0).store(MAGIC, Ordering::Release);
        Ok(region)
    }

    /// Map a region the engine made. The plugin host does this.
    pub fn open(path: &Path) -> std::io::Result<Region> {
        let file = OpenOptions::new().read(true).write(true).open(path)?;
        let bad = |why: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, why.to_string());
        let len = file.metadata()?.len() as usize;
        if len < AUDIO_AT {
            return Err(bad("the region is too short"));
        }
        let map = MmapRaw::map_raw(&file)?;
        if map.len() < AUDIO_AT {
            return Err(bad("the region is too short"));
        }
        let mut region = Region {
            map,
            shape: Shape {
                ins: 0,
                outs: 0,
                max_block: 1,
            },
            path: path.to_path_buf(),
        };
        if region.word(0).load(Ordering::Acquire) != MAGIC || region.get(4) != VERSION {
            return Err(bad("the region is not one this host can read"));
        }
        let shape = Shape {
            ins: region.get(INS_AT),
            outs: region.get(OUTS_AT),
            max_block: region.get(BLOCK_AT),
        };
        if !shape.valid() || shape.size() != region.map.len() {
            return Err(bad("the region's shape does not match its size"));
        }
        region.shape = shape;
        Ok(region)
    }

    /// The file the region lies in.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Its channels and longest block, as they were made.
    pub fn shape(&self) -> Shape {
        self.shape
    }

    fn word(&self, at: usize) -> &AtomicU32 {
        assert!(at.is_multiple_of(4) && at + 4 <= AUDIO_AT);
        // SAFETY: the map is at least AUDIO_AT bytes (checked when it was made
        // or opened), page aligned, and lives as long as `self`; `at` is a
        // multiple of 4 inside it. An AtomicU32 has the size and alignment of
        // a u32, and every access to these words, in either process, is atomic.
        unsafe { &*(self.map.as_mut_ptr().add(at) as *const AtomicU32) }
    }

    fn put(&self, at: usize, value: u32) {
        self.word(at).store(value, Ordering::Relaxed);
    }

    fn get(&self, at: usize) -> u32 {
        self.word(at).load(Ordering::Relaxed)
    }

    /// Post block `seq`: what was written for it may now be read by the host.
    /// Elides the `FUTEX_WAKE` syscall when the host is already spinning/awake.
    pub fn post(&self, seq: u32) {
        let word = self.word(REQUEST_AT);
        word.store(seq, Ordering::Release);
        std::sync::atomic::fence(Ordering::SeqCst);
        if self.word(REQUEST_WAITERS_AT).load(Ordering::Relaxed) != 0 {
            wake(word);
        }
    }

    /// The block posted last.
    pub fn request(&self) -> u32 {
        self.word(REQUEST_AT).load(Ordering::Acquire)
    }

    /// Say that block `seq` is done: its outputs may now be read.
    /// Elides the `FUTEX_WAKE` syscall when the engine is still in its spin window.
    pub fn finish(&self, seq: u32) {
        let word = self.word(DONE_AT);
        word.store(seq, Ordering::Release);
        std::sync::atomic::fence(Ordering::SeqCst);
        if self.word(DONE_WAITERS_AT).load(Ordering::Relaxed) != 0 {
            wake(word);
        }
    }

    /// The block done last.
    pub fn done(&self) -> u32 {
        self.word(DONE_AT).load(Ordering::Acquire)
    }

    /// Wake whoever waits for a block to be posted, without posting one: a
    /// host thread that should look at whether it is still wanted.
    pub fn nudge(&self) {
        wake(self.word(REQUEST_AT));
    }

    /// Wait until a block other than `last` is posted, for at most `patience`.
    /// Returns its number.
    pub fn wait_request(&self, last: u32, patience: Duration) -> Option<u32> {
        const SPIN: Duration = Duration::from_micros(20);
        let word = self.word(REQUEST_AT);
        let waiters = self.word(REQUEST_WAITERS_AT);
        let began = Instant::now();
        let until = began + patience;
        loop {
            let now = word.load(Ordering::Acquire);
            if now != last {
                return Some(now);
            }
            let time = Instant::now();
            let left = until.checked_duration_since(time)?;
            if left.is_zero() {
                return None;
            }
            if time.saturating_duration_since(began) < SPIN {
                (0..16).for_each(|_| std::hint::spin_loop());
                continue;
            }
            waiters.fetch_add(1, Ordering::SeqCst);
            let recheck = word.load(Ordering::SeqCst);
            if recheck != last {
                waiters.fetch_sub(1, Ordering::Relaxed);
                return Some(recheck);
            }
            wait_on(word, recheck, left);
            waiters.fetch_sub(1, Ordering::Relaxed);
        }
    }

    /// Wait until block `seq` is done, or `deadline` passes. Looks without a
    /// pause at first, because a block usually comes back within
    /// microseconds, and again shortly before the deadline: a core that fell
    /// asleep meanwhile takes a while to wake, and the engine has the rest of
    /// its block to make then.
    pub fn wait_done(&self, seq: u32, deadline: Instant) -> bool {
        const AT_FIRST: Duration = Duration::from_micros(30);
        const AT_LAST: Duration = Duration::from_micros(200);
        let word = self.word(DONE_AT);
        let waiters = self.word(DONE_WAITERS_AT);
        let began = Instant::now();
        loop {
            // The time first, so that a block done by the deadline counts.
            let time = Instant::now();
            let now = word.load(Ordering::Acquire);
            if now == seq {
                return true;
            }
            let left = deadline.saturating_duration_since(time);
            if left.is_zero() {
                return false;
            }
            if left <= AT_LAST || time - began < AT_FIRST {
                (0..32).for_each(|_| std::hint::spin_loop());
            } else {
                waiters.fetch_add(1, Ordering::SeqCst);
                let recheck = word.load(Ordering::SeqCst);
                if recheck == seq {
                    waiters.fetch_sub(1, Ordering::Relaxed);
                    return true;
                }
                wait_on(word, recheck, left - AT_LAST);
                waiters.fetch_sub(1, Ordering::Relaxed);
            }
        }
    }

    /// The host is alive: it counts up this word now and then.
    pub fn beat(&self) {
        self.word(BEAT_AT).fetch_add(1, Ordering::Relaxed);
    }

    /// How often the host has said it is alive.
    pub fn heartbeat(&self) -> u32 {
        self.word(BEAT_AT).load(Ordering::Relaxed)
    }

    /// The plugin's latency in frames, as the host says it.
    pub fn set_latency(&self, frames: u32) {
        self.put(LATENCY_AT, frames);
    }

    /// The plugin's latency in frames.
    pub fn latency(&self) -> u32 {
        self.get(LATENCY_AT)
    }

    /// The host's thread that runs the blocks says by its number that it wants
    /// to come before ordinary ones ([`first::Guest`]), or by 0 that it does
    /// not, or already comes first.
    pub fn set_wants_first(&self, thread: u32) {
        self.put(FIRST_AT, thread);
    }

    /// The thread of the host that wants to come first, or 0.
    pub fn wants_first(&self) -> u32 {
        self.get(FIRST_AT)
    }

    /// Say how the plugin does: 0 when it does well, or [`LOST`].
    pub fn set_status(&self, status: u32) {
        self.put(STATUS_AT, status);
    }

    /// What the host last said of the plugin.
    pub fn status(&self) -> u32 {
        self.get(STATUS_AT)
    }

    /// Write the frames and the events of the next block. Events past
    /// [`MAX_EVENTS`] are left out; the count of those written is returned.
    pub fn set_block(&self, frames: u32, events: &[Event]) -> usize {
        let frames = frames.min(self.shape.max_block);
        let count = events.len().min(MAX_EVENTS);
        self.put(FRAMES_AT, frames);
        for (i, event) in events[..count].iter().enumerate() {
            self.put_event(EVENTS_AT + i * EVENT_BYTES, event, frames);
        }
        self.put(COUNT_AT, count as u32);
        count
    }

    fn put_event(&self, at: usize, event: &Event, frames: u32) {
        self.put(at, event.frame.min(frames.saturating_sub(1)));
        self.put(at + 4, event.kind);
        self.put(at + 8, event.a);
        self.put(at + 12, event.b);
        let bits = event.value.to_bits();
        self.put(at + 16, bits as u32);
        self.put(at + 20, (bits >> 32) as u32);
    }

    /// Write the notes the plugin made in the posted block. Those past
    /// [`MAX_EVENTS`] are left out.
    pub fn set_notes(&self, notes: &[Event]) {
        let count = notes.len().min(MAX_EVENTS);
        for (i, note) in notes[..count].iter().enumerate() {
            self.put_event(MADE_AT + i * EVENT_BYTES, note, self.frames());
        }
        self.put(NOTES_AT, count as u32);
    }

    /// How many notes the plugin made in the block done last, held to
    /// [`MAX_EVENTS`].
    pub fn notes(&self) -> usize {
        (self.get(NOTES_AT) as usize).min(MAX_EVENTS)
    }

    /// Note `i` of the block done last.
    pub fn note(&self, i: usize) -> Event {
        self.event_at(MADE_AT + i.min(MAX_EVENTS - 1) * EVENT_BYTES)
    }

    /// Say where the song is in the next block: `None` in a patch that keeps
    /// no time.
    pub fn set_song(&self, song: Option<Song>) {
        let Some(song) = song else {
            return self.put(SONG_AT, 0);
        };
        self.put(SONG_AT, 1 + u32::from(song.playing));
        self.put(BPM_AT, song.bpm.to_bits());
        self.put(BEAT_AT_FRAME_0, song.beats.to_bits());
        self.put(BAR_AT, song.bar.to_bits());
        self.put(BAR_START_AT, song.bar_start.to_bits());
        self.put(PER_BAR_AT, song.per_bar.to_bits());
        self.put(UNIT_AT, song.unit.to_bits());
    }

    /// Where the song is in the posted block. `None` too for a tempo or a
    /// place no song has.
    pub fn song(&self) -> Option<Song> {
        let state = self.get(SONG_AT);
        let number = |at| f32::from_bits(self.get(at));
        let song = Song {
            playing: state == 2,
            bpm: number(BPM_AT),
            beats: number(BEAT_AT_FRAME_0),
            bar: number(BAR_AT),
            bar_start: number(BAR_START_AT),
            per_bar: number(PER_BAR_AT),
            unit: number(UNIT_AT),
        };
        let places = [song.beats, song.bar, song.bar_start];
        let fits = song.bpm.is_finite()
            && song.bpm > 0.0
            && places.iter().all(|x| x.is_finite())
            && song.per_bar >= 1.0
            && song.unit >= 1.0;
        (state != 0 && fits).then_some(song)
    }

    /// The frames of the posted block, held to the longest block.
    pub fn frames(&self) -> u32 {
        self.get(FRAMES_AT).min(self.shape.max_block)
    }

    /// How many events the posted block has, held to [`MAX_EVENTS`].
    pub fn events(&self) -> usize {
        (self.get(COUNT_AT) as usize).min(MAX_EVENTS)
    }

    /// Event `i` of the posted block.
    pub fn event(&self, i: usize) -> Event {
        self.event_at(EVENTS_AT + i.min(MAX_EVENTS - 1) * EVENT_BYTES)
    }

    fn event_at(&self, at: usize) -> Event {
        let bits = self.get(at + 16) as u64 | (self.get(at + 20) as u64) << 32;
        Event {
            frame: self.get(at),
            kind: self.get(at + 4),
            a: self.get(at + 8),
            b: self.get(at + 12),
            value: f64::from_bits(bits),
        }
    }

    fn channel(&self, output: bool, channel: usize) -> Option<*mut f32> {
        let (count, first) = match output {
            false => (self.shape.ins, 0),
            true => (self.shape.outs, self.shape.ins),
        };
        if channel >= count as usize {
            return None;
        }
        let at = AUDIO_AT + (first as usize + channel) * self.shape.max_block as usize * 4;
        // SAFETY: the shape was checked against the map's size, so the
        // channel's `max_block` samples lie inside it, 4-aligned.
        Some(unsafe { self.map.as_mut_ptr().add(at) as *mut f32 })
    }

    fn copy_to(&self, output: bool, channel: usize, samples: &[f32]) {
        let Some(to) = self.channel(output, channel) else {
            return;
        };
        let n = samples.len().min(self.shape.max_block as usize);
        // SAFETY: `to` addresses `max_block` samples of the map (see
        // `channel`), and `samples` is memory of this process, so the two do
        // not overlap. The turn taking of the protocol means the other
        // process does not touch these samples meanwhile; if it breaks it,
        // what is read back is garbage numbers, which the engine cleans.
        unsafe { std::ptr::copy_nonoverlapping(samples.as_ptr(), to, n) };
    }

    fn copy_from(&self, output: bool, channel: usize, samples: &mut [f32]) {
        let Some(from) = self.channel(output, channel) else {
            samples.fill(0.0);
            return;
        };
        let n = samples.len().min(self.shape.max_block as usize);
        // SAFETY: as in `copy_to`.
        unsafe { std::ptr::copy_nonoverlapping(from, samples.as_mut_ptr(), n) };
        samples[n..].fill(0.0);
    }

    /// Give the plugin a channel of audio for the next block.
    pub fn write_in(&self, channel: usize, samples: &[f32]) {
        self.copy_to(false, channel, samples);
    }

    /// Read a channel of audio given to the plugin. A channel the region does
    /// not have is silent.
    pub fn read_in(&self, channel: usize, samples: &mut [f32]) {
        self.copy_from(false, channel, samples);
    }

    /// Write a channel of what the plugin gave.
    pub fn write_out(&self, channel: usize, samples: &[f32]) {
        self.copy_to(true, channel, samples);
    }

    /// Read a channel of what the plugin gave. A channel the region does not
    /// have is silent.
    pub fn read_out(&self, channel: usize, samples: &mut [f32]) {
        self.copy_from(true, channel, samples);
    }
}

/// How often this thread had to wait for its memory, how often something else
/// was run in its place, and how often the memory had to come from the disk,
/// since it began.
#[cfg(target_os = "linux")]
pub fn held_up() -> [i64; 3] {
    // SAFETY: a struct of plain numbers, for which zeros are fine, that the
    // kernel fills in.
    let used = unsafe {
        let mut used: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_THREAD, &mut used);
        used
    };
    [
        used.ru_minflt + used.ru_majflt,
        used.ru_nivcsw,
        used.ru_majflt,
    ]
}

#[cfg(not(target_os = "linux"))]
pub fn held_up() -> [i64; 3] {
    [0; 3]
}

/// The first word of a shared host wake door: "OJPD".
pub const DOOR_MAGIC: u32 = 0x4f4a_5044;
/// Maximum number of sharded audio worker lanes in a [`Door`].
pub const MAX_DOOR_LANES: usize = 8;
const DOOR_LANES_AT: usize = 8;
const DOOR_FIRST_LANE_AT: usize = 64;
const DOOR_LANE_STRIDE: usize = 64;
const DOOR_BYTES: usize = DOOR_FIRST_LANE_AT + MAX_DOOR_LANES * DOOR_LANE_STRIDE;

/// Shared-memory wake door for one plugin host process.
///
/// Instead of spawning one OS thread per plugin instance (causing severe
/// oversubscription at 16–32+ instances), a host process runs a bounded pool of
/// `lanes` worker threads, each pinned to `instance % lanes`. Each lane has its
/// own cache line with a sequence word and waiter counter using the same
/// lost-wakeup-free Dekker `SeqCst` futex protocol as [`Region`].
pub struct Door {
    map: MmapRaw,
    lanes: usize,
}

impl Door {
    /// Create a new wake door file for `lanes` worker shards (`1..=MAX_DOOR_LANES`).
    pub fn create(path: &Path, lanes: usize) -> std::io::Result<Door> {
        let lanes = lanes.clamp(1, MAX_DOOR_LANES);
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(path)?;
        file.set_len(DOOR_BYTES as u64)?;
        let map = MmapRaw::map_raw(&file)?;
        let door = Door { map, lanes };
        door.word(4).store(VERSION, Ordering::Relaxed);
        door.word(DOOR_LANES_AT)
            .store(lanes as u32, Ordering::Relaxed);
        door.word(0).store(DOOR_MAGIC, Ordering::Release);
        Ok(door)
    }

    /// Map an existing wake door file created by the engine.
    pub fn open(path: &Path) -> std::io::Result<Door> {
        let file = OpenOptions::new().read(true).write(true).open(path)?;
        let bad = |why: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, why.to_string());
        if (file.metadata()?.len() as usize) < DOOR_BYTES {
            return Err(bad("the wake door is too short"));
        }
        let map = MmapRaw::map_raw(&file)?;
        if map.len() < DOOR_BYTES {
            return Err(bad("the wake door is too short"));
        }
        let mut door = Door { map, lanes: 1 };
        if door.word(0).load(Ordering::Acquire) != DOOR_MAGIC
            || door.word(4).load(Ordering::Relaxed) != VERSION
        {
            return Err(bad("the wake door version does not match"));
        }
        let lanes = door.word(DOOR_LANES_AT).load(Ordering::Relaxed) as usize;
        if !(1..=MAX_DOOR_LANES).contains(&lanes) {
            return Err(bad("the wake door lane count is out of range"));
        }
        door.lanes = lanes;
        Ok(door)
    }

    /// Number of sharded worker lanes in this door.
    pub fn lanes(&self) -> usize {
        self.lanes
    }

    /// Lane index assigned to plugin instance `instance`.
    pub fn lane_for(&self, instance: u32) -> usize {
        (instance as usize) % self.lanes
    }

    fn word(&self, at: usize) -> &AtomicU32 {
        assert!(at.is_multiple_of(4) && at + 4 <= DOOR_BYTES);
        // SAFETY: `self.map` is page-aligned and at least `DOOR_BYTES` long.
        unsafe { &*(self.map.as_mut_ptr().add(at) as *const AtomicU32) }
    }

    fn lane_words(&self, lane: usize) -> (&AtomicU32, &AtomicU32) {
        let base = DOOR_FIRST_LANE_AT + (lane % self.lanes) * DOOR_LANE_STRIDE;
        (self.word(base), self.word(base + 4))
    }

    /// Notify the worker lane owning `instance` that work is ready, eliding
    /// `FUTEX_WAKE` when that worker is already awake/spinning.
    pub fn ring(&self, instance: u32) {
        self.ring_lane(self.lane_for(instance));
    }

    /// Notify worker `lane` directly.
    pub fn ring_lane(&self, lane: usize) {
        let (seq, waiters) = self.lane_words(lane);
        seq.fetch_add(1, Ordering::Release);
        std::sync::atomic::fence(Ordering::SeqCst);
        if waiters.load(Ordering::Relaxed) != 0 {
            wake(seq);
        }
    }

    /// Wake every lane (used on clean shutdown).
    pub fn ring_all(&self) {
        for lane in 0..self.lanes {
            let (seq, _) = self.lane_words(lane);
            seq.fetch_add(1, Ordering::Release);
            wake(seq);
        }
    }

    /// Current sequence number of `lane`.
    pub fn seq_lane(&self, lane: usize) -> u32 {
        self.lane_words(lane).0.load(Ordering::Acquire)
    }

    /// Wait until `lane`'s sequence number advances past `last`, or `patience`
    /// elapses. Uses a brief spin before parking via Dekker `SeqCst` futex wait.
    pub fn wait_lane(&self, lane: usize, last: u32, patience: Duration) -> Option<u32> {
        const SPIN: Duration = Duration::from_micros(20);
        let (word, waiters) = self.lane_words(lane);
        let began = Instant::now();
        let until = began + patience;
        loop {
            let now = word.load(Ordering::Acquire);
            if now != last {
                return Some(now);
            }
            let time = Instant::now();
            let left = until.checked_duration_since(time)?;
            if left.is_zero() {
                return None;
            }
            if time.saturating_duration_since(began) < SPIN {
                (0..16).for_each(|_| std::hint::spin_loop());
                continue;
            }
            waiters.fetch_add(1, Ordering::SeqCst);
            let recheck = word.load(Ordering::SeqCst);
            if recheck != last {
                waiters.fetch_sub(1, Ordering::Relaxed);
                return Some(recheck);
            }
            wait_on(word, recheck, left);
            waiters.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

/// Sleep until `word` may no longer hold `expected`, or `timeout` passes. It
/// may also return early for no reason; callers look again.
#[cfg(target_os = "linux")]
fn wait_on(word: &AtomicU32, expected: u32, timeout: Duration) {
    let timeout = timeout.min(Duration::from_secs(1));
    let ts = libc::timespec {
        tv_sec: timeout.as_secs() as libc::time_t,
        tv_nsec: timeout.subsec_nanos() as libc::c_long,
    };
    // SAFETY: FUTEX_WAIT (not the private variant, so it works across
    // processes that share the mapping) reads the aligned word at that
    // address, which lives as long as the region, and the timespec lives
    // through the call.
    unsafe {
        libc::syscall(
            libc::SYS_futex,
            word.as_ptr(),
            libc::FUTEX_WAIT,
            expected,
            &ts as *const libc::timespec,
            std::ptr::null::<u32>(),
            0u32,
        );
    }
}

#[cfg(target_os = "linux")]
fn wake(word: &AtomicU32) {
    // SAFETY: FUTEX_WAKE only uses the address to find waiters.
    unsafe {
        libc::syscall(libc::SYS_futex, word.as_ptr(), libc::FUTEX_WAKE, i32::MAX);
    }
}

#[cfg(not(target_os = "linux"))]
fn wait_on(_word: &AtomicU32, _expected: u32, timeout: Duration) {
    std::thread::sleep(timeout.min(Duration::from_micros(50)));
}

#[cfg(not(target_os = "linux"))]
fn wake(_word: &AtomicU32) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("oj-wire-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn a_block_goes_over_and_back() {
        let path = scratch("block");
        let shape = Shape {
            ins: 2,
            outs: 1,
            max_block: 64,
        };
        let engine = Region::create(&path, shape).unwrap();
        let host = Region::open(&path).unwrap();
        assert_eq!(host.shape(), shape);
        let ramp: Vec<f32> = (0..64).map(|i| i as f32).collect();
        engine.write_in(1, &ramp);
        let note = Event {
            frame: 10,
            kind: kind::NOTE_ON,
            a: 60,
            b: 0,
            value: 0.5,
        };
        assert_eq!(engine.set_block(64, &[note]), 1);
        engine.post(1);
        let worker = std::thread::spawn(move || {
            let seq = host.wait_request(0, Duration::from_secs(5)).unwrap();
            assert_eq!((host.frames(), host.events()), (64, 1));
            assert_eq!(host.event(0), note);
            let mut got = vec![0.0; 64];
            host.read_in(1, &mut got);
            let doubled: Vec<f32> = got.iter().map(|s| s * 2.0).collect();
            host.write_out(0, &doubled);
            host.finish(seq);
        });
        assert!(engine.wait_done(1, Instant::now() + Duration::from_secs(5)));
        worker.join().unwrap();
        let mut out = vec![0.0; 64];
        engine.read_out(0, &mut out);
        assert_eq!(out[63], 126.0);
        // A channel the region does not have reads as silence.
        engine.read_out(3, &mut out);
        assert!(out.iter().all(|s| *s == 0.0));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_late_block_is_given_up_at_its_deadline() {
        let path = scratch("late");
        let shape = Shape {
            ins: 0,
            outs: 2,
            max_block: 64,
        };
        let engine = Region::create(&path, shape).unwrap();
        engine.post(7);
        let began = Instant::now();
        assert!(!engine.wait_done(7, began + Duration::from_millis(20)));
        let took = began.elapsed();
        assert!(took >= Duration::from_millis(20), "{took:?}");
        assert!(took < Duration::from_millis(500), "{took:?}");
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_region_that_does_not_fit_its_shape_is_refused() {
        let path = scratch("short");
        std::fs::write(&path, vec![0u8; 100]).unwrap();
        assert!(Region::open(&path).is_err());
        std::fs::write(&path, vec![0u8; AUDIO_AT + 4]).unwrap();
        assert!(Region::open(&path).is_err(), "no magic word");
        std::fs::remove_file(&path).unwrap();
        let too_wide = Shape {
            ins: 65,
            outs: 2,
            max_block: 64,
        };
        assert!(Region::create(&path, too_wide).is_err());
        // Nothing is left behind by a refused shape.
        assert!(!path.exists());
    }

    #[test]
    fn rapid_and_delayed_blocks_never_lose_a_wakeup() {
        let path = scratch("stress");
        let shape = Shape {
            ins: 2,
            outs: 2,
            max_block: 128,
        };
        let engine = Region::create(&path, shape).unwrap();
        let host = Region::open(&path).unwrap();
        let total = 2_000u32;
        let worker = std::thread::spawn(move || {
            let mut last = 0;
            while last < total {
                let Some(seq) = host.wait_request(last, Duration::from_secs(5)) else {
                    panic!("lost request wakeup after block {last}");
                };
                // Periodically sleep past AT_FIRST (30 us) so the engine enters FUTEX_WAIT too.
                if seq.is_multiple_of(200) {
                    std::thread::sleep(Duration::from_millis(1));
                }
                host.finish(seq);
                last = seq;
            }
        });
        for seq in 1..=total {
            // Periodically pause past SPIN (20 us) so the worker enters FUTEX_WAIT too.
            if seq.is_multiple_of(250) {
                std::thread::sleep(Duration::from_millis(1));
            }
            engine.post(seq);
            assert!(
                engine.wait_done(seq, Instant::now() + Duration::from_secs(5)),
                "lost done wakeup on block {seq}"
            );
        }
        worker.join().unwrap();
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn door_rings_and_wakes_sharded_lanes_without_lost_wakeups() {
        let path = scratch("door");
        let engine = Door::create(&path, 4).unwrap();
        let host = std::sync::Arc::new(Door::open(&path).unwrap());
        assert_eq!(host.lanes(), 4);
        assert_eq!(engine.lane_for(7), 3);

        let mut threads = Vec::new();
        for lane in 0..4 {
            let host = std::sync::Arc::clone(&host);
            threads.push(std::thread::spawn(move || {
                let mut seen = 0u32;
                let mut wakes = 0u32;
                while wakes < 250 {
                    let Some(next) = host.wait_lane(lane, seen, Duration::from_secs(5)) else {
                        panic!("lost wakeup on lane {lane} after {wakes}");
                    };
                    wakes += next.wrapping_sub(seen);
                    seen = next;
                }
            }));
        }
        for i in 0..1_000u32 {
            if i.is_multiple_of(200) {
                std::thread::sleep(Duration::from_millis(1));
            }
            engine.ring(i);
        }
        for t in threads {
            t.join().unwrap();
        }
        std::fs::remove_file(&path).unwrap();
    }
}
