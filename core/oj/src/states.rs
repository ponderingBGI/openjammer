//! What the plugins of a served patch hold of their own, kept by itself.
//!
//! A preset picked in a plugin's window is in the plugin and nowhere else
//! until its state is a blob beside the patch and an op names it. The
//! service sees to that for each plugin whose editor was opened: a moment
//! after its last change, when its window closes, and when the service ends.
//! None of it holds up a block of sound: the plugin's host is asked and not
//! waited for, and the bytes, which may be many megabytes, are hashed and
//! written on a thread of their own ([`Keeper`]).

use oj_core::{Blob, Const};

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender};
use std::time::{Duration, Instant};

/// A change is kept once the plugin has been still for this long: a preset
/// is one change, and so is a knob being turned.
const SETTLES: Duration = Duration::from_secs(1);

/// A plugin that is never still, or a person who is not, is kept this often.
const AT_MOST: Duration = Duration::from_secs(10);

/// How many changes in a row are kept that may only be what a plugin says of
/// a state it was given: enough for a person who undoes a preset and picks
/// the next, again and again, and an end to two engines that answer each
/// other.
const DOUBTS: u32 = 8;

/// What a plugin had been given when its state was asked for: the state the
/// patch named, and how many it was given. A state that was asked for before
/// another was named or given is an older one, and is not kept.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Given {
    pub named: Option<[u8; 32]>,
    pub gives: u64,
}

/// The plugins whose state may not be what the patch names.
#[derive(Debug, Default)]
pub(crate) struct Unkept {
    nodes: BTreeMap<String, Changing>,
}

/// One of them. It is let go of once its editor is closed and what it holds
/// is kept.
#[derive(Debug)]
struct Changing {
    /// The instance it runs as: one started anew holds what the patch names.
    instance: u32,
    /// Its editor is open, or is asked to open.
    open: bool,
    opens: bool,
    /// When it first and last changed since its state was last asked for.
    changed: Option<(Instant, Instant)>,
    /// How many of its last changes were in doubt ([`Unkept::perhaps`]).
    doubts: u32,
    /// It is asked at once, whether it said that it changed or not: some
    /// plugins do not say.
    now: bool,
    /// What a person picked in its window, a preset say, that is not told
    /// yet.
    pick: Option<Pick>,
    /// A pick was told and the state it left is not named yet: the next is
    /// one step with it.
    owes: bool,
    /// How many sounds clients asked it to load that it has not answered yet.
    loads: u32,
    /// The client that asked for the last of them, while what comes with it
    /// is told: that is its doing, and not that of the window's person.
    by: Option<u64>,
    /// The client that was told its last pick.
    told: Option<u64>,
    /// How many of the sounds it was asked for were taken back before it
    /// answered: they are nobody's when it does.
    void: u32,
    /// What it held when its editor opened or a sound was asked for, where
    /// the patch named nothing: what a pick is taken back to; and whether it
    /// is asked for that.
    before: Option<[u8; 32]>,
    asks_before: bool,
    /// The instance whose state was asked for and is not kept yet, and what
    /// it had been given then.
    asked: Option<(u32, Given)>,
}

/// Something a person picked in a plugin's window, or a sound that a client
/// had it load.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Pick {
    /// The state the patch named then, if it named one.
    pub named: Option<Const>,
    /// The sounds in it, as the lines that say they are there: they are said
    /// with what takes them back.
    pub sounds: Vec<String>,
}

impl Changing {
    fn of(instance: u32) -> Changing {
        Changing {
            instance,
            open: false,
            opens: false,
            changed: None,
            doubts: 0,
            now: false,
            pick: None,
            owes: false,
            loads: 0,
            by: None,
            told: None,
            void: 0,
            before: None,
            asks_before: false,
            asked: None,
        }
    }

    /// Whether what it does now comes with a sound that a client asked for.
    fn sounds(&self) -> bool {
        self.loads > 0 || (self.by.is_some() && (self.owes || self.pick.is_some()))
    }

