//! `picture.file` in a page: a photo beside the patch, as a picture.
//!
//! The browser decodes the file, off the audio thread: it reads every format
//! it can show, turned upright. This asks for it ([`Stage::photo_wanted`]),
//! holds what comes back and gives it to every node that reads the file.

use super::Stage;
use oj_core::abi::{PICTURE_HEAD, RGBA8};
use oj_core::{Blob, Io, Step};

/// How many photos are held for nodes that no longer read them.
const HELD: usize = 8;

enum Read {
    /// Not decoded yet.
    Waits,
    /// The page was given the file.
    Asked,
    Picture(Blob, Blob),
    Unreadable(String),
}

/// Each file with what became of it, the one read last at the end.
#[derive(Default)]
pub(super) struct Photos(Vec<(Blob, Read)>);

impl Stage {
    /// Run a `picture.file` node: the picture of its file once it is there.
    /// Until then, and when the file cannot be read, it holds what it gave.
    pub(super) fn run_photo(&mut self, step: &Step, io: &mut Io<'_>) {
        let (Some(input), [picture, said, ..]) = (step.ins.first(), &step.outs[..]) else {
            return;
        };
        let file = io.blob(input).clone();
        if file.is_empty() {
            io.set_blob(*picture, file.clone());
            io.set_blob(*said, file);
            return;
        }
        let photos = &mut self.photos.0;
        let Some(at) = photos
            .iter()
            .position(|(held, _)| Blob::ptr_eq(held, &file))
        else {
            if photos.len() >= HELD {
                let used = |(_, read): &(Blob, Read)| !matches!(read, Read::Asked);
                photos.iter().position(used).map(|old| photos.remove(old));
            }
            photos.push((file, Read::Waits));
            return;
        };
        let last = photos.len() - 1;
        photos[at..].rotate_left(1);
        let words = match &photos[last].1 {
            Read::Waits | Read::Asked => return,
            Read::Picture(pixels, words) => {
                if !Blob::ptr_eq(io.blob_out(*picture), pixels) {
                    io.set_blob(*picture, pixels.clone());
                }
                words.clone()
            }
            Read::Unreadable(why) => Blob::from(format!("cannot read it: {why}").as_bytes()),
        };
        if io.blob_out(*said) == &words {
            return;
        }
        if let Read::Unreadable(why) = &photos[last].1 {
            let node = &self.names[step.node as usize];
            let line = format!("failed node '{node}' cannot read its file: {why}");
            self.tell(line);
        }
        io.set_blob(*said, words);
    }

    /// The bytes of a file to decode, or none.
    pub fn photo_wanted(&mut self) -> Vec<u8> {
        let mut photos = self.photos.0.iter_mut();
        let Some((file, read)) = photos.find(|(_, read)| matches!(read, Read::Waits)) else {
            return Vec::new();
        };
        *read = Read::Asked;
        file.to_vec()
    }

    /// What the page read of the file last asked for: `<width> <height>
    /// <words>` and its pixels, or `unreadable` and why.
    pub fn photo_read(&mut self, said: &str, body: &[u8]) -> Result<(), String> {
        let mut photos = self.photos.0.iter_mut();
        let asked = photos.find(|(_, read)| matches!(read, Read::Asked));
        let (_, read) = asked.ok_or("no photo was asked for")?;
        if said == "unreadable" {
            *read = Read::Unreadable(String::from_utf8_lossy(body).trim().to_string());
            return Ok(());
        }
        let mut words = said.splitn(3, ' ');
        let mut side = || words.next()?.parse::<u32>().ok();
        let size = side().zip(side());
        let (width, height) = size.ok_or("expected: photo <width> <height> <what was read>")?;
        if width as u64 * height as u64 * 4 != body.len() as u64 {
            return Err("the pixels are not as many as the size says".to_string());
        }
        let mut blob = Vec::with_capacity(PICTURE_HEAD + body.len());
        for word in [width, height, RGBA8, 0] {
            blob.extend_from_slice(&word.to_le_bytes());
        }
        blob.extend_from_slice(body);
        let what = words.next().unwrap_or_default().as_bytes();
        *read = Read::Picture(Blob::from(blob), Blob::from(what));
        Ok(())
    }
}
