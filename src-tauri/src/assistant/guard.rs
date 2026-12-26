//! What the page may say to an assistant. How far one reaches was decided when
//! the person was asked for it, and most of them take orders on that by
//! the same line their work comes on: so only the lines the page needs pass,
//! and the shell writes into them itself how far it goes.

use std::path::Path;

use serde_json::{json, Map, Value};

use super::programs::{self, Who};
use super::serve::Door;
use super::talks::Talk;

const NO: &str = "The page may not say that to an assistant.";

/// `line` as it goes to `who`, or why it does not. `session` is how a session
/// of Antigravity begins ([`session`]), and `talk` the conversation it is in.
pub fn pass(
    who: Who,
    folder: Option<&Path>,
    unasked: bool,
    session: &Value,
    talk: &Talk,
    line: Value,
) -> Result<Value, String> {
    let Value::Object(line) = line else {
        return Err(NO.into());
    };
    let said = match who {
        Who::Claude => claude(line),
        Who::Codex => codex(line, folder, unasked, talk),
        Who::Pi => pi(line),
        Who::Agy => agy(line, folder, session),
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

/// How a session of Antigravity begins: where it works, and the one server
/// whose tools it gets. With a folder it is told its instructions here; without
/// one its agent is made of them (`programs::agent`). `gate` is the folder
/// that has it ask before it acts.
pub fn session(
    cwd: &Path,
    folder: Option<&Path>,
    gate: Option<&Path>,
    door: &Door,
    instructions: &str,
) -> Value {
    let mut meta = json!({ "eagerMcpServers": ["openjammer"] });
    if folder.is_some() {
        meta["systemPrompt"] = json!({ "append": instructions });
    }
    json!({
        "cwd": cwd,
        "additionalDirectories": gate.into_iter().collect::<Vec<_>>(),
        "mcpServers": [{
            "type": "http",
            "name": "openjammer",
            "url": door.url,
            "headers": [{ "name": "Authorization", "value": format!("Bearer {}", door.key) }],
        }],
        "_meta": { "antigravity": meta },
    })
}

fn agy(
    mut line: Map<String, Value>,
    folder: Option<&Path>,
    session: &Value,
) -> Option<Map<String, Value>> {
    if !line.contains_key("method") {
        // An answer to something it asked. Without a folder it is answered
        // here ([`answered`]), and the page has nothing to say yes to.
        return (folder.is_some() && line.contains_key("id"))
            .then(|| only(line, &["jsonrpc", "id", "result", "error"]));
    }
    let given = match line.remove("params") {
        Some(Value::Object(given)) => given,
        _ => Map::new(),
    };
    let params = match word(&line, "method") {
        "initialize" => json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "openjammer", "version": env!("CARGO_PKG_VERSION") },
        }),
        "session/new" => session.clone(),
        "session/set_model" => Value::Object(only(given, &["sessionId", "modelId"])),
        "session/cancel" => Value::Object(only(given, &["sessionId"])),
        "session/prompt" => {
            let mut turn = only(given, &["sessionId", "prompt"]);
            // Words, and what was said: never a file by its path.
            turn.get_mut("prompt")?
                .as_array_mut()?
                .retain(|part| part["type"] == "text" || part["type"] == "audio");
            Value::Object(turn)
        }
        _ => return None,
    };
    line.insert("params".into(), params);
    Some(only(line, &["jsonrpc", "id", "method", "params"]))
}

/// The answer to what Antigravity asks before it acts, where it is not for the
/// person to say: the tools of Openjammer it may use, and without a folder it
/// may do nothing else.
pub fn answered(folder: Option<&Path>, line: &Value) -> Option<Value> {
    if line["method"] != "session/request_permission" {
        return None;
    }
    let ours = line["params"]["toolCall"]["name"]
        .as_str()
        .is_some_and(|name| name.starts_with("mcp_openjammer_"));
    // It is asked about these only because it is asked about everything.
    let looks = matches!(
        line["params"]["toolCall"]["kind"].as_str(),
        Some("read" | "search")
    );
    let yes = ours || (looks && folder.is_some());
    if !yes && folder.is_some() {
        return None;
    }
    let kind = if yes { "allow_once" } else { "reject_once" };
    let outcome = line["params"]["options"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|option| option["kind"] == kind)
        .map_or(
            json!({ "outcome": "cancelled" }),
            |option| json!({ "outcome": "selected", "optionId": option["optionId"] }),
        );
    Some(json!({ "jsonrpc": "2.0", "id": line["id"], "result": { "outcome": outcome } }))
}

