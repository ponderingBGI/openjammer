//! A worker's unfinished work, under the same key as its result. Only the
//! folder for this one key is opened to the worker.

use crate::hash;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const KEEP: Duration = Duration::from_secs(14 * 24 * 60 * 60);

/// Look at one component at a time. Creating all the parents in one go
/// would follow a link at the store, at `work`, or on the way to either.
fn folder(path: &Path, create: bool, private: bool) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
            match super::private_folder().create(path) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
            fs::symlink_metadata(path)?
        }
        result => result?,
    };
    if !meta.is_dir() {
        return Err(io::Error::other(format!(
            "{} is a link or a file, not a folder of its own",
            path.display()
        )));
    }
    if private {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            if meta.uid() != rustix::process::getuid().as_raw() {
                return Err(io::Error::other(format!(
                    "{} is not this user's folder",
                    path.display()
                )));
            }
            if create && meta.mode() & 0o777 != 0o700 {
                fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
            }
        }
    }
    Ok(())
}

/// The store is the person's own folder: a link on the way to it (a home
/// folder on another disk, `/tmp` on macOS) is theirs and is followed. Only
/// `work` and the folders in it are this engine's, and a link there is refused.
fn root(store: &Path, create: bool) -> io::Result<PathBuf> {
    if create {
        fs::create_dir_all(store)?;
    }
    let root = fs::canonicalize(store)?.join("work");
    folder(&root, create, true)?;
    Ok(root)
}

fn path(store: &Path, key: &[u8; 32], create: bool) -> io::Result<PathBuf> {
    let path = root(store, create)?.join(hash::hex(key));
    folder(&path, create, true)?;
    Ok(path)
}

/// The absolute UTF-8 path for both the confinement rule and the request.
pub(super) fn prepare(store: &Path, key: &[u8; 32]) -> Result<String, String> {
    path(store, key, true)
        .map_err(|e| format!("cannot open the work folder in {}: {e}", store.display()))?
        .into_os_string()
        .into_string()
        .map_err(|_| "the work folder's path is not UTF-8".to_string())
}

/// One program at a time works in a key's folder. The lock lies beside the
/// folder, where the worker cannot reach it, and is held until the program
/// that had it, and everything it started, has ended: a worker that saves
/// on its way out never writes over the next one's checkpoint. Another
/// engine with the same store is held off the same way.
pub(super) fn lock(store: &Path, key: &[u8; 32]) -> Result<fs::File, String> {
    let at = root(store, true)
        .map_err(|e| format!("cannot open the work folder in {}: {e}", store.display()))?
        .join(format!("{}.lock", hash::hex(key)));
    // The sweep may remove an old lock between our open and our lock: the
    // file we hold must still be the one at its name, or another engine
    // could lock a new file there at the same time. Then open it again.
    for _ in 0..3 {
        let file = open_lock(&at)?;
        match file.try_lock() {
            Ok(()) if still_at(&file, &at) => return Ok(file),
            Ok(()) => continue,
            Err(fs::TryLockError::WouldBlock) => return Err(
                "an earlier run of this job is still ending, or another engine runs it: press again in a moment"
                    .to_string(),
            ),
            Err(fs::TryLockError::Error(e)) => {
                return Err(format!("cannot lock the work folder {}: {e}", at.display()))
            }
        }
    }
    Err(format!(
        "cannot lock the work folder {}: its lock keeps being replaced",
        at.display()
    ))
}

fn open_lock(at: &Path) -> Result<fs::File, String> {
    let mut open = fs::OpenOptions::new();
    open.create(true).truncate(false).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    open.open(at)
        .map_err(|e| format!("cannot open the work folder's lock {}: {e}", at.display()))
}

/// Whether the open `file` is still the file named `at`. Elsewhere than
/// Unix an open file cannot be removed, so it always is.
fn still_at(file: &fs::File, at: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (file.metadata(), fs::symlink_metadata(at)) {
            (Ok(held), Ok(named)) => held.dev() == named.dev() && held.ino() == named.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (file, at);
        true
    }
}

/// A plan only looks. It never makes a folder.
pub(crate) fn exists(store: &Path, key: &[u8; 32]) -> bool {
    path(store, key, false).is_ok()
}

