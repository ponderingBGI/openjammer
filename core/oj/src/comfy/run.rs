//! Runs one workflow on the person's ComfyUI: `oj __comfy <file>`, a worker
//! like any other, started in the folder of its kind.
//!
//! It hands ComfyUI the graph of the recipe with the node's inputs put in
//! their places, tells the engine how far the work is and what it looks like
//! so far, and brings back what the workflow made. A job that is stopped is
//! taken off ComfyUI's queue, or interrupted there, and no other job is
//! touched.

use super::server::{escaped, Ears, Said, Server};
use super::{RECIPE, WORKFLOW};
use serde_json::{json, Map, Value};
use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long one question may take. Work is not a question: it takes as long
/// as it takes.
const QUESTION: Duration = Duration::from_secs(60);
/// How long a file may be on its way, there or back.
const FILE: Duration = Duration::from_secs(600);
/// How long the questions that stop a job may take: the engine waits 3 s.
const STOPPING: Duration = Duration::from_millis(2400);
/// The longest reason, on one line the engine reads.
const REASON: usize = 3000;
/// The longest side of a picture shown while the work goes on.
const LOOK_SIDE: u32 = 1024;
/// How much of the way each part of a job is.
const SENT: f64 = 0.03;
const MADE: f64 = 0.97;

type Fallible<T> = Result<T, String>;

fn soon() -> Instant {
    Instant::now() + QUESTION
}

/// What runs now, for the one who stops it.
type Running = Arc<Mutex<Option<(Server, String)>>>;

/// The worker's whole life: jobs come in on standard input until it closes.
/// `found` is the file that says where the server is.
pub fn worker(found: &Path) -> i32 {
    let running: Running = Running::default();
    stop_when_told(running.clone());
    let recipe = match recipe() {
        Ok(recipe) => recipe,
        Err(why) => return fail(&why),
    };
    let mut from = std::io::stdin().lock();
    loop {
        let inputs = match request(&mut from) {
            Ok(Some(inputs)) => inputs,
            Ok(None) => return 0,
            Err(why) => return fail(&why),
        };
        let made = job(&recipe, &inputs, found, &running);
        if let Ok(mut now) = running.lock() {
            *now = None;
        }
        let made = made.and_then(|outs| give(&outs).map_err(|e| e.to_string()));
        if let Err(why) = made {
            return fail(&why);
        }
    }
}

fn say(line: &str) {
    let mut to = std::io::stdout().lock();
    // An engine that is gone ends this program by itself.
    let _ = to
        .write_all(line.as_bytes())
        .and_then(|()| to.write_all(b"\n"));
    let _ = to.flush();
}

fn fail(why: &str) -> i32 {
    let mut line = why.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.len() > REASON {
        let end = (0..=REASON)
            .rev()
            .find(|n| line.is_char_boundary(*n))
            .unwrap_or(0);
        line.truncate(end);
        line.push_str("...");
    }
    say(&format!("fail {line}"));
    1
}

/// Take a job off the server when the engine stops this program.
#[cfg(unix)]
fn stop_when_told(running: Running) {
    use signal_hook::{consts::SIGTERM, iterator::Signals};
    let Ok(mut signals) = Signals::new([SIGTERM]) else {
        return;
    };
    std::thread::spawn(move || {
        if signals.forever().next().is_some() {
            let now = running.lock().map(|now| now.clone()).unwrap_or_default();
            if let Some((server, id)) = now {
                cancel(&server, &id, Instant::now() + STOPPING);
            }
            std::process::exit(0);
        }
    });
}

/// Elsewhere a program is ended without being told: ComfyUI finishes what it
/// began, and its result is for nobody.
#[cfg(not(unix))]
fn stop_when_told(_: Running) {}

/// Take one job off the server. `/interrupt` is never sent on its own: an
/// older server stops whatever runs then, which may be the person's own.
fn cancel(server: &Server, id: &str, until: Instant) {
    let empty = Some(("application/json", &b"{}"[..]));
    let one = server.ask("POST", &format!("/api/jobs/{id}/cancel"), empty, until);
    if !matches!(one, Ok((200, _))) {
        let body = json!({ "delete": [id] }).to_string();
        let body = Some(("application/json", body.as_bytes()));
        let _ = server.ask("POST", "/queue", body, until);
    }
}

