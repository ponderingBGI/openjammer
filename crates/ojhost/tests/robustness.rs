//! The hostile probes inside the old engine: a plugin that sends garbage or
//! hangs must not change what the tracks beside it play. The hosting alone is
//! tested in core/oj-hosting/tests/robustness.rs.
#![cfg(feature = "clap-host")]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::OnceLock;

use ojcore::{
    compile, register_builtins, BuiltinOpts, Engine, EventRing, PluginRegistry, Watchdog,
};
use ojhost::HostedPlugin;
use ojproto::{
    ConnectionType, FaultKind, IrEdge, IrNode, NodeIdx, OjGraph, PrimitiveKind, RtCommand, RtEvent,
};

fn probe_binary() -> &'static Path {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        // The probes live beside the hosting code, in the core's workspace,
        // and are built there.
        let core = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../core");
        assert!(Command::new(env!("CARGO"))
            .current_dir(&core)
            .args(["build", "-p", "oj-hosting-probes"])
            .status()
            .unwrap()
            .success());
        let dylib = core.join("target/debug").join(if cfg!(windows) {
            "oj_hosting_probes.dll"
        } else if cfg!(target_os = "macos") {
            "liboj_hosting_probes.dylib"
        } else {
            "liboj_hosting_probes.so"
        });
        let dir = std::env::temp_dir().join(format!("ojhost-robustness-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let clap = dir.join("openjammer-hostile.clap");
        std::fs::copy(dylib, &clap).unwrap();
        clap
    })
}

fn descriptors() -> Vec<ojhost::PluginDescriptor> {
    ojhost::probe_candidate(probe_binary()).expect("probe hostile dylib")
}

fn descriptor(name: &str) -> ojhost::PluginDescriptor {
    descriptors().into_iter().find(|d| d.name == name).unwrap()
}

fn graph_node(id: u32, manifest: &str, kind: PrimitiveKind, n_in: u8, n_out: u8) -> IrNode {
    IrNode {
        id: NodeIdx(id),
        manifest_id: manifest.into(),
        kind,
        params: vec![],
        assets: vec![],
        n_in,
        n_out,
    }
}

fn edge(from: u32, from_port: u16, to: u32, to_port: u16) -> IrEdge {
    IrEdge {
        from_node: NodeIdx(from),
        from_port,
        to_node: NodeIdx(to),
        to_port,
        kind: ConnectionType::Audio,
    }
}

fn render_three_tracks(
    desc: &ojhost::PluginDescriptor,
    watchdog: bool,
) -> (Vec<f32>, Vec<RtEvent>) {
    let mut registry = PluginRegistry::new();
    register_builtins(&mut registry, BuiltinOpts::full());
    ojhost::register_scanned(&mut registry, std::slice::from_ref(desc));
    let hosted_id = ojhost::hosted_plugin_id(desc);
    let mut graph = OjGraph::empty(48_000, 64);
    graph.nodes.extend([
        graph_node(1, ojcore::GRAPH_IN_ID, PrimitiveKind::GraphIn, 0, 1),
        graph_node(2, ojcore::GRAPH_IN_ID, PrimitiveKind::GraphIn, 0, 1),
        graph_node(3, ojcore::GRAPH_IN_ID, PrimitiveKind::GraphIn, 0, 1),
        graph_node(4, ojcore::GAIN_ID, PrimitiveKind::Gain, 1, 1),
        graph_node(5, ojcore::GAIN_ID, PrimitiveKind::Gain, 1, 1),
        graph_node(6, &hosted_id, PrimitiveKind::PluginHost, 1, 1),
        graph_node(7, ojcore::ADD_ID, PrimitiveKind::Add, 2, 1),
        graph_node(8, ojcore::ADD_ID, PrimitiveKind::Add, 2, 1),
        graph_node(9, ojcore::SPEAKER_OUT_ID, PrimitiveKind::SpeakerOut, 1, 0),
    ]);
    graph.edges.extend([
        edge(1, 0, 4, 0),
        edge(2, 0, 5, 0),
        edge(3, 0, 6, 0),
        edge(4, 0, 7, 0),
        edge(5, 0, 7, 1),
        edge(7, 0, 8, 0),
        edge(6, 0, 8, 1),
        edge(8, 0, 9, 0),
    ]);
    let mut engine = Engine::new(compile(&graph, &registry).expect("three-track graph compiles"));
    if watchdog {
        engine.set_watchdog(Some(Watchdog::new(5_000_000, true).with_consecutive(1)));
        engine.apply_rt(RtCommand::NoteOn {
            node: NodeIdx(6),
            note: 60,
            vel: 100,
        });
        assert_ne!(engine.held_notes_mask(NodeIdx(6)), 0);
    }
    let ring = Arc::new(EventRing::new());
    engine.attach_event_ring(Some(Arc::clone(&ring)));
    let a: Vec<f32> = (0..64).map(|i| i as f32 / 256.0).collect();
    let b: Vec<f32> = (0..64).map(|i| (63 - i) as f32 / 512.0).collect();
    let silence = [0.0f32; 64];
    let mut rendered = Vec::new();
    for _ in 0..2 {
        engine.input_mut(NodeIdx(1), 0).unwrap()[..64].copy_from_slice(&a);
        engine.input_mut(NodeIdx(2), 0).unwrap()[..64].copy_from_slice(&b);
        engine.input_mut(NodeIdx(3), 0).unwrap()[..64].copy_from_slice(&silence);
        let mut block = [0.0f32; 64];
        engine.process_block(&mut block, 64);
        rendered.extend(block);
    }
    if watchdog {
        assert_eq!(
            engine.held_notes_mask(NodeIdx(6)),
            0,
            "watchdog releases the failed node's held notes via note-off"
        );
    }
    let mut events = Vec::new();
    let mut frame = [0u8; ojcore::meter::event_frame::MAX_LEN];
    while let Some(n) = ring.pop(&mut frame) {
        if let Some(event) = ojcore::meter::event_frame::decode(&frame[..n]) {
            events.push(event);
        }
    }
    (rendered, events)
}

#[test]
fn reliability_contract_three_track_unaffected_fingerprint_is_bit_identical() {
    let control = descriptor("probe-gain");
    let (expected, _) = render_three_tracks(&control, false);
    // `None`: the node's output is scrubbed but it is not a fault, so no fault
    // card may surface (a denormal tail is healthy audio).
    for (name, fault, watchdog) in [
        ("probe-nan", Some(FaultKind::NonFinite), false),
        ("probe-denormal", None, false),
        ("probe-block-hang", Some(FaultKind::AutoBypassed), true),
    ] {
        let hostile = descriptor(name);
        let (actual, events) = render_three_tracks(&hostile, watchdog);
        assert_eq!(
            actual, expected,
            "{name} changed unaffected track contribution"
        );
        match fault {
            Some(fault) => assert!(
                events.iter().any(|event| matches!(event,
                    RtEvent::NodeFault { node: NodeIdx(6), fault: got } if *got == fault
                )),
                "{name} surfaced its calm fault: {events:?}"
            ),
            None => assert!(
                !events.iter().any(|event| matches!(
                    event,
                    RtEvent::NodeFault {
                        node: NodeIdx(6),
                        ..
                    }
                )),
                "{name} must not surface a fault: {events:?}"
            ),
        }
        let plugin = HostedPlugin::load(&hostile, 48_000.0, 64).unwrap();
        assert!(
            !plugin.save_state_blob().bytes.is_empty(),
            "{name} state still saves"
        );
    }
}
