//! The timeline: a song beside the patch, played by its `timeline.track`
//! nodes on the transport, in a render and from a served patch's clients.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const RATE: u32 = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-timeline-{name}-{}", std::process::id()));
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

/// The frames on which a sound starts after at least a thousand silent ones.
fn onsets(samples: &[f32]) -> Vec<usize> {
    let mut found = Vec::new();
    let mut quiet = 1000;
    for (frame, sample) in samples.iter().enumerate() {
        if *sample != 0.0 && quiet >= 1000 {
            found.push(frame);
        }
        quiet = if *sample == 0.0 { quiet + 1 } else { 0 };
    }
    found
}

/// A patch with a transport at 120 BPM (24000 frames a beat) and one track,
/// `bass`, played on a voice that is silent soon after its key comes up.
const PATCH: &str = "node t ctl.transport bpm=120\n\
     node bass timeline.track\n\
     node synth audio.poly attack=0.001 release=0.001\n\
     node out audio.out\n\
     wire bass.notes -> synth.notes\n\
     wire synth.audio -> out.audio\n";

/// A song with four half-beat notes on the beats of one clip, of which the
/// clip shows the last three, from beat 1 on.
const SONG: &str = "node song song name=\"Test\" ppq=960\n\
     node bass track name=\"Bass\"\n\
     node m0 midi len=3840\n\
     node m0.n0 note of=\"m0\" at=0 len=480 key=57\n\
     node m0.n1 note of=\"m0\" at=960 len=480 key=60\n\
     node m0.n2 note of=\"m0\" at=1920 len=480 key=64\n\
     node m0.n3 note of=\"m0\" at=2880 len=480 key=67\n\
     node c0 clip track=\"bass\" source=\"m0\" at=960 start=960 len=2880\n";

#[test]
fn a_render_plays_the_notes_of_a_song_on_their_beats() {
    let scratch = Scratch::new("render");
    let path = scratch.write("p.oj", PATCH);
    scratch.write("p.oj.song", SONG);
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 5.0, RATE).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    // The clip starts at beat 1 and shows the source from its second note.
    // Each voice starts within a few frames of its beat, the frames of
    // its attack, and ends with its note: half a beat and the release.
    let got = onsets(&done.samples);
    assert_eq!(got.len(), 3, "{got:?}");
    for (onset, beat) in got.iter().zip([1, 2, 3]) {
        let frame = beat * 24_000;
        assert!((frame..frame + 4).contains(onset), "beat {beat}: {got:?}");
        let after = frame + 12_000 + 2_000;
        assert!(
            done.samples[after..after + 8_000].iter().all(|s| *s == 0.0),
            "beat {beat} is let go"
        );
    }
    // A muted track plays nothing; the song is read from the file each time.
    scratch.write(
        "p.oj.song",
        &SONG.replace("name=\"Bass\"", "name=\"Bass\" mute=1"),
    );
    let done = oj::render(&loaded, 5.0, RATE).unwrap();
    assert!(done.samples.iter().all(|s| *s == 0.0));
    // A song that is wrong plays nothing, and the render says why.
    scratch.write("p.oj.song", "node x audio.saw\n");
    let done = oj::render(&loaded, 1.0, RATE).unwrap();
    assert!(done.samples.iter().all(|s| *s == 0.0));
    assert!(
        done.notes.join("\n").contains("unknown kind"),
        "{:?}",
        done.notes
    );
}

/// A song whose one note on `bass` is held from beat 0 for eight beats.
const HELD: &str = "node song song name=\"Held\" ppq=960\n\
     node bass track name=\"Bass\"\n\
     node m0 midi len=7680\n\
     node m0.n0 note of=\"m0\" at=0 len=7680 key=60\n\
     node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=7680\n";

/// Plays [`PATCH`] with the song [`HELD`] for a beat, then runs the patch
/// `then` while the note still sounds, and gives what the next beat sounded.
fn hold_then(name: &str, then: &str) -> Vec<f32> {
    hold_then_all(name, &[then])
}

