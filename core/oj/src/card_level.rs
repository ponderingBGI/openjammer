//! How loud the patch is on the card, over everything it plays.
//!
//! A card played directly has nothing between the engine and its loudspeakers:
//! the volume that the system shows does not reach it. So a patch that moves
//! there from the system's own output, turned down to 42 %, would suddenly be
//! more than 20 dB louder, on a stage and in headphones. This works out the
//! level that keeps it from being louder than it was, and keeps it for each
//! card on this computer: an engine that starts again after a crash must not
//! be louder either.
//!
//! Levels are as a system's slider shows them, from 0 to 1. The sound is
//! multiplied by the cube of it ([`linear`]), as PipeWire does.

use crate::sound::{pair, NULL};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The most a card played directly begins at when nobody can say how loud
/// the output before it was: what PipeWire gives a card it does not know.
const LOW: f32 = 0.4;
/// How long after a move to the system's output its volume is followed: the
/// sound system may take a card back first, and move the sound to it.
const SETTLES: Duration = Duration::from_secs(3);
/// The system's output, as a card's name.
const SYSTEM: &str = "default";
/// What Linux lists that same output as.
const LISTED: &str = "System Default";

/// The name a device's level is kept by: its pairs of outputs share one.
fn card_of(name: &str) -> &str {
    match pair(name).0 {
        LISTED => SYSTEM,
        card => card,
    }
}
/// How long after an engine ended as it was asked to its level on the
/// system's output still counts, in seconds: the app starts another engine
/// for another project, and somebody who opens it another day finds only the
/// volume of the system there.
const SAME_SITTING: u64 = 600;
/// How long an engine that ends waits for the levels to be written down.
const PATIENCE: Duration = Duration::from_secs(1);

/// What the sound is multiplied by at a level.
pub fn linear(level: f32) -> f32 {
    level * level * level
}

/// What the patch plays on, as far as its level goes.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Place {
    /// The card, or `default`: its pairs of outputs share one level.
    pub card: String,
    /// Whether the engine plays it itself, past the system's volume.
    pub direct: bool,
}

impl Place {
    pub fn new(device: Option<&str>, name: &str, direct: bool) -> Place {
        let card = match device {
            None | Some(SYSTEM) => SYSTEM,
            Some(_) => card_of(name),
        };
        Place {
            card: card.to_string(),
            direct,
        }
    }
}

/// A line of the file: the level of a card, and when the engine that had it
/// ended as it was asked to, in seconds since 1970, where that counts.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Entry {
    level: f32,
    ended: Option<u64>,
}

/// What is to be written: a card, and its line or none.
type Change = (String, Option<Entry>);
/// Where to send changes, and the thread that writes them.
type Writer = (Sender<Change>, JoinHandle<()>);

/// The levels of this computer's cards, by their names, and how loud the
/// patch is heard on the one it plays on.
#[derive(Default)]
pub struct Levels {
    on: Place,
    known: HashMap<String, f32>,
    /// How loud it was heard last, the system's volume in it, as far as that
    /// is known. It stays while a card is away and on the null device, where
    /// nothing is heard.
    heard: Option<f32>,
    /// Whether the system carried the sound to where the patch plays now.
    carried: bool,
    /// Whether there was any sound yet to be louder than.
    sounded: bool,
    /// What was heard before a move to an output that the system's volume may
    /// reach, and until when that is followed, once it is known.
    settling: Option<(f32, Option<Instant>)>,
    writer: Option<Writer>,
}

impl Levels {
    /// The levels that are written down. Nothing is written before the patch
    /// plays: one that is made ready in the wings only knows them.
    pub fn read() -> Levels {
        let text = std::fs::read_to_string(file()).unwrap_or_default();
        Levels {
            known: known(&text, now()),
            ..Levels::default()
        }
    }

    /// The level an engine starts at on `on`: the one that card had last.
    /// `asked` is the card it was started for, when that one was not there:
    /// an engine that comes after a crash is no louder than that was.
    pub fn starts(&mut self, on: Place, asked: Option<&str>) -> f32 {
        self.writer = self.writer.take().or_else(writer);
        let level = self.of_card(&on.card);
        self.on = on;
        // In use again, so it no longer counts for this sitting only.
        if let Some(&level) = self.known.get(SYSTEM).filter(|_| self.on.card == SYSTEM) {
            let ended = None;
            self.write(SYSTEM.to_string(), Some(Entry { level, ended }));
        }
        let asked = asked.and_then(|asked| self.known.get(card_of(asked)).copied());
        let Some(asked) = asked else {
            return level;
        };
        (self.heard, self.sounded) = (Some(asked), true);
        self.settles();
        level.min(asked)
    }

