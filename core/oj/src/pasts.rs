//! What the speakers of a served patch played last ([`oj_core::past`]), so
//! that what was just heard can be kept as a sound.
//!
//! The memory a speaker writes to is made on a thread of its own when the
//! speaker comes, and let go on one when it goes, so neither holds up the
//! sound. A stretch that is kept is copied out in pieces, with the stage let
//! go between them, and made into a file on a thread that does nothing else.
//! A render holds nothing: nobody listened to it.

use crate::recorder::{make_take, Take};
use oj_core::past::{Cut, Past, Which, SPEAKERS};
use oj_core::{Io, Step};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Instant;

/// What one speaker played, or the memory for it that is still being made.
enum Held {
    /// Nobody listens, or [`SPEAKERS`] others are held.
    Nothing,
    Coming(Receiver<Vec<f32>>),
    Here(Past),
}

/// What the speakers of a patch played last.
#[derive(Default)]
pub struct Pasts {
    nodes: HashMap<String, Held>,
    /// The rate the patch is heard at; none while nobody listens.
    rate: Option<u32>,
}

impl Pasts {
    /// Hold what each speaker plays from now on, at `rate`.
    pub fn serve(&mut self, rate: u32) {
        if self.rate == Some(rate) {
            return;
        }
        self.rate = Some(rate);
        let gone: Vec<Held> = (self.nodes.values_mut())
            .map(|held| std::mem::replace(held, Held::Nothing))
            .collect();
        std::thread::spawn(move || drop(gone));
        let mut nodes: Vec<String> = self.nodes.keys().cloned().collect();
        nodes.sort();
        self.hold(nodes.iter().map(String::as_str));
    }

    /// The speakers of the program that runs now. One that stays keeps what
    /// it played.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: Vec<&str> = nodes.collect();
        let keep: std::collections::HashSet<&str> = nodes.iter().copied().collect();
        let gone: Vec<Held> = (self.nodes)
            .extract_if(|node, _| !keep.contains(node.as_str()))
            .map(|(_, held)| held)
            .collect();
        // Memory of a minute of sound goes back to the system on a thread.
        if !gone.is_empty() && self.rate.is_some() {
            std::thread::spawn(move || drop(gone));
        }
        for node in &nodes {
            if !self.nodes.contains_key(*node) {
                self.nodes.insert(node.to_string(), Held::Nothing);
            }
        }
        self.hold(nodes.into_iter());
    }

    /// Give the first of `nodes` that hold nothing memory to be held in, as
    /// long as there is room.
    fn hold<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let Some(rate) = self.rate else { return };
        let held = |held: &&Held| !matches!(held, Held::Nothing);
        let mut room = SPEAKERS.saturating_sub(self.nodes.values().filter(held).count());
        for node in nodes {
            if room == 0 {
                return;
            }
            if let Some(held @ Held::Nothing) = self.nodes.get_mut(node) {
                *held = Held::Coming(memory(rate));
                room -= 1;
            }
        }
    }

    pub(crate) fn rename(&mut self, from: &str, to: &str) {
        if let Some(held) = self.nodes.remove(from) {
            self.nodes.insert(to.to_string(), held);
        }
    }

    /// Give each speaker the memory that was made for it. Called off the
    /// audio clock.
    pub fn collect(&mut self) {
        let Some(rate) = self.rate else { return };
        for held in self.nodes.values_mut() {
            if let Held::Coming(made) = held
                && let Ok(memory) = made.try_recv()
            {
                *held = Held::Here(Past::with(rate, memory));
            }
        }
    }

    /// The speaker `node` plays a block.
    pub(crate) fn hear(&mut self, node: &str, step: &Step, io: &Io<'_>) {
        if self.rate.is_none() {
            return;
        }
        if let Some(Held::Here(past)) = self.nodes.get_mut(node) {
            past.step(step, io);
        }
    }

    /// What was asked for at the `keep` of a speaker since this was last
    /// called, and of which.
    pub fn asked(&mut self) -> Vec<(String, Which)> {
        (self.nodes.iter_mut())
            .filter_map(|(node, held)| match held {
                Held::Here(past) => Some((node.clone(), past.asked()?)),
                Held::Nothing | Held::Coming(_) => None,
            })
            .collect()
    }

    /// Bars of `long` frames began on these frames of the last block, which
    /// had `frames`, and are heard `late` frames after.
    pub(crate) fn bars(&mut self, (bars, long): (&[u32], f32), frames: usize, late: u32) {
        for held in self.nodes.values_mut() {
            if let Held::Here(past) = held {
                for bar in bars {
                    past.bar(frames, *bar as usize + late as usize, long);
                }
            }
        }
    }

    /// What the speaker `node` played last.
    pub fn get(&self, node: &str) -> Option<&Past> {
        match self.nodes.get(node)? {
            Held::Here(past) => Some(past),
            Held::Nothing | Held::Coming(_) => None,
        }
    }
}

