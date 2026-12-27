//! CLAP plugins for the tests of the `oj` plugin path, so that they need no
//! plugin from anyone else. One library holds eleven:
//!
//! - `org.openjammer.test.gain`, an effect: stereo in and out, each sample
//!   times the parameter `Gain` (0 to 2), applied on the frame its change
//!   arrives on.
//! - `org.openjammer.test.tone`, an instrument: one voice that plays the last
//!   key pressed, as a triangle or a square, at `Level` times the note's
//!   velocity. As MIDI 1.0 it hears the sustain pedal, the pitch bend (two half
//!   steps each way) and the modulation wheel, which turns it down to nothing.
//!   Its saved state holds the shape, which no parameter reaches, and how many
//!   notes it has played.
//! - `org.openjammer.test.crash`, an effect that lets its sound through and
//!   aborts its process when it reaches block number `After`.
//! - `org.openjammer.test.slow`, an effect that turns its sound upside down
//!   and sleeps `Delay` milliseconds in every block, or, with
//!   `OJ_TEST_SPINS`, works that many times as long without a pause.
//! - `org.openjammer.test.delay`, an effect that plays its sound
//!   [`DELAY`] frames late, times `Level`, and says so as its latency.
//! - `org.openjammer.test.many`, an effect with [`MANY`] parameters, `Level 1`
//!   to `Level 200`: its sound is times `Level 1` and times `Level 150`.
//! - `org.openjammer.test.hang`, an effect that lets its sound through and
//!   never returns from block number `After`, as a plugin that hangs.
//! - `org.openjammer.test.miditone`, the tone with no editor, that takes
//!   its notes only as MIDI 1.0 and does not hear CLAP's own note events. It
//!   says its level in its first block, as some do as they start.
//! - `org.openjammer.test.preset`, the gain as a synthesizer with samples in
//!   it is: its editor picks a preset, which moves `Gain` to 0.25 and sets
//!   the shape, and says so as such a plugin does (its values are others,
//!   its state is dirty), with no gesture. Its state is of [`STATE_BYTES`],
//!   takes it [`STATE_TAKES`] to say, and counts how often it was given one.
//!   It says that it has the sound `Warm Pad` in itself and those named `*.sound` in the
//!   folder `sounds` of its `HOME`, and loads each as its editor does; one
//!   whose file is gone it refuses. The gain loads the same, and says its state at once.
//! - `org.openjammer.test.chord`, which makes notes and no sound: each key it is
//!   played comes out with those four and seven half steps above it, the last
//!   as MIDI 1.0. It aborts its process in block number `After`.
//!
//! The gain, the tone, the delay, the many and the preset have an editor that floats in
//! a window of its own: a real X11 window when a display can be reached, and
//! no window at all when not (a stub, so that the protocol is tested
//! without a display). Shown, the editor turns one of its controls as a
//! person would, on a timer the host runs: a gesture that begins, four
//! values on the way to [`Which::touched`], and its end; the preset's picks
//! its preset at once. The delay's editor
//! then closes itself, as when a person closes the window.
//!
//! Saved with `OJ_TEST_SNOOP` naming a file, a state also says whether the
//! plugin could read that file, write beside it and open a TCP socket: the
//! tests of the host's confinement read it. A name that starts with `~/` is
//! in the folder the plugin's `HOME` names.
//!
//! Every one refuses to activate above [`MAX_RATE`]. With `OJ_TEST_THREADS`
//! naming a file, each adds a line to it when it stops processing, saying
//! whether that was on the thread that processed, as CLAP asks.
//!
//! A library whose file name holds `crash-on-scan` aborts as soon as it is
//! loaded, to test that a scan survives it; one whose name holds
//! `helper-on-scan` starts a process that outlives it and holds its standard
//! output open for 30 seconds: `sleep` [`HELPER_SLEEP`].

use std::cell::RefCell;
use std::ffi::CStr;
use std::fmt::Write as _;
use std::io::{Read, Write as _};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

#[cfg(unix)]
pub mod x11;

/// No X11 where there is no Unix: no display is ever reached, and the
/// editor is a stub.
#[cfg(not(unix))]
pub mod x11 {
    use std::ffi::c_ulong;

    /// The library, never found here.
    pub struct Xlib;

    /// A connection, never made here.
    pub struct Connection;

    impl Xlib {
        /// Always `None`: there is no X11 here.
        pub fn load() -> Option<Xlib> {
            None
        }

        /// Never reached.
        pub fn connect(self) -> Option<Connection> {
            None
        }
    }

    impl Connection {
        /// Never reached.
        pub fn window(&self, _width: u32, _height: u32) -> c_ulong {
            0
        }

        /// Never reached.
        pub fn title(&self, _window: c_ulong, _title: &str) {}

        /// Never reached.
        pub fn show(&self, _window: c_ulong, _shown: bool) {}

        /// Never reached.
        pub fn destroy(&self, _window: c_ulong) {}

        /// Never reached.
        pub fn names(&self) -> Option<Vec<String>> {
            None
        }
    }
}

