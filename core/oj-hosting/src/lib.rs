//! Openjammer's host for third-party plugins.
//!
//! Scans for plugins, loads them and runs them: CLAP through `clack`, and
//! VST3 (and AU on macOS) through the bundled JUCE host. It knows no engine.
//! `oj-plughost` runs it in a process of its own for the core's engine, and
//! the old app's `crates/ojhost` wraps a [`HostedPlugin`] as one of its nodes.
//!
//! Native only: this crate is never compiled to `wasm32`. All of Openjammer's
//! C++ is inside it (the JUCE backend).
//!
//! # Backends
//!
//! The default build is a **scaffold** with no dependency on a toolchain:
//! [`scan`] finds nothing and [`HostedPlugin::load`] is
//! [`HostError::Unavailable`], while the descriptors, the scan cache and its
//! quarantine are all there and tested. Real hosting is behind a feature:
//!
//! * `--features clap-host`: CLAP through `clack`, pure Rust.
//! * `--features juce`: the bundled C++ JUCE 8 host (VST3, and AU on macOS),
//!   built by `build.rs` with CMake.
//!
//! `README.md` says how to set them up and what their licences ask.
//!
//! ```
//! use oj_hosting::{scan, HostedPlugin};
//! use std::path::PathBuf;
//!
//! // Scanning is always safe: empty in the scaffold, real with a backend on.
//! let found = scan(&[PathBuf::from("/no/such/dir")]).unwrap();
//! assert!(found.is_empty());
//! ```
#![forbid(unsafe_op_in_unsafe_fn)]

mod backend;
mod descriptor;
mod error;
mod guard;
mod plugin;
mod scan;

pub use backend::take_latency_rescan_request;
pub use backend::{EditorBackend, HostedBackend, HostedEvent, MainThreadWaits, ParamGesture};
pub use descriptor::{
    HostedAudioPort, HostedParam, HostedPortConfig, PluginDescriptor, PluginFormat, PortCounts,
};
pub use error::HostError;
pub use guard::{sanitize, SanitizeReport, DENORMAL_FLOOR, HEADROOM};
pub use plugin::{HostedPlugin, HostedStateBlob, PluginEditor};
pub use scan::{
    candidate_paths, clap_plugin_dirs, clear_crash_marker, default_plugin_dirs,
    default_reliability_dir, probe_candidate, recover_crash_marker, scan, scan_with,
    set_scan_helper_path, write_crash_marker, Blacklist, ProbeHelperResponse, QuarantineEntry,
    ScanCache,
};

/// Which hosting backend this build was compiled with, so a user interface
/// can tell "CLAP only" from "VST3/AU" from "no hosting".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostingBackend {
    /// No backend (default scaffold): scanning is empty, loading is unavailable.
    None,
    /// Pure-Rust CLAP host via `clack`. CLAP only.
    ClapOnly,
    /// JUCE C++ host: VST2 (when owner-provisioned) + VST3 (+ AU on macOS).
    Juce,
}

impl HostingBackend {
    /// The backend compiled into THIS build.
    pub const fn current() -> Self {
        #[cfg(feature = "juce")]
        {
            HostingBackend::Juce
        }
        #[cfg(all(feature = "clap-host", not(feature = "juce")))]
        {
            HostingBackend::ClapOnly
        }
        #[cfg(not(any(feature = "clap-host", feature = "juce")))]
        {
            HostingBackend::None
        }
    }

    /// Stable lowercase slug for the UI / logs: `"none" | "clap" | "juce"`.
    /// Lets the shell report which backend a build actually compiled in (the
    /// signal that tells "no plugins installed" apart from "hosting was never
    /// built into this `bun native` run").
    pub const fn slug(self) -> &'static str {
        match self {
            HostingBackend::None => "none",
            HostingBackend::ClapOnly => "clap",
            HostingBackend::Juce => "juce",
        }
    }

    /// The plugin formats this build can host.
    pub fn formats(self) -> &'static [PluginFormat] {
        match self {
            HostingBackend::None => &[],
            HostingBackend::ClapOnly => &[PluginFormat::Clap],
            #[cfg(target_os = "macos")]
            HostingBackend::Juce => &[PluginFormat::Vst2, PluginFormat::Vst3, PluginFormat::Au],
            #[cfg(not(target_os = "macos"))]
            HostingBackend::Juce => &[PluginFormat::Vst2, PluginFormat::Vst3],
        }
    }
}

/// DEV/TEST ONLY: arm the hosted-plugin crash boundary so the NEXT guarded
/// `processBlock` deliberately faults, to prove the C++ SEH/signal latch on a
/// live machine.
///
/// A **no-op unless** the build has `juce` AND was built with
/// `OJHOST_FAULT_INJECT=1` (build.rs then emits `--cfg oj_fault_inject`). In
/// any other build, every shipped one included, the fault code is not
/// compiled in, so this does nothing and can never crash anything.
pub fn arm_fault() {
    #[cfg(all(feature = "juce", oj_fault_inject))]
    backend::arm_fault();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_backend_matches_features() {
        let b = HostingBackend::current();
        #[cfg(not(any(feature = "clap-host", feature = "juce")))]
        assert_eq!(b, HostingBackend::None);
        #[cfg(all(feature = "clap-host", not(feature = "juce")))]
        assert_eq!(b, HostingBackend::ClapOnly);
        #[cfg(feature = "juce")]
        assert_eq!(b, HostingBackend::Juce);
    }

    #[test]
    fn scaffold_backend_hosts_no_formats() {
        #[cfg(not(any(feature = "clap-host", feature = "juce")))]
        assert!(HostingBackend::current().formats().is_empty());
    }

    #[test]
    fn clap_backend_hosts_clap() {
        #[cfg(all(feature = "clap-host", not(feature = "juce")))]
        assert_eq!(HostingBackend::current().formats(), &[PluginFormat::Clap]);
    }

    #[test]
    fn default_plugin_dirs_are_nonempty_and_clap_shaped() {
        let dirs = default_plugin_dirs();
        assert!(!dirs.is_empty(), "no default plugin dirs for this platform");
        // At least one standard CLAP directory is present.
        assert!(
            dirs.iter().any(|d| {
                let s = d.to_string_lossy().to_lowercase();
                s.contains("clap")
            }),
            "default dirs missing a CLAP path: {dirs:?}"
        );
    }
}