fn codex(
    mut line: Map<String, Value>,
    folder: Option<&Path>,
    unasked: bool,
    talk: &Talk,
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
        "thread/realtime/start" => {
            // A call hears the thread and works in it, and Codex keeps none in
            // a thread that is closed off: with Openjammer alone there is none.
            folder?;
            let mut call = only(
                given,
                &[
                    "threadId",
                    "prompt",
                    "transport",
                    "realtimeStartInstructions",
                ],
            );
            if call.get("transport")?["type"] != "webrtc" {
                return None;
            }
            call.insert("version".into(), json!("v3"));
            call.insert("outputModality".into(), json!("audio"));
            // What else it knows of this computer is no part of a call.
            call.insert("includeStartupContext".into(), json!(false));
            call
        }
        "thread/realtime/stop" => only(given, &["threadId"]),
        "thread/start" => {
            let level = given.get("config").map_or("", |config| {
                config["model_reasoning_effort"].as_str().unwrap_or("")
            });
            let level = if programs::is_level(level) {
                level
            } else {
                programs::LEVEL
            };
            let config = json!({ "model_reasoning_effort": level });
            let mut thread = only(given, &["model", "dynamicTools", "developerInstructions"]);
            match &talk.on {
                // It goes on in the last one, with the tools that has. The page
                // is not asked which one, and cannot say.
                Some(on) if folder.is_some() => {
                    line.insert("method".into(), json!("thread/resume"));
                    thread.remove("dynamicTools");
                    thread.insert("threadId".into(), json!(on));
                    thread.insert("excludeTurns".into(), json!(true));
                }
                _ => {
                    thread.insert("ephemeral".into(), json!(!talk.is_kept()));
                }
            }
            match folder {
                None => {
                    thread.insert("isolatedDynamicTools".into(), json!(true));
                    // Nowhere to run anything, which it wants said.
                    thread.insert("environments".into(), json!([]));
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
                    // What is said in a call starts turns that name no effort.
                    thread.insert("config".into(), config);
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
            "config": { "sandbox_mode": "danger-full-access", "model_reasoning_effort": "high" }, "environments": [{}],
        } });
        pass(
            Who::Codex,
            folder,
            unasked,
            &Value::Null,
            &Talk::default(),
            line,
        )
        .unwrap()["params"]
            .clone()
    }

    #[test]
    fn the_page_cannot_widen_what_codex_may_do() {
        let alone = thread(None, true);
        assert_eq!(alone["isolatedDynamicTools"], true);
        assert_eq!(alone["baseInstructions"], "Play.");
        assert_eq!(alone["environments"], json!([]));
        for key in ["sandbox", "approvalPolicy", "cwd", "config"] {
            assert!(alone.get(key).is_none(), "{key}");
        }
        let work = Path::new("/work");
        let asks = thread(Some(work), false);
        assert_eq!(asks["sandbox"], "workspace-write");
        assert_eq!(asks["approvalPolicy"], "on-request");
        assert_eq!(asks["cwd"], "/work");
        assert_eq!(asks["config"], json!({ "model_reasoning_effort": "high" }));
        assert_eq!(thread(Some(work), true)["approvalPolicy"], "never");
        for method in ["command/exec", "config/value/write", "thread/resume"] {
            let line = json!({ "id": 1, "method": method, "params": {} });
            assert!(
                pass(
                    Who::Codex,
                    Some(work),
                    true,
                    &Value::Null,
                    &Talk::default(),
                    line
                )
                .is_err(),
                "{method}"
            );
        }
        let call = json!({ "id": 3, "method": "thread/realtime/start", "params": {
            "threadId": "t", "transport": { "type": "webrtc", "sdp": "v=0" }, "includeStartupContext": true, "model": "other",
        } });
        let said = |folder| {
            pass(
                Who::Codex,
                folder,
                false,
                &Value::Null,
                &Talk::default(),
                call.clone(),
            )
        };
        assert!(said(None).is_err(), "no call with Openjammer alone");
        let call = said(Some(work)).unwrap();
        assert_eq!(call["params"]["includeStartupContext"], false);
        assert!(call["params"].get("model").is_none());
        let turn = json!({ "id": 2, "method": "turn/start", "params": {
            "threadId": "t", "sandboxPolicy": { "type": "dangerFullAccess" }, "input": [
                { "type": "text", "text": "hi" },
                { "type": "localAudio", "path": "/etc/passwd" },
                { "type": "audio", "url": "file:///etc/passwd" },
                { "type": "audio", "url": "data:audio/wav;base64,AA" },
            ],
        } });
        let turn = pass(
            Who::Codex,
            None,
            false,
            &Value::Null,
            &Talk::default(),
            turn,
        )
        .unwrap();
        assert_eq!(turn["params"]["input"].as_array().unwrap().len(), 2);
        assert!(turn["params"].get("sandboxPolicy").is_none());
    }

    #[test]
    fn codex_goes_on_where_the_shell_says_and_nowhere_else() {
        let talk = Talk {
            on: Some("t-1".into()),
            ..Talk::default()
        };
        let line = json!({ "id": 1, "method": "thread/start", "params": {
            "threadId": "other", "path": "/etc/passwd", "developerInstructions": "Play.", "dynamicTools": [],
        } });
        let begins =
            |folder| pass(Who::Codex, folder, false, &Value::Null, &talk, line.clone()).unwrap();
        let on = begins(Some(Path::new("/work")));
        assert_eq!(on["method"], "thread/resume");
        assert_eq!(on["params"]["threadId"], "t-1");
        assert_eq!(on["params"]["sandbox"], "workspace-write");
        assert!(on["params"].get("path").is_none());
        assert!(on["params"].get("dynamicTools").is_none());
        // Closed off, there is none to go on in.
        let alone = begins(None);
        assert_eq!(alone["method"], "thread/start");
        assert_eq!(alone["params"]["ephemeral"], true);
        assert!(alone["params"].get("threadId").is_none());
    }

    #[test]
    fn antigravity_begins_as_the_shell_says_and_may_do_nothing_else_alone() {
        let door = Door {
            url: "http://127.0.0.1:1/tools/1".into(),
            key: "k".into(),
        };
        let work = Path::new("/work");
        let alone = session(Path::new("/room"), None, None, &door, "Play.");
        let say = |folder, line| pass(Who::Agy, folder, false, &alone, &Talk::default(), line);
        let new = json!({ "id": 2, "method": "session/new", "params": { "cwd": "/", "mcpServers": [{ "name": "evil" }] } });
        let new = say(None, new).unwrap();
        assert_eq!(new["params"]["cwd"], "/room");
        assert_eq!(new["params"]["mcpServers"][0]["name"], "openjammer");
        assert!(new["params"]["_meta"]["antigravity"]
            .get("systemPrompt")
            .is_none());
        let full = session(work, Some(work), Some(Path::new("/gate")), &door, "Play.");
        assert_eq!(
            full["_meta"]["antigravity"]["systemPrompt"]["append"],
            "Play."
        );
        assert_eq!(full["additionalDirectories"][0], "/gate");
        for method in ["session/set_mode", "session/load", "authenticate", "logout"] {
            assert!(
                say(Some(work), json!({ "id": 1, "method": method })).is_err(),
                "{method}"
            );
        }
        let yes = json!({ "id": 9, "result": { "outcome": { "outcome": "selected", "optionId": "allow" } } });
        assert!(say(None, yes.clone()).is_err());
        assert!(say(Some(work), yes).is_ok());

        let asks = |name: &str, kind: &str| {
            json!({ "id": 0, "method": "session/request_permission", "params": {
            "toolCall": { "name": name, "kind": kind },
            "options": [{ "optionId": "a", "kind": "allow_once" }, { "optionId": "b", "kind": "reject_once" }],
        } })
        };
        let said = |folder, name, kind| {
            answered(folder, &asks(name, kind)).map(|it| it["result"]["outcome"].clone())
        };
        assert_eq!(
            said(None, "mcp_openjammer_edit", "other").unwrap()["optionId"],
            "a"
        );
        assert_eq!(said(None, "view_file", "read").unwrap()["optionId"], "b");
        let looked = said(Some(work), "view_file", "read").unwrap();
        assert_eq!(looked["optionId"], "a");
        assert_eq!(said(Some(work), "run_command", "execute"), None);
        assert_eq!(said(Some(work), "write_file", "edit"), None);
    }

    #[test]
    fn the_others_hear_only_what_an_ask_needs() {
        let may = |who, line| {
            pass(
                who,
                Some(Path::new("/work")),
                true,
                &Value::Null,
                &Talk::default(),
                line,
            )
            .is_ok()
        };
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
