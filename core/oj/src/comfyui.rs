//! A ComfyUI workflow a person drops, made into one of `picture.comfyui`.
//!
//! ComfyUI saves a workflow for its API ("Export (API)") as a map of nodes:
//! `{"3": {"class_type": "KSampler", "inputs": {...}}, ...}`, where an input
//! is a value or a link `["<node>", <output>]`. The worker of
//! `picture.comfyui` puts the card's inputs where a workflow says `"$name"`
//! (`core/kinds/picture.comfyui/README.md`, "Your own workflow"). Here a
//! workflow exported as it is gets those places, by following its graph:
//! from each sampler along `positive` and `negative` to the texts that are
//! encoded, along `latent_image` to the empty latent that gives the size or
//! to the picture that is changed. Nothing is guessed from a title.
//!
//! The file is data only. Nothing in it is run, no path in it is used, and
//! the name it is written under is made here, from a safe alphabet. A file
//! that names its own places already is kept as it was written, once each
//! name is one the worker knows.
//!
//! [`add`] writes it into the copy of the kind beside a patch
//! (`kinds/picture.comfyui/workflows/`), making that copy from the shipped
//! kind when it is not there. The copy is a different version of the kind,
//! so it runs only once the person allows it (`oj grant`): adding a
//! workflow never sends, spends or allows anything.

use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// The kind a workflow is added to.
pub const KIND: &str = "picture.comfyui";

/// The largest file taken: the largest workflows people share are a few
/// hundred kilobytes.
pub const MOST_BYTES: usize = 4 << 20;

/// The most nodes a workflow may have.
pub const MOST_NODES: usize = 5_000;

/// How far a link is followed from a sampler before giving up.
const DEPTH: usize = 32;

/// The names the worker puts in (`worker.py`, `values`).
pub const NAMES: [&str; 14] = [
    "prompt",
    "negative",
    "checkpoint",
    "seed",
    "take",
    "steps",
    "cfg",
    "width",
    "height",
    "strength",
    "image",
    "image2",
    "image3",
    "image4",
];

/// The inputs of an encoder that hold a person's words, by the names stock
/// ComfyUI gives them. A file in the API format keeps no input's type: a
/// choice from a list (SD3's `empty_padding`, Lumina 2's `system_prompt`,
/// MOSS's `edit_format`) is a string there like any words, so the words
/// are known by name, in the three ways ComfyUI names them:
/// - the plain names: `text` (CLIPTextEncode, the SDXL refiner, PixArt,
///   PhotoMaker), `prompt` (Qwen, Z-Image and the other edit encoders) and
///   `user_prompt` (Lumina 2, beside its system template, which is not);
/// - SDXL's two halves, `text_g` and `text_l`;
/// - the text model the words go to, on an encoder that feeds more than
///   one: `clip_l`, `clip_g`, `t5xxl` (SD3, Flux, HiDream), `llama`
///   (HiDream), `bert`, `mt5xl` (Hunyuan-DiT) and `qwen25_7b` (Kandinsky 5).
const TEXTS: [&str; 13] = [
    "text",
    "prompt",
    "user_prompt",
    "text_g",
    "text_l",
    "clip_l",
    "clip_g",
    "t5xxl",
    "llama",
    "bert",
    "mt5xl",
    "qwen25_7b",
    NEGATIVE_TEXT,
];

/// The negative words of an encoder that gives both sides, positive at
/// slot 0 and negative at slot 1 (Qwen Image 2.1, Fibo 2, Boogu, Mage):
/// only its slot 1 takes them, and its slot 1 takes nothing else.
const NEGATIVE_TEXT: &str = "negative_prompt";

/// The samplers whose inputs are followed.
const SAMPLERS: [&str; 4] = [
    "KSampler",
    "KSamplerAdvanced",
    "SamplerCustom",
    "SamplerCustomAdvanced",
];

const API_HINT: &str = "use Export (API) in ComfyUI's workflow menu";

/// A workflow made ready for the worker.
#[derive(Debug)]
pub struct Converted {
    /// The workflow to write.
    pub text: Vec<u8>,
    /// The names it says, as `$name`.
    pub bound: BTreeSet<String>,
    /// What a person should know of it, one short line each.
    pub notes: Vec<String>,
}

