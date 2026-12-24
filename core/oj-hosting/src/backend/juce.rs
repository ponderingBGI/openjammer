//! JUCE C++ backend (feature `juce`): VST3, AU on macOS, and VST2 when an
//! owner provisions its SDK. The Rust side of the `extern "C"` ABI in
//! `cpp/ojhost_juce.h`, implemented in `cpp/ojhost_juce.cpp`; `build.rs`
//! builds it with CMake. This module is the only place the C++ symbols are
//! named.
//!
//! What a plugin of these formats looks like from above is the same as a
//! CLAP's: a [`PluginDescriptor`] with a stable id, CLAP-worded features and
//! parameters, and a [`HostedBackend`] that takes notes on their frames,
//! parameter changes, gives its state, opens its editor on the very instance
//! that plays, and tells what a person did in that editor.
//!
//! Two things differ, both from what JUCE hands a host. A parameter is its
//! normalised value, `0..=1`, which is what VST3 and AU automate (their own
//! units are text the plugin makes from it). And a parameter change reaches
//! the plugin at the start of the block it came in, not on its frame: JUCE's
//! hosting gives a host no frame for one.

use std::ffi::{c_char, c_float, c_int, c_void, CStr, CString};
use std::path::Path;
use std::ptr;
use std::sync::Arc;

use super::{EditorBackend, HostedBackend, HostedEvent, MainSide, ParamGesture, Place};
use crate::descriptor::{
    juce_features, juce_uid, HostedAudioPort, HostedParam, PluginDescriptor, PluginFormat,
    PortCounts,
};
use crate::error::HostError;
use crate::song::SongAt;

// --- raw ABI (mirrors cpp/ojhost_juce.h) -----------------------------------

#[repr(C)]
struct OjPlugin {
    _opaque: [u8; 0],
}

#[repr(C)]
struct OjWindow {
    _opaque: [u8; 0],
}

#[repr(C)]
struct OjHostedParam {
    id: u32,
    name: *const c_char,
    unit: *const c_char,
    flags: u32,
    default_value: f64,
}

#[repr(C)]
struct OjPluginDesc {
    identity: *const c_char,
    name: *const c_char,
    vendor: *const c_char,
    category: *const c_char,
    version: *const c_char,
    format: c_int,
    is_instrument: i32,
    accepts_midi: i32,
    makes_midi: i32,
    has_editor: i32,
    main_in: u16,
    main_out: u16,
    total_in: u16,
    total_out: u16,
    param_count: u32,
    params: *const OjHostedParam,
    latency_samples: u32,
}

#[repr(C)]
struct OjProbeResult {
    items: *mut OjPluginDesc,
    count: usize,
}