/// Called only once the result has been written.
/// Takes the key's lock first, so work another engine has taken up since
/// is never removed. The program that made the result may still be
/// ending and hold it: this runs beside the engine, so it waits for that,
/// a little longer than an ending worker is given. Work it cannot claim is
/// left for the age sweep.
pub(crate) fn finished(store: &Path, key: &[u8; 32]) {
    if path(store, key, false).is_err() {
        return;
    }
    let until = std::time::Instant::now() + Duration::from_secs(10);
    let held = loop {
        match lock(store, key) {
            Ok(held) => break held,
            Err(_) if std::time::Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(_) => return,
        }
    };
    if let Ok(dir) = path(store, key, false) {
        let _ = fs::remove_dir_all(dir);
    }
    drop(held);
}

/// Writing a checkpoint in place leaves its folder's date alone. Look at
/// every entry too, including inside folders, without following links.
/// When a date cannot be checked, leave the work alone.
fn stale(dir: &Path, now: SystemTime) -> io::Result<bool> {
    let old = |date| now.duration_since(date).unwrap_or_default() > KEEP;
    if !old(fs::symlink_metadata(dir)?.modified()?) {
        return Ok(false);
    }
    let mut todo = vec![dir.to_path_buf()];
    while let Some(path) = todo.pop() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            if !old(meta.modified()?) {
                return Ok(false);
            }
            if meta.is_dir() {
                todo.push(entry.path());
            }
        }
    }
    Ok(true)
}

/// Once at engine start, before any worker can pick up old work. Work
/// another engine holds is left alone, and so is its lock. A lock whose
/// folder is gone is removed with the same age rule.
pub(super) fn sweep(store: &Path) {
    let Ok(entries) = root(store, false).and_then(fs::read_dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let (hex, is_lock) = match name.strip_suffix(".lock") {
            Some(hex) => (hex, true),
            None => (name, false),
        };
        let Some(key) = hash::parse_hex(hex) else {
            continue;
        };
        let dir = entry.path().with_file_name(hex);
        let old = || match is_lock {
            false => folder(&dir, false, true).is_ok() && stale(&dir, now).unwrap_or(false),
            true => {
                fs::symlink_metadata(&dir).is_err()
                    && entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .is_ok_and(|date| now.duration_since(date).unwrap_or_default() > KEEP)
            }
        };
        // Looked at once to leave young work alone without taking its lock,
        // and again under the lock: another engine may have taken it up.
        if !old() {
            continue;
        }
        let Ok(held) = lock(store, &key) else {
            continue;
        };
        if old() {
            match is_lock {
                false => {
                    let _ = fs::remove_dir_all(&dir);
                }
                true => {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        drop(held);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// An engine that opened a lock just before the sweep removed it, and
    /// locks it after, holds a file no one else can see: it must not count.
    #[test]
    fn a_lock_removed_between_open_and_lock_is_not_held() {
        let dir = std::env::temp_dir().join(format!("oj-work-lock-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let at = dir.join("a.lock");
        let early = open_lock(&at).unwrap();
        fs::remove_file(&at).unwrap();
        let fresh = open_lock(&at).unwrap();
        fresh.try_lock().unwrap();
        early.try_lock().unwrap();
        assert!(!still_at(&early, &at));
        assert!(still_at(&fresh, &at));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The program that made a result can still be ending when the result
    /// is kept: its work is removed once that program lets go, not before.
    #[test]
    fn finished_work_waits_for_its_owner_to_let_go() {
        let store = std::env::temp_dir().join(format!("oj-work-done-{}", std::process::id()));
        let _ = fs::remove_dir_all(&store);
        let key = [7; 32];
        let dir = PathBuf::from(prepare(&store, &key).unwrap());
        fs::write(dir.join("step"), "4").unwrap();
        let owner = lock(&store, &key).unwrap();
        let cleaning = {
            let store = store.clone();
            std::thread::spawn(move || finished(&store, &key))
        };
        std::thread::sleep(Duration::from_millis(300));
        assert!(dir.join("step").is_file());
        drop(owner);
        cleaning.join().unwrap();
        assert!(!dir.exists());
        let _ = fs::remove_dir_all(&store);
    }
}
