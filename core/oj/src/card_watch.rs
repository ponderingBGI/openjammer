//! A sound card behind PipeWire that drops out: a bad cable takes it away
//! for a moment, PipeWire moves the sound elsewhere and back by itself, and
//! the engine, which plays to PipeWire, hears nothing of it. Nobody would
//! say why a held note stopped, and a card that comes back under another
//! name (without its serial number) has another volume.
//!
//! So `pw-dump --monitor`, which comes with PipeWire, is read on a thread of
//! its own, far from the sound: which cards this engine is linked to, when
//! one of them goes and is back, and how loud it was. A card that comes back
//! at another level is given the one it had, never a louder one. Without
//! `pw-dump` nothing is watched and nothing is lost.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How long after our last link to a card its going still counts as ours:
/// PipeWire takes the links away before the card.
const JUST_USED: Duration = Duration::from_secs(2);
/// How long after a card is back its level is held to what it was: the
/// system's own memory of the card sets one too, a moment later. After that
/// the level belongs to whoever turns it.
const HELD: Duration = Duration::from_secs(1);
/// How often the level of one returned card is set at most, so that nobody
/// is fought over it.
const SETS: u32 = 3;

/// How loud a card is set: its loudest channel, linear, and whether it is
/// muted.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Level {
    volume: f64,
    muted: bool,
}

impl Level {
    fn is(&self, other: &Level) -> bool {
        self.muted == other.muted && (self.volume - other.volume).abs() < 0.001
    }
}

/// What is to be done or said.
#[derive(Clone, Debug, PartialEq)]
enum Heard {
    Lost(String),
    Back,
    /// Give the card with this id this level.
    Set(u64, Level),
}

/// What tells a card again after it came back: whether it plays or
/// captures, and what it is called. Its number, its ALSA card and even its
/// PipeWire name change when it does.
type Key = (String, String);

struct Card {
    key: Key,
    /// Whether it is one, and no output that a program made (an equalizer
    /// for all that the computer plays), whose sound goes on to a card.
    real: bool,
    name: String,
    level: Option<Level>,
    /// When a link of ours to it was last there.
    used: Option<Instant>,
    /// The level it had before it went, held until then, set so many times.
    held: Option<(Level, Instant, u32)>,
}

/// What PipeWire has, as far as it concerns the sound of one process.
struct Graph {
    pid: u64,
    clients: HashSet<u64>,
    /// Its own streams, and how loud each is set, as the system can too.
    streams: HashMap<u64, Option<Level>>,
    cards: HashMap<u64, Card>,
    links: HashMap<u64, (u64, u64)>,
    away: HashMap<Key, Option<Level>>,
}

impl Graph {
    fn new(pid: u64) -> Graph {
        Graph {
            pid,
            clients: HashSet::new(),
            streams: HashMap::new(),
            cards: HashMap::new(),
            links: HashMap::new(),
            away: HashMap::new(),
        }
    }

    /// Take one list of what is new, changed or gone.
    fn hear(&mut self, objects: &[Value], now: Instant) -> Vec<Heard> {
        let mut heard = Vec::new();
        // What a link was to is known until the links that went are taken.
        self.mark(now);
        for object in objects {
            let Some(id) = object["id"].as_u64() else {
                continue;
            };
            let info = &object["info"];
            // A number is given again: what is new under it is another.
            if info.is_null() {
                heard.extend(self.gone(id, now));
                continue;
            }
            match object["type"].as_str().unwrap_or_default() {
                "PipeWire:Interface:Client" => {
                    let pid = &info["props"]["application.process.id"];
                    let pid = pid.as_u64().or_else(|| pid.as_str()?.parse().ok());
                    if pid == Some(self.pid) {
                        self.clients.insert(id);
                    }
                }
                "PipeWire:Interface:Node" => heard.extend(self.node(id, info, now)),
                "PipeWire:Interface:Link" => {
                    let end = |which: &str| info[which].as_u64();
                    if let (Some(from), Some(to)) = (end("output-node-id"), end("input-node-id")) {
                        self.links.insert(id, (from, to));
                    }
                }
                _ => {}
            }
        }
        for id in self.mark(now) {
            let key = &self.cards[&id].key;
            if self.away.remove(key).is_some() && self.away.is_empty() {
                heard.push(Heard::Back);
            }
        }
        heard
    }

