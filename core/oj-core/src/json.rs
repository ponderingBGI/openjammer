//! A kind as JSON, for interfaces: the fields that the manifest alone
//! decides. The `oj` host adds what only it knows (where the kind lies,
//! whether it is shipped or pinned, a plugin's details); a page that holds
//! the core adds what it knows. Both say the ports the same way, so one
//! interface reads either.

use crate::kind::{Fail, Flow, KindSpec, PortSpec};
use crate::text::Const;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write as _;

/// `text` as a JSON string, quotes included.
pub fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The ports of a list, as the items of a JSON array (without its
/// brackets). `outputs` says whether they are outputs, which say what
/// they do on failure.
pub fn ports(list: &[PortSpec], outputs: bool) -> String {
    let items: Vec<String> = list.iter().map(|p| port(p, outputs)).collect();
    items.join(",")
}

fn port(p: &PortSpec, output: bool) -> String {
    let mut s = String::new();
    let _ = write!(
        s,
        "{{\"name\":{},\"flow\":\"{}\",\"type\":{}",
        quote(&p.name),
        p.flow.name(),
        quote(&p.ty)
    );
    if p.flow == Flow::Value {
        let _ = match &p.default {
            Const::Number(v) => write!(s, ",\"default\":{v}"),
            Const::Colour([r, g, b, a]) => write!(s, ",\"default\":[{r},{g},{b},{a}]"),
            Const::Text(text) => write!(s, ",\"default\":{}", quote(text)),
            // A manifest cannot name stored bytes.
            Const::Nothing | Const::Blob { .. } => write!(s, ",\"default\":null"),
        };
        if p.min.is_finite() {
            let _ = write!(s, ",\"min\":{}", p.min);
        }
        if p.max.is_finite() {
            let _ = write!(s, ",\"max\":{}", p.max);
        }
        if !p.unit.is_empty() {
            let _ = write!(s, ",\"unit\":{}", quote(&p.unit));
        }
        if !p.choices.is_empty() {
            let list: Vec<String> = p.choices.iter().map(|c| quote(c)).collect();
            let _ = write!(s, ",\"choices\":[{}]", list.join(","));
        }
        if let Some(step) = p.step {
            let _ = write!(s, ",\"step\":{step}");
        }
        if p.own {
            s.push_str(",\"own\":true");
        }
        if p.offset {
            s.push_str(",\"offset\":true");
        }
    }
    if !p.formats.is_empty() {
        let list: Vec<String> = p.formats.iter().map(|f| quote(f)).collect();
        let _ = write!(s, ",\"formats\":[{}]", list.join(","));
    }
    if !p.follows.is_empty() {
        let _ = write!(s, ",\"as\":{}", quote(&p.follows.join(",")));
    }
    if let Some((kind, port)) = &p.shared {
        let _ = write!(s, ",\"from\":{}", quote(&alloc::format!("{kind}.{port}")));
    }
    if !p.inner.is_empty() {
        let leads: Vec<String> = p
            .inner
            .iter()
            .map(|r| quote(&alloc::format!("{r}")))
            .collect();
        let _ = write!(s, ",\"inside\":[{}]", leads.join(","));
    }
    if output {
        let fail = match p.fail {
            Fail::Zero => "zero",
            Fail::Hold => "hold",
            Fail::Bypass => "bypass",
        };
        let _ = write!(s, ",\"fail\":\"{fail}\"");
    }
    s.push('}');
    s
}

/// What the manifest says of the kind besides its ports, as JSON fields
/// that each start with a comma: its clock, whether it is made of a patch,
/// what it converts, its limits, and the outside services a worker sends to
/// and what its runs cost. A worker's command and needs are left to the
/// host, which knows whether it is allowed.
pub fn traits(spec: &KindSpec) -> String {
    let mut more = String::new();
    if spec.own_clock {
        more.push_str(",\"clock\":\"own\"");
    }
    if spec.job {
        more.push_str(",\"clock\":\"job\"");
    }
    if spec.patch.is_some() {
        more.push_str(",\"patch\":true");
    }
    if let Some((ty, from, to)) = &spec.converts {
        let _ = write!(
            more,
            ",\"converts\":[{},{},{}]",
            quote(ty),
            quote(from),
            quote(to)
        );
    }
    if let Some(seconds) = spec.time_limit {
        let _ = write!(more, ",\"time\":{seconds}");
    }
    if let Some(mebibytes) = spec.memory_limit {
        let _ = write!(more, ",\"memory\":{mebibytes}");
    }
    if !spec.sends.is_empty() {
        let sends: Vec<String> = spec.sends.iter().map(|s| quote(s)).collect();
        let _ = write!(more, ",\"sends\":[{}]", sends.join(","));
    }
    if let Some(costs) = &spec.costs {
        let _ = write!(more, ",\"costs\":{}", quote(costs));
    }
    if spec.switched {
        more.push_str(",\"switched\":true");
    }
    if spec.resume {
        more.push_str(",\"resume\":true");
    }
    more
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_kind;

    #[test]
    fn ports_and_traits_read_as_the_manifest_says() {
        let kind = parse_kind(
            "kind t.one\nclock job\nlimit time 2\nin freq value default=220 min=20 max=20000 unit=Hz\nin name value text default=\"a \\\"b\\\"\"\nout level value fail=hold",
        )
        .unwrap();
        assert_eq!(
            ports(&kind.ins, false),
            "{\"name\":\"freq\",\"flow\":\"value\",\"type\":\"number\",\"default\":220,\"min\":20,\"max\":20000,\"unit\":\"Hz\"},\
             {\"name\":\"name\",\"flow\":\"value\",\"type\":\"text\",\"default\":\"a \\\"b\\\"\"}"
        );
        // A job has `busy` and `progress` after the outputs its manifest lists.
        assert!(ports(&kind.outs, true).starts_with("{\"name\":\"level\""));
        assert!(ports(&kind.outs, true).contains(",\"fail\":\"hold\"}"));
        assert_eq!(traits(&kind), ",\"clock\":\"job\",\"time\":2");
    }

    #[test]
    fn a_port_says_its_choices_and_its_step() {
        let kind = parse_kind(
            "kind t.two\nin loop value default=0 min=0 max=1 choices=off,on\nin fit value text default=\"contain\" choices=contain,cover\nin octaves value default=1 min=1 max=4 step=1\nout same value choices=no,yes",
        )
        .unwrap();
        let ins = ports(&kind.ins, false);
        assert!(
            ins.contains("\"max\":1,\"choices\":[\"off\",\"on\"]}"),
            "{ins}"
        );
        assert!(
            ins.contains("\"default\":\"contain\",\"choices\":[\"contain\",\"cover\"]}"),
            "{ins}"
        );
        assert!(ins.contains("\"max\":4,\"step\":1}"), "{ins}");
        assert!(ports(&kind.outs, true).contains("\"choices\":[\"no\",\"yes\"]"));
    }

    #[test]
    fn a_quote_escapes_what_json_must() {
        assert_eq!(quote("a\"b\\c\n"), "\"a\\\"b\\\\c\\u000a\"");
    }
}
