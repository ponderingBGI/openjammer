//! The way into ComfyUI's own canvas: its page, inside ours.
//!
//! ComfyUI answers no page of another site, which is right: such a page could
//! make it run things. So the engine keeps a gate of its own on this computer
//! that hands on what is asked of it to the person's ComfyUI, and answers
//! only to who knows the word its address holds. A web page elsewhere does
//! not know it, and is told nothing, not even that something is there.
//!
//! Nothing is installed in ComfyUI. The page is as the server gives it, with
//! one script more ([`SCRIPT`]) that opens the workflow our page names. The
//! gate is a site of its own (another port), so what runs in ComfyUI's page
//! cannot reach into Openjammer's.

use super::server::{Head, Incoming, Server};
use std::io::Write;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What is added to ComfyUI's page.
const SCRIPT: &str = include_str!("inside.js");
/// Its name beside the page.
const SCRIPT_NAME: &str = "openjammer-inside.js";
/// The folder beside the page that holds the workflows of the kinds.
const WORKFLOWS: &str = "openjammer-workflow/";

/// The most connections at once: a page asks for a hundred files, a few at a
/// time, and holds one open to hear how the work goes.
const MOST_AT_ONCE: usize = 128;
/// How long a client may take to say what it wants, and the server to begin
/// to answer (it may be loading a model, and answers late then).
const TO_ASK: Duration = Duration::from_secs(20);
const TO_ANSWER: Duration = Duration::from_secs(120);

/// The gate, open for as long as this program runs.
pub struct Gate {
    address: String,
    to: Arc<Mutex<Server>>,
}

struct Inside {
    /// `127.0.0.1:<port>`, as a browser names it.
    host: String,
    /// `/<word>/`, what every path begins with.
    start: String,
    to: Arc<Mutex<Server>>,
    /// The folders of kinds whose workflows are given too, the first that has one.
    kinds: Vec<PathBuf>,
}

impl Gate {
    /// Open a gate to `server` that answers to who knows `word`.
    pub fn open(server: Server, word: &str, kinds: Vec<PathBuf>) -> std::io::Result<Gate> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let host = listener.local_addr()?.to_string();
        let start = format!("/{word}/");
        let to = Arc::new(Mutex::new(server));
        let gate = Gate {
            address: format!("http://{host}{start}"),
            to: to.clone(),
        };
        let inside = Arc::new(Inside {
            host,
            start,
            to,
            kinds,
        });
        std::thread::spawn(move || {
            let busy = Arc::new(AtomicUsize::new(0));
            for client in listener.incoming() {
                let Ok(client) = client else {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                };
                if busy.load(Ordering::Relaxed) >= MOST_AT_ONCE {
                    continue;
                }
                busy.fetch_add(1, Ordering::Relaxed);
                let (inside, busy) = (inside.clone(), busy.clone());
                std::thread::spawn(move || {
                    // A connection that breaks is the browser's to try again.
                    let _ = inside.serve(client);
                    busy.fetch_sub(1, Ordering::Relaxed);
                });
            }
        });
        Ok(gate)
    }

    /// The address of ComfyUI's page, through the gate.
    pub fn address(&self) -> &str {
        &self.address
    }

    /// The person's ComfyUI is another one now.
    pub fn lead_to(&self, server: Server) {
        *self.to.lock().unwrap_or_else(|e| e.into_inner()) = server;
    }
}

/// Fields that speak of the one connection, or of where the asker is: the
/// server is asked by us, on a connection of ours. The cookies of a browser
/// are of every program on this computer, and no business of a server that
/// may be on another one.
const OURS: [&str; 9] = [
    "host",
    "origin",
    "referer",
    "cookie",
    "connection",
    "keep-alive",
    "proxy-connection",
    "sec-fetch-site",
    "expect",
];

/// Openjammer's page is isolated from other sites, for its sound, and a
/// browser shows in it only a page that is so too. Pictures ComfyUI shows from
/// elsewhere still load, asked for without cookies. Its workers need it said too.
const ISOLATED: &str = "Cross-Origin-Embedder-Policy: credentialless\r\n";
/// Only the page itself may be shown in one of another site.
const SHOWN: &str = "Cross-Origin-Resource-Policy: cross-origin\r\n";

impl Inside {
    fn serve(&self, client: TcpStream) -> std::io::Result<()> {
        client.set_nodelay(true)?;
        client.set_write_timeout(Some(TO_ANSWER))?;
        let mut from = Incoming {
            stream: client,
            ready: Vec::new(),
        };
        let asked = from.head(Instant::now() + TO_ASK)?;
        let mut words = asked.first.split(' ');
        let (method, path) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
        let known = path.strip_prefix(self.start.as_str());
        let Some(rest) = known.filter(|_| self.is_ours(&asked)) else {
            return say(&mut from.stream, 404, "text/plain", b"");
        };
        if method == "GET" && rest == SCRIPT_NAME {
            return say(&mut from.stream, 200, "text/javascript", SCRIPT.as_bytes());
        }
        if let Some(id) = rest.strip_prefix(WORKFLOWS) {
            return match self.workflow(id) {
                Some(bytes) => say(&mut from.stream, 200, "application/json", &bytes),
                None => say(&mut from.stream, 404, "text/plain", b""),
            };
        }
        self.hand_on(from, &asked, method, rest)
    }

    /// Whether a question comes from the page we showed. The word says so
    /// already; this holds should the word ever be seen by another page:
    /// such a page may show ComfyUI, and ask nothing of it.
    fn is_ours(&self, asked: &Head) -> bool {
        let to_us = asked.field("host") == Some(&self.host);
        let elsewhere = asked
            .field("sec-fetch-site")
            .is_some_and(|site| site != "same-origin" && site != "none");
        let shows = asked
            .field("sec-fetch-mode")
            .is_some_and(|m| m == "navigate");
        to_us && (!elsewhere || shows)
    }

