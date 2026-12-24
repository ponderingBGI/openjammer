//! Kind manifests: what a type of node looks like from outside.

use crate::patch::{Patch, PortRef};
use crate::text::{is_name, key_value, number, words, Const, Error};
use alloc::borrow::Cow;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// How data moves through a port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    /// Dense samples on every tick of the clock, such as audio.
    Stream,
    /// One thing where the latest wins: a number such as a slider or a
    /// level, a colour, or a text.
    Value,
    /// Things that happen at an exact frame inside a block, such as a note.
    Event,
}

impl Flow {
    /// The word used for this flow in manifests and messages.
    pub fn name(self) -> &'static str {
        match self {
            Flow::Stream => "stream",
            Flow::Value => "value",
            Flow::Event => "event",
        }
    }

    /// The type a port of this flow has when its manifest line names none.
    /// An event port must always name its type.
    pub fn default_type(self) -> Option<&'static str> {
        match self {
            Flow::Stream => Some("audio"),
            Flow::Value => Some("number"),
            Flow::Event => None,
        }
    }

    /// The built-in types a port of this flow may carry.
    pub fn types(self) -> &'static [&'static str] {
        match self {
            Flow::Stream => &["audio"],
            Flow::Value => &["number", "colour", "text", "picture", "bytes"],
            Flow::Event => &["note", "trigger"],
        }
    }

    /// Whether a port of this flow may carry `ty`. A value may also carry a
    /// type of the kind author's own, named with a dot (`model.weights`):
    /// the core hands it on untouched and joins it only to the same name.
    pub fn carries(self, ty: &str) -> bool {
        self.types().contains(&ty) || (self == Flow::Value && is_name(ty) && ty.contains('.'))
    }
}

/// What an output does once its kind has failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fail {
    /// It goes to nothing: silence, 0, black, the empty text. The default
    /// for a stream.
    Zero,
    /// It keeps what it last held. The default for a value, so that a lamp
    /// stays lit and a fader stays where it was.
    Hold,
    /// It passes on the stream input of the same name, or the kind's first
    /// stream input: a failed effect lets the sound through untouched.
    Bypass,
}

/// One input or output of a kind.
///
/// A value input is also the kind's parameter: unwired, it holds `default` or
/// whatever a `set` op gave it, and `min`, `max` and `unit` are what an
/// interface needs to draw its control.
#[derive(Debug, Clone, PartialEq)]
pub struct PortSpec {
    /// Port name, unique among the kind's inputs or among its outputs.
    pub name: String,
    /// How data moves through the port.
    pub flow: Flow,
    /// What the data is: `audio`, `number`, `colour`, `text`, `picture`,
    /// `bytes`, `note`, `trigger` or a dotted name of the author's own. A
    /// wire joins two ports of the same flow and the same type.
    pub ty: String,
    /// What an unwired value input starts with: 0, black, the empty text or
    /// nothing, unless the manifest says otherwise.
    pub default: Const,
    /// Lowest number the kind accepts. The engine clamps to it.
    pub min: f32,
    /// Highest number the kind accepts. The engine clamps to it.
    pub max: f32,
    /// Unit shown beside the control, such as `Hz` or `s`. May be empty.
    pub unit: String,
    /// What a value chooses among, one word each, written
    /// `choices=up,down,both`. Of a number the word's place is the value, from
    /// 0; of a text the word itself is. `choices=off,on` is a switch. Said for
    /// people and for agents: the engine passes on what it is given.
    pub choices: Vec<String>,
    /// How far apart the values of a number are that mean something, written
    /// `step=1` for one that counts. Said for people, as `choices` is.
    pub step: Option<f32>,
    /// For a number output: what it gives is no value for the input it goes to
    /// but moves that around the value it has, by a part of its whole way
    /// from -1 to 1. Written `as=offset`.
    pub offset: bool,
    /// For a number input: what is wired into it is not for this kind but for
    /// the input its `as=offset` output goes to, which has it in place of the
    /// value it is set to. Written `as=own`.
    pub own: bool,
    /// For an output: what it does once the kind has failed. Written
    /// `fail=zero`, `fail=hold` or `fail=bypass`.
    pub fail: Fail,
    /// In a kind made of a patch: the ports inside that this one stands for.
    /// An input leads to one or more inputs (`-> delay.time`) and an output
    /// comes from one output (`<- mix.audio`). Empty for every other kind.
    pub inner: Vec<PortRef>,
    /// The formats the port takes or gives, most wanted first: channel
    /// counts for audio (`1`, `2`), pixel formats for a picture (`rgba8`).
    /// Empty for a type that has no formats.
    pub formats: Vec<String>,
    /// For an output: the inputs whose format it always has, written
    /// `formats=as:<input>` or `formats=as:<input>,<input>`: that of the one
    /// with the most channels. Its `formats` are then those inputs'.
    pub follows: Vec<String>,
    /// For an input: the output it reads when the patch neither wires nor
    /// sets it, on the patch's one node of a kind, written
    /// `from=<kind>.<output>` (`from=ctl.transport.beat`). The compiler puts
    /// that wire in. With no node of the kind the input stays unwired; with
    /// two or more it must be wired by hand.
    pub shared: Option<(String, String)>,
    /// With `shared`: the input of the same kind that takes its place,
    /// written `unless=<input>`. Nothing is followed while that one is
    /// wired. Empty for none.
    pub unless: String,
}

