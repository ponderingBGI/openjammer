//! A set: one patch made ready while another plays, and the change to it.
//! What the null device took is looked at sample by sample, so that a hole
//! between two songs cannot hide.

mod quiet;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const RATE: usize = 48_000;

/// Played from a MIDI device, each key a voice of its own.
const KEYS: &str = "node keys midi.in\nnode synth audio.poly release=0.05 attack=0.001\n\
                    node out audio.out\nwire keys.notes -> synth.notes\n\
                    wire synth.audio -> out.audio\n";
/// A metronome that waits to be told to play.
const CLICKS: &str = "node t ctl.transport bpm=120 autoplay=0\nnode click audio.click\n\
                      node out audio.out\nwire click.audio -> out.audio\n";

/// A tone that sounds by itself.
const TONE: &str = "node tone audio.sine freq=440\nnode out audio.out\n\
                    wire tone.audio -> out.audio\n";

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-next-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(std::fs::canonicalize(dir).unwrap())
    }

    fn write(&self, path: &str, text: &str) -> String {
        std::fs::write(self.0.join(path), text).unwrap();
        self.path(path)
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

/// A conversation that stays open, read on a thread of its own.
struct Client {
    lines: Receiver<String>,
    write: Box<dyn Write + Send>,
    /// What was said to everyone meanwhile.
    told: Vec<String>,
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
        let told = Vec::new();
        Client { lines, write, told }
    }

    fn next(&self) -> String {
        let line = self.lines.recv_timeout(Duration::from_secs(20));
        line.expect("the engine answers")
    }

    fn ask(&mut self, line: &str) -> (bool, Vec<String>) {
        self.write
            .write_all(format!("{line}\n").as_bytes())
            .unwrap();
        self.write.flush().unwrap();
        let mut answer = Vec::new();
        loop {
            match self.next().as_str() {
                "ok" => break (true, answer),
                "refused" => break (false, answer),
                said => {
                    self.told.push(said.to_string());
                    answer.push(said.to_string());
                }
            }
        }
    }

    fn does(&mut self, line: &str) -> Vec<String> {
        let (ok, said) = self.ask(line);
        assert!(ok, "{line}: {said:?}");
        said
    }

    /// Wait until the engine says a line that starts so.
    fn hears(&mut self, head: &str) -> String {
        if let Some(at) = self.told.iter().position(|line| line.starts_with(head)) {
            return self.told.drain(..=at).next_back().unwrap();
        }
        loop {
            let line = self.next();
            if line.starts_with(head) {
                return line;
            }
        }
    }

    fn leaves(mut self) {
        self.write.write_all(b"bye\n").unwrap();
    }

    /// Have `patch` ready to come next.
    fn readies(&mut self, patch: &str) {
        self.told.clear();
        self.does(&format!("next \"{patch}\""));
        self.hears("next ready ");
    }
}

/// An engine in this process that plays on the null device and keeps what it
/// took, with virtual MIDI devices.
fn serve_here(
    patch: &str,
    devices: &oj::midi::Virtual,
    capture: &str,
) -> std::thread::JoinHandle<Result<(), Vec<String>>> {
    let options = oj::serve::Options {
        patch: PathBuf::from(patch),
        kinds: Vec::new(),
        sample_rate: RATE as u32,
        tcp: None,
        ws: None,
        sound: Some(oj::sound::Settings {
            device: Some(oj::sound::NULL.to_string()),
            latency_ms: 20.0,
            rate: Some(RATE as u32),
            capture: Some(PathBuf::from(capture)),
            muted: false,
        }),
        input: None,
        midi: Some(devices.maker()),
        or_default: false,
    };
    let (said, listening) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = said.send(());
        })
    });
    listening.recv_timeout(Duration::from_secs(60)).unwrap();
    served
}

fn until(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(20), "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn wait(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// The left channel of a WAV the null device kept.
fn left(path: &str) -> Vec<f32> {
    channel(path, 0)
}

fn channel(path: &str, which: usize) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap();
    let samples = bytes[44..].as_chunks::<4>().0.iter();
    let samples: Vec<f32> = samples.map(|b| f32::from_le_bytes(*b)).collect();
    samples.iter().skip(which).step_by(2).copied().collect()
}

