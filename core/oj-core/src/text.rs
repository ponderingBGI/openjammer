//! The one line format shared by patches and kind manifests: words separated
//! by spaces, one statement per line, `#` starts a comment.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

/// A problem in a patch or a manifest, with the line it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    /// One-based line number, or 0 when the problem is not tied to a line.
    pub line: usize,
    /// What is wrong, naming the node and port where there is one.
    pub msg: String,
}

impl Error {
    pub(crate) fn new(msg: impl Into<String>) -> Self {
        Error {
            line: 0,
            msg: msg.into(),
        }
    }

    pub(crate) fn at(mut self, line: usize) -> Self {
        self.line = line;
        self
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.line > 0 {
            write!(f, "line {}: {}", self.line, self.msg)
        } else {
            f.write_str(&self.msg)
        }
    }
}

/// The words of one line, without its comment. Empty for blank lines.
///
/// A double-quoted stretch belongs to one word, spaces and `#` included, so
/// `prompt="a red fox"` is one word. A backslash keeps the next character.
pub(crate) fn words(line: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut start = None;
    let (mut quoted, mut escaped) = (false, false);
    for (i, c) in line.char_indices() {
        if quoted {
            match c {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => quoted = false,
                _ => {}
            }
            continue;
        }
        match c {
            '#' => {
                if let Some(s) = start.take() {
                    words.push(&line[s..i]);
                }
                return words;
            }
            c if c.is_whitespace() => {
                if let Some(s) = start.take() {
                    words.push(&line[s..i]);
                }
            }
            _ => {
                quoted = c == '"';
                start.get_or_insert(i);
            }
        }
    }
    if let Some(s) = start {
        words.push(&line[s..]);
    }
    words
}

/// A constant a value input can hold: what `set` and `port=value` carry.
#[derive(Debug, Clone, PartialEq)]
pub enum Const {
    /// One number, written `0.5`.
    Number(f32),
    /// Red, green, blue and alpha in linear light, written `1,0.5,0` or
    /// `1,0.5,0,0.8`. Alpha is 1 when left out.
    Colour([f32; 4]),
    /// Text, written in double quotes: `"a red fox"`.
    Text(String),
    /// Bytes kept outside the patch, for a `bytes` input: a sample, a saved
    /// state, a key map. The patch names them by their SHA-256 and never
    /// holds them. Written `blob:<64 hex digits>`, or with a name for people
    /// after another colon: `blob:<hex>:kick.wav`.
    Blob {
        /// The SHA-256 of the bytes.
        hash: [u8; 32],
        /// A name to read, such as the file the bytes came from. May be empty.
        name: String,
    },
    /// What an unwired input of any other type holds, such as a picture
    /// input with no picture. It cannot be written in a patch.
    Nothing,
}

impl Const {
    /// Read a constant from one word.
    pub fn parse(word: &str) -> Result<Const, Error> {
        if let Some(rest) = word.strip_prefix("blob:") {
            let (hex, name) = rest.split_once(':').unwrap_or((rest, ""));
            let hash = crate::hash::parse_hex(hex).ok_or_else(|| {
                Error::new(format!(
                    "a blob is named by 64 small hex digits of its SHA-256, as blob:<hash> (found '{word}')"
                ))
            })?;
            if !name.is_empty() && !is_name(name) {
                return Err(Error::new(format!(
                    "the name after a blob's hash is letters, digits, '.', '_' and '-' (found '{name}')"
                )));
            }
            let name = name.into();
            return Ok(Const::Blob { hash, name });
        }
        if let Some(rest) = word.strip_prefix('"') {
            let mut text = String::new();
            let mut chars = rest.chars();
            loop {
                match chars.next() {
                    Some('"') if chars.as_str().is_empty() => return Ok(Const::Text(text)),
                    Some('"') => {
                        return Err(Error::new(format!("text ends before '{}'", chars.as_str())))
                    }
                    Some('\\') => match chars.next() {
                        Some('n') => text.push('\n'),
                        Some(c @ ('"' | '\\')) => text.push(c),
                        _ => {
                            return Err(Error::new("in text, a backslash goes before \", \\ or n"))
                        }
                    },
                    Some(c) => text.push(c),
                    None => return Err(Error::new(format!("text {word} has no closing quote"))),
                }
            }
        }
        if word.contains(',') {
            let parts: Vec<Option<f32>> = word.split(',').map(number).collect();
            return match parts.as_slice() {
                [Some(r), Some(g), Some(b)] => Ok(Const::Colour([*r, *g, *b, 1.0])),
                [Some(r), Some(g), Some(b), Some(a)] => Ok(Const::Colour([*r, *g, *b, *a])),
                _ => Err(Error::new(format!(
                    "a colour is three or four numbers such as 1,0.5,0 (found '{word}')"
                ))),
            };
        }
        number(word).map(Const::Number).ok_or_else(|| {
            Error::new(format!(
                "expected a number, a colour such as 1,0.5,0, text in quotes or blob:<hash>, found '{word}'"
            ))
        })
    }

    /// The name of the port type this constant fits.
    pub fn type_name(&self) -> &'static str {
        match self {
            Const::Number(_) => "number",
            Const::Colour(_) => "colour",
            Const::Text(_) => "text",
            Const::Blob { .. } => "bytes",
            Const::Nothing => "nothing",
        }
    }

    /// The number, when it is one.
    pub fn number(&self) -> Option<f32> {
        match self {
            Const::Number(v) => Some(*v),
            _ => None,
        }
    }
}

impl From<f32> for Const {
    fn from(value: f32) -> Const {
        Const::Number(value)
    }
}

impl fmt::Display for Const {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Const::Number(v) => write!(f, "{v}"),
            Const::Colour([r, g, b, a]) if *a == 1.0 => write!(f, "{r},{g},{b}"),
            Const::Colour([r, g, b, a]) => write!(f, "{r},{g},{b},{a}"),
            Const::Text(text) => {
                f.write_str("\"")?;
                for c in text.chars() {
                    match c {
                        '"' => f.write_str("\\\"")?,
                        '\\' => f.write_str("\\\\")?,
                        '\n' => f.write_str("\\n")?,
                        c => write!(f, "{c}")?,
                    }
                }
                f.write_str("\"")
            }
            Const::Blob { hash, name } => {
                f.write_str("blob:")?;
                for byte in hash {
                    write!(f, "{byte:02x}")?;
                }
                match name.is_empty() {
                    true => Ok(()),
                    false => write!(f, ":{name}"),
                }
            }
            Const::Nothing => f.write_str("nothing"),
        }
    }
}

/// A `key=value` word, split.
pub(crate) fn key_value(word: &str) -> Option<(&str, &str)> {
    let (k, v) = word.split_once('=')?;
    (!k.is_empty() && !v.is_empty()).then_some((k, v))
}

/// Parse a number, rejecting NaN and infinities: a patch holds real values.
pub(crate) fn number(word: &str) -> Option<f32> {
    word.parse::<f32>().ok().filter(|v| v.is_finite())
}

/// Names are letters, digits, `_`, `-` and `.`, so they never need quoting.
pub(crate) fn is_name(word: &str) -> bool {
    !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}
