//! Install the plugins the person dropped on the canvas: each a `.clap`,
//! `.vst3` or `.component`, once they said yes in the system's own dialog.
//!
//! A page is given the bytes of what was dropped, never where it lies, so it
//! hands over the files and their names ([`read`]); it names no place to put
//! them. They are written into a folder only this person can open
//! ([`Folder`]), and `oj plugins install` does the rest: where a plugin
//! goes, whether one is there already, and that it loads before it is put
//! there. A plugin is a program, so no "always" of the page's answers for the
//! person here: every new one is asked about, by the name it will have, and
//! those dropped together in one question. What was installed so is taken out
//! the same way: after a yes, and by `oj plugins remove` ([`remove`]).

use super::allow::{show, Ask, Dialog, Heard, Oj};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The most that is taken at once, all files together.
const MOST: usize = 1 << 30;

/// The most files that may have.
const MOST_FILES: usize = 20_000;

/// One file of a plugin: its path, the plugin's own name first
/// (`Surge XT.vst3/Contents/...`), and its bytes.
type Part<'a> = (&'a str, &'a [u8]);

/// One way a plugin came: its own name, and its files.
#[derive(Debug, PartialEq, Eq)]
struct Way<'a> {
    name: &'a str,
    parts: Vec<Part<'a>>,
}

/// What came of it.
#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Installed {
    /// The kinds the plugins make; none when the person said no.
    pub kinds: Vec<String>,
    /// The files they are in now, for the engine to read before others.
    pub files: Vec<String>,
    /// The plugins that are not installed though nobody said no: the name, and why.
    pub refused: Vec<(String, String)>,
}

impl Installed {
    /// Take in one that was installed.
    pub(super) fn put(&mut self, told: Told) {
        self.kinds.extend(told.kinds);
        self.files.push(told.to);
    }
}

/// What `oj plugins install --json` says.
#[derive(Debug, serde::Deserialize)]
pub(super) struct Told {
    pub(super) there: String,
    pub(super) to: String,
    #[serde(default)]
    pub(super) kinds: Vec<String>,
}

/// A name that is one step down from its folder on every system, and reads
/// in a dialog as what it is.
fn name_ok(name: &str) -> bool {
    let turns = |c: char| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}');
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || turns(c) || r#"/\:<>"|?*"#.contains(c))
}

/// Read what the page sent: the length of a list (four bytes, the lowest
/// first), the list, then the files' bytes one after the other. The list has
/// each plugin, of it each way it came (another format, another system), the
/// one to take first before the others, and of that its files:
/// `[[[["<path>", <size>], ...], ...], ...]`.
fn read<'a>(sent: &'a [u8]) -> Result<Vec<Vec<Way<'a>>>, String> {
    let torn = || "the plugin did not arrive whole".to_string();
    if sent.len() > MOST {
        return Err("larger than 1 GiB".to_string());
    }
    let (length, rest) = sent.split_first_chunk::<4>().ok_or_else(torn)?;
    let (list, mut bytes) = rest
        .split_at_checked(u32::from_le_bytes(*length) as usize)
        .ok_or_else(torn)?;
    let list: Vec<Vec<Vec<(&str, usize)>>> = serde_json::from_slice(list).map_err(|_| torn())?;
    if list.iter().flatten().map(Vec::len).sum::<usize>() > MOST_FILES {
        return Err(format!("more than {MOST_FILES} files"));
    }
    let mut way = |files: Vec<(&'a str, usize)>| {
        let name = files
            .first()
            .and_then(|(path, _)| path.split('/').next())
            .ok_or_else(torn)?;
        let mut parts = Vec::with_capacity(files.len());
        for (path, size) in &files {
            if path.split('/').next() != Some(name) || !path.split('/').all(name_ok) {
                return Err(format!("{path:?} is no name for a plugin's file"));
            }
            let (own, more) = bytes.split_at_checked(*size).ok_or_else(torn)?;
            parts.push((*path, own));
            bytes = more;
        }
        Ok(Way { name, parts })
    };
    let mut plugins = Vec::with_capacity(list.len());
    for ways in list {
        let ways = ways.into_iter().map(&mut way);
        plugins.push(ways.collect::<Result<Vec<_>, String>>()?);
    }
    match bytes.is_empty() && !plugins.is_empty() && plugins.iter().all(|ways| !ways.is_empty()) {
        true => Ok(plugins),
        false => Err(torn()),
    }
}