/// [`hold_then`], running each patch of `then` in turn between two blocks.
fn hold_then_all(name: &str, then: &[&str]) -> Vec<f32> {
    let scratch = Scratch::new(name);
    let path = scratch.write("p.oj", PATCH);
    let compile = |text: &str| {
        let loaded = oj::parse(&path, text, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        (program, loaded.library)
    };
    let song = oj::timeline::Song::from_patch(&oj_core::Patch::parse(HELD).unwrap());
    let (program, library) = compile(PATCH);
    let mut player = oj::play::Player::new(program, &library, RATE).unwrap();
    player.sandbox.timeline.set_song(song);
    player.prime();
    while player.done() < 24_000 {
        player.advance(oj::BLOCK, &mut |_, _| {});
    }
    let tail = player.sandbox.output.len().saturating_sub(4_000);
    assert!(
        player.sandbox.output[tail..].iter().any(|s| *s != 0.0),
        "the held note sounds before the change"
    );
    for text in then {
        let (program, library) = compile(text);
        player.swap(program, &library).unwrap();
    }
    player.sandbox.output.clear();
    while player.done() < 48_000 {
        player.advance(oj::BLOCK, &mut |_, _| {});
    }
    assert!(
        player.sandbox.faults.is_empty(),
        "{:?}",
        player.sandbox.faults
    );
    std::mem::take(&mut player.sandbox.output)
}

#[test]
fn a_note_is_let_go_when_its_track_node_is_deleted() {
    let gone = PATCH
        .replace("node bass timeline.track\n", "")
        .replace("wire bass.notes -> synth.notes\n", "");
    let after = hold_then("deleted", &gone);
    // The voice is let go of on the first frame after the change and its
    // release is a millisecond: all of the beat after the first few
    // thousand frames is silent.
    assert!(after.len() >= 24_000);
    assert!(
        after[4_000..].iter().all(|s| *s == 0.0),
        "the note stays on after its track went"
    );
}

#[test]
fn a_note_is_let_go_when_its_notes_wire_is_removed() {
    let unwired = PATCH.replace("wire bass.notes -> synth.notes\n", "");
    let after = hold_then("unwired", &unwired);
    assert!(after.len() >= 24_000);
    assert!(
        after[4_000..].iter().all(|s| *s == 0.0),
        "the note stays on after its wire went"
    );
}

#[test]
fn a_note_is_let_go_when_its_input_is_wired_again_before_the_next_block() {
    // The wire goes, and a silent track is wired to the same input before
    // the instrument has run: the release still reaches it.
    let unwired = PATCH.replace("wire bass.notes -> synth.notes\n", "");
    let rewired = format!("{unwired}node lead timeline.track\nwire lead.notes -> synth.notes\n");
    let after = hold_then_all("rewired", &[&unwired, &rewired]);
    assert!(after.len() >= 24_000);
    assert!(
        after[4_000..].iter().all(|s| *s == 0.0),
        "the note stays on after a second edit rewired its input"
    );
}

#[test]
fn a_note_goes_on_when_its_track_and_wire_stay() {
    // The same patch run again: the note is not cut by a rebuild.
    let after = hold_then("kept", PATCH);
    assert!(after[20_000..].iter().any(|s| *s != 0.0));
}

#[test]
fn a_track_node_with_no_track_in_the_song_is_silent() {
    let scratch = Scratch::new("ghost");
    let path = scratch.write("p.oj", &PATCH.replace("bass", "ghost"));
    scratch.write("p.oj.song", SONG);
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 3.0, RATE).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    assert!(done.samples.iter().all(|s| *s == 0.0));
}