/// Mirrors `OjSong`.
#[repr(C)]
struct OjSong {
    bpm: f64,
    beats: f64,
    frame: i64,
    bar_start: f64,
    bar: i32,
    per_bar: i32,
    unit: i32,
    playing: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct OjGesture {
    kind: u32,
    index: u32,
    value: f64,
    was: f64,
}

const OJ_FORMAT_VST2: c_int = 0;
const OJ_FORMAT_VST3: c_int = 1;
const OJ_FORMAT_CLAP: c_int = 2;
const OJ_FORMAT_AU: c_int = 3;

unsafe extern "C" {
    fn ojhost_probe(path: *const c_char, format: c_int, err: *mut *const c_char) -> OjProbeResult;
    fn ojhost_free_probe(result: OjProbeResult);
    fn ojhost_load(
        path: *const c_char,
        format: c_int,
        identity: *const c_char,
        name: *const c_char,
        vendor: *const c_char,
        err: *mut *const c_char,
    ) -> *mut OjPlugin;
    fn ojhost_prepare(plugin: *mut OjPlugin, sample_rate: f64, max_block: c_int) -> i32;
    fn ojhost_release(plugin: *mut OjPlugin);
    fn ojhost_queue_param(plugin: *mut OjPlugin, index: u32, value: c_float);
    fn ojhost_queue_midi(plugin: *mut OjPlugin, frame: i32, status: u8, data1: u8, data2: u8);
    fn ojhost_next_midi(plugin: *mut OjPlugin, frame: *mut i32, message: *mut u8) -> i32;
    fn ojhost_song(plugin: *mut OjPlugin, song: *const OjSong);
    fn ojhost_process(
        plugin: *mut OjPlugin,
        inputs: *const *const c_float,
        in_channels: c_int,
        outputs: *const *mut c_float,
        out_channels: c_int,
        nframes: c_int,
    );
    fn ojhost_process_guarded(
        plugin: *mut OjPlugin,
        inputs: *const *const c_float,
        in_channels: c_int,
        outputs: *const *mut c_float,
        out_channels: c_int,
        nframes: c_int,
    ) -> c_int;
    fn ojhost_take_gestures(plugin: *mut OjPlugin, out: *mut OjGesture, cap: usize) -> usize;
    fn ojhost_latency_samples(plugin: *const OjPlugin) -> u32;
    fn ojhost_tail_samples(plugin: *const OjPlugin) -> u32;
    fn ojhost_param_text(
        plugin: *mut OjPlugin,
        index: u32,
        value: c_float,
        buf: *mut c_char,
        cap: usize,
    ) -> i32;
    fn ojhost_get_state(plugin: *mut OjPlugin, out_len: *mut usize) -> *mut u8;
    fn ojhost_free_state(data: *mut u8, len: usize);
    fn ojhost_take_state_changed(plugin: *mut OjPlugin) -> i32;
    fn ojhost_set_state(plugin: *mut OjPlugin, data: *const u8, len: usize);
    fn ojhost_editor_open(
        plugin: *mut OjPlugin,
        title: *const c_char,
        at: *const Place,
        err: *mut *const c_char,
    ) -> i32;
    fn ojhost_editor_place(plugin: *mut OjPlugin, out: *mut Place) -> i32;
    fn ojhost_editor_close(plugin: *mut OjPlugin);
    fn ojhost_editor_was_closed(plugin: *mut OjPlugin) -> i32;
    fn ojhost_window_make(title: *const c_char, err: *mut *const c_char) -> *mut OjWindow;
    fn ojhost_window_parent(window: *mut OjWindow) -> *mut c_void;
    fn ojhost_window_scale(window: *mut OjWindow) -> f64;
    fn ojhost_window_fit(window: *mut OjWindow, width: u32, height: u32, resizable: i32);
    fn ojhost_window_show(window: *mut OjWindow, at: *const Place);
    fn ojhost_window_size(window: *mut OjWindow, width: *mut u32, height: *mut u32);
    fn ojhost_window_place(window: *mut OjWindow, out: *mut Place) -> i32;
    fn ojhost_window_closed(window: *mut OjWindow) -> i32;
    fn ojhost_window_free(window: *mut OjWindow);
    fn ojhost_idle() -> i32;
    fn ojhost_unload(plugin: *mut OjPlugin);

    // DEV/TEST ONLY: present only when the C++ is compiled with
    // `OJHOST_FAULT_INJECT` (build.rs then emits `--cfg oj_fault_inject`).
    #[cfg(oj_fault_inject)]
    fn ojhost_arm_fault();
}

/// DEV/TEST ONLY: the next guarded block faults once.
#[cfg(oj_fault_inject)]
pub(super) fn arm_fault() {
    // SAFETY: a relaxed atomic add on a counter in the linked C++ host.
    unsafe { ojhost_arm_fault() };
}

fn fmt_to_c(f: PluginFormat) -> c_int {
    match f {
        PluginFormat::Vst2 => OJ_FORMAT_VST2,
        PluginFormat::Vst3 => OJ_FORMAT_VST3,
        PluginFormat::Clap => OJ_FORMAT_CLAP,
        PluginFormat::Au => OJ_FORMAT_AU,
    }
}

fn fmt_from_c(f: c_int) -> PluginFormat {
    match f {
        OJ_FORMAT_VST2 => PluginFormat::Vst2,
        OJ_FORMAT_AU => PluginFormat::Au,
        _ => PluginFormat::Vst3,
    }
}

/// # Safety
/// `p` is NULL or a NUL-terminated string valid for the call.
unsafe fn text(p: *const c_char) -> String {
    if p.is_null() {
        String::new()
    } else {
        // SAFETY: as the caller promises.
        unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned()
    }
}

fn c_string(what: &str, value: &str) -> Result<CString, HostError> {
    CString::new(value).map_err(|_| HostError::Load {
        message: format!("the plugin's {what} holds a NUL"),
    })
}

/// Run what JUCE has waiting on this thread, its message thread: window
/// events, timers, a plugin's own main-thread work. `false` when JUCE was
/// never started here and there is nothing to run.
pub(crate) fn idle() -> bool {
    // SAFETY: no arguments; the C++ side checks that JUCE runs.
    unsafe { ojhost_idle() != 0 }
}

// --- probe / open -----------------------------------------------------------

/// Every plugin in one file or bundle, as an instance of each reports it.
pub(super) fn probe(path: &Path, format: PluginFormat) -> Result<Vec<PluginDescriptor>, HostError> {
    let shown = path.to_string_lossy().into_owned();
    let c_path = c_string("path", &shown)?;
    let mut err: *const c_char = ptr::null();
    // SAFETY: a valid path string and an error slot; the result is freed below.
    let result = unsafe { ojhost_probe(c_path.as_ptr(), fmt_to_c(format), &mut err) };
    if result.count == 0 || result.items.is_null() {
        // SAFETY: `err` is NULL or the C++ side's string for this thread.
        let why = unsafe { text(err) };
        // SAFETY: an empty result is freed like any other.
        unsafe { ojhost_free_probe(result) };
        return Err(HostError::Load {
            message: if why.is_empty() {
                "the file holds no plugin this host can open".into()
            } else {
                why
            },
        });
    }
    // SAFETY: `items` points at `count` descriptors until `ojhost_free_probe`.
    let items = unsafe { std::slice::from_raw_parts(result.items, result.count) };
    let mut out: Vec<PluginDescriptor> = Vec::with_capacity(items.len());
    for d in items {
        // SAFETY: every string and the parameter array belong to `result`.
        let (identity, name, vendor, category) = unsafe {
            (
                text(d.identity),
                text(d.name),
                text(d.vendor),
                text(d.category),
            )
        };
        let format = fmt_from_c(d.format);
        let instrument = d.is_instrument != 0;
        let mut uid = juce_uid(&vendor, &name, &identity);
        // Two plugins of one file never share an id.
        let base = uid.clone();
        let mut n = 2;
        while out.iter().any(|known| known.uid == uid) {
            uid = format!("{base}-{n}");
            n += 1;
        }
        // SAFETY: as above.
        let params = unsafe { params_from_c(d.params, d.param_count) };
        let mut audio_ports = Vec::new();
        for (is_input, channels) in [(true, d.main_in), (false, d.main_out)] {
            if channels > 0 {
                audio_ports.push(HostedAudioPort {
                    id: 0,
                    name: "main".into(),
                    channel_count: channels as u32,
                    is_input,
                    is_main: true,
                    in_place_pair: None,
                    port_type: None,
                });
            }
        }
        out.push(PluginDescriptor {
            uid,
            features: juce_features(format, &category, instrument),
            name,
            vendor,
            path: shown.clone(),
            format,
            is_instrument: instrument,
            has_gui: d.has_editor != 0,
            ports: PortCounts {
                audio_in: d.total_in,
                audio_out: d.total_out,
            },
            audio_ports,
            port_configs: Vec::new(),
            note_ports: PortCounts {
                audio_in: u16::from(d.accepts_midi != 0),
                audio_out: u16::from(d.makes_midi != 0),
            },
            param_count: params.len() as u32,
            params,
            latency_samples: d.latency_samples,
            identity,
        });
    }
    // SAFETY: freed once, after everything was copied out.
    unsafe { ojhost_free_probe(result) };
    Ok(out)
}

/// # Safety
/// `ptr`/`count` come from one descriptor of a live probe result.
unsafe fn params_from_c(ptr: *const OjHostedParam, count: u32) -> Vec<HostedParam> {
    if ptr.is_null() || count == 0 {
        return Vec::new();
    }
    // SAFETY: as the caller promises.
    let slice = unsafe { std::slice::from_raw_parts(ptr, count as usize) };
    slice
        .iter()
        .map(|p| HostedParam {
            id: p.id,
            // SAFETY: each name is a NUL-terminated string of the result.
            name: unsafe { text(p.name) },
            module: String::new(),
            flags: p.flags,
            // The plugin's unit belongs to its own text of a value, not to
            // the normalised value a port holds: `0.5 dB` would be a lie.
            unit: String::new(),
            min: 0.0,
            max: 1.0,
            default: p.default_value.clamp(0.0, 1.0),
        })
        .collect()
}

fn load(desc: &PluginDescriptor) -> Result<*mut OjPlugin, HostError> {
    let path = c_string("path", &desc.path)?;
    let identity = c_string("identity", &desc.identity)?;
    let name = c_string("name", &desc.name)?;
    let vendor = c_string("vendor", &desc.vendor)?;
    let mut err: *const c_char = ptr::null();
    // SAFETY: valid strings and an error slot.
    let plugin = unsafe {
        ojhost_load(
            path.as_ptr(),
            fmt_to_c(desc.format),
            identity.as_ptr(),
            name.as_ptr(),
            vendor.as_ptr(),
            &mut err,
        )
    };
    if plugin.is_null() {
        // SAFETY: `err` is NULL or the C++ side's string for this thread.
        let why = unsafe { text(err) };
        return Err(HostError::Load {
            message: if why.is_empty() {
                "the plugin would not load".into()
            } else {
                why
            },
        });
    }
    Ok(plugin)
}

/// Load a plugin, not yet started: its state can be given first.
pub(super) fn open(
    desc: &PluginDescriptor,
    _sample_rate: f32,
    _max_block: usize,
) -> Result<Box<dyn HostedBackend>, HostError> {
    let plugin = load(desc)?;
    // Only the main thread asks through it; the `Arc` is for the count.
    #[allow(clippy::arc_with_non_send_sync)]
    let loaded = Arc::new(Loaded(plugin));
    Ok(Box::new(JuceBackend {
        plugin,
        loaded,
        in_ptrs: Vec::new(),
        out_ptrs: Vec::new(),
        in_channels: desc.ports.audio_in as usize,
        out_channels: desc.ports.audio_out as usize,
        latency: desc.latency_samples,
        active: false,
        ids: desc.params.iter().map(|p| p.id).collect(),
        gestures: vec![OjGesture::default(); GESTURES],
    }))
}

/// An editor of its own, on an instance of its own: the old app's floating
/// editor. The core opens the editor of the instance that plays instead
/// ([`HostedBackend::editor_open`]).
pub(super) fn open_editor(desc: &PluginDescriptor) -> Result<Box<dyn EditorBackend>, HostError> {
    let plugin = load(desc)?;
    let mut editor = JuceEditor { plugin };
    editor
        .show(&desc.name)
        .map_err(|message| HostError::Load { message })?;
    Ok(Box::new(editor))
}

/// How many of a plugin's own changes are taken after one block.
const GESTURES: usize = 256;

struct JuceEditor {
    plugin: *mut OjPlugin,
}

// SAFETY: made, used and dropped on the thread that runs JUCE's messages.
unsafe impl Send for JuceEditor {}

impl JuceEditor {
    fn show(&mut self, title: &str) -> Result<(), String> {
        editor_open(self.plugin, title, None)
    }
}

/// A place as C takes one: NULL for none.
fn at_ptr(at: &Option<Place>) -> *const Place {
    at.as_ref().map_or(ptr::null(), ptr::from_ref)
}

fn editor_open(plugin: *mut OjPlugin, title: &str, at: Option<Place>) -> Result<(), String> {
    let title = CString::new(title.replace('\0', " ")).unwrap_or_default();
    let mut err: *const c_char = ptr::null();
    // SAFETY: a live plugin, a valid title, a place or NULL and an error slot.
    match unsafe { ojhost_editor_open(plugin, title.as_ptr(), at_ptr(&at), &mut err) } {
        // SAFETY: `err` is as the call above left it.
        0 => Err(unsafe { not_opened(err) }),
        _ => Ok(()),
    }
}

/// Why an editor did not open.
///
/// # Safety
/// `err` is NULL or the C++ side's string for this thread.
unsafe fn not_opened(err: *const c_char) -> String {
    // SAFETY: as the caller promises.
    let why = unsafe { text(err) };
    match why.is_empty() {
        true => "the plugin's editor would not open".into(),
        false => why,
    }
}

/// The window a plugin's editor is in, for a backend whose plugins draw in
/// one they are given: a CLAP's. The same as this backend's own editors have.
/// Made, used and dropped on the main thread.
pub(super) struct Window(*mut OjWindow);

impl Window {
    /// Make one, not shown yet.
    pub(super) fn make(title: &str) -> Result<Window, String> {
        let title = CString::new(title.replace('\0', " ")).unwrap_or_default();
        let mut err: *const c_char = ptr::null();
        // SAFETY: a valid title and an error slot.
        let window = unsafe { ojhost_window_make(title.as_ptr(), &mut err) };
        match window.is_null() {
            // SAFETY: `err` is as the call above left it.
            true => Err(unsafe { not_opened(err) }),
            false => Ok(Window(window)),
        }
    }

