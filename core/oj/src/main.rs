//! `oj`: check, edit and run Openjammer patches without a window.

use oj::kinds::{self, Library};
use oj::{load, BLOCK};
use oj_core::{compile, Engine, Op, Patch};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

const USAGE: &str = "\
oj: run Openjammer patches

  oj check <patch> [--clocks] [--formats]
                                       validate a patch and print every problem;
                                         --clocks lists the clock of each node,
                                         --formats what each wire carries and
                                         the converters put on wires
  oj render <patch> [--seconds N | --song] [--from SEC] [--until BEATS] [--tail N|auto]
           [--out FILE] [--rate HZ] [--bits 16|24|32f] [--format wav|flac]
           [--values FILE.csv] [--pictures DIR] [--input-file FILE.wav]
           [--takes DIR] [--only TRACK]
                                       run a patch on the offline clock; --song
                                         plays until the transport reaches the
                                         end of the song's last clip (or --until
                                         BEATS, keeping audio from --from SEC),
                                         and --tail keeps N seconds more (auto:
                                         until it is quiet); --out writes a WAV
                                         of 32-bit floats unless --bits and
                                         --format say otherwise (16 bits are
                                         dithered); --only plays one track of
                                         the song alone, without the master;
                                         --values writes what its ctl.probe
                                         nodes read; --input-file is what
                                         audio.in hears; --takes keeps what
                                         audio.recorder took
  oj make <kind> [<port>=<value> ...] [<port>=@<file>] --out DIR [--takes N] [--pins FILE] [--json]
                                       run one kind once, a kind made of a patch
                                         too, with no patch written, and keep
                                         its outputs in DIR (<port>.png for a
                                         picture, .txt for a text or number);
                                         @file gives a picture (PNG, JPEG) or bytes;
                                         --takes N makes N takes, its take input
                                         set from 1 to N, into DIR/take-<n>/;
                                         --json prints progress as JSON lines
                                         and a report at the end; --pins FILE
                                         holds its kinds to the pins in FILE
                                         (pin <kind> <hash> lines) in place of
                                         DIR/make.oj.pins, which it never writes
  oj make <kind> [<port>=<value> ...] --plan [--pins FILE] [--json]
                                       run nothing: say which jobs would run,
                                         what each needs, sends and costs,
                                         whether it is allowed here and whether
                                         a kept result answers it
  oj op <patch> <op ...>               apply one op to a patch file, e.g.
                                         oj op song.oj set lp.cutoff 800
  oj fmt <patch>                       rewrite a patch as its shortest op list
  oj kinds [<patch>] [--json]          list every kind with its ports and ranges;
                                         naming a patch adds the kinds beside it
  oj addons [--json]                   list the add-ons, which are on, and whether
                                         the app adds the one a file needs without
                                         asking (always)
  oj addon add|remove <id>             add an add-on to the app, or take it away:
                                         an app that runs shows it at once; a patch
                                         plays the same either way
  oj addon always on|off               add what a file needs without asking, or ask
  oj pin <patch>                       pin the kinds a patch uses to what they are
                                         now, in <patch>.pins; a pinned kind that
                                         changes does not run until pinned again
  oj freeze <patch>                    keep the kinds a patch uses, built, in
                                         <patch>.frozen and pin the patch to them:
                                         it then plays the same with no compiler
                                         and while its kinds are edited further
  oj thaw <patch>                      remove <patch>.frozen, so the patch uses
                                         the kinds as they are edited again
  oj grant <kind> [<patch>] [--show] [--json] [--version HASH]
                                       allow this version of a kind to run its worker
                                         program with what its manifest needs, or
                                         a written kind (made.*, kind.sig or
                                         kind.rs) to run;
                                         --show only says what it would allow,
                                         --json says it as JSON (for an app's
                                         dialog), --version allows it only when
                                         the kind is still the version shown
  oj grant --revoke <kind> [--json]    take back every grant of a kind: a served
                                         patch stops its nodes at once
  oj build [patch] [--out DIR]         build every kind that changed, with the
                                         patch's own kinds/ when a patch is named;
                                         --out fills a folder with what a page
                                         needs to run them: kinds.txt, <kind>.oj
                                         for every kind, <kind>.wasm for a built
                                         one, <kind>.patch.oj for one made of a patch
  oj prebuilt build <dir>              build every shipped kind ahead of time into
                                         <dir> (a <kind>.wasm each and an index),
                                         so an installed oj runs them with no
                                         compiler; $OJ_PREBUILT, or prebuilt/
                                         beside the shipped kinds, is read
  oj prebuilt check <dir>              say which shipped kinds <dir> lacks or
                                         holds stale modules of, with no compiler
  oj serve <patch> [--tcp ADDRESS] [--ws ADDRESS] [--play] [--device NAME] [--latency MS]
           [--input NAME] [--input-file FILE.wav] [--muted] [--or-default] [--safe]
                                       keep a patch running and take ops for it on
                                         the socket <patch>.sock; it follows the
                                         patch file and the kinds as they change;
                                         --ws 127.0.0.1:0 also lets a page in a
                                         browser in, over WebSocket; --play plays
                                         it on the default sound card, --device
                                         on another (oj devices lists them), and
                                         --latency is how far ahead the engine runs;
                                         --input NAME lets audio.in nodes hear a
                                         sound input (default, null, or a name oj
                                         devices lists), --input-file FILE.wav a
                                         file played in time in its place;
                                         --muted starts it silent until a client
                                         says audio unmute; --or-default plays on
                                         the default device at its own rate, and
                                         hears no input, when the ones named
                                         cannot be opened, and says so;
                                         --safe (Safe Mode, for a patch that
                                         keeps crashing) starts no plugin host
                                         and no worker program: plugin nodes
                                         play as stubs, worker jobs fail
  oj devices                           list the devices a patch can play on, the
                                         sound inputs audio.in can hear, the MIDI
                                         inputs a midi.in node can take and the
                                         live video a video.in node can
  oj canvas <patch>                    print the link that opens the canvas of a
                                         patch served with --ws: a page that shows
                                         the patch as it runs, and edits it
  oj tell <patch> <line ...>           say one line to the engine serving a patch:
                                         an op, note <node> on <key>, watch <node.port>,
                                         pixels <node.port>, patch, kinds, check, missing,
                                         addons, addon add|remove <id>, audio,
                                         devices, audio device|input|rate|latency
                                         <value> or stop; --listen N keeps printing
                                         what it says for N seconds
  oj link <patch> <other patch>        pass the edits of two served patches to
                                         each other as they are made, until one
                                         of the engines ends
  oj layout <patch>                    give every node a place on the canvas in
                                         <patch>.layout, keeping the places and
                                         drawings that are there
  oj merge <patch> [<other patch>]     merge a copy that was edited elsewhere into
                                         a patch, using the logs beside them
                                         (<patch>.log); alone, start or update
                                         the log of a patch
  oj blob add <patch> <file> [<node.port>] [--shared]
                                       keep a file's bytes in <patch>.blobs (or the
                                         shared folder) and print the constant that
                                         names them, blob:<hash>:<name>; with a
                                         port, set it to that as `oj op` would
  oj blob list <patch>                 every blob the patch names, its size, where
                                         it lies and the inputs that read it
  oj blob check <patch>                say which blobs are missing or damaged, which
                                         lie only in the shared folder, and which
                                         files beside the patch nothing names
  oj blob gc <patch>                   remove the files of <patch>.blobs that
                                         neither the patch nor its log names
  oj workflow add <patch> <file.json>  make a ComfyUI workflow a kind beside the
                                         patch, read with what your ComfyUI has,
                                         which has to be open, and print its name
  oj comfyui scan                     make kinds of the workflows in your ComfyUI
  oj plugins scan [--dir DIR ...]      find plugins in $CLAP_PATH, $VST3_PATH and
                                         the standard folders (or only in --dir, or
                                         only in $OJ_CLAP_DIRS),
                                         of the formats the host hosts, each probed
                                         in a process of its own, and make a kind
                                         of each: clap.<plugin id>, and with a JUCE
                                         host vst3.<maker>.<name> (au. on macOS)
  oj plugins files [--dir DIR ...] [--json]
                                       say which files a scan would load, and
                                         load none
  oj plugins install <file> [--replace] [--with DIR] [--in NAME]
                     [--show] [--json]
                                       put a plugin in your own folder of its
                                         format, once it loaded in a process of
                                         its own, and say its kinds; --replace
                                         also in place of another version, --show
                                         only says where it goes and what is there;
                                         --with names a folder that came with it,
                                         --in what they came in
  oj plugins installed [--json]        list the plugins put there so
  oj plugins remove <file> [--json]    take one of them out again, and the folder
                                         that came with it when nothing was
                                         saved in it; no other plugin
  oj plugins                           list the plugins found, as kinds
  oj plugins keep <patch>              keep the manifests of the plugins a patch
                                         uses in <patch>.plugins, so that it opens
                                         as stubs where they are missing
  oj bench [NODES] [--out FILE]        time a large patch against the audio deadline;
                                         --out writes the patch it times

Ops: node <id> <kind> [port=value ...] | del <id> | wire <a.out> -> <b.in>
     unwire <b.in> | set <a.in> <value> | unset <a.in>

Stored bytes are found in <patch>.blobs, then in $OJ_BLOBS or
~/.local/share/openjammer/blobs, which patches share.

Options: --kinds DIR adds a folder of kinds (repeatable). Kinds are found in
<patch>.frozen first, then the patch's own kinds/ folder, --kinds, $OJ_KINDS,
~/.config/openjammer/kinds and the shipped kinds.";

