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

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Model {
    id: String,
    name: String,
    /// What it is good for, in the program's words.
    #[serde(skip_serializing_if = "String::is_empty")]
    about: String,
}

fn model(id: &str, name: &str, about: &str) -> Model {
    let [id, name, about] = [id, name, about].map(|it| it.trim().to_string());
    Model { id, name, about }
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
            Some(model(
                id,
                name,
                one["description"].as_str().unwrap_or_default(),
            ))
        })
        .collect()
}

/// A table under one line of heads: whose it is, and its name.
fn pi(said: &str) -> Vec<Model> {
    let rows = said
        .lines()
        .skip_while(|line| !line.starts_with("provider "))
        .skip(1);
    rows.filter_map(|row| {
        let mut words = row.split_whitespace();
        let (whose, name) = (words.next()?, words.next()?);
        Some(model(&format!("{whose}/{name}"), name, whose))
    })
    .collect()
}

/// A line each: its id, a tab, its name.
fn agy(said: &str) -> Vec<Model> {
    let lines = said.lines().filter_map(|line| line.split_once('\t'));
    lines.map(|(id, name)| model(id, name, "")).collect()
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
                Some(model(id, name, about))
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
        Who::Pi => &["--list-models"],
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
    // It ends here for all of them: Claude Code answers only once nothing more can be said to it.
    let input = asked.0.stdin.take();
    if let (Who::Claude, Some(mut input)) = (who, input) {
        let first = json!({ "type": "control_request", "request_id": "models", "request": { "subtype": "initialize" } });
        writeln!(input, "{first}").map_err(|e| e.to_string())?;
    }
    let output = asked.0.stdout.take().ok_or("It says nothing.")?;
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let mut output = BufReader::new(output);
        let found = if who == Who::Claude {
            output
                .lines()
                .map_while(Result::ok)
                .find_map(|line| claude(&line))
        } else {
            let mut said = String::new();
            let read = output.read_to_string(&mut said);
            read.ok().map(|_| match who {
                Who::Codex => codex(&said),
                Who::Pi => pi(&said),
                _ => agy(&said),
            })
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

    #[test]
    fn each_says_its_models_in_its_own_way() {
        let said = r#"A word first.
{"models":[{"slug":"a-1","display_name":"A 1","description":"Fast.","visibility":"list"},{"slug":"b","visibility":"hide"}]}"#;
        assert_eq!(codex(said), [model("a-1", "A 1", "Fast.")]);
        let said = "provider  model  context\nopenai-codex  a-1  272K\n";
        assert_eq!(pi(said), [model("openai-codex/a-1", "a-1", "openai-codex")]);
        let said = "Fetching available models...\na-low\tA (Low)\n";
        assert_eq!(agy(said), [model("a-low", "A (Low)", "")]);
        let said = r#"{"type":"control_response","response":{"response":{"models":[{"value":"default","displayName":"Default","description":"B 2 · Fast"},{"value":"b","displayName":"B","description":"B 2 · Fast"}]}}}"#;
        assert_eq!(claude(said), Some(vec![model("b", "B 2", "Fast")]));
        assert_eq!(claude("{}"), None);
        assert!(codex("nothing").is_empty());
    }
}
