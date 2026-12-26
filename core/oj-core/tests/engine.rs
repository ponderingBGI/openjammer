//! The compiler and the executor together, with kinds written as plain Rust.

use oj_core::{
    compile, parse_kind, Blob, Const, Engine, Event, Fail, Failed, Io, KindSpec, Kinds, Patch,
    Program, Runner, Slot, Step, AUDIO, EVENTS_PER_BLOCK, MAIN, SILENCE,
};

fn kinds() -> Kinds {
    [
        "kind const\nin value value default=1 min=0 max=10\nout audio stream",
        "kind gain\nin audio stream\nin gain value default=1 min=0 max=4\nout audio stream",
        "kind mix\nin a stream\nin b stream\nout audio stream",
        "kind meter\nin audio stream\nout level value",
        "kind out\nin audio stream",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// Runs the test kinds and records what reaches `out`.
struct Native {
    kinds: Vec<String>,
    heard: Vec<f32>,
}

impl Runner for Native {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        match self.kinds[step.kind as usize].as_str() {
            "const" => {
                let v = io.value(&step.ins[0]);
                io.stream_out(step.outs[0]).fill(v);
            }
            "gain" => {
                let g = io.value(&step.ins[1]);
                let input: Vec<f32> = io.stream(&step.ins[0]).to_vec();
                for (o, i) in io.stream_out(step.outs[0]).iter_mut().zip(input) {
                    *o = i * g;
                }
            }
            "mix" => {
                let a: Vec<f32> = io.stream(&step.ins[0]).to_vec();
                let b: Vec<f32> = io.stream(&step.ins[1]).to_vec();
                for (i, o) in io.stream_out(step.outs[0]).iter_mut().enumerate() {
                    *o = a[i] + b[i];
                }
            }
            "meter" => {
                let peak = io
                    .stream(&step.ins[0])
                    .iter()
                    .fold(0f32, |m, s| m.max(s.abs()));
                io.set_value(step.outs[0], peak);
            }
            "out" => self.heard.extend_from_slice(io.stream(&step.ins[0])),
            other => panic!("no such test kind: {other}"),
        }
    }
}

fn run(text: &str, frames: usize) -> Vec<f32> {
    let program = compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let mut runner = Native {
        kinds: program.kinds.clone(),
        heard: Vec::new(),
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.block(&mut runner, frames);
    runner.heard
}

fn errors(text: &str) -> Vec<String> {
    let patch = Patch::parse(text).unwrap();
    compile(&patch, &kinds())
        .unwrap_err()
        .iter()
        .map(ToString::to_string)
        .collect()
}

#[test]
fn a_set_value_reaches_the_node() {
    let heard = run("node c const value=3\nnode g gain gain=0.5\nnode o out\nwire c.audio -> g.audio\nwire g.audio -> o.audio", 8);
    assert_eq!(heard, [1.5; 8]);
}

#[test]
fn an_unwired_input_uses_its_default_and_an_unwired_stream_is_silent() {
    assert_eq!(
        run("node c const\nnode o out\nwire c.audio -> o.audio", 4),
        [1.0; 4]
    );
    assert_eq!(
        run("node g gain\nnode o out\nwire g.audio -> o.audio", 4),
        [0.0; 4]
    );
}

#[test]
fn a_value_output_drives_a_value_input() {
    // The meter turns a stream into a number, and that number is a gain.
    let text = "node loud const value=2\nnode m meter\nnode c const\nnode g gain\nnode o out\n\
                wire loud.audio -> m.audio\nwire m.level -> g.gain\nwire c.audio -> g.audio\nwire g.audio -> o.audio";
    assert_eq!(run(text, 4), [2.0; 4]);
}

#[test]
fn a_wired_value_is_clamped_to_the_input_range() {
    // The meter reads 9, but gain accepts at most 4.
    let text = "node loud const value=9\nnode m meter\nnode c const\nnode g gain\nnode o out\n\
                wire loud.audio -> m.audio\nwire m.level -> g.gain\nwire c.audio -> g.audio\nwire g.audio -> o.audio";
    assert_eq!(run(text, 4), [4.0; 4]);
}

#[test]
fn nodes_run_after_their_sources_whatever_the_file_order() {
    let heard = run("node o out\nnode g gain gain=2\nnode c const\nwire g.audio -> o.audio\nwire c.audio -> g.audio", 4);
    assert_eq!(heard, [2.0; 4]);
}

#[test]
fn a_long_chain_reuses_two_buffers() {
    let mut text = String::from("node c const\n");
    let mut last = "c".to_string();
    for i in 0..500 {
        text.push_str(&format!(
            "node g{i} gain\nwire {last}.audio -> g{i}.audio\n"
        ));
        last = format!("g{i}");
    }
    let program = compile(&Patch::parse(&text).unwrap(), &kinds()).unwrap();
    assert_eq!(program.steps.len(), 501);
    assert_eq!(
        program.streams, 3,
        "silence plus two buffers that alternate"
    );
    for step in &program.steps {
        for out in &step.outs {
            assert_ne!(
                *out,
                Slot::Stream(SILENCE),
                "nothing may write the silent buffer"
            );
            assert!(
                step.ins.iter().all(|i| i.slot != *out),
                "an output never shares its input's buffer"
            );
        }
    }
}

#[test]
fn each_step_names_the_node_each_input_is_wired_from_when_buffers_are_used_again() {
    let text = "node c const\nnode a gain\nnode b gain\nnode o out\n\
                wire c.audio -> a.audio\nwire a.audio -> b.audio\nwire b.audio -> o.audio";
    let program = compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let at = |id: &str| program.nodes.iter().position(|n| n == id).unwrap() as u32;
    let step = |id: &str| program.steps.iter().find(|s| s.node == at(id)).unwrap();
    // `b` writes the buffer `c` wrote, once `a` read it.
    assert_eq!(step("b").outs[0], step("c").outs[0]);
    assert_eq!(step("o").from, [Some(at("b"))]);
    assert_eq!(step("b").from[0], Some(at("a")));
    assert_eq!(step("a").from[0], Some(at("c")));
    assert_eq!(step("b").from[1], None);
}

#[test]
fn fan_out_keeps_a_buffer_alive_until_its_last_reader() {
    let text = "node c const value=1\nnode a gain gain=2\nnode b gain gain=3\nnode m mix\nnode o out\n\
                wire c.audio -> a.audio\nwire c.audio -> b.audio\nwire a.audio -> m.a\nwire b.audio -> m.b\nwire m.audio -> o.audio";
    assert_eq!(run(text, 4), [5.0; 4]);
}

#[test]
fn every_problem_is_reported_with_its_node_and_port() {
    let found = errors(
        "node a nope\nnode g gain gain=9 audio=1 pan=0\nnode m meter\nnode o out\n\
         wire g.audio -> m.audio\nwire m.level -> o.audio\nwire g.left -> o.right",
    );
    let expect = [
        "node 'a': unknown kind 'nope'",
        "node 'g': gain=9 is outside 0..4",
        "node 'g': input 'audio' is a stream and cannot be set",
        "node 'g': kind 'gain' has no input 'pan' (it has: audio, gain)",
        "wire m.level -> o.audio: a value output cannot feed a stream input (put a converter node between them)",
        "wire g.left -> o.right: kind 'gain' has no output 'left' (it has: audio)",
        "wire g.left -> o.right: kind 'out' has no input 'right' (it has: audio)",
    ];
    assert_eq!(found, expect);
}

#[test]
fn a_feedback_loop_is_named() {
    let found = errors(
        "node one gain\nnode two gain\nnode three gain\nnode aside gain\n\
        wire one.audio -> two.audio\nwire two.audio -> three.audio\nwire three.audio -> one.audio",
    );
    assert_eq!(found.len(), 1);
    let named = found[0]
        .strip_prefix("feedback loop through: ")
        .unwrap_or_else(|| panic!("{}", found[0]));
    let cycle = named.split(" (").next().unwrap();
    let mut nodes: Vec<&str> = cycle.split(" -> ").collect();
    nodes.sort_unstable();
    assert_eq!(nodes, ["one", "three", "two"], "{}", found[0]);
}

#[test]
fn manifests_reject_what_they_do_not_understand() {
    for bad in [
        "in audio stream",
        "kind a\nkind b",
        "kind a\nin x flow",
        "kind a\nin x value colour=red",
        "kind a\nin x value default=5 max=1",
        "kind a\nin x stream default=1",
        "kind a\nin x value\nin x value",
        "kind a\nin a-b value\nin A_b value",
        "kind a\nin a.b value",
        "kind a\nin note event",
    ] {
        assert!(parse_kind(bad).is_err(), "should be rejected: {bad:?}");
    }
}

fn event_kinds() -> Kinds {
    [
        "kind beat\nout tick event trigger",
        "kind keys\nin step event trigger\nout notes event note",
        "kind count\nin notes event note\nout seen value",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// `beat` emits triggers at the frames it is given, in that order. `keys`
/// passes each one on as a note. `count` records what arrives.
struct Events {
    kinds: Vec<String>,
    frames: Vec<u32>,
    arrived: Vec<Event>,
    accepted: usize,
}

impl Runner for Events {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        match self.kinds[step.kind as usize].as_str() {
            "beat" => {
                for &frame in &self.frames {
                    let event = Event {
                        frame,
                        data: [frame, 0, 0],
                    };
                    self.accepted += io.emit(step.outs[0], event) as usize;
                }
            }
            "keys" => {
                let heard: Vec<Event> = io.events(&step.ins[0]).to_vec();
                for event in heard {
                    io.emit(step.outs[0], event);
                }
            }
            "count" => {
                self.arrived = io.events(&step.ins[0]).to_vec();
                io.set_value(step.outs[0], self.arrived.len() as f32);
            }
            other => panic!("no such test kind: {other}"),
        }
    }
}

const CHAIN: &str = "node b beat\nnode k keys\nnode c count\n\
                     wire b.tick -> k.step\nwire k.notes -> c.notes";

fn run_events(text: &str, frames: Vec<u32>, blocks: usize) -> Events {
    let program = compile(&Patch::parse(text).unwrap(), &event_kinds()).unwrap();
    let mut runner = Events {
        kinds: program.kinds.clone(),
        frames,
        arrived: Vec::new(),
        accepted: 0,
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    for _ in 0..blocks {
        engine.block(&mut runner, 64);
    }
    runner
}

#[test]
fn events_arrive_in_frame_order_inside_the_block() {
    // Emitted out of order, one of them past the end of the block.
    let ran = run_events(CHAIN, vec![40, 3, 900, 3, 17], 1);
    let frames: Vec<u32> = ran.arrived.iter().map(|e| e.frame).collect();
    assert_eq!(frames, [3, 3, 17, 40, 63]);
    // The late one kept its payload when its frame was moved.
    assert_eq!(ran.arrived[4].data[0], 900);
}

#[test]
fn an_event_list_starts_every_block_empty() {
    let ran = run_events(CHAIN, vec![5], 3);
    assert_eq!(ran.arrived.len(), 1, "events do not pile up across blocks");
}

#[test]
fn an_unwired_event_input_is_empty_and_a_full_list_drops_the_rest() {
    let ran = run_events("node c count", vec![], 1);
    assert!(ran.arrived.is_empty());
    let ran = run_events(CHAIN, (0..100).collect(), 1);
    assert_eq!(ran.accepted, EVENTS_PER_BLOCK);
    assert_eq!(ran.arrived.len(), EVENTS_PER_BLOCK);
}

#[test]
fn a_wire_joins_only_ports_of_the_same_flow_and_type() {
    let errors = |text: &str| -> Vec<String> {
        compile(&Patch::parse(text).unwrap(), &event_kinds())
            .unwrap_err()
            .iter()
            .map(ToString::to_string)
            .collect()
    };
    let wrong_type = errors("node b beat\nnode c count\nwire b.tick -> c.notes");
    assert!(
        wrong_type[0].contains("'trigger'") && wrong_type[0].contains("'note'"),
        "{wrong_type:?}"
    );
    let wrong_flow = errors("node c count\nnode k keys\nwire c.seen -> k.step");
    assert!(
        wrong_flow[0].contains("a value output cannot feed an event input"),
        "{wrong_flow:?}"
    );
    let set = errors("node k keys step=1");
    assert!(set[0].contains("is an event and cannot be set"), "{set:?}");
}

#[test]
fn an_event_port_names_a_type_it_can_carry() {
    let kind = parse_kind(
        "kind k\nin a event note\nout b event trigger\nin c value number\nin d stream audio",
    )
    .unwrap();
    assert_eq!(kind.ins[0].ty, "note");
    assert_eq!(kind.outs[0].ty, "trigger");
    assert_eq!(
        (kind.ins[1].ty.as_str(), kind.ins[2].ty.as_str()),
        ("number", "audio")
    );
    for bad in [
        "kind k\nin a event",
        "kind k\nin a event audio",
        "kind k\nin a value note",
        "kind k\nin a stream picture",
        "kind k\nin a event note default=1",
    ] {
        assert!(parse_kind(bad).is_err(), "should be rejected: {bad:?}");
    }
}

fn clock_kinds() -> Kinds {
    [
        "kind osc\nout audio stream",
        "kind meter\nin audio stream\nout level value",
        "kind gain\nin audio stream\nin gain value default=1\nout audio stream",
        "kind ramp\nout value value",
        "kind double\nin value value\nout value value",
        "kind lamp\nclock own\nin rate value default=40\nin level value",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// `ramp` counts the frames it is given. `lamp` records what it reads.
#[derive(Default)]
struct Clocks {
    kinds: Vec<String>,
    ran: Vec<String>,
    frames: f32,
    lit: Vec<f32>,
}

impl Runner for Clocks {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        let kind = self.kinds[step.kind as usize].clone();
        match kind.as_str() {
            "osc" => io.stream_out(step.outs[0]).fill(0.5),
            "meter" => {
                let level = io.stream(&step.ins[0]).first().copied().unwrap_or(0.0);
                io.set_value(step.outs[0], level);
            }
            "gain" => {}
            "ramp" => {
                self.frames += io.frames as f32;
                io.set_value(step.outs[0], self.frames);
            }
            "double" => {
                let v = io.value(&step.ins[0]);
                io.set_value(step.outs[0], v * 2.0);
            }
            "lamp" => self.lit.push(io.value(&step.ins[1])),
            other => panic!("no such test kind: {other}"),
        }
        self.ran.push(kind);
    }
}

fn clocks_of(text: &str) -> Vec<(String, u32)> {
    let program = compile(&Patch::parse(text).unwrap(), &clock_kinds()).unwrap();
    program.nodes.into_iter().zip(program.clocks).collect()
}

#[test]
fn a_value_node_runs_on_the_clock_of_the_node_that_reads_it() {
    let on = clocks_of(
        "node r ramp\nnode d double\nnode l lamp\nwire r.value -> d.value\nwire d.value -> l.level",
    );
    assert_eq!(
        on,
        [("r".into(), 2), ("d".into(), 2), ("l".into(), 2)],
        "the whole chain belongs to the lamp"
    );
}

#[test]
fn a_node_read_from_two_clocks_or_from_none_runs_on_the_audio_clock() {
    let on = clocks_of(
        "node r ramp\nnode a lamp\nnode b lamp\nnode idle ramp\n\
         wire r.value -> a.level\nwire r.value -> b.level",
    );
    assert_eq!(
        on,
        [
            ("r".into(), AUDIO),
            ("a".into(), 2),
            ("b".into(), 3),
            ("idle".into(), AUDIO)
        ]
    );
    let on = clocks_of(
        "node r ramp\nnode o osc\nnode g gain\nnode l lamp\n\
         wire o.audio -> g.audio\nwire r.value -> g.gain\nwire r.value -> l.level",
    );
    assert_eq!(on[0], ("r".into(), AUDIO), "audio reads it too");
}

#[test]
fn a_tick_runs_only_its_own_nodes_and_reads_the_audio_clocks_latest_value() {
    let text = "node o osc\nnode m meter\nnode r ramp\nnode l lamp\nnode far lamp\n\
                wire o.audio -> m.audio\nwire m.level -> l.level\nwire r.value -> far.level";
    let program = compile(&Patch::parse(text).unwrap(), &clock_kinds()).unwrap();
    let mut runner = Clocks {
        kinds: program.kinds.clone(),
        ..Clocks::default()
    };
    let mut engine = Engine::new(program, 48_000.0, 64);

    engine.tick(&mut runner, 0, 1200);
    assert_eq!(runner.ran, ["lamp"]);
    assert_eq!(runner.lit, [0.0], "nothing has run on the audio clock yet");

    runner.ran.clear();
    engine.block(&mut runner, 64);
    assert_eq!(runner.ran, ["osc", "meter"], "a block runs no tick's nodes");

    engine.tick(&mut runner, 0, 1200);
    assert_eq!(
        runner.lit,
        [0.0, 0.5],
        "the lamp sees the meter's last value"
    );

    // The second lamp's ramp runs on that lamp's clock and is told how many
    // frames passed, however large.
    runner.ran.clear();
    engine.tick(&mut runner, 1, 1200);
    engine.tick(&mut runner, 1, 1200);
    assert_eq!(runner.ran, ["ramp", "lamp", "ramp", "lamp"]);
    assert_eq!(runner.lit[2..], [1200.0, 2400.0]);
}

#[test]
fn a_kind_with_its_own_clock_has_value_ports_only() {
    assert!(
        parse_kind("kind lamp\nclock own\nin level value")
            .unwrap()
            .own_clock
    );
    assert!(!parse_kind("kind k\nin level value").unwrap().own_clock);
    for bad in [
        "kind k\nclock own\nin audio stream",
        "kind k\nclock own\nout tick event trigger",
        "kind k\nclock fast",
        "kind k\nclock job\nclock own",
        "kind k\nclock job\nin audio stream",
        "kind k\nclock job\nout busy value",
        "kind k\nworker ./run",
        "kind k\nneeds",
    ] {
        assert!(parse_kind(bad).is_err(), "should be rejected: {bad:?}");
    }
}

fn value_kinds() -> Kinds {
    [
        "kind osc\nout audio stream",
        "kind gain\nin audio stream\nin gain value default=1\nout audio stream",
        "kind say\nin a value text default=\"good day\"\nin b value text\nout text value text",
        "kind length\nin text value text\nout value value",
        "kind tint\nin colour value colour default=1,0.5,0\nin gain value default=1\nout colour value colour",
        "kind screen\nclock own\nin rate value default=40\nin text value text\nin colour value colour",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// `say` joins its texts, `tint` scales a colour, `screen` records both.
#[derive(Default)]
struct Values {
    kinds: Vec<String>,
    shown: Vec<(String, [f32; 4])>,
}

impl Runner for Values {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        match self.kinds[step.kind as usize].as_str() {
            "osc" | "gain" => {}
            "say" => {
                let joined = [&io.blob(&step.ins[0])[..], &io.blob(&step.ins[1])[..]].concat();
                io.set_blob(step.outs[0], Blob::from(joined));
            }
            "length" => {
                let length = io.blob(&step.ins[0]).len() as f32;
                io.set_value(step.outs[0], length);
            }
            "tint" => {
                let gain = io.value(&step.ins[1]);
                let colour = io.colour(&step.ins[0]).map(|part| part * gain);
                io.set_colour(step.outs[0], colour);
            }
            "screen" => self.shown.push((
                String::from_utf8(io.blob(&step.ins[1]).to_vec()).unwrap(),
                io.colour(&step.ins[2]),
            )),
            other => panic!("no such test kind: {other}"),
        }
    }
}

#[test]
fn text_and_colour_travel_as_values_with_their_defaults_and_sets() {
    let patch = Patch::parse(
        "node hello say b=\" to you\"\nnode again say b=\"!\"\nnode warm tint gain=0.5\n\
         node cool tint colour=0,0.5,1,0.5\nnode both tint\nnode s screen\nnode t screen\n\
         wire hello.text -> again.a\nwire again.text -> s.text\nwire warm.colour -> s.colour\n\
         wire cool.colour -> both.colour\nwire both.colour -> t.colour",
    )
    .unwrap();
    let program = compile(&patch, &value_kinds()).unwrap();
    let mut runner = Values {
        kinds: program.kinds.clone(),
        ..Default::default()
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.tick(&mut runner, 0, 1200);
    engine.tick(&mut runner, 1, 1200);
    assert_eq!(
        runner.shown,
        [
            ("good day to you!".to_string(), [0.5, 0.25, 0.0, 0.5]),
            (String::new(), [0.0, 0.5, 1.0, 0.5]),
        ]
    );
}

#[test]
fn a_node_that_carries_text_never_runs_on_the_audio_clock() {
    let patch = Patch::parse(
        "node alone say\nnode words say\nnode count length\nnode o osc\nnode g gain\n\
         node shown say\nnode s screen\n\
         wire words.text -> count.text\nwire count.value -> g.gain\nwire o.audio -> g.audio\n\
         wire shown.text -> s.text",
    )
    .unwrap();
    let program = compile(&patch, &value_kinds()).unwrap();
    let on: Vec<(&str, u32)> = program
        .nodes
        .iter()
        .map(String::as_str)
        .zip(program.clocks.iter().copied())
        .collect();
    assert_eq!(
        on,
        [
            ("alone", MAIN),
            ("words", MAIN),
            ("count", MAIN),
            ("o", AUDIO),
            ("g", AUDIO),
            ("shown", 2),
            ("s", 2),
        ],
        "text read by nothing, or on its way to the audio clock, is made on the main clock"
    );
    // The audio clock reads the latest number the main clock left.
    let gain = program.steps[1].ins[1];
    let mut runner = Values {
        kinds: program.kinds.clone(),
        ..Default::default()
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.block(&mut runner, 64);
    assert_eq!(engine.value(gain.slot), Some(0.0));
    engine.main(&mut runner, 800);
    assert_eq!(
        engine.value(gain.slot),
        Some(8.0),
        "the length of 'good day'"
    );
}

#[test]
fn a_set_must_be_of_the_type_its_input_carries() {
    let patch = Patch::parse(
        "node a say a=3\nnode b tint colour=\"red\" gain=1,1,1\nnode c tint colour=1,0,0\n\
         wire a.text -> c.colour",
    )
    .unwrap();
    let found: Vec<String> = compile(&patch, &value_kinds())
        .unwrap_err()
        .iter()
        .map(ToString::to_string)
        .collect();
    assert_eq!(
        found,
        [
            "node 'a': input 'a' carries text and 3 is a number (write a text in double quotes)",
            "node 'b': input 'colour' carries colour and \"red\" is a text (write a colour as red,green,blue such as 1,0.5,0)",
            "node 'b': input 'gain' carries number and 1,1,1 is a colour",
            "wire a.text -> c.colour: the output carries 'text' and the input takes 'colour' (put a converter node between them)",
        ]
    );
}

#[test]
fn a_manifest_gives_each_type_a_default_it_can_hold() {
    let kind = parse_kind(
        "kind k\nin a value text\nin b value colour\nin c value\nin d value text default=\"two words\"\n\
         in e value picture\nin f value bytes\nin g value model.weights",
    )
    .unwrap();
    assert!(kind.ins[4..]
        .iter()
        .all(|p| p.default == Const::Nothing && p.is_blob()));
    let kind = KindSpec {
        beside: false,
        ins: kind.ins[..4].to_vec(),
        ..kind
    };
    let defaults: Vec<&Const> = kind.ins.iter().map(|p| &p.default).collect();
    assert_eq!(
        defaults,
        [
            &Const::Text(String::new()),
            &Const::Colour([0.0, 0.0, 0.0, 1.0]),
            &Const::Number(0.0),
            &Const::Text("two words".into()),
        ]
    );
    for bad in [
        "kind k\nin a value text default=3",
        "kind k\nin a value colour default=\"red\"",
        "kind k\nin a value default=1,0,0",
        "kind k\nin a value text min=0",
        "kind k\nin a value colour unit=Hz",
        "kind k\nin a value nubmer",
        "kind k\nin a value picture default=1",
        "kind k\nin audio stream\nout a value bytes",
        "kind k\nin notes event note\nout text value text",
    ] {
        assert!(parse_kind(bad).is_err(), "should be rejected: {bad:?}");
    }
    // A blob is read where it lies, so a kind on the audio clock may take one in.
    assert!(parse_kind("kind k\nin a value text\nout audio stream").is_ok());
}

#[test]
fn a_job_gets_busy_and_progress_and_runs_on_the_main_clock() {
    let job = parse_kind(
        "kind make\nclock job\nneeds net api.example.com\nneeds files read\n\
         worker ./make --fast\nin seed value\nout value value",
    )
    .unwrap();
    assert!(job.job);
    let outs: Vec<&str> = job.outs.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(outs, ["value", "busy", "progress"]);
    assert_eq!(
        job.needs,
        [
            ("net".to_string(), "api.example.com".to_string()),
            ("files".to_string(), "read".to_string())
        ]
    );
    assert_eq!(job.worker, ["./make", "--fast"]);

    // Read by the audio clock, by a clock of its own or by nothing: a job
    // is always on the main clock.
    let mut kinds = value_kinds();
    kinds.insert("make".into(), job);
    kinds.insert(
        "lamp".into(),
        parse_kind("kind lamp\nclock own\nin rate value\nin level value").unwrap(),
    );
    let patch = Patch::parse(
        "node a make\nnode b make\nnode c make\nnode o osc\nnode g gain\nnode l lamp\n\
         wire a.value -> g.gain\nwire o.audio -> g.audio\nwire b.value -> l.level",
    )
    .unwrap();
    let program = compile(&patch, &kinds).unwrap();
    assert_eq!(program.clocks[..3], [MAIN, MAIN, MAIN]);
}

#[test]
fn a_worker_says_where_its_inputs_go_and_what_a_run_costs() {
    let kind = parse_kind(
        "kind make\nclock job\nworker ./make\nneeds net\nsends openai\nsends google\ncosts attempt\n\
         in prompt value text\nout picture value picture",
    )
    .unwrap();
    assert_eq!(kind.sends, ["openai", "google"]);
    assert_eq!(kind.costs.as_deref(), Some("attempt"));
    let traits = oj_core::json::traits(&kind);
    assert!(
        traits.ends_with(",\"sends\":[\"openai\",\"google\"],\"costs\":\"attempt\""),
        "{traits}"
    );
    // A kind that says neither has neither.
    let plain = parse_kind("kind make\nclock job\nworker ./make\nin seed value").unwrap();
    assert!(plain.sends.is_empty() && plain.costs.is_none());
    assert!(!oj_core::json::traits(&plain).contains("sends"));
    for bad in [
        // Only a worker reaches outside.
        "kind k\nsends openai\nin a value",
        "kind k\nclock job\ncosts attempt\nin a value",
        // One service a line, named plainly, each once.
        "kind k\nclock job\nworker ./w\nsends openai google",
        "kind k\nclock job\nworker ./w\nsends OpenAI",
        "kind k\nclock job\nworker ./w\nsends",
        "kind k\nclock job\nworker ./w\nsends openai\nsends openai",
        // A run costs an attempt, said once.
        "kind k\nclock job\nworker ./w\ncosts money",
        "kind k\nclock job\nworker ./w\ncosts attempt\ncosts attempt",
    ] {
        assert!(parse_kind(bad).is_err(), "should be rejected: {bad:?}");
    }
}

#[test]
fn a_manifest_says_what_an_output_does_on_failure_and_what_the_kind_may_use() {
    let kind = parse_kind(
        "kind k\nlimit time 2.5\nlimit memory 64\nin audio stream\nin side stream\n\
         out side stream fail=bypass\nout audio stream\nout level value\nout gate value fail=zero\nout hits event trigger",
    )
    .unwrap();
    assert_eq!((kind.time_limit, kind.memory_limit), (Some(2.5), Some(64)));
    let fails: Vec<Fail> = kind.outs.iter().map(|p| p.fail).collect();
    assert_eq!(
        fails,
        [Fail::Bypass, Fail::Zero, Fail::Hold, Fail::Zero, Fail::Zero]
    );
    // A bypassed output carries the input of its own name.
    let kinds: Kinds = [("k".to_string(), kind)].into_iter().collect();
    let program = compile(&Patch::parse("node n k").unwrap(), &kinds).unwrap();
    assert_eq!(program.steps[0].failed[0], Failed::Bypass(1));
    for bad in [
        "kind k\nin a value fail=zero",
        "kind k\nout a stream fail=hold",
        "kind k\nout a value fail=bypass",
        "kind k\nout a stream fail=bypass",
        "kind k\nout a event trigger fail=zero",
        "kind k\nout a value fail=sometimes",
        "kind k\nlimit time 0",
        "kind k\nlimit memory 1.5",
        "kind k\nlimit speed 3",
    ] {
        assert!(parse_kind(bad).is_err(), "{bad:?} must be refused");
    }
}

#[test]
fn a_worker_cannot_ask_for_a_memory_limit_nobody_holds_it_to() {
    let job = "kind gen.image\nclock job\nworker ./run\nin n value\nout m value\n";
    let errors = oj_core::parse_kind(&format!("{job}limit memory 64")).unwrap_err();
    assert!(
        errors[0].msg.contains("cannot have 'limit memory'"),
        "{errors:?}"
    );
    assert!(oj_core::parse_kind(&format!("{job}limit time 5")).is_ok());
}

/// The test kinds and these kinds made of a patch, each given as its
/// manifest and its patch.
fn with_patches(made: &[(&str, &str)]) -> Kinds {
    let mut kinds = kinds();
    for (manifest, patch) in made {
        let mut kind = parse_kind(manifest).unwrap();
        kind.patch = Some(Patch::parse(patch).unwrap());
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

const QUIET: (&str, &str) = (
    "kind quiet\nin audio stream -> turn.audio\nin by value default=0.5 min=0 max=1 -> turn.gain\nout audio stream <- turn.audio",
    "node turn gain",
);
/// Two `quiet` in a row with one control for both, and a meter beside them.
const TWICE: (&str, &str) = (
    "kind twice\nin audio stream -> first.audio see.audio\nin by value default=1 min=0 max=1 -> first.by second.by\n\
     out audio stream <- second.audio\nout level value <- see.level",
    "node first quiet\nnode second quiet\nnode see meter\nwire first.audio -> second.audio",
);

#[test]
fn a_kind_made_of_a_patch_is_replaced_by_the_nodes_inside_it() {
    let kinds = with_patches(&[QUIET, TWICE]);
    let patch = Patch::parse(
        "node src const value=8\nnode fx twice by=0.5\nnode plain twice\nnode sum mix\nnode out out\n\
         wire src.audio -> fx.audio\nwire src.audio -> plain.audio\n\
         wire fx.audio -> sum.a\nwire plain.audio -> sum.b\nwire sum.audio -> out.audio",
    )
    .unwrap();
    let program = compile(&patch, &kinds).unwrap();
    // Only kinds that run are left, under names no patch can write.
    assert_eq!(
        program.nodes,
        [
            "src",
            "fx/first/turn",
            "fx/second/turn",
            "fx/see",
            "plain/first/turn",
            "plain/second/turn",
            "plain/see",
            "sum",
            "out"
        ]
    );
    assert!(!program.kinds.iter().any(|k| k == "twice" || k == "quiet"));
    let mut runner = Native {
        kinds: program.kinds.clone(),
        heard: Vec::new(),
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.block(&mut runner, 4);
    // 8 * 0.5 * 0.5 through the node that was set, 8 * 1 * 1 through the
    // one left at the kind's default.
    assert_eq!(runner.heard, [10.0; 4]);

    // A wired control reaches every input it leads to.
    let wired = Patch::parse(
        "node src const value=8\nnode knob const value=0.25\nnode read meter\nnode fx twice\nnode out out\n\
         wire knob.audio -> read.audio\nwire read.level -> fx.by\n\
         wire src.audio -> fx.audio\nwire fx.audio -> out.audio",
    )
    .unwrap();
    let program = compile(&wired, &kinds).unwrap();
    let mut runner = Native {
        kinds: program.kinds.clone(),
        heard: Vec::new(),
    };
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.block(&mut runner, 4);
    assert_eq!(runner.heard, [0.5; 4]);
}

#[test]
fn a_kind_made_of_a_patch_is_checked_like_any_other() {
    let kinds = with_patches(&[QUIET, TWICE]);
    let problems = |text: &str, kinds: &Kinds| -> String {
        let found = compile(&Patch::parse(text).unwrap(), kinds).unwrap_err();
        let lines: Vec<String> = found.iter().map(|e| e.to_string()).collect();
        lines.join("\n")
    };
    // The patch as written is checked against the kind's own ports.
    let said = problems("node fx twice by=3", &kinds);
    assert!(said.contains("node 'fx': by=3 is outside 0..1"), "{said}");
    let said = problems(
        "node fx twice\nnode out out\nwire fx.loud -> out.audio",
        &kinds,
    );
    assert!(said.contains("kind 'twice' has no output 'loud'"), "{said}");

    // A port must lead to a port that is there and carries the same thing.
    for (manifest, expected) in [
        (
            "kind bad\nin a stream -> gone.audio",
            "the patch has no node 'gone'",
        ),
        (
            "kind bad\nin a stream -> turn.loud",
            "kind 'gain' has no input 'loud'",
        ),
        (
            "kind bad\nin a stream -> turn.gain",
            "is a stream of audio and turn.gain is a value of number",
        ),
        (
            "kind bad\nin a value default=9 -> turn.gain",
            "has the default 9, outside the 0..4 of turn.gain",
        ),
        (
            "kind bad\nin a stream -> turn.audio\nin b stream -> turn.audio",
            "another port leads there already",
        ),
        (
            "kind bad\nin a stream -> second.audio",
            "that input is wired inside the patch",
        ),
        (
            "kind bad\nout a value <- turn.audio",
            "is a value of number and turn.audio is a stream of audio",
        ),
        (
            "kind bad\nout a value as=offset <- look.level",
            "says as=offset and look.level gives a value",
        ),
    ] {
        let kinds = with_patches(&[(
            manifest,
            "node turn gain\nnode second gain\nnode look meter\nwire turn.audio -> second.audio",
        )]);
        let said = problems("node x bad", &kinds);
        assert!(said.contains(expected), "{manifest:?} gave: {said}");
    }

    // The patch inside is held to its kinds like any patch, also where its
    // nodes are of kinds made of a patch and are replaced in turn.
    for (inside, expected) in [
        ("node q quiet by=3", "node 'q': by=3 is outside 0..1"),
        ("node q quiet typo=9", "kind 'quiet' has no input 'typo'"),
        (
            "node q quiet\nnode g gain\nwire q.loud -> g.audio",
            "kind 'quiet' has no output 'loud'",
        ),
        ("node q nothing", "node 'q': unknown kind 'nothing'"),
    ] {
        let kinds = with_patches(&[QUIET, ("kind outer\nin audio stream -> q.audio", inside)]);
        let said = problems("node x outer", &kinds);
        assert!(
            said.contains("kind 'outer': inside its patch: ") && said.contains(expected),
            "{inside:?} gave: {said}"
        );
    }

    // A kind may not contain itself, however far down.
    let kinds = with_patches(&[
        ("kind a\nin audio stream -> inner.audio", "node inner b"),
        ("kind b\nin audio stream -> inner.audio", "node inner a"),
    ]);
    let said = problems("node x a", &kinds);
    assert!(
        said.contains("kind 'a' contains itself (a > b > a)"),
        "{said}"
    );

    // What a manifest cannot say.
    for bad in [
        "kind k\nin a stream -> x.a\nout b stream",
        "kind k\nin a stream <- x.a",
        "kind k\nout a stream -> x.a",
        "kind k\nout a stream <- x.a y.a",
        "kind k\nin a stream ->",
        "kind k\nin a value -> x.a",
        "kind k\nclock own\nin a value default=1 -> x.a",
        "kind k\nlimit time 2\nin a value default=1 -> x.a",
        "kind k\nout a value fail=zero <- x.a",
    ] {
        assert!(parse_kind(bad).is_err(), "{bad:?} must be refused");
    }
}

/// Kinds with channel counts: a stereo source, a kind that takes either and
/// gives what it got, a mono-only meter, and converters both ways.
fn wide_kinds() -> Kinds {
    let mut kinds = kinds();
    for text in [
        "kind wide\nin value value default=1 min=0 max=10\nout audio stream formats=2",
        "kind either\nin audio stream formats=2,1\nout audio stream formats=as:audio",
        "kind both\nin value value default=1\nout audio stream formats=1,2",
        "kind sum\nin a stream formats=1,2\nin b stream formats=1,2\nout audio stream formats=as:a,b",
        "kind takes2\nin audio stream formats=stereo",
        "kind takes4\nin audio stream formats=4",
        "kind to1\nconverts audio 2 -> 1\nin audio stream formats=2\nout audio stream",
        "kind to2\nconverts audio mono -> stereo\nin audio stream\nout audio stream formats=2",
    ] {
        let kind = parse_kind(text).unwrap();
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

#[test]
fn a_wire_carries_the_first_format_its_ends_share() {
    let kinds = wide_kinds();
    let program = |text: &str| compile(&Patch::parse(text).unwrap(), &kinds).unwrap();
    let carried = |text: &str| -> Vec<String> {
        let formats = program(text).formats;
        let lines = formats
            .iter()
            .map(|(from, to, format)| format!("{from} -> {to}: {format}"));
        lines.collect()
    };
    // A kind that takes either gets what the sender has, and hands it on.
    assert_eq!(
        carried("node a wide\nnode b either\nnode c takes2\nwire a.audio -> b.audio\nwire b.audio -> c.audio"),
        ["a.audio -> b.audio: 2 channels", "b.audio -> c.audio: 2 channels"]
    );
    // The sender decides: it gives the first format of its own that every
    // reader takes.
    assert_eq!(
        carried("node a both\nnode c takes2\nnode d either\nwire a.audio -> c.audio\nwire a.audio -> d.audio"),
        ["a.audio -> c.audio: 2 channels", "a.audio -> d.audio: 2 channels"]
    );
    assert_eq!(
        carried("node a both\nnode d either\nwire a.audio -> d.audio"),
        ["a.audio -> d.audio: 1 channel"]
    );
    // An unwired input has the format it wants most, and so has what follows it.
    assert_eq!(
        carried("node b either\nnode c takes2\nwire b.audio -> c.audio"),
        ["b.audio -> c.audio: 2 channels"]
    );

    // What follows two inputs is as wide as the wider of them, wired or not.
    for (a, b, sum) in [("a", "a", 2), ("c", "a", 2), ("a", "c", 2), ("c", "c", 1)] {
        let text = format!("node a wide\nnode c const\nnode s sum\nnode d either\nwire {a}.audio -> s.a\nwire {b}.audio -> s.b\nwire s.audio -> d.audio");
        let last = carried(&text).pop().unwrap();
        assert!(
            last.starts_with(&format!("s.audio -> d.audio: {sum} channel")),
            "{a} and {b}: {last}"
        );
    }
    assert_eq!(
        carried(
            "node a wide\nnode s sum\nnode d either\nwire a.audio -> s.b\nwire s.audio -> d.audio"
        ),
        [
            "a.audio -> s.b: 2 channels",
            "s.audio -> d.audio: 2 channels"
        ]
    );

    // Ends that share no format get a converter between them, under a name
    // no patch can write.
    let with = program("node a wide\nnode m meter\nnode c takes2\nwire a.audio -> m.audio\nwire a.audio -> c.audio");
    assert_eq!(with.nodes, ["a", "m", "c", "m/~audio"]);
    assert!(with.kinds.contains(&"to1".to_string()));
    let with = program("node a const\nnode c takes2\nwire a.audio -> c.audio");
    assert_eq!(with.nodes, ["a", "c", "c/~audio"]);
    // Where nothing converts, the wire is refused with both sides named.
    let refused = compile(
        &Patch::parse("node a wide\nnode c takes4\nwire a.audio -> c.audio").unwrap(),
        &kinds,
    )
    .unwrap_err();
    assert_eq!(
        refused[0].to_string(),
        "wire a.audio -> c.audio: the output gives 2 channels and the input takes 4 channels, and no kind converts between them"
    );

    for bad in [
        "kind k\nin a stream formats=0",
        "kind k\nin a stream formats=65",
        "kind k\nin a stream formats=1,1",
        "kind k\nin a value formats=1",
        "kind k\nin a stream formats=as:b",
        "kind k\nin a value\nout b stream formats=as:a",
        "kind k\nout b stream formats=as:gone",
        "kind k\nin a stream\nout b stream formats=as:a,gone",
        "kind k\nin a stream\nout b stream formats=as:a,",
        "kind k\nin a value picture formats=rgb9",
        "kind k\nconverts audio 1 -> 1\nin a stream\nout b stream",
        "kind k\nconverts audio 1 -> 2\nin a stream\nout b stream",
        "kind k\nconverts audio 1 -> 2\nin a stream\nin c stream\nout b stream formats=2",
    ] {
        assert!(parse_kind(bad).is_err(), "{bad:?} must be refused");
    }
}

#[test]
fn a_stream_of_several_channels_keeps_them_apart() {
    struct Sides(Vec<String>, Vec<(f32, f32)>);
    impl Runner for Sides {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            match self.0[step.kind as usize].as_str() {
                "wide" => {
                    let v = io.value(&step.ins[0]);
                    io.channel_out(step, 0, 0).fill(v);
                    io.channel_out(step, 0, 1).fill(-v);
                    // A channel the output does not have is nowhere.
                    assert!(io.channel_out(step, 0, 2).is_empty());
                }
                "either" => {
                    assert_eq!((step.ins[0].channels, step.channels[0]), (2, 2));
                    for channel in 0..2 {
                        let input = io.channel(&step.ins[0], channel).to_vec();
                        io.channel_out(step, 0, channel).copy_from_slice(&input);
                    }
                }
                "takes2" => {
                    let left = io.channel(&step.ins[0], 0)[0];
                    self.1.push((left, io.channel(&step.ins[0], 1)[0]));
                    // A channel the stream does not have is silent.
                    assert_eq!(io.channel(&step.ins[0], 2)[0], 0.0);
                }
                other => panic!("no such test kind: {other}"),
            }
        }
    }
    let patch = "node a wide value=3\nnode b wide value=5\nnode x either\nnode y either\nnode p takes2\nnode q takes2\nnode r takes2\n\
                 wire a.audio -> x.audio\nwire b.audio -> y.audio\nwire x.audio -> p.audio\nwire y.audio -> q.audio";
    let program = compile(&Patch::parse(patch).unwrap(), &wide_kinds()).unwrap();
    let mut runner = Sides(program.kinds.clone(), Vec::new());
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.block(&mut runner, 64);
    engine.block(&mut runner, 64);
    // Two stereo paths at once never share a buffer, and an unwired stereo
    // input is silent on both sides.
    assert_eq!(
        runner.1,
        [
            (3.0, -3.0),
            (5.0, -5.0),
            (0.0, 0.0),
            (3.0, -3.0),
            (5.0, -5.0),
            (0.0, 0.0)
        ]
    );
}

#[test]
fn only_a_host_kind_gives_bytes_from_the_audio_clock() {
    let text = "kind rec\nin audio stream\nout take value bytes";
    let errors = parse_kind(text).unwrap_err();
    assert!(
        errors[0].to_string().contains("value ports only"),
        "{errors:?}"
    );
    let kind = parse_kind(&format!("{text}\nhost")).unwrap();
    assert!(kind.host && kind.outs[0].is_blob());
    assert!(!parse_kind("kind k\nout a value").unwrap().host);
    assert!(parse_kind("kind k\nhost now").is_err());
}

/// Counts the triggers that reach a `counter`'s input, beside those a
/// `ticker` sends on frame 5 of every block.
struct Triggers {
    kinds: Vec<String>,
    heard: Vec<(u32, f32)>,
}

impl Runner for Triggers {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        match self.kinds[step.kind as usize].as_str() {
            "ticker" => {
                io.emit(
                    step.outs[0],
                    Event {
                        frame: 5,
                        data: [2f32.to_bits(), 0, 0],
                    },
                );
            }
            "counter" => {
                for event in io.events(&step.ins[0]) {
                    self.heard
                        .push((event.frame, f32::from_bits(event.data[0])));
                }
            }
            other => panic!("no such test kind: {other}"),
        }
    }
}

#[test]
fn a_fired_trigger_comes_on_the_next_block_beside_what_is_wired() {
    let kinds: Kinds = [
        "kind ticker\nout tick event trigger",
        "kind counter\nin tick event trigger\nin level value default=0 min=0 max=1",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect();
    for (text, wired) in [
        ("node c counter", false),
        ("node t ticker\nnode c counter\nwire t.tick -> c.tick", true),
    ] {
        let program = compile(&Patch::parse(text).unwrap(), &kinds).unwrap();
        let c = program.nodes.iter().position(|n| n == "c").unwrap() as u32;
        let mut runner = Triggers {
            kinds: program.kinds.clone(),
            heard: Vec::new(),
        };
        let mut engine = Engine::new(program, 48_000.0, 64);
        engine.block(&mut runner, 64);
        runner.heard.clear();
        // Only an event input takes one.
        assert!(!engine.fire(c, 1, 1.0));
        assert!(!engine.fire(c, 2, 1.0));
        assert!(engine.fire(c, 0, 0.5));
        engine.block(&mut runner, 64);
        let mut want = vec![(0, 0.5)];
        if wired {
            want.push((5, 2.0));
        }
        assert_eq!(runner.heard, want, "{text}");
        // Once given, it is not given again; the wire goes on.
        runner.heard.clear();
        engine.block(&mut runner, 64);
        assert_eq!(runner.heard.len(), usize::from(wired), "{text}");
    }
}

#[test]
fn a_fired_trigger_outlives_an_edit_before_the_next_block() {
    let kinds: Kinds = [
        "kind ticker\nout tick event trigger",
        "kind counter\nin tick event trigger\nin level value default=0 min=0 max=1",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect();
    for (text, wired) in [
        ("node c counter", false),
        ("node t ticker\nnode c counter\nwire t.tick -> c.tick", true),
    ] {
        let program = compile(&Patch::parse(text).unwrap(), &kinds).unwrap();
        let c = program.nodes.iter().position(|n| n == "c").unwrap() as u32;
        let mut runner = Triggers {
            kinds: program.kinds.clone(),
            heard: Vec::new(),
        };
        let mut engine = Engine::new(program, 48_000.0, 64);
        engine.block(&mut runner, 64);
        assert!(engine.fire(c, 0, 0.5));
        // An unrelated edit rebuilds the program before the block that gives it.
        let edited = format!("{text}\nnode other counter");
        let program = compile(&Patch::parse(&edited).unwrap(), &kinds).unwrap();
        runner.kinds = program.kinds.clone();
        let mut next = Engine::new(program, 48_000.0, 64);
        next.carry(&engine);
        runner.heard.clear();
        next.block(&mut runner, 64);
        let mut want = vec![(0, 0.5)];
        if wired {
            want.push((5, 2.0));
        }
        assert_eq!(runner.heard, want, "{text}");
    }
}

#[test]
fn a_tap_keeps_what_a_stream_carried_though_its_buffer_is_used_again() {
    // Four gains in a row share two buffers: the first one's sound is gone
    // from its buffer when the block ends.
    let text = "node c const value=0.5\nnode a gain gain=0.5\nnode b gain gain=2\n\
                node d gain gain=2\nnode o out\nwire c.audio -> a.audio\n\
                wire a.audio -> b.audio\nwire b.audio -> d.audio\nwire d.audio -> o.audio";
    let program = compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let names = program.nodes.clone();
    let node = |name: &str| names.iter().position(|n| n == name).unwrap() as u32;
    let mut runner = Native {
        kinds: program.kinds.clone(),
        heard: Vec::new(),
    };
    let mut engine = Engine::new(program, 48_000.0, 128);
    // The first ask starts it, so nothing was heard yet.
    assert_eq!(engine.listen(node("a"), 0, false).unwrap().say(), "0");
    let mut run = |engine: &mut Engine, blocks: usize| {
        for _ in 0..blocks {
            engine.block(&mut runner, 128);
        }
    };
    run(&mut engine, 16);
    let peak = |said: String| said.split(' ').next().unwrap().to_string();
    let said = engine.listen(node("a"), 0, false).unwrap().say();
    assert_eq!(said.split(' ').count(), 65);
    assert_eq!(peak(said), "0.2500");
    assert_eq!(peak(engine.listen(node("d"), 0, false).unwrap().say()), "0");
    run(&mut engine, 16);
    assert_eq!(
        peak(engine.listen(node("d"), 0, false).unwrap().say()),
        "1.0000"
    );
    assert_eq!(
        peak(engine.listen(node("a"), 0, false).unwrap().say()),
        "0.2500"
    );
    // One that nobody asks for in two seconds is let go, and starts again.
    for _ in 0..3 {
        run(&mut engine, 375);
        assert_ne!(engine.listen(node("a"), 0, false).unwrap().say(), "0");
    }
    assert_eq!(engine.listen(node("d"), 0, false).unwrap().say(), "0");
    // An output that is not a stream or events has none.
    assert!(engine.listen(node("o"), 0, false).is_none());
}

#[test]
fn a_steady_wave_stands_still_in_its_tap_and_is_the_same_run_step_by_step() {
    struct Round(usize);
    impl Runner for Round {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            if let Some(&slot) = step.outs.first() {
                for s in io.stream_out(slot) {
                    // Two parabolas, one up and one down: round like a sine.
                    let x = (self.0 % 256) as f32 / 128.0;
                    let x = if x > 1.0 { x - 2.0 } else { x };
                    *s = 4.0 * x * (1.0 - x.abs()) * 0.8;
                    self.0 += 1;
                }
            }
        }
    }
    let program = || compile(&Patch::parse("node c const").unwrap(), &kinds()).unwrap();
    let (mut whole, mut stepped) = (Round(0), Round(0));
    let mut a = Engine::new(program(), 48_000.0, 100);
    let mut b = Engine::new(program(), 48_000.0, 100);
    a.listen(0, 0, false).unwrap();
    b.listen(0, 0, false).unwrap();
    let mut last = None;
    for block in 0..60 {
        a.block(&mut whole, 100);
        b.begin(AUDIO, 100);
        for index in 0..b.schedule(AUDIO).len() {
            b.step(AUDIO, index, 100, |step, io| stepped.run(step, io));
        }
        let (a, b) = (
            a.listen(0, 0, false).unwrap().say(),
            b.listen(0, 0, false).unwrap().say(),
        );
        assert_eq!(a, b);
        if block < 21 {
            continue; // the ring is not full yet
        }
        let points: Vec<i32> = a.split(' ').skip(1).map(|p| p.parse().unwrap()).collect();
        assert!(
            a.starts_with("0.8000 ") && points[0] >= 0 && points[4] > 90,
            "{a}"
        );
        let last = last.replace(points.clone()).unwrap_or(points.clone());
        assert!(
            last.iter().zip(&points).all(|(a, b)| (a - b).abs() <= 1),
            "{a}"
        );
    }
}

#[test]
fn a_tap_of_notes_counts_them_and_says_which_are_held() {
    struct Player(Vec<Vec<Event>>);
    impl Runner for Player {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            for event in self.0.remove(0) {
                io.emit(step.outs[0], event);
            }
        }
    }
    let voice = |status: u32, key: u32| Event {
        frame: 0,
        data: [0x4000_0000 | status << 20 | key << 8, key << 25, 0],
    };
    let kinds: Kinds = ["kind keys\nout notes event note"]
        .iter()
        .map(|text| parse_kind(text).unwrap())
        .map(|kind| (kind.id.clone(), kind))
        .collect();
    let program = compile(&Patch::parse("node k keys").unwrap(), &kinds).unwrap();
    let mut engine = Engine::new(program, 48_000.0, 64);
    engine.listen(0, 0, true).unwrap();
    let mut player = Player(vec![
        vec![voice(9, 60), voice(9, 127), voice(0xb, 1)],
        vec![voice(8, 60)],
        vec![voice(9, 62), voice(8, 62)],
    ]);
    // The last one is over before anybody looks, and is said all the same.
    let wants = [
        "2 60 127 +60:60 +127:127",
        "2 127 +60:60 +127:127",
        "3 127 +60:60 +127:127 +62:62",
    ];
    for want in wants {
        engine.block(&mut player, 64);
        assert_eq!(engine.listen(0, 0, true).unwrap().say(), want);
    }
    // An edit elsewhere lets go of no key, and counts what the block before
    // it gave though nobody looked in between.
    player.0 = vec![vec![voice(9, 64)], vec![]];
    engine.block(&mut player, 64);
    let edited = compile(&Patch::parse("node k keys\nnode l keys").unwrap(), &kinds).unwrap();
    let k = edited.nodes.iter().position(|n| n == "k").unwrap() as u32;
    let mut next = Engine::new(edited, 48_000.0, 64);
    next.carry(&engine);
    assert_eq!(
        next.listen(k, 0, true).unwrap().say(),
        "4 64 127 +60:60 +127:127 +62:62 +64:64"
    );
    // Of more than eight it says the last ones.
    let mut player = Player(vec![(70..79).map(|key| voice(9, key)).collect(), vec![]]);
    engine.block(&mut player, 64);
    let said = engine.listen(0, 0, true).unwrap().say();
    let began = said.split(" +").skip(1).collect::<Vec<_>>();
    assert_eq!((began.len(), began[0], began[7]), (8, "71:71", "78:78"));
}

#[test]
fn an_effect_that_sounded_is_known_to_have_been_on_when_it_gets_a_switch() {
    let kinds: Kinds = [
        "kind tone\nout audio stream",
        "kind audio.fx\nin audio stream\nout audio stream audio fail=bypass",
        "kind audio.switch\nin audio stream\nin on value default=1 min=0 max=1\nin was value default=-1 min=-1 max=1\nout audio stream\nout past stream",
        "kind audio.mix\nin a stream\nin b stream\nout audio stream",
    ]
    .iter()
    .map(|text| parse_kind(text).unwrap())
    .map(|kind| (kind.id.clone(), kind))
    .collect();
    let engine = |patch: &str| {
        let program = compile(&Patch::parse(patch).unwrap(), &kinds).unwrap();
        Engine::new(program, 48_000.0, 64)
    };
    let was = |engine: &Engine, node: &str| {
        let program = engine.program();
        let step = program.steps.iter();
        let mut step = step.filter(|s| program.nodes[s.node as usize] == node);
        engine.value(step.next().unwrap().ins[2].slot).unwrap()
    };
    let before = engine("node a tone\nnode fx audio.fx\nwire a.audio -> fx.audio");
    // Off from the first frame on.
    let after = "node a tone\nnode fx audio.fx on=0\nnode new audio.fx on=0\nwire a.audio -> fx.audio\nwire fx.audio -> new.audio";
    let mut now = engine(after);
    assert_eq!((was(&now, "fx/~on"), was(&now, "new/~on")), (-1.0, -1.0));
    // One that is new with this edit was not on before.
    now.carry(&before);
    assert_eq!((was(&now, "fx/~on"), was(&now, "new/~on")), (1.0, -1.0));
}

#[test]
fn a_source_with_headphones_beside_it_is_switched_for_the_room_alone() {
    let kinds: Kinds = [
        "kind deck\nout ears stream audio\nout audio stream",
        "kind two\nout audio stream\nout other stream audio",
        "kind hear\nin audio stream",
        "kind audio.switch\nin audio stream\nin on value default=1 min=0 max=1\nin was value default=-1 min=-1 max=1\nout audio stream\nout past stream",
        "kind audio.mix\nin a stream\nin b stream\nout audio stream",
    ]
    .iter()
    .map(|text| parse_kind(text).unwrap())
    .map(|kind| (kind.id.clone(), kind))
    .collect();
    assert!(kinds["deck"].switched && !kinds["two"].switched);
    let patch = "node d deck on=0\nnode room hear\nnode phones hear\nwire d.audio -> room.audio\nwire d.ears -> phones.audio";
    let program = compile(&Patch::parse(patch).unwrap(), &kinds).unwrap();
    let from = |node: &str| {
        let mut steps = program.steps.iter();
        let step = steps.find(|s| program.nodes[s.node as usize] == node);
        program.nodes[step.unwrap().from[0].unwrap() as usize].as_str()
    };
    assert_eq!((from("room"), from("phones")), ("d/~on", "d"));
}

#[test]
fn a_whole_sound_is_heard_piece_by_piece_with_nothing_left_out() {
    // Counts the frames, so that every sample says which one it is.
    struct Count(f32);
    impl Runner for Count {
        fn run(&mut self, step: &Step, io: &mut Io<'_>) {
            if let Some(&slot) = step.outs.first() {
                for s in io.stream_out(slot) {
                    *s = self.0;
                    self.0 += 1.0;
                }
            }
        }
    }
    let program = || compile(&Patch::parse("node c const").unwrap(), &kinds()).unwrap();
    let mut runner = Count(0.0);
    let mut engine = Engine::new(program(), 1000.0, 100);
    engine.block(&mut runner, 100);
    // Nothing is there of what was before the first ask.
    let first = engine.overhear(0, 0, 0).unwrap();
    assert_eq!(
        (first.frame, first.channels, first.samples.len()),
        (100, 1, 0)
    );
    // A display that looks at the same output takes nothing from it.
    engine.listen(0, 0, false).unwrap();
    let mut since = 100;
    let mut heard = Vec::new();
    for turn in 0..60 {
        for frames in [64, 1, 100] {
            engine.block(&mut runner, frames);
        }
        if turn == 30 {
            // An edit elsewhere: the sound goes on.
            let mut next = Engine::new(program(), 1000.0, 100);
            next.carry(&engine);
            engine = next;
        }
        let piece = engine.overhear(0, 0, since).unwrap();
        assert_eq!(piece.frame, since);
        since += piece.samples.len() as u64;
        heard.extend(piece.samples);
    }
    let want: Vec<f32> = (100..100 + 60 * 165).map(|n| n as f32).collect();
    assert_eq!(heard, want);
    // One who comes late gets the last two seconds, and is told from where.
    for _ in 0..19 {
        engine.block(&mut runner, 100);
    }
    let late = engine.overhear(0, 0, 0).unwrap();
    assert_eq!(late.samples.len(), 2000);
    assert_eq!(late.frame, late.samples[0] as u64);
    // From now on, nothing yet.
    let now = engine.overhear(0, 0, u64::MAX).unwrap();
    assert_eq!((now.frame, now.samples.len()), (since + 1900, 0));
    assert_eq!(now.say(1000), format!("{} 1000 1 -", since + 1900));
}

/// Runs `gain` beside the engine: it reads its input when it begins, and
/// writes its output only when it is asked to finish.
struct Beside {
    inner: Native,
    works: Vec<(u32, Vec<f32>)>,
    said: Vec<String>,
    nodes: Vec<String>,
}

impl Runner for Beside {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        self.inner.run(step, io);
    }

    fn begin(&mut self, step: &Step, io: &mut Io<'_>) -> bool {
        let beside = self.inner.kinds[step.kind as usize] == "gain";
        self.said.push(self.nodes[step.node as usize].clone());
        match beside {
            true => {
                let g = io.value(&step.ins[1]);
                let made = io.stream(&step.ins[0]).iter().map(|i| i * g).collect();
                self.works.push((step.node, made));
            }
            false => self.run(step, io),
        }
        beside
    }

    fn finish(&mut self, step: &Step, io: &mut Io<'_>) {
        let at = self.works.iter().position(|(n, _)| *n == step.node);
        let (_, made) = self.works.remove(at.expect("it was begun"));
        io.stream_out(step.outs[0]).copy_from_slice(&made);
        self.said
            .push(format!("{}!", self.nodes[step.node as usize]));
    }
}

#[test]
fn nodes_that_work_beside_the_engine_do_so_at_the_same_time() {
    // Two chains of two such nodes, and one that nobody listens to.
    let text = "node a const value=1\nnode a1 gain gain=2\nnode a2 gain gain=3\n\
                node b const value=5\nnode b1 gain gain=0.5\nnode b2 gain gain=0.1\n\
                node lost gain gain=4\nnode m mix\nnode o out\n\
                wire a.audio -> a1.audio\nwire a1.audio -> a2.audio\nwire a2.audio -> m.a\n\
                wire b.audio -> b1.audio\nwire b1.audio -> b2.audio\nwire b2.audio -> m.b\n\
                wire b.audio -> lost.audio\nwire m.audio -> o.audio";
    let mut kinds = kinds();
    kinds.get_mut("gain").unwrap().beside = true;
    let program = compile(&Patch::parse(text).unwrap(), &kinds).unwrap();
    let mut runner = Beside {
        inner: Native {
            kinds: program.kinds.clone(),
            heard: Vec::new(),
        },
        works: Vec::new(),
        said: Vec::new(),
        nodes: program.nodes.clone(),
    };
    let mut engine = Engine::new(program.clone(), 48_000.0, 8);
    let node = |name: &str| program.nodes.iter().position(|n| n == name).unwrap() as u32;
    for (name, _) in [("a1", 2.0), ("b2", 0.25), ("lost", 20.0)] {
        engine.overhear(node(name), 0, 0);
    }
    for _ in 0..3 {
        runner.said.clear();
        engine.block(&mut runner, 8);
        assert!(runner.works.is_empty(), "all are done when the block ends");
        // Every node that can is begun before the first is waited for.
        let first = runner.said.iter().position(|s| s.ends_with('!')).unwrap();
        for early in ["a1", "b1"] {
            assert!(runner.said[..first].contains(&early.to_string()));
        }
        let at = |what: &str| runner.said.iter().position(|s| s == what).unwrap();
        assert!(at("b2") < at("a2!"), "{:?}", runner.said);
    }
    assert_eq!(runner.inner.heard, vec![6.25; 24]);
    // Whoever looks at an output sees what came, not what was there before.
    for (name, value) in [("a1", 2.0), ("b2", 0.25), ("lost", 20.0)] {
        let piece = engine.overhear(node(name), 0, 0).unwrap();
        assert!(
            piece.samples.iter().all(|s| *s == value),
            "{name}: {piece:?}"
        );
    }
}

#[test]
fn sound_given_to_an_open_input_is_heard_in_order_and_falls_silent_after_it() {
    let text = "node g gain\nnode o out\nwire g.audio -> o.audio";
    let program = |text: &str| compile(&Patch::parse(text).unwrap(), &kinds()).unwrap();
    let native = |program: &Program| Native {
        kinds: program.kinds.clone(),
        heard: Vec::new(),
    };
    // A rate at which the wait is 80 samples.
    let first = program(text);
    let mut runner = native(&first);
    let node = |p: &Program, name: &str| p.nodes.iter().position(|n| n == name).unwrap() as u32;
    let mut engine = Engine::new(first.clone(), 1000.0, 8);
    let g = node(&first, "g");
    let audio = 0;
    let sound: Vec<f32> = (1..=20).map(|n| n as f32 / 100.0).collect();
    assert_eq!(engine.pour(g, audio, &sound), Some(20));
    for _ in 0..11 {
        engine.block(&mut runner, 8);
    }
    assert!(runner.heard[..80].iter().all(|s| *s == 0.0), "it waits");
    assert_eq!(runner.heard[80..], sound[..8]);

    // An edit elsewhere takes nothing of it away.
    let next = program(&format!("node b const\n{text}"));
    let mut again = Engine::new(next.clone(), 1000.0, 8);
    again.carry(&engine);
    let mut runner = native(&next);
    again.block(&mut runner, 8);
    assert_eq!(runner.heard, sound[8..16]);
    let g = node(&next, "g");
    again.hush(g, audio);
    again.block(&mut runner, 8);
    again.block(&mut runner, 8);
    assert_eq!(runner.heard[23], 0.0);

    // What hurts is not let through, and there is an end to what waits.
    assert_eq!(again.pour(g, audio, &[f32::NAN, 90.0]), Some(2));
    assert_eq!(again.pour(g, audio, &vec![0.0; 20_000]), None);
    // An input that hears something else is left alone.
    let wired = program(
        "node c const\nnode g gain\nnode o out\nwire c.audio -> g.audio\nwire g.audio -> o.audio",
    );
    let mut engine = Engine::new(wired.clone(), 1000.0, 8);
    assert_eq!(engine.pour(node(&wired, "g"), audio, &sound), None);
}