/// Memory for what a speaker plays at `rate`, made on a thread and written
/// to once, so that no block is the first to touch it. Where no thread can
/// be started it is made here.
fn memory(rate: u32) -> Receiver<Vec<f32>> {
    let (give, made) = mpsc::sync_channel(1);
    let make = move || {
        let mut memory: Vec<f32> = Vec::with_capacity(Past::samples(rate));
        memory.resize(memory.capacity(), f32::MIN_POSITIVE);
        memory.clear();
        let _ = give.send(memory);
    };
    let _ = std::thread::Builder::new()
        .name("oj past".into())
        .spawn(make.clone())
        .map_err(|_| make());
    made
}

/// A stretch that was copied out, to be made into a file.
struct Kept {
    node: String,
    name: String,
    number: u64,
    rate: u32,
    samples: Vec<f32>,
}

/// Makes the files of what is kept, one after another, off the service's
/// thread.
#[derive(Default)]
pub struct Keeper {
    thread: Option<(Sender<Kept>, Receiver<Take>)>,
    /// How many were asked for, and how many of their files are made.
    asked: u64,
    made: u64,
}

impl Keeper {
    /// Copy `cut` of what `node` played out of `past`, a piece at each call
    /// of it, and make a file called `name` of it, kept in `keep_in`. The
    /// number it is told under.
    pub fn keep(
        &mut self,
        (node, name): (&str, String),
        (cut, rate): (Cut, u32),
        keep_in: PathBuf,
        mut piece: impl FnMut(&Cut, usize, &mut Vec<f32>) -> Option<usize>,
    ) -> Result<u64, String> {
        let mut samples = Vec::with_capacity(cut.frames() * oj_core::past::SIDES);
        let mut at = 0;
        while at < cut.frames() {
            at += piece(&cut, at, &mut samples).ok_or("it is no longer there")?;
        }
        if self.thread.is_none() {
            let (give, kept) = mpsc::channel::<Kept>();
            let (back, made) = mpsc::channel();
            std::thread::Builder::new()
                .name("oj keep".into())
                .spawn(move || {
                    for one in kept {
                        let sides = oj_core::past::SIDES as u16;
                        let folder = Some(keep_in.clone());
                        let mut take = make_take(one.node, &one.samples, sides, one.rate, folder);
                        take.count = one.number;
                        take.name = Some(one.name);
                        let _ = back.send(take);
                    }
                })
                .map_err(|e| format!("cannot start a thread to keep it: {e}"))?;
            self.thread = Some((give, made));
        }
        let Some((give, _)) = &self.thread else {
            return Err("it cannot be kept".into());
        };
        let kept = Kept {
            node: node.to_string(),
            name,
            number: self.asked + 1,
            rate,
            samples,
        };
        give.send(kept)
            .map_err(|_| "the thread that keeps it is gone".to_string())?;
        self.asked += 1;
        Ok(self.asked)
    }

    /// The files made since this was last asked.
    pub fn made(&mut self) -> Vec<Take> {
        let takes: Vec<Take> = match &self.thread {
            Some((_, made)) => made.try_iter().collect(),
            None => Vec::new(),
        };
        self.made += takes.len() as u64;
        takes
    }

    /// Wait until `deadline` for those still being made, as when the service
    /// stops.
    pub fn settle(&mut self, deadline: Instant) -> Vec<Take> {
        let mut takes = self.made();
        while let Some((_, made)) = self.thread.as_ref().filter(|_| self.made < self.asked) {
            let wait = deadline.saturating_duration_since(Instant::now());
            let Ok(take) = made.recv_timeout(wait) else {
                break;
            };
            self.made += 1;
            takes.push(take);
        }
        takes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn held(pasts: &Pasts) -> Vec<String> {
        let mut nodes: Vec<String> = (pasts.nodes.iter())
            .filter(|(_, held)| !matches!(held, Held::Nothing))
            .map(|(node, _)| node.clone())
            .collect();
        nodes.sort();
        nodes
    }

    /// A song with a speaker for each of its tracks: the first ones are
    /// held, and one that goes makes room for another.
    #[test]
    fn no_more_speakers_are_held_than_there_is_room_for() {
        let nodes: Vec<String> = (0..SPEAKERS + 3).map(|i| format!("out{i:02}")).collect();
        let names = || nodes.iter().map(String::as_str);
        let mut pasts = Pasts::default();
        pasts.prepare(names());
        assert!(held(&pasts).is_empty());
        pasts.serve(100);
        assert_eq!(held(&pasts), nodes[..SPEAKERS]);
        pasts.prepare(names().skip(1));
        assert_eq!(held(&pasts), nodes[1..=SPEAKERS]);
        // Another sound card, another rate: as many are held as before.
        pasts.serve(200);
        assert_eq!(held(&pasts), nodes[1..=SPEAKERS]);
    }
}
