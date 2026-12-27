//! Finding kinds on disk and building them to WebAssembly.
//!
//! A kind is a folder named after its id that holds `kind.oj` (the manifest),
//! `kind.rs` (the source) and `README.md`, or `kind.sig` in place of
//! `kind.rs`: a program in the small language `oj` compiles itself
//! (`sig.rs`), which needs no compiler on the computer. Folders are searched in order and
//! the first one with a given id wins, so a patch's own `kinds/` folder
//! overrides the user's, which overrides the shipped ones.

use crate::confine::{CAN_CONFINE, COMPILE_MEBIBYTES, HELPER_WORD, REQUIRE, UNCONFINED};
use oj_core::json::quote;
use oj_core::{as_it_runs, parse_kind, KindSpec, Kinds};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// The source every kind is built with. Changing it rebuilds every kind.
pub const PRELUDE: &str = include_str!("kind_prelude.rs");

/// What a kind has besides when its source names `stretch::`: the files that
/// `audio.player` and the clips of a song are stretched with, as they are.
const STRETCH: &str = concat!(
    "mod libm {\n",
    include_str!("kind_libm.rs"),
    "}\nmod attacks {\n",
    include_str!("../../oj-player/src/attacks.rs"),
    "}\nmod stretch {\n",
    include_str!("../../oj-player/src/stretch.rs"),
    "}\n"
);

/// [`STRETCH`] for a source that asks for it, and else nothing.
fn stretch(source: &str) -> &'static str {
    match source.contains("stretch::") {
        true => STRETCH,
        false => "",
    }
}

/// How a kind is compiled. The vector instructions work on four samples at a
/// time, every browser and Wasmtime has them, and they give the same bits on
/// every machine (the relaxed ones do not, and stay off).
const CODEGEN: [&str; 4] = [
    "opt-level=3",
    "panic=abort",
    "strip=symbols",
    "target-feature=+simd128",
];

/// The identity of a kind made of a patch, kept in a folder and not frozen,
/// from the texts of its `kind.oj` and `patch.oj`: what [`Library::identity`]
/// gives for it, so files read from disk can be held to a pin before they
/// are read as a kind.
pub fn patch_identity(manifest: &str, inner: &str) -> [u8; 32] {
    let mut hash = crate::hash::Sha256::default();
    hash.piece(PRELUDE.as_bytes());
    hash.piece(as_it_runs(manifest).as_bytes());
    hash.piece(inner.as_bytes());
    hash.finish()
}

/// Kinds the host provides itself, because they touch the outside world.
const HOST_KINDS: &[&str] = &[
    // Where a patch is heard. Its manifest and README lie in `oj/host`.
    include_str!("../host/audio.out/kind.oj"),
    // What only the headphones hear.
    include_str!("../host/audio.cue/kind.oj"),
    // What a sound card's input takes, in a served patch.
    include_str!("../host/audio.in/kind.oj"),
    // A stream recorded into stored bytes.
    include_str!("../host/audio.recorder/kind.oj"),
    "kind ctl.probe\nclock own\nin rate value default=50 min=1 max=1000 unit=Hz\n\
     in a value\nin b value\nin c value\nin d value",
    "kind ctl.print\nclock own\nin rate value default=10 min=1 max=1000 unit=Hz\n\
     in text value text",
    "kind picture.out\nclock own\nin rate value default=30 min=1 max=240 unit=Hz\n\
     in picture value picture",
    // A picture from a PNG or JPEG file kept beside the patch, read by the
    // host off the engine's thread (`picture_file.rs`).
    include_str!("../host/picture.file/kind.oj"),
    // A camera or another program's picture, and a picture for another
    // program (`video.rs`).
    include_str!("../host/video.in/kind.oj"),
    include_str!("../host/video.out/kind.oj"),
    // Light, sent to lamps over the network (`light.rs`).
    include_str!("../host/light.out/kind.oj"),
    // Sources of notes played live. Their manifests and READMEs lie in
    // `oj/host`, because there is no source to keep beside them.
    include_str!("../host/keys.in/kind.oj"),
    include_str!("../host/midi.in/kind.oj"),
    // And where notes go out, to a synthesizer or a drum machine.
    include_str!("../host/midi.out/kind.oj"),
    // The transport: a patch's clock of beats, played from requests.
    crate::transport::KIND,
    // A whole song or a loop, played in time with the transport.
    oj_player::KIND,
    // A track of the timeline: the notes of a song, played on the transport.
    crate::timeline::KIND,
];

/// How long the compiler may take to build one kind. One that takes longer
/// is stopped, with every process it started, and the kind is not built: a
/// source that keeps the compiler busy (a constant it evaluates for ever)
/// never holds a build for good.
pub const COMPILE_TIME: Duration = Duration::from_secs(30);

static HELPER: OnceLock<PathBuf> = OnceLock::new();
static UNCONFINED_BUILD: AtomicBool = AtomicBool::new(false);

/// Builds kinds through `oj`, the program at this path, so that the compiler
/// runs confined where the system allows it. A program that embeds this
/// library and does not call this builds kinds with an unconfined compiler.
pub fn confine_builds_with(oj: PathBuf) {
    let _ = HELPER.set(oj);
}

/// The file that lists what the person has allowed: `OJ_GRANTS`, or
/// `~/.config/openjammer/grants`, `~` being `HOME`, or on Windows, which has
/// none, `USERPROFILE`. Without either, a file in the folder `oj` runs in.
pub fn grants_file() -> PathBuf {
    config_file("OJ_GRANTS", "grants")
}

/// The file `variable` names, or `name` in the person's own folder, found as
/// [`grants_file`] says.
pub(crate) fn config_file(variable: &str, name: &str) -> PathBuf {
    config_file_in(
        name,
        std::env::var_os(variable),
        std::env::var_os("HOME"),
        std::env::var_os("USERPROFILE"),
    )
}

fn config_file_in(
    name: &str,
    named: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
    profile: Option<std::ffi::OsString>,
) -> PathBuf {
    let set = |value: Option<std::ffi::OsString>| value.filter(|v| !v.is_empty());
    match (named, set(home).or_else(|| set(profile))) {
        (Some(file), _) => PathBuf::from(file),
        (None, Some(home)) => Path::new(&home).join(".config/openjammer").join(name),
        (None, None) => PathBuf::from(format!("openjammer-{name}")),
    }
}

/// Add one line to the grants file unless it is there (see
/// [`crate::change_file`]): a served engine watching the file never ends a
/// running job because its kind looked not allowed.
pub fn add_grant(line: &str) -> Result<(), String> {
    crate::change_file(&grants_file(), |text| {
        if text.lines().any(|l| l.trim() == line) {
            return Ok(None);
        }
        let gap = if text.is_empty() || text.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        Ok(Some(format!("{text}{gap}{line}\n")))
    })
}

/// Whether the person has allowed this version of a kind, whatever is on
/// disk now: the version that runs may be older than the files.
pub fn granted(id: &str, version: &[u8; 32]) -> bool {
    let line = format!("allow {id} {}", crate::hash::hex(version));
    let text = std::fs::read_to_string(grants_file()).unwrap_or_default();
    text.lines().any(|l| l.trim() == line)
}

/// Take back every grant of a kind (`allow <kind> <version>`), whatever its
/// version: in a turn of its own and replaced in one step, as
/// [`add_grant`] writes. Returns how many lines were taken out. A served
/// engine watching the file stops the kind's nodes at its next look.
pub fn revoke_grants(kind: &str) -> Result<usize, String> {
    let file = grants_file();
    let fail = |e: std::io::Error| format!("{}: {e}", file.display());
    let _turn = match std::fs::metadata(&file) {
        Ok(_) => crate::turn(&file).map_err(fail)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(fail(e)),
    };
    let text = std::fs::read_to_string(&file).map_err(fail)?;
    let granted = |line: &str| {
        let mut words = line.split_whitespace();
        words.next() == Some("allow") && words.next() == Some(kind)
    };
    let gone = text.lines().filter(|line| granted(line)).count();
    if gone == 0 {
        return Ok(0);
    }
    let kept: String = (text.lines())
        .filter(|line| !granted(line))
        .map(|line| format!("{line}\n"))
        .collect();
    crate::replace(&file, &kept).map_err(fail)?;
    Ok(gone)
}

/// Where this computer writes down the modules it built itself: the file in
/// `OJ_BUILT`, or `~/.cache/openjammer/built`. Without a home there is no
/// such record, and a held kind is built on every run.
fn built_file() -> Option<PathBuf> {
    if let Some(file) = std::env::var_os("OJ_BUILT") {
        return Some(PathBuf::from(file));
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(Path::new(&home).join(".cache/openjammer/built"))
}

/// A new folder for one build, which only this user can open. It lies beside
/// the list of builds, or in the system's folder for temporary files when
/// there is no home folder: never in a kinds folder, which others may be
/// able to write. A folder that is already there is never taken over.
fn build_folder(built: Option<PathBuf>, turn: &str) -> Result<PathBuf, String> {
    let base = match built {
        Some(file) => file.with_file_name("builds"),
        None => std::env::temp_dir(),
    };
    let mut maker = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut maker, 0o700);
    let build = base.join(format!("openjammer-build.{turn}"));
    let cannot = |e: std::io::Error| format!("cannot create {}: {e}", build.display());
    maker.recursive(true).create(&base).map_err(cannot)?;
    // Whoever owns the folder above, or can write it where it is not
    // sticky, can rename what lies in it. It is looked at before the new
    // folder is made: it belongs to this user or to the system, and no one
    // else can rename in it. Otherwise nothing is built there.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Who this is, read from a file made here just now: the open file
        // is asked, not its name, so a rename cannot answer for it.
        let probe = base.join(format!("openjammer-who.{turn}"));
        let made = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe);
        let me = made.and_then(|file| file.metadata()).map(|m| m.uid());
        let _ = std::fs::remove_file(&probe);
        let me = me.map_err(cannot)?;
        let safe = |above: std::fs::Metadata| {
            let mode = above.mode();
            (above.uid() == me || above.uid() == 0) && (mode & 0o022 == 0 || mode & 0o1000 != 0)
        };
        if !std::fs::metadata(&base).is_ok_and(safe) {
            return Err(format!(
                "{} belongs to or can be written by other users: kinds are not built there. \
                 Set HOME or TMPDIR to a folder only you can write.",
                base.display()
            ));
        }
    }
    maker.recursive(false).create(&build).map_err(cannot)?;
    Ok(build)
}

fn built_line(version: &[u8; 32], module: &[u8]) -> String {
    let mut hash = crate::hash::Sha256::default();
    hash.update(module);
    format!(
        "built {} {}",
        crate::hash::hex(version),
        crate::hash::hex(&hash.finish())
    )
}

/// Whether this computer built exactly this module from this version of a
/// kind.
fn built_here(version: &[u8; 32], module: &[u8]) -> bool {
    let line = built_line(version, module);
    let text = built_file().and_then(|file| std::fs::read_to_string(file).ok());
    text.is_some_and(|text| text.lines().any(|l| l == line))
}

/// Write down that this computer built this module from this version.
fn remember_built(version: &[u8; 32], module: &[u8]) {
    use std::io::Write;
    if built_here(version, module) {
        return;
    }
    let Some(file) = built_file() else { return };
    let _ = file.parent().map_or(Ok(()), std::fs::create_dir_all);
    let opened = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file);
    if let Ok(mut opened) = opened {
        let _ = opened.write_all(format!("{}\n", built_line(version, module)).as_bytes());
    }
}

