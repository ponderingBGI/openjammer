//! A saved workflow, made into what ComfyUI runs.
//!
//! ComfyUI has two forms of a workflow. The canvas saves nodes with places,
//! links and lists of widget values; the server runs a flat map of nodes with
//! named inputs. Its web page turns one into the other each time a person
//! presses Run, and offers the second as "Export (API)". People keep and
//! share the first, so this does the page's part, following its rules:
//!
//! - a node inside a subgraph is named by its path, `57:3`;
//! - a muted node is left out, a bypassed one hands on the input of the same
//!   type, a reroute hands on what it is given;
//! - a widget's value comes from the list the node was saved with, in the
//!   order the server's own description of the node (`/object_info`) gives,
//!   with one extra value after a seed for "control after generate";
//! - a primitive's value, or a control lifted onto a subgraph's own node,
//!   goes into every widget it leads to.
//!
//! Beside the flat map it keeps, for each value, the control on the canvas
//! it came from ([`Control`]), which is what a card shows and a patch sets.
//!
//! The file is data only: nothing in it is run and no path in it is used.
//! `examples/convert.rs` holds the result to ComfyUI's own page.

use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// The deepest nesting of subgraphs, and the most nodes, read from a file.
const DEEPEST: usize = 24;
const MOST_NODES: usize = 20_000;

/// The node id a link inside a subgraph has for the subgraph's own inputs
/// and outputs.
const FROM_OUTSIDE: i64 = -10;
const TO_OUTSIDE: i64 = -20;

/// `mode` of a node that does not run, and of one that lets its input by.
const MUTED: i64 = 2;
const BYPASSED: i64 = 4;

/// One node as the server runs it.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    /// Its class, such as `KSampler`.
    pub class: String,
    /// What the person called it, or its class.
    pub title: String,
    /// Its inputs: a value, or `["<node>", <output>]`.
    pub inputs: Map<String, Value>,
}

/// A control as the person sees it on ComfyUI's canvas: a widget of a node.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Control {
    /// The node, by its path.
    pub node: String,
    /// The widget's name.
    pub widget: String,
}

/// A place in the flat map: an input of a node.
pub type Place = (String, String);

/// A workflow as the server runs it, and where its controls lead.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Graph {
    /// The nodes, by path.
    pub nodes: BTreeMap<String, Node>,
    /// For each control, the inputs that hold its value.
    pub controls: BTreeMap<Control, Vec<Place>>,
    /// What a subgraph's author called a control on its node, where that
    /// is not the widget's name.
    pub labels: BTreeMap<Control, String>,
    /// How far down its node each of those controls is.
    pub rows: BTreeMap<Control, usize>,
    /// What somebody called an input of a node, where that is not its name.
    pub names: BTreeMap<Place, String>,
    /// The lowest and highest somebody set for a node that is one number.
    pub bounds: BTreeMap<String, (f64, f64)>,
    /// Node classes this server does not have.
    pub missing: BTreeSet<String>,
    /// What the file itself says of each node of such a class, in the
    /// server's form: what is wired into it, and whether it is an end.
    pub stand_ins: BTreeMap<String, Value>,
}

impl Graph {
    /// The map ComfyUI's `/prompt` takes.
    pub fn api(&self) -> Value {
        let nodes = self.nodes.iter().map(|(id, node)| {
            let mut entry = Map::new();
            entry.insert("inputs".into(), Value::Object(node.inputs.clone()));
            entry.insert("class_type".into(), Value::String(node.class.clone()));
            entry.insert("_meta".into(), serde_json::json!({ "title": node.title }));
            (id.clone(), Value::Object(entry))
        });
        Value::Object(nodes.collect())
    }
}

/// What a server says of its nodes (`/object_info`).
pub type Classes = Map<String, Value>;

/// Read a workflow in either form.
pub fn read(workflow: &Value, classes: &Classes) -> Result<Graph, String> {
    let file = workflow.as_object().ok_or("not a ComfyUI workflow")?;
    match file.get("nodes") {
        Some(Value::Array(_)) => saved(workflow, classes),
        _ => exported(file, classes),
    }
}

