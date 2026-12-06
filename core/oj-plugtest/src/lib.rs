//! CLAP plugins for the tests of the `oj` plugin path, so that they need no
//! plugin from anyone else. One library holds five:
//!
//! - `org.openjammer.test.gain`, an effect: stereo in and out, each sample
//!   times the parameter `Gain` (0 to 2), applied on the frame its change
//!   arrives on.
//! - `org.openjammer.test.tone`, an instrument: one voice that plays the last
//!   key pressed, as a triangle or a square, at `Level` times the note's
//!   velocity.
//!   Its saved state holds the shape, which no parameter reaches, and how many
//!   notes it has played.
//! - `org.openjammer.test.crash`, an effect that lets its sound through and
//!   aborts its process when it reaches block number `After`.
//! - `org.openjammer.test.slow`, an effect that lets its sound through and
//!   sleeps `Delay` milliseconds in every block.
//! - `org.openjammer.test.delay`, an effect that plays its sound
//!   [`DELAY`] frames late, times `Level`, and says so as its latency.
//!
//! A library whose file name holds `crash-on-scan` aborts as soon as it is
//! loaded, to test that a scan survives it.

use std::ffi::CStr;
use std::fmt::Write as _;
use std::io::{Read, Write as _};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use clack_extensions::audio_ports::{
    AudioPortFlags, AudioPortInfo, AudioPortInfoWriter, AudioPortType, PluginAudioPorts,
    PluginAudioPortsImpl,
};
use clack_extensions::latency::{PluginLatency, PluginLatencyImpl};
use clack_extensions::note_ports::{
    NoteDialect, NoteDialects, NotePortInfo, NotePortInfoWriter, PluginNotePorts,
    PluginNotePortsImpl,
};
use clack_extensions::params::{
    ParamDisplayWriter, ParamInfo, ParamInfoFlags, ParamInfoWriter, PluginAudioProcessorParams,
    PluginMainThreadParams, PluginParams,
};
use clack_extensions::state::{PluginState, PluginStateImpl};
use clack_plugin::entry::prelude::*;
use clack_plugin::events::event_types::{NoteOffEvent, NoteOnEvent, ParamValueEvent};
use clack_plugin::prelude::*;
use clack_plugin::stream::{InputStream, OutputStream};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Which {
    Gain,
    Tone,
    Crash,
    Slow,
    Delay,
}

const IDS: [&str; 5] = [
    "org.openjammer.test.gain",
    "org.openjammer.test.tone",
    "org.openjammer.test.crash",
    "org.openjammer.test.slow",
    "org.openjammer.test.delay",
];
const NAMES: [&str; 5] = [
    "Test Gain",
    "Test Tone",
    "Test Crash",
    "Test Slow",
    "Test Delay",
];
const WHICH: [Which; 5] = [
    Which::Gain,
    Which::Tone,
    Which::Crash,
    Which::Slow,
    Which::Delay,
];

/// How many frames late `org.openjammer.test.delay` plays: not a whole
/// number of blocks, so a delay that is off by a block shows.
pub const DELAY: usize = 100;

impl Which {
    fn features(self) -> &'static [&'static CStr] {
        match self {
            Which::Tone => &[c"instrument", c"synthesizer", c"mono"],
            _ => &[c"audio-effect", c"stereo"],
        }
    }

    /// The one parameter: its name, range and default.
    fn param(self) -> (&'static [u8], f64, f64, f64) {
        match self {
            Which::Gain => (b"Gain", 0.0, 2.0, 1.0),
            Which::Tone => (b"Level", 0.0, 1.0, 0.5),
            Which::Crash => (b"After", 0.0, 100_000.0, 100.0),
            Which::Slow => (b"Delay", 0.0, 100.0, 0.0),
            Which::Delay => (b"Level", 0.0, 1.0, 1.0),
        }
    }
}

/// What both threads of an instance see.
struct Shared {
    which: Which,
    /// The parameter, as the bits of an f64.
    value: AtomicU64,
    /// The sine's shape: 0 a sine, 1 a square. Only state sets it.
    shape: AtomicU32,
    /// How many notes the sine has started.
    played: AtomicU64,
}
impl PluginShared<'_> for Shared {}

impl Shared {
    fn value(&self) -> f64 {
        f64::from_bits(self.value.load(Ordering::Relaxed))
    }
}

