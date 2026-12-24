//! No edit leaves a note on, and none cuts one that is still played.

use oj_core::{compile, parse_kind, Engine, Event, Io, Kinds, Patch, Runner, Step};
use std::collections::{BTreeMap, BTreeSet};

/// `keys` is played by the test, `pass` gives on what it hears, `up` an
/// octave higher, `beat` only what it begins itself, and `synth` sounds.
const KINDS: [&str; 5] = [
    "kind keys\nout notes event note",
    "kind pass\nin a event note\nin b event note\nout notes event note",
    "kind up\nin notes event note\nout notes event note",
    "kind beat\nin notes event note\nout notes event note",
    "kind synth\nin notes event note",
];

fn kinds() -> Kinds {
    let kind = |text| parse_kind(text).unwrap();
    KINDS
        .iter()
        .map(|k| (kind(k).id.clone(), kind(k)))
        .collect()
}

fn note(on: bool, key: u32) -> Event {
    let status = if on { 0x9 } else { 0x8 };
    Event {
        frame: 0,
        data: [0x4000_0000 | status << 20 | key << 8, 0x8000_0000, 0],
    }
}

fn read(event: &Event) -> (bool, u32) {
    (event.data[0] >> 20 & 0xf == 0x9, event.data[0] >> 8 & 0x7f)
}

/// What the nodes play and sound, by their names.
#[derive(Default)]
struct Band {
    nodes: Vec<String>,
    kinds: Vec<String>,
    /// What a node plays in the next block.
    plays: BTreeMap<String, Vec<Event>>,
    /// The keys each `synth` sounds.
    sounds: BTreeMap<String, BTreeSet<u32>>,
    /// The keys a `beat` heard go down: it lets go of no other.
    heard: BTreeSet<u32>,
}

impl Runner for Band {
    fn run(&mut self, step: &Step, io: &mut Io<'_>) {
        let node = &self.nodes[step.node as usize];
        let came: Vec<Event> = (step.ins.iter())
            .flat_map(|i| io.events(i).to_vec())
            .collect();
        let mut gives = self.plays.remove(node).unwrap_or_default();
        match self.kinds[step.kind as usize].as_str() {
            "synth" => {
                let sounds = self.sounds.entry(node.clone()).or_default();
                for (on, key) in came.iter().map(read) {
                    match on {
                        true => sounds.insert(key),
                        false => sounds.remove(&key),
                    };
                }
            }
            "up" => gives.extend(came.iter().map(|e| {
                let (on, key) = read(e);
                note(on, key + 12)
            })),
            "beat" => {
                for (on, key) in came.iter().map(read) {
                    let known = if on {
                        self.heard.insert(key)
                    } else {
                        self.heard.remove(&key)
                    };
                    if known {
                        gives.push(note(on, key));
                    }
                }
            }
            _ => gives.extend(came),
        }
        for event in gives {
            io.emit(step.outs[0], event);
        }
    }
}

struct Set {
    engine: Engine,
    band: Band,
}

impl Set {
    fn new(patch: &str) -> Set {
        let mut set = Set {
            engine: Set::engine(patch),
            band: Band::default(),
        };
        set.named();
        set
    }

    fn engine(patch: &str) -> Engine {
        let program = compile(&Patch::parse(patch).unwrap(), &kinds()).unwrap();
        Engine::new(program, 48_000.0, 64)
    }

    fn named(&mut self) {
        self.band.nodes = self.engine.program().nodes.clone();
        self.band.kinds = self.engine.program().kinds.clone();
    }

    /// Run `patch` from now on.
    fn edit(&mut self, patch: &str) {
        let mut engine = Set::engine(patch);
        engine.carry(&self.engine);
        self.engine = engine;
        self.named();
    }

    fn block(&mut self) {
        self.engine.block(&mut self.band, 64);
    }

    fn play(&mut self, node: &str, on: bool, key: u32) {
        self.band.plays.insert(node.into(), vec![note(on, key)]);
        self.block();
    }

    /// The keys `synth` sounds after a block.
    fn sounds(&mut self) -> Vec<u32> {
        self.block();
        (self.band.sounds.get("synth").into_iter().flatten().copied()).collect()
    }
}

const PLAYED: &str = "node k keys\nnode synth synth\nwire k.notes -> synth.notes\n";
const LOOSE: &str = "node k keys\nnode synth synth\n";

/// Plays `k`'s key 60 on the patch `from` and gives what sounds after the
/// edit to `to`, and once the key is up.
fn moved(from: &str, to: &str) -> (Vec<u32>, Vec<u32>) {
    let mut set = Set::new(from);
    set.play("k", true, 60);
    assert_eq!(set.sounds().len(), 1, "it sounds:\n{from}");
    set.edit(to);
    let held = set.sounds();
    set.play("k", false, 60);
    (held, set.sounds())
}

#[test]
fn a_key_is_let_go_where_its_wire_or_its_node_is_taken_away() {
    assert_eq!(moved(PLAYED, PLAYED), (vec![60], vec![]));
    assert_eq!(moved(PLAYED, LOOSE), (vec![], vec![]));
    assert_eq!(moved(PLAYED, "node synth synth\n"), (vec![], vec![]));
    let other = format!("{LOOSE}node lead keys\nwire lead.notes -> synth.notes\n");
    assert_eq!(moved(PLAYED, &other), (vec![], vec![]));
}

