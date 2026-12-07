//! The conductor against a real transport: notes land on the frames the
//! transport's own map puts their beats on, across tempo changes, glides,
//! seeks, loops and stops, whatever the block size, and none is left on.

use oj_core::{Blob, Event};
use oj_timeline::song::{read, Song};
use oj_timeline::Conductor;
use oj_transport::tempo::Map;
use oj_transport::{Command, Follower, Settings, Sink, Transport};

const RATE: f64 = 48_000.0;

/// A note event as heard: its frame of the whole run, on or off, and key.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Heard {
    frame: u64,
    on: bool,
    key: u8,
}

/// Forwards the transport's spans to the conductor, as `oj` does.
struct Forward<'a> {
    conductor: &'a mut Conductor,
    beats: Vec<u64>,
    start: u64,
}

impl Sink for Forward<'_> {
    fn trigger(&mut self, out: usize, frame: usize, _: f32) {
        if out == 0 {
            self.beats.push(self.start + frame as u64);
        }
    }
    fn phase(&mut self, _: usize, _: f32) {}
    fn ran(&mut self, at: usize, map: &Map, from: i64, frames: usize, moved: bool) {
        self.conductor.ran("clock", at, map, from, frames, moved);
    }
}

struct Run {
    transport: Transport,
    conductor: Conductor,
    settings: Settings,
    start: u64,
    heard: Vec<Heard>,
    beats: Vec<u64>,
    /// The most events the track's output takes in a block.
    room: usize,
}

fn settings(bpm: f32) -> Settings {
    Settings {
        bpm,
        per_bar: 4,
        unit: 4,
        autoplay: true,
        ..Settings::default()
    }
}

impl Run {
    fn new(song: &str, settings: Settings) -> Run {
        let mut conductor = Conductor::new();
        conductor.prepare(&[("t".to_string(), Some("clock".to_string()))]);
        conductor.set_song(Song::from_patch(&read("song", song).unwrap()));
        Run {
            transport: Transport::new(RATE),
            conductor,
            settings,
            start: 0,
            heard: Vec::new(),
            beats: Vec::new(),
            room: 64,
        }
    }

    fn block(&mut self, frames: usize, events: &[(usize, Command)]) {
        let mut sink = Forward {
            conductor: &mut self.conductor,
            beats: Vec::new(),
            start: self.start,
        };
        self.transport
            .block(self.settings.clone(), events, frames, &mut sink);
        self.beats.append(&mut sink.beats);
        let playing = self.transport.motion() == oj_transport::Motion::Playing;
        self.conductor.ended("clock", frames, playing);
        let (start, room) = (self.start, self.room);
        let mut given = 0;
        let heard = &mut self.heard;
        self.conductor.emit("t", true, &mut |event: Event| {
            if given == room {
                return false;
            }
            given += 1;
            assert!((event.frame as usize) < frames);
            let status = event.data[0] >> 20 & 0xf;
            heard.push(Heard {
                frame: start + event.frame as u64,
                on: status == 0x9,
                key: (event.data[0] >> 8 & 0x7f) as u8,
            });
            true
        });
        self.start += frames as u64;
    }

    fn play(&mut self, frames: u64, block: usize) {
        let end = self.start + frames;
        while self.start < end {
            let n = block.min((end - self.start) as usize);
            self.block(n, &[]);
        }
    }

    fn ons(&self) -> Vec<(u64, u8)> {
        let ons = self.heard.iter().filter(|h| h.on);
        ons.map(|h| (h.frame, h.key)).collect()
    }

    fn offs(&self) -> Vec<(u64, u8)> {
        let offs = self.heard.iter().filter(|h| !h.on);
        offs.map(|h| (h.frame, h.key)).collect()
    }
}

fn sorted(mut list: Vec<(u64, u8)>) -> Vec<(u64, u8)> {
    list.sort();
    list
}

