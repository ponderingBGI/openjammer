//! Installing a plugin: a file or bundle put in the person's own folder of
//! its format, where every host looks for it.
//!
//! It is tried before it is there. A copy lies in a folder of its own beside
//! the others ([`STAGE`]), which a scan passes over, and is loaded once in a
//! process of its own, as a scan does. One that does not load (made for
//! another system, half a bundle) is taken away again, and the one that was
//! there stays. Only then is it moved to its place, in one step.
//!
//! What was put there is noted ([`noted_in`]), so that it can be taken out
//! again ([`remove`]): that, and never a plugin the person got another way.

use crate::plugins::{self, FORMATS};
use std::path::{Path, PathBuf};

/// How the name of the folder starts in which a plugin is tried.
pub(crate) const STAGE: &str = ".oj-install-";

/// How deep a bundle's folders go: more than any plugin's, and not without end.
const DEEPEST: usize = 32;

/// What is where a plugin would be installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum There {
    /// Nothing.
    None,
    /// The same plugin, to the byte.
    Same,
    /// Another one of that name: an older version, most often.
    Other,
}

impl There {
    /// The word `--json` says.
    pub fn word(self) -> &'static str {
        match self {
            There::None => "none",
            There::Same => "same",
            There::Other => "other",
        }
    }
}

/// A plugin that can be installed, and where it goes.
#[derive(Debug, Clone)]
pub struct Install {
    from: PathBuf,
    /// Its format: `clap`, `vst3` or `au`.
    pub format: &'static str,
    /// Where it is once installed.
    pub to: PathBuf,
    /// What is there now.
    pub there: There,
}

/// The systems plugins are made for, as `std::env::consts::OS` names them
/// and as a person does.
const SYSTEMS: [(&str, &str); 3] = [
    ("windows", "Windows"),
    ("linux", "Linux"),
    ("macos", "macOS"),
];

/// The systems a plugin is made for, by the first bytes of its file or the
/// folders of its bundle; none when it does not say.
fn made_for(plugin: &Path) -> Vec<&'static str> {
    let is = |what: &str| -> Vec<&'static str> {
        SYSTEMS
            .iter()
            .filter(|(os, _)| *os == what)
            .map(|(os, _)| *os)
            .collect()
    };
    if plugin.is_dir() {
        let inside = std::fs::read_dir(plugin.join("Contents"));
        let mut systems = Vec::new();
        for entry in inside.into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            systems.extend(match name.as_str() {
                "macos" => is("macos"),
                name if name.ends_with("-linux") => is("linux"),
                name if name.ends_with("-win") => is("windows"),
                _ => Vec::new(),
            });
        }
        return systems;
    }
    let mut first = [0; 4];
    let read = std::fs::File::open(plugin)
        .and_then(|mut file| std::io::Read::read_exact(&mut file, &mut first));
    match (read, first) {
        (Err(_), _) => Vec::new(),
        (_, [b'M', b'Z', ..]) => is("windows"),
        (_, [0x7f, b'E', b'L', b'F']) => is("linux"),
        (_, [0xcf | 0xce, 0xfa, 0xed, 0xfe] | [0xca, 0xfe, 0xba, 0xbe | 0xbf]) => is("macos"),
        _ => Vec::new(),
    }
}

