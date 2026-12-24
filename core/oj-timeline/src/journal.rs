//! The journal of a take: what a recording puts down, on disk as it comes.
//!
//! The marks of a take are kept in memory until each pass ends and goes
//! into the song. So that an engine killed while it records loses nothing
//! it heard, each mark is also a line of the journal beside the song
//! (`<patch>.song.take`), written and flushed to the disk by a thread of
//! its own, so that the engine never waits for a disk. Once no pass is
//! being recorded and every pass is in the song, the journal is removed.
//! An engine that opens a patch and finds a journal makes the passes it
//! holds into the song ([`crate::take::recover`]) and removes it.
//!
//! The sound an `audio.recorder` records for a pass is kept the same way,
//! beside the journal in a file of its own ([`spill_file`]): its samples
//! as 32-bit floats, little end first, one per channel for each frame,
//! appended a few times a second by the same thread. Once the take is in
//! the song, the file goes.

use std::collections::BTreeMap;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};

/// How often a journal that could not be removed, or a file that could
/// not be flushed, is tried again while nothing else is sent.
const RETRY: std::time::Duration = std::time::Duration::from_millis(500);

/// Where the journal of the takes of the patch at `patch` is kept.
pub fn file(patch: &Path) -> PathBuf {
    let mut name = crate::song::file(patch).into_os_string();
    name.push(".take");
    PathBuf::from(name)
}

/// Where the sound of the pass `pass` recorded is kept while it records,
/// beside the journal `journal`.
pub fn spill_file(journal: &Path, pass: &str) -> PathBuf {
    let mut name = journal.as_os_str().to_owned();
    name.push(format!(".{pass}.f32"));
    PathBuf::from(name)
}

enum Message {
    /// Bytes to add to the end of a file of sound.
    Spill(PathBuf, Vec<u8>),
    /// A small file that says how things stand now, written whole.
    Put(PathBuf, String),
    /// A file of sound is no longer needed.
    Remove(PathBuf),
    /// Lines to add, flushed to the disk once written.
    Lines(Vec<String>),
    /// Every pass is in the song: the journal goes.
    Clear,
    /// Say when everything before is on the disk, or why it is not.
    Sync(mpsc::Sender<Result<(), String>>),
}

/// The thread that writes a journal.
pub struct Journal {
    file: PathBuf,
    tx: Option<Sender<Message>>,
    /// Problems the thread met, to say.
    problems: Option<Receiver<String>>,
    /// Whether lines were sent since the journal was last cleared.
    dirty: bool,
}

impl Journal {
    /// A journal kept in `file`. Its thread starts with the first line.
    pub fn new(file: PathBuf) -> Journal {
        Journal {
            file,
            tx: None,
            problems: None,
            dirty: false,
        }
    }

    /// Where it is kept.
    pub fn path(&self) -> &Path {
        &self.file
    }

    fn send(&mut self, message: Message) {
        if self.tx.is_none() {
            let (tx, rx) = mpsc::channel();
            let (say, problems) = mpsc::channel();
            let file = self.file.clone();
            let started = std::thread::Builder::new()
                .name("oj take journal".into())
                .spawn(move || write(&file, rx, say));
            match started {
                Ok(_) => {
                    self.tx = Some(tx);
                    self.problems = Some(problems);
                }
                Err(e) => {
                    let (say, problems) = mpsc::channel();
                    let _ = say.send(format!("cannot start the take journal's thread: {e}"));
                    self.problems = Some(problems);
                    return;
                }
            }
        }
        if let Some(tx) = &self.tx {
            let _ = tx.send(message);
        }
    }

    /// Add lines to it.
    pub fn write(&mut self, lines: Vec<String>) {
        if lines.is_empty() {
            return;
        }
        self.dirty = true;
        self.send(Message::Lines(lines));
    }