struct Args {
    words: Vec<String>,
    kinds: Vec<PathBuf>,
    json: bool,
    /// `oj make --plan`.
    plan: bool,
    /// `oj grant --show`: say, allow nothing. `oj plugins install --show`.
    show: bool,
    /// `oj plugins install --replace`: also in place of another version.
    replace: bool,
    /// `oj grant --revoke`: take a kind's grants back.
    revoke: bool,
    /// `oj grant --version HASH`: the version that was shown.
    version: Option<String>,
    clocks: bool,
    formats: bool,
    shared: bool,
    values: Option<PathBuf>,
    pictures: Option<PathBuf>,
    takes: Option<PathBuf>,
    /// `oj make --pins FILE`: the pins to hold its kinds to.
    pins: Option<PathBuf>,
    /// `oj plugins install --with DIR`: the folder that came with it.
    with: Option<PathBuf>,
    /// `oj plugins install --in NAME`: what it came in.
    came_in: String,
    seconds: f32,
    /// What `oj render` is asked for beyond `--seconds` and `--rate`, as
    /// `(setting, value)` in the words of a served patch's `render`.
    render: Vec<(&'static str, String)>,
    rate: u32,
    out: Option<PathBuf>,
    tcp: Option<String>,
    ws: Option<String>,
    listen: f32,
    /// Whether `--rate` was said, rather than left at its default.
    rate_given: bool,
    play: bool,
    muted: bool,
    or_default: bool,
    /// `--safe`: serve with plugins and workers held back.
    safe: bool,
    device: Option<String>,
    latency: f32,
    capture: Option<PathBuf>,
    input: Option<String>,
    input_file: Option<PathBuf>,
    dirs: Vec<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        words: Vec::new(),
        kinds: Vec::new(),
        json: false,
        plan: false,
        show: false,
        replace: false,
        revoke: false,
        version: None,
        clocks: false,
        formats: false,
        shared: false,
        values: None,
        pictures: None,
        takes: None,
        pins: None,
        with: None,
        came_in: String::new(),
        seconds: 2.0,
        render: Vec::new(),
        rate: 48_000,
        out: None,
        tcp: None,
        ws: None,
        listen: 0.0,
        rate_given: false,
        play: false,
        muted: false,
        or_default: false,
        safe: false,
        device: None,
        latency: oj::sound::LATENCY_MS,
        capture: None,
        input: None,
        input_file: None,
        dirs: Vec::new(),
    };
    // An argument that is not UTF-8 is refused, not a panic.
    let mut words = Vec::new();
    for word in std::env::args_os().skip(1) {
        match word.into_string() {
            Ok(word) => words.push(word),
            Err(word) => {
                return Err(format!(
                    "the argument '{}' is not UTF-8 text",
                    word.to_string_lossy()
                ))
            }
        }
    }
    let mut it = words.into_iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--kinds" => args.kinds.push(value("--kinds")?.into()),
            "--dir" => args.dirs.push(value("--dir")?.into()),
            "--out" => {
                let out = value("--out")?;
                if out.starts_with("--") {
                    return Err(format!("--out needs a folder, found the option '{out}'"));
                }
                args.out = Some(out.into());
            }
            "--values" => args.values = Some(value("--values")?.into()),
            "--pictures" => args.pictures = Some(value("--pictures")?.into()),
            "--takes" => args.takes = Some(value("--takes")?.into()),
            "--pins" => args.pins = Some(value("--pins")?.into()),
            "--with" => args.with = Some(value("--with")?.into()),
            "--in" => args.came_in = value("--in")?,
            "--tcp" => args.tcp = Some(value("--tcp")?),
            "--ws" => args.ws = Some(value("--ws")?),
            "--listen" => {
                args.listen = value("--listen")?
                    .parse()
                    .ok()
                    .filter(|s: &f32| *s >= 0.0 && s.is_finite())
                    .ok_or("--listen needs a number of seconds")?
            }
            "--play" => args.play = true,
            "--muted" => args.muted = true,
            "--or-default" => args.or_default = true,
            "--safe" => args.safe = true,
            "--device" => args.device = Some(value("--device")?),
            "--capture" => args.capture = Some(value("--capture")?.into()),
            "--input" => args.input = Some(value("--input")?),
            "--input-file" => args.input_file = Some(value("--input-file")?.into()),
            "--latency" => {
                args.latency = value("--latency")?
                    .parse()
                    .ok()
                    .filter(|s: &f32| s.is_finite())
                    .ok_or("--latency needs a number of milliseconds")?
            }
            "--song" => args.render.push(("length", "song".into())),
            "--from" => args.render.push(("from", value("--from")?)),
            "--until" => args.render.push(("until", value("--until")?)),
            "--tail" => args.render.push(("tail", value("--tail")?)),
            "--only" => args.render.push(("only", value("--only")?)),
            "--bits" => args.render.push(("bits", value("--bits")?)),
            "--format" => args.render.push(("format", value("--format")?)),
            "--json" => args.json = true,
            "--plan" => args.plan = true,
            "--show" => args.show = true,
            "--replace" => args.replace = true,
            "--revoke" => args.revoke = true,
            "--version" => args.version = Some(value("--version")?),
            "--clocks" => args.clocks = true,
            "--formats" => args.formats = true,
            "--shared" => args.shared = true,
            "--seconds" => {
                let text = value("--seconds")?;
                args.seconds = text
                    .parse()
                    .ok()
                    .filter(|s: &f32| *s > 0.0 && s.is_finite())
                    .ok_or("--seconds needs a positive number")?;
                // A render reads it as a served engine does, to the last
                // digit: the same request makes the same frames.
                args.render.push(("length", text));
            }
            "--rate" => {
                args.rate = value("--rate")?
                    .parse()
                    .ok()
                    .filter(|r| *r >= oj::sound::MIN_RATE)
                    .ok_or("--rate needs a sample rate in Hz")?;
                args.rate_given = true;
            }
            // `->` is part of the wire op, not an option.
            flag if flag.starts_with("--") => return Err(format!("unknown option '{flag}'")),
            _ => args.words.push(arg),
        }
    }
    Ok(args)
}

/// Whoever read what is printed can leave before the end, as `oj kinds | head`
/// does. That ends the command as it ends any other: with nothing said, and no
/// crash for the desktop to report.
fn end_with_the_reader() {
    let tell = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        // On Unix, and on Windows.
        let gone = ["(os error 32)", "(os error 232)"];
        let said = panic.payload().downcast_ref::<String>();
        if said.is_some_and(|said| {
            said.starts_with("failed printing to std") && gone.iter().any(|how| said.ends_with(how))
        }) {
            // What a shell calls a command that a closed pipe ended.
            std::process::exit(141);
        }
        tell(panic);
    }));
}

fn main() -> ExitCode {
    end_with_the_reader();
    let mut raw = std::env::args_os().skip(1);
    match raw.next() {
        Some(word) if word == oj::confine::HELPER_WORD => {
            return ExitCode::from(oj::confine::helper(raw).clamp(0, 255) as u8);
        }
        Some(word) if word == oj::worker::WORKER_WORD => {
            return ExitCode::from(oj::confine::worker_helper(raw).clamp(0, 255) as u8);
        }
        Some(word) if word == oj::comfy::RUN_WORD => {
            let found = raw.next().unwrap_or_default();
            return ExitCode::from(oj::comfy::run::worker(Path::new(&found)).clamp(0, 255) as u8);
        }
        _ => {}
    }
    if let Ok(me) = std::env::current_exe() {
        kinds::confine_builds_with(me);
    }
    let args = match parse_args() {
        Ok(args) => args,
        Err(e) => {
            // `oj make ... --json`: a program that reads the report reads
            // why there is none.
            let words: Vec<String> = std::env::args_os()
                .skip(1)
                .map(|w| w.to_string_lossy().into_owned())
                .collect();
            if words.first().is_some_and(|w| w == "make") && words.iter().any(|w| w == "--json") {
                let kind = words.get(1).filter(|w| !w.starts_with("--"));
                println!(
                    "{}",
                    refused_report(kind.map_or("", |k| k.as_str()), std::slice::from_ref(&e))
                );
            }
            return fail(&[e]);
        }
    };
    // Outside the open mode nothing is built or run unconfined. This is said
    // through the environment, where the helpers that confine look for it.
    match oj::trust::mode() {
        Ok(oj::trust::Mode::Open) => {}
        // SAFETY: no other thread was started yet.
        Ok(_) => unsafe { std::env::set_var(oj::confine::REQUIRE, "1") },
        Err(e) => return fail(&[e]),
    }
    let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
    let result = match words.as_slice() {
        ["check", patch] => check(Path::new(patch), &args),
        ["render", patch] => run_render(Path::new(patch), &args),
        ["op", patch, op @ ..] if !op.is_empty() => {
            apply_op(Path::new(patch), &op.join(" "), &args)
        }
        ["fmt", patch] => fmt(Path::new(patch), &args),
        ["kinds"] => list_kinds(None, &args),
        ["kinds", patch] => list_kinds(Some(Path::new(patch)), &args),
        ["addons"] => list_addons(&args),
        ["addon", ask @ ..] => oj::addons::change(ask)
            .map(|_| println!("ok"))
            .map_err(|e| vec![e]),
        ["pin", patch] => pin(Path::new(patch), &args),
        ["freeze", patch] => freeze(Path::new(patch), &args),
        ["thaw", patch] => thaw(Path::new(patch)),
        ["make", kind, values @ ..] => return make(kind, values, &args),
        ["grant", kind] => grant(kind, None, &args),
        ["grant", kind, patch] => grant(kind, Some(Path::new(patch)), &args),
        ["build"] => build(None, &args),
        ["build", patch] => build(Some(Path::new(patch)), &args),
        ["prebuilt", "build", dir] => prebuilt_build(Path::new(dir)),
        ["prebuilt", "check", dir] => prebuilt_check(Path::new(dir)),
        ["serve", patch] => serve(Path::new(patch), &args),
        // For the helper of an engine that is gone, not for a person.
        ["hush", card, by] => oj::hush(card, by).map_err(|why| vec![why]),
        ["devices"] => {
            for line in oj::sound::devices() {
                println!("{line}");
            }
            for line in oj::input::devices() {
                println!("{line}");
            }
            for line in oj::midi::devices() {
                println!("{line}");
            }
            for line in oj::video::devices() {
                println!("{line}");
            }
            Ok(())
        }
        // The link holds the word of the door: it is printed for whoever
        // asked, and written nowhere.
        ["canvas", patch] => oj::canvas::link(Path::new(patch))
            .map(|link| println!("{link}"))
            .map_err(|e| vec![e]),
        ["tell", patch, line @ ..] if !line.is_empty() => {
            tell(Path::new(patch), &line.join(" "), &args)
        }
        ["layout", patch] => layout(Path::new(patch)),
        ["link", patch, other] => link(Path::new(patch), Path::new(other)),
        ["merge", patch] => merge(Path::new(patch), None, &args),
        ["merge", patch, other] => merge(Path::new(patch), Some(Path::new(other)), &args),
        ["blob", "add", patch, file] => blob_add(Path::new(patch), Path::new(file), None, &args),
        ["blob", "add", patch, file, port] => {
            blob_add(Path::new(patch), Path::new(file), Some(port), &args)
        }
        ["blob", "list", patch] => blob_list(Path::new(patch), &args),
        ["blob", "check", patch] => blob_check(Path::new(patch), &args),
        ["blob", "gc", patch] => blob_gc(Path::new(patch)),
        ["workflow", "add", patch, file] => workflow_add(Path::new(patch), Path::new(file)),
        ["comfyui", "scan"] => comfyui_scan(),
        ["plugins", "scan"] => plugins_scan(&args),
        ["plugins", "install", file] => plugins_install(Path::new(file), &args),
        ["plugins", "files"] => plugins_files(&args),
        ["plugins", "installed"] => plugins_installed(&args),
        ["plugins", "remove", file] => plugins_remove(file, &args),
        ["plugins"] => list_plugins(),
        ["plugins", "keep", patch] => plugins_keep(Path::new(patch), &args),
        ["bench"] => bench(1000, &args),
        ["bench", n] => match n.parse() {
            Ok(n) => bench(n, &args),
            Err(_) => Err(vec![format!("bench needs a node count, found '{n}'")]),
        },
        _ => {
            println!("{USAGE}");
            return if words.is_empty() {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(2)
            };
        }
    };
    if kinds::built_unconfined() {
        eprintln!(
            "note: {}. Build kinds from people you do not trust in a container, or set {} to refuse.",
            oj::confine::UNCONFINED,
            oj::confine::REQUIRE
        );
    }
    // A worker that was ended is seen to before the command ends.
    oj::worker::settle();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(lines) => fail(&lines),
    }
}

