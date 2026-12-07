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
//!
//! The `oj` host runs it behind its `timeline` feature: built without it,
//! `oj` has no `timeline.track` and no song requests, and the core is the
//! same. That seam is what lets the timeline ship apart from the core.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod conduct;
pub mod song;

pub use conduct::Conductor;
pub use song::Song;

/// The manifest of `timeline.track`, the host kind that plays one track.
pub const KIND: &str = include_str!("../kind.oj");

/// The id of that kind.
pub const TRACK_KIND: &str = "timeline.track";
