//! The transport, `ctl.transport`, with the metronome that follows it: beats
//! on their exact frames in a render, across an edit, and played from a
//! served patch's clients.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const RATE: u32 = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-transport-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, text).unwrap();
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The frames on which a click starts: a sample that is not silent after
/// a thousand that are. A click starts at its peak and ends in silence
/// long before the next.
fn onsets(samples: &[f32]) -> Vec<u64> {
    let mut found = Vec::new();
    let mut quiet = 1000;
    for (frame, sample) in samples.iter().enumerate() {
        if *sample != 0.0 && quiet >= 1000 {
            found.push(frame as u64);
        }
        quiet = if *sample == 0.0 { quiet + 1 } else { 0 };
    }
    found
}

/// `round(n / d)` for whole numbers, halves up.
fn ratio(n: i128, d: i128) -> i128 {
    (2 * n + d).div_euclid(2 * d)
}

/// A number of the engine as a whole number over a power of two, exactly.
fn exact(value: f32) -> (i128, i128) {
    let (mut m, mut d) = (value as f64, 1i128);
    while m.fract() != 0.0 {
        m *= 2.0;
        d *= 2;
    }
    (m as i128, d)
}

const METRONOME: &str = "node t ctl.transport bpm=133.33\n\
     node c audio.click length=0.002\n\
     node out audio.out\n\
     wire c.audio -> out.audio\n";

#[test]
fn a_render_clicks_on_exact_frames_for_ten_minutes_at_an_odd_tempo() {
    let scratch = Scratch::new("ten");
    let path = scratch.write("p.oj", METRONOME);
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 600.0, RATE).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    // The click follows the transport with no wire, from frame 0, on
    // round(k * 48000 * 60 / bpm) for the tempo the patch holds.
    let (m, d) = exact(133.33);
    let expected: Vec<u64> = (0..)
        .map(|k: i128| ratio(k * RATE as i128 * 60 * d, m) as u64)
        .take_while(|f| *f < RATE as u64 * 600)
        .collect();
    let got = onsets(&done.samples);
    assert_eq!(got.len(), 1334);
    assert_eq!(got, expected);
    // The first beat of each bar is louder: 4/4 by default.
    let peaks: Vec<f32> = got
        .iter()
        .take(5)
        .map(|f| done.samples[*f as usize])
        .collect();
    assert!(peaks[0] > peaks[1] && peaks[4] == peaks[0], "{peaks:?}");
    // The same render again is the same, sample for sample.
    let again = oj::render(&loaded, 20.0, RATE).unwrap();
    assert_eq!(again.samples[..], done.samples[..again.samples.len()]);
}

#[test]
fn a_render_follows_a_tempo_map_exactly() {
    let scratch = Scratch::new("map");
    let map = "tempo 0 133.33; tempo 16 97.5 ->; tempo 24 171.17; meter 0 4/4";
    let text = format!(
        "node t ctl.transport map=\"{map}\"\nnode c audio.click length=0.002\nnode out audio.out\nwire c.audio -> out.audio\n"
    );
    let path = scratch.write("p.oj", &text);
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 60.0, RATE).unwrap();
    let got = onsets(&done.samples);
    // Up to beat 16 the tempo holds at 133.33 (13333/100 BPM); from beat 24
    // it holds at 171.17. Each tempo starts on a whole frame found from the
    // one before; between beat 16 and 24 it glides, which is checked by
    // the map's own arithmetic in the unit tests, and here only for order.
    let frames = |beats: i128, bpm_x100: i128| ratio(beats * RATE as i128 * 60 * 100, bpm_x100);
    for k in 0..=16 {
        assert_eq!(got[k as usize] as i128, frames(k, 13_333), "beat {k}");
    }
    let tempo = oj::tempo::Map::parse(map, RATE as f64).unwrap();
    let at24 = tempo.tempos()[2].frame as i128;
    assert_eq!(got[24] as i128, at24);
    for k in 24..(got.len() as i128) {
        assert_eq!(
            got[k as usize] as i128,
            at24 + frames(k - 24, 17_117),
            "beat {k}"
        );
    }
    assert!(got.windows(2).all(|w| w[0] < w[1]));
    assert!(got.len() > 100);
}