/// How loud `hz` is in each 20 ms of `sound`.
#[allow(clippy::disallowed_methods)]
fn tone(sound: &[f32], hz: f64) -> Vec<f64> {
    let over = |window: &[f32]| {
        let turn = std::f64::consts::TAU * hz / RATE as f64;
        let (mut re, mut im) = (0.0, 0.0);
        for (n, sample) in window.iter().enumerate() {
            let shape = 1.0 - (std::f64::consts::TAU * n as f64 / window.len() as f64).cos();
            re += f64::from(*sample) * shape * (turn * n as f64).cos();
            im += f64::from(*sample) * shape * (turn * n as f64).sin();
        }
        (re * re + im * im).sqrt() * 2.0 / window.len() as f64
    };
    sound
        .as_chunks::<{ RATE / 50 }>()
        .0
        .iter()
        .map(|w| over(w))
        .collect()
}

/// The first and the last window in which a tone is there, and the least and
/// most it is in between, but for a few at each end.
fn stretch(loud: &[f64]) -> (usize, usize, f64, f64) {
    let most = loud.iter().copied().fold(0.0, f64::max);
    let there = |level: &f64| *level > most / 4.0;
    let from = loud.iter().position(there).unwrap();
    let to = loud.iter().rposition(there).unwrap();
    let inner = &loud[from + 3..to - 2];
    let least = inner.iter().copied().fold(f64::MAX, f64::min);
    (from, to, least, inner.iter().copied().fold(0.0, f64::max))
}

#[test]
fn a_held_key_rings_on_into_the_next_patch_and_new_keys_play_there() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("rings");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", KEYS));
    let capture = scratch.path("heard.wav");
    let devices = oj::midi::Virtual::default();
    devices.plug("Keys");
    let served = serve_here(&first, &devices, &capture);
    until("the keys are opened", || devices.is_open("Keys"));
    wait(100);
    let mut client = Client::new(&first);
    client.readies(&second);
    devices.send("Keys", &[0x90, 69, 100]);
    wait(400);
    client.told.clear();
    client.does("next go");
    let on = client.hears("next on ");
    assert_eq!(on, format!("next on \"{second}\" {second}.sock"));
    let mut next = Client::new(&second);
    wait(300);
    // Only the patch that came takes a new key.
    devices.send("Keys", &[0x90, 76, 100]);
    wait(400);
    devices.send("Keys", &[0x80, 69, 0]);
    wait(400);
    devices.send("Keys", &[0x80, 76, 0]);
    // The one before ends by itself, and takes its door along.
    until("the first patch ends", || {
        !Path::new(&format!("{first}.sock")).exists()
    });
    assert!(next.does("audio").join("\n").contains("device=\"null\""));
    next.does("stop");
    served.join().unwrap().unwrap();
    assert!(!Path::new(&format!("{second}.sock")).exists());

    let heard = left(&capture);
    let (low, high) = (tone(&heard, 440.0), tone(&heard, 659.26));
    let (from, to, least, most) = stretch(&low);
    // Held for 1.1 seconds, across the change, and never quieter.
    assert!((50..62).contains(&(to - from)), "{from} to {to}");
    assert!(least > 0.9 * most, "{least} to {most}");
    let (began, _, _, one) = stretch(&high[from + 30..]);
    assert!(began > 0, "the first patch does not play it");
    assert!(
        one < 1.5 * most,
        "one voice is {most}, and the new key is {one}"
    );
}