/// `oj workflow add`: what the app does when a workflow is dropped on the
/// canvas, for a patch file.
fn workflow_add(patch: &Path, file: &Path) -> Outcome {
    let at = |e: String| vec![format!("{}: {e}", file.display())];
    let bytes = std::fs::read(file).map_err(|e| at(e.to_string()))?;
    let dir = patch.parent().filter(|p| !p.as_os_str().is_empty());
    let kinds = dir.unwrap_or(Path::new(".")).join("kinds");
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned());
    let added = oj::comfy::add::add(&kinds, &name.unwrap_or_default(), &bytes).map_err(at)?;
    let library = kinds::Library::discover(&kinds::roots(Some(patch), &[]));
    let id = added.kind;
    library.allow(&id).map_err(|e| vec![e])?;
    println!("workflow {id}");
    println!("use it: oj op {} node gen {id}", patch.display());
    Ok(())
}

fn fail(lines: &[String]) -> ExitCode {
    for line in lines {
        eprintln!("{line}");
    }
    ExitCode::FAILURE
}

type Outcome = Result<(), Vec<String>>;

/// Problems in a loaded patch: broken kind folders it could see, then
/// everything the compiler rejects.
fn problems(loaded: &oj::Loaded, name: &Path) -> Vec<String> {
    let mut lines = loaded.library.problems.clone();
    if let Err(errors) = compile(&loaded.patch, &loaded.library.specs()) {
        lines.extend(errors.iter().map(|e| format!("{}: {e}", name.display())));
    }
    lines
}

/// Read a layout file and check it. `Ok(None)` when there is none.
fn read_layout(path: &Path) -> Result<Option<(String, Patch)>, Vec<String>> {
    let name = path.display().to_string();
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let layout = oj::layout::read(&name, &text)?;
            Ok(Some((text, layout)))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(vec![format!("{name}: {e}")]),
    }
}

/// A song file, read and checked, or nothing when there is none.
fn read_song(path: &Path) -> Result<Option<Patch>, Vec<String>> {
    let name = path.display().to_string();
    match std::fs::read_to_string(path) {
        Ok(text) => oj_timeline::song::read(&name, &text).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(vec![format!("{name}: {e}")]),
    }
}

/// What `oj check` says of a song that is sound.
fn say_song(path: &Path, song: &Patch) {
    let count = |kind: &str| song.nodes.iter().filter(|n| n.kind == kind).count();
    let lanes = match count("automation") {
        0 => String::new(),
        n => format!(", {n} lanes"),
    };
    println!(
        "{}: ok ({} tracks, {} clips, {} notes{lanes})",
        path.display(),
        count("track"),
        count("clip"),
        count("note")
    );
}

fn check(path: &Path, args: &Args) -> Outcome {
    if path.extension().is_some_and(|e| e == "song") {
        let song =
            read_song(path)?.ok_or_else(|| vec![format!("{}: no such file", path.display())])?;
        say_song(path, &song);
        return Ok(());
    }
    if oj::layout::is_layout(path) {
        let (_, layout) =
            read_layout(path)?.ok_or_else(|| vec![format!("{}: no such file", path.display())])?;
        println!("{}: ok ({} items)", path.display(), layout.nodes.len());
        return Ok(());
    }
    let loaded = load(path, &args.kinds)?;
    let mut lines = problems(&loaded, path);
    // The layout beside a patch is checked with it.
    let beside = oj::layout::file(path);
    let layout = match read_layout(&beside) {
        Ok(layout) => layout,
        Err(more) => {
            lines.extend(more);
            None
        }
    };
    // So is the song.
    let song_file = oj::timeline::file(path);
    let song = match read_song(&song_file) {
        Ok(song) => song,
        Err(more) => {
            lines.extend(more);
            None
        }
    };
    if !lines.is_empty() {
        return Err(lines);
    }
    println!(
        "{}: ok ({} nodes, {} wires)",
        path.display(),
        loaded.patch.nodes.len(),
        loaded.patch.wires.len()
    );
    if let Some((_, layout)) = layout {
        let gone = oj::layout::stale(&loaded.patch, &layout);
        println!("{}: ok ({} items)", beside.display(), layout.nodes.len());
        if !gone.is_empty() {
            println!(
                "note: it places {} that the patch does not have; `oj layout` tidies it",
                gone.join(", ")
            );
        }
        for drawing in oj::layout::taken(&loaded.patch, &layout) {
            println!(
                "note: `{}` is a {} with the id of a node of the patch, so the node has no place; give the drawing another id",
                drawing.id, drawing.kind
            );
        }
    }
    if let Some(song) = song {
        say_song(&song_file, &song);
        let unplayed: Vec<&str> = song
            .nodes
            .iter()
            .filter(|n| n.kind == "track")
            .filter(|n| {
                !loaded
                    .patch
                    .nodes
                    .iter()
                    .any(|p| p.id == n.id && p.kind == oj::timeline::TRACK_KIND)
            })
            .map(|n| n.id.as_str())
            .collect();
        if !unplayed.is_empty() {
            println!(
                "note: no {} node of the patch plays {}: a track is played by the node with its id",
                oj::timeline::TRACK_KIND,
                unplayed.join(", ")
            );
        }
        for note in oj::timeline::lane_notes(&loaded.patch, &loaded.library.specs(), &song) {
            println!("{note}");
        }
    }
    if args.clocks {
        let program = compile(&loaded.patch, &loaded.library.specs())
            .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
        for (node, clock) in program.nodes.iter().zip(&program.clocks) {
            match clock.checked_sub(2) {
                None if *clock == oj_core::MAIN => println!("  {node}: main"),
                None => println!("  {node}: audio"),
                Some(tick) => {
                    let own = &program.nodes[program.ticks[tick as usize].node as usize];
                    println!("  {node}: the clock of '{own}'");
                }
            }
        }
    }
    if args.formats {
        let program = compile(&loaded.patch, &loaded.library.specs())
            .map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
        // A converter the compiler put on a wire is a node named after the
        // input it leads to. The two wires it sits between are shown as the
        // one that was written.
        let node = |port: &str| {
            port.rsplit_once('.')
                .map_or(port, |(node, _)| node)
                .to_string()
        };
        let kind = |id: &str| {
            let at = program.nodes.iter().position(|node| node == id)?;
            let step = program.all_steps().find(|step| step.node as usize == at)?;
            Some(program.kinds[step.kind as usize].clone())
        };
        let into: std::collections::HashMap<String, (&String, &String)> = program
            .formats
            .iter()
            .filter(|(_, to, _)| to.contains("/~"))
            .map(|(from, to, format)| (node(to), (from, format)))
            .collect();
        for (from, to, format) in &program.formats {
            if to.contains("/~") {
                continue;
            }
            match into.get(&node(from)) {
                Some((source, given)) => println!(
                    "  {source} -> {to}: {given}, made {format} by {}",
                    kind(&node(from)).unwrap_or_default()
                ),
                None => println!("  {from} -> {to}: {format}"),
            }
        }
    }
    Ok(())
}

fn run_render(path: &Path, args: &Args) -> Outcome {
    let loaded = load(path, &args.kinds)?;
    let lines = problems(&loaded, path);
    if !lines.is_empty() {
        return Err(lines);
    }
    let heard = match &args.input_file {
        Some(file) => Some(oj::input::read_file(file).map_err(|e| vec![e])?),
        None => None,
    };
    let mut settings = oj::render::Settings::new(args.rate);
    settings.length = oj::render::Length::Seconds(args.seconds as f64);
    // Held to the rates a render is made at, as a served engine holds it.
    settings
        .take("rate", &args.rate.to_string())
        .map_err(|e| vec![e])?;
    for (key, value) in &args.render {
        settings.take(key, value).map_err(|e| vec![e])?;
    }
    settings.check().map_err(|e| vec![e])?;
    oj::plugins::keep(&loaded.path, &loaded.patch, &loaded.library);
    // Ctrl-C ends the render between two blocks, and a worker's job at once.
    let stop = oj::catch_stop_signals();
    let mut watch = oj::Watch {
        cancel: Some(stop.as_ref()),
        ..oj::Watch::default()
    };
    let done = oj::render_as(&loaded, &settings, heard.as_ref(), None, &mut watch)?;
    let seconds = done.frames as f64 / args.rate as f64;
    for line in done.lacking.iter().chain(&done.plugins).chain(&done.notes) {
        eprintln!("note: {line}");
    }
    if done.latency > 0 {
        eprintln!(
            "note: the patch's sound comes out {} frames late, for the nodes in it that say they are late (plugins, and kinds with a latency line); the paths beside them are delayed to match, and the render leaves those frames out at its start",
            done.latency
        );
    }
    let n = done.samples.len().max(1) as f64;
    let peak = done.samples.iter().fold(0f32, |m, s| m.max(s.abs()));
    let rms = (done
        .samples
        .iter()
        .map(|s| (*s as f64).powi(2))
        .sum::<f64>()
        / n)
        .sqrt()
        .abs();
    println!(
        "rendered {:.2} s in {:.3} s ({:.0}x real time), peak {peak:.3}, rms {rms:.3}",
        seconds,
        done.took.as_secs_f64(),
        seconds / done.took.as_secs_f64().max(1e-9),
    );
    if done.samples.is_empty() {
        if done.probes.is_empty() && done.prints.is_empty() && done.pictures.is_empty() {
            println!("nothing reached an audio.out node, so there is no audio to write");
        }
    } else if let Some(out) = &args.out {
        // A take is never written over the sound, nor the sound over one.
        if let Some(dir) = &args.takes {
            let out_at = resolved(out);
            let mut names = done.takes.iter().enumerate();
            if let Some((n, take)) =
                names.find(|(n, t)| resolved(&dir.join(t.file_name(n + 1))) == out_at)
            {
                return Err(vec![format!(
                    "--out {} is where --takes writes the take of {} ({}): give them different places",
                    out.display(),
                    take.node,
                    take.file_name(n + 1)
                )]);
            }
        }
        let bytes = oj::render::encode(&done.samples, done.channels, &settings)
            .map_err(|e| vec![format!("{}: {e}", out.display())])?;
        std::fs::write(out, bytes).map_err(|e| vec![format!("{}: {e}", out.display())])?;
        println!("wrote {}", out.display());
        let level = oj::render::Level::of(&done.samples);
        if level.clipped > 0 {
            println!(
                "note: {} samples went past full scale (peak {:.2} dBFS){}",
                level.clipped,
                level.peak_db(),
                if settings.bits == oj::render::Bits::Float32 {
                    ""
                } else {
                    ": the file holds them at full scale"
                }
            );
        }
    }
    if done.jobs != (0, 0) {
        println!(
            "jobs: {} ran, {} answered from kept results",
            done.jobs.0, done.jobs.1
        );
    }
    for print in &done.prints {
        println!("{:.3} s  {}: {}", print.seconds, print.node, print.text);
    }
    for (n, take) in done.takes.iter().enumerate() {
        let hash = oj::hash::hex(&take.hash);
        let Some(dir) = &args.takes else {
            println!(
                "{}: a take of {:.3} s, blob:{hash}; add --takes DIR to keep the takes",
                take.node, take.seconds
            );
            continue;
        };
        let file = dir.join(take.file_name(n + 1));
        std::fs::create_dir_all(dir)
            .and_then(|()| std::fs::write(&file, &take.bytes))
            .map_err(|e| vec![format!("{}: {e}", file.display())])?;
        println!(
            "wrote {} ({:.3} s, blob:{hash}), the take of {}",
            file.display(),
            take.seconds,
            take.node
        );
    }
    for picture in &done.pictures {
        let Some(dir) = &args.pictures else {
            println!(
                "{}: a picture of {} by {} ({} during the render); add --pictures DIR to keep the last one",
                picture.node, picture.width, picture.height, picture.changes
            );
            continue;
        };
        let file = dir.join(format!("{}.png", picture.node));
        std::fs::create_dir_all(dir)
            .and_then(|()| oj::png::write(&file, picture.width, picture.height, &picture.rgba))
            .map_err(|e| vec![format!("{}: {e}", file.display())])?;
        println!(
            "wrote {} ({} by {}, the last of {} during the render)",
            file.display(),
            picture.width,
            picture.height,
            picture.changes
        );
    }
    if let Some(out) = &args.values {
        let mut text = String::from("seconds,node,a,b,c,d\n");
        for probe in &done.probes {
            let [a, b, c, d] = probe.values;
            text.push_str(&format!(
                "{:.6},{},{a},{b},{c},{d}\n",
                probe.seconds, probe.node
            ));
        }
        std::fs::write(out, text).map_err(|e| vec![format!("{}: {e}", out.display())])?;
        println!("wrote {} readings to {}", done.probes.len(), out.display());
    } else if !done.probes.is_empty() {
        println!(
            "{} probe readings were taken; add --values FILE.csv to keep them",
            done.probes.len()
        );
    }
    if done.faults.is_empty() {
        Ok(())
    } else {
        Err(done.faults)
    }
}

