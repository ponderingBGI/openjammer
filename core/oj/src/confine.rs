//! Confining the compiler that builds a kind.
//!
//! A kind's source is compiled by the host's `rustc`, and source can ask the
//! compiler to read files while it builds. On Linux the compiler therefore
//! runs under Landlock: it can read its own toolchain and the system's
//! libraries and write inside one build folder. Landlock closes TCP only
//! (from Linux 6.7), so the network is closed with a seccomp filter instead,
//! which lets the process open no socket but a local one: no TCP, no UDP.
//! `oj` does this by starting itself again as a helper that gives up those
//! rights and then becomes `rustc`, so no step runs with more than it needs.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The first argument that makes `oj` act as the helper.
pub const HELPER_WORD: &str = "__compile";
/// The word after [`HELPER_WORD`] that asks only whether the compiler would
/// be confined on this system: `oj __compile --can-confine` puts the same
/// limits on itself, says `yes` or `no` and ends. It builds nothing.
pub const CAN_CONFINE: &str = "--can-confine";
/// Printed on the helper's first line of stderr when it could not confine itself.
pub const UNCONFINED: &str = "oj: the compiler is not confined on this system";
/// Set to make a build fail instead of running a compiler that is not confined.
pub const REQUIRE: &str = "OJ_REQUIRE_SANDBOX";
/// The address space, in MiB, the compiler of one kind may take on Linux,
/// with the linker it starts: a hundred times what a small kind takes (the
/// largest shipped kind builds in 512 MiB). A source that asks for more is
/// stopped there, not when the computer runs out.
pub const COMPILE_MEBIBYTES: u64 = 4096;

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
    let (read, write) = ([toolchain.to_path_buf()], [build.to_path_buf()]);
    if restrict(&read, &write, false, true).is_ok() {
        return Ok(close_sockets());
    }
    restrict(&read, &write, false, false).map_err(|e| e.to_string())?;
    close_sockets();
    Ok(false)
}

/// Lets this process, and every one it starts, open no socket but a local
/// one (`AF_UNIX`): no TCP, no UDP, no raw socket. Returns whether the
/// kernel took the filter.
///
/// `io_uring` is closed too, because it can open sockets without the call
/// this filter looks at. A program that tries it is told it is not there
/// and falls back to ordinary calls.
#[cfg(target_os = "linux")]
fn close_sockets() -> bool {
    use seccompiler::{SeccompCmpArgLen, SeccompCmpOp, SeccompCondition, SeccompRule};
    let local = libc::AF_UNIX as u64;
    let not_local = SeccompCondition::new(0, SeccompCmpArgLen::Dword, SeccompCmpOp::Ne, local).ok();
    let not_local = not_local.and_then(|is| SeccompRule::new(vec![is]).ok());
    not_local.is_some_and(|not_local| {
        refuse([
            (libc::SYS_socket, vec![not_local]),
            // No conditions: every call matches.
            (libc::SYS_io_uring_setup, Vec::new()),
        ])
    })
}

/// Lets this process, and every one it starts, change nothing about a file
/// either: whose it is, who may read it, its times, its attributes. Landlock
/// looks at none of these calls. Returns whether the kernel took the filter.
#[cfg(target_os = "linux")]
fn close_changes() -> bool {
    let mut calls = vec![
        libc::SYS_fchmod,
        libc::SYS_fchmodat,
        libc::SYS_fchmodat2,
        libc::SYS_fchown,
        libc::SYS_fchownat,
        libc::SYS_utimensat,
        libc::SYS_setxattr,
        libc::SYS_lsetxattr,
        libc::SYS_fsetxattr,
        libc::SYS_removexattr,
        libc::SYS_lremovexattr,
        libc::SYS_fremovexattr,
    ];
    #[cfg(target_arch = "x86_64")]
    calls.extend([
        libc::SYS_chmod,
        libc::SYS_chown,
        libc::SYS_lchown,
        libc::SYS_utime,
        libc::SYS_utimes,
        libc::SYS_futimesat,
    ]);
    refuse(calls.into_iter().map(|call| (call, Vec::new())))
}

/// Refuses these calls from here on, each when one of its rules matches, or
/// always when it has none.
#[cfg(target_os = "linux")]
fn refuse(calls: impl IntoIterator<Item = (i64, Vec<seccompiler::SeccompRule>)>) -> bool {
    use seccompiler::{apply_filter, BpfProgram, SeccompAction, SeccompFilter};
    let filter = || -> Result<BpfProgram, seccompiler::Error> {
        let arch = std::env::consts::ARCH
            .try_into()
            .map_err(seccompiler::Error::Backend)?;
        let filter = SeccompFilter::new(
            calls.into_iter().collect(),
            SeccompAction::Allow,
            SeccompAction::Errno(libc::EACCES as u32),
            arch,
        )?;
        Ok(filter.try_into()?)
    };
    filter().and_then(|program| apply_filter(&program)).is_ok()
}