    fn node(&mut self, id: u64, info: &Value, now: Instant) -> Option<Heard> {
        let props = &info["props"];
        let class = props["media.class"].as_str().unwrap_or_default();
        if class.starts_with("Stream/") {
            if props["client.id"]
                .as_u64()
                .is_some_and(|client| self.clients.contains(&client))
            {
                let was = self.streams.get(&id).copied().flatten();
                self.streams.insert(id, level(info).or(was));
            }
            return None;
        }
        if class != "Audio/Sink" && class != "Audio/Source" {
            return None;
        }
        let text = |key: &str| props[key].as_str().filter(|said| !said.is_empty());
        let called = text("node.description").or_else(|| text("node.name"))?;
        let key = (class.to_string(), called.to_string());
        let level = level(info);
        let away = self.away.get(&key).copied();
        let card = self.cards.entry(id).or_insert_with(|| Card {
            key,
            real: !props["device.id"].is_null(),
            name: text("node.nick").unwrap_or(called).to_string(),
            level: None,
            // One that is back is ours before the links are.
            used: away.map(|_| now),
            held: away.flatten().map(|was| (was, now + HELD, 0)),
        });
        card.level = level.or(card.level);
        let (was, until, sets) = card.held.as_mut()?;
        if now > *until || *sets == SETS {
            card.held = None;
            return None;
        }
        if card.level?.is(was) {
            return None;
        }
        *sets += 1;
        Some(Heard::Set(id, *was))
    }

    fn gone(&mut self, id: u64, now: Instant) -> Option<Heard> {
        self.clients.remove(&id);
        self.streams.remove(&id);
        self.links.remove(&id);
        let card = self.cards.remove(&id)?;
        if now.duration_since(card.used?) > JUST_USED {
            return None;
        }
        let first = self.away.is_empty();
        // One that goes again before its level was set still had the old one.
        let level = match card.held {
            Some((was, until, _)) if now <= until => Some(was),
            _ => card.level,
        };
        self.away.insert(card.key, level);
        first.then_some(Heard::Lost(card.name))
    }

    /// Note when each card was last linked to us, and return those that are.
    fn mark(&mut self, now: Instant) -> Vec<u64> {
        let mut linked = Vec::new();
        for (from, to) in self.links.values() {
            for (ours, card) in [(from, to), (to, from)] {
                if !self.streams.contains_key(ours) {
                    continue;
                }
                if let Some(found) = self.cards.get_mut(card) {
                    found.used = Some(now);
                    linked.push(*card);
                }
            }
        }
        linked
    }
}

impl Graph {
    /// How loud the system plays what this process sends it, linear: the
    /// stream's own volume and its card's. `None` while nothing is linked.
    /// Where a program is between, whose way on is not known, it counts as
    /// played on the quietest card that is in use.
    fn volume(&self) -> Option<f64> {
        let heard = |level: Level| if level.muted { 0.0 } else { level.volume };
        let quietest = || {
            let played = self.links.values().filter_map(|(_, to)| self.cards.get(to));
            let real = played
                .filter(|card| card.real)
                .filter_map(|card| card.level);
            real.map(heard).reduce(f64::min).unwrap_or(1.0)
        };
        (self.links.values())
            .filter_map(|(from, to)| {
                let stream = self.streams.get(from)?;
                let card = self.cards.get(to)?;
                let on = if card.real { 1.0 } else { quietest() };
                Some(stream.map_or(1.0, heard) * heard(card.level?) * on)
            })
            .reduce(f64::max)
    }
}

/// The level a node says it has.
fn level(info: &Value) -> Option<Level> {
    info["params"]["Props"]
        .as_array()?
        .iter()
        .find_map(|props| {
            let volumes = props["channelVolumes"].as_array()?;
            Some(Level {
                volume: volumes.iter().filter_map(Value::as_f64).reduce(f64::max)?,
                muted: props["mute"].as_bool().unwrap_or(false),
            })
        })
}

