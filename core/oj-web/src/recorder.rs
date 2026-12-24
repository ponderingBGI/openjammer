//! `audio.recorder` in a page: when a take begins and ends, to the frame, as
//! on the `oj` host (`core/oj/src/recorder.rs`). The take itself is handed
//! to the page a piece at a time (`pieces.rs`), which makes its file.

use super::pieces::{Pieces, Sound, Then, CHANNELS, PIECE};
use super::Stage;
use oj_core::{abi, hash, Io, Program, Slot, Step};
use std::collections::BTreeMap;

pub(super) const KIND: &str = "audio.recorder";
/// The longest a take may be, in seconds.
const MOST_SECONDS: f32 = 600.0;
/// The most samples a take holds: as many as a blob holds as a WAV file of
/// 32-bit floats, after its 44 bytes of header.
const MOST_SAMPLES: usize = (abi::MAX_BLOB - 44) / 4;

/// The most frames a take of `channels` may hold when `seconds` is asked, or
/// no end is set with 0.
fn longest(seconds: f32, rate: f32, channels: usize) -> usize {
    let seconds = if seconds > 0.0 { seconds } else { MOST_SECONDS };
    let asked = (seconds.min(MOST_SECONDS) * rate).round().max(1.0) as usize;
    asked.min(MOST_SAMPLES / channels)
}

/// A take being recorded.
struct Take {
    sound: Sound,
    /// The frames recorded so far.
    frames: usize,
}

struct Recorder {
    take: Option<Take>,
    /// The samples of the take that were not handed over yet.
    held: Vec<f32>,
    /// The gate as the node last read it.
    gate: bool,
    /// How long the last take was, in seconds.
    last: f32,
    /// The newest take the page kept, until it is given on `take`.
    newest: Option<[u8; 32]>,
}

impl Recorder {
    fn new() -> Recorder {
        Recorder {
            take: None,
            held: Vec::with_capacity(PIECE * CHANNELS),
            gate: false,
            last: 0.0,
            newest: None,
        }
    }

    fn begin(&mut self, channels: usize, rate: u32, pieces: &mut Pieces) {
        // A start while a take is recording changes nothing.
        if self.take.is_none() {
            let number = pieces.number();
            let sound = Sound {
                number,
                channels,
                rate,
            };
            self.take = Some(Take { sound, frames: 0 });
        }
    }

    fn end(&mut self, node: &str, pieces: &mut Pieces) {
        // A take of no frames is none.
        let Some(take) = self.take.take().filter(|take| take.frames > 0) else {
            return;
        };
        pieces.hand(node, take.sound, &self.held, Then::End, None);
        self.held.clear();
        self.last = take.frames as f32 / take.sound.rate as f32;
    }
}

/// The recorders of the patch that runs, by node.
#[derive(Default)]
pub(super) struct Recorders(BTreeMap<String, Recorder>);

impl Stage {
    /// The recorders of the program that runs from now on. One that stays
    /// goes on with its take, and what one that goes was recording goes too.
    pub(super) fn prepare_recorders(&mut self, program: &Program) {
        let nodes: Vec<&str> = (program.steps.iter())
            .filter(|step| program.kinds[step.kind as usize] == KIND)
            .map(|step| program.nodes[step.node as usize].as_str())
            .collect();
        self.drop_recorders(|node| nodes.contains(&node));
        for node in &nodes {
            if !self.recorders.0.contains_key(*node) {
                self.recorders.0.insert(node.to_string(), Recorder::new());
            }
        }
        self.pieces.room(nodes.into_iter().chain(self.pasts.one()));
    }

    /// Let go of the recorders that do not stay.
    pub(super) fn drop_recorders(&mut self, stays: impl Fn(&str) -> bool) {
        let pieces = &mut self.pieces;
        self.recorders.0.retain(|node, recorder| {
            let stays = stays(node);
            if let (false, Some(take)) = (stays, &recorder.take) {
                pieces.hand(node, take.sound, &[], Then::Gone, None);
            }
            stays
        });
    }

