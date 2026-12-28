//! Openjammer core.
//!
//! Seven concepts and nothing else: a **kind** is a type of node, a **node** is
//! one instance of it, a **port** is a typed input or output, a **wire** joins
//! an output to an input, a **clock** drives nodes, a **patch** is a graph as
//! plain text, and an **op** is one change to a patch.
//!
//! This crate knows no kinds that run; the only ones it names are the layout's,
//! which say where things are drawn. It has no dependencies, no `std`, no `unsafe`,
//! and it never allocates inside [`Engine::block`]. Whoever embeds it supplies
//! a [`Runner`] that executes kinds: the `oj` host runs them as sandboxed
//! WebAssembly, and the tests here run plain closures.
//!
//! ```
//! use oj_core::{compile, parse_kind, Kinds, Patch};
//!
//! let mut kinds = Kinds::new();
//! for text in [
//!     "kind audio.saw\nin freq value default=220 min=20 max=20000 unit=Hz\nout audio stream",
//!     "kind audio.out\nin audio stream",
//! ] {
//!     let kind = parse_kind(text).unwrap();
//!     kinds.insert(kind.id.clone(), kind);
//! }
//! let patch = Patch::parse("node osc audio.saw freq=110\nnode out audio.out\nwire osc.audio -> out.audio").unwrap();
//! let program = compile(&patch, &kinds).unwrap();
//! assert_eq!(program.steps.len(), 2);
//! ```
#![no_std]
#![forbid(unsafe_code)]
#![warn(missing_docs)]

extern crate alloc;

pub mod abi;
pub mod base64;
mod beat;
mod compile;
mod exec;
mod format;
pub mod hash;
mod held;
mod inline;
pub mod json;
mod kind;
mod layout;
pub mod level;
mod moved;
mod offset;
pub mod order;
pub mod past;
mod patch;
pub mod pour;
mod shared;
mod switch;
mod sync;
mod tap;
mod text;

pub use beat::{Beat, Due};
pub use compile::{
    check_unwired, compile, Failed, Input, Program, Slot, Step, Tick, AUDIO, MAIN, NO_BLOB,
    NO_EVENTS, SILENCE,
};
pub use exec::{Blob, Engine, Event, Io, Runner, EVENTS_PER_BLOCK};
pub use kind::{
    as_it_runs, parse_kind, Fail, Flow, KindSpec, Kinds, PortSpec, MAX_CHANNELS, MAX_LATENCY, ON,
};
pub use layout::{
    check_layout, drawn as drawn_layout, layout_kinds, stale_places, taken_ids, tidy_layout,
    LAYOUT_KINDS,
};
pub use moved::moved;
pub use offset::Offset;
pub use patch::{fit, Node, Op, Patch, PortRef, Wire};
pub use sync::{diff, diff_with, Clock, Doc, Stamp, Stamped};
pub use tap::{Piece, Tap};
pub use text::{words, Const, Error};