#[test]
fn the_next_song_starts_on_the_beat_it_is_due_at() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("beat");
    let (first, second) = (scratch.write("a.oj", CLICKS), scratch.write("b.oj", CLICKS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    client.does("transport play");
    client.told.clear();
    client.does("next go play at 4");
    client.hears("next waits ");
    client.hears("next on ");
    let mut next = Client::new(&second);
    wait(1_200);
    let said = next.does("transport");
    assert!(
        said.iter().any(|line| line.contains("t playing")),
        "{said:?}"
    );
    next.does("stop");
    served.join().unwrap().unwrap();
    let mut quiet = RATE;
    let mut clicks = Vec::new();
    for (frame, sample) in left(&capture).iter().enumerate() {
        if *sample != 0.0 && quiet > 1_000 {
            clicks.push(frame);
        }
        quiet = if *sample == 0.0 { quiet + 1 } else { 0 };
    }
    assert!(clicks.len() >= 6, "{clicks:?}");
    let apart: Vec<usize> = clicks.windows(2).map(|two| two[1] - two[0]).collect();
    // Every beat is half a second after the one before, to a block.
    assert!(
        apart.iter().all(|gap| gap.abs_diff(RATE / 2) <= 64),
        "{apart:?}"
    );
}

#[test]
fn a_patch_that_cannot_be_played_leaves_the_one_that_plays_alone() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("fails");
    let first = scratch.write("a.oj", CLICKS);
    let broken = scratch.write("b.oj", "node x no.such-kind\n");
    let other = scratch.write("c.oj", CLICKS);
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    assert_eq!(client.does("next"), ["next off"]);
    assert!(!client.ask("next go").0);
    assert!(!client.ask(&format!("next {first}")).0, "it plays already");
    assert!(!client.ask("next nowhere.oj").0);
    client.does(&format!("next \"{broken}\""));
    let why = client.hears("next failed ");
    assert!(why.contains("no.such-kind"), "{why}");
    assert_eq!(client.does("next"), ["next off"]);
    // One that is not wanted any more lets its files go.
    client.readies(&other);
    let door = format!("{other}.sock");
    assert!(Path::new(&door).exists());
    client.does("next off");
    until("it ends", || !Path::new(&door).exists());
    // Called off: the song goes on past the beat it was due at.
    client.readies(&other);
    client.does("transport play");
    client.does("next go at 1");
    client.does("next stay");
    // The name says which one is meant: another client may have changed it.
    let (ok, why) = client.ask(&format!("next go \"{broken}\" play"));
    assert!(!ok && why.join(" ").contains("comes next"), "{why:?}");
    client.does(&format!("next go \"{other}\" play at 400"));
    client.does("next stay");
    wait(800);
    client.told.clear();
    let said = client.does("next");
    assert!(
        said.contains(&format!("next ready \"{other}\"")),
        "{said:?}"
    );
    client.does("stop");
    served.join().unwrap().unwrap();
    assert!(!Path::new(&door).exists());
}

#[test]
fn what_rings_out_keeps_its_two_sides_behind_a_patch_with_one() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("sides");
    let aside = "node tone audio.sine freq=440\nnode pan audio.pan pan=-1\n\
                 node out audio.out\nwire tone.audio -> pan.audio\n\
                 wire pan.audio -> out.audio\n";
    let (first, second) = (scratch.write("a.oj", aside), scratch.write("b.oj", CLICKS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    wait(200);
    client.does("next go");
    let mut next = Client::new(&second);
    wait(600);
    next.does("stop");
    served.join().unwrap().unwrap();
    let most = |which| {
        let sound = channel(&capture, which);
        sound.iter().fold(0.0f32, |most, s| most.max(s.abs()))
    };
    let (left, right) = (most(0), most(1));
    assert!(left > 0.05 && right < 1e-4, "{left} and {right}");
}

#[test]
fn a_device_that_lets_all_its_keys_go_does_so_in_what_rings_out_too() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("all-off");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", KEYS));
    let devices = oj::midi::Virtual::default();
    devices.plug("Keys");
    let served = serve_here(&first, &devices, &scratch.path("heard.wav"));
    until("the keys are opened", || devices.is_open("Keys"));
    wait(100);
    let mut client = Client::new(&first);
    client.readies(&second);
    devices.send("Keys", &[0x90, 69, 100]);
    wait(200);
    client.does("next go");
    wait(200);
    devices.send("Keys", &[0xb0, 123, 0]);
    // It would ring on for a minute with the key held.
    until("the first patch ends", || {
        !Path::new(&format!("{first}.sock")).exists()
    });
    Client::new(&second).does("stop");
    served.join().unwrap().unwrap();
}