/// Apply one op to a patch file. The op is appended only if the patch still
/// compiles, so a refused op leaves the file untouched.
fn apply_op(path: &Path, line: &str, args: &Args) -> Outcome {
    // The text read here is the text that is checked and the text that is
    // written back, so the file never receives an op that was checked
    // against something else, and nobody else writes it in between.
    let _turn = oj::turn(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    apply_op_in_turn(path, line, args)
}

/// [`apply_op`] for a caller that holds the patch's turn.
fn apply_op_in_turn(path: &Path, line: &str, args: &Args) -> Outcome {
    let mut text =
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    let op = Op::parse(line)
        .map_err(|e| vec![e.to_string()])?
        .ok_or_else(|| vec!["empty op".to_string()])?;
    let refused = |mut lines: Vec<String>| {
        lines.push("the op was refused and the file is unchanged".to_string());
        lines
    };
    let undo = if oj::layout::is_layout(path) {
        // Like a patch, a layout is checked after the op and not before, so
        // an op can mend a layout that is wrong.
        let mut layout = Patch::parse(&text).map_err(|errors| {
            let named = errors.iter().map(|e| format!("{}: {e}", path.display()));
            named.collect::<Vec<_>>()
        })?;
        let undo = layout.apply(&op).map_err(|e| vec![e.to_string()])?;
        oj::layout::check(&layout).map_err(refused)?;
        undo
    } else {
        let mut loaded = oj::parse(path, &text, &args.kinds)?;
        let specs = loaded.library.specs();
        let (dropped, undo) = loaded
            .patch
            .apply_with(&op, &specs)
            .map_err(|e| vec![e.to_string()])?;
        compile(&loaded.patch, &specs)
            .map_err(|errors| refused(errors.iter().map(ToString::to_string).collect()))?;
        oj::plugins::keep(path, &loaded.patch, &loaded.library);
        // What a `kind` op dropped is not written: the line says it.
        for op in dropped {
            println!("dropped: {op}");
        }
        undo
    };
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&format!("{op}\n"));
    oj::replace(path, &text).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    println!("applied: {op}");
    for op in undo {
        println!("undo:    {op}");
    }
    Ok(())
}

fn fmt(path: &Path, args: &Args) -> Outcome {
    let name = path.display();
    let _turn = oj::turn(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let patch = oj::read_patch(path, &text, &oj::kinds_of(path, &args.kinds))?;
    // Keep the comment block at the top of the file: it is the patch's title.
    let mut out: String = text
        .lines()
        .take_while(|l| l.trim_start().starts_with('#'))
        .map(|l| format!("{l}\n"))
        .collect();
    if !out.is_empty() {
        out.push('\n');
    }
    for op in patch.ops() {
        out.push_str(&format!("{op}\n"));
    }
    oj::replace(path, &out).map_err(|e| vec![format!("{name}: {e}")])?;
    println!(
        "{name}: {} nodes, {} wires",
        patch.nodes.len(),
        patch.wires.len()
    );
    Ok(())
}

fn list_kinds(patch: Option<&Path>, args: &Args) -> Outcome {
    let library = Library::discover(&kinds::roots(patch, &args.kinds));
    if args.json {
        let pinned = patch.map(oj::trust::pinned).unwrap_or_default();
        println!("{}", library.json_marked(&pinned));
    } else {
        for (id, found) in &library.kinds {
            let ports = |list: &[oj_core::PortSpec]| {
                let names: Vec<String> = list
                    .iter()
                    .map(|p| match p.flow {
                        // A mono stream is `name~`; other channel counts follow.
                        oj_core::Flow::Stream if p.formats == ["1"] => format!("{}~", p.name),
                        oj_core::Flow::Stream => format!("{}~{}", p.name, p.formats.join(",")),
                        oj_core::Flow::Value if p.ty == "number" => {
                            format!("{}={}{}", p.name, p.default, p.unit)
                        }
                        oj_core::Flow::Value => format!("{}:{}", p.name, p.ty),
                        oj_core::Flow::Event => format!("{}!{}", p.name, p.ty),
                    })
                    .collect();
                names.join(" ")
            };
            let mut place = found
                .dir
                .as_ref()
                .map_or("(host)".to_string(), |d| d.display().to_string());
            if found.spec.patch.is_some() {
                place.push_str(" (a patch)");
            }
            if let Some(plugin) = &found.plugin {
                place = match &plugin.file {
                    Some(file) => format!("(plugin: {}, {})", plugin.title(), file.display()),
                    None => format!("(plugin missing here: {})", plugin.title()),
                };
            }
            if !found.spec.worker.is_empty() {
                place.push_str(match library.allowed(id) {
                    Ok(true) => " (worker, allowed)",
                    _ => " (worker, not allowed yet: oj grant)",
                });
            }
            println!(
                "{id:<16} in: {:<40} out: {:<10} {place}",
                ports(&found.spec.ins),
                ports(&found.spec.outs)
            );
        }
    }
    if library.problems.is_empty() {
        Ok(())
    } else {
        Err(library.problems)
    }
}

/// List the add-ons, with which are on.
fn list_addons(args: &Args) -> Outcome {
    let state = oj::addons::state().map_err(|e| vec![e])?;
    if args.json {
        let all = state.json().map_err(|e| vec![e])?;
        println!("[\n  {}\n]", all.join(",\n  "));
        return Ok(());
    }
    for addon in oj::addons::shipped().map_err(|e| vec![e])? {
        let on = if state.on(addon) { "on" } else { "off" };
        println!("{:<12} {on:<3}  {}: {}", addon.id, addon.title, addon.says);
    }
    println!("always {}", if state.always { "yes" } else { "no" });
    Ok(())
}

/// Make kinds of the workflows in this computer's ComfyUI.
fn comfyui_scan() -> Outcome {
    let index = oj::comfy::index_dir().ok_or_else(|| {
        vec!["there is no HOME: there is nowhere to keep what a scan finds".to_string()]
    })?;
    let mut scanner = oj::comfy::scan::Scanner::new(index, None);
    let shelf = scanner.look().map_err(|e| vec![e])?;
    for (id, on) in &shelf.kinds {
        let lacks = match on.missing.is_empty() {
            true => String::new(),
            false => format!(", which lacks {}", on.missing.join(", ")),
        };
        println!("{id:<48} {}{lacks}", on.title);
    }
    println!(
        "{} workflows of the ComfyUI at {}",
        shelf.kinds.len(),
        shelf.address
    );
    Ok(())
}

/// Find the plugins on this computer and make kinds of them.
fn plugins_scan(args: &Args) -> Outcome {
    let index = oj::plugins::index_dir().ok_or_else(|| {
        vec![
            "OJ_PLUGINS is empty and there is no HOME: there is nowhere to keep what a scan finds"
                .to_string(),
        ]
    })?;
    let host = oj::plugins::host_program().map_err(|e| vec![e])?;
    let dirs = match args.dirs.is_empty() {
        true => oj::plugins::standard_dirs(),
        false => args.dirs.clone(),
    };
    oj::background::give_way();
    let scanned = oj::plugins::scan(&dirs, &index, &host).map_err(|e| vec![e])?;
    oj::plugins::read_sounds(&index, &host, &scanned.kinds).map_err(|e| vec![e.to_string()])?;
    for (id, plugin) in &scanned.kinds {
        println!(
            "{id:<40} {}{}",
            plugin.title(),
            if plugin.instrument {
                ", an instrument"
            } else {
                ""
            }
        );
    }
    for (file, why) in &scanned.quarantined {
        println!("left out {}: {why}", file.display());
    }
    for why in &scanned.unread {
        println!("could not read {why}: the kinds of plugins not found are kept");
    }
    println!(
        "{} plugins in {} files probed now and {} known already; kinds kept in {}",
        scanned.kinds.len(),
        scanned.probed,
        scanned.known,
        index.display()
    );
    Ok(())
}

/// Say which plugin files there are, and load none.
fn plugins_files(args: &Args) -> Outcome {
    use oj_core::json::quote;
    let host = oj::plugins::host_program().map_err(|e| vec![e])?;
    let dirs = match args.dirs.is_empty() {
        true => oj::plugins::standard_dirs(),
        false => args.dirs.clone(),
    };
    let files = oj::plugins::files(&dirs, &host);
    if args.json {
        let files = files.iter().map(|(format, file)| {
            format!("[{},{}]", quote(format), quote(&file.display().to_string()))
        });
        println!("[{}]", files.collect::<Vec<_>>().join(","));
        return Ok(());
    }
    for (format, file) in files {
        println!("{format:<5} {}", file.display());
    }
    Ok(())
}

/// List the plugins that were installed from here, each with its kinds.
fn plugins_installed(args: &Args) -> Outcome {
    use oj_core::json::quote;
    let all = oj::install::installed();
    if args.json {
        let all = all.iter().map(|one| {
            let kinds: Vec<String> = one.kinds.iter().map(|k| quote(k)).collect();
            let file = quote(&one.file.display().to_string());
            let (kinds, came_in) = (kinds.join(","), quote(&one.came_in));
            format!("{{\"file\":{file},\"kinds\":[{kinds}],\"in\":{came_in}}}")
        });
        println!("[{}]", all.collect::<Vec<_>>().join(","));
        return Ok(());
    }
    for one in all {
        println!("{}: {}", one.file.display(), one.kinds.join(" "));
    }
    Ok(())
}

/// Take out a plugin that was installed from here.
fn plugins_remove(file: &str, args: &Args) -> Outcome {
    oj::install::remove(Path::new(file)).map_err(|e| vec![e])?;
    match args.json {
        true => println!("{}", oj_core::json::quote(file)),
        false => println!("{file}: taken out"),
    }
    Ok(())
}

/// Install a plugin, or say where it would go.
fn plugins_install(file: &Path, args: &Args) -> Outcome {
    use oj_core::json::quote;
    let host = oj::plugins::host_program().map_err(|e| vec![e])?;
    let plugin = oj::install::look(file, &host).map_err(|e| vec![e])?;
    let kinds = match args.show {
        true => None,
        false => {
            let with = args.with.as_deref();
            let kinds = oj::install::install(&plugin, &host, args.replace, with, &args.came_in);
            Some(kinds.map_err(|e| vec![e])?)
        }
    };
    let to = plugin.to.display().to_string();
    if args.json {
        let kinds = kinds.map_or(String::new(), |kinds| {
            let kinds: Vec<String> = kinds.iter().map(|k| quote(k)).collect();
            format!(",\"kinds\":[{}]", kinds.join(","))
        });
        println!(
            "{{\"format\":{},\"to\":{},\"there\":{}{kinds}}}",
            quote(plugin.format),
            quote(&to),
            quote(plugin.there.word())
        );
        return Ok(());
    }
    match kinds {
        None => println!("{to}: {} there", plugin.there.word()),
        Some(kinds) => println!("{to}: {}. Find it with oj plugins scan", kinds.join(" ")),
    }
    Ok(())
}

/// List the plugins found, as kinds with their ports.
fn list_plugins() -> Outcome {
    let library = Library::discover(&kinds::roots(None, &[]));
    let mut none = true;
    for (id, found) in &library.kinds {
        let Some(plugin) = &found.plugin else {
            continue;
        };
        none = false;
        let ins: Vec<&str> = found.spec.ins.iter().map(|p| p.name.as_str()).collect();
        println!("{id}  {}  in: {}", plugin.title(), ins.join(" "));
    }
    if none {
        println!("no plugins found yet: run `oj plugins scan`");
    }
    Ok(())
}

/// Keep beside a patch the manifests of the plugins it uses.
fn plugins_keep(path: &Path, args: &Args) -> Outcome {
    let loaded = load(path, &args.kinds)?;
    let (wrote, failed) = oj::plugins::keep(path, &loaded.patch, &loaded.library);
    for id in wrote {
        println!("kept {id} in {}", oj::plugins::kept_dir(path).display());
    }
    match failed.is_empty() {
        true => Ok(()),
        false => Err(failed),
    }
}

/// Pin the kinds a patch uses to what they are now.
fn pin(path: &Path, args: &Args) -> Outcome {
    let name = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let patch = Patch::parse(&text).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })?;
    let library = Library::discover(&kinds::roots(Some(path), &args.kinds));
    let said = oj::trust::pin(path, &patch, &library)?;
    println!(
        "{}: {} kind(s) pinned",
        oj::trust::pins_file(path).display(),
        said.len()
    );
    for (id, what) in said {
        println!("  {id}: {what}");
    }
    Ok(())
}

