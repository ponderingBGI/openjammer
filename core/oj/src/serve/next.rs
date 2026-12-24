//! The song after this one: another patch, made ready while this one plays,
//! and the change to it.
//!
//! A set is played without a hole in it. So the patch that comes next is
//! served in the same engine, on a thread of its own, with everything a
//! patch needs but the sound card: its kinds are compiled, its plugins open,
//! its sounds read and its door is there. Whatever goes wrong with it, what
//! plays is not touched. Then the card, its input and the MIDI devices go
//! from one to the other between two blocks ([`Stage::go`]), and the one
//! that played rings out behind the new one, its held keys too, and ends.

use super::*;
use crate::stage::Going;
use std::sync::atomic::AtomicBool;

/// How long a patch waits for the engine that serves it to end: it may be
/// the one that rings out right now.
const TURN_PATIENCE: Duration = Duration::from_secs(90);
/// What a thread that serves a patch may use, as the first one has it.
const STACK: usize = 8 << 20;

/// The threads that serve a patch beside the first.
pub type Threads = Arc<Mutex<Vec<std::thread::JoinHandle<Outcome>>>>;
type Outcome = Result<(), Vec<String>>;

/// What a patch that is made ready is told.
#[derive(Default)]
pub struct Cue {
    /// It is not wanted any more.
    off: AtomicBool,
    /// It plays, or did.
    on: AtomicBool,
}

/// What a patch that is made ready knows of the one that plays.
pub struct Wings {
    number: u64,
    cue: Arc<Cue>,
    back: Sender<Said>,
}

/// A patch that is ready to be played.
pub struct Ready {
    stage: Hold<Stage>,
    tell: Sender<Said>,
    door: String,
}

/// What comes next, as the service that plays knows it.
pub struct Next {
    patch: PathBuf,
    number: u64,
    cue: Arc<Cue>,
    /// `None` until it is ready.
    ready: Option<Ready>,
    /// It is due at a beat of the song, or as soon as the song stops.
    waits: bool,
}

impl Drop for Next {
    fn drop(&mut self) {
        self.cue.off.store(true, Ordering::Relaxed);
    }
}

/// What belongs to the card and to the app, not to a patch: it goes from the
/// service that played to the one that plays now.
pub struct Handed {
    playing: Option<Playing>,
    kept_by: crate::keeper::Keeper,
    watch: Option<Watch>,
    losses: Losses,
    card_away: bool,
    nowhere: bool,
    late_input: Option<crate::input::Settings>,
    chosen: Option<Arc<sound::Settings>>,
    /// What is said of the card to each client that comes.
    gave_way: Vec<String>,
    clock_asked: bool,
}

impl Wings {
    /// Whether it is not wanted any more.
    pub fn off(&self) -> bool {
        self.cue.off.load(Ordering::Relaxed) && !self.cue.on.load(Ordering::Relaxed)
    }

    /// Hold the turn to serve `path`, once whoever has it is done. The file
    /// is read after that: the last save of one that rings out is in it.
    pub fn turn(&self, path: &Path) -> Result<crate::Turn, Vec<String>> {
        let since = Instant::now();
        loop {
            match crate::try_serve(path) {
                Ok(Some(turn)) => return Ok(turn),
                Ok(None) if since.elapsed() < TURN_PATIENCE && !self.off() => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Ok(None) => return Err(vec![super::served_already(path)]),
                Err(e) => return Err(vec![format!("{}.serving: {e}", path.display())]),
            }
        }
    }

    /// Say that it is ready, with a way to its stage and to its service.
    pub fn is_ready(&self, stage: Hold<Stage>, tell: Sender<Said>, door: String) {
        let ready = Ready { stage, tell, door };
        let _ = self.back.send(Said::Next(self.number, Ok(ready)));
    }
}

/// Wait until every patch that this engine serves beside the first has ended.
pub fn wait_for(threads: &Threads, first: Outcome) -> Outcome {
    let mut ended = first;
    loop {
        let next = threads.lock().unwrap_or_else(|e| e.into_inner()).pop();
        let Some(next) = next else { return ended };
        let why = || Err(vec!["the thread of a patch broke off".to_string()]);
        ended = ended.and(next.join().unwrap_or_else(|_| why()));
    }
}

