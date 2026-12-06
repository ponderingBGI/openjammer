//! The old engine's door to plugin hosting.
//!
//! The hosting itself (scanning, loading, the CLAP and JUCE backends) is
//! `oj-hosting`, in the core's workspace (`core/oj-hosting`), which knows no
//! engine. This crate adds what the old engine needs on top of it: a hosted
//! plugin as an [`ojcore::DspInstance`] ([`PluginHostNode`]) minted by an
//! [`ojcore::PluginLoader`] ([`PluginHostLoader`]) registered under the
//! `host.plugin` manifest id, lowering to [`ojproto::PrimitiveKind::PluginHost`],
//! so the engine drives it through the same node surface as a built-in. It
//! re-exports the hosting API, so the desktop app keeps using `ojhost::...`.
//!
//! The features `clap-host` and `juce` turn on the same features of
//! `oj-hosting`; without either, hosting is the scaffold that finds and loads
//! nothing.
//!
//! ```
//! use ojhost::{scan, HostedPlugin};
//! use std::path::PathBuf;
//!
//! // Scanning is always safe: empty in the scaffold, real with a backend on.
//! let found = scan(&[PathBuf::from("/no/such/dir")]).unwrap();
//! assert!(found.is_empty());
//! ```
#![forbid(unsafe_op_in_unsafe_fn)]

mod node;

pub use node::{hosted_plugin_id, PluginHostLoader, PluginHostNode, PLUGIN_HOST_ID};
pub use oj_hosting::{
    arm_fault, candidate_paths, clap_plugin_dirs, clear_crash_marker, default_plugin_dirs,
    default_reliability_dir, probe_candidate, recover_crash_marker, scan, scan_with,
    set_scan_helper_path, take_latency_rescan_request, write_crash_marker, Blacklist, HostError,
    HostedAudioPort, HostedEvent, HostedParam, HostedPlugin, HostedPortConfig, HostedStateBlob,
    HostingBackend, MainThreadWaits, ParamGesture, PluginDescriptor, PluginEditor, PluginFormat,
    PortCounts, ProbeHelperResponse, QuarantineEntry, ScanCache,
};

use ojcore::PluginRegistry;

/// Register one [`PluginHostLoader`] per scanned plugin into `reg`.
///
/// Each hosted plugin registers under a stable unique manifest id derived from
/// `(format, uid, path)`, so multiple scanned plugins can coexist and the native
/// IR can address the exact plugin by manifest id. Returns `0` (and registers
/// nothing) in the scaffold build, since [`scan`] finds no plugins there.
pub fn register_scanned(reg: &mut PluginRegistry, descriptors: &[PluginDescriptor]) -> usize {
    let mut n = 0;
    for desc in descriptors {
        reg.register(Box::new(PluginHostLoader::new(desc.clone())));
        n += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn register_scanned_adds_one_loader_per_descriptor() {
        let mut reg = PluginRegistry::new();
        let descs = vec![PluginDescriptor {
            uid: "com.acme.reverb".into(),
            name: "Acme Reverb".into(),
            vendor: "Acme".into(),
            path: "/p/AcmeReverb.clap".into(),
            format: PluginFormat::Clap,
            is_instrument: false,
            features: vec!["audio-effect".into(), "reverb".into()],
            has_gui: false,
            ports: PortCounts {
                audio_in: 2,
                audio_out: 2,
            },
            audio_ports: Vec::new(),
            port_configs: Vec::new(),
            note_ports: PortCounts::default(),
            param_count: 5,
            params: Vec::new(),
            latency_samples: 0,
            identity: String::new(),
        }];
        let id = hosted_plugin_id(&descs[0]);
        let n = register_scanned(&mut reg, &descs);
        assert_eq!(n, 1);
        assert!(reg.contains(&id));
        assert_eq!(reg.lower(&id), Some(ojproto::PrimitiveKind::PluginHost));
    }

    #[test]
    fn register_scanned_empty_registers_nothing() {
        let mut reg = PluginRegistry::new();
        assert_eq!(register_scanned(&mut reg, &[]), 0);
        assert!(!reg.contains(PLUGIN_HOST_ID));
    }
}