/// Add every file of a worker's folder to a hash, each with its name. A
/// worker can read and run any file in its folder, so every one of them is
/// part of its version: hidden files and the README too. Only what `kind.oj`
/// says for people is not ([`as_it_runs`]).
pub(crate) fn hash_folder(dir: &Path, hash: &mut crate::hash::Sha256) -> Result<(), String> {
    let mut files = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        let entries =
            std::fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        for entry in entries {
            let path = entry
                .map_err(|e| format!("{}: {e}", folder.display()))?
                .path();
            if path.is_dir() {
                folders.push(path);
            } else {
                files.push(path);
            }
        }
    }
    files.sort();
    for path in files {
        let name = path.strip_prefix(dir).unwrap_or(&path);
        hash.piece(name.to_string_lossy().as_bytes());
        let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        match std::str::from_utf8(&bytes) {
            Ok(manifest) if name == Path::new("kind.oj") => {
                hash.piece(as_it_runs(manifest).as_bytes())
            }
            _ => hash.piece(&bytes),
        };
    }
    Ok(())
}

/// The hash of a worker's folder as it is now, to see that it is still the
/// folder that was allowed.
pub fn folder_now(dir: &Path) -> Result<[u8; 32], String> {
    let mut hash = crate::hash::Sha256::default();
    hash_folder(dir, &mut hash)?;
    Ok(hash.finish())
}

/// Whether a Rust compiler can be run here: the one `OJ_RUSTC` names when
/// it is set, else the `rustc` on the path. One that was found is not asked
/// for again; one that was not is looked for each time, so a compiler
/// installed while `oj serve` runs is found at the next try. Without one, only
/// kinds that are already built can run.
pub fn compiler_present() -> bool {
    static PRESENT: AtomicBool = AtomicBool::new(false);
    if PRESENT.load(Ordering::Relaxed) {
        return true;
    }
    let found = toolchain().is_some()
        || rustc()
            .arg("-V")
            .output()
            .is_ok_and(|out| out.status.success());
    if found {
        PRESENT.store(true, Ordering::Relaxed);
    }
    found
}

/// The key of a module built ahead of time: everything that goes into it,
/// with the interface between host and kind it is built for. A kind whose
/// key changed has to be built again.
pub(crate) fn build_key(manifest: &str, source: &str, wrapper: &str) -> [u8; 32] {
    let mut hash = crate::hash::Sha256::default();
    hash.piece(b"prebuilt")
        .piece(oj_core::abi::VERSION.to_string().as_bytes())
        .piece(CODEGEN.join(" ").as_bytes())
        .piece(PRELUDE.as_bytes())
        .piece(as_it_runs(manifest).as_bytes())
        .piece(source.as_bytes())
        .piece(wrapper.as_bytes());
    hash.finish()
}

/// The key of a kind as it is now, for one built from source.
pub(crate) fn key_now(found: &Found) -> Result<Option<[u8; 32]>, String> {
    let Some(dir) = &found.dir else {
        return Ok(None);
    };
    if found.spec.patch.is_some() || !found.spec.worker.is_empty() || found.module.is_some() {
        return Ok(None);
    }
    let source = found.source(dir)?;
    Ok(Some(build_key(
        &found.manifest,
        &source,
        &found.wrapper(&source),
    )))
}

/// Whether a kind is built here by a confined compiler: there is a helper
/// ([`confine_builds_with`]) and a toolchain for it, and the helper, asked
/// once ([`can_confine`]), says it confines the compiler on this system.
pub fn builds_confined() -> bool {
    static ASKED: OnceLock<bool> = OnceLock::new();
    let (Some(helper), Some(_)) = (HELPER.get(), toolchain()) else {
        return false;
    };
    *ASKED.get_or_init(|| can_confine(helper))
}

/// Whether `oj`, the program at this path, confines the compiler on this
/// system: it is asked (`oj __compile --can-confine`), and tries the same
/// limits a build gets. An `oj` that does not know the question says no.
pub fn can_confine(oj: &Path) -> bool {
    let mut command = Command::new(oj);
    command.arg(HELPER_WORD).arg(CAN_CONFINE).env_clear();
    matches!(
        output_within(command, Duration::from_secs(10)),
        Ok(Some(out)) if out.status.success() && out.stdout.trim_ascii() == b"yes"
    )
}

/// Whether any kind was built by a compiler that was not confined.
pub fn built_unconfined() -> bool {
    UNCONFINED_BUILD.load(Ordering::Relaxed)
}

/// What the compiler keeps of the caller's environment: enough to find its
/// own toolchain.
fn toolchain_env() -> impl Iterator<Item = (std::ffi::OsString, std::ffi::OsString)> {
    const KEEP: [&str; 6] = [
        "PATH",
        "HOME",
        "RUSTUP_HOME",
        "CARGO_HOME",
        "RUSTUP_TOOLCHAIN",
        "TMPDIR",
    ];
    std::env::vars_os().filter(|(k, _)| KEEP.iter().any(|name| k == name))
}

/// The variable that names the Rust compiler to build kinds with, in place
/// of the `rustc` on the path: an app that installed one in a folder of its
/// own sets it.
pub const RUSTC_VARIABLE: &str = "OJ_RUSTC";

/// The compiler `OJ_RUSTC` names, when it is set.
fn named_rustc() -> Option<PathBuf> {
    std::env::var_os(RUSTC_VARIABLE)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// The Rust compiler to ask: the one `OJ_RUSTC` names, else the `rustc` on
/// the path, with almost none of the caller's environment (`RUSTUP_HOME`
/// and `CARGO_HOME` stay, so a rustup proxy finds its toolchain).
fn rustc() -> Command {
    let mut command = Command::new(named_rustc().unwrap_or_else(|| PathBuf::from("rustc")));
    command.env_clear().envs(toolchain_env());
    command
}

/// Why the compiler `OJ_RUSTC` names cannot build, when it is set and
/// cannot: it is never stood in for by the `rustc` on the path.
pub fn named_rustc_problem() -> Option<String> {
    let path = named_rustc()?;
    let named = format!("{RUSTC_VARIABLE} names {}", path.display());
    if !path.is_file() {
        return Some(format!("{named}, which is not there"));
    }
    match rustc().arg("-V").output() {
        Ok(out) if out.status.success() => None,
        Ok(_) => Some(format!("{named}, which does not run as a Rust compiler")),
        Err(e) => Some(format!(
            "{named}, which does not run as a Rust compiler ({e})"
        )),
    }
}

/// Refuses a build whose compiler would not be confined when the caller
/// requires confinement.
fn unconfined_allowed(id: &str, required: bool) -> Result<(), String> {
    if required {
        return Err(format!(
            "kind '{id}' was not built: {UNCONFINED}, and {REQUIRE} is set"
        ));
    }
    Ok(())
}

/// The folder of the toolchain the compiler resolves to (the one `OJ_RUSTC`
/// names, else the `rustc` on the path). One that was found is
/// not asked for again; a missing one is looked for at each build, so a
/// compiler installed while `oj serve` runs is confined like any other.
fn toolchain() -> Option<&'static PathBuf> {
    static TOOLCHAIN: OnceLock<PathBuf> = OnceLock::new();
    if let Some(found) = TOOLCHAIN.get() {
        return Some(found);
    }
    let out = rustc().args(["--print", "sysroot"]).output().ok()?;
    let path = PathBuf::from(String::from_utf8(out.stdout).ok()?.trim());
    if !(out.status.success() && crate::confine::rustc_in(&path).is_file()) {
        return None;
    }
    Some(TOOLCHAIN.get_or_init(|| path))
}

/// A kind and where it came from.
#[derive(Clone)]
pub struct Found {
    /// Its ports.
    pub spec: KindSpec,
    /// Its folder, or `None` for a kind the host provides.
    pub dir: Option<PathBuf>,
    manifest: String,
    /// For a kind made of a patch, the text of its `patch.oj` as it was
    /// read: what runs, and so what its identity is the hash of.
    inner: Option<String>,
    /// For a frozen kind, its built module as it was read: what runs.
    module: Option<Vec<u8>>,
    /// Its source as it was read when it was held (see
    /// [`Library::hold_sources`]): what it is built from then, whatever
    /// the file holds by the time it is. For a written kind whose file
    /// could not be read then, the error of that reading: the held copy
    /// never reads the file again.
    source: Option<Result<Arc<str>, String>>,
    /// Whether it was found among the frozen kinds of a patch.
    frozen: bool,
    /// Whether its source is a `kind.sig`, which `oj` compiles itself.
    sig: bool,
    /// Whether it is a written kind (see [`Found::written`]).
    written: bool,
    /// For a plugin kind, the plugin it stands for. Such a kind has no
    /// folder of source: the host runs it.
    pub plugin: Option<crate::plugins::Plugin>,
}

impl Found {
    /// Take the ports a patch chose for this kind, when it is a plugin's and
    /// the patch did.
    fn take_ports(&mut self, roots: &[PathBuf], id: &str) -> Result<(), String> {
        let Some(plugin) = &self.plugin else {
            return Ok(());
        };
        if let Some(chosen) = crate::plugins::chosen_kind(roots, id, plugin.file.clone()) {
            let (spec, manifest, plugin) = chosen?;
            self.spec = spec;
            self.manifest = manifest;
            self.plugin = Some(plugin);
        }
        Ok(())
    }

    /// A kind the host provides that only one command adds to its own
    /// library, from its manifest: `oj make`'s [`crate::sandbox::GIVEN_KIND`].
    pub fn host(text: &str) -> Result<Found, String> {
        let spec = parse_kind(text).map_err(|errors| {
            let said: Vec<String> = errors.iter().map(ToString::to_string).collect();
            said.join("; ")
        })?;
        Ok(Found {
            spec,
            dir: None,
            manifest: text.to_string(),
            inner: None,
            module: None,
            source: None,
            frozen: false,
            sig: false,
            written: false,
            plugin: None,
        })
    }

    /// Whether this is a frozen kind: one kept beside its patch, which
    /// runs from the module built when the patch was frozen.
    pub fn frozen(&self) -> bool {
        self.frozen
    }

    /// The text of its `kind.oj`.
    pub fn manifest(&self) -> &str {
        &self.manifest
    }

    /// For a kind made of a patch, the text of its `patch.oj`.
    pub fn inner(&self) -> Option<&str> {
        self.inner.as_deref()
    }

    /// Whether its source is a `kind.sig`.
    pub fn is_sig(&self) -> bool {
        self.sig
    }

    /// Whether it is a written kind: one whose id starts with `made.` and
    /// that is built from its `kind.sig` or its `kind.rs`, which runs only
    /// once the person allowed this version of it (`oj grant`), as a worker
    /// does.
    pub fn written(&self) -> bool {
        self.written
    }

    /// The file its source is in: `kind.sig` or `kind.rs`.
    pub fn body(&self) -> &'static str {
        match self.sig {
            true => "kind.sig",
            false => "kind.rs",
        }
    }

    /// What is built around its source: the crate root for a `kind.rs`, the
    /// compiler's own version for a `kind.sig`.
    fn wrapper(&self, source: &str) -> String {
        match self.sig {
            true => crate::sig::WRAPPER.to_string(),
            false => wrapper(&self.spec, source),
        }
    }

    /// The text of its source: the one held (or the error of reading it),
    /// else the file's now.
    fn source(&self, dir: &Path) -> Result<String, String> {
        match &self.source {
            Some(held) => held.as_deref().map(str::to_string).map_err(Clone::clone),
            None => read_source(&dir.join(self.body())),
        }
    }

    /// Read the kind's source body if it is backed by a folder or held source.
    pub(crate) fn body_text(&self) -> Option<String> {
        let dir = self.dir.as_deref()?;
        self.source(dir).ok()
    }
}