    /// The level that is kept for a card, or full.
    pub fn of_card(&self, name: &str) -> f32 {
        self.known.get(card_of(name)).copied().unwrap_or(1.0)
    }

    /// The level on `to` for a patch that is at `level` now: never louder
    /// than what was heard, nor than somebody last had that card.
    pub fn on_moving(&self, to: &Place, level: f32) -> f32 {
        // Another pair or rate of the same card is as loud as this one.
        if *to == self.on {
            return level;
        }
        // Nothing is heard there.
        if to.card == NULL {
            return 1.0;
        }
        let kept = self.known.get(&to.card).copied();
        let level = match (to.direct, kept) {
            // The system's volume comes on top of this one.
            (false, _) => self.heard.unwrap_or(level),
            (true, Some(kept)) if !self.sounded => kept,
            (true, kept) => {
                let heard = self.heard.unwrap_or(LOW.min(level));
                kept.map_or(heard, |kept| kept.min(heard))
            }
        };
        level.clamp(0.0, 1.0)
    }

    /// The patch plays on `to` at `level` now.
    pub fn moved(&mut self, to: Place, level: f32) {
        if to == self.on {
            return;
        }
        if to.card != SYSTEM {
            self.lets_go();
        }
        self.on = to;
        self.carried = false;
        self.settling = None;
        if !self.on.direct && self.on.card != NULL {
            self.settles();
        }
        self.keep(level);
    }

    fn settles(&mut self) {
        self.settling = self.heard.map(|heard| (heard, None));
    }

    /// Somebody chose this level in place of `was`.
    pub fn chosen(&mut self, was: f32, level: f32) {
        self.settling = None;
        // Where the system's volume is not known, and while a card is away,
        // nothing else says that it is louder or quieter now.
        self.heard = (self.heard.filter(|_| was > 0.0)).map(|heard| heard * level / was);
        self.keep(level);
    }

    /// Follow how loud a patch at `level` is heard, with `system` for the
    /// system's volume where the patch goes through it. After a move there it
    /// says the level that is as loud as before, when that is another: at
    /// once when it is lower, and a higher one in the end, as the sound may
    /// still move on to a card that is louder.
    pub fn follow(&mut self, level: f32, system: Option<f32>, sounding: bool) -> Option<f32> {
        if self.on.card == NULL {
            return None;
        }
        self.sounded |= sounding;
        // Turned off there, it is as if nobody knew.
        let system = system.filter(|system| *system > 0.0);
        if let Some((heard, until)) = self.settling {
            // One by its name may be past the system, which then never says.
            let begins = system.is_some() || self.on.card != SYSTEM;
            let until = until.or_else(|| begins.then(|| Instant::now() + SETTLES));
            let over = until.is_some_and(|until| Instant::now() >= until);
            let fits = system.map(|system| (heard / system).clamp(0.0, 1.0));
            let waits = !over || (fits.is_none() && self.on.card == SYSTEM);
            self.settling = waits.then_some((heard, until));
            let other =
                fits.filter(|fits| *fits < level - 0.005 || (over && *fits > level + 0.005));
            if let Some(fits) = other {
                self.keep(fits);
            }
            return other;
        }
        self.carried |= system.is_some();
        self.heard = match system {
            _ if self.on.direct => Some(level),
            Some(system) => Some(system * level),
            // One by its name that the system does not carry, and one whose
            // volume is not known now, as while the sound system restarts.
            None if self.on.card != SYSTEM && !self.carried => Some(level),
            None => self.heard,
        };
        None
    }

    fn keep(&mut self, level: f32) {
        // Past this run only what the system's volume does not reach.
        let level = (self.on.direct || level < 1.0).then_some(level);
        let card = self.on.card.clone();
        let was = match level {
            Some(level) => self.known.insert(card.clone(), level),
            None => self.known.remove(&card),
        };
        // The system's may be written down as ended.
        if (was != level || card == SYSTEM) && card != NULL {
            let ended = None;
            self.write(card, level.map(|level| Entry { level, ended }));
        }
    }