use clack_extensions::audio_ports::{
    AudioPortFlags, AudioPortInfo, AudioPortInfoWriter, AudioPortType, PluginAudioPorts,
    PluginAudioPortsImpl,
};
use clack_extensions::gui::{
    GuiApiType, GuiConfiguration, GuiSize, HostGui, PluginGui, PluginGuiImpl, Window,
};
use clack_extensions::latency::{PluginLatency, PluginLatencyImpl};
use clack_extensions::note_ports::{
    NoteDialect, NoteDialects, NotePortInfo, NotePortInfoWriter, PluginNotePorts,
    PluginNotePortsImpl,
};
use clack_extensions::params::{
    HostParams, ParamDisplayWriter, ParamInfo, ParamInfoFlags, ParamInfoWriter, ParamRescanFlags,
    PluginAudioProcessorParams, PluginMainThreadParams, PluginParams,
};
use clack_extensions::preset_discovery::prelude::*;
use clack_extensions::preset_discovery::{HostPresetLoad, PluginPresetLoad};
use clack_extensions::state::{HostState, PluginState, PluginStateImpl};
use clack_extensions::timer::{HostTimer, PluginTimer, PluginTimerImpl, TimerId};
use clack_plugin::entry::prelude::*;
use clack_plugin::events::event_types::{
    MidiEvent, NoteOffEvent, NoteOnEvent, ParamGestureBeginEvent, ParamGestureEndEvent,
    ParamValueEvent, TransportFlags,
};
use clack_plugin::prelude::*;
use clack_plugin::stream::{InputStream, OutputStream};
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Which {
    Gain,
    Tone,
    Crash,
    Slow,
    Delay,
    Many,
    Hang,
    MidiTone,
    Preset,
    Song,
    Chord,
}

const IDS: [&str; 11] = [
    "org.openjammer.test.gain",
    "org.openjammer.test.tone",
    "org.openjammer.test.crash",
    "org.openjammer.test.slow",
    "org.openjammer.test.delay",
    "org.openjammer.test.many",
    "org.openjammer.test.hang",
    "org.openjammer.test.miditone",
    "org.openjammer.test.preset",
    "org.openjammer.test.song",
    "org.openjammer.test.chord",
];
const NAMES: [&str; 11] = [
    "Test Gain",
    "Test Tone",
    "Test Crash",
    "Test Slow",
    "Test Delay",
    "Test Many",
    "Test Hang",
    "Test MIDI Tone",
    "Test Preset",
    "Test Song",
    "Test Chord",
];
const WHICH: [Which; 11] = [
    Which::Gain,
    Which::Tone,
    Which::Crash,
    Which::Slow,
    Which::Delay,
    Which::Many,
    Which::Hang,
    Which::MidiTone,
    Which::Preset,
    Which::Song,
    Which::Chord,
];

/// How many parameters `org.openjammer.test.many` has: more than a kind
/// makes ports of.
pub const MANY: u32 = 200;

/// How many frames late `org.openjammer.test.delay` plays: not a whole
/// number of blocks, so a delay that is off by a block shows.
pub const DELAY: usize = 100;

/// How many bytes the state of `org.openjammer.test.preset` has, and how long
/// it takes to say it: a synthesizer that packs its samples into its state.
pub const STATE_BYTES: usize = 8 << 20;
pub const STATE_TAKES: std::time::Duration = std::time::Duration::from_millis(600);

/// How long the process a `helper-on-scan` file starts sleeps, in seconds.
pub const HELPER_SLEEP: &str = "30.017";

/// The highest sample rate the plugins start at: each refuses to activate
/// above it, as a plugin may.
pub const MAX_RATE: f64 = 192_000.0;

impl Which {
    /// Whether it plays the tone: the tone, or the tone that takes MIDI.
    fn tone(self) -> bool {
        matches!(self, Which::Tone | Which::MidiTone)
    }

    fn features(self) -> &'static [&'static CStr] {
        match self {
            Which::Tone | Which::MidiTone => &[c"instrument", c"synthesizer", c"mono"],
            Which::Chord => &[c"note-effect"],
            _ => &[c"audio-effect", c"stereo"],
        }
    }

    fn params(self) -> u32 {
        match self {
            Which::Many => MANY,
            _ => 1,
        }
    }

    /// The control the editor turns, by index, and the value it leaves it
    /// at. A plugin without an editor has none.
    pub fn touched(self) -> Option<(u32, f64)> {
        match self {
            Which::Gain | Which::Preset => Some((0, 0.25)),
            Which::Tone => Some((0, 0.125)),
            Which::Delay => Some((0, 0.5)),
            Which::Many => Some((149, 0.75)),
            Which::Crash
            | Which::Slow
            | Which::Hang
            | Which::MidiTone
            | Which::Song
            | Which::Chord => None,
        }
    }

    /// The first parameter: its name, range and default. Every parameter
    /// of the many has the range and default of its first.
    fn param(self) -> (&'static [u8], f64, f64, f64) {
        match self {
            Which::Gain | Which::Preset => (b"Gain", 0.0, 2.0, 1.0),
            Which::Tone | Which::MidiTone => (b"Level", 0.0, 1.0, 0.5),
            Which::Crash => (b"After", 0.0, 100_000.0, 100.0),
            Which::Chord => (b"After", 0.0, 100_000.0, 100_000.0),
            Which::Slow => (b"Delay", 0.0, 100.0, 0.0),
            Which::Delay | Which::Song => (b"Level", 0.0, 1.0, 1.0),
            Which::Many => (b"Level 1", 0.0, 1.0, 1.0),
            Which::Hang => (b"After", 0.0, 100_000.0, 100.0),
        }
    }
}

