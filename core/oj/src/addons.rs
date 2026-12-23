//! Add-ons: what a person adds to the app and takes away again.
//!
//! An add-on is a folder `addons/<id>` beside the shipped kinds with one file,
//! `addon.oj`, that names what it brings: kinds, a plugin format, or a part of
//! the app that is no node. Which ones are on is this computer's choice, kept
//! in [`file`] and never in a patch. A patch runs with whatever it uses,
//! whether its add-on is on or not.

use crate::kinds::{self, Library};
use crate::plugins::FORMATS;
use crate::trust;
use oj_core::json::quote;
use oj_core::Error;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The add-on that brings a person's own ComfyUI.
const COMFYUI: &str = "comfyui";

/// What an `opens` line says: a file with this ending becomes a node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opens {
    /// The file name's ending, with its dot.
    pub ending: String,
    /// The input that takes the file, `<kind>.<input>`; `plugin`;
    /// `workflow`, a ComfyUI workflow that becomes a kind; or `song`, notes
    /// that become tracks.
    pub into: String,
    /// What the file must also look like inside.
    pub like: Option<String>,
}

/// An add-on, as its `addon.oj` says it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Addon {
    /// Its name, and its folder's.
    pub id: String,
    /// One or two words, shown to people.
    pub title: String,
    /// One short sentence.
    pub says: String,
    /// The kinds it brings.
    pub kinds: Vec<String>,
    /// The plugin formats it brings.
    pub plugins: Vec<String>,
    /// The part of the app it brings that is no node.
    pub surface: Option<String>,
    /// The files it opens.
    pub opens: Vec<Opens>,
    /// On from the first run.
    pub start: bool,
    /// Always on.
    pub stays: bool,
    /// Does not work in a page: said, or because of what it brings.
    pub desktop: bool,
    /// What its kinds ask to reach outside themselves.
    pub needs: Vec<String>,
}

fn is_id(word: &str) -> bool {
    !word.starts_with('-')
        && !word.is_empty()
        && (word.bytes()).all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn opens(words: &[&str]) -> Result<Opens, &'static str> {
    const EXPECTED: &str =
        "expected: opens .<ending> <kind>.<input>|plugin|workflow|song [like=<word>]";
    let (ending, into, like) = match words {
        [ending, into] => (ending, into, None),
        [ending, into, like] => (
            ending,
            into,
            Some(like.strip_prefix("like=").ok_or(EXPECTED)?),
        ),
        _ => return Err(EXPECTED),
    };
    let plain = (ending.strip_prefix('.')).is_some_and(|e| is_id(e) && !e.contains('-'));
    let known = ["plugin", "workflow", "song"].contains(into) || into.contains('.');
    if !plain || !known || like == Some("") {
        return Err(EXPECTED);
    }
    Ok(Opens {
        ending: ending.to_string(),
        into: into.to_string(),
        like: like.map(String::from),
    })
}