/// A sound kept beside `path` whose convolution is the sound itself: one
/// sample of 1. Through `audio.convolution` it comes out 256 frames late.
fn identity_impulse(path: &Path) -> String {
    let bytes = oj::wav::bytes(&[1.0], 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(path), &bytes).unwrap();
    format!("blob:{}:one.wav", oj::hash::hex(&hash))
}

#[test]
fn a_click_meets_a_late_path_on_the_beat_as_heard() {
    let scratch = Scratch::new("late");
    let path = scratch.0.join("p.oj");
    let impulse = identity_impulse(&path);
    // A player on the input, exactly on the beat, heard through a
    // convolution that is 256 frames late; the click beside it is not.
    let text = format!(
        "node t ctl.transport bpm=120\nnode c audio.click length=0.002\n\
         node mic audio.in\nnode conv audio.convolution\nset conv.impulse {impulse}\n\
         node m audio.mix\nnode out audio.out\n\
         wire mic.audio -> conv.audio\nwire conv.audio -> m.a\n\
         wire c.audio -> m.b\nwire m.audio -> out.audio\n"
    );
    std::fs::write(&path, text).unwrap();
    let beat = RATE as usize / 2;
    let mut played = vec![0.0f32; 4 * RATE as usize];
    for frame in (0..played.len()).step_by(beat) {
        played[frame] = 0.125;
    }
    let sound = oj::wav::Sound {
        samples: played,
        channels: 1,
        rate: RATE,
    };
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render_hearing(&loaded, 4.0, RATE, Some(&sound)).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    assert_eq!(done.latency, 256);
    let left: Vec<f32> = done
        .samples
        .iter()
        .step_by(done.channels)
        .copied()
        .collect();
    // The engine reads the click 256 frames late to line it up with the
    // convolution, and the render leaves those frames out: each click
    // starts on its beat, on the very frame the player's note is heard.
    // A convolution leaves dust of about 1e-9 around each note, which is
    // no onset.
    let audible: Vec<f32> = left
        .iter()
        .map(|s| if s.abs() < 1e-3 { 0.0 } else { *s })
        .collect();
    let beats: Vec<u64> = (0..8).map(|k| (k * beat) as u64).collect();
    assert_eq!(onsets(&audible), beats);
    for (k, frame) in beats.iter().enumerate() {
        let click = if k % 4 == 0 { 0.5 } else { 0.25 };
        let heard = left[*frame as usize];
        assert!(
            (heard - (click + 0.125)).abs() < 1e-4,
            "beat {k}: {heard}, not the click and the note together"
        );
    }
}

/// Run a program for `frames` frames in blocks, keeping what was heard.
fn run(player: &mut oj::play::Player, frames: usize, heard: &mut Vec<f32>) {
    let end = player.done() + frames;
    while player.done() < end {
        player.advance(64.min(end - player.done()), &mut |_, _| {});
        heard.append(&mut player.sandbox.output);
    }
}

#[test]
fn an_edit_of_the_patch_does_not_move_the_beat() {
    let scratch = Scratch::new("edit");
    let path = scratch.write("p.oj", METRONOME);
    let loaded = oj::load(&path, &[]).unwrap();
    let specs = loaded.library.specs();
    let program = oj_core::compile(&loaded.patch, &specs).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.prime();
    let mut heard = Vec::new();
    run(&mut player, 100_000 + 17, &mut heard);
    // An edit: a node more, and a new value for the click. The engine is
    // built anew and the transport's place is the same.
    let edited = format!("{METRONOME}node lfo ctl.lfo\nset c.level 0.4\n");
    let patch = oj_core::Patch::parse(&edited).unwrap();
    let program = oj_core::compile(&patch, &specs).unwrap();
    player.swap(program, &loaded.library).unwrap();
    run(&mut player, 200_000, &mut heard);
    let (m, d) = exact(133.33);
    let expected: Vec<u64> = (0..)
        .map(|k: i128| ratio(k * RATE as i128 * 60 * d, m) as u64)
        .take_while(|f| *f < heard.len() as u64)
        .collect();
    assert_eq!(onsets(&heard), expected);
    let transports = &player.sandbox.transports;
    let position = transports.get("t").unwrap().position();
    let frames = heard.len() as f64;
    assert!((position - frames * 133.33f32 as f64 / 60.0 / RATE as f64).abs() < 1e-9);
}

