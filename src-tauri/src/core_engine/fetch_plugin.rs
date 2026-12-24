//! Fetch a free plugin the person picked by its name, and install it.
//!
//! The app carries the list of them (`plugins/list.json`, written by
//! `scripts/build-plugin-list.ts`): where each lies and the SHA-256 of its
//! file. So nobody is asked while a person types, the page names a plugin and
//! never a place, and a file that is not the listed one is not opened. The
//! person says yes in the system's own dialog first, since a plugin is a
//! program; then it is downloaded, unpacked in a folder only they can open, and
//! `oj plugins install` does the rest, as for one that is dropped ([`plugin`]).

use std::collections::BTreeMap;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use super::allow::{show, Ask, Dialog, Heard, Oj};
use super::download::{client, fetch, stopped, Hosts, Stop};
use super::plugin::{self, Came, Folder, Installed, TRUST};

/// The event a download's progress is told with: `{"id","done"}`, `done` the
/// share of it from 0 to 1.
pub const EVENT: &str = "core-plugin-fetch";

/// The most one may be once it is unpacked.
const MOST_UNPACKED: u64 = 4 << 30;

/// How deep in an archive a plugin is looked for.
const DEEPEST: usize = 8;

/// The endings of what can be unpacked.
const PACKED: [&str; 5] = [".zip", ".tar.gz", ".tgz", ".tar.xz", ".deb"];

/// The endings of plugins, the format to take first before the others.
const ENDINGS: [&str; 3] = ["clap", "vst3", "component"];

/// A plugin's file for one system and processor.
#[derive(Debug, Clone, serde::Deserialize)]
struct Archive {
    url: String,
    /// 64 hex digits.
    sha256: String,
    size: u64,
    /// A folder of the Debian package's `usr/share` that the plugin finds in
    /// the person's own too, with its sounds in it.
    #[serde(default)]
    share: Option<String>,
}

/// A plugin of the list.
#[derive(Debug, serde::Deserialize)]
struct Listed {
    id: String,
    name: String,
    by: String,
    /// What it is, in words a person looks for.
    words: Vec<String>,
    /// What comes with it under another name, each with its maker.
    #[serde(default)]
    gives: Vec<(String, String)>,
    /// By `<system>-<processor>`, in Rust's words.
    get: BTreeMap<String, Archive>,
}

/// A plugin as the page offers it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Offered {
    pub id: String,
    pub name: String,
    pub by: String,
    pub words: Vec<String>,
    pub gives: Vec<(String, String)>,
}

fn list() -> &'static [Listed] {
    static LIST: OnceLock<Vec<Listed>> = OnceLock::new();
    LIST.get_or_init(|| {
        serde_json::from_str(include_str!("../../plugins/list.json")).unwrap_or_else(|e| {
            tracing::error!("the list of plugins cannot be read: {e}");
            Vec::new()
        })
    })
}

/// This computer, as the list names it.
fn here() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// The plugins this computer can have.
pub fn offered() -> Vec<Offered> {
    let here = here();
    let these = list().iter().filter(|one| one.get.contains_key(&here));
    these
        .map(|one| Offered {
            id: one.id.clone(),
            name: one.name.clone(),
            by: one.by.clone(),
            words: one.words.clone(),
            gives: one.gives.clone(),
        })
        .collect()
}

/// The fetches under way, by plugin, each with what stops it.
#[derive(Default)]
pub struct Fetches(Mutex<BTreeMap<String, Arc<Stop>>>);

