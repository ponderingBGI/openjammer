//! A served patch renders itself to a file when a client asks (`render`),
//! on a thread of its own, while it plays on: the same bytes `oj render`
//! writes with the same settings, kept beside the patch.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

mod quiet;

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

fn oj(args: &[&str]) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .output()
        .expect("oj runs");
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    (output.status.success(), text)
}

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-render-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, path: &str, text: &str) -> String {
        let full = self.0.join(path);
        std::fs::write(&full, text).unwrap();
        full.display().to_string()
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An `oj serve` on the null device that is ended when the test is.
struct Serving(std::process::Child);

impl Serving {
    fn start(patch: &str) -> Serving {
        let child = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["serve", patch, "--device", "null"])
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let serving = Serving(child);
        let sock = format!("{patch}.sock");
        let started = Instant::now();
        while !Path::new(&sock).exists() {
            assert!(
                started.elapsed().as_secs() < 60,
                "the engine never listened"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        serving
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A client of the engine: what it hears arrives on a channel.
struct Client {
    write: std::os::unix::net::UnixStream,
    heard: Receiver<String>,
    /// Lines of a render heard while an answer was read, for [`Client::next`].
    held: std::collections::VecDeque<String>,
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.write.shutdown(std::net::Shutdown::Both);
    }
}

impl Client {
    fn new(patch: &str) -> Client {
        // The engine's socket file is there a moment before it listens: a
        // connection refused in that moment is asked again, for a second.
        let asked = std::time::Instant::now();
        let mut write = loop {
            match std::os::unix::net::UnixStream::connect(format!("{patch}.sock")) {
                Ok(stream) => break stream,
                Err(_) if asked.elapsed() < std::time::Duration::from_secs(1) => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(why) => panic!("{why}"),
            }
        };
        let read = std::io::BufReader::new(write.try_clone().unwrap());
        write.write_all(b"hello oj 1\n").unwrap();
        let (tx, heard) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in read.lines() {
                let Ok(line) = line else { return };
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
        let mut client = Client {
            write,
            heard,
            held: Default::default(),
        };
        assert_eq!(client.next(10).as_deref(), Some("ok oj 1"));
        client
    }

    /// Say one request and read its answer: whether it was taken, and the
    /// lines before `ok` or `refused`. Lines of a render under way that come
    /// meanwhile are kept for [`Client::next`].
    fn ask(&mut self, line: &str) -> (bool, Vec<String>) {
        self.write
            .write_all(format!("{line}\n").as_bytes())
            .unwrap();
        let mut said = Vec::new();
        loop {
            let line = (self.heard.recv_timeout(Duration::from_secs(30))).expect("an answer");
            match line.as_str() {
                "ok" => return (true, said),
                "refused" => return (false, said),
                _ if line.starts_with("render ") || line.starts_with("rendered ") => {
                    self.held.push_back(line)
                }
                _ => said.push(line),
            }
        }
    }

    /// The next line heard, waiting at most `seconds`.
    fn next(&mut self, seconds: u64) -> Option<String> {
        if let Some(line) = self.held.pop_front() {
            return Some(line);
        }
        self.heard.recv_timeout(Duration::from_secs(seconds)).ok()
    }

    /// Wait for a line that starts with `start`, at most 30 seconds.
    fn until_said(&mut self, start: &str, what: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let line = self.next(left.as_secs().max(1));
            match line {
                Some(line) if line.starts_with(start) => return line,
                Some(_) if Instant::now() < deadline => {}
                _ => panic!("timed out waiting for {what}"),
            }
        }
    }

    /// Ask for a render and wait for it to end: the lines it said, the
    /// last one first (`rendered ...`, `render <n> failed ...` or `render
    /// <n> cancelled`).
    fn render(&mut self, request: &str) -> (String, Vec<String>) {
        let (ok, said) = self.ask(request);
        assert!(ok, "{request}: {said:?}");
        let id = (said.iter())
            .find_map(|line| line.strip_prefix("rendering "))
            .and_then(|rest| rest.split(' ').next())
            .expect("rendering <n>")
            .to_string();
        self.until_rendered(&id)
    }

    fn until_rendered(&mut self, id: &str) -> (String, Vec<String>) {
        let mut said = Vec::new();
        let ended = [
            format!("rendered {id} "),
            format!("render {id} failed"),
            format!("render {id} cancelled"),
        ];
        loop {
            let line = self.next(120).expect("the render ends");
            if ended.iter().any(|end| line.starts_with(end.as_str())) {
                return (line, said);
            }
            said.push(line);
        }
    }
}

/// The words of a `rendered` line by key, and its blob constant and path.
/// The path is said as a text constant, in quotes with `\"` and `\\`
/// escaped, and may hold spaces.
fn rendered(line: &str) -> (String, PathBuf, std::collections::HashMap<String, String>) {
    let rest = line.strip_prefix("rendered ").expect("rendered");
    let (_, rest) = rest.split_once(' ').unwrap();
    let (blob, rest) = rest.split_once(' ').unwrap();
    let mut chars = rest.strip_prefix('"').expect("a quoted path").chars();
    let mut path = String::new();
    loop {
        match chars.next().expect("the path's closing quote") {
            '"' => break,
            '\\' => path.push(chars.next().unwrap()),
            c => path.push(c),
        }
    }
    let fields = (chars.as_str().split(' '))
        .filter_map(|w| w.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    (blob.to_string(), PathBuf::from(path), fields)
}

/// The samples of a WAV file of whole numbers or floats, as floats, with
/// its format word, bits and channels.
fn wav(bytes: &[u8]) -> (u16, u16, u16, Vec<f32>) {
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[8..16], b"WAVEfmt ");
    let half = |at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let (format, channels, bits) = (half(20), half(22), half(34));
    let data = &bytes[44..];
    let samples = match (format, bits) {
        (3, 32) => (data.as_chunks::<4>().0.iter())
            .map(|b| f32::from_le_bytes(*b))
            .collect(),
        (1, 24) => (data.as_chunks::<3>().0.iter())
            .map(|b| (i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8) as f32 / 8_388_608.0)
            .collect(),
        (1, 16) => (data.as_chunks::<2>().0.iter())
            .map(|b| i16::from_le_bytes(*b) as f32 / 32_768.0)
            .collect(),
        _ => panic!("format {format}, {bits} bits"),
    };
    (format, bits, channels, samples)
}

/// A stereo patch that is loud enough to tell 16 bits from 24.
const WIDE: &str = include_str!("../../examples/wide.oj");

#[test]
fn a_render_is_taken_while_the_song_is_being_saved() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("saving");
    let patch = scratch.write("saved.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    // A program that is never done with its save: the thread that looks at
    // files holds the song's text while it reads it again and again.
    let song = oj::timeline::file(Path::new(&patch));
    let done = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            for n in 0.. {
                if done.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                std::fs::write(&song, format!("node song song name=\"{n}\"\n")).unwrap();
                std::thread::sleep(Duration::from_millis(3));
            }
        });
        let asked: Vec<_> = (0..40)
            .map(|_| {
                let answer = client.ask("render 0.01 name=mix");
                if answer.0 {
                    client.until_said("rendered ", "the render");
                }
                std::thread::sleep(Duration::from_millis(20));
                answer
            })
            .collect();
        done.store(true, std::sync::atomic::Ordering::SeqCst);
        let refused: Vec<_> = asked.iter().filter(|(ok, _)| !ok).collect();
        assert!(
            refused.is_empty(),
            "{} of 40: {:?}",
            refused.len(),
            refused[0]
        );
    });
}

