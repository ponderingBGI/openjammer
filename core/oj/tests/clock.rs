//! Playing in time with drum machines over MIDI's clock, with virtual ones in
//! their place.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use oj::midi::Virtual;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

struct Stage {
    dir: PathBuf,
    lines: Receiver<String>,
    write: Box<dyn Write>,
    machines: Virtual,
    served: Option<std::thread::JoinHandle<()>>,
}

impl Stage {
    fn new(name: &str, machines: &[&str]) -> Stage {
        let dir = std::env::temp_dir().join(format!("oj-clock-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let patch = dir.join("live.oj");
        std::fs::write(&patch, "node t ctl.transport bpm=100 autoplay=0\n").unwrap();
        let devices = Virtual::default();
        machines.iter().for_each(|name| devices.plug(name));
        let options = oj::serve::Options {
            patch: patch.clone(),
            kinds: Vec::new(),
            sample_rate: 48_000,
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
        listening.recv_timeout(Duration::from_secs(60)).unwrap();
        let (read, write) = oj::serve::connect(&patch).unwrap();
        let (tell, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in read.lines().map_while(Result::ok) {
                if tell.send(line).is_err() {
                    return;
                }
            }
        });
        Stage {
            dir,
            lines,
            write: Box::new(write),
            machines: devices,
            served: Some(served),
        }
    }

    fn ask(&mut self, line: &str) -> Vec<String> {
        writeln!(self.write, "{line}").unwrap();
        self.write.flush().unwrap();
        let mut answer = Vec::new();
        loop {
            let said = self.lines.recv_timeout(Duration::from_secs(20)).unwrap();
            match said.as_str() {
                "ok" => return answer,
                "refused" => panic!("{line}: {answer:?}"),
                _ => answer.push(said),
            }
        }
    }

    /// Ask until an answer holds `part`.
    fn hears(&mut self, line: &str, part: &str) {
        let since = Instant::now();
        loop {
            let said = self.ask(line);
            if said.iter().any(|said| said.contains(part)) {
                return;
            }
            assert!(
                since.elapsed() < Duration::from_secs(20),
                "{part}: {said:?}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = writeln!(self.write, "stop");
        if let Some(served) = self.served.take() {
            let _ = served.join();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A machine that sends its clock until it is dropped, and what it does.
struct Playing(mpsc::Sender<Vec<u8>>);

impl Playing {
    fn new(machines: &Virtual, name: &'static str, bpm: f64) -> Playing {
        let (tell, told) = mpsc::channel::<Vec<u8>>();
        let machines = machines.clone();
        std::thread::spawn(move || {
            let mut at = Instant::now();
            loop {
                std::thread::sleep(at.saturating_duration_since(Instant::now()));
                machines.send(name, &[0xf8]);
                at += Duration::from_secs_f64(60.0 / bpm / 24.0);
                loop {
                    match told.try_recv() {
                        Ok(bytes) => drop(machines.send(name, &bytes)),
                        Err(mpsc::TryRecvError::Empty) => break,
                        Err(_) => return,
                    }
                }
            }
        });
        Playing(tell)
    }

    fn does(&self, bytes: &[u8]) {
        self.0.send(bytes.to_vec()).unwrap();
    }
}

#[test]
fn a_machine_leads_and_the_song_goes_on_when_it_is_gone() {
    let mut stage = Stage::new("leads", &["Rhythm 28:0"]);
    stage.hears("clock", r#"clock "Rhythm" leads=no follows=off"#);
    let machine = Playing::new(&stage.machines, "Rhythm 28:0", 126.0);
    stage.hears("clock", r#"clock "Rhythm" leads=off follows=off"#);
    stage.hears("transport", "bpm=100");
    stage.ask(r#"clock from "Rhythm""#);
    stage.hears("clock", r#"clock "Rhythm" leads=on follows=off"#);
    stage.hears(
        "transport",
        "stopped position=0.000000 bar=1 beat=1 bpm=126",
    );
    machine.does(&[0xfa]);
    stage.hears("transport", "playing");
    machine.does(&[0xfc]);
    stage.hears("transport", "paused");
    // Moved to bar 9, and on from there.
    machine.does(&[0xf2, 0, 1]);
    stage.hears("transport", "paused position=32.000000 bar=9");
    machine.does(&[0xfb]);
    stage.hears("transport", "bar=9 beat=2");
    // Pulses that come late on a busy computer say another tempo for a moment.
    stage.hears("transport", "bpm=126");
    // Pulled out, the song plays on at the tempo it has.
    stage.machines.unplug("Rhythm 28:0");
    stage.hears("clock", r#"clock "Rhythm" leads=on follows=no waits=1"#);
    stage.hears("transport", "bar=10");
    stage.hears("transport", "bpm=126");
    // Plugged in again, under another number, it leads again.
    drop(machine);
    stage.machines.plug("Rhythm 32:0");
    let _machine = Playing::new(&stage.machines, "Rhythm 32:0", 90.0);
    stage.hears("transport", "bpm=90");
    stage.ask(r#"clock off "Rhythm""#);
    stage.hears("clock", r#"clock "Rhythm" leads=off follows=off"#);
}

#[test]
fn machines_follow_from_the_first_pulse_and_one_that_joins_starts_on_a_bar() {
    let mut stage = Stage::new("follow", &["Bass", "Rhythm"]);
    stage.hears("clock", r#"clock "Rhythm" leads=no follows=off"#);
    stage.ask(r#"clock to "Rhythm""#);
    let sent = |stage: &Stage, name: &str| stage.machines.sent(name);
    let bytes = |stage: &Stage, name: &str| -> Vec<Vec<u8>> {
        let sent = sent(stage, name).into_iter().map(|(_, bytes)| bytes);
        sent.filter(|bytes| bytes[0] != 0xf8).collect()
    };
    // The pulses come before it plays.
    while sent(&stage, "Rhythm").len() < 30 {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(bytes(&stage, "Rhythm").is_empty());
    stage.ask("transport play");
    stage.hears("transport", "beat=2");
    stage.ask(r#"clock to "Bass""#);
    stage.hears("transport", "bar=2 beat=2");
    stage.ask("transport stop");
    while bytes(&stage, "Bass").len() < 3 {
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(bytes(&stage, "Rhythm"), [vec![0xfa], vec![0xfc]]);
    // Bar 2 begins with the 16th sixteenth note.
    assert_eq!(
        bytes(&stage, "Bass"),
        [vec![0xf2, 16, 0], vec![0xfb], vec![0xfc]]
    );
    // 24 pulses in every beat, for 4 beats at 100 beats a minute. It played
    // for 5, but the stop can come before the pulse on the last of them.
    let all = sent(&stage, "Rhythm");
    let start = all.iter().position(|(_, bytes)| bytes[0] == 0xfa).unwrap();
    let stop = all.iter().position(|(_, bytes)| bytes[0] == 0xfc).unwrap();
    let pulses: Vec<Instant> = all[start + 1..stop].iter().map(|(at, _)| *at).collect();
    let long = pulses[96].duration_since(pulses[0]).as_secs_f64();
    assert!((long - 2.4).abs() < 0.03, "{long}");
    // One that leads is not sent its own clock back.
    stage.ask(r#"clock from "Rhythm""#);
    stage.hears("clock", r#"clock "Rhythm" leads=on follows=off waits=1"#);
}

/// What a machine was sent but its clock, from the message at `from` on.
fn played(machines: &Virtual, name: &str, from: usize) -> Vec<Vec<u8>> {
    let sent = machines.sent(name).into_iter().map(|(_, bytes)| bytes);
    sent.filter(|bytes| bytes[0] < 0xf0).skip(from).collect()
}

/// Wait until a machine was sent `last`, and give what it was sent since
/// `from`.
fn until(machines: &Virtual, name: &str, from: usize, last: &[u8]) -> Vec<Vec<u8>> {
    let since = Instant::now();
    loop {
        let sent = played(machines, name, from);
        if sent.iter().any(|bytes| bytes == last) {
            return sent;
        }
        assert!(since.elapsed() < Duration::from_secs(20), "{sent:02x?}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// How many messages say "let go of everything" as notes begin.
const BEGIN: usize = 48;

#[test]
fn notes_and_controllers_go_out_to_the_machine_that_is_named() {
    let mut stage = Stage::new("notes", &["Volca Keys 20:0", "Rhythm 28:0"]);
    let machines = stage.machines.clone();
    for op in [
        "node k keys.in",
        "node synth midi.out name=\"volca keys\" channel=3 program=5 map=\"k1=74\"",
        "wire k.notes -> synth.notes",
        "wire k.sustain -> synth.sustain",
    ] {
        stage.ask(op);
    }
    // The program, and where the knob stands, before any note.
    let sent = until(&machines, "Volca Keys 20:0", 0, &[0xb2, 74, 0]);
    assert_eq!(sent[..3], [[0xb0, 64, 0], [0xe0, 0, 64], [0xb0, 123, 0]]);
    assert_eq!(sent[BEGIN..], [vec![0xc2, 4], vec![0xb2, 74, 0]]);
    let from = sent.len();
    stage.ask("note k on 60 1");
    stage.ask("set synth.k1 0.5");
    stage.ask("note k off 60");
    let sent = until(&machines, "Volca Keys 20:0", from, &[0x82, 60, 0]);
    let (knob, notes): (Vec<_>, Vec<_>) = sent.iter().partition(|bytes| bytes[0] == 0xb2);
    assert_eq!(knob, [&[0xb2, 74, 64]]);
    assert_eq!(notes, [&[0x92, 60, 127], &[0x82, 60, 0]]);
    // Nobody else is played.
    assert!(machines.sent("Rhythm 28:0").is_empty());

    // Another sound, and one that was away has it when it is back.
    let from = from + sent.len();
    stage.ask("set synth.program 9");
    until(&machines, "Volca Keys 20:0", from, &[0xc2, 8]);
    stage.ask("note k on 64 1");
    until(&machines, "Volca Keys 20:0", from, &[0x92, 64, 127]);
    machines.unplug("Volca Keys 20:0");
    std::thread::sleep(Duration::from_millis(700));
    let from = played(&machines, "Volca Keys 20:0", 0).len();
    machines.plug("Volca Keys 20:0");
    let sent = until(&machines, "Volca Keys 20:0", from, &[0xb2, 74, 64]);
    assert_eq!(sent[BEGIN..], [vec![0xc2, 8], vec![0xb2, 74, 64]]);

    // A node that goes lets go of its keys and its pedal.
    let from = from + sent.len();
    stage.ask("note k on 67 1");
    stage.ask("note k cc 64 1");
    until(&machines, "Volca Keys 20:0", from, &[0xb2, 64, 127]);
    stage.ask("del synth");
    let sent = until(&machines, "Volca Keys 20:0", from, &[0xb2, 64, 0]);
    assert!(sent.contains(&vec![0x82, 67, 0]), "{sent:02x?}");
}

/// A knob can be the pedal or a bend: nothing else would take it back.
#[test]
fn a_pedal_and_a_bend_that_knobs_hold_come_to_rest() {
    let mut stage = Stage::new("knobs", &["Volca Keys"]);
    let machines = stage.machines.clone();
    stage.ask("node synth midi.out name=\"Volca Keys\" map=\"k1=64 k2=bend@3 k3=74\" k2=0.5");
    let from = until(&machines, "Volca Keys", 0, &[0xb0, 74, 0]).len();
    stage.ask("set synth.k1 1");
    stage.ask("set synth.k3 1");
    until(&machines, "Volca Keys", from, &[0xb0, 74, 127]);
    let from = from + until(&machines, "Volca Keys", from, &[0xb0, 64, 127]).len();
    stage.ask("set synth.map \"k2=bend@3 k3=74\"");
    until(&machines, "Volca Keys", from, &[0xb0, 64, 0]);
    stage.ask("set synth.k2 1");
    let bent = until(&machines, "Volca Keys", from, &[0xe2, 127, 127]);
    stage.ask("del synth");
    let from = from + bent.len();
    let sent = until(&machines, "Volca Keys", from, &[0xe2, 0, 64]);
    assert_eq!(sent, [[0xe2, 0, 64]]);
}

/// The wheel is left down on a machine that is played no more.
#[test]
fn a_wheel_that_is_up_goes_down_when_the_engine_ends() {
    let mut stage = Stage::new("wheel", &["Volca Keys"]);
    let machines = stage.machines.clone();
    stage.ask("node synth midi.out name=\"Volca Keys\" wheel=1");
    let from = until(&machines, "Volca Keys", 0, &[0xb0, 1, 127]).len();
    drop(stage);
    let sent = until(&machines, "Volca Keys", from, &[0xb0, 1, 0]);
    assert_eq!(sent, [[0xb0, 1, 0]]);
}

/// Grouping a synthesizer while a key is down: the machine hears nothing of it.
#[test]
fn a_key_sounds_on_when_its_node_goes_into_a_group() {
    let mut stage = Stage::new("group", &["Volca Keys"]);
    let machines = stage.machines.clone();
    stage.ask("node k keys.in");
    stage.ask("node synth midi.out name=\"Volca Keys\" program=5");
    stage.ask("wire k.notes -> synth.notes");
    let from = until(&machines, "Volca Keys", 0, &[0xc0, 4, 0][..2]).len();
    stage.ask("note k on 60 1");
    let from = from + until(&machines, "Volca Keys", from, &[0x90, 60, 127]).len();
    stage.ask("group rack.synth rack synth");
    std::thread::sleep(Duration::from_millis(300));
    stage.ask("note k off 60");
    let sent = until(&machines, "Volca Keys", from, &[0x80, 60, 0]);
    assert_eq!(sent, [[0x80, 60, 0]]);
}

#[test]
fn a_key_that_is_down_is_let_go_when_the_engine_ends() {
    let mut stage = Stage::new("ends", &["Volca Keys"]);
    let machines = stage.machines.clone();
    stage.ask("node k keys.in");
    stage.ask("node synth midi.out name=\"Volca Keys\"");
    stage.ask("wire k.notes -> synth.notes");
    until(&machines, "Volca Keys", 0, &[0xbf, 123, 0]);
    stage.ask("note k on 60 1 channel=10");
    until(&machines, "Volca Keys", 0, &[0x99, 60, 127]);
    drop(stage);
    until(&machines, "Volca Keys", 0, &[0x89, 60, 0]);
}

/// Notes of a sequencer and the clock, on one machine: on the beat, both.
#[test]
fn notes_come_on_the_pulse_of_their_beat() {
    let mut stage = Stage::new("beat", &["Rhythm"]);
    let machines = stage.machines.clone();
    stage.ask("node steps note.steps length=1 beats=1");
    stage.ask("node drum midi.out name=\"Rhythm\" channel=10");
    stage.ask("wire steps.notes -> drum.notes");
    stage.ask("clock to \"Rhythm\"");
    until(&machines, "Rhythm", 0, &[0xbf, 123, 0]);
    stage.hears("clock", "follows=on");
    stage.ask("transport play");
    let since = Instant::now();
    let (sent, start) = loop {
        let sent = machines.sent("Rhythm");
        let ons = sent.iter().filter(|(_, bytes)| bytes[0] == 0x99).count();
        let start = sent.iter().position(|(_, bytes)| bytes[..] == [0xfa]);
        if let Some(start) = start.filter(|_| ons > 4) {
            break (sent, start);
        }
        assert!(since.elapsed() < Duration::from_secs(20), "{sent:02x?}");
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut pulse = 0;
    let mut notes = Vec::new();
    for (_, bytes) in &sent[start..] {
        match bytes[0] {
            0xf8 => pulse += 1,
            0x99 => notes.push(pulse),
            _ => {}
        }
    }
    // Right after the pulse that begins each beat.
    let want: Vec<i32> = (0..notes.len() as i32).map(|beat| 24 * beat + 1).collect();
    assert_eq!(notes, want);
}