#[test]
fn a_set_goes_on_and_back_again() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("back");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", KEYS));
    let devices = oj::midi::Virtual::default();
    devices.plug("Keys");
    let served = serve_here(&first, &devices, &scratch.path("heard.wav"));
    until("the keys are opened", || devices.is_open("Keys"));
    for (from, to) in [(&first, &second), (&second, &first), (&first, &second)] {
        let mut client = Client::new(from);
        // The one that rings out is waited for.
        client.readies(to);
        client.does("next go");
    }
    let mut client = Client::new(&second);
    // Written down in the patch that plays, as ever.
    client.does("set synth.release 0.2");
    client.does("stop");
    served.join().unwrap().unwrap();
    assert!(std::fs::read_to_string(&second)
        .unwrap()
        .contains("release 0.2"));
    assert!(std::fs::read_to_string(&first)
        .unwrap()
        .contains("release=0.05"));
}

#[test]
fn a_patch_made_ready_at_another_rate_is_made_ready_again() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("rate");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", KEYS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    client.told.clear();
    client.does("audio rate 44100");
    client.hears("next opens ");
    client.hears("next ready ");
    client.does("next go");
    let mut next = Client::new(&second);
    let said = next.does("audio");
    assert!(said.join("\n").contains("rate=44100"), "{said:?}");
    next.does("stop");
    served.join().unwrap().unwrap();
}

/// Whether `served` ends by itself, soon.
fn ends(served: &std::thread::JoinHandle<Result<(), Vec<String>>>) -> bool {
    let asked = Instant::now();
    while !served.is_finished() && asked.elapsed() < Duration::from_secs(8) {
        wait(10);
    }
    served.is_finished()
}

#[test]
fn a_patch_that_was_stopped_before_it_came_is_not_given_the_card() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("stopped");
    let (first, second) = (scratch.write("a.oj", CLICKS), scratch.write("b.oj", CLICKS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    // It is no patch to change from or to play on: another has the card.
    let mut waiting = Client::new(&second);
    let line = format!("next \"{first}\"");
    for asked in ["next go", line.as_str(), "audio input off"] {
        let (ok, why) = waiting.ask(asked);
        assert!(!ok && why[0].contains("does not play yet"), "{why:?}");
    }
    client.does("transport play");
    client.does("next go play at 3");
    client.told.clear();
    waiting.does("stop");
    let why = client.hears("next failed ");
    assert!(why.contains("stopped"), "{why}");
    assert!(!client.ask("next go").0);
    wait(1_800);
    let said = client.does("transport").join("\n");
    assert!(said.contains("t playing"), "past the beat: {said}");
    // It can be made ready again, and played.
    client.readies(&second);
    client.does("next go play");
    let mut next = Client::new(&second);
    wait(300);
    next.does("stop");
    assert!(ends(&served));
    served.join().unwrap().unwrap();
}

#[test]
fn the_card_may_change_while_the_beat_of_the_next_song_comes() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("card");
    let (first, second) = (scratch.write("a.oj", CLICKS), scratch.write("b.oj", CLICKS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    client.does("transport play");
    client.does("next go play at 1");
    let mut changes = 0;
    let why = loop {
        let (ok, why) = client.ask(&format!("audio latency {}", 20 + changes % 2));
        if !ok {
            break why;
        }
        // A beat that comes in the middle of a change is let go by, and the next
        // one is taken. The rests grow, or on some machines none is free of a
        // change for minutes.
        changes += 1;
        wait(changes);
    };
    assert!(why.join(" ").contains("plays now"), "{why:?}");
    let mut next = Client::new(&second);
    assert!(next.does("audio").join(" ").contains("device=\"null\""));
    next.does("stop");
    assert!(ends(&served));
    served.join().unwrap().unwrap();
}

#[test]
fn stopping_the_patch_that_rings_out_leaves_no_hole() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("hole");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", TONE));
    let devices = oj::midi::Virtual::default();
    devices.plug("Keys");
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &devices, &capture);
    until("the keys are opened", || devices.is_open("Keys"));
    let mut client = Client::new(&first);
    client.readies(&second);
    devices.send("Keys", &[0x90, 76, 100]);
    wait(200);
    client.does("next go");
    let mut next = Client::new(&second);
    // Conversations that stay open are no reason for the other to wait.
    wait(400);
    let asked = Instant::now();
    client.does("stop");
    until("the first patch ends", || {
        !Path::new(&format!("{first}.sock")).exists()
    });
    assert!(asked.elapsed() < Duration::from_millis(900), "{asked:?}");
    wait(500);
    let said = next.does("audio").join("\n");
    assert!(said.contains("underruns=0"), "{said}");
    next.does("stop");
    served.join().unwrap().unwrap();
    let heard = left(&capture);
    let (_, _, least, most) = stretch(&tone(&heard, 440.0));
    assert!(least > 0.8 * most, "{least} to {most}");
    let (_, to, _, _) = stretch(&tone(&heard, 659.26));
    assert!(
        to < 60,
        "the held key ends with its patch, not in window {to}"
    );
}