/// The values the transport `t` gave in the block that ran last:
/// `playing`, `counting`, `position`, `bpm`, `bar_number`, `beat_number`.
fn values(player: &oj::play::Player) -> [f32; 6] {
    let program = player.engine().program();
    let step = program
        .all_steps()
        .find(|step| program.nodes[step.node as usize] == "t")
        .unwrap();
    // The value outputs follow beat, bar and click in the manifest.
    std::array::from_fn(|i| player.engine().value(step.outs[3 + i]).unwrap())
}

#[test]
fn the_values_hold_for_the_first_frame_of_their_block() {
    let scratch = Scratch::new("first");
    // 120 BPM, looping beat 0 to beat 2: 24000 frames a beat, so block 750
    // of 64 frames ends on the frame the loop wraps.
    let text = "node t ctl.transport bpm=120 loop=1 loop_from=0 loop_to=2\n\
         node c audio.click\nnode out audio.out\nwire c.audio -> out.audio\n";
    let path = scratch.write("p.oj", text);
    let loaded = oj::load(&path, &[]).unwrap();
    let specs = loaded.library.specs();
    let program = oj_core::compile(&loaded.patch, &specs).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.prime();
    let mut heard = Vec::new();
    run(&mut player, 64, &mut heard);
    assert_eq!(values(&player), [1.0, 0.0, 0.0, 120.0, 1.0, 1.0]);
    run(&mut player, 64, &mut heard);
    assert_eq!(values(&player)[2], (64.0 / 24_000.0) as f32);
    // The last block before the wrap starts on frame 47936, beat 1.997...
    run(&mut player, 47_936 - 128, &mut heard);
    run(&mut player, 64, &mut heard);
    assert_eq!(values(&player)[2], (47_936.0 / 24_000.0) as f32);
    assert_eq!(values(&player)[5], 2.0);
    // The block after it starts at beat 0 again.
    run(&mut player, 64, &mut heard);
    assert_eq!(values(&player)[2], 0.0);
    assert_eq!(values(&player)[5], 1.0);
    // A seek or a stop asked for a block acts on its first frame, so the
    // values of that block show it.
    let transports = &mut player.sandbox.transports;
    transports
        .ask("t", oj::transport::Command::Seek(1.5))
        .unwrap();
    run(&mut player, 64, &mut heard);
    assert_eq!(values(&player), [1.0, 0.0, 1.5, 120.0, 1.0, 2.0]);
    let transports = &mut player.sandbox.transports;
    transports.ask("t", oj::transport::Command::Stop).unwrap();
    run(&mut player, 64, &mut heard);
    // Play started at beat 0, and the stop goes back there.
    assert_eq!(values(&player), [0.0, 0.0, 0.0, 120.0, 1.0, 1.0]);
}

/// A client of a served patch.
struct Client {
    lines: Receiver<String>,
    write: Box<dyn Write + Send>,
}

impl Client {
    fn new(patch: &Path) -> Client {
        let (mut read, write) = oj::serve::connect(patch).unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead;
            let mut line = String::new();
            while read.read_line(&mut line).is_ok_and(|n| n > 0) {
                if tx.send(line.trim_end().to_string()).is_err() {
                    return;
                }
                line.clear();
            }
        });
        Client { lines, write }
    }

    /// Say a request and read the lines up to its `ok` or `refused`, with
    /// that last line.
    fn ask(&mut self, line: &str) -> (Vec<String>, bool) {
        writeln!(self.write, "{line}").unwrap();
        self.write.flush().unwrap();
        let mut lines = Vec::new();
        loop {
            match self.next().as_str() {
                "ok" => return (lines, true),
                "refused" => return (lines, false),
                other => lines.push(other.to_string()),
            }
        }
    }

    fn next(&self) -> String {
        self.lines
            .recv_timeout(Duration::from_secs(10))
            .expect("the engine answers within ten seconds")
    }

    /// The next line that starts with `start`.
    fn until(&self, start: &str) -> String {
        self.until_that(start, |_| true)
    }

    /// The next line that starts with `start` and that `fits`, within
    /// thirty seconds in all: lines that keep coming do not hold it longer.
    fn until_that(&self, start: &str, fits: impl Fn(&str) -> bool) -> String {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            // Checked before each line: a line already queued is taken even
            // with no time left, so lines that keep coming would hold it.
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(
                !left.is_zero(),
                "no line '{start}...' that fits in thirty seconds"
            );
            let line = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no line '{start}...' that fits in thirty seconds"));
            if line.starts_with(start) && fits(&line) {
                return line;
            }
        }
    }
}

