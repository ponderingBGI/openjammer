//! The Openjammer host library behind the `oj` command.
//!
//! [`kinds`] finds kind folders and builds them, [`sandbox`] runs them, and
//! [`render`] ties both to the core's engine on the offline clock. [`trust`]
//! pins the kinds of a patch and [`freeze`] keeps them, built, beside it.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod blobs;
pub mod canvas;
pub mod confine;
pub mod flac;
pub mod freeze;
pub mod group;
pub mod hash;
pub mod history;
pub mod input;
pub mod kinds;
pub mod layout;
pub mod make;
pub mod midi;
/// Notes played live (`keys.in`, `midi.in`): shared with the core in a page.
pub use oj_notes as notes;
pub mod play;
pub mod plugins;
pub mod png;
pub mod prebuilt;
pub mod recorder;
pub mod render;
pub mod sandbox;
pub mod serve;
pub mod sound;
pub mod sounds;
pub mod sync;
pub mod timeline;
pub mod trust;
pub mod wav;
pub mod worker;
pub mod ws;

use kinds::Library;
use oj_core::{compile, Patch};
pub use oj_transport as transport;
pub use oj_transport::tempo;
use std::path::{Path, PathBuf};

/// Whether this process holds back native code (Safe Mode): set once by
/// `oj serve --safe`, never cleared.
static HELD_BACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Safe Mode, for a patch that keeps crashing its engine: from now on this
/// process starts no plugin host and no worker program. Plugin nodes play as
/// stubs (an effect lets its sound through, an instrument is silent) and a
/// job run by a worker fails without starting it; everything else runs as
/// usual. It only takes away: nothing refused without it runs with it, and it
/// cannot be turned off again in the same process.
pub fn hold_back_native_code() {
    HELD_BACK.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Whether [`hold_back_native_code`] was called in this process.
pub fn native_code_held_back() -> bool {
    HELD_BACK.load(std::sync::atomic::Ordering::SeqCst)
}

/// Why a plugin or a worker does not run in Safe Mode, as clients hear it.
pub const HELD_BACK_WHY: &str = "held back in Safe Mode";

/// Set when this process was asked to stop by Ctrl-C (SIGINT) or SIGTERM,
/// once [`catch_stop_signals`] was called.
static STOP_ASKED: std::sync::OnceLock<std::sync::Arc<std::sync::atomic::AtomicBool>> =
    std::sync::OnceLock::new();

/// The process groups of the workers running now, which a second Ctrl-C
/// kills before the process ends.
static WORKER_GROUPS: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());

/// What a second Ctrl-C prints before the process ends: a line on the
/// standard output (`oj make --json`'s report), or on the error output.
static LAST_WORDS: std::sync::OnceLock<(String, bool)> = std::sync::OnceLock::new();

/// A worker leading the process group `group` started (`true`) or ended.
pub(crate) fn worker_group(group: u32, running: bool) {
    let mut groups = WORKER_GROUPS.lock().unwrap_or_else(|e| e.into_inner());
    match running {
        true => groups.push(group),
        false => groups.retain(|g| *g != group),
    }
}

/// Say `line` if a second Ctrl-C ends the process (on the standard output
/// when `out`). Only the first line given is kept.
pub fn last_words(line: String, out: bool) {
    let _ = LAST_WORDS.set((line, out));
}

/// From now on Ctrl-C and SIGTERM do not end this process at once: they set
/// a flag that `oj serve` and `oj make` look at, so that they end their
/// workers' jobs and say what they did before they end. A second one ends
/// the process at once, with exit code 130: every worker's process group
/// is killed first, so nothing it started runs on, and the
/// [`last_words`] are said. Returns the flag.
pub fn catch_stop_signals() -> std::sync::Arc<std::sync::atomic::AtomicBool> {
    let flag = STOP_ASKED.get_or_init(Default::default).clone();
    #[cfg(unix)]
    {
        static WATCHING: std::sync::Once = std::sync::Once::new();
        let asked = flag.clone();
        WATCHING.call_once(move || {
            use signal_hook::consts::{SIGINT, SIGTERM};
            let Ok(mut signals) = signal_hook::iterator::Signals::new([SIGINT, SIGTERM]) else {
                return;
            };
            let _ = std::thread::Builder::new()
                .name("oj-stop-signals".to_string())
                .spawn(move || {
                    for _ in signals.forever() {
                        if !asked.swap(true, std::sync::atomic::Ordering::SeqCst) {
                            continue;
                        }
                        let groups = WORKER_GROUPS.lock().unwrap_or_else(|e| e.into_inner());
                        for group in groups.iter() {
                            if let Some(pid) = rustix::process::Pid::from_raw(*group as i32) {
                                let _ = rustix::process::kill_process_group(
                                    pid,
                                    rustix::process::Signal::KILL,
                                );
                            }
                        }
                        if let Some((line, out)) = LAST_WORDS.get() {
                            use std::io::Write;
                            match out {
                                true => {
                                    let mut out = std::io::stdout().lock();
                                    let _ = writeln!(out, "{line}");
                                    let _ = out.flush();
                                }
                                false => eprintln!("{line}"),
                            }
                        }
                        std::process::exit(130);
                    }
                });
        });
    }
    flag
}