    /// The native window to draw in, asked for once it has its size.
    pub(super) fn parent(&self) -> *mut c_void {
        // SAFETY: a live window, here and below.
        unsafe { ojhost_window_parent(self.0) }
    }

    /// Pixels to a point.
    pub(super) fn scale(&self) -> f64 {
        unsafe { ojhost_window_scale(self.0) }
    }

    /// Give it the editor's size in pixels, and whether a person may change it.
    pub(super) fn fit(&self, (width, height): (u32, u32), resizable: bool) {
        unsafe { ojhost_window_fit(self.0, width, height, resizable as i32) }
    }

    /// Show it, where it was when that is known, and bring it forward.
    pub(super) fn show(&self, at: Option<Place>) {
        unsafe { ojhost_window_show(self.0, at_ptr(&at)) }
    }

    /// The size there is for the editor, in pixels.
    pub(super) fn size(&self) -> (u32, u32) {
        let mut size = (0, 0);
        unsafe { ojhost_window_size(self.0, &mut size.0, &mut size.1) };
        size
    }

    pub(super) fn place(&self) -> Option<Place> {
        placed(|out| unsafe { ojhost_window_place(self.0, out) })
    }

    /// Whether the person closed it, which hides it.
    pub(super) fn closed(&self) -> bool {
        unsafe { ojhost_window_closed(self.0) != 0 }
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: a live window, let go of once.
        unsafe { ojhost_window_free(self.0) }
    }
}

/// What C answers about a window's place.
fn placed(ask: impl FnOnce(*mut Place) -> i32) -> Option<Place> {
    let mut place = Place {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
    };
    (ask(&mut place) != 0).then_some(place)
}

impl EditorBackend for JuceEditor {
    fn focus(&mut self) {
        let _ = editor_open(self.plugin, "", None);
    }

