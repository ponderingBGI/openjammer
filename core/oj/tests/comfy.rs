//! The workflows of a ComfyUI as kinds, against a stand-in for the server
//! that answers as ComfyUI 0.50 does.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the stand-in holds and was asked.
#[derive(Default)]
struct State {
    /// The saved workflows, by path.
    saved: Vec<(String, Value)>,
    /// Every request but the ones that only look: its path and its body.
    asked: Vec<(String, Vec<u8>)>,
    /// What `/history` says of a job, once it is there.
    past: Value,
    /// Whether a job never ends.
    slow: bool,
    /// Nodes it has beside the usual ones.
    more: Value,
}

#[derive(Clone)]
struct Comfy {
    port: u16,
    state: Arc<Mutex<State>>,
}

impl Comfy {
    fn start() -> Comfy {
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        let comfy = Comfy {
            port: door.local_addr().unwrap().port(),
            state: Arc::default(),
        };
        let served = comfy.clone();
        std::thread::spawn(move || {
            for stream in door.incoming().flatten() {
                let served = served.clone();
                std::thread::spawn(move || served.answer(stream));
            }
        });
        comfy
    }

    fn answer(&self, mut stream: TcpStream) -> Option<()> {
        let mut from = BufReader::new(stream.try_clone().ok()?);
        let mut line = String::new();
        from.read_line(&mut line).ok()?;
        let path = line.split(' ').nth(1)?.to_string();
        let (mut length, mut key) = (0, String::new());
        loop {
            line.clear();
            from.read_line(&mut line).ok()?;
            let Some((name, value)) = line.trim_end().split_once(": ") else {
                break;
            };
            match name.to_lowercase().as_str() {
                "content-length" => length = value.parse().ok()?,
                "sec-websocket-key" => key = value.to_string(),
                _ => {}
            }
        }
        let mut body = vec![0; length];
        from.read_exact(&mut body).ok()?;
        if path.starts_with("/ws?") {
            return self.speak(stream, &key, path.split_once('=')?.1);
        }
        let (status, said) = self.reply(&path, &body);
        let head = format!(
            "HTTP/1.1 {status} X\r\nContent-Length: {}\r\n\r\n",
            said.len()
        );
        stream.write_all(head.as_bytes()).ok()?;
        stream.write_all(&said).ok()
    }

    fn reply(&self, path: &str, body: &[u8]) -> (u16, Vec<u8>) {
        let mut state = self.state.lock().unwrap();
        let json = |value: Value| (200, value.to_string().into_bytes());
        if !body.is_empty() {
            state.asked.push((path.to_string(), body.to_vec()));
        }
        match path {
            "/" => (
                200,
                b"<html><head><title>ComfyUI</title></head></html>".to_vec(),
            ),
            "/system_stats" => json(json!({ "system": { "comfyui_version": "0.50.0" } })),
            "/queue" => json(json!({ "queue_running": [], "queue_pending": [] })),
            "/object_info" => {
                let mut all = classes();
                let more = state.more.as_object().cloned().unwrap_or_default();
                all.as_object_mut().unwrap().extend(more);
                json(all)
            }
            "/upload/image" => json(json!({ "name": "x.png" })),
            "/prompt" => {
                let sent: Value = serde_json::from_slice(body).unwrap();
                json(json!({ "prompt_id": sent["prompt_id"], "number": 1, "node_errors": {} }))
            }
            "/global_subgraphs" => json(json!({
                "one": { "name": "Soften" }, "two": { "name": "Needs a model" },
            })),
            "/global_subgraphs/one" => json(json!({ "data": blueprint("Blur").to_string() })),
            "/global_subgraphs/two" => json(json!({ "data": blueprint("Unknown").to_string() })),
            _ if path.starts_with("/userdata?dir=workflows&") => {
                let files = state.saved.iter().map(|(path, workflow)| {
                    json!({ "path": path, "size": workflow.to_string().len(),
                        "modified": oj::hash::hex(&oj::hash::of(workflow.to_string().as_bytes())) })
                });
                json(Value::Array(files.collect()))
            }
            _ if path.starts_with("/userdata/workflows%2F") => {
                let named = |(name, _): &&(String, Value)| {
                    path.ends_with(&name.replace(' ', "%20").replace('/', "%2F"))
                };
                let found = state.saved.iter().find(named);
                found.map_or((404, Vec::new()), |(_, w)| json(w.clone()))
            }
            _ if path.starts_with("/history/") => {
                let id = path.trim_start_matches("/history/");
                match state.slow || state.past.is_null() {
                    true => json(json!({})),
                    false => json(json!({ id: state.past })),
                }
            }
            _ if path.starts_with("/view?filename=made%201.png&") => (
                200,
                oj::png::encode(2, 1, &[255, 0, 0, 255, 0, 255, 0, 255]),
            ),
            _ if path.ends_with("/cancel") => json(json!({ "cancelled": true })),
            _ => (404, Vec::new()),
        }
    }