/// One input of a job, as the engine sends it.
struct Item {
    port: String,
    bytes: Vec<u8>,
}

/// Read one request, or nothing once the engine has no more.
fn request(from: &mut impl BufRead) -> Fallible<Option<Vec<Item>>> {
    let cut = |e: std::io::Error| format!("the engine's request was cut short ({e})");
    let mut line = String::new();
    if from.read_line(&mut line).map_err(cut)? == 0 {
        return Ok(None);
    }
    if line.trim() != "run" {
        return Err("the engine sent something that is not a request".into());
    }
    let mut items = Vec::new();
    loop {
        line.clear();
        from.read_line(&mut line).map_err(cut)?;
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["end"] => return Ok(Some(items)),
            ["in", port, _, size] => {
                let size: usize = size.parse().map_err(|_| "a size that is none")?;
                if size > oj_core::abi::MAX_BLOB {
                    return Err("an input is too large".into());
                }
                let mut bytes = vec![0; size + 1];
                from.read_exact(&mut bytes).map_err(cut)?;
                bytes.pop();
                items.push(Item {
                    port: port.to_string(),
                    bytes,
                });
            }
            _ => return Err("the engine sent something that is not an input".into()),
        }
    }
}

fn recipe() -> Fallible<Value> {
    let bytes = std::fs::read(RECIPE).map_err(|e| format!("{RECIPE}: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{RECIPE}: {e}"))
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn word<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// One output of a job: its port, its type and its bytes.
type Made = (String, &'static str, Vec<u8>);

fn give(outs: &[Made]) -> std::io::Result<()> {
    let mut to = std::io::stdout().lock();
    for (port, kind, bytes) in outs {
        writeln!(to, "out {port} {kind} {}", bytes.len())?;
        to.write_all(bytes)?;
        to.write_all(b"\n")?;
    }
    to.write_all(b"done\n")?;
    to.flush()
}

fn job(recipe: &Value, inputs: &[Item], found: &Path, running: &Running) -> Fallible<Vec<Made>> {
    say("progress 0.01 sending");
    let server = find(found)?;
    let (graph, workflow) = filled(recipe, inputs, &|bytes, ending| {
        server.upload(bytes, ending, Instant::now() + FILE)
    })?;
    let id = made_up_id();
    // Listened to from before the job is there, so that nothing is missed.
    // A server that cannot be heard still does the work.
    let ears = server.listen(&id, soon()).ok();
    let ends: Vec<&str> = list(recipe, "outs")
        .iter()
        .map(|o| word(o, "node"))
        .collect();
    let saves: Vec<&str> = list(recipe, "outs")
        .iter()
        .map(|o| word(o, "saves"))
        .collect();
    let targets: std::collections::BTreeSet<&str> = ends.into_iter().chain(saves).collect();
    let mut more = json!({ "preview_method": "auto" });
    if let Some(workflow) = workflow {
        // What it saves opens in ComfyUI as the workflow that made it.
        more["extra_pnginfo"] = json!({ "workflow": workflow });
    }
    let body = json!({
        "prompt": graph, "prompt_id": id, "client_id": id, "extra_data": more,
        "partial_execution_targets": targets,
    });
    if let Ok(mut now) = running.lock() {
        *now = Some((server.clone(), id.clone()));
    }
    let sent = body.to_string();
    let sent = Some(("application/json", sent.as_bytes()));
    let (status, reply) = server.ask("POST", "/prompt", sent, soon())?;
    let reply: Value = serde_json::from_slice(&reply).unwrap_or_default();
    if status != 200 {
        return Err(refusal(&reply, &graph));
    }
    // An older server names the job itself.
    let id = match word(&reply, "prompt_id") {
        "" => id,
        named => named.to_string(),
    };
    if let Ok(mut now) = running.lock() {
        *now = Some((server.clone(), id.clone()));
    }
    let past = follow(&server, &id, ears, &graph)?;
    say(&format!("progress {MADE} fetching"));
    collect(&server, recipe, past.get("outputs").unwrap_or(&Value::Null))
}

/// The server found last, or another that answers now.
fn find(found: &Path) -> Fallible<Server> {
    let known = std::fs::read_to_string(found).unwrap_or_default();
    let mut tried = Vec::new();
    let known = known
        .lines()
        .next()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let all = known
        .map(String::from)
        .into_iter()
        .chain(super::server::USUAL.map(String::from));
    for address in all {
        if tried.contains(&address) {
            continue;
        }
        let server = Server::at(&address)?;
        if server
            .ask("GET", "/queue", None, soon())
            .is_ok_and(|(status, _)| status == 200)
        {
            return Ok(server);
        }
        tried.push(address);
        // A server the person named is the only one.
        if known.is_some_and(|k| !super::server::USUAL.contains(&k)) {
            break;
        }
    }
    Err(format!(
        "ComfyUI is not running at {}: start it and press Make again",
        tried.join(" or ")
    ))
}

/// An id no other job has, as a UUID.
fn made_up_id() -> String {
    static MADE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let count = MADE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let seed = format!(
        "{} {} {count}",
        now.unwrap_or_default().as_nanos(),
        std::process::id()
    );
    let hex = crate::hash::hex(&crate::hash::of(seed.as_bytes()));
    format!(
        "{}-{}-4{}-a{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
}

/// A number that `seed` and `take` give, always the same one.
fn mixed(seed: &str, take: u64) -> u64 {
    let hash = crate::hash::of(format!("{seed} {take}").as_bytes());
    hash[..8]
        .iter()
        .fold(0, |n, byte| (n << 8) | u64::from(*byte))
}

/// Hands the server a file, and gives the name a node loads it by.
type Upload<'a> = &'a dyn Fn(&[u8], &str) -> Fallible<String>;

/// The recipe's graph with the job's inputs in it, and the saved workflow
/// with the same ones, when it is there to be read.
fn filled(recipe: &Value, inputs: &[Item], upload: Upload) -> Fallible<(Value, Option<Value>)> {
    let mut graph = recipe
        .get("graph")
        .cloned()
        .ok_or("the recipe has no graph")?;
    let saved = std::fs::read(WORKFLOW).ok();
    let mut workflow: Option<Value> = saved.and_then(|b| serde_json::from_slice(&b).ok());
    let given = |port: &str| {
        inputs
            .iter()
            .find(|i| i.port == port)
            .map(|i| i.bytes.as_slice())
    };
    let mut empty = Vec::new();
    for input in list(recipe, "ins") {
        let port = word(input, "port");
        let Some(bytes) = given(port) else { continue };
        let start = input.get("start").unwrap_or(&Value::Null);
        let places = list(input, "places");
        let data = word(input, "data");
        // A picture of no size is none, such as one not made yet.
        let none =
            data == "picture" && oj_core::abi::picture_size(bytes).is_some_and(|(w, h)| w * h == 0);
        let value = match data {
            "picture" | "sound" | "video" | "file" if bytes.is_empty() || none => {
                if start == "" {
                    empty.extend(places.iter().filter_map(|p| p.get(0)?.as_str()));
                }
                continue;
            }
            "picture" => {
                let (w, h) = oj_core::abi::picture_size(bytes)
                    .ok_or_else(|| format!("what came into '{port}' is not a picture"))?;
                let png = crate::png::encode(w, h, &bytes[oj_core::abi::PICTURE_HEAD..]);
                json!(upload(&png, "png")?)
            }
            "sound" | "video" | "file" => json!(upload(bytes, ending(bytes))?),
            data => match plain(data, start, &String::from_utf8_lossy(bytes)) {
                Some(value) => value,
                None => continue,
            },
        };
        for place in places {
            if let Some(slot) = slot(&mut graph, place) {
                *slot = value.clone();
            }
            count_choice(&mut graph, place);
        }
        let written = workflow
            .as_mut()
            .and_then(|w| written(w, input.get("pen")?));
        match written {
            Some(slot) => *slot = value,
            // One value that cannot be written makes the workflow another
            // than the one that ran: ComfyUI then shows the graph itself.
            None => workflow = None,
        }
    }
    let take =
        given(oj_comfy::face::TAKE).and_then(|b| std::str::from_utf8(b).ok()?.parse::<f64>().ok());
    let take = take.map_or(1, |t| t.round() as u64);
    if take > 1 {
        workflow = None;
        for seed in list(recipe, "seeds") {
            let (Some(place), Some(most)) = (seed.get(0), seed.get(1).and_then(Value::as_u64))
            else {
                continue;
            };
            if let Some(slot) = slot(&mut graph, place) {
                // The page of ComfyUI reads numbers exactly up to 2^53.
                let most = most.min((1 << 53) - 1);
                *slot = json!(mixed(&slot.to_string(), take) % (most + 1));
            }
        }
    }
    for (at, place) in list(recipe, "dynamic").iter().enumerate() {
        if let Some(slot) = slot(&mut graph, place) {
            if let Some(text) = slot.as_str() {
                // The same take takes the same ones.
                let mut turn = 0;
                *slot = json!(chosen(text, &mut |n| {
                    turn += 1;
                    (mixed(&format!("{at} {turn}"), take) % n as u64) as usize
                }));
            }
        }
    }
    drop_empty(&mut graph, &empty);
    Ok((graph, workflow))
}

/// A node whose choices its maker typed says beside the choice which one it
/// is, by number. ComfyUI's page does the counting.
fn count_choice(graph: &mut Value, place: &Value) {
    let node = place
        .get(0)
        .and_then(Value::as_str)
        .and_then(|id| graph.get_mut(id));
    let Some(inputs) = node.and_then(|n| n.get_mut("inputs")?.as_object_mut()) else {
        return;
    };
    let choices = oj_comfy::graph::own_choices(inputs);
    let at = choices
        .iter()
        .position(|c| inputs.get("choice").is_some_and(|now| now == c));
    if let Some(at) = at.filter(|_| inputs.contains_key("index")) {
        inputs.insert("index".into(), json!(at));
    }
}

/// Where the saved workflow holds a value: `[<node>, <key>]`, a place in
/// that node's list of values.
fn written<'a>(workflow: &'a mut Value, pen: &Value) -> Option<&'a mut Value> {
    let nodes = workflow.get_mut("nodes")?.as_array_mut()?;
    let id = pen.get(0)?;
    let node = nodes.iter_mut().find(|n| n.get("id") == Some(id))?;
    let key = pen.get(1)?.as_str()?;
    node.get_mut("widgets_values")?
        .pointer_mut(&format!("/{key}"))
}

/// Take out the nodes that would load a file nobody gave, and what was wired
/// to them: an extra the workflow does without, or else ComfyUI says what it
/// needs.
fn drop_empty(graph: &mut Value, empty: &[&str]) {
    let Some(nodes) = graph.as_object_mut() else {
        return;
    };
    nodes.retain(|id, _| !empty.contains(&id.as_str()));
    let gone = |v: &Value| oj_comfy::graph::link_of(v).is_some_and(|(id, _)| empty.contains(&id));
    for node in nodes.values_mut() {
        if let Some(inputs) = node.get_mut("inputs").and_then(Value::as_object_mut) {
            inputs.retain(|_, value| !gone(value));
        }
    }
}

fn slot<'a>(graph: &'a mut Value, place: &Value) -> Option<&'a mut Value> {
    let node = graph.get_mut(place.get(0)?.as_str()?)?;
    node.get_mut("inputs")?.get_mut(place.get(1)?.as_str()?)
}

