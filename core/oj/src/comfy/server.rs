//! Talking to a ComfyUI server: plain HTTP, and its WebSocket for what it
//! says while it works.
//!
//! ComfyUI listens on this computer or on one in the same room, so there is
//! no TLS here: an `https` address is refused with a sentence that says so.

use serde_json::Value;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Where a ComfyUI listens when nobody says otherwise: the program's own
/// door, and the desktop app's.
pub const USUAL: [&str; 2] = ["127.0.0.1:8188", "127.0.0.1:8000"];

/// The file in the index that holds the address of the server found last.
pub const FOUND: &str = "server";

/// The most bytes of an answer.
const MOST: usize = oj_core::abi::MAX_BLOB;
/// The most bytes of an answer's head.
const MOST_HEAD: usize = 64 * 1024;
/// How long a server on this computer may take to open a connection.
const DOOR: Duration = Duration::from_secs(4);

/// Where a person says their ComfyUI is, one address in a file:
/// `~/.config/openjammer/comfyui`. `OJ_COMFYUI` holds the address itself.
pub fn setting() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(Path::new(&home).join(".config/openjammer/comfyui"))
}

/// The addresses to try: the one that was set, or else the usual ones.
pub fn addresses() -> Vec<String> {
    let set = std::env::var("OJ_COMFYUI")
        .ok()
        .or_else(|| std::fs::read_to_string(setting()?).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty());
    match set {
        Some(address) => vec![address],
        None => USUAL.map(String::from).to_vec(),
    }
}

/// A ComfyUI server.
#[derive(Debug, Clone, PartialEq)]
pub struct Server {
    host: String,
    port: u16,
    /// What its paths start with, when it lies behind another server.
    base: String,
}

impl std::fmt::Display for Server {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}:{}{}", self.host, self.port, self.base)
    }
}

/// An answer: its status and its bytes.
pub type Answer = (u16, Vec<u8>);

impl Server {
    /// Read an address: `host`, `host:port`, or `http://host:port/path`.
    pub fn at(address: &str) -> Result<Server, String> {
        let address = address.trim();
        let rest = match address.split_once("://") {
            None => address,
            Some(("http", rest)) => rest,
            Some(("https", _)) => {
                return Err(format!(
                    "{address} is an https address, which is not taken yet: use one that starts with http"
                ))
            }
            Some(_) => return Err(format!("'{address}' is not the address of a ComfyUI")),
        };
        let (door, path) = rest.split_once('/').unwrap_or((rest, ""));
        let (host, port) = match door.rsplit_once(':') {
            Some((host, port)) if !port.contains(']') => {
                let port = port.parse();
                (
                    host,
                    port.map_err(|_| format!("'{address}' has no port a server can have"))?,
                )
            }
            _ => (door, 8188),
        };
        let plain = |c: char| c.is_ascii_graphic() && !matches!(c, '@' | '?' | '#' | '\\');
        if host.is_empty() || !rest.chars().all(plain) {
            return Err(format!("'{address}' is not the address of a ComfyUI"));
        }
        let path = path.trim_end_matches('/');
        Ok(Server {
            host: host.to_string(),
            port,
            base: match path.is_empty() {
                true => String::new(),
                false => format!("/{path}"),
            },
        })
    }

