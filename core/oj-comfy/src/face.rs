//! What a workflow looks like from outside: the sockets of its node.
//!
//! ComfyUI has an answer of its own to "which of these hundred widgets
//! matter": App Mode, where a person picks the inputs and outputs of a
//! workflow. Where a workflow was given one, its node has exactly those.
//! Where it was not, the sockets are what goes in and comes out of it for
//! sure (its pictures, sounds, videos and prompts, and what its author
//! lifted onto a subgraph), with the few numbers people turn most.

use crate::graph::{self, choices, link_of, type_of, Classes, Control, Graph, Node, Place};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// What travels through a socket.
#[derive(Debug, Clone, PartialEq)]
pub enum Data {
    /// A picture.
    Picture,
    /// A sound, as the bytes of its file.
    Sound,
    /// A video, as the bytes of its file.
    Video,
    /// Any other file a workflow makes, such as a 3D model.
    File,
    /// Words.
    Text,
    /// One of the words the server has.
    Choice,
    /// A number, and whether it is a whole one.
    Number {
        /// The lowest it may be, when the server says.
        min: Option<f64>,
        /// The highest it may be, when the server says.
        max: Option<f64>,
        /// Whether it is a whole one.
        whole: bool,
    },
    /// On or off.
    Switch,
}

impl Data {
    /// Its word in `run.json`.
    pub fn word(&self) -> &'static str {
        match self {
            Data::Picture => "picture",
            Data::Sound => "sound",
            Data::Video => "video",
            Data::File => "file",
            Data::Text => "text",
            Data::Choice => "choice",
            Data::Number { whole: true, .. } => "whole",
            Data::Number { .. } => "number",
            Data::Switch => "switch",
        }
    }

    /// The type of the port that carries it.
    pub fn port_type(&self) -> &'static str {
        match self {
            Data::Picture => "picture",
            Data::Sound | Data::Video | Data::File => "bytes",
            Data::Text | Data::Choice => "text",
            Data::Number { .. } | Data::Switch => "number",
        }
    }

    /// Whether it goes to the server as a file.
    fn is_file(&self) -> bool {
        matches!(self, Data::Picture | Data::Sound | Data::Video | Data::File)
    }
}

/// An input of the node.
#[derive(Debug, Clone, PartialEq)]
pub struct In {
    /// The port's name.
    pub port: String,
    /// What goes in.
    pub data: Data,
    /// What the workflow was saved with.
    pub start: Value,
    /// Where it goes.
    pub places: Vec<Place>,
    /// The control on ComfyUI's canvas that it is.
    pub control: Control,
}

/// An output of the node.
#[derive(Debug, Clone, PartialEq)]
pub struct Out {
    /// The port's name.
    pub port: String,
    /// What comes out.
    pub data: Data,
    /// The workflow's node that gives it.
    pub node: String,
    /// The input of that node it goes into.
    pub into: String,
}

/// The sockets of a workflow, and what running it takes.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Face {
    /// Its inputs, most wanted first.
    pub ins: Vec<In>,
    /// Its outputs, most wanted first.
    pub outs: Vec<Out>,
    /// The seeds that ComfyUI would change from run to run, which the
    /// node's `take` changes, each with the highest it may be.
    pub seeds: Vec<(Place, u64)>,
    /// The texts ComfyUI's page reads `{one|other}` and comments in.
    pub dynamic: Vec<Place>,
    /// Whether a node of it is a paid service's.
    pub costs: bool,
    /// The node classes and model files it uses that the server lacks.
    pub missing: BTreeSet<String>,
    /// The input that says what to make.
    pub words: Option<String>,
}

/// The most sockets a node gets.
const MOST: usize = 40;

/// The numbers that become sockets without anyone picking them.
const TURNED: [&str; 16] = [
    "width",
    "height",
    "length",
    "num_frames",
    "frames",
    "duration",
    "seconds",
    "fps",
    "frame_rate",
    "bpm",
    "steps",
    "cfg",
    "guidance",
    "denoise",
    "strength",
    "megapixels",
];

/// A port's number is a 32-bit float, which holds every whole number up to
/// this one.
const EXACT: f64 = 16_777_215.0;

/// The port for what is not wanted.
const NEGATIVE: &str = "negative";

/// The port that moves every seed on.
pub const TAKE: &str = "take";

