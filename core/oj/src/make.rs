//! `oj make <kind> key=value ... --out <folder>`: run one kind once, with
//! no patch written, and keep what it gives as files.
//!
//! The kind may be any kind `oj` finds, a kind made of a patch (a workflow
//! with the ports it exposes) too. Its node is made in a patch of its own
//! that lives in memory, the inputs set as asked, and the patch is
//! evaluated once: each job in it runs at most once, waited for. `--takes N`
//! makes N nodes that differ only in their `take` input. `--plan` runs no
//! job and says which would run.

use crate::kinds::{self, Library};
use crate::sandbox::{JobNews, JobRecord, Kept, Sandbox};
use oj_core::json::quote;
use oj_core::{compile, Const, Slot};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// The most takes one `oj make` asks for.
pub const MOST_TAKES: usize = 64;

/// What `oj make` is asked.
pub struct Ask {
    /// The kind to run.
    pub kind: String,
    /// `key=value` for each input to set.
    pub values: Vec<String>,
    /// The folder the outputs go to.
    pub out: Option<PathBuf>,
    /// Print JSON: progress lines as it works and a report at the end.
    pub json: bool,
    /// Run nothing; say what would run.
    pub plan: bool,
    /// Make this many takes, the kind's `take` input set from 1 to N.
    pub takes: Option<usize>,
    /// More folders of kinds.
    pub kinds: Vec<PathBuf>,
    /// The pins to hold the kinds to, read from this file in place of
    /// `make.oj.pins` in `--out`; never written.
    pub pins: Option<PathBuf>,
    /// The sample rate, which a result is kept under.
    pub rate: u32,
}

/// How `oj make` ended, for its exit code.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Ended {
    /// Every job ran or was answered from kept results.
    Done,
    /// A job failed.
    Failed,
    /// It was stopped (Ctrl-C or SIGTERM).
    Stopped,
}

/// One job of the patch, as the plan and the report say it.
struct Job {
    node: String,
    kind: String,
    version: [u8; 32],
    worker: bool,
    needs: Vec<String>,
    sends: Vec<String>,
    costs: Option<String>,
    resume: bool,
    allowed: bool,
}

/// What happened to one job in the end.
#[derive(Default)]
struct Outcome {
    status: &'static str,
    seconds: f64,
    reason: Option<String>,
    record: Option<JobRecord>,
}