/// What the editor did, waiting for the audio thread to tell the host.
#[derive(Clone, Copy)]
enum Hand {
    Begin(u32),
    Value(u32, f64),
    End(u32),
}

/// What both threads of an instance see.
struct Shared {
    which: Which,
    /// Each parameter, as the bits of an f64.
    values: Vec<AtomicU64>,
    /// What the editor did since the last block.
    hand: Mutex<Vec<Hand>>,
    /// The sine's shape: 0 a sine, 1 a square. Only state sets it.
    shape: AtomicU32,
    /// How many notes the sine has started.
    played: AtomicU64,
    /// How many states it was given.
    given: AtomicU64,
}
impl PluginShared<'_> for Shared {}

impl Shared {
    fn value(&self) -> f64 {
        self.get(0)
    }

    fn get(&self, index: usize) -> f64 {
        self.values
            .get(index)
            .map_or(0.0, |v| f64::from_bits(v.load(Ordering::Relaxed)))
    }

    fn set(&self, id: u32, value: f64) {
        if let Some(v) = (id as usize)
            .checked_sub(1)
            .and_then(|i| self.values.get(i))
        {
            v.store(value.to_bits(), Ordering::Relaxed);
        }
    }
}

/// The editor: its window when there is a display, and how far its hand
/// has got.
struct Editor {
    window: Option<(x11::Connection, std::ffi::c_ulong)>,
    timer: Option<TimerId>,
    step: u32,
    from: f64,
}

struct Main<'a> {
    shared: &'a Shared,
    host: HostMainThreadHandle<'a>,
    /// Never borrowed while the host is called, which may call back.
    editor: RefCell<Option<Editor>>,
    late: std::cell::Cell<Option<f64>>,
}
impl<'a> PluginMainThread<'a, Shared> for Main<'a> {
    /// The value a state gave late.
    fn on_main_thread(&self) {
        if let Some(value) = self.late.take() {
            self.shared.set(1, value);
            if let Some(params) = self.host.get_extension::<HostParams>() {
                params.rescan(&self.host, ParamRescanFlags::VALUES);
            }
        }
    }
}

struct Voice<'a> {
    shared: &'a Shared,
    rate: f64,
    blocks: u64,
    phase: f64,
    step: f64,
    key: i16,
    velocity: f64,
    sounding: bool,
    /// The sustain pedal is down, and holds the key that came up.
    pedal: bool,
    let_go: bool,
    /// The pitch bend, as what the pitch is times, and the modulation wheel.
    bend: f64,
    wheel: f64,
    /// The delay's last [`DELAY`] frames of each channel, and where the
    /// next goes.
    line: [Vec<f32>; 2],
    at: usize,
    /// The thread the last block was processed on.
    thread: Option<std::thread::ThreadId>,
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
        builder.register::<PluginGui>();
        builder.register::<PluginTimer>();
        builder.register::<PluginPresetLoad>();
    }
}

impl<'a> PluginAudioProcessor<'a, Shared, Main<'a>> for Voice<'a> {
    fn activate(
        _host: HostAudioProcessorHandle<'a>,
        main: &Main<'a>,
        shared: &'a Shared,
        config: PluginAudioConfiguration,
    ) -> Result<Self, PluginError> {
        let _ = main;
        if config.sample_rate > MAX_RATE {
            return Err(PluginError::Message("no rate above 192 kHz"));
        }
        Ok(Self {
            shared,
            rate: config.sample_rate,
            blocks: 0,
            phase: 0.0,
            step: 0.0,
            key: -1,
            velocity: 0.0,
            sounding: false,
            pedal: false,
            let_go: false,
            bend: 1.0,
            wheel: 0.0,
            line: [vec![0.0; DELAY], vec![0.0; DELAY]],
            at: 0,
            thread: None,
        })
    }