    fn write(&self, card: String, entry: Option<Entry>) {
        if let Some((tell, _)) = &self.writer {
            let _ = tell.send((card, entry));
        }
    }

    /// The patch leaves the system's output, if it plays there: its level
    /// counts for this sitting. Only then, for another engine may have
    /// written down another one since.
    fn lets_go(&self) {
        let level = self.known.get(SYSTEM).filter(|_| self.on.card == SYSTEM);
        if let Some(&level) = level {
            let ended = Some(now());
            self.write(SYSTEM.to_string(), Some(Entry { level, ended }));
        }
    }

    /// The engine ends as it was asked to.
    pub fn end(&mut self) {
        self.lets_go();
        if let Some((tell, thread)) = self.writer.take() {
            drop(tell);
            let until = Instant::now() + PATIENCE;
            while !thread.is_finished() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
    }
}

/// The thread that writes the levels down, one at a time. A level that cannot
/// be kept is the next start's at most, so nothing is said of it.
fn writer() -> Option<Writer> {
    let (tell, told) = channel::<Change>();
    let writes = move || {
        for first in &told {
            // A slider that is drawn says many.
            let mut last = HashMap::from([first]);
            last.extend(told.try_iter());
            if let Err(why) = write(&file(), &last) {
                eprintln!("note: the level could not be kept: {why}");
            }
        }
    };
    let thread = std::thread::Builder::new().name("oj levels".into());
    thread.spawn(writes).ok().map(|thread| (tell, thread))
}

/// Where the levels are written down: `OJ_LEVELS`, or
/// `~/.config/openjammer/levels`. One line each: the level, a tab, the card,
/// and for the system's output a tab and when its engine ended.
fn file() -> PathBuf {
    match (std::env::var_os("OJ_LEVELS"), std::env::var_os("HOME")) {
        (Some(file), _) => PathBuf::from(file),
        (None, Some(home)) => Path::new(&home).join(".config/openjammer/levels"),
        (None, None) => PathBuf::from("openjammer-levels"),
    }
}

fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.unwrap_or_default().as_secs()
}

fn entry(line: &str) -> Option<(String, Entry)> {
    let mut parts = line.split('\t');
    let (level, card) = (parts.next()?.parse().ok()?, parts.next()?);
    let ended = parts.next().and_then(|at| at.parse().ok());
    ((0.0..=1.0).contains(&level) && !card.is_empty())
        .then(|| (card.to_string(), Entry { level, ended }))
}

/// The levels in the file `text` that still count.
fn known(text: &str, now: u64) -> HashMap<String, f32> {
    (text.lines().filter_map(entry))
        .filter(|(_, entry)| (entry.ended).is_none_or(|at| now.abs_diff(at) < SAME_SITTING))
        .map(|(card, entry)| (card, entry.level))
        .collect()
}

