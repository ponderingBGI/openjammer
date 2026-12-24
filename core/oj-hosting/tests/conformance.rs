#![cfg(any(feature = "clap-host", feature = "juce"))]

use std::path::{Path, PathBuf};
#[cfg(feature = "clap-host")]
use std::process::Command;
#[cfg(feature = "clap-host")]
use std::sync::OnceLock;

#[cfg(feature = "clap-host")]
use oj_hosting::HostedEvent;
use oj_hosting::HostedPlugin;

// The probes are CLAP plugins: only a build with clack runs them, whether or
// not JUCE is beside it.
#[cfg(feature = "clap-host")]
fn probe_binary() -> &'static Path {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let status = Command::new(env!("CARGO"))
            .current_dir(&workspace)
            .args(["build", "-p", "oj-hosting-probes"])
            .status()
            .expect("cargo builds CLAP probes");
        assert!(status.success(), "probe build failed");
        let library = workspace
            .join(std::env::var_os("CARGO_TARGET_DIR").unwrap_or_else(|| "target".into()))
            .join("debug")
            .join(if cfg!(target_os = "windows") {
                "oj_hosting_probes.dll"
            } else if cfg!(target_os = "macos") {
                "liboj_hosting_probes.dylib"
            } else {
                "liboj_hosting_probes.so"
            });
        let dir = std::env::temp_dir().join(format!("ojhost-probes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create probe staging directory");
        let clap = dir.join("openjammer-conformance.clap");
        std::fs::copy(&library, &clap).expect("stage dylib with CLAP extension");
        clap
    })
}

fn process(plugin: &mut HostedPlugin, channels: usize, input_value: f32) -> Vec<Vec<f32>> {
    let inputs = vec![vec![input_value; 64]; channels];
    let input_refs: Vec<&[f32]> = inputs.iter().map(Vec::as_slice).collect();
    let mut outputs = vec![vec![0.0; 64]; channels];
    let mut output_refs: Vec<&mut [f32]> = outputs.iter_mut().map(Vec::as_mut_slice).collect();
    plugin.process(&input_refs, &mut output_refs, 64);
    outputs
}

