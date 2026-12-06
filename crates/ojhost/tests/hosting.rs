//! The old engine's node over a real plugin.
//!
//! The hosting alone is tested in core/oj-hosting/tests/hosting.rs. The test
//! here needs an ACTUAL plugin on disk and is `#[ignore]`d: build with a
//! backend feature, point `OJHOST_TEST_PLUGIN` at a real plugin file, and pass
//! `--ignored`:
//!
//! ```text
//! OJHOST_TEST_PLUGIN=/path/to/Synth.clap \
//!   cargo test -p ojhost --features clap-host -- --ignored
//! ```

use std::path::PathBuf;

use ojhost::{scan, HostedPlugin};

/// Load + process a REAL plugin pointed to by `OJHOST_TEST_PLUGIN`. Ignored by
/// default (no plugin in the sandbox); requires a backend feature.
#[test]
#[ignore = "needs a real plugin via OJHOST_TEST_PLUGIN + a backend feature"]
fn load_and_process_real_plugin() {
    let path =
        std::env::var("OJHOST_TEST_PLUGIN").expect("set OJHOST_TEST_PLUGIN to a real plugin file");
    let dir = PathBuf::from(&path)
        .parent()
        .expect("plugin has a parent dir")
        .to_path_buf();

    let found = scan(&[dir]).expect("scan ok");
    let desc = found
        .into_iter()
        .find(|d| d.path == path)
        .expect("scanned the target plugin");

    let plugin = HostedPlugin::load(&desc, 48_000.0, 512).expect("load real plugin");
    // Latency is exposed for PDC; just assert it is queryable.
    let _latency = plugin.latency_samples();

    // Render one silent block through it and ensure no panic.
    let inputs: Vec<Vec<f32>> = vec![vec![0.0; 512]; desc.ports.audio_in as usize];
    let mut outputs: Vec<Vec<f32>> = vec![vec![0.0; 512]; desc.ports.audio_out.max(1) as usize];

    use ojcore::{DspInstance, ProcessCtx};
    let mut node = ojhost::PluginHostNode::new(plugin);
    node.activate(48_000.0, 512);
    let in_refs: Vec<&[f32]> = inputs.iter().map(|c| c.as_slice()).collect();
    let mut out_refs: Vec<&mut [f32]> = outputs.iter_mut().map(|c| c.as_mut_slice()).collect();
    let mut ctx = ProcessCtx {
        inputs: &in_refs,
        outputs: &mut out_refs,
        nframes: 512,
    };
    node.process(&mut ctx);
}
