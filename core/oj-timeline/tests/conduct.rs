//! The conductor against a real transport: notes land on the frames the
//! transport's own map puts their beats on, across tempo changes, glides,
//! seeks, loops and stops, whatever the block size, and none is left on.

use oj_core::{Blob, Event};
use oj_timeline::conduct::Sound;
use oj_timeline::cue::Cue;
use oj_timeline::song::{read, Song};
use oj_timeline::{Conductor, Mark};
use oj_transport::tempo::Map;
use oj_transport::{Command, Follower, Settings, Sink, Transport};

const RATE: f64 = 48_000.0;

/// A note event as heard: its frame of the whole run, on or off, and key.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Heard {
    frame: u64,
    on: bool,
    key: u8,
    channel: u8,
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
    fn ran(&mut self, at: usize, map: &Map, from: i64, frames: usize, moved: bool, between: f64) {
        self.conductor
            .ran("clock", at, map, from, frames, moved, between);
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
    /// Notes played into the track's input: frame of the run, key, on.
    input: Vec<(u64, u8, bool)>,
    /// Other events played into it, on frames of the run.
    raw: Vec<(u64, Event)>,
    /// Whether the track is armed.
    armed: bool,
    /// Whether the track is armed as it runs, when that is other than its
    /// transport was told: an arm wired from something its transport makes.
    play_armed: Option<bool>,
    /// What the track's `audio` gave, left and right, frame by frame.
    sound: Vec<(f32, f32)>,
    /// Where passes began (true) and ended, by frame of the run.
    edges: Vec<(u64, bool)>,
    /// For each block, its first frame of the run and what the song's
    /// first lane gave then: asked before the transport ran in the block,
    /// as a node that runs before it does, and after, with the track's
    /// gain and pan.
    lanes: Vec<Lanes>,
}

/// What the lanes gave in one block.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Lanes {
    frame: u64,
    before: Option<f32>,
    after: Option<f32>,
    gain: f32,
    pan: f32,
    muted: bool,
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
        conductor.transports(&["clock".to_string()]);
        conductor.set_song(Song::from_patch(&read("song", song).unwrap()));
        Run {
            transport: Transport::new(RATE),
            conductor,
            settings,
            start: 0,
            heard: Vec::new(),
            beats: Vec::new(),
            room: 64,
            input: Vec::new(),
            raw: Vec::new(),
            armed: false,
            play_armed: None,
            sound: Vec::new(),
            edges: Vec::new(),
            lanes: Vec::new(),
        }
    }

    fn block(&mut self, frames: usize, events: &[(usize, Command)]) {
        self.conductor.comes(Some(&self.transport), frames);
        // As `oj` does: a block begins, and the track's arm is said before
        // its transport runs.
        self.conductor.begin_block(frames);
        let before = self.conductor.lane_value(0);
        self.conductor.arm("t", self.armed);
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
        // As `oj` does: where the transport stood, for the lanes.
        let (now, next) = (self.transport.head().position, self.transport.position());
        self.conductor.stood("clock", now, next);
        let mix = self.conductor.mix("t");
        self.lanes.push(Lanes {
            frame: self.start,
            before,
            after: self.conductor.lane_value(0),
            gain: mix.gain,
            pan: mix.pan,
            muted: mix.muted,
        });
        let (start, room) = (self.start, self.room);
        let mut given = 0;
        let heard = &mut self.heard;
        let mut input: Vec<(u64, Event)> = self
            .input
            .iter()
            .filter(|(f, _, _)| *f >= start && *f < start + frames as u64)
            .map(|&(f, key, on)| (f, live(f - start, key, on)))
            .collect();
        let raw = self.raw.iter();
        let raw = raw.filter(|(f, _)| *f >= start && *f < start + frames as u64);
        input.extend(raw.map(|&(f, mut e)| {
            e.frame = (f - start) as u32;
            (f, e)
        }));
        input.sort_by_key(|(f, _)| *f);
        let input: Vec<Event> = input.into_iter().map(|(_, e)| e).collect();
        let armed = self.play_armed.unwrap_or(self.armed);
        self.conductor
            .play("t", true, &input, armed, &mut |event: Event| {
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
                    channel: (event.data[0] >> 16 & 0xf) as u8,
                });
                true
            });
        let edges = self.conductor.edges("t").iter();
        (self.edges).extend(edges.map(|&(f, begins, _)| (start + f as u64, begins)));
        let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
        self.conductor
            .sound("t", RATE as f32, &mut left, &mut right);
        self.sound.extend(left.into_iter().zip(right));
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

/// A note event as a `keys.in` gives it, on a frame of the block.
fn live(frame: u64, key: u8, on: bool) -> Event {
    let status: u32 = if on { 0x9 } else { 0x8 };
    let velocity: u32 = if on { 0xffff } else { 0 };
    Event {
        frame: frame as u32,
        data: [
            0x4000_0000 | status << 20 | (key as u32) << 8,
            velocity << 16,
            0,
        ],
    }
}

/// A note event on a channel, counted from 0.
fn on_channel(key: u8, on: bool, channel: u8) -> Event {
    let mut event = live(0, key, on);
    event.data[0] |= (channel as u32) << 16;
    event
}