/// Find the sockets of `graph`, read from `workflow`.
pub fn face(workflow: &Value, graph: &Graph, classes: &Classes) -> Face {
    let outs = outs(workflow, graph, classes);
    let used = behind(graph, outs.iter().map(|o| o.node.as_str()));
    let mut face = Face {
        outs,
        missing: graph.missing.clone(),
        ..Face::default()
    };
    for (id, node) in graph.nodes.iter().filter(|(id, _)| used.contains(*id)) {
        face.costs |= info(classes, node).is_some_and(|i| i.get("api_node") == Some(&json!(true)));
        for (name, value) in node.inputs.iter().filter(|(_, v)| link_of(v).is_none()) {
            let Some(spec) = spec(classes, node, name) else {
                continue;
            };
            let place = (id.clone(), name.clone());
            if is_seed(node, name, spec) {
                let most = spec.pointer("/1/max").and_then(Value::as_u64);
                face.seeds.push((place, most.unwrap_or(u64::MAX)));
            } else if flag(spec, "dynamicPrompts") {
                face.dynamic.push(place);
            } else if let Some(file) = lacks(spec, value) {
                face.missing.insert(file);
            }
        }
    }
    let picker = Picker {
        graph,
        classes,
        used: &used,
        texts: roles(graph),
    };
    let picked = match picked(workflow, graph) {
        Some(picked) => picked,
        None => picker.guess(),
    };
    let mut names = Names::default();
    names.take(TAKE);
    for control in picked {
        if let Some((name, input)) = picker.input(&control) {
            if face.ins.len() < MOST {
                face.ins.push(In {
                    port: names.take(&name),
                    ..input
                });
            }
        }
    }
    face.ins.sort_by_key(|i| match i.data {
        Data::Text => 0,
        Data::Picture | Data::Sound | Data::Video | Data::File => 1,
        _ => 2,
    });
    let says = |i: &&In| {
        let spec = picker.place(&i.control).map(|(.., spec)| spec);
        i.data == Data::Text && i.port != NEGATIVE && spec.is_some_and(|s| flag(s, "multiline"))
    };
    face.words = face.ins.iter().find(says).map(|i| i.port.clone());
    face
}

/// Names given out once each: `picture`, `picture2`.
#[derive(Default)]
struct Names(BTreeSet<String>);

impl Names {
    fn take(&mut self, wanted: &str) -> String {
        let named = |n: usize| match n {
            1 => wanted.to_string(),
            n => format!("{wanted}{n}"),
        };
        let name = (1..)
            .map(named)
            .find(|n| !self.0.contains(n))
            .unwrap_or_default();
        self.0.insert(name.clone());
        name
    }
}

/// `text` as a port's name: small letters, digits and `_`.
fn slug(text: &str) -> String {
    let mut name = String::new();
    for c in text.chars() {
        match c.is_ascii_alphanumeric() {
            true => name.push(c.to_ascii_lowercase()),
            false if name.is_empty() || name.ends_with('_') => {}
            false => name.push('_'),
        }
    }
    name.truncate(32);
    let name = name.trim_end_matches('_');
    match name.starts_with(|c: char| c.is_ascii_digit()) {
        true => format!("in_{name}"),
        false => name.to_string(),
    }
}

fn info<'a>(classes: &'a Classes, node: &Node) -> Option<&'a Value> {
    classes.get(&node.class)
}

/// What the server says of an input. One a dynamic choice brought is named
/// by its path, `model.duration`.
fn spec<'a>(classes: &'a Classes, node: &Node, name: &str) -> Option<&'a Value> {
    let mut inputs = info(classes, node)?.get("input")?;
    let mut path = String::new();
    let mut found = None;
    for part in name.split('.') {
        let here = |group: &str| inputs.get(group).and_then(|g| g.get(part));
        found = here("required").or_else(|| here("optional"));
        path = if path.is_empty() {
            part.into()
        } else {
            format!("{path}.{part}")
        };
        let chosen = node.inputs.get(&path);
        let options = found?.pointer("/1/options").and_then(Value::as_array);
        let option = options
            .into_iter()
            .flatten()
            .find(|o| o.get("key") == chosen);
        match option.and_then(|o| o.get("inputs")) {
            Some(next) => inputs = next,
            None => break,
        }
    }
    found.filter(|_| path == name)
}