/// The text of a kind's source file now.
fn read_source(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Run `command` with its outputs taken, for at most `limit`: `None` when
/// it ran out of time. It is then killed with every process it started: on
/// Unix it leads a process group of its own, and the whole group is killed.
/// Elsewhere only the process itself is killed. The limit holds for its
/// outputs too: a process it started that keeps them open past the limit
/// (one that left the group, or any one where only the process itself is
/// killed) is not waited for, and the run ran out of time.
pub(crate) fn output_within(
    mut command: Command,
    limit: Duration,
) -> std::io::Result<Option<std::process::Output>> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::mpsc;
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = crate::background::spawn(command)?;
    let started = Instant::now();
    let deadline = started + limit;
    // Both outputs are read as they come, so that a process that says much
    // never waits for room in a pipe. Each reader sends what it read once
    // its pipe closes; one whose pipe never closes is left behind, and ends
    // when it does.
    let (read, outputs) = mpsc::channel::<(bool, Vec<u8>)>();
    let reader = |pipe: Option<Box<dyn Read + Send>>, err: bool| {
        let read = read.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            let _ = read.send((err, bytes));
        });
    };
    reader(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
        false,
    );
    reader(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
        true,
    );
    drop(read);
    #[cfg(unix)]
    let group = rustix::process::Pid::from_child(&child);
    let kill_group = || {
        #[cfg(unix)]
        let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
    };
    let mut pause = Duration::from_millis(1);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        let Some(left) = deadline.checked_duration_since(Instant::now()) else {
            break None;
        };
        std::thread::sleep(pause.min(left));
        pause = (pause * 2).min(Duration::from_millis(20));
    };
    let Some(status) = status else {
        kill_group();
        let _ = child.kill();
        let _ = child.wait();
        return Ok(None);
    };
    // It ended: its outputs are taken as they close, until the limit.
    let (mut stdout, mut stderr) = (None, None);
    while stdout.is_none() || stderr.is_none() {
        let left = deadline.saturating_duration_since(Instant::now());
        match outputs.recv_timeout(left) {
            Ok((false, bytes)) => stdout = Some(bytes),
            Ok((true, bytes)) => stderr = Some(bytes),
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // Something it started keeps them open: whatever is left
                // of its group goes, and the readers are left behind.
                kill_group();
                return Ok(None);
            }
        }
    }
    Ok(Some(std::process::Output {
        status,
        stdout: stdout.unwrap_or_default(),
        stderr: stderr.unwrap_or_default(),
    }))
}

/// Every kind visible from a set of folders. A clone keeps the kinds as
/// they were read (manifests, the patches of kinds made of one, frozen
/// modules and pins), but a kind of code is built from its `kind.rs` as the
/// file is when it is built, unless its source was held first with
/// [`Library::hold_sources`]: a render on a thread of its own holds those
/// of its patch's kinds when it is asked for.
#[derive(Clone)]
pub struct Library {
    /// Kinds by id. Shared by the copies of this library: with some plugins
    /// there are thousands of ports, too many to copy between two blocks.
    pub kinds: BTreeMap<String, Arc<Found>>,
    /// What is known of the workflows of this computer's ComfyUI beside
    /// their kinds, as the last look at it left it.
    pub(crate) shelf: crate::comfy::scan::Shelf,
    /// Folders that look like kinds but are broken, with the reason.
    pub problems: Vec<String>,
    /// The kinds that are held to a version, with its hash: set when the
    /// pins were checked. Such a kind is built only from that version.
    pub(crate) held: BTreeMap<String, [u8; 32]>,
    /// The modules built ahead of time for the shipped kinds, and the folder
    /// of kinds they are for. `None` builds every kind here.
    pub(crate) prebuilt: Option<Prebuilt>,
    /// Shared copy of the manifests built once when discovered, so callers do
    /// not clone every plugin's ports on scans, edits, or renders.
    pub(crate) cached_specs: Option<Arc<Kinds>>,
}

/// Where the modules built ahead of time lie, and which kinds they serve.
#[derive(Debug, Clone)]
pub(crate) struct Prebuilt {
    /// The folder with `index` and a `<kind>.wasm` for each kind.
    pub(crate) dir: PathBuf,
    /// The folder of shipped kinds: only a kind found in it may run from a
    /// module of `dir`.
    pub(crate) serves: PathBuf,
}

/// What a served engine knows of a written kind's version on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenVersion {
    /// The SHA-256 of its two texts as read: `kind.oj`, a NUL, its
    /// `kind.sig` or `kind.rs` (neither may hold a NUL). Whoever wrote them can tell this version
    /// from another without the prelude the grant's hash also holds.
    pub texts: [u8; 32],
    /// Why this version does not build, as [`Library::wasm`] says it; none
    /// while it is not built until it is allowed
    /// ([`Library::built_only_once_allowed`]).
    pub problem: Option<String>,
}

/// How the id of a written kind starts: a `kind.sig` kind has such an id,
/// so that a kind someone wrote never takes the place of a shipped one, and
/// a `kind.rs` kind with such an id is a written kind too.
pub const WRITTEN_PREFIX: &str = "made.";

/// The file in a folder of prebuilt modules that lists them.
pub const PREBUILT_INDEX: &str = "index";

/// The first line of a prebuilt index.
pub(crate) const PREBUILT_HEADER: &str = "oj prebuilt 1";

/// Where the modules built ahead of time for the shipped kinds lie:
/// `OJ_PREBUILT`, or `prebuilt` beside the shipped `kinds` folder.
pub fn prebuilt_root() -> PathBuf {
    match std::env::var_os("OJ_PREBUILT") {
        Some(dir) => PathBuf::from(dir),
        None => shipped_root()
            .parent()
            .map_or_else(|| PathBuf::from("prebuilt"), |home| home.join("prebuilt")),
    }
}

/// Where the sounds of the shipped instruments lie, each file named by the
/// SHA-256 of its bytes: `OJ_SOUNDS`, or `sounds` beside the shipped `kinds`
/// folder.
pub fn shipped_sounds() -> PathBuf {
    match std::env::var_os("OJ_SOUNDS") {
        Some(dir) => PathBuf::from(dir),
        None => shipped_root().with_file_name("sounds"),
    }
}

/// What the folder of prebuilt modules has for one kind.
pub(crate) enum Ahead {
    /// A module built from exactly this source, checked against the index.
    Module(Vec<u8>),
    /// None that may run, and why not.
    Not(String),
}

/// One line of a prebuilt index: the kind, the key of what it was built
/// from, and the SHA-256 of its module.
pub(crate) struct Entry {
    pub(crate) key: String,
    pub(crate) module: String,
}

/// Read a prebuilt index. A folder without one, or with one for another
/// interface, has nothing to give.
pub(crate) fn read_index(dir: &Path) -> Result<BTreeMap<String, Entry>, String> {
    let file = dir.join(PREBUILT_INDEX);
    let text = std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    let mut lines = text.lines();
    if lines.next() != Some(PREBUILT_HEADER) {
        return Err(format!(
            "{} is not an index of prebuilt kinds",
            file.display()
        ));
    }
    let interface = format!("interface {}", oj_core::abi::VERSION);
    if lines.next() != Some(interface.as_str()) {
        return Err(format!(
            "{} was built for another version of oj",
            file.display()
        ));
    }
    let mut entries = BTreeMap::new();
    for (n, line) in lines.enumerate() {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            [] => {}
            ["kind", id, key, module] => {
                entries.insert(
                    id.to_string(),
                    Entry {
                        key: key.to_string(),
                        module: module.to_string(),
                    },
                );
            }
            _ => return Err(format!("{}: line {} is not a kind", file.display(), n + 3)),
        }
    }
    Ok(entries)
}

/// Where the shipped kinds are: beside an installed `oj`, or in the source
/// tree.
pub fn shipped_root() -> PathBuf {
    let exe = std::env::current_exe().ok();
    let root = shipped_in(std::env::var_os("OJ_HOME"), exe.as_deref());
    root.canonicalize().unwrap_or(root)
}

/// The shipped kinds for `OJ_HOME` and the program that runs: `kinds` in
/// `OJ_HOME`; else `share/kinds` beside the folder that holds the program,
/// as an unpacked `oj-<version>/bin/oj` has them, when it is there; else the
/// source tree `oj` was built from. The prebuilt modules and the shipped
/// sounds follow, as `prebuilt` and `sounds` beside the folder found.
fn shipped_in(home: Option<std::ffi::OsString>, exe: Option<&Path>) -> PathBuf {
    if let Some(home) = home {
        return Path::new(&home).join("kinds");
    }
    let beside = (exe.and_then(Path::parent).and_then(Path::parent))
        .map(|top| top.join("share").join("kinds"))
        .filter(|kinds| kinds.is_dir());
    beside.unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../kinds"))
}

/// Where the frozen kinds of a patch are kept: beside it, with `.frozen`
/// added.
pub fn frozen_root(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".frozen");
    PathBuf::from(name)
}

/// The file in a folder of frozen kinds that says which interface between
/// host and kind its modules were built for.
pub const FROZEN_FOR: &str = "interface";

/// Whether a folder of kinds holds frozen ones: its name says so.
fn holds_frozen(root: &Path) -> bool {
    root.extension().is_some_and(|ending| ending == "frozen")
}

/// The folders to search for a patch at `patch`, nearest first: its frozen
/// kinds come before every other.
pub fn roots(patch: Option<&Path>, extra: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(patch) = patch {
        roots.push(frozen_root(patch));
    }
    if let Some(dir) = patch.and_then(Path::parent) {
        roots.push(dir.join("kinds"));
    }
    roots.extend(extra.iter().cloned());
    if let Some(list) = std::env::var_os("OJ_KINDS") {
        roots.extend(std::env::split_paths(&list));
    }
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(Path::new(&home).join(".config/openjammer/kinds"));
    }
    // The plugins found on this computer, and then the copies of their
    // manifests a patch keeps, which stand in for a plugin that is missing.
    roots.extend(crate::plugins::index_dir());
    // The workflows of this computer's ComfyUI.
    roots.extend(crate::comfy::index_dir());
    if let Some(patch) = patch {
        roots.push(crate::plugins::kept_dir(patch));
    }
    roots.push(shipped_root());
    // Clean paths read better in listings and errors.
    roots
        .into_iter()
        .map(|r| r.canonicalize().unwrap_or(r))
        .collect()
}

