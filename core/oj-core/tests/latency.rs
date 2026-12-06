//! Latency compensation: a node whose sound comes out late makes the engine
//! delay the paths beside it, so that what meets again lines up.

use oj_core::{compile, parse_kind, Engine, Event, Io, Kinds, Patch, Runner, Step, AUDIO};
use std::collections::HashMap;

fn kinds() -> Kinds {
    [
        // Frame numbers from 1, so a sample says when it was made.
        "kind count\nout audio stream",
        // Late by its manifest: it plays its input 100 frames later.
        "kind late\nlatency 100\nin audio stream\nout audio stream",
        // Late by what its host says once it runs, as a plugin is.
        "kind later\nin audio stream\nout audio stream",
        "kind mix\nin a stream\nin b stream\nout audio stream",
        "kind out\nin audio stream",
        "kind ticks\nout hits event trigger",
        // As many hits as a block's list holds, at its first frame, for as
        // many blocks as the runner says.
        "kind burst\nout hits event trigger",
        "kind rec\nin audio stream\nin hits event trigger",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// Runs the test kinds. Each delaying node keeps its own line.
#[derive(Default)]
struct Native {
    kinds: Vec<String>,
    nodes: Vec<String>,
    now: u64,
    later: usize,
    lines: HashMap<u32, Vec<f32>>,
    heard: HashMap<String, Vec<f32>>,
    hits: Vec<(String, u64)>,
    bursts: usize,
}

impl Native {
    fn delay(&mut self, step: &Step, io: &mut Io<'_>, frames: usize) {
        let input: Vec<f32> = io.stream(&step.ins[0]).to_vec();
        let line = self
            .lines
            .entry(step.node)
            .or_insert_with(|| vec![0.0; frames]);
        let mut out = Vec::with_capacity(input.len());
        for sample in input {
            line.push(sample);
            out.push(line.remove(0));
        }
        io.stream_out(step.outs[0]).copy_from_slice(&out);
    }
}

impl Runner for Native {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        let node = self.nodes[step.node as usize].clone();
        match self.kinds[step.kind as usize].as_str() {
            "count" => {
                let now = self.now;
                for (i, s) in io.stream_out(step.outs[0]).iter_mut().enumerate() {
                    *s = (now + i as u64 + 1) as f32;
                }
            }
            "late" => self.delay(step, io, 100),
            "later" => {
                let frames = self.later;
                self.delay(step, io, frames)
            }
            "mix" => {
                let a: Vec<f32> = io.stream(&step.ins[0]).to_vec();
                let b: Vec<f32> = io.stream(&step.ins[1]).to_vec();
                for (i, o) in io.stream_out(step.outs[0]).iter_mut().enumerate() {
                    *o = a[i] - b[i];
                }
            }
            "out" => {
                let heard = io.stream(&step.ins[0]).to_vec();
                self.heard.entry(node).or_default().extend(heard);
            }
            "ticks" => {
                // One hit every 50 frames, at frame 50, 100, 150 ...
                for i in 0..io.frames as u64 {
                    let at = self.now + i;
                    if at.is_multiple_of(50) && at > 0 {
                        io.emit(
                            step.outs[0],
                            Event {
                                frame: i as u32,
                                data: [1.0f32.to_bits(), 0, 0],
                            },
                        );
                    }
                }
            }
            "burst" => {
                if self.bursts > 0 {
                    self.bursts -= 1;
                    for _ in 0..oj_core::EVENTS_PER_BLOCK {
                        io.emit(
                            step.outs[0],
                            Event {
                                frame: 0,
                                data: [1.0f32.to_bits(), 0, 0],
                            },
                        );
                    }
                }
            }
            "rec" => {
                let now = self.now;
                for event in io.events(&step.ins[1]) {
                    self.hits.push((node.clone(), now + event.frame as u64));
                }
                let heard = io.stream(&step.ins[0]).to_vec();
                self.heard.entry(node).or_default().extend(heard);
            }
            other => panic!("no such test kind: {other}"),
        }
    }
}

fn start(text: &str) -> (Engine, Native) {
    let program = compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let runner = Native {
        kinds: program.kinds.clone(),
        nodes: program.nodes.clone(),
        ..Native::default()
    };
    (Engine::new(program, 48_000.0, 64), runner)
}

/// Run blocks of these lengths, one after another.
fn play(engine: &mut Engine, runner: &mut Native, blocks: &[usize]) {
    for &frames in blocks {
        engine.block(runner, frames);
        runner.now += frames as u64;
    }
}

/// What a node heard: the counted frames, `late` frames behind, with
/// silence before them.
fn behind(late: u64, frames: usize) -> Vec<f32> {
    (0..frames as u64)
        .map(|i| if i < late { 0.0 } else { (i - late + 1) as f32 })
        .collect()
}

const SPLIT: &str = "node src count\nnode fx late\nnode mx mix\nnode o out\n\
     wire src.audio -> fx.audio\nwire fx.audio -> mx.a\nwire src.audio -> mx.b\nwire mx.audio -> o.audio";

#[test]
fn a_dry_path_beside_a_late_one_is_delayed_to_match() {
    let (mut engine, mut runner) = start(SPLIT);
    // Blocks of odd lengths, so the delay crosses their edges every way.
    let blocks = [64, 13, 64, 1, 64, 37, 64, 64];
    play(&mut engine, &mut runner, &blocks);
    // The mix takes the dry path from the late one: lined up, they cancel
    // to the sample.
    let heard = &runner.heard["o"];
    assert_eq!(heard.len(), blocks.iter().sum::<usize>());
    assert!(heard.iter().all(|s| *s == 0.0), "{heard:?}");
    assert_eq!(engine.latency(), 100);
    let node = |id: &str| engine.program().nodes.iter().position(|n| n == id).unwrap() as u32;
    assert_eq!(engine.delays(), vec![(node("mx"), 1, 100)]);
}

#[test]
fn without_a_latency_line_the_paths_do_not_meet() {
    // The same patch, with a kind that is late without saying so: what the
    // compensation fixes in the test above is really there.
    let (mut engine, mut runner) = start(&SPLIT.replace("late", "later"));
    runner.later = 100;
    play(&mut engine, &mut runner, &[64, 64, 64]);
    assert!(runner.heard["o"].iter().any(|s| *s != 0.0));
    assert_eq!(engine.latency(), 0);
}

#[test]
fn a_latency_a_host_reports_while_playing_lines_the_paths_up_from_then_on() {
    let (mut engine, mut runner) = start(&SPLIT.replace("late", "later"));
    runner.later = 37;
    play(&mut engine, &mut runner, &[64]);
    let fx = engine
        .program()
        .nodes
        .iter()
        .position(|n| n == "fx")
        .unwrap() as u32;
    assert!(engine.set_latency(fx, 37));
    assert!(
        !engine.set_latency(fx, 37),
        "the same latency again changes nothing"
    );
    assert_eq!(engine.latency_of(fx), 37);
    play(&mut engine, &mut runner, &[64, 64, 5, 64, 64]);
    let heard = &runner.heard["o"];
    // Once the dry path's delay has filled, the two cancel exactly.
    assert!(heard[64 + 37..].iter().all(|s| *s == 0.0), "{heard:?}");
    // Back to no latency: no delay is left.
    runner.later = 0;
    runner.lines.clear();
    engine.set_latency(fx, 0);
    assert!(engine.delays().is_empty());
}

#[test]
fn every_end_of_a_path_lines_up_with_the_latest() {
    let (mut engine, mut runner) = start(
        "node src count\nnode fx late\nnode wet out\nnode dry out\n\
         wire src.audio -> fx.audio\nwire fx.audio -> wet.audio\nwire src.audio -> dry.audio",
    );
    play(&mut engine, &mut runner, &[64, 64, 64, 10]);
    assert_eq!(runner.heard["wet"], behind(100, 202));
    assert_eq!(runner.heard["dry"], behind(100, 202));
    assert_eq!(engine.latency(), 100);
}

#[test]
fn events_beside_a_late_path_come_late_by_as_much() {
    let (mut engine, mut runner) = start(
        "node src count\nnode fx late\nnode t ticks\nnode r rec\n\
         wire src.audio -> fx.audio\nwire fx.audio -> r.audio\nwire t.hits -> r.hits",
    );
    play(&mut engine, &mut runner, &[64, 64, 64, 64, 64]);
    let at: Vec<u64> = runner.hits.iter().map(|(_, at)| *at).collect();
    // Hits are made at 50, 100, 150 ... and reach the recorder 100 frames
    // later, with the sound they were made beside.
    assert_eq!(at, vec![150, 200, 250, 300]);
    assert_eq!(runner.heard["r"], behind(100, 320));
}

#[test]
fn running_one_node_at_a_time_lines_up_the_same() {
    let (mut engine, mut runner) = start(SPLIT);
    for _ in 0..6 {
        engine.begin(AUDIO, 64);
        for index in 0.. {
            // A page's runner may run a node more than once: the delay is
            // filled only the first time.
            let ran = engine.step(AUDIO, index, 64, |step, io| runner.run(step, io));
            if ran.is_none() {
                break;
            }
        }
        runner.now += 64;
    }
    let heard = &runner.heard["o"];
    assert_eq!(heard.len(), 6 * 64);
    assert!(heard.iter().all(|s| *s == 0.0), "{heard:?}");
}

#[test]
fn an_edited_patch_keeps_what_a_host_said_of_a_node() {
    let text = SPLIT.replace("late", "later");
    let (mut engine, mut runner) = start(&text);
    runner.later = 20;
    let fx = engine
        .program()
        .nodes
        .iter()
        .position(|n| n == "fx")
        .unwrap() as u32;
    engine.set_latency(fx, 20);
    play(&mut engine, &mut runner, &[64, 64]);
    // The same patch with a node more: the delay is still there.
    let program = compile(
        &Patch::parse(&format!("{text}\nnode extra out")).unwrap(),
        &kinds(),
    )
    .unwrap();
    let mut next = Engine::new(program, 48_000.0, 64);
    next.carry(&engine);
    assert_eq!(next.latency(), 20);
    let fx = next.program().nodes.iter().position(|n| n == "fx").unwrap() as u32;
    assert_eq!(next.latency_of(fx), 20);
    runner.kinds = next.program().kinds.clone();
    runner.nodes = next.program().nodes.clone();
    play(&mut next, &mut runner, &[64, 64]);
    // From the first frame after the edit: the delay kept what it held.
    assert!(runner.heard["o"][128..].iter().all(|s| *s == 0.0));
}

#[test]
fn a_latency_line_is_checked() {
    assert_eq!(parse_kind("kind k\nlatency 64").unwrap().latency, 64);
    for bad in [
        "kind k\nlatency",
        "kind k\nlatency -1",
        "kind k\nlatency 1.5",
        "kind k\nlatency 999999999",
    ] {
        assert!(parse_kind(bad).is_err(), "{bad}");
    }
    // A kind made of a patch is as late as the nodes inside: it cannot
    // say so itself, where the engine would never hear it.
    let made = "kind k\nin audio stream -> f.audio\nout audio stream <- f.audio";
    assert!(parse_kind(made).is_ok());
    let said = parse_kind(&format!("{made}\nlatency 64")).unwrap_err();
    assert!(
        said.iter().any(|e| e.to_string().contains("latency")),
        "{said:?}"
    );
}

/// Compile `text` and carry what `engine` holds over to it, as an edit of
/// a served patch does, and point the runner at the new program.
fn edit(engine: &Engine, runner: &mut Native, text: &str) -> Engine {
    let program = compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let mut next = Engine::new(program, 48_000.0, 64);
    next.carry(engine);
    assert_eq!(
        next.program().nodes,
        runner.nodes,
        "the edit adds a node at the end, so the runner's lines stay keyed right"
    );
    runner.kinds = next.program().kinds.clone();
    next
}

#[test]
fn an_unrelated_edit_keeps_the_sound_a_delay_holds() {
    let (mut engine, mut runner) = start(SPLIT);
    play(&mut engine, &mut runner, &[64, 64, 13]);
    // A node more, after the others: the dry path's delay is the same one.
    runner.nodes.push("zz".into());
    let mut next = edit(&engine, &mut runner, &format!("{SPLIT}\nnode zz out"));
    assert_eq!(next.delays(), engine.delays());
    play(&mut next, &mut runner, &[64, 64, 37, 64]);
    // The dry path goes on from the samples it held: the two still cancel
    // to the sample across the edit.
    let heard = &runner.heard["o"];
    assert!(heard.iter().all(|s| *s == 0.0), "{heard:?}");
}

#[test]
fn an_unrelated_edit_keeps_the_events_a_delay_holds() {
    let text = "node src count\nnode fx late\nnode t ticks\nnode r rec\n\
         wire src.audio -> fx.audio\nwire fx.audio -> r.audio\nwire t.hits -> r.hits";
    let (mut engine, mut runner) = start(text);
    // The hits made at 50 and 100 are still on their way at frame 128.
    play(&mut engine, &mut runner, &[64, 64]);
    runner.nodes.push("zz".into());
    let mut next = edit(&engine, &mut runner, &format!("{text}\nnode zz out"));
    play(&mut next, &mut runner, &[64, 64, 64]);
    let at: Vec<u64> = runner.hits.iter().map(|(_, at)| *at).collect();
    assert_eq!(at, vec![150, 200, 250, 300]);
    assert_eq!(runner.heard["r"], behind(100, 320));
}

/// The recorder `r` beside the late `fx`, with hits from a node `b` of
/// kind `hits`.
fn beside_late(hits: &str, fx: &str) -> String {
    format!(
        "node src count\nnode fx {fx}\nnode b {hits}\nnode r rec\n\
         wire src.audio -> fx.audio\nwire fx.audio -> r.audio\nwire b.hits -> r.hits"
    )
}

#[test]
fn delayed_events_a_block_has_no_room_for_come_in_the_next() {
    let (mut engine, mut runner) = start(&beside_late("burst", "late"));
    // Two blocks of one frame each make a full list of hits, which come
    // due in the same later block: it gives as many as it has room for,
    // and the next block the rest, on its first frame.
    runner.bursts = 2;
    play(&mut engine, &mut runner, &[1, 1, 64, 64, 64]);
    let at: Vec<u64> = runner.hits.iter().map(|(_, at)| *at).collect();
    let room = oj_core::EVENTS_PER_BLOCK;
    assert_eq!(at.len(), 2 * room, "no hit is lost");
    assert!(at[..room].iter().all(|at| *at == 100));
    assert!(at[room..].iter().all(|at| *at == 130), "{:?}", &at[room..]);
}

#[test]
fn hits_that_leave_in_a_block_make_room_for_those_that_come_in_it() {
    let (mut engine, mut runner) = start(&beside_late("burst", "late"));
    // Seventeen blocks of six frames, each with a full list: the first
    // sixteen fill what a delay holds just as the first of them come due.
    runner.bursts = 17;
    let mut blocks = vec![6; 17];
    blocks.extend([64; 30]);
    play(&mut engine, &mut runner, &blocks);
    assert_eq!(runner.hits.len(), 17 * oj_core::EVENTS_PER_BLOCK);
}

#[test]
fn events_on_their_way_are_given_when_a_latency_changes() {
    let (mut engine, mut runner) = start(&beside_late("ticks", "later"));
    let fx = engine
        .program()
        .nodes
        .iter()
        .position(|n| n == "fx")
        .unwrap() as u32;
    engine.set_latency(fx, 100);
    // The hits made at 50 and 100 are on their way, due at 150 and 200.
    play(&mut engine, &mut runner, &[64, 64]);
    assert!(runner.hits.is_empty());
    // A shorter latency: those come when they were due, the new ones
    // sooner.
    engine.set_latency(fx, 50);
    play(&mut engine, &mut runner, &[64, 64, 64]);
    let at: Vec<u64> = runner.hits.iter().map(|(_, at)| *at).collect();
    assert_eq!(at, vec![150, 200, 200, 250, 300]);
}

/// The hits a `beside_late` patch gives when its late node is 100 frames
/// late for two blocks, then `after` frames late for three.
fn hits_when_a_latency_goes_from_100_to(after: u32) -> Vec<u64> {
    let (mut engine, mut runner) = start(&beside_late("ticks", "later"));
    let fx = engine
        .program()
        .nodes
        .iter()
        .position(|n| n == "fx")
        .unwrap() as u32;
    engine.set_latency(fx, 100);
    play(&mut engine, &mut runner, &[64, 64]);
    assert!(runner.hits.is_empty());
    engine.set_latency(fx, after);
    play(&mut engine, &mut runner, &[64, 64, 64]);
    runner.hits.iter().map(|(_, at)| *at).collect()
}

#[test]
fn events_on_their_way_and_new_ones_are_given_in_the_order_they_are_due() {
    // Those on their way are due at 150 and 200; the new ones, 1 frame
    // late, at 151, 201, 251 and 301.
    assert_eq!(
        hits_when_a_latency_goes_from_100_to(1),
        vec![150, 151, 200, 201, 251, 301]
    );
}

#[test]
fn events_on_their_way_are_given_when_a_latency_goes_to_nothing() {
    // The new ones come at once, at 150, 200, 250 and 300.
    assert_eq!(
        hits_when_a_latency_goes_from_100_to(0),
        vec![150, 150, 200, 200, 250, 300]
    );
}

#[test]
fn events_on_their_way_are_given_when_an_edit_takes_the_latency_away() {
    let (mut engine, mut runner) = start(&beside_late("ticks", "late"));
    play(&mut engine, &mut runner, &[64, 64]);
    assert!(runner.hits.is_empty());
    // The late node becomes one that is on time: the new program reads the
    // hits with no delay, and those at 50 and 100 are still due.
    let mut next = edit(&engine, &mut runner, &beside_late("ticks", "later"));
    play(&mut next, &mut runner, &[64, 64, 64]);
    let at: Vec<u64> = runner.hits.iter().map(|(_, at)| *at).collect();
    assert_eq!(at, vec![150, 150, 200, 200, 250, 300]);
}

#[test]
fn a_delay_switched_to_another_node_does_not_keep_the_first_ones_sound() {
    // `u` and one of `b` and `c` are read by nobody: the compiler gives
    // their buffers to others, so a buffer is not who made it.
    let patch = |from: &str| {
        format!(
            "node src count\nnode fx late\nnode u count\nnode b count\nnode c count\nnode mx mix\nnode o out\n\
             wire src.audio -> fx.audio\nwire fx.audio -> mx.a\nwire {from}.audio -> mx.b\nwire mx.audio -> o.audio"
        )
    };
    let (mut engine, mut runner) = start(&patch("b"));
    play(&mut engine, &mut runner, &[64, 64]);
    // Lined up, the late path and the delayed one cancel.
    assert!(runner.heard["o"][100..].iter().all(|s| *s == 0.0));
    // Now `c` is read late: its delay starts from silence, not from what
    // the delay of `b` held, so for 100 frames only the late path sounds.
    let mut next = edit(&engine, &mut runner, &patch("c"));
    play(&mut next, &mut runner, &[64, 64, 64]);
    let after = &runner.heard["o"][128..228];
    assert!(after.iter().all(|s| *s != 0.0), "{after:?}");
}
