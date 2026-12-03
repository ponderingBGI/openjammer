//! The Openjammer host library behind the `oj` command.
//!
//! [`kinds`] finds kind folders and builds them, [`sandbox`] runs them, and
//! [`render`] ties both to the core's engine on the offline clock.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod confine;
pub mod hash;
pub mod kinds;
pub mod png;
pub mod sandbox;
pub mod wav;
pub mod worker;

use kinds::Library;
use oj_core::{compile, Engine, Patch};
use std::path::{Path, PathBuf};

/// Frames per block on the offline clock.
pub const BLOCK: usize = 64;

/// How often the main clock ticks, in Hz.
pub const MAIN_RATE: f32 = 60.0;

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

/// Where the results of jobs are kept between runs: the folder in
/// `OJ_STORE`, or `~/.cache/openjammer/results`. An empty `OJ_STORE` keeps
/// them for the length of a run only.
pub fn results_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_STORE") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            let home = std::env::var_os("HOME")?;
            Some(Path::new(&home).join(".cache/openjammer/results"))
        }
    }
}

/// The longest render, in frames: what a WAV file's 32-bit sizes can hold.
pub const MAX_FRAMES: usize = (u32::MAX as usize - 36) / 4;

/// What a render produced.
pub struct Rendered {
    /// Samples received by `audio.out` nodes.
    pub samples: Vec<f32>,
    /// What `ctl.probe` nodes read, one entry per tick in time order.
    pub probes: Vec<Probe>,
    /// What `ctl.print` nodes read, one entry each time a text changed.
    pub prints: Vec<Print>,
    /// The last picture each `picture.out` node read, by node id. A node
    /// that never read a picture with pixels is left out.
    pub pictures: Vec<Picture>,
    /// Nodes silenced because their kind failed.
    pub faults: Vec<String>,
    /// How many jobs ran, and how many were answered from kept results.
    pub jobs: (usize, usize),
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

/// A text a `ctl.print` node read.
pub struct Print {
    /// When it was read, in seconds from the start.
    pub seconds: f64,
    /// The node's id.
    pub node: String,
    /// The text.
    pub text: String,
}

/// The last picture a `picture.out` node read.
pub struct Picture {
    /// The node's id.
    pub node: String,
    /// Pixels in a row.
    pub width: u32,
    /// Rows.
    pub height: u32,
    /// How many different pictures the node read during the render.
    pub changes: usize,
    /// 8-bit sRGB pixels with straight alpha, four bytes each, rows from the
    /// top.
    pub rgba: Vec<u8>,
}

/// When a clock ticks next, in frames from the start.
struct Ticking {
    next: f64,
}

/// The order in which clocks tick when they are due at the same instant: a
/// clock that another one reads from goes first, and otherwise the main
/// clock, then the one whose node comes first in the patch. The main clock
/// is index 0 and own-clock node `k` is index `k + 1`.
fn tie_order(program: &oj_core::Program) -> Vec<usize> {
    let n = program.ticks.len() + 1;
    let steps = |k: usize| match k.checked_sub(1) {
        None => &program.main,
        Some(tick) => &program.ticks[tick].steps,
    };
    let writes = |k: usize, slot: oj_core::Slot| {
        let mut outs = steps(k).iter().flat_map(|step| &step.outs);
        slot != oj_core::Slot::Blob(oj_core::NO_BLOB) && outs.any(|out| *out == slot)
    };
    let reads_from = |reader: usize, writer: usize| {
        let mut ins = steps(reader).iter().flat_map(|s| &s.ins);
        reader != writer && ins.any(|input| writes(writer, input.slot))
    };
    let mut order = Vec::with_capacity(n);
    while order.len() < n {
        let left = || (0..n).filter(|k| !order.contains(k));
        // Two clocks that read from each other have no right order; the
        // earlier node goes first.
        let free = left().find(|&k| !left().any(|other| reads_from(k, other)));
        let pick = free.or(left().next()).unwrap_or(0);
        order.push(pick);
    }
    order
}

/// Compile a patch and run it for `seconds` on the offline clock.
///
/// Time is counted in audio frames. A node with its own clock ticks at the
/// rate on its first input, after the audio block that contains the tick, so
/// it reads what the audio clock produced up to then. A tick is given the
/// frames until the next one. The main clock ticks [`MAIN_RATE`] times a
/// second in the same way. Clocks tick in time order, and before the first
/// tick every node on these clocks runs once for no frames.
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
    sandbox.results.dir = results_dir();
    sandbox
        .prepare(&program, &loaded.library)
        .map_err(|e| vec![e])?;
    let nodes = program.nodes.clone();
    // Clock 0 is the main clock, at a fixed rate. Clock k + 1 is own-clock
    // node k, whose rate is the first input of the node that is the clock.
    let rates: Vec<_> = std::iter::once(None)
        .chain(program.ticks.iter().map(|tick| {
            let own = tick.steps.iter().find(|step| step.node == tick.node);
            own.and_then(|step| step.ins.first()).copied()
        }))
        .collect();
    let mut ticking: Vec<Ticking> = rates.iter().map(|_| Ticking { next: 0.0 }).collect();
    let order: Vec<usize> = tie_order(&program)
        .into_iter()
        .filter(|&k| k > 0 || !program.main.is_empty())
        .collect();
    let mut engine = Engine::new(program, sample_rate as f32, BLOCK);
    let run = |engine: &mut Engine, sandbox: &mut sandbox::Sandbox, k: usize, frames| match k
        .checked_sub(1)
    {
        None => engine.main(sandbox, frames),
        Some(tick) => engine.tick(sandbox, tick, frames),
    };
    let total = frames as usize;
    let mut done = 0;
    let mut probes = Vec::new();
    let mut prints: Vec<Print> = Vec::new();
    let mut shown: std::collections::HashMap<u32, oj_core::Blob> = Default::default();
    let mut seen: std::collections::BTreeMap<u32, (oj_core::Blob, usize)> = Default::default();
    let started = std::time::Instant::now();
    // Before time starts, every node on the main clock or on a clock of its
    // own runs once for no frames, so its values exist: the first audio
    // block reads them, and a rate that something drives is known before the
    // first tick is timed.
    for &k in &order {
        run(&mut engine, &mut sandbox, k, 0);
    }
    while done < total {
        let frames = (total - done).min(BLOCK);
        engine.block(&mut sandbox, frames);
        done += frames;
        // Ticks that fell inside this block run now, the earliest first, so
        // a clock that reads another sees what it had at that moment.
        loop {
            let due = order
                .iter()
                .copied()
                // Adding periods leaves a tick a hair early or late, so one
                // that lands on the block's end waits for the next block.
                .filter(|&k| ticking[k].next < done as f64 - 1e-6)
                .min_by(|&a, &b| ticking[a].next.total_cmp(&ticking[b].next));
            let Some(k) = due else { break };
            let clock = &mut ticking[k];
            let rate = match k {
                0 => MAIN_RATE,
                _ => rates[k]
                    .and_then(|input| Some(engine.value(input.slot)?.clamp(input.min, input.max)))
                    .filter(|rate| *rate > 0.0)
                    .unwrap_or(50.0),
            };
            // A tick covers the time until the next one, as a block does.
            // Both ends are counted in whole frames from the start, so the
            // rounding never adds up.
            let next = clock.next + sample_rate as f64 / rate as f64;
            let covers = next.round() - clock.next.round();
            run(&mut engine, &mut sandbox, k, covers as usize);
            let seconds = clock.next / sample_rate as f64;
            for (node, values) in sandbox.probed.drain(..) {
                probes.push(Probe {
                    seconds,
                    node: nodes[node as usize].clone(),
                    values,
                });
            }
            for (node, blob) in sandbox.printed.drain(..) {
                if shown.get(&node) != Some(&blob) {
                    prints.push(Print {
                        seconds,
                        node: nodes[node as usize].clone(),
                        text: String::from_utf8_lossy(&blob).into_owned(),
                    });
                    shown.insert(node, blob);
                }
            }
            for (node, blob) in sandbox.pictured.drain(..) {
                match seen.get_mut(&node) {
                    Some((last, _)) if *last == blob => {}
                    Some((last, changes)) => (*last, *changes) = (blob, *changes + 1),
                    None => drop(seen.insert(node, (blob, 1))),
                }
            }
            clock.next = next;
        }
    }
    let took = started.elapsed();
    let pictures = seen
        .into_iter()
        .filter_map(|(node, (blob, changes))| {
            let (width, height) = sandbox::picture_size(&blob).filter(|size| size.0 > 0)?;
            Some(Picture {
                node: nodes[node as usize].clone(),
                width,
                height,
                changes,
                rgba: blob[sandbox::PICTURE_HEAD..].to_vec(),
            })
        })
        .collect();
    Ok(Rendered {
        probes,
        prints,
        pictures,
        samples: std::mem::take(&mut sandbox.output),
        faults: std::mem::take(&mut sandbox.faults),
        jobs: (sandbox.results.ran, sandbox.results.reused),
        took,
    })
}
