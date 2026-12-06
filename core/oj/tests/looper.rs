//! `audio.looper`, played block by block as `oj serve` plays it, hearing a
//! sound put in by hand. Its numbers are those of the old `builtin.looper`
//! tests where they say the same thing: a take plays back as it was
//! played, a layer is not heard twice while it records, layers sum in
//! step, and undo and clear take away what they say.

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
        let outs = ["audio", "state", "layers", "position", "loop"];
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

/// Each sample of `got` is that of `want` to within 1e-6, as the old tests
/// held them.
#[track_caller]
fn same(got: &[f32], want: &[f32], what: &str) {
    assert_eq!(got.len(), want.len(), "{what}");
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        assert!((g - w).abs() < 1e-6, "{what}: frame {i}: {g} != {w}");
    }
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
    assert!(p.heard(0.8, 1.0).iter().all(|s| *s == 0.0));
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
    assert!(p.heard(0.6, 0.7).iter().all(|s| *s == 0.0));
    same(p.heard(0.7, 0.85), take, "played again");
    assert_eq!(p.value("state"), 3.0);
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
    same(
        p.heard(0.5, 0.6),
        &sum(first, &second),
        "a layer from the middle",
    );
    // The third started at the top at 0.6 s and was stopped half way: it
    // holds the first half of the loop.
    let both = sum(first, &second);
    let mut third = x[at(0.6)..at(0.65)].to_vec();
    third.resize(at(0.1), 0.0);
    same(p.heard(0.7, 0.8), &sum(&both, &third), "half a layer");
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
    for (i, (h, w)) in heard.iter().zip(take).enumerate() {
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
    let take = &x[2 * at(0.1)..2 * at(0.2)];
    same(
        &rendered.samples[2 * at(0.2)..2 * at(0.3)],
        take,
        "both sides",
    );
    same(
        &rendered.samples[2 * at(0.4)..2 * at(0.5)],
        take,
        "and again",
    );
}
