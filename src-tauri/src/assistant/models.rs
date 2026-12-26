//! The models each of them can run on here: what the program itself lists, for
//! the plan the person has. Nothing is asked of a model, so it costs nothing.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use super::programs::{self, Who};

/// How long one is given to answer: some ask their service first.
const PATIENCE: Duration = Duration::from_secs(25);

/// How long one can think, by the program's own word for it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Level {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    about: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Model {
    id: String,
    name: String,
    /// What it is good for, in the program's words.
    #[serde(skip_serializing_if = "String::is_empty")]
    about: String,
    /// From the shortest to the longest.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    levels: Vec<Level>,
    /// Whether it takes sound as it takes words, where its program says so.
    #[serde(skip_serializing_if = "Option::is_none")]
    hears: Option<bool>,
}

fn model(id: &str, name: &str, about: &str, levels: Vec<Level>) -> Model {
    let [id, name, about] = [id, name, about].map(|it| it.trim().to_string());
    Model {
        id,
        name,
        about,
        levels,
        hears: None,
    }
}

/// A level by the word it is chosen with: "high" is High, "xhigh" XHigh.
fn level(id: &str, about: &str) -> Level {
    let capitals = if id.starts_with('x') { 2 } else { 1 };
    let (first, rest) = id.split_at_checked(capitals).unwrap_or((id, ""));
    Level {
        id: id.to_string(),
        name: first.to_uppercase() + rest,
        about: about.trim().to_string(),
    }
}

/// What Codex says: one object, of which some are not for the list.
fn codex(said: &str) -> Vec<Model> {
    let all: Value = said
        .find('{')
        .and_then(|at| serde_json::from_str(&said[at..]).ok())
        .unwrap_or_default();
    let listed = all["models"].as_array().into_iter().flatten();
    listed
        .filter(|one| one["visibility"] == "list")
        .filter_map(|one| {
            let id = one["slug"].as_str()?;
            let name = one["display_name"].as_str().unwrap_or(id);
            let about = one["description"].as_str().unwrap_or_default();
            let levels = one["supported_reasoning_levels"].as_array();
            let levels = levels.into_iter().flatten().filter_map(|one| {
                let about = one["description"].as_str().unwrap_or_default();
                Some(level(one["effort"].as_str()?, about))
            });
            let takes = one["input_modalities"].as_array();
            Some(Model {
                hears: takes.map(|all| all.iter().any(|one| one == "audio")),
                ..model(id, name, about, levels.collect())
            })
        })
        .collect()
}

/// Those every model of Pi that thinks has unless it says otherwise, and those
/// it has only where it says so.
const PI: [(&str, bool); 7] = [
    ("off", true),
    ("minimal", true),
    ("low", true),
    ("medium", true),
    ("high", true),
    ("xhigh", false),
    ("max", false),
];

/// The answer to the first thing it is told, which is a line of its own.
fn pi(line: &str) -> Option<Vec<Model>> {
    let said: Value = serde_json::from_str(line).ok()?;
    let models = said["data"]["models"].as_array()?;
    let all = models.iter().filter_map(|one| {
        let (whose, id) = (one["provider"].as_str()?, one["id"].as_str()?);
        let says = &one["thinkingLevelMap"];
        let levels = PI.iter().filter(|(id, usual)| match says.get(id) {
            Some(what) => !what.is_null(),
            None => *usual,
        });
        let thinks = one["reasoning"] == true;
        let levels = levels.filter(|_| thinks).map(|(id, _)| level(id, ""));
        let name = one["name"].as_str().unwrap_or(id);
        Some(model(
            &format!("{whose}/{id}"),
            name,
            whose,
            levels.collect(),
        ))
    });
    Some(all.collect())
}

/// What Antigravity puts behind the name of a model, from short to long.
const AGY: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];

/// A line each: its id, a tab, its name. How long it thinks is the end of
/// both, so those that differ in nothing else are one model.
fn agy(said: &str) -> Vec<Model> {
    let mut all: Vec<Model> = Vec::new();
    for (id, name) in said.lines().filter_map(|line| line.split_once('\t')) {
        let (id, name) = (id.trim(), name.trim());
        let apart = id.rsplit_once('-').and_then(|(of, how)| {
            let (name, said) = name.strip_suffix(')')?.rsplit_once(" (")?;
            (AGY.contains(&how) && said.eq_ignore_ascii_case(how)).then_some((of, how, name))
        });
        let Some((of, how, name)) = apart else {
            all.push(model(id, name, "", Vec::new()));
            continue;
        };
        let at = all.iter().position(|one| one.id == of).unwrap_or_else(|| {
            all.push(model(of, name, "", Vec::new()));
            all.len() - 1
        });
        all[at].levels.push(level(how, ""));
        let long = |one: &Level| AGY.iter().position(|how| *how == one.id);
        all[at].levels.sort_by_key(long);
    }
    all
}

