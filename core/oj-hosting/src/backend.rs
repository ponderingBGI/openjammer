//! Backend dispatch: where scan-probe and plugin-open go to whichever hosting
//! backend handles the plugin's format.
//!
//! The two backends are independent and may both be on:
//!
//! * `clap-host`: [`clap`], pure-Rust CLAP hosting via `clack`. No C++.
//! * `juce`: [`juce`], the bundled C++ JUCE 8 host for VST3, AU on macOS
//!   and VST2 when owner-provisioned, over the `extern "C"` ABI in
//!   `cpp/ojhost_juce.h`.
//!
//! A CLAP goes to `clack` and every other format to JUCE (JUCE does not host
//! CLAP), when JUCE was built with it: AU only on macOS, VST2 only with an
//! owner's SDK (`HostingBackend::formats`). A format whose backend is not built is [`HostError::Unavailable`]
//! to open and finds nothing to probe. With neither feature this is the
//! scaffold: nothing is found and nothing opens.
//!
//! Each backend has the same three functions, so the rest of the crate never
//! branches on one:
//!
//! * `probe(path, format) -> Result<Vec<PluginDescriptor>, HostError>`
//! * `open(desc, sample_rate, max_block) -> Result<Box<dyn HostedBackend>, _>`,
//!   a loaded plugin, not yet activated, so that a state can be given first
//! * `open_editor(desc) -> Result<Box<dyn EditorBackend>, _>`

use std::path::Path;

use crate::descriptor::{PluginDescriptor, PluginFormat, Sound};
use crate::error::HostError;
use crate::song::SongAt;

use std::sync::atomic::{AtomicBool, Ordering};

static LATENCY_RESCAN_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Called by a backend host callback when a live plugin invalidates its latency.
#[cfg(feature = "clap-host")]
pub(crate) fn request_latency_rescan() {
    LATENCY_RESCAN_REQUESTED.store(true, Ordering::Release);
}

/// Consume the coalesced latency-change request on the control thread. The
/// caller recompiles its retained graph and publishes through `ProgramSwap`.
pub fn take_latency_rescan_request() -> bool {
    LATENCY_RESCAN_REQUESTED.swap(false, Ordering::AcqRel)
}

/// What a plugin asked its host's main loop to wait on: file descriptors
/// (with what to wait for: 1 read, 2 write, 4 error) and timers (an id and a
/// period in milliseconds).
pub type MainThreadWaits = (Vec<(i32, u32)>, Vec<(u32, u32)>);

/// Where an editor's window is on the screen, and the size of the editor in
/// it, in points.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// The half of a plugin that belongs to the main thread: its editor, its
/// timers, its state ([`HostedBackend::main_side`]). It is used while another
/// thread runs blocks through the backend, so nothing done here, however
/// long the plugin takes, holds up its sound. Made, used and dropped on the
/// main thread, which is why it is not `Send`.
pub trait MainSide {
    /// Open the plugin's own editor in a floating window of its own, titled
    /// `title`, and show it where it was (`at`), or where the desktop puts it
    /// when that is not known; an editor that is open already is shown again,
    /// to bring it forward.
    fn editor_open(&self, _title: &str, _at: Option<Place>) -> Result<(), String> {
        Err("this plugin has no editor that this host can show".to_string())
    }

    /// Close the editor, if it is open.
    fn editor_close(&self) {}

    /// Where the editor's window is, while it is to be seen and is the
    /// host's: where a plugin puts a window of its own nobody says.
    fn editor_place(&self) -> Option<Place> {
        None
    }

    /// Whether the person closed the editor's window since this was last
    /// asked. What is left of it is closed.
    fn editor_was_closed(&self) -> bool {
        false
    }

    /// The file descriptors the plugin asked to be told about (with what to
    /// wait for: 1 read, 2 write, 4 error) and the timers it asked for (an id
    /// and a period in milliseconds), for a host's main loop to wait on.
    fn waits(&self) -> MainThreadWaits {
        (Vec::new(), Vec::new())
    }

