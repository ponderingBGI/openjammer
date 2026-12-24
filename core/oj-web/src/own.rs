//! The kinds of the project a page holds: the groups made in it, each a kind
//! made of a patch, as the `kinds/` folder beside a patch holds them on a
//! computer. `group`, `ungroup` and `inside` here answer as `oj serve` does,
//! from the same code (`oj-group`); where the service writes a kind's files,
//! this says `own` lines for the page to keep.
//!
//! An `own` line is `own <kind>`, which starts the kind from nothing, or
//! `own <kind> <change>` with a change as an `inside <kind>` request says it.
//! They are plain lines in order, not stamped: a page's project is written by
//! one tab at a time.

use crate::{texts, Answer, Session};
use oj_core::order::gathered;
use oj_core::{check_layout, parse_kind, KindSpec, Kinds, Op, Patch};
use oj_timeline::host::undos_line;
use std::collections::{BTreeMap, BTreeSet};

pub type OwnKinds = BTreeMap<String, OwnKind>;

/// A kind of the project: what its three files hold on a computer.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnKind {
    /// Its `kind.oj`.
    manifest: String,
    /// Its `patch.oj`.
    patch: Patch,
    /// Its `patch.oj.layout`.
    layout: Patch,
}

impl OwnKind {
    /// A kind with no ports and nothing inside.
    fn empty(kind: &str) -> OwnKind {
        OwnKind {
            manifest: format!("kind {kind}\n"),
            patch: Patch::default(),
            layout: Patch::default(),
        }
    }

    /// The kind as the compiler takes it.
    fn spec(&self) -> Result<KindSpec, Vec<String>> {
        let mut spec = parse_kind(&self.manifest).map_err(|errors| texts(&errors))?;
        spec.patch = Some(self.patch.clone());
        Ok(spec)
    }

    /// Whether two kinds are one: the same ports, nodes, wires and places,
    /// whatever order they are in.
    fn same(&self, other: &OwnKind) -> bool {
        let inside = |kind: &OwnKind| {
            (
                oj_group::same_nodes(kind.patch.clone()),
                oj_group::same_nodes(kind.layout.clone()),
            )
        };
        let ports = |kind: &OwnKind| parse_kind(&kind.manifest);
        matches!((ports(self), ports(other)), (Ok(a), Ok(b)) if oj_group::same_ports(&a, &b))
            && inside(self) == inside(other)
    }

    /// Every line that makes this kind from nothing, `own` ones.
    fn lines(&self, kind: &str) -> Vec<String> {
        let ports = self.manifest.lines().map(str::trim);
        let ports = ports.filter(|l| matches!(l.split_whitespace().next(), Some("in" | "out")));
        let mut lines = vec![format!("own {kind}")];
        lines.extend(ports.map(|line| format!("own {kind} {line}")));
        let ops = self.patch.ops();
        lines.extend(ops.iter().map(|op| format!("own {kind} {op}")));
        let places = self.layout.ops();
        lines.extend(places.iter().map(|op| format!("own {kind} layout {op}")));
        lines
    }

    /// Take a kept change as it was made: what a swap of kinds dropped is
    /// kept as changes of its own, so the kinds are not looked at.
    fn take(&mut self, kind: &str, change: &str) -> Result<(), Vec<String>> {
        if let Some(line) = change.strip_prefix("layout ") {
            let op = parse_op(line)?;
            let taken = self.layout.apply(&op);
            return taken.map(|_| ()).map_err(|e| vec![e.to_string()]);
        }
        let none = Kinds::new();
        let made = oj_group::change(kind, &self.manifest, &mut self.patch, change, &none)?;
        if let Some(manifest) = made.manifest {
            self.manifest = manifest;
        }
        Ok(())
    }
}

fn parse_op(line: &str) -> Result<Op, Vec<String>> {
    Op::parse(line)
        .map_err(|e| vec![e.to_string()])?
        .ok_or_else(|| vec!["empty op".to_string()])
}

fn prefixed(what: &str, problems: Vec<String>) -> Vec<String> {
    let said = problems.into_iter().map(|p| format!("{what}: {p}"));
    said.collect()
}