#[test]
fn oj_check_reads_the_song_beside_the_patch() {
    let scratch = Scratch::new("check");
    let path = scratch.write("p.oj", PATCH);
    scratch.write("p.oj.song", &format!("{SONG}node lead track\n"));
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
        .arg("check")
        .arg(&path)
        .env("OJ_STORE", "")
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{text}");
    assert!(text.contains("ok (2 tracks, 1 clips, 4 notes)"), "{text}");
    assert!(text.contains("plays lead"), "{text}");
    scratch.write("p.oj.song", "node a note key=200\n");
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
        .arg("check")
        .arg(&path)
        .env("OJ_STORE", "")
        .output()
        .unwrap();
    assert!(!output.status.success());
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

    /// Say a request and read the lines up to its `ok` or `refused`.
    fn ask(&mut self, line: &str) -> (Vec<String>, bool) {
        writeln!(self.write, "{line}").unwrap();
        self.write.flush().unwrap();
        let mut lines = Vec::new();
        loop {
            let line = self
                .lines
                .recv_timeout(Duration::from_secs(10))
                .expect("the engine answers within ten seconds");
            match line.as_str() {
                "ok" => return (lines, true),
                "refused" => return (lines, false),
                _ => lines.push(line),
            }
        }
    }

    /// The next line that starts with `start`, within thirty seconds.
    fn until(&self, start: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "no line '{start}...' in thirty seconds");
            let line = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no line '{start}...' in thirty seconds"));
            if line.starts_with(start) {
                return line;
            }
        }
    }
}

#[test]
fn clients_read_and_change_the_song_and_all_hear_it() {
    let scratch = Scratch::new("serve");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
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
    // No song file is an empty song.
    let (lines, ok) = one.ask("song");
    assert!(ok && lines.is_empty(), "{lines:?}");
    // An op on the song is answered with what undoes it, kept in the file,
    // and told to everyone.
    let (lines, ok) = one.ask("song node bass track name=\"Bass\"");
    assert!(ok, "{lines:?}");
    // The one who asked is told too, as with every edit.
    assert_eq!(
        lines,
        ["song node bass track name=\"Bass\"", "undo del bass"]
    );
    assert_eq!(other.until("song "), "song node bass track name=\"Bass\"");
    let file = scratch.0.join("p.oj.song");
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("node bass track name=\"Bass\""), "{text}");
    let (lines, ok) = one.ask("song");
    assert!(ok);
    assert_eq!(lines, ["at node bass track name=\"Bass\""]);
    // What is not a song is refused, and the file is as it was.
    let (lines, ok) = one.ask("song node x audio.saw");
    assert!(!ok, "{lines:?}");
    assert!(lines.join("\n").contains("unknown kind"), "{lines:?}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    let (_, ok) = one.ask("song wire a.b -> c.d");
    assert!(!ok);
    // A change made on disk is taken and told.
    std::fs::write(&file, SONG).unwrap();
    other.until("song reloaded");
    let (lines, _) = one.ask("song");
    let at = lines.iter().filter(|l| l.starts_with("at ")).count();
    assert_eq!(at, 8, "{lines:?}");
    // A save not seen yet when an op comes is taken with the op, and told.
    std::fs::write(&file, format!("{SONG}node lead track name=\"Lead\"\n")).unwrap();
    let (lines, ok) = one.ask("song set bass.name \"B\"");
    assert!(ok, "{lines:?}");
    other.until("song reloaded");
    let (lines, _) = one.ask("song");
    assert!(
        lines.iter().any(|l| l.starts_with("at node lead track")),
        "{lines:?}"
    );
    assert!(lines.iter().any(|l| l.contains("name=\"B\"")), "{lines:?}");
    // The transport plays it and stops, with the song in place.
    assert!(one.ask("transport play").1);
    std::thread::sleep(Duration::from_millis(300));
    assert!(one.ask("transport stop").1);
    other.until("transport t stopped");
    one.ask("stop");
    served.join().unwrap();
}

/// A patch whose track `bass` hears a `keys.in` and plays a voice, with a
/// transport at 120 BPM that waits for play.
const RECORDING: &str = "node t ctl.transport bpm=120 autoplay=0\n\
     node keys keys.in\n\
     node bass timeline.track arm=1\n\
     node synth audio.poly\n\
     node out audio.out\n\
     wire keys.notes -> bass.input\n\
     wire bass.notes -> synth.notes\n\
     wire synth.audio -> out.audio\n";