impl Fetches {
    fn now(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Arc<Stop>>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Stop fetching a plugin; what came of it is removed. Once it is being
    /// put in place, or was, nothing happens.
    pub fn stop(&self, id: &str) {
        if let Some(stop) = self.now().get(id) {
            stop.stop();
        }
    }
}

/// The dialog's words.
fn dialog(one: &Listed, archive: &Archive) -> Dialog {
    // `https://github.com/<who>/<what>/releases/...`: the list has no other.
    let place = archive.url.trim_start_matches("https://");
    let place: Vec<&str> = place.split('/').take(3).collect();
    let size = (archive.size as f64 / 1e6).ceil();
    Dialog {
        title: format!("Install {}?", one.name),
        lines: vec![
            format!("By {}, from {} ({size} MB).", one.by, place.join("/")),
            format!("A plugin {TRUST}"),
        ],
    }
}

/// Go to the files in a Debian package: the name of the tar they are in, and
/// its size. The package is an `ar`: a mark, then each member after a line of
/// 60 bytes that begins with its name and ends with its size.
fn files_of_a_package(package: &mut (impl Read + Seek)) -> std::io::Result<(String, u64)> {
    let torn = || std::io::Error::other("it is no Debian package");
    let mut mark = [0; 8];
    package.read_exact(&mut mark)?;
    if &mark != b"!<arch>\n" {
        return Err(torn());
    }
    loop {
        let mut line = [0; 60];
        package.read_exact(&mut line)?;
        let line = std::str::from_utf8(&line).map_err(|_| torn())?;
        let name = line.get(..16).ok_or_else(torn)?.trim_end();
        let size = line.get(48..58).ok_or_else(torn)?.trim_end();
        let size: u32 = size.parse().map_err(|_| torn())?;
        if name.starts_with("data.tar") {
            return Ok((name.trim_end_matches('/').to_string(), size.into()));
        }
        // Each begins at an even place.
        package.seek_relative((size + size % 2).into())?;
    }
}

/// Unpack an archive by its name's ending.
fn unpack(archive: &Path, name: &str, into: &Path) -> Result<(), String> {
    let cannot = |e: &dyn std::fmt::Display| format!("it could not be unpacked: {e}");
    let file = std::fs::File::open(archive).map_err(|e| cannot(&e))?;
    let name = name.to_lowercase();
    if name.ends_with(".zip") {
        let mut zip = zip::ZipArchive::new(file).map_err(|e| cannot(&e))?;
        if zip
            .decompressed_size()
            .is_some_and(|size| size > u128::from(MOST_UNPACKED))
        {
            return Err(cannot(&"it is too large"));
        }
        return zip.extract(into).map_err(|e| cannot(&e));
    }
    let mut packed = std::io::BufReader::new(file);
    let package = name.ends_with(".deb");
    let (name, size) = match package {
        true => files_of_a_package(&mut packed).map_err(|e| cannot(&e))?,
        false => (name, u64::MAX),
    };
    let packed = packed.take(size);
    let bytes: Box<dyn Read> = if name.ends_with(".xz") {
        Box::new(lzma_rust2::XzReader::new(packed, true))
    } else if name.ends_with(".zst") {
        Box::new(ruzstd::decoding::StreamingDecoder::new(packed).map_err(|e| cannot(&e))?)
    } else {
        Box::new(flate2::read::MultiGzDecoder::new(packed))
    };
    // Cut there, a larger one ends as a torn one does.
    let mut tar = tar::Archive::new(bytes.take(MOST_UNPACKED));
    if !package {
        return tar.unpack(into).map_err(|e| cannot(&e));
    }
    // A package has a program and more formats beside the plugin, each as
    // large as it: only what is of use is written.
    let mut some = || -> std::io::Result<()> {
        std::fs::create_dir_all(into)?;
        for entry in tar.entries()? {
            let mut entry = entry?;
            let path = entry.path()?.into_owned();
            let in_plugin = path.iter().any(|part| rank(Path::new(part)).is_some());
            if in_plugin
                || path
                    .strip_prefix(".")
                    .unwrap_or(&path)
                    .starts_with("usr/share")
            {
                entry.unpack_in(into)?;
            }
        }
        Ok(())
    };
    some().map_err(|e| cannot(&e))
}

/// Unpack an archive, and where no plugin lies in it, the archives that do:
/// some makers pack a packed plugin once more.
fn unpack_through(archive: &Path, name: &str, into: &Path) -> Result<(), String> {
    fn look(folder: &Path, depth: usize, found: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let (path, name) = (entry.path(), entry.file_name());
            let name = name.to_string_lossy().to_lowercase();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && depth < DEEPEST => look(&path, depth + 1, found),
                Ok(kind) if kind.is_file() && !name.starts_with('.') => {
                    found.extend(PACKED.iter().any(|e| name.ends_with(e)).then_some(path));
                }
                _ => {}
            }
        }
    }
    unpack(archive, name, into)?;
    if !plugins_in(into).is_empty() {
        return Ok(());
    }
    let mut inner = Vec::new();
    look(into, 0, &mut inner);
    for (n, archive) in inner.iter().enumerate() {
        unpack(
            archive,
            &archive.to_string_lossy(),
            &into.join(format!("in {n}")),
        )?;
    }
    Ok(())
}

/// Which of [`ENDINGS`] a plugin's file or folder has.
fn rank(path: &Path) -> Option<usize> {
    let ending = path.extension()?;
    ENDINGS.iter().position(|e| ending.eq_ignore_ascii_case(e))
}

