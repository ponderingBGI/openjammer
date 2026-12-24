//! `audio.recorder`: a stream recorded into stored bytes, a WAV file named
//! by its hash, which `audio.sample` plays.
//!
//! A take is recorded on the audio clock into memory made before it starts,
//! so a block never makes or lets go of the memory of a take. While the
//! patch is served, each recorder has two threads of its own: one makes the
//! memory for its next take, the other the WAV file of each take that ended,
//! one after another in the order they ended, so the engine is never held
//! by a long take and takes are handed on in the order they were recorded.
//! In a render a take's memory is made when it starts and its file at once
//! when it ends, which gives the same bytes every time. The node hands the
//! finished bytes on at its next run; that is only a pointer, as any blob is.

use oj_core::{Blob, Io, Program, Slot, Step};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::time::Instant;

/// The longest a take may be, in seconds: ten minutes, as a capture.
pub const MOST_SECONDS: f32 = 600.0;

/// The most samples a take holds: as many as a blob holds as a WAV file of
/// 32-bit floats, after its 44 bytes of header.
pub const MOST_SAMPLES: usize = (oj_core::abi::MAX_BLOB - 44) / 4;

/// The most frames a take of `channels` may hold at `rate` when `seconds`
/// asks for it, or sets no end with 0: `MOST_SECONDS` at most, and no more
/// than a blob holds.
pub fn longest(seconds: f32, rate: f32, channels: usize) -> usize {
    let seconds = if seconds > 0.0 { seconds } else { MOST_SECONDS };
    let asked = (seconds.min(MOST_SECONDS) * rate).round().max(1.0) as usize;
    asked.min(MOST_SAMPLES / channels.max(1))
}

/// The memory a take is recorded into while served, in samples: room for
/// the longest stereo take at `rate`.
fn room(rate: f32) -> usize {
    ((MOST_SECONDS * rate).round() as usize * 2).min(MOST_SAMPLES)
}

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
    /// Which of its recorder's takes it is, counted from 1 as
    /// [`Recorders::live`] counts them.
    pub count: u64,
    /// The timeline pass it records, when a track's `start` began it: the
    /// number that trigger carries beside its own.
    pub pass: Option<u32>,
    /// What it is called, when that is not after its node.
    pub name: Option<String>,
}

impl Take {
    /// The constant that names the take, `blob:<hash>:<name>.wav`, where
    /// the name is the recorder's own, without the nodes it lies inside.
    pub fn constant(&self) -> oj_core::Const {
        let node = self.node.rsplit('/').next().unwrap_or_default();
        let own = self.name.as_deref().unwrap_or(node);
        oj_core::Const::Blob {
            hash: self.hash,
            name: format!("{own}.wav"),
        }
    }

    /// The name of its file among the takes of a render, the `n`th: the
    /// recorder's id with a dot for each slash, so that a recorder inside
    /// another node's patch still names one file in the folder.
    pub fn file_name(&self, n: usize) -> String {
        format!("{}-{n}.wav", self.node.replace('/', "."))
    }
}

/// One `audio.recorder` node.
struct Recorder {
    /// The take being recorded: for each frame one sample per channel.
    buffer: Vec<f32>,
    channels: usize,
    recording: bool,
    /// The gate as the node last read it.
    gate: bool,
    /// What is still to come, in order: the frame each falls on, counted as
    /// `ran` is.
    edges: VecDeque<(usize, Edge)>,
    /// Whether it hears a sound card's input and nothing else.
    hears_input: bool,
    /// How many frames late the take that began last begins, and ends: see
    /// [`Recorders::trip`].
    late: usize,
    /// How long the last take was, in seconds.
    last: f32,
    /// Frames the node has run for since it was made.
    ran: usize,
    /// While the patch is served: the threads that make its memory and
    /// its files. They stay the same when the rate changes, so that its
    /// takes are made, handed on and given out of `take` in the order they
    /// were recorded, whatever rate each was recorded at.
    worker: Option<Worker>,
    /// Its threads could not be started: it records nothing, and says so.
    broken: bool,
    /// How many takes it began: which take is being recorded now.
    begun: u64,
    /// The timeline pass the take being recorded is for, if any.
    pass: Option<u32>,
    /// Passes whose `start` reached it and that get no take: it was
    /// recording another, or the take held nothing. Room is made for them
    /// before a block, and the host reads them between blocks.
    unmade: Vec<u32>,
}

/// What begins or ends a take, in the order they count on one frame: a stop
/// and a start on one frame end one take and begin the next.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
enum Edge {
    /// The gate opens, or closes.
    Gate(bool),
    Stop,
    /// With the timeline pass it begins, or 0.
    Start(u32),
}

/// The most edges that wait in a recorder: a loop recorded round and round
/// has two for each round the sound takes to come back.
const EDGES: usize = 4 * oj_core::EVENTS_PER_BLOCK;

/// The most passes a recorder says it makes no take of in one block: one
/// for each start and stop event, and two more.
const UNMADE: usize = 2 * oj_core::EVENTS_PER_BLOCK + 2;

impl Recorder {
    fn new(worker: Option<Worker>) -> Recorder {
        Recorder {
            buffer: Vec::new(),
            channels: 1,
            recording: false,
            gate: false,
            edges: VecDeque::with_capacity(EDGES),
            hears_input: false,
            late: 0,
            last: 0.0,
            ran: 0,
            worker,
            broken: false,
            begun: 0,
            pass: None,
            unmade: Vec::with_capacity(UNMADE),
        }
    }

    /// Have `edge` count on the frame `at`, after what counts there before it.
    fn expect(&mut self, at: usize, edge: Edge) {
        // More than ever wait: what is too much is lost, not made memory for.
        if self.edges.len() == EDGES {
            if let Edge::Start(pass @ 1..) = edge {
                self.lacks(pass);
            }
            return;
        }
        let order = |edge: &Edge| match edge {
            Edge::Gate(_) => 0,
            Edge::Stop => 1,
            Edge::Start(_) => 2,
        };
        let key = (at, order(&edge));
        let after = (self.edges).partition_point(|(at, edge)| (*at, order(edge)) <= key);
        self.edges.insert(after, (at, edge));
    }