/// A workflow in the API's form: its controls are its nodes' own values.
fn exported(file: &Map<String, Value>, classes: &Classes) -> Result<Graph, String> {
    let mut graph = Graph::default();
    for (id, node) in file {
        let class = node.get("class_type").and_then(Value::as_str);
        let inputs = node.get("inputs").and_then(Value::as_object);
        let (Some(class), Some(inputs)) = (class, inputs) else {
            return Err("not a ComfyUI workflow".into());
        };
        if !classes.contains_key(class) {
            graph.missing.insert(class.into());
        }
        for (name, value) in inputs {
            if link_of(value).is_none() {
                let control = Control {
                    node: id.clone(),
                    widget: name.clone(),
                };
                graph
                    .controls
                    .insert(control, vec![(id.clone(), name.clone())]);
            }
        }
        let title = node.pointer("/_meta/title").and_then(Value::as_str);
        let node = Node {
            class: class.into(),
            title: title.unwrap_or(class).into(),
            inputs: inputs.clone(),
        };
        graph.nodes.insert(id.clone(), node);
    }
    match graph.nodes.is_empty() {
        true => Err("not a ComfyUI workflow".into()),
        false => Ok(graph),
    }
}

/// The node and output a value of the API's form names, if it is a link.
pub fn link_of(value: &Value) -> Option<(&str, u64)> {
    match value.as_array()?.as_slice() {
        [Value::String(node), output] => Some((node, output.as_u64()?)),
        _ => None,
    }
}

/// What a file says of a node the server does not have, as the server would.
fn stand_in(node: &Value, end: bool) -> Value {
    let wired = list(node, "inputs").iter().filter(|i| {
        let link = i.get("link").is_some_and(|link| !link.is_null());
        link && !matches!(text(i, "type"), "" | "*")
    });
    let wired = wired.map(|i| (text(i, "name").into(), serde_json::json!([text(i, "type")])));
    serde_json::json!({
        "input": { "required": wired.collect::<Map<_, _>>() },
        "output_node": end,
    })
}

/// An id, which files write as a number or as a text.
fn id_of(value: &Value) -> Option<String> {
    match value {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Where a link starts: a node's output.
#[derive(Clone)]
struct Origin {
    node: String,
    slot: usize,
}

/// One canvas: the workflow's own, or the inside of a subgraph's node.
struct Level<'a> {
    /// The path of the subgraph's node, empty for the workflow itself.
    path: String,
    /// The level the subgraph's node is on, and the node.
    host: Option<(usize, &'a Value)>,
    /// The subgraph's definition, or the workflow.
    canvas: &'a Value,
    nodes: HashMap<String, &'a Value>,
    links: HashMap<i64, Origin>,
    /// What leaves a subgraph, by the output it leaves through.
    leaves: HashMap<usize, Origin>,
    /// Controls of nodes in here that older files lifted onto the
    /// subgraph's node by name, with no input for them.
    lifted: HashMap<(String, String), (Control, Option<Value>)>,
}

impl Level<'_> {
    fn path_of(&self, node: &str) -> String {
        match self.path.is_empty() {
            true => node.into(),
            false => format!("{}:{node}", self.path),
        }
    }
}

/// What an input is given.
enum Given {
    Link(String, usize),
    Value(Option<Value>, Control),
}

struct Reader<'a> {
    classes: &'a Classes,
    subgraphs: HashMap<&'a str, &'a Value>,
    levels: Vec<Level<'a>>,
    /// The level inside each subgraph's node, by the node's path.
    inside: HashMap<String, usize>,
    /// What the "Anything Everywhere" nodes hand on, by the input it goes to.
    broadcast: HashMap<(String, usize), Origin>,
    count: usize,
}

fn saved(workflow: &Value, classes: &Classes) -> Result<Graph, String> {
    let subgraphs = workflow
        .pointer("/definitions/subgraphs")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .map(|s| (text(s, "id"), s))
        .collect();
    let broadcast = workflow
        .pointer("/extra/ue_links")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|link| {
            let to = id_of(link.get("downstream")?)?;
            let from = id_of(link.get("upstream")?)?;
            let into = link.get("downstream_slot")?.as_u64()? as usize;
            let slot = link.get("upstream_slot")?.as_u64()? as usize;
            Some(((to, into), Origin { node: from, slot }))
        })
        .collect();
    let mut reader = Reader {
        classes,
        subgraphs,
        levels: Vec::new(),
        inside: HashMap::new(),
        broadcast,
        count: 0,
    };
    reader.open(workflow, String::new(), None, 0)?;
    reader.graph()
}

