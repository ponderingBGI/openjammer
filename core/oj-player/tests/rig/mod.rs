//! A patch of a transport and a player, run by the engine as a host does it.
#![allow(dead_code)]

pub mod tune;

use oj_core::{compile, parse_kind, Engine, Io, Kinds, Patch, Runner, Step};
use oj_player::{Grid, Head, Key, Players, PART};
use oj_transport::{Command, Transports};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const RATE: u32 = 48_000;
pub const BLOCK: usize = 128;
pub const SONG: Key = [1; 32];
/// The outputs of a player, which tell its step from the transport's.
const OUTS: usize = 11;
/// Somebody at the headphones.
const HEAR: &str = "kind test.hear\nin audio stream formats=2,1\n";

struct Hosts {
    transports: Transports,
    players: Players,
    key: Option<Key>,
    /// The longest a block of the player took, and all of them.
    worst: Duration,
    spent: Duration,
}

impl Runner for Hosts {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        match step.outs.len() {
            OUTS => {
                self.players.name("p", self.key);
                let begun = Instant::now();
                self.players.run("p", step, io);
                let took = begun.elapsed();
                self.worst = self.worst.max(took);
                self.spent += took;
            }
            0 => {}
            _ => self.transports.run("t", step, io),
        }
    }
}

pub struct Rig {
    engine: Engine,
    hosts: Hosts,
    inputs: BTreeMap<String, usize>,
    frame: u64,
    /// What sounded, left and right.
    pub heard: Vec<[f32; 2]>,
    /// What the headphones heard.
    pub ears: Vec<[f32; 2]>,
    /// The frames beats and first beats were given on.
    pub beats: Vec<u64>,
    pub lines: Vec<u64>,
    pub block: usize,
}

/// A song in the parts a host gives it in.
pub fn parts(samples: &[f32], channels: usize) -> impl Iterator<Item = Arc<Vec<f32>>> + '_ {
    let parts = samples.chunks(PART * channels);
    parts.map(|part| Arc::new(part.to_vec()))
}

impl Rig {
    /// A player beside a transport that stands still, with `inputs` set.
    pub fn new(bpm: f32, inputs: &str) -> Rig {
        Rig::with(bpm, inputs, true)
    }

    /// The same, with somebody at the headphones or not.
    pub fn with(bpm: f32, inputs: &str, ears: bool) -> Rig {
        let texts =
            [oj_transport::KIND, oj_player::KIND, HEAR].map(|text| parse_kind(text).unwrap());
        let names = texts[1].ins.iter().enumerate();
        let names = names.map(|(at, port)| (port.name.clone(), at)).collect();
        let kinds: Kinds = texts
            .map(|kind| (kind.id.clone(), kind))
            .into_iter()
            .collect();
        let mut text = format!(
            "node t ctl.transport bpm={bpm} autoplay=0\nnode p audio.player {inputs}\nnode e test.hear"
        );
        if ears {
            text += "\nwire p.ears -> e.audio";
        }
        let program = compile(&Patch::parse_with(&text, &kinds).unwrap(), &kinds).unwrap();
        let mut hosts = Hosts {
            transports: Transports::default(),
            players: Players::default(),
            key: Some(SONG),
            worst: Duration::ZERO,
            spent: Duration::ZERO,
        };
        hosts.transports.prepare(["t"].into_iter());
        hosts.players.prepare(["p"].into_iter());
        Rig {
            engine: Engine::new(program, RATE as f32, 256),
            hosts,
            inputs: names,
            frame: 0,
            heard: Vec::new(),
            ears: Vec::new(),
            beats: Vec::new(),
            lines: Vec::new(),
            block: BLOCK,
        }
    }

    pub fn players(&mut self) -> &mut Players {
        &mut self.hosts.players
    }

    /// Have the player name another song.
    pub fn name(&mut self, key: Option<Key>) {
        self.hosts.key = key;
    }

    /// Give it a whole song.
    pub fn song(&mut self, key: Key, rate: u32, channels: usize, samples: &[f32], grid: Grid) {
        self.song_with(key, rate, channels, samples, grid, Vec::new());
    }

    pub fn song_with(
        &mut self,
        key: Key,
        rate: u32,
        channels: usize,
        samples: &[f32],
        grid: Grid,
        onsets: Vec<u32>,
    ) {
        let frames = (samples.len() / channels) as u64;
        let players = &mut self.hosts.players;
        players.begin(
            key,
            Head {
                rate,
                channels,
                frames,
            },
        );
        for part in parts(samples, channels) {
            players.part(&key, part);
        }
        players.end(&key, grid, onsets);
    }

    pub fn ask(&mut self, command: Command) {
        self.hosts.transports.ask("t", command).unwrap();
    }

    fn step(&self, outs: usize) -> &Step {
        let mut steps = self.engine.program().steps.iter();
        steps
            .find(|step| !step.outs.is_empty() && (step.outs.len() == OUTS) == (outs == OUTS))
            .unwrap()
    }

