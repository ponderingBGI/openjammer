//! Hears what changes in the picked folders while the app runs, so that a new
//! song is on the page's shelf without anyone looking for it.
//!
//! The system says what changes ([`notify`]). Many changes that come together,
//! such as those of a file being copied, are told to the page as one:
//! [`CHANGED`] with the id of the folder. The page then lists it again.
//!
//! A folder that cannot be watched, on a server or on a system that watches no
//! more of them, is looked through when the page comes to the front.

use std::collections::BTreeMap;
use std::path::{Component, Path};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::Emitter;

use crate::folders::is_sound;

/// Told to the page with the id of a folder in which something changed.
const CHANGED: &str = "folder-changed";
/// Changes that come within this are told as one.
const TOGETHER: Duration = Duration::from_millis(250);

/// The folders being watched, by their id.
#[derive(Default)]
pub struct Watched(Mutex<BTreeMap<String, RecommendedWatcher>>);

impl Watched {
    /// Watch `folder` until the app ends, once however often it is asked for.
    pub fn watch(&self, app: &tauri::AppHandle, id: String, folder: &Path) -> Result<(), String> {
        let mut watched = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if watched.contains_key(&id) {
            return Ok(());
        }
        let (app, told) = (app.clone(), id.clone());
        let watcher = watch(folder, move || {
            let _ = app.emit(CHANGED, &told);
        })?;
        watched.insert(id, watcher);
        Ok(())
    }

    /// Watch a folder no longer.
    pub fn leave(&self, id: &str) {
        let mut watched = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        watched.remove(id);
    }
}

/// Call `changed` after things changed in `folder` or in a folder under it,
/// for as long as the watcher is kept.
fn watch(folder: &Path, changed: impl Fn() + Send + 'static) -> Result<RecommendedWatcher, String> {
    let said = |e: notify::Error| e.to_string();
    let (tell, heard): (Sender<()>, Receiver<()>) = channel();
    let root = folder.to_path_buf();
    // What went wrong may have hidden a change.
    let hear = move |event: notify::Result<Event>| {
        if event.map_or(true, |event| is_news(&root, &event)) {
            let _ = tell.send(());
        }
    };
    // The list does not follow links either.
    let config = Config::default().with_follow_symlinks(false);
    let mut watcher = RecommendedWatcher::new(hear, config).map_err(said)?;
    watcher
        .watch(folder, RecursiveMode::Recursive)
        .map_err(said)?;
    // It ends when the watcher is let go: nobody can tell it anything then.
    std::thread::Builder::new()
        .name("folder watch".into())
        .spawn(move || {
            while heard.recv().is_ok() {
                std::thread::sleep(TOGETHER);
                while heard.try_recv().is_ok() {}
                changed();
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(watcher)
}

/// Whether the list of `root` may be another one after this. Anything else
/// that is written there, by this app too, is no news.
fn is_news(root: &Path, event: &Event) -> bool {
    if event.need_rescan() || event.paths.is_empty() {
        return !matches!(event.kind, EventKind::Access(_));
    }
    // Something was only read, or came, went or has another name.
    let (read, there) = match event.kind {
        EventKind::Access(_) => (true, false),
        EventKind::Modify(ModifyKind::Name(_)) => (false, true),
        EventKind::Modify(_) => (false, false),
        _ => (false, true),
    };
    !read
        && event.paths.iter().any(|path| {
            // A folder with sounds in it may have come or gone. One that is gone cannot be asked what it was.
            !is_hidden(root, path)
                && (is_sound(path) || (there && (path.is_dir() || !path.exists())))
        })
}

/// The list leaves out what is hidden, and all that lies in it ([`crate::folders`]).
fn is_hidden(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).unwrap_or(path).components().any(
        |part| matches!(part, Component::Normal(name) if name.to_string_lossy().starts_with('.')),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_file_is_told_also_in_a_folder_made_later() {
        let root = std::env::temp_dir().join(format!("oj-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let (tell, told) = channel();
        let watcher = watch(&root.canonicalize().unwrap(), move || {
            let _ = tell.send(());
        })
        .unwrap();
        let soon = Duration::from_secs(10);

        std::fs::write(root.join("one.wav"), [0; 9]).unwrap();
        told.recv_timeout(soon).unwrap();

        std::fs::create_dir(root.join("album")).unwrap();
        told.recv_timeout(soon).unwrap();
        std::fs::write(root.join("album/two.wav"), [0; 9]).unwrap();
        told.recv_timeout(soon).unwrap();

        // Read, or hidden: no news.
        while told.recv_timeout(Duration::from_secs(1)).is_ok() {}
        std::fs::read(root.join("one.wav")).unwrap();
        std::fs::write(root.join(".part"), [0; 9]).unwrap();
        std::fs::create_dir_all(root.join(".app/data")).unwrap();
        std::fs::write(root.join(".app/data/three.wav"), [0; 9]).unwrap();
        std::fs::write(root.join("cover.jpg"), [0; 9]).unwrap();
        assert!(told.recv_timeout(Duration::from_secs(1)).is_err());

        drop(watcher);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