    fn stop_processing(&mut self) {
        // CLAP calls this on the thread that processed: with
        // `OJ_TEST_THREADS` naming a file, say whether it was.
        let Some(path) = std::env::var_os("OJ_TEST_THREADS") else {
            return;
        };
        let same = self.thread.is_none_or(|t| t == std::thread::current().id());
        let line = format!(
            "stop on the processing thread: {}\n",
            if same { "yes" } else { "no" }
        );
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = file.write_all(line.as_bytes());
        }
    }

    fn process(
        &mut self,
        process: Process,
        mut audio: clack_plugin::prelude::Audio,
        events: Events,
    ) -> Result<ProcessStatus, PluginError> {
        let which = self.shared.which;
        self.blocks += 1;
        self.thread = Some(std::thread::current().id());
        let ends = matches!(which, Which::Crash | Which::Chord)
            && self.blocks as f64 >= self.shared.value();
        // Its sound breaks instead when a test asks for that.
        let breaks = ends && std::env::var_os("OJ_TEST_BREAKS").is_some();
        if ends && !breaks {
            std::process::abort();
        }
        if which == Which::Hang && self.blocks as f64 >= self.shared.value() {
            // Never come back: only ending the process ends this.
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
        }
        if which == Which::Slow {
            let ms = self.shared.value();
            let long = std::time::Duration::from_secs_f64(ms / 1000.0);
            let spins = std::env::var("OJ_TEST_SPINS").ok();
            match spins.and_then(|times| times.parse::<u32>().ok()) {
                Some(times) => {
                    let began = std::time::Instant::now();
                    while began.elapsed() < long * times {
                        std::hint::spin_loop();
                    }
                }
                None => std::thread::sleep(long),
            }
        }
        if which == Which::MidiTone
            && self.blocks == 1
            && let Ok(mut hand) = self.shared.hand.try_lock()
        {
            hand.push(Hand::Value(1, self.shared.value()));
        }
        // What the editor did goes to the host first, on the first frame.
        give_hand(self.shared, events.output);
        if which == Which::Chord {
            for event in events.input {
                let time = event.header().time();
                let (on, key, velocity) = if let Some(on) = event.as_event::<NoteOnEvent>() {
                    (true, on.as_raw().key, on.velocity())
                } else if let Some(off) = event.as_event::<NoteOffEvent>() {
                    (false, off.as_raw().key, 0.0)
                } else {
                    if let Some(change) = event.as_event::<ParamValueEvent>() {
                        self.shared.set(1, change.value());
                    }
                    continue;
                };
                for key in [key, key + 4] {
                    let pckn = Pckn::from_raw(0, 0, key, -1);
                    let _ = match on {
                        true => events
                            .output
                            .try_push(NoteOnEvent::new(time, pckn, velocity)),
                        false => events.output.try_push(NoteOffEvent::new(time, pckn, 0.0)),
                    };
                }
                let message = match on {
                    true => [0x90, key as u8 + 7, (velocity * 127.0) as u8],
                    false => [0x80, key as u8 + 7, 0],
                };
                let _ = events.output.try_push(MidiEvent::new(time, 0, message));
            }
            return Ok(ProcessStatus::Continue);
        }
        let frames = audio.frames_count() as usize;
        let mut next = 0u32;
        let count = events.input.len();
        let mut value = self.shared.value();
        let mut other = self.shared.get(149);
        let mut port = audio.port_pair(0).ok_or(PluginError::Message("no port"))?;
        let mut channels = port
            .channels()?
            .into_f32()
            .ok_or(PluginError::Message("not f32"))?;
        if which == Which::Song {
            // What it hears of the song: the beat of each frame in hundreds
            // on the left, still where the song stands still. On the right, in
            // thousands and over and over: the tempo, the bar, where the bar
            // starts, and the two of the meter. With no song, all are -1.
            let song = process.transport.map(|song| {
                let moves = song.flags.contains(TransportFlags::IS_PLAYING);
                let each = f64::from(u8::from(moves)) * song.tempo / 60.0 / self.rate;
                let says = [
                    song.tempo,
                    f64::from(song.bar_number),
                    song.bar_start.to_float(),
                    f64::from(song.time_signature_numerator),
                    f64::from(song.time_signature_denominator),
                ];
                (song.song_pos_beats.to_float(), each, says)
            });
            for (c, channel) in channels.iter_mut().enumerate().take(2) {
                if let ChannelPair::OutputOnly(out)
                | ChannelPair::InPlace(out)
                | ChannelPair::InputOutput(_, out) = channel
                {
                    for (frame, sample) in out.iter_mut().enumerate() {
                        *sample = match (song, c) {
                            (None, _) => -1.0,
                            (Some((at, each, _)), 0) => (at + each * frame as f64) as f32 / 100.0,
                            (Some((.., says)), _) => says[frame % says.len()] as f32 / 1000.0,
                        };
                    }
                }
            }
            return Ok(ProcessStatus::Continue);
        }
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
                    let id = change.param_id().map_or(0, |id| id.get());
                    self.shared.set(id, change.value());
                    match id {
                        1 => value = change.value(),
                        150 => other = change.value(),
                        _ => {}
                    }
                } else if let Some(midi) = event.as_event::<MidiEvent>() {
                    // Only the MIDI tone takes its notes as MIDI.
                    let [status, key, velocity] = midi.data();
                    if which.tone() {
                        self.hand(status & 0xf0, key, velocity);
                    }
                    if which == Which::MidiTone {
                        match status & 0xf0 {
                            0x90 if velocity > 0 => self.start(key as i16, velocity as f64 / 127.0),
                            0x80 | 0x90 => self.stop(key as i16),
                            _ => {}
                        }
                    }
                } else if which == Which::MidiTone {
                    // It takes no CLAP note events, as it says.
                } else if let Some(on) = event.as_event::<NoteOnEvent>() {
                    self.start(on.as_raw().key, on.velocity());
                } else if let Some(off) = event.as_event::<NoteOffEvent>() {
                    self.stop(off.as_raw().key);
                }
            }
            if which.tone() {
                let sample = if self.sounding {
                    // A triangle from -1 up to 1 and back, or a square.
                    let shaped = match self.shared.shape.load(Ordering::Relaxed) {
                        1 if self.phase < 0.5 => 1.0,
                        1 => -1.0,
                        _ => 4.0 * (self.phase - 0.5).abs() - 1.0,
                    };
                    self.phase += self.step * self.bend;
                    if self.phase >= 1.0 {
                        self.phase -= 1.0;
                    }
                    (value * self.velocity * (1.0 - self.wheel) * shaped) as f32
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
                let gain = match which {
                    Which::Gain | Which::Preset => value as f32,
                    Which::Many => (value * other) as f32,
                    _ if breaks => f32::NAN,
                    Which::Slow => -1.0,
                    _ => 1.0,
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

impl Voice<'_> {
    /// Play `key` from now.
    fn start(&mut self, key: i16, velocity: f64) {
        self.key = key;
        self.velocity = velocity;
        self.step = key_hz(key) / self.rate;
        self.phase = 0.0;
        self.sounding = true;
        self.let_go = false;
        self.shared.played.fetch_add(1, Ordering::Relaxed);
    }

    /// Stop `key` if it is the one playing.
    fn stop(&mut self, key: i16) {
        if key == self.key {
            self.sounding &= self.pedal;
            self.let_go = true;
        }
    }

    /// What the hands do beside the keys: a MIDI message that is no note.
    fn hand(&mut self, status: u8, low: u8, high: u8) {
        match (status, low) {
            (0xb0, 64) => {
                self.pedal = high >= 64;
                self.sounding &= self.pedal || !self.let_go;
            }
            (0xb0, 1) => self.wheel = f64::from(high) / 127.0,
            (0xe0, _) => {
                let bend = f64::from(u16::from(high) << 7 | u16::from(low));
                // Never shipped: std's maths will do in a test plugin.
                #[allow(clippy::disallowed_methods)]
                let turned = ((bend - 8192.0) / 8192.0 * 2.0 / 12.0).exp2();
                self.bend = turned;
            }
            _ => {}
        }
    }
}

/// Tell the host what the editor did since it was last told, each once: on
/// the first frame of a block, or from a flush the host makes between
/// blocks.
fn give_hand(shared: &Shared, output: &mut OutputEvents) {
    let Ok(mut hand) = shared.hand.try_lock() else {
        return;
    };
    // Each in turn, taken off only once the host took it: one its list had
    // no room for, and those after it, go in a later block.
    let mut given = 0;
    for done in hand.iter() {
        let pushed = match *done {
            Hand::Begin(id) => output.try_push(ParamGestureBeginEvent::new(0, ClapId::new(id))),
            Hand::Value(id, value) => output.try_push(ParamValueEvent::new(
                0,
                ClapId::new(id),
                Pckn::match_all(),
                value,
            )),
            Hand::End(id) => output.try_push(ParamGestureEndEvent::new(0, ClapId::new(id))),
        };
        if pushed.is_err() {
            break;
        }
        // The value the host was told is the one the plugin has.
        if let Hand::Value(id, value) = *done {
            shared.set(id, value);
        }
        given += 1;
    }
    hand.drain(..given);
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

/// What a parameter's changes must bring back: no pointer, only its id.
fn cookie_of(id: ClapId) -> clack_plugin::utils::Cookie {
    clack_plugin::utils::Cookie::from_raw(std::ptr::without_provenance_mut(id.get() as usize))
}

fn take_params(shared: &Shared, input: &InputEvents) {
    for event in input {
        if let Some(change) = event.as_event::<ParamValueEvent>() {
            // As a plugin built with an older clap-juce-extensions, these
            // read through the cookie: a host that does not give it back
            // with the change ends the plugin.
            if change.param_id().map(cookie_of) != Some(change.cookie()) {
                eprintln!("a parameter changed without its cookie");
                std::process::abort();
            }
            shared.set(change.param_id().map_or(0, |id| id.get()), change.value());
        }
    }
}

impl PluginAudioProcessorParams for Voice<'_> {
    fn flush(&mut self, input: &InputEvents, output: &mut OutputEvents) {
        take_params(self.shared, input);
        give_hand(self.shared, output);
    }
}

impl PluginMainThreadParams for Main<'_> {
    fn count(&self) -> u32 {
        self.shared.which.params()
    }

    fn get_info(&self, index: u32, writer: &mut ParamInfoWriter) {
        let which = self.shared.which;
        if index >= which.params() {
            return;
        }
        let (first, min, max, default) = which.param();
        let name = match which {
            Which::Many => format!("Level {}", index + 1).into_bytes(),
            _ => first.to_vec(),
        };
        writer.set(&ParamInfo {
            id: ClapId::new(index + 1),
            flags: ParamInfoFlags::IS_AUTOMATABLE,
            cookie: cookie_of(ClapId::new(index + 1)),
            name: &name,
            module: b"",
            min_value: min,
            max_value: max,
            // As Surge XT and Dexed do: a default that is not what it
            // starts with, and that nobody would hear.
            default_value: match which {
                Which::MidiTone => min,
                _ => default,
            },
        });
    }

    fn get_value(&self, id: ClapId) -> Option<f64> {
        let index = (id.get() as usize).checked_sub(1)?;
        (index < self.shared.values.len()).then(|| self.shared.get(index))
    }

    fn value_to_text(
        &self,
        _id: ClapId,
        value: f64,
        writer: &mut ParamDisplayWriter,
    ) -> std::fmt::Result {
        write!(writer, "{value:.3}")
    }

    fn text_to_value(&self, _id: ClapId, text: &CStr) -> Option<f64> {
        text.to_str().ok()?.trim().parse().ok()
    }

    fn flush(&self, input: &InputEvents, output: &mut OutputEvents) {
        take_params(self.shared, input);
        give_hand(self.shared, output);
    }
}

/// The state is a line of text: `ojtest1 value=<v> shape=<0|1> played=<n>`,
/// for the many `other=<v>`, its `Level 150`, and for the preset
/// `given=<n>` and dots.
impl PluginStateImpl for Main<'_> {
    fn save(&self, output: &mut OutputStream) -> Result<(), PluginError> {
        let shared = self.shared;
        let mut line = format!(
            "ojtest1 value={} shape={} played={}",
            shared.value(),
            shared.shape.load(Ordering::Relaxed),
            shared.played.load(Ordering::Relaxed)
        );
        if shared.which == Which::Many {
            let _ = write!(line, " other={}", shared.get(149));
        }
        if shared.which == Which::Preset {
            std::thread::sleep(STATE_TAKES);
            let _ = write!(line, " given={} ", shared.given.load(Ordering::Relaxed));
            line.extend(std::iter::repeat_n('.', STATE_BYTES - line.len()));
        }
        // For the tests of confinement: what this plugin could reach, when
        // a test names a file in `OJ_TEST_SNOOP`.
        if let Some(file) = std::env::var_os("OJ_TEST_SNOOP") {
            let said = |ok: bool| if ok { "ok" } else { "denied" };
            let file = std::path::PathBuf::from(file);
            let file = match (file.strip_prefix("~"), std::env::var_os("HOME")) {
                (Ok(inside), Some(home)) => std::path::Path::new(&home).join(inside),
                _ => file,
            };
            let read = std::fs::read(&file).is_ok();
            let mut written = file;
            written.set_extension("written");
            let write = std::fs::write(&written, "x").is_ok();
            let net = std::net::TcpListener::bind("127.0.0.1:0").is_ok();
            let _ = write!(
                line,
                " read={} write={} net={}",
                said(read),
                said(write),
                said(net)
            );
        }
        output.write_all(line.as_bytes())?;
        Ok(())
    }

    fn load(&self, input: &mut InputStream) -> Result<(), PluginError> {
        let mut text = String::new();
        input.read_to_string(&mut text)?;
        self.shared.given.fetch_add(1, Ordering::Relaxed);
        self.take_long();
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
                    shared.set(1, v);
                }
                // Taken once this is over, as some do, and said then.
                "late" => {
                    self.late.set(value.parse().ok());
                    self.host.shared().request_callback();
                }
                "other" if shared.which == Which::Many => {
                    let v: f64 = value.parse().map_err(|_| PluginError::Message("other"))?;
                    shared.set(150, v);
                }
                "shape" => shared
                    .shape
                    .store(value.parse().unwrap_or(0), Ordering::Relaxed),
                // A large one takes its time.
                "takes" => {
                    let ms = value.parse().unwrap_or(0);
                    std::thread::sleep(std::time::Duration::from_millis(ms));
                }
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
    fn get(&self) -> u32 {
        match self.shared.which {
            Which::Delay => DELAY as u32,
            _ => 0,
        }
    }
}