    /// Whether more is to come before a pick is told.
    fn waits(&self) -> bool {
        self.asks_before || self.loads > 0
    }

    /// Whether nothing is left to keep, now or later.
    fn done(&self) -> bool {
        !self.open
            && !self.opens
            && !self.now
            && self.changed.is_none()
            && self.asked.is_none()
            && self.pick.is_none()
            && self.loads == 0
            && self.void == 0
    }
}

impl Unkept {
    /// A node's editor was opened: from now on its changes are kept.
    pub fn opened(&mut self, node: &str, instance: u32) {
        match self.nodes.get_mut(node) {
            Some(n) if n.instance == instance => {
                n.open = true;
                n.opens = false;
            }
            _ => {
                let fresh = Changing {
                    open: true,
                    ..Changing::of(instance)
                };
                self.nodes.insert(node.to_string(), fresh);
            }
        }
    }

    /// A plugin changed. One whose editor was not opened here is passed over:
    /// what moves it is the patch, and the patch has that. Whether it is
    /// kept.
    pub fn changed(&mut self, node: &str, at: Instant) -> bool {
        let Some(n) = self.nodes.get_mut(node) else {
            return false;
        };
        let first = n.changed.map_or(at, |(first, _)| first);
        n.changed = Some((first, at));
        n.doubts = 0;
        true
    }

    /// A plugin changed with nobody turning a control: in its open window a
    /// person picked something, or it loads what a client asked for. The
    /// patch names the state `named` then.
    pub fn picked(&mut self, node: &str, named: impl FnOnce() -> Option<Const>) {
        if let Some(n) = self.nodes.get_mut(node) {
            let loads = n.sounds();
            if (n.open || loads) && n.pick.is_none() {
                if !loads {
                    n.by = None;
                }
                n.pick = Some(Pick {
                    named: named(),
                    sounds: Vec::new(),
                });
            }
        }
    }

    /// The client whose doing a node's last pick is, when that is a sound it
    /// asked for.
    pub fn by(&self, node: &str) -> Option<u64> {
        self.nodes.get(node)?.by
    }

    /// The nodes with a pick to tell. One whose state from before is still
    /// asked for waits for that, and one that still loads a sound for it.
    pub fn picks(&self) -> Vec<String> {
        (self.nodes.iter())
            .filter(|(_, n)| n.pick.is_some() && !n.waits())
            .map(|(node, _)| node.clone())
            .collect()
    }

    /// Whether a node has a pick that cannot be told yet.
    pub fn pick_waits(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_some_and(|n| n.pick.is_some() && n.waits())
    }

    /// Take a node's pick, to tell it to `hand`: with whether it is one step
    /// with the one before it, which that client was told, and whether the
    /// state it left is still to be named.
    pub fn told(&mut self, node: &str, hand: Option<u64>) -> Option<(Pick, bool, bool)> {
        let n = self.nodes.get_mut(node)?;
        let pick = n.pick.take()?;
        let more = n.owes && n.told == hand;
        n.told = hand;
        n.owes = n.changed.is_some() || n.asked.is_some();
        Some((pick, more, n.owes))
    }

    /// Whether what changes in a node's plugin is kept.
    pub fn keeps(&self, node: &str) -> bool {
        self.nodes.contains_key(node)
    }

    /// Whether what a node's plugin was asked for is what a person picked.
    pub fn is_pick(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_some_and(|n| n.owes || n.pick.is_some())
    }

