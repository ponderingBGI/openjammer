//! Inputs that follow the patch's one node of a kind without a wire.

use oj_core::{compile, parse_kind, Kinds, Patch, Slot};

fn kinds() -> Kinds {
    [
        "kind clock.beats\nout beat event trigger\nout tempo value",
        "kind follower\nin beat event trigger from=clock.beats.beat\nin tempo value from=clock.beats.tempo\nout audio stream",
        "kind pulse\nout tick event trigger",
        "kind out\nin audio stream",
    ]
    .into_iter()
    .map(|text| {
        let kind = parse_kind(text).unwrap();
        (kind.id.clone(), kind)
    })
    .collect()
}

/// The slot an input of a node reads.
fn reads(program: &oj_core::Program, node: &str, input: usize) -> Slot {
    let at = program.nodes.iter().position(|n| n == node).unwrap();
    let step = program.all_steps().find(|s| s.node as usize == at).unwrap();
    step.ins[input].slot
}

/// The slot an output of a node writes.
fn writes(program: &oj_core::Program, node: &str, output: usize) -> Slot {
    let at = program.nodes.iter().position(|n| n == node).unwrap();
    let step = program.all_steps().find(|s| s.node as usize == at).unwrap();
    step.outs[output]
}

#[test]
fn an_input_follows_the_one_node_of_its_kind() {
    let patch = Patch::parse(
        "node a follower\nnode b follower\nnode clock clock.beats\nnode out out\nwire a.audio -> out.audio",
    )
    .unwrap();
    let program = compile(&patch, &kinds()).unwrap();
    let beat = writes(&program, "clock", 0);
    let tempo = writes(&program, "clock", 1);
    for node in ["a", "b"] {
        assert_eq!(reads(&program, node, 0), beat, "{node}");
        assert_eq!(reads(&program, node, 1), tempo, "{node}");
    }
    // The clock runs before what follows it.
    let order: Vec<&str> = program
        .steps
        .iter()
        .map(|s| program.nodes[s.node as usize].as_str())
        .collect();
    assert!(order.iter().position(|n| *n == "clock") < order.iter().position(|n| *n == "a"));
    // The patch itself is untouched: the wires are the compiler's.
    assert_eq!(patch.wires.len(), 1);
}

#[test]
fn a_wire_or_a_set_wins_and_without_the_kind_nothing_follows() {
    let kinds = kinds();
    let patch = Patch::parse(
        "node a follower tempo=3\nnode p pulse\nnode clock clock.beats\nwire p.tick -> a.beat",
    )
    .unwrap();
    let program = compile(&patch, &kinds).unwrap();
    assert_eq!(reads(&program, "a", 0), writes(&program, "p", 0));
    assert_ne!(reads(&program, "a", 1), writes(&program, "clock", 1));
    // No clock: the input is as an unwired one.
    let alone = compile(&Patch::parse("node a follower").unwrap(), &kinds).unwrap();
    assert_eq!(reads(&alone, "a", 0), Slot::Event(oj_core::NO_EVENTS));
}

#[test]
fn an_input_follows_nothing_while_the_one_in_its_place_is_wired() {
    let mut kinds = kinds();
    let steps =
        "kind steps\nin step event trigger\nin tempo value from=clock.beats.tempo unless=step";
    let steps = parse_kind(steps).unwrap();
    kinds.insert(steps.id.clone(), steps);
    let lone = "node s steps\nnode clock clock.beats\nnode p pulse";
    let program = compile(&Patch::parse(lone).unwrap(), &kinds).unwrap();
    assert_eq!(reads(&program, "s", 1), writes(&program, "clock", 1));
    let wired = format!("{lone}\nwire p.tick -> s.step");
    let program = compile(&Patch::parse(&wired).unwrap(), &kinds).unwrap();
    assert_ne!(reads(&program, "s", 1), writes(&program, "clock", 1));
    // Nothing is left to choose between two clocks then.
    let two = format!("{wired}\nnode other clock.beats");
    assert!(compile(&Patch::parse(&two).unwrap(), &kinds).is_ok());
}

#[test]
fn two_nodes_of_the_kind_must_be_chosen_between() {
    let kinds = kinds();
    let two = "node a follower\nnode c1 clock.beats\nnode c2 clock.beats";
    let errors = compile(&Patch::parse(two).unwrap(), &kinds).unwrap_err();
    let said = errors[0].to_string();
    assert!(
        said.contains("'c1' and 'c2'") && said.contains("wire it"),
        "{said}"
    );
    // Wired by hand, it compiles.
    let chosen = format!("{two}\nwire c2.beat -> a.beat\nwire c1.tempo -> a.tempo");
    let program = compile(&Patch::parse(&chosen).unwrap(), &kinds).unwrap();
    assert_eq!(reads(&program, "a", 0), writes(&program, "c2", 0));
}

