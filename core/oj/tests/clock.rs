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
