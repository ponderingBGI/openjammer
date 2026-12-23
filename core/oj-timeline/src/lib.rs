//! The timeline: a first-party plugin on top of the core.
//!
//! The core knows nothing of tracks, clips or notes. What it gives every
//! plugin is enough: a transport with a tempo map that says where its
//! playhead runs in each block ([`oj_transport::Follower`]), events on
//! exact frames, and the line format of patches. This crate adds:
//!
//! - [`song`]: the song file beside a patch (`<patch>.song`), in the
//!   core's op lines, with kinds of its own (`song`, `track`, `midi`,
//!   `audio`, `note`, `clip`, `location`, `automation`), checked by the
//!   core's compiler.
//! - [`conduct`]: the [`conduct::Conductor`], which follows the transport
//!   and puts each track's notes, and its recorded sound, on their exact
//!   frames, and gives the value each lane of automation has on the first
//!   frame of a block, for the host to set on the input it moves.
//! - [`KIND`]: the host kind `timeline.track`, the node of a patch that
//!   plays one track. Its `notes` output is wired into an instrument, as a
//!   `keys.in` is, so the patch keeps the routing and the song the music.
//!   What is wired into its `input` (a `keys.in`, a `midi.in`) is played
//!   through it, and recorded while the track is armed and the timeline
//!   records; its `start` and `stop` say where each pass begins and ends,
//!   for an `audio.recorder` to record its sound, and its `audio` plays
//!   the track's audio clips. Its `gain`, `pan` and `muted` outputs give
//!   the track's place in the mix, which the song keeps beside its mute and
//!   solo, for the patch's own `audio.pan` and `audio.out` to apply; its
//!   `level` is the gain, or 0 when the track is not heard, for an
//!   `audio.gain` on the track's own sound before a bus other sounds share.
//! - [`host`]: what a host does to play a song on a patch, the same in the
//!   `oj` engine and in the engine in a page (`oj-web`), and [`wav`], the
//!   reader of the sounds a song plays.
//! - [`take`] and [`journal`]: what a recording put down, made into the
//!   song pass by pass, and kept on disk as it comes so that a take
//!   survives an engine that is killed.
//!
//! The `oj` host uses it from two modules, `oj/src/timeline.rs` and
//! `oj/src/sounds.rs` (the sounds of a served song), and from
//! nowhere else but the few lines that call that module. `oj-core` does not
//! depend on it, so the timeline can change, or ship apart, without the
//! core changing.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod conduct;
pub mod host;
pub mod journal;
pub mod song;
pub mod take;
pub mod wav;

use std::cmp::Ordering;

/// Sorts `items` as `sort_by` does, keeping items that compare equal in the
/// order they came. Each `sort_by` builds a sort of its own for its type and
/// order, about 5 KB each in the page's engine; this one builds a single sort,
/// of indices, and only moves the items itself.
pub(crate) fn sort_by<T>(items: &mut Vec<T>, order: impl Fn(&T, &T) -> Ordering) {
    let at = places(items.len(), &|a, b| order(&items[a], &items[b]));
    let mut taken: Vec<Option<T>> = items.drain(..).map(Some).collect();
    items.extend(at.into_iter().filter_map(|i| taken[i].take()));
}

fn places(len: usize, order: &dyn Fn(usize, usize) -> Ordering) -> Vec<usize> {
    let mut at: Vec<usize> = (0..len).collect();
    at.sort_by(|&a, &b| order(a, b));
    at
}

pub use conduct::{Conductor, Mark, Mix};
pub use song::Song;

/// The manifest of `timeline.track`, the host kind that plays one track.
pub const KIND: &str = include_str!("../kind.oj");

/// The id of that kind.
pub const TRACK_KIND: &str = "timeline.track";
