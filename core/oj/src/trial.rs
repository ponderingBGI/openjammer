//! An instrument that is played before it is in the patch, or an effect that
//! one is played through: whoever looks for one has it under their keys. It runs beside the patch and is laid over what
//! the patch makes. Nothing of it is written, recorded or said to others.

use crate::blobs::Store;
use crate::kinds::Library;
use crate::play::Player;
use crate::BLOCK;
use oj_notes::{Play, To};
use std::path::Path;

/// The channel drum pads play on, counted from 0.
const PADS: u8 = 9;
/// The controllers of the modulation wheel and the sustain pedal.
const WHEEL: u8 = 1;
const PEDAL: u8 = 64;
/// What a keyboard has beside its keys, and the inputs of an instrument it moves.
const HANDS: [(&str, &str); 3] = [("sustain", "pedal"), ("bend", "bend"), ("wheel", "wheel")];
/// How long one that is left takes to fall silent, in seconds.
const FALLS: f32 = 0.12;
/// The most there are at once: the one that is played, and those that fall.
pub const MOST: usize = 4;

pub struct Trial {
    player: Player,
    /// What is played, as it was asked for: its kind, with what is set on it.
    what: String,
    /// Whether the pads play it too: a drum kit.
    pads: bool,
    level: f32,
    /// How much of the fall is left, from 1 to 0, once it was left.
    falls: Option<f32>,
}

impl Trial {
    /// Make `kind` ready to be played, with its inputs `sets` (`name=value`),
    /// and what it is heard `through`, with its own.
    /// It takes a while: no sound waits for it.
    pub fn new(
        library: &Library,
        beside: &Path,
        rate: u32,
        kind: &str,
        sets: &str,
        through: Option<(&str, &str)>,
        (pads, level): (bool, f32),
    ) -> Result<Trial, Vec<String>> {
        let mut text = format!(
            "node keys midi.in\nnode it {kind} {sets}\nnode out audio.out\n\
             wire keys.notes -> it.notes\n"
        );
        text += &match through {
            Some((effect, sets)) => format!(
                "node by {effect} {sets}\nwire it.audio -> by.audio\nwire by.audio -> out.audio\n"
            ),
            None => "wire it.audio -> out.audio\n".into(),
        };
        let specs = library.shared_specs();
        // The hands that are not on the keys, where it has a place for them.
        let takes = |port: &str| {
            let spec = specs.get(kind);
            spec.is_some_and(|spec| spec.ins.iter().any(|input| input.name == port))
        };
        for (hand, port) in HANDS {
            if takes(port) {
                text += &format!("wire keys.{hand} -> it.{port}\n");
            }
        }
        let patch = oj_core::Patch::parse_with(&text, &specs)
            .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
        let program = oj_core::compile(&patch, &specs)
            .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
        let mut player = Player::new(program, library, rate).map_err(|e| vec![e])?;
        player.sandbox.results.open(false);
        // What it lacks is silent, as it would be in the patch.
        let _ = player.stock(&mut Store::beside(beside));
        player.prime();
        player.warm_audio(usize::MAX);
        Ok(Trial {
            player,
            what: format!("{kind} {sets}"),
            pads,
            level: level.clamp(0.0, 1.0),
            falls: None,
        })
    }

    /// Whether it plays this, by itself: a plugin that is open need not open
    /// again for another of its sounds.
    pub fn is(&self, kind: &str, sets: &str) -> bool {
        self.falls.is_none() && self.what == format!("{kind} {sets}")
    }

    /// Have the plugin that is tried load one of its sounds.
    pub fn sound(&mut self, file: &str, key: &str) -> Result<(), String> {
        self.player.sandbox.plugins.unheard();
        self.player.sandbox.plugins.ask_sound("it", file, key)
    }

    /// It is left: it lets go of its keys and falls silent.
    pub fn leave(&mut self) {
        self.falls.get_or_insert(1.0);
    }

    /// Whether it is silent for good.
    pub fn over(&self) -> bool {
        self.falls.is_some_and(|left| left <= 0.0)
    }

    /// Take what a device played `after` frames from the block that is made
    /// next. True when it is this one's alone and the patch hears none of it:
    /// a key, and for a kit a pad. What lets go is everyone's, for the key may
    /// have been down before.
    pub fn takes(&mut self, after: i64, play: Play) -> bool {
        let own = match play {
            Play::On(channel, ..) => self.falls.is_none() && (channel != PADS || self.pads),
            Play::Bend(..) => self.falls.is_none(),
            Play::Off(..) | Play::Release | Play::Control(_, PEDAL | WHEEL, _) => false,
            _ => return false,
        };
        let there = own || !matches!(play, Play::On(..) | Play::Bend(..));
        if there {
            let frame = (self.player.done() as i64 + after).max(0) as u64;
            let to = To::Node("keys".into());
            let notes = &mut self.player.sandbox.notes;
            match play {
                Play::Off(..) | Play::Release => notes.let_go(frame, to, play, true),
                _ => {
                    let _ = notes.put_arrived(frame, to, play);
                }
            }
        }
        own
    }

    /// Make a block and lay it over `into`, which has `channels` a frame.
    pub fn play(&mut self, frames: usize, rate: f32, into: &mut Vec<f32>, channels: usize) {
        if self.over() {
            return;
        }
        debug_assert!(frames <= BLOCK);
        self.player.advance(frames, &mut |_, _| {});
        let from = self.falls.unwrap_or(1.0);
        let to = self
            .falls
            .map_or(1.0, |left| (left - frames as f32 / (FALLS * rate)).max(0.0));
        self.falls = self.falls.map(|_| to);
        let sandbox = &mut self.player.sandbox;
        let wide = sandbox.channels.max(1);
        // A patch with no output makes nothing: it is heard there too.
        into.resize(into.len().max(frames * channels), 0.0);
        let both = into.chunks_exact_mut(channels);
        for (n, (into, frame)) in both.zip(sandbox.output.chunks_exact(wide)).enumerate() {
            let level = (from + (to - from) * (n + 1) as f32 / frames as f32) * self.level;
            let left = frame[0];
            let right = frame.get(1).copied().unwrap_or(left);
            match into {
                [only] => *only += (left + right) * 0.5 * level,
                [l, r, ..] => {
                    *l += left * level;
                    *r += right * level;
                }
                [] => {}
            }
        }
        sandbox.output.clear();
        sandbox.buses.iter_mut().for_each(Vec::clear);
        sandbox.probed.clear();
        sandbox.pictured.clear();
        sandbox.printed.clear();
    }
}
