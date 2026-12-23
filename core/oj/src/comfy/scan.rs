//! Keeps the kinds in step with the workflows a ComfyUI holds.
//!
//! Three things in ComfyUI are workflows somebody can use: the ones the
//! person saved, the subgraphs they published, and the blueprints that come
//! with ComfyUI and with node packs. Of the last only those are taken that
//! can run now: there are a hundred, and most want a model nobody has here.
//!
//! What a person changes there and saves is a changed kind here a moment
//! later. A kind's folder holds only what a run depends on, so that its
//! results are kept when nothing of that changed: a node moved about, a
//! model added. What does change so is on the [`Shelf`].

use super::server::{addresses, escaped, Server, FOUND};
use super::{PREFIX, RECIPE, WORKFLOW};
use oj_comfy::{face, graph};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The folder in the index for what is no kind, and the file of the shelf.
const ASIDE: &str = "shelf";
const SHELF: &str = "shelf.json";
/// The file that names this index, which a kept copy of a kind says too.
const HOME: &str = "home";

/// How long the server may take over a question. The description of all its
/// nodes takes seconds where there are many packs.
const PATIENCE: Duration = Duration::from_secs(60);
/// The largest workflow, and the most of them.
const MOST_BYTES: usize = 32 << 20;
const MOST: usize = 2000;

/// What is known of a workflow beside its kind, as the server is now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Shelved {
    /// Its name in ComfyUI.
    pub title: String,
    /// The file it is in there, for one the person saved.
    pub file: Option<String>,
    /// The nodes and models it needs that the server lacks.
    pub missing: Vec<String>,
    /// Its sockets, as [`oj_comfy::face::sockets`] says them.
    pub sockets: Value,
    /// The words the server has for each choice, by port.
    pub choices: BTreeMap<String, Vec<String>>,
}

/// Every workflow of the server that is a kind.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Shelf {
    /// Where the server was.
    pub address: String,
    /// The kinds, by id.
    pub kinds: BTreeMap<String, Shelved>,
}

impl Shelf {
    /// The shelf kept in `index`, empty when there is none.
    pub fn read(index: &Path) -> Shelf {
        let bytes = std::fs::read(index.join(ASIDE).join(SHELF)).unwrap_or_default();
        let value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        let word = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(String::from);
        let words = |v: Option<&Value>| -> Vec<String> {
            let all = v.and_then(Value::as_array).into_iter().flatten();
            all.filter_map(Value::as_str).map(String::from).collect()
        };
        let kinds = value
            .get("kinds")
            .and_then(Value::as_object)
            .into_iter()
            .flatten();
        let kinds = kinds.map(|(id, on)| {
            let choices = on
                .get("choices")
                .and_then(Value::as_object)
                .into_iter()
                .flatten();
            let shelved = Shelved {
                title: word(on, "title").unwrap_or_default(),
                file: word(on, "file"),
                sockets: on.get("sockets").cloned().unwrap_or_default(),
                missing: words(on.get("missing")),
                choices: choices
                    .map(|(port, all)| (port.clone(), words(Some(all))))
                    .collect(),
            };
            (id.clone(), shelved)
        });
        Shelf {
            address: word(&value, "address").unwrap_or_default(),
            kinds: kinds.collect(),
        }
    }

    fn json(&self) -> Value {
        let kinds = self.kinds.iter().map(|(id, on)| {
            let said = json!({
                "title": on.title, "file": on.file, "missing": on.missing,
                "sockets": on.sockets, "choices": on.choices,
            });
            (id.clone(), said)
        });
        json!({ "address": self.address, "kinds": Value::Object(kinds.collect()) })
    }
}

/// The name of an index, which it gives itself once.
pub fn home(index: &Path) -> Option<String> {
    let name = std::fs::read_to_string(index.join(ASIDE).join(HOME)).ok()?;
    Some(name.trim().to_string()).filter(|name| !name.is_empty())
}