    /// How late a take that is told to begin on the frame `at` does: `trip`,
    /// but not before what is still to come, as the take before it may end
    /// later than that.
    fn begins(&mut self, at: usize, trip: usize) {
        let trip = if self.hears_input { trip } else { 0 };
        self.late = match self.edges.back() {
            Some((last, _)) if self.late > 0 => trip.max(last.saturating_sub(at)),
            _ => trip,
        };
    }

    /// It makes no take of this pass.
    fn lacks(&mut self, pass: u32) {
        if self.unmade.len() < UNMADE {
            self.unmade.push(pass);
        }
    }

    /// Have its thread make the file of a take that ended.
    fn make(&mut self, (samples, channels, count, pass): Recorded, rate: u32) {
        let sent = self.worker.as_mut().is_some_and(|worker| {
            let sent = worker.ended.send((samples, channels, rate, count, pass));
            worker.pending += usize::from(sent.is_ok());
            sent.is_ok()
        });
        // One that cannot be sent is let go: its thread is gone.
        if let (false, Some(pass)) = (sent, pass) {
            self.lacks(pass);
        }
    }

    /// The take being recorded.
    fn live(&self) -> Option<Live<'_>> {
        self.recording.then_some(Live {
            count: self.begun,
            pass: self.pass,
            held: &self.buffer,
            channels: self.channels,
        })
    }
}

/// What a take that ended recorded: its samples, channels, count and pass.
type Recorded = (Vec<f32>, usize, u64, Option<u32>);

/// A take that ended, to be made into a file: its samples, channels, rate,
/// count and pass.
type Ended = (Vec<f32>, usize, u32, u64, Option<u32>);

/// The threads of one served recorder.
struct Worker {
    /// Takes that ended, with their channels and rate, to be made into
    /// files in the order they ended.
    ended: Sender<Ended>,
    /// The takes made, in that order, for whoever serves the patch.
    made: Receiver<Take>,
    /// Their bytes, for the node's `take` output on the audio clock.
    bytes: Receiver<Blob>,
    /// Takes sent to be made and not back yet.
    pending: usize,
    /// Asks for memory for one more take, which comes on `memory`.
    want: SyncSender<()>,
    memory: Receiver<Vec<f32>>,
}

impl Worker {
    /// Start the threads of the recorder `node`, or say why they could not
    /// be started.
    fn start(node: &str, live: &Served) -> Result<Worker, String> {
        let (ended, takes) = mpsc::channel::<Ended>();
        let (back, made) = mpsc::channel();
        let (give_bytes, bytes) = mpsc::channel();
        let (node, keep_in) = (node.to_string(), live.keep_in.clone());
        std::thread::Builder::new()
            .name("oj take".into())
            .spawn(move || {
                for (samples, channels, rate, count, pass) in takes {
                    let mut take = make_take(
                        node.clone(),
                        &samples,
                        channels as u16,
                        rate,
                        keep_in.clone(),
                    );
                    take.count = count;
                    take.pass = pass;
                    // The memory is let go here, off the audio clock.
                    drop(samples);
                    // A take that cannot be handed back is let go: nobody
                    // serves the patch any more. It was kept all the same.
                    let _ = give_bytes.send(take.bytes.clone());
                    let _ = back.send(take);
                }
            })
            .map_err(|e| format!("cannot start a thread to make its takes: {e}"))?;
        // When this fails, `ended` goes with it, and so does the thread
        // started above.
        let (want, memory) = memory_thread(live.rate)?;
        Ok(Worker {
            ended,
            made,
            bytes,
            pending: 0,
            want,
            memory,
        })
    }
}

/// Start the thread that makes memory for takes at `rate`: for one take at
/// once, and one more each time a take is given what was made. It ends when
/// what it gives to is let go.
fn memory_thread(rate: u32) -> Result<(SyncSender<()>, Receiver<Vec<f32>>), String> {
    let (want, wanted) = mpsc::sync_channel::<()>(1);
    let (give, memory) = mpsc::sync_channel(1);
    let size = room(rate as f32);
    std::thread::Builder::new()
        .name("oj take memory".into())
        .spawn(
            move || while give.send(Vec::with_capacity(size)).is_ok() && wanted.recv().is_ok() {},
        )
        .map_err(|e| format!("cannot start a thread to make its memory: {e}"))?;
    Ok((want, memory))
}

/// The take a recorder is recording, read between blocks.
pub struct Live<'a> {
    /// Which of its takes it is, counted from 1.
    pub count: u64,
    /// The timeline pass it records, if a track's `start` began it.
    pub pass: Option<u32>,
    /// What it holds so far: for each frame one sample per channel.
    pub held: &'a [f32],
    /// Its channels.
    pub channels: usize,
}

/// How a served patch's takes are made.
struct Served {
    rate: u32,
    keep_in: Option<PathBuf>,
}

/// The recorders of a patch.
#[derive(Default)]
pub struct Recorders {
    nodes: HashMap<String, Recorder>,
    /// Set while the patch is heard as it is made.
    live: Option<Served>,
    /// The takes handed on since this was last emptied, in order. While
    /// served, [`Recorders::collect`] fills it, off the audio clock.
    pub made: Vec<Take>,
    /// The threads of recorders an edit took away, while takes they ended
    /// are still being made.
    gone: Vec<Worker>,
    /// What went wrong, to say: a recorder that cannot record.
    pub problems: Vec<String>,
    /// Timeline passes a recorder was started for and makes no take of,
    /// by recorder, since this was last emptied: their take will not come.
    /// Filled off the audio clock, as `made` is.
    pub unmade: Vec<(String, u32)>,
    /// The takes that ended in the block being run, in memory made
    /// before, with their channels and counts.
    ended: Vec<Recorded>,
    /// Frames at the start that a take leaves out: in a render, the
    /// patch's latency, which the render leaves out of its sound too, so
    /// that a take lines up with the patch's own time. A recorder ends a
    /// path, so it hears its stream that late, and before that only the
    /// silence of the delay that lines it up. Its gate is not delayed by
    /// the engine, as no value is, so the recorder moves its edges that
    /// late itself.
    pub pre_roll: usize,
    /// Frames from when a sound is heard to when what is played to it is in
    /// the patch, through the sound card and back: a recorder that hears
    /// only the card's input begins and ends its takes that late, so that
    /// a take lies where it was played.
    pub trip: usize,
}

