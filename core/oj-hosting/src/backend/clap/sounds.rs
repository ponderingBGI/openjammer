//! The sounds a CLAP says it has: its preset discovery.
//!
//! A provider in the plugin's file declares where presets lie (folders and
//! files, or the plugin itself) and reads one of them at a time, so no plugin
//! is made for it.

use std::collections::HashSet;
use std::ffi::{CStr, CString};
use std::path::{Path, PathBuf};

use clack_extensions::preset_discovery::indexer::IndexerImpl;
use clack_extensions::preset_discovery::metadata_receiver::MetadataReceiverImpl;
use clack_extensions::preset_discovery::prelude::*;
use clack_extensions::preset_discovery::provider::Provider;
use clack_host::prelude::{HostError as ClackError, PluginEntry};

use crate::descriptor::Sound;
use crate::error::HostError;

/// The most sounds of one file that are listed, and how deep in a folder they
/// are looked for.
const MOST: usize = 20_000;
const DEEPEST: usize = 8;

/// Where a provider said that its sounds are.
#[derive(Default)]
struct Places {
    endings: Vec<String>,
    /// Folders and files; `None` is the plugin's own file.
    at: Vec<Option<PathBuf>>,
}

impl IndexerImpl for Places {
    fn declare_filetype(&mut self, file: FileType) -> Result<(), ClackError> {
        let ending = file.file_extension.unwrap_or_default();
        self.endings.push(ending.to_string_lossy().to_lowercase());
        Ok(())
    }

    fn declare_location(&mut self, info: LocationInfo) -> Result<(), ClackError> {
        self.at.push(match info.location {
            Location::Plugin => None,
            Location::File { path } => Some(PathBuf::from(&*path.to_string_lossy())),
        });
        Ok(())
    }

    fn declare_soundpack(&mut self, _: Soundpack) -> Result<(), ClackError> {
        Ok(())
    }
}

/// What a provider says of one file, or of the plugin's own.
struct Reads<'a> {
    file: Option<&'a Path>,
    /// The sounds, with every plugin that plays one.
    sounds: &'a mut Vec<(Sound, Vec<String>)>,
}

impl Reads<'_> {
    fn word(&mut self, word: &CStr) {
        if let Some((sound, _)) = self.sounds.last_mut() {
            sound.words.push(word.to_string_lossy().into_owned());
        }
    }
}

impl MetadataReceiverImpl for Reads<'_> {
    fn on_error(&mut self, _: i32, _: Option<&CStr>) {}

    fn begin_preset(&mut self, name: Option<&CStr>, key: Option<&CStr>) -> Result<(), ClackError> {
        if self.sounds.len() >= MOST {
            return Err(ClackError::Message("too many presets"));
        }
        let name = match (name, self.file) {
            (Some(name), _) => name.to_string_lossy().into_owned(),
            (None, Some(file)) => super::text_of(file.file_stem()),
            (None, None) => String::new(),
        };
        // Many say what a sound is by the folder it lies in: `Pads`.
        let folder = self.file.and_then(Path::parent).and_then(Path::file_name);
        let sound = Sound {
            uid: String::new(),
            name,
            words: folder
                .map(|f| super::text_of(Some(f)))
                .into_iter()
                .collect(),
            file: self.file.map(Path::to_path_buf),
            key: key.map(|k| k.to_string_lossy().into_owned()),
        };
        self.sounds.push((sound, Vec::new()));
        Ok(())
    }

    fn add_plugin_id(&mut self, id: UniversalPluginId) {
        if id.abi != c"clap" {
            return;
        }
        if let Some((_, plugins)) = self.sounds.last_mut() {
            plugins.push(id.id.to_string_lossy().into_owned());
        }
    }

    fn set_soundpack_id(&mut self, _: &CStr) {}
    fn set_flags(&mut self, _: Flags) {}
    fn add_creator(&mut self, creator: &CStr) {
        self.word(creator);
    }
    fn set_description(&mut self, _: &CStr) {}
    fn set_timestamps(&mut self, _: Option<Timestamp>, _: Option<Timestamp>) {}
    fn add_feature(&mut self, feature: &CStr) {
        self.word(feature);
    }
    fn add_extra_info(&mut self, _: &CStr, _: &CStr) {}
}

/// The files with one of `endings` in a folder, in the order of their names.
/// A folder that a link leads to again is `seen` once.
fn files_in(
    at: &Path,
    endings: &[String],
    depth: usize,
    seen: &mut HashSet<PathBuf>,
    found: &mut Vec<PathBuf>,
) {
    if !at.is_dir() {
        found.push(at.to_path_buf());
        return;
    }
    if at.canonicalize().is_ok_and(|real| !seen.insert(real)) {
        return;
    }
    let entries = std::fs::read_dir(at).into_iter().flatten().flatten();
    let mut paths: Vec<PathBuf> = entries.map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        let ending = super::text_of(path.extension()).to_lowercase();
        if path.is_dir() {
            if depth < DEEPEST {
                files_in(&path, endings, depth + 1, seen, found);
            }
        } else if endings.iter().any(|e| e.is_empty() || *e == ending) {
            found.push(path);
        }
    }
}

/// The sounds the plugins in a `.clap` file say they have; none when they can
/// say nothing of it.
pub(crate) fn sounds(path: &Path) -> Result<Option<Vec<Sound>>, HostError> {
    // SAFETY: as for `probe`: a process of its own runs this.
    let entry = unsafe { PluginEntry::load(path) }.map_err(|e| HostError::Load {
        message: e.to_string(),
    })?;
    let mut sounds = Vec::new();
    let Some(factory) = entry.get_factory::<PresetDiscoveryFactory>() else {
        return Ok(None);
    };
    for provider in factory.provider_descriptors() {
        let Some(id) = provider.id() else { continue };
        let made = Provider::instantiate(Places::default(), &entry, id, &super::host_info());
        let Ok(mut provider) = made else { continue };
        let Places { endings, at } = std::mem::take(provider.indexer_mut());
        for at in at {
            let mut files = Vec::new();
            match &at {
                Some(at) => files_in(at, &endings, 0, &mut HashSet::new(), &mut files),
                None => {
                    let file = None;
                    let sounds = &mut sounds;
                    provider.get_metadata(Location::Plugin, &mut Reads { file, sounds });
                }
            }
            for file in files {
                let Ok(path) = CString::new(file.to_string_lossy().as_bytes()) else {
                    continue;
                };
                let mut reads = Reads {
                    file: Some(&file),
                    sounds: &mut sounds,
                };
                provider.get_metadata(Location::File { path: &path }, &mut reads);
            }
        }
    }
    sounds.retain(|(sound, _)| !sound.name.trim().is_empty());
    let each = |(sound, plugins): (Sound, Vec<String>)| {
        plugins.into_iter().map(move |uid| Sound {
            uid,
            ..sound.clone()
        })
    };
    Ok(Some(sounds.into_iter().flat_map(each).collect()))
}