    /// Run an `audio.recorder` node for a block. Its inputs are `audio`,
    /// `start`, `stop`, `gate` and `seconds`, its outputs `take`,
    /// `recording` and `length`.
    pub(super) fn run_recorder(&mut self, step: &Step, io: &mut Io<'_>) {
        let node = self.names[step.node as usize].as_str();
        let Some(recorder) = self.recorders.0.get_mut(node) else {
            return;
        };
        let ([audio, start, stop, gate, seconds], [taken, recording, length]) =
            (&step.ins[..], &step.outs[..])
        else {
            return;
        };
        if let Some(blob) = recorder.newest.and_then(|hash| self.given.get(&hash)) {
            io.set_blob(*taken, blob.clone());
            recorder.newest = None;
        }
        let pieces = &mut self.pieces;
        let rate = io.sample_rate;
        let channels = (audio.channels as usize).clamp(1, CHANNELS);
        let asked = io.value(seconds);
        let gated = io.value(gate) >= 0.5;
        let (starts, stops) = (io.events(start), io.events(stop));
        let (mut s, mut e) = (0, 0);
        for frame in 0..io.frames {
            // A gate opens or closes on the block's first frame.
            if gated != recorder.gate {
                recorder.gate = gated;
                match gated {
                    true => recorder.begin(channels, rate as u32, pieces),
                    false => recorder.end(node, pieces),
                }
            }
            // A stop and a start on one frame end one take and begin the next.
            while e < stops.len() && stops[e].frame as usize <= frame {
                recorder.end(node, pieces);
                e += 1;
            }
            while s < starts.len() && starts[s].frame as usize <= frame {
                // One that carries a pass is a track's: a page does not
                // record the sound of a pass.
                if starts[s].data[1] == 0 {
                    recorder.begin(channels, rate as u32, pieces);
                }
                s += 1;
            }
            let Some(take) = &mut recorder.take else {
                continue;
            };
            for channel in 0..take.sound.channels {
                let sample = io.channel(audio, channel).get(frame).copied();
                recorder.held.push(sample.unwrap_or(0.0));
            }
            take.frames += 1;
            if take.frames >= longest(asked, rate, take.sound.channels) {
                recorder.end(node, pieces);
                // With no end set it goes on in the next take, on the next frame.
                if asked <= 0.0 {
                    recorder.begin(channels, rate as u32, pieces);
                }
            } else if recorder.held.len() >= PIECE * take.sound.channels {
                pieces.hand(node, take.sound, &recorder.held, Then::More, None);
                recorder.held.clear();
            }
        }
        let now = (recorder.take.as_ref()).map_or(recorder.last, |take| take.frames as f32 / rate);
        io.set_value(*recording, recorder.take.is_some() as u8 as f32);
        io.set_value(*length, now);
    }

    /// The page kept the sound a node handed over under `hash`: a recorder
    /// gives its bytes on `take`.
    pub fn kept(&mut self, node: &str, hash: [u8; 32]) {
        if let Some(recorder) = self.recorders.0.get_mut(node) {
            recorder.newest = Some(hash);
        }
        self.want_takes();
    }