impl Service {
    /// `next ...`: what plays after this patch.
    pub fn next(&mut self, words: &[&str], rest: &str) -> Result<Vec<String>, Vec<String>> {
        if self.stage.gone {
            self.went_on();
        }
        if let (Some((patch, door)), false) = (&self.went_to, words.is_empty()) {
            return Err(vec![format!("{} plays now, at {door}", patch.display())]);
        }
        match words {
            [] => return Ok(vec![self.next_line()]),
            ["off"] => {
                self.stage.going = None;
                self.next = None;
            }
            ["stay"] => {
                self.stage.going = None;
                if let Some(next) = &mut self.next {
                    next.waits = false;
                }
            }
            ["go"] => return self.go_next(false, None),
            ["go", "play"] => return self.go_next(true, None),
            ["go", "at", beat] | ["go", "play", "at", beat] => {
                let beat = beat.parse::<f64>().ok().filter(|beat| beat.is_finite());
                let Some(beat) = beat else {
                    return Err(vec!["next go at takes a beat of the song".to_string()]);
                };
                return self.go_next(words[1] == "play", Some(beat));
            }
            _ => {
                let named = PathBuf::from(sound::unquote(rest));
                let beside = self.path.parent().unwrap_or(Path::new("")).join(named);
                return self.make_ready(beside);
            }
        }
        let line = self.next_line();
        self.tell_all(&line);
        Ok(Vec::new())
    }

    /// What comes next, as every client is told it.
    fn next_line(&self) -> String {
        let named = |patch: &Path| Const::Text(patch.display().to_string());
        match (&self.went_to, &self.next) {
            (Some((patch, door)), _) => format!("next on {} {door}", named(patch)),
            (None, None) => "next off".to_string(),
            (None, Some(next)) => {
                let is = match (&next.ready, next.waits) {
                    (None, _) => "opens",
                    (Some(_), false) => "ready",
                    (Some(_), true) => "waits",
                };
                format!("next {is} {}", named(&next.patch))
            }
        }
    }

    /// Have `patch` ready to play after this one, in place of what was.
    fn make_ready(&mut self, patch: PathBuf) -> Result<Vec<String>, Vec<String>> {
        let whole = |path: &Path| std::fs::canonicalize(path);
        let patch = whole(&patch).map_err(|e| vec![format!("{}: {e}", patch.display())])?;
        if whole(&self.path).is_ok_and(|path| path == patch) {
            return Err(vec![format!("{} plays already", patch.display())]);
        }
        let there = self.next.as_ref().is_some_and(|next| next.patch == patch);
        if !there {
            self.stage.going = None;
            // The one that was lets its files go before another takes them.
            self.next = None;
            self.start_next(patch)?;
        }
        let line = self.next_line();
        self.tell_all(&line);
        Ok(Vec::new())
    }

    fn start_next(&mut self, patch: PathBuf) -> Result<(), Vec<String>> {
        // A door at an address of its own, on the same side of this computer.
        let beside = |door: &Option<String>| {
            let door = door.as_ref()?;
            let host = door
                .rsplit_once(':')
                .map_or(door.as_str(), |(host, _)| host);
            Some(format!("{host}:0"))
        };
        let options = Options {
            patch: patch.clone(),
            kinds: self.extra.clone(),
            sample_rate: self.stage.rate,
            tcp: beside(&self.doors[0]),
            ws: beside(&self.doors[1]),
            sound: None,
            input: None,
            midi: self.midi_maker.clone(),
            or_default: true,
        };
        self.nexts += 1;
        let (number, cue) = (self.nexts, Arc::<Cue>::default());
        let wings = Wings {
            number,
            cue: cue.clone(),
            back: self.back.clone(),
        };
        let (threads, back, heard) = (self.threads.clone(), self.back.clone(), cue.clone());
        // It starts the patch's plugins, which end with the thread that
        // started them: so it is the one that serves the patch to its end.
        let thread = std::thread::Builder::new()
            .name("oj next".into())
            .stack_size(STACK)
            .spawn(move || {
                let ended = serve_one(&options, &mut |_, _| {}, Some(wings), &threads);
                match ended {
                    // What did not come to play is no failure of the set.
                    Err(why) if !heard.on.load(Ordering::Relaxed) => {
                        let _ = back.send(Said::Next(number, Err(why)));
                        Ok(())
                    }
                    ended => ended,
                }
            })
            .map_err(|e| vec![format!("the next patch did not start: {e}")])?;
        let mut threads = self.threads.lock().unwrap_or_else(|e| e.into_inner());
        threads.push(thread);
        drop(threads);
        self.next = Some(Next {
            patch,
            number,
            cue,
            ready: None,
            waits: false,
        });
        Ok(())
    }