/// The answer to the first thing it is told, which is a line of its own.
fn claude(line: &str) -> Option<Vec<Model>> {
    let said: Value = serde_json::from_str(line).ok()?;
    let models = said["response"]["response"]["models"].as_array()?;
    // Its first is another name for one that follows.
    let named = models.iter().filter(|one| one["value"] != "default");
    Some(
        named
            .filter_map(|one| {
                let id = one["value"].as_str()?;
                let about = one["description"].as_str().unwrap_or_default();
                // "Opus 5.6 · For complex work": the first part says which one it is now.
                let (name, about) = about
                    .split_once(" · ")
                    .unwrap_or((one["displayName"].as_str().unwrap_or(id), about));
                let levels = one["supportedEffortLevels"].as_array();
                let levels = levels.into_iter().flatten().filter_map(Value::as_str);
                let levels = levels.map(|id| level(id, "")).collect();
                Some(model(id, name, about, levels))
            })
            .collect(),
    )
}

/// Ended with whatever becomes of the asking.
struct Asked(Child);
impl Drop for Asked {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn ask(who: Who, program: PathBuf) -> Result<Vec<Model>, String> {
    let args: &[&str] = match who {
        Who::Codex => &["debug", "models"],
        Who::Pi => &["--mode", "rpc", "--no-session"],
        Who::Agy => &["models"],
        Who::Claude => &[
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--setting-sources",
            "",
        ],
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(std::env::temp_dir())
        .env("PATH", programs::path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut asked = Asked(command.spawn().map_err(|e| e.to_string())?);
    // These two are asked on a line, and it ends there: Claude Code answers
    // only once nothing more can be said to it.
    let first = match who {
        Who::Claude => Some(
            json!({ "type": "control_request", "request_id": "models", "request": { "subtype": "initialize" } }),
        ),
        Who::Pi => Some(json!({ "id": "models", "type": "get_available_models" })),
        Who::Codex | Who::Agy => None,
    };
    if let (Some(first), Some(mut input)) = (first, asked.0.stdin.take()) {
        writeln!(input, "{first}").map_err(|e| e.to_string())?;
    }
    drop(asked.0.stdin.take());
    let output = asked.0.stdout.take().ok_or("It says nothing.")?;
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let mut output = BufReader::new(output);
        let mut lines = |read: fn(&str) -> Option<Vec<Model>>| {
            let mut lines = output.by_ref().lines().map_while(Result::ok);
            lines.find_map(|line| read(&line))
        };
        let found = match who {
            Who::Claude => lines(claude),
            Who::Pi => lines(pi),
            Who::Codex | Who::Agy => {
                let mut said = String::new();
                let read = output.read_to_string(&mut said).ok();
                read.map(|_| {
                    if who == Who::Codex {
                        codex(&said)
                    } else {
                        agy(&said)
                    }
                })
            }
        };
        let _ = tell.send(found.unwrap_or_default());
    });
    let found = told.recv_timeout(PATIENCE);
    match found {
        Ok(found) if !found.is_empty() => Ok(found),
        _ => Err(format!("{} did not say which models it has.", who.name())),
    }
}

/// The models `who` lists, the one it would take first where it says so.
#[tauri::command(async)]
pub fn assistant_models(who: Who) -> Result<Vec<Model>, String> {
    let program = programs::find(who).ok_or(format!("{} is not here.", who.name()))?;
    ask(who, program)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn levels(of: &Model) -> Vec<&str> {
        of.levels.iter().map(|one| one.name.as_str()).collect()
    }

    #[test]
    fn each_says_its_models_and_their_levels_in_its_own_way() {
        let said = r#"A word first.
{"models":[{"slug":"a-1","display_name":"A 1","description":"Fast.","visibility":"list","supported_reasoning_levels":[{"effort":"low","description":"Quick"},{"effort":"ultra"}]},{"slug":"b","visibility":"hide"}]}"#;
        let quick = vec![level("low", "Quick"), level("ultra", "")];
        assert_eq!(codex(said), [model("a-1", "A 1", "Fast.", quick)]);
        assert!(codex("nothing").is_empty());

        let said = r#"{"type":"response","data":{"models":[{"provider":"p","id":"a","name":"A","reasoning":true,"thinkingLevelMap":{"off":null,"xhigh":"xhigh"}},{"provider":"p","id":"b","reasoning":false}]}}"#;
        let all = pi(said).unwrap();
        assert_eq!((all[0].id.as_str(), all[0].name.as_str()), ("p/a", "A"));
        assert_eq!(
            levels(&all[0]),
            ["Minimal", "Low", "Medium", "High", "XHigh"]
        );
        assert!(all[1].levels.is_empty());
        assert_eq!(pi("{}"), None);

        let said =
            "Fetching available models...\na-high\tA (High)\na-low\tA (Low)\nb-neon\tB (Neon)\n";
        let all = agy(said);
        assert_eq!((all[0].id.as_str(), all[0].name.as_str()), ("a", "A"));
        assert_eq!(levels(&all[0]), ["Low", "High"]);
        assert_eq!(all[1..], [model("b-neon", "B (Neon)", "", Vec::new())]);

        let said = r#"{"type":"control_response","response":{"response":{"models":[{"value":"default","displayName":"Default","description":"B 2 · Fast"},{"value":"b","displayName":"B","description":"B 2 · Fast","supportedEffortLevels":["max"]}]}}}"#;
        let most = vec![level("max", "")];
        assert_eq!(claude(said), Some(vec![model("b", "B 2", "Fast", most)]));
        assert_eq!(claude("{}"), None);
    }
}