/// The value of `key=` in a status line.
fn field<'a>(line: &'a str, key: &str) -> &'a str {
    let at = line.find(&format!(" {key}=")).unwrap() + key.len() + 2;
    line[at..].split(' ').next().unwrap()
}

#[test]
fn clients_play_stop_and_move_a_served_transport_and_all_hear_it() {
    let scratch = Scratch::new("serve");
    let text = "node t ctl.transport bpm=120\nnode c audio.click\nnode out audio.out\nwire c.audio -> out.audio\n";
    let path = scratch.write("p.oj", text);
    let options = oj::serve::Options {
        patch: path.clone(),
        kinds: Vec::new(),
        sample_rate: RATE,
        tcp: None,
        ws: None,
        sound: None,
        input: None,
        midi: None,
        or_default: false,
    };
    // A client connects once the service says it listens, which is after
    // its address is written down, however it listens.
    let (listening, heard) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = listening.send(());
        })
        .unwrap();
    });
    heard
        .recv_timeout(Duration::from_secs(60))
        .expect("the service listens within a minute");
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // It plays from the start, at 120 BPM: 24000 frames a beat. The status
    // holds at its frame.
    std::thread::sleep(Duration::from_millis(200));
    let (lines, ok) = one.ask("transport");
    assert!(ok, "{lines:?}");
    let now = &lines[0];
    assert!(now.starts_with("transport t playing "), "{now}");
    let frame: f64 = field(now, "frame").parse().unwrap();
    let position: f64 = field(now, "position").parse().unwrap();
    assert!((position - frame / 24_000.0).abs() < 1e-6, "{now}");
    assert_eq!(field(now, "meter"), "4/4");
    // An edit builds the engine anew; the transport goes on without a jump.
    assert!(one.ask("node lfo ctl.lfo").1);
    std::thread::sleep(Duration::from_millis(100));
    let (lines, _) = one.ask("transport t");
    let frame: f64 = field(&lines[0], "frame").parse().unwrap();
    let position: f64 = field(&lines[0], "position").parse().unwrap();
    assert!((position - frame / 24_000.0).abs() < 1e-6, "{lines:?}");
    // Stop goes back to where play started, and every client hears it.
    assert!(one.ask("transport stop").1);
    let heard = other.until("transport t stopped");
    assert_eq!(field(&heard, "position"), "0.000000");
    // A tempo is an op: kept in the file and told as one.
    let (lines, ok) = one.ask("transport tempo 90");
    let undo: Vec<&String> = lines.iter().filter(|l| l.starts_with("undo")).collect();
    assert!(ok && undo == ["undo set t.bpm 120"], "{lines:?}");
    assert_eq!(other.until("op set t.bpm"), "op set t.bpm 90");
    let (lines, ok) = one.ask("transport meter 6/8");
    assert!(ok, "{lines:?}");
    assert!(std::fs::read_to_string(&path)
        .unwrap()
        .contains("set t.unit 8"));
    let (lines, ok) = one.ask("transport loop 4 8");
    assert!(ok, "{lines:?}");
    assert!(one.ask("transport seek 6").1);
    let heard = other.until("transport t stopped position=6");
    assert_eq!(field(&heard, "loop"), "4-8");
    assert!(one.ask("transport play").1);
    let heard = other.until("transport t playing");
    assert!(
        heard.contains("meter=6/8") && heard.contains("bpm=90"),
        "{heard}"
    );
    // A loop wrap is said: it goes from 6 to 8 and on at 4. The service
    // may have run a block or more past the wrap before it says so.
    let wrapped = other.until_that("transport t playing", |line| {
        let position: f64 = field(line, "position").parse().unwrap();
        (4.0..5.0).contains(&position)
    });
    assert!(wrapped.contains("bar="), "{wrapped}");
    // What is not a request is refused, and says what is.
    let (lines, ok) = one.ask("transport dance");
    let why = |lines: &[String], says: &str| {
        lines
            .iter()
            .any(|l| l.starts_with("why") && l.contains(says))
    };
    assert!(!ok && why(&lines, "play|continue|pause"), "{lines:?}");
    let (lines, ok) = one.ask("transport t dance");
    assert!(!ok && why(&lines, "not 'dance'"), "{lines:?}");
    let (lines, ok) = one.ask("transport x play");
    assert!(
        !ok && why(&lines, "node of the kind ctl.transport"),
        "{lines:?}"
    );
    // A second transport leaves the click not knowing which to follow:
    // refused, until the click is wired to one.
    let (lines, ok) = one.ask("node u ctl.transport");
    assert!(!ok && why(&lines, "more than one"), "{lines:?}");
    assert!(one.ask("wire t.click -> c.click").1);
    assert!(one.ask("node u ctl.transport").1);
    let (lines, ok) = one.ask("transport pause");
    assert!(!ok && why(&lines, "say which"), "{lines:?}");
    assert!(one.ask("transport u pause").1);
    // A transport may have the name of a request: followed by one, it is
    // the transport's; alone, the request is for the one transport there
    // is, and here there is more than one.
    assert!(one.ask("node play ctl.transport autoplay=0").1);
    let (lines, ok) = one.ask("transport play play");
    assert!(ok, "{lines:?}");
    other.until("transport play playing");
    let (lines, ok) = one.ask("transport play");
    assert!(!ok && why(&lines, "say which"), "{lines:?}");
    // A seek past the furthest beat is refused, saying how far is.
    let (lines, ok) = one.ask("transport t seek 1e20");
    assert!(!ok && why(&lines, "from 0 to"), "{lines:?}");
    // A seek to a bar and beat is in the transport's meter, here 6/8.
    let (lines, ok) = one.ask("transport t seek 2:7");
    assert!(!ok && why(&lines, "6/8"), "{lines:?}");
    assert!(one.ask("transport t pause").1);
    assert!(one.ask("transport t seek 3:2").1);
    other.until("transport t paused position=6.5");
    one.ask("stop");
    served.join().unwrap();
}

