//! Where the desktop app finds the new core: whether core mode is on, which
//! patch it serves, and the `oj` program with its plugin host and shipped kinds.
//!
//! Everything here is a pure function of paths and words, so it is tested
//! without a display, a sound card or a built `oj`.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// The one switch. The app starts on the new core; `OPENJAMMER_CORE=0` or
/// `--no-core` starts the old engine, until it is deleted.
pub const CORE_BY_DEFAULT: bool = true;

/// The environment variable that turns core mode on (`1`) or off (`0`).
pub const CORE_ENV: &str = "OPENJAMMER_CORE";

/// How the app was asked to run on the core.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// A patch file or project folder named on the command line.
    pub patch: Option<PathBuf>,
}

/// Core mode from the command line and the environment, or `None` for the old
/// engine. `--core` turns it on and may be followed by a patch or a folder
/// (`--core song.oj`, `--core=~/music/set`); `--no-core` turns it off.
/// `OPENJAMMER_CORE` says `1` or `0`; the command line wins over it (the last
/// of the two flags, when both are given), and it wins over [`CORE_BY_DEFAULT`].
pub fn launch_from(args: &[OsString], env: Option<&OsStr>) -> Option<Launch> {
    let mut on = match env.and_then(OsStr::to_str).map(str::trim) {
        Some("1" | "true" | "yes" | "on") => true,
        Some("0" | "false" | "no" | "off") => false,
        _ => CORE_BY_DEFAULT,
    };
    let mut patch = None;
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let Some(text) = arg.to_str() else { continue };
        if text == "--no-core" {
            on = false;
        } else if text == "--core" {
            on = true;
            if let Some(next) = it.clone().next() {
                if !next.to_string_lossy().starts_with('-') {
                    patch = Some(PathBuf::from(next));
                    it.next();
                }
            }
        } else if let Some(path) = text.strip_prefix("--core=") {
            on = true;
            if !path.is_empty() {
                patch = Some(PathBuf::from(path));
            }
        }
    }
    on.then_some(Launch { patch })
}

/// The project a first run opens: `<Documents>/OpenJammer/Untitled`.
pub fn default_project(documents: &Path) -> PathBuf {
    documents.join("OpenJammer").join("Untitled")
}

/// The patch a path names, as an absolute path. A `.oj` file is itself. A folder serves
/// `<folder name>.oj`, or the one patch it holds. With `create`, a folder or a
/// patch that is not there yet is made (an empty patch is a valid one), so New
/// and the default project always have something to serve; Open never creates.
pub fn patch_in(path: &Path, create: bool) -> Result<PathBuf, String> {
    // Absolute, so the engine (which works in the patch's folder), the app
    // and the remembered project all name the same file.
    let path = &std::path::absolute(path)
        .map_err(|e| format!("cannot resolve {}: {e}", path.display()))?;
    let is_patch_name = path.extension().is_some_and(|e| e == "oj");
    if path.is_file() {
        return if is_patch_name {
            Ok(path.to_path_buf())
        } else {
            Err(format!(
                "{} is not a patch (a patch ends in .oj)",
                path.display()
            ))
        };
    }
    if !path.exists() {
        if !create {
            return Err(format!("{} does not exist", path.display()));
        }
        if is_patch_name {
            if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
                make_dir(parent)?;
            }
            make_file(path)?;
            return Ok(path.to_path_buf());
        }
        make_dir(path)?;
    }
    let named = path.join(format!("{}.oj", folder_name(path)));
    if named.is_file() {
        return Ok(named);
    }
    let mut found: Vec<PathBuf> = std::fs::read_dir(path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "oj"))
        .collect();
    found.sort();
    match found.len() {
        1 => Ok(found.remove(0)),
        0 if create => {
            make_file(&named)?;
            Ok(named)
        }
        0 => Err(format!(
            "{} holds no patch (a file ending in .oj): choose New to start one there",
            path.display()
        )),
        _ => Err(format!(
            "{} holds several patches ({}): name one, or keep one per folder",
            path.display(),
            found
                .iter()
                .filter_map(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

pub(crate) fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().trim().to_string())
        .filter(|n| !n.is_empty() && n != "." && n != "..")
        .unwrap_or_else(|| "song".to_string())
}

fn make_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| format!("cannot create {}: {e}", path.display()))
}