/// Read an `addon.oj`. Every problem in it is returned, not only the first.
pub fn parse(text: &str) -> Result<Addon, Vec<Error>> {
    let mut addon = Addon::default();
    let mut errors = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let line = line.split('#').next().unwrap_or("").trim();
        let words: Vec<&str> = line.split_whitespace().collect();
        let Some((&head, words)) = words.split_first() else {
            continue;
        };
        let mut wrong = |msg: String| errors.push(Error { line: i + 1, msg });
        if addon.id.is_empty() && head != "addon" {
            wrong("the first line is: addon <id>".to_string());
            // Said once.
            addon.id = "?".to_string();
        }
        let rest = line[head.len()..].trim();
        let done = match (head, words) {
            ("addon", [id]) if addon.id.is_empty() && is_id(id) => {
                addon.id = id.to_string();
                Ok(())
            }
            ("addon", _) => Err("expected once: addon <id>, in small letters, digits and '-'"),
            ("title", [_, ..]) if addon.title.is_empty() => {
                addon.title = rest.to_string();
                Ok(())
            }
            ("title", _) => Err("expected once: title <text>"),
            ("says", [_, ..]) if addon.says.is_empty() => {
                addon.says = rest.to_string();
                Ok(())
            }
            ("says", _) => Err("expected once: says <text>"),
            ("kind", [id]) => {
                addon.kinds.push(id.to_string());
                Ok(())
            }
            ("kind", _) => Err("expected: kind <id>"),
            ("plugins", [format]) if FORMATS.contains(format) => {
                addon.plugins.push(format.to_string());
                Ok(())
            }
            ("plugins", _) => Err("expected: plugins clap, plugins vst3 or plugins au"),
            ("surface", [name]) if addon.surface.is_none() => {
                addon.surface = Some(name.to_string());
                Ok(())
            }
            ("surface", _) => Err("expected once: surface <name>"),
            ("opens", words) => opens(words).map(|opens| addon.opens.push(opens)),
            ("start", []) => {
                addon.start = true;
                Ok(())
            }
            ("start", _) => Err("expected: start"),
            ("stays", []) => {
                addon.stays = true;
                Ok(())
            }
            ("stays", _) => Err("expected: stays"),
            ("only", ["desktop"]) => {
                addon.desktop = true;
                Ok(())
            }
            ("only", _) => Err("expected: only desktop"),
            _ => {
                wrong(format!(
                    "unknown statement '{head}' (expected addon, title, says, kind, plugins, surface, opens, start, stays or only)"
                ));
                Ok(())
            }
        };
        if let Err(msg) = done {
            wrong(msg.to_string());
        }
    }
    for (line, text) in [
        ("addon <id>", &addon.id),
        ("title <text>", &addon.title),
        ("says <text>", &addon.says),
    ] {
        if text.is_empty() {
            errors.push(Error {
                line: 0,
                msg: format!("missing '{line}' line"),
            });
        }
    }
    match errors.is_empty() {
        true => Ok(addon),
        false => Err(errors),
    }
}

/// The add-ons in the folder `root`, `core` first and then by title, with
/// what they need worked out from the shipped `library`.
fn read_all(root: &Path, library: &Library) -> Result<Vec<Addon>, String> {
    let cannot = |at: &Path, e: std::io::Error| format!("{}: {e}", at.display());
    let mut all = Vec::new();
    for entry in std::fs::read_dir(root).map_err(|e| cannot(root, e))? {
        let folder = entry.map_err(|e| cannot(root, e))?.path();
        // A file beside them (a `.DS_Store`) is none.
        if !folder.is_dir() {
            continue;
        }
        let file = folder.join("addon.oj");
        let text = std::fs::read_to_string(&file).map_err(|e| cannot(&file, e))?;
        let mut addon = parse(&text).map_err(|errors| {
            let said: Vec<String> = errors.iter().map(ToString::to_string).collect();
            format!("{}: {}", file.display(), said.join("; "))
        })?;
        if file.parent().and_then(Path::file_name) != Some(addon.id.as_ref()) {
            return Err(format!(
                "{}: the folder must be named after its add-on, '{}'",
                file.display(),
                addon.id
            ));
        }
        addon.desktop |= !addon.plugins.is_empty();
        for found in addon.kinds.iter().filter_map(|id| library.kinds.get(id)) {
            addon.desktop |= !found.spec.worker.is_empty();
            for (what, detail) in &found.spec.needs {
                let need = format!("{what} {detail}").trim().to_string();
                if !addon.needs.contains(&need) {
                    addon.needs.push(need);
                }
            }
        }
        all.push(addon);
    }
    all.sort_by_key(|a| (!a.stays, a.title.to_lowercase()));
    Ok(all)
}

/// The add-ons that came with this `oj`, in `addons` beside the shipped
/// kinds: read once, since they do not change while it runs.
pub fn shipped() -> Result<&'static [Addon], String> {
    static ALL: OnceLock<Result<Vec<Addon>, String>> = OnceLock::new();
    let read = || {
        let kinds = kinds::shipped_root();
        let root = kinds.with_file_name("addons");
        read_all(&root, &Library::discover(&[kinds]))
    };
    ALL.get_or_init(read).as_deref().map_err(Clone::clone)
}

