//! The Openjammer host library behind the `oj` command.
//!
//! [`kinds`] finds kind folders and builds them, [`sandbox`] runs them, and
//! [`render`] ties both to the core's engine on the offline clock.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod confine;
pub mod kinds;
pub mod sandbox;
pub mod wav;

use kinds::Library;
use oj_core::{compile, Engine, Patch};
use std::path::{Path, PathBuf};

/// Frames per block on the offline clock.
pub const BLOCK: usize = 64;

/// A patch file that parsed, with the kinds it can see.
pub struct Loaded {
    /// The patch.
    pub patch: Patch,
    /// Kinds visible from the patch's folder.
    pub library: Library,
}

/// Read a patch file and find its kinds. Problems come back as lines ready to
/// print, each starting with the file name.
pub fn load(path: &Path, extra_kinds: &[PathBuf]) -> Result<Loaded, Vec<String>> {
    let text =
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    parse(path, &text, extra_kinds)
}

/// [`load`] for text already read from `path`, so a caller that rewrites the
/// file checks exactly the text it builds on.
pub fn parse(path: &Path, text: &str, extra_kinds: &[PathBuf]) -> Result<Loaded, Vec<String>> {
    let name = path.display();
    let patch = Patch::parse(text).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })?;
    let library = Library::discover(&kinds::roots(Some(path), extra_kinds));
    Ok(Loaded { patch, library })
}

/// Replace a file's contents in one step: the new text is written beside the
/// file and moved over it, so a failed write leaves the old file whole.
pub fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut beside = path.as_os_str().to_owned();
    beside.push(format!(".{}.tmp", std::process::id()));
    let beside = PathBuf::from(beside);
    // `create_new` refuses a name that already exists, so this never writes
    // through a link someone left at that name, and never removes their file.
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&beside)?;
    let written = file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| std::fs::rename(&beside, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&beside);
    }
    written
}

/// The longest render, in frames: what a WAV file's 32-bit sizes can hold.
pub const MAX_FRAMES: usize = (u32::MAX as usize - 36) / 4;

/// What a render produced.
pub struct Rendered {
    /// Samples received by `audio.out` nodes.
    pub samples: Vec<f32>,
    /// Nodes silenced because their kind failed.
    pub faults: Vec<String>,
    /// Time spent running blocks, excluding kind builds.
    pub took: std::time::Duration,
}

/// Compile a patch and run it for `seconds` on the offline clock.
pub fn render(loaded: &Loaded, seconds: f32, sample_rate: u32) -> Result<Rendered, Vec<String>> {
    let frames = seconds as f64 * sample_rate as f64;
    if !(frames >= 0.0 && frames <= MAX_FRAMES as f64) {
        return Err(vec![format!(
            "cannot render {seconds} s at {sample_rate} Hz: a render is at most {MAX_FRAMES} frames"
        )]);
    }
    let program = compile(&loaded.patch, &loaded.library.specs())
        .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let mut sandbox = sandbox::Sandbox::new(BLOCK).map_err(|e| vec![e])?;
    sandbox
        .prepare(&program, &loaded.library)
        .map_err(|e| vec![e])?;
    let mut engine = Engine::new(program, sample_rate as f32, BLOCK);
    let mut left = frames as usize;
    let started = std::time::Instant::now();
    while left > 0 {
        let frames = left.min(BLOCK);
        engine.block(&mut sandbox, frames);
        left -= frames;
    }
    let took = started.elapsed();
    Ok(Rendered {
        samples: std::mem::take(&mut sandbox.output),
        faults: std::mem::take(&mut sandbox.faults),
        took,
    })
}