/// The plugins in an unpacked folder, each in every format it came in, the one
/// to take first before the others.
fn plugins_in(folder: &Path) -> Vec<Vec<PathBuf>> {
    fn look(folder: &Path, depth: usize, found: &mut BTreeMap<String, Vec<(usize, PathBuf)>>) {
        let mut entries: Vec<_> = std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            // What macOS puts beside files in a zip (`__MACOSX/._A.clap`) is none, and no link is.
            if name.starts_with('.') || name == "__MACOSX" || kind.is_symlink() {
                continue;
            }
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            match rank(&path) {
                Some(rank) => found
                    .entry(stem.to_lowercase())
                    .or_default()
                    .push((rank, path)),
                None if kind.is_dir() && depth < DEEPEST => look(&path, depth + 1, found),
                None => {}
            }
        }
    }
    let mut found = BTreeMap::new();
    look(folder, 0, &mut found);
    found
        .into_values()
        .map(|mut ways| {
            ways.sort();
            ways.into_iter().map(|(_, path)| path).collect()
        })
        .collect()
}

/// Install the plugins of an unpacked folder: of each the first format that
/// can run here. One that another version of is there stays as it is.
fn install(oj: &Oj<'_>, folder: &Path, came: Came<'_>) -> Result<Installed, String> {
    let mut done = Installed::default();
    for ways in plugins_in(folder) {
        let mut why = None;
        for path in ways {
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            let put = plugin::mark(&path)
                .map_err(|e| e.to_string())
                .and_then(|()| plugin::tell(oj, &path, Some("--show"), None))
                .and_then(|told| match told.there.as_str() {
                    "other" => Err("another version of it is there already".to_string()),
                    _ => plugin::tell(oj, &path, None, Some(came)),
                });
            match put {
                Ok(told) => {
                    done.put(told);
                    why = None;
                    break;
                }
                Err(e) => {
                    why.get_or_insert((name, e));
                }
            }
        }
        done.refused.extend(why);
    }
    match done.kinds.is_empty() && done.refused.is_empty() {
        true => Err("there is no plugin in it that this app plays".to_string()),
        false => Ok(done),
    }
}