/// The flag [`catch_stop_signals`] sets, or a flag of its own that nothing
/// sets when it was not called.
pub fn stop_flag() -> std::sync::Arc<std::sync::atomic::AtomicBool> {
    STOP_ASKED.get().cloned().unwrap_or_default()
}

/// Whether Ctrl-C or SIGTERM asked this process to stop (see
/// [`catch_stop_signals`]).
pub fn stop_asked() -> bool {
    STOP_ASKED
        .get()
        .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::SeqCst))
}

/// Frames per block on the offline clock.
pub const BLOCK: usize = 64;

/// How often the main clock ticks, in Hz.
pub const MAIN_RATE: f32 = 60.0;

/// A patch file that parsed, with the kinds it can see.
pub struct Loaded {
    /// The patch.
    pub patch: Patch,
    /// Kinds visible from the patch's folder.
    pub library: Library,
    /// Where the patch file is, which says where its stored bytes are.
    pub path: PathBuf,
}

/// Read a patch file and find its kinds. Problems come back as lines ready to
/// print, each starting with the file name.
pub fn load(path: &Path, extra_kinds: &[PathBuf]) -> Result<Loaded, Vec<String>> {
    let text =
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    parse(path, &text, extra_kinds)
}

/// Read a patch's text knowing its kinds, so that a `kind` line drops what
/// does not fit the new kind as it did when it was made. Problems come
/// back as lines starting with the file name.
pub fn read_patch(path: &Path, text: &str, kinds: &oj_core::Kinds) -> Result<Patch, Vec<String>> {
    let name = path.display();
    Patch::parse_with(text, kinds).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })
}

/// The kinds a patch at `path` sees, as the core wants them.
pub fn kinds_of(path: &Path, extra_kinds: &[PathBuf]) -> oj_core::Kinds {
    Library::discover(&kinds::roots(Some(path), extra_kinds)).specs()
}

/// [`load`] for text already read from `path`, so a caller that rewrites the
/// file checks exactly the text it builds on.
pub fn parse(path: &Path, text: &str, extra_kinds: &[PathBuf]) -> Result<Loaded, Vec<String>> {
    let mut library = Library::discover(&kinds::roots(Some(path), extra_kinds));
    let patch = read_patch(path, text, &library.specs())?;
    // A patch whose kinds are not trusted as they are does not load, and
    // what loads is built from the versions that were looked at.
    let untrusted = trust::hold(path, &patch, &mut library);
    if !untrusted.is_empty() {
        return Err(untrusted);
    }
    Ok(Loaded {
        patch,
        library,
        path: path.to_path_buf(),
    })
}

/// Put an op on the end of the text of a patch or a layout.
///
/// A `set` takes the place of an earlier `set` of the same input when only
/// `set` lines that this function wrote lie between them: those do not
/// depend on each other, so the file holds the same patch. A value that is
/// turned, or a node that is dragged, then leaves one line and not one for
/// every step. A line that a person wrote differently is never touched.
pub fn add_op(text: &mut String, op: &oj_core::Op) {
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    if let oj_core::Op::Set { port, .. } = op {
        let mut end = text.len();
        while end > 0 {
            let start = text[..end - 1].rfind('\n').map_or(0, |at| at + 1);
            let line = &text[start..end - 1];
            // Only a line as this function writes it is looked at.
            let earlier = match oj_core::Op::parse(line) {
                Ok(Some(oj_core::Op::Set { port, value })) => Some((port, value)),
                _ => None,
            };
            let Some((earlier, value)) = earlier else {
                break;
            };
            if format!("set {earlier} {value}") != line {
                break;
            }
            if earlier == *port {
                text.replace_range(start..end, "");
                break;
            }
            end = start;
        }
    }
    text.push_str(&format!("{op}\n"));
}