impl Library {
    /// Read every kind folder under `roots`. The first id found wins.
    pub fn discover(roots: &[PathBuf]) -> Library {
        let mut lib = Library {
            kinds: BTreeMap::new(),
            shelf: crate::comfy::shelf(roots),
            problems: Vec::new(),
            held: BTreeMap::new(),
            prebuilt: Some(Prebuilt {
                dir: prebuilt_root(),
                serves: shipped_root(),
            }),
            cached_specs: None,
        };
        for text in HOST_KINDS {
            let spec = parse_kind(text).expect("host kind manifests are valid");
            lib.kinds.insert(
                spec.id.clone(),
                Arc::new(Found {
                    spec,
                    dir: None,
                    manifest: text.to_string(),
                    inner: None,
                    module: None,
                    source: None,
                    frozen: false,
                    sig: false,
                    written: false,
                    plugin: None,
                }),
            );
        }
        // Plugins whose file is gone, kept for after every root.
        let mut gone: Vec<Found> = Vec::new();
        for root in roots {
            // A root that does not exist is normal: most are optional. One that
            // exists and cannot be read would silently hand its kinds' names to
            // a later root, so it is reported.
            let entries = match std::fs::read_dir(root) {
                Ok(entries) => entries,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => {
                    lib.problems.push(format!("{}: {e}", root.display()));
                    continue;
                }
            };
            // Frozen modules were built for one interface between host and
            // kind. Built for another, none of them is taken.
            let frozen = holds_frozen(root);
            if frozen {
                let said = std::fs::read_to_string(root.join(FROZEN_FOR)).unwrap_or_default();
                if said.trim() != oj_core::abi::VERSION.to_string() {
                    lib.problems.push(format!(
                        "{}: these kinds were frozen for another version of oj and are not used: freeze the patch again",
                        root.display()
                    ));
                    continue;
                }
            }
            let mut dirs: Vec<PathBuf> = Vec::new();
            for entry in entries {
                match entry {
                    // A plugin's kind is read by itself, beside the others.
                    Ok(entry) if entry.path().join(crate::plugins::PLUGIN_FILE).is_file() => {
                        let dir = entry.path();
                        match crate::plugins::read_kind(&dir) {
                            Ok((spec, manifest, mut plugin)) => {
                                let found = |plugin| Found {
                                    spec,
                                    dir: None,
                                    manifest,
                                    inner: None,
                                    module: None,
                                    source: None,
                                    frozen: false,
                                    sig: false,
                                    written: false,
                                    plugin: Some(plugin),
                                };
                                // A plugin whose file is gone is missing: a
                                // copy a patch keeps stands in for it first.
                                match plugin.file.as_deref().is_some_and(|f| !f.exists()) {
                                    true => {
                                        plugin.file = None;
                                        gone.push(found(plugin));
                                    }
                                    false => {
                                        let found = found(plugin);
                                        lib.kinds
                                            .entry(found.spec.id.clone())
                                            .or_insert(found.into());
                                    }
                                }
                            }
                            // A kind of source may keep a file of that name.
                            Err(_) if dir.join("kind.oj").is_file() && read(&dir).is_ok() => {
                                dirs.push(dir)
                            }
                            Err(problem) => {
                                lib.problems.push(format!("{}: {problem}", dir.display()))
                            }
                        }
                    }
                    Ok(entry) if entry.path().join("kind.oj").is_file() => dirs.push(entry.path()),
                    Ok(_) => {}
                    Err(e) => lib.problems.push(format!("{}: {e}", root.display())),
                }
            }
            dirs.sort();
            for dir in dirs {
                match read(&dir).and_then(|found| with_module(found, &dir, frozen)) {
                    Ok(found) if crate::comfy::follows_index(&found.spec.id, &dir) => {}
                    Ok(found) => {
                        lib.kinds
                            .entry(found.spec.id.clone())
                            .or_insert(found.into());
                    }
                    Err(problem) => lib.problems.push(format!("{}: {problem}", dir.display())),
                }
            }
        }
        for found in gone {
            lib.kinds
                .entry(found.spec.id.clone())
                .or_insert(found.into());
        }
        // A patch may have chosen which parameters of a plugin are its
        // ports: the kind is made again with those.
        for (id, found) in lib.kinds.iter_mut() {
            lib.problems
                .extend(Arc::make_mut(found).take_ports(roots, id).err());
        }
        lib.cached_specs = Some(Arc::new(lib.specs()));
        lib
    }

    /// The manifests alone, as the core wants them.
    pub fn specs(&self) -> Kinds {
        self.kinds
            .iter()
            .map(|(id, f)| (id.clone(), f.spec.clone()))
            .collect()
    }

    /// The manifests shared by `Arc`, reusing the copy built on discovery when
    /// available so scans, edits, and renders avoid cloning plugin port lists.
    pub fn shared_specs(&self) -> Arc<Kinds> {
        match &self.cached_specs {
            Some(specs) => Arc::clone(specs),
            None => Arc::new(self.specs()),
        }
    }

    /// Put a kind back in place and drop any cached specs.
    pub(crate) fn replace_kind(&mut self, id: String, found: Arc<Found>) {
        self.kinds.insert(id, found);
        self.cached_specs = None;
    }

