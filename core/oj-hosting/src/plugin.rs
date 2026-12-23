//! A loaded plugin: [`HostedPlugin`], the safe handle over whichever backend
//! is compiled in, and [`PluginEditor`], a plugin's own editor window.
//!
//! Latency: [`HostedPlugin::latency_samples`] is what the plugin reports, and
//! it is authoritative after [`HostedPlugin::activate`].

use std::time::Duration;

use crate::backend::{
    self, EditorBackend, HostedBackend, HostedEvent, MainThreadWaits, ParamGesture, StateGiver,
};
use crate::descriptor::PluginDescriptor;
use crate::error::HostError;
use crate::guard::sanitize;

/// A loaded, processable third-party plugin. The safe wrapper over a
/// backend-specific implementation. Construct via [`HostedPlugin::load`].
pub struct HostedPlugin {
    backend: Box<dyn HostedBackend>,
    descriptor: PluginDescriptor,
    output_faulted: bool,
}

/// Opaque plugin state paired with a deterministic content address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostedStateBlob {
    pub bytes: Vec<u8>,
    pub content_hash: String,
}

/// A native top-level editor window for a hosted plugin. This is control/UI-rate
/// only and intentionally separate from the audio-thread DSP instance.
pub struct PluginEditor {
    backend: Box<dyn EditorBackend>,
}

impl PluginEditor {
    pub fn open(desc: &PluginDescriptor) -> Result<Self, HostError> {
        Ok(Self {
            backend: backend::open_editor(desc)?,
        })
    }

    pub fn focus(&mut self) {
        self.backend.focus();
    }

    pub fn close(&mut self) {
        self.backend.close();
    }
}

impl HostedPlugin {
    /// Load and activate on a disposable control worker, bounded by `timeout`.
    /// The audio thread never waits for main-thread plugin work. Rust cannot
    /// safely kill a thread stuck in foreign activation code, so a timed-out
    /// worker is detached and its instance is discarded if it eventually
    /// returns; process isolation is required to reclaim a permanently wedged
    /// activation call.
    pub fn load_with_activation_timeout(
        desc: &PluginDescriptor,
        sample_rate: f32,
        max_block: usize,
        timeout: Duration,
    ) -> Result<Self, HostError> {
        let descriptor = desc.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("ojhost-activate".into())
            .spawn(move || {
                let result = Self::load(&descriptor, sample_rate, max_block).map(|mut plugin| {
                    plugin.activate(sample_rate, max_block);
                    plugin
                });
                let _ = tx.send(result);
            })
            .map_err(|error| HostError::Load {
                message: format!("failed to spawn activation worker: {error}"),
            })?;
        rx.recv_timeout(timeout).map_err(|_| HostError::Load {
            message: format!("plugin activation exceeded {} ms", timeout.as_millis()),
        })?
    }

    /// Instantiate the plugin described by `desc`, leaving it inactive so state
    /// can be restored before [`HostedPlugin::activate`]. Returns
    /// [`HostError::Unavailable`] in the scaffold build (no
    /// hosting backend compiled in).
    pub fn load(
        desc: &PluginDescriptor,
        sample_rate: f32,
        max_block: usize,
    ) -> Result<Self, HostError> {
        let backend = backend::open(desc, sample_rate, max_block)?;
        Ok(Self {
            backend,
            descriptor: desc.clone(),
            output_faulted: false,
        })
    }

    /// Wrap a backend of your own as a hosted plugin: a stand-in for a real
    /// plugin in tests, or a backend that lives outside this crate.
    pub fn from_backend(backend: Box<dyn HostedBackend>, descriptor: PluginDescriptor) -> Self {
        Self {
            backend,
            descriptor,
            output_faulted: false,
        }
    }

    /// The static descriptor this plugin was loaded from.
    pub fn descriptor(&self) -> &PluginDescriptor {
        &self.descriptor
    }

    /// The plugin's reported processing latency in samples (for PDC). Valid
    /// after load (which activates the backend).
    pub fn latency_samples(&self) -> u32 {
        self.backend.latency_samples()
    }

    pub fn activate(&mut self, sample_rate: f32, max_block: usize) {
        self.backend.activate(sample_rate, max_block);
    }

