//! What the plugins of a served patch hold of their own, kept by itself.
//!
//! A preset picked in a plugin's window is in the plugin and nowhere else
//! until its state is a blob beside the patch and an op names it. The
//! service sees to that for each plugin whose editor was opened: a moment
//! after its last change, when its window closes, and when the service ends.
//! None of it holds up a block of sound: the plugin's host is asked and not
//! waited for, and the bytes, which may be many megabytes, are hashed and
//! written on a thread of their own ([`Keeper`]).

use oj_core::Blob;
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
    /// Its editor is open.
    open: bool,
    /// When it first and last changed since its state was last asked for.
    changed: Option<(Instant, Instant)>,
    /// How many of its last changes were in doubt ([`Unkept::perhaps`]).
    doubts: u32,
    /// It is asked at once, whether it said that it changed or not: some
    /// plugins do not say.
    now: bool,
    /// A person picked something in its window since it was last asked, a
    /// preset say, that no turn of a control tells; and whether what it was
    /// asked for has that in it.
    picked: bool,
    asked_picked: bool,
    /// What it held when its editor opened, where the patch named nothing:
    /// what a pick is taken back to; and whether it is asked for that.
    before: Option<[u8; 32]>,
    asks_before: bool,
    /// The instance whose state was asked for and is not kept yet, and what
    /// it had been given then.
    asked: Option<(u32, Given)>,
}

impl Changing {
    /// Whether nothing is left to keep, now or later.
    fn done(&self) -> bool {
        !self.open && !self.now && self.changed.is_none() && self.asked.is_none()
    }
}

impl Unkept {
    /// A node's editor was opened: from now on its changes are kept.
    pub fn opened(&mut self, node: &str, instance: u32) {
        match self.nodes.get_mut(node) {
            Some(n) if n.instance == instance => n.open = true,
            _ => {
                let fresh = Changing {
                    instance,
                    open: true,
                    changed: None,
                    doubts: 0,
                    now: false,
                    picked: false,
                    asked_picked: false,
                    before: None,
                    asks_before: false,
                    asked: None,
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
    /// person picked something.
    pub fn picked(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.picked = n.open;
        }
    }

    /// A node's instance was asked for what it holds before anything is done
    /// in its editor. What changed until now is still to be kept.
    pub fn asked_before(&mut self, node: &str, instance: u32, given: Given) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.asked = Some((instance, given));
            n.asks_before = true;
        }
    }

    /// Whether a node is asked for nothing now, so that it can be.
    pub fn free(&self, node: &str) -> bool {
        self.nodes.get(node).is_some_and(|n| n.asked.is_none())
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

    /// Whether the state asked for has something in it that a person picked.
    pub fn has_pick(&self, node: &str) -> bool {
        self.nodes.get(node).is_some_and(|n| n.asked_picked)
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
                instance,
                open: false,
                changed: Some((at, at)),
                doubts: 0,
                now: false,
                picked: false,
                asked_picked: false,
                before: None,
                asks_before: false,
                asked: None,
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
                    n.picked = false;
                }
            }
            instance == Some(n.instance) && !n.done()
        });
    }

    /// The nodes to ask for their state now.
    pub fn due(&self, now: Instant) -> Vec<String> {
        let due = |n: &Changing| {
            let still = n.changed.is_some_and(|(first, last)| {
                now.duration_since(last) >= SETTLES || now.duration_since(first) >= AT_MOST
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
            n.asked_picked = std::mem::take(&mut n.picked);
        }
    }

    /// A node's plugin has not been given what the patch has for it yet: what
    /// it holds until then is nobody's.
    pub fn holds_nothing(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.changed = None;
            n.now = false;
            n.picked = false;
        }
    }

    /// The node whose instance was asked, and what it had been given then.
    pub fn node_of(&self, instance: u32) -> Option<(String, Given)> {
        self.nodes.iter().find_map(|(node, n)| match n.asked {
            Some((asked, given)) if asked == instance => Some((node.clone(), given)),
            _ => None,
        })
    }

    /// What was asked of a node is kept, or cannot be.
    pub fn answered(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.asked = None;
            n.asks_before = false;
            if n.done() {
                self.nodes.remove(node);
            }
        }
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