    /// Read the source of each of `ids` that is built from one, and build
    /// it from that text from now on, whatever the file holds later. A
    /// written kind whose file cannot be read keeps that error: it is never
    /// named, checked or built from a later reading. Any other kind whose
    /// file cannot be read is left to fail when it is built.
    pub fn hold_sources<'a>(&mut self, ids: impl IntoIterator<Item = &'a str>) {
        for id in ids {
            let Some(found) = self.kinds.get_mut(id).map(Arc::make_mut) else {
                continue;
            };
            let code = found.spec.patch.is_none() && found.spec.worker.is_empty();
            if let (Some(dir), true, None) = (&found.dir, code, &found.source) {
                match read_source(&dir.join(found.body())) {
                    Ok(text) => found.source = Some(Ok(text.into())),
                    Err(e) if found.written() => found.source = Some(Err(e)),
                    Err(_) => {}
                }
            }
        }
    }

    /// The written kinds among `ids`, each with its source read once
    /// now (unless it was held already): the version whose grant is looked
    /// up is then the very text that is built and run, whatever the file
    /// holds by then. The pins and the modules built ahead of time are
    /// this library's.
    pub fn held_written<'a>(&self, ids: impl IntoIterator<Item = &'a String>) -> Library {
        let mut written = Library {
            shelf: Default::default(),
            kinds: BTreeMap::new(),
            problems: Vec::new(),
            held: self.held.clone(),
            prebuilt: self.prebuilt.clone(),
            cached_specs: None,
        };
        for id in ids {
            if let Some(found) = self.kinds.get(id).filter(|found| found.written()) {
                written.kinds.insert(id.clone(), found.clone());
            }
        }
        let ids: Vec<String> = written.kinds.keys().cloned().collect();
        written.hold_sources(ids.iter().map(String::as_str));
        written
    }

    /// Each written kind's version on disk and whether it builds: its
    /// source read once (see [`Library::held_written`]), so that the hash
    /// and the build are of the same text. It reads files and compiles, so a
    /// served engine asks for it from the thread that watches them.
    pub fn written_versions(&self) -> BTreeMap<String, WrittenVersion> {
        let ids: Vec<String> = (self.kinds.iter())
            .filter(|(_, found)| found.written())
            .map(|(id, _)| id.clone())
            .collect();
        let held = self.held_written(&ids);
        (held.kinds.iter())
            .map(|(id, found)| {
                let source = match &found.source {
                    Some(Ok(text)) => text.as_bytes(),
                    _ => &[],
                };
                let mut texts = crate::hash::Sha256::default();
                texts
                    .update(found.manifest.as_bytes())
                    .update(b"\0")
                    .update(source);
                // One that waits for its grant to be built at all has no
                // build problem to say yet.
                let built = !held.built_only_once_allowed(id);
                let version = WrittenVersion {
                    texts: texts.finish(),
                    problem: built.then(|| held.wasm(id).err()).flatten(),
                };
                (id.clone(), version)
            })
            .collect()
    }

    /// The hash of everything a kind is built from: the prelude, its
    /// manifest and its source.
    pub fn identity(&self, id: &str) -> Result<[u8; 32], String> {
        let found = self
            .kinds
            .get(id)
            .ok_or_else(|| format!("unknown kind '{id}'"))?;
        let read =
            |path: &Path| std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()));
        if let Some(dir) = &found.dir
            && found.spec.patch.is_none()
            && found.spec.worker.is_empty()
        {
            return Ok(version(found, found.source(dir)?.as_bytes()));
        }
        if let (Some(_), Some(text), false) = (&found.dir, &found.inner, found.frozen)
            && found.spec.patch.is_some()
        {
            return Ok(patch_identity(&found.manifest, text));
        }
        let mut hash = crate::hash::Sha256::default();
        // A frozen kind made of a patch is its manifest and that patch: it
        // does not change with the host that runs it.
        match found.frozen {
            true => hash.piece(b"frozen"),
            false => hash.piece(PRELUDE.as_bytes()),
        };
        hash.piece(as_it_runs(&found.manifest).as_bytes());
        match &found.dir {
            None => {}
            // The patch inside was read when the kinds were found: that
            // text runs, so that text is hashed, not the file as it is now.
            Some(dir) if found.spec.patch.is_some() => match &found.inner {
                Some(text) => drop(hash.piece(text.as_bytes())),
                None => drop(hash.piece(&read(&dir.join("patch.oj"))?)),
            },
            Some(dir) => hash_folder(dir, &mut hash)?,
        }
        Ok(hash.finish())
    }

    /// Read one kind made of a patch again from its folder, after its
    /// `kind.oj` or `patch.oj` was changed here: cheaper than finding every
    /// kind again, and the same for that kind. A kind that is not made of a
    /// patch, or not of a folder, is refused, and so is a folder that no
    /// longer reads: the kind is then as it was.
    pub fn reread(&mut self, id: &str) -> Result<(), String> {
        let found = self
            .kinds
            .get(id)
            .ok_or_else(|| format!("unknown kind '{id}'"))?;
        let dir = match (&found.dir, &found.spec.patch, found.frozen) {
            (Some(dir), Some(_), false) => dir.clone(),
            _ => return Err(format!("'{id}' is not a kind made of a patch in a folder")),
        };
        let again = read(&dir)?;
        if again.spec.id != id || again.spec.patch.is_none() {
            return Err(format!("'{id}' is no longer a kind made of a patch"));
        }
        self.kinds.insert(id.to_string(), again.into());
        self.cached_specs = None;
        Ok(())
    }

    /// Take in a kind made of a patch whose folder was made just now: cheaper
    /// than finding every kind again, and the same when no kind is called that.
    pub fn take_in(&mut self, id: &str, dir: &Path) -> Result<(), String> {
        let found = read(dir)?;
        if found.spec.id != id || found.spec.patch.is_none() || self.kinds.contains_key(id) {
            return Err(format!("'{id}' is not a new kind made of a patch"));
        }
        self.kinds.insert(id.to_string(), found.into());
        self.cached_specs = None;
        Ok(())
    }

    /// Read the ports a patch chose for one plugin kind again, after they
    /// were changed here: cheaper than finding every kind again (there can
    /// be hundreds of plugins), and the same for that kind.
    pub fn take_ports(&mut self, id: &str, roots: &[PathBuf]) -> Result<(), String> {
        let found = (self.kinds.get_mut(id)).ok_or_else(|| format!("unknown kind '{id}'"))?;
        let res = Arc::make_mut(found).take_ports(roots, id);
        self.cached_specs = None;
        res
    }

    /// Whether the person has allowed this exact version of a kind to run
    /// its worker with what its manifest needs.
    pub fn allowed(&self, id: &str) -> Result<bool, String> {
        Ok(self.is_own_workflow(id) || granted(id, &self.identity(id)?))
    }

    /// Whether a kind is a workflow of this computer's own ComfyUI, which
    /// runs without being allowed first ([`crate::comfy::is_own`]).
    fn is_own_workflow(&self, id: &str) -> bool {
        id.starts_with(crate::comfy::PREFIX)
            && (self.kinds.get(id))
                .filter(|found| crate::comfy::is_worker(&found.spec.worker))
                .and_then(|found| found.dir.as_deref())
                .is_some_and(crate::comfy::is_own)
    }

    /// Whether a written `kind.rs` is not built at all until its version on
    /// disk is allowed: the compiler here is not confined
    /// ([`builds_confined`]), and its source is never handed to it before
    /// the person allowed it. A confined compiler builds it before, so that
    /// what does not build says why first.
    pub fn built_only_once_allowed(&self, id: &str) -> bool {
        let Some(found) = self.kinds.get(id) else {
            return false;
        };
        if !found.written() || found.sig {
            return false;
        }
        let allowed = self.identity(id).is_ok_and(|version| granted(id, &version));
        !allowed && !builds_confined()
    }

    /// The worker kinds and written kinds whose version on disk the person
    /// has allowed now: the grants read once, each such kind hashed once. It
    /// reads files, so a served engine asks for it from the thread that
    /// watches them, never for each request.
    pub fn allowed_workers(&self) -> BTreeSet<String> {
        let text = std::fs::read_to_string(grants_file()).unwrap_or_default();
        let grants: BTreeSet<&str> = text.lines().map(str::trim).collect();
        (self.kinds.iter())
            .filter(|(_, found)| !found.spec.worker.is_empty() || found.written())
            .filter(|(id, _)| {
                if self.is_own_workflow(id) {
                    return true;
                }
                self.identity(id).is_ok_and(|version| {
                    grants.contains(format!("allow {id} {}", crate::hash::hex(&version)).as_str())
                })
            })
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Allow this exact version of a kind to run its worker. A changed kind
    /// is a different version and has to be allowed again.
    pub fn allow(&self, id: &str) -> Result<(), String> {
        self.allow_version(id, &self.identity(id)?)
    }

    /// Allow the version `version` of a kind, the one the person was shown:
    /// written as it is, not looked up again, so that a kind changed since
    /// is not the one allowed.
    pub fn allow_version(&self, id: &str, version: &[u8; 32]) -> Result<(), String> {
        add_grant(&format!("allow {id} {}", crate::hash::hex(version)))
    }

    /// The program that starts confined workers, when there is one.
    pub fn helper() -> Option<&'static PathBuf> {
        HELPER.get()
    }

    /// The WebAssembly module for a kind, built now if its source changed.
    /// Returns the bytes and how long the compiler ran (zero on a cache hit).
    ///
    /// A shipped kind that is not held to a version runs from the module
    /// built ahead of time for its source when there is one, so an installed
    /// app needs no compiler. An edited one is built here, and where there
    /// is no compiler it is refused with the reason.
    pub fn wasm(&self, id: &str) -> Result<(Vec<u8>, Duration), String> {
        self.wasm_with(id, compiler_present)
    }

    /// The module built ahead of time for a kind, if one may run for it.
    /// `key` is the key of the source it would be built from now.
    pub(crate) fn ahead(&self, id: &str, found: &Found, key: &[u8; 32]) -> Ahead {
        let Some(prebuilt) = &self.prebuilt else {
            return Ahead::Not("no modules built ahead of time are looked for".into());
        };
        // A written kind runs only what `oj` compiled from it here.
        if found.written() {
            return Ahead::Not("it is a written kind, which oj compiles itself".into());
        }
        // Only the shipped kinds are built ahead, and a kind of the same
        // name in any other folder is not theirs to run.
        if !found
            .dir
            .as_ref()
            .is_some_and(|dir| dir.starts_with(&prebuilt.serves))
        {
            return Ahead::Not(
                "it is not one of the shipped kinds, the only ones built ahead of time".into(),
            );
        }
        // A pinned kind runs only from what this computer built from the
        // version that was looked at, or from a frozen patch.
        if self.held.contains_key(id) {
            return Ahead::Not(
                "it is pinned, and a pinned kind does not run from a module built ahead of time \
                 (freeze the patch on a computer with a compiler to play it here)"
                    .into(),
            );
        }
        let entries = match read_index(&prebuilt.dir) {
            Ok(entries) => entries,
            Err(e) => return Ahead::Not(format!("no module was built ahead of time for it ({e})")),
        };
        let Some(entry) = entries.get(id) else {
            return Ahead::Not("no module was built ahead of time for it".into());
        };
        if entry.key != crate::hash::hex(key) {
            return Ahead::Not(
                "its source is not the one its module was built ahead of time from (it was edited)"
                    .into(),
            );
        }
        let file = prebuilt.dir.join(format!("{id}.wasm"));
        match std::fs::read(&file) {
            Ok(bytes) if crate::hash::hex(&crate::hash::of(&bytes)) == entry.module => {
                Ahead::Module(bytes)
            }
            Ok(_) => Ahead::Not(format!(
                "{} is not the module its index lists",
                file.display()
            )),
            Err(e) => Ahead::Not(format!("{}: {e}", file.display())),
        }
    }

    /// [`Library::wasm`], asking `compiler` whether a kind can be built here.
    pub(crate) fn wasm_with(
        &self,
        id: &str,
        compiler: impl Fn() -> bool,
    ) -> Result<(Vec<u8>, Duration), String> {
        let found = self
            .kinds
            .get(id)
            .ok_or_else(|| format!("unknown kind '{id}'"))?;
        let dir = found
            .dir
            .as_ref()
            .ok_or_else(|| format!("'{id}' is provided by the host and has no module"))?;
        let source = found.source(dir)?;
        if (found.module.is_some() && !found.written()) || found.sig {
            // A frozen kind is not built: its module is what was pinned. A
            // kind.sig is read by oj's own compiler, which reaches nothing.
            // A frozen written kind.rs is compiled again (its module is never
            // taken), so its source is checked as any other.
        } else if let Some(word) = build_time_reach(&source) {
            return Err(format!(
                "kind '{id}': kind.rs uses `{word}`, which can read files or the environment while \
                 the kind is built. A kind is one file that reaches nothing outside itself; \
                 rename the identifier if this is a false match."
            ));
        }
        // The version of the text that is built here. A kind that is held to
        // a version is built from that version only: the file may have
        // changed since the pins were checked.
        let version = version(found, source.as_bytes());
        let held = self.held.get(id);
        if held.is_some_and(|held| *held != version) {
            return Err(format!(
                "kind '{id}' changed after its pin was checked: it is not built"
            ));
        }
        // A written kind runs only what `oj` compiled from the version that
        // was allowed: a module that came with its folder (a frozen one, or
        // one built ahead of time) is never taken for it, and one in the
        // cache only when this computer's record says it built it from this
        // version. It is compiled again otherwise.
        if let (Some(module), false) = (&found.module, found.written()) {
            return Ok((module.clone(), Duration::ZERO));
        }
        let wrapper = found.wrapper(&source);
        let ahead = match self.ahead(id, found, &build_key(&found.manifest, &source, &wrapper)) {
            Ahead::Module(bytes) => return Ok((bytes, Duration::ZERO)),
            Ahead::Not(why) => why,
        };
        let codegen = CODEGEN.join(" ");
        let hash = fnv1a(&[
            &codegen,
            PRELUDE,
            &as_it_runs(&found.manifest),
            &source,
            &wrapper,
        ]);
        let cache = dir.parent().unwrap_or(dir).join(".cache");
        let module = cache.join(format!("{id}.{hash:016x}.wasm"));
        if let Ok(bytes) = std::fs::read(&module) {
            // A module that lies in the cache came from somewhere. For a
            // kind that is held to a version, and for a written kind, only
            // one this computer built from that version is taken; any other
            // is built again and replaced.
            if (held.is_none() && !found.written()) || built_here(&version, &bytes) {
                return Ok((bytes, Duration::ZERO));
            }
        }
        if found.sig {
            return self.compile_sig(id, found, &source, &cache, &module, &version);
        }
        if !compiler() {
            if let Some(problem) = named_rustc_problem() {
                return Err(format!(
                    "kind '{id}' cannot run here: {ahead}, and {problem}. Set {RUSTC_VARIABLE} \
                     to a Rust compiler with the wasm32-unknown-unknown target, or unset it to \
                     use the rustc on the path."
                ));
            }
            return Err(format!(
                "kind '{id}' cannot run here: {ahead}, and there is no Rust compiler to build it \
                 (rustc was not found). Install Rust with the wasm32-unknown-unknown target \
                 (rustup target add wasm32-unknown-unknown) to build kinds on this computer."
            ));
        }
        // A written kind.rs reaches a compiler that is not confined only
        // once this version of it is allowed.
        if found.written() && !granted(id, &version) && !builds_confined() {
            return Err(format!(
                "kind '{id}' was written (its {}) and is built only once this version of it is \
                 allowed: the compiler is not confined on this computer. If you trust it, allow \
                 it with: oj grant {id}",
                found.body()
            ));
        }
        // Build in a folder only this call uses, made new and outside the
        // kinds folder, so no one who can write the cache can reach the module
        // between the compiler and the read below, and two runs building the
        // same kind at once cannot see each other's half-written files.
        static BUILDS: AtomicU64 = AtomicU64::new(0);
        let turn = format!(
            "{}.{}.{id}",
            std::process::id(),
            BUILDS.fetch_add(1, Ordering::Relaxed)
        );
        let build = build_folder(built_file(), &turn)?;
        std::fs::create_dir_all(&cache)
            .map_err(|e| format!("cannot create {}: {e}", cache.display()))?;
        let built = Self::build(id, dir, &build, &wrapper, &source, COMPILE_TIME);
        // The module is read where the compiler left it and those bytes are
        // what runs and what is written down: the copy in the cache is for
        // later runs, and is checked then.
        let moved = built.and_then(|took| {
            let made = build.join("kind.wasm");
            let bytes = std::fs::read(&made).map_err(|e| format!("{}: {e}", made.display()))?;
            let part = cache.join(format!("part.{turn}"));
            std::fs::write(&part, &bytes)
                .and_then(|()| std::fs::rename(&part, &module))
                .map_err(|e| format!("cannot write {}: {e}", module.display()))?;
            Ok((bytes, took))
        });
        let _ = std::fs::remove_dir_all(&build);
        let (bytes, took) = moved?;
        forget_older(&cache, id, &module);
        remember_built(&version, &bytes);
        Ok((bytes, took))
    }

    /// Compile a `kind.sig` here, in this process, and keep the module in
    /// the cache as a build of `rustc` is kept.
    fn compile_sig(
        &self,
        id: &str,
        found: &Found,
        source: &str,
        cache: &Path,
        module: &Path,
        version: &[u8; 32],
    ) -> Result<(Vec<u8>, Duration), String> {
        let started = Instant::now();
        let bytes = crate::sig::compile(&found.spec, &found.manifest, source)
            .map_err(|e| format!("kind '{id}' did not compile: {e}"))?;
        let took = started.elapsed();
        static PARTS: AtomicU64 = AtomicU64::new(0);
        let part = cache.join(format!(
            "part.{}.{}.{id}",
            std::process::id(),
            PARTS.fetch_add(1, Ordering::Relaxed)
        ));
        // The cache is for later runs: one that cannot be written costs a
        // compile next time, and nothing else.
        let kept = std::fs::create_dir_all(cache)
            .and_then(|()| std::fs::write(&part, &bytes))
            .and_then(|()| std::fs::rename(&part, module));
        if kept.is_err() {
            let _ = std::fs::remove_file(&part);
        } else {
            forget_older(cache, id, module);
        }
        remember_built(version, &bytes);
        Ok((bytes, took))
    }

    /// Compiles one kind's wrapper to `kind.wasm` inside `build`, giving
    /// the compiler at most `limit`.
    fn build(
        id: &str,
        dir: &Path,
        build: &Path,
        wrapper: &str,
        source: &str,
        limit: Duration,
    ) -> Result<Duration, String> {
        let wrapper_path = build.join("build.rs");
        let write = |p: &Path, text: &str| {
            std::fs::write(p, text).map_err(|e| format!("cannot write {}: {e}", p.display()))
        };
        write(&build.join("prelude.rs"), PRELUDE)?;
        // The source is built from a copy, so the compiler needs to read
        // nothing outside the build folder and its own toolchain.
        write(&build.join("kind.rs"), source)?;
        write(&wrapper_path, wrapper)?;
        let started = Instant::now();
        // With a helper the compiler runs confined (see `confine.rs`).
        // Without one it is the compiler `OJ_RUSTC` names, or the `rustc`
        // on the path, with almost none of the caller's environment.
        let (mut command, helped) = match (HELPER.get(), toolchain()) {
            (Some(helper), Some(toolchain)) => {
                let mut command = Command::new(helper);
                command.arg(HELPER_WORD).arg(toolchain).arg(build);
                (command, true)
            }
            _ => {
                unconfined_allowed(id, std::env::var_os(REQUIRE).is_some())?;
                UNCONFINED_BUILD.store(true, Ordering::Relaxed);
                (rustc(), false)
            }
        };
        let mut remap = build.as_os_str().to_owned();
        remap.push("=");
        remap.push(dir);
        command
            .args(["--edition", "2021", "--target", "wasm32-unknown-unknown"])
            .args(["--crate-type", "cdylib", "--crate-name", "kind"])
            .args(CODEGEN.iter().flat_map(|flag| ["-C", *flag]))
            // Errors name the kind's own folder, not the copy.
            .arg("--remap-path-prefix")
            .arg(remap)
            .arg("-o")
            .arg(build.join("kind.wasm"))
            .arg(&wrapper_path);
        let output = match output_within(command, limit) {
            Ok(Some(output)) => output,
            Ok(None) => {
                return Err(format!(
                    "kind '{id}' did not compile in {} s",
                    limit.as_secs_f32()
                ))
            }
            Err(e) => return Err(format!("cannot run rustc to build '{id}': {e}")),
        };
        let mut stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        if let Some(rest) = stderr.strip_prefix(UNCONFINED) {
            UNCONFINED_BUILD.store(true, Ordering::Relaxed);
            stderr = rest.trim_start().to_string();
        }
        // On Linux the helper gives the compiler an address space of a set
        // size, and a source that needs more is stopped where it asked.
        if !output.status.success()
            && cfg!(target_os = "linux")
            && helped
            && stderr.contains("memory allocation of")
        {
            return Err(format!(
                "kind '{id}' did not compile in the {COMPILE_MEBIBYTES} MiB a build may use"
            ));
        }
        if !output.status.success() {
            let hint = "\n(kinds build with: rustup target add wasm32-unknown-unknown)";
            return Err(format!(
                "kind '{id}' did not compile:\n{}{hint}",
                stderr.trim_end()
            ));
        }
        Ok(started.elapsed())
    }

    /// The kinds as JSON, for agents and interfaces.
    pub fn json(&self) -> String {
        self.json_marked(&BTreeSet::new())
    }

    /// The kinds as JSON, each one the patch pins marked `"pinned":true`.
    /// A kind shipped with `oj` (in the shipped folder, or one the host runs
    /// that is not a plugin) is marked `"shipped":true`, so that a client can
    /// tell what a patch may use that nobody here chose.
    pub fn json_marked(&self, pinned: &BTreeSet<String>) -> String {
        self.json_with(pinned, &self.allowed_workers(), &BTreeMap::new())
    }

    /// [`Library::json_marked`] with the worker kinds allowed already known
    /// (`allowed`): it hashes no folder and reads no grants. A written kind
    /// `written` knows the version of says it too: `"texts"`, the hash of
    /// its two texts, and `"problem"`, the compiler's sentence, while that
    /// version does not build.
    pub fn json_with(
        &self,
        pinned: &BTreeSet<String>,
        allowed: &BTreeSet<String>,
        written: &BTreeMap<String, WrittenVersion>,
    ) -> String {
        let shipped = shipped_root();
        let mut out = String::from("[");
        for (i, (id, found)) in self.kinds.iter().enumerate() {
            let ports = oj_core::json::ports;
            let dir = found
                .dir
                .as_ref()
                .map_or("null".to_string(), |d| quote(&d.display().to_string()));
            let mut more = oj_core::json::traits(&found.spec);
            if !found.spec.worker.is_empty() {
                let needs: Vec<String> = found
                    .spec
                    .needs
                    .iter()
                    .map(|(what, detail)| quote(format!("{what} {detail}").trim()))
                    .collect();
                let _ = write!(
                    more,
                    ",\"worker\":{},\"needs\":[{}],\"allowed\":{}",
                    quote(&found.spec.worker.join(" ")),
                    needs.join(","),
                    allowed.contains(id)
                );
            }
            if crate::comfy::is_worker(&found.spec.worker) {
                let on = self.shelf.of(id, found.dir.as_deref());
                let _ = write!(
                    more,
                    ",\"comfyui\":{}",
                    crate::comfy::json(found.dir.as_deref(), on)
                );
            }
            if found.written() {
                let _ = write!(
                    more,
                    ",\"written\":true,\"allowed\":{}",
                    allowed.contains(id)
                );
                if let Some(version) = written.get(id) {
                    let _ = write!(more, ",\"texts\":\"{}\"", crate::hash::hex(&version.texts));
                    if let Some(problem) = &version.problem {
                        // The compiler's sentence, without the kind it names.
                        let said = format!("kind '{id}' did not compile: ");
                        let problem = problem.strip_prefix(&said).unwrap_or(problem);
                        let _ = write!(more, ",\"problem\":{}", quote(problem));
                    }
                }
            }
            let ours = match &found.dir {
                Some(dir) => dir.starts_with(&shipped),
                None => found.plugin.is_none(),
            };
            if ours {
                more.push_str(",\"shipped\":true");
            }
            let format = found.plugin.as_ref().map(|p| p.format.as_str());
            let workflow = crate::comfy::is_worker(&found.spec.worker);
            if let Some(addon) =
                crate::addons::of(id, format).filter(|_| ours || workflow || format.is_some())
            {
                let _ = write!(more, ",\"addon\":{}", quote(addon));
            }
            if pinned.contains(id) {
                more.push_str(",\"pinned\":true");
            }
            if let Some(plugin) = &found.plugin {
                let _ = write!(
                    more,
                    ",\"plugin\":{{\"format\":{},\"id\":{},\"name\":{},\"vendor\":{},\"instrument\":{},\"installed\":{},\"features\":[{}]}}",
                    quote(&plugin.format),
                    quote(&plugin.id),
                    quote(&plugin.name),
                    quote(&plugin.vendor),
                    plugin.instrument,
                    plugin.file.is_some(),
                    plugin.features.iter().map(String::as_str).map(quote).collect::<Vec<_>>().join(",")
                );
            }
            let _ = write!(
                out,
                "{}\n  {{\"id\":{},\"dir\":{dir},\"in\":[{}],\"out\":[{}]{more}}}",
                if i > 0 { "," } else { "" },
                quote(id),
                ports(&found.spec.ins, false),
                ports(&found.spec.outs, true)
            );
        }
        out + "\n]"
    }
}