impl<'a> Reader<'a> {
    /// Read one canvas, and those of the subgraphs on it.
    fn open(
        &mut self,
        canvas: &'a Value,
        path: String,
        host: Option<(usize, &'a Value)>,
        depth: usize,
    ) -> Result<usize, String> {
        if depth > DEEPEST {
            return Err("its subgraphs lie too deep in each other".into());
        }
        let mut nodes = HashMap::new();
        for node in list(canvas, "nodes") {
            let id = node.get("id").and_then(id_of).ok_or("a node has no id")?;
            nodes.insert(id, node);
        }
        self.count += nodes.len();
        if self.count > MOST_NODES {
            return Err(format!("it has more than {MOST_NODES} nodes"));
        }
        let (mut links, mut leaves) = (HashMap::new(), HashMap::new());
        for link in list(canvas, "links") {
            // The workflow's own links are lists, a subgraph's are objects.
            let at = |index: usize, key: &str| match link {
                Value::Array(parts) => parts.get(index),
                _ => link.get(key),
            };
            let slot = |value: Option<&Value>| value.and_then(Value::as_u64).map(|n| n as usize);
            let origin = at(1, "origin_id")
                .and_then(id_of)
                .zip(slot(at(2, "origin_slot")));
            let id = at(0, "id").and_then(Value::as_i64);
            let (Some((node, from)), Some(id)) = (origin, id) else {
                continue;
            };
            let origin = Origin { node, slot: from };
            if at(3, "target_id").and_then(Value::as_i64) == Some(TO_OUTSIDE)
                && let Some(out) = slot(at(4, "target_slot"))
            {
                leaves.insert(out, origin.clone());
            }
            links.insert(id, origin);
        }
        let level = Level {
            path,
            host,
            canvas,
            nodes,
            links,
            leaves,
            lifted: HashMap::new(),
        };
        let index = self.levels.len();
        self.levels.push(level);
        if let Some((_, host)) = host {
            self.lift(index, host);
        }
        for node in list(canvas, "nodes") {
            let Some(inner) = self.subgraphs.get(text(node, "type")).copied() else {
                continue;
            };
            let id = node.get("id").and_then(id_of).unwrap_or_default();
            let path = self.levels[index].path_of(&id);
            let inside = self.open(inner, path.clone(), Some((index, node)), depth + 1)?;
            self.inside.insert(path, inside);
        }
        Ok(index)
    }

    /// Note the controls an older file lifted onto the subgraph's node with
    /// `proxyWidgets` alone: `[<node inside>, <widget>]`, with the value at
    /// the same place in the node's list.
    fn lift(&mut self, level: usize, host: &'a Value) {
        let values = list(host, "widgets_values");
        let mut lifted = HashMap::new();
        let all = proxies(host);
        for (at, (node, widget)) in all.iter().cloned().enumerate() {
            if node == "-1" || self.input_behind(level, &node, &widget).is_some() {
                continue;
            }
            // A name may carry the ids of the nodes it was lifted through.
            let widget = widget.rsplit(": ").next().unwrap_or(&widget).to_string();
            // Of several with one name, each is told apart by its node.
            let named = all
                .iter()
                .filter(|(_, w)| w.rsplit(": ").next() == Some(&widget));
            let shown = match named.count() {
                0 | 1 => widget.clone(),
                _ => format!("{node}: {widget}"),
            };
            let control = Control {
                node: self.levels[level].path.clone(),
                widget: shown,
            };
            let value = values.get(at).filter(|v| !v.is_null()).cloned();
            lifted.insert((node, widget), (control, value));
        }
        self.levels[level].lifted = lifted;
    }

    /// The subgraph's input that feeds the widget of a node inside.
    fn input_behind(&self, level: usize, node: &str, widget: &str) -> Option<&'a str> {
        let here = &self.levels[level];
        let node = here.nodes.get(node)?;
        let input = list(node, "inputs")
            .iter()
            .find(|i| text(i, "name") == widget)?;
        let origin = here.links.get(&input.get("link")?.as_i64()?)?;
        if origin.node != FROM_OUTSIDE.to_string() {
            return None;
        }
        Some(text(list(here.canvas, "inputs").get(origin.slot)?, "name"))
    }

