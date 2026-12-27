//! The person's own folders of samples and songs, for the page's library.
//!
//! The person picks one in the system's folder dialog, and the page may from
//! then on list the sounds in it, read them, and put a new one into it. It
//! never names a folder itself, but for the one of the songs that Openjammer
//! keeps for the person ([`folder_songs`]): it says the id of one that was picked and a
//! path under it, and what that leads to must lie under the picked folder by
//! its real path, so neither `..` nor a link leads out of it. The picked
//! folders are kept in the app's own data ([`Kept`]).

use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

/// The endings the page can play (`SOUND_FILE` in `src/core/coreSamples.ts`).
const SOUNDS: [&str; 11] = [
    "wav", "mp3", "flac", "ogg", "oga", "opus", "m4a", "aac", "aif", "aiff", "caf",
];

/// A folder the person picked, as the page knows it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Picked {
    id: String,
    name: String,
}

/// A sound file under a picked folder.
#[derive(Debug, PartialEq, Serialize)]
pub struct Listed {
    /// Under the folder, with `/` on every system.
    path: String,
    size: u64,
    /// Milliseconds since 1970.
    modified: u64,
}

/// What the first line of [`folder_add`]'s bytes says.
#[derive(Deserialize)]
struct Added {
    id: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
struct KeptFolder {
    id: String,
    /// Its real path, without links.
    path: PathBuf,
}

/// The file the picked folders are kept in.
struct Kept(PathBuf);

impl Kept {
    fn of(app: &tauri::AppHandle) -> Result<Self, String> {
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
        Ok(Self(data.join("folders.json")))
    }

    /// The folders in it. A file that is missing or broken lets the page into none.
    fn folders(&self) -> Vec<KeptFolder> {
        let kept = std::fs::read(&self.0).unwrap_or_default();
        serde_json::from_slice(&kept).unwrap_or_default()
    }

    /// Let the page into `folder`. The same folder keeps its id.
    fn keep(&self, folder: &Path) -> Result<Picked, String> {
        let path = folder.canonicalize().map_err(|e| e.to_string())?;
        let name = path.file_name().map_or_else(
            || path.display().to_string(),
            |name| name.to_string_lossy().into_owned(),
        );
        let mut folders = self.folders();
        if let Some(known) = folders.iter().find(|known| known.path == path) {
            let id = known.id.clone();
            return Ok(Picked { id, name });
        }
        let id = uuid::Uuid::new_v4().to_string();
        folders.push(KeptFolder {
            id: id.clone(),
            path,
        });
        let json = serde_json::to_vec_pretty(&folders).map_err(|e| e.to_string())?;
        if let Some(data) = self.0.parent() {
            std::fs::create_dir_all(data).map_err(|e| e.to_string())?;
        }
        crate::fs::atomic_write_path(&self.0, &json).map_err(|e| e.to_string())?;
        Ok(Picked { id, name })
    }