#[test]
fn a_requested_render_is_the_file_oj_render_writes_in_each_format() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("formats");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    // The samples the engine makes, as floats: what every format holds.
    let loaded = oj::load(Path::new(&patch), &[]).unwrap();
    let floats = oj::render(&loaded, 1.25, 48_000).unwrap().samples;
    assert!(floats.iter().any(|s| s.abs() > 0.3), "it is not silent");
    for (bits, format) in [
        ("32f", "wav"),
        ("24", "wav"),
        ("16", "wav"),
        ("24", "flac"),
        ("16", "flac"),
    ] {
        let request = format!("render 1 tail=0.25 rate=48000 bits={bits} format={format} name=mix");
        let (line, said) = client.render(&request);
        assert!(line.starts_with("rendered "), "{line} {said:?}");
        let (blob, file, fields) = rendered(&line);
        assert!(blob.ends_with(&format!(":mix.{format}")), "{blob}");
        assert_eq!(fields["frames"], "60000", "{line}");
        assert_eq!(fields["main"], "1.000000", "{line}");
        assert_eq!(
            (fields["bits"].as_str(), fields["format"].as_str()),
            (bits, format)
        );
        assert_eq!(fields["clipped"], "0");
        let peak: f32 = fields["peak"].parse().unwrap();
        let loudest = floats.iter().fold(0f32, |m, s| m.max(s.abs()));
        assert!((peak - loudest).abs() < 1e-5, "{peak} {loudest}");
        // Kept beside the patch, named by its hash.
        let hash = blob.split(':').nth(1).unwrap();
        assert_eq!(
            file,
            Path::new(&format!("{patch}.blobs/{hash}"))
                .canonicalize()
                .unwrap()
        );
        let served = std::fs::read(&file).unwrap();
        assert_eq!(fields["bytes"], served.len().to_string());
        assert_eq!(oj::hash::hex(&oj::hash::of(&served)), hash);
        // `oj render` with the same settings writes the same bytes.
        let out = scratch.path(&format!("cli.{bits}.{format}"));
        let (ok, text) = oj(&[
            "render",
            &patch,
            "--seconds",
            "1",
            "--tail",
            "0.25",
            "--bits",
            bits,
            "--format",
            format,
            "--out",
            &out,
        ]);
        assert!(ok, "{text}");
        assert!(
            std::fs::read(&out).unwrap() == served,
            "{bits} {format}: not the same bytes"
        );
        // What it holds: the header says so, and each sample is the
        // engine's, at the precision of the format.
        let (samples, step) = match format {
            "wav" => {
                let (word, got_bits, channels, samples) = wav(&served);
                let want = if bits == "32f" {
                    (3, 32)
                } else {
                    (1, bits.parse().unwrap())
                };
                assert_eq!((word, got_bits, channels), (want.0, want.1, 2));
                assert_eq!(
                    u32::from_le_bytes(served[24..28].try_into().unwrap()),
                    48_000
                );
                (samples, 2f32.powi(1 - want.1 as i32))
            }
            _ => {
                let mut reader = claxon::FlacReader::new(std::io::Cursor::new(&served)).unwrap();
                let info = reader.streaminfo();
                let width = info.bits_per_sample;
                assert_eq!((info.channels, info.sample_rate), (2, 48_000));
                assert_eq!(width.to_string(), bits);
                assert_eq!(info.samples, Some(60_000));
                let scale = (1u32 << (width - 1)) as f32;
                let samples = reader.samples().map(|s| s.unwrap() as f32 / scale);
                (samples.collect(), 2f32.powi(1 - width as i32))
            }
        };
        assert_eq!(samples.len(), 120_000);
        // 32-bit floats are the engine's own; 24 bits are within half a
        // step; 16 bits carry a dither of up to one step more.
        let most = match bits {
            "32f" => 0.0,
            "24" => step / 2.0 + 1e-7,
            _ => step * 1.5 + 1e-7,
        };
        for (i, (got, want)) in samples.iter().zip(&floats).enumerate() {
            assert!(
                (got - want).abs() <= most,
                "{bits} {format} sample {i}: {got} for {want}"
            );
        }
        // The tail after the second: the patch plays on into it.
        assert!(samples[96_000..].iter().any(|s| s.abs() > 0.1));
        // A client may fetch it although the patch does not name it.
        let (ok, said) = client.ask(&format!("fetch {hash}"));
        assert!(ok, "{said:?}");
        // The answer is the `blob` lines, one after the other and then `ok`.
        // What the engine said to every client before it heard the request
        // may come first, and a client tells it by its word, as the app's
        // `fetchBlob` does.
        let first = said.iter().position(|l| l.starts_with("blob "));
        let (before, pieces) = said.split_at(first.unwrap_or(said.len()));
        if !before.is_empty() {
            eprintln!("STRAY {before:?}");
        }
        assert!(before.iter().all(|l| !l.starts_with("why ")), "{before:?}");
        assert!(pieces
            .iter()
            .all(|l| l.starts_with(&format!("blob {hash} "))));
        assert_eq!(pieces.len(), served.len().div_ceil(oj::blobs::PIECE));
        assert!(pieces[0].starts_with(&format!("blob {hash} {} 0 ", served.len())));
    }
    // A sixth render of the same settings is the same file again.
    let (again, _) = client.render("render 1 tail=0.25 rate=48000 bits=16 format=flac");
    let (blob, file, _) = rendered(&again);
    assert!(blob.ends_with(":wide.flac"), "{blob}");
    let cli = std::fs::read(scratch.path("cli.16.flac")).unwrap();
    assert!(std::fs::read(file).unwrap() == cli);
}