impl Recorders {
    /// Make takes as a served patch does, at `rate`: off the engine's
    /// thread, in memory made before they start, and kept in `keep_in`,
    /// the folder of stored bytes beside the patch, as they are made.
    pub fn serve(&mut self, rate: u32, keep_in: Option<PathBuf>) {
        let live = Served { rate, keep_in };
        for (node, recorder) in &mut self.nodes {
            set_up(node, recorder, &live, &mut self.problems);
        }
        self.live = Some(live);
    }

    /// The take the recorder `node` is recording now, read between blocks:
    /// which take it is (counted from 1), what it holds so far (for each
    /// frame one sample per channel) and its channels.
    pub fn live(&self, node: &str) -> Option<Live<'_>> {
        self.nodes.get(node)?.live()
    }

    /// The take each recorder that records is recording now, by recorder.
    pub fn all_live(&self) -> impl Iterator<Item = (&str, Live<'_>)> {
        (self.nodes.iter()).filter_map(|(node, r)| Some((node.as_str(), r.live()?)))
    }

    /// Whether a take is still to begin or to end.
    pub fn waits(&self) -> bool {
        self.nodes.values().any(|r| !r.edges.is_empty())
    }

    /// How many takes are being recorded now, or are about to begin.
    pub fn recording(&self) -> usize {
        let records = |r: &&Recorder| r.recording || !r.edges.is_empty();
        self.nodes.values().filter(records).count()
    }

    /// Make takes at another rate from now on, as a served patch does when
    /// it moves to another sound device. Call it only while no take is
    /// being recorded: a take is at one rate. Takes still being made are
    /// made at the rate they were recorded at, by the same thread, so they
    /// come out in the order they were recorded; only the memory for the
    /// next take is made again for the new rate.
    pub fn set_rate(&mut self, rate: u32) {
        let Some(live) = &mut self.live else {
            return;
        };
        if live.rate == rate {
            return;
        }
        live.rate = rate;
        for (node, recorder) in &mut self.nodes {
            recorder.buffer = Vec::new();
            let Some(worker) = &mut recorder.worker else {
                set_up(node, recorder, live, &mut self.problems);
                continue;
            };
            match memory_thread(rate) {
                Ok((want, memory)) => (worker.want, worker.memory) = (want, memory),
                Err(e) => {
                    // It records nothing more, but what it made still comes out.
                    recorder.broken = true;
                    self.problems
                        .push(format!("the recorder {node} cannot record: {e}"));
                }
            }
        }
    }

    /// The recorder nodes of the program that runs now, each with whether it
    /// hears nothing but a sound card's input ([`hears_input`]). One that
    /// stays keeps what it is recording.
    pub fn prepare<'a>(&mut self, nodes: impl Iterator<Item = (&'a str, bool)>) {
        let nodes: BTreeMap<&str, bool> = nodes.collect();
        // A take ends at most once for each event of a block, and once more.
        self.ended.reserve(2 * oj_core::EVENTS_PER_BLOCK + 2);
        // A recorder that goes keeps its threads until the takes it ended
        // are made and handed on.
        let going: Vec<String> = (self.nodes.keys())
            .filter(|node| !nodes.contains_key(node.as_str()))
            .cloned()
            .collect();
        for node in going {
            let Some(mut recorder) = self.nodes.remove(&node) else {
                continue;
            };
            // A take that is only waiting for its last frames is one.
            let ends = |edge: &Edge| matches!(edge, Edge::Stop | Edge::Gate(false));
            if let (Some(live), true) = (
                &self.live,
                recorder.edges.iter().any(|(_, edge)| ends(edge)),
            ) {
                if let Some(take) = end(&mut recorder) {
                    recorder.make(take, live.rate);
                }
            }
            // What it was recording for a pass goes with it.
            let pass = recorder.pass.filter(|_| recorder.recording);
            let waiting = recorder.edges.iter().filter_map(|(_, edge)| match edge {
                Edge::Start(pass @ 1..) => Some(*pass),
                _ => None,
            });
            let lacks = recorder.unmade.iter().copied().chain(pass).chain(waiting);
            self.unmade.extend(lacks.map(|p| (node.clone(), p)));
            self.gone.extend(recorder.worker.filter(|w| w.pending > 0));
        }
        for (node, hears_input) in nodes {
            if !self.nodes.contains_key(node) {
                let mut recorder = Recorder::new(None);
                if let Some(live) = &self.live {
                    set_up(node, &mut recorder, live, &mut self.problems);
                }
                self.nodes.insert(node.to_string(), recorder);
            }
            if let Some(recorder) = self.nodes.get_mut(node) {
                recorder.hears_input = hears_input;
            }
        }
    }

    /// Hand on in `made` the takes that were made off the audio clock since
    /// this was last asked, each recorder's in the order they ended. Called
    /// off the audio clock, so that a block never grows `made`.
    pub fn collect(&mut self) {
        let mut nodes: Vec<(&String, &mut Recorder)> = self.nodes.iter_mut().collect();
        nodes.sort_by(|a, b| a.0.cmp(b.0));
        for (node, recorder) in &mut nodes {
            let unmade = recorder.unmade.drain(..);
            self.unmade.extend(unmade.map(|p| ((*node).clone(), p)));
        }
        let workers = nodes.into_iter().filter_map(|(_, r)| r.worker.as_mut());
        for worker in self.gone.iter_mut().chain(workers) {
            for take in worker.made.try_iter() {
                worker.pending -= 1;
                self.made.push(take);
            }
        }
        self.gone.retain(|worker| worker.pending > 0);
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
        // The bytes of takes made since the last run are handed on first,
        // oldest first, so `take` gives the newest; also by a recorder that
        // can record no more.
        if let Some(worker) = &recorder.worker {
            for bytes in worker.bytes.try_iter() {
                if let Some(slot) = take {
                    io.set_blob(slot, bytes);
                }
            }
        }
        if recorder.broken {
            // A pass that starts it gets no take.
            for event in io.events(start).iter().filter(|e| e.data[1] != 0) {
                recorder.lacks(event.data[1]);
            }
            for slot in [recording, length].into_iter().flatten() {
                io.set_value(slot, 0.0);
            }
            return;
        }
        let rate = io.sample_rate;
        let channels = audio.channels.clamp(1, 2) as usize;
        let asked = io.value(seconds);
        // A take that began before its memory was made starts once it is.
        if recorder.recording {
            memory(recorder, asked, rate);
        }
        // A gate opens or closes on the block's first frame, or as late as
        // the recorder hears its stream.
        let gated = io.value(gate) >= 0.5;
        let ran = recorder.ran;
        if gated != recorder.gate {
            recorder.gate = gated;
            let at = ran + self.pre_roll;
            if gated {
                recorder.begins(at, self.trip);
            }
            recorder.expect(at + recorder.late, Edge::Gate(gated));
        }
        // In the order they came, a stop before a start on one frame. A start
        // carries the pass it records, if a track gave it.
        let (starts, stops) = (io.events(start), io.events(stop));
        let (mut s, mut e) = (0, 0);
        while s < starts.len() || e < stops.len() {
            let begins = starts.get(s).map(|event| (event.frame, event.data[1]));
            let ends = stops.get(e).map(|event| event.frame);
            match (begins, ends) {
                (Some((frame, pass)), ends) if ends.is_none_or(|ends| frame < ends) => {
                    let at = ran + frame as usize;
                    recorder.begins(at, self.trip);
                    recorder.expect(at + recorder.late, Edge::Start(pass));
                    s += 1;
                }
                (_, Some(frame)) => {
                    recorder.expect(ran + frame as usize + recorder.late, Edge::Stop);
                    e += 1;
                }
                _ => break,
            }
        }
        let finished = &mut self.ended;
        for frame in 0..io.frames {
            let now = recorder.ran + frame;
            while let Some((_, edge)) = recorder.edges.pop_front_if(|(at, _)| *at <= now) {
                match edge {
                    Edge::Gate(false) | Edge::Stop => finished.extend(end(recorder)),
                    // While a take records, what would begin one changes
                    // nothing.
                    Edge::Gate(true) if !recorder.recording => {
                        begin(recorder, channels, asked, rate, 0)
                    }
                    Edge::Start(pass) if !recorder.recording => {
                        begin(recorder, channels, asked, rate, pass)
                    }
                    Edge::Start(pass @ 1..) => recorder.lacks(pass),
                    Edge::Gate(true) | Edge::Start(0) => {}
                }
            }
            let ready = recorder.worker.is_none() || recorder.buffer.capacity() > 0;
            if recorder.recording && ready && now >= self.pre_roll {
                for channel in 0..recorder.channels {
                    let sample = io.channel(audio, channel).get(frame).copied();
                    recorder.buffer.push(sample.unwrap_or(0.0));
                }
                let most = longest(asked, rate, recorder.channels);
                if recorder.buffer.len() / recorder.channels >= most {
                    let pass = recorder.pass;
                    finished.extend(end(recorder));
                    // With no end set it goes on in the next take, on the next
                    // frame. A pass of the timeline is one take.
                    if asked <= 0.0 && pass.is_none() {
                        begin(recorder, channels, asked, rate, 0);
                    }
                }
            }
        }
        recorder.ran += io.frames;
        for (samples, channels, count, pass) in finished.drain(..) {
            let frames = samples.len() / channels;
            recorder.last = frames as f32 / rate;
            match &mut recorder.worker {
                Some(_) => recorder.make((samples, channels, count, pass), rate as u32),
                None => {
                    let mut made =
                        make_take(node.into(), &samples, channels as u16, rate as u32, None);
                    made.count = count;
                    made.pass = pass;
                    if let Some(slot) = take {
                        io.set_blob(slot, made.bytes.clone());
                    }
                    self.made.push(made);
                }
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
                let mut take = make_take(node.clone(), &recorder.buffer, channels, rate, None);
                take.count = recorder.begun;
                take.pass = recorder.pass;
                made.push(take);
            }
        }
        for recorder in self.nodes.values_mut() {
            recorder.recording = false;
            recorder.buffer = Vec::new();
        }
        self.made.extend(made);
    }

    /// Wait until `deadline` for the takes that ended and are still being
    /// made off the audio clock, as when the service stops, and hand them on
    /// in `made`. Gives how many were still not made then.
    pub fn settle(&mut self, deadline: Instant) -> usize {
        let mut left = 0;
        let mut nodes: Vec<(&String, &mut Recorder)> = self.nodes.iter_mut().collect();
        nodes.sort_by(|a, b| a.0.cmp(b.0));
        for (node, recorder) in &mut nodes {
            let unmade = recorder.unmade.drain(..);
            self.unmade.extend(unmade.map(|p| ((*node).clone(), p)));
        }
        let workers = nodes.into_iter().filter_map(|(_, r)| r.worker.as_mut());
        for worker in self.gone.iter_mut().chain(workers) {
            while worker.pending > 0 {
                let wait = deadline.saturating_duration_since(Instant::now());
                let Ok(take) = worker.made.recv_timeout(wait) else {
                    break;
                };
                worker.pending -= 1;
                self.made.push(take);
            }
            left += worker.pending;
        }
        left
    }
}