/// A whole text that is a dollar sign and a name: a place for an input,
/// as `worker.py` reads it (`PLACE`).
fn place(text: &str) -> Option<&str> {
    let name = text.strip_prefix('$')?;
    let mut chars = name.chars();
    let first = chars.next()?;
    (first.is_ascii_alphabetic() || first == '_')
        .then_some(())
        .filter(|()| chars.all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .map(|()| name)
}

/// The names of the places in a value: never a key, as the worker fills
/// values only.
pub fn places(value: &Value, into: &mut BTreeSet<String>) {
    match value {
        Value::String(text) => {
            if let Some(name) = place(text) {
                into.insert(name.to_string());
            }
        }
        Value::Array(items) => items.iter().for_each(|item| places(item, into)),
        Value::Object(map) => map.values().for_each(|item| places(item, into)),
        _ => {}
    }
}

/// A text from the file as it may be shown: one line, at most `most`
/// characters.
fn shown(text: &str, most: usize) -> String {
    let line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(most) {
        Some((at, _)) => format!("{}...", &line[..at]),
        None => line,
    }
}

/// Node ids in ComfyUI's order: by number, then the others by text.
fn order(id: &str) -> (u8, u64, &str) {
    match id.parse::<u64>() {
        Ok(n) => (0, n, ""),
        Err(_) => (1, 0, id),
    }
}

/// A node as the API format has it.
struct Node<'a> {
    class: &'a str,
    inputs: Option<&'a Map<String, Value>>,
}

struct Graph<'a> {
    nodes: BTreeMap<&'a str, Node<'a>>,
}

impl<'a> Graph<'a> {
    fn class(&self, id: &str) -> &'a str {
        self.nodes.get(id).map_or("", |n| n.class)
    }

    fn input(&self, id: &str, name: &str) -> Option<&'a Value> {
        self.nodes.get(id)?.inputs?.get(name)
    }

    /// The node and output an input of a node is linked to.
    fn link(&self, id: &str, name: &str) -> Option<(&'a str, u64)> {
        self.linked(self.input(id, name)?)
    }

    /// The node and output a value links to, when it is a link to a node
    /// of the graph.
    fn linked(&self, value: &'a Value) -> Option<(&'a str, u64)> {
        match value.as_array()?.as_slice() {
            [Value::String(to), Value::Number(slot)] => {
                let (to, _) = self.nodes.get_key_value(to.as_str())?;
                Some((to, slot.as_u64()?))
            }
            _ => None,
        }
    }

    fn number(&self, id: &str, name: &str) -> Option<f64> {
        self.input(id, name)?.as_f64()
    }

    fn ids(&self) -> Vec<&'a str> {
        let mut ids: Vec<&str> = self.nodes.keys().copied().collect();
        ids.sort_by_key(|id| order(id));
        ids
    }
}

/// Where a sampler's latent comes from.
#[derive(PartialEq)]
enum Origin<'a> {
    /// Another sampler's: a second pass (a refiner, a larger copy).
    Sampler,
    /// A picture, encoded: picture to picture.
    Picture,
    /// An empty latent, whose width and height give the size.
    Empty(&'a str),
    Unknown,
}

/// Where the latent at `from` comes from, followed through every link up
/// to [`DEPTH`] nodes away, each node once: another sampler before a
/// picture, a picture before an empty latent.
fn origin<'a>(graph: &Graph<'a>, from: &'a str) -> Origin<'a> {
    let mut seen = BTreeSet::new();
    let mut now = vec![from];
    let (mut picture, mut empty) = (false, None);
    for _ in 0..DEPTH {
        let mut next = Vec::new();
        for id in now {
            if !seen.insert(id) {
                continue;
            }
            let class = graph.class(id);
            if SAMPLERS.contains(&class) {
                return Origin::Sampler;
            }
            if class == "LoadImage" {
                picture = true;
            }
            let sized = graph.number(id, "width").is_some() && graph.number(id, "height").is_some();
            if class.starts_with("Empty") && sized && empty.is_none() {
                empty = Some(id);
            }
            let inputs = graph.nodes.get(id).and_then(|n| n.inputs);
            next.extend(
                inputs
                    .into_iter()
                    .flat_map(|i| i.values())
                    .filter_map(|v| graph.linked(v))
                    .map(|(to, _)| to),
            );
        }
        if next.is_empty() {
            break;
        }
        now = next;
    }
    match (picture, empty) {
        (true, _) => Origin::Picture,
        (false, Some(id)) => Origin::Empty(id),
        _ => Origin::Unknown,
    }
}

