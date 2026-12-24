//! `audio.looper`, played block by block as `oj serve` plays it, hearing a
//! sound put in by hand. Its numbers are those of the old `builtin.looper`
//! tests where they say the same thing: a take plays back as it was
//! played, a layer is not heard twice while it records, layers sum in
//! step, and undo and clear take away what they say.
#![allow(clippy::disallowed_methods)] // The held note put in is std's sine.

use std::path::PathBuf;

const RATE: usize = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-looper-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Triggers at up to four moments, each on its exact frame; 0 is none.
        for (file, text) in [
            (
                "kind.oj",
                "kind test.cues\nin t1 value default=0 min=0 max=100\nin t2 value default=0 min=0 max=100\n\
                 in t3 value default=0 min=0 max=100\nin t4 value default=0 min=0 max=100\nout cue event trigger\n",
            ),
            (
                "kind.rs",
                "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
                 for frame in 0..p.frames {\n        for port in [IN_T1, IN_T2, IN_T3, IN_T4] {\n            \
                 let t = p.value(port);\n            \
                 if t > 0.0 && (t * p.sample_rate + 0.5) as u32 == s.n + frame as u32 {\n                \
                 p.emit(OUT_CUE, Event::trigger(frame, 1.0));\n            }\n        }\n    }\n    \
                 s.n += p.frames as u32;\n}\n",
            ),
            ("README.md", "A test kind.\n"),
        ] {
            let path = dir.join("kinds/test.cues").join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A mono sound that never repeats: a sample from it says when it was
/// played.
fn noise(frames: usize) -> Vec<f32> {
    let mut seed = 0x1234_5678u32;
    (0..frames)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5
        })
        .collect()
}

/// Frames in `seconds`.
fn at(seconds: f64) -> usize {
    (seconds * RATE as f64).round() as usize
}

/// A patch played offline, hearing `input` through its `audio.in`.
struct Playing {
    player: oj::play::Player,
    library: oj::kinds::Library,
    path: PathBuf,
    input: Vec<f32>,
    /// The first channel of what the patch gave.
    heard: Vec<f32>,
}

impl Playing {
    fn new(scratch: &Scratch, text: &str, input: Vec<f32>) -> Playing {
        let path = scratch.0.join("loop.oj");
        std::fs::write(&path, text).unwrap();
        let loaded = oj::load(&path, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        let mut player = oj::play::Player::new(program, &loaded.library, RATE as u32).unwrap();
        // The stored bytes the patch names, as `oj serve` gives them.
        let lacking = player.stock(&mut oj::blobs::Store::beside(&path));
        assert!(lacking.is_empty(), "stored bytes are missing");
        player.prime();
        Playing {
            player,
            library: loaded.library,
            path,
            input,
            heard: Vec::new(),
        }
    }

    /// Play on until `seconds` from the start.
    fn until(&mut self, seconds: f64) {
        while self.player.done() < at(seconds) {
            let frames = (at(seconds) - self.player.done()).min(oj::BLOCK);
            let from = self.player.done().min(self.input.len());
            let to = (from + frames).min(self.input.len());
            let block = &mut self.player.sandbox.input;
            block.channels = 1;
            block.samples.clear();
            block.samples.extend_from_slice(&self.input[from..to]);
            block.samples.resize(frames, 0.0);
            self.player.advance(frames, &mut |_, _| {});
            let channels = self.player.sandbox.channels;
            let out = std::mem::take(&mut self.player.sandbox.output);
            self.heard.extend(out.iter().step_by(channels));
        }
    }

    /// Run the patch with this text from now on, as an edit does.
    fn edit(&mut self, text: &str) {
        let loaded = oj::parse(&self.path, text, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &self.library.specs()).unwrap();
        self.player.swap(program, &self.library).unwrap();
    }

    /// What was heard from `from` to `to` seconds.
    fn heard(&self, from: f64, to: f64) -> &[f32] {
        &self.heard[at(from)..at(to)]
    }

    /// The value an output of the looper holds now.
    fn value(&self, port: &str) -> f32 {
        let outs = [
            "audio", "state", "layers", "kept", "old", "position", "loop", "level", "resume",
        ];
        let program = self.player.engine().program();
        let step = program
            .steps
            .iter()
            .find(|step| program.nodes[step.node as usize] == "loop")
            .unwrap();
        let out = outs.iter().position(|name| *name == port).unwrap();
        self.player.engine().value(step.outs[out]).unwrap()
    }
}

/// Frames in which a jump fades: what was heard before still sounds in them.
const SEAM: usize = 200;

/// Each sample of `got` is that of `want` to within 1e-6, as the old tests
/// held them, once the jump it begins with has faded.
#[track_caller]
fn same(got: &[f32], want: &[f32], what: &str) {
    assert_eq!(got.len(), want.len(), "{what}");
    for (i, (g, w)) in got.iter().zip(want).enumerate().skip(SEAM) {
        assert!((g - w).abs() < 1e-6, "{what}: frame {i}: {g} != {w}");
    }
}

/// Whether nothing sounds, once the jump it begins with has faded.
fn silent(got: &[f32]) -> bool {
    got.iter().skip(SEAM).all(|s| *s == 0.0)
}

/// The sum of two stretches, sample by sample.
fn sum(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b).map(|(a, b)| a + b).collect()
}

/// A looper hearing the input, with what triggers it.
fn patch(looper: &str, cues: &[(&str, &str)]) -> String {
    let mut text =
        format!("node mic audio.in\nnode loop audio.looper {looper}\nnode out audio.out\n");
    text.push_str("wire mic.audio -> loop.audio\nwire loop.audio -> out.audio\n");
    for (port, times) in cues {
        text.push_str(&format!(
            "node {port} test.cues {times}\nwire {port}.cue -> loop.{port}\n"
        ));
    }
    text
}

#[test]
fn a_take_plays_back_as_played_layers_sum_in_step_and_undo_and_clear_take_them_away() {
    let scratch = Scratch::new("layers");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch(
            "length=0.1 wet=1 dry=0",
            &[
                ("record", "t1=0.1 t2=0.3"),
                ("undo", "t1=0.6"),
                ("clear", "t1=0.8"),
            ],
        ),
        x.clone(),
    );
    p.until(0.25);
    assert_eq!(p.value("state"), 3.0, "playing");
    assert_eq!(p.value("layers"), 1.0);
    assert!((p.value("loop") - 0.1).abs() < 1e-6);
    p.until(1.0);
    let first = &x[at(0.1)..at(0.2)];
    let second = &x[at(0.3)..at(0.4)];
    // Nothing before the take, and nothing while it records: dry is 0 and a
    // take is not heard as it is made.
    assert!(p.heard(0.0, 0.2).iter().all(|s| *s == 0.0));
    // It plays back as it was played.
    same(p.heard(0.2, 0.3), first, "the take");
    // A layer records from 0.3 s; the first plays on alone meanwhile.
    same(p.heard(0.3, 0.4), first, "while the layer records");
    // Both play in step from then on.
    same(p.heard(0.4, 0.5), &sum(first, second), "two layers");
    same(p.heard(0.5, 0.6), &sum(first, second), "two layers again");
    // Undo takes the second away.
    same(p.heard(0.6, 0.7), first, "after undo");
    same(p.heard(0.7, 0.8), first, "after undo again");
    // Clear takes everything away.
    assert!(silent(p.heard(0.8, 1.0)));
    assert_eq!(p.value("state"), 0.0);
    assert_eq!(p.value("layers"), 0.0);
    assert_eq!(p.value("loop"), 0.0);
}

#[test]
fn the_sound_coming_in_passes_once_and_is_not_heard_twice_while_a_layer_records() {
    let scratch = Scratch::new("dry");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch("length=0.1 wet=1 dry=1", &[("record", "t1=0.1 t2=0.3")]),
        x.clone(),
    );
    p.until(0.6);
    // Empty, it passes what it hears untouched.
    assert_eq!(p.heard(0.0, 0.1), &x[..at(0.1)]);
    // While a layer records: what comes in, once, and the loop.
    let first = &x[at(0.1)..at(0.2)];
    same(
        p.heard(0.3, 0.4),
        &sum(&x[at(0.3)..at(0.4)], first),
        "dry and the first layer",
    );
    // And after it: what comes in, and both layers.
    let both = sum(first, &x[at(0.3)..at(0.4)]);
    same(
        p.heard(0.4, 0.5),
        &sum(&x[at(0.4)..at(0.5)], &both),
        "dry and two layers",
    );
}

#[test]
fn a_first_take_is_as_long_as_it_was_played_and_stop_and_play_stop_and_restart_it() {
    let scratch = Scratch::new("free");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch(
            "wet=1 dry=0",
            &[
                ("record", "t1=0.1"),
                ("stop", "t1=0.25 t2=0.6"),
                ("play", "t1=0.7"),
            ],
        ),
        x.clone(),
    );
    p.until(0.2);
    assert_eq!(p.value("state"), 2.0, "recording");
    assert!((p.value("loop") - 0.1).abs() < 1e-4, "0.1 s so far");
    p.until(1.0);
    // Free running: the loop is the 0.15 s between record and stop.
    let take = &x[at(0.1)..at(0.25)];
    same(p.heard(0.25, 0.4), take, "the take");
    same(p.heard(0.4, 0.55), take, "the take again");
    // Stopped at 0.6 s, silent until play starts it from its beginning.
    assert!(silent(p.heard(0.6, 0.7)));
    same(p.heard(0.7, 0.85), take, "played again");
    assert_eq!(p.value("state"), 3.0);
}