    /// The server as a browser names it.
    pub(super) fn door(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    /// The path there of what is called `rest` beside its page.
    pub(super) fn path(&self, rest: &str) -> String {
        format!("{}/{rest}", self.base)
    }

    pub(super) fn open(&self, until: Instant) -> Result<TcpStream, String> {
        let away = || format!("ComfyUI is not running at {self}");
        let host = self.host.trim_matches(['[', ']']);
        let doors = (host, self.port).to_socket_addrs().map_err(|_| away())?;
        let patience = left(until)?.min(DOOR);
        let mut opened = doors.filter_map(|door| TcpStream::connect_timeout(&door, patience).ok());
        opened.next().ok_or_else(away)
    }

    /// Ask one thing. `body` is what is sent, with its type.
    pub fn ask(
        &self,
        method: &str,
        path: &str,
        body: Option<(&str, &[u8])>,
        until: Instant,
    ) -> Result<Answer, String> {
        let mut stream = self.open(until)?;
        let lost = |e: std::io::Error| format!("ComfyUI at {self} stopped answering ({e})");
        let mut head = format!(
            "{method} {}{path} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\nAccept: */*\r\n",
            self.base, self.host, self.port
        );
        if let Some((kind, bytes)) = body {
            head.push_str(&format!(
                "Content-Type: {kind}\r\nContent-Length: {}\r\n",
                bytes.len()
            ));
        }
        head.push_str("\r\n");
        stream.set_write_timeout(Some(left(until)?)).map_err(lost)?;
        stream.write_all(head.as_bytes()).map_err(lost)?;
        stream
            .write_all(body.map_or(&[], |(_, b)| b))
            .map_err(lost)?;
        let mut from = Incoming {
            stream,
            ready: Vec::new(),
        };
        let head = from.head(until).map_err(lost)?;
        let status = head
            .status
            .ok_or_else(|| format!("{self} is not a ComfyUI"))?;
        let body = from.body(&head, until).map_err(lost)?;
        Ok((status, body))
    }

    /// Ask for something, which must be there.
    pub fn get(&self, path: &str, until: Instant) -> Result<Vec<u8>, String> {
        match self.ask("GET", path, None, until)? {
            (200, body) => Ok(body),
            (status, _) => Err(format!("ComfyUI at {self} answered {status} for {path}")),
        }
    }

    /// Ask for something that is JSON.
    pub fn json(&self, path: &str, until: Instant) -> Result<Value, String> {
        let body = self.get(path, until)?;
        serde_json::from_slice(&body).map_err(|_| format!("{self} is not a ComfyUI"))
    }

    /// Hand the server a file for a workflow to read. It is named after its
    /// contents, so that the same one is kept once. Returns the name a
    /// loading node takes.
    pub fn upload(&self, bytes: &[u8], ending: &str, until: Instant) -> Result<String, String> {
        let hash = crate::hash::hex(&crate::hash::of(bytes));
        let name = format!("{}.{ending}", &hash[..24]);
        let mark = format!("oj{}", &hash[24..56]);
        let mut body = Vec::with_capacity(bytes.len() + 600);
        for (key, value) in [
            ("type", "input"),
            ("subfolder", "openjammer"),
            ("overwrite", "true"),
        ] {
            body.extend_from_slice(
                format!(
                    "--{mark}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
                )
                .as_bytes(),
            );
        }
        body.extend_from_slice(
            format!(
                "--{mark}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n\
                 Content-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{mark}--\r\n").as_bytes());
        let kind = format!("multipart/form-data; boundary={mark}");
        match self.ask("POST", "/upload/image", Some((&kind, &body)), until)? {
            (200, _) => Ok(format!("openjammer/{name}")),
            (413, _) => Err("the file is larger than ComfyUI takes (its --max-upload-size)".into()),
            (status, _) => Err(format!("ComfyUI did not take a file ({status})")),
        }
    }

    /// Listen to what the server says to the client named `client`.
    pub fn listen(&self, client: &str, until: Instant) -> Result<Ears, String> {
        let mut stream = self.open(until)?;
        let key = oj_core::base64::encode(&crate::hash::of(client.as_bytes())[..16]);
        let deaf = || format!("ComfyUI at {self} does not say how its work goes");
        let ask = format!(
            "GET {}/ws?clientId={client} HTTP/1.1\r\nHost: {}:{}\r\nUpgrade: websocket\r\n\
             Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n",
            self.base, self.host, self.port
        );
        stream.write_all(ask.as_bytes()).map_err(|_| deaf())?;
        let mut from = Incoming {
            stream,
            ready: Vec::new(),
        };
        let head = from.head(until).map_err(|_| deaf())?;
        let agreed = head.field("sec-websocket-accept") == Some(&crate::ws::accept_key(&key));
        match head.status == Some(101) && agreed {
            true => Ok(Ears { from, part: None }),
            false => Err(deaf()),
        }
    }
}

/// The time left until `until`; an error once it has passed.
fn left(until: Instant) -> Result<Duration, String> {
    let left = until.saturating_duration_since(Instant::now());
    match left.is_zero() {
        true => Err("ComfyUI took too long to answer".to_string()),
        false => Ok(left),
    }
}

/// Text as a part of a path or a query.
pub fn escaped(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            byte => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// The head of an answer, or of a question (which has no status).
pub(super) struct Head {
    /// Its first line as it came.
    pub(super) first: String,
    pub(super) status: Option<u16>,
    /// Its fields, the names in small letters.
    pub(super) fields: Vec<(String, String)>,
}

impl Head {
    pub(super) fn field(&self, name: &str) -> Option<&String> {
        self.fields.iter().find(|(n, _)| n == name).map(|(_, v)| v)
    }
}

/// What comes from the server, with what was read too far.
pub(super) struct Incoming {
    pub(super) stream: TcpStream,
    pub(super) ready: Vec<u8>,
}

fn broken(why: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, why.to_string())
}

fn is_late(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::{TimedOut, WouldBlock};
    matches!(e.kind(), TimedOut | WouldBlock)
}

impl Incoming {
    /// Read some more, waiting at most until `until`. `false` is the end.
    fn more(&mut self, until: Instant) -> std::io::Result<bool> {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        let mut piece = [0u8; 64 * 1024];
        loop {
            match self.stream.read(&mut piece) {
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
                Ok(n) => {
                    self.ready.extend_from_slice(&piece[..n]);
                    return Ok(n > 0);
                }
            }
        }
    }

