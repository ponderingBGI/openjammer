//! Playing in time with other programs, through Ableton Link.
//!
//! A program of its own, `oj-link`, is in the session: it says what everyone
//! there shares, and passes on what is changed here. A thread keeps it
//! running and another writes to it. The engine never waits for either: what
//! they say comes over a ring, with the moment it was so, and before each
//! block the engine works out for itself which beat of the session will be
//! heard with the block's first frame, the sound card's own delay counted.
//!
//! While somebody else is there, the patch's first `ctl.transport` follows
//! the session ([`oj_transport::Lead`]). While nobody is, the transport runs
//! by itself, and the session is told where it is, so that whoever comes
//! joins what plays and nothing jumps.
//!
//! Being in a session is this computer's business, not the patch's: it is
//! not written to the patch and is not in undo.

use crate::transport::{Command, Lead, Motion, Transport};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::Thread;
use std::time::{Duration, Instant};

/// Lines a ring holds, either way.
const RING: usize = 256;
/// How long a program that ended is left before it is started again: the
/// first wait, and the longest. Each is twice the one before.
const AGAIN: [Duration; 2] = [Duration::from_millis(500), Duration::from_secs(8)];
/// How often the two clocks are compared, and how many times they are at
/// the start, one after the other.
const COMPARE: Duration = Duration::from_millis(500);
const AT_FIRST: u64 = 8;
/// How many of the last comparisons the best one is taken from.
const KEPT: usize = 8;
/// How long the session has to answer before it is told again.
const HEARD_BY: Duration = Duration::from_millis(50);
/// How often it is told another tempo at most.
const TEMPOS: Duration = Duration::from_millis(20);
/// In seconds: how far the transport may be from what the session was told
/// while nobody else is there, at once and evened out.
const OFF: [f64; 2] = [0.005, 0.0005];
/// In seconds: the time that is evened out over.
const EVEN: f64 = 0.25;
/// Two tempos closer than this are one: Link counts whole microseconds.
const SAME: f64 = 0.002;

/// The program that speaks Link: `OJ_LINK`, or `oj-link` beside this one.
fn program() -> Result<PathBuf, String> {
    if crate::native_code_held_back() {
        return Err(crate::HELD_BACK_WHY.to_string());
    }
    if let Some(path) = std::env::var_os("OJ_LINK") {
        return Ok(PathBuf::from(path));
    }
    let me = std::env::current_exe().map_err(|e| format!("cannot find oj itself: {e}"))?;
    let beside = me.with_file_name(format!("oj-link{}", std::env::consts::EXE_SUFFIX));
    match beside.is_file() {
        true => Ok(beside),
        false => Err("this build has no Ableton Link".to_string()),
    }
}

/// Why this computer cannot be in a session, if it cannot.
pub fn missing() -> Option<String> {
    program().err()
}

/// What everyone in the session shares, at one moment.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Session {
    at: Instant,
    peers: u32,
    bpm: f64,
    /// The beat at `at`, counted so that bars of any length begin where it
    /// is a whole number of them.
    beat: f64,
    playing: bool,
    /// When `playing` last changed, and the number that tells one change
    /// from another.
    since: Instant,
    change: i64,
}

impl Session {
    fn beat_at(&self, at: Instant) -> f64 {
        self.beat + seconds(self.at, at) * self.bpm / 60.0
    }
}

/// The tempo as it was set. Link counts whole microseconds a beat, so 126
/// comes back as 126.000126; a sound at the song's own tempo is played
/// untouched only while it is exactly that.
fn said(bpm: f64) -> f64 {
    let near = (bpm * 100.0).round() / 100.0;
    let doubt = bpm * bpm / 60e6;
    match (near - bpm).abs() <= doubt {
        true => near,
        false => bpm,
    }
}

/// From one moment to another, in seconds, back as well as on.
fn seconds(from: Instant, to: Instant) -> f64 {
    match to.checked_duration_since(from) {
        Some(on) => on.as_secs_f64(),
        None => -(from - to).as_secs_f64(),
    }
}

/// What the engine tells the session, each at the moment it is heard.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Ask {
    Tempo(f64),
    /// This beat of a bar this long.
    Place(f64, f64),
    Playing(bool),
}

