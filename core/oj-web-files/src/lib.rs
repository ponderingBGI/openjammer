//! Reads sound files for a page.
//!
//! A page's engine (`oj-web`) plays sounds that are given to it decoded: it
//! never reads a file, so it does not hold what reads one, which is as large
//! as a third of it. This module does, for the page's workers. The page plays
//! before it is here.
//!
//! It is spoken to as the engine is: a request is written where
//! [`oj_request`] says, [`oj_say`] answers it, and the answer is at
//! [`oj_answer`], its last line `ok`, or `why ...` lines and `refused`.
//!
//! | Request | Answer |
//! | --- | --- |
//! | `sound <hash>` with a sound file's bytes as its body | `sound <hash> frames=<n> rate=<n> channels=<n> peaks="<picture>"`, and at [`oj_bytes`] the samples decoded, for each frame one `f32` per channel, at most two channels, then the frames its strong attacks begin on, a `u32` each |
//! | `read` with any sound file as its body | `read <rate> <channels>`, and at [`oj_bytes`] its samples, an `f32` each: all of the first channel, then all of the second |
//! | `wave <hash>` with a song's file as its body | `wave <hash> <rate> <channels> <frames>`: it is read from now on, a part for each `wave next` |
//! | `wave next` | `part`, with its samples at [`oj_bytes`]; after the last what was found in the song, as `oj serve` answers a `wave`, and the frames its attacks begin on at [`oj_bytes`] |

use oj_core::Const;
use std::cell::RefCell;

type Answer = Result<Vec<String>, Vec<String>>;

/// What reads files: one song at a time, and any sound in between.
#[derive(Default)]
pub struct Files {
    /// The song being read, and the hash of its file.
    reading: Option<([u8; 32], oj_player::Reading)>,
    /// The samples the last request left, at [`oj_bytes`].
    bytes: Vec<u8>,
}

/// The hash `hex` says, once `bytes` are the ones it names.
fn named(hex: &str, bytes: &[u8]) -> Result<[u8; 32], Vec<String>> {
    let hash = oj_core::hash::parse_hex(hex)
        .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
    if oj_core::hash::of(bytes) != hash {
        return Err(vec![format!("the bytes are not the ones blob {hex} names")]);
    }
    Ok(hash)
}

impl Files {
    /// Answer one request, whose body is bytes.
    pub fn say(&mut self, head: &str, body: &[u8]) -> String {
        self.bytes.clear();
        let words: Vec<&str> = head.split_whitespace().collect();
        let answer = match words[..] {
            ["sound", hex] => self.sound(hex, body),
            ["read"] => self.read(body),
            ["wave", "next"] => self.next(),
            ["wave", hex] => self.wave(hex, body),
            _ => Err(vec![
                "expected: sound <hash>, read, wave <hash> or wave next".to_string(),
            ]),
        };
        match answer {
            Ok(lines) => lines.join("\n") + "\nok",
            Err(why) => format!("why {}\nrefused", why.join("\nwhy ")),
        }
    }

    /// The samples the last request left.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    fn sound(&mut self, hex: &str, bytes: &[u8]) -> Answer {
        let hash = named(hex, bytes)?;
        let sound = oj_timeline::host::decode(bytes)
            .map_err(|why| vec![format!("blob {hex} is no sound the song plays: {why}")])?;
        let kept = oj_timeline::host::kept_of(hash, "", &sound);
        let samples = sound.samples.iter().flat_map(|s| s.to_le_bytes());
        let attacks = sound.attacks.iter().flat_map(|a| a.to_le_bytes());
        self.bytes = samples.chain(attacks).collect();
        Ok(vec![format!(
            "sound {hex} frames={} rate={} channels={} peaks={}",
            kept.frames,
            kept.rate,
            sound.channels,
            Const::Text(kept.peaks)
        )])
    }

    fn read(&mut self, bytes: &[u8]) -> Answer {
        let sound = oj_sound::decode(bytes, 2).map_err(|why| vec![why])?;
        let side = |n: usize| sound.samples.iter().skip(n).step_by(sound.channels);
        let samples = (0..sound.channels).flat_map(side);
        self.bytes = samples.flat_map(|s| s.to_le_bytes()).collect();
        Ok(vec![format!("read {} {}", sound.rate, sound.channels)])
    }

    fn wave(&mut self, hex: &str, bytes: &[u8]) -> Answer {
        self.reading = None;
        let hash = named(hex, bytes)?;
        let reading = oj_player::Reading::open(bytes.into()).map_err(|why| vec![why])?;
        let head = reading.head();
        self.reading = Some((hash, reading));
        Ok(vec![format!(
            "wave {hex} {} {} {}",
            head.rate, head.channels, head.frames
        )])
    }

    fn next(&mut self) -> Answer {
        let Some((hash, mut reading)) = self.reading.take() else {
            return Err(vec!["no song is being read: say wave <hash> first".into()]);
        };
        if let Some(part) = reading.part().map_err(|why| vec![why])? {
            self.bytes = part.iter().flat_map(|s| s.to_le_bytes()).collect();
            self.reading = Some((hash, reading));
            return Ok(vec!["part".to_string()]);
        }
        let found = reading.finish();
        self.bytes = found.onsets.iter().flat_map(|o| o.to_le_bytes()).collect();
        Ok(found.lines(&hash))
    }
}

thread_local! {
    static FILES: RefCell<Files> = RefCell::default();
    static REQUEST: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ANSWER: RefCell<String> = const { RefCell::new(String::new()) };
}

// The names are the engine's, so only a page's module has them: a test on a
// computer holds both in one program.

/// Make room for a request of `len` bytes and say where to write it.
#[cfg_attr(target_family = "wasm", unsafe(no_mangle))]
pub extern "C" fn oj_request(len: usize) -> *mut u8 {
    REQUEST.with_borrow_mut(|request| {
        request.clear();
        request.resize(len, 0);
        request.as_mut_ptr()
    })
}

/// Answer the request that was written: its first line, and what follows as
/// bytes. Returns the length of the answer, at [`oj_answer`] until the next.
#[cfg_attr(target_family = "wasm", unsafe(no_mangle))]
pub extern "C" fn oj_say() -> usize {
    // Taken, not borrowed: a long song's file is not held once it is read.
    let request = REQUEST.take();
    let end = request.iter().position(|b| *b == b'\n');
    let (head, body) = match end {
        Some(end) => (&request[..end], &request[end + 1..]),
        None => (&request[..], &[][..]),
    };
    let head = String::from_utf8_lossy(head);
    let answer = FILES.with_borrow_mut(|files| files.say(&head, body));
    ANSWER.with_borrow_mut(|kept| {
        *kept = answer;
        kept.len()
    })
}

/// Where the last answer is, as UTF-8.
#[cfg_attr(target_family = "wasm", unsafe(no_mangle))]
pub extern "C" fn oj_answer() -> *const u8 {
    ANSWER.with_borrow(|answer| answer.as_ptr())
}

/// Where the samples the last request left are. [`oj_bytes_len`] says how
/// many bytes. They stay until the next request.
#[cfg_attr(target_family = "wasm", unsafe(no_mangle))]
pub extern "C" fn oj_bytes() -> *const u8 {
    FILES.with_borrow(|files| files.bytes().as_ptr())
}

/// How many bytes are at [`oj_bytes`].
#[cfg_attr(target_family = "wasm", unsafe(no_mangle))]
pub extern "C" fn oj_bytes_len() -> usize {
    FILES.with_borrow(|files| files.bytes().len())
}
