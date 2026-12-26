//! Openjammer's tools as an assistant reaches them: a small MCP server on
//! this computer alone. Each start has an address and a key of its own, and a
//! use of a tool is told to the page and waits until the page has answered.
//!
//! What was said to the ear (`ear`) comes in by the same door.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{AUTHORIZATION, CONTENT_TYPE};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, OnceCell};

use super::lock;

/// The tool Claude Code asks with before it acts (`--permission-prompt-tool`).
const ALLOW: &str = "allow";
/// The most one question may be long.
const MOST: usize = 4 * 1024 * 1024;

/// Where one start finds its tools.
pub struct Door {
    pub url: String,
    pub key: String,
}

type Call = Arc<dyn Fn(u64, &str, &Value) + Send + Sync>;
type Hear = Arc<dyn Fn(Value) -> Value + Send + Sync>;

#[derive(Clone)]
enum Behind {
    Tools { id: u64, tools: Value, call: Call },
    Ear(Hear),
}

struct Answer {
    ok: bool,
    text: String,
}

#[derive(Default)]
struct Inner {
    /// What is behind each address, with its key.
    doors: Mutex<HashMap<String, (String, Behind)>>,
    /// The uses that wait for an answer, each with the start it is of.
    waiting: Mutex<HashMap<u64, (u64, oneshot::Sender<Answer>)>>,
    count: AtomicU64,
}

#[derive(Default)]
pub struct Served {
    inner: Arc<Inner>,
    port: OnceCell<u16>,
}

impl Served {
    /// Give the start `id` these tools. `asks` adds the one it asks with.
    pub async fn open(
        &self,
        id: u64,
        tools: &Value,
        asks: bool,
        call: impl Fn(u64, &str, &Value) + Send + Sync + 'static,
    ) -> Result<Door, String> {
        let mut listed: Vec<Value> = tools
            .as_array()
            .into_iter()
            .flatten()
            .map(|tool| json!({ "name": tool["name"], "description": tool["description"], "inputSchema": tool["parameters"], "_meta": { "antigravity/alwaysLoad": true } }))
            .collect();
        if asks {
            listed.push(json!({
                "name": ALLOW,
                "description": "Asks the person whether something may be done.",
                "inputSchema": { "type": "object", "properties": { "tool_name": { "type": "string" }, "input": { "type": "object" } } },
            }));
        }
        let behind = Behind::Tools {
            id,
            tools: Value::Array(listed),
            call: Arc::new(call),
        };
        self.add(&format!("/tools/{id}"), behind).await
    }

    /// An address that `hear` is told of all that comes to.
    pub async fn hear(
        &self,
        hear: impl Fn(Value) -> Value + Send + Sync + 'static,
    ) -> Result<Door, String> {
        self.add("/said", Behind::Ear(Arc::new(hear))).await
    }

    async fn add(&self, path: &str, behind: Behind) -> Result<Door, String> {
        let inner = self.inner.clone();
        let port = self
            .port
            .get_or_try_init(|| async {
                let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
                let port = listener.local_addr()?.port();
                tauri::async_runtime::spawn(serve(listener, inner));
                Ok::<_, std::io::Error>(port)
            })
            .await
            .map_err(|e| e.to_string())?;
        let mut key = [0; 32];
        getrandom::fill(&mut key).map_err(|e| e.to_string())?;
        let key: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
        lock(&self.inner.doors).insert(path.into(), (key.clone(), behind));
        Ok(Door {
            url: format!("http://127.0.0.1:{port}{path}"),
            key,
        })
    }

    /// Nothing comes in there any more, and nobody waits for an answer.
    pub fn close(&self, id: u64) {
        lock(&self.inner.doors).remove(&format!("/tools/{id}"));
        lock(&self.inner.waiting).retain(|_, (of, _)| *of != id);
    }

    pub fn answer(&self, call: u64, ok: bool, text: String) {
        if let Some((_, waits)) = lock(&self.inner.waiting).remove(&call) {
            let _ = waits.send(Answer { ok, text });
        }
    }
}