/// A patch at 120 BPM with one track, and a song whose clip ends on beat 4:
/// 96,000 frames at 48 kHz.
const PATCH: &str = "node t ctl.transport bpm=120\n\
     node bass timeline.track\n\
     node synth audio.poly attack=0.001 release=0.001\n\
     node out audio.out\n\
     wire bass.notes -> synth.notes\n\
     wire synth.audio -> out.audio\n";

const SONG: &str = "node song song name=\"Test\" ppq=960\n\
     node bass track name=\"Bass\"\n\
     node m0 midi len=3840\n\
     node m0.n0 note of=\"m0\" at=0 len=480 key=57\n\
     node m0.n3 note of=\"m0\" at=2880 len=960 key=67\n\
     node c0 clip track=\"bass\" source=\"m0\" at=960 start=960 len=2880\n";

#[test]
fn the_song_is_rendered_to_its_end_and_then_its_tail() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("song");
    let patch = scratch.write("p.oj", PATCH);
    scratch.write("p.oj.song", SONG);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let (line, said) = client.render("render song tail=0.5 bits=24");
    assert!(line.starts_with("rendered "), "{line} {said:?}");
    let (_, file, fields) = rendered(&line);
    assert_eq!(fields["main"], "2.000000", "{line}");
    assert_eq!(fields["frames"], "120000", "{line}");
    // The last note sounds from beat 3 until the song ends on beat 4, two
    // seconds in: the tail holds its release and then nothing.
    let served = std::fs::read(&file).unwrap();
    let (_, _, _, samples) = wav(&served);
    assert!(samples[72_000..96_000].iter().any(|s| s.abs() > 0.05));
    assert!(samples[97_000..].iter().all(|s| *s == 0.0));
    // As `oj render --song` writes it.
    let out = scratch.path("cli.wav");
    let args = [
        "render", &patch, "--song", "--tail", "0.5", "--bits", "24", "--out", &out,
    ];
    let (ok, text) = oj(&args);
    assert!(ok, "{text}");
    assert!(std::fs::read(&out).unwrap() == served);
    // An automatic tail ends once the sound has been quiet a quarter of a
    // second, on the block it is found in.
    let (line, _) = client.render("render song tail=auto");
    let (_, _, fields) = rendered(&line);
    let frames: usize = fields["frames"].parse().unwrap();
    assert!(
        (96_000 + 12_000..96_000 + 16_000).contains(&frames),
        "{line}"
    );
    // The loop, the count-in and the metronome it is practised with are no
    // part of it.
    for edit in ["loop 0 2", "loop on", "count 1"] {
        assert!(client.ask(&format!("transport {edit}")).0, "{edit}");
    }
    for edit in [
        "node click audio.click",
        "node click-out audio.out",
        "wire click.audio -> click-out.audio",
    ] {
        assert!(client.ask(edit).0, "{edit}");
    }
    let (line, said) = client.render("render song tail=0.5 bits=24");
    assert!(line.starts_with("rendered "), "{line} {said:?}");
    assert!(std::fs::read(rendered(&line).1).unwrap() == served);
    // A song that cannot be read has no length either: the render says
    // what is wrong with it.
    scratch.write("p.oj.song", &SONG.replace("at=960 ", "at=960.5 "));
    client.until_said("problem ", "the song's problem");
    let (line, _) = client.render("render song");
    assert!(
        line.contains("failed") && line.contains("ticks are whole numbers"),
        "{line}"
    );
    // A song with no clip has no length, and a patch with no transport no
    // time: the render says why it was not made.
    scratch.write("p.oj.song", "node song song\n");
    client.until_said("song reloaded", "the song read again");
    let (line, _) = client.render("render song");
    assert!(
        line.contains("failed") && line.contains("no clip"),
        "{line}"
    );
}