fn read(dir: &Path) -> Result<Found, String> {
    let manifest =
        std::fs::read_to_string(dir.join("kind.oj")).map_err(|e| format!("kind.oj: {e}"))?;
    let mut spec = parse_kind(&manifest).map_err(|errors| {
        let lines: Vec<String> = errors.iter().map(|e| format!("kind.oj: {e}")).collect();
        lines.join("; ")
    })?;
    let folder = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if folder != spec.id {
        return Err(format!(
            "the folder must be named after its kind, '{}'",
            spec.id
        ));
    }
    if spec.host {
        return Err(
            "kind.oj: only the kinds oj runs itself say 'host'; a kind in a folder is built \
             from its source or run by a worker"
                .to_string(),
        );
    }
    if spec.worker.is_empty() && !spec.needs.is_empty() {
        return Err(
            "kind.oj: a kind built from source can reach nothing outside itself, so it has no \
             'needs' lines; they belong to a kind run by a 'worker'"
                .to_string(),
        );
    }
    crate::worker::Allowed::from_needs(&spec.needs).map_err(|e| format!("kind.oj: {e}"))?;
    let mut inner = None;
    let sig = dir.join("kind.sig").is_file();
    if sig && dir.join("kind.rs").is_file() {
        // A written kind is allowed for the one text the person was shown.
        let why = match spec.id.starts_with(WRITTEN_PREFIX) {
            true => "a written kind has one source",
            false => "a kind is built from one of them",
        };
        return Err(format!(
            "kind.rs and kind.sig are both here: {why}, so remove the other"
        ));
    }
    if sig && !spec.id.starts_with(WRITTEN_PREFIX) {
        return Err(format!(
            "kind.sig: a kind written in kind.sig has an id that starts with '{WRITTEN_PREFIX}' \
             (so that it never takes the place of a shipped kind): name it {WRITTEN_PREFIX}{} and its \
             folder the same",
            spec.id.rsplit('.').next().unwrap_or(&spec.id)
        ));
    }
    if sig && !(spec.worker.is_empty() && !spec.is_patch()) {
        return Err(
            "kind.sig: a kind written in kind.sig is that program alone: it has no worker and its \
             ports lead into no patch"
                .to_string(),
        );
    }
    let body = match spec.worker.first() {
        // A kind whose ports lead inside is made of a patch, and so is a
        // kind with no ports at all whose folder holds a patch.oj and no
        // kind.rs: a group of nodes that takes nothing in and gives nothing
        // out, such as a synth with its own sound out.
        None if spec.is_patch() || portless_patch(&spec, dir) => {
            let text = std::fs::read_to_string(dir.join("patch.oj"))
                .map_err(|e| format!("patch.oj: {e} (the ports in kind.oj lead into it)"))?;
            inner = Some(text.clone());
            spec.patch = Some(oj_core::Patch::parse(&text).map_err(|errors| {
                let lines: Vec<String> = errors.iter().map(|e| format!("patch.oj: {e}")).collect();
                lines.join("; ")
            })?);
            "patch.oj".to_string()
        }
        None if dir.join("patch.oj").is_file() && !dir.join("kind.rs").is_file() && !sig => {
            return Err(
                "kind.oj: the kind has a patch.oj, so every port says where it leads inside \
                 (in <name> ... -> node.port, out <name> ... <- node.port)"
                    .to_string(),
            )
        }
        None if sig => "kind.sig".to_string(),
        None => "kind.rs".to_string(),
        // A worker named `./file` is part of the kind; any other is a
        // program on the path.
        Some(program) => match program.strip_prefix("./") {
            Some(file) if file.contains("..") => {
                return Err("kind.oj: the worker is a file in the kind's own folder".to_string())
            }
            Some(file) => file.to_string(),
            None => "README.md".to_string(),
        },
    };
    // A written kind is a program of its own, in kind.sig or kind.rs, whose
    // id starts with made.: it runs only once this version is allowed.
    let written = spec.id.starts_with(WRITTEN_PREFIX)
        && spec.worker.is_empty()
        && (body == "kind.sig" || body == "kind.rs");
    // A written kind is its two files: the desktop app writes only those
    // (`core_write_kind`), so its README is welcome but not needed.
    let readme = (!written).then_some("README.md");
    for needed in std::iter::once(body.as_str()).chain(readme) {
        if !dir.join(needed).is_file() {
            return Err(format!(
                "{needed} is missing (a kind is kind.oj, README.md, and kind.rs, kind.sig, a \
                 patch.oj or its worker; a written kind may leave out README.md)"
            ));
        }
    }
    Ok(Found {
        spec,
        dir: Some(dir.to_path_buf()),
        manifest,
        inner,
        module: None,
        source: None,
        frozen: false,
        sig,
        written,
        plugin: None,
    })
}