    /// Ask the page for the bytes of the takes that something reads: they
    /// come back only then.
    pub(super) fn want_takes(&mut self) {
        let Some(going) = &self.going else { return };
        let program = going.engine.program();
        let mut wanted = Vec::new();
        for step in &program.steps {
            let node = &program.nodes[step.node as usize];
            let newest = self.recorders.0.get(node).and_then(|r| r.newest);
            let (Some(hash), Some(take @ Slot::Blob(_))) = (newest, step.outs.first()) else {
                continue;
            };
            let mut ins = program.all_steps().flat_map(|step| &step.ins);
            if ins.any(|input| input.slot == *take) && !self.holds(&hash) {
                wanted.push(hash);
            }
        }
        for take in wanted {
            if self.said_missing.insert(take) {
                self.tell(format!("missing take:{}", hash::hex(&take)));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::BLOCK;
    use super::*;
    use crate::Session;
    use oj_core::{compile, parse_kind, Engine, Event, Kinds, Patch};

    const RATE: f32 = 8_000.0;
    const SOURCE: &str = "kind test.src\nout mono stream\nout stereo stream formats=2\n\
                          out start event trigger\nout stop event trigger\nout gate value";
    const RECORDER: &str = include_str!("../../oj/host/audio.recorder/kind.oj");

    /// Frame `n` of the source's sound is `n + 1` on the left and
    /// `-(n + 1)` on the right.
    fn sample(frame: usize, channel: usize) -> f32 {
        let n = frame as f32 + 1.0;
        [n, -n][channel]
    }

    /// A recorder with a source that starts, stops and gates it on the
    /// frames a test says, and what the page took of it.
    struct Bench {
        stage: Stage,
        engine: Engine,
        at: usize,
        starts: Vec<usize>,
        stops: Vec<usize>,
        /// What a start carries beside its number.
        pass: u32,
        gate: std::ops::Range<usize>,
        /// Each sound as its pieces make it: number, channels, samples, how it ended.
        sounds: Vec<(u32, usize, Vec<f32>, String)>,
        pieces: usize,
    }

    impl Bench {
        fn new(seconds: f32, from: &str) -> Bench {
            let mut kinds = Kinds::new();
            for text in [SOURCE, RECORDER] {
                let spec = parse_kind(text).unwrap();
                kinds.insert(spec.id.clone(), spec);
            }
            let patch = format!(
                "node src test.src\nnode rec audio.recorder seconds={seconds}\n\
                 wire src.{from} -> rec.audio\nwire src.start -> rec.start\n\
                 wire src.stop -> rec.stop\nwire src.gate -> rec.gate"
            );
            let program = compile(&Patch::parse(&patch).unwrap(), &kinds).unwrap();
            let mut stage = Stage {
                names: program.nodes.clone(),
                ..Stage::default()
            };
            stage.prepare_recorders(&program);
            Bench {
                stage,
                engine: Engine::new(program, RATE, BLOCK),
                at: 0,
                starts: Vec::new(),
                stops: Vec::new(),
                pass: 0,
                gate: 0..0,
                sounds: Vec::new(),
                pieces: 0,
            }
        }

        /// Run blocks until frame `to`, taking the pieces after each.
        fn run_to(&mut self, to: usize) {
            while self.at < to {
                let (at, frames) = (self.at, (to - self.at).min(BLOCK));
                let room = self.stage.pieces.out.capacity();
                self.engine.begin(oj_core::AUDIO, frames);
                for index in 0..self.engine.schedule(oj_core::AUDIO).len() {
                    let Bench {
                        stage,
                        starts,
                        stops,
                        gate,
                        pass,
                        ..
                    } = self;
                    let run = |step: &Step, io: &mut Io<'_>| {
                        if step.outs.len() == 3 {
                            return stage.run_recorder(step, io);
                        }
                        for (out, channel) in [(0, 0), (1, 0), (1, 1)] {
                            let into = io.channel_out(step, out, channel);
                            for (i, s) in into.iter_mut().enumerate() {
                                *s = sample(at + i, channel);
                            }
                        }
                        for (out, due) in [(2, &starts), (3, &stops)] {
                            for f in due.iter().filter(|f| (at..at + frames).contains(f)) {
                                let data = [1.0f32.to_bits(), *pass, 0];
                                let frame = (f - at) as u32;
                                io.emit(step.outs[out], Event { frame, data });
                            }
                        }
                        io.set_value(step.outs[4], gate.contains(&at) as u8 as f32);
                    };
                    self.engine.step(oj_core::AUDIO, index, frames, run);
                }
                self.at += frames;
                // A block makes no memory.
                assert_eq!(self.stage.pieces.out.capacity(), room);
                self.take();
            }
        }

        fn take(&mut self) {
            loop {
                let piece = self.stage.made();
                let Some(end) = piece.iter().position(|b| *b == b'\n') else {
                    return;
                };
                let head = std::str::from_utf8(&piece[..end]).unwrap();
                let words: Vec<&str> = head.split(' ').collect();
                let [node, number, channels, rate, then] = words[..] else {
                    panic!("{head}")
                };
                assert_eq!((node, rate), ("rec", "8000"));
                let samples = piece[end + 1..].as_chunks::<4>().0;
                assert!(samples.len() <= PIECE * CHANNELS);
                let number = number.parse().unwrap();
                if self.sounds.last().is_none_or(|last| last.0 != number) {
                    let channels = channels.parse().unwrap();
                    self.sounds
                        .push((number, channels, Vec::new(), String::new()));
                }
                let sound = self.sounds.last_mut().unwrap();
                assert!(sound.3.is_empty() || sound.3 == "more");
                sound
                    .2
                    .extend(samples.iter().map(|b| f32::from_le_bytes(*b)));
                sound.3 = then.to_string();
                self.pieces += 1;
            }
        }

        fn out(&self, out: usize) -> f32 {
            let program = self.engine.program();
            let step = program.steps.iter().find(|s| s.outs.len() == 3).unwrap();
            self.engine.value(step.outs[out]).unwrap()
        }
    }

    fn heard(frames: std::ops::Range<usize>, channels: usize) -> Vec<f32> {
        frames
            .flat_map(|frame| (0..channels).map(move |channel| sample(frame, channel)))
            .collect()
    }

    #[test]
    fn a_long_take_comes_in_pieces_that_add_up_to_every_sample_it_heard() {
        let mut bench = Bench::new(600.0, "stereo");
        let (from, to) = (37, 5 * PIECE + 91);
        (bench.starts, bench.stops) = (vec![from], vec![to]);
        bench.run_to(to / 2);
        assert_eq!(bench.out(1), 1.0);
        assert_eq!(bench.out(2), (bench.at - from) as f32 / RATE);
        // Most of it left already: at most a piece waits here.
        assert!(bench.sounds[0].2.len() > (bench.at - from - PIECE) * 2);
        bench.run_to(to + BLOCK);
        assert_eq!(bench.out(1), 0.0);
        assert_eq!(bench.out(2), (to - from) as f32 / RATE);
        assert_eq!(
            bench.sounds,
            [(1, 2, heard(from..to, 2), "end".to_string())]
        );
        assert_eq!(bench.pieces, 6);
    }

    #[test]
    fn a_stop_and_a_start_on_one_frame_make_two_takes_and_a_gate_records_too() {
        let mut bench = Bench::new(60.0, "mono");
        // A start while a take is recording, and a stop while none is, change nothing.
        (bench.starts, bench.stops) = (vec![10, 50, 200], vec![3, 200, 203, 600]);
        bench.gate = 4 * BLOCK..6 * BLOCK;
        bench.run_to(8 * BLOCK);
        let takes: Vec<_> = bench.sounds.iter().map(|sound| &sound.2).collect();
        assert_eq!(
            takes,
            [
                &heard(10..200, 1),
                &heard(200..203, 1),
                // The stop at 600 falls in the gate and ends its take.
                &heard(4 * BLOCK..600, 1),
            ]
        );
        assert_eq!(bench.out(2), (600 - 4 * BLOCK) as f32 / RATE);
    }

    #[test]
    fn a_take_ends_by_itself_at_its_bound_and_none_is_longer_than_a_blob_holds() {
        let mut bench = Bench::new(2.0, "mono");
        bench.starts = vec![5];
        bench.run_to(3 * RATE as usize);
        assert_eq!(bench.sounds.len(), 1);
        assert_eq!(bench.sounds[0].2, heard(5..5 + 2 * RATE as usize, 1));
        assert_eq!(bench.out(2), 2.0);

        assert_eq!(longest(600.0, 48_000.0, 2), 600 * 48_000);
        assert_eq!(longest(900.0, 48_000.0, 1), 600 * 48_000);
        let most = longest(600.0, 192_000.0, 2);
        assert!(44 + most * 2 * 4 <= abi::MAX_BLOB);
    }

    #[test]
    fn with_no_end_set_a_take_goes_on_in_the_next_without_losing_a_frame() {
        let mut bench = Bench::new(0.0, "mono");
        let most = longest(0.0, RATE, 1);
        assert_eq!(most, (MOST_SECONDS * RATE) as usize);
        (bench.starts, bench.stops) = (vec![5], vec![5 + most + 1000]);
        bench.run_to(5 + most + 1000 + BLOCK);
        let takes: Vec<_> = bench.sounds.iter().map(|sound| &sound.2).collect();
        let whole = 5 + most;
        assert!(takes == [&heard(5..whole, 1), &heard(whole..whole + 1000, 1)]);
    }

    #[test]
    fn a_track_s_start_records_nothing_and_a_recorder_that_goes_says_so() {
        let mut bench = Bench::new(60.0, "mono");
        (bench.starts, bench.pass) = (vec![5], 7);
        bench.run_to(2 * BLOCK);
        assert_eq!((bench.out(1), bench.sounds.len()), (0.0, 0));
        (bench.starts, bench.pass) = (vec![2 * BLOCK], 0);
        bench.run_to(3 * BLOCK);
        bench.stage.drop_recorders(|_| false);
        bench.take();
        assert_eq!(bench.sounds, [(1, 1, Vec::new(), "gone".to_string())]);
    }

    #[test]
    fn where_nobody_takes_the_pieces_away_no_memory_grows() {
        let mut bench = Bench::new(600.0, "stereo");
        let sound = Sound {
            number: 1,
            channels: 2,
            rate: 8000,
        };
        let room = bench.stage.pieces.out.capacity();
        for _ in 0..20 {
            let samples = [0.0; PIECE * 2];
            bench
                .stage
                .pieces
                .hand("rec", sound, &samples, Then::More, None);
        }
        assert_eq!(bench.stage.pieces.out.capacity(), room);
    }

    #[test]
    fn a_take_the_page_kept_is_given_on_take_once_something_reads_it() {
        let mut s = Session::new();
        let read = "kind t.read\nin data value bytes";
        let input = include_str!("../../oj/host/audio.in/kind.oj");
        for kind in [read, input, RECORDER] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        let patch = "node mic audio.in\nnode rec audio.recorder\nnode play t.read\n\
                     wire mic.audio -> rec.audio";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        let block = |s: &mut Session| {
            s.stage().input(1).fill(0.5);
            s.run(BLOCK);
            while s.stage().todo().is_some() {}
        };
        assert_eq!(s.say("fire rec.start", 0), "ok");
        block(&mut s);
        // The reader has no module here, which is said once.
        assert!(s.say("told", 0).starts_with("failed node 'play'"));
        assert_eq!(s.say("watch rec.recording", 0), "value rec.recording 1\nok");
        assert_eq!(s.say("fire rec.stop", 0), "ok");
        block(&mut s);
        let piece = s.stage().made().to_vec();
        let head = b"rec 1 1 48000 end\n";
        assert!(piece.starts_with(head));
        assert_eq!(piece.len(), head.len() + 4 * BLOCK);
        assert!(s.stage().made().is_empty());

        // Kept, and read by nothing: its bytes stay where they are.
        let bytes: Vec<u8> = (0..100_000).map(|n| n as u8).collect();
        let hash = hash::of(&bytes);
        let hex = hash::hex(&hash);
        assert_eq!(s.say(&format!("made rec {hex}"), 0), "ok");
        block(&mut s);
        assert_eq!(s.say("told", 0), "ok");
        // Read, they are asked for once, and come a piece at a time.
        assert!(s.say("wire rec.take -> play.data", 0).ends_with("ok"));
        block(&mut s);
        assert_eq!(s.say("told", 0), format!("missing take:{hex}\nok"));
        assert!(s.say("set rec.seconds 9", 0).ends_with("ok"));
        let stage = s.stage();
        assert!(stage
            .give_piece(hash, bytes.len(), 9, &bytes[..10])
            .is_err());
        for (at, piece) in bytes.chunks(65_536).enumerate() {
            let took = stage.give_piece(hash, bytes.len(), at * 65_536, piece);
            assert_eq!(took, Ok(()));
            assert!(stage.has(&hash));
        }
        block(&mut s);
        assert_eq!(s.say("told", 0), "ok");
        assert_eq!(
            s.say("watch rec.take", 0),
            "value rec.take bytes 100000 bytes\nok"
        );
        // Bytes that are not the ones the hash names are let go.
        let other = hash::of(b"other");
        assert!(s.stage().give_piece(other, 3, 0, b"abc").is_err());
        assert!(!s.stage().has(&other));
    }
}
