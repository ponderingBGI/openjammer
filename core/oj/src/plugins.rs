//! Plugins as kinds: CLAP, VST3 and AU plugins found on this computer, run by
//! a host process beside the engine. Which formats a computer hosts is the
//! host program's to say (`oj-plughost formats`): CLAP always, VST3 (and AU on
//! macOS) when it was built with JUCE. Past the scan the formats do not
//! differ: a VST3 is a kind `vst3.<maker>.<name>` as a CLAP is
//! `clap.<its id>`, with the same ports, state, editor and failures.
//!
//! A scan (`oj plugins scan`) looks for plugin files in the standard folders,
//! starts `oj-plughost probe <file>` for each one, so that a file that crashes
//! on loading takes only its probe down, and writes a kind for every plugin it
//! finds into the index: a folder per kind with the `kind.oj` that the rest of
//! `oj` reads like any other manifest, and a file `plugin` that says where the
//! plugin is. A plugin's audio is a stream port, its notes an event port, its
//! saved state the `bytes` input `state`, and each parameter a value input
//! with the plugin's own name, range and default.
//!
//! A patch that uses a plugin keeps a copy of its manifest beside it, in
//! `song.oj.plugins`, without the place of the file. On a computer that lacks
//! the plugin the node is a stub made from that copy: it compiles, keeps its
//! wires, values and state, lets the sound through (an effect) or is silent
//! (an instrument), and says what is missing.
//!
//! While a patch runs, [`Hosts`] keeps one `oj-plughost serve` process per
//! plugin file, and gives every node a region of shared memory
//! ([`oj_wire::Region`]) for its audio and events. A block is posted and
//! waited for: offline (a render) until it is done, live (a served patch)
//! until a deadline, after which the last of its sound covers for that block,
//! which is counted as late. A host that ends or hangs stops its nodes, never the
//! engine: they say "stopped" and do what their outputs do on failure until
//! they are restarted.

use crate::cover::Cover;
use crate::plughome::Lasting;
use oj_core::{abi::silence, Blob, Slot, Step};
use oj_wire::{first, kind as wire, Event as WireEvent, Region, Shape};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The plugin formats a kind can stand for, by the slug that starts its id.
pub const FORMATS: [&str; 3] = ["clap", "vst3", "au"];

/// The most parameters of one plugin that become ports.
pub const MAX_PARAMS: usize = 128;

/// The name of the file beside a kind's manifest that makes it a plugin.
pub const PLUGIN_FILE: &str = "plugin";

/// The file beside a plugin kind's manifest that lists every parameter the
/// plugin has, as its probe said, so that a patch can choose its ports.
pub const PARAMS_FILE: &str = "params";

/// The file in a patch's copy of a plugin kind that lists the parameters it
/// chose as ports, by index, one a line, in the order of the ports.
pub const PORTS_FILE: &str = "ports";

/// Set to run plugin hosts unconfined in the open trust mode, for a plugin
/// that needs files outside its folder and its home (a sample library, a
/// licence). The cautious mode does not hear it.
pub const UNCONFINED: &str = "OJ_PLUGINS_UNCONFINED";

/// How long a probe of one file may take.
const PROBE_PATIENCE: Duration = Duration::from_secs(20);

// A state the host sends is kept as a blob.
const _: () = assert!(oj_wire::MAX_STATE == oj_core::abi::MAX_BLOB);

/// How long opening a plugin, or giving or taking its state, may take.
const OPEN_PATIENCE: Duration = Duration::from_secs(30);

/// How long one block may be in a plugin's host before the plugin is taken
/// to hang, unless `OJ_PLUGIN_STALL_MS` says otherwise. The host beats from
/// a thread of its own, so a plugin stuck in a block does not stop the beat:
/// this is what sees it. Generous, as a plugin may load what it needs on
/// its first block, or wait on its editor.
const STALL: Duration = Duration::from_secs(10);

/// A number of milliseconds an environment variable gives, when it is one
/// a duration can be: positive and finite. `inf` or `1e300` is not.
fn millis_from_env(name: &str) -> Option<Duration> {
    let ms = std::env::var(name).ok()?.parse::<f64>().ok()?;
    match ms > 0.0 {
        true => Duration::try_from_secs_f64(ms / 1000.0).ok(),
        false => None,
    }
}

/// A plugin a kind stands for.
#[derive(Debug, Clone, PartialEq)]
pub struct Plugin {
    /// The plugin's format: `clap`, `vst3` or `au` ([`FORMATS`]).
    pub format: String,
    /// Its own id, such as `org.openjammer.test.gain`, or for a VST3 or an
    /// AU its maker and name, `surge-synth-team.surge-xt`.
    pub id: String,
    /// Its name, for people.
    pub name: String,
    /// Who made it.
    pub vendor: String,
    /// The file it is in on this computer: `None` when the kind is only the
    /// copy a patch keeps, and the plugin is missing here.
    pub file: Option<PathBuf>,
    /// Channels of audio it takes and gives on all its ports, and on its
    /// main ones, which are the kind's `audio` ports.
    pub ins: u32,
    /// See [`Plugin::ins`].
    pub outs: u32,
    /// See [`Plugin::ins`].
    pub main_in: u32,
    /// See [`Plugin::ins`].
    pub main_out: u32,
    /// Whether it takes notes, on the kind's `notes` port.
    pub notes: bool,
    /// Whether notes come out of it, on the kind's `notes` output.
    pub gives_notes: bool,
    /// Whether it is an instrument: silent, not let through, when stopped.
    pub instrument: bool,
    /// What the plugin says it is, in CLAP's words (`audio-effect`,
    /// `reverb`, `synthesizer`, ...), for a browser to sort it by. A VST3's
    /// or an AU's categories are put in the same words by its host.
    pub features: Vec<String>,
    /// For each parameter port, in the manifest's order, its name and the
    /// parameter's index in the plugin's list.
    pub params: Vec<(String, u32)>,
    /// The parameters that could be ports and are not, with the name they
    /// are reached by in the `more` input and their index.
    pub others: Vec<(String, u32)>,
}

impl Plugin {
    /// "Name (Vendor)", as a person knows it.
    pub fn title(&self) -> String {
        match self.vendor.is_empty() {
            true => self.name.clone(),
            false => format!("{} ({})", self.name, self.vendor),
        }
    }

    /// The text of the file `plugin`. A kept copy leaves out the file.
    fn text(&self, with_file: bool) -> String {
        let mut text = format!(
            "format {}\nid {}\nname {}\nvendor {}\nchannels {} {} {} {}\nnotes {}\ninstrument {}\n",
            self.format,
            self.id,
            self.name,
            self.vendor,
            self.ins,
            self.outs,
            self.main_in,
            self.main_out,
            u8::from(self.notes),
            u8::from(self.instrument)
        );
        if !self.features.is_empty() {
            text.push_str(&format!("features {}\n", self.features.join(" ")));
        }
        if self.gives_notes {
            text.push_str("gives-notes 1\n");
        }
        if let (true, Some(file)) = (with_file, &self.file) {
            text.push_str(&format!("file {}\n", file.display()));
        }
        for (port, index) in &self.params {
            text.push_str(&format!("param {port} {index}\n"));
        }
        for (name, index) in &self.others {
            text.push_str(&format!("other {name} {index}\n"));
        }
        text
    }

    fn parse(text: &str) -> Result<Plugin, String> {
        let mut plugin = Plugin {
            format: String::new(),
            id: String::new(),
            name: String::new(),
            vendor: String::new(),
            file: None,
            ins: 0,
            outs: 0,
            main_in: 0,
            main_out: 0,
            notes: false,
            gives_notes: false,
            instrument: false,
            features: Vec::new(),
            params: Vec::new(),
            others: Vec::new(),
        };
        for line in text.lines() {
            let (key, rest) = line.split_once(' ').unwrap_or((line, ""));
            let number = |word: Option<&str>| -> Result<u32, String> {
                word.and_then(|w| w.parse().ok())
                    .ok_or_else(|| format!("{PLUGIN_FILE}: a bad line '{line}'"))
            };
            match key {
                "format" => plugin.format = rest.to_string(),
                "id" => plugin.id = rest.to_string(),
                "name" => plugin.name = rest.to_string(),
                "vendor" => plugin.vendor = rest.to_string(),
                "file" => plugin.file = Some(PathBuf::from(rest)),
                "notes" => plugin.notes = rest == "1",
                "gives-notes" => plugin.gives_notes = rest == "1",
                "instrument" => plugin.instrument = rest == "1",
                "features" => plugin.features = feature_words(rest),
                "channels" => {
                    let mut w = rest.split(' ');
                    plugin.ins = number(w.next())?;
                    plugin.outs = number(w.next())?;
                    plugin.main_in = number(w.next())?.min(plugin.ins);
                    plugin.main_out = number(w.next())?.min(plugin.outs);
                }
                "param" | "other" => {
                    let (port, index) = rest.split_once(' ').unwrap_or((rest, ""));
                    let entry = (port.to_string(), number(Some(index))?);
                    match key {
                        "param" => plugin.params.push(entry),
                        _ => plugin.others.push(entry),
                    }
                }
                "" => {}
                _ => {}
            }
        }
        if !FORMATS.contains(&plugin.format.as_str()) || plugin.id.is_empty() {
            return Err(format!(
                "{PLUGIN_FILE}: not a plugin of a format this oj knows ({})",
                FORMATS.join(", ")
            ));
        }
        let most = oj_wire::MAX_CHANNELS;
        if plugin.ins > most || plugin.outs > most {
            return Err(format!("{PLUGIN_FILE}: more than {most} channels"));
        }
        Ok(plugin)
    }
}

/// Where the kinds of the plugins found on this computer are kept: the
/// folder in `OJ_PLUGINS`, or `~/.cache/openjammer/plugins`.
pub fn index_dir() -> Option<PathBuf> {
    match std::env::var_os("OJ_PLUGINS") {
        Some(dir) if dir.is_empty() => None,
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            let home = std::env::var_os("HOME")?;
            Some(Path::new(&home).join(".cache/openjammer/plugins"))
        }
    }
}

/// Where a patch keeps the manifests of the plugins it uses: beside it, with
/// `.plugins` added.
pub fn kept_dir(patch: &Path) -> PathBuf {
    let mut name = patch.as_os_str().to_owned();
    name.push(".plugins");
    PathBuf::from(name)
}

/// Read a plugin kind's folder: its manifest and its `plugin` file.
pub fn read_kind(dir: &Path) -> Result<(oj_core::KindSpec, String, Plugin), String> {
    let manifest =
        std::fs::read_to_string(dir.join("kind.oj")).map_err(|e| format!("kind.oj: {e}"))?;
    let mut spec = oj_core::parse_kind(&manifest).map_err(|errors| {
        let lines: Vec<String> = errors.iter().map(|e| format!("kind.oj: {e}")).collect();
        lines.join("; ")
    })?;
    spec.beside = true;
    let text = std::fs::read_to_string(dir.join(PLUGIN_FILE))
        .map_err(|e| format!("{PLUGIN_FILE}: {e}"))?;
    let mut plugin = Plugin::parse(&text)?;
    // A kind made by a scan before plugin files said their features has
    // them in what the probe said, kept beside it.
    if plugin.features.is_empty() {
        let probed = std::fs::read_to_string(dir.join(PARAMS_FILE)).unwrap_or_default();
        let line = probed.lines().find(|l| l.starts_with("plugin\t"));
        if let Some(features) = line.and_then(|l| l.split('\t').nth(10)) {
            plugin.features = feature_words(features);
        }
    }
    let folder = dir.file_name().map(|n| n.to_string_lossy().into_owned());
    if folder.as_deref() != Some(spec.id.as_str()) {
        return Err(format!(
            "the folder must be named after its kind, '{}'",
            spec.id
        ));
    }
    // As for any kind in a folder: only the kinds oj runs itself say it.
    if spec.host {
        return Err("kind.oj: only the kinds oj runs itself say 'host'; a plugin does not".into());
    }
    // The ports the engine fills must be the ones the manifest says.
    let named = |name: &str| spec.ins.iter().any(|p| p.name == name);
    if !named("state") || plugin.params.iter().any(|(port, _)| !named(port)) {
        return Err("kind.oj does not match the plugin file beside it".to_string());
    }
    Ok((spec, manifest, plugin))
}

/// The features of a plugin, from the words a probe or a plugin file says.
fn feature_words(text: &str) -> Vec<String> {
    text.split_whitespace().map(String::from).collect()
}

/// The kind id of a plugin: its format, a dot, and its own id with anything
/// a kind id cannot hold made a dash. It does not depend on where the file is.
pub fn kind_id(format: &str, id: &str) -> String {
    let clean: String = id
        .chars()
        .map(
            |c| match c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                true => c,
                false => '-',
            },
        )
        .collect();
    format!("{format}.{}", clean.trim_matches('.'))
}

/// A parameter's name made into a port name: small letters, digits and
/// underscores.
fn port_name(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        match c.is_ascii_alphanumeric() {
            true => out.push(c.to_ascii_lowercase()),
            false if !out.ends_with('_') => out.push('_'),
            false => {}
        }
    }
    out.trim_matches('_').to_string()
}

/// One plugin as a probe described it.
struct Probed {
    plugin: Plugin,
    /// The probe's lines about it, as they came: kept beside its kind as
    /// [`PARAMS_FILE`].
    source: String,
    features: String,
    /// Index, CLAP id, flags, min, max, default, unit and name.
    params: Vec<(u32, u32, f64, f64, f64, String, String)>,
}

/// The inputs by which a plugin follows the song: the port, the output of the
/// patch's transport it reads, and what the port takes. A tempo of 0 is that
/// of a patch that keeps no time.
const SONG: [(&str, &str, &str); 7] = [
    ("song_playing", "playing", "default=0 min=0 max=1"),
    ("song_position", "position", "default=0 unit=beats"),
    ("song_bpm", "bpm", "default=0 min=0 max=999 unit=BPM"),
    ("song_bar", "bar_number", "default=1"),
    ("song_bar_start", "bar_start", "default=0 unit=beats"),
    ("song_per_bar", "per_bar", "default=4 min=1 max=64"),
    ("song_unit", "unit", "default=4 min=1 max=64"),
];

/// What the hands on a keyboard do beside its keys, for a plugin that is
/// played: the port, what it takes, and the MIDI message that says it.
const HANDS: [(&str, &str, Hand); 3] = [
    ("pedal", "default=0 min=0 max=1", Hand::Controller(64)),
    ("bend", "default=0 min=-1 max=1", Hand::Bend),
    ("wheel", "default=0 min=0 max=1", Hand::Controller(1)),
];

/// A message of a MIDI channel that is no note.
#[derive(Debug, Clone, Copy)]
enum Hand {
    Controller(u8),
    Bend,
}

impl Hand {
    /// The two data bytes that say `value`, the second one eight bits up.
    fn says(self, value: f32) -> u16 {
        let value = if value.is_finite() { value } else { 0.0 };
        match self {
            Hand::Controller(number) => {
                (value.clamp(0.0, 1.0) * 127.0).round() as u16 * 256 + u16::from(number)
            }
            Hand::Bend => {
                // The middle is 8192 of 16383: up has one step less than down.
                let steps = if value < 0.0 { 8192.0 } else { 8191.0 };
                let bend = (8192.0 + value.clamp(-1.0, 1.0) * steps).round() as u16;
                (bend & 0x7f) | (bend >> 7) << 8
            }
        }
    }

    /// The status byte of its message on a channel.
    fn status(self, channel: u32) -> u32 {
        channel
            | match self {
                Hand::Controller(_) => 0xb0,
                Hand::Bend => 0xe0,
            }
    }
}

/// What a plugin nobody touched yet has heard of [`HANDS`]: all at rest.
fn at_rest() -> [u16; HANDS.len()] {
    HANDS.map(|(.., hand)| hand.says(0.0))
}

/// CLAP flags of parameters that are not ports: hidden and read only. The
/// host gives a VST3's or an AU's parameters the same bits.
const HIDDEN: u32 = 1 << 2;
const READ_ONLY: u32 = 1 << 3;

fn parse_probe(text: &str, file: &Path) -> Result<Vec<Probed>, String> {
    let mut found: Vec<Probed> = Vec::new();
    let mut ended = false;
    for line in text.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        let bad = || format!("the probe said something it should not: '{line}'");
        let num = |s: &str| s.parse::<u32>().map_err(|_| bad());
        match f.as_slice() {
            ["plugin", id, name, vendor, instrument, main_in, main_out, ins, outs, notes, features, rest @ ..] =>
            {
                // A host from before it said the format hosted CLAP only.
                let (format, gives) = match rest {
                    [] => ("clap", "0"),
                    [format] if FORMATS.contains(format) => (*format, "0"),
                    [format, gives] if FORMATS.contains(format) => (*format, *gives),
                    _ => return Err(bad()),
                };
                let features_said = feature_words(features);
                let changes_notes = features_said.iter().any(|f| f == "note-effect");
                let gives_notes = num(gives)? > 0;
                // One that makes notes and has no sound of its own is no
                // instrument, whatever it says.
                let instrument =
                    *instrument == "1" && !(gives_notes && (changes_notes || num(main_out)? == 0));
                // The sound ports of what makes notes only are there for
                // hosts that know no such plugin.
                let sounds = |channels: u32| match gives_notes && changes_notes {
                    true => 0,
                    false => channels.min(oj_core::MAX_CHANNELS as u32),
                };
                found.push(Probed {
                    plugin: Plugin {
                        format: format.to_string(),
                        id: id.to_string(),
                        name: name.to_string(),
                        vendor: vendor.to_string(),
                        file: Some(file.to_path_buf()),
                        ins: num(ins)?.min(oj_wire::MAX_CHANNELS),
                        outs: num(outs)?.min(oj_wire::MAX_CHANNELS),
                        main_in: sounds(num(main_in)?.min(num(ins)?)),
                        main_out: sounds(num(main_out)?.min(num(outs)?)),
                        notes: num(notes)? > 0,
                        gives_notes,
                        instrument,
                        features: features_said,
                        params: Vec::new(),
                        others: Vec::new(),
                    },
                    source: format!("{line}\n"),
                    features: features.to_string(),
                    params: Vec::new(),
                });
            }
            ["param", index, id, flags, min, max, default, unit, name] => {
                let last = found.last_mut().ok_or_else(bad)?;
                last.source.push_str(line);
                last.source.push('\n');
                let float = |s: &str| s.parse::<f64>().map_err(|_| bad());
                // A parameter that is hidden or read only is no port: it is
                // marked by an id no plugin uses.
                let id = match num(flags)? & (HIDDEN | READ_ONLY) {
                    0 => num(id)?,
                    _ => u32::MAX,
                };
                last.params.push((
                    num(index)?,
                    id,
                    float(min)?,
                    float(max)?,
                    float(default)?,
                    unit.to_string(),
                    name.to_string(),
                ));
            }
            ["end"] => ended = true,
            ["failed", why] => return Err(why.to_string()),
            _ => return Err(bad()),
        }
    }
    match ended {
        true => Ok(found),
        false => Err("the probe ended before it said everything".to_string()),
    }
}