#[test]
fn one_pedal_records_closes_lays_over_and_plays_what_was_stopped() {
    let scratch = Scratch::new("press");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch(
            "wet=1 dry=0",
            &[
                ("press", "t1=0.1 t2=0.2 t3=0.4 t4=0.505"),
                ("stop", "t1=0.6"),
            ],
        ),
        x.clone(),
    );
    p.until(0.15);
    assert_eq!(p.value("state"), 2.0, "the first press records");
    p.until(0.3);
    assert_eq!(p.value("state"), 3.0, "the second closes the loop");
    let first = &x[at(0.1)..at(0.2)];
    same(p.heard(0.2, 0.3), first, "the take");
    p.until(0.45);
    assert_eq!(p.value("state"), 4.0, "the third lays a layer over it");
    p.until(0.7);
    assert_eq!(p.value("layers"), 2.0, "the fourth keeps the layer");
    let both = sum(first, &x[at(0.4)..at(0.5)]);
    same(p.heard(0.5, 0.6), &both, "both layers");
    assert_eq!(p.value("state"), 5.0, "stopped");
    // The same pedal plays it again, and records nothing over it.
    p.edit(&patch("wet=1 dry=0", &[("press", "t1=0.8")]));
    p.until(1.0);
    assert_eq!(p.value("state"), 3.0);
    assert_eq!(p.value("layers"), 2.0);
    same(p.heard(0.8, 0.9), &both, "played again");
}

#[test]
fn a_layer_records_from_where_the_loop_is_and_keeps_what_it_has_when_stopped() {
    let scratch = Scratch::new("where");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch(
            "length=0.1 wet=1 dry=0",
            &[("record", "t1=0.1 t2=0.35 t3=0.6"), ("stop", "t1=0.65")],
        ),
        x.clone(),
    );
    p.until(1.0);
    let first = &x[at(0.1)..at(0.2)];
    // The layer started half way round, at 0.35 s, and went once round.
    let mut second = x[at(0.4)..at(0.45)].to_vec();
    second.extend_from_slice(&x[at(0.35)..at(0.4)]);
    let with = sum(first, &second);
    let (top, middle) = with.split_at(at(0.05));
    same(p.heard(0.5, 0.55), top, "a layer from the middle");
    same(p.heard(0.55, 0.6), middle, "a layer from the middle");
    // The third started at the top at 0.6 s and was stopped half way: it
    // holds the first half of the loop.
    let both = sum(first, &second);
    let mut third = x[at(0.6)..at(0.65)].to_vec();
    third.resize(at(0.1), 0.0);
    let with = sum(&both, &third);
    let (top, middle) = with.split_at(at(0.05));
    same(p.heard(0.7, 0.75), top, "half a layer");
    same(p.heard(0.75, 0.8), middle, "half a layer");
    assert_eq!(p.value("layers"), 3.0);
}

#[test]
fn a_loop_keeps_to_the_beat_when_one_is_wired() {
    let scratch = Scratch::new("beat");
    let x = noise(2 * RATE);
    // Beats every quarter second. Record at 0.1 s waits for the beat at
    // 0.25 s, and stop at 0.6 s for the one at 0.75 s.
    let mut text = patch("wet=1 dry=0", &[("record", "t1=0.1"), ("stop", "t1=0.6")]);
    text.push_str("node beat ctl.pulse rate=4\nwire beat.tick -> loop.beat\n");
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.2);
    assert_eq!(p.value("state"), 1.0, "waiting for the beat");
    p.until(2.0);
    assert!(p.heard(0.0, 0.75).iter().all(|s| *s == 0.0));
    let take = &x[at(0.25)..at(0.75)];
    same(p.heard(0.75, 1.25), take, "half a second, two whole beats");
    same(p.heard(1.25, 1.75), take, "and again");
    assert!((p.value("loop") - 0.5).abs() < 1e-6);
    // A length ends on the beat at or after it: 0.2 s from the beat at
    // 0.25 s ends at the beat at 0.5 s.
    let scratch = Scratch::new("beatlength");
    let mut text = patch("length=0.2 wet=1 dry=0", &[("record", "t1=0.1")]);
    text.push_str("node beat ctl.pulse rate=4\nwire beat.tick -> loop.beat\n");
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(1.0);
    assert!((p.value("loop") - 0.25).abs() < 1e-6);
    same(p.heard(0.5, 0.75), &x[at(0.25)..at(0.5)], "one beat");
}

#[test]
fn a_pause_on_the_beat_keeps_the_loop_in_time_and_records_silence_while_held() {
    let scratch = Scratch::new("beat-pause");
    let x = noise(3 * RATE);
    // At 120 BPM a beat is half a second. Record at 0.1 s waits for the
    // beat at 0.5 s; the take is held from 0.7 s (its fade done at 0.705 s)
    // to 1.1 s, and stop at 1.2 s ends it on the beat at 1.5 s.
    let mut text = patch(
        "wet=1 dry=0",
        &[
            ("record", "t1=0.1"),
            ("pause", "t1=0.7"),
            ("play", "t1=1.1"),
            ("stop", "t1=1.2"),
        ],
    );
    text.push_str("node t ctl.transport bpm=120\n");
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.9);
    assert_eq!(p.value("state"), 6.0, "held");
    p.until(3.0);
    // Two whole beats, from the beat at 0.5 s to the one at 1.5 s.
    assert!(
        (p.value("loop") - 1.0).abs() < 1e-6,
        "a whole number of beats: {}",
        p.value("loop")
    );
    assert_eq!(p.value("state"), 3.0);
    // What was played before the pause and after it, each where it was
    // played, and silence where it was held: nothing came in then.
    let heard = p.heard(1.5, 2.5);
    let at_take = |s: f64| at(s) - at(0.5);
    same(
        &heard[..at_take(0.7)],
        &x[at(0.5)..at(0.7)],
        "before the pause",
    );
    assert!(
        heard[at_take(0.71)..at_take(1.1)].iter().all(|s| *s == 0.0),
        "nothing recorded while held"
    );
    same(
        &heard[at_take(1.11)..],
        &x[at(1.11)..at(1.5)],
        "after it, in time",
    );
}

#[test]
fn a_stop_on_the_beat_takes_back_the_layer_a_record_asked_for() {
    let scratch = Scratch::new("stopped-layer");
    let x = noise(2 * RATE);
    // Record at 0.1 s waits for the beat at 0.25 s. A second record at
    // 0.4 s asks to close on the beat at 0.5 s and record a layer; a stop
    // at 0.45 s says only close.
    let mut text = patch(
        "wet=1 dry=0",
        &[("record", "t1=0.1 t2=0.4"), ("stop", "t1=0.45")],
    );
    text.push_str("node beat ctl.pulse rate=4\nwire beat.tick -> loop.beat\n");
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.6);
    assert_eq!(p.value("state"), 3.0, "playing, no layer recording");
    p.until(1.2);
    assert_eq!(p.value("layers"), 1.0);
    same(p.heard(0.75, 1.0), &x[at(0.25)..at(0.5)], "the take alone");
}

#[test]
fn a_first_take_closed_before_it_recorded_anything_is_let_go() {
    let scratch = Scratch::new("empty");
    let x = noise(RATE);
    // A loop, cleared, and then two records on one frame: the second ends
    // a take of no frames, which must not play what the first loop left.
    let mut p = Playing::new(
        &scratch,
        &patch(
            "wet=1 dry=0",
            &[
                ("record", "t1=0.1 t2=0.4 t3=0.4"),
                ("stop", "t1=0.2"),
                ("clear", "t1=0.3"),
            ],
        ),
        x,
    );
    p.until(0.6);
    assert_eq!(p.value("state"), 0.0, "empty again");
    assert_eq!(p.value("layers"), 0.0);
    assert!(p.heard(0.4, 0.6).iter().all(|s| *s == 0.0));
}

#[test]
fn a_loop_keeps_to_the_patch_transport_with_no_wire() {
    let scratch = Scratch::new("transport");
    let x = noise(2 * RATE);
    // A transport at 240 BPM beats every quarter second, as the pulse
    // above does, and the looper follows it with no wire into `beat`.
    let mut text = patch("wet=1 dry=0", &[("record", "t1=0.1"), ("stop", "t1=0.6")]);
    text.push_str("node t ctl.transport bpm=240\n");
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.2);
    assert_eq!(p.value("state"), 1.0, "waiting for the beat");
    p.until(2.0);
    assert!(p.heard(0.0, 0.75).iter().all(|s| *s == 0.0));
    let take = &x[at(0.25)..at(0.75)];
    same(p.heard(0.75, 1.25), take, "two whole beats");
    same(p.heard(1.25, 1.75), take, "and again");
}

/// A looper that follows a transport of 240 BPM: a beat every quarter of a
/// second, a bar every second. `moves` are the transport's own triggers.
fn with_transport(cues: &[(&str, &str)], moves: &[(&str, &str)]) -> String {
    let mut text = patch("wet=1 dry=0", cues);
    text.push_str("node t ctl.transport bpm=240\n");
    for (port, times) in moves {
        text.push_str(&format!(
            "node t{port} test.cues {times}\nwire t{port}.cue -> t.{port}\n"
        ));
    }
    text
}