fn flag(spec: &Value, name: &str) -> bool {
    spec.get(1).and_then(|s| s.get(name)) == Some(&Value::Bool(true))
}

fn is_seed(node: &Node, name: &str, spec: &Value) -> bool {
    // Any whole number may be one that ComfyUI changes from run to run: a
    // width is one too, and stays what it is. A seed is called that.
    let called = match name {
        "value" => &node.title,
        name => name,
    };
    type_of(spec) == "INT"
        && called.to_lowercase().contains("seed")
        && spec
            .pointer("/1/control_after_generate")
            .is_some_and(|c| c != false)
}

/// The kind of file an input takes from a person, if it takes one.
fn upload(spec: &Value) -> Option<Data> {
    let kinds = [
        ("image_upload", Data::Picture),
        ("audio_upload", Data::Sound),
        ("video_upload", Data::Video),
        ("file_upload", Data::File),
    ];
    kinds
        .into_iter()
        .find(|(name, _)| flag(spec, name))
        .map(|(_, data)| data)
}

/// The model file an input names that the server does not have.
fn lacks(spec: &Value, value: &Value) -> Option<String> {
    if type_of(spec) != "COMBO" || upload(spec).is_some() || spec.pointer("/1/remote").is_some() {
        return None;
    }
    let value = value.as_str().filter(|v| is_model(v))?;
    let same = |o: &Value| {
        o.as_str()
            .is_some_and(|o| o.replace('\\', "/") == value.replace('\\', "/"))
    };
    (!choices(spec).iter().any(same)).then(|| value.to_string())
}

/// Whether a choice is a file of weights.
fn is_model(value: &str) -> bool {
    let ending = value.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    [
        "safetensors",
        "sft",
        "gguf",
        "ckpt",
        "pt",
        "pth",
        "bin",
        "onnx",
    ]
    .contains(&ending.as_str())
}

/// The nodes that `ends` need, themselves too.
fn behind<'a>(graph: &'a Graph, ends: impl Iterator<Item = &'a str>) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    let mut next: Vec<&str> = ends.collect();
    while let Some(id) = next.pop() {
        if !found.insert(id.to_string()) {
            continue;
        }
        let inputs = graph.nodes.get(id).map(|n| &n.inputs);
        next.extend(
            inputs
                .into_iter()
                .flat_map(|i| i.values())
                .filter_map(|v| Some(link_of(v)?.0)),
        );
    }
    found
}

/// Node paths in the order people number them: `3`, `12`, `57:2`.
fn order(id: &str) -> Vec<u64> {
    id.split(':')
        .map(|part| part.parse().unwrap_or(u64::MAX))
        .collect()
}