#[test]
#[cfg(feature = "clap-host")]
fn all_real_clap_probes_obey_the_host_contract() {
    let clap = probe_binary();
    // SAFETY: the path is the just-built probe library and the exported symbol
    // has the exact test-only ABI declared in oj-hosting-probes.
    let library = unsafe { libloading::Library::new(clap) }.expect("open probe counter ABI");
    let live: libloading::Symbol<unsafe extern "C" fn() -> usize> =
        unsafe { library.get(b"oj_probe_live_instances") }.expect("probe counter symbol");
    let descriptors = oj_hosting::scan(&[clap.parent().unwrap().to_owned()]).expect("scan probes");
    assert_eq!(descriptors.len(), 14);

    let by_name = |name: &str| descriptors.iter().find(|d| d.name == name).unwrap();
    assert_eq!(by_name("probe-params-500").param_count, 500);
    assert_eq!(
        by_name("probe-params-500").params[0].module,
        "Conformance/Probe"
    );
    assert_eq!(by_name("probe-params-500").params[0].unit, "dB");
    assert_eq!(by_name("probe-notes").note_ports.audio_in, 1);
    let weird = by_name("probe-ports-weird");
    assert_eq!((weird.ports.audio_in, weird.ports.audio_out), (3, 3));
    assert_eq!(weird.audio_ports.len(), 4);
    assert_eq!(weird.port_configs.len(), 2);

    for descriptor in descriptors.iter().filter(|d| {
        !matches!(
            d.name.as_str(),
            "probe-slow-activate"
                | "probe-block-hang"
                | "probe-abort"
                | "probe-nan"
                | "probe-denormal"
                | "probe-event-flood"
                | "probe-state-liar"
        )
    }) {
        let mut plugin = HostedPlugin::load(descriptor, 48_000.0, 64).expect("instantiate");
        assert_eq!(unsafe { live() }, 1, "exactly one live probe instance");

        // Restore is deliberately performed while inactive. The clack type-state
        // in the backend makes restore-before-activate the only constructible path.
        let initial = plugin.save_state_blob();
        plugin.restore_state(&initial.bytes);
        plugin.activate(48_000.0, 64);

        if descriptor.name == "probe-latency-N" {
            assert_eq!(plugin.latency_samples(), 257);
            let _ = oj_hosting::take_latency_rescan_request();
            plugin.restore_state(&513u32.to_le_bytes());
            assert!(oj_hosting::take_latency_rescan_request());
            plugin.deactivate();
            plugin.activate(48_000.0, 64);
            assert_eq!(plugin.latency_samples(), 513);
        }
        if descriptor.name == "probe-tail" {
            assert_eq!(plugin.tail_samples(), Some(48_000));
        }
        if descriptor.name == "probe-state-heavy" {
            assert_eq!(initial.bytes.len(), 1_048_576);
        }
        if descriptor.name == "probe-params-500" {
            plugin.restore_state(b"params-list-change");
            assert!(plugin.take_descriptor_rescan_request());
        }

        let text = plugin.param_value_to_text(0, 1.25).expect("value-to-text");
        assert_eq!(plugin.param_text_to_value(0, &text), Some(1.25));

        plugin.start_processing();
        if descriptor.name == "probe-gain" {
            plugin.queue_event(HostedEvent::Param {
                at_frame: 32,
                id: 0,
                value: 0.5,
            });
            let output = process(&mut plugin, 2, 1.0);
            assert!(output
                .iter()
                .all(|channel| channel[..32].iter().all(|&v| v == 1.0)));
            assert!(output
                .iter()
                .all(|channel| channel[32..].iter().all(|&v| v == 0.5)));
            let fingerprint =
                output
                    .iter()
                    .flatten()
                    .fold(0xcbf2_9ce4_8422_2325u64, |hash, sample| {
                        (hash ^ u64::from(sample.to_bits())).wrapping_mul(0x0000_0100_0000_01b3)
                    });
            assert_eq!(fingerprint, 0x0008_61e9_077c_ed25);
        } else if descriptor.name == "probe-params-500" {
            plugin.queue_event(HostedEvent::Param {
                at_frame: 7,
                id: 499,
                value: 1.5,
            });
            let _ = process(&mut plugin, 2, 0.25);
            let gestures = plugin.take_param_gestures();
            assert_eq!(gestures.len(), 3, "begin/adjust/end transaction");
        } else if descriptor.name == "probe-notes" {
            plugin.queue_event(HostedEvent::NoteOn {
                at_frame: 8,
                port: 0,
                channel: 0,
                key: 60,
                note_id: 42,
                velocity: 1.0,
            });
            plugin.queue_event(HostedEvent::NoteChoke {
                at_frame: 40,
                port: 0,
                channel: 0,
                key: 60,
                note_id: 42,
            });
            let output = process(&mut plugin, 2, 0.0);
            assert!(output[0][..8].iter().all(|&v| v == 0.0));
            assert!(output[0][8..40].iter().all(|&v| v == 0.25));
            assert!(output[0][40..].iter().all(|&v| v == 0.0));
            assert!(matches!(
                plugin.take_output_events().as_slice(),
                [HostedEvent::NoteEnd {
                    note_id: 42,
                    at_frame: 40,
                    ..
                }]
            ));
        } else {
            let channels = usize::from(descriptor.ports.audio_out.max(1));
            let _ = process(&mut plugin, channels, 0.25);
        }
        plugin.stop_processing();

        let saved = plugin.save_state_blob();
        plugin.restore_state(b"mutated");
        plugin.restore_state(&saved.bytes);
        assert_eq!(
            plugin.save_state_blob(),
            saved,
            "byte-faithful state round trip"
        );
        plugin.deactivate();
        drop(plugin); // destruction is explicit and must not leak clack's instance Arc.
        assert_eq!(unsafe { live() }, 0, "probe instance fully destroyed");
    }
}

/// Honest JUCE fallback: JUCE does not host CLAP, so nightly parity exercises
/// scan/lifecycle against the VST3 build of the same OSS synth used by N4.
#[test]
#[cfg(feature = "juce")]
fn juce_vst3_oss_scan_and_lifecycle_smoke() {
    let path = PathBuf::from(std::env::var_os("OJHOST_JUCE_TEST_PLUGIN").expect("VST3 test path"));
    let descriptors =
        oj_hosting::scan(&[path.parent().unwrap().to_owned()]).expect("JUCE scans VST3");
    let descriptor = descriptors
        .iter()
        .find(|descriptor| Path::new(&descriptor.path) == path)
        .expect("JUCE reports requested VST3");
    let mut plugin = HostedPlugin::load(descriptor, 48_000.0, 64).expect("JUCE instantiates VST3");
    plugin.activate(48_000.0, 64);
    plugin.start_processing();
    let output = process(&mut plugin, 2, 1.0);
    assert!(output.iter().flatten().all(|sample| sample.is_finite()));
    assert!(!plugin.take_output_fault());
    plugin.stop_processing();
    plugin.deactivate();
    drop(plugin);
    // JUCE's message thread is the first that called in, and a test is a
    // thread of its own: every JUCE check runs here, on this one.
    plays_notes_and_keeps_its_state(&path);
}

