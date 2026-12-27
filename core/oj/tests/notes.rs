//! Notes played live into a served patch: from a client with `note` lines,
//! and from MIDI devices, here virtual ones. The sound is taken by the null
//! device, so none of this needs a sound card or a controller.

mod quiet;

use oj::notes::{Play, To};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const RATE: u64 = 48_000;
/// A patch played from `keys`, with a voice that ends soon after its key
/// comes up.
const PLAYED: &str = "node keys keys.in\nnode synth audio.poly release=0.01 attack=0.001\n\
                      node out audio.out\nwire keys.notes -> synth.notes\n\
                      wire synth.audio -> out.audio\n";

fn oj(args: &[&str]) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .output()
        .expect("oj runs");
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    (output.status.success(), text)
}

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-notes-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, path: &str, text: &str) -> String {
        let full = self.0.join(path);
        std::fs::write(&full, text).unwrap();
        full.display().to_string()
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Wait for the engine to say that it listens. Its socket file is there
/// before it listens (a socket is bound, then listened on), so the file
/// is not enough.
fn wait_for(listening: &Receiver<()>) {
    listening
        .recv_timeout(Duration::from_secs(60))
        .expect("the engine listens within a minute");
}

/// An `oj serve` that is ended when the test is.
struct Serving(Child);

impl Serving {
    fn start(patch: &str, more: &[&str]) -> Serving {
        let mut child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch])
            .args(more)
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("oj serve starts");
        // `oj serve` says `serving <patch> at <where>` once it listens. Its
        // output is read to the end, so that it never waits to write.
        let out = child.stdout.take().expect("its output is piped");
        let (said, listening) = mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(out).lines() {
                let Ok(line) = line else { return };
                if line.starts_with("serving ") {
                    let _ = said.send(());
                }
            }
        });
        let serving = Serving(child);
        wait_for(&listening);
        serving
    }

    fn stop(mut self, patch: &str) {
        let (ok, said) = oj(&["tell", patch, "stop"]);
        assert!(ok, "{said}");
        let asked = Instant::now();
        while self.0.try_wait().unwrap().is_none() {
            assert!(asked.elapsed() < Duration::from_secs(10), "it did not end");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A conversation with an engine that stays open, with its lines read on a
/// thread so that a test never hangs on one that does not come.
struct Client {
    lines: Receiver<String>,
    write: Box<dyn Write + Send>,
}

impl Client {
    fn new(patch: &str) -> Client {
        let (mut read, write) = oj::serve::connect(Path::new(patch)).unwrap();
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

    fn send(&mut self, text: &str) {
        self.write.write_all(text.as_bytes()).unwrap();
        self.write.flush().unwrap();
    }

    /// The next line, or a failed test after ten seconds.
    fn next(&self) -> String {
        self.lines
            .recv_timeout(Duration::from_secs(10))
            .expect("the engine answers")
    }

    /// Say one request and gather its answer up to `ok` or `refused`. Lines
    /// said to everyone in between are left out.
    fn ask(&mut self, line: &str) -> (bool, Vec<String>) {
        self.send(&format!("{line}\n"));
        let mut answer = Vec::new();
        loop {
            match self.next() {
                ok if ok == "ok" => return (true, answer),
                no if no == "refused" => return (false, answer),
                said if said.starts_with("played ") || said.starts_with("midi opened ") => {}
                said if said.starts_with("midi closed ") => {}
                said if said.starts_with("midi here ") => {}
                said if said.starts_with("problem ") => {}
                // Said to everyone at most once a second when the card was
                // given silence: the test that cares asks `audio`.
                said if said.starts_with("underrun ") => {}
                // A watched port says what it holds whenever it changes.
                said if said.starts_with("value ") && !line.starts_with("watch ") => {}
                line => answer.push(line),
            }
        }
    }

    /// The first word after `name=` in the answer to `request`.
    fn count(&mut self, request: &str, name: &str) -> String {
        let (ok, lines) = self.ask(request);
        assert!(ok, "{lines:?}");
        let word = lines[0]
            .split_whitespace()
            .find_map(|w| w.strip_prefix(&format!("{name}=")));
        word.unwrap_or_else(|| panic!("no {name} in {lines:?}"))
            .trim_matches('"')
            .to_string()
    }

    /// The frame of the patch heard now.
    fn now(&mut self) -> u64 {
        let (ok, lines) = self.ask("time");
        assert!(ok, "{lines:?}");
        lines[0].split_whitespace().nth(1).unwrap().parse().unwrap()
    }

    /// What an output holds, as a `watch` answers it.
    fn value(&mut self, port: &str) -> f32 {
        let (ok, lines) = self.ask(&format!("watch {port}"));
        assert!(ok, "{lines:?}");
        lines[0].rsplit(' ').next().unwrap().parse().unwrap()
    }
}

/// The left channel of a WAV the null device kept.
fn left(path: &str) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap();
    assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 2);
    let samples: Vec<f32> = bytes[44..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    samples.iter().step_by(2).copied().collect()
}

/// What the patch gives when these notes are put in for `keys` before it
/// runs: the same engine, offline.
fn expected(patch: &str, notes: &[(u64, Play)], frames: usize) -> Vec<f32> {
    let loaded = oj::load(Path::new(patch), &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, RATE as u32).unwrap();
    for (frame, play) in notes {
        let to = To::Node("keys".into());
        player.sandbox.notes.put(*frame, to, *play).unwrap();
    }
    player.prime();
    let mut out = Vec::new();
    while player.done() < frames {
        player.advance(oj::BLOCK, &mut |_, _| {});
        out.append(&mut player.sandbox.output);
    }
    out.iter().map(|s| oj::sound::clip(*s)).collect()
}

/// Plays `patch` with key 60 of `keys` down, on row 1 of the computer's
/// keyboard, then swaps in `then` with the key still down, and gives what is
/// heard from a tenth of a second after that.
fn held_then(patch: &str, then: &str) -> Vec<f32> {
    let compile = |text: &str| {
        let loaded = oj::parse(Path::new("p.oj"), text, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        (program, loaded.library)
    };
    let (program, library) = compile(patch);
    let mut player = oj::play::Player::new(program, &library, RATE as u32).unwrap();
    let to = To::Node("keys".into());
    let notes = &mut player.sandbox.notes;
    notes
        .put_row(100, to, Play::On(0, 60, 1.0), 1, false)
        .unwrap();
    player.prime();
    let run = |player: &mut oj::play::Player, until: usize| {
        player.sandbox.output.clear();
        while player.done() < until {
            player.advance(oj::BLOCK, &mut |_, _| {});
        }
        std::mem::take(&mut player.sandbox.output)
    };
    let before = run(&mut player, 9_600);
    assert!(before.iter().any(|s| *s != 0.0), "the key is heard");
    let (program, library) = compile(then);
    player.swap(program, &library).unwrap();
    run(&mut player, 14_400);
    run(&mut player, 24_000)
}

#[test]
fn a_key_held_down_is_let_go_where_its_cable_is_pulled_and_sounds_on_where_it_stays() {
    let silent = |s: &[f32]| s.iter().all(|s| *s == 0.0);
    let track = "node keys keys.in\nnode bass timeline.track\n\
                 node synth audio.poly release=0.01 attack=0.001\nnode out audio.out\n\
                 wire keys.notes -> bass.input\nwire bass.notes -> synth.notes\n\
                 wire synth.audio -> out.audio\n";
    for (patch, taken) in [
        (PLAYED, &["wire keys.notes -> synth.notes\n"][..]),
        // The keyboard is taken away, and its cable with it.
        (
            PLAYED,
            &["node keys keys.in\n", "wire keys.notes -> synth.notes\n"][..],
        ),
        (ROW_ONE, &["wire keys.row1 -> synth.notes\n"][..]),
        // Through a track, its cable in and its cable out.
        (track, &["wire keys.notes -> bass.input\n"][..]),
        (track, &["wire bass.notes -> synth.notes\n"][..]),
    ] {
        let then = taken.iter().fold(patch.to_string(), |text, line| {
            assert!(text.contains(line), "{line}");
            text.replace(line, "")
        });
        assert!(silent(&held_then(patch, &then)), "without {taken:?}");
        let more = format!("{patch}node other audio.poly\n");
        assert!(!silent(&held_then(patch, &more)), "{patch}");
    }
}

/// A patch whose voice hears only the first row of the computer's keyboard.
const ROW_ONE: &str = "node keys keys.in\nnode synth audio.poly release=0.01 attack=0.001\n\
                       node out audio.out\nwire keys.row1 -> synth.notes\n\
                       wire synth.audio -> out.audio\n";

/// What a patch gives for notes put in for `keys` on rows (0 for none).
fn rendered(patch: &str, notes: &[(u64, Play, u8)], frames: usize) -> Vec<f32> {
    let loaded = oj::load(Path::new(patch), &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, RATE as u32).unwrap();
    for (frame, play, row) in notes {
        let to = To::Node("keys".into());
        let notes = &mut player.sandbox.notes;
        notes.put_row(*frame, to, *play, *row, false).unwrap();
    }
    // The song beside it, if any, which its `timeline.track` nodes play.
    let (song, problems) = oj::timeline::load_file(Path::new(patch));
    assert!(problems.is_empty(), "{problems:?}");
    player
        .sandbox
        .set_song(oj::timeline::Song::from_patch(&song));
    player.prime();
    let mut out = Vec::new();
    while player.done() < frames {
        player.advance(oj::BLOCK, &mut |_, _| {});
        out.append(&mut player.sandbox.output);
    }
    // The first channel, a sample a frame.
    let channels = player.sandbox.channels.max(1);
    out.into_iter().step_by(channels).take(frames).collect()
}

#[test]
fn a_row_output_gives_the_notes_of_its_row_alone_and_notes_gives_them_all() {
    let scratch = Scratch::new("rows");
    let rows = scratch.write("rows.oj", ROW_ONE);
    let all = scratch.write("all.oj", PLAYED);
    let frames = 24_000;
    let silent = |s: &[f32]| s.iter().all(|s| *s == 0.0);
    // A key of row 1, let go without saying its row: row1 gives both, as
    // `notes` does, sample for sample.
    let one = [(100, Play::On(0, 60, 1.0), 1), (4_900, Play::Off(0, 60), 0)];
    let heard = rendered(&rows, &one, frames);
    assert!(!silent(&heard[..9_000]), "row 1 is heard on row1");
    assert!(silent(&heard[9_000..]), "its key-up reaches row1 too");
    assert_eq!(heard, rendered(&all, &one, frames));
    // A key of row 2 is not on row1, and is on notes.
    let two = [(100, Play::On(0, 64, 1.0), 2), (4_900, Play::Off(0, 64), 2)];
    assert!(
        silent(&rendered(&rows, &two, frames)),
        "row 2 is not on row1"
    );
    assert!(!silent(&rendered(&all, &two, frames)));
    // The rows change nothing on notes: the same notes with no rows.
    let plain: Vec<_> = two.iter().map(|(f, p, _)| (*f, *p, 0)).collect();
    assert_eq!(rendered(&all, &two, frames), rendered(&all, &plain, frames));
    // A key-up said for another row leaves row 1's key down: one for none,
    // or for its own row, lets it go.
    let other = [
        (100, Play::On(0, 60, 1.0), 1),
        (2_000, Play::Off(0, 60), 2),
        (12_000, Play::Off(0, 60), 1),
    ];
    let heard = rendered(&rows, &other, frames);
    assert!(
        !silent(&heard[6_000..12_000]),
        "row 2's key-up is not row 1's"
    );
    assert!(silent(&heard[15_000..]), "row 1's own key-up ends it");
    // Letting go of everything lets go of the rows.
    let all_off = [(100, Play::On(0, 60, 1.0), 1), (4_900, Play::Release, 0)];
    assert!(silent(&rendered(&rows, &all_off, frames)[9_000..]));
}

#[test]
fn a_key_two_rows_hold_into_a_track_ends_on_its_instrument_when_both_let_go() {
    let scratch = Scratch::new("rowstrack");
    let patch = scratch.write(
        "track.oj",
        "node keys keys.in\nnode bass timeline.track\n\
         node synth audio.poly release=0.01 attack=0.001\nnode out audio.out\n\
         wire keys.notes -> bass.input\nwire bass.notes -> synth.notes\n\
         wire synth.audio -> out.audio\n",
    );
    scratch.write(
        "track.oj.song",
        "node song song ppq=960\nnode bass track name=\"Bass\"\n",
    );
    let silent = |s: &[f32]| s.iter().all(|s| *s == 0.0);
    // One key down on row 1 and row 2, let go on each: the track's
    // instrument hears it begin, and end once both rows let go.
    let both = [
        (100, Play::On(0, 60, 1.0), 1),
        (200, Play::On(0, 60, 1.0), 2),
        (2_000, Play::Off(0, 60), 1),
        (4_000, Play::Off(0, 60), 2),
    ];
    let heard = rendered(&patch, &both, 24_000);
    assert!(!silent(&heard[..4_000]), "the key is heard");
    assert!(silent(&heard[9_000..]), "it ends when both rows let go");
    // And a key played after it begins and ends as one does.
    let mut then = both.to_vec();
    then.extend([
        (12_000, Play::On(0, 64, 1.0), 1),
        (14_000, Play::Off(0, 64), 1),
    ]);
    let heard = rendered(&patch, &then, 36_000);
    assert!(!silent(&heard[12_000..14_000]), "the next key is heard");
    assert!(silent(&heard[19_000..]), "and ends");
}

#[test]
fn a_note_is_heard_on_its_frame_its_off_ends_it_and_nothing_is_written() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("frame");
    let patch = scratch.write("p.oj", PLAYED);
    let capture = scratch.path("heard.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            "100",
            "--capture",
            &capture,
        ],
    );
    let mut client = Client::new(&patch);
    // A frame half a second ahead, which no block has reached yet.
    let on = client.now() + RATE / 2 + 17;
    let off = on + 4_800 + 5;
    let (ok, said) = client.ask(&format!("note keys on 69 1 at={on}"));
    assert!(ok && said.is_empty(), "{said:?}");
    let (ok, said) = client.ask(&format!("note keys off 69 at={off}"));
    assert!(ok, "{said:?}");
    let waited = Instant::now();
    loop {
        let now = client.now();
        if now >= off + RATE / 2 {
            break;
        }
        assert!(
            waited.elapsed() < Duration::from_secs(30),
            "the engine stopped at frame {now}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(client.count("notes", "late"), "0");
    assert_eq!(client.count("audio", "underruns"), "0");
    drop(client);
    serving.stop(&patch);

    // The patch file is as it was: playing is not editing.
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), PLAYED);
    assert!(!Path::new(&format!("{patch}.log")).exists());

    let heard = left(&capture);
    let notes = [(on, Play::On(0, 69, 1.0)), (off, Play::Off(0, 69))];
    let want = expected(&patch, &notes, heard.len());
    let (on, off) = (on as usize, off as usize);
    assert!(
        heard[..on].iter().all(|s| *s == 0.0),
        "silent before its frame"
    );
    assert!(heard[on] != 0.0, "it starts on its frame");
    for (i, (got, want)) in heard.iter().zip(&want).enumerate() {
        assert!(
            (got - want).abs() < 1e-6,
            "frame {i}: heard {got}, expected {want}"
        );
    }
    // The release is 10 ms: well within 50 ms of its off the voice is
    // silent, exactly, and stays so.
    let after = off + RATE as usize / 20;
    assert!(heard[off..after].iter().any(|s| *s != 0.0));
    assert!(
        heard[after..].iter().all(|s| *s == 0.0),
        "the note-off ends it"
    );
}

#[test]
fn a_burst_of_a_thousand_notes_is_all_taken_without_an_underrun() {
    // It counts underruns, and the servers of the other tests that time the
    // sound take the cores its engine needs: it waits for them, and they
    // for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("burst");
    let patch = scratch.write("p.oj", PLAYED);
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    let mut client = Client::new(&patch);
    let mut burst = String::new();
    for i in 0..500 {
        let key = 36 + i % 48;
        burst.push_str(&format!("note keys on {key} 0.5\nnote keys off {key}\n"));
    }
    let sent = Instant::now();
    client.send(&burst);
    for _ in 0..1000 {
        assert_eq!(client.next(), "ok");
    }
    let answered = sent.elapsed();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(client.count("notes", "taken"), "1000");
    assert_eq!(client.count("notes", "waiting"), "0");
    assert_eq!(client.count("audio", "underruns"), "0");
    println!("1000 notes answered in {answered:?}");
    drop(client);
    serving.stop(&patch);
}

#[test]
fn channels_and_controllers_are_filtered_and_named_nodes_only_are_played() {
    let scratch = Scratch::new("filters");
    let patch = scratch.write(
        "p.oj",
        "node m midi.in channel=2 cc=74\nnode k keys.in\nnode lfo ctl.lfo\n",
    );
    let serving = Serving::start(&patch, &[]);
    let mut client = Client::new(&patch);
    let other = Client::new(&patch);
    for (line, ok) in [
        // Channel 1 is not heard by a node that takes channel 2.
        ("note m midi b0 4a 7f", true),
        ("note m midi b1 4a 40", true),
        ("note m cc 1 1 channel=2", true),
        ("note m bend -1 channel=2", true),
        ("note m cc 64 1 channel=2", true),
        ("note m cc 64 1 channel=3", true),
        ("note k on 60", true),
        ("note nobody on 60", false),
        ("note lfo on 60", false),
        ("note k on 300", false),
    ] {
        let (answered, said) = client.ask(line);
        assert_eq!(answered, ok, "{line}: {said:?}");
    }
    // Another client hears what was played, the sustain pedal, which holds it,
    // and what bends it, but not the other controllers. What the engine says to everyone
    // about its MIDI devices may come first.
    for played in [
        "played m cc 1 1 channel=2",
        "played m bend -1 channel=2",
        "played m cc 64 1 channel=2",
        "played m cc 64 1 channel=3",
        "played k on 60 0.8",
    ] {
        let heard = loop {
            let said = other.next();
            if !said.starts_with("problem ") && !said.starts_with("midi ") {
                break said;
            }
        };
        assert_eq!(told(&heard).0, played);
    }
    std::thread::sleep(Duration::from_millis(100));
    assert!((client.value("m.control") - 64.0 / 127.0).abs() < 1e-6);
    assert_eq!(client.value("m.wheel"), 1.0);
    assert_eq!(client.value("m.bend"), -1.0);
    assert_eq!(client.value("m.sustain"), 1.0);
    assert_eq!(client.value("k.control"), 0.0, "a node hears only its own");
    // Five were taken: the two of other channels were not.
    assert_eq!(client.count("notes", "taken"), "5");
    // The cc input chooses the controller that `control` gives.
    let (ok, said) = client.ask("set m.cc 1");
    assert!(ok, "{said:?}");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(client.value("m.control"), 1.0);
    drop((client, other));
    serving.stop(&patch);
}

/// An engine served in this process, on virtual MIDI devices.
fn serve_here(patch: &str, devices: &oj::midi::Virtual) -> std::thread::JoinHandle<()> {
    let options = oj::serve::Options {
        patch: PathBuf::from(patch),
        kinds: Vec::new(),
        sample_rate: RATE as u32,
        tcp: None,
        ws: None,
        sound: None,
        input: None,
        midi: Some(devices.maker()),
        or_default: false,
    };
    let (said, listening) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = said.send(());
        })
        .unwrap();
    });
    wait_for(&listening);
    served
}