    /// The value the subgraph's node was given for one of its own inputs.
    fn host_value(&self, level: usize, host: &'a Value, name: &str) -> Option<Value> {
        let values = list(host, "widgets_values");
        if let Some(value) = host
            .get("widgets_values_named")
            .and_then(|named| named.get(name))
        {
            return Some(value.clone());
        }
        let proxies = proxies(host);
        let at = match proxies.is_empty() {
            false => proxies
                .iter()
                .position(|(node, widget)| match node.as_str() {
                    "-1" => widget == name,
                    _ => self.input_behind(level, node, widget) == Some(name),
                }),
            true => {
                let inputs = list(self.levels[level].canvas, "inputs").iter().enumerate();
                let shown = inputs.filter(|(slot, _)| self.shown(level, *slot).is_some());
                shown.map(|(_, i)| text(i, "name")).position(|n| n == name)
            }
        };
        values.get(at?).filter(|v| !v.is_null()).cloned()
    }

    /// The first widget that one of a subgraph's inputs feeds, as the node
    /// inside, its slot and the widget's name. An input that feeds none is a
    /// socket only.
    fn shown(&self, level: usize, slot: usize) -> Option<(&'a Value, String)> {
        let here = &self.levels[level];
        let input = list(here.canvas, "inputs").get(slot)?;
        let mut links = list(input, "linkIds").iter().filter_map(Value::as_i64);
        links.find_map(|link| {
            let feeds = |i: &&Value| i.get("link").and_then(Value::as_i64) == Some(link);
            list(here.canvas, "nodes").iter().find_map(|node| {
                let input = list(node, "inputs").iter().find(feeds)?;
                input.get("widget")?;
                Some((node, text(input, "name").to_string()))
            })
        })
    }

    /// What a subgraph's input shows when its node says nothing: the value
    /// of the widget it feeds.
    fn shown_value(&self, level: usize, slot: usize) -> Option<Value> {
        let (node, widget) = self.shown(level, slot)?;
        let id = node.get("id").and_then(id_of)?;
        let path = self.levels[level].path_of(&id);
        if let Some(&inside) = self.inside.get(&path) {
            let inputs = list(self.levels[inside].canvas, "inputs");
            let slot = inputs.iter().position(|i| text(i, "name") == widget)?;
            let given = self.host_value(inside, node, &widget);
            return given.or_else(|| self.shown_value(inside, slot));
        }
        let info = self.classes.get(text(node, "type"))?;
        widgets(node, info)
            .into_iter()
            .find(|(name, _)| *name == widget)
            .map(|(_, v)| v)
    }

    fn graph(&self) -> Result<Graph, String> {
        let mut graph = Graph::default();
        for level in 0..self.levels.len() {
            if self.sleeps(level) {
                continue;
            }
            for node in list(self.levels[level].canvas, "nodes") {
                self.add(level, node, &mut graph)?;
            }
        }
        for control in graph.controls.keys() {
            if let Some(label) = self.label(control) {
                graph.labels.insert(control.clone(), label.to_string());
            }
            if let Some(row) = self.row(control) {
                graph.rows.insert(control.clone(), row);
            }
        }
        // What was wired to a node that does not run is not wired at all.
        let ids: HashSet<String> = graph.nodes.keys().cloned().collect();
        for node in graph.nodes.values_mut() {
            node.inputs
                .retain(|_, value| link_of(value).is_none_or(|(id, _)| ids.contains(id)));
        }
        Ok(graph)
    }

