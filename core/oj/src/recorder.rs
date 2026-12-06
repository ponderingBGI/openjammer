//! `audio.recorder`: a stream recorded into stored bytes, a WAV file named
//! by its hash, which `audio.sample` plays.
//!
//! A take is recorded on the audio clock into memory that is made once, when
//! it starts, for the longest it may be (`seconds`), so a block never makes
//! memory. When it ends, the WAV file is made from it off the audio clock:
//! on a thread of its own while the patch is served, so the engine is never
//! held by a long take, and at once in a render, which must give the same
//! bytes every time. The node hands the finished bytes on at its next run;
//! that is only a pointer, as any blob is.

use oj_core::{Blob, Io, Slot, Step};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};

/// The longest a take may be, in seconds: ten minutes, as a capture.
pub const MOST_SECONDS: f32 = 600.0;

/// A take that was made: its bytes, their hash and how long it is.
#[derive(Clone, Debug)]
pub struct Take {
    /// The node that recorded it.
    pub node: String,
    /// The bytes of a WAV file of 32-bit floats.
    pub bytes: Blob,
    /// Their SHA-256, which names them in a `blob:` constant.
    pub hash: [u8; 32],
    /// How long it plays, in seconds.
    pub seconds: f32,
    /// Where it was kept beside the patch, or why it could not be.
    pub kept: Option<Result<(), String>>,
}

/// One `audio.recorder` node.
struct Recorder {
    /// The take being recorded: for each frame one sample per channel.
    buffer: Vec<f32>,
    channels: usize,
    recording: bool,
    gate: bool,
    /// How long the last take was, in seconds.
    last: f32,
    /// Frames the node has run for since it was made.
    ran: usize,
    /// Takes made off the audio clock come back here.
    made: (Sender<Take>, Receiver<Take>),
}

impl Recorder {
    fn new() -> Recorder {
        Recorder {
            buffer: Vec::new(),
            channels: 1,
            recording: false,
            gate: false,
            last: 0.0,
            ran: 0,
            made: mpsc::channel(),
        }
    }
}

/// The recorders of a patch.
#[derive(Default)]
pub struct Recorders {
    nodes: HashMap<String, Recorder>,
    /// Whether the patch is heard as it is made: then takes are made on a
    /// thread of their own.
    pub live: bool,
    /// Where takes are kept as they are made, by their hash: the folder of
    /// stored bytes beside a served patch. A render keeps none.
    pub keep_in: Option<PathBuf>,
    /// The takes handed on since this was last emptied, in order.
    pub made: Vec<Take>,
    /// Frames at the start that a take leaves out: in a render, the
    /// patch's latency, which the render leaves out of its sound too, so
    /// that a take lines up with the patch's own time. A recorder ends a
    /// path, so it hears its stream that late, and before that only the
    /// silence of the delay that lines it up.
    pub pre_roll: usize,
}