/// A looper pressed at `press` seconds and again at the times of `again`,
/// beside a transport at `bpm` that is played at `play` seconds.
fn pressed(looper: &str, bpm: f64, press: &str, play: f64) -> String {
    let mut text = patch(looper, &[("press", press)]);
    text.push_str(&format!("node t ctl.transport bpm={bpm} autoplay=0\n"));
    text.push_str(&format!(
        "node go test.cues t1={play}\nwire go.cue -> t.play\n"
    ));
    text
}

#[test]
fn a_take_begun_before_the_first_beat_is_whole_beats_long() {
    let scratch = Scratch::new("before-the-beat");
    // Begun 256 frames before the song, and one frame less than a beat.
    for (bpm, before, length, beats) in [
        (120.0, 256.0, 4.0, 8.0),
        (100.0, 28_768.0, 4.0, 7.0),
        (117.0, 12_345.0, 4.0, 8.0),
        (100.0, 100_000.0, 4.0, 7.0),
    ] {
        let play = 0.1 + before / RATE as f64;
        let text = pressed(&format!("length={length}"), bpm, "t1=0.1", play);
        let mut p = Playing::new(&scratch, &text, noise(at(9.0)));
        p.until(8.0);
        let (got, want) = (p.value("loop") as f64, beats * 60.0 / bpm);
        let off = (got - want).abs() * RATE as f64;
        assert!(
            off <= 1.5,
            "{bpm} BPM, {before} before: {got} s, not {want}"
        );
        assert!(p.value("layers") >= 1.0);
    }
    // Ended by hand, it goes on to a whole beat of its own as well.
    let text = pressed("length=0", 120.0, "t1=0.1 t2=1.3", 0.2);
    let mut p = Playing::new(&scratch, &text, noise(at(4.0)));
    p.until(3.0);
    assert_eq!(p.value("loop"), 1.5);
}

#[test]
fn a_loop_stays_with_the_song_round_after_round() {
    let scratch = Scratch::new("stays");
    // A beat of 24,615.38 frames: no loop is as long as four of them.
    for (play, press) in [(0.05, "t1=0.2 t2=1.9"), (0.3, "t1=0.2 t2=1.9")] {
        let bpm = 117.0;
        // A held note, which would click where the loop makes up for it.
        let note = |n| 0.5 * (n as f32 * 100.0 * std::f32::consts::TAU / RATE as f32).sin();
        let text = pressed("length=0 wet=1 dry=0", bpm, press, play);
        let mut p = Playing::new(&scratch, &text, (0..at(4.0)).map(note).collect());
        p.until(6.0);
        let round = p.value("loop") as f64;
        let beat = 60.0 / bpm;
        let beats = (round / beat).round();
        // Where the loop is, less where the song is, in frames.
        let off = |p: &Playing| {
            let song = p.player.done() as f64 / RATE as f64 % (beats * beat);
            let apart = p.value("resume") as f64 - song;
            (apart - (apart / (beats * beat)).round() * beats * beat) * RATE as f64
        };
        let first = off(&p);
        for minutes in 1..=10 {
            p.until(6.0 + minutes as f64 * 60.0);
            let now = off(&p) - first;
            assert!(now.abs() <= 4.0, "{now} frames after {minutes} minutes");
        }
        assert!(largest_jump(p.heard(6.0, 606.0)) < 0.02, "a click");
    }
}

/// A hit on each half beat of a song at `bpm`, over a low held note: a hit is
/// told from the note by how loud it is.
fn beats_and_note(bpm: f64, seconds: f64) -> Vec<f32> {
    let half = 30.0 / bpm;
    let sample = |n: usize| {
        let t = n as f64 / RATE as f64;
        let into = (t + 1e-9) % half;
        let hit = 0.7 * (into * 1000.0 * std::f64::consts::TAU).cos() * (-into / 0.012).exp();
        (hit + 0.1 * (t * 220.0 * std::f64::consts::TAU).sin()) as f32
    };
    (0..at(seconds)).map(sample).collect()
}

/// When the hits in a stretch begin, in seconds from its start.
fn hits(heard: &[f32]) -> Vec<f64> {
    let mut hits: Vec<f64> = Vec::new();
    for (n, sample) in heard.iter().enumerate() {
        let t = n as f64 / RATE as f64;
        if sample.abs() > 0.45 && hits.last().is_none_or(|last| t - last > 0.05) {
            hits.push(t);
        }
    }
    hits
}

/// How much of a tone is in a stretch.
fn tone(heard: &[f32], hz: f64) -> f64 {
    let turn = hz * std::f64::consts::TAU / RATE as f64;
    let (mut a, mut b) = (0.0, 0.0);
    for (n, sample) in heard.iter().enumerate() {
        // Faded in and out, so that a tone beside it is not heard.
        let fade = (n as f64 / heard.len() as f64 * std::f64::consts::PI).sin();
        let sample = *sample as f64 * fade * fade;
        a += sample * (n as f64 * turn).cos();
        b += sample * (n as f64 * turn).sin();
    }
    4.0 * a.hypot(b) / heard.len() as f64
}

/// The hits of a stretch are on every half beat of a song whose beat 0 is at
/// `from` seconds: the worst is so many seconds off.
#[track_caller]
fn on_the_beat(p: &Playing, (from, to): (f64, f64), beat: f64) -> f64 {
    // From a little before the first.
    let early = 0.01;
    let found = hits(p.heard(from - early, to - early));
    let half = beat / 2.0;
    let count = ((to - from) / half).round() as usize;
    assert_eq!(found.len(), count, "hits from {from} to {to}: {found:?}");
    let off = found
        .iter()
        .enumerate()
        .map(|(n, t)| (t - early - n as f64 * half).abs());
    off.fold(0.0, f64::max)
}

/// A patch with a looper that hears the input and goes with a song of this
/// tempo map.
fn with_map(map: &str, looper: &str, cues: &[(&str, &str)]) -> String {
    let looper = format!("wet=1 dry=0 {looper}");
    patch(&looper, cues) + &format!("node song ctl.transport map=\"{map}\"\n")
}

#[test]
fn a_loop_goes_with_the_song_to_another_tempo_keeps_its_key_and_comes_back_as_it_was() {
    let scratch = Scratch::new("tempo");
    let x = beats_and_note(120.0, 4.0);
    for bpm in [90.0, 100.0, 126.0, 150.0, 200.0] {
        // A take of 2 s from the second beat on, and the song at another tempo
        // from its third bar on, for four bars.
        let map = format!("tempo 0 120; tempo 8 {bpm}; tempo 24 120");
        let text = with_map(&map, "", &[("record", "t1=0.1"), ("stop", "t1=2.4")]);
        let mut p = Playing::new(&scratch, &text, x.clone());
        p.until(4.5);
        assert_eq!(p.value("layers"), 1.0);
        let beat = 60.0 / bpm;
        let back = 4.0 + 16.0 * beat;
        let round = p.value("loop") as f64;
        assert!((round - 4.0 * beat).abs() < 0.001, "{round} s at {bpm}");
        p.until(back + 8.0);
        let take = p.heard(3.5, 4.0).to_vec();
        same(&take, &x[at(1.5)..at(2.0)], "at its own tempo");
        // Another tempo: every hit once, on its time, in the same key.
        let off = on_the_beat(&p, (4.0, back), beat);
        assert!(off < 0.003, "{off} s off at {bpm}");
        let there = p.heard(4.2, back);
        let (own, other) = (tone(there, 220.0), tone(there, 220.0 * bpm / 120.0));
        assert!(own > 0.05 && other < 0.02, "{own} {other}");
        // Its own again: as it was recorded, sample for sample.
        let round = p.heard(back + 4.5, back + 6.5);
        let first = on_the_beat(&p, (back + 4.0, back + 8.0), 0.5);
        assert!(first < 0.001, "{first} s off, back at its own");
        let near = (-96i64..=96).find(|by| {
            (SEAM + 96..at(1.95))
                .all(|n| (round[n] - x[(at(0.5) as i64 + n as i64 + by) as usize]).abs() < 1e-6)
        });
        let near = near.is_some_and(|by| by.abs() < 10);
        assert!(near, "not as it was recorded, back from {bpm}");
    }
}

#[test]
fn a_loop_goes_along_while_the_song_slows_down() {
    let scratch = Scratch::new("glide");
    let x = beats_and_note(120.0, 4.0);
    // From the third bar on it slows down for four bars, to 80.
    let map = "tempo 0 120; tempo 8 120 ->; tempo 24 80";
    let cues = [("record", "t1=0.1"), ("stop", "t1=2.4")];
    let mut p = Playing::new(&scratch, &with_map(map, "", &cues), x);
    p.until(24.0);
    // Beats a second fall evenly with the beats.
    let time = |beat: f64| {
        let (from, slope) = (2.0, (80.0 / 60.0 - 2.0) / 16.0);
        4.0 + ((from + slope * (beat - 8.0)) / from).ln() / slope
    };
    let found = hits(p.heard(3.99, time(24.0) - 0.01));
    let due: Vec<f64> = (0..32).map(|n| time(8.0 + n as f64 / 2.0) - 3.99).collect();
    assert_eq!(found.len(), due.len(), "{found:?}");
    let off = found.iter().zip(&due).map(|(a, b)| (a - b).abs());
    let off = off.fold(0.0, f64::max);
    assert!(off < 0.004, "{off} s");
    let after = time(24.0);
    let off = on_the_beat(&p, (after, after + 6.0), 0.75);
    assert!(off < 0.003, "{off} s");
}