/// Whether a kind with no ports is made of the patch beside it.
fn portless_patch(spec: &KindSpec, dir: &Path) -> bool {
    spec.may_be_a_portless_patch()
        && dir.join("patch.oj").is_file()
        && !dir.join("kind.rs").is_file()
        && !dir.join("kind.sig").is_file()
}

/// Give a kind found among frozen ones its built module. A kind made of a
/// patch has none, and a kind run by a worker is never frozen.
fn with_module(mut found: Found, dir: &Path, frozen: bool) -> Result<Found, String> {
    found.frozen = frozen;
    if frozen && found.spec.patch.is_none() {
        if !found.spec.worker.is_empty() {
            return Err("a kind run by a worker cannot be frozen".to_string());
        }
        let module = std::fs::read(dir.join("kind.wasm"))
            .map_err(|e| format!("kind.wasm: {e} (a frozen kind has its built module)"))?;
        found.module = Some(module);
    }
    Ok(found)
}

/// The hash of what a kind built from source is made of. A kind that is not
/// frozen is its source built with this host's prelude. A frozen kind is its
/// module, which no longer depends on the host that runs it.
fn version(found: &Found, source: &[u8]) -> [u8; 32] {
    let manifest = as_it_runs(&found.manifest);
    let mut hash = crate::hash::Sha256::default();
    match &found.module {
        Some(module) => hash
            .piece(b"frozen")
            .piece(manifest.as_bytes())
            .piece(source)
            .piece(module),
        None => hash
            .piece(PRELUDE.as_bytes())
            .piece(manifest.as_bytes())
            .piece(source),
    };
    // A kind that asks for no more is the version it always was.
    let more = std::str::from_utf8(source).map_or("", stretch);
    if found.module.is_none() && !found.sig && !more.is_empty() {
        hash.piece(more.as_bytes());
    }
    hash.finish()
}

/// The first identifier in a kind's source that could pull host data into the
/// module while it is built: the file and environment macros, inline assembly
/// and `mod` (which loads another file). Comments are scanned too, so that no
/// trick with strings and comments can hide one.
///
/// This is a guard for honest mistakes and casual attempts. The build is not an
/// operating-system sandbox; see the README.
fn build_time_reach(source: &str) -> Option<&str> {
    source
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .find(|word| {
            word.contains("include")
                || matches!(*word, "env" | "option_env" | "mod" | "asm" | "global_asm")
        })
}

/// What a kind that holds sound (`pub fn sound`) exports besides: where one
/// of its sounds lies, as the six numbers of a [`crate::wasm::Held`], or 0.
const SOUND: &str = r#"
static mut SOUND: [u32; 6] = [0; 6];

#[no_mangle]
pub unsafe extern "C" fn oj_sound(state: i32, number: i32) -> i32 {
    let state = &*(state as *const kind::State);
    let Some(sound) = kind::sound(state, number as usize) else {
        return 0;
    };
    let channels = sound.channels.max(1);
    let samples = sound.samples.as_ptr() as usize as u32;
    let frames = (sound.samples.len() / channels) as u32;
    let (from, held) = (sound.from as u32, sound.held as u32);
    let said = [samples, frames, channels as u32, from, held, sound.mark];
    core::ptr::addr_of_mut!(SOUND).write(said);
    core::ptr::addr_of!(SOUND) as usize as i32
}
"#;

/// The same for a kind that says how many beats a sound of it has (`pub fn
/// beats`): 0 for a sound of no beat.
const BEATS: &str = r#"
#[no_mangle]
pub unsafe extern "C" fn oj_beats(state: i32, number: i32) -> f32 {
    let state = &*(state as *const kind::State);
    kind::beats(state, number as usize)
}
"#;

/// The crate root a kind is built from: the prelude, the port constants from
/// the manifest, the kind's own source, and its exported functions.
fn wrapper(spec: &KindSpec, source: &str) -> String {
    // A kind that holds sound says where it lies.
    let sound = match source.contains("\npub fn sound(") {
        true => SOUND,
        false => "",
    };
    let beats = match source.contains("\npub fn beats(") {
        true => BEATS,
        false => "",
    };
    let stretch = stretch(source);
    let names_stretch = match stretch {
        "" => "",
        _ => "    use super::{attacks, stretch};\n",
    };
    let mut consts = String::new();
    let names = spec
        .ins
        .iter()
        .map(|p| ("IN", p))
        .chain(spec.outs.iter().map(|p| ("OUT", p)));
    for (i, (side, port)) in names.enumerate() {
        let name: String = port
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_uppercase()
                } else {
                    '_'
                }
            })
            .collect();
        let _ = writeln!(consts, "    pub const {side}_{name}: usize = {i};");
    }
    format!(
        r#"#![no_std]
#![allow(dead_code)]
// Built by oj for kind '{id}'. Edit kind.rs, not this file.

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {{
    // A panic becomes a trap. The host silences the node and reports it.
    core::arch::wasm32::unreachable()
}}

mod prelude {{
    pub const PORT_COUNT: usize = {ports};
    pub const MAX_EVENTS: usize = {events};
    pub const PICTURE_HEAD: usize = {head};
    pub const RGBA8: u32 = {rgba8};
    include!("prelude.rs");
}}

mod ports {{
{consts}}}

{stretch}
mod kind {{
    use super::ports::*;
    use super::prelude::*;
{names_stretch}    include!("kind.rs");
}}

#[no_mangle]
pub extern "C" fn oj_state_bytes() -> i32 {{
    core::mem::size_of::<kind::State>() as i32
}}

#[no_mangle]
pub unsafe extern "C" fn oj_process(state: i32, table: i32, frames: i32, sample_rate: f32) {{
    let state = &mut *(state as *mut kind::State);
    let ports = prelude::Ports::new(table as *const u32, frames as usize, sample_rate);
    kind::process(state, &ports);
}}
{sound}{beats}"#,
        id = spec.id,
        ports = spec.ins.len() + spec.outs.len(),
        events = oj_core::EVENTS_PER_BLOCK,
        head = crate::sandbox::PICTURE_HEAD,
        rgba8 = crate::sandbox::RGBA8,
    )
}

/// Remove every older build of a kind from the cache: `module` replaces them.
/// A build is named `<id>.<16 hex digits>.wasm`, and only those of this
/// very id go: `made.a` leaves `made.a.b` alone.
fn forget_older(cache: &Path, id: &str, module: &Path) {
    for old in std::fs::read_dir(cache).into_iter().flatten().flatten() {
        let name = old.file_name().to_string_lossy().into_owned();
        let build = name.strip_suffix(".wasm").and_then(|n| n.rsplit_once('.'));
        let ours = build.is_some_and(|(kind, hash)| {
            kind == id && hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit())
        });
        if ours && old.path() != module {
            let _ = std::fs::remove_file(old.path());
        }
    }
}