/// Replace a file's contents in one step: the new text is written beside the
/// file and moved over it, so a failed write leaves the old file whole.
pub fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut beside = path.as_os_str().to_owned();
    beside.push(format!(".{}.tmp", std::process::id()));
    let beside = PathBuf::from(beside);
    // `create_new` refuses a name that already exists, so this never writes
    // through a link someone left at that name, and never removes their file.
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&beside)?;
    let written = file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| std::fs::rename(&beside, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&beside);
    }
    written
}

/// Held while a file is read, changed and replaced, so that two writers do
/// not both start from the same text and one of them loses its change. The
/// file is free again when this is dropped.
pub struct Turn(#[allow(dead_code)] std::fs::File);

/// Wait for a turn at changing a file. Every writer of a patch or a layout
/// takes one: `oj op`, `oj layout`, `oj merge` and the service of `oj serve`.
///
/// The lock is a file of its own, named after the path of the file it stands
/// for and kept in `~/.cache/openjammer/locks` (or the temporary folder when
/// there is no home), because the file itself is replaced by every write and
/// a lock on it would be a lock on the old copy.
pub fn turn(path: &Path) -> std::io::Result<Turn> {
    let file = lock_file(path)?;
    file.lock()?;
    Ok(Turn(file))
}

/// Take the turn at `path` if nobody holds it, without waiting: `None`
/// when it is held.
pub fn try_turn(path: &Path) -> std::io::Result<Option<Turn>> {
    let file = lock_file(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(Turn(file))),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// The file an engine serving the patch at `patch` holds the lock of for
/// as long as it serves: `<patch>.serving`, in the patch's folder as the
/// system names it, so that every engine that opens the patch there finds
/// the same file, whatever its `HOME` or working folder, and whatever
/// link to the folder it came by. The file stays when the engine ends:
/// taking it away could let two engines lock two files of one name.
pub fn serving(patch: &Path) -> std::io::Result<PathBuf> {
    let folder = patch.parent().filter(|p| !p.as_os_str().is_empty());
    let folder = std::fs::canonicalize(folder.unwrap_or(Path::new(".")))?;
    let mut name = patch.file_name().unwrap_or_default().to_owned();
    name.push(".serving");
    Ok(folder.join(name))
}

/// Take the turn at serving the patch at `patch` if no engine holds it,
/// without waiting: `None` when one does. The system lets go of it when
/// the engine ends, however it ends. There is one lock for a patch, its
/// file beside it: in a folder where it cannot be made, it is taken when
/// it is there already, and otherwise the patch is not served, since no
/// other lock would keep out an engine that can make it.
pub fn try_serve(patch: &Path) -> std::io::Result<Option<Turn>> {
    let at = serving(patch)?;
    let made = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&at);
    let file = match made {
        Ok(file) => file,
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem
            ) =>
        {
            std::fs::File::open(&at).map_err(|_| e)?
        }
        Err(e) => return Err(e),
    };
    match file.try_lock() {
        Ok(()) => Ok(Some(Turn(file))),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// The file whose lock stands for `path`.
fn lock_file(path: &Path) -> std::io::Result<std::fs::File> {
    let folder = path.parent().filter(|p| !p.as_os_str().is_empty());
    let folder = std::fs::canonicalize(folder.unwrap_or(Path::new(".")))?;
    let whole = folder.join(path.file_name().unwrap_or_default());
    let mut name = hash::Sha256::default();
    name.update(whole.as_os_str().as_encoded_bytes());
    let locks = match std::env::var_os("HOME") {
        Some(home) if !home.is_empty() => Path::new(&home).join(".cache/openjammer/locks"),
        _ => std::env::temp_dir().join("openjammer-locks"),
    };
    std::fs::create_dir_all(&locks)?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(locks.join(format!("{}.lock", hash::hex(&name.finish()))))?;
    Ok(file)
}

/// Where the results of jobs are kept between runs: the folder in
/// `OJ_STORE`, or `~/.cache/openjammer/results`. An empty `OJ_STORE` keeps
/// them for the length of a run only.
pub fn results_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_STORE") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            let home = std::env::var_os("HOME")?;
            Some(Path::new(&home).join(".cache/openjammer/results"))
        }
    }
}