#[test]
fn a_node_with_a_device_of_its_own_is_never_heard_on_the_card() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("routed");
    let silent = "node t ctl.transport bpm=120 autoplay=0\n";
    let (first, second) = (scratch.write("a.oj", silent), scratch.write("b.oj", TONE));
    // Chosen when the patch was played by itself.
    let routes = scratch.write("routes", &format!("out\tnull-44100\t{second}\n"));
    let capture = scratch.path("heard.wav");
    let mut serving = Serving::start_with(&first, &["--capture", &capture], &routes);
    let mut client = Client::new(&first);
    client.readies(&second);
    // At a beat, the thread that makes the sound goes over before the service.
    client.does("transport play");
    client.does("next go at 0.5");
    client.hears("next on ");
    let mut next = Client::new(&second);
    wait(400);
    let said = next.does("audio").join("\n");
    assert!(said.contains("null-44100"), "{said}");
    // And while it rings out behind the first one again.
    next.readies(&first);
    next.does("next go");
    wait(400);
    Client::new(&first).does("stop");
    assert!(serving.0.wait().unwrap().success());
    let most = left(&capture)
        .iter()
        .fold(0.0f32, |most, s| most.max(s.abs()));
    assert_eq!(most, 0.0);
}

#[test]
fn a_note_for_a_patch_that_waits_is_refused_and_one_just_after_the_change_is_on_time() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("early");
    let (first, second) = (scratch.write("a.oj", KEYS), scratch.write("b.oj", KEYS));
    let capture = scratch.path("heard.wav");
    let served = serve_here(&first, &oj::midi::Virtual::default(), &capture);
    let mut client = Client::new(&first);
    client.readies(&second);
    let mut next = Client::new(&second);
    let (ok, why) = next.ask("note keys on 69 0.8");
    assert!(!ok && why[0].contains("does not play now"), "{why:?}");
    // One key before the change and one right after it.
    client.does("note keys on 76 0.8");
    wait(300);
    client.does("note keys off 76");
    client.does("next go");
    next.does("note keys on 69 0.8");
    wait(300);
    assert!(!client.ask("note keys on 72 0.8").0, "it rings out");
    next.does("note keys off 69");
    wait(300);
    next.does("stop");
    served.join().unwrap().unwrap();
    let heard = left(&capture);
    let (_, off, _, _) = stretch(&tone(&heard, 659.26));
    let (on, to, _, _) = stretch(&tone(&heard, 440.0));
    assert!(on <= off + 4 && on + 4 >= off, "off at {off}, on at {on}");
    assert!((13..22).contains(&(to - on)), "{on} to {to}");
}

/// An `oj serve` that is killed when the test ends.
struct Serving(Child);

impl Serving {
    fn start(patch: &str) -> Serving {
        Serving::start_with(patch, &[], "")
    }