impl Session {
    /// Answer `group`, `ungroup`, `own`, or an `inside` that gives no body.
    pub(crate) fn own_request(&mut self, head: &str, body: Option<&str>, now: u64) -> Answer {
        let words: Vec<&str> = head.split_whitespace().collect();
        match words.as_slice() {
            ["group", kind, id, members @ ..] => self.group(kind, id, members, now),
            ["group", ..] => Err(vec![
                "expected: group <kind> <node> [<node> ...]".to_string()
            ]),
            ["ungroup", id] => self.ungroup(id, now),
            ["ungroup", ..] => Err(vec!["expected: ungroup <node>".to_string()]),
            ["inside", kind, ..] => {
                let rest = head.strip_prefix("inside").unwrap_or(head).trim_start();
                let rest = rest.strip_prefix(kind).unwrap_or(rest).trim_start();
                self.inside(kind, rest)
            }
            ["own"] => Ok((self.own.iter())
                .flat_map(|(id, own)| own.lines(id))
                .collect()),
            ["own", "load"] => Ok(self.own_load(body.unwrap_or_default())),
            ["own", "only"] => Ok(self.own_only(body.unwrap_or_default())),
            _ => Err(vec![
                "expected: inside <kind> [<change>], own, own load or own only".to_string(),
            ]),
        }
    }

    /// Make a kind of the project what it is now, or take it away, and
    /// return what the session held of it before, to put back.
    fn install(&mut self, kind: &str, own: Option<(OwnKind, KindSpec)>) -> Held {
        self.touched();
        let (own, spec) = own.unzip();
        let put = |kinds: &mut Kinds, spec: Option<KindSpec>| match spec {
            Some(spec) => kinds.insert(kind.to_string(), spec),
            None => kinds.remove(kind),
        };
        let spec = put(&mut self.kinds, spec);
        let own = match own {
            Some(own) => self.own.insert(kind.to_string(), own),
            None => self.own.remove(kind),
        };
        own.zip(spec)
    }

    /// `group <kind> <node> <member> ...`: make the members into a kind of
    /// the project, with one node of it in their place (see
    /// [`oj_group::group`]). The same group made again (a redo) finds its
    /// kind as it was left and takes it.
    fn group(&mut self, kind: &str, id: &str, members: &[&str], now: u64) -> Answer {
        let (patch, layout) = (&self.main.patch, &self.layout.patch);
        let made = oj_group::group(patch, layout, &self.kinds, kind, id, members)?;
        let read = |text: &str| Patch::parse(text).map_err(|errors| texts(&errors));
        let own = OwnKind {
            patch: read(&made.inner)?,
            layout: read(&made.inner_layout)?,
            manifest: made.manifest,
        };
        let fresh = match self.own.get(kind) {
            Some(found) if found.same(&own) => false,
            None if !self.kinds.contains_key(kind) => true,
            _ => {
                return Err(vec![format!(
                    "there is a kind '{kind}' already: give the group another kind"
                )])
            }
        };
        let mut lines = Vec::new();
        if fresh {
            lines = own.lines(kind);
            let spec = own.spec()?;
            self.install(kind, Some((own, spec)));
        }
        // Clients read the kinds again before the node of it comes.
        lines.push(format!("kinds changed {kind}"));
        match self.edits(&made.ops, &made.layout_ops, now) {
            Ok(edits) => lines.extend(edits),
            Err(why) => {
                if fresh {
                    self.install(kind, None);
                }
                return Err(why);
            }
        }
        Ok(lines)
    }

    /// `ungroup <node>`: make a node of a kind made of a patch into the
    /// nodes inside it (see [`oj_group::ungroup`]). The kind stays.
    fn ungroup(&mut self, id: &str, now: u64) -> Answer {
        let (patch, layout) = (&self.main.patch, &self.layout.patch);
        let node = patch
            .node(id)
            .ok_or_else(|| vec![format!("no node named '{id}'")])?;
        let inside = self.own.get(&node.kind).map(|own| &own.layout);
        let out = oj_group::ungroup(patch, layout, &self.kinds, id, inside)?;
        self.edits(&out.ops, &out.layout_ops, now)
    }

