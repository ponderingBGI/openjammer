//! The shipped image generation kinds, run by `oj render` against small
//! fakes of a ComfyUI server and of an OpenAI-compatible images endpoint on
//! this computer. The workers are the shipped programs, confined as they
//! are for anyone who allows them.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

struct Ran {
    ok: bool,
    out: String,
    err: String,
}

/// Run `oj` with job results kept for one run only and these variables set.
fn oj_with(env: &[(&str, &str)], args: &[&str]) -> Ran {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .env_remove("OPENAI_API_KEY")
        .envs(env.iter().copied())
        .output()
        .expect("oj runs");
    Ran {
        ok: output.status.success(),
        out: String::from_utf8_lossy(&output.stdout).into_owned(),
        err: String::from_utf8_lossy(&output.stderr).into_owned(),
    }
}

fn core_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-pictures-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, path: &str, text: &str) -> String {
        let full = self.0.join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(&full, text).unwrap();
        full.display().to_string()
    }

    fn path(&self, path: &str) -> String {
        self.0.join(path).display().to_string()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One request the fake server was sent.
#[derive(Clone, Debug)]
struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        let found = self
            .headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name));
        found.map(|(_, v)| v.as_str())
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

type Answer = (u16, Vec<u8>);

/// A plain HTTP server on 127.0.0.1 that answers each request with
/// `answer` and keeps every request it was sent.
struct Fake {
    port: u16,
    seen: Arc<Mutex<Vec<Request>>>,
}

impl Fake {
    fn start(answer: impl Fn(&Request, &[Request]) -> Answer + Send + 'static) -> Fake {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let Some(request) = read_request(&stream) else {
                    continue;
                };
                let (status, body) = {
                    let mut seen = kept.lock().unwrap();
                    let said = answer(&request, &seen);
                    seen.push(request);
                    said
                };
                let mut stream = stream;
                let head = format!(
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        Fake { port, seen }
    }

    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    fn seen(&self) -> Vec<Request> {
        self.seen.lock().unwrap().clone()
    }

    fn forget(&self) {
        self.seen.lock().unwrap().clear();
    }
}

fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut words = line.split_whitespace();
    let (method, path) = (words.next()?.to_string(), words.next()?.to_string());
    let mut headers = Vec::new();
    loop {
        line.clear();
        reader.read_line(&mut line).ok()?;
        let Some((name, value)) = line.trim_end().split_once(':') else {
            break;
        };
        headers.push((name.trim().to_string(), value.trim().to_string()));
    }
    let length = headers
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    Some(Request {
        method,
        path,
        headers,
        body,
    })
}

