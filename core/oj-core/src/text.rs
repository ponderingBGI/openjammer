//! The one line format shared by patches and kind manifests: words separated
//! by spaces, one statement per line, `#` starts a comment.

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
pub(crate) fn words(line: &str) -> Vec<&str> {
    let code = line.split('#').next().unwrap_or("");
    code.split_whitespace().collect()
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