    /// The state a node's plugin was asked for is named.
    pub fn named(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.owes &= n.changed.is_some();
        }
    }

    /// Whether what a node's plugin does now comes with a sound that a client
    /// asked for.
    pub fn sounds(&self, node: &str) -> bool {
        self.nodes.get(node).is_some_and(Changing::sounds)
    }

    /// Whether anyone can have moved a value of a node's plugin that it says:
    /// in its window, or with a sound. One it says of a state it was given is
    /// nobody's, and the patch has the last word on it.
    pub fn attended(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_some_and(|n| {
            // Closed since: what was picked in it may still move some.
            let picked = n.owes || n.pick.is_some();
            n.open || n.opens || n.now || picked || n.sounds()
        })
    }

    /// Whether the state that a node's last pick left is still to be named.
    pub fn owes(&self, node: &str) -> bool {
        self.nodes.get(node).is_some_and(|n| n.owes)
    }

    /// Whether what a node's last pick left is still to be named, before
    /// another goes over it. Its plugin is asked for that at once.
    pub fn leaves(&mut self, node: &str) -> bool {
        let Some(n) = self.nodes.get_mut(node) else {
            return false;
        };
        let told = n.pick.is_none() && n.loads == 0;
        n.now |= told && n.owes && n.asked.is_none();
        !told || n.owes
    }

    /// The client `by` has a node's plugin load a sound.
    pub fn load(&mut self, node: &str, instance: u32, by: u64) {
        let n = (self.nodes.entry(node.to_string())).or_insert_with(|| Changing::of(instance));
        n.loads += 1;
        n.by = Some(by);
    }

    /// The patch gives a node another state: what was picked in it is over,
    /// and the sounds it still loads come before that state.
    pub fn gives(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.void += std::mem::take(&mut n.loads);
            n.by = None;
            n.pick = None;
            n.owes = false;
        }
    }

    /// Whether the sound that a node's plugin answers for now was taken back
    /// before it did.
    pub fn is_void(&mut self, node: &str) -> bool {
        let Some(n) = self.nodes.get_mut(node).filter(|n| n.void > 0) else {
            return false;
        };
        n.void -= 1;
        true
    }

    /// It has it, which is to be `said`, or it could not load it.
    pub fn loaded(&mut self, node: &str, said: Option<String>) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.loads = n.loads.saturating_sub(1);
            if let Some(pick) = &mut n.pick {
                pick.sounds.extend(said);
            }
        }
    }

    /// A node's instance was asked for what it holds, before its editor is
    /// asked for or a sound.
    pub fn asked_before(&mut self, node: &str, instance: u32, given: Given) {
        let n = (self.nodes.entry(node.to_string())).or_insert_with(|| Changing::of(instance));
        n.asked = Some((instance, given));
        n.asks_before = true;
    }

    /// A node's editor is asked for, once what it held is.
    pub fn opens(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.opens = true;
        }
    }

    /// A node's editor did not open.
    pub fn not_opened(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.opens = false;
        }
    }

    /// Whether what a node holds before anything is done in its editor is
    /// not known, and can be asked for: it is asked for nothing else, and
    /// nothing was done.
    pub fn wants_before(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_none_or(|n| {
            n.asked.is_none() && n.before.is_none() && n.changed.is_none() && n.pick.is_none()
        })
    }

    /// Take a state as the one a node held before, if that is what it was
    /// asked for.
    pub fn is_before(&mut self, node: &str, hash: [u8; 32]) -> bool {
        let Some(n) = self.nodes.get_mut(node).filter(|n| n.asks_before) else {
            return false;
        };
        n.before = Some(hash);
        true
    }

    /// What a node held when its editor opened and the patch named nothing.
    pub fn before(&self, node: &str) -> Option<[u8; 32]> {
        self.nodes.get(node)?.before
    }

    /// A plugin changed, or speaks late of the state it was given: it is
    /// kept, up to [`DOUBTS`] times until it changes without a doubt. What
    /// it was given comes to nothing new.
    pub fn perhaps(&mut self, node: &str, at: Instant) {
        let Some(n) = self.nodes.get_mut(node) else {
            return;
        };
        if let Some((_, last)) = &mut n.changed {
            *last = at;
        } else if n.doubts < DOUBTS {
            n.changed = Some((at, at));
            n.doubts += 1;
        }
    }

    /// The patch took a value back that the state it names has, or a sound was
    /// loaded: the state is kept again, whether or not the editor was opened.
    pub fn owed(&mut self, node: &str, instance: u32, at: Instant) {
        if !self.changed(node, at) {
            let owed = Changing {
                changed: Some((at, at)),
                ..Changing::of(instance)
            };
            self.nodes.insert(node.to_string(), owed);
        }
    }

    /// A node's editor closed.
    pub fn closed(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.open = false;
            n.now = true;
        }
    }

    /// Every plugin is about to end.
    pub fn all(&mut self) {
        self.nodes.values_mut().for_each(|n| n.now = true);
    }

    /// Let go of the nodes whose plugin does not run any more or was started
    /// anew, and of changes that a state given since has undone. `running` gives the instance of a node, and
    /// when it was last given a state.
    pub fn follow(&mut self, running: impl Fn(&str) -> Option<(u32, Option<Instant>)>) {
        self.nodes.retain(|node, n| {
            let (instance, given) = running(node).unzip();
            if let (Some((_, last)), Some(given)) = (n.changed, given.flatten()) {
                if last < given {
                    n.changed = None;
                    n.pick = None;
                    n.owes = false;
                }
            }
            instance == Some(n.instance) && !n.done()
        });
    }

    /// Whether a node's plugin may hold another state than the patch names:
    /// it changed, and what it holds since is not named yet.
    pub fn differs(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_some_and(|n| {
            n.changed.is_some() || n.pick.is_some() || n.asked.is_some() || n.loads > 0
        })
    }

    /// The nodes to ask for their state now.
    pub fn due(&self, now: Instant) -> Vec<String> {
        let due = |n: &Changing| {
            // What a person picked is told first: the state it left is part of that.
            let still = n.changed.is_some_and(|(first, last)| {
                (n.pick.is_none() && now.duration_since(last) >= SETTLES)
                    || now.duration_since(first) >= AT_MOST
            });
            n.asked.is_none() && (n.now || still)
        };
        (self.nodes.iter())
            .filter(|(_, n)| due(n))
            .map(|(node, _)| node.clone())
            .collect()
    }

    /// A node's instance was asked. What changes from here on is a change
    /// after it.
    pub fn asked(&mut self, node: &str, instance: u32, given: Given) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.asked = Some((instance, given));
            n.changed = None;
            n.now = false;
        }
    }

    /// A node's plugin has not been given what the patch has for it yet: what
    /// it holds until then is nobody's.
    pub fn holds_nothing(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.changed = None;
            n.now = false;
            n.pick = None;
            n.owes = false;
        }
    }

    /// A node's plugin cannot be asked now, and nothing waits for it: what
    /// changed in it is kept once it can be.
    pub fn later(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.now = false;
        }
    }

    /// The state that a node's last pick left could not be kept.
    pub fn still_owes(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.owes = true;
        }
    }

    /// The node whose instance was asked, and what it had been given then.
    pub fn node_of(&self, instance: u32) -> Option<(String, Given)> {
        self.nodes.iter().find_map(|(node, n)| match n.asked {
            Some((asked, given)) if asked == instance => Some((node.clone(), given)),
            _ => None,
        })
    }

    /// What was asked of a node is kept, or cannot be. Whether that was the
    /// state a pick left.
    pub fn answered(&mut self, node: &str) -> bool {
        let Some(n) = self.nodes.get_mut(node) else {
            return false;
        };
        n.asked = None;
        let before = std::mem::take(&mut n.asks_before);
        let last = n.changed.is_none() && !before;
        let owed = last && std::mem::take(&mut n.owes);
        if n.done() {
            self.nodes.remove(node);
        }
        owed
    }

    /// The nodes asked, or to be asked at once, that are not kept yet.
    pub fn waiting(&self) -> Vec<String> {
        (self.nodes.iter())
            .filter(|(_, n)| n.now || n.asked.is_some())
            .map(|(node, _)| node.clone())
            .collect()
    }
}

