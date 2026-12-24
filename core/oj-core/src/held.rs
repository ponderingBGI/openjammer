//! The keys held down on every wire of notes, so that no edit leaves a note on.
//!
//! An instrument sounds a note until it is told to let go. When an edit takes
//! away the wire a key came in on, or the node that played it, the note off
//! never comes. The engine counts what each `note` output that somebody reads
//! holds, and [`crate::Engine::carry`] gives the instrument what it would
//! otherwise wait for.

use crate::compile::{Program, Slot, NO_EVENTS};
use crate::exec::Event;
use alloc::vec::Vec;

/// The keys that are down, by channel.
pub(crate) type Keys = [u128; 16];

/// A `note` output that somebody reads, and what it holds.
#[derive(Clone)]
pub(crate) struct Source {
    pub step: usize,
    pub out: usize,
    pub keys: Keys,
}

impl Source {
    /// Take in an event it gave: a key it let go of, by channel and key.
    pub fn take(&mut self, event: &Event) -> Option<(u8, u8)> {
        // A note is a MIDI 2.0 channel voice message (type 4) with its
        // channel and key in the first word.
        let first = event.data[0];
        let (channel, key) = ((first >> 16 & 0xf) as u8, (first >> 8 & 0x7f) as u8);
        let keys = &mut self.keys[channel as usize];
        match (first >> 28, first >> 20 & 0xf, event.data[1] >> 16) {
            // One of no velocity lets go, as an off does.
            (4, 0x9, 1..) => *keys |= 1 << key,
            (4, 0x8 | 0x9, _) => {
                *keys &= !(1 << key);
                return Some((channel, key));
            }
            _ => {}
        }
        None
    }
}

/// A key an input still sounds that came in on a wire that is gone, while a
/// source further up holds it: a node put in the middle of a wire did not hear
/// it go down, and may not give on that it came up.
#[derive(Clone, Copy)]
pub(crate) struct Kept {
    pub step: usize,
    pub input: usize,
    /// Index in [`Held::sources`].
    pub source: usize,
    pub channel: u8,
    pub key: u8,
    /// Its cable went into another input: no source leads here any more, and
    /// the key still says when it is over.
    pub left: bool,
}

#[derive(Default)]
pub(crate) struct Held {
    /// In the order their steps run.
    pub sources: Vec<Source>,
    /// The next source of the current block to take the events of.
    pub next: usize,
    pub kept: Vec<Kept>,
    /// The note offs given since the last block, by step and input: an edit
    /// that follows before the next one and wires the input anew drops what
    /// waits there, and gives them again.
    pub owed: Vec<(usize, usize, Event)>,
}

impl Held {
    pub fn new(program: &Program) -> Held {
        let sources = (program.notes.iter())
            .map(|&(step, out)| (step as usize, out as usize))
            .filter(|&(step, out)| program.steps[step].outs[out] != Slot::Event(NO_EVENTS))
            .map(|(step, out)| Source {
                step,
                out,
                keys: Keys::default(),
            });
        Held {
            sources: sources.collect(),
            ..Held::default()
        }
    }
}

/// The event on the first frame of a block that lets go of a key.
pub(crate) fn off(channel: u8, key: u8) -> Event {
    let first = 0x4080_0000 | (channel as u32) << 16 | (key as u32) << 8;
    Event {
        frame: 0,
        data: [first, 0, 0],
    }
}

/// Every key in `keys`, by channel and key.
pub(crate) fn each(keys: &Keys) -> impl Iterator<Item = (u8, u8)> + '_ {
    (0..16u8).flat_map(|channel| {
        let mut left = keys[channel as usize];
        core::iter::from_fn(move || {
            let key = (left != 0).then(|| left.trailing_zeros() as u8)?;
            left &= left - 1;
            Some((channel, key))
        })
    })
}
