//! `audio.player` in a render and in a served patch: a song from a file kept
//! beside the patch, on the bars of the transport.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const RATE: u32 = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-player-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    /// A patch with one stored file, `file` in the text standing for its
    /// hash: where it is, and the hash.
    fn patch(&self, text: &str, file: &[u8]) -> (PathBuf, String) {
        let hash = oj::hash::hex(&oj::hash::of(file));
        let path = self.0.join("p.oj");
        let blobs = self.0.join("p.oj.blobs");
        std::fs::create_dir_all(&blobs).unwrap();
        std::fs::write(blobs.join(&hash), file).unwrap();
        std::fs::write(&path, text.replace("file", &hash)).unwrap();
        (path, hash)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Four beats at 120 BPM, a click on each and noise below it that never
/// repeats, as whole numbers of 24 bits: left, and right its opposite.
fn loop_of_four() -> Vec<i32> {
    let mut seed = 1u32;
    (0..96_000)
        .map(|n| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let click = if n % 24_000 < 300 { 4_000_000 } else { 0 };
            click - (click / 300) * (n % 24_000) + (seed >> 16) as i32
        })
        .collect()
}

/// A WAV file of 24 bits, in stereo.
fn wav24(samples: &[i32]) -> Vec<u8> {
    let size = samples.len() as u32 * 6;
    let mut file = b"RIFF".to_vec();
    file.extend((36 + size).to_le_bytes());
    file.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    file.extend(RATE.to_le_bytes());
    file.extend((RATE * 6).to_le_bytes());
    file.extend(b"\x06\0\x18\0data");
    file.extend(size.to_le_bytes());
    for s in samples {
        file.extend(&s.to_le_bytes()[..3]);
        file.extend(&(-s).to_le_bytes()[..3]);
    }
    file
}

const PATCH: &str = "node t ctl.transport bpm=120\n\
     node p audio.player song=blob:file:loop.wav repeat=1\n\
     node out audio.out\n\
     wire t.bar -> p.play\n\
     wire p.audio -> out.audio\n";

#[test]
fn a_render_plays_the_files_own_samples_on_the_bar_and_round() {
    let scratch = Scratch::new("render");
    let song = loop_of_four();
    let (path, _) = scratch.patch(PATCH, &wav24(&song));
    let done = oj::render(&oj::load(&path, &[]).unwrap(), 6.0, RATE).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    assert_eq!(done.channels, 2);
    for (n, frame) in done.samples.as_chunks::<2>().0.iter().enumerate().skip(200) {
        let s = song[n % song.len()] as f32 / (1 << 23) as f32;
        assert_eq!(*frame, [s, -s], "frame {n}");
    }
}

#[test]
fn a_render_plays_an_mp3_and_says_what_it_cannot_play() {
    let scratch = Scratch::new("files");
    let file = include_bytes!("../../oj-sound/tests/files/tone.mp3");
    let (path, _) = scratch.patch(PATCH, file);
    let done = oj::render(&oj::load(&path, &[]).unwrap(), 0.2, RATE).unwrap();
    assert!(done.faults.is_empty(), "{:?}", done.faults);
    assert!(done.samples.iter().any(|s| s.abs() > 0.05));
    let file = b"a letter to a friend";
    let (path, _) = scratch.patch(PATCH, file);
    let done = oj::render(&oj::load(&path, &[]).unwrap(), 0.2, RATE).unwrap();
    assert_eq!(
        done.faults,
        [
            "node 'p' cannot play its song: it is not a sound file that is known here: \
          MP3, FLAC, WAV, AIFF, M4A, CAF, Ogg Vorbis and Opus are read"
        ]
    );
}

/// A client of a served patch.
struct Client {
    lines: Receiver<String>,
    write: Box<dyn Write + Send>,
}

