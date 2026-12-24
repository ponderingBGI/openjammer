//! The home of a confined plugin.
//!
//! A confined plugin host may not read or write the person's home folder.
//! So that what a person saves in a plugin's own menu is kept (presets,
//! favourites, settings), each plugin file has a home folder of its own that
//! lasts, and the host's `HOME` is that folder. The CLAP and the VST3 of one
//! plugin have the same file stem, and so the same home.
//!
//! A few well-known plugins are used in other programs too. The folders they
//! keep their things in are linked into the plugin's home when the person
//! has them, so that a preset saved elsewhere is there, and one saved here
//! is there in the other program. Which folders those are is a table here
//! (`SHARED`), by the name of the file the person installed. What a plugin
//! says of itself opens nothing: one could name itself after a folder it
//! wants.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Folders a plugin finds in its home from the start, as it would in a
/// person's: some keep their things in the home folder itself, under another
/// name, when there is no `Documents`.
const MADE: [&str; 6] = [
    ".cache",
    ".config",
    ".local/share",
    ".local/state",
    "Documents",
    "Music",
];

/// The variables that name places in the home folder. The host is given none
/// of them, so that a plugin takes the places they stand for from its `HOME`.
/// They are not set to those places, because a plugin may keep its things
/// under another name when they are set: Vitalium looks in
/// `~/.local/share/vitalium`, and in `Vitalium` inside `XDG_DATA_HOME`.
const XDG: [&str; 4] = [
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
];

/// The stem of a plugin's file, and the folders in the home folder that the
/// plugin shares with other programs. Every one of them is that plugin's
/// alone: never a folder that others keep something in too.
const SHARED: &[(&str, &[&str])] = &[
    ("Surge XT", SURGE),
    ("Surge XT Effects", SURGE),
    ("Dexed", &[".local/share/DigitalSuburban/Dexed"]),
    ("Odin2", &[".local/share/odin2"]),
    ("Vital", &[".local/share/vital", ".vital"]),
    ("Vitalium", &[".local/share/vitalium", ".vitalium"]),
    ("Cardinal", CARDINAL),
    ("CardinalFX", CARDINAL),
    ("CardinalSynth", CARDINAL),
    ("CardinalMini", CARDINAL),
    ("OB-Xd", &["Documents/discoDSP/OB-Xd"]),
    (
        "OB-Xf",
        &[
            "Documents/Surge Synth Team/OB-Xf",
            "Documents/OB-Xf",
            ".Surge Synth Team/OB-Xf",
            ".local/share/Surge Synth Team/OB-Xf",
        ],
    ),
    (
        "Six Sines",
        &[
            "Documents/BaconPaul/SixSines",
            "Documents/SixSines",
            ".BaconPaul/SixSines",
            ".SixSines",
        ],
    ),
    ("DecentSampler", &[".config/DecentSampler"]),
    (
        "sfizz",
        &["Documents/SFZ instruments", ".config/SFZTools/sfizz"],
    ),
    ("Geonkick", &[".local/share/geonkick", ".config/geonkick"]),
    ("CHOWTapeModel", &[".config/ChowdhuryDSP/ChowTape"]),
    ("BYOD", &[".config/ChowdhuryDSP/BYOD"]),
    (
        "ChowMultiTool",
        &[
            "Documents/Chowdhury DSP/Presets/ChowMultiTool",
            ".config/ChowdhuryDSP/ChowMultiTool",
        ],
    ),
];

const SURGE: &[&str] = &[
    "Documents/Surge XT",
    "Documents/Surge Synth Team/Surge XT",
    ".Surge XT",
    ".Surge Synth Team/Surge XT",
    ".local/share/surge-xt",
    ".local/share/Surge XT",
    ".local/share/Surge Synth Team/Surge XT",
];

const CARDINAL: &[&str] = &["Documents/Cardinal"];

/// Where the homes of plugins are kept: `OJ_PLUGIN_HOMES`, or
/// `~/.local/share/openjammer/plugin-homes`. An empty `OJ_PLUGIN_HOMES`
/// means none: a plugin's home then goes when its host ends.
pub fn homes_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_PLUGIN_HOMES") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => Some(person()?.join(".local/share/openjammer/plugin-homes")),
    }
}

/// The person's own home folder.
fn person() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").filter(|h| !h.is_empty())?;
    Some(PathBuf::from(home))
}