/// The program's clock, as this one's: it counts microseconds from a moment
/// nobody else knows, so it is asked, and the quickest answer says best.
#[derive(Default)]
struct Clocks {
    asked: Vec<(u64, Instant)>,
    /// How long an answer took, and what its clock said less ours.
    found: Vec<(Duration, i64)>,
}

impl Clocks {
    fn answer(&mut self, n: u64, now: i64, epoch: Instant) {
        let came = Instant::now();
        let Some(i) = self.asked.iter().position(|(asked, _)| *asked == n) else {
            return;
        };
        let (_, sent) = self.asked.remove(i);
        let took = came - sent;
        let middle = (sent + took / 2 - epoch).as_micros() as i64;
        if self.found.len() == KEPT {
            self.found.remove(0);
        }
        self.found.push((took, now - middle));
    }

    /// Its clock less ours, in microseconds, once that is known.
    fn apart(&self) -> Option<i64> {
        let best = self.found.iter().min_by_key(|(took, _)| *took)?;
        Some(best.1)
    }
}

/// What the threads share.
struct Shared {
    epoch: Instant,
    now: Mutex<Now>,
    over: AtomicBool,
}

/// Nobody waits for the program while they hold this.
#[derive(Default)]
struct Now {
    clocks: Clocks,
    /// The way to a program that was just started, for whoever writes to it.
    to: Option<ChildStdin>,
    /// Why there is no session.
    why: Option<String>,
    bpm: f64,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn over(&self) -> bool {
        self.over.load(Ordering::Relaxed)
    }
}

/// The engine's place in a Link session.
pub struct Link {
    shared: Arc<Shared>,
    sessions: rtrb::Consumer<Session>,
    asks: rtrb::Producer<(Ask, Instant)>,
    writer: Option<Thread>,
    keeper: Option<Thread>,
    session: Option<Session>,
    /// The start or stop last acted on, and those said from here, which come
    /// back as anybody's do.
    change: Option<i64>,
    own: [Option<Instant>; 4],
    /// Whether the transport rolled after the last block.
    rolled: Option<bool>,
    /// Whether the transport follows the session.
    leads: bool,
    /// The last thing told: when, and how far off the transport was since.
    told: Option<Instant>,
    off: f64,
    wish: Option<f64>,
}

impl Link {
    /// Join, bringing this tempo for when nobody is there.
    pub fn join(bpm: f64) -> Result<Link, String> {
        program()?;
        let shared = Arc::new(Shared {
            epoch: Instant::now(),
            now: Mutex::new(Now {
                bpm,
                ..Now::default()
            }),
            over: AtomicBool::new(false),
        });
        let (tell, sessions) = rtrb::RingBuffer::new(RING);
        let (asks, asked) = rtrb::RingBuffer::new(RING);
        let thread = |name: &str| std::thread::Builder::new().name(name.into());
        let started = |e: std::io::Error| format!("Ableton Link did not start: {e}");
        let writes = shared.clone();
        let writer = thread("oj link asks")
            .spawn(move || write(&writes, asked))
            .map_err(started)?;
        let mut link = Link {
            shared: shared.clone(),
            sessions,
            asks,
            writer: Some(writer.thread().clone()),
            keeper: None,
            session: None,
            change: None,
            own: [None; 4],
            rolled: None,
            leads: false,
            told: None,
            off: 0.0,
            wish: None,
        };
        let asker = writer.thread().clone();
        let keeper = thread("oj link")
            .spawn(move || keep_running(&shared, tell, &asker))
            .map_err(started)?;
        link.keeper = Some(keeper.thread().clone());
        Ok(link)
    }

    /// What a client is told of it, after `link `.
    pub fn status(&self) -> String {
        if let Some(why) = &self.shared.lock().why {
            return format!("on peers=0 why={}", oj_core::Const::Text(why.clone()));
        }
        match self.session {
            Some(s) => format!(
                "on peers={} bpm={}",
                s.peers,
                (s.bpm * 100.0).round() / 100.0
            ),
            None => "on peers=0".to_string(),
        }
    }

