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
    // memory, and its trust is that of a patch with no pins in that folder.
    let path = out.join("make.oj");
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
    let untrusted = crate::trust::hold(&path, &patch, &mut library);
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
    if !ask.plan {
        // Ctrl-C and SIGTERM stop the job under way and start no more.
        sandbox.halt = crate::catch_stop_signals();
        let json = ask.json;
        sandbox.on_job = Some(Box::new(move |news: &JobNews| say_news(news, json)));
    }
    let started = std::time::Instant::now();
    let mut player = crate::play::Player::with_sandbox(program, &library, ask.rate, sandbox)
        .map_err(|e| vec![e])?;
    player.sandbox.results.dir = crate::results_dir();
    let lacking = player.stock(&mut store);
    if let Some((hash, _)) = lacking.first() {
        return Err(vec![format!(
            "the bytes of blob:{} are not here (not in the shared folder of stored bytes)",
            crate::hash::hex(hash)
        )]);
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
    if ask.plan {
        return say_plan(ask, version, &jobs, &news, player.engine().program());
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
    let stopped = crate::stop_asked() || outcomes.values().any(|o| o.status == "stopped");
    let failed = outcomes.values().any(|o| o.status == "failed");
    // A job that never came to run, the make being stopped first.
    for job in &jobs {
        outcomes.entry(job.node.clone()).or_insert(Outcome {
            status: if stopped { "stopped" } else { "not run" },
            ..Outcome::default()
        });
    }
    // What each node gave, kept as files.
    let mut written = Vec::new();
    let mut problems = Vec::new();
    for (node, take) in &nodes {
        // What a node gave is kept only when every job in it ran or was
        // answered: a job that failed or was stopped made nothing.
        let inside = format!("{node}/");
        let unfinished = (outcomes.iter())
            .filter(|(n, _)| *n == node || n.starts_with(&inside))
            .find(|(_, o)| !matches!(o.status, "ran" | "kept"));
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
        let folder = match take {
            Some(take) => out.join(format!("take-{take}")),
            None => out.clone(),
        };
        let engine = player.engine();
        let declared = match spec.job {
            true => spec.outs.len().saturating_sub(2),
            false => spec.outs.len(),
        };
        for port in &spec.outs[..declared] {
            if port.flow != oj_core::Flow::Value {
                problems.push(format!(
                    "{node}.{}: a {:?} output is not kept as a file by oj make",
                    port.name, port.flow
                ));
                continue;
            }
            let (slot, ty) = crate::serve::output_slot(
                &patch,
                &specs,
                engine.program(),
                &format!("{node}.{}", port.name),
            )?;
            match write_output(engine, slot, &ty, &folder, &port.name) {
                Ok(Some(file)) => written.push((*take, port.name.clone(), ty, file)),
                Ok(None) => {}
                Err(e) => problems.push(e),
            }
        }
    }
    crate::worker::settle();
    let ended = match (stopped, failed) {
        (true, _) => Ended::Stopped,
        (false, true) => Ended::Failed,
        (false, false) => Ended::Done,
    };
    let seconds = started.elapsed().as_secs_f64();
    say_report(
        ask, version, &jobs, &outcomes, &written, &problems, ended, seconds,
    );
    Ok(ended)
}

/// The constant an input is set to from what was given for it: a number,
/// a colour or a text as given, and a picture or bytes from a file
/// (`@file`; a PNG for a picture) or as `blob:<hash>`.
fn constant(
    port: &oj_core::PortSpec,
    given: &str,
    store: &mut crate::blobs::Store,
) -> Result<Given, String> {
    let name = &port.name;
    if let Some(file) = given.strip_prefix('@') {
        if !port.is_blob() || port.ty == "text" {
            let bytes = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
            let text = String::from_utf8(bytes)
                .map_err(|_| format!("{file}: '{name}' takes a text, and the file is not UTF-8"))?;
            return match port.ty.as_str() {
                "text" => Ok(Given::Constant(Const::Text(text).to_string())),
                _ => Ok(Given::Constant(text.trim().to_string())),
            };
        }
        let bytes = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
        let bytes = match port.ty.as_str() {
            "picture" => {
                let (width, height, rgba) =
                    crate::png::read(&bytes).map_err(|e| format!("{file}: {e}"))?;
                crate::png::picture(width, height, &rgba)
            }
            _ => bytes,
        };
        if bytes.len() > crate::sandbox::MAX_BLOB {
            return Err(format!("{file}: more bytes than an input may hold"));
        }
        // Stored bytes a patch names; anything else a patch cannot hold.
        return match port.ty.as_str() {
            "bytes" => Ok(Given::Constant(format!(
                "blob:{}",
                crate::hash::hex(&store.hold(&bytes))
            ))),
            _ => Ok(Given::Blob(oj_core::Blob::from(bytes))),
        };
    }
    let constant = match port.ty.as_str() {
        "text" => Ok(Const::Text(given.to_string()).to_string()),
        "number" => given
            .trim()
            .parse::<f32>()
            .ok()
            .filter(|v| v.is_finite())
            .map(|v| v.to_string())
            .ok_or_else(|| format!("'{name}' takes a number, found '{given}'")),
        "colour" => Ok(given.trim().to_string()),
        "bytes" if given.starts_with("blob:") => Ok(given.trim().to_string()),
        ty => Err(format!(
            "'{name}' takes a {ty}: give a file with {name}=@<file>{}",
            if ty == "picture" { " (a PNG)" } else { "" }
        )),
    };
    constant.map(Given::Constant)
}

/// What an input is given: a constant the patch holds, or bytes it cannot.
enum Given {
    Constant(String),
    Blob(oj_core::Blob),
}

/// Write what an output holds into `folder`: a picture as `<port>.png`, a
/// text, a number or a colour as `<port>.txt`, a WAV or FLAC sound as
/// `.wav` or `.flac`, other bytes as `<port>.bin`. An empty picture or
/// bytes is not written. Returns the file.
fn write_output(
    engine: &oj_core::Engine,
    slot: Slot,
    ty: &str,
    folder: &Path,
    port: &str,
) -> Result<Option<PathBuf>, String> {
    std::fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let (file, bytes): (PathBuf, Option<Vec<u8>>) = match slot {
        Slot::Value(_) => (
            folder.join(format!("{port}.txt")),
            Some(format!("{}\n", engine.value(slot).unwrap_or(0.0)).into_bytes()),
        ),
        Slot::Colour(_) => {
            let [r, g, b, a] = engine.colour(slot).unwrap_or_default();
            (
                folder.join(format!("{port}.txt")),
                Some(format!("{r},{g},{b},{a}\n").into_bytes()),
            )
        }
        Slot::Blob(_) => {
            let blob = engine.blob(slot).map(|b| b.to_vec()).unwrap_or_default();
            match ty {
                "text" => (folder.join(format!("{port}.txt")), Some(blob)),
                _ if blob.is_empty() => return Ok(None),
                "picture" => {
                    let (width, height) = crate::sandbox::picture_size(&blob)
                        .filter(|(w, h)| *w > 0 && *h > 0)
                        .unwrap_or((0, 0));
                    if width == 0 {
                        return Ok(None);
                    }
                    let file = folder.join(format!("{port}.png"));
                    let rgba = &blob[crate::sandbox::PICTURE_HEAD..];
                    crate::png::write(&file, width, height, rgba)
                        .map_err(|e| format!("{}: {e}", file.display()))?;
                    (file, None)
                }
                _ => {
                    let ending = match (blob.get(..4), blob.get(8..12)) {
                        (Some(b"RIFF"), Some(b"WAVE")) => "wav",
                        (Some(b"fLaC"), _) => "flac",
                        _ => "bin",
                    };
                    (folder.join(format!("{port}.{ending}")), Some(blob))
                }
            }
        }
        Slot::Stream(_) | Slot::Event(_) => return Ok(None),
    };
    if let Some(bytes) = bytes {
        std::fs::write(&file, bytes).map_err(|e| format!("{}: {e}", file.display()))?;
    }
    Ok(Some(file))
}

/// Say what happened to a job as it happens: a JSON line on the output, or
/// a line for people on the error output.
fn say_news(news: &JobNews, json: bool) {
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
            JobNews::Would { .. } => return,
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
        JobNews::Would { .. } => {}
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
    program: &oj_core::Program,
) -> Result<Ended, Vec<String>> {
    let mut kept: BTreeMap<&str, bool> = BTreeMap::new();
    for item in news {
        match item {
            JobNews::Finished(record) => drop(kept.insert(&record.node, record.kept)),
            JobNews::Would { node, .. } => drop(kept.insert(node, false)),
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
        let ins = step.into_iter().flat_map(|s| s.ins.iter().map(|i| i.slot));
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
    let mut lines = Vec::new();
    let (mut runs, mut attempts) = (0, 0);
    for job in jobs {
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
        lines.push((job, known, waits));
    }
    if ask.json {
        let listed: Vec<String> = lines
            .iter()
            .map(|(job, known, waits)| {
                format!(
                    "{{{},\"allowed\":{},\"kept\":{},\"after\":{}}}",
                    job_fields(job),
                    job.allowed,
                    known.map_or("null".to_string(), |k| k.to_string()),
                    texts(waits)
                )
            })
            .collect();
        println!(
            "{{\"plan\":true,\"kind\":{},\"version\":{},\"jobs\":[{}],\"runs\":{runs},\"attempts\":{attempts}}}",
            quote(&ask.kind),
            quote(&crate::hash::hex(&version)),
            listed.join(",")
        );
    } else {
        println!("oj make {} would run these jobs, in this order:", ask.kind);
        for (job, known, waits) in &lines {
            let answer = match known {
                Some(true) => "answered from kept results".to_string(),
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
    }
    Ok(Ended::Done)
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
            true => crate::png::read(&bytes).ok().map(|(w, h, _)| (w, h)),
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