/// Look at a plugin file or bundle without loading it: its format, where it
/// goes and what is there already. One that `host` cannot play here is
/// refused, so that no one is asked about it.
pub fn look(from: &Path, host: &Path) -> Result<Install, String> {
    plugins::may_probe(host)?;
    let shown = from.display();
    let format = FORMATS
        .into_iter()
        .find(|format| plugins::is_of(from, format))
        .ok_or_else(|| format!("{shown} is no plugin this system has a place for"))?;
    if !plugins::host_formats(host).iter().any(|f| f == format) {
        return Err(format!("this app plays no {}", format.to_uppercase()));
    }
    let name = from
        .file_name()
        .ok_or_else(|| format!("{shown} has no name"))?;
    // Where a link leads, under the name it was given.
    let from = &from.canonicalize().map_err(|e| format!("{shown}: {e}"))?;
    let systems = made_for(from);
    if !systems.is_empty() && !systems.contains(&std::env::consts::OS) {
        let named = SYSTEMS.iter().filter(|(os, _)| systems.contains(os));
        let named: Vec<&str> = named.map(|(_, name)| *name).collect();
        return Err(format!("it is made for {}", named.join(" and ")));
    }
    let dir = plugins::install_dir(format)
        .ok_or("there is no folder of your own to install plugins in: HOME is not set")?;
    let to = dir.join(name);
    let there = match std::fs::symlink_metadata(&to) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => There::None,
        Err(e) => return Err(format!("{}: {e}", to.display())),
        Ok(_) if same(from, &to) => There::Same,
        Ok(_) => There::Other,
    };
    Ok(Install {
        from: from.clone(),
        format,
        to,
        there,
    })
}

/// Whether two plugins are the same to the byte.
fn same(a: &Path, b: &Path) -> bool {
    a.is_dir() == b.is_dir()
        && plugins::file_hash(a).is_ok_and(|a| plugins::file_hash(b).is_ok_and(|b| a == b))
}

/// Copy a file, or a folder with everything in it. A link stays the link it
/// is, as a macOS bundle needs of those inside it.
fn copy(from: &Path, to: &Path, depth: usize) -> Result<(), String> {
    let cannot = |e: std::io::Error| format!("{}: {e}", from.display());
    let kind = std::fs::symlink_metadata(from).map_err(cannot)?.file_type();
    #[cfg(unix)]
    if kind.is_symlink() {
        let target = std::fs::read_link(from).map_err(cannot)?;
        return std::os::unix::fs::symlink(target, to).map_err(cannot);
    }
    if !kind.is_dir() {
        return std::fs::copy(from, to).map(|_| ()).map_err(cannot);
    }
    if depth == DEEPEST {
        return Err(format!("{}: too many folders deep", from.display()));
    }
    std::fs::create_dir(to).map_err(|e| format!("{}: {e}", to.display()))?;
    for entry in std::fs::read_dir(from).map_err(cannot)? {
        let entry = entry.map_err(cannot)?;
        copy(&entry.path(), &to.join(entry.file_name()), depth + 1)?;
    }
    Ok(())
}

/// The folder a plugin is tried in, gone with everything in it at the end.
struct Stage(PathBuf);