    fn close(&mut self) {
        if !self.plugin.is_null() {
            // SAFETY: a live plugin, unloaded once.
            unsafe { ojhost_unload(self.plugin) };
            self.plugin = ptr::null_mut();
        }
    }
}

impl Drop for JuceEditor {
    fn drop(&mut self) {
        self.close();
    }
}

/// A loaded plugin, unloaded once the backend and each [`MainSide`] it
/// handed out are gone. Used and dropped on the message thread.
struct Loaded(*mut OjPlugin);

impl Loaded {
    fn state(&self) -> Vec<u8> {
        let mut len: usize = 0;
        // SAFETY: a live plugin and a length slot; the buffer is freed below.
        // It reads nothing that a block writes on our side, and JUCE has the
        // plugin's own state asked for while its blocks run.
        let data = unsafe { ojhost_get_state(self.0, &mut len) };
        if data.is_null() || len == 0 {
            return Vec::new();
        }
        // SAFETY: `data` holds `len` bytes until it is freed.
        let bytes = unsafe { std::slice::from_raw_parts(data, len) }.to_vec();
        // SAFETY: freed once, by the allocator that made it.
        unsafe { ojhost_free_state(data, len) };
        bytes
    }
}

impl MainSide for Arc<Loaded> {
    fn editor_open(&self, title: &str, at: Option<Place>) -> Result<(), String> {
        editor_open(self.0, title, at)
    }