#[test]
fn a_served_patch_plays_on_while_it_renders() {
    // It counts underruns: no other render of these tests runs meanwhile.
    let _alone = quiet::alone();
    let scratch = Scratch::new("plays-on");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let audio = |client: &mut Client| {
        let (ok, said) = client.ask("audio");
        assert!(ok, "{said:?}");
        let line = said
            .iter()
            .find(|l| l.starts_with("audio "))
            .unwrap()
            .clone();
        let field = |key: &str| -> u64 {
            let word = line
                .split(' ')
                .find_map(|w| w.strip_prefix(&format!("{key}=")));
            word.unwrap().parse().unwrap()
        };
        (field("played"), field("underruns"))
    };
    // Let the engine settle, as a person would before exporting.
    std::thread::sleep(Duration::from_millis(500));
    let (played, underruns) = audio(&mut client);
    let began = Instant::now();
    let (ok, said) = client.ask("render 120 bits=24");
    assert!(ok, "{said:?}");
    let mut progress = 0;
    let mut checks = 0;
    let line = loop {
        let line = client.next(120).expect("the render ends");
        if line.starts_with("render 1 progress ") {
            progress += 1;
            // While it renders the engine answers and plays on.
            if checks < 3 {
                checks += 1;
                let (now, _) = audio(&mut client);
                assert!(now > played, "{now} frames played, {played} before");
            }
        }
        if line.starts_with("rendered 1 ") || line.starts_with("render 1 failed") {
            break line;
        }
    };
    let took = began.elapsed();
    assert!(line.starts_with("rendered 1 "), "{line}");
    assert!(progress >= 1, "no progress was said");
    // No more than five progress lines a second.
    assert!(
        progress as f64 <= took.as_secs_f64() * 5.0 + 1.0,
        "{progress} in {took:?}"
    );
    let (now, after) = audio(&mut client);
    let rate = (now - played) as f64 / began.elapsed().as_secs_f64();
    assert!(
        (40_000.0..56_000.0).contains(&rate),
        "{rate} frames a second"
    );
    assert_eq!(
        after, underruns,
        "the card was given silence while it rendered"
    );
    // And what it rendered is two minutes, whatever the engine played.
    let (_, _, fields) = rendered(&line);
    assert_eq!(fields["frames"], (120 * 48_000).to_string());
}

#[test]
fn a_served_patch_plays_on_while_a_large_render_is_fetched() {
    // It counts underruns and times answers: nothing else renders meanwhile.
    let _alone = quiet::alone();
    let scratch = Scratch::new("fetch-large");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    // Ninety seconds of stereo floats: 35 MB, 88 pieces of base64. Read,
    // hashed and written out on the engine's thread, that held it up for
    // seconds in a debug build.
    let (line, _) = client.render("render 90 bits=32f");
    assert!(line.starts_with("rendered 1 "), "{line}");
    let (blob, file, _) = rendered(&line);
    let hash = blob.split(':').nth(1).unwrap().to_string();
    let size = std::fs::metadata(&file).unwrap().len() as usize;
    let underruns = |client: &mut Client| -> u64 {
        let (ok, said) = client.ask("audio");
        assert!(ok, "{said:?}");
        let line = said.iter().find(|l| l.starts_with("audio ")).unwrap();
        let word = line.split(' ').find_map(|w| w.strip_prefix("underruns="));
        word.unwrap().parse().unwrap()
    };
    std::thread::sleep(Duration::from_millis(500));
    let before = underruns(&mut client);
    // One client fetches the render; another asks the time meanwhile.
    let mut fetcher = Client::new(&patch);
    let request = format!("fetch {hash}");
    let fetching = std::thread::spawn(move || {
        let began = Instant::now();
        let answer = fetcher.ask(&request);
        (answer, began.elapsed())
    });
    let mut slowest = Duration::ZERO;
    let mut asked = 0;
    while !fetching.is_finished() {
        let asking = Instant::now();
        let (ok, said) = client.ask("time");
        assert!(ok, "{said:?}");
        slowest = slowest.max(asking.elapsed());
        asked += 1;
        std::thread::sleep(Duration::from_millis(10));
    }
    let ((ok, pieces), took) = fetching.join().unwrap();
    assert!(ok, "{:?}", pieces.first());
    // The whole file came, in order, piece by piece.
    assert_eq!(pieces.len(), size.div_ceil(oj::blobs::PIECE));
    for (i, piece) in pieces.iter().enumerate() {
        let head = format!("blob {hash} {size} {} ", i * oj::blobs::PIECE);
        assert!(piece.starts_with(&head), "piece {i}");
    }
    // The engine answered while the bytes were read and written out: no
    // answer waited for the fetch.
    assert!(asked >= 1, "the fetch took {took:?}");
    assert!(
        slowest < Duration::from_millis(250),
        "an answer took {slowest:?} while a fetch of {took:?} was made"
    );
    assert_eq!(
        underruns(&mut client),
        before,
        "the card was given silence while a render was fetched"
    );
}