fn make_file(path: &Path) -> Result<(), String> {
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map(drop)
        .map_err(|e| format!("cannot create {}: {e}", path.display()))
}

/// Where to look for the core's programs and kinds.
#[derive(Debug, Clone, Default)]
pub struct Places {
    /// `OPENJAMMER_OJ`: an `oj` named by hand. It wins, and must exist.
    pub env_oj: Option<PathBuf>,
    /// `OJ_HOME` as the person set it: kept as it is.
    pub env_oj_home: Option<PathBuf>,
    /// The folder of the app's own program. An installed app carries the
    /// core's programs beside it, as Tauri sidecars: [`OJ_SIDECAR`] and
    /// [`PLUGHOST_SIDECAR`].
    pub exe_dir: Option<PathBuf>,
    /// The app's resource folder. An installed app carries the shipped kinds
    /// there, in `core/kinds`, and their modules built ahead of time in
    /// `core/prebuilt`.
    pub resources: Option<PathBuf>,
    /// `OJ_PREBUILT` as the person set it: kept as it is.
    pub env_prebuilt: Option<PathBuf>,
    /// The repository's `core/` folder, in a development build only: `oj` is
    /// then found in `core/target/{release,debug}`.
    pub dev_core: Option<PathBuf>,
}

/// The core as the app runs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreFiles {
    /// The `oj` program.
    pub oj: PathBuf,
    /// `oj-plughost` beside it, handed over as `OJ_PLUGHOST` when found.
    pub plughost: Option<PathBuf>,
    /// The folder whose `kinds/` are the shipped kinds, handed over as
    /// `OJ_HOME`. `None` leaves `oj` to its own default.
    pub oj_home: Option<PathBuf>,
    /// The modules of the shipped kinds built ahead of time, handed over as
    /// `OJ_PREBUILT`, so an installed app needs no compiler. `None` leaves
    /// `oj` to its own default (`prebuilt` beside the shipped kinds).
    pub prebuilt: Option<PathBuf>,
}

/// The name an installed app gives the `oj` program it carries. It is not
/// `oj`: a Linux package puts sidecars in `/usr/bin`, and the core's command
/// does not go on a shell path under that name yet (see `core/README.md`,
/// "The name").
pub const OJ_SIDECAR: &str = "openjammer-oj";

/// The name an installed app gives the plugin host it carries.
pub const PLUGHOST_SIDECAR: &str = "openjammer-oj-plughost";