    /// Remove it, after what was written before: every pass it holds is in
    /// the song.
    pub fn clear(&mut self) {
        if self.dirty {
            self.dirty = false;
            self.send(Message::Clear);
        }
    }

    /// Add samples to the end of the file of sound `file`.
    pub fn spill(&mut self, file: PathBuf, samples: &[f32]) {
        if samples.is_empty() {
            return;
        }
        let bytes = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        self.send(Message::Spill(file, bytes));
    }

    /// Write `text` as the whole of the small file `file`, which says how
    /// things stand now. It is there whole or as it was before. One that
    /// cannot be written is left: the next one says it again.
    pub fn put(&mut self, file: PathBuf, text: String) {
        self.send(Message::Put(file, text));
    }

    /// Remove the file of sound `file`, after what was written before.
    pub fn remove(&mut self, file: PathBuf) {
        self.send(Message::Remove(file));
    }

    /// Wait until everything sent is on the disk: why it is not, when it
    /// could not be flushed or did not get there in five seconds, or when
    /// a file that was sent something could not be opened or written and
    /// has been neither cleared nor removed since.
    pub fn sync(&mut self) -> Result<(), String> {
        if self.tx.is_none() {
            return Ok(());
        }
        let (tx, rx) = mpsc::channel();
        self.send(Message::Sync(tx));
        match rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(done) => done,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(format!(
                "{}: the take journal did not reach the disk in five seconds",
                self.file.display()
            )),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(format!(
                "{}: the take journal's thread is gone",
                self.file.display()
            )),
        }
    }

    /// What went wrong since this was last asked.
    pub fn problems(&mut self) -> Vec<String> {
        self.problems
            .as_ref()
            .map(|rx| rx.try_iter().collect())
            .unwrap_or_default()
    }
}