    /// Ops of the patch and of its layout as one edit, all or none, checked
    /// once and stamped one by one: `undo` lines, how many of them each op of
    /// the patch has, then each op as everyone is told it.
    pub(crate) fn edits(&mut self, ops: &[Op], layout_ops: &[Op], now: u64) -> Answer {
        let (layout, layout_undo, still) =
            oj_group::layout_after(&self.layout.patch, layout_ops)
                .map_err(|why| prefixed("the places cannot be kept", why))?;
        let sound = self.problems(false).is_empty();
        let before = self.main.patch.clone();
        let made = (self.main.patch.apply_all_with(ops, &self.kinds))
            .map_err(|(_, e)| vec![e.to_string()])?;
        self.touched();
        let problems = self.problems(false);
        if sound && !problems.is_empty() {
            self.main.patch = before;
            self.touched();
            return Err(problems);
        }
        self.layout.patch = layout;
        let undo = made.iter().rev().flat_map(|(_, undo)| undo);
        let mut lines: Vec<String> = undo.map(|op| format!("undo {op}")).collect();
        lines.extend(layout_undo.iter().map(|op| format!("undo layout {op}")));
        lines.extend(undos_line(made.iter().map(|(_, undo)| undo.len())));
        for (op, (dropped, _)) in ops.iter().zip(&made) {
            // What a swap of kinds dropped is said and stamped as ops of their own.
            for op in std::iter::once(op).chain(dropped) {
                lines.push(format!("op {op}"));
                lines.extend(self.stamp(false, op, now));
            }
        }
        for op in layout_ops {
            lines.push(format!("layout {op}"));
            lines.extend(self.stamp(true, op, now));
        }
        lines.extend(still.iter().map(|p| format!("problem {p}")));
        Ok(lines)
    }

    /// `inside <kind> ...`: read or change the patch a kind is made of. A
    /// change is made only to a kind of the project, and only when the kind
    /// still compiles, alone and as a node, and the patch that runs does too.
    fn inside(&mut self, kind: &str, rest: &str) -> Answer {
        let spec = self.kinds.get(kind);
        let patch = (spec.and_then(|spec| spec.patch.as_ref()))
            .ok_or_else(|| vec![format!("'{kind}' is not a kind made of a patch")])?;
        let own = self.own.get(kind);
        if rest.is_empty() {
            return Ok(patch.ops().iter().map(|op| format!("is {op}")).collect());
        }
        if rest == "layout" {
            let ops = own.map(|own| own.layout.ops()).unwrap_or_default();
            return Ok(ops.iter().map(|op| format!("at {op}")).collect());
        }
        let mut own = own.cloned().ok_or_else(|| {
            vec![format!(
                "'{kind}' is not a kind of this project: only a group made in it is changed from here"
            )]
        })?;
        if let Some(line) = rest.strip_prefix("layout ") {
            let op = parse_op(line)?;
            let (layout, undo, still) =
                oj_group::layout_after(&own.layout, std::slice::from_ref(&op))?;
            own.layout = layout;
            // Nothing that runs changed: the kinds and the program stay.
            self.own.insert(kind.to_string(), own);
            let mut lines: Vec<String> = (undo.iter())
                .map(|op| format!("undo inside {kind} layout {op}"))
                .collect();
            lines.push(format!("inside {kind} layout {op}"));
            lines.push(format!("own {kind} layout {op}"));
            lines.extend(still.iter().map(|p| format!("problem {p}")));
            return Ok(lines);
        }
        let made = oj_group::change(kind, &own.manifest, &mut own.patch, rest, &self.kinds)?;
        let ports = made.manifest.is_some();
        if let Some(manifest) = made.manifest {
            own.manifest = manifest;
        }
        let sound = self.problems(false).is_empty();
        let spec = own.spec()?;
        let held = self.install(kind, Some((own, spec)));
        let checked = oj_group::check(kind, &self.kinds).and_then(|()| {
            let problems = self.problems(false);
            match sound && !problems.is_empty() {
                true => Err(problems),
                false => Ok(()),
            }
        });
        if let Err(why) = checked {
            self.install(kind, held);
            return Err(why);
        }
        let undo = made.undo.iter();
        let mut lines: Vec<String> = undo.map(|op| format!("undo inside {kind} {op}")).collect();
        for told in &made.told {
            lines.push(format!("inside {kind} {told}"));
            lines.push(format!("own {kind} {told}"));
        }
        if ports {
            lines.push(format!("kinds changed {kind}"));
        }
        Ok(lines)
    }