struct Main<'a> {
    shared: &'a Shared,
}
impl<'a> PluginMainThread<'a, Shared> for Main<'a> {}

struct Voice<'a> {
    shared: &'a Shared,
    rate: f64,
    blocks: u64,
    phase: f64,
    step: f64,
    key: i16,
    velocity: f64,
    sounding: bool,
    /// The delay's last [`DELAY`] frames of each channel, and where the
    /// next goes.
    line: [Vec<f32>; 2],
    at: usize,
}

struct Test;
impl Plugin for Test {
    type AudioProcessor<'a> = Voice<'a>;
    type Shared<'a> = Shared;
    type MainThread<'a> = Main<'a>;

    fn declare_extensions(builder: &mut PluginExtensions<Self>, _shared: Option<&Shared>) {
        builder.register::<PluginParams>();
        builder.register::<PluginState>();
        builder.register::<PluginAudioPorts>();
        builder.register::<PluginNotePorts>();
        builder.register::<PluginLatency>();
    }
}

impl<'a> PluginAudioProcessor<'a, Shared, Main<'a>> for Voice<'a> {
    fn activate(
        _host: HostAudioProcessorHandle<'a>,
        main: &mut Main<'a>,
        shared: &'a Shared,
        config: PluginAudioConfiguration,
    ) -> Result<Self, PluginError> {
        let _ = main;
        Ok(Self {
            shared,
            rate: config.sample_rate,
            blocks: 0,
            phase: 0.0,
            step: 0.0,
            key: -1,
            velocity: 0.0,
            sounding: false,
            line: [vec![0.0; DELAY], vec![0.0; DELAY]],
            at: 0,
        })
    }

    fn process(
        &mut self,
        _process: Process,
        mut audio: clack_plugin::prelude::Audio,
        events: Events,
    ) -> Result<ProcessStatus, PluginError> {
        let which = self.shared.which;
        self.blocks += 1;
        if which == Which::Crash && self.blocks as f64 >= self.shared.value() {
            std::process::abort();
        }
        if which == Which::Slow {
            let ms = self.shared.value();
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
        }
        let frames = audio.frames_count() as usize;
        let mut next = 0u32;
        let count = events.input.len();
        let mut value = self.shared.value();
        let mut port = audio.port_pair(0).ok_or(PluginError::Message("no port"))?;
        let mut channels = port
            .channels()?
            .into_f32()
            .ok_or(PluginError::Message("not f32"))?;
        for frame in 0..frames {
            // Everything that happens on this frame, in order.
            while next < count {
                let Some(event) = events.input.get(next) else {
                    break;
                };
                if event.header().time() as usize > frame {
                    break;
                }
                next += 1;
                if let Some(change) = event.as_event::<ParamValueEvent>() {
                    value = change.value();
                    self.shared.value.store(value.to_bits(), Ordering::Relaxed);
                } else if let Some(on) = event.as_event::<NoteOnEvent>() {
                    let key = on.as_raw().key;
                    self.key = key;
                    self.velocity = on.velocity();
                    self.step = key_hz(key) / self.rate;
                    self.phase = 0.0;
                    self.sounding = true;
                    self.shared.played.fetch_add(1, Ordering::Relaxed);
                } else if let Some(off) = event.as_event::<NoteOffEvent>() {
                    if off.as_raw().key == self.key {
                        self.sounding = false;
                    }
                }
            }
            if which == Which::Tone {
                let sample = if self.sounding {
                    // A triangle from -1 up to 1 and back, or a square.
                    let shaped = match self.shared.shape.load(Ordering::Relaxed) {
                        1 if self.phase < 0.5 => 1.0,
                        1 => -1.0,
                        _ => 4.0 * (self.phase - 0.5).abs() - 1.0,
                    };
                    self.phase += self.step;
                    if self.phase >= 1.0 {
                        self.phase -= 1.0;
                    }
                    (value * self.velocity * shaped) as f32
                } else {
                    0.0
                };
                for channel in channels.iter_mut() {
                    match channel {
                        ChannelPair::OutputOnly(out) | ChannelPair::InPlace(out) => {
                            out[frame] = sample
                        }
                        ChannelPair::InputOutput(_, out) => out[frame] = sample,
                        ChannelPair::InputOnly(_) => {}
                    }
                }
            } else if which == Which::Delay {
                let at = self.at;
                for (c, channel) in channels.iter_mut().enumerate().take(2) {
                    let line = &mut self.line[c];
                    match channel {
                        ChannelPair::InputOutput(input, out) => {
                            out[frame] = line[at] * value as f32;
                            line[at] = input[frame];
                        }
                        ChannelPair::InPlace(buffer) => {
                            let later = line[at] * value as f32;
                            line[at] = buffer[frame];
                            buffer[frame] = later;
                        }
                        ChannelPair::OutputOnly(out) => out[frame] = 0.0,
                        ChannelPair::InputOnly(_) => {}
                    }
                }
                self.at = (at + 1) % DELAY;
            } else {
                let gain = if which == Which::Gain {
                    value as f32
                } else {
                    1.0
                };
                for channel in channels.iter_mut() {
                    match channel {
                        ChannelPair::InputOutput(input, out) => out[frame] = input[frame] * gain,
                        ChannelPair::InPlace(buffer) => buffer[frame] *= gain,
                        ChannelPair::OutputOnly(out) => out[frame] = 0.0,
                        ChannelPair::InputOnly(_) => {}
                    }
                }
            }
        }
        Ok(ProcessStatus::Continue)
    }
}