/// A workflow on the server, before it is read.
struct Source {
    /// What ComfyUI calls it.
    title: String,
    /// Where it is there: `workflows/<file>`, or a blueprint's id.
    from: String,
    /// Whether the person made it.
    own: bool,
    text: Vec<u8>,
}

/// Looks at a server again and again, and reads only what changed.
pub struct Scanner {
    index: PathBuf,
    /// The server that answered last.
    server: Option<Server>,
    /// What it had then, as it said it.
    listed: Vec<Value>,
    shelf: Shelf,
}

impl Scanner {
    /// One that keeps its kinds in `index`.
    pub fn new(index: PathBuf) -> Scanner {
        let shelf = Shelf::read(&index);
        Scanner {
            index,
            server: None,
            listed: Vec::new(),
            shelf,
        }
    }

    /// Where ComfyUI is, once it answered.
    pub fn server(&self) -> Option<&Server> {
        self.server.as_ref()
    }

    /// Look once: find the server, and take what changed there since the
    /// last look. An error when there is no ComfyUI to be found, or it
    /// cannot be read; the kinds are left as they are then.
    pub fn look(&mut self) -> Result<&Shelf, String> {
        let until = Instant::now() + PATIENCE;
        let server = match self.server.take() {
            Some(server) if is_there(&server) => server,
            _ => {
                self.listed.clear();
                find()?
            }
        };
        let mut listed = Vec::new();
        for folder in ["workflows", "subgraphs"] {
            let path = format!("/userdata?dir={folder}&recurse=true&full_info=true");
            // One who saved nothing has no such folder.
            let files = match server.ask("GET", &path, None, until)? {
                (200, body) => serde_json::from_slice(&body).unwrap_or_default(),
                _ => Value::Null,
            };
            listed.push(files);
        }
        if listed != self.listed {
            self.take(&server, &listed, until)?;
            self.listed = listed;
        }
        self.server = Some(server);
        Ok(&self.shelf)
    }

    fn take(&mut self, server: &Server, listed: &[Value], until: Instant) -> Result<(), String> {
        let aside = self.index.join(ASIDE);
        std::fs::create_dir_all(&aside).map_err(|e| format!("{}: {e}", aside.display()))?;
        if home(&self.index).is_none() {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
            let seed = format!("{:?} {}", now.unwrap_or_default(), std::process::id());
            let name = &crate::hash::hex(&crate::hash::of(seed.as_bytes()))[..24];
            write(&aside.join(HOME), name.as_bytes())?;
        }
        let home = home(&self.index).unwrap_or_default();
        let classes = server.json("/object_info", until)?;
        let classes = classes
            .as_object()
            .ok_or("ComfyUI did not say what nodes it has")?;
        let mut shelf = Shelf {
            address: server.to_string(),
            kinds: BTreeMap::new(),
        };
        for source in sources(server, listed, until)? {
            let Ok(workflow) = serde_json::from_slice::<Value>(&source.text) else {
                continue;
            };
            let closed = face::closed(&workflow).unwrap_or(workflow);
            let Ok(graph) = graph::read(&closed, classes) else {
                continue;
            };
            let face = face::face(&closed, &graph, classes);
            if face.outs.is_empty() || !source.own && !face.missing.is_empty() {
                continue;
            }
            let id = kind_id(&source.title, &source.from, &shelf);
            let mut recipe = face::recipe(&source.title, &closed, &graph, &face, classes);
            recipe["home"] = json!(home);
            let manifest = face::manifest(&id, &face);
            // One the core cannot read is left out, and the others are not.
            if oj_core::parse_kind(&manifest).is_err() {
                continue;
            }
            self.keep(&id, &manifest, &recipe, &closed)?;
            let shelved = Shelved {
                file: source.own.then_some(source.from),
                title: source.title,
                missing: face.missing.iter().cloned().collect(),
                sockets: face::sockets(&recipe),
                choices: face::offered(&graph, &face, classes),
            };
            shelf.kinds.insert(id, shelved);
        }
        self.clear(&shelf);
        write(&aside.join(FOUND), format!("{server}\n").as_bytes())?;
        if shelf != self.shelf || !aside.join(SHELF).exists() {
            write(&aside.join(SHELF), shelf.json().to_string().as_bytes())?;
            self.shelf = shelf;
        }
        Ok(())
    }