    /// The workflow of a kind, as ComfyUI saved it.
    fn workflow(&self, id: &str) -> Option<Vec<u8>> {
        let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
        let name = id.strip_prefix(super::PREFIX)?;
        if name.is_empty() || !name.chars().all(plain) {
            return None;
        }
        self.kinds.iter().find_map(|kinds| {
            let file = kinds.join(id).join(super::WORKFLOW).canonicalize().ok()?;
            // A patch of somebody else may hold a link to anywhere.
            let within = file.starts_with(kinds.canonicalize().ok()?);
            within.then(|| std::fs::read(file).ok())?
        })
    }

    fn hand_on(
        &self,
        mut from: Incoming,
        asked: &Head,
        method: &str,
        rest: &str,
    ) -> std::io::Result<()> {
        let server = self.to.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let talks = asked
            .field("upgrade")
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
        let page = method == "GET" && matches!(rest.split('?').next(), Some("" | "index.html"));
        let mut head = format!(
            "{method} {} HTTP/1.1\r\nHost: {}\r\nConnection: {}\r\n",
            server.path(rest),
            server.door(),
            if talks { "Upgrade" } else { "close" },
        );
        for (name, value) in &asked.fields {
            // The page is changed on its way, so it comes as plain text, and whole.
            let whole = page && matches!(name.as_str(), "accept-encoding" | "range")
                || page && name.starts_with("if-");
            if !OURS.contains(&name.as_str()) && !whole {
                head.push_str(&format!("{name}: {value}\r\n"));
            }
        }
        head.push_str("\r\n");
        let up = match server.open(Instant::now() + TO_ASK) {
            Ok(up) => up,
            Err(why) => return say(&mut from.stream, 502, "text/plain", why.as_bytes()),
        };
        up.set_nodelay(true)?;
        let mut up = Incoming {
            stream: up,
            ready: Vec::new(),
        };
        up.stream.write_all(head.as_bytes())?;
        up.stream.write_all(&std::mem::take(&mut from.ready))?;

        // What the client still sends goes up on a thread of its own.
        let (mut client, mut server) = (from.stream.try_clone()?, up.stream.try_clone()?);
        client.set_read_timeout(None)?;
        let sending = std::thread::spawn(move || {
            let _ = std::io::copy(&mut client, &mut server);
            // A page that went away stops hearing, so the server's side ends too.
            let _ = server.shutdown(Shutdown::Both);
        });
        let answered = self.answer(&mut from.stream, &mut up, page, talks);
        let _ = from.stream.shutdown(Shutdown::Both);
        let _ = up.stream.shutdown(Shutdown::Both);
        let _ = sending.join();
        answered
    }

    fn answer(
        &self,
        client: &mut TcpStream,
        up: &mut Incoming,
        page: bool,
        talks: bool,
    ) -> std::io::Result<()> {
        let until = Instant::now() + TO_ANSWER;
        let head = up.head(until)?;
        let mut text = format!("{}\r\n", head.first);
        let changed = match page && head.status == Some(200) {
            true => Some(with_script(up.body(&head, until)?)),
            false => None,
        };
        for (name, value) in &head.fields {
            let gone = match name.as_str() {
                "connection" | "keep-alive" => !talks,
                "set-cookie" | "cross-origin-embedder-policy" => true,
                "cross-origin-resource-policy" => changed.is_some(),
                "content-length" | "transfer-encoding" | "etag" | "last-modified"
                | "accept-ranges" => changed.is_some(),
                _ => false,
            };
            if !gone {
                text.push_str(&format!("{name}: {value}\r\n"));
            }
        }
        if let Some(body) = &changed {
            text.push_str(&format!("content-length: {}\r\n{SHOWN}", body.len()));
        }
        if !talks {
            text.push_str("connection: close\r\n");
            text.push_str(ISOLATED);
        }
        text.push_str("\r\n");
        client.write_all(text.as_bytes())?;
        if let Some(body) = changed {
            return client.write_all(&body);
        }
        client.write_all(&std::mem::take(&mut up.ready))?;
        up.stream.set_read_timeout(None)?;
        std::io::copy(&mut up.stream, client).map(|_| ())
    }
}

/// ComfyUI's page with our script in it, the first of its scripts.
fn with_script(page: Vec<u8>) -> Vec<u8> {
    let tag = format!("<script src=\"./{SCRIPT_NAME}\"></script>");
    let at = page
        .windows(6)
        .position(|w| w.eq_ignore_ascii_case(b"<head>"))
        .map_or(0, |at| at + 6);
    let mut out = page;
    out.splice(at..at, tag.into_bytes());
    out
}

fn say(client: &mut TcpStream, status: u16, kind: &str, body: &[u8]) -> std::io::Result<()> {
    let word = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "Bad Gateway",
    };
    let head = format!(
        "HTTP/1.1 {status} {word}\r\nContent-Type: {kind}; charset=utf-8\r\nContent-Length: {}\r\n\
         X-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    client.write_all(head.as_bytes())?;
    client.write_all(body)?;
    client.shutdown(Shutdown::Write)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_goes_first_in_the_head() {
        let page = with_script(b"<!doctype html><html><HEAD><script src=a></script>".to_vec());
        let page = String::from_utf8(page).unwrap();
        assert!(
            page.contains("<HEAD><script src=\"./openjammer-inside.js\"></script><script src=a>"),
            "{page}"
        );
    }
}
