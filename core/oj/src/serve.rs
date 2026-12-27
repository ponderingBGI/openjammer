//! The engine as a service: one patch that keeps running while clients edit
//! it and watch it over a socket, one line at a time.
//!
//! A client says `hello oj 1` and then any of:
//!
//! - an op (`node`, `del`, `wire`, `unwire`, `set`, `unset`). The answer is
//!   the ops that undo it, one `undo <op>` line each, then `ok`; or the
//!   reasons it was refused, one `why <reason>` line each, then `refused`.
//! - `ops <op>; <op>; ...`: many ops as one edit, all or none, checked and
//!   written once. After its `undo` lines, those of the last op first, comes
//!   `undos <n> <n> ...`: how many of them each op has, in the ops' order.
//! - `watch <node.port>` and `unwatch <node.port>` for an output. The engine
//!   then says `value <node.port> <value>` whenever it changes, at most
//!   [`WATCH_RATE`] times a second: what a value is, the wave of a stream,
//!   or how many events there were and which notes are held.
//! - `patch`: the patch as `is <op>` lines. `kinds`: one `kind <json>` line
//!   per kind. `check`: whether the patch on disk and its kinds are in use.
//! - `sync`: the engine keeps a merge log from now on and answers every
//!   edit so far as a `stamped <line>`. To this client it then says
//!   `stamped <line>` for each edit made here by anyone. `merge <line>` gives
//!   it an edit stamped elsewhere. Two engines, or an engine and a page,
//!   that pass each other these lines hold the same patch. The layout
//!   beside the patch goes the same way, as `layout stamped <line>` and
//!   `layout merge <line>`.
//! - `song`: the song beside the patch (`<patch>.song`, see
//!   [`crate::timeline`]) as `at <op>` lines. `song <op>` changes it, all or
//!   nothing, and is answered like an op, with `undo <op>` lines; everyone
//!   is then told `song <op>`, and the patch's `timeline.track` nodes play
//!   the song as it is now from the next block on.
//! - `record on [punch=<from>-<to>]`, `record off`, `record`: the
//!   timeline records what its armed `timeline.track` nodes hear while
//!   their transport plays (see [`crate::timeline`]). Each pass that ends
//!   goes into the song: everyone is told its `song <op>` lines and then
//!   `took <track> <clip> <source>`. A recording that starts or stops is
//!   told as `record on|off ...`. What is recorded is kept in a journal
//!   beside the song as it comes, and a take that was still being recorded
//!   when the engine was killed goes into the song when the patch is next
//!   served.
//! - `audio`: the device the patch plays on and what it has played, or
//!   `audio off` when it plays on none (with whether it records or rolls).
//! - `missing`: a `missing blob:<hash>...` line for each blob the patch
//!   names or the song plays whose bytes are not here. `fetch <hash>` answers with the bytes
//!   of a blob the patch names, in `blob <hash> <size> <offset> <base64>`
//!   lines of at most [`crate::blobs::PIECE`] bytes each. The same lines,
//!   said to the engine, give it the bytes of a blob it lacks: each is
//!   checked, and the whole against its hash.
//!   `fetch <hash> kept` gives a file beside the patch that it does not name
//!   too: a sound of the library, for the page to play it to the person.
//! - `group <kind> <node> <member> ...` makes the members into a kind made
//!   of a patch, kept beside the patch, with the node `node` of it in their
//!   place; `ungroup <node>` takes such a node apart; `inside <kind> ...`
//!   reads and changes the patch a kind of the project is made of (see
//!   [`crate::group`]).
//! - `workflow add <hash> [<name>]` makes the ComfyUI workflow a client
//!   kept beside the patch (`keep`) a kind there, and says which
//!   ([`crate::comfy::add`]): never a path, never a run.
//! - `stop` ends the service and `bye` ends the conversation.
//!
//! To every client the engine says `op <op>` for each op it took from anyone,
//! in order, `failed <reason>` when a node fails, `print <node> <text>` for
//! a `ctl.print`, `missing <blob>` once for each blob the patch names or the
//! song plays whose bytes are not here, `reloaded` when the patch file was changed by something
//! else and taken over, `song reloaded` when the song file was, `problem <reason>` when a file on disk or the sound
//! device could not be used, and `underrun <times> <milliseconds>` at most
//! once a second when the sound card was given silence because the engine
//! was late. The patch that last compiled keeps running through all of it.
//!
//! Played on a device ([`crate::sound`]), the patch keeps time with the
//! device: the engine runs ahead of it by the latency asked for. Without
//! one, it keeps time with the computer's clock and its sound is let go.

mod next;

use crate::card_level::{Levels, Place};
use crate::card_watch::{Left, Losses, Watch};
use crate::cost::Costs;
use crate::group::{layout_after, same_nodes, same_ports, InputAt};
use crate::hold::Hold;
use crate::input::Input;
use crate::kinds::{self, Library};
use crate::link::Link;
use crate::midi::{self, Midi};
use crate::notes::{Play, To, When};
use crate::play::Player;
use crate::sound::{self, Sound};
use crate::stage::{Playing, Stage};
use crate::trial::Trial;
use oj_core::{compile, diff, Clock, Const, Doc, Kinds, Op, Patch, Slot, Stamped};
use oj_timeline::host::undos_line;
use oj_wire::first;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};

/// What the `record` request and the news of a recording say:
/// `record on|off [punch=<from>-<to>]`.
fn record_line((on, punch): (bool, Option<(f64, f64)>)) -> String {
    match (on, punch) {
        (false, _) => "record off".to_string(),
        (true, None) => "record on".to_string(),
        (true, Some((from, to))) => format!("record on punch={from}-{to}"),
    }
}

/// How often the journal of a take says how far it has got.
const TAKE_PROGRESS: Duration = Duration::from_millis(100);

/// How often a watched port is reported at most, in Hz.
pub const WATCH_RATE: f64 = 30.0;
/// The version of the conversation, as said in `hello oj 1`.
pub const VERSION: u32 = 1;
/// Clients at once.
const CLIENTS: usize = 64;
/// How long a client may take to say its greeting. One that stays silent is
/// let go, so that connections nobody greets on cannot fill the service.
const GREETING: Duration = Duration::from_secs(3);
/// Messages a client may be behind before it is dropped. A message is a
/// line, or the lines said at once for one thing: the whole answer to a
/// request, or what the others are told of one change. One request puts
/// one message in each client's queue, so it never fills a queue on its
/// own, however many lines it has.
const BACKLOG: usize = 4096;
/// Lines (not messages) a client may be behind and still have its next
/// request answered.
/// Further behind, its requests wait until it has read: a client that asks
/// for many long answers at once and reads them is not let go for being
/// answered faster than it reads.
const BEHIND: usize = BACKLOG / 2;
/// Requests a client may have waiting for it to read. Past that it is let
/// go, as one that asks and never reads.
const ASKED_AHEAD: usize = BACKLOG;
/// The longest line a client may send, in bytes.
const LINE: u64 = 1 << 20;
/// How often the files on disk are looked at.
const LOOK: Duration = Duration::from_millis(150);
/// How many edits of a layout that cannot be read are kept for later.
const WAITING: usize = 10_000;
/// How long the sound system may take to list its devices for `devices`.
const LISTING_PATIENCE: Duration = Duration::from_secs(3);
/// Lines to a client that may wait behind its `devices` or `fetch` answers:
/// past that the answers not made yet are given up, and they are said.
const LISTING_HOLDS: usize = 1024;
/// Where this computer writes down its live nodes (`live <node> on`):
/// `OJ_LIVE`, or `~/.config/openjammer/live`. One line each: the node, a
/// tab, and the full path of its patch. A patch never says which of its
/// nodes are live, so a patch from someone else, a copy, or another
/// person's edit never makes this computer spend: on a fresh computer every
/// node starts not live.
pub fn live_file() -> PathBuf {
    match (std::env::var_os("OJ_LIVE"), std::env::var_os("HOME")) {
        (Some(file), _) => PathBuf::from(file),
        (None, Some(home)) => Path::new(&home).join(".config/openjammer/live"),
        (None, None) => PathBuf::from("openjammer-live"),
    }
}

/// The patch as [`live_file`] names it: its full path.
fn live_name(patch: &Path) -> String {
    let full = std::fs::canonicalize(patch).unwrap_or_else(|_| patch.to_path_buf());
    full.display().to_string()
}

/// The live nodes of the patch at `patch` on this computer.
fn read_live(patch: &Path) -> Vec<String> {
    let name = live_name(patch);
    let text = std::fs::read_to_string(live_file()).unwrap_or_default();
    (text.lines())
        .filter_map(|line| line.split_once('\t'))
        .filter(|(_, of)| *of == name)
        .map(|(node, _)| node.to_string())
        .collect()
}

/// Write down that `node` of the patch at `patch` is live, or no longer:
/// in a turn of its own and replaced in one step, as the grants are.
fn write_live(patch: &Path, node: &str, on: bool) -> Result<(), String> {
    let entry = format!("{node}\t{}", live_name(patch));
    crate::change_file(&live_file(), |text| {
        let mut lines: Vec<&str> = text.lines().filter(|line| *line != entry).collect();
        if on {
            lines.push(&entry);
        }
        Ok(Some(lines.iter().map(|line| format!("{line}\n")).collect()))
    })
}

/// A change of the live nodes for [`write_live`], on a thread of its own
/// (one at a time, in the order asked): its number, the patch, the node,
/// and whether it is live.
type LiveWrite = (u64, PathBuf, String, bool);

/// Start the thread that writes the live nodes down, off the engine's
/// thread: a slow disk, or another patch's engine in its turn, never holds
/// the sound. Each write is answered with [`Said::LiveKept`].
fn live_writer(back: Sender<Said>) -> Option<Sender<LiveWrite>> {
    let (tx, rx) = std::sync::mpsc::channel::<LiveWrite>();
    std::thread::Builder::new()
        .name("oj live".into())
        .spawn(move || {
            for (id, patch, node, on) in rx {
                let kept = write_live(&patch, &node, on);
                if back.send(Said::LiveKept(id, node, on, kept)).is_err() {
                    break;
                }
            }
        })
        .ok()?;
    Some(tx)
}

/// The person's add-ons as last read or written here, or why their file
/// cannot be read. Whoever reads or writes that file holds this meanwhile
/// and says what it found before letting go, so that the engine hears of
/// every change once, and in order.
type KnownAddons = Arc<Mutex<Result<crate::addons::State, String>>>;

/// An `addon ...` to do: its client, its number, and what it asks.
type AddonAsk = (u64, u64, Vec<String>);

/// Start the thread that changes the person's add-ons, off the engine's
/// thread as the live nodes are, one at a time in the order asked. Each is
/// answered with [`Said::AddonDone`].
fn addon_writer(known: KnownAddons, back: Sender<Said>) -> Option<Sender<AddonAsk>> {
    let (tx, rx) = std::sync::mpsc::channel::<AddonAsk>();
    std::thread::Builder::new()
        .name("oj addons".into())
        .spawn(move || {
            for (client, id, ask) in rx {
                let ask: Vec<&str> = ask.iter().map(String::as_str).collect();
                let mut known = known.lock().unwrap_or_else(|e| e.into_inner());
                let done = crate::addons::change(&ask);
                if let Ok(now) = &done {
                    *known = Ok(now.clone());
                }
                if back.send(Said::AddonDone(client, id, done)).is_err() {
                    break;
                }
            }
        })
        .ok()?;
    Some(tx)
}

/// Where this computer writes down which `audio.out` nodes play on a sound
/// device of their own (`audio route`): `OJ_ROUTES`, or
/// `~/.config/openjammer/routes`. One line each: the node, a tab, the
/// device as the engine listed it, a tab, and the full path of its patch.
/// As with [`live_file`], a patch never says where its nodes play: devices
/// are this computer's, so a copy of the patch, or a person editing it from
/// another computer, never moves a node to a device.
pub fn routes_file() -> PathBuf {
    match (std::env::var_os("OJ_ROUTES"), std::env::var_os("HOME")) {
        (Some(file), _) => PathBuf::from(file),
        (None, Some(home)) => Path::new(&home).join(".config/openjammer/routes"),
        (None, None) => PathBuf::from("openjammer-routes"),
    }
}

/// The routes of the patch at `patch` on this computer, by node.
fn read_routes(patch: &Path) -> Vec<(String, String)> {
    let name = live_name(patch);
    let text = std::fs::read_to_string(routes_file()).unwrap_or_default();
    (text.lines())
        .filter_map(route_line)
        .filter(|(node, device, of)| *of == name && !node.is_empty() && !device.is_empty())
        .map(|(node, device, _)| (node.to_string(), device.to_string()))
        .collect()
}

/// A line of the routes file: the node, its device, and the patch, which is
/// the rest of the line, tabs and all.
fn route_line(line: &str) -> Option<(&str, &str, &str)> {
    let mut parts = line.splitn(3, '\t');
    Some((parts.next()?, parts.next()?, parts.next()?))
}

/// The routes file `text` without the lines of the patch named `name`.
fn routes_but(text: &str, name: &str) -> Vec<String> {
    (text.lines())
        .filter(|line| route_line(line).is_none_or(|(_, _, of)| of != name))
        .map(str::to_string)
        .collect()
}

/// Write down the routes of the patch at `patch`, in place of the ones it
/// had: in a turn of its own and replaced in one step, as the live nodes are.
fn write_routes(patch: &Path, routes: &[(String, String)]) -> Result<(), String> {
    let name = live_name(patch);
    crate::change_file(&routes_file(), |text| {
        let mut lines = routes_but(text, &name);
        lines.extend((routes.iter()).map(|(node, device)| format!("{node}\t{device}\t{name}")));
        Ok(Some(lines.iter().map(|line| format!("{line}\n")).collect()))
    })
}

/// The routes of a patch to write down: the patch, and each node with its
/// device.
type RoutesWrite = (PathBuf, Vec<(String, String)>);

/// The thread that writes the routes down, and where to send it a set.
type RoutesWriter = (Sender<RoutesWrite>, std::thread::JoinHandle<()>);

/// How long a stopping service waits for the routes asked for to be
/// written down: another engine may hold the file's turn meanwhile.
const ROUTES_PATIENCE: Duration = Duration::from_secs(3);

/// How long a stopping service waits for the files that clients sent to be
/// written down.
const KEEP_PATIENCE: Duration = Duration::from_secs(10);

/// Start the thread that writes the routes down, off the engine's thread,
/// one set at a time in the order asked. What could not be written comes
/// back as a problem to say. A service that stops waits for it a while
/// ([`ROUTES_PATIENCE`]).
fn routes_writer(back: Sender<Said>) -> std::io::Result<RoutesWriter> {
    let (tx, rx) = std::sync::mpsc::channel::<RoutesWrite>();
    let thread = std::thread::Builder::new()
        .name("oj routes".into())
        .spawn(move || {
            for (patch, routes) in rx {
                if let Err(e) = write_routes(&patch, &routes) {
                    let line = format!("problem the routes could not be kept: {e}");
                    if back.send(Said::Problem(line)).is_err() {
                        break;
                    }
                }
            }
        })?;
    Ok((tx, thread))
}

/// The jobs one press reached, each with what it came to so far.
type Reached = Vec<(String, Option<crate::sandbox::Pressed>)>;

/// The longest the service hears requests before it does its other work.
const LISTENS: Duration = Duration::from_millis(5);
/// How long a press may hold the requests that come after it, while its
/// node has not run yet (see `Service::press_holds`).
const PRESS_HOLDS: Duration = Duration::from_millis(250);

/// How long an edit may hold what played before it (see `Service::hold`).
const HELD_AT_MOST: Duration = Duration::from_secs(5);
/// How long a press may come to nothing before it is answered that it
/// waits (see `Sandbox::presses_late`): its client's later answers wait
/// behind it.
const PRESS_PATIENCE: Duration = Duration::from_secs(3);
/// How many `fetch` answers one client may wait for at once: what each
/// costs while it waits is a few words, its bytes are read when its turn
/// comes ([`FETCH_BYTES`]).
const FETCHES: usize = 1 << 16;
/// The bytes of the blobs the fetching thread is given at once, with the
/// answers it made that wait to be said: past that the next fetch waits
/// for room (one is always given, however large).
const FETCH_BYTES: usize = oj_core::abi::MAX_BLOB;
/// The longest presence a client may say with `here`, in bytes.
const HERE_BYTES: usize = 1024;
/// How many `here` lines a client may say a second, on average and at once:
/// a page that says more has the rest refused, so it cannot flood the others.
const HERE_RATE: f64 = 20.0;
const HERE_BURST: f64 = 20.0;

/// How to serve a patch.
pub struct Options {
    /// The patch file.
    pub patch: PathBuf,
    /// More folders of kinds.
    pub kinds: Vec<PathBuf>,
    /// Sample rate of the audio clock.
    pub sample_rate: u32,
    /// Listen on this TCP address of this computer instead of a socket file,
    /// such as `127.0.0.1:0`.
    pub tcp: Option<String>,
    /// Also listen for WebSocket clients, such as a page in a browser, on
    /// this TCP address of this computer.
    pub ws: Option<String>,
    /// Play the patch on this device. The patch then runs at the device's
    /// rate unless the settings name one.
    pub sound: Option<sound::Settings>,
    /// Hear this sound input in the patch's `audio.in` nodes, at the rate
    /// the patch runs at.
    pub input: Option<crate::input::Settings>,
    /// Where `midi.in` nodes find their devices: `None` is this computer's
    /// MIDI inputs, and a test gives [`crate::midi::Virtual`] devices.
    pub midi: Option<crate::midi::Maker>,
    /// A device, rate or input that cannot be opened or started when the
    /// service starts gives way to the default device at its own rate, or
    /// to no input, and the service says so, rather than not starting
    /// (`--or-default`). The desktop app starts the engine on the choices
    /// it remembers this way, so that a card that was unplugged since does
    /// not keep it from starting. A `--capture` that cannot be written
    /// still keeps it from starting.
    pub or_default: bool,
}

/// Where the WebSocket door of a served patch is written down: its address
/// and the word a client must say, in a file for the owner alone.
pub fn web_door(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".ws");
    PathBuf::from(name)
}

/// Where the service of a patch is found: the file beside the patch that is
/// its socket, or that holds its TCP address and the word a client must say.
pub fn meeting_point(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".sock");
    PathBuf::from(name)
}

/// A connection, as two halves that can live on two threads.
type Halves = (Box<dyn Read + Send>, Box<dyn Write + Send>);
/// A connection the engine took, with a way to end it for both halves.
type Taken = (Halves, Box<dyn Fn() + Send>);

enum Door {
    #[cfg(unix)]
    File(std::os::unix::net::UnixListener),
    Tcp(std::net::TcpListener),
    /// WebSocket conversations that are open, from [`welcome`].
    Web(Receiver<std::net::TcpStream>),
    /// A WebSocket door not yet let in on: [`greet_at`] welcomes it.
    Listening(std::net::TcpListener),
}

/// The most clients that may be opening a conversation with a WebSocket
/// door at one time. One more is not answered.
const OPENING: usize = 32;

/// Answer everyone who comes to a WebSocket door, each on a thread of its
/// own, and hand on those that opened a conversation. A browser fetches the
/// files of the canvas here and holds connections open that it may never
/// use, so one caller must not keep the next one waiting.
fn welcome(listener: std::net::TcpListener) -> Receiver<std::net::TcpStream> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let (open, opened) = mpsc::channel();
    let opening = std::sync::Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                // The door may be gone for good; do not spin on it.
                std::thread::sleep(Duration::from_millis(100));
                continue;
            };
            if opening.fetch_add(1, Ordering::SeqCst) >= OPENING {
                opening.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (open, opening) = (open.clone(), opening.clone());
            std::thread::spawn(move || {
                let _ = stream.set_nodelay(true);
                // The opening is short: whoever does not send it soon is
                // not waited for.
                let timed = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let is_open = timed.and_then(|()| crate::ws::handshake(&mut stream));
                opening.fetch_sub(1, Ordering::SeqCst);
                if matches!(is_open, Ok(true)) && stream.set_read_timeout(None).is_ok() {
                    let _ = open.send(stream);
                }
            });
        }
    });
    opened
}

impl Door {
    fn open(&self) -> std::io::Result<Taken> {
        match self {
            #[cfg(unix)]
            Door::File(listener) => {
                let (stream, _) = listener.accept()?;
                let (read, end) = (stream.try_clone()?, stream.try_clone()?);
                let end = move || drop(end.shutdown(std::net::Shutdown::Both));
                Ok(((Box::new(read), Box::new(stream)), Box::new(end)))
            }
            Door::Tcp(listener) => {
                let (stream, _) = listener.accept()?;
                let _ = stream.set_nodelay(true);
                let (read, end) = (stream.try_clone()?, stream.try_clone()?);
                let end = move || drop(end.shutdown(std::net::Shutdown::Both));
                Ok(((Box::new(read), Box::new(stream)), Box::new(end)))
            }
            Door::Listening(_) => Err(std::io::Error::other("the door is not let in on yet")),
            Door::Web(opened) => {
                let gone = |_| std::io::Error::other("the door is gone");
                let stream = opened.recv().map_err(gone)?;
                let end = stream.try_clone()?;
                let (read, write) = crate::ws::halves(stream)?;
                let end = move || drop(end.shutdown(std::net::Shutdown::Both));
                Ok(((Box::new(read), Box::new(write)), Box::new(end)))
            }
        }
    }
}

/// A word nobody can guess, for a door that any program on this computer
/// can knock on.
fn secret() -> String {
    use std::hash::{BuildHasher, Hasher};
    let word = || {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u64(std::process::id() as u64);
        hasher.finish()
    };
    format!("{:016x}{:016x}", word(), word())
}

/// A client's end of a conversation: lines to read and a place to write.
pub type Conversation = (BufReader<Box<dyn Read + Send>>, Box<dyn Write + Send>);

/// Connect to the service of a patch as a client, already greeted.
pub fn connect(patch: &Path) -> Result<Conversation, String> {
    let at = meeting_point(patch);
    let none = || {
        format!(
            "no engine is serving {} (start one with: oj serve {})",
            patch.display(),
            patch.display()
        )
    };
    let mut word = String::new();
    let (read, mut write): Halves = match std::fs::read_to_string(&at) {
        // A file with text in it holds a TCP address and the secret word.
        Ok(text) if !text.is_empty() => {
            let mut parts = text.split_whitespace();
            let address = parts.next().ok_or_else(none)?;
            word = parts.next().unwrap_or_default().to_string();
            let stream = std::net::TcpStream::connect(address).map_err(|_| none())?;
            let _ = stream.set_nodelay(true);
            let other = stream.try_clone().map_err(|e| e.to_string())?;
            (Box::new(other), Box::new(stream))
        }
        _ => {
            #[cfg(unix)]
            {
                let stream = std::os::unix::net::UnixStream::connect(&at).map_err(|_| none())?;
                let other = stream.try_clone().map_err(|e| e.to_string())?;
                (Box::new(other), Box::new(stream))
            }
            #[cfg(not(unix))]
            return Err(none());
        }
    };
    let mut read = BufReader::new(read);
    writeln!(write, "hello oj {VERSION} {word}").map_err(|e| e.to_string())?;
    let mut line = String::new();
    read.read_line(&mut line).map_err(|e| e.to_string())?;
    if line.trim() != format!("ok oj {VERSION}") {
        return Err(format!(
            "the engine serving {} did not take the greeting: {}",
            patch.display(),
            line.trim()
        ));
    }
    Ok((read, write))
}

/// Where the lines to one client go: to the thread that writes them, with
/// how many lines it has not written yet. A message in the queue may hold
/// many lines; the queue holds at most [`BACKLOG`] messages.
struct Outbox {
    lines: SyncSender<Message>,
    queued: Arc<AtomicUsize>,
}

/// What is said to a client at once: one line, or the lines of one thing
/// (the whole answer to a request, or what the others are told of one
/// change), with how many lines it is, so that nobody counts them.
#[derive(Clone)]
struct Message {
    text: String,
    lines: usize,
}

impl Message {
    fn one(line: String) -> Message {
        Message {
            text: line,
            lines: 1,
        }
    }

    fn all(lines: &[String]) -> Message {
        Message {
            text: lines.join("\n"),
            lines: lines.len(),
        }
    }
}

impl Outbox {
    /// Whether the client is too far behind to be answered now.
    fn behind(&self) -> bool {
        self.queued.load(Ordering::Relaxed) >= BEHIND
    }
}

/// What reaches the engine from the other threads.
enum Said {
    /// A client came in: its number, where to write to it, the word its
    /// door asks for, and whether that is the door for pages.
    Joined(u64, Outbox, String, bool),
    /// A line from a client, with the moment it arrived.
    Line(u64, String, Instant),
    Left(u64),
    /// The patch file was saved by something else: the text it holds now
    /// is the one known.
    File,
    /// The song file was saved by something else: the text it holds now
    /// is the one known.
    Song,
    /// The kinds on disk changed, or the pins or the grants did: the
    /// library read, the problems found, when the reading began, and the
    /// worker kinds allowed then (hashed on the watching thread, so that
    /// the engine's never does), and the written kinds' versions and
    /// whether they build (`None`: only the grants changed, so they did not).
    Kinds(
        Box<Library>,
        Vec<String>,
        Instant,
        BTreeSet<String>,
        Option<BTreeMap<String, kinds::WrittenVersion>>,
    ),
    /// The person's add-ons were changed by something else: as they are now.
    Addons(Result<crate::addons::State, String>),
    /// An `addon ...` was done, or could not be: for which client, which
    /// ask, and the add-ons then or why not.
    AddonDone(u64, u64, Result<crate::addons::State, String>),
    /// A change of the live nodes was written down, or could not be: its
    /// number, the node, whether it is live, and why not.
    LiveKept(u64, String, bool, Result<(), String>),
    /// A scan for plugins that a client asked for is done: what it found, and
    /// the kinds as read after it, from when on.
    Scanned(Result<(crate::plugins::Scanned, Box<Library>, Instant), String>),
    /// The sounds of the plugins a scan found are read.
    Sounds,
    /// The files a scan was to read first are read, and the scan goes on: the
    /// kinds of each, and all kinds as read then, from when on.
    Found(Vec<(PathBuf, Vec<String>)>, Box<Library>, Instant),
    /// A ComfyUI workflow was made a kind, or could not be: for which client,
    /// which ask, and the kind or why not.
    Workflow(u64, u64, Result<crate::comfy::add::Added, String>),
    /// The person's ComfyUI was found at this address, or is not there.
    ComfyUi(Option<String>),
    /// The sources of live video there are now, or why nobody can look.
    Videos(Result<Vec<String>, String>),
    /// A problem found off the engine's thread, to say to every client as
    /// it is: the routes could not be written down.
    Problem(String),
    /// The device chosen for this service, which was away at the start and
    /// which this look was for, is there now.
    Back(Weak<sound::Settings>),
    /// The sound devices were listed off the engine's thread, for the
    /// clients that asked `devices` meanwhile: which listing it was, and the
    /// outputs and inputs, or why they could not be listed.
    Listed(
        u64,
        Result<(Vec<sound::Device>, Vec<sound::Device>), String>,
    ),
    /// A `fetch` answered off the engine's thread: for which client, which
    /// fetch, and the `blob` lines or why not.
    Fetched(u64, u64, Result<Vec<String>, Vec<String>>),
    /// A `hash` made off the engine's thread: for which client, which ask,
    /// and the hash of the bytes the output held when it was asked, or why
    /// not.
    Hashed(u64, u64, Result<[u8; 32], Vec<String>>),
    /// What came of the bytes a client sent.
    Kept(Kept),
    /// What came of a sound a client asked to keep: its node, its number,
    /// and its hash and how many seconds it lasts.
    Taken(String, usize, Result<([u8; 32], f64), String>),
    /// What a render on a thread of its own did: which render, and what.
    Render(u64, Box<RenderNews>),
    /// The patch that comes after this one is ready, or cannot be played:
    /// which one that was made ready, and why not.
    Next(u64, Result<next::Ready, Vec<String>>),
    /// This patch comes after another now, and has what is the card's.
    Go(Box<next::Handed>),
}

/// What a render a client asked for has to say, from its thread.
enum RenderNews {
    /// Frames of the file made so far, how many it will have (or a guess),
    /// and its rate.
    Progress(usize, usize, u32),
    /// It is done and kept: what to say of it.
    Done(Box<RenderDone>),
    /// It could not be made, with why.
    Failed(Vec<String>),
    /// A client cancelled it.
    Cancelled,
}

/// A render kept beside the patch.
struct RenderDone {
    /// It was made to be listened to, and goes when the next one comes.
    passes: bool,
    hash: [u8; 32],
    /// The file it is kept in.
    file: PathBuf,
    /// The name for people, with its extension.
    name: String,
    settings: crate::render::Settings,
    frames: usize,
    main: usize,
    channels: usize,
    bytes: usize,
    level: crate::render::Level,
    /// What the render had to say: bytes that were missing, a plugin, a
    /// node that failed, an `audio.in` that heard silence.
    notes: Vec<String>,
}

/// A sound a node holds that a client asked to keep (`take`), while it is
/// read out of the node's state, a piece at a time.
struct Taking {
    node: String,
    /// Which of the node's sounds, counted from 1.
    number: usize,
    held: crate::wasm::Held,
    /// How many beats it has, 0 when that is not known.
    beats: f32,
    samples: Vec<f32>,
}

/// How many samples of one are read at once: the sound's thread waits for
/// no more than this.
const TAKES: usize = 1 << 16;

/// The render under way.
struct Rendering {
    id: u64,
    fate: Arc<Fate>,
    thread: std::thread::JoinHandle<()>,
}

/// Whether a render goes on, was cancelled or is being kept. Cancelling and
/// keeping shut each other out: a render a client was told is cancelled is
/// never kept, and one being kept is not said to be cancelled.
#[derive(Default)]
struct Fate {
    /// Set when it is cancelled: the render stops between two blocks.
    cancel: std::sync::atomic::AtomicBool,
    /// Set when its file starts being kept.
    kept: Mutex<bool>,
}

impl Fate {
    /// Cancel it, unless its file is being kept: whether it was cancelled.
    fn cancel(&self) -> bool {
        let kept = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        if !*kept {
            self.cancel.store(true, Ordering::SeqCst);
        }
        !*kept
    }

    /// Start keeping its file, unless it was cancelled: whether it may be.
    fn keep(&self) -> bool {
        let mut kept = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        *kept = !self.cancel.load(Ordering::SeqCst);
        *kept
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
}

/// How often a render says how far it has got, at most.
const RENDER_PROGRESS: Duration = Duration::from_millis(200);

/// The largest blob a served patch reads and checks on the engine's own
/// thread when an edit names it (about a millisecond); larger ones are read
/// beside it ([`Stocker`]).
const READ_IN_PLACE: u64 = 1 << 20;

/// Whether the file at `file` is small enough to read in place.
fn small_file(file: &Path) -> bool {
    std::fs::metadata(file).is_ok_and(|m| m.len() <= READ_IN_PLACE)
}

/// Reads the files of blobs a served patch names, and checks them against
/// their hash, on a thread of its own, one at a time.
struct Stocker {
    ask: std::sync::mpsc::Sender<([u8; 32], PathBuf)>,
    answers: std::sync::mpsc::Receiver<([u8; 32], Result<oj_core::Blob, crate::blobs::Lack>)>,
}

impl Stocker {
    /// Start the thread. None when no thread can be made.
    fn start() -> Option<Stocker> {
        let (ask, asked) = std::sync::mpsc::channel::<([u8; 32], PathBuf)>();
        let (answer, answers) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("oj-blob-reader".to_string())
            .spawn(move || {
                for (hash, file) in asked {
                    let read = crate::blobs::read_checked(&file, &hash);
                    if answer.send((hash, read)).is_err() {
                        break;
                    }
                }
            })
            .ok()?;
        Some(Stocker { ask, answers })
    }

    /// Ask for the file of `hash` to be read. False when the thread is gone.
    fn ask(&self, hash: [u8; 32], file: PathBuf) -> bool {
        self.ask.send((hash, file)).is_ok()
    }

    /// What was read since, without waiting.
    fn answers(&self) -> Vec<([u8; 32], Result<oj_core::Blob, crate::blobs::Lack>)> {
        self.answers.try_iter().collect()
    }
}

/// A result's picture kept beside the patch as a PNG file: for whom, the
/// picture's hash in the history, and the blob's hash or why there is none.
type KeptPicture = (u64, [u8; 32], Result<[u8; 32], String>);

/// An answer a client waits for that is made off the engine's thread (a
/// `devices` listing, a `fetch`), and what was said to it since it asked.
struct Waiting {
    what: Wait,
    /// For a fetch, cleared when its answer is no longer waited for (the
    /// client left, or it was given up), so its bytes are not read.
    wanted: Option<Arc<std::sync::atomic::AtomicBool>>,
    since: Instant,
    /// The answer, once made: said when the answers asked for before it
    /// have been.
    answer: Option<Vec<String>>,
    /// The lines said to the client since it asked, to be said after the
    /// answer so that answers keep their order. The requests are heard at
    /// once: a note off never waits for the sound system or the disk.
    held: Vec<Message>,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.unwanted();
    }
}

impl Waiting {
    /// A wait for `what` that begins now.
    fn now(what: Wait) -> Waiting {
        Waiting {
            what,
            wanted: None,
            since: Instant::now(),
            answer: None,
            held: Vec::new(),
        }
    }

    fn unwanted(&self) {
        if let Some(wanted) = &self.wanted {
            wanted.store(false, Ordering::SeqCst);
        }
    }
}

/// What a client waits for: which listing or fetch, so that a late answer
/// to one that was given up is not said.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Wait {
    Devices(u64),
    /// `audio route <node> <name>` for a name that is not listed yet,
    /// answered once the outputs were listed (see [`Service::route`]).
    Route(u64),
    Fetch(u64),
    /// The last piece of a large blob, answered once the bytes are checked
    /// and written down. They are, whether or not anyone waits for it.
    Keep(u64),
    /// A press (`make <node>`), answered once the node ran with the inputs
    /// it was pressed for.
    Make(u64),
    /// `live <node> on|off`, answered once it is written down, or could
    /// not be.
    Live(u64),
    /// `addon ...`, answered once it is written down, or could not be.
    Addon(u64),
    /// `workflow add ...`, answered once it is a kind, or cannot be one.
    Workflow(u64),
    /// `editor-open <node>` (true) or `editor-close <node>`, answered once
    /// the plugin that runs as this instance has done it, or could not.
    Editor(u32, bool),
}

/// An `audio route` that waits for the outputs to be listed: for whom, which
/// wait it is, and what is asked.
struct RouteAsked {
    client: u64,
    id: u64,
    node: String,
    device: String,
}

/// A `fetch` the fetching thread answers: for whom, which, and the bytes.
/// A `song sound` is answered there too, in the same turn and order: its
/// bytes are read, checked and decoded off the engine's thread. So is a
/// `hash`: the bytes of a 4096 square picture take a quarter of a second
/// to hash, which the sound cannot wait for.
struct Fetch {
    client: u64,
    id: u64,
    hex: String,
    hash: [u8; 32],
    bytes: Fetched,
    /// What it is answered with.
    asked: Asked,
    /// How many bytes it reads, as far as is known when it is asked for.
    cost: usize,
    /// Cleared when nobody waits for its answer any more.
    wanted: Arc<std::sync::atomic::AtomicBool>,
}

/// Where a `note` request to a node goes.
#[derive(PartialEq)]
enum Takes {
    /// The notes of a keyboard, each on its frame, told and recorded.
    Keyboard,
    /// The instrument that a track of the song plays.
    Track,
    /// The inputs of an instrument that is played by hand.
    Inputs(Vec<InputAt>),
}

/// What a [`Fetch`] is answered with.
#[derive(Clone, PartialEq, Eq)]
enum Asked {
    /// The bytes, as `blob` lines.
    Bytes,
    /// What the song says of the sound (`song sound`).
    Sound,
    /// Whether a file in the library is whole (`keep`).
    There,
    /// The hash of the bytes an output held (`hash <node.port>`): which.
    Hash(String),
}

/// Bytes a client sent, to be checked against their hash and kept.
struct Sent {
    client: u64,
    id: u64,
    hash: [u8; 32],
    bytes: Vec<u8>,
    /// The folder they are kept in.
    own: PathBuf,
    /// Whether an input named them as they came, and is to be given them.
    named: bool,
}

/// What came of [`Sent`] bytes.
struct Kept {
    client: u64,
    id: u64,
    hash: [u8; 32],
    size: usize,
    /// The bytes when an input named them, or why they were let go.
    made: Result<Option<oj_core::Blob>, String>,
}

/// The bytes of the outputs that `hash` asks not answered yet hold, all
/// clients together, counting each output's bytes once: past that a
/// `hash` is refused until they are answered. Each holds the bytes the
/// output had when it was asked, which the engine may have let go since.
const HASHING: usize = oj_core::abi::MAX_BLOB;

/// The fetches asked for that the fetching thread has not been given, in
/// the order they were asked for, and the bytes of those it was given
/// whose answers have not been said yet.
#[derive(Default)]
struct FetchQueue {
    waiting: std::collections::VecDeque<Fetch>,
    given: HashMap<u64, usize>,
    bytes: usize,
    /// The `hash` asks not answered yet, by fetch: the port asked for and
    /// the bytes it held then.
    hashing: Vec<(u64, String, oj_core::Blob)>,
    /// The bytes they hold, each output's bytes counted once.
    hashing_bytes: usize,
}

impl FetchQueue {
    /// The next fetch to give the fetching thread, while the bytes it was
    /// given leave room for it, or when it was given none. One nobody
    /// waits for any more is passed over.
    fn next(&mut self) -> Option<Fetch> {
        loop {
            let front = self.waiting.front()?;
            if !front.wanted.load(Ordering::SeqCst) {
                if let Some(passed) = self.waiting.pop_front() {
                    self.unhash(passed.id);
                }
                continue;
            }
            if self.bytes > 0 && self.bytes + front.cost > FETCH_BYTES {
                return None;
            }
            let fetch = self.waiting.pop_front()?;
            self.bytes += fetch.cost;
            self.given.insert(fetch.id, fetch.cost);
            return Some(fetch);
        }
    }

    /// A fetch given out is done with: its answer was said, or dropped.
    fn done(&mut self, id: u64) {
        if let Some(cost) = self.given.remove(&id) {
            self.bytes -= cost;
        }
        self.unhash(id);
    }

    /// Hold the bytes of `blob` for the `hash` ask `id` of `port`, unless
    /// that would hold more than [`HASHING`] bytes: whether it was taken.
    /// Bytes a `hash` ask holds already cost nothing more.
    fn hash(&mut self, id: u64, port: &str, blob: oj_core::Blob) -> bool {
        let held = (self.hashing.iter()).any(|(_, _, b)| oj_core::Blob::ptr_eq(b, &blob));
        let cost = if held { 0 } else { blob.len() };
        if self.hashing_bytes > 0 && self.hashing_bytes + cost > HASHING {
            return false;
        }
        self.hashing_bytes += cost;
        self.hashing.push((id, port.to_string(), blob));
        true
    }

    /// The port and the bytes of the `hash` ask `id`, while it is not done.
    fn hashed(&self, id: u64) -> Option<(String, oj_core::Blob)> {
        let found = self.hashing.iter().find(|(asked, ..)| *asked == id);
        found.map(|(_, port, blob)| (port.clone(), blob.clone()))
    }

    /// The `hash` ask `id` holds no bytes any more.
    fn unhash(&mut self, id: u64) {
        let Some(at) = self.hashing.iter().position(|(asked, ..)| *asked == id) else {
            return;
        };
        let (_, _, blob) = self.hashing.swap_remove(at);
        if !(self.hashing.iter()).any(|(_, _, b)| oj_core::Blob::ptr_eq(b, &blob)) {
            self.hashing_bytes -= blob.len();
        }
    }
}

/// Where the bytes of a fetch are.
enum Fetched {
    /// Read already, and checked as they were.
    Read(oj_core::Blob),
    /// In a file, to be read and checked against the hash.
    File(PathBuf),
    /// In the history of results in this folder.
    Result(PathBuf),
}

struct Client {
    out: Outbox,
    /// Whether its last edit (an op, `group`, `ungroup` or `inside`) was
    /// refused: `make <node> if-ok` right behind it then makes nothing.
    edit_refused: bool,
    /// Whether it is told what every MIDI device sends (`hear on`).
    hears: bool,
    /// Its requests that wait for it to read what it was told (see
    /// [`BEHIND`]), each with the moment it arrived.
    asked: std::collections::VecDeque<(String, Instant)>,
    greeted: bool,
    /// When it came in.
    since: Instant,
    /// The word this client must say in its greeting.
    word: String,
    /// Watched ports as the client wrote them, with what was last said.
    watches: Vec<(String, Option<String>)>,
    /// Whether it asked for the stamped form of every edit.
    synced: bool,
    /// Whether it came in at the WebSocket door: a page, which may be
    /// closed while a key is down.
    page: bool,
    /// The keys a page played that are still down: node, channel, key and
    /// row (0 for none), as a key one row lets go of may be down on another.
    /// They are let go when it leaves.
    down: Vec<(String, u8, u8, u8)>,
    /// The answers it waits for that are made off the engine's thread, in
    /// the order it asked, each with what was said to it after it.
    waiting: std::collections::VecDeque<Waiting>,
    /// What it last said of itself with `here` (a name, a pointer, what it
    /// has chosen), told to the others and to whoever asks `who`. Never
    /// written anywhere: it goes when the client does.
    here: Option<String>,
    /// How many `here` lines it may still say now, and when that was counted.
    here_budget: f64,
    here_counted: Instant,
}

struct Service {
    path: PathBuf,
    /// Where it was told to listen, over TCP and for pages.
    doors: [Option<String>; 2],
    /// The threads that serve other patches of this engine.
    threads: next::Threads,
    /// Makes the sound, while this patch has the card.
    playing: Option<Playing>,
    /// Another patch plays, and this one is ready to come after it.
    wings: Option<next::Wings>,
    /// The patch that comes after this one, how many were made ready, and
    /// the one that came, with its door: this one only rings out then.
    next: Option<next::Next>,
    nexts: u64,
    went_to: Option<(PathBuf, String)>,
    /// The text of the patch file as this service last read or wrote it.
    text: Arc<Mutex<String>>,
    /// How many saves of the patch file the watcher has read into the known
    /// text, counted while the text is held, and how many of them the patch
    /// that runs has taken in. Between the two the known text is ahead of
    /// the patch that runs.
    saves: Arc<AtomicU64>,
    saves_taken: u64,
    /// The patch's text with the edits a full disk kept from its file, and
    /// when it was last tried to save them.
    unsaved: Option<String>,
    unsaved_tried: Instant,
    /// The same for the song file beside it.
    song_text: Arc<Mutex<String>>,
    song_saves: Arc<AtomicU64>,
    song_saves_taken: u64,
    /// The song file as an op of the song wrote it last.
    song_written: Option<crate::timeline::Written>,
    patch: Patch,
    library: Library,
    specs: Arc<Kinds>,
    /// The kinds of the program that runs. They differ from `specs` while
    /// the kinds on disk do not compile with the patch.
    running: Arc<Kinds>,
    /// What plays, which the thread that makes the sound has too: held from
    /// the first touch until [`Hold::leave`].
    stage: Hold<Stage>,
    /// Who tries an instrument, and how many of those are on the stage.
    trier: Option<u64>,
    trials: usize,
    /// Reads and compiles kinds for the sandbox on the stage.
    looker: crate::looked::Looker,
    clients: HashMap<u64, Client>,
    /// What `ctl.print` nodes last showed, so that only a change is said.
    shown: HashMap<String, oj_core::Blob>,
    /// What the plugins' editors are changing, not made into ops yet or
    /// not told as one change yet.
    editing: HashMap<(String, crate::plugins::Param), Editing>,
    /// The client that last asked for each node's editor.
    hands: HashMap<String, u64>,
    /// Plugin nodes whose next touched control with no port gets one.
    learning: std::collections::HashSet<String>,
    /// Plugin nodes that may hold what the patch does not name yet, what
    /// keeps it, and why that failed last, by node.
    unkept: crate::states::Unkept,
    keeper: Option<crate::states::Keeper>,
    /// States beside the patch that it does not name yet, since someone else
    /// had its turn.
    unnamed: Vec<crate::states::Kept>,
    unkept_said: HashMap<String, String>,
    /// What one client, or every one, hears right before the ops of the edit
    /// that is being made, once it is.
    with_edit: Option<(Option<u64>, String)>,
    /// The sounds that plugins are to load once they have the state the patch
    /// names, and what was picked in them before is named, by node: the client
    /// that asked and when, and each its file and key.
    to_load: BTreeMap<String, (u64, Instant, [String; 2])>,
    /// What the editors gave the parameters of nodes inside groups, not set
    /// there yet, by node.
    inner_values: HashMap<String, InnerValues>,
    /// The controls held in their windows, and when each last moved.
    inner_held: HashMap<(String, crate::plugins::Param), Instant>,
    /// What takes back the values set there, until it is told as a step.
    inner_undo: BTreeMap<String, InnerUndo>,
    /// The states kept since the service started.
    states_made: BTreeSet<[u8; 32]>,
    /// Where a thread of the service gives back what it did: a scan.
    said: Sender<Said>,
    /// Whether a scan for plugins is running.
    scanning: bool,
    /// Where the person's ComfyUI is, while it is there.
    comfyui: Option<String>,
    /// The sources of live video, once a client asked for them: from then
    /// on they are watched.
    videos: Option<Result<Vec<String>, String>>,
    /// The way into its page, once a client asked for it.
    gate: Option<crate::comfy::gate::Gate>,
    /// When the kinds were last read here rather than by the thread that
    /// looks at the files: a library that thread began to read before then
    /// is older, and is not taken.
    kinds_read: Option<Instant>,
    /// The folders of kinds named when the service started.
    extra: Vec<PathBuf>,
    /// What clients were last told of the Ableton Link session.
    link_said: String,
    /// What was last said of each machine that has a clock, by its name.
    clock_said: BTreeMap<String, String>,
    /// Whether a client ever asked for them.
    clock_asked: bool,
    /// The merge log and this computer's clock, once a client said `sync`.
    sync: Option<(Doc, Clock)>,
    /// The same for the layout beside the patch.
    layout_sync: Option<(Doc, Clock)>,
    /// Edits of the layout that came while its file could not be read. They
    /// are taken in once it can.
    layout_waiting: Vec<Stamped>,
    /// A merge left a patch that does not compile: the patch held here is
    /// ahead of the one that runs, until an op or a merge mends it.
    broken: bool,
    stop: bool,
    /// What makes the MIDI backend.
    midi_maker: Option<midi::Maker>,
    /// The stored bytes of the patch.
    store: crate::blobs::Store,
    /// Blobs whose bytes are not here, with what was said about them.
    lacking: std::collections::BTreeMap<[u8; 32], String>,
    /// Reads the files of blobs the patch names beside the engine; started
    /// when an edit first names one that is not held in memory.
    stocker: Option<Stocker>,
    /// The blobs it reads now.
    stocking: std::collections::HashSet<[u8; 32]>,
    /// Blobs read from disk and being copied onto WASM shelves in bounded
    /// chunks between audio blocks before being given to the engine.
    staging: std::collections::VecDeque<([u8; 32], oj_core::Blob)>,
    /// Whether newly grown WASM memory pages still need pre-faulting.
    warming: bool,
    /// Blobs whose file it found damaged, with why: not read again.
    unreadable: HashMap<[u8; 32], crate::blobs::Lack>,
    /// `missing` lines to say once the request that found them is done: an
    /// edit that names a blob is passed on before its bytes are asked for,
    /// so that a linked copy names it when it is asked.
    unsaid: Vec<String>,
    /// The bytes of blobs that are arriving in pieces, by the client that
    /// sends them: two linked peers may send the same at once.
    arriving: HashMap<(u64, [u8; 32]), Vec<u8>>,
    /// Blobs a client said it will send to be kept beside the patch though
    /// no input names them (`keep`): a sample added to the library.
    keeping: std::collections::HashSet<(u64, [u8; 32])>,
    /// The clients in the middle of an edit of several lines (`hold`): what
    /// played before it plays on until all of them say `go`.
    holding: std::collections::HashSet<u64>,
    /// Since when.
    held_since: Instant,
    /// The patch changed meanwhile, and what it is now does not play yet.
    owed: bool,
    /// The song changed meanwhile, and is this now.
    owed_song: Option<(crate::timeline::Song, Patch)>,
    /// The transports that edit moves along with the song.
    owed_along: Vec<(String, crate::transport::Command)>,
    /// The tracks that come in and go out on a beat to come (`cue`).
    cue: oj_timeline::cue::Cue,
    /// Whether the song changed under what waits: it is made ready again.
    cue_due: bool,
    /// Where a thread that worked for a client off the engine's thread
    /// hands its answer back.
    back: Sender<Said>,
    /// What could not be opened as asked when the service started and gave
    /// way to the default (`--or-default`): said to each client that comes.
    gave_way: Vec<String>,
    /// How often the card went away while the patch played on it.
    losses: Losses,
    /// How loud the patch is on each card.
    levels: Levels,
    /// The card that was away when somebody chose another device.
    left: Option<Left>,
    /// Which of the computer's own jobs ran when the sound had a gap.
    timers: crate::timers::Timers,
    /// What the engine was asked last.
    request: crate::late::Request,
    /// Whether the sound itself says that its card is away.
    card_away: bool,
    /// Hears of a card that goes away behind PipeWire.
    watch: Option<Watch>,
    /// No sound card was there since the start.
    nowhere: bool,
    /// The input asked for when no sound card was there: it is opened once
    /// one is.
    late_input: Option<crate::input::Settings>,
    /// The device asked for when it was away at the start, looked for on a
    /// thread of its own until it is there or a client chooses another.
    chosen: Option<Arc<sound::Settings>>,
    /// Listings of devices started so far.
    listings: u64,
    /// Fetches asked for so far.
    fetches: u64,
    /// Presses asked for so far.
    presses: u64,
    /// The presses not answered yet: each one's number, its client, the
    /// jobs it reached, each with what it came to so far, and when it was
    /// asked (it is answered by [`PRESS_PATIENCE`] after that).
    pressing: Vec<(u64, u64, Reached, Instant)>,
    /// Since when a press waits for its node to run, so that it takes the
    /// inputs the node has after every request asked before it: no request
    /// that could change them is heard meanwhile (for [`PRESS_HOLDS`] at
    /// most, from the first of the presses that wait; it is let go once
    /// none waits). A note goes on.
    press_holds: Option<Instant>,
    /// What came meanwhile that was not a request of a client: heard once
    /// the hold ends, in turn.
    held_said: std::collections::VecDeque<Said>,
    /// Where changes of the live nodes go to be written down (see
    /// [`live_writer`]), once one was asked for; and how many were.
    live_writes: Option<Sender<LiveWrite>>,
    live_asked: u64,
    /// The person's add-ons as the threads that read and write their file
    /// know them, where an `addon ...` goes to be done (see
    /// [`addon_writer`]), once one was asked for, and how many were.
    known_addons: KnownAddons,
    addon_asks: Option<Sender<AddonAsk>>,
    addon_asked: u64,
    /// How many workflows were given to be made kinds.
    workflows_asked: u64,
    /// The outputs the last `devices` listing named: a route names one.
    listed_outputs: Vec<String>,
    /// The routes that wait for the outputs to be listed.
    routes_asked: Vec<RouteAsked>,
    /// How many routes have waited so far, which tells their waits apart.
    routes_waited: u64,
    /// Where changes of the routes go to be written down (see
    /// [`routes_writer`]), once one was made.
    routes_writes: Option<RoutesWriter>,
    /// The thread that keeps large bytes clients sent, once some came.
    sent_keeper: Option<(mpsc::Sender<Sent>, std::thread::JoinHandle<()>)>,
    /// How many blobs clients have sent so far, which tells their waits apart.
    sent: u64,
    /// The bytes given to that thread that it has not kept yet.
    sent_bytes: usize,
    /// The fetches that wait for their turn on the fetching thread.
    fetch_queue: FetchQueue,
    /// Where fetches go to the thread that reads and writes out their
    /// bytes, once one was asked for.
    fetcher: Option<Sender<Fetch>>,
    /// The listing under way, if any: one at a time, whoever asks, so that a
    /// sound system that hangs holds up one thread, not one for each ask.
    /// It is under way until the sound system answers, also after the
    /// clients that waited for it were given up on.
    discovering: Option<u64>,
    /// The passes being recorded on the timeline's tracks.
    takes: oj_timeline::take::Takes,
    /// Their journal beside the song.
    journal: oj_timeline::journal::Journal,
    /// The takes recorded by hand, kept on the disk as they record.
    /// Makes the files of what is kept of what the speakers played.
    heard: crate::pasts::Keeper,
    /// Of each stretch whose file is being made, by its number: the frame of
    /// its speaker it ended at, and how many bars it is when it was a press
    /// on the speaker's `keep`.
    stretches: BTreeMap<u64, (u64, Option<usize>)>,
    kept_takes: crate::kept_takes::Kept,
    /// Where the transports are, on the disk for an engine after this one.
    left_off: crate::left_off::LeftOff,
    /// The app that keeps this engine, if one does.
    kept_by: crate::keeper::Keeper,
    /// A pass could not be put in the song: the journal stays, for the
    /// next open to try again.
    journal_kept: bool,
    /// When the journal last said how far the passes had got.
    reached: Instant,
    /// Reads the sounds the song plays, off the engine's thread.
    decoder: Option<crate::sounds::Decoder>,
    /// Looks at songs for `wave`: started with the first one asked about.
    song_listener: Option<crate::songs::Listener>,
    /// The song changed since its sounds were last looked at.
    sounds_due: bool,
    /// Passes recorded as sound, and the recorders' takes for them.
    sound_takes: crate::sounds::Recording,
    /// Passes and their sound to put in the song, in the order they came:
    /// one waits while a save of the song is still being made, so that the
    /// engine never waits for it.
    commits: std::collections::VecDeque<Commit>,
    /// A save of the song this engine has not taken in yet, as last read,
    /// and since when it reads so.
    song_seen: Option<(String, Instant)>,
    /// Since when the song file has read as no UTF-8 text, while it does.
    song_unreadable: Option<Instant>,
    /// The render under way, if any: one at a time.
    rendering: Option<Rendering>,
    /// The file somebody listened to last, which was made for that alone.
    passing: Option<PathBuf>,
    /// The sounds being kept, in the order they were asked for.
    taking: std::collections::VecDeque<Taking>,
    /// Renders asked for so far, which numbers them.
    renders: u64,
    /// The renders this engine kept beside the patch, which `fetch` gives
    /// although the patch does not name them.
    rendered: std::collections::HashSet<[u8; 32]>,
    /// The results its job nodes made, beside the patch.
    history: crate::history::History,
    /// The client that writes the project's steps down (`steps.rs`).
    pen: Option<u64>,
    /// Pictures of results being kept beside the patch as PNG files
    /// (`results keep`), made on threads of their own: for whom, the
    /// result's picture, and the blob's hash or why there is none.
    kept_pictures: (
        std::sync::mpsc::Sender<KeptPicture>,
        std::sync::mpsc::Receiver<KeptPicture>,
    ),
    /// How many of them are being made now (at most one).
    keeping_results: usize,
    /// Earlier results' pictures as `pixels <hash> <side>` last answered,
    /// so that a page drawing its takes again does not read and hash each
    /// file again on the engine's thread. Bounded (see `Service::pixels`).
    thumbs: std::cell::RefCell<HashMap<([u8; 32], u32), String>>,
    /// The hashes `hash <node.port>` last made, by the bytes they were made
    /// of (held, so that bytes freed and made again are never taken for
    /// them): an output asked again is not hashed again. At most four.
    hashes: std::cell::RefCell<Vec<(oj_core::Blob, [u8; 32])>>,
    /// For each node whose job runs, what clients were last told of how far
    /// it is and when, and whether a newer word waits to be told.
    job_told: HashMap<String, JobTold>,
    /// The worker kinds this computer allows now, and when the files they
    /// were read from began to be read.
    allowed: BTreeSet<String>,
    allowed_at: Instant,
    /// Each written kind's version on disk and whether it builds, and when
    /// the files they were read from began to be read: the `kinds` answer
    /// says them, so a client that comes later knows what one that heard
    /// the `problem` line knows.
    written: BTreeMap<String, kinds::WrittenVersion>,
    written_at: Instant,
    /// The person's add-ons, or why their file cannot be read.
    addons: Result<crate::addons::State, String>,
    /// The answer to `kinds`, kept until the kinds, the pins or the grants
    /// change (see [`KindsAnswer`]).
    kinds_answer: KindsAnswer,
    /// Held for as long as it serves: no other engine serves the patch,
    /// nor recovers its journal meanwhile.
    _serving: crate::Turn,
}

/// What clients were last told of a running job's progress.
struct JobTold {
    progress: crate::worker::Updates<f32>,
    word: Option<String>,
}

/// How a preview is named in a job's news and in the answer to `jobs`.
fn preview_name(picture: &crate::worker::Preview) -> String {
    format!(
        "{}x{} {}",
        picture.width,
        picture.height,
        crate::hash::hex(picture.hash())
    )
}

/// How often clients are told how far a job is, at most, for each job.
const JOB_PROGRESS: Duration = Duration::from_millis(100);

/// How many results `results <node>` gives when no count is asked for.
const RESULTS: usize = 16;

/// The answer to `kinds`, made once and kept until something it says may
/// have changed. Whether a worker kind is allowed depends on the hash of its
/// folder and on the grants, and what is pinned on the pins file: reading
/// them for each request would hold the engine's thread, and the sound,
/// for as long as many requests take.
#[derive(Default)]
struct KindsAnswer {
    lines: Option<Vec<String>>,
}

impl KindsAnswer {
    /// The answer, made by `make` when none is kept.
    fn lines(&mut self, make: impl FnOnce() -> Vec<String>) -> Vec<String> {
        self.lines.get_or_insert_with(make).clone()
    }

    /// Make it again next time it is asked for.
    fn forget(&mut self) {
        self.lines = None;
    }
}

/// The lines that answer `kinds`: each kind as JSON, the ones the patch
/// pins (`pinned`) and the worker kinds allowed (`allowed`) marked, each
/// written kind with its version and its build error (`written`). It hashes
/// nothing and reads no file.
fn kinds_lines(
    library: &Library,
    pinned: &BTreeSet<String>,
    allowed: &BTreeSet<String>,
    written: &BTreeMap<String, kinds::WrittenVersion>,
) -> Vec<String> {
    (library.json_with(pinned, allowed, written).lines())
        .filter(|l| l.trim_start().starts_with('{'))
        .map(|l| format!("kind {}", l.trim().trim_end_matches(',')))
        .collect()
}

/// A pass to put in the song: its notes, or the sound its recorder took.
enum Commit {
    Notes(oj_timeline::take::Pass),
    Sound(
        oj_timeline::take::Pass,
        Result<oj_timeline::take::Kept, String>,
        Option<oj_core::Blob>,
    ),
}

/// How long a save of the song must read the same before a take is put in
/// with it, when the engine has not taken it in yet: as `saved` waits.
const SAVE_SETTLES: Duration = Duration::from_millis(15);

/// How long a song file that reads as no UTF-8 text is taken for a save
/// still being written, before a take is refused for it.
const SAVE_GIVES_UP: Duration = Duration::from_secs(2);

/// What a pass goes into the song with: the song's turn when it is held
/// already, the song's text as this engine knows it, held, and whether the
/// song file holds a save this engine has not taken in.
struct Due<'a> {
    turn: Option<crate::Turn>,
    known: std::sync::MutexGuard<'a, String>,
    unseen: Result<bool, String>,
}

/// How long a service that stops waits for the takes still being made.
const TAKES_PATIENCE: Duration = Duration::from_secs(5);

/// How long a service that stops waits for the plugins to say what they
/// hold, and one that is about to change its rate does.
const STATES_PATIENCE: Duration = Duration::from_secs(5);
const RATE_STATES_PATIENCE: Duration = Duration::from_secs(2);
/// How long a client waits for a plugin's editor to open or close.
const EDITOR_PATIENCE: Duration = Duration::from_secs(30);

/// What a client hears while no sound card was there yet.
const NO_CARD: &str = "problem No sound card found. Plug one in and it plays.";

/// How a line begins that says a device gave way to the default.
const GAVE_WAY: &str = "problem the sound device: ";
/// What a client hears when an edit was made and could not be saved.
const DISK_FULL: &str =
    "The disk is full: changes are heard, and are saved once there is room again.";
/// How often the edits a full disk kept from the patch file are saved again.
const SAVE_AGAIN: Duration = Duration::from_secs(2);

/// How often a device chosen for the service, and away, is looked for.
const LOOK_EVERY: Duration = Duration::from_secs(2);

/// Open the card `settings` name for a service that starts. With
/// `lenient` (`--or-default`) it is started at once, before its ring is
/// filled, so that a card that opens and then does not start gives way
/// too, while the patch's rate is not settled yet; one that cannot be
/// opened or started gives way to `default`, and with no card at all to
/// a stand-in until there is one; the line that says so comes back. A
/// person who starts before plugging in can so build and save. A `--capture` that cannot be written never gives way: it is
/// not a device that is away, and the default would play out loud.
fn open_sound(
    settings: &sound::Settings,
    rate: u32,
    lenient: bool,
    default: &sound::Settings,
) -> Result<(Sound, Option<String>), String> {
    let open = |settings: &sound::Settings, rate: u32| match lenient {
        true => Sound::open_started(settings, rate),
        false => Sound::open(settings, rate),
    };
    match open(settings, rate) {
        Ok(sound) => Ok((sound, None)),
        Err(e) if lenient && settings.capture.is_none() => {
            // A rate that was refused is not asked of the default either:
            // it plays at its own, or the usual one.
            let rate = match (sound::MIN_RATE..=sound::MAX_RATE).contains(&rate) {
                true => rate,
                false => sound::RATE,
            };
            let sound = match open(default, rate) {
                Ok(sound) => sound,
                Err(why) => {
                    eprintln!("note: no sound device: {e}; {why}");
                    let mut sound = Sound::nowhere(default, rate);
                    sound.start()?;
                    return Ok((sound, Some(NO_CARD.to_string())));
                }
            };
            let line = format!(
                "{GAVE_WAY}{e}: it plays on {} at {} Hz instead",
                sound.name(),
                sound.format().rate
            );
            Ok((sound, Some(line)))
        }
        Err(e) => Err(e),
    }
}

/// What a patch plays on, as far as how loud it is goes.
fn place_of(sound: &Sound) -> Place {
    let device = sound.settings().device.as_deref();
    Place::new(device, &sound.name(), sound.is_direct())
}

/// Open a sound input for a patch that plays on `sound`: the other side of
/// that same card, when it is played directly and is the one wanted, or any
/// device of its own. A card has one input for all: one opened before must
/// be let go first.
fn open_input(
    sound: &mut Option<Sound>,
    wanted: &crate::input::Settings,
    rate: u32,
    period: usize,
) -> Result<Input, String> {
    if let (Some(sound), None) = (sound, &wanted.file)
        && let Some((name, format)) = sound.hears(wanted.device.as_deref())
    {
        sound.hear(true)?;
        return Ok(Input::of(name, format, wanted));
    }
    Input::open(wanted, rate, period)
}

/// Serve a patch until a client says `stop`. `ready` is called once the
/// service listens, with where a client finds it and, when the patch plays
/// on a device, what [`Sound::describe`] says of it.
pub fn serve(
    options: &Options,
    ready: &mut dyn FnMut(&str, Option<&str>),
) -> Result<(), Vec<String>> {
    let threads = next::Threads::default();
    let first = serve_one(options, ready, None, &threads);
    // A set goes on from patch to patch, each served by a thread of its own.
    next::wait_for(&threads, first)
}

fn served_already(path: &Path) -> String {
    format!(
        "{}: an engine is already serving this patch",
        path.display()
    )
}

/// Serve one patch. In the `wings` it is made ready while another plays, and
/// has the sound card once it is told to go on.
fn serve_one(
    options: &Options,
    ready: &mut dyn FnMut(&str, Option<&str>),
    wings: Option<next::Wings>,
    threads: &next::Threads,
) -> Result<(), Vec<String>> {
    let path = &options.patch;
    let turn = wings.as_ref().map(|wings| wings.turn(path)).transpose()?;
    let text =
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    let loaded = crate::parse(path, &text, &options.kinds)?;
    let specs = loaded.library.shared_specs();
    let program = compile(&loaded.patch, &specs)
        .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    // The device is opened first: the patch runs at its rate.
    // What could not be opened as asked, with `--or-default`: said to each
    // client as it comes in.
    let mut gave_way = Vec::new();
    let lenient = options.or_default;
    let mut chosen = None;
    let mut sound = match &options.sound {
        Some(settings) => {
            let default = sound::Settings {
                device: None,
                rate: None,
                capture: None,
                ..settings.clone()
            };
            let (sound, gave) = open_sound(settings, options.sample_rate, lenient, &default)
                .map_err(|e| vec![e])?;
            if let Some(line) = gave {
                eprintln!("note: {}", &line["problem ".len()..]);
                gave_way.push(line);
                chosen = settings.device.is_some().then(|| settings.clone());
            }
            Some(sound)
        }
        None => None,
    };
    // One made ready in the wings has the card, and its level, from the
    // patch before; its nodes on cards of their own are never at full first.
    let mut levels = Levels::read();
    if let Some(sound) = &mut sound {
        let asked = chosen.as_ref().and_then(|chosen| chosen.device.as_deref());
        sound.begin_at(levels.starts(place_of(sound), asked));
    }
    let sample_rate = sound
        .as_ref()
        .map_or(options.sample_rate, |s| s.format().rate);
    // The input is opened at the patch's rate, which it must take.
    let out_period = sound.as_ref().map_or(0, |s| s.format().period);
    let nowhere = sound.as_ref().is_some_and(Sound::is_nowhere);
    let mut late_input = None;
    let mut input = match &options.input {
        Some(settings) => match open_input(&mut sound, settings, sample_rate, out_period) {
            Ok(input) => Some(input),
            // It comes with the card: one line is said for both.
            Err(_) if lenient && nowhere => {
                late_input = Some(settings.clone());
                None
            }
            Err(e) if lenient => {
                let line = format!("problem the sound input: {e}: the patch hears no input");
                eprintln!("note: {}", &line["problem ".len()..]);
                gave_way.push(line);
                None
            }
            Err(e) => return Err(vec![e]),
        },
        None => None,
    };
    // With no card to play on, or the null one, the engine keeps the
    // computer's time, as a file or the null input does.
    let steady = nowhere
        || (options.sound.as_ref()).is_none_or(|s| s.device.as_deref() == Some(crate::sound::NULL));
    let card =
        (options.sound.as_ref()).is_some_and(|s| s.device.as_deref() != Some(crate::sound::NULL));
    let watch = card.then(Watch::start);
    if let Some(input) = &mut input {
        input.one_clock(steady).map_err(|e| vec![e])?;
    }
    // Jobs run beside the engine, and a worker this computer has not
    // allowed yet is a node whose jobs say how to allow it, so that a client
    // shows it and the person can allow it while the patch runs.
    let mut sandbox = crate::sandbox::Sandbox::new(crate::BLOCK).map_err(|e| vec![e])?;
    sandbox.live = true;
    // Only the nodes this computer made live for this patch are: never
    // what the patch file or another person says.
    sandbox.latched = read_live(path).into_iter().collect();
    sandbox.refuse_unallowed = false;
    sandbox.keep_news = true;
    let mut player = Player::with_sandbox(program, &loaded.library, sample_rate, sandbox)
        .map_err(|e| vec![e])?;
    player.sandbox.compile_ahead(loaded.library.clone());
    player.sandbox.results.open(false);
    // A node's earlier results lie beside the patch: going back to one is
    // answered from there when the shared folder does not hold it.
    player.sandbox.results.history = Some(crate::history::dir(path));
    // A served patch is heard as it is made: a plugin that is late is let
    // go for that block rather than waited for.
    player.sandbox.plugins.live = true;
    // A take is made off the engine's thread, and kept beside the patch
    // by its hash as soon as it is.
    let keep_in = Some(crate::blobs::own_dir(path));
    player.sandbox.recorders.serve(sample_rate, keep_in);
    player.sandbox.pasts.serve(sample_rate);
    crate::plugins::keep(path, &loaded.patch, &loaded.library);
    // The bytes the patch names are in place before anything runs.
    let mut store = crate::blobs::Store::beside(path);
    let named = crate::blobs::named(&loaded.patch);
    let mut lacking = std::collections::BTreeMap::new();
    for (hash, lack) in player.stock(&mut store) {
        let line = crate::blobs::say_lack(path, &store, &hash, named.get(&hash), &lack);
        eprintln!("note: {line}");
        lacking.insert(hash, line);
    }
    // One engine serves a patch: the turn is held before its journal is
    // read, so that no other engine takes a take still being recorded for
    // one that was killed.
    let turn = match turn {
        Some(turn) => Ok(Some(turn)),
        None => crate::try_serve(path),
    };
    let serving = match turn {
        Ok(Some(turn)) => turn,
        Ok(None) => return Err(vec![served_already(path)]),
        Err(e) => return Err(vec![format!("{}.serving: {e}", path.display())]),
    };
    // A take that was being recorded when the engine was killed goes into
    // the song first. One that cannot keeps its journal all this run.
    let recovered = crate::timeline::recover(path);
    for line in recovered.said {
        eprintln!("note: {line}");
        gave_way.push(format!("problem {line}"));
    }
    for line in crate::kept_takes::recover(path) {
        eprintln!("note: {line}");
        gave_way.push(line);
    }
    // The song beside the patch, which its `timeline.track` nodes play.
    let song_file = crate::timeline::file(path);
    let song_text = crate::timeline::read_file(&song_file).map_or(String::new(), |(t, _)| t);
    let (song, problems) = crate::timeline::load(path);
    for problem in problems {
        eprintln!("note: {problem}");
        gave_way.push(format!("problem {problem}"));
    }
    player.sandbox.set_song(song);
    let decoder = match crate::sounds::Decoder::start(path) {
        Ok(decoder) => Some(decoder),
        Err(e) => {
            eprintln!("note: {e}");
            gave_way.push(format!(
                "problem {e}: the song's recorded sound is not heard"
            ));
            None
        }
    };
    player.prime();
    // Pre-stage all audio-clock WASM blobs and fault newly grown WASM memory
    // pages before the sound thread starts, so the first blocks take no page
    // faults.
    player.warm_audio(usize::MAX);

    let at = meeting_point(path);
    let secret = if options.tcp.is_some() || cfg!(not(unix)) {
        secret()
    } else {
        String::new()
    };
    let door = listen(&at, options.tcp.as_deref(), &secret)
        .map_err(|e| vec![format!("{}: {e}", at.display())])?;
    let (tx, rx) = mpsc::channel();
    let text = Arc::new(Mutex::new(text));
    let song_text = Arc::new(Mutex::new(song_text));
    let saves = Arc::new(AtomicU64::new(0));
    let song_saves = Arc::new(AtomicU64::new(0));
    let web = web_door(path);
    // The doors are let in on once the sound has started: until then they
    // are this function's, so that a start that fails closes them as it
    // returns, and an address is free again for the next service.
    let writing = Arc::new(AtomicUsize::new(0));
    let mut doors = vec![(door, secret.clone(), false)];
    if let Some(address) = &options.ws {
        // A page cannot read the file the word is in: whoever opens the
        // page gives it the word.
        let word = self::secret();
        let door = listen_web(&web, address, &word).map_err(|e| {
            // Nothing is served: the meeting point is not left behind.
            let _ = std::fs::remove_file(&at);
            vec![format!("{}: {e}", web.display())]
        })?;
        doors.push((door, word, true));
    }
    let back = tx.clone();
    let addons = crate::addons::state();
    let known_addons = Arc::new(Mutex::new(addons.clone()));
    look_at_files(
        path.clone(),
        options.kinds.clone(),
        [text.clone(), song_text.clone()],
        [saves.clone(), song_saves.clone()],
        known_addons.clone(),
        fingerprint(&kinds::roots(Some(path), &options.kinds)),
        tx.clone(),
    );
    look_at_comfyui(path.clone(), known_addons.clone(), tx.clone());
    let allowed_at = Instant::now();
    let allowed = loaded.library.allowed_workers();
    // Built here once, so that the first `kinds` answer says already which
    // written kind does not build.
    let written = loaded.library.written_versions();
    let mut service = Service {
        history: crate::history::History::open(path),
        pen: None,
        kept_pictures: std::sync::mpsc::channel(),
        keeping_results: 0,
        thumbs: Default::default(),
        hashes: Default::default(),
        job_told: HashMap::new(),
        allowed,
        allowed_at,
        written,
        written_at: allowed_at,
        addons,
        kinds_answer: KindsAnswer::default(),
        path: path.clone(),
        text,
        saves,
        saves_taken: 0,
        unsaved: None,
        unsaved_tried: Instant::now(),
        song_text,
        song_saves,
        song_saves_taken: 0,
        song_written: None,
        patch: loaded.patch,
        library: loaded.library,
        running: Arc::clone(&specs),
        specs,
        trier: None,
        trials: 0,
        looker: player.sandbox.looker.clone(),
        stage: Hold::new(Stage::new(
            player,
            sound,
            input,
            sample_rate,
            wings.is_some(),
        )),
        clients: HashMap::new(),
        shown: HashMap::new(),
        editing: HashMap::new(),
        hands: HashMap::new(),
        learning: Default::default(),
        unkept: Default::default(),
        keeper: None,
        unnamed: Vec::new(),
        unkept_said: HashMap::new(),
        with_edit: None,
        to_load: BTreeMap::new(),
        inner_values: HashMap::new(),
        inner_held: HashMap::new(),
        inner_undo: BTreeMap::new(),
        states_made: BTreeSet::new(),
        said: tx,
        scanning: false,
        kinds_read: None,
        extra: options.kinds.clone(),
        link_said: "off".to_string(),
        clock_said: BTreeMap::new(),
        clock_asked: false,
        sync: None,
        layout_sync: None,
        layout_waiting: Vec::new(),
        broken: false,
        stop: false,
        midi_maker: options.midi.clone(),
        store,
        lacking,
        stocker: None,
        stocking: Default::default(),
        staging: std::collections::VecDeque::new(),
        warming: false,
        unreadable: HashMap::new(),
        arriving: HashMap::new(),
        keeping: Default::default(),
        holding: Default::default(),
        held_since: Instant::now(),
        owed: false,
        owed_song: None,
        owed_along: Vec::new(),
        cue: oj_timeline::cue::Cue::default(),
        cue_due: false,
        unsaid: Vec::new(),
        back,
        gave_way,
        losses: Losses::default(),
        levels,
        left: None,
        timers: Default::default(),
        request: Default::default(),
        card_away: false,
        watch,
        nowhere,
        late_input,
        chosen: None,
        listings: 0,
        fetches: 0,
        presses: 0,
        pressing: Vec::new(),
        press_holds: None,
        held_said: Default::default(),
        live_writes: None,
        live_asked: 0,
        known_addons,
        comfyui: None,
        videos: None,
        gate: None,
        addon_asks: None,
        addon_asked: 0,
        workflows_asked: 0,
        listed_outputs: Vec::new(),
        routes_asked: Vec::new(),
        routes_waited: 0,
        routes_writes: None,
        sent_keeper: None,
        sent: 0,
        sent_bytes: 0,
        fetch_queue: FetchQueue::default(),
        fetcher: None,
        discovering: None,
        takes: oj_timeline::take::Takes::new(&crate::timeline::take_prefix()),
        journal: oj_timeline::journal::Journal::new(oj_timeline::journal::file(path)),
        heard: Default::default(),
        stretches: BTreeMap::new(),
        kept_takes: Default::default(),
        left_off: Default::default(),
        kept_by: Default::default(),
        journal_kept: !recovered.done,
        reached: Instant::now(),
        decoder,
        song_listener: None,
        sounds_due: true,
        sound_takes: crate::sounds::Recording::default(),
        commits: std::collections::VecDeque::new(),
        song_seen: None,
        song_unreadable: None,
        rendering: None,
        passing: None,
        taking: Default::default(),
        renders: 0,
        rendered: Default::default(),
        doors: [options.tcp.clone(), options.ws.clone()],
        threads: threads.clone(),
        playing: None,
        wings,
        next: None,
        nexts: 0,
        went_to: None,
        _serving: serving,
    };
    if service.wings.is_none() {
        service.want_midi();
    }
    if let Some(chosen) = chosen {
        service.look_for(Arc::new(chosen));
    }
    // The nodes this computer played on a device of their own: never
    // what the patch says. They are taken up before the ring is first
    // filled, so that not one block of them is heard on the main output.
    // A device that is not there now is looked for, and its nodes are
    // silent until it is back. With no route, nothing is done.
    for (node, device) in read_routes(path) {
        service.stage.sides.set(&node, Some(device));
    }
    if service.wings.is_some() {
        // They have no device until this patch has the card: they are silent
        // then, and not in its first moments on the main output.
        let nodes = service.stage.sides.routes().keys();
        let silent = nodes.map(|node| (node.clone(), 0)).collect();
        service.stage.player.sandbox.route(silent, 1);
    } else {
        if service.stage.sides.in_use() {
            service.follow_main();
        }
        sound::start_as_tests_ask();
        // After an engine that ended without a word the song goes on where it
        // would be now, from the first block on.
        let player = &mut service.stage.player;
        service.left_off = crate::left_off::go_on(path, player, &service.running);
        // The ring is filled before the device starts, so that it starts with
        // sound and not with an underrun.
        service.stage.fill();
        first::start();
    }
    if service.stage.sound.is_some() {
        service.stage.leave();
        let playing = Playing::start(service.stage.other()).map_err(|e| vec![e])?;
        service.playing = Some(playing);
    }
    // The input starts once that fill is made, just before the device
    // starts. The fill is made at once, far faster than any input takes,
    // so one started earlier would be read dry by it, a block short at
    // start-up; started here the fill hears silence, and the input is
    // heard from its first frame at the pace the device plays. Nothing
    // was heard from it yet if it cannot start.
    if let Some(Err(e)) = service.stage.input.as_mut().map(crate::input::Input::start) {
        if !lenient {
            let _ = std::fs::remove_file(&at);
            if options.ws.is_some() {
                let _ = std::fs::remove_file(&web);
            }
            return Err(vec![e]);
        }
        let line = format!("problem the sound input: {e}: the patch hears no input");
        eprintln!("note: {}", &line["problem ".len()..]);
        service.gave_way.push(line);
        service.stage.input = None;
    }
    if let Some(sound) = &mut service.stage.sound {
        if !sound.waiting() {
            // It was started before the ring was filled, and took what was
            // on it while the input was opened: it is full again before
            // anything of it is counted, or handed to the thread.
            service.stage.fill();
            if let Some(sound) = &mut service.stage.sound {
                sound.restore_counts([0; 4]);
            }
        } else if let Err(e) = sound.start() {
            // Nothing is served: no endpoint is left behind.
            let _ = std::fs::remove_file(&at);
            if options.ws.is_some() {
                let _ = std::fs::remove_file(&web);
            }
            return Err(vec![e]);
        }
    }
    // The card plays from here on, and no request held its sound yet.
    service.stage.forget();
    for (door, word, page) in doors {
        greet_at(door, service.said.clone(), word, page, writing.clone());
    }
    let plays = service.stage.sound.is_some().then(|| service.audio_line());
    service.stage.started = Instant::now();
    service.stage.leave();
    let door = at.display().to_string();
    match &service.wings {
        Some(wings) => wings.is_ready(service.stage.other(), service.said.clone(), door),
        None => ready(&door, plays.as_deref()),
    }
    service.run(&rx);
    service.leaves_the_wings(&rx);
    // What was to come after it does not, unless it just did.
    if service.stage.gone {
        service.went_on();
    }
    service.stage.going = None;
    service.next = None;
    // From here on the service makes what blocks are left itself.
    service.stage.leave();
    if let Some(playing) = service.playing.take() {
        playing.stop();
    }
    // Nor does the patch before ring on, or this one behind the next.
    let tails = [service.stage.tail.take(), service.stage.spent.take()];
    tails
        .into_iter()
        .flatten()
        .for_each(crate::stage::Tail::end);
    service.leaves_the_tail();
    service.save_last();
    service.left_off.ended(path, &mut service.journal);
    // What a person was doing in a plugin's window ends here, and what the
    // plugins hold is asked for while the rest ends.
    let states_by = Instant::now() + STATES_PATIENCE;
    for e in service.editing.values_mut() {
        (e.held, e.let_go) = (false, true);
    }
    service.take_edits();
    service.set_inside(Instant::now(), true);
    service.unkept.all();
    service.keep_states();
    // The side devices fade out and stop, each on its own thread.
    service.stage.sides.end();
    service.levels.end();
    // The routes asked for are written down before the engine ends.
    if let Some((writes, thread)) = service.routes_writes.take() {
        drop(writes);
        let patience = Instant::now() + ROUTES_PATIENCE;
        while !thread.is_finished() && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(1));
            service.keep_states();
        }
    }
    // Files that came whole are kept, and who sent them hears so.
    if let Some((to, thread)) = service.sent_keeper.take() {
        drop(to);
        let patience = Instant::now() + KEEP_PATIENCE;
        while !thread.is_finished() && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(1));
            service.keep_states();
        }
        for said in rx.try_iter().filter(|said| matches!(said, Said::Kept(_))) {
            service.hear(said);
        }
    }
    // A render under way is cancelled, and waited for a while, so that the
    // plugin hosts it started end with it.
    if let Some(rendering) = service.rendering.take() {
        rendering.fate.cancel();
        let patience = Instant::now() + Duration::from_secs(5);
        while !rendering.thread.is_finished() && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(5));
            service.keep_states();
        }
    }
    // A take being recorded when the service stops ends there, and goes
    // into the song.
    service.stage.player.sandbox.timeline.record(false, None);
    service.collect_takes();
    // A recorder recording a pass's sound hears the pass end in one more
    // block, and its take ends a little later. It is made with the others
    // below.
    if service.stage.player.sandbox.recorders.recording() > 0 {
        let most = crate::stage::MOST_TRIP * f64::from(service.stage.rate);
        for _ in 0..=most as usize / crate::BLOCK + 1 {
            service.stage.block(crate::BLOCK);
            if !service.stage.player.sandbox.recorders.waits() {
                break;
            }
        }
    }
    if let Err(problem) = service.journal.sync() {
        service.tell_all(&format!("problem {problem}"));
    }
    // A listing or a fetch is not waited for: a client that asked one hears
    // it refused, and then what was said to it meanwhile, the `ok` to a
    // `stop` among it.
    let waiting: Vec<u64> = (service.clients.iter())
        .filter(|(_, c)| !c.waiting.is_empty())
        .map(|(id, _)| *id)
        .collect();
    for client in waiting {
        service.give_up_waits(client, "the service stops");
    }
    // The device stops before anything else ends: its callback reads the
    // ring, which goes with the service.
    // What the device could not finish, a capture it could not write, is
    // said once the rest has ended, as the run's failure.
    let stopped = match &mut service.stage.sound {
        Some(sound) => sound.stop(),
        None => Ok(()),
    };
    if let Some(input) = &mut service.stage.input {
        let _ = input.stop();
    }
    let late = service.wait_for_states(states_by, false);
    service.say_unkept(late);
    service.drop_states();
    for take in service.heard.settle(Instant::now() + TAKES_PATIENCE) {
        service.say_kept(&take);
    }
    // Takes that ended and are still being made are waited for a while,
    // and said like any other.
    let recorders = &mut service.stage.player.sandbox.recorders;
    let left = recorders.settle(Instant::now() + TAKES_PATIENCE);
    for (recorder, pass) in std::mem::take(&mut recorders.unmade) {
        service.sound_takes.unmade(&recorder, pass);
    }
    for take in std::mem::take(&mut recorders.made) {
        for line in service.recorded(&take) {
            service.tell_all(&line);
        }
        service.kept_takes.made(&take, &mut service.journal);
        service.sound_takes.made(take);
    }
    // One still recording is kept when the patch is opened again.
    service.keep_takes(true);
    // The sound of each pass that ended goes into the song now, after
    // what is being read already: in the order the passes were recorded.
    let patience = Instant::now() + TAKES_PATIENCE;
    while service.sound_takes.reading() && Instant::now() < patience {
        for (pass, kept, bytes) in service.sound_takes.read() {
            service.queue_sound(pass, kept, bytes);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    for (pass, kept, bytes) in service.sound_takes.pair_now() {
        service.queue_sound(pass, kept, bytes);
    }
    service.commit_due(true);
    if service.sound_takes.waiting() || !service.commits.is_empty() {
        // A pass whose sound did not come keeps it beside the journal.
        service.journal_kept = true;
    }
    if !service.takes.busy() && !service.journal_kept {
        service.journal.clear();
    }
    if let Err(problem) = service.journal.sync() {
        service.tell_all(&format!("problem {problem}"));
    }
    if left > 0 {
        service.tell_all(&format!(
            "problem {left} takes were still being made when the service stopped, and are lost"
        ));
    }
    // Every client is let go, and what was said to it is written before the
    // engine ends: the `ok` to a `stop` among it. A client that does not
    // read is not waited for long.
    service.clients.clear();
    let patience = Instant::now() + Duration::from_secs(1);
    while writing.load(Ordering::SeqCst) > 0 && Instant::now() < patience {
        std::thread::sleep(Duration::from_millis(1));
    }
    let _ = std::fs::remove_file(&at);
    if options.ws.is_some() {
        let _ = std::fs::remove_file(&web);
    }
    stopped.map_err(|e| vec![e])
}

/// A render's name for people as a request gives it: a file name, never a
/// path, since the render is kept beside the patch whatever it is named.
fn render_name(name: &str) -> Result<String, Vec<String>> {
    // What the name of a `blob:` constant may be, so that the one the
    // `rendered` line gives can be written in a patch as it is.
    let plain = !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && (name.chars()).all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    if plain {
        Ok(name.to_string())
    } else {
        Err(vec![format!(
            "name={name} is not a file name a render takes: letters, digits, '.', '_' and '-', not starting with '.' (a render is kept beside the patch, and its name is for people only)"
        )])
    }
}

/// Render the snapshot `loaded` as `settings` ask, on the thread the
/// `render` request started, and keep the file in the patch's folder of
/// stored bytes. It says how far it has got at most every
/// [`RENDER_PROGRESS`], and stops between two blocks once `cancel` is set.
fn render_off_the_engine(
    loaded: &crate::Loaded,
    settings: crate::render::Settings,
    song: &str,
    name: String,
    fate: &Fate,
    said: &Sender<Said>,
    id: u64,
) -> RenderNews {
    let mut told = Instant::now();
    let rate = settings.rate;
    let mut progress = |made: usize, total: usize| {
        if told.elapsed() >= RENDER_PROGRESS {
            told = Instant::now();
            let news = RenderNews::Progress(made, total, rate);
            let _ = said.send(Said::Render(id, Box::new(news)));
        }
    };
    let mut watch = crate::Watch {
        cancel: Some(&fate.cancel),
        progress: Some(&mut progress),
    };
    let mut done = match crate::render_as(loaded, &settings, None, Some(song), &mut watch) {
        Ok(done) => done,
        Err(_) if fate.cancelled() => return RenderNews::Cancelled,
        Err(why) => return RenderNews::Failed(why),
    };
    if fate.cancelled() {
        return RenderNews::Cancelled;
    }
    if done.frames == 0 {
        return RenderNews::Failed(vec!["the render is no frame long".to_string()]);
    }
    if done.samples.is_empty() {
        return RenderNews::Failed(vec![
            "nothing reached an audio.out node, so there is no sound to write".to_string(),
        ]);
    }
    if let Some(from) = settings.from {
        let cut = ((from * f64::from(rate)).round() as usize).min(done.frames);
        if cut == done.frames {
            return RenderNews::Failed(vec![format!("the song is over before second {from}")]);
        }
        done.samples.drain(..cut * done.channels);
        done.frames -= cut;
    }
    let bytes = match crate::render::encode(&done.samples, done.channels, &settings) {
        Ok(bytes) => bytes,
        Err(why) => return RenderNews::Failed(vec![why]),
    };
    // From here on it is kept, or it was cancelled first and is not.
    if !fate.keep() {
        return RenderNews::Cancelled;
    }
    let dir = crate::blobs::own_dir(&loaded.path);
    let there = dir
        .join(crate::hash::hex(&crate::hash::of(&bytes)))
        .exists();
    let hash = match crate::blobs::put_render_in(&dir, &bytes) {
        Ok(hash) => hash,
        Err(why) => return RenderNews::Failed(vec![why]),
    };
    let mut notes: Vec<String> = (done.lacking.iter())
        .chain(&done.plugins)
        .chain(&done.notes)
        .chain(&done.faults)
        .cloned()
        .collect();
    if done.latency > 0 {
        notes.push(format!(
            "the patch's sound comes out {} frames late; the render leaves those frames out at its start",
            done.latency
        ));
    }
    RenderNews::Done(Box::new(RenderDone {
        passes: settings.from.is_some() && !there,
        hash,
        // Said whole, so that a program anywhere can copy it.
        file: {
            let file = dir.join(crate::hash::hex(&hash));
            std::fs::canonicalize(&file).unwrap_or(file)
        },
        name,
        settings,
        frames: done.frames,
        main: done.main,
        channels: done.channels,
        bytes: bytes.len(),
        level: crate::render::Level::of(&done.samples),
        notes,
    }))
}

/// Make the file a client looks for, under another name beside it, and give
/// it its own name once it is whole: a client that finds it finds an engine
/// that listens, never a socket opened halfway or an address not written yet.
fn put_in_place<T>(at: &Path, make: impl Fn(&Path) -> std::io::Result<T>) -> std::io::Result<T> {
    static MADE: AtomicUsize = AtomicUsize::new(0);
    let made = MADE.fetch_add(1, Ordering::Relaxed);
    // A short name: the path of a socket may not be long.
    let new = at.with_file_name(format!(".oj{}-{made}", std::process::id()));
    let _ = std::fs::remove_file(&new);
    let done = make(&new).and_then(|made| std::fs::rename(&new, at).map(|()| made));
    if done.is_err() {
        let _ = std::fs::remove_file(&new);
    }
    done
}

/// Write one line into a file for its owner alone, in the place of the one
/// that was there.
fn write_down(at: &Path, line: &str) -> std::io::Result<()> {
    put_in_place(at, |new| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        writeln!(options.open(new)?, "{line}")
    })
}

/// Start listening. A socket file is for its owner alone. A TCP door is
/// written down, with the secret word, in a file for its owner alone.
fn listen(at: &Path, tcp: Option<&str>, secret: &str) -> std::io::Result<Door> {
    use std::io::{Error, ErrorKind};
    #[cfg(unix)]
    if tcp.is_none() {
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::{UnixListener, UnixStream};
        if UnixStream::connect(at).is_ok() {
            return Err(Error::new(
                ErrorKind::AddrInUse,
                "an engine is already serving this patch",
            ));
        }
        // Nobody answers there: what is left is from a service that ended
        // without tidying up.
        let listener = put_in_place(at, |new| {
            let listener = UnixListener::bind(new)?;
            std::fs::set_permissions(new, std::fs::Permissions::from_mode(0o600))?;
            Ok(listener)
        })?;
        return Ok(Door::File(listener));
    }
    let address = tcp.unwrap_or("127.0.0.1:0");
    let listener = std::net::TcpListener::bind(address)?;
    if !listener.local_addr()?.ip().is_loopback() {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            "the engine listens on this computer only (127.0.0.1 or ::1): what it is told runs \
             kinds, so it is not for a network",
        ));
    }
    write_down(at, &format!("{} {secret}", listener.local_addr()?))?;
    Ok(Door::Tcp(listener))
}

/// Listen for WebSocket clients on an address of this computer, and write
/// the address down with the word a client must say.
fn listen_web(at: &Path, address: &str, word: &str) -> std::io::Result<Door> {
    use std::io::{Error, ErrorKind};
    let listener = std::net::TcpListener::bind(address)?;
    if !listener.local_addr()?.ip().is_loopback() {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            "the engine listens on this computer only (127.0.0.1 or ::1): what it is told runs \
             kinds, so it is not for a network",
        ));
    }
    write_down(at, &format!("ws://{} {word}", listener.local_addr()?))?;
    Ok(Door::Listening(listener))
}

/// Let clients in on a thread of their own. Each gets a thread that reads
/// its lines and one that writes to it, so a slow client holds up nobody.
/// `writing` counts the clients that still have a thread that writes to them.
fn greet_at(door: Door, tx: Sender<Said>, word: String, page: bool, writing: Arc<AtomicUsize>) {
    // Clients are numbered across every door.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let door = match door {
        Door::Listening(listener) => Door::Web(welcome(listener)),
        door => door,
    };
    std::thread::spawn(move || {
        loop {
            let Ok(((read, mut write), end)) = door.open() else {
                // The door may be gone for good; do not spin on it.
                std::thread::sleep(Duration::from_millis(100));
                continue;
            };
            let client = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            let (out, lines) = mpsc::sync_channel::<Message>(BACKLOG);
            let queued = Arc::new(AtomicUsize::new(0));
            let outbox = Outbox {
                lines: out,
                queued: queued.clone(),
            };
            if tx
                .send(Said::Joined(client, outbox, word.clone(), page))
                .is_err()
            {
                return;
            }
            writing.fetch_add(1, Ordering::SeqCst);
            let writes = writing.clone();
            std::thread::spawn(move || {
                for message in lines {
                    if writeln!(write, "{}", message.text)
                        .and_then(|()| write.flush())
                        .is_err()
                    {
                        break;
                    }
                    queued.fetch_sub(message.lines, Ordering::Relaxed);
                }
                writes.fetch_sub(1, Ordering::SeqCst);
                // The engine let this client go, or it stopped reading:
                // either way the conversation is over for both halves.
                end();
            });
            let tx = tx.clone();
            std::thread::spawn(move || {
                let mut read = BufReader::new(read);
                loop {
                    let mut line = String::new();
                    match (&mut read).take(LINE).read_line(&mut line) {
                        Ok(n) if n > 0 && line.ends_with('\n') => {
                            let line = line.trim_end_matches(['\n', '\r']).to_string();
                            let said = Said::Line(client, line, Instant::now());
                            if tx.send(said).is_err() {
                                return;
                            }
                        }
                        // The end, an error, or a line with no end to it.
                        _ => break,
                    }
                }
                let _ = tx.send(Said::Left(client));
            });
        }
    });
}

/// What the kind folders hold, cheaply: every file with its size and time.
fn fingerprint(roots: &[PathBuf]) -> Vec<(PathBuf, u64, Option<SystemTime>)> {
    let mut seen = Vec::new();
    for root in roots {
        let kinds = std::fs::read_dir(root).into_iter().flatten().flatten();
        for kind in kinds {
            // `.cache` holds what was built of the kinds. Were it looked at,
            // the first build of one kind would have every kind built again.
            if kind.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let files = std::fs::read_dir(kind.path())
                .into_iter()
                .flatten()
                .flatten();
            for file in files {
                let name = file.file_name();
                let name = name.to_string_lossy();
                // Build output and editors' leftovers are not the kind.
                // Nor is the layout inside a kind made of a patch, which
                // the engine never runs.
                if name.starts_with('.') || name.ends_with('~') || name == "patch.oj.layout" {
                    continue;
                }
                if let Ok(meta) = file.metadata() {
                    seen.push((file.path(), meta.len(), meta.modified().ok()));
                }
            }
        }
    }
    seen.sort();
    seen
}

/// How often the person's ComfyUI is looked at while it is there, and while
/// it is not.
const LOOK_AT_COMFYUI: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(5)];

/// While ComfyUI is among the person's add-ons, keep the kinds of its
/// workflows as they are there, from a thread of its own. The kinds are
/// written to their index, which [`look_at_files`] watches like any other.
fn look_at_comfyui(patch: PathBuf, known_addons: KnownAddons, tx: Sender<Said>) {
    let Some(index) = crate::comfy::index_dir() else {
        return;
    };
    std::thread::spawn(move || {
        let mut scanner =
            crate::comfy::scan::Scanner::new(index, patch.parent().map(|dir| dir.join("kinds")));
        let mut was: Option<String> = None;
        loop {
            let on = {
                let known = known_addons.lock().unwrap_or_else(|e| e.into_inner());
                known.as_ref().is_ok_and(crate::addons::State::comfyui)
            };
            let there = on && scanner.look().is_ok();
            let now = scanner.server().filter(|_| there).map(ToString::to_string);
            let wait = LOOK_AT_COMFYUI[usize::from(now.is_none())];
            if now != was {
                was.clone_from(&now);
                if tx.send(Said::ComfyUi(now)).is_err() {
                    return;
                }
            }
            std::thread::sleep(wait);
        }
    });
}

/// Watch the patch file and the kind folders from a thread of their own. A
/// changed kind is built here, so the engine never waits for the compiler.
fn look_at_files(
    path: PathBuf,
    extra: Vec<PathBuf>,
    [known, song_known]: [Arc<Mutex<String>>; 2],
    [saves, song_saves]: [Arc<AtomicU64>; 2],
    known_addons: KnownAddons,
    mut kinds_were: Vec<(PathBuf, u64, Option<SystemTime>)>,
    tx: Sender<Said>,
) {
    // The pins are looked at with the kinds: a kind that was refused for
    // not being the pinned version is taken once it is pinned again.
    let pins = crate::trust::pins_file(&path);
    let song = crate::timeline::file(&path);
    let mut pins_were = std::fs::read(&pins).ok();
    // The grants too: a worker the person allowed while the patch runs is
    // taken once they are written.
    let grants = kinds::grants_file();
    let mut grants_were = std::fs::read(&grants).ok();
    std::thread::spawn(move || loop {
        std::thread::sleep(LOOK);
        {
            let mut known = known_addons.lock().unwrap_or_else(|e| e.into_inner());
            let now = crate::addons::state();
            if now != *known {
                *known = now.clone();
                if tx.send(Said::Addons(now)).is_err() {
                    return;
                }
            }
        }
        let roots = kinds::roots(Some(&path), &extra);
        let kinds_are = fingerprint(&roots);
        let pins_are = std::fs::read(&pins).ok();
        let grants_are = std::fs::read(&grants).ok();
        if kinds_are != kinds_were || pins_are != pins_were || grants_are != grants_were {
            // Only the grants changed: no kind needs building again.
            let grants_only = kinds_are == kinds_were && pins_are == pins_were;
            kinds_were = kinds_are;
            pins_were = pins_are;
            grants_were = grants_are;
            let began = Instant::now();
            let library = Library::discover(&roots);
            let mut problems = library.problems.clone();
            // The written kinds are built with their version noted, the
            // others as they are.
            let written = (!grants_only).then(|| library.written_versions());
            let said = written.iter().flat_map(|w| w.values());
            problems.extend(said.filter_map(|version| version.problem.clone()));
            for (id, found) in library.kinds.iter().filter(|_| !grants_only) {
                let built = found.dir.is_some()
                    && found.spec.worker.is_empty()
                    && found.spec.patch.is_none()
                    && !found.written();
                if let Some(problem) = built.then(|| library.wasm(id).err()).flatten() {
                    problems.push(problem);
                }
            }
            let allowed = library.allowed_workers();
            let kinds = Said::Kinds(Box::new(library), problems, began, allowed, written);
            if tx.send(kinds).is_err() {
                return;
            }
        }
        // The file is read while the text is held: an op writes the file
        // while it holds the text too, so this never takes a file from
        // before an op for a change made after it.
        let mut known = known.lock().unwrap_or_else(|e| e.into_inner());
        // A file that is still being saved is looked at again next time.
        if let Ok(Some(text)) = saved(&path, &known) {
            known.clone_from(&text);
            // Counted while the text is held: an op that comes before the
            // service hears of this save sees that its patch is behind.
            saves.fetch_add(1, Ordering::SeqCst);
            drop(known);
            if tx.send(Said::File).is_err() {
                return;
            }
        } else {
            drop(known);
        }
        // The song beside the patch, the same way.
        let mut known = song_known.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(Some(text)) = saved(&song, &known) {
            known.clone_from(&text);
            song_saves.fetch_add(1, Ordering::SeqCst);
            drop(known);
            if tx.send(Said::Song).is_err() {
                return;
            }
        }
    });
}

/// Whether a song file that reads `text` (`None`: there is none) holds a
/// save the engine has not taken in, the engine knowing `known`, without
/// waiting: `None` while it may still be being written, until it has read
/// the same for [`SAVE_SETTLES`]. `seen` keeps what was read last, and when.
fn settled_save(
    text: Option<String>,
    known: &str,
    seen: &mut Option<(String, Instant)>,
    now: Instant,
) -> Option<bool> {
    let Some(text) = text.filter(|text| text != known) else {
        *seen = None;
        return Some(false);
    };
    match seen {
        Some((was, since)) if *was == text => {
            if now.duration_since(*since) < SAVE_SETTLES {
                return None;
            }
            *seen = None;
            Some(true)
        }
        _ => {
            *seen = Some((text, now));
            None
        }
    }
}

/// Whether a file could not be written because there is no room for it.
fn no_room(e: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    matches!(e.kind(), ErrorKind::StorageFull | ErrorKind::QuotaExceeded)
}

/// The text of a file that something else saved, when it is not the text
/// that is known. A program that saves a file empties it and then writes
/// it, so a file read in between is empty or cut short: the text counts
/// once it is read the same twice, a moment apart. A file that keeps
/// changing is an error, since it is not known yet what was saved, and so
/// is one that is there and cannot be read. A file that is gone is no save.
fn saved(path: &Path, known: &str) -> Result<Option<String>, String> {
    // A file cut in the middle of a character (`None` here) is being
    // written, as one that reads differently each time is.
    let read = || match read_text(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("the patch file cannot be read ({e})")),
    };
    let Some(mut text) = read()? else {
        return Ok(None);
    };
    if text.as_deref() == Some(known) {
        return Ok(None);
    }
    for _ in 0..5 {
        std::thread::sleep(Duration::from_millis(15));
        let Some(again) = read()? else {
            return Ok(None);
        };
        if let Some(again) = again.as_ref().filter(|_| again == text) {
            return Ok((again != known).then(|| again.clone()));
        }
        text = again;
    }
    match text {
        // Still cut in a character after all that: it is not text.
        None => Err("the patch file cannot be read (it is not UTF-8 text)".to_string()),
        Some(_) => Err("the patch file is being saved, try again".to_string()),
    }
}

/// What [`Service::look_at_song`] says of a song file that read as `read`
/// at `now`: `seen` keeps the save last read and since when, `unreadable`
/// since when the file has not been UTF-8 text, or has been empty where
/// the engine knows a song. A read that is not text starts the wait for a
/// save again: what reads the same around it has not read the same for a
/// while. An empty file is what a program that saves by emptying the file
/// and then writing it leaves between the two, for as long as it is held
/// up: it is taken for a save only once it has stayed empty for
/// [`SAVE_GIVES_UP`], so that a take is not written over a save still
/// being made.
fn look_at(
    read: std::io::Result<Option<String>>,
    known: &str,
    seen: &mut Option<(String, Instant)>,
    unreadable: &mut Option<Instant>,
    now: Instant,
) -> Option<Result<bool, String>> {
    let text = match read {
        Ok(Some(text)) if text.is_empty() && !known.is_empty() => {
            let since = *unreadable.get_or_insert(now);
            if now.duration_since(since) < SAVE_GIVES_UP {
                *seen = None;
                return None;
            }
            // Emptied for good: still so since then, it is the save.
            return settled_save(Some(text), known, seen, now).map(Ok);
        }
        Ok(Some(text)) => Some(text),
        Ok(None) => {
            *seen = None;
            let since = *unreadable.get_or_insert(now);
            if now.duration_since(since) < SAVE_GIVES_UP {
                return None;
            }
            *unreadable = None;
            return Some(Err(
                "the song file cannot be read (it is not UTF-8 text)".to_string()
            ));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Some(Err(format!("the song file cannot be read ({e})"))),
    };
    *unreadable = None;
    settled_save(text, known, seen, now).map(Ok)
}

/// The text of a file, or `None` when what it holds is not all UTF-8, as
/// a file is while an editor that stopped in the middle of a character
/// writes it.
fn read_text(path: &Path) -> std::io::Result<Option<String>> {
    std::fs::read(path).map(|bytes| String::from_utf8(bytes).ok())
}

/// A layout file as it holds it now: the one beside the patch, or the one
/// inside a kind made of a patch. A file that is not there is an empty
/// layout. It is parsed and not checked, so that an op can mend it.
fn read_layout(file: &Path) -> Result<(String, Patch), Vec<String>> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(vec![format!("{}: {e}", file.display())]),
    };
    let layout = Patch::parse(&text).map_err(|errors| {
        let named = errors.iter().map(|e| format!("{}: {e}", file.display()));
        named.collect::<Vec<_>>()
    })?;
    Ok((text, layout))
}

/// What [`change_layout`] made: the file's turn, still held, the text and
/// the layout as written, the ops that undo the change, last first, and the
/// problems a layout that was wrong before still has.
type Changed = (crate::Turn, String, Patch, Vec<Op>, Vec<String>);

/// [`Changed`] without the turn, for a caller that holds it.
type ChangedInTurn = (String, Patch, Vec<Op>, Vec<String>);

/// Apply ops to a layout file in its turn, all or none, and write it. A
/// layout that a merge left wrong takes any op that applies, so that it can
/// be mended one op at a time; an op that makes a sound layout wrong is
/// refused.
fn change_layout(file: &Path, ops: &[Op]) -> Result<Changed, Vec<String>> {
    // Read, checked and replaced in one turn: `oj op` and `oj layout`
    // write the same file from other processes.
    let turn = crate::turn(file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    let (text, layout, undo, still) = change_layout_in_turn(file, ops)?;
    Ok((turn, text, layout, undo, still))
}

/// [`change_layout`] for a caller that holds the layout's turn already.
fn change_layout_in_turn(file: &Path, ops: &[Op]) -> Result<ChangedInTurn, Vec<String>> {
    let (mut text, layout) = read_layout(file)?;
    let (layout, undo, still) = layout_after(&layout, ops)?;
    for op in ops {
        crate::add_op(&mut text, op);
    }
    crate::replace(file, &text).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    Ok((text, layout, undo, still))
}

/// The ops these lines are.
fn parsed(lines: &[String]) -> Result<Vec<Op>, Vec<String>> {
    let parse = |line: &String| {
        Op::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["empty op".to_string()])
    };
    lines.iter().map(parse).collect()
}

/// Each problem said as part of `what`.
fn prefixed(what: &str, problems: Vec<String>) -> Vec<String> {
    problems
        .into_iter()
        .map(|p| format!("{what}: {p}"))
        .collect()
}

/// A path as the kinds folders name it, which are read through their real
/// path: the same folder reached another way is the same folder.
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// A parameter a plugin's editor is changing.
struct Editing {
    /// The value the patch gave it before: what undoing the change puts
    /// back. `None` when the patch left it at its default.
    before: Option<Const>,
    /// The value the plugin's state gave it before, where the patch gave it
    /// none: the state may be another by the time the change is undone.
    was: Option<f32>,
    /// A value the editor gave that is not an op yet.
    pending: Option<f32>,
    /// A person holds the control, and whether one let go of it.
    held: bool,
    let_go: bool,
    /// It comes with a sound the plugin was told to load, and since when.
    sound: Option<Instant>,
    /// An op was made for it.
    made_one: bool,
    /// When the last op for it was made, and when the editor last changed it.
    made: Instant,
    changed: Instant,
}

impl Editing {
    /// Whether it is no op yet because its sound still moves it: some say
    /// values on the way that are none. It becomes one together with what
    /// takes it back. One that is never still is not waited for.
    fn moves(&self, now: Instant) -> bool {
        self.sound.is_some_and(|since| {
            !self.held
                && !self.let_go
                && now.duration_since(self.changed) < EDIT_SETTLES
                && now.duration_since(since) < 4 * EDIT_SETTLES
        })
    }
}

/// A `more` text with one parameter of a plugin given a value: its pair
/// is changed where it is, or added at the end.
fn more_with(plugin: &crate::plugins::Plugin, had: &str, index: u32, value: f32) -> Option<String> {
    let name = plugin.others.iter().find(|(_, i)| *i == index)?.0.clone();
    let mut pairs: Vec<String> = had
        .split([';', '\n'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect();
    let this = |pair: &String| {
        let (wanted, _) = crate::plugins::read_more(plugin, pair.as_bytes());
        wanted.first().is_some_and(|(i, _)| *i == index)
    };
    let pair = format!("{name}={}", Const::Number(value));
    match pairs.iter().position(this) {
        Some(at) => pairs[at] = pair,
        None => pairs.push(pair),
    }
    Some(pairs.join("; "))
}

/// A `more` text without the pair of one parameter.
fn more_without(plugin: &crate::plugins::Plugin, had: &str, index: u32) -> String {
    let pairs: Vec<&str> = had
        .split([';', '\n'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .filter(|pair| {
            let (wanted, _) = crate::plugins::read_more(plugin, pair.as_bytes());
            wanted.first().is_none_or(|(i, _)| *i != index)
        })
        .collect();
    pairs.join("; ")
}

/// How often a parameter that an editor is changing becomes an op: often
/// enough to be seen moving, seldom enough that a turned knob is not a
/// flood of edits.
const EDIT_EVERY: Duration = Duration::from_millis(100);

/// A parameter an editor changed without a person holding it (a preset, a
/// plugin that sends no gestures) is one change once it has been still for
/// this long.
const EDIT_SETTLES: Duration = Duration::from_millis(500);

/// What an editor did to one parameter of a node inside a group.
#[derive(Debug, Clone, Copy)]
struct Turned {
    value: f32,
    /// What the plugin itself had before.
    was: Option<f32>,
    /// It came with a sound that a client asked for.
    sounds: bool,
}

/// What an editor gave the parameters of a node inside a group.
#[derive(Debug)]
struct InnerValues {
    /// When it gave the first, and the last.
    since: Instant,
    at: Instant,
    given: BTreeMap<crate::plugins::Param, Turned>,
    /// A hand let go of a control.
    let_go: bool,
}

impl InnerValues {
    /// Whether it is set now. One that is never still is not waited for when
    /// it comes with a sound: the sound's step waits for it.
    fn due(&self, now: Instant) -> bool {
        let still = now.duration_since(self.at);
        still >= EDIT_SETTLES
            || self.let_go && still >= EDIT_EVERY
            || self.given.values().any(|turned| turned.sounds)
                && now.duration_since(self.since) >= 4 * EDIT_SETTLES
    }
}

/// What takes back what an editor gave a node inside a group.
#[derive(Debug, Default)]
struct InnerUndo {
    /// What each parameter was, where that is known.
    was: BTreeMap<crate::plugins::Param, Option<Const>>,
    /// The inputs that had nothing before.
    bare: BTreeSet<String>,
    /// It came with a sound that a client asked for.
    sounds: bool,
}

/// Whether a node's plugin has the state the patch names for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stands {
    /// It has: what it holds is that, or newer.
    Has,
    /// It is still to be given it, or taking it.
    Waits,
    /// It plays without it: its bytes are not here, or it did not take them.
    /// What it holds is its default, or what a person made of that.
    Without,
}

/// Why what a plugin holds is not kept when it is [`Stands::Without`].
const WITHOUT: &str = "it plays without the state the patch names for it, \
                       which stays until another sound is picked";

/// How long a sound waits at most for what the pick before it left to be
/// named, so that each is a step of its own.
const LEFT_PATIENCE: Duration = Duration::from_millis(400);

/// The kind of each node of `patch`, by its id.
fn cards_of(patch: &Patch) -> HashMap<&str, &str> {
    let nodes = patch.nodes.iter();
    nodes.map(|n| (n.id.as_str(), n.kind.as_str())).collect()
}

impl Service {
    /// Make what the plugins' editors did into ops: one `set` for each
    /// parameter that changed, at most every [`EDIT_EVERY`], all in one
    /// edit; and, when a person lets go of a control (or a change settles),
    /// one `edited <node> <undo op>` line, so that a client can undo the
    /// whole gesture at once. A parameter that is wired keeps its wire: its
    /// change is not an op, and the wire's value comes back. One that is only
    /// moved around where it is set takes the change, and is moved from there.
    fn take_edits(&mut self) {
        use crate::plugins::{Edited, Param};
        let now = Instant::now();
        for edit in self.stage.player.sandbox.plugins.take_edits() {
            let mut was = None;
            let (param, value, held) = match edit.what {
                // Its state was given since, and comes after it.
                Edited::Sound(_) if self.unkept.is_void(&edit.node) => continue,
                Edited::Owed | Edited::Sound(Ok(_)) => {
                    if let Edited::Sound(Ok(sound)) = edit.what {
                        let [file, key] = sound.map(Const::Text);
                        let said = format!("sounded {} {file} {key}", edit.node);
                        self.picked(&edit.node);
                        self.unkept.loaded(&edit.node, Some(said));
                    }
                    if let Some(instance) = self.stage.player.sandbox.plugins.instance(&edit.node) {
                        self.unkept.owed(&edit.node, instance, now);
                    }
                    continue;
                }
                Edited::State { follows } => {
                    self.unkept.changed(&edit.node, now);
                    if !follows {
                        self.picked(&edit.node);
                    }
                    continue;
                }
                Edited::Perhaps => {
                    self.unkept.perhaps(&edit.node, now);
                    // It has no state to speak late of.
                    if self.stands(&edit.node) == Stands::Without {
                        self.picked(&edit.node);
                    }
                    continue;
                }
                Edited::Sound(Err(why)) => {
                    self.unkept.loaded(&edit.node, None);
                    self.tell_all(&format!("problem node '{}': {why}", edit.node));
                    continue;
                }
                Edited::Opened => {
                    if let Some(instance) = self.stage.player.sandbox.plugins.instance(&edit.node) {
                        self.unkept.opened(&edit.node, instance);
                    }
                    self.editor_said(&edit.node, true, Ok(()));
                    continue;
                }
                Edited::NotOpened(why) => {
                    self.unkept.not_opened(&edit.node);
                    self.editor_said(&edit.node, true, Err(why));
                    continue;
                }
                Edited::Closed => {
                    self.unkept.closed(&edit.node);
                    self.editor_said(&edit.node, false, Ok(()));
                    // A control held as the editor closed is let go of.
                    self.inner_held.retain(|(node, _), _| *node != edit.node);
                    for ((node, _), e) in self.editing.iter_mut() {
                        if *node == edit.node {
                            e.held = false;
                            e.let_go = true;
                        }
                    }
                    continue;
                }
                Edited::Begin(param) => (param, None, Some(true)),
                Edited::End(param) => (param, None, Some(false)),
                Edited::Value(param, value, had) => {
                    was = had;
                    (param, Some(value), None)
                }
            };
            // A parameter that has just become a port is changed by it.
            let mut param = match param {
                Param::Index(index) => match self.plugin(&edit.node).and_then(|p| {
                    p.params
                        .iter()
                        .find(|(_, i)| *i == index)
                        .map(|(port, _)| port.clone())
                }) {
                    Some(port) => Param::Port(port),
                    None => Param::Index(index),
                },
                port => port,
            };
            // Learning: the first control touched that has no port gets one.
            if let Param::Index(index) = param
                && self.learning.remove(&edit.node)
            {
                match self.expose(&edit.node, &index.to_string()) {
                    Ok(port) => {
                        self.tell_all(&format!("learned {}.{port}", edit.node));
                        param = Param::Port(port);
                    }
                    Err(problems) => {
                        for problem in problems {
                            self.tell_all(&format!("problem {problem}"));
                        }
                        continue;
                    }
                }
            }
            // A parameter with a port is set on it, one without in `more`.
            let port = match &param {
                Param::Port(port) => port.clone(),
                Param::Index(_) => "more".to_string(),
            };
            let node = (self.written(&edit.node)).and_then(|(_, patch, local)| patch.node(local));
            let spec = node.and_then(|node| self.specs.get(&node.kind));
            let range = spec.and_then(|spec| {
                let port = spec.ins.iter().find(|p| p.name == port)?;
                Some(port.min..=port.max)
            });
            // Some say values of a parameter outside the range they gave it.
            // No input takes those: the plugin's state alone holds them.
            let outside = matches!(param, Param::Port(_))
                && (range.as_ref().zip(value)).is_some_and(|(r, v)| !r.contains(&(v as f32)));
            let wired = self.held_by_wire(&edit.node, &port);
            // A plugin may load a preset and say no more of it than the
            // values that moved.
            let keeps = !wired && self.unkept.changed(&edit.node, now);
            if edit.node.contains('/') {
                let value = value.map(|value| (value as f32, was.map(|was| was as f32)));
                self.turned_inside(&edit.node, param, value, held, outside, now);
                continue;
            }
            if wired || range.is_none() {
                continue;
            }
            // Some plugins say values of their own as they start, or a while
            // after they were given a state. With no editor opened, no sound
            // asked for and no control held, nobody changed anything.
            let of = (edit.node.clone(), param.clone());
            let attended = keeps && self.unkept.attended(&edit.node);
            if value.is_some() && !attended && !self.editing.get(&of).is_some_and(|e| e.held) {
                continue;
            }
            let gesture = held.is_some() || self.editing.get(&of).is_some_and(|e| e.held);
            let sounds = !gesture && self.unkept.sounds(&edit.node);
            if (!gesture || outside) && !sounds {
                self.picked(&edit.node);
            }
            let before = self.constant(&edit.node, &port);
            let entry = self.editing.entry(of).or_insert(Editing {
                before,
                was: None,
                pending: None,
                held: false,
                let_go: false,
                sound: None,
                made_one: false,
                made: now - EDIT_EVERY,
                changed: now,
            });
            if let Some(held) = held {
                entry.held = held;
                entry.let_go |= !held;
            }
            if sounds {
                entry.sound.get_or_insert(now);
            }
            if let Some(value) = value {
                entry.pending = (!outside).then_some(value as f32);
                entry.changed = now;
                entry.was = entry.was.or(was.map(|was| was as f32));
            }
        }
        self.set_inside(now, false);
        self.finish_edits(now);
    }

    /// In the window of a node inside a group a control moved, or is held or
    /// let go of. `value` comes with what the plugin itself had before.
    fn turned_inside(
        &mut self,
        node: &str,
        param: crate::plugins::Param,
        value: Option<(f32, Option<f32>)>,
        held: Option<bool>,
        outside: bool,
        now: Instant,
    ) {
        let of = (node.to_string(), param);
        match held {
            Some(true) => drop(self.inner_held.insert(of.clone(), now)),
            Some(false) => {
                self.inner_held.remove(&of);
                if let Some(inner) = self.inner_values.get_mut(node) {
                    inner.let_go = true;
                }
            }
            None => {}
        }
        let Some((value, was)) = value else {
            return;
        };
        let gesture = match self.inner_held.get_mut(&of) {
            Some(moved) => {
                *moved = now;
                true
            }
            None => false,
        };
        // Nobody's: the patch has the last word on it.
        if !gesture && !self.unkept.attended(node) {
            return;
        }
        let sounds = !gesture && self.unkept.sounds(node);
        if (!gesture || outside) && !sounds {
            self.picked(node);
        }
        // No input takes it: the state has it.
        if outside {
            return;
        }
        let entry = (self.inner_values.entry(of.0)).or_insert_with(|| InnerValues {
            since: now,
            at: now,
            given: BTreeMap::new(),
            let_go: false,
        });
        entry.at = now;
        let was = entry.given.get(&of.1).map_or(was, |had| had.was);
        let turned = Turned { value, was, sounds };
        entry.given.insert(of.1, turned);
    }

    /// Whether a hand still moves something in the window of a node inside a
    /// group, or what it moved is not set there yet.
    fn moves_inside(&self, node: &str, now: Instant) -> bool {
        self.inner_values.contains_key(node)
            || (self.inner_held.iter())
                // A control that a plugin never says is let go of holds up none.
                .any(|((of, _), moved)| of == node && now.duration_since(*moved) < 4 * EDIT_SETTLES)
    }

    /// Where the value of a node's input is set: there, or, when a port of
    /// the group it is inside leads to it, on that port of the group's node,
    /// however far out. `None` when a wire says what it is.
    fn set_at(&self, node: &str, port: &str) -> Option<(String, String)> {
        let (mut node, mut port) = (node.to_string(), port.to_string());
        loop {
            let (kind, patch, local) = self.written(&node)?;
            let Some(kind) = kind else {
                return (!self.held_by_wire(&node, &port)).then_some((node, port));
            };
            let to = |p: &oj_core::PortRef| p.node == local && p.port == port;
            if patch.wires.iter().any(|w| to(&w.to)) {
                return None;
            }
            let mut ports = self.specs.get(kind)?.ins.iter();
            let Some(lead) = ports.find(|p| p.inner.iter().any(to)) else {
                return Some((node, port));
            };
            let name = lead.name.clone();
            node = node.rsplit_once('/')?.0.to_string();
            port = name;
        }
    }

    /// Whether an input of a node takes this value.
    fn in_range(&self, node: &str, port: &str, value: f32) -> bool {
        let written = self.written(node);
        let node = written.and_then(|(_, patch, local)| patch.node(local));
        node.and_then(|node| self.specs.get(&node.kind))
            .and_then(|spec| spec.ins.iter().find(|p| p.name == port))
            .is_some_and(|p| (p.min..=p.max).contains(&value))
    }

    /// The op that sets an input of a node, or without a value unsets it: on
    /// the patch, or for a node inside a group on the patch in there.
    fn line_for(&self, node: &str, port: &str, value: Option<&Const>) -> String {
        let (within, local) = match self.written(node) {
            Some((Some(kind), _, local)) => (format!("inside {kind} "), local),
            _ => (String::new(), node),
        };
        match value {
            Some(value) => format!("{within}set {local}.{port} {value}"),
            None => format!("{within}unset {local}.{port}"),
        }
    }

    /// In a node's window a person picked something, a preset say, or it was
    /// told to load a sound.
    fn picked(&mut self, node: &str) {
        let named = self.written_constant(node, "state");
        self.unkept.picked(node, || named);
    }

    /// A client sets these inputs now: what a window did to them before that
    /// is over, and is told first.
    fn finish_before(&mut self, ops: &[Op]) {
        use crate::plugins::Param;
        // The state the patch names already, given back to a plugin in which
        // a person has picked another: to the patch alone it is no change.
        for op in ops {
            if let Op::Set { port, value } = op {
                let (node, port) = (port.node.as_str(), port.port.as_str());
                if port == "state"
                    && self.unkept.differs(node)
                    && self.constant(node, port).as_ref() == Some(value)
                {
                    self.stage.player.sandbox.plugins.give_again(node);
                }
            }
        }
        // Another state takes the place of what a sound was still moving.
        let given = |node: &str| {
            ops.iter().any(|op| {
                let (Op::Set { port, .. } | Op::Unset { port }) = op else {
                    return false;
                };
                port.node == node && port.port == "state"
            })
        };
        self.editing
            .retain(|(node, _), e| e.held || e.made_one || e.sound.is_none() || !given(node));
        for op in ops {
            if let Op::Set { port, .. } | Op::Unset { port } = op
                && port.port == "state"
            {
                self.unkept.gives(&port.node);
                self.to_load.remove(&port.node);
            }
        }
        self.finish_led(None, ops);
        if self.editing.is_empty() {
            return;
        }
        let sets = |(node, param): &(String, Param)| {
            ops.iter().any(|op| {
                let (Op::Set { port, .. } | Op::Unset { port }) = op else {
                    return false;
                };
                port.node == *node
                    && match param {
                        Param::Port(name) => port.port == *name,
                        Param::Index(_) => port.port == "more",
                    }
            })
        };
        for (key, e) in self.editing.iter_mut() {
            e.let_go |= !e.held && sets(key);
        }
        self.finish_edits(Instant::now());
        // What cannot be told yet, since it waits for more of its step, is
        // the client's from now on.
        self.editing.retain(|key, e| e.held || !sets(key));
        // What a hand still holds goes back to what the client sets.
        for (key, e) in self.editing.iter_mut().filter(|(key, _)| sets(key)) {
            let port = match &key.1 {
                Param::Port(name) => name.as_str(),
                Param::Index(_) => "more",
            };
            for op in ops {
                match op {
                    Op::Set { port: at, value } if at.node == key.0 && at.port == port => {
                        e.before = Some(value.clone());
                    }
                    Op::Unset { port: at } if at.node == key.0 && at.port == port => {
                        e.before = None;
                    }
                    _ => {}
                }
            }
        }
    }

    /// As [`Service::finish_before`], for a group's ports that lead to what a
    /// window turned further in: ops on the patch inside `kind`, or on the
    /// patch itself.
    fn finish_led(&mut self, kind: Option<&str>, ops: &[Op]) {
        use crate::plugins::Param;
        let own = |service: &Service, node: &str, param: &Param| {
            let Param::Port(port) = param else {
                return false;
            };
            let Some((at, name)) = service.set_at(node, port).filter(|(at, _)| at != node) else {
                return false;
            };
            service.written(&at).is_some_and(|(of, _, local)| {
                of == kind
                    && ops.iter().any(|op| match op {
                        Op::Set { port, .. } | Op::Unset { port } => {
                            port.node == local && port.port == name
                        }
                        _ => false,
                    })
            })
        };
        let given = (self.inner_values.iter())
            .flat_map(|(node, inner)| inner.given.keys().map(move |param| (node, param)));
        let undone = (self.inner_undo.iter())
            .flat_map(|(node, undo)| undo.was.keys().map(move |param| (node, param)));
        let here: Vec<(String, Param)> = (given.chain(undone))
            .filter(|(node, param)| own(self, node, param))
            .map(|(node, param)| (node.clone(), param.clone()))
            .collect();
        if here.is_empty() {
            return;
        }
        let now = Instant::now();
        self.set_inside(now, true);
        self.finish_edits(now);
        // What could not be set or told yet is the client's from now on.
        for (node, param) in &here {
            if let Some(inner) = self.inner_values.get_mut(node) {
                inner.given.remove(param);
            }
            if let Some(undo) = self.inner_undo.get_mut(node) {
                undo.was.remove(param);
            }
        }
        self.inner_values.retain(|_, inner| !inner.given.is_empty());
    }

    /// As [`Service::finish_before`], for ops on the patch inside a kind:
    /// they are every node's that is written there.
    fn finish_before_inside(&mut self, kind: &str, ops: &[Op]) {
        use crate::plugins::Param;
        self.finish_led(Some(kind), ops);
        let plugins = self.stage.player.sandbox.plugins.names();
        let mut here: Vec<(String, String)> = Vec::new();
        for node in plugins {
            if let Some((Some(of), _, local)) = self.written(&node)
                && of == kind
            {
                let local = local.to_string();
                here.push((node, local));
            }
        }
        let sets = |local: &str, name: Option<&str>| {
            ops.iter().any(|op| match op {
                Op::Set { port, .. } | Op::Unset { port } => {
                    port.node == local && name.is_none_or(|name| port.port == name)
                }
                _ => false,
            })
        };
        here.retain(|(_, local)| sets(local, None));
        if here.is_empty() {
            return;
        }
        let own = |local: &str, param: &Param| match param {
            Param::Port(name) => sets(local, Some(name)),
            Param::Index(_) => sets(local, Some("more")),
        };
        // Another state takes the place of what a sound was still moving.
        for (node, local) in &here {
            if let Some(inner) = self.inner_values.get_mut(node)
                && sets(local, Some("state"))
            {
                inner.given.retain(|_, turned| !turned.sounds);
            }
        }
        self.inner_values.retain(|_, inner| !inner.given.is_empty());
        let now = Instant::now();
        self.set_inside(now, true);
        self.finish_edits(now);
        // What could not be set yet, since someone else has the patch's turn,
        // is the client's from now on; and a hand that still holds a control
        // goes back to what the client sets.
        for (node, local) in &here {
            if let Some(inner) = self.inner_values.get_mut(node) {
                inner.given.retain(|param, _| !own(local, param));
            }
            if let Some(undo) = self.inner_undo.get_mut(node) {
                undo.was.retain(|param, _| !own(local, param));
                undo.bare.retain(|port| !sets(local, Some(port)));
            }
        }
        self.inner_values.retain(|_, inner| !inner.given.is_empty());
        for (node, local) in &here {
            for op in ops {
                let (port, value) = match op {
                    Op::Set { port, value } => (port, Some(value)),
                    Op::Unset { port } => (port, None),
                    _ => continue,
                };
                if port.node != *local || port.port != "state" {
                    continue;
                }
                if value.is_some()
                    && self.unkept.differs(node)
                    && self.written_constant(node, "state").as_ref() == value
                {
                    self.stage.player.sandbox.plugins.give_again(node);
                }
                self.unkept.gives(node);
                self.to_load.remove(node);
            }
        }
    }

    /// Make the values that are due ops, and tell what is done as steps.
    fn finish_edits(&mut self, now: Instant) {
        use crate::plugins::Param;
        // The values that are due, as one edit.
        let mut due = Vec::new();
        let mut done = Vec::new();
        for ((node, param), e) in self.editing.iter_mut() {
            if e.moves(now) {
                continue;
            }
            let letting_go = !e.held;
            if let Some(value) = e.pending {
                // Only a control let go of skips the wait: values that come
                // with no gesture are as few as those of a held one.
                if e.let_go || now.duration_since(e.made) >= EDIT_EVERY {
                    due.push((node.clone(), param.clone(), value));
                    e.pending = None;
                    e.made = now;
                }
            }
            let settled = now.duration_since(e.changed) >= EDIT_SETTLES || e.sound.is_some();
            if e.pending.is_none() && letting_go && (settled || e.let_go) {
                done.push((node.clone(), param.clone()));
            }
        }
        due.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
        // A wire a client made since the value came keeps its input: the
        // value is not set behind it.
        due.retain(|(node, param, _)| {
            let port = match param {
                Param::Port(port) => port.as_str(),
                Param::Index(_) => "more",
            };
            !self.held_by_wire(node, port)
        });
        let made: Vec<(String, Param)> =
            due.iter().map(|(n, p, _)| (n.clone(), p.clone())).collect();
        let mut lines: Vec<String> = Vec::new();
        let mut more: Vec<(String, String)> = Vec::new();
        for (node, param, value) in due {
            match param {
                Param::Port(port) => {
                    lines.push(format!("set {node}.{port} {}", Const::Number(value)))
                }
                Param::Index(index) => {
                    // Into the node's `more`, as the ops before it left it.
                    let had = match more.iter().position(|(n, _)| *n == node) {
                        Some(at) => more.remove(at).1,
                        None => match self.constant(&node, "more") {
                            Some(Const::Text(text)) => text,
                            _ => String::new(),
                        },
                    };
                    let Some(text) = self
                        .plugin(&node)
                        .and_then(|p| more_with(p, &had, index, value))
                    else {
                        continue;
                    };
                    more.push((node, text));
                }
            }
        }
        for (node, text) in more {
            lines.push(format!("set {node}.more {}", Const::Text(text)));
        }
        if !lines.is_empty() {
            match self.ops(&lines) {
                // Only a change that was made is undone.
                Ok(_) => {
                    for key in &made {
                        if let Some(e) = self.editing.get_mut(key) {
                            e.made_one = true;
                        }
                    }
                }
                Err(problems) => {
                    for problem in problems {
                        self.tell_all(&format!(
                            "problem the editor's change was not made: {problem}"
                        ));
                    }
                }
            }
        }
        // What is done in one window is one step: a hand on two controls, a
        // preset that moves many.
        done.sort();
        let mut nodes: Vec<String> = done.iter().map(|(node, _)| node.clone()).collect();
        nodes.extend(self.unkept.picks());
        nodes.extend(self.inner_undo.keys().cloned());
        nodes.sort();
        nodes.dedup();
        for node in nodes {
            // A control that a plugin never says is let go of holds up none.
            let busy = |(key, e): (&(String, Param), &Editing)| {
                let idle = e.held
                    && e.pending.is_none()
                    && now.duration_since(e.changed) >= 4 * EDIT_SETTLES;
                key.0 == node && !idle && !e.moves(now) && !done.contains(key)
            };
            if self.editing.iter().any(busy)
                || self.unkept.pick_waits(&node)
                || self.moves_inside(&node, now)
            {
                continue;
            }
            let turned = (done.iter().filter(|(of, _)| *of == node))
                .filter_map(|key| Some((key.1.clone(), self.editing.remove(key)?)))
                .filter(|(_, e)| e.made_one)
                .collect();
            self.tell_step(&node, turned);
        }
    }

    /// Tell what takes back the values a window gave a node's parameters,
    /// and the state something picked in it has replaced: to every client,
    /// and to the one whose window it is as one step.
    fn tell_step(&mut self, node: &str, turned: Vec<(crate::plugins::Param, Editing)>) {
        use crate::plugins::Param;
        let inner = self.inner_undo.remove(node).unwrap_or_default();
        let sounds = inner.sounds || turned.iter().any(|(_, e)| e.sound.is_some());
        // What each parameter was, and the inputs the patch gave nothing
        // before, which it is given now.
        let mut was = inner.was;
        let mut bare = inner.bare;
        for (param, e) in turned {
            if e.before.is_none() {
                bare.insert(match &param {
                    Param::Port(port) => port.clone(),
                    Param::Index(_) => "more".to_string(),
                });
            }
            let before = match (&param, e.before) {
                (Param::Port(_), before) => before,
                (Param::Index(index), Some(Const::Text(text))) => {
                    self.more_of(node, &text, *index).map(Const::Number)
                }
                (Param::Index(_), _) => None,
            };
            was.insert(param, before.or(e.was.map(Const::Number)));
        }
        let mut undo = Vec::new();
        let mut more: Option<String> = None;
        for (param, was) in was {
            match param {
                Param::Port(port) => {
                    let (at, port) = (self.set_at(node, &port)).unwrap_or((node.to_string(), port));
                    undo.push(self.line_for(&at, &port, was.as_ref()));
                }
                // Only this parameter's pair goes back to what it was: the
                // others in `more` may have changed since.
                Param::Index(index) => {
                    let Some(plugin) = self.written_plugin(node) else {
                        continue;
                    };
                    let now = more.take().unwrap_or_else(|| self.more_text(node));
                    more = match was {
                        Some(Const::Number(value)) => more_with(plugin, &now, index, value),
                        _ => Some(more_without(plugin, &now, index)),
                    };
                }
            }
        }
        if let Some(text) = more {
            let text = Some(Const::Text(text)).filter(|text| *text != Const::Text(String::new()));
            undo.push(self.line_for(node, "more", text.as_ref()));
        }
        let mut said = String::new();
        let mut hand = self.hand(node);
        let picker = self.picker(node);
        if let Some((pick, with, owes)) = self.unkept.told(node, picker) {
            hand = picker;
            for sound in &pick.sounds {
                self.tell_all(sound);
            }
            if pick.named.is_none() {
                bare.insert("state".to_string());
            }
            let before = pick.named.or_else(|| {
                Some(Const::Blob {
                    hash: self.unkept.before(node)?,
                    name: format!("{}.state", node.rsplit('/').next()?),
                })
            });
            // One with no state to give back is its values alone, and so is
            // one in a kind that is not changed from here.
            if let Some(before) = before.filter(|_| self.may_set(node)) {
                undo.push(self.line_for(node, "state", Some(&before)));
                said.push_str(if with { " more" } else { "" });
                said.push_str(if owes { " owes" } else { "" });
            }
        } else if sounds {
            // The sound itself was told: these go with it.
            hand = self.picker(node);
            said.push_str(" more");
            said.push_str(if self.unkept.owes(node) { " owes" } else { "" });
        }
        if undo.is_empty() {
            return;
        }
        if !bare.is_empty() {
            let bare: Vec<&str> = bare.iter().map(String::as_str).collect();
            said.push_str(&format!(" bare={}", bare.join(",")));
        }
        let mut lines = vec![format!("step {node} {}{said}", undo.len())];
        lines.extend(undo.iter().map(|op| format!("edited {node} {op}")));
        if let Some(hand) = hand {
            self.say(hand, Message::all(&lines));
        }
        self.tell_all_but(hand, &Message::all(&lines[1..]));
    }

    /// Whether an op on this node may be made: one inside a kind only where
    /// this project may change that.
    fn may_set(&self, node: &str) -> bool {
        match self.written(node) {
            Some((Some(kind), ..)) => {
                let own = |kind: &str| self.own_files(kind, &self.own_kind(kind)?);
                crate::trust::may_change_kinds().is_ok() && own(kind).is_ok()
            }
            _ => true,
        }
    }

    /// The text of a node's `more`.
    fn more_text(&self, node: &str) -> String {
        match self.written_constant(node, "more") {
            Some(Const::Text(text)) => text,
            _ => String::new(),
        }
    }

    /// What a `more` text gives one parameter of a node's plugin.
    fn more_of(&self, node: &str, text: &str, index: u32) -> Option<f32> {
        let (said, _) = crate::plugins::read_more(self.written_plugin(node)?, text.as_bytes());
        said.into_iter()
            .find(|(i, _)| *i == index)
            .map(|(_, value)| value)
    }

    /// The client whose doing it is what happens in a node's window: the last
    /// that asked for it, or, once that is gone, the only one there.
    fn hand(&self, node: &str) -> Option<u64> {
        self.one_of(self.hands.get(node).copied())
    }

    /// The client whose doing a node's last pick is: the one that asked for
    /// the sound, or the one with the window.
    fn picker(&self, node: &str) -> Option<u64> {
        match self.unkept.by(node) {
            None => self.hand(node),
            by => self.one_of(by),
        }
    }

    /// This client, or, once it is gone, the only one there.
    fn one_of(&self, client: Option<u64>) -> Option<u64> {
        let greeted = |id: &u64| self.clients.get(id).is_some_and(|c| c.greeted);
        client.filter(greeted).or_else(|| {
            let mut all = self.clients.keys().copied().filter(greeted);
            all.next().filter(|_| all.next().is_none())
        })
    }

    /// Have a node's plugin load one of its sounds, in place of one it was to
    /// load before: at once, or when it has the state the patch names, which
    /// would else go over the sound. `client` hears what takes it back.
    fn load_sound(&mut self, client: u64, node: &str, file: &str, key: &str) -> Result<(), String> {
        self.stage.player.sandbox.plugins.running(node)?;
        let sound = [file, key].map(String::from);
        let asked = (client, Instant::now(), sound);
        self.to_load.insert(node.to_string(), asked);
        self.load_sounds(Some(node))
    }

    /// Pass on the sounds whose plugins can take them now: that of `only`, or
    /// all.
    fn load_sounds(&mut self, only: Option<&str>) -> Result<(), String> {
        let mut result = Ok(());
        for (node, (client, since, [file, key])) in std::mem::take(&mut self.to_load) {
            let running = self.stage.player.sandbox.plugins.running(&node).is_ok();
            // While the patch does not play as it is written, nothing comes.
            let waits = running && !self.broken && self.stands(&node) == Stands::Waits;
            if only.is_some_and(|only| only != node) || waits {
                self.to_load.insert(node, (client, since, [file, key]));
                continue;
            }
            // What the sound before it moved is part of that one.
            if self.inner_values.contains_key(&node) {
                self.set_inside(Instant::now(), true);
            }
            for ((of, _), e) in self.editing.iter_mut() {
                e.let_go |= *of == node && e.sound.is_some() && !e.held;
            }
            self.finish_edits(Instant::now());
            // A step of its own goes back to what that one left.
            if running && since.elapsed() < LEFT_PATIENCE && self.unkept.leaves(&node) {
                self.to_load.insert(node, (client, since, [file, key]));
                continue;
            }
            let mut ask = || {
                self.ask_before(&node);
                let plugins = &mut self.stage.player.sandbox.plugins;
                plugins.ask_sound(&node, &file, &key)?;
                if let Some(instance) = plugins.instance(&node) {
                    self.unkept.load(&node, instance, client);
                }
                Ok(())
            };
            if let Err(why) = ask() {
                result = Err(why);
            }
        }
        result
    }

    /// How a node's plugin stands to the state that the patch names for it.
    fn stands(&self, node: &str) -> Stands {
        let plugins = &self.stage.player.sandbox.plugins;
        // One that something drives has what comes from there.
        let hash = (self.given(node).named).filter(|_| self.fed(node, "state").is_none());
        let named = hash.and_then(|hash| self.store.held(&hash));
        let lacks = |hash: [u8; 32]| self.lacking.contains_key(&hash);
        if !plugins.settled(node, named.as_ref()) {
            return Stands::Waits;
        }
        match (hash, named) {
            (Some(hash), None) if !lacks(hash) => Stands::Waits,
            (Some(_), None) => Stands::Without,
            (Some(_), Some(_)) if plugins.refused(node) => Stands::Without,
            _ => Stands::Has,
        }
    }

    /// Before a node's editor opens or it loads a sound: what its plugin
    /// holds is asked for when the patch names nothing, and kept beside it, so
    /// that what is picked first can be taken back. The patch stays as it is.
    fn ask_before(&mut self, node: &str) {
        let given = self.given(node);
        let plugins = &mut self.stage.player.sandbox.plugins;
        let asks = given.named.is_none() && self.unkept.wants_before(node);
        // One that has only just opened holds its default, which is right. One that cannot be asked has ended, which is said on its own.
        if let Some(Ok(instance)) = asks.then(|| plugins.ask_state(node)) {
            self.unkept.asked_before(node, instance, given);
        }
    }

    /// Ask for a plugin's editor to open or close: `client` is answered by
    /// [`Service::editor_said`].
    fn ask_editor(&mut self, client: u64, node: &str, open: bool) -> Result<(), String> {
        // First, so that nothing done in the window is in it.
        if open {
            self.ask_before(node);
            self.unkept.opens(node);
        }
        let instance = self.stage.player.sandbox.plugins.ask_editor(node, open)?;
        if open {
            self.hands.insert(node.to_string(), client);
        }
        if let Some(found) = self.clients.get_mut(&client) {
            found
                .waiting
                .push_back(Waiting::now(Wait::Editor(instance, open)));
        }
        Ok(())
    }

    /// A plugin's editor opened or closed, or did not open: every client
    /// hears of a change, and the one that asked for it is answered.
    fn editor_said(&mut self, node: &str, open: bool, came: Result<(), String>) {
        let instance = self.stage.player.sandbox.plugins.instance(node);
        let asked = instance.map(|instance| Wait::Editor(instance, open));
        // Two may have asked: the plugin answers the first one first.
        let client = (self.clients.iter())
            .flat_map(|(client, c)| c.waiting.iter().map(move |w| (*client, w)))
            .filter(|(_, w)| w.answer.is_none() && Some(w.what) == asked)
            .min_by_key(|(_, w)| w.since)
            .map(|(client, _)| client);
        let lines = match came {
            Ok(()) => {
                let line = format!("editor {node} {}", if open { "open" } else { "closed" });
                self.tell_all_but(client, &Message::one(line.clone()));
                vec![line, "ok".to_string()]
            }
            Err(why) => refusal(vec![why]),
        };
        if let Some(client) = client {
            self.answer_wait(client, |w| Some(*w) == asked, lines);
        }
    }

    /// Answer whoever waits for the editor of a plugin that has ended, or
    /// that has not done it in [`EDITOR_PATIENCE`]: the plugin itself is left
    /// alone, since it may well play on.
    fn give_up_editors(&mut self) {
        let plugins = &self.stage.player.sandbox.plugins;
        let mut late = Vec::new();
        for (client, c) in &self.clients {
            for wait in c.waiting.iter().filter(|w| w.answer.is_none()) {
                let Wait::Editor(instance, _) = wait.what else {
                    continue;
                };
                if !plugins.runs(instance) {
                    late.push((*client, wait.what, "its plugin has ended".to_string()));
                } else if wait.since.elapsed() > EDITOR_PATIENCE {
                    let why = format!(
                        "the plugin has not done it in {} seconds",
                        EDITOR_PATIENCE.as_secs()
                    );
                    late.push((*client, wait.what, why));
                }
            }
        }
        for (client, what, why) in late {
            self.answer_wait(client, |w| *w == what, refusal(vec![why]));
        }
    }

    /// Keep what the plugins hold of their own once it is due
    /// ([`crate::states`]), and name it in the patch. Nothing is waited for.
    fn keep_states(&mut self) {
        let plugins = &self.stage.player.sandbox.plugins;
        self.unkept
            .follow(|node| Some((plugins.instance(node)?, plugins.given_at(node))));
        for node in self.unkept.due(Instant::now()) {
            let given = self.given(&node);
            // What it had before, or its default, is not to take the place
            // of what the patch names. A sound picked since is.
            match self.stands(&node) {
                Stands::Has => {}
                // The patch is in the middle of an edit, or to be mended.
                Stands::Waits if self.owed || self.broken => {
                    self.unkept.later(&node);
                    continue;
                }
                Stands::Without if self.unkept.is_pick(&node) => {}
                stands => {
                    self.unkept.holds_nothing(&node);
                    if stands == Stands::Without {
                        self.say_not_kept(&node, WITHOUT);
                    }
                    continue;
                }
            }
            // One that cannot be asked has ended, which is said on its own.
            if let Ok(instance) = self.stage.player.sandbox.plugins.ask_state(&node) {
                self.unkept.asked(&node, instance, given);
            }
        }
        let plugins = &mut self.stage.player.sandbox.plugins;
        let mut done = Vec::new();
        for (instance, state) in plugins.take_states() {
            match state {
                // A plugin with nothing to say has nothing to keep, and
                // what was kept of it before is not thrown away for that.
                Ok(bytes) if bytes.is_empty() => done.push((instance, Ok(()))),
                Ok(bytes) => {
                    let sent = match &self.keeper {
                        Some(keeper) => Ok(keeper.keep(instance, bytes)),
                        None => crate::states::Keeper::start(crate::blobs::own_dir(&self.path))
                            .map(|new| self.keeper.insert(new).keep(instance, bytes)),
                    };
                    match sent {
                        Ok(true) => {}
                        Ok(false) => done.push((instance, Err("its thread ended".to_string()))),
                        Err(e) => done.push((instance, Err(e.to_string()))),
                    }
                }
                Err(why) => done.push((instance, Err(why))),
            }
        }
        let mut kept: Vec<_> = (std::mem::take(&mut self.unnamed).into_iter())
            .map(|kept| (kept.instance, Ok(kept)))
            .collect();
        kept.extend(self.keeper.iter().flat_map(|k| k.kept()));
        for (instance, kept) in kept {
            let named = match kept.map(|kept| self.name_state(kept)) {
                Ok(Ok(None)) => Ok(()),
                // Its turn comes: it is tried again.
                Ok(Ok(Some(kept))) => {
                    self.unnamed.push(kept);
                    continue;
                }
                Ok(Err(why)) => Err(why.join("; ")),
                Err(why) => Err(why),
            };
            done.push((instance, named));
        }
        for (instance, kept) in done {
            let Some((node, _)) = self.unkept.node_of(instance) else {
                continue;
            };
            // A pick that left the state it found is whole too.
            let picker = self.picker(&node);
            if self.unkept.answered(&node) {
                if let Some(hand) = picker {
                    self.say(hand, Message::one(format!("named {node}")));
                }
                // It is still a pick when it is tried again.
                if kept.is_err() {
                    self.unkept.still_owes(&node);
                }
            }
            match kept {
                Ok(()) => drop(self.unkept_said.remove(&node)),
                Err(why) => self.say_not_kept(&node, &why),
            }
        }
    }

    /// Say why what a node's plugin holds is not kept: once, not after every
    /// change.
    fn say_not_kept(&mut self, node: &str, why: &str) {
        if self.unkept_said.get(node).is_some_and(|said| said == why) {
            return;
        }
        self.tell_all(&format!(
            "problem what the plugin of {node} holds is not kept: {why}"
        ));
        self.unkept_said.insert(node.to_string(), why.to_string());
    }

    /// What a node's plugin has been given so far: by the patch, and by the
    /// engine, which gives it with the next block.
    fn given(&self, node: &str) -> crate::states::Given {
        crate::states::Given {
            named: match self.written_constant(node, "state") {
                Some(Const::Blob { hash, .. }) => Some(hash),
                _ => None,
            },
            gives: self.stage.player.sandbox.plugins.gives(node),
        }
    }

    /// Set a node's `state` to what its plugin was found to hold, unless
    /// the patch says so already, or its state comes from elsewhere, or it
    /// was given another since it was asked. It is given back when someone
    /// else has the patch's turn, which the sound does not wait for.
    fn name_state(
        &mut self,
        kept: crate::states::Kept,
    ) -> Result<Option<crate::states::Kept>, Vec<String>> {
        if kept.fresh {
            self.states_made.insert(kept.hash);
        }
        let Some((node, asked)) = self.unkept.node_of(kept.instance) else {
            return Ok(None);
        };
        if self.unkept.is_before(&node, kept.hash) {
            return Ok(None);
        }
        let Some((kind, _, local)) = self.written(&node) else {
            return Ok(None);
        };
        let (kind, local) = (kind.map(str::to_string), local.to_string());
        let given = self.given(&node);
        if given != asked || given.named == Some(kept.hash) || self.fed(&node, "state").is_some() {
            return Ok(None);
        }
        // One turn for the bytes and the op that names them, as in
        // `save_plugin`: a `blob gc` since may have taken them away.
        let turn = crate::try_turn(&self.path)
            .map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        let Some(_turn) = turn else {
            return Ok(Some(kept));
        };
        // The file may hold an edit that this has not heard of.
        if kind.is_none() {
            self.catch_up("the state was not kept")?;
            let there = self.written(&node).is_some() && self.fed(&node, "state").is_none();
            if !there || self.given(&node) != asked {
                return Ok(None);
            }
        }
        if self.store.locate(&kept.hash).is_none() {
            self.store.put(&kept.bytes).map_err(|e| vec![e])?;
        }
        self.store.remember(kept.hash, kept.bytes.clone());
        let constant = Const::Blob {
            hash: kept.hash,
            name: format!("{local}.state"),
        };
        let op = [format!("set {local}.state {constant}")];
        // Before the op, as in `save_plugin`.
        let plugins = &mut self.stage.player.sandbox.plugins;
        plugins.holds(&node, kept.instance, kept.bytes);
        // Nobody set that: what a person picked is their doing, and theirs
        // alone; a sound, of the client that asked for it.
        let picker = self.picker(&node);
        let named = match self.unkept.is_pick(&node) {
            true => picker.map(Some),
            false => Some(None),
        };
        let named = named.map(|client| (client, format!("named {node}")));
        match kind {
            None => {
                // Said before the op, so that a client never takes it for
                // somebody's, however soon it looks at it.
                self.with_edit = named.map(|(client, line)| (client, line + " next"));
                let made = self.ops_in_turn(&op);
                self.with_edit = None;
                made?;
            }
            Some(kind) => {
                self.change_inside(&kind, &op)?;
                match named {
                    Some((Some(client), line)) => self.say(client, Message::one(line)),
                    Some((None, line)) => self.tell_all(&line),
                    None => {}
                }
            }
        }
        self.unkept.named(&node);
        Ok(None)
    }

    /// Set what the editors gave the parameters of nodes inside groups in
    /// the patches inside, once each has been still for [`EDIT_SETTLES`], or
    /// all of them at once with `all`. A change of a kind is a heavier thing
    /// than an op, too heavy for every step of a knob; and it is made before
    /// the patch's old value goes over the editor's again.
    fn set_inside(&mut self, now: Instant, all: bool) {
        let due: Vec<String> = (self.inner_values.iter())
            .filter(|(_, inner)| all || inner.due(now))
            .map(|(node, _)| node.clone())
            .collect();
        if due.is_empty() {
            return;
        }
        // The sound does not wait for someone else's turn: later, then.
        let turn = match crate::try_turn(&self.path) {
            Ok(None) => return,
            Ok(Some(turn)) => Ok(turn),
            Err(e) => Err(vec![format!("{}: {e}", self.path.display())]),
        };
        for node in due {
            let Some(inner) = self.inner_values.remove(&node) else {
                continue;
            };
            if self.written(&node).is_none() {
                continue;
            }
            for (kind, (ops, undo)) in self.values_inside(&node, &inner) {
                let made = match (&turn, &kind) {
                    (Ok(_), Some(kind)) => self.change_inside(kind, &ops),
                    (Ok(_), None) => self.ops_in_turn(&ops),
                    (Err(why), _) => Err(why.clone()),
                };
                match made {
                    Ok(_) => {
                        // What was there before the first of them.
                        let first = self.inner_undo.entry(node.clone()).or_default();
                        for (param, was) in undo.was {
                            first.was.entry(param).or_insert(was);
                        }
                        first.bare.extend(undo.bare);
                        first.sounds |= undo.sounds;
                    }
                    Err(problems) => {
                        for problem in problems {
                            self.tell_all(&format!(
                                "problem the editor's change was not made: {problem}"
                            ));
                        }
                    }
                }
            }
        }
    }

    /// The values an editor gave a node inside a group, as ops, and what
    /// takes them back: by the kind whose patch they are on, or on the patch
    /// itself, where a port of its group leads to the input.
    fn values_inside(
        &self,
        node: &str,
        inner: &InnerValues,
    ) -> BTreeMap<Option<String>, (Vec<String>, InnerUndo)> {
        use crate::plugins::Param;
        let mut made: BTreeMap<Option<String>, (Vec<String>, InnerUndo)> = BTreeMap::new();
        let Some((within, _, local)) = self.written(node) else {
            return made;
        };
        let within = within.map(String::from);
        let plugin = self.written_plugin(node);
        let has_more = (self.written(node))
            .and_then(|(_, patch, local)| self.specs.get(&patch.node(local)?.kind))
            .is_some_and(|spec| spec.ins.iter().any(|p| p.name == "more"));
        let had = self.written_constant(node, "more");
        let text = self.more_text(node);
        let mut more = text.clone();
        // What a preset moved is in the state, and one turned by hand too: a
        // hand's is said beside it, so that it can be taken back.
        let by_hand = !self.unkept.is_pick(node);
        for (param, turned) in &inner.given {
            let was = turned.was.map(Const::Number);
            let (kind, was) = match param {
                Param::Port(port) => {
                    let at = self.set_at(node, port);
                    let Some((at, name)) =
                        at.filter(|(at, name)| self.in_range(at, name, turned.value))
                    else {
                        continue;
                    };
                    let Some((kind, _, there)) = self.written(&at) else {
                        continue;
                    };
                    let kind = kind.map(String::from);
                    let value = Const::Number(turned.value);
                    let (ops, undo) = made.entry(kind.clone()).or_default();
                    ops.push(format!("set {there}.{name} {value}"));
                    let before = self.written_constant(&at, &name);
                    if before.is_none() {
                        undo.bare.insert(match at == node {
                            true => name,
                            false => format!("{at}.{name}"),
                        });
                    }
                    (kind, before.or(was))
                }
                Param::Index(index) if has_more && self.fed(node, "more").is_none() => {
                    let said = self.more_of(node, &text, *index);
                    if said.is_none() && (!by_hand || turned.sounds) {
                        continue;
                    }
                    let with = plugin.and_then(|p| more_with(p, &more, *index, turned.value));
                    let Some(with) = with else { continue };
                    more = with;
                    (within.clone(), said.map(Const::Number).or(was))
                }
                Param::Index(_) => continue,
            };
            let (_, undo) = made.entry(kind).or_default();
            undo.sounds |= turned.sounds;
            undo.was.insert(param.clone(), was);
        }
        if more != text {
            let (ops, undo) = made.entry(within).or_default();
            ops.push(format!("set {local}.more {}", Const::Text(more)));
            if had.is_none() {
                undo.bare.insert("more".to_string());
            }
        }
        // A `more` that is as it was is no edit.
        made.retain(|_, (ops, _)| !ops.is_empty());
        made
    }

    /// Keep what the plugins hold before they end, and wait for it until
    /// `until`: the nodes whose plugins had not said it by then. While a
    /// card plays, the patch plays on.
    fn finish_states(&mut self, until: Instant) -> Vec<String> {
        self.unkept.all();
        self.wait_for_states(until, true)
    }

    /// As [`Service::finish_states`], for plugins that were asked. What was
    /// set in a plugin inside a group waits for the patch's turn as well,
    /// and once the service ends there is no later turn: it counts then.
    fn wait_for_states(&mut self, until: Instant, playing: bool) -> Vec<String> {
        loop {
            // What has come is taken, however late it is.
            self.set_inside(Instant::now(), true);
            self.keep_states();
            let mut late = self.unkept.waiting();
            if !playing {
                late.extend(self.inner_values.keys().cloned());
                late.sort();
                late.dedup();
            }
            if late.is_empty() || Instant::now() >= until {
                return late;
            }
            if playing && self.stage.sound.is_some() {
                self.stage.fill();
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Say whose state is lost, its plugin having ended before it said it.
    fn say_unkept(&mut self, nodes: Vec<String>) {
        for node in nodes {
            self.tell_all(&format!(
                "problem what the plugin of {node} holds is not kept: there was no time left for it"
            ));
        }
    }

    /// Take away the states this service kept and that nothing names any
    /// more: each preset that was tried on the way to the one that stayed.
    /// Only as it ends, since a page may name one again until then (undo).
    fn drop_states(&mut self) {
        if self.states_made.is_empty() {
            return;
        }
        let Ok(_turn) = crate::turn(&self.path) else {
            return;
        };
        // What the file says now: another may have written it since.
        let patch = std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| Patch::parse_with(&text, &self.specs).ok());
        let Some(used) = patch.and_then(|p| crate::blobs::used(&self.path, &p).ok()) else {
            return;
        };
        let own = crate::blobs::own_dir(&self.path);
        for hash in self.states_made.difference(&used) {
            let _ = std::fs::remove_file(own.join(crate::hash::hex(hash)));
        }
    }

    /// Whether what is wired into an input says what it is. What only moves
    /// it around the value it is set to does not (an output that says
    /// `as=offset`), unless something is wired in there that says where.
    fn held_by_wire(&self, node: &str, port: &str) -> bool {
        let into = |node: &str, port: &str| {
            let mut wires = self.patch.wires.iter();
            wires
                .find(|w| w.to.node == node && w.to.port == port)
                .map(|w| &w.from)
        };
        into(node, port).is_some_and(|from| {
            let kind = self.kind_of(&from.node);
            let Some(spec) = kind.and_then(|kind| self.specs.get(kind)) else {
                return true;
            };
            let mut own = spec.ins.iter().filter(|p| p.own);
            !spec.outs.iter().any(|p| p.offset && p.name == from.port)
                || own.any(|p| into(&from.node, &p.name).is_some())
        })
    }

    /// The constant a node's input has in the patch.
    fn constant(&self, node: &str, port: &str) -> Option<Const> {
        let node = self.patch.nodes.iter().find(|n| n.id == node)?;
        node.sets
            .iter()
            .find(|(p, _)| p == port)
            .map(|(_, v)| v.clone())
    }

    /// The kind of a node of the patch.
    fn kind_of(&self, node: &str) -> Option<&str> {
        let node = self.patch.nodes.iter().find(|n| n.id == node)?;
        Some(node.kind.as_str())
    }

    /// The plugin of a node of a plugin kind, as the kinds have it now.
    fn plugin(&self, node: &str) -> Option<&crate::plugins::Plugin> {
        self.library.kinds.get(self.kind_of(node)?)?.plugin.as_ref()
    }

    /// Make a parameter of a node's plugin a port, by its index or name:
    /// the patch's copy of the kind keeps the choice, and the kind is
    /// read again. The plugin plays on. Returns the port.
    fn expose(&mut self, node: &str, param: &str) -> Result<String, Vec<String>> {
        let kind = self
            .kind_of(node)
            .ok_or_else(|| vec![format!("no node '{node}'")])?
            .to_string();
        let plugin = self
            .plugin(node)
            .ok_or_else(|| vec![format!("node '{node}' is not a plugin")])?;
        let index = match plugin
            .others
            .iter()
            .find(|(name, i)| name == param || param.parse() == Ok(*i))
        {
            Some((_, index)) => *index,
            None => match plugin
                .params
                .iter()
                .find(|(port, i)| port == param || param.parse() == Ok(*i))
            {
                Some((port, _)) => return Ok(port.clone()),
                None => {
                    return Err(vec![format!(
                        "{} has no parameter '{param}' to make a port: `params {node}` lists them",
                        plugin.title()
                    )])
                }
            },
        };
        // When the kind is full, the last port the patch does not use
        // makes room.
        let spare = plugin
            .params
            .iter()
            .rev()
            .map(|(port, _)| port.clone())
            .find(|port| !self.uses(&kind, port));
        let port = crate::plugins::expose(&self.path, &kind, plugin, index, spare.as_deref())
            .map_err(|e| vec![e])?;
        self.take_ports(&kind)?;
        if let Some(spare) = spare.filter(|p| {
            self.plugin(node)
                .is_some_and(|plugin| plugin.others.iter().any(|(o, _)| o == p))
        }) {
            self.tell_all(&format!("hidden {node}.{spare}"));
        }
        self.tell_all(&format!("exposed {node}.{port}"));
        Ok(port)
    }

    /// Whether the patch sets or wires a port of a kind on any of its nodes.
    fn uses(&self, kind: &str, port: &str) -> bool {
        self.patch
            .nodes
            .iter()
            .any(|n| n.kind == kind && n.sets.iter().any(|(p, _)| p == port))
            || self
                .patch
                .wires
                .iter()
                .any(|w| w.to.port == port && self.kind_of(&w.to.node) == Some(kind))
    }

    /// Read the ports the patch chose for a plugin kind again now, without
    /// waiting for the files to be seen to change, and run the patch on them.
    fn take_ports(&mut self, kind: &str) -> Result<(), Vec<String>> {
        self.kinds_read = Some(Instant::now());
        let roots = kinds::roots(Some(&self.path), &self.extra);
        (self.library.take_ports(kind, &roots)).map_err(|e| vec![e])?;
        self.specs = self.library.shared_specs();
        self.rebuild()
    }

    /// Take kinds read off the engine's thread; [`Self::rebuild`] then runs the
    /// patch on them.
    fn take_kinds(&mut self, library: Library) {
        self.stage.leave();
        if crate::comfy::differ(&self.library, &library) {
            self.unsaid.push("kinds changed comfyui".to_string());
        }
        let new_specs = library.shared_specs();
        let old_specs = std::mem::replace(&mut self.specs, new_specs);
        let old_lib = std::mem::replace(&mut self.library, library);
        if old_lib.kinds.len() > 200 {
            // Freeing tens of thousands of plugin port specs can take tens of
            // milliseconds; let a background thread reclaim it off the service loop.
            let _ = std::thread::Builder::new()
                .name("oj drop-kinds".into())
                .spawn(move || drop((old_lib, old_specs)));
        }
    }

    /// Whether any kind referenced by `self.patch` (recursively through
    /// patch-made kinds) differs between `self.library` and `next`.
    fn patch_kinds_changed(&self, next: &Library) -> bool {
        let mut stack: Vec<&str> = self.patch.nodes.iter().map(|n| n.kind.as_str()).collect();
        let mut seen = std::collections::HashSet::new();
        while let Some(id) = stack.pop() {
            if !seen.insert(id.to_string()) {
                continue;
            }
            let (old, new) = (self.library.kinds.get(id), next.kinds.get(id));
            match (old, new) {
                (Some(a), Some(b)) => {
                    if a.dir != b.dir
                        || a.spec != b.spec
                        || a.inner() != b.inner()
                        || a.plugin.as_ref().map(|p| (&p.file, &p.params, &p.others))
                            != b.plugin.as_ref().map(|p| (&p.file, &p.params, &p.others))
                    {
                        return true;
                    }
                    if let Some(patch) = &a.spec.patch {
                        for node in &patch.nodes {
                            stack.push(node.kind.as_str());
                        }
                    }
                }
                (None, None) => {}
                _ => return true,
            }
        }
        false
    }

    /// Find the kinds again, and take them as the ones the patch is checked
    /// with, without building the patch on them yet.
    fn find_kinds(&mut self) {
        // Every kind's files are read, those of all plugins too.
        self.stage.leave();
        self.kinds_answer.forget();
        self.kinds_read = Some(Instant::now());
        self.library = Library::discover(&kinds::roots(Some(&self.path), &self.extra));
        self.specs = self.library.shared_specs();
    }

    /// Make a parameter port of a node's plugin reached by name again. A
    /// port the patch sets or wires is kept.
    fn hide(&mut self, node: &str, port: &str) -> Result<Vec<String>, Vec<String>> {
        let kind = self
            .kind_of(node)
            .ok_or_else(|| vec![format!("no node '{node}'")])?
            .to_string();
        let used = self.uses(&kind, port);
        if used {
            return Err(vec![format!(
                "{port} of {kind} has a value or a wire in the patch: unset or unwire it first"
            )]);
        }
        let plugin = self
            .plugin(node)
            .ok_or_else(|| vec![format!("node '{node}' is not a plugin")])?;
        crate::plugins::hide(&self.path, &kind, plugin, port).map_err(|e| vec![e])?;
        self.take_ports(&kind)?;
        self.tell_all(&format!("hidden {node}.{port}"));
        Ok(Vec::new())
    }

    /// The sources of live video, one a line. The first ask begins to look,
    /// and every client hears `videos changed` once something is found.
    fn video_lines(&mut self) -> Vec<String> {
        let said = self.said.clone();
        let known = self.videos.get_or_insert_with(|| {
            crate::video::look(move |now| said.send(Said::Videos(now)).is_ok());
            Ok(Vec::new())
        });
        match known {
            Ok(names) => names.iter().map(|n| format!("video {n}")).collect(),
            Err(why) => vec![format!("videos away {why}")],
        }
    }

    /// Where the person's ComfyUI is, as clients read it.
    fn comfyui_line(&self) -> String {
        format!("comfyui {}", self.comfyui.as_deref().unwrap_or("away"))
    }

    /// The address of ComfyUI's own page, for a client to show
    /// ([`crate::comfy::gate`]).
    fn comfyui_page(&mut self) -> Result<Vec<String>, Vec<String>> {
        let Some(at) = &self.comfyui else {
            return Err(vec!["ComfyUI is not open".to_string()]);
        };
        if self.gate.is_none() {
            let server = crate::comfy::server::Server::at(at).map_err(|e| vec![e])?;
            // A patch that came from somebody else brings its workflows along.
            let beside = self.own_kinds().ok();
            let kinds = beside.into_iter().chain(crate::comfy::index_dir());
            let gate = crate::comfy::gate::Gate::open(server, &secret(), kinds.collect())
                .map_err(|e| vec![format!("the way into ComfyUI could not be opened: {e}")])?;
            self.gate = Some(gate);
        }
        let gate = self.gate.as_ref().map_or("", |gate| gate.address());
        Ok(vec![format!("comfyui-page {gate}")])
    }

    /// Look for plugins on this computer on a thread of its own, as `oj
    /// plugins scan` does, but only of the formats whose add-on is on, so
    /// that the patch plays on while each new file is probed; `retry` names a
    /// file that was left out to probe again, or is `all` for every one, and
    /// the files in `first` are read before the others. What it found is told
    /// to every client when it is done ([`Service::scanned`]).
    fn scan(
        &mut self,
        retry: Option<String>,
        first: Vec<PathBuf>,
    ) -> Result<Vec<String>, Vec<String>> {
        if crate::native_code_held_back() {
            return Err(vec![format!(
                "a scan loads each plugin, and plugins are {}: start the engine without Safe Mode to scan",
                crate::HELD_BACK_WHY
            )]);
        }
        if self.scanning {
            return Err(vec![
                "a scan is running: its `scanned` line says when it is done".to_string(),
            ]);
        }
        let formats = (self.addons.as_ref().map_err(Clone::clone))
            .and_then(crate::addons::State::formats)
            .map_err(|e| vec![e])?;
        if formats.is_empty() {
            return Err(vec![
                "add the CLAP, VST3 or Audio Units add-on first: a scan looks for the plugins of the ones that are on".to_string(),
            ]);
        }
        let index = crate::plugins::index_dir().ok_or_else(|| {
            vec!["OJ_PLUGINS is empty and there is no HOME: there is nowhere to keep what a scan finds".to_string()]
        })?;
        let host = crate::plugins::host_program().map_err(|e| vec![e])?;
        let dirs = crate::plugins::standard_dirs();
        let roots = kinds::roots(Some(&self.path), &self.extra);
        let said = self.said.clone();
        self.scanning = true;
        std::thread::spawn(move || {
            crate::background::give_way();
            let retry = |file: &Path| match retry.as_deref() {
                None => false,
                Some("all") => true,
                Some(named) => file == Path::new(named),
            };
            let found = |read| {
                let began = Instant::now();
                let library = Box::new(Library::discover(&roots));
                let _ = said.send(Said::Found(read, library, began));
            };
            let first = crate::plugins::First {
                files: &first,
                found: &found,
            };
            let scanned =
                crate::plugins::scan_retrying(&dirs, &index, &host, &formats, &retry, Some(first));
            // The kinds are read here too: with hundreds of plugins that takes
            // longer than the engine is ahead, and the sound would stop.
            let kinds = scanned.as_ref().ok().map(|s| s.kinds.clone());
            let _ = said.send(Said::Scanned(scanned.map(|scanned| {
                let began = Instant::now();
                (scanned, Box::new(Library::discover(&roots)), began)
            })));
            // Nobody waits for these: a plugin with thousands takes seconds.
            if kinds.is_some_and(|k| crate::plugins::read_sounds(&index, &host, &k).is_ok()) {
                let _ = said.send(Said::Sounds);
            }
        });
        Ok(vec!["scanning".to_string()])
    }

    /// A `render` request: the patch as it stands is rendered offline on a
    /// thread of its own, as `oj render` would with the same settings, and
    /// the file is kept in `<patch>.blobs`, named by its hash. The engine
    /// plays on meanwhile. One render at a time.
    fn render(&mut self, words: &[&str]) -> Result<Vec<String>, Vec<String>> {
        use crate::render::{length, Settings};
        // A thread that ended without a word (it panicked) holds nothing.
        if self
            .rendering
            .as_ref()
            .is_some_and(|r| r.thread.is_finished())
        {
            self.rendering = None;
        }
        if let Some(rendering) = &self.rendering {
            return Err(vec![format!(
                "render {} is under way: one render at a time; its rendered line says when it is done, or say render cancel",
                rendering.id
            )]);
        }
        let Some((first, rest)) = words.split_first() else {
            return Err(vec![
                "expected: render <seconds>|song [tail=<seconds>|auto] [rate=<hz>] [bits=16|24|32f] [format=wav|flac] [only=<track>] [from=<seconds>] [until=<beat>] [name=<file name>]".to_string(),
            ]);
        };
        let rate = self.stage.rate;
        let running: Vec<String> = self.stage.player.engine().program().kinds.clone();
        // Release the audio stage before parsing settings, reading kind
        // sources from disk, cloning the patch, or spawning the render thread.
        self.stage.leave();
        let mut settings = Settings::new(rate);
        settings.length = length(first).map_err(|e| vec![e])?;
        let mut name = None;
        for word in rest {
            let Some((key, value)) = word.split_once('=') else {
                return Err(vec![format!(
                    "'{word}' is not a setting: settings are <key>=<value>"
                )]);
            };
            match key {
                "name" => name = Some(render_name(value)?),
                "out" | "to" | "path" | "file" | "dir" => {
                    return Err(vec![format!(
                        "the engine keeps a render only in {}, named by its hash; a client copies it from the path the rendered line gives, or fetches it, and name=<file name> names it for people",
                        crate::blobs::own_dir(&self.path).display()
                    )]);
                }
                _ => settings.take(key, value).map_err(|e| vec![e])?,
            }
        }
        settings.check().map_err(|e| vec![e])?;
        if self.broken {
            return Err(vec![
                "the patch does not compile now (a merge left it so): mend it before rendering"
                    .to_string(),
            ]);
        }
        let extension = settings.format.word();
        // By default the patch's name, in the letters a name may hold.
        let name = name.unwrap_or_else(|| {
            let stem = self.path.file_stem().unwrap_or_default();
            let stem = crate::blobs::readable(Path::new(stem));
            match stem.trim_start_matches('.') {
                "" => "render".to_string(),
                stem => stem.to_string(),
            }
        });
        let name = match Path::new(&name).extension() {
            Some(_) => name,
            None => format!("{name}.{extension}"),
        };
        // A snapshot of the patch as it stands: the thread holds nothing
        // the engine needs. The sources of the kinds it runs are read now,
        // so that a kind.rs saved while the render starts is not what it
        // builds.
        let mut library = self.library.clone();
        library.hold_sources(running.iter().map(String::as_str));
        let loaded = crate::Loaded {
            patch: self.patch.clone(),
            library,
            path: self.path.clone(),
        };
        let song = song_now(&self.song_text);
        let song_text = self.song_text.clone();
        self.renders += 1;
        let id = self.renders;
        let fate = Arc::new(Fate::default());
        let said = self.said.clone();
        let stop = fate.clone();
        let asked = settings.request();
        let thread = std::thread::Builder::new()
            .name(format!("oj-render-{id}"))
            .spawn(move || {
                crate::background::give_way();
                let song = song.unwrap_or_else(|| {
                    let known = song_text.lock().unwrap_or_else(|e| e.into_inner());
                    known.clone()
                });
                let news = render_off_the_engine(&loaded, settings, &song, name, &stop, &said, id);
                let _ = said.send(Said::Render(id, Box::new(news)));
            })
            .map_err(|e| vec![format!("the render could not start: {e}")])?;
        self.rendering = Some(Rendering { id, fate, thread });
        let asked = asked.trim_start_matches("render ");
        Ok(vec![format!("rendering {id} {asked}")])
    }

    /// `take <node> <number>`: keep a sound the node holds, such as a layer
    /// of a looper, as stored bytes beside the patch. It is read a piece at
    /// a time between blocks and written on a thread of its own; then every
    /// client hears `taken <node> <number> blob:... <seconds>`.
    fn take(&mut self, node: &str, number: &str) -> Result<Vec<String>, Vec<String>> {
        let number = number.parse::<usize>().ok().filter(|n| *n > 0);
        let number = number
            .ok_or_else(|| vec!["expected: take <node> <number>, counted from 1".to_string()])?;
        let same = |t: &Taking| t.node == node && t.number == number;
        let held = (self.stage.player.sandbox).sound(node, number - 1);
        let held = held.ok_or_else(|| vec![format!("node '{node}' holds no sound {number}")])?;
        if self.taking.iter().any(|t| same(t) && t.held == held) {
            return Ok(Vec::new());
        }
        let beats = self.stage.player.sandbox.beats(node, number - 1);
        self.taking.retain(|t| !same(t));
        self.stage.leave();
        self.taking.push_back(Taking {
            node: node.to_string(),
            number,
            held,
            beats,
            samples: Vec::with_capacity(held.frames * held.channels),
        });
        Ok(Vec::new())
    }

    /// Read on in the sound being kept, and have it written once it is all
    /// here.
    fn take_on(&mut self) {
        let Some(taking) = self.taking.front_mut() else {
            return;
        };
        let of = (taking.node.as_str(), taking.number - 1);
        let same =
            (self.stage.player.sandbox).read_sound(of, &taking.held, TAKES, &mut taking.samples);
        self.stage.leave();
        if same && taking.samples.len() < taking.held.frames * taking.held.channels {
            return;
        }
        let Some(taking) = self.taking.pop_front() else {
            return;
        };
        let Taking {
            node,
            number,
            held,
            beats,
            samples,
        } = taking;
        if !same {
            // Recorded over or taken away meanwhile.
            return self.taken(&node, number, Err("it is not there any more".to_string()));
        }
        let (dir, rate) = (crate::blobs::own_dir(&self.path), self.stage.rate);
        let said = self.said.clone();
        let of = node.clone();
        let started = std::thread::Builder::new()
            .name("oj take".into())
            .spawn(move || {
                crate::background::give_way();
                let kept = crate::wav::bytes(&samples, held.channels as u16, rate)
                    .map_err(|e| e.to_string())
                    .map(|bytes| crate::wav::with_beats(bytes, beats, held.frames, rate))
                    .and_then(|bytes| crate::blobs::put_in(&dir, &bytes))
                    .map(|hash| (hash, held.frames as f64 / rate as f64));
                let _ = said.send(Said::Taken(of, number, kept));
            });
        if let Err(why) = started {
            self.taken(&node, number, Err(why.to_string()));
        }
    }

    /// Tell every client what came of a `take`.
    fn taken(&mut self, node: &str, number: usize, kept: Result<([u8; 32], f64), String>) {
        let line = match kept {
            Ok((hash, seconds)) => {
                self.rendered.insert(hash);
                let own = node.rsplit('/').next().unwrap_or_default();
                let hash = crate::hash::hex(&hash);
                format!("taken {node} {number} blob:{hash}:{own}-{number}.wav {seconds:.6}")
            }
            Err(why) => format!("taken {node} {number} failed {}", Const::Text(why)),
        };
        self.tell_all(&line);
    }

    /// `render cancel`: the render under way stops between two blocks, and
    /// every client hears `render <n> cancelled`. One whose file is being
    /// kept already is not cancelled: its `rendered` line comes.
    fn cancel_render(&mut self) -> Result<Vec<String>, Vec<String>> {
        let rendering = self
            .rendering
            .as_ref()
            .ok_or_else(|| vec!["no render is under way".to_string()])?;
        if !rendering.fate.cancel() {
            return Err(vec![format!(
                "render {} is done and its file is being kept: it is no longer cancelled",
                rendering.id
            )]);
        }
        Ok(vec![format!("cancelling {}", rendering.id)])
    }

    /// Tell every client what a render did.
    fn render_news(&mut self, id: u64, news: RenderNews) {
        let ended = !matches!(news, RenderNews::Progress(..));
        if ended && self.rendering.as_ref().is_some_and(|r| r.id == id) {
            self.rendering = None;
        }
        match news {
            RenderNews::Progress(made, total, rate) => {
                let rate = rate as f64;
                let fraction = made as f64 / total.max(1) as f64;
                self.tell_all(&format!(
                    "render {id} progress {fraction:.3} {:.2}",
                    made as f64 / rate
                ));
            }
            RenderNews::Cancelled => self.tell_all(&format!("render {id} cancelled")),
            RenderNews::Failed(why) => {
                let why = Const::Text(why.join("; "));
                self.tell_all(&format!("render {id} failed {why}"));
            }
            RenderNews::Done(done) => {
                self.rendered.insert(done.hash);
                if done.settings.from.is_some() {
                    let now = done.passes.then(|| done.file.clone());
                    let before = std::mem::replace(&mut self.passing, now);
                    if let Some(before) = before.filter(|file| *file != done.file) {
                        let _ = std::fs::remove_file(before);
                    }
                } else if self.passing.as_ref() == Some(&done.file) {
                    // Somebody wanted it to keep: it is no longer only listened to.
                    self.passing = None;
                }
                for note in &done.notes {
                    self.tell_all(&format!("render {id} note {}", Const::Text(note.clone())));
                }
                let s = &done.settings;
                let rate = s.rate as f64;
                let line = format!(
                    "rendered {id} blob:{}:{} {} seconds={:.6} main={:.6} frames={} rate={} channels={} bits={} format={} bytes={} peak={:.6} peak_db={:.2} clipped={}",
                    crate::hash::hex(&done.hash),
                    done.name,
                    Const::Text(done.file.display().to_string()),
                    done.frames as f64 / rate,
                    done.main as f64 / rate,
                    done.frames,
                    s.rate,
                    done.channels,
                    s.bits.word(),
                    s.format.word(),
                    done.bytes,
                    done.level.peak,
                    done.level.peak_db(),
                    done.level.clipped,
                );
                self.tell_all(&line);
            }
        }
    }

    /// Tell every client what a scan found, and run the patch on the kinds
    /// it made: `left-out "<file>" "<why>"` for each file left out, then
    /// `scanned kinds=<n> probed=<n> known=<n> left-out=<n>`, or
    /// `scanned failed "<why>"`.
    fn scanned(
        &mut self,
        scanned: Result<(crate::plugins::Scanned, Box<Library>, Instant), String>,
    ) {
        self.scanning = false;
        let (scanned, library, began) = match scanned {
            Ok(scanned) => scanned,
            Err(why) => return self.tell_all(&format!("scanned failed {}", Const::Text(why))),
        };
        for (file, why) in &scanned.quarantined {
            let file = Const::Text(file.display().to_string());
            self.tell_all(&format!("left-out {file} {}", Const::Text(why.clone())));
        }
        for why in &scanned.unread {
            self.tell_all(&format!(
                "problem could not read {why}: the kinds of plugins not found are kept"
            ));
        }
        self.take_found_kinds(*library, began);
        self.tell_all(&format!(
            "scanned kinds={} probed={} known={} left-out={}",
            scanned.kinds.len(),
            scanned.probed,
            scanned.known,
            scanned.quarantined.len()
        ));
    }

    /// Run on the kinds a scan found, read from `began` on, unless they were
    /// read here since then: that was after the scan found them too.
    fn take_found_kinds(&mut self, library: Library, began: Instant) {
        self.stage.leave();
        if self.kinds_read.is_some_and(|read| read > began) {
            return;
        }
        let needs_rebuild = self.broken || self.patch_kinds_changed(&library);
        self.kinds_read = Some(began);
        self.take_kinds(library);
        self.kinds_answer.forget();
        if !needs_rebuild {
            self.running = Arc::clone(&self.specs);
            return;
        }
        if let Err(problems) = self.rebuild() {
            for problem in problems {
                self.tell_all(&format!("problem {problem}"));
            }
        }
    }

    /// Every parameter of a node's plugin: its index, its name, and the
    /// port it has or `more` when it is reached by name.
    fn params(&self, node: &str) -> Result<Vec<String>, Vec<String>> {
        let plugin = self
            .plugin(node)
            .ok_or_else(|| vec![format!("node '{node}' is not a plugin")])?;
        let mut lines: Vec<(u32, String)> = plugin
            .params
            .iter()
            .map(|(port, i)| (*i, format!("param {node} {i} {port} port")))
            .chain(
                plugin
                    .others
                    .iter()
                    .map(|(name, i)| (*i, format!("param {node} {i} {name} more"))),
            )
            .collect();
        lines.sort();
        Ok(lines.into_iter().map(|(_, line)| line).collect())
    }

    fn run(&mut self, rx: &Receiver<Said>) {
        let mut reported = Instant::now();
        while !self.stop {
            self.listen(rx);
            // On a device the sound's own thread makes the blocks.
            if self.stage.sound.is_none() {
                self.stage.catch_up();
            }
            self.stage.hears = self.clients.values().any(|c| c.hears);
            if self.stage.gone {
                self.went_on();
            }
            self.see_to_cue();
            // One that has rung out behind the next patch is done, and so is
            // one that was made ready for nothing.
            if self.stage.over.load(Ordering::SeqCst)
                || self.wings.as_ref().is_some_and(next::Wings::off)
            {
                self.stop = true;
            }
            let spent = self.stage.spent.take();
            let printed = std::mem::take(&mut self.stage.printed);
            let said = std::mem::take(&mut self.stage.said);
            let heard = std::mem::take(&mut self.stage.heard_midi);
            let faults = std::mem::take(&mut self.stage.player.sandbox.faults);
            self.stage.leave();
            drop(spent);
            for line in said {
                self.tell_all(&line);
            }
            if !heard.is_empty() {
                let hearing = self.clients.iter().filter(|(_, c)| c.hears);
                for client in hearing.map(|(id, _)| *id).collect::<Vec<_>>() {
                    for line in &heard {
                        self.tell(client, line);
                    }
                }
            }
            let mut prints = Vec::new();
            for (node, blob) in printed {
                if self.shown.get(&node) != Some(&blob) {
                    let text = String::from_utf8_lossy(&blob).into_owned();
                    prints.push(format!("print {node} {}", Const::Text(text)));
                    self.shown.insert(node, blob);
                }
            }
            for line in prints {
                self.tell_all(&line);
            }
            for fault in faults {
                self.tell_all(&format!("failed {fault}"));
            }
            self.take_stocked();
            self.warm_step();
            self.clear_trials();
            self.take_job_news();
            // Ctrl-C or SIGTERM: the service ends as a `stop` ends it.
            if crate::stop_asked() {
                self.stop = true;
            }
            self.stage.player.sandbox.pasts.collect();
            for (speaker, which) in self.stage.player.sandbox.pasts.asked() {
                // Refused as a request is, when it was not played yet.
                let _ = self.keep_past(&speaker, which, true);
            }
            for take in self.heard.made() {
                self.say_kept(&take);
            }
            let recorders = &mut self.stage.player.sandbox.recorders;
            recorders.collect();
            let problems = std::mem::take(&mut recorders.problems);
            let unmade = std::mem::take(&mut recorders.unmade);
            let made = std::mem::take(&mut recorders.made);
            self.stage.leave();
            for problem in problems {
                self.tell_all(&format!("problem {problem}"));
            }
            for (recorder, pass) in unmade {
                self.sound_takes.unmade(&recorder, pass);
            }
            for take in made {
                let lines = self.recorded(&take);
                for line in lines {
                    self.tell_all(&line);
                }
                self.kept_takes.made(&take, &mut self.journal);
                self.sound_takes.made(take);
            }
            self.keep_takes(false);
            self.collect_takes();
            self.take_on();
            self.feed_sounds();
            for hash in self.stage.player.sandbox.songs.waves.news() {
                self.tell_all(&format!("waved {}", crate::hash::hex(&hash)));
            }
            let due = self.stage.player.sandbox.plugins.due();
            if !due.is_empty() {
                self.stage.leave();
                let ahead = crate::plugins::start_ahead(due);
                let rate = self.stage.rate as f32;
                self.stage.player.sandbox.plugins.rise(ahead, rate);
            }
            let plugins = &mut self.stage.player.sandbox.plugins;
            let ended: Vec<(String, String)> = std::mem::take(&mut plugins.stopped);
            // Its window went with it, and no hand holds a control there.
            self.inner_held
                .retain(|(node, _), _| !ended.iter().any(|(of, _)| of == node));
            for ((node, _), e) in self.editing.iter_mut() {
                if ended.iter().any(|(of, _)| of == node) {
                    e.held = false;
                    e.let_go = true;
                }
            }
            let stopped: Vec<String> = (ended.into_iter())
                .map(|(node, why)| format!("stopped {node} {}", Const::Text(why)))
                .chain(plugins.notes.drain(..).map(|note| format!("note {note}")))
                .collect();
            self.stage.leave();
            for line in stopped {
                self.tell_all(&line);
            }
            if let Err(why) = self.load_sounds(None) {
                self.tell_all(&format!("problem a sound was not loaded: {why}"));
            }
            self.take_edits();
            self.save_later();
            self.give_up_editors();
            self.keep_states();
            // What the transports did: a change of motion or place at once,
            // one of tempo alone as often as a watched value.
            let due = reported.elapsed().as_secs_f64() >= 1.0 / WATCH_RATE;
            let transports = &mut self.stage.player.sandbox.transports;
            let mut lines = transports.news(due);
            let problems = std::mem::take(&mut transports.problems);
            let moved = !lines.is_empty();
            if !lines.is_empty() || !problems.is_empty() {
                self.stage.leave();
                lines.extend(problems.iter().map(|p| format!("problem {p}")));
                for line in lines {
                    self.tell_all(&line);
                }
            }
            let stage = &self.stage;
            // Where the song that is heard is, and no other.
            if !stage.waits {
                self.left_off.keep(
                    &self.path,
                    &stage.player,
                    &self.running,
                    &mut self.journal,
                    moved,
                );
            }
            if self.kept_by.done(|| stage.now()) {
                self.stop = true;
            }
            let mut news = self
                .stage
                .sound
                .as_mut()
                .map(Sound::news)
                .unwrap_or_default();
            news.extend(self.follow_rate());
            if self.nowhere && !self.stage.sound.as_ref().is_some_and(Sound::is_nowhere) {
                news.extend(self.first_card());
            }
            if let Some(input) = &mut self.stage.input {
                news.extend(input.news());
            }
            // A device that was lost, came back or was stood in for changes
            // what `audio` says, as a change a client asked for does.
            let output = self.stage.sound.as_mut().is_some_and(Sound::take_changed);
            let input = self
                .stage
                .input
                .as_mut()
                .is_some_and(crate::input::Input::take_changed);
            // A patch with no route makes no side device and pays nothing
            // for them here: a route asked for follows the main output
            // first ([`Service::route`]).
            if self.stage.sides.in_use() {
                self.follow_main();
            }
            let (said, sides) = self.stage.sides.news();
            news.extend(said);
            let losses = self.follow_losses() | self.follow_level();
            let gap = self.stage.sound.as_mut().and_then(|sound| {
                let gap = sound.take_gap()?;
                sound.gaps.gap(gap, &self.request);
                Some(gap)
            });
            if let Some(gap) = gap {
                self.timers.gap(gap.at);
                // Asking starts a thread, and the sound does not wait for that.
                self.stage.leave();
            }
            if (self.stage.sound.as_ref()).is_some_and(|sound| sound.gaps.is_due()) {
                self.write_gap();
            }
            let job = self.timers.news();
            if job {
                let ran = self.timers.describe();
                let sound = self.stage.sound.as_mut();
                if !ran.is_empty() && sound.is_some_and(|sound| sound.gaps.takes_job()) {
                    self.stage.leave();
                    eprintln!("note: at the last gap ran{ran}");
                }
            }
            let back = self.left.as_mut().is_some_and(Left::take_changed);
            if output || input || sides || losses || job || back {
                news.push("audio changed".to_string());
            }
            if !news.is_empty() {
                self.stage.leave();
                for line in news {
                    self.tell_all(&line);
                }
            }
            self.give_up_listings();
            if reported.elapsed().as_secs_f64() >= 1.0 / WATCH_RATE {
                reported = Instant::now();
                self.report();
                self.tell_link();
                self.tell_clock();
                // Letting a client go ends its conversation on both halves.
                self.clients
                    .retain(|_, c| c.greeted || c.since.elapsed() < GREETING);
            }
            // How long the sound had to wait for a request at most.
            let longest = self.stage.longest();
            if let Some(sound) = &mut self.stage.sound {
                sound.held = longest;
            }
            self.stage.leave();
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Hear the requests that have come, for a while at most: what the
    /// patch did meanwhile is told in between. The stage is let go after
    /// each, so that the sound has its turn.
    fn listen(&mut self, rx: &Receiver<Said>) {
        self.end_old_holds();
        let pass = Instant::now();
        while pass.elapsed() < LISTENS {
            if self.press_holds.is_some() && !self.stage.player.sandbox.presses_unbound() {
                self.press_holds = None;
            }
            // A press takes the inputs its node has once it runs: what is
            // asked after it waits for that run, but for a note, which
            // changes no input and is late if it waits.
            let holds = (self.press_holds).is_some_and(|since| since.elapsed() < PRESS_HOLDS);
            if holds {
                if let Some((client, line, at)) = self.next_note() {
                    self.line(client, &line, at);
                } else {
                    match rx.try_recv() {
                        Ok(Said::Line(client, line, at)) => self.ask_later(client, line, at),
                        Ok(said @ Said::Joined(..)) => self.hear(said),
                        Ok(said) => self.held_said.push_back(said),
                        Err(_) => break,
                    }
                }
            } else if let Some((client, line, at)) = self.next_asked() {
                // A request that waited for its client to read comes
                // first, once the client has read.
                self.line(client, &line, at);
            } else if let Some(said) = self.held_said.pop_front() {
                self.hear(said);
            } else {
                let Ok(said) = rx.try_recv() else { break };
                self.hear(said);
            }
            for line in std::mem::take(&mut self.unsaid) {
                self.tell_all(&line);
            }
            self.stage.leave();
            first::now_at("");
            self.request.end();
        }
    }

    /// Say what the engine is at, for whoever asks what held up the sound.
    fn now_at(&mut self, what: &str) {
        first::now_at(what);
        self.request.begin(what);
    }

    /// Write down that the card ran dry, and what the engine was at then.
    fn write_gap(&mut self) {
        let Some(sound) = &mut self.stage.sound else {
            return;
        };
        let ([_, underruns, silent, _], rate) = (sound.counts(), sound.format().rate);
        let Some(line) = sound.gaps.line([underruns, silent], rate) else {
            return;
        };
        let late = self.stage.player.sandbox.plugins.late();
        let audio = self.audio_line();
        // The sound does not wait for the disk.
        self.stage.leave();
        eprintln!("note: {line} late_plugins={late:?}; {audio}");
    }

    /// Keep what the takes started by hand hold so far on the disk.
    fn keep_takes(&mut self, now: bool) {
        self.kept_takes.keep(
            &self.path,
            &self.stage.player.sandbox.recorders,
            self.stage.rate,
            &mut self.journal,
            now,
        );
    }

    /// What to say of a take a recorder made: `recorded <node> blob:<hash>:<name>.wav
    /// <seconds>`, or why it could not be kept beside the patch.
    fn recorded(&self, take: &crate::recorder::Take) -> Vec<String> {
        match &take.kept {
            Some(Err(e)) => vec![format!(
                "problem the take of {} could not be kept in {}: {e}",
                take.node,
                crate::blobs::own_dir(&self.path).display()
            )],
            _ => {
                vec![format!(
                    "recorded {} {} {:.3}",
                    take.node,
                    take.constant(),
                    take.seconds
                )]
            }
        }
    }

    /// Tell everyone of a stretch of what a speaker played that was kept:
    /// a take's line, with the number its `keep` was answered with, how long
    /// ago it ended, and, to the one page that places it, how many bars were
    /// asked for when it was a press on the speaker's `keep`.
    fn say_kept(&mut self, take: &crate::recorder::Take) {
        let (until, by_hand) = self.stretches.remove(&take.count).unzip();
        let past = self.stage.player.sandbox.pasts.get(&take.node);
        // A speaker that came anew meanwhile counts anew.
        let ended = past.zip(until).and_then(|(past, until)| {
            let frames = past.to().checked_sub(until)?;
            Some(format!(
                " ended={:.3}",
                frames as f64 / f64::from(past.rate())
            ))
        });
        let ended = ended.unwrap_or_default();
        for line in self.recorded(take) {
            if !line.starts_with("recorded ") {
                self.tell_all(&line);
                continue;
            }
            let line = format!("{line} past={}{ended}", take.count);
            let places = by_hand.flatten().zip(self.places());
            self.tell_all_but(places.map(|(_, page)| page), &Message::one(line.clone()));
            if let Some((bars, page)) = places {
                self.say(page, Message::one(format!("{line} keep={bars}")));
            }
        }
    }

    /// The page that puts on the canvas what a press on a speaker's `keep`
    /// kept, so that it lands there once: the first at the door for pages
    /// that shows itself with `here`. A page of another computer that shows
    /// itself through a link (`remote=yes`) has its own engine tell it.
    fn places(&self) -> Option<u64> {
        let shows = |c: &Client| {
            let here = c.here.as_deref();
            here.is_some_and(|said| !said.split(' ').any(|word| word == "remote=yes"))
        };
        (self.clients.iter())
            .filter(|(_, c)| c.greeted && c.page && shows(c))
            .map(|(client, _)| *client)
            .min()
    }

    /// Keep a stretch of what a speaker played as a sound: the number it is
    /// told under once its file is made.
    fn keep_past(
        &mut self,
        node: &str,
        which: oj_core::past::Which,
        by_hand: bool,
    ) -> Result<u64, String> {
        let past = (self.stage.player.sandbox.pasts.get(node))
            .ok_or_else(|| format!("{node} is not an audio.out node that plays"))?;
        let cut = past.cut(which).map_err(|why| why.to_string())?;
        let (what, rate) = ((node, which.to_string()), past.rate());
        let folder = crate::blobs::own_dir(&self.path);
        let stage = &mut self.stage;
        let number = self
            .heard
            .keep(what, (cut, rate), folder, |cut, at, into| {
                let past = stage.player.sandbox.pasts.get(node)?;
                let copied = past.piece(cut, at, into);
                // The sound has its turn between two pieces.
                stage.leave();
                copied
            })?;
        let bars = by_hand.then(|| which.bars());
        self.stretches.insert(number, (cut.to, bars));
        Ok(number)
    }

    /// The `past` request: `past <node> [<frame>]` says what a speaker
    /// played last, for one who was told all up to that frame, and `past
    /// <node> keep bars <n>|phrase|<from> <to>` keeps a stretch of it as a
    /// sound.
    fn past(&mut self, words: &[&str]) -> Result<Vec<String>, Vec<String>> {
        use oj_core::past::Which;
        const USAGE: &str =
            "expected past <node> [<frame>], or past <node> keep bars <n>|phrase|<from> <to>";
        let [node, rest @ ..] = words else {
            return Err(vec![USAGE.into()]);
        };
        let none = || vec![format!("{node} is not an audio.out node that plays")];
        let since = match rest {
            [] => 0,
            ["keep", rest @ ..] => {
                let which = Which::parse(rest).ok_or_else(|| vec![USAGE.to_string()])?;
                let kept = self
                    .keep_past(node, which, false)
                    .map_err(|why| vec![why])?;
                return Ok(vec![format!("keeping {kept}")]);
            }
            [since] => since.parse().map_err(|_| vec![USAGE.to_string()])?,
            _ => return Err(vec![USAGE.into()]),
        };
        let past = (self.stage.player.sandbox.pasts.get(node)).ok_or_else(none)?;
        Ok(vec![format!("past {node} {}", past.say(since))])
    }

    /// Open the MIDI devices once the patch has a `midi.in` or a `midi.out`.
    fn want_midi(&mut self) {
        let program = self.stage.player.engine().program();
        if program
            .kinds
            .iter()
            .any(|k| k == "midi.in" || k == "midi.out")
        {
            self.open_midi();
        }
    }

    /// Open the MIDI devices, those here now and those plugged in later:
    /// the system's, or a test's.
    fn open_midi(&mut self) {
        if self.stage.midi.is_none() {
            let make = self.midi_maker.clone();
            self.stage.midi = Some(Midi::start(make.unwrap_or_else(|| Arc::new(midi::system))));
        }
    }

    /// Where a note to a node of the running patch goes.
    fn takes(&self, node: &str) -> Result<Takes, String> {
        match self.played_kind(node)?.as_str() {
            "keys.in" | "midi.in" => Ok(Takes::Keyboard),
            crate::timeline::TRACK_KIND => Ok(Takes::Track),
            kind => crate::group::hears(&self.running, node, kind).map(Takes::Inputs),
        }
    }

    /// The kind a node is played as: what it runs as, or, for a kind made of
    /// a patch, which has no node of its own that runs, what the patch says.
    fn played_kind(&self, node: &str) -> Result<String, String> {
        self.running_kind(node)
            .or_else(|| self.kind_of(node).map(str::to_string))
            .ok_or_else(|| format!("there is no node '{node}'"))
    }

    /// The kind a node runs as: after a merge that does not compile, the
    /// patch may say another.
    fn running_kind(&self, node: &str) -> Option<String> {
        let program = self.stage.player.engine().program();
        let at = program.nodes.iter().position(|n| n == node)?;
        let step = program.all_steps().find(|s| s.node as usize == at)?;
        Some(program.kinds[step.kind as usize].clone())
    }

    /// Give an event to each of these inputs, on the first frame of the
    /// next block, beside whatever is wired there.
    fn give_event(&mut self, reached: &[InputAt], event: oj_core::Event) -> Result<(), String> {
        for at in reached {
            // Inside a kind made of a patch, a node that runs as another
            // kind than the patch says is given nothing blind.
            if self.running_kind(&at.node).is_some_and(|k| k != at.kind) {
                return Err(format!(
                    "{} runs as another kind than the patch says: the patch does not compile since a merge",
                    at.node
                ));
            }
        }
        for at in reached {
            if !self.stage.player.give_event(&at.node, at.input, event) {
                return Err(format!(
                    "{} cannot take this now: it is not on the audio clock, or it holds as many as it can until the next block",
                    at.node
                ));
            }
        }
        Ok(())
    }

    /// A `note` request: put the note in line for its frame, and say it to
    /// the other clients. Playing is not editing: nothing is written, kept
    /// for undo or stamped.
    fn note(
        &mut self,
        client: u64,
        words: &[&str],
        at: Instant,
    ) -> Result<Vec<String>, Vec<String>> {
        let (node, play, when, row) = crate::notes::parse_row(words).map_err(|e| vec![e])?;
        if self.stage.waits && matches!(play, Play::On(..)) {
            // It would sound at some moment nobody played it at.
            return Err(vec!["this patch does not play now".to_string()]);
        }
        let takes = self.takes(&node).map_err(|e| vec![e])?;
        if takes == Takes::Keyboard {
            let frame = match when {
                When::Now => self.stage.due(at),
                When::At(frame) => frame,
            };
            let inbox = &mut self.stage.player.sandbox.notes;
            let to = To::Node(node.clone());
            let arrived = when == When::Now;
            inbox
                .put_row(frame, to, play, row, arrived)
                .map_err(|e| vec![e])?;
        } else {
            let event = play.key_event().filter(|_| when == When::Now && row == 0);
            let event = event.ok_or_else(|| vec![crate::notes::KEYS_ONLY.to_string()])?;
            match &takes {
                // An instrument played by hand, from the next block.
                Takes::Inputs(reached) => self.give_event(reached, event).map_err(|e| vec![e])?,
                // A track sounds the note on its instrument: a person hears
                // what they draw. Not recorded, not said to others.
                _ => {
                    let timeline = &mut self.stage.player.sandbox.timeline;
                    timeline.audition(&node, event).map_err(|e| vec![e])?;
                    return Ok(Vec::new());
                }
            }
        }
        // A page that is closed with a key down lets it go. Another client,
        // such as `oj tell`, may leave and have its note sound on.
        if let Some(found) = self.clients.get_mut(&client).filter(|c| c.page) {
            let down = &mut found.down;
            match play {
                Play::On(c, key, _) if !down.contains(&(node.clone(), c, key, row)) => {
                    down.push((node.clone(), c, key, row));
                }
                // A key-up with a row lets go of that row's key; one with
                // none, of every row's (`oj_notes`).
                Play::Off(c, key) => {
                    down.retain(|d| (&d.0, d.1, d.2) != (&node, c, key) || (row != 0 && d.3 != row))
                }
                Play::Release => down.retain(|d| d.0 != node),
                _ => {}
            }
        }
        if play.is_told() {
            // The row goes with the note, so another canvas lights that row.
            let row = match (row, play) {
                (1.., Play::On(..) | Play::Off(..)) => format!(" row={row}"),
                _ => String::new(),
            };
            // When it was played, by the clock of `time`: one that reads this
            // late still knows.
            let heard = match when {
                When::Now => format!(" heard={}", self.stage.heard(at) as u64),
                When::At(_) => String::new(),
            };
            let line = format!("played {node} {}{row}{heard}", play.words());
            let others: Vec<u64> = self
                .clients
                .iter()
                .filter(|(id, c)| c.greeted && **id != client)
                .map(|(id, _)| *id)
                .collect();
            for other in others {
                self.tell(other, &line);
            }
        }
        Ok(Vec::new())
    }

    /// Where a node of the patch that runs is written: the kind made of a
    /// patch that holds it (none at the top), that patch, and its name
    /// there. A node inside a group is `g/m`, as the engine names the nodes
    /// it runs: `m` in the patch inside the kind of `g`, however deep.
    fn written<'a>(&'a self, node: &'a str) -> Option<(Option<&'a str>, &'a Patch, &'a str)> {
        crate::group::written(&self.patch, &self.specs, node)
    }

    /// The constant a node's input has where the node is written, for a
    /// node inside a group too.
    fn written_constant(&self, node: &str, port: &str) -> Option<Const> {
        let (_, patch, local) = self.written(node)?;
        let found = patch.node(local)?;
        found
            .sets
            .iter()
            .find(|(p, _)| p == port)
            .map(|(_, v)| v.clone())
    }

    /// The plugin of a node, also of one inside a group.
    fn written_plugin(&self, node: &str) -> Option<&crate::plugins::Plugin> {
        let (_, patch, local) = self.written(node)?;
        let kind = &patch.node(local)?.kind;
        self.library.kinds.get(kind)?.plugin.as_ref()
    }

    /// What a node's input takes its value from when it is not its
    /// constant: a wire, or a port of the group it is inside that leads to
    /// it. `None` when it is its constant.
    fn fed(&self, node: &str, port: &str) -> Option<&'static str> {
        let (kind, patch, local) = self.written(node)?;
        let to = |p: &oj_core::PortRef| p.node == local && p.port == port;
        if patch.wires.iter().any(|w| to(&w.to)) {
            return Some("a wire");
        }
        let spec = kind.and_then(|kind| self.specs.get(kind))?;
        let led = spec.ins.iter().any(|p| p.inner.iter().any(to));
        led.then_some("a port of its group")
    }

    /// A `fire` request: give a trigger to an event input, on the first
    /// frame of the next block, beside whatever is wired into it. Firing is
    /// not editing, as playing a note is not: nothing is written or kept for
    /// undo. An input of a kind made of a patch fires every input inside
    /// that it leads to.
    fn fire(&mut self, port: &str, value: &str) -> Result<Vec<String>, Vec<String>> {
        let refuse = |why: String| vec![why];
        let value = value
            .parse::<f32>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(|| refuse(format!("a trigger carries a number, not '{value}'")))?;
        let (node, name) = port
            .rsplit_once('.')
            .ok_or_else(|| refuse(format!("expected <node>.<port>, found '{port}'")))?;
        let kind = self.played_kind(node).map_err(refuse)?;
        let reached = crate::group::reached(&self.running, node, &kind, name, "trigger");
        let trigger = oj_core::Event {
            frame: 0,
            data: [value.to_bits(), 0, 0],
        };
        self.give_event(&reached.map_err(refuse)?, trigger)
            .map_err(refuse)?;
        Ok(Vec::new())
    }

    /// A `transport` request: say what a transport is doing, play, pause,
    /// stop or move it, or change its tempo, meter, loop or count-in. The
    /// last are ops on its inputs, kept in the patch and told to everyone
    /// like any other; the first are not edits, and everyone hears the
    /// `transport` line that says what changed once a block has run.
    fn transport(&mut self, words: &[&str]) -> Result<Vec<String>, Vec<String>> {
        const VERBS: [&str; 10] = [
            "play", "continue", "pause", "stop", "seek", "along", "tempo", "meter", "loop", "count",
        ];
        let transports = &self.stage.player.sandbox.transports;
        let nodes: Vec<String> = transports.nodes().map(|(node, _)| node.clone()).collect();
        let (node, rest) = match words {
            [] if nodes.is_empty() => {
                return Err(vec!["the patch has no ctl.transport".to_string()])
            }
            [] => {
                let lines = nodes.iter().filter_map(|n| transports.line(n));
                return Ok(lines.collect());
            }
            // A transport may have the name of a request: followed by a
            // request, it is the transport's; alone, it is the request.
            [first, rest @ ..]
                if !VERBS.contains(first)
                    || (nodes.iter().any(|n| n == first)
                        && rest.first().is_some_and(|word| VERBS.contains(word))) =>
            {
                (first.to_string(), rest)
            }
            _ => match nodes.as_slice() {
                [one] => (one.clone(), words),
                [] => return Err(vec!["the patch has no ctl.transport".to_string()]),
                many => {
                    return Err(vec![format!(
                        "the patch has {} transports ({}): say which, as transport <node> {}",
                        many.len(),
                        many.join(", "),
                        words.join(" ")
                    )])
                }
            },
        };
        // The tempo the patch has already: a session it plays along with may
        // have another, and is asked for this one.
        let again = match rest {
            ["tempo", bpm, ..] => {
                let has = match self.constant(&node, "bpm") {
                    Some(Const::Number(has)) => has,
                    _ => 120.0,
                };
                bpm.parse() == Ok(has)
            }
            _ => false,
        };
        if again && nodes.contains(&node) {
            let transports = &mut self.stage.player.sandbox.transports;
            let _ = transports.ask(&node, crate::transport::Command::Retune);
        }
        let transports = &self.stage.player.sandbox.transports;
        const USAGE: &str = "transport [<node>] play|continue|pause|stop|seek <beats>|seek <bar>:<beat>|seek <beats> at <beat>|stay|seek into <from> <to> [late]|along <beats>|along into <from> <to>|tempo <bpm> [<ramp beats>]|meter <n>/<d>|loop <from> <to>|loop on|loop off|count <bars>";
        if !nodes.contains(&node) {
            return Err(vec![format!(
                "'{node}' is neither a request nor a node of the kind ctl.transport: expected {USAGE}"
            )]);
        }
        let set = |port: &str, value: &str| format!("set {node}.{port} {value}");
        let number = |word: &str| word.parse::<f64>().ok().filter(|v| v.is_finite()).is_some();
        let ops = match rest {
            [] => return Ok(transports.line(&node).into_iter().collect()),
            ["tempo", bpm] if number(bpm) => vec![set("bpm", bpm)],
            ["tempo", bpm, ramp] if number(bpm) && number(ramp) => {
                vec![set("ramp", ramp), set("bpm", bpm)]
            }
            ["meter", meter] => match meter.split_once('/') {
                Some((n, d)) if number(n) && number(d) => vec![set("per_bar", n), set("unit", d)],
                _ => {
                    return Err(vec![format!(
                        "a meter is <n>/<d>, such as 3/4: not '{meter}'"
                    )])
                }
            },
            ["loop", "off"] => vec![set("loop", "0")],
            ["loop", "on"] => vec![set("loop", "1")],
            ["loop", from, to] if number(from) && number(to) => {
                vec![set("loop_from", from), set("loop_to", to), set("loop", "1")]
            }
            ["count", bars] if number(bars) => vec![set("count_in", bars)],
            _ => {
                let command = crate::transport::Command::parse(rest)
                    .ok_or_else(|| vec![format!("expected {USAGE}, not '{}'", rest.join(" "))])?
                    .map_err(|e| vec![e])?;
                use crate::transport::Command::{Along, Into};
                if matches!(command, Along(..) | Into(..)) {
                    self.owed_along.push((node, command));
                    // With the song that has it there, when an edit is held.
                    if self.holding.is_empty() {
                        self.go_along();
                    }
                    return Ok(Vec::new());
                }
                let transports = &mut self.stage.player.sandbox.transports;
                transports.ask(&node, command).map_err(|e| vec![e])?;
                return Ok(Vec::new());
            }
        };
        self.ops(&ops)
    }

    /// The `link` request: whether this computer is in an Ableton Link
    /// session, `link on` joins it and `link off` leaves. Not an edit:
    /// everyone hears the `link` line that says how it is.
    fn link(&mut self, words: &[&str]) -> Result<Vec<String>, Vec<String>> {
        match words {
            [] => {
                let mut line = format!("link {}", self.link_status());
                if let (None, Some(why)) = (&self.stage.link, crate::link::missing()) {
                    line += &format!(" why={}", Const::Text(why));
                }
                return Ok(vec![line]);
            }
            ["off"] => drop(self.stage.link.take()),
            ["on"] if self.stage.link.is_none() => {
                self.led_by(None);
                let transports = &mut self.stage.player.sandbox.transports;
                let bpm = transports.first().map_or(120.0, |t| t.head().bpm);
                self.stage.link = Some(Link::join(bpm).map_err(|why| vec![why])?);
            }
            ["on"] => {}
            _ => return Err(vec!["expected link [on|off]".to_string()]),
        }
        self.tell_link();
        Ok(Vec::new())
    }

    /// The `clock` request: every MIDI device that has a clock or can be sent
    /// one.
    fn clocks(&mut self) -> Vec<String> {
        self.open_midi();
        self.clock_asked = true;
        self.tell_clock();
        let lines = self.clock_said.iter();
        lines
            .map(|(name, said)| crate::clock::line(name, said))
            .collect()
    }

    /// `clock from "<name>"` has the machine of that name lead the patch's
    /// transport, `clock to "<name>"` has it follow, and `clock off "<name>"`
    /// neither. Not an edit: everyone hears the `clock` line that says how it
    /// is. One leads: following a machine leaves the Link session.
    fn clock(&mut self, how: &str, name: &str) -> Result<Vec<String>, Vec<String>> {
        self.open_midi();
        self.clock_asked = true;
        match how {
            "from" => {
                drop(self.stage.link.take());
                self.tell_link();
                self.led_by(Some(name));
            }
            "to" | "off" => {
                let stage = &mut *self.stage;
                if let Some(midi) = &stage.midi {
                    stage.clock.follow(name, how == "to", midi);
                    if how == "off" && stage.clock.led_by() == Some(name) {
                        stage.clock.lead_by(None, midi);
                    }
                }
            }
            _ => return Err(vec![CLOCK_FORM.to_string()]),
        }
        self.tell_clock();
        Ok(Vec::new())
    }

    /// `lights "<device>" <hex> ...`: the lights of a controller (`pads.rs`).
    fn lights(&mut self, said: &str) -> Result<Vec<String>, Vec<String>> {
        let form = || vec!["expected lights \"<device>\" <hex> ...".to_string()];
        let named = said
            .strip_prefix('"')
            .and_then(|rest| rest.split_once("\" "));
        let (name, words) = named.ok_or_else(form)?;
        let lights = crate::pads::read(words).map_err(|why| vec![why])?;
        self.open_midi();
        let stage = &mut *self.stage;
        if let Some(midi) = &stage.midi {
            stage.clock.light(name, lights, midi);
        }
        Ok(Vec::new())
    }

    fn led_by(&mut self, name: Option<&str>) {
        let stage = &mut *self.stage;
        if let Some(midi) = &stage.midi {
            stage.clock.lead_by(name, midi);
        }
    }

    /// Tell everyone of the machines that are another way than was said.
    fn tell_clock(&mut self) {
        let Some(midi) = self.stage.midi.as_ref().filter(|_| self.clock_asked) else {
            return;
        };
        let now = self.stage.clock.status(midi);
        if now == self.clock_said {
            return;
        }
        let was = std::mem::replace(&mut self.clock_said, now.clone());
        for (name, said) in &now {
            if was.get(name) != Some(said) {
                self.tell_all(&crate::clock::line(name, said));
            }
        }
        for name in was.keys().filter(|name| !now.contains_key(*name)) {
            self.tell_all(&crate::clock::line(name, "gone"));
        }
    }

    fn link_status(&self) -> String {
        let link = self.stage.link.as_ref();
        link.map_or("off".to_string(), Link::status)
    }

    /// Tell everyone when the session is another.
    fn tell_link(&mut self) {
        let status = self.link_status();
        if status != self.link_said {
            self.tell_all(&format!("link {status}"));
            self.link_said = status;
        }
    }

    /// The `record` request: `record` says whether the timeline records,
    /// `record on [punch=<from>-<to>]` records from now on (inside the
    /// punch, in beats, when one is given), `record off` stops. The armed
    /// tracks record while their transport plays; a transport that stops
    /// stops the recording. Not an edit: nothing is written but the takes.
    fn record(&mut self, words: &[&str]) -> Result<Vec<String>, Vec<String>> {
        const USAGE: &str = "record [on [punch=<from>-<to>]|off]";
        let timeline = &mut self.stage.player.sandbox.timeline;
        match words {
            [] => return Ok(vec![record_line(timeline.recording())]),
            ["off"] => timeline.record(false, None),
            ["on", rest @ ..] => {
                let mut punch = None;
                for word in rest {
                    let range = word.strip_prefix("punch=").and_then(|r| r.split_once('-'));
                    let read =
                        |w: &str| w.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0);
                    match range.and_then(|(a, b)| Some((read(a)?, read(b)?))) {
                        Some((from, to)) if to > from => punch = Some((from, to)),
                        _ => {
                            return Err(vec![format!(
                                "a punch is punch=<from>-<to> in beats, from before to: not '{word}'; expected {USAGE}"
                            )])
                        }
                    }
                }
                timeline.record(true, punch);
            }
            _ => return Err(vec![format!("expected {USAGE}, not '{}'", words.join(" "))]),
        }
        let line = record_line(self.stage.player.sandbox.timeline.recording());
        self.tell_all(&line);
        // A pass that `off` ended goes into the song now.
        self.collect_takes();
        Ok(Vec::new())
    }

    /// Read what the armed tracks recorded since the last time: write it to
    /// the journal, and put each pass that ended into the song, telling
    /// everyone its ops and `took <track> <clip> <source>`.
    fn collect_takes(&mut self) {
        let mut marks = Vec::new();
        let timeline = &mut self.stage.player.sandbox.timeline;
        let lost = timeline.drain(&mut marks);
        let stopped = timeline.stopped_recording();
        if stopped {
            let line = record_line(timeline.recording());
            self.tell_all(&line);
        }
        if lost > 0 {
            self.tell_all(&format!(
                "problem {lost} notes played while recording came faster than they could be kept, and are not in the take"
            ));
        }
        let mut lines = Vec::with_capacity(marks.len());
        let mut passes = Vec::new();
        for (track, mark) in marks {
            let (line, pass) = self.takes.take(&track, mark);
            lines.push(line);
            passes.extend(pass);
            // The number the track's `start` gave its recorder for it.
            // The pass is bound to the recorder that `start` reached as it
            // began: its sound is that one's, whatever is wired after.
            if let oj_timeline::Mark::Begin { pass: number, .. } = mark
                && let Some(id) = self.takes.open_id(&track)
            {
                let recorder = crate::sounds::recorder_of(&self.patch, &track);
                self.sound_takes.begun(id, number, recorder);
            }
        }
        // How far each pass has got, a few times a second: a take cut short
        // by a crash runs to there.
        let due = self.takes.busy() && self.reached.elapsed() >= TAKE_PROGRESS;
        if due {
            self.reached = Instant::now();
            for (track, beat) in self.stage.player.sandbox.timeline.progress() {
                lines.extend(self.takes.reached(&track, beat));
            }
        }
        // The sound each open pass's recorder holds so far, kept beside the
        // journal as often.
        let (said, spills) = self.sound_takes.keep(
            &self.patch,
            &mut self.takes,
            &self.stage.player.sandbox.recorders,
            self.stage.rate,
            due,
        );
        lines.extend(said);
        self.journal.write(lines);
        let journal = self.journal.path().to_path_buf();
        for (pass, samples) in spills {
            let file = oj_timeline::journal::spill_file(&journal, &pass);
            self.journal.spill(file, &samples);
        }
        for pass in passes {
            // The recorder it began on, though an edit took it away since:
            // what it recorded then is still the pass's sound.
            match self.sound_takes.recorder(&pass.id).map(str::to_string) {
                Some(recorder) => self.sound_takes.ended(&recorder, pass.clone()),
                None => self.sound_takes.dropped(&pass.id),
            }
            self.commits.push_back(Commit::Notes(pass));
        }
        self.sound_takes.pair();
        for (pass, kept, bytes) in self.sound_takes.read() {
            self.queue_sound(pass, kept, bytes);
        }
        self.commit_due(false);
        let settled = !self.takes.busy() && !self.sound_takes.waiting() && self.commits.is_empty();
        if settled && !self.journal_kept {
            self.journal.clear();
        }
        for problem in self.journal.problems() {
            self.tell_all(&format!(
                "problem the take journal could not be written, so a take is lost if the engine is killed while it records: {problem}"
            ));
        }
    }

    /// Hand the conductor the sounds its song plays as they are decoded,
    /// and ask for those it lacks, when the song changed or some are still
    /// being decoded.
    fn feed_sounds(&mut self) {
        if std::mem::take(&mut self.sounds_due) {
            let wanted = self.stage.player.sandbox.timeline.sounds_wanted();
            if !wanted.is_empty() || !self.lacking.is_empty() {
                self.restock();
                self.tell_unsaid();
            }
        } else if !self.decoder.as_ref().is_some_and(|decoder| decoder.busy()) {
            return;
        }
        let Some(decoder) = &mut self.decoder else {
            return;
        };
        let lacking = &self.lacking;
        let problems = decoder.feed(&mut self.stage.player.sandbox.timeline, |hash| {
            lacking.contains_key(hash)
        });
        for problem in problems {
            self.tell_all(&format!("problem {problem}"));
        }
    }

    /// Queue the sound of a pass to go into the song. The journal says
    /// first which WAV file beside the patch is its whole take, so that an
    /// engine killed while it waits for the song recovers it whole.
    fn queue_sound(
        &mut self,
        pass: oj_timeline::take::Pass,
        kept: Result<oj_timeline::take::Kept, String>,
        bytes: Option<oj_core::Blob>,
    ) {
        if let Ok(kept) = &kept {
            let line = oj_timeline::take::wav_line(&pass.id, &kept.hash, &kept.file_name);
            self.journal.write(vec![line]);
        }
        self.commits.push_back(Commit::Sound(pass, kept, bytes));
    }

    /// Put the passes waiting into the song, in order. Without `wait`, one
    /// waits while a save of the song is still being made, so that a block
    /// is never held up by it; with it (as a service stops), it is waited
    /// for as an op of the song waits.
    ///
    /// Without `wait`, nothing is waited for at all: while someone else
    /// holds the song's turn (an `oj op`, an `oj blob gc`) or the thread that
    /// looks at files holds the song's text, the passes stay queued for the
    /// next block.
    fn commit_due(&mut self, wait: bool) {
        let file = crate::timeline::file(&self.path);
        let song_text = self.song_text.clone();
        while !self.commits.is_empty() {
            let (turn, known, unseen) = if wait {
                // In the order an op of the song takes them.
                let known = song_text.lock().unwrap_or_else(|e| e.into_inner());
                let unseen = saved(&file, &known).map(|text| text.is_some());
                (None, known, unseen)
            } else {
                let turn = match crate::try_turn(&file) {
                    Ok(Some(turn)) => Some(turn),
                    Ok(None) => return,
                    // Said by the commit, which cannot take it either.
                    Err(_) => None,
                };
                let known = match song_text.try_lock() {
                    Ok(known) => known,
                    Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
                    Err(std::sync::TryLockError::WouldBlock) => return,
                };
                match self.look_at_song(&file, &known) {
                    Some(unseen) => (turn, known, unseen),
                    None => return,
                }
            };
            let unseen = unseen.map_err(|why| why.replace("the patch file", "the song file"));
            let Some(due) = self.commits.pop_front() else {
                return;
            };
            let at = Due {
                turn,
                known,
                unseen,
            };
            match due {
                Commit::Notes(pass) => self.commit_pass(&pass, at),
                Commit::Sound(pass, kept, bytes) => self.commit_sound(&pass, kept, bytes, at),
            }
        }
    }

    /// Whether the song file holds a save this engine has not taken in
    /// yet, the engine knowing `known`, without waiting: `None` while that
    /// save may still be being written, until it has read the same for a
    /// while. A file that is not all UTF-8 is being written too, until it
    /// has been for [`SAVE_GIVES_UP`]: then it cannot be read.
    fn look_at_song(&mut self, file: &Path, known: &str) -> Option<Result<bool, String>> {
        let (seen, unreadable) = (&mut self.song_seen, &mut self.song_unreadable);
        look_at(read_text(file), known, seen, unreadable, Instant::now())
    }

    /// Put one pass into the song and play it, and tell everyone.
    fn commit_pass(&mut self, pass: &oj_timeline::take::Pass, at: Due<'_>) {
        let took = format!("took {} {}.clip {}", pass.track, pass.id, pass.id);
        self.commit_with(pass, false, &took, at, |file, turn| {
            crate::timeline::commit(file, pass, turn)
        });
    }

    /// Put the sound a recorder recorded for a pass into the song and play
    /// it, and tell everyone; let go of what was kept of it beside the
    /// journal once its own clip is in the song.
    fn commit_sound(
        &mut self,
        pass: &oj_timeline::take::Pass,
        kept: Result<oj_timeline::take::Kept, String>,
        bytes: Option<oj_core::Blob>,
        at: Due<'_>,
    ) {
        let kept = match kept {
            Ok(kept) => kept,
            Err(why) => {
                self.journal_kept = true;
                self.tell_all(&format!(
                    "problem the sound of a take on {} could not be put in the song, and stays beside the journal: {why}",
                    pass.track
                ));
                return;
            }
        };
        let source = oj_timeline::take::Pass::sound_source(&kept.hash);
        let took = format!("took {} {} {source}", pass.track, pass.sound_clip());
        let blobs = crate::blobs::own_dir(&self.path);
        let put = self.commit_with(pass, true, &took, at, |file, turn| {
            crate::timeline::commit_sound(file, &blobs, pass, &kept, bytes.as_deref(), turn)
        });
        if put {
            let journal = self.journal.path().to_path_buf();
            let spill = oj_timeline::journal::spill_file(&journal, &pass.id);
            self.journal.remove(spill);
        }
    }

    /// Put a pass into the song with `commit`, as one change of the song
    /// file in the turn `at` holds (or one it waits for), play it and tell
    /// everyone its ops and `took`. What `at` says is unseen is a save
    /// this engine has not taken in, which is told as a save. Whether the
    /// pass (its `sound`, or its notes) is in the song now: the journal
    /// says so, so that it is not recovered after someone took it away.
    fn commit_with(
        &mut self,
        pass: &oj_timeline::take::Pass,
        sound: bool,
        took: &str,
        at: Due<'_>,
        commit: impl FnOnce(
            &Path,
            Option<crate::Turn>,
        ) -> Result<Option<crate::timeline::Committed>, Vec<String>>,
    ) -> bool {
        let file = crate::timeline::file(&self.path);
        let Due {
            turn,
            mut known,
            unseen,
        } = at;
        let unseen = unseen.map_err(|why| vec![format!("{}: {why}", file.display())]);
        let made = unseen.and_then(|unseen| Ok((unseen, commit(&file, turn)?)));
        if made.is_ok() {
            self.journal
                .write(vec![oj_timeline::take::kept_line(&pass.id, sound)]);
        }
        match made {
            Ok((unseen, Some((_turn, text, song, ops)))) => {
                // A save can also land between that look and the read the
                // commit makes in its turn, as for an op of the song.
                let mut ours = known.clone();
                for op in &ops {
                    crate::add_op(&mut ours, op);
                }
                let unseen = unseen || ours != text;
                *known = text;
                drop(known);
                let playing = crate::timeline::Song::from_patch(&song);
                self.play_song(playing, &song);
                if unseen {
                    self.tell_all("song reloaded");
                }
                for op in &ops {
                    self.tell_all(&format!("song {op}"));
                }
                self.tell_all(took);
                true
            }
            Ok((_, None)) => true,
            Err(problems) => {
                drop(known);
                self.journal_kept = true;
                for problem in problems {
                    self.tell_all(&format!(
                        "problem a take on {} could not be put in the song, and stays in the journal: {problem}",
                        pass.track
                    ));
                }
                false
            }
        }
    }

    /// A client left: the keys it holds down are let go now.
    fn let_go(&mut self, down: Vec<(String, u8, u8, u8)>) {
        let now = self.stage.due(Instant::now());
        // A key-up with no row lets go of every row's key: once a key.
        let mut keys: Vec<(String, u8, u8)> = Vec::new();
        for (node, channel, key, _) in down {
            if !keys.contains(&(node.clone(), channel, key)) {
                keys.push((node, channel, key));
            }
        }
        for (node, channel, key) in keys {
            if let Ok(Takes::Inputs(reached)) = self.takes(&node) {
                if let Some(up) = Play::Off(channel, key).key_event() {
                    let _ = self.give_event(&reached, up);
                }
                continue;
            }
            let notes = &mut self.stage.player.sandbox.notes;
            // A key that is to go down later, at a frame of its own, comes
            // up after that: a page that left leaves nothing sounding.
            let frame = notes
                .last_on(&node, channel, key)
                .map_or(now, |f| f.max(now));
            notes.let_go(frame, To::Node(node), Play::Off(channel, key), frame == now);
        }
    }

    /// The first request of a client that waited for it to read, once it
    /// is no longer too far behind.
    /// The next request of a client that is a note, first in its turn.
    fn next_note(&mut self) -> Option<(u64, String, Instant)> {
        let (client, found) = (self.clients.iter_mut()).find(|(_, c)| {
            !c.out.behind()
                && (c.asked.front())
                    .is_some_and(|(line, _)| line.split_whitespace().next() == Some("note"))
        })?;
        let (line, at) = found.asked.pop_front()?;
        Some((*client, line, at))
    }

    /// Keep a request of `client` for later, in its turn: a note before it
    /// goes on at once (see `Service::next_note`).
    fn ask_later(&mut self, client: u64, line: String, at: Instant) {
        let Some(found) = self.clients.get_mut(&client) else {
            return;
        };
        found.asked.push_back((line, at));
        if found.asked.len() > ASKED_AHEAD {
            self.drop_client(client);
        }
    }

    fn next_asked(&mut self) -> Option<(u64, String, Instant)> {
        let (client, found) =
            (self.clients.iter_mut()).find(|(_, c)| !c.asked.is_empty() && !c.out.behind())?;
        let (line, at) = found.asked.pop_front()?;
        Some((*client, line, at))
    }

    /// The steps the project came by (`steps.rs`): `steps [<from>]` reads a
    /// piece of them, and gives the pen to a client when nobody has it, as
    /// `steps pen` does alone; `steps add <json>` writes one down, for the
    /// client with the pen.
    fn steps(&mut self, client: u64, ask: &[&str], line: &str) -> Result<Vec<String>, Vec<String>> {
        // A file is read or written here: the sound does not wait for it.
        self.stage.leave();
        let from = match ask {
            ["add", ..] if self.pen != Some(client) => {
                return Err(vec!["another page writes the steps down".to_string()]);
            }
            ["add", ..] => {
                return crate::steps::add(&self.path, line)
                    .map(|()| Vec::new())
                    .map_err(|e| vec![e]);
            }
            [] => Some(0),
            ["pen"] => None,
            [from] if from.parse::<u64>().is_ok() => from.parse().ok(),
            _ => {
                return Err(vec![
                    "expected: steps [<from>], steps pen or steps add <json>".to_string(),
                ]);
            }
        };
        let (lines, next) = match from {
            Some(from) => crate::steps::read(&self.path, from).map_err(|e| vec![e])?,
            None => Default::default(),
        };
        let mine = *self.pen.get_or_insert(client) == client;
        let mut said: Vec<String> = lines
            .iter()
            .map(|line| format!("steps-line {line}"))
            .collect();
        said.extend(next.map(|next| format!("steps-next {next}")));
        said.push(format!("steps-pen {}", if mine { "yes" } else { "no" }));
        Ok(said)
    }

    /// Let a client go, and the keys it holds down.
    fn drop_client(&mut self, client: u64) {
        if self.kept_by.left(client) {
            eprintln!("note: the app is gone: the patch plays on until one comes back for it");
        }
        self.arriving.retain(|(from, _), _| *from != client);
        self.keeping.retain(|(from, _)| *from != client);
        if self.pen == Some(client) {
            self.pen = None;
            self.tell_all("steps free");
        }
        if self.holding.remove(&client) && self.holding.is_empty() {
            self.tell_unplayed();
        }
        if let Some(mut left) = self.clients.remove(&client) {
            // Its fetches are not read any more (the waits clear that as
            // they go), and those already read give their room back.
            for wait in std::mem::take(&mut left.waiting) {
                if let (Wait::Fetch(id), Some(_)) = (wait.what, &wait.answer) {
                    self.fetch_queue.done(id);
                }
            }
            self.give_fetches();
            if self.trier == Some(client) {
                self.leave_trial();
            }
            self.let_go(left.down);
            // Whoever showed itself is gone for everyone who sees it.
            if left.here.is_some() {
                self.tell_all(&format!("gone {client}"));
            }
        }
    }

    fn tell(&mut self, client: u64, line: &str) {
        self.say(client, Message::one(line.to_string()));
    }

    /// Say a message to a client: one line, or several said at once, which
    /// take one place in its queue. Held behind its `devices` or `fetch`
    /// answers if it waits for some.
    fn say(&mut self, client: u64, message: Message) {
        let Some(found) = self.clients.get_mut(&client) else {
            return;
        };
        if !found.waiting.is_empty() {
            let held: usize = (found.waiting.iter())
                .flat_map(|w| &w.held)
                .map(|held| held.lines)
                .sum();
            // The message counts with what waits: at most LISTING_HOLDS
            // lines wait, however they were said.
            if held + message.lines <= LISTING_HOLDS {
                if let Some(last) = found.waiting.back_mut() {
                    last.held.push(message);
                }
                return;
            }
            // Too much would wait behind the answers: they are given up,
            // and what was held is said, then this message, whole, so that
            // the client hears on.
            self.give_up_waits(client, "too much was said to it meanwhile");
        }
        self.send_owned(client, message);
    }

    /// Answer what a client waits for (the first wait not answered yet that
    /// `is` picks) with `lines`, and say every answer that no earlier one
    /// holds up any more, each followed by what was said after it was
    /// asked. An answer to a wait that was given up is dropped.
    fn answer_wait(&mut self, client: u64, is: impl Fn(&Wait) -> bool, lines: Vec<String>) -> bool {
        let Some(found) = self.clients.get_mut(&client) else {
            return false;
        };
        let open = |w: &&mut Waiting| w.answer.is_none() && is(&w.what);
        let Some(wait) = found.waiting.iter_mut().find(open) else {
            return false;
        };
        wait.answer = Some(lines);
        let mut said = Vec::new();
        let mut fetched = Vec::new();
        while found.waiting.front().is_some_and(|w| w.answer.is_some()) {
            let Some(mut done) = found.waiting.pop_front() else {
                break;
            };
            if let Wait::Fetch(id) = done.what {
                fetched.push(id);
            }
            let answer = done.answer.take().into_iter().flatten();
            said.extend(answer.map(Message::one));
            said.append(&mut done.held);
        }
        // Moved, not copied: a fetch's lines are its whole file.
        for message in said {
            self.send_owned(client, message);
        }
        // Said: the room their bytes took is free for the fetches after.
        for id in fetched {
            self.fetch_queue.done(id);
        }
        self.give_fetches();
        true
    }

    /// Refuse, with `why`, everything a client waits for that has no answer
    /// yet, and say what was held behind it.
    fn give_up_waits(&mut self, client: u64, why: &str) {
        let Some(found) = self.clients.get(&client) else {
            return;
        };
        let open: Vec<Wait> = (found.waiting.iter())
            .filter(|w| w.answer.is_none())
            .map(|w| w.what)
            .collect();
        for wait in (found.waiting.iter()).filter(|w| w.answer.is_none()) {
            wait.unwanted();
        }
        for what in open {
            let lines = match what {
                Wait::Devices(_) => Self::listed_lines(None, None, Err(why.to_string())),
                Wait::Route(_) => refusal(vec![format!("the devices could not be listed: {why}")]),
                Wait::Fetch(id) if self.fetch_queue.hashed(id).is_some() => vec![
                    format!("why the hash was not made: {why}"),
                    "refused".to_string(),
                ],
                Wait::Fetch(_) => vec![
                    format!("why the blob was not fetched: {why}"),
                    "refused".to_string(),
                ],
                // The press stands: what it comes to is said as job news.
                Wait::Make(_) => vec![
                    format!("why what the press came to is not said here: {why}"),
                    "refused".to_string(),
                ],
                Wait::Editor(..) => refusal(vec![format!(
                    "whether the editor opened or closed is not said here: {why}"
                )]),
                Wait::Live(_) | Wait::Addon(_) | Wait::Workflow(_) | Wait::Keep(_) => vec![
                    format!("why whether it was written down is not said here: {why}"),
                    "refused".to_string(),
                ],
            };
            self.answer_wait(client, |w| *w == what, lines);
        }
    }

    /// Give the fetching thread the fetches whose turn it is, while there is
    /// room for their bytes; start it first if it is not running.
    fn give_fetches(&mut self) {
        while let Some(fetch) = self.fetch_queue.next() {
            let fetch = match &self.fetcher {
                Some(to) => to.send(fetch).err().map(|mpsc::SendError(fetch)| fetch),
                None => Some(fetch),
            };
            let Some(fetch) = fetch else {
                continue;
            };
            // The thread starts with the first fetch, or again if it ended.
            let (to, from) = mpsc::channel::<Fetch>();
            let back = self.back.clone();
            let started = std::thread::Builder::new()
                .name("oj fetch".into())
                .spawn(move || {
                    crate::background::give_way();
                    for fetch in from {
                        let said = match fetch.asked {
                            Asked::Hash(_) => Said::Hashed(fetch.client, fetch.id, hashed(&fetch)),
                            _ => Said::Fetched(fetch.client, fetch.id, fetched(&fetch)),
                        };
                        if back.send(said).is_err() {
                            return;
                        }
                    }
                });
            match started {
                Ok(_) => {
                    let _ = to.send(fetch);
                    self.fetcher = Some(to);
                }
                Err(e) => {
                    let why = vec![format!("the bytes could not be read: {e}")];
                    self.fetch_queue.done(fetch.id);
                    let id = fetch.id;
                    self.answer_wait(fetch.client, |w| *w == Wait::Fetch(id), refusal(why));
                    return;
                }
            }
        }
    }

    /// Answer a client's `devices` with the devices listed, the one in use
    /// marked as it is now, or refuse it with why; then say what was said
    /// to it meanwhile.
    fn end_listing(
        &mut self,
        client: u64,
        listed: Result<(Vec<sound::Device>, Vec<sound::Device>), String>,
    ) {
        let playing = self.stage.sound.as_ref().map(Sound::name);
        let hearing = self.stage.input.as_ref().map(crate::input::Input::name);
        let lines = Self::listed_lines(playing, hearing, listed);
        self.answer_wait(client, |w| matches!(w, Wait::Devices(_)), lines);
    }

    /// The answer to `devices`: the devices listed, the ones in use marked,
    /// or why they could not be listed.
    fn listed_lines(
        playing: Option<String>,
        hearing: Option<String>,
        listed: Result<(Vec<sound::Device>, Vec<sound::Device>), String>,
    ) -> Vec<String> {
        match listed {
            Ok((outputs, inputs)) => {
                let is = |name: &str, now: &Option<String>| now.as_deref() == Some(name);
                let outputs = outputs
                    .iter()
                    .map(|d| d.line("output", is(&d.name, &playing)));
                let inputs = inputs
                    .iter()
                    .map(|d| d.line("input", is(&d.name, &hearing)));
                outputs.chain(inputs).chain(["ok".to_string()]).collect()
            }
            Err(why) => vec![
                format!("why the devices could not be listed: {why}"),
                "refused".to_string(),
            ],
        }
    }

    /// Give up listings the sound system has taken too long for.
    fn give_up_listings(&mut self) {
        let mut late: Vec<(u64, Wait)> = Vec::new();
        for (client, found) in &self.clients {
            let waits = (found.waiting.iter()).filter(|w| {
                w.answer.is_none()
                    && matches!(w.what, Wait::Devices(_) | Wait::Route(_))
                    && w.since.elapsed() > LISTING_PATIENCE
            });
            late.extend(waits.map(|w| (*client, w.what)));
        }
        for (client, wait) in late {
            let why = format!(
                "the sound system did not list them within {} seconds",
                LISTING_PATIENCE.as_secs()
            );
            match wait {
                Wait::Devices(_) => self.end_listing(client, Err(why)),
                wait => {
                    let why = format!("the devices could not be listed: {why}");
                    self.answer_wait(client, |w| *w == wait, refusal(vec![why]));
                }
            }
        }
    }

    /// Write a message to a client, now: moved to the client's writer.
    fn send_owned(&mut self, client: u64, message: Message) {
        let full = match self.clients.get(&client) {
            Some(found) => {
                (found.out.queued).fetch_add(message.lines, Ordering::Relaxed);
                found.out.lines.try_send(message).is_err()
            }
            None => false,
        };
        // A client that does not read is let go, so it holds nothing up.
        if full {
            self.drop_client(client);
        }
    }

    fn tell_all(&mut self, line: &str) {
        self.tell_all_but(None, &Message::one(line.to_string()));
    }

    /// Say a message to every client that has greeted, but `but`.
    fn tell_all_but(&mut self, but: Option<u64>, message: &Message) {
        let greeted: Vec<u64> = self
            .clients
            .iter()
            .filter(|(id, c)| c.greeted && Some(**id) != but)
            .map(|(id, _)| *id)
            .collect();
        for client in greeted {
            self.say(client, message.clone());
        }
    }

    fn hear(&mut self, said: Said) {
        match &said {
            Said::File => self.now_at("the patch file, which changed"),
            Said::Kinds(..) | Said::Found(..) => self.now_at("kinds that changed"),
            Said::Scanned(..) => self.now_at("plugins that were found"),
            Said::Go(..) => self.now_at("the next song"),
            _ => {}
        }
        match said {
            Said::Joined(client, out, word, page) if self.clients.len() < CLIENTS => {
                self.clients.insert(
                    client,
                    Client {
                        out,
                        asked: Default::default(),
                        greeted: false,
                        since: Instant::now(),
                        word,
                        watches: Vec::new(),
                        synced: false,
                        page,
                        down: Vec::new(),
                        waiting: Default::default(),
                        here: None,
                        here_budget: HERE_BURST,
                        here_counted: Instant::now(),
                        edit_refused: false,
                        hears: false,
                    },
                );
            }
            Said::Joined(_, out, _, _) => {
                let _ = out.lines.try_send(Message::one("refused".to_string()));
            }
            Said::Left(client) => self.drop_client(client),
            Said::Line(client, line, at) => match self.clients.get_mut(&client) {
                // Too far behind, or with requests waiting already: this one
                // waits too, in turn.
                Some(found) if !found.asked.is_empty() || found.out.behind() => {
                    found.asked.push_back((line, at));
                    if found.asked.len() > ASKED_AHEAD {
                        self.drop_client(client);
                    }
                }
                _ => self.line(client, &line, at),
            },
            Said::Back(looked) => self.chosen_back(&looked),
            Said::Next(number, ready) => self.next_is(number, ready),
            Said::Go(handed) => self.comes_on(*handed),
            Said::Listed(id, listed) => {
                if self.discovering == Some(id) {
                    self.discovering = None;
                }
                // A route names a device by the name listed here.
                if let Ok((outputs, _)) = &listed {
                    self.listed_outputs = outputs.iter().map(|d| d.name.clone()).collect();
                }
                // Each client that waits for it hears it; one that was given
                // up on is not answered twice.
                let waiting: Vec<u64> = (self.clients.iter())
                    .filter(|(_, c)| {
                        let open = |w: &Waiting| w.answer.is_none() && w.what == Wait::Devices(id);
                        c.waiting.iter().any(open)
                    })
                    .map(|(client, _)| *client)
                    .collect();
                for client in waiting {
                    self.end_listing(client, listed.clone());
                }
                let refused = listed.err();
                for asked in std::mem::take(&mut self.routes_asked) {
                    self.route_asked(&asked, refused.as_deref());
                }
            }
            // The patch as it is known now: an op since the save was read
            // took the save in first and is newer than it, so there is
            // nothing left to take over and nothing older to go back to.
            Said::File => {
                let text = {
                    let known = self.text.lock().unwrap_or_else(|e| e.into_inner());
                    let saves = self.saves.load(Ordering::SeqCst);
                    let behind = saves != self.saves_taken;
                    self.saves_taken = saves;
                    behind.then(|| known.clone())
                };
                if text.is_some() {
                    self.unsaved = None;
                }
                match text.map(|text| self.reload(&text)) {
                    Some(Ok(())) => {
                        self.tell_all("reloaded");
                        self.stamp_edits();
                    }
                    Some(Err(problems)) => {
                        for problem in problems {
                            self.tell_all(&format!("problem {problem}"));
                        }
                    }
                    None => {}
                }
            }
            // The song as it is known now: an op since the save was read
            // took the save in first and is newer than it, so there is
            // nothing left to take over, as for the patch.
            Said::Song => {
                let text = {
                    let known = self.song_text.lock().unwrap_or_else(|e| e.into_inner());
                    let saves = self.song_saves.load(Ordering::SeqCst);
                    let behind = saves != self.song_saves_taken;
                    self.song_saves_taken = saves;
                    behind.then(|| known.clone())
                };
                let name = crate::timeline::file(&self.path).display().to_string();
                match text.map(|text| oj_timeline::song::read(&name, &text)) {
                    None => {}
                    Some(Ok(song)) => {
                        let playing = crate::timeline::Song::from_patch(&song);
                        self.play_song(playing, &song);
                        self.tell_all("song reloaded");
                    }
                    Some(Err(problems)) => {
                        for problem in problems {
                            self.tell_all(&format!("problem {problem}"));
                        }
                    }
                }
            }
            Said::Scanned(scanned) => self.scanned(scanned),
            Said::Sounds => self.tell_all("sounds changed"),
            Said::Found(read, library, began) => {
                self.take_found_kinds(*library, began);
                for (file, kinds) in read {
                    let file = Const::Text(file.display().to_string());
                    self.tell_all(&format!("found {file} {}", kinds.join(" ")));
                }
            }
            Said::LiveKept(id, node, on, kept) => self.live_kept(id, &node, on, kept),
            Said::Problem(line) => self.tell_all(&line),
            Said::Addons(now) => self.take_addons(now),
            Said::ComfyUi(at) => {
                self.comfyui = at;
                if let (Some(gate), Some(at)) = (&self.gate, &self.comfyui)
                    && let Ok(server) = crate::comfy::server::Server::at(at)
                {
                    gate.lead_to(server);
                }
                self.tell_all(&self.comfyui_line());
            }
            Said::Videos(now) => {
                if self.videos.as_ref() != Some(&now) {
                    self.videos = Some(now);
                    self.tell_all("videos changed");
                }
            }
            Said::AddonDone(client, id, done) => {
                let lines = match done {
                    Ok(now) => {
                        self.take_addons(Ok(now));
                        vec!["ok".to_string()]
                    }
                    Err(why) => refusal(vec![why]),
                };
                self.answer_wait(client, |w| *w == Wait::Addon(id), lines);
            }
            Said::Workflow(client, id, added) => {
                let lines = self.workflow_added(added);
                self.answer_wait(client, |w| *w == Wait::Workflow(id), lines);
            }
            Said::Fetched(client, id, answer) => {
                let lines = match answer {
                    Ok(mut lines) => {
                        lines.push("ok".to_string());
                        lines
                    }
                    Err(reasons) => refusal(reasons),
                };
                // Nobody waits for it any more: it is dropped, and its room
                // given to the fetches after it.
                if !self.answer_wait(client, |w| *w == Wait::Fetch(id), lines) {
                    self.fetch_queue.done(id);
                    self.give_fetches();
                }
            }
            Said::Hashed(client, id, made) => {
                let asked = self.fetch_queue.hashed(id);
                let lines = match (made, asked) {
                    (Ok(hash), Some((port, blob))) => {
                        self.remember_hash(blob, hash);
                        vec![
                            format!("hash {port} {}", crate::hash::hex(&hash)),
                            "ok".into(),
                        ]
                    }
                    (Err(reasons), _) => refusal(reasons),
                    (Ok(_), None) => refusal(vec!["nobody waits for that hash any more".into()]),
                };
                if !self.answer_wait(client, |w| *w == Wait::Fetch(id), lines) {
                    self.fetch_queue.done(id);
                    self.give_fetches();
                }
            }
            Said::Kept(kept) => {
                self.sent_bytes -= kept.size;
                let (client, id) = (kept.client, kept.id);
                let (news, lines) = match kept.made {
                    Ok(blob) => {
                        let news = self.kept(client, kept.hash, blob);
                        let lines = news.iter().cloned().chain(["ok".to_string()]);
                        (news.clone(), lines.collect())
                    }
                    Err(why) => (Some(format!("problem {why}")), refusal(vec![why])),
                };
                // One whose wait was given up hears on its own what came of it.
                if !self.answer_wait(client, |w| *w == Wait::Keep(id), lines) {
                    news.iter().for_each(|line| self.tell(client, line));
                }
            }
            Said::Render(id, news) => self.render_news(id, *news),
            Said::Taken(node, number, kept) => self.taken(&node, number, kept),
            // Read before the kinds were last read here (an `expose` right
            // after another, say), it would put back the ports from before;
            // but what it found allowed is newer than what is known.
            Said::Kinds(_, _, began, allowed, written)
                if self.kinds_read.is_some_and(|read| began < read) =>
            {
                self.take_allowed(allowed, began);
                self.take_written(written, began);
                // The grants may have changed all the same.
                self.stage.player.sandbox.withhold_revoked();
            }
            Said::Kinds(library, mut problems, began, allowed, written) => {
                self.take_kinds(*library);
                // A kind the person allowed meanwhile (`oj grant`, or the
                // desktop app for them) runs from now on, without a restart.
                self.take_allowed(allowed, began);
                self.take_written(written, began);
                // The patch as it runs is built again on the new kinds: a
                // changed kind takes the place of the old one here.
                if let Err(more) = self.rebuild() {
                    problems.extend(more);
                }
                for problem in problems {
                    self.tell_all(&format!("problem {problem}"));
                }
            }
        }
    }

    /// Do an `addon ...` off the engine's thread (see [`addon_writer`]): its
    /// client is answered once it is written down, or could not be.
    fn change_addons(&mut self, client: u64, ask: &[&str]) -> Result<(), String> {
        self.addon_asked += 1;
        let id = self.addon_asked;
        if self.addon_asks.is_none() {
            self.addon_asks = addon_writer(self.known_addons.clone(), self.back.clone());
        }
        let ask = ask.iter().map(ToString::to_string).collect();
        let sent = (self.addon_asks.as_ref()).is_some_and(|tx| tx.send((client, id, ask)).is_ok());
        if !sent {
            self.addon_asks = None;
            return Err("the thread that writes it down could not start".into());
        }
        if let Some(found) = self.clients.get_mut(&client) {
            found.waiting.push_back(Waiting::now(Wait::Addon(id)));
        }
        Ok(())
    }

    /// Take the person's add-ons as they are now; every client hears of a
    /// change, whoever made it.
    fn take_addons(&mut self, now: Result<crate::addons::State, String>) {
        if now == self.addons {
            return;
        }
        if let Err(why) = &now {
            self.tell_all(&format!("problem {why}"));
        }
        self.addons = now;
        self.tell_all("addons changed");
    }

    /// Take the worker kinds found allowed from files read from `at` on,
    /// unless what is known was read later. Each one newly allowed is said.
    fn take_allowed(&mut self, allowed: BTreeSet<String>, at: Instant) {
        if at < self.allowed_at || allowed == self.allowed {
            return;
        }
        for kind in allowed.difference(&self.allowed) {
            self.unsaid.push(format!("allowed {kind}"));
        }
        self.allowed = allowed;
        self.allowed_at = at;
        self.kinds_answer.forget();
    }

    /// Take the written kinds' versions found from files read from `at` on,
    /// unless what is known was read later.
    fn take_written(
        &mut self,
        written: Option<BTreeMap<String, kinds::WrittenVersion>>,
        at: Instant,
    ) {
        let Some(written) = written.filter(|_| at >= self.written_at) else {
            return;
        };
        if written != self.written {
            self.written = written;
            self.kinds_answer.forget();
        }
        self.written_at = at;
    }

    /// Compile the patch as it stands and run it from now on. Whatever
    /// changed the kinds or the pins comes here (or to [`Self::find_kinds`]),
    /// so the kept answer to `kinds` is made again after it.
    ///
    /// Whatever comes of it, a written kind whose grant was taken back
    /// stops in the plan that runs: a revoke never waits for the patch to
    /// build again.
    fn rebuild(&mut self) -> Result<(), Vec<String>> {
        let rebuilt = self.rebuild_plan();
        self.stage.player.sandbox.withhold_revoked();
        rebuilt
    }

    fn rebuild_plan(&mut self) -> Result<(), Vec<String>> {
        // The sound goes on while the patch is compiled.
        self.stage.leave();
        self.kinds_answer.forget();
        let untrusted = crate::trust::hold(&self.path, &self.patch, &mut self.library);
        if !untrusted.is_empty() {
            return Err(untrusted);
        }
        let program = compile(&self.patch, &self.specs)
            .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
        if !self.holding.is_empty() {
            self.owed = true;
            self.broken = false;
            return Ok(());
        }
        // Its kinds are read, and compiled where they are new, while the
        // sound goes on.
        let looked = self.looker.look(&program, &self.library);
        // So are the hosts of plugins started that no node has yet.
        let kinds = (program.kinds.iter()).filter_map(|id| self.library.kinds.get(id));
        let mut files: Vec<_> = kinds
            .filter_map(|kind| kind.plugin.as_ref()?.file.clone())
            .collect();
        if !files.is_empty() {
            let plugins = &self.stage.player.sandbox.plugins;
            files.retain(|file| !plugins.knows(file));
            self.stage.leave();
            let ahead = crate::plugins::start_ahead(files);
            self.stage.player.sandbox.plugins.take_ahead(ahead);
        }
        // The bytes it names in small files are given at once; larger ones
        // are read beside the engine (`restock`).
        let swapped = self.stage.player.swap_stocked_within(
            program,
            &self.library,
            &looked,
            &mut self.store,
            READ_IN_PLACE,
        );
        self.stage.player.sandbox.plugins.drop_ahead();
        self.fit_costs();
        if let Some(sound) = self.stage.sound.as_mut() {
            sound.swapped();
        }
        self.stage.sides.swapped();
        self.stage.leave();
        self.warming = true;
        swapped.map_err(|e| vec![e])?;
        self.running = Arc::clone(&self.specs);
        self.broken = false;
        crate::plugins::keep(&self.path, &self.patch, &self.library);
        self.want_midi();
        self.restock();
        self.owed = false;
        Ok(())
    }

    /// Go on counting what the sound costs with the nodes that play now.
    fn fit_costs(&mut self) {
        let player = &mut self.stage.player;
        if let Some(mut costs) = player.sandbox.costs.take() {
            costs.fit(player.engine().program(), &cards_of(&self.patch));
            player.sandbox.costs = Some(costs);
        }
    }

    /// `cost on`, `cost off` and `cost`: what the sound costs, from one to
    /// the other.
    fn cost(&mut self, ask: &[&str]) -> Result<Vec<String>, Vec<String>> {
        let player = &mut self.stage.player;
        match ask {
            ["on"] => {
                let program = player.engine().program();
                let costs = Costs::new(program, &cards_of(&self.patch));
                player.sandbox.costs = Some(Box::new(costs));
                Ok(Vec::new())
            }
            [] | ["off"] => {
                let costs = match ask {
                    [] => player.sandbox.costs.clone(),
                    _ => player.sandbox.costs.take(),
                };
                self.stage.leave();
                match costs {
                    Some(costs) => Ok(costs.lines()),
                    None => Err(vec!["nothing is counted: say 'cost on' first".to_string()]),
                }
            }
            _ => Err(vec!["it is 'cost on', 'cost' or 'cost off'".to_string()]),
        }
    }

    /// `hold`: a client begins an edit of several lines. Each is checked as
    /// it comes, and none is heard before the client's `go`.
    fn hold(&mut self, client: u64) {
        if self.holding.is_empty() {
            self.held_since = Instant::now();
        }
        self.holding.insert(client);
    }

    /// `go`: a client's edit is whole, or the client is gone. Once nobody
    /// else is in the middle of one the patch as it is now plays. Refused
    /// when it cannot (a plugin that does not load): what played before
    /// plays on, and any op that applies is taken, so that the client can
    /// take its edit back.
    fn go(&mut self, client: u64) -> Result<(), Vec<String>> {
        match self.holding.remove(&client) && self.holding.is_empty() {
            true => self.play_owed(),
            false => Ok(()),
        }
    }

    /// Play this song, which `patch` is, from now on, or from when the edit it
    /// is part of is whole. What waits for a beat waits in it from the same
    /// block on.
    fn play_song(&mut self, song: crate::timeline::Song, patch: &Patch) {
        if !self.holding.is_empty() {
            self.owed_song = Some((song, patch.clone()));
            return;
        }
        self.owed_song = None;
        let next = self.cue.ready(patch, &song).unwrap_or_default();
        let sandbox = &mut self.stage.player.sandbox;
        let before = match next {
            // Its beat came while this song was made: it plays on, and is
            // seen to next.
            Some((_, coming)) if sandbox.timeline.came() => sandbox.set_song(coming),
            next => {
                let before = sandbox.set_song(song);
                sandbox.cue(next);
                before
            }
        };
        // The song before is let go of while the sound goes on.
        self.stage.leave();
        drop(before);
        self.sounds_due = true;
        self.cue_due = !self.cue.is_empty();
    }

    /// `cue ...`: what waits for its beat, or have this wait too.
    fn cue(&mut self, asked: &str) -> Result<Vec<String>, Vec<String>> {
        loop {
            // What came a moment ago is in the song first.
            self.see_to_cue();
            if asked.is_empty() {
                return Ok(self.cue.lines());
            }
            let cue = self.cue.after(asked)?;
            match self.wait_for(cue)? {
                Some(problems) if problems.is_empty() => return Ok(Vec::new()),
                Some(problems) => return Err(problems),
                None => {}
            }
        }
    }

    /// Have what fits of `cue` wait for its beats, the song that its first edit
    /// makes ready, and tell everyone. Why the rest does not fit; when some of
    /// what was asked for now does not, what waited goes on waiting. `None`
    /// when what waited came meanwhile, which is to be seen to first. In the
    /// middle of an edit of the song nothing is made ready until that is whole.
    fn wait_for(&mut self, cue: oj_timeline::cue::Cue) -> Result<Option<Vec<String>>, Vec<String>> {
        // The song is read while the sound goes on.
        self.stage.leave();
        let (_, song) = crate::timeline::read_file(&crate::timeline::file(&self.path))?;
        let (fits, problems) = cue.fitting(&song);
        if !problems.is_empty() && cue != self.cue {
            return Ok(Some(problems));
        }
        let sandbox = &mut self.stage.player.sandbox;
        if sandbox.timeline.came() {
            return Ok(None);
        }
        let next = match self.owed_song {
            None => fits.ready(&song, sandbox.song())?,
            Some(_) => None,
        };
        sandbox.cue(next);
        self.sounds_due = true;
        self.cue_due = false;
        if self.cue != fits {
            self.cue = fits;
            self.tell_cue();
        }
        Ok(Some(problems))
    }

    fn tell_cue(&mut self) {
        for line in self.cue.lines() {
            self.tell_all(&line);
        }
    }

    /// The edit that waited came: that goes into the song. Or the song changed
    /// meanwhile, and what waits goes on in the song as it is now.
    fn see_to_cue(&mut self) {
        let mut said = Vec::new();
        if self.stage.player.sandbox.timeline.came() {
            self.stage.player.sandbox.cue(None);
            // The file is written while the sound goes on.
            self.stage.leave();
            if let Some(waits) = self.cue.take_next()
                && let Err(problems) = self.change_song(None, &waits.ops)
            {
                said.push(problems);
                // It did not go into the song, so it is not to be heard.
                let file = crate::timeline::file(&self.path);
                if let Ok((_, song)) = crate::timeline::read_file(&file) {
                    let playing = crate::timeline::Song::from_patch(&song);
                    self.play_song(playing, &song);
                }
            }
            self.tell_cue();
            self.cue_due = !self.cue.is_empty();
        }
        if std::mem::take(&mut self.cue_due) {
            match self.wait_for(self.cue.clone()) {
                Ok(Some(problems)) => said.push(problems),
                Ok(None) => self.cue_due = true,
                Err(problems) => {
                    said.push(problems);
                    self.cue = oj_timeline::cue::Cue::default();
                    self.stage.player.sandbox.cue(None);
                    self.tell_cue();
                }
            }
        }
        for why in said.into_iter().flatten() {
            self.tell_all(&format!("problem {why}"));
        }
    }

    /// Transports go along with the song that is about to be played. One
    /// that is gone, or has no room for it, stays where it is.
    fn go_along(&mut self) {
        let mut moved = false;
        for (node, command) in std::mem::take(&mut self.owed_along) {
            if let Ok(beats) = self.stage.player.sandbox.along(&node, command) {
                self.cue.along(beats);
                moved |= beats != 0.0;
            }
        }
        if moved && !self.cue.is_empty() {
            self.cue_due = true;
            self.tell_cue();
        }
    }

    fn play_owed(&mut self) -> Result<(), Vec<String>> {
        self.go_along();
        if let Some((song, patch)) = self.owed_song.take() {
            self.play_song(song, &patch);
        }
        if !std::mem::take(&mut self.owed) {
            return Ok(());
        }
        let played = self.rebuild();
        self.broken = played.is_err();
        played
    }

    /// A client that says no `go` does not hold the patch for good.
    fn end_old_holds(&mut self) {
        if !self.holding.is_empty() && self.held_since.elapsed() > HELD_AT_MOST {
            self.holding.clear();
            self.tell_unplayed();
        }
    }

    /// Play what is owed when no client waits to hear whether it does.
    fn tell_unplayed(&mut self) {
        for problem in self.play_owed().err().unwrap_or_default() {
            self.tell_all(&format!("problem {problem}"));
        }
    }

    /// Give the running patch the bytes it names, and say once for each
    /// blob whose bytes are not here, after the request that is being
    /// answered.
    fn restock(&mut self) {
        let named = crate::blobs::named(&self.patch);
        let mut lacking = std::collections::BTreeMap::new();
        // Bytes held in memory are given at once. Those in a file are read
        // and checked beside the engine (a photo or a sound can be hundreds
        // of megabytes) and given when they are: meanwhile the inputs that
        // name them are empty, and no job made from them is asked.
        for hash in self.stage.player.stock_held(&mut self.store) {
            if self.stocking.contains(&hash) || self.staging.iter().any(|(h, _)| *h == hash) {
                continue;
            }
            let lack = match self.unreadable.get(&hash) {
                Some(lack) => Err(lack.clone()),
                None => match self.store.locate(&hash) {
                    None => Err(crate::blobs::Lack::Missing),
                    // A small file is read at once (a millisecond or so), so
                    // that a node put in has its bytes from its first run.
                    Some((file, _)) if small_file(&file) => self.store.get(&hash).map(|blob| {
                        self.stage.player.give(&hash, &blob);
                    }),
                    Some((file, _)) => {
                        if self.stocker.is_none() {
                            self.stocker = Stocker::start();
                        }
                        let asked = (self.stocker.as_ref()).is_some_and(|s| s.ask(hash, file));
                        if asked {
                            self.stocking.insert(hash);
                            continue;
                        }
                        self.store.get(&hash).map(|blob| {
                            self.stage.player.give(&hash, &blob);
                        })
                    }
                },
            };
            if let Err(lack) = lack {
                let line =
                    crate::blobs::say_lack(&self.path, &self.store, &hash, named.get(&hash), &lack);
                lacking.insert(hash, line);
            }
        }
        // What the song plays and is not here is missing in the same way.
        for hash in self.stage.player.sandbox.timeline.sounds_wanted() {
            if !lacking.contains_key(&hash) && self.store.locate(&hash).is_none() {
                let lack = crate::blobs::Lack::Missing;
                let line = crate::blobs::say_lack(&self.path, &self.store, &hash, None, &lack);
                lacking.insert(hash, line);
            }
        }
        let new: Vec<String> = lacking
            .keys()
            .filter(|hash| !self.lacking.contains_key(*hash))
            .map(|hash| format!("missing {}", crate::blobs::describe(hash, named.get(hash))))
            .collect();
        // Bytes a client said it sends for the library (`keep`) are named by
        // nothing, and keep coming whatever the edit was.
        let keeping = &self.keeping;
        self.arriving
            .retain(|key, _| lacking.contains_key(&key.1) || keeping.contains(key));
        self.lacking = lacking;
        self.unsaid.extend(new);
    }

    /// Keep the state a plugin node has now as a blob beside the patch, and
    /// set the node's `state` to it with an op, which can be undone and is
    /// merged like any other.
    fn save_plugin(&mut self, node: &str) -> Result<Vec<String>, Vec<String>> {
        // What was named in the file a moment ago counts.
        let turn = |service: &mut Service| {
            let turn = crate::turn(&service.path)
                .map_err(|e| vec![format!("{}: {e}", service.path.display())])?;
            service.catch_up("the state was not kept")?;
            Ok::<_, Vec<String>>(turn)
        };
        drop(turn(self)?);
        // What it holds before it was given what the patch names is not to
        // take that one's place.
        if self.stage.player.sandbox.plugins.instance(node).is_some() {
            let why = match self.stands(node) {
                Stands::Has => None,
                Stands::Waits => Some("is still taking its state: ask again"),
                Stands::Without if self.unkept.is_pick(node) => None,
                Stands::Without => Some(
                    "plays without the state the patch names for it, which stays: \
                     `unset` that first to keep what the plugin holds now",
                ),
            };
            if let Some(why) = why {
                return Err(vec![format!("node '{node}' {why}")]);
            }
        }
        let given = self.given(node);
        let bytes = self
            .stage
            .player
            .sandbox
            .plugins
            .save(node)
            .map_err(|e| vec![e])?;
        // One turn for the bytes and the op that names them, so that a
        // `blob gc` between the two cannot take the bytes away.
        let _turn = turn(self)?;
        if self.given(node) != given {
            return Err(vec![format!(
                "node '{node}' was given another state meanwhile: ask again"
            )]);
        }
        let hash = self.store.put(&bytes).map_err(|e| vec![e])?;
        let constant = Const::Blob {
            hash,
            name: format!("{node}.state"),
        };
        // Said before the op: the sound goes on while the patch is written,
        // and the plugin is not given back what it holds.
        let held = self.store.held(&hash);
        let plugins = &mut self.stage.player.sandbox.plugins;
        if let (Some(instance), Some(state)) = (plugins.instance(node), held) {
            plugins.holds(node, instance, state);
        }
        self.ops_in_turn(&[format!("set {node}.state {constant}")])
    }

    /// Give the running patch the bytes read beside the engine since. Bytes
    /// that turned out damaged are said as lacking, as before.
    fn take_stocked(&mut self) {
        let Some(stocker) = &self.stocker else {
            return;
        };
        let read = stocker.answers();
        if read.is_empty() {
            return;
        }
        let live_sound = self.stage.sound.is_some();
        self.stage.leave();
        for (hash, blob) in read {
            self.stocking.remove(&hash);
            match blob {
                Ok(blob) => {
                    self.store.remember(hash, blob.clone());
                    if live_sound && blob.len() > oj_core::abi::PIECE {
                        self.staging.push_back((hash, blob));
                    } else {
                        self.stage.player.give(&hash, &blob);
                        self.stage.leave();
                    }
                }
                Err(lack) => {
                    self.unreadable.insert(hash, lack);
                }
            }
        }
        self.restock();
        self.tell_unsaid();
    }

    /// Stage one bounded chunk of any newly arrived blob onto WASM shelves and
    /// fault a bounded slice of newly grown WASM state pages, then release the
    /// stage so the audio thread never waits long or takes page faults.
    fn warm_step(&mut self) {
        const CHUNK: usize = 128 << 10;
        if let Some((hash, blob)) = self.staging.front().cloned() {
            let done = self.stage.player.stage_blob(&hash, &blob, CHUNK);
            if done {
                self.staging.pop_front();
                self.stage.player.give(&hash, &blob);
            }
            self.stage.leave();
            return;
        }
        if self.warming {
            if self.stage.player.warm_audio(CHUNK) {
                self.warming = false;
            }
            self.stage.leave();
        }
    }

    /// Say what is missing when no request is being answered.
    fn tell_unsaid(&mut self) {
        for line in std::mem::take(&mut self.unsaid) {
            self.tell_all(&line);
        }
    }

    /// `missing` lines for every blob whose bytes are not here.
    fn missing(&self) -> Vec<String> {
        let named = crate::blobs::named(&self.patch);
        let lines = self
            .lacking
            .keys()
            .map(|hash| format!("missing {}", crate::blobs::describe(hash, named.get(hash))));
        lines.collect()
    }

    /// A `stored` line for each blob the patch or its song names, wherever
    /// its bytes lie, and for each file in the patch's own folder: the
    /// library of the project. The shared folder's other files are not
    /// listed: they are other projects' bytes.
    fn blobs(&self) -> Vec<String> {
        let mut named = crate::blobs::named(&self.patch);
        let text = self
            .song_text
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let file = crate::timeline::file(&self.path).display().to_string();
        if let Ok(song) = oj_timeline::song::read(&file, &text) {
            for (hash, of) in crate::blobs::named(&song) {
                // A song's sound is read by the song, not by an input.
                named.entry(hash).or_default().names.extend(of.names);
            }
        }
        let mut all: std::collections::BTreeSet<[u8; 32]> = named.keys().copied().collect();
        all.extend(crate::blobs::listed(&self.store.own));
        let lines = all.into_iter().map(|hash| {
            let (size, lies) = match self.store.locate(&hash) {
                Some((file, lies)) => {
                    let size = std::fs::metadata(&file).map_or(0, |m| m.len());
                    (size, lies.word())
                }
                None => (0, "missing"),
            };
            let of = named.get(&hash);
            let name = of
                .and_then(|n| n.names.iter().next())
                .cloned()
                .unwrap_or_default();
            let readers = of.map_or_else(String::new, |n| n.ports.join(","));
            let readers = if readers.is_empty() {
                "-".to_string()
            } else {
                readers
            };
            let hex = crate::hash::hex(&hash);
            format!("stored {hex} {size} {lies} {} {readers}", Const::Text(name))
        });
        lines.collect()
    }

    /// A `keep` request: the client will send the bytes of `hash` with
    /// `blob` lines to be kept beside the patch though no input names them.
    /// Bytes that are beside it already are not sent again.
    /// A large file that lies there is read beside the engine, and the client
    /// answered then: None.
    fn keep(
        &mut self,
        client: u64,
        hex: &str,
        size: &str,
    ) -> Result<Option<Vec<String>>, Vec<String>> {
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        let size = size
            .parse::<usize>()
            .map_err(|_| vec!["the size is a whole number".to_string()])?;
        if size > oj_core::abi::MAX_BLOB {
            return Err(vec![format!(
                "{size} bytes is more than a blob may hold ({} bytes)",
                oj_core::abi::MAX_BLOB
            )]);
        }
        let file = self.store.own.join(hex);
        let lies = std::fs::metadata(&file).is_ok_and(|was| was.len() == size as u64);
        if lies && size as u64 > READ_IN_PLACE {
            let there = Fetched::File(file.clone());
            let asked = self.wait_for_bytes(client, hex, hash, there, size, Asked::There);
            if asked.is_ok() {
                // Its bytes are taken from here on, should they not be whole.
                self.keeping.insert((client, hash));
                return Ok(None);
            }
        }
        if lies && crate::blobs::read_checked(&file, &hash).is_ok() {
            return Ok(Some(vec![format!("kept {hex}")]));
        }
        self.keeping.insert((client, hash));
        Ok(Some(vec![format!("keeping {hex}")]))
    }

    /// `workflow add <hash> [<name>]`: the ComfyUI workflow whose bytes a
    /// client kept beside the patch (`keep`, then `blob` pieces) becomes a
    /// kind in the kinds folder beside the patch ([`crate::comfy::add`]). It
    /// is read on a thread of its own, as ComfyUI is asked what it has; its
    /// client is answered then ([`Core::workflow_added`]).
    ///
    /// Only bytes are taken, never a path. Nothing is sent or pressed.
    fn add_workflow(&mut self, client: u64, hex: &str, name: &str) -> Result<(), Vec<String>> {
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        let file = self.store.own.join(hex);
        let kinds = self.own_kinds()?;
        self.workflows_asked += 1;
        let (id, name, back) = (self.workflows_asked, name.to_string(), self.back.clone());
        std::thread::Builder::new()
            .name("oj workflow".into())
            .spawn(move || {
                crate::background::give_way();
                let bytes = std::fs::read(&file).ok();
                let bytes = bytes.filter(|b| crate::hash::of(b) == hash);
                let added = match bytes {
                    Some(bytes) => crate::comfy::add::add(&kinds, &name, &bytes),
                    None => Err("its bytes are not beside the patch: keep them first".into()),
                };
                let _ = back.send(Said::Workflow(client, id, added));
            })
            .map_err(|e| vec![format!("the workflow could not be read: {e}")])?;
        if let Some(found) = self.clients.get_mut(&client) {
            found.waiting.push_back(Waiting::now(Wait::Workflow(id)));
        }
        Ok(())
    }

    /// A workflow is a kind now. The kinds are read again before the answer,
    /// so a node of it added right after is taken. The person at this
    /// computer brought it, to their own ComfyUI: that is the yes a kind
    /// from somebody else's patch still asks for, and it runs when pressed.
    /// A picture it was read from is shown by its first node, not made again.
    fn workflow_added(&mut self, added: Result<crate::comfy::add::Added, String>) -> Vec<String> {
        let (id, made) = match added {
            Ok(added) => (added.kind, added.made),
            Err(why) => return refusal(vec![why]),
        };
        self.find_kinds();
        if let Err(why) = self.library.allow(&id) {
            self.tell_all(&format!("problem {why}"));
        }
        let problems = self.rebuild().err().unwrap_or_default();
        self.allowed = self.library.allowed_workers();
        self.allowed_at = Instant::now();
        self.tell_all("kinds changed comfyui");
        for problem in problems {
            self.tell_all(&format!("problem {problem}"));
        }
        if let Some(picture) = made {
            self.stage.player.sandbox.bring(&id, picture.into());
        }
        vec![format!("workflow {id}"), "ok".to_string()]
    }

    /// The bytes of a blob the patch names, of a render this engine made or
    /// of a result of the patch, as `blob` lines. A file beside the patch that it does not name
    /// is listed by `blobs` and given only to a client that asks for it as
    /// `kept`: the page's library, to hear it. A link to another computer asks
    /// without that word, so nobody there gets what the patch does not use.
    /// The shared folder's other files are never given.
    ///
    /// Only what is cheap is done here; the bytes are read, checked against
    /// their hash and written out as base64 on the fetching thread, since a
    /// file may be a quarter of a gigabyte and the engine keeps the sound
    /// going meanwhile. The answer is said when it is made, after the
    /// answers the client asked for before it, and what is said to the
    /// client meanwhile waits behind it.
    fn fetch(&mut self, client: u64, hex: &str, kept: bool) -> Result<(), Vec<String>> {
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        // What the running program names counts too: a node inside a kind
        // made of a patch may name it.
        let named = crate::blobs::named(&self.patch).contains_key(&hash)
            || self.stage.player.engine().stored().contains_key(&hash);
        let render = self.rendered.contains(&hash);
        let kept = kept && self.store.own.join(hex).is_file();
        if !named && !render && !kept && self.history.names(&hash) {
            let dir = crate::history::dir(&self.path);
            let cost = std::fs::metadata(dir.join(hex)).map_or(0, |m| m.len() as usize);
            if cost > FETCH_BYTES {
                return Err(vec![format!(
                    "the result {hex} is {cost} bytes, more than is fetched ({FETCH_BYTES} bytes)"
                )]);
            }
            let bytes = Fetched::Result(dir);
            return self.wait_for_bytes(client, hex, hash, bytes, cost, Asked::Bytes);
        }
        if !named && !render && !kept {
            return Err(vec![format!("the patch names no blob {hex}")]);
        }
        if render {
            let file = self.store.own.join(hex);
            let size = std::fs::metadata(&file).map_or(0, |m| m.len());
            if size > oj_core::abi::MAX_BLOB as u64 {
                return Err(vec![format!(
                    "the render {hex} is {size} bytes, more than is fetched ({} bytes): copy it from {}",
                    oj_core::abi::MAX_BLOB,
                    file.display()
                )]);
            }
        }
        let lacking = || vec![format!("the bytes of blob {hex} are not here either")];
        // Bytes a node holds already are not read again.
        let (bytes, cost) = match self.store.held(&hash) {
            Some(blob) => {
                let cost = blob.len();
                (Fetched::Read(blob), cost)
            }
            None => {
                let file = self.store.locate(&hash).ok_or_else(lacking)?.0;
                let cost = std::fs::metadata(&file).map_or(0, |m| m.len() as usize);
                (Fetched::File(file), cost)
            }
        };
        // A local file may be larger than a transfer, even when the
        // running patch already holds its bytes.
        if cost > FETCH_BYTES {
            return Err(vec![format!(
                "blob {hex} is {cost} bytes, more than is fetched ({FETCH_BYTES} bytes): copy the file locally"
            )]);
        }
        self.wait_for_bytes(client, hex, hash, bytes, cost, Asked::Bytes)
    }

    /// Have the fetching thread read the bytes of `hash` for `client`, and
    /// answer with them, with what the song says of them, or with their
    /// hash, as `asked`, when the answers it asked for before have been said.
    fn wait_for_bytes(
        &mut self,
        client: u64,
        hex: &str,
        hash: [u8; 32],
        bytes: Fetched,
        cost: usize,
        asked: Asked,
    ) -> Result<(), Vec<String>> {
        let found = self.clients.get(&client).ok_or_else(Vec::new)?;
        let fetching = found
            .waiting
            .iter()
            .filter(|w| matches!(w.what, Wait::Fetch(_)));
        if fetching.count() >= FETCHES {
            return Err(vec![format!(
                "{FETCHES} fetches wait for their answer already: ask again once they have it"
            )]);
        }
        let id = self.fetches + 1;
        // A hash holds the bytes the output has now until it is made.
        if let (Asked::Hash(port), Fetched::Read(blob)) = (&asked, &bytes)
            && !self.fetch_queue.hash(id, port, blob.clone())
        {
            return Err(vec![format!(
                    "the hashes asked for hold {} MiB that wait to be made: ask again once they are answered",
                    HASHING >> 20
                )]);
        }
        self.fetches = id;
        let wanted = Arc::new(std::sync::atomic::AtomicBool::new(true));
        if let Some(found) = self.clients.get_mut(&client) {
            found.waiting.push_back(Waiting {
                what: Wait::Fetch(id),
                wanted: Some(wanted.clone()),
                since: Instant::now(),
                answer: None,
                held: Vec::new(),
            });
        }
        self.fetch_queue.waiting.push_back(Fetch {
            client,
            id,
            hex: hex.to_string(),
            hash,
            bytes,
            asked,
            cost,
            wanted,
        });
        self.give_fetches();
        Ok(())
    }

    /// Take one piece of the bytes of a blob the patch names and lacks. The
    /// pieces come in order; once all are here they are checked against the
    /// hash, kept beside the patch and given to the inputs that name them.
    /// The answer to the last piece of a large blob comes later: None.
    fn take_piece(
        &mut self,
        client: u64,
        words: &[&str],
    ) -> Result<Option<Vec<String>>, Vec<String>> {
        use oj_core::abi::MAX_BLOB;
        let (hex, size, offset, text) = match words {
            [hex, size, offset] => (*hex, *size, *offset, ""),
            [hex, size, offset, text] => (*hex, *size, *offset, *text),
            _ => {
                return Err(vec![
                    "expected: blob <hash> <size> <offset> <base64>".to_string()
                ])
            }
        };
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        let (Ok(size), Ok(offset)) = (size.parse::<usize>(), offset.parse::<usize>()) else {
            return Err(vec!["the size and the offset are whole numbers".to_string()]);
        };
        let kept = self.keeping.contains(&(client, hash));
        if !self.lacking.contains_key(&hash) && !kept {
            // Only bytes the patch asks for, or a client said it will send
            // for the library, are taken.
            return Err(vec![format!("the patch does not lack blob {hex}")]);
        }
        if size > MAX_BLOB {
            return Err(vec![format!(
                "{size} bytes is more than a blob may hold ({MAX_BLOB} bytes)"
            )]);
        }
        let piece = oj_core::base64::decode(text)
            .ok_or_else(|| vec!["the piece is not base64".to_string()])?;
        let had = self.arriving.get(&(client, hash)).map_or(0, Vec::len);
        if offset != had || had + piece.len() > size || (piece.is_empty() && size > 0) {
            self.arriving.remove(&(client, hash));
            return Err(vec![format!(
                "blob {hex}: the piece at {offset} does not follow the {had} bytes that came, so they are let go"
            )]);
        }
        let bytes = self.arriving.entry((client, hash)).or_default();
        bytes.extend_from_slice(&piece);
        if bytes.len() < size {
            return Ok(Some(Vec::new()));
        }
        let bytes = self.arriving.remove(&(client, hash)).unwrap_or_default();
        self.keeping.remove(&(client, hash));
        self.sent += 1;
        let sent = Sent {
            client,
            id: self.sent,
            hash,
            bytes,
            own: self.store.own.clone(),
            named: self.lacking.contains_key(&hash),
        };
        // A song takes half a second to check and to write down: done beside
        // the engine, so that nothing anyone else asks waits for it.
        let Some(sent) = self.keep_beside(sent) else {
            return Ok(None);
        };
        let blob = sent.keep().made.map_err(|why| vec![why])?;
        Ok(Some(self.kept(client, hash, blob).into_iter().collect()))
    }

    /// Have large bytes kept by a thread of its own, started with the first:
    /// their client is answered then. Given back when they are to be kept
    /// here: they are small, or as many wait already as a blob may hold.
    fn keep_beside(&mut self, sent: Sent) -> Option<Sent> {
        let size = sent.bytes.len();
        let room = self.sent_bytes == 0 || self.sent_bytes + size <= oj_core::abi::MAX_BLOB;
        if size as u64 <= READ_IN_PLACE || !room {
            return Some(sent);
        }
        if self.sent_keeper.is_none() {
            let (to, from) = mpsc::channel::<Sent>();
            let back = self.back.clone();
            let thread = std::thread::Builder::new()
                .name("oj keep".into())
                .spawn(move || {
                    crate::background::give_way();
                    for sent in from {
                        // Kept also when nobody hears of it any more.
                        let _ = back.send(Said::Kept(sent.keep()));
                    }
                });
            self.sent_keeper = thread.ok().map(|thread| (to, thread));
        }
        let (client, id) = (sent.client, sent.id);
        let given = match &self.sent_keeper {
            Some((to, _)) => to.send(sent).map_err(|mpsc::SendError(sent)| sent),
            None => Err(sent),
        };
        if let Err(sent) = given {
            return Some(sent);
        }
        self.sent_bytes += size;
        if let Some(found) = self.clients.get_mut(&client) {
            found.waiting.push_back(Waiting::now(Wait::Keep(id)));
        }
        None
    }

    /// Bytes `client` sent are beside the patch: they are given to the inputs
    /// that name them, or are one more in the library, which everyone else is
    /// told here and `client` is to be told with the line returned.
    fn kept(&mut self, client: u64, hash: [u8; 32], blob: Option<oj_core::Blob>) -> Option<String> {
        if !self.lacking.contains_key(&hash) {
            let line = format!("kept {}", crate::hash::hex(&hash));
            self.tell_all_but(Some(client), &Message::one(line.clone()));
            return Some(line);
        }
        if let Some(blob) = blob {
            self.store.remember(hash, blob);
        }
        self.restock();
        // The song may play it.
        self.sounds_due = true;
        None
    }

    /// Take over the patch file as something else wrote it.
    fn reload(&mut self, text: &str) -> Result<(), Vec<String>> {
        let name = self.path.display().to_string();
        let patch = crate::read_patch(&self.path, text, &self.specs)?;
        let before = std::mem::replace(&mut self.patch, patch);
        self.rebuild().map_err(|mut problems| {
            self.patch = before;
            problems.push(format!(
                "{name} is not in use: the engine keeps running the patch as it was"
            ));
            problems
        })
    }

    /// The answer to `audio`: the device and what it played, with whether
    /// the patch is in use; then the input's line, when it hears one.
    fn audio_lines(&self) -> Vec<String> {
        let mut lines = vec![self.audio_line()];
        lines.extend(self.stage.input.as_ref().map(crate::input::Input::describe));
        lines.extend(self.stage.sides.describe());
        lines
    }

    /// The device's line: what [`Sound::describe`] says, or `audio off`
    /// when it plays on none, then whether the patch is in use now:
    /// `sounding=yes` when sound above -80 dB reached the card in the last
    /// two seconds (never without one), `recording=<n>` takes being
    /// recorded and `rolling=<n>` transports playing or counting in, which
    /// a patch does with no card as well. `first=yes` says that the thread
    /// that makes the sound is run ahead of other programs
    /// ([`oj_wire::first`]).
    fn audio_line(&self) -> String {
        let said = match &self.stage.sound {
            Some(sound) => format!(
                "{} {}{}{}",
                sound.describe(),
                self.losses.describe(),
                self.timers.describe(),
                (self.left.as_ref().filter(|left| left.is_there()))
                    .map_or(String::new(), |left| format!(" back={:?}", left.card())),
            ),
            None => "audio off".to_string(),
        };
        format!(
            "{said} sounding={} recording={} rolling={} first={}",
            if self.stage.sounding() { "yes" } else { "no" },
            self.stage.player.sandbox.recorders.recording(),
            self.stage.rolling(),
            if self.stage.first { "yes" } else { "no" },
        )
    }

    /// Answer `devices` for a client: the sound outputs and inputs of the
    /// computer, listed on a thread of their own, since asking a sound
    /// system can take longer than the ring holds. What the client asks
    /// meanwhile is heard at once, and what is said to it waits for the
    /// answer, so that answers keep their order; for
    /// [`LISTING_PATIENCE`] at most.
    fn list_devices(&mut self, client: u64) {
        let Some(found) = self.clients.get_mut(&client) else {
            return;
        };
        let listing = |w: &Waiting| w.answer.is_none() && matches!(w.what, Wait::Devices(_));
        if found.waiting.iter().any(listing) {
            self.tell(client, "why the devices are being listed for it already");
            self.tell(client, "refused");
            return;
        }
        // A listing under way is shared: no second thread asks the sound
        // system while the first has not been answered.
        let id = self.discovering.unwrap_or(self.listings + 1);
        found.waiting.push_back(Waiting::now(Wait::Devices(id)));
        if let Err(e) = self.discover() {
            self.end_listing(client, Err(e));
        }
    }

    /// Have the devices of the computer listed on a thread of their own,
    /// unless they are being listed already; [`Said::Listed`] brings them.
    fn discover(&mut self) -> Result<(), String> {
        if self.discovering.is_some() {
            return Ok(());
        }
        let id = self.listings + 1;
        self.listings = id;
        let back = self.back.clone();
        let listed = std::thread::Builder::new()
            .name("oj devices".into())
            .spawn(move || {
                crate::sound::wait_as_tests_ask();
                let listed = (crate::sound::outputs(), crate::input::inputs());
                let _ = back.send(Said::Listed(id, Ok(listed)));
            });
        listed.map_err(|e| e.to_string())?;
        self.discovering = Some(id);
        Ok(())
    }

    /// Hear `audio route <node> <device>`. A name the engine has not listed
    /// is looked for first, as after a start nobody may have asked for the
    /// devices yet, and one plugged in since is not among the last ones. The
    /// client hears the answer then, and None is given here.
    fn ask_route(
        &mut self,
        client: u64,
        node: &str,
        device: &str,
    ) -> Option<Result<Vec<String>, Vec<String>>> {
        let name = crate::sound::unquote(device);
        let known = device.is_empty() || self.listed_outputs.contains(&name);
        if known || self.stage.sound.is_none() || !self.has_output(node) {
            return Some(self.route(node, device));
        }
        if let Err(e) = self.discover() {
            return Some(Err(vec![format!("the devices could not be listed: {e}")]));
        }
        self.routes_waited += 1;
        let id = self.routes_waited;
        let found = self.clients.get_mut(&client)?;
        found.waiting.push_back(Waiting::now(Wait::Route(id)));
        self.routes_asked.push(RouteAsked {
            client,
            id,
            node: node.to_string(),
            device: device.to_string(),
        });
        None
    }

    /// Answer a route that waited for the devices, now that they are listed
    /// or could not be, unless nobody waits for it any more.
    fn route_asked(&mut self, asked: &RouteAsked, unlisted: Option<&str>) {
        let wait = Wait::Route(asked.id);
        let open = self
            .clients
            .get(&asked.client)
            .is_some_and(|c| (c.waiting.iter()).any(|w| w.answer.is_none() && w.what == wait));
        if !open {
            return;
        }
        let done = match unlisted {
            Some(why) => Err(vec![format!("the devices could not be listed: {why}")]),
            None => self.route(&asked.node, &asked.device),
        };
        let lines = match done {
            Ok(mut lines) => {
                lines.push("ok".to_string());
                lines
            }
            Err(reasons) => refusal(reasons),
        };
        self.answer_wait(asked.client, |w| *w == wait, lines);
    }

    /// Tell the side devices where the main output plays, at what rate,
    /// latency and period, and route the patch's `audio.out` nodes to the
    /// buses of the side devices that are open. Cheap when nothing changed.
    fn follow_main(&mut self) {
        // Borrowed, not made: this runs each turn while a node is routed.
        let stage = &mut *self.stage;
        let main = stage.sound.as_ref().map(|sound| {
            let name = sound.device();
            // A stand-in keeps the place of the device it names.
            name.strip_suffix(" (away)").unwrap_or(name)
        });
        let (latency_ms, plays) = match &stage.sound {
            Some(sound) => (sound.settings().latency_ms, sound.format()),
            None => (
                sound::LATENCY_MS,
                sound::Format::new(stage.rate, 2, sound::LATENCY_MS),
            ),
        };
        (stage.sides).follow_main(main, stage.rate, latency_ms, plays);
        if stage.sides.take_placed() {
            let (routes, buses) = stage.sides.buses();
            stage.player.sandbox.route(routes, buses);
        }
    }

    /// Whether a node plays on a sound device: a speaker, or the headphones.
    fn has_output(&self, node: &str) -> bool {
        matches!(
            self.kind_of(node),
            Some("audio.out" | crate::sandbox::CUE_KIND)
        )
    }

    /// Play the `audio.out` node `node` on a sound device of its own, named
    /// as the last listing of the devices named it, or with no device back on
    /// the main output. Only on this computer: it is written down beside
    /// the live nodes, never in the patch, and a linked page cannot ask it.
    fn route(&mut self, node: &str, device: &str) -> Result<Vec<String>, Vec<String>> {
        if self.stage.sound.is_none() {
            return Err(vec![
                "nothing is played: serve the patch with --play or --device to choose where"
                    .to_string(),
            ]);
        }
        if !self.has_output(node) {
            return Err(vec![format!(
                "{node} is not an audio.out node of the patch, nor an audio.cue"
            )]);
        }
        let device = (!device.is_empty()).then(|| crate::sound::unquote(device));
        if let Some(device) = &device {
            // Only a device as the engine listed it, whole: never a part of
            // a name, nor a path to something else.
            if !self.listed_outputs.iter().any(|listed| listed == device) {
                return Err(vec![format!(
                    "{device:?} is not an output the engine listed: name one as devices lists it"
                )]);
            }
        }
        // Where the main output plays now, as nothing follows it in turn
        // while no node is routed.
        self.follow_main();
        let changed = self.stage.sides.set(node, device);
        if changed {
            self.follow_main();
        }
        // Written down each time it is asked, also when it is as it was: a
        // write that failed is made again when the route is asked again.
        let routes: Vec<(String, String)> = (self.stage.sides.routes().iter())
            .map(|(node, device)| (node.clone(), device.clone()))
            .collect();
        if self.routes_writes.is_none() {
            match routes_writer(self.back.clone()) {
                Ok(writer) => self.routes_writes = Some(writer),
                Err(e) => self.tell_all(&format!("problem the routes could not be kept: {e}")),
            }
        }
        if let Some((writes, _)) = &self.routes_writes {
            let _ = writes.send((self.path.clone(), routes));
        }
        if changed {
            self.tell_all("audio changed");
        }
        Ok(self.audio_lines())
    }

    /// Move the patch to another sound device, input, rate or latency while
    /// it runs: `what` is `device`, `input`, `rate` or `latency`, and
    /// `value` what it becomes. The new device is opened before the old one
    /// is let go, so one that cannot be opened changes nothing; the old
    /// card fades out and plays what it holds, the new one starts with a
    /// full ring and fades in. A new device that opens and then does not
    /// start gives way to the old one again. The patch, its values, its
    /// nodes' state, its notes and its clients are kept throughout. The
    /// answer is the `audio` lines, and every client hears `audio changed`.
    fn change_audio(&mut self, what: &str, value: &str) -> Result<Vec<String>, Vec<String>> {
        self.undisturbed(|service| service.change_sound(what, value))
    }

    fn change_sound(&mut self, what: &str, value: &str) -> Result<Vec<String>, Vec<String>> {
        if what == "input" {
            let name = crate::sound::unquote(value);
            let latency_ms = match (&self.stage.sound, &self.stage.input) {
                (Some(sound), _) => sound.settings().latency_ms,
                (None, Some(input)) => input.settings().latency_ms,
                (None, None) => crate::sound::LATENCY_MS,
            };
            let wanted = (name != "off").then(|| crate::input::Settings {
                device: (name != "default").then_some(name),
                file: None,
                latency_ms,
            });
            return self.change_input(wanted);
        }
        let Some(sound) = &self.stage.sound else {
            return Err(vec![
                "nothing is played: serve the patch with --play or --device to choose where"
                    .to_string(),
            ]);
        };
        let mut settings = sound.settings().clone();
        // What `--capture` kept is written when the null device is let go;
        // a device chosen later keeps nothing.
        settings.capture = None;
        settings.muted = sound.muted();
        let mut asked_rate = None;
        match what {
            "device" => {
                let name = crate::sound::unquote(value);
                settings.device = (name != "default").then_some(name);
            }
            "rate" => {
                let rate: u32 = value
                    .parse()
                    .ok()
                    .filter(|r| (crate::sound::MIN_RATE..=crate::sound::MAX_RATE).contains(r))
                    .ok_or_else(|| {
                        vec![format!(
                            "audio rate takes a sample rate of {} to {} Hz, not '{value}'",
                            crate::sound::MIN_RATE,
                            crate::sound::MAX_RATE
                        )]
                    })?;
                asked_rate = Some(rate);
            }
            _ => {
                let ms: f32 = value
                    .trim_end_matches("ms")
                    .parse()
                    .ok()
                    .filter(|ms: &f32| ms.is_finite())
                    .ok_or_else(|| {
                        vec![format!("audio latency takes milliseconds, not '{value}'")]
                    })?;
                settings.latency_ms = ms;
            }
        }
        if what == "latency" && sound.standing_in() {
            // It is for the device that is looked for.
            let range = crate::sound::LATENCY_RANGE;
            if !(range.0..=range.1).contains(&settings.latency_ms) {
                return Err(vec![format!(
                    "a latency is {} to {} milliseconds, not {}",
                    range.0, range.1, settings.latency_ms
                )]);
            }
            let sound = self
                .stage
                .sound
                .as_mut()
                .expect("there is one, as seen above");
            sound.set_latency(settings.latency_ms);
            return Ok(self.audio_lines());
        }
        let rate = self.stage.rate;
        // The rate stays what it is unless it is asked for; a device that
        // cannot play at it is opened at its own rate instead, unless the
        // rate is what was asked for.
        settings.rate = Some(asked_rate.unwrap_or(rate));
        // While nothing is heard the device is tried first, off this thread:
        // the sound system may be what is stuck.
        // So is a card somebody goes back to: it was gone a moment ago, and
        // may be listed and not play.
        let returns = what == "device"
            && (self.left.as_ref())
                .is_some_and(|left| settings.device.as_deref() == Some(left.card()));
        let open = match sound.standing_in() || returns {
            true => crate::sound::open_tried,
            false => crate::sound::open,
        };
        let level = sound.volume();
        // A card played directly holds a turn more or less, and plays on.
        let playing = self.stage.sound.as_mut();
        if what == "latency" && playing.is_some_and(|sound| sound.hold(settings.latency_ms)) {
            if let Some(input) = &mut self.stage.input {
                input.set_latency(settings.latency_ms);
            }
            self.follow_main();
            self.tell_all("audio changed");
            return Ok(self.audio_lines());
        }
        // The old card plays on while the new one is opened.
        self.stage.leave();
        let sink = match open(&settings, rate) {
            Ok(sink) => sink,
            Err(e) if asked_rate.is_none() && what == "device" => {
                let mut own = settings.clone();
                own.rate = None;
                let sink = open(&own, rate).map_err(|_| vec![e])?;
                settings = own;
                sink
            }
            Err(e) => return Err(vec![e]),
        };
        let format = sink.format();
        let rate_changes = format.rate != rate;
        // No block of the patch runs from here until it plays on the new
        // card: what was asked of it meanwhile, a take or a transport to
        // start, is heard at the rate it then runs at.
        if rate_changes {
            self.may_change_rate(format.rate)?;
            // The plugins start anew at a new rate, with what the patch says.
            let late = self.finish_states(Instant::now() + RATE_STATES_PATIENCE);
            if !late.is_empty() {
                return Err(vec![format!(
                    "the rate stays: the plugin of {} is still saying what it holds, which a new rate would lose. Try again in a moment",
                    late.join(", ")
                )]);
            }
        }
        // Only a rate that was asked for is kept for the next time the
        // device is lost and opened again: else it is the patch's.
        settings.rate = asked_rate.or(Some(format.rate));
        let steady = settings.device.as_deref() == Some(crate::sound::NULL);
        let latency_ms = settings.latency_ms;
        // At a new rate the input is opened again, and started, before
        // anything is let go; at the same rate it is kept, with what it
        // has read, a file's place in it too.
        let new_input = match (&self.stage.input, rate_changes) {
            // The card's own comes with the card.
            (Some(input), true) if !input.of_card() => {
                let mut wanted = input.settings().clone();
                wanted.latency_ms = latency_ms;
                let opened = crate::input::Input::open(&wanted, format.rate, format.period)
                    .and_then(|mut opened| {
                        opened.one_clock(steady)?;
                        opened.start()?;
                        Ok(opened)
                    });
                Some(opened.map_err(|e| vec![e])?)
            }
            _ => None,
        };
        let sound = self
            .stage
            .sound
            .as_mut()
            .expect("there is a card, as checked above");
        // The old card fades out at once and is halted, not let go: the new
        // one starts before the patch moves to it, so a card that does not
        // start leaves the patch, its plugins, its input and the old card
        // as they were, a capture it keeps too. The old card plays on.
        let halted = sound.halt();
        let mut old = sound.replace(sink, settings);
        let place = place_of(sound);
        let level = self.levels.on_moving(&place, level);
        sound.begin_at(level);
        let before = sound.counts();
        if let Err(why) = sound.start() {
            if let Some(mut opened) = new_input {
                let _ = opened.stop();
            }
            let back = self.play_on(old, halted);
            self.tell_all("audio changed");
            return Err(vec![why, back]);
        }
        if rate_changes {
            self.stage.rate = format.rate;
            // The patch before cannot ring on at another rate.
            if let Some(tail) = self.stage.tail.take() {
                tail.end();
            }
            self.stage.player.set_sample_rate(format.rate);
            self.stage.player.sandbox.recorders.set_rate(format.rate);
            self.stage.player.sandbox.pasts.serve(format.rate);
        }
        match new_input {
            Some(opened) => {
                if let Some(mut was) = self.stage.input.replace(opened) {
                    let _ = was.stop();
                }
            }
            None => {
                if let Some(input) = &mut self.stage.input {
                    input.follow_output(format.period, steady, latency_ms);
                }
            }
        }
        // The routes follow the new card before its ring is filled: a node
        // routed to the old one, heard in its mix, goes to a side device of
        // its own now, and is not heard on the new card for one ring.
        if self.stage.sides.in_use() {
            self.follow_main();
        }
        self.fill_started(before);
        self.hear_card();
        // Only now is the old card done with: its capture is written. The new
        // one plays meanwhile.
        self.stage.leave();
        self.levels.moved(place, level);
        if self.watch.is_none() && !steady {
            self.watch = Some(Watch::start());
        }
        let let_go = halted.and_then(|()| old.sink.stop());
        self.say_capture(let_go);
        self.tell_all("audio changed");
        Ok(self.audio_lines())
    }

    /// Move the patch to the rate of a device that was looked for and is
    /// there, when it plays at another one only.
    fn follow_rate(&mut self) -> Option<String> {
        let sound = self.stage.sound.as_mut()?;
        if !sound.take_other_rate() {
            return None;
        }
        let device = sound.settings().device.clone();
        let device = device.unwrap_or_else(|| "default".to_string());
        // What keeps it from moving, a take or a transport under way, was
        // said when the device was lost: it is tried again in a second.
        self.change_audio("device", &device).ok()?;
        let sound = self.stage.sound.as_ref()?;
        let rate = sound.format().rate;
        Some(format!(
            "problem it plays on {} at {rate} Hz now",
            sound.name()
        ))
    }

    /// Look for the device chosen for this service every two seconds, off
    /// the engine's thread: asking the sound system takes a while, and
    /// another device plays meanwhile.
    fn look_for(&mut self, chosen: Arc<sound::Settings>) {
        let looked = Arc::downgrade(&chosen);
        self.chosen = Some(chosen);
        let back = self.back.clone();
        let started = std::thread::Builder::new()
            .name("oj look for device".into())
            .spawn(move || {
                crate::background::give_way();
                loop {
                    std::thread::sleep(LOOK_EVERY);
                    let Some(wanted) = looked.upgrade() else {
                        return;
                    };
                    if sound::open(&wanted, sound::RATE).is_ok() {
                        let _ = back.send(Said::Back(looked));
                        return;
                    }
                }
            });
        if started.is_err() {
            self.chosen = None;
        }
    }

    /// Count a card that went away and is back, as the sound itself or
    /// PipeWire says. True when one did.
    fn follow_losses(&mut self) -> bool {
        // A card opened by its name is taken from PipeWire, which then has
        // it no more though it plays: only the sound itself knows.
        let sound = self.stage.sound.as_ref();
        let named = sound
            .and_then(|sound| sound.settings().device.as_deref())
            .is_some_and(|device| device != "default");
        let heard = self
            .watch
            .as_mut()
            .is_some_and(|watch| watch.tell(&mut self.losses, !named));
        let lost = sound.and_then(Sound::lost);
        if named && lost.is_none() {
            // One chosen while the default was away.
            self.losses.back();
        }
        if lost.is_some() == self.card_away {
            return heard;
        }
        self.card_away = lost.is_some();
        match lost {
            Some(card) => self.losses.lost(card),
            None => self.losses.back(),
        }
        true
    }

    /// Follow how loud the patch is heard, with the system's volume where
    /// that comes on top. True when it is to play at another level.
    fn follow_level(&mut self) -> bool {
        let levels = &mut self.levels;
        if self.stage.sides.in_use() {
            let gain = |device: &str| crate::card_level::linear(levels.of_card(device));
            self.stage.sides.turn(gain);
        }
        let Some(sound) = &mut self.stage.sound else {
            return false;
        };
        if sound.standing_in() {
            // It was as loud as it was before it went.
            return false;
        }
        let system = self.watch.as_ref().and_then(Watch::volume);
        let level = levels.follow(sound.volume(), system, sound.sounding());
        if let Some(level) = level {
            sound.set_volume(level);
        }
        level.is_some()
    }

    /// Play this loud on this card from now on, for `audio level`.
    fn set_level(&mut self, asked: &str) -> Result<Vec<String>, Vec<String>> {
        let level = (asked.parse().ok())
            .filter(|level: &f32| (0.0..=1.0).contains(level))
            .ok_or_else(|| {
                vec![format!(
                    "audio level takes a number from 0 to 1, not '{asked}'"
                )]
            })?;
        let Some(sound) = &mut self.stage.sound else {
            return Err(vec![
                "nothing is played: serve the patch with --play or --device".to_string(),
            ]);
        };
        let was = sound.volume();
        sound.set_volume(level);
        self.stage.leave();
        self.levels.chosen(was, level);
        if was != level {
            self.tell_all("audio changed");
        }
        Ok(self.audio_lines())
    }

    /// The card chosen by its name that is away now, or was at the start.
    fn card_missed(&self) -> Option<String> {
        let named = |device: &Option<String>| device.as_deref().is_some_and(|d| d != "default");
        let sound = self.stage.sound.as_ref();
        let lost = sound.filter(|sound| named(&sound.settings().device));
        let lost = lost.and_then(Sound::lost).map(str::to_string);
        lost.or_else(|| self.chosen.as_ref()?.device.clone())
    }

    /// Somebody chose another device. A card that was `away` then is looked
    /// for from now on, as is one they left before that is still away; none
    /// is that they play on now.
    fn leave_card(&mut self, away: Option<String>) {
        let sound = self.stage.sound.as_ref();
        let plays = sound.map(Sound::name).unwrap_or_default();
        // Starting a thread is nothing the sound waits for.
        self.stage.leave();
        let other = |card: &str| sound::pair(card).0 != sound::pair(&plays).0;
        let before = self.left.take();
        self.left = match away {
            Some(card) => Some(card).filter(|c| other(c)).and_then(Left::look_for),
            None => before.filter(|left| !left.is_there() && other(left.card())),
        };
    }

    /// The device chosen for this service is there: play on it. When it
    /// cannot be now, a take is being recorded at another rate, it is
    /// looked for again.
    fn chosen_back(&mut self, looked: &Weak<sound::Settings>) {
        let Some(chosen) = looked.upgrade() else {
            return;
        };
        let device = chosen.device.clone().unwrap_or_default();
        if let Err(why) = self.change_audio("device", &device) {
            // One that did not start faded out what plays: not again.
            return match why.len() {
                1 => self.look_for(chosen),
                _ => self.chosen = None,
            };
        }
        self.chosen = None;
        self.gave_way.retain(|line| !line.starts_with(GAVE_WAY));
        self.tell_all(&format!("problem it plays on {device} now"));
    }

    /// The first sound card is there: what was said of there being none is
    /// not said any more, and the input that was asked for comes with it.
    fn first_card(&mut self) -> Option<String> {
        self.nowhere = false;
        self.gave_way.retain(|line| line != NO_CARD);
        let sound = self.stage.sound.as_ref()?;
        let (period, latency) = (sound.format().period, sound.settings().latency_ms);
        if let Some(input) = &mut self.stage.input {
            input.follow_output(period, false, latency);
        }
        let wanted = self.late_input.take()?;
        let why = self.change_input(Some(wanted)).err()?.join("; ");
        Some(format!(
            "problem the sound input: {why}: the patch hears no input"
        ))
    }

    /// Fill the ring of a card that was started before it was, and forget
    /// the silence it played meanwhile: `before` is what it had counted.
    fn fill_started(&mut self, before: [u64; 4]) {
        self.stage.fill();
        if let Some(sound) = &mut self.stage.sound {
            sound.restore_counts(before);
        }
    }

    /// Say what letting a card go could not do: write its capture.
    fn say_capture(&mut self, let_go: Result<(), String>) {
        if let Err(e) = let_go {
            self.tell_all(&format!("problem the sound device: {e}"));
        }
    }

    /// Whether an input is the other side of the card the patch plays on,
    /// which the engine then reads itself.
    fn is_own(&mut self, wanted: &crate::input::Settings) -> bool {
        let sound = self.stage.sound.as_mut();
        wanted.file.is_none()
            && sound.is_some_and(|sound| sound.hears(wanted.device.as_deref()).is_some())
    }

    /// The patch moved to another card: an input that is the card's own is
    /// heard with it from now on, and one of the card before is opened as any
    /// other.
    fn hear_card(&mut self) {
        let Some(input) = &self.stage.input else {
            return;
        };
        let (was, wanted) = (input.of_card(), input.settings().clone());
        if !was && !self.is_own(&wanted) {
            return;
        }
        if let Err(why) = self.change_input(Some(wanted)) {
            let why = why.join("; ");
            self.tell_all(&format!("problem the sound input: {why}"));
        }
    }

    /// Hear another sound input, or none, while the patch runs: it is
    /// opened at the patch's rate before the input that was is let go, so
    /// one that cannot be opened changes nothing. The card plays on.
    fn change_input(
        &mut self,
        wanted: Option<crate::input::Settings>,
    ) -> Result<Vec<String>, Vec<String>> {
        self.undisturbed(|service| service.hear_from(wanted))
    }

    fn hear_from(
        &mut self,
        wanted: Option<crate::input::Settings>,
    ) -> Result<Vec<String>, Vec<String>> {
        let period = self.stage.sound.as_ref().map_or(0, |s| s.format().period);
        let steady = self
            .stage
            .sound
            .as_ref()
            .is_none_or(|s| s.settings().device.as_deref() == Some(crate::sound::NULL));
        let rate = self.stage.rate;
        let ready = |mut input: Input| {
            input.one_clock(steady)?;
            input.start()?;
            Ok::<Input, String>(input)
        };
        let own = wanted.as_ref().is_some_and(|w| self.is_own(w));
        let mut opened = match &wanted {
            // The sound system may hold the card's input for the one before,
            // which is let go first.
            Some(wanted) if own => {
                let mut was = self.stage.input.take_if(|input| !input.of_card());
                if let Some(was) = &mut was {
                    let _ = was.stop();
                }
                match open_input(&mut self.stage.sound, wanted, rate, period).and_then(ready) {
                    Ok(input) => Some(input),
                    Err(e) => {
                        self.stage.leave();
                        let back = was.map(|was| was.settings().clone());
                        let back = back.and_then(|w| Input::open(&w, rate, period).ok());
                        if let Some(back) = back.and_then(|input| ready(input).ok()) {
                            self.stage.input = Some(back);
                        }
                        return Err(vec![e]);
                    }
                }
            }
            // The patch plays on while the input is opened, and the one
            // before is stopped.
            Some(wanted) => {
                self.stage.leave();
                let input = Input::open(wanted, rate, period).and_then(ready);
                Some(input.map_err(|e| vec![e])?)
            }
            None => None,
        };
        let stage = &mut *self.stage;
        std::mem::swap(&mut stage.input, &mut opened);
        if let (Some(sound), false) = (&mut stage.sound, own) {
            let _ = sound.hear(false);
        }
        self.stage.leave();
        if let Some(mut was) = opened {
            let _ = was.stop();
        }
        self.tell_all("audio changed");
        Ok(self.audio_lines())
    }

    /// Whether the patch may move to another sample rate now: not while a
    /// take is being recorded, which is at one rate, nor while a transport
    /// rolls, which would start again from its beginning.
    fn may_change_rate(&self, to: u32) -> Result<(), Vec<String>> {
        let sandbox = &self.stage.player.sandbox;
        let recording = sandbox.recorders.recording();
        if recording > 0 {
            return Err(vec![format!(
                "{recording} takes are being recorded at {} Hz: the rate changes to {to} Hz once they end",
                self.stage.rate
            )]);
        }
        let rolling = sandbox.transports.nodes().find(|(_, t)| t.motion().rolls());
        if let Some((node, _)) = rolling {
            return Err(vec![format!(
                "the transport {node} is playing: stop it to change the rate to {to} Hz"
            )]);
        }
        Ok(())
    }

    /// Play on the card that played before, after a new card did not
    /// start: the very device, halted and kept, at the rate the patch still
    /// runs at, with what it captures going on. The patch and its input were
    /// not moved and play on as they were. When it does not start again
    /// either, a stand-in takes its place at that rate, and it is looked
    /// for every second. Says what plays now.
    fn play_on(&mut self, old: crate::sound::Replaced, halted: Result<(), String>) -> String {
        let Some(sound) = self.stage.sound.as_mut() else {
            return "nothing plays".to_string();
        };
        let name = old.sink.name().to_string();
        // The card that did not start is let go; its settings are not kept.
        let mut failed = sound.replace(old.sink, old.settings);
        sound.begin_at(old.volume);
        let _ = failed.sink.stop();
        let before = sound.counts();
        match halted.and_then(|()| sound.start()) {
            Ok(()) => {
                self.fill_started(before);
                format!("it plays on {name} again")
            }
            Err(e) => {
                sound.lose();
                format!("{name} did not start again ({e}): it is looked for every second")
            }
        }
    }

    fn line(&mut self, client: u64, line: &str, at: Instant) {
        let greeted = self.clients.get(&client).map(|found| found.greeted);
        let words: Vec<&str> = line.split_whitespace().collect();
        if greeted == Some(true) {
            self.now_at(&words[..words.len().min(2)].join(" "));
        }
        let Some(found) = self.clients.get_mut(&client) else {
            return;
        };
        if !found.greeted {
            let greeting = matches!(words.as_slice(), ["hello", "oj", version, rest @ ..]
                if version.parse() == Ok(VERSION) && rest.join(" ") == found.word);
            if greeting {
                found.greeted = true;
                self.tell(client, &format!("ok oj {VERSION}"));
                for line in self.gave_way.clone() {
                    self.tell(client, &line);
                }
            } else {
                // Whatever this is, it is not a client: say so and hang up.
                self.tell(client, &format!("refused: say hello oj {VERSION} first"));
                self.clients.remove(&client);
            }
            return;
        }
        let edit = matches!(
            words.first().copied(),
            Some(
                "node"
                    | "del"
                    | "wire"
                    | "unwire"
                    | "set"
                    | "unset"
                    | "kind"
                    | "group"
                    | "ungroup"
                    | "inside"
                    | "ops"
            )
        );
        let latched = edit.then(|| self.stage.player.sandbox.latched.clone());
        if edit {
            // It may read and write files first: the patch plays on.
            self.stage.leave();
        }
        let answer: Result<Vec<String>, Vec<String>> = match words.as_slice() {
            [] => return,
            ["bye"] => return self.drop_client(client),
            ["note", rest @ ..] => self.note(client, rest, at),
            ["transport", rest @ ..] => self.transport(rest),
            ["record", rest @ ..] => self.record(rest),
            ["take", node, number] => self.take(node, number),
            ["link", rest @ ..] => self.link(rest),
            ["clock"] => Ok(self.clocks()),
            ["clock", how, _, ..] => self.clock(how, &crate::sound::unquote(rest_of(line, 2))),
            ["lights", _, ..] => self.lights(rest_of(line, 1)),
            ["fire", port] => self.fire(port, "1"),
            ["fire", port, value] => self.fire(port, value),
            ["time"] => Ok(vec![format!(
                "time {} {} {}",
                self.stage.heard(at).floor() as u64,
                self.stage.player.done(),
                self.stage.rate
            )]),
            ["notes"] => {
                self.open_midi();
                let counts = self.stage.player.sandbox.notes.counts();
                let ms = counts.most_late as f64 * 1000.0 / self.stage.rate as f64;
                let mut lines = vec![format!(
                    "notes taken={} late={} most_late_ms={ms:.1} waiting={}",
                    counts.taken, counts.late, counts.waiting
                )];
                if let Some(midi) = &self.stage.midi {
                    for (n, device) in midi.listed.iter().enumerate() {
                        let name = midi.names.get(device).cloned();
                        let name = name.unwrap_or_else(|| "(not open)".into());
                        lines.push(format!("midi {} {}", n + 1, Const::Text(name)));
                    }
                }
                Ok(lines)
            }
            ["hear", how @ ("on" | "off")] => {
                if let Some(found) = self.clients.get_mut(&client) {
                    found.hears = *how == "on";
                }
                self.open_midi();
                Ok(Vec::new())
            }
            ["trial", rest @ ..] => self.trial(client, rest, line),
            ["stop"] => {
                self.stop = true;
                Ok(Vec::new())
            }
            ["keeper", rest @ ..] => {
                let (again, rest) = match rest {
                    ["again", rest @ ..] => (true, rest),
                    rest => (false, rest),
                };
                let numbers: Result<Vec<u32>, _> = rest.iter().map(|word| word.parse()).collect();
                match numbers.as_deref() {
                    Ok(&[seconds, app]) => {
                        let stays = Duration::from_secs(seconds.into());
                        // A page may be closed at any time, and is no app.
                        match self.clients.get(&client).is_some_and(|c| c.page) {
                            true => Err("a page does not keep the engine".to_string()),
                            false => self.kept_by.take(client, again, stays, app),
                        }
                        .map(|line| vec![line])
                        .map_err(|why| vec![why])
                    }
                    _ => Err(vec!["expected: keeper [again] <seconds> <process>, how long the engine stays, alone and quiet, once this client is gone, and which process that is".to_string()]),
                }
            }
            ["watch", port] => self.read(port).map(|now| {
                let line = format!("value {port} {now}");
                if let Some(found) = self.clients.get_mut(&client) {
                    found.watches.retain(|(name, _)| name != port);
                    found.watches.push((port.to_string(), Some(now)));
                }
                // The answer ends in `ok`, and what the port holds comes
                // before it so that no client has to wait for a change.
                vec![line]
            }),
            ["unwatch", port] => {
                found.watches.retain(|(name, _)| name != port);
                Ok(Vec::new())
            }
            ["past", rest @ ..] => self.past(rest),
            ["aside", on @ ("on" | "off")] => {
                let rate = self.stage.rate;
                self.stage.ear.aside(*on == "on", rate);
                Ok(Vec::new())
            }
            ["tap", port] => self.tap(port, "").map(|line| vec![line]),
            ["tap", port, since] => self.tap(port, since).map(|line| vec![line]),
            ["pour", port] => self.pour(port, "").map(|line| vec![line]),
            ["pour", port, sound] => self.pour(port, sound).map(|line| vec![line]),
            ["pixels", port] => self.pixels(port, None).map(|line| vec![line]),
            ["pixels", port, most] => self.pixels(port, Some(most)).map(|line| vec![line]),
            // Made on the fetching thread when it is not known, answered in
            // its turn.
            ["hash", port] => match self.hash_of(client, port) {
                Ok(Some(line)) => Ok(vec![line]),
                Ok(None) => return,
                Err(why) => Err(why),
            },
            ["cancel", node] => self.cancel_job(node),
            // Answered once the node ran with the inputs it was pressed for.
            // A press right behind an edit, for it: nothing is made when the
            // engine refused that edit (or took it back, as a patch that
            // could not be saved), so the inputs it had are never pressed.
            ["make", _, "if-ok"]
                if self.clients.get(&client).is_some_and(|c| c.edit_refused) =>
            {
                Err(vec![
                    "the edit before it was refused: nothing was made".to_string(),
                ])
            }
            ["make", node] | ["make", node, "if-ok"] => match self.press(client, node) {
                // No worker's job below the node: nothing to make.
                Ok(false) => Ok(Vec::new()),
                Ok(true) => return,
                Err(why) => Err(why),
            },
            ["live", node, on @ ("on" | "off")] => match self.latch(client, node, *on == "on") {
                // Answered once it is written down.
                Ok(()) => return,
                Err(why) => Err(why),
            },
            ["live", ..] => Err(vec![
                "expected: live <node> on|off, whether the engine makes the node by itself once its inputs rest"
                    .to_string(),
            ]),
            ["make", ..] => Err(vec![
                "expected: make <node> [if-ok], the node whose job to run (if-ok: only if the edit before it was taken)".to_string(),
            ]),
            ["cancel", ..] => Err(vec![
                "expected: cancel <node>, the node whose job to stop".to_string(),
            ]),
            // `stop` ends the engine and takes nothing after it: a node's
            // job is stopped by `cancel <node>`.
            ["stop", ..] => Err(vec![
                "'stop' takes nothing after it and ends the engine; 'cancel <node>' stops a node's job"
                    .to_string(),
            ]),
            ["steps", ..] => self.steps(client, &words[1..], rest_of(line, 2)),
            ["results", "keep", hash] if crate::hash::parse_hex(hash).is_some() => {
                self.keep_result(client, hash)
            }
            ["results", node] => Ok(self.history.list(node, RESULTS)),
            ["results", node, count] => match count.parse::<usize>() {
                Ok(count) if (1..=crate::history::MOST_PER_NODE).contains(&count) => {
                    Ok(self.history.list(node, count))
                }
                _ => Err(vec![format!(
                    "the count is a number from 1 to {}",
                    crate::history::MOST_PER_NODE
                )]),
            },
            ["jobs"] => {
                let sandbox = &self.stage.player.sandbox;
                let mut lines = Vec::new();
                for (node, running) in sandbox.jobs_running() {
                    let Some((amount, word)) = running else {
                        lines.push(format!("waiting {node}"));
                        continue;
                    };
                    lines.push(match word {
                        Some(word) => format!("running {node} {amount:.3} {word}"),
                        None => format!("running {node} {amount:.3}"),
                    });
                    if let Some(picture) = sandbox.previews.get(&node) {
                        lines.push(format!("preview {node} {}", preview_name(picture)));
                    }
                }
                let lacking = sandbox.jobs_lacking().into_iter();
                lines.extend(lacking.map(|node| format!("waiting {node} missing")));
                let held = sandbox.jobs_held().into_iter();
                lines.extend(held.map(|node| format!("waiting {node} press")));
                let live = sandbox.jobs_live().into_iter();
                lines.extend(live.map(|node| format!("live {node}")));
                Ok(lines)
            }
            ["patch"] => Ok(self
                .patch
                .ops()
                .iter()
                .map(|op| format!("is {op}"))
                .collect()),
            ["kinds"] => Ok(self.kinds_answer.lines(|| {
                kinds_lines(
                    &self.library,
                    &crate::trust::pinned(&self.path),
                    &self.allowed,
                    &self.written,
                )
            })),
            ["addons"] => (self.addons.as_ref().map_err(Clone::clone))
                .and_then(crate::addons::State::lines)
                .map_err(|e| vec![e]),
            ["addon", ask @ ..] => match self.change_addons(client, ask) {
                Ok(()) => return,
                Err(e) => Err(vec![e]),
            },
            ["check"] => self.check(),
            ["audio"] => Ok(self.audio_lines()),
            ["cost", ask @ ..] => self.cost(ask),
            ["devices"] => {
                self.list_devices(client);
                return;
            }
            ["audio", what @ ("device" | "input" | "rate" | "latency"), _, ..] => {
                let rest = line.trim_start().trim_start_matches("audio").trim_start();
                let value = rest.trim_start_matches(what).trim();
                let away = self.card_missed();
                match self.change_audio(what, value) {
                    Ok(_) if *what == "device" => {
                        self.chosen = None;
                        self.leave_card(away);
                        Ok(self.audio_lines())
                    }
                    done => done,
                }
            }
            ["audio", "route", node, ..] => {
                let rest = line.trim_start().trim_start_matches("audio").trim_start();
                let device = rest.trim_start_matches("route").trim_start();
                let device = device.trim_start_matches(node).trim();
                match self.ask_route(client, node, device) {
                    Some(done) => done,
                    None => return,
                }
            }
            ["audio", "level", level] => self.set_level(level),
            ["audio", word @ ("mute" | "unmute")] => {
                let muted = *word == "mute";
                match self.stage.sound.as_mut().map(|sound| sound.mute(muted)) {
                    None => Err(vec![
                        "nothing is played: serve the patch with --play or --device".to_string(),
                    ]),
                    Some(changed) => {
                        // Every client says what it shows of the sound by
                        // this line, the one that asked too.
                        if changed {
                            self.tell_all(if muted { "audio muted" } else { "audio unmuted" });
                        }
                        Ok(vec![self.audio_line()])
                    }
                }
            }
            ["missing"] => Ok(self.missing()),
            ["comfyui"] => Ok(vec![self.comfyui_line()]),
            ["videos"] => Ok(self.video_lines()),
            ["comfyui", "page"] => self.comfyui_page(),
            ["plugins"] => {
                let mut lines = self.stage.player.sandbox.plugins.report();
                lines.push(format!("latency {}", self.stage.player.latency()));
                Ok(lines)
            }
            ["restart", node] => {
                // Its host ends, and with it every plugin of the same file
                // that still runs.
                let late = self.finish_states(Instant::now() + RATE_STATES_PATIENCE);
                self.say_unkept(late);
                let plugins = &mut self.stage.player.sandbox.plugins;
                plugins
                    .restart(node)
                    .map(|()| Vec::new())
                    .map_err(|e| vec![e])
            }
            ["save", node] => self.save_plugin(node),
            ["sounds"] => Ok(crate::plugins::index_dir()
                .map(|index| crate::plugins::sounds(&index))
                .unwrap_or_default()
                .iter()
                .map(|s| {
                    let said = [&s.name, &s.words, &s.file, &s.key].map(|t| Const::Text(t.clone()));
                    let [name, words, file, key] = said.map(|t| t.to_string());
                    format!("sound {} {name} {words} {file} {key}", s.kind)
                })
                .collect()),
            ["sound", node, ..] => match texts(rest_of(line, 2)).as_deref() {
                Some([file, key]) => self
                    .load_sound(client, node, file, key)
                    .map(|()| Vec::new())
                    .map_err(|e| vec![e]),
                _ => Err(vec![
                    "expected: sound <node> \"<file>\" \"<key>\", as `sounds` says them".to_string(),
                ]),
            },
            [ask @ ("editor-open" | "editor-close"), node] => {
                match self.ask_editor(client, node, *ask == "editor-open") {
                    // Answered once the plugin has done it.
                    Ok(()) => return,
                    Err(e) => Err(vec![e]),
                }
            }
            ["here", ..] => {
                let rest = line.trim_start().strip_prefix("here").unwrap_or("");
                self.here(client, rest.trim(), at)
            }
            ["who"] => Ok(self.who(client)),
            ["hold"] => {
                self.hold(client);
                Ok(Vec::new())
            }
            ["go"] => self.go(client).map(|()| Vec::new()),
            ["next", ask @ ..] => self.next(ask, rest_of(line, 1)),
            ["cue", ..] => self.cue(line.trim_start().trim_start_matches("cue").trim()),
            ["learn", node] => match self.stage.player.sandbox.plugins.plugin_of(node) {
                Some(_) => {
                    self.learning.insert(node.to_string());
                    Ok(vec![format!("learning {node}")])
                }
                None => Err(vec![format!("node '{node}' is not a plugin")]),
            },
            // A node that is gone is let go of too, so it is not learning
            // when a node of the same name comes back.
            ["unlearn", node] => {
                if self.learning.remove(*node) {
                    // Every client stops showing it waiting, as `learned` does.
                    self.tell_all(&format!("unlearned {node}"));
                    Ok(vec![format!("learning {node} off")])
                } else if self.stage.player.sandbox.plugins.plugin_of(node).is_some() {
                    Ok(vec![format!("learning {node} already off")])
                } else {
                    Err(vec![format!("node '{node}' is not a plugin")])
                }
            }
            ["expose", node, param] => self.expose(node, param).map(|_| Vec::new()),
            ["hide", node, port] => self.hide(node, port),
            ["params", node] => self.params(node),
            ["scan"] => self.scan(None, Vec::new()),
            ["scan", "retry", ..] => {
                // A file's path may hold spaces: it is the rest of the line.
                let file = line.trim_start().trim_start_matches("scan").trim_start();
                let file = file.trim_start_matches("retry").trim();
                self.scan(Some(file.to_string()), Vec::new())
            }
            ["scan", "first", ..] => match paths(rest_of(line, 2)) {
                Some(files) => self.scan(None, files),
                None => Err(vec!["expected scan first \"<file>\" ...".to_string()]),
            },
            // Answered from the fetching thread, in its turn.
            ["wave", hash] => self.wave(hash),
            ["fetch", hash] => match self.fetch(client, hash, false) {
                Ok(()) => return,
                Err(why) => Err(why),
            },
            ["fetch", hash, "kept"] => match self.fetch(client, hash, true) {
                Ok(()) => return,
                Err(why) => Err(why),
            },
            ["render", "cancel"] => self.cancel_render(),
            ["render", rest @ ..] => self.render(rest),
            ["blobs"] => Ok(self.blobs()),
            // Answered once the file that lies there is read, if it is large.
            ["keep", hash, size] => match self.keep(client, hash, size) {
                Ok(Some(lines)) => Ok(lines),
                Ok(None) => return,
                Err(why) => Err(why),
            },
            // Answered once ComfyUI said what it has.
            ["workflow", "add", hash, ..] => {
                // A name may hold spaces: it is the rest of the line.
                let name = line.split_once(hash).map_or("", |(_, name)| name.trim());
                match self.add_workflow(client, hash, name) {
                    Ok(()) => return,
                    Err(why) => Err(why),
                }
            }
            ["workflow", ..] => Err(vec![
                "expected: workflow add <hash> [<name>], a ComfyUI workflow kept beside the patch"
                    .to_string(),
            ]),
            // The last piece of a large one is answered once it is kept.
            ["blob", rest @ ..] => match self.take_piece(client, rest) {
                Ok(Some(lines)) => Ok(lines),
                Ok(None) => return,
                Err(why) => Err(why),
            },
            ["sync"] => self.start_sync_in_turn().map(|()| {
                // A layout that cannot be read does not keep the patch from
                // being synced: its problems are said, and it is left out.
                let layout = self.layout_stamped().unwrap_or_else(|problems| {
                    let said = problems.iter().map(|p| format!("problem {p}"));
                    said.collect()
                });
                if let Some(found) = self.clients.get_mut(&client) {
                    found.synced = true;
                }
                let ops = self.sync.iter().flat_map(|(doc, _)| doc.ops());
                let mut lines: Vec<String> = ops.map(|op| format!("stamped {op}")).collect();
                lines.extend(layout);
                // Whoever syncs may hold the bytes this side lacks.
                lines.extend(self.missing());
                lines
            }),
            ["merge", ..] => {
                let stamped = line.trim_start().trim_start_matches("merge");
                self.merge(client, stamped)
            }
            ["layout"] => self.layout().and_then(|(_, layout)| {
                crate::layout::check(&layout)?;
                let ops = layout.ops();
                Ok(ops.iter().map(|op| format!("at {op}")).collect())
            }),
            ["layout", "merge", ..] => {
                let stamped = line.trim_start().trim_start_matches("layout");
                let stamped = stamped.trim_start().trim_start_matches("merge");
                self.layout_merge(client, stamped)
            }
            ["layout", ..] => {
                let op = line.trim_start().trim_start_matches("layout");
                self.layout_op(op)
            }
            ["song"] => {
                let file = crate::timeline::file(&self.path);
                crate::timeline::read_file(&file).and_then(|(_, song)| {
                    crate::timeline::check(&song)?;
                    let ops = song.ops();
                    Ok(ops.iter().map(|op| format!("at {op}")).collect())
                })
            }
            // Read and decoded on the fetching thread, answered in its turn.
            ["song", "sound", hash] => match self.song_sound(client, hash) {
                Ok(()) => return,
                Err(why) => Err(why),
            },
            ["song", "ops", ..] => {
                let ops = line.trim_start().trim_start_matches("song").trim_start();
                (oj_timeline::host::parse_ops(ops.trim_start_matches("ops")))
                    .and_then(|ops| self.song_ops(client, &ops))
            }
            ["song", ..] => {
                let op = line.trim_start().trim_start_matches("song");
                self.song_op(client, op)
            }
            ["ops", ..] => {
                let ops = line.trim_start().trim_start_matches("ops");
                oj_timeline::host::parse_ops(ops).and_then(|ops| {
                    self.finish_before(&ops);
                    self.edit(&ops)
                })
            }
            ["group", kind, id, members @ ..] => self.group(kind, id, members),
            ["group", ..] => Err(vec![
                "expected: group <kind> <node> [<node> ...]".to_string(),
            ]),
            ["ungroup", id] => self.ungroup(id),
            ["ungroup", ..] => Err(vec!["expected: ungroup <node>".to_string()]),
            ["inside", kind, ..] => {
                // What follows the kind is the rest of the line: an op, a
                // port line, or nothing.
                let rest = line.trim_start().trim_start_matches("inside").trim_start();
                let rest = rest.strip_prefix(*kind).unwrap_or("").trim();
                if let Ok(Some(op)) = Op::parse(rest) {
                    self.finish_before_inside(kind, &[op]);
                }
                self.inside(kind, rest)
            }
            [word, ..]
                if matches!(
                    *word,
                    "node" | "del" | "wire" | "unwire" | "set" | "unset" | "kind"
                ) =>
            {
                parsed(&[line.to_string()]).and_then(|ops| {
                    self.finish_before(&ops);
                    self.edit(&ops)
                })
            }
            [word, ..] => Err(vec![format!(
                "unknown request '{word}' (an op, ops, group, ungroup, inside, note, transport, link, clock, record, render, watch, unwatch, pixels, patch, kinds, check, audio, cost, devices, time, notes, layout, song, sync, merge, hold, go, here, who, missing, fetch, blob, workflow, plugins, sounds, sound, restart, save, editor-open, editor-close, learn, unlearn, expose, hide, params, scan, jobs, make, live, cancel, results, stop or bye)"
            )]),
        };
        if let Some(found) = self.clients.get_mut(&client).filter(|_| edit) {
            found.edit_refused = answer.is_err();
        }
        if let Some(before) = latched {
            self.latched_after_edit(before, answer.is_ok());
        }
        // The whole answer is one message, however many lines it has.
        let lines = match answer {
            Ok(mut lines) => {
                lines.push("ok".to_string());
                lines
            }
            Err(reasons) => refusal(reasons),
        };
        self.say(client, Message::all(&lines));
    }

    /// What a client says of itself (`here <fields>`): kept as the last thing
    /// it said and told to every other client as `here <client> <fields>`.
    /// Not an edit: nothing is written, stamped or kept for undo. At most
    /// [`HERE_BYTES`] bytes, with no control characters, and at most
    /// [`HERE_RATE`] a second ([`HERE_BURST`] at once); more is refused and
    /// nobody hears it.
    fn here(&mut self, client: u64, said: &str, at: Instant) -> Result<Vec<String>, Vec<String>> {
        if said.is_empty() {
            return Err(vec![
                "expected: here <what this client shows of itself>".into()
            ]);
        }
        if said.len() > HERE_BYTES {
            return Err(vec![format!("a presence is at most {HERE_BYTES} bytes")]);
        }
        if said.chars().any(char::is_control) {
            return Err(vec!["a presence holds no control characters".into()]);
        }
        let Some(found) = self.clients.get_mut(&client) else {
            return Ok(Vec::new());
        };
        let since = at
            .saturating_duration_since(found.here_counted)
            .as_secs_f64();
        found.here_counted = found.here_counted.max(at);
        found.here_budget = (found.here_budget + since * HERE_RATE).min(HERE_BURST);
        if found.here_budget < 1.0 {
            return Err(vec![format!(
                "at most {HERE_RATE} here lines a second: this one is not told"
            )]);
        }
        found.here_budget -= 1.0;
        found.here = Some(said.to_string());
        let others: Vec<u64> = (self.clients.iter())
            .filter(|(id, c)| **id != client && c.greeted)
            .map(|(id, _)| *id)
            .collect();
        let line = format!("here {client} {said}");
        for other in others {
            // Telling one that does not read lets it go, and its `gone` can
            // let this client go too: then whoever hears on has heard `gone`
            // of it, and must not hear it here again after that.
            if !self.clients.contains_key(&client) {
                break;
            }
            self.tell(other, &line);
        }
        Ok(Vec::new())
    }

    /// `who`: this client's number, and what each other client last said of
    /// itself with `here`, in the order they came in.
    fn who(&self, client: u64) -> Vec<String> {
        let mut here: Vec<(u64, &str)> = (self.clients.iter())
            .filter(|(id, c)| **id != client && c.greeted)
            .filter_map(|(id, c)| Some((*id, c.here.as_deref()?)))
            .collect();
        here.sort_unstable_by_key(|(id, _)| *id);
        let mut lines = vec![format!("you {client}")];
        lines.extend(
            here.into_iter()
                .map(|(id, said)| format!("here {id} {said}")),
        );
        lines
    }

    /// The layout beside the patch, as its file holds it now. The engine
    /// does not run a layout, so it keeps none in memory: the file is the
    /// layout, whoever wrote it last. It is parsed here and not checked, so
    /// that an op can mend a layout that is wrong.
    fn layout(&self) -> Result<(String, Patch), Vec<String>> {
        read_layout(&crate::layout::file(&self.path))
    }

    /// What the song says of a sound kept beside the patch, read from its
    /// bytes, for a client to bring it into the song as an `audio` node:
    /// `sound <hash> frames=<n> rate=<n> channels=<n> peaks="<picture>"`.
    /// The sound is named by its hash, never by a file, and only bytes kept
    /// beside the patch (or in the shared folder) are read: a WAV file the
    /// timeline plays. Nothing is changed. The bytes are read, checked and
    /// decoded on the fetching thread ([`sound_of`]), so a large sound
    /// never holds up the engine; the answer comes in the client's order.
    fn song_sound(&mut self, client: u64, hex: &str) -> Result<(), Vec<String>> {
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        let (bytes, cost) = match self.store.held(&hash) {
            Some(blob) => {
                let cost = blob.len();
                (Fetched::Read(blob), cost)
            }
            None => {
                let missing = || vec![format!("no blob {hex} is kept beside the patch")];
                let file = self.store.locate(&hash).ok_or_else(missing)?.0;
                let cost = std::fs::metadata(&file).map_or(0, |m| m.len() as usize);
                (Fetched::File(file), cost)
            }
        };
        self.wait_for_bytes(client, hex, hash, bytes, cost, Asked::Sound)
    }

    /// `wave <hash>`: where the beats of a song kept beside the patch are,
    /// and its drawing. A song not looked at yet `waits` and is looked at
    /// beside the engine: everyone hears `waved <hash>` once it is.
    fn wave(&mut self, hex: &str) -> Result<Vec<String>, Vec<String>> {
        let hash = crate::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])?;
        if self.store.held(&hash).is_none() && self.store.locate(&hash).is_none() {
            return Err(vec![format!("no blob {hex} is kept beside the patch")]);
        }
        if self.song_listener.is_none() {
            let waves = self.stage.player.sandbox.songs.waves.clone();
            let listener = crate::songs::Listener::start(&self.path, waves);
            self.song_listener = Some(listener.map_err(|why| vec![why])?);
        }
        let answer =
            (self.song_listener.as_ref()).map_or(Ok(Vec::new()), |listener| listener.wave(&hash));
        answer.map_err(|why| vec![format!("blob {hex} cannot be drawn: {why}")])
    }

    /// Apply one op from a client to the song file, play the song as it
    /// is then, and tell everyone.
    fn song_op(&mut self, client: u64, line: &str) -> Result<Vec<String>, Vec<String>> {
        let op = Op::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["empty op".to_string()])?;
        self.song_ops(client, &[op])
    }

    /// Apply ops from a client to the song file, all or none, as one
    /// change of it (`song ops`, see [`oj_timeline::host::parse_ops`]):
    /// play the song as it is then, and tell everyone each op. The answer
    /// is the ops as everyone is told them, then the undo lines of them
    /// all, last first.
    fn song_ops(&mut self, client: u64, ops: &[Op]) -> Result<Vec<String>, Vec<String>> {
        self.see_to_cue();
        // The file is written while the sound goes on.
        self.stage.leave();
        self.change_song(Some(client), ops)
    }

    /// The same, asked by that client or done by the engine itself.
    fn change_song(&mut self, client: Option<u64>, ops: &[Op]) -> Result<Vec<String>, Vec<String>> {
        let file = crate::timeline::file(&self.path);
        // The text is held while the file is written, so that the thread
        // that looks at files never takes this write for someone else's.
        let song_text = self.song_text.clone();
        let mut known = song_text.lock().unwrap_or_else(|e| e.into_inner());
        // A save the thread that looks at files has not seen yet is taken
        // in with the op, and told as a save, as an edit of the patch does.
        let unseen = saved(&file, &known).map_err(|why| {
            vec![format!(
                "{}: {}",
                file.display(),
                why.replace("the patch file", "the song file")
            )]
        })?;
        let last = self.song_written.take();
        let (_turn, now, changed) = crate::timeline::change(&file, last, ops)?;
        // A save can also land between that look and the read the change
        // makes in its turn: the text it wrote is then not the known text
        // with these ops, and that is a save to tell as well.
        let mut ours = known.clone();
        crate::add_ops(&mut ours, ops);
        // And a save the thread that looks at files has read, whose word
        // has not reached the service yet, is in the known text and not
        // in the song that plays: it is taken in here, and its word,
        // coming later, finds nothing left to do.
        let saves = self.song_saves.load(Ordering::SeqCst);
        let behind = saves != self.song_saves_taken;
        self.song_saves_taken = saves;
        let unseen = unseen.is_some() || ours != now.text || behind;
        known.clone_from(&now.text);
        drop(known);
        // The song that plays is the file's, unless a save came unseen:
        // only the tracks the ops touched are worked out again.
        let playing = match (&changed.touched, unseen) {
            (Some((before, after)), false) => {
                let owed = self.owed_song.take();
                let mut playing = match owed {
                    Some((song, _)) => song,
                    None => {
                        let playing = self.stage.player.sandbox.song().clone();
                        // It is worked out while the sound goes on.
                        self.stage.leave();
                        playing
                    }
                };
                playing.update(&now.song, before, after);
                playing
            }
            _ => crate::timeline::Song::from_patch(&now.song),
        };
        self.play_song(playing, &now.song);
        self.song_written = Some(now);
        if unseen {
            self.tell_all("song reloaded");
        }
        // The others are told all the ops as one message. The one who
        // asked hears them in its answer, which is one message too: then
        // it hears them before its undo lines, as with every edit, and a
        // batch is never two long messages to it at once.
        let mut told: Vec<String> = ops.iter().map(|op| format!("song {op}")).collect();
        self.tell_all_but(client, &Message::all(&told));
        told.extend(changed.undo.iter().map(|op| format!("undo {op}")));
        Ok(told)
    }

    /// Apply one op from a client to the layout file and tell everyone.
    fn layout_op(&mut self, line: &str) -> Result<Vec<String>, Vec<String>> {
        let op = Op::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["empty op".to_string()])?;
        let undo = self.layout_ops(std::slice::from_ref(&op))?;
        Ok(undo.iter().map(|op| format!("undo {op}")).collect())
    }

    /// Apply ops to the layout beside the patch as one edit, tell everyone
    /// and stamp them for the clients that sync. Returns the ops that undo
    /// them, last first.
    fn layout_ops(&mut self, ops: &[Op]) -> Result<Vec<Op>, Vec<String>> {
        let file = crate::layout::file(&self.path);
        let _turn = crate::turn(&file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
        self.layout_ops_in_turn(ops)
    }

    /// [`Self::layout_ops`] for a caller that holds the layout's turn.
    fn layout_ops_in_turn(&mut self, ops: &[Op]) -> Result<Vec<Op>, Vec<String>> {
        let file = crate::layout::file(&self.path);
        let (mut text, mut layout, undo, still) = change_layout_in_turn(&file, ops)?;
        for op in ops {
            self.tell_all(&format!("layout {op}"));
        }
        for problem in still {
            self.tell_all(&format!("problem {problem}"));
        }
        if self.sync.is_some() {
            match self.stamp_layout(&text, &layout) {
                Ok(()) => self.layout_catch_up(&mut text, &mut layout),
                Err(problems) => {
                    for problem in problems {
                        self.tell_all(&format!("problem {problem}"));
                    }
                }
            }
        }
        Ok(undo)
    }

    /// Stamp what the layout file holds that its log does not, and say it to
    /// the clients that sync. The first call reads the log beside the
    /// layout. The caller holds the layout's turn and gives the file as it
    /// is now.
    fn stamp_layout(&mut self, text: &str, layout: &Patch) -> Result<(), Vec<String>> {
        let file = crate::layout::file(&self.path);
        if self.layout_sync.is_none() {
            let peer = self.replica()?;
            let kept = crate::sync::open(&file, text, &peer, &self.extra)?;
            if !kept.caught_up.is_empty() {
                crate::sync::save(&file, &kept.doc).map_err(|e| vec![e.to_string()])?;
            }
            // A client that syncs already is here only when the layout
            // could not be read before: it is told everything, and takes
            // again what it knows without harm.
            let lines: Vec<String> = kept
                .doc
                .ops()
                .map(|op| format!("layout stamped {op}"))
                .collect();
            self.layout_sync = Some((kept.doc, kept.clock));
            for line in lines {
                self.tell_synced(None, &line);
            }
            return Ok(());
        }
        let Some((doc, clock)) = &mut self.layout_sync else {
            return Ok(());
        };
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let mut lines = Vec::new();
        for op in diff(&doc.patch(), layout) {
            let stamped = doc.stamp(&op, clock.tick(now));
            lines.push(format!("layout stamped {stamped}"));
            doc.merge(stamped);
        }
        if lines.is_empty() {
            return Ok(());
        }
        let saved = crate::sync::save(&file, doc);
        for line in lines {
            self.tell_synced(None, &line);
        }
        saved.map_err(|e| vec![format!("the layout's merge log was not written: {e}")])
    }

    /// Every edit of the layout so far, each as a `layout stamped` line.
    fn layout_stamped(&mut self) -> Result<Vec<String>, Vec<String>> {
        let file = crate::layout::file(&self.path);
        let _turn = crate::turn(&file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
        let (mut text, mut layout) = self.layout()?;
        self.stamp_layout(&text, &layout)?;
        self.layout_catch_up(&mut text, &mut layout);
        let ops = self.layout_sync.iter().flat_map(|(doc, _)| doc.ops());
        Ok(ops.map(|op| format!("layout stamped {op}")).collect())
    }

    /// Take in an edit of the layout that was stamped elsewhere. Like a
    /// merge of the patch, the log always takes it; a layout that is wrong
    /// afterwards is said, and an op can mend it.
    fn layout_merge(&mut self, client: u64, line: &str) -> Result<Vec<String>, Vec<String>> {
        let stamped = Stamped::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["expected: layout merge <stamped op>".to_string()])?;
        self.start_sync_in_turn()?;
        let file = crate::layout::file(&self.path);
        let _turn = crate::turn(&file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
        // A layout that cannot be read now may be mended later: the edit is
        // kept until then, so that the other side need not say it again.
        let (mut text, mut layout) = match self.layout() {
            Ok(read) => read,
            Err(mut problems) => {
                if self.layout_waiting.len() < WAITING {
                    self.layout_waiting.push(stamped);
                    problems.push(
                        "the edit is kept and taken in once the layout can be read".to_string(),
                    );
                }
                return Err(problems);
            }
        };
        self.stamp_layout(&text, &layout)?;
        self.layout_catch_up(&mut text, &mut layout);
        self.layout_take(Some(client), stamped, &mut text, &mut layout)?;
        Ok(Vec::new())
    }

    /// Take in the edits that came while the layout could not be read. The
    /// caller holds the layout's turn and has brought its log up to date.
    fn layout_catch_up(&mut self, text: &mut String, layout: &mut Patch) {
        for stamped in std::mem::take(&mut self.layout_waiting) {
            if let Err(problems) = self.layout_take(None, stamped.clone(), text, layout) {
                self.layout_waiting.push(stamped);
                for problem in problems {
                    self.tell_all(&format!("problem {problem}"));
                }
            }
        }
    }

    /// Take one stamped edit into the layout, whose file is `text` and holds
    /// `layout`; both are left as the file is afterwards. It is passed on
    /// to every client that syncs but the one it came `from`.
    fn layout_take(
        &mut self,
        from: Option<u64>,
        stamped: Stamped,
        text: &mut String,
        layout: &mut Patch,
    ) -> Result<(), Vec<String>> {
        let file = crate::layout::file(&self.path);
        let Some((doc, clock)) = &mut self.layout_sync else {
            return Ok(());
        };
        clock.see(&stamped.stamp);
        let pass_on = format!("layout stamped {stamped}");
        let before = doc.clone();
        if !doc.merge(stamped) {
            return Ok(());
        }
        let merged = doc.patch();
        let ops = diff(layout, &merged);
        // The file first and its log after, as for the patch.
        if !ops.is_empty() {
            let mut next = text.clone();
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            for op in &ops {
                next.push_str(&format!("{op}\n"));
            }
            if let Err(e) = crate::replace(&file, &next) {
                *doc = before;
                return Err(vec![format!("{}: {e}", file.display())]);
            }
            *text = next;
        }
        let saved = crate::sync::save(&file, doc);
        self.tell_synced(from, &pass_on);
        if let Err(e) = saved {
            self.tell_all(&format!(
                "problem the layout's merge log was not written: {e}"
            ));
        }
        for op in &ops {
            self.tell_all(&format!("layout {op}"));
        }
        if let Err(problems) = crate::layout::check(&merged) {
            for problem in problems {
                self.tell_all(&format!("problem {problem}"));
            }
        }
        *layout = merged;
        Ok(())
    }

    /// Start the merge log from a request that does not hold the patch's
    /// turn: the log is read and written in that turn, so that an `oj merge`
    /// at the same moment is not written over.
    fn start_sync_in_turn(&mut self) -> Result<(), Vec<String>> {
        if self.sync.is_some() {
            return Ok(());
        }
        let _turn =
            crate::turn(&self.path).map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        self.start_sync()
    }

    /// The name this engine signs with. Two engines of one user would sign
    /// with the same name and could give two edits the same stamp, so that
    /// one is taken for the other: each signs as its computer and its patch.
    fn replica(&self) -> Result<String, Vec<String>> {
        let file = self
            .path
            .canonicalize()
            .unwrap_or_else(|_| self.path.clone());
        let mut hash = crate::hash::Sha256::default();
        hash.update(file.to_string_lossy().as_bytes());
        let copy = crate::hash::hex(&hash.finish());
        let peer = crate::sync::peer().map_err(|e| vec![e])?;
        Ok(format!("{peer}-{}", &copy[..8]))
    }

    /// Whether what is on disk is what runs.
    fn check(&mut self) -> Result<Vec<String>, Vec<String>> {
        let mut problems = self.library.problems.clone();
        // A kind on disk that the pins or the trust mode do not allow is
        // not what runs: the engine keeps the program it has.
        problems.extend(crate::trust::problems(
            &self.path,
            &self.patch,
            &self.library,
        ));
        let text = std::fs::read_to_string(&self.path).map_err(|e| vec![e.to_string()])?;
        if self.broken {
            if let Err(errors) = compile(&self.patch, &self.specs) {
                problems.extend(errors.iter().map(ToString::to_string));
            }
            problems.push(
                "the patch does not compile since a merge: the engine runs it as it last compiled"
                    .to_string(),
            );
        }
        match Patch::parse_with(&text, &self.specs) {
            Ok(patch) if patch == self.patch => {}
            Ok(patch) => {
                if let Err(errors) = compile(&patch, &self.specs) {
                    problems.extend(errors.iter().map(ToString::to_string));
                }
                problems.push("the patch file differs from the patch that runs".to_string());
            }
            Err(errors) => problems.extend(errors.iter().map(ToString::to_string)),
        }
        match problems.is_empty() {
            true => Ok(Vec::new()),
            false => Err(problems),
        }
    }

    /// Apply one op from a client: to the patch that runs, then to the file.
    /// Take in a save that the watcher has not seen yet, so that what comes
    /// next is made on the file as it is, not on the text from before the
    /// save. The caller holds the patch's turn.
    fn catch_up(&mut self, refused: &str) -> Result<(), Vec<String>> {
        let saved = {
            let mut known = self.text.lock().unwrap_or_else(|e| e.into_inner());
            // Nothing is made on a file that is being saved: what is
            // written next would take the place of the save.
            let text =
                saved(&self.path, &known).map_err(|why| vec![format!("{refused}: {why}")])?;
            if let Some(text) = &text {
                known.clone_from(text);
            }
            // A save the watcher read and the service has not heard of yet
            // is in the known text and not in the patch that runs: it is
            // taken in here, and the word of it that comes later finds
            // nothing left to do.
            let saves = self.saves.load(Ordering::SeqCst);
            let behind = saves != self.saves_taken;
            self.saves_taken = saves;
            text.or_else(|| behind.then(|| known.clone()))
        };
        let Some(text) = saved else { return Ok(()) };
        // Someone else made room and saved: their file is the patch now.
        self.unsaved = None;
        match self.reload(&text) {
            Ok(()) => {
                self.tell_all("reloaded");
                // The save is an edit of its own, whatever comes of the
                // request that found it.
                self.stamp_edits();
                Ok(())
            }
            Err(mut problems) => {
                for problem in &problems {
                    self.tell_all(&format!("problem {problem}"));
                }
                problems.push(format!("{refused}: mend the patch file first"));
                Err(problems)
            }
        }
    }

    /// Write the edits a full disk kept from the patch file, if there are
    /// any. The caller holds the patch's turn, and has caught up.
    fn save_kept(&mut self) -> Result<(), Vec<String>> {
        let Some(text) = &self.unsaved else {
            return Ok(());
        };
        let mut known = self.text.lock().unwrap_or_else(|e| e.into_inner());
        crate::replace(&self.path, text)
            .map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        known.clone_from(text);
        drop(known);
        self.unsaved = None;
        self.tell_all("problem There is room on the disk again: every change is saved.");
        Ok(())
    }

    /// Try again to save what a full disk kept from the patch file, now and
    /// then.
    fn save_later(&mut self) {
        if self.unsaved.is_none() || self.unsaved_tried.elapsed() < SAVE_AGAIN {
            return;
        }
        self.unsaved_tried = Instant::now();
        // Whoever has the turn may keep it: the engine does not wait.
        let Ok(Some(_turn)) = crate::try_turn(&self.path) else {
            return;
        };
        if self.catch_up("the changes were not saved").is_ok() {
            let _ = self.save_kept();
        }
    }

    /// The last try, when the service ends.
    fn save_last(&mut self) {
        if self.unsaved.is_none() {
            return;
        }
        let saved = crate::turn(&self.path)
            .map_err(|e| vec![e.to_string()])
            .and_then(|_turn| {
                self.catch_up("the changes were not saved")?;
                self.save_kept()
            });
        for why in saved.err().unwrap_or_default() {
            eprintln!("the last changes were not saved: {why}");
        }
    }

    /// [`Service::edit`], of ops as lines.
    fn ops(&mut self, lines: &[String]) -> Result<Vec<String>, Vec<String>> {
        self.edit(&parsed(lines)?)
    }

    /// [`Service::ops`], with the patch's turn already held.
    fn ops_in_turn(&mut self, lines: &[String]) -> Result<Vec<String>, Vec<String>> {
        self.edit_in_turn(&parsed(lines)?)
    }

    /// Make several ops as one edit: the patch is rebuilt and written once,
    /// and every op is told. When one does not apply, none is made.
    fn edit(&mut self, ops: &[Op]) -> Result<Vec<String>, Vec<String>> {
        let _turn = match crate::turn(&self.path) {
            Ok(turn) => Some(turn),
            // Nobody else can change the file while the disk is full either.
            Err(e) if no_room(&e) => None,
            Err(e) => return Err(vec![format!("{}: {e}", self.path.display())]),
        };
        self.edit_in_turn(ops)
    }

    /// [`Service::edit`], with the patch's turn already held.
    fn edit_in_turn(&mut self, ops: &[Op]) -> Result<Vec<String>, Vec<String>> {
        self.catch_up("the op was not made")?;
        // Taken back exactly, wires in their order, when the edit is not
        // made: undoing a dropped wire would add it at the end.
        let before = self.patch.clone();
        let made =
            (self.patch.apply_all_with(ops, &self.specs)).map_err(|(_, e)| vec![e.to_string()])?;
        let take_back = |service: &mut Service| service.patch = before.clone();
        // A patch that a merge left not compiling takes any op that applies,
        // so that it can be mended one op at a time.
        let was_broken = self.broken;
        let mut still = Vec::new();
        if let Err(reasons) = self.rebuild() {
            if !was_broken {
                take_back(self);
                return Err(reasons);
            }
            still = reasons;
        }
        // And while the file is written.
        self.stage.leave();
        let mut known = self.text.lock().unwrap_or_else(|e| e.into_inner());
        let mut text = self.unsaved.clone().unwrap_or_else(|| known.clone());
        crate::add_ops(&mut text, ops);
        match crate::replace(&self.path, &text) {
            Ok(()) => {
                *known = text;
                self.unsaved = None;
                drop(known);
            }
            // A set goes on with a full disk: the edit is made, and saved
            // once there is room.
            Err(e) if no_room(&e) => {
                drop(known);
                if self.unsaved.replace(text).is_none() {
                    self.tell_all(&format!("problem {DISK_FULL}"));
                }
                self.unsaved_tried = Instant::now();
            }
            Err(e) => {
                drop(known);
                take_back(self);
                let _ = self.rebuild();
                return Err(vec![format!("{}: {e}", self.path.display())]);
            }
        }
        // One message, however many ops there are. What a `kind` op dropped is
        // told after it, and not written.
        let told = (ops.iter().zip(&made))
            .flat_map(|(op, (dropped, _))| std::iter::once(op).chain(dropped));
        let mut told: Vec<String> = told.map(|op| format!("op {op}")).collect();
        let mut heard = None;
        if let Some((client, line)) = self.with_edit.take() {
            let ops = Message::all(&told);
            told.insert(0, line);
            if let Some(client) = client {
                self.say(client, Message::all(&told));
                heard = Some((client, ops));
            }
        }
        match heard {
            None => self.tell_all_but(None, &Message::all(&told)),
            Some((client, ops)) => self.tell_all_but(Some(client), &ops),
        }
        for problem in still {
            self.tell_all(&format!("problem {problem}"));
        }
        self.stamp_edits();
        // Undone last first.
        let undo = made.iter().rev().flat_map(|(_, undo)| undo);
        let mut answer: Vec<String> = undo.map(|op| format!("undo {op}")).collect();
        answer.extend(undos_line(made.iter().map(|(_, undo)| undo.len())));
        Ok(answer)
    }

    /// The folder of this project's own kinds: `kinds` beside the patch, in
    /// the project's real folder. A `kinds` that is a link (or anything but
    /// a folder) is refused: what is written through it would land outside
    /// the project, in kinds other projects share. It may not exist yet.
    fn own_kinds(&self) -> Result<PathBuf, Vec<String>> {
        let dir = self.path.parent().filter(|p| !p.as_os_str().is_empty());
        let dir = dir.unwrap_or(Path::new("."));
        let project = dir
            .canonicalize()
            .map_err(|e| vec![format!("{}: {e}", dir.display())])?;
        let kinds = project.join("kinds");
        match std::fs::symlink_metadata(&kinds) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(kinds),
            Err(e) => Err(vec![format!("{}: {e}", kinds.display())]),
            Ok(meta) if meta.is_dir() && real(&kinds) == kinds => Ok(kinds),
            Ok(_) => Err(vec![format!(
                "{} is not a folder of this project (it is a link, or not a folder): the engine changes no kind through it",
                kinds.display()
            )]),
        }
    }

    /// The folder of a kind made of a patch that this project holds, which
    /// the engine may change: in the project's own kinds folder, itself a
    /// folder there and not a link. A kind found anywhere else (shipped,
    /// shared, frozen with the patch) is refused, with why.
    fn own_kind(&self, kind: &str) -> Result<PathBuf, Vec<String>> {
        let found = self
            .library
            .kinds
            .get(kind)
            .ok_or_else(|| vec![format!("unknown kind '{kind}'")])?;
        if found.spec.patch.is_none() {
            return Err(vec![format!("'{kind}' is not a kind made of a patch")]);
        }
        let own = self.own_kinds()?.join(kind);
        let linked = std::fs::symlink_metadata(&own).map_or(true, |m| !m.is_dir());
        match &found.dir {
            Some(dir) if !found.frozen() && !linked && real(dir) == own && real(&own) == own => {
                Ok(own)
            }
            _ => Err(vec![format!(
                "'{kind}' is not a kind of this project: only a kind in the kinds folder beside the patch is changed from here (copy its folder there to change it)"
            )]),
        }
    }

    /// `group <kind> <node> <member> ...`: make the members into the kind
    /// `kind`, kept in the kinds folder beside the patch, with the node
    /// `node` of it in their place, as one edit (see [`crate::group`]). The
    /// answer is the ops that undo it: the node goes and the members come
    /// back with their wires and places. The kind's folder stays, so the
    /// same group made again (a redo) finds it as it was and takes it.
    ///
    /// The patch and its layout change together: the layout's turn is held
    /// from reading it to writing it, its new state is checked before
    /// anything is written, and the patch is taken back if the layout
    /// cannot be written after all.
    fn group(
        &mut self,
        kind: &str,
        id: &str,
        members: &[&str],
    ) -> Result<Vec<String>, Vec<String>> {
        crate::trust::may_change_kinds()?;
        let _turn =
            crate::turn(&self.path).map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        self.catch_up("the group was not made")?;
        self.save_kept()?;
        let layout_file = crate::layout::file(&self.path);
        let _layout_turn = crate::turn(&layout_file)
            .map_err(|e| vec![format!("{}: {e}", layout_file.display())])?;
        let (_, layout) = self.layout()?;
        let made = crate::group::group(&self.patch, &layout, &self.specs, kind, id, members)?;
        layout_after(&layout, &made.layout_ops)
            .map_err(|why| prefixed("the places of the group cannot be written", why))?;
        let folder = self.own_kinds()?.join(kind);
        let made_layout = Patch::parse(&made.inner_layout).ok().map(same_nodes);
        let same = |found: &kinds::Found| {
            let spec = oj_core::parse_kind(&made.manifest).ok();
            let inner = Patch::parse(&made.inner).ok();
            // Absent and empty are one layout.
            let layout = match folder.join("patch.oj.layout") {
                file if file.is_file() => read_layout(&file).ok().map(|(_, l)| same_nodes(l)),
                _ => Some(same_nodes(Patch::default())),
            };
            found.dir.as_deref().map(real) == Some(folder.clone())
                && spec.is_some_and(|s| same_ports(&s, &found.spec))
                && inner.is_some()
                && inner.map(same_nodes)
                    == found
                        .inner()
                        .and_then(|text| Patch::parse(text).ok())
                        .map(same_nodes)
                && made_layout.is_some()
                && layout == made_layout
        };
        let exists = std::fs::symlink_metadata(&folder).is_ok();
        let fresh = match self.library.kinds.get(kind) {
            None if !exists => true,
            Some(found) if same(found) => false,
            _ => {
                return Err(vec![format!(
                    "there is a kind '{kind}' already: give the group another kind"
                )])
            }
        };
        if !fresh {
            // Taken as it is on disk, and pinned again below: only when it is
            // what was pinned (or may be pinned here at all).
            let read = |file: &str| {
                let path = folder.join(file);
                std::fs::read_to_string(&path).map_err(|e| vec![format!("{}: {e}", path.display())])
            };
            let identity = kinds::patch_identity(&read("kind.oj")?, &read("patch.oj")?);
            crate::trust::may_change(&self.path, kind, &identity)?;
        }
        if fresh {
            let patch_name = self.path.file_name().unwrap_or_default().to_string_lossy();
            let mut files = vec![
                ("kind.oj", made.manifest.clone()),
                ("patch.oj", made.inner.clone()),
                ("README.md", crate::group::readme(kind, &patch_name)),
            ];
            if !made.inner_layout.is_empty() {
                files.push(("patch.oj.layout", made.inner_layout.clone()));
            }
            // The kinds folder may be made; the kind's own folder is made
            // here and nowhere else, or the kind is someone else's.
            let root = folder.parent().unwrap_or(&folder).to_path_buf();
            std::fs::create_dir_all(&root).map_err(|e| vec![format!("{}: {e}", root.display())])?;
            self.own_kinds()?;
            match std::fs::create_dir(&folder) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    return Err(vec![format!(
                        "there is a kind '{kind}' already: give the group another kind"
                    )])
                }
                Err(e) => return Err(vec![format!("{}: {e}", folder.display())]),
            }
            let written = files
                .iter()
                .try_for_each(|(file, text)| crate::replace(&folder.join(file), text));
            if let Err(e) = written {
                let _ = std::fs::remove_dir_all(&folder);
                return Err(vec![format!("{}: {e}", folder.display())]);
            }
        }
        // Taken back when the edit is not made: the folder made now, the
        // pin written now, and the kinds as they were.
        let take_back = |service: &mut Service, pinned: Option<Option<String>>| {
            let mut why = Vec::new();
            if let Some(before) = pinned {
                why.extend(crate::trust::unpin(&service.path, before).err());
            }
            if fresh && let Err(e) = std::fs::remove_dir_all(&folder) {
                why.push(format!(
                    "{}: the new kind's folder could not be taken away: {e}",
                    folder.display()
                ));
            }
            service.find_kinds();
            let _ = service.rebuild();
            service.tell_all(&format!("kinds changed {kind}"));
            why
        };
        // Hundreds of kinds and plugins were not touched: a group is there at
        // once, and all are read only when its folder cannot be.
        match fresh.then(|| self.library.take_in(kind, &folder)) {
            Some(Ok(())) => {
                self.kinds_answer.forget();
                self.kinds_read = Some(Instant::now());
                self.specs = self.library.shared_specs();
            }
            _ => self.find_kinds(),
        }
        if !self.library.kinds.contains_key(kind) {
            let mut why: Vec<String> = (self.library.problems.iter())
                .filter(|p| p.contains(kind))
                .cloned()
                .collect();
            why.push(format!("the kind '{kind}' could not be read"));
            why.extend(take_back(self, None));
            return Err(why);
        }
        let pinned = match crate::trust::repin(&self.path, kind, &self.library) {
            Ok(pinned) => pinned,
            Err(mut why) => {
                why.extend(take_back(self, None));
                return Err(why);
            }
        };
        // Clients read the kinds again before the node of it comes.
        self.tell_all(&format!("kinds changed {kind}"));
        let lines: Vec<String> = made.ops.iter().map(ToString::to_string).collect();
        let mut answer = match self.ops_in_turn(&lines) {
            Ok(undo) => undo,
            Err(mut why) => {
                why.extend(take_back(self, pinned));
                return Err(why);
            }
        };
        if !made.layout_ops.is_empty() {
            match self.layout_ops_in_turn(&made.layout_ops) {
                Ok(undo) => answer.extend(undo.iter().map(|op| format!("undo layout {op}"))),
                Err(why) => {
                    let mut why = prefixed("the places of the group were not written", why);
                    why.extend(self.take_ops_back(&answer));
                    why.extend(take_back(self, pinned));
                    return Err(why);
                }
            }
        }
        Ok(answer)
    }

    /// Take back ops this service just made, from the `undo <op>` lines
    /// they were answered with. What could not be taken back is said.
    fn take_ops_back(&mut self, answer: &[String]) -> Vec<String> {
        let undo: Vec<String> = (answer.iter())
            .filter_map(|line| line.strip_prefix("undo "))
            .filter(|line| !line.starts_with("layout "))
            .map(ToString::to_string)
            .collect();
        match self.ops_in_turn(&undo) {
            Ok(_) => Vec::new(),
            Err(why) => prefixed("the patch could not be taken back", why),
        }
    }

    /// `ungroup <node>`: make a node of a kind made of a patch into the
    /// nodes inside it, as one edit (see [`crate::group::ungroup`]). The
    /// kind stays where it is. The patch and the layout change together,
    /// as for [`Self::group`].
    fn ungroup(&mut self, id: &str) -> Result<Vec<String>, Vec<String>> {
        let _turn =
            crate::turn(&self.path).map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        self.catch_up("the node was not ungrouped")?;
        self.save_kept()?;
        let layout_file = crate::layout::file(&self.path);
        let _layout_turn = crate::turn(&layout_file)
            .map_err(|e| vec![format!("{}: {e}", layout_file.display())])?;
        let (_, layout) = self.layout()?;
        let kind = self
            .kind_of(id)
            .ok_or_else(|| vec![format!("no node named '{id}'")])?
            .to_string();
        let inner_layout = match self.library.kinds.get(&kind).and_then(|f| f.dir.as_ref()) {
            Some(dir) if dir.join("patch.oj.layout").is_file() => {
                Some(read_layout(&dir.join("patch.oj.layout"))?.1)
            }
            _ => None,
        };
        let out =
            crate::group::ungroup(&self.patch, &layout, &self.specs, id, inner_layout.as_ref())?;
        layout_after(&layout, &out.layout_ops)
            .map_err(|why| prefixed("the places of the nodes cannot be written", why))?;
        let lines: Vec<String> = out.ops.iter().map(ToString::to_string).collect();
        let mut answer = self.ops_in_turn(&lines)?;
        if !out.layout_ops.is_empty() {
            match self.layout_ops_in_turn(&out.layout_ops) {
                Ok(undo) => answer.extend(undo.iter().map(|op| format!("undo layout {op}"))),
                Err(why) => {
                    let mut why = prefixed("the places of the nodes were not written", why);
                    why.extend(self.take_ops_back(&answer));
                    return Err(why);
                }
            }
        }
        Ok(answer)
    }

    /// `inside <kind> ...`: read or change the patch a kind is made of.
    ///
    /// - With nothing after the kind: its patch, as `is <op>` lines.
    /// - `layout`: its layout inside, as `at <op>` lines.
    /// - `layout <op>`: an op on that layout.
    /// - an op: an op on its patch.
    /// - `in <port line>`, `out <port line>`: a port of the kind, added or
    ///   put in place of the port of that name.
    /// - `remove in <name>`, `remove out <name>`: a port taken away.
    ///
    /// A change is made only to a kind of this project, never in locked
    /// mode, only when the kind's files are what the patch pinned (when it
    /// pins it), and only when the kind still reads and compiles, alone and
    /// as a node, and the patch that runs does too; it is answered like an
    /// op, with `undo inside <kind> ...` lines, and told to everyone as
    /// `inside <kind> ...`. A change of ports is also told as `kinds
    /// changed <kind>`.
    fn inside(&mut self, kind: &str, rest: &str) -> Result<Vec<String>, Vec<String>> {
        let found = self
            .library
            .kinds
            .get(kind)
            .filter(|f| f.spec.patch.is_some())
            .ok_or_else(|| vec![format!("'{kind}' is not a kind made of a patch")])?;
        let layout_file = found.dir.as_ref().map(|dir| dir.join("patch.oj.layout"));
        if rest.is_empty() {
            let inner = Patch::parse(found.inner().unwrap_or(""))
                .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
            return Ok(inner.ops().iter().map(|op| format!("is {op}")).collect());
        }
        if rest == "layout" {
            let Some(file) = layout_file else {
                return Ok(Vec::new());
            };
            let (_, layout) = read_layout(&file)?;
            return Ok(layout.ops().iter().map(|op| format!("at {op}")).collect());
        }
        if let Some(line) = rest.strip_prefix("layout ") {
            crate::trust::may_change_kinds()?;
            let dir = self.own_kind(kind)?;
            let op = Op::parse(line)
                .map_err(|e| vec![e.to_string()])?
                .ok_or_else(|| vec!["empty op".to_string()])?;
            let file = dir.join("patch.oj.layout");
            let (_turn, _, _, undo, still) = change_layout(&file, std::slice::from_ref(&op))?;
            self.tell_all(&format!("inside {kind} layout {op}"));
            for problem in still {
                self.tell_all(&format!("problem {problem}"));
            }
            return Ok(undo
                .iter()
                .map(|op| format!("undo inside {kind} layout {op}"))
                .collect());
        }
        let _turn =
            crate::turn(&self.path).map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        self.change_inside(kind, &[rest.to_string()])
    }

    /// The manifest and the patch of a kind in its folder. What is changed is
    /// what was looked at: files changed from outside since the patch pinned
    /// the kind are not changed, nor pinned, here.
    fn own_files(&self, kind: &str, dir: &Path) -> Result<(String, String), Vec<String>> {
        let read = |file: &str| {
            let path = dir.join(file);
            std::fs::read_to_string(&path).map_err(|e| vec![format!("{}: {e}", path.display())])
        };
        let (manifest, inner) = (read("kind.oj")?, read("patch.oj")?);
        crate::trust::may_change(&self.path, kind, &kinds::patch_identity(&manifest, &inner))?;
        Ok((manifest, inner))
    }

    /// Make the changes `lines` to a kind made of a patch as one edit, as
    /// [`Service::inside`] makes one, with the patch's turn already held.
    fn change_inside(&mut self, kind: &str, lines: &[String]) -> Result<Vec<String>, Vec<String>> {
        crate::trust::may_change_kinds()?;
        let dir = self.own_kind(kind)?;
        // The patch inside is a patch file of its own, which `oj op` writes
        // under its turn: held from reading it to replacing it.
        let inner_file = dir.join("patch.oj");
        let _inner_turn =
            crate::turn(&inner_file).map_err(|e| vec![format!("{}: {e}", inner_file.display())])?;
        let (manifest, inner) = self.own_files(kind, &dir)?;
        // A change of ports is taken whether or not the patch's own history
        // reads back with the kinds known.
        let mut patch = match lines.iter().all(|line| crate::group::of_ports(line)) {
            true => Patch::default(),
            false => Patch::parse_with(&inner, &self.specs)
                .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?,
        };
        let mut ports = false;
        let (mut new_manifest, mut new_inner) = (manifest.clone(), inner.clone());
        let (mut told, mut undo) = (Vec::new(), Vec::new());
        for line in lines {
            let made = crate::group::change(kind, &new_manifest, &mut patch, line, &self.specs)?;
            if let Some(manifest) = made.manifest {
                ports = true;
                new_manifest = manifest;
            }
            match &made.op {
                None => {}
                Some((op, false)) => crate::add_op(&mut new_inner, op),
                // A kind swap that dropped values: the patch as it is now,
                // which reads back the same whether the kinds are known
                // (the swap drops them again) or not (it is not told).
                Some((_, true)) => {
                    new_inner = (patch.ops().iter()).map(|op| format!("{op}\n")).collect();
                }
            }
            told.extend(made.told);
            // Undone last first.
            undo.splice(0..0, made.undo);
        }
        // Only the files that change are written: a change of ports leaves
        // the patch inside as it is.
        let changed: Vec<(&str, &str, &str)> = [
            ("kind.oj", manifest.as_str(), new_manifest.as_str()),
            ("patch.oj", inner.as_str(), new_inner.as_str()),
        ]
        .into_iter()
        .filter(|(_, old, new)| old != new)
        .collect();
        let write = |texts: &[(&str, &str)]| -> Result<(), Vec<String>> {
            for (file, text) in texts {
                crate::replace(&dir.join(file), text)
                    .map_err(|e| vec![format!("{}: {e}", dir.join(file).display())])?;
            }
            Ok(())
        };
        // The kind as the service knew it, kept until the edit is made:
        // refused, the files are put back and this is what runs, whether or
        // not the files could be put back.
        let known = self.library.kinds.get(kind).cloned();
        let put_back = |service: &mut Service, pinned: Option<Option<String>>| -> Vec<String> {
            let mut why = Vec::new();
            if let Some(before) = pinned {
                why.extend(crate::trust::unpin(&service.path, before).err());
            }
            let old: Vec<(&str, &str)> = changed.iter().map(|(f, old, _)| (*f, *old)).collect();
            if let Err(problems) = write(&old) {
                why.extend(prefixed(
                    &format!("the files of '{kind}' could not be put back as they were, and hold the refused change"),
                    problems,
                ));
            }
            if let Some(known) = known.clone() {
                service.library.replace_kind(kind.to_string(), known);
            }
            service.specs = service.library.shared_specs();
            let _ = service.rebuild();
            why
        };
        let new: Vec<(&str, &str)> = changed.iter().map(|(f, _, new)| (*f, *new)).collect();
        if let Err(mut why) = write(&new) {
            why.extend(put_back(self, None));
            return Err(why);
        }
        self.kinds_read = Some(Instant::now());
        if let Err(why) = self.library.reread(kind) {
            let mut why = vec![why];
            why.extend(put_back(self, None));
            return Err(why);
        }
        self.specs = self.library.shared_specs();
        if let Err(mut why) = crate::group::check(kind, &self.specs) {
            why.extend(put_back(self, None));
            return Err(why);
        }
        let pinned = match crate::trust::repin(&self.path, kind, &self.library) {
            Ok(pinned) => pinned,
            Err(mut why) => {
                why.extend(put_back(self, None));
                return Err(why);
            }
        };
        if let Err(mut why) = self.rebuild() {
            why.extend(put_back(self, pinned));
            return Err(why);
        }
        for line in told {
            self.tell_all(&format!("inside {kind} {line}"));
        }
        if ports {
            self.tell_all(&format!("kinds changed {kind}"));
        }
        Ok(undo
            .iter()
            .map(|op| format!("undo inside {kind} {op}"))
            .collect())
    }

    /// Keep a merge log from now on: read the one beside the patch and stamp
    /// what the patch holds that it does not.
    fn start_sync(&mut self) -> Result<(), Vec<String>> {
        if self.sync.is_none() {
            let peer = self.replica()?;
            let text = self.text.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let kept = crate::sync::open(&self.path, &text, &peer, &self.extra)?;
            crate::sync::save(&self.path, &kept.doc).map_err(|e| vec![e.to_string()])?;
            self.sync = Some((kept.doc, kept.clock));
        }
        Ok(())
    }

    fn tell_synced(&mut self, but: Option<u64>, line: &str) {
        let synced: Vec<u64> = self
            .clients
            .iter()
            .filter(|(id, c)| c.synced && Some(**id) != but)
            .map(|(id, _)| *id)
            .collect();
        for client in synced {
            self.tell(client, line);
        }
    }

    /// Stamp what the patch holds that the log does not, and say it to the
    /// clients that sync. Called after every edit made here.
    fn stamp_edits(&mut self) {
        let Some((doc, clock)) = &mut self.sync else {
            return;
        };
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let mut lines = Vec::new();
        for op in diff(&doc.patch_with(&self.specs), &self.patch) {
            let stamped = doc.stamp(&op, clock.tick(now));
            lines.push(format!("stamped {stamped}"));
            doc.merge(stamped);
        }
        if lines.is_empty() {
            return;
        }
        if let Err(e) = crate::sync::save(&self.path, doc) {
            lines.push(format!("problem the merge log was not written: {e}"));
        }
        for line in lines {
            self.tell_synced(None, &line);
        }
    }

    /// Take in an edit that was stamped elsewhere. The log always takes it,
    /// so that every peer ends with the same patch. The engine runs the
    /// result when it compiles, and says the problems when it does not.
    fn merge(&mut self, client: u64, line: &str) -> Result<Vec<String>, Vec<String>> {
        let stamped = Stamped::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["expected: merge <stamped op>".to_string()])?;
        // The patch file and the log are written in this patch's turn, on
        // the file as it is now.
        let _turn =
            crate::turn(&self.path).map_err(|e| vec![format!("{}: {e}", self.path.display())])?;
        self.catch_up("the edit was not merged")?;
        self.save_kept()?;
        self.start_sync()?;
        self.stamp_edits();
        let Some((doc, clock)) = &mut self.sync else {
            return Ok(Vec::new());
        };
        clock.see(&stamped.stamp);
        let pass_on = format!("stamped {stamped}");
        let before = doc.clone();
        if !doc.merge(stamped) {
            return Ok(Vec::new());
        }
        let merged = doc.patch_with(&self.specs);
        let ops = oj_core::diff_with(&self.patch, &merged, &self.specs);
        // The patch file is written before the log. A log that is ahead of
        // its patch would have the next edit undo what was merged; a patch
        // that is ahead of its log only has the edit stamped once more.
        if !ops.is_empty() {
            let mut known = self.text.lock().unwrap_or_else(|e| e.into_inner());
            let mut text = known.clone();
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            for op in &ops {
                text.push_str(&format!("{op}\n"));
            }
            if let Err(e) = crate::replace(&self.path, &text) {
                // Nothing was taken: the log held here is as it was.
                *doc = before;
                return Err(vec![format!("{}: {e}", self.path.display())]);
            }
            *known = text;
        }
        let saved = crate::sync::save(&self.path, doc);
        self.tell_synced(Some(client), &pass_on);
        if let Err(e) = saved {
            self.tell_all(&format!("problem the merge log was not written: {e}"));
        }
        if ops.is_empty() {
            return Ok(Vec::new());
        }
        // Clients are told what a `kind` op drops as ops of their own, as
        // for a swap made here: the file leaves them out, a client that
        // does not know the kinds needs them.
        let mut told = Vec::with_capacity(ops.len());
        let mut patch = self.patch.clone();
        for op in &ops {
            told.push(op.clone());
            if let Ok((dropped, _)) = patch.apply_with(op, &self.specs) {
                told.extend(dropped);
            }
        }
        self.patch = merged;
        let problems = self.rebuild().err().unwrap_or_default();
        self.broken = !problems.is_empty();
        for op in &told {
            self.tell_all(&format!("op {op}"));
        }
        for problem in &problems {
            self.tell_all(&format!("problem {problem}"));
        }
        if self.broken {
            self.tell_all(
                "problem the merged patch does not compile: the engine keeps running the patch as it was, and takes any op that applies",
            );
        }
        Ok(Vec::new())
    }

    /// Stop the job a node runs now, or one that waits its turn
    /// (`cancel <node>`): its worker is ended, the node keeps its outputs,
    /// and everyone hears `job <node> stopped`.
    fn cancel_job(&mut self, node: &str) -> Result<Vec<String>, Vec<String>> {
        self.stage
            .player
            .sandbox
            .cancel_job(node)
            .map_err(|e| vec![e])?;
        self.take_job_news();
        Ok(Vec::new())
    }

    /// Keep a picture (or other bytes) a result of this patch holds as a
    /// blob beside the patch, so that a `picture.file` node can show it
    /// after the history has let it go: a picture as a PNG file, other
    /// bytes as they are. Only a hash a result names is taken. The file is
    /// read, made and written on a thread of its own; everyone hears
    /// `kept <blob> <hash>` once it lies beside the patch.
    fn keep_result(&mut self, client: u64, hex: &str) -> Result<Vec<String>, Vec<String>> {
        let hash = crate::hash::parse_hex(hex).unwrap_or_default();
        if !self.history.names(&hash) {
            return Err(vec![format!(
                "no result of this patch holds {hex}: ask results <node> for the ones it has"
            )]);
        }
        // One at a time: each holds a picture of up to 256 MiB and its PNG.
        if self.keeping_results > 0 {
            return Err(vec![
                "a picture is being kept beside the patch already: ask again once kept is said"
                    .to_string(),
            ]);
        }
        let dir = crate::history::dir(&self.path);
        let own = self.store.own.clone();
        let tell = self.kept_pictures.0.clone();
        let made = std::thread::Builder::new()
            .name("oj-keep-result".to_string())
            .spawn(move || {
                crate::background::give_way();
                let kept = crate::history::file_in(&dir, &hash).and_then(|bytes| {
                    let bytes = match crate::sandbox::picture_size(&bytes) {
                        Some((w, h)) if w > 0 && h > 0 => {
                            crate::png::encode(w, h, &bytes[crate::sandbox::PICTURE_HEAD..])
                        }
                        _ => bytes.to_vec(),
                    };
                    crate::blobs::put_in(&own, &bytes)
                });
                let _ = tell.send((client, hash, kept));
            });
        made.map_err(|e| vec![format!("cannot keep it now: {e}")])?;
        self.keeping_results += 1;
        Ok(vec![format!("keeping {hex}")])
    }

    /// Say the results' pictures that were kept beside the patch since.
    fn take_kept_pictures(&mut self) {
        let done: Vec<KeptPicture> = self.kept_pictures.1.try_iter().collect();
        for (client, hash, kept) in done {
            self.keeping_results = self.keeping_results.saturating_sub(1);
            let hex = crate::hash::hex(&hash);
            match kept {
                Ok(blob) => self.tell_all(&format!("kept {} {hex}", crate::hash::hex(&blob))),
                Err(why) => self.tell(
                    client,
                    &format!("problem the picture {hex} could not be kept beside the patch: {why}"),
                ),
            }
        }
    }

    /// Tell the clients what happened to jobs, and keep what they made in
    /// the history beside the patch. How far a job is, is told at most every
    /// [`JOB_PROGRESS`] for each job, its last word always.
    fn take_job_news(&mut self) {
        use crate::sandbox::{JobNews, Waits};
        self.take_kept_pictures();
        // What the history's writer kept since, off this thread.
        for why in self.history.settle() {
            self.tell_all(&format!(
                "problem a result could not be kept beside the patch: {why}"
            ));
        }
        let now = Instant::now();
        for news in std::mem::take(&mut self.stage.player.sandbox.job_news) {
            match news {
                JobNews::Waiting { node, waits } => {
                    let why = match waits {
                        Waits::Worker => "",
                        Waits::Missing => " missing",
                        Waits::Press => " press",
                    };
                    self.tell_all(&format!("job {node} waiting{why}"))
                }
                JobNews::Started { node, .. } => {
                    self.job_told.insert(
                        node.clone(),
                        JobTold {
                            progress: crate::worker::Updates::new(now + JOB_PROGRESS),
                            word: None,
                        },
                    );
                    self.tell_all(&format!("job {node} started"));
                }
                JobNews::Progress { node, amount, word } => {
                    let told = self.job_told.entry(node.clone()).or_insert(JobTold {
                        progress: crate::worker::Updates::new(now),
                        word: None,
                    });
                    told.progress.pending = Some(amount);
                    // A new word is told at once; a number alone waits its turn.
                    if told.word != word {
                        told.word = word;
                        told.progress.next = now;
                    }
                }
                JobNews::Preview { node, picture } => {
                    // An edit can remove the node between blocks, before
                    // its queued news reaches the clients.
                    let latest = self.stage.player.sandbox.previews.get(&node);
                    if latest.is_some_and(|p| oj_core::Blob::ptr_eq(&p.bytes, &picture.bytes)) {
                        self.tell_all(&format!("job {node} preview {}", preview_name(&picture)));
                    }
                }
                JobNews::Finished(record) => {
                    self.job_told.remove(&record.node);
                    let how = if record.kept { "kept" } else { "ran" };
                    self.tell_all(&format!(
                        "job {} done {how} {:.3}",
                        record.node, record.seconds
                    ));
                    let at = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_or(0, |d| d.as_secs());
                    if let Err(e) = self.history.record(&record, at) {
                        self.tell_all(&format!(
                            "problem the result of {} could not be kept beside the patch: {e}",
                            record.node
                        ));
                    }
                }
                JobNews::Failed { node, reason, .. } => {
                    self.job_told.remove(&node);
                    // One line, with no control character but the new line,
                    // which the quoted text escapes: the reason is the
                    // worker's own words.
                    let reason: String = (reason.chars())
                        .map(|c| if c.is_control() && c != '\n' { ' ' } else { c })
                        .collect();
                    self.tell_all(&format!("job {node} failed {}", Const::Text(reason)));
                }
                JobNews::Stopped { node, .. } => {
                    self.job_told.remove(&node);
                    self.tell_all(&format!("job {node} stopped"));
                }
                JobNews::Would { .. } => {}
            }
        }
        let due: Vec<String> = (self.job_told.iter_mut())
            .filter_map(|(node, told)| {
                let amount = told.progress.take(now, JOB_PROGRESS)?;
                Some(match &told.word {
                    Some(word) => format!("job {node} progress {amount:.3} {word}"),
                    None => format!("job {node} progress {amount:.3}"),
                })
            })
            .collect();
        for line in due {
            self.tell_all(&line);
        }
        self.answer_presses();
    }

    /// Press a node (`make <node>`): a confirm there, which flows on to
    /// every worker's job below it (see [`crate::sandbox::Sandbox::press`]).
    /// Answered once each job it reached came to something, one line each,
    /// nearest first: `making <job> <what>` (see
    /// [`crate::sandbox::Pressed`]). Returns whether an answer waits (no
    /// job below the node: nothing to make, answered at once); refused at
    /// once for a node that is not there or not allowed yet.
    fn press(&mut self, client: u64, node: &str) -> Result<bool, Vec<String>> {
        let jobs = self.stage.player.sandbox.press(node).map_err(|e| vec![e])?;
        if jobs.is_empty() {
            return Ok(false);
        }
        let Some(found) = self.clients.get_mut(&client) else {
            return Ok(true);
        };
        self.presses += 1;
        let id = self.presses;
        found.waiting.push_back(Waiting::now(Wait::Make(id)));
        let jobs = jobs.into_iter().map(|job| (job, None)).collect();
        self.pressing.push((id, client, jobs, Instant::now()));
        // One hold while presses wait to be bound: a press made while they
        // still wait (one that cannot be bound yet, pressed again and
        // again) does not hold every client once more.
        self.press_holds.get_or_insert_with(Instant::now);
        Ok(true)
    }

    /// Answer the presses whose every job came to something: `making
    /// <job> <what>`, one line each. A press whose jobs are all gone is
    /// refused.
    fn answer_presses(&mut self) {
        use crate::sandbox::Pressed;
        self.stage.player.sandbox.presses_late(PRESS_PATIENCE);
        let came = std::mem::take(&mut self.stage.player.sandbox.pressed);
        for (node, what) in came {
            for (_, _, jobs, _) in &mut self.pressing {
                for (job, said) in jobs.iter_mut() {
                    if *job == node && said.is_none() {
                        *said = Some(what);
                    }
                }
            }
        }
        // Each press is answered by its own time, however often its jobs
        // were pressed again since: what has not come to anything waits.
        for (_, _, jobs, since) in &mut self.pressing {
            if since.elapsed() >= PRESS_PATIENCE {
                for (_, said) in jobs.iter_mut().filter(|(_, said)| said.is_none()) {
                    *said = Some(Pressed::Waiting);
                }
            }
        }
        let (answered, open): (Vec<_>, Vec<_>) = std::mem::take(&mut self.pressing)
            .into_iter()
            .partition(|(_, _, jobs, _)| jobs.iter().all(|(_, said)| said.is_some()));
        self.pressing = open;
        for (id, client, jobs, _) in answered {
            let gone = jobs.iter().all(|(_, said)| *said == Some(Pressed::Gone));
            let lines = match gone {
                true => {
                    let names: Vec<&str> = jobs.iter().map(|(job, _)| job.as_str()).collect();
                    vec![
                        format!(
                            "why node '{}' is gone, or no longer a job a worker runs: nothing was made",
                            names.join("', '")
                        ),
                        "refused".to_string(),
                    ]
                }
                false => {
                    let mut lines: Vec<String> = (jobs.iter())
                        .map(|(job, said)| {
                            format!("making {job} {}", said.unwrap_or(Pressed::Gone).word())
                        })
                        .collect();
                    lines.push("ok".to_string());
                    lines
                }
            };
            self.answer_wait(client, |w| *w == Wait::Make(id), lines);
        }
        let clients = &self.clients;
        self.pressing
            .retain(|(_, client, _, _)| clients.contains_key(client));
    }

    /// Turn a node live or not (`live <node> on|off`), on this computer
    /// only: written down beside this computer's other choices (see
    /// [`live_file`]), never in the patch, so that a patch from someone
    /// else, or another person's edit, never makes this computer spend.
    /// Every client hears `live <node> on|off`.
    ///
    /// It holds at once, for this run; it is written down off the engine's
    /// thread (see [`live_writer`]), and whoever asked is answered once it
    /// is: `live <node> on|off`, with `unkept` after it when it could not
    /// be written down (it holds while the patch is served, and is asked
    /// again to keep it past a restart).
    fn latch(&mut self, client: u64, node: &str, on: bool) -> Result<(), Vec<String>> {
        self.stage
            .player
            .sandbox
            .latch(node, on)
            .map_err(|e| vec![e])?;
        // Everyone else hears it as news at once.
        let word = if on { "on" } else { "off" };
        let line = format!("live {node} {word}");
        let others: Vec<u64> = (self.clients.iter())
            .filter(|(id, c)| c.greeted && **id != client)
            .map(|(id, _)| *id)
            .collect();
        for other in others {
            self.tell(other, &line);
        }
        let id = self.live_asked + 1;
        if let Some(found) = self.clients.get_mut(&client) {
            found.waiting.push_back(Waiting::now(Wait::Live(id)));
        }
        self.keep_live(node, on);
        Ok(())
    }

    /// Write down that `node` is live or not, off the engine's thread:
    /// answered with [`Said::LiveKept`], numbered as asked.
    fn keep_live(&mut self, node: &str, on: bool) {
        self.live_asked += 1;
        let id = self.live_asked;
        if self.live_writes.is_none() {
            self.live_writes = live_writer(self.back.clone());
        }
        let write = (id, self.path.clone(), node.to_string(), on);
        let sent = (self.live_writes.as_ref()).is_some_and(|tx| tx.send(write).is_ok());
        if !sent {
            self.live_writes = None;
            let why = "the thread that writes it down could not start".to_string();
            self.live_kept(id, node, on, Err(why));
        }
    }

    /// After an edit: a live node it took away is no longer live on this
    /// computer once the edit is kept, written down too, and everyone
    /// hears `live <node> off`, so that a new node of the same name is not
    /// live. An edit that was refused or taken back keeps them as they
    /// were.
    fn latched_after_edit(&mut self, before: std::collections::HashSet<String>, kept: bool) {
        if !kept {
            let here: std::collections::HashSet<&String> =
                self.stage.player.engine().program().nodes.iter().collect();
            let back: Vec<String> = before.into_iter().filter(|n| here.contains(n)).collect();
            self.stage.player.sandbox.latched.extend(back);
            return;
        }
        let mut gone: Vec<String> = before
            .difference(&self.stage.player.sandbox.latched)
            .cloned()
            .collect();
        gone.sort();
        for node in gone {
            self.tell_all(&format!("live {node} off"));
            self.keep_live(&node, false);
        }
    }

    /// A change of the live nodes was written down, or could not be: the
    /// client that asked for it is answered.
    fn live_kept(&mut self, id: u64, node: &str, on: bool, kept: Result<(), String>) {
        let word = if on { "on" } else { "off" };
        let mut line = format!("live {node} {word}");
        if let Err(why) = kept {
            // It holds while the patch is served; it is not kept.
            self.tell_all(&format!(
                "problem the live node {node} could not be kept: {why}"
            ));
            line.push_str(" unkept");
        }
        let asked: Option<u64> = (self.clients.iter())
            .find(|(_, c)| {
                (c.waiting.iter()).any(|w| w.answer.is_none() && w.what == Wait::Live(id))
            })
            .map(|(client, _)| *client);
        if let Some(client) = asked {
            self.answer_wait(
                client,
                |w| *w == Wait::Live(id),
                vec![line, "ok".to_string()],
            );
        }
    }

    fn output(&self, port: &str) -> Result<Output, Vec<String>> {
        output_slot(
            &self.patch,
            &self.running,
            self.stage.player.engine().program(),
            port,
        )
    }

    /// The picture an output holds now, for a client to show: its size and
    /// its pixels in base64, four bytes a pixel, rows from the top. A
    /// picture with a side longer than `most` is made smaller by leaving
    /// pixels out, so that a large picture is not a line of many megabytes.
    fn pixels(&mut self, port: &str, most: Option<&str>) -> Result<String, Vec<String>> {
        // At most this many answers of at most this side are kept, about
        // 23 MB at their largest.
        const THUMBS: usize = 64;
        const THUMB_SIDE: u32 = 256;
        let most = match most.map(str::parse::<u32>) {
            None => 256,
            Some(Ok(most)) if (1..=1024).contains(&most) => most,
            Some(_) => return Err(vec!["the longest side is a number from 1 to 1024".into()]),
        };
        // A picture a job showed or a result of this patch holds, by hash.
        let hash = crate::hash::parse_hex(port);
        let preview = hash.and_then(|hash| {
            self.stage
                .player
                .sandbox
                .previews
                .values()
                .find(|p| p.hash() == &hash)
                .map(|p| p.bytes.clone())
        });
        let result = hash.filter(|_| preview.is_none());
        let picture = if let Some(hash) = result {
            self.stage.leave();
            if let Some(said) = self.thumbs.borrow().get(&(hash, most)) {
                // Only while a result still names it.
                if self.history.names(&hash) {
                    return Ok(said.clone());
                }
            }
            Some(self.history.file(&hash).map_err(|e| vec![e])?)
        } else if let Some(preview) = preview {
            self.stage.leave();
            Some(preview)
        } else {
            let Output { slot, ty, .. } = self.output(port)?;
            if ty != "picture" {
                self.stage.leave();
                return Err(vec![format!("{port} has the type '{ty}', not picture")]);
            }
            let blob = self.stage.player.engine().blob(slot).cloned();
            self.stage.leave();
            blob
        };
        let blob = picture.as_deref().unwrap_or_default();
        let (width, height) = crate::sandbox::picture_size(blob)
            .ok_or_else(|| vec![format!("{port} does not hold a picture that can be shown")])?;
        if width == 0 || height == 0 {
            return Ok(format!("pixels {port} 0x0"));
        }
        let rgba = &blob[crate::sandbox::PICTURE_HEAD..];
        let by = width.max(height).div_ceil(most).max(1);
        let (wide, high) = (width.div_ceil(by), height.div_ceil(by));
        let mut small = Vec::with_capacity((wide * high * 4) as usize);
        for y in 0..high {
            for x in 0..wide {
                let at = (y as usize * by as usize * width as usize + x as usize * by as usize) * 4;
                small.extend_from_slice(&rgba[at..at + 4]);
            }
        }
        let said = format!(
            "pixels {port} {wide}x{high} {}",
            oj_core::base64::encode(&small)
        );
        if let Some(hash) = result.filter(|_| most <= THUMB_SIDE) {
            let mut thumbs = self.thumbs.borrow_mut();
            if thumbs.len() >= THUMBS {
                thumbs.clear();
            }
            thumbs.insert((hash, most), said.clone());
        }
        Ok(said)
    }

    /// `hash <node.port> <sha256>`: the hash of the bytes a picture, text or
    /// bytes output holds now, as a result's line names an input it came
    /// from (`picture:<hash>:...`), or `-` when it holds none. A client
    /// compares it with a take's input to know that going back costs nothing.
    ///
    /// The answer is said at once when the bytes are none or were hashed
    /// already (Some). Otherwise they are hashed on the fetching thread, as
    /// they are now (the engine never changes bytes it holds, it replaces
    /// them), and the answer is said in its turn (None): a picture 4096
    /// square is 64 MiB, a quarter of a second to hash, which the sound
    /// cannot wait for.
    fn hash_of(&mut self, client: u64, port: &str) -> Result<Option<String>, Vec<String>> {
        let Output { slot, ty, .. } = self.output(port)?;
        let engine = self.stage.player.engine();
        let Some(blob) = engine.blob(slot) else {
            return Err(vec![format!("{port} has the type '{ty}', not bytes")]);
        };
        if blob.is_empty() {
            return Ok(Some(format!("hash {port} -")));
        }
        let known = self.hashes.borrow();
        if let Some((_, hash)) = known.iter().find(|(held, _)| Arc::ptr_eq(held, blob)) {
            return Ok(Some(format!("hash {port} {}", crate::hash::hex(hash))));
        }
        drop(known);
        let blob = blob.clone();
        let asked = Asked::Hash(port.to_string());
        let wait = self.wait_for_bytes(client, port, [0; 32], Fetched::Read(blob), 0, asked);
        wait.map(|()| None)
    }

    /// Keep the hash made of `blob` for the next `hash` of the same bytes.
    /// At most four are kept, the oldest let go first.
    fn remember_hash(&mut self, blob: oj_core::Blob, hash: [u8; 32]) {
        let mut known = self.hashes.borrow_mut();
        if known.iter().any(|(held, _)| Arc::ptr_eq(held, &blob)) {
            return;
        }
        if known.len() >= 4 {
            known.remove(0);
        }
        known.push((blob, hash));
    }

    /// What an output holds or carries now, as it is written in a `value` line.
    fn read(&mut self, port: &str) -> Result<String, Vec<String>> {
        let Output { slot, ty, node, at } = self.output(port)?;
        let refuse = |why: String| vec![why];
        if matches!(slot, Slot::Stream(_) | Slot::Event(_)) {
            let heard = self.stage.player.listen(node, at, ty == "note");
            return heard.ok_or_else(|| refuse(format!("{port} is not on the audio clock")));
        }
        let engine = self.stage.player.engine();
        Ok(match (slot, ty.as_str()) {
            (slot @ Slot::Value(_), _) => engine.value(slot).unwrap_or(0.0).to_string(),
            (slot @ Slot::Colour(_), _) => {
                let [r, g, b, a] = engine.colour(slot).unwrap_or_default();
                format!("{r},{g},{b},{a}")
            }
            (slot @ Slot::Blob(_), ty) => {
                let blob = engine.blob(slot).map(|b| &b[..]).unwrap_or_default();
                match (ty, crate::sandbox::picture_size(blob)) {
                    ("text", _) => {
                        Const::Text(String::from_utf8_lossy(blob).into_owned()).to_string()
                    }
                    ("picture", Some((width, height))) => format!("picture {width}x{height}"),
                    _ => format!("{ty} {} bytes", blob.len()),
                }
            }
            (Slot::Stream(_) | Slot::Event(_), _) => String::new(),
        })
    }

    /// What was in a stream output from a frame on: every sample of it, for
    /// one who keeps it. `input` is what the sound input hears, with no node
    /// for it.
    fn tap(&mut self, port: &str, since: &str) -> Result<String, Vec<String>> {
        let since = match since {
            "" => u64::MAX,
            said => said
                .parse()
                .map_err(|_| vec![format!("'{said}' is not a frame, a whole number")])?,
        };
        if port == "input" {
            if self.stage.input.is_none() {
                return Err(vec!["no sound input is open".to_string()]);
            }
            let rate = self.stage.rate;
            let piece = self.stage.ear.listen(since, rate);
            self.stage.leave();
            return Ok(format!("tap input {}", piece.say(rate)));
        }
        let Output { node, at, .. } = self.output(port)?;
        let (rate, heard) = (self.stage.rate, self.stage.player.overhear(node, at, since));
        // Two seconds take some milliseconds to write down: the sound does
        // not wait for that.
        self.stage.leave();
        heard
            .map(|piece| format!("tap {port} {}", piece.say(rate)))
            .ok_or_else(|| vec![format!("{port} is no stream on the audio clock")])
    }

    /// A `pour` request: sound for a stream input nothing is wired into, as
    /// 32-bit floats in base64, mono at the rate the patch runs at, or `stop`
    /// to let go of what waits. `output` is the main output, over all it plays;
    /// `heard` is the same for a sound that is heard by itself, left and right
    /// in turn.
    /// Playing is not editing, as for a note.
    /// Have an instrument under the keys of the devices without putting it in
    /// the patch: `off`, or its kind, `pads` when they play it too, how loud
    /// it is and what its inputs are set to; after `through` stands an effect
    /// it is heard through, with its own, or after `sound` which of its sounds
    /// a plugin plays.
    fn trial(
        &mut self,
        client: u64,
        words: &[&str],
        line: &str,
    ) -> Result<Vec<String>, Vec<String>> {
        let (kind, sets) = match words {
            ["off"] => {
                if self.trier == Some(client) {
                    self.leave_trial();
                }
                return Ok(Vec::new());
            }
            [kind, sets @ ..] if !kind.contains('=') => (*kind, sets),
            _ => {
                return Err(vec![
                    "expected trial <kind> [pads] [level=<n>] [<input>=<value> ...] [through <kind> [<input>=<value> ...] | sound \"<file>\" \"<key>\"], or trial off"
                        .into(),
                ])
            }
        };
        let (sets, sound) = match sets.iter().position(|word| *word == "sound") {
            Some(at) => match texts(rest_of(line, at + 3)).as_deref() {
                Some([file, key]) => (&sets[..at], Some([file.clone(), key.clone()])),
                _ => {
                    return Err(vec![
                        "expected: sound \"<file>\" \"<key>\", as `sounds` says them".into(),
                    ])
                }
            },
            None => (sets, None),
        };
        let (pads, sets) = match sets {
            ["pads", sets @ ..] => (true, sets),
            sets => (false, sets),
        };
        let (level, sets) = match sets.split_first() {
            Some((first, rest)) if first.starts_with("level=") => {
                let level = first["level=".len()..]
                    .parse()
                    .ok()
                    .filter(|n: &f32| n.is_finite());
                (
                    level.ok_or_else(|| vec!["level is a number from 0 to 1".to_string()])?,
                    rest,
                )
            }
            _ => (1.0, sets),
        };
        let (sets, through) = match sets.iter().position(|word| *word == "through") {
            Some(at) => (&sets[..at], Some(&sets[at + 1..])),
            None => (sets, None),
        };
        let through = match through {
            Some([effect, sets @ ..]) => Some((*effect, sets.join(" "))),
            Some([]) => return Err(vec!["through what kind?".into()]),
            None => None,
        };
        let through = through
            .as_ref()
            .map(|(effect, sets)| (*effect, sets.as_str()));
        let rate = self.stage.rate;
        // It is made ready while the patch plays on.
        self.stage.leave();
        let how = (pads, level);
        let sets = sets.join(" ");
        if let Some([file, key]) = &sound
            && self.trier == Some(client)
            && let Some(open) = self.stage.trials.last_mut().filter(|t| t.is(kind, &sets))
        {
            open.sound(file, key).map_err(|why| vec![why])?;
            return Ok(vec![format!("trial {kind}")]);
        }
        self.stage.leave();
        let mut made = Trial::new(&self.library, &self.path, rate, kind, &sets, through, how)?;
        if let Some([file, key]) = &sound {
            made.sound(file, key).map_err(|why| vec![why])?;
        }
        self.open_midi();
        self.leave_trial();
        self.clear_trials();
        let trials = &mut self.stage.trials;
        // More at once than have room: the oldest is cut.
        let cut = (trials.len() == crate::trial::MOST).then(|| trials.remove(0));
        trials.push(made);
        self.trials = trials.len();
        self.stage.leave();
        drop(cut);
        self.trier = Some(client);
        Ok(vec![format!("trial {kind}")])
    }

    /// Nobody tries an instrument any more: the keys are the patch's again.
    fn leave_trial(&mut self) {
        if self.trier.take().is_some() {
            self.stage.trials.iter_mut().for_each(Trial::leave);
        }
    }

    /// Let go of those that fell silent, while the patch plays on.
    fn clear_trials(&mut self) {
        if self.trials == 0 || (self.trials == 1 && self.trier.is_some()) {
            return;
        }
        let trials = &mut self.stage.trials;
        let over = trials
            .iter()
            .position(Trial::over)
            .map(|n| trials.remove(n));
        self.trials = trials.len();
        self.stage.leave();
        drop(over);
    }

    fn pour(&mut self, port: &str, sound: &str) -> Result<String, Vec<String>> {
        let refuse = |why: String| vec![why];
        let samples: Option<Vec<f32>> = match sound {
            "stop" => None,
            sound => {
                let bytes = oj_core::base64::decode(sound);
                let whole = bytes.filter(|bytes| bytes.len() % 4 == 0);
                let bytes = whole.ok_or_else(|| {
                    refuse("expected 32-bit floats in base64, or stop".to_string())
                })?;
                let (each, _) = bytes.as_chunks::<4>();
                Some(each.iter().map(|b| f32::from_le_bytes(*b)).collect())
            }
        };
        if port == "heard" {
            let rate = self.stage.rate;
            let sides = &mut self.stage.heard;
            if samples.is_none() {
                sides.iter_mut().for_each(oj_core::pour::Voice::hush);
            }
            let samples = samples.unwrap_or_default();
            for (at, side) in sides.iter_mut().enumerate() {
                let own: Vec<f32> = samples.iter().skip(at).step_by(2).copied().collect();
                if !side.add(&own, rate as f32) {
                    let most = oj_core::pour::MOST;
                    return Err(refuse(format!("{most} seconds wait there already")));
                }
            }
            return Ok(format!("pour heard {rate} {}", sides[0].waits()));
        }
        if port == "output" {
            let rate = self.stage.rate;
            let voice = &mut self.stage.voice;
            if samples.is_none() {
                voice.hush();
            }
            if !voice.add(&samples.unwrap_or_default(), rate as f32) {
                let most = oj_core::pour::MOST;
                return Err(refuse(format!("{most} seconds wait there already")));
            }
            return Ok(format!("pour output {rate} {}", voice.waits()));
        }
        let (node, name) = port
            .rsplit_once('.')
            .ok_or_else(|| refuse(format!("expected <node>.<port>, found '{port}'")))?;
        let kind = self.played_kind(node).map_err(refuse)?;
        let reached = crate::group::reached(&self.running, node, &kind, name, "audio");
        let mut waits = 0;
        for at in reached.map_err(refuse)? {
            let player = &mut self.stage.player;
            waits = (player.pour(&at.node, at.input, samples.as_deref())).ok_or_else(|| {
                refuse(format!(
                    "{port} takes no sound now: something is wired into it, or {} seconds wait there already",
                    oj_core::pour::MOST
                ))
            })?;
        }
        Ok(format!("pour {port} {} {waits}", self.stage.rate))
    }

    /// Say what changed on the watched ports.
    fn report(&mut self) {
        let mut distinct: Vec<String> = Vec::new();
        for c in self.clients.values() {
            for (port, _) in &c.watches {
                if !distinct.iter().any(|p| p == port) {
                    distinct.push(port.clone());
                }
            }
        }
        if distinct.is_empty() {
            return;
        }
        let mut values: HashMap<String, String> = HashMap::with_capacity(distinct.len());
        for port in distinct {
            // A port whose node is gone says nothing until it is back.
            if let Ok(now) = self.read(&port) {
                values.insert(port, now);
            }
        }
        // Release the audio stage before formatting lines and writing to clients.
        self.stage.leave();
        let mut lines = Vec::new();
        for (&client, c) in &mut self.clients {
            for (port, last) in &mut c.watches {
                let Some(now) = values.get(port) else {
                    continue;
                };
                if last.as_deref() != Some(now.as_str()) {
                    lines.push((client, format!("value {port} {now}")));
                    *last = Some(now.clone());
                }
            }
        }
        for (client, line) in lines {
            self.tell(client, &line);
        }
    }
}

const CLOCK_FORM: &str = "expected clock [from|to|off \"<name>\"]";

/// A line without its first `words` words, as it was written: a name may
/// hold two spaces.
fn rest_of(line: &str, words: usize) -> &str {
    (0..words).fold(line.trim_start(), |rest, _| {
        let rest = rest.split_once(char::is_whitespace);
        rest.map_or("", |(_, rest)| rest.trim_start())
    })
}

/// The paths a request ends with, each a text in quotes.
fn paths(line: &str) -> Option<Vec<PathBuf>> {
    Some(texts(line)?.into_iter().map(PathBuf::from).collect())
}

/// The quoted texts of a line, when it is nothing else.
fn texts(line: &str) -> Option<Vec<String>> {
    let words = oj_core::words(line).into_iter();
    let read = |word| match Const::parse(word) {
        Ok(Const::Text(text)) => Some(text),
        _ => None,
    };
    words.map(read).collect()
}

/// Where an output lies in a compiled program, its type, and which output
/// of which node there it is.
pub struct Output {
    /// Where it lies.
    pub slot: Slot,
    /// The type of its port.
    pub ty: String,
    /// The node in the program.
    pub node: u32,
    /// Which of the node's outputs it is.
    pub at: usize,
}

/// Where the output `<node>.<port>` of a patch lies in its compiled program,
/// and its type. An output of a kind made of a patch is the output inside
/// that it comes from, however deep that is.
pub fn output_slot(
    patch: &Patch,
    kinds: &Kinds,
    program: &oj_core::Program,
    port: &str,
) -> Result<Output, Vec<String>> {
    let refuse = |why: String| vec![why];
    let (node, name) = match program.leads.get(port) {
        Some(inside) => (inside.node.as_str(), inside.port.as_str()),
        None => port
            .rsplit_once('.')
            .ok_or_else(|| refuse(format!("expected <node>.<port>, found '{port}'")))?,
    };
    let step = program
        .all_steps()
        .find(|step| program.nodes[step.node as usize] == node)
        .ok_or_else(|| {
            refuse(match patch.node(node) {
                Some(made) => format!(
                    "node '{node}' is of the kind '{}', which is made of a patch and has \
                     no output '{name}'",
                    made.kind
                ),
                None => format!("there is no node '{node}'"),
            })
        })?;
    let kind = &program.kinds[step.kind as usize];
    let outs = &kinds
        .get(kind)
        .ok_or_else(|| refuse(format!("kind '{kind}' is not known")))?
        .outs;
    let at = outs.iter().position(|p| p.name == name).ok_or_else(|| {
        let names: Vec<&str> = outs.iter().map(|p| p.name.as_str()).collect();
        refuse(format!(
            "kind '{kind}' has no output '{name}' (it has: {})",
            names.join(", ")
        ))
    })?;
    Ok(Output {
        slot: step.outs[at],
        ty: outs[at].ty.clone(),
        node: step.node,
        at,
    })
}

/// The song's text as the engine knows it, for a render to take, without
/// waiting: the thread that looks at files holds it at each look, for longer
/// while a save may still be being written, and the engine never waits on
/// that. `None` while it is held: the render's own thread waits for it.
fn song_now(known: &Mutex<String>) -> Option<String> {
    match known.try_lock() {
        Ok(text) => Some(text.clone()),
        Err(std::sync::TryLockError::Poisoned(e)) => Some(e.into_inner().clone()),
        Err(std::sync::TryLockError::WouldBlock) => None,
    }
}

/// A refusal as it is said: a `why` line for each line of each reason, and
/// `refused`.
fn refusal(reasons: Vec<String>) -> Vec<String> {
    let mut lines: Vec<String> = (reasons.iter())
        .flat_map(|reason| reason.lines().map(|line| format!("why {line}")))
        .collect();
    lines.push("refused".to_string());
    lines
}

/// The answer to a `hash`, made on the fetching thread: the hash of the
/// bytes the output held when it was asked, unless nobody waits for it.
fn hashed(fetch: &Fetch) -> Result<[u8; 32], Vec<String>> {
    if !fetch.wanted.load(Ordering::SeqCst) {
        return Err(vec!["nobody waits for that hash any more".to_string()]);
    }
    match &fetch.bytes {
        Fetched::Read(blob) => Ok(crate::hash::of(blob)),
        _ => Err(vec!["only bytes an output holds are hashed".to_string()]),
    }
}

/// The answer to a fetch, made on the fetching thread: the bytes read from
/// their file and checked against their hash when they were not read
/// already, as `blob <hash> <size> <offset> <base64>` lines of
/// [`crate::blobs::PIECE`] bytes each.
fn fetched(fetch: &Fetch) -> Result<Vec<String>, Vec<String>> {
    if fetch.asked == Asked::Sound {
        return sound_of(fetch);
    }
    let hex = &fetch.hex;
    // Nobody waits for it any more: nothing is read.
    let unwanted = || vec![format!("nobody waits for blob {hex} any more")];
    if !fetch.wanted.load(Ordering::SeqCst) {
        return Err(unwanted());
    }
    if let (Asked::There, Fetched::File(file)) = (&fetch.asked, &fetch.bytes) {
        let whole = crate::blobs::read_checked(file, &fetch.hash).is_ok();
        return Ok(vec![format!(
            "{} {hex}",
            if whole { "kept" } else { "keeping" }
        )]);
    }
    let read;
    let blob: &[u8] = match &fetch.bytes {
        Fetched::Read(blob) => blob,
        Fetched::File(file) => {
            let lacking = || vec![format!("the bytes of blob {hex} are not here either")];
            let size = std::fs::metadata(file).map_err(|_| lacking())?.len();
            if size > oj_core::abi::MAX_BLOB as u64 {
                return Err(lacking());
            }
            read = std::fs::read(file).map_err(|_| lacking())?;
            if !fetch.wanted.load(Ordering::SeqCst) {
                return Err(unwanted());
            }
            if crate::hash::of(&read) != fetch.hash {
                return Err(lacking());
            }
            &read
        }
        Fetched::Result(dir) => {
            read = crate::history::file_in(dir, &fetch.hash)
                .map_err(|e| vec![e])?
                .to_vec();
            &read
        }
    };
    if blob.is_empty() {
        return Ok(vec![format!("blob {hex} 0 0")]);
    }
    let pieces = blob.chunks(crate::blobs::PIECE).enumerate();
    let lines = pieces.map(|(i, piece)| {
        let offset = i * crate::blobs::PIECE;
        let text = oj_core::base64::encode(piece);
        format!("blob {hex} {} {offset} {text}", blob.len())
    });
    Ok(lines.collect())
}

impl Sent {
    /// Check the bytes against their hash and write them down.
    fn keep(self) -> Kept {
        let made = match crate::blobs::put_named(&self.own, &self.hash, &self.bytes) {
            Ok(true) => Ok(()),
            Ok(false) => Err(format!(
                "blob {}: the bytes that came are not the ones its hash names, so they are let go",
                crate::hash::hex(&self.hash)
            )),
            Err(why) => Err(why),
        };
        Kept {
            client: self.client,
            id: self.id,
            hash: self.hash,
            size: self.bytes.len(),
            // Bytes for the library alone are not held in memory: no input reads them.
            made: made.map(|()| self.named.then(|| oj_core::Blob::from(self.bytes))),
        }
    }
}

/// The answer to a `song sound`, made on the fetching thread: the bytes
/// read and checked against their hash when they were not read already,
/// then decoded for what the song says of them.
fn sound_of(fetch: &Fetch) -> Result<Vec<String>, Vec<String>> {
    let hex = &fetch.hex;
    if !fetch.wanted.load(Ordering::SeqCst) {
        return Err(vec![format!("nobody waits for blob {hex} any more")]);
    }
    let read;
    let bytes: &[u8] = match &fetch.bytes {
        Fetched::Read(blob) => blob,
        Fetched::File(file) => {
            let damaged = || vec![format!("{} is damaged", file.display())];
            let size = std::fs::metadata(file).map_err(|_| damaged())?.len();
            if size > oj_core::abi::MAX_BLOB as u64 {
                return Err(damaged());
            }
            read = std::fs::read(file).map_err(|_| damaged())?;
            if crate::hash::of(&read) != fetch.hash {
                return Err(damaged());
            }
            &read
        }
        Fetched::Result(_) => return Err(vec!["a result is no sound of the song".to_string()]),
    };
    let kept = crate::timeline::kept(fetch.hash, "", bytes)
        .map_err(|why| vec![format!("blob {hex} is no sound the song plays: {why}")])?;
    Ok(vec![format!(
        "sound {hex} frames={} rate={} channels={} peaks={}",
        kept.frames,
        kept.rate,
        kept.channels,
        Const::Text(kept.peaks)
    )])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_finds_the_file_only_once_it_is_whole() {
        let dir = std::env::temp_dir().join(format!("oj-in-place-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = dir.join("p.oj.sock");
        let made = put_in_place(&at, |new| {
            std::fs::write(new, "half")?;
            assert!(!at.exists(), "it is not there while it is made");
            std::fs::write(new, "whole")
        });
        assert!(made.is_ok());
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "whole");
        // One that fails leaves the one before, and nothing beside it.
        let failed = put_in_place(&at, |new| {
            std::fs::write(new, "half")?;
            Err::<(), _>(std::io::Error::other("no"))
        });
        assert!(failed.is_err());
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "whole");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_routes_of_a_patch_whose_path_holds_a_tab_are_replaced_whole() {
        let odd = "/songs/a\tb.oj";
        let text = format!("click\tHeadphones\t{odd}\nmain\tSpeakers\t/songs/c.oj\n");
        assert_eq!(
            text.lines().filter_map(route_line).next(),
            Some(("click", "Headphones", odd))
        );
        // Written again with no route, its line goes; the other patch's stays.
        assert_eq!(routes_but(&text, odd), ["main\tSpeakers\t/songs/c.oj"]);
        assert_eq!(routes_but(&text, "b.oj"), text.lines().collect::<Vec<_>>());
    }

    #[test]
    fn the_answer_to_kinds_is_made_once_and_reads_nothing_after() {
        let root = std::env::temp_dir().join(format!("oj-kept-kinds-{}", std::process::id()));
        let dir = root.join("kinds/test.work");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("kind.oj"),
            "kind test.work\nclock job\nworker python3 worker.py\nout v value\n",
        )
        .unwrap();
        std::fs::write(dir.join("README.md"), "A test kind.\n").unwrap();
        let library = Library::discover(&[root.join("kinds")]);
        assert!(
            library.kinds.contains_key("test.work"),
            "{:?}",
            library.problems
        );
        let patch = root.join("p.oj");
        std::fs::write(
            crate::trust::pins_file(&patch),
            format!("pin test.work {}\n", "0".repeat(64)),
        )
        .unwrap();
        let allowed = BTreeSet::from(["test.work".to_string()]);
        let mut kept = KindsAnswer::default();
        let mut reads = 0;
        let mut ask = |kept: &mut KindsAnswer| {
            kept.lines(|| {
                reads += 1;
                kinds_lines(
                    &library,
                    &crate::trust::pinned(&patch),
                    &allowed,
                    &BTreeMap::new(),
                )
            })
        };
        let first = ask(&mut kept);
        let work = first
            .iter()
            .find(|l| l.contains("\"id\":\"test.work\""))
            .unwrap();
        assert!(
            work.contains("\"allowed\":true") && work.contains("\"pinned\":true"),
            "{work}"
        );
        // Its folder and the pins gone: the answer is the kept one, so
        // nothing was read or hashed for it.
        std::fs::remove_dir_all(&root).unwrap();
        for _ in 0..1000 {
            assert_eq!(ask(&mut kept), first);
        }
        // Forgotten (the kinds, pins or grants changed): made again, from
        // what is known now, still without hashing the folder.
        kept.forget();
        let again = ask(&mut kept);
        assert!(again
            .iter()
            .any(|l| l.contains("\"id\":\"test.work\"") && !l.contains("\"pinned\":true")));
        assert_eq!(reads, 2);
    }

    #[test]
    fn hashes_not_made_yet_hold_bounded_bytes_each_output_counted_once() {
        let mut queue = FetchQueue::default();
        let big = oj_core::Blob::from(vec![0u8; 200 << 20]);
        let other = oj_core::Blob::from(vec![1u8; 100 << 20]);
        // The first is taken whatever its size; the same bytes again cost
        // nothing more.
        assert!(queue.hash(1, "a.picture", big.clone()));
        assert!(queue.hash(2, "a.picture", big.clone()));
        assert_eq!(queue.hashing_bytes, 200 << 20);
        // 300 MiB would be more than is held at once: refused.
        assert!(!queue.hash(3, "b.picture", other.clone()));
        assert_eq!(
            queue.hashed(2).map(|(port, _)| port).as_deref(),
            Some("a.picture")
        );
        // The bytes are held until the last ask that holds them is done.
        queue.done(1);
        assert_eq!(queue.hashing_bytes, 200 << 20);
        queue.done(2);
        assert_eq!((queue.hashing_bytes, queue.hashing.len()), (0, 0));
        assert!(queue.hash(3, "b.picture", other));
        // One nobody waits for any more is passed over and lets its bytes go.
        let wanted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        queue.waiting.push_back(Fetch {
            client: 7,
            id: 3,
            hex: "b.picture".into(),
            hash: [0; 32],
            bytes: Fetched::Read(big),
            asked: Asked::Hash("b.picture".into()),
            cost: 0,
            wanted,
        });
        assert!(queue.next().is_none());
        assert_eq!((queue.hashing_bytes, queue.hashed(3).is_none()), (0, true));
    }

    #[test]
    fn the_fetching_thread_is_given_as_many_bytes_as_there_is_room_for() {
        let mut queue = FetchQueue::default();
        let mut wanted = Vec::new();
        for (id, cost) in [(1, 200 << 20), (2, 40 << 20), (3, 300 << 20), (4, 1)] {
            let flag = Arc::new(std::sync::atomic::AtomicBool::new(true));
            wanted.push(flag.clone());
            queue.waiting.push_back(Fetch {
                client: 7,
                id,
                hex: String::new(),
                hash: [0; 32],
                bytes: Fetched::Read(oj_core::Blob::from(Vec::new())),
                asked: Asked::Bytes,
                cost,
                wanted: flag,
            });
        }
        let given = |queue: &mut FetchQueue| {
            std::iter::from_fn(|| queue.next())
                .map(|f| f.id)
                .collect::<Vec<_>>()
        };
        // 240 MiB fit; the 300 MiB after them waits, and so does the one
        // after it, in its turn.
        assert_eq!(given(&mut queue), [1, 2]);
        queue.done(1);
        assert_eq!(given(&mut queue), Vec::<u64>::new());
        // Alone, a fetch larger than the room is given all the same.
        queue.done(2);
        assert_eq!(given(&mut queue), [3]);
        // One nobody waits for any more is passed over and costs nothing.
        wanted[3].store(false, Ordering::SeqCst);
        queue.done(3);
        assert_eq!(given(&mut queue), Vec::<u64>::new());
        assert_eq!((queue.bytes, queue.waiting.len()), (0, 0));
        // Done twice is done once.
        queue.done(3);
        assert_eq!(queue.bytes, 0);
    }

    #[test]
    fn a_render_is_either_cancelled_or_kept_never_both() {
        // Cancelled first: it is not kept, and saying so again is no harm.
        let fate = Fate::default();
        assert!(fate.cancel());
        assert!(!fate.keep());
        assert!(fate.cancel());
        assert!(fate.cancelled());
        // Kept first: a cancel that comes after is refused.
        let fate = Fate::default();
        assert!(fate.keep());
        assert!(!fate.cancel());
        assert!(!fate.cancelled());
        // From two threads at once, many times: one or the other wins.
        for _ in 0..200 {
            let fate = Arc::new(Fate::default());
            let other = fate.clone();
            let keeper = std::thread::spawn(move || other.keep());
            let cancelled = fate.cancel();
            let kept = keeper.join().unwrap();
            assert!(cancelled != kept, "cancelled {cancelled}, kept {kept}");
        }
    }

    #[test]
    fn a_render_takes_the_song_without_waiting_for_a_save_being_read() {
        let known = Arc::new(Mutex::new("node song song\n".to_string()));
        assert_eq!(song_now(&known).unwrap(), "node song song\n");
        // The thread that looks at files holds it while it reads a save.
        let held = known.clone();
        let (holding, wait) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let looker = std::thread::spawn(move || {
            let _text = held.lock().unwrap();
            holding.send(()).unwrap();
            let _ = released.recv();
        });
        wait.recv().unwrap();
        // Not waited for: said at once, while it is still held.
        assert_eq!(song_now(&known), None);
        release.send(()).unwrap();
        looker.join().unwrap();
        assert_eq!(song_now(&known).unwrap(), "node song song\n");
    }

    #[test]
    fn a_save_of_the_song_not_taken_in_is_waited_for_without_waiting() {
        let now = Instant::now();
        let mut seen = None;
        let known = "node song song\n";
        // Known, or no file: nothing to wait for.
        assert_eq!(
            settled_save(Some(known.into()), known, &mut seen, now),
            Some(false)
        );
        assert_eq!(settled_save(None, known, &mut seen, now), Some(false));
        // A save not taken in yet is waited for, a block at a time, until
        // it has read the same for a while; one still changing, longer.
        let saved = "node song song name=\"S\"\n".to_string();
        assert_eq!(
            settled_save(Some(saved.clone()), known, &mut seen, now),
            None
        );
        let soon = now + SAVE_SETTLES / 2;
        assert_eq!(
            settled_save(Some(saved.clone()), known, &mut seen, soon),
            None
        );
        let later = now + SAVE_SETTLES;
        let more = format!("{saved}node t track\n");
        assert_eq!(
            settled_save(Some(more.clone()), known, &mut seen, later),
            None
        );
        assert_eq!(
            settled_save(Some(more.clone()), known, &mut seen, later + SAVE_SETTLES),
            Some(true)
        );
        assert!(seen.is_none());
    }

    #[test]
    fn a_save_read_again_after_half_a_character_is_waited_for_from_then() {
        let now = Instant::now();
        let (mut seen, mut unreadable) = (None, None);
        let known = "node song song\n";
        let saved = "node song song name=\"S\"\n".to_string();
        let mut look = |read: Option<&str>, at| {
            let read = Ok(read.map(str::to_string));
            look_at(read, known, &mut seen, &mut unreadable, at)
        };
        assert_eq!(look(Some(&saved), now), None);
        // Half a character, and then the same text again a while later: it
        // has read the same only since then.
        assert_eq!(look(None, now + SAVE_SETTLES / 2), None);
        let back = now + SAVE_SETTLES * 2;
        assert_eq!(look(Some(&saved), back), None);
        assert_eq!(look(Some(&saved), back + SAVE_SETTLES), Some(Ok(true)));
        // Never text for long enough, it cannot be read.
        assert_eq!(look(None, back), None);
        assert!(matches!(look(None, back + SAVE_GIVES_UP), Some(Err(_))));
    }

    #[test]
    fn a_song_file_emptied_by_a_save_is_waited_for_before_a_take_is_written() {
        let now = Instant::now();
        let (mut seen, mut unreadable) = (None, None);
        let known = "node song song\n";
        let mut look = |read: &str, at| {
            let read = Ok(Some(read.to_string()));
            look_at(read, known, &mut seen, &mut unreadable, at)
        };
        // Emptied, and held up before it is written: not a save yet.
        assert_eq!(look("", now), None);
        assert_eq!(look("", now + SAVE_SETTLES * 4), None);
        assert_eq!(look("", now + SAVE_GIVES_UP / 2), None);
        // Written: that is the save, once it reads the same for a while.
        let saved = "node song song name=\"S\"\n";
        let at = now + SAVE_GIVES_UP / 2 + SAVE_SETTLES;
        assert_eq!(look(saved, at), None);
        assert_eq!(look(saved, at + SAVE_SETTLES), Some(Ok(true)));
        // A song emptied for good is its save, after a while.
        let later = now + SAVE_GIVES_UP * 2;
        assert_eq!(look("", later), None);
        let gone = later + SAVE_GIVES_UP;
        assert_eq!(look("", gone), None);
        assert_eq!(look("", gone + SAVE_SETTLES), Some(Ok(true)));
    }

    fn null(device: &str) -> sound::Settings {
        sound::Settings {
            device: Some(device.into()),
            latency_ms: 40.0,
            ..sound::Settings::default()
        }
    }

    #[test]
    fn a_kinds_own_files_ending_in_layout_are_watched_but_not_a_patchs_layout() {
        let root = std::env::temp_dir().join(format!("oj-fingerprint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("w.k")).unwrap();
        for file in [
            "kind.oj",
            "settings.layout",
            "patch.oj.layout",
            ".hidden",
            "x~",
        ] {
            std::fs::write(root.join("w.k").join(file), "x").unwrap();
        }
        // What was built of the kinds is kept beside them.
        std::fs::create_dir_all(root.join(".cache")).unwrap();
        std::fs::write(root.join(".cache").join("w.k.wasm"), "x").unwrap();
        let seen: Vec<String> = fingerprint(std::slice::from_ref(&root))
            .iter()
            .map(|(path, _, _)| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(seen, ["kind.oj", "settings.layout"]);
    }

    #[test]
    fn an_input_that_does_not_start_leaves_its_addresses_free() {
        let root = std::env::temp_dir().join(format!("oj-unstarted-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let patch = root.join("p.oj");
        std::fs::write(
            &patch,
            "node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n",
        )
        .unwrap();
        // Below the ports a system gives out by itself, so that no test that
        // runs beside this one is given them in between.
        let mut ports = (20_000 + (std::process::id() % 5_000) as u16 * 2)..32_000;
        let mut free = || {
            let address = |port| format!("127.0.0.1:{port}");
            let is = |a: &String| std::net::TcpListener::bind(a.as_str()).is_ok();
            ports.by_ref().map(address).find(is).expect("a free port")
        };
        let (tcp, ws) = (free(), free());
        let options = Options {
            patch: patch.clone(),
            kinds: Vec::new(),
            sample_rate: 48_000,
            tcp: Some(tcp.clone()),
            ws: Some(ws.clone()),
            sound: Some(null(sound::NULL)),
            input: Some(crate::input::Settings {
                device: Some(sound::UNSTARTABLE.into()),
                file: None,
                latency_ms: 40.0,
            }),
            midi: Some(crate::midi::Virtual::default().maker()),
            or_default: false,
        };
        let said = serve(&options, &mut |_, _| panic!("it served")).unwrap_err();
        assert!(
            said.iter().any(|e| e.contains("does not start")),
            "{said:?}"
        );
        // Both addresses are free again, for the next service in this
        // process. Not always at once: a program that is started right then
        // (`busctl`, to ask for real time where this user may not take it)
        // has a copy of all that is open until it runs.
        let until = Instant::now() + Duration::from_secs(2);
        for address in [&tcp, &ws] {
            while std::net::TcpListener::bind(address.as_str()).is_err() {
                assert!(Instant::now() < until, "{address} is still held");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn with_or_default_a_card_that_does_not_start_gives_way_at_the_start() {
        let default = null(sound::NULL);
        // Without it, the card that does not start is found later, when it
        // is started, and the service ends then.
        let (sound, gave) = open_sound(&null(sound::UNSTARTABLE), 48_000, false, &default).unwrap();
        assert!(sound.waiting() && gave.is_none());
        let (mut sound, gave) =
            open_sound(&null(sound::UNSTARTABLE), 48_000, true, &default).unwrap();
        assert_eq!(sound.name(), sound::NULL);
        assert!(!sound.waiting(), "it was started");
        let gave = gave.unwrap();
        assert!(
            gave.contains("does not start") && gave.contains("plays on null"),
            "{gave}"
        );
        sound.let_go().unwrap();
        // A rate the device does not play gives way to its own, also when
        // it is the patch's rate too, as `--rate` makes it.
        let fast = sound::Settings {
            rate: Some(sound::MAX_RATE + 1),
            ..null(sound::NULL)
        };
        let (mut sound, gave) = open_sound(&fast, 48_000, true, &default).unwrap();
        assert!(gave.is_some());
        sound.let_go().unwrap();
        let (mut sound, gave) = open_sound(&fast, sound::MAX_RATE + 1, true, &default).unwrap();
        assert!(gave.is_some());
        assert_eq!(sound.format().rate, sound::RATE);
        sound.let_go().unwrap();
        // With no card at all a stand-in plays until there is one.
        let gone = null("no such card");
        let (mut sound, gave) = open_sound(&gone, 48_000, true, &gone).unwrap();
        assert_eq!(gave.as_deref(), Some(NO_CARD));
        assert!(sound.is_nowhere() && !sound.waiting());
        sound.let_go().unwrap();
        assert!(open_sound(&gone, 48_000, false, &gone).is_err());
    }

    #[test]
    fn a_capture_that_cannot_be_written_does_not_give_way() {
        let dir = std::env::temp_dir().join(format!("oj-capture-gone-{}", std::process::id()));
        let settings = sound::Settings {
            capture: Some(dir.join("no/such/folder/c.wav")),
            ..null(sound::NULL)
        };
        let e = open_sound(&settings, 48_000, true, &null(sound::NULL))
            .err()
            .expect("refused");
        assert!(e.contains("--capture"), "{e}");
    }
}