    /// Tell the plugin that a descriptor it asked about is ready.
    fn on_fd(&self, _fd: i32, _flags: u32) {}

    /// Tell the plugin that one of its timers is due.
    fn on_timer(&self, _id: u32) {}

    /// Do what the plugin asked to have done on the main thread. Whether it
    /// also asked for [`HostedBackend::flush_params`].
    fn idle(&self) -> bool {
        false
    }

    /// Have the plugin load one of its sounds ([`crate::sounds`]): the one
    /// named `key` in `file`, or in the plugin itself.
    fn load_sound(&self, _file: Option<&Path>, _key: Option<&str>) -> Result<(), String> {
        Err("this plugin takes no sound from its host".to_string())
    }

    /// The plugin's state, as [`HostedBackend::save_state`]: empty when it
    /// has none, and why when it could not give the one it has.
    fn save_state(&self) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }

    /// Whether the plugin said since this was last asked that its state
    /// changed in a way its parameters' events do not tell: a preset, a
    /// sample. What follows a state it was given does not count.
    fn take_state_changed(&self) -> bool {
        false
    }

    /// Whether the plugin said since this was last asked that it set its
    /// parameters itself, with no event for each.
    fn take_values_changed(&self) -> bool {
        false
    }

    /// Each parameter's id and value now, and whether the value is another
    /// than when this was last asked, or the plugin was last given a state.
    fn values(&self) -> Vec<(u32, f64, bool)> {
        Vec::new()
    }

    /// A parameter was moved in the plugin, to `value`: the value it had when
    /// the values were last looked at, or it was last moved, where the backend
    /// knows it.
    fn moved(&self, _id: u32, _value: f64) -> Option<f64> {
        None
    }
}

/// The main side of a backend that has nothing for the main thread to do.
struct NoMainSide;

impl MainSide for NoMainSide {}

/// The live, backend-specific half of a hosted plugin. A [`crate::HostedPlugin`]
/// owns one and forwards its calls to it. `process` is on the audio thread and MUST NOT allocate or lock — backends
/// pre-allocate all scratch in [`HostedBackend::activate`].
///
/// `Send` so the engine can move a freshly-loaded plugin onto the audio thread.
pub trait EditorBackend: Send {
    fn focus(&mut self);
    fn close(&mut self);
}

pub trait HostedBackend: Send {
    /// Off-RT: bind to the sample rate and the max block size any later
    /// `process` will request. Backends allocate their channel/buffer scratch
    /// here. After this, [`HostedBackend::latency_samples`] is authoritative.
    fn activate(&mut self, sample_rate: f32, max_block: usize);

    /// Off-RT: whether the last [`HostedBackend::activate`] took. A plugin
    /// may refuse to activate (a sample rate or block size it cannot run
    /// at), and then every block it is given stays silent. The default
    /// backend always activates.
    fn is_active(&self) -> bool {
        true
    }

    /// CLAP audio-thread lifecycle boundary. Called immediately before the
    /// first process block in a run; never performs main-thread work.
    fn start_processing(&mut self) {}

    /// CLAP audio-thread lifecycle boundary after the final process block.
    fn stop_processing(&mut self) {}