impl Client {
    fn new(patch: &Path) -> Client {
        let (mut read, write) = oj::serve::connect(patch).unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead;
            let mut line = String::new();
            while read.read_line(&mut line).is_ok_and(|n| n > 0) {
                if tx.send(line.trim_end().to_string()).is_err() {
                    return;
                }
                line.clear();
            }
        });
        Client { lines, write }
    }

    /// Say a request and read the lines up to its `ok` or `refused`, with
    /// that last line.
    fn ask(&mut self, line: &str) -> (Vec<String>, bool) {
        writeln!(self.write, "{line}").unwrap();
        self.write.flush().unwrap();
        let mut lines = Vec::new();
        loop {
            match self.next().as_str() {
                "ok" => return (lines, true),
                "refused" => return (lines, false),
                other => lines.push(other.to_string()),
            }
        }
    }

    fn next(&self) -> String {
        self.lines
            .recv_timeout(Duration::from_secs(10))
            .expect("the engine answers within ten seconds")
    }

    /// The next line that starts with `start` and that `fits`, within
    /// thirty seconds in all: lines that keep coming do not hold it longer.
    fn until(&self, start: &str, fits: impl Fn(&str) -> bool) -> String {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            // Checked before each line: a line already queued is taken even
            // with no time left, so lines that keep coming would hold it.
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(
                !left.is_zero(),
                "no line '{start}...' that fits in thirty seconds"
            );
            let line = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no line '{start}...' that fits in thirty seconds"));
            if line.starts_with(start) && fits(&line) {
                return line;
            }
        }
    }
}

#[test]
fn a_served_song_is_read_beside_the_engine_and_drawn() {
    let scratch = Scratch::new("serve");
    let text = PATCH.replace("wire t.bar -> p.play\n", "");
    let (path, hash) = scratch.patch(&text, &wav24(&loop_of_four()));
    let options = oj::serve::Options {
        patch: path.clone(),
        kinds: Vec::new(),
        sample_rate: RATE,
        tcp: None,
        ws: None,
        sound: None,
        input: None,
        midi: None,
        or_default: false,
    };
    let (listening, heard) = mpsc::channel();
    let served = std::thread::spawn(move || {
        oj::serve::serve(&options, &mut |_, _| {
            let _ = listening.send(());
        })
        .unwrap();
    });
    heard
        .recv_timeout(Duration::from_secs(60))
        .expect("the service listens within a minute");
    let mut client = Client::new(&path);
    // It may be read before it is asked about.
    let (lines, _) = client.ask("watch p.length");
    if !lines.contains(&"value p.length 2".into()) {
        client.until("value p.length 2", |_| true);
    }
    // It is looked at while it is read for the player, and said once it is.
    let (mut lines, mut ok) = client.ask(&format!("wave {hash}"));
    if lines == [format!("wave {hash} waits")] {
        client.until(&format!("waved {hash}"), |_| true);
        (lines, ok) = client.ask(&format!("wave {hash}"));
    }
    assert!(ok, "{lines:?}");
    let found = format!("wave {hash} frames=96000 rate=48000 channels=2 bpm=120 first=0 sure=");
    assert!(lines[0].starts_with(&found), "{}", lines[0]);
    let drawn = lines[1].strip_prefix("bands 0 ").unwrap();
    // Three bytes for each of 300 columns.
    assert_eq!(oj_core::base64::decode(drawn).unwrap().len(), 900);
    // One that no player plays is looked at when it is asked about.
    let file = include_bytes!("../../oj-sound/tests/files/tone.flac");
    let other = oj::hash::hex(&oj::hash::of(file));
    std::fs::write(scratch.0.join("p.oj.blobs").join(&other), file).unwrap();
    let (mut lines, ok) = client.ask(&format!("wave {other}"));
    // That the first one was looked at may be said only now.
    lines.retain(|line| *line != format!("waved {hash}"));
    assert!(ok && lines == [format!("wave {other} waits")], "{lines:?}");
    client.until(&format!("waved {other}"), |_| true);
    let (lines, ok) = client.ask(&format!("wave {other}"));
    assert!(ok && lines[0].contains(" rate="), "{lines:?}");
    let (lines, ok) = client.ask(&format!("wave {}", "0".repeat(64)));
    assert!(!ok && lines[0].contains("no blob"), "{lines:?}");
    // It waits for a bar, and an edit of the patch does not stop it.
    assert!(client.ask("watch p.playing").1);
    assert!(client.ask("fire p.press").1);
    client.until("value p.playing 1", |_| true);
    assert!(client.ask("node lfo ctl.lfo").1);
    let mut other = Client::new(&path);
    let (lines, _) = other.ask("watch p.playing");
    assert!(lines.contains(&"value p.playing 1".into()), "{lines:?}");
    assert!(client.ask("fire p.press").1);
    client.until("value p.playing 0", |_| true);
    assert!(client.ask("stop").1);
    served.join().unwrap();
}