    /// Whether the plugin took its activation: one that refused it plays
    /// nothing.
    pub fn is_active(&self) -> bool {
        self.backend.is_active()
    }

    pub fn start_processing(&mut self) {
        self.backend.start_processing();
    }

    pub fn stop_processing(&mut self) {
        self.backend.stop_processing();
    }

    pub fn deactivate(&mut self) {
        self.backend.deactivate();
    }

    pub fn process(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]], nframes: usize) {
        self.backend.process(inputs, outputs, nframes);
        for output in outputs {
            let n = nframes.min(output.len());
            self.output_faulted |= sanitize(&mut output[..n]).non_finite;
        }
    }

    /// Render through the backend's fault boundary, as
    /// [`HostedBackend::process_guarded`]: `true` when the plugin faulted this
    /// block and `outputs` cannot be trusted. Unlike [`HostedPlugin::process`]
    /// the output is not scrubbed here; the caller guards it.
    pub fn process_guarded(
        &mut self,
        inputs: &[&[f32]],
        outputs: &mut [&mut [f32]],
        nframes: usize,
    ) -> bool {
        self.backend.process_guarded(inputs, outputs, nframes)
    }

    /// Consume the OutputGuard fault latch.
    pub fn take_output_fault(&mut self) -> bool {
        core::mem::take(&mut self.output_faulted)
    }

    /// A note-on, for an instrument. RT-safe.
    pub fn note_on(&mut self, note: u8, vel: u8) {
        self.backend.note_on(note, vel);
    }

    /// A note-off, for an instrument. RT-safe.
    pub fn note_off(&mut self, note: u8) {
        self.backend.note_off(note);
    }

    pub fn queue_event(&mut self, event: HostedEvent) {
        self.backend.queue_event(event);
    }

    pub fn set_param(&mut self, id: u16, value: f32) {
        self.backend.set_param(id, value);
    }

    pub fn param_value_to_text(&mut self, id: u16, value: f64) -> Option<String> {
        self.backend.param_value_to_text(id, value)
    }

    pub fn param_text_to_value(&mut self, id: u16, text: &str) -> Option<f64> {
        self.backend.param_text_to_value(id, text)
    }

    pub fn take_param_gestures(&mut self) -> Vec<ParamGesture> {
        self.backend.take_param_gestures()
    }

    pub fn take_output_events(&mut self) -> Vec<HostedEvent> {
        self.backend.take_output_events()
    }

    /// See [`HostedBackend::drain_param_gestures`].
    pub fn drain_param_gestures(&mut self, into: &mut Vec<ParamGesture>) {
        self.backend.drain_param_gestures(into);
    }

    /// Open the plugin's own editor in a floating window. `[main-thread]`.
    pub fn editor_open(&mut self, title: &str) -> Result<(), String> {
        self.backend.editor_open(title)
    }

    /// Close the plugin's editor. `[main-thread]`.
    pub fn editor_close(&mut self) {
        self.backend.editor_close();
    }

    /// Whether the person closed the editor's window since this was last
    /// asked. `[main-thread]`.
    pub fn editor_was_closed(&mut self) -> bool {
        self.backend.editor_was_closed()
    }

    /// The descriptors and timers the plugin wants its host's main loop to
    /// wait on.
    pub fn main_thread_waits(&self) -> MainThreadWaits {
        self.backend.main_thread_waits()
    }

    /// A descriptor the plugin asked about is ready. `[main-thread]`.
    pub fn on_fd(&mut self, fd: i32, flags: u32) {
        self.backend.on_fd(fd, flags);
    }

    /// A timer of the plugin is due. `[main-thread]`.
    pub fn on_timer(&mut self, id: u32) {
        self.backend.on_timer(id);
    }

    /// Do the main-thread work the plugin asked for. `[main-thread]`.
    pub fn main_thread_idle(&mut self) {
        self.backend.main_thread_idle();
    }

    pub fn take_descriptor_rescan_request(&self) -> bool {
        self.backend.take_descriptor_rescan_request()
    }

    pub fn tail_samples(&self) -> Option<u32> {
        self.backend.tail_samples()
    }

    /// The plugin's state as it is now: bytes only the plugin understands.
    pub fn save_state(&self) -> Vec<u8> {
        self.backend.save_state()
    }

    /// See [`HostedBackend::state_giver`].
    pub fn state_giver(&self) -> Option<StateGiver> {
        self.backend.state_giver()
    }

    /// See [`HostedBackend::take_state_changed`].
    pub fn take_state_changed(&mut self) -> bool {
        self.backend.take_state_changed()
    }

    /// See [`HostedBackend::take_changed_values`].
    pub fn take_changed_values(&mut self) -> Vec<(u32, f64)> {
        self.backend.take_changed_values()
    }

    pub fn save_state_blob(&self) -> HostedStateBlob {
        let bytes = self.backend.save_state();
        HostedStateBlob {
            content_hash: sha256_hex(&bytes),
            bytes,
        }
    }

    pub fn restore_state(&mut self, bytes: &[u8]) {
        self.backend.restore_state(bytes);
    }

    pub fn restore_state_checked(&mut self, bytes: &[u8]) -> bool {
        self.backend.restore_state_checked(bytes)
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(bytes);
    let mut encoded = String::with_capacity(7 + hash.len() * 2);
    encoded.push_str("sha256:");
    for byte in hash {
        use std::fmt::Write;
        write!(&mut encoded, "{byte:02x}").expect("writing to String is infallible");
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::descriptor::{PluginFormat, PortCounts};

    fn sample_desc() -> PluginDescriptor {
        PluginDescriptor {
            uid: "com.acme.synth".into(),
            name: "Acme Synth".into(),
            vendor: "Acme".into(),
            path: "/plugins/AcmeSynth.clap".into(),
            format: PluginFormat::Clap,
            is_instrument: true,
            features: vec!["instrument".into()],
            has_gui: false,
            ports: PortCounts {
                audio_in: 0,
                audio_out: 2,
            },
            audio_ports: Vec::new(),
            port_configs: Vec::new(),
            note_ports: PortCounts::default(),
            param_count: 0,
            params: Vec::new(),
            latency_samples: 128,
            identity: String::new(),
        }
    }

    #[test]
    fn hosted_plugin_load_is_unavailable_in_scaffold() {
        // Gated load behind the real backend; in the scaffold this returns
        // Unavailable rather than instantiating anything.
        #[cfg(not(any(feature = "clap-host", feature = "juce")))]
        {
            let res = HostedPlugin::load(&sample_desc(), 48_000.0, 64);
            assert!(matches!(res, Err(HostError::Unavailable)));
        }
        #[cfg(any(feature = "clap-host", feature = "juce"))]
        {
            // With a backend, a file that is not there fails to load; it
            // never panics.
            assert!(HostedPlugin::load(&sample_desc(), 48_000.0, 64).is_err());
        }
    }

    /// A backend that writes NaN, standing in for a plugin gone wrong.
    struct NanBackend;

    impl HostedBackend for NanBackend {
        fn activate(&mut self, _sample_rate: f32, _max_block: usize) {}
        fn process(&mut self, _inputs: &[&[f32]], outputs: &mut [&mut [f32]], nframes: usize) {
            for out in outputs.iter_mut() {
                out.iter_mut().take(nframes).for_each(|s| *s = f32::NAN);
            }
        }
        fn set_param(&mut self, _id: u16, _value: f32) {}
        fn latency_samples(&self) -> u32 {
            0
        }
    }

    #[test]
    fn process_scrubs_and_latches_garbage_but_process_guarded_leaves_it() {
        let mut plugin = HostedPlugin::from_backend(Box::new(NanBackend), sample_desc());
        let mut out = vec![1.0f32; 8];
        plugin.process(&[], &mut [&mut out], 8);
        assert!(out.iter().all(|&s| s == 0.0), "process scrubs NaN");
        assert!(plugin.take_output_fault(), "and reports it once");
        assert!(!plugin.take_output_fault());

        let mut out = vec![1.0f32; 8];
        assert!(!plugin.process_guarded(&[], &mut [&mut out], 8));
        assert!(out.iter().all(|s| s.is_nan()), "the caller guards this one");
        assert!(!plugin.take_output_fault());
    }
}
