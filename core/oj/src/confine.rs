//! Confining the compiler that builds a kind.
//!
//! A kind's source is compiled by the host's `rustc`, and source can ask the
//! compiler to read files while it builds. On Linux the compiler therefore
//! runs under Landlock: it can read its own toolchain and the system's
//! libraries, write inside one build folder, and, where the kernel can limit
//! it (Linux 6.7), open no TCP connection. Landlock does not cover UDP, so
//! that much of the network stays reachable.
//! `oj` does this by starting itself again as a helper that gives up those
//! rights and then becomes `rustc`, so no step runs with more than it needs.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The first argument that makes `oj` act as the helper.
pub const HELPER_WORD: &str = "__compile";
/// Printed on the helper's first line of stderr when it could not confine itself.
pub const UNCONFINED: &str = "oj: the compiler is not confined on this system";
/// Set to make a build fail instead of running a compiler that is not confined.
pub const REQUIRE: &str = "OJ_REQUIRE_SANDBOX";

/// System folders a dynamically linked compiler needs to start.
#[cfg(target_os = "linux")]
const SYSTEM: &[&str] = &[
    "/usr",
    "/lib",
    "/lib64",
    "/bin",
    "/etc/ld.so.cache",
    "/dev/null",
    "/nix/store",
];

/// Gives up every right except reading `toolchain` and the system libraries
/// and writing inside `build`. Returns whether the limits are in force.
///
/// The limits count as in force only when the kernel enforces every file
/// right, which needs Landlock's third version (Linux 6.2): before it a
/// process could still cut short a file it may not write. An older kernel
/// gets the limits it does support, and the answer is `false`.
#[cfg(target_os = "linux")]
fn confine(toolchain: &Path, build: &Path) -> Result<bool, String> {
    if restrict(toolchain, build, true).is_ok() {
        return Ok(true);
    }
    restrict(toolchain, build, false).map_err(|e| e.to_string())?;
    Ok(false)
}

/// Applies the limits. With `whole`, fails without changing anything unless
/// the kernel enforces every file right. The TCP limit is added where the
/// kernel has it (Linux 6.7) either way.
#[cfg(target_os = "linux")]
fn restrict(toolchain: &Path, build: &Path, whole: bool) -> Result<(), landlock::RulesetError> {
    use landlock::{
        path_beneath_rules, Access, AccessFs, AccessNet, CompatLevel, Compatible, Ruleset,
        RulesetAttr, RulesetCreatedAttr, ABI,
    };
    let files = AccessFs::from_all(ABI::V3);
    let mut readable: Vec<PathBuf> = SYSTEM.iter().map(PathBuf::from).collect();
    readable.push(toolchain.to_path_buf());
    let level = if whole {
        CompatLevel::HardRequirement
    } else {
        CompatLevel::BestEffort
    };
    Ruleset::default()
        .set_compatibility(level)
        .handle_access(files)?
        .set_compatibility(CompatLevel::BestEffort)
        .handle_access(AccessNet::from_all(ABI::V4))?
        .create()?
        .add_rules(path_beneath_rules(&readable, AccessFs::from_read(ABI::V3)))?
        .add_rules(path_beneath_rules([build], files))?
        .restrict_self()?;
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn confine(_: &Path, _: &Path) -> Result<bool, String> {
    Ok(false)
}

/// The compiler inside a toolchain folder.
pub fn rustc_in(toolchain: &Path) -> PathBuf {
    toolchain
        .join("bin")
        .join(format!("rustc{}", std::env::consts::EXE_SUFFIX))
}

/// The helper: `oj __compile <toolchain> <build> <rustc arguments...>`.
/// Confines this process, then runs the toolchain's `rustc` in it and returns
/// its exit code.
pub fn helper(mut args: impl Iterator<Item = OsString>) -> i32 {
    let (Some(toolchain), Some(build)) = (args.next(), args.next()) else {
        eprintln!("oj {HELPER_WORD} is run by oj itself");
        return 2;
    };
    let (toolchain, build) = (PathBuf::from(toolchain), PathBuf::from(build));
    let confined = confine(&toolchain, &build).unwrap_or(false);
    if !confined {
        if std::env::var_os(REQUIRE).is_some() {
            eprintln!("{UNCONFINED}, and {REQUIRE} is set, so the kind was not built");
            return 1;
        }
        eprintln!("{UNCONFINED}");
    }
    // The limits pass to every process this one starts, so the compiler and
    // its linker run inside them.
    let status = Command::new(rustc_in(&toolchain))
        .args(args)
        .env_clear()
        .env("TMPDIR", &build)
        .status();
    match status {
        Ok(status) => status.code().unwrap_or(1),
        Err(e) => {
            eprintln!("cannot run rustc: {e}");
            1
        }
    }
}