/// A kind as the core sees it: an id and its ports, in manifest order.
#[derive(Debug, Clone, PartialEq)]
pub struct KindSpec {
    /// Dotted id such as `audio.lowpass`.
    pub id: String,
    /// Inputs in declaration order.
    pub ins: Vec<PortSpec>,
    /// Outputs in declaration order.
    pub outs: Vec<PortSpec>,
    /// `true` when every node of this kind is a clock of its own, ticked by
    /// the host (a lighting universe, a display). Written `clock own`.
    pub own_clock: bool,
    /// `true` when the kind is a job: it runs only when its inputs change,
    /// may take as long as it needs, and its results are kept. Written
    /// `clock job`. A job has two more outputs than its manifest lists,
    /// `busy` and `progress`.
    pub job: bool,
    /// What the kind asks to reach outside itself, one entry per `needs`
    /// line: the capability and its detail, such as `("net",
    /// "api.example.com")`. The host decides what is granted.
    pub needs: Vec<(String, String)>,
    /// The program that runs the kind when it is not source, with its
    /// arguments, from a `worker` line. Empty for every other kind.
    pub worker: Vec<String>,
    /// The outside services a worker sends its inputs to, one per `sends
    /// <service>` line, such as `openai`. Said for the person and for whoever
    /// admits a run; it changes nothing in how the kind runs.
    pub sends: Vec<String>,
    /// What a run of the kind costs, from a `costs <what>` line: `attempt`
    /// says that each run is worth counting (a subscription's limit, or
    /// money). It changes nothing in how the kind runs.
    pub costs: Option<String>,
    /// A worker gets a folder for each job key, to resume unfinished work.
    pub resume: bool,
    /// The longest one run of a node may take, in seconds, from a
    /// `limit time` line. `None` leaves it to the host.
    pub time_limit: Option<f32>,
    /// The most memory the kind may use for all its nodes, in mebibytes,
    /// from a `limit memory` line. `None` leaves it to the host.
    pub memory_limit: Option<u32>,
    /// The patch a kind is made of, when its ports lead to nodes inside it.
    /// The manifest does not hold it: whoever reads the kind's `patch.oj`
    /// puts it here.
    pub patch: Option<Patch>,
    /// From a `converts <type> <from> -> <to>` line: the kind turns one
    /// format of a type into another, and the compiler may put it on a wire
    /// whose two ends share no format.
    pub converts: Option<(String, String, String)>,
    /// `true` when a node of this kind works beside the engine, as a plugin
    /// in a process of its own does: others run meanwhile. No manifest says
    /// it, the host does.
    pub beside: bool,
    /// How many frames late the kind's sound comes out, from a `latency
    /// <frames>` line: a look-ahead limiter or a linear-phase filter says so.
    /// The engine delays the paths beside it to match. A kind whose latency
    /// is only known once it runs, such as a plugin, has 0 here and its host
    /// tells the engine with [`crate::Engine::set_latency`].
    pub latency: u32,
    /// `true` when the manifest has a `latency` line, `latency 0` too: a
    /// kind made of a patch says none, whatever it says.
    pub latency_said: bool,
    /// `true` when the program that runs patches runs the kind itself, from
    /// a `host` line: a sound card's input, a recorder. Such a kind may give
    /// a text, picture or bytes from a node on the audio clock, because its
    /// host makes them off that clock and only hands them on there. A kind
    /// found in a folder may not say it.
    pub host: bool,
    /// `true` when a node of this kind can be taken out of the sound and put
    /// back ([`ON`]): an effect, one that lets its sound through when it
    /// fails, or what makes a sound out of none. The last of
    /// [`KindSpec::ins`] is then the input that says so, which the manifest
    /// does not have.
    pub switched: bool,
}

/// The input every effect and every source of sound has beside those of its
/// manifest: 1 while the sound goes through it or comes out of it, 0 while it
/// goes past the effect, or the source is silent.
pub const ON: &str = "on";

/// The output of a source beside its `audio` that is for headphones.
const EARS: &str = "ears";

impl PortSpec {
    /// `true` when the port carries a blob: bytes of any length, such as a
    /// text or a picture, that the engine hands on without copying.
    pub fn is_blob(&self) -> bool {
        self.flow == Flow::Value && !matches!(self.ty.as_str(), "number" | "colour")
    }
}

impl KindSpec {
    /// Whether the kind is made of a patch: its ports lead to nodes inside.
    pub fn is_patch(&self) -> bool {
        self.ins
            .iter()
            .chain(&self.outs)
            .any(|p| !p.inner.is_empty())
    }

    /// Whether a kind with no ports may be made of a patch: it says none of
    /// the lines a kind made of a patch takes not (clock, converts, latency,
    /// limit, needs, worker, host), for the nodes inside have their own.
    pub fn may_be_a_portless_patch(&self) -> bool {
        self.ins.is_empty()
            && self.outs.is_empty()
            && self.worker.is_empty()
            && !self.own_clock
            && !self.job
            && !self.host
            && self.needs.is_empty()
            && self.sends.is_empty()
            && self.costs.is_none()
            && !self.resume
            && self.converts.is_none()
            && !self.latency_said
            && self.time_limit.is_none()
            && self.memory_limit.is_none()
    }

    /// Whether it is an effect that can be taken out ([`KindSpec::switched`]),
    /// and no source of sound, which has no sound to let past.
    pub fn is_effect(&self) -> bool {
        self.switched && self.ins.iter().any(|p| p.flow == Flow::Stream)
    }

