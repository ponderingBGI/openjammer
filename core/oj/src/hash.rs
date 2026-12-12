//! SHA-256, for naming things by their contents. It lives in the core, which
//! checks the bytes a page gives for a `blob:` constant; the host uses the
//! same one.

pub use oj_core::hash::{hex, of, parse_hex, Sha256};