/// Wait until a port's value is `want`, as the engine's blocks catch up.
fn settles(client: &mut Client, port: &str, want: f32, what: &str) {
    let started = Instant::now();
    loop {
        let value = client.value(port);
        if (value - want).abs() < 1e-6 {
            return;
        }
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{what}: {port} is {value}, not {want}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn until(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(10), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_device_plugged_in_later_is_played_and_one_pulled_out_is_survived() {
    let scratch = Scratch::new("devices");
    let patch = scratch.write(
        "p.oj",
        "node a midi.in device=1\nnode b midi.in device=2\nnode all midi.in\n",
    );
    let devices = oj::midi::Virtual::default();
    let served = serve_here(&patch, &devices);
    let mut client = Client::new(&patch);
    // Plugged in while the patch is served, and listed by name.
    devices.plug("Bravo");
    devices.plug("Alpha");
    until("both are opened", || {
        devices.is_open("Alpha") && devices.is_open("Bravo")
    });
    std::thread::sleep(Duration::from_millis(100));
    let (ok, said) = client.ask("notes");
    assert!(ok, "{said:?}");
    assert_eq!(said[1..], ["midi 1 \"Alpha\"", "midi 2 \"Bravo\""]);

    assert!(devices.send("Alpha", &[0xb0, 74, 127]));
    assert!(devices.send("Bravo", &[0xb5, 74, 0]));
    assert!(devices.send("Bravo", &[0x95, 60, 100]));
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(client.value("a.control"), 1.0);
    assert_eq!(client.value("b.control"), 0.0);
    assert_eq!(client.value("all.control"), 0.0, "Bravo's came last");
    // Two nodes heard each message: six.
    assert_eq!(client.count("notes", "taken"), "6");

    devices.unplug("Alpha");
    until("Alpha is let go", || !devices.is_open("Alpha"));
    let said = (0..20)
        .map(|_| client.next())
        .find(|line| line.starts_with("midi closed"));
    assert_eq!(said.as_deref(), Some("midi closed \"Alpha\""));
    // The patch plays on, and the device that is left is the first now.
    assert!(devices.send("Bravo", &[0xb5, 74, 64]));
    std::thread::sleep(Duration::from_millis(150));
    assert!((client.value("a.control") - 64.0 / 127.0).abs() < 1e-6);
    assert_eq!(
        client.value("b.control"),
        0.0,
        "there is no second device now"
    );
    let (ok, said) = client.ask("check");
    assert!(ok, "{said:?}");
    devices.plug("Alpha");
    until("Alpha is back", || devices.is_open("Alpha"));
    client.ask("stop");
    served.join().unwrap();
}

/// Notes sent "now" are heard one latency after they were sent, every time
/// the same. Each note is found in what the null device took, and the time
/// it was sent is turned into a frame with `time`.
#[test]
fn a_note_sent_now_is_heard_one_latency_later_and_steadily() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("latency");
    let patch = scratch.write("p.oj", PLAYED);
    let capture = scratch.path("heard.wav");
    let serving = Serving::start(
        &patch,
        &["--device", "null", "--latency", "40", "--capture", &capture],
    );
    let mut client = Client::new(&patch);
    std::thread::sleep(Duration::from_millis(300));
    // Where the patch is at a moment of this clock: the middle of a `time`
    // request and its answer.
    let asked = Instant::now();
    let then = client.now() as f64;
    let then_at = asked + asked.elapsed() / 2;
    let mut sent = Vec::new();
    for i in 0..12 {
        std::thread::sleep(Duration::from_millis(130 + i * 7));
        let at = Instant::now();
        client.send("note keys on 69 1\n");
        sent.push(then + at.duration_since(then_at).as_secs_f64() * RATE as f64);
        std::thread::sleep(Duration::from_millis(60));
        client.send("note keys off 69\n");
    }
    for _ in 0..2 * sent.len() {
        assert_eq!(client.next(), "ok");
    }
    std::thread::sleep(Duration::from_millis(300));
    let ahead: f64 = client.count("audio", "ahead").parse().unwrap();
    assert_eq!(client.count("audio", "underruns"), "0");
    drop(client);
    serving.stop(&patch);

    let heard = left(&capture);
    // A note starts where the sound starts after a silence: the voice is
    // heard from the very frame of its note-on.
    let starts: Vec<f64> = (1..heard.len())
        .filter(|&i| heard[i] != 0.0 && heard[i.saturating_sub(480)..i].iter().all(|s| *s == 0.0))
        .map(|i| i as f64)
        .collect();
    assert_eq!(starts.len(), sent.len(), "{starts:?}");
    let late: Vec<f64> = starts
        .iter()
        .zip(&sent)
        .map(|(heard, sent)| (heard - sent) * 1000.0 / RATE as f64)
        .collect();
    let mean = late.iter().sum::<f64>() / late.len() as f64;
    let spread = late.iter().cloned().fold(f64::MIN, f64::max)
        - late.iter().cloned().fold(f64::MAX, f64::min);
    let latency = ahead * 1000.0 / RATE as f64;
    println!(
        "latency {latency:.1} ms: heard {mean:.2} ms after sent, spread {spread:.2} ms: {late:.2?}"
    );
    assert!(
        (mean - latency).abs() < 5.0,
        "{mean} ms for a latency of {latency}"
    );
    assert!(spread < 5.0, "{late:?}");
}

/// A patch played offline, block by block, with notes put in by hand: the
/// engine `oj serve` runs, without a sound card, a socket or a thread.
struct Offline {
    player: oj::play::Player,
    library: oj::kinds::Library,
    path: PathBuf,
    heard: Vec<f32>,
}

impl Offline {
    fn new(scratch: &Scratch, text: &str) -> Offline {
        let path = PathBuf::from(scratch.write("offline.oj", text));
        let loaded = oj::load(&path, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        let mut player = oj::play::Player::new(program, &loaded.library, RATE as u32).unwrap();
        player.prime();
        Offline {
            player,
            library: loaded.library,
            path,
            heard: Vec::new(),
        }
    }

    /// Put a note in for the next block.
    fn put(&mut self, to: To, play: Play) {
        let frame = self.player.done() as u64;
        self.player.sandbox.notes.put(frame, to, play).unwrap();
    }

    /// Run `blocks` blocks and keep what they gave.
    fn run(&mut self, blocks: usize) {
        for _ in 0..blocks {
            self.player.advance(oj::BLOCK, &mut |_, _| {});
            self.heard.append(&mut self.player.sandbox.output);
        }
    }

    /// Run on for a tenth of a second, and say whether its end is silent:
    /// every voice of the patch has a release far shorter than that.
    fn falls_silent(&mut self) -> bool {
        self.run(RATE as usize / 10 / oj::BLOCK);
        let tail = &self.heard[self.heard.len() - 2 * oj::BLOCK..];
        tail.iter().all(|s| *s == 0.0)
    }

    /// Run the patch with this text from now on, as an edit does.
    fn edit(&mut self, text: &str) {
        let loaded = oj::parse(&self.path, text, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &self.library.specs()).unwrap();
        self.player.swap(program, &self.library).unwrap();
    }
}

/// A `midi.in` node, chosen by `with`, playing a voice.
fn from_midi(with: &str) -> String {
    format!(
        "node m midi.in {with}\nnode synth audio.poly release=0.01 attack=0.001\n\
         node out audio.out\nwire m.notes -> synth.notes\nwire synth.audio -> out.audio\n"
    )
}

#[test]
fn a_device_pulled_out_with_a_key_down_lets_it_go() {
    // It keeps a core busy: the tests that time the sound wait for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("pulled");
    let mut patch = Offline::new(&scratch, &from_midi("device=1"));
    patch.player.sandbox.notes.listed = vec![5];
    patch.put(To::Device(5), Play::On(0, 60, 1.0));
    assert!(!patch.falls_silent(), "the key is down");
    // Pulled out: the list no longer has it, and then its release comes.
    patch.player.sandbox.notes.listed = vec![];
    patch.put(To::Device(5), Play::Release);
    assert!(patch.falls_silent(), "its key is let go");
}

#[test]
fn a_key_up_reaches_the_node_its_key_down_did_when_what_it_hears_changed() {
    // It keeps a core busy: the tests that time the sound wait for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("moved");
    // Another device is plugged in and listed before the one played.
    let mut patch = Offline::new(&scratch, &from_midi("device=1"));
    patch.player.sandbox.notes.listed = vec![5];
    patch.put(To::Device(5), Play::On(0, 60, 1.0));
    assert!(!patch.falls_silent());
    patch.player.sandbox.notes.listed = vec![2, 5];
    patch.put(To::Device(5), Play::Off(0, 60));
    assert!(patch.falls_silent(), "the device's key-up is heard");

    // The node's channel is edited while a key is down.
    let mut patch = Offline::new(&scratch, &from_midi("channel=1"));
    patch.put(To::Node("m".into()), Play::On(0, 60, 1.0));
    assert!(!patch.falls_silent());
    patch.edit(&from_midi("channel=2"));
    patch.put(To::Node("m".into()), Play::Off(0, 60));
    assert!(patch.falls_silent(), "a client's key-up is heard");

    // A device that goes away lets go of its own keys only.
    let mut patch = Offline::new(&scratch, &from_midi(""));
    patch.player.sandbox.notes.listed = vec![5, 6];
    patch.put(To::Device(6), Play::On(0, 64, 1.0));
    patch.player.sandbox.notes.listed = vec![6];
    patch.put(To::Device(5), Play::Release);
    assert!(!patch.falls_silent(), "the other device's key stays down");
}

#[test]
fn a_release_of_more_keys_than_a_block_holds_lets_every_one_go() {
    // It keeps a core busy: the tests that time the sound wait for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("release");
    let keys = To::Node("m".into());
    // 63 keys go down and `off all` comes in the same block: 63 note-offs
    // follow 63 note-ons, more than one block's events.
    for all_off in [Play::Release, Play::Control(0, 123, 1.0)] {
        let mut patch = Offline::new(&scratch, &from_midi(""));
        for key in 0..63 {
            patch.put(keys.clone(), Play::On(0, key, 1.0));
        }
        patch.put(keys.clone(), all_off);
        assert!(patch.falls_silent(), "{all_off:?} lets every key go");
    }
    // A node takes notes sent to it and those of every device: in one
    // block, more than one block's events.
    let mut patch = Offline::new(&scratch, &from_midi(""));
    patch.player.sandbox.notes.listed = vec![5];
    for key in 0..40 {
        patch.put(keys.clone(), Play::On(0, key, 1.0));
    }
    patch.run(1);
    for key in 0..40 {
        patch.put(To::Device(5), Play::On(1, 60 + key, 1.0));
    }
    assert!(!patch.falls_silent());
    for key in 0..40 {
        patch.put(keys.clone(), Play::Off(0, key));
    }
    for key in 0..40 {
        patch.put(To::Device(5), Play::Off(1, 60 + key));
    }
    assert!(patch.falls_silent(), "every key-up is given");
}

#[test]
fn pads_play_the_drums_while_the_keys_play_the_synth() {
    let _beside = quiet::beside();
    let scratch = Scratch::new("pads");
    let keys = To::Node("m".into());
    let (one, two) = (
        from_midi(""),
        "node kit audio.poly release=0.01 attack=0.001 level=0\n",
    );
    let split = format!("{one}{two}wire m.pads -> kit.notes\n");
    // Nothing takes the pads: they play what the keys play.
    let mut patch = Offline::new(&scratch, &one);
    patch.put(keys.clone(), Play::On(9, 36, 1.0));
    assert!(!patch.falls_silent(), "a pad plays the synth");
    // They get a kit of their own, which is silent here. The pad that is
    // down still comes up where it went down.
    patch.edit(&split);
    patch.put(keys.clone(), Play::Off(9, 36));
    assert!(patch.falls_silent(), "no note is left on the synth");
    patch.put(keys.clone(), Play::On(9, 38, 1.0));
    assert!(patch.falls_silent(), "a pad is not heard on the synth");
    patch.put(keys.clone(), Play::On(0, 38, 1.0));
    assert!(!patch.falls_silent(), "a key is");
    patch.put(keys.clone(), Play::Release);
    assert!(patch.falls_silent());
    // A pad struck again while it is down stays on what it plays, whatever was
    // wired since: neither holds a note that nothing ends.
    patch.edit(&one);
    patch.put(keys.clone(), Play::On(9, 38, 1.0));
    patch.run(1);
    patch.edit(&split);
    patch.put(keys.clone(), Play::On(9, 38, 1.0));
    patch.run(1);
    patch.put(keys.clone(), Play::Off(9, 38));
    assert!(patch.falls_silent(), "no note hangs on the synth");
    // The kit goes with a pad down: the next one plays the synth again.
    patch.put(keys.clone(), Play::On(9, 38, 1.0));
    patch.run(1);
    patch.edit(&one);
    patch.put(keys.clone(), Play::Off(9, 38));
    patch.put(keys.clone(), Play::On(9, 40, 1.0));
    assert!(!patch.falls_silent());
    patch.put(keys, Play::Off(9, 40));
    assert!(patch.falls_silent());
}

#[test]
fn a_pad_with_a_job_of_its_own_plays_no_note() {
    let _beside = quiet::beside();
    let scratch = Scratch::new("pad-job");
    let keys = To::Node("m".into());
    let mapped = from_midi("map=\"p1=n36|44@10 p2=n37@10\" does=\"loop=n40@10 next=n61@1\"");
    let mut patch = Offline::new(
        &scratch,
        &format!("{mapped}node job ctl.scale\nwire m.p1 -> job.value\n"),
    );
    // Wired to something, or named in `does`, where a key can be too.
    for (c, key) in [(9, 36), (9, 44), (9, 40), (0, 61)] {
        patch.put(keys.clone(), Play::On(c, key, 1.0));
        assert!(patch.falls_silent(), "pad {key} has a job");
        patch.put(keys.clone(), Play::Off(c, key));
    }
    // The next pad has none, and the same key of the keyboard is no pad.
    for (c, key) in [(9, 37), (0, 36), (0, 40)] {
        patch.put(keys.clone(), Play::On(c, key, 1.0));
        assert!(!patch.falls_silent(), "key {key} plays");
        patch.put(keys.clone(), Play::Off(c, key));
        assert!(patch.falls_silent());
    }
}

#[test]
fn a_device_pulled_out_with_its_pedal_down_lifts_it() {
    // It keeps a core busy: the tests that time the sound wait for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("pedal");
    let mut patch = Offline::new(
        &scratch,
        &(from_midi("device=1") + "wire m.sustain -> synth.sustain\n"),
    );
    patch.player.sandbox.notes.listed = vec![5];
    patch.put(To::Device(5), Play::On(0, 60, 1.0));
    patch.put(To::Device(5), Play::Control(0, 64, 1.0));
    patch.run(1);
    patch.put(To::Device(5), Play::Off(0, 60));
    assert!(!patch.falls_silent(), "the pedal holds the voice");
    patch.player.sandbox.notes.listed = vec![];
    patch.put(To::Device(5), Play::Release);
    assert!(
        patch.falls_silent(),
        "the pedal of a device that went away is up"
    );

    // A client's pedal is the client's: a device going away leaves it.
    let mut patch = Offline::new(
        &scratch,
        &(from_midi("") + "wire m.sustain -> synth.sustain\n"),
    );
    patch.player.sandbox.notes.listed = vec![5];
    patch.put(To::Device(5), Play::On(0, 60, 1.0));
    patch.put(To::Node("m".into()), Play::Control(0, 64, 1.0));
    patch.run(1);
    patch.put(To::Device(5), Play::Off(0, 60));
    patch.player.sandbox.notes.listed = vec![];
    patch.put(To::Device(5), Play::Release);
    assert!(!patch.falls_silent(), "the client's pedal holds the voice");
    // Every key let go lets every pedal go: "panic", for one whose cable fell out.
    patch.put(To::Node("m".into()), Play::Release);
    assert!(patch.falls_silent(), "nothing hangs on a pedal");
}

/// A page at the WebSocket door, with only what a test needs.
struct Page(std::net::TcpStream);

impl Page {
    /// Open the door of a patch served with `--ws`, and greet.
    fn open(patch: &str) -> Page {
        use std::io::Read;
        let door = format!("{patch}.ws");
        until("the door for pages is written down", || {
            std::fs::read_to_string(&door).is_ok_and(|text| text.ends_with('\n'))
        });
        let found = std::fs::read_to_string(&door).unwrap();
        let (address, word) = found.trim().split_once(' ').unwrap();
        let address = address.strip_prefix("ws://").unwrap();
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        let opening = format!(
            "GET / HTTP/1.1\r\nHost: {address}\r\nUpgrade: websocket\r\n\
             Connection: Upgrade\r\nOrigin: http://{address}\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(opening.as_bytes()).unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            assert_eq!(stream.read(&mut byte).unwrap(), 1, "the door hung up");
            head.push(byte[0]);
        }
        assert!(head.starts_with(b"HTTP/1.1 101"));
        let mut page = Page(stream);
        page.say(&format!("hello oj 1 {word}"));
        assert_eq!(page.hear(), "ok oj 1");
        page
    }

    fn say(&mut self, text: &str) {
        self.0.write_all(&Page::frame(text)).unwrap();
    }

    /// A text as a page sends it: masked.
    fn frame(text: &str) -> Vec<u8> {
        let mask = [7u8, 99, 200, 31];
        let mut frame = vec![0x81];
        match text.len() {
            n @ 0..=125 => frame.push(0x80 | n as u8),
            n => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(n as u16).to_be_bytes());
            }
        }
        frame.extend_from_slice(&mask);
        frame.extend(text.bytes().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        frame
    }

    fn hear(&mut self) -> String {
        use std::io::Read;
        let mut head = [0u8; 2];
        self.0.read_exact(&mut head).unwrap();
        let len = match head[1] {
            126 => {
                let mut more = [0u8; 2];
                self.0.read_exact(&mut more).unwrap();
                u16::from_be_bytes(more) as usize
            }
            127 => {
                let mut more = [0u8; 8];
                self.0.read_exact(&mut more).unwrap();
                u64::from_be_bytes(more) as usize
            }
            n => n as usize,
        };
        let mut text = vec![0u8; len];
        self.0.read_exact(&mut text).unwrap();
        String::from_utf8(text).unwrap()
    }

    /// Say a request and read up to its `ok`.
    fn ask(&mut self, line: &str) -> Vec<String> {
        self.say(line);
        let mut lines = Vec::new();
        loop {
            match self.hear() {
                ok if ok == "ok" => return lines,
                no if no == "refused" => panic!("{line}: {lines:?}"),
                line => lines.push(line),
            }
        }
    }
}

/// Serve `PLAYED` on the null device with a page door, and say whether
/// what was heard at the end is silent: `play` gives the frame from which
/// it must be, and the patch runs on half a second past it.
fn heard_after(name: &str, play: impl FnOnce(&str, &mut Client) -> u64) -> bool {
    let scratch = Scratch::new(name);
    let patch = scratch.write("p.oj", PLAYED);
    let capture = scratch.path("heard.wav");
    let serving = Serving::start(
        &patch,
        &[
            "--device",
            "null",
            "--latency",
            "40",
            "--capture",
            &capture,
            "--ws",
            "127.0.0.1:0",
        ],
    );
    let mut client = Client::new(&patch);
    let quiet_from = play(&patch, &mut client);
    while client.now() < quiet_from + RATE / 2 {
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(client);
    serving.stop(&patch);
    // The last fifth of a second: an engine held up by its clients plays
    // gaps, so a frame of the patch is not a frame of the capture.
    let heard = left(&capture);
    heard[heard.len() - RATE as usize / 5..]
        .iter()
        .all(|s| *s == 0.0)
}

#[test]
fn a_page_that_leaves_before_its_note_is_due_leaves_it_silent() {
    let silent = heard_after("leaves", |patch, client| {
        let mut page = Page::open(patch);
        let on = client.now() + RATE / 2;
        page.ask(&format!("note keys on 69 1 at={on}"));
        drop(page);
        // The note may start, but it is let go at once.
        on + RATE / 10
    });
    assert!(silent, "the note of a page that left sounds on");
}

/// What another client is told was played, and the frame that was heard then.
fn told(said: &str) -> (&str, u64) {
    let (what, frame) = said.rsplit_once(" heard=").expect("it says when");
    (what, frame.parse().expect("a frame"))
}

#[test]
fn it_is_said_when_a_note_was_played_however_late_that_is_read() {
    heard_after("when", |patch, client| {
        let mut page = Page::open(patch);
        let mut asked = Vec::new();
        for key in [60, 62, 64] {
            let time = page.ask("time");
            asked.push(time[0].split(' ').nth(1).unwrap().parse::<u64>().unwrap());
            page.ask(&format!("note synth on {key} 1"));
            std::thread::sleep(Duration::from_millis(80));
        }
        let mut frames = Vec::new();
        while frames.len() < 3 {
            let said = client.next();
            if said.starts_with("played ") {
                frames.push(told(&said).1);
            }
        }
        for (asked, frame) in asked.iter().zip(&frames) {
            // Played right after the engine said its time. An engine that was held
            // up drops what it was late by, and its time steps back by that.
            assert!(frame.abs_diff(*asked) < 2400, "{asked} {frame}");
        }
        client.now()
    });
}

#[test]
fn an_instrument_is_played_by_hand_and_a_page_that_leaves_lets_it_go() {
    let silent = heard_after("by-hand", |patch, client| {
        let mut page = Page::open(patch);
        page.ask("note synth on 69 1");
        let heard = loop {
            let said = client.next();
            if said.starts_with("played ") {
                break said;
            }
        };
        assert_eq!(told(&heard).0, "played synth on 69 1");
        let written = std::fs::read_to_string(patch).unwrap();
        assert_eq!(written, PLAYED, "playing is not editing");
        for (line, why) in [
            ("note synth cc 1 0.5", "on <key>"),
            ("note synth on 60 at=9", "at once"),
            ("note synth on 60 row=1", "at once"),
            ("note out on 60", "takes no notes"),
        ] {
            let (ok, said) = client.ask(line);
            assert!(
                !ok && said.iter().any(|l| l.contains(why)),
                "{line}: {said:?}"
            );
        }
        let then = client.now();
        drop(page);
        then + RATE / 10
    });
    assert!(
        silent,
        "the key a page played by hand sounds on after it left"
    );
}

#[test]
fn a_page_that_leaves_lets_go_of_a_key_one_row_still_holds_when_another_let_it_go() {
    let silent = heard_after("leaves-rows", |patch, client| {
        let mut page = Page::open(patch);
        // One pitch on two rows (an octave key moved one row onto the
        // other's), let go on row 1: row 2 holds it, on notes too.
        page.ask("note keys on 69 1 row=1");
        page.ask("note keys on 69 1 row=2");
        page.ask("note keys off 69 row=1");
        let then = client.now();
        drop(page);
        then + RATE / 10
    });
    assert!(silent, "the key row 2 holds sounds on after its page left");
}

#[test]
fn a_page_that_does_not_read_is_let_go_and_so_are_its_keys() {
    let _alone = quiet::alone();
    let silent = heard_after("evicted", |patch, client| {
        let mut page = Page::open(patch);
        page.ask("note keys on 69 1");
        // It asks and asks and never reads: the engine lets it go once
        // more is waiting for it than it may hold.
        for _ in 0..1500 {
            // Once it is let go, its door is shut.
            if page.0.write_all(&Page::frame("kinds")).is_err() {
                break;
            }
        }
        let (ok, lines) = client.ask("notes");
        assert!(ok, "{lines:?}");
        let then = client.now();
        drop(page);
        then + RATE / 10
    });
    assert!(silent, "the keys of a page that was let go sound on");
}

#[test]
fn a_flood_of_requests_does_not_starve_the_sound() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("flood");
    let patch = scratch.write("p.oj", PLAYED);
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    let mut client = Client::new(&patch);
    std::thread::sleep(Duration::from_millis(200));
    // Many requests at once, each a while to answer: the engine answers
    // them between blocks, and the card is never left without sound.
    let flood = "kinds\n".repeat(1000);
    client.send(&flood);
    let mut answered = 0;
    while answered < 1000 {
        if client.next() == "ok" {
            answered += 1;
        }
    }
    let (_, audio) = client.ask("audio");
    assert!(audio[0].contains(" underruns=0 "), "{audio:?}");
    drop(client);
    serving.stop(&patch);
}

#[test]
fn a_client_that_asks_for_long_answers_and_never_reads_is_let_go() {
    let scratch = Scratch::new("asks-ahead");
    let patch = scratch.write("p.oj", PLAYED);
    let serving = Serving::start(&patch, &["--device", "null", "--latency", "40"]);
    // Far more than its answers fit in, and none of them read: its
    // requests wait, and past what may wait it is let go.
    let (read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
    let _ = write.write_all("kinds\n".repeat(5000).as_bytes());
    let _ = write.flush();
    std::thread::sleep(Duration::from_millis(500));
    // Read now: what was written to it comes, then the end, long before
    // the five thousand answers.
    let (tx, ended) = mpsc::channel();
    std::thread::spawn(move || {
        use std::io::BufRead;
        let answered = read
            .lines()
            .map_while(Result::ok)
            .filter(|l| l == "ok")
            .count();
        let _ = tx.send(answered);
    });
    let answered = ended
        .recv_timeout(Duration::from_secs(10))
        .expect("the engine let it go");
    assert!(answered < 5000, "{answered}");
    // The others are answered as before.
    let mut client = Client::new(&patch);
    assert!(client.ask("check").0);
    drop(client);
    serving.stop(&patch);
}

#[test]
fn a_voice_is_one_key_on_one_channel_and_a_stolen_one_starts_quiet() {
    // It keeps a core busy: the tests that time the sound wait for it.
    let _alone = quiet::alone();
    let scratch = Scratch::new("voices");
    let keys = To::Node("m".into());
    // The same key on two channels: letting one go leaves the other.
    let mut patch = Offline::new(&scratch, &from_midi(""));
    patch.put(keys.clone(), Play::On(0, 60, 1.0));
    patch.put(keys.clone(), Play::On(1, 60, 1.0));
    patch.run(1);
    patch.put(keys.clone(), Play::Off(0, 60));
    assert!(!patch.falls_silent(), "channel 2 still holds its key");
    patch.put(keys.clone(), Play::Off(1, 60));
    assert!(patch.falls_silent());

    // Eight voices at full loudness, then a ninth key with a slow attack
    // takes the oldest voice: it rises from silence, as a new voice does.
    let mut patch = Offline::new(&scratch, &from_midi(""));
    for key in 60..68 {
        patch.put(keys.clone(), Play::On(0, key, 1.0));
    }
    patch.run(10);
    let slow = from_midi("").replace("attack=0.001", "attack=1");
    patch.edit(&slow);
    patch.put(keys.clone(), Play::On(0, 72, 1.0));
    patch.run(1);
    for key in 61..68 {
        patch.put(keys.clone(), Play::Off(0, key));
    }
    // A twentieth of a second on, the others have faded and the new key
    // has risen to a twentieth of its loudness.
    patch.run(RATE as usize / 20 / oj::BLOCK);
    let tail = &patch.heard[patch.heard.len() - 2 * oj::BLOCK..];
    let peak = tail.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    assert!(peak > 0.0 && peak < 0.05, "the stolen voice is at {peak}");
}

#[test]
fn a_device_chosen_by_name_stays_chosen_when_the_list_moves_and_a_map_gives_controls() {
    let scratch = Scratch::new("named");
    let patch = scratch.write(
        "p.oj",
        "node b midi.in name=\"bravo\" map=\"k1=74 f4=17 p1=n36\"\nnode none midi.in name=\"Zulu\"\n",
    );
    let devices = oj::midi::Virtual::default();
    let served = serve_here(&patch, &devices);
    let mut client = Client::new(&patch);
    devices.plug("Alpha");
    devices.plug("Bravo");
    until("both are opened", || {
        devices.is_open("Alpha") && devices.is_open("Bravo")
    });
    std::thread::sleep(Duration::from_millis(100));
    assert!(devices.send("Alpha", &[0xb0, 74, 127]));
    assert!(devices.send("Bravo", &[0xb0, 74, 64]));
    assert!(devices.send("Bravo", &[0xb0, 17, 127]));
    assert!(devices.send("Bravo", &[0x99, 36, 127]));
    settles(&mut client, "b.k1", 64.0 / 127.0, "Bravo's, not Alpha's");
    settles(&mut client, "b.f4", 1.0, "a fader");
    settles(&mut client, "b.p1", 1.0, "a pad is its key's velocity");
    assert_eq!(client.value("b.k2"), 0.0, "an output the map does not give");
    assert_eq!(client.value("none.control"), 0.0, "no device has that name");
    assert!(devices.send("Bravo", &[0x89, 36, 0]));
    settles(&mut client, "b.p1", 0.0, "the pad came up");
    // Alpha goes: Bravo is listed first now, and the node still hears it.
    devices.unplug("Alpha");
    until("Alpha is let go", || !devices.is_open("Alpha"));
    std::thread::sleep(Duration::from_millis(100));
    assert!(devices.send("Bravo", &[0xb0, 74, 127]));
    settles(&mut client, "b.k1", 1.0, "Bravo is still heard");
    client.ask("stop");
    served.join().unwrap();
}

#[test]
fn a_client_that_hears_is_told_what_every_device_sends_with_no_midi_in() {
    let scratch = Scratch::new("hear");
    let patch = scratch.write("p.oj", "node s keys.in\n");
    let devices = oj::midi::Virtual::default();
    devices.plug("Alpha");
    let served = serve_here(&patch, &devices);
    let mut client = Client::new(&patch);
    let next = |client: &Client, head: &str| {
        let mut lines = (0..20).map(|_| client.next());
        lines.find(|line| line.starts_with(head)).expect(head)
    };
    assert!(client.ask("hear on").0);
    // One that was plugged in before is not news; one that comes now is.
    assert_eq!(next(&client, "midi "), "midi here 1 \"Alpha\"");
    devices.plug("Bravo");
    assert_eq!(next(&client, "midi "), "midi opened 2 \"Bravo\"");
    until("Bravo is opened", || devices.is_open("Bravo"));
    assert!(devices.send("Bravo", &[0xb0, 74, 127]));
    assert_eq!(next(&client, "heard "), "heard \"Bravo\" b0 4a 7f");
    devices.unplug("Alpha");
    assert_eq!(next(&client, "midi "), "midi closed \"Alpha\"");
    assert!(client.ask("hear off").0);
    assert!(devices.send("Bravo", &[0xb0, 74, 1]));
    std::thread::sleep(Duration::from_millis(100));
    let (ok, said) = client.ask("notes");
    assert!(
        ok && !said.iter().any(|l| l.starts_with("heard ")),
        "{said:?}"
    );
    client.ask("stop");
    served.join().unwrap();
}