/// What following conditioning found.
#[derive(Default)]
struct Texts<'a> {
    /// (node, input) of each text found.
    found: BTreeSet<(&'a str, &'a str)>,
    /// Nodes that zero the conditioning out on the way.
    zeroed: BTreeSet<&'a str>,
}

/// Follow conditioning from the link `(id, slot)` back to the texts that
/// were encoded, through the nodes that pass it on (combine, set area,
/// guidance, control nets): at most [`DEPTH`] nodes deep, each node once.
fn texts<'a>(
    graph: &Graph<'a>,
    (id, slot): (&'a str, u64),
    depth: usize,
    seen: &mut BTreeSet<(&'a str, u64)>,
    out: &mut Texts<'a>,
) {
    if depth >= DEPTH || !seen.insert((id, slot)) {
        return;
    }
    let Some(inputs) = graph.nodes.get(id).and_then(|n| n.inputs) else {
        return;
    };
    let mut any = false;
    let both_sides = inputs.contains_key(NEGATIVE_TEXT);
    let words = |name: &str| {
        TEXTS.contains(&name) && (!both_sides || (name == NEGATIVE_TEXT) == (slot == 1))
    };
    for (name, value) in inputs.iter().filter(|(k, _)| words(k)) {
        match value {
            Value::String(_) => {
                out.found.insert((id, name.as_str()));
                any = true;
            }
            // A text from a node of its own (a primitive, a string node).
            _ => {
                let from = graph.linked(value).map(|(from, _)| from);
                let inputs = from.and_then(|f| graph.nodes.get(f)?.inputs);
                let field = (inputs.into_iter())
                    .flat_map(|i| ["value", "text", "string"].map(|f| i.get_key_value(f)))
                    .flatten()
                    .find(|(_, v)| v.is_string());
                if let (Some(from), Some((field, _))) = (from, field) {
                    out.found.insert((from, field.as_str()));
                    any = true;
                }
            }
        }
    }
    if any {
        return;
    }
    if graph.class(id) == "ConditioningZeroOut" {
        out.zeroed.insert(id);
        return;
    }
    // A node with a positive and a negative gives them back in that order
    // (a control net, an inpainting model's conditioning).
    let pair = inputs.contains_key("positive") && inputs.contains_key("negative");
    for (name, value) in inputs {
        let follow = if pair {
            (name == "positive" && slot == 0) || (name == "negative" && slot == 1)
        } else {
            name.starts_with("cond") || name == "positive" || name == "negative"
        };
        if let Some(to) = graph.linked(value).filter(|_| follow) {
            texts(graph, to, depth + 1, seen, out);
        }
    }
}

/// The sampler's conditioning, seed, steps, cfg and denoise: where each
/// is, as (node, input). A SamplerCustomAdvanced has them in the nodes it
/// is linked to: its guider, its noise and its sigmas.
#[derive(Default)]
struct Parts<'a> {
    positive: Option<(&'a str, u64)>,
    negative: Option<(&'a str, u64)>,
    seed: Option<(&'a str, &'static str)>,
    steps: Option<(&'a str, &'static str)>,
    cfg: Option<(&'a str, &'static str)>,
    denoise: Option<(&'a str, &'static str)>,
    notes: Vec<String>,
}

fn parts<'a>(graph: &Graph<'a>, id: &'a str) -> Parts<'a> {
    let mut parts = Parts::default();
    let class = graph.class(id);
    let numeric =
        |node: &'a str, name: &'static str| graph.number(node, name).map(|_| (node, name));
    match class {
        "SamplerCustomAdvanced" => {
            match graph.link(id, "guider") {
                Some((g, _)) if graph.class(g) == "CFGGuider" => {
                    parts.positive = graph.link(g, "positive");
                    parts.negative = graph.link(g, "negative");
                    parts.cfg = numeric(g, "cfg");
                }
                Some((g, _)) if graph.class(g) == "BasicGuider" => {
                    parts.positive = graph.link(g, "conditioning");
                }
                Some((g, _)) => parts.notes.push(format!(
                    "node {g} ({}) is a guider this does not follow: its texts are kept",
                    shown(graph.class(g), 40)
                )),
                None => {}
            }
            if let Some((noise, _)) = graph.link(id, "noise") {
                parts.seed = numeric(noise, "noise_seed");
            }
            if let Some((sigmas, _)) = graph.link(id, "sigmas") {
                parts.steps = numeric(sigmas, "steps");
                parts.denoise = numeric(sigmas, "denoise");
            }
        }
        _ => {
            parts.positive = graph.link(id, "positive");
            parts.negative = graph.link(id, "negative");
            parts.seed = numeric(id, "seed").or_else(|| numeric(id, "noise_seed"));
            parts.steps = numeric(id, "steps");
            parts.cfg = numeric(id, "cfg");
            parts.denoise = numeric(id, "denoise");
            if class == "KSamplerAdvanced" {
                // A sampler that does part of the steps (a base before a
                // refiner) keeps its count: the split is the person's.
                let start = graph.number(id, "start_at_step").unwrap_or(0.0);
                let end = graph.number(id, "end_at_step").unwrap_or(f64::MAX);
                let steps = graph.number(id, "steps").unwrap_or(0.0);
                if start != 0.0 || end < steps {
                    parts.steps = None;
                    parts.notes.push(format!(
                        "node {id} (KSamplerAdvanced) does steps {start} to {end} only: its steps are kept"
                    ));
                }
            }
        }
    }
    parts
}

/// Read a workflow and say why it is not one, in one short line.
fn read(bytes: &[u8]) -> Result<Map<String, Value>, String> {
    if bytes.len() > MOST_BYTES {
        return Err(format!(
            "this file is too large for a workflow ({} MB at most)",
            MOST_BYTES >> 20
        ));
    }
    let top: Value = serde_json::from_slice(bytes)
        .map_err(|_| "this file is not a ComfyUI workflow: it is not JSON".to_string())?;
    let Value::Object(top) = top else {
        return Err(format!("this file is not a ComfyUI workflow: {API_HINT}"));
    };
    if top.get("nodes").is_some_and(Value::is_array)
        || top.get("links").is_some_and(Value::is_array)
    {
        return Err(format!(
            "this workflow is saved the ordinary way: {API_HINT}"
        ));
    }
    if top.is_empty() {
        return Err(format!("this workflow has no nodes: {API_HINT}"));
    }
    if top.len() > MOST_NODES {
        return Err(format!("this workflow has more than {MOST_NODES} nodes"));
    }
    for (id, node) in &top {
        let api = node.as_object().is_some_and(|node| {
            node.get("class_type")
                .and_then(Value::as_str)
                .is_some_and(|c| !c.is_empty() && c.len() <= 200)
                && node.get("inputs").is_none_or(Value::is_object)
        });
        let id_ok = !id.is_empty() && id.len() <= 64 && !id.chars().any(char::is_control);
        if !api || !id_ok {
            return Err(format!(
                "this file is not a ComfyUI workflow in the API format: {API_HINT}"
            ));
        }
    }
    Ok(top)
}

/// The workflow with its places, and what was bound. Refused with one line
/// a person can act on.
pub fn convert(bytes: &[u8]) -> Result<Converted, String> {
    let top = read(bytes)?;
    let graph = Graph {
        nodes: (top.iter())
            .map(|(id, node)| {
                let class = node["class_type"].as_str().unwrap_or_default();
                let inputs = node.get("inputs").and_then(Value::as_object);
                (id.as_str(), Node { class, inputs })
            })
            .collect(),
    };
    let classes: Vec<&str> = graph.nodes.values().map(|n| n.class).collect();
    if !classes
        .iter()
        .any(|c| matches!(*c, "SaveImage" | "PreviewImage"))
    {
        return Err(
            "this workflow keeps no picture: give it a SaveImage node in ComfyUI and export it again"
                .to_string(),
        );
    }
    let mut bound = BTreeSet::new();
    places(&Value::Object(top.clone()), &mut bound);
    if !bound.is_empty() {
        let unknown: Vec<&String> = bound
            .iter()
            .filter(|n| !NAMES.contains(&n.as_str()))
            .collect();
        if let Some(name) = unknown.first() {
            return Err(format!(
                "the workflow says '${}', which is not one of: {}",
                shown(name, 40),
                NAMES.map(|n| format!("${n}")).join(", ")
            ));
        }
        return Ok(Converted {
            text: bytes.to_vec(),
            bound,
            notes: vec!["kept as written: it names its own places".to_string()],
        });
    }
    if !classes
        .iter()
        .any(|c| c.contains("Sampler") || *c == "LoadImage")
    {
        return Err(
            "this workflow has no sampler: there is nothing in it to make a picture".to_string(),
        );
    }
    bind(&top, &graph)
}

fn bind(top: &Map<String, Value>, graph: &Graph<'_>) -> Result<Converted, String> {
    let mut notes = Vec::new();
    // (node, input) -> name.
    let mut put: BTreeMap<(&str, &str), &str> = BTreeMap::new();
    let flux = graph
        .ids()
        .into_iter()
        .find(|id| matches!(graph.class(id), "FluxGuidance" | "CLIPTextEncodeFlux"));
    let samplers: Vec<&str> = graph
        .ids()
        .into_iter()
        .filter(|id| SAMPLERS.contains(&graph.class(id)))
        .collect();
    let (mut positive, mut negative) = (Texts::default(), Texts::default());
    for &id in &samplers {
        let class = graph.class(id);
        let parts = parts(graph, id);
        notes.extend(parts.notes.iter().cloned());
        let mut seen = BTreeSet::new();
        if let Some(link) = parts.positive {
            texts(graph, link, 0, &mut seen, &mut positive);
        }
        let mut seen = BTreeSet::new();
        if let Some(link) = parts.negative {
            texts(graph, link, 0, &mut seen, &mut negative);
        }
        let latent = graph.link(id, "latent_image").map(|(to, _)| to);
        match latent.map_or(Origin::Unknown, |to| origin(graph, to)) {
            Origin::Sampler => {
                notes.push(format!(
                    "node {id} ({class}) works on another sampler's picture: its seed, steps and cfg are kept"
                ));
                continue;
            }
            Origin::Picture => match parts.denoise {
                Some(at) => drop(put.insert(at, "strength")),
                None => notes.push(format!(
                    "node {id} ({class}) changes a picture with no denoise: strength is not used"
                )),
            },
            Origin::Empty(empty) => {
                put.insert((empty, "width"), "width");
                put.insert((empty, "height"), "height");
            }
            Origin::Unknown => notes.push(format!(
                "the size of node {id} ({class}) comes from no empty latent: it is kept"
            )),
        }
        if let Some(at) = parts.seed {
            put.insert(at, "seed");
        }
        if let Some(at) = parts.steps {
            put.insert(at, "steps");
        }
        match (parts.cfg, flux) {
            (Some(_), Some(guide)) => notes.push(format!(
                "a Flux workflow (node {guide}): its guidance and cfg are kept"
            )),
            (Some(at), None) => drop(put.insert(at, "cfg")),
            (None, _) => {}
        }
    }
    if samplers.is_empty() {
        let other = graph
            .ids()
            .into_iter()
            .find(|id| graph.class(id).contains("Sampler"));
        if let Some(id) = other {
            notes.push(format!(
                "node {id} ({}) is a sampler this does not follow: its values are kept",
                shown(graph.class(id), 40)
            ));
        }
    }
    // A text that both reach is the prompt: a negative there would be the
    // prompt again.
    let both: Vec<(&str, &str)> = negative
        .found
        .intersection(&positive.found)
        .copied()
        .collect();
    if let Some((id, _)) = both.first() {
        notes.push(format!(
            "positive and negative reach the same text (node {id}): it takes the prompt, and nothing takes the negative"
        ));
    }
    for at in &both {
        negative.found.remove(at);
    }
    if let Some(id) = negative
        .zeroed
        .iter()
        .next()
        .filter(|_| negative.found.is_empty())
    {
        notes.push(format!(
            "the negative is zeroed out (node {id}): nothing takes it"
        ));
    }
    for &at in &positive.found {
        put.insert(at, "prompt");
    }
    for &at in &negative.found {
        put.insert(at, "negative");
    }
    // The pictures it loads, by node number: the first is `image`.
    let loads: Vec<&str> = (graph.ids().into_iter())
        .filter(|id| graph.class(id) == "LoadImage")
        .filter(|id| graph.input(id, "image").is_some_and(Value::is_string))
        .collect();
    for (n, id) in loads.iter().enumerate() {
        match ["image", "image2", "image3", "image4"].get(n) {
            Some(name) => drop(put.insert((id, "image"), name)),
            None => notes.push(format!(
                "node {id} (LoadImage) is a fifth picture: it keeps its own"
            )),
        }
    }
    if positive.found.is_empty() {
        if loads.is_empty() {
            return Err(
                "nothing in this workflow takes words or a picture: its sampler is fed by no text this can follow"
                    .to_string(),
            );
        }
        notes.push("no text in it reaches a sampler: it takes pictures, not words".to_string());
    }
    let checkpoints: Vec<String> = (graph.ids().into_iter())
        .filter_map(|id| {
            ["ckpt_name", "unet_name"]
                .into_iter()
                .find_map(|f| graph.input(id, f).and_then(Value::as_str))
        })
        .map(|name| shown(name, 60))
        .collect();
    if !checkpoints.is_empty() {
        notes.push(format!(
            "its model is kept as it was built for: {}",
            checkpoints.join(", ")
        ));
    }
    let mut out = top.clone();
    for (&(id, input), &name) in &put {
        if let Some(Value::Object(inputs)) = out.get_mut(id).and_then(|n| n.get_mut("inputs")) {
            inputs.insert(input.to_string(), Value::String(format!("${name}")));
        }
    }
    let bound = put.values().map(|n| n.to_string()).collect();
    Ok(Converted {
        text: write(&out),
        bound,
        notes,
    })
}

/// A workflow as the shipped ones are written: one node a line, by number.
fn write(graph: &Map<String, Value>) -> Vec<u8> {
    let mut ids: Vec<&String> = graph.keys().collect();
    ids.sort_by_key(|id| order(id));
    let lines: Vec<String> = ids
        .iter()
        .map(|id| {
            format!(
                "  {}: {}",
                Value::String((*id).clone()),
                serde_json::to_string(&graph[id.as_str()]).unwrap_or_default()
            )
        })
        .collect();
    format!("{{\n{}\n}}\n", lines.join(",\n")).into_bytes()
}

/// A readable start for a workflow's name, from the name of the file it
/// came in (or nothing): small letters, digits and dashes, at most 24.
pub fn stem(file: &str) -> String {
    let file = file.rsplit(['/', '\\']).next().unwrap_or("");
    let file = file
        .strip_suffix(".json")
        .or_else(|| file.strip_suffix(".JSON"))
        .unwrap_or(file);
    let mut out = String::new();
    for c in file.chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 24 {
            break;
        }
    }
    let out = out.trim_matches('-');
    if out.is_empty() {
        "workflow".to_string()
    } else {
        out.to_string()
    }
}

/// A workflow added to the copy of the kind beside a patch.
#[derive(Debug)]
pub struct Added {
    /// What `workflow` is set to.
    pub name: String,
    /// The workflow as written, and what it binds.
    pub converted: Converted,
    /// Whether the copy of the kind was made now.
    pub copied: bool,
}

/// A folder that is there and is a folder, not a link: `Ok(false)` when it
/// is not there.
fn real_dir(path: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}: {e}", path.display())),
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(format!(
            "{} is not a folder (it is a link, or a file): nothing is written through it",
            path.display()
        )),
    }
}

