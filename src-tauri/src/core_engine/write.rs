//! Write a written kind from the app: the two files of a `kind.sig` kind,
//! beside the patch the app's engine serves, and nothing else.
//!
//! A written kind (`made.<name>`) is a folder `kinds/made.<name>/` beside
//! the patch holding `kind.oj` (its ports) and `kind.sig` (its program, which
//! `oj` compiles itself). The page hands over the id and the two texts; it
//! never names a path:
//!
//! 1. The folder is always `<the served patch's folder>/kinds/<kind>/`, from
//!    the engine this app started ([`write_kind`]). No served patch, no write.
//! 2. The id is a kind id ([`super::allow::kind_ok`]) that starts with
//!    `made.`, so it never takes the place of a shipped kind and is never a
//!    path or an option ([`written_ok`]).
//! 3. Each text is at most 64 KiB, UTF-8 (it came as a string) with no NUL.
//!    What the manifest may say is `oj`'s to decide: it refuses a `kind.sig`
//!    kind with `needs`, `limit`, `clock`, `sends`, `costs`, a worker or
//!    ports that lead into a patch (`core/oj/src/sig.rs`, `kinds.rs`), and a
//!    folder whose name is not the manifest's id. Whatever the texts say,
//!    only these two files are written, and both stay what they are: data.
//! 4. Each file is written to a temporary file in the kind's folder and
//!    renamed over the old one; `kind.sig` first, `kind.oj` last, since a
//!    folder without `kind.oj` is not a kind to `oj` yet.
//! 5. An existing folder is written into only when it is a `kind.sig` kind
//!    already: it holds a `kind.sig` and nothing beyond `kind.oj`,
//!    `kind.sig` and `README.md` (a `kind.rs`, a `patch.oj`, a worker, a
//!    plugin or a frozen module make it another sort of kind). A `kinds` or
//!    `kinds/<kind>` that is a symbolic link is refused, and the folder must
//!    resolve to a place under the patch's folder.
//!
//! It starts no process and allows nothing: the served engine sees the
//! folder change by itself, and a written kind runs only once the person
//! allowed that version ([`super::allow::allow_written`]).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// How the id of a written kind starts (`WRITTEN_PREFIX` in
/// `core/oj/src/kinds.rs`).
pub const WRITTEN_PREFIX: &str = "made.";

/// The most a text may be: `kind.oj` or `kind.sig`. `oj` holds a `kind.sig`
/// to the same size.
pub const MOST_TEXT: usize = 64 * 1024;

/// The longest id taken: well under the 255 bytes a file name may have.
pub const MOST_ID: usize = 100;

/// The files a written kind's folder may hold: the two written here, and a
/// README a person may have added.
const KIND_FILES: [&str; 3] = ["kind.oj", "kind.sig", "README.md"];

/// The temporary files this writes, as their names start and end, so that
/// one left by a write that was cut short does not bar the next.
const PART_START: [&str; 2] = [".kind.oj.", ".kind.sig."];
const PART_END: &str = ".part";

/// A written kind's id: a kind id the engine takes, never an option or a
/// path, that starts with `made.` and names something after it.
pub fn written_ok(kind: &str) -> Result<(), String> {
    let shown: String = kind.chars().take(40).collect();
    super::allow::kind_ok(kind).map_err(|_| format!("'{shown}' is not a written kind's id"))?;
    match kind.strip_prefix(WRITTEN_PREFIX) {
        _ if kind.len() > MOST_ID => Err(format!(
            "a written kind's id is at most {MOST_ID} letters long"
        )),
        Some(name) if !name.is_empty() => Ok(()),
        _ => Err(format!(
            "'{shown}' is not a written kind's id: it starts with {WRITTEN_PREFIX} and names the kind after it"
        )),
    }
}

/// A text the app writes: at most [`MOST_TEXT`] bytes, with no NUL.
pub fn text_ok(file: &str, text: &str) -> Result<(), String> {
    if text.len() > MOST_TEXT {
        return Err(format!("{file} is longer than 64 KiB"));
    }
    if text.contains('\0') {
        return Err(format!("{file} holds a NUL character"));
    }
    Ok(())
}

