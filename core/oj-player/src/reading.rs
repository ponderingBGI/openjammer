//! A song's file read part by part, beside the sound.

use crate::{Finder, Found, Head, Key, PART};
use std::sync::Arc;

/// A song being read. It is read by the piece, so that whoever reads it can
/// hand over what is ready, and do other things in between.
pub struct Reading {
    reader: oj_sound::Reader,
    head: Head,
    finder: Finder,
    /// Read and not handed over yet.
    held: Vec<f32>,
    more: bool,
}

impl Reading {
    /// Begin to read a file. Why it cannot be read, in words.
    pub fn open(bytes: Arc<[u8]>) -> Result<Reading, String> {
        let reader = oj_sound::Reader::open(bytes, 2)?;
        let head = Head {
            rate: reader.rate(),
            channels: reader.channels(),
            frames: reader.frames().unwrap_or(0),
        };
        Ok(Reading {
            reader,
            head,
            finder: Finder::new(head.rate, head.channels),
            held: Vec::new(),
            more: true,
        })
    }

    /// What the file says of the song.
    pub fn head(&self) -> Head {
        self.head
    }

    /// The next part, none after the last.
    pub fn part(&mut self) -> Result<Option<Arc<Vec<f32>>>, String> {
        let whole = PART * self.head.channels;
        while self.more && self.held.len() < whole {
            self.more = self.reader.read(&mut self.held)?;
        }
        let part = &self.held[..self.held.len().min(whole)];
        if part.is_empty() {
            return Ok(None);
        }
        self.finder.push(part);
        let made = Arc::new(part.to_vec());
        self.held.drain(..part.len());
        Ok(Some(made))
    }

    /// What was found in the parts handed over.
    pub fn finish(self) -> Found {
        self.finder.finish()
    }
}

/// What is in a file, for a song nobody plays.
pub fn find(bytes: Arc<[u8]>) -> Result<Found, String> {
    let mut reading = Reading::open(bytes)?;
    while reading.part()?.is_some() {}
    Ok(reading.finish())
}

impl Found {
    /// The answer to `wave <hash>`: what was found in a line, the frames its
    /// hits begin on in another, the strongest first, and then the
    /// drawing in `bands` lines of at most 48 KiB of it each.
    pub fn lines(&self, key: &Key) -> Vec<String> {
        let mut lines = vec![format!(
            "wave {} frames={} rate={} channels={} bpm={} first={} sure={:.3} key={} loud={:.2} peak={:.4}",
            oj_core::hash::hex(key),
            self.frames,
            self.rate,
            self.channels,
            self.grid.bpm,
            self.grid.first,
            self.sure,
            self.key.unwrap_or("-"),
            self.loud,
            self.peak
        )];
        if !self.hits.is_empty() {
            let hits: Vec<String> = self.hits.iter().map(u32::to_string).collect();
            lines.push(format!("hits {}", hits.join(" ")));
        }
        const PIECE: usize = 48 * 1024;
        for (n, piece) in self.bands.chunks(PIECE).enumerate() {
            let text = oj_core::base64::encode(piece);
            lines.push(format!("bands {} {text}", n * PIECE));
        }
        lines
    }
}