/// Put what a plugin brings beside itself where it looks for it: the files of
/// `from` in `to`, but none in the place of one that is there.
fn bring(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (kind, to) = (entry.file_type()?, to.join(entry.file_name()));
        if kind.is_dir() {
            bring(&entry.path(), &to)?;
        } else if kind.is_file() && !to.exists() {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// Fetch a listed plugin and install it, after a yes, with its sounds in
/// `shares`, the person's own `share` folder. A no is no error: then nothing
/// is installed and nothing refused.
pub fn get(
    oj: &Oj<'_>,
    shares: &Path,
    id: &str,
    fetches: &Fetches,
    ask: &dyn Ask,
    quickest: Duration,
    progress: &dyn Fn(f64),
) -> Result<Installed, String> {
    let listed = list().iter().find(|one| one.id == id);
    let listed = listed.ok_or_else(|| format!("{id} is not in the list"))?;
    // Where GitHub keeps the files of its releases.
    let hosts = Hosts::https(&[
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
    ]);
    get_from(oj, shares, listed, &hosts, fetches, ask, quickest, progress)
}

#[allow(clippy::too_many_arguments)]
fn get_from(
    oj: &Oj<'_>,
    shares: &Path,
    listed: &Listed,
    hosts: &Hosts,
    fetches: &Fetches,
    ask: &dyn Ask,
    quickest: Duration,
    progress: &dyn Fn(f64),
) -> Result<Installed, String> {
    let archive = listed.get.get(&here());
    let archive =
        archive.ok_or_else(|| format!("{} is not made for this computer", listed.name))?;
    let stop = Arc::new(Stop::default());
    if fetches.now().contains_key(&listed.id) {
        return Err(format!("{} is on its way already", listed.name));
    }
    match show(
        &dialog(listed, archive),
        ask,
        quickest,
        "another question is open",
    )? {
        Heard::Yes => {}
        Heard::Quick | Heard::No => return Ok(Installed::default()),
    }
    fetches.now().insert(listed.id.clone(), stop.clone());
    let done = fetched(archive, hosts, &stop, progress).and_then(|folder| {
        stopped(&stop)?;
        let share = archive.share.as_ref().map(|share| shares.join(share));
        // One that was there before is the person's, and stays when the plugin goes.
        let with = share.clone().filter(|folder| !folder.exists());
        if let (Some(share), Some(to)) = (&archive.share, &share) {
            // Before the plugin: it looks for them once, when it is opened.
            bring(&folder.0.join("usr/share").join(share), to)
                .map_err(|e| format!("its sounds could not be put in place: {e}"))?;
        }
        let came = Came {
            named: &listed.name,
            with: with.as_deref(),
        };
        install(oj, &folder.0, came)
    });
    fetches.now().remove(&listed.id);
    done
}

/// Download an archive, check that it is the listed one, and unpack it.
fn fetched(
    archive: &Archive,
    hosts: &Hosts,
    stop: &Stop,
    progress: &dyn Fn(f64),
) -> Result<Folder, String> {
    let cannot = |e: std::io::Error| format!("it could not be written: {e}");
    let packed = Folder::new().map_err(cannot)?;
    let path = packed.0.join("archive");
    let mut file = std::fs::File::create(&path).map_err(cannot)?;
    let client = client(hosts)?;
    let sum = tauri::async_runtime::block_on(fetch(
        &client,
        hosts,
        &archive.url,
        &mut file,
        archive.size,
        stop,
        progress,
    ))?;
    let sum: String = sum.iter().map(|byte| format!("{byte:02x}")).collect();
    if sum != archive.sha256 {
        return Err("what came is not the file that is listed, so it was not opened".to_string());
    }
    let folder = Folder::new().map_err(cannot)?;
    unpack_through(&path, &archive.url, &folder.0)?;
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::Write;

    #[test]
    fn every_plugin_of_the_list_can_be_fetched_as_it_says() {
        assert!(list().len() > 100, "{}", list().len());
        assert!(
            list().iter().any(|one| one.gives.len() > 3),
            "a pack says what is in it"
        );
        let mut ids = std::collections::BTreeSet::new();
        for one in list() {
            assert!(ids.insert(&one.id), "{} is there twice", one.id);
            assert!(!one.name.is_empty() && !one.name.chars().any(char::is_control));
            for (system, archive) in &one.get {
                let (os, processor) = system.split_once('-').unwrap();
                assert!(["linux", "macos", "windows"].contains(&os), "{system}");
                assert!(["x86_64", "aarch64"].contains(&processor), "{system}");
                assert!(archive.url.starts_with("https://github.com/"), "{}", one.id);
                let url = archive.url.to_lowercase();
                assert!(PACKED.iter().any(|e| url.ends_with(e)), "{url}");
                assert!(archive.sha256.len() == 64 && archive.size > 0, "{}", one.id);
                if let Some(share) = &archive.share {
                    let mut parts = Path::new(share).components();
                    let within = parts.all(|p| matches!(p, std::path::Component::Normal(_)));
                    assert!(within && os == "linux" && url.ends_with(".deb"), "{share}");
                }
            }
        }
    }

    const FILES: [(&str, &str); 5] = [
        ("Pack/Synth.vst3/Contents/x86_64-linux/Synth.so", "none"),
        ("Pack/Synth.clap", "none"),
        ("Pack/Echo.CLAP", "none"),
        ("__MACOSX/Pack/._Synth.clap", "none"),
        ("Pack/README.txt", "none"),
    ];

    fn tarred() -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        for (path, is) in FILES {
            let mut header = tar::Header::new_gnu();
            header.set_size(is.len() as u64);
            header.set_mode(0o644);
            tar.append_data(&mut header, path, is.as_bytes()).unwrap();
        }
        tar.into_inner().unwrap()
    }

    fn packed(ending: &str) -> Vec<u8> {
        match ending {
            "zip" => {
                let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
                for (path, is) in FILES {
                    zip.start_file(path, zip::write::SimpleFileOptions::default())
                        .unwrap();
                    zip.write_all(is.as_bytes()).unwrap();
                }
                zip.finish().unwrap().into_inner()
            }
            "tar.gz" => {
                let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
                gz.write_all(&tarred()).unwrap();
                gz.finish().unwrap()
            }
            "deb" => {
                let mut deb = b"!<arch>\n".to_vec();
                // The first is of an odd length, so a byte is put after it.
                for (name, is) in [
                    ("debian-binary", b"2.0".to_vec()),
                    ("data.tar.xz/", packed("tar.xz")),
                ] {
                    writeln!(deb, "{name:<48}{:<10}`", is.len()).unwrap();
                    deb.extend(&is);
                    deb.resize(deb.len().next_multiple_of(2), b'\n');
                }
                deb
            }
            _ => {
                let mut xz =
                    lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(0))
                        .unwrap();
                xz.write_all(&tarred()).unwrap();
                xz.finish().unwrap()
            }
        }
    }

    #[test]
    fn of_each_plugin_in_an_archive_the_best_format_comes_first() {
        for ending in ["zip", "tar.gz", "tar.xz", "deb"] {
            let folder = Folder::new().unwrap();
            let archive = folder.0.join("archive");
            std::fs::write(&archive, packed(ending)).unwrap();
            let into = folder.0.join("in");
            unpack(&archive, &format!("https://x/A.{ending}"), &into).unwrap();
            let names: Vec<Vec<String>> = plugins_in(&into)
                .iter()
                .map(|ways| {
                    ways.iter()
                        .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
                        .collect()
                })
                .collect();
            assert_eq!(
                names,
                [vec!["Echo.CLAP"], vec!["Synth.clap", "Synth.vst3"]],
                "{ending}"
            );
        }
    }

    #[test]
    fn a_plugin_s_sounds_come_with_it_and_never_replace_the_person_s_own() {
        let folder = Folder::new().unwrap();
        let (from, to) = (folder.0.join("from"), folder.0.join("to"));
        for (file, is) in [
            (from.join("Pads/Warm.fxp"), "warm"),
            (from.join("Pads/Mine.fxp"), "theirs"),
            (to.join("Pads/Mine.fxp"), "mine"),
        ] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, is).unwrap();
        }
        bring(&from, &to).unwrap();
        let read = |name| std::fs::read_to_string(to.join("Pads").join(name)).unwrap();
        assert_eq!(
            (read("Warm.fxp"), read("Mine.fxp")),
            ("warm".into(), "mine".into())
        );
    }

    #[test]
    fn a_plugin_that_was_packed_twice_is_found() {
        let folder = Folder::new().unwrap();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (path, is) in [
            ("Echo/Echo-linux.tar.gz", packed("tar.gz")),
            ("Echo/README.txt", b"none".to_vec()),
        ] {
            zip.start_file(path, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(&is).unwrap();
        }
        let archive = folder.0.join("archive");
        std::fs::write(&archive, zip.finish().unwrap().into_inner()).unwrap();
        let into = folder.0.join("in");
        unpack_through(&archive, "https://x/Echo.zip", &into).unwrap();
        assert_eq!(plugins_in(&into).len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_listed_file_is_opened_and_only_after_a_yes() {
        use crate::core_engine::allow::tests::{Answer, TURN};
        use crate::core_engine::plugin::tests::stand_in;
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let zip = packed("zip");
        let sum: String = Sha256::digest(&zip)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let size = zip.len() as u64;
        let port = crate::core_engine::rust::tests::serve(vec![(
            "/a.zip".into(),
            "200 OK".into(),
            String::new(),
            zip,
        )]);
        for (name, yes, sha256, came) in [
            (
                "yes",
                true,
                sum.clone(),
                Ok(vec!["clap.Echo.CLAP", "clap.Synth.clap"]),
            ),
            ("no", false, sum, Ok(vec![])),
            (
                "another",
                true,
                "0".repeat(64),
                Err("not the file that is listed"),
            ),
        ] {
            let url = format!("http://127.0.0.1:{port}/a.zip");
            let listed = Listed {
                id: "a/synth".into(),
                name: "Synth".into(),
                by: "A".into(),
                words: vec![],
                gives: vec![],
                get: BTreeMap::from([(
                    here(),
                    Archive {
                        url,
                        sha256,
                        size,
                        share: None,
                    },
                )]),
            };
            let (program, log) = stand_in(&format!("fetch-{name}"));
            let oj = Oj {
                program: &program,
                env: &[],
            };
            let answer = Answer::new(yes);
            let fetches = Fetches::default();
            let far = std::cell::Cell::new(0.0);
            let done = get_from(
                &oj,
                Path::new("no-shares"),
                &listed,
                &Hosts::local(),
                &fetches,
                &answer,
                Duration::ZERO,
                &|done| far.set(done),
            );
            match came {
                Ok(kinds) => assert_eq!(done.unwrap().kinds, kinds, "{name}"),
                Err(why) => assert!(done.unwrap_err().contains(why), "{name}"),
            }
            assert_eq!(
                log.exists(),
                name == "yes",
                "{name}: the plugin was looked at"
            );
            assert_eq!(far.get(), if yes { 1.0 } else { 0.0 }, "{name}");
            assert!(fetches.now().is_empty());
            let shown = answer.seen.lock().unwrap();
            assert_eq!(shown[0].title, "Install Synth?");
            std::fs::remove_dir_all(program.parent().unwrap()).unwrap();
        }
    }
}