    /// `own load`: the kinds its lines name become what the lines make of
    /// them, and the others stay. A line that cannot be taken is left out
    /// and said as a problem, and so is a kind that came with Openjammer.
    /// The kinds that are not as they were are said whole, as `own` lines.
    fn own_load(&mut self, body: &str) -> Vec<String> {
        let mut named: OwnKinds = BTreeMap::new();
        let mut refused = Vec::new();
        let mut shipped = BTreeSet::new();
        for line in body.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let (kind, change) = line.split_once(' ').unwrap_or((line, ""));
            if self.kinds.contains_key(kind) && !self.own.contains_key(kind) {
                if shipped.insert(kind) {
                    refused.push(format!("'{kind}' is a kind that came with Openjammer"));
                }
                continue;
            }
            let own = (named.entry(kind.to_string())).or_insert_with(|| OwnKind::empty(kind));
            if change.is_empty() {
                *own = OwnKind::empty(kind);
            } else if let Err(why) = own.take(kind, change) {
                refused.extend(prefixed(&format!("inside {kind}, '{change}'"), why));
            }
        }
        let mut lines = Vec::new();
        for (kind, own) in named {
            if self.own.get(&kind) == Some(&own) {
                continue;
            }
            match own.spec() {
                Ok(spec) => {
                    if let Err(why) = check_layout(&own.layout) {
                        refused.extend(prefixed(&format!("the places inside {kind}"), why));
                    }
                    lines.extend(own.lines(&kind));
                    lines.push(format!("kinds changed {kind}"));
                    self.install(&kind, Some((own, spec)));
                }
                Err(why) => refused.extend(prefixed(&kind, why)),
            }
        }
        lines.extend(refused.iter().map(|p| format!("problem {p}")));
        lines
    }

    /// `own only`: as `own load`, and the kinds its lines do not name go: the
    /// project's kinds are again what they were when `own` said the lines.
    fn own_only(&mut self, body: &str) -> Vec<String> {
        let named: BTreeSet<&str> =
            gathered((body.lines()).filter_map(|l| l.split_whitespace().next()));
        let gone: Vec<String> = (self.own.keys())
            .filter(|kind| !named.contains(kind.as_str()))
            .cloned()
            .collect();
        for kind in &gone {
            self.install(kind, None);
        }
        self.own_load(body)
    }
}

/// What a session holds of a kind of the project: the kind, and what the
/// compiler takes of it.
type Held = Option<(OwnKind, KindSpec)>;

#[cfg(test)]
mod tests {
    use super::*;

    const SONG: &str = "node lfo ctl.lfo\nnode osc audio.saw freq=110\nnode lp audio.lowpass cutoff=800\nnode out audio.out\nwire lfo.value -> lp.cutoff\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio";
    const PLACES: &str = "node lfo place x=0 y=300\nnode osc place x=100 y=40\nnode lp place x=340 y=10\nnode out place x=600 y=0";