#[cfg(not(target_os = "linux"))]
fn close_changes() -> bool {
    false
}

/// Applies the limits. With `whole`, fails without changing anything unless
/// the kernel enforces every file right. Landlock's own TCP limit is added
/// where the kernel has it (Linux 6.7); [`close_sockets`] is what closes the
/// network for good.
#[cfg(target_os = "linux")]
fn restrict(
    read: &[PathBuf],
    write: &[PathBuf],
    net: bool,
    whole: bool,
) -> Result<(), landlock::RulesetError> {
    use landlock::{
        path_beneath_rules, Access, AccessFs, AccessNet, CompatLevel, Compatible, Ruleset,
        RulesetAttr, RulesetCreatedAttr, ABI,
    };
    let files = AccessFs::from_all(ABI::V3);
    let mut readable: Vec<PathBuf> = SYSTEM.iter().map(PathBuf::from).collect();
    readable.extend_from_slice(read);
    let level = if whole {
        CompatLevel::HardRequirement
    } else {
        CompatLevel::BestEffort
    };
    let mut rules = Ruleset::default()
        .set_compatibility(level)
        .handle_access(files)?;
    if !net {
        // A kernel that cannot close the network to a worker has not
        // confined it; for the compiler, which is given no network either
        // way, the README says what stays open.
        rules = rules
            .set_compatibility(CompatLevel::BestEffort)
            .handle_access(AccessNet::from_all(ABI::V4))?;
    }
    rules
        .create()?
        .add_rules(path_beneath_rules(&readable, AccessFs::from_read(ABI::V3)))?
        .add_rules(path_beneath_rules(write, files))?
        .restrict_self()?;
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn confine(_: &Path, _: &Path) -> Result<bool, String> {
    Ok(false)
}

/// Printed on the worker helper's first line of stderr when it could not
/// confine itself.
pub const WORKER_UNCONFINED: &str = "oj: the worker is not confined on this system";
/// Said on the worker helper's standard output, before a tab and why, when
/// it did not start its program: so that a caller tells the helper's own
/// failure from one of the program it runs.
pub const WORKER_REFUSED: &str = "oj-worker-refused";

/// The worker helper: `oj __worker <scratch> <kind folder> net|no-net
/// [--read <folder>]... [--write <folder>]... -- <program> [argument ...]`.
/// Confines this process to the kind's folder, the scratch folder and what
/// was allowed, then runs the program in it and returns its exit code.
///
/// For a plugin host, `--home <folder>` is the plugin's home, and each
/// `--link <place in it> <folder>` one of the person's folders the plugin
/// may use when it is there (see [`crate::plughome`]). With `--home-read`
/// in place of `--home` it may only read them.
pub fn worker_helper(mut args: impl Iterator<Item = OsString>) -> i32 {
    let (Some(scratch), Some(dir), Some(net), Some(must)) =
        (args.next(), args.next(), args.next(), args.next())
    else {
        eprintln!("oj __worker is run by oj itself");
        return 2;
    };
    let mut read = vec![PathBuf::from(dir)];
    let mut write = vec![PathBuf::from(scratch)];
    let mut parent = None;
    let (mut home, mut links, mut looks) = (None, Vec::new(), false);
    let program = loop {
        match (args.next(), args.next()) {
            (Some(flag), Some(path)) if flag == "--read" => read.push(path.into()),
            (Some(flag), Some(path)) if flag == "--write" => write.push(path.into()),
            (Some(flag), Some(path)) if flag == "--home" || flag == "--home-read" => {
                looks = flag == "--home-read";
                home = Some(PathBuf::from(path));
            }
            (Some(flag), Some(place)) if flag == "--link" => {
                links.extend(args.next().map(|real| (place.into(), PathBuf::from(real))))
            }
            (Some(flag), Some(pid)) if flag == "--parent" => {
                parent = pid.to_str().and_then(|pid| pid.parse::<u32>().ok())
            }
            (Some(dashes), Some(program)) if dashes == "--" => break program,
            _ => {
                eprintln!("oj __worker is run by oj itself");
                return 2;
            }
        }
    };
    if !stop_with(parent) {
        eprintln!("oj __worker: the engine that started it has ended");
        return 1;
    }
    let scratch = write.clone();
    if let Some(home) = &home {
        // A limit is on a folder that is there.
        let _ = std::fs::create_dir_all(home);
        write.push(home.clone());
        write.extend(links.iter().map(|(_, real)| real.clone()));
    }
    let mut confined = confine_worker(&read, &write, net == "net");
    if let Some(home) = &home {
        crate::plughome::make(home, &links);
        if looks {
            // The links are there: from here on it is only read. A limit on
            // top of another can but take more away.
            read.push(home.clone());
            read.extend(links.iter().map(|(_, real)| real.clone()));
            confined &= confine_worker(&read, &scratch, net == "net") && close_changes();
        }
    }
    if !confined {
        if must == "must" {
            eprintln!("{WORKER_UNCONFINED}, and {REQUIRE} is set, so it was not started");
            println!("{WORKER_REFUSED}\tit cannot be confined on this system, and it must be");
            return 1;
        }
        eprintln!("{WORKER_UNCONFINED}");
    }
    // The helper becomes the program where the system allows it, so that
    // stopping the worker stops the program and not only this helper. The
    // program is told whether it is confined, so that it can say so.
    let mut run = Command::new(&program);
    run.args(args)
        .env("OJ_CONFINED", if confined { "yes" } else { "no" });
    #[cfg(unix)]
    let failed = std::os::unix::process::CommandExt::exec(&mut run);
    #[cfg(not(unix))]
    let failed = match run.status() {
        Ok(status) => return status.code().unwrap_or(1),
        Err(e) => e,
    };
    let why = format!("cannot run {}: {failed}", PathBuf::from(program).display());
    eprintln!("{why}");
    println!("{WORKER_REFUSED}\t{why}");
    1
}

/// Ask to be told to stop (`SIGTERM`, kept across the program it becomes)
/// when the engine that started it ends, so that a worker does not outlive
/// the engine; the worker then ends what it started. Returns false when
/// `parent` has already ended.
#[cfg(target_os = "linux")]
fn stop_with(parent: Option<u32>) -> bool {
    use rustix::process::{getppid, set_parent_process_death_signal, Signal};
    let Some(parent) = parent else {
        return true;
    };
    let _ = set_parent_process_death_signal(Some(Signal::TERM));
    getppid().is_some_and(|now| now.as_raw_nonzero().get() as u32 == parent)
}

#[cfg(not(target_os = "linux"))]
fn stop_with(_: Option<u32>) -> bool {
    true
}

#[cfg(target_os = "linux")]
fn confine_worker(read: &[PathBuf], write: &[PathBuf], net: bool) -> bool {
    // A worker also reads what programs commonly need to start and to
    // resolve names.
    let mut read = read.to_vec();
    read.extend(["/etc", "/dev/urandom", "/proc/self"].map(PathBuf::from));
    if restrict(&read, write, net, true).is_ok() {
        // A worker that did not ask for the network gets none of it, UDP
        // included, or it does not count as confined.
        return net || close_sockets();
    }
    // An older kernel still applies the limits it has.
    let _ = restrict(&read, write, net, false);
    if !net {
        close_sockets();
    }
    false
}

#[cfg(not(target_os = "linux"))]
fn confine_worker(_: &[PathBuf], _: &[PathBuf], _: bool) -> bool {
    false
}

/// The compiler inside a toolchain folder.
pub fn rustc_in(toolchain: &Path) -> PathBuf {
    toolchain
        .join("bin")
        .join(format!("rustc{}", std::env::consts::EXE_SUFFIX))
}

/// The helper: `oj __compile <toolchain> <build> <rustc arguments...>`.
/// Confines this process, then runs the toolchain's `rustc` in it and returns
/// its exit code. `oj __compile --can-confine` only says whether it can
/// ([`CAN_CONFINE`]).
pub fn helper(mut args: impl Iterator<Item = OsString>) -> i32 {
    let first = args.next();
    if first.as_deref() == Some(std::ffi::OsStr::new(CAN_CONFINE)) {
        let here = std::env::temp_dir();
        let confined = confine(&here, &here).unwrap_or(false);
        println!("{}", if confined { "yes" } else { "no" });
        return 0;
    }
    let (Some(toolchain), Some(build)) = (first, args.next()) else {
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
    if let Err(e) = limit_memory() {
        eprintln!("oj {HELPER_WORD}: cannot limit the compiler's memory: {e}");
        return 1;
    }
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

/// Limit this process, and every one it starts, to [`COMPILE_MEBIBYTES`] of
/// address space. On other systems there is no such limit that the
/// compiler keeps (macOS does not enforce it), so the compiler runs with
/// the build's time limit alone.
#[cfg(target_os = "linux")]
fn limit_memory() -> Result<(), String> {
    use rustix::process::{getrlimit, setrlimit, Resource, Rlimit};
    let wanted = COMPILE_MEBIBYTES << 20;
    // A lower limit already set is kept: a limit is never raised here.
    let now = getrlimit(Resource::As);
    let take = |limit: Option<u64>| Some(limit.map_or(wanted, |l| l.min(wanted)));
    let limit = Rlimit {
        current: take(now.current),
        maximum: take(now.maximum),
    };
    setrlimit(Resource::As, limit).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
fn limit_memory() -> Result<(), String> {
    Ok(())
}