#[test]
fn a_layer_recorded_at_another_tempo_is_played_as_it_is_there_and_goes_with_the_first() {
    let scratch = Scratch::new("tempo-layer");
    // A loop at 120, then its second layer at 100, from 5 s on.
    let mut x = beats_and_note(120.0, 5.0);
    let slow = 0.6;
    let second = noise(at(12.0));
    x.extend(&second);
    let map = "tempo 0 120; tempo 8 100; tempo 28 120";
    let cues = [("record", "t1=0.1 t2=5"), ("stop", "t1=2.4")];
    let text = |sets: &str| with_map(map, sets, &cues);
    let mut p = Playing::new(&scratch, &text("mute1=1"), x.clone());
    p.until(5.0 + 3.0 * 4.0 * slow);
    assert_eq!(p.value("layers"), 2.0);
    // A round of it, and then round and round as it was recorded.
    let round = 4.0 * slow;
    let once = p.heard(5.0 + round, 5.0 + 2.0 * round);
    let took = &x[at(5.0)..at(5.0 + round)];
    // Where the loop comes round it makes up for a few frames.
    let wrap = (0..took.len())
        .filter(|&n| (once[n] - took[n]).abs() > 1e-6)
        .count();
    assert!(wrap <= 2 * SEAM, "{wrap} frames are not as they were");
    // Back at 120 the first is as it was, and the second goes with it.
    p.edit(&text("mute2=1"));
    let back = 4.0 + 20.0 * slow;
    p.until(back + 8.0);
    let first = on_the_beat(&p, (back + 2.0, back + 8.0), 0.5);
    assert!(first < 0.001, "{first} s");
}

#[test]
fn a_loop_opened_again_or_let_go_on_a_looper_goes_at_the_tempo_of_the_song() {
    let scratch = Scratch::new("tempo-file");
    let x = beats_and_note(120.0, 4.0);
    let cues = [("record", "t1=0.1"), ("stop", "t1=2.4")];
    let mut p = Playing::new(&scratch, &with_map("tempo 0 120", "", &cues), x);
    p.until(3.0);
    let file = p.kept(1);
    // Opened again in a song at 96, it waits for the song and goes with it.
    let text = with_map("tempo 0 96", &format!("layer1={file} waits=1"), &[]);
    let mut again = Playing::new(&scratch, &text, Vec::new());
    again.until(12.0);
    assert!((again.value("loop") - 2.5).abs() < 0.001);
    let off = on_the_beat(&again, (2.5, 11.25), 0.625);
    assert!(off < 0.003, "{off} s");
    // A file of two beats at 150 goes round twice in a loop of four.
    let short = beats_and_note(150.0, 0.8);
    let bytes = oj::wav::bytes(&short, 1, RATE as u32).unwrap();
    let bytes = oj::wav::with_beats(bytes, 2.0, short.len(), RATE as u32);
    let other = keep_bytes(&again.path, &bytes);
    let sets = format!("layer1={file} layer2={other} waits=1 mute1=1");
    let text = with_map("tempo 0 96", &sets, &[]);
    let mut both = Playing::new(&scratch, &text, Vec::new());
    both.until(12.0);
    assert_eq!(both.value("layers"), 2.0);
    let off = on_the_beat(&both, (5.0, 11.25), 0.625);
    assert!(off < 0.003, "{off} s");
}

#[test]
fn the_tempo_dial_turned_by_hand_does_not_click_nor_lose_the_beat() {
    let scratch = Scratch::new("tempo-dial");
    let note = |n| 0.5 * (n as f32 * 100.0 * std::f32::consts::TAU / RATE as f32).sin();
    let cues = [("record", "t1=0.1"), ("stop", "t1=2.4")];
    let text =
        |bpm: f64| patch("wet=1 dry=0", &cues) + &format!("node song ctl.transport bpm={bpm:.2}\n");
    let mut p = Playing::new(&scratch, &text(120.0), (0..at(4.0)).map(note).collect());
    p.until(4.0);
    // Down to 90 and up to 140 in a second each, 60 times a second.
    for step in 0..120 {
        let bpm = match step < 60 {
            true => 120.0 - step as f64 * 0.5,
            false => 90.0 + (step - 59) as f64 * 50.0 / 60.0,
        };
        p.edit(&text(bpm));
        p.until(4.0 + (step + 1) as f64 / 60.0);
    }
    p.until(20.0);
    assert!((p.value("loop") - 4.0 * 60.0 / 140.0).abs() < 0.001);
    let jump = largest_jump(p.heard(3.0, 20.0));
    assert!(jump < 0.02, "a click: {jump}");
}