fn freeze(path: &Path, args: &Args) -> Outcome {
    let name = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let patch = oj::read_patch(path, &text, &oj::kinds_of(path, &args.kinds))?;
    let said = oj::freeze::freeze(path, &patch, &args.kinds)?;
    println!(
        "{}: the kinds of {name}, built and pinned",
        kinds::frozen_root(path).display()
    );
    for (id, what) in said {
        println!("  {id}: {what}");
    }
    // A frozen patch travels with the folders beside it, so the bytes it and
    // its kinds name that lie elsewhere are copied beside it too. That goes
    // for the sounds that ship with Openjammer as well: the frozen
    // instrument stays as it is, and a later Openjammer may ship another
    // sound in place of the one it names.
    let named = oj::blobs::named_within(&patch, &oj::kinds_of(path, &args.kinds));
    let mut store = oj::blobs::Store::beside(path);
    for from in store.shared.iter().chain([&store.shipped]) {
        let brought = oj::blobs::bring(path, &named, from);
        for line in brought.said {
            println!("{line}");
        }
        // The other copy is still there, so the patch plays here: but it
        // would not where it is taken.
        if !brought.failed.is_empty() {
            return Err(brought.failed);
        }
    }
    for line in oj::blobs::lacking(path, &named, &mut store) {
        eprintln!("note: {line}");
    }
    Ok(())
}

fn thaw(path: &Path) -> Outcome {
    let frozen = kinds::frozen_root(path);
    match oj::freeze::thaw(path).map_err(|e| vec![e])? {
        true => println!(
            "{} removed: {} uses the kinds as they are edited again. Its pins are of the frozen kinds: pin it again with: oj pin {}",
            frozen.display(),
            path.display(),
            path.display()
        ),
        false => println!("{} has no frozen kinds", path.display()),
    }
    Ok(())
}

/// `oj make`: run one kind once and keep its outputs as files. The exit
/// code is 0 when every job ran or was kept, 1 when one failed, and 130
/// when it was stopped; the report is printed in every case.
fn make(kind: &str, values: &[&str], args: &Args) -> ExitCode {
    let takes = match &args.takes {
        None => None,
        Some(n) => match n.to_str().and_then(|n| n.parse::<usize>().ok()) {
            Some(n) => Some(n),
            None => {
                let why = format!("--takes needs a number of takes, found '{}'", n.display());
                if args.json {
                    println!("{}", refused_report(kind, std::slice::from_ref(&why)));
                }
                return fail(&[why]);
            }
        },
    };
    let ask = oj::make::Ask {
        kind: kind.to_string(),
        values: values.iter().map(|v| v.to_string()).collect(),
        out: args.out.clone(),
        json: args.json,
        plan: args.plan,
        takes,
        kinds: args.kinds.clone(),
        pins: args.pins.clone(),
        rate: args.rate,
    };
    let ended = oj::make::make(&ask);
    oj::worker::settle();
    match ended {
        Ok(oj::make::Ended::Done) => ExitCode::SUCCESS,
        Ok(oj::make::Ended::Failed) => ExitCode::from(1),
        Ok(oj::make::Ended::Stopped) => ExitCode::from(130),
        Err(lines) if args.json => {
            // A program that reads the report reads why there is none.
            println!("{}", refused_report(kind, &lines));
            fail(&lines)
        }
        Err(lines) => fail(&lines),
    }
}

/// The report of an `oj make` that was refused before anything ran.
fn refused_report(kind: &str, lines: &[String]) -> String {
    let reasons: Vec<String> = lines.iter().map(|l| oj_core::json::quote(l)).collect();
    format!(
        "{{\"report\":true,\"kind\":{},\"status\":\"refused\",\"problems\":[{}]}}",
        oj_core::json::quote(kind),
        reasons.join(",")
    )
}

/// What `oj grant` shows of a worker kind, as JSON: what a dialog that asks
/// the person shows them, the same facts as the lines of `oj grant`.
fn grant_json(kind: &str, found: &kinds::Found, library: &Library, version: &str) -> String {
    use oj_core::json::quote;
    let list = |items: Vec<String>| format!("[{}]", items.join(","));
    let path = std::env::var_os("PATH");
    let needs = found.spec.needs.iter().map(|(what, detail)| {
        let mut fields = format!(
            "{{\"line\":{},\"what\":{},\"detail\":{}",
            quote(format!("needs {what} {detail}").trim()),
            quote(what),
            quote(detail)
        );
        if what == "program" {
            match oj::worker::Program::find(detail.trim(), path.as_deref()) {
                Some(program) => {
                    fields.push_str(&format!(
                        ",\"found\":{},\"file\":{},\"reads\":{}",
                        quote(&program.found.display().to_string()),
                        quote(&program.file.display().to_string()),
                        list(
                            program
                                .folders
                                .iter()
                                .map(|f| quote(&f.display().to_string()))
                                .collect()
                        )
                    ));
                    if let Some((name, file)) = &program.runner {
                        fields.push_str(&format!(
                            ",\"runner\":{{\"name\":{},\"file\":{}}}",
                            quote(name),
                            quote(&file.display().to_string())
                        ));
                    }
                }
                None => fields.push_str(",\"found\":null"),
            }
        }
        fields + "}"
    });
    format!(
        "{{\"kind\":{},\"worker\":{},\"written\":{},\"version\":{},\"dir\":{},\"program\":{},\"needs\":{},\"sends\":{},\"costs\":{}{},\"allowed\":{},\"grants\":{}}}",
        quote(kind),
        !found.spec.worker.is_empty(),
        found.written(),
        quote(version),
        quote(&found.dir.as_ref().map_or_else(String::new, |d| d.display().to_string())),
        quote(&found.spec.worker.join(" ")),
        list(needs.collect()),
        list(found.spec.sends.iter().map(|s| quote(s)).collect()),
        found.spec.costs.as_deref().map_or("null".to_string(), quote),
        if found.spec.resume { ",\"resume\":true" } else { "" },
        library.allowed(kind).unwrap_or(false),
        quote(&kinds::grants_file().display().to_string())
    )
}

