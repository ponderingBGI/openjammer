//! Install a plugin the person dropped on the canvas: a `.clap`, `.vst3` or
//! `.component`, once they said yes in the system's own dialog.
//!
//! A page is given the bytes of what was dropped, never where it lies, so it
//! hands over the files and their names ([`read`]); it names no place to put
//! them. They are written into a folder only this person can open
//! ([`Unpacked`]), and `oj plugins install` does the rest: where a plugin
//! goes, whether one is there already, and that it loads before it is put
//! there. A plugin is a program, so no "always" of the page's answers for the
//! person here: every new one is asked about, by the name it will have.

use super::allow::{show, Ask, Dialog, Heard, Oj, Said};
use std::ffi::OsStr;
use std::path::PathBuf;
use std::time::Duration;

/// The most a plugin may be, with all its files.
const MOST: usize = 1 << 30;

/// The most files one may have.
const MOST_FILES: usize = 20_000;

/// One file of a plugin: its path, the plugin's own name first
/// (`Surge XT.vst3/Contents/...`), and its bytes.
type Part<'a> = (&'a str, &'a [u8]);

/// What came of it.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Installed {
    pub said: Said,
    /// The kinds the plugin makes, unless the person said no.
    pub kinds: Vec<String>,
}

/// What `oj plugins install --json` says.
#[derive(Debug, serde::Deserialize)]
struct Told {
    there: String,
    #[serde(default)]
    kinds: Vec<String>,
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
/// first), the list (`[["<path>", <size>], ...]`), then the files' bytes one
/// after the other. All of them are of one plugin.
fn read(sent: &[u8]) -> Result<(&str, Vec<Part<'_>>), String> {
    let torn = || "the plugin did not arrive whole".to_string();
    if sent.len() > MOST {
        return Err("larger than 1 GiB".to_string());
    }
    let (length, rest) = sent.split_first_chunk::<4>().ok_or_else(torn)?;
    let (list, mut bytes) = rest
        .split_at_checked(u32::from_le_bytes(*length) as usize)
        .ok_or_else(torn)?;
    let list: Vec<(&str, usize)> = serde_json::from_slice(list).map_err(|_| torn())?;
    let name = list
        .first()
        .and_then(|(path, _)| path.split('/').next())
        .ok_or_else(torn)?;
    if list.len() > MOST_FILES {
        return Err(format!("it has more than {MOST_FILES} files"));
    }
    let mut parts = Vec::with_capacity(list.len());
    for (path, size) in list {
        if path.split('/').next() != Some(name) || !path.split('/').all(name_ok) {
            return Err(format!("{path:?} is no name for a plugin's file"));
        }
        let (own, more) = bytes.split_at_checked(size).ok_or_else(torn)?;
        parts.push((path, own));
        bytes = more;
    }
    match bytes.is_empty() {
        true => Ok((name, parts)),
        false => Err(torn()),
    }
}

/// A plugin written into a folder of its own, gone when this is.
struct Unpacked {
    home: PathBuf,
    plugin: PathBuf,
}

impl Unpacked {
    fn write(name: &str, parts: &[Part<'_>]) -> std::io::Result<Self> {
        let home = std::env::temp_dir().join(format!("oj-plugin-{}", uuid::Uuid::new_v4()));
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut folder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&home)?;
        let made = Unpacked {
            plugin: home.join(name),
            home,
        };
        for (path, bytes) in parts {
            let file = made.home.join(path);
            if let Some(folder) = file.parent() {
                std::fs::create_dir_all(folder)?;
            }
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file)
                .and_then(|mut file| std::io::Write::write_all(&mut file, bytes))?;
        }
        made.mark()?;
        Ok(made)
    }