/// A folder only this person can open, gone with everything in it when this is.
pub(super) struct Folder(pub(super) PathBuf);

impl Folder {
    pub(super) fn new() -> std::io::Result<Self> {
        let home = std::env::temp_dir().join(format!("oj-plugin-{}", uuid::Uuid::new_v4()));
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut folder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&home)?;
        Ok(Folder(home))
    }

    /// Write a plugin's files into it: where the plugin is.
    fn write(&self, name: &str, parts: &[Part<'_>]) -> std::io::Result<PathBuf> {
        for (path, bytes) in parts {
            let file = self.0.join(path);
            if let Some(folder) = file.parent() {
                std::fs::create_dir_all(folder)?;
            }
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file)
                .and_then(|mut file| std::io::Write::write_all(&mut file, bytes))?;
        }
        let plugin = self.0.join(name);
        mark(&plugin)?;
        Ok(plugin)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// macOS marks what came from outside and looks at it before it runs; bytes
/// the app wrote have no such mark, so a plugin gets it here.
#[cfg(target_os = "macos")]
pub(super) fn mark(plugin: &Path) -> std::io::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let marked = std::process::Command::new("/usr/bin/xattr")
        .args(["-r", "-w", "com.apple.quarantine"])
        .arg(format!("0081;{now:x};OpenJammer;"))
        .arg(plugin)
        .status()?;
    match marked.success() {
        true => Ok(()),
        false => Err(std::io::Error::other("macOS did not mark it")),
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn mark(_plugin: &Path) -> std::io::Result<()> {
    Ok(())
}

/// How many names the dialog says before it counts the rest.
const NAMED: usize = 12;

/// What a person has to know of every plugin, after "A plugin".
pub(super) const TRUST: &str = "is a program and can do what you can on this computer. Install it only when you trust who made it.";

/// Their names, the first few of many.
fn all<S: std::borrow::Borrow<str>>(names: &[S]) -> String {
    match names.len().saturating_sub(NAMED) {
        0 => names.join(", "),
        more => format!("{} and {more} more", names[..NAMED].join(", ")),
    }
}

/// The dialog's words: one question for all of them, by name. `replaced` are
/// those another version of is there.
fn dialog(names: &[&str], replaced: &[&str]) -> Dialog {
    let (title, mut lines) = match names {
        [name] => (
            format!("Install {name}?"),
            vec![format!("A plugin {TRUST}")],
        ),
        _ => (
            format!("Install {} plugins?", names.len()),
            vec![all(names), format!("Each {TRUST}")],
        ),
    };
    match (names.len(), replaced) {
        (_, []) => {}
        (1, _) => lines.push("It takes the place of the version you have.".to_string()),
        _ => lines.push(format!(
            "These take the place of the versions you have: {}.",
            all(replaced)
        )),
    }
    Dialog { title, lines }
}

/// What a plugin came in: its name, and a folder that came with it.
#[derive(Clone, Copy)]
pub(super) struct Came<'a> {
    pub(super) named: &'a str,
    pub(super) with: Option<&'a Path>,
}

/// Ask `oj` about a plugin (`--show`), or have it put it in place, and note
/// what it came in.
pub(super) fn tell(
    oj: &Oj<'_>,
    plugin: &Path,
    option: Option<&str>,
    came: Option<Came<'_>>,
) -> Result<Told, String> {
    let words = ["plugins", "install"].map(OsStr::new);
    let options = option.into_iter().chain(["--json"]).map(OsStr::new);
    let named = came.map(|came| [OsStr::new("--in"), OsStr::new(came.named)]);
    let with = came.and_then(|came| came.with);
    let with = with.map(|folder| [OsStr::new("--with"), folder.as_os_str()]);
    let words = words.into_iter().chain([plugin.as_os_str()]).chain(options);
    oj.tell(words.chain(named.into_iter().chain(with).flatten()), None)
}

/// A plugin that this app installed: its file, the kinds it makes, and the
/// name of what it came in, empty for one by itself.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct Ours {
    pub file: String,
    pub kinds: Vec<String>,
    #[serde(rename = "in")]
    pub came_in: String,
}