fn grant(kind: &str, patch: Option<&Path>, args: &Args) -> Outcome {
    // Taking back allows nothing, so it is done in every trust mode, and
    // for a kind that is no longer there too.
    if args.revoke {
        if args.show || args.version.is_some() {
            return Err(vec![
                "--revoke takes a kind's grants back: it goes with neither --show nor --version"
                    .to_string(),
            ]);
        }
        let gone = kinds::revoke_grants(kind).map_err(|e| vec![e])?;
        let file = kinds::grants_file();
        match args.json {
            true => println!(
                "{{\"kind\":{},\"revoked\":{gone},\"grants\":{}}}",
                oj_core::json::quote(kind),
                oj_core::json::quote(&file.display().to_string())
            ),
            false if gone == 0 => println!("{kind} was not allowed in {}", file.display()),
            false => println!(
                "{kind} is no longer allowed: {gone} grant{} taken out of {}",
                if gone == 1 { "" } else { "s" },
                file.display()
            ),
        }
        return Ok(());
    }
    if oj::trust::mode().map_err(|e| vec![e])? == oj::trust::Mode::Locked {
        return Err(vec![format!(
            "in locked mode this computer does not allow a worker: what is allowed is the list in {}",
            kinds::grants_file().display()
        )]);
    }
    let library = Library::discover(&kinds::roots(patch, &args.kinds));
    let found = library
        .kinds
        .get(kind)
        .ok_or_else(|| vec![format!("unknown kind '{kind}'")])?;
    // `--show`, `--json` and `--version` are the desktop app's dialog for a
    // worker; for anything else they allow nothing and say so plainly.
    let dialog = args.show || args.json || args.version.is_some();
    if found.plugin.is_some() && dialog {
        return Err(vec![format!(
            "{kind} is a plugin: --show, --json and --version are for a kind with a worker, so nothing was allowed. Allow a plugin with oj grant {kind}"
        )]);
    }
    if let Some(plugin) = &found.plugin {
        // A plugin is allowed by the hash of its file, for the cautious
        // trust mode: the same file under any name, and no other.
        let file = plugin.file.as_ref().ok_or_else(|| {
            vec![format!(
                "{kind} is a plugin that is not on this computer: there is no file to allow"
            )]
        })?;
        let hash = oj::plugins::grant(kind, file).map_err(|e| vec![e])?;
        println!(
            "{kind} is {} ({}), native code that runs in a host process beside the engine",
            plugin.title(),
            file.display()
        );
        println!(
            "allowed, for this file only (SHA-256 {hash}), in {}",
            kinds::grants_file().display()
        );
        return Ok(());
    }
    if found.spec.worker.is_empty() && !found.written() {
        match args.json {
            true => println!(
                "{{\"kind\":{},\"worker\":false,\"written\":false,\"allowed\":true}}",
                oj_core::json::quote(kind)
            ),
            false => println!(
                "{kind} runs in the sandbox and can reach nothing, so there is nothing to allow"
            ),
        }
        return Ok(());
    }
    let identity = library.identity(kind).map_err(|e| vec![e])?;
    let version = oj::hash::hex(&identity);
    // The version the person was shown is the one allowed, or none: the
    // kind's files may have changed since the dialog showed them.
    if let Some(shown) = &args.version
        && *shown != version
    {
        return Err(vec![format!(
                "{kind} is no longer the version that was shown ({shown}): it is {version} now, so nothing was allowed. Show it again"
            )]);
    }
    if args.json {
        if !args.show {
            library
                .allow_version(kind, &identity)
                .map_err(|e| vec![e])?;
        }
        let library = Library::discover(&kinds::roots(patch, &args.kinds));
        println!("{}", grant_json(kind, found, &library, &version));
        return Ok(());
    }
    if found.written() {
        println!(
            "{kind} was written in {}, in {}: it runs in the sandbox, with no network and no files",
            found.body(),
            found
                .dir
                .as_ref()
                .map_or_else(String::new, |d| d.display().to_string())
        );
        println!("  version {version}");
        if args.show {
            println!(
                "not allowed now (--show): allow it with oj grant {kind}{}",
                patch.map_or(String::new(), |p| format!(" {}", p.display()))
            );
            return Ok(());
        }
        library
            .allow_version(kind, &identity)
            .map_err(|e| vec![e])?;
        println!(
            "allowed, for this version of the kind only, in {}",
            kinds::grants_file().display()
        );
        return Ok(());
    }
    println!(
        "{kind} runs this program on your computer, in {}:",
        found
            .dir
            .as_ref()
            .map_or_else(String::new, |d| d.display().to_string())
    );
    println!("  {}", found.spec.worker.join(" "));
    for (what, detail) in &found.spec.needs {
        println!("  needs {what} {detail}");
        if what != "program" {
            continue;
        }
        if cfg!(not(unix)) {
            println!(
                "    the worker is not confined on this system and keeps your PATH, where it finds {}",
                detail.trim()
            );
            continue;
        }
        // The program is yours, found on your path each time the worker
        // starts: what it is now is shown, and the yes is not tied to it.
        let path = std::env::var_os("PATH");
        match oj::worker::Program::find(detail.trim(), path.as_deref()) {
            Some(program) => {
                println!(
                    "    now {} ({}), and the worker may read {}",
                    program.found.display(),
                    program.file.display(),
                    program
                        .folders
                        .iter()
                        .map(|f| f.display().to_string())
                        .collect::<Vec<_>>()
                        .join(" and ")
                );
                if let Some((name, file)) = &program.runner {
                    println!("    it is a script run by {name} ({})", file.display());
                }
            }
            None => println!("    not on your PATH now: the worker will say so when it runs"),
        }
    }
    for service in &found.spec.sends {
        println!("  sends its inputs to {service}");
    }
    if let Some(costs) = &found.spec.costs {
        println!("  costs an {costs} each time it runs");
    }
    if found.spec.resume {
        println!("  can resume with a work folder it may read and write for each set of inputs");
    }
    println!("  version {version}");
    if args.show {
        println!(
            "not allowed now (--show): allow it with oj grant {kind}{}",
            patch.map_or(String::new(), |p| format!(" {}", p.display()))
        );
        return Ok(());
    }
    library
        .allow_version(kind, &identity)
        .map_err(|e| vec![e])?;
    println!(
        "allowed, for this version of the kind only, in {}",
        kinds::grants_file().display()
    );
    Ok(())
}

fn serve(patch: &Path, args: &Args) -> Outcome {
    // Before the patch is read: no plugin host or worker may start at all.
    if args.safe {
        oj::hold_back_native_code();
    }
    // Ctrl-C and SIGTERM end the service as `stop` does: its workers are
    // ended and the socket file is taken away.
    oj::catch_stop_signals();
    let options = oj::serve::Options {
        patch: patch.to_path_buf(),
        kinds: args.kinds.clone(),
        sample_rate: args.rate,
        tcp: args.tcp.clone(),
        ws: args.ws.clone(),
        // Naming a device or a file to capture to is asking to play.
        sound: (args.play || args.device.is_some() || args.capture.is_some()).then(|| {
            oj::sound::Settings {
                device: args.device.clone(),
                latency_ms: args.latency,
                rate: args.rate_given.then_some(args.rate),
                capture: args.capture.clone(),
                muted: args.muted,
            }
        }),
        // Naming an input or a file to hear is asking to hear it.
        input: (args.input.is_some() || args.input_file.is_some()).then(|| oj::input::Settings {
            device: args.input.clone(),
            file: args.input_file.clone(),
            latency_ms: args.latency,
        }),
        midi: None,
        or_default: args.or_default,
    };
    oj::serve::serve(&options, &mut |at, playing| {
        println!("serving {} at {at}", patch.display());
        if args.safe {
            println!("safe mode: no plugin host and no worker program is started");
        }
        if let Some(playing) = playing {
            println!("playing: {playing}");
        }
        if args.ws.is_some() {
            println!(
                "a page finds it at the address in {}, and says the word beside it in its greeting",
                oj::serve::web_door(patch).display()
            );
            println!(
                "see and edit it in a browser: oj canvas {}   (prints the link)",
                patch.display()
            );
        }
        println!(
            "say a line to it with: oj tell {} <line>   (stop ends it)",
            patch.display()
        );
    })
}

/// Say one line to the engine serving a patch and print what it answers.
fn tell(patch: &Path, line: &str, args: &Args) -> Outcome {
    use std::io::{BufRead, Write};
    let (read, mut write) = oj::serve::connect(patch).map_err(|e| vec![e])?;
    writeln!(write, "{line}").map_err(|e| vec![e.to_string()])?;
    // Lines are read on a thread of their own so that listening can end on
    // time whether or not the engine says anything.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in read.lines() {
            if line
                .map(|line| tx.send(line))
                .map_or(true, |sent| sent.is_err())
            {
                break;
            }
        }
    });
    // Whoever reads this may stop early (`| head`), which is not a failure.
    let say = |line: &str| writeln!(std::io::stdout(), "{line}").is_ok();
    let mut refused = false;
    loop {
        let line = rx
            .recv()
            .map_err(|_| vec!["the engine hung up".to_string()])?;
        if !say(&line) {
            return Ok(());
        }
        match line.as_str() {
            "ok" => break,
            "refused" => {
                refused = true;
                break;
            }
            _ => {}
        }
    }
    let until = Instant::now() + std::time::Duration::from_secs_f32(args.listen);
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(line) if say(&line) => {}
            _ => break,
        }
    }
    match refused {
        true => Err(Vec::new()),
        false => Ok(()),
    }
}

/// Pass the edits of two served patches to each other until one engine
/// hangs up. Each engine says every edit as a stamped op, and takes the
/// other's with `merge`.
fn link(one: &Path, other: &Path) -> Outcome {
    use std::io::{BufRead, Write};
    let (read_one, mut write_one) = oj::serve::connect(one).map_err(|e| vec![e])?;
    let (read_other, mut write_other) = oj::serve::connect(other).map_err(|e| vec![e])?;
    for write in [&mut write_one, &mut write_other] {
        writeln!(write, "sync").map_err(|e| vec![e.to_string()])?;
    }
    println!("{} and {} are linked", one.display(), other.display());
    let (tx, rx) = std::sync::mpsc::channel();
    let pass = |from: &Path, read: Box<dyn BufRead + Send>, mut to: Box<dyn Write + Send>| {
        let from = from.display().to_string();
        let tx = tx.clone();
        std::thread::spawn(move || {
            for line in read.lines() {
                let Ok(line) = line else { break };
                if let Some(stamped) = line.strip_prefix("stamped ") {
                    if writeln!(to, "merge {stamped}").is_err() {
                        break;
                    }
                } else if let Some(stamped) = line.strip_prefix("layout stamped ") {
                    if writeln!(to, "layout merge {stamped}").is_err() {
                        break;
                    }
                } else if let Some(missing) = line.strip_prefix("missing blob:") {
                    // This side lacks the bytes of a blob: the other side is
                    // asked for them, and its answer comes back this way.
                    let hash = missing.split([':', ' ']).next().unwrap_or_default();
                    if writeln!(to, "fetch {hash}").is_err() {
                        break;
                    }
                } else if line.starts_with("blob ") {
                    if writeln!(to, "{line}").is_err() {
                        break;
                    }
                } else if line.starts_with("why ") || line.starts_with("problem ") {
                    eprintln!("{from}: {line}");
                }
            }
            let _ = tx.send(from);
        });
    };
    pass(one, Box::new(read_one), write_other);
    pass(other, Box::new(read_other), write_one);
    let ended = rx.recv().unwrap_or_default();
    println!("the engine serving {ended} ended: the link is closed");
    Ok(())
}