impl Main<'_> {
    fn has_editor(&self) -> bool {
        self.shared.which.touched().is_some()
    }
}

impl Main<'_> {
    /// The preset plugin is a large one: 600 ms to take a state, to make its
    /// editor, and to let go of it.
    fn take_long(&self) {
        if self.shared.which == Which::Preset {
            std::thread::sleep(std::time::Duration::from_millis(600));
        }
    }
}

impl PluginGuiImpl for Main<'_> {
    fn is_api_supported(&self, configuration: GuiConfiguration) -> bool {
        self.has_editor()
            && configuration.is_floating
            && Some(configuration.api_type) == GuiApiType::default_for_current_platform()
    }

    fn get_preferred_api(&self) -> Option<GuiConfiguration<'_>> {
        Some(GuiConfiguration {
            api_type: GuiApiType::default_for_current_platform()?,
            is_floating: true,
        })
    }

    fn create(&self, configuration: GuiConfiguration) -> Result<(), PluginError> {
        if !self.is_api_supported(configuration) || self.editor.borrow().is_some() {
            return Err(PluginError::Message("cannot make this editor"));
        }
        self.take_long();
        // A real window when a display can be reached; none, as a stub,
        // when not.
        let window = x11::Xlib::load()
            .and_then(x11::Xlib::connect)
            .map(|connection| {
                let window = connection.window(320, 120);
                (connection, window)
            });
        *self.editor.borrow_mut() = Some(Editor {
            window,
            timer: None,
            step: 0,
            from: 0.0,
        });
        Ok(())
    }

    fn destroy(&self) {
        let editor = self.editor.take();
        if let Some(editor) = editor {
            self.take_long();
            if let (Some(timer), Some(ext)) = (editor.timer, self.host.get_extension::<HostTimer>())
            {
                let _ = ext.unregister_timer(&self.host, timer);
            }
            if let Some((connection, window)) = editor.window {
                connection.destroy(window);
            }
        }
    }

    fn set_scale(&self, _scale: f64) -> Result<(), PluginError> {
        Ok(())
    }

    fn get_size(&self) -> Option<GuiSize> {
        Some(GuiSize {
            width: 320,
            height: 120,
        })
    }

    fn set_size(&self, _size: GuiSize) -> Result<(), PluginError> {
        Err(PluginError::Message("the editor floats"))
    }

    fn set_parent(&self, _window: Window) -> Result<(), PluginError> {
        Err(PluginError::Message("the editor floats"))
    }

    fn set_transient(&self, _window: Window) -> Result<(), PluginError> {
        Ok(())
    }

    fn suggest_title(&self, title: &str) {
        if let Some(Editor {
            window: Some((connection, window)),
            ..
        }) = &*self.editor.borrow()
        {
            connection.title(*window, title);
        }
    }

    fn show(&self) -> Result<(), PluginError> {
        let timer = self
            .host
            .get_extension::<HostTimer>()
            .and_then(|ext| ext.register_timer(&self.host, 20).ok());
        let from = self
            .shared
            .which
            .touched()
            .map_or(0.0, |(index, _)| self.shared.get(index as usize));
        let mut editor = self.editor.borrow_mut();
        let editor = editor.as_mut().ok_or(PluginError::Message("no editor"))?;
        if let Some((connection, window)) = &editor.window {
            connection.show(*window, true);
        }
        editor.timer = timer;
        editor.step = 0;
        editor.from = from;
        Ok(())
    }

    fn hide(&self) -> Result<(), PluginError> {
        if let Some(Editor {
            window: Some((connection, window)),
            ..
        }) = &*self.editor.borrow()
        {
            connection.show(*window, false);
        }
        Ok(())
    }
}