/// Run `oj make` as asked. Progress and the report are printed here.
pub fn make(ask: &Ask) -> Result<Ended, Vec<String>> {
    let mut library = Library::discover(&kinds::roots(None, &ask.kinds));
    let found = library.kinds.get(&ask.kind).ok_or_else(|| {
        // A kind whose folder is there but does not read says why.
        let mut why = vec![format!("unknown kind '{}'", ask.kind)];
        let named = format!("/{}", ask.kind);
        why.extend(
            library
                .problems
                .iter()
                .filter(|p| p.contains(&named))
                .cloned(),
        );
        why
    })?;
    let spec = found.spec.clone();
    if found.plugin.is_some() {
        return Err(vec![format!(
            "{} is a plugin: oj make runs kinds that give values, texts, pictures or bytes",
            ask.kind
        )]);
    }
    let out = match (&ask.out, ask.plan) {
        (Some(out), _) => out.clone(),
        (None, true) => PathBuf::from("."),
        (None, false) => {
            return Err(vec![
                "give the folder the outputs go to: --out <folder>".to_string()
            ])
        }
    };
    // A patch of its own, which is never written: its bytes are held in
    // memory, and its trust is that of a patch with no pins in that folder,
    // or with the pins `--pins` names.
    let path = out.join("make.oj");
    if let Some(pins) = &ask.pins {
        if !pins.is_file() {
            return Err(vec![format!(
                "--pins {}: there is no such file",
                pins.display()
            )]);
        }
        // What `--out` holds is cleared and written by the run, so pins
        // kept there could be replaced by an output of the same name. (A
        // plan with no `--out` writes nothing.) A take's folder may be a
        // link to elsewhere, and the pins may be named through a link, so
        // both the name given and the file it leads to are looked at.
        let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        let named = match (pins.parent(), pins.file_name()) {
            (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => real(parent).join(name),
            (_, Some(name)) => real(Path::new(".")).join(name),
            _ => real(pins),
        };
        let mut written = vec![real(&out)];
        written.extend((1..=ask.takes.unwrap_or(0)).map(|t| real(&out.join(format!("take-{t}")))));
        let inside = |p: &Path| written.iter().any(|folder| p.starts_with(folder));
        if ask.out.is_some() && (inside(&real(pins)) || inside(&named)) {
            return Err(vec![format!(
                "--pins {}: keep the pins outside the folder --out names, which the run writes",
                pins.display()
            )]);
        }
    }
    let mut store = crate::blobs::Store::beside(&path);
    let mut sets = Vec::new();
    // Pictures from files, which a patch cannot hold: put into the inputs
    // as the patch starts.
    let mut pictures: Vec<(String, oj_core::Blob)> = Vec::new();
    for value in &ask.values {
        let (key, given) = value.split_once('=').ok_or_else(|| {
            vec![format!(
                "'{value}' is not key=value: an input is set as port=value, or port=@file"
            )]
        })?;
        let port = spec.ins.iter().find(|p| p.name == key).ok_or_else(|| {
            let names: Vec<&str> = spec.ins.iter().map(|p| p.name.as_str()).collect();
            vec![format!(
                "{} has no input '{key}' (it has: {})",
                ask.kind,
                names.join(", ")
            )]
        })?;
        let twice = sets.iter().any(|(k, _): &(String, String)| k == key)
            || pictures.iter().any(|(k, _)| k == key);
        if twice {
            return Err(vec![format!("the input '{key}' is set twice")]);
        }
        match constant(port, given, &mut store).map_err(|e| vec![e])? {
            Given::Constant(constant) => sets.push((key.to_string(), constant)),
            Given::Blob(blob) => pictures.push((key.to_string(), blob)),
        }
    }
    let nodes: Vec<(String, Option<usize>)> = match ask.takes {
        None => vec![("make".to_string(), None)],
        Some(n) => {
            if !spec
                .ins
                .iter()
                .any(|p| p.name == "take" && p.ty == "number")
            {
                return Err(vec![format!(
                    "{} has no number input 'take', so --takes cannot ask it for other takes",
                    ask.kind
                )]);
            }
            if sets.iter().any(|(k, _)| k == "take") {
                return Err(vec![
                    "--takes sets 'take' from 1 to N: do not set take= as well".to_string(),
                ]);
            }
            if !(1..=MOST_TAKES).contains(&n) {
                return Err(vec![format!("--takes is from 1 to {MOST_TAKES}")]);
            }
            (1..=n).map(|t| (format!("take{t}"), Some(t))).collect()
        }
    };
    // Each picture from a file comes from a node of its own, over a wire.
    let mut text = String::new();
    if !pictures.is_empty() {
        library.kinds.insert(
            crate::sandbox::GIVEN_KIND.to_string(),
            kinds::Found::host(crate::sandbox::GIVEN_MANIFEST).map_err(|e| vec![e])?,
        );
    }
    let mut wires = String::new();
    for (key, _) in &pictures {
        text.push_str(&format!(
            "node given_{key} {}\n",
            crate::sandbox::GIVEN_KIND
        ));
        for (node, _) in &nodes {
            wires.push_str(&format!("wire given_{key}.picture -> {node}.{key}\n"));
        }
    }
    for (node, take) in &nodes {
        text.push_str(&format!("node {node} {}\n", ask.kind));
        for (key, constant) in &sets {
            text.push_str(&format!("set {node}.{key} {constant}\n"));
        }
        if let Some(take) = take {
            text.push_str(&format!("set {node}.take {take}\n"));
        }
    }
    text.push_str(&wires);
    let specs = library.specs();
    let patch = crate::read_patch(&path, &text, &specs)?;
    let pins = (ask.pins.clone()).unwrap_or_else(|| crate::trust::pins_file(&path));
    let untrusted = crate::trust::hold_to(&path, &pins, &patch, &mut library);
    if !untrusted.is_empty() {
        return Err(untrusted);
    }
    let program = compile(&patch, &specs)
        .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    // Every job the patch holds, in the order they run: nothing runs that
    // is not here.
    let mut jobs: Vec<Job> = Vec::new();
    for step in program.all_steps() {
        let kind = &program.kinds[step.kind as usize];
        let Some(found) = library.kinds.get(kind) else {
            continue;
        };
        if !found.spec.job {
            continue;
        }
        let worker = !found.spec.worker.is_empty();
        let needs = (found.spec.needs.iter())
            .map(|(what, detail)| format!("{what} {detail}").trim().to_string())
            .collect();
        jobs.push(Job {
            node: program.nodes[step.node as usize].clone(),
            kind: kind.clone(),
            version: library.identity(kind).map_err(|e| vec![e])?,
            worker,
            needs,
            sends: found.spec.sends.clone(),
            costs: found.spec.costs.clone(),
            resume: found.spec.resume,
            allowed: !worker || library.allowed(kind).unwrap_or(false),
        });
    }
    if !ask.plan {
        let refused: BTreeSet<&str> = (jobs.iter())
            .filter(|job| !job.allowed)
            .map(|job| job.kind.as_str())
            .collect();
        if !refused.is_empty() {
            return Err(refused
                .iter()
                .map(|kind| {
                    format!(
                        "kind '{kind}' is run by a program on this computer and is not allowed \
                         yet: see what it asks for and allow it with: oj grant {kind}"
                    )
                })
                .collect());
        }
    }
    let version = library.identity(&ask.kind).map_err(|e| vec![e])?;

    let mut sandbox = Sandbox::new(crate::BLOCK).map_err(|e| vec![e])?;
    sandbox.once = true;
    sandbox.plan_only = ask.plan;
    sandbox.refuse_unallowed = !ask.plan;
    sandbox.keep_news = true;
    for (key, blob) in pictures {
        sandbox.given.insert(format!("given_{key}"), blob);
    }
    // A job after a node that failed or was stopped is not run: its inputs
    // would not be what was asked, and it may cost an attempt.
    let upstream = upstream(&program, &jobs);
    sandbox.upstream = upstream.clone();
    // Keep the first file error for the report, however long the job runs.
    let (unwritten_preview, preview_errors) = std::sync::mpsc::sync_channel(1);
    if !ask.plan {
        // Ctrl-C and SIGTERM stop the job under way and start no more.
        sandbox.halt = crate::catch_stop_signals();
        let hurried = "stopped at once by a second Ctrl-C: the jobs under way were killed and nothing was written";
        match ask.json {
            true => crate::last_words(
                format!(
                    "{{\"report\":true,\"kind\":{},\"status\":\"stopped\",\"problems\":[{}]}}",
                    quote(&ask.kind),
                    quote(hurried)
                ),
                true,
            ),
            false => crate::last_words(hurried.to_string(), false),
        }
        let json = ask.json;
        let out = out.clone();
        let mut preview = None;
        sandbox.on_job = Some(Box::new(move |news: &JobNews| {
            if let Err(why) = keep_preview(news, &out, &mut preview) {
                let _ = unwritten_preview.try_send(why);
                // Never advertise a file that could not be written.
                if matches!(news, JobNews::Preview { .. }) {
                    return;
                }
            }
            say_news(news, json, preview.as_deref());
        }));
    }
    let started = std::time::Instant::now();
    let mut player = crate::play::Player::with_sandbox(program, &library, ask.rate, sandbox)
        .map_err(|e| vec![e])?;
    player.sandbox.results.open(ask.plan);
    let lacking = player.stock(&mut store);
    if let Some((hash, _)) = lacking.first() {
        return Err(vec![format!(
            "the bytes of blob:{} are not here (not in the shared folder of stored bytes)",
            crate::hash::hex(hash)
        )]);
    }
    // Clear earlier files only once the inputs are in hand and the run
    // can begin. A plan leaves them alone. A job's busy and progress
    // ports are never written.
    let declared = if spec.job {
        spec.outs.len().saturating_sub(2)
    } else {
        spec.outs.len()
    };
    let made = &spec.outs[..declared];
    if !ask.plan {
        for (node, _) in &nodes {
            clear_outputs(&output_folder(&out, node), made);
        }
    }
    player.prime();
    // Two more ticks of the main clock, for what follows a job there.
    let frames = (ask.rate as usize / 30).max(crate::BLOCK);
    let mut done = 0;
    while done < frames && !crate::stop_asked() {
        player.advance(crate::BLOCK, &mut |_, _| {});
        done += crate::BLOCK;
    }
    let news = std::mem::take(&mut player.sandbox.job_news);
    // A node that is not a job and failed (a trap, a run too long, too
    // much memory) fails the make: what follows it is not what was asked.
    let silenced = std::mem::take(&mut player.sandbox.silenced);
    if ask.plan {
        return say_plan(ask, version, &jobs, &news, &player, &silenced, &upstream);
    }
    let mut outcomes: BTreeMap<String, Outcome> = BTreeMap::new();
    for item in news {
        match item {
            JobNews::Finished(record) => {
                let status = if record.kept { "kept" } else { "ran" };
                outcomes.insert(
                    record.node.clone(),
                    Outcome {
                        status,
                        seconds: record.seconds,
                        reason: None,
                        record: Some(*record),
                    },
                );
            }
            JobNews::Failed {
                node,
                seconds,
                reason,
                ..
            } => {
                outcomes.insert(
                    node,
                    Outcome {
                        status: "failed",
                        seconds,
                        reason: Some(reason),
                        record: None,
                    },
                );
            }
            JobNews::Stopped { node, seconds, .. } => {
                outcomes.insert(
                    node,
                    Outcome {
                        status: "stopped",
                        seconds,
                        ..Outcome::default()
                    },
                );
            }
            _ => {}
        }
    }
    let failed = outcomes.values().any(|o| o.status == "failed") || !silenced.is_empty();
    // Stopped when a job was, or when a job is left that did not run because
    // of it: a Ctrl-C after every job was done stops nothing.
    let all_done = (jobs.iter()).all(|j| outcomes.contains_key(&j.node));
    let stopped =
        outcomes.values().any(|o| o.status == "stopped") || (crate::stop_asked() && !all_done);
    // A job that never came to run, the make being stopped first.
    for job in &jobs {
        outcomes.entry(job.node.clone()).or_insert(Outcome {
            status: if stopped { "stopped" } else { "not run" },
            ..Outcome::default()
        });
    }
    // What each node gave, kept as files.
    let mut written = Vec::new();
    let mut problems: Vec<String> = silenced.iter().map(|(_, said)| said.clone()).collect();
    let mut unwritten = false;
    if let Ok(why) = preview_errors.try_recv() {
        unwritten = true;
        problems.push(why);
    }
    for (node, take) in &nodes {
        // What a node gave is kept only when every job in it ran or was
        // answered: a job that failed or was stopped made nothing.
        let inside = format!("{node}/");
        let unfinished = (outcomes.iter())
            .filter(|(n, _)| *n == node || n.starts_with(&inside))
            .find(|(_, o)| !matches!(o.status, "ran" | "kept"));
        let folder = output_folder(&out, node);
        if !silenced.is_empty() {
            problems.push(format!("nothing of {node} was written: a node failed"));
            continue;
        }
        if let Some((job, outcome)) = unfinished {
            problems.push(format!(
                "nothing of {node} was written: the job of {job} {}",
                match outcome.status {
                    "not run" => "did not run",
                    other => other,
                }
            ));
            continue;
        }
        let engine = player.engine();
        for port in made {
            if port.flow != oj_core::Flow::Value {
                problems.push(format!(
                    "{node}.{}: a {:?} output is not kept as a file by oj make",
                    port.name, port.flow
                ));
                continue;
            }
            let crate::serve::Output { slot, ty, .. } = crate::serve::output_slot(
                &patch,
                &specs,
                engine.program(),
                &format!("{node}.{}", port.name),
            )?;
            match write_output(engine, slot, &ty, &folder, &port.name) {
                Ok(Some(file)) => written.push((*take, port.name.clone(), ty, file)),
                Ok(None) if ty == "picture" => problems.push(format!(
                    "{node}.{}: the picture it gave is empty, so no file was written",
                    port.name
                )),
                Ok(None) => {}
                Err(e) => {
                    unwritten = true;
                    problems.push(e);
                }
            }
        }
    }
    crate::worker::settle();
    // A file that could not be written fails the make: a program that
    // trusts its exit code would look for it.
    let failed = failed || unwritten;
    let ended = match (stopped, failed) {
        (true, _) => Ended::Stopped,
        (false, true) => Ended::Failed,
        (false, false) => Ended::Done,
    };
    let seconds = started.elapsed().as_secs_f64();
    // Release the sandbox's copies of large files before the report
    // reads back what was written to hash it.
    drop(player);
    drop(store);
    say_report(
        ask, version, &jobs, &outcomes, &written, &problems, ended, seconds,
    );
    Ok(ended)
}

/// For each job, the nodes whose outputs reach its inputs, through any
/// nodes between.
fn upstream(
    program: &oj_core::Program,
    jobs: &[Job],
) -> std::collections::HashMap<String, Vec<String>> {
    let mut gives: Vec<(Slot, u32)> = Vec::new();
    for step in program.all_steps() {
        gives.extend(step.outs.iter().map(|slot| (*slot, step.node)));
    }
    let reads = |node: u32| -> Vec<u32> {
        let step = program.all_steps().find(|s| s.node == node);
        let ins = step
            .into_iter()
            .flat_map(|s| s.ins.iter().flat_map(|i| i.slots()));
        ins.flat_map(|slot| {
            (gives.iter())
                .filter(move |(s, _)| *s == slot)
                .map(|(_, n)| *n)
        })
        .collect()
    };
    let mut map = std::collections::HashMap::new();
    for job in jobs {
        let Some(at) = program.nodes.iter().position(|n| *n == job.node) else {
            continue;
        };
        let (mut found, mut look, mut seen) = (Vec::new(), vec![at as u32], BTreeSet::new());
        while let Some(at) = look.pop() {
            for from in reads(at) {
                if seen.insert(from) {
                    found.push(program.nodes[from as usize].clone());
                    look.push(from);
                }
            }
        }
        map.insert(job.node.clone(), found);
    }
    map
}

/// The constant an input is set to from what was given for it: a number,
/// a colour or a text as given, and a picture or bytes from a file
/// (`@file`; a PNG or JPEG for a picture) or as `blob:<hash>`.
fn constant(
    port: &oj_core::PortSpec,
    given: &str,
    store: &mut crate::blobs::Store,
) -> Result<Given, String> {
    let name = &port.name;
    // `@@...` is a text that starts with `@`, not a file.
    if let Some(literal) = given.strip_prefix("@@").filter(|_| port.ty == "text") {
        return Ok(Given::Constant(
            Const::Text(format!("@{literal}")).to_string(),
        ));
    }
    if let Some(file) = given.strip_prefix('@') {
        // Stored bytes may be as large as a stored file; the kind's own
        // memory decides whether it can read them.
        let limit = match port.ty.as_str() {
            "bytes" => oj_core::abi::MAX_FILE,
            "picture" => crate::picture_file::MOST_BYTES,
            _ => crate::sandbox::MAX_BLOB,
        };
        let bytes = read_capped(file, limit)?;
        if !port.is_blob() || port.ty == "text" {
            let text = String::from_utf8(bytes)
                .map_err(|_| format!("{file}: '{name}' takes a text, and the file is not UTF-8"))?;
            return match port.ty.as_str() {
                "text" => Ok(Given::Constant(Const::Text(text).to_string())),
                ty => one_word(ty, name, text.trim()).map(Given::Constant),
            };
        }
        if port.ty == "bytes" {
            return Ok(Given::Constant(format!(
                "blob:{}",
                crate::hash::hex(&store.hold(&bytes))
            )));
        }
        // A PNG or JPEG file, read as a `picture.file` node reads one.
        let bytes = match port.ty.as_str() {
            "picture" => {
                crate::picture_file::read(&bytes)
                    .map_err(|e| format!("{file}: {e}"))?
                    .picture
            }
            _ => bytes,
        };
        if bytes.len() > crate::sandbox::MAX_BLOB {
            return Err(format!("{file}: more bytes than an input may hold"));
        }
        return Ok(Given::Blob(oj_core::Blob::from(bytes)));
    }
    let constant = match port.ty.as_str() {
        "text" => Ok(Const::Text(given.to_string()).to_string()),
        "number" | "colour" => one_word(&port.ty, name, given.trim()),
        "bytes" if given.starts_with("blob:") => one_word("bytes", name, given.trim()),
        ty => Err(format!(
            "'{name}' takes a {ty}: give a file with {name}=@<file>{}",
            if ty == "picture" {
                " (a PNG or JPEG)"
            } else {
                ""
            }
        )),
    };
    constant.map(Given::Constant)
}

/// Read a regular file given as `@file` (a link to one is taken).
fn read_capped(file: &str, most: usize) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let fail = |e: &dyn std::fmt::Display| format!("{file}: {e}");
    let meta = std::fs::metadata(file).map_err(|e| fail(&e))?;
    if !meta.is_file() {
        return Err(fail(&"not a file"));
    }
    let most = most as u64;
    if meta.len() > most {
        return Err(fail(&format!(
            "{} MiB, more than the {} MiB an input may be given",
            meta.len() >> 20,
            most >> 20
        )));
    }
    let mut bytes = Vec::with_capacity(meta.len().min(most + 1) as usize);
    std::fs::File::open(file)
        .and_then(|f| f.take(most + 1).read_to_end(&mut bytes))
        .map_err(|e| fail(&e))?;
    match bytes.len() as u64 > most {
        true => Err(fail(&"it grew while it was read")),
        false => Ok(bytes),
    }
}

