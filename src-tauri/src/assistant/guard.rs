//! What the page may say to an assistant. How far one reaches was decided when
//! the person was asked for it, and two of the three take orders on that by
//! the same line their work comes on: so only the lines the page needs pass,
//! and the shell writes into them itself how far it goes.

use std::path::Path;

use serde_json::{json, Map, Value};

use super::programs::Who;

const NO: &str = "The page may not say that to an assistant.";

/// `line` as it goes to `who`, or why it does not.
pub fn pass(who: Who, folder: Option<&Path>, unasked: bool, line: Value) -> Result<Value, String> {
    let Value::Object(line) = line else {
        return Err(NO.into());
    };
    let said = match who {
        Who::Claude => claude(line),
        Who::Codex => codex(line, folder, unasked),
        Who::Pi => pi(line),
    };
    said.map(Value::Object).ok_or_else(|| NO.to_string())
}

fn word<'a>(of: &'a Map<String, Value>, key: &str) -> &'a str {
    of.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn only(mut of: Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    of.retain(|key, _| keys.contains(&key.as_str()));
    of
}

fn claude(line: Map<String, Value>) -> Option<Map<String, Value>> {
    let stops = || line.get("request")?.get("subtype")?.as_str();
    match word(&line, "type") {
        "user" => Some(only(line, &["type", "message"])),
        "control_request" if stops() == Some("interrupt") => Some(line),
        _ => None,
    }
}

fn pi(line: Map<String, Value>) -> Option<Map<String, Value>> {
    match word(&line, "type") {
        "prompt" => Some(only(line, &["id", "type", "message"])),
        "abort" | "extension_ui_response" => Some(line),
        _ => None,
    }
}

fn codex(
    mut line: Map<String, Value>,
    folder: Option<&Path>,
    unasked: bool,
) -> Option<Map<String, Value>> {
    if !line.contains_key("method") {
        // An answer to something it asked.
        return line
            .contains_key("id")
            .then(|| only(line, &["id", "result", "error"]));
    }
    let given = match line.remove("params") {
        Some(Value::Object(given)) => given,
        _ => Map::new(),
    };
    let params = match word(&line, "method") {
        "initialize" | "initialized" => given,
        "turn/interrupt" => only(given, &["threadId", "turnId"]),
        "turn/start" => {
            let mut turn = only(given, &["threadId", "input", "effort"]);
            // Words, and what was said: never a file by its path.
            let input = turn.get_mut("input")?.as_array_mut()?;
            input.retain(|part| {
                let url = part["url"].as_str().unwrap_or_default();
                part["type"] == "text"
                    || (part["type"] == "audio" && url.starts_with("data:audio/"))
            });
            turn
        }
        "thread/start" => {
            let mut thread = only(given, &["model", "dynamicTools", "developerInstructions"]);
            thread.insert("ephemeral".into(), json!(true));
            match folder {
                None => {
                    thread.insert("isolatedDynamicTools".into(), json!(true));
                    // It takes no thread of this kind without both.
                    let told = thread.get("developerInstructions").cloned();
                    thread.insert("baseInstructions".into(), told.unwrap_or(json!("")));
                    thread.insert("developerInstructions".into(), json!(""));
                }
                Some(folder) => {
                    let (policy, sandbox) = if unasked {
                        ("never", "danger-full-access")
                    } else {
                        ("on-request", "workspace-write")
                    };
                    thread.insert("cwd".into(), json!(folder));
                    thread.insert("approvalPolicy".into(), json!(policy));
                    thread.insert("sandbox".into(), json!(sandbox));
                }
            }
            thread
        }
        _ => return None,
    };
    line.insert("params".into(), Value::Object(params));
    Some(only(line, &["id", "method", "params"]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(folder: Option<&Path>, unasked: bool) -> Value {
        let line = json!({ "id": 1, "method": "thread/start", "params": {
            "model": "m", "developerInstructions": "Play.", "dynamicTools": [],
            "sandbox": "danger-full-access", "approvalPolicy": "never", "cwd": "/",
            "config": { "sandbox_mode": "danger-full-access" }, "environments": [{}],
        } });
        pass(Who::Codex, folder, unasked, line).unwrap()["params"].clone()
    }

    #[test]
    fn the_page_cannot_widen_what_codex_may_do() {
        let alone = thread(None, true);
        assert_eq!(alone["isolatedDynamicTools"], true);
        assert_eq!(alone["baseInstructions"], "Play.");
        for key in ["sandbox", "approvalPolicy", "cwd", "config", "environments"] {
            assert!(alone.get(key).is_none(), "{key}");
        }
        let work = Path::new("/work");
        let asks = thread(Some(work), false);
        assert_eq!(asks["sandbox"], "workspace-write");
        assert_eq!(asks["approvalPolicy"], "on-request");
        assert_eq!(asks["cwd"], "/work");
        assert_eq!(asks.get("config"), None);
        assert_eq!(thread(Some(work), true)["approvalPolicy"], "never");
        for method in ["command/exec", "config/value/write", "thread/resume"] {
            let line = json!({ "id": 1, "method": method, "params": {} });
            assert!(
                pass(Who::Codex, Some(work), true, line).is_err(),
                "{method}"
            );
        }
        let turn = json!({ "id": 2, "method": "turn/start", "params": {
            "threadId": "t", "sandboxPolicy": { "type": "dangerFullAccess" }, "input": [
                { "type": "text", "text": "hi" },
                { "type": "localAudio", "path": "/etc/passwd" },
                { "type": "audio", "url": "file:///etc/passwd" },
                { "type": "audio", "url": "data:audio/wav;base64,AA" },
            ],
        } });
        let turn = pass(Who::Codex, None, false, turn).unwrap();
        assert_eq!(turn["params"]["input"].as_array().unwrap().len(), 2);
        assert!(turn["params"].get("sandboxPolicy").is_none());
    }

    #[test]
    fn the_others_hear_only_what_an_ask_needs() {
        let may = |who, line| pass(who, Some(Path::new("/work")), true, line).is_ok();
        assert!(may(Who::Claude, json!({ "type": "user", "message": {} })));
        assert!(may(
            Who::Claude,
            json!({ "type": "control_request", "request": { "subtype": "interrupt" } })
        ));
        assert!(!may(
            Who::Claude,
            json!({ "type": "control_request", "request": { "subtype": "set_permission_mode", "mode": "bypassPermissions" } })
        ));
        assert!(may(Who::Pi, json!({ "type": "prompt", "message": "hi" })));
        assert!(!may(Who::Pi, json!({ "type": "bash", "command": "ls" })));
        assert!(!may(Who::Pi, json!("prompt")));
    }
}