    /// The inputs of the manifest: all but the one that is beside them
    /// ([`KindSpec::switched`]).
    pub fn written(&self) -> &[PortSpec] {
        &self.ins[..self.ins.len() - usize::from(self.switched)]
    }

    /// The stream input that an output with `fail=bypass` passes on, by its
    /// place in [`KindSpec::ins`]: the one of the same name, else the first.
    pub fn passes(&self, out: &PortSpec) -> Option<usize> {
        let stream = |p: &PortSpec| p.flow == Flow::Stream;
        let same = |p: &PortSpec| stream(p) && p.name == out.name;
        (self.ins.iter().position(same)).or_else(|| self.ins.iter().position(stream))
    }

    /// `true` when a port of this kind carries a blob. Such a kind with
    /// value ports only never runs on the audio clock, where new memory is
    /// not made; one with a stream or an event port may only take blobs in.
    pub fn has_blobs(&self) -> bool {
        self.ins.iter().chain(&self.outs).any(PortSpec::is_blob)
    }
}

/// The kinds a patch may use, by id.
pub type Kinds = BTreeMap<String, KindSpec>;

/// Whether `word` can name an outside service on a `sends` line: small
/// letters, digits, `.` and `-`, starting with a letter, as `openai` or
/// `google`.
fn is_service(word: &str) -> bool {
    word.len() <= 64
        && word.starts_with(|c: char| c.is_ascii_lowercase())
        && word
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
}

/// A number from 0 to 1 that a kind has beside the ports of its manifest.
fn number_port(name: &str, default: f32, fail: Fail) -> PortSpec {
    PortSpec {
        name: name.to_string(),
        flow: Flow::Value,
        ty: "number".to_string(),
        default: Const::Number(default),
        min: 0.0,
        max: 1.0,
        unit: String::new(),
        choices: Vec::new(),
        offset: false,
        own: false,
        step: None,
        fail,
        inner: Vec::new(),
        formats: Vec::new(),
        follows: Vec::new(),
        shared: None,
        unless: String::new(),
    }
}