/// A number, a colour or stored bytes as the patch writes them, read from
/// what was given with the patch's own reader and written again: never
/// more than the one constant (a new line in it cannot add a line to the
/// patch).
fn one_word(ty: &str, name: &str, given: &str) -> Result<String, String> {
    let read = Const::parse(given).ok();
    match (ty, read) {
        ("number", Some(c @ Const::Number(v))) if v.is_finite() => Ok(c.to_string()),
        ("colour", Some(c @ Const::Colour(parts))) if parts.iter().all(|v| v.is_finite()) => {
            Ok(c.to_string())
        }
        ("bytes", Some(c @ Const::Blob { .. })) => Ok(c.to_string()),
        ("colour", _) => Err(format!(
            "'{name}' takes a colour, three or four numbers such as 1,0.5,0, found '{}'",
            given.escape_debug()
        )),
        (ty, _) => Err(format!(
            "'{name}' takes a {ty}, found '{}'",
            given.escape_debug()
        )),
    }
}

/// What an input is given: a constant the patch holds, or bytes it cannot.
enum Given {
    Constant(String),
    Blob(oj_core::Blob),
}

/// A job inside a kind made of a patch (`take2/paint`) belongs to the
/// same folder as the node that holds it (`take2`).
fn output_folder(out: &Path, node: &str) -> PathBuf {
    match node.split('/').next().and_then(|n| n.strip_prefix("take")) {
        Some(take) => out.join(format!("take-{take}")),
        None => out.to_path_buf(),
    }
}