    /// RT-thread hot path. Render `nframes` from `inputs` into `outputs`.
    /// `inputs`/`outputs` are channel-major (one slice per channel). MUST NOT
    /// allocate, lock, or block.
    fn process(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]], nframes: usize);

    /// RT-thread hot path WITH a per-node fault boundary. Render like [`process`],
    /// returning `true` if the foreign plugin FAULTED this block (a segfault /
    /// illegal op caught at the language boundary) — in which case `outputs` may be
    /// garbage and the caller must not trust it. The default has NO boundary: it
    /// calls [`process`] and reports no fault. The JUCE backend overrides it with
    /// the per-OS SEH / signal guard around `processBlock`. On a reported fault the
    /// caller latches to a dry passthrough and never
    /// re-enters the plugin this session ("a held note beats a glitch"; latch-and-
    /// quarantine, never resume out of foreign C++ that may hold the heap lock).
    fn process_guarded(
        &mut self,
        inputs: &[&[f32]],
        outputs: &mut [&mut [f32]],
        nframes: usize,
    ) -> bool {
        self.process(inputs, outputs, nframes);
        false
    }

    /// RT-thread: set parameter `id` to `value`. MUST NOT allocate.
    fn set_param(&mut self, id: u16, value: f32);

    /// RT-thread: note-on for instrument plugins. Default no-op.
    fn note_on(&mut self, _note: u8, _vel: u8) {}

    /// RT-thread: note-off for instrument plugins. Default no-op.
    fn note_off(&mut self, _note: u8) {}

    /// Queue a timestamped hosted event for the next block. The caller must
    /// provide nondecreasing `at_frame` values smaller than that block.
    fn queue_event(&mut self, _event: HostedEvent) {}

    /// RT-thread: where the song is in the next block, `None` when nothing
    /// keeps time. MUST NOT allocate.
    fn set_song(&mut self, _song: Option<SongAt>) {}

    /// Plugin-reported processing latency in samples (post-`activate`), for PDC.
    fn latency_samples(&self) -> u32;

    /// Plugin tail in samples. `None` means an infinite tail.
    fn tail_samples(&self) -> Option<u32> {
        Some(0)
    }

    /// OFF-RT CLAP value-to-text conversion.
    fn param_value_to_text(&mut self, _id: u16, _value: f64) -> Option<String> {
        None
    }

    /// OFF-RT CLAP text-to-value conversion.
    fn param_text_to_value(&mut self, _id: u16, _text: &str) -> Option<f64> {
        None
    }

    /// OFF-RT: drain plugin-originated gestures/adjustments captured without
    /// blocking the audio callback.
    fn take_param_gestures(&mut self) -> Vec<ParamGesture> {
        Vec::new()
    }

    /// OFF-RT: drain plugin-originated note events such as CLAP NOTE_END.
    fn take_output_events(&mut self) -> Vec<HostedEvent> {
        Vec::new()
    }

    /// Move the parameter gestures the plugin made since the last call into
    /// `into`, keeping the backend's own list and its room: unlike
    /// [`HostedBackend::take_param_gestures`], this never makes memory, so it
    /// may be called on the audio thread after every block. It moves only as
    /// many as `into` has room for; the rest wait for the next call.
    fn drain_param_gestures(&mut self, _into: &mut Vec<ParamGesture>) {}

    /// Move the notes the plugin made since the last call into `into`, as
    /// many as it has room for and in their order, for the thread that runs
    /// blocks: nothing is allocated.
    fn drain_output_events(&mut self, _into: &mut Vec<HostedEvent>) {}

    /// The plugin's main-thread half.
    fn main_side(&self) -> Box<dyn MainSide> {
        Box::new(NoMainSide)
    }

    /// Hand the plugin the parameter values that wait for it, which it asked
    /// for ([`MainSide::idle`]) while no blocks run. Does nothing while they
    /// do: the next block hands them over.
    fn flush_params(&mut self) {}

    /// OFF-RT: consume a coalesced params/ports descriptor refresh request.
    fn take_descriptor_rescan_request(&self) -> bool {
        false
    }

    /// OFF-RT: serialize the plugin's full opaque state — VST3
    /// `getStateInformation` / the CLAP state extension — so a session can persist
    /// it and a respawn can restore it (the `oj.state` capability's save half).
    /// Default empty (a backend with no state surface). MAY allocate; never on the
    /// audio thread.
    fn save_state(&self) -> Vec<u8> {
        Vec::new()
    }

    /// OFF-RT: restore the plugin from a blob produced by [`save_state`]
    /// (`setStateInformation` / CLAP state). Default no-op. Applied at construction
    /// (before the instance goes live), so it runs off the audio thread; MAY allocate.
    fn restore_state(&mut self, _blob: &[u8]) {}

    /// Checked restore used by conformance. Legacy backends that cannot report
    /// rejection retain the previous best-effort behavior.
    fn restore_state_checked(&mut self, blob: &[u8]) -> bool {
        self.restore_state(blob);
        true
    }

    /// Off-RT: release activation-time resources. Default no-op.
    fn deactivate(&mut self) {}
}