/// A symbolic link at `path` is refused; what is there, if anything, is
/// told: `Ok(true)` a folder, `Ok(false)` nothing.
fn folder_at(path: &Path, said: &str) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{said} is a link to another place: nothing was written"
        )),
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(format!("{said} is not a folder: nothing was written")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{said} cannot be read: {}", e.kind())),
    }
}

/// Make the folder at `path` unless it is there (made meanwhile counts as
/// there), then look again: still a folder of its own, not a link.
fn make_folder(path: &Path, said: &str) -> Result<bool, String> {
    if folder_at(path, said)? {
        return Ok(true);
    }
    match std::fs::create_dir(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(format!("{said} could not be made: {}", e.kind())),
    }
    folder_at(path, said)?;
    Ok(false)
}

/// Whether a folder that is there already is a `kind.sig` kind's, the only
/// sort written over: it holds a `kind.sig` and nothing but the files a
/// written kind has (and a temporary file of a write cut short).
fn written_folder(folder: &Path, said: &str) -> Result<(), String> {
    let entries =
        std::fs::read_dir(folder).map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
    let mut sig = false;
    for entry in entries {
        let entry = entry.map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let part = PART_START.iter().any(|s| name.starts_with(s)) && name.ends_with(PART_END);
        let kind_file = KIND_FILES.contains(&name.as_str());
        let plain = entry
            .file_type()
            .map(|t| t.is_file() && !t.is_symlink())
            .unwrap_or(false);
        if !(kind_file || part) || !plain {
            return Err(format!(
                "{said} is another sort of kind (it holds {}): only a kind written in kind.sig is written over",
                name.chars().take(60).collect::<String>()
            ));
        }
        sig |= name == "kind.sig";
    }
    match sig {
        true => Ok(()),
        false => Err(format!(
            "{said} is another sort of kind (it has no kind.sig): only a kind written in kind.sig is written over"
        )),
    }
}

/// Write `text` as `name` in `folder`: into a temporary file there, flushed
/// to the disk, then renamed over the file of that name.
fn put(folder: &Path, name: &str, text: &str) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let part = folder.join(format!(
        ".{name}.{}.{}{PART_END}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let written = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&part, folder.join(name))
    })();
    written.map_err(|e| {
        let _ = std::fs::remove_file(&part);
        format!("{name} could not be written: {}", e.kind())
    })
}