#[test]
fn a_served_patch_plays_on_while_a_large_sound_is_read_for_the_song() {
    // It counts underruns and times answers: nothing else renders meanwhile.
    let _alone = quiet::alone();
    let scratch = Scratch::new("sound-large");
    let patch = scratch.write("wide.oj", WIDE);
    // Two minutes of stereo floats kept beside the patch, 46 MB: read,
    // hashed and decoded on the engine's thread, that held it up for
    // seconds in a debug build.
    let frames = 120 * 48_000;
    let samples: Vec<f32> = (0..frames * 2)
        .map(|i| (i % 97) as f32 / 97.0 - 0.5)
        .collect();
    let bytes = oj::wav::bytes(&samples, 2, 48_000).unwrap();
    let kept = oj::blobs::put_in(&oj::blobs::own_dir(Path::new(&patch)), &bytes).unwrap();
    let hash = oj::hash::hex(&kept);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let underruns = |client: &mut Client| -> u64 {
        let (ok, said) = client.ask("audio");
        assert!(ok, "{said:?}");
        let line = said.iter().find(|l| l.starts_with("audio ")).unwrap();
        let word = line.split(' ').find_map(|w| w.strip_prefix("underruns="));
        word.unwrap().parse().unwrap()
    };
    std::thread::sleep(Duration::from_millis(500));
    let before = underruns(&mut client);
    // One client asks for the sound and the time right after it, without
    // waiting; another asks the time meanwhile.
    let mut asker = Client::new(&patch);
    let request = format!("song sound {hash}\ntime\n");
    let asking = std::thread::spawn(move || {
        let began = Instant::now();
        asker.write.write_all(request.as_bytes()).unwrap();
        let mut answers = vec![Vec::new()];
        while answers.len() < 3 {
            let line = asker.next(60).expect("an answer");
            let end = line == "ok" || line == "refused";
            answers.last_mut().unwrap().push(line);
            if end {
                answers.push(Vec::new());
            }
        }
        (answers, began.elapsed())
    });
    let mut slowest = Duration::ZERO;
    let mut asked = 0;
    while !asking.is_finished() {
        let at = Instant::now();
        let (ok, said) = client.ask("time");
        assert!(ok, "{said:?}");
        slowest = slowest.max(at.elapsed());
        asked += 1;
        std::thread::sleep(Duration::from_millis(10));
    }
    let (answers, took) = asking.join().unwrap();
    // The sound's answer first, in the order asked, then the time's.
    let sound = &answers[0];
    assert_eq!(sound.last().map(String::as_str), Some("ok"), "{sound:?}");
    let line = &sound[0];
    assert!(
        line.starts_with(&format!(
            "sound {hash} frames={frames} rate=48000 channels=2 peaks="
        )),
        "{line}"
    );
    let time = &answers[1];
    assert_eq!(time.last().map(String::as_str), Some("ok"), "{time:?}");
    assert!(time.iter().all(|l| !l.starts_with("sound ")), "{time:?}");
    // The engine answered while the sound was read: no answer waited for it.
    assert!(asked >= 1, "the sound took {took:?}");
    assert!(
        slowest < Duration::from_millis(250),
        "an answer took {slowest:?} while a sound of {took:?} was read"
    );
    assert_eq!(
        underruns(&mut client),
        before,
        "the card was given silence while a sound was read"
    );
}

#[test]
fn the_fetches_of_a_client_that_left_are_not_read() {
    // It times fetches: nothing else renders meanwhile.
    let _alone = quiet::alone();
    let scratch = Scratch::new("fetch-left");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let (line, _) = client.render("render 90 bits=32f");
    let (blob, _, _) = rendered(&line);
    let hash = blob.split(':').nth(1).unwrap().to_string();
    let fetch = |client: &mut Client| {
        let began = Instant::now();
        let (ok, said) = client.ask(&format!("fetch {hash}"));
        assert!(ok, "{:?}", said.first());
        began.elapsed()
    };
    let alone = fetch(&mut client);
    // Another client asks for it ten times over and leaves at once.
    let mut leaving = Client::new(&patch);
    let asks = format!("fetch {hash}\n").repeat(10);
    leaving.write.write_all(asks.as_bytes()).unwrap();
    drop(leaving);
    // What it asked for is not read for nobody: the next fetch waits for
    // the one under way at most, not for ten.
    let after = fetch(&mut client);
    assert!(
        after < alone * 5,
        "a fetch took {after:?} after a client left ten behind, {alone:?} alone"
    );
}

#[test]
fn a_render_is_one_at_a_time_and_can_be_cancelled() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("cancel");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let mut other = Client::new(&patch);
    let (ok, said) = client.ask("render 3600");
    assert!(ok, "{said:?}");
    assert!(
        said[0].starts_with("rendering 1 3600 tail=0 rate=48000 bits=32f format=wav"),
        "{said:?}"
    );
    // A second one, from anyone, is refused while it runs.
    let (ok, said) = other.ask("render 1");
    assert!(!ok);
    assert!(said.join(" ").contains("render 1 is under way"), "{said:?}");
    let (ok, said) = other.ask("render cancel");
    assert!(ok, "{said:?}");
    assert_eq!(said, ["cancelling 1"]);
    // Everyone hears that it ended, and nothing was kept.
    let (line, _) = client.until_rendered("1");
    assert_eq!(line, "render 1 cancelled");
    assert!(!Path::new(&format!("{patch}.blobs")).exists());
    let (ok, said) = client.ask("render cancel");
    assert!(!ok);
    assert!(
        said.join(" ").contains("no render is under way"),
        "{said:?}"
    );
    // Then another may start.
    let (line, _) = client.render("render 0.5");
    assert!(line.starts_with("rendered 2 "), "{line}");
}

#[test]
fn a_render_of_a_patch_with_any_name_says_a_constant_and_a_path_that_read_back() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("a space");
    let patch = scratch.write("My Song+.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let (line, _) = client.render("render 0.25");
    let (blob, file, fields) = rendered(&line);
    // The patch's name in the letters a blob's name holds.
    assert!(blob.ends_with(":My-Song.wav"), "{blob}");
    assert!(oj_core::Const::parse(&blob).is_ok(), "{blob}");
    // The path whole, its space too.
    assert_eq!(
        file,
        Path::new(&format!("{patch}.blobs"))
            .canonicalize()
            .unwrap()
            .join(blob.split(':').nth(1).unwrap())
    );
    assert_eq!(
        fields["bytes"],
        std::fs::metadata(&file).unwrap().len().to_string()
    );
}

