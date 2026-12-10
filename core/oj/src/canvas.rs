//! The canvas: a page that shows a served patch and edits it.
//!
//! The canvas is a client like any other. It is kept in `core/canvas/` as
//! plain files, with no build step, and the engine hands them out at its
//! WebSocket door so that a page needs nothing but the engine. The page then
//! comes back to the same door and speaks the lines of the socket.

use std::path::Path;

/// One file of the page: what kind of file it is, and its bytes.
pub type File = (&'static str, &'static [u8]);

/// The file of the page at a path of the door, if there is one.
pub fn file(path: &str) -> Option<File> {
    // What comes after a `?` is the page's own business.
    let path = path.split(['?', '#']).next().unwrap_or("");
    Some(match path {
        "/" | "/index.html" => (
            "text/html; charset=utf-8",
            include_bytes!("../../canvas/index.html"),
        ),
        "/canvas.css" => (
            "text/css; charset=utf-8",
            include_bytes!("../../canvas/canvas.css"),
        ),
        "/canvas.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../../canvas/canvas.js"),
        ),
        "/hints.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../../canvas/hints.js"),
        ),
        "/fonts/caveat-regular.woff2" => (
            "font/woff2",
            include_bytes!("../../canvas/fonts/caveat-regular.woff2"),
        ),
        "/fonts/caveat-bold.woff2" => (
            "font/woff2",
            include_bytes!("../../canvas/fonts/caveat-bold.woff2"),
        ),
        "/fonts/inter-regular.woff2" => (
            "font/woff2",
            include_bytes!("../../canvas/fonts/inter-regular.woff2"),
        ),
        "/fonts/jetbrains-mono-regular.woff2" => (
            "font/woff2",
            include_bytes!("../../canvas/fonts/jetbrains-mono-regular.woff2"),
        ),
        _ => return None,
    })
}

/// What a door answers to a request for a file of the page. The page may
/// load its own files and talk to the door it came from, and nothing else:
/// no other site, no inline script, and no frame around it.
pub fn answer(host: &str, (kind, bytes): File) -> Vec<u8> {
    let mut answer = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\
         Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; \
         font-src 'self'; img-src 'self' data:; connect-src 'self' ws://{host}; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\
         X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n",
        bytes.len()
    )
    .into_bytes();
    answer.extend_from_slice(bytes);
    answer
}

/// The link that opens the canvas of a served patch: the address of its
/// WebSocket door, and after the `#` the word the page must say. A browser
/// keeps what follows a `#` to itself, so the word is not sent anywhere.
pub fn link(patch: &Path) -> Result<String, String> {
    let door = crate::serve::web_door(patch);
    let start = || {
        format!(
            "no page can reach {0}: start it with  oj serve {0} --ws 127.0.0.1:0",
            patch.display()
        )
    };
    let written = std::fs::read_to_string(&door).map_err(|_| start())?;
    let mut words = written.split_whitespace();
    let (Some(address), Some(word)) = (words.next(), words.next()) else {
        return Err(format!("{} is not a door", door.display()));
    };
    let address = address
        .strip_prefix("ws://")
        .ok_or_else(|| format!("{} is not a door", door.display()))?;
    // A file may be left over from an engine that was stopped hard.
    let there = address.parse().ok().and_then(|at| {
        std::net::TcpStream::connect_timeout(&at, std::time::Duration::from_secs(2)).ok()
    });
    if there.is_none() {
        return Err(start());
    }
    Ok(format!("http://{address}/#{word}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_its_own_files_and_nothing_else() {
        for path in [
            "/",
            "/index.html",
            "/canvas.js?v=2",
            "/hints.js",
            "/canvas.css",
        ] {
            assert!(file(path).is_some(), "{path}");
        }
        for path in ["", "/../Cargo.toml", "/canvas.js/..", "//", "/song.oj"] {
            assert!(file(path).is_none(), "{path}");
        }
        // Every file the page names is one the door hands out.
        let page = String::from_utf8_lossy(file("/").unwrap().1);
        let style = String::from_utf8_lossy(file("/canvas.css").unwrap().1);
        let named = |text: &str, before: &str| -> Vec<String> {
            let parts = text.split(before).skip(1);
            parts
                .map(|rest| rest.split(['"', ')']).next().unwrap_or("").to_string())
                .collect()
        };
        let mut files = named(&page, "href=\"");
        files.extend(named(&page, "src=\""));
        files.extend(named(&style, "url(\""));
        assert!(files.len() >= 6, "{files:?}");
        for name in files {
            assert!(file(&format!("/{name}")).is_some(), "{name}");
        }
        let answer =
            String::from_utf8_lossy(&answer("127.0.0.1:9", file("/").unwrap())).to_string();
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
        assert!(answer.contains("connect-src 'self' ws://127.0.0.1:9;"));
        assert!(!page.contains("<script>") && !page.contains("style=\""));
    }
}