/// How often the card went away, and for how long: what `audio` says of it.
#[derive(Default)]
pub struct Losses {
    count: u64,
    /// How long it was away in all, without the time under way, and how
    /// long the last time.
    away: Duration,
    last_away: Duration,
    /// Its name, and when it last went, in milliseconds since 1970.
    last: Option<(String, u128)>,
    since: Option<Instant>,
}

impl Losses {
    pub fn lost(&mut self, name: &str) {
        if self.since.is_some() {
            return;
        }
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        self.count += 1;
        self.last = Some((name.to_string(), at.as_millis()));
        self.since = Some(Instant::now());
    }

    pub fn back(&mut self) {
        if let Some(since) = self.since.take() {
            self.last_away = since.elapsed();
            self.away += self.last_away;
        }
    }

    /// `losses=<n> away_ms=<ms> away=<yes|no>`, then, once there was one,
    /// `last_ms=<ms> lost_at=<ms since 1970> lost="<card>"` of the last.
    pub fn describe(&self) -> String {
        let now = self.since.map(|at| at.elapsed());
        let away = self.away + now.unwrap_or_default();
        let mut said = format!(
            "losses={} away_ms={} away={}",
            self.count,
            away.as_millis(),
            if self.since.is_some() { "yes" } else { "no" },
        );
        if let Some((name, at)) = &self.last {
            let last = now.unwrap_or(self.last_away).as_millis();
            said.push_str(&format!(" last_ms={last} lost_at={at} lost={name:?}"));
        }
        said
    }
}

/// How often a card that somebody switched away from is looked for, and how
/// many looks in a row must find it: a loose cable gives it back for a moment.
/// Only Linux says without listing them whether the cards are others.
const LOOK_EVERY: Duration = Duration::from_secs(if cfg!(target_os = "linux") { 1 } else { 5 });
const STEADY: u32 = if cfg!(target_os = "linux") { 5 } else { 2 };

/// A card chosen by its name that went away, and that somebody switched away
/// from meanwhile. Going back is theirs to choose: `audio` only says when the
/// card is there again, for whoever offers it.
pub struct Left {
    card: String,
    /// The thread that looks ends when this is let go.
    there: Arc<AtomicBool>,
    said: bool,
}

impl Left {
    pub fn look_for(card: String) -> Option<Left> {
        let there = Arc::new(AtomicBool::new(false));
        let (wanted, tells) = (card.clone(), Arc::downgrade(&there));
        let looks = move || {
            crate::background::give_way();
            let mut look = crate::sound::Look::default();
            let mut found = 0;
            loop {
                std::thread::sleep(LOOK_EVERY);
                let Some(there) = tells.upgrade() else {
                    return;
                };
                found = match look.finds(&wanted) {
                    true => (found + 1).min(STEADY),
                    false => 0,
                };
                there.store(found == STEADY, Ordering::Relaxed);
            }
        };
        let thread = std::thread::Builder::new().name("oj look for card".into());
        thread.spawn(looks).ok()?;
        Some(Left {
            card,
            there,
            said: false,
        })
    }

    pub fn card(&self) -> &str {
        &self.card
    }

    pub fn is_there(&self) -> bool {
        self.there.load(Ordering::Relaxed)
    }

    /// Whether it came or went since this was last asked.
    pub fn take_changed(&mut self) -> bool {
        let there = self.is_there();
        std::mem::replace(&mut self.said, there) != there
    }
}

/// The thread that watches, asked for what it heard.
pub struct Watch {
    #[cfg(target_os = "linux")]
    heard: std::sync::mpsc::Receiver<Option<String>>,
    #[cfg(target_os = "linux")]
    dump: std::sync::Arc<std::sync::Mutex<Option<std::process::Child>>>,
    /// [`Graph::volume`], as the bits of a number, which is none at first.
    #[cfg(target_os = "linux")]
    volume: Arc<std::sync::atomic::AtomicU64>,
}