/// The longest render, in frames: what a WAV file's 32-bit sizes can hold.
pub const MAX_FRAMES: usize = (u32::MAX as usize - 36) / 4;

/// What a render produced.
pub struct Rendered {
    /// Samples received by `audio.out` nodes: for each frame one sample per
    /// channel.
    pub samples: Vec<f32>,
    /// How many channels the samples have.
    pub channels: usize,
    /// What `ctl.probe` nodes read, one entry per tick in time order.
    pub probes: Vec<Probe>,
    /// What `ctl.print` nodes read, one entry each time a text changed.
    pub prints: Vec<Print>,
    /// The last picture each `picture.out` node read, by node id. A node
    /// that never read a picture with pixels is left out.
    pub pictures: Vec<Picture>,
    /// Nodes silenced because their kind failed.
    pub faults: Vec<String>,
    /// Stored bytes the patch names that were missing or damaged: the
    /// inputs that name them were empty.
    pub lacking: Vec<String>,
    /// What the plugin nodes had to say: a plugin that is missing here, or
    /// native code that ran.
    pub plugins: Vec<String>,
    /// How many jobs ran, and how many were answered from kept results.
    pub jobs: (usize, usize),
    /// How many frames late the patch's sound came out, for the plugins
    /// and other kinds in it that are late: the render ran that much longer
    /// and left that much out at its start, so the file lines up with the
    /// patch's own time.
    pub latency: u32,
    /// Time spent running blocks, excluding kind builds.
    pub took: std::time::Duration,
    /// Anything else the render has to say, such as an `audio.in` that
    /// heard nothing, or a transport's tempo map that could not be read.
    pub notes: Vec<String>,
    /// What the `audio.recorder` nodes recorded, in the order the takes
    /// ended.
    pub takes: Vec<recorder::Take>,
    /// Frames of sound in [`Rendered::samples`].
    pub frames: usize,
    /// Of those, the frames before the tail: the length asked for, or the
    /// frame the song ended on.
    pub main: usize,
}

/// One reading of a `ctl.probe` node.
pub struct Probe {
    /// When it was taken, in seconds from the start.
    pub seconds: f64,
    /// The probe's node id.
    pub node: String,
    /// Its inputs `a`, `b`, `c` and `d`.
    pub values: [f32; 4],
}

/// A text a `ctl.print` node read.
pub struct Print {
    /// When it was read, in seconds from the start.
    pub seconds: f64,
    /// The node's id.
    pub node: String,
    /// The text.
    pub text: String,
}

/// The last picture a `picture.out` node read.
pub struct Picture {
    /// The node's id.
    pub node: String,
    /// Pixels in a row.
    pub width: u32,
    /// Rows.
    pub height: u32,
    /// How many different pictures the node read during the render.
    pub changes: usize,
    /// 8-bit sRGB pixels with straight alpha, four bytes each, rows from the
    /// top.
    pub rgba: Vec<u8>,
}

/// Compile a patch and run it for `seconds` on the offline clock.
///
/// Time is counted in audio frames. A node with its own clock ticks at the
/// rate on its first input, after the audio block that contains the tick, so
/// it reads what the audio clock produced up to then. A tick is given the
/// frames until the next one. The main clock ticks [`MAIN_RATE`] times a
/// second in the same way. Clocks tick in time order, and before the first
/// tick every node on these clocks runs once for no frames.
pub fn render(loaded: &Loaded, seconds: f32, sample_rate: u32) -> Result<Rendered, Vec<String>> {
    render_hearing(loaded, seconds, sample_rate, None)
}

/// [`render`], with what the `audio.in` nodes hear: a sound at the render's
/// rate, from its first frame on, and silence after it. Without one they
/// hear silence, and the render says so.
///
/// This is `oj render`: it also keeps the manifests of the plugins the
/// patch uses beside it (see [`plugins::keep`]).
pub fn render_hearing(
    loaded: &Loaded,
    seconds: f32,
    sample_rate: u32,
    heard: Option<&wav::Sound>,
) -> Result<Rendered, Vec<String>> {
    let mut settings = render::Settings::new(sample_rate);
    settings.length = render::Length::Seconds(seconds as f64);
    plugins::keep(&loaded.path, &loaded.patch, &loaded.library);
    render_as(loaded, &settings, heard, None, &mut Watch::default())
}