    fn editor_place(&self) -> Option<Place> {
        // SAFETY: a live plugin and a place to write.
        placed(|out| unsafe { ojhost_editor_place(self.0, out) })
    }

    fn editor_close(&self) {
        // SAFETY: a live plugin.
        unsafe { ojhost_editor_close(self.0) };
    }

    fn editor_was_closed(&self) -> bool {
        // SAFETY: a live plugin.
        unsafe { ojhost_editor_was_closed(self.0) != 0 }
    }

    fn save_state(&self) -> Result<Vec<u8>, String> {
        Ok(self.state())
    }

    fn take_state_changed(&self) -> bool {
        // SAFETY: a live plugin.
        unsafe { ojhost_take_state_changed(self.0) != 0 }
    }
}

impl Drop for Loaded {
    fn drop(&mut self) {
        // SAFETY: a live plugin, unloaded once; its editor goes first.
        unsafe { ojhost_unload(self.0) };
    }
}

/// One live plugin and the scratch its audio calls use.
struct JuceBackend {
    /// The plugin of `loaded`.
    plugin: *mut OjPlugin,
    loaded: Arc<Loaded>,
    in_ptrs: Vec<*const c_float>,
    out_ptrs: Vec<*mut c_float>,
    in_channels: usize,
    out_channels: usize,
    latency: u32,
    active: bool,
    /// Each parameter's stable id, by index, as the descriptor has it.
    ids: Vec<u32>,
    /// Room for the plugin's own changes, so that taking them makes nothing.
    gestures: Vec<OjGesture>,
}

// SAFETY: JUCE is made to have a plugin's processor called on one thread and
// its editor and state on the message thread; the owner moves this to the
// thread that runs its blocks and calls the main-thread methods from the
// message thread, as `HostedBackend` says.
unsafe impl Send for JuceBackend {}

impl JuceBackend {
    fn fill_ptrs(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]]) -> (usize, usize) {
        let in_n = inputs.len().min(self.in_ptrs.len());
        for (slot, input) in self.in_ptrs.iter_mut().zip(inputs) {
            *slot = input.as_ptr();
        }
        let out_n = outputs.len().min(self.out_ptrs.len());
        for (slot, output) in self.out_ptrs.iter_mut().zip(outputs.iter_mut()) {
            *slot = output.as_mut_ptr();
        }
        (in_n, out_n)
    }

    fn midi(&mut self, frame: u32, status: u8, data1: u8, data2: u8) {
        // SAFETY: a live plugin; the C++ side bounds the frame.
        unsafe { ojhost_queue_midi(self.plugin, frame as i32, status, data1, data2) };
    }

    fn take(&mut self, into: &mut Vec<ParamGesture>, room: usize) {
        let cap = room.min(self.gestures.len());
        if cap == 0 {
            return;
        }
        // SAFETY: `gestures` has room for `cap`.
        let n = unsafe { ojhost_take_gestures(self.plugin, self.gestures.as_mut_ptr(), cap) };
        for g in &self.gestures[..n] {
            let Some(&id) = self.ids.get(g.index as usize) else {
                continue;
            };
            into.push(match g.kind {
                0 => ParamGesture::Begin { id },
                2 => ParamGesture::End { id },
                _ => ParamGesture::Adjust {
                    id,
                    value: g.value,
                    was: Some(g.was),
                },
            });
        }
    }
}