fn fnv1a(parts: &[&str]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for part in parts {
        for byte in part.bytes().chain([0]) {
            hash = (hash ^ byte as u64).wrapping_mul(0x100000001b3);
        }
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_build_forgets_the_older_builds_of_its_own_kind_only() {
        let cache = std::env::temp_dir().join(format!("oj-forget-{}", std::process::id()));
        std::fs::create_dir_all(&cache).unwrap();
        let names = [
            "made.a.0000000000000001.wasm",
            "made.a.0000000000000002.wasm",
            "made.a.b.0000000000000001.wasm",
            "made.ab.0000000000000001.wasm",
        ];
        for name in names {
            std::fs::write(cache.join(name), b"").unwrap();
        }
        forget_older(&cache, "made.a", &cache.join(names[1]));
        let mut left: Vec<String> = std::fs::read_dir(&cache)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, &names[1..]);
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn a_written_kind_held_for_a_prepare_is_checked_built_and_named_from_one_reading() {
        let root = std::env::temp_dir().join(format!("oj-written-held-{}", std::process::id()));
        let dir = root.join("made.once");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), "kind made.once\nout v value\n").unwrap();
        std::fs::write(dir.join("README.md"), "A kind for the tests.\n").unwrap();
        std::fs::write(dir.join("kind.sig"), "v = 1\n").unwrap();
        let library = Library::discover(std::slice::from_ref(&root));
        let first = library.identity("made.once").unwrap();
        let ids = ["made.once".to_string(), "no.such.kind".to_string()];
        let held = library.held_written(&ids);
        assert_eq!(held.kinds.len(), 1, "written kinds only");
        // Saved again after the reading: the held kind is still the first
        // version, by its name, its build and its module.
        std::fs::write(dir.join("kind.sig"), "v = 2\n").unwrap();
        assert_ne!(library.identity("made.once").unwrap(), first);
        assert_eq!(held.identity("made.once").unwrap(), first);
        // What `wasm` builds from (not called here: it would write down
        // the build in the person's own record).
        assert_eq!(held.kinds["made.once"].source(&dir).unwrap(), "v = 1\n");
        assert_eq!(library.kinds["made.once"].source(&dir).unwrap(), "v = 2\n");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_written_kind_whose_kind_sig_could_not_be_read_when_held_never_runs_a_later_reading() {
        let root = std::env::temp_dir().join(format!("oj-written-unread-{}", std::process::id()));
        let dir = root.join("made.unread");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), "kind made.unread\nout v value\n").unwrap();
        std::fs::write(dir.join("README.md"), "A kind for the tests.\n").unwrap();
        std::fs::write(dir.join("kind.sig"), "v = 1\n").unwrap();
        let library = Library::discover(std::slice::from_ref(&root));
        // The file is gone when the prepare reads it, and back after.
        std::fs::remove_file(dir.join("kind.sig")).unwrap();
        let held = library.held_written(&["made.unread".to_string()]);
        std::fs::write(dir.join("kind.sig"), "v = 1\n").unwrap();
        let first = held.identity("made.unread").unwrap_err();
        let again = held.identity("made.unread").unwrap_err();
        let source = held.kinds["made.unread"].source(&dir).unwrap_err();
        let key = key_now(&held.kinds["made.unread"]).unwrap_err();
        let built = held.wasm_with("made.unread", || false);
        let now = library.identity("made.unread");
        let _ = std::fs::remove_dir_all(&root);
        assert!(first.contains("kind.sig"), "{first}");
        assert_eq!(again, first, "the same error every time");
        assert_eq!(source, first);
        assert_eq!(key, first);
        assert_eq!(
            built.err().as_deref(),
            Some(first.as_str()),
            "never a module"
        );
        assert!(
            now.is_ok(),
            "the library itself reads the file as it is now"
        );
    }

    #[test]
    fn the_grants_are_in_the_persons_folder_on_windows_too() {
        let some = |v: &str| Some(std::ffi::OsString::from(v));
        assert_eq!(
            config_file_in("grants", some("/g"), some("/home/sam"), None),
            PathBuf::from("/g")
        );
        assert_eq!(
            config_file_in("grants", None, some("/home/sam"), some("C:\\Users\\sam")),
            Path::new("/home/sam").join(".config/openjammer/grants")
        );
        // Windows has no HOME: the grants are under USERPROFILE, never in
        // the folder a project was opened from.
        assert_eq!(
            config_file_in("grants", None, None, some("C:\\Users\\sam")),
            Path::new("C:\\Users\\sam").join(".config/openjammer/grants")
        );
        assert_eq!(
            config_file_in("grants", None, some(""), some("C:\\Users\\sam")),
            Path::new("C:\\Users\\sam").join(".config/openjammer/grants")
        );
        assert_eq!(
            config_file_in("grants", None, None, None),
            PathBuf::from("openjammer-grants")
        );
    }

    #[test]
    fn the_shipped_kinds_are_in_oj_home_else_beside_oj_else_in_the_source() {
        let top = std::env::temp_dir().join(format!("oj-shipped-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&top);
        std::fs::create_dir_all(top.join("bin")).unwrap();
        let exe = top.join("bin").join("oj");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../kinds");
        // An unpacked oj with no share/kinds beside it uses the source.
        assert_eq!(shipped_in(None, Some(&exe)), source);
        assert_eq!(shipped_in(None, None), source);
        std::fs::create_dir_all(top.join("share/kinds")).unwrap();
        assert_eq!(shipped_in(None, Some(&exe)), top.join("share/kinds"));
        // OJ_HOME still wins.
        let home = Some(std::ffi::OsString::from("/elsewhere"));
        assert_eq!(
            shipped_in(home, Some(&exe)),
            PathBuf::from("/elsewhere/kinds")
        );
        // A program at the root of the disk has no folder above its own.
        assert_eq!(shipped_in(None, Some(Path::new("/oj"))), source);
        let _ = std::fs::remove_dir_all(&top);
    }

    #[test]
    fn a_build_folder_is_new_private_and_outside_the_kinds_folder() {
        let turn = format!("test.{}", std::process::id());
        // Without a home folder it lies with the temporary files.
        let build = build_folder(None, &turn).unwrap();
        assert_eq!(build.parent().unwrap(), std::env::temp_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&build).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "others can open the build folder");
        }
        // A folder that is already there is not taken over.
        assert!(build_folder(None, &turn).is_err());
        std::fs::remove_dir(&build).unwrap();
        // A folder above that others can write and rename in is refused.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let open = std::env::temp_dir().join(format!("oj-build-open.{}", std::process::id()));
            std::fs::create_dir_all(open.join("builds")).unwrap();
            let loose = std::fs::Permissions::from_mode(0o777);
            std::fs::set_permissions(open.join("builds"), loose).unwrap();
            let refused = build_folder(Some(open.join("built")), &turn).unwrap_err();
            assert!(refused.contains("written by other users"), "{refused}");
            assert!(std::fs::read_dir(open.join("builds"))
                .unwrap()
                .next()
                .is_none());
            std::fs::remove_dir_all(&open).unwrap();
        }
        // With a list of builds it lies beside the list.
        let home = std::env::temp_dir().join(format!("oj-build-home.{}", std::process::id()));
        let build = build_folder(Some(home.join("built")), &turn).unwrap();
        assert_eq!(build.parent().unwrap(), home.join("builds"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// A written kind.rs whose version is not allowed never reaches a
    /// compiler that is not confined: not to run, and not to say whether it
    /// builds. No helper is set in these tests, so none is confined.
    #[test]
    fn a_written_kind_rs_not_allowed_is_never_given_to_a_compiler_that_is_not_confined() {
        let root =
            std::env::temp_dir().join(format!("oj-written-unconfined-{}", std::process::id()));
        let dir = root.join("made.wait");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), "kind made.wait\nout v value\n").unwrap();
        std::fs::write(dir.join("README.md"), "A kind for the tests.\n").unwrap();
        std::fs::write(dir.join("kind.rs"), "pub struct State;\n").unwrap();
        let library = Library::discover(std::slice::from_ref(&root));
        let found = &library.kinds["made.wait"];
        assert!(found.written() && !found.sig);
        assert!(!builds_confined());
        assert!(library.built_only_once_allowed("made.wait"));
        // There is a compiler, and it is not asked.
        let refused = library.wasm_with("made.wait", || true).unwrap_err();
        assert!(
            refused.contains("is built only once this version of it is allowed")
                && refused.contains("oj grant made.wait"),
            "{refused}"
        );
        assert!(!root.join(".cache").exists(), "a build was started");
        // Its build has nothing to say before it is allowed.
        let versions = library.written_versions();
        assert_eq!(versions["made.wait"].problem, None);
        // Kinds that are not written kind.rs are not held back.
        assert!(!library.built_only_once_allowed("no.such.kind"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_required_sandbox_refuses_an_unconfined_build() {
        assert!(unconfined_allowed("test.kind", false).is_ok());
        let refused = unconfined_allowed("test.kind", true).unwrap_err();
        assert!(refused.contains("test.kind") && refused.contains(REQUIRE));
    }

    #[test]
    fn a_held_kind_is_built_only_from_the_version_it_is_held_to() {
        let root = std::env::temp_dir().join(format!("oj-held-{}", std::process::id()));
        let dir = root.join("test.held");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), "kind test.held\nout v value\n").unwrap();
        std::fs::write(dir.join("README.md"), "A test kind.\n").unwrap();
        std::fs::write(dir.join("kind.rs"), "pub struct State;\n").unwrap();
        let mut library = Library::discover(std::slice::from_ref(&root));
        let version = library.identity("test.held").unwrap();
        library.held.insert("test.held".to_string(), version);
        // The file changes after it was looked at: it is not built.
        std::fs::write(dir.join("kind.rs"), "pub struct State; // other\n").unwrap();
        let refused = library.wasm("test.held").unwrap_err();
        let _ = std::fs::remove_dir_all(&root);
        assert!(refused.contains("changed after its pin"), "{refused}");
    }

    #[test]
    fn a_held_source_is_what_a_kind_is_built_from_after_its_file_changes() {
        let root = std::env::temp_dir().join(format!("oj-hold-{}", std::process::id()));
        let dir = root.join("test.hold");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), "kind test.hold\nout v value\n").unwrap();
        std::fs::write(dir.join("README.md"), "A test kind.\n").unwrap();
        std::fs::write(dir.join("kind.rs"), "pub struct State;\n").unwrap();
        let library = Library::discover(std::slice::from_ref(&root));
        let before = library.identity("test.hold").unwrap();
        // A render holds the sources of its kinds when it is asked for.
        let mut held = library.clone();
        held.hold_sources(["test.hold", "no.such.kind"]);
        // Then the file changes, to text no kind may be built from.
        std::fs::write(dir.join("kind.rs"), "pub struct State; // env!\n").unwrap();
        let now = library.identity("test.hold").unwrap();
        let kept = held.identity("test.hold").unwrap();
        let unheld = library.wasm_with("test.hold", || false).unwrap_err();
        let built = held.wasm_with("test.hold", || false).unwrap_err();
        let _ = std::fs::remove_dir_all(&root);
        assert_ne!(now, before, "the library reads the file as it is now");
        assert_eq!(kept, before, "the held text is the one that was read");
        assert!(unheld.contains("`env`"), "{unheld}");
        // Built from the held text, which reaches nothing: it gets as far
        // as wanting a compiler.
        assert!(built.contains("no Rust compiler"), "{built}");
    }

    /// A process that runs out of time is killed with every process it
    /// started, at once, and says nothing more; one that ends in time gives
    /// its outputs.
    #[cfg(unix)]
    #[test]
    fn a_command_that_runs_out_of_time_is_killed_with_what_it_started() {
        let dir = std::env::temp_dir().join(format!("oj-within-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pid = dir.join("pid");
        let mut slow = Command::new("sh");
        slow.arg("-c")
            .arg("sleep 30 & echo $! > \"$1\"; echo started; wait")
            .arg("sh")
            .arg(&pid);
        let started = Instant::now();
        let ran = output_within(slow, Duration::from_millis(300)).unwrap();
        assert!(ran.is_none());
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "{:?}",
            started.elapsed()
        );
        // The sleep the shell started is gone too, not only the shell: it
        // has ended, or is dead and waits to be reaped by whoever took it.
        let pid = std::fs::read_to_string(&pid).unwrap();
        let gone = (0..100).any(|_| {
            let alive = match std::fs::read_to_string(format!("/proc/{}/stat", pid.trim())) {
                Ok(stat) => stat
                    .rsplit(')')
                    .next()
                    .is_some_and(|rest| !rest.trim_start().starts_with('Z')),
                Err(_) if cfg!(target_os = "linux") => false,
                Err(_) => Command::new("kill")
                    .args(["-0", pid.trim()])
                    .stderr(std::process::Stdio::null())
                    .status()
                    .unwrap()
                    .success(),
            };
            std::thread::sleep(Duration::from_millis(10));
            !alive
        });
        assert!(gone, "the sleep {} still runs", pid.trim());
        let _ = std::fs::remove_dir_all(&dir);

        let mut quick = Command::new("sh");
        quick.args(["-c", "echo said; echo told >&2; exit 3"]);
        let output = output_within(quick, Duration::from_secs(30))
            .unwrap()
            .unwrap();
        assert_eq!(output.status.code(), Some(3));
        assert_eq!(output.stdout, b"said\n");
        assert_eq!(output.stderr, b"told\n");
    }

    /// A process that leaves behind one that is out of reach of the kill
    /// (here it left the group, as any process the helper starts does where
    /// only the helper is killed) and keeps the outputs open is not waited
    /// for past the limit: whether the first ends at once or runs out of
    /// time, the run ran out of time.
    #[cfg(target_os = "linux")]
    #[test]
    fn outputs_kept_open_by_what_it_left_behind_are_not_waited_for_past_the_limit() {
        let dir = std::env::temp_dir().join(format!("oj-kept-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, then) in [("ends", "exit 0"), ("hangs", "sleep 30")] {
            let pid = dir.join(name);
            let mut command = Command::new("sh");
            command
                .arg("-c")
                .arg(format!(
                    "setsid sleep 30 & echo $! > \"$1\"; echo said; echo told >&2; {then}"
                ))
                .arg("sh")
                .arg(&pid);
            let started = Instant::now();
            let ran = output_within(command, Duration::from_millis(500)).unwrap();
            let took = started.elapsed();
            let pid = std::fs::read_to_string(&pid).unwrap();
            let _ = Command::new("kill").args(["-KILL", pid.trim()]).status();
            assert!(ran.is_none(), "{name}: {ran:?}");
            assert!(took < Duration::from_secs(3), "{name}: {took:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A source that keeps the compiler busy (a constant it evaluates for
    /// ever) is stopped at the build's limit, with one sentence.
    #[test]
    fn a_kind_rs_that_keeps_the_compiler_busy_is_stopped_at_the_limit() {
        if !compiler_present() || std::env::var_os(REQUIRE).is_some() {
            panic!("this test needs rustc, and builds with no helper");
        }
        let place = std::env::temp_dir().join(format!("oj-slow-{}", std::process::id()));
        let build = place.join("build");
        std::fs::create_dir_all(&build).unwrap();
        let spec = parse_kind("kind test.slow\nout v value\n").unwrap();
        let source = "const fn spin(n: u64) -> u64 {\n    let (mut i, mut x) = (0, 0);\n    \
                      while i < n {\n        x ^= i;\n        i += 1;\n    }\n    x\n}\n\
                      #[allow(long_running_const_eval)]\nconst SLOW: u64 = spin(u64::MAX);\n\
                      pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    \
                      p.set(OUT_V, SLOW as f32);\n}\n";
        let started = Instant::now();
        let built = Library::build(
            "test.slow",
            &place,
            &build,
            &wrapper(&spec, source),
            source,
            Duration::from_secs(1),
        );
        assert_eq!(
            built,
            Err("kind 'test.slow' did not compile in 1 s".to_string())
        );
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        let _ = std::fs::remove_dir_all(&place);
    }
}