#[cfg(not(target_os = "linux"))]
impl Watch {
    /// Only PipeWire hides a card that went.
    pub fn start() -> Watch {
        Watch {}
    }

    pub fn tell(&mut self, _: &mut Losses, _: bool) -> bool {
        false
    }

    /// Here every way to a card goes through the system's volume.
    pub fn volume(&self) -> Option<f32> {
        None
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::AtomicU64;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Arc, Mutex};

    impl Watch {
        /// Watch the cards this process plays on and hears.
        pub fn start() -> Watch {
            let (say, heard) = channel();
            let dump = Arc::new(Mutex::new(None));
            let kept = dump.clone();
            let volume = Arc::new(AtomicU64::new(f64::NAN.to_bits()));
            let loud = volume.clone();
            // A thread that cannot be made watches nothing.
            let _ = std::thread::Builder::new()
                .name("card watch".into())
                .spawn(move || watch(&say, &kept, &loud));
            Watch {
                heard,
                dump,
                volume,
            }
        }

        /// How loud the system plays the patch, as its slider shows it, where
        /// it is known: 0 when it is muted there.
        // For a slider, not for sound: it may differ in its last digit.
        #[allow(clippy::disallowed_methods)]
        pub fn volume(&self) -> Option<f32> {
            let linear = f64::from_bits(self.volume.load(Ordering::Relaxed));
            (!linear.is_nan()).then(|| linear.cbrt() as f32)
        }

        /// Pass on what was heard since the last time, or leave it out when
        /// it does not count; whether any was passed on.
        pub fn tell(&mut self, losses: &mut Losses, counts: bool) -> bool {
            let mut any = false;
            for said in self.heard.try_iter().filter(|_| counts) {
                any = true;
                match said {
                    Some(name) => losses.lost(&name),
                    None => losses.back(),
                }
            }
            any
        }
    }

    impl Drop for Watch {
        fn drop(&mut self) {
            if let Ok(mut dump) = self.dump.lock() {
                if let Some(mut dump) = dump.take() {
                    let _ = dump.kill();
                    let _ = dump.wait();
                }
            }
        }
    }

