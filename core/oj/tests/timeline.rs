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
        let (client, read) = Client::paused(patch);
        let _ = read.send(());
        client
    }

    /// A client that reads nothing the engine says until it is told to,
    /// as one whose reading is held up: the engine's lines to it wait in
    /// its queue and in the socket meanwhile.
    fn paused(patch: &Path) -> (Client, mpsc::Sender<()>) {
        let (mut read, write) = oj::serve::connect(patch).unwrap();
        let (tx, lines) = mpsc::channel();
        let (go, gate) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            use std::io::BufRead;
            if gate.recv().is_err() {
                return;
            }
            let mut line = String::new();
            while read.read_line(&mut line).is_ok_and(|n| n > 0) {
                if tx.send(line.trim_end().to_string()).is_err() {
                    return;
                }
                line.clear();
            }
        });
        (Client { lines, write }, go)
    }

    /// Say a request and read the lines up to its `ok` or `refused`.
    fn ask(&mut self, line: &str) -> (Vec<String>, bool) {
        self.say(line);
        self.answer()
    }

    /// Say a request and read nothing yet.
    fn say(&mut self, line: &str) {
        writeln!(self.write, "{line}").unwrap();
        self.write.flush().unwrap();
    }

    /// Read the lines up to the next `ok` or `refused`.
    fn answer(&self) -> (Vec<String>, bool) {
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

#[test]
fn a_client_changes_the_song_by_many_ops_at_once_all_or_none() {
    let scratch = Scratch::new("serve-ops");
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
    let file = scratch.0.join("p.oj.song");
    // Several ops in one request: each told to everyone, one answer with
    // what undoes them all, last first, and the file holds them.
    let ops = "node bass track name=\"Bass; low\"; node m midi len=3840; node m.n0 note of=\"m\" at=0 key=40; node c clip track=\"bass\" source=\"m\" at=0";
    let (lines, ok) = one.ask(&format!("song ops {ops}"));
    assert!(ok, "{lines:?}");
    let undo: Vec<&String> = lines.iter().filter(|l| l.starts_with("undo ")).collect();
    assert_eq!(
        undo,
        ["undo del c", "undo del m.n0", "undo del m", "undo del bass"]
    );
    assert_eq!(
        other.until("song "),
        "song node bass track name=\"Bass; low\""
    );
    assert_eq!(other.until("song "), "song node m midi len=3840");
    assert_eq!(
        other.until("song "),
        "song node m.n0 note of=\"m\" at=0 key=40"
    );
    assert_eq!(
        other.until("song "),
        "song node c clip track=\"bass\" source=\"m\" at=0"
    );
    let text = std::fs::read_to_string(&file).unwrap();
    assert_eq!(text.lines().count(), 4, "{text}");
    // One op that does not apply, or that makes the song wrong: nothing is
    // taken, and the refusal says which op it was.
    let (lines, ok) = one.ask("song ops set m.n0.key 41; del nobody; set m.n0.key 42");
    assert!(!ok);
    assert_eq!(
        lines,
        ["why op 2 of 3 ('del nobody'): no node named 'nobody'"]
    );
    let (lines, ok) = one.ask("song ops set m.n0.key 41; set m.n0.at 0.5");
    assert!(!ok);
    assert_eq!(
        lines,
        ["why op 2 of 2 ('set m.n0.at 0.5') leaves the song wrong: m.n0.at is 0.5: ticks are whole numbers"]
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    // More than a request may hold is refused whole: the client splits it.
    let many = vec!["set m.n0.key 50"; oj_timeline::host::MOST_OPS + 1].join("; ");
    let (lines, ok) = one.ask(&format!("song ops {many}"));
    assert!(!ok);
    assert!(
        lines[0].contains("send them in several requests"),
        "{lines:?}"
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    // Many sets of one value in a row leave one line in the file.
    let (_, ok) = one.ask("song ops set m.n0.key 50; set m.n0.key 51; set m.n0.key 52");
    assert!(ok);
    let now = std::fs::read_to_string(&file).unwrap();
    assert_eq!(
        now.lines().filter(|l| l.starts_with("set ")).count(),
        1,
        "{now}"
    );
    let text = std::fs::read_to_string(&file).unwrap();
    // The ops may take exactly MOST_BYTES bytes: the space after `ops`
    // is not theirs. One byte more is refused whole.
    let ops_of = |bytes: usize| {
        let ops = |pad: usize| format!("set bass.name \"{}\"; set m.n0.key 40", "x".repeat(pad));
        let pad = bytes - ops(0).len();
        ops(pad)
    };
    let most = oj_timeline::host::MOST_BYTES;
    let (lines, ok) = one.ask(&format!("song ops {}", ops_of(most + 1)));
    assert!(!ok);
    assert!(
        lines[0].contains(&format!("at most {most} bytes")),
        "{}",
        &lines[0][..200.min(lines[0].len())]
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    let (lines, ok) = one.ask(&format!("song ops {}", ops_of(most)));
    assert!(ok, "{:.200}", lines.join("\n"));
    let (lines, ok) = one.ask("song ops set bass.name \"Bass; low\"; set m.n0.key 40");
    assert!(ok, "{lines:?}");
    let text = std::fs::read_to_string(&file).unwrap();
    // A `#` outside quotes would make the rest a comment, and its ops
    // would be lost without a word: refused, wherever its quotes are. In
    // quotes it is text.
    let (lines, ok) = one.ask("song ops set m.n0.key 41 # \"; set m.n0.key 42");
    assert!(!ok);
    assert!(
        lines[0].starts_with("why op 1 ('set m.n0.key 41 #')"),
        "{lines:?}"
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    // A wire, which a song never has, is named by its place too.
    let (lines, ok) = one.ask("song ops set m.n0.key 41; wire m.out -> bass.in");
    assert!(!ok);
    assert_eq!(
        lines[0],
        "why op 2 of 2 ('wire m.out -> bass.in') leaves the song wrong: wire m.out -> bass.in: nothing in a song is wired"
    );
    assert!(
        (lines.iter())
            .all(|l| l
                .starts_with("why op 2 of 2 ('wire m.out -> bass.in') leaves the song wrong: ")),
        "{lines:?}"
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    // A save just before an op that is refused is still taken in and told.
    std::fs::write(&file, format!("{text}node lead track\n")).unwrap();
    let (_, ok) = one.ask("song ops del nobody");
    assert!(!ok);
    other.until("song reloaded");
    let (lines, ok) = one.ask("song ops del lead");
    assert!(ok, "{lines:?}");
    // The undo of a batch is one batch of its own.
    let undo: Vec<String> = undo
        .iter()
        .map(|l| l["undo ".len()..].to_string())
        .collect();
    let (_, ok) = one.ask("song ops set m.n0.key 40");
    assert!(ok);
    let (lines, ok) = one.ask(&format!("song ops {}", undo.join("; ")));
    assert!(ok, "{lines:?}");
    let (lines, _) = one.ask("song");
    assert!(lines.is_empty(), "{lines:?}");
    one.ask("stop");
    served.join().unwrap();
}

/// An op of the song is made on what the change before it gave, and on the
/// file where that was saved since; a refused op takes no save in unsaid.
#[test]
fn ops_in_a_row_are_made_on_the_song_as_its_file_is() {
    use oj::timeline::change;
    let op = |text: &str| [oj_core::Op::parse(text).unwrap().unwrap()];
    let scratch = Scratch::new("change-in-a-row");
    let file = scratch.write("p.oj.song", SONG);
    let mut last = None;
    for name in ["One", "Two \\\"2\\\"", "Three"] {
        let (_, now, _) = change(&file, last, &op(&format!("set bass.name \"{name}\""))).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        assert_eq!(now.text, text);
        assert_eq!(now.song, oj_core::Patch::parse(&text).unwrap());
        last = Some(now);
    }
    // Saved by someone else: the next op is made on that.
    std::fs::write(&file, format!("{SONG}node lead track\n")).unwrap();
    let (_, now, _) = change(&file, last, &op("set lead.name \"Lead\"")).unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    assert_eq!(now.song, oj_core::Patch::parse(&text).unwrap());
    assert!(!text.contains("Three"), "{text}");
    // Saved wrong: it says so, and is mended by an op.
    std::fs::write(&file, format!("{SONG}node lead track\nset lead.nosuch 1\n")).unwrap();
    let (_, now, _) = change(&file, Some(now), &op("del lead")).unwrap();
    assert!(change(&file, Some(now), &op("set bass.nosuch 1")).is_err());
}

/// A save of the song that the thread that looks at files reads while an
/// op of the song waits its turn in the engine: the op is made on the song
/// with the save, which is played whole and told first, and the word of the
/// save that comes after it finds nothing left to do.
#[test]
fn a_save_read_while_an_op_of_the_song_waits_is_taken_in_with_it() {
    let scratch = Scratch::new("serve-save-window");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    scratch.write("p.oj.song", SONG);
    let served = serving(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    let file = scratch.0.join("p.oj.song");
    // The engine is held up on an op of the patch while the patch's turn
    // is held here; an op of the song waits behind it.
    let turn = oj::turn(&path).unwrap();
    one.say("set synth.attack 0.002");
    one.say("song set bass.gain 0.5");
    // A save, read meanwhile: the word of it waits behind the op.
    std::fs::write(
        &file,
        format!("{SONG}node lead track name=\"Lead\" mute=1\n"),
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    drop(turn);
    assert!(one.answer().1);
    assert!(one.answer().1);
    assert_eq!(other.until("song "), "song reloaded");
    assert_eq!(other.until("song "), "song set bass.gain 0.5");
    let (lines, _) = one.ask("song");
    assert!(
        lines.iter().any(|l| l.starts_with("at node lead track")),
        "{lines:?}"
    );
    // Nothing more is told of that save.
    assert!(one.ask("song set bass.gain 0.6").1);
    loop {
        let line = (other.lines)
            .recv_timeout(Duration::from_secs(10))
            .expect("the other client hears the op");
        assert_ne!(line, "song reloaded");
        if line == "song set bass.gain 0.6" {
            break;
        }
    }
    one.ask("stop");
    served.join().unwrap();
}

/// What plays goes along with a song that an edit moves, at the edit's `go`.
#[test]
fn the_playhead_goes_along_with_the_song_a_held_edit_moves() {
    let scratch = Scratch::new("serve-along");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    scratch.write("p.oj.song", SONG);
    let served = serving(&path);
    let mut client = Client::new(&path);
    let at = |client: &mut Client| -> f64 {
        let (lines, _) = client.ask("transport t");
        let line = lines.iter().find(|l| l.starts_with("transport t"));
        let (_, rest) = line.unwrap().split_once("position=").unwrap();
        rest.split(' ').next().unwrap().parse().unwrap()
    };
    assert!(client.ask("transport t play").1);
    client.until("transport t playing");
    assert!(client.ask("hold").1);
    assert!(client.ask("song set c0.at 96960").1);
    assert!(client.ask("transport t along 100").1);
    assert!(at(&mut client) < 100.0, "not before the edit is whole");
    assert!(client.ask("go").1);
    // The next block takes it.
    std::thread::sleep(Duration::from_millis(100));
    let there = at(&mut client);
    assert!((100.0..150.0).contains(&there), "{there}");
    assert!(client.ask("transport t along into 0 100").1);
    std::thread::sleep(Duration::from_millis(100));
    let back = at(&mut client);
    assert!((0.0..50.0).contains(&back), "{back}");
    assert!(!client.ask("transport t along into 8 8").1);
    assert!(client.ask("transport t seek 210").1);
    assert!(client.ask("transport t seek into 0 100 late").1);
    std::thread::sleep(Duration::from_millis(100));
    let round = at(&mut client);
    assert!((10.0..50.0).contains(&round), "{round}");
    client.ask("stop");
    served.join().unwrap();
}

/// Tracks that wait come in on their beat, and that goes into the song: every
/// client hears what waits, and an edit meanwhile takes nothing from it.
#[test]
fn a_track_comes_in_on_a_beat_and_that_is_in_the_song() {
    let scratch = Scratch::new("serve-cue");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    let song = scratch.write("p.oj.song", &format!("{SONG}\nnode more track mute=1\n"));
    let served = serving(&path);
    let (mut one, other) = (Client::new(&path), Client::new(&path));
    assert_eq!(one.ask("cue"), (vec!["cue off".to_string()], true));
    assert!(!one.ask("cue 4 set nobody.mute 0").1);
    assert!(one.ask("transport t play").1);
    one.until("transport t playing");
    assert!(one
        .ask("cue 2 set more.mute 0; node riff midi len=960; node n note of=\"riff\" at=0 key=40; node new clip track=\"more\" source=\"riff\" at=1920 len=960")
        .1);
    assert_eq!(other.until("cue "), "cue off");
    assert!(other.until("cue ").starts_with("cue 2 set more.mute 0; "));
    assert!(one.ask("song node late track").1);
    other.until("song set more.mute 0");
    other.until("song node new clip");
    assert_eq!(other.until("cue "), "cue off");
    let text = std::fs::read_to_string(&song).unwrap();
    assert!(
        text.contains("set more.mute 0") && text.contains("node new clip"),
        "{text}"
    );
    let (lines, _) = one.ask("transport t");
    let status = lines.iter().find(|l| l.starts_with("transport t")).unwrap();
    let beat: f64 = (status.split_once("position=").unwrap().1.split(' ').next())
        .unwrap()
        .parse()
        .unwrap();
    assert!((1.9..3.5).contains(&beat), "{status}");

    // Its beat comes right after an edit of its own track, asked for by
    // another client: neither is lost, to the ear or in the song.
    let at = |line: &str| {
        let position = line.split_once("position=").unwrap().1;
        position.split(' ').next().unwrap().parse::<f64>().unwrap()
    };
    for round in 1..=5 {
        let (lines, _) = one.ask("transport t");
        let beat = at(lines.iter().find(|l| l.starts_with("transport t")).unwrap()) + 0.4;
        assert!(one.ask(&format!("cue {beat} set more.pan 0.{round}")).1);
        for edit in 0..40 {
            assert!(one.ask(&format!("song set more.gain 0.{round}{edit:02}")).1);
            std::thread::sleep(Duration::from_millis(8));
        }
        other.until(&format!("song set more.pan 0.{round}"));
        let text = std::fs::read_to_string(&song).unwrap();
        assert!(text.contains(&format!("set more.pan 0.{round}")), "{text}");
        assert_eq!(other.until("cue "), "cue off");
    }

    // Called off, it stays as it is; and what a track that went waited for
    // is left out, and the rest waits on.
    assert!(one.ask("cue 1000 set more.mute 1").1);
    other.until("cue 1000");
    assert!(one.ask("cue off").1);
    assert_eq!(other.until("cue "), "cue off");
    assert!(one.ask("cue 1000 set late.mute 1").1);
    assert!(one.ask("cue 2000 set more.mute 1").1);
    other.until("cue 2000");
    assert!(one.ask("song del late").1);
    assert_eq!(other.until("cue "), "cue off");
    assert_eq!(other.until("cue "), "cue 2000 set more.mute 1");
    other.until("problem ");
    one.ask("stop");
    served.join().unwrap();
}

/// Serve `path` on a thread of its own, once it listens.
fn serving(path: &Path) -> std::thread::JoinHandle<()> {
    let options = oj::serve::Options {
        patch: path.to_path_buf(),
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
    served
}

/// A `song ops` request as full as one may be: a `midi` node `m<k>` and
/// its notes.
fn full_batch(k: usize) -> String {
    let mut ops = vec![format!("node m{k} midi len=3840")];
    let notes = 1..oj_timeline::host::MOST_OPS;
    ops.extend(notes.map(|i| format!("node m{k}.n{i} note of=\"m{k}\" at={i} key=40")));
    format!("song ops {}", ops.join("; "))
}

/// How many of `lines` start with `start`.
fn starting(lines: &[String], start: &str) -> usize {
    lines.iter().filter(|l| l.starts_with(start)).count()
}

#[test]
fn a_full_batch_reaches_clients_that_read_slowly_and_nobody_is_let_go() {
    let scratch = Scratch::new("serve-slow");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    let served = serving(&path);
    let most = oj_timeline::host::MOST_OPS;
    let mut watcher = Client::new(&path);
    let (mut one, one_reads) = Client::paused(&path);
    let (mut other, other_reads) = Client::paused(&path);
    // The one who asks reads nothing while the engine answers the largest
    // batch there is, and then the whole song: every line of both waits.
    // Another client reads nothing either while the batch is told.
    one.say(&full_batch(0));
    one.say("song");
    // A third reads as it comes, and so knows when the batch was told.
    let last = most - 1;
    assert_eq!(
        watcher.until(&format!("song node m0.n{last}")),
        format!("song node m0.n{last} note of=\"m0\" at={last} key=40")
    );
    // Asked after the batch was told: answered once the engine has said all
    // it says for it, to everyone.
    assert!(watcher.ask("time").1);
    assert!(watcher.ask("time").1);
    one_reads.send(()).unwrap();
    other_reads.send(()).unwrap();
    // The one who asked hears every op, every undo, and its `ok`.
    let (lines, ok) = one.answer();
    assert!(ok, "{:?}", lines.last());
    assert_eq!(starting(&lines, "song node m0"), most);
    assert_eq!(starting(&lines, "undo del m0"), most);
    assert_eq!(lines.len(), 2 * most);
    // Then the whole song, line by line.
    let (lines, ok) = one.answer();
    assert!(ok, "{:?}", lines.last());
    assert_eq!(starting(&lines, "at node m0"), most);
    // The other hears every op, and is still there to be answered.
    let mut told = 0;
    while told < most {
        let line = other
            .lines
            .recv_timeout(Duration::from_secs(10))
            .expect("every op is told within ten seconds");
        told += usize::from(line.starts_with("song node m0"));
    }
    assert!(other.ask("time").1);
    assert!(one.ask("time").1);
    one.ask("stop");
    served.join().unwrap();
}

#[test]
fn the_requests_of_a_big_song_in_a_row_all_get_through() {
    let scratch = Scratch::new("serve-row");
    let path = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    let served = serving(&path);
    let most = oj_timeline::host::MOST_OPS;
    // Eleven full requests, as many as the hundred-track song takes, said
    // one after the other without waiting for an answer.
    let requests = 11;
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    for k in 0..requests {
        one.say(&full_batch(k));
    }
    for k in 0..requests {
        let (lines, ok) = one.answer();
        assert!(ok, "request {k}: {:?}", lines.last());
        assert_eq!(starting(&lines, &format!("song node m{k}")), most);
        assert_eq!(starting(&lines, &format!("undo del m{k}")), most);
    }
    let mut told = 0;
    while told < requests * most {
        let line = other
            .lines
            .recv_timeout(Duration::from_secs(10))
            .expect("every op is told within ten seconds");
        told += usize::from(line.starts_with("song node m"));
    }
    let (lines, ok) = one.ask("song");
    assert!(ok);
    assert_eq!(starting(&lines, "at node m"), requests * most);
    one.ask("stop");
    served.join().unwrap();
}

/// A patch whose track `bass` hears a `keys.in` and plays a voice, with a
/// transport at 120 BPM that waits for play.
const RECORDING: &str = "node t ctl.transport bpm=120 autoplay=0\n\
     node keys keys.in\n\
     node bass timeline.track arm=1\n\
     node synth audio.synth\n\
     node out audio.out\n\
     wire keys.notes -> bass.input\n\
     wire keys.bend -> synth.bend\n\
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
        (at(1.25), "bend 0.5"),
        (at(1.5) + 7, "off 60"),
        (at(2.0), "bend 0"),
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
    // What was bent is there with them: up on a beat's quarter, to the block
    // it was heard in, and let go again.
    let bend = song
        .split_once("bend=\"")
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0;
    let points = oj_timeline::song::parse_points(bend).unwrap();
    let ups = points.iter().filter(|(_, v)| *v == 0.5);
    let (from, to) = ups.fold((f64::MAX, 0.0f64), |(a, b), (t, _)| (a.min(*t), b.max(*t)));
    assert!((from - tick(1.25)).abs() < 12.0, "{bend}");
    assert!((to - tick(2.0)).abs() < 12.0, "{bend}");
    assert_eq!(points.last().unwrap().1, 0.0, "{bend}");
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

#[test]
fn a_note_sent_to_a_track_sounds_on_its_instrument_and_is_never_taken() {
    let scratch = Scratch::new("audition");
    let path = scratch.write("p.oj", RECORDING);
    scratch.write(
        "p.oj.song",
        "node song song ppq=960\nnode bass track name=\"Bass\"\n",
    );
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // Recording, armed and playing: a note played into the track is taken,
    // a note sent to the track is only heard.
    assert!(one.ask("record on").1);
    assert_eq!(other.until("record "), "record on");
    assert!(one.ask("transport play").1);
    other.until("transport t playing");
    let (lines, ok) = one.ask("note bass on 62 0.4");
    assert!(ok, "{lines:?}");
    std::thread::sleep(Duration::from_millis(200));
    assert!(one.ask("note bass off 62").1);
    std::thread::sleep(Duration::from_millis(200));
    assert!(one.ask("transport stop").1);
    assert_eq!(other.until("record "), "record off");
    let (song, _) = one.ask("song");
    assert!(!song.iter().any(|l| l.contains("key=62")), "{song:?}");
    // Only a key on or off, heard at once.
    let (why, ok) = one.ask("note bass cc 1 0.5");
    assert!(!ok && why.iter().any(|l| l.contains("on <key>")), "{why:?}");
    assert!(!one.ask("note bass on 60 at=9").1);
    assert!(!one.ask("note out on 60").1);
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
    let path = scratch.write("p.oj", RECORDING);
    let before = "node song song ppq=960\nnode bass track\nnode m midi len=1920\nnode c clip track=\"bass\" source=\"m\" at=0 len=1920\n";
    scratch.write("p.oj.song", before);
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    assert!(one.ask("record on").1);
    assert_eq!(other.until("record "), "record on");
    // Played from the start, with no loop: one pass, open until the kill.
    assert!(one.ask("transport play").1);
    let (frame, _) = played_at(&other.until("transport t playing"));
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
    assert_eq!(song, before, "nothing was in the song yet");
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

/// A patch whose track `bass` records the sound of a sine through an
/// `audio.recorder` on its passes, and plays its recorded sound out.
const SOUND: &str = "node t ctl.transport bpm=120 autoplay=0\n\
     node osc audio.sine freq=441 level=0.5\n\
     node bass timeline.track arm=1\n\
     node rec audio.recorder\n\
     node out audio.out\n\
     wire osc.audio -> rec.audio\n\
     wire bass.start -> rec.start\n\
     wire bass.stop -> rec.stop\n\
     wire bass.audio -> out.audio\n";

#[test]
fn a_render_plays_an_audio_clip_on_its_beats_at_the_sounds_own_speed() {
    let scratch = Scratch::new("audio-render");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n",
    );
    // A sound of a second at 48 kHz, frame n of it n / 48000.
    let samples: Vec<f32> = (0..48_000).map(|n| n as f32 / 48_000.0).collect();
    let wav = oj::wav::bytes(&samples, 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &wav).unwrap();
    let hex = oj::hash::hex(&hash);
    // At 120 BPM: from beat 1 for half a beat, from frame 4,800 of it on.
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode bass track\n\
             node a audio sound=blob:{hex}:x.wav frames=48000 rate=48000 channels=1\n\
             node c clip track=\"bass\" source=\"a\" at=960 len=480 start=4800\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.0, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    let left: Vec<f32> = done
        .samples
        .iter()
        .step_by(done.channels)
        .copied()
        .collect();
    // It begins and ends in the middle of the sound: from silence, and
    // dying away after its last frame, so that neither clicks.
    assert_eq!(left[24_000], 0.0);
    assert!(left[24_001] > 0.0);
    assert!((left[30_000] - 10_800.0 / 48_000.0).abs() < 1e-6);
    assert!((left[35_999] - 16_799.0 / 48_000.0).abs() < 1e-6);
    assert!((left[36_000] - 16_800.0 / 48_000.0).abs() < 1e-6);
    assert_eq!(left[38_000], 0.0);
}

#[test]
fn an_armed_track_records_its_sound_into_an_audio_clip_that_plays() {
    let scratch = Scratch::new("audio-record");
    let path = scratch.write("p.oj", SOUND);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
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
    assert!(one.ask("record on").1);
    assert!(one.ask("transport play").1);
    other.until("transport t playing");
    // While it records, its sound so far is kept beside the journal.
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(30);
    let spilled = || {
        let text = std::fs::read_to_string(&journal).unwrap_or_default();
        let id = text.lines().find_map(|l| l.strip_prefix("begin bass "))?;
        let id = id.split_whitespace().next()?.to_string();
        let spill = scratch.0.join(format!("p.oj.song.take.{id}.f32"));
        let size = std::fs::metadata(&spill).map_or(0, |m| m.len());
        (text.contains("sound bass rec 1 48000") && size >= 4 * 9_600).then_some(spill)
    };
    let spill = loop {
        if let Some(spill) = spilled() {
            break spill;
        }
        assert!(Instant::now() < deadline, "the sound is kept as it records");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(one.ask("transport stop").1);
    let took = other.until("took bass ");
    let words: Vec<&str> = took.split_whitespace().collect();
    let (clip, source) = (words[2].to_string(), words[3].to_string());
    assert!(clip.ends_with(".sound"), "{took}");
    assert!(source.starts_with("src_3aaudio_3a"), "{took}");
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    let audio = song
        .lines()
        .find(|l| l.contains(" audio "))
        .expect("a sound");
    assert!(audio.contains("rate=48000 channels=1"), "{audio}");
    let frames = set_on(&song, &source, "frames").unwrap();
    // The clip lies where the pass lay, as long as the sound, to a block.
    assert_eq!(set_on(&song, &clip, "at"), Some(0.0), "{song}");
    let len = set_on(&song, &clip, "len").unwrap();
    assert!(
        (frames / 24_000.0 * 960.0 - len).abs() <= 3.0,
        "{frames} frames, {len} ticks"
    );
    // Its bytes are kept beside the patch, under the hash the song names.
    let hex = &source["src_3aaudio_3a".len()..];
    assert!(
        audio.contains(&format!("sound=blob:{hex}:rec.wav")),
        "{audio}"
    );
    let kept = std::fs::read(scratch.0.join("p.oj.blobs").join(hex)).unwrap();
    assert_eq!(kept.len() as f64, 44.0 + 4.0 * frames);
    // The sound is in the song: the journal and what was kept beside it go.
    let deadline = Instant::now() + Duration::from_secs(10);
    while journal.exists() || spill.exists() {
        assert!(Instant::now() < deadline, "the journal is removed");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Played back, the track's sound is heard: the output's peak rises to
    // the sine's level while the clip plays.
    assert!(one.ask("transport seek 0").1);
    assert!(one.ask("watch out.peak_left").1);
    assert!(one.ask("transport play").1);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let line = one.until("value out.peak_left");
        if line
            .split_whitespace()
            .last()
            .and_then(|v| v.parse::<f32>().ok())
            .is_some_and(|v| v > 0.4)
        {
            break;
        }
        assert!(Instant::now() < deadline, "the take is heard: {line}");
    }
    one.ask("stop");
    served.join().unwrap();
}

#[test]
fn the_sound_of_a_take_being_recorded_when_the_engine_is_killed_is_recovered() {
    let scratch = Scratch::new("audio-killed");
    let path = scratch.write("p.oj", SOUND);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    assert!(one.ask("record on").1);
    assert!(one.ask("transport play").1);
    // Killed once a fifth of a second of sound is kept, and the journal
    // says how far the pass got.
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(30);
    let kept = || {
        let text = std::fs::read_to_string(&journal).unwrap_or_default();
        let id = text.lines().find_map(|l| l.strip_prefix("begin bass "))?;
        let id = id.split_whitespace().next()?.to_string();
        let spill = scratch.0.join(format!("p.oj.song.take.{id}.f32"));
        let size = std::fs::metadata(&spill).map_or(0, |m| m.len());
        let ready =
            text.contains("sound bass rec") && text.contains("\nat bass") && size >= 4 * 9_600;
        ready.then_some(spill)
    };
    let spill = loop {
        if let Some(spill) = kept() {
            break spill;
        }
        assert!(Instant::now() < deadline, "the sound is kept as it records");
        std::thread::sleep(Duration::from_millis(20));
    };
    drop(one);
    kill(serving, &path);
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    assert!(
        !song.contains(" audio "),
        "nothing was in the song yet: {song}"
    );
    let spilled = std::fs::metadata(&spill).unwrap().len() / 4;
    // Served again, the take's sound is in the song, its bytes beside the
    // patch, and the journal and its sound are gone.
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, ok) = one.ask("song");
    assert!(ok, "{lines:?}");
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    let lines: Vec<String> = song.lines().map(str::to_string).collect();
    assert!(!journal.exists() && !spill.exists());
    let audio = lines
        .iter()
        .find(|l| l.contains(" audio "))
        .expect("the sound");
    let source = audio.split_whitespace().nth(1).unwrap().to_string();
    let frames = set_on(&song, &source, "frames").unwrap();
    assert!(
        frames >= spilled as f64,
        "{frames} frames of {spilled} kept"
    );
    let hex = &source["src_3aaudio_3a".len()..];
    assert!(scratch.0.join("p.oj.blobs").join(hex).exists());
    let clips: Vec<&String> = lines.iter().filter(|l| l.contains(" clip ")).collect();
    assert_eq!(clips.len(), 1, "{song}");
    assert!(clips[0].contains(&format!("source=\"{source}\"")), "{song}");
    assert!(clips[0].contains("at=0"), "{song}");
    kill(serving, &path);
    // Served a third time, it is not made twice.
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, _) = one.ask("song");
    assert_eq!(lines.iter().filter(|l| l.contains(" clip ")).count(), 1);
}

#[test]
fn blob_gc_keeps_the_sounds_the_song_plays() {
    let scratch = Scratch::new("audio-gc");
    let path = scratch.write("p.oj", "node t ctl.transport\n");
    let own = oj::blobs::own_dir(&path);
    let played = oj::blobs::put_in(&own, b"played").unwrap();
    let unused = oj::blobs::put_in(&own, b"unused").unwrap();
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song\nnode a audio sound=blob:{}:a.wav\n",
            oj::hash::hex(&played)
        ),
    );
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["blob", "gc"])
        .arg(&path)
        .env("OJ_STORE", "")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(own.join(oj::hash::hex(&played)).exists());
    assert!(!own.join(oj::hash::hex(&unused)).exists());
}

/// Serve `path` in this process, as the tests that stop a service do: the
/// thread it serves on.
fn serve_here(path: &Path) -> std::thread::JoinHandle<()> {
    let options = oj::serve::Options {
        patch: path.to_path_buf(),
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
    served
}

/// Wait until the journal beside `scratch`'s patch says a pass of `bass`
/// records sound, and a fifth of a second of it is kept: its spill.
fn spilling(scratch: &Scratch) -> PathBuf {
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let text = std::fs::read_to_string(&journal).unwrap_or_default();
        let found = text.lines().find_map(|l| l.strip_prefix("begin bass "));
        if let Some(id) = found.and_then(|id| id.split_whitespace().next()) {
            let spill = scratch.0.join(format!("p.oj.song.take.{id}.f32"));
            let size = std::fs::metadata(&spill).map_or(0, |m| m.len());
            if text.contains("sound bass rec") && size >= 4 * 9_600 {
                return spill;
            }
        }
        assert!(Instant::now() < deadline, "the sound is kept as it records");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_sound_that_cannot_be_recovered_stays_for_another_try() {
    let scratch = Scratch::new("audio-retry");
    let path = scratch.write("p.oj", RECORDING);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let journal = scratch.0.join("p.oj.song.take");
    std::fs::write(
        &journal,
        "begin bass k-1 0\nsound bass rec 1 48000\nat bass 1\n",
    )
    .unwrap();
    let spill = scratch.0.join("p.oj.song.take.k-1.f32");
    let samples: Vec<u8> = (0..24_000u32)
        .flat_map(|n| (n as f32 / 24_000.0).to_le_bytes())
        .collect();
    std::fs::write(&spill, &samples).unwrap();
    // Its bytes cannot be kept: where they go is a file.
    let blobs = scratch.0.join("p.oj.blobs");
    std::fs::write(&blobs, "").unwrap();
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    assert!(journal.exists() && spill.exists());
    // A pass recorded meanwhile goes into the song; the journal stays.
    assert!(one.ask("record on").1);
    assert_eq!(other.until("record "), "record on");
    assert!(one.ask("transport play").1);
    let (frame, _) = played_at(&other.until("transport t playing"));
    for (when, words) in [(frame + 4_800, "on 60 1"), (frame + 9_600, "off 60")] {
        assert!(one.ask(&format!("note keys {words} at={when}")).1);
    }
    std::thread::sleep(Duration::from_millis(400));
    assert!(one.ask("transport stop").1);
    let took = other.until("took bass ");
    let (lines, _) = one.ask("song");
    assert!(lines.iter().any(|l| l.contains("key=60")), "{lines:?}");
    let text = std::fs::read_to_string(&journal).unwrap();
    assert!(text.contains("begin bass k-1"), "{text}");
    assert!(spill.exists());
    // The pass recorded meanwhile is taken out of the song again, as an
    // undo does: its clip, and its source with its notes.
    let words: Vec<&str> = took.split_whitespace().collect();
    let (clip, source) = (words[2], words[3]);
    let (lines, _) = one.ask("song");
    let notes = lines
        .iter()
        .filter(|l| l.contains(&format!("of=\"{source}\"")));
    let notes: Vec<String> = notes
        .map(|l| l.split_whitespace().nth(2).unwrap().into())
        .collect();
    assert!(!notes.is_empty(), "{lines:?}");
    for id in notes.iter().map(String::as_str).chain([clip, source]) {
        assert!(one.ask(&format!("song del {id}")).1, "{id}");
    }
    let (lines, _) = one.ask("song");
    assert!(!lines.iter().any(|l| l.contains("key=60")), "{lines:?}");
    drop((one, other));
    kill(serving, &path);
    // Where the bytes go is mended: served again, the sound is in the song,
    // and the pass taken out of it stays out.
    std::fs::remove_file(&blobs).unwrap();
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, ok) = one.ask("song");
    assert!(ok);
    assert!(lines.iter().any(|l| l.contains("k-1.sound")), "{lines:?}");
    assert!(!lines.iter().any(|l| l.contains("key=60")), "{lines:?}");
    assert!(!lines.iter().any(|l| l.contains(clip)), "{lines:?}");
    assert!(!journal.exists() && !spill.exists());
}

/// Record one note on the bass of a served [`RECORDING`] and stop: the
/// line the other client heard the transport stop with.
fn record_a_note(one: &mut Client, other: &Client) {
    assert!(one.ask("record on").1);
    assert_eq!(other.until("record "), "record on");
    assert!(one.ask("transport play").1);
    let (frame, _) = played_at(&other.until("transport t playing"));
    for (when, words) in [(frame + 4_800, "on 60 1"), (frame + 9_600, "off 60")] {
        assert!(one.ask(&format!("note keys {words} at={when}")).1);
    }
    std::thread::sleep(Duration::from_millis(400));
    assert!(one.ask("transport stop").1);
}

#[test]
fn a_take_that_ends_while_someone_else_changes_the_song_waits_and_the_engine_does_not() {
    let scratch = Scratch::new("turn-held");
    let path = scratch.write("p.oj", RECORDING);
    let song = scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // An `oj blob gc` (or `oj op`) holds the song's turn for a while.
    let turn = oj::turn(&song).unwrap();
    let held = Instant::now();
    record_a_note(&mut one, &other);
    // The take waits; the engine answers meanwhile.
    std::thread::sleep(Duration::from_millis(300));
    let asked = Instant::now();
    let (lines, ok) = one.ask("song");
    assert!(ok);
    assert!(
        asked.elapsed() < Duration::from_millis(500),
        "the engine waited {:?} for the song's turn",
        asked.elapsed()
    );
    assert!(!lines.iter().any(|l| l.contains("key=60")), "{lines:?}");
    // Once the turn is let go, the take goes in.
    std::thread::sleep(Duration::from_secs(1).saturating_sub(held.elapsed()));
    drop(turn);
    other.until("took bass ");
    let (lines, _) = one.ask("song");
    assert!(lines.iter().any(|l| l.contains("key=60")), "{lines:?}");
}

#[test]
fn a_take_that_ends_while_an_editor_is_half_way_through_a_character_waits_for_the_save() {
    let scratch = Scratch::new("half-character");
    let path = scratch.write("p.oj", RECORDING);
    let was = "node song song ppq=960\nnode bass track\n";
    let song = scratch.write("p.oj.song", was);
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // An editor saves a name with an é, and stops after its first byte.
    let saved = format!("{was}node lead track name=\"Café\"\n");
    let bytes = saved.as_bytes();
    let cut = bytes.len() - 3;
    assert!(std::str::from_utf8(&bytes[..cut]).is_err());
    std::fs::write(&song, &bytes[..cut]).unwrap();
    record_a_note(&mut one, &other);
    std::thread::sleep(Duration::from_millis(300));
    // It finishes the save; the take goes in after it, with nothing lost.
    std::fs::write(&song, bytes).unwrap();
    let took = other.until("took bass ");
    assert!(!took.is_empty());
    let text = std::fs::read_to_string(&song).unwrap();
    assert!(text.contains("name=\"Café\""), "{text}");
    assert!(text.contains("key=60"), "{text}");
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(5);
    while journal.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!journal.exists(), "the take stays in the journal");
}

#[test]
fn a_take_whose_recorder_is_unwired_after_it_recorded_still_goes_into_the_song() {
    let scratch = Scratch::new("audio-unwired");
    let path = scratch.write(
        "p.oj",
        &SOUND.replace("rec audio.recorder", "rec audio.recorder seconds=0.2"),
    );
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    assert!(one.ask("record on").1);
    assert!(one.ask("transport play").1);
    other.until("transport t playing");
    // The recorder reaches its length while the pass records on.
    other.until("recorded rec ");
    // Then it is wired away from the track, and the pass ends.
    assert!(one.ask("unwire rec.start").1);
    assert!(one.ask("unwire rec.stop").1);
    assert!(one.ask("transport stop").1);
    other.until("took bass ");
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (lines, _) = one.ask("song");
        if lines.iter().any(|l| l.contains(".sound clip ")) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the take's sound is not in the song: {lines:?}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_second_engine_neither_serves_nor_recovers_a_patch_being_served() {
    let scratch = Scratch::new("second-engine");
    let path = scratch.write("p.oj", RECORDING);
    let song = "node song song ppq=960\nnode bass track\n";
    scratch.write("p.oj.song", song);
    let _serving = Serving::start(&path);
    // The engine serving it is recording a pass, as its journal says.
    let journal = scratch.0.join("p.oj.song.take");
    let open = "begin bass z-1 0\non bass 0.5 60 1\nat bass 1\n";
    std::fs::write(&journal, open).unwrap();
    // Nor one with another home, nor one that comes by a link to the
    // patch's folder, from another working folder.
    let home = scratch.0.join("other-home");
    std::fs::create_dir_all(&home).unwrap();
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut ways = vec![
        (
            path.clone(),
            std::env::var_os("HOME").unwrap_or_default(),
            scratch.0.clone(),
        ),
        (
            path.clone(),
            home.clone().into_os_string(),
            scratch.0.clone(),
        ),
    ];
    // A link to the folder is made only where links are plain to make.
    #[cfg(unix)]
    let link = {
        let link = scratch.0.with_extension("link");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&scratch.0, &link).unwrap();
        ways.push((PathBuf::from("p.oj"), home.into_os_string(), link.clone()));
        link
    };
    for (patch, home, dir) in ways {
        let second = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("serve")
            .arg(&patch)
            .current_dir(&dir)
            .env("HOME", home)
            .env("OJ_STORE", "")
            .output()
            .unwrap();
        assert!(!second.status.success(), "{}", patch.display());
        let said = String::from_utf8_lossy(&second.stderr);
        assert!(said.contains("already serving"), "{said}");
        assert_eq!(std::fs::read_to_string(&journal).unwrap(), open);
        assert_eq!(
            std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap(),
            song
        );
    }
    #[cfg(unix)]
    std::fs::remove_file(&link).unwrap();
}

#[test]
fn a_service_that_stops_while_a_pass_records_sound_alone_puts_it_in_the_song() {
    let scratch = Scratch::new("audio-stop");
    let path = scratch.write("p.oj", SOUND);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let served = serve_here(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    assert!(one.ask("record on").1);
    assert!(one.ask("transport play").1);
    other.until("transport t playing");
    let spill = spilling(&scratch);
    // Stopped while the pass, with no note in it, records.
    one.ask("stop");
    served.join().unwrap();
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    assert!(song.contains(".sound clip "), "{song}");
    assert!(song.contains(" audio "), "{song}");
    assert!(!scratch.0.join("p.oj.song.take").exists());
    assert!(!spill.exists());
}

#[test]
fn a_take_whose_sound_could_not_be_kept_is_not_put_in_the_song() {
    let scratch = Scratch::new("audio-unkept");
    let path = scratch.write("p.oj", SOUND);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    // Where its bytes go is a file: the recorder cannot keep them.
    std::fs::write(scratch.0.join("p.oj.blobs"), "").unwrap();
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    assert!(one.ask("record on").1);
    assert!(one.ask("transport play").1);
    other.until("transport t playing");
    let spill = spilling(&scratch);
    assert!(one.ask("transport stop").1);
    let said = other.until("problem the sound of a take on bass");
    assert!(said.contains("stays beside the journal"), "{said}");
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    assert!(!song.contains(" audio "), "{song}");
    // What was kept of it stays, for the next start.
    assert!(spill.exists());
    assert!(scratch.0.join("p.oj.song.take").exists());
}

#[test]
fn a_song_never_names_a_sound_whose_bytes_are_not_there() {
    let scratch = Scratch::new("audio-unstored");
    let patch = scratch.write("p.oj", SOUND);
    let song = "node song song ppq=960\nnode bass track\n";
    let file = scratch.write("p.oj.song", song);
    let pass = oj_timeline::take::Pass {
        track: "bass".into(),
        id: "p-1".into(),
        from: 0.0,
        to: 1.0,
        notes: Vec::new(),
        strips: Default::default(),
        sound: None,
    };
    let wav = oj::wav::bytes(&[0.5; 4_800], 1, 48_000).unwrap();
    let kept = oj::timeline::kept(oj_core::hash::of(&wav), "rec.wav", &wav).unwrap();
    let blobs = oj::blobs::own_dir(&patch);
    // Not there (a `blob gc` took it away before the take was put in), and
    // its bytes not at hand: the song is left as it was.
    let refused = oj::timeline::commit_sound(&file, &blobs, &pass, &kept, None, None);
    assert!(refused.is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), song);
    // Bytes that are not its own are not kept for it.
    let other = oj::wav::bytes(&[0.25; 4_800], 1, 48_000).unwrap();
    let refused = oj::timeline::commit_sound(&file, &blobs, &pass, &kept, Some(&other), None);
    assert!(refused.is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), song);
    // There: it is named.
    oj::blobs::put_in(&blobs, &wav).unwrap();
    let made = oj::timeline::commit_sound(&file, &blobs, &pass, &kept, None, None).unwrap();
    assert!(made.is_some());
    assert!(std::fs::read_to_string(&file)
        .unwrap()
        .contains("p-1.sound"));
}

#[test]
fn a_take_whose_sound_a_blob_gc_took_away_before_it_was_named_is_kept_again_with_it() {
    let scratch = Scratch::new("audio-gc-between");
    let patch = scratch.write("p.oj", SOUND);
    let song = "node song song ppq=960\nnode bass track\n";
    let file = scratch.write("p.oj.song", song);
    let pass = oj_timeline::take::Pass {
        track: "bass".into(),
        id: "p-1".into(),
        from: 0.0,
        to: 1.0,
        notes: Vec::new(),
        strips: Default::default(),
        sound: None,
    };
    let wav = oj::wav::bytes(&[0.5; 4_800], 1, 48_000).unwrap();
    let blobs = oj::blobs::own_dir(&patch);
    // The recorder kept the take; a `blob gc` found no song naming it yet.
    let hash = oj::blobs::put_in(&blobs, &wav).unwrap();
    let kept = oj::timeline::kept(hash, "rec.wav", &wav).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(["blob", "gc"])
        .arg(&patch)
        .env("OJ_STORE", "")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stored = blobs.join(oj_core::hash::hex(&hash));
    assert!(!stored.exists());
    // The take goes into the song with its bytes, kept again in its turn.
    let made = oj::timeline::commit_sound(&file, &blobs, &pass, &kept, Some(&wav), None).unwrap();
    assert!(made.is_some());
    assert_eq!(std::fs::read(&stored).unwrap(), wav);
    assert!(std::fs::read_to_string(&file)
        .unwrap()
        .contains("p-1.sound"));
}

#[test]
fn a_short_punch_gets_its_own_sound_and_not_a_take_its_recorder_made_on_its_own() {
    let scratch = Scratch::new("audio-short-punch");
    let path = scratch.write("p.oj", SOUND);
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // A take of the recorder's own, of a fifth of a second.
    assert!(one.ask("fire rec.start").1);
    std::thread::sleep(Duration::from_millis(200));
    assert!(one.ask("fire rec.stop").1);
    other.until("recorded rec ");
    // A punch of 24 frames, whose two ends fall in one block.
    assert!(one.ask("record on punch=1-1.001").1);
    assert!(one.ask("transport play").1);
    let took = other.until("took bass ");
    let source = took.split_whitespace().nth(3).unwrap().to_string();
    assert!(one.ask("transport stop").1);
    let song = std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap();
    let frames = set_on(&song, &source, "frames").unwrap();
    assert!(frames <= 128.0, "{frames} frames: {song}");
}

#[test]
fn a_take_whose_sound_waits_for_the_song_when_the_engine_is_killed_is_recovered_whole() {
    let scratch = Scratch::new("audio-wait-killed");
    let path = scratch.write("p.oj", SOUND);
    let song = scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    let serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // Someone holds the song while a punch of 24 frames is recorded: too
    // short for anything of it to be kept beside the journal as it records.
    let turn = oj::turn(&song).unwrap();
    assert!(one.ask("record on punch=1-1.001").1);
    assert!(one.ask("transport play").1);
    let recorded = other.until("recorded rec ");
    let journal = scratch.0.join("p.oj.song.take");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(&journal)
        .unwrap_or_default()
        .contains("\nwav ")
    {
        assert!(
            Instant::now() < deadline,
            "the take's file is not in the journal"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    // The engine is killed while the take waits for the song.
    drop((one, other));
    kill(serving, &path);
    drop(turn);
    assert!(!std::fs::read_to_string(&song).unwrap().contains(".sound"));
    // Its next start puts the whole take in the song.
    let _serving = Serving::start(&path);
    let mut one = Client::new(&path);
    let (lines, _) = one.ask("song");
    let hash = recorded.split_whitespace().nth(2).unwrap();
    let hash = hash.trim_start_matches("blob:").split(':').next().unwrap();
    assert!(
        lines.iter().any(|l| l.contains(".sound clip ")),
        "{lines:?}"
    );
    assert!(
        lines.iter().any(|l| l.contains(hash)),
        "{recorded} {lines:?}"
    );
    assert!(!journal.exists());
}

#[test]
fn a_track_armed_by_its_transport_playing_does_not_play_what_it_records_over() {
    // The arm follows the transport's `playing`, which the transport
    // makes after it ran: no block plays a song note while it records.
    let scratch = Scratch::new("arm-wired");
    let text = "node clock ctl.transport bpm=120 autoplay=0\n\
                node t timeline.track\n\
                wire clock.playing -> t.arm\n";
    let path = scratch.write("p.oj", text);
    let loaded = oj::parse(&path, text, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let song = "node song song ppq=960\nnode t track\nnode m midi len=7680\n\
                node m.n0 note of=\"m\" at=0 len=3840 key=60\n\
                node c clip track=\"t\" source=\"m\" at=0 len=7680\n";
    let song = oj::timeline::Song::from_patch(&oj_core::Patch::parse(song).unwrap());
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.sandbox.timeline.set_song(song);
    player.sandbox.timeline.record(true, None);
    player.prime();
    player.advance(oj::BLOCK, &mut |_, _| {});
    let play = oj_core::Event {
        frame: 0,
        data: [1f32.to_bits(), 0, 0],
    };
    assert!(player.give_event("clock", 0, play));
    for _ in 0..8 {
        player.advance(oj::BLOCK, &mut |_, _| {});
        let timeline = &player.sandbox.timeline;
        assert!(
            !(timeline.capturing("t") && timeline.sounding() > 0),
            "a song note sounds while the track records over it"
        );
    }
    assert!(player.sandbox.timeline.capturing("t"));
}

#[test]
#[allow(clippy::disallowed_methods)] // A cosine to check the curve against, not to make sound.
fn a_render_plays_an_audio_clip_at_its_gain_through_its_fades() {
    let scratch = Scratch::new("audio-fades");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n",
    );
    // A file brought in: a second of a constant 0.8, at 48 kHz.
    let wav = oj::wav::bytes(&[0.8; 48_000], 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &wav).unwrap();
    let hex = oj::hash::hex(&hash);
    // From beat 1 for a beat (24,000 frames), at a quarter of its gain,
    // fading in over a quarter of a beat and out over half a beat.
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode bass track\n\
             node a audio sound=blob:{hex}:file.wav frames=48000 rate=48000 channels=1\n\
             node c clip track=\"bass\" source=\"a\" at=960 len=960 gain=0.25 fade_in=240 \
             fade_out=480 fade_in_curve=\"slow\" fade_out_curve=\"symmetric\"\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.5, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    let left: Vec<f32> = (done.samples.iter().step_by(done.channels))
        .copied()
        .collect();
    let close = |a: f32, b: f32| (a - b).abs() < 1e-6;
    let full = 0.8 * 0.25;
    assert_eq!(left[24_000], 0.0);
    // Slow: x² of the way, 3,000 of 6,000 frames in.
    assert!(close(left[27_000], full * 0.25), "{}", left[27_000]);
    assert!(close(left[30_000], full));
    assert!(close(left[35_999], full));
    // Symmetric: half way down at its middle, silent on its last frame.
    let x = (47_999.0 - 42_000.0) / 12_000.0;
    let s = 0.5 - 0.5 * (x * std::f32::consts::PI).cos();
    assert!(close(left[42_000], full * s), "{}", left[42_000]);
    assert_eq!(left[47_999], 0.0);
    assert_eq!(left[48_000], 0.0);
}

#[test]
fn a_client_brings_a_sound_kept_beside_the_patch_into_the_song() {
    let scratch = Scratch::new("bring-sound");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n",
    );
    scratch.write("p.oj.song", "node song song ppq=960\nnode bass track\n");
    // A stereo file the library kept: half a second, loud at its start.
    let mut samples = vec![0.0f32; 2 * 24_000];
    samples[0] = 1.0;
    samples[1] = -0.5;
    let wav = oj::wav::bytes(&samples, 2, 44_100).unwrap();
    let own = oj::blobs::own_dir(&path);
    let hex = oj::hash::hex(&oj::blobs::put_in(&own, &wav).unwrap());
    let not_sound = oj::hash::hex(&oj::blobs::put_in(&own, b"no sound").unwrap());
    let served = serve_here(&path);
    let mut one = Client::new(&path);
    let other = Client::new(&path);
    // What the song would say of it, read from its bytes.
    let (lines, ok) = one.ask(&format!("song sound {hex}"));
    assert!(ok, "{lines:?}");
    let peaks = format!("ff{}", "00".repeat(255));
    assert_eq!(
        lines,
        [format!(
            "sound {hex} frames=24000 rate=44100 channels=2 peaks=\"{peaks}\""
        )]
    );
    // Only a sound kept here, named by its hash, and one the song plays.
    let (lines, ok) = one.ask(&format!("song sound {}", "0".repeat(64)));
    assert!(!ok && lines.join("").contains("no blob"), "{lines:?}");
    let (lines, ok) = one.ask(&format!("song sound {not_sound}"));
    assert!(
        !ok && lines.join("").contains("not a sound file"),
        "{lines:?}"
    );
    let (_, ok) = one.ask("song sound ../p.oj");
    assert!(!ok);
    // Brought in as an audio node and a clip of it, with its gain and
    // fades: said to everyone as they were asked.
    let node = format!(
        "song node a audio name=\"Kick\" sound=blob:{hex}:kick.wav frames=24000 rate=44100 channels=2 peaks=\"{peaks}\""
    );
    assert!(one.ask(&node).1);
    assert_eq!(other.until("song node a "), node);
    let clip = "song node c clip track=\"bass\" source=\"a\" at=0 len=960 start=100 gain=0.5 fade_in=10 fade_out=20 fade_out_curve=\"fast\"";
    let (lines, ok) = one.ask(clip);
    assert!(ok, "{lines:?}");
    assert_eq!(other.until("song node c "), clip);
    let (lines, ok) = one.ask("song set c.gain 2");
    assert!(ok);
    assert!(
        lines.contains(&"undo set c.gain 0.5".to_string()),
        "{lines:?}"
    );
    assert_eq!(other.until("song set c."), "song set c.gain 2");
    // A curve the song does not know is refused.
    let (lines, ok) = one.ask("song set c.fade_in_curve \"wobbly\"");
    assert!(
        !ok && lines.join("").contains("a fade's curve is one of"),
        "{lines:?}"
    );
    let (lines, _) = one.ask("song");
    assert!(
        lines
            .iter()
            .any(|l| l.starts_with("at node c clip") && l.contains("gain=2")),
        "{lines:?}"
    );
    // The sound plays: nothing is said against it.
    assert!(one.ask("transport play").1);
    std::thread::sleep(Duration::from_millis(300));
    one.ask("stop");
    served.join().unwrap();
    // Everything the other client heard, to the end of its connection: its
    // reader may still hold lines when the engine has stopped.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut said = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match other.lines.recv_timeout(left) {
            Ok(line) => said.push(line),
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("the connection did not end: {said:?}"),
        }
    }
    assert!(
        !said.iter().any(|l| l.contains("cannot be played")),
        "{said:?}"
    );
}

/// A sound the song plays whose file is not here is said as missing, to
/// everyone, once; its bytes are taken when a client has them, and it plays.
#[test]
fn a_sound_of_the_song_is_missing_until_its_bytes_come() {
    let scratch = Scratch::new("song-missing");
    let path = scratch.write(
        "p.oj",
        "node bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n",
    );
    let wav = oj::wav::bytes(&[0.5f32; 4_800], 1, 48_000).unwrap();
    let hex = oj::hash::hex(&oj::hash::of(&wav));
    scratch.write(
        "p.oj.song",
        &format!("node song song ppq=960\nnode bass track\nnode a audio sound=blob:{hex}:gone.wav\nnode c clip track=\"bass\" source=\"a\" at=0 len=960\n"),
    );
    let served = serve_here(&path);
    let mut one = Client::new(&path);
    let missing = [format!("missing blob:{hex}")];
    let deadline = Instant::now() + Duration::from_secs(10);
    while one.ask("missing").0 != missing {
        assert!(Instant::now() < deadline, "{:?}", one.ask("missing"));
        std::thread::sleep(Duration::from_millis(20));
    }
    let other = Client::new(&path);
    let text = oj_core::base64::encode(&wav);
    let (lines, ok) = one.ask(&format!("blob {hex} {} 0 {text}", wav.len()));
    assert!(ok, "{lines:?}");
    assert_eq!(one.ask("missing").0, [] as [String; 0]);
    // It is read now, and nothing is said against it.
    assert!(one.ask(&format!("song sound {hex}")).1);
    std::thread::sleep(Duration::from_millis(300));
    // Gone from the song and back again, and one more that nobody has.
    let lost = "e".repeat(64);
    assert!(
        one.ask(&format!("song node b audio sound=blob:{lost}:lost.wav"))
            .1
    );
    assert!(
        one.ask("song node d clip track=\"bass\" source=\"b\" at=960 len=960")
            .1
    );
    assert_eq!(other.until("missing "), format!("missing blob:{lost}"));
    // One that is no longer played is not looked for any more.
    assert!(one.ask("song del d").1);
    let deadline = Instant::now() + Duration::from_secs(10);
    while one.ask("missing").0 != [] as [String; 0] {
        assert!(Instant::now() < deadline, "{:?}", one.ask("missing"));
        std::thread::sleep(Duration::from_millis(20));
    }
    one.ask("stop");
    served.join().unwrap();
    let said: Vec<String> = other.lines.iter().collect();
    assert!(
        !said.iter().any(|l| l.contains("cannot be played")),
        "{said:?}"
    );
}

/// A patch with a transport at 120 BPM and two tracks, `a` and `b`, whose
/// recorded sound goes through a pan of its own into an output of its own,
/// as the page makes a track's strip: the track's `gain`, `pan` and `muted`
/// wired to them. `a` is heard in mono (through `audio.mono`) and `b` in
/// stereo.
const MIXED: &str = "node t ctl.transport bpm=120\n\
     node a timeline.track\nnode a-mono audio.mono\nnode a-pan audio.pan\nnode a-out audio.out\n\
     wire a.audio -> a-mono.audio\nwire a-mono.audio -> a-pan.audio\nwire a-pan.audio -> a-out.audio\n\
     wire a.gain -> a-out.volume\nwire a.muted -> a-out.mute\nwire a.pan -> a-pan.pan\n\
     node b timeline.track\nnode b-pan audio.pan\nnode b-out audio.out\n\
     wire b.audio -> b-pan.audio\nwire b-pan.audio -> b-out.audio\n\
     wire b.gain -> b-out.volume\nwire b.muted -> b-out.mute\nwire b.pan -> b-pan.pan\n";

/// A sound of a second, each sample `level`, kept as a WAV beside `patch`:
/// its `blob:` constant.
fn steady(patch: &Path, level: f32) -> String {
    let wav = oj::wav::bytes(&[level; 48_000], 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(patch), &wav).unwrap();
    format!("blob:{}:steady.wav", oj::hash::hex(&hash))
}

/// Render [`MIXED`] with track `a` playing a steady 0.5 and `b` a steady
/// 0.25 for two beats from the start, the tracks' inputs as `a` and `b`
/// say (`mute=1 gain=0.5` ...), and give the left and the right a beat in.
fn mixed(name: &str, a: &str, b: &str) -> (f32, f32) {
    let scratch = Scratch::new(name);
    let path = scratch.write("p.oj", MIXED);
    let (loud, soft) = (steady(&path, 0.5), steady(&path, 0.25));
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode a track {a}\nnode b track {b}\n\
             node sa audio sound={loud} frames=48000 rate=48000 channels=1\n\
             node sb audio sound={soft} frames=48000 rate=48000 channels=1\n\
             node ca clip track=\"a\" source=\"sa\" at=0 len=1920\n\
             node cb clip track=\"b\" source=\"sb\" at=0 len=1920\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.5, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    assert_eq!(done.channels, 2);
    (done.samples[2 * 24_000], done.samples[2 * 24_000 + 1])
}

fn near(got: (f32, f32), want: (f32, f32)) {
    let close = |a: f32, b: f32| (a - b).abs() < 1e-3;
    assert!(
        close(got.0, want.0) && close(got.1, want.1),
        "{got:?} is not {want:?}"
    );
}

#[test]
fn a_track_is_heard_at_its_gain_in_decibels() {
    // As they are, in the middle: each of them whole on both sides.
    near(mixed("mix-unity", "", ""), (0.75, 0.75));
    // -6 dB on a, +6 dB on b, as the mixer writes them.
    // 10^(-6/20) and 10^(6/20).
    let (minus6, plus6) = (0.501_187_2f32, 1.995_262_3f32);
    let got = mixed(
        "mix-db",
        &format!("gain={minus6}"),
        &format!("gain={plus6}"),
    );
    let want = 0.5 * minus6 + 0.25 * plus6;
    near(got, (want, want));
    // Silence at 0, and four times (+12 dB) at most.
    near(mixed("mix-zero", "gain=0", "gain=0"), (0.0, 0.0));
}

#[test]
fn a_track_is_whole_in_the_middle_and_pan_turns_the_other_side_down() {
    // A mono track: all on one side at either end, whole on both in the
    // middle. b is muted, so only a is heard.
    near(mixed("pan-left", "pan=-1", "mute=1"), (0.5, 0.0));
    near(mixed("pan-middle", "pan=0", "mute=1"), (0.5, 0.5));
    near(mixed("pan-right", "pan=1", "mute=1"), (0.0, 0.5));
    // Half way left: the sine of a sixteenth of a turn, over the middle's.
    let half = 0.541_196_1;
    near(mixed("pan-half", "pan=-0.5", "mute=1"), (0.5, 0.5 * half));
    // A stereo track goes the same way.
    near(mixed("balance-middle", "mute=1", "pan=0"), (0.25, 0.25));
    near(mixed("balance-left", "mute=1", "pan=-1"), (0.25, 0.0));
    near(mixed("balance-right", "mute=1", "pan=1"), (0.0, 0.25));
    near(
        mixed("balance-half", "mute=1", "pan=0.5"),
        (0.25 * half, 0.25),
    );
}

#[test]
fn mute_silences_a_track_and_solo_silences_the_others() {
    let a = (0.5, 0.5);
    let b = (0.25, 0.25);
    near(mixed("muted", "mute=1", "mute=1"), (0.0, 0.0));
    assert_eq!(mixed("muted-exact", "mute=1", "mute=1"), (0.0, 0.0));
    near(mixed("solo-b", "", "solo=1"), b);
    near(mixed("solo-a", "solo=1", ""), a);
    // Two soloed: both are heard.
    near(
        mixed("solo-both", "solo=1", "solo=1"),
        (a.0 + b.0, a.1 + b.1),
    );
    // Muted and soloed: the mute wins, and the other is still left out
    // because a track is soloed.
    near(mixed("mute-solo", "solo=1 mute=1", ""), (0.0, 0.0));
    near(mixed("mute-solo-other", "solo=1 mute=1", "solo=1"), b);
}

/// The largest step between two frames of one side of interleaved stereo.
fn largest_step(samples: &[f32], side: usize) -> f32 {
    let one: Vec<f32> = samples.iter().skip(side).step_by(2).copied().collect();
    one.windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0, f32::max)
}

/// The most of a sound that was cut that goes in one frame, as it dies away.
const DIES_AWAY: f32 = 1.0 / (0.0015 * RATE as f32);

#[test]
fn a_change_of_the_mix_while_it_plays_does_not_click() {
    let scratch = Scratch::new("mix-click");
    let path = scratch.write("p.oj", MIXED);
    let loaded = oj::parse(&path, MIXED, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let hash = [7u8; 32];
    let hex = oj::hash::hex(&hash);
    let song = |a: &str| {
        let text = format!(
            "node song song ppq=960\nnode a track {a}\nnode b track mute=1\n\
             node sa audio sound=blob:{hex}:s.wav frames=480000 rate=48000 channels=1\n\
             node ca clip track=\"a\" source=\"sa\" at=0 len=19200\n"
        );
        oj::timeline::Song::from_patch(&oj_core::Patch::parse(&text).unwrap())
    };
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.sandbox.timeline.set_song(song("pan=-1"));
    // A full-scale steady sound, the worst case for a step.
    player.sandbox.timeline.give_sound(
        hash,
        oj_timeline::conduct::Sound {
            samples: vec![1.0f32; 480_000].into(),
            channels: 1,
            rate: RATE as f32,
            attacks: Vec::new(),
        },
    );
    player.prime();
    let run = |player: &mut oj::play::Player, until: usize| {
        player.sandbox.output.clear();
        while player.done() < until {
            player.advance(oj::BLOCK, &mut |_, _| {});
        }
        std::mem::take(&mut player.sandbox.output)
    };
    let before = run(&mut player, 12_000);
    assert!(
        (before[before.len() - 2] - 1.0).abs() < 1e-3,
        "{}",
        before[before.len() - 2]
    );
    // The fader's pace: silence to full in 10 ms, at most this a frame.
    let pace = 1.0 / (0.01 * RATE as f32) + 1e-6;
    let mut last = before[before.len() - 2..].to_vec();
    let mut level = 1.0;
    let mut at = 12_000;
    for change in [
        "pan=-1 gain=0.25",
        "pan=1 gain=0.25",
        "pan=1 gain=4",
        "pan=1 gain=4 mute=1",
        "pan=1",
    ] {
        player.sandbox.timeline.set_song(song(change));
        at += 6_000;
        // From the last frame before the change on.
        let after = [last, run(&mut player, at)].concat();
        last = after[after.len() - 2..].to_vec();
        // A muted track's clips end there and begin where it is heard
        // again: that dies away, by a seventy-second of it a frame.
        let cut = match change.contains("mute") || change == "pan=1" {
            true => level * DIES_AWAY,
            false => 0.0,
        };
        level = last[0].max(last[1]).max(1.0);
        for side in 0..2 {
            let step = largest_step(&after, side);
            // At gain 4 the fader moves the same pace a frame, times the pan.
            assert!(
                step <= pace * 1.0001 + cut,
                "{change}: a step of {step} on side {side}"
            );
        }
    }
    // Where it ended: unmuted, at gain 1, on the right.
    let end = run(&mut player, at + 2_000);
    let last = &end[end.len() - 2..];
    assert!(
        last[0].abs() < 1e-3 && (last[1] - 1.0).abs() < 1e-3,
        "{last:?}"
    );
}

/// A patch whose track `b` plays a steady sound through an `audio.gain`,
/// `g`, at a gain of 0.5 when nothing moves it.
const GAINED: &str = "node t ctl.transport bpm=120\n\
     node g audio.gain gain=0.5\nnode b timeline.track\nnode out audio.out\n\
     wire b.audio -> g.audio\nwire g.audio -> out.audio\n";

/// Render [`GAINED`] for `seconds`, with `b` playing a steady 1 for a
/// second from the start, and `lane` (the inputs of an `automation` node
/// of track `b`) in the song.
fn gained(name: &str, lane: &str, seconds: f32) -> Vec<f32> {
    let scratch = Scratch::new(name);
    let path = scratch.write("p.oj", GAINED);
    let one = steady(&path, 1.0);
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode b track\n\
             node s audio sound={one} frames=48000 rate=48000 channels=1\n\
             node c clip track=\"b\" source=\"s\" at=0 len=1920\n\
             node lane automation track=\"b\" {lane}\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, seconds, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    // The track's sound is stereo: its left side.
    assert_eq!(done.channels, 2);
    done.samples.iter().step_by(2).copied().collect()
}

#[test]
fn a_lane_moves_a_value_input_on_the_first_frame_of_each_block() {
    // A straight line from 0.25 at tick 0 to 1 at tick 960, frame 24,000.
    let got = gained(
        "lane-linear",
        "target=\"g.gain\" interp=\"Linear\" points=\"0:0.25 960:1\"",
        0.75,
    );
    let close = |a: f32, b: f32| (a - b).abs() < 1e-6;
    assert!(close(got[0], 0.25), "{}", got[0]);
    assert!(close(got[24_000], 1.0), "{}", got[24_000]);
    // A value input holds one number a block (64 frames): each block has
    // the lane's value on its own first frame, exactly.
    for block in [1usize, 100, 187, 300, 374] {
        let frame = block * oj::BLOCK;
        let want = 0.25 + 0.75 * frame as f32 / 24_000.0;
        assert!(close(got[frame], want), "frame {frame}: {}", got[frame]);
        assert_eq!(got[frame + oj::BLOCK - 1], got[frame]);
    }
    assert!(close(got[30_000], 1.0));
    // A step: the old value up to its frame, the new one from it on.
    let got = gained(
        "lane-step",
        "target=\"g.gain\" points=\"0:0.1 960:0.8\"",
        0.75,
    );
    assert!(close(got[23_999], 0.1), "{}", got[23_999]);
    assert!(close(got[24_000], 0.8), "{}", got[24_000]);
}

#[test]
fn an_effect_is_heard_on_the_clips_that_go_through_it_alone() {
    let scratch = Scratch::new("clip-through");
    // A high pass, which leaves nothing of a steady sound.
    let patch = |on: &str| {
        GAINED.replace(
            "audio.gain gain=0.5",
            &format!("audio.filter mode=1 cutoff=2000 on={on}"),
        )
    };
    let render = |on: &str| -> Vec<f32> {
        let path = scratch.write("p.oj", &patch(on));
        let one = steady(&path, 1.0);
        scratch.write(
            "p.oj.song",
            &format!(
                "node song song ppq=960\nnode b track\n\
                 node s audio sound={one} frames=48000 rate=48000 channels=1\n\
                 node c clip track=\"b\" source=\"s\" at=0 len=960\n\
                 node d clip track=\"b\" source=\"s\" at=960 len=960 through=\"g gone\"\n\
                 node e clip track=\"b\" source=\"s\" at=1920 len=960\n"
            ),
        );
        let done = oj::render(&oj::load(&path, &[]).unwrap(), 1.4, RATE).unwrap();
        assert!(done.notes.is_empty(), "{:?}", done.notes);
        done.samples.iter().step_by(2).copied().collect()
    };
    let near = |got: &[f32], want: f32| got.iter().all(|s| (s - want).abs() < 1e-3);
    let got = render("0");
    assert!(near(&got[1_000..24_000], 1.0));
    assert!(near(&got[25_000..48_000], 0.0));
    assert!(near(&got[49_500..66_000], 1.0));
    let song = oj_timeline::song::read(
        "s",
        &std::fs::read_to_string(scratch.0.join("p.oj.song")).unwrap(),
    )
    .unwrap();
    let notes = |on: &str| {
        let loaded = oj::load(&scratch.write("p.oj", &patch(on)), &[]).unwrap();
        oj::timeline::lane_notes(&loaded.patch, &loaded.library.specs(), &song).join("\n")
    };
    assert_eq!(
        notes("0"),
        "note: clip d goes through gone, which is no effect of the patch"
    );
    assert!(notes("1").contains("`set g.on 0` leaves it to the clips"));
    // On in the patch, it is on for all of the track.
    let got = render("1");
    assert!(near(&got[1_000..24_000], 0.0) && near(&got[49_500..66_000], 0.0));
}

#[test]
fn an_off_lane_gives_the_input_back_to_the_patch() {
    // Off: the input holds what the patch sets, 0.5, all the way.
    let got = gained(
        "lane-off",
        "target=\"g.gain\" state=\"Off\" points=\"0:0.1 960:0.8\"",
        0.75,
    );
    assert!(got[..30_000].iter().all(|s| (s - 0.5).abs() < 1e-6));
    // A lane of an input that is wired is not heard: the wire wins.
    let scratch = Scratch::new("lane-wired");
    let path = scratch.write(
        "p.oj",
        &format!("{GAINED}node k ctl.scale low=0.3 high=0.3\nwire k.value -> g.gain\n"),
    );
    let one = steady(&path, 1.0);
    scratch.write(
        "p.oj.song",
        &format!(
            "node b track\nnode s audio sound={one} frames=48000 rate=48000 channels=1\n\
             node c clip track=\"b\" source=\"s\" at=0 len=1920\n\
             node lane automation track=\"b\" target=\"g.gain\" points=\"0:0.9\"\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 0.25, RATE).unwrap();
    assert!(
        done.samples[200..24_000]
            .iter()
            .all(|s| (s - 0.3).abs() < 1e-6),
        "{}",
        done.samples[200]
    );
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
        .arg("check")
        .arg(&path)
        .env("OJ_STORE", "")
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{text}");
    assert!(text.contains("1 lanes"), "{text}");
    assert!(
        text.contains("lane lane moves g.gain, which is wired: the wire wins"),
        "{text}"
    );
}

#[test]
fn a_lane_of_an_input_a_devices_knob_turns_is_heard_while_the_knob_rests() {
    // The knob gives 1 until a hand turns it, and no hand does in a render.
    let scratch = Scratch::new("lane-knob");
    let path = scratch.write(
        "p.oj",
        &format!("{GAINED}node m midi.in map=\"k1=74:0..1~1\"\nwire m.k1 -> g.gain\n"),
    );
    let one = steady(&path, 1.0);
    let song = |lane: &str| {
        format!(
            "node b track\nnode s audio sound={one} frames=48000 rate=48000 channels=1\n\
             node c clip track=\"b\" source=\"s\" at=0 len=1920\n{lane}"
        )
    };
    let render = |lane: &str| {
        scratch.write("p.oj.song", &song(lane));
        let loaded = oj::load(&path, &[]).unwrap();
        let song = oj_core::Patch::parse(&song(lane)).unwrap();
        let notes = oj::timeline::lane_notes(&loaded.patch, &loaded.library.specs(), &song);
        (
            notes,
            oj::render(&loaded, 0.25, RATE).unwrap().samples[20_000],
        )
    };
    let lane = "node lane automation track=\"b\" target=\"g.gain\" points=\"0:0.25\"\n";
    let heard = |lane: &str| {
        let (notes, sample) = render(lane);
        assert!(notes.is_empty(), "{notes:?}");
        sample
    };
    assert!((heard("") - 1.0).abs() < 1e-6);
    assert!((heard(lane) - 0.25).abs() < 1e-6);
    // Through what moves it by a tenth of its way, which ends at 4: around
    // where the knob is, and around the lane.
    let sway = "node by ctl.scale value=1 high=0.5\nnode sway ctl.sway depth=0.2\nwire by.value -> sway.by\nwire sway.move -> g.gain\n";
    let knob = "node m midi.in map=\"k1=74:0..1~1\"\nwire m.k1 -> sway.at\n";
    scratch.write("p.oj", &format!("{GAINED}{sway}{knob}"));
    assert!((heard("") - 1.4).abs() < 1e-5);
    assert!((heard(lane) - 0.65).abs() < 1e-5);
    // What is no hand holds it against the lane, there as on a wire of its own.
    let held = "node m ctl.scale value=1 high=0.5\nwire m.value -> sway.at\n";
    scratch.write("p.oj", &format!("{GAINED}{sway}{held}"));
    let (notes, sample) = render(lane);
    assert!((sample - 0.9).abs() < 1e-5, "{sample}");
    assert!(notes[0].contains("g.gain, which is wired"), "{notes:?}");
}

#[test]
fn a_song_bends_the_instrument_its_notes_come_to_and_leaves_it_in_tune() {
    // The notes go through a node that passes them on, into an instrument
    // made of a patch whose strips are a keyboard's.
    let scratch = Scratch::new("song-bends");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode k keys.in\nnode lead timeline.track\n\
         node only note.range\nnode synth instrument.synth room=0\nnode out audio.out\n\
         wire k.notes -> lead.input\nwire lead.notes -> only.notes\n\
         wire only.notes -> synth.notes\nwire k.bend -> synth.bend\n\
         wire k.wheel -> synth.wheel\nwire synth.audio -> out.audio\n",
    );
    // A second bent all the way up, two half tones, and a second as it is.
    let patch = std::fs::read_to_string(&path).unwrap();
    let render = |line: &str| {
        scratch.write(
            "p.oj.song",
            &format!(
                "node song song ppq=960\nnode lead track\nnode s midi {line}\n\
                 node n note of=\"s\" at=0 len=3840 key=57\n\
                 node c clip track=\"lead\" source=\"s\" at=0 len=3840\n"
            ),
        );
        let loaded = oj::load(&path, &[]).unwrap();
        oj::render(&loaded, 2.0, RATE).unwrap().samples
    };
    let (still, bent) = (render(""), render("bend=\"0:1 1919:1 1920:0\""));
    let left = |samples: &[f32], from: usize| -> Vec<f32> {
        samples[from * 2..(from + 24_000) * 2]
            .iter()
            .step_by(2)
            .copied()
            .collect()
    };
    // How alike a sound is to itself one round of a wave of `hz` later.
    let at = |samples: &[f32], hz: f64| {
        let later = (RATE as f64 / hz).round() as usize;
        let pairs = samples.iter().zip(&samples[later..]);
        let (same, all) = pairs.fold((0.0, 0.0), |(s, a), (x, y)| (s + x * y, a + x * x));
        same / all
    };
    let (a, b) = (220.0, 246.94);
    let (first, second) = (left(&bent, 12_000), left(&bent, 60_000));
    let up = |samples: &[f32]| at(samples, b) - at(samples, a);
    let still = left(&still, 12_000);
    assert!(up(&still) < -0.2, "{}", up(&still));
    assert!(up(&first) > 0.2, "{}", up(&first));
    assert!(up(&second) < -0.2, "{}", up(&second));
    // The same with two keyboards on it, whose strips are added up.
    let both = "node m midi.in\nnode both ctl.add\nwire k.bend -> both.a\n\
                wire m.bend -> both.b\nwire both.value -> synth.bend\n";
    let two = patch.replace("wire k.bend -> synth.bend\n", both);
    assert_ne!(two, patch);
    scratch.write("p.oj", &two);
    let first = left(&render("bend=\"0:1 1919:1 1920:0\""), 12_000);
    assert!(up(&first) > 0.2, "{}", up(&first));
}

#[test]
fn a_lane_of_an_input_that_something_moves_sets_what_it_moves_around() {
    // The movement stands still at a tenth of the gain's way, which ends at 4.
    let scratch = Scratch::new("lane-sway");
    let path = scratch.write(
        "p.oj",
        &format!("{GAINED}node m ctl.scale value=1 high=0.5\nnode sway ctl.sway depth=0.2\nwire m.value -> sway.by\nwire sway.move -> g.gain\n"),
    );
    let one = steady(&path, 1.0);
    let render = |lane: &str| {
        let song = format!(
            "node b track\nnode s audio sound={one} frames=48000 rate=48000 channels=1\n\
             node c clip track=\"b\" source=\"s\" at=0 len=1920\n{lane}"
        );
        scratch.write("p.oj.song", &song);
        let loaded = oj::load(&path, &[]).unwrap();
        let song = oj_core::Patch::parse(&song).unwrap();
        let notes = oj::timeline::lane_notes(&loaded.patch, &loaded.library.specs(), &song);
        assert!(notes.is_empty(), "{notes:?}");
        oj::render(&loaded, 0.25, RATE).unwrap().samples[10_000]
    };
    // It is set to 0.5, and 0.4 is added.
    assert!((render("") - 0.9).abs() < 1e-5);
    let lane = "node lane automation track=\"b\" target=\"g.gain\" points=\"0:0.25\"\n";
    assert!((render(lane) - 0.65).abs() < 1e-5);
}

#[test]
fn a_lane_of_a_tracks_gain_is_heard_in_decibels() {
    // From -60 dB (silence) up to 0 dB over the first beat, through the
    // track's strip: its output's fader follows, at its steady pace.
    let scratch = Scratch::new("lane-track-gain");
    let path = scratch.write("p.oj", MIXED);
    let one = steady(&path, 1.0);
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode a track\nnode b track\n\
             node s audio sound={one} frames=48000 rate=48000 channels=1\n\
             node cb clip track=\"b\" source=\"s\" at=0 len=1920\n\
             node lane automation track=\"b\" target=\"gain\" interp=\"Linear\" points=\"0:-60 960:0\"\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 0.75, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    let left = |frame: usize| done.samples[2 * frame];
    assert!(left(0).abs() < 1e-3, "{}", left(0));
    // Half way in decibels: -30 dB, 0.0316.
    assert!((left(12_000) - 0.031_6).abs() < 2e-3, "{}", left(12_000));
    assert!((left(30_000) - 1.0).abs() < 1e-3, "{}", left(30_000));
    // It only rises.
    assert!((1..24_000).all(|f| left(f) >= left(f - 1) - 1e-6));
}

/// The power of a sound's changes from one frame to the next: a brighter
/// sound, with more of its highs, has more.
fn brightness(samples: &[f32]) -> f32 {
    let steps = samples.windows(2).map(|w| (w[1] - w[0]) * (w[1] - w[0]));
    steps.sum::<f32>() / samples.len() as f32
}

#[test]
fn a_lane_sweeps_a_filter_and_the_render_hears_it() {
    let scratch = Scratch::new("lane-sweep");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode osc audio.saw freq=110 level=0.5\n\
         node lp audio.lowpass cutoff=20000\nnode out audio.out\n\
         wire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n",
    );
    // From 100 Hz to 8 kHz over two beats; no track node plays track `x`,
    // so the lane follows the patch's one transport.
    scratch.write(
        "p.oj.song",
        "node x track\nnode sweep automation track=\"x\" target=\"lp.cutoff\" interp=\"Linear\" points=\"0:100 1920:8000\"\n",
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.0, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    let dull = brightness(&done.samples[2_000..8_000]);
    let middle = brightness(&done.samples[22_000..28_000]);
    let bright = brightness(&done.samples[42_000..48_000]);
    assert!(dull * 4.0 < bright, "{dull} {middle} {bright}");
    assert!(dull < middle && middle < bright, "{dull} {middle} {bright}");
    // Without the lane, it is as bright all the way.
    scratch.write("p.oj.song", "node x track\n");
    let done = oj::render(&loaded, 1.0, RATE).unwrap();
    let a = brightness(&done.samples[2_000..8_000]);
    let b = brightness(&done.samples[42_000..48_000]);
    assert!((a - b).abs() < a * 0.2, "{a} {b}");
}

/// Two tracks on one bus: each through its own `audio.pan` and an
/// `audio.gain` its node's `level` drives, then together through an
/// `audio.mix` into one `audio.out`, which neither track's mix
/// touches. One channel leaves the bus, so a sample is a frame.
const BUSED: &str = "node t ctl.transport bpm=120\n\
     node a timeline.track\nnode a-mono audio.mono\nnode a-pan audio.pan\nnode a-gain audio.gain glide=0.01\n\
     node b timeline.track\nnode b-pan audio.pan\nnode b-gain audio.gain glide=0.01\n\
     node bus audio.mix\nnode bus-mono audio.mono\nnode out audio.out\n\
     wire a.audio -> a-mono.audio\nwire a-mono.audio -> a-pan.audio\nwire a-pan.audio -> a-gain.audio\n\
     wire a.pan -> a-pan.pan\nwire a.level -> a-gain.gain\n\
     wire b.audio -> b-pan.audio\nwire b-pan.audio -> b-gain.audio\n\
     wire b.pan -> b-pan.pan\nwire b.level -> b-gain.gain\n\
     wire a-gain.audio -> bus.a\nwire b-gain.audio -> bus.b\n\
     wire bus.audio -> bus-mono.audio\nwire bus-mono.audio -> out.audio\n";

/// Render [`BUSED`] with track `a` playing a steady 0.5 and `b` a steady
/// 0.25, as [`mixed`] renders [`MIXED`], and give the bus half a second in.
fn bused(name: &str, a: &str, b: &str) -> f32 {
    let scratch = Scratch::new(name);
    let path = scratch.write("p.oj", BUSED);
    let (loud, soft) = (steady(&path, 0.5), steady(&path, 0.25));
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode a track {a}\nnode b track {b}\n\
             node sa audio sound={loud} frames=48000 rate=48000 channels=1\n\
             node sb audio sound={soft} frames=48000 rate=48000 channels=1\n\
             node ca clip track=\"a\" source=\"sa\" at=0 len=1920\n\
             node cb clip track=\"b\" source=\"sb\" at=0 len=1920\n"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.5, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    assert_eq!(done.channels, 1);
    done.samples[24_000]
}

#[test]
fn tracks_on_one_bus_keep_their_own_mix() {
    let close = |got: f32, want: f32| assert!((got - want).abs() < 1e-3, "{got} is not {want}");
    // In the middle: a mono track and a stereo one, both whole.
    let (a, b) = (0.5, 0.25);
    close(bused("bus-unity", "", ""), a + b);
    // a at -6 dB: b is as it was. b at +6 dB: a is as it was.
    let (minus6, plus6) = (0.501_187_2f32, 1.995_262_3f32);
    close(
        bused("bus-a", &format!("gain={minus6}"), ""),
        a * minus6 + b,
    );
    close(bused("bus-b", "", &format!("gain={plus6}")), a + b * plus6);
    // a muted: only b. Both muted: silence, exactly.
    close(bused("bus-mute", "mute=1", ""), b);
    assert_eq!(bused("bus-mute-exact", "mute=1", "mute=1"), 0.0);
    // A solo on b leaves a out; both soloed, both heard; a mute wins.
    close(bused("bus-solo", "", "solo=1"), b);
    close(bused("bus-solo-both", "solo=1", "solo=1"), a + b);
    close(bused("bus-mute-solo", "solo=1 mute=1", "solo=1"), b);
}

#[test]
fn a_change_of_a_tracks_level_on_a_bus_does_not_click() {
    let scratch = Scratch::new("bus-click");
    let path = scratch.write("p.oj", BUSED);
    let loaded = oj::parse(&path, BUSED, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let hash = [9u8; 32];
    let hex = oj::hash::hex(&hash);
    let song = |a: &str| {
        let text = format!(
            "node song song ppq=960\nnode a track {a}\nnode b track mute=1\n\
             node sa audio sound=blob:{hex}:s.wav frames=480000 rate=48000 channels=1\n\
             node ca clip track=\"a\" source=\"sa\" at=0 len=19200\n"
        );
        oj::timeline::Song::from_patch(&oj_core::Patch::parse(&text).unwrap())
    };
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.sandbox.timeline.set_song(song(""));
    // A full-scale steady sound, the worst case for a step.
    player.sandbox.timeline.give_sound(
        hash,
        oj_timeline::conduct::Sound {
            samples: vec![1.0f32; 480_000].into(),
            channels: 1,
            rate: RATE as f32,
            attacks: Vec::new(),
        },
    );
    player.prime();
    let run = |player: &mut oj::play::Player, until: usize| {
        player.sandbox.output.clear();
        while player.done() < until {
            player.advance(oj::BLOCK, &mut |_, _| {});
        }
        std::mem::take(&mut player.sandbox.output)
    };
    // The bus is one channel: the output is one sample a frame (see
    // `tracks_on_one_bus_keep_their_own_mix`).
    let before = run(&mut player, 12_000);
    let level = before[before.len() - 1];
    assert!(level > 0.5, "{level}");
    // The gain stage's pace: silence to 1 in 10 ms, at most this a frame,
    // times the level the sound comes to it at.
    let pace = level / (0.01 * RATE as f32);
    let mut last = level;
    let mut at = 12_000;
    for change in ["gain=0.25", "gain=4", "gain=4 mute=1", ""] {
        player.sandbox.timeline.set_song(song(change));
        at += 12_000;
        // From the last frame before the change on. A muted track's clips
        // end there and begin where it is heard again: that dies away.
        let after = [vec![last], run(&mut player, at)].concat();
        let cut = match change.contains("mute") || change.is_empty() {
            true => last.max(level) * DIES_AWAY,
            false => 0.0,
        };
        last = after[after.len() - 1];
        let step = after
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(step <= pace * 1.0001 + cut, "{change}: a step of {step}");
    }
    // Where it ended: as it began.
    let end = run(&mut player, at + 2_000);
    let last = end[end.len() - 1];
    assert!((last - level).abs() < 1e-3, "{last}");
}

/// Render [`BUSED`] as [`bused`] does, with both tracks at their song's mix
/// and `lanes` (whole `automation` nodes) in the song: the bus's sound.
fn bused_lanes(name: &str, lanes: &str) -> Vec<f32> {
    let scratch = Scratch::new(name);
    let path = scratch.write("p.oj", BUSED);
    let (loud, soft) = (steady(&path, 0.5), steady(&path, 0.25));
    scratch.write(
        "p.oj.song",
        &format!(
            "node song song ppq=960\nnode a track\nnode b track\n\
             node sa audio sound={loud} frames=48000 rate=48000 channels=1\n\
             node sb audio sound={soft} frames=48000 rate=48000 channels=1\n\
             node ca clip track=\"a\" source=\"sa\" at=0 len=1920\n\
             node cb clip track=\"b\" source=\"sb\" at=0 len=1920\n{lanes}"
        ),
    );
    let loaded = oj::load(&path, &[]).unwrap();
    let done = oj::render(&loaded, 1.0, RATE).unwrap();
    assert!(done.notes.is_empty(), "{:?}", done.notes);
    assert_eq!(done.channels, 1);
    done.samples
}

#[test]
fn a_lane_of_a_tracks_gain_moves_its_strip_on_a_bus_and_the_strip_does_not_fight_it() {
    let close = |got: f32, want: f32| assert!((got - want).abs() < 1e-3, "{got} is not {want}");
    let (a, b) = (0.5, 0.25);
    let minus6 = 0.501_187_2f32;
    // A lane of a's gain: -6 dB, then 0 dB from beat 1 (frame 24,000). It
    // moves the track node's `gain`, so its `level`, which the strip's
    // `audio.gain` follows at its own pace: b stays as it was.
    let got = bused_lanes(
        "bus-lane",
        "node l automation track=\"a\" target=\"gain\" points=\"0:-6 960:0\"\n",
    );
    close(got[12_000], a * minus6 + b);
    close(got[23_999], a * minus6 + b);
    // The step glides over 10 ms (480 frames), as a fader does, then holds.
    assert!(
        got[24_100] > a * minus6 + b + 1e-3 && got[24_100] < a + b - 1e-3,
        "{}",
        got[24_100]
    );
    close(got[25_000], a + b);
    // A lane of the strip's own gain input is not heard: the track's
    // `level` is wired to it, and a wire wins. Only the track's mix moves it.
    let got = bused_lanes(
        "bus-lane-wired",
        "node l automation track=\"a\" target=\"a-gain.gain\" points=\"0:0\"\n",
    );
    close(got[12_000], a + b);
    // Both: the track's lane is heard, the wired one is not.
    let got = bused_lanes(
        "bus-lane-both",
        "node l automation track=\"a\" target=\"gain\" points=\"0:-6\"\n\
         node m automation track=\"a\" target=\"a-gain.gain\" points=\"0:4\"\n",
    );
    close(got[12_000], a * minus6 + b);
    // A lane of a's pan moves its strip's pan: hard right puts all of a's
    // 0.5 on the right and none on the left, and the one-channel bus hears
    // the mean of the two sides, so a gives 0.25 where it gave 0.354 in the
    // middle; b is as it was.
    let got = bused_lanes(
        "bus-lane-pan",
        "node l automation track=\"a\" target=\"pan\" points=\"0:1\"\n",
    );
    close(got[12_000], 0.5 / 2.0 + b);
}

/// A patch whose track `b` plays a steady 1 through `g`, a group in a group:
/// its `loud` leads to the `gain` of the group inside, and that to two gain
/// stages one after the other, so the output is `loud` squared.
fn grouped(scratch: &Scratch) -> PathBuf {
    let kinds = [
        (
            "group.1",
            "in audio stream audio -> a.audio\n\
             in gain value number default=0.5 min=0 max=4 -> a.gain b.gain\n\
             out audio stream audio <- b.audio\n",
            "node a audio.gain\nnode b audio.gain\nwire a.audio -> b.audio\n",
        ),
        (
            "group.2",
            "in audio stream audio -> in.audio\n\
             in loud value number default=0.5 min=0 max=4 -> in.gain\n\
             out audio stream audio <- in.audio\n",
            "node in group.1\n",
        ),
    ];
    for (id, ports, patch) in kinds {
        std::fs::create_dir_all(scratch.0.join("kinds").join(id)).unwrap();
        scratch.write(
            &format!("kinds/{id}/kind.oj"),
            &format!("kind {id}\n{ports}"),
        );
        scratch.write(&format!("kinds/{id}/patch.oj"), patch);
        scratch.write(&format!("kinds/{id}/README.md"), &format!("# {id}\n"));
    }
    scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode g group.2 loud=0.4\nnode b timeline.track\n\
         node out audio.out\nwire t.beat -> b.clock\n\
         wire b.audio -> g.audio\nwire g.audio -> out.audio\n",
    )
}

/// The song of [`grouped`]: a second of a steady 1 on `b`, and `lane`.
fn grouped_song(one: &str, lane: &str) -> String {
    format!(
        "node song song ppq=960\nnode b track\n\
         node s audio sound={one} frames=48000 rate=48000 channels=1\n\
         node c clip track=\"b\" source=\"s\" at=0 len=1920\n{lane}"
    )
}

const LOUD_FALLS: &str =
    "node lane automation track=\"b\" target=\"g.loud\" interp=\"Linear\" points=\"0:1 960:0\"\n";

#[test]
fn a_lane_of_an_input_of_a_group_moves_every_input_inside_it_leads_to() {
    let scratch = Scratch::new("lane-group");
    let path = grouped(&scratch);
    let one = steady(&path, 1.0);
    let render = |lane: &str| -> Vec<f32> {
        scratch.write("p.oj.song", &grouped_song(&one, lane));
        let done = oj::render(&oj::load(&path, &[]).unwrap(), 0.6, RATE).unwrap();
        assert!(done.notes.is_empty(), "{:?}", done.notes);
        done.samples.iter().step_by(2).copied().collect()
    };
    let check = || {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("check")
            .arg(&path)
            .env("OJ_STORE", "")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned();
        assert!(output.status.success(), "{text}");
        text
    };
    // With no lane, and with one that is off: what the patch sets, 0.4.
    let close = |got: f32, want: f32| assert!((got - want).abs() < 1e-5, "{got} is not {want}");
    for lane in ["", &LOUD_FALLS.replace("interp", "state=\"Off\" interp")] {
        let got = render(lane);
        close(got[0], 0.16);
        close(got[28_000], 0.16);
    }
    // From 1 to 0 over the first beat, 24,000 frames: both stages follow it,
    // each block with the value of its first frame.
    let got = render(LOUD_FALLS);
    for block in [0usize, 1, 100, 187, 300, 374] {
        let frame = block * oj::BLOCK;
        let loud = 1.0 - frame as f32 / 24_000.0;
        close(got[frame], loud * loud);
        assert_eq!(got[frame + oj::BLOCK - 1], got[frame]);
    }
    close(got[24_064], 0.0);
    let text = check();
    assert!(
        text.contains("1 lanes") && !text.contains("lane lane"),
        "{text}"
    );
    // A wire into the group's input wins over the lane, as of any input.
    let patch = std::fs::read_to_string(&path).unwrap();
    scratch.write(
        "p.oj",
        &format!("{patch}node k ctl.scale low=0.3 high=0.3\nwire k.value -> g.loud\n"),
    );
    close(render(LOUD_FALLS)[12_000], 0.09);
    let text = check();
    assert!(
        text.contains("lane lane moves g.loud, which is wired: the wire wins"),
        "{text}"
    );
    // An input the group does not have moves nothing, and is said.
    scratch.write("p.oj", &patch);
    close(
        render(&LOUD_FALLS.replace("g.loud", "g.soft"))[12_000],
        0.16,
    );
    let text = check();
    assert!(
        text.contains("lane lane moves g.soft, which is no number value input of the patch"),
        "{text}"
    );
}

#[test]
fn a_lane_of_an_input_of_a_group_sets_what_something_moves_it_around() {
    let scratch = Scratch::new("lane-group-sway");
    let path = grouped(&scratch);
    let one = steady(&path, 1.0);
    // The movement stands still at a tenth of the way of `loud`, which ends at 4.
    let patch = std::fs::read_to_string(&path).unwrap();
    scratch.write(
        "p.oj",
        &format!("{patch}node m ctl.scale value=1 high=0.5\nnode sway ctl.sway depth=0.2\nwire m.value -> sway.by\nwire sway.move -> g.loud\n"),
    );
    let render = |lane: &str| {
        scratch.write("p.oj.song", &grouped_song(&one, lane));
        let done = oj::render(&oj::load(&path, &[]).unwrap(), 0.25, RATE).unwrap();
        assert!(done.notes.is_empty(), "{:?}", done.notes);
        done.samples[10_000]
    };
    let close = |got: f32, loud: f32| assert!((got - loud * loud).abs() < 1e-5, "{got}");
    close(render(""), 0.8);
    let lane = "node lane automation track=\"b\" target=\"g.loud\" points=\"0:0.25\"\n";
    close(render(lane), 0.65);
}

#[test]
fn a_lane_of_a_group_taken_away_while_it_plays_gives_its_inputs_back() {
    let scratch = Scratch::new("lane-group-gone");
    let path = grouped(&scratch);
    let one = steady(&path, 1.0);
    scratch.write("p.oj.song", &grouped_song(&one, ""));
    let loaded = oj::load(&path, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let song = |lane: &str| {
        let text = grouped_song(&one, lane);
        oj::timeline::Song::from_patch(&oj_core::Patch::parse(&text).unwrap())
    };
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    player.sandbox.set_song(song(""));
    let hash = player.sandbox.timeline.sounds_wanted()[0];
    let sound = oj_timeline::conduct::Sound {
        samples: vec![1.0f32; 48_000].into(),
        channels: 1,
        rate: RATE as f32,
        attacks: Vec::new(),
    };
    player.sandbox.timeline.give_sound(hash, sound);
    player.prime();
    let mut level = |lane: &str| {
        player.sandbox.set_song(song(lane));
        player.sandbox.output.clear();
        for _ in 0..4 {
            player.advance(oj::BLOCK, &mut |_, _| {});
        }
        *player.sandbox.output.last().unwrap()
    };
    let steady_lane = LOUD_FALLS.replace("960:0", "960:1");
    for (lane, want) in [
        ("", 0.16),
        (&*steady_lane, 1.0),
        ("", 0.16),
        (&*steady_lane, 1.0),
    ] {
        let got = level(lane);
        assert!((got - want).abs() < 1e-5, "{lane:?}: {got} is not {want}");
    }
}

#[test]
fn a_lane_turns_a_recorded_piano_down() {
    // The piano that ships is made of a patch: its `level` is the player's.
    let scratch = Scratch::new("lane-piano");
    let path = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode b timeline.track\nnode piano instrument.piano\n\
         node out audio.out\nwire t.beat -> b.clock\nwire b.notes -> piano.notes\n\
         wire piano.audio -> out.audio\n",
    );
    let render = |lane: &str| {
        let song = format!(
            "node song song ppq=960\nnode b track\nnode m midi len=3840\n\
             node m.n1 note of=\"m\" at=0 len=3840 key=60 vel=100\n\
             node c clip track=\"b\" source=\"m\" at=0 len=3840\n{lane}"
        );
        scratch.write("p.oj.song", &song);
        let done = oj::render(&oj::load(&path, &[]).unwrap(), 1.5, RATE).unwrap();
        assert!(done.notes.is_empty(), "{:?}", done.notes);
        done.samples
    };
    // How loud a tenth of a second from `at` seconds on is.
    let loud = |samples: &[f32], at: f32| {
        let from = (at * RATE as f32) as usize * 2;
        let part = &samples[from..from + RATE as usize / 5];
        (part.iter().map(|s| s * s).sum::<f32>() / part.len() as f32).sqrt()
    };
    let plain = render("");
    let falls = render(
        "node lane automation track=\"b\" target=\"piano.level\" interp=\"Linear\" \
         points=\"0:1 1920:0\"\n",
    );
    // From 1 to 0 over the first second, and nothing after it but the room's
    // tail, against the same note with no lane.
    let kept = |at: f32| loud(&falls, at) / loud(&plain, at);
    for (at, least, most) in [
        (0.0, 0.9, 1.0),
        (0.45, 0.45, 0.55),
        (0.7, 0.2, 0.3),
        (1.3, 0.0, 0.02),
    ] {
        let kept = kept(at);
        assert!((least..=most).contains(&kept), "at {at} s: {kept}");
    }
}
