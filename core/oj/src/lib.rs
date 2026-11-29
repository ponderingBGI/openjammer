//! The Openjammer host library behind the `oj` command.
//!
//! [`kinds`] finds kind folders and builds them, [`sandbox`] runs them, and
//! [`render`] ties both to the core's engine on the offline clock.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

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
    let name = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let patch = Patch::parse(&text).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })?;
    let library = Library::discover(&kinds::roots(Some(path), extra_kinds));
    Ok(Loaded { patch, library })
}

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
    let program = compile(&loaded.patch, &loaded.library.specs())
        .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let mut sandbox = sandbox::Sandbox::new(BLOCK).map_err(|e| vec![e])?;
    sandbox
        .prepare(&program, &loaded.library)
        .map_err(|e| vec![e])?;
    let mut engine = Engine::new(program, sample_rate as f32, BLOCK);
    let mut left = (seconds * sample_rate as f32) as usize;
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