/// The frame and beat of a `transport <node> playing position=<beats> ...
/// frame=<n>` line.
fn played_at(line: &str) -> (u64, f64) {
    let word = |name: &str| {
        line.split_whitespace()
            .find_map(|w| w.strip_prefix(name))
            .unwrap_or_else(|| panic!("no {name} in {line}"))
            .to_string()
    };
    (
        word("frame=").parse().unwrap(),
        word("position=").parse().unwrap(),
    )
}

/// A number set on a node of a song file's text.
fn set_on(text: &str, node: &str, port: &str) -> Option<f64> {
    let line = text
        .lines()
        .find(|l| l.split_whitespace().nth(1) == Some(node))?;
    line.split_whitespace()
        .find_map(|w| w.strip_prefix(&format!("{port}=")))
        .and_then(|v| v.parse().ok())
}

#[test]
fn an_armed_track_records_what_is_played_into_a_clip_on_its_beats() {
    let scratch = Scratch::new("record");
    let path = scratch.write("p.oj", RECORDING);
    scratch.write(
        "p.oj.song",
        "node song song ppq=960\nnode bass track name=\"Bass\"\n",
    );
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
    let (lines, ok) = one.ask("record");
    assert!(ok && lines == ["record off"], "{lines:?}");
    assert!(!one.ask("record on punch=4-2").1);
    assert!(one.ask("record on").1);
    assert_eq!(other.until("record "), "record on");
    assert!(one.ask("transport play").1);
    let (frame, beat) = played_at(&other.until("transport t playing"));
    // Notes on frames of their own, half a second ahead and more: their
    // beats are known to the frame.
    let at = |beats: f64| frame + (beats * 24_000.0) as u64;
    for (when, words) in [
        (at(1.0), "on 60 1"),
        (at(1.5) + 7, "off 60"),
        (at(2.25), "on 64 0.5"),
        (at(3.0), "off 64"),
    ] {
        let (lines, ok) = one.ask(&format!("note keys {words} at={when}"));
        assert!(ok, "{lines:?}");
    }
    // Played on: the notes go into the take as they come.
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(30);
    while !std::fs::read_to_string(&journal).is_ok_and(|t| t.contains("off bass")) {
        assert!(Instant::now() < deadline, "the journal has the notes");
        std::thread::sleep(Duration::from_millis(20));
    }
    let text = std::fs::read_to_string(&journal).unwrap();
    assert!(
        text.lines().filter(|l| l.starts_with("off bass")).count() >= 1,
        "{text}"
    );
    while !std::fs::read_to_string(&journal).is_ok_and(|t| t.matches("off bass").count() == 2) {
        assert!(Instant::now() < deadline, "the journal has every note");
        std::thread::sleep(Duration::from_millis(20));
    }
    // A stop ends the pass and the recording; the take goes into the song.
    assert!(one.ask("transport stop").1);
    assert_eq!(other.until("record "), "record off");
    let took = other.until("took ");
    let words: Vec<&str> = took.split_whitespace().collect();
    assert_eq!(words[1], "bass");
    let (clip, source) = (words[2], words[3]);
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    let clip_at = set_on(&song, clip, "at").unwrap();
    // The pass begins where play began.
    assert_eq!(clip_at, 0.0, "{song}");
    let notes: Vec<(f64, f64, f64, f64)> = song
        .lines()
        .filter(|l| l.contains(&format!("of=\"{source}\"")))
        .map(|l| {
            let id = l.split_whitespace().nth(1).unwrap();
            let n = |p| set_on(&song, id, p).unwrap();
            (n("at"), n("len"), n("key"), n("vel"))
        })
        .collect();
    // Each note on the tick of its frame: a beat is 24,000 frames and 960
    // ticks, and the playhead was at `beat` on `frame`.
    let tick = |beats: f64| ((beat + beats) * 960.0).round();
    let off = |a: f64, b: f64| ((beat + b) * 960.0).round() - ((beat + a) * 960.0).round();
    assert_eq!(
        notes,
        [
            (tick(1.0), off(1.0, 1.5 + 7.0 / 24_000.0), 60.0, 127.0),
            (tick(2.25), off(2.25, 3.0), 64.0, 64.0)
        ],
        "{song}"
    );
    assert!(song.contains("name=\"Take 1\""), "{song}");
    // Every pass is in the song: the journal goes.
    let deadline = Instant::now() + Duration::from_secs(10);
    while journal.exists() {
        assert!(Instant::now() < deadline, "the journal is removed");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Played back, the take sounds; recording is off, so nothing is added.
    assert!(one.ask("transport play").1);
    std::thread::sleep(Duration::from_millis(200));
    assert!(one.ask("transport stop").1);
    let (lines, _) = one.ask("song");
    assert_eq!(
        lines.iter().filter(|l| l.contains(" clip ")).count(),
        1,
        "{lines:?}"
    );
    one.ask("stop");
    served.join().unwrap();
}

/// An `oj serve` process, killed when the test is done with it.
struct Serving(std::process::Child);

impl Serving {
    fn start(patch: &Path) -> Serving {
        let child = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("serve")
            .arg(patch)
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let sock = oj::serve::meeting_point(patch);
        let deadline = Instant::now() + Duration::from_secs(60);
        while !sock.exists() {
            assert!(Instant::now() < deadline, "the engine listens");
            std::thread::sleep(Duration::from_millis(20));
        }
        Serving(child)
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Kill an engine as a crash would, and take away the socket it leaves,
/// so the next one is waited for.
fn kill(serving: Serving, patch: &Path) {
    drop(serving);
    let _ = std::fs::remove_file(oj::serve::meeting_point(patch));
}

#[test]
fn a_take_being_recorded_when_the_engine_is_killed_is_recovered() {
    let scratch = Scratch::new("killed");
    let path = scratch.write("p.oj", &RECORDING.replace("autoplay=0", "loop=1 loop_to=2"));
    scratch.write(
        "p.oj.song",
        "node song song ppq=960\nnode bass track\nnode m midi len=1920\nnode c clip track=\"bass\" source=\"m\" at=0 len=1920\n",
    );
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, ok) = one.ask("record on");
    assert!(ok && lines == ["record on"], "{lines:?}");
    // The transport plays from the start: a loop of two beats.
    let (frame, _) = played_at(&{
        let (lines, _) = one.ask("transport");
        lines
            .into_iter()
            .find(|l| l.contains("playing"))
            .expect("it plays")
    });
    let now = frame + 24_000;
    for (when, words) in [
        (now, "on 62 1"),
        (now + 2_400, "off 62"),
        (now + 4_800, "on 65 1"),
    ] {
        assert!(one.ask(&format!("note keys {words} at={when}")).1);
    }
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(30);
    // The key is down, and the journal says the pass got past it.
    let past = |t: &str| {
        t.find(" 65 ")
            .is_some_and(|at| t[at..].contains("\nat bass"))
    };
    while !std::fs::read_to_string(&journal).is_ok_and(|t| past(&t)) {
        assert!(Instant::now() < deadline, "the journal has the notes");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Killed in the middle of the pass, with a key down.
    drop(one);
    kill(serving, &path);
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    assert!(!song.contains(" 62"), "nothing was in the song yet: {song}");
    // Served again, the take is in the song and the journal is gone.
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, ok) = one.ask("song");
    assert!(ok);
    let song = lines.join("\n");
    assert!(!journal.exists());
    let clips: Vec<&String> = lines.iter().filter(|l| l.contains(" clip ")).collect();
    assert_eq!(clips.len(), 2, "{song}");
    // It went on the layer above the clip it was recorded over.
    assert!(clips[1].contains("layer=1"), "{song}");
    assert!(
        lines
            .iter()
            .any(|l| l.contains(" note ") && l.contains("key=62")),
        "{song}"
    );
    assert!(
        lines
            .iter()
            .any(|l| l.contains(" note ") && l.contains("key=65")),
        "{song}"
    );
    kill(serving, &path);
    // Served a third time, it is not made twice.
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, _) = one.ask("song");
    assert_eq!(lines.iter().filter(|l| l.contains(" clip ")).count(), 2);
}