/// A home that lasts, and what the host may do there.
#[derive(Clone, Copy)]
pub struct Lasting<'a> {
    /// The folder with the homes of all plugins.
    pub homes: &'a Path,
    /// The host only looks: it changes nothing in the home, nor in the
    /// person's folders that are linked into it.
    pub looks: bool,
}

/// The home of the plugin in `file`, inside `homes`: the stem of its file
/// with every character that is not a letter, a digit, `_`, `-` or `.` made
/// a dash. It is always a folder in `homes`, never `homes` itself or one
/// above it.
pub fn home_in(homes: &Path, file: &Path) -> PathBuf {
    let stem = file.file_stem().unwrap_or_default().to_string_lossy();
    let safe: String = stem
        .chars()
        .map(
            |c| match c.is_alphanumeric() || matches!(c, '_' | '-' | '.') {
                true => c,
                false => '-',
            },
        )
        .collect();
    match safe.trim_matches(['-', '.']) {
        "" => homes.join("plugin"),
        safe => homes.join(safe),
    }
}

/// A folder the plugin shares with other programs: its place in the
/// plugin's home, and the person's own folder, which may not be there.
pub type Link = (PathBuf, PathBuf);

/// The folders of the person's that the plugin in `file` may use, for a
/// plugin whose home is `home`.
fn links(file: &Path, home: &Path) -> Vec<Link> {
    let stem = file.file_stem().unwrap_or_default().to_string_lossy();
    let (Some(person), Some((_, places))) = (
        person(),
        SHARED.iter().find(|(s, _)| s.eq_ignore_ascii_case(&stem)),
    ) else {
        return Vec::new();
    };
    let documents = documents(&person);
    let real = |place: &str| {
        let elsewhere = documents
            .as_ref()
            .zip(place.strip_prefix("Documents/"))
            .map(|(documents, inside)| documents.join(inside));
        match elsewhere {
            Some(folder) if folder.is_dir() => folder,
            _ => person.join(place),
        }
    };
    places.iter().map(|p| (home.join(p), real(p))).collect()
}

/// The person's documents folder as their desktop named it, `~/Dokumente`
/// say: `XDG_DOCUMENTS_DIR` in `user-dirs.dirs`, where plugins look too.
fn documents(person: &Path) -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME").filter(|c| !c.is_empty());
    let config = config.map_or_else(|| person.join(".config"), PathBuf::from);
    let text = std::fs::read_to_string(config.join("user-dirs.dirs")).ok()?;
    let line = text.lines().find_map(|line| {
        let value = line.trim().strip_prefix("XDG_DOCUMENTS_DIR=")?;
        value.strip_prefix('"')?.strip_suffix('"')
    })?;
    Some(match line.strip_prefix("$HOME/") {
        Some(inside) => person.join(inside),
        None => PathBuf::from(line),
    })
}

/// Whether the plugin in `file` has things of its own to be seen: its home is
/// there from when it played, or a folder of the person's that it may use.
pub fn has_things(homes: &Path, file: &Path) -> bool {
    let home = home_in(homes, file);
    home.is_dir() || links(file, &home).iter().any(|(_, real)| real.is_dir())
}

/// Give the plugin host that `run` starts through the worker helper a home:
/// the one in `homes` that lasts, with the person's folders the plugin may
/// use, or without `homes` one in the host's `scratch` folder, which goes
/// with it. Comes before the helper's `--`.
pub fn give(run: &mut Command, file: &Path, scratch: &Path, homes: Option<Lasting>) {
    let throwaway = scratch.join("home");
    let looks = homes.is_some_and(|homes| homes.looks);
    let lasting = homes.and_then(|homes| {
        let home = std::path::absolute(home_in(homes.homes, file)).ok()?;
        match std::fs::create_dir_all(&home) {
            Ok(()) => Some(home),
            Err(e) => {
                eprintln!(
                    "oj: {}: {e}: what is saved in the plugin's own menu will not be kept",
                    home.display()
                );
                None
            }
        }
    });
    if let Some(home) = &lasting {
        for (place, real) in links(file, home) {
            run.arg("--link").arg(place).arg(real);
        }
    }
    let word = match looks && lasting.is_some() {
        true => "--home-read",
        false => "--home",
    };
    let home = lasting.unwrap_or(throwaway);
    run.arg(word).arg(&home).env("HOME", &home);
    for name in XDG {
        run.env_remove(name);
    }
}