/// The manifest of a probed plugin, and the plugin with its parameter ports:
/// the parameters `chosen`, by index and in that order, or the first
/// [`MAX_PARAMS`] when none are. A parameter that is hidden, read only or
/// without a range is never a port. One that could be a port and is not is
/// reached by its name in the `more` input, which a kind has only when
/// there is such a parameter.
fn manifest(probed: &Probed, chosen: Option<&[u32]>) -> (String, Plugin) {
    let mut plugin = probed.plugin.clone();
    let id = kind_id(&plugin.format, &plugin.id);
    let mut text = format!(
        "# {} by {}: a {} plugin ({}).\nkind {id}\n",
        plugin.name,
        if plugin.vendor.is_empty() {
            "an unknown maker"
        } else {
            &plugin.vendor
        },
        plugin.format.to_uppercase(),
        probed.features
    );
    let portable: Vec<_> = probed
        .params
        .iter()
        .filter(|(_, id, min, max, ..)| {
            let (min, max) = (*min as f32, *max as f32);
            *id != u32::MAX && min.is_finite() && max.is_finite() && min < max
        })
        .collect();
    let ports: Vec<_> = match chosen {
        Some(chosen) => chosen
            .iter()
            .filter_map(|i| portable.iter().find(|p| p.0 == *i))
            .take(MAX_PARAMS)
            .collect(),
        None => portable.iter().take(MAX_PARAMS).collect(),
    };
    let more = portable.len() > ports.len();
    let mut taken: HashSet<String> = ["audio", "notes", "state", "ramp", "more"]
        .into_iter()
        .chain(SONG.map(|(port, ..)| port))
        .chain(
            HANDS
                .map(|(port, ..)| port)
                .into_iter()
                .filter(|_| plugin.notes),
        )
        .map(String::from)
        .collect();
    // The number each name was last given: those below it are taken, and a
    // plugin can have thousands of parameters of one name.
    let mut last: HashMap<String, u32> = HashMap::new();
    if plugin.main_in > 0 {
        text.push_str(&format!("in  audio stream formats={}\n", plugin.main_in));
    }
    if plugin.notes {
        text.push_str("in  notes event note\n");
    }
    text.push_str("in  state value bytes\n");
    text.push_str("in  ramp value default=0 min=0 max=1\n");
    if more {
        text.push_str("in  more value text\n");
    }
    for (port, output, says) in SONG {
        text.push_str(&format!(
            "in  {port} value {says} from=ctl.transport.{output}\n"
        ));
    }
    if plugin.notes {
        for (port, says, _) in HANDS {
            text.push_str(&format!("in  {port} value {says}\n"));
        }
    }
    let mut name_of = |index: u32, name: &str| {
        let mut port = port_name(name);
        if port.is_empty() {
            port = format!("p{index}");
        }
        // Ports are named by constants that ignore case, so two must differ
        // beyond it; the names above are already small letters.
        if taken.contains(&port) {
            let base = port.clone();
            let n = last.entry(base.clone()).or_insert(1);
            while taken.contains(&port) {
                *n += 1;
                port = format!("{base}_{n}");
            }
        }
        taken.insert(port.clone());
        port
    };
    // Every parameter that could be a port is named first, in the plugin's
    // order, so that which are ports changes no name.
    let names: HashMap<u32, String> = portable
        .iter()
        .map(|(index, .., name)| (*index, name_of(*index, name)))
        .collect();
    let mut params = Vec::new();
    for (index, _, min, max, default, unit, _) in &ports {
        let (min, max) = (*min as f32, *max as f32);
        let port = names[index].clone();
        let default = (*default as f32).clamp(min, max);
        let unit: String = unit.chars().filter(|c| c.is_ascii_graphic()).collect();
        let unit = match unit.is_empty() {
            true => String::new(),
            false => format!(" unit={unit}"),
        };
        text.push_str(&format!(
            "in  {port} value default={default} min={min} max={max}{unit}\n"
        ));
        params.push((port, *index));
    }
    let mut others = Vec::new();
    for (index, ..) in &portable {
        if !params.iter().any(|(_, i)| i == index) {
            others.push((names[index].clone(), *index));
        }
    }
    if plugin.main_out > 0 {
        let fail = match plugin.instrument || plugin.main_in == 0 {
            true => "zero",
            false => "bypass",
        };
        text.push_str(&format!(
            "out audio stream formats={} fail={fail}\n",
            plugin.main_out
        ));
    }
    if plugin.gives_notes {
        text.push_str("out notes event note\n");
    }
    plugin.params = params;
    plugin.others = others;
    (text, plugin)
}

/// A plugin kind with the ports a patch chose: from the parameters in
/// `params` (a [`PARAMS_FILE`]) and the indices in `ports` (a
/// [`PORTS_FILE`]), for the plugin in `file`.
pub fn choose(
    params: &str,
    ports: &str,
    file: Option<PathBuf>,
) -> Result<(String, Plugin), String> {
    let chosen: Vec<u32> = ports
        .lines()
        .filter_map(|l| l.split('#').next()?.trim().parse().ok())
        .collect();
    let probed = parse_probe(&format!("{params}end\n"), Path::new(""))?;
    let probed = probed
        .first()
        .ok_or("the parameters of the plugin are not known")?;
    let (manifest, mut plugin) = manifest(probed, Some(&chosen));
    plugin.file = file;
    Ok((manifest, plugin))
}

/// Make a parameter of a plugin kind a port in a patch, after those it has:
/// the patch's copy of the kind remembers the choice. Returns the port's
/// name. A parameter that is a port already is left where it is. When the
/// kind has [`MAX_PARAMS`] ports, the port `spare` (one the patch does not
/// use) makes room.
pub fn expose(
    patch: &Path,
    kind: &str,
    plugin: &Plugin,
    index: u32,
    spare: Option<&str>,
) -> Result<String, String> {
    if let Some((port, _)) = plugin.params.iter().find(|(_, i)| *i == index) {
        return Ok(port.clone());
    }
    if !plugin.others.iter().any(|(_, i)| *i == index) {
        return Err(format!(
            "{} has no parameter {index} that can be a port",
            plugin.title()
        ));
    }
    let mut chosen: Vec<u32> = plugin
        .params
        .iter()
        .filter(|(port, _)| plugin.params.len() < MAX_PARAMS || Some(port.as_str()) != spare)
        .map(|(_, i)| *i)
        .collect();
    if chosen.len() >= MAX_PARAMS {
        return Err(format!(
            "{} has {MAX_PARAMS} ports already, the most a kind has, and the patch uses them all",
            plugin.title()
        ));
    }
    chosen.push(index);
    write_ports(patch, kind, &chosen)?;
    let params = read_params(patch, kind)?;
    let ports: String = chosen.iter().map(|i| format!("{i}\n")).collect();
    let (_, plugin) = choose(&params, &ports, None)?;
    plugin
        .params
        .iter()
        .find(|(_, i)| *i == index)
        .map(|(port, _)| port.clone())
        .ok_or_else(|| "the port was not made".to_string())
}

/// Make a parameter port of a plugin kind in a patch a parameter reached
/// by name again.
pub fn hide(patch: &Path, kind: &str, plugin: &Plugin, port: &str) -> Result<(), String> {
    if !plugin.params.iter().any(|(p, _)| p == port) {
        return Err(format!("{} has no parameter port '{port}'", plugin.title()));
    }
    let chosen: Vec<u32> = plugin
        .params
        .iter()
        .filter(|(p, _)| p != port)
        .map(|(_, i)| *i)
        .collect();
    write_ports(patch, kind, &chosen)
}

/// The parameters of a plugin kind, from the patch's copy or the index.
fn read_params(patch: &Path, kind: &str) -> Result<String, String> {
    let kept = kept_dir(patch).join(kind).join(PARAMS_FILE);
    let indexed = index_dir().map(|d| d.join(kind).join(PARAMS_FILE));
    std::fs::read_to_string(&kept)
        .or_else(|e| indexed.map_or(Err(e), std::fs::read_to_string))
        .map_err(|_| format!("the parameters of {kind} are not known: run `oj plugins scan`"))
}

fn write_ports(patch: &Path, kind: &str, chosen: &[u32]) -> Result<(), String> {
    let dir = kept_dir(patch).join(kind);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    // The parameters go with the choice, so that it holds where the plugin
    // is missing: those the indices are of, the installed plugin's when it
    // is in the index, as `chosen_kind` reads them.
    let indexed =
        index_dir().and_then(|d| std::fs::read_to_string(d.join(kind).join(PARAMS_FILE)).ok());
    let params = match indexed {
        Some(params) => params,
        None => read_params(patch, kind)?,
    };
    std::fs::write(dir.join(PARAMS_FILE), params).map_err(|e| format!("{}: {e}", dir.display()))?;
    let text: String =
        std::iter::once("# The parameters this patch has as ports, by index.\n".to_string())
            .chain(chosen.iter().map(|i| format!("{i}\n")))
            .collect();
    std::fs::write(dir.join(PORTS_FILE), text).map_err(|e| format!("{}: {e}", dir.display()))
}

/// The kind a patch makes of a plugin kind by choosing its ports: looks
/// for a [`PORTS_FILE`] for `kind` in `roots`, and the parameters beside
/// it or beside the kind in another root. `None` when nothing was chosen.
pub fn chosen_kind(
    roots: &[PathBuf],
    kind: &str,
    file: Option<PathBuf>,
) -> Option<Result<(oj_core::KindSpec, String, Plugin), String>> {
    let (ports, saved) = roots.iter().find_map(|root| {
        let dir = root.join(kind);
        let ports = std::fs::read_to_string(dir.join(PORTS_FILE)).ok()?;
        Some((ports, std::fs::read_to_string(dir.join(PARAMS_FILE)).ok()))
    })?;
    let params = roots
        .iter()
        .find_map(|root| std::fs::read_to_string(root.join(kind).join(PARAMS_FILE)).ok());
    let Some(params) = params else {
        return Some(Err(format!(
            "{kind}: the patch chose its ports, and the plugin's parameters are not known: run `oj plugins scan`"
        )));
    };
    // The choice is by index into the parameters saved beside it; the
    // plugin installed may have them in another order. Each is found again
    // by its CLAP id, and one that is gone is said, not taken for another.
    let ports = match saved.filter(|saved| *saved != params) {
        None => ports,
        Some(saved) => match by_id(kind, &ports, &saved, &params) {
            Ok(ports) => ports,
            Err(why) => return Some(Err(why)),
        },
    };
    Some(
        choose(&params, &ports, file).and_then(|(manifest, plugin)| {
            let spec = oj_core::parse_kind(&manifest).map_err(|errors| {
                let lines: Vec<String> = errors.iter().map(|e| format!("kind.oj: {e}")).collect();
                lines.join("; ")
            })?;
            Ok((spec, manifest, plugin))
        }),
    )
}

/// A [`PORTS_FILE`] that names parameters by their index in `saved`, made
/// to name the same parameters, by their CLAP id, in `installed`.
fn by_id(kind: &str, ports: &str, saved: &str, installed: &str) -> Result<String, String> {
    // Index and CLAP id of each parameter a probe listed.
    let ids = |text: &str| -> Vec<(u32, u32)> {
        text.lines()
            .filter_map(|line| {
                let mut words = line.split('\t');
                if words.next() != Some("param") {
                    return None;
                }
                Some((words.next()?.parse().ok()?, words.next()?.parse().ok()?))
            })
            .collect()
    };
    let (saved, installed) = (ids(saved), ids(installed));
    let mut text = String::from("# The parameters this patch has as ports, by index.\n");
    for line in ports.lines().map(str::trim) {
        let Ok(index) = line.parse::<u32>() else {
            continue;
        };
        let id = saved.iter().find(|(i, _)| *i == index).map(|(_, id)| *id);
        let now = id.and_then(|id| installed.iter().find(|(_, i)| *i == id));
        let Some((now, _)) = now else {
            return Err(format!(
                "{kind}: the patch has parameter {index} of the plugin as a port, and the plugin installed here has no such parameter: `hide` it, or install the plugin the patch was made with"
            ));
        };
        text.push_str(&format!("{now}\n"));
    }
    Ok(text)
}

/// The SHA-256 of a plugin's file, as `sha256sum` gives it, or of a
/// bundle's files and their names. Kept for as long as the file's size and
/// time do not change, so that a patch that is edited does not read a large
/// plugin again.
pub fn file_hash(file: &Path) -> Result<[u8; 32], String> {
    type Seen = HashMap<PathBuf, (String, [u8; 32])>;
    static SEEN: std::sync::OnceLock<std::sync::Mutex<Seen>> = std::sync::OnceLock::new();
    let seen = SEEN.get_or_init(Default::default);
    let now = stamp(file);
    if let Some((was, hash)) = seen.lock().unwrap_or_else(|e| e.into_inner()).get(file)
        && *was == now
    {
        return Ok(*hash);
    }
    let cannot = |e: std::io::Error| format!("{}: {e}", file.display());
    let mut hash = crate::hash::Sha256::default();
    if file.is_dir() {
        crate::kinds::hash_folder(file, &mut hash)?;
    } else {
        let mut read = std::fs::File::open(file).map_err(cannot)?;
        let mut buffer = vec![0u8; 1 << 16];
        loop {
            match read.read(&mut buffer).map_err(cannot)? {
                0 => break,
                n => {
                    hash.update(&buffer[..n]);
                }
            }
        }
    }
    let hash = hash.finish();
    seen.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(file.to_path_buf(), (now, hash));
    Ok(hash)
}

/// The line of the grants file that allows a plugin file to run in the
/// cautious trust mode: `allow-plugin <SHA-256 of the file> <kind>`.
fn grant_line(kind: &str, hash: &[u8; 32]) -> String {
    format!("allow-plugin {} {kind}", crate::hash::hex(hash))
}

/// Whether the person allowed this exact plugin file to run in the
/// cautious trust mode. A changed file is another one and is not allowed.
pub fn granted(file: &Path) -> Result<bool, String> {
    let hash = crate::hash::hex(&file_hash(file)?);
    let text = std::fs::read_to_string(crate::kinds::grants_file()).unwrap_or_default();
    Ok(text.lines().any(|line| {
        let mut words = line.split_whitespace();
        words.next() == Some("allow-plugin") && words.next() == Some(hash.as_str())
    }))
}

/// Allow this exact plugin file to run in the cautious trust mode, writing
/// the line into the grants file. Returns the file's hash.
pub fn grant(kind: &str, file: &Path) -> Result<String, String> {
    let hash = file_hash(file)?;
    if !granted(file)? {
        crate::kinds::add_grant(&grant_line(kind, &hash))?;
    }
    Ok(crate::hash::hex(&hash))
}

/// The folders a scan looks in: those in `CLAP_PATH` and `VST3_PATH`, then
/// the standard ones of each format. A scan looks only for the files of the
/// formats its host hosts, so a folder of another format costs a listing.
/// `OJ_CLAP_DIRS`, when set, names the only folders a scan looks in, as
/// `--dir` does for `oj plugins scan`: a served patch scans no others.
pub fn standard_dirs() -> Vec<PathBuf> {
    if let Some(only) = std::env::var_os("OJ_CLAP_DIRS") {
        return std::env::split_paths(&only).collect();
    }
    let mut dirs = Vec::new();
    for list in ["CLAP_PATH", "VST3_PATH"] {
        if let Some(list) = std::env::var_os(list) {
            dirs.extend(std::env::split_paths(&list));
        }
    }
    for format in FORMATS {
        let own = own_dir(format);
        if cfg!(target_os = "macos") {
            dirs.extend(own);
            dirs.push(Path::new("/Library/Audio/Plug-Ins").join(mac_folder(format)));
        } else if format == "au" {
            continue;
        } else if cfg!(windows) {
            if let Some(common) = std::env::var_os("COMMONPROGRAMFILES") {
                dirs.push(Path::new(&common).join(format.to_uppercase()));
            }
            dirs.extend(own);
        } else {
            dirs.extend(own);
            dirs.push(Path::new("/usr/lib").join(format));
            dirs.push(Path::new("/usr/local/lib").join(format));
        }
    }
    dirs
}

/// What macOS calls the folder of a format's plugins.
fn mac_folder(format: &str) -> String {
    match format {
        "au" => "Components".to_string(),
        _ => format.to_uppercase(),
    }
}

/// The folder of the person's own plugins of a format, which needs no
/// administrator: `None` when this system has none.
fn own_dir(format: &str) -> Option<PathBuf> {
    let home = || std::env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        Some(
            home()?
                .join("Library/Audio/Plug-Ins")
                .join(mac_folder(format)),
        )
    } else if format == "au" {
        None
    } else if cfg!(windows) {
        let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
        Some(local.join("Programs/Common").join(format.to_uppercase()))
    } else {
        Some(home()?.join(format!(".{format}")))
    }
}

/// Where a plugin of a format is installed: the first folder of
/// `OJ_CLAP_DIRS` when it is set, since a scan then looks nowhere else, or
/// the person's own ([`own_dir`]).
pub(crate) fn install_dir(format: &str) -> Option<PathBuf> {
    match std::env::var_os("OJ_CLAP_DIRS") {
        Some(only) => std::env::split_paths(&only).next(),
        None => own_dir(format),
    }
}

/// The file name ending of a plugin of `format`: `.clap`, `.vst3`, or on
/// macOS `.component` for an AU. A VST3 and an AU, and a CLAP on macOS, are
/// bundles: folders, which a scan does not look into.
fn ending(format: &str) -> Option<&'static str> {
    match format {
        "clap" => Some("clap"),
        "vst3" => Some("vst3"),
        "au" if cfg!(target_os = "macos") => Some("component"),
        _ => None,
    }
}

/// Whether a file's name ends as a plugin of `format` does.
pub(crate) fn is_of(file: &Path, format: &str) -> bool {
    let has = file.extension().zip(ending(format));
    has.is_some_and(|(has, ending)| has.eq_ignore_ascii_case(ending))
}

/// Whether this is a plugin of `format` as this system has them: a CLAP is
/// a bundle on macOS alone, so elsewhere a folder of that name holds one.
fn is_plugin(file: &Path, format: &str) -> bool {
    is_of(file, format) && (format != "clap" || cfg!(target_os = "macos") || !file.is_dir())
}

/// The formats the host program hosts, as it says (`oj-plughost formats`).
/// A host from before it could say hosts CLAP only; so is one that cannot be
/// asked, whose probe then says why it cannot run.
pub fn host_formats(host: &Path) -> Vec<String> {
    let clap = || vec!["clap".to_string()];
    let Ok(said) = Command::new(host)
        .arg("formats")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return clap();
    };
    if !said.status.success() {
        return clap();
    }
    let text = String::from_utf8_lossy(&said.stdout);
    text.split_whitespace()
        .filter(|f| FORMATS.contains(f))
        .map(String::from)
        .collect()
}

/// Plugin files under `dir` of the formats in `formats`: a file or a bundle
/// with the format's ending ([`ending`]).
fn candidates(
    dir: &Path,
    formats: &[String],
    depth: usize,
    out: &mut Vec<PathBuf>,
    unread: &mut Vec<String>,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        // A standard folder that is not there is normal.
        Err(e) if depth == 0 && e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => return unread.push(format!("{}: {e}", dir.display())),
    };
    let mut paths: Vec<PathBuf> = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => paths.push(entry.path()),
            Err(e) => unread.push(format!("{}: {e}", dir.display())),
        }
    }
    paths.sort();
    for path in paths {
        // One being installed is found once it is whole.
        let staged = path.file_name().map(|n| n.to_string_lossy().into_owned());
        if staged.is_some_and(|name| name.starts_with(crate::install::STAGE)) {
            continue;
        }
        if formats.iter().any(|f| is_plugin(&path, f)) {
            out.push(path.canonicalize().unwrap_or(path));
        } else if path.is_dir() && depth < 4 {
            candidates(&path, formats, depth + 1, out, unread);
        }
    }
}

/// The plugin files a scan of `dirs` would load, by format, of those the host
/// hosts. None is loaded: it says what is there by its name alone.
pub fn files(dirs: &[PathBuf], host: &Path) -> Vec<(String, PathBuf)> {
    let formats = host_formats(host);
    let mut files = Vec::new();
    for dir in dirs {
        candidates(dir, &formats, 0, &mut files, &mut Vec::new());
    }
    let mut seen = std::collections::BTreeSet::new();
    files.retain(|file| seen.insert(file.clone()));
    let format = |file: &Path| formats.iter().find(|f| is_of(file, f)).cloned();
    files
        .into_iter()
        .filter_map(|file| Some((format(&file)?, file)))
        .collect()
}

/// How plugins are read. A part of every stamp: count it up when a probe
/// finds more or other things in the same file, and all are read once more.
const PROBE: u64 = 7;

