//! Bytes as text, for a protocol of lines.

use alloc::string::String;
use alloc::vec::Vec;

/// Bytes as base64 text, with padding.
pub fn encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    encode_into(bytes, &mut out);
    out
}

/// Append `bytes` as base64 text with padding onto `out`.
pub fn encode_into(bytes: &[u8], out: &mut String) {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let encoded_len = bytes.len().div_ceil(3) * 4;
    if encoded_len == 0 {
        return;
    }
    let mut buf = Vec::with_capacity(encoded_len);
    let (chunks, rem) = bytes.as_chunks::<3>();
    for &[a, b, c] in chunks {
        let n = (u32::from(a) << 16) | (u32::from(b) << 8) | u32::from(c);
        buf.extend_from_slice(&[
            LETTERS[((n >> 18) & 63) as usize],
            LETTERS[((n >> 12) & 63) as usize],
            LETTERS[((n >> 6) & 63) as usize],
            LETTERS[(n & 63) as usize],
        ]);
    }
    match rem {
        [a] => {
            let n = u32::from(*a) << 16;
            buf.extend_from_slice(&[
                LETTERS[((n >> 18) & 63) as usize],
                LETTERS[((n >> 12) & 63) as usize],
                b'=',
                b'=',
            ]);
        }
        [a, b] => {
            let n = (u32::from(*a) << 16) | (u32::from(*b) << 8);
            buf.extend_from_slice(&[
                LETTERS[((n >> 18) & 63) as usize],
                LETTERS[((n >> 12) & 63) as usize],
                LETTERS[((n >> 6) & 63) as usize],
                b'=',
            ]);
        }
        _ => {}
    }
    // `buf` contains only ASCII base64 characters from `LETTERS` and `'='`.
    if let Ok(text) = core::str::from_utf8(&buf) {
        out.push_str(text);
    }
}

/// Bytes from base64 text with padding, as [`encode`] writes it. Nothing
/// for text that is not.
pub fn decode(text: &str) -> Option<Vec<u8>> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bytes_come_back_from_their_text() {
        for (bytes, text) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
        ] {
            assert_eq!(encode(bytes.as_bytes()), text);
            assert_eq!(decode(text).as_deref(), Some(bytes.as_bytes()));
        }
    }
}