/// Sample-accurate events accepted by the hosted-plugin bridge.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum HostedEvent {
    Param {
        at_frame: u32,
        id: u16,
        value: f64,
    },
    NoteOn {
        at_frame: u32,
        port: i16,
        channel: i16,
        key: i16,
        note_id: i32,
        velocity: f64,
    },
    NoteOff {
        at_frame: u32,
        port: i16,
        channel: i16,
        key: i16,
        note_id: i32,
        velocity: f64,
    },
    NoteChoke {
        at_frame: u32,
        port: i16,
        channel: i16,
        key: i16,
        note_id: i32,
    },
    NoteEnd {
        at_frame: u32,
        port: i16,
        channel: i16,
        key: i16,
        note_id: i32,
    },
    Midi {
        at_frame: u32,
        port: u16,
        data: [u8; 3],
    },
}

/// What a MIDI 1.0 message a plugin made says of notes: `None` for one about
/// anything else. The end of every note of a channel names no key (-1).
#[cfg(any(feature = "clap-host", feature = "juce"))]
fn note_of_midi(at_frame: u32, [status, key, value]: [u8; 3]) -> Option<HostedEvent> {
    let (port, note_id) = (0, -1);
    let channel = i16::from(status & 0xf);
    let velocity = f64::from(value & 0x7f) / 127.0;
    let key = i16::from(key & 0x7f);
    let off = |key| HostedEvent::NoteOff {
        at_frame,
        port,
        channel,
        key,
        note_id,
        velocity: 0.0,
    };
    match status & 0xf0 {
        0x90 if velocity > 0.0 => Some(HostedEvent::NoteOn {
            at_frame,
            port,
            channel,
            key,
            note_id,
            velocity,
        }),
        0x80 | 0x90 => Some(off(key)),
        // All sound off, and all notes off.
        0xb0 if key == 120 || key == 123 => Some(off(-1)),
        _ => None,
    }
}

/// One plugin-originated parameter transaction event.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ParamGesture {
    Begin {
        id: u32,
    },
    /// `was` is the value before it, where the backend knows it here;
    /// see also [`MainSide::moved`].
    Adjust {
        id: u32,
        value: f64,
        was: Option<f64>,
    },
    End {
        id: u32,
    },
}

/// Scan-probe `path` (a binary of `format`) for its plugin(s). See module docs.
pub(crate) fn probe(path: &Path, format: PluginFormat) -> Result<Vec<PluginDescriptor>, HostError> {
    match format {
        #[cfg(feature = "clap-host")]
        PluginFormat::Clap => clap::probe(path, format),
        #[cfg(feature = "juce")]
        PluginFormat::Vst3 => juce::probe(path, format),
        #[cfg(all(feature = "juce", target_os = "macos"))]
        PluginFormat::Au => juce::probe(path, format),
        #[cfg(all(feature = "juce", oj_vst2))]
        PluginFormat::Vst2 => juce::probe(path, format),
        #[allow(unreachable_patterns)]
        _ => scaffold::probe(path, format),
    }
}

/// The sounds the plugins in a file say they have.
pub(crate) fn sounds(path: &Path, format: PluginFormat) -> Result<Option<Vec<Sound>>, HostError> {
    match format {
        #[cfg(feature = "clap-host")]
        PluginFormat::Clap => clap::sounds(path),
        #[allow(unreachable_patterns)]
        _ => {
            let _ = path;
            Ok(None)
        }
    }
}