/// What a file is now, to see without loading it that it has not changed.
/// A bundle (a VST3, an AU, a CLAP on macOS) is a folder whose own time
/// does not change when a file inside it is replaced: its stamp is the sum
/// of the sizes of everything in it and a hash of each entry's path in it,
/// size and time, so that any entry that changes changes it, not only the
/// latest.
fn stamp(file: &Path) -> String {
    fn walk(path: &Path, inner: &Path, depth: usize, entries: &mut Vec<(String, u64, u128)>) {
        let Ok(meta) = std::fs::symlink_metadata(path) else {
            return;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        let size = if meta.is_dir() { 0 } else { meta.len() };
        entries.push((inner.to_string_lossy().into_owned(), size, modified));
        if meta.is_dir() && depth < 8 {
            for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
                walk(
                    &entry.path(),
                    &inner.join(entry.file_name()),
                    depth + 1,
                    entries,
                );
            }
        }
    }
    if !file.exists() {
        return "gone".to_string();
    }
    let mut entries = Vec::new();
    walk(file, Path::new(""), 0, &mut entries);
    entries.sort();
    // FNV-1a: the stamp is kept in the plugin list, so its hash must be the
    // same in every build.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325 ^ PROBE;
    let mut size: u64 = 0;
    for (inner, bytes, modified) in &entries {
        size += bytes;
        for byte in inner
            .as_bytes()
            .iter()
            .chain(&[0])
            .chain(&bytes.to_le_bytes())
            .chain(&modified.to_le_bytes())
        {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{size}-{hash:016x}")
}

/// The program that hosts plugins: `OJ_PLUGHOST`, or `oj-plughost` beside
/// this program.
pub fn host_program() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("OJ_PLUGHOST") {
        return Ok(PathBuf::from(path));
    }
    let me = std::env::current_exe().map_err(|e| format!("cannot find oj itself: {e}"))?;
    let name = format!("oj-plughost{}", std::env::consts::EXE_SUFFIX);
    let beside = me.with_file_name(&name);
    match beside.is_file() {
        true => Ok(beside),
        false => Err(format!(
            "the plugin host {} is not there: build it with `cargo build -p oj-plughost`, or name it in OJ_PLUGHOST",
            beside.display()
        )),
    }
}

/// What a scan did.
#[derive(Debug, Default)]
pub struct Scanned {
    /// Every kind found, with its plugin.
    pub kinds: Vec<(String, Plugin)>,
    /// Files whose probe failed, with why. They are not probed again until
    /// they change.
    pub quarantined: Vec<(PathBuf, String)>,
    /// How many files were probed now, and how many were known already.
    pub probed: usize,
    /// See [`Scanned::probed`].
    pub known: usize,
    /// Folders that could not be read, with why. When there are any, the
    /// index keeps the kinds the scan did not find: it cannot tell a
    /// plugin that is gone from one it could not see.
    pub unread: Vec<String>,
}

/// One line of the index's list of files: its stamp, and its kinds or why
/// it failed.
struct Seen {
    stamp: String,
    kinds: Vec<String>,
    /// The plugins the file holds that an earlier file won.
    others: Vec<String>,
    failed: Option<String>,
}

impl Seen {
    /// The line that says so, for `file`.
    fn line(&self, file: &Path) -> String {
        let (stamp, file) = (&self.stamp, file.display());
        match &self.failed {
            Some(why) => format!("failed\t{stamp}\t{file}\t{why}\n"),
            None => format!(
                "ok\t{stamp}\t{file}\t{}\t{}\n",
                self.kinds.join(" "),
                self.others.join(" ")
            ),
        }
    }
}

fn read_seen(index: &Path) -> BTreeMap<PathBuf, Seen> {
    let text = std::fs::read_to_string(index.join("files")).unwrap_or_default();
    let mut seen = BTreeMap::new();
    for line in text.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        let words = |list: &str| -> Vec<String> {
            list.split(' ')
                .filter(|k| !k.is_empty())
                .map(String::from)
                .collect()
        };
        match f.as_slice() {
            ["ok", stamp, file, kinds, others @ ..] => drop(seen.insert(
                PathBuf::from(file),
                Seen {
                    stamp: stamp.to_string(),
                    kinds: words(kinds),
                    others: others.first().map(|o| words(o)).unwrap_or_default(),
                    failed: None,
                },
            )),
            ["failed", stamp, file, why] => drop(seen.insert(
                PathBuf::from(file),
                Seen {
                    stamp: stamp.to_string(),
                    kinds: Vec::new(),
                    others: Vec::new(),
                    failed: Some(why.to_string()),
                },
            )),
            _ => {}
        }
    }
    seen
}

/// The command that runs the plugin host `program` for the plugin `file`.
/// Where the system allows it, the host is confined as a worker is: it
/// reads the system, the plugin's folder and its own, writes only `dir` and
/// the plugin's home (see [`crate::plughome`]), and opens no socket but a
/// local one. The home is in `homes` and lasts, and may be one the host only
/// looks into; without `homes` it is in `dir`. With `must`, a host that cannot be confined is not started.
/// Arguments for the host follow.
fn host_command(
    program: &Path,
    file: &Path,
    dir: &Path,
    homes: Option<Lasting>,
    must: bool,
) -> Result<Command, String> {
    let unconfined = std::env::var_os(UNCONFINED).is_some() && !must;
    let helper =
        crate::kinds::Library::helper().filter(|_| cfg!(target_os = "linux") && !unconfined);
    if helper.is_none() && must {
        return Err(format!(
            "the plugin host cannot be confined on this system, and the trust mode or {} asks that it be",
            crate::confine::REQUIRE
        ));
    }
    let Some(oj) = helper else {
        let mut run = Command::new(program);
        // Not confined, whatever this process was told.
        run.env("TMPDIR", dir).env("OJ_CONFINED", "no");
        return Ok(run);
    };
    let mut run = Command::new(oj);
    // The plugin's folder: a bundle, or the folder of its file.
    let folder = match file.is_dir() {
        true => file.to_path_buf(),
        false => file.parent().unwrap_or(file).to_path_buf(),
    };
    run.arg(crate::worker::WORKER_WORD)
        .arg(dir)
        .arg(&folder)
        .arg("no-net")
        .arg(if must { "must" } else { "may" });
    if let Some(own) = program.parent() {
        run.arg("--read").arg(own);
    }
    // An editor reaches the display through its socket, which needs no
    // file right, and with its cookie, which does. It is looked for in the
    // home folder, so the host, which has another, is told where it is.
    let cookie = std::env::var_os("XAUTHORITY")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".Xauthority")));
    if let Some(cookie) = cookie.filter(|c| c.is_file()) {
        run.arg("--read").arg(&cookie).env("XAUTHORITY", cookie);
    }
    crate::plughome::give(&mut run, file, dir, homes);
    run.arg("--").arg(program).env("TMPDIR", dir);
    Ok(run)
}