/// Bring the log of a patch up to date, and merge another copy into it.
fn merge_file(path: &Path, other: Option<&Path>, args: &Args) -> Outcome {
    let read = |path: &Path| {
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])
    };
    let name = path.display();
    let peer = oj::sync::peer().map_err(|e| vec![e])?;
    let _turn = oj::turn(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let mut text = read(path)?;
    let mut mine = oj::sync::open(path, &text, &peer, &args.kinds)?;
    if let Some(other) = other {
        let theirs =
            oj::sync::open_beside(other, &read(other)?, &peer, Some(&mine.doc), &args.kinds)?;
        if theirs.had_log && !theirs.caught_up.is_empty() {
            return Err(vec![
                format!("{} holds edits its log does not know yet", other.display()),
                format!(
                    "run `oj merge {}` on the computer where it is edited, and bring both files",
                    other.display()
                ),
            ]);
        }
        if !theirs.had_log {
            println!(
                "note: {} has no log, so it is merged as new work: what was deleted in it is not deleted here",
                other.display()
            );
        }
        for stamped in theirs.doc.ops() {
            mine.doc.merge(stamped.clone());
        }
    }
    let kinds = oj::kinds_of(path, &args.kinds);
    let merged = mine.doc.patch_with(&kinds);
    let changes = oj_core::diff_with(&mine.patch, &merged, &kinds);
    let log = oj::sync::log_file(path);
    let save =
        || oj::sync::save(path, &mine.doc).map_err(|e| vec![format!("{}: {e}", log.display())]);
    if changes.is_empty() {
        save()?;
        match (other, mine.had_log) {
            (Some(other), _) => println!("{name}: nothing new in {}", other.display()),
            (None, true) => println!(
                "{name}: the log took in {} edit(s) made since it was written",
                mine.caught_up.len()
            ),
            (None, false) => println!(
                "{name}: log started in {}",
                oj::sync::log_file(path).display()
            ),
        }
        return Ok(());
    }
    // The changes go onto the end of the file as ops, like any other edit.
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for op in &changes {
        text.push_str(&format!("{op}\n"));
    }
    // The patch is written before the log. When the log cannot be written
    // after it, the next merge finds the merged patch and stamps what the
    // log lacks as edits made here, so nothing that came in is lost. The
    // other way round, it would take the old patch for edits that undo the
    // merge.
    oj::replace(path, &text).map_err(|e| vec![format!("{name}: {e}")])?;
    save()?;
    println!("{name}: merged, {} change(s)", changes.len());
    for op in &changes {
        println!("  {op}");
    }
    let compiled = if oj::layout::is_layout(path) {
        oj::layout::read(&name.to_string(), &text).map(drop)
    } else {
        oj::parse(path, &text, &args.kinds).and_then(|loaded| {
            compile(&loaded.patch, &loaded.library.specs())
                .map(drop)
                .map_err(|errors| errors.iter().map(ToString::to_string).collect())
        })
    };
    compiled.map_err(|mut lines: Vec<String>| {
        lines.push(format!(
            "{name} is merged and written, but it does not compile: mend it with an op or by hand"
        ));
        lines
    })
}

/// Merge a patch, and with it the layout beside it when there is one: a
/// layout is merged by the same rules, with a log of its own.
fn merge(path: &Path, other: Option<&Path>, args: &Args) -> Outcome {
    let first = merge_file(path, other, args);
    // The bytes the merged patch names come along from the other copy.
    if let (Some(other), false) = (other, oj::layout::is_layout(path)) {
        let text = std::fs::read_to_string(path).unwrap_or_default();
        if let Ok(patch) = Patch::parse(&text) {
            let named = oj::blobs::named(&patch);
            let brought = oj::blobs::bring(path, &named, &oj::blobs::own_dir(other));
            for line in brought.said {
                println!("{line}");
            }
            for line in brought.failed {
                eprintln!("problem: {line}");
            }
        }
    }
    let beside = oj::layout::file(path);
    let theirs = other.map(oj::layout::file);
    let second = match (beside.exists(), &theirs) {
        _ if oj::layout::is_layout(path) => Ok(()),
        (true, Some(theirs)) if theirs.exists() => merge_file(&beside, Some(theirs), args),
        // An empty layout to merge into is made only if there is still
        // none: one that someone wrote a moment ago is kept as it is.
        (false, Some(theirs)) if theirs.exists() => {
            let made = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&beside);
            match made {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                    Err(vec![format!("{}: {e}", beside.display())])
                }
                _ => merge_file(&beside, Some(theirs), args),
            }
        }
        // The other side has no layout: the log of this one still takes in
        // what was edited here.
        (true, _) => merge_file(&beside, None, args),
        (false, _) => Ok(()),
    };
    match (first, second) {
        (Ok(()), Ok(())) => Ok(()),
        (first, second) => Err([first.err(), second.err()]
            .into_iter()
            .flatten()
            .flatten()
            .collect()),
    }
}