#[test]
fn a_client_fires_a_trigger_input_wired_or_not() {
    let scratch = Scratch::new("fire");
    let text = "node s audio.sine\nnode loop audio.looper\nnode t ctl.transport autoplay=0\nnode out audio.out\nwire s.audio -> loop.audio\nwire loop.audio -> out.audio\nwire t.beat -> loop.beat\n";
    let path = scratch.write("p.oj", text);
    let options = oj::serve::Options {
        patch: path.clone(),
        kinds: Vec::new(),
        sample_rate: RATE,
        tcp: None,
        ws: None,
        sound: None,
        input: None,
        midi: None,
        or_default: false,
    };
    let (listening, heard) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = listening.send(());
        })
        .unwrap();
    });
    heard
        .recv_timeout(Duration::from_secs(60))
        .expect("the service listens within a minute");
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    let why = |lines: &[String], says: &str| {
        lines
            .iter()
            .any(|l| l.starts_with("why") && l.contains(says))
    };
    // The transport waits for play; its own play input is a trigger like any.
    std::thread::sleep(Duration::from_millis(100));
    let (lines, _) = one.ask("transport");
    assert!(lines[0].starts_with("transport t stopped "), "{lines:?}");
    let (lines, ok) = one.ask("fire t.play");
    assert!(ok, "{lines:?}");
    other.until("transport t playing");
    // The looper is empty; record waits for the beat wired into it, which
    // keeps coming beside the fired trigger, then records the first take.
    assert!(one.ask("watch loop.state").1);
    let (lines, ok) = one.ask("fire loop.record");
    assert!(ok, "{lines:?}");
    let recording = Instant::now();
    loop {
        let line = one.next();
        if line == "value loop.state 2" {
            break;
        }
        assert!(
            recording.elapsed() < Duration::from_secs(10),
            "the looper never recorded"
        );
    }
    // The fired trigger did not take the wire's place: the file is as it was.
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    // What is not a trigger input is refused, and says why.
    let (lines, ok) = one.ask("fire loop.wet");
    assert!(!ok && why(&lines, "not a trigger input"), "{lines:?}");
    let (lines, ok) = one.ask("fire loop.nothing");
    assert!(!ok && why(&lines, "has no input 'nothing'"), "{lines:?}");
    let (lines, ok) = one.ask("fire nobody.record");
    assert!(!ok && why(&lines, "there is no node 'nobody'"), "{lines:?}");
    let (lines, ok) = one.ask("fire loop.record many");
    assert!(!ok && why(&lines, "carries a number"), "{lines:?}");
    one.ask("stop");
    served.join().unwrap();
}

