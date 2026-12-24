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
/// How long the service of another patch is waited for, which has only to look.
const HANDED_PATIENCE: Duration = Duration::from_secs(2);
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
    over: Arc<AtomicBool>,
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
    levels: Levels,
    left: Option<Left>,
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
    pub fn is_ready(&self, mut stage: Hold<Stage>, tell: Sender<Said>, door: String) {
        let over = stage.over.clone();
        stage.leave();
        let ready = Ready {
            stage,
            over,
            tell,
            door,
        };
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

/// The name in quotes that `text` begins with, if it does, and the rest.
fn named_first(text: &str) -> (Option<String>, &str) {
    let mut escaped = false;
    let ends = |(_, c): &(usize, char)| {
        let ends = *c == '"' && !escaped;
        escaped = *c == '\\' && !escaped;
        ends
    };
    let end = text.char_indices().skip(1).find(ends);
    match end.filter(|_| text.starts_with('"')) {
        Some((end, _)) => (Some(sound::unquote(&text[..=end])), &text[end + 1..]),
        None => (None, text),
    }
}

impl Service {
    /// Refuse what only the patch that plays is asked: this one is made ready
    /// to come next, or another came after it.
    fn plays_now(&mut self) -> Result<(), Vec<String>> {
        if self.stage.gone {
            self.went_on();
        }
        if let Some((patch, door)) = &self.went_to {
            return Err(vec![format!("{} plays now, at {door}", patch.display())]);
        }
        match self.wings {
            Some(_) => Err(vec![
                "this patch does not play yet: ask the one that does".to_string()
            ]),
            None => Ok(()),
        }
    }

    /// `next ...`: what plays after this patch.
    pub fn next(&mut self, words: &[&str], rest: &str) -> Result<Vec<String>, Vec<String>> {
        let plays = self.plays_now();
        if words.is_empty() {
            return Ok(vec![self.next_line()]);
        }
        plays?;
        match words {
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
            ["go", ..] => {
                let (named, how) = named_first(rest.trim_start()[2..].trim());
                if let Some(named) = named {
                    self.comes_next(&named)?;
                }
                let how: Vec<&str> = how.split_whitespace().collect();
                let (play, at) = match how[..] {
                    [] => (false, None),
                    ["play"] => (true, None),
                    ["at", beat] => (false, Some(beat)),
                    ["play", "at", beat] => (true, Some(beat)),
                    _ => return Err(vec!["next go [\"<patch>\"] [play] [at <beat>]".to_string()]),
                };
                let beat = at.map(|beat| beat.parse::<f64>().ok().filter(|beat| beat.is_finite()));
                if beat == Some(None) {
                    return Err(vec!["next go at takes a beat of the song".to_string()]);
                }
                return self.go_next(play, beat.flatten());
            }
            _ => {
                return self.make_ready(self.beside(&sound::unquote(rest)));
            }
        }
        let line = self.next_line();
        self.tell_all(&line);
        Ok(Vec::new())
    }

    /// The patch of this name: a whole path, or one beside this patch.
    fn beside(&self, named: &str) -> PathBuf {
        let folder = self.path.parent().unwrap_or(Path::new(""));
        folder.join(named)
    }

    /// Refuse to go on when the patch that comes next is not the one that is
    /// meant: another client had another one made ready meanwhile.
    fn comes_next(&self, named: &str) -> Result<(), Vec<String>> {
        let meant = self.beside(named);
        let meant = std::fs::canonicalize(&meant).unwrap_or(meant);
        match &self.next {
            Some(next) if next.patch != meant => Err(vec![format!(
                "{} comes next, not {}",
                next.patch.display(),
                meant.display()
            )]),
            _ => Ok(()),
        }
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
                self.stage.going = None;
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
        next.waits = at.is_some();
        let (to, over) = (ready.stage.other(), ready.over.clone());
        let going = Going::new(to, over, self.stage.other(), play, at);
        if at.is_some() {
            self.stage.going = Some(going);
            let line = self.next_line();
            self.tell_all(&line);
            return Ok(Vec::new());
        }
        self.stage.going = None;
        if !self.stage.go(going) {
            return Err(vec!["the next patch was stopped".to_string()]);
        }
        self.went_on();
        Ok(Vec::new())
    }

    /// Change the card or its input with `change`, which lets go of the stage
    /// in between: the next patch does not take the card under its hands, and
    /// at another rate it is made ready anew.
    pub fn undisturbed(
        &mut self,
        change: impl FnOnce(&mut Self) -> Result<Vec<String>, Vec<String>>,
    ) -> Result<Vec<String>, Vec<String>> {
        self.plays_now()?;
        let (going, rate) = (self.stage.going.take(), self.stage.rate);
        let done = change(self);
        if self.stage.rate == rate {
            // One that is due by now goes with the next block.
            if going.is_some() {
                self.stage.going = going;
            }
        } else if let Some(next) = self.next.take() {
            let patch = next.patch.clone();
            // It lets its files go, which the other waits for.
            drop(next);
            match self.start_next(patch) {
                Ok(()) => self.tell_all(&self.next_line()),
                Err(why) => self.tell_all(&format!("problem {}", why.join("; "))),
            }
        }
        done
    }

    /// The service ends before its patch was heard. When it was given the card
    /// in this very moment it takes it, to let go of it as any other does.
    pub fn leaves_the_wings(&mut self, rx: &Receiver<Said>) {
        let Some(wings) = &self.wings else { return };
        if self.stage.waits {
            // From here on it is not given the card any more.
            self.stage.over.store(true, Ordering::SeqCst);
            self.stage.leave();
            let why = vec!["it was stopped".to_string()];
            let _ = wings.back.send(Said::Next(wings.number, Err(why)));
            return;
        }
        self.stage.leave();
        let patience = Instant::now() + HANDED_PATIENCE;
        while self.wings.is_some() && Instant::now() < patience {
            let held = self.held_said.pop_front();
            let said = held.or_else(|| rx.recv_timeout(Duration::from_millis(10)).ok());
            if let Some(Said::Go(handed)) = said {
                self.comes_on(*handed);
            }
        }
    }

    /// The patch that came after this one hears it no more, and has let go of
    /// it: what is done with the stage from here on holds up no sound.
    pub fn leaves_the_tail(&mut self) {
        let over = self.stage.over.clone();
        self.stage.leave();
        over.store(true, Ordering::SeqCst);
        let patience = Instant::now() + HANDED_PATIENCE;
        // The stage's own, and this one.
        while Arc::strong_count(&over) > 2 && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(1));
        }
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
            levels: std::mem::take(&mut self.levels),
            left: self.left.take(),
            card_away: std::mem::take(&mut self.card_away),
            nowhere: std::mem::take(&mut self.nowhere),
            late_input: self.late_input.take(),
            chosen: self.chosen.take(),
            gave_way: self.gave_way.extract_if(.., |line| of_card(line)).collect(),
            clock_asked: std::mem::take(&mut self.clock_asked),
        };
        let _ = ready.tell.send(Said::Go(Box::new(handed)));
        self.went_to = Some((next.patch.clone(), ready.door.clone()));
        // Said before anything that takes a while: an app that hears it starts
        // the patch that plays again after a crash, and not this one.
        let line = self.next_line();
        self.tell_all(&line);
        // The devices of its own nodes are the next patch's to open. They fade
        // out while this one rings on.
        let sides = self.stage.sides.quit();
        self.stage.leave();
        for side in sides {
            let _ = side.join();
        }
    }

    /// This patch has the card now.
    pub fn comes_on(&mut self, handed: Handed) {
        self.wings = None;
        self.playing = handed.playing;
        self.kept_by = handed.kept_by;
        self.watch = handed.watch;
        self.losses = handed.losses;
        self.levels = handed.levels;
        self.left = handed.left;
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
        self.left_off.begins();
        let (player, kinds) = (&self.stage.player, &self.running);
        (self.left_off).keep(&self.path, player, kinds, &mut self.journal, true);
        self.tell_all("audio changed");
    }
}