impl Stage {
    /// Make one in `dir`. One that is there already is somebody else's.
    fn new(dir: &Path) -> Result<Self, String> {
        let stage = dir.join(format!("{STAGE}{}", std::process::id()));
        std::fs::create_dir(&stage).map_err(|e| format!("{}: {e}", stage.display()))?;
        Ok(Stage(stage))
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A plugin that was installed from here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Noted {
    /// The hash it had then, as it is written.
    hash: String,
    /// Where it is.
    pub file: PathBuf,
    /// The kinds it makes.
    pub kinds: Vec<String>,
    /// A folder that came with it, such as its sounds, and goes with the last
    /// plugin it came with.
    with: Option<PathBuf>,
    /// What it came in, by name; empty when it came by itself.
    pub came_in: String,
}

/// The file that says which plugins were installed from here: `OJ_INSTALLED`,
/// or `~/.config/openjammer/installed`. A line each: the hash, the file, the
/// kinds, the folder that came with it and what it came in, a tab between them.
fn noted_in() -> PathBuf {
    crate::kinds::config_file("OJ_INSTALLED", "installed")
}

impl Noted {
    fn line(&self) -> String {
        let with = self.with.as_deref().unwrap_or(Path::new(""));
        let (file, kinds) = (self.file.display(), self.kinds.join(" "));
        let (hash, with, came_in) = (&self.hash, with.display(), &self.came_in);
        format!("{hash}\t{file}\t{kinds}\t{with}\t{came_in}\n")
    }

    fn read(line: &str) -> Option<Self> {
        let [hash, file, kinds, with, came_in] = line.split('\t').collect::<Vec<_>>()[..] else {
            return None;
        };
        // Any other path would be another place in another folder.
        let here = |path: &str| Path::new(path).is_absolute();
        if !here(file) || !(with.is_empty() || here(with)) {
            return None;
        }
        Some(Noted {
            hash: hash.to_string(),
            file: PathBuf::from(file),
            kinds: kinds.split_whitespace().map(String::from).collect(),
            with: (!with.is_empty()).then(|| PathBuf::from(with)),
            came_in: came_in.to_string(),
        })
    }

    /// Whether the plugin is there as it was installed.
    fn stands(&self) -> bool {
        plugins::file_hash(&self.file).is_ok_and(|hash| oj_core::hash::hex(&hash) == self.hash)
    }

    /// The folder that came with it, unless something was put in it since.
    fn untouched(self) -> Option<PathBuf> {
        let installed = std::fs::metadata(&self.file).and_then(|about| about.modified());
        let then = installed.ok()?;
        (self.with).filter(|with| written_since(with, then).is_ok_and(|written| !written))
    }
}

/// Every plugin installed from here that is still there.
pub fn installed() -> Vec<Noted> {
    listed(&std::fs::read_to_string(noted_in()).unwrap_or_default())
}

fn listed(text: &str) -> Vec<Noted> {
    let noted = text.lines().filter_map(Noted::read);
    noted.filter(|one| one.file.exists()).collect()
}

/// Change the list, in a turn of its own: two installs at once are both in it.
fn note(edit: impl FnOnce(&mut Vec<Noted>) -> Result<(), String>) -> Result<(), String> {
    crate::change_file(&noted_in(), |text| {
        let mut all = listed(text);
        edit(&mut all)?;
        Ok(Some(all.iter().map(Noted::line).collect()))
    })
}

/// The plugin `one` stands for is the person's now, who may need the folder
/// that came with it: it goes with no other one either.
fn leave(one: &Noted, others: &mut [Noted]) {
    if one.with.is_some() {
        let shares = others.iter_mut().filter(|other| other.with == one.with);
        shares.for_each(|other| other.with = None);
    }
}

/// What a plugin is called in its [`Stage`] once nobody wants it back.
const GONE: &str = "gone";

/// Delete what an earlier turn took out of `dir` and could not delete: Windows
/// keeps the file of a plugin that is loaded.
fn sweep(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(STAGE);
        if ours && entry.path().join(GONE).exists() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Whether anything in a folder was written after `then`. A file put in it
/// with a date of its own is told by the folder's.
fn written_since(folder: &Path, then: std::time::SystemTime) -> std::io::Result<bool> {
    if std::fs::symlink_metadata(folder)?.modified()? > then {
        return Ok(true);
    }
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let about = entry.metadata()?;
        if about.modified()? > then || (about.is_dir() && written_since(&entry.path(), then)?) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Take out a plugin that was installed from here, and the folder that came
/// with it when no other one needs it and nobody put anything in it since.
/// One that was changed since, by its maker's own installer say, is the
/// person's and stays.
pub fn remove(file: &Path) -> Result<(), String> {
    let shown = file.display();
    let cannot = |e: std::io::Error| format!("{shown}: {e}");
    let file = &std::path::absolute(file).map_err(cannot)?;
    let dir = file
        .parent()
        .ok_or_else(|| format!("{shown} is in no folder"))?;
    let (mut stands, mut with, mut stage) = (false, None, None);
    let noted = note(|all| {
        sweep(dir);
        let at = all.iter().position(|one| one.file == *file);
        let one = all.remove(at.ok_or_else(|| format!("{shown} was not installed from here"))?);
        stands = one.stands();
        if !stands {
            leave(&one, all);
            return Ok(());
        }
        let needed = all.iter().any(|other| other.with == one.with);
        with = one.untouched().filter(|_| !needed);
        // Out of its place in one step: a bundle is never there by half.
        let out = stage.insert(Stage::new(dir)?);
        std::fs::rename(file, out.0.join(GONE)).map_err(cannot)
    });
    if let Err(why) = noted {
        // Still in the list, so still there.
        let gone = stage.as_ref().map(|out| out.0.join(GONE));
        if let Some(gone) = gone.filter(|gone| gone.exists()) {
            std::fs::rename(gone, file).map_err(cannot)?;
        }
        return Err(why);
    }
    if !stands {
        return Err(format!(
            "{shown} was changed since it was installed, so it stays"
        ));
    }
    with.map_or(Ok(()), |with| {
        std::fs::remove_dir_all(&with).map_err(|e| format!("{}: {e}", with.display()))
    })
}

/// Install a plugin that was looked at, and return the kinds it makes.
/// Another one of its name is replaced only with `replace`; the same one is
/// left as it is. `with` is a folder that came with it ([`remove`]), and
/// `came_in` what both came in, by name.
pub fn install(
    plugin: &Install,
    host: &Path,
    replace: bool,
    with: Option<&Path>,
    came_in: &str,
) -> Result<Vec<String>, String> {
    let absolute =
        |path: &Path| std::path::absolute(path).map_err(|e| format!("{}: {e}", path.display()));
    let (file, with) = (absolute(&plugin.to)?, with.map(absolute).transpose()?);
    // Asked before it is replaced: what a person put in the folder since is
    // told by the old file's date, and with the new one's it would be lost.
    let old = installed().into_iter().find(|one| one.file == file);
    let stood = old.as_ref().is_some_and(Noted::stands);
    let before = old.clone().filter(|_| stood).and_then(Noted::untouched);
    let kinds = put(plugin, host, replace)?;
    if plugin.there == There::Same {
        return Ok(kinds);
    }
    let noted = plugins::file_hash(&file).and_then(|hash| {
        note(|all| {
            file.parent().map(sweep);
            all.retain(|one| one.file != file);
            if let Some(old) = old.filter(|_| !stood) {
                leave(&old, all);
            }
            all.push(Noted {
                hash: oj_core::hash::hex(&hash),
                file: file.clone(),
                kinds: kinds.clone(),
                with: with.or(before),
                came_in: came_in.replace(char::is_control, " "),
            });
            Ok(())
        })
    });
    // It is installed all the same: only taking it out is up to the person then.
    if let Err(why) = noted {
        eprintln!("oj: {why}");
    }
    Ok(kinds)
}

fn put(plugin: &Install, host: &Path, replace: bool) -> Result<Vec<String>, String> {
    plugins::may_probe(host)?;
    let to = &plugin.to;
    if !plugins::host_formats(host)
        .iter()
        .any(|f| f == plugin.format)
    {
        return Err(format!("this plugin host hosts no {}", plugin.format));
    }
    match plugin.there {
        There::Same => return plugins::kinds_in(host, to, plugin.format),
        There::Other if !replace => {
            return Err(format!(
                "{} is there already, and is another version: --replace puts this one in its place",
                to.display()
            ));
        }
        _ => {}
    }
    let (Some(dir), Some(name)) = (to.parent(), to.file_name()) else {
        return Err(format!("{} is no place for a plugin", to.display()));
    };
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let stage = Stage::new(dir)?;
    let tried = stage.0.join(name);
    copy(&plugin.from, &tried, 0)?;
    let kinds = plugins::kinds_in(host, &tried, plugin.format)?;
    let cannot = |e: std::io::Error| format!("{}: {e}", to.display());
    if plugin.there == There::None {
        std::fs::rename(&tried, to).map_err(cannot)?;
        return Ok(kinds);
    }
    let old = stage.0.join("old");
    std::fs::rename(to, &old).map_err(cannot)?;
    if let Err(e) = std::fs::rename(&tried, to) {
        return Err(match std::fs::rename(&old, to) {
            Ok(()) => cannot(e),
            Err(back) => {
                // It must not go with the stage: it is the person's only copy.
                let kept = stage.0.display().to_string();
                std::mem::forget(stage);
                format!(
                    "{}: {e}; the one that was there is in {kept}: {back}",
                    to.display()
                )
            }
        });
    }
    let _ = std::fs::rename(&old, stage.0.join(GONE));
    Ok(kinds)
}