impl Recorders {
    /// The recorder nodes of the program that runs now. One that stays
    /// keeps what it is recording.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = &'a str>) {
        let nodes: Vec<&str> = nodes.collect();
        self.nodes.retain(|node, _| nodes.contains(&node.as_str()));
        for node in nodes {
            self.nodes
                .entry(node.to_string())
                .or_insert_with(Recorder::new);
        }
    }

    /// Run one recorder for a block. Its inputs are `audio`, `start`, `stop`,
    /// `gate` and `seconds`, and its outputs `take`, `recording` and
    /// `length`.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut Io<'_>) {
        let Some(recorder) = self.nodes.get_mut(node) else {
            return;
        };
        let [audio, start, stop, gate, seconds] = [0, 1, 2, 3, 4].map(|i| step.ins.get(i));
        let (Some(audio), Some(start), Some(stop), Some(gate), Some(seconds)) =
            (audio, start, stop, gate, seconds)
        else {
            return;
        };
        let [take, recording, length] = [0, 1, 2].map(|i| step.outs.get(i).copied());
        // Takes made since the last run are handed on first.
        for made in recorder.made.1.try_iter() {
            if let Some(slot) = take {
                io.set_blob(slot, made.bytes.clone());
            }
            self.made.push(made);
        }
        let rate = io.sample_rate;
        let most = (io.value(seconds).min(MOST_SECONDS) * rate)
            .round()
            .max(1.0) as usize;
        let gated = io.value(gate) >= 0.5;
        let channels = audio.channels.clamp(1, 2) as usize;
        let mut finished = Vec::new();
        // A gate opens or closes on the block's first frame.
        if gated != recorder.gate {
            recorder.gate = gated;
            match gated {
                true => begin(recorder, channels, most),
                false => finished.extend(end(recorder)),
            }
        }
        let (starts, stops) = (io.events(start), io.events(stop));
        let (mut s, mut e) = (0, 0);
        for frame in 0..io.frames {
            // A stop and a start on one frame end one take and begin the next.
            while e < stops.len() && stops[e].frame as usize <= frame {
                finished.extend(end(recorder));
                e += 1;
            }
            while s < starts.len() && starts[s].frame as usize <= frame {
                if !recorder.recording {
                    begin(recorder, channels, most);
                }
                s += 1;
            }
            if recorder.recording && recorder.ran + frame >= self.pre_roll {
                for channel in 0..recorder.channels {
                    let sample = io.channel(audio, channel).get(frame).copied();
                    recorder.buffer.push(sample.unwrap_or(0.0));
                }
                if recorder.buffer.len() / recorder.channels >= most {
                    finished.extend(end(recorder));
                }
            }
        }
        recorder.ran += io.frames;
        for samples in finished {
            let frames = samples.len() / recorder.channels;
            recorder.last = frames as f32 / rate;
            let channels = recorder.channels as u16;
            let (rate, node, keep_in) = (rate as u32, node.to_string(), self.keep_in.clone());
            let make = move || make_take(node, &samples, channels, rate, keep_in);
            if self.live {
                let back = recorder.made.0.clone();
                // A take that cannot be handed back is let go: its node is gone.
                let _ = std::thread::Builder::new()
                    .name("oj take".into())
                    .spawn(move || drop(back.send(make())));
            } else {
                let made = make();
                if let Some(slot) = take {
                    io.set_blob(slot, made.bytes.clone());
                }
                self.made.push(made);
            }
        }
        let now = match recorder.recording {
            true => (recorder.buffer.len() / recorder.channels) as f32 / rate,
            false => recorder.last,
        };
        for (slot, value) in [(recording, recorder.recording as u8 as f32), (length, now)] {
            if let Some(slot @ Slot::Value(_)) = slot {
                io.set_value(slot, value);
            }
        }
    }
}

impl Recorders {
    /// End every take that is still recording and make it now, as at the
    /// end of a render, at `rate`.
    pub fn finish(&mut self, rate: u32) {
        let mut nodes: Vec<&String> = self.nodes.keys().collect();
        nodes.sort();
        let mut made = Vec::new();
        for node in nodes {
            let recorder = &self.nodes[node];
            if recorder.recording && !recorder.buffer.is_empty() {
                let channels = recorder.channels as u16;
                made.push(make_take(
                    node.clone(),
                    &recorder.buffer,
                    channels,
                    rate,
                    self.keep_in.clone(),
                ));
            }
        }
        for recorder in self.nodes.values_mut() {
            recorder.recording = false;
            recorder.buffer = Vec::new();
        }
        self.made.extend(made);
    }
}

/// Start a take: the memory for the longest it may be is made now, once.
fn begin(recorder: &mut Recorder, channels: usize, most: usize) {
    recorder.recording = true;
    recorder.channels = channels;
    recorder.buffer = Vec::with_capacity(most * channels);
}

/// End a take, and give what it recorded when it recorded anything.
fn end(recorder: &mut Recorder) -> Option<Vec<f32>> {
    if !std::mem::take(&mut recorder.recording) {
        return None;
    }
    let samples = std::mem::take(&mut recorder.buffer);
    (!samples.is_empty()).then_some(samples)
}

/// The WAV file of a take, its hash, and where it was kept.
fn make_take(
    node: String,
    samples: &[f32],
    channels: u16,
    rate: u32,
    keep_in: Option<PathBuf>,
) -> Take {
    let bytes = crate::wav::bytes(samples, channels, rate).unwrap_or_default();
    let hash = oj_core::hash::of(&bytes);
    let kept = keep_in.map(|dir| crate::blobs::put_in(&dir, &bytes).map(|_| ()));
    Take {
        node,
        seconds: (samples.len() / channels as usize) as f32 / rate as f32,
        bytes: Blob::from(bytes),
        hash,
        kept,
    }
}