/// A state to be kept, or kept: the instance it is of, and its bytes.
pub(crate) struct Kept {
    pub instance: u32,
    pub hash: [u8; 32],
    pub bytes: Blob,
    /// It was not beside the patch before.
    pub fresh: bool,
}

/// Hashes states and writes them beside the patch, on a thread of its own.
pub(crate) struct Keeper {
    states: Sender<(u32, Vec<u8>)>,
    kept: Receiver<(u32, Result<Kept, String>)>,
}

impl Keeper {
    /// Start the thread, which writes into `dir`.
    pub fn start(dir: PathBuf) -> std::io::Result<Keeper> {
        let (states, asked) = std::sync::mpsc::channel::<(u32, Vec<u8>)>();
        let (answer, kept) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("oj-state-keeper".to_string())
            .spawn(move || {
                for (instance, bytes) in asked {
                    if answer
                        .send((instance, keep(&dir, instance, bytes)))
                        .is_err()
                    {
                        break;
                    }
                }
            })?;
        Ok(Keeper { states, kept })
    }

    /// Keep the state of an instance. False when the thread is gone.
    pub fn keep(&self, instance: u32, bytes: Vec<u8>) -> bool {
        self.states.send((instance, bytes)).is_ok()
    }

    /// What was kept since, or could not be, without waiting.
    pub fn kept(&self) -> Vec<(u32, Result<Kept, String>)> {
        self.kept.try_iter().collect()
    }
}