/// A preview is replaced the same way as a finished picture. A reader
/// can open either file at any time and always get a whole PNG.
fn write_picture(file: &Path, width: u32, height: u32, picture: &[u8]) -> Result<(), String> {
    let folder = file.parent().expect("a picture has an output folder");
    let beside = fresh_beside(folder);
    let rgba = &picture[crate::sandbox::PICTURE_HEAD..];
    crate::png::write(&beside, width, height, rgba)
        .and_then(|()| std::fs::rename(&beside, file))
        .map_err(|e| {
            let _ = std::fs::remove_file(&beside);
            format!("{}: {e}", file.display())
        })
}

/// Write what an output holds into `folder`: a picture as `<port>.png`, a
/// text, a number or a colour as `<port>.txt`, a WAV, FLAC, safetensors or
/// ustar archive file by its format, other bytes as `<port>.bin`. An empty
/// picture or bytes is not written. Returns the file.
fn write_output(
    engine: &oj_core::Engine,
    slot: Slot,
    ty: &str,
    folder: &Path,
    port: &str,
) -> Result<Option<PathBuf>, String> {
    std::fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let (file, bytes): (PathBuf, Option<Cow<'_, [u8]>>) = match slot {
        Slot::Value(_) => (
            folder.join(format!("{port}.txt")),
            Some(Cow::Owned(
                format!("{}\n", engine.value(slot).unwrap_or(0.0)).into_bytes(),
            )),
        ),
        Slot::Colour(_) => {
            let [r, g, b, a] = engine.colour(slot).unwrap_or_default();
            (
                folder.join(format!("{port}.txt")),
                Some(Cow::Owned(format!("{r},{g},{b},{a}\n").into_bytes())),
            )
        }
        Slot::Blob(_) => {
            let blob = engine.blob(slot).map(|b| b.as_ref()).unwrap_or_default();
            match ty {
                "text" => (
                    folder.join(format!("{port}.txt")),
                    Some(Cow::Borrowed(blob)),
                ),
                _ if blob.is_empty() => return Ok(None),
                "picture" => {
                    let (width, height) = crate::sandbox::picture_size(blob)
                        .filter(|(w, h)| *w > 0 && *h > 0)
                        .unwrap_or((0, 0));
                    if width == 0 {
                        return Ok(None);
                    }
                    let file = folder.join(format!("{port}.png"));
                    write_picture(&file, width, height, blob)?;
                    (file, None)
                }
                _ => {
                    let ending = match (blob.get(..4), blob.get(8..12)) {
                        (Some(b"RIFF"), Some(b"WAVE")) => "wav",
                        (Some(b"fLaC"), _) => "flac",
                        _ if is_safetensors(blob) => "safetensors",
                        _ if is_ustar(blob) => "tar",
                        _ => "bin",
                    };
                    (
                        folder.join(format!("{port}.{ending}")),
                        Some(Cow::Borrowed(blob)),
                    )
                }
            }
        }
        Slot::Stream(_) | Slot::Event(_) => return Ok(None),
    };
    if let Some(bytes) = bytes {
        // Into a new file beside it, then moved over it: never written
        // through a link left at its name, never found half written.
        let beside = fresh_beside(folder);
        let written = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&beside)
            .and_then(|mut f| std::io::Write::write_all(&mut f, &bytes))
            .and_then(|()| std::fs::rename(&beside, &file));
        written.map_err(|e| {
            let _ = std::fs::remove_file(&beside);
            format!("{}: {e}", file.display())
        })?;
    }
    Ok(Some(file))
}