    /// Before a block whose first frame is heard at `heard`: take in what
    /// the session says, and have the patch's transport follow it.
    pub fn before(&mut self, heard: Instant, transport: Option<&mut Transport>) {
        while let Ok(session) = self.sessions.pop() {
            self.change.get_or_insert(session.change);
            // One that came is no reason to start or stop.
            if session.peers > 0 && self.session.is_none_or(|s| s.peers == 0) {
                self.change = Some(session.change);
            }
            self.session = Some(session);
        }
        let (Some(transport), Some(session)) = (transport, self.session) else {
            return;
        };
        let leads = session.peers > 0;
        if leads || self.leads {
            let beat = Some(session.beat_at(heard));
            let bpm = said(session.bpm);
            transport.lead(leads.then_some(Lead { bpm, beat }));
            self.leads = leads;
        }
        if self.change != Some(session.change) && heard >= session.since {
            self.change = Some(session.change);
            let mine = |said: &Option<Instant>| {
                said.is_some_and(|said| seconds(said, session.since).abs() < 0.002)
            };
            if !self.own.iter().any(mine) && session.playing != transport.motion().rolls() {
                let from = session.beat_at(session.since);
                let command = match session.playing {
                    true => Command::PlayOn(from),
                    false => Command::Stop,
                };
                let _ = transport.ask(command);
                self.rolled = Some(session.playing);
            }
        }
    }

    /// After that block of `frames` frames, `rate` of them a second: tell
    /// the session what was changed here.
    pub fn after(&mut self, heard: Instant, seconds: f64, transport: Option<&mut Transport>) {
        let (Some(transport), Some(session)) = (transport, self.session) else {
            return;
        };
        self.wish = transport.wish().or(self.wish);
        let rolls = transport.motion().rolls();
        if self.rolled.is_some_and(|was| was != rolls) && self.ask(Ask::Playing(rolls), heard) {
            self.own.rotate_right(1);
            self.own[0] = Some(heard);
        }
        self.rolled = Some(rolls);

        let since = self.told.map_or(Duration::MAX, |told| told.elapsed());
        if self.leads {
            if let Some(wish) = self.wish.filter(|_| since >= TEMPOS) {
                if (wish - session.bpm).abs() < SAME || self.ask(Ask::Tempo(wish), heard) {
                    self.told = Some(Instant::now());
                    self.wish = None;
                }
            }
            return;
        }
        self.wish = None;
        let head = transport.head();
        let map = transport.map();
        let playing = head.motion == Motion::Playing;
        let meter = map.meter_at(head.position);
        let bar = meter.bar_len();
        let place = head.position - meter.beat;
        let off = session.beat_at(heard) - place;
        let off = (off - (off / bar).round() * bar) * 60.0 / head.bpm;
        let even = (seconds / EVEN).min(1.0);
        self.off = match playing {
            true => self.off + (off - self.off) * even,
            false => 0.0,
        };
        if since < HEARD_BY {
            self.off = 0.0;
            return;
        }
        let mut told = (head.bpm - session.bpm).abs() > SAME;
        if told {
            self.ask(Ask::Tempo(head.bpm), heard);
        }
        if playing && (told || off.abs() > OFF[0] || self.off.abs() > OFF[1]) {
            self.ask(Ask::Place(place, bar), heard);
            told = true;
        }
        if told {
            self.told = Some(Instant::now());
            self.off = 0.0;
        }
    }

    fn ask(&mut self, ask: Ask, at: Instant) -> bool {
        let took = self.asks.push((ask, at)).is_ok();
        if let Some(writer) = &self.writer {
            writer.unpark();
        }
        took
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        self.shared.over.store(true, Ordering::Relaxed);
        // The one that writes lets the program go, whose input then ends:
        // it leaves the session.
        for thread in [&self.writer, &self.keeper].into_iter().flatten() {
            thread.unpark();
        }
    }
}

