#![cfg(feature = "clap-host")]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use oj_hosting::{Blacklist, HostedPlugin};

fn probe_binary() -> &'static Path {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
        let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        assert!(Command::new(env!("CARGO"))
            .current_dir(&workspace)
            .args(["build", "-p", "oj-hosting-probes"])
            .status()
            .unwrap()
            .success());
        let target = std::env::var_os("CARGO_TARGET_DIR").unwrap_or_else(|| "target".into());
        let dylib = workspace.join(target).join("debug").join(if cfg!(windows) {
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

fn descriptors() -> Vec<oj_hosting::PluginDescriptor> {
    oj_hosting::probe_candidate(probe_binary()).expect("probe hostile dylib")
}

fn descriptor(name: &str) -> oj_hosting::PluginDescriptor {
    descriptors().into_iter().find(|d| d.name == name).unwrap()
}

fn process(plugin: &mut HostedPlugin, value: f32) -> Vec<f32> {
    let input = vec![value; 64];
    let mut output = vec![0.0; 64];
    plugin.process(&[&input], &mut [&mut output], 64);
    output
}

#[test]
fn output_guard_scrubs_nan_inf_denormal_and_clamps() {
    // NaN/Inf is garbage: scrubbed AND reported. A denormal is housekeeping on
    // healthy audio: scrubbed, never reported (`oj_hosting::SanitizeReport`).
    for (name, reports_fault) in [("probe-nan", true), ("probe-denormal", false)] {
        let d = descriptor(name);
        let mut plugin = HostedPlugin::load(&d, 48_000.0, 64).unwrap();
        plugin.activate(48_000.0, 64);
        plugin.start_processing();
        let output = process(&mut plugin, 0.25);
        assert!(output.iter().all(|sample| *sample == 0.0));
        assert_eq!(
            plugin.take_output_fault(),
            reports_fault,
            "{name}: guard fault raised iff the output was non-finite"
        );
        assert!(!plugin.take_output_fault(), "fault latch is consumable");
    }
    let mut block = [3.5, 8.0, -9.0];
    let report = oj_hosting::sanitize(&mut block);
    assert!(report.clamped, "over-headroom output is clamped");
    assert!(
        !report.non_finite,
        "a clamp is headroom housekeeping, not a reportable fault"
    );
    assert_eq!(block, [3.5, 4.0, -4.0]);
}

#[test]
fn slow_activation_times_out_while_an_existing_stream_keeps_flowing() {
    let slow = descriptor("probe-slow-activate");
    let gain = descriptor("probe-gain");
    let mut live = HostedPlugin::load(&gain, 48_000.0, 64).unwrap();
    live.activate(48_000.0, 64);
    live.start_processing();
    let worker = std::thread::spawn(move || {
        HostedPlugin::load_with_activation_timeout(&slow, 48_000.0, 64, Duration::from_millis(80))
    });
    let start = Instant::now();
    let mut blocks = 0;
    while start.elapsed() < Duration::from_millis(100) {
        assert!(process(&mut live, 0.25).iter().all(|&v| v == 0.25));
        blocks += 1;
    }
    assert!(blocks > 1);
    assert!(
        worker.join().unwrap().is_err(),
        "slow activation is abandoned"
    );
}

#[test]
fn finite_block_stall_is_measurable_after_the_call_and_state_liar_is_detected() {
    let hang = descriptor("probe-block-hang");
    let mut plugin = HostedPlugin::load(&hang, 48_000.0, 64).unwrap();
    plugin.activate(48_000.0, 64);
    plugin.start_processing();
    let _ = process(&mut plugin, 0.0);
    let start = Instant::now();
    let _ = process(&mut plugin, 0.0);
    assert!(start.elapsed() >= Duration::from_millis(40));

    let liar = descriptor("probe-state-liar");
    let mut liar = HostedPlugin::load(&liar, 48_000.0, 64).unwrap();
    let own = liar.save_state_blob();
    assert!(!liar.restore_state_checked(&own.bytes));
}

#[test]
fn event_flood_is_bounded_and_host_remains_usable() {
    let flood = descriptor("probe-event-flood");
    let mut plugin = HostedPlugin::load(&flood, 48_000.0, 64).unwrap();
    plugin.activate(48_000.0, 64);
    plugin.start_processing();
    let output = process(&mut plugin, 0.125);
    assert!(output.iter().all(|&v| v == 0.125));
    assert!(plugin.take_param_gestures().len() <= 256);
    assert!(
        !plugin.save_state_blob().bytes.is_empty(),
        "project state still saves"
    );
}

#[test]
fn scan_crash_isolated_with_reason_then_benched_and_pardonable() {
    let source = probe_binary();
    let crash = source.parent().unwrap().join("probe-crash-on-scan.clap");
    std::fs::copy(source, &crash).unwrap();
    let store = source.parent().unwrap().join("quarantine.tsv");
    let helper = env!("CARGO_BIN_EXE_oj-hosting-scan-helper");
    // SAFETY: whatever else runs here reads the environment through std, which locks it.
    unsafe { std::env::set_var("OJHOST_SCAN_HELPER", helper) };
    let mut quarantine = Blacklist::load(&store);
    let found = oj_hosting::scan_with(
        &[source.parent().unwrap().to_owned()],
        &mut quarantine,
        None,
    )
    .expect("scanner parent survives child abort");
    // SAFETY: whatever else runs here reads the environment through std, which locks it.
    unsafe { std::env::remove_var("OJHOST_SCAN_HELPER") };
    assert!(found.iter().any(|d| d.name == "probe-gain"));
    let path = crash.to_string_lossy();
    let first = quarantine.entries().find(|e| e.path == path).unwrap();
    assert_eq!(first.crash_count, 1);
    assert!(!first.reason.is_empty());
    quarantine.allow_rescan(&path).unwrap();
    // SAFETY: whatever else runs here reads the environment through std, which locks it.
    unsafe { std::env::set_var("OJHOST_SCAN_HELPER", helper) };
    let _ = oj_hosting::scan_with(
        &[source.parent().unwrap().to_owned()],
        &mut quarantine,
        None,
    )
    .unwrap();
    // SAFETY: whatever else runs here reads the environment through std, which locks it.
    unsafe { std::env::remove_var("OJHOST_SCAN_HELPER") };
    assert!(quarantine
        .entries()
        .find(|e| e.path == path)
        .unwrap()
        .benched());
    quarantine.pardon(&path).unwrap();
    assert!(!quarantine.contains(&path));
}

#[test]
fn abort_child() {
    let Ok(path) = std::env::var("OJHOST_ABORT_PROBE") else {
        return;
    };
    let all = oj_hosting::probe_candidate(Path::new(&path)).unwrap();
    let d = all.iter().find(|d| d.name == "probe-abort").unwrap();
    let mut plugin = HostedPlugin::load(d, 48_000.0, 64).unwrap();
    plugin.activate(48_000.0, 64);
    plugin.start_processing();
    let _ = process(&mut plugin, 0.0);
    let _ = process(&mut plugin, 0.0);
}

#[test]
fn abort_is_recovered_into_quarantine_on_next_launch() {
    let dir = probe_binary().parent().unwrap();
    let marker = dir.join("runtime-crash.marker");
    let store = dir.join("runtime-quarantine.tsv");
    let path = probe_binary().to_string_lossy().into_owned();
    oj_hosting::write_crash_marker(&marker, &path).unwrap();
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "abort_child", "--nocapture"])
        .env("OJHOST_ABORT_PROBE", &path)
        .status()
        .unwrap();
    assert!(
        !status.success(),
        "abort must terminate only the disposable test process"
    );
    let mut quarantine = Blacklist::load(&store);
    assert_eq!(
        oj_hosting::recover_crash_marker(&marker, &mut quarantine).unwrap(),
        Some(path.clone())
    );
    assert!(quarantine.contains(&path));
}