/// Whether the recorder that `step` runs hears a sound card's input, through
/// any effects, and nothing that the patch plays itself.
pub fn hears_input(program: &Program, step: &Step) -> bool {
    let steps: HashMap<u32, &Step> = program.all_steps().map(|step| (step.node, step)).collect();
    let mut seen = BTreeSet::new();
    let mut next = vec![step];
    let mut inputs = 0;
    while let Some(step) = next.pop() {
        if !seen.insert(step.node) {
            continue;
        }
        let kind = program.kinds[step.kind as usize].as_str();
        if kind == "audio.in" {
            inputs += 1;
            continue;
        }
        let from = step.ins.iter().zip(&step.from);
        let streams = from.filter(|(input, _)| matches!(input.slot, Slot::Stream(_)));
        let before = next.len();
        let heard = streams.filter_map(|(_, from)| steps.get(from.as_ref()?).copied());
        next.extend(heard);
        // What hears nothing plays by itself, and a track plays its clips and
        // a looper its layers beside what it hears.
        let plays = [crate::timeline::TRACK_KIND, "audio.looper"].contains(&kind);
        if next.len() == before || plays {
            return false;
        }
    }
    inputs > 0
}

/// Start a take. While served it is recorded into memory made before, and
/// in a render into memory made now, for the longest it may be.
/// `pass` is the timeline pass it records, or 0.
fn begin(recorder: &mut Recorder, channels: usize, seconds: f32, rate: f32, pass: u32) {
    recorder.recording = true;
    recorder.begun += 1;
    recorder.pass = (pass != 0).then_some(pass);
    recorder.channels = channels;
    memory(recorder, seconds, rate);
}