/// Parse a manifest.
///
/// ```text
/// kind audio.lowpass
/// in  audio  stream
/// in  cutoff value default=1000 min=20 max=20000 unit=Hz
/// out audio  stream
/// ```
///
/// `clock own` makes every node a clock of its own, `clock job` makes the
/// kind a job, `needs <capability> [detail]` asks for something outside the
/// kind, `worker <program> [argument ...]` names the program that runs it,
/// `limit time <seconds>` (or minutes with `m`, hours with `h`) and
/// `limit memory <mebibytes>` bound it, and
/// `latency <frames>` says how late its sound comes out, and `host` says
/// that the program running the patch runs the kind itself. A kind run by a
/// worker may also say `sends <service>` (it sends its inputs to that
/// outside service) and `costs attempt` (each run is worth counting); both
/// are for people and for admission, and change nothing in how it runs.
/// With `resume` the worker gets its earlier work for the same inputs.
///
/// A port line is `in|out <name> <flow> [<type>] [key=value ...]`. The type
/// may be left out for a stream (`audio`) and a value (`number`); a value
/// may also be a `colour`, a `text`, a `picture`, `bytes` or a dotted name
/// of the author's own, and an event port names its type, `note` or
/// `trigger`.
///
/// Every problem in the text is returned, not only the first.
pub fn parse_kind(text: &str) -> Result<KindSpec, Vec<Error>> {
    let mut id = None;
    let mut ins: Vec<PortSpec> = Vec::new();
    let mut outs: Vec<PortSpec> = Vec::new();
    let mut errors = Vec::new();
    let mut own_clock = false;
    let mut job = false;
    let mut needs: Vec<(String, String)> = Vec::new();
    let mut worker: Vec<String> = Vec::new();
    let mut sends: Vec<String> = Vec::new();
    let mut costs: Option<String> = None;
    let mut resume = false;
    let (mut time_limit, mut memory_limit) = (None, None);
    let mut converts = None;
    let mut latency = 0;
    let mut latency_line = false;
    let mut host = false;
    for (i, line) in text.lines().enumerate() {
        let w = words(line);
        let Some(&head) = w.first() else { continue };
        let result = match head {
            "clock" => match w.as_slice() {
                [_, "own"] => {
                    own_clock = true;
                    Ok(())
                }
                [_, "job"] => {
                    job = true;
                    Ok(())
                }
                _ => Err(Error::new("expected: clock own, or clock job")),
            },
            "needs" => match w.as_slice() {
                [_, what, detail @ ..] if is_name(what) => {
                    needs.push((what.to_string(), detail.join(" ")));
                    Ok(())
                }
                _ => Err(Error::new("expected: needs <capability> [detail]")),
            },
            "sends" => match w.as_slice() {
                [_, service] if is_service(service) && !sends.iter().any(|s| s == service) => {
                    sends.push(service.to_string());
                    Ok(())
                }
                [_, service] if is_service(service) => {
                    Err(Error::new(format!("'sends {service}' is said twice")))
                }
                _ => Err(Error::new(
                    "expected: sends <service>, one service a line in small letters, digits, '.' or '-', such as sends openai",
                )),
            },
            "costs" => match w.as_slice() {
                [_, "attempt"] if costs.is_none() => {
                    costs = Some("attempt".to_string());
                    Ok(())
                }
                _ => Err(Error::new("expected once: costs attempt")),
            },
            "resume" => match w.as_slice() {
                [_] if !resume => {
                    resume = true;
                    Ok(())
                }
                _ => Err(Error::new("expected once: resume (no arguments)")),
            },
            "limit" => match w.as_slice() {
                [_, "time", length] => match seconds(length) {
                    Some(seconds) => {
                        time_limit = Some(seconds);
                        Ok(())
                    }
                    None => Err(Error::new(
                        "'limit time' needs seconds above 0, or a number with m for minutes or h for hours",
                    )),
                },
                [_, "memory", size] => match size.parse::<u32>().ok().filter(|m| *m > 0) {
                    Some(size) => {
                        memory_limit = Some(size);
                        Ok(())
                    }
                    None => Err(Error::new("'limit memory' needs whole mebibytes above 0")),
                },
                _ => Err(Error::new(
                    "expected: limit time <seconds>, or limit memory <mebibytes>",
                )),
            },
            "host" => match w.as_slice() {
                [_] => {
                    host = true;
                    Ok(())
                }
                _ => Err(Error::new("expected: host")),
            },
            "latency" => match w.as_slice() {
                [_, frames] => match frames.parse::<u32>() {
                    Ok(frames) if frames <= MAX_LATENCY => {
                        latency = frames;
                        latency_line = true;
                        Ok(())
                    }
                    _ => Err(Error::new(format!(
                        "'latency' needs whole frames from 0 to {MAX_LATENCY}"
                    ))),
                },
                _ => Err(Error::new("expected: latency <frames>")),
            },
            "converts" => match w.as_slice() {
                [_, ty, from, "->", to] if converts.is_none() => {
                    converts = Some((ty.to_string(), from.to_string(), to.to_string()));
                    Ok(())
                }
                _ => Err(Error::new(
                    "expected once: converts <type> <from> -> <to>, such as converts audio 1 -> 2",
                )),
            },
            "worker" => match w.as_slice() {
                [_, program, ..] if worker.is_empty() => {
                    worker = w[1..].iter().map(|word| word.to_string()).collect();
                    let _ = program;
                    Ok(())
                }
                [_, _, ..] => Err(Error::new("a manifest names one worker")),
                _ => Err(Error::new("expected: worker <program> [argument ...]")),
            },
            "kind" => match w.as_slice() {
                [_, name] if is_name(name) && id.is_none() => {
                    id = Some(name.to_string());
                    Ok(())
                }
                [_, _] if id.is_some() => Err(Error::new("a manifest declares one kind")),
                _ => Err(Error::new("expected: kind <id>")),
            },
            "in" | "out" => port(&w).and_then(|p| {
                if head == "in" && w.iter().any(|word| word.starts_with("fail=")) {
                    return Err(Error::new(format!(
                        "port '{}': only an output says what it does on failure",
                        p.name
                    )));
                }
                let list = if head == "in" { &mut ins } else { &mut outs };
                // Kind source names a port by a constant, which ignores case
                // and punctuation, so two ports must differ beyond those.
                let same = |q: &&PortSpec| {
                    let folded = |name: &str| -> Vec<char> {
                        name.chars()
                            .map(|c| {
                                if c.is_ascii_alphanumeric() {
                                    c.to_ascii_uppercase()
                                } else {
                                    '_'
                                }
                            })
                            .collect()
                    };
                    folded(&q.name) == folded(&p.name)
                };
                if let Some(q) = list.iter().find(same) {
                    return Err(Error::new(if q.name == p.name {
                        format!("{head} port '{}' is declared twice", p.name)
                    } else {
                        format!(
                            "{head} ports '{}' and '{}' differ only in case or punctuation",
                            q.name, p.name
                        )
                    }));
                }
                list.push(p);
                Ok(())
            }),
            other => Err(Error::new(format!(
                "unknown statement '{other}' (expected kind, clock, converts, costs, host, latency, limit, needs, resume, sends, worker, in or out)"
            ))),
        };
        if let Err(e) = result {
            errors.push(e.at(i + 1));
        }
    }
    if id.is_none() {
        errors.push(Error::new("missing 'kind <id>' line"));
    }
    if own_clock && ins.iter().chain(&outs).any(|p| p.flow != Flow::Value) {
        errors.push(Error::new(
            "a kind with its own clock has value ports only (streams and events run on the audio clock)",
        ));
    }
    if own_clock && job {
        errors.push(Error::new(
            "a kind is a clock of its own or a job, not both",
        ));
    }
    if job && ins.iter().chain(&outs).any(|p| p.flow != Flow::Value) {
        errors.push(Error::new(
            "a job has value ports only (streams and events run on the audio clock, which never waits)",
        ));
    }
    if resume && (worker.is_empty() || !job) {
        errors.push(Error::new(
            "only a kind with 'worker' and 'clock job' may say 'resume'",
        ));
    } else if !worker.is_empty() && !job {
        errors.push(Error::new(
            "a kind run by a worker is a job: add the line 'clock job'",
        ));
    }
    if job {
        // Every job reports whether it is running and how far it is.
        for name in ["busy", "progress"] {
            if outs.iter().any(|p| p.name == name) {
                errors.push(Error::new(format!(
                    "a job already has an output '{name}': do not declare it"
                )));
            }
            outs.push(number_port(name, 0.0, Fail::Zero));
        }
    }
    for out in outs.iter().filter(|p| p.fail == Fail::Bypass) {
        if !ins.iter().any(|p| p.flow == Flow::Stream) {
            errors.push(Error::new(format!(
                "port '{}': fail=bypass passes a stream input on, and the kind has none",
                out.name
            )));
        }
    }
    // An effect can be taken out and put back in, and what gives "audio" out
    // of no sound can be silent, unless it has an input of that name for something
    // of its own. A kind made of a patch cannot say what passes it by: it is
    // an effect with one sound in and one out.
    let sound = |p: &&PortSpec| p.flow == Flow::Stream && p.ty == "audio";
    let effect = match ins.iter().chain(&outs).all(|p| p.inner.is_empty()) {
        true => {
            let passes = |p: &&PortSpec| p.fail == Fail::Bypass && p.ty == "audio";
            outs.iter().filter(passes).count() == 1 && ins.iter().any(|p| p.flow == Flow::Stream)
        }
        false => {
            outs.iter().filter(sound).count() == 1
                && ins.iter().filter(|p| p.flow != Flow::Value).count() == 1
                && ins.iter().any(|p| sound(&p))
        }
    };
    // Named so it is a sound to be heard, and not a clock's phase. Beside it
    // the same may go to somebody's headphones, which no switch silences.
    let source = outs.iter().any(|p| sound(&p) && p.name == "audio")
        && outs.iter().filter(|p| sound(p) && p.name != EARS).count() == 1
        && !ins.iter().any(|p| p.flow == Flow::Stream);
    let switched =
        !host && (effect || source) && !ins.iter().any(|p| p.name.eq_ignore_ascii_case(ON));
    if switched {
        let mut on = number_port(ON, 1.0, Fail::Hold);
        on.choices = vec!["off".to_string(), "on".to_string()];
        ins.push(on);
    }
    for port in ins.iter().filter(|p| !p.unless.is_empty()) {
        if !ins.iter().any(|p| p.name == port.unless) {
            errors.push(Error::new(format!(
                "port '{}': unless={} names no input of the kind",
                port.name, port.unless
            )));
        }
    }
    // An output that follows inputs has those inputs' formats.
    for out in outs.iter_mut().filter(|p| !p.follows.is_empty()) {
        out.formats.clear();
        for followed in &out.follows {
            match ins.iter().find(|p| p.name == *followed) {
                Some(input) if (input.flow, &input.ty) == (out.flow, &out.ty) => {
                    for format in &input.formats {
                        if !out.formats.contains(format) {
                            out.formats.push(format.clone());
                        }
                    }
                }
                _ => errors.push(Error::new(format!(
                    "port '{}': formats=as:{followed} names no input that carries {}",
                    out.name, out.ty
                ))),
            }
        }
    }
    if let Some((ty, from, to)) = &mut converts {
        // Channel counts may be written by name here too.
        for word in [&mut *from, &mut *to] {
            *word = match (ty.as_str(), word.as_str()) {
                ("audio", "mono") => "1".to_string(),
                ("audio", "stereo") => "2".to_string(),
                _ => word.clone(),
            };
        }
        let one = |ports: &[PortSpec], format: &String| {
            let mut of_type = ports.iter().filter(|p| p.ty == *ty);
            let fits = of_type
                .next()
                .is_some_and(|p| p.formats == [format.clone()] && p.follows.is_empty());
            fits && of_type.next().is_none()
        };
        if from == to || !one(&ins, from) || !one(&outs, to) {
            errors.push(Error::new(format!(
                "converts {ty} {from} -> {to}: the kind needs one {ty} input with formats={from}, one {ty} output with formats={to}, and two different formats"
            )));
        }
        let wired = |p: &PortSpec| p.flow != Flow::Value || p.default == Const::Nothing;
        if ins.iter().filter(|p| wired(p)).count() != 1 {
            errors.push(Error::new(
                "a kind that converts is put on a wire by the compiler, so its other inputs are values with a default",
            ));
        }
    }
    let ports = || ins.iter().chain(&outs);
    if ports().any(|p| !p.inner.is_empty()) {
        // The input that takes it out of its sound is of the whole of it.
        let own = |p: &PortSpec| switched && p.name == ON;
        for p in ports().filter(|p| p.inner.is_empty() && !own(p)) {
            errors.push(Error::new(format!(
                "port '{}': in a kind made of a patch every port leads inside (-> node.port, or <- node.port for an output)",
                p.name
            )));
        }
        if own_clock
            || job
            || !needs.is_empty()
            || !worker.is_empty()
            || converts.is_some()
            || latency_line
            || time_limit.or(memory_limit.map(|m| m as f32)).is_some()
        {
            errors.push(Error::new(
                "a kind made of a patch takes no clock, converts, latency, limit, needs or worker line: the nodes inside have their own",
            ));
        }
    }
    // A blob is read where it lies, so a kind on the audio clock may take
    // one in. Making one makes new memory, which the audio clock never does.
    // A host makes them off the audio clock and only hands them on there.
    if !host && outs.iter().any(PortSpec::is_blob) && ports().any(|p| p.flow != Flow::Value) {
        errors.push(Error::new(
            "a kind that gives a text, picture or bytes has value ports only (streams and events run on the audio clock, where these cannot be made)",
        ));
    }
    // Only a worker reaches outside: a kind in the sandbox can send nothing,
    // and what a run costs is a worker's to say.
    if worker.is_empty() && (!sends.is_empty() || costs.is_some()) {
        errors.push(Error::new(
            "only a kind run by a worker says 'sends' or 'costs': a kind in the sandbox reaches nothing outside",
        ));
    }
    if !worker.is_empty() && memory_limit.is_some() {
        errors.push(Error::new(
            "a kind run by a worker cannot have 'limit memory': the engine does not hold a program's memory to a limit yet",
        ));
    }
    match (id, errors.is_empty()) {
        (Some(id), true) => Ok(KindSpec {
            beside: false,
            id,
            ins,
            outs,
            own_clock,
            job,
            needs,
            worker,
            sends,
            costs,
            resume,
            time_limit,
            memory_limit,
            patch: None,
            converts,
            latency,
            latency_said: latency_line,
            host,
            switched,
        }),
        _ => Err(errors),
    }
}