    /// What the node of a subgraph says beside a control, on the node
    /// itself or in the subgraph's definition.
    fn label(&self, control: &Control) -> Option<&'a str> {
        let level = &self.levels[*self.inside.get(&control.node)?];
        let (_, host) = level.host?;
        [host, level.canvas].into_iter().find_map(|at| {
            let named = |i: &&Value| text(i, "name") == control.widget;
            let label = text(list(at, "inputs").iter().find(named)?, "label");
            (!label.is_empty()).then_some(label)
        })
    }

    /// Where on the node of a subgraph a control is, counted from the top.
    fn row(&self, control: &Control) -> Option<usize> {
        let level = *self.inside.get(&control.node)?;
        let (_, host) = self.levels[level].host?;
        let lifted = |node: &String, widget: &String| {
            let lifted = &self.levels[level].lifted;
            let name = widget.rsplit(": ").next().unwrap_or(widget);
            let own = lifted.get(&(node.clone(), name.to_string()));
            own.is_some_and(|(c, _)| c == control)
                || self.input_behind(level, node, widget) == Some(&control.widget)
        };
        let all = proxies(host);
        let row = all.iter().position(|(node, widget)| lifted(node, widget));
        row.or_else(|| {
            let inputs = list(self.levels[level].canvas, "inputs");
            inputs
                .iter()
                .position(|i| text(i, "name") == control.widget)
        })
    }

    /// Whether a subgraph's node, or one it lies in, does not run.
    fn sleeps(&self, mut level: usize) -> bool {
        while let Some((outer, host)) = self.levels[level].host {
            if matches!(mode(host), MUTED | BYPASSED) {
                return true;
            }
            level = outer;
        }
        false
    }

    fn add(&self, level: usize, node: &'a Value, graph: &mut Graph) -> Result<(), String> {
        let class = text(node, "type");
        let here = &self.levels[level];
        if matches!(mode(node), MUTED | BYPASSED)
            || self.subgraphs.contains_key(class)
            || is_only_drawn(class)
        {
            return Ok(());
        }
        let id = node.get("id").and_then(id_of).unwrap_or_default();
        let path = here.path_of(&id);
        let info = self.classes.get(class);
        if info.is_none() {
            // A label or a button of some pack's page has no output that is
            // used and does not count; a node that works does. It stays with
            // its wires, so that what is before and behind it is found.
            let used = |o: &Value| !list(o, "links").is_empty();
            let end = !list(node, "outputs").iter().any(used);
            if end && list(node, "inputs").is_empty() {
                return Ok(());
            }
            graph.missing.insert(class.into());
            graph.stand_ins.insert(path.clone(), stand_in(node, end));
        }
        let mut inputs = Map::new();
        // Which value is whose, only the server can say.
        for (name, value) in info.map(|info| widgets(node, info)).unwrap_or_default() {
            let own = Control {
                node: path.clone(),
                widget: name.clone(),
            };
            let (control, value) = match here.lifted.get(&(id.clone(), name.clone())) {
                Some((control, lifted)) => (control.clone(), lifted.clone().unwrap_or(value)),
                None => (own, value),
            };
            graph
                .controls
                .entry(control)
                .or_default()
                .push((path.clone(), name.clone()));
            inputs.insert(name, wrapped(value));
        }
        for (slot, input) in list(node, "inputs").iter().enumerate() {
            let name = text(input, "name");
            let link = input.get("link").and_then(Value::as_i64);
            let given = match (link, self.broadcast.get(&(id.clone(), slot))) {
                (Some(link), _) => self.follow(level, link, text(input, "type"), 0)?,
                (None, Some(origin)) if here.path.is_empty() => {
                    self.origin(level, &origin.clone(), text(input, "type"), 0)?
                }
                _ => None,
            };
            let place = (path.clone(), name.to_string());
            let label = text(input, "label");
            if !label.is_empty() && label != name {
                graph.names.insert(place.clone(), label.into());
            }
            match given {
                None => {}
                Some(Given::Link(from, out)) => {
                    graph.forget(&place);
                    inputs.insert(name.into(), serde_json::json!([from, out]));
                }
                Some(Given::Value(value, control)) => {
                    graph.forget(&place);
                    graph.controls.entry(control).or_default().push(place);
                    if let Some(value) = value {
                        inputs.insert(name.into(), wrapped(value));
                    }
                }
            }
        }
        let bound = |name: &str| node.get("properties")?.get(name)?.as_f64();
        if let (Some(min), Some(max)) = (bound("min"), bound("max")) {
            graph.bounds.insert(path.clone(), (min, max));
        }
        let title = match text(node, "title") {
            "" => class,
            title => title,
        };
        graph.nodes.insert(
            path,
            Node {
                class: class.into(),
                title: title.into(),
                inputs,
            },
        );
        Ok(())
    }

    /// What a link brings.
    fn follow(
        &self,
        level: usize,
        link: i64,
        kind: &str,
        steps: usize,
    ) -> Result<Option<Given>, String> {
        match self.levels[level].links.get(&link) {
            Some(origin) => self.origin(level, origin, kind, steps),
            None => Ok(None),
        }
    }

    /// What an output gives, through everything that only hands on.
    fn origin(
        &self,
        level: usize,
        origin: &Origin,
        kind: &str,
        steps: usize,
    ) -> Result<Option<Given>, String> {
        if steps > MOST_NODES {
            return Err("its links go round in a circle".into());
        }
        let here = &self.levels[level];
        if origin.node == FROM_OUTSIDE.to_string() {
            return self.outside(level, origin.slot, kind, steps + 1);
        }
        let Some(node) = here.nodes.get(&origin.node).copied() else {
            return Ok(None);
        };
        let through = |slot: usize| match list(node, "inputs")
            .get(slot)
            .and_then(|i| i.get("link"))
            .and_then(Value::as_i64)
        {
            Some(link) => self.follow(level, link, kind, steps + 1),
            None => Ok(None),
        };
        match mode(node) {
            MUTED => return Ok(None),
            BYPASSED => {
                return match bypass(node, origin.slot, kind) {
                    Some(slot) => through(slot),
                    None => Ok(None),
                }
            }
            _ => {}
        }
        let path = here.path_of(&origin.node);
        match text(node, "type") {
            "Reroute" => through(0),
            "PrimitiveNode" => {
                let own = Control {
                    node: path,
                    widget: "value".into(),
                };
                let value = list(node, "widgets_values").first().cloned();
                let lifted = here.lifted.iter().find(|((id, _), _)| *id == origin.node);
                Ok(Some(match lifted {
                    Some((_, (control, lifted))) => {
                        Given::Value(lifted.clone().or(value), control.clone())
                    }
                    None => Given::Value(value, own),
                }))
            }
            // KJNodes' named wires: a Get gives what the Set of its name has.
            "GetNode" => {
                let name = list(node, "widgets_values").first();
                let set = here.nodes.iter().find(|(_, other)| {
                    text(other, "type") == "SetNode"
                        && list(other, "widgets_values").first() == name
                });
                match set {
                    Some((id, _)) => {
                        let set = Origin {
                            node: id.clone(),
                            slot: 0,
                        };
                        self.origin(level, &set, kind, steps + 1)
                    }
                    None => Ok(None),
                }
            }
            "SetNode" => through(0),
            _ => match self.inside.get(&path) {
                Some(&inside) => match self.levels[inside].leaves.get(&origin.slot) {
                    Some(leaves) => self.origin(inside, leaves, kind, steps + 1),
                    None => Ok(None),
                },
                None => Ok(Some(Given::Link(path, origin.slot))),
            },
        }
    }

    /// What comes into a subgraph through one of its inputs: what is wired
    /// to its node there, or else the control its node shows.
    fn outside(
        &self,
        level: usize,
        slot: usize,
        kind: &str,
        steps: usize,
    ) -> Result<Option<Given>, String> {
        let here = &self.levels[level];
        let Some((outer, host)) = here.host else {
            return Ok(None);
        };
        let Some(name) = list(here.canvas, "inputs")
            .get(slot)
            .map(|i| text(i, "name"))
        else {
            return Ok(None);
        };
        let input = list(host, "inputs")
            .iter()
            .find(|i| text(i, "name") == name);
        if let Some(link) = input.and_then(|i| i.get("link")).and_then(Value::as_i64) {
            return self.follow(outer, link, kind, steps + 1);
        }
        if self.shown(level, slot).is_none() {
            return Ok(None);
        }
        let control = Control {
            node: here.path.clone(),
            widget: name.into(),
        };
        let value = self
            .host_value(level, host, name)
            .or_else(|| self.shown_value(level, slot));
        Ok(Some(Given::Value(value, control)))
    }
}