#[test]
fn a_loop_stops_with_the_transport_and_begins_with_it_on_its_bar_line() {
    let scratch = Scratch::new("transport-stop");
    let x = noise(5 * RATE);
    // The take is the bar from 0.25 s, the second beat, so the first beat of
    // a bar falls on it at 1 s.
    let text = with_transport(
        &[("record", "t1=0.1"), ("stop", "t1=1.1")],
        &[("stop", "t1=1.6"), ("play", "t1=2")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(1.92);
    assert_eq!(p.value("state"), 6.0, "held for the transport");
    p.until(3.0);
    assert_eq!(p.value("state"), 3.0, "playing with it again");
    same(p.heard(1.25, 1.6), &x[at(0.25)..at(0.6)], "until it stops");
    assert!(silent(p.heard(1.61, 2.0)), "nothing while it stands still");
    same(
        p.heard(2.0, 2.25),
        &x[at(1.0)..at(1.25)],
        "from the bar line",
    );
    same(p.heard(2.25, 3.0), &x[at(0.25)..at(1.0)], "and round");
}

#[test]
fn a_loop_cleared_and_brought_back_is_where_the_beat_has_got_to() {
    let scratch = Scratch::new("clear-back");
    let x = noise(8 * RATE);
    // A bar from the second beat on, cleared and brought back off the beat.
    let takes = [("record", "t1=0.1"), ("stop", "t1=1.1")];
    let mut cues = takes.to_vec();
    cues.extend([("clear", "t1=1.6 t2=3.2"), ("back", "t1=1.97 t2=5.01")]);
    let mut p = Playing::new(&scratch, &with_transport(&cues, &[]), x.clone());
    p.until(1.9);
    assert_eq!((p.value("state"), p.value("kept")), (0.0, 0.0));
    assert_eq!((p.value("loop"), p.value("resume")), (0.0, -1.0));
    p.until(6.0);
    assert!(silent(p.heard(1.61, 1.97)), "cleared");
    same(p.heard(1.98, 2.25), &x[at(0.98)..at(1.25)], "on the beat");
    assert!(silent(p.heard(3.21, 5.01)), "cleared again");
    same(
        p.heard(5.02, 5.25),
        &x[at(1.02)..at(1.25)],
        "a while later too",
    );

    // The song stops meanwhile: the loop comes with it when it plays again.
    let mut cues = takes.to_vec();
    cues.extend([("clear", "t1=1.4"), ("back", "t1=1.8")]);
    let moves = [("stop", "t1=1.6"), ("play", "t1=2")];
    let mut p = Playing::new(&scratch, &with_transport(&cues, &moves), x.clone());
    p.until(1.92);
    assert_eq!((p.value("state"), p.value("kept")), (6.0, 1.0));
    p.until(3.0);
    assert!(silent(p.heard(1.41, 2.0)), "not without the song");
    same(
        p.heard(2.01, 2.25),
        &x[at(1.01)..at(1.25)],
        "from the bar line",
    );

    // One that was stopped comes back stopped.
    let mut cues = takes.to_vec();
    cues.extend([
        ("stop", "t1=1.1 t2=1.4"),
        ("clear", "t1=1.5"),
        ("back", "t1=1.7"),
    ]);
    cues.remove(1);
    let mut p = Playing::new(&scratch, &with_transport(&cues, &[]), x.clone());
    p.until(2.5);
    assert_eq!((p.value("state"), p.value("kept")), (5.0, 1.0));

    // A take that was called off before it began leaves the loop's place
    // unknown: it waits for the first beat of a bar.
    let mut cues = takes.to_vec();
    cues.extend([
        ("clear", "t1=1.4"),
        ("press", "t1=1.45"),
        ("undo", "t1=1.47"),
    ]);
    cues.push(("back", "t1=1.6"));
    let mut p = Playing::new(&scratch, &with_transport(&cues, &[]), x.clone());
    p.until(1.9);
    assert_eq!(p.value("state"), 6.0);
    p.until(3.0);
    same(p.heard(2.01, 2.25), &x[at(1.01)..at(1.25)], "with the bar");
}

#[test]
fn a_loop_goes_on_from_where_the_transport_was_paused() {
    let scratch = Scratch::new("transport-pause");
    let x = noise(4 * RATE);
    let text = with_transport(
        &[("record", "t1=0.1"), ("stop", "t1=1.1")],
        &[("pause", "t1=1.6"), ("play", "t1=2")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(3.0);
    assert!(silent(p.heard(1.61, 2.0)), "nothing while it stands still");
    same(p.heard(2.0, 2.65), &x[at(0.6)..at(1.25)], "where it stood");
    same(p.heard(2.65, 3.0), &x[at(0.25)..at(0.6)], "and round");
}

#[test]
fn a_take_under_way_is_kept_when_the_transport_stops() {
    let scratch = Scratch::new("transport-take");
    let x = noise(4 * RATE);
    // Recorded from the beat at 0.25 s to 0.9 s: three beats, the last cut.
    let text = with_transport(
        &[("press", "t1=0.1")],
        &[("stop", "t1=0.896"), ("play", "t1=1.5")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(1.28);
    assert_eq!((p.value("state"), p.value("layers")), (6.0, 1.0));
    assert!((p.value("loop") - 0.75).abs() < 1e-3, "{}", p.value("loop"));
    p.until(3.0);
    assert_eq!(p.value("state"), 3.0, "it records no more");
    assert!(silent(p.heard(0.0, 1.5)));
    same(
        p.heard(1.5, 2.146),
        &x[at(0.25)..at(0.896)],
        "what was played",
    );
    assert!(
        silent(p.heard(2.146, 2.25)),
        "silent to the end of the beat"
    );
    same(p.heard(2.25, 2.896), &x[at(0.25)..at(0.896)], "and round");
}

#[test]
fn a_take_that_waits_for_the_beat_is_called_off_when_the_transport_stops() {
    let scratch = Scratch::new("transport-wait");
    let text = with_transport(&[("press", "t1=0.1")], &[("stop", "t1=0.2")]);
    let mut p = Playing::new(&scratch, &text, noise(6 * RATE));
    p.until(0.128);
    assert_eq!(p.value("state"), 1.0, "waiting for the beat");
    p.until(5.0);
    assert_eq!(p.value("state"), 0.0, "nothing begins by itself");
}

#[test]
fn a_loop_let_go_on_alone_comes_back_to_the_transport() {
    let scratch = Scratch::new("transport-alone");
    let x = noise(5 * RATE);
    let text = with_transport(
        &[("record", "t1=0.1"), ("stop", "t1=1.1"), ("press", "t1=2")],
        &[("stop", "t1=1.6"), ("play", "t1=3.1")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(4.0);
    same(
        p.heard(2.0, 2.65),
        &x[at(0.6)..at(1.25)],
        "alone, from where it was",
    );
    same(
        p.heard(3.1, 3.35),
        &x[at(1.0)..at(1.25)],
        "with the transport",
    );
}

#[test]
fn a_loop_behind_a_late_path_keeps_to_the_beat_as_heard() {
    let scratch = Scratch::new("late");
    let x = noise(2 * RATE);
    // The input reaches the looper through a convolution whose impulse is
    // one sample of 1: the same sound, 256 frames late.
    let path = scratch.0.join("loop.oj");
    let bytes = oj::wav::bytes(&[1.0], 1, RATE as u32).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &bytes).unwrap();
    let mut text = format!(
        "node conv audio.convolution\nset conv.impulse blob:{}:one.wav\nnode t ctl.transport bpm=240\n",
        oj::hash::hex(&hash)
    );
    let looper = patch("wet=1 dry=0", &[("record", "t1=0.1"), ("stop", "t1=0.6")]);
    text.push_str(&looper.replace(
        "wire mic.audio -> loop.audio",
        "wire mic.audio -> conv.audio\nwire conv.audio -> loop.audio",
    ));
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(2.5);
    // The beats are read as late as the sound, so the take is the two beats
    // played from 0.25 s, as they are heard, and it plays from the beat at
    // 0.75 s as heard: 256 frames into the patch's own clock.
    let late = 256;
    assert!(p.heard[..at(0.75) + late].iter().all(|s| s.abs() < 1e-4));
    let take = &x[at(0.25)..at(0.75)];
    let heard = &p.heard[at(0.75) + late..at(1.25) + late];
    for (i, (h, w)) in heard.iter().zip(take).enumerate().skip(SEAM) {
        assert!((h - w).abs() < 1e-4, "frame {i}: {h} != {w}");
    }
}

#[test]
fn a_loop_plays_on_through_an_edit_of_the_patch() {
    let scratch = Scratch::new("edit");
    let x = noise(RATE);
    let text = patch("length=0.1 wet=1 dry=0", &[("record", "t1=0.1 t2=0.3")]);
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.45);
    // Another node, and the wet level moved: the loop, its layers and
    // where it is stay.
    p.edit(&format!(
        "{}node more audio.sine\n",
        text.replace("wet=1", "wet=0.5")
    ));
    p.until(0.7);
    let both = sum(&x[at(0.1)..at(0.2)], &x[at(0.3)..at(0.4)]);
    let half: Vec<f32> = both.iter().map(|s| s * 0.5).collect();
    same(p.heard(0.5, 0.6), &half, "both layers, at half");
    assert_eq!(p.value("layers"), 2.0);
}

#[test]
fn undo_while_a_layer_records_drops_it_and_a_loop_has_eight_layers_at_most() {
    let scratch = Scratch::new("bounded");
    let x = noise(RATE);
    // The layer that starts at 0.2 s is dropped at 0.25 s.
    let mut p = Playing::new(
        &scratch,
        &patch(
            "length=0.1 wet=1 dry=0",
            &[("record", "t1=0.1 t2=0.2"), ("undo", "t1=0.25")],
        ),
        x.clone(),
    );
    p.until(0.4);
    same(
        p.heard(0.3, 0.4),
        &x[at(0.1)..at(0.2)],
        "the first take alone",
    );
    assert_eq!(p.value("layers"), 1.0);
    assert_eq!(p.value("state"), 3.0);
    // A record every time round: the first take, then a layer each loop,
    // up to eight, and then it plays on.
    let scratch = Scratch::new("most");
    let text = "node mic audio.in\nnode loop audio.looper length=0.1\nnode out audio.out\n\
                node every ctl.pulse rate=10\nwire every.tick -> loop.record\n\
                wire mic.audio -> loop.audio\nwire loop.audio -> out.audio\n";
    let mut p = Playing::new(&scratch, text, x.clone());
    p.until(0.75);
    assert_eq!((p.value("layers"), p.value("state")), (7.0, 4.0));
    p.until(1.0);
    assert_eq!((p.value("layers"), p.value("state")), (8.0, 3.0));
}

#[test]
fn a_stereo_loop_keeps_both_sides() {
    let scratch = Scratch::new("stereo");
    let x = noise(2 * RATE);
    let text =
        patch("length=0.1 wet=1 dry=0", &[("record", "t1=0.1")]).replace("mic.audio", "mic.stereo");
    let path = scratch.0.join("stereo.oj");
    std::fs::write(&path, text).unwrap();
    let loaded = oj::load(&path, &[]).unwrap();
    let sound = oj::wav::Sound {
        samples: x.clone(),
        channels: 2,
        rate: RATE as u32,
    };
    let rendered = oj::render_hearing(&loaded, 0.5, RATE as u32, Some(&sound)).unwrap();
    assert_eq!(rendered.channels, 2);
    for side in 0..2 {
        let of = |sound: &[f32], from: f64, to: f64| -> Vec<f32> {
            let frames = sound[2 * at(from)..2 * at(to)].iter();
            frames.skip(side).step_by(2).copied().collect()
        };
        let take = of(&x, 0.1, 0.2);
        same(&of(&rendered.samples, 0.2, 0.3), &take, "both sides");
        same(&of(&rendered.samples, 0.4, 0.5), &take, "and again");
    }
}

/// The largest jump from one sample to the next in `heard`: a click is a
/// jump far larger than the sound around it makes.
fn largest_jump(heard: &[f32]) -> f32 {
    heard
        .windows(2)
        .map(|pair| (pair[1] - pair[0]).abs())
        .fold(0.0, f32::max)
}

#[test]
fn a_muted_layer_is_silent_and_the_others_play_on_unchanged() {
    let scratch = Scratch::new("mute");
    let x = noise(RATE);
    let text = patch(
        "length=0.1 wet=1 dry=0 mute1=0 mute2=0 mute3=0",
        &[("record", "t1=0.1 t2=0.3")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    let first = &x[at(0.1)..at(0.2)];
    let second = &x[at(0.3)..at(0.4)];
    p.until(0.45);
    // The first layer muted: only the second is heard once its fade is done.
    p.edit(&text.replace("mute1=0", "mute1=1"));
    p.until(0.65);
    same(p.heard(0.5, 0.6), second, "the second layer alone");
    // Unmuted, both again, in step.
    p.edit(&text);
    p.until(0.85);
    same(p.heard(0.7, 0.8), &sum(first, second), "both again");
    // The second muted leaves the first as it was.
    p.edit(&text.replace("mute2=0", "mute2=1"));
    p.until(1.0);
    same(p.heard(0.9, 1.0), first, "the first layer alone");
    // A mute is not a layer: the looper still has two, playing.
    assert_eq!((p.value("layers"), p.value("state")), (2.0, 3.0));

    // A mute of a layer not recorded yet changes nothing, and a layer
    // recorded while another is muted takes what comes in, not the loop.
    let scratch = Scratch::new("mute-record");
    let text = patch(
        "length=0.1 wet=1 dry=0 mute1=1 mute3=1",
        &[("record", "t1=0.1 t2=0.3")],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.45);
    assert!(
        p.heard(0.2, 0.3).iter().all(|s| *s == 0.0),
        "the first is muted"
    );
    p.edit(&text.replace("mute1=1", "mute1=0"));
    p.until(0.6);
    same(p.heard(0.5, 0.6), &sum(first, second), "both, as recorded");
}

#[test]
fn a_mute_and_a_pause_fade_and_do_not_click() {
    let scratch = Scratch::new("click");
    // A steady level makes a click plain: the first take holds 0.5, the
    // layer 0.25, so the loop is a steady 0.75 that a cut would drop at
    // once by 0.5.
    let mut x = vec![0.5f32; at(0.25)];
    x.resize(RATE * 2, 0.25);
    let text = patch(
        "length=0.1 wet=1 dry=0 mute1=0",
        &[
            ("record", "t1=0.1 t2=0.3"),
            ("pause", "t1=0.9"),
            ("play", "t1=1.1"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, x);
    p.until(0.45);
    assert!(p.heard(0.41, 0.45).iter().all(|s| (s - 0.75).abs() < 1e-6));
    p.edit(&text.replace("mute1=0", "mute1=1"));
    p.until(0.65);
    p.edit(&text);
    p.until(1.3);
    // The fade takes 5 ms, 240 frames: no step is larger than 0.5 / 240.
    let most = 0.5 / 240.0 + 1e-6;
    let jump = largest_jump(p.heard(0.4, 0.6));
    assert!(jump <= most, "muting jumped by {jump}");
    let jump = largest_jump(p.heard(0.6, 0.8));
    assert!(jump <= most, "unmuting jumped by {jump}");
    // And it is done in those 5 ms: the other layer, as it was.
    assert!(p.heard(0.456, 0.65).iter().all(|s| (s - 0.25).abs() < 1e-6));
    assert!(p.heard(0.656, 0.9).iter().all(|s| (s - 0.75).abs() < 1e-6));
    // A pause fades the whole loop out and back in, from 0.75.
    let most = 0.75 / 240.0 + 1e-6;
    let jump = largest_jump(p.heard(0.85, 1.3));
    assert!(jump <= most, "pausing jumped by {jump}");
    assert!(p.heard(0.906, 1.1).iter().all(|s| *s == 0.0), "held");
    assert!(p.heard(1.106, 1.3).iter().all(|s| (s - 0.75).abs() < 1e-6));
}

#[test]
fn a_held_note_does_not_click_where_the_loop_comes_round_or_is_cut() {
    let scratch = Scratch::new("seam");
    // A held note that the loop cuts at its peak, where it began near zero.
    let step = 2.0 * std::f32::consts::PI * 107.0 / RATE as f32;
    let x: Vec<f32> = (0..2 * RATE).map(|i| (i as f32 * step).sin()).collect();
    let mut p = Playing::new(
        &scratch,
        &patch(
            "wet=1 dry=0",
            &[
                ("record", "t1=0.1 t2=0.45"),
                ("stop", "t1=0.2023 t2=0.483 t3=1.1"),
                ("undo", "t1=0.77"),
                ("play", "t1=1.2"),
                ("clear", "t1=1.4"),
            ],
        ),
        x,
    );
    p.until(1.6);
    assert_eq!(p.value("state"), 0.0);
    assert!(p.heard(0.3, 0.4).iter().any(|s| s.abs() > 0.9));
    // Two notes over each other move by 2 steps a frame, and a jump of at
    // most 2.5 fades in 4 ms.
    let jump = largest_jump(p.heard(0.1, 1.6));
    assert!(jump < 2.0 * step + 2.5 / 192.0, "it jumped by {jump}");
}

#[test]
fn a_press_records_round_after_round_until_the_next_one() {
    let scratch = Scratch::new("rolling");
    let x = noise(RATE);
    let mut p = Playing::new(
        &scratch,
        &patch("length=0.1 wet=1 dry=0", &[("press", "t1=0.1 t2=0.35")]),
        x.clone(),
    );
    p.until(0.25);
    // The first take ended at its length, and a layer follows by itself.
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 4.0));
    p.until(0.6);
    // One whole layer, and the half that had been played at the press.
    assert_eq!((p.value("layers"), p.value("state")), (3.0, 3.0));
    let two = sum(&x[at(0.1)..at(0.2)], &x[at(0.2)..at(0.3)]);
    let half = at(0.05);
    let three = sum(&two[..half], &x[at(0.3)..at(0.35)]);
    same(p.heard(0.4, 0.45), &three, "every round");
    same(
        p.heard(0.45, 0.5),
        &two[half..],
        "after what the last one holds",
    );
}

#[test]
fn a_round_in_which_nothing_is_played_is_not_kept() {
    let scratch = Scratch::new("nothing");
    let mut x = noise(RATE);
    // Nothing until 0.35 s, and nothing again from 0.5 to 0.7 s.
    x[..at(0.35)].fill(0.0);
    x[at(0.5)..at(0.7)].fill(0.0);
    let mut p = Playing::new(
        &scratch,
        &patch("length=0.1 wet=1 dry=0", &[("press", "t1=0.1 t2=0.75")]),
        x.clone(),
    );
    p.until(0.29);
    assert_eq!(
        (p.value("layers"), p.value("state")),
        (0.0, 2.0),
        "the first take begins again until something is played"
    );
    assert!(p.value("loop") < 0.1);
    p.until(0.45);
    assert_eq!(p.value("layers"), 1.0);
    p.until(0.72);
    assert_eq!(p.value("layers"), 2.0, "the empty rounds are let go");
    assert_eq!(p.value("state"), 4.0, "and it still records");
}

#[test]
fn a_press_a_little_late_ends_the_round_before_and_keeps_nothing_of_the_next() {
    let scratch = Scratch::new("late-press");
    let cues = "t1=0.1 t2=0.9 t3=1.35 t4=2.2";
    let text = patch("wet=1 dry=0", &[("press", cues)]);
    let mut p = Playing::new(&scratch, &text, noise(3 * RATE));
    p.until(2.05);
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 4.0));
    // The layer went once round and ended at 2.15 s, 50 ms before the press.
    p.until(2.35);
    assert_eq!((p.value("layers"), p.value("state")), (2.0, 3.0));
    // The next press is a new layer.
    p.edit(&patch("wet=1 dry=0", &[("press", "t1=2.65")]));
    p.until(2.8);
    assert_eq!(p.value("state"), 4.0);
}

#[test]
fn two_presses_stop_the_loop_and_keep_nothing_of_the_layer_the_first_began() {
    let scratch = Scratch::new("twice");
    let first = "t1=0.1 t2=1.1 t3=1.7 t4=2.0";
    let x = noise(6 * RATE);
    let mut p = Playing::new(
        &scratch,
        &patch("wet=1 dry=0", &[("press", first)]),
        x.clone(),
    );
    p.until(1.9);
    assert_eq!(p.value("state"), 4.0, "the first of the two begins a layer");
    p.until(2.2);
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 5.0), "stopped");
    assert!(p.heard(2.1, 2.2).iter().all(|&s| s == 0.0));
    // One press plays it from its beginning, and a quick one after that lays over it.
    let mut then = |cues: &str, until: f64| {
        p.edit(&patch("wet=1 dry=0", &[("press", cues)]));
        p.until(until);
        (p.value("layers"), p.value("state"))
    };
    assert_eq!(then("t1=2.3 t2=2.6", 2.7), (1.0, 4.0));
    // A press that ends a layer keeps it, and a quick one after it stops the loop.
    assert_eq!(then("t1=3.2", 3.3), (2.0, 3.0));
    assert_eq!(then("t1=3.5", 3.6), (2.0, 5.0));
}

#[test]
fn the_first_of_two_presses_may_end_a_round_or_wait_for_the_beat() {
    // The first take ended at 0.9 s: the press at 0.95 s was meant for it,
    // and the next one stops the loop.
    let scratch = Scratch::new("twice-late");
    let text = patch(
        "length=0.8 wet=1 dry=0",
        &[("press", "t1=0.1 t2=0.95 t3=1.2")],
    );
    let mut p = Playing::new(&scratch, &text, noise(3 * RATE));
    p.until(1.1);
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 3.0));
    p.until(1.3);
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 5.0));
    // Beats every half second: the take asked for at 0.1 s goes from 0.5 s
    // to the beat at 1.5 s, and the loop stops there.
    let scratch = Scratch::new("twice-beat");
    let mut text = patch("wet=1 dry=0", &[("press", "t1=0.1 t2=1.1 t3=1.3")]);
    text.push_str("node beat ctl.pulse rate=2\nwire beat.tick -> loop.beat\n");
    let mut p = Playing::new(&scratch, &text, noise(3 * RATE));
    p.until(1.45);
    assert_eq!(p.value("state"), 2.0, "until the beat");
    p.until(1.6);
    assert_eq!((p.value("layers"), p.value("state")), (1.0, 5.0));
    assert_eq!(p.value("loop"), 1.0);
}