#[test]
fn a_render_is_kept_beside_the_patch_and_nowhere_else() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("where");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let outside = scratch.path("outside.wav");
    for request in [
        format!("render 1 out={outside}"),
        format!("render 1 to={outside}"),
        format!("render 1 name={outside}"),
        "render 1 name=../outside.wav".to_string(),
        "render 1 name=.hidden".to_string(),
        "render 1 name=a\\b.wav".to_string(),
        // Not a name a blob constant may carry.
        "render 1 name=mix+fx".to_string(),
    ] {
        let (ok, said) = client.ask(&request);
        assert!(!ok, "{request}: {said:?}");
        assert!(
            said.join(" ").contains("beside the patch") || said.join(" ").contains("only in"),
            "{said:?}"
        );
    }
    // Settings that are wrong are refused with why.
    for (request, why) in [
        ("render", "expected: render"),
        ("render 0", "above 0"),
        ("render 1 bits=8", "16, 24 or 32f"),
        ("render 1 bits=32f format=flac", "FLAC holds 16 or 24"),
        ("render 1 format=mp3", "wav or flac"),
        ("render 1 tail=-1", "tail"),
        ("render 1 rate=7", "rate"),
        ("render 1 loud", "not a setting"),
    ] {
        let (ok, said) = client.ask(request);
        assert!(!ok, "{request}");
        assert!(said.join(" ").contains(why), "{request}: {said:?}");
    }
    assert!(!Path::new(&outside).exists());
    // A name is for people: the file lies in the patch's folder of stored
    // bytes, named by its hash.
    let (line, _) = client.render("render 0.5 name=My_mix.wav");
    let (blob, file, _) = rendered(&line);
    assert!(blob.ends_with(":My_mix.wav"), "{blob}");
    let folder = Path::new(&format!("{patch}.blobs")).canonicalize().unwrap();
    assert_eq!(file.parent(), Some(folder.as_path()));
    let names: Vec<_> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names.len(), 1, "{names:?}");
}

#[test]
fn what_a_probe_reads_after_the_song_ends_is_left_out_in_the_block_it_ends_in() {
    let scratch = Scratch::new("probe-end");
    // At 8 kHz and 120 BPM a tick is about four frames: the song ends in
    // its first block, and the probe reads every eight frames.
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120\nnode bass timeline.track\n\
         node sweep ctl.lfo rate=1\nnode look ctl.probe rate=1000\nwire sweep.value -> look.a\n",
    );
    scratch.write(
        "p.oj.song",
        "node song song name=\"Test\" ppq=960\nnode bass track name=\"Bass\"\n\
         node m0 midi len=3840\nnode c0 clip track=\"bass\" source=\"m0\" at=0 len=1\n",
    );
    let values = scratch.path("values.csv");
    let args = [
        "render", &patch, "--song", "--rate", "8000", "--values", &values, "--out",
    ];
    let out = scratch.path("out.wav");
    let (ok, text) = oj(&[&args[..], &[out.as_str()]].concat());
    assert!(ok, "{text}");
    let csv = std::fs::read_to_string(&values).unwrap();
    let rows: Vec<&str> = csv.lines().skip(1).collect();
    // The reading at frame 0 is before the end; the one at frame 8 is not.
    assert_eq!(rows.len(), 1, "{csv}");
}

#[test]
fn what_plays_along_with_the_transport_is_over_with_the_song() {
    let scratch = Scratch::new("steps");
    // Only a step sequencer is heard, which goes round for as long as the
    // transport plays.
    let steps = "node steps note.steps beats=0.5 s1=60 s3=64 s5=67 s7=72\n\
         node lead audio.poly attack=0.001 release=0.001\n\
         node lead-out audio.out\n\
         wire steps.notes -> lead.notes\n\
         wire lead.audio -> lead-out.audio\n";
    let silent = PATCH.replace("wire synth.audio -> out.audio\n", "");
    let patch = scratch.write("p.oj", &format!("{silent}{steps}"));
    scratch.write("p.oj.song", SONG);
    let out = scratch.path("out.wav");
    let args = ["render", &patch, "--song", "--tail", "auto", "--out", &out];
    let (ok, text) = oj(&args);
    assert!(ok, "{text}");
    let (_, _, channels, samples) = wav(&std::fs::read(&out).unwrap());
    let channels = channels as usize;
    // It is heard up to the song's end on beat 4, two seconds in, and the
    // step of the next bar's first beat is not begun.
    let end = 96_000 * channels;
    assert!(samples[end - 12_000 * channels..end]
        .iter()
        .any(|s| s.abs() > 0.05));
    assert!(samples[end + 1_000 * channels..].iter().all(|s| *s == 0.0));
    // The file ends once that has been quiet a quarter of a second.
    assert!(samples.len() < end + 16_000 * channels, "{}", samples.len());
}

#[test]
fn the_song_follows_the_transport_of_its_own_tracks() {
    let scratch = Scratch::new("own-tracks");
    // The patch's first track is none of the song's, and follows a
    // transport that stands still.
    let patch = scratch.write(
        "p.oj",
        "node t2 ctl.transport bpm=60 autoplay=0\nnode other timeline.track\n\
         wire t2.beat -> other.clock\n\
         node t ctl.transport bpm=120\nnode bass timeline.track\nwire t.beat -> bass.clock\n\
         node synth audio.poly attack=0.001 release=0.001\nnode out audio.out\n\
         wire bass.notes -> synth.notes\nwire synth.audio -> out.audio\n",
    );
    scratch.write("p.oj.song", SONG);
    let out = scratch.path("out.wav");
    let (ok, text) = oj(&["render", &patch, "--song", "--out", &out]);
    assert!(ok, "{text}");
    // The song's end on beat 4 of the transport at 120 BPM: two seconds.
    let (_, _, channels, samples) = wav(&std::fs::read(&out).unwrap());
    assert_eq!(samples.len(), 96_000 * channels as usize);
}