/// The frequency of a MIDI key, from 440 Hz at key 69, by whole semitones
/// so that it needs no library of maths.
fn key_hz(key: i16) -> f64 {
    const SEMITONE: f64 = 1.059_463_094_359_295_3;
    let mut hz = 440.0;
    for _ in 69..key.clamp(0, 127) {
        hz *= SEMITONE;
    }
    for _ in key.clamp(0, 127)..69 {
        hz /= SEMITONE;
    }
    hz
}

fn take_params(shared: &Shared, input: &InputEvents) {
    for event in input {
        if let Some(change) = event.as_event::<ParamValueEvent>() {
            shared
                .value
                .store(change.value().to_bits(), Ordering::Relaxed);
        }
    }
}

impl PluginAudioProcessorParams for Voice<'_> {
    fn flush(&mut self, input: &InputEvents, _output: &mut OutputEvents) {
        take_params(self.shared, input);
    }
}

impl PluginMainThreadParams for Main<'_> {
    fn count(&mut self) -> u32 {
        1
    }

    fn get_info(&mut self, index: u32, writer: &mut ParamInfoWriter) {
        if index != 0 {
            return;
        }
        let (name, min, max, default) = self.shared.which.param();
        writer.set(&ParamInfo {
            id: ClapId::new(1),
            flags: ParamInfoFlags::IS_AUTOMATABLE,
            cookie: clack_plugin::utils::Cookie::empty(),
            name,
            module: b"",
            min_value: min,
            max_value: max,
            default_value: default,
        });
    }

    fn get_value(&mut self, id: ClapId) -> Option<f64> {
        (id.get() == 1).then(|| self.shared.value())
    }

    fn value_to_text(
        &mut self,
        _id: ClapId,
        value: f64,
        writer: &mut ParamDisplayWriter,
    ) -> std::fmt::Result {
        write!(writer, "{value:.3}")
    }

    fn text_to_value(&mut self, _id: ClapId, text: &CStr) -> Option<f64> {
        text.to_str().ok()?.trim().parse().ok()
    }

    fn flush(&mut self, input: &InputEvents, _output: &mut OutputEvents) {
        take_params(self.shared, input);
    }
}

/// The state is a line of text: `ojtest1 value=<v> shape=<0|1> played=<n>`.
impl PluginStateImpl for Main<'_> {
    fn save(&mut self, output: &mut OutputStream) -> Result<(), PluginError> {
        let shared = self.shared;
        let line = format!(
            "ojtest1 value={} shape={} played={}",
            shared.value(),
            shared.shape.load(Ordering::Relaxed),
            shared.played.load(Ordering::Relaxed)
        );
        output.write_all(line.as_bytes())?;
        Ok(())
    }

    fn load(&mut self, input: &mut InputStream) -> Result<(), PluginError> {
        let mut text = String::new();
        input.read_to_string(&mut text)?;
        let mut words = text.split_whitespace();
        if words.next() != Some("ojtest1") {
            return Err(PluginError::Message("not a state of this plugin"));
        }
        for word in words {
            let (key, value) = word.split_once('=').unwrap_or((word, ""));
            let shared = self.shared;
            match key {
                "value" => {
                    let v: f64 = value.parse().map_err(|_| PluginError::Message("value"))?;
                    shared.value.store(v.to_bits(), Ordering::Relaxed);
                }
                "shape" => shared
                    .shape
                    .store(value.parse().unwrap_or(0), Ordering::Relaxed),
                "played" => shared
                    .played
                    .store(value.parse().unwrap_or(0), Ordering::Relaxed),
                _ => {}
            }
        }
        Ok(())
    }
}