    /// macOS marks what came from outside and looks at it before it runs;
    /// bytes a page was given have lost that mark, so they get it again.
    #[cfg(target_os = "macos")]
    fn mark(&self) -> std::io::Result<()> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let marked = std::process::Command::new("/usr/bin/xattr")
            .args(["-r", "-w", "com.apple.quarantine"])
            .arg(format!("0081;{now:x};OpenJammer;"))
            .arg(&self.plugin)
            .status()?;
        match marked.success() {
            true => Ok(()),
            false => Err(std::io::Error::other("macOS did not mark it")),
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn mark(&self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for Unpacked {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

/// The dialog's words.
fn dialog(name: &str, replaces: bool) -> Dialog {
    let mut lines = vec![
        "A plugin is a program and can do what you can on this computer. Install it only when you trust who made it.".to_string(),
    ];
    if replaces {
        lines.push("It takes the place of the version you have.".to_string());
    }
    Dialog {
        title: format!("Install {name}?"),
        lines,
    }
}

/// Install what the page sent, after a yes. The same plugin again is no
/// change, so nothing is asked.
pub fn install(
    oj: &Oj<'_>,
    sent: &[u8],
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<Installed, String> {
    let (name, parts) = read(sent)?;
    let made =
        Unpacked::write(name, &parts).map_err(|e| format!("it could not be written: {e}"))?;
    let tell = |option: &str| -> Result<Told, String> {
        let words = ["plugins", "install"].map(OsStr::new);
        let options = [option, "--json"].map(OsStr::new);
        oj.tell(
            words
                .into_iter()
                .chain([made.plugin.as_os_str()])
                .chain(options),
            None,
        )
    };
    let there = tell("--show")?.there;
    let said = match there.as_str() {
        "same" => Said::Already,
        _ => match show(
            &dialog(name, there == "other"),
            ask,
            quickest,
            "another question is open",
        )? {
            Heard::Yes => Said::Yes,
            Heard::Quick | Heard::No => {
                return Ok(Installed {
                    said: Said::No,
                    kinds: Vec::new(),
                })
            }
        },
    };
    let kinds = tell("--replace")?.kinds;
    Ok(Installed { said, kinds })
}

/// How a page sends a plugin's files ([`read`]).
#[cfg(test)]
pub(crate) fn packed(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let sizes: Vec<(&str, usize)> = parts.iter().map(|(p, b)| (*p, b.len())).collect();
    let list = serde_json::to_vec(&sizes).unwrap();
    let mut sent = (list.len() as u32).to_le_bytes().to_vec();
    sent.extend(list);
    for (_, bytes) in parts {
        sent.extend(*bytes);
    }
    sent
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::super::allow::tests::{Answer, TURN};
    use super::*;

    #[test]
    fn what_a_page_sent_is_read_whole_or_not_at_all() {
        let parts: [(&str, &[u8]); 2] = [("A.vst3/Contents/a.so", b"one"), ("A.vst3/b", b"")];
        let sent = packed(&parts);
        assert_eq!(read(&sent).unwrap(), ("A.vst3", parts.to_vec()));
        for cut in 0..sent.len() {
            assert!(read(&sent[..cut]).is_err(), "cut at {cut}");
        }
        assert!(read(&[sent, vec![0]].concat()).is_err());
        assert!(read(&packed(&[])).is_err());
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
            assert!(read(&packed(&[(path, b"x")])).is_err(), "{path:?}");
        }
        // Two plugins are two questions.
        assert!(read(&packed(&[("A.clap", b"x"), ("B.clap", b"x")])).is_err());
    }

    /// A stand-in for `oj` that says what is there and notes what it was asked.
    #[cfg(unix)]
    fn stand_in(name: &str, there: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("oj-plugin-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (oj, log) = (dir.join("oj"), dir.join("log"));
        let script = format!(
            "#!/bin/sh\necho \"$1 $2 $(basename \"$3\") $4 $5 $(cat \"$3\")\" >> '{}'\nkinds=\n[ $4 = --show ] || kinds=',\"kinds\":[\"clap.a\"]'\necho \"{{\\\"there\\\":\\\"{there}\\\"$kinds}}\"\n",
            log.display()
        );
        std::fs::write(&oj, script).unwrap();
        std::fs::set_permissions(&oj, std::fs::Permissions::from_mode(0o755)).unwrap();
        (oj, log)
    }

    #[cfg(unix)]
    #[test]
    fn it_is_installed_after_a_yes_and_only_then() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let sent = packed(&[("My Synth.clap", b"code")]);
        let shown = "plugins install My Synth.clap --show --json code\n";
        let put = "plugins install My Synth.clap --replace --json code\n";
        for (name, there, yes, said, asked) in [
            ("yes", "none", true, Said::Yes, 1),
            ("no", "none", false, Said::No, 1),
            ("newer", "other", true, Said::Yes, 1),
            ("same", "same", false, Said::Already, 0),
        ] {
            let (program, log) = stand_in(name, there);
            let oj = Oj {
                program: &program,
                env: &[],
            };
            let answer = Answer::new(yes);
            let done = install(&oj, &sent, &answer, Duration::ZERO).unwrap();
            assert_eq!(done.said, said, "{name}");
            assert_eq!(answer.asked(), asked, "{name}");
            let kept = said != Said::No;
            assert_eq!(done.kinds, if kept { vec!["clap.a"] } else { vec![] });
            let told = std::fs::read_to_string(&log).unwrap();
            assert_eq!(told, [shown, if kept { put } else { "" }].concat());
            for words in answer.seen.lock().unwrap().iter() {
                assert_eq!(words.title, "Install My Synth.clap?");
                assert_eq!(words.lines.len(), if there == "other" { 2 } else { 1 });
            }
            std::fs::remove_dir_all(program.parent().unwrap()).unwrap();
        }
    }
}