/// The plugins this app installed.
pub fn ours(oj: &Oj<'_>) -> Result<Vec<Ours>, String> {
    let words = ["plugins", "installed", "--json"];
    oj.tell(words.map(OsStr::new), None)
}

/// The songs among `patches` with a node of one of these kinds, by name: in
/// the patch, or in a group, whose patch lies in `kinds/` beside it.
fn songs_with(patches: &[PathBuf], kinds: &[&str]) -> Vec<String> {
    let has = |patch: &Path| {
        let text = std::fs::read_to_string(patch).unwrap_or_default();
        text.lines().any(|line| {
            let mut words = line.split_whitespace();
            words.next() == Some("node") && words.nth(1).is_some_and(|kind| kinds.contains(&kind))
        })
    };
    let in_a_group = |patch: &Path| {
        let groups = patch
            .parent()
            .map(|dir| std::fs::read_dir(dir.join("kinds")));
        let groups = groups.into_iter().flatten().flatten().flatten();
        groups
            .into_iter()
            .any(|group| has(&group.path().join("patch.oj")))
    };
    let songs = patches
        .iter()
        .filter(|patch| has(patch) || in_a_group(patch));
    let name = |song: &PathBuf| {
        let name = song.file_stem().unwrap_or_default().to_string_lossy();
        name.replace(char::is_control, " ")
    };
    songs.map(name).collect()
}