/// An id a file wrote as a number or as a text.
fn id_of(value: &Value) -> Option<String> {
    match value {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

/// The outputs App Mode names, or else what the workflow saves, or else
/// what it shows.
fn outs(workflow: &Value, graph: &Graph, classes: &Classes) -> Vec<Out> {
    let ends = |id: &String, node: &Node| {
        let info = info(classes, node).or_else(|| graph.stand_ins.get(id))?;
        (info.get("output_node")? == true).then_some(())?;
        let saves = info.pointer("/input/required/filename_prefix").is_some();
        let (data, into) = given(node, info)?;
        Some(((id.clone(), data, into), saves))
    };
    let mut all: Vec<_> = graph
        .nodes
        .iter()
        .filter_map(|(id, node)| ends(id, node))
        .collect();
    all.sort_by_key(|((id, ..), _)| order(id));
    let named = workflow
        .pointer("/extra/linearData/outputs")
        .and_then(Value::as_array);
    let named: Vec<String> = named.into_iter().flatten().filter_map(id_of).collect();
    let is_named = |id: &str| named.iter().position(|n| n == id);
    if all.iter().any(|((id, ..), _)| is_named(id).is_some()) {
        all.retain(|((id, ..), _)| is_named(id).is_some());
        all.sort_by_key(|((id, ..), _)| is_named(id));
    } else if all.iter().any(|(_, saves)| *saves) {
        all.retain(|(_, saves)| *saves);
    }
    let mut names = Names::default();
    // A job has these two of its own.
    names.take("busy");
    names.take("progress");
    let out = |((node, data, into), _): ((String, Data, String), bool)| {
        let name = graph.nodes.get(&node).and_then(|n| own_title(n, classes));
        // Most people never name a node that saves: only then is it a name.
        let port = names.take(&name.unwrap_or_else(|| data.word().to_string()));
        Out {
            port,
            data,
            node,
            into,
        }
    };
    all.into_iter().take(MOST).map(out).collect()
}

/// What a node that ends a workflow gives, by what goes into it, and the
/// input it goes into.
fn given(node: &Node, info: &Value) -> Option<(Data, String)> {
    let named = node.class.to_lowercase();
    let moves = ["webm", "video", "animated"]
        .iter()
        .any(|word| named.contains(word));
    let wired = |name: &str| node.inputs.get(name).is_some_and(|v| link_of(v).is_some());
    let mut found = None;
    for group in ["required", "optional"] {
        let inputs = info
            .get("input")
            .and_then(|i| i.get(group))
            .and_then(Value::as_object);
        for (name, spec) in inputs.into_iter().flatten().filter(|(name, _)| wired(name)) {
            let data = match type_of(spec) {
                "VIDEO" => Data::Video,
                "IMAGE" | "MASK" if moves => Data::Video,
                "IMAGE" | "MASK" => Data::Picture,
                "AUDIO" => Data::Sound,
                "STRING" | "*" => Data::Text,
                "INT" | "FLOAT" | "BOOLEAN" | "COMBO" => continue,
                _ if wired(name) && info.pointer("/input/required/filename_prefix").is_some() => {
                    Data::File
                }
                _ => continue,
            };
            // A video with its sound is a video.
            match (&found, &data) {
                (None, _) | (Some((Data::Sound, _)), Data::Video) => {
                    found = Some((data, name.clone()))
                }
                _ => {}
            }
        }
    }
    found
}

/// What a person called a node, when it is not what ComfyUI calls it.
fn own_title(node: &Node, classes: &Classes) -> Option<String> {
    let shown = info(classes, node)
        .and_then(|i| i.get("display_name"))
        .and_then(Value::as_str);
    let plain = |name: &str| slug(name) == slug(&node.title);
    let own = !plain(&node.class) && !shown.is_some_and(plain);
    Some(slug(&node.title)).filter(|name| own && !name.is_empty())
}

/// The controls App Mode names, in its order, if the workflow was given one.
fn picked(workflow: &Value, graph: &Graph) -> Option<Vec<Control>> {
    let named = workflow.pointer("/extra/linearData/inputs")?.as_array()?;
    let mut found = Vec::new();
    for entry in named {
        let (Some(id), Some(name)) = (entry.get(0).and_then(id_of), entry.get(1)) else {
            continue;
        };
        let name = name.as_str().unwrap_or("");
        // Newer files say `<graph>:<node>:<widget>`, older ones the node.
        let parts: Vec<&str> = id.split(':').collect();
        let node = match parts.as_slice() {
            [graph, node, _] if graph.len() == 36 => node.to_string(),
            _ => id.clone(),
        };
        let own = Control {
            node: node.clone(),
            widget: name.into(),
        };
        let leads = |places: &Vec<Place>| {
            let ends = |at: &str| at == node || at.rsplit(':').next() == Some(node.as_str());
            places.iter().any(|(at, input)| input == name && ends(at))
        };
        let control = match graph.controls.contains_key(&own) {
            true => Some(own),
            false => graph
                .controls
                .iter()
                .find(|(_, places)| leads(places))
                .map(|(c, _)| c.clone()),
        };
        found.extend(control.filter(|c| !found.contains(c)));
    }
    (!found.is_empty()).then_some(found)
}

/// For each node, whether what it gives ends up as something to leave out:
/// the `negative` input of a sampler, and nowhere as the `positive` one.
fn roles(graph: &Graph) -> BTreeMap<String, bool> {
    let mut leads: BTreeMap<&str, Vec<(&str, &str)>> = BTreeMap::new();
    for (id, node) in &graph.nodes {
        for (name, value) in &node.inputs {
            if let Some((from, _)) = link_of(value) {
                leads.entry(from).or_default().push((id, name));
            }
        }
    }
    let negative = |start: &str| {
        let (mut seen, mut next) = (BTreeSet::new(), VecDeque::from([start]));
        let (mut out, mut in_) = (false, false);
        while let Some(id) = next.pop_front() {
            for (to, name) in leads.get(id).into_iter().flatten() {
                match *name {
                    "negative" => out = true,
                    "positive" => in_ = true,
                    _ if seen.insert(*to) => next.push_back(to),
                    _ => {}
                }
            }
        }
        out && !in_
    };
    graph
        .nodes
        .keys()
        .map(|id| (id.clone(), negative(id)))
        .collect()
}

struct Picker<'a> {
    graph: &'a Graph,
    classes: &'a Classes,
    used: &'a BTreeSet<String>,
    texts: BTreeMap<String, bool>,
}

impl<'a> Picker<'a> {
    /// The node, input and description behind a control that counts.
    fn place(&self, control: &Control) -> Option<(&'a Node, &'a Place, &'a Value)> {
        let places = self.graph.controls.get(control)?;
        let place = places.iter().find(|(node, _)| self.used.contains(node))?;
        let node = self.graph.nodes.get(&place.0)?;
        Some((node, place, spec(self.classes, node, &place.1)?))
    }

    /// The input a control becomes, and the name it would like.
    fn input(&self, control: &Control) -> Option<(String, In)> {
        let (node, place, spec) = self.place(control)?;
        let start = node.inputs.get(&place.1)?.clone();
        let number = |name: &str| spec.pointer(&format!("/1/{name}")).and_then(Value::as_f64);
        // A node that is one number may have been given bounds of its own.
        let own = self
            .graph
            .bounds
            .get(&place.0)
            .filter(|(min, max)| place.1 == "value" && min < max);
        let data = match (type_of(spec), upload(spec)) {
            (_, Some(file)) => file,
            _ if is_seed(node, &place.1, spec) => return None,
            ("STRING", _) => Data::Text,
            ("COMBO", _) if start.is_string() => Data::Choice,
            ("BOOLEAN", _) => Data::Switch,
            (kind @ ("INT" | "FLOAT"), _) => Data::Number {
                min: own.map(|o| o.0).or(number("min")).filter(|n| *n > -EXACT),
                max: own.map(|o| o.1).or(number("max")).filter(|n| *n < EXACT),
                whole: kind == "INT",
            },
            _ => return None,
        };
        let places = self.graph.controls.get(control)?.clone();
        let name = self.name(control, node, place, spec, &data);
        Some((
            name,
            In {
                port: String::new(),
                data,
                start,
                places,
                control: control.clone(),
            },
        ))
    }

    fn name(
        &self,
        control: &Control,
        node: &Node,
        place: &Place,
        spec: &Value,
        data: &Data,
    ) -> String {
        // On a subgraph's own node its author named it.
        let lifted = !self.graph.nodes.contains_key(&control.node);
        let label = self.graph.labels.get(control);
        let label = label.or_else(|| self.graph.names.get(place));
        let label = label
            .map(|label| slug(label))
            .filter(|label| !label.is_empty());
        let titled = || own_title(node, self.classes);
        let plain = slug(place.1.rsplit('.').next().unwrap_or(&place.1));
        let own = match lifted {
            // `value` says nothing: the node inside does, by its title.
            true if label.is_none() && ["value", "choice", "text"].contains(&plain.as_str()) => {
                titled().or(Some(plain.clone()))
            }
            true => label.or_else(|| Some(slug(&control.widget))),
            false => label.or_else(titled),
        };
        let is_prompt = *data == Data::Text && flag(spec, "multiline");
        let name = match data {
            _ if is_prompt && self.texts.get(&place.0) == Some(&true) => Some(NEGATIVE.into()),
            _ if is_prompt && (own.is_none() || lifted && plain == "text") => Some("prompt".into()),
            _ if is_prompt => own.map(|name| match name.contains("prompt") || name == "positive" {
                true => "prompt".into(),
                false => name,
            }),
            _ if data.is_file() => match lifted {
                true => own,
                false => Some(own.unwrap_or_else(|| {
                    // The generator contract calls a picture to start from so.
                    match data {
                        Data::Picture => "image".into(),
                        _ => data.word().into(),
                    }
                })),
            },
            // A node that is one value is known by its title.
            _ if lifted || place.1 == "value" => own,
            _ => None,
        };
        let name = name.unwrap_or(plain);
        match name.is_empty() {
            true => data.word().to_string(),
            false => name,
        }
    }

    /// The controls that become sockets when nobody picked any.
    fn guess(&self) -> Vec<Control> {
        let mut found: Vec<(&Control, u8)> = Vec::new();
        let is_lifted = |c: &Control| !self.graph.nodes.contains_key(&c.node);
        let any_lifted = self.graph.controls.keys().any(is_lifted);
        for control in self.graph.controls.keys() {
            let Some((node, place, spec)) = self.place(control) else {
                continue;
            };
            let lifted = is_lifted(control);
            let outer = !control.node.contains(':');
            let value = node
                .inputs
                .get(&place.1)
                .and_then(Value::as_str)
                .unwrap_or("");
            let rank = if upload(spec).is_some() {
                0
            } else if flag(spec, "multiline") {
                // The code of a shader or a script is no prompt.
                let code = ["Math", "Expression", "Script", "Code", "GLSL"];
                if code.iter().any(|word| node.class.contains(word)) {
                    continue;
                }
                if outer {
                    1
                } else {
                    2
                }
            } else if !outer || is_model(value) {
                continue;
            } else if lifted || node.class.starts_with("Primitive") {
                3
            } else if TURNED.contains(&place.1.as_str()) && matches!(type_of(spec), "INT" | "FLOAT")
            {
                4
            } else {
                continue;
            };
            found.push((control, rank));
        }
        // A prompt deep inside counts only when none is in sight, and the
        // author lifted nothing.
        let seen = any_lifted || found.iter().any(|(_, rank)| *rank == 1);
        found.retain(|(_, rank)| *rank != 2 || !seen);
        let turned = |c: &Control| TURNED.iter().position(|t| *t == c.widget);
        let negative = |c: &Control| {
            self.place(c)
                .is_some_and(|(_, place, _)| self.texts.get(&place.0) == Some(&true))
        };
        let row = |c: &Control| self.graph.rows.get(c);
        found.sort_by_key(|(c, rank)| (*rank, negative(c), turned(c), order(&c.node), row(c)));
        found.into_iter().map(|(c, _)| c.clone()).collect()
    }
}

/// Give a blueprint, a subgraph alone with nothing wired to it, a place to
/// load each file it takes and to save each one it makes. `None` for one
/// that gives only what never leaves ComfyUI, such as a model.
pub fn closed(blueprint: &Value) -> Option<Value> {
    let mut workflow = blueprint.clone();
    let host = match workflow.get("nodes")?.as_array()?.as_slice() {
        [host] => host.clone(),
        _ => return None,
    };
    let id = host.get("id")?.clone();
    // Where they stand: what it takes on its left, what it makes on its right.
    let at = |name: &str, i: usize| {
        let two = host.get(name);
        two.and_then(|v| v.get(i)?.as_f64()).unwrap_or(0.0)
    };
    let (left, right) = (at("pos", 0) - 340.0, at("pos", 0) + at("size", 0) + 70.0);
    let row = |n: usize| at("pos", 1) + 380.0 * n as f64;
    let mut next = 1_000_000;
    let (mut nodes, mut links) = (Vec::new(), Vec::new());
    let mut host_inputs = host.get("inputs")?.as_array()?.clone();
    for (slot, input) in host_inputs.iter_mut().enumerate() {
        // An input that takes several types names them all, with commas.
        let kind = input.get("type")?.as_str()?.split(',').next()?.to_string();
        if input.get("widget").is_some() || !input.get("link")?.is_null() {
            continue;
        }
        let (class, from) = match kind.as_str() {
            "IMAGE" => ("LoadImage", 0),
            "MASK" => ("LoadImage", 1),
            "AUDIO" => ("LoadAudio", 0),
            "VIDEO" => ("LoadVideo", 0),
            // Boxes, points and models: most are extras it works without.
            _ => continue,
        };
        let title = input.get("label").or(input.get("name"))?.clone();
        nodes.push(
            json!({ "id": next, "type": class, "title": title, "mode": 0,
            "pos": [left, row(nodes.len())], "inputs": [], "outputs": [], "widgets_values": [""] }),
        );
        links.push(json!([next, next, from, id, slot, kind]));
        input["link"] = json!(next);
        next += 1;
    }
    let mut ends = Vec::new();
    for (slot, output) in host.get("outputs")?.as_array()?.iter().enumerate() {
        let kind = output.get("type")?.as_str()?;
        let (class, into) = match kind {
            "IMAGE" => ("SaveImage", "images"),
            "MASK" => ("MaskPreview", "mask"),
            "AUDIO" => ("SaveAudio", "audio"),
            "VIDEO" => ("SaveVideo", "video"),
            "STRING" => ("PreviewAny", "source"),
            _ => continue,
        };
        let mut end = json!({ "id": next, "type": class, "mode": 0, "outputs": [],
            "pos": [right, row(ends.len())],
            "inputs": [{ "name": into, "type": kind, "link": next }] });
        // Most are called what they are, an IMAGE, which is no name.
        let title = output.get("label").or(output.get("name"))?;
        if title
            .as_str()
            .is_some_and(|t| !t.eq_ignore_ascii_case(kind))
        {
            end["title"] = title.clone();
        }
        nodes.push(end);
        ends.push(next);
        links.push(json!([next, id, slot, next, 0, kind]));
        next += 1;
    }
    if ends.is_empty() {
        return None;
    }
    // All of them count, the ones that only show something too.
    workflow["extra"] = json!({ "linearData": { "outputs": ends } });
    workflow["nodes"][0]["inputs"] = Value::Array(host_inputs);
    workflow["nodes"].as_array_mut()?.extend(nodes);
    workflow["links"].as_array_mut()?.extend(links);
    Some(workflow)
}

/// The `kind.oj` of a workflow's node.
pub fn manifest(id: &str, face: &Face) -> String {
    let mut out = format!("kind {id}\nclock job\nworker oj-comfy\nneeds net\nsends comfyui\n");
    if face.costs {
        out.push_str("costs attempt\n");
    }
    // A video on a small card takes its time.
    out.push_str("limit time 6h\n");
    for input in &face.ins {
        let (port, kind) = (&input.port, input.data.port_type());
        let line = match &input.data {
            Data::Number { min, max, .. } => {
                let start = input.start.as_f64().unwrap_or(0.0).clamp(-EXACT, EXACT);
                let start = min.map_or(start, |min| start.max(min));
                let start = max.map_or(start, |max| start.min(max));
                let bound = |name: &str, at: &Option<f64>| {
                    at.map_or(String::new(), |at| format!(" {name}={at}"))
                };
                let bounds = bound("min", min) + &bound("max", max);
                format!("in {port} value default={start}{bounds}")
            }
            Data::Switch => {
                let on = u8::from(input.start == Value::Bool(true));
                format!("in {port} value default={on} min=0 max=1")
            }
            Data::Text | Data::Choice => {
                format!(
                    "in {port} value text default={}",
                    quoted(input.start.as_str().unwrap_or(""))
                )
            }
            _ => format!("in {port} value {kind}"),
        };
        out.push_str(&line);
        out.push('\n');
    }
    if !face.seeds.is_empty() {
        out.push_str(&format!("in {TAKE} value default=1 min=1 max={EXACT}\n"));
    }
    for output in &face.outs {
        out.push_str(&format!(
            "out {} value {}\n",
            output.port,
            output.data.port_type()
        ));
    }
    out
}

/// A text as a manifest writes it.
fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// What running the node takes, kept beside its manifest: the graph, where
/// each input goes in it, and which of its nodes gives each output.
pub fn recipe(
    title: &str,
    workflow: &Value,
    graph: &Graph,
    face: &Face,
    classes: &Classes,
) -> Value {
    let mut api = graph.api();
    let ins = face.ins.iter().map(|i| {
        let pen = pen(workflow, graph, i, classes);
        json!({ "port": i.port, "data": i.data.word(), "start": i.start, "places": i.places, "pen": pen })
    });
    let ins: Vec<Value> = ins.collect();
    let outs = face.outs.iter().map(|o| {
        // A workflow may save in any format. One Openjammer does not read
        // is taken from a preview beside it, which ComfyUI always has.
        let class = graph.nodes.get(&o.node).map_or("", |n| n.class.as_str());
        let look = match o.data {
            Data::Picture if !["SaveImage", "PreviewImage", "MaskPreview"].contains(&class) => {
                Some(("PreviewImage", "images"))
            }
            Data::Sound if !["SaveAudio", "PreviewAudio"].contains(&class) => {
                Some(("PreviewAudio", "audio"))
            }
            _ => None,
        };
        let node = match look.filter(|(class, _)| classes.contains_key(*class)) {
            Some((class, into)) => {
                let id = format!("oj:{}", o.port);
                let from = api[&o.node]["inputs"][&o.into].clone();
                api[&id] = json!({ "class_type": class, "inputs": { into: from } });
                id
            }
            None => o.node.clone(),
        };
        json!({ "port": o.port, "data": o.data.word(), "node": node, "saves": o.node })
    });
    let outs: Vec<Value> = outs.collect();
    json!({
        "title": title,
        "ins": ins,
        "outs": outs,
        "seeds": face.seeds,
        "dynamic": face.dynamic,
        "words": face.words,
        "graph": api,
    })
}

/// What a page has to know of the sockets to draw them, from the recipe:
/// the input that says what to make, and what each input and output holds.
pub fn sockets(recipe: &Value) -> Value {
    let held = |side: &str| -> Value {
        let ports = recipe.get(side).and_then(Value::as_array);
        let ports = ports.into_iter().flatten();
        let word = |p: &Value| Some((p.get("port")?.as_str()?.to_string(), p.get("data")?.clone()));
        Value::Object(ports.filter_map(word).collect())
    };
    json!({ "words": recipe.get("words"), "in": held("ins"), "out": held("outs") })
}

/// Where the saved workflow itself holds an input's value: the node, and the
/// key in its values. A picture made with another prompt then carries the
/// workflow with that prompt in it, and opens in ComfyUI as it was made.
fn pen(workflow: &Value, graph: &Graph, input: &In, classes: &Classes) -> Option<Value> {
    let nodes = workflow.get("nodes")?.as_array()?;
    let is_it = |n: &Value| n.get("id").and_then(id_of).as_ref() == Some(&input.control.node);
    let at = nodes.iter().position(is_it)?;
    let start = &input.start;
    let is_start = |v: &Value| v == start || v.as_f64().is_some_and(|v| start.as_f64() == Some(v));
    let keys: Vec<String> = match nodes[at].get("widgets_values")? {
        Value::Array(all) => {
            let same = all.iter().enumerate().filter(|(_, v)| is_start(v));
            same.map(|(i, _)| i.to_string()).collect()
        }
        Value::Object(all) => {
            let named =
                |(name, v): &(&String, &Value)| **name == input.control.widget && is_start(v);
            all.iter()
                .filter(named)
                .map(|(name, _)| name.clone())
                .collect()
        }
        _ => return None,
    };
    // Where two widgets hold the same, the one that moves this input is it.
    let place = input.places.first()?;
    let held = |g: &Graph| g.nodes.get(&place.0)?.inputs.get(&place.1).cloned();
    let other = match start {
        Value::Bool(on) => json!(!on),
        Value::String(text) => json!(format!("{text} ")),
        _ => json!(start.as_f64()? + 1.0),
    };
    let moves = |key: &&String| {
        let mut changed = workflow.clone();
        match changed.pointer_mut(&format!("/nodes/{at}/widgets_values/{key}")) {
            Some(value) => *value = other.clone(),
            None => return false,
        }
        graph::read(&changed, classes).is_ok_and(|g| held(&g) != held(graph))
    };
    let key = match keys.as_slice() {
        [one] => one,
        many => many.iter().find(moves)?,
    };
    Some(json!([nodes[at].get("id")?, key]))
}

/// The words a server has for each choice of a node, by port.
pub fn offered(graph: &Graph, face: &Face, classes: &Classes) -> BTreeMap<String, Vec<String>> {
    let words = |input: &In| {
        let (id, name) = input.places.first()?;
        let node = graph.nodes.get(id)?;
        let mut all = graph::own_choices(&node.inputs);
        if all.is_empty() {
            let said = graph::choices(spec(classes, node, name)?).iter();
            all = said
                .filter_map(|w| w.as_str().or_else(|| w.get("key")?.as_str()))
                .map(String::from)
                .collect();
        }
        Some((input.port.clone(), all))
    };
    face.ins
        .iter()
        .filter(|i| i.data == Data::Choice)
        .filter_map(words)
        .collect()
}