    fn folder(&self, id: &str) -> Result<PathBuf, String> {
        self.folders()
            .into_iter()
            .find(|known| known.id == id)
            .map(|known| known.path)
            .ok_or_else(|| "this folder was not picked".to_string())
    }
}

pub(crate) fn is_sound(path: &Path) -> bool {
    path.extension()
        .and_then(|ending| ending.to_str())
        .is_some_and(|ending| SOUNDS.iter().any(|one| one.eq_ignore_ascii_case(ending)))
}

/// The sounds in `root` and in the folders under it. Links are not followed,
/// and what may not be read, or went meanwhile, is left out.
fn list(root: &Path) -> Result<Vec<Listed>, String> {
    let mut found = Vec::new();
    let top = std::fs::read_dir(root).map_err(|e| e.to_string())?;
    let mut folders = vec![(top, String::new())];
    while let Some((folder, under)) = folders.pop() {
        for entry in folder.flatten() {
            let name = entry.file_name();
            // The page could not say a name that is not text.
            let Some(name) = name.to_str() else { continue };
            // Hidden files, and what a Mac leaves in archives, are no sounds.
            if name.starts_with('.') || name == "__MACOSX" {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = format!("{under}{name}");
            if kind.is_dir() {
                if let Ok(inner) = std::fs::read_dir(entry.path()) {
                    folders.push((inner, format!("{path}/")));
                }
            } else if kind.is_file() && is_sound(Path::new(name)) {
                let Ok(about) = entry.metadata() else {
                    continue;
                };
                let modified = about
                    .modified()
                    .ok()
                    .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |since| since.as_millis() as u64);
                found.push(Listed {
                    path,
                    size: about.len(),
                    modified,
                });
            }
        }
    }
    Ok(found)
}

/// Where the sound `path` under `root` really is, when that is under `root`.
fn sound_in(root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    let plain = path
        .components()
        .all(|step| matches!(step, Component::Normal(_)));
    if !plain || !is_sound(path) {
        return Err("not a sound of this folder".to_string());
    }
    let real = root.join(path).canonicalize().map_err(|e| e.to_string())?;
    match real.starts_with(root) && real.is_file() {
        true => Ok(real),
        false => Err("not a sound of this folder".to_string()),
    }
}

/// The bytes of a sound from `from` up to `to`, or to its end.
fn read(root: &Path, path: &str, from: u64, to: u64) -> Result<Vec<u8>, String> {
    let said = |e: std::io::Error| e.to_string();
    let mut file = std::fs::File::open(sound_in(root, path)?).map_err(said)?;
    file.seek(SeekFrom::Start(from)).map_err(said)?;
    let mut bytes = Vec::new();
    file.take(to.saturating_sub(from))
        .read_to_end(&mut bytes)
        .map_err(said)?;
    Ok(bytes)
}

/// Put a new sound into `root` and answer its name: `Take.wav`, or
/// `Take 2.wav` when there is one. Nothing is written over.
fn add(root: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let path = Path::new(name);
    let mut steps = path.components();
    let one = matches!(
        (steps.next(), steps.next()),
        (Some(Component::Normal(_)), None)
    );
    let (Some(stem), Some(ending)) = (
        path.file_stem().and_then(|stem| stem.to_str()),
        path.extension().and_then(|ending| ending.to_str()),
    ) else {
        return Err("not a name for a sound".to_string());
    };
    if !one || !is_sound(path) {
        return Err("not a name for a sound".to_string());
    }
    let mut free = name.to_string();
    let mut n = 2;
    loop {
        let at = root.join(&free);
        // Making it takes the name, whoever else wants it.
        match std::fs::File::create_new(&at) {
            Ok(_) => {
                return match crate::fs::atomic_write_path(&at, bytes) {
                    Ok(()) => Ok(free),
                    Err(e) => {
                        let _ = std::fs::remove_file(&at);
                        Err(e.to_string())
                    }
                };
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                free = format!("{stem} {n}.{ending}");
                n += 1;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Do what waits for the disk away from the app's own thread.
async fn away<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// Have the person pick a folder. `null` when they did not.
#[tauri::command]
pub async fn folder_pick(app: tauri::AppHandle) -> Result<Option<Picked>, String> {
    let kept = Kept::of(&app)?;
    away(move || {
        let mut dialog = app.dialog().file().set_title("Add a folder of sounds");
        if let Ok(music) = app.path().audio_dir() {
            dialog = dialog.set_directory(music);
        }
        let picked = dialog
            .blocking_pick_folder()
            .and_then(|picked| picked.into_path().ok());
        picked.map(|folder| kept.keep(&folder)).transpose()
    })
    .await
}

/// The folder of the songs that Openjammer keeps for the person: `Songs` in
/// its own folder among their music. It is made when it is not there.
#[tauri::command]
pub async fn folder_songs(app: tauri::AppHandle) -> Result<Picked, String> {
    let kept = Kept::of(&app)?;
    // A Linux without `user-dirs.dirs` names no folder for music.
    let music = app
        .path()
        .audio_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Music")))
        .map_err(|e| e.to_string())?;
    away(move || {
        let songs = music.join("OpenJammer").join("Songs");
        std::fs::create_dir_all(&songs).map_err(|e| e.to_string())?;
        kept.keep(&songs)
    })
    .await
}

#[tauri::command]
pub async fn folder_list(app: tauri::AppHandle, id: String) -> Result<Vec<Listed>, String> {
    let kept = Kept::of(&app)?;
    away(move || list(&kept.folder(&id)?)).await
}

/// A part of a file, as its bytes.
#[tauri::command]
pub async fn folder_read(
    app: tauri::AppHandle,
    id: String,
    path: String,
    from: u64,
    to: u64,
) -> Result<tauri::ipc::Response, String> {
    let kept = Kept::of(&app)?;
    away(move || read(&kept.folder(&id)?, &path, from, to))
        .await
        .map(tauri::ipc::Response::new)
}

/// Tell the page when something changes in a folder
/// ([`crate::folder_watch`]), until it asks for no more.
#[tauri::command]
pub async fn folder_watch(app: tauri::AppHandle, id: String, on: bool) -> Result<(), String> {
    let kept = Kept::of(&app)?;
    away(move || {
        let watched = app.state::<crate::folder_watch::Watched>();
        if !on {
            watched.leave(&id);
            return Ok(());
        }
        let folder = kept.folder(&id)?;
        watched.watch(&app, id, &folder)
    })
    .await
}

/// What is found in a song by listening to it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Heard {
    seconds: f64,
    /// 0 when no beat was found.
    bpm: f64,
    /// Such as `Am` or `Db`.
    key: Option<&'static str>,
    /// Its small picture: the loudest of each of [`BARS`] parts, 255 at full
    /// scale.
    peaks: Vec<u8>,
}

/// How many parts the picture of a sound has (`shapeOf` in
/// `src/core/coreSamples.ts`).
const BARS: usize = 64;

/// The picture from the drawing the player makes: for each short moment the
/// peak of the lows, the mids and the highs.
fn peaks(bands: &[u8]) -> Vec<u8> {
    let moments = bands.len() / 3;
    (0..BARS.min(moments))
        .map(|bar| {
            let part = bar * moments / BARS.min(moments)..(bar + 1) * moments / BARS.min(moments);
            bands[part.start * 3..part.end * 3]
                .iter()
                .copied()
                .max()
                .unwrap_or(0)
        })
        .collect()
}

/// Do something long on a thread of its own that gives way to everything
/// else: a whole library is listened to while they play.
fn giving_way<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let thread = std::thread::Builder::new().name("listens to songs".into());
    let started = thread.spawn(move || {
        #[cfg(target_os = "linux")]
        // SAFETY: it takes three numbers. 0 is this thread, and no other.
        unsafe {
            libc::setpriority(libc::PRIO_PROCESS, 0, 19);
        }
        work()
    });
    started
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "this song cannot be listened to".to_string())?
}

/// Listen to a song of a folder, as its player will. `null` for one that the
/// player cannot read.
#[tauri::command]
pub async fn folder_hear(
    app: tauri::AppHandle,
    id: String,
    path: String,
) -> Result<Option<Heard>, String> {
    let kept = Kept::of(&app)?;
    away(move || {
        giving_way(move || {
            let song = read(&kept.folder(&id)?, &path, 0, u64::MAX)?;
            Ok(oj_player::find(song.into()).ok().map(|found| Heard {
                seconds: found.frames as f64 / f64::from(found.rate),
                bpm: found.grid.bpm,
                key: found.key,
                peaks: peaks(&found.bands),
            }))
        })
    })
    .await
}

/// Put a sound into a folder. It comes as one line of JSON ([`Added`]) and
/// after it the bytes as they are.
#[tauri::command]
pub async fn folder_add(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(sent) = request.body() else {
        return Err("a sound is sent as its bytes".to_string());
    };
    let sent = sent.clone();
    let kept = Kept::of(&app)?;
    away(move || {
        let line = sent
            .iter()
            .position(|byte| *byte == b'\n')
            .ok_or("a sound is sent after its name")?;
        let Added { id, name } =
            serde_json::from_slice(&sent[..line]).map_err(|e| e.to_string())?;
        add(&kept.folder(&id)?, &name, &sent[line + 1..])
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_picture_of_a_song_is_the_loudest_of_each_part() {
        assert!(peaks(&[]).is_empty());
        assert_eq!(peaks(&[1, 9, 3, 4, 5, 6]), [9, 6]);
        let mut long = vec![10; 64 * 5 * 3];
        long[64 * 5 * 3 - 1] = 200;
        let drawn = peaks(&long);
        assert_eq!((drawn.len(), drawn[0], drawn[63]), (64, 10, 200));
    }

    /// A folder of its own for one test, gone when the test is.
    struct Room(PathBuf);

    impl Room {
        fn new() -> Self {
            let at = std::env::temp_dir().join(format!("oj-folders-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&at).unwrap();
            Self(at.canonicalize().unwrap())
        }

        fn put(&self, path: &str, bytes: &[u8]) {
            let at = self.0.join(path);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(at, bytes).unwrap();
        }
    }

    impl Drop for Room {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_a_picked_folder_opens_and_it_keeps_its_id() {
        let room = Room::new();
        room.put("Samples/kick.wav", b"kick");
        let kept = Kept(room.0.join("data/folders.json"));
        assert!(kept.folder("made up").is_err());

        let picked = kept.keep(&room.0.join("Samples")).unwrap();
        assert_eq!(picked.name, "Samples");
        assert_eq!(kept.folder(&picked.id).unwrap(), room.0.join("Samples"));
        assert_eq!(kept.keep(&room.0.join("Samples/../Samples")), Ok(picked));
        assert!(kept.folder("made up").is_err());

        room.put("data/folders.json", b"broken");
        assert!(kept.folders().is_empty());
    }

    #[test]
    fn lists_the_sounds_of_all_folders_under_it() {
        let room = Room::new();
        for path in [
            "kick.WAV",
            "Loops/120/break.flac",
            "cover.jpg",
            ".hidden/old.wav",
            "Loops/._break.flac",
            "__MACOSX/kick.wav",
        ] {
            room.put(path, b"four");
        }
        let mut found = list(&room.0).unwrap();
        found.sort_by(|a, b| a.path.cmp(&b.path));
        let paths: Vec<_> = found.iter().map(|one| one.path.as_str()).collect();
        assert_eq!(paths, ["Loops/120/break.flac", "kick.WAV"]);
        assert_eq!(found[0].size, 4);
        assert!(found[0].modified > 1_600_000_000_000);
        assert!(list(&room.0.join("unplugged")).is_err());
    }

    #[test]
    fn reads_a_part_up_to_the_end() {
        let room = Room::new();
        room.put("Loops/break.wav", b"0123456789");
        assert_eq!(read(&room.0, "Loops/break.wav", 2, 5).unwrap(), b"234");
        assert_eq!(read(&room.0, "Loops/break.wav", 8, 50).unwrap(), b"89");
        assert_eq!(read(&room.0, "Loops/break.wav", 50, 60).unwrap(), b"");
        assert_eq!(read(&room.0, "Loops/break.wav", 5, 2).unwrap(), b"");
        assert!(read(&room.0, "gone.wav", 0, 5).is_err());
    }

    #[test]
    fn nothing_leads_out_of_the_folder() {
        let room = Room::new();
        room.put("mine/kick.wav", b"kick");
        room.put("mine/notes.txt", b"notes");
        room.put("other/secret.wav", b"secret");
        let mine = room.0.join("mine");
        let outside = room.0.join("other/secret.wav");
        for path in [
            "../other/secret.wav",
            "x/../../other/secret.wav",
            outside.to_str().unwrap(),
            "notes.txt",
            "",
        ] {
            assert!(read(&mine, path, 0, 9).is_err(), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_leads_nowhere() {
        use std::os::unix::fs::symlink;
        let room = Room::new();
        room.put("mine/kick.wav", b"kick");
        room.put("other/secret.wav", b"secret");
        let mine = room.0.join("mine");
        symlink(room.0.join("other"), mine.join("folder")).unwrap();
        symlink(room.0.join("other/secret.wav"), mine.join("file.wav")).unwrap();
        symlink(room.0.join("other/new.wav"), mine.join("new.wav")).unwrap();
        assert!(read(&mine, "folder/secret.wav", 0, 9).is_err());
        assert!(read(&mine, "file.wav", 0, 9).is_err());
        assert_eq!(list(&mine).unwrap().len(), 1);
        assert_eq!(add(&mine, "new.wav", b"take").unwrap(), "new 2.wav");
        assert!(!room.0.join("other/new.wav").exists());
    }

    #[test]
    fn a_new_sound_takes_a_free_name() {
        let room = Room::new();
        assert_eq!(add(&room.0, "Take.wav", b"one").unwrap(), "Take.wav");
        assert_eq!(add(&room.0, "Take.wav", b"two").unwrap(), "Take 2.wav");
        assert_eq!(std::fs::read(room.0.join("Take.wav")).unwrap(), b"one");
        assert_eq!(std::fs::read(room.0.join("Take 2.wav")).unwrap(), b"two");
        for name in ["../out.wav", "in/side.wav", "run.sh", ".wav", ""] {
            assert!(add(&room.0, name, b"no").is_err(), "{name}");
        }
    }
}