    /// The patch that was made ready is, or cannot be played.
    pub fn next_is(&mut self, number: u64, ready: Result<Ready, Vec<String>>) {
        let Some(next) = self.next.as_mut().filter(|next| next.number == number) else {
            return;
        };
        let line = match ready {
            Ok(ready) => {
                next.ready = Some(ready);
                self.next_line()
            }
            Err(why) => {
                let named = Const::Text(next.patch.display().to_string());
                self.next = None;
                format!("next failed {named} {}", Const::Text(why.join("; ")))
            }
        };
        self.tell_all(&line);
    }

    /// Go on to the patch that is ready: now, or once the song is at the beat
    /// `at`. `play` starts its song on the very block it is first heard with.
    fn go_next(&mut self, play: bool, at: Option<f64>) -> Result<Vec<String>, Vec<String>> {
        let Some(next) = &mut self.next else {
            return Err(vec!["no patch is made ready: next <patch>".to_string()]);
        };
        let Some(ready) = &next.ready else {
            let patch = next.patch.display();
            return Err(vec![format!("{patch} is not ready yet")]);
        };
        let mut to = ready.stage.other();
        let rate = to.rate;
        to.leave();
        if rate != self.stage.rate {
            // The card was changed for one at another rate since.
            let patch = next.patch.clone();
            self.next = None;
            self.start_next(patch)?;
            let line = self.next_line();
            self.tell_all(&line);
            return Err(vec![format!(
                "the sound is at {} Hz now: the next patch is made ready again",
                self.stage.rate
            )]);
        }
        next.waits = at.is_some();
        let going = Going::new(to, self.stage.other(), play, at);
        if at.is_some() {
            self.stage.going = Some(going);
            let line = self.next_line();
            self.tell_all(&line);
            return Ok(Vec::new());
        }
        self.stage.going = None;
        self.stage.go(going);
        self.went_on();
        Ok(Vec::new())
    }

    /// The next patch has the card: its service has all else that is the
    /// card's from now on, and this one rings out.
    pub fn went_on(&mut self) {
        self.stage.gone = false;
        let Some(mut next) = self.next.take() else {
            return;
        };
        let Some(ready) = next.ready.take() else {
            return;
        };
        next.cue.on.store(true, Ordering::Relaxed);
        // An engine that comes after a crash plays the song that was heard.
        self.left_off.ended(&self.path, &mut self.journal);
        let of_card = |line: &String| line == NO_CARD || line.starts_with(GAVE_WAY);
        let handed = Handed {
            playing: self.playing.take(),
            kept_by: std::mem::take(&mut self.kept_by).handed(),
            watch: self.watch.take(),
            losses: std::mem::take(&mut self.losses),
            card_away: std::mem::take(&mut self.card_away),
            nowhere: std::mem::take(&mut self.nowhere),
            late_input: self.late_input.take(),
            chosen: self.chosen.take(),
            gave_way: self.gave_way.extract_if(.., |line| of_card(line)).collect(),
            clock_asked: std::mem::take(&mut self.clock_asked),
        };
        let _ = ready.tell.send(Said::Go(Box::new(handed)));
        self.went_to = Some((next.patch.clone(), ready.door.clone()));
        // The devices of its own nodes are the next patch's to open.
        self.stage.leave();
        self.stage.sides.end();
        let line = self.next_line();
        self.tell_all(&line);
    }

    /// This patch has the card now.
    pub fn comes_on(&mut self, handed: Handed) {
        self.wings = None;
        self.playing = handed.playing;
        self.kept_by = handed.kept_by;
        self.watch = handed.watch;
        self.losses = handed.losses;
        self.card_away = handed.card_away;
        self.nowhere = handed.nowhere;
        self.late_input = handed.late_input;
        self.clock_asked = handed.clock_asked;
        self.gave_way.extend(handed.gave_way);
        if let Some(chosen) = handed.chosen {
            // The look for it under way answers the service before.
            self.look_for(Arc::new((*chosen).clone()));
        }
        self.want_midi();
        if self.stage.sides.in_use() {
            self.follow_main();
        }
        let transports = &self.stage.player.sandbox.transports;
        (self.left_off).keep(&self.path, transports, &mut self.journal, true);
        self.tell_all("audio changed");
    }
}