/// Remove the folders of plugin hosts whose engine is gone: an engine that
/// was killed could not remove its own. Only where `/proc` says which
/// processes there are.
fn sweep(base: &Path) {
    if !Path::new("/proc/self").exists() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(pid) = name
            .strip_prefix("oj-plughost-")
            .and_then(|rest| rest.split('-').next())
        else {
            continue;
        };
        if pid.parse::<u32>().is_ok() && !Path::new("/proc").join(pid).exists() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Whether the trust mode, or the person, asks that native code run only
/// confined.
fn must_confine() -> Result<bool, String> {
    Ok(crate::trust::mode()? != crate::trust::Mode::Open
        || std::env::var_os(crate::confine::REQUIRE).is_some())
}

/// Why a probe did not say what a file holds.
enum Unprobed {
    /// The plugin failed: the file is left out until it changes.
    Plugin(String),
    /// The host could not be started or confined: nothing is known of the
    /// file, and the scan stops.
    Host(String),
}

/// How long the output of a probe that has ended is waited for. A helper
/// the plugin started may hold it open after the probe is gone.
const PROBE_DRAIN: Duration = Duration::from_secs(2);

/// Probe one file in a process of its own, for at most [`PROBE_PATIENCE`].
/// Its home goes with it: looking at a file leaves nothing behind.
fn probe(host: &Path, file: &Path) -> Result<Vec<Probed>, Unprobed> {
    let text = ask_file(host, file, "probe", None)?;
    parse_probe(&text, file).map_err(Unprobed::Plugin)
}

/// What the host says of a file, asked with `word`, in a process of its own
/// that is confined as the plugin's host will be, since it loads the plugin;
/// but what lies in a home that lasts it can only read, since nobody has
/// played the plugin, or allowed it, by scanning it.
fn ask_file(
    host: &Path,
    file: &Path,
    word: &str,
    homes: Option<&Path>,
) -> Result<String, Unprobed> {
    static ASKED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    // Sounds are read while the next scan probes.
    let dir = std::env::temp_dir().join(format!(
        "oj-probe-{}-{}",
        std::process::id(),
        ASKED.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).map_err(|e| Unprobed::Host(format!("{}: {e}", dir.display())))?;
    let said = ask_file_in(host, file, word, homes, &dir);
    let _ = std::fs::remove_dir_all(&dir);
    said
}

/// Maximum concurrent out-of-process plugin probes / preset reads.
fn probe_workers(jobs: usize) -> usize {
    if jobs <= 1 {
        return 1;
    }
    std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(1, 8)
        .min(jobs)
}

fn ask_file_in(
    host: &Path,
    file: &Path,
    word: &str,
    homes: Option<&Path>,
    dir: &Path,
) -> Result<String, Unprobed> {
    let must = must_confine().map_err(Unprobed::Host)?;
    let homes = homes.map(|homes| Lasting { homes, looks: true });
    let mut child = host_command(host, file, dir, homes, must)
        .map_err(Unprobed::Host)?
        .arg(word)
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Unprobed::Host(format!("cannot start {}: {e}", host.display())))?;
    let out = child.stdout.take().expect("piped");
    // Lines as they come, so that what the probe said is read even when
    // something else keeps its output open.
    let (lines, said) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { return };
            if lines.send(line).is_err() {
                return;
            }
        }
    });
    let began = Instant::now();
    let mut poll = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if began.elapsed() > PROBE_PATIENCE => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Unprobed::Plugin(format!(
                    "it took longer than {} s to load",
                    PROBE_PATIENCE.as_secs()
                )));
            }
            Ok(None) => {
                std::thread::sleep(poll);
                poll = (poll * 2).min(Duration::from_millis(10));
            }
            Err(e) => return Err(Unprobed::Host(e.to_string())),
        }
    };
    // Up to its last line, or until the output closes, for a moment at most.
    let exited = Instant::now();
    let mut text = String::new();
    loop {
        let left = PROBE_DRAIN.saturating_sub(exited.elapsed());
        match said.recv_timeout(left) {
            Ok(line) => {
                let last = line == "end" || line.starts_with("failed\t");
                text.push_str(&line);
                text.push('\n');
                if last {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    // The helper that confines the host did not start it: nothing is
    // known of the plugin.
    let refused = format!("{}\t", crate::confine::WORKER_REFUSED);
    if let Some(why) = text.lines().find_map(|l| l.strip_prefix(refused.as_str())) {
        return Err(Unprobed::Host(why.to_string()));
    }
    if !status.success() {
        // A probe that failed says why; one that crashed says nothing.
        let said = text.lines().find_map(|l| l.strip_prefix("failed\t"));
        return Err(Unprobed::Plugin(match said {
            Some(why) => why.to_string(),
            None => format!("it crashed while loading ({})", ended(&status)),
        }));
    }
    Ok(text)
}

/// A sound a plugin says it has.
#[derive(Debug, Clone, PartialEq)]
pub struct Sound {
    /// The kind that plays it.
    pub kind: String,
    /// Its file, as its plugin sees it in its home; empty when it is in the
    /// plugin itself.
    pub file: String,
    /// Which of those in one place it is, where there are more.
    pub key: String,
    /// Its name.
    pub name: String,
    /// What it is and who made it, as the plugin says it.
    pub words: String,
}

/// The file in the index with every sound the CLAPs in it say they have, and
/// the files of those that can say nothing of it, by their stamps.
const SOUNDS_FILE: &str = "sounds";

/// Read the sounds of the CLAPs a scan found, and keep them in the index: all
/// of them anew, since a person saves and gets sounds without their plugin
/// changing. A plugin sees its own home for it, where its sounds are; one that
/// has nothing there yet is given none that stays.
pub fn read_sounds(index: &Path, host: &Path, kinds: &[(String, Plugin)]) -> std::io::Result<()> {
    // The next scan may read them while this still does, and knows better.
    static NEWEST: Mutex<u64> = Mutex::new(0);
    let newest = || NEWEST.lock().unwrap_or_else(|e| e.into_inner());
    let mine = {
        let mut newest = newest();
        *newest += 1;
        *newest
    };
    let homes = crate::plughome::homes_dir();
    let known = std::fs::read_to_string(index.join(SOUNDS_FILE)).unwrap_or_default();
    let silent: HashSet<&str> = known.lines().filter(|l| l.starts_with("none\t")).collect();
    let valid_kinds: HashSet<(&str, &Path)> = kinds
        .iter()
        .filter_map(|(known, p)| Some((known.as_str(), p.file.as_deref()?)))
        .collect();
    let files: Vec<&Path> = kinds
        .iter()
        .filter(|(_, p)| p.format == "clap")
        .filter_map(|(_, p)| p.file.as_deref())
        .collect::<std::collections::BTreeSet<&Path>>()
        .into_iter()
        .collect();

    let entries: Vec<(&Path, String, bool)> = files
        .iter()
        .map(|&file| {
            let none = format!("none\t{}\t{}", stamp(file), file.display());
            let is_silent = silent.contains(none.as_str());
            (file, none, is_silent)
        })
        .collect();

    let to_query: Vec<usize> = entries
        .iter()
        .enumerate()
        .filter_map(|(i, &(_, _, is_silent))| (!is_silent).then_some(i))
        .collect();
    let mut texts: Vec<String> = entries
        .iter()
        .map(|&(_, _, is_silent)| {
            if is_silent {
                "none".to_string()
            } else {
                String::new()
            }
        })
        .collect();

    let workers = probe_workers(to_query.len());
    if workers <= 1 {
        for &idx in &to_query {
            let file = entries[idx].0;
            let own = |h: &&Path| crate::plughome::has_things(h, file);
            texts[idx] =
                ask_file(host, file, "sounds", homes.as_deref().filter(own)).unwrap_or_default();
        }
    } else {
        let cursor = std::sync::atomic::AtomicUsize::new(0);
        let results: Mutex<Vec<(usize, String)>> = Mutex::new(Vec::with_capacity(to_query.len()));
        std::thread::scope(|s| {
            for _ in 0..workers {
                s.spawn(|| loop {
                    let pos = cursor.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(&idx) = to_query.get(pos) else {
                        break;
                    };
                    let file = entries[idx].0;
                    let own = |h: &&Path| crate::plughome::has_things(h, file);
                    let text = ask_file(host, file, "sounds", homes.as_deref().filter(own))
                        .unwrap_or_default();
                    results
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .push((idx, text));
                });
            }
        });
        for (idx, text) in results.into_inner().unwrap_or_else(|e| e.into_inner()) {
            texts[idx] = text;
        }
    }

    let mut kept = String::new();
    let mut exists_cache: HashMap<&str, bool> = HashMap::new();
    for ((file, none, _), text) in entries.iter().zip(&texts) {
        for line in text.lines() {
            if line == "none" {
                kept.push_str(none);
                kept.push('\n');
            }
            let said = line
                .strip_prefix("sound\t")
                .and_then(|l| l.split_once('\t'));
            let Some((id, rest)) = said else { continue };
            // One the plugin made in a home that is gone again.
            let at = rest.split('\t').next().unwrap_or_default();
            if !at.is_empty()
                && !*exists_cache
                    .entry(at)
                    .or_insert_with(|| Path::new(at).exists())
            {
                continue;
            }
            // A file speaks for the plugins in it, and for no other's.
            let kind = kind_id("clap", id);
            if valid_kinds.contains(&(kind.as_str(), *file)) {
                kept.push_str(&kind);
                kept.push('\t');
                kept.push_str(rest);
                kept.push('\n');
            }
        }
    }
    let newest = newest();
    match *newest == mine {
        true => std::fs::write(index.join(SOUNDS_FILE), kept),
        false => Ok(()),
    }
}

/// The sounds kept in an index.
pub fn sounds(index: &Path) -> Vec<Sound> {
    let text = std::fs::read_to_string(index.join(SOUNDS_FILE)).unwrap_or_default();
    let read = |line: &str| {
        let mut fields = line.split('\t').map(str::to_string);
        Some(Sound {
            kind: fields.next()?,
            file: fields.next()?,
            key: fields.next()?,
            name: fields.next()?,
            words: fields.next()?,
        })
    };
    text.lines().filter_map(read).collect()
}

/// Why a process ended, in words.
fn ended(status: &std::process::ExitStatus) -> String {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(status) {
        let name = match signal {
            6 => " (abort)",
            9 => " (killed)",
            11 => " (segmentation fault)",
            15 => " (terminated)",
            _ => "",
        };
        return format!("signal {signal}{name}");
    }
    match status.code() {
        Some(code) => format!("exit code {code}"),
        None => "no exit code".to_string(),
    }
}

/// Whether plugins may be loaded here at all, and there is a host to do it.
pub(crate) fn may_probe(host: &Path) -> Result<(), String> {
    // A probe loads the plugin's code, which Safe Mode holds back.
    if crate::native_code_held_back() {
        return Err(format!(
            "plugins are {}: a scan would load each one",
            crate::HELD_BACK_WHY
        ));
    }
    // A probe loads the plugin's code, which the locked mode never runs.
    if crate::trust::mode()? == crate::trust::Mode::Locked {
        return Err(
            "the trust mode is locked: plugins do not run, and a scan would load each one"
                .to_string(),
        );
    }
    // A host that is not there would fail every probe, and leave out every
    // file as if its plugin had failed.
    if !host.is_file() {
        return Err(format!(
            "cannot start the plugin host {}: there is no such file",
            host.display()
        ));
    }
    Ok(())
}

/// The kinds the plugins in a file, or in a folder named as one, make: each
/// file is loaded once, in a process of its own.
pub(crate) fn kinds_in(host: &Path, file: &Path, format: &str) -> Result<Vec<String>, String> {
    let mut files = Vec::new();
    match is_plugin(file, format) {
        true => files.push(file.to_path_buf()),
        false => candidates(file, &[format.to_string()], 0, &mut files, &mut Vec::new()),
    }
    let mut kinds = Vec::new();
    for file in files {
        match probe(host, &file) {
            Ok(found) => kinds.extend(
                found
                    .iter()
                    .map(|p| kind_id(&p.plugin.format, &p.plugin.id)),
            ),
            Err(Unprobed::Plugin(why)) => {
                return Err(format!("it does not load on this computer\n{why}"))
            }
            Err(Unprobed::Host(why)) => return Err(why),
        }
    }
    match kinds.is_empty() {
        true => Err("there is no plugin in it".to_string()),
        false => Ok(kinds),
    }
}

/// Scan `dirs` for plugins and write what is found into the index `index`.
/// A file that did not change since it was last probed is not probed again,
/// and one that failed is not tried again until it changes.
pub fn scan(dirs: &[PathBuf], index: &Path, host: &Path) -> Result<Scanned, String> {
    scan_retrying(dirs, index, host, &FORMATS, &|_| false, None)
}

/// Files that somebody waits for: they are read before all others, and
/// `found` hears their kinds as soon as they are in the index.
pub struct First<'a> {
    /// The files. One the scan does not come by is passed over.
    pub files: &'a [PathBuf],
    /// Told, once, each file that loaded with the kinds it holds.
    pub found: &'a dyn Fn(Vec<(PathBuf, Vec<String>)>),
}

/// Write the kind a plugin makes into the index: its id.
fn write_kind(index: &Path, probed: &Probed) -> std::io::Result<(String, Plugin)> {
    let (text, plugin) = manifest(probed, None);
    let id = kind_id(&plugin.format, &plugin.id);
    let dir = index.join(&id);
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("kind.oj"), &text)?;
    std::fs::write(dir.join(PLUGIN_FILE), plugin.text(true))?;
    std::fs::write(dir.join(PARAMS_FILE), &probed.source)?;
    Ok((id, plugin))
}

/// [`scan`], probing again the files that were left out for which `retry`
/// is true, though they did not change: a person who fixed what made a
/// plugin fail (a library it needed, a licence) says to try it again. Only
/// plugins of the formats in `only` are looked for; what is known of the
/// others stays as it is. `first` is read before the others.
pub fn scan_retrying(
    dirs: &[PathBuf],
    index: &Path,
    host: &Path,
    only: &[&str],
    retry: &dyn Fn(&Path) -> bool,
    first: Option<First<'_>>,
) -> Result<Scanned, String> {
    may_probe(host)?;
    let cannot = |e: std::io::Error| format!("{}: {e}", index.display());
    std::fs::create_dir_all(index).map_err(cannot)?;
    let seen = read_seen(index);
    let mut formats = host_formats(host);
    formats.retain(|f| only.contains(&f.as_str()));
    let mut files = Vec::new();
    let mut scanned = Scanned::default();
    for dir in dirs {
        candidates(dir, &formats, 0, &mut files, &mut scanned.unread);
    }
    files.dedup();
    // Probed once: the scan takes these when it comes to the files, so which
    // of two files with one plugin wins does not depend on who was waited for.
    let mut ahead = BTreeMap::new();
    if let Some(first) = first {
        let mut read = Vec::new();
        for wanted in first.files {
            // As the scan names it, which goes through no link.
            let real = wanted.canonicalize().unwrap_or_default();
            let Some(file) = files.iter().find(|file| *file == wanted || **file == real) else {
                continue;
            };
            let known = seen.get(file).filter(|known| {
                let there = |kind: &String| index.join(kind).join(PLUGIN_FILE).is_file();
                known.stamp == stamp(file)
                    && known.failed.is_none()
                    && known.kinds.iter().chain(&known.others).all(there)
            });
            if let Some(known) = known {
                let kinds = [known.kinds.clone(), known.others.clone()].concat();
                read.push((wanted.clone(), kinds));
                continue;
            }
            let probed = probe(host, file);
            if let Ok(found) = &probed {
                let mut kinds = Vec::new();
                for probed in found {
                    let id = kind_id(&probed.plugin.format, &probed.plugin.id);
                    if !index.join(&id).join(PLUGIN_FILE).is_file() {
                        write_kind(index, probed).map_err(cannot)?;
                    }
                    kinds.push(id);
                }
                read.push((wanted.clone(), kinds));
            }
            ahead.insert(file.clone(), probed);
        }
        if !read.is_empty() {
            (first.found)(read);
        }
    }
    let mut list = String::new();
    let mut keep: HashSet<String> = HashSet::new();
    for (file, known) in &seen {
        let mut left_out = FORMATS.iter().filter(|f| !only.contains(f));
        if left_out.any(|f| is_of(file, f)) {
            list.push_str(&known.line(file));
            keep.extend(known.kinds.iter().cloned());
        }
    }

    // Compute file stamps once (parallelized when scanning large plugin libraries).
    let stamps: Vec<String> = {
        let stamp_workers = if files.len() >= 16 {
            probe_workers(files.len())
        } else {
            1
        };
        if stamp_workers <= 1 {
            files.iter().map(|f| stamp(f)).collect()
        } else {
            let cursor = std::sync::atomic::AtomicUsize::new(0);
            let out: Mutex<Vec<(usize, String)>> = Mutex::new(Vec::with_capacity(files.len()));
            std::thread::scope(|s| {
                for _ in 0..stamp_workers {
                    s.spawn(|| loop {
                        let idx = cursor.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(file) = files.get(idx) else {
                            break;
                        };
                        let value = stamp(file);
                        out.lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .push((idx, value));
                    });
                }
            });
            let mut ordered = vec![String::new(); files.len()];
            for (idx, value) in out.into_inner().unwrap_or_else(|e| e.into_inner()) {
                ordered[idx] = value;
            }
            ordered
        }
    };

    // Identify files that definitely require an out-of-process probe and run them in parallel
    // while preserving deterministic file-order conflict resolution below.
    let to_probe: Vec<usize> = files
        .iter()
        .enumerate()
        .filter_map(|(i, file)| {
            if ahead.contains_key(file) {
                return None;
            }
            let maybe_cached = seen.get(file).is_some_and(|known| {
                known.stamp == stamps[i]
                    && !(known.failed.is_some() && retry(file))
                    && known
                        .kinds
                        .iter()
                        .all(|k| index.join(k).join(PLUGIN_FILE).is_file())
            });
            (!maybe_cached).then_some(i)
        })
        .collect();

    type ProbedOutcome = Result<Vec<Probed>, Unprobed>;
    let mut probed_results: Vec<Option<ProbedOutcome>> = (0..files.len()).map(|_| None).collect();
    let workers = probe_workers(to_probe.len());
    if workers > 1 {
        let cursor = std::sync::atomic::AtomicUsize::new(0);
        let host_failed = std::sync::atomic::AtomicBool::new(false);
        let out: Mutex<Vec<(usize, ProbedOutcome)>> =
            Mutex::new(Vec::with_capacity(to_probe.len()));
        std::thread::scope(|s| {
            for _ in 0..workers {
                s.spawn(|| loop {
                    if host_failed.load(std::sync::atomic::Ordering::Acquire) {
                        break;
                    }
                    let pos = cursor.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(&idx) = to_probe.get(pos) else {
                        break;
                    };
                    let res = probe(host, &files[idx]);
                    if matches!(res, Err(Unprobed::Host(_))) {
                        host_failed.store(true, std::sync::atomic::Ordering::Release);
                    }
                    out.lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .push((idx, res));
                });
            }
        });
        for (idx, res) in out.into_inner().unwrap_or_else(|e| e.into_inner()) {
            probed_results[idx] = Some(res);
        }
    }

    for (i, file) in files.into_iter().enumerate() {
        let now = &stamps[i];
        let display = file.display().to_string().replace(['\t', '\n'], " ");
        if let Some(known) = seen.get(&file)
            && known.stamp == *now
            && !(known.failed.is_some() && retry(&file))
            && known.others.iter().all(|k| keep.contains(k))
            && known.kinds.iter().all(|k| !keep.contains(k))
        {
            // Read each cached kind at most once (avoiding double manifest parse per plugin).
            let cached: Option<Vec<(String, Plugin)>> = match &known.failed {
                Some(_) => Some(Vec::new()),
                None => {
                    let mut loaded = Vec::with_capacity(known.kinds.len());
                    let mut ok = true;
                    for kind in &known.kinds {
                        let dir = index.join(kind);
                        if !dir.join(PLUGIN_FILE).is_file() {
                            ok = false;
                            break;
                        }
                        match read_kind(&dir) {
                            Ok((_, _, plugin))
                                if plugin.file.as_deref() == Some(file.as_path()) =>
                            {
                                loaded.push((kind.clone(), plugin));
                            }
                            _ => {
                                ok = false;
                                break;
                            }
                        }
                    }
                    ok.then_some(loaded)
                }
            };
            if let Some(loaded) = cached {
                scanned.known += 1;
                list.push_str(&known.line(&file));
                match &known.failed {
                    Some(why) => scanned.quarantined.push((file.clone(), why.clone())),
                    None => {
                        for (kind, plugin) in loaded {
                            if keep.insert(kind.clone()) {
                                scanned.kinds.push((kind, plugin));
                            }
                        }
                    }
                }
                continue;
            }
        }
        scanned.probed += 1;
        let probed = ahead
            .remove(&file)
            .or_else(|| probed_results[i].take())
            .unwrap_or_else(|| probe(host, &file));
        match probed {
            Ok(found) => {
                let mut kinds = Vec::new();
                let mut others = Vec::new();
                for probed in &found {
                    let id = kind_id(&probed.plugin.format, &probed.plugin.id);
                    // The first file that holds a plugin id wins.
                    if keep.contains(&id) {
                        others.push(id);
                        continue;
                    }
                    let (id, plugin) = write_kind(index, probed).map_err(cannot)?;
                    keep.insert(id.clone());
                    kinds.push(id.clone());
                    scanned.kinds.push((id, plugin));
                }
                list.push_str(&format!(
                    "ok\t{now}\t{display}\t{}\t{}\n",
                    kinds.join(" "),
                    others.join(" ")
                ));
            }
            // Nothing is known of this file or any after it.
            Err(Unprobed::Host(why)) => return Err(format!("the plugin host: {why}")),
            Err(Unprobed::Plugin(why)) => {
                let why = why.replace(['\t', '\n'], " ");
                list.push_str(&format!("failed\t{now}\t{display}\t{why}\n"));
                scanned.quarantined.push((file.clone(), why));
            }
        }
    }
    // Kinds whose plugin is no longer found go, when every folder could be
    // read.
    let entries = match scanned.unread.is_empty() {
        true => std::fs::read_dir(index).ok(),
        false => None,
    };
    if let Some(entries) = entries {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_kind = entry.path().join(PLUGIN_FILE).is_file();
            if is_kind && !keep.contains(&name) {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
    std::fs::write(index.join("files"), list).map_err(cannot)?;
    scanned.kinds.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(scanned)
}

/// Keep beside a patch the manifests of the plugins it uses, inside the
/// kinds made of a patch too, so that it opens as stubs where they are
/// missing. A copy that is already the same is left alone. Returns the
/// kinds it wrote, and why any it could not write was not written.
pub fn keep(
    patch_path: &Path,
    patch: &oj_core::Patch,
    library: &crate::kinds::Library,
) -> (Vec<String>, Vec<String>) {
    let (mut wrote, mut failed) = (Vec::new(), Vec::new());
    let dir = kept_dir(patch_path);
    // Every kind the patch runs, through the kinds made of a patch.
    let mut used: Vec<&str> = Vec::new();
    let mut next: Vec<&str> = patch.nodes.iter().map(|n| n.kind.as_str()).collect();
    while let Some(id) = next.pop() {
        if used.contains(&id) {
            continue;
        }
        used.push(id);
        let inside = library.kinds.get(id).and_then(|f| f.spec.patch.as_ref());
        next.extend(
            inside
                .into_iter()
                .flat_map(|p| p.nodes.iter().map(|n| n.kind.as_str())),
        );
    }
    used.sort();
    // The workflows of the person's ComfyUI it uses are kept the same way.
    failed.extend(crate::comfy::keep(patch_path, library, &used));
    for id in used {
        let Some(found) = library.kinds.get(id) else {
            continue;
        };
        let Some(plugin) = &found.plugin else {
            continue;
        };
        if plugin.file.is_none() {
            continue;
        }
        let at = dir.join(id);
        let text = plugin.text(false);
        let same = std::fs::read_to_string(at.join("kind.oj")).ok().as_deref()
            == Some(found.manifest())
            && std::fs::read_to_string(at.join(PLUGIN_FILE)).ok() == Some(text.clone());
        if same {
            continue;
        }
        let written = std::fs::create_dir_all(&at)
            .and_then(|()| std::fs::write(at.join("kind.oj"), found.manifest()))
            .and_then(|()| std::fs::write(at.join(PLUGIN_FILE), &text));
        match written {
            Ok(()) => wrote.push(id.to_string()),
            Err(e) => failed.push(format!("{}: {e}", at.display())),
        }
    }
    (wrote, failed)
}

// ---------------------------------------------------------------------------
// Running plugins.
// ---------------------------------------------------------------------------

/// What came back from a host.
enum Answer {
    Line(Vec<String>),
    Bytes(Vec<u8>),
}

/// What a host was asked and has not answered yet, while the engine goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asked {
    /// To open this instance.
    Open(u32),
    /// To give this instance a state.
    Given(u32),
    /// The state of this instance.
    State(u32),
    /// Something whose answer says nothing the engine waits for.
    Told,
}

/// Why a host is taken to be gone that does not say so itself.
const SILENT: &str = "its plugin host stopped answering";

/// The hosts of plugins that a patch is about to need, started before the
/// sound is touched: starting a program takes milliseconds.
pub struct Ahead(HashMap<PathBuf, Process>);

/// Start a host for each of these plugin files. One that does not start is
/// left out: opening the plugin tries again, and says why.
pub fn start_ahead(files: impl IntoIterator<Item = PathBuf>) -> Ahead {
    let start = |file: PathBuf| {
        if crate::native_code_held_back() {
            return None;
        }
        let allowed = match crate::trust::mode().ok()? {
            crate::trust::Mode::Open => true,
            crate::trust::Mode::Cautious => granted(&file).ok()?,
            crate::trust::Mode::Locked => false,
        };
        if !allowed {
            return None;
        }
        let process = Process::start(&host_program().ok()?, &file, must_confine().ok()?).ok()?;
        Some((file, process))
    };
    Ahead(files.into_iter().filter_map(start).collect())
}

/// One `oj-plughost serve` process, for the plugins of one file.
struct Process {
    child: Child,
    /// What was asked without waiting, the oldest first: a host answers in
    /// the order it was asked.
    asked: VecDeque<Asked>,
    /// When it last answered.
    heard: Instant,
    /// The answers that came to it and nobody took yet, or why none will.
    came: Vec<(Asked, Result<Answer, String>)>,
    /// The folder of its regions, which it may write when it is confined,
    /// beside the plugin's home. It goes when the process does.
    dir: PathBuf,
    /// Shared multi-lane wake door for the host's bounded sharded worker pool.
    door: Option<oj_wire::Door>,
    /// What is said to the host goes through here to a thread that writes
    /// it: a state can be megabytes, and the sound does not wait until the
    /// host has read them.
    said: Option<Sender<Vec<u8>>>,
    answers: Receiver<Answer>,
    /// What the host says of its own accord, between answers: what a
    /// plugin's editor did.
    told: Receiver<Vec<String>>,
}

impl Process {
    /// Start a host for the plugin `file`. Where the system allows it, the
    /// host is confined as a worker is: it reads the system, the plugin's
    /// folder and its own, writes only its folder of regions and the
    /// plugin's home, which lasts, and opens no socket but a local one. With
    /// `must`, a host that cannot be confined is not started.
    fn start(program: &Path, file: &Path, must: bool) -> Result<Process, String> {
        static STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let shm = Path::new("/dev/shm");
        let base = match shm.is_dir() {
            true => shm.to_path_buf(),
            false => std::env::temp_dir(),
        };
        sweep(&base);
        let dir = base.join(format!(
            "oj-plughost-{}-{}",
            std::process::id(),
            STARTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let lanes = std::thread::available_parallelism()
            .map_or(4, |n| n.get())
            .clamp(1, oj_wire::MAX_DOOR_LANES);
        let door = oj_wire::Door::create(&dir.join("door"), lanes).ok();
        let homes = crate::plughome::homes_dir();
        let looks = false;
        let lasting = homes.as_deref().map(|homes| Lasting { homes, looks });
        let mut run = match host_command(program, file, &dir, lasting, must) {
            Ok(run) => run,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(e);
            }
        };
        // The app, when it started this engine: the window its plugins'
        // windows stay over is found by it.
        #[cfg(unix)]
        run.env(
            "OJ_APP_PID",
            std::os::unix::process::parent_id().to_string(),
        );
        let spawned = run
            .arg("serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(format!(
                    "cannot start the plugin host {}: {e}",
                    program.display()
                ));
            }
        };
        let mut stdin = child.stdin.take().expect("piped");
        let (said, to_say) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            // The pipe closes when nothing more will be said, or when the
            // host reads no more.
            for words in to_say {
                if stdin
                    .write_all(&words)
                    .and_then(|()| stdin.flush())
                    .is_err()
                {
                    return;
                }
            }
        });
        let stdout = child.stdout.take().expect("piped");
        let (tx, answers) = std::sync::mpsc::channel();
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => return,
                    Ok(_) => {}
                }
                let fields: Vec<String> = line
                    .trim_end_matches(['\n', '\r'])
                    .split('\t')
                    .map(String::from)
                    .collect();
                let answer = match fields.first().map(String::as_str) {
                    Some("state") => {
                        let len: usize = fields.get(2).and_then(|l| l.parse().ok()).unwrap_or(0);
                        if len > oj_wire::MAX_STATE {
                            return;
                        }
                        let mut bytes = vec![0u8; len + 1];
                        if reader.read_exact(&mut bytes).is_err() {
                            return;
                        }
                        bytes.pop();
                        Answer::Bytes(bytes)
                    }
                    Some(
                        "param" | "gesture" | "editor" | "value" | "changed" | "place" | "sound",
                    ) => {
                        if tell.send(fields).is_err() {
                            return;
                        }
                        continue;
                    }
                    _ => Answer::Line(fields),
                };
                if tx.send(answer).is_err() {
                    return;
                }
            }
        });
        Ok(Process {
            child,
            asked: VecDeque::new(),
            heard: Instant::now(),
            came: Vec::new(),
            dir,
            door,
            said: Some(said),
            answers,
            told,
        })
    }

    /// Say something to the host, and go on.
    fn say(&mut self, said: &[u8]) -> Result<(), String> {
        let say = self.said.as_ref().ok_or("the plugin host has ended")?;
        match say.send(said.to_vec()) {
            Ok(()) => Ok(()),
            Err(_) => Err(self.gone().unwrap_or_else(|| SILENT.to_string())),
        }
    }

    /// Ask something and go on: its answer is taken by [`Process::came`].
    fn ask_later(&mut self, said: &[u8], what: Asked) -> Result<(), String> {
        self.say(said)?;
        self.asked.push_back(what);
        Ok(())
    }

    /// Take the answers that have come to what was asked without waiting.
    fn hear(&mut self) {
        while !self.asked.is_empty() {
            match self.answers.try_recv() {
                Ok(answer) => self.take(answer),
                Err(TryRecvError::Empty) => return,
                // It is ending, and says why once it has.
                Err(TryRecvError::Disconnected) => {
                    let Some(why) = self.gone() else { return };
                    let asked = std::mem::take(&mut self.asked);
                    (self.came).extend(asked.into_iter().map(|what| (what, Err(why.clone()))));
                }
            }
        }
    }

    /// An answer to the oldest thing asked without waiting.
    fn take(&mut self, answer: Answer) {
        self.heard = Instant::now();
        match self.asked.pop_front() {
            None | Some(Asked::Told) => {}
            Some(what) => self.came.push((what, Ok(answer))),
        }
    }

    /// The answer to what was asked without waiting, once it is there.
    fn came(&mut self, what: Asked) -> Option<Result<Answer, String>> {
        self.hear();
        let at = self.came.iter().position(|(asked, _)| *asked == what)?;
        Some(self.came.remove(at).1)
    }

    /// End a host that is late with an answer: it may still come, and would
    /// be taken for the answer to another question. The next open starts
    /// another host.
    fn too_late(&mut self) -> String {
        self.end();
        let patience = OPEN_PATIENCE.as_secs();
        format!("the plugin host did not answer in {patience} s")
    }

    /// Say something and wait for the answer to it. What was asked before
    /// without waiting is answered first, and those answers are kept.
    fn ask(&mut self, said: &[u8]) -> Result<Answer, String> {
        self.say(said)?;
        // Each answer has its own time to come.
        let answer = loop {
            match self.answers.recv_timeout(OPEN_PATIENCE) {
                Ok(answer) if !self.asked.is_empty() => self.take(answer),
                other => break other,
            }
        };
        match answer {
            Ok(answer) => Ok(answer),
            Err(RecvTimeoutError::Timeout) => Err(self.too_late()),
            Err(RecvTimeoutError::Disconnected) => Err(self.why_gone()),
        }
    }

    /// Why the process is no longer there, waiting a moment for it to end.
    fn why_gone(&mut self) -> String {
        for _ in 0..50 {
            if let Ok(Some(status)) = self.child.try_wait() {
                return format!("its plugin host ended ({})", ended(&status));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        SILENT.to_string()
    }

    /// Whether it has ended, and why.
    fn gone(&mut self) -> Option<String> {
        match self.child.try_wait() {
            Ok(Some(status)) => Some(format!("its plugin host ended ({})", ended(&status))),
            Ok(None) => None,
            Err(e) => Some(format!("its plugin host cannot be looked at: {e}")),
        }
    }

    /// The file of an instance's region, until its host has mapped it.
    fn region(&self, instance: u32) -> PathBuf {
        self.dir.join(format!("region-{instance}"))
    }

    fn end(&mut self) {
        self.said = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Whether these are the same bytes. A state may be many megabytes: they are
/// compared only when they are not in the same place.
fn holds(had: &Option<Blob>, given: &Blob) -> bool {
    (had.as_ref()).is_some_and(|had| Blob::ptr_eq(had, given) || had[..] == given[..])
}

/// The patch gives a plugin its state anew. Returns whether the plugin is to
/// take it: not when it is empty, the same bytes read again, or what the
/// plugin gave itself (`own`). An edit made just before the patch names `own`
/// brings an empty state, or the old one, first: `own` is still what the
/// plugin holds, and stays until the patch names it or another.
fn takes(state: &mut Option<Blob>, own: &mut Option<Blob>, given: &Blob) -> bool {
    let old = given.is_empty() || holds(state, given);
    let takes = !old && !holds(own, given);
    *state = Some(given.clone());
    if !old {
        *own = None;
    }
    takes
}

/// End a host. While a patch plays, a thread waits for it to go and clears
/// up after it.
fn let_end(mut process: Process, live: bool) {
    let _ = process.child.kill();
    if live {
        std::thread::spawn(move || drop(process));
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.end();
    }
}

/// How a plugin node stands.
#[derive(Debug, Clone, PartialEq)]
pub enum Status {
    /// Not opened yet: it opens on its next block.
    Fresh,
    /// Its host was asked to open it, and the patch plays on meanwhile.
    Opening,
    /// Opened and playing.
    Running,
    /// Its host ended, hung or refused it: it does what its outputs do on
    /// failure until it is restarted. A served patch restarts a host that
    /// ended or hung by itself, a few times ([`Hosts::rise`]).
    Stopped(String),
    /// Its plugin is not on this computer: a stub.
    Missing,
    /// Its plugin is here but held back in Safe Mode
    /// ([`crate::hold_back_native_code`]): a stub, and no host is started.
    Held,
}

/// What a plugin's editor did, for the engine to make into ops.
#[derive(Debug, Clone, PartialEq)]
pub struct Edit {
    /// The node whose plugin it is.
    pub node: String,
    /// What happened.
    pub what: Edited,
}

/// One thing a plugin's editor did.
#[derive(Debug, Clone, PartialEq)]
pub enum Edited {
    /// A person took hold of a control, by the parameter's port (or its
    /// index, when it has no port).
    Begin(Param),
    /// A parameter has a new value. Where the patch never sent it one, with
    /// the one it had before, from the plugin's state, when that is known.
    Value(Param, f64, Option<f64>),
    /// The person let go.
    End(Param),
    /// The editor's window is open, as asked for.
    Opened,
    /// The editor did not open, and why.
    NotOpened(String),
    /// The editor's window is closed: the person closed it, or a client did.
    Closed,
    /// The plugin took the sound it was asked to load, by its file and key,
    /// or did not, and why.
    Sound(Result<[String; 2], String>),
    /// The plugin said its state changed: a preset, a sample.
    State {
        /// It may only be the value a parameter was just given.
        follows: bool,
    },
    /// It said so soon after it was given a state ([`GIVEN`]): a person may
    /// have picked another, or it speaks late of the one it was given.
    Perhaps,
    /// The patch took a value back that the state it names has.
    Owed,
}

/// A parameter of a plugin, by the port it has, or by its index among the
/// plugin's parameters when it has none.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Param {
    /// The parameter's port, by its name.
    Port(String),
    /// The parameter's index among the plugin's, for one with no port.
    Index(u32),
}

/// How long a value the editor gave holds against the patch's: long enough
/// for the op that makes it the patch's to land, and no longer, so that a
/// wired parameter, which the editor cannot change, goes back to its wire.
const HELD: Duration = Duration::from_secs(1);

/// How long after a plugin took a state what it says of its state is about
/// that one. Nobody is this quick to pick another.
const TOLD: Duration = Duration::from_millis(400);

/// How long after a plugin took a state what it says of its state may still
/// be about that one: some load it on a thread of their own and say so late.
/// It may as well be a person who picked the next preset, so it is kept, but
/// not without end ([`Edited::Perhaps`]): two engines that play one patch
/// would else each keep what the other's state made of theirs, back and forth.
const GIVEN: Duration = Duration::from_secs(2);

/// How long a host that no node plays in is given to let its plugins go.
const LEAVES: Duration = Duration::from_secs(2);

/// Where a plugin kind's ports are among a step's inputs.
#[derive(Debug, Clone, Copy, Default)]
struct Ports {
    audio: Option<usize>,
    notes: Option<usize>,
    state: usize,
    /// Whether a changed value moves over its block rather than jumping.
    ramp: Option<usize>,
    /// The parameters with no port, reached by name: `name=value` lines.
    more: Option<usize>,
    /// Those of [`SONG`]. A kind made before all of them were there has only
    /// the first until it is read anew.
    song: [Option<usize>; SONG.len()],
    /// Those of [`HANDS`], in the same way.
    hands: [Option<usize>; HANDS.len()],
    /// The first parameter; they follow in the plugin's order.
    params: usize,
    /// Where the notes it makes come out, among the step's outputs.
    made: Option<usize>,
}

/// One node of a plugin kind.
struct Node {
    kind: String,
    plugin: Plugin,
    ports: Ports,
    status: Status,
    instance: u32,
    region: Option<Region>,
    seq: u32,
    /// A block was posted and not done by its deadline.
    waiting: bool,
    /// The value each parameter was last given, so that only a change is sent.
    sent: Vec<f32>,
    /// The channels it was played on, a bit for each: the pedal and the wheels
    /// go to all of them.
    channels: u16,
    /// What it last heard of [`HANDS`], by channel.
    hands: [[u16; HANDS.len()]; 16],
    /// The parameters with a port whose value is the plugin's own, as it
    /// opened or from the state it was given: the patch says nothing of them.
    /// Once the patch gave one a value, letting go of it gives the default.
    loose: Vec<bool>,
    /// The state it was last given.
    state: Option<Blob>,
    /// The state it gave itself, which the patch is about to name: the
    /// plugin holds it already, and is not given it back ([`Hosts::holds`]).
    own: Option<Blob>,
    /// When it was last given a state.
    given: Option<Instant>,
    /// It did not take that one, and plays from its own.
    refused: bool,
    /// How often it was given one.
    gives: u64,
    /// When its host was asked to open it, or to give it the state it takes
    /// now: until it has, the node is quiet and the patch plays on.
    since: Option<Instant>,
    /// It was opened before time starts: the state the patch gives it is
    /// waited for too, so that it plays from the first block.
    first: bool,
    /// The keys let go of in blocks its plugin did not run, a bit for each
    /// by channel: it is told with its next block, or they would sound on.
    let_go: [u128; 16],
    /// The notes that came out of the node.
    made: Made,
    /// The patch let go of a value, so that the default went over what the
    /// state says: the state is to be kept again.
    owes: bool,
    /// It loaded a sound since it was given a state: what it says is of that.
    sounded: bool,
    /// When a parameter was last given another value, by the patch or by a
    /// hand in the plugin's window.
    moved: Option<Instant>,
    events: Vec<WireEvent>,
    /// Blocks run, and blocks that were late.
    blocks: u64,
    late: u64,
    latency: u32,
    /// The host's beat when it was last seen to move.
    beat: (u32, Instant),
    /// When the last block was posted.
    posted: Instant,
    /// How often its host's thread was brought first of late, and when last.
    brought: (usize, Instant),
    /// A value the editor gave a parameter that the patch does not have
    /// yet, by port, with when it was given: the patch's value is not sent
    /// over it until the two agree or [`HELD`] has passed.
    held: Vec<Option<(f32, Instant)>>,
    /// The plugin's editor is open.
    editor: bool,
    /// Its host said it is confined.
    confined: bool,
    /// The text of the `more` input it was last given, what it asks for,
    /// and the value each parameter with no port was last sent.
    more: Option<Blob>,
    wanted: Vec<(u32, f32)>,
    more_sent: HashMap<u32, f32>,
    /// The parameters that change in this block: index, from, to.
    changes: Vec<(u32, f32, f32)>,
    /// What its sound was made of in the last block, and what makes one of
    /// the other follow without a click.
    heard: Heard,
    cover: Cover,
}

/// The notes a node gave: which of them sound, so that none sounds on when its
/// plugin stops, and which are to end in the next block, for want of room.
#[derive(Debug, Clone, Copy, Default)]
struct Made {
    sounding: [u128; 16],
    ending: [u128; 16],
    /// Those it was played go through, as its plugin makes none.
    through: bool,
}

impl Made {
    /// Give a note, or the end of one.
    fn give(&mut self, io: &mut oj_core::Io<'_>, out: Slot, event: oj_core::Event) {
        let Some((on, key, channel)) = key_of(&event) else {
            return;
        };
        let (key, channel) = (1u128 << key, channel as usize);
        let given = io.emit(out, event);
        match (on, given) {
            (true, true) => self.sounding[channel] |= key,
            (true, false) => {}
            (false, true) => self.sounding[channel] &= !key,
            (false, false) => self.ending[channel] |= key,
        }
    }

    /// End those of `keys` that sound, on one channel.
    fn end(&mut self, io: &mut oj_core::Io<'_>, out: Slot, frame: u32, channel: usize, keys: u128) {
        let mut keys = keys & self.sounding[channel];
        while keys != 0 {
            let key = keys.trailing_zeros();
            keys &= keys - 1;
            self.give(io, out, note_event(frame, false, key, channel as u32, 0.0));
        }
    }

    /// End every note that sounds.
    fn end_all(&mut self, io: &mut oj_core::Io<'_>, out: Slot) {
        for channel in 0..16 {
            self.end(io, out, 0, channel, u128::MAX);
        }
    }

    /// End those there was no room for in the block before.
    fn end_owed(&mut self, io: &mut oj_core::Io<'_>, out: Slot) {
        for (channel, keys) in std::mem::take(&mut self.ending).into_iter().enumerate() {
            self.end(io, out, 0, channel, keys);
        }
    }

    /// Give what the plugin made in the block done last: on the frames it
    /// says, or all of it `at` one, when that block is over already.
    fn take(&mut self, io: &mut oj_core::Io<'_>, out: Slot, region: &Region, at: Option<u32>) {
        for i in 0..region.notes() {
            let note = region.note(i);
            let frame = at.unwrap_or(note.frame);
            match note.kind {
                wire::NOTE_ON if note.a < 128 && note.b < 16 && note.value.is_finite() => {
                    self.give(io, out, note_event(frame, true, note.a, note.b, note.value));
                }
                wire::NOTE_OFF => {
                    let keys = match note.a {
                        0..128 => 1 << note.a,
                        _ => u128::MAX,
                    };
                    for channel in 0..16 {
                        if note.b == channel || note.b > 15 {
                            self.end(io, out, frame, channel as usize, keys);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// What a plugin node's sound is made of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Heard {
    /// What its plugin made.
    Plugin,
    /// Its plugin is late: the last of its sound covers for it.
    Covered,
    /// What the node does without its plugin: it lets the sound through, or
    /// is silent.
    Instead,
}

/// What came of handing a plugin node its block.
enum Post {
    /// Its plugin works on it.
    Works,
    /// The node has no plugin that could.
    Quiet,
    /// The plugin is there and cannot take this block: the keys let go of in
    /// it are kept for the next ([`Hosts::sit_out`]).
    SatOut,
}

/// The plugin nodes of a running patch and the processes that host them.
pub struct Hosts {
    /// Live: a block is waited for until a deadline, and let go when late.
    /// Offline (a render): until it is done.
    pub live: bool,
    /// How long a live block may take in the host.
    pub deadline: Duration,
    /// Until when the block that is made now must be done, when the card
    /// says: no plugin is waited for past it.
    pub until: Option<Instant>,
    /// How long this block has waited for plugins so far.
    pub waited: Duration,
    /// How long a block may be in the host, live or not, before its plugin
    /// is taken to hang and its host is ended.
    pub stall: Duration,
    processes: HashMap<PathBuf, Process>,
    /// Hosts started for a swap that is about to come.
    ahead: HashMap<PathBuf, Process>,
    /// The hosts no node plays in any more, whose last plugins are going, and
    /// since when.
    leaving: Vec<(Process, Instant)>,
    nodes: HashMap<String, Node>,
    next: u32,
    max_block: usize,
    /// Notes to say once: a missing plugin, native code that runs.
    pub notes: Vec<String>,
    /// Nodes that stopped since this was last emptied, with why.
    pub stopped: Vec<(String, String)>,
    /// The hosts that ended or hung while the patch is served, by plugin
    /// file: nobody presses Restart in the middle of a set.
    fallen: HashMap<PathBuf, Fallen>,
    /// Nodes whose latency the engine has not been told yet, with how many
    /// frames late their sound comes out: a plugin says once it is open,
    /// and a node that stops passes its sound on with none.
    pub latencies: Vec<(String, u32)>,
    zeros: Vec<f32>,
    seen: Vec<PathBuf>,
}

/// A plugin host that ended or hung, and is started again by itself.
struct Fallen {
    /// How often it did in a row.
    times: usize,
    /// When it is started again, or was.
    rises: Instant,
    waits: bool,
}

/// The waits before a host is started again by itself, in milliseconds. Past
/// the last its nodes stay stopped until a person restarts them.
const RISES: [u64; 3] = [100, 2_000, 15_000];
/// A host that ran this long since it was started again is well.
const WELL: Duration = Duration::from_secs(60);
/// How long after a plugin's thread was brought first it is brought again when
/// it still, or again, wants to be, in seconds. Past the last it stays an
/// ordinary one: RealtimeKit takes few requests, and the engine has its own.
const BROUGHT: [u64; 5] = [0, 2, 10, 30, 60];

impl Node {
    /// Have the thread that runs its blocks in `host` come before ordinary
    /// ones when it wants to: this thread waits for it.
    fn bring_first(&mut self, host: Option<&Process>) {
        let wants = self.region.as_ref().map_or(0, Region::wants_first);
        let (times, last) = self.brought;
        if wants == 0 {
            if times > 0 && last.elapsed() >= WELL {
                self.brought.0 = 0;
            }
            return;
        }
        let (Some(waits), Some(host)) = (BROUGHT.get(times), host) else {
            return;
        };
        if (times == 0 || last.elapsed() >= Duration::from_secs(*waits))
            && first::bring_first(host.child.id(), wants, first::Carries::Blocks)
        {
            self.brought = (times + 1, Instant::now());
        }
    }
}

impl Hosts {
    /// A node goes on under another name, as the plugin it is.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(node) = self.nodes.remove(from) {
            self.nodes.insert(to.to_string(), node);
        }
        for (node, _) in &mut self.latencies {
            if node == from {
                *node = to.to_string();
            }
        }
    }

    /// No plugins yet, for blocks of up to `max_block` frames.
    pub fn new(max_block: usize) -> Hosts {
        let deadline = millis_from_env("OJ_PLUGIN_DEADLINE_MS").unwrap_or(Duration::from_millis(2));
        let stall = millis_from_env("OJ_PLUGIN_STALL_MS").unwrap_or(STALL);
        Hosts {
            live: false,
            deadline,
            until: None,
            waited: Duration::ZERO,
            stall,
            processes: HashMap::new(),
            ahead: HashMap::new(),
            leaving: Vec::new(),
            nodes: HashMap::new(),
            next: 1,
            max_block,
            notes: Vec::new(),
            stopped: Vec::new(),
            fallen: HashMap::new(),
            latencies: Vec::new(),
            zeros: vec![0.0; max_block],
            seen: Vec::new(),
        }
    }

    /// Know the plugin nodes of a program: keep those that stay, as they are,
    /// and let go of those that are gone.
    pub fn prepare(&mut self, nodes: &[(String, String, Plugin, &oj_core::KindSpec)]) {
        let mut keep = std::collections::HashSet::new();
        for (node, kind, plugin, spec) in nodes {
            keep.insert(node.clone());
            let at = |name: &str| spec.ins.iter().position(|p| p.name == name);
            let params = (plugin.params.first())
                .and_then(|(name, _)| at(name))
                .unwrap_or(spec.ins.len());
            let ports = Ports {
                audio: at("audio").filter(|_| plugin.main_in > 0),
                notes: at("notes").filter(|_| plugin.notes),
                state: at("state").unwrap_or(0),
                ramp: at("ramp"),
                more: at("more"),
                // A kind from before some of these can have a parameter of
                // that name, among the parameters.
                song: SONG.map(|(port, ..)| at(port).filter(|i| *i < params)),
                hands: HANDS.map(|(port, ..)| at(port).filter(|i| *i < params && plugin.notes)),
                params,
                made: (spec.outs.iter())
                    .position(|p| p.name == "notes")
                    .filter(|_| plugin.gives_notes),
            };
            if let Some(old) = self.nodes.get_mut(node) {
                if old.kind == *kind && old.plugin == *plugin {
                    // A kind read anew can have its inputs in other places.
                    old.ports = ports;
                    continue;
                }
                // The same plugin with other parameters as ports: the
                // instance plays on, its editor open; a parameter keeps what
                // it was last sent, and one that is new to its port is sent
                // the patch's value.
                let same = old.kind == *kind
                    && old.plugin.file == plugin.file
                    && old.plugin.id == plugin.id;
                if same {
                    // What a port sent is newer than what was sent by name
                    // before it was a port: it comes last and wins.
                    let mut was: HashMap<u32, f32> = old
                        .more_sent
                        .iter()
                        .map(|(i, v)| (*i, *v))
                        .chain(
                            old.plugin
                                .params
                                .iter()
                                .zip(&old.sent)
                                .map(|((_, i), v)| (*i, *v)),
                        )
                        .collect();
                    old.sent = plugin
                        .params
                        .iter()
                        .map(|(_, i)| was.get(i).copied().unwrap_or(f32::NAN))
                        .collect();
                    // So does one the patch says nothing of, new or not: it
                    // is as the plugin has it.
                    let loose = |i: &u32| match old.plugin.params.iter().position(|p| p.1 == *i) {
                        Some(k) => old.loose[k],
                        None => !was.contains_key(i),
                    };
                    old.loose = plugin.params.iter().map(|(_, i)| loose(i)).collect();
                    // A port is sent as a port from now on.
                    was.retain(|i, _| !plugin.params.iter().any(|(_, p)| p == i));
                    old.more_sent = was;
                    old.held = vec![None; plugin.params.len()];
                    old.more = None;
                    old.plugin = plugin.clone();
                    old.ports = ports;
                    continue;
                }
                self.close(node);
            }
            let status = match plugin.file {
                Some(_) if crate::native_code_held_back() => {
                    self.notes.push(format!(
                        "node '{node}' plays without its plugin, which is {}: {}. Its wires, values and state are kept; start the engine without Safe Mode to hear it.",
                        crate::HELD_BACK_WHY,
                        plugin.title()
                    ));
                    self.latencies.push((node.clone(), 0));
                    Status::Held
                }
                Some(_) => Status::Fresh,
                None => {
                    self.notes.push(format!(
                        "node '{node}' plays without its plugin, which is not on this computer. Missing: {}. Its wires, values and state are kept; install it and run `oj plugins scan`.",
                        plugin.title()
                    ));
                    // It plays as a stopped node does: with no latency,
                    // whatever the plugin it was before had.
                    self.latencies.push((node.clone(), 0));
                    Status::Missing
                }
            };
            self.nodes.insert(
                node.clone(),
                Node {
                    kind: kind.clone(),
                    plugin: plugin.clone(),
                    ports,
                    status,
                    instance: 0,
                    region: None,
                    seq: 0,
                    waiting: false,
                    sent: vec![f32::NAN; plugin.params.len()],
                    channels: 0,
                    hands: [at_rest(); 16],
                    state: None,
                    own: None,
                    given: None,
                    refused: false,
                    gives: 0,
                    since: None,
                    first: false,
                    let_go: [0; 16],
                    made: Made::default(),
                    owes: false,
                    sounded: false,
                    moved: None,
                    loose: vec![true; plugin.params.len()],
                    events: Vec::with_capacity(oj_wire::MAX_EVENTS),
                    blocks: 0,
                    late: 0,
                    latency: 0,
                    beat: (0, Instant::now()),
                    posted: Instant::now(),
                    brought: (0, Instant::now()),
                    held: vec![None; plugin.params.len()],
                    editor: false,
                    confined: false,
                    more: None,
                    wanted: Vec::new(),
                    more_sent: HashMap::new(),
                    changes: Vec::with_capacity(MAX_PARAMS + 16),
                    heard: Heard::Instead,
                    // Its length need not be right to the sample.
                    cover: Cover::new(plugin.main_out as usize, 48_000.0),
                },
            );
        }
        let gone: Vec<String> = self
            .nodes
            .keys()
            .filter(|n| !keep.contains(*n))
            .cloned()
            .collect();
        for node in gone {
            self.close(&node);
            self.nodes.remove(&node);
        }
        // A host no node plays in any more ends.
        let nodes = &self.nodes;
        let idle: Vec<PathBuf> = (self.processes.keys())
            .filter(|file| {
                !nodes
                    .values()
                    .any(|n| n.plugin.file.as_ref() == Some(*file))
            })
            .cloned()
            .collect();
        for file in idle {
            // It ends once its last plugins have gone.
            let process = self.processes.remove(&file).expect("listed");
            match process.asked.is_empty() {
                true => let_end(process, self.live),
                false => self.leaving.push((process, Instant::now())),
            }
        }
    }

    /// Whether this plugin file has a host, or a node that lost it: such a
    /// node starts again only when it is asked to.
    pub fn knows(&self, file: &Path) -> bool {
        self.processes.contains_key(file)
            || (self.nodes.values()).any(|n| n.plugin.file.as_deref() == Some(file))
    }

    /// The nodes of plugin kinds, those inside groups too.
    pub fn names(&self) -> Vec<String> {
        self.nodes.keys().cloned().collect()
    }

    /// Take the hosts started for the swap that comes now.
    pub fn take_ahead(&mut self, ahead: Ahead) {
        self.ahead = ahead.0;
    }

    /// Let go of those the swap did not need.
    pub fn drop_ahead(&mut self) {
        for (_, process) in std::mem::take(&mut self.ahead) {
            let_end(process, self.live);
        }
    }

    /// Close a node's instance in its host, if it has one.
    fn close(&mut self, node: &str) {
        let Some(n) = self.nodes.get_mut(node) else {
            return;
        };
        n.region = None;
        let open = matches!(n.status, Status::Running | Status::Opening);
        let (Some(file), true) = (n.plugin.file.clone(), open) else {
            return;
        };
        n.status = Status::Fresh;
        let instance = n.instance;
        if let Some(process) = self.processes.get_mut(&file) {
            // Not waited for: a plugin may take long to go, or be in the
            // middle of saying its state.
            let _ = process.ask_later(format!("close\t{instance}\n").as_bytes(), Asked::Told);
        }
    }

    /// Open a node's plugin, and wait until it is.
    fn open(&mut self, node: &str, sample_rate: f32) -> Result<(), String> {
        let said = self.opening(node, sample_rate)?;
        let answer = self.host(node)?.ask(said.as_bytes());
        self.opened(node, answer)
    }

    /// Ask for a node's plugin to be opened, and go on: a large one takes
    /// seconds. [`Hosts::run`] sees when it is.
    fn open_later(&mut self, node: &str, sample_rate: f32) -> Result<(), String> {
        let said = self.opening(node, sample_rate)?;
        let instance = self.nodes[node].instance;
        let host = self.host(node)?;
        host.ask_later(said.as_bytes(), Asked::Open(instance))
    }

    /// The process that hosts a node's plugin.
    fn host(&mut self, node: &str) -> Result<&mut Process, String> {
        let n = self.nodes.get(node).ok_or("no such node")?;
        let file = n.plugin.file.as_ref().ok_or("missing")?;
        Ok(self.processes.get_mut(file).ok_or("no host")?)
    }

    /// Get a node ready to be opened in the host of its file, starting the
    /// host if there is none: what to ask it.
    fn opening(&mut self, node: &str, sample_rate: f32) -> Result<String, String> {
        // Every host is started here: in Safe Mode none is.
        if crate::native_code_held_back() {
            return Err(format!("its plugin is {}", crate::HELD_BACK_WHY));
        }
        let n = self.nodes.get_mut(node).ok_or("no such node")?;
        let file = n.plugin.file.clone().ok_or("missing")?;
        let shape = Shape {
            ins: n.plugin.ins,
            outs: n.plugin.outs,
            max_block: self.max_block as u32,
        };
        let instance = self.next;
        self.next += 1;
        let alive = self
            .processes
            .get_mut(&file)
            .is_some_and(|process| process.gone().is_none());
        if !alive {
            // Only the open trust mode runs a plugin host that is not
            // confined, and only when the system cannot confine it or the
            // person said so.
            let process = match self.ahead.remove(&file) {
                Some(process) => process,
                None => Process::start(&host_program()?, &file, must_confine()?)?,
            };
            if let Some(gone) = self.processes.insert(file.clone(), process) {
                let_end(gone, self.live);
            }
        }
        let process = self.processes.get_mut(&file).expect("just put there");
        let path = process.region(instance);
        let region =
            Region::create(&path, shape).map_err(|e| format!("{}: {e}", path.display()))?;
        if !self.seen.contains(&file) {
            self.seen.push(file.clone());
            self.notes.push(format!(
                "the plugin file {} runs as native code in a host process of its own, not in the sandbox",
                file.display()
            ));
        }
        let field = |s: String| s.replace(['\t', '\n'], " ");
        let said = format!(
            "open\t{instance}\t{sample_rate}\t{}\t{}\t{}\t{}\n",
            self.max_block,
            field(path.display().to_string()),
            field(n.plugin.id.clone()),
            field(file.display().to_string())
        );
        // Here and not once it is open: its editor may open right after it,
        // and say so before the node's next block.
        n.let_go = [0; 16];
        n.seq = 0;
        n.waiting = false;
        n.sent.fill(f32::NAN);
        n.channels = 0;
        n.hands = [at_rest(); 16];
        n.state = None;
        n.own = None;
        n.given = None;
        n.brought.0 = 0;
        n.refused = false;
        n.owes = false;
        n.sounded = false;
        n.loose.fill(true);
        n.held.fill(None);
        n.editor = false;
        n.more = None;
        n.more_sent.clear();
        n.instance = instance;
        n.region = Some(region);
        n.since = Some(Instant::now());
        n.status = Status::Opening;
        Ok(said)
    }

    /// A node's host answered whether its plugin is open.
    fn opened(&mut self, node: &str, answer: Result<Answer, String>) -> Result<(), String> {
        let instance = self.nodes.get(node).ok_or("no such node")?.instance;
        if let Ok(process) = self.host(node) {
            // The host has mapped the region, or never will: its file can go.
            let _ = std::fs::remove_file(process.region(instance));
        }
        let n = self.nodes.get_mut(node).ok_or("no such node")?;
        match answer? {
            Answer::Line(f) if f.first().map(String::as_str) == Some("opened") => {
                n.latency = f.get(2).and_then(|l| l.parse().ok()).unwrap_or(0);
                n.confined = f.get(3).map(String::as_str) == Some("confined");
                self.latencies.push((node.to_string(), n.latency));
            }
            Answer::Line(f) if f.first().map(String::as_str) == Some("failed") => {
                return Err(format!(
                    "the plugin {} did not open: {}",
                    n.plugin.title(),
                    f.get(2).cloned().unwrap_or_default()
                ));
            }
            _ => return Err("the plugin host said something it should not".to_string()),
        }
        n.since = None;
        n.status = Status::Running;
        n.beat = (0, Instant::now());
        Ok(())
    }

    /// Ask for a running node's plugin editor to open, in a window of its
    /// own, or to close, and go on: a large editor takes half a second to
    /// open, and the sound cannot wait for it. What came of it is said by
    /// [`Hosts::take_edits`]. Returns the instance asked.
    pub fn ask_editor(&mut self, node: &str, open: bool) -> Result<u32, String> {
        let (file, instance) = self.running(node)?;
        let said = match open {
            true => {
                let n = &self.nodes[node];
                let title = format!("{node} - {}", n.plugin.title());
                let at = crate::windows::place(&crate::windows::file(), &n.kind, node)
                    .unwrap_or_default();
                format!(
                    "editor-open\t{instance}\t{}\t{at}\n",
                    title.replace(['\t', '\n'], " ")
                )
            }
            false => format!("editor-close\t{instance}\n"),
        };
        let process = self.processes.get_mut(&file).ok_or("no host")?;
        process.say(said.as_bytes())?;
        Ok(instance)
    }

    /// Ask a node's plugin to load one of its sounds ([`Sound`]) and go on:
    /// what came of it is said by [`Hosts::take_edits`]. One that still opens
    /// does it once it is open.
    pub fn ask_sound(&mut self, node: &str, file: &str, key: &str) -> Result<(), String> {
        let (at, instance) = self.running(node)?;
        let process = self.processes.get_mut(&at).ok_or("no host")?;
        let [file, key] = [file, key].map(|t| t.replace(['\t', '\n'], " "));
        process.say(format!("sound\t{instance}\t{file}\t{key}\n").as_bytes())
    }

    /// Let go of what the plugins said and nobody takes: of one that is only
    /// tried nothing is kept.
    pub fn unheard(&self) {
        for process in self.processes.values() {
            while process.told.try_recv().is_ok() {}
        }
    }

    /// How often a node's plugin was given a state: one it said before the
    /// last of them is not what it holds.
    pub fn gives(&self, node: &str) -> u64 {
        self.nodes.get(node).map_or(0, |n| n.gives)
    }

    /// When a node's plugin was last given a state.
    pub fn given_at(&self, node: &str) -> Option<Instant> {
        self.nodes.get(node)?.given
    }

    /// Whether a plugin still runs as this instance.
    pub fn runs(&self, instance: u32) -> bool {
        let open = |n: &Node| matches!(n.status, Status::Running | Status::Opening);
        (self.nodes.values()).any(|n| n.instance == instance && open(n))
    }

    /// The plugin file and instance of a node that is running, or opening:
    /// its host does what it is asked once it is open.
    pub(crate) fn running(&self, node: &str) -> Result<(PathBuf, u32), String> {
        let n = self
            .nodes
            .get(node)
            .ok_or_else(|| format!("node '{node}' is not a plugin"))?;
        if !matches!(n.status, Status::Running | Status::Opening) {
            return Err(format!(
                "node '{node}' is not running: {}",
                describe(&n.status)
            ));
        }
        Ok((n.plugin.file.clone().ok_or("missing")?, n.instance))
    }

    /// The instance a node's plugin runs as, while it does.
    pub fn instance(&self, node: &str) -> Option<u32> {
        self.running(node).ok().map(|(_, instance)| instance)
    }

    /// Whether a node's plugin has been given a first time what the patch has
    /// for it. One that opened and has not run yet holds only its default.
    fn begun(&self, node: &str) -> bool {
        (self.nodes.get(node)).is_some_and(|n| n.status == Status::Running && n.state.is_some())
    }

    /// Whether a node's plugin has what the patch names for it, `named`, and
    /// is not still taking it: what it holds is then its own, and newer.
    pub fn settled(&self, node: &str, named: Option<&Blob>) -> bool {
        self.begun(node)
            && (self.nodes.get(node)).is_some_and(|n| {
                n.since.is_none() && named.is_none_or(|b| holds(&n.own, b) || holds(&n.state, b))
            })
    }

    /// Whether a node's plugin did not take the state it was last given.
    pub fn refused(&self, node: &str) -> bool {
        self.nodes.get(node).is_some_and(|n| n.refused)
    }

    /// What the plugins' editors did since this was last asked. A value
    /// the editor gives a parameter with a port holds against the patch's
    /// for a moment, so that the patch does not send its old value back
    /// before the op that changes it lands.
    pub fn take_edits(&mut self) -> Vec<Edit> {
        let mut edits = Vec::new();
        let by_instance: HashMap<(PathBuf, u32), String> = self
            .nodes
            .iter()
            .filter_map(|(node, n)| Some(((n.plugin.file.clone()?, n.instance), node.clone())))
            .collect();
        for (file, process) in &self.processes {
            while let Ok(fields) = process.told.try_recv() {
                let words: Vec<&str> = fields.iter().map(String::as_str).collect();
                let instance = words.get(1).and_then(|n| n.parse::<u32>().ok());
                let Some(node) = instance.and_then(|i| by_instance.get(&(file.clone(), i))) else {
                    continue;
                };
                let n = self.nodes.get_mut(node).expect("known");
                let param = |index: &str| -> Option<(Param, Option<usize>)> {
                    let index: u32 = index.parse().ok()?;
                    let port = n.plugin.params.iter().position(|(_, i)| *i == index);
                    Some(match port {
                        Some(k) => (Param::Port(n.plugin.params[k].0.clone()), Some(k)),
                        None => (Param::Index(index), None),
                    })
                };
                if matches!(words[0], "param" | "gesture") {
                    n.moved = Some(Instant::now());
                }
                let what = match words.as_slice() {
                    ["param", _, index, value, was @ ..] => {
                        let (Some((param, port)), Ok(value)) = (param(index), value.parse::<f64>())
                        else {
                            continue;
                        };
                        let new = value as f32;
                        let sent = match (port, &param) {
                            (Some(k), _) => {
                                n.held[k] = Some((new, Instant::now()));
                                Some(std::mem::replace(&mut n.sent[k], new))
                            }
                            (None, Param::Index(i)) => n.more_sent.insert(*i, new),
                            _ => None,
                        };
                        let was = match sent.filter(|sent| !sent.is_nan()) {
                            // The patch says what it gave an input. A
                            // parameter with none may have it from a preset.
                            Some(sent) => port.is_none().then_some(f64::from(sent)),
                            None => was.first().and_then(|was| was.parse().ok()),
                        };
                        Edited::Value(param, value, was)
                    }
                    ["gesture", _, "begin", index] => match param(index) {
                        Some((param, _)) => Edited::Begin(param),
                        None => continue,
                    },
                    ["gesture", _, "end", index] => match param(index) {
                        Some((param, _)) => Edited::End(param),
                        None => continue,
                    },
                    ["editor", _, "open"] => {
                        n.editor = true;
                        Edited::Opened
                    }
                    ["editor", _, "failed", why] => {
                        Edited::NotOpened(format!("node '{node}': {why}"))
                    }
                    ["editor", _, "closed"] => {
                        n.editor = false;
                        Edited::Closed
                    }
                    ["sound", _, "loaded", file, key] => {
                        n.sounded = true;
                        Edited::Sound(Ok([file, key].map(|t| t.to_string())))
                    }
                    ["sound", _, "failed", why] => Edited::Sound(Err(why.to_string())),
                    // Written beside the engine's thread, which waits for no
                    // disk while it plays.
                    ["place", _, at] => {
                        let (kind, node, at) = (n.kind.clone(), node.clone(), at.to_string());
                        std::thread::spawn(move || {
                            if let Err(e) =
                                crate::windows::keep(&crate::windows::file(), &kind, &node, &at)
                            {
                                eprintln!("the place of a plugin's window was not kept: {e}");
                            }
                        });
                        continue;
                    }
                    ["changed", _] => {
                        match n.given.filter(|_| !n.sounded).map(|given| given.elapsed()) {
                            // It is still taking it, or has just taken it.
                            Some(ago) if n.since.is_some() || ago < TOLD => continue,
                            Some(ago) if ago < GIVEN => Edited::Perhaps,
                            _ => Edited::State {
                                follows: n.moved.is_some_and(|moved| moved.elapsed() < TOLD),
                            },
                        }
                    }
                    // What the plugin has now, which is news only where the
                    // patch has the last word on it with another value: a
                    // parameter it reaches by none of its inputs is in the
                    // plugin's state.
                    ["value", _, index, value, new] => {
                        let (Some((param, port)), Ok(value)) = (param(index), value.parse::<f64>())
                        else {
                            continue;
                        };
                        let now = value as f32;
                        // Of the state it is taking, or has just taken: some
                        // take the values of one on their own time.
                        let told = !n.sounded
                            && (n.since.is_some() || n.given.is_some_and(|g| g.elapsed() < TOLD));
                        let news = *new == "new" && !told;
                        let sent = match (port, &param) {
                            (Some(k), _) => Some(&mut n.sent[k]),
                            (None, Param::Index(i)) => n.more_sent.get_mut(i),
                            _ => None,
                        };
                        match sent {
                            // Never sent: the state had the last word on it,
                            // and still has unless the value is a new one.
                            Some(sent) if sent.is_nan() && !news => continue,
                            Some(sent) if sent.to_bits() != now.to_bits() => *sent = now,
                            _ => continue,
                        }
                        if let Some(k) = port {
                            n.held[k] = Some((now, Instant::now()));
                        }
                        Edited::Value(param, value, None)
                    }
                    _ => continue,
                };
                edits.push(Edit {
                    node: node.clone(),
                    what,
                });
            }
        }
        for (node, n) in &mut self.nodes {
            if std::mem::take(&mut n.owes) {
                edits.push(Edit {
                    node: node.clone(),
                    what: Edited::Owed,
                });
            }
        }
        edits
    }

    /// The plugin of a plugin node.
    pub fn plugin_of(&self, node: &str) -> Option<&Plugin> {
        self.nodes.get(node).map(|n| &n.plugin)
    }

    /// Give a node's plugin the state the patch gives it, and wait until it
    /// has it, unless the patch plays live: then [`Hosts::run`] sees when.
    fn give_state(&mut self, node: &str, bytes: &[u8]) -> Result<(), String> {
        let n = self.nodes.get_mut(node).ok_or("no such node")?;
        let live = self.live && !n.first;
        let instance = n.instance;
        // The state sets the parameters too: the values the patch gives go
        // again over it, as when the node opened. A port it gives none keeps
        // the state's: its default would undo a part of the preset.
        n.sent.fill(f32::NAN);
        n.loose.fill(true);
        n.more_sent.clear();
        n.given = Some(Instant::now());
        n.refused = false;
        n.sounded = false;
        n.gives += 1;
        let mut said = format!("state-set\t{instance}\t{}\n", bytes.len()).into_bytes();
        said.extend_from_slice(bytes);
        said.push(b'\n');
        if live {
            n.since = n.given;
            let host = self.host(node)?;
            return host.ask_later(&said, Asked::Given(instance));
        }
        let answer = self.host(node)?.ask(&said);
        self.gave(node, answer)
    }

    /// The patch gives a node's plugin the state it names once more: the
    /// plugin has changed since, and the patch does not say so yet.
    pub fn give_again(&mut self, node: &str) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.state = None;
            n.own = None;
            n.sounded = false;
            // At once: a state it was asked for before is not kept.
            n.given = Some(Instant::now());
            n.gives += 1;
        }
    }

    /// A node's host answered whether its plugin took the state.
    fn gave(&mut self, node: &str, answer: Result<Answer, String>) -> Result<(), String> {
        let n = self.nodes.get_mut(node).ok_or("no such node")?;
        n.since = None;
        n.given = Some(Instant::now());
        let why = match answer {
            Ok(Answer::Line(f)) if f.first().map(String::as_str) == Some("ok") => return Ok(()),
            Ok(Answer::Line(f)) => f.get(2).cloned().unwrap_or_default(),
            Ok(Answer::Bytes(..)) => "the plugin host said something it should not".to_string(),
            Err(why) => why,
        };
        // It plays from its own, with every value the patch gives it.
        Err(why)
    }

    /// A node's plugin did not take its state: stop its host when that is
    /// what went, else say so. Returns whether it still plays.
    fn not_given(&mut self, node: &str, why: &str) -> bool {
        match self.alive(node) {
            Err(gone) => {
                let file = self.nodes[node].plugin.file.clone().expect("running");
                self.stop_file(&file, &gone);
                false
            }
            Ok(()) => {
                if let Some(n) = self.nodes.get_mut(node) {
                    n.refused = true;
                }
                self.notes.push(format!(
                    "node '{node}': its plugin did not take the state it was given ({why}); it plays from its own"
                ));
                true
            }
        }
    }

    /// What a node's host answered to `what`, which it was asked while the
    /// patch played on, or why there will be no answer.
    fn answered(&mut self, node: &str, what: Asked) -> Option<Result<Answer, String>> {
        let since = self.nodes.get(node)?.since;
        let host = match self.host(node) {
            Ok(host) => host,
            Err(why) => return Some(Err(why)),
        };
        host.came(what).or_else(|| {
            // It does one thing after another: what was asked last waits for
            // all before it, and only a host stuck in one of them is late.
            let since = since.map_or(host.heard, |since| since.max(host.heard));
            let late = since.elapsed() > OPEN_PATIENCE;
            late.then(|| Err(host.too_late()))
        })
    }

    /// The state a running node's plugin has now, as its own bytes.
    pub fn save(&mut self, node: &str) -> Result<Vec<u8>, String> {
        let (file, instance) = self.running(node)?;
        if !self.begun(node) {
            return Err(format!("node '{node}' is still opening: ask again"));
        }
        let process = self.processes.get_mut(&file).ok_or("no host")?;
        match process.ask(format!("state-get\t{instance}\n").as_bytes())? {
            Answer::Bytes(bytes) => Ok(bytes),
            Answer::Line(f) => Err(f.get(2).cloned().unwrap_or_default()),
        }
    }

    /// Ask a running node's plugin for the state it has now and go on: it
    /// comes with [`Hosts::take_states`]. Returns the instance asked.
    pub fn ask_state(&mut self, node: &str) -> Result<u32, String> {
        let (file, instance) = self.running(node)?;
        let process = self.processes.get_mut(&file).ok_or("no host")?;
        process.ask_later(
            format!("state-get\t{instance}\n").as_bytes(),
            Asked::State(instance),
        )?;
        Ok(instance)
    }

    /// The states that have come since they were asked for, by the instance
    /// asked. Hosts that have let their last plugins go end here.
    pub fn take_states(&mut self) -> Vec<(u32, Result<Vec<u8>, String>)> {
        let mut states = Vec::new();
        let nodes = &self.nodes;
        // One a node still waits for: it is taken when the node runs.
        let awaited = |i: u32| (nodes.values()).any(|n| n.instance == i && n.since.is_some());
        for process in self.processes.values_mut() {
            process.hear();
            for (what, answer) in std::mem::take(&mut process.came) {
                match (what, answer) {
                    (Asked::State(i), Ok(Answer::Bytes(bytes))) => states.push((i, Ok(bytes))),
                    (Asked::State(i), Ok(Answer::Line(f))) => {
                        states.push((i, Err(f.get(2).cloned().unwrap_or_default())));
                    }
                    (Asked::State(i), Err(why)) => states.push((i, Err(why))),
                    (Asked::Open(i) | Asked::Given(i), answer) if awaited(i) => {
                        process.came.push((what, answer));
                    }
                    // Its node went while it opened: nobody else takes the
                    // file away that its host has mapped by now.
                    (Asked::Open(i), _) => drop(std::fs::remove_file(process.region(i))),
                    _ => {}
                }
            }
        }
        for (mut process, since) in std::mem::take(&mut self.leaving) {
            process.hear();
            match !process.asked.is_empty() && since.elapsed() < LEAVES {
                true => self.leaving.push((process, since)),
                false => let_end(process, self.live),
            }
        }
        states
    }

    /// The patch is about to name `state`, which this instance gave of its
    /// own: it is not given it back, which would cut the sound it makes.
    pub fn holds(&mut self, node: &str, instance: u32, state: Blob) {
        if let Some(n) = self.nodes.get_mut(node)
            && n.instance == instance
            && n.status == Status::Running
        {
            n.own = Some(state);
            n.refused = false;
        }
    }

    /// Start a stopped node again, with the state and values the patch gives
    /// it. Its host is started anew, so the other nodes of the same plugin
    /// file start anew too.
    pub fn restart(&mut self, node: &str) -> Result<(), String> {
        let n = self
            .nodes
            .get(node)
            .ok_or_else(|| format!("node '{node}' is not a plugin"))?;
        let Some(file) = n.plugin.file.clone() else {
            return Err(format!(
                "node '{node}' cannot start: its plugin is missing here ({})",
                n.plugin.title()
            ));
        };
        if n.status == Status::Held {
            return Err(format!(
                "node '{node}' cannot start: its plugin is {} ({})",
                crate::HELD_BACK_WHY,
                n.plugin.title()
            ));
        }
        self.fallen.remove(&file);
        if let Some(process) = self.processes.remove(&file) {
            let_end(process, self.live);
        }
        for n in self.nodes.values_mut() {
            if n.plugin.file.as_ref() == Some(&file) {
                n.status = Status::Fresh;
                n.region = None;
            }
        }
        Ok(())
    }

    /// Start every plugin host anew, as [`Hosts::restart`] does for one:
    /// the nodes open again on [`Hosts::start`], at the rate given there.
    pub fn restart_all(&mut self) {
        for (_, process) in self.processes.drain() {
            let_end(process, self.live);
        }
        for n in self.nodes.values_mut() {
            if n.plugin.file.is_some() && n.status != Status::Held {
                n.status = Status::Fresh;
                n.region = None;
            }
        }
    }

    /// The plugins that were late for a block, `node:<times>` each.
    pub fn late(&self) -> String {
        let late = self.nodes.iter().filter(|(_, n)| n.late > 0);
        let mut late: Vec<_> = late.map(|(node, n)| format!("{node}:{}", n.late)).collect();
        late.sort();
        late.join(" ")
    }

    /// One line for each plugin node: how it stands.
    pub fn report(&self) -> Vec<String> {
        let mut lines: Vec<String> = self
            .nodes
            .iter()
            .map(|(node, n)| {
                let pid = n
                    .plugin
                    .file
                    .as_ref()
                    .and_then(|file| self.processes.get(file))
                    .map_or(0, |process| process.child.id());
                format!(
                    "plugin {node} {} {} latency={} blocks={} late={} pid={pid} editor={} confined={} {}",
                    n.kind,
                    match n.status {
                        Status::Fresh | Status::Opening => "starting",
                        // It still gets what the patch has for it.
                        Status::Running if n.state.is_none() => "starting",
                        Status::Running => "running",
                        Status::Stopped(_) => "stopped",
                        Status::Missing => "missing",
                        Status::Held => "held",
                    },
                    n.latency,
                    n.blocks,
                    n.late,
                    if n.editor { "open" } else { "closed" },
                    if n.confined { "yes" } else { "no" },
                    oj_core::Const::Text(match &n.status {
                        Status::Stopped(why) => why.clone(),
                        Status::Missing => format!("Missing: {}", n.plugin.title()),
                        Status::Held => format!("Held back in Safe Mode: {}", n.plugin.title()),
                        _ => n.plugin.title(),
                    })
                )
            })
            .collect();
        lines.sort();
        lines
    }

    /// How a node stands, if it is a plugin node.
    pub fn status(&self, node: &str) -> Option<&Status> {
        self.nodes.get(node).map(|n| &n.status)
    }

    /// Stop every node of a file's host, saying why once for each.
    fn stop_file(&mut self, file: &Path, why: &str) {
        if let Some(process) = self.processes.remove(file) {
            let_end(process, self.live);
        }
        let mut stopped: Vec<(String, String)> = Vec::new();
        for (node, n) in self.nodes.iter_mut() {
            if n.plugin.file.as_deref() == Some(file)
                && matches!(n.status, Status::Running | Status::Opening | Status::Fresh)
            {
                n.status = Status::Stopped(why.to_string());
                n.region = None;
                stopped.push((node.clone(), why.to_string()));
                self.latencies.push((node.clone(), 0));
            }
        }
        stopped.sort();
        if self.live && !stopped.is_empty() {
            let now = Instant::now();
            let times = (self.fallen.get(file))
                .filter(|f| now.saturating_duration_since(f.rises) < WELL)
                .map_or(0, |f| f.times);
            let wait = RISES.get(times).copied();
            let fallen = Fallen {
                times: times + 1,
                rises: now + Duration::from_millis(wait.unwrap_or_default()),
                waits: wait.is_some(),
            };
            self.fallen.insert(file.to_path_buf(), fallen);
        }
        self.stopped.extend(stopped);
    }

    /// The plugin files whose hosts ended a while ago and are to start again.
    pub fn due(&self) -> Vec<PathBuf> {
        let now = Instant::now();
        (self.fallen.iter())
            .filter(|(_, fallen)| fallen.waits && now >= fallen.rises)
            .map(|(file, _)| file.clone())
            .collect()
    }

    /// Start the hosts that are due again, with the states and the values the
    /// patch gives their nodes. `ahead` are the programs started for them;
    /// the patch plays on while the plugins open.
    pub fn rise(&mut self, ahead: Ahead, sample_rate: f32) {
        self.ahead = ahead.0;
        for file in self.due() {
            let fallen = self.fallen.get_mut(&file).expect("it is due");
            fallen.waits = false;
            for n in self.nodes.values_mut() {
                if n.plugin.file.as_ref() == Some(&file) && matches!(n.status, Status::Stopped(_)) {
                    n.status = Status::Fresh;
                    n.region = None;
                }
            }
        }
        self.start(sample_rate, false);
        self.drop_ahead();
    }

    fn stop_node(&mut self, node: &str, why: String) {
        if let Some(n) = self.nodes.get_mut(node) {
            n.status = Status::Stopped(why.clone());
            n.region = None;
            self.latencies.push((node.to_string(), 0));
        }
        self.stopped.push((node.to_string(), why));
    }

    /// Whether the host of a node is still there, still beating, and still
    /// getting through its blocks. A host whose beat has not moved for two
    /// seconds is taken to hang, and so is one that has held a block of
    /// this node for longer than [`Hosts::stall`]: its plugin is stuck in
    /// it, though the host's other threads go on.
    fn alive(&mut self, node: &str) -> Result<(), String> {
        let stall = self.stall;
        let Some(n) = self.nodes.get_mut(node) else {
            return Ok(());
        };
        let Some(file) = n.plugin.file.clone() else {
            return Ok(());
        };
        let Some(process) = self.processes.get_mut(&file) else {
            return Err("its plugin host is gone".to_string());
        };
        if let Some(why) = process.gone() {
            return Err(why);
        }
        if let Some(region) = &n.region {
            let beat = region.heartbeat();
            if beat != n.beat.0 {
                n.beat = (beat, Instant::now());
            } else if n.beat.1.elapsed() > Duration::from_secs(2) {
                return Err("its plugin host hung: it stopped beating for 2 s".to_string());
            }
            // The time first: a block that came back in time is then seen
            // as done, however late this thread looks.
            if n.posted.elapsed() > stall && region.done() != n.seq {
                return Err(format!(
                    "its plugin hung: a block did not come back in {} s",
                    stall.as_secs_f64()
                ));
            }
        }
        Ok(())
    }

    /// Open every node that has not opened yet. With `wait`, before time
    /// starts, until each is open, so that the engine knows each plugin's
    /// latency before the first block; without, while the patch plays on.
    /// A node that does not open is stopped, as it would be in its block.
    pub fn start(&mut self, sample_rate: f32, wait: bool) {
        let mut fresh: Vec<String> = self
            .nodes
            .iter()
            .filter(|(_, n)| n.status == Status::Fresh)
            .map(|(node, _)| node.clone())
            .collect();
        fresh.sort();
        for node in fresh {
            if self.nodes[&node].status != Status::Fresh {
                continue; // its host went down with another node's
            }
            let opened = match wait {
                true => self.open(&node, sample_rate),
                false => self.open_later(&node, sample_rate),
            };
            if let Err(why) = opened {
                self.fail_open(&node, why);
            }
            if let Some(n) = self.nodes.get_mut(&node) {
                n.first = wait;
            }
        }
    }

    /// A node did not open: stop its file's host when that is what went,
    /// else the node alone.
    fn fail_open(&mut self, node: &str, why: String) {
        let file = self.nodes[node].plugin.file.clone();
        let gone = file
            .as_ref()
            .and_then(|f| self.processes.get_mut(f))
            .and_then(Process::gone);
        match (gone, file) {
            (Some(why), Some(file)) => self.stop_file(&file, &why),
            _ => self.stop_node(node, why),
        }
    }

    /// A block an open plugin does not run: it is quiet, and is told of the
    /// keys let go of meanwhile with its next one.
    fn sit_out(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>) {
        if let Some(n) = self.nodes.get_mut(node)
            && let Some(input) = n.ports.notes.and_then(|at| step.ins.get(at))
        {
            for event in io.events(input) {
                if let Some((false, key, channel)) = key_of(event) {
                    n.let_go[channel as usize] |= 1 << key;
                }
            }
        }
        match self.nodes.get(node).is_some_and(|n| n.waiting) {
            true => self.even_out(node, step, io, Heard::Covered),
            false => self.even_out(node, step, io, Heard::Instead),
        }
    }

    /// Give a node's sound for this block: what its plugin made, which is on
    /// its outputs already, or what is heard in place of that. Where one
    /// follows the other in a patch that plays, it is a dip and no click.
    fn even_out(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>, heard: Heard) {
        if heard != Heard::Plugin {
            silence(step, io);
        }
        let Some(n) = self.nodes.get_mut(node) else {
            return;
        };
        even_out_node(n, self.live, self.max_block, step, io, heard);
    }

    /// Run one block of a plugin node.
    pub fn run(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>) {
        if self.post(node, step, io) {
            self.collect(node, step, io);
        }
    }

    /// Hand a plugin node its block. `true` when its plugin works on it now,
    /// for [`Hosts::collect`] to fetch; else the node is quiet this block.
    pub fn post(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>) -> bool {
        match self.posted(node, step, io) {
            Post::Works => true,
            Post::Quiet => {
                self.even_out(node, step, io, Heard::Instead);
                false
            }
            Post::SatOut => {
                self.sit_out(node, step, io);
                false
            }
        }
    }

    fn posted(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>) -> Post {
        // Fast path: steady running node with no pending state handshake and unchanged state blob.
        let needs_lifecycle = {
            let Some(n) = self.nodes.get(node) else {
                return Post::Quiet;
            };
            if n.status != Status::Running || n.since.is_some() {
                true
            } else {
                let given = io.blob(&step.ins[n.ports.state]);
                !n.state.as_ref().is_some_and(|had| Blob::ptr_eq(had, given))
            }
        };
        if needs_lifecycle {
            let n = &self.nodes[node];
            let instance = n.instance;
            let opened = match n.status {
                Status::Running => Ok(()),
                Status::Fresh if self.live => match self.open_later(node, io.sample_rate) {
                    Ok(()) => return Post::Quiet,
                    Err(why) => Err(why),
                },
                Status::Fresh => self.open(node, io.sample_rate),
                Status::Opening => match self.answered(node, Asked::Open(instance)) {
                    Some(answer) => self.opened(node, answer),
                    None => return Post::Quiet,
                },
                Status::Stopped(_) | Status::Missing | Status::Held => return Post::Quiet,
            };
            if let Err(why) = opened {
                self.fail_open(node, why);
                return Post::Quiet;
            }
            // A state it was given while the patch played on.
            if self.nodes[node].status == Status::Running && self.nodes[node].since.is_some() {
                let Some(answer) = self.answered(node, Asked::Given(instance)) else {
                    return Post::SatOut;
                };
                if let Err(why) = self.gave(node, answer)
                    && !self.not_given(node, &why)
                {
                    return Post::Quiet;
                }
            }
            // The state the patch gives the plugin, when it changed.
            let n = &self.nodes[node];
            let given = io.blob(&step.ins[n.ports.state]);
            let same = n.state.as_ref().is_some_and(|had| Blob::ptr_eq(had, given));
            if !same {
                let given = given.clone();
                let n = self.nodes.get_mut(node).expect("known");
                let takes = takes(&mut n.state, &mut n.own, &given);
                let gave = match takes {
                    true => Some(self.give_state(node, &given)),
                    false => None,
                };
                if let Some(n) = self.nodes.get_mut(node) {
                    n.first = false;
                }
                if let Some(gave) = gave {
                    if let Err(why) = gave
                        && !self.not_given(node, &why)
                    {
                        return Post::Quiet;
                    }
                    if self.nodes[node].since.is_some() {
                        return Post::SatOut;
                    }
                }
            }
        }
        let n = self.nodes.get_mut(node).expect("known");
        let Some(region) = &n.region else {
            return Post::Quiet;
        };
        let frames = io.frames.min(self.max_block);
        if n.waiting {
            if region.done() == n.seq {
                n.waiting = false;
                // The notes of the late block, or one would never end.
                if let Some(at) = n.ports.made {
                    n.made.take(io, step.outs[at], region, Some(0));
                }
            } else {
                n.late += 1;
                if let Err(why) = self.alive(node) {
                    let file = self.nodes[node].plugin.file.clone().expect("running");
                    self.stop_file(&file, &why);
                }
                return Post::SatOut;
            }
        }
        // Parameters that changed take their value on the first frame, or,
        // with `ramp` on, move to it over the block; notes come on their own
        // frames. The list is put in frame order before it is posted.
        n.events.clear();
        n.changes.clear();
        let ramp = n
            .ports
            .ramp
            .and_then(|at| step.ins.get(at))
            .is_some_and(|input| io.value(input) >= 0.5);
        for (k, (_, index)) in n.plugin.params.iter().enumerate() {
            let Some(input) = step.ins.get(n.ports.params + k) else {
                break;
            };
            let value = io.value(input);
            let gives = step.given.get(n.ports.params + k) == Some(&true);
            n.loose[k] &= !gives;
            if n.loose[k] {
                continue;
            }
            if let Some((given, when)) = n.held[k] {
                // The editor gave this value: the patch's is not sent over
                // it until it is the same, or for a moment at most.
                if value.to_bits() == given.to_bits() || when.elapsed() > HELD {
                    n.held[k] = None;
                } else {
                    continue;
                }
            }
            if value.to_bits() != n.sent[k].to_bits() {
                n.changes.push((*index, n.sent[k], value));
                n.sent[k] = value;
                n.owes |= !gives && n.state.as_ref().is_some_and(|s| !s.is_empty());
            }
        }
        if let Some(input) = n.ports.more.and_then(|at| step.ins.get(at)) {
            let given = io.blob(input);
            let same = n
                .more
                .as_ref()
                .is_some_and(|had| Blob::ptr_eq(had, given) || had[..] == given[..]);
            if !same {
                // Read only when it changes, which an edit does.
                let (wanted, unknown) = read_more(&n.plugin, given);
                n.wanted = wanted;
                // What it says no more is the plugin's own from now on.
                let wanted = &n.wanted;
                n.more_sent
                    .retain(|index, _| wanted.iter().any(|(i, _)| i == index));
                n.more = Some(given.clone());
                if !unknown.is_empty() {
                    self.notes.push(format!(
                        "node '{node}': its plugin has no parameter {} to reach by name",
                        unknown.join(", ")
                    ));
                }
            }
            for (index, value) in &n.wanted {
                let was = n.more_sent.get(index).copied().unwrap_or(f32::NAN);
                if value.to_bits() != was.to_bits() {
                    n.changes.push((*index, was, *value));
                    n.more_sent.insert(*index, *value);
                }
            }
        }
        if !n.changes.is_empty() {
            n.moved = Some(Instant::now());
        }
        let let_go: u32 = n.let_go.iter().map(|keys| keys.count_ones()).sum();
        let notes = n.ports.notes.map_or(0, |at| io.events(&step.ins[at]).len());
        let notes = notes + let_go as usize;
        let room = oj_wire::MAX_EVENTS.saturating_sub(notes);
        let ramps = |from: f32, to: f32| ramp && from.is_finite() && from != to;
        let ramped = n.changes.iter().filter(|c| ramps(c.1, c.2)).count();
        let each = match ramped {
            0 => 0,
            _ => (room.saturating_sub(n.changes.len() - ramped) / ramped).clamp(1, frames.max(1)),
        };
        for &(index, from, to) in &n.changes {
            if !ramps(from, to) {
                if n.events.len() < room {
                    n.events.push(param_event(0, index, to as f64));
                }
                continue;
            }
            // A straight line from the value before to the new one, which
            // it reaches on the last frame: on every frame when there is
            // room, else in as many even steps as there is.
            for k in 0..each {
                let frame = ((k + 1) * frames) / each - 1;
                let value = match frame + 1 == frames {
                    true => to as f64,
                    false => {
                        from as f64 + (to as f64 - from as f64) * (frame + 1) as f64 / frames as f64
                    }
                };
                if n.events.len() < room {
                    n.events.push(param_event(frame as u32, index, value));
                }
            }
        }
        for (channel, keys) in n.let_go.iter_mut().enumerate() {
            while *keys != 0 && n.events.len() < oj_wire::MAX_EVENTS {
                let key = keys.trailing_zeros();
                *keys &= *keys - 1;
                n.events.push(WireEvent {
                    frame: 0,
                    kind: wire::NOTE_OFF,
                    a: key,
                    b: channel as u32,
                    value: 0.0,
                });
            }
        }
        if let Some(at) = n.ports.notes {
            for event in io.events(&step.ins[at]) {
                if let Some((_, _, channel)) = key_of(event) {
                    n.channels |= 1 << channel;
                }
            }
            // Before the keys of the block, so that a key pressed on the
            // pedal is held by it.
            for (h, (.., hand)) in HANDS.into_iter().enumerate() {
                let Some(input) = n.ports.hands[h].and_then(|at| step.ins.get(at)) else {
                    continue;
                };
                let says = hand.says(io.value(input));
                for channel in 0..16 {
                    let heard = &mut n.hands[channel as usize][h];
                    let played = n.channels >> channel & 1 == 1;
                    if played && *heard != says && n.events.len() < oj_wire::MAX_EVENTS {
                        *heard = says;
                        n.events.push(WireEvent {
                            frame: 0,
                            kind: wire::MIDI,
                            a: hand.status(channel),
                            b: says.into(),
                            value: 0.0,
                        });
                    }
                }
            }
            for event in io.events(&step.ins[at]) {
                let Some((on, key, channel)) = key_of(event) else {
                    continue;
                };
                if n.events.len() == oj_wire::MAX_EVENTS {
                    if !on {
                        n.let_go[channel as usize] |= 1 << key;
                    }
                    continue;
                }
                n.events.push(WireEvent {
                    frame: event.frame,
                    kind: if on { wire::NOTE_ON } else { wire::NOTE_OFF },
                    a: key,
                    b: channel,
                    value: (event.data[1] >> 16) as f64 / 65535.0,
                });
            }
        }
        // In frame order, keeping the order of those on the same frame: a
        // sort that takes no memory.
        for i in 1..n.events.len() {
            let mut j = i;
            while j > 0 && n.events[j - 1].frame > n.events[j].frame {
                n.events.swap(j - 1, j);
                j -= 1;
            }
        }
        region.set_block(frames as u32, &n.events);
        let says = |k: usize, unsaid: f32| {
            let input = n.ports.song[k].and_then(|at| step.ins.get(at));
            input.map_or(unsaid, |input| io.value(input))
        };
        let song = oj_wire::Song {
            playing: says(0, 0.0) >= 0.5,
            beats: says(1, 0.0),
            bpm: says(2, 0.0),
            bar: says(3, 1.0),
            bar_start: says(4, 0.0),
            per_bar: says(5, 4.0),
            unit: says(6, 4.0),
        };
        region.set_song((song.bpm > 0.0).then_some(song));
        for channel in 0..n.plugin.ins as usize {
            match n.ports.audio {
                Some(at) if channel < n.plugin.main_in as usize => {
                    region.write_in(channel, io.channel(&step.ins[at], channel));
                }
                _ => region.write_in(channel, &self.zeros[..frames]),
            }
        }
        n.seq = n.seq.wrapping_add(1);
        n.blocks += 1;
        let seq = n.seq;
        let instance = n.instance;
        n.posted = Instant::now();
        region.post(seq);
        let host = n.plugin.file.as_ref().and_then(|f| self.processes.get(f));
        if let Some(door) = host.and_then(|p| p.door.as_ref()) {
            door.ring(instance);
        }
        if self.live {
            n.bring_first(host);
        }
        Post::Works
    }

    /// Fetch what the plugin of a node made of the block it was handed. One
    /// that is not done in time is let go for this block.
    pub fn collect(&mut self, node: &str, step: &Step, io: &mut oj_core::Io<'_>) {
        let (deadline, until, live, max_block) =
            (self.deadline, self.until, self.live, self.max_block);
        let frames = io.frames.min(max_block);
        // Fast path: single HashMap lookup when the plugin is running and already done
        // (common for parallel plugins #2..N that finished while #1 was collected).
        let Some(n) = self.nodes.get_mut(node) else {
            silence(step, io);
            return;
        };
        if n.status != Status::Running || n.region.is_none() {
            silence(step, io);
            even_out_node(n, live, max_block, step, io, Heard::Instead);
            return;
        }
        let seq = n.seq;
        let already_done = n.region.as_ref().is_some_and(|r| r.done() == seq);
        let done = if already_done {
            true
        } else if live {
            let patient = n.posted + deadline;
            let began = Instant::now();
            let done = n
                .region
                .as_ref()
                .expect("checked")
                .wait_done(seq, until.map_or(patient, |until| until.min(patient)));
            self.waited += began.elapsed();
            done
        } else {
            loop {
                let slice = Instant::now() + Duration::from_millis(50);
                let region = self.nodes[node].region.as_ref();
                if region.is_some_and(|r| r.wait_done(seq, slice)) {
                    break true;
                }
                if let Err(why) = self.alive(node) {
                    let file = self.nodes[node].plugin.file.clone().expect("running");
                    self.stop_file(&file, &why);
                    return self.even_out(node, step, io, Heard::Instead);
                }
            }
        };
        let n = self.nodes.get_mut(node).expect("known");
        if !done {
            n.waiting = true;
            n.late += 1;
            silence(step, io);
            even_out_node(n, live, max_block, step, io, Heard::Covered);
            if let Err(why) = self.alive(node) {
                let file = self.nodes[node].plugin.file.clone().expect("running");
                self.stop_file(&file, &why);
            }
            return;
        }
        let region = n.region.as_ref().expect("running");
        // Single-copy output transfer with branchless SIMD-friendly non-finite scan.
        for channel in 0..n.plugin.main_out as usize {
            let out = io.channel_out(step, 0, channel);
            let n_out = out.len().min(frames);
            let slice = &mut out[..n_out];
            region.read_out(channel, slice);
            let mut non_finite = false;
            for &s in slice.iter() {
                non_finite |= (s.to_bits() & 0x7f80_0000) == 0x7f80_0000;
            }
            if non_finite {
                for s in slice.iter_mut() {
                    if !s.is_finite() {
                        *s = 0.0;
                    }
                }
            }
        }
        let lost = region.status() == oj_wire::LOST;
        even_out_node(n, live, max_block, step, io, Heard::Plugin);
        if lost {
            let file = n.plugin.file.clone().expect("running");
            self.stop_file(&file, "its sound broke: it gave no numbers any more");
        }
    }
}

fn give_notes_node(n: &mut Node, step: &Step, io: &mut oj_core::Io<'_>, heard: Heard) {
    let Some(out) = n.ports.made.map(|at| step.outs[at]) else {
        return;
    };
    n.made.end_owed(io, out);
    let through = match heard {
        Heard::Covered => return,
        Heard::Plugin => false,
        Heard::Instead => true,
    };
    if through != n.made.through {
        n.made.end_all(io, out);
        n.made.through = through;
    }
    match (&n.region, n.ports.notes) {
        (Some(region), _) if !through => n.made.take(io, out, region, None),
        (_, Some(at)) if through => {
            for i in 0..io.events(&step.ins[at]).len() {
                let event = io.events(&step.ins[at])[i];
                n.made.give(io, out, event);
            }
        }
        _ => {}
    }
}

fn even_out_node(
    n: &mut Node,
    live: bool,
    max_block: usize,
    step: &Step,
    io: &mut oj_core::Io<'_>,
    heard: Heard,
) {
    give_notes_node(n, step, io, heard);
    if !live {
        return;
    }
    let covers = n.heard == Heard::Covered;
    let heard = match heard {
        // Late for longer than that.
        Heard::Covered if (covers && n.cover.is_over()) || n.heard == Heard::Instead => {
            Heard::Instead
        }
        heard => heard,
    };
    if n.heard != heard {
        n.cover.begin();
        n.heard = heard;
    }
    for frame in 0..io.frames.min(max_block) {
        for channel in 0..n.cover.channels {
            let out = io.channel_out(step, 0, channel).get_mut(frame);
            let ready = (out.as_deref().copied()).filter(|_| heard != Heard::Covered);
            let sample = n.cover.sample(channel, ready);
            if let Some(out) = out {
                *out = sample;
            }
        }
    }
}

/// A parameter's change, as the host takes it.
fn param_event(frame: u32, index: u32, value: f64) -> WireEvent {
    WireEvent {
        frame,
        kind: wire::PARAM,
        a: index,
        b: 0,
        value,
    }
}

/// What a `more` text asks of a plugin: `name=value` pairs, one a line or
/// split by `;`, where the name is a parameter's (as a port would be
/// named, or as the plugin says it) or its index. A parameter that has a
/// port is set by its port, not here. Returns the values by index and the
/// names that are no parameter of the plugin's.
pub fn read_more(plugin: &Plugin, text: &[u8]) -> (Vec<(u32, f32)>, Vec<String>) {
    let text = String::from_utf8_lossy(text);
    let (mut wanted, mut unknown) = (Vec::new(), Vec::new());
    for pair in text.split([';', '\n']) {
        let pair = pair.trim();
        let Some((name, value)) = pair.split_once('=') else {
            if !pair.is_empty() {
                unknown.push(format!("'{pair}'"));
            }
            continue;
        };
        let (name, value) = (name.trim(), value.trim().parse::<f32>());
        let index = plugin
            .others
            .iter()
            .find(|(other, i)| {
                *other == name || *other == port_name(name) || name.parse() == Ok(*i)
            })
            .map(|(_, i)| *i);
        match (index, value) {
            (Some(index), Ok(value)) if value.is_finite() => {
                wanted.retain(|(i, _)| *i != index);
                wanted.push((index, value));
            }
            _ => unknown.push(format!("'{pair}'")),
        }
    }
    (wanted, unknown)
}

/// The key an event presses (`true`) or lets go of, and its channel: none
/// for an event that is no note.
fn key_of(event: &oj_core::Event) -> Option<(bool, u32, u32)> {
    let first = event.data[0];
    let on = match (first >> 28, first >> 20 & 0xf) {
        (0x4, 0x9) => true,
        (0x4, 0x8) => false,
        _ => return None,
    };
    Some((on, first >> 8 & 0x7f, first >> 16 & 0xf))
}

/// A key pressed or let go of, as the engine's events say it.
fn note_event(frame: u32, on: bool, key: u32, channel: u32, velocity: f64) -> oj_core::Event {
    let status = if on { 0x4090_0000 } else { 0x4080_0000 };
    // A press of no strength at all would be a letting go in older MIDI.
    let velocity = match on {
        true => ((velocity.clamp(0.0, 1.0) * 65535.0).round() as u32).max(1),
        false => 0,
    };
    oj_core::Event {
        frame,
        data: [status | channel << 16 | key << 8, velocity << 16, 0],
    }
}

/// How a status reads.
fn describe(status: &Status) -> String {
    match status {
        Status::Fresh | Status::Opening => "it has not started yet".to_string(),
        Status::Running => "running".to_string(),
        Status::Stopped(why) => format!("stopped: {why}"),
        Status::Missing => "its plugin is missing here".to_string(),
        Status::Held => format!("its plugin is {}", crate::HELD_BACK_WHY),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plugin_is_not_given_back_what_it_gave_itself() {
        let blob = |bytes: &[u8]| Blob::from(bytes);
        // An edit between: the patch gives an empty state, or the old one
        // read again, before it names the plugin's own.
        for before in [&b""[..], b"old"] {
            let (mut state, mut own) = (Some(blob(before)), Some(blob(b"own")));
            assert!(!takes(&mut state, &mut own, &blob(before)));
            assert!(!takes(&mut state, &mut own, &blob(b"own")));
            // Named once, it is a state like any other: undone and made
            // again, the plugin takes each.
            assert!(takes(&mut state, &mut own, &blob(b"old")));
            assert!(takes(&mut state, &mut own, &blob(b"own")));
        }
        // Another came first: the plugin's own is what it held before.
        let (mut state, mut own) = (None, Some(blob(b"own")));
        assert!(takes(&mut state, &mut own, &blob(b"other")));
        assert!(takes(&mut state, &mut own, &blob(b"own")));
    }

    #[test]
    fn parameter_names_become_port_names() {
        assert_eq!(port_name("Cutoff Freq (Hz)"), "cutoff_freq_hz");
        assert_eq!(port_name("  "), "");
        assert_eq!(kind_id("clap", "com.u-he.Diva"), "clap.com.u-he.Diva");
        assert_eq!(kind_id("clap", "a b/c"), "clap.a-b-c");
    }

    #[test]
    fn a_probe_becomes_a_manifest_the_core_reads() {
        let text = "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t4\t2\t0\taudio-effect\n\
                    param\t0\t7\t32\t0\t1\t0.5\t\tMix\n\
                    param\t1\t8\t36\t0\t1\t0.5\t\tHidden\n\
                    param\t2\t9\t32\t20\t20000\t1000\tHz\tAudio\n\
                    param\t3\t10\t32\t1\t1\t1\t\tFlat\n\
                    end\n";
        let found = parse_probe(text, Path::new("/x/verb.clap")).unwrap();
        let (manifest, plugin) = manifest(&found[0], None);
        let spec = oj_core::parse_kind(&manifest).unwrap();
        assert_eq!(spec.id, "clap.com.acme.verb");
        let names: Vec<&str> = spec.ins.iter().map(|p| p.name.as_str()).collect();
        // The hidden parameter and the one with no range are not ports, and
        // a parameter called "Audio" does not take the audio port's name.
        let song = SONG.map(|(port, ..)| port);
        let (host, own) = names.split_at(3 + song.len());
        assert_eq!(host[..3], ["audio", "state", "ramp"]);
        assert_eq!(host[3..], song);
        assert_eq!(own, ["mix", "audio_2", "on"]);
        assert_eq!(
            plugin.params,
            [("mix".to_string(), 0), ("audio_2".to_string(), 2)]
        );
        assert_eq!(spec.outs[0].fail, oj_core::Fail::Bypass);
        assert_eq!(spec.ins[host.len() + 1].unit, "Hz");
        assert_eq!(Plugin::parse(&plugin.text(true)).unwrap(), plugin);
        let kept = Plugin::parse(&plugin.text(false)).unwrap();
        assert_eq!(kept.file, None);
        assert!(parse_probe("plugin\tx", Path::new("/x")).is_err());
        assert!(parse_probe("", Path::new("/x")).is_err(), "no end line");
    }

    #[test]
    fn a_parameter_named_like_the_song_is_not_taken_for_it() {
        let text = "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t4\t2\t0\taudio-effect\n\
                    param\t0\t7\t32\t0\t1\t0.5\t\tUnit\n\
                    end\n";
        let found = parse_probe(text, Path::new("/x/verb.clap")).unwrap();
        let (now, mut plugin) = manifest(&found[0], None);
        // As it was made before plugins were told of the meter.
        let before: String = (now.split_inclusive('\n'))
            .filter(|line| !line.contains(" song_unit "))
            .collect::<String>()
            .replace(" unit ", " song_unit ");
        plugin.params[0].0 = "song_unit".to_string();
        plugin.file = None;
        let spec = oj_core::parse_kind(&before).unwrap();
        // Its own, before the switch every effect has.
        assert_eq!(spec.ins[spec.ins.len() - 2].name, "song_unit");
        let mut hosts = Hosts::new(64);
        hosts.prepare(&[("p".to_string(), spec.id.clone(), plugin, &spec)]);
        let ports = &hosts.nodes["p"].ports;
        assert_eq!(ports.params, spec.ins.len() - 2);
        assert_eq!(ports.song.iter().filter(|at| at.is_some()).count(), 6);
        assert_eq!(ports.song[6], None);
    }

    #[test]
    fn a_plugin_manifest_that_says_host_is_refused() {
        let text = "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t4\t2\t0\taudio-effect\nend\n";
        let found = parse_probe(text, Path::new("/x/verb.clap")).unwrap();
        let (manifest, plugin) = manifest(&found[0], None);
        let base = std::env::temp_dir().join(format!("oj-host-{}", std::process::id()));
        let dir = base.join("clap.com.acme.verb");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(PLUGIN_FILE), plugin.text(true)).unwrap();
        std::fs::write(dir.join("kind.oj"), &manifest).unwrap();
        assert!(read_kind(&dir).is_ok());
        std::fs::write(dir.join("kind.oj"), format!("{manifest}host\n")).unwrap();
        let said = read_kind(&dir).unwrap_err();
        assert!(said.contains("'host'"), "{said}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_choice_of_ports_follows_the_parameter_and_not_its_place() {
        let probe = |first: (u32, &str), second: (u32, &str)| {
            format!(
                "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t4\t2\t0\taudio-effect\n\
                 param\t0\t{}\t32\t0\t1\t0.5\t\t{}\n\
                 param\t1\t{}\t32\t0\t1\t0.5\t\t{}\n\
                 end\n",
                first.0, first.1, second.0, second.1
            )
        };
        let base = std::env::temp_dir().join(format!("oj-chosen-{}", std::process::id()));
        let (index, kept) = (base.join("index"), base.join("kept"));
        let kind = "clap.com.acme.verb";
        for dir in [&index, &kept] {
            std::fs::create_dir_all(dir.join(kind)).unwrap();
        }
        // Saved with Drive second; installed now with Drive first.
        std::fs::write(
            kept.join(kind).join(PARAMS_FILE),
            probe((7, "Mix"), (8, "Drive")),
        )
        .unwrap();
        std::fs::write(kept.join(kind).join(PORTS_FILE), "# by index\n1\n").unwrap();
        std::fs::write(
            index.join(kind).join(PARAMS_FILE),
            probe((8, "Drive"), (7, "Mix")),
        )
        .unwrap();
        let roots = [index.clone(), kept.clone()];
        let (_, _, plugin) = chosen_kind(&roots, kind, None).unwrap().unwrap();
        assert_eq!(plugin.params, [("drive".to_string(), 0)]);
        // An update that took Drive away: said, not another taken for it.
        std::fs::write(
            index.join(kind).join(PARAMS_FILE),
            probe((7, "Mix"), (9, "Tone")),
        )
        .unwrap();
        let said = chosen_kind(&roots, kind, None).unwrap().unwrap_err();
        assert!(said.contains("no such parameter"), "{said}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn hiding_a_control_renames_no_other() {
        let text = "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t4\t2\t0\taudio-effect\n\
                    param\t0\t7\t32\t0\t1\t0.5\t\tMix\n\
                    param\t1\t8\t32\t0\t1\t0.5\t\tMix\n\
                    end\n";
        let found = parse_probe(text, Path::new("/x/verb.clap")).unwrap();
        let (_, both) = manifest(&found[0], None);
        assert_eq!(
            both.params,
            [("mix".to_string(), 0), ("mix_2".to_string(), 1)]
        );
        // Only the second a port: it keeps its name, and the first keeps
        // its own in `more`.
        let (_, second) = manifest(&found[0], Some(&[1]));
        assert_eq!(second.params, [("mix_2".to_string(), 1)]);
        assert_eq!(second.others, [("mix".to_string(), 0)]);
    }

    #[test]
    fn a_probe_names_the_format_of_each_plugin() {
        let text = "plugin\tdigital-suburban.dexed\tDexed\tDigital Suburban\t1\t0\t2\t0\t2\t1\tinstrument synthesizer\tvst3\n\
                    param\t0\t2029770765\t0\t0\t1\t1\t\tCutoff\n\
                    end\n";
        let found = parse_probe(text, Path::new("/x/Dexed.vst3")).unwrap();
        let (manifest, plugin) = manifest(&found[0], None);
        let spec = oj_core::parse_kind(&manifest).unwrap();
        assert_eq!(spec.id, "vst3.digital-suburban.dexed");
        assert_eq!(plugin.format, "vst3");
        assert!(plugin.instrument && plugin.notes);
        assert_eq!(Plugin::parse(&plugin.text(true)).unwrap(), plugin);
        // A host from before the field said CLAP; a format no build knows
        // is refused rather than taken for another.
        let old = "plugin\tcom.acme.verb\tVerb\tAcme\t0\t2\t2\t2\t2\t0\taudio-effect\nend\n";
        let found = parse_probe(old, Path::new("/x/verb.clap")).unwrap();
        assert_eq!(found[0].plugin.format, "clap");
        let odd = old.replace("effect\n", "effect\tvst9\n");
        assert!(parse_probe(&odd, Path::new("/x/verb.clap")).is_err());
    }

    #[test]
    fn a_scan_looks_for_the_formats_the_host_hosts() {
        let base = std::env::temp_dir().join(format!("oj-formats-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // A VST3 is a bundle: the scan takes the folder and does not look in.
        let bundle = base.join("Synth.vst3/Contents/x86_64-linux");
        std::fs::create_dir_all(&bundle).unwrap();
        std::fs::write(bundle.join("Synth.so"), b"one").unwrap();
        std::fs::create_dir_all(base.join("deeper")).unwrap();
        std::fs::write(base.join("deeper/Verb.clap"), b"").unwrap();
        std::fs::write(base.join("notes.txt"), b"").unwrap();
        let found = |formats: &[&str]| {
            let formats: Vec<String> = formats.iter().map(|f| f.to_string()).collect();
            let (mut out, mut unread) = (Vec::new(), Vec::new());
            candidates(&base, &formats, 0, &mut out, &mut unread);
            assert!(unread.is_empty(), "{unread:?}");
            let names: Vec<String> = out
                .iter()
                .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
                .collect();
            names
        };
        assert_eq!(found(&["clap"]), ["Verb.clap"]);
        assert_eq!(found(&["clap", "vst3"]), ["Synth.vst3", "Verb.clap"]);
        assert_eq!(ending("au").is_some(), cfg!(target_os = "macos"));
        // A file replaced inside the bundle changes its stamp.
        let before = stamp(&base.join("Synth.vst3"));
        std::fs::write(bundle.join("Synth.so"), b"two and more").unwrap();
        assert_ne!(stamp(&base.join("Synth.vst3")), before);
        // A file of the same size whose time changes, though another
        // entry's time is later, changes it too; nothing changed, nothing
        // does.
        let at = |name: &str, secs: u64| {
            std::fs::File::options()
                .write(true)
                .open(bundle.join(name))
                .unwrap()
                .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
                .unwrap();
        };
        std::fs::write(bundle.join("Other.so"), b"same").unwrap();
        at("Synth.so", 100);
        at("Other.so", 200);
        let before = stamp(&base.join("Synth.vst3"));
        assert_eq!(stamp(&base.join("Synth.vst3")), before);
        at("Synth.so", 150);
        assert_ne!(stamp(&base.join("Synth.vst3")), before);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn parallel_scan_preserves_deterministic_precedence_and_warm_cache() {
        use std::os::unix::fs::PermissionsExt;

        let base = std::env::temp_dir().join(format!(
            "oj-par-scan-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let plug_dir = base.join("plugs");
        let index = base.join("index");
        let host = base.join("mock-host.sh");
        std::fs::create_dir_all(&plug_dir).unwrap();

        // Create 8 plugin files: two duplicate-id files (01_dup wins over 08_dup),
        // one bad file (quarantined), and 5 unique plugins.
        for name in [
            "01_dup.clap",
            "02_a.clap",
            "03_b.clap",
            "04_c.clap",
            "05_d.clap",
            "06_e.clap",
            "07_bad.clap",
            "08_dup.clap",
        ] {
            std::fs::write(plug_dir.join(name), name).unwrap();
        }

        // Mock oj-plughost script: handles formats, probe, and sounds.
        // 01_dup sleeps slightly longer than 08_dup to verify first-file-wins order
        // even when a later file finishes probing first in parallel!
        let script = r#"#!/bin/sh
cmd="$1"
file="$2"
name="$(basename "$file" .clap)"
if [ "$cmd" = "formats" ]; then
    echo "clap"
    exit 0
fi
if [ "$cmd" = "probe" ]; then
    case "$name" in
        01_dup)
            sleep 0.06
            printf 'plugin\tcom.test.dup\tDupFirst\tAcme\t0\t2\t2\t2\t2\t0\taudio-effect\tclap\t0\nend\n'
            exit 0
            ;;
        08_dup)
            printf 'plugin\tcom.test.dup\tDupSecond\tAcme\t0\t2\t2\t2\t2\t0\taudio-effect\tclap\t0\nend\n'
            exit 0
            ;;
        07_bad)
            printf 'failed\tbroken binary\n'
            exit 1
            ;;
        *)
            printf 'plugin\tcom.test.%s\tPlug_%s\tAcme\t1\t0\t2\t0\t2\t1\tinstrument\tclap\t0\nend\n' "$name" "$name"
            exit 0
            ;;
    esac
fi
if [ "$cmd" = "sounds" ]; then
    case "$name" in
        01_dup)
            printf 'none\nend\n'
            ;;
        *)
            printf 'sound\tcom.test.%s\t\t\tWarm %s\tPads Acme\nend\n' "$name" "$name"
            ;;
    esac
    exit 0
fi
exit 2
"#;
        std::fs::write(&host, script).unwrap();
        let mut perms = std::fs::metadata(&host).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&host, perms).unwrap();

        // Cold parallel scan.
        let cold = scan(std::slice::from_ref(&plug_dir), &index, &host).unwrap();
        assert_eq!(cold.probed, 8);
        assert_eq!(cold.known, 0);
        assert_eq!(cold.quarantined.len(), 1);
        assert_eq!(cold.kinds.len(), 6);
        let dup = cold
            .kinds
            .iter()
            .find(|(id, _)| id == "clap.com.test.dup")
            .unwrap();
        assert_eq!(
            dup.1.name, "DupFirst",
            "lexicographically earlier file must win even when finishing slower in parallel"
        );

        // Warm cached scan: zero re-probes, identical kinds and quarantine.
        let warm = scan(std::slice::from_ref(&plug_dir), &index, &host).unwrap();
        assert_eq!(warm.probed, 0);
        assert_eq!(warm.known, 8);
        assert_eq!(warm.quarantined.len(), 1);
        assert_eq!(warm.kinds, cold.kinds);

        // Parallel preset discovery (`read_sounds`).
        read_sounds(&index, &host, &warm.kinds).unwrap();
        let found_sounds = sounds(&index);
        assert_eq!(found_sounds.len(), 5);
        assert!(found_sounds.iter().any(|s| s.name == "Warm 02_a"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
