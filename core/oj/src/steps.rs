//! The steps a project came by: every edit a person made, in order, in
//! `<patch>.steps`, so that any earlier moment can be looked at, gone back to
//! and changed.
//!
//! The page writes them and reads them (`src/steps` says what a line holds:
//! one JSON object); the engine keeps the file. It is only ever added to:
//! nothing here rewrites or removes a line, whatever happens to the patch. A
//! line cut short by a crash is ended, and whoever reads it leaves it out.
//!
//! One client at a time writes (it holds the pen, see `serve.rs`), or two
//! pages on one engine would each write down the same edit.

use std::collections::BTreeSet;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// About how many bytes of lines one answer holds: the engine's thread reads
/// them between two blocks of sound.
const PIECE: u64 = 128 << 10;

/// The longest line that is kept, so that every piece ends within it.
pub const LONGEST: usize = 64 << 10;

/// Where the steps of a patch are: beside it, with `.steps` added.
pub fn file(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".steps");
    PathBuf::from(name)
}

/// Open the file for reading, or None when there is none. A link, or anything
/// else that is no file, is neither read nor written: a project may have come
/// from someone else.
fn open(file: &Path) -> Result<Option<std::fs::File>, String> {
    let fail = |e: std::io::Error| format!("{}: {e}", file.display());
    match std::fs::symlink_metadata(file) {
        Ok(found) if found.is_file() => std::fs::File::open(file).map(Some).map_err(fail),
        Ok(_) => Err(format!("{}: not a file", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(fail(e)),
    }
}

/// The whole lines from byte `from` on, about [`PIECE`] of them, and the byte
/// the next ones begin at: None at the end. What a write cut short left at
/// the end, a line with no end, is not among them.
pub fn read(patch: &Path, from: u64) -> Result<(Vec<String>, Option<u64>), String> {
    let path = file(patch);
    let Some(mut file) = open(&path)? else {
        return Ok((Vec::new(), None));
    };
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(from))
        .and_then(|_| {
            file.take(PIECE + LONGEST as u64 + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(|e| format!("{}: {e}", path.display()))?;
    let whole = bytes.len() as u64 <= PIECE;
    let most = bytes.len().min(PIECE as usize);
    // Past what one answer holds, up to the end of the line that is under way.
    let end = match whole {
        true => bytes.iter().rposition(|b| *b == b'\n').map(|at| at + 1),
        false => (bytes[most..].iter().position(|b| *b == b'\n'))
            .map(|at| most + at + 1)
            // Written by something else, with no end in reach: not read further.
            .or_else(|| bytes.iter().rposition(|b| *b == b'\n').map(|at| at + 1)),
    }
    .unwrap_or(0);
    let lines = String::from_utf8_lossy(&bytes[..end])
        .lines()
        .filter(|line| line.starts_with('{'))
        .map(str::to_string)
        .collect();
    Ok((lines, (!whole && end > 0).then_some(from + end as u64)))
}

/// Add one line at the end.
pub fn add(patch: &Path, line: &str) -> Result<(), String> {
    if !line.starts_with('{') || line.contains(['\n', '\r']) {
        return Err("a step is one line, a JSON object".to_string());
    }
    if line.len() > LONGEST {
        return Err(format!("a step is at most {LONGEST} bytes in one line"));
    }
    let path = file(patch);
    let fail = |e: std::io::Error| format!("{}: {e}", path.display());
    let cut_short = match open(&path)? {
        None => false,
        Some(mut file) => {
            let mut last = *b"\n";
            if file.metadata().map_err(fail)?.len() > 0 {
                file.seek(SeekFrom::End(-1))
                    .and_then(|_| file.read_exact(&mut last))
                    .map_err(fail)?;
            }
            last != *b"\n"
        }
    };
    let text = format!("{}{line}\n", if cut_short { "\n" } else { "" });
    (std::fs::OpenOptions::new().append(true).create(true))
        .open(&path)
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .map_err(fail)
}

/// Every hash of stored bytes the steps name: an earlier moment plays them.
pub fn blobs(patch: &Path) -> Result<BTreeSet<[u8; 32]>, String> {
    let path = file(patch);
    let Some(mut file) = open(&path)? else {
        return Ok(BTreeSet::new());
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    const NAMED: &[u8] = b"blob:";
    let hashes = (bytes.windows(NAMED.len() + 64))
        .filter(|window| window.starts_with(NAMED))
        .filter_map(|window| std::str::from_utf8(&window[NAMED.len()..]).ok())
        .filter_map(crate::hash::parse_hex);
    Ok(hashes.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oj-steps-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("song.oj")
    }

    #[test]
    fn lines_come_back_in_order_and_one_cut_short_is_left_out() {
        let patch = patch("order");
        assert_eq!(read(&patch, 0), Ok((vec![], None)));
        add(&patch, "{\"a\":1}").unwrap();
        // A crash in the middle of a write.
        let half = std::fs::read_to_string(file(&patch)).unwrap() + "{\"b\":";
        std::fs::write(file(&patch), half).unwrap();
        assert_eq!(read(&patch, 0).unwrap().0, ["{\"a\":1}"]);
        // What comes after it is a line of its own.
        add(&patch, "{\"c\":3}").unwrap();
        assert_eq!(
            read(&patch, 0).unwrap().0,
            ["{\"a\":1}", "{\"b\":", "{\"c\":3}"]
        );
        assert!(add(&patch, "no").is_err());
        assert!(add(&patch, &format!("{{{}", "x".repeat(LONGEST))).is_err());
        let _ = std::fs::remove_dir_all(patch.parent().unwrap());
    }

    #[test]
    fn a_long_file_is_read_in_pieces_and_nothing_is_missed() {
        let patch = patch("pieces");
        let lines: Vec<String> = (0..700)
            .map(|n| format!("{{\"n\":{n},\"x\":\"{}\"}}", "é".repeat(n % 400)))
            .chain([format!("{{\"{}\"}}", "y".repeat(LONGEST - 4))])
            .collect();
        std::fs::write(file(&patch), lines.join("\n") + "\n").unwrap();
        let (mut found, mut from, mut pieces) = (Vec::new(), Some(0), 0);
        while let Some(at) = from {
            let (some, next) = read(&patch, at).unwrap();
            found.extend(some);
            from = next;
            pieces += 1;
        }
        assert_eq!(found, lines);
        assert!(pieces > 1);
        let _ = std::fs::remove_dir_all(patch.parent().unwrap());
    }

    #[test]
    fn what_the_steps_name_is_found() {
        let patch = patch("blobs");
        let hash = "0a".repeat(32);
        add(
            &patch,
            &format!("{{\"lines\":[\"set s.sample blob:{hash}:kick.wav\"]}}"),
        )
        .unwrap();
        assert_eq!(
            blobs(&patch).unwrap(),
            BTreeSet::from([crate::hash::parse_hex(&hash).unwrap()])
        );
        let _ = std::fs::remove_dir_all(patch.parent().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_neither_read_nor_written() {
        let patch = patch("link");
        let other = patch.with_file_name("private");
        std::fs::write(&other, "{\"mine\":1}\n").unwrap();
        std::os::unix::fs::symlink(&other, file(&patch)).unwrap();
        assert!(read(&patch, 0).is_err());
        assert!(add(&patch, "{\"a\":1}").is_err());
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "{\"mine\":1}\n");
        let _ = std::fs::remove_dir_all(patch.parent().unwrap());
    }
}