impl Graph {
    /// Take a place away from the control that held it.
    fn forget(&mut self, place: &Place) {
        for places in self.controls.values_mut() {
            places.retain(|p| p != place);
        }
        self.controls.retain(|_, places| !places.is_empty());
    }
}

/// The controls an older file lists on a subgraph's node, as `(node, widget)`.
fn proxies(host: &Value) -> Vec<(String, String)> {
    let listed = host
        .pointer("/properties/proxyWidgets")
        .and_then(Value::as_array);
    listed
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .filter_map(|entry| {
            let entry = entry.as_array()?;
            Some((id_of(entry.first()?)?, entry.get(1)?.as_str()?.to_string()))
        })
        .collect()
}

fn mode(node: &Value) -> i64 {
    node.get("mode").and_then(Value::as_i64).unwrap_or(0)
}

/// Nodes that exist on the canvas only.
fn is_only_drawn(class: &str) -> bool {
    matches!(
        class,
        "Note" | "MarkdownNote" | "Reroute" | "PrimitiveNode" | "SetNode" | "GetNode"
    )
}

/// The input a bypassed node hands on for one of its outputs: the one at the
/// same place when its type fits, or else the first that does.
fn bypass(node: &Value, slot: usize, wanted: &str) -> Option<usize> {
    let inputs = list(node, "inputs");
    if wanted.is_empty() || wanted == "*" {
        return Some(if slot < inputs.len() { slot } else { 0 });
    }
    let gives = list(node, "outputs")
        .get(slot)
        .map_or("*", |o| text(o, "type"));
    let fits = |input: &Value| {
        let kind = text(input, "type");
        joins(kind, gives) && joins(kind, wanted)
    };
    if inputs.get(slot).is_some_and(fits) {
        return Some(slot);
    }
    let same = inputs
        .iter()
        .position(|input| text(input, "type") == wanted);
    same.or_else(|| inputs.iter().position(fits))
}