    /// Write a kind, unless it is there and runs the same.
    fn keep(
        &self,
        id: &str,
        manifest: &str,
        recipe: &Value,
        workflow: &Value,
    ) -> Result<(), String> {
        let dir = self.index.join(id);
        let recipe = recipe.to_string();
        let is = |name: &str, text: &str| {
            std::fs::read(dir.join(name)).is_ok_and(|now| now == text.as_bytes())
        };
        if is("kind.oj", manifest) && is(RECIPE, &recipe) && dir.join(WORKFLOW).exists() {
            return Ok(());
        }
        // Made beside its place and moved there whole, so that nobody reads
        // half a kind.
        let made = self.index.join(ASIDE).join("new");
        let _ = std::fs::remove_dir_all(&made);
        std::fs::create_dir_all(&made).map_err(|e| format!("{}: {e}", made.display()))?;
        write(&made.join("kind.oj"), manifest.as_bytes())?;
        write(&made.join(RECIPE), recipe.as_bytes())?;
        write(&made.join(WORKFLOW), workflow.to_string().as_bytes())?;
        write(&made.join("README.md"), readme(id).as_bytes())?;
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&made, &dir).map_err(|e| format!("{}: {e}", dir.display()))
    }

    /// Take away the kinds of workflows that are gone from the server. A
    /// patch that uses one keeps a copy of its own.
    fn clear(&self, shelf: &Shelf) {
        for entry in std::fs::read_dir(&self.index)
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(PREFIX) && !shelf.kinds.contains_key(&name) {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

fn write(file: &Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::write(file, bytes).map_err(|e| format!("{}: {e}", file.display()))
}

fn is_there(server: &Server) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    let said = server.json("/system_stats", until);
    said.is_ok_and(|said| said.pointer("/system/comfyui_version").is_some())
}

/// The first of the usual places a ComfyUI answers at.
fn find() -> Result<Server, String> {
    let addresses = addresses();
    for address in &addresses {
        let server = Server::at(address)?;
        if is_there(&server) {
            return Ok(server);
        }
    }
    Err(format!(
        "ComfyUI is not running at {}",
        addresses.join(" or ")
    ))
}

/// Every workflow the server has, the person's own first.
fn sources(server: &Server, listed: &[Value], until: Instant) -> Result<Vec<Source>, String> {
    let mut found = Vec::new();
    for (folder, files) in ["workflows", "subgraphs"].iter().zip(listed) {
        let paths = files.as_array().into_iter().flatten();
        let mut paths: Vec<&str> = paths.filter_map(|f| f.get("path")?.as_str()).collect();
        paths.sort_unstable();
        for path in paths
            .into_iter()
            .filter(|p| p.ends_with(".json"))
            .take(MOST)
        {
            // ComfyUI keeps which are favourites in a file beside them.
            if path
                .rsplit('/')
                .next()
                .is_some_and(|name| name.starts_with('.'))
            {
                continue;
            }
            let from = format!("{folder}/{path}");
            let ask = format!("/userdata/{}", escaped(&from));
            // One that was just renamed is found at the next look.
            let Ok(text) = server.get(&ask, until) else {
                continue;
            };
            let title = path
                .trim_end_matches(".json")
                .trim_end_matches(".app")
                .to_string();
            found.push(Source {
                title,
                from,
                own: true,
                text,
            });
        }
    }
    // Servers before blueprints have none.
    let blueprints = server.json("/global_subgraphs", until).unwrap_or_default();
    let mut blueprints: Vec<(&String, &Value)> =
        blueprints.as_object().into_iter().flatten().collect();
    blueprints.sort_by_key(|(id, b)| (b.get("name").and_then(Value::as_str), *id));
    for (id, blueprint) in blueprints.into_iter().take(MOST) {
        let Some(title) = blueprint.get("name").and_then(Value::as_str) else {
            continue;
        };
        let whole = server.json(&format!("/global_subgraphs/{}", escaped(id)), until);
        let data = whole
            .ok()
            .and_then(|b| Some(b.get("data")?.as_str()?.as_bytes().to_vec()));
        if let Some(text) = data {
            found.push(Source {
                title: title.into(),
                from: id.clone(),
                own: false,
                text,
            });
        }
    }
    found.retain(|source| source.text.len() <= MOST_BYTES);
    Ok(found)
}

/// The kind id of a workflow: its name in letters a kind may have. Of two
/// that come to the same, the second is told apart by where it is.
fn kind_id(title: &str, from: &str, shelf: &Shelf) -> String {
    let mut name = String::new();
    for c in title.to_lowercase().chars() {
        match c.is_ascii_alphanumeric() {
            true => name.push(c),
            false if name.is_empty() || name.ends_with('-') => {}
            false => name.push('-'),
        }
    }
    name.truncate(60);
    let name = name.trim_end_matches('-');
    let mark = &crate::hash::hex(&crate::hash::of(from.as_bytes()))[..6];
    // A name in other letters than these leaves little of itself.
    let kept = name.chars().filter(|c| c.is_ascii_alphanumeric()).count();
    let whole = title.chars().filter(|c| c.is_alphanumeric()).count();
    let id = match (kept, kept * 2 >= whole) {
        (0, _) => format!("{PREFIX}workflow-{mark}"),
        (_, true) => format!("{PREFIX}{name}"),
        (_, false) => format!("{PREFIX}{name}-{mark}"),
    };
    match shelf.kinds.contains_key(&id) {
        true => format!("{id}-{mark}"),
        false => id,
    }
}

fn readme(id: &str) -> String {
    format!(
        "# {id}\n\nA workflow of your ComfyUI, made there and run there. Its inputs and outputs are \
         the ones its App Mode names, or else its prompts, files and main numbers. `take` 1 is the \
         workflow with the seeds it was saved with, every other take has seeds of its own.\n\n\
         Openjammer made this folder from the workflow, and makes it again when the workflow \
         changes: change it in ComfyUI.\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_in_any_letters_is_a_kind() {
        let mut shelf = Shelf::default();
        let id = |title: &str, shelf: &Shelf| kind_id(title, title, shelf);
        assert_eq!(
            id("Portraits/My Fox (v2)", &shelf),
            "comfy.portraits-my-fox-v2"
        );
        assert!(id("狐", &shelf).starts_with("comfy.workflow-"));
        assert!(id("狐の絵 v2", &shelf).starts_with("comfy.v2-"));
        shelf.kinds.insert("comfy.fox".into(), Shelved::default());
        assert_ne!(id("Fox", &shelf), "comfy.fox");
    }

    #[test]
    fn a_shelf_is_read_as_it_was_written() {
        let on = Shelved {
            title: "Fox".into(),
            file: Some("workflows/Fox.json".into()),
            missing: vec!["a.safetensors".into()],
            sockets: json!({ "words": "prompt", "in": { "prompt": "text" }, "out": {} }),
            choices: BTreeMap::from([("sampler".into(), vec!["euler".into()])]),
        };
        let shelf = Shelf {
            address: "127.0.0.1:8188".into(),
            kinds: BTreeMap::from([("comfy.fox".into(), on)]),
        };
        let index = std::env::temp_dir().join(format!("oj-shelf-{}", std::process::id()));
        std::fs::create_dir_all(index.join(ASIDE)).unwrap();
        write(
            &index.join(ASIDE).join(SHELF),
            shelf.json().to_string().as_bytes(),
        )
        .unwrap();
        assert_eq!(Shelf::read(&index), shelf);
        std::fs::remove_dir_all(&index).unwrap();
        assert_eq!(Shelf::read(&index), Shelf::default());
    }
}