    /// Take the next `n` bytes.
    fn take(&mut self, n: usize, until: Instant) -> std::io::Result<Vec<u8>> {
        while self.ready.len() < n {
            if !self.more(until)? {
                return Err(broken("the answer was cut short"));
            }
        }
        let rest = self.ready.split_off(n);
        Ok(std::mem::replace(&mut self.ready, rest))
    }

    /// Take everything up to `mark`, and drop the mark.
    fn before(&mut self, mark: &[u8], until: Instant) -> std::io::Result<Vec<u8>> {
        let mut looked = 0;
        loop {
            let from = looked.min(self.ready.len());
            let found = self.ready[from..]
                .windows(mark.len())
                .position(|w| w == mark);
            if let Some(at) = found {
                let taken = self.take(from + at, until)?;
                self.take(mark.len(), until)?;
                return Ok(taken);
            }
            if self.ready.len() > MOST_HEAD {
                return Err(broken("the answer's head is too long"));
            }
            looked = self.ready.len().saturating_sub(mark.len());
            if !self.more(until)? {
                return Err(broken("the answer was cut short"));
            }
        }
    }

    pub(super) fn head(&mut self, until: Instant) -> std::io::Result<Head> {
        let text = self.before(b"\r\n\r\n", until)?;
        let text = String::from_utf8_lossy(&text);
        let mut lines = text.split("\r\n");
        let first = lines.next().unwrap_or("");
        let status = first
            .strip_prefix("HTTP/1.")
            .and_then(|rest| rest.get(2..5)?.parse().ok());
        let fields = lines.filter_map(|line| line.split_once(':'));
        Ok(Head {
            first: first.to_string(),
            status,
            fields: fields
                .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()))
                .collect(),
        })
    }

    pub(super) fn body(&mut self, head: &Head, until: Instant) -> std::io::Result<Vec<u8>> {
        let too_long = || broken("the answer is too large");
        if head
            .field("transfer-encoding")
            .is_some_and(|v| v.eq_ignore_ascii_case("chunked"))
        {
            let mut body = Vec::new();
            loop {
                let line = self.before(b"\r\n", until)?;
                let line = String::from_utf8_lossy(&line);
                let size = line.split(';').next().unwrap_or("").trim();
                let size = usize::from_str_radix(size, 16).map_err(|_| broken("a bad chunk"))?;
                if size > MOST || body.len() + size > MOST {
                    return Err(too_long());
                }
                if size == 0 {
                    return Ok(body);
                }
                body.extend_from_slice(&self.take(size, until)?);
                self.take(2, until)?;
            }
        }
        if let Some(length) = head.field("content-length") {
            let length: usize = length.parse().map_err(|_| broken("a bad length"))?;
            return match length > MOST {
                true => Err(too_long()),
                false => self.take(length, until),
            };
        }
        while self.more(until)? {
            if self.ready.len() > MOST {
                return Err(too_long());
            }
        }
        Ok(std::mem::take(&mut self.ready))
    }
}