#[test]
fn two_presses_on_a_held_loop_let_it_go_on_and_lay_over_it() {
    let scratch = Scratch::new("twice-held");
    let text = patch(
        "wet=1 dry=0",
        &[
            ("press", "t1=0.1 t2=1.1 t3=2.0 t4=2.2"),
            ("pause", "t1=1.7"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, noise(3 * RATE));
    p.until(1.9);
    assert_eq!(p.value("state"), 6.0);
    p.until(2.1);
    assert_eq!(p.value("state"), 3.0);
    p.until(2.3);
    assert_eq!(p.value("state"), 4.0);
}

#[test]
fn any_one_layer_goes_and_comes_back() {
    let scratch = Scratch::new("one-layer");
    let x = noise(2 * RATE);
    let text = patch(
        "length=0.1 wet=1 dry=0",
        &[
            ("record", "t1=0.1 t2=0.2 t3=0.3"),
            ("drop", "t1=0.5"),
            ("back", "t1=0.7"),
            ("clear", "t1=0.9"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(1.0);
    let [one, two, three] = [0.1, 0.2, 0.3].map(|t| &x[at(t)..at(t + 0.1)]);
    let all = sum(&sum(one, two), three);
    same(p.heard(0.4, 0.5), &all, "three layers");
    // A trigger carries 1 by itself: the first layer goes, and comes back.
    same(p.heard(0.5, 0.6), &sum(two, three), "without the first");
    same(p.heard(0.7, 0.8), &all, "with it again");
    // Taken away to the last one, the looper is empty; the layer that comes
    // back plays from its beginning.
    assert_eq!((p.value("kept"), p.value("state")), (0.0, 0.0));
    p.edit(&text.replace("t1=0.7", "t1=1.1"));
    p.until(1.4);
    assert_eq!((p.value("kept"), p.value("state")), (1.0, 3.0));
    same(p.heard(1.2, 1.3), one, "the first alone");
}

#[test]
fn how_loud_the_sound_coming_in_is_shows_and_falls() {
    let scratch = Scratch::new("level");
    let mut x = vec![0.0; RATE];
    x[at(0.1)..at(0.2)].fill(0.5);
    let mut p = Playing::new(&scratch, &patch("wet=1 dry=0", &[]), x);
    p.until(0.05);
    assert_eq!(p.value("level"), 0.0);
    p.until(0.2);
    assert!((p.value("level") - 0.5).abs() < 0.01);
    p.until(0.4);
    assert!(p.value("level") < 0.05);
}

#[test]
fn a_pause_holds_the_loop_where_it_is_and_play_goes_on_from_there() {
    let scratch = Scratch::new("pause");
    let x = noise(RATE);
    let text = patch(
        "length=0.1 wet=1 dry=0",
        &[
            ("record", "t1=0.1 t2=0.3"),
            ("pause", "t1=0.43"),
            ("play", "t1=0.6"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.5);
    assert_eq!(p.value("state"), 6.0, "held");
    assert_eq!(p.value("layers"), 2.0);
    let held = p.value("position");
    p.until(0.59);
    assert_eq!(p.value("position"), held, "a held loop does not move");
    p.until(1.0);
    assert!(
        p.heard(0.44, 0.6).iter().all(|s| *s == 0.0),
        "and is silent"
    );
    assert_eq!(p.value("state"), 3.0, "playing again");
    // It goes on from where it was held: the loop as before, later by as
    // long as it was held, which is from the end of the fade to the play.
    let both = sum(&x[at(0.1)..at(0.2)], &x[at(0.3)..at(0.4)]);
    let loop_frames = at(0.1);
    let heard = p.heard(0.62, 0.9);
    let behind = (0..loop_frames).find(|d| {
        heard.iter().enumerate().all(|(i, s)| {
            let into = (at(0.62) + i - at(0.2) + loop_frames - d) % loop_frames;
            into < SEAM || (s - both[into]).abs() < 1e-6
        })
    });
    let held_for = at(0.6) - at(0.435);
    assert!(
        behind.is_some_and(|d| d.abs_diff(held_for % loop_frames) <= 1),
        "it went on {behind:?} frames behind, not {held_for}"
    );
}

#[test]
fn a_pause_holds_a_first_take_and_stop_or_record_while_held_act_as_ever() {
    let scratch = Scratch::new("pause-take");
    let x = noise(RATE);
    // A first take from 0.1 s held at 0.15 s for a while, and played on
    // from 0.3 s to its stop at 0.35 s: what was held is not in it.
    let text = patch(
        "wet=1 dry=0",
        &[
            ("record", "t1=0.1"),
            ("pause", "t1=0.15"),
            ("play", "t1=0.3"),
            ("stop", "t1=0.35"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.2);
    assert_eq!(p.value("state"), 6.0, "held");
    assert!(
        (p.value("loop") - 0.055).abs() < 1e-4,
        "{}",
        p.value("loop")
    );
    p.until(0.5);
    assert_eq!(p.value("state"), 3.0);
    assert!(
        (p.value("loop") - 0.105).abs() < 1e-4,
        "{}",
        p.value("loop")
    );
    // The take ends within a frame of where the fade ended.
    let heard = p.heard(0.35, 0.45);
    let close = (0..3).any(|skew: usize| {
        let mut want = x[at(0.1)..at(0.155) + skew - 1].to_vec();
        want.extend_from_slice(&x[at(0.3)..at(0.35)]);
        heard[..want.len().min(heard.len())]
            .iter()
            .zip(&want)
            .skip(SEAM)
            .all(|(h, w)| (h - w).abs() < 1e-6)
    });
    assert!(close, "the take is what was played around the pause");

    // A stop while held stops the loop; a record while held lays a layer.
    let scratch = Scratch::new("pause-stop");
    let text = patch(
        "length=0.1 wet=1 dry=0",
        &[
            ("record", "t1=0.1 t2=0.6"),
            ("pause", "t1=0.25 t2=0.55"),
            ("stop", "t1=0.3"),
            ("play", "t1=0.4"),
        ],
    );
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.35);
    assert_eq!(p.value("state"), 5.0, "stopped");
    p.until(0.58);
    assert_eq!(p.value("state"), 6.0, "held again");
    p.until(0.62);
    assert_eq!(p.value("state"), 4.0, "recording a layer");
    // Play after the stop started it from its beginning, as ever.
    same(
        p.heard(0.4, 0.5),
        &x[at(0.1)..at(0.2)],
        "from its beginning",
    );
}

impl Playing {
    /// Keep layer `number` as `oj serve` keeps it: the constant of its file
    /// beside the patch.
    fn kept(&mut self, number: usize) -> String {
        let sandbox = &mut self.player.sandbox;
        let held = sandbox.sound("loop", number - 1).unwrap();
        let mut samples = Vec::new();
        while samples.len() < held.frames * held.channels {
            assert!(sandbox.read_sound(("loop", number - 1), &held, 1_000, &mut samples));
        }
        let beats = sandbox.beats("loop", number - 1);
        let bytes = oj::wav::bytes(&samples, held.channels as u16, RATE as u32).unwrap();
        keep_bytes(
            &self.path,
            &oj::wav::with_beats(bytes, beats, held.frames, RATE as u32),
        )
    }

    /// Edit, and give the engine the stored bytes the patch names now.
    fn edit_stocked(&mut self, text: &str) {
        self.edit(text);
        let mut store = oj::blobs::Store::beside(&self.path);
        assert!(self.player.stock(&mut store).is_empty());
    }
}

/// Keep a sound as a WAV file beside the patch at `path`: its constant.
fn keep(path: &std::path::Path, samples: &[f32], channels: u16, rate: u32) -> String {
    keep_bytes(path, &oj::wav::bytes(samples, channels, rate).unwrap())
}

/// Keep a file beside the patch at `path`: its constant.
fn keep_bytes(path: &std::path::Path, bytes: &[u8]) -> String {
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(path), bytes).unwrap();
    format!("blob:{}:take.wav", oj::hash::hex(&hash))
}

#[test]
fn layers_kept_as_files_are_there_again_when_the_patch_is_opened() {
    let scratch = Scratch::new("kept");
    let x = noise(RATE);
    // The second layer goes over a part of the loop only, round its end.
    let cues = [("record", "t1=0.1 t2=0.28"), ("stop", "t1=0.33")];
    let text = patch("length=0.1 wet=1 dry=0", &cues);
    let mut p = Playing::new(&scratch, &text, x.clone());
    p.until(0.6);
    let loops = p.heard(0.4, 0.5).to_vec();
    let kept = [p.kept(1), p.kept(2)];
    assert!(p.player.sandbox.sound("loop", 2).is_none());

    // Named by the patch it plays in, a layer plays on as it is.
    let named = format!("wet=1 dry=0 layer1={} layer2={}", kept[0], kept[1]);
    p.edit_stocked(&patch(&named, &[]));
    p.until(1.0);
    assert_eq!(
        p.heard(0.6, 0.7),
        p.heard(0.7, 0.8),
        "nothing was read again"
    );
    same(p.heard(0.6, 0.7), &loops, "it plays on");
    assert_eq!(p.value("kept"), 3.0);

    // Opened again, it stands still with both until someone plays it.
    let text = patch(&named, &[("press", "t1=0.2")]);
    let mut again = Playing::new(&scratch, &text, Vec::new());
    again.until(0.19);
    assert_eq!((again.value("state"), again.value("kept")), (5.0, 3.0));
    again.until(0.5);
    assert!(again.heard(0.0, 0.2).iter().all(|s| *s == 0.0));
    same(again.heard(0.2, 0.3), &loops, "as it was left");

    // A layer whose bytes are named no more goes.
    let first = format!("wet=1 dry=0 layer1={}", kept[0]);
    again.edit_stocked(&patch(&first, &[]));
    again.until(0.8);
    assert_eq!(again.value("kept"), 1.0);
    same(
        again.heard(0.6, 0.7),
        &x[at(0.1)..at(0.2)],
        "the first alone",
    );
}

#[test]
fn a_looper_says_of_which_layers_the_file_is_no_longer_what_is_there() {
    let scratch = Scratch::new("old");
    let x = noise(3 * RATE);
    let cues = [
        ("record", "t1=0.1 t2=0.2"),
        ("drop", "t1=0.6"),
        ("back", "t1=0.8"),
    ];
    let text = |sets: &str| patch(&format!("length=0.1 wet=1 dry=0 {sets}"), &cues);
    let mut p = Playing::new(&scratch, &text(""), x.clone());
    p.until(0.5);
    let kept = [p.kept(1), p.kept(2)];
    let both = format!("layer1={} layer2={}", kept[0], kept[1]);
    p.edit_stocked(&text(&both));
    p.until(0.55);
    assert_eq!(p.value("old"), 0.0);
    p.until(0.7);
    assert_eq!((p.value("kept"), p.value("old")), (2.0, 1.0));
    p.until(0.9);
    assert_eq!((p.value("kept"), p.value("old")), (3.0, 0.0));
    // Its input let go of and named again, as undo and redo of a file do.
    p.edit_stocked(&text(&format!("layer1={}", kept[0])));
    p.until(1.0);
    assert_eq!((p.value("kept"), p.value("old")), (1.0, 0.0));
    p.edit_stocked(&text(&both));
    p.until(1.1);
    assert_eq!((p.value("kept"), p.value("old")), (3.0, 0.0));

    // Opened again it reads them, which is no news; a take recorded over
    // them is, and so is a layer in the place of a file that is no sound.
    let cues = [("clear", "t1=0.4"), ("record", "t1=0.5")];
    let mut p = Playing::new(
        &scratch,
        &patch(&format!("length=0.1 {both}"), &cues),
        x.clone(),
    );
    while p.player.done() < at(0.3) {
        p.until(p.player.done() as f64 / RATE as f64 + 0.002);
        assert_eq!(p.value("old"), 0.0);
    }
    p.until(0.45);
    assert_eq!((p.value("kept"), p.value("old")), (0.0, 3.0));
    p.until(0.7);
    assert_eq!((p.value("kept"), p.value("old")), (1.0, 3.0));
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&p.path), b"no sound").unwrap();
    let files = format!(
        "layer1={} layer2=blob:{}:x.wav",
        kept[0],
        oj::hash::hex(&hash)
    );
    let cues = [("play", "t1=0.3"), ("record", "t1=0.4")];
    let mut p = Playing::new(&scratch, &patch(&files, &cues), x);
    p.until(0.35);
    assert_eq!((p.value("kept"), p.value("old")), (1.0, 0.0));
    p.until(0.7);
    assert_eq!((p.value("kept"), p.value("old")), (3.0, 2.0));
}

#[test]
fn a_loop_told_where_it_would_be_by_now_plays_on_from_there() {
    let scratch = Scratch::new("resume");
    let x = noise(at(0.1));
    let file = keep(&scratch.0.join("loop.oj"), &x, 1, RATE as u32);
    let text = patch(&format!("wet=1 dry=0 layer1={file}"), &[("stop", "t1=0.3")]);
    let mut p = Playing::new(&scratch, &text, Vec::new());
    let program = p.player.engine().program();
    let step = program.steps.iter();
    let kind = &program.kinds[step
        .clone()
        .find(|step| program.nodes[step.node as usize] == "loop")
        .unwrap()
        .kind as usize];
    let specs = p.library.specs();
    let input = specs[kind].ins.iter().position(|i| i.name == "resume");
    // Twice round and 30 ms on, given before its first block, as after a
    // crash: the layer is not read yet then.
    let trigger = oj_core::Event {
        frame: 0,
        data: [0.23f32.to_bits(), 0, 0],
    };
    assert!(p.player.give_event("loop", input.unwrap(), trigger));
    p.until(0.2);
    assert_eq!(p.value("state"), 3.0);
    assert!((p.value("resume") - 0.03).abs() < 1e-4);
    same(p.heard(0.07, 0.17), &x, "round from its beginning");
    // Stopped, it says so, and nothing brings it back.
    p.until(0.5);
    assert!(silent(p.heard(0.3, 0.5)));
    assert_eq!((p.value("state"), p.value("resume")), (5.0, -1.0));
}

#[test]
fn a_file_is_a_layer_as_long_as_the_loop() {
    let scratch = Scratch::new("files");
    let x = noise(RATE);
    let path = scratch.0.join("loop.oj");
    // Alone, a file is the loop, at the rate it is played at.
    let half = at(0.05);
    let slow: Vec<f32> = (0..2_205).map(|i| (i as f32 * 0.02).sin() * 0.5).collect();
    let file = keep(&path, &slow, 1, 22_050);
    let text = patch(&format!("wet=1 dry=0 layer1={file}"), &[("play", "t1=0.1")]);
    let mut p = Playing::new(&scratch, &text, Vec::new());
    p.until(0.4);
    assert!((p.value("loop") - 0.1).abs() < 1e-4);
    let step = 22_050.0 / RATE as f32;
    for (i, s) in p.heard(0.1, 0.19).iter().enumerate().skip(SEAM) {
        let want = (i as f32 * step * 0.02).sin() * 0.5;
        assert!((s - want).abs() < 1e-3, "frame {i}: {s} != {want}");
    }

    // Over a loop, one of half its length goes round twice, one that fits
    // no whole number of times plays once, and a longer one is cut.
    let cues = [("record", "t1=0.1"), ("stop", "t1=0.2")];
    for (frames, want) in [
        (half, [&x[..half], &x[..half]].concat()),
        (at(0.03), {
            // 3.3 times: three rounds would be a tenth too long.
            let mut once = x[..at(0.03)].to_vec();
            once.resize(at(0.1), 0.0);
            once
        }),
        (at(0.25), x[..at(0.1)].to_vec()),
    ] {
        let file = keep(&path, &x[..frames], 1, RATE as u32);
        let mut p = Playing::new(&scratch, &patch("wet=1 dry=0", &cues), x.clone());
        p.until(0.3);
        p.edit_stocked(&patch(&format!("wet=1 dry=0 layer2={file}"), &[]));
        p.until(0.6);
        assert_eq!((p.value("kept"), p.value("state")), (3.0, 3.0));
        let all = sum(&x[at(0.1)..at(0.2)], &want);
        // Where the short one ends, the loop fades.
        same(p.heard(0.4, 0.43), &all[..at(0.03)], "over the loop");
        same(p.heard(0.43, 0.5), &all[at(0.03)..], "over the rest");
    }

    // What is no sound changes nothing.
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), b"no sound").unwrap();
    let text = format!("wet=1 dry=0 layer1=blob:{}", oj::hash::hex(&hash));
    let mut p = Playing::new(&scratch, &patch(&text, &[]), Vec::new());
    p.until(0.1);
    assert_eq!((p.value("kept"), p.value("state")), (0.0, 0.0));
}

#[test]
fn a_loop_plays_on_when_its_looper_goes_into_a_group_and_comes_out_again() {
    let scratch = Scratch::new("grouped");
    let looper = "node loop audio.looper length=0.1 wet=1 dry=0\n";
    for (file, text) in [
        (
            "kind.oj",
            "kind test.box\nin heard stream audio -> loop.audio\nin record event trigger -> loop.record\n\
             out sound stream audio <- loop.audio\n",
        ),
        ("patch.oj", looper),
        ("README.md", "A test kind.\n"),
    ] {
        let path = scratch.0.join("kinds/test.box").join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let loose = patch("length=0.1 wet=1 dry=0", &[("record", "t1=0.1")]);
    let grouped = "node mic audio.in\nnode box test.box\nnode out audio.out\n\
                   wire mic.audio -> box.heard\nwire box.sound -> out.audio\n\
                   node record test.cues t1=0.1\nwire record.cue -> box.record\n";
    let x = noise(RATE);
    let mut p = Playing::new(&scratch, &loose, x.clone());
    p.until(0.25);
    p.edit(grouped);
    p.until(0.45);
    p.edit(&loose);
    p.until(0.6);
    // Not even the block of the change differs.
    let take = &x[at(0.1)..at(0.2)];
    for round in [0.2, 0.3, 0.4, 0.5] {
        same(p.heard(round, round + 0.1), take, "the take");
    }
    assert_eq!(p.value("layers"), 1.0);
}

#[test]
fn a_loop_that_waits_begins_with_the_transport_when_the_patch_is_opened() {
    let scratch = Scratch::new("waits");
    let x = noise(at(0.1));
    let file = keep(&scratch.0.join("loop.oj"), &x, 1, RATE as u32);
    let looper = |waits: u32| {
        let looper = format!("wet=1 dry=0 layer1={file} waits={waits}");
        let mut text = patch(&looper, &[]);
        text.push_str("node t ctl.transport bpm=240 autoplay=0\n");
        text + "node tplay test.cues t1=0.2\nwire tplay.cue -> t.play\n"
    };
    let mut p = Playing::new(&scratch, &looper(1), Vec::new());
    p.until(0.19);
    assert_eq!(p.value("state"), 6.0, "held for the transport");
    p.until(0.5);
    assert_eq!(p.value("state"), 3.0);
    assert!(p.heard(0.0, 0.2).iter().all(|s| *s == 0.0));
    same(p.heard(0.2, 0.3), &x, "from its beginning");
    same(p.heard(0.3, 0.4), &x, "and round");
    // One that was stopped stays stopped.
    let mut p = Playing::new(&scratch, &looper(0), Vec::new());
    p.until(0.5);
    assert_eq!(p.value("state"), 5.0);
    assert!(p.heard(0.0, 0.5).iter().all(|s| *s == 0.0));
}