/// Give the take being recorded its memory when it has none yet. While
/// served it takes what was made before and asks for more for the next
/// take; when none is made yet it has none until the next block.
fn memory(recorder: &mut Recorder, seconds: f32, rate: f32) {
    let need = longest(seconds, rate, recorder.channels) * recorder.channels;
    match &recorder.worker {
        // What is made while served has room for the longest take.
        Some(_) if recorder.buffer.capacity() > 0 => {}
        Some(worker) => {
            if let Ok(memory) = worker.memory.try_recv() {
                recorder.buffer = memory;
                let _ = worker.want.try_send(());
            }
        }
        // In a render: room for what `seconds` asks for, keeping what the
        // take holds when it asks for more on the way.
        None => {
            let more = need.saturating_sub(recorder.buffer.len());
            recorder.buffer.reserve_exact(more);
        }
    }
}

/// Start the threads of a served recorder, or say why it cannot record.
fn set_up(node: &str, recorder: &mut Recorder, live: &Served, problems: &mut Vec<String>) {
    match Worker::start(node, live) {
        Ok(worker) => (recorder.worker, recorder.broken) = (Some(worker), false),
        Err(e) => {
            (recorder.worker, recorder.broken) = (None, true);
            problems.push(format!("the recorder {node} cannot record: {e}"));
        }
    }
}

/// End a take, and give what it recorded, with its channels, count and
/// pass, when it recorded anything. Memory that holds nothing is kept for
/// the next take, and a pass it was for is said to get none.
fn end(recorder: &mut Recorder) -> Option<Recorded> {
    if !std::mem::take(&mut recorder.recording) {
        return None;
    }
    if recorder.buffer.is_empty() {
        if let Some(pass) = recorder.pass {
            recorder.lacks(pass);
        }
        return None;
    }
    let samples = std::mem::take(&mut recorder.buffer);
    Some((samples, recorder.channels, recorder.begun, recorder.pass))
}