    fn start_with(patch: &str, args: &[&str], routes: &str) -> Serving {
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch, "--device", "null"])
            .args(args)
            .env("OJ_STORE", "")
            .env("OJ_ROUTES", routes)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let serving = Serving(child);
        until("it listens", || {
            oj::serve::connect(Path::new(patch)).is_ok()
        });
        serving
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn after_a_crash_the_song_that_was_heard_goes_on_and_no_other() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("crash");
    let (first, second) = (scratch.write("a.oj", CLICKS), scratch.write("b.oj", CLICKS));
    let left = |patch: &str| std::fs::read_to_string(format!("{patch}.left")).unwrap_or_default();
    // An engine that crashed in it before is no reason to begin in the middle,
    // but where it was is kept until it plays: it may be called off.
    scratch.write(
        "b.oj.left",
        &format!("{} 0\nt playing 64 0\n", u64::MAX / 2),
    );
    let serving = Serving::start(&first);
    let mut client = Client::new(&first);
    client.does("transport play");
    client.readies(&second);
    until("where it is, is written", || {
        left(&first).contains("t playing")
    });
    assert!(left(&second).contains("t playing 64"));
    client.does("next go play");
    until("the next one's is", || {
        let left = left(&second);
        left.contains("t playing") && !left.contains("t playing 64")
    });
    // Each patch has a thread of its own that writes.
    until("the first one's is gone", || left(&first).is_empty());
    // Killed right after, with the first one ringing out.
    drop(serving);
    for (patch, plays) in [(&second, true), (&first, false)] {
        let serving = Serving::start(patch);
        let said = Client::new(patch).does("transport").join("\n");
        assert_eq!(said.contains("t playing"), plays, "{patch}: {said}");
        assert!(!said.contains("position=64"), "{said}");
        drop(serving);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn the_app_keeps_the_engine_across_the_change() {
    let _quiet = quiet::beside();
    let scratch = Scratch::new("keeper");
    let (first, second) = (scratch.write("a.oj", CLICKS), scratch.write("b.oj", CLICKS));
    let mut serving = Serving::start(&first);
    let app = std::process::id();
    let mut client = Client::new(&first);
    client.does(&format!("keeper 1 {app}"));
    client.readies(&second);
    client.does("next go");
    let mut next = Client::new(&second);
    next.does(&format!("keeper again 1 {app}"));
    client.leaves();
    wait(2_500);
    assert!(serving.0.try_wait().unwrap().is_none(), "the app is here");
    // Gone without a word: it ends once it is quiet, from its new patch.
    next.leaves();
    let gone = Instant::now();
    while serving.0.try_wait().unwrap().is_none() {
        assert!(gone.elapsed() < Duration::from_secs(20), "it never ended");
        wait(20);
    }
}

#[test]
fn an_instrument_that_is_tried_has_the_keys_and_leaves_the_patch_as_it_was() {
    let _quiet = quiet::alone();
    let scratch = Scratch::new("trial");
    let patch = scratch.write("a.oj", KEYS);
    let capture = scratch.path("heard.wav");
    let devices = oj::midi::Virtual::default();
    devices.plug("Keys");
    let served = serve_here(&patch, &devices, &capture);
    until("the keys are opened", || devices.is_open("Keys"));
    wait(100);
    let mut client = Client::new(&patch);
    let strikes = |key: u8| {
        devices.send("Keys", &[0x90, key, 100]);
        wait(300);
        devices.send("Keys", &[0x80, key, 0]);
        wait(500);
    };
    // An octave up, so that who plays is told by what is heard.
    client.does("trial instrument.trumpet level=0.5 transpose=12");
    strikes(69);
    client.told.clear();
    client.does("trial off");
    // Through an effect that lets nothing by, the keys are silent.
    client.does("trial instrument.trumpet transpose=12 through audio.gain gain=0");
    strikes(69);
    client.does("trial off");
    strikes(69);
    // One that leaves with a trial on gives the keys back.
    let mut other = Client::new(&patch);
    other.does("trial instrument.trumpet transpose=12");
    other.leaves();
    wait(200);
    strikes(69);
    assert!(!client.does("patch").join("\n").contains("trumpet"));
    client.does("stop");
    served.join().unwrap().unwrap();
    assert_eq!(std::fs::read_to_string(&patch).unwrap(), KEYS);

    let heard = left(&capture);
    let own = tone(&heard, 440.0);
    let strikes: Vec<usize> = (1..own.len())
        .filter(|&n| own[n - 1] <= 0.01 && own[n] > 0.01)
        .collect();
    assert_eq!(strikes.len(), 2, "{own:.3?}");
    // The patch was silent under the first key, and the trumpet was not.
    let loudest = |from: usize, to: usize| {
        let some =
            &heard[(strikes[0].saturating_sub(from)) * RATE / 50..(strikes[0] - to) * RATE / 50];
        some.iter().fold(0.0f32, |most, s| most.max(s.abs()))
    };
    assert!(loudest(100, 42) > 0.02, "{}", loudest(100, 42));
    // Nor was anything heard through what lets nothing by.
    assert!(loudest(30, 2) < 0.001, "{}", loudest(30, 2));
}