    /// Read `pw-dump` until the engine lets go; when it ends because
    /// PipeWire did, it is started again, ever more rarely while it fails.
    fn watch(say: &Sender<Option<String>>, kept: &Arc<Mutex<Option<Child>>>, loud: &AtomicU64) {
        let says = |volume: Option<f64>| {
            loud.store(volume.unwrap_or(f64::NAN).to_bits(), Ordering::Relaxed);
        };
        let mut wait = Duration::from_secs(1);
        loop {
            let began = Instant::now();
            let started = Command::new("pw-dump")
                .args(["--monitor", "--no-colors"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn();
            let Ok(mut dump) = started else {
                return;
            };
            let Some(said) = dump.stdout.take() else {
                return;
            };
            if let Ok(mut kept) = kept.lock() {
                *kept = Some(dump);
            }
            let mut graph = Graph::new(std::process::id().into());
            let lists = serde_json::Deserializer::from_reader(std::io::BufReader::new(said))
                .into_iter::<Vec<Value>>();
            for list in lists {
                let Ok(list) = list else { break };
                let heard = graph.hear(&list, Instant::now());
                says(graph.volume());
                for heard in heard {
                    let told = match heard {
                        Heard::Lost(name) => say.send(Some(name)),
                        Heard::Back => say.send(None),
                        Heard::Set(id, level) => {
                            set(id, level);
                            Ok(())
                        }
                    };
                    if told.is_err() {
                        return;
                    }
                }
            }
            says(None);
            // PipeWire went: what is away now is the sound system, which the
            // engine sees for itself.
            if !graph.away.is_empty() && say.send(None).is_err() {
                return;
            }
            // Taken by the engine as it let go, or ended by itself.
            let Some(mut dump) = kept.lock().ok().and_then(|mut kept| kept.take()) else {
                return;
            };
            let _ = dump.kill();
            let _ = dump.wait();
            wait = match began.elapsed() > Duration::from_secs(10) {
                true => Duration::from_secs(1),
                false => (wait * 2).min(Duration::from_secs(60)),
            };
            std::thread::sleep(wait);
            if Arc::strong_count(kept) == 1 {
                return;
            }
        }
    }

    /// Set a card's level. `wpctl` asks the session manager, which sets the
    /// card's own mixer and keeps the level for the next time. It takes the
    /// volume as a slider shows it, the cube root of the linear one. The
    /// volume is set before a mute is taken off, and after one is put on.
    // A command's argument, not sound: it may differ in its last digit.
    #[allow(clippy::disallowed_methods)]
    fn set(id: u64, level: Level) {
        let id = id.to_string();
        let volume = format!("{:.4}", level.volume.cbrt());
        let muted = if level.muted { "1" } else { "0" };
        let mut asks = [["set-volume", &id, &volume], ["set-mute", &id, muted]];
        if level.muted {
            asks.reverse();
        }
        for ask in asks {
            let _ = Command::new("wpctl")
                .args(ask)
                .env("LC_ALL", "C")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sink(id: u64, name: &str, volume: f64) -> Value {
        json!({"id": id, "type": "PipeWire:Interface:Node", "info": {
            "props": {"media.class": "Audio/Sink", "node.name": name, "node.nick": "M4",
                      "node.description": "M Series Headphone + Monitor Out"},
            "params": {"Props": [{"mute": false, "channelVolumes": [volume, volume]}, {"params": []}]}}})
    }

    fn link(id: u64, from: u64, to: u64) -> Value {
        json!({"id": id, "type": "PipeWire:Interface:Link",
               "info": {"output-node-id": from, "input-node-id": to, "state": "active"}})
    }

    fn gone(id: u64) -> Value {
        json!({"id": id, "type": null, "info": null})
    }

    /// Our stream (78) on the M4 (136), with another program's (90) on the
    /// laptop's own output (50).
    fn playing(volume: f64, now: Instant) -> Graph {
        let mut graph = Graph::new(4242);
        let client = |id: u64, pid: u64| {
            json!({"id": id, "type": "PipeWire:Interface:Client",
                   "info": {"props": {"application.process.id": pid}}})
        };
        let stream = |id: u64, client: u64| {
            json!({"id": id, "type": "PipeWire:Interface:Node",
                   "info": {"props": {"media.class": "Stream/Output/Audio", "client.id": client}}})
        };
        let mut speakers = sink(50, "alsa_output.pci", 0.2);
        speakers["info"]["props"]["node.description"] = json!("Speakers");
        let all = [
            client(86, 4242),
            client(87, 7),
            stream(78, 86),
            stream(90, 87),
            speakers,
            sink(
                136,
                "alsa_output.usb-MOTU_M4_M4MA-00.HiFi__Line1__sink.4",
                volume,
            ),
            link(101, 78, 136),
            link(102, 90, 50),
        ];
        assert_eq!(graph.hear(&all, now), []);
        graph
    }

    const LEVEL: fn(f64) -> Level = |volume| Level {
        volume,
        muted: false,
    };

    #[test]
    fn a_card_that_flickers_is_lost_once_and_gets_its_level_back() {
        let now = Instant::now();
        let at = |ms: u64| now + Duration::from_millis(ms);
        let mut graph = playing(0.343, now);
        // The links go first, then the card; the sound moves to the laptop.
        assert_eq!(graph.hear(&[gone(101)], at(60_000)), []);
        assert_eq!(
            graph.hear(&[gone(136)], at(60_010)),
            [Heard::Lost("M4".into())]
        );
        assert_eq!(graph.hear(&[link(103, 78, 50)], at(60_020)), []);
        // Back under another name and number, at 40%.
        let back = |volume| sink(140, "alsa_output.usb-MOTU_M4-00.HiFi__Line1__sink", volume);
        assert_eq!(
            graph.hear(&[back(0.064)], at(60_500)),
            [Heard::Set(140, LEVEL(0.343))]
        );
        // Away again before that was done: it still had the old level.
        assert_eq!(graph.hear(&[gone(140)], at(60_600)), []);
        let again = |volume| sink(141, "alsa_output.usb-MOTU_M4-00.HiFi__Line1__sink", volume);
        assert_eq!(
            graph.hear(&[again(0.064)], at(60_900)),
            [Heard::Set(141, LEVEL(0.343))]
        );
        assert_eq!(graph.hear(&[again(0.343)], at(60_950)), []);
        assert_eq!(
            graph.hear(&[gone(103), link(104, 78, 141)], at(61_000)),
            [Heard::Back]
        );
        // Later the level is whoever turns it.
        assert_eq!(graph.hear(&[again(0.1)], at(70_000)), []);
        assert_eq!(
            graph.hear(&[gone(141)], at(80_000)),
            [Heard::Lost("M4".into())]
        );
        assert_eq!(
            graph.hear(&[sink(150, "m4", 1.0)], at(80_500)),
            [Heard::Set(150, LEVEL(0.1))],
            "a card that comes back louder is turned down"
        );
    }

    #[test]
    fn how_loud_we_are_heard_is_the_stream_and_its_card() {
        let now = Instant::now();
        let mut graph = playing(0.343, now);
        assert_eq!(graph.volume(), Some(0.343));
        let stream = |volume: f64, muted: bool| {
            json!({"id": 78, "type": "PipeWire:Interface:Node", "info": {
                "props": {"media.class": "Stream/Output/Audio", "client.id": 86},
                "params": {"Props": [{"mute": muted, "channelVolumes": [volume]}]}}})
        };
        graph.hear(&[stream(0.5, false)], now);
        assert_eq!(graph.volume(), Some(0.1715));
        graph.hear(&[stream(0.5, true)], now);
        assert_eq!(graph.volume(), Some(0.0));
        graph.hear(&[stream(1.0, false), gone(101)], now);
        assert_eq!(graph.volume(), None, "nothing of ours is linked");
        graph.hear(&[link(103, 78, 50)], now);
        assert_eq!(graph.volume(), Some(0.2), "it moved to the speakers");
        // An equalizer at full, which plays on the M4.
        let mut real = sink(136, "alsa_output.usb-MOTU_M4", 0.343);
        real["info"]["props"]["device.id"] = json!(160);
        let mut equalizer = sink(60, "easyeffects_sink", 1.0);
        equalizer["info"]["props"]["node.description"] = json!("Equalizer");
        let now = now + Duration::from_secs(5);
        graph.hear(&[gone(136), gone(103), equalizer, link(104, 78, 60)], now);
        graph.hear(&[real, link(105, 61, 136)], now);
        assert_eq!(graph.volume(), Some(0.343));
    }

    #[test]
    fn a_card_we_do_not_play_on_may_go() {
        let now = Instant::now();
        let mut graph = playing(1.0, now);
        assert_eq!(graph.hear(&[gone(102), gone(50)], now), []);
        // The sound was moved away from the M4 by hand, long before it went.
        assert_eq!(graph.hear(&[gone(101)], now), []);
        assert_eq!(graph.hear(&[gone(136)], now + Duration::from_secs(5)), []);
    }

    #[test]
    fn a_level_is_not_fought_over() {
        let now = Instant::now();
        let mut graph = playing(1.0, now);
        graph.hear(&[gone(101), gone(136)], now);
        let sets: usize = (0..10)
            .map(|_| graph.hear(&[sink(140, "m4", 0.064)], now).len())
            .sum();
        assert_eq!(sets, SETS as usize);
    }

    #[test]
    fn losses_say_how_often_and_which() {
        let mut losses = Losses::default();
        assert_eq!(losses.describe(), "losses=0 away_ms=0 away=no");
        losses.lost("M4");
        losses.lost("the same moment");
        assert!(losses.describe().contains("losses=1"));
        assert!(losses.describe().contains("away=yes"));
        losses.back();
        assert!(
            losses.describe().ends_with("lost=\"M4\""),
            "{}",
            losses.describe()
        );
        assert!(losses.describe().contains("away=no"));
    }
}