#[test]
fn a_manifest_says_from_on_an_input_only() {
    for (text, says) in [
        ("kind k\nout x value from=a.b.c", "from=<kind>.<output>"),
        ("kind k\nin x value from=nodot", "from=<kind>.<output>"),
        ("kind k\nin x value from=a.b.c from=a.b.d", "said once"),
        ("kind k\nin x value unless=y\nin y value", "beside from="),
        ("kind k\nin x value from=a.b.c unless=y", "names no input"),
    ] {
        let errors = parse_kind(text).unwrap_err();
        assert!(errors[0].to_string().contains(says), "{text}: {:?}", errors);
    }
    let kind = parse_kind("kind k\nin x event trigger from=ctl.transport.beat").unwrap();
    let shared = kind.ins[0].shared.clone();
    assert_eq!(shared, Some(("ctl.transport".into(), "beat".into())));
    // An output that does not fit is the manifest's mistake, said plainly.
    let mut kinds = kinds();
    let odd = parse_kind("kind odd\nin beat value from=clock.beats.beat").unwrap();
    kinds.insert(odd.id.clone(), odd);
    let patch = Patch::parse("node o odd\nnode c clock.beats").unwrap();
    let errors = compile(&patch, &kinds).unwrap_err();
    assert!(errors[0]
        .to_string()
        .contains("not an output that carries value number"));
}