/// A name in `folder` for a file being written, made only for it.
/// A safetensors file by its shape, as a WAV file is told by its first
/// bytes: an 8-byte little-endian length, a JSON header of that length,
/// and tensors that end where the file ends. Whether it holds a LoRA is
/// for the kind that made it to say.
/// A ustar header: the magic at 257 and a header checksum that adds up,
/// so a binary that only happens to hold "ustar" there stays `.bin`.
fn is_ustar(bytes: &[u8]) -> bool {
    let Some(header) = bytes.get(..512) else {
        return false;
    };
    if &header[257..262] != b"ustar" {
        return false;
    }
    let field = &header[148..156];
    let digits = field
        .iter()
        .skip_while(|b| **b == b' ')
        .take_while(|b| (b'0'..=b'7').contains(*b));
    let mut stored = 0u32;
    let mut count = 0;
    for digit in digits {
        stored = stored * 8 + u32::from(digit - b'0');
        count += 1;
    }
    let sum: u32 = header
        .iter()
        .enumerate()
        .map(|(i, b)| {
            if (148..156).contains(&i) {
                32
            } else {
                u32::from(*b)
            }
        })
        .sum();
    count > 0 && stored == sum
}

fn is_safetensors(bytes: &[u8]) -> bool {
    let Some((length, rest)) = bytes.split_first_chunk::<8>() else {
        return false;
    };
    let Some((header, data)) = usize::try_from(u64::from_le_bytes(*length))
        .ok()
        .filter(|n| *n <= 100_000_000)
        .and_then(|n| rest.split_at_checked(n))
    else {
        return false;
    };
    let Ok(serde_json::Value::Object(header)) = serde_json::from_slice(header) else {
        return false;
    };
    let ends = header
        .iter()
        .filter(|(name, _)| *name != "__metadata__")
        .map(|(_, tensor)| tensor.get("data_offsets")?.get(1)?.as_u64())
        .collect::<Option<Vec<u64>>>();
    ends.is_some_and(|ends| ends.into_iter().max().unwrap_or(0) == data.len() as u64)
}