/// A time limit is kept in seconds, whichever unit it was written in.
fn seconds(length: &str) -> Option<f32> {
    let seconds = if let Some(minutes) = length.strip_suffix('m') {
        number(minutes)? * 60.0
    } else if let Some(hours) = length.strip_suffix('h') {
        number(hours)? * 3600.0
    } else {
        number(length)?
    };
    (seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

/// The most frames late a kind may say it is: four seconds at 48 kHz. The
/// engine delays other paths by up to this much to match.
pub const MAX_LATENCY: u32 = 192_000;

/// The most channels a stream may have.
pub const MAX_CHANNELS: u8 = 64;

/// What a port of this type takes when its manifest does not say.
fn default_formats(ty: &str) -> Vec<String> {
    match ty {
        "audio" => vec!["1".to_string()],
        "picture" => vec!["rgba8".to_string()],
        _ => Vec::new(),
    }
}

/// A manifest without what it says for people only, the `choices` and `step`
/// of its ports: what a kind's version is counted by. So a kind that gains
/// words for its card is the version it was, and what somebody pinned or
/// allowed before still holds.
pub fn as_it_runs(manifest: &str) -> Cow<'_, str> {
    let for_people = |word: &str| word.starts_with("choices=") || word.starts_with("step=");
    let mut out = String::new();
    let mut from = 0;
    for line in manifest.lines() {
        let w = words(line);
        if !matches!(w.first(), Some(&("in" | "out"))) {
            continue;
        }
        for pair in w.windows(2).filter(|pair| for_people(pair[1])) {
            // Where the word before it ends, and where it ends itself.
            let end = |word: &str| word.as_ptr() as usize + word.len() - manifest.as_ptr() as usize;
            out.push_str(&manifest[from..end(pair[0]).max(from)]);
            from = end(pair[1]);
        }
    }
    if from == 0 {
        return Cow::Borrowed(manifest);
    }
    out.push_str(&manifest[from..]);
    Cow::Owned(out)
}

fn port(w: &[&str]) -> Result<PortSpec, Error> {
    // A port of a kind made of a patch ends in where it leads inside.
    let arrow = w.iter().position(|word| matches!(*word, "->" | "<-"));
    let (w, leads) = match arrow {
        Some(at) => (&w[..at], Some((w[at], &w[at + 1..]))),
        None => (w, None),
    };
    let mut inner = Vec::new();
    match (w.first().copied(), leads) {
        (_, None) => {}
        (Some("in"), Some(("->", to))) if !to.is_empty() => {
            for word in to {
                inner.push(PortRef::parse(word)?);
            }
        }
        (Some("out"), Some(("<-", [from]))) => inner.push(PortRef::parse(from)?),
        _ => {
            return Err(Error::new(
                "an input leads to inputs inside (-> node.port [node.port ...]) and an output \
                 comes from one output inside (<- node.port)",
            ))
        }
    }
    let (name, flow) = match w {
        // No dots in port names: `node.port` splits at the last dot.
        [_, name, flow, ..] if is_name(name) && !name.contains('.') => (*name, *flow),
        _ => {
            return Err(Error::new(
                "expected: in|out <name> <stream|value|event> [type] [key=value ...]",
            ))
        }
    };
    let flow = match flow {
        "stream" => Flow::Stream,
        "value" => Flow::Value,
        "event" => Flow::Event,
        other => {
            return Err(Error::new(format!(
                "unknown flow '{other}' (expected stream, value or event)"
            )))
        }
    };
    // The word after the flow is the type unless it is a key=value.
    let (ty, keys) = match w.get(3) {
        Some(word) if !word.contains('=') => (Some(*word), &w[4..]),
        _ => (None, &w[3..]),
    };
    let ty = match ty.or(flow.default_type()) {
        Some(ty) if flow.carries(ty) => ty,
        Some(ty) => {
            return Err(Error::new(format!(
                "port '{name}': {} {} port cannot have type '{ty}' (expected {}{})",
                if flow == Flow::Event { "an" } else { "a" },
                flow.name(),
                flow.types().join(" or "),
                if flow == Flow::Value {
                    ", or a name of your own with a dot in it"
                } else {
                    ""
                }
            )))
        }
        None => {
            return Err(Error::new(format!(
                "port '{name}': an event port names its type ({})",
                flow.types().join(" or ")
            )))
        }
    };
    let mut p = PortSpec {
        name: name.to_string(),
        flow,
        ty: ty.to_string(),
        default: match ty {
            "colour" => Const::Colour([0.0, 0.0, 0.0, 1.0]),
            "text" => Const::Text(String::new()),
            "number" | "audio" | "note" | "trigger" => Const::Number(0.0),
            _ => Const::Nothing,
        },
        min: f32::NEG_INFINITY,
        max: f32::INFINITY,
        unit: String::new(),
        choices: Vec::new(),
        offset: false,
        own: false,
        step: None,
        fail: match flow {
            Flow::Value => Fail::Hold,
            Flow::Stream | Flow::Event => Fail::Zero,
        },
        inner,
        formats: default_formats(ty),
        follows: Vec::new(),
        shared: None,
        unless: String::new(),
    };
    if !p.inner.is_empty() {
        if keys.iter().any(|word| word.starts_with("fail=")) {
            return Err(Error::new(format!(
                "port '{name}': the nodes inside say what they do on failure"
            )));
        }
        let stated = keys.iter().any(|word| word.starts_with("default="));
        if w[0] == "in" && matches!(ty, "number" | "colour" | "text") && !stated {
            return Err(Error::new(format!(
                "port '{name}': an input that leads inside states its default (default=...), \
                 which the inputs it leads to are set to"
            )));
        }
    }
    // The formats a port takes or gives.
    let (said, keys): (Vec<&str>, Vec<&str>) = keys
        .iter()
        .copied()
        .partition(|word| word.starts_with("formats="));
    let keys = keys.as_slice();
    for word in said {
        let list = &word[8..];
        if !p.inner.is_empty() {
            return Err(Error::new(format!(
                "port '{name}': the ports inside say which formats they take"
            )));
        }
        if p.formats.is_empty() {
            return Err(Error::new(format!(
                "port '{name}': only audio (channel counts such as 1,2) and a picture (rgba8) have formats"
            )));
        }
        if let Some(inputs) = list.strip_prefix("as:") {
            if w[0] != "out" || !inputs.split(',').all(is_name) {
                return Err(Error::new(format!(
                    "port '{name}': formats=as:<input> is for an output that has the format of one of the kind's inputs, or the widest of several (as:<input>,<input>)"
                )));
            }
            p.follows = inputs.split(',').map(ToString::to_string).collect();
            continue;
        }
        p.formats.clear();
        for format in list.split(',') {
            let count = format.parse::<u8>().ok();
            let format = match (ty, format) {
                ("audio", "mono") => "1".to_string(),
                ("audio", "stereo") => "2".to_string(),
                ("audio", other) => match count.filter(|c| (1..=MAX_CHANNELS).contains(c)) {
                    Some(count) => count.to_string(),
                    None => {
                        return Err(Error::new(format!(
                            "port '{name}': '{other}' is not a channel count (1 to {MAX_CHANNELS}, mono or stereo)"
                        )))
                    }
                },
                (_, "rgba8") => format.to_string(),
                (_, other) => {
                    return Err(Error::new(format!(
                        "port '{name}': unknown picture format '{other}' (there is rgba8)"
                    )))
                }
            };
            if p.formats.contains(&format) {
                return Err(Error::new(format!(
                    "port '{name}': format '{format}' is listed twice"
                )));
            }
            p.formats.push(format);
        }
    }
    // An input that follows a shared node may be of any flow.
    let (said, keys): (Vec<&str>, Vec<&str>) = keys
        .iter()
        .copied()
        .partition(|word| word.starts_with("from="));
    let keys = keys.as_slice();
    for word in said {
        let source = &word[5..];
        let split = source.rsplit_once('.');
        match split {
            Some((kind, out))
                if w[0] == "in"
                    && p.inner.is_empty()
                    && p.shared.is_none()
                    && is_name(kind)
                    && kind.contains('.')
                    && is_name(out) =>
            {
                p.shared = Some((kind.to_string(), out.to_string()));
            }
            _ => {
                return Err(Error::new(format!(
                    "port '{name}': from=<kind>.<output> is said once, on an input of a kind that is not made of a patch, such as from=ctl.transport.beat"
                )))
            }
        }
    }
    let (said, keys): (Vec<&str>, Vec<&str>) = keys
        .iter()
        .copied()
        .partition(|word| word.starts_with("unless="));
    let keys = keys.as_slice();
    for word in said {
        let input = &word[7..];
        if p.shared.is_none() || !p.unless.is_empty() || !is_name(input) || input == name {
            return Err(Error::new(format!(
                "port '{name}': unless=<input> is said once, beside from=, and names another input of the kind"
            )));
        }
        p.unless = input.to_string();
    }
    // What an output does on failure may be said for any flow but events,
    // whose lists start every block empty.
    let (fails, keys): (Vec<&str>, Vec<&str>) = keys
        .iter()
        .copied()
        .partition(|word| word.starts_with("fail="));
    let keys = keys.as_slice();
    for word in fails {
        p.fail = match (flow, &word[5..]) {
            (Flow::Stream | Flow::Value, "zero") => Fail::Zero,
            (Flow::Value, "hold") => Fail::Hold,
            (Flow::Stream, "bypass") => Fail::Bypass,
            (_, other) => {
                return Err(Error::new(format!(
                    "port '{name}': {} {} port cannot have fail={other} (a stream takes zero or bypass, a value zero or hold)",
                    if flow == Flow::Event { "an" } else { "a" },
                    flow.name()
                )))
            }
        };
    }
    for word in keys {
        let (k, v) = key_value(word)
            .ok_or_else(|| Error::new(format!("expected key=value, found '{word}'")))?;
        let num =
            || number(v).ok_or_else(|| Error::new(format!("'{k}' needs a number, found '{v}'")));
        let numeric = |k: &str| match ty {
            "number" => Ok(()),
            _ => Err(Error::new(format!(
                "port '{name}': only a number has a {k}"
            ))),
        };
        match k {
            "default" => {
                let value =
                    Const::parse(v).map_err(|e| Error::new(format!("'default': {}", e.msg)))?;
                if let Const::Blob { .. } = value {
                    return Err(Error::new(format!(
                        "port '{name}': a kind's default cannot name stored bytes: a patch sets them"
                    )));
                }
                if value.type_name() != ty {
                    return Err(Error::new(format!(
                        "port '{name}': the default {value} is a {} and the port carries {ty}",
                        value.type_name()
                    )));
                }
                p.default = value;
            }
            "min" => {
                numeric("min")?;
                p.min = num()?
            }
            "max" => {
                numeric("max")?;
                p.max = num()?
            }
            "unit" => {
                numeric("unit")?;
                p.unit = v.to_string()
            }
            "choices" => {
                let list: Vec<&str> = v.split(',').collect();
                let twice = |(i, word): (usize, &&str)| list[..i].contains(word);
                if !matches!(ty, "number" | "text")
                    || list.len() < 2
                    || !list.iter().copied().all(is_name)
                    || list.iter().enumerate().any(twice)
                {
                    return Err(Error::new(format!(
                        "port '{name}': choices=<word>,<word> gives a number or a text two or more different words of letters, digits, '_', '-' and '.', such as choices=up,down"
                    )));
                }
                p.choices = list.iter().map(ToString::to_string).collect();
            }
            "step" => {
                numeric("step")?;
                let step = num()?;
                if step <= 0.0 {
                    return Err(Error::new(format!("port '{name}': a step is above 0")));
                }
                p.step = Some(step);
            }
            "as" => {
                numeric("as")?;
                match (w[0], v) {
                    ("out", "offset") => p.offset = true,
                    ("in", "own") => p.own = true,
                    _ => {
                        return Err(Error::new(format!(
                            "port '{name}': an output says as=offset, and an input as=own"
                        )))
                    }
                }
            }
            other => {
                return Err(Error::new(format!(
                "unknown key '{other}' (expected default, min, max, unit, choices, step, as, formats, fail or from)"
            )))
            }
        }
    }
    if flow != Flow::Value && !keys.is_empty() {
        return Err(Error::new(format!(
            "{} {} port takes no default, range or unit",
            if flow == Flow::Event { "an" } else { "a" },
            flow.name()
        )));
    }
    if p.min > p.max {
        return Err(Error::new(format!("port '{name}': min is above max")));
    }
    if p.default.number().is_some_and(|d| d < p.min || d > p.max) {
        return Err(Error::new(format!(
            "port '{name}': default is outside min..max"
        )));
    }
    if ty == "number" && !p.choices.is_empty() {
        // Said in the manifest and not worked out: the engine holds a number
        // to its range, and `choices` changes nothing in how a kind runs.
        let last = p.choices.len() - 1;
        if w[0] == "in" && (p.min, p.max) != (0.0, last as f32) {
            return Err(Error::new(format!(
                "port '{name}': its {} choices are the numbers from 0, so it needs min=0 max={last}",
                last + 1
            )));
        }
        if p.step.is_some() {
            return Err(Error::new(format!(
                "port '{name}': a number that chooses takes no step"
            )));
        }
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(line: &str) -> String {
        let text = format!("kind t.x\nin a value {line}");
        parse_kind(&text).map_or_else(|e| e[0].msg.clone(), |_| "ok".to_string())
    }

    #[test]
    fn a_port_says_what_it_chooses_among_and_how_it_counts() {
        assert_eq!(said("min=0 max=1 choices=off,on"), "ok");
        assert_eq!(said("text default=\"box\" choices=box,ellipse"), "ok");
        assert_eq!(said("default=4 min=1 max=64 step=1"), "ok");
        assert!(said("choices=off,on").contains("needs min=0 max=1"));
        assert!(said("min=0 max=3 choices=up,down").contains("needs min=0 max=1"));
        assert!(said("min=0 max=1 choices=on,on").contains("different words"));
        assert!(said("min=0 max=0 choices=on").contains("two or more"));
        assert!(said("colour choices=red,blue").contains("a number or a text"));
        assert!(said("min=0 max=1 choices=off,on step=1").contains("takes no step"));
        assert!(said("step=0").contains("above 0"));
        assert!(said("text step=1").contains("only a number"));
    }

    #[test]
    fn words_for_people_are_no_part_of_a_kinds_version() {
        let before = "# a kind\nkind t.x\nworker python3 step=1\nin  a value default=0 min=0 max=1\nin b value text default=\"x step=1 y\" # step=1\nout c value\n";
        let after = before
            .replace("max=1\n", "max=1   choices=off,on\n")
            .replace("y\" #", "y\" choices=x,y #")
            .replace("out c value", "out c value step=1");
        assert_ne!(before, after);
        assert_eq!(as_it_runs(&after), before);
        assert!(matches!(as_it_runs(before), Cow::Borrowed(text) if text == before));
        // Anything the engine goes by still counts.
        assert_ne!(as_it_runs(&after.replace("max=1", "max=2")), before);
    }
}