/// The WAV file of a take, its hash, and where it was kept.
pub(crate) fn make_take(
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
        count: 0,
        pass: None,
        name: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use oj_core::{compile, parse_kind, Engine, Event, Kinds, Patch, Program, Runner};
    use std::time::Duration;

    const RATE: f32 = 8_000.0;
    const BLOCK: usize = 64;

    /// A node that gives what a test asks for: frame `n` of its sound is
    /// `n + 1` on the left and `-(n + 1)` on the right.
    const SOURCE: &str = "kind test.src\nout mono stream\nout stereo stream formats=2\n\
                          out start event trigger\nout stop event trigger\nout gate value\n";

    fn sample(frame: usize, channel: usize) -> f32 {
        let n = frame as f32 + 1.0;
        if channel == 0 {
            n
        } else {
            -n
        }
    }

    /// Recorders run by an engine, with a source that starts, stops and
    /// gates them on the frames a test says.
    struct Bench {
        engine: Option<Engine>,
        recorders: Recorders,
        kinds: Vec<String>,
        nodes: Vec<String>,
        at: usize,
        starts: Vec<usize>,
        /// The pass each start carries beside its number, by frame, as a
        /// track's `start` does.
        passes: Vec<(usize, u32)>,
        stops: Vec<usize>,
        /// Frames the gate is open from and until.
        gate: Vec<(usize, usize)>,
    }

    fn program(patch: &str) -> Program {
        let mut kinds = Kinds::new();
        for text in [
            SOURCE,
            "kind test.fx\nin in stream\nin side stream\nout out stream\n",
            include_str!("../host/audio.in/kind.oj"),
            include_str!("../host/audio.recorder/kind.oj"),
        ] {
            let spec = parse_kind(text).unwrap();
            kinds.insert(spec.id.clone(), spec);
        }
        compile(&Patch::parse(patch).unwrap(), &kinds).unwrap()
    }

    impl Bench {
        fn new(patch: &str, live: bool) -> Bench {
            let mut bench = Bench {
                engine: None,
                recorders: Recorders::default(),
                kinds: Vec::new(),
                nodes: Vec::new(),
                at: 0,
                starts: Vec::new(),
                passes: Vec::new(),
                stops: Vec::new(),
                gate: Vec::new(),
            };
            if live {
                bench.recorders.serve(RATE as u32, None);
            }
            bench.rewire(patch);
            bench
        }

        /// Run `patch` from now on, as an edit does.
        fn rewire(&mut self, patch: &str) {
            let wires = match patch.contains("node rec ") {
                true => "wire src.start -> rec.start\nwire src.stop -> rec.stop\nwire src.gate -> rec.gate\n",
                false => "",
            };
            let program = program(&format!("node src test.src\n{patch}{wires}"));
            self.kinds = program.kinds.clone();
            self.nodes = program.nodes.clone();
            let recorders = program.steps.iter().filter_map(|step| {
                let id = &program.kinds[step.kind as usize];
                let node = program.nodes[step.node as usize].as_str();
                (id == "audio.recorder").then(|| (node, hears_input(&program, step)))
            });
            self.recorders.prepare(recorders);
            self.engine = Some(Engine::new(program, RATE, BLOCK));
        }

        /// Run blocks until frame `to`.
        fn run_to(&mut self, to: usize) {
            while self.at < to {
                let frames = (to - self.at).min(BLOCK);
                let mut engine = self.engine.take().unwrap();
                engine.block(self, frames);
                self.engine = Some(engine);
                self.at += frames;
            }
        }

        /// The take the recorder gives now.
        fn take(&self) -> Blob {
            let engine = self.engine.as_ref().unwrap();
            let program = engine.program();
            let step = program
                .steps
                .iter()
                .find(|step| program.kinds[step.kind as usize] == "audio.recorder")
                .unwrap();
            engine.blob(step.outs[0]).unwrap().clone()
        }

        /// Wait for `count` takes made off the audio clock, running a block
        /// now and then as the engine would.
        fn wait_for(&mut self, count: usize) {
            let started = Instant::now();
            while self.recorders.made.len() < count {
                self.recorders.collect();
                if self.recorders.made.len() >= count {
                    break;
                }
                assert!(started.elapsed() < Duration::from_secs(30), "no take came");
                std::thread::sleep(Duration::from_millis(5));
                self.run_to(self.at + BLOCK);
            }
        }
    }

    impl Runner for Bench {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            let at = self.at;
            let frames = io.frames;
            match self.kinds[step.kind as usize].as_str() {
                "test.src" => {
                    for (out, channels) in [(0, 1), (1, 2)] {
                        for channel in 0..channels {
                            let into = io.channel_out(step, out, channel);
                            for (i, s) in into.iter_mut().enumerate() {
                                *s = sample(at + i, channel);
                            }
                        }
                    }
                    for (out, frames_at) in [(2, &self.starts), (3, &self.stops)] {
                        for &f in frames_at.iter().filter(|f| (at..at + frames).contains(f)) {
                            let pass = (self.passes.iter())
                                .find(|(at, _)| *at == f && out == 2)
                                .map_or(0, |(_, p)| *p);
                            let data = [1.0f32.to_bits(), pass, 0];
                            let frame = (f - at) as u32;
                            io.emit(step.outs[out], Event { frame, data });
                        }
                    }
                    let open = self
                        .gate
                        .iter()
                        .any(|(from, to)| (*from..*to).contains(&at));
                    io.set_value(step.outs[4], open as u8 as f32);
                }
                "audio.in" => {
                    let into = io.channel_out(step, 0, 0);
                    for (i, s) in into.iter_mut().enumerate() {
                        *s = sample(at + i, 0);
                    }
                }
                _ => {
                    let node = self.nodes[step.node as usize].clone();
                    self.recorders.run(&node, step, io);
                }
            }
        }
    }

    fn sound(take: &Take) -> crate::wav::Sound {
        crate::wav::parse(&take.bytes).unwrap()
    }

    #[test]
    fn a_served_take_starts_in_memory_made_before_it() {
        let mut bench = Bench::new(
            "node rec audio.recorder seconds=60\nwire src.stereo -> rec.audio\n",
            true,
        );
        bench.gate = vec![(256, 512)];
        bench.run_to(192);
        // The memory for the first take is made off the engine's thread,
        // with room for the longest take, not for this one.
        std::thread::sleep(Duration::from_millis(200));
        bench.run_to(320);
        let recorder = &bench.recorders.nodes["rec"];
        assert!(recorder.recording);
        assert_eq!(recorder.buffer.capacity(), room(RATE));
        assert_eq!(recorder.buffer.len(), 2 * 64);
        // The next take's memory is already being made.
        bench.run_to(1024);
        bench.wait_for(1);
        let took = sound(&bench.recorders.made[0]);
        let want: Vec<f32> = (256..512)
            .flat_map(|n| [sample(n, 0), sample(n, 1)])
            .collect();
        assert_eq!(took.samples, want);
        let worker = bench.recorders.nodes["rec"].worker.as_ref().unwrap();
        let next = worker.memory.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(next.capacity(), room(RATE));
    }

    #[test]
    fn a_take_still_being_made_when_the_rate_changes_comes_out_of_take() {
        for handed_on_first in [false, true] {
            let mut bench = Bench::new(
                "node rec audio.recorder seconds=60\nwire src.mono -> rec.audio\n",
                true,
            );
            bench.gate = vec![(128, 512)];
            std::thread::sleep(Duration::from_millis(200));
            bench.run_to(640);
            // The take ended and is being made, or was made and handed on
            // to whoever serves the patch without the node running since,
            // when the patch moves to another rate: its bytes still come
            // out of the node.
            if handed_on_first {
                let started = Instant::now();
                while bench.recorders.made.is_empty() {
                    assert!(started.elapsed() < Duration::from_secs(30), "no take came");
                    std::thread::sleep(Duration::from_millis(5));
                    bench.recorders.collect();
                }
            }
            bench.recorders.set_rate(16_000);
            bench.wait_for(1);
            bench.run_to(bench.at + BLOCK);
            assert_eq!(bench.take(), bench.recorders.made[0].bytes);
        }
    }

    #[test]
    fn takes_on_either_side_of_a_rate_change_come_out_in_the_order_they_were_recorded() {
        // A take of a minute, the rate changes, then a take of a block: the
        // short one is made long before the long one is.
        let mut bench = Bench::new(
            "node rec audio.recorder seconds=60\nwire src.mono -> rec.audio\n",
            true,
        );
        let long = 60 * RATE as usize;
        bench.gate = vec![(0, long)];
        std::thread::sleep(Duration::from_millis(200));
        bench.run_to(BLOCK);
        bench.run_to(long + BLOCK);
        bench.recorders.set_rate(16_000);
        std::thread::sleep(Duration::from_millis(200));
        bench.starts = vec![long + 2 * BLOCK];
        bench.stops = vec![long + 3 * BLOCK];
        bench.run_to(long + 4 * BLOCK);
        bench.wait_for(2);
        let seconds: Vec<f32> = bench.recorders.made.iter().map(|t| t.seconds).collect();
        assert_eq!(seconds, [60.0, BLOCK as f32 / RATE]);
        // The recorder gives the newest take, whatever was made last.
        bench.run_to(bench.at + 4 * BLOCK);
        assert_eq!(bench.take(), bench.recorders.made[1].bytes);
    }

    #[test]
    fn served_takes_are_handed_on_in_the_order_they_were_recorded() {
        // A take of a minute, then one of a block that ends at once: the
        // short one is made long before the long one is.
        let mut bench = Bench::new(
            "node rec audio.recorder seconds=60\nwire src.mono -> rec.audio\n",
            true,
        );
        let long = 60 * RATE as usize;
        bench.gate = vec![(0, long)];
        bench.starts = vec![long + BLOCK];
        bench.stops = vec![long + 2 * BLOCK];
        // Memory for the first take is made before it starts, and for the
        // second while the first records.
        std::thread::sleep(Duration::from_millis(200));
        bench.run_to(BLOCK);
        std::thread::sleep(Duration::from_millis(200));
        bench.run_to(long + 3 * BLOCK);
        bench.wait_for(2);
        let seconds: Vec<f32> = bench.recorders.made.iter().map(|t| t.seconds).collect();
        assert_eq!(seconds, [60.0, BLOCK as f32 / RATE]);
        // The recorder gives the newest take, whatever was made last.
        bench.run_to(bench.at + BLOCK);
        assert_eq!(bench.take(), bench.recorders.made[1].bytes);
    }

    #[test]
    fn a_gate_that_opens_while_a_started_take_records_keeps_it() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            false,
        );
        bench.starts = vec![100];
        bench.gate = vec![(192, 384)];
        bench.run_to(1024);
        assert_eq!(bench.recorders.made.len(), 1);
        let want: Vec<f32> = (100..384).map(|n| sample(n, 0)).collect();
        assert_eq!(sound(&bench.recorders.made[0]).samples, want);
    }

    #[test]
    fn a_take_keeps_its_channels_when_the_next_begins_with_others() {
        // A stereo take, and then the recorder hears a mono stream: a stop
        // and a start on one frame end the stereo take and begin a mono one.
        for live in [false, true] {
            let mut bench = Bench::new(
                "node rec audio.recorder\nwire src.stereo -> rec.audio\n",
                live,
            );
            if live {
                std::thread::sleep(Duration::from_millis(200));
            }
            bench.starts = vec![0, 300];
            bench.stops = vec![300, 400];
            bench.run_to(256);
            bench.rewire("node rec audio.recorder\nwire src.mono -> rec.audio\n");
            if live {
                std::thread::sleep(Duration::from_millis(200));
            }
            bench.run_to(512);
            bench.wait_for(2);
            let (first, second) = (
                sound(&bench.recorders.made[0]),
                sound(&bench.recorders.made[1]),
            );
            // Once the stream is mono, its right side is silent.
            let right = |n| if n < 256 { sample(n, 1) } else { 0.0 };
            let stereo: Vec<f32> = (0..300).flat_map(|n| [sample(n, 0), right(n)]).collect();
            assert_eq!(first.channels, 2, "live: {live}");
            assert!(first.samples == stereo, "live: {live}");
            assert_eq!(bench.recorders.made[0].seconds, 300.0 / RATE);
            let mono: Vec<f32> = (300..400).map(|n| sample(n, 0)).collect();
            assert_eq!(second.channels, 1, "live: {live}");
            assert!(second.samples == mono, "live: {live}");
        }
    }

    #[test]
    fn a_gate_moves_as_late_as_the_stream_a_render_leaves_out() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            false,
        );
        bench.recorders.pre_roll = 100;
        bench.gate = vec![(1024, 2048)];
        bench.run_to(4096);
        let want: Vec<f32> = (1124..2148).map(|n| sample(n, 0)).collect();
        assert_eq!(sound(&bench.recorders.made[0]).samples, want);
    }

    /// Round and round a loop of 1000 frames, what was played to it comes in
    /// 150 frames after it was heard: the next pass begins before the sound
    /// of the last has come.
    #[test]
    fn what_was_played_to_a_pass_is_its_take_however_late_it_comes_in() {
        let mut bench = Bench::new(
            "node mic audio.in\nnode rec audio.recorder\nwire mic.audio -> rec.audio\n",
            true,
        );
        std::thread::sleep(Duration::from_millis(200));
        bench.recorders.trip = 150;
        bench.starts = vec![1000, 2000, 3000];
        bench.passes = vec![(1000, 1), (2000, 2), (3000, 3)];
        bench.stops = vec![2000, 3000, 3010];
        while bench.at < 4000 {
            // The way of the sound changes meanwhile: a take is made with one,
            // and none begins before the one before it ends.
            bench.recorders.trip = match bench.at {
                ..1100 => 150,
                1100..2500 => 20,
                _ => 200,
            };
            bench.run_to(bench.at + BLOCK);
            // The memory for the take after is made meanwhile.
            std::thread::sleep(Duration::from_millis(5));
        }
        bench.wait_for(3);
        for (take, (pass, from, to)) in
            (bench.recorders.made.iter()).zip([(1, 1150, 2150), (2, 2150, 3150), (3, 3200, 3210)])
        {
            assert_eq!(take.pass, Some(pass));
            let want: Vec<f32> = (from..to).map(|n| sample(n, 0)).collect();
            assert!(sound(take).samples == want, "{pass}");
        }
    }

    #[test]
    fn a_recorder_taken_away_while_the_last_of_its_take_comes_in_keeps_the_take() {
        let rec = "node mic audio.in\nnode rec audio.recorder\nwire mic.audio -> rec.audio\n";
        let mut bench = Bench::new(rec, true);
        std::thread::sleep(Duration::from_millis(200));
        bench.recorders.trip = 500;
        (bench.starts, bench.stops) = (vec![64], vec![640]);
        bench.passes = vec![(64, 7)];
        bench.run_to(704);
        assert!(bench.recorders.waits());
        bench.rewire("node mic audio.in\n");
        bench.wait_for(1);
        assert_eq!(bench.recorders.made[0].pass, Some(7));
        assert_eq!(sound(&bench.recorders.made[0]).samples.len(), 704 - 564);
        assert!(bench.recorders.unmade.is_empty());
    }

    #[test]
    fn only_a_recorder_of_nothing_but_an_input_hears_it_late() {
        for (patch, late) in [
            ("wire mic.audio -> rec.audio\n", true),
            ("node fx test.fx\nwire mic.audio -> fx.in\nwire fx.out -> rec.audio\n", true),
            // The patch plays beside it.
            ("node fx test.fx\nwire mic.audio -> fx.in\nwire src.mono -> fx.side\nwire fx.out -> rec.audio\n", false),
            ("wire src.mono -> rec.audio\n", false),
            // Whichever is looked at first, and by two ways.
            ("node a test.fx\nnode b test.fx\nwire src.mono -> b.in\nwire mic.audio -> a.in\nwire a.out -> b.side\nwire b.out -> rec.audio\n", false),
            ("node a test.fx\nnode b test.fx\nwire src.mono -> b.side\nwire mic.audio -> a.in\nwire a.out -> b.in\nwire b.out -> rec.audio\n", false),
            ("node a test.fx\nnode b test.fx\nwire mic.audio -> b.side\nwire mic.audio -> a.in\nwire a.out -> b.in\nwire b.out -> rec.audio\n", true),
            ("node fx test.fx\nwire fx.out -> rec.audio\n", false),
            ("", false),
        ] {
            let patch = format!("node mic audio.in\nnode rec audio.recorder\n{patch}");
            let bench = Bench::new(&patch, false);
            assert_eq!(bench.recorders.nodes["rec"].hears_input, late, "{patch}");
        }
    }

    #[test]
    fn a_take_inside_another_patch_is_named_by_a_constant_and_a_file_of_its_own() {
        let take = Take {
            node: "outer/rec".into(),
            bytes: Blob::from(Vec::new()),
            hash: [7; 32],
            seconds: 1.0,
            kept: None,
            count: 1,
            pass: None,
            name: None,
        };
        let word = take.constant().to_string();
        assert!(word.ends_with(":rec.wav"), "{word}");
        assert_eq!(oj_core::Const::parse(&word).unwrap(), take.constant());
        assert_eq!(take.file_name(3), "outer.rec-3.wav");
    }

    #[test]
    fn a_render_take_keeps_what_it_has_when_seconds_grows() {
        let mut bench = Bench::new(
            "node rec audio.recorder seconds=0.1\nwire src.mono -> rec.audio\n",
            false,
        );
        bench.starts = vec![0];
        bench.run_to(256);
        bench.rewire("node rec audio.recorder seconds=0.2\nwire src.mono -> rec.audio\n");
        bench.run_to(2048);
        let want: Vec<f32> = (0..1600).map(|n| sample(n, 0)).collect();
        assert!(sound(&bench.recorders.made[0]).samples == want);
    }

    #[test]
    fn with_no_end_set_a_take_goes_on_in_the_next_without_losing_a_frame() {
        let most = longest(0.0, RATE, 1);
        assert_eq!(most, (MOST_SECONDS * RATE) as usize);
        for served in [false, true] {
            let mut bench = Bench::new(
                "node rec audio.recorder\nwire src.mono -> rec.audio\n",
                served,
            );
            bench.starts = vec![0];
            // It holds its first frames once its memory is made.
            while bench
                .recorders
                .live("rec")
                .is_none_or(|l| l.held.is_empty())
            {
                bench.run_to(bench.at + BLOCK);
                std::thread::sleep(Duration::from_millis(1));
            }
            let first = bench.recorders.live("rec").unwrap().held[0];
            let stop = first as usize - 1 + most + 1000;
            bench.stops = vec![stop];
            // Ten minutes go by in a moment here: the next memory needs a real one.
            std::thread::sleep(Duration::from_millis(100));
            bench.run_to(stop + BLOCK);
            bench
                .recorders
                .settle(Instant::now() + Duration::from_secs(20));
            let made: Vec<_> = bench.recorders.made.iter().map(sound).collect();
            assert_eq!(made.len(), 2, "served: {served}");
            assert_eq!(made[0].samples.len(), most);
            let joined = made.iter().flat_map(|take| &take.samples);
            let whole = (0..most + 1000).map(|n| first + n as f32);
            assert!(joined.copied().eq(whole), "served: {served}");
        }
    }

    #[test]
    fn a_take_of_a_recorder_an_edit_took_away_is_still_handed_on() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            true,
        );
        std::thread::sleep(Duration::from_millis(200));
        bench.gate = vec![(0, 2 * BLOCK)];
        bench.run_to(3 * BLOCK);
        // Taken away at once, while its take is being made.
        bench.rewire("");
        let left = bench
            .recorders
            .settle(Instant::now() + Duration::from_secs(30));
        assert_eq!(left, 0);
        assert_eq!(bench.recorders.made.len(), 1);
        assert_eq!(bench.recorders.made[0].seconds, (2 * BLOCK) as f32 / RATE);
    }

    #[test]
    fn a_take_begun_for_a_pass_carries_it_and_a_pass_it_cannot_take_is_said() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            false,
        );
        // Its gate's take, then a pass's, during which another pass starts
        // it: that one gets no take.
        bench.gate = vec![(0, BLOCK)];
        bench.starts = vec![2 * BLOCK, 3 * BLOCK];
        bench.passes = vec![(2 * BLOCK, 7), (3 * BLOCK, 8)];
        bench.stops = vec![4 * BLOCK];
        bench.run_to(5 * BLOCK);
        let passes: Vec<Option<u32>> = bench.recorders.made.iter().map(|t| t.pass).collect();
        assert_eq!(passes, [None, Some(7)]);
        bench.recorders.collect();
        assert_eq!(bench.recorders.unmade, [("rec".to_string(), 8)]);
    }

    #[test]
    fn a_pass_whose_recorder_an_edit_took_away_while_it_recorded_is_said_to_get_no_take() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            true,
        );
        std::thread::sleep(Duration::from_millis(200));
        bench.starts = vec![0];
        bench.passes = vec![(0, 3)];
        bench.run_to(2 * BLOCK);
        bench.rewire("");
        assert_eq!(bench.recorders.unmade, [("rec".to_string(), 3)]);
    }

    #[test]
    fn a_served_block_hands_on_the_take_without_growing_what_is_made() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            true,
        );
        std::thread::sleep(Duration::from_millis(200));
        bench.gate = vec![(0, 2 * BLOCK)];
        bench.run_to(3 * BLOCK);
        std::thread::sleep(Duration::from_millis(200));
        bench.run_to(4 * BLOCK);
        // The node gives the take; whoever serves the patch collects it.
        assert_eq!(bench.recorders.made.capacity(), 0);
        let given = bench.take();
        bench.recorders.collect();
        assert_eq!(bench.recorders.made.len(), 1);
        assert_eq!(given, bench.recorders.made[0].bytes);
    }

    #[test]
    fn no_take_is_longer_than_a_blob_holds() {
        for rate in [48_000.0, 96_000.0, 192_000.0] {
            for channels in [1, 2] {
                let frames = longest(MOST_SECONDS, rate, channels);
                let bytes = 44 + 4 * frames * channels;
                assert!(
                    bytes <= oj_core::abi::MAX_BLOB,
                    "{rate} Hz, {channels} channels"
                );
                assert!(frames * channels <= room(rate));
            }
        }
        // Ten minutes of stereo at 48 kHz still fit.
        assert_eq!(longest(MOST_SECONDS, 48_000.0, 2), 600 * 48_000);
        assert_eq!(longest(0.1, 8_000.0, 2), 800);
    }

    #[test]
    fn takes_still_being_made_when_the_service_stops_are_waited_for() {
        let mut bench = Bench::new(
            "node rec audio.recorder\nwire src.mono -> rec.audio\n",
            true,
        );
        bench.run_to(BLOCK);
        std::thread::sleep(Duration::from_millis(200));
        bench.gate = vec![(BLOCK, 4 * BLOCK)];
        bench.run_to(5 * BLOCK);
        let left = bench
            .recorders
            .settle(Instant::now() + Duration::from_secs(30));
        assert_eq!(left, 0);
        assert_eq!(bench.recorders.made.len(), 1);
        assert_eq!(bench.recorders.made[0].seconds, (3 * BLOCK) as f32 / RATE);
    }
}
