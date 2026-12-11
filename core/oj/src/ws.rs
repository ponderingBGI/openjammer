//! The WebSocket side of a door, for clients in a browser.
//!
//! Only what the engine's conversation needs of RFC 6455: the opening
//! handshake, text messages in both directions, ping, pong and close. A text
//! message from the client is one or more lines; every line the engine says
//! is one text message, also when the engine writes many lines at once. No
//! extension and no subprotocol is agreed.

use std::io::{Error, ErrorKind, Read, Result, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};

/// The longest opening request, in bytes.
const HEAD: usize = 8 * 1024;
/// The longest message a client may send, in bytes.
pub const MESSAGE: usize = 1 << 20;

fn sha1(bytes: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let mut data = bytes.to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&((bytes.len() as u64) * 8).to_be_bytes());
    for block in data.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (word, four) in w.iter_mut().zip(block.as_chunks::<4>().0) {
            *word = u32::from_be_bytes(*four);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let next = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
        }
        for (sum, part) in h.iter_mut().zip([a, b, c, d, e]) {
            *sum = sum.wrapping_add(part);
        }
    }
    let mut out = [0u8; 20];
    for (four, word) in out.as_chunks_mut::<4>().0.iter_mut().zip(h) {
        *four = word.to_be_bytes();
    }
    out
}

/// Bytes as base64 text, with padding.
pub fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for three in bytes.chunks(3) {
        let n = three
            .iter()
            .fold(0u32, |n, byte| (n << 8) | u32::from(*byte))
            << (8 * (3 - three.len()));
        for i in 0..4 {
            if i <= three.len() {
                out.push(LETTERS[(n >> (18 - 6 * i)) as usize & 63] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Bytes from base64 text with padding, as [`base64`] writes it. Nothing
/// for text that is not.
pub fn unbase64(text: &str) -> Option<Vec<u8>> {
    let letter = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let text = text.as_bytes();
    if !text.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let last = text.len() / 4;
    for (i, four) in text.as_chunks::<4>().0.iter().enumerate() {
        let pad = match (i + 1 == last, four) {
            (true, [_, _, b'=', b'=']) => 2,
            (true, [_, _, _, b'=']) => 1,
            _ => 0,
        };
        let mut n = 0;
        for c in &four[..4 - pad] {
            n = (n << 6) | letter(*c)?;
        }
        n <<= 6 * pad;
        out.extend_from_slice(&n.to_be_bytes()[1..4 - pad]);
    }
    Some(out)
}

/// What the server answers to a client's `Sec-WebSocket-Key`.
pub fn accept_key(key: &str) -> String {
    let mut joined = key.trim().as_bytes().to_vec();
    joined.extend_from_slice(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    base64(&sha1(&joined))
}

fn refused(why: &str) -> Error {
    Error::new(ErrorKind::InvalidData, why.to_string())
}

/// Whether a `Host` header names this computer. A page that reached the
/// door under another name was led here by a name server, and is turned away.
fn is_here(host: &str) -> bool {
    let name = match host.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or(""),
        None => host.rsplit_once(':').map_or(host, |(name, _)| name),
    };
    matches!(name, "127.0.0.1" | "localhost" | "::1")
}

/// Read a client's opening request and answer it: `true` when a WebSocket
/// conversation is open from here on. A plain request for a file of the
/// canvas is answered with the file, and that is all of it (`false`).
/// Anything else, and anything that did not ask this computer by its own
/// name, is answered with an error and refused.
pub fn handshake(stream: &mut TcpStream) -> Result<bool> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= HEAD || stream.read(&mut byte)? == 0 {
            return Err(refused("no opening request"));
        }
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head);
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let header = |name: &str| {
        head.split("\r\n").skip(1).find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
        })
    };
    let has = |name: &str, word: &str| {
        header(name).is_some_and(|value| {
            let mut parts = value.split(',');
            parts.any(|part| part.trim().eq_ignore_ascii_case(word))
        })
    };
    let key = header("Sec-WebSocket-Key").filter(|key| key.len() == 24);
    let fits = first.starts_with("GET ")
        && has("Upgrade", "websocket")
        && has("Connection", "upgrade")
        && header("Sec-WebSocket-Version") == Some("13")
        && header("Host").is_some_and(is_here);
    let Some(key) = key.filter(|_| fits) else {
        // A page asks for its files before it opens a conversation. They
        // hold no secret, and are still for this computer's own name only.
        let host = header("Host").filter(|host| is_here(host));
        let path = first
            .strip_prefix("GET ")
            .and_then(|rest| rest.split(' ').next());
        let plain = header("Upgrade").is_none();
        let file = path.filter(|_| plain).and_then(crate::canvas::file);
        if let (Some(host), Some(file)) = (host, file) {
            stream.write_all(&crate::canvas::answer(host, file))?;
            return Ok(false);
        }
        let _ = stream.write_all(
            b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return Err(refused("not a WebSocket opening for this computer"));
    };
    let answer = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Accept: {}\r\n\r\n",
        accept_key(key)
    );
    stream.write_all(answer.as_bytes())?;
    Ok(true)
}