/// Write the written kind `kind` beside the patch the engine serves: its
/// ports `kind.oj` and its program `kind.sig`, and nothing else. `served`
/// is the patch the app's engine serves, never a path the page named.
pub fn write_kind(
    served: Option<&Path>,
    kind: &str,
    ports: &str,
    source: &str,
) -> Result<(), String> {
    written_ok(kind)?;
    text_ok("kind.oj", ports)?;
    text_ok("kind.sig", source)?;
    let served = served
        .filter(|p| p.is_file())
        .ok_or("no project is served, so there is nowhere to write a kind")?;
    let parent = served
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let home: PathBuf = std::fs::canonicalize(parent)
        .map_err(|e| format!("the project's folder cannot be read: {}", e.kind()))?;
    let kinds = home.join("kinds");
    make_folder(&kinds, "kinds")?;
    let said = format!("kinds/{kind}");
    let folder = kinds.join(kind);
    let there = make_folder(&folder, &said)?;
    // Where it leads, after every link: still under the patch's folder.
    let real = std::fs::canonicalize(&folder)
        .map_err(|e| format!("{said} cannot be read: {}", e.kind()))?;
    if !real.starts_with(&home) {
        return Err(format!(
            "{said} leads out of the project's folder: nothing was written"
        ));
    }
    if there {
        written_folder(&real, &said)?;
    }
    put(&real, "kind.sig", source)?;
    put(&real, "kind.oj", ports)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORTS: &str =
        "kind made.tone\nin  freq  value default=440 min=20 max=2000 unit=Hz\nout audio stream\n";
    const SOURCE: &str = "audio = sine(freq) * 0.5\n";

    /// A patch in a folder of its own: the folder, and the patch.
    fn project(name: &str) -> (PathBuf, PathBuf) {
        let dir = super::super::process::tests::scratch(name);
        let patch = dir.join("set/set.oj");
        std::fs::create_dir_all(patch.parent().unwrap()).unwrap();
        std::fs::write(&patch, "").unwrap();
        (dir, patch)
    }

    /// Every file under `dir`, by its path from there, sorted.
    fn files(dir: &Path) -> Vec<String> {
        let mut all = Vec::new();
        let mut folders = vec![dir.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() && !path.is_symlink() {
                    folders.push(path.clone());
                }
                all.push(path.strip_prefix(dir).unwrap().display().to_string());
            }
        }
        all.sort();
        all
    }

    #[test]
    fn only_a_written_kinds_id_is_taken_never_a_path_an_option_or_a_shipped_kind() {
        for ok in ["made.tone", "made.my-lp_2", "made.a.b", "made.X"] {
            assert!(written_ok(ok).is_ok(), "{ok}");
        }
        let long = format!("made.{}", "a".repeat(MOST_ID));
        for bad in [
            "",
            "made.",
            "made",
            "audio.gain",
            "picture.codex",
            "../x",
            "made./x",
            "made.a/b",
            "made.a\\b",
            "/made.x",
            "/tmp/made.x",
            "C:\\made.x",
            "-made.x",
            "--json",
            ".made.x",
            "made.a b",
            "made.a\nb",
            "made.a\0b",
            "made.ï",
            "MADE.x",
            long.as_str(),
        ] {
            assert!(written_ok(bad).is_err(), "{bad:?}");
        }
        assert!(written_ok(&format!("made.{}", "a".repeat(MOST_ID - 5))).is_ok());
    }

    #[test]
    fn each_text_is_at_most_64_kib_and_holds_no_nul() {
        assert!(text_ok("kind.sig", SOURCE).is_ok());
        assert!(text_ok("kind.sig", "").is_ok());
        assert!(text_ok("kind.sig", &"a".repeat(MOST_TEXT)).is_ok());
        let over = text_ok("kind.sig", &"a".repeat(MOST_TEXT + 1)).unwrap_err();
        assert_eq!(over, "kind.sig is longer than 64 KiB");
        // Counted in bytes, as on the disk: 2 bytes a letter here.
        assert!(text_ok("kind.oj", &"é".repeat(MOST_TEXT / 2 + 1)).is_err());
        assert_eq!(
            text_ok("kind.oj", "kind made.x\0").unwrap_err(),
            "kind.oj holds a NUL character"
        );
        // Each of the two is held to it by the write.
        let (dir, patch) = project("write-sizes");
        let big = "a".repeat(MOST_TEXT + 1);
        assert!(write_kind(Some(&patch), "made.tone", &big, SOURCE).is_err());
        assert!(write_kind(Some(&patch), "made.tone", PORTS, &big).is_err());
        assert!(write_kind(Some(&patch), "made.tone", PORTS, "a\0").is_err());
        assert_eq!(files(&dir), ["set", "set/set.oj"], "nothing was written");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn it_writes_the_two_files_beside_the_served_patch_and_nothing_else() {
        let (dir, patch) = project("write-two");
        write_kind(Some(&patch), "made.tone", PORTS, SOURCE).unwrap();
        assert_eq!(
            files(&dir),
            [
                "set",
                "set/kinds",
                "set/kinds/made.tone",
                "set/kinds/made.tone/kind.oj",
                "set/kinds/made.tone/kind.sig",
                "set/set.oj",
            ]
        );
        let folder = dir.join("set/kinds/made.tone");
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.oj")).unwrap(),
            PORTS
        );
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            SOURCE
        );
        // Written again: the new texts take the old ones' place, whole.
        let louder = "audio = sine(freq) * 0.9\n";
        write_kind(Some(&patch), "made.tone", PORTS, louder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("kind.sig")).unwrap(),
            louder
        );
        assert_eq!(
            files(&folder),
            ["kind.oj", "kind.sig"],
            "no temporary file is left"
        );
        // A README a person added, or a temporary file of a write cut short,
        // does not make it another sort of kind.
        std::fs::write(folder.join("README.md"), "Mine.\n").unwrap();
        std::fs::write(folder.join(".kind.sig.1.2.part"), "half").unwrap();
        write_kind(Some(&patch), "made.tone", PORTS, SOURCE).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join("README.md")).unwrap(),
            "Mine.\n"
        );
        // Whatever the manifest says, it is two files of text: what runs is
        // oj's to decide.
        let worker = "kind made.tone\nworker ./run.sh\nneeds net\nout audio stream\n";
        write_kind(Some(&patch), "made.tone", worker, SOURCE).unwrap();
        assert!(!folder.join("run.sh").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_folder_is_always_the_served_patchs_and_without_one_nothing_is_written() {
        let (dir, patch) = project("write-served");
        let refused = write_kind(None, "made.tone", PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "no project is served, so there is nowhere to write a kind"
        );
        // A served patch that is no longer there is none.
        let gone = dir.join("gone/gone.oj");
        assert!(write_kind(Some(&gone), "made.tone", PORTS, SOURCE).is_err());
        assert_eq!(files(&dir), ["set", "set/set.oj"]);
        // An id that would lead elsewhere is refused before any folder is made.
        for bad in [
            "../x",
            "made./../../x",
            "/tmp/made.x",
            "audio.gain",
            "made.",
        ] {
            assert!(
                write_kind(Some(&patch), bad, PORTS, SOURCE).is_err(),
                "{bad}"
            );
        }
        assert_eq!(files(&dir), ["set", "set/set.oj"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_kind_of_another_sort_is_never_written_over() {
        let (dir, patch) = project("write-other");
        let kinds = dir.join("set/kinds");
        let other = |id: &str, files: &[(&str, &str)]| {
            let folder = kinds.join(id);
            std::fs::create_dir_all(&folder).unwrap();
            for (name, text) in files {
                std::fs::write(folder.join(name), text).unwrap();
            }
        };
        // Hand-written in Rust.
        other(
            "made.rs",
            &[
                ("kind.oj", "kind made.rs\n"),
                ("kind.rs", "pub struct State;\n"),
                ("README.md", ""),
            ],
        );
        // Made of a patch.
        other(
            "made.group",
            &[
                ("kind.oj", "kind made.group\n"),
                ("patch.oj", ""),
                ("README.md", ""),
            ],
        );
        // A worker, with a kind.sig beside it.
        other(
            "made.work",
            &[
                ("kind.oj", "kind made.work\n"),
                ("kind.sig", ""),
                ("run.sh", ""),
            ],
        );
        // Frozen.
        other(
            "made.frozen",
            &[("kind.oj", ""), ("kind.sig", ""), ("kind.wasm", "")],
        );
        // A plugin.
        other("made.plug", &[("plugin", ""), ("kind.sig", "")]);
        // An empty folder, and one with only a manifest.
        other("made.empty", &[]);
        other("made.bare", &[("kind.oj", "kind made.bare\n")]);
        let before: Vec<(String, Vec<u8>)> = files(&dir)
            .into_iter()
            .filter(|f| dir.join(f).is_file())
            .map(|f| (f.clone(), std::fs::read(dir.join(&f)).unwrap()))
            .collect();
        for id in [
            "made.rs",
            "made.group",
            "made.work",
            "made.frozen",
            "made.plug",
            "made.empty",
            "made.bare",
        ] {
            let refused = write_kind(Some(&patch), id, PORTS, SOURCE).unwrap_err();
            assert!(refused.contains("another sort of kind"), "{id}: {refused}");
            assert!(!refused.contains(&dir.display().to_string()), "{refused}");
        }
        // A folder inside, a kind.sig that is a folder: another sort too.
        other("made.deep", &[("kind.sig", "")]);
        std::fs::create_dir(kinds.join("made.deep/inner")).unwrap();
        assert!(write_kind(Some(&patch), "made.deep", PORTS, SOURCE).is_err());
        std::fs::create_dir_all(kinds.join("made.dir/kind.sig")).unwrap();
        assert!(write_kind(Some(&patch), "made.dir", PORTS, SOURCE).is_err());
        // Not a byte of them changed.
        for (file, bytes) in before {
            assert_eq!(std::fs::read(dir.join(&file)).unwrap(), bytes, "{file}");
        }
        // A file where the folder would be.
        std::fs::write(kinds.join("made.file"), "").unwrap();
        assert!(write_kind(Some(&patch), "made.file", PORTS, SOURCE).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn it_never_follows_a_link_out_of_the_patchs_folder() {
        use std::os::unix::fs::symlink;
        let (dir, patch) = project("write-links");
        let outside = dir.join("outside");
        std::fs::create_dir_all(outside.join("made.tone")).unwrap();
        std::fs::write(outside.join("made.tone/kind.sig"), "").unwrap();
        // `kinds` is a link elsewhere.
        symlink(&outside, dir.join("set/kinds")).unwrap();
        let refused = write_kind(Some(&patch), "made.tone", PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "kinds is a link to another place: nothing was written"
        );
        std::fs::remove_file(dir.join("set/kinds")).unwrap();
        // `kinds/<kind>` is a link elsewhere, and one that stays inside.
        std::fs::create_dir(dir.join("set/kinds")).unwrap();
        symlink(outside.join("made.tone"), dir.join("set/kinds/made.tone")).unwrap();
        let refused = write_kind(Some(&patch), "made.tone", PORTS, SOURCE).unwrap_err();
        assert_eq!(
            refused,
            "kinds/made.tone is a link to another place: nothing was written"
        );
        std::fs::create_dir(dir.join("set/kinds/made.real")).unwrap();
        std::fs::write(dir.join("set/kinds/made.real/kind.sig"), "").unwrap();
        symlink(
            dir.join("set/kinds/made.real"),
            dir.join("set/kinds/made.near"),
        )
        .unwrap();
        assert!(write_kind(Some(&patch), "made.near", PORTS, SOURCE).is_err());
        // A dangling link is a link too: nothing is made where it points.
        symlink(dir.join("nowhere"), dir.join("set/kinds/made.dangling")).unwrap();
        assert!(write_kind(Some(&patch), "made.dangling", PORTS, SOURCE).is_err());
        assert!(!dir.join("nowhere").exists());
        // A kind.sig that is a link is not a file of the kind's own.
        std::fs::create_dir(dir.join("set/kinds/made.linked")).unwrap();
        symlink(
            outside.join("made.tone/kind.sig"),
            dir.join("set/kinds/made.linked/kind.sig"),
        )
        .unwrap();
        assert!(write_kind(Some(&patch), "made.linked", PORTS, SOURCE).is_err());
        assert_eq!(
            std::fs::read(outside.join("made.tone/kind.sig")).unwrap(),
            b""
        );
        assert_eq!(
            files(&outside),
            ["made.tone", "made.tone/kind.sig"],
            "nothing was written outside"
        );
        // The patch's own folder may be reached through a link: that is
        // where the person keeps it, and the kind goes under it.
        let elsewhere = dir.join("via");
        symlink(dir.join("set"), &elsewhere).unwrap();
        let via = PORTS.replace("made.tone", "made.via");
        write_kind(Some(&elsewhere.join("set.oj")), "made.via", &via, SOURCE).unwrap();
        assert!(dir.join("set/kinds/made.via/kind.sig").is_file());
        // The link at kinds/made.tone is still refused, and still a link.
        assert!(std::fs::symlink_metadata(dir.join("set/kinds/made.tone"))
            .unwrap()
            .file_type()
            .is_symlink());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The kind the app wrote is the kind `oj` finds, asks about, refuses to
    /// play until this version is allowed, and plays once it is: on the real
    /// `oj` this repository built.
    #[test]
    fn oj_finds_the_written_kind_refuses_it_until_allowed_and_then_plays_its_source() {
        use super::super::allow::{allow_written, Ask, Dialog, Oj, Said};
        use std::ffi::OsString;
        use std::process::{Command, Stdio};
        use std::time::Duration;

        struct Yes;
        impl Ask for Yes {
            fn ask(&self, _: &Dialog) -> bool {
                true
            }
        }

        // The one-dialog guard is shared with the allow tests: take turns.
        let _turn = super::super::allow::tests::TURN
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let Some(oj) = super::super::process::tests::real_oj() else {
            return;
        };
        let (dir, patch) = project("write-oj");
        std::fs::write(
            &patch,
            "node a made.tone\nnode out audio.out\nwire a.audio -> out.audio\n",
        )
        .unwrap();
        let env: Vec<(OsString, OsString)> = vec![
            ("OJ_GRANTS".into(), dir.join("grants").into_os_string()),
            ("OJ_BUILT".into(), dir.join("built").into_os_string()),
            ("OJ_STORE".into(), OsString::new()),
            ("OJ_TRUST".into(), "open".into()),
        ];
        let run = |args: &[&str]| {
            let out = Command::new(&oj)
                .args(args)
                .current_dir(patch.parent().unwrap())
                .envs(env.iter().map(|(k, v)| (k, v)))
                .stdin(Stdio::null())
                .output()
                .unwrap();
            let mut said = String::from_utf8_lossy(&out.stdout).into_owned();
            said.push_str(&String::from_utf8_lossy(&out.stderr));
            (out.status.success(), said)
        };
        let wav = dir.join("out.wav");
        let render = || {
            let _ = std::fs::remove_file(&wav);
            let (ok, said) = run(&[
                "render",
                &patch.display().to_string(),
                "--seconds",
                "0.05",
                "--out",
                &wav.display().to_string(),
            ]);
            let samples: Vec<f32> = match std::fs::read(&wav) {
                Ok(bytes) if ok && bytes.len() > 44 => bytes[44..]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| f32::from_le_bytes(*b))
                    .collect(),
                _ => Vec::new(),
            };
            (ok, said, samples)
        };
        let loud = |samples: &[f32]| samples.iter().fold(0f32, |most, s| most.max(s.abs()));

        write_kind(Some(&patch), "made.tone", PORTS, SOURCE).unwrap();
        let (ok, shown) = run(&[
            "grant",
            "made.tone",
            &patch.display().to_string(),
            "--show",
            "--json",
        ]);
        assert!(ok, "{shown}");
        assert!(
            shown.contains(r#""written":true"#) && shown.contains(r#""allowed":false"#),
            "{shown}"
        );
        // Before the grant: refused, or silent.
        let (ok, said, samples) = render();
        assert!(
            !ok || loud(&samples) == 0.0,
            "it played before it was allowed: {said}"
        );
        if !ok {
            assert!(said.contains("oj grant made.tone"), "{said}");
        }

        // Allowed in the app's way: the version `oj grant --show` showed.
        let oj_run = Oj {
            program: &oj,
            env: &env,
        };
        let said = allow_written(&oj_run, Some(&patch), "made.tone", &Yes, Duration::ZERO);
        assert_eq!(said, Ok(Said::Yes));
        let (ok, said, samples) = render();
        assert!(ok, "{said}");
        // The source's sound: a sine of 440 Hz at half its height.
        let peak = loud(&samples);
        assert!((0.45..=0.5001).contains(&peak), "peak {peak}: {said}");

        // Written again: the new version is not allowed until asked again.
        write_kind(
            Some(&patch),
            "made.tone",
            PORTS,
            "audio = sine(freq) * 0.25\n",
        )
        .unwrap();
        let (ok, said, samples) = render();
        assert!(
            !ok || loud(&samples) == 0.0,
            "a changed one played unasked: {said}"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