/// A value for a widget, or nothing when it is still what the workflow was
/// saved with: that one is exact, and a port's number is not.
fn plain(data: &str, start: &Value, text: &str) -> Option<Value> {
    let number = || text.parse::<f32>().ok().filter(|n| n.is_finite());
    let value = match data {
        "whole" => json!(number()?.round() as i64),
        "switch" => json!(number()? >= 0.5),
        // By its shortest text, so that 0.1 is 0.1.
        "number" => json!(number()?.to_string().parse::<f64>().ok()?),
        _ => json!(text),
    };
    let same = match (start.as_f64(), value.as_f64()) {
        (Some(a), Some(b)) => a as f32 == b as f32,
        _ => *start == value,
    };
    (!same).then_some(value)
}

/// The usual ending of a file, by how it starts: ComfyUI goes by the name.
fn ending(bytes: &[u8]) -> &'static str {
    let at = |from: usize, mark: &[u8]| bytes.get(from..from + mark.len()) == Some(mark);
    match () {
        _ if at(0, b"RIFF") && at(8, b"WAVE") => "wav",
        _ if at(0, b"fLaC") => "flac",
        _ if at(0, b"OggS") => "ogg",
        _ if at(0, b"ID3") || at(0, &[0xff, 0xfb]) => "mp3",
        _ if at(4, b"ftypqt") => "mov",
        _ if at(4, b"ftyp") => "mp4",
        _ if at(0, &[0x1a, 0x45, 0xdf, 0xa3]) => "webm",
        _ if at(0, b"glTF") => "glb",
        _ => "bin",
    }
}