/// The test kinds and these kinds made of a patch, each given as its
/// manifest and its patch.
fn with_patches(made: &[(&str, &str)]) -> Kinds {
    let mut kinds = kinds();
    for text in [
        "kind tap\nin beat event trigger from=clock.beats.beat\nout audio stream",
        "kind bundled\nin beat event trigger from=clock.bundle.beat\nout audio stream",
    ] {
        let kind = parse_kind(text).unwrap();
        kinds.insert(kind.id.clone(), kind);
    }
    for (manifest, patch) in made {
        let mut kind = parse_kind(manifest).unwrap();
        kind.patch = Some(Patch::parse(patch).unwrap());
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

#[test]
fn an_input_follows_a_node_of_a_kind_made_of_a_patch() {
    let kinds = with_patches(&[(
        "kind clock.bundle\nout beat event trigger <- c.beat\nout tempo value <- c.tempo",
        "node c clock.beats",
    )]);
    let patch = Patch::parse("node b clock.bundle\nnode f bundled").unwrap();
    let program = compile(&patch, &kinds).unwrap();
    // The bundle is gone, and what follows it reads the clock inside.
    assert_eq!(reads(&program, "f", 0), writes(&program, "b/c", 0));
}

/// A kind with a follower inside, whose input it lets the patch around it
/// wire, beside two clocks.
const PAIR: (&str, &str) = (
    "kind pair\nin beat event trigger -> f.beat\nout audio stream <- f.audio",
    "node f tap\nnode c1 clock.beats\nnode c2 clock.beats",
);

#[test]
fn an_input_a_kind_lets_the_patch_around_wire_is_chosen_there() {
    let kinds = with_patches(&[PAIR]);
    // Wired from outside, the follower inside does not have to choose.
    let wired = Patch::parse("node p pair\nnode src pulse\nwire src.tick -> p.beat").unwrap();
    let program = compile(&wired, &kinds).unwrap();
    assert_eq!(reads(&program, "p/f", 0), writes(&program, "src", 0));
    // Left unwired, it has two clocks to follow, and that is said.
    let errors = compile(&Patch::parse("node p pair").unwrap(), &kinds).unwrap_err();
    let said: Vec<String> = errors.iter().map(|e| e.to_string()).collect();
    assert!(
        said.iter().any(|s| s.contains("'p/c1' and 'p/c2'")),
        "{said:?}"
    );
    // An input inside that the kind does not let out must still choose.
    let shut = with_patches(&[(
        "kind shut\nout audio stream <- f.audio",
        "node f tap\nnode c1 clock.beats\nnode c2 clock.beats",
    )]);
    let errors = compile(&Patch::parse("node s shut").unwrap(), &shut).unwrap_err();
    let said: Vec<String> = errors.iter().map(|e| e.to_string()).collect();
    assert!(
        said.iter()
            .any(|s| s.contains("kind 'shut'") && s.contains("more than one")),
        "{said:?}"
    );
}

/// A clock made of a patch, and a rack that holds one inside it.
const BUNDLE: (&str, &str) = (
    "kind clock.bundle\nout beat event trigger <- c.beat\nout tempo value <- c.tempo",
    "node c clock.beats",
);
const RACK: (&str, &str) = (
    "kind rack\nout beat event trigger <- cb.beat",
    "node cb clock.bundle",
);

#[test]
fn a_node_of_a_kind_made_of_a_patch_counts_however_deep_it_is() {
    let kinds = with_patches(&[BUNDLE, RACK]);
    // One bundle, inside the rack: the follower at the root reads it.
    let patch = Patch::parse("node r rack\nnode f bundled").unwrap();
    let program = compile(&patch, &kinds).unwrap();
    assert_eq!(reads(&program, "f", 0), writes(&program, "r/cb/c", 0));
    // One at the root and one inside the rack: the follower must choose.
    let patch = Patch::parse("node b clock.bundle\nnode f bundled\nnode r rack").unwrap();
    let errors = compile(&patch, &kinds).unwrap_err();
    let said: Vec<String> = errors.iter().map(|e| e.to_string()).collect();
    assert!(
        said.iter().any(|s| s.contains("'b' and 'r/cb'")),
        "{said:?}"
    );
    // Wired by hand, it compiles.
    let chosen =
        Patch::parse("node b clock.bundle\nnode f bundled\nnode r rack\nwire r.beat -> f.beat")
            .unwrap();
    let program = compile(&chosen, &kinds).unwrap();
    assert_eq!(reads(&program, "f", 0), writes(&program, "r/cb/c", 0));
}

#[test]
fn an_input_a_kind_lets_out_chooses_between_clocks_made_of_a_patch() {
    // PAIR with two clocks that are made of a patch themselves.
    let pair = (
        "kind pair\nin beat event trigger -> f.beat\nout audio stream <- f.audio",
        "node f bundled\nnode c1 clock.bundle\nnode c2 clock.bundle",
    );
    let kinds = with_patches(&[BUNDLE, pair]);
    let errors = compile(&Patch::parse("node p pair").unwrap(), &kinds).unwrap_err();
    let said: Vec<String> = errors.iter().map(|e| e.to_string()).collect();
    assert!(
        said.iter().any(|s| s.contains("'p/c1' and 'p/c2'")),
        "{said:?}"
    );
    // Wired from outside, it does not have to choose.
    let wired = Patch::parse("node p pair\nnode src pulse\nwire src.tick -> p.beat").unwrap();
    let program = compile(&wired, &kinds).unwrap();
    assert_eq!(reads(&program, "p/f", 0), writes(&program, "src", 0));
}

/// A tape that hears what goes into the patch's one `loud.speaker`.
fn with_a_tape() -> Kinds {
    let mut kinds = kinds();
    for text in [
        "kind loud.speaker\nin audio stream",
        "kind tape\nin audio stream from=loud.speaker.audio\nout audio stream",
    ] {
        let kind = parse_kind(text).unwrap();
        kinds.insert(kind.id.clone(), kind);
    }
    kinds
}

#[test]
fn an_input_follows_what_goes_into_the_one_node_of_its_kind() {
    let kinds = with_a_tape();
    let patch = |more: &str| {
        let song = "node a follower\nnode b follower\nnode out loud.speaker\nnode tape tape";
        compile(&Patch::parse(&format!("{song}\n{more}")).unwrap(), &kinds).unwrap()
    };
    // What the speaker plays, whichever that is, and else what is wired.
    let program = patch("wire b.audio -> out.audio");
    assert_eq!(reads(&program, "tape", 0), writes(&program, "b", 0));
    let program = patch("wire b.audio -> out.audio\nwire a.audio -> tape.audio");
    assert_eq!(reads(&program, "tape", 0), writes(&program, "a", 0));
    // Nothing plays, or two speakers do: it is as an unwired input.
    let silent = reads(&patch(""), "tape", 0);
    assert_eq!(silent, Slot::Stream(oj_core::SILENCE));
    let two = patch("node more loud.speaker\nwire b.audio -> out.audio");
    assert_eq!(reads(&two, "tape", 0), silent);
    // The speaker plays the tape: it does not hear itself.
    let itself = patch("wire tape.audio -> out.audio");
    assert_eq!(reads(&itself, "tape", 0), silent);
}