fn write(file: &Path, changes: &HashMap<String, Option<Entry>>) -> Result<(), String> {
    crate::change_file(file, |text| {
        let kept = text.lines().filter_map(entry);
        let kept = kept.filter(|(card, _)| !changes.contains_key(card));
        let new = changes.iter();
        let new = new.filter_map(|(card, entry)| Some((card.clone(), (*entry)?)));
        let mut lines: Vec<String> = (kept.chain(new))
            .map(|(card, Entry { level, ended })| {
                let ended = ended.map_or(String::new(), |at| format!("\t{at}"));
                format!("{level:.2}\t{card}{ended}\n")
            })
            .collect();
        lines.sort();
        Ok(Some(lines.concat()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(card: &str, direct: bool) -> Place {
        Place {
            card: card.into(),
            direct,
        }
    }

    /// Levels that write nothing.
    fn levels(on: Place, heard: Option<f32>, sounded: bool) -> Levels {
        Levels {
            on,
            heard,
            sounded,
            writer: Some((channel().0, std::thread::spawn(|| {}))),
            ..Levels::default()
        }
    }

    fn system() -> Place {
        place(SYSTEM, false)
    }

    fn m4() -> Place {
        place("M4 (USB)", true)
    }

    #[test]
    fn a_card_past_the_systems_volume_is_never_louder_than_before() {
        let at = |heard, sounded, kept: Option<f32>| {
            let mut levels = levels(system(), heard, sounded);
            levels.known.extend(kept.map(|kept| (m4().card, kept)));
            levels.on_moving(&m4(), 1.0)
        };
        assert_eq!(at(Some(0.42), true, None), 0.42);
        assert_eq!(
            at(Some(0.42), false, None),
            0.42,
            "also before a first note"
        );
        assert_eq!(at(Some(0.42), true, Some(1.0)), 0.42);
        assert_eq!(at(Some(0.42), true, Some(0.3)), 0.3, "as somebody had it");
        assert_eq!(
            at(Some(0.42), false, Some(0.8)),
            0.8,
            "nothing was heard yet"
        );
        assert_eq!(at(None, true, None), LOW, "nobody knows how loud it was");
        assert_eq!(at(None, true, Some(0.8)), LOW);
        let mut levels = levels(system(), None, true);
        levels.known.insert(m4().card, 0.8);
        assert_eq!(levels.on_moving(&m4(), 0.2), 0.2, "turned down by hand");
    }

    #[test]
    fn what_was_heard_is_known_while_nothing_plays() {
        let mut levels = levels(system(), None, false);
        assert_eq!(levels.follow(1.0, Some(0.42), true), None);
        // Turned off there, or gone, or somebody plays on no card for a while.
        levels.follow(1.0, Some(0.0), false);
        levels.follow(1.0, None, false);
        assert_eq!(levels.on_moving(&m4(), 1.0), 0.42);
        let null = place(NULL, false);
        assert_eq!(levels.on_moving(&null, 1.0), 1.0);
        levels.moved(null, 1.0);
        levels.follow(1.0, None, true);
        assert_eq!(levels.on_moving(&m4(), 1.0), 0.42);
        assert_eq!(levels.on_moving(&system(), 1.0), 0.42);
    }

    #[test]
    fn a_level_chosen_where_nobody_knows_the_systems_volume_counts() {
        let mut levels = levels(system(), Some(0.8), true);
        levels.known.insert(m4().card, 0.8);
        levels.chosen(0.8, 0.2);
        levels.follow(0.2, None, true);
        assert!((levels.on_moving(&m4(), 0.2) - 0.2).abs() < 1e-6);
    }

    #[test]
    fn the_systems_volume_is_waited_for_until_it_is_known() {
        let mut levels = levels(system(), Some(0.42), true);
        levels.settles();
        assert_eq!(levels.follow(0.42, None, true), None);
        assert_eq!(levels.settling, Some((0.42, None)));
        assert_eq!(levels.follow(0.42, Some(0.42), true), None);
        levels.settling = Some((0.42, Some(Instant::now())));
        assert_eq!(
            levels.follow(0.42, Some(0.0), true),
            None,
            "muted just then"
        );
        assert_eq!(levels.follow(0.42, Some(0.42), true), Some(1.0));
        assert_eq!(levels.settling, None);
        // One by its name that the system never carries is not waited for.
        levels.moved(place("USB Audio", false), 0.42);
        levels.follow(0.42, None, true);
        levels.settling = Some((0.42, Some(Instant::now())));
        levels.follow(0.42, None, true);
        assert_eq!(levels.settling, None);
    }

    #[test]
    fn the_systems_output_ends_as_loud_as_the_card_was() {
        let mut levels = levels(m4(), Some(0.42), true);
        assert_eq!(levels.on_moving(&system(), 0.42), 0.42);
        levels.moved(system(), 0.42);
        assert_eq!(levels.follow(0.42, None, true), None);
        // Loud enough here, but the sound may still move on.
        assert_eq!(levels.follow(0.42, Some(0.42), true), None);
        assert_eq!(levels.follow(0.42, Some(1.0), true), None);
        let late = |levels: &mut Levels| {
            levels.settling = levels
                .settling
                .map(|(heard, _)| (heard, Some(Instant::now())));
        };
        let mut other = levels_at(&levels);
        late(&mut levels);
        assert_eq!(levels.follow(0.42, Some(0.42), true), Some(1.0));
        assert_eq!(levels.of_card(SYSTEM), 1.0);
        assert_eq!(levels.follow(1.0, Some(0.42), true), None);
        assert_eq!(levels.heard, Some(0.42));
        // Raised by then, it is lowered at once.
        assert_eq!(other.follow(1.0, Some(0.84), true), Some(0.5));
        // Turned by hand, it stays so.
        other.chosen(0.5, 0.7);
        assert_eq!(other.follow(0.7, Some(0.84), true), None);
        assert_eq!(other.of_card(SYSTEM), 0.7);
    }

    #[test]
    fn a_level_that_is_in_use_again_is_not_written_down_as_ended() {
        let (tell, told) = channel();
        let mut levels = levels(Place::default(), None, false);
        levels.writer = Some((tell, std::thread::spawn(|| {})));
        levels.known.insert(SYSTEM.into(), 0.3);
        assert_eq!(levels.starts(system(), None), 0.3);
        let in_use = Entry {
            level: 0.3,
            ended: None,
        };
        assert_eq!(told.try_recv(), Ok((SYSTEM.to_string(), Some(in_use))));
        // So is one that the patch comes to later.
        levels.moved(m4(), 0.3);
        levels.moved(system(), 0.3);
        assert_eq!(
            told.try_iter().last(),
            Some((SYSTEM.to_string(), Some(in_use)))
        );
        // Another engine may have it on the system's output meanwhile.
        levels.moved(m4(), 0.3);
        let left = told.try_iter().find(|(card, _)| card == SYSTEM);
        assert!(left.is_some_and(|(_, entry)| entry.unwrap().ended.is_some()));
        levels.end();
        assert_eq!(told.try_iter().find(|(card, _)| card == SYSTEM), None);
    }

    fn levels_at(from: &Levels) -> Levels {
        let mut levels = levels(from.on.clone(), from.heard, from.sounded);
        levels.settling = from.settling;
        levels
    }

    #[test]
    fn an_engine_that_does_not_find_its_card_is_no_louder_than_that_was() {
        let mut levels = levels(Place::default(), None, false);
        levels.known.insert(m4().card, 0.42);
        assert_eq!(levels.starts(system(), Some("M4 (USB) 3+4")), 0.42);
        assert!(levels.settling.is_some());
        assert_eq!(levels.starts(m4(), None), 0.42);
        assert_eq!(levels.starts(place("Other", true), None), 1.0);
    }

    #[test]
    fn a_cards_pairs_share_a_level() {
        let of = |name| Place::new(Some(name), name, true);
        assert_eq!(of("M4 (USB)"), of("M4 (USB) 3+4"));
        assert_eq!(Place::new(None, "Speakers", false).card, SYSTEM);
        assert_eq!(Place::new(Some(LISTED), LISTED, false).card, SYSTEM);
        let levels = levels(of("M4 (USB)"), Some(0.3), true);
        assert_eq!(levels.on_moving(&of("M4 (USB) 3+4"), 0.3), 0.3);
    }

    #[test]
    fn levels_are_kept_by_card() {
        let dir = std::env::temp_dir().join(format!("oj-levels-{}", std::process::id()));
        let file = dir.join("levels");
        let say = |card: &str, level: Option<f32>, ended| {
            let entry = level.map(|level| Entry { level, ended });
            write(&file, &HashMap::from([(card.to_string(), entry)])).unwrap();
        };
        say("M4 (USB)", Some(0.42), None);
        say(SYSTEM, Some(0.5), None);
        say("M4 (USB)", Some(0.7), None);
        say("Gone", Some(0.7), None);
        say("Gone", None, None);
        let read = || std::fs::read_to_string(&file).unwrap();
        assert_eq!(read(), "0.50\tdefault\n0.70\tM4 (USB)\n");
        // After a crash it counts whenever that was; after a proper end soon.
        assert_eq!(known(&read(), 1_000_000).get(SYSTEM), Some(&0.5));
        say(SYSTEM, Some(0.5), Some(1_000_000));
        assert_eq!(read(), "0.50\tdefault\t1000000\n0.70\tM4 (USB)\n");
        assert_eq!(known(&read(), 1_000_100).get(SYSTEM), Some(&0.5));
        assert_eq!(known(&read(), 1_010_000).get(SYSTEM), None);
        assert_eq!(known(&read(), 1_010_000).get("M4 (USB)"), Some(&0.7));
        assert_eq!(entry("7\tM4"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