/// Copy a kind's folder: its files and folders, never a link, never a
/// hidden file or a cache.
fn copy_dir(from: &Path, to: &Path, depth: usize) -> Result<(), String> {
    let at = |e: std::io::Error, p: &Path| format!("{}: {e}", p.display());
    std::fs::create_dir(to).map_err(|e| at(e, to))?;
    let entries = std::fs::read_dir(from).map_err(|e| at(e, from))?;
    for entry in entries {
        let entry = entry.map_err(|e| at(e, from))?;
        let name = entry.file_name();
        let text = name.to_string_lossy();
        if text.starts_with('.') || text == "__pycache__" {
            continue;
        }
        let kind = entry.file_type().map_err(|e| at(e, &entry.path()))?;
        let target = to.join(&name);
        if kind.is_dir() && depth < 4 {
            copy_dir(&entry.path(), &target, depth + 1)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), &target).map_err(|e| at(e, &target))?;
        }
    }
    Ok(())
}

/// A name no other file has: the process and the time.
fn scratch_name(what: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!(".oj-{what}-{}-{nanos}", std::process::id())
}

/// Write `bytes` to `path` whole or not at all.
fn write_whole(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().unwrap_or(Path::new("."));
    let scratch = dir.join(scratch_name("workflow"));
    std::fs::write(&scratch, bytes)
        .and_then(|()| std::fs::rename(&scratch, path))
        .map_err(|e| {
            let _ = std::fs::remove_file(&scratch);
            format!("{}: {e}", path.display())
        })
}