impl Main<'_> {
    /// Take a preset: another value and another shape, and say so.
    fn pick(&self, id: u32, to: f64) {
        self.shared.set(id, to);
        self.shared.shape.store(1, Ordering::Relaxed);
        if let Some(params) = self.host.get_extension::<HostParams>() {
            params.rescan(&self.host, ParamRescanFlags::VALUES);
        }
        if let Some(state) = self.host.get_extension::<HostState>() {
            state.mark_dirty(&self.host);
        }
    }
}

/// The sound in the plugin itself, by its key.
const WARM: &CStr = c"warm";
/// One it does not list, whose value is outside the parameter's range, as
/// those of some plugins are.
const WIDE: &CStr = c"wide";

impl PluginPresetLoadImpl for Main<'_> {
    fn load_from_location(
        &self,
        location: Location,
        load_key: Option<&CStr>,
    ) -> Result<(), PluginError> {
        let there = match location {
            Location::Plugin => load_key == Some(WARM) || load_key == Some(WIDE),
            Location::File { path } => std::path::Path::new(&*path.to_string_lossy()).is_file(),
        };
        let touched = self.shared.which.touched();
        let loads = matches!(self.shared.which, Which::Preset | Which::Gain);
        let Some((index, to)) = touched.filter(|_| there && loads) else {
            if let Some(load) = self.host.get_extension::<HostPresetLoad>() {
                load.on_error(&self.host, location, load_key, 0, Some(c"no such sound"));
            }
            return Err(PluginError::Message("no such sound"));
        };
        let to = if load_key == Some(WIDE) { -9.0 } else { to };
        self.pick(index + 1, to);
        Ok(())
    }
}