    /// Say how the job of `id` goes, as soon as it is there.
    fn speak(&self, mut stream: TcpStream, key: &str, id: &str) -> Option<()> {
        let accept = oj::ws::accept_key(key);
        let head = format!(
            "HTTP/1.1 101 X\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        stream.write_all(head.as_bytes()).ok()?;
        let mut say = |opcode: u8, bytes: &[u8]| {
            let mut frame = vec![0x80 | opcode, 126];
            frame.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
            frame.extend_from_slice(bytes);
            stream.write_all(&frame).ok()
        };
        let until = Instant::now() + Duration::from_secs(20);
        while !self
            .asked("/prompt")
            .iter()
            .any(|sent| sent["prompt_id"] == id)
        {
            assert!(Instant::now() < until, "no job came");
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut news = |kind: &str, data: Value| {
            let mut data = data;
            data["prompt_id"] = json!(id);
            say(
                1,
                json!({ "type": kind, "data": data }).to_string().as_bytes(),
            )
        };
        news("execution_start", json!({}))?;
        news("executing", json!({ "node": "4" }))?;
        news("progress", json!({ "value": 1, "max": 2 }))?;
        if self.state.lock().unwrap().slow {
            std::thread::sleep(Duration::from_secs(20));
            return None;
        }
        news("executing", json!({ "node": null }))?;
        let mut look = vec![0, 0, 0, 1, 0, 0, 0, 2];
        look.extend(oj::png::encode(1, 1, &[9, 9, 9, 255]));
        say(2, &look)
    }

    fn save(&self, path: &str, workflow: Value) {
        let mut state = self.state.lock().unwrap();
        state.saved.retain(|(name, _)| name != path);
        state.saved.push((path.to_string(), workflow));
    }

    /// The JSON bodies sent to a path.
    fn asked(&self, path: &str) -> Vec<Value> {
        let state = self.state.lock().unwrap();
        let to = state.asked.iter().filter(|(asked, _)| asked == path);
        to.filter_map(|(_, body)| serde_json::from_slice(body).ok())
            .collect()
    }
}

fn classes() -> Value {
    let class = |required: Value, output: Value, ends: bool| json!({ "input": { "required": required }, "output": output, "output_node": ends });
    json!({
        "Words": class(json!({ "text": ["STRING", { "multiline": true }] }), json!(["CONDITIONING"]), false),
        "Sampler": class(json!({
            "seed": ["INT", { "min": 0, "max": 1000, "control_after_generate": true }],
            "kind": [["euler", "heun"]],
            "positive": ["CONDITIONING"], "image": ["IMAGE"],
        }), json!(["IMAGE"]), false),
        "Blur": class(json!({ "image": ["IMAGE"], "size": ["INT", { "min": 1, "max": 9 }] }), json!(["IMAGE"]), false),
        "LoadImage": class(json!({ "image": [[], { "image_upload": true }] }), json!(["IMAGE", "MASK"]), false),
        "SaveImage": class(json!({ "images": ["IMAGE"], "filename_prefix": ["STRING", {}] }), json!([]), true),
    })
}

fn words_node(words: &str) -> Value {
    json!({ "id": 3, "type": "Words", "mode": 0, "pos": [0, 0], "inputs": [],
        "outputs": [{ "name": "CONDITIONING", "type": "CONDITIONING", "links": [1] }],
        "widgets_values": [words] })
}

fn fox(words: &str) -> Value {
    let node = |id: i64, class: &str, inputs: Value, values: Value| {
        json!({ "id": id, "type": class, "mode": 0, "pos": [0, 0], "inputs": inputs,
            "outputs": [], "widgets_values": values })
    };
    json!({
        "nodes": [
            words_node(words),
            node(7, "LoadImage", json!([]), json!(["mine.png", "image"])),
            node(4, "Sampler", json!([
                { "name": "positive", "type": "CONDITIONING", "link": 1 },
                { "name": "image", "type": "IMAGE", "link": 2 },
            ]), json!([12, "randomize", "heun"])),
            node(6, "SaveImage", json!([{ "name": "images", "type": "IMAGE", "link": 3 }]), json!(["fox"])),
        ],
        "links": [
            [1, 3, 0, 4, 0, "CONDITIONING"], [2, 7, 0, 4, 1, "IMAGE"], [3, 4, 0, 6, 0, "IMAGE"],
        ],
        "extra": { "linearData": { "inputs": [[3, "text"], [4, "kind"], [7, "image"]], "outputs": [6] } },
    })
}

fn blueprint(class: &str) -> Value {
    json!({
        "nodes": [{
            "id": 57, "type": "sub", "mode": 0, "widgets_values": [],
            "inputs": [{ "name": "image", "type": "IMAGE", "link": null }],
            "outputs": [{ "name": "IMAGE", "type": "IMAGE", "links": [] }],
        }],
        "links": [],
        "definitions": { "subgraphs": [{
            "id": "sub",
            "inputs": [{ "name": "image", "type": "IMAGE", "linkIds": [1] }],
            "outputs": [{ "name": "IMAGE", "type": "IMAGE", "linkIds": [2] }],
            "nodes": [{ "id": 5, "type": class, "mode": 0, "widgets_values": [3],
                "inputs": [{ "name": "image", "type": "IMAGE", "link": 1 }],
                "outputs": [{ "name": "IMAGE", "type": "IMAGE", "links": [2] }] }],
            "links": [
                { "id": 1, "origin_id": -10, "origin_slot": 0, "target_id": 5, "target_slot": 0 },
                { "id": 2, "origin_id": 5, "origin_slot": 0, "target_id": -20, "target_slot": 0 },
            ],
        }] },
    })
}

/// A folder of a test's own, gone with it.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let at = std::env::temp_dir().join(format!("oj-comfy-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&at);
        std::fs::create_dir_all(&at).unwrap();
        Folder(at.canonicalize().unwrap())
    }