fn fresh_beside(folder: &Path) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH))
        .map_or(0, |d| d.as_nanos());
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let id = crate::hash::of(format!("{}.{nanos}.{n}", std::process::id()).as_bytes());
    folder.join(format!(".oj-make-{}.tmp", &crate::hash::hex(&id)[..16]))
}

/// Remove the preview and the files `oj make` writes for these outputs, as
/// an earlier run left them, and no other: `<port>.png` for a picture,
/// `.txt` for a number, a colour or a text, `.wav`, `.flac`, `.safetensors`, `.tar` or `.bin` for
/// bytes (as [`write_output`] names them). A link there is removed, not
/// what it leads to.
fn clear_outputs(folder: &Path, outs: &[oj_core::PortSpec]) {
    let _ = std::fs::remove_file(folder.join("preview.png"));
    for port in outs.iter().filter(|p| p.flow == oj_core::Flow::Value) {
        let endings: &[&str] = match port.ty.as_str() {
            "picture" => &["png"],
            "number" | "colour" | "text" => &["txt"],
            _ => &["wav", "flac", "safetensors", "tar", "bin"],
        };
        for ending in endings {
            let file = folder.join(format!("{}.{ending}", port.name));
            if std::fs::symlink_metadata(&file).is_ok_and(|m| !m.is_dir()) {
                let _ = std::fs::remove_file(&file);
            }
        }
    }
}

/// One worker's job at a time. Only its own successful end removes
/// what it showed, before the finished line reaches a reader.
fn keep_preview(news: &JobNews, out: &Path, preview: &mut Option<PathBuf>) -> Result<(), String> {
    match news {
        JobNews::Preview { node, picture } => {
            let folder =
                std::path::absolute(output_folder(out, node)).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
            let file = folder.join("preview.png");
            write_picture(&file, picture.width, picture.height, &picture.bytes)?;
            *preview = Some(file);
        }
        JobNews::Finished(_) => {
            if let Some(file) = preview.take() {
                if let Err(e) = std::fs::remove_file(&file) {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        return Err(format!("{}: {e}", file.display()));
                    }
                }
            }
        }
        JobNews::Failed { .. } | JobNews::Stopped { .. } => *preview = None,
        _ => {}
    }
    Ok(())
}

/// Say what happened to a job as it happens: a JSON line on the output, or
/// a line for people on the error output.
fn say_news(news: &JobNews, json: bool, preview: Option<&Path>) {
    if json {
        let line = match news {
            JobNews::Started { node, kind } => format!(
                "{{\"event\":\"started\",\"node\":{},\"kind\":{}}}",
                quote(node),
                quote(kind)
            ),
            JobNews::Progress { node, amount, word } => format!(
                "{{\"event\":\"progress\",\"node\":{},\"progress\":{amount:.3}{}}}",
                quote(node),
                word.as_ref()
                    .map_or(String::new(), |w| format!(",\"word\":{}", quote(w)))
            ),
            JobNews::Preview { node, picture } => {
                let file = preview.expect("the preview was written");
                format!(
                    "{{\"event\":\"preview\",\"node\":{},\"file\":{},\"width\":{},\"height\":{}}}",
                    quote(node),
                    quote(&file.display().to_string()),
                    picture.width,
                    picture.height,
                )
            }
            JobNews::Finished(record) => format!(
                "{{\"event\":\"finished\",\"node\":{},\"kind\":{},\"version\":{},\"seconds\":{:.3},\"kept\":{}}}",
                quote(&record.node),
                quote(&record.kind),
                quote(&crate::hash::hex(&record.version)),
                record.seconds,
                record.kept
            ),
            JobNews::Failed {
                node,
                kind,
                seconds,
                reason,
                ..
            } => format!(
                "{{\"event\":\"failed\",\"node\":{},\"kind\":{},\"seconds\":{seconds:.3},\"reason\":{}}}",
                quote(node),
                quote(kind),
                quote(reason)
            ),
            JobNews::Stopped {
                node,
                kind,
                seconds,
                ..
            } => format!(
                "{{\"event\":\"stopped\",\"node\":{},\"kind\":{},\"seconds\":{seconds:.3}}}",
                quote(node),
                quote(kind)
            ),
            // `oj make` runs one job at a time and waits for each: nothing waits its turn.
            JobNews::Would { .. } | JobNews::Waiting { .. } => return,
        };
        println!("{line}");
        return;
    }
    match news {
        JobNews::Started { node, kind } => eprintln!("{node}: {kind} started"),
        JobNews::Progress { node, amount, word } => eprintln!(
            "{node}: {:.0}%{}",
            amount * 100.0,
            word.as_ref().map_or(String::new(), |w| format!(" {w}"))
        ),
        JobNews::Finished(record) if record.kept => {
            eprintln!("{}: answered from kept results", record.node)
        }
        JobNews::Finished(record) => eprintln!("{}: done in {:.1} s", record.node, record.seconds),
        JobNews::Failed { node, reason, .. } => eprintln!("{node}: failed: {reason}"),
        JobNews::Stopped { node, .. } => eprintln!("{node}: stopped"),
        JobNews::Preview { .. } | JobNews::Would { .. } | JobNews::Waiting { .. } => {}
    }
}