fn marks(run: &mut Run) -> Vec<Mark> {
    let mut out = Vec::new();
    assert_eq!(run.conductor.drain(&mut out), 0);
    out.into_iter()
        .map(|(t, m)| {
            assert_eq!(t, "t");
            m
        })
        .collect()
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
fn a_loop_closed_after_its_end_goes_on_in_time_with_what_it_owes() {
    // A beat on beats 0 and 1, and behind the loop's end a note that is held.
    let beat = song(&[(0, 480, 36), (960, 240, 38), (3840, 3840, 50)]);
    let heard = |late: bool, by: u64| {
        let mut run = Run::new(&beat, settings(120.0));
        run.play(96_000 + by, 64);
        run.settings.looped = Some((0.0, 4.0));
        let at = run.start;
        run.block(64, &[(0, Command::Round(0.0, 4.0, late))]);
        run.play(96_000, 64);
        (at, run)
    };
    // 100 ms late: the first beat sounds at once, and all the rest where a
    // loop that was closed in time has it.
    let (at, run) = heard(true, 4_800);
    assert_eq!(at, 100_800);
    let after = |run: &Run| {
        run.ons()
            .into_iter()
            .filter(|(f, _)| *f >= 96_064)
            .collect::<Vec<_>>()
    };
    assert_eq!(after(&run), [(at, 36), (120_000, 38), (192_000, 36)]);
    // The held note is let go where it jumped, and the late one ends in time.
    assert!(run.offs().contains(&(at, 50)) && run.offs().contains(&(108_000, 36)));
    // A hand that plays the round itself is owed nothing.
    let (_, run) = heard(false, 4_800);
    assert_eq!(after(&run), [(120_000, 38), (192_000, 36)]);
    // Two rounds and a bit late it is as far into the round.
    let (_, run) = heard(false, 2 * 96_000 + 4_800);
    assert_eq!(run.ons().last(), Some(&(384_000, 36)));
    // Before the end nothing happens: it comes round by itself.
    let mut run = Run::new(&beat, settings(120.0));
    run.settings.looped = Some((0.0, 4.0));
    run.play(12_032, 64);
    run.block(64, &[(0, Command::Round(0.0, 4.0, true))]);
    run.play(96_000, 64);
    assert_eq!(run.ons(), [(0, 36), (24_000, 38), (96_000, 36)]);
    assert_eq!(run.offs()[0], (12_000, 36));
}

#[test]
fn another_part_of_the_song_begins_on_the_line_and_owes_nothing() {
    // The part that comes next by itself, and at beat 8 the one to go to.
    let parts = song(&[
        (2880, 1920, 36),
        (3840, 960, 50),
        (7680, 480, 40),
        (8640, 240, 42),
    ]);
    let mut run = Run::new(&parts, settings(120.0));
    run.play(48_000, 64);
    run.block(64, &[(0, Command::SeekAt(8.0, 4.0))]);
    run.play(96_000, 64);
    assert_eq!(run.ons(), [(72_000, 36), (96_000, 40), (120_000, 42)]);
    // What reaches over the line is let go on it.
    assert_eq!(run.offs()[0], (96_000, 36));

    // Asked 100 ms after the line, the first note sounds at once, and the
    // rest where a jump in time has it.
    let mut run = Run::new(&parts, settings(120.0));
    run.play(100_800, 64);
    let at = run.start;
    run.block(64, &[(0, Command::SeekAt(8.0, 4.0))]);
    run.play(48_000, 64);
    assert_eq!(run.ons()[2..], [(at, 40), (120_000, 42)]);
}

/// The song `text` with its track muted or not, to come on `beat`.
fn cued(text: &str, beat: f64, mute: u8) -> Option<(f64, Song)> {
    edited(text, beat, &format!("set t.mute {mute}"))
}

/// The song `text` with `ops` done, to come on `beat`.
fn edited(text: &str, beat: f64, ops: &str) -> Option<(f64, Song)> {
    let cue = Cue::default().after(&format!("{beat} {ops}")).unwrap();
    let patch = read("song", text).unwrap();
    let playing = Song::from_patch(&patch);
    let song = cue.next().unwrap().song(&patch, &playing).unwrap();
    Some((beat, song))
}

/// The first frame of the first block from `from` on in which the track is
/// muted, or is not.
fn turned(run: &Run, muted: bool, from: u64) -> u64 {
    let mut blocks = run.lanes.iter().filter(|b| b.frame >= from);
    blocks.find(|b| b.muted == muted).unwrap().frame
}

#[test]
fn a_track_comes_in_and_goes_out_on_the_frame_of_its_beat() {
    // A note on every half beat, and one just before the line.
    let mut notes: Vec<(u32, u32, u8)> = (0..32).map(|i| (i * 480, 240, 36)).collect();
    notes.push((3839, 40, 50));
    let on = song(&notes);
    let off = format!("{on}set t.mute 1\n");
    for block in [64, 128, 1000] {
        let mut run = Run::new(&off, settings(120.0));
        run.play(48_000, block);
        run.conductor.cue(cued(&off, 4.0, 0));
        run.play(48_000 + 12_000, block);
        assert!(run.conductor.came());
        assert_eq!(
            run.ons().iter().rfind(|(_, key)| *key == 36),
            Some(&(96_000, 36))
        );
        assert_eq!(run.ons().iter().filter(|(_, key)| *key == 36).count(), 1);
        // Its output is open by then, and no more than a moment before.
        let open = turned(&run, false, 0);
        let early = 96_000 - open;
        assert!(
            (480..=576 + 2 * block as u64).contains(&early),
            "{early} frames early"
        );

        run.conductor.cue(cued(&on, 8.0, 1));
        run.play(96_000 + 24_000, block);
        assert_eq!(run.ons().last(), Some(&(180_000, 36)));
        let shut = turned(&run, true, 108_000);
        assert!(
            (192_000 - block as u64..=192_000).contains(&shut),
            "shut at {shut}"
        );
        assert_eq!(run.ons().len(), run.offs().len());
    }
}

#[test]
fn a_track_comes_in_where_a_loop_ends_or_another_part_begins_before_its_beat() {
    let off = song(&[(0, 240, 36), (960, 240, 37), (7680, 240, 40)]) + "set t.mute 1\n";
    // Round four beats, and waiting for the eighth.
    let round = Settings {
        looped: Some((0.0, 4.0)),
        ..settings(120.0)
    };
    let mut run = Run::new(&off, round);
    run.play(50_000, 64);
    run.conductor.cue(cued(&off, 8.0, 0));
    run.play(80_000, 64);
    assert_eq!(run.ons(), [(96_000, 36), (120_000, 37)]);

    let mut run = Run::new(&off, settings(120.0));
    run.play(48_000, 64);
    run.conductor.cue(cued(&off, 4.0, 0));
    run.block(64, &[(0, Command::SeekAt(8.0, 4.0))]);
    run.play(60_000, 64);
    assert_eq!(run.ons(), [(96_000, 40)]);
}

#[test]
fn a_track_that_waits_comes_at_once_when_the_song_stops_or_goes_back() {
    let off = song(&[(0, 240, 36), (960, 240, 37)]) + "set t.mute 1\n";
    for command in [Command::Stop, Command::Pause, Command::Seek(0.0)] {
        let mut run = Run::new(&off, settings(120.0));
        run.play(48_000, 64);
        run.conductor.cue(cued(&off, 8.0, 0));
        run.play(640, 64);
        assert!(!run.conductor.came());
        run.block(64, &[(0, command)]);
        run.play(128, 64);
        assert!(run.conductor.came());
    }
    // And not at all once it was called off.
    let mut run = Run::new(&off, settings(120.0));
    run.conductor.cue(cued(&off, 1.0, 0));
    run.conductor.cue(None);
    run.play(96_000, 64);
    assert_eq!(run.ons(), []);
}

#[test]
fn what_waits_goes_by_where_the_transport_is_about_to_go() {
    let off = song(&[(0, 240, 36)]) + "set t.mute 1\n";
    // Whether it comes with the block after `command`, asked for on beat 2
    // while it waits for beat 8.
    let comes = |command: Option<Command>, looped| {
        let settings = Settings {
            looped,
            ..settings(120.0)
        };
        let mut run = Run::new(&off, settings);
        run.play(48_000, 64);
        run.conductor.cue(cued(&off, 8.0, 0));
        run.play(64, 64);
        if let Some(command) = command {
            run.transport.ask(command).unwrap();
        }
        run.conductor.comes(Some(&run.transport), 64)
    };
    assert!(!comes(None, None));
    assert!(!comes(Some(Command::Seek(6.0)), None));
    assert!(!comes(Some(Command::SeekAt(20.0, 4.0)), None));
    assert!(!comes(Some(Command::Seek(6.0)), Some((0.0, 4.0))));
    assert!(comes(Some(Command::Seek(1.0)), None));
    assert!(comes(Some(Command::Seek(8.0)), None));
    assert!(comes(Some(Command::SeekBar(4, 1)), None));
    assert!(comes(Some(Command::Pause), None));
}

#[test]
fn a_part_written_anew_comes_on_its_beat_and_lets_go_of_what_it_replaces() {
    // A riff that goes round, and a long note over the line.
    let old = song(&[(0, 240, 36), (960, 240, 37), (2880, 4000, 50)]);
    let new = song(&[(0, 240, 60), (3840, 240, 61), (4800, 240, 62)]);
    let notes = |text: &str| -> String {
        let of = |line: &&str| line.contains("note") || line.contains("clip");
        text.lines().filter(of).collect::<Vec<_>>().join("\n")
    };
    assert_ne!(notes(&old), notes(&new));
    let ops = oj_core::diff(&read("song", &old).unwrap(), &read("song", &new).unwrap());
    let ops: Vec<String> = ops.iter().map(|op| op.to_string()).collect();
    for block in [64, 1000] {
        let mut run = Run::new(&old, settings(120.0));
        run.play(48_000, block);
        run.conductor.cue(edited(&old, 4.0, &ops.join("; ")));
        run.play(96_000, block);
        assert!(run.conductor.came());
        assert_eq!(
            run.ons(),
            [
                (0, 36),
                (24_000, 37),
                (72_000, 50),
                (96_000, 61),
                (120_000, 62)
            ]
        );
        // The long one ends with the part it is in, at most a block early.
        let end = run.offs().iter().find(|(_, key)| *key == 50).unwrap().0;
        assert!((96_000 - block as u64..=96_000).contains(&end), "{end}");
    }
}

#[test]
fn what_waits_is_read_as_it_is_said() {
    let cue = Cue::default().after("16 set beat.mute 1; set low.end.solo 1");
    let cue = cue
        .unwrap()
        .after(" 8 node pad track name=\"a; b\" ")
        .unwrap();
    let lines = [
        "cue off",
        "cue 8 node pad track name=\"a; b\"",
        "cue 16 set beat.mute 1; set low.end.solo 1",
    ];
    assert_eq!(cue.lines(), lines);
    // One edit a beat, and none where nothing is asked for.
    let other = cue.after("8 set low.solo 1").unwrap();
    assert_eq!(other.lines()[1], "cue 8 set low.solo 1");
    assert_eq!(cue.after("8").unwrap().lines(), [lines[0], lines[2]]);
    assert!(cue.after("off").unwrap().is_empty());
    for wrong in ["x set a.mute 1", "-1 set a.mute 1", "nan", "8 sing"] {
        assert!(cue.after(wrong).is_err(), "{wrong}");
    }
}

#[test]
fn an_edit_that_no_longer_fits_is_left_out_and_the_others_wait_on() {
    let patch = read("song", "node beat track\n").unwrap();
    let cue = Cue::default().after("4 node pad track").unwrap();
    let cue = cue.after("8 set gone.mute 1").unwrap();
    let cue = cue.after("12 set pad.mute 1").unwrap();
    let (fits, problems) = cue.fitting(&patch);
    assert_eq!(
        fits.lines()[1..],
        ["cue 4 node pad track", "cue 12 set pad.mute 1"]
    );
    assert_eq!(problems.len(), 1);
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
fn what_is_played_into_a_track_goes_on_to_its_instrument() {
    let mut run = Run::new(&song(&[(960, 480, 60)]), settings(120.0));
    run.input = vec![(100, 40, true), (24_010, 40, false)];
    run.play(48_000, 64);
    assert_eq!(run.ons(), [(100, 40), (24_000, 60)]);
    assert!(run.offs().contains(&(24_010, 40)));
    // Not armed, nothing is recorded, even while the timeline records.
    run.conductor.record(true, None);
    run.input = vec![(48_100, 41, true), (48_200, 41, false)];
    run.play(4_800, 64);
    assert!(marks(&mut run).is_empty());
    assert_eq!(run.ons().last(), Some(&(48_100, 41)));
}

#[test]
fn a_note_auditioned_on_a_track_sounds_on_its_instrument_and_is_never_recorded() {
    let mut run = Run::new(&song(&[]), settings(120.0));
    // Armed and recording: what is played in would be taken; an audition is not.
    run.armed = true;
    run.conductor.record(true, None);
    run.play(640, 64);
    run.conductor.audition("t", live(17, 60, true)).unwrap();
    run.play(640, 64);
    run.conductor.audition("t", live(5, 60, false)).unwrap();
    run.play(640, 64);
    // Each on the first frame of the block after it came.
    assert_eq!(run.ons(), [(640, 60)]);
    assert_eq!(run.offs(), [(1280, 60)]);
    let got = marks(&mut run);
    assert!(
        !got.iter()
            .any(|m| matches!(m, Mark::On { .. } | Mark::Off { .. })),
        "an audition is not a take: {got:?}"
    );
    // A node that plays no track is told so.
    let refused = run.conductor.audition("nope", live(0, 60, true));
    assert!(refused.unwrap_err().contains("plays no track"));
}

#[test]
fn an_armed_track_records_each_note_on_the_beat_of_its_frame() {
    // A map with a glide, so that beats are not frames over a constant.
    let text = "tempo 0 120; tempo 2 120 -> 60; tempo 4 60";
    let mut s = settings(120.0);
    s.map = Some(Blob::from(text.as_bytes()));
    let mut run = Run::new(&song(&[]), s);
    let map = Map::parse(text, RATE).unwrap();
    run.armed = true;
    run.conductor.record(true, None);
    run.input = vec![
        (5, 60, true),
        (30_001, 60, false),
        (60_037, 64, true),
        (99_999, 64, false),
    ];
    run.play(120_000, 37);
    assert!(run.conductor.capturing("t"));
    let got = marks(&mut run);
    let beat = |f: u64| map.beat_at(f as f64);
    assert_eq!(
        got,
        [
            Mark::Begin { beat: 0.0, pass: 1 },
            Mark::On {
                beat: beat(5),
                key: 60,
                velocity: 1.0
            },
            Mark::Off {
                beat: beat(30_001),
                key: 60
            },
            Mark::On {
                beat: beat(60_037),
                key: 64,
                velocity: 1.0
            },
            Mark::Off {
                beat: beat(99_999),
                key: 64
            },
        ]
    );
    // Recording stops: the pass ends where the playhead got to.
    run.conductor.record(false, None);
    assert_eq!(
        marks(&mut run),
        [Mark::End {
            beat: beat(120_000)
        }]
    );
    assert!(!run.conductor.capturing("t"));
}

#[test]
fn a_punch_records_only_inside_it_and_the_track_plays_outside_it() {
    // Song notes on beats 0, 2 and 5; the punch is beats 1.5 to 4.
    let mut run = Run::new(
        &song(&[(0, 240, 50), (1920, 240, 52), (4800, 240, 55)]),
        settings(120.0),
    );
    run.armed = true;
    run.conductor.record(true, Some((1.5, 4.0)));
    // Played on beats 1, 2, 3 and 4.5; the third held past the punch's end.
    run.input = vec![
        (24_000, 60, true),
        (25_000, 60, false),
        (48_000, 62, true),
        (72_000, 64, true),
        (90_000, 62, false),
        (108_000, 65, true),
        (110_000, 65, false),
    ];
    run.play(48_000 * 3, 64);
    let got = marks(&mut run);
    assert_eq!(
        got,
        [
            Mark::Begin { beat: 1.5, pass: 1 },
            Mark::On {
                beat: 2.0,
                key: 62,
                velocity: 1.0
            },
            Mark::On {
                beat: 3.0,
                key: 64,
                velocity: 1.0
            },
            Mark::Off {
                beat: 3.75,
                key: 62
            },
            Mark::End { beat: 4.0 },
        ]
    );
    // The track's own note inside the punch is not played; outside it is,
    // and what is played in is heard throughout.
    let ons: Vec<u8> = run.ons().iter().map(|(_, k)| *k).collect();
    assert!(
        ons.contains(&50) && ons.contains(&55) && !ons.contains(&52),
        "{ons:?}"
    );
    assert!(ons.contains(&60) && ons.contains(&65));
}

#[test]
fn a_change_of_tempo_while_recording_keeps_one_pass() {
    // At 120 BPM, then a tempo map of a constant 90 from the second block
    // on: the playhead's beat reads differently on the new map's frames,
    // which puts it nowhere and ends no pass.
    let mut run = Run::new(&song(&[]), settings(120.0));
    run.armed = true;
    run.conductor.record(true, None);
    run.input = vec![(32, 60, true)];
    run.play(64, 64);
    run.settings.map = Some(Blob::from("tempo 0 90".as_bytes()));
    run.input = vec![(64 + 12_000, 60, false)];
    run.play(24_000, 64);
    let got = marks(&mut run);
    assert!(
        matches!(got[0], Mark::Begin { beat, .. } if beat == 0.0),
        "{got:?}"
    );
    assert!(matches!(got[1], Mark::On { key: 60, .. }), "{got:?}");
    assert!(matches!(got[2], Mark::Off { key: 60, .. }), "{got:?}");
    assert_eq!(got.len(), 3, "{got:?}");
}

#[test]
fn a_loop_records_a_pass_each_time_round() {
    let mut s = settings(120.0);
    s.looped = Some((0.0, 2.0));
    let mut run = Run::new(&song(&[]), s);
    run.armed = true;
    run.conductor.record(true, None);
    run.input = vec![
        (12_000, 60, true),
        (13_000, 60, false),
        (60_000, 62, true),
        (61_000, 62, false),
    ];
    run.play(72_000, 64);
    let got = marks(&mut run);
    assert_eq!(
        got,
        [
            Mark::Begin { beat: 0.0, pass: 1 },
            Mark::On {
                beat: 0.5,
                key: 60,
                velocity: 1.0
            },
            Mark::Off {
                beat: 13_000.0 / 24_000.0,
                key: 60
            },
            Mark::End { beat: 2.0 },
            Mark::Begin { beat: 0.0, pass: 2 },
            Mark::On {
                beat: 0.5,
                key: 62,
                velocity: 1.0
            },
            Mark::Off {
                beat: 13_000.0 / 24_000.0,
                key: 62
            },
        ]
    );
}

#[test]
fn a_stop_ends_the_pass_where_it_stopped_and_the_recording() {
    let mut s = settings(120.0);
    s.autoplay = false;
    let mut run = Run::new(&song(&[]), s);
    run.armed = true;
    // Asked to record while stopped, it waits for play, and a count-in.
    run.conductor.record(true, None);
    run.play(4_800, 64);
    assert!(marks(&mut run).is_empty());
    assert!(run.conductor.recording().0);
    let at = run.start;
    run.block(64, &[(0, Command::Play)]);
    run.play(24_000 - 64, 64);
    run.block(64, &[(32, Command::Stop)]);
    let got = marks(&mut run);
    let to = (24_000.0 + 32.0) / 24_000.0;
    assert_eq!(
        got,
        [Mark::Begin { beat: 0.0, pass: 1 }, Mark::End { beat: to }]
    );
    assert!(run.conductor.stopped_recording());
    assert!(!run.conductor.recording().0);
    let _ = at;
    // Played again, it does not record.
    run.block(64, &[(0, Command::Play)]);
    run.play(4_800, 64);
    assert!(marks(&mut run).is_empty());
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

/// A song of one audio clip of a sound whose frame `n` is `n` on the left
/// and `-n` on the right, at `rate`.
fn sound_run(clip: &str, rate: f32, settings: Settings) -> Run {
    let hash = "cd".repeat(32);
    let text = format!(
        "node t track\nnode a audio sound=blob:{hash}:x.wav\nnode c clip track=\"t\" source=\"a\" {clip}"
    );
    let mut run = Run::new(&text, settings);
    assert_eq!(run.conductor.sounds_wanted(), [[0xcd; 32]]);
    let samples: Vec<f32> = (0..96_000).flat_map(|n| [n as f32, -(n as f32)]).collect();
    let sound = Sound {
        samples: samples.into(),
        channels: 2,
        rate,
        attacks: Vec::new(),
    };
    run.conductor.give_sound([0xcd; 32], sound);
    assert!(run.conductor.sounds_wanted().is_empty());
    run
}

/// What is left of a step of `step` in a track's sound `frames` later: it
/// dies away to a third in a millisecond and a half.
fn left_of(step: f32, frames: u32) -> f32 {
    step * libm::expf(-(frames as f32) / (0.0015 * RATE as f32))
}

/// So many frames after a cut nothing is left of it.
const SETTLED: usize = 2_000;

#[test]
fn an_audio_clip_is_heard_on_the_frames_of_its_beats() {
    // At 120 BPM a beat is 24,000 frames: the clip from beat 1 to 2 plays
    // the sound from its frame 480 on.
    let mut run = sound_run("at=960 len=960 start=480", 48_000.0, settings(120.0));
    run.play(72_000, 64);
    assert_eq!(run.sound[23_999], (0.0, 0.0));
    // It begins from the silence before it, and is itself soon after.
    assert_eq!(run.sound[24_000], (0.0, 0.0));
    let (left, right) = run.sound[24_100];
    assert!(
        (left - (580.0 - left_of(480.0, 100))).abs() < 0.01,
        "{left}"
    );
    assert_eq!(right, -left);
    assert_eq!(run.sound[47_999], (24_479.0, -24_479.0));
    // After its end it dies away from where it was.
    assert_eq!(run.sound[48_000], (24_480.0, -24_480.0));
    assert!((run.sound[48_100].0 - left_of(24_480.0, 100)).abs() < 0.1);
    assert_eq!(run.sound[48_000 + SETTLED], (0.0, 0.0));
}

#[test]
fn a_sound_at_another_rate_plays_at_its_own_speed_and_a_seek_lands_in_it() {
    // A sound at 24 kHz: half a frame of it to each frame of the patch.
    let mut run = sound_run("at=0 len=3840", 24_000.0, settings(120.0));
    run.play(100, 50);
    assert_eq!(run.sound[2], (1.0, -1.0));
    assert_eq!(run.sound[3], (1.5, -1.5));
    // Put at beat 2, it plays the sound from 48,000 frames of the patch on.
    run.block(10, &[(0, Command::Seek(2.0))]);
    assert_eq!(run.sound[100], (50.0, -50.0));
    run.play(SETTLED as u64, 50);
    assert_eq!(run.sound[2_100], (25_000.0, -25_000.0));
    // Stopped, it is soon silent.
    run.block(SETTLED, &[(0, Command::Stop)]);
    run.block(64, &[]);
    assert_eq!(run.sound[2_110], (25_005.0, -25_005.0));
    assert!(run.sound[4_110..].iter().all(|s| *s == (0.0, 0.0)));
}

#[test]
fn a_pass_says_where_it_begins_and_ends_for_a_recorder() {
    let mut s = settings(120.0);
    s.looped = Some((0.0, 1.0));
    let mut run = Run::new(&song(&[]), s);
    run.armed = true;
    run.conductor.record(true, None);
    run.play(60_000, 64);
    // A pass begins on the first frame; each wrap ends one and begins the
    // next on the same frame, the end first.
    assert_eq!(
        run.edges,
        [
            (0, true),
            (24_000, false),
            (24_000, true),
            (48_000, false),
            (48_000, true)
        ]
    );
    // Recording turned off between blocks ends the pass on the next frame.
    run.conductor.record(false, None);
    run.play(64, 64);
    assert_eq!(run.edges.last(), Some(&(60_000, false)));
    assert_eq!(run.edges.len(), 6);
}

#[test]
fn a_take_being_recorded_replaces_the_sound_under_it() {
    let mut run = sound_run("at=0 len=3840", 48_000.0, settings(120.0));
    run.armed = true;
    run.conductor.record(true, Some((1.0, 2.0)));
    run.play(72_000, 64);
    assert_eq!(run.sound[100], (100.0, -100.0));
    assert_eq!(run.sound[30_000], (0.0, 0.0));
    assert_eq!(run.sound[50_000], (50_000.0, -50_000.0));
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

#[test]
fn an_audio_clip_that_comes_into_the_song_behind_the_playhead_plays_from_where_it_is() {
    // The sound is placed later at first, then moved under the playhead.
    let mut run = sound_run("at=3840 len=960", 48_000.0, settings(120.0));
    run.play(30_000, 64);
    assert!(run.sound.iter().all(|s| *s == (0.0, 0.0)));
    let hash = "cd".repeat(32);
    let moved = format!(
        "node t track\nnode a audio sound=blob:{hash}:x.wav\nnode c clip track=\"t\" source=\"a\" at=0 len=3840"
    );
    run.conductor
        .set_song(Song::from_patch(&read("song", &moved).unwrap()));
    // Heard from the frame the playhead is at in it, not from its start.
    run.play(3_000, 64);
    let first = run.sound.iter().position(|s| *s != (0.0, 0.0)).unwrap();
    // It begins from silence, so it is heard from the frame after that.
    assert_eq!(first, 30_001);
    assert_eq!(run.sound[32_500], (32_500.0, -32_500.0));
}

#[test]
fn notes_played_in_on_two_channels_are_each_let_go() {
    let mut run = Run::new("node t track\n", settings(120.0));
    run.raw = vec![
        (10, on_channel(60, true, 0)),
        (20, on_channel(60, true, 1)),
        (30, on_channel(60, false, 0)),
        (40, on_channel(60, false, 1)),
    ];
    run.play(64, 64);
    let heard: Vec<(u64, bool, u8)> = run
        .heard
        .iter()
        .map(|h| (h.frame, h.on, h.channel))
        .collect();
    assert_eq!(
        heard,
        [(10, true, 0), (20, true, 1), (30, false, 0), (40, false, 1)]
    );
}

#[test]
fn a_note_played_in_and_let_go_on_one_frame_ends_after_it_begins() {
    // An input that fell behind gives both on its first frame, in order.
    let mut run = Run::new("node t track\n", settings(120.0));
    run.input = vec![(5, 60, true), (5, 60, false)];
    run.play(64, 64);
    let heard: Vec<(u64, bool)> = run.heard.iter().map(|h| (h.frame, h.on)).collect();
    assert_eq!(heard, [(5, true), (5, false)]);
}

#[test]
fn the_end_of_a_note_played_in_is_kept_when_its_output_is_full() {
    let mut run = Run::new("node t track\n", settings(120.0));
    run.input = vec![(0, 60, true)];
    run.play(64, 64);
    // The output takes nothing for a while, and much else is played in.
    run.room = 0;
    let bend = Event {
        frame: 0,
        data: [0x40e0_0000, 0x8000_0000, 0],
    };
    run.raw = (64..64 + 2_000).map(|f| (f, bend)).collect();
    run.input = vec![(2_100, 60, false)];
    run.play(2_200, 64);
    run.room = 64;
    run.play(64 * 40, 64);
    let ends: Vec<u64> = (run.heard.iter())
        .filter(|h| !h.on && h.key == 60)
        .map(|h| h.frame)
        .collect();
    assert_eq!(ends.len(), 1);
}

#[test]
fn a_track_taken_away_while_it_records_ends_its_pass() {
    let mut run = Run::new("node t track\n", settings(120.0));
    run.armed = true;
    run.conductor.record(true, None);
    run.play(24_000, 64);
    run.conductor.prepare(&[]);
    let marks = marks(&mut run);
    assert_eq!(marks.first(), Some(&Mark::Begin { beat: 0.0, pass: 1 }));
    assert_eq!(marks.last(), Some(&Mark::End { beat: 1.0 }));
}

#[test]
fn the_first_block_a_track_is_armed_in_does_not_play_what_it_records_over() {
    // The note at beat 1 falls on the first frame of the block that arms it.
    let mut run = Run::new(&song(&[(960, 480, 50)]), settings(120.0));
    run.conductor.record(true, None);
    run.play(24_000, 64);
    run.armed = true;
    run.play(64, 64);
    assert!(run.ons().is_empty());
}

#[test]
fn a_punch_that_begins_inside_a_block_lets_go_on_its_frame() {
    // A note from beat 0 runs on through beat 1, where the punch begins:
    // with blocks of 70 frames, beat 1 (frame 24,000) is inside one.
    let mut run = Run::new(&song(&[(0, 3840, 50)]), settings(120.0));
    run.armed = true;
    run.conductor.record(true, Some((1.0, 2.0)));
    run.play(30_000, 70);
    assert_eq!(run.ons(), [(0, 50)]);
    assert_eq!(run.offs(), [(24_000, 50)]);
}

#[test]
fn the_sound_under_a_punch_that_begins_and_ends_inside_a_block_gives_way_on_its_frames() {
    let mut run = sound_run("at=0 len=3840", 48_000.0, settings(120.0));
    run.armed = true;
    run.conductor.record(true, Some((1.0, 2.0)));
    run.play(72_000, 70);
    assert_eq!(run.sound[23_999], (23_999.0, -23_999.0));
    // It dies away from where it was, and begins again from silence.
    assert_eq!(run.sound[24_000], (24_000.0, -24_000.0));
    assert_eq!(run.sound[24_000 + SETTLED], (0.0, 0.0));
    assert_eq!(run.sound[47_999], (0.0, 0.0));
    assert_eq!(run.sound[48_000], (0.0, 0.0));
    assert!((run.sound[48_100].0 - (48_100.0 - left_of(48_000.0, 100))).abs() < 0.1);
    assert_eq!(run.sound[48_000 + SETTLED], (50_000.0, -50_000.0));
}

#[test]
fn a_stop_after_a_play_in_one_block_stops_the_recording() {
    let mut s = settings(120.0);
    s.autoplay = false;
    let mut run = Run::new("node t track\n", s);
    run.armed = true;
    run.conductor.record(true, None);
    run.block(64, &[(0, Command::Play), (32, Command::Stop)]);
    assert!(!run.conductor.recording().0);
    assert!(run.conductor.stopped_recording());
}

#[test]
fn a_note_that_begins_after_a_punch_that_ends_inside_its_block_ends_when_it_ends() {
    // The punch is beat 1 to 1.002 (frames 24,000 to 24,048), inside one
    // block of 100; the note goes from tick 962 (frame 24,050) to beat 2.
    let mut run = Run::new(&song(&[(962, 958, 50)]), settings(120.0));
    run.armed = true;
    run.conductor.record(true, Some((1.0, 1.002)));
    run.play(60_000, 100);
    assert_eq!(run.ons(), [(24_050, 50)]);
    assert_eq!(run.offs(), [(48_000, 50)]);
}

#[test]
fn a_note_held_into_the_block_where_a_punch_begins_ends_at_the_punch() {
    // The note runs from beat 0 to tick 961 (frame 24,025); the punch
    // begins at beat 1 (frame 24,000), in the same block of 50 where the
    // note would end.
    let mut run = Run::new(&song(&[(0, 961, 50)]), settings(120.0));
    run.armed = true;
    run.conductor.record(true, Some((1.0, 2.0)));
    run.play(48_000, 50);
    assert_eq!(run.ons(), [(0, 50)]);
    assert_eq!(run.offs(), [(24_000, 50)]);
}

#[test]
fn a_track_whose_arm_comes_after_its_transport_ran_records_as_its_transport_played() {
    // The note at beat 1 falls on the first frame of a block whose arm its
    // transport read as off, and the track as on: it plays, and is not
    // recorded over in that block.
    let mut run = Run::new(&song(&[(960, 480, 50)]), settings(120.0));
    run.conductor.record(true, None);
    run.play(24_000, 64);
    run.play_armed = Some(true);
    run.play(64, 64);
    assert_eq!(run.ons(), [(24_000, 50)]);
    assert!(marks(&mut run).is_empty());
    // From the next block both know: the pass begins, and the note gives way.
    run.armed = true;
    run.play_armed = None;
    run.play(64, 64);
    let got = marks(&mut run);
    assert!(
        matches!(got.first(), Some(Mark::Begin { beat, pass: 1 }) if (*beat - 24_064.0 / 24_000.0).abs() < 1e-9),
        "{got:?}"
    );
    assert_eq!(run.offs(), [(24_064, 50)]);
}

/// A song of one audio clip of a sound that is 1 on the left and -1 on the
/// right all through, with `more` lines after it.
fn flat_run(clip: &str, more: &str, settings: Settings) -> Run {
    let hash = "ef".repeat(32);
    let text = format!(
        "node t track\nnode a audio sound=blob:{hash}:one.wav\nnode c clip track=\"t\" source=\"a\" {clip}\n{more}"
    );
    let mut run = Run::new(&text, settings);
    let samples: Vec<f32> = (0..200_000).flat_map(|_| [1.0, -1.0]).collect();
    let sound = Sound {
        samples: samples.into(),
        channels: 2,
        rate: RATE as f32,
        attacks: Vec::new(),
    };
    run.conductor.give_sound([0xef; 32], sound);
    run
}

#[test]
fn an_audio_clip_with_a_round_plays_its_sound_from_its_start_on_the_frame_of_each() {
    // At 120 BPM a beat is 24,000 frames. A clip from beat 1 to 3.5 plays the
    // first beat of a sound that counts its frames, from half a beat into it.
    let clip = "at=960 len=2400 round=960 into=480 start=100 fade_in=480";
    let mut run = flat_run(clip, "", settings(120.0));
    let samples: Vec<f32> = (0..100_000).map(|frame| frame as f32).collect();
    let sound = Sound {
        samples: samples.into(),
        channels: 1,
        rate: RATE as f32,
        attacks: Vec::new(),
    };
    run.conductor.give_sound([0xef; 32], sound);
    run.play(96_000, 64);
    let left: Vec<f32> = run.sound.iter().map(|s| s.0).collect();
    assert_eq!(left[23_999], 0.0);
    // The clip's fade in starts where the clip does, silent, and not where the round would have.
    assert_eq!(left[24_000], 0.0);
    assert!(
        (left[30_000] - 0.5 * 18_100.0).abs() < 1.0,
        "{}",
        left[30_000]
    );
    // Then each beat from the sound's frame 100, and what was heard dies away.
    assert_eq!(left[35_999], 24_099.0 * (11_999.0 / 12_000.0));
    for beat in [36_000, 60_000] {
        assert_eq!(left[beat], 24_100.0);
        assert!((left[beat + 100] - (200.0 + left_of(24_000.0, 100))).abs() < 0.1);
        assert_eq!(left[beat + SETTLED], 2_100.0);
        assert_eq!(left[beat + 23_999], 24_099.0);
    }
    assert_eq!(left[83_999], 24_099.0);
    assert_eq!(left[84_000 + SETTLED], 0.0);
}

/// A clip of a mono sound made at 120 BPM that follows the song's tempo.
fn following(samples: Vec<f32>, clip: &str, settings: Settings) -> Run {
    let hash = "ef".repeat(32);
    let text = format!(
        "node t track\nnode a audio sound=blob:{hash}:one.wav bpm=120\nnode c clip track=\"t\" source=\"a\" {clip}"
    );
    let mut run = Run::new(&text, settings);
    let sound = Sound {
        attacks: oj_player::attacks(RATE as u32, 1, &samples),
        samples: samples.into(),
        channels: 1,
        rate: RATE as f32,
    };
    run.conductor.give_sound([0xef; 32], sound);
    run
}

/// A tone of 440 Hz, `seconds` long.
fn tone(seconds: usize) -> Vec<f32> {
    let turn = 440.0 * std::f32::consts::TAU / RATE as f32;
    let frames = 0..seconds * RATE as usize;
    frames.map(|n| libm::sinf(n as f32 * turn)).collect()
}

/// How often what is heard rises through 0, a second.
fn pitch(sound: &[(f32, f32)]) -> f64 {
    let rises = sound.windows(2).filter(|w| w[0].0 < 0.0 && w[1].0 >= 0.0);
    rises.count() as f64 * RATE / sound.len() as f64
}

#[test]
fn a_clip_that_follows_the_tempo_is_its_sound_as_it_was_made_at_the_sounds_own() {
    let samples = tone(6);
    let mut run = following(samples.clone(), "at=960 len=3840", settings(120.0));
    run.play(120_000, 64);
    let left: Vec<f32> = run.sound.iter().map(|s| s.0).collect();
    assert!(left[..24_000].iter().all(|s| *s == 0.0));
    assert_eq!(left[24_000..119_000], samples[..95_000]);
}

/// A voice and its breath, or as good as: noise through a soft filter.
fn murmur(seconds: usize) -> Vec<f32> {
    let (mut seed, mut held) = (1u32, 0.0f32);
    let mut next = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        held += (seed as f32 / u32::MAX as f32 - 0.5 - held) * 0.2;
        held
    };
    (0..seconds * RATE as usize).map(|_| next()).collect()
}

#[test]
fn a_take_at_the_tempo_it_was_played_at_is_given_sample_by_sample_wherever_it_lies() {
    let samples = murmur(6);
    for (bpm, at) in [(98.0, 960), (117.3, 960), (87.5, 1_493), (133.0, 7)] {
        for start in [0, 11_001] {
            let hash = "ef".repeat(32);
            let text = format!(
                "node t track\nnode a audio sound=blob:{hash}:one.wav bpm={bpm}\nnode c clip track=\"t\" source=\"a\" at={at} len=5760 start={start}"
            );
            let mut run = Run::new(&text, settings(bpm));
            // Its end comes while it plays.
            let mut held = 0;
            run.conductor.give_sound(
                [0xef; 32],
                Sound {
                    samples: Vec::new().into(),
                    channels: 1,
                    rate: RATE as f32,
                    attacks: Vec::new(),
                },
            );
            for piece in samples.chunks(100_000) {
                let more = piece.iter().copied();
                run.conductor.more_sound(&[0xef; 32], held, more);
                held += piece.len();
                run.play(20_000, 64);
            }
            let attacks = oj_player::attacks(RATE as u32, 1, &samples);
            assert!(run.conductor.end_sound(&[0xef; 32], attacks));
            run.play(80_000, 64);
            let from = (at as f64 / 960.0 * 60.0 / bpm as f64 * RATE).ceil() as usize;
            // It begins between two frames, and is heard from the nearer one.
            let after = |by: usize| {
                (run.sound[from + SETTLED..120_000].iter())
                    .zip(&samples[start + SETTLED + by..])
                    .all(|(heard, made)| heard.0 == *made)
            };
            assert!(after(0) || after(1), "{bpm} from {at}, {start} in");
        }
    }
}

#[test]
fn a_clip_that_follows_the_tempo_keeps_its_key_and_its_beats() {
    // A click on each beat of 120 BPM, heard at others.
    let click = |n: usize| match n % 24_000 {
        at @ 0..400 => libm::sinf(at as f32 * 0.4) * (1.0 - at as f32 / 400.0),
        _ => 0.0,
    };
    let clicks: Vec<f32> = (0..24_000 * 12).map(click).collect();
    for bpm in [90.0, 105.0, 130.0, 160.0] {
        let mut run = following(tone(10), "at=0 len=7680", settings(bpm));
        run.play(140_000, 64);
        let heard = pitch(&run.sound[4_800..124_800]);
        assert!((heard - 440.0).abs() < 1.5, "{bpm}: {heard} Hz");

        let mut run = following(clicks.clone(), "at=0 len=7680", settings(bpm));
        run.play(140_000, 64);
        let beat = 60.0 / bpm as f64 * RATE;
        for n in 1..4 {
            let due = (n as f64 * beat) as usize;
            let loud = |s: &(f32, f32)| s.0.abs() > 0.2;
            let near = &run.sound[due - 2_400..due + 2_400];
            let at = near.iter().position(loud).expect("a click near its beat");
            let off = at as i64 - 2_400;
            assert!(off.abs() < 240, "{bpm}: beat {n} is {off} frames off");
        }
    }
}

#[test]
fn every_hit_of_a_beat_at_another_tempo_is_heard_once_and_on_its_time() {
    // Eighths at 120 BPM.
    let hit = |n: usize| match n % 12_000 {
        at @ 0..400 => libm::sinf(at as f32 * 0.4) * (1.0 - at as f32 / 400.0),
        _ => 0.0,
    };
    let hits: Vec<f32> = (0..12_000 * 16).map(hit).collect();
    let energy = |sound: &[(f32, f32)]| sound.iter().map(|s| s.0 * s.0).sum::<f32>();
    let whole: f32 = hits[..400].iter().map(|s| s * s).sum();
    for bpm in [60.3, 69.3, 75.3, 87.3, 90.3, 114.3, 141.3, 180.3] {
        let mut run = following(hits.clone(), "at=0 len=7680", settings(bpm));
        let step = 30.0 / bpm as f64 * RATE;
        run.play((step * 14.0) as u64, 64);
        for n in 1..13 {
            let due = (n as f64 * step) as usize;
            let on_time = energy(&run.sound[due - 48..due + 480]);
            let around = energy(&run.sound[due - 3_000..due + 3_000]);
            for heard in [on_time, around] {
                assert!(
                    (heard / whole - 1.0).abs() < 0.05,
                    "{bpm}: hit {n}: {heard}"
                );
            }
        }
    }
}

#[test]
fn a_hat_between_kicks_that_still_ring_keeps_its_time_at_another_tempo() {
    // At 120 BPM a kick on each beat, and a hat exactly between them.
    let kick = |t: f32| 0.8 * libm::expf(-6.0 * t) * libm::sinf(345.6 * t);
    let hat = |t: f32| 0.4 * libm::expf(-40.0 * t) * libm::sinf(5_529.0 * t);
    let beat: Vec<f32> = (0..24_000 * 16)
        .map(|n| {
            let low = kick((n % 24_000) as f32 / RATE as f32);
            match (n + 12_000) % 24_000 {
                at if n >= 12_000 => low + hat(at as f32 / RATE as f32),
                _ => low,
            }
        })
        .collect();
    let alone: Vec<f32> = (0..1_000).map(|n| hat(n as f32 / RATE as f32)).collect();
    for bpm in [60.0, 90.0, 105.0, 135.0, 180.0] {
        let mut run = following(beat.clone(), "at=0 len=7680", settings(bpm));
        let step = 60.0 / bpm as f64 * RATE;
        run.play((step * 7.0) as u64, 64);
        for n in 0..6 {
            let due = ((n as f64 + 0.5) * step) as usize;
            // Where what is heard is most like the hat.
            let like = |at: &usize| -> f32 {
                let heard = run.sound[*at..*at + alone.len()].iter();
                heard.zip(&alone).map(|(h, s)| h.0 * s).sum()
            };
            let at = (due - 1_200..due + 1_200).max_by(|a, b| like(a).total_cmp(&like(b)));
            let off = at.unwrap() as f64 - due as f64;
            println!("{bpm}: hat {n} is {:.2} ms off", off / RATE * 1000.0);
            assert!(off.abs() < 48.0, "{bpm}: hat {n} is {off} frames off");
        }
    }
}

#[test]
fn a_clip_that_follows_the_tempo_waits_for_all_of_a_sound_that_comes_in_pieces() {
    let whole = tone(10);
    let mut run = following(Vec::new(), "at=0 len=7680", settings(90.0));
    let hash = [0xef; 32];
    for (at, piece) in whole.chunks(200_000).enumerate() {
        run.play(4_800, 64);
        assert!(run.sound.iter().all(|s| *s == (0.0, 0.0)), "piece {at}");
        let given = run
            .conductor
            .more_sound(&hash, at * 200_000, piece.iter().copied());
        assert_eq!(given, Some(at * 200_000 + piece.len()));
    }
    let attacks = oj_player::attacks(RATE as u32, 1, &whole);
    assert!(run.conductor.end_sound(&hash, attacks));
    assert!(!run.conductor.end_sound(&[1; 32], Vec::new()), "not played");
    let before = run.sound.len();
    run.play(100_000, 64);
    let heard = pitch(&run.sound[before + 4_800..before + 90_000]);
    assert!((heard - 440.0).abs() < 1.5, "{heard} Hz");
}

#[test]
fn a_clip_at_the_tempo_it_was_made_at_is_heard_while_its_sound_still_comes() {
    // A take just recorded: it follows the song's tempo, which is still its own.
    let whole = tone(10);
    let mut run = following(Vec::new(), "at=960 len=7680", settings(120.0));
    let hash = [0xef; 32];
    let first = whole[..200_000].iter().copied();
    run.conductor.more_sound(&hash, 0, first);
    run.play(60_000, 64);
    let rest = whole[200_000..].iter().copied();
    run.conductor.more_sound(&hash, 200_000, rest);
    let attacks = oj_player::attacks(RATE as u32, 1, &whole);
    assert!(run.conductor.end_sound(&hash, attacks));
    run.play(60_000, 64);
    let left: Vec<f32> = run.sound.iter().map(|s| s.0).collect();
    let most = (left[24_000..].iter().zip(&whole))
        .map(|(heard, made)| (heard - made).abs())
        .fold(0.0, f32::max);
    assert!(most < 1e-4, "{most}");
}

#[test]
fn a_clip_that_follows_the_tempo_ends_with_its_sound_and_does_not_click() {
    // Two seconds at 120 BPM are four beats, and at 90 a third longer.
    let mut run = following(tone(2), "at=0 len=7680 gain=0.5", settings(90.0));
    run.play(160_000, 64);
    let over = 128_000;
    assert!(run.sound[over - 2_000..over]
        .iter()
        .any(|s| s.0.abs() > 0.4));
    assert!(run.sound[over + SETTLED..].iter().all(|s| s.0 == 0.0));
    let step = |w: &[(f32, f32)]| (w[1].0 - w[0].0).abs();
    let most = run.sound.windows(2).map(step).fold(0.0, f32::max);
    // The tone itself moves by 0.029 a frame at the most.
    assert!(most < 0.04, "{most}");
}

#[test]
fn a_clip_that_follows_the_tempo_is_on_the_beat_all_through_a_glide() {
    let click = |n: usize| match n % 24_000 {
        at @ 0..400 => libm::sinf(at as f32 * 0.4) * (1.0 - at as f32 / 400.0),
        _ => 0.0,
    };
    let clicks: Vec<f32> = (0..24_000 * 14).map(click).collect();
    let text = "tempo 0 120; tempo 2 120 ->; tempo 10 70";
    let mut run = following(clicks, "at=0 len=11520", settings(120.0));
    run.settings.map = Some(Blob::from(text.as_bytes()));
    run.play(400_000, 64);
    let map = Map::parse(text, RATE).unwrap();
    for n in 1..12 {
        let due = map.frame_at(n as f64) as usize;
        let near = &run.sound[due - 2_400..due + 2_400];
        let at = near.iter().position(|s| s.0.abs() > 0.2);
        let off = at.expect("a click near its beat") as i64 - 2_400;
        // Two milliseconds, where two pieces of the sound meet.
        assert!(off.abs() < 100, "beat {n} is {off} frames off");
    }
}

#[test]
fn a_clip_follows_a_tempo_that_changes_and_takes_no_step() {
    let mut run = following(tone(12), "at=0 len=15360", settings(120.0));
    let map = "tempo 0 120; tempo 2 120 -> 80; tempo 6 80; tempo 8 140";
    run.settings.map = Some(Blob::from(map.as_bytes()));
    run.play(280_000, 64);
    let heard = pitch(&run.sound[4_800..244_800]);
    assert!((heard - 440.0).abs() < 1.5, "{heard} Hz");
    let step = |w: &[(f32, f32)]| (w[1].0 - w[0].0).abs();
    let most = run.sound.windows(2).map(step).fold(0.0, f32::max);
    assert!(most < 0.08, "{most}");
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-6
}

#[test]
fn an_audio_clip_plays_at_its_gain_through_its_fades_on_their_frames() {
    // At 120 BPM, a beat is 24,000 frames. The clip runs from beat 1 to 3
    // (frames 24,000 to 72,000), at half its gain, rising over half a beat
    // in a straight line and falling over the last beat on a quarter sine.
    let clip = "at=960 len=1920 gain=0.5 fade_in=480 fade_out=960 fade_out_curve=\"constantPower\"";
    let mut run = flat_run(clip, "", settings(120.0));
    run.play(96_000, 64);
    let left: Vec<f32> = run.sound.iter().map(|s| s.0).collect();
    assert_eq!(left[23_999], 0.0);
    // The fade in starts silent, on the clip's first frame.
    assert_eq!(left[24_000], 0.0);
    assert!(close(left[24_001], 0.5 / 12_000.0));
    assert!(close(left[30_000], 0.25), "{}", left[30_000]);
    assert!(close(left[35_999], 0.5 * 11_999.0 / 12_000.0));
    // Then the clip's gain, exactly.
    assert!(left[36_000..48_000].iter().all(|s| *s == 0.5));
    // The fade out, played backwards: its last frame is silent.
    let quarter = |x: f32| 0.5 * libm::sinf(x * std::f32::consts::FRAC_PI_2);
    assert!(close(left[48_000], quarter(23_999.0 / 24_000.0)));
    assert!(close(left[59_999], quarter(0.5)), "{}", left[59_999]);
    assert_eq!(left[71_999], 0.0);
    assert_eq!(left[72_000], 0.0);
    // Both channels alike.
    assert!(run.sound.iter().all(|(l, r)| *l == -*r));
    // Whatever the blocks.
    let mut other = flat_run(clip, "", settings(120.0));
    other.play(96_000, 37);
    assert_eq!(run.sound, other.sound);
}

#[test]
fn a_clips_gain_follows_the_line_drawn_in_it_whatever_the_blocks() {
    // At 120 BPM a tick is 25 frames. From half up to all over the second
    // beat of the clip, down at once to a quarter, and so to its end.
    let line = "gain_points=\"960:0.125 1920:1 1920:0.25\"";
    let clip = format!("at=960 len=3840 gain=0.5 {line}");
    let mut run = flat_run(&clip, "", settings(120.0));
    run.play(130_000, 64);
    let left: Vec<f32> = run.sound.iter().map(|s| s.0).collect();
    assert!(left[24_000..48_000].iter().all(|s| close(*s, 0.5 * 0.125)));
    // The cube root goes straight from a half to one: as the line is drawn.
    let root = |x: f32| 0.5 * x * x * x;
    assert!(close(left[60_000], root(0.75)), "{}", left[60_000]);
    assert!(close(left[71_999], root(1.0 - 0.5 / 24_000.0)));
    assert!((left[72_000 + SETTLED] - 0.125).abs() < 1e-6);
    // Nowhere but at the step, which settles, does it jump.
    let jump = |at: &[f32]| (at.windows(2)).fold(0.0, |most: f32, w| most.max((w[1] - w[0]).abs()));
    assert!(jump(&left[24_001..72_001]) < 1e-4);
    assert!(jump(&left[72_000..119_000]) < 0.01);
    for block in [37, 512] {
        let mut other = flat_run(&clip, "", settings(120.0));
        other.play(130_000, block);
        let apart = |(a, b): (&(f32, f32), &(f32, f32))| (a.0 - b.0).abs();
        let most = (run.sound.iter().zip(&other.sound)).map(apart);
        assert!(most.fold(0.0, f32::max) < 1e-6, "blocks of {block}");
    }
    // A loop follows it over all of its rounds, and so does a clip that
    // follows the tempo.
    let clip = format!("at=0 len=3840 round=480 {line}");
    let mut run = flat_run(&clip, "", settings(120.0));
    run.play(72_000, 64);
    assert!((run.sound[42_000].0 - 0.875f32.powi(3)).abs() < 1e-4);
    let clip = "at=0 len=3840 gain_points=\"0:0 1920:1\"";
    let mut run = following(vec![1.0; 200_000], clip, settings(90.0));
    run.play(64_000, 64);
    assert!((run.sound[32_000].0 - 0.125).abs() < 0.01);
}

#[test]
fn a_fade_out_is_its_fade_in_played_backwards_on_every_curve() {
    for curve in oj_timeline::song::Curve::NAMES {
        let clip = format!(
            "at=0 len=1920 fade_in=96 fade_out=96 fade_in_curve=\"{curve}\" fade_out_curve=\"{curve}\""
        );
        let mut run = flat_run(&clip, "", settings(120.0));
        run.play(48_000, 64);
        // 96 ticks are 2,400 frames at 120 BPM.
        let rise: Vec<f32> = run.sound[..2_400].iter().map(|s| s.0).collect();
        let mut fall: Vec<f32> = run.sound[45_600..48_000].iter().map(|s| s.0).collect();
        fall.reverse();
        assert_eq!(rise, fall, "{curve}");
        assert_eq!(rise[0], 0.0, "{curve}");
        let shape = oj_timeline::song::Curve::parse(curve).unwrap();
        assert!(close(rise[1_200], shape.gain(0.5)), "{curve}");
        assert_eq!(run.sound[2_400].0, 1.0, "{curve}");
    }
}

#[test]
fn a_fade_lasts_its_ticks_at_the_tempo_the_transport_plays() {
    // At 60 BPM a beat is 48,000 frames: half a beat of fade is 24,000.
    let mut run = flat_run("at=0 len=3840 fade_in=480", "", settings(60.0));
    run.play(30_000, 64);
    assert!(close(run.sound[12_000].0, 0.5));
    assert!(close(run.sound[23_999].0, 23_999.0 / 24_000.0));
    assert_eq!(run.sound[24_000].0, 1.0);
}

#[test]
fn a_fade_runs_over_its_whole_clip_under_a_higher_layer() {
    // A clip of notes on the layer above covers beats 0.5 to 1 of a clip
    // that fades in over its first two beats: after it, the fade goes on
    // where it would have been.
    let more = "node w midi\nnode k clip track=\"t\" source=\"w\" at=480 len=480 layer=1";
    let mut run = flat_run("at=0 len=3840 fade_in=1920", more, settings(120.0));
    run.play(72_000, 64);
    assert!(close(run.sound[6_000].0, 0.125));
    assert_eq!(run.sound[18_000].0, 0.0);
    assert_eq!(run.sound[24_000].0, 0.0);
    assert!(close(run.sound[30_000].0, 0.625));
    assert_eq!(run.sound[48_000].0, 1.0);
}

#[test]
fn a_gain_changed_while_its_clip_plays_moves_there_without_a_jump() {
    let hash = "ef".repeat(32);
    let mut run = flat_run("at=0 len=3840", "", settings(120.0));
    run.play(1_000, 64);
    assert_eq!(run.sound[999].0, 1.0);
    let quieter = format!(
        "node t track\nnode a audio sound=blob:{hash}:one.wav\nnode c clip track=\"t\" source=\"a\" at=0 len=3840 gain=0.5\n"
    );
    run.conductor
        .set_song(Song::from_patch(&read("song", &quieter).unwrap()));
    run.play(1_000, 64);
    let step = oj_timeline::conduct::GAIN_STEP;
    // Down by a step a frame, from the first frame after the change.
    for k in 0..128 {
        let want = 1.0 - step * (k + 1) as f32;
        assert!((run.sound[1_000 + k].0 - want).abs() <= step, "{k}");
    }
    assert!(run.sound[1_128..].iter().all(|s| (s.0 - 0.5).abs() < step));
    // Played again from elsewhere, it starts at its gain.
    run.block(64, &[(0, Command::Seek(0.5))]);
    assert_eq!(run.sound[2_000].0, 0.5);
}

#[test]
fn a_track_node_gives_the_mix_the_song_keeps() {
    use oj_timeline::Mix;
    let text = "node a track gain=0.25 pan=0.5\nnode b track solo=1\nnode c track solo=1 mute=1\n";
    let song = oj_timeline::Song::from_patch(&oj_core::Patch::parse(text).unwrap());
    let mut conductor = oj_timeline::Conductor::new();
    conductor.set_song(song);
    let mix = |node: &str| conductor.mix(node);
    // a is left out by b's solo, at its own gain and pan still.
    assert_eq!(
        mix("a"),
        Mix {
            gain: 0.25,
            pan: 0.5,
            muted: true
        }
    );
    assert_eq!(
        mix("b"),
        Mix {
            gain: 1.0,
            pan: 0.0,
            muted: false
        }
    );
    // Muted and soloed: muted.
    assert!(mix("c").muted);
    // The level a gain stage is driven by: the gain while heard, else 0.
    assert_eq!(mix("a").level(), 0.0);
    assert_eq!(mix("b").level(), 1.0);
    assert_eq!(
        Mix {
            gain: 0.25,
            pan: 0.0,
            muted: false
        }
        .level(),
        0.25
    );
    // No track of the song: as it is.
    assert_eq!(mix("nobody"), Mix::default());
    assert!(!Mix::default().muted && Mix::default().gain == 1.0);
}

#[test]
fn a_clip_of_notes_is_heard_at_its_gain_from_its_first_note_on() {
    // At 120 BPM a beat is 24,000 frames. The first clip, at a quarter, has
    // a note on beat 0 only; the second, at two, begins with one on beat 2.
    let song = "node t track gain=0.5\nnode m midi len=960\n\
        node n note of=\"m\" at=0 len=480 key=60\n\
        node a clip track=\"t\" source=\"m\" at=0 len=960 gain=0.25\n\
        node b clip track=\"t\" source=\"m\" at=1920 len=960 gain=2\n";
    let mut run = Run::new(song, settings(120.0));
    let gain_at = |run: &Run, frame: u64| {
        let block = run.lanes.iter().rev().find(|l| l.frame <= frame);
        block.unwrap().gain
    };
    run.play(72_000, 64);
    assert_eq!(gain_at(&run, 0), 0.125);
    // Its tail keeps it past the end of the clip, and the next clip's gain
    // is there 10 ms (480 frames) before its first note.
    assert_eq!(gain_at(&run, 40_000), 0.125);
    assert_eq!(gain_at(&run, 47_400), 0.125);
    assert_eq!(gain_at(&run, 47_600), 1.0);
    assert_eq!(gain_at(&run, 71_000), 1.0);
    // Changed while it plays, it is heard at once.
    let louder = song.replace("gain=2", "gain=3");
    (run.conductor).set_song(Song::from_patch(&read("song", &louder).unwrap()));
    run.block(64, &[]);
    assert_eq!(gain_at(&run, 72_000), 1.5);
    // Stopped, the tail stays as it is until a hand plays: then only the
    // track's own gain counts.
    run.block(64, &[(0, Command::Stop)]);
    run.block(64, &[]);
    assert_eq!(run.lanes.last().unwrap().gain, 1.5);
    run.input.push((run.start, 64, true));
    run.block(64, &[]);
    run.block(64, &[]);
    assert_eq!(run.lanes.last().unwrap().gain, 0.5);
}

/// A song with one track `t`, given a gain of 0.5, and one lane of it.
#[test]
fn a_held_note_swells_along_the_line_of_its_clip() {
    let song = "node song song ppq=960\nnode t track\nnode s midi\n\
        node n note of=\"s\" at=0 len=3840\n\
        node c clip track=\"t\" source=\"s\" at=0 len=3840 gain=2 gain_points=\"0:0 1920:1 3840:4\"";
    let mut run = Run::new(song, settings(120.0));
    run.play(24_000, 64);
    // Half way up to the second point, by the cube root.
    let gain = run.conductor.mix("t").gain;
    assert!((gain - 2.0 * 0.125).abs() < 0.01, "{gain}");
    // Never more than four times, the clip's own gain and all.
    run.play(96_000, 64);
    let gain = run.conductor.mix("t").gain;
    assert!(gain <= 4.0 && gain > 3.9, "{gain}");
}

fn lane(target: &str, interp: &str, state: &str, points: &str) -> String {
    format!(
        "node t track gain=0.5\nnode a automation track=\"t\" target=\"{target}\" interp=\"{interp}\" state=\"{state}\" points=\"{points}\"\n"
    )
}

/// What the lanes gave in the block that began on `frame`.
fn lanes_at(run: &Run, frame: u64) -> Lanes {
    *run.lanes
        .iter()
        .find(|l| l.frame == frame)
        .unwrap_or_else(|| panic!("no block began on frame {frame}"))
}

#[test]
fn a_linear_lane_of_a_tracks_gain_lands_on_the_frames_the_old_app_put_it_on() {
    // The old app's test: a linear lane of a track's gain from -12 dB at
    // tick 0 to 0 dB at tick 960, at 120 BPM: 10^(-12/20) at 0 s, and 1
    // at 0.5 s, frame 24,000. Here every frame is a block's first, so each
    // has the value the lane gives on it, in decibels in between.
    let mut run = Run::new(
        &lane("gain", "Linear", "Play", "0:-12 960:0"),
        settings(120.0),
    );
    run.play(30_000, 1);
    let close = |a: f32, b: f32| (a - b).abs() < 1e-6;
    let at = |frame| lanes_at(&run, frame);
    assert!(close(at(0).gain, 0.251_188_64), "{:?}", at(0));
    assert!(close(at(24_000).gain, 1.0), "{:?}", at(24_000));
    // Half way in ticks is half way in decibels: -6 dB.
    assert!(close(at(12_000).gain, 0.501_187_2), "{:?}", at(12_000));
    // A frame later in the ramp, a hair louder; after its last point it holds.
    assert!(at(12_001).gain > at(12_000).gain);
    assert!(close(at(29_999).gain, 1.0));
    // The lane moves the gain only: the pan is the song's.
    assert_eq!(at(100).pan, 0.0);
    // The lane's own value is the decibels it gives the track as a gain.
    assert!(run.conductor.lanes()[0].at(0.5).unwrap() + 6.0 < 1e-5);
}

#[test]
fn a_discrete_lane_steps_on_the_frame_of_its_point() {
    let mut run = Run::new(
        &lane("f.cutoff", "Discrete", "", "0:100 960:500 1440:300"),
        settings(120.0),
    );
    run.play(48_000, 1);
    let at = |frame| lanes_at(&run, frame).after;
    assert_eq!(at(0), Some(100.0));
    assert_eq!(at(23_999), Some(100.0));
    assert_eq!(at(24_000), Some(500.0));
    assert_eq!(at(35_999), Some(500.0));
    assert_eq!(at(36_000), Some(300.0));
    assert_eq!(at(47_999), Some(300.0));
    // In blocks of 64 frames a value holds for a block: the step on frame
    // 36,000, inside a block, is heard from the next block's first frame.
    let mut run = Run::new(
        &lane("f.cutoff", "", "", "0:100 960:500 1440:300"),
        settings(120.0),
    );
    run.play(48_000, 64);
    assert_eq!(lanes_at(&run, 24_000).after, Some(500.0));
    assert_eq!(lanes_at(&run, 35_968).after, Some(500.0));
    assert_eq!(lanes_at(&run, 36_032).after, Some(300.0));
    // A node that runs before the transport in a block gets the same value:
    // where the playhead went on to at the end of the block before.
    for l in &run.lanes[1..] {
        assert_eq!(l.before, l.after, "{l:?}");
    }
}

#[test]
fn an_off_lane_leaves_its_target_alone() {
    let mut run = Run::new(
        &lane("gain", "Linear", "Off", "0:-60 960:0"),
        settings(120.0),
    );
    run.play(30_000, 64);
    assert!(run
        .lanes
        .iter()
        .all(|l| l.after.is_none() && l.before.is_none()));
    // The track's gain is the song's.
    assert!(run.lanes.iter().all(|l| l.gain == 0.5));
    let mut run = Run::new(
        &lane("f.cutoff", "Discrete", "Off", "0:100"),
        settings(120.0),
    );
    run.play(640, 64);
    assert!(run.lanes.iter().all(|l| l.after.is_none()));
    // A lane of no points gives nothing either.
    let mut run = Run::new(&lane("pan", "Discrete", "Play", ""), settings(120.0));
    run.play(640, 64);
    assert!(run.lanes.iter().all(|l| l.after.is_none() && l.pan == 0.0));
}

#[test]
fn a_lane_follows_the_playhead_where_it_is_put() {
    // A ramp from 0 to 1 over the first beat, and a lane of the pan that
    // steps to the left on beat 2.
    let mut s = settings(120.0);
    s.autoplay = false;
    let mut run = Run::new(&lane("f.cutoff", "Linear", "", "0:0 960:1"), s.clone());
    // Standing still at the start, it gives the value there.
    run.play(640, 64);
    assert_eq!(lanes_at(&run, 0).after, Some(0.0));
    // Put half way while standing still: from that block on, the value
    // there, before anything plays.
    run.block(64, &[(0, Command::Seek(0.5))]);
    assert_eq!(lanes_at(&run, 640).after, Some(0.5));
    // A node that ran before the transport in that block still had the
    // value from before; the next block has it.
    assert_eq!(lanes_at(&run, 640).before, Some(0.0));
    run.block(64, &[]);
    assert_eq!(lanes_at(&run, 704).before, Some(0.5));
    // Played from there, it runs on from the seek, frame by frame.
    run.block(64, &[(0, Command::Play)]);
    run.play(64 * 9, 64);
    let got = lanes_at(&run, 768 + 64 * 5).after.unwrap();
    let want = 0.5 + (64.0 * 5.0) / 24_000.0;
    assert!((got - want).abs() < 1e-6, "{got} {want}");
    // A seek while it plays lands where it is put, in that block.
    run.block(64, &[(0, Command::Seek(0.25))]);
    let last = *run.lanes.last().unwrap();
    assert_eq!(last.after, Some(0.25));
}

#[test]
fn a_lane_goes_back_with_a_loop() {
    // A loop of the first beat, and a ramp over it.
    let mut s = settings(120.0);
    s.looped = Some((0.0, 1.0));
    let mut run = Run::new(&lane("f.cutoff", "Linear", "Play", "0:0 960:1"), s);
    run.play(48_000, 64);
    // The block that begins half way round the second time gives the value
    // half way along the ramp, as the first time round.
    let first = lanes_at(&run, 12_032).after.unwrap();
    let second = lanes_at(&run, 24_000 + 12_032).after.unwrap();
    assert!((first - second).abs() < 1e-6, "{first} {second}");
    // The last block before the wrap ends on the loop's end.
    let wrap = lanes_at(&run, 23_936).after.unwrap();
    assert!((wrap - 23_936.0 / 24_000.0).abs() < 1e-6, "{wrap}");
    // The next block begins after it, near the start of the ramp.
    let after = lanes_at(&run, 24_000).after.unwrap();
    assert!(after < 0.01, "{after}");
}

#[test]
fn a_lane_follows_a_change_of_tempo_in_the_map() {
    // 120 BPM for the first beat, then 60: beat 1 is on frame 24,000 and
    // beat 2 on frame 72,000. A ramp over the first two beats is half way on
    // beat 1 and three quarters of the way on beat 1.5, frame 48,000.
    let text = "tempo 0 120; tempo 1 60";
    let mut s = settings(120.0);
    s.map = Some(Blob::from(text.as_bytes()));
    let mut run = Run::new(&lane("f.cutoff", "Linear", "Play", "0:0 1920:1"), s);
    run.play(80_000, 64);
    let close = |frame: u64, want: f32| {
        let got = lanes_at(&run, frame).after.unwrap();
        assert!(
            (got - want).abs() < 1e-6,
            "frame {frame}: {got}, not {want}"
        );
    };
    close(0, 0.0);
    close(24_000, 0.5);
    close(48_000, 0.75);
    close(72_000, 1.0);
    // In the slower beat, a block moves the value half as far.
    let step = |frame: u64| {
        lanes_at(&run, frame + 64).after.unwrap() - lanes_at(&run, frame).after.unwrap()
    };
    assert!((step(12_800) - 2.0 * step(48_000)).abs() < 1e-5);
}

#[test]
fn two_clips_of_one_sound_from_one_tick_keep_their_own_gains() {
    // Two clips on one layer, the same sound from the same tick: they play
    // together, each at its own gain. The silent one adds nothing.
    let clip = "at=960 len=1920";
    let silent = "node c2 clip track=\"t\" source=\"a\" at=960 len=1920 gain=0\n";
    let mut alone = flat_run(clip, "", settings(120.0));
    alone.play(96_000, 64);
    assert!(alone.sound[30_000].0 == 1.0);
    for block in [64, 37] {
        let mut both = flat_run(clip, silent, settings(120.0));
        both.play(96_000, block);
        assert_eq!(both.sound, alone.sound, "blocks of {block}");
    }
}

#[test]
fn a_clip_after_as_many_clips_as_a_track_plays_at_once_is_heard_from_its_first_frame() {
    // Sixty-four clips end where a sixty-fifth begins: 64 ticks are 1,600
    // frames at 120 BPM. With blocks of 64 frames the new one has a block
    // of its own, and it is heard from its first frame, while they die away.
    let mut more = String::new();
    for i in 0..63 {
        more.push_str(&format!(
            "node e{i} clip track=\"t\" source=\"a\" at=0 len=64\n"
        ));
    }
    more.push_str("node late clip track=\"t\" source=\"a\" at=64 len=64\n");
    let mut run = flat_run("at=0 len=64", &more, settings(120.0));
    run.play(4_800, 64);
    assert_eq!(run.sound[1_599].0, 64.0);
    for (k, (left, _)) in run.sound[1_600..3_200].iter().enumerate() {
        let want = 1.0 + left_of(64.0, k as u32);
        assert!((left - want).abs() < 1e-3, "{k}: {left}, not {want}");
    }
}

/// The most a sound goes up or down from one frame to the next.
fn steepest(sound: &[(f32, f32)]) -> f32 {
    (sound.windows(2)).fold(0.0, |most, two| most.max((two[1].0 - two[0].0).abs()))
}

/// A song whose sound is a full wave of 100 Hz that begins at its peak.
fn wave_run(clips: &str, settings: Settings) -> Run {
    let mut run = flat_run(clips, "", settings);
    let turn = std::f32::consts::TAU * 100.0 / RATE as f32;
    let sound = Sound {
        samples: (0..200_000u32)
            .map(|n| libm::cosf((n % 480) as f32 * turn))
            .collect::<Vec<_>>()
            .into(),
        channels: 1,
        rate: RATE as f32,
        attacks: Vec::new(),
    };
    run.conductor.give_sound([0xef; 32], sound);
    run
}

#[test]
fn a_sound_that_is_cut_does_not_click() {
    // The wave itself moves by 0.013 a frame at most, and what is left of a
    // cut by a seventy-second of it. A click would be a step of up to two.
    let smooth = 0.03;
    // Begun and ended in the middle of the wave, 120 frames a period off.
    let mut run = wave_run("at=960 len=970 start=130", settings(120.0));
    run.play(72_000, 64);
    assert!(run.sound.iter().any(|s| s.0 > 0.99));
    assert!(steepest(&run.sound) < smooth, "{}", steepest(&run.sound));
    // Put elsewhere, stopped and played again, whatever the block.
    for block in [64, 101] {
        let mut run = wave_run("at=0 len=3840 start=125", settings(120.0));
        run.play(1_000, block);
        for command in [Command::Seek(1.503), Command::Stop, Command::Play] {
            run.block(block, &[(17, command)]);
            run.play(1_777, block);
        }
        assert!(steepest(&run.sound) < smooth, "{}", steepest(&run.sound));
    }
    // A clip that repeats on the seam of two rounds.
    let mut run = wave_run("at=0 len=3840 round=333 start=125", settings(120.0));
    run.play(90_000, 64);
    assert!(steepest(&run.sound) < smooth, "{}", steepest(&run.sound));
}

#[test]
fn a_cut_a_sound_goes_on_over_is_not_heard() {
    // One clip, and the same cut in three where the wave is anywhere.
    let mut whole = wave_run("at=0 len=2000", settings(120.0));
    whole.play(60_000, 64);
    // The sound's own first frame is played as it was made: at its peak.
    assert_eq!(whole.sound[0].0, 1.0);
    let cut = "at=0 len=333\nnode c1 clip track=\"t\" source=\"a\" at=333 len=600 start=8325\nnode c2 clip track=\"t\" source=\"a\" at=933 len=1067 start=23325";
    for block in [64, 37] {
        let mut run = wave_run(cut, settings(120.0));
        run.play(60_000, block);
        assert_eq!(run.sound, whole.sound, "blocks of {block}");
    }
}

#[test]
fn a_loop_is_laid_out_in_the_song_under_the_playhead_and_nobody_hears_it() {
    // Four beats of a sound and of notes, one of them held for long, looped.
    let four = |rounds: u32| {
        let clip = format!("len={} round=3840", 3840 * rounds);
        let mut text = format!(
            "node t track\nnode a audio sound=blob:{}:x.wav\nnode c clip track=\"t\" source=\"a\" {clip}\nnode m midi len=3840\nnode d clip track=\"t\" source=\"m\" {clip}\n",
            "ef".repeat(32)
        );
        for (i, (at, len, key)) in [(0, 900, 60), (960, 2400, 50), (3400, 400, 62)]
            .iter()
            .enumerate()
        {
            text.push_str(&format!(
                "node n{i} note of=\"m\" at={at} len={len} key={key}\n"
            ));
        }
        text
    };
    let looped = |beats: f64| Settings {
        looped: Some((0.0, beats)),
        ..settings(120.0)
    };
    let round = 96_000;
    // In the third round, while the long note is held.
    let at = 2 * round + 55_232;
    let start = |song: &str, beats: f64| {
        let mut run = Run::new(song, looped(beats));
        let sound = Sound {
            samples: (0..200_000u32)
                .map(|n| (n % 977) as f32 / 977.0)
                .collect::<Vec<_>>()
                .into(),
            channels: 1,
            rate: RATE as f32,
            attacks: Vec::new(),
        };
        run.conductor.give_sound([0xef; 32], sound);
        run.play(at, 64);
        run
    };
    let mut goes = start(&four(1), 4.0);
    goes.play(6 * round, 64);
    let mut laid = start(&four(1), 4.0);
    // Laid out as three rounds, and in the middle of the second of them one again.
    for (command, rounds) in [(Command::Along(8.0), 3), (Command::Into(0.0, 4.0), 1)] {
        let beats = laid.transport.along(command).unwrap();
        laid.transport.ask(command).unwrap();
        laid.conductor.along("clock", beats);
        let song = Song::from_patch(&read("song", &four(rounds)).unwrap());
        laid.conductor.set_song(song);
        laid.settings = looped(4.0 * f64::from(rounds));
        assert_eq!(laid.conductor.sounding(), 1);
        laid.play(3 * round, 64);
    }
    assert_eq!(laid.heard, goes.heard);
    assert_eq!(laid.sound, goes.sound);
    assert!(goes.heard.len() > 50, "{}", goes.heard.len());
}

/// What the lane of the first strip a hand bends gives on `frame`.
fn bent(run: &Run, frame: u64) -> Option<f32> {
    lanes_at(run, frame).after
}

#[test]
fn a_bend_played_lies_in_its_clip_and_comes_again_with_every_round() {
    // The clip shows its source from beat 1 on, a beat at a time, for two
    // and a half beats: the bend goes up over that beat and is cut in the
    // third round, half way.
    let song = "node song song ppq=960\nnode t track\n\
        node s midi len=1920 bend=\"960:0 1920:1\"\n\
        node c clip track=\"t\" source=\"s\" at=960 len=2400 start=960 round=960";
    let mut run = Run::new(song, settings(120.0));
    run.play(120_000, 1);
    let near = |at: Option<f32>, wanted: f32| (at.unwrap() - wanted).abs() < 1e-3;
    // Before the clip the strip is the hand's.
    assert_eq!(bent(&run, 23_990), None);
    for round in 0..2 {
        let from = 24_000 * (round + 1);
        assert!(near(bent(&run, from + 6_000), 0.25), "{round}");
        assert!(near(bent(&run, from + 23_990), 1.0), "{round}");
        // A round begins where the source does, not where the last one ended.
        assert!(near(bent(&run, from + 24_010), 0.0), "{round}");
    }
    assert!(near(bent(&run, 83_990), 0.5));
    // The clip is over, in the middle of its bend: nothing is left bent.
    assert_eq!(bent(&run, 84_010), None);
}

#[test]
fn a_song_that_stands_or_is_not_heard_bends_nothing() {
    let song = |track: &str, over: &str| {
        format!(
            "node song song ppq=960\nnode t track {track}\nnode s midi wheel=\"0:0.5\"\n\
             node c clip track=\"t\" source=\"s\" at=0 len=3840\n{over}"
        )
    };
    let mut run = Run::new(&song("", ""), settings(120.0));
    run.play(6_400, 64);
    assert_eq!(bent(&run, 3_200), Some(0.5));
    run.block(64, &[(0, Command::Pause)]);
    run.play(640, 64);
    // Whoever plays now is in tune, wherever the playhead stands.
    assert_eq!(run.lanes.last().unwrap().after, None);
    // Not of a muted track, nor under a clip of a higher layer.
    let quiet = Run::new(&song("mute=1", ""), settings(120.0));
    assert!(quiet.conductor.lanes().is_empty());
    let over = "node m midi\nnode d clip track=\"t\" source=\"m\" at=1920 len=960 layer=1";
    let mut run = Run::new(&song("", over), settings(120.0));
    run.play(96_000, 64);
    assert_eq!(bent(&run, 44_800), Some(0.5));
    assert_eq!(bent(&run, 64_000), None);
    assert_eq!(bent(&run, 76_800), Some(0.5));
}

#[test]
fn a_bend_is_from_one_end_of_the_strip_to_the_other() {
    for (line, why) in [
        (
            "bend=\"0:1.5\"",
            "s.bend: the point 0:1.5 is not from -1 to 1",
        ),
        (
            "wheel=\"0:-0.5\"",
            "s.wheel: the point 0:-0.5 is not from 0 to 1",
        ),
        ("bend=\"up\"", "s.bend: "),
    ] {
        let said = read("song", &format!("node s midi {line}"))
            .unwrap_err()
            .join("\n");
        assert!(said.contains(why), "{said}");
    }
}

#[test]
fn overlapping_audio_clips_with_shorter_followers_survive_cursor_advances_and_seeks() {
    let hash_a = oj_core::hash::of(b"long-clip");
    let hash_b = oj_core::hash::of(b"short-clip");
    let hex_a = oj_core::hash::hex(&hash_a);
    let hex_b = oj_core::hash::hex(&hash_b);
    // Long clip spans beats 0..8 (constant 0.25); short clip spans beats 1..2 (constant 0.5).
    // At beat 3, short clip has ended but long clip is still ringing: audio_cursor must not skip it.
    let text = format!(
        "node song song ppq=960\n\
         node t track\n\
         node sa audio sound=blob:{hex_a}\n\
         node sb audio sound=blob:{hex_b}\n\
         node c0 clip track=\"t\" source=\"sa\" at=0 len=7680\n\
         node c1 clip track=\"t\" source=\"sb\" at=960 len=960\n\
         node c2 clip track=\"t\" source=\"sb\" at=3840 len=960"
    );
    let mut run = Run::new(&text, settings(120.0));
    run.conductor.give_sound(
        hash_a,
        Sound {
            samples: vec![0.25; 250_000].into(),
            channels: 1,
            rate: RATE as f32,
            attacks: Vec::new(),
        },
    );
    run.conductor.give_sound(
        hash_b,
        Sound {
            samples: vec![0.5; 48_000].into(),
            channels: 1,
            rate: RATE as f32,
            attacks: Vec::new(),
        },
    );
    // 1 beat = 24,000 frames at 120 BPM / 48 kHz. Play 5 beats forward (120,000 frames).
    run.play(120_000, 64);
    let sample_at = |run: &Run, frame: usize| run.sound[frame].0;
    // Beat 0.5: only long clip (0.25).
    assert!((sample_at(&run, 12_000) - 0.25).abs() < 1e-3);
    // Beat 1.5: long + short (0.75).
    assert!((sample_at(&run, 36_000) - 0.75).abs() < 1e-3);
    // Beat 3.0: short ended, long still ringing (0.25).
    assert!((sample_at(&run, 72_000) - 0.25).abs() < 1e-3);
    // Beat 4.5: long + c2 (0.75).
    assert!((sample_at(&run, 108_000) - 0.75).abs() < 1e-3);
    // Seek back to beat 1.25 and verify long + short both play again.
    let base = run.sound.len();
    run.block(64, &[(0, Command::Seek(1.25))]);
    run.play(6_400, 64);
    assert!((run.sound[base + 3_200].0 - 0.75).abs() < 1e-3);
    // Seek forward to beat 6.0 and verify only long clip rings.
    let base2 = run.sound.len();
    run.block(64, &[(0, Command::Seek(6.0))]);
    run.play(6_400, 64);
    assert!((run.sound[base2 + 3_200].0 - 0.25).abs() < 1e-3);
}

#[test]
fn many_tracks_play_notes_and_mix_lanes_accurately() {
    const TRACKS: usize = 256;
    let mut text = String::from("node song song ppq=960\n");
    let mut nodes = Vec::with_capacity(TRACKS);
    for t in 0..TRACKS {
        let id = format!("t{t:03}");
        nodes.push((id.clone(), Some("clock".to_string())));
        text.push_str(&format!(
            "node {id} track gain=0.5\n\
             node m{t} midi len=3840\n\
             node n{t} note of=\"m{t}\" at=960 len=480 key={}\n\
             node c{t} clip track=\"{id}\" source=\"m{t}\" at=0 len=3840\n\
             node l{t} automation track=\"{id}\" target=\"pan\" interp=\"Linear\" points=\"0:-0.5 1920:0.5\"\n",
            48 + (t % 24)
        ));
    }
    let mut conductor = Conductor::new();
    conductor.prepare(&nodes);
    conductor.transports(&["clock".to_string()]);
    conductor.set_song(Song::from_patch(&read("song", &text).unwrap()));
    let mut transport = Transport::new(RATE);
    let cfg = settings(120.0);
    let mut ons = vec![0usize; TRACKS];
    let mut offs = vec![0usize; TRACKS];
    let mut start = 0u64;
    // Run 2 beats = 48,000 frames in 64-frame blocks (750 blocks).
    for _ in 0..750 {
        conductor.begin_block(64);
        let mut sink = Forward {
            conductor: &mut conductor,
            beats: Vec::new(),
            start,
        };
        transport.block(cfg.clone(), &[], 64, &mut sink);
        let playing = transport.motion() == oj_transport::Motion::Playing;
        conductor.ended("clock", 64, playing);
        conductor.stood("clock", transport.head().position, transport.position());
        for (t, (id, _)) in nodes.iter().enumerate() {
            conductor.play(id, true, &[], false, &mut |ev| {
                let status = ev.data[0] >> 20 & 0xf;
                let vel = ev.data[1] >> 16;
                if status == 0x9 && vel > 0 {
                    ons[t] += 1;
                } else {
                    offs[t] += 1;
                }
                true
            });
        }
        start += 64;
    }
    assert!(
        ons.iter().all(|&c| c == 1),
        "each track should emit 1 note on"
    );
    assert!(
        offs.iter().all(|&c| c == 1),
        "each track should emit 1 note off"
    );
    // At beat 2.0 (tick 1920), pan lane reaches +0.5 on every track.
    for (id, _) in &nodes {
        let mix = conductor.mix(id);
        assert!((mix.pan - 0.5).abs() < 1e-2, "{id}: pan={}", mix.pan);
    }
}
