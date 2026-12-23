//! Live video on Windows: its cameras (`foundation.rs`), and Spout, which Resolume, TouchDesigner, OBS (with its
//! Spout plugin) and most other programs for visuals send and receive. The
//! crate `spout2` builds Spout's own sources in.

use crate::foundation::{self, Camera, Listed};
use crate::frame::{self, Frame, Layout, Yuv};
use crate::share::{Next, Said, Source, System, APP, DEEP};
use spout2::dx::{Receiver, Sender};
use std::time::{Duration, Instant};

/// How long between two looks for cameras: asking takes a moment.
const LOOK: Duration = Duration::from_secs(1);

/// The cameras, and Spout: a receiver of nothing that sees which senders
/// there are.
pub struct Windows {
    eyes: Receiver,
    cameras: Vec<Listed>,
    looked: Option<Instant>,
}

/// A picture that is sent.
pub struct To {
    spout: Sender,
    pixels: Vec<u8>,
}

/// A picture that is received.
pub enum From {
    Camera(Camera),
    Shared(Shared),
}

/// One that another program sends.
pub struct Shared {
    spout: Receiver,
    pixels: Vec<u8>,
    /// Spout hands over the frame before the newest: of a new size, the
    /// first one has nothing in it.
    empty: bool,
}

fn why(e: impl std::fmt::Display) -> String {
    format!("Spout: {e}")
}

/// How the pixels of a texture lie, by its `DXGI_FORMAT`; 0 is what Spout
/// takes when a sender does not say.
fn layout_of(format: u32) -> Option<Layout> {
    match format {
        // B8G8R8A8, B8G8R8A8_TYPELESS, B8G8R8A8_SRGB
        0 | 87 | 90 | 91 => Some(Layout::Bgra),
        // B8G8R8X8, B8G8R8X8_TYPELESS, B8G8R8X8_SRGB
        88 | 92 | 93 => Some(Layout::Bgrx),
        // R8G8B8A8_TYPELESS, R8G8B8A8, R8G8B8A8_SRGB
        27..=29 => Some(Layout::Rgba),
        _ => None,
    }
}

impl System for Windows {
    type From = From;
    type To = To;

    fn new() -> Said<Windows> {
        foundation::start()?;
        Ok(Windows {
            eyes: Receiver::new(None).map_err(why)?,
            cameras: Vec::new(),
            looked: None,
        })
    }

    fn turn(&mut self, patience: Duration) {
        std::thread::sleep(patience);
    }

    fn sources(&mut self) -> Vec<Source> {
        if self.looked.is_none_or(|then| then.elapsed() >= LOOK) {
            self.cameras = foundation::cameras();
            self.looked = Some(Instant::now());
        }
        let cameras = self.cameras.iter().map(|camera| Source {
            key: camera.key.clone(),
            name: camera.name.clone(),
            ours: false,
        });
        let names = self.eyes.sender_list().into_iter();
        let source = |name: String| Source {
            key: name.clone(),
            ours: name.starts_with(APP),
            name,
        };
        cameras.chain(names.map(source)).collect()
    }

    fn take(&mut self, key: &str, side: u32) -> Said<From> {
        if let Some(at) = self.cameras.iter().position(|camera| camera.key == key) {
            // Looked for anew the next time.
            self.looked = None;
            return self.cameras.remove(at).open(side).map(From::Camera);
        }
        Ok(From::Shared(Shared {
            spout: Receiver::new(Some(key)).map_err(why)?,
            pixels: Vec::new(),
            empty: true,
        }))
    }

    fn next(&mut self, from: &mut From) -> Next {
        let Shared {
            spout,
            pixels,
            empty,
        } = match from {
            From::Camera(camera) => return camera.next(),
            From::Shared(shared) => shared,
        };
        let (width, height) = match pixels.is_empty() {
            true => (0, 0),
            false => spout.sender_size(),
        };
        match spout.receive_image(pixels, width, height, false, false) {
            Err(e) => return Next::Unread(why(e)),
            Ok(false) => return Next::Gone,
            Ok(true) => {}
        }
        let (width, height) = spout.sender_size();
        if spout.is_updated() {
            pixels.clear();
            pixels.resize(width as usize * height as usize * 4, 0);
            *empty = true;
            return Next::Nothing;
        }
        if !spout.is_frame_new() || std::mem::take(empty) {
            return Next::Nothing;
        }
        let Some(layout) = layout_of(spout.sender_format()) else {
            return Next::Unread(DEEP.into());
        };
        match frame::read(layout, pixels, 0, width, height, Yuv::new(true, true)) {
            Some(frame) => Next::Frame(frame),
            None => Next::Nothing,
        }
    }

    fn offer(&mut self, name: &str) -> Said<To> {
        // Spout does not say which program sends, so the name does.
        let name = match name.starts_with(APP) {
            true => name.to_string(),
            false => format!("{APP}: {name}"),
        };
        let spout = Sender::new(&name).map_err(why)?;
        let pixels = Vec::new();
        Ok(To { spout, pixels })
    }

    fn send(&mut self, to: &mut To, frame: &Frame) -> Said<()> {
        let To { spout, pixels } = to;
        // What Spout takes by itself, and every program reads.
        let stride = frame.width as usize * 4;
        pixels.resize(frame.rgba.len(), 0);
        frame::write(frame, Layout::Bgra, pixels, stride, Yuv::new(true, true));
        (spout.send_image(pixels, frame.width, frame.height)).map_err(why)
    }

    /// Spout does not tell a sender who looks: what is sent is on the air.
    fn seen(&self, _: &To) -> bool {
        true
    }
}