    fn kinds(s: &mut Session) {
        for kind in [
            "kind ctl.lfo\nin rate value default=1 min=0.01 max=100\nout value value",
            "kind audio.saw\nin freq value default=220 min=20 max=20000\nout audio stream",
            "kind audio.lowpass\nin audio stream\nin cutoff value default=1000 min=20 max=20000\nout audio stream",
            "kind audio.out\nin audio stream",
            "kind audio.wrap\nout audio stream <- osc.audio",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        assert_eq!(s.say("inside audio.wrap\nnode osc audio.saw", 0), "ok");
    }

    fn session() -> Session {
        let mut s = Session::new();
        kinds(&mut s);
        assert_eq!(s.say(&format!("load\n{SONG}"), 0), "ok");
        assert_eq!(s.say(&format!("layout load\n{PLACES}"), 0), "ok");
        assert!(s.say("peer page", 1).ends_with("ok"));
        s
    }

    /// The lines of a taken request.
    fn taken(s: &mut Session, request: &str) -> Vec<String> {
        let answer = s.say(request, 2);
        let mut lines: Vec<String> = answer.lines().map(str::to_string).collect();
        assert_eq!(lines.pop().as_deref(), Some("ok"), "{request}: {answer}");
        lines
    }

    /// Of an answer's lines, those that start with `word `, without it.
    fn said(lines: &[String], word: &str) -> Vec<String> {
        let head = format!("{word} ");
        let found = lines.iter().filter_map(|l| l.strip_prefix(&head));
        found.map(str::to_string).collect()
    }

    /// The lines of a request in one order: a group undone puts its nodes back last.
    fn sorted(s: &mut Session, request: &str) -> Vec<String> {
        let mut lines = taken(s, request);
        lines.sort();
        lines
    }

    #[test]
    fn a_group_is_made_said_and_taken_back_as_one_edit() {
        let mut s = session();
        let (patch, layout) = (sorted(&mut s, "patch"), sorted(&mut s, "layout"));
        let lines = taken(&mut s, "group group.1 g osc lp");
        assert_eq!(
            said(&lines, "own"),
            [
                "group.1",
                "group.1 in cutoff value number default=800 min=20 max=20000 -> lp.cutoff",
                "group.1 out audio stream audio <- lp.audio",
                "group.1 node osc audio.saw freq=110",
                "group.1 node lp audio.lowpass cutoff=800",
                "group.1 wire osc.audio -> lp.audio",
                "group.1 layout node osc place x=100 y=40",
                "group.1 layout node lp place x=340 y=10",
            ]
        );
        assert_eq!(said(&lines, "kinds"), ["changed group.1"]);
        assert_eq!(
            said(&lines, "op"),
            [
                "del osc",
                "del lp",
                "node g group.1",
                "wire lfo.value -> g.cutoff",
                "wire g.audio -> out.audio"
            ]
        );
        assert_eq!(said(&lines, "stamped").len(), 5);
        assert_eq!(
            said(&lines, "layout"),
            [
                "del osc".to_string(),
                said(&lines, "layout stamped")[0].replacen("", "stamped ", 1),
                "del lp".to_string(),
                said(&lines, "layout stamped")[1].replacen("", "stamped ", 1),
                "node g place x=100 y=40".to_string(),
                said(&lines, "layout stamped")[2].replacen("", "stamped ", 1),
            ]
        );
        for undo in said(&lines, "undo") {
            taken(&mut s, &undo);
        }
        assert_eq!(sorted(&mut s, "patch"), patch);
        assert_eq!(sorted(&mut s, "layout"), layout);
        // Made again it finds its kind, so there is nothing of it to keep.
        let again = taken(&mut s, "group group.1 g osc lp");
        assert_eq!(said(&again, "own"), Vec::<String>::new());
        // The kind of another group is not taken, nor one that came with it.
        for kind in ["group.1", "audio.saw"] {
            let answer = s.say(&format!("group {kind} h lfo"), 3);
            assert!(answer.contains(&format!("there is a kind '{kind}' already")));
        }
    }

    #[test]
    fn a_group_made_again_finds_its_kind_with_its_ports_in_another_order() {
        let mut s = session();
        let made = taken(&mut s, "group group.1 g lp");
        // A port taken away and put back comes after the other.
        let away = taken(&mut s, "ungroup g");
        assert!(!said(&away, "undo").is_empty());
        for undo in said(&taken(&mut s, "inside group.1 remove in audio"), "undo") {
            taken(&mut s, &undo);
        }
        let ports = said(&taken(&mut s, "own"), "own");
        let at = |name: &str| {
            ports
                .iter()
                .position(|l| l.contains(&format!(" in {name} ")))
        };
        assert!(at("cutoff") < at("audio"), "{ports:?}");
        let again = taken(&mut s, "group group.1 g lp");
        assert_eq!(said(&again, "own"), Vec::<String>::new());
        assert_eq!(said(&again, "op"), said(&made, "op"));
        // A port that is not as it was is another kind.
        taken(&mut s, "ungroup g");
        let port = "in cutoff value number default=50 min=20 max=20000 -> lp.cutoff";
        taken(&mut s, &format!("inside group.1 {port}"));
        let answer = s.say("group group.1 g lp", 3);
        assert!(answer.contains("there is a kind 'group.1' already"));
    }

    #[test]
    fn a_port_written_with_a_tab_is_kept_with_its_group() {
        let mut s = session();
        taken(&mut s, "group group.1 g osc lp");
        let port = "in\tfreq value number default=220 min=20 max=20000 -> osc.freq";
        taken(&mut s, &format!("inside group.1 {port}"));
        let own = said(&taken(&mut s, "own"), "own");
        assert!(own.contains(&format!("group.1 {port}")), "{own:?}");
    }

    #[test]
    fn a_group_that_cannot_be_made_leaves_nothing_behind() {
        let mut s = session();
        let before = (taken(&mut s, "patch"), taken(&mut s, "kinds"));
        for (request, why) in [
            ("group group.1 g ghost", "no node named 'ghost'"),
            ("group group.1 lfo osc", "node 'lfo' already exists"),
            ("group nodot g osc", "cannot be a kind's id"),
            ("group group.1", "expected: group"),
            ("ungroup ghost", "no node named 'ghost'"),
            ("ungroup osc", "not a kind made of a patch"),
        ] {
            let answer = s.say(request, 3);
            assert!(answer.contains(why), "{request}: {answer}");
            assert!(answer.ends_with("\nrefused"), "{request}: {answer}");
        }
        assert_eq!((taken(&mut s, "patch"), taken(&mut s, "kinds")), before);
        assert_eq!(taken(&mut s, "own"), Vec::<String>::new());
    }

    #[test]
    fn a_change_inside_is_taken_only_when_everything_still_compiles() {
        let mut s = session();
        taken(&mut s, "group group.1 g osc lp");
        let lines = taken(&mut s, "inside group.1 set osc.freq 220");
        assert_eq!(
            lines,
            [
                "undo inside group.1 set osc.freq 110",
                "inside group.1 set osc.freq 220",
                "own group.1 set osc.freq 220"
            ]
        );
        assert!(taken(&mut s, "inside group.1").contains(&"is node osc audio.saw freq=220".into()));
        let lines = taken(&mut s, "inside group.1 layout set osc.x 120");
        assert_eq!(
            said(&lines, "undo"),
            ["inside group.1 layout set osc.x 100"]
        );
        assert!(
            taken(&mut s, "inside group.1 layout").contains(&"at node osc place x=120 y=40".into())
        );
        // A port made, heard of as the kinds changing, and taken away.
        let port = "in freq value number default=220 min=20 max=20000 -> osc.freq";
        let lines = taken(&mut s, &format!("inside group.1 {port}"));
        assert_eq!(said(&lines, "undo"), ["inside group.1 remove in freq"]);
        assert_eq!(lines.last().unwrap(), "kinds changed group.1");
        taken(&mut s, "set g.freq 330");
        let own = taken(&mut s, "own");
        for (request, why) in [
            // The patch that runs holds the port; the port leads to the node.
            ("inside group.1 remove in freq", "freq"),
            ("inside group.1 del lp", "lp"),
            ("inside group.1 set osc.freq 5", "osc"),
            ("inside group.1 node g group.1", "group.1"),
            (
                "inside audio.wrap set osc.freq 220",
                "not a kind of this project",
            ),
            ("inside audio.saw", "not a kind made of a patch"),
        ] {
            let answer = s.say(request, 3);
            assert!(answer.contains(why), "{request}: {answer}");
            assert!(answer.ends_with("\nrefused"), "{request}: {answer}");
        }
        assert_eq!(taken(&mut s, "own"), own);
        assert_eq!(s.say("check", 3), "ok");
        // One that came with Openjammer can be read.
        assert_eq!(
            taken(&mut s, "inside audio.wrap"),
            ["is node osc audio.saw"]
        );
        assert_eq!(
            taken(&mut s, "inside audio.wrap layout"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_change_inside_is_run_and_a_node_inside_takes_notes() {
        let mut s = session();
        for manifest in [
            include_str!("../../oj/host/keys.in/kind.oj"),
            "kind t.other\nout value value",
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        }
        taken(&mut s, "node keys keys.in");
        taken(&mut s, "group group.1 g keys");
        assert_eq!(s.say("run 48000", 3), "ok");
        s.run(crate::BLOCK);
        while s.stage().todo().is_some() {}
        assert_eq!(s.say("note g/keys cc 1 0.5", 3), "ok");
        assert!(s.say("note g on 60", 3).contains("takes no notes"));
        assert!(s.say("note g/ghost on 60", 3).contains("there is no node"));
        taken(&mut s, "inside group.1 node lfo ctl.lfo");
        s.run(crate::BLOCK);
        while s.stage().todo().is_some() {}
        assert_eq!(s.say("watch g/keys.wheel", 3), "value g/keys.wheel 0.5\nok");
        assert_eq!(s.say("watch g/lfo.value", 3), "value g/lfo.value 0\nok");
    }

    #[test]
    fn a_group_taken_apart_gives_its_nodes_where_they_stood() {
        let mut s = session();
        let (patch, layout) = (sorted(&mut s, "patch"), sorted(&mut s, "layout"));
        taken(&mut s, "group group.1 g osc lp");
        let grouped = (sorted(&mut s, "patch"), sorted(&mut s, "layout"));
        let lines = taken(&mut s, "ungroup g");
        assert_eq!(sorted(&mut s, "patch"), patch);
        assert_eq!(sorted(&mut s, "layout"), layout);
        for undo in said(&lines, "undo") {
            taken(&mut s, &undo);
        }
        assert_eq!((sorted(&mut s, "patch"), sorted(&mut s, "layout")), grouped);
    }

    #[test]
    fn the_kept_lines_bring_the_project_back() {
        let mut s = session();
        let mut kept = said(&taken(&mut s, "log"), "stamped");
        let mut places = said(&taken(&mut s, "layout log"), "stamped");
        let mut own = Vec::new();
        for request in [
            "group group.1 g osc lp",
            "group group.2 outer g lfo",
            "inside group.1 set osc.freq 330",
            "inside group.1 set osc.freq 440",
            "inside group.1 kind osc audio.wrap",
            "inside group.2 layout set g.x 5",
            "inside group.2 node more ctl.lfo rate=3",
            "inside group.2 out value value number <- more.value",
            "inside group.2 remove out value",
        ] {
            let lines = taken(&mut s, request);
            kept.extend(said(&lines, "stamped"));
            places.extend(said(&lines, "layout stamped"));
            own.extend(said(&lines, "own"));
        }
        let mut again = Session::new();
        kinds(&mut again);
        let lines = taken(&mut again, &format!("own load\n{}", own.join("\n")));
        assert_eq!(said(&lines, "problem"), Vec::<String>::new());
        assert_eq!(said(&lines, "kinds").len(), 2);
        taken(&mut again, "peer later");
        taken(&mut again, &format!("merge\n{}", kept.join("\n")));
        taken(&mut again, &format!("layout merge\n{}", places.join("\n")));
        for request in ["own", "kinds", "patch", "layout", "inside group.1 layout"] {
            assert_eq!(
                sorted(&mut again, request),
                sorted(&mut s, request),
                "{request}"
            );
        }
        assert_eq!(again.say("check", 5), "ok");
        // What it says of its kinds is what brings them back, and nothing
        // changed says nothing.
        let whole = said(&taken(&mut s, "own"), "own").join("\n");
        assert_eq!(
            taken(&mut again, &format!("own load\n{whole}")),
            Vec::<String>::new()
        );
    }

    #[test]
    fn kinds_given_back_take_the_place_of_what_they_are_now_and_leave_the_others() {
        let mut s = session();
        taken(&mut s, "group group.1 g osc lp");
        let then = said(&taken(&mut s, "own"), "own").join("\n");
        taken(&mut s, "inside group.1 set osc.freq 440");
        taken(&mut s, "group group.2 box");
        let lines = taken(&mut s, &format!("own load\n{then}"));
        assert_eq!(said(&lines, "own").join("\n"), then);
        assert!(taken(&mut s, "inside group.1").contains(&"is node osc audio.saw freq=110".into()));
        assert_eq!(taken(&mut s, "inside group.2"), Vec::<String>::new());
        // Only these: the others go.
        taken(&mut s, &format!("own only\n{then}"));
        assert_eq!(said(&taken(&mut s, "own"), "own").join("\n"), then);
        assert!(s.say("inside group.2", 3).ends_with("\nrefused"));
        // A line that cannot be taken is left out and said.
        let lines = taken(
            &mut s,
            "own load\ngroup.3\ngroup.3 node a ctl.lfo\ngroup.3 del ghost\naudio.saw\naudio.saw node a ctl.lfo",
        );
        assert_eq!(said(&lines, "own"), ["group.3", "group.3 node a ctl.lfo"]);
        assert_eq!(said(&lines, "problem").len(), 2, "{lines:?}");
        assert_eq!(taken(&mut s, "inside group.3"), ["is node a ctl.lfo"]);
    }
}