impl PluginLatencyImpl for Main<'_> {
    fn get(&mut self) -> u32 {
        match self.shared.which {
            Which::Delay => DELAY as u32,
            _ => 0,
        }
    }
}

impl PluginAudioPortsImpl for Main<'_> {
    fn count(&mut self, is_input: bool) -> u32 {
        match (self.shared.which, is_input) {
            (Which::Tone, true) => 0,
            _ => 1,
        }
    }

    fn get(&mut self, index: u32, is_input: bool, writer: &mut AudioPortInfoWriter) {
        if index >= PluginAudioPortsImpl::count(self, is_input) {
            return;
        }
        let channels = if self.shared.which == Which::Tone {
            1
        } else {
            2
        };
        writer.set(&AudioPortInfo {
            id: ClapId::new(if is_input { 10 } else { 20 }),
            name: if is_input { b"In" } else { b"Out" },
            channel_count: channels,
            flags: AudioPortFlags::IS_MAIN,
            port_type: Some(if channels == 1 {
                AudioPortType::MONO
            } else {
                AudioPortType::STEREO
            }),
            in_place_pair: None,
        });
    }
}

impl PluginNotePortsImpl for Main<'_> {
    fn count(&mut self, is_input: bool) -> u32 {
        u32::from(self.shared.which == Which::Tone && is_input)
    }

    fn get(&mut self, index: u32, is_input: bool, writer: &mut NotePortInfoWriter) {
        if index == 0 && is_input && self.shared.which == Which::Tone {
            writer.set(&NotePortInfo {
                id: ClapId::new(1),
                name: b"Notes",
                supported_dialects: NoteDialects::CLAP,
                preferred_dialect: Some(NoteDialect::Clap),
            });
        }
    }
}

struct TestEntry {
    factory: PluginFactoryWrapper<TestFactory>,
}

impl Entry for TestEntry {
    fn new(path: Option<&CStr>) -> Result<Self, EntryLoadError> {
        if path.is_some_and(|p| p.to_string_lossy().contains("crash-on-scan")) {
            std::process::abort();
        }
        Ok(Self {
            factory: PluginFactoryWrapper::new(TestFactory::new()),
        })
    }

    fn declare_factories<'a>(&'a self, builder: &mut EntryFactories<'a>) {
        builder.register_factory(&self.factory);
    }
}

struct TestFactory {
    descriptors: Vec<clack_plugin::plugin::PluginDescriptor>,
}

impl TestFactory {
    fn new() -> Self {
        let descriptors = IDS
            .iter()
            .zip(NAMES)
            .zip(WHICH)
            .map(|((id, name), which)| {
                clack_plugin::plugin::PluginDescriptor::new(id, name)
                    .with_vendor("Openjammer")
                    .with_features(which.features().iter().copied())
            })
            .collect();
        Self { descriptors }
    }
}

impl PluginFactoryImpl for TestFactory {
    fn plugin_count(&self) -> u32 {
        self.descriptors.len() as u32
    }

    fn plugin_descriptor(&self, index: u32) -> Option<&clack_plugin::plugin::PluginDescriptor> {
        self.descriptors.get(index as usize)
    }

    fn create_plugin<'a>(
        &'a self,
        host: clack_plugin::host::HostInfo<'a>,
        id: &CStr,
    ) -> Option<PluginInstance<'a>> {
        let index = self.descriptors.iter().position(|d| d.id() == Some(id))?;
        let which = WHICH[index];
        Some(PluginInstance::new::<Test>(
            host,
            &self.descriptors[index],
            move |_| {
                Ok(Shared {
                    which,
                    value: AtomicU64::new(which.param().3.to_bits()),
                    shape: AtomicU32::new(0),
                    played: AtomicU64::new(0),
                })
            },
            |_host, shared| Ok(Main { shared }),
        ))
    }
}

clack_plugin::clack_export_entry!(TestEntry);