/// A list of texts as JSON.
fn texts(list: &[String]) -> String {
    let quoted: Vec<String> = list.iter().map(|t| quote(t)).collect();
    format!("[{}]", quoted.join(","))
}

/// The facts of a job that the plan and the report both give.
fn job_fields(job: &Job) -> String {
    format!(
        "\"node\":{},\"kind\":{},\"version\":{},\"worker\":{},\"needs\":{},\"sends\":{},\"costs\":{}",
        quote(&job.node),
        quote(&job.kind),
        quote(&crate::hash::hex(&job.version)),
        job.worker,
        texts(&job.needs),
        texts(&job.sends),
        job.costs.as_deref().map_or("null".to_string(), quote),
    )
}

/// Say the plan: every job the patch holds, in the order they run, with
/// whether a kept result answers it. A job after one that would run cannot
/// know that until its inputs are made: its `kept` is `null` and `after`
/// names the jobs it waits for.
fn say_plan(
    ask: &Ask,
    version: [u8; 32],
    jobs: &[Job],
    news: &[JobNews],
    player: &crate::play::Player,
    silenced: &[(String, String)],
    upstream: &std::collections::HashMap<String, Vec<String>>,
) -> Result<Ended, Vec<String>> {
    let program = player.engine().program();
    let mut kept: BTreeMap<&str, bool> = BTreeMap::new();
    let mut keys = BTreeMap::new();
    for item in news {
        match item {
            JobNews::Finished(record) => drop(kept.insert(&record.node, record.kept)),
            JobNews::Would { node, key, .. } => {
                kept.insert(node, false);
                if let Some(key) = key {
                    keys.insert(node, *key);
                }
            }
            _ => {}
        }
    }
    // Which node reads what which other node gives.
    let mut gives: Vec<(Slot, u32)> = Vec::new();
    for step in program.all_steps() {
        gives.extend(step.outs.iter().map(|slot| (*slot, step.node)));
    }
    let reads = |node: u32| -> Vec<u32> {
        let step = program.all_steps().find(|s| s.node == node);
        let ins = step
            .into_iter()
            .flat_map(|s| s.ins.iter().flat_map(|i| i.slots()));
        ins.flat_map(|slot| {
            (gives.iter())
                .filter(move |(s, _)| *s == slot)
                .map(|(_, n)| *n)
        })
        .collect()
    };
    let index = |name: &str| program.nodes.iter().position(|n| n == name);
    // The jobs each node comes after, through any nodes between.
    let would: BTreeSet<u32> = (jobs.iter())
        .filter(|job| kept.get(job.node.as_str()) == Some(&false))
        .filter_map(|job| index(&job.node).map(|i| i as u32))
        .collect();
    let after = |node: u32| -> BTreeSet<u32> {
        let (mut found, mut look, mut seen) = (BTreeSet::new(), vec![node], BTreeSet::new());
        while let Some(at) = look.pop() {
            for from in reads(at) {
                if seen.insert(from) {
                    if would.contains(&from) {
                        found.insert(from);
                    }
                    look.push(from);
                }
            }
        }
        found
    };
    let store = player.sandbox.results.dir.as_deref();
    let mut lines = Vec::new();
    let (mut runs, mut attempts) = (0, 0);
    let mut problems: Vec<String> = silenced.iter().map(|(_, said)| said.clone()).collect();
    for job in jobs {
        // A job after a node that failed would not run.
        let after_failed = (upstream.get(&job.node).into_iter().flatten())
            .find(|n| silenced.iter().any(|(s, _)| s == *n));
        if let Some(failed) = after_failed {
            problems.push(format!("{} would not run: {failed} failed first", job.node));
            lines.push((job, None, Vec::new(), false));
            continue;
        }
        let waits: Vec<String> = index(&job.node)
            .map(|i| after(i as u32))
            .unwrap_or_default()
            .iter()
            .map(|n| program.nodes[*n as usize].clone())
            .collect();
        let known = match waits.is_empty() {
            true => kept.get(job.node.as_str()).copied(),
            false => None,
        };
        if known != Some(true) {
            runs += 1;
            attempts += (job.costs.as_deref() == Some("attempt")) as usize;
        }
        // A job after one that would run has no known inputs yet.
        let resumes = job.resume
            && known == Some(false)
            && store.is_some_and(|dir| {
                keys.get(&job.node)
                    .copied()
                    .or_else(|| {
                        player
                            .sandbox
                            .planned_key(&job.node, &job.version, ask.rate)
                    })
                    .is_some_and(|key| crate::worker::work::exists(dir, &key))
            });
        lines.push((job, known, waits, resumes));
    }
    if ask.json {
        let listed: Vec<String> = lines
            .iter()
            .map(|(job, known, waits, resumes)| {
                format!(
                    "{{{}{}{},\"allowed\":{},\"kept\":{},\"after\":{}}}",
                    job_fields(job),
                    if job.resume { ",\"resume\":true" } else { "" },
                    if *resumes { ",\"resumes\":true" } else { "" },
                    job.allowed,
                    known.map_or("null".to_string(), |k| k.to_string()),
                    texts(waits)
                )
            })
            .collect();
        println!(
            "{{\"plan\":true,\"kind\":{},\"version\":{},\"jobs\":[{}],\"runs\":{runs},\"attempts\":{attempts},\"problems\":{}}}",
            quote(&ask.kind),
            quote(&crate::hash::hex(&version)),
            listed.join(","),
            texts(&problems)
        );
    } else {
        println!("oj make {} would run these jobs, in this order:", ask.kind);
        for (job, known, waits, resumes) in &lines {
            let answer = match known {
                Some(true) => "answered from kept results".to_string(),
                Some(false) if *resumes => "resumes from earlier work".to_string(),
                Some(false) => "runs".to_string(),
                None => format!(
                    "runs unless kept results answer it once {} ran",
                    waits.join(", ")
                ),
            };
            println!("  {} ({}): {answer}", job.node, job.kind);
            if job.worker {
                let allowed = match job.allowed {
                    true => "allowed on this computer",
                    false => "not allowed on this computer yet (oj grant)",
                };
                println!("    a worker, {allowed}");
            }
            for need in &job.needs {
                println!("    needs {need}");
            }
            for service in &job.sends {
                println!("    sends its inputs to {service}");
            }
            if let Some(costs) = &job.costs {
                println!("    costs an {costs}");
            }
        }
        println!("{runs} may run, {attempts} of them cost an attempt");
        for problem in &problems {
            println!("note: {problem}");
        }
    }
    match silenced.is_empty() {
        true => Ok(Ended::Done),
        false => Ok(Ended::Failed),
    }
}