/// A velocity from `0..=1` as MIDI 1.0's seven bits; a note-on is never 0,
/// which MIDI reads as a note-off.
fn velocity7(velocity: f64, on: bool) -> u8 {
    let v = (velocity.clamp(0.0, 1.0) * 127.0).round() as u8;
    if on {
        v.max(1)
    } else {
        v
    }
}

impl HostedBackend for JuceBackend {
    fn activate(&mut self, sample_rate: f32, max_block: usize) {
        // SAFETY: a live plugin.
        self.active =
            unsafe { ojhost_prepare(self.plugin, sample_rate as f64, max_block as c_int) } != 0;
        // SAFETY: as above; authoritative once prepared.
        self.latency = unsafe { ojhost_latency_samples(self.plugin) };
        self.in_ptrs = vec![ptr::null(); self.in_channels];
        self.out_ptrs = vec![ptr::null_mut(); self.out_channels];
    }

    fn is_active(&self) -> bool {
        self.active
    }

    fn process(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]], nframes: usize) {
        let (in_n, out_n) = self.fill_ptrs(inputs, outputs);
        // SAFETY: the pointer arrays point at the caller's buffers, at least
        // `nframes` long, for this call.
        unsafe {
            ojhost_process(
                self.plugin,
                self.in_ptrs.as_ptr(),
                in_n as c_int,
                self.out_ptrs.as_ptr(),
                out_n as c_int,
                nframes as c_int,
            );
        }
    }

    fn process_guarded(
        &mut self,
        inputs: &[&[f32]],
        outputs: &mut [&mut [f32]],
        nframes: usize,
    ) -> bool {
        let (in_n, out_n) = self.fill_ptrs(inputs, outputs);
        // SAFETY: as in `process`.
        let status = unsafe {
            ojhost_process_guarded(
                self.plugin,
                self.in_ptrs.as_ptr(),
                in_n as c_int,
                self.out_ptrs.as_ptr(),
                out_n as c_int,
                nframes as c_int,
            )
        };
        status != 0
    }

    fn set_param(&mut self, id: u16, value: f32) {
        // SAFETY: a live plugin; the C++ side bounds the index.
        unsafe { ojhost_queue_param(self.plugin, id as u32, value) };
    }

    fn drain_output_events(&mut self, into: &mut Vec<HostedEvent>) {
        let (mut frame, mut message) = (0i32, [0u8; 3]);
        while into.len() < into.capacity() {
            // SAFETY: a live plugin, a frame and three bytes to write to.
            let more =
                unsafe { ojhost_next_midi(self.plugin, &mut frame, message.as_mut_ptr()) } != 0;
            if !more {
                break;
            }
            into.extend(super::note_of_midi(frame.max(0) as u32, message));
        }
    }

    fn set_song(&mut self, song: Option<SongAt>) {
        let song = song.map(|SongAt { song, frame }| OjSong {
            bpm: song.bpm,
            beats: song.beats,
            frame,
            bar_start: song.bar_start,
            bar: song.bar,
            per_bar: song.meter.0.into(),
            unit: song.meter.1.into(),
            playing: song.playing.into(),
        });
        let said = song.as_ref().map_or(ptr::null(), ptr::from_ref);
        // SAFETY: a live plugin, and plain numbers that are read in the call.
        unsafe { ojhost_song(self.plugin, said) };
    }

    fn note_on(&mut self, note: u8, vel: u8) {
        self.midi(0, 0x90, note.min(127), vel.clamp(1, 127));
    }

    fn note_off(&mut self, note: u8) {
        self.midi(0, 0x80, note.min(127), 0);
    }

    fn queue_event(&mut self, event: HostedEvent) {
        let key = |k: i16| k.clamp(0, 127) as u8;
        let channel = |c: i16| c.clamp(0, 15) as u8;
        match event {
            HostedEvent::Param { id, value, .. } => self.set_param(id, value as f32),
            HostedEvent::NoteOn {
                at_frame,
                channel: c,
                key: k,
                velocity,
                ..
            } => self.midi(
                at_frame,
                0x90 | channel(c),
                key(k),
                velocity7(velocity, true),
            ),
            HostedEvent::NoteOff {
                at_frame,
                channel: c,
                key: k,
                velocity,
                ..
            } => self.midi(
                at_frame,
                0x80 | channel(c),
                key(k),
                velocity7(velocity, false),
            ),
            HostedEvent::NoteChoke {
                at_frame,
                channel: c,
                key: k,
                ..
            } => self.midi(at_frame, 0x80 | channel(c), key(k), 0),
            HostedEvent::Midi { at_frame, data, .. } => {
                self.midi(at_frame, data[0], data[1], data[2])
            }
            HostedEvent::NoteEnd { .. } => {}
        }
    }

    fn latency_samples(&self) -> u32 {
        self.latency
    }

    fn tail_samples(&self) -> Option<u32> {
        // SAFETY: a live plugin.
        match unsafe { ojhost_tail_samples(self.plugin) } {
            u32::MAX => None,
            n => Some(n),
        }
    }

    fn param_value_to_text(&mut self, id: u16, value: f64) -> Option<String> {
        let mut buf = [0 as c_char; 256];
        // SAFETY: a live plugin and a buffer of the size given.
        let given = unsafe {
            ojhost_param_text(
                self.plugin,
                id as u32,
                value as f32,
                buf.as_mut_ptr(),
                buf.len(),
            )
        };
        // SAFETY: the C++ side wrote a NUL-terminated string into `buf`.
        (given != 0).then(|| unsafe { text(buf.as_ptr()) })
    }

    fn take_param_gestures(&mut self) -> Vec<ParamGesture> {
        let mut out = Vec::with_capacity(GESTURES);
        self.take(&mut out, GESTURES);
        out
    }

    fn drain_param_gestures(&mut self, into: &mut Vec<ParamGesture>) {
        let room = into.capacity() - into.len();
        self.take(into, room);
    }

    fn save_state(&self) -> Vec<u8> {
        self.loaded.state()
    }

    fn main_side(&self) -> Box<dyn MainSide> {
        Box::new(Arc::clone(&self.loaded))
    }

    fn restore_state(&mut self, blob: &[u8]) {
        if !blob.is_empty() {
            // SAFETY: a live plugin; the C++ side copies the bytes.
            unsafe { ojhost_set_state(self.plugin, blob.as_ptr(), blob.len()) };
        }
    }

    fn deactivate(&mut self) {
        if self.active {
            // SAFETY: a live plugin.
            unsafe { ojhost_release(self.plugin) };
            self.active = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::velocity7;

    #[test]
    fn a_note_on_is_never_velocity_zero() {
        assert_eq!(velocity7(0.0, true), 1);
        assert_eq!(velocity7(0.0, false), 0);
        assert_eq!(velocity7(1.0, true), 127);
        assert_eq!(velocity7(0.5, true), 64);
        assert_eq!(velocity7(9.0, false), 127);
    }
}
