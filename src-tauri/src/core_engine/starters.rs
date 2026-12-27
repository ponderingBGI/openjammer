//! New projects, and the starter sets the app offers as the page does
//! (`scripts/build-core-web.ts`): a new folder made of one of `core/examples`.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// A starter: the id the page asks for, the name of its folder, and its files
/// by what comes after the patch's name, or by where in the folder they are
/// (`/kinds/group.1/kind.oj`).
type Starter = (
    &'static str,
    &'static str,
    &'static [(&'static str, &'static str)],
);

macro_rules! example {
    ($file:literal) => {
        include_str!(concat!("../../../core/examples/", $file))
    };
}

/// A file in the folder of Night train, with where it is in there.
macro_rules! in_train {
    ($file:literal) => {
        (
            $file,
            include_str!(concat!("../../../core/examples/night-train", $file)),
        )
    };
}

const STARTERS: [Starter; 5] = [
    // A new project: what the first one is too.
    ("song", "Song", &[("", super::START)]),
    (
        "beat",
        "Beat",
        &[
            ("", example!("beat.oj")),
            (".layout", example!("beat.oj.layout")),
        ],
    ),
    (
        "loop-station",
        "Loop station",
        &[
            ("", example!("loop-station.oj")),
            (".layout", example!("loop-station.oj.layout")),
        ],
    ),
    (
        "lofi",
        "Lofi",
        &[
            ("", example!("lofi.oj")),
            (".layout", example!("lofi.oj.layout")),
            (".song", example!("lofi.oj.song")),
        ],
    ),
    (
        "night-train",
        "Night train",
        &[
            ("", example!("night-train/night-train.oj")),
            (".layout", example!("night-train/night-train.oj.layout")),
            (".song", example!("night-train/night-train.oj.song")),
            in_train!("/kinds/group.1/kind.oj"),
            in_train!("/kinds/group.1/patch.oj"),
            in_train!("/kinds/group.1/patch.oj.layout"),
            in_train!("/kinds/group.1/README.md"),
            in_train!("/kinds/group.2/kind.oj"),
            in_train!("/kinds/group.2/patch.oj"),
            in_train!("/kinds/group.2/patch.oj.layout"),
            in_train!("/kinds/group.2/README.md"),
            in_train!("/kinds/group.3/kind.oj"),
            in_train!("/kinds/group.3/patch.oj"),
            in_train!("/kinds/group.3/patch.oj.layout"),
            in_train!("/kinds/group.3/README.md"),
            in_train!("/kinds/group.4/kind.oj"),
            in_train!("/kinds/group.4/patch.oj"),
            in_train!("/kinds/group.4/patch.oj.layout"),
            in_train!("/kinds/group.4/README.md"),
        ],
    ),
];

fn starter(id: &str) -> Result<&'static Starter, String> {
    STARTERS
        .iter()
        .find(|(known, ..)| *known == id)
        .ok_or_else(|| format!("there is no starter {id}"))
}

/// What a project made of the starter `id` begins as.
pub fn look(id: &str) -> Result<super::Kept, String> {
    let (_, _, files) = starter(id)?;
    let of = |ending: &str| {
        files
            .iter()
            .find(|(known, _)| *known == ending)
            .map(|(_, text)| text.to_string())
            .unwrap_or_default()
    };
    Ok(super::Kept {
        patch: of(""),
        layout: of(".layout"),
        song: of(".song"),
    })
}

/// Make a project of the starter `id` in `projects`, in a folder of its own:
/// `Beat`, then `Beat 2`. The answer is its patch.
pub fn make(id: &str, projects: &Path) -> Result<PathBuf, String> {
    let (_, title, files) = starter(id)?;
    std::fs::create_dir_all(projects)
        .map_err(|e| format!("cannot create {}: {e}", projects.display()))?;
    for n in 1.. {
        let name = if n == 1 {
            title.to_string()
        } else {
            format!("{title} {n}")
        };
        let folder = projects.join(&name);
        // Making the folder is what claims the name: one that is there is never written into.
        match std::fs::create_dir(&folder) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            made => made.map_err(|e| format!("cannot create {}: {e}", folder.display()))?,
        }
        for (ending, text) in files.iter() {
            let file = match ending.strip_prefix('/') {
                Some(within) => folder.join(within),
                None => folder.join(format!("{name}.oj{ending}")),
            };
            if let Some(within) = file.parent() {
                std::fs::create_dir_all(within)
                    .map_err(|e| format!("cannot create {}: {e}", within.display()))?;
            }
            std::fs::write(&file, text)
                .map_err(|e| format!("cannot write {}: {e}", file.display()))?;
        }
        return Ok(folder.join(format!("{name}.oj")));
    }
    unreachable!("some number is free")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_starter_is_a_new_folder_each_time_and_nothing_else_is_made() {
        let dir = std::env::temp_dir().join(format!("oj-starters-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = make("lofi", &dir).unwrap();
        assert_eq!(first, dir.join("Lofi").join("Lofi.oj"));
        assert!(std::fs::read_to_string(dir.join("Lofi/Lofi.oj.song"))
            .unwrap()
            .contains(" clip "));
        std::fs::write(&first, "mine").unwrap();
        let second = make("lofi", &dir).unwrap();
        assert_eq!(second, dir.join("Lofi 2").join("Lofi 2.oj"));
        assert!(dir.join("Lofi 2/Lofi 2.oj.layout").is_file());
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "mine");
        for id in ["song", "beat", "loop-station"] {
            assert!(make(id, &dir).unwrap().is_file());
        }
        // One with groups brings them: every group its patch has is a kind beside it.
        let train = std::fs::read_to_string(make("night-train", &dir).unwrap()).unwrap();
        let groups: Vec<&str> = train
            .lines()
            .filter_map(|line| line.strip_prefix("node ")?.split(' ').nth(1))
            .filter(|kind| kind.starts_with("group."))
            .collect();
        assert_eq!(groups.len(), 4);
        for group in groups {
            for file in ["kind.oj", "patch.oj", "patch.oj.layout", "README.md"] {
                assert!(dir
                    .join("Night train/kinds")
                    .join(group)
                    .join(file)
                    .is_file());
            }
        }
        assert!(make("../lofi", &dir).is_err());
        // It is drawn as it is made.
        let look = look("lofi").unwrap();
        assert_eq!(look.patch, std::fs::read_to_string(&second).unwrap());
        assert!(look.layout.contains(" place ") && look.song.contains(" clip "));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 6);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