/// The thread: write what comes, flush it to the disk, remove the file
/// when asked. A journal that cannot be written is said once, and the take
/// still goes into the song when it ends.
fn write(file: &Path, rx: Receiver<Message>, say: Sender<String>) {
    let mut open: Option<std::fs::File> = None;
    let mut failed = false;
    // The file of sound written last, kept open while it is written to.
    let mut spilling: Option<(PathBuf, std::fs::File)> = None;
    // Files that something sent to could not reach, and why: said once,
    // and answered to every sync until the file is cleared or removed,
    // so that nothing that was never written is said to be on the disk.
    let mut lost: BTreeMap<PathBuf, String> = BTreeMap::new();
    // Files written to and not flushed yet: tried again until they are.
    let mut unflushed: Vec<(PathBuf, std::fs::File)> = Vec::new();
    // Why the last flush failed, while one has.
    let mut unflushed_why: Option<String> = None;
    // A cleared journal that could not be removed: it holds only passes
    // in the song, so it is removed when it can be, and the next lines
    // start it again rather than follow those.
    let mut stale = false;
    loop {
        // While something is to be tried again, it is, even when nothing
        // more is sent.
        let first = if stale || !unflushed.is_empty() {
            match rx.recv_timeout(RETRY) {
                Ok(message) => Some(message),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match rx.recv() {
                Ok(message) => Some(message),
                Err(_) => break,
            }
        };
        // What waits behind it is written with it, and flushed once.
        let mut batch: Vec<Message> = first.into_iter().collect();
        batch.extend(rx.try_iter());
        let mut wrote = false;
        let mut waiting = Vec::new();
        for message in batch {
            match message {
                Message::Lines(lines) => {
                    if open.is_none() && !failed {
                        let mut options = std::fs::OpenOptions::new();
                        options.create(true);
                        if stale {
                            options.write(true).truncate(true);
                        } else {
                            options.read(true).append(true);
                        }
                        // A journal kept from an engine killed while it
                        // wrote a line ends in part of one: that part goes,
                        // so that the next line is not joined to it.
                        let opened = options
                            .open(file)
                            .and_then(|mut f| whole_lines(&mut f, !stale).map(|()| f));
                        match opened {
                            Ok(f) => {
                                stale = false;
                                open = Some(f)
                            }
                            Err(e) => {
                                failed = true;
                                let why = format!("{}: {e}", file.display());
                                let _ = say.send(why.clone());
                                lost.insert(file.to_path_buf(), why);
                            }
                        }
                    }
                    if failed {
                        // Lines that cannot follow what failed are lost too.
                        lost.entry(file.to_path_buf()).or_insert_with(|| {
                            format!("{}: lines were not written", file.display())
                        });
                    }
                    if let Some(f) = &mut open {
                        let mut text = lines.join("\n");
                        text.push('\n');
                        if let Err(e) = append(f, text.as_bytes()) {
                            // What part of the lines got there is taken
                            // back, and the journal opened again for the
                            // next ones, after its last whole line: they
                            // are never joined to a line cut short. What
                            // was lost is said until the journal is cleared.
                            open = None;
                            if !lost.contains_key(file) {
                                let why = format!("{}: {e}", file.display());
                                let _ = say.send(why.clone());
                                lost.insert(file.to_path_buf(), why);
                            }
                        }
                        wrote = true;
                    }
                }
                Message::Clear => {
                    open = None;
                    unflushed.retain(|(at, _)| at != file);
                    failed = false;
                    // What it lost is in the song.
                    lost.remove(file);
                    match std::fs::remove_file(file) {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                            if !stale {
                                let _ = say.send(format!("{}: {e}", file.display()));
                            }
                            stale = true;
                        }
                        _ => stale = false,
                    }
                }
                Message::Sync(done) => waiting.push(done),
                Message::Spill(path, bytes) => {
                    // A file of sound that lost samples is not added to
                    // again: what follows would not follow what it holds.
                    // What it holds up to there stays, to be recovered.
                    if lost.contains_key(&path) {
                        continue;
                    }
                    if spilling.as_ref().is_none_or(|(at, _)| *at != path) {
                        // The file left behind is flushed until it is.
                        if let Some(left) = spilling.take() {
                            if !unflushed.iter().any(|(at, _)| *at == left.0) {
                                unflushed.push(left);
                            }
                        }
                        let made = std::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&path);
                        match made {
                            Ok(f) => spilling = Some((path.clone(), f)),
                            Err(e) => {
                                if !lost.contains_key(&path) {
                                    let why = format!("{}: {e}", path.display());
                                    let _ = say.send(why.clone());
                                    lost.insert(path.clone(), why);
                                }
                            }
                        }
                    }
                    if let Some((at, f)) = spilling.as_mut().filter(|(at, _)| *at == path) {
                        if let Err(e) = append(f, &bytes) {
                            let why = format!("{}: {e}", at.display());
                            let _ = say.send(why.clone());
                            lost.insert(at.clone(), why);
                            // Kept to be flushed: what it holds is whole.
                            if let Some(left) = spilling.take() {
                                if !unflushed.iter().any(|(at, _)| *at == left.0) {
                                    unflushed.push(left);
                                }
                            }
                        }
                        wrote = true;
                    }
                }
                Message::Put(path, text) => {
                    let mut new = path.clone().into_os_string();
                    new.push(".new");
                    let new = PathBuf::from(new);
                    if std::fs::write(&new, text)
                        .and_then(|()| std::fs::rename(&new, &path))
                        .is_err()
                    {
                        let _ = std::fs::remove_file(&new);
                    }
                }
                Message::Remove(path) => {
                    if spilling.as_ref().is_some_and(|(at, _)| *at == path) {
                        spilling = None;
                    }
                    unflushed.retain(|(at, _)| *at != path);
                    // What it lost is in the song, or given up.
                    lost.remove(&path);
                    match std::fs::remove_file(&path) {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                            let _ = say.send(format!("{}: {e}", path.display()));
                        }
                        _ => {}
                    }
                }
            }
        }
        if wrote {
            let written = (open.as_ref().map(|f| (file, f)))
                .into_iter()
                .chain(spilling.as_ref().map(|(at, f)| (at.as_path(), f)));
            for (at, f) in written {
                if unflushed.iter().any(|(was, _)| was == at) {
                    continue;
                }
                if let Ok(f) = f.try_clone() {
                    unflushed.push((at.to_path_buf(), f));
                }
            }
        }
        // Flushed, or kept to be flushed again next time.
        let mut why = None;
        unflushed.retain(|(at, f)| match f.sync_data() {
            Ok(()) => false,
            Err(e) => {
                why = Some(format!("{}: {e}", at.display()));
                true
            }
        });
        if let Some(problem) = &why {
            if unflushed_why.is_none() {
                let _ = say.send(problem.clone());
            }
        }
        unflushed_why = why;
        // A journal that could not be removed is tried again.
        if stale && open.is_none() {
            match std::fs::remove_file(file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {}
                _ => stale = false,
            }
        }
        for done in waiting {
            let answer = match (&unflushed_why, lost.values().next(), stale) {
                (Some(why), _, _) | (None, Some(why), _) => Err(why.clone()),
                (None, None, true) => Err(format!(
                    "{}: holds only takes in the song, and could not be removed",
                    file.display()
                )),
                (None, None, false) => Ok(()),
            };
            let _ = done.send(answer);
        }
    }
}