/// What may look at a render as it runs, and stop it.
#[derive(Default)]
pub struct Watch<'a> {
    /// Set from anywhere to stop the render between two blocks: it then
    /// ends with the problem [`CANCELLED`].
    pub cancel: Option<&'a std::sync::atomic::AtomicBool>,
    /// Told after every block the frames of the sound made so far, and how
    /// many it will have in all when that is known (a render of a song
    /// knows once its transport reaches the end), else a guess.
    pub progress: Option<&'a mut dyn FnMut(usize, usize)>,
}

/// What a node other than the sound said in a block of a render.
enum Said {
    Probe(u32, [f32; 4]),
    Print(u32, oj_core::Blob),
    Picture(u32, oj_core::Blob),
}

/// The problem a render that was cancelled ends with.
pub const CANCELLED: &str = "the render was cancelled";

/// Run a patch on the offline clock as `settings` ask: for a length in
/// seconds, or until the transport reaches the end of the song, and then
/// the tail. `song` is the text of the song file as it is to be played; with
/// none it is read from beside the patch. The rate, bits and format of
/// `settings` are the caller's to write with [`render::encode`]; the rate is
/// the one the patch runs at here.
///
/// The render starts the patch afresh, as `oj render` does: what a served
/// patch holds as it runs (its nodes' state, the notes held, the place of
/// its transport) is not in it. It never reads a sound card: the `audio.in`
/// nodes hear `heard`, or silence. Plugins run in hosts of their own and
/// every block is waited for, and a job (a worker's too) is waited for, so
/// the same patch always renders the same samples.
pub fn render_as(
    loaded: &Loaded,
    settings: &render::Settings,
    heard: Option<&wav::Sound>,
    song: Option<&str>,
    watch: &mut Watch<'_>,
) -> Result<Rendered, Vec<String>> {
    let sample_rate = settings.rate;
    if let Some(sound) = heard.filter(|sound| sound.rate != sample_rate) {
        return Err(vec![format!(
            "the input is at {} Hz and the render at {sample_rate} Hz: oj does not resample",
            sound.rate
        )]);
    }
    let frames_of = |seconds: f64| (seconds * sample_rate as f64).round();
    let most = |seconds: f64| {
        format!(
            "cannot render {seconds} s at {sample_rate} Hz: a render is at most {MAX_FRAMES} frames"
        )
    };
    let (main_end, tail) = (settings.length, settings.tail);
    let asked = match main_end {
        render::Length::Seconds(seconds) => {
            let frames = frames_of(seconds);
            if !(frames >= 0.0 && frames <= MAX_FRAMES as f64) {
                return Err(vec![most(seconds)]);
            }
            if frames < 1.0 {
                return Err(vec![format!(
                    "{seconds} s at {sample_rate} Hz is less than a frame: there is nothing to render"
                )]);
            }
            Some(frames as usize)
        }
        render::Length::Song => None,
    };
    let tail_frames = match tail {
        render::Tail::Seconds(seconds) => {
            let frames = frames_of(seconds);
            if !(frames >= 0.0 && frames <= MAX_FRAMES as f64) {
                return Err(vec![most(seconds)]);
            }
            frames as usize
        }
        render::Tail::Auto => frames_of(render::TAIL_MOST) as usize,
    };
    let program = compile(&loaded.patch, &loaded.library.specs())
        .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let nodes = program.nodes.clone();
    let hears = program.kinds.iter().any(|kind| kind == "audio.in");
    let mut notes = Vec::new();
    if hears && heard.is_none() {
        notes.push(
            "audio.in hears silence in a render: give it a sound with --input-file FILE.wav".into(),
        );
    }
    // The song beside the patch, which its `timeline.track` nodes play.
    let (song, problems) = match song {
        Some(text) => timeline::load_text(&loaded.path, text),
        None => timeline::load_file(&loaded.path),
    };
    // A render of the song follows the transport its tracks follow. A song
    // that cannot be read has no length: that is why it is refused. A render
    // of seconds plays the patch without it, and says so.
    let follow = match main_end {
        render::Length::Seconds(_) => None,
        render::Length::Song if !problems.is_empty() => return Err(problems),
        render::Length::Song => Some(song_follows(&program, &song)?),
    };
    notes.extend(problems);
    let mut player =
        play::Player::new(program, &loaded.library, sample_rate).map_err(|e| vec![e])?;
    player.sandbox.results.dir = results_dir();
    player.sandbox.set_song(timeline::Song::from_patch(&song));
    let mut store = blobs::Store::beside(&loaded.path);
    // The sounds its audio clips play, decoded before the first block.
    notes.extend(timeline::give_sounds(
        &mut player.sandbox.timeline,
        &mut store,
    ));
    let lacking = player
        .stock(&mut store)
        .iter()
        .map(|(hash, lack)| {
            let named = blobs::named(&loaded.patch);
            blobs::say_lack(&loaded.path, &store, hash, named.get(hash), lack)
        })
        .collect();
    // The sound comes out as late as the latest path; the render runs that
    // much longer and leaves it out at the start.
    let late = player.latency() as usize;
    player.sandbox.recorders.pre_roll = late;
    // Where the sound asked for ends, in frames of the file: known at once
    // for a length in seconds, and when the transport gets there for a song.
    let mut main = asked;
    // Where the file ends: known once the main part is, for a tail of
    // seconds, and when the sound has died away for an automatic one.
    let fixed_tail = matches!(tail, render::Tail::Seconds(_));
    let mut stop = main.filter(|_| fixed_tail).map(|m| m + tail_frames);
    // A length and tail that are both known and too long together are
    // refused before anything is run.
    if stop.is_some_and(|stop| stop + late > MAX_FRAMES) {
        return Err(vec![format!(
            "the render with its tail reaches more than {MAX_FRAMES} frames, the most a file holds"
        )]);
    }
    let quiet_needed = frames_of(render::QUIET_SECONDS) as usize;
    let quiet_level = render::QUIET_LEVEL;
    let mut quiet = 0usize;
    let mut looked = 0usize;
    let mut last_beat = f64::NEG_INFINITY;
    let mut probes = Vec::new();
    let mut prints: Vec<Print> = Vec::new();
    let mut shown: std::collections::HashMap<u32, oj_core::Blob> = Default::default();
    let mut seen: std::collections::BTreeMap<u32, (oj_core::Blob, usize)> = Default::default();
    let started = std::time::Instant::now();
    player.prime();
    loop {
        // Frames of the file made so far: the first `late` frames run are
        // left out of it.
        let made = player.done().saturating_sub(late);
        if stop.is_some_and(|stop| made >= stop) {
            break;
        }
        if watch
            .cancel
            .is_some_and(|c| c.load(std::sync::atomic::Ordering::Relaxed))
        {
            return Err(vec![CANCELLED.to_string()]);
        }
        let room = match stop {
            Some(stop) => stop + late - player.done(),
            None => BLOCK,
        };
        let frames = room.min(BLOCK);
        if player.done() + frames > MAX_FRAMES {
            return Err(vec![format!(
                "the render reached {MAX_FRAMES} frames, the most a file holds, before its end"
            )]);
        }
        if let Some(sound) = heard {
            let channels = sound.channels;
            let start = (player.done() * channels).min(sound.samples.len());
            let end = ((player.done() + frames) * channels).min(sound.samples.len());
            let block = &mut player.sandbox.input;
            block.channels = channels;
            block.samples.clear();
            block.samples.extend_from_slice(&sound.samples[start..end]);
            block.samples.resize(frames * channels, 0.0);
        }
        // What the other clocks said in the block, kept once it is known
        // where the sound asked for ends: it may end inside this block.
        let mut said: Vec<(f64, Said)> = Vec::new();
        player.advance(frames, &mut |sandbox, seconds| {
            let probed = sandbox.probed.drain(..).map(|(n, v)| Said::Probe(n, v));
            let printed = sandbox.printed.drain(..).map(|(n, b)| Said::Print(n, b));
            let pictured = sandbox.pictured.drain(..).map(|(n, b)| Said::Picture(n, b));
            said.extend(probed.chain(printed).chain(pictured).map(|s| (seconds, s)));
        });
        // A song ends where its transport reaches the end of its last clip,
        // on the frame the transport plays that beat on.
        if let (None, Some((transport, end))) = (main, &follow) {
            let found = player.sandbox.transports.get(transport).ok_or_else(|| {
                vec![format!(
                    "the transport {transport} does not run, so the song has no time"
                )]
            })?;
            {
                let beat = found.position();
                let playing = matches!(
                    found.motion(),
                    transport::Motion::Playing | transport::Motion::Counting { .. }
                );
                if beat < last_beat - 1e-9 {
                    return Err(vec![format!(
                        "the transport {transport} went back to beat {beat:.3} before the song's end at beat {end:.3} (a loop or a seek): turn its loop off, or render a length in seconds"
                    )]);
                }
                last_beat = beat;
                if beat >= *end {
                    let map = found.map();
                    let over = (map.frame_at(beat) - map.frame_at(*end)).clamp(0, frames as i64);
                    let at = player.done() - over as usize;
                    main = Some(at);
                    if fixed_tail {
                        stop = Some(at + tail_frames);
                    }
                } else if !playing {
                    return Err(vec![format!(
                        "the transport {transport} stands still at beat {beat:.3}, before the song's end at beat {end:.3}: a render plays it from the start only when its autoplay is on"
                    )]);
                }
            }
        }
        // Past the end asked for, the other clocks are not kept: the frames
        // run on for latency and the tail give sound only.
        for (seconds, what) in said {
            if main.is_some_and(|m| (seconds * sample_rate as f64).round() >= m as f64) {
                continue;
            }
            match what {
                Said::Probe(node, values) => probes.push(Probe {
                    seconds,
                    node: nodes[node as usize].clone(),
                    values,
                }),
                Said::Print(node, blob) => {
                    if shown.get(&node) != Some(&blob) {
                        prints.push(Print {
                            seconds,
                            node: nodes[node as usize].clone(),
                            text: String::from_utf8_lossy(&blob).into_owned(),
                        });
                        shown.insert(node, blob);
                    }
                }
                Said::Picture(node, blob) => match seen.get_mut(&node) {
                    Some((last, _)) if *last == blob => {}
                    Some((last, changes)) => (*last, *changes) = (blob, *changes + 1),
                    None => drop(seen.insert(node, (blob, 1))),
                },
            }
        }
        // An automatic tail ends once the sound past the main part has been
        // quiet long enough, or at its longest.
        if let (Some(m), false) = (main, fixed_tail) {
            let made = player.done().saturating_sub(late);
            let channels = player.sandbox.channels.max(1);
            let from = (late + m.max(looked)) * channels;
            let to = player.sandbox.output.len();
            if from < to {
                let peak = player.sandbox.output[from..to]
                    .iter()
                    .fold(0f32, |p, s| p.max(s.abs()));
                if peak < quiet_level {
                    quiet += (to - from) / channels;
                } else {
                    quiet = 0;
                }
                looked = made;
            }
            if made >= m && (quiet >= quiet_needed || made >= m + tail_frames) {
                stop = Some(made.min(m + tail_frames));
            }
        }
        if let Some(progress) = watch.progress.as_mut() {
            let made = player.done().saturating_sub(late);
            let guess = match (stop, main, &follow) {
                (Some(stop), _, _) => stop,
                (None, Some(m), _) => m + tail_frames.min(frames_of(2.0) as usize),
                (None, None, Some((transport, end))) => {
                    let beat = player
                        .sandbox
                        .transports
                        .get(transport)
                        .map_or(0.0, |t| t.position());
                    let more = if fixed_tail { tail_frames } else { 0 };
                    if beat > 0.0 {
                        (player.done() as f64 * end / beat) as usize + more
                    } else {
                        made + more + 1
                    }
                }
                (None, None, None) => made + 1,
            };
            progress(made, guess.max(made));
        }
    }
    let sandbox = &mut player.sandbox;
    let took = started.elapsed();
    // A take still recording when the render ends is ended there.
    sandbox.recorders.finish(sample_rate);
    let stopped = sandbox.plugins.stopped.drain(..);
    let stopped: Vec<String> = stopped
        .map(|(node, why)| format!("node '{node}' stopped: {why}"))
        .collect();
    sandbox.faults.extend(stopped);
    notes.append(&mut sandbox.transports.problems);
    let pictures = seen
        .into_iter()
        .filter_map(|(node, (blob, changes))| {
            let (width, height) = sandbox::picture_size(&blob).filter(|size| size.0 > 0)?;
            Some(Picture {
                node: nodes[node as usize].clone(),
                width,
                height,
                changes,
                rgba: blob[sandbox::PICTURE_HEAD..].to_vec(),
            })
        })
        .collect();
    let mut samples = std::mem::take(&mut sandbox.output);
    samples.drain(..(late * sandbox.channels).min(samples.len()));
    let length = stop.unwrap_or(0);
    samples.truncate(length * sandbox.channels);
    Ok(Rendered {
        probes,
        prints,
        pictures,
        samples,
        latency: late as u32,
        channels: sandbox.channels,
        faults: std::mem::take(&mut sandbox.faults),
        plugins: std::mem::take(&mut sandbox.plugins.notes),
        lacking,
        jobs: (sandbox.results.ran, sandbox.results.reused),
        took,
        notes,
        takes: std::mem::take(&mut sandbox.recorders.made),
        frames: length,
        main: main.unwrap_or(length),
    })
}