    pub fn set(&mut self, input: &str, value: f32) {
        let slot = self.step(OUTS).ins[self.inputs[input]].slot;
        self.engine.put(slot, &[value]);
    }

    pub fn tempo(&mut self, bpm: f32) {
        let slot = self.step(0).ins[4].slot;
        self.engine.put(slot, &[bpm]);
    }

    /// Count so many bars in before the transport plays.
    pub fn count_in(&mut self, bars: f32) {
        let slot = self.step(0).ins[8].slot;
        self.engine.put(slot, &[bars]);
    }

    /// The transport goes round between two of its beats.
    pub fn round(&mut self, from: f32, to: f32) {
        for (input, value) in [(9, 1.0), (10, from), (11, to)] {
            let slot = self.step(0).ins[input].slot;
            self.engine.put(slot, &[value]);
        }
    }

    pub fn fire(&mut self, input: &str, value: f32) {
        let node = self.step(OUTS).node;
        assert!(self.engine.fire(node, self.inputs[input], value));
    }

    /// Tell it to play on: it was `at` seconds along, `gone` seconds ago.
    pub fn resume(&mut self, at: f32, gone: f32) {
        let event = oj_core::Event {
            frame: 0,
            data: [(at + gone).to_bits(), gone.to_bits(), 0],
        };
        let node = self.step(OUTS).node;
        assert!(self.engine.give_event(node, self.inputs["resume"], event));
    }

    pub fn value(&self, out: usize) -> f32 {
        self.engine.value(self.step(OUTS).outs[out]).unwrap()
    }

    pub fn playing(&self) -> bool {
        self.value(1) == 1.0
    }

    pub fn waiting(&self) -> bool {
        self.value(2) == 1.0
    }

    pub fn listening(&self) -> bool {
        self.value(10) == 1.0
    }

    pub fn position(&self) -> f32 {
        self.value(3)
    }

    /// The longest a block of the player took since this was asked last, and
    /// what they took together.
    pub fn took(&mut self) -> (Duration, Duration) {
        let hosts = &mut self.hosts;
        (
            std::mem::take(&mut hosts.worst),
            std::mem::take(&mut hosts.spent),
        )
    }

    pub fn frame(&self) -> u64 {
        self.frame
    }

    /// Run on by so many frames, in blocks.
    pub fn run(&mut self, frames: usize) {
        let mut left = frames;
        while left > 0 {
            let run = left.min(self.block);
            self.hosts.transports.begin(self.frame, run);
            self.engine.block(&mut self.hosts, run);
            let step = self.step(OUTS).clone();
            let index = self
                .engine
                .program()
                .steps
                .iter()
                .position(|s| s.node == step.node);
            let (frame, node) = (self.frame, index.unwrap());
            let (heard, beats, lines) = (&mut self.heard, &mut self.beats, &mut self.lines);
            let ears = &mut self.ears;
            self.engine.step(oj_core::AUDIO, node, run, |step, io| {
                let at = heard.len();
                for (list, out) in [(&mut *heard, 0), (ears, 9)] {
                    list.resize(at + run, [0.0; 2]);
                    for channel in 0..2 {
                        let out = io.channel_out(step, out, channel);
                        (list[at..].iter_mut().zip(out)).for_each(|(to, s)| to[channel] = *s);
                    }
                }
                for (out, list) in [(6, beats), (7, lines)] {
                    let input = oj_core::Input {
                        slot: step.outs[out],
                        ..step.ins[1]
                    };
                    list.extend(io.events(&input).iter().map(|e| frame + e.frame as u64));
                }
            });
            self.frame += run as u64;
            left -= run;
        }
    }

    pub fn seconds(&mut self, seconds: f64) {
        self.run((seconds * RATE as f64).round() as usize);
    }

    /// How much two neighbouring frames differ at the most, since `from`.
    pub fn steepest(&self, from: usize) -> f32 {
        let pairs = self.heard[from..].windows(2);
        pairs.map(|w| (w[1][0] - w[0][0]).abs()).fold(0.0, f32::max)
    }
}

/// A sine in stereo, the right a quarter turn on.
pub fn sine(hz: f64, rate: u32, seconds: f64) -> Vec<f32> {
    let frames = (rate as f64 * seconds) as usize;
    let turn = |n: usize| std::f64::consts::TAU * hz * n as f64 / rate as f64;
    (0..frames)
        .flat_map(|n| [turn(n).sin() as f32 * 0.5, turn(n).cos() as f32 * 0.5])
        .collect()
}

/// Something that never repeats, so that each place can be told from others.
pub fn noise(frames: usize) -> Vec<f32> {
    let mut seed = 1u32;
    let mut next = move || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 8) as f32 / (1 << 24) as f32 - 0.5
    };
    (0..frames * 2).map(|_| next()).collect()
}