/// The add-on a shipped kind belongs to, or the one of a plugin's `format`.
pub(crate) fn of(kind: &str, format: Option<&str>) -> Option<&'static str> {
    let brings = |addon: &&Addon| match format {
        Some(format) => addon.plugins.iter().any(|f| f == format),
        // A workflow of the person's own ComfyUI comes with ComfyUI.
        None if kind.starts_with(crate::comfy::PREFIX) => addon.id == COMFYUI,
        None => addon.kinds.iter().any(|k| k == kind),
    };
    let found = shipped().ok()?.iter().find(brings)?;
    Some(&found.id)
}

/// What the person chose on this computer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct State {
    added: BTreeSet<String>,
    removed: BTreeSet<String>,
    /// Add what a file needs without asking.
    pub always: bool,
}

impl State {
    fn parse(text: &str) -> Result<State, String> {
        let mut state = State::default();
        for (i, line) in text.lines().enumerate() {
            let line = line.split('#').next().unwrap_or("");
            match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                [] => {}
                ["add", id] => drop(state.added.insert(id.to_string())),
                ["remove", id] => drop(state.removed.insert(id.to_string())),
                ["always"] => state.always = true,
                _ => {
                    return Err(format!(
                        "{}: line {}: expected: add <id>, remove <id> or always",
                        file().display(),
                        i + 1
                    ))
                }
            }
        }
        Ok(state)
    }

    /// Whether an add-on is on.
    pub fn on(&self, addon: &Addon) -> bool {
        addon.stays
            || self.added.contains(&addon.id)
            || (addon.start && !self.removed.contains(&addon.id))
    }

    /// The plugin formats that are on.
    pub fn formats(&self) -> Result<Vec<&'static str>, String> {
        let on = shipped()?.iter().filter(|a| self.on(a));
        Ok(on.flat_map(|a| &a.plugins).map(String::as_str).collect())
    }

    /// Whether the workflows of the person's own ComfyUI are kinds here.
    pub fn comfyui(&self) -> bool {
        shipped().is_ok_and(|all| all.iter().any(|a| a.id == COMFYUI && self.on(a)))
    }

    /// Each add-on as one JSON object.
    pub fn json(&self) -> Result<Vec<String>, String> {
        Ok(shipped()?.iter().map(|a| json(a, self.on(a))).collect())
    }

    /// The answer to `addons`.
    pub fn lines(&self) -> Result<Vec<String>, String> {
        let mut lines: Vec<String> = (self.json()?.iter())
            .map(|addon| format!("addon {addon}"))
            .collect();
        lines.push(format!("always {}", if self.always { "yes" } else { "no" }));
        Ok(lines)
    }
}

fn json(addon: &Addon, on: bool) -> String {
    let list = |words: &[String]| -> String {
        let quoted: Vec<String> = words.iter().map(|w| quote(w)).collect();
        quoted.join(",")
    };
    let or_null = |word: &Option<String>| word.as_deref().map_or("null".to_string(), quote);
    let opens: Vec<String> = (addon.opens.iter())
        .map(|o| {
            format!(
                "{{\"ending\":{},\"into\":{},\"like\":{}}}",
                quote(&o.ending),
                quote(&o.into),
                or_null(&o.like)
            )
        })
        .collect();
    format!(
        "{{\"id\":{},\"title\":{},\"says\":{},\"on\":{on},\"start\":{},\"stays\":{},\"desktop\":{},\"kinds\":[{}],\"plugins\":[{}],\"surface\":{},\"opens\":[{}],\"needs\":[{}]}}",
        quote(&addon.id),
        quote(&addon.title),
        quote(&addon.says),
        addon.start,
        addon.stays,
        addon.desktop,
        list(&addon.kinds),
        list(&addon.plugins),
        or_null(&addon.surface),
        opens.join(","),
        list(&addon.needs)
    )
}

/// Where this computer keeps which add-ons are on: `OJ_ADDONS`, or
/// `~/.config/openjammer/addons`, found as [`kinds::grants_file`] is.
pub fn file() -> PathBuf {
    kinds::config_file("OJ_ADDONS", "addons")
}