/// Compare the clocks, and pass on what the engine asks for.
fn write(shared: &Shared, mut asked: rtrb::Consumer<(Ask, Instant)>) {
    let mut to: Option<ChildStdin> = None;
    let mut n = 0;
    let mut compare = Instant::now();
    while !shared.over() {
        let mut lines = String::new();
        let mut now = shared.lock();
        if let Some(new) = now.to.take() {
            (to, n) = (Some(new), 0);
        }
        let apart = now.clocks.apart();
        let sent = Instant::now();
        if to.is_some() && (sent >= compare || n < AT_FIRST) {
            n += 1;
            now.clocks
                .asked
                .retain(|(_, sent)| sent.elapsed() < COMPARE);
            now.clocks.asked.push((n, sent));
            lines.push_str(&format!("clock {n}\n"));
            compare = sent + COMPARE;
        }
        drop(now);
        // What is asked while nobody hears it is out of date after.
        while let Ok((ask, when)) = asked.pop() {
            let Some(apart) = apart else { continue };
            let when = (seconds(shared.epoch, when) * 1e6).round() as i64 + apart;
            lines.push_str(&match ask {
                Ask::Tempo(bpm) => format!("tempo {bpm} {when}\n"),
                Ask::Place(beat, bar) => format!("place {beat} {when} {bar}\n"),
                Ask::Playing(true) => format!("play {when}\n"),
                Ask::Playing(false) => format!("stop {when}\n"),
            });
        }
        let wrote = to.as_mut().map(|to| to.write_all(lines.as_bytes()));
        if matches!(wrote, Some(Err(_))) {
            to = None;
        }
        let wait = if n < AT_FIRST { 5 } else { 100 };
        std::thread::park_timeout(Duration::from_millis(wait));
    }
}

/// Keep the program running until the engine has left.
fn keep_running(shared: &Shared, mut tell: rtrb::Producer<Session>, writer: &Thread) {
    let mut wait = AGAIN[0];
    while !shared.over() {
        let why = match run(shared, &mut tell, writer) {
            Ok(true) => {
                wait = AGAIN[0];
                "Ableton Link stopped: it is started again".to_string()
            }
            Ok(false) => "Ableton Link does not work on this computer".to_string(),
            Err(why) => why,
        };
        if shared.over() {
            break;
        }
        shared.lock().why = Some(why);
        std::thread::park_timeout(wait);
        wait = (wait * 2).min(AGAIN[1]);
    }
}

/// Start the program and hear it until it ends. Whether it said anything.
fn run(
    shared: &Shared,
    tell: &mut rtrb::Producer<Session>,
    writer: &Thread,
) -> Result<bool, String> {
    let program = program()?;
    let bpm = shared.lock().bpm;
    let mut child = std::process::Command::new(&program)
        .arg(bpm.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Ableton Link does not start: {e}"))?;
    let from = child.stdout.take();
    {
        let mut now = shared.lock();
        now.clocks = Clocks::default();
        now.to = child.stdin.take();
    }
    writer.unpark();
    let mut spoke = false;
    for line in from
        .into_iter()
        .flat_map(|from| BufReader::new(from).lines())
    {
        let Ok(line) = line else { break };
        let mut now = shared.lock();
        let Some(session) = read(&line, &mut now.clocks, shared.epoch) else {
            continue;
        };
        (now.why, now.bpm, spoke) = (None, session.bpm, true);
        // An engine that is far behind hears the next one.
        let _ = tell.push(session);
    }
    // It ends by itself, or it said its last word: nothing is lost.
    let _ = child.kill();
    let _ = child.wait();
    Ok(spoke)
}

/// Read a `session` line. `None` while the clocks are not compared yet.
fn read(line: &str, clocks: &mut Clocks, epoch: Instant) -> Option<Session> {
    let mut words = line.split_whitespace();
    if words.next() != Some("session") {
        return None;
    }
    let fields: Vec<(&str, &str)> = words.filter_map(|word| word.split_once('=')).collect();
    let field = |name: &str| fields.iter().find(|(key, _)| *key == name).map(|f| f.1);
    let number = |name: &str| field(name)?.parse::<f64>().ok().filter(|n| n.is_finite());
    let time = |name: &str| field(name)?.parse::<i64>().ok();
    let now = time("now")?;
    let clock = field("clock")?.parse::<u64>().ok()?;
    if clock > 0 {
        clocks.answer(clock, now, epoch);
    }
    let apart = clocks.apart()?;
    let moment = |at: i64| {
        let at = at - apart;
        let by = Duration::from_micros(at.unsigned_abs());
        match at >= 0 {
            true => epoch.checked_add(by),
            false => epoch.checked_sub(by),
        }
    };
    Some(Session {
        at: moment(now)?,
        peers: number("peers")? as u32,
        bpm: number("bpm").filter(|bpm| *bpm > 0.0)?,
        beat: number("beat")?,
        playing: field("playing")? == "1",
        since: moment(time("since")?).unwrap_or(epoch),
        change: time("since")? * 2 + i64::from(field("playing")? == "1"),
    })
}