#[test]
fn what_a_speaker_played_is_kept_as_whole_bars_after_a_stop_and_an_edit() {
    let scratch = Scratch::new("past");
    // 173.3 beats a minute: a bar is 66474.32 frames. The speaker is muted,
    // which changes nothing of what it holds.
    let text = "node t ctl.transport bpm=173.3\nnode c audio.click length=0.05\n\
                node out audio.out mute=1\nwire c.audio -> out.audio\n";
    let path = scratch.write("p.oj", text);
    let options = oj::serve::Options {
        patch: path.clone(),
        kinds: Vec::new(),
        sample_rate: RATE,
        tcp: None,
        ws: None,
        sound: None,
        input: None,
        midi: None,
        or_default: false,
    };
    let (listening, heard) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = listening.send(());
        })
        .unwrap();
    });
    heard.recv_timeout(Duration::from_secs(60)).unwrap();
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    let started = Instant::now();
    // The first bar line may fall before the memory was there.
    let past = |lines: &[String]| {
        // What others did may be told before the answer.
        let line = lines.iter().find(|line| line.starts_with("past "));
        line.cloned().unwrap_or_default()
    };
    let said = loop {
        let (lines, ok) = one.ask("past out");
        if ok && field(&past(&lines), "whole") == "3" {
            break past(&lines);
        }
        assert!(started.elapsed() < Duration::from_secs(30), "{lines:?}");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(field(&said, "rate"), "48000");
    let to: u64 = field(&said, "to").parse().unwrap();
    let (more, _) = one.ask(&format!("past out {to}"));
    assert!(past(&more).len() < said.len(), "{more:?}");
    // Neither a stop nor an edit elsewhere empties it.
    assert!(one.ask("transport stop").1);
    assert!(one.ask("node lfo ctl.lfo").1);
    let (lines, ok) = one.ask("past out keep bars 2");
    // What the stop did may be told between.
    assert!(
        ok && lines.iter().any(|line| line == "keeping 1"),
        "{lines:?}"
    );
    let line = other.until("recorded out ");
    let words: Vec<&str> = line.split(' ').collect();
    assert!(words[2].ends_with(":2-bars.wav"), "{line}");
    assert_eq!(words[4], "past=1");
    // It ended at the last line, and the third bar had begun by then.
    let ended = |line: &str| field(line, "ended").parse::<f64>().unwrap();
    let since = (started.elapsed()).as_secs_f64();
    assert!((0.0..since).contains(&ended(&line)), "{line}");
    let hex = words[2].split(':').nth(1).unwrap();
    let bytes = std::fs::read(oj::blobs::own_dir(&path).join(hex)).unwrap();
    let samples: Vec<f32> = (bytes[44..].as_chunks::<4>().0.iter())
        .map(|b| f32::from_le_bytes(*b))
        .step_by(2)
        .collect();
    let bar = 4.0 * 60.0 / 173.3 * RATE as f64;
    assert!((samples.len() as f64 - 2.0 * bar).abs() <= 1.0, "{line}");
    // It begins on the beat and has the eight clicks of two bars.
    let clicks = onsets(&samples);
    assert_eq!(clicks.len(), 8, "{clicks:?}");
    assert_ne!(samples[0], 0.0);
    // A stretch by its frames, and what is not there.
    let (lines, ok) = one.ask("past out keep 96000 100000");
    assert!(ok, "{lines:?}");
    let line = other.until("recorded out ");
    assert!(line.contains(" 0.083 past=2 ended="), "{line}");
    let (now, _) = one.ask("past out");
    let since = (field(&past(&now), "to").parse::<f64>().unwrap() - 100_000.0) / RATE as f64;
    assert!(ended(&line) > 0.0 && ended(&line) < since + 0.001, "{line}");
    assert!(since - ended(&line) < 1.0, "{line}");
    // A press on the speaker, from a pad or a pedal, keeps as many as it says.
    // No page is here to place them, and a program is not asked to.
    assert!(one.ask("set out.bars 2").1);
    assert!(one.ask("fire out.keep").1);
    let line = other.until("recorded out ");
    assert!(line.contains(":2-bars.wav "), "{line}");
    assert!(
        line.contains(" past=3 ended=") && !line.contains(" keep="),
        "{line}"
    );
    assert!(!one.ask("past out keep bars 40").1);
    assert!(!one.ask("past c keep phrase").1);
    assert!(!one.ask("past out keep").1);
    assert!(one.ask("stop").1);
    served.join().unwrap();
}
