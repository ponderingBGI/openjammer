//! Kind manifests: what a type of node looks like from outside.

use crate::text::{is_name, key_value, number, words, Error};
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// How data moves through a port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    /// Dense samples on every tick of the clock, such as audio.
    Stream,
    /// One number where the latest value wins, such as a slider or a level.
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

    /// The types a port of this flow may carry today.
    pub fn types(self) -> &'static [&'static str] {
        match self {
            Flow::Stream => &["audio"],
            Flow::Value => &["number"],
            Flow::Event => &["note", "trigger"],
        }
    }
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
    /// What the data is: `audio`, `number`, `note` or `trigger`. A wire joins
    /// two ports of the same flow and the same type.
    pub ty: String,
    /// Value an unwired value input starts with.
    pub default: f32,
    /// Lowest value the kind accepts. The engine clamps to it.
    pub min: f32,
    /// Highest value the kind accepts. The engine clamps to it.
    pub max: f32,
    /// Unit shown beside the control, such as `Hz` or `s`. May be empty.
    pub unit: String,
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
}

/// The kinds a patch may use, by id.
pub type Kinds = BTreeMap<String, KindSpec>;

/// Parse a manifest.
///
/// ```text
/// kind audio.lowpass
/// in  audio  stream
/// in  cutoff value default=1000 min=20 max=20000 unit=Hz
/// out audio  stream
/// ```
///
/// A port line is `in|out <name> <flow> [<type>] [key=value ...]`. The type
/// may be left out for a stream (`audio`) and a value (`number`); an event
/// port names its type, `note` or `trigger`.
///
/// Every problem in the text is returned, not only the first.
pub fn parse_kind(text: &str) -> Result<KindSpec, Vec<Error>> {
    let mut id = None;
    let mut ins: Vec<PortSpec> = Vec::new();
    let mut outs: Vec<PortSpec> = Vec::new();
    let mut errors = Vec::new();
    let mut own_clock = false;
    for (i, line) in text.lines().enumerate() {
        let w = words(line);
        let Some(&head) = w.first() else { continue };
        let result = match head {
            "clock" => match w.as_slice() {
                [_, "own"] => {
                    own_clock = true;
                    Ok(())
                }
                [_, "job"] => Err(Error::new("job kinds are designed but not built yet")),
                _ => Err(Error::new("expected: clock own")),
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
                "unknown statement '{other}' (expected kind, clock, in or out)"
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
    match (id, errors.is_empty()) {
        (Some(id), true) => Ok(KindSpec {
            id,
            ins,
            outs,
            own_clock,
        }),
        _ => Err(errors),
    }
}

fn port(w: &[&str]) -> Result<PortSpec, Error> {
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
        Some(ty) if flow.types().contains(&ty) => ty,
        Some(ty) => {
            return Err(Error::new(format!(
                "port '{name}': {} {} port cannot have type '{ty}' (expected {})",
                if flow == Flow::Event { "an" } else { "a" },
                flow.name(),
                flow.types().join(" or ")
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
        default: 0.0,
        min: f32::NEG_INFINITY,
        max: f32::INFINITY,
        unit: String::new(),
    };
    for word in keys {
        let (k, v) = key_value(word)
            .ok_or_else(|| Error::new(format!("expected key=value, found '{word}'")))?;
        let num =
            || number(v).ok_or_else(|| Error::new(format!("'{k}' needs a number, found '{v}'")));
        match k {
            "default" => p.default = num()?,
            "min" => p.min = num()?,
            "max" => p.max = num()?,
            "unit" => p.unit = v.to_string(),
            other => {
                return Err(Error::new(format!(
                    "unknown key '{other}' (expected default, min, max or unit)"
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
    if p.default < p.min || p.default > p.max {
        return Err(Error::new(format!(
            "port '{name}': default is outside min..max"
        )));
    }
    Ok(p)
}