/// Open the plugin described by `desc` into a live [`HostedBackend`].
pub(crate) fn open(
    desc: &PluginDescriptor,
    sample_rate: f32,
    max_block: usize,
) -> Result<Box<dyn HostedBackend>, HostError> {
    match desc.format {
        #[cfg(feature = "clap-host")]
        PluginFormat::Clap => clap::open(desc, sample_rate, max_block),
        #[cfg(feature = "juce")]
        PluginFormat::Vst3 => juce::open(desc, sample_rate, max_block),
        #[cfg(all(feature = "juce", target_os = "macos"))]
        PluginFormat::Au => juce::open(desc, sample_rate, max_block),
        #[cfg(all(feature = "juce", oj_vst2))]
        PluginFormat::Vst2 => juce::open(desc, sample_rate, max_block),
        #[allow(unreachable_patterns)]
        _ => scaffold::open(desc, sample_rate, max_block),
    }
}

pub(crate) fn open_editor(desc: &PluginDescriptor) -> Result<Box<dyn EditorBackend>, HostError> {
    match desc.format {
        #[cfg(feature = "clap-host")]
        PluginFormat::Clap => clap::open_editor(desc),
        #[cfg(feature = "juce")]
        PluginFormat::Vst3 => juce::open_editor(desc),
        #[cfg(all(feature = "juce", target_os = "macos"))]
        PluginFormat::Au => juce::open_editor(desc),
        #[cfg(all(feature = "juce", oj_vst2))]
        PluginFormat::Vst2 => juce::open_editor(desc),
        #[allow(unreachable_patterns)]
        _ => scaffold::open_editor(desc),
    }
}

/// Run what a backend's own message loop has waiting, on the thread that
/// runs it. `false` when no backend has one running in this process.
pub(crate) fn main_loop_idle() -> bool {
    #[cfg(feature = "juce")]
    {
        juce::idle()
    }
    #[cfg(not(feature = "juce"))]
    {
        false
    }
}

/// DEV/TEST ONLY: forward to the JUCE backend's in-guard fault arm (see
/// [`crate::arm_fault`]). Present only with `juce` + `fault-inject`.
#[cfg(all(feature = "juce", oj_fault_inject))]
pub(crate) fn arm_fault() {
    juce::arm_fault();
}

// ---------------------------------------------------------------------------
// Scaffold: the formats no backend of this build hosts.
// ---------------------------------------------------------------------------
#[allow(dead_code)]
mod scaffold {
    use super::*;

    /// No backend for this format: nothing to find. This is the documented
    /// no-plugin-safe behaviour — the UI shows an empty list.
    pub(super) fn probe(
        _path: &Path,
        _format: PluginFormat,
    ) -> Result<Vec<PluginDescriptor>, HostError> {
        Ok(Vec::new())
    }

    /// No backend: loading is terminally unavailable.
    pub(super) fn open(
        _desc: &PluginDescriptor,
        _sample_rate: f32,
        _max_block: usize,
    ) -> Result<Box<dyn HostedBackend>, HostError> {
        Err(HostError::Unavailable)
    }

    pub(super) fn open_editor(
        _desc: &PluginDescriptor,
    ) -> Result<Box<dyn EditorBackend>, HostError> {
        Err(HostError::Unavailable)
    }
}

// ---------------------------------------------------------------------------
// Pure-Rust CLAP backend (feature = "clap-host"). MIT, no C++. CLAP only.
// ---------------------------------------------------------------------------
#[cfg(feature = "clap-host")]
mod clap;

// ---------------------------------------------------------------------------
// JUCE C++ backend (feature = "juce"). VST3, + AU on macOS.
// ---------------------------------------------------------------------------
#[cfg(feature = "juce")]
mod juce;
