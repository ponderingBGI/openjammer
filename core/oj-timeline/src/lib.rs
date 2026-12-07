//! The timeline: a first-party plugin on top of the core.
//!
//! The core knows nothing of tracks, clips or notes. What it gives every
//! plugin is enough: a transport with a tempo map that says where its
//! playhead runs in each block ([`oj_transport::Follower`]), events on
//! exact frames, and the line format of patches. This crate adds:
//!
//! - [`song`]: the song file beside a patch (`<patch>.song`), in the
//!   core's op lines, with kinds of its own (`song`, `track`, `midi`,
//!   `note`, `clip`, `location`), checked by the core's compiler.
//! - [`conduct`]: the [`conduct::Conductor`], which follows the transport
//!   and puts each track's notes on their exact frames.
//! - [`KIND`]: the host kind `timeline.track`, the node of a patch that
//!   plays one track. Its `notes` output is wired into an instrument, as a
//!   `keys.in` is, so the patch keeps the routing and the song the music.
//!   What is wired into its `input` (a `keys.in`, a `midi.in`) is played
//!   through it, and recorded while the track is armed and the timeline
//!   records.
//! - [`take`] and [`journal`]: what a recording put down, made into the
//!   song pass by pass, and kept on disk as it comes so that a take
//!   survives an engine that is killed.
//!
//! The `oj` host uses it from one module, `oj/src/timeline.rs`, and from
//! nowhere else but the few lines that call that module. `oj-core` does not
//! depend on it, so the timeline can change, or ship apart, without the
//! core changing.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod conduct;
pub mod journal;
pub mod song;
pub mod take;

pub use conduct::{Conductor, Mark};
pub use song::Song;

/// The manifest of `timeline.track`, the host kind that plays one track.
pub const KIND: &str = include_str!("../kind.oj");

/// The id of that kind.
pub const TRACK_KIND: &str = "timeline.track";