/// What the person chose, read now. A file that is there and cannot be read
/// is an error: it is never taken for an empty one.
pub fn state() -> Result<State, String> {
    match std::fs::read_to_string(file()) {
        Ok(text) => State::parse(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(format!("{}: {e}", file().display())),
    }
}

/// Do what `addon ...` asks (`add <id>`, `remove <id>`, `always on|off`) and
/// give the choices as they are then. Asking for what is so already writes
/// nothing.
pub fn change(ask: &[&str]) -> Result<State, String> {
    if !matches!(ask, ["add" | "remove", _] | ["always", "on" | "off"]) {
        return Err("expected: addon add <id>, addon remove <id> or addon always on|off".into());
    }
    if trust::mode()? == trust::Mode::Locked {
        return Err("in locked mode add-ons are not changed on this computer".into());
    }
    let (word, what) = (ask[0], ask[1]);
    let addon = match word {
        "always" => None,
        _ => Some(
            (shipped()?.iter().find(|a| a.id == what))
                .ok_or_else(|| format!("there is no add-on '{what}'"))?,
        ),
    };
    if word == "remove" && addon.is_some_and(|a| a.stays) {
        return Err(format!("'{what}' cannot be removed: the app needs it"));
    }
    let mut now = State::default();
    crate::change_file(&file(), |text| {
        now = State::parse(text)?;
        let same = match addon {
            Some(addon) => now.on(addon) == (word == "add"),
            None => now.always == (what == "on"),
        };
        if same {
            return Ok(None);
        }
        // The lines about something else stay as they are.
        let about = |line: &&str| {
            let line = line.split('#').next().unwrap_or("");
            match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                ["add" | "remove", id] => word != "always" && *id == what,
                ["always"] => word == "always",
                _ => false,
            }
        };
        let mut text: String = (text.lines().filter(|line| !about(line)))
            .map(|line| format!("{line}\n"))
            .collect();
        match addon {
            Some(addon) => text.push_str(&format!("{word} {}\n", addon.id)),
            None if what == "on" => text.push_str("always\n"),
            None => {}
        }
        now = State::parse(&text)?;
        Ok(Some(text))
    })?;
    Ok(now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn every_problem_of_an_addon_file_is_said_with_its_line() {
        let addon = parse(
            "# a comment\naddon soundfonts\ntitle SoundFonts # shown\nsays  Play SoundFont instruments\n\
             kind audio.soundfont\nopens .sf2 audio.soundfont.font\nopens .json a.b.c like=x\n",
        )
        .unwrap();
        assert_eq!(addon.title, "SoundFonts");
        assert_eq!(addon.says, "Play SoundFont instruments");
        assert_eq!(addon.opens[0].into, "audio.soundfont.font");
        assert_eq!(addon.opens[1].like.as_deref(), Some("x"));
        let said = |text: &str| -> Vec<String> {
            let errors = parse(text).unwrap_err();
            errors.iter().map(ToString::to_string).collect()
        };
        let all = said("addon a\ntitle A\nsays B\nbrings x\nplugins lv2\nopens sf2 a.b\n");
        assert_eq!(all.len(), 3, "{all:?}");
        assert!(all[0].starts_with("line 4: unknown statement 'brings'"));
        assert!(all[1].starts_with("line 5: expected: plugins"));
        assert!(all[2].starts_with("line 6: expected: opens"));
        assert_eq!(
            said("title A\naddon a\nsays B\n")[0],
            "line 1: the first line is: addon <id>"
        );
        assert_eq!(said("addon a\n").len(), 2);
        assert!(said("addon -a\ntitle A\nsays B\n")[0].starts_with("line 1: expected once: addon"));
    }

    #[test]
    fn a_file_beside_the_addons_is_passed_over_and_an_empty_folder_is_not() {
        let root = std::env::temp_dir().join(format!("oj-addons-beside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::write(root.join(".DS_Store"), "").unwrap();
        std::fs::write(root.join("a/addon.oj"), "addon a\ntitle A\nsays B\n").unwrap();
        let read = || read_all(&root, &Library::discover(&[]));
        assert_eq!(read().unwrap().len(), 1);
        std::fs::create_dir(root.join("b")).unwrap();
        assert!(read().unwrap_err().contains("addon.oj"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// The one place that knows every kind has an add-on.
    #[test]
    fn every_shipped_kind_is_in_one_addon_and_every_file_opens_in_one() {
        let library = Library::discover(&[kinds::shipped_root()]);
        let all = shipped().unwrap();
        let mut of: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        // By its ending, or by its ending and what is in it, which goes first.
        let mut endings: BTreeMap<(&str, Option<&str>), &str> = BTreeMap::new();
        for addon in all {
            for kind in &addon.kinds {
                assert!(
                    library.kinds.contains_key(kind),
                    "core/addons/{}/addon.oj names the kind '{kind}', which there is not: take the line out or mend its name",
                    addon.id
                );
                of.entry(kind).or_default().push(&addon.id);
            }
            for opens in &addon.opens {
                let looks = (opens.ending.as_str(), opens.like.as_deref());
                if let Some(other) = endings.insert(looks, &addon.id) {
                    panic!("{other} and {} both open {}", addon.id, opens.ending);
                }
                if opens.into == "plugin" {
                    assert!(!addon.plugins.is_empty(), "{} brings no plugins", addon.id);
                    continue;
                }
                if opens.into == "workflow" {
                    assert_eq!(addon.id, COMFYUI);
                    continue;
                }
                if opens.into == "song" {
                    assert_eq!(addon.surface.as_deref(), Some("timeline"));
                    continue;
                }
                let (kind, input) = opens.into.rsplit_once('.').unwrap();
                assert!(addon.kinds.iter().any(|k| k == kind), "{opens:?}");
                let ins = &library.kinds[kind].spec.ins;
                let port = ins.iter().find(|p| p.name == input);
                assert!(
                    port.is_some_and(|p| matches!(p.ty.as_str(), "bytes" | "text")),
                    "{} takes no file",
                    opens.into
                );
            }
        }
        for (kind, found) in &library.kinds {
            let homes = of.get(kind.as_str()).map_or(&[][..], Vec::as_slice);
            assert!(
                homes.len() == 1,
                "the kind '{kind}' is in {} add-ons {homes:?}: put the line 'kind {kind}' in exactly one core/addons/<id>/addon.oj",
                homes.len()
            );
            assert!(
                found.spec.converts.is_none() || homes == ["core"],
                "'{kind}' is put on wires by the compiler: it belongs to core"
            );
        }
        let stays: Vec<&str> = (all.iter().filter(|a| a.stays)).map(|a| &*a.id).collect();
        assert_eq!(stays, ["core"]);
        assert_eq!(all[0].id, "core");
        for format in FORMATS {
            let homes = all.iter().filter(|a| a.plugins.iter().any(|f| f == format));
            assert_eq!(homes.count(), 1, "{format}");
        }
    }

    #[test]
    fn what_a_page_cannot_do_and_what_an_addon_needs_come_from_its_kinds() {
        let all = shipped().unwrap();
        let find = |id: &str| all.iter().find(|a| a.id == id).unwrap();
        let desktop: Vec<&str> = (all.iter().filter(|a| a.desktop)).map(|a| &*a.id).collect();
        assert_eq!(
            desktop,
            ["au", "clap", "codex", "comfyui", "banana", "openai", "recorder", "vst3"]
        );
        assert!(find("comfyui").needs.contains(&"net".to_string()));
        assert!(find("effects").needs.is_empty());
    }

    #[test]
    fn an_addon_is_on_when_it_stays_or_was_added_or_starts_and_was_not_removed() {
        let state = State::parse("add a\nremove b # by hand\nadd gone\n\nalways\n").unwrap();
        let on = |id: &str, start: bool, stays: bool| {
            state.on(&Addon {
                id: id.to_string(),
                start,
                stays,
                ..Addon::default()
            })
        };
        assert!(on("a", false, false));
        assert!(!on("b", true, false));
        assert!(on("b", true, true));
        assert!(on("c", true, false));
        assert!(!on("c", false, false));
        assert!(state.always);
        let wrong = State::parse("add a\nadd\n").unwrap_err();
        assert!(wrong.contains("line 2: expected"), "{wrong}");
    }
}