/// A song with one track `t` whose notes are given as `(tick, len, key)`.
fn song(notes: &[(u32, u32, u8)]) -> String {
    let mut text = String::from("node t track\nnode m midi len=16777216\nnode c clip track=\"t\" source=\"m\" len=16777216\n");
    for (i, (at, len, key)) in notes.iter().enumerate() {
        text.push_str(&format!(
            "node n{i} note of=\"m\" at={at} len={len} key={key}\n"
        ));
    }
    text
}

#[test]
fn notes_fall_on_the_frames_of_their_beats() {
    // 120 BPM at 48 kHz: a beat is 24,000 frames.
    let mut run = Run::new(
        &song(&[(0, 480, 60), (960, 960, 62), (3360, 240, 64)]),
        settings(120.0),
    );
    run.play(48_000 * 3, 64);
    assert_eq!(run.ons(), [(0, 60), (24_000, 62), (84_000, 64)]);
    assert_eq!(run.offs(), [(12_000, 60), (48_000, 62), (90_000, 64)]);
    // A note falls where the transport gives the trigger of its beat.
    assert_eq!(&run.beats[..2], &[0, 24_000]);
}

#[test]
fn the_block_size_changes_nothing() {
    let notes: Vec<(u32, u32, u8)> = (0..40)
        .map(|i| (i * 317, 200 + i * 13, 40 + (i % 30) as u8))
        .collect();
    let mut a = Run::new(&song(&notes), settings(133.33));
    a.play(48_000 * 8, 64);
    let mut b = Run::new(&song(&notes), settings(133.33));
    b.play(48_000 * 8, 37);
    assert_eq!(a.heard, b.heard);
    assert_eq!(a.ons().len(), 40);
}

#[test]
fn notes_follow_tempo_changes_and_glides_in_a_map() {
    let text = "tempo 0 120; tempo 4 90; tempo 8 90 -> 180; tempo 12 180";
    let mut s = settings(120.0);
    s.map = Some(Blob::from(text.as_bytes()));
    // Notes on beats 2, 6, 9.5 and 13, and one an odd tick into the glide.
    let notes = [
        (1920, 100, 60),
        (5760, 100, 61),
        (9120, 100, 62),
        (12480, 100, 63),
        (10007, 100, 64),
    ];
    let mut run = Run::new(&song(&notes), s);
    run.play(48_000 * 8, 64);
    let map = Map::parse(text, RATE).unwrap();
    let expected: Vec<(u64, u8)> = {
        let mut e: Vec<(u64, u8)> = notes
            .iter()
            .map(|(tick, _, key)| (map.frame_at(*tick as f64 / 960.0) as u64, *key))
            .collect();
        e.sort();
        e
    };
    assert_eq!(run.ons(), expected);
    // Beat 2 at 120 is 48,000; beat 6 is 4 beats at 120 and 2 at 90.
    assert_eq!(expected[0].0, 48_000);
    assert_eq!(expected[1].0, 96_000 + 64_000);
    // Every beat trigger in the run is where the map says.
    for (k, frame) in run.beats.iter().enumerate() {
        assert_eq!(*frame as i64, map.frame_at(k as f64));
    }
}

#[test]
fn a_seek_lets_go_of_what_is_on_and_plays_on_from_where_it_lands() {
    // A long note from beat 0 to 8, and short ones on beats 4 and 10.
    let mut run = Run::new(
        &song(&[(0, 7680, 50), (3840, 240, 60), (9600, 240, 70)]),
        settings(120.0),
    );
    run.play(24_000, 64);
    // Seek to beat 9.5 on frame 10 of a block.
    let at = run.start;
    run.block(64, &[(10, Command::Seek(9.5))]);
    run.play(48_000, 64);
    assert_eq!(run.ons(), [(0, 50), (at + 10 + 12_000, 70)]);
    // The long note is let go where the seek lands; nothing stays on.
    assert_eq!(run.offs()[0], (at + 10, 50));
    assert_eq!(run.offs().len(), 2);
    assert_eq!(run.conductor.sounding(), 0);
}

