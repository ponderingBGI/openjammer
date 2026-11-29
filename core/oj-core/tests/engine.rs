//! The compiler and the executor together, with kinds written as plain Rust.

use oj_core::{compile, parse_kind, Engine, Io, Kinds, Patch, Runner, Slot, Step, SILENCE};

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
        "node 'g': input 'audio' is a stream and cannot be set to a number",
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