/// Make the folders of the plugin's home, and link into it those of the
/// person's folders that are there. The helper does this once it is
/// confined: a plugin may have put a link of its own in its home, and the
/// limits then keep this from making anything where that leads.
///
/// What cannot be made is left out, and what is there already is left as it
/// is: another engine may make the same at the same time, and a folder the
/// plugin made for itself holds what the person saved.
pub fn make(home: &Path, links: &[Link]) {
    for folder in MADE {
        let _ = std::fs::create_dir_all(home.join(folder));
    }
    for (place, real) in links {
        // A link whose folder is gone would keep the plugin from making its
        // own there.
        if place.is_symlink() && !place.exists() {
            let _ = std::fs::remove_file(place);
        }
        if real.is_dir() {
            if let Some(parent) = place.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            #[cfg(unix)]
            let _ = std::os::unix::fs::symlink(real, place);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_is_a_folder_inside_the_homes_whatever_the_file_is_called() {
        let home = |file: &str| home_in(Path::new("/homes"), Path::new(file));
        assert_eq!(home("/a/Surge XT.clap"), Path::new("/homes/Surge-XT"));
        assert_eq!(home("/b/Surge XT.vst3"), Path::new("/homes/Surge-XT"));
        assert_eq!(home("/a/é1.clap"), Path::new("/homes/é1"));
        for hostile in ["/a/...clap", "/a/. ..clap", "/a/--.clap", "/", ""] {
            assert_eq!(home(hostile), Path::new("/homes/plugin"), "{hostile}");
        }
    }

    /// A plugin may write in its folders, so none may hold another's, or
    /// be one that many programs use.
    #[test]
    fn a_shared_folder_is_one_plugins_alone() {
        let all: Vec<&str> = SHARED.iter().flat_map(|(_, p)| p.iter().copied()).collect();
        for place in &all {
            let path = Path::new(place);
            assert!(!MADE.contains(place), "{place}");
            assert!(path.is_relative(), "{place}");
            assert!(!path.components().any(|c| c.as_os_str() == ".."), "{place}");
            let holds = |other: &&&str| *other != place && Path::new(other).starts_with(path);
            assert_eq!(all.iter().find(holds), None, "{place} holds another's");
        }
    }

    /// The host is told of no place in the person's home.
    #[test]
    fn a_host_has_its_home_and_no_other() {
        let dir = std::env::temp_dir().join(format!("oj-plughome-env-{}", std::process::id()));
        let homes = dir.join("homes");
        let env = |homes: Option<&Path>| {
            let mut run = Command::new("oj");
            let looks = false;
            let homes = homes.map(|homes| Lasting { homes, looks });
            give(&mut run, Path::new("/a/Mine.clap"), &dir, homes);
            run.get_envs()
                .map(|(k, v)| (k.to_os_string(), v.map(PathBuf::from)))
                .collect::<std::collections::HashMap<_, _>>()
        };
        for (homes, home) in [
            (Some(homes.as_path()), homes.join("Mine")),
            (None, dir.join("home")),
        ] {
            let env = env(homes);
            assert_eq!(env[std::ffi::OsStr::new("HOME")], Some(home));
            for name in XDG {
                assert_eq!(env[std::ffi::OsStr::new(name)], None, "{name}");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What one engine finds half done, or done, by another is no trouble.
    #[test]
    #[cfg(unix)]
    fn a_home_is_made_again_without_touching_what_is_there() {
        let dir = std::env::temp_dir().join(format!("oj-plughome-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (home, real) = (dir.join("home"), dir.join("real"));
        std::fs::create_dir_all(real.join("a")).unwrap();
        std::fs::create_dir_all(real.join("b")).unwrap();
        std::fs::create_dir_all(home.join("x/b")).unwrap();
        std::fs::write(home.join("x/b/saved"), "mine").unwrap();
        let link = |name: &str| (home.join("x").join(name), real.join(name));
        let links = [link("a"), link("b"), link("c")];
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| make(&home, &links));
            }
        });
        assert_eq!(
            std::fs::read_link(home.join("x/a")).unwrap(),
            real.join("a")
        );
        // The plugin's own folder stays, and one the person lacks is not
        // made for them.
        let saved = std::fs::read_to_string(home.join("x/b/saved"));
        assert_eq!(saved.unwrap(), "mine");
        assert!(!home.join("x/c").is_symlink() && !real.join("c").exists());
        // The person's folder is gone: the plugin can make its own there.
        std::fs::remove_dir_all(real.join("a")).unwrap();
        make(&home, &links);
        std::fs::create_dir(home.join("x/a")).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