#[test]
fn a_stop_and_a_pause_leave_nothing_on() {
    let mut run = Run::new(&song(&[(0, 7680, 50), (0, 7680, 52)]), settings(120.0));
    run.play(24_000, 64);
    let at = run.start;
    run.block(64, &[(0, Command::Pause)]);
    assert_eq!(sorted(run.offs()), [(at, 50), (at, 52)]);
    assert_eq!(run.conductor.sounding(), 0);
    // Played again from where it paused, the notes begun before are not
    // started again; a stop then lets go of nothing more.
    run.block(64, &[(0, Command::Play)]);
    run.play(4_800, 64);
    run.block(64, &[(0, Command::Stop)]);
    assert_eq!(run.ons().len(), 2);
    assert_eq!(run.offs().len(), 2);
    assert_eq!(run.conductor.sounding(), 0);
}

#[test]
fn a_loop_plays_its_notes_each_time_round_and_cuts_one_across_its_end() {
    let mut s = settings(120.0);
    // Loop beats 0 to 2; a note on beat 0.5 and one from 1.5 to 3.
    s.looped = Some((0.0, 2.0));
    let mut run = Run::new(&song(&[(480, 240, 60), (1440, 1440, 62)]), s);
    run.play(48_000 * 3, 64);
    // Three times round in three seconds: two beats are a second.
    assert_eq!(
        run.ons(),
        [
            (12_000, 60),
            (36_000, 62),
            (60_000, 60),
            (84_000, 62),
            (108_000, 60),
            (132_000, 62)
        ]
    );
    // The long note is let go on the frame of the wrap.
    assert!(run.offs().contains(&(48_000, 62)), "{:?}", run.offs());
    assert!(run.offs().contains(&(96_000, 62)), "{:?}", run.offs());
    assert_eq!(run.ons().len(), run.offs().len() + run.conductor.sounding());
}

#[test]
fn a_clip_taken_away_while_its_note_is_on_lets_it_go_at_once() {
    let text = song(&[(0, 7680, 50), (960, 7680, 55)]);
    let mut run = Run::new(&text, settings(120.0));
    run.play(36_000, 64);
    assert_eq!(run.conductor.sounding(), 2);
    let at = run.start;
    // The clip goes: both notes are let go on the next block's first frame.
    let gone = format!("{text}del c\n");
    run.conductor
        .set_song(Song::from_patch(&read("song", &gone).unwrap()));
    run.play(64, 64);
    assert_eq!(sorted(run.offs()), [(at, 50), (at, 55)]);
    assert_eq!(run.conductor.sounding(), 0);
    // A mute does the same, and the end of a note moved is kept.
    let mut run = Run::new(&text, settings(120.0));
    run.play(36_000, 64);
    let shorter = format!("{text}set n0.len 1920\nset t.mute 0\n");
    run.conductor
        .set_song(Song::from_patch(&read("song", &shorter).unwrap()));
    run.play(48_000, 64);
    assert!(run.offs().contains(&(48_000, 50)), "{:?}", run.offs());
    let muted = format!("{text}set t.mute 1\n");
    let at = run.start;
    run.conductor
        .set_song(Song::from_patch(&read("song", &muted).unwrap()));
    run.play(64, 64);
    assert!(run.offs().contains(&(at, 55)), "{:?}", run.offs());
    assert_eq!(run.conductor.sounding(), 0);
}

#[test]
fn a_full_output_gives_the_rest_in_the_next_block_without_losing_an_off() {
    // Forty chord notes on one frame, an output that takes ten a block.
    let notes: Vec<(u32, u32, u8)> = (0..40).map(|i| (960, 480, 30 + i as u8)).collect();
    let mut run = Run::new(&song(&notes), settings(120.0));
    run.room = 10;
    run.play(48_000 * 2, 64);
    assert_eq!(run.ons().len(), 40);
    assert_eq!(run.offs().len(), 40);
    // The first ten on their frame, the rest on the first frames of the
    // blocks after it.
    assert_eq!(run.ons()[0].0, 24_000);
    assert_eq!(run.ons()[9].0, 24_000);
    assert!(run.ons()[10].0 > 24_000 && run.ons()[39].0 < 24_000 + 64 * 5);
    assert_eq!(run.conductor.sounding(), 0);
}

