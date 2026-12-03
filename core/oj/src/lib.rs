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
    /// What `ctl.probe` nodes read, one entry per tick in time order.
    pub probes: Vec<Probe>,
    /// Nodes silenced because their kind failed.
    pub faults: Vec<String>,
    /// Time spent running blocks, excluding kind builds.
    pub took: std::time::Duration,
}

/// One reading of a `ctl.probe` node.
pub struct Probe {
    /// When it was taken, in seconds from the start.
    pub seconds: f64,
    /// The probe's node id.
    pub node: String,
    /// Its inputs `a`, `b`, `c` and `d`.
    pub values: [f32; 4],
}

/// When one own-clock node ticks next and last ticked, in frames.
struct Ticking {
    next: f64,
    last: f64,
}

/// Compile a patch and run it for `seconds` on the offline clock.
///
/// Time is counted in audio frames. A node with its own clock ticks at the
/// rate on its first input, after the audio block that contains the tick, so
/// it reads what the audio clock produced up to then.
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
    let nodes = program.nodes.clone();
    // The rate is the first input of the node that is the clock.
    let rates: Vec<_> = program
        .ticks
        .iter()
        .map(|tick| {
            let own = tick.steps.iter().find(|step| step.node == tick.node);
            own.and_then(|step| step.ins.first()).copied()
        })
        .collect();
    let mut ticking: Vec<Ticking> = rates
        .iter()
        .map(|_| Ticking {
            next: 0.0,
            last: 0.0,
        })
        .collect();
    let mut engine = Engine::new(program, sample_rate as f32, BLOCK);
    let total = frames as usize;
    let mut done = 0;
    let mut probes = Vec::new();
    let started = std::time::Instant::now();
    while done < total {
        let frames = (total - done).min(BLOCK);
        engine.block(&mut sandbox, frames);
        done += frames;
        for (k, clock) in ticking.iter_mut().enumerate() {
            while clock.next < done as f64 {
                let rate = rates[k]
                    .and_then(|input| Some(engine.value(input.slot)?.clamp(input.min, input.max)))
                    .filter(|rate| *rate > 0.0)
                    .unwrap_or(50.0);
                let period = sample_rate as f64 / rate as f64;
                // The first tick stands for one whole period, like the rest.
                let passed = if clock.next == 0.0 {
                    period
                } else {
                    clock.next - clock.last
                };
                let before = sandbox.probed.len();
                engine.tick(&mut sandbox, k, passed.round() as usize);
                for (node, values) in sandbox.probed.drain(before..) {
                    probes.push(Probe {
                        seconds: clock.next / sample_rate as f64,
                        node: nodes[node as usize].clone(),
                        values,
                    });
                }
                clock.last = clock.next;
                clock.next += period;
            }
        }
    }
    let took = started.elapsed();
    probes.sort_by(|a, b| a.seconds.total_cmp(&b.seconds));
    Ok(Rendered {
        probes,
        samples: std::mem::take(&mut sandbox.output),
        faults: std::mem::take(&mut sandbox.faults),
        took,
    })
}