/// Add the workflow in `bytes` to `kinds/picture.comfyui/workflows/` in
/// `project_kinds` (the `kinds` folder beside a patch), making that copy of
/// `shipped` (the shipped kind's folder) when it is not there. A copy that
/// is there is added to, and nothing in it is written over: the name is
/// the `stem` and the first 8 hex digits of the file's hash, so the same
/// file added twice is the same workflow, and a different file under that
/// name gets a number after it.
pub fn add(
    project_kinds: &Path,
    shipped: &Path,
    stem: &str,
    bytes: &[u8],
) -> Result<Added, String> {
    let converted = convert(bytes)?;
    let base = format!(
        "{}-{}",
        self::stem(stem),
        &crate::hash::hex(&crate::hash::of(bytes))[..8]
    );
    real_dir(project_kinds)?;
    let kind = project_kinds.join(KIND);
    let mut copied = false;
    if !real_dir(&kind)? {
        std::fs::create_dir_all(project_kinds)
            .map_err(|e| format!("{}: {e}", project_kinds.display()))?;
        // Made beside, then put in place whole: the engine watching the
        // kinds never sees half a kind.
        let parent = project_kinds.parent().unwrap_or(Path::new("."));
        let scratch = parent.join(scratch_name("kind"));
        let made = copy_dir(shipped, &scratch, 0).and_then(|()| {
            std::fs::rename(&scratch, &kind).map_err(|e| format!("{}: {e}", kind.display()))
        });
        if let Err(e) = made {
            let _ = std::fs::remove_dir_all(&scratch);
            // Another made it meanwhile: that one is added to.
            if !real_dir(&kind)? {
                return Err(e);
            }
        } else {
            copied = true;
        }
    }
    let workflows = kind.join("workflows");
    if !real_dir(&workflows)? {
        std::fs::create_dir(&workflows).map_err(|e| format!("{}: {e}", workflows.display()))?;
    }
    for n in 1..100 {
        let name = if n == 1 {
            base.clone()
        } else {
            format!("{base}-{n}")
        };
        let path: PathBuf = workflows.join(format!("{name}.json"));
        match std::fs::read(&path) {
            Ok(was) if was == converted.text => {
                return Ok(Added {
                    name,
                    converted,
                    copied,
                });
            }
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                write_whole(&path, &converted.text)?;
                return Ok(Added {
                    name,
                    converted,
                    copied,
                });
            }
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
    Err(format!(
        "{}: too many workflows named {base}",
        workflows.display()
    ))
}

/// The workflows in a kind's `workflows/` folder and the names each says,
/// for a page that shows only the inputs a workflow takes. A file that
/// cannot be read as one is left out.
pub fn workflows_of(kind_dir: &Path) -> BTreeMap<String, BTreeSet<String>> {
    let mut found = BTreeMap::new();
    let Ok(entries) = std::fs::read_dir(kind_dir.join("workflows")) else {
        return found;
    };
    for entry in entries.flatten() {
        let file = entry.file_name();
        let Some(name) = file.to_str().and_then(|f| f.strip_suffix(".json")) else {
            continue;
        };
        let plain = !name.is_empty()
            && !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
        let small = entry
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= MOST_BYTES as u64);
        if !plain || !small {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else {
            continue;
        };
        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
            let mut names = BTreeSet::new();
            places(&value, &mut names);
            found.insert(name.to_string(), names);
        }
    }
    found
}

#[cfg(test)]
mod tests;