#[test]
fn what_a_node_on_the_way_gave_is_let_go_as_it_gave_it() {
    let nodes = format!("{LOOSE}node up up\n");
    let whole = format!("{nodes}wire k.notes -> up.notes\nwire up.notes -> synth.notes\n");
    // Its wire out goes: the synth sounds 72, not 60.
    let out = format!("{nodes}wire k.notes -> up.notes\n");
    assert_eq!(moved(&whole, &out), (vec![], vec![]));
    // Its wire in goes: it is let go of there, and gives that on.
    let into = format!("{nodes}wire up.notes -> synth.notes\n");
    assert_eq!(moved(&whole, &into), (vec![], vec![]));
    // It goes: the key that is down is another than the one that sounds.
    assert_eq!(moved(&whole, PLAYED), (vec![], vec![]));
}

#[test]
fn a_wire_put_through_another_node_cuts_no_note_and_leaves_none_on() {
    for kind in ["pass", "up", "beat"] {
        let input = if kind == "pass" { "a" } else { "notes" };
        let through = format!(
            "{LOOSE}node x {kind}\nwire k.notes -> x.{input}\nwire x.notes -> synth.notes\n"
        );
        assert_eq!(moved(PLAYED, &through), (vec![60], vec![]), "{kind}");
    }
    // And taken out again before the key comes up.
    let through =
        format!("{LOOSE}node x beat\nwire k.notes -> x.notes\nwire x.notes -> synth.notes\n");
    for (last, held) in [(PLAYED, vec![60]), (LOOSE, vec![])] {
        let mut set = Set::new(PLAYED);
        set.play("k", true, 60);
        set.edit(&through);
        assert_eq!(set.sounds(), [60]);
        set.edit(last);
        assert_eq!(set.sounds(), held);
        set.play("k", false, 60);
        assert_eq!(set.sounds(), []);
    }
}

#[test]
fn a_wire_that_goes_to_another_instrument_leaves_its_note_on_until_the_key_is_up() {
    let other = format!("{LOOSE}node other synth\nwire k.notes -> other.notes\n");
    assert_eq!(moved(PLAYED, &other), (vec![60], vec![]));
    // Through a node that stays wired to the instrument, too.
    let line = "node x pass\nwire x.notes -> synth.notes\n";
    let through = format!("{LOOSE}{line}wire k.notes -> x.a\n");
    assert_eq!(
        moved(&through, &format!("{other}{line}")),
        (vec![60], vec![])
    );
    for (last, held) in [
        // Edited once more, or wired back.
        (format!("{other}node more synth\n"), vec![60]),
        (PLAYED.into(), vec![60]),
        // Its keyboard goes.
        ("node synth synth\nnode other synth\n".into(), vec![]),
    ] {
        let mut set = Set::new(PLAYED);
        set.play("k", true, 60);
        set.edit(&other);
        set.edit(&last);
        assert_eq!(set.sounds(), held, "{last}");
        set.play("k", false, 60);
        assert_eq!(set.sounds(), []);
    }
}

#[test]
fn a_key_two_keyboards_share_ends_only_with_the_wire_that_plays_it() {
    let nodes = format!("{LOOSE}node l keys\nnode x pass\nwire x.notes -> synth.notes\n");
    let both = format!("{nodes}wire k.notes -> x.a\nwire l.notes -> x.b\n");
    let mut set = Set::new(&both);
    set.play("k", true, 60);
    set.play("l", true, 64);
    set.edit(&format!("{nodes}wire l.notes -> x.b\n"));
    assert_eq!(set.sounds(), [64]);
    // The one that is left is wired straight in.
    let alone = format!("{LOOSE}node l keys\nwire l.notes -> synth.notes\n");
    set.edit(&alone);
    assert_eq!(set.sounds(), [64]);
    set.play("l", false, 64);
    assert_eq!(set.sounds(), []);
}

#[test]
fn a_second_edit_before_the_next_block_still_lets_go() {
    let mut set = Set::new(PLAYED);
    set.play("k", true, 60);
    set.edit(LOOSE);
    set.edit(&format!(
        "{LOOSE}node lead keys\nwire lead.notes -> synth.notes\n"
    ));
    assert_eq!(set.sounds(), []);
    // Given once: a later edit lets go of nothing that is played again.
    set.play("lead", true, 60);
    set.edit(&format!(
        "{LOOSE}node lead keys\nnode more keys\nwire lead.notes -> synth.notes\n"
    ));
    assert_eq!(set.sounds(), [60]);
}

#[test]
fn an_edit_run_one_node_at_a_time_lets_go_as_well() {
    let mut set = Set::new(PLAYED);
    set.band.plays.insert("k".into(), vec![note(true, 60)]);
    // Nothing says that the last node ran.
    set.engine.begin(oj_core::AUDIO, 64);
    for at in 0..set.engine.schedule(oj_core::AUDIO).len() {
        let band = &mut set.band;
        set.engine
            .step(oj_core::AUDIO, at, 64, |step, io| band.run(step, io));
    }
    assert_eq!(set.band.sounds["synth"], BTreeSet::from([60]));
    set.edit(LOOSE);
    assert_eq!(set.sounds(), []);
}