/// The file name of a program on this system (`oj`, `oj.exe`).
pub fn program(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// Find `oj`: the one named in `OPENJAMMER_OJ`, then the installed one beside
/// the app's program ([`OJ_SIDECAR`]), then (development builds) the newest of
/// `core/target/release` and `core/target/debug`. The plugin host is looked
/// for beside the `oj` found, under its installed name or as `oj-plughost`;
/// the shipped kinds and their prebuilt modules in the resources (or in
/// `core/`).
pub fn find_core(places: &Places) -> Result<CoreFiles, String> {
    let oj_name = program("oj");
    let mut looked = Vec::new();
    // Named paths are made absolute: the engine runs in the patch's folder.
    let absolute = |path: &PathBuf| std::path::absolute(path).unwrap_or_else(|_| path.clone());
    let env_oj = places.env_oj.as_ref().map(absolute);
    let env_oj_home = places.env_oj_home.as_ref().map(absolute);
    let oj = if let Some(named) = &env_oj {
        if !named.is_file() {
            return Err(format!(
                "OPENJAMMER_OJ names {}, which is not there",
                named.display()
            ));
        }
        named.clone()
    } else {
        let installed = places
            .exe_dir
            .as_ref()
            .map(|dir| dir.join(program(OJ_SIDECAR)));
        let built = places.dev_core.as_ref().map(|core| {
            ["release", "debug"].map(|profile| core.join("target").join(profile).join(&oj_name))
        });
        let mut candidates: Vec<PathBuf> = installed.into_iter().collect();
        looked.extend(candidates.iter().cloned());
        let mut dev: Vec<PathBuf> = built.into_iter().flatten().collect();
        looked.extend(dev.iter().cloned());
        // Of two builds, the one made last is the one being worked on.
        dev.retain(|p| p.is_file());
        dev.sort_by_key(|p| std::cmp::Reverse(modified(p)));
        candidates.extend(dev);
        candidates
            .into_iter()
            .find(|p| p.is_file())
            .ok_or_else(|| {
                format!(
                    "the core engine (oj) was not found; looked at {}. Build it with \
                 `cd core && cargo build -p oj -p oj-plughost --features oj/cpal,oj/midir`, \
                 or name it in OPENJAMMER_OJ",
                    looked
                        .iter()
                        .map(|p| p.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            })?
    };
    let plughost = oj.parent().and_then(|dir| {
        [PLUGHOST_SIDECAR, "oj-plughost"]
            .into_iter()
            .map(|name| dir.join(program(name)))
            .find(|p| p.is_file())
    });
    let installed = places.resources.as_ref().map(|r| r.join("core"));
    let named_home = env_oj_home.is_some();
    let oj_home = env_oj_home.or_else(|| {
        installed
            .clone()
            .into_iter()
            .chain(places.dev_core.clone())
            .find(|home| home.join("kinds").is_dir())
    });
    // The installed kinds are copied to where `oj` can write (see
    // [`mirror_shipped`]); their prebuilt modules are read where they are
    // installed. Without an installed folder, or with an `OJ_HOME` the person
    // named, `oj` looks beside the kinds it runs.
    let prebuilt = places.env_prebuilt.as_ref().map(absolute).or_else(|| {
        installed
            .filter(|_| !named_home)
            .map(|home| home.join("prebuilt"))
            .filter(|dir| dir.join("index").is_file())
    });
    Ok(CoreFiles {
        oj,
        plughost,
        oj_home,
        prebuilt,
    })
}

/// Copy the shipped kinds, and the add-ons that say which is part of which,
/// from the app's resources into a folder this person can write, and return
/// the `OJ_HOME` to hand `oj` (the folder holding `kinds/` and `addons/`). `oj` keeps the modules it builds in `kinds/.cache`, beside the
/// kinds, and an installed app's resources are read-only (`/usr/lib/...`,
/// `Program Files`, a signed `.app`). Each start brings the copy up to date:
/// kinds are written again, kinds no longer shipped are removed, and the
/// built modules in `.cache` are kept (`oj` rebuilds one whose source changed).
pub fn mirror_shipped(home: &Path, into: &Path) -> Result<PathBuf, String> {
    for what in ["kinds", "addons"] {
        mirror(&home.join(what), &into.join(what))?;
    }
    Ok(into.to_path_buf())
}

/// Make the folder `to` hold the folders of `from`, and no others but its
/// `.cache`.
fn mirror(from: &Path, to: &Path) -> Result<(), String> {
    let failed =
        |what: &Path, e: std::io::Error| format!("cannot copy the core to {}: {e}", what.display());
    std::fs::create_dir_all(to).map_err(|e| failed(to, e))?;
    let shipped: Vec<std::ffi::OsString> = std::fs::read_dir(from)
        .map_err(|e| failed(from, e))?
        .filter_map(Result::ok)
        .filter(|entry| entry.path().is_dir() && entry.file_name() != ".cache")
        .map(|entry| entry.file_name())
        .collect();
    for entry in std::fs::read_dir(to)
        .map_err(|e| failed(to, e))?
        .filter_map(Result::ok)
    {
        let name = entry.file_name();
        if name != ".cache" && !shipped.contains(&name) {
            let path = entry.path();
            let gone = if path.is_dir() {
                std::fs::remove_dir_all(&path)
            } else {
                std::fs::remove_file(&path)
            };
            gone.map_err(|e| failed(&path, e))?;
        }
    }
    for name in &shipped {
        copy_tree(&from.join(name), &to.join(name)).map_err(|e| failed(&to.join(name), e))?;
    }
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if entry.path().extension().is_none_or(|e| e != "wasm") {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn modified(path: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// The repository's `core/` folder in a development build; `None` in a
/// release build, which finds the core in its resources instead.
pub fn dev_core() -> Option<PathBuf> {
    cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../core"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(words: &[&str]) -> Vec<OsString> {
        words.iter().map(OsString::from).collect()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "oj-tauri-locate-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn core_mode_is_on_unless_turned_off() {
        const _: () = assert!(CORE_BY_DEFAULT, "the app starts on the core");
        let default = Some(Launch { patch: None });
        assert_eq!(launch_from(&args(&[]), None), default);
        assert_eq!(launch_from(&args(&["--other"]), None), default);
        assert_eq!(
            launch_from(&args(&[]), Some(OsStr::new("nonsense"))),
            default
        );
        assert_eq!(launch_from(&args(&[]), Some(OsStr::new(""))), default);
    }

    #[test]
    fn the_way_back_to_the_old_engine() {
        for off in ["0", "false", "no", "off", " 0 "] {
            assert_eq!(
                launch_from(&args(&[]), Some(OsStr::new(off))),
                None,
                "OPENJAMMER_CORE={off:?}"
            );
        }
        assert_eq!(launch_from(&args(&["--no-core"]), None), None);
        // The flag wins over an environment that says on.
        assert_eq!(
            launch_from(&args(&["--no-core"]), Some(OsStr::new("1"))),
            None
        );
        // Of the two flags, the last one counts.
        assert_eq!(launch_from(&args(&["--core", "--no-core"]), None), None);
        assert_eq!(
            launch_from(&args(&["--no-core", "--core"]), Some(OsStr::new("0"))),
            Some(Launch { patch: None })
        );
    }

    #[test]
    fn env_and_flag_turn_core_mode_on() {
        assert_eq!(
            launch_from(&args(&[]), Some(OsStr::new("1"))),
            Some(Launch { patch: None })
        );
        assert_eq!(
            launch_from(&args(&["--core"]), None),
            Some(Launch { patch: None })
        );
        // The flag wins over an environment that says off.
        assert_eq!(
            launch_from(&args(&["--core", "set/song.oj"]), Some(OsStr::new("0"))),
            Some(Launch {
                patch: Some(PathBuf::from("set/song.oj"))
            })
        );
        assert_eq!(
            launch_from(&args(&["--core=/music/set"]), None),
            Some(Launch {
                patch: Some(PathBuf::from("/music/set"))
            })
        );
        // A flag after --core is not a patch.
        assert_eq!(
            launch_from(&args(&["--core", "--verbose"]), None),
            Some(Launch { patch: None })
        );
    }

    #[test]
    fn a_patch_file_is_itself_and_other_files_are_refused() {
        let dir = scratch("file");
        let song = dir.join("song.oj");
        std::fs::write(&song, "").unwrap();
        assert_eq!(patch_in(&song, false).unwrap(), song);
        let text = dir.join("notes.txt");
        std::fs::write(&text, "").unwrap();
        assert!(patch_in(&text, true).unwrap_err().contains("not a patch"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_serves_its_named_patch_or_its_only_one() {
        let dir = scratch("folder");
        let set = dir.join("Friday set");
        std::fs::create_dir_all(&set).unwrap();
        std::fs::write(set.join("drums.oj"), "").unwrap();
        assert_eq!(patch_in(&set, false).unwrap(), set.join("drums.oj"));
        std::fs::write(set.join("bass.oj"), "").unwrap();
        let several = patch_in(&set, false).unwrap_err();
        assert!(several.contains("bass.oj, drums.oj"), "{several}");
        // The patch named after the folder wins over the others.
        std::fs::write(set.join("Friday set.oj"), "").unwrap();
        assert_eq!(patch_in(&set, false).unwrap(), set.join("Friday set.oj"));
        // The files an engine keeps beside a patch are not patches.
        let only = dir.join("only");
        std::fs::create_dir_all(only.join("a.oj.blobs")).unwrap();
        std::fs::write(only.join("a.oj"), "").unwrap();
        std::fs::write(only.join("a.oj.ws"), "").unwrap();
        std::fs::write(only.join("a.oj.log"), "").unwrap();
        assert_eq!(patch_in(&only, false).unwrap(), only.join("a.oj"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_relative_path_becomes_absolute() {
        let here = std::env::current_dir().unwrap();
        let name = format!(".oj-tauri-locate-rel-{}", std::process::id());
        let made = patch_in(Path::new(&name).join("set.oj").as_path(), true).unwrap();
        assert_eq!(made, here.join(&name).join("set.oj"));
        assert_eq!(patch_in(Path::new(&name), false).unwrap(), made);
        // Named programs and homes are made absolute too.
        touch(&here.join(&name).join("bin").join(program("oj")));
        let found = find_core(&Places {
            env_oj: Some(PathBuf::from(&name).join("bin").join(program("oj"))),
            env_oj_home: Some(PathBuf::from(&name)),
            ..Places::default()
        })
        .unwrap();
        assert_eq!(found.oj, here.join(&name).join("bin").join(program("oj")));
        assert_eq!(found.oj_home, Some(here.join(&name)));
        std::fs::remove_dir_all(here.join(&name)).unwrap();
    }

    #[test]
    fn open_never_creates_and_new_does() {
        let dir = scratch("create");
        let empty = dir.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert!(patch_in(&empty, false)
            .unwrap_err()
            .contains("holds no patch"));
        assert!(patch_in(&dir.join("missing"), false)
            .unwrap_err()
            .contains("does not exist"));
        assert_eq!(patch_in(&empty, true).unwrap(), empty.join("empty.oj"));
        assert!(empty.join("empty.oj").is_file());

        let fresh = default_project(&dir.join("Documents"));
        assert_eq!(fresh, dir.join("Documents/OpenJammer/Untitled"));
        assert_eq!(patch_in(&fresh, true).unwrap(), fresh.join("Untitled.oj"));
        let named = dir.join("cli/new.oj");
        assert_eq!(patch_in(&named, true).unwrap(), named);
        assert_eq!(std::fs::read(&named).unwrap(), b"");
        // Creating again leaves what is there alone.
        std::fs::write(&named, "node a audio.sine\n").unwrap();
        assert_eq!(patch_in(&named, true).unwrap(), named);
        assert_eq!(
            std::fs::read_to_string(&named).unwrap(),
            "node a audio.sine\n"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
    }

    #[test]
    fn an_installed_core_is_found_beside_the_app_and_in_its_resources() {
        let dir = scratch("installed");
        // Tauri puts sidecars beside the app's program, resources elsewhere
        // (`Contents/MacOS` and `Contents/Resources` in a macOS bundle).
        let exe_dir = dir.join("MacOS");
        let resources = dir.join("Resources");
        touch(&exe_dir.join(program(OJ_SIDECAR)));
        touch(&exe_dir.join(program(PLUGHOST_SIDECAR)));
        touch(&resources.join("core/kinds/audio.sine/kind.oj"));
        touch(&resources.join("core/prebuilt/index"));
        // A development build beside it is not used when the app is installed.
        let dev = dir.join("repo/core");
        touch(&dev.join("target/debug").join(program("oj")));
        let places = Places {
            exe_dir: Some(exe_dir.clone()),
            resources: Some(resources.clone()),
            dev_core: Some(dev),
            ..Places::default()
        };
        let found = find_core(&places).unwrap();
        assert_eq!(found.oj, exe_dir.join(program(OJ_SIDECAR)));
        assert_eq!(
            found.plughost,
            Some(exe_dir.join(program(PLUGHOST_SIDECAR)))
        );
        assert_eq!(found.oj_home, Some(resources.join("core")));
        assert_eq!(found.prebuilt, Some(resources.join("core/prebuilt")));
        // With an OJ_HOME the person named, the installed modules are not
        // handed over: `oj` looks beside the kinds it was told to run.
        let named = find_core(&Places {
            env_oj_home: Some(dir.join("home")),
            ..places.clone()
        })
        .unwrap();
        assert_eq!(named.prebuilt, None);
        // A folder with no index is not handed over; OJ_PREBUILT as the
        // person set it wins.
        std::fs::remove_file(resources.join("core/prebuilt/index")).unwrap();
        assert_eq!(find_core(&places).unwrap().prebuilt, None);
        let mine = find_core(&Places {
            env_prebuilt: Some(dir.join("mine")),
            ..places.clone()
        })
        .unwrap();
        assert_eq!(mine.prebuilt, Some(dir.join("mine")));
        // A program named `oj` beside the app is not the core: an installed
        // app names its sidecar so that it stays off the shell's path.
        let other = dir.join("other");
        touch(&other.join(program("oj")));
        let none = find_core(&Places {
            exe_dir: Some(other),
            ..Places::default()
        });
        assert!(none.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_development_build_uses_the_newest_oj_in_core_target() {
        let dir = scratch("dev");
        let core = dir.join("core");
        touch(&core.join("kinds/audio.sine/kind.oj"));
        let release = core.join("target/release").join(program("oj"));
        let debug = core.join("target/debug").join(program("oj"));
        touch(&release);
        std::thread::sleep(std::time::Duration::from_millis(20));
        touch(&debug);
        let places = Places {
            resources: Some(dir.join("no-resources")),
            dev_core: Some(core.clone()),
            ..Places::default()
        };
        let found = find_core(&places).unwrap();
        assert_eq!(found.oj, debug);
        assert_eq!(found.plughost, None);
        assert_eq!(found.oj_home, Some(core.clone()));
        // Rebuilding release makes it the newer one.
        std::thread::sleep(std::time::Duration::from_millis(20));
        touch(&release);
        assert_eq!(find_core(&places).unwrap().oj, release);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_named_oj_wins_and_must_exist() {
        let dir = scratch("named");
        let mine = dir.join("bin").join(program("oj"));
        touch(&mine);
        touch(&dir.join("bin").join(program("oj-plughost")));
        let found = find_core(&Places {
            env_oj: Some(mine.clone()),
            env_oj_home: Some(dir.join("home")),
            ..Places::default()
        })
        .unwrap();
        assert_eq!(found.oj, mine);
        assert_eq!(
            found.plughost,
            Some(dir.join("bin").join(program("oj-plughost")))
        );
        // OJ_HOME as the person set it is kept.
        assert_eq!(found.oj_home, Some(dir.join("home")));
        let missing = find_core(&Places {
            env_oj: Some(dir.join("nope")),
            ..Places::default()
        })
        .unwrap_err();
        assert!(missing.contains("OPENJAMMER_OJ"), "{missing}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_found_says_where_it_looked_and_how_to_build() {
        let dir = scratch("none");
        let error = find_core(&Places {
            exe_dir: Some(dir.join("bin")),
            resources: Some(dir.join("res")),
            dev_core: Some(dir.join("core")),
            ..Places::default()
        })
        .unwrap_err();
        assert!(error.contains("cargo build -p oj"), "{error}");
        assert!(
            error.contains(
                &dir.join("bin")
                    .join(program(OJ_SIDECAR))
                    .display()
                    .to_string()
            ),
            "{error}"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shipped_kinds_are_mirrored_where_oj_can_keep_its_builds() {
        let dir = scratch("mirror");
        let home = dir.join("resources/core");
        touch(&home.join("kinds/audio.sine/kind.oj"));
        touch(&home.join("kinds/audio.sine/kind.rs"));
        touch(&home.join("kinds/ctl.lfo/kind.oj"));
        touch(&home.join("kinds/ctl.lfo/stray.wasm"));
        touch(&home.join("addons/effects/addon.oj"));
        let into = dir.join("data/core");
        assert_eq!(mirror_shipped(&home, &into).unwrap(), into);
        assert!(into.join("kinds/audio.sine/kind.rs").is_file());
        assert!(into.join("addons/effects/addon.oj").is_file());
        assert!(!into.join("kinds/ctl.lfo/stray.wasm").exists());
        // oj's builds survive the next start; a kind no longer shipped does not.
        touch(&into.join("kinds/.cache/audio.sine.0123.wasm"));
        std::fs::remove_dir_all(home.join("kinds/ctl.lfo")).unwrap();
        std::fs::write(home.join("kinds/audio.sine/kind.rs"), "changed").unwrap();
        mirror_shipped(&home, &into).unwrap();
        assert!(into.join("kinds/.cache/audio.sine.0123.wasm").is_file());
        assert!(!into.join("kinds/ctl.lfo").exists());
        assert_eq!(
            std::fs::read_to_string(into.join("kinds/audio.sine/kind.rs")).unwrap(),
            "changed"
        );
        assert!(mirror_shipped(&dir.join("nowhere"), &into).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_development_core_folder_is_the_repositorys() {
        // A development build finds the repo's core/; a release build (also
        // `cargo test --release`) looks only in its resources.
        let debug = cfg!(debug_assertions);
        match dev_core() {
            Some(core) => {
                assert!(debug, "a release build found {}", core.display());
                assert!(core.join("oj/Cargo.toml").is_file(), "{}", core.display());
            }
            None => assert!(!debug, "a development build found no core/"),
        }
    }
}