/// Give every node of a patch a place in the layout beside it.
fn layout(path: &Path) -> Outcome {
    let name = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    let patch = Patch::parse(&text).map_err(|errors| {
        errors
            .iter()
            .map(|e| format!("{name}: {e}"))
            .collect::<Vec<_>>()
    })?;
    let beside = oj::layout::file(path);
    let _turn = oj::turn(&beside).map_err(|e| vec![format!("{}: {e}", beside.display())])?;
    let (mut text, layout) = read_layout(&beside)?.unwrap_or_default();
    // An id is used once in a layout, so a drawing that has the id of a node
    // leaves that node without a place. That is said, not passed over.
    let taken = oj::layout::taken(&patch, &layout);
    if !taken.is_empty() {
        let mut lines: Vec<String> = taken
            .iter()
            .map(|n| {
                format!(
                    "{}: `{}` is a {} with the id of a node of the patch, so the node can have no place",
                    beside.display(),
                    n.id,
                    n.kind
                )
            })
            .collect();
        lines.push("give the drawing another id, then run `oj layout` again".to_string());
        return Err(lines);
    }
    let ops = oj::layout::tidy(&patch, &layout);
    if ops.is_empty() {
        println!("{}: every node has its place", beside.display());
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for op in &ops {
        text.push_str(&format!("{op}\n"));
    }
    oj::replace(&beside, &text).map_err(|e| vec![format!("{}: {e}", beside.display())])?;
    println!("{}: {} change(s)", beside.display(), ops.len());
    for op in &ops {
        println!("  {op}");
    }
    Ok(())
}

fn build(patch: Option<&Path>, args: &Args) -> Outcome {
    let mut library = Library::discover(&kinds::roots(patch, &args.kinds));
    // Each source is read once: the version whose grant is looked up is
    // the text that is built and written out.
    let ids: Vec<String> = library.kinds.keys().cloned().collect();
    library.hold_sources(ids.iter().map(String::as_str));
    let mut errors = library.problems.clone();
    // With --out, a folder gets what a page needs to run the kinds: each
    // kind's manifest, its module, and the patch a kind is made of.
    // The patch may lie in that folder under a name a kind's file takes.
    let source = patch.and_then(|patch| patch.canonicalize().ok());
    let put = |name: String, bytes: &[u8]| -> Result<(), String> {
        let Some(dir) = &args.out else { return Ok(()) };
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let file = dir.join(name);
        if source.is_some() && file.canonicalize().ok() == source {
            return Err(format!(
                "{}: --out would write over the patch itself: name another folder",
                file.display()
            ));
        }
        std::fs::write(&file, bytes).map_err(|e| format!("{}: {e}", file.display()))
    };
    // Nothing is written when one of the files would be the patch.
    let names = library.kinds.iter().flat_map(|(id, found)| {
        let inner = found.inner().map(|_| format!("{id}.patch.oj"));
        [Some(format!("{id}.oj")), Some(format!("{id}.wasm")), inner]
    });
    let taken = names
        .flatten()
        .chain(["kinds.txt".to_string()])
        .find(|name| {
            let file = args.out.as_ref().map(|dir| dir.join(name));
            source.is_some() && file.and_then(|file| file.canonicalize().ok()) == source
        });
    if let Some(name) = taken {
        return Err(vec![format!(
            "--out would write {name} over the patch itself: name another folder"
        )]);
    }
    let list: Vec<&str> = library.kinds.keys().map(String::as_str).collect();
    if let Err(e) = put("kinds.txt".to_string(), (list.join("\n") + "\n").as_bytes()) {
        errors.push(e);
    }
    for (id, found) in &library.kinds {
        let mut wrote = put(format!("{id}.oj"), found.manifest().as_bytes());
        if let (Ok(()), Some(inner)) = (&wrote, found.inner()) {
            wrote = put(format!("{id}.patch.oj"), inner.as_bytes());
        }
        if let Err(e) = wrote {
            errors.push(e);
            break;
        }
        // Host kinds, kinds run by a worker and kinds made of a patch have
        // nothing to build.
        if found.dir.is_none() || !found.spec.worker.is_empty() || found.spec.patch.is_some() {
            continue;
        }
        // A written kind goes to a page only once it is allowed here: a
        // page has no grants of its own to ask.
        let withheld =
            args.out.is_some() && found.written() && !library.allowed(id).unwrap_or(false);
        let built = library.wasm(id).and_then(|(bytes, took)| {
            if !withheld {
                put(format!("{id}.wasm"), &bytes)?;
            }
            Ok((bytes, took))
        });
        if withheld || (found.written() && built.is_err()) {
            // A module an earlier build left in the folder goes too, also
            // when this version does not compile: a page runs what is there,
            // and for a written kind only what `oj` compiled from the version
            // allowed may be there.
            if let Some(dir) = &args.out {
                let file = dir.join(format!("{id}.wasm"));
                match std::fs::remove_file(&file) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        errors.push(format!("{}: {e}", file.display()));
                    }
                    _ => {}
                }
            }
        }
        if withheld && built.is_ok() {
            println!(
                "{id:<16} not written to --out: it is a written kind and this version is not allowed here (oj grant {id})"
            );
        }
        match built {
            Ok((bytes, took)) if took.is_zero() => {
                println!("{id:<16} up to date ({} bytes)", bytes.len())
            }
            Ok((bytes, took)) => println!(
                "{id:<16} built in {:.2} s ({} bytes)",
                took.as_secs_f64(),
                bytes.len()
            ),
            Err(e) => errors.push(e),
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Build the shipped kinds ahead of time into `dir`.
fn prebuilt_build(dir: &Path) -> Outcome {
    let started = Instant::now();
    let built = oj::prebuilt::build(oj::prebuilt::shipped(), &kinds::shipped_root(), dir)?;
    let bytes: usize = built.iter().map(|(_, size)| size).sum();
    println!(
        "built {} kinds ahead of time into {} ({bytes} bytes, {:.1} s)",
        built.len(),
        dir.display(),
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

/// Say whether `dir` holds an up-to-date module for every shipped kind.
fn prebuilt_check(dir: &Path) -> Outcome {
    let problems = oj::prebuilt::check(&oj::prebuilt::shipped(), &kinds::shipped_root(), dir);
    if !problems.is_empty() {
        let mut said: Vec<String> = problems
            .into_iter()
            .map(|p| format!("{}: {p}", dir.display()))
            .collect();
        said.push("build them again with: oj prebuilt build <dir>".to_string());
        return Err(said);
    }
    println!(
        "{}: every shipped kind is built ahead of time and up to date",
        dir.display()
    );
    Ok(())
}

/// Read a patch file without its kinds: the blob commands look at its
/// constants only.
fn read_patch(path: &Path) -> Result<Patch, Vec<String>> {
    let name = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| vec![format!("{name}: {e}")])?;
    Patch::parse(&text).map_err(|errors| {
        let lines = errors.iter().map(|e| format!("{name}: {e}"));
        lines.collect::<Vec<_>>()
    })
}

/// Keep a file's bytes for a patch and print the constant that names them.
fn blob_add(path: &Path, file: &Path, port: Option<&str>, args: &Args) -> Outcome {
    read_patch(path)?;
    let bytes = std::fs::read(file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
    let dir = match args.shared {
        true => oj::blobs::shared_dir()
            .ok_or_else(|| vec!["there is no shared folder: set OJ_BLOBS to one".to_string()])?,
        false => oj::blobs::own_dir(path),
    };
    // Set on a port, the bytes are kept and named in one turn of the
    // patch, so `oj blob gc` never finds them named by nothing.
    let _turn = match port {
        Some(_) => Some(oj::turn(path).map_err(|e| vec![format!("{}: {e}", path.display())])?),
        None => None,
    };
    let hash = oj::blobs::put_in(&dir, &bytes).map_err(|e| vec![e])?;
    let constant = oj_core::Const::Blob {
        hash,
        name: oj::blobs::readable(file),
    };
    println!("kept {} bytes in {}", bytes.len(), dir.display());
    match port {
        Some(port) => apply_op_in_turn(path, &format!("set {port} {constant}"), args),
        None => {
            println!("{constant}");
            Ok(())
        }
    }
}

/// List the blobs a patch and its instruments name.
fn blob_list(path: &Path, args: &Args) -> Outcome {
    let patch = read_patch(path)?;
    let store = oj::blobs::Store::beside(path);
    let kinds = oj::kinds_of(path, &args.kinds);
    for (hash, named) in oj::blobs::named_within(&patch, &kinds) {
        let place = match store.locate(&hash) {
            Some((file, lies)) => {
                let size = std::fs::metadata(&file).map_or(0, |m| m.len());
                format!("{size} bytes, {}", lies.word())
            }
            None => "missing".to_string(),
        };
        println!("{}  {place}", oj::blobs::describe(&hash, Some(&named)));
    }
    Ok(())
}

/// Say what is missing, damaged, shared only or unused.
fn blob_check(path: &Path, args: &Args) -> Outcome {
    let patch = read_patch(path)?;
    // What the patch plays needs its bytes: a constant a later `kind` op
    // dropped does not. What the file names is still kept.
    let text =
        std::fs::read_to_string(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    let kinds = oj::kinds_of(path, &args.kinds);
    let playing = oj::read_patch(path, &text, &kinds).unwrap_or_else(|_| patch.clone());
    let mut store = oj::blobs::Store::beside(path);
    let named = oj::blobs::named_within(&playing, &kinds);
    let problems = oj::blobs::lacking(path, &named, &mut store);
    let mut shipped = 0;
    for (hash, about) in &named {
        let found = store.locate(hash);
        if let Some((_, oj::blobs::Lies::Shipped)) = found {
            shipped += 1;
        }
        if let Some((file, oj::blobs::Lies::Shared)) = found {
            println!(
                "note: {} lies only in {}: `oj freeze` or a copy of the file puts it beside the patch before you give it away",
                oj::blobs::describe(hash, Some(about)),
                file.parent().unwrap_or(&file).display()
            );
        }
    }
    let used = oj::blobs::used(path, &patch).map_err(|e| vec![e])?;
    for hash in oj::blobs::listed(&store.own) {
        if !used.contains(&hash) {
            println!(
                "note: {} is named by nothing: `oj blob gc {}` removes it",
                store.own.join(oj::hash::hex(&hash)).display(),
                path.display()
            );
        }
    }
    if !problems.is_empty() {
        return Err(problems);
    }
    let with = match shipped {
        0 => String::new(),
        n => format!(", {n} shipped with Openjammer"),
    };
    println!("{}: ok ({} blobs{with})", path.display(), named.len());
    Ok(())
}

/// Remove the stored bytes beside a patch that nothing names.
fn blob_gc(path: &Path) -> Outcome {
    // In the patch's turn: an edit that names a blob is either in what is
    // read here, or made after the collection.
    let _turn = oj::turn(path).map_err(|e| vec![format!("{}: {e}", path.display())])?;
    // And in the song's: a recorded sound is put in the song only once its
    // bytes are there, in that turn, so it is either named in what is read
    // here or put in after the collection, which then says it is gone.
    let song = oj::timeline::file(path);
    let _song_turn = oj::turn(&song).map_err(|e| vec![format!("{}: {e}", song.display())])?;
    let patch = read_patch(path)?;
    let own = oj::blobs::own_dir(path);
    // A log that cannot be read stops it: what only the log names would
    // be taken for unused.
    let used = oj::blobs::used(path, &patch).map_err(|e| vec![e])?;
    let mut removed = 0;
    for hash in oj::blobs::listed(&own) {
        if used.contains(&hash) {
            continue;
        }
        let file = own.join(oj::hash::hex(&hash));
        std::fs::remove_file(&file).map_err(|e| vec![format!("{}: {e}", file.display())])?;
        println!("removed {}", file.display());
        removed += 1;
    }
    println!("{}: {removed} file(s) removed", own.display());
    Ok(())
}

/// Time a patch of about `nodes` nodes: voices of a saw through four
/// filter and gain pairs, all mixed into one output.
fn bench(nodes: usize, args: &Args) -> Outcome {
    let mut text = String::new();
    let voices = (nodes / 10).max(1);
    for v in 0..voices {
        text.push_str(&format!(
            "node o{v} audio.saw freq={} level=0.05\n",
            55 + v % 400
        ));
        let mut last = format!("o{v}");
        for s in 0..4 {
            text.push_str(&format!(
                "node f{v}_{s} audio.lowpass cutoff={}\nnode g{v}_{s} audio.gain gain=0.9\n",
                400 + 300 * s
            ));
            text.push_str(&format!(
                "wire {last}.audio -> f{v}_{s}.audio\nwire f{v}_{s}.audio -> g{v}_{s}.audio\n"
            ));
            last = format!("g{v}_{s}");
        }
        text.push_str(&format!(
            "node m{v} audio.mix\nwire {last}.audio -> m{v}.a\n"
        ));
        if v > 0 {
            text.push_str(&format!("wire m{}.audio -> m{v}.b\n", v - 1));
        }
    }
    // The last mix is heard, so that a served copy plays all of it.
    text.push_str(&format!(
        "node out audio.out\nwire m{}.audio -> out.audio\n",
        voices - 1
    ));
    if let Some(out) = &args.out {
        std::fs::write(out, &text).map_err(|e| vec![format!("{}: {e}", out.display())])?;
    }
    let patch =
        Patch::parse(&text).map_err(|e| e.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let library = Library::discover(&kinds::roots(None, &args.kinds));
    let started = Instant::now();
    let program = compile(&patch, &library.specs())
        .map_err(|e| e.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let compile_us = started.elapsed().as_secs_f64() * 1e6;
    let (count, streams) = (program.steps.len(), program.streams);
    let mut sandbox = oj::sandbox::Sandbox::new(BLOCK).map_err(|e| vec![e])?;
    sandbox.prepare(&program, &library).map_err(|e| vec![e])?;
    let mut engine = Engine::new(program, 48_000.0, BLOCK);
    for _ in 0..500 {
        engine.block(&mut sandbox, BLOCK);
    }
    let mut times: Vec<f64> = (0..20_000)
        .map(|_| {
            let t = Instant::now();
            engine.block(&mut sandbox, BLOCK);
            t.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    times.sort_by(f64::total_cmp);
    let at = |q: f64| times[((times.len() - 1) as f64 * q) as usize];
    let budget = BLOCK as f64 / 48_000.0 * 1e6;
    println!("{count} nodes, each kind its own sandboxed module; compiled in {compile_us:.0} us into {streams} stream buffers");
    println!("block of {BLOCK} frames at 48 kHz must finish in {budget:.0} us");
    println!(
        "median {:.0} us ({:.0}% of the block, {:.0} ns per node), p99 {:.0} us, max {:.0} us",
        at(0.5),
        at(0.5) / budget * 100.0,
        at(0.5) * 1000.0 / count as f64,
        at(0.99),
        at(1.0)
    );
    if sandbox.faults.is_empty() {
        Ok(())
    } else {
        Err(sandbox.faults.clone())
    }
}

/// Where `path` leads, as far as it can be known before it is written: the
/// file itself when it exists, through any links; where a link that leads
/// nowhere yet would write; otherwise its folder as the system resolves it,
/// when that exists, and its file's name.
fn resolved(path: &std::path::Path) -> PathBuf {
    resolved_within(path, 40)
}

/// [`resolved`], following at most `links` links that lead nowhere yet.
fn resolved_within(path: &std::path::Path, links: usize) -> PathBuf {
    if let Ok(file) = path.canonicalize() {
        return file;
    }
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    if let (Ok(target), Some(dir), true) =
        (std::fs::read_link(&absolute), absolute.parent(), links > 0)
    {
        return resolved_within(&dir.join(target), links - 1);
    }
    match (
        absolute.parent().map(Path::canonicalize),
        absolute.file_name(),
    ) {
        (Some(Ok(dir)), Some(name)) => dir.join(name),
        _ => absolute,
    }
}