fn keep(dir: &Path, instance: u32, bytes: Vec<u8>) -> Result<Kept, String> {
    let before = crate::hash::of(&bytes);
    let fresh = !dir.join(crate::hash::hex(&before)).exists();
    let hash = crate::blobs::put_in(dir, &bytes)?;
    Ok(Kept {
        instance,
        hash,
        bytes: Blob::from(bytes),
        fresh,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_due_once_it_settles_and_a_restless_one_in_time() {
        let mut unkept = Unkept::default();
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        // Nobody opened it: what moves it is the patch.
        unkept.changed("synth", at(0));
        assert!(unkept.due(at(60_000)).is_empty());

        unkept.opened("synth", 3);
        assert!(unkept.due(at(60_000)).is_empty(), "nothing changed");
        unkept.changed("synth", at(0));
        unkept.changed("synth", at(500));
        assert!(unkept.due(at(1400)).is_empty());
        assert_eq!(unkept.due(at(1500)), ["synth"]);
        unkept.asked("synth", 7, Given::default());
        assert!(unkept.due(at(9000)).is_empty(), "asked once");
        // A change after it was asked is kept too.
        unkept.changed("synth", at(1600));
        unkept.answered("synth");
        assert_eq!(unkept.due(at(2600)), ["synth"]);
        unkept.asked("synth", 7, Given::default());
        unkept.answered("synth");

        for tenth in 0..99 {
            unkept.changed("synth", at(10_000 + tenth * 100));
            assert!(unkept.due(at(10_000 + tenth * 100)).is_empty());
        }
        unkept.changed("synth", at(20_000));
        assert_eq!(unkept.due(at(20_000)), ["synth"]);
    }

    #[test]
    fn a_change_in_doubt_is_kept_and_two_engines_do_not_answer_each_other_for_ever() {
        let mut unkept = Unkept::default();
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        unkept.perhaps("synth", at(0));
        assert!(unkept.due(at(60)).is_empty(), "nobody opened it");
        unkept.opened("synth", 3);
        let mut kept = 0;
        for round in 0..50 {
            // One change may be said twice.
            unkept.perhaps("synth", at(round * 4));
            unkept.perhaps("synth", at(round * 4));
            if unkept.due(at(round * 4 + 1)) == ["synth"] {
                unkept.asked("synth", 3, Given::default());
                unkept.answered("synth");
                kept += 1;
            }
        }
        assert_eq!(kept, DOUBTS);
        // A change that is one starts the count again.
        unkept.changed("synth", at(300));
        unkept.asked("synth", 3, Given::default());
        unkept.answered("synth");
        unkept.perhaps("synth", at(310));
        assert_eq!(unkept.due(at(311)), ["synth"]);
    }

    #[test]
    fn what_cannot_be_kept_yet_is_not_forgotten_and_not_waited_for() {
        let mut unkept = Unkept::default();
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        unkept.opened("synth", 3);
        unkept.changed("synth", at(0));
        unkept.picked("synth", || None);
        assert!(unkept.told("synth", None).is_some());
        // The patch is in the middle of an edit as the service ends.
        unkept.all();
        unkept.later("synth");
        assert!(unkept.waiting().is_empty());
        assert_eq!(unkept.due(at(1000)), ["synth"]);
        // It could not be written: it is a pick when it is tried again.
        unkept.asked("synth", 3, Given::default());
        assert!(unkept.answered("synth"));
        assert!(!unkept.is_pick("synth"));
        unkept.still_owes("synth");
        assert!(unkept.is_pick("synth"));
    }

    #[test]
    fn a_closed_editor_is_asked_at_once_and_then_let_go_of() {
        let mut unkept = Unkept::default();
        let now = Instant::now();
        unkept.opened("synth", 3);
        unkept.closed("synth");
        assert_eq!(unkept.due(now), ["synth"]);
        unkept.asked("synth", 3, Given::default());
        assert_eq!(unkept.node_of(3).unwrap().0, "synth");
        assert_eq!(unkept.waiting(), ["synth"]);
        unkept.answered("synth");
        assert!(unkept.nodes.is_empty());
    }

    #[test]
    fn a_pick_is_told_once_and_the_next_goes_with_it_until_its_state_is_named() {
        let mut unkept = Unkept::default();
        let now = Instant::now();
        unkept.picked("synth", || None);
        assert!(unkept.picks().is_empty(), "nobody opened it");
        unkept.asked_before("synth", 3, Given::default());
        unkept.opens("synth");
        unkept.opened("synth", 3);
        unkept.changed("synth", now);
        unkept.picked("synth", || None);
        // What it held before is not known yet.
        assert!(unkept.picks().is_empty() && unkept.pick_waits("synth"));
        assert!(!unkept.answered("synth"));
        assert_eq!(unkept.picks(), ["synth"]);
        let pick = Pick {
            named: None,
            sounds: Vec::new(),
        };
        assert_eq!(
            unkept.told("synth", Some(7)),
            Some((pick.clone(), false, true))
        );
        assert_eq!(unkept.told("synth", Some(7)), None);
        // Another before the state of the first is named: one step with it.
        unkept.changed("synth", now);
        unkept.picked("synth", || None);
        assert_eq!(
            unkept.told("synth", Some(7)),
            Some((pick.clone(), true, true))
        );
        unkept.asked("synth", 3, Given::default());
        assert!(unkept.is_pick("synth"));
        unkept.named("synth");
        assert!(!unkept.answered("synth") && !unkept.is_pick("synth"));
        unkept.changed("synth", now);
        unkept.picked("synth", || None);
        assert_eq!(unkept.told("synth", Some(7)), Some((pick, false, true)));
        // One that left the state it found is whole once that is known.
        unkept.asked("synth", 3, Given::default());
        assert!(unkept.answered("synth"));
        // Taken back: a state was given since.
        unkept.changed("synth", now);
        unkept.picked("synth", || None);
        unkept.follow(|_| Some((3, Some(now + SETTLES))));
        assert!(!unkept.is_pick("synth"));
    }

    #[test]
    fn a_state_given_since_takes_the_place_of_a_sound_that_still_loads() {
        let mut unkept = Unkept::default();
        let now = Instant::now();
        unkept.opened("synth", 3);
        unkept.load("synth", 3, 7);
        unkept.owed("synth", 3, now);
        unkept.gives("synth");
        assert!(!unkept.sounds("synth") && unkept.picks().is_empty());
        // It answers for the sound now, and only once.
        assert!(unkept.is_void("synth") && !unkept.is_void("synth"));
        unkept.holds_nothing("synth");
        unkept.picked("synth", || None);
        assert_eq!(unkept.picks(), ["synth"]);
    }

    #[test]
    fn what_a_closed_window_left_is_still_its_persons() {
        let mut unkept = Unkept::default();
        let now = Instant::now();
        unkept.opened("synth", 3);
        unkept.changed("synth", now);
        unkept.picked("synth", || None);
        unkept.closed("synth");
        unkept.asked("synth", 3, Given::default());
        assert!(unkept.attended("synth"));
        // One more pick is one step with it for the same client alone.
        assert_eq!(
            unkept.told("synth", Some(7)).map(|(_, more, _)| more),
            Some(false)
        );
        for (client, more) in [(7, true), (8, false)] {
            unkept.load("synth", 3, client);
            unkept.picked("synth", || None);
            unkept.loaded("synth", None);
            let told = unkept.told("synth", Some(client));
            assert_eq!(told.map(|(_, more, _)| more), Some(more));
        }
        unkept.gives("synth");
        assert!(!unkept.attended("synth"));
    }

    #[test]
    fn a_sound_is_a_pick_of_the_client_that_asked_for_it() {
        let mut unkept = Unkept::default();
        let now = Instant::now();
        // No window is open.
        unkept.asked_before("synth", 3, Given::default());
        unkept.load("synth", 3, 7);
        unkept.picked("synth", || None);
        assert!(unkept.picks().is_empty() && unkept.pick_waits("synth"));
        unkept.answered("synth");
        assert!(unkept.picks().is_empty(), "it has not answered");
        unkept.loaded("synth", Some("it".to_string()));
        assert_eq!(unkept.picks(), ["synth"]);
        unkept.owed("synth", 3, now);
        let pick = |sounds: &[&str]| Pick {
            named: None,
            sounds: sounds.iter().map(|s| s.to_string()).collect(),
        };
        assert_eq!(
            unkept.told("synth", Some(7)),
            Some((pick(&["it"]), false, true))
        );
        assert_eq!(unkept.by("synth"), Some(7));
        // What it says of itself a little later is part of it.
        unkept.picked("synth", || None);
        assert_eq!(unkept.told("synth", Some(7)), Some((pick(&[]), true, true)));
        unkept.opened("synth", 3);
        unkept.asked("synth", 3, Given::default());
        assert!(unkept.is_pick("synth") && unkept.by("synth") == Some(7));
        unkept.named("synth");
        unkept.answered("synth");
        // Picked in the window then: that is its person's.
        unkept.picked("synth", || None);
        assert_eq!((unkept.picks().len(), unkept.by("synth")), (1, None));
        // One that cannot be loaded leaves nothing behind.
        unkept.load("other", 4, 7);
        unkept.loaded("other", None);
        unkept.answered("other");
        assert!(!unkept.nodes.contains_key("other"));
    }

    #[test]
    fn a_plugin_started_anew_is_not_waited_for() {
        let mut unkept = Unkept::default();
        unkept.opened("synth", 3);
        unkept.closed("synth");
        unkept.asked("synth", 3, Given::default());
        unkept.follow(|_| Some((4, None)));
        assert!(unkept.nodes.is_empty());
        // Nor is it asked for what the one before it held.
        unkept.opened("synth", 3);
        unkept.follow(|_| Some((4, None)));
        unkept.all();
        assert!(unkept.waiting().is_empty());
        unkept.opened("synth", 4);
        unkept.all();
        unkept.holds_nothing("synth");
        assert!(unkept.waiting().is_empty());
        // A state given after a change took its place; one given before it
        // did not.
        let now = Instant::now();
        unkept.changed("synth", now);
        unkept.follow(|_| Some((4, now.checked_sub(SETTLES))));
        assert_eq!(unkept.due(now + SETTLES), ["synth"]);
        unkept.follow(|_| Some((4, Some(now + SETTLES))));
        assert!(unkept.due(now + AT_MOST).is_empty());
        unkept.follow(|_| None);
        assert!(unkept.nodes.is_empty());
    }
}