/// Whether ComfyUI lets these two types be wired: any of the one's names is
/// among the other's.
pub fn joins(a: &str, b: &str) -> bool {
    let any = |t: &str| t.is_empty() || t == "*";
    any(a)
        || any(b)
        || a.split(',')
            .any(|a| b.split(',').any(|b| a.eq_ignore_ascii_case(b)))
}

/// A list is taken for a link by the server, so one that is a value is put
/// in an object, as ComfyUI's page does.
fn wrapped(value: Value) -> Value {
    match value {
        Value::Array(_) => serde_json::json!({ "__value__": value }),
        value => value,
    }
}

/// The types ComfyUI's page draws a widget for.
fn is_widget_type(kind: &str) -> bool {
    const TYPES: [&str; 20] = [
        "INT",
        "FLOAT",
        "BOOLEAN",
        "STRING",
        "MARKDOWN",
        "COMBO",
        "COLOR",
        "COLORS",
        "BOUNDING_BOX",
        "BOUNDING_BOXES",
        "PAINTER",
        "COMPOSITOR",
        "TEXTAREA",
        "CURVE",
        "RANGE",
        "VIDEO_EDIT",
        "VIDEO_CONCAT",
        "COMFY_DYNAMICCOMBO_V3",
        "COMFY_DYNAMICGROUP_V3",
        "LOAD_3D",
    ];
    TYPES.contains(&kind)
}

/// The type of an input as the server describes it: `["INT", {...}]`, or a
/// list of choices in the type's place.
pub fn type_of(spec: &Value) -> &str {
    match spec.get(0) {
        Some(Value::Array(_)) => "COMBO",
        Some(Value::String(kind)) => match spec.pointer("/1/widgetType").and_then(Value::as_str) {
            Some(widget) => widget,
            None => kind,
        },
        _ => "",
    }
}

/// The inputs of a group (`required` or `optional`), in the server's order.
fn described<'a>(
    inputs: &'a Value,
    group: &str,
) -> impl Iterator<Item = (&'a String, &'a Value)> + use<'a> {
    inputs
        .get(group)
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
}

/// A node's widgets with the values it was saved with, in order.
fn widgets(node: &Value, info: &Value) -> Vec<(String, Value)> {
    let empty = Value::Null;
    let mut saved = match node.get("widgets_values") {
        // Some packs save theirs by name.
        Some(Value::Object(named)) => Saved {
            values: &[],
            at: 0,
            named: Some(named),
        },
        values => Saved {
            values: values.and_then(Value::as_array).map_or(&[], Vec::as_slice),
            at: 0,
            named: node.get("widgets_values_named").and_then(Value::as_object),
        },
    };
    let mut found = Vec::new();
    if text(node, "type") == "CustomCombo" {
        // Its page makes the choices as they are typed: the choice, which
        // one it is, and then each of them.
        for (at, value) in saved.values.iter().enumerate() {
            let name = match at {
                0 => "choice".into(),
                1 => "index".into(),
                at => format!("option{}", at - 1),
            };
            found.push((name, value.clone()));
        }
        return found;
    }
    let inputs = info.get("input").unwrap_or(&empty);
    for group in ["required", "optional"] {
        for (name, spec) in described(inputs, group) {
            saved.widget(name, spec, &mut found);
        }
    }
    found
}

/// The choices a `CustomCombo` was given by whoever made the workflow, by
/// its inputs as the server runs them. No other node has any.
pub fn own_choices(inputs: &Map<String, Value>) -> Vec<String> {
    let option = |n: usize| inputs.get(&format!("option{n}"))?.as_str();
    let all = (1..).map_while(option).filter(|o| !o.is_empty());
    all.map(String::from).collect()
}

/// The values a node was saved with, taken one after the other.
struct Saved<'a> {
    values: &'a [Value],
    at: usize,
    named: Option<&'a Map<String, Value>>,
}