/// A zlib stream of stored blocks, which needs no compressor.
fn stored_zlib(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = data.chunks(65_535).collect();
    for (i, block) in blocks.iter().enumerate() {
        let len = block.len() as u16;
        out.push(u8::from(i + 1 == blocks.len()));
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for byte in data {
        a = (a + *byte as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    out.extend_from_slice(&(b << 16 | a).to_be_bytes());
    out
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                crc >> 1 ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

/// A PNG of `samples` (`channels` bytes a pixel, colour type `colour`) with
/// every row filtered by another of the five filters, and a text chunk as
/// ComfyUI writes, so the reader is held to all of them.
fn png(width: usize, height: usize, colour: u8, channels: usize, samples: &[u8]) -> Vec<u8> {
    let stride = width * channels;
    let mut rows = Vec::new();
    let mut prior = vec![0u8; stride];
    for y in 0..height {
        let row = &samples[y * stride..(y + 1) * stride];
        let filter = (y % 5) as u8;
        rows.push(filter);
        for i in 0..stride {
            let a = if i >= channels { row[i - channels] } else { 0 };
            let b = prior[i];
            let c = if i >= channels {
                prior[i - channels]
            } else {
                0
            };
            let predicted = match filter {
                0 => 0,
                1 => a,
                2 => b,
                3 => ((a as u16 + b as u16) / 2) as u8,
                _ => {
                    let p = a as i16 + b as i16 - c as i16;
                    let (pa, pb, pc) = (
                        (p - a as i16).abs(),
                        (p - b as i16).abs(),
                        (p - c as i16).abs(),
                    );
                    if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    }
                }
            };
            rows.push(row[i].wrapping_sub(predicted));
        }
        prior = row.to_vec();
    }
    let mut head = Vec::new();
    head.extend_from_slice(&(width as u32).to_be_bytes());
    head.extend_from_slice(&(height as u32).to_be_bytes());
    head.extend_from_slice(&[8, colour, 0, 0, 0]);
    let mut file = b"\x89PNG\r\n\x1a\n".to_vec();
    let text = b"prompt\0{\"3\": {}}".to_vec();
    for (name, body) in [
        (b"IHDR", head),
        (b"tEXt", text),
        (b"IDAT", stored_zlib(&rows)),
        (b"IEND", Vec::new()),
    ] {
        file.extend_from_slice(&(body.len() as u32).to_be_bytes());
        let mut named = name.to_vec();
        named.extend_from_slice(&body);
        file.extend_from_slice(&named);
        file.extend_from_slice(&crc32(&named).to_be_bytes());
    }
    file
}

/// Samples that differ from pixel to pixel and from row to row.
fn samples(width: usize, height: usize, channels: usize, salt: usize) -> Vec<u8> {
    (0..width * height * channels)
        .map(|i| ((i * 37 + salt * 11 + i / (width * channels) * 91) % 256) as u8)
        .collect()
}

/// The RGBA pixels of a PNG that `oj render --pictures` wrote: stored
/// blocks, every row unfiltered.
fn read_written(path: &str) -> (u32, u32, Vec<u8>) {
    let file = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let word = |at: usize| u32::from_be_bytes(file[at..at + 4].try_into().unwrap());
    let (width, height) = (word(16), word(20));
    let mut at = 8;
    let mut zlib = Vec::new();
    while at < file.len() {
        let length = word(at) as usize;
        if &file[at + 4..at + 8] == b"IDAT" {
            zlib.extend_from_slice(&file[at + 8..at + 8 + length]);
        }
        at += 12 + length;
    }
    let mut rows = Vec::new();
    let mut at = 2;
    loop {
        let last = zlib[at] & 1 == 1;
        let len = u16::from_le_bytes([zlib[at + 1], zlib[at + 2]]) as usize;
        rows.extend_from_slice(&zlib[at + 5..at + 5 + len]);
        at += 5 + len;
        if last {
            break;
        }
    }
    let stride = width as usize * 4;
    let rgba = rows
        .chunks(stride + 1)
        .flat_map(|row| {
            assert_eq!(row[0], 0);
            row[1..].to_vec()
        })
        .collect();
    (width, height, rgba)
}

/// That the picture written at `path` is `width` by `height` with these pixels.
fn shows(path: &str, width: usize, height: usize, rgba: &[u8]) {
    let (w, h, pixels) = read_written(path);
    assert_eq!((w as usize, h as usize), (width, height), "{path}");
    let wrong = pixels.iter().zip(rgba).position(|(a, b)| a != b);
    assert!(
        pixels.len() == rgba.len() && wrong.is_none(),
        "{path}: the pixels differ, first at byte {wrong:?}"
    );
}

fn json(text: &str) -> Vec<u8> {
    text.as_bytes().to_vec()
}

fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() {
                ABC[(n >> (18 - 6 * i) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

/// The bytes of the PNG inside a multipart upload.
fn uploaded_png(body: &[u8]) -> Vec<u8> {
    let start = body.windows(4).position(|w| w == b"\x89PNG").unwrap();
    let end = body.windows(4).rposition(|w| w == b"\r\n--").unwrap();
    body[start..end].to_vec()
}

/// A fake ComfyUI. What it does is chosen by words in the prompt it is sent:
/// `slow` never finishes, `broken` fails in a node, `garbled` hands over a
/// file that is not a PNG, and `refuse` is refused when it is sent.
fn fake_comfyui(picture: Vec<u8>) -> Fake {
    Fake::start(move |request, before| {
        let posted = before
            .iter()
            .rev()
            .find(|r| r.path == "/prompt")
            .map(Request::text)
            .unwrap_or_default();
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/object_info/CheckpointLoaderSimple") => (
                200,
                json(
                    r#"{"CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [["v1-5-pruned-emaonly.safetensors", "xl.safetensors"], {}]}}}}"#,
                ),
            ),
            ("POST", "/prompt") if request.text().contains("refuse") => (
                400,
                json(
                    r#"{"error": {"type": "prompt_outputs_failed_validation", "message": "Prompt outputs failed validation", "details": "", "extra_info": {}}, "node_errors": {"3": {"errors": [{"type": "value_not_in_list", "message": "Value not in list", "details": "sampler_name: 'refuse' not in [...]", "extra_info": {}}], "dependent_outputs": [], "class_type": "KSampler"}}}"#,
                ),
            ),
            ("POST", "/prompt") => {
                let id = request
                    .text()
                    .split("\"prompt_id\": \"")
                    .nth(1)
                    .unwrap()
                    .split('"')
                    .next()
                    .unwrap()
                    .to_string();
                (
                    200,
                    json(&format!(
                        r#"{{"prompt_id": "{id}", "number": 1, "node_errors": {{}}}}"#
                    )),
                )
            }
            ("GET", "/queue") => (200, json(r#"{"queue_running": [], "queue_pending": []}"#)),
            ("POST", "/queue" | "/interrupt") => (200, Vec::new()),
            ("POST", "/upload/image") => (
                200,
                json(r#"{"name": "up.png", "subfolder": "oj", "type": "input"}"#),
            ),
            ("GET", path) if path.starts_with("/history/") => {
                let id = &path["/history/".len()..];
                let asked = before
                    .iter()
                    .filter(|r| r.path.starts_with("/history/"))
                    .count();
                if posted.contains("slow") || asked == 0 {
                    return (200, json("{}"));
                }
                if posted.contains("broken") {
                    return (
                        200,
                        json(&format!(
                            r#"{{"{id}": {{"prompt": [], "outputs": {{}}, "status": {{"status_str": "error", "completed": false, "messages": [["execution_start", {{}}], ["execution_error", {{"node_id": "3", "node_type": "KSampler", "exception_message": "CUDA out of memory\n", "exception_type": "RuntimeError"}}]]}}}}}}"#
                        )),
                    );
                }
                (
                    200,
                    json(&format!(
                        r#"{{"{id}": {{"prompt": [], "outputs": {{"12": {{"images": [{{"filename": "p.png", "subfolder": "", "type": "temp"}}]}}, "9": {{"images": [{{"filename": "openjammer_00001_.png", "subfolder": "", "type": "output"}}]}}}}, "status": {{"status_str": "success", "completed": true, "messages": []}}}}}}"#
                    )),
                )
            }
            ("GET", path) if path.starts_with("/view?") => {
                if !path.contains("filename=openjammer_00001_.png") || !path.contains("type=output")
                {
                    return (404, Vec::new());
                }
                if posted.contains("garbled") {
                    return (200, b"<html>not a picture</html>".to_vec());
                }
                // A picture in comes back as it went: the upload, unchanged.
                match before.iter().rev().find(|r| r.path == "/upload/image") {
                    Some(upload) if posted.contains("up.png") => (200, uploaded_png(&upload.body)),
                    _ => (200, picture.clone()),
                }
            }
            _ => (404, json("{}")),
        }
    })
}

fn rgb_to_rgba(rgb: &[u8]) -> Vec<u8> {
    rgb.chunks(3)
        .flat_map(|p| [p[0], p[1], p[2], 255])
        .collect()
}

#[test]
fn picture_comfyui_makes_a_picture_with_a_comfyui_server() {
    let scratch = Scratch::new("comfyui");
    let grants = scratch.path("grants");
    let granted = [("OJ_GRANTS", grants.as_str())];
    let (width, height) = (13, 7);
    let rgb = samples(width, height, 3, 1);
    let server = fake_comfyui(png(width, height, 2, 3, &rgb));
    let pictures = scratch.path("pictures");
    let shown = scratch.path("pictures/show.png");

    // The shipped example, pointed at the fake server.
    let example = std::fs::read_to_string(core_dir().join("examples/paint.oj")).unwrap();
    let patch = scratch.write(
        "paint.oj",
        &format!("{example}\nset gen.server \"{}\"\n", server.address()),
    );
    let render = |patch: &str| {
        oj_with(
            &granted,
            &["render", patch, "--seconds", "0.2", "--pictures", &pictures],
        )
    };

    let ran = render(&patch);
    assert!(!ran.ok);
    assert!(
        ran.err.contains("allow it with: oj grant picture.comfyui"),
        "{}",
        ran.err
    );
    let ran = oj_with(&granted, &["grant", "picture.comfyui", &patch]);
    assert!(
        ran.ok && ran.out.contains("needs net"),
        "{} {}",
        ran.out,
        ran.err
    );

    let ran = render(&patch);
    assert!(ran.ok, "{}", ran.err);
    assert!(
        !ran.err.contains(oj::confine::WORKER_UNCONFINED),
        "this system confines workers, so the worker ran confined: {}",
        ran.err
    );
    assert!(ran.out.contains("jobs: 1 ran"), "{}", ran.out);
    shows(&shown, width, height, &rgb_to_rgba(&rgb));
    // What was sent is the shipped text-to-image workflow, with the inputs
    // in their places and numbers as numbers.
    let seen = server.seen();
    let prompt = seen.iter().find(|r| r.path == "/prompt").unwrap().text();
    for part in [
        r#""ckpt_name": "v1-5-pruned-emaonly.safetensors""#,
        r#""text": "a lighthouse at dusk, oil painting""#,
        r#""seed": 7"#,
        r#""steps": 20"#,
        r#""width": 512"#,
        r#""denoise": 1"#,
        r#""class_type": "EmptyLatentImage""#,
    ] {
        assert!(prompt.contains(part), "{part} is not in {prompt}");
    }
    assert!(!prompt.contains('$'), "{prompt}");

    // A picture in is uploaded, put into the image-to-image workflow, and
    // here comes back as it went.
    server.forget();
    let patch = scratch.write(
        "again.oj",
        &format!(
            "node src picture.plasma seed=3 width=40 height=24\n\
             node gen picture.comfyui prompt=\"make it rain\" checkpoint=\"xl.safetensors\" strength=0.4 server=\"{}\"\n\
             node show picture.out\nnode was picture.out\n\
             wire src.picture -> gen.image\nwire gen.picture -> show.picture\nwire src.picture -> was.picture\n",
            server.address()
        ),
    );
    let ran = render(&patch);
    assert!(ran.ok, "{}", ran.err);
    let (w, h, plasma) = read_written(&scratch.path("pictures/was.png"));
    assert_eq!((w, h), (40, 24));
    // The picture went up and came back whole.
    shows(&shown, w as usize, h as usize, &plasma);
    let seen = server.seen();
    let prompt = seen.iter().find(|r| r.path == "/prompt").unwrap().text();
    for part in [
        r#""image": "oj/up.png""#,
        r#""denoise": 0.4"#,
        r#""class_type": "VAEEncode""#,
    ] {
        assert!(prompt.contains(part), "{part} is not in {prompt}");
    }

    // Each way of failing says what to do about it.
    let fails = |prompt: &str, more: &str| {
        let checkpoint = if more.contains("checkpoint=") {
            ""
        } else {
            "checkpoint=\"v1-5-pruned-emaonly.safetensors\""
        };
        let patch = scratch.write(
            "fail.oj",
            &format!(
                "node gen picture.comfyui prompt=\"{prompt}\" {checkpoint} server=\"{}\" {more}\n\
                 node show picture.out\nwire gen.picture -> show.picture\n",
                server.address()
            ),
        );
        let ran = render(&patch);
        assert!(!ran.ok, "{prompt} {more}: {}", ran.out);
        ran.err
    };
    let err = fails("a fox", "checkpoint=\"nope.ckpt\"");
    assert!(
        err.contains("ComfyUI has no checkpoint 'nope.ckpt'. It has: v1-5-pruned-emaonly.safetensors, xl.safetensors"),
        "{err}"
    );
    let err = fails("a fox", "checkpoint=\"\"");
    assert!(
        err.contains("name a checkpoint") && err.contains("xl.safetensors"),
        "{err}"
    );
    let err = fails("refuse", "");
    assert!(
        err.contains("ComfyUI refused the workflow: Prompt outputs failed validation; node 3 (KSampler): Value not in list"),
        "{err}"
    );
    let err = fails("broken", "");
    assert!(
        err.contains("ComfyUI failed the job in node 3 (KSampler): CUDA out of memory"),
        "{err}"
    );
    let err = fails("garbled", "");
    assert!(
        err.contains("ComfyUI's picture could not be read: the picture it sent is not a PNG"),
        "{err}"
    );
    server.forget();
    let err = fails("slow", "wait=1");
    assert!(err.contains("ComfyUI did not finish in 1 s"), "{err}");
    assert!(
        server
            .seen()
            .iter()
            .any(|r| r.path == "/queue" && r.method == "POST" && r.text().contains("delete")),
        "a job that ran out of time is taken off the queue"
    );
    let err = fails("a fox", "workflow=\"../secret\"");
    assert!(err.contains("is not a plain name"), "{err}");
    let err = fails("a fox", "workflow=\"upscale\"");
    assert!(
        err.contains("there is no workflow 'upscale'") && err.contains("img2img, txt2img"),
        "{err}"
    );

    // A server that is not there.
    let gone = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = gone.local_addr().unwrap().to_string();
    drop(gone);
    let patch = scratch.write(
        "gone.oj",
        &format!("node gen picture.comfyui prompt=\"x\" checkpoint=\"a\" server=\"{address}\"\nnode show picture.out\nwire gen.picture -> show.picture\n"),
    );
    let ran = render(&patch);
    assert!(!ran.ok);
    assert!(
        ran.err.contains(&format!(
            "cannot reach ComfyUI at http://{address}: Connection refused"
        )),
        "{}",
        ran.err
    );
}

#[test]
fn picture_comfyui_runs_a_workflow_of_your_own() {
    let scratch = Scratch::new("workflow");
    let grants = scratch.path("grants");
    let granted = [("OJ_GRANTS", grants.as_str())];
    let rgb = samples(6, 6, 3, 2);
    let server = fake_comfyui(png(6, 6, 2, 3, &rgb));
    // The kind copied beside the patch, with a workflow of the person's own.
    let shipped = core_dir().join("kinds/picture.comfyui");
    let copy = scratch.0.join("kinds/picture.comfyui");
    for file in [
        "kind.oj",
        "README.md",
        "worker.py",
        "png.py",
        "talk.py",
        "workflows/txt2img.json",
        "workflows/img2img.json",
    ] {
        std::fs::create_dir_all(copy.join(file).parent().unwrap()).unwrap();
        std::fs::copy(shipped.join(file), copy.join(file)).unwrap();
    }
    scratch.write(
        "kinds/picture.comfyui/workflows/mine.json",
        r#"{"1": {"class_type": "MyModelLoader", "inputs": {"seed": "$seed", "say": "$prompt", "keep": "plain"}},
            "2": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}}}"#,
    );
    scratch.write(
        "kinds/picture.comfyui/workflows/typo.json",
        r#"{"1": {"class_type": "SaveImage", "inputs": {"seed": "$sed"}}}"#,
    );
    scratch.write(
        "kinds/picture.comfyui/workflows/saved.json",
        r#"{"nodes": [], "links": []}"#,
    );
    let patch = |workflow: &str| {
        scratch.write(
            "mine.oj",
            &format!(
                "node gen picture.comfyui prompt=\"tides\" seed=42 workflow=\"{workflow}\" server=\"{}\"\n\
                 node show picture.out\nwire gen.picture -> show.picture\n",
                server.address()
            ),
        )
    };
    let patch = patch("mine");
    assert!(oj_with(&granted, &["grant", "picture.comfyui", &patch]).ok);
    let pictures = scratch.path("pictures");
    let render = || {
        oj_with(
            &granted,
            &[
                "render",
                &patch,
                "--seconds",
                "0.2",
                "--pictures",
                &pictures,
            ],
        )
    };
    let ran = render();
    assert!(ran.ok, "{}", ran.err);
    shows(&scratch.path("pictures/show.png"), 6, 6, &rgb_to_rgba(&rgb));
    let seen = server.seen();
    let sent = seen.iter().find(|r| r.path == "/prompt").unwrap().text();
    assert!(
        sent.contains(r#""seed": 42, "say": "tides", "keep": "plain""#),
        "{sent}"
    );
    // It names no checkpoint, so none is asked for.
    assert!(!seen.iter().any(|r| r.path.starts_with("/object_info")));

    for (workflow, says) in [
        ("typo", "the workflow says '$sed', which is not one of"),
        ("saved", "is not in ComfyUI's API format"),
    ] {
        scratch.write(
            "mine.oj",
            &std::fs::read_to_string(&patch)
                .unwrap()
                .replace("\"mine\"", &format!("\"{workflow}\"")),
        );
        let ran = render();
        assert!(!ran.ok && ran.err.contains(says), "{workflow}: {}", ran.err);
        scratch.write(
            "mine.oj",
            &std::fs::read_to_string(&patch)
                .unwrap()
                .replace(&format!("\"{workflow}\""), "\"mine\""),
        );
    }
}

#[test]
fn picture_openai_makes_a_picture_with_an_images_endpoint() {
    let scratch = Scratch::new("openai");
    let grants = scratch.path("grants");
    let (width, height) = (9, 11);
    let rgba = samples(width, height, 4, 3);
    let grey = samples(5, 4, 1, 4);
    let made = png(width, height, 6, 4, &rgba);
    let linked = png(5, 4, 0, 1, &grey);
    let port = Arc::new(Mutex::new(0u16));
    let known = port.clone();
    let server = Fake::start(move |request, _| {
        let body = request.text();
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/files/grey.png") => (200, linked.clone()),
            ("POST", "/v1/images/generations") => {
                if request.header("authorization") != Some("Bearer sk-test") {
                    return (
                        401,
                        json(
                            r#"{"error": {"message": "Incorrect API key provided.", "type": "invalid_request_error"}}"#,
                        ),
                    );
                }
                if body.contains("credit") {
                    return (
                        429,
                        json(r#"{"error": {"message": "You exceeded your current quota."}}"#),
                    );
                }
                if body.contains("jpeg") {
                    return (
                        200,
                        json(&format!(
                            r#"{{"data": [{{"b64_json": "{}"}}]}}"#,
                            base64(b"\xff\xd8\xff\xe0 jfif")
                        )),
                    );
                }
                if body.contains("link") {
                    let port = *known.lock().unwrap();
                    return (
                        200,
                        json(&format!(
                            r#"{{"created": 1, "data": [{{"url": "http://127.0.0.1:{port}/files/grey.png"}}]}}"#
                        )),
                    );
                }
                (
                    200,
                    json(&format!(
                        r#"{{"created": 1, "data": [{{"b64_json": "{}"}}]}}"#,
                        base64(&made)
                    )),
                )
            }
            _ => (404, json(r#"{"error": {"message": "not here"}}"#)),
        }
    });
    *port.lock().unwrap() = server.port;
    let url = format!("http://{}/v1", server.address());
    let pictures = scratch.path("pictures");
    let write = |prompt: &str| {
        scratch.write(
            "gen.oj",
            &format!(
                "node gen picture.openai prompt=\"{prompt}\" width=1536 url=\"{url}\"\n\
                 node show picture.out\nwire gen.picture -> show.picture\n"
            ),
        )
    };
    let patch = write("a quiet harbour");
    let run = |key: &str| {
        let mut env = vec![("OJ_GRANTS", grants.as_str())];
        if !key.is_empty() {
            env.push(("OPENAI_API_KEY", key));
        }
        oj_with(
            &env,
            &[
                "render",
                &patch,
                "--seconds",
                "0.2",
                "--pictures",
                &pictures,
            ],
        )
    };
    let ran = run("sk-test");
    assert!(
        ran.err.contains("allow it with: oj grant picture.openai"),
        "{}",
        ran.err
    );
    let ran = oj_with(
        &[("OJ_GRANTS", &grants)],
        &["grant", "picture.openai", &patch],
    );
    assert!(
        ran.ok && ran.out.contains("needs env OPENAI_API_KEY"),
        "{}",
        ran.out
    );

    let ran = run("sk-test");
    assert!(ran.ok, "{}", ran.err);
    let shown = scratch.path("pictures/show.png");
    shows(&shown, width, height, &rgba);
    let seen = server.seen();
    let sent = seen.last().unwrap().text();
    assert!(
        sent.contains(r#""model": "gpt-image-1""#)
            && sent.contains(r#""prompt": "a quiet harbour""#)
            && sent.contains(r#""size": "1536x1024""#)
            && !sent.contains("response_format"),
        "{sent}"
    );

    // A picture given as a link is fetched; a grey one comes out grey.
    write("link please");
    let ran = run("sk-test");
    assert!(ran.ok, "{}", ran.err);
    let expected: Vec<u8> = grey.iter().flat_map(|g| [*g, *g, *g, 255]).collect();
    shows(&shown, 5, 4, &expected);

    write("a quiet harbour");
    let ran = run("");
    assert!(
        !ran.ok && ran.err.contains("set OPENAI_API_KEY to your key"),
        "{}",
        ran.err
    );
    let ran = run("sk-wrong");
    assert!(
        ran.err.contains(
            "the service refused the key in OPENAI_API_KEY (HTTP 401): Incorrect API key provided."
        ),
        "{}",
        ran.err
    );
    write("no credit");
    let ran = run("sk-test");
    assert!(
        ran.err
            .contains("(HTTP 429): You exceeded your current quota."),
        "{}",
        ran.err
    );
    write("jpeg");
    let ran = run("sk-test");
    assert!(
        ran.err
            .contains("the service's picture could not be read: the picture it sent is a JPEG"),
        "{}",
        ran.err
    );
    drop(server);
    let gone = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = gone.local_addr().unwrap().to_string();
    drop(gone);
    scratch.write(
        "gen.oj",
        &format!("node gen picture.openai prompt=\"x\" url=\"http://{address}/v1\"\nnode show picture.out\nwire gen.picture -> show.picture\n"),
    );
    let ran = run("sk-test");
    assert!(
        ran.err.contains(&format!(
            "cannot reach the images service at http://{address}"
        )),
        "{}",
        ran.err
    );
}

#[test]
fn the_image_kinds_share_one_copy_of_their_helpers() {
    let kinds = core_dir().join("kinds");
    for file in ["png.py", "talk.py"] {
        assert!(
            std::fs::read(kinds.join("picture.comfyui").join(file)).unwrap()
                == std::fs::read(kinds.join("picture.openai").join(file)).unwrap(),
            "{file} differs between picture.comfyui and picture.openai"
        );
    }
}
