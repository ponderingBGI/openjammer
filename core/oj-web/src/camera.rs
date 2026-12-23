//! `video.in` in a page: what a camera of the browser sees, as a picture.
//!
//! The page has the camera. It asks which nodes want one
//! ([`Stage::cameras`]) and gives each its frames ([`Stage::camera_gave`]);
//! a node gives the newest one at its next tick.

use super::Stage;
use oj_core::{Blob, Const, Io, Step};

/// A `video.in` node: what it asks for, and what came.
struct Camera {
    node: String,
    from: String,
    side: f32,
    live: bool,
    frame: Option<Blob>,
    said: Blob,
}

/// The `video.in` nodes that ran.
#[derive(Default)]
pub(super) struct Cameras(Vec<Camera>);

impl Cameras {
    /// Forget the nodes that are gone.
    pub(super) fn keep(&mut self, here: impl Fn(&str) -> bool) {
        self.0.retain(|camera| here(&camera.node));
    }
}

impl Stage {
    /// Run a `video.in` node: the newest frame, or while it is not live the
    /// one it has.
    pub(super) fn run_camera(&mut self, step: &Step, io: &mut Io<'_>) {
        let ([from, live, side, ..], [picture, said, ..]) = (&step.ins[..], &step.outs[..]) else {
            return;
        };
        let node = &self.names[step.node as usize];
        let cameras = &mut self.cameras.0;
        let at = cameras.iter().position(|camera| camera.node == *node);
        let at = at.unwrap_or_else(|| {
            cameras.push(Camera {
                node: node.clone(),
                from: String::new(),
                side: 0.0,
                live: true,
                frame: None,
                said: Blob::default(),
            });
            cameras.len() - 1
        });
        let camera = &mut cameras[at];
        (camera.side, camera.live) = (io.value(side), io.value(live) >= 0.5);
        if io.blob(from)[..] != *camera.from.as_bytes() {
            camera.from = String::from_utf8_lossy(io.blob(from)).into_owned();
        }
        if let Some(frame) = camera.frame.take().filter(|_| camera.live) {
            io.set_blob(*picture, frame);
        }
        if *io.blob_out(*said) != camera.said {
            io.set_blob(*said, camera.said.clone());
        }
    }

    /// What each `video.in` node wants, a line each: `camera <node>
    /// live=<0|1> side=<pixels> from=<name>`, its longest side and the
    /// camera's name, `""` for any.
    pub fn cameras(&self) -> Vec<String> {
        let line = |camera: &Camera| {
            let live = u8::from(camera.live);
            let from = Const::Text(camera.from.clone());
            let side = camera.side;
            format!("camera {} live={live} side={side} from={from}", camera.node)
        };
        self.cameras.0.iter().map(line).collect()
    }

    /// What the page gives a `video.in` node: `<node> <width> <height>` and
    /// the pixels of a frame, or `<node> said` and what comes in, or why
    /// nothing does. One that is gone meanwhile takes nothing.
    pub fn camera_gave(&mut self, said: &str, body: &[u8]) -> Result<(), String> {
        let words: Vec<&str> = said.split_whitespace().collect();
        let (node, frame) = match words[..] {
            [node, "said"] => (node, None),
            [node, width, height] => {
                let side = |word: &str| word.parse::<u32>().ok();
                let size = side(width).zip(side(height));
                (node, Some(size.ok_or("a size is two whole numbers")?))
            }
            _ => return Err("expected: camera <node> said, or <width> <height>".into()),
        };
        let picture = match frame {
            Some((width, height)) => Some(super::picture_of(width, height, body)?),
            None => None,
        };
        let Some(camera) = self.cameras.0.iter_mut().find(|c| c.node == node) else {
            return Ok(());
        };
        match picture {
            Some(picture) => camera.frame = Some(picture),
            None => camera.said = Blob::from(body),
        }
        Ok(())
    }
}
