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
    let mut open = fs::OpenOptions::new();
    open.create(true).truncate(false).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    let file = open
        .open(&at)
        .map_err(|e| format!("cannot open the work folder's lock {}: {e}", at.display()))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(fs::TryLockError::WouldBlock) => Err(
            "an earlier run of this job is still ending, or another engine runs it: press again in a moment"
                .to_string(),
        ),
        Err(fs::TryLockError::Error(e)) => Err(format!(
            "cannot lock the work folder {}: {e}",
            at.display()
        )),
    }
}

/// A plan only looks. It never makes a folder.
pub(crate) fn exists(store: &Path, key: &[u8; 32]) -> bool {
    path(store, key, false).is_ok()
}

/// Called only once the result has been written.
pub(crate) fn finished(store: &Path, key: &[u8; 32]) {
    if let Ok(dir) = path(store, key, false) {
        let _ = fs::remove_dir_all(dir);
    }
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
        let old = match is_lock {
            false => folder(&dir, false, true).is_ok() && stale(&dir, now).unwrap_or(false),
            true => {
                fs::symlink_metadata(&dir).is_err()
                    && entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .is_ok_and(|date| now.duration_since(date).unwrap_or_default() > KEEP)
            }
        };
        if !old {
            continue;
        }
        let Ok(held) = lock(store, &key) else {
            continue;
        };
        match is_lock {
            false => {
                let _ = fs::remove_dir_all(dir);
            }
            true => {
                let _ = fs::remove_file(entry.path());
            }
        }
        drop(held);
    }
}