/// Say the report: every job with what happened to it, every output with
/// its file.
#[allow(clippy::too_many_arguments)]
fn say_report(
    ask: &Ask,
    version: [u8; 32],
    jobs: &[Job],
    outcomes: &BTreeMap<String, Outcome>,
    written: &[(Option<usize>, String, String, PathBuf)],
    problems: &[String],
    ended: Ended,
    seconds: f64,
) {
    let status = match ended {
        Ended::Done => "done",
        Ended::Failed => "failed",
        Ended::Stopped => "stopped",
    };
    let said_of = |outcome: &Outcome| -> Option<String> {
        let record = outcome.record.as_ref()?;
        let said = record
            .outputs
            .iter()
            .find(|(port, ty, _)| port == "said" && ty == "text");
        match said {
            Some((_, _, Kept::Blob(text))) => Some(String::from_utf8_lossy(text).into_owned()),
            _ => None,
        }
    };
    let file_of = |file: &Path| -> (String, String, Option<(u32, u32)>) {
        let bytes = std::fs::read(file).unwrap_or_default();
        let size = match file.extension().is_some_and(|e| e == "png") {
            true => crate::png::size(&bytes),
            false => None,
        };
        let shown = std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf());
        (
            shown.display().to_string(),
            crate::hash::hex(&crate::hash::of(&bytes)),
            size,
        )
    };
    if ask.json {
        let listed: Vec<String> = jobs
            .iter()
            .map(|job| {
                let empty = Outcome::default();
                let outcome = outcomes.get(&job.node).unwrap_or(&empty);
                let mut fields = format!(
                    "{{{},\"status\":{},\"seconds\":{:.3},\"kept\":{}",
                    job_fields(job),
                    quote(outcome.status),
                    outcome.seconds,
                    outcome.status == "kept"
                );
                if let Some(said) = said_of(outcome) {
                    fields.push_str(&format!(",\"said\":{}", quote(&said)));
                }
                if let Some(reason) = &outcome.reason {
                    fields.push_str(&format!(",\"reason\":{}", quote(reason)));
                }
                fields + "}"
            })
            .collect();
        let outputs: Vec<String> = written
            .iter()
            .map(|(take, port, ty, file)| {
                let (file, sha, size) = file_of(file);
                let mut fields = String::from("{");
                if let Some(take) = take {
                    fields.push_str(&format!("\"take\":{take},"));
                }
                fields.push_str(&format!(
                    "\"port\":{},\"type\":{},\"file\":{},\"sha256\":{}",
                    quote(port),
                    quote(ty),
                    quote(&file),
                    quote(&sha)
                ));
                if let Some((w, h)) = size {
                    fields.push_str(&format!(",\"width\":{w},\"height\":{h}"));
                }
                fields + "}"
            })
            .collect();
        println!(
            "{{\"report\":true,\"kind\":{},\"version\":{},\"status\":{},\"seconds\":{seconds:.3},\"jobs\":[{}],\"outputs\":[{}],\"problems\":{}}}",
            quote(&ask.kind),
            quote(&crate::hash::hex(&version)),
            quote(status),
            listed.join(","),
            outputs.join(","),
            texts(problems)
        );
        return;
    }
    for job in jobs {
        let empty = Outcome::default();
        let outcome = outcomes.get(&job.node).unwrap_or(&empty);
        match &outcome.reason {
            Some(reason) => println!("{} ({}): {}: {reason}", job.node, job.kind, outcome.status),
            None => println!(
                "{} ({}): {} in {:.1} s",
                job.node, job.kind, outcome.status, outcome.seconds
            ),
        }
        if let Some(said) = said_of(outcome) {
            for line in said.lines() {
                println!("  said: {line}");
            }
        }
    }
    for (_, _, _, file) in written {
        let (file, sha, size) = file_of(file);
        match size {
            Some((w, h)) => println!("wrote {file} ({w} by {h}, SHA-256 {sha})"),
            None => println!("wrote {file} (SHA-256 {sha})"),
        }
    }
    for problem in problems {
        println!("note: {problem}");
    }
    println!("{status} in {seconds:.1} s");
}