/// What the server says while it works.
pub struct Ears {
    from: Incoming,
    /// The kind of a message that came in pieces, and what came of it.
    part: Option<(u8, Vec<u8>)>,
}

/// One thing the server said.
#[derive(Debug)]
pub enum Said {
    /// News, such as `{"type": "progress", "data": {…}}`.
    News(Value),
    /// A picture of the work so far, as the bytes of its file.
    Look(Vec<u8>),
    /// Nothing yet.
    Nothing,
}

impl Ears {
    /// The next thing the server says, or [`Said::Nothing`] by `until`.
    pub fn hear(&mut self, until: Instant) -> std::io::Result<Said> {
        loop {
            // A frame is taken whole or left where it is: a wait that ends in
            // the middle of one loses nothing.
            let frame = match self.frame(until) {
                Err(e) if is_late(&e) => return Ok(Said::Nothing),
                other => other?,
            };
            let (last, opcode, payload) = frame;
            let whole = match opcode {
                8 => return Err(broken("the server closed")),
                9 => {
                    self.pong(&payload)?;
                    continue;
                }
                0 => match &mut self.part {
                    Some((_, so_far)) => {
                        if so_far.len() + payload.len() > MOST {
                            return Err(broken("a message that is too long"));
                        }
                        so_far.extend_from_slice(&payload);
                        last.then(|| self.part.take()).flatten()
                    }
                    None => return Err(broken("the end of a message that did not start")),
                },
                1 | 2 if last => Some((opcode, payload)),
                1 | 2 => {
                    self.part = Some((opcode, payload));
                    None
                }
                _ => continue,
            };
            match whole {
                Some((1, text)) => match serde_json::from_slice(&text) {
                    Ok(news) => return Ok(Said::News(news)),
                    Err(_) => continue,
                },
                // Four bytes that say it is a picture, four that say which
                // format, and the picture's file.
                Some((_, bytes)) if bytes.get(..4) == Some(&[0, 0, 0, 1]) => {
                    return Ok(Said::Look(bytes.get(8..).unwrap_or(&[]).to_vec()))
                }
                _ => continue,
            }
        }
    }

    fn frame(&mut self, until: Instant) -> std::io::Result<(bool, u8, Vec<u8>)> {
        self.fill(2, until)?;
        let (first, second) = (self.from.ready[0], self.from.ready[1]);
        if second & 0x80 != 0 || first & 0x70 != 0 {
            return Err(broken("a frame no server sends"));
        }
        let (at, size) = match second & 0x7f {
            126 => {
                self.fill(4, until)?;
                let ready = &self.from.ready;
                (4, usize::from(u16::from_be_bytes([ready[2], ready[3]])))
            }
            127 => {
                self.fill(10, until)?;
                let size = self.from.ready[2..10]
                    .iter()
                    .fold(0u64, |n, b| (n << 8) | u64::from(*b));
                (10, usize::try_from(size).unwrap_or(usize::MAX))
            }
            size => (2, usize::from(size)),
        };
        if size > MOST {
            return Err(broken("a message that is too long"));
        }
        self.fill(at + size, until)?;
        let mut frame = self.from.take(at + size, until)?;
        Ok((first & 0x80 != 0, first & 0x0f, frame.split_off(at)))
    }

    /// Have `n` bytes ready, and take none of them.
    fn fill(&mut self, n: usize, until: Instant) -> std::io::Result<()> {
        while self.from.ready.len() < n {
            if !self.from.more(until)? {
                return Err(broken("the server went away"));
            }
        }
        Ok(())
    }

    /// Answer a ping. A client masks what it sends; the mask hides nothing
    /// on a connection that carries nothing else of ours.
    fn pong(&mut self, payload: &[u8]) -> std::io::Result<()> {
        if payload.len() > 125 {
            return Err(broken("a ping that is too long"));
        }
        let mask = [0x4f, 0x4a, 0x21, 0x7c];
        let mut frame = vec![0x8a, 0x80 | payload.len() as u8];
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
        self.from.stream.write_all(&frame)
    }
}