/// Take out a plugin this app installed, and those it came with, after a yes
/// in the system's dialog: their files are deleted, and the sounds that came
/// with them. The dialog names those of `patches`, the person's songs, that
/// play one. Whether they are out.
pub fn remove(
    oj: &Oj<'_>,
    file: &str,
    patches: &[PathBuf],
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<bool, String> {
    let ours = ours(oj)?;
    let one = ours.iter().find(|one| one.file == file);
    let one = one.ok_or("it was not installed from here, so it stays")?;
    let together = |other: &&Ours| {
        other.file == file || (!one.came_in.is_empty() && other.came_in == one.came_in)
    };
    let these: Vec<&Ours> = ours.iter().filter(together).collect();
    let stem = |one: &Ours| {
        let stem = Path::new(&one.file).file_stem().unwrap_or_default();
        stem.to_string_lossy().to_string()
    };
    let mut lines =
        vec!["This deletes it from this computer, with the sounds that came with it.".to_string()];
    let kinds = these.iter().flat_map(|one| &one.kinds);
    let songs = songs_with(patches, &kinds.map(String::as_str).collect::<Vec<_>>());
    if !songs.is_empty() {
        lines.push(format!("It plays in {}.", all(&songs)));
        lines.push("Its settings stay there, for when you get it again.".to_string());
    }
    let names: Vec<String> = these.iter().map(|one| stem(one)).collect();
    if !one.came_in.is_empty() && names != [one.came_in.clone()] {
        lines.insert(0, format!("{}.", all(&names)));
    }
    let name = match one.came_in.is_empty() {
        true => stem(one),
        false => one.came_in.clone(),
    };
    let words = Dialog {
        title: format!("Take out {name}?"),
        lines,
    };
    match show(&words, ask, quickest, "another question is open")? {
        Heard::Yes => {}
        Heard::Quick | Heard::No => return Ok(false),
    }
    // One that has to stay keeps none of the others here.
    let out = these.into_iter().map(|one| {
        let words = ["plugins", "remove", &one.file, "--json"];
        oj.tell::<String>(words.map(OsStr::new), None)
    });
    let refused = out.collect::<Vec<_>>().into_iter().find_map(Result::err);
    refused.map_or(Ok(true), Err)
}

/// Install what the page sent, after one yes for all of it. The same plugin
/// again is no change, so nothing is asked for it. Of the ways a plugin came,
/// the first that can run here is taken, before the person is asked.
pub fn install(
    oj: &Oj<'_>,
    sent: &[u8],
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<Installed, String> {
    let mut done = Installed::default();
    let mut ready = Vec::new();
    for ways in read(sent)? {
        let mut why = None;
        let found = ways.iter().find_map(|way| {
            let made = Folder::new()
                .and_then(|folder| Ok((folder.write(way.name, &way.parts)?, folder)))
                .map_err(|e| format!("it could not be written: {e}"));
            match made.and_then(|made| {
                tell(oj, &made.0, Some("--show"), None).map(|told| (made, told.there))
            }) {
                Ok((made, there)) => Some((way.name, made, there)),
                Err(e) => {
                    why.get_or_insert((way.name.to_string(), e));
                    None
                }
            }
        });
        match found {
            Some(one) => ready.push(one),
            None => done.refused.extend(why),
        }
    }
    let named = |wanted: &dyn Fn(&str) -> bool| -> Vec<&str> {
        let these = ready.iter().filter(|(_, _, there)| wanted(there));
        these.map(|(name, _, _)| *name).collect()
    };
    let new = named(&|there| there != "same");
    if !new.is_empty() {
        let words = dialog(&new, &named(&|there| there == "other"));
        match show(&words, ask, quickest, "another question is open")? {
            Heard::Yes => {}
            Heard::Quick | Heard::No => return Ok(done),
        }
    }
    for (name, (plugin, _folder), _) in &ready {
        match tell(oj, plugin, Some("--replace"), None) {
            Ok(told) => done.put(told),
            Err(why) => done.refused.push((name.to_string(), why)),
        }
    }
    Ok(done)
}

/// How a page sends plugins ([`read`]), each as the ways it came.
#[cfg(test)]
fn packed(plugins: &[&[&[Part<'_>]]]) -> Vec<u8> {
    let sizes: Vec<Vec<Vec<(&str, usize)>>> = plugins
        .iter()
        .map(|ways| {
            let ways = ways.iter();
            ways.map(|parts| parts.iter().map(|(p, b)| (*p, b.len())).collect())
                .collect()
        })
        .collect();
    let list = serde_json::to_vec(&sizes).unwrap();
    let mut sent = (list.len() as u32).to_le_bytes().to_vec();
    sent.extend(list);
    for (_, bytes) in plugins.iter().copied().flatten().copied().flatten() {
        sent.extend(*bytes);
    }
    sent
}

#[cfg(test)]
pub(crate) mod tests {
    #[cfg(unix)]
    use super::super::allow::tests::{Answer, TURN};
    use super::*;

    #[test]
    fn what_a_page_sent_is_read_whole_or_not_at_all() {
        let vst3: [Part<'_>; 2] = [("A.vst3/Contents/a.so", b"one"), ("A.vst3/b", b"")];
        let clap: [Part<'_>; 1] = [("A.clap", b"two")];
        let other: [Part<'_>; 1] = [("B.clap", b"three")];
        let sent = packed(&[&[&clap, &vst3], &[&other]]);
        let way = |name, parts: &[Part<'static>]| Way {
            name,
            parts: parts.to_vec(),
        };
        assert_eq!(
            read(&sent).unwrap(),
            [
                vec![way("A.clap", &clap), way("A.vst3", &vst3)],
                vec![way("B.clap", &other)]
            ]
        );
        for cut in 0..sent.len() {
            assert!(read(&sent[..cut]).is_err(), "cut at {cut}");
        }
        assert!(read(&[sent, vec![0]].concat()).is_err());
        let none: [&[&[&[Part<'_>]]]; 3] = [&[], &[&[]], &[&[&[]]]];
        for nothing in none {
            assert!(read(&packed(nothing)).is_err());
        }
    }

    #[test]
    fn a_path_that_leaves_its_folder_or_reads_as_another_is_refused() {
        for path in [
            "",
            "..",
            "../A.clap",
            "A.clap/../../b",
            "/A.clap",
            "A.clap/",
            "A\\..\\b.clap",
            "C:A.clap",
            "A.clap\n",
            "A\u{202e}palc.clap",
            "A.clap/.",
            "A.clap. ",
        ] {
            let own: [Part<'_>; 1] = [("Good.clap", b"x")];
            let sent = packed(&[&[&own], &[&[(path, b"x")]]]);
            assert!(read(&sent).is_err(), "{path:?}");
        }
        // Files of two names are no one plugin.
        let two: [Part<'_>; 2] = [("A.clap", b"x"), ("B.clap", b"x")];
        assert!(read(&packed(&[&[&two]])).is_err());
    }

    /// A stand-in for `oj`: what is there is what the plugin's file says, one
    /// for `windows` is refused and a `broken` one does not load. It notes
    /// what it was asked.
    #[cfg(unix)]
    pub(crate) fn stand_in(name: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("oj-plugin-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (oj, log) = (dir.join("oj"), dir.join("log"));
        let script = format!(
            r#"#!/bin/sh
name=$(basename "$3") is=$(cat "$3")
echo "$4 $name" >> '{}'
[ $is = windows ] && {{ echo "it is made for Windows" >&2; exit 1; }}
[ $4 = --show ] && {{ [ $is = broken ] && is=none; echo "{{\"to\":\"/own/$name\",\"there\":\"$is\"}}"; exit; }}
[ $is = broken ] && {{ echo "it does not load" >&2; exit 1; }}
echo "{{\"to\":\"/own/$name\",\"there\":\"$is\",\"kinds\":[\"clap.$name\"]}}"
"#,
            log.display()
        );
        std::fs::write(&oj, script).unwrap();
        std::fs::set_permissions(&oj, std::fs::Permissions::from_mode(0o755)).unwrap();
        (oj, log)
    }

    /// Install these with that answer: what came of it, what the person was
    /// shown, and what `oj` was asked to put in place.
    #[cfg(unix)]
    fn run(name: &str, plugins: &[&[&[Part<'_>]]], yes: bool) -> (Installed, Vec<String>, String) {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let (program, log) = stand_in(name);
        let oj = Oj {
            program: &program,
            env: &[],
        };
        let answer = Answer::new(yes);
        let done = install(&oj, &packed(plugins), &answer, Duration::ZERO).unwrap();
        let shown = answer.seen.lock().unwrap();
        let shown = shown
            .iter()
            .map(|words| {
                [std::slice::from_ref(&words.title), &words.lines[..]]
                    .concat()
                    .join("|")
            })
            .collect();
        let told = std::fs::read_to_string(&log).unwrap();
        let put = told
            .lines()
            .filter_map(|line| line.strip_prefix("--replace "));
        let put = put.collect::<Vec<_>>().join(" ");
        std::fs::remove_dir_all(program.parent().unwrap()).unwrap();
        (done, shown, put)
    }

    #[cfg(unix)]
    #[test]
    fn it_is_installed_after_a_yes_and_only_then() {
        for (name, there, yes, asked) in [
            ("yes", "none", true, 1),
            ("no", "none", false, 1),
            ("newer", "other", true, 1),
            ("same", "same", false, 0),
        ] {
            let (done, shown, put) = run(name, &[&[&[("Synth.clap", there.as_bytes())]]], yes);
            let kept = yes || there == "same";
            assert_eq!(done.kinds.len(), usize::from(kept), "{name}");
            assert_eq!(put, if kept { "Synth.clap" } else { "" }, "{name}");
            assert_eq!(done.refused, []);
            assert_eq!(shown.len(), asked, "{name}");
            for words in shown {
                assert!(words.starts_with("Install Synth.clap?|"), "{words}");
                assert_eq!(words.contains("the version you have"), there == "other");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_songs_that_play_a_plugin_are_named_also_where_it_is_in_a_group() {
        let folder = Folder::new().unwrap();
        let song = |name: &str, patch: &str, group: &str| {
            let dir = folder.0.join(name);
            std::fs::create_dir_all(dir.join("kinds/group.1")).unwrap();
            std::fs::write(dir.join("kinds/group.1/patch.oj"), group).unwrap();
            let file = dir.join(format!("{name}.oj"));
            std::fs::write(&file, patch).unwrap();
            file
        };
        let songs = [
            song("Night", "node p clap.a\n", ""),
            song("Dawn", "node g group.1\n", "node p  clap.a\n"),
            song("Other", "# node p clap.a\nnode p clap.ab\n", ""),
            folder.0.join("Gone/Gone.oj"),
        ];
        assert_eq!(songs_with(&songs, &["clap.a", "clap.b"]), ["Night", "Dawn"]);
    }

    #[cfg(unix)]
    #[test]
    fn what_the_app_installed_is_taken_out_with_what_it_came_with_after_a_yes() {
        use std::os::unix::fs::PermissionsExt;
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let folder = Folder::new().unwrap();
        let (program, log) = (folder.0.join("oj"), folder.0.join("log"));
        let script = format!(
            r#"#!/bin/sh
[ $2 = installed ] && {{ cat '{}'; exit; }}
echo "$2 $3" >> '{}'
echo '"out"'
"#,
            folder.0.join("list").display(),
            log.display()
        );
        let one = |name: &str, came_in: &str| {
            format!(r#"{{"file":"/own/{name}.clap","kinds":["clap.a"],"in":"{came_in}"}}"#)
        };
        let list = [one("One", ""), one("Two", "Pack"), one("Three", "Pack")].join(",");
        std::fs::write(folder.0.join("list"), format!("[{list}]")).unwrap();
        std::fs::write(&program, script).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let oj = Oj {
            program: &program,
            env: &[],
        };
        let took = |file: &str, yes: bool| -> (Result<bool, String>, Vec<String>) {
            let answer = Answer::new(yes);
            let out = remove(&oj, file, &[], &answer, Duration::ZERO);
            let shown = answer.seen.lock().unwrap();
            (out, shown.iter().map(|words| words.title.clone()).collect())
        };
        let ask = |name: &str| vec![format!("Take out {name}?")];
        assert!(matches!(took("/own/Other.clap", true), (Err(_), shown) if shown.is_empty()));
        assert_eq!(took("/own/One.clap", false), (Ok(false), ask("One")));
        assert!(!log.exists());
        assert_eq!(took("/own/One.clap", true), (Ok(true), ask("One")));
        assert_eq!(took("/own/Three.clap", true), (Ok(true), ask("Pack")));
        let told = std::fs::read_to_string(&log).unwrap();
        let out = ["One", "Two", "Three"].map(|name| format!("remove /own/{name}.clap\n"));
        assert_eq!(told, out.concat());
    }

    #[cfg(unix)]
    #[test]
    fn those_dropped_together_are_one_question_and_one_that_fails_holds_up_no_other() {
        let plugins: [&[&[Part<'_>]]; 5] = [
            &[&[("Hall.clap", b"windows")], &[("Hall.vst3", b"none")]],
            &[&[("Room.clap", b"other")]],
            &[&[("Plate.clap", b"same")]],
            &[&[("Win.clap", b"windows")]],
            &[&[("Torn.clap", b"broken")]],
        ];
        let (done, shown, put) = run("many", &plugins, true);
        assert_eq!(
            done.kinds,
            ["clap.Hall.vst3", "clap.Room.clap", "clap.Plate.clap"]
        );
        assert_eq!(
            done.files,
            ["/own/Hall.vst3", "/own/Room.clap", "/own/Plate.clap"]
        );
        let refused: Vec<&str> = done.refused.iter().map(|(name, _)| &**name).collect();
        assert_eq!(refused, ["Win.clap", "Torn.clap"]);
        assert!(done.refused[0].1.contains("made for Windows"));
        assert_eq!(put, "Hall.vst3 Room.clap Plate.clap Torn.clap");
        // One question, that names each new one and nothing it cannot install.
        let [words] = &shown[..] else {
            panic!("{shown:?}")
        };
        assert!(words.starts_with("Install 3 plugins?|Hall.vst3, Room.clap, Torn.clap|"));
        assert!(
            words.ends_with("the versions you have: Room.clap."),
            "{words}"
        );
        // A no is a no to all of them.
        let (done, _, put) = run("none", &plugins, false);
        assert_eq!((done.kinds.len(), &*put), (0, ""));
    }
}