/// Add `bytes` to the end of `f`, or, when that fails, leave none of them
/// there: a write cut short (a disk that filled) is taken back, so that the
/// file ends where its last whole write did.
fn append(f: &mut std::fs::File, bytes: &[u8]) -> std::io::Result<()> {
    let before = f.metadata()?.len();
    f.write_all(bytes).inspect_err(|_| {
        let _ = f.set_len(before);
    })
}

/// Add `lines` to the journal `file` that is there, at once and not by
/// the thread of a [`Journal`]: after its last whole line, flushed to the
/// disk.
pub fn add(file: &Path, lines: &[String]) -> std::io::Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    let mut f = std::fs::OpenOptions::new()
        .read(true)
        .append(true)
        .open(file)?;
    whole_lines(&mut f, true)?;
    let mut text = lines.join("\n");
    text.push('\n');
    f.write_all(text.as_bytes())?;
    f.sync_data()
}

/// Cut a journal opened to be added to back to its last whole line, when
/// `kept` (it was not just emptied): a line cut short by an engine that was
/// killed while it wrote is not finished by the lines that come next.
fn whole_lines(f: &mut std::fs::File, kept: bool) -> std::io::Result<()> {
    if !kept {
        return Ok(());
    }
    let mut bytes = Vec::new();
    f.seek(std::io::SeekFrom::Start(0))?;
    f.read_to_end(&mut bytes)?;
    let whole = bytes
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(0, |at| at + 1);
    if whole < bytes.len() {
        f.set_len(whole as u64)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_reach_the_disk_and_a_clear_removes_the_file() {
        let dir = std::env::temp_dir().join(format!("oj-journal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let patch = dir.join("set.oj");
        let at = file(&patch);
        assert_eq!(at, dir.join("set.oj.song.take"));
        let mut journal = Journal::new(at.clone());
        journal.write(vec!["begin t a-1 0".into(), "on t 0.5 60 1".into()]);
        journal.write(vec!["end t 1".into()]);
        journal.sync().unwrap();
        let text = std::fs::read_to_string(&at).unwrap();
        assert_eq!(text, "begin t a-1 0\non t 0.5 60 1\nend t 1\n");
        journal.clear();
        journal.sync().unwrap();
        assert!(!at.exists());
        // Written again after a clear, it starts a new file.
        journal.write(vec!["begin t a-2 4".into()]);
        journal.sync().unwrap();
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "begin t a-2 4\n");
        assert!(journal.problems().is_empty());
        // Sound is appended to a file of its own, and removed when asked.
        let sound = spill_file(&at, "a-2");
        assert_eq!(sound, dir.join("set.oj.song.take.a-2.f32"));
        journal.spill(sound.clone(), &[0.5, -0.25]);
        journal.spill(sound.clone(), &[1.0]);
        journal.sync().unwrap();
        let bytes = std::fs::read(&sound).unwrap();
        let floats: Vec<f32> = bytes
            .chunks(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(floats, [0.5, -0.25, 1.0]);
        journal.remove(sound.clone());
        journal.sync().unwrap();
        assert!(!sound.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_journal_that_could_not_be_removed_is_said_and_not_followed() {
        let dir = std::env::temp_dir().join(format!("oj-journal-stale-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = dir.join("set.oj.song.take");
        // A folder where the journal goes: it can be neither written nor
        // removed as a file.
        std::fs::create_dir_all(&at).unwrap();
        let mut journal = Journal::new(at.clone());
        journal.write(vec!["begin t a-1 0".into()]);
        journal.clear();
        assert!(journal.sync().is_err());
        assert!(!journal.problems().is_empty());
        // Once it can be, it is removed, though nothing more is sent.
        std::fs::remove_dir(&at).unwrap();
        std::fs::write(&at, "begin t a-1 0\n").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while at.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(!at.exists(), "a journal of takes in the song stays");
        // What stands there later holds only takes in the song: the next
        // lines start the journal again.
        std::fs::create_dir_all(&at).unwrap();
        journal.write(vec!["begin t a-1 4".into()]);
        journal.clear();
        assert!(journal.sync().is_err());
        std::fs::remove_dir(&at).unwrap();
        std::fs::write(&at, "begin t a-1 0\n").unwrap();
        journal.write(vec!["begin t a-2 4".into()]);
        journal.sync().unwrap();
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "begin t a-2 4\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_line_a_killed_engine_left_cut_short_goes_before_the_next_is_added() {
        let dir = std::env::temp_dir().join(format!("oj-journal-torn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = dir.join("set.oj.song.take");
        // Kept from an engine killed in the middle of `end bass 12`.
        std::fs::write(&at, "begin bass a-1 0\non bass 0.5 60 1\nend bass 1").unwrap();
        let mut journal = Journal::new(at.clone());
        journal.write(vec!["begin keys b-1 8".into()]);
        journal.sync().unwrap();
        assert_eq!(
            std::fs::read_to_string(&at).unwrap(),
            "begin bass a-1 0\non bass 0.5 60 1\nbegin keys b-1 8\n"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_could_not_be_written_is_not_said_to_be_on_the_disk() {
        let dir = std::env::temp_dir().join(format!("oj-journal-lost-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = dir.join("set.oj.song.take");
        let sound = spill_file(&at, "a-1");
        // A folder where the sound goes: it cannot be opened as a file.
        std::fs::create_dir_all(&sound).unwrap();
        let mut journal = Journal::new(at.clone());
        journal.write(vec!["begin t a-1 0".into()]);
        journal.spill(sound.clone(), &[0.5]);
        assert!(
            journal.sync().is_err(),
            "a sound never written is on the disk"
        );
        assert!(!journal.problems().is_empty());
        // Still not, while nothing more is sent.
        assert!(journal.sync().is_err());
        // Once the pass is in the song, its sound is no longer needed.
        std::fs::remove_dir(&sound).unwrap();
        journal.remove(sound.clone());
        journal.sync().unwrap();
        // Lines the journal could not take are not on the disk either.
        journal.clear();
        journal.sync().unwrap();
        std::fs::create_dir_all(&at).unwrap();
        journal.write(vec!["begin t a-2 4".into()]);
        assert!(
            journal.sync().is_err(),
            "lines never written are on the disk"
        );
        std::fs::remove_dir(&at).unwrap();
        journal.clear();
        journal.sync().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