async fn serve(listener: TcpListener, inner: Arc<Inner>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            // Too many files are open, say: it goes on once there is room.
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            continue;
        };
        let inner = inner.clone();
        tauri::async_runtime::spawn(async move {
            let service = hyper::service::service_fn(|request| {
                let inner = inner.clone();
                async move { Ok::<_, std::convert::Infallible>(respond(&inner, request).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}

fn empty(status: StatusCode) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::default());
    *response.status_mut() = status;
    response
}

/// Whether two keys are the same, in a time that does not say how far.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |off, (a, b)| off | (a ^ b)) == 0
}

async fn respond(inner: &Inner, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let door = lock(&inner.doors).get(request.uri().path()).cloned();
    let given = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|it| it.as_bytes().strip_prefix(b"Bearer "))
        .unwrap_or_default();
    let behind = match door {
        Some((key, behind)) if same(key.as_bytes(), given) => behind,
        _ => return empty(StatusCode::UNAUTHORIZED),
    };
    match *request.method() {
        Method::POST => {}
        // The end of a session: there is nothing to end.
        Method::DELETE => return empty(StatusCode::OK),
        _ => return empty(StatusCode::METHOD_NOT_ALLOWED),
    }
    let body = Limited::new(request.into_body(), MOST).collect().await;
    let Some(asked) = body
        .ok()
        .and_then(|body| serde_json::from_slice::<Value>(&body.to_bytes()).ok())
    else {
        return empty(StatusCode::BAD_REQUEST);
    };
    let said = match behind {
        Behind::Ear(hear) => Some(hear(asked)),
        Behind::Tools { id, tools, call } => mcp(inner, id, &tools, &call, &asked).await,
    };
    let Some(said) = said else {
        return empty(StatusCode::ACCEPTED);
    };
    let mut response = Response::new(Full::from(said.to_string()));
    response.headers_mut().insert(
        CONTENT_TYPE,
        hyper::header::HeaderValue::from_static("application/json"),
    );
    response
}

/// One message of the Model Context Protocol. None for one that wants no answer.
async fn mcp(inner: &Inner, id: u64, tools: &Value, call: &Call, asked: &Value) -> Option<Value> {
    let number = asked.get("id")?;
    let params = &asked["params"];
    let result = match asked["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"],
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "openjammer", "version": env!("CARGO_PKG_VERSION") },
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools }),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or_default();
            let args = &params["arguments"];
            let waits = {
                let (answer, waits) = oneshot::channel();
                let number = inner.count.fetch_add(1, Ordering::Relaxed) + 1;
                lock(&inner.waiting).insert(number, (id, answer));
                call(number, name, args);
                waits
            };
            let answer = waits.await.unwrap_or_else(|_| Answer {
                ok: false,
                text: "This was stopped.".into(),
            });
            let (ok, text) = if name == ALLOW {
                let said = if answer.ok {
                    json!({ "behavior": "allow", "updatedInput": args["input"] })
                } else {
                    json!({ "behavior": "deny", "message": "The person said no." })
                };
                (true, said.to_string())
            } else {
                (answer.ok, answer.text)
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": !ok })
        }
        _ => {
            return Some(
                json!({ "jsonrpc": "2.0", "id": number, "error": { "code": -32601, "message": "There is no such method." } }),
            );
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": number, "result": result }))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn post(door: &Door, key: &str, body: Value) -> (u16, Value) {
        let answer = reqwest::Client::new()
            .post(&door.url)
            .bearer_auth(key)
            .body(body.to_string())
            .send()
            .await
            .unwrap();
        let status = answer.status().as_u16();
        let text = answer.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn a_tool_waits_for_the_page_and_only_the_key_opens_the_door() {
        let served = Arc::new(Served::default());
        let page = served.clone();
        let tools = json!([{ "name": "edit", "description": "Edits.", "parameters": { "type": "object" } }]);
        let door = served
            .open(7, &tools, true, move |call, name, args| {
                assert!(name == "edit" || name == ALLOW);
                let ok = args["lines"] != "bad" && args["tool_name"] != "Bash";
                page.answer(call, ok, format!("did {name}"));
            })
            .await
            .unwrap();
        let ask = |method: &str, params: Value| json!({ "jsonrpc": "2.0", "id": 3, "method": method, "params": params });

        assert_eq!(post(&door, "wrong", ask("ping", json!({}))).await.0, 401);
        let other = Door {
            url: door.url.replace("/7", "/8"),
            key: String::new(),
        };
        assert_eq!(post(&other, &door.key, ask("ping", json!({}))).await.0, 401);

        let (_, listed) = post(&door, &door.key, ask("tools/list", json!({}))).await;
        assert_eq!(
            listed["result"]["tools"][0]["inputSchema"]["type"],
            "object"
        );
        assert_eq!(listed["result"]["tools"][1]["name"], ALLOW);
        let (_, did) = post(
            &door,
            &door.key,
            ask(
                "tools/call",
                json!({ "name": "edit", "arguments": { "lines": "a" } }),
            ),
        )
        .await;
        assert_eq!(did["result"]["content"][0]["text"], "did edit");
        assert_eq!(did["result"]["isError"], false);
        let (_, bad) = post(
            &door,
            &door.key,
            ask(
                "tools/call",
                json!({ "name": "edit", "arguments": { "lines": "bad" } }),
            ),
        )
        .await;
        assert_eq!(bad["result"]["isError"], true);

        let allow = |tool: &str| {
            ask(
                "tools/call",
                json!({ "name": ALLOW, "arguments": { "tool_name": tool, "input": { "a": 1 } } }),
            )
        };
        let (_, yes) = post(&door, &door.key, allow("Read")).await;
        assert_eq!(
            yes["result"]["content"][0]["text"],
            r#"{"behavior":"allow","updatedInput":{"a":1}}"#
        );
        let (_, no) = post(&door, &door.key, allow("Bash")).await;
        assert!(no["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("deny"));

        let told = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert_eq!(post(&door, &door.key, told).await.0, 202);
        served.close(7);
        assert_eq!(post(&door, &door.key, ask("ping", json!({}))).await.0, 401);
    }

    #[tokio::test]
    async fn who_is_stopped_waits_for_nothing() {
        let served = Arc::new(Served::default());
        let page = served.clone();
        let door = served
            .open(1, &json!([]), false, move |_, _, _| page.close(1))
            .await
            .unwrap();
        let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "edit" } });
        let (_, said) = post(&door, &door.key, ask).await;
        assert_eq!(said["result"]["content"][0]["text"], "This was stopped.");
    }
}