#[test]
fn a_note_that_ends_where_another_of_its_key_begins_is_let_go_first() {
    let mut run = Run::new(&song(&[(0, 960, 60), (960, 960, 60)]), settings(120.0));
    run.play(48_000 * 2, 64);
    let at: Vec<&Heard> = run.heard.iter().filter(|h| h.frame == 24_000).collect();
    assert_eq!(at.len(), 2);
    assert!(!at[0].on && at[1].on, "{at:?}");
}

#[test]
fn a_note_of_a_key_another_still_holds_is_let_go_with_the_last() {
    // Key 60 from beat 0 to 2 and again from beat 1 to 3: one voice, held
    // to the end of the second.
    let mut run = Run::new(&song(&[(0, 1920, 60), (960, 1920, 60)]), settings(120.0));
    run.play(48_000 * 2, 64);
    assert_eq!(run.ons(), [(0, 60), (24_000, 60)]);
    assert_eq!(run.offs(), [(72_000, 60)]);
    assert_eq!(run.conductor.sounding(), 0);
    // Within one block too.
    let mut run = Run::new(&song(&[(0, 20, 61), (10, 20, 61)]), settings(120.0));
    run.play(48_000, 4096);
    assert_eq!(run.ons(), [(0, 61), (250, 61)]);
    assert_eq!(run.offs(), [(750, 61)]);
}

#[test]
fn a_new_tempo_map_keeps_the_notes_that_are_on() {
    // 64 frames at 120 BPM, then a constant 90: the playhead's beat reads
    // a hair differently on the new map's whole frames, which is no jump.
    let mut run = Run::new(&song(&[(0, 7680, 50)]), settings(120.0));
    run.play(64, 64);
    let text = "tempo 0 90";
    run.settings.map = Some(Blob::from(text.as_bytes()));
    run.play(48_000 * 6, 64);
    let map = Map::parse(text, RATE).unwrap();
    let here = map.frame_at(64.0 / 24_000.0);
    assert_eq!(here, 85);
    assert_eq!(run.ons(), [(0, 50)]);
    assert_eq!(run.offs(), [((64 + map.frame_at(8.0) - here) as u64, 50)]);
}

#[test]
fn a_note_due_when_the_tempo_changes_is_played_on_the_first_frame_after() {
    // At 999 BPM beat 1 falls on frame 2883, where the first stretch ends:
    // its note is still to come. At 10 BPM it falls behind the playhead,
    // and is played at once, where the transport gives its beat.
    let mut run = Run::new(&song(&[(960, 240, 62)]), settings(999.0));
    run.play(2_883, 31);
    assert!(run.ons().is_empty());
    run.settings.bpm = 10.0;
    run.play(64, 64);
    assert_eq!(run.ons(), [(2_883, 62)]);
    assert_eq!(run.beats[1], 2_883);
}

#[test]
fn notes_that_come_into_the_song_behind_the_playhead_are_not_played_late() {
    // A muted track plays past two notes, one of them ended, one still due.
    let text = song(&[(0, 480, 50), (960, 480, 55), (3840, 480, 60)]);
    let muted = format!("{text}set t.mute 1\n");
    let mut run = Run::new(&muted, settings(120.0));
    run.play(60_000, 64);
    assert!(run.ons().is_empty());
    // Unmuted at beat 2.5: what is behind stays unplayed, what is ahead plays.
    run.conductor
        .set_song(Song::from_patch(&read("song", &text).unwrap()));
    run.play(48_000, 64);
    assert_eq!(run.ons(), [(96_000, 60)]);
    // A note written in behind the playhead is not played either.
    let more = format!("{text}node late note of=\"m\" at=1920 len=240 key=70\n");
    run.conductor
        .set_song(Song::from_patch(&read("song", &more).unwrap()));
    run.play(6_400, 64);
    assert_eq!(run.ons(), [(96_000, 60)]);
}
