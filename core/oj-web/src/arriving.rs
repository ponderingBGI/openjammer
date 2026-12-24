//! The bytes of a `blob:` constant, given a piece at a time: to copy a minute
//! of stereo at once takes longer than a block lasts, so a page that sounds
//! gives a piece after each block.

use super::Stage;
use oj_core::Blob;
use std::sync::Arc;

/// Bytes on their way: nothing reads them before all are here.
pub(super) struct Arriving {
    bytes: Blob,
    came: usize,
}

impl Stage {
    /// Take the bytes of a blob of `size` bytes from `offset` on. They come
    /// in order, and with the last ones they are given ([`Stage::give`]): the
    /// page checked them against the hash, off its audio thread. A blob that
    /// is here takes no more.
    pub fn give_piece(
        &mut self,
        hash: [u8; 32],
        size: usize,
        offset: usize,
        piece: &[u8],
    ) -> Result<(), String> {
        if self.given.contains_key(&hash) {
            return Ok(());
        }
        let mut blob = match self.arriving.remove(&hash) {
            Some(blob) if offset > 0 => blob,
            _ => Arriving {
                bytes: std::iter::repeat_n(0, size).collect(),
                came: 0,
            },
        };
        let end = offset.saturating_add(piece.len());
        let room = Arc::get_mut(&mut blob.bytes).and_then(|bytes| bytes.get_mut(offset..end));
        let Some(room) = room.filter(|_| offset == blob.came) else {
            return Err(format!(
                "the piece at {offset} does not follow the {} bytes that came, so they are let go",
                blob.came
            ));
        };
        room.copy_from_slice(piece);
        blob.came = end;
        if end < blob.bytes.len() {
            self.arriving.insert(hash, blob);
            return Ok(());
        }
        self.give(hash, blob.bytes);
        Ok(())
    }

    /// Whether the bytes of this hash are here or on their way.
    pub(super) fn holds(&self, hash: &[u8; 32]) -> bool {
        self.given.contains_key(hash) || self.arriving.contains_key(hash)
    }
}