#[test]
fn a_song_whose_tracks_follow_two_transports_is_refused() {
    let scratch = Scratch::new("two-transports");
    // Two of the song's tracks, each on a transport of its own: a render
    // that followed one would leave the other where it stands.
    let patch = scratch.write(
        "p.oj",
        "node t ctl.transport bpm=120 autoplay=0\nnode bass timeline.track\n\
         wire t.beat -> bass.clock\n\
         node t2 ctl.transport bpm=60 autoplay=0\nnode lead timeline.track\n\
         wire t2.beat -> lead.clock\n\
         node synth audio.poly attack=0.001 release=0.001\nnode out audio.out\n\
         node synth2 audio.poly attack=0.001 release=0.001\nnode out2 audio.out\n\
         wire bass.notes -> synth.notes\nwire lead.notes -> synth2.notes\n\
         wire synth.audio -> out.audio\nwire synth2.audio -> out2.audio\n",
    );
    let song = format!(
        "{SONG}node lead track name=\"Lead\"\n\
         node c1 clip track=\"lead\" source=\"m0\" at=0 len=960\n"
    );
    scratch.write("p.oj.song", &song);
    let out = scratch.path("out.wav");
    let (ok, text) = oj(&["render", &patch, "--song", "--out", &out]);
    assert!(!ok, "{text}");
    assert!(
        text.contains("more than one transport") && text.contains("render a length in seconds"),
        "{text}"
    );
    assert!(!std::path::Path::new(&out).exists());
    // A length in seconds renders it.
    let (ok, text) = oj(&["render", &patch, "--seconds", "1", "--out", &out]);
    assert!(ok, "{text}");
}

#[test]
fn a_song_whose_transport_waits_for_play_is_rendered_from_its_start() {
    let scratch = Scratch::new("waits");
    // A transport the app made: it plays when a person presses play.
    let patch = scratch.write("p.oj", &PATCH.replace("bpm=120", "bpm=120 autoplay=0"));
    scratch.write("p.oj.song", SONG);
    let out = scratch.path("out.wav");
    let (ok, text) = oj(&["render", &patch, "--song", "--out", &out]);
    assert!(ok, "{text}");
    let (_, _, channels, samples) = wav(&std::fs::read(&out).unwrap());
    assert_eq!(samples.len(), 96_000 * channels as usize);
    // The same file as of a transport that plays by itself.
    let playing = scratch.write("q.oj", PATCH);
    scratch.write("q.oj.song", SONG);
    let other = scratch.path("other.wav");
    let (ok, text) = oj(&["render", &playing, "--song", "--out", &other]);
    assert!(ok, "{text}");
    assert!(std::fs::read(&out).unwrap() == std::fs::read(&other).unwrap());
}

/// Two instruments in a group and one beside it, each with its level behind
/// its effects, into a master that is pushed hard.
const BAND: &str = "node t ctl.transport bpm=120
     node bass timeline.track
     node lead timeline.track
     node pad timeline.track
     node synths timeline.track
     node b audio.poly attack=0.001 release=0.001
     node l audio.poly attack=0.001 release=0.001
     node p audio.poly attack=0.001 release=0.001
     node echo audio.delay time=0.2 feedback=0.4 mix=0.5
     node bl audio.gain glide=0.01
     node ll audio.gain glide=0.01
     node pl audio.gain glide=0.01
     node sum audio.mix
     node sl audio.gain glide=0.01
     node all audio.mix
     node m audio.master gain=12 on=1
     node out audio.out
     wire bass.notes -> b.notes
     wire lead.notes -> l.notes
     wire pad.notes -> p.notes
     wire b.audio -> bl.audio
     wire bass.level -> bl.gain
     wire l.audio -> echo.audio
     wire echo.audio -> ll.audio
     wire lead.level -> ll.gain
     wire p.audio -> pl.audio
     wire pad.level -> pl.gain
     wire ll.audio -> sum.a
     wire pl.audio -> sum.b
     wire sum.audio -> sl.audio
     wire synths.level -> sl.gain
     wire bl.audio -> all.a
     wire sl.audio -> all.b
     wire all.audio -> m.audio
     wire m.audio -> out.audio
";

const BAND_SONG: &str = "node song song name=\"Band\" ppq=960
     node bass track name=\"Bass\" gain=0.8
     node synths track name=\"Synths\" gain=0.5
     node lead track name=\"Lead\" into=\"synths\"
     node pad track name=\"Pad\" into=\"synths\" gain=0.7
     node low midi len=1920
     node low.0 note of=\"low\" at=0 len=960 key=45
     node high midi len=1920
     node high.0 note of=\"high\" at=480 len=480 key=69
     node c0 clip track=\"bass\" source=\"low\" at=0 len=1920
     node c1 clip track=\"lead\" source=\"high\" at=0 len=1920
     node c2 clip track=\"pad\" source=\"high\" at=960 len=960
";