/// The VST3 in `OJHOST_JUCE_TEST_PLUGIN` as a node uses it: an instrument is
/// silent until a note comes and sounds with one, its parameters say their
/// own text, and its state survives a round trip.
#[cfg(feature = "juce")]
fn plays_notes_and_keeps_its_state(path: &Path) {
    use oj_hosting::{HostedEvent, PluginFormat};
    let descriptors =
        oj_hosting::scan(&[path.parent().unwrap().to_owned()]).expect("JUCE scans VST3");
    let descriptor = descriptors
        .iter()
        .find(|descriptor| Path::new(&descriptor.path) == path)
        .expect("JUCE reports requested VST3");
    assert_eq!(descriptor.format, PluginFormat::Vst3);
    assert!(
        descriptor.uid.contains('.'),
        "maker.name: {}",
        descriptor.uid
    );
    assert!(descriptor.param_count > 0);
    assert!(
        !descriptor.identity.is_empty(),
        "a VST3 keeps its class id, which opens it"
    );
    let mut plugin = HostedPlugin::load(descriptor, 48_000.0, 64).expect("JUCE instantiates VST3");
    plugin.activate(48_000.0, 64);
    plugin.start_processing();
    let channels = usize::from(descriptor.ports.audio_out.max(1));
    let rms = |plugin: &mut HostedPlugin, blocks: usize| {
        let (mut sum, mut n) = (0.0f64, 0usize);
        for _ in 0..blocks {
            for channel in process(plugin, channels, 0.0) {
                assert!(channel.iter().all(|s| s.is_finite()));
                sum += channel.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>();
                n += channel.len();
            }
            // `process` replaces what is not finite before it is seen here:
            // the latch of this very instance tells.
            assert!(!plugin.take_output_fault(), "every sample finite");
        }
        (sum / n as f64).sqrt()
    };
    // A block shorter than the prepared one, then a whole one again.
    for frames in [17, 64] {
        let mut outputs = vec![vec![0.0f32; frames]; channels];
        let mut refs: Vec<&mut [f32]> = outputs.iter_mut().map(Vec::as_mut_slice).collect();
        plugin.process(&[], &mut refs, frames);
        assert!(!plugin.take_output_fault(), "a block of {frames} is finite");
    }
    let instrument = descriptor.features.first().map(String::as_str) == Some("instrument");
    if instrument && descriptor.note_ports.audio_in > 0 {
        assert!(rms(&mut plugin, 40) < 1e-4, "silent before a note");
        plugin.queue_event(HostedEvent::NoteOn {
            at_frame: 10,
            port: 0,
            channel: 0,
            key: 57,
            note_id: -1,
            velocity: 0.8,
        });
        let sounding = rms(&mut plugin, 200);
        assert!(sounding > 1e-3, "a note sounds: rms {sounding}");
    }
    assert!(
        plugin.param_value_to_text(0, 0.5).is_some(),
        "the plugin's own text"
    );
    plugin.stop_processing();
    // Surge XT takes a state over in the next block it plays, and writes a few
    // bytes differently once it has loaded one. So every state is asked for
    // after some blocks, and the measure is one saved after a load.
    let play = |plugin: &mut HostedPlugin| {
        plugin.start_processing();
        let _ = rms(plugin, 4);
        plugin.stop_processing();
    };
    let first = plugin.save_state_blob();
    assert!(!first.bytes.is_empty());
    plugin.restore_state(&first.bytes);
    play(&mut plugin);
    let saved = plugin.save_state_blob();
    // Another state first, so that a restore that does nothing shows.
    let (index, param) = descriptor
        .params
        .iter()
        .enumerate()
        .find(|(_, p)| p.flags & (1 << 2) == 0)
        .expect("a parameter a person reaches");
    let other = if param.default < 0.5 { 1.0 } else { 0.0 };
    plugin.set_param(index as u16, other);
    play(&mut plugin);
    assert!(
        plugin.save_state_blob() != saved,
        "{} at {other} is another state",
        param.name
    );
    plugin.restore_state(&saved.bytes);
    play(&mut plugin);
    assert!(plugin.save_state_blob() == saved, "state round trip");
    plugin.deactivate();
    drop(plugin);
}