impl Saved<'_> {
    fn take(&mut self, name: &str) -> Option<Value> {
        let value = self.values.get(self.at);
        self.at += 1;
        let named = self.named.and_then(|named| named.get(name));
        named.or(value).filter(|v| !v.is_null()).cloned()
    }

    fn widget(&mut self, name: &str, spec: &Value, found: &mut Vec<(String, Value)>) {
        let kind = type_of(spec);
        let with = |key: &str| spec.pointer(&format!("/1/{key}"));
        if with("forceInput").and_then(Value::as_bool) == Some(true) || !is_widget_type(kind) {
            return;
        }
        if kind == "COMFY_DYNAMICGROUP_V3" {
            return self.rows(name, spec, found);
        }
        // Files saved by some versions have a seed's extra value further on,
        // where a number or a choice belongs.
        let stray = |v: &Value| is_steering(v) && v.is_string() && !takes_word(spec, v);
        while self.values.get(self.at).is_some_and(stray) {
            self.at += 1;
        }
        let value = self.take(name).unwrap_or_else(|| default_of(spec));
        found.push((name.to_string(), value.clone()));
        if kind == "COMFY_DYNAMICCOMBO_V3" {
            // The choice brings inputs of its own, named after it.
            let options = with("options").and_then(Value::as_array);
            let chosen = options
                .into_iter()
                .flatten()
                .find(|o| o.get("key") == Some(&value));
            if let Some(inputs) = chosen.and_then(|o| o.get("inputs")) {
                for group in ["required", "optional"] {
                    for (inner, spec) in described(inputs, group) {
                        self.widget(&format!("{name}.{inner}"), spec, found);
                    }
                }
            }
        }
        let steered = match with("control_after_generate") {
            Some(Value::Null) | None => kind == "INT" && matches!(name, "seed" | "noise_seed"),
            Some(Value::Bool(on)) => *on,
            Some(_) => true,
        };
        if steered && self.values.get(self.at).is_some_and(is_steering) {
            self.at += 1;
            // A choice that steps through its list has a filter field too.
            if kind == "COMBO" {
                self.at += 1;
            }
        }
    }
}

impl Saved<'_> {
    /// A list of rows a person adds to, such as LoRAs: how many, and then
    /// each row's widgets. The number is not an input.
    fn rows(&mut self, name: &str, spec: &Value, found: &mut Vec<(String, Value)>) {
        let least = spec.pointer("/1/min").and_then(Value::as_u64).unwrap_or(0);
        let rows = self.take(name).and_then(|v| v.as_u64()).unwrap_or(least);
        let Some(template) = spec.pointer("/1/template") else {
            return;
        };
        for row in 0..rows.min(1_000) {
            for group in ["required", "optional"] {
                for (inner, spec) in described(template, group) {
                    self.widget(&format!("{name}.{row}.{inner}"), spec, found);
                }
            }
        }
    }
}

/// Whether a word could be this input's value.
fn takes_word(spec: &Value, word: &Value) -> bool {
    match type_of(spec) {
        "INT" | "FLOAT" | "BOOLEAN" => false,
        "COMBO" => choices(spec).contains(word),
        _ => true,
    }
}

/// What "control after generate" is saved as; `true` and `false` long ago.
fn is_steering(value: &Value) -> bool {
    match value {
        Value::Bool(_) => true,
        Value::String(word) => matches!(
            word.as_str(),
            "fixed" | "increment" | "decrement" | "randomize" | "increment-wrap"
        ),
        _ => false,
    }
}

/// The choices of an input that has some.
pub fn choices(spec: &Value) -> &[Value] {
    match spec.get(0) {
        Some(Value::Array(choices)) => choices,
        _ => spec
            .pointer("/1/options")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice),
    }
}

/// The value ComfyUI's page gives a widget that was saved without one.
fn default_of(spec: &Value) -> Value {
    if let Some(value) = spec.pointer("/1/default") {
        return value.clone();
    }
    match type_of(spec) {
        "INT" | "FLOAT" => 0.into(),
        "BOOLEAN" => false.into(),
        "STRING" => "".into(),
        "COMBO" => choices(spec).first().cloned().unwrap_or(Value::Null),
        "COMFY_DYNAMICCOMBO_V3" => choices(spec)
            .first()
            .and_then(|option| option.get("key"))
            .cloned()
            .unwrap_or(Value::Null),
        _ => Value::Null,
    }
}