/// A prompt as ComfyUI's page sends it: without its comments, and with one
/// of each `{one|other}`. `pick` says which of how many.
fn chosen(text: &str, pick: &mut dyn FnMut(usize) -> usize) -> String {
    let text = without_comments(text);
    let mut rest = text.chars().peekable();
    let mut out = String::new();
    choose(&mut rest, &mut out, pick, 0);
    out
}

type Letters<'a> = std::iter::Peekable<std::str::Chars<'a>>;

/// Read up to the end, or inside `{` up to its `}`, which gives the parts
/// between its bars.
fn choose(
    rest: &mut Letters,
    out: &mut String,
    pick: &mut dyn FnMut(usize) -> usize,
    depth: usize,
) {
    let mut parts = vec![String::new()];
    while let Some(c) = rest.next() {
        let part = parts.last_mut().expect("there is always one part");
        match c {
            '\\' if rest.peek().is_some_and(|c| matches!(c, '{' | '}' | '|')) => {
                part.extend(rest.next());
            }
            // So deep in each other they are letters like any other.
            '{' if depth < 32 => choose(rest, part, pick, depth + 1),
            '|' if depth > 0 => parts.push(String::new()),
            '}' if depth > 0 => break,
            c => part.push(c),
        }
    }
    let at = match parts.len() {
        1 => 0,
        n => pick(n).min(n - 1),
    };
    out.push_str(&parts[at]);
}

fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('/') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = match () {
            _ if rest.starts_with("//") => Some(rest.find('\n').unwrap_or(rest.len())),
            _ if rest.starts_with("/*") => rest[2..].find("*/").map(|n| n + 4),
            _ => None,
        };
        match end {
            Some(end) => rest = &rest[end..],
            None => {
                out.push('/');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// Why the server did not take a workflow, in a sentence for the person.
fn refusal(reply: &Value, graph: &Value) -> String {
    let mut why = Vec::new();
    let nodes = reply.get("node_errors").and_then(Value::as_object);
    for (id, node) in nodes.into_iter().flatten() {
        let title = graph
            .pointer(&format!("/{id}/_meta/title"))
            .and_then(Value::as_str);
        let title = title.unwrap_or(word(node, "class_type"));
        for error in list(node, "errors") {
            let (message, details) = (word(error, "message"), word(error, "details"));
            why.push(format!("{title}: {message} {details}").trim().to_string());
        }
    }
    if why.is_empty() {
        let error = reply.get("error");
        let message = error.map_or("", |e| e.as_str().unwrap_or(word(e, "message")));
        why.push(match message {
            "" => "it said nothing more".to_string(),
            message => format!("{message} {}", error.map_or("", |e| word(e, "details"))),
        });
    }
    format!("ComfyUI did not take the workflow. {}", why.join("; "))
}

/// How far the work is: nodes that are done of all there are, with one that
/// takes steps counted for more, as that is where the time goes.
struct Way {
    weights: std::collections::HashMap<String, f64>,
    all: f64,
    done: f64,
    now: Option<String>,
    said: f64,
}

impl Way {
    fn new(graph: &Value) -> Way {
        let empty = Map::new();
        let weight = |node: &Value| {
            let class = word(node, "class_type");
            let slow = ["Sampler", "Decode", "Video", "Loader"].iter();
            let at = slow
                .zip([12.0, 2.0, 3.0, 2.0])
                .find(|(part, _)| class.contains(*part));
            at.map_or(0.3, |(_, weight)| weight)
        };
        let nodes = graph.as_object().unwrap_or(&empty);
        let weights: std::collections::HashMap<_, _> = nodes
            .iter()
            .map(|(id, node)| (id.clone(), weight(node)))
            .collect();
        Way {
            all: weights.values().sum::<f64>().max(0.1),
            weights,
            done: 0.0,
            now: None,
            said: 0.0,
        }
    }

    /// A node is done, or was kept from the last time.
    fn finish(&mut self, id: &str) {
        self.done += self.weights.remove(id).unwrap_or(0.0);
    }

    fn start(&mut self, id: &str) {
        if self.now.as_deref() != Some(id) {
            if let Some(before) = self.now.replace(id.to_string()) {
                self.finish(&before);
            }
        }
        self.tell(0.0);
    }

    /// Say it, never going back.
    fn tell(&mut self, part: f64) {
        let now = self
            .now
            .as_ref()
            .and_then(|id| self.weights.get(id))
            .unwrap_or(&0.0);
        let way = ((self.done + now * part) / self.all).clamp(0.0, 1.0);
        let amount = SENT + (MADE - SENT) * way;
        if amount >= self.said + 0.002 {
            self.said = amount;
            say(&format!("progress {amount:.3} making"));
        }
    }
}

/// Wait for a job to end, saying how it goes, and give what the server
/// remembers of it.
fn follow(server: &Server, id: &str, mut ears: Option<Ears>, graph: &Value) -> Fallible<Value> {
    let mut way = Way::new(graph);
    let mut look = Instant::now();
    let mut ended = false;
    let mut lost = 0;
    say(&format!("progress {SENT} queued"));
    loop {
        match &mut ears {
            Some(listening) if !ended => {
                match listening.hear(Instant::now() + Duration::from_millis(500)) {
                    Ok(Said::News(news)) => {
                        ended = told(&news, id, &mut way);
                        if !ended && look.elapsed() < Duration::from_secs(5) {
                            continue;
                        }
                    }
                    Ok(Said::Look(file)) => {
                        show(&file);
                        continue;
                    }
                    Ok(Said::Nothing) if look.elapsed() < Duration::from_secs(5) => continue,
                    Ok(Said::Nothing) => {}
                    Err(_) => ears = None,
                }
            }
            _ => std::thread::sleep(Duration::from_millis(if ended { 50 } else { 500 })),
        }
        // The server's own list is asked now and then too: what it says
        // while it works may be missed.
        look = Instant::now();
        let past = match server.json(&format!("/history/{id}"), soon()) {
            Ok(past) => past,
            Err(why) => {
                lost += 1;
                if lost > 5 {
                    return Err(format!("{why}, so what became of the job is not known"));
                }
                continue;
            }
        };
        if let Some(past) = past.get(id) {
            return finished(past);
        }
        let queue = server.json("/queue", soon()).unwrap_or_default();
        let there = ["queue_running", "queue_pending"]
            .iter()
            .flat_map(|key| list(&queue, key))
            .any(|job| job.get(1).and_then(Value::as_str) == Some(id));
        lost = if there { 0 } else { lost + 1 };
        if lost > 5 {
            return Err(
                "ComfyUI no longer has the job: it was cleared there, or ComfyUI started again"
                    .into(),
            );
        }
    }
}

/// Hear one piece of news. Whether it says that the job has ended.
fn told(news: &Value, id: &str, way: &mut Way) -> bool {
    let data = news.get("data").unwrap_or(&Value::Null);
    if word(data, "prompt_id") != id {
        return false;
    }
    let part = |data: &Value| {
        let number = |key: &str| data.get(key).and_then(Value::as_f64);
        Some(number("value")? / number("max").filter(|n| *n > 0.0)?)
    };
    match word(news, "type") {
        "execution_cached" => {
            for node in list(data, "nodes").iter().filter_map(Value::as_str) {
                way.finish(node);
            }
            way.tell(0.0);
        }
        "executing" => match data.get("node").and_then(Value::as_str) {
            Some(node) => way.start(node),
            None => return true,
        },
        "progress" => way.tell(part(data).unwrap_or(0.0)),
        "execution_success" | "execution_error" | "execution_interrupted" => return true,
        _ => {}
    }
    false
}

/// Show a picture of the work so far.
fn show(file: &[u8]) {
    let Ok(read) = crate::picture_file::read(file) else {
        return;
    };
    if read.width > LOOK_SIDE || read.height > LOOK_SIDE {
        return;
    }
    let mut to = std::io::stdout().lock();
    let _ = writeln!(to, "preview picture {}", read.picture.len())
        .and_then(|()| to.write_all(&read.picture))
        .and_then(|()| to.write_all(b"\n"))
        .and_then(|()| to.flush());
}

/// What the server remembers of a job, or why it failed.
fn finished(past: &Value) -> Fallible<Value> {
    let status = past.get("status").unwrap_or(&Value::Null);
    for message in list(status, "messages") {
        let data = message.get(1).unwrap_or(&Value::Null);
        match message.get(0).and_then(Value::as_str) {
            Some("execution_error") => {
                // The first line says it; what follows is for a programmer.
                let why = word(data, "exception_message")
                    .trim()
                    .lines()
                    .next()
                    .unwrap_or("");
                return Err(format!("{}: {why}", word(data, "node_type")));
            }
            Some("execution_interrupted") => return Err("it was stopped in ComfyUI".into()),
            _ => {}
        }
    }
    match word(status, "status_str") {
        "error" => Err("ComfyUI failed and did not say why".into()),
        _ => Ok(past.clone()),
    }
}

/// Fetch what each output of the node is.
fn collect(server: &Server, recipe: &Value, outputs: &Value) -> Fallible<Vec<Made>> {
    let mut made = Vec::new();
    for out in list(recipe, "outs") {
        let (port, node) = (word(out, "port"), word(out, "node"));
        let gave = outputs.get(node).unwrap_or(&Value::Null);
        let data = word(out, "data");
        if data == "text" {
            made.push((port.to_string(), "text", texts(gave).into_bytes()));
            continue;
        }
        let file =
            file_of(gave).ok_or_else(|| format!("the workflow made nothing for '{port}'"))?;
        let path = format!(
            "/view?filename={}&subfolder={}&type={}",
            escaped(word(file, "filename")),
            escaped(word(file, "subfolder")),
            escaped(word(file, "type"))
        );
        let bytes = server.get(&path, Instant::now() + FILE)?;
        let (kind, bytes) = match data {
            "picture" => ("picture", crate::picture_file::read(&bytes)?.picture),
            "sound" => ("bytes", wav(bytes)?),
            "video" => ("video.file", bytes),
            _ => ("comfy.file", bytes),
        };
        made.push((port.to_string(), kind, bytes));
    }
    Ok(made)
}

/// The first file a node gave. Packs keep them under names of their own
/// (`images`, `audio`, `gifs`), all with a `filename`.
fn file_of(gave: &Value) -> Option<&Value> {
    let lists = gave.as_object()?.values().filter_map(Value::as_array);
    lists
        .flatten()
        .find(|file| file.get("filename").is_some_and(Value::is_string))
}

/// Every text a node gave, one under the other.
fn texts(gave: &Value) -> String {
    let lists = gave
        .as_object()
        .into_iter()
        .flat_map(Map::values)
        .filter_map(Value::as_array);
    let texts: Vec<&str> = lists.flatten().filter_map(Value::as_str).collect();
    texts.join("\n")
}

/// A sound as the WAV file every kind that plays one reads. ComfyUI saves
/// FLAC.
fn wav(bytes: Vec<u8>) -> Fallible<Vec<u8>> {
    if !bytes.starts_with(b"fLaC") {
        return Ok(bytes);
    }
    let bad = |e: claxon::Error| format!("the sound ComfyUI made could not be read ({e})");
    let mut flac = claxon::FlacReader::new(bytes.as_slice()).map_err(bad)?;
    let info = flac.streaminfo();
    let loudest = (1i64 << (info.bits_per_sample.clamp(1, 32) - 1)) as f32;
    let samples: Result<Vec<f32>, _> = flac
        .samples()
        .map(|s| s.map(|s| s as f32 / loudest))
        .collect();
    let channels = u16::try_from(info.channels).map_err(|_| "a sound of too many channels")?;
    crate::wav::bytes(&samples.map_err(bad)?, channels, info.sample_rate).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prompt_loses_its_comments_and_takes_one_of_each_choice() {
        let last = |text: &str| chosen(text, &mut |n| n - 1);
        assert_eq!(
            last("a {red|{light |dark }blue} fox // not this\nruns"),
            "a dark blue fox \nruns"
        );
        assert_eq!(last("1/2 /* gone */of \\{it\\} http:"), "1/2 of {it} http:");
        assert_eq!(chosen("{a|b|c}", &mut |_| 0), "a");
        assert_eq!(last("{open"), "open");
    }

    #[test]
    fn a_value_that_was_not_touched_stays_as_exact_as_it_was_saved() {
        assert_eq!(plain("number", &json!(0.30000000000000004), "0.3"), None);
        assert_eq!(plain("number", &json!(1), "0.1"), Some(json!(0.1)));
        assert_eq!(plain("whole", &json!(20), "24.6"), Some(json!(25)));
        assert_eq!(plain("switch", &json!(false), "1"), Some(json!(true)));
        assert_eq!(plain("switch", &json!(true), "1"), None);
        assert_eq!(plain("text", &json!("a"), "b"), Some(json!("b")));
    }

    fn recipe() -> Value {
        json!({
            "ins": [
                { "port": "prompt", "data": "text", "start": "fox", "places": [["1", "text"]] },
                { "port": "picture", "data": "picture", "start": "", "places": [["2", "image"]] },
            ],
            "seeds": [[["3", "seed"], 100]],
            "dynamic": [["1", "text"]],
            "graph": {
                "1": { "class_type": "Words", "inputs": { "text": "fox" } },
                "2": { "class_type": "LoadImage", "inputs": { "image": "" } },
                "3": { "class_type": "Sampler", "inputs": { "seed": 7, "image": ["2", 0], "text": ["1", 0] } },
            },
        })
    }

    fn item(port: &str, bytes: &[u8]) -> Item {
        Item {
            port: port.into(),
            bytes: bytes.into(),
        }
    }

    #[test]
    fn inputs_go_to_their_places_and_an_empty_loader_goes() {
        let none = |_: &[u8], _: &str| Err("nothing is sent".to_string());
        let inputs = [
            item("prompt", b"a hen"),
            item("picture", b""),
            item("take", b"1"),
        ];
        let (graph, _) = filled(&recipe(), &inputs, &none).unwrap();
        assert_eq!(graph["1"]["inputs"]["text"], "a hen");
        assert_eq!(graph["2"], Value::Null);
        assert_eq!(graph["3"]["inputs"], json!({ "seed": 7, "text": ["1", 0] }));
        let sent = |_: &[u8], ending: &str| Ok(format!("sent.{ending}"));
        let picture = crate::png::picture(1, 1, &[1, 2, 3, 255]);
        let again = [item("picture", &picture), item("take", b"2")];
        let (graph, _) = filled(&recipe(), &again, &sent).unwrap();
        assert_eq!(graph["2"]["inputs"]["image"], "sent.png");
        let seed = graph["3"]["inputs"]["seed"].as_u64().unwrap();
        assert!(seed <= 100 && seed != 7);
        assert_eq!(
            filled(&recipe(), &again, &sent).unwrap().0["3"]["inputs"]["seed"],
            seed
        );
    }

    #[test]
    fn a_refusal_names_the_node_as_the_person_does() {
        let graph = json!({ "4": { "_meta": { "title": "My model" } } });
        let reply = json!({ "error": { "message": "no" }, "node_errors": { "4": {
            "class_type": "Model", "errors": [{ "message": "Value not in list", "details": "ckpt" }],
        } } });
        let said = refusal(&reply, &graph);
        assert_eq!(
            said,
            "ComfyUI did not take the workflow. My model: Value not in list ckpt"
        );
    }

    #[test]
    fn an_id_is_a_uuid_and_new_each_time() {
        let (a, b) = (made_up_id(), made_up_id());
        assert_ne!(a, b);
        let parts: Vec<usize> = a.split('-').map(str::len).collect();
        assert_eq!(parts, [8, 4, 4, 4, 12]);
    }
}