/// Send one frame from the server, which is never masked.
fn send(stream: &Mutex<TcpStream>, opcode: u8, payload: &[u8]) -> Result<()> {
    let mut frame = vec![0x80 | opcode];
    match payload.len() {
        n @ 0..=125 => frame.push(n as u8),
        n @ 126..=0xFFFF => {
            frame.push(126);
            frame.extend_from_slice(&(n as u16).to_be_bytes());
        }
        n => {
            frame.push(127);
            frame.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    frame.extend_from_slice(payload);
    let mut stream = stream.lock().unwrap_or_else(|e| e.into_inner());
    stream.write_all(&frame).and_then(|()| stream.flush())
}

/// The reading half: the client's text messages as lines of bytes.
pub struct Reader {
    from: TcpStream,
    /// For answering a ping, shared with the writing half.
    to: Arc<Mutex<TcpStream>>,
    ready: Vec<u8>,
    given: usize,
}

/// The writing half: every flush sends what was written as one message.
pub struct Writer {
    to: Arc<Mutex<TcpStream>>,
    waiting: Vec<u8>,
}

/// Both halves of a connection whose handshake is done.
pub fn halves(stream: TcpStream) -> Result<(Reader, Writer)> {
    let to = Arc::new(Mutex::new(stream.try_clone()?));
    let reader = Reader {
        from: stream,
        to: to.clone(),
        ready: Vec::new(),
        given: 0,
    };
    let writer = Writer {
        to,
        waiting: Vec::new(),
    };
    Ok((reader, writer))
}

impl Reader {
    /// Read one whole message into `ready`, with a new line after it.
    /// `Ok(false)` is the end of the conversation.
    fn message(&mut self) -> Result<bool> {
        let mut text: Vec<u8> = Vec::new();
        let mut started = false;
        loop {
            let mut head = [0u8; 2];
            self.from.read_exact(&mut head)?;
            let (last, opcode) = (head[0] & 0x80 != 0, head[0] & 0x0F);
            // A client masks what it sends, and agreed on no extension.
            if head[1] & 0x80 == 0 || head[0] & 0x70 != 0 {
                return Err(refused("a frame that is not masked, or of an extension"));
            }
            let len = match head[1] & 0x7F {
                126 => {
                    let mut more = [0u8; 2];
                    self.from.read_exact(&mut more)?;
                    u64::from(u16::from_be_bytes(more))
                }
                127 => {
                    let mut more = [0u8; 8];
                    self.from.read_exact(&mut more)?;
                    u64::from_be_bytes(more)
                }
                n => u64::from(n),
            };
            if len > MESSAGE as u64 || text.len() as u64 + len > MESSAGE as u64 {
                return Err(refused("a message that is too long"));
            }
            let mut mask = [0u8; 4];
            self.from.read_exact(&mut mask)?;
            let mut payload = vec![0u8; len as usize];
            self.from.read_exact(&mut payload)?;
            for (i, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[i % 4];
            }
            match opcode {
                // Text, or more of a text that was started.
                1 if !started => started = true,
                0 if started => {}
                8 => {
                    let _ = send(&self.to, 8, &[]);
                    return Ok(false);
                }
                9 if last && len <= 125 => {
                    send(&self.to, 10, &payload)?;
                    continue;
                }
                10 if last => continue,
                _ => return Err(refused("a frame the engine does not take")),
            }
            text.extend_from_slice(&payload);
            if last {
                text.push(b'\n');
                self.ready = text;
                self.given = 0;
                return Ok(true);
            }
        }
    }
}

impl Read for Reader {
    fn read(&mut self, into: &mut [u8]) -> Result<usize> {
        if self.given == self.ready.len() && !self.message()? {
            return Ok(0);
        }
        let n = into.len().min(self.ready.len() - self.given);
        into[..n].copy_from_slice(&self.ready[self.given..self.given + n]);
        self.given += n;
        Ok(n)
    }
}

impl Write for Writer {
    fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        self.waiting.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    /// Send what was written as text messages, one for each line.
    fn flush(&mut self) -> Result<()> {
        let message = std::mem::take(&mut self.waiting);
        let text = message.strip_suffix(b"\n").unwrap_or(&message);
        text.split(|b| *b == b'\n')
            .try_for_each(|line| send(&self.to, 1, line))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_handshake_answer_is_the_one_the_standard_gives() {
        // The example of RFC 6455, section 1.3.
        assert_eq!(
            accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
        let hex = |bytes: [u8; 20]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(
            hex(sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(hex(sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(hex(sha1(&[b'a'; 200])).len(), 40);
        for (bytes, text) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
        ] {
            assert_eq!(base64(bytes.as_bytes()), text);
            assert_eq!(unbase64(text).as_deref(), Some(bytes.as_bytes()));
        }
    }

    #[test]
    fn only_a_name_of_this_computer_is_let_in() {
        for host in [
            "127.0.0.1:4000",
            "localhost:4000",
            "localhost",
            "[::1]:4000",
        ] {
            assert!(is_here(host), "{host}");
        }
        for host in [
            "example.com",
            "example.com:4000",
            "127.0.0.1.example.com:80",
            "[::2]:1",
        ] {
            assert!(!is_here(host), "{host}");
        }
    }
}