#[test]
fn a_track_rendered_alone_is_its_part_of_the_song_before_the_master() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("only");
    let render = |patch: &str, song: &str, more: &[&str]| -> Result<Vec<f32>, String> {
        let patch = scratch.write("band.oj", patch);
        scratch.write("band.oj.song", song);
        let out = scratch.path("band.wav");
        let args = ["render", &patch, "--song", "--tail", "1", "--out", &out];
        let (ok, text) = oj(&[&args[..], more].concat());
        if !ok {
            return Err(text);
        }
        Ok(wav(&std::fs::read(&out).unwrap()).3)
    };
    let loudest = |samples: &[f32]| samples.iter().fold(0.0f32, |most, s| most.max(s.abs()));
    let alone = |song: &str, track: &str| render(BAND, song, &["--only", track]).unwrap();
    let parts = ["bass", "lead", "pad"].map(|track| alone(BAND_SONG, track));
    assert!(parts.iter().all(|part| loudest(part) > 0.02));
    // One on the other they are the song with its master out of it.
    let unmastered = render(&BAND.replace("on=1", "on=0"), BAND_SONG, &[]).unwrap();
    let mastered = render(BAND, BAND_SONG, &[]).unwrap();
    for part in &parts {
        assert_eq!(part.len(), unmastered.len());
    }
    let off = (unmastered.iter().enumerate())
        .map(|(i, whole)| (whole - parts.iter().map(|part| part[i]).sum::<f32>()).abs())
        .fold(0.0, f32::max);
    assert!(off < 1e-5, "{off}");
    assert!(loudest(&mastered) > loudest(&unmastered) * 1.5);
    // What is left out of a file is not heard in it: soloed with everything
    // there, a track gives the same samples.
    let soloed = BAND_SONG.replace("name=\"Lead\"", "name=\"Lead\" solo=1");
    assert!(render(&BAND.replace("on=1", "on=0"), &soloed, &[]).unwrap() == parts[1]);
    // A group alone is all that goes into it.
    let group = alone(BAND_SONG, "synths");
    let off = (group.iter().enumerate())
        .map(|(i, both)| (both - parts[1][i] - parts[2][i]).abs())
        .fold(0.0, f32::max);
    assert!(off < 1e-5, "{off}");
    // Also in a room they share, which rests until the first sound comes.
    let shared = BAND.replace("on=1", "on=0").replace(
        "wire all.audio -> m.audio",
        "node room audio.reverb size=0.8 mix=0.6
     wire all.audio -> room.audio
     wire room.audio -> m.audio",
    );
    let whole = render(&shared, BAND_SONG, &[]).unwrap();
    let in_it = ["bass", "lead", "pad"]
        .map(|track| render(&shared, BAND_SONG, &["--only", track]).unwrap());
    let off = (whole.iter().enumerate())
        .map(|(i, whole)| (whole - in_it.iter().map(|part| part[i]).sum::<f32>()).abs())
        .fold(0.0, f32::max);
    assert!(off < 1e-5, "in a room: {off}");
    // A solo left on is no part of it, and a muted track stays silent.
    let left_on = BAND_SONG.replace("name=\"Pad\"", "name=\"Pad\" solo=1");
    assert!(alone(&left_on, "bass") == parts[0]);
    let muted = BAND_SONG.replace("name=\"Bass\"", "name=\"Bass\" mute=1");
    assert_eq!(loudest(&alone(&muted, "bass")), 0.0);
    let refused = render(BAND, BAND_SONG, &["--only", "drums"]).unwrap_err();
    assert!(
        refused.contains("the song has no track 'drums'"),
        "{refused}"
    );
    // A served patch writes the same file.
    let out = scratch.path("alone.wav");
    let patch = scratch.write("band.oj", BAND);
    scratch.write("band.oj.song", BAND_SONG);
    let (ok, text) = oj(&[
        "render", &patch, "--song", "--tail", "1", "--only", "lead", "--out", &out,
    ]);
    assert!(ok, "{text}");
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let (line, said) = client.render("render song tail=1 only=lead");
    assert!(line.starts_with("rendered "), "{line} {said:?}");
    let (_, file, _) = rendered(&line);
    assert!(std::fs::read(file).unwrap() == std::fs::read(&out).unwrap());
    // And the patch goes on with its master and all its tracks.
    let (line, _) = client.render("render song tail=1");
    let whole = wav(&std::fs::read(rendered(&line).1).unwrap()).3;
    assert!(whole == mastered);
}

#[test]
fn oj_render_reads_its_settings_as_a_served_engine_does() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("alike");
    let patch = scratch.write("wide.oj", WIDE);
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    // 0.005 s at 44.1 kHz is 220.5 frames: read as a 32-bit float it is
    // a hair under, and rounds to one frame fewer.
    let (line, _) = client.render("render 0.005 rate=44100 bits=24");
    let (_, file, fields) = rendered(&line);
    let out = scratch.path("cli.wav");
    let args = [
        "render",
        &patch,
        "--seconds",
        "0.005",
        "--rate",
        "44100",
        "--bits",
        "24",
        "--out",
        &out,
    ];
    let (ok, text) = oj(&args);
    assert!(ok, "{text}");
    assert!(
        std::fs::read(&out).unwrap() == std::fs::read(&file).unwrap(),
        "frames={}",
        fields["frames"]
    );
    // A rate a render is not made at is refused, as the engine refuses it.
    let args = [
        "render",
        &patch,
        "--rate",
        "2000000000",
        "--bits",
        "24",
        "--out",
        &out,
    ];
    let (ok, text) = oj(&args);
    assert!(
        !ok && text.contains("the rate is a whole number of Hz"),
        "{text}"
    );
    // So is a length and tail too long together, before anything runs.
    let began = Instant::now();
    let (line, _) = client.render("render 2000 tail=1000 rate=384000");
    assert!(
        line.contains("failed") && line.contains("with its tail reaches more than"),
        "{line}"
    );
    assert!(
        began.elapsed() < Duration::from_secs(60),
        "{:?}",
        began.elapsed()
    );
    // And a length shorter than a frame: there is no file to make.
    let (line, _) = client.render("render 0.00001");
    assert!(
        line.contains("failed") && line.contains("less than a frame"),
        "{line}"
    );
}

#[test]
fn a_render_says_what_it_leaves_out_of_a_live_patch() {
    let _shared = quiet::beside();
    let scratch = Scratch::new("live");
    // A sound card's input is not heard in a render: it hears silence and
    // says so, as `oj render` does without --input-file.
    let patch = scratch.write(
        "listen.oj",
        "node mic audio.in\nnode tone audio.sine freq=440 level=0.2\nnode mix audio.mix\nnode out audio.out\n\
         wire mic.audio -> mix.a\nwire tone.audio -> mix.b\nwire mix.audio -> out.audio\n",
    );
    let _serving = Serving::start(&patch);
    let mut client = Client::new(&patch);
    let (line, said) = client.render("render 0.25");
    assert!(line.starts_with("rendered 1 "), "{line}");
    assert!(
        said.iter()
            .any(|l| l.starts_with("render 1 note ") && l.contains("audio.in hears silence")),
        "{said:?}"
    );
}