/// The transport a render of the song follows, and the beat the song ends
/// on: the transport the first of the song's tracks follows, or the
/// patch's one transport. Refused with why when the song has no clip or
/// the patch no transport.
fn song_follows(program: &oj_core::Program, song: &Patch) -> Result<(String, f64), Vec<String>> {
    let end = timeline::end(song).ok_or_else(|| {
        vec!["the song has no clip, so it has no length: render a length in seconds".to_string()]
    })?;
    let kind = |k: u32| program.kinds[k as usize].as_str();
    let tracks = timeline::tracks(program, &|k| kind(k) == timeline::TRACK_KIND, &|k| {
        kind(k) == "ctl.transport"
    });
    // Only a track of the song counts: another timeline.track in the patch
    // plays nothing of it.
    let in_song = |node: &str| (song.nodes.iter()).any(|n| n.kind == "track" && n.id == node);
    let followed = (tracks.into_iter())
        .filter(|(node, _, _)| in_song(node))
        .find_map(|(_, transport, _)| transport);
    let transports: Vec<&String> = program
        .all_steps()
        .filter(|step| kind(step.kind) == "ctl.transport")
        .map(|step| &program.nodes[step.node as usize])
        .collect();
    let transport = match (followed, transports.as_slice()) {
        (Some(t), _) => t,
        (None, [one]) => (*one).clone(),
        (None, []) => {
            return Err(vec![
                "the patch has no ctl.transport, so the song has no time: render a length in seconds"
                    .to_string(),
            ])
        }
        (None, _) => {
            return Err(vec![
                "the patch has several transports and no timeline.track follows one: render a length in seconds"
                    .to_string(),
            ])
        }
    };
    Ok((transport, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_that_is_turned_leaves_one_line() {
        let mut text = String::from("# a song\nnode osc audio.saw freq=110\nnode lp audio.lowpass");
        let add = |text: &mut String, line: &str| {
            add_op(text, &oj_core::Op::parse(line).unwrap().unwrap());
        };
        for line in [
            "set osc.freq 120",
            "set lp.cutoff 300",
            "set osc.freq 130",
            "set lp.cutoff 400",
            "set osc.freq 140",
        ] {
            add(&mut text, line);
        }
        assert_eq!(
            text,
            "# a song\nnode osc audio.saw freq=110\nnode lp audio.lowpass\nset lp.cutoff 400\nset osc.freq 140\n"
        );
        // Whatever else lies between two sets keeps them both, and so does a
        // line that a person wrote in a way of their own.
        add(&mut text, "unset lp.cutoff");
        add(&mut text, "set osc.freq 150");
        assert!(
            text.ends_with("set osc.freq 140\nunset lp.cutoff\nset osc.freq 150\n"),
            "{text}"
        );
        let mut by_hand = String::from("set osc.freq 99   # the bass\n");
        add(&mut by_hand, "set osc.freq 100");
        assert_eq!(by_hand, "set osc.freq 99   # the bass\nset osc.freq 100\n");
        let patch = oj_core::Patch::parse(&text).unwrap();
        assert_eq!(patch.nodes.len(), 2, "the text is still a patch");
    }
}