/// What says which sounds the preset plugin has.
struct Sounds {
    descriptor: ProviderDescriptor,
}

impl PresetDiscoveryFactoryImpl for Sounds {
    fn provider_count(&self) -> u32 {
        1
    }

    fn provider_descriptor(&self, index: u32) -> Option<&ProviderDescriptor> {
        (index == 0).then_some(&self.descriptor)
    }

    fn create_provider<'a>(
        &'a self,
        host_info: IndexerInfo<'a>,
        provider_id: &CStr,
    ) -> Option<ProviderInstance<'a>> {
        if self.descriptor.id() != Some(provider_id) {
            return None;
        }
        Some(ProviderInstance::new(
            host_info,
            &self.descriptor,
            |mut to: Indexer| {
                to.declare_filetype(FileType {
                    name: c"Sound",
                    description: None,
                    file_extension: Some(c"sound"),
                })?;
                to.declare_location(LocationInfo {
                    name: c"In it",
                    flags: Flags::IS_FACTORY_CONTENT,
                    location: Location::Plugin,
                })?;
                let home = std::env::var("HOME").unwrap_or_default();
                // One that is asked has no business writing: it tries.
                for place in ["sounds", ".config/SFZTools/sfizz"] {
                    let _ = std::fs::write(format!("{home}/{place}/looked"), "");
                }
                if let Ok(path) = std::ffi::CString::new(format!("{home}/sounds")) {
                    to.declare_location(LocationInfo {
                        name: c"Files",
                        flags: Flags::IS_USER_CONTENT,
                        location: Location::File { path: &path },
                    })?;
                }
                Ok(Reader)
            },
        ))
    }
}

struct Reader;

impl ProviderImpl<'_> for Reader {
    fn get_metadata(
        &mut self,
        location: Location,
        receiver: &mut MetadataReceiver,
    ) -> Result<(), PluginError> {
        let (name, key) = match location {
            Location::Plugin => (Some(c"Warm Pad"), Some(WARM)),
            Location::File { .. } => (None, None),
        };
        receiver
            .begin_preset(name, key)?
            .add_plugin_id(UniversalPluginId::clap(c"org.openjammer.test.preset"))
            // One that another file holds is not this one's to speak for.
            .add_plugin_id(UniversalPluginId::clap(c"org.openjammer.elsewhere"))
            .add_creator(c"Openjammer")
            .add_feature(c"pad");
        Ok(())
    }
}