    fn index(&self) -> PathBuf {
        self.0.join("index")
    }

    /// `oj`, with this folder for a home and `comfy` for its ComfyUI.
    fn oj(&self, comfy: &Comfy, args: &[&str]) -> Command {
        let mut oj = Command::new(env!("CARGO_BIN_EXE_oj"));
        oj.args(args)
            .current_dir(&self.0)
            .env("OJ_COMFYUI", format!("http://127.0.0.1:{}", comfy.port))
            .env("OJ_COMFY_KINDS", self.index())
            .env("OJ_GRANTS", self.0.join("grants"))
            .env("OJ_CACHE", self.0.join("cache"))
            .env("HOME", &self.0);
        oj
    }

    fn run(&self, comfy: &Comfy, args: &[&str]) -> Output {
        self.oj(comfy, args).output().unwrap()
    }

    fn scan(&self, comfy: &Comfy) -> String {
        let out = self.run(comfy, &["comfyui", "scan"]);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text(at: &Path) -> String {
    std::fs::read_to_string(at).unwrap_or_else(|e| panic!("{}: {e}", at.display()))
}

#[test]
fn the_kinds_are_the_workflows_that_are_there_now() {
    let (comfy, here) = (Comfy::start(), Folder::new("scan"));
    comfy.save("Portraits/Snow Fox.json", fox("a fox"));
    comfy.save("Other.json", fox("another"));
    let said = here.scan(&comfy);
    assert!(said.contains("comfy.portraits-snow-fox"), "{said}");
    // A blueprint is a kind when it can run, and only then.
    assert!(
        said.contains("comfy.soften") && !said.contains("needs"),
        "{said}"
    );
    let fox_dir = here.index().join("comfy.portraits-snow-fox");
    let manifest = text(&fox_dir.join("kind.oj"));
    assert!(
        manifest.contains("in prompt value text default=\"a fox\"\n"),
        "{manifest}"
    );
    assert!(manifest.contains("in image value picture\n"), "{manifest}");
    assert!(
        manifest.contains("out picture value picture\n"),
        "{manifest}"
    );
    let shelf: Value = serde_json::from_str(&text(&here.index().join("shelf/shelf.json"))).unwrap();
    let on = &shelf["kinds"]["comfy.portraits-snow-fox"];
    assert_eq!(on["choices"]["kind"], json!(["euler", "heun"]));
    assert_eq!(on["file"], "workflows/Portraits/Snow Fox.json");

    // A node moved about leaves the kind as it is, and so its results.
    let was = std::fs::metadata(fox_dir.join("run.json"))
        .unwrap()
        .modified()
        .unwrap();
    let mut moved = fox("a fox");
    moved["nodes"][0]["pos"] = json!([500, 20]);
    moved["nodes"].as_array_mut().unwrap().reverse();
    comfy.save("Portraits/Snow Fox.json", moved);
    comfy
        .state
        .lock()
        .unwrap()
        .saved
        .retain(|(name, _)| name != "Other.json");
    here.scan(&comfy);
    let now = std::fs::metadata(fox_dir.join("run.json"))
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(was, now);
    assert!(!here.index().join("comfy.other").exists());

    comfy.save("Portraits/Snow Fox.json", fox("a hen"));
    here.scan(&comfy);
    assert!(text(&fox_dir.join("kind.oj")).contains("\"a hen\""));
}

#[test]
fn a_run_puts_the_inputs_in_and_brings_the_picture_back() {
    let (comfy, here) = (Comfy::start(), Folder::new("run"));
    comfy.save("Fox.json", fox("a fox"));
    comfy.state.lock().unwrap().past = json!({
        "status": { "status_str": "success", "messages": [] },
        "outputs": { "6": { "images": [{ "filename": "made 1.png", "subfolder": "", "type": "output" }] } },
    });
    here.scan(&comfy);
    std::fs::write(
        here.0.join("in.png"),
        oj::png::encode(1, 1, &[1, 2, 3, 255]),
    )
    .unwrap();
    let args = [
        "make",
        "comfy.fox",
        "prompt=a blue hen",
        "kind=euler",
        "image=@in.png",
        "--out",
        "out",
    ];
    let out = here.run(&comfy, &args);
    let said =
        String::from_utf8_lossy(&out.stderr).into_owned() + &String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{said}");
    let made = std::fs::read(here.0.join("out/picture.png")).unwrap();
    assert_eq!(
        oj::png::read(&made).unwrap(),
        (2, 1, vec![255, 0, 0, 255, 0, 255, 0, 255])
    );
    let sent = &comfy.asked("/prompt")[0];
    assert_eq!(sent["prompt"]["3"]["inputs"]["text"], "a blue hen");
    assert_eq!(sent["prompt"]["4"]["inputs"]["kind"], "euler");
    assert_eq!(sent["prompt"]["4"]["inputs"]["seed"], 12);
    let loaded = sent["prompt"]["7"]["inputs"]["image"].as_str().unwrap();
    assert!(
        loaded.starts_with("openjammer/") && loaded.ends_with(".png"),
        "{loaded}"
    );
    assert_eq!(sent["partial_execution_targets"], json!(["6"]));
    // The file it saves opens in ComfyUI with the values that made it.
    let kept = &sent["extra_data"]["extra_pnginfo"]["workflow"]["nodes"];
    assert_eq!(kept[0]["widgets_values"], json!(["a blue hen"]));
    assert_eq!(kept[2]["widgets_values"], json!([12, "randomize", "euler"]));

    // Another take is the same workflow with a seed of its own.
    let out = here.run(&comfy, &["make", "comfy.fox", "take=2", "--out", "again"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let sent = &comfy.asked("/prompt")[1];
    assert_ne!(sent["prompt"]["4"]["inputs"]["seed"], 12);
    assert_eq!(sent["prompt"]["7"]["inputs"]["image"], "mine.png");
}

#[test]
fn a_failure_in_comfyui_is_said_in_its_own_words() {
    let (comfy, here) = (Comfy::start(), Folder::new("fails"));
    comfy.save("Fox.json", fox("a fox"));
    comfy.state.lock().unwrap().past = json!({ "status": { "status_str": "error", "messages": [
        ["execution_error", { "node_type": "Sampler", "exception_message": "out of memory\nat line 3" }],
    ] }, "outputs": {} });
    here.scan(&comfy);
    let out = here.run(&comfy, &["make", "comfy.fox", "--out", "out"]);
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(!out.status.success());
    assert!(
        said.contains("Sampler: out of memory") && !said.contains("line 3"),
        "{said}"
    );
}

#[test]
#[cfg(unix)]
fn a_job_that_is_stopped_is_taken_off_the_server() {
    let (comfy, here) = (Comfy::start(), Folder::new("stop"));
    comfy.save("Fox.json", fox("a fox"));
    comfy.state.lock().unwrap().slow = true;
    here.scan(&comfy);
    let mut oj = here.oj(&comfy, &["make", "comfy.fox", "--out", "out"]);
    let mut child = oj
        .stderr(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let until = Instant::now() + Duration::from_secs(20);
    while comfy.asked("/prompt").is_empty() {
        assert!(Instant::now() < until, "the job never came");
        std::thread::sleep(Duration::from_millis(20));
    }
    let id = comfy.asked("/prompt")[0]["prompt_id"]
        .as_str()
        .unwrap()
        .to_string();
    let told = Command::new("kill")
        .arg(child.id().to_string())
        .status()
        .unwrap();
    assert!(told.success());
    child.wait().unwrap();
    let path = format!("/api/jobs/{id}/cancel");
    while comfy.asked(&path).is_empty() {
        assert!(Instant::now() < until, "the job was left on the server");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_patch_keeps_the_workflows_it_uses() {
    let (comfy, here) = (Comfy::start(), Folder::new("keeps"));
    comfy.save("Fox.json", fox("a fox"));
    here.scan(&comfy);
    let patch = "node fox comfy.fox\nnode out picture.out\nwire fox.picture -> out.picture\n";
    std::fs::write(here.0.join("song.oj"), patch).unwrap();
    let render = ["render", "song.oj", "--seconds", "0.1", "--out", "a.wav"];
    here.run(&comfy, &render);
    let kept = here.0.join("kinds/comfy.fox");
    assert!(text(&kept.join("kind.oj")).contains("\"a fox\""));
    assert!(kept.join("workflow.json").exists() && kept.join("run.json").exists());

    // On this computer the kind follows ComfyUI, and the copy follows it.
    comfy.save("Fox.json", fox("a hen"));
    here.scan(&comfy);
    let kinds = here.run(&comfy, &["kinds", "song.oj", "--json"]);
    let kinds: Value = serde_json::from_slice(&kinds.stdout).unwrap();
    let found = |kinds: &Value| {
        let mut all = kinds.as_array().unwrap().iter();
        all.find(|k| k["id"] == "comfy.fox").cloned().unwrap()
    };
    assert_eq!(found(&kinds)["in"][0]["default"], "a hen");
    assert_eq!(found(&kinds)["comfyui"]["title"], "Fox");
    assert_eq!(found(&kinds)["allowed"], true);

    // On another one it is the copy, which has to be allowed there first.
    let away = here
        .oj(&comfy, &["kinds", "song.oj", "--json"])
        .env("OJ_COMFY_KINDS", here.0.join("none"))
        .env("OJ_GRANTS", here.0.join("no-grants"))
        .output()
        .unwrap();
    let kinds: Value = serde_json::from_slice(&away.stdout).unwrap();
    assert_eq!(found(&kinds)["in"][0]["default"], "a fox");
    assert_eq!(found(&kinds)["allowed"], false);
    assert_eq!(found(&kinds)["comfyui"]["title"], "Fox");
    assert_eq!(found(&kinds)["comfyui"]["sockets"]["words"], "prompt");
    assert_eq!(found(&kinds)["comfyui"]["file"], Value::Null);
}

/// Ask the gate, as a browser would: the whole answer.
fn knock(at: &str, path: &str, more: &str) -> String {
    let mut to = TcpStream::connect(at).unwrap();
    to.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let host = match more.contains("Host: ") {
        true => String::new(),
        false => format!("Host: {at}\r\n"),
    };
    write!(to, "GET {path} HTTP/1.1\r\n{host}{more}\r\n").unwrap();
    let mut said = Vec::new();
    let _ = to.read_to_end(&mut said);
    String::from_utf8_lossy(&said).into_owned()
}

#[test]
fn the_gate_shows_comfyui_to_our_page_and_to_no_other() {
    let (folder, comfy) = (Folder::new("gate"), Comfy::start());
    folder.scan(&comfy);
    let server = oj::comfy::server::Server::at(&format!("http://127.0.0.1:{}", comfy.port));
    // A workflow that came with a patch is given as well.
    let beside = folder.0.join("kinds");
    std::fs::create_dir_all(beside.join("comfy.theirs")).unwrap();
    std::fs::write(beside.join("comfy.theirs/workflow.json"), "{\"theirs\":1}").unwrap();
    let kinds = vec![beside, folder.index()];
    let gate = oj::comfy::gate::Gate::open(server.unwrap(), "word", kinds).unwrap();
    let at = gate.address().strip_prefix("http://").unwrap();
    let at = at.strip_suffix("/word/").unwrap();

    // Its page, with our script in it, said to be one that ours may show.
    let framed = "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\n";
    let page = knock(at, "/word/", framed);
    assert!(page.starts_with("HTTP/1.1 200"), "{page}");
    assert!(page.contains("<head><script src=\"./openjammer-inside.js\"></script><title>"));
    assert!(page.contains("Cross-Origin-Embedder-Policy: credentialless\r\n"));
    assert!(page.contains("Cross-Origin-Resource-Policy: cross-origin\r\n"));
    assert!(knock(at, "/word/openjammer-inside.js", "").contains("Comfy.SaveWorkflow"));

    // What the page asks goes to the server, and only the page is shown elsewhere.
    let own = "Sec-Fetch-Site: same-origin\r\nSec-Fetch-Mode: cors\r\n";
    let stats = knock(at, "/word/system_stats", own);
    assert!(stats.contains("0.50.0"), "{stats}");
    assert!(!stats.contains("Cross-Origin-Resource-Policy"), "{stats}");

    // The workflow of a kind, and nothing beside it.
    let kind = knock(at, "/word/openjammer-workflow/comfy.soften", own);
    assert!(kind.contains("LoadImage"), "{kind}");
    assert!(knock(at, "/word/openjammer-workflow/comfy.theirs", own).contains("theirs"));
    for path in ["comfy.nothing", "comfy...", "../comfy.soften", "keys.in"] {
        let said = knock(at, &format!("/word/openjammer-workflow/{path}"), own);
        assert!(said.starts_with("HTTP/1.1 404"), "{path}: {said}");
    }

    // Without the word, by another name, or from another site: nothing is here.
    let elsewhere = "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\n";
    for (path, more) in [
        ("/", ""),
        ("/system_stats", ""),
        ("/other/system_stats", own),
        ("/word/system_stats", elsewhere),
        ("/word/system_stats", "Host: evil.example\r\n"),
    ] {
        let said = knock(at, path, more);
        assert!(said.starts_with("HTTP/1.1 404"), "{path} {more}: {said}");
        assert!(!said.contains("0.50.0") && !said.contains("ComfyUI"));
    }

    // It hears how a job goes, over the one connection that stays open.
    let mut ears = TcpStream::connect(at).unwrap();
    ears.set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    write!(
        ears,
        "GET /word/ws?clientId=job HTTP/1.1\r\nHost: {at}\r\nConnection: Upgrade\r\n\
         Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
    )
    .unwrap();
    let mut asks = TcpStream::connect(at).unwrap();
    let job = r#"{"prompt_id":"job"}"#;
    write!(
        asks,
        "POST /word/prompt HTTP/1.1\r\nHost: {at}\r\nContent-Length: {}\r\n\r\n{job}",
        job.len()
    )
    .unwrap();
    let mut heard = Vec::new();
    let _ = ears.read_to_end(&mut heard);
    let heard = String::from_utf8_lossy(&heard);
    assert!(heard.starts_with("HTTP/1.1 101"), "{heard}");
    assert!(heard.contains("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), "{heard}");
    assert!(heard.contains("execution_start"), "{heard}");
}

#[test]
fn a_workflow_that_is_dropped_is_a_kind_beside_the_patch() {
    let (comfy, here) = (Comfy::start(), Folder::new("drop"));
    comfy.save("Fox.json", fox("a fox"));
    here.scan(&comfy);
    let song = here.0.join("song.oj");
    std::fs::write(&song, "node show picture.out\n").unwrap();
    let add = |name: &str, workflow: &Value| {
        let file = here.0.join(name);
        std::fs::write(&file, workflow.to_string()).unwrap();
        let out = here.run(&comfy, &["workflow", "add", "song.oj", name]);
        let said = String::from_utf8(out.stdout).unwrap();
        match out.status.success() {
            true => Ok(said.lines().next().unwrap().to_string()),
            false => Err(String::from_utf8(out.stderr).unwrap()),
        }
    };
    let kinds = || -> Vec<Value> {
        let out = here.run(&comfy, &["kinds", "song.oj", "--json"]);
        serde_json::from_slice(&out.stdout).unwrap()
    };
    let kind = |id: &str| kinds().into_iter().find(|k| k["id"] == id).unwrap();

    // One the person has in ComfyUI already is that one, whatever the file is called.
    assert_eq!(
        add("Copy.json", &fox("a fox")).unwrap(),
        "workflow comfy.fox"
    );
    assert!(!here.0.join("kinds").exists());

    // Another of that name is told apart from it.
    let theirs = add("Fox.json", &fox("a hen")).unwrap();
    assert!(theirs.starts_with("workflow comfy.fox-"), "{theirs}");
    assert_eq!(add("Fox.json", &fox("a hen")).unwrap(), theirs);
    let theirs = kind(theirs.strip_prefix("workflow ").unwrap());
    assert_eq!(theirs["in"][0]["default"], "a hen");
    assert_eq!(theirs["allowed"], true);
    assert_eq!(theirs["comfyui"]["title"], "Fox");
    assert_eq!(theirs["comfyui"]["file"], Value::Null);
    assert_eq!(
        theirs["comfyui"]["choices"]["kind"],
        json!(["euler", "heun"])
    );

    // Exported for the API is as good, and what ComfyUI lacks for it is said.
    let exported = json!({
        "1": { "class_type": "LoadImage", "inputs": { "image": "mine.png" } },
        "2": { "class_type": "Dream", "inputs": { "image": ["1", 0] } },
        "3": { "class_type": "SaveImage", "inputs": { "images": ["2", 0], "filename_prefix": "x" } },
    });
    assert_eq!(
        add("Dreamy one.json", &exported).unwrap(),
        "workflow comfy.dreamy-one"
    );
    let dream = kind("comfy.dreamy-one");
    assert_eq!(dream["comfyui"]["missing"], json!(["Dream"]));
    assert_eq!(dream["out"][0]["name"], "picture");

    // What is no workflow, or gives nothing, is refused and leaves nothing.
    assert!(add("a.json", &json!({ "some": "thing" }))
        .unwrap_err()
        .contains("not a ComfyUI workflow"));
    assert!(add("b.json", &json!([1]))
        .unwrap_err()
        .contains("not a ComfyUI workflow"));
    let silent = json!({ "1": { "class_type": "LoadImage", "inputs": { "image": "mine.png" } } });
    assert!(add("c.json", &silent)
        .unwrap_err()
        .contains("saves nothing"));
    assert_eq!(std::fs::read_dir(here.0.join("kinds")).unwrap().count(), 2);

    // Nothing was sent to run, or saved in ComfyUI.
    assert!(comfy.state.lock().unwrap().asked.is_empty());
}

#[test]
fn a_served_patch_takes_a_workflow_and_learns_when_nothing_is_missing_any_more() {
    let (comfy, here) = (Comfy::start(), Folder::new("served"));
    std::fs::write(here.0.join("song.oj"), "node show picture.out\n").unwrap();
    let on = here.run(&comfy, &["addon", "add", "comfyui"]);
    assert!(
        on.status.success(),
        "{}",
        String::from_utf8_lossy(&on.stderr)
    );
    struct Ends(std::process::Child);
    impl Drop for Ends {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let mut serve = here.oj(&comfy, &["serve", "song.oj"]);
    let serve = serve.stdout(Stdio::null()).stderr(Stdio::null());
    let _served = Ends(serve.spawn().unwrap());
    let tell = |line: &str| {
        let out = here.run(&comfy, &["tell", "song.oj", line]);
        let said = String::from_utf8_lossy(&out.stdout).into_owned();
        (
            out.status.success(),
            said + &String::from_utf8_lossy(&out.stderr),
        )
    };
    let until = |what: &str, is: &dyn Fn() -> bool| {
        // Before the engine takes a changed kind it builds all that ship and
        // are not built yet: 20 s on a slow machine where none is.
        let end = Instant::now() + Duration::from_secs(60);
        while !is() {
            assert!(Instant::now() < end, "never came: {what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    until("the engine", &|| tell("patch").0);

    let bytes = fox("a hen").to_string();
    let hex = oj::hash::hex(&oj::hash::of(bytes.as_bytes()));
    std::fs::create_dir_all(here.0.join("song.oj.blobs")).unwrap();
    std::fs::write(here.0.join("song.oj.blobs").join(&hex), &bytes).unwrap();
    assert!(!tell(&format!("workflow add {}", "0".repeat(64))).0);
    assert!(!tell("workflow add ../../etc/passwd").0);
    let (ok, said) = tell(&format!("workflow add {hex} My hen.json"));
    assert!(ok && said.contains("workflow comfy.my-hen\n"), "{said}");
    // Its node is taken at once, and may run when it is pressed.
    let (ok, said) = tell("node gen comfy.my-hen");
    assert!(ok, "{said}");
    let known = |id: &str| -> Value {
        let said = tell("kinds").1;
        let line = said
            .lines()
            .find(|l| l.contains(&format!("\"id\":\"{id}\"")));
        let line = line.unwrap_or_default().trim().trim_start_matches("kind ");
        serde_json::from_str(line.trim_end_matches(',')).unwrap_or_default()
    };
    assert_eq!(
        known("comfy.my-hen")["allowed"],
        true,
        "{}",
        known("comfy.my-hen")
    );
    assert_eq!(known("comfy.my-hen")["comfyui"]["title"], "My hen");

    // A picture ComfyUI made is its workflow, with that picture made already.
    let picture = |words: &str, key: &str| -> String {
        let text = [key.as_bytes(), b"\0", fox(words).to_string().as_bytes()].concat();
        let body = [b"tEXt", text.as_slice()].concat();
        // The header chunk ends at byte 33. Its sum is not looked at there.
        let mut png = oj::png::encode(2, 1, &[200, 0, 0, 255, 0, 0, 200, 255]);
        let length = (text.len() as u32).to_be_bytes();
        let sum = oj::png::crc(b"tEXt", &text).to_be_bytes();
        png.splice(33..33, [&length[..], &body, &sum].concat());
        let hex = oj::hash::hex(&oj::hash::of(&png));
        std::fs::write(here.0.join("song.oj.blobs").join(&hex), &png).unwrap();
        hex
    };
    let hex = picture("a red hen", "prompt");
    let (ok, said) = tell(&format!("workflow add {hex} Red hen_00001_.png"));
    assert!(ok && said.contains("workflow comfy.red-hen\n"), "{said}");
    let red = said
        .lines()
        .find_map(|l| l.trim().strip_prefix("workflow "));
    let red = red.unwrap().to_string();
    assert_eq!(known(&red)["in"][0]["default"], "a red hen");
    assert!(tell(&format!("node red {red}")).0);
    until("the picture is there", &|| {
        tell("results red").1.contains("out.picture=picture:")
            && tell("pixels red.picture 8").1.contains("2x1")
    });
    // Other words are not what made it: they wait for a press.
    assert!(tell("set red.words \"a blue hen\"").0 || tell("set red.prompt \"a blue hen\"").0);
    until("it waits", &|| tell("jobs").1.contains("waiting red press"));
    // A second node of the same picture has it too, and nothing ever ran.
    assert!(tell(&format!("node again {red}")).0);
    until("the picture is there again", &|| {
        tell("results again").1.contains("out.picture=picture:")
    });
    assert!(comfy.state.lock().unwrap().asked.is_empty());
    let (ok, said) = tell(&format!(
        "workflow add {} x.png",
        picture("a hen", "parameters")
    ));
    assert!(!ok && said.contains("holds no ComfyUI workflow"), "{said}");

    // One that lacks a node says so for as long as it does. Here it comes in
    // together with a change of what is saved, which is looked at at once.
    let bytes = fox("a cow").to_string().replace("\"Words\"", "\"Poem\"");
    let hex = oj::hash::hex(&oj::hash::of(bytes.as_bytes()));
    std::fs::write(here.0.join("song.oj.blobs").join(&hex), &bytes).unwrap();
    let (ok, said) = tell(&format!("workflow add {hex} Cow"));
    assert!(ok && said.contains("workflow comfy.cow\n"), "{said}");
    assert_eq!(known("comfy.cow")["comfyui"]["missing"], json!(["Poem"]));
    comfy.state.lock().unwrap().more = json!({ "Poem": classes()["Words"] });
    comfy.save("Other.json", fox("another"));
    until("nothing is missing", &|| {
        known("comfy.cow")["comfyui"]["missing"] == json!([])
    });
    // What it could not be known to have is there now, and it may still run.
    until("it is made anew", &|| {
        known("comfy.cow")["in"][0]["default"] == "a cow"
    });
    assert_eq!(known("comfy.cow")["allowed"], true);
}