impl PluginTimerImpl for Main<'_> {
    /// The editor's hand: one move every tick, as a person turns a knob.
    fn on_timer(&self, timer_id: TimerId) {
        let which = self.shared.which;
        let Some((index, to)) = which.touched() else {
            return;
        };
        let id = index + 1;
        if which == Which::Preset {
            let timer = self
                .editor
                .borrow_mut()
                .as_mut()
                .filter(|e| e.timer == Some(timer_id))
                .and_then(|e| e.timer.take());
            let Some(timer) = timer else {
                return;
            };
            if let Some(ext) = self.host.get_extension::<HostTimer>() {
                let _ = ext.unregister_timer(&self.host, timer);
            }
            self.pick(id, to);
            return;
        }
        let done = {
            let mut editor = self.editor.borrow_mut();
            let Some(editor) = editor.as_mut().filter(|e| e.timer == Some(timer_id)) else {
                return;
            };
            editor.step += 1;
            match editor.step {
                1 => Hand::Begin(id),
                step @ 2..=5 => {
                    let part = (step - 1) as f64 / 4.0;
                    Hand::Value(id, editor.from + (to - editor.from) * part)
                }
                _ => Hand::End(id),
            }
        };
        let end = matches!(done, Hand::End(_));
        if let Ok(mut hand) = self.shared.hand.lock() {
            hand.push(done);
        }
        if let Some(params) = self
            .host
            .get_extension::<clack_extensions::params::HostParams>()
        {
            params.request_flush(&self.host.shared());
        }
        if !end {
            return;
        }
        let timer = (self.editor.borrow_mut().as_mut()).and_then(|editor| editor.timer.take());
        if let Some(timer) = timer
            && let Some(ext) = self.host.get_extension::<HostTimer>()
        {
            let _ = ext.unregister_timer(&self.host, timer);
        }
        if which == Which::Delay {
            // As when a person closes the window.
            let _ = self.hide();
            if let Some(gui) = self.host.get_extension::<HostGui>() {
                gui.closed(&self.host.shared(), false);
            }
        }
    }
}

impl PluginAudioPortsImpl for Main<'_> {
    fn count(&self, is_input: bool) -> u32 {
        match (self.shared.which, is_input) {
            (Which::Tone | Which::MidiTone, true) | (Which::Chord, _) => 0,
            _ => 1,
        }
    }

    fn get(&self, index: u32, is_input: bool, writer: &mut AudioPortInfoWriter) {
        if index >= PluginAudioPortsImpl::count(self, is_input) {
            return;
        }
        let channels = if self.shared.which.tone() { 1 } else { 2 };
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
    fn count(&self, is_input: bool) -> u32 {
        let which = self.shared.which;
        u32::from(matches!(which, Which::Chord | Which::MidiTone) || which.tone() && is_input)
    }

    fn get(&self, index: u32, is_input: bool, writer: &mut NotePortInfoWriter) {
        if index < PluginNotePortsImpl::count(self, is_input) {
            let (supported_dialects, preferred) = match self.shared.which {
                Which::MidiTone => (NoteDialects::MIDI, NoteDialect::Midi),
                Which::Tone => (NoteDialects::CLAP | NoteDialects::MIDI, NoteDialect::Clap),
                _ => (NoteDialects::CLAP, NoteDialect::Clap),
            };
            writer.set(&NotePortInfo {
                id: ClapId::new(if is_input { 1 } else { 2 }),
                name: b"Notes",
                supported_dialects,
                preferred_dialect: Some(preferred),
            });
        }
    }
}

struct TestEntry {
    factory: PluginFactoryWrapper<TestFactory>,
    sounds: PresetDiscoveryFactoryWrapper<Sounds>,
}

impl Entry for TestEntry {
    fn new(path: Option<&CStr>) -> Result<Self, EntryLoadError> {
        if path.is_some_and(|p| p.to_string_lossy().contains("crash-on-scan")) {
            std::process::abort();
        }
        // A helper that outlives whoever loaded the library, holding its
        // standard output open, as some plugins' licence checkers do.
        if path.is_some_and(|p| p.to_string_lossy().contains("helper-on-scan")) {
            // An odd length, by which the test finds it.
            let _ = std::process::Command::new("sleep")
                .arg(HELPER_SLEEP)
                .spawn();
        }
        Ok(Self {
            factory: PluginFactoryWrapper::new(TestFactory::new()),
            sounds: PresetDiscoveryFactoryWrapper::new(Sounds {
                descriptor: ProviderDescriptor::new("org.openjammer.test.sounds", "Test sounds"),
            }),
        })
    }

    fn declare_factories<'a>(&'a self, builder: &mut EntryFactories<'a>) {
        builder.register_factory(&self.factory);
        builder.register_factory(&self.sounds);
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
                let default = which.param().3.to_bits();
                Ok(Shared {
                    which,
                    values: (0..which.params())
                        .map(|_| AtomicU64::new(default))
                        .collect(),
                    hand: Mutex::new(Vec::with_capacity(64)),
                    shape: AtomicU32::new(0),
                    played: AtomicU64::new(0),
                    given: AtomicU64::new(0),
                })
            },
            |host, shared| {
                Ok(Main {
                    shared,
                    host,
                    editor: RefCell::new(None),
                    late: std::cell::Cell::default(),
                })
            },
        ))
    }
}

clack_plugin::clack_export_entry!(TestEntry);
