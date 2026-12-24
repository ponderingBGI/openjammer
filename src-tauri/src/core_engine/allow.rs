//! Allow a generator from the app: the one yes a worker kind needs, given in
//! a dialog of the system's own, never on the page.
//!
//! A worker kind (`picture.codex`, `picture.comfyui`, ...) runs a program on
//! this computer and may send the person's words somewhere, so the engine runs
//! it only once the person allowed that exact version (`oj grant`). In the app
//! that yes is asked here:
//!
//! 1. The page names a kind and the patch its engine serves; both are checked
//!    against the engine the app started itself (the patch it serves, the
//!    kinds `oj` finds for it with the engine's own environment).
//! 2. `oj grant <kind> <patch> --show --json` says what the kind is: its
//!    folder, its program line, what it needs, where it sends, what it costs,
//!    and the hash of this version. It allows nothing.
//! 3. The dialog's words are built from that answer alone ([`dialog`]), never
//!    from words the page passed, and shown by the system ([`Ask`]), which no
//!    script in the webview can draw over or click.
//! 4. On a yes, `oj grant <kind> <patch> --json --version <hash shown>`:
//!    the same program writes the same line `oj grant` in a terminal writes,
//!    and refuses when the kind's folder changed since it was shown.
//!
//! The served engine watches the grants file and says `allowed <kind>`; the
//! page learns it from the kinds listing, as after `oj grant` in a terminal.
//!
//! A written kind (`made.<name>`, a `kind.sig` the app wrote with
//! [`super::write::write_kind`]) is allowed the same way ([`allow_written`]):
//! the page names only the kind, `oj grant --show --json` says it is written
//! (`"written":true`), and the dialog says so in words of its own
//! ([`written_dialog`]). The worker path refuses a written kind and the
//! written path refuses anything else, so neither dialog speaks for the
//! other sort.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// What the dialog says: its title and at most four short lines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dialog {
    pub title: String,
    pub lines: Vec<String>,
}

impl Dialog {
    /// The lines as one message, a line each.
    pub fn message(&self) -> String {
        self.lines.join("\n")
    }
}

/// The yes or no: the system's dialog in the app, an answer given in tests.
pub trait Ask {
    /// Show the dialog and wait for the answer: `true` is Allow.
    fn ask(&self, dialog: &Dialog) -> bool;
}

/// A yes this quick was not given to the words: a held Enter repeating into
/// the dialog, or a click meant for the page the dialog came up under. It is
/// taken as no; asking again shows the dialog again.
pub const QUICKEST_YES: Duration = Duration::from_millis(700);

/// One dialog at a time: a page that asks again while one is open is refused,
/// so it cannot stack dialogs for a hurried click.
static ASKING: AtomicBool = AtomicBool::new(false);

/// What came of asking: the page makes the picture an Allow was pressed for
/// only on [`Said::Yes`], the person's own yes to this dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Said {
    /// The person said yes in the dialog, and the kind is allowed now.
    Yes,
    /// Allowed already (in a terminal, another window) or nothing to allow:
    /// no dialog was shown, so no yes was given to it.
    Already,
    /// The person said no, or answered too quickly to have read it.
    No,
}

/// What `oj grant --show --json` (and `--json`) says of a kind.
#[derive(Debug, Clone, Default, serde::Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Shown {
    pub kind: String,
    /// `false` for a kind that runs in the sandbox: there is nothing to allow
    /// unless it is [`Shown::written`].
    pub worker: Option<bool>,
    /// A written kind (`made.<name>`, a `kind.sig`): it runs in the sandbox,
    /// and only once this version of it is allowed.
    pub written: bool,
    pub version: String,
    pub dir: String,
    pub program: String,
    pub needs: Vec<Need>,
    pub sends: Vec<String>,
    pub costs: Option<String>,
    pub allowed: bool,
}

/// One `needs` line of a kind.
#[derive(Debug, Clone, Default, serde::Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Need {
    pub what: String,
    pub detail: String,
}

/// A kind id as the engine takes a name (`is_name` in
/// `core/oj-core/src/text.rs`: ASCII letters, digits, `.`, `_`, `-`, of any
/// length), and not starting with `-` or `.`, so never an option and never a
/// path. A test pins that this and the real `oj` agree.
pub fn kind_ok(kind: &str) -> Result<(), String> {
    let name = !kind.is_empty()
        && kind
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    match name && !kind.starts_with(['-', '.']) {
        true => Ok(()),
        false => Err(format!("'{kind}' is not a kind")),
    }
}

/// The patch the engine serves, when the page named that one; any other is
/// refused.
pub fn bound_patch(served: Option<&Path>, asked: &str) -> Result<PathBuf, String> {
    let served = served.ok_or("no project is served")?;
    let real = |p: &Path| std::fs::canonicalize(p).ok();
    match (real(served), real(Path::new(asked))) {
        (Some(a), Some(b)) if a == b => Ok(served.to_path_buf()),
        _ => Err(format!("{asked} is not the project this engine serves")),
    }
}

/// The name a person knows a generator by, from its id.
pub fn readable_name(kind: &str) -> String {
    let id = kind.to_ascii_lowercase();
    let known: [(&[&str], &str); 4] = [
        (&["codex", "chatgpt"], "ChatGPT"),
        (&["banana", "gemini", "antigravity"], "Gemini"),
        (&["comfy"], "ComfyUI"),
        (&["openai", "images"], "Images API"),
    ];
    for (words, name) in known {
        if words.iter().any(|w| id.contains(w)) {
            return name.to_string();
        }
    }
    let tail = kind.rsplit('.').next().unwrap_or(kind);
    let mut letters = tail.chars();
    match letters.next() {
        Some(first) => first.to_uppercase().chain(letters).collect(),
        None => kind.to_string(),
    }
}

/// A service a kind sends to, as a person knows it.
fn service_name(service: &str) -> String {
    match service.to_ascii_lowercase().as_str() {
        "openai" => "OpenAI".into(),
        "google" => "Google".into(),
        "comfyui" => "your ComfyUI server".into(),
        "example" => "example".into(),
        _ => service.to_string(),
    }
}

/// `a`, `a and b`, `a, b and c`.
fn listed(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// Cut a long line to `most` characters.
fn short(text: &str, most: usize) -> String {
    match text.chars().count() > most {
        true => text.chars().take(most - 1).collect::<String>() + "…",
        false => text.to_string(),
    }
}

/// The first letter made a capital, and a full stop after.
fn sentence(text: &str) -> String {
    let mut letters = text.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect::<String>())
        .unwrap_or_default()
        + "."
}

/// The dialog's words, built from what `oj grant --show --json` said and
/// nothing else, at most four lines: what runs, what it reaches, what else
/// it is given (every `needs` line `oj grant` prints, by name, never a
/// value), and that the yes is kept for this version.
///
/// Every line says what the kind asks for, never what it cannot do: only
/// Linux confines a worker to what it asked for (`core/oj/src/worker.rs`),
/// and only where the system allows it; elsewhere a worker reaches whatever
/// the person can.
pub fn dialog(shown: &Shown) -> Dialog {
    let mut programs = Vec::new();
    let mut network = None;
    let mut files = Vec::new();
    let mut settings = Vec::new();
    let mut other = Vec::new();
    for need in &shown.needs {
        let detail = need.detail.trim();
        let words: Vec<&str> = detail.split_whitespace().collect();
        match (need.what.as_str(), words.as_slice()) {
            ("program", [_, ..]) => programs.push(detail.to_string()),
            ("net", []) => network = network.or(Some(String::new())),
            ("net", _) => network = Some(detail.to_string()),
            ("files", ["read", place @ ..]) if !place.is_empty() => {
                files.push(format!("may read {}", place.join(" ")))
            }
            ("files", ["write", place @ ..]) if !place.is_empty() => {
                files.push(format!("may change {}", place.join(" ")))
            }
            ("env", [_, ..]) => settings.push(detail.to_string()),
            // Anything else a manifest says it needs, said as it says it.
            (what, _) => other.push(format!("{what} {detail}").trim().to_string()),
        }
    }

    let mut runs = format!(
        "Runs “{}” from {}",
        short(shown.program.trim(), 60),
        shown.dir
    );
    if !programs.is_empty() {
        runs.push_str(&format!(", which uses {}", listed(&programs)));
    }
    runs.push('.');

    let mut reach = Vec::new();
    match network.as_deref() {
        Some("") => reach.push("uses the network".to_string()),
        Some(host) => reach.push(format!("uses the network ({host})")),
        None => {}
    }
    if !shown.sends.is_empty() {
        let to: Vec<String> = shown.sends.iter().map(|s| service_name(s)).collect();
        reach.push(format!("sends your words to {}", listed(&to)));
    }
    reach.extend(files);
    // What a run costs, as the card's hover says it: a plan's limit, money
    // for each picture (an images API), or the person's own hardware
    // (ComfyUI), which costs nothing to say here. The manifest says only
    // `costs attempt` for all of them, and `sends openai` for both the plan
    // and the paid API, so the kind id tells those two apart.
    if shown.costs.is_some() && !shown.sends.iter().any(|s| s == "comfyui") {
        reach.push(match shown.kind.as_str() {
            "picture.openai" => "each picture is paid".to_string(),
            _ => "each picture counts against your plan".to_string(),
        });
    }

    let mut given = Vec::new();
    match settings.as_slice() {
        [] => {}
        [one] => given.push(format!("gets the value of {one}")),
        many => given.push(format!("gets the values of {}", listed(many))),
    }
    if !other.is_empty() {
        given.push(format!("also needs {}", listed(&other)));
    }

    let mut lines = vec![runs];
    if !reach.is_empty() {
        lines.push(sentence(&listed(&reach)));
    }
    if !given.is_empty() {
        lines.push(sentence(&given.join("; ")));
    }
    if lines.len() == 1 {
        lines.push("It asks for nothing outside this computer.".to_string());
    }
    lines.push("Remembered for this version only: a changed one asks again.".to_string());
    Dialog {
        title: format!("Allow {}?", readable_name(&shown.kind)),
        lines,
    }
}

/// The name a person knows a written kind by: its id without `made.`, the
/// first letter a capital.
pub fn written_name(kind: &str) -> String {
    let name = kind
        .strip_prefix(super::write::WRITTEN_PREFIX)
        .unwrap_or(kind);
    let mut letters = name.chars();
    match letters.next() {
        Some(first) => first.to_uppercase().chain(letters).collect(),
        None => kind.to_string(),
    }
}

/// The dialog's words for a written kind: the same for every one, since
/// what it may reach is fixed (the sandbox, no network, no files) and `oj`
/// refuses a `kind.sig` kind whose manifest asks for more.
pub fn written_dialog(shown: &Shown) -> Dialog {
    Dialog {
        title: format!("Allow \"{}\"?", written_name(&shown.kind)),
        lines: vec![
            "Written by the assistant for this project. It runs in the sandbox, with no network and no files.".to_string(),
            "Remembered for this version only: a changed one asks again.".to_string(),
        ],
    }
}

/// How `oj` is run for a grant: the program the app found and the
/// environment it starts the engine with, so `oj` finds the same kinds and
/// the same grants file as the engine does.
pub struct Oj<'a> {
    pub program: &'a Path,
    pub env: &'a [(OsString, OsString)],
}

impl Oj<'_> {
    /// Run `oj grant <kind> <patch> <args>` and read its JSON answer.
    fn grant(&self, kind: &str, patch: &Path, args: &[&str]) -> Result<Shown, String> {
        let words = [OsStr::new("grant"), OsStr::new(kind), patch.as_os_str()];
        // In the folder the engine runs in, as the engine does.
        self.tell(
            words.into_iter().chain(args.iter().map(OsStr::new)),
            patch.parent(),
        )
    }

    /// Run `oj` with these words, in a folder when one is given, and read its
    /// JSON answer; an error is what it said.
    pub fn tell<'w, T: serde::de::DeserializeOwned>(
        &self,
        words: impl IntoIterator<Item = &'w OsStr>,
        folder: Option<&Path>,
    ) -> Result<T, String> {
        let mut command = Command::new(self.program);
        command
            .args(words)
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null());
        if let Some(dir) = folder.filter(|d| d.is_dir()) {
            command.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let out = command
            .output()
            .map_err(|e| format!("cannot start {}: {e}", self.program.display()))?;
        if !out.status.success() {
            let said = String::from_utf8_lossy(&out.stderr);
            return Err(said.trim().trim_start_matches("error: ").to_string());
        }
        let text = String::from_utf8_lossy(&out.stdout);
        serde_json::from_str(text.trim())
            .map_err(|e| format!("oj said something that is not its answer: {e}"))
    }
}

/// Ask the person to allow `kind` for the patch the engine serves, and allow
/// it on a yes: what came of it ([`Said`]).
pub fn allow(
    oj: &Oj<'_>,
    served: Option<&Path>,
    asked_patch: &str,
    kind: &str,
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<Said, String> {
    kind_ok(kind)?;
    let patch = bound_patch(served, asked_patch)?;
    let shown = oj.grant(kind, &patch, &["--show", "--json"])?;
    if shown.kind != kind {
        return Err(format!("oj grant answered for {}, not {kind}", shown.kind));
    }
    // A written kind is asked about in words of its own ([`allow_written`]).
    if shown.written {
        return Err(format!("{kind} is a written kind, not a generator"));
    }
    if shown.worker == Some(false) || shown.allowed {
        return Ok(Said::Already);
    }
    asked(oj, kind, &patch, &shown, dialog(&shown), ask, quickest)
}

/// Ask the person to allow the written kind `kind` beside the patch the
/// engine serves, and allow the version shown on a yes. The page names only
/// the kind: the patch is the served one ([`super::write::write_kind`] takes
/// none from the page either).
pub fn allow_written(
    oj: &Oj<'_>,
    served: Option<&Path>,
    kind: &str,
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<Said, String> {
    super::write::written_ok(kind)?;
    let patch = served.ok_or("no project is served")?.to_path_buf();
    let shown = oj.grant(kind, &patch, &["--show", "--json"])?;
    if shown.kind != kind {
        return Err(format!("oj grant answered for {}, not {kind}", shown.kind));
    }
    if !shown.written {
        return Err(format!("{kind} is not a written kind"));
    }
    if shown.allowed {
        return Ok(Said::Already);
    }
    asked(
        oj,
        kind,
        &patch,
        &shown,
        written_dialog(&shown),
        ask,
        quickest,
    )
}

/// What the person answered a dialog of the app's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Heard {
    /// Yes, after the dialog was up long enough to be read.
    Yes,
    /// Yes, too quickly to have read it: taken as no, and not remembered.
    Quick,
    /// No.
    No,
}

/// Show `words` and wait for the answer: one dialog of the app's at a time
/// (any sort: a page that asks while one is open gets `busy`), and a yes
/// quicker than `quickest` is [`Heard::Quick`].
pub fn show(
    words: &Dialog,
    ask: &dyn Ask,
    quickest: Duration,
    busy: &str,
) -> Result<Heard, String> {
    if ASKING.swap(true, Ordering::SeqCst) {
        return Err(busy.to_string());
    }
    let began = Instant::now();
    let yes = ask.ask(words);
    let read = began.elapsed() >= quickest;
    ASKING.store(false, Ordering::SeqCst);
    Ok(match (yes, read) {
        (true, true) => Heard::Yes,
        (true, false) => Heard::Quick,
        (false, _) => Heard::No,
    })
}

/// Show `words` (one dialog at a time), and on a yes given after `quickest`
/// grant the version `shown` and no other.
fn asked(
    oj: &Oj<'_>,
    kind: &str,
    patch: &Path,
    shown: &Shown,
    words: Dialog,
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<Said, String> {
    let hashed = shown.version.len() == 64 && shown.version.bytes().all(|b| b.is_ascii_hexdigit());
    if !hashed {
        return Err(format!("oj grant showed no version of {kind}"));
    }
    if show(&words, ask, quickest, "another kind is being asked about")? != Heard::Yes {
        return Ok(Said::No);
    }
    // The version shown is the one allowed, or none: `oj` refuses when the
    // kind's folder changed while the dialog was open.
    let granted = oj.grant(kind, patch, &["--json", "--version", &shown.version])?;
    match granted.allowed && granted.version == shown.version {
        true => Ok(Said::Yes),
        false => Err(format!("{kind} was not allowed")),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    pub(crate) struct Answer {
        yes: bool,
        pub(crate) seen: Mutex<Vec<Dialog>>,
        meanwhile: Box<dyn Fn() + Send + Sync>,
    }

    impl Answer {
        pub(crate) fn new(yes: bool) -> Self {
            Self::doing(yes, || {})
        }
        fn doing(yes: bool, meanwhile: impl Fn() + Send + Sync + 'static) -> Self {
            Answer {
                yes,
                seen: Mutex::new(Vec::new()),
                meanwhile: Box::new(meanwhile),
            }
        }
        pub(crate) fn asked(&self) -> usize {
            self.seen.lock().unwrap().len()
        }
    }

    impl Ask for Answer {
        fn ask(&self, dialog: &Dialog) -> bool {
            self.seen.lock().unwrap().push(dialog.clone());
            (self.meanwhile)();
            self.yes
        }
    }

    /// Tests that ask share the one-dialog guard: they take turns.
    pub(crate) static TURN: Mutex<()> = Mutex::new(());

    fn codex() -> Shown {
        Shown {
            kind: "picture.codex".into(),
            worker: None,
            written: false,
            version: "a".repeat(64),
            dir: "/home/sam/.local/share/openjammer/core/kinds/picture.codex".into(),
            program: "python3 -B -E -s worker.py".into(),
            needs: vec![
                Need {
                    what: "net".into(),
                    detail: String::new(),
                },
                Need {
                    what: "program".into(),
                    detail: "codex".into(),
                },
                Need {
                    what: "files".into(),
                    detail: "write ~/.codex".into(),
                },
                Need {
                    what: "env".into(),
                    detail: "OJ_CODEX".into(),
                },
            ],
            sends: vec!["openai".into()],
            costs: Some("attempt".into()),
            allowed: false,
        }
    }

    fn need(what: &str, detail: &str) -> Need {
        Need {
            what: what.into(),
            detail: detail.into(),
        }
    }

    #[test]
    fn the_dialog_is_built_from_what_oj_grant_showed() {
        let words = dialog(&codex());
        assert_eq!(words.title, "Allow ChatGPT?");
        assert_eq!(
            words.lines,
            vec![
                "Runs “python3 -B -E -s worker.py” from /home/sam/.local/share/openjammer/core/kinds/picture.codex, which uses codex.",
                "Uses the network, sends your words to OpenAI, may change ~/.codex and each picture counts against your plan.",
                "Gets the value of OJ_CODEX.",
                "Remembered for this version only: a changed one asks again.",
            ]
        );
        // A kind that says it needs nothing says only that: nothing here
        // holds a worker to it on every system (only Linux confines one).
        let quiet = Shown {
            kind: "test.local".into(),
            needs: vec![],
            sends: vec![],
            costs: None,
            ..codex()
        };
        let words = dialog(&quiet);
        assert_eq!(words.title, "Allow Local?");
        assert_eq!(words.lines[1], "It asks for nothing outside this computer.");
        assert_eq!(words.lines.len(), 3);
        // ComfyUI: its server, no plan.
        let comfy = Shown {
            kind: "picture.comfyui".into(),
            needs: vec![need("net", "")],
            sends: vec!["comfyui".into()],
            ..codex()
        };
        let words = dialog(&comfy);
        assert_eq!(words.title, "Allow ComfyUI?");
        assert_eq!(
            words.lines[1],
            "Uses the network and sends your words to your ComfyUI server."
        );
        assert_eq!(words.lines.len(), 3);
        assert!(!words.lines[0].contains("which uses"));
    }

    #[test]
    fn the_dialog_names_every_need_and_never_a_value() {
        // The images API: the three settings it is given, by name.
        let openai = Shown {
            kind: "picture.openai".into(),
            needs: vec![
                need("net", ""),
                need("env", "OPENAI_API_KEY"),
                need("env", "OJ_IMAGES_KEY"),
                need("env", "OJ_IMAGES_URL"),
            ],
            sends: vec!["openai".into()],
            ..codex()
        };
        let words = dialog(&openai);
        assert_eq!(
            words.lines[1],
            "Uses the network, sends your words to OpenAI and each picture is paid."
        );
        assert_eq!(
            words.lines[2],
            "Gets the values of OPENAI_API_KEY, OJ_IMAGES_KEY and OJ_IMAGES_URL."
        );
        // Whatever else a manifest may say it needs is said, in its own
        // words, never dropped; a host named for the network too.
        let odd = Shown {
            kind: "test.odd".into(),
            needs: vec![
                need("net", "api.example.com"),
                need("gpu", "cuda 12"),
                need("files", "append /var/log/x"),
                need("env", "OJ_ODD"),
                need("camera", ""),
            ],
            sends: vec![],
            costs: None,
            ..codex()
        };
        let words = dialog(&odd);
        assert_eq!(words.lines.len(), 4, "{words:?}");
        assert_eq!(words.lines[1], "Uses the network (api.example.com).");
        assert_eq!(
            words.lines[2],
            "Gets the value of OJ_ODD; also needs gpu cuda 12, files append /var/log/x and camera."
        );
        // A kind with only a setting asks for that, not for nothing.
        let env_only = Shown {
            kind: "test.env".into(),
            needs: vec![need("env", "OJ_X")],
            sends: vec![],
            costs: None,
            ..codex()
        };
        let words = dialog(&env_only);
        assert_eq!(words.lines.len(), 3, "{words:?}");
        assert_eq!(words.lines[1], "Gets the value of OJ_X.");
    }

    #[test]
    fn a_written_kinds_dialog_says_it_runs_in_the_sandbox_and_is_kept_for_this_version() {
        let wobble = Shown {
            kind: "made.wobble".into(),
            worker: Some(false),
            written: true,
            program: String::new(),
            needs: vec![],
            sends: vec![],
            costs: None,
            ..codex()
        };
        let words = written_dialog(&wobble);
        assert_eq!(words.title, "Allow \"Wobble\"?");
        assert_eq!(
            words.lines,
            vec![
                "Written by the assistant for this project. It runs in the sandbox, with no network and no files.",
                "Remembered for this version only: a changed one asks again.",
            ]
        );
        // The name is the id without `made.`, its first letter a capital,
        // the rest as written.
        for (id, name) in [
            ("made.tone", "Tone"),
            ("made.my-lp_2", "My-lp_2"),
            ("made.a.b", "A.b"),
            ("made.X", "X"),
            ("made.9th", "9th"),
        ] {
            assert_eq!(written_name(id), name, "{id}");
            let shown = Shown {
                kind: id.into(),
                ..wobble.clone()
            };
            assert_eq!(written_dialog(&shown).title, format!("Allow \"{name}\"?"));
        }
        // Nothing a manifest says reaches these words: a `kind.sig` kind
        // asks for nothing, and `oj` refuses one whose manifest does.
        let asking = Shown {
            needs: vec![need("net", ""), need("env", "OJ_X")],
            sends: vec!["openai".into()],
            program: "sh run.sh".into(),
            ..wobble.clone()
        };
        assert_eq!(written_dialog(&asking), words);
    }

    #[test]
    fn only_a_kind_id_is_taken_never_an_option_or_a_path() {
        assert!(kind_ok("picture.codex").is_ok());
        assert!(kind_ok("picture.comfyui-2_b").is_ok());
        for bad in [
            "", "--json", "-x", ".hidden", "../x", "a/b", "a b", "a\nb", "pïcture",
        ] {
            assert!(kind_ok(bad).is_err(), "{bad:?}");
        }
        // No length of its own: a name the engine takes is taken.
        assert!(kind_ok(&format!("picture.{}", "a".repeat(240))).is_ok());
    }

    /// Whether the real `oj` finds a worker kind named `id` beside a patch
    /// and shows it: what the engine's own name rule (`is_name` in
    /// `core/oj-core/src/text.rs`) and its folders take.
    fn oj_shows(oj: &Path, at: &Path, id: &str) -> bool {
        let _ = std::fs::remove_dir_all(at);
        let patch = at.join("set/set.oj");
        let kind = at.join("set/kinds").join(id);
        if std::fs::create_dir_all(&kind).is_err() || !kind.is_dir() {
            return false;
        }
        std::fs::write(&patch, "").unwrap();
        let manifest = WORKER.replacen("kind test.work", &format!("kind {id}"), 1);
        std::fs::write(kind.join("kind.oj"), manifest).unwrap();
        std::fs::write(kind.join("worker.py"), STAND_IN).unwrap();
        std::fs::write(kind.join("README.md"), "A worker for tests.\n").unwrap();
        Command::new(oj)
            .args(["grant", id])
            .arg(&patch)
            .args(["--show", "--json"])
            .env("OJ_GRANTS", at.join("grants"))
            .env("OJ_TRUST", "open")
            .stdin(Stdio::null())
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }

    #[test]
    fn a_kind_id_is_what_the_engine_takes_as_a_name() {
        let Some(oj) = super::super::process::tests::real_oj() else {
            return;
        };
        let dir = super::super::process::tests::scratch("allow-names");
        let at = dir.join("k");
        // The plain kinds of the four generators, and one far longer.
        let long = format!("picture.{}", "a".repeat(240));
        for id in ["picture.codex", "test.work", long.as_str()] {
            assert!(oj_shows(&oj, &at, id), "oj takes {id}");
            assert!(kind_ok(id).is_ok(), "{id}");
        }
        // Each character inside a name: taken here exactly when the engine takes it.
        let mut chars: Vec<char> = (' '..='~').collect();
        chars.extend(['ï', 'é', '\u{a0}']);
        for c in chars {
            let id = format!("t{c}x");
            assert_eq!(
                kind_ok(&id).is_ok(),
                oj_shows(&oj, &at, &id),
                "{id:?}: the app and the engine disagree"
            );
        }
        // An id the engine takes as a name but that would read as an option
        // or a hidden path stays refused here.
        for id in ["-x", ".x"] {
            assert!(kind_ok(id).is_err(), "{id}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_page_hears_what_came_of_asking_in_words() {
        let said = |s: Said| serde_json::to_string(&s).unwrap();
        assert_eq!(said(Said::Yes), "\"yes\"");
        assert_eq!(said(Said::Already), "\"already\"");
        assert_eq!(said(Said::No), "\"no\"");
    }

    #[test]
    fn only_the_served_patch_is_taken() {
        let dir = super::super::process::tests::scratch("allow-bound");
        let served = dir.join("set/set.oj");
        std::fs::create_dir_all(served.parent().unwrap()).unwrap();
        std::fs::write(&served, "").unwrap();
        let other = dir.join("other.oj");
        std::fs::write(&other, "").unwrap();
        assert_eq!(
            bound_patch(Some(&served), &served.display().to_string()),
            Ok(served.clone())
        );
        // Another spelling of the same file is the same patch.
        let again = dir.join("set/../set/set.oj");
        assert!(bound_patch(Some(&served), &again.display().to_string()).is_ok());
        assert!(bound_patch(Some(&served), &other.display().to_string()).is_err());
        assert!(bound_patch(Some(&served), "/no/such.oj").is_err());
        assert!(bound_patch(None, &served.display().to_string()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A patch with a worker kind of its own beside it, and a grants file of
    /// its own, on the `oj` this repository built.
    struct Scene {
        dir: PathBuf,
        oj: PathBuf,
        patch: PathBuf,
        env: Vec<(OsString, OsString)>,
    }

    /// A worker that reads each job's inputs and says one word back.
    const STAND_IN: &str = "import sys\nstdin = sys.stdin.buffer\nwhile True:\n    if not stdin.readline():\n        break\n    while True:\n        words = stdin.readline().split()\n        if words == [b'end']:\n            break\n        stdin.read(int(words[3]) + 1)\n    said = b'made'\n    sys.stdout.buffer.write(b'out said text %d\\n' % len(said) + said + b'\\ndone\\n')\n    sys.stdout.buffer.flush()\n";

    const WORKER: &str = "kind test.work\nclock job\nworker python3 -B -E -s worker.py\nneeds net\nsends example\ncosts attempt\nin prompt value text default=\"\"\nout said value text\n";

    impl Scene {
        fn new(name: &str) -> Option<Scene> {
            let oj = super::super::process::tests::real_oj()?;
            let dir = super::super::process::tests::scratch(name);
            let patch = dir.join("set/set.oj");
            let kind = dir.join("set/kinds/test.work");
            std::fs::create_dir_all(&kind).unwrap();
            std::fs::write(&patch, "node w test.work\n").unwrap();
            std::fs::write(kind.join("kind.oj"), WORKER).unwrap();
            std::fs::write(kind.join("worker.py"), STAND_IN).unwrap();
            std::fs::write(kind.join("README.md"), "A worker for tests.\n").unwrap();
            let env = vec![
                (
                    OsString::from("OJ_GRANTS"),
                    dir.join("grants").into_os_string(),
                ),
                (OsString::from("OJ_TRUST"), OsString::from("open")),
            ];
            Some(Scene {
                dir,
                oj,
                patch,
                env,
            })
        }
        fn oj(&self) -> Oj<'_> {
            Oj {
                program: &self.oj,
                env: &self.env,
            }
        }
        fn grants(&self) -> String {
            std::fs::read_to_string(self.dir.join("grants")).unwrap_or_default()
        }
        fn served(&self) -> Option<&Path> {
            Some(&self.patch)
        }
        fn asked(&self) -> String {
            self.patch.display().to_string()
        }
    }

    impl Drop for Scene {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn a_yes_grants_exactly_what_oj_grant_would() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-same") else {
            return;
        };
        let yes = Answer::new(true);
        let allowed = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &yes,
            Duration::ZERO,
        );
        assert_eq!(allowed, Ok(Said::Yes));
        assert_eq!(yes.asked(), 1);
        assert_eq!(yes.seen.lock().unwrap()[0].title, "Allow Work?");
        let ours = scene.grants();
        assert!(ours.starts_with("allow test.work "), "{ours}");

        // The same kind allowed in a terminal, into a grants file of its own.
        let theirs = scene.dir.join("grants-terminal");
        let out = Command::new(&scene.oj)
            .args(["grant", "test.work"])
            .arg(&scene.patch)
            .env("OJ_GRANTS", &theirs)
            .env("OJ_TRUST", "open")
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), ours);

        // Allowed now: asked again, no dialog, no second line.
        let again = Answer::new(true);
        let answer = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &again,
            Duration::ZERO,
        );
        // Not a yes given to a dialog: the page makes nothing for it.
        assert_eq!(answer, Ok(Said::Already));
        assert_eq!(again.asked(), 0);
        assert_eq!(scene.grants(), ours);
    }

    #[test]
    fn a_no_or_a_hurried_yes_allows_nothing() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-no") else {
            return;
        };
        let no = Answer::new(false);
        let answer = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &no,
            Duration::ZERO,
        );
        assert_eq!(answer, Ok(Said::No));
        assert_eq!(no.asked(), 1);
        assert_eq!(scene.grants(), "");
        // A yes given before the words could be read is not taken.
        let hurried = Answer::new(true);
        let answer = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &hurried,
            QUICKEST_YES,
        );
        assert_eq!(answer, Ok(Said::No));
        assert_eq!(scene.grants(), "");
    }

    #[test]
    fn a_kind_changed_while_the_dialog_was_open_is_not_allowed() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-changed") else {
            return;
        };
        let worker = scene.patch.with_file_name("kinds/test.work/worker.py");
        let changing = Answer::doing(true, move || {
            std::fs::write(&worker, "print('something else')\n").unwrap();
        });
        let answer = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &changing,
            Duration::ZERO,
        );
        let refused = answer.unwrap_err();
        assert!(
            refused.contains("no longer the version that was shown"),
            "{refused}"
        );
        assert_eq!(scene.grants(), "", "nothing was allowed");
    }

    #[test]
    fn a_kind_or_patch_that_is_not_the_engines_is_refused_before_any_dialog() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-refused") else {
            return;
        };
        let other = scene.dir.join("other/other.oj");
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::write(&other, "").unwrap();
        let yes = Answer::new(true);
        let ask = |patch: &str, kind: &str| {
            allow(
                &scene.oj(),
                scene.served(),
                patch,
                kind,
                &yes,
                Duration::ZERO,
            )
        };
        // A patch the engine does not serve.
        assert!(ask(&other.display().to_string(), "test.work").is_err());
        // A kind the engine does not have, or no kind at all.
        assert!(ask(&scene.asked(), "picture.nothing").is_err());
        assert!(ask(&scene.asked(), "--json").is_err());
        // No project served.
        assert!(allow(
            &scene.oj(),
            None,
            &scene.asked(),
            "test.work",
            &yes,
            Duration::ZERO
        )
        .is_err());
        assert_eq!(yes.asked(), 0, "no dialog was shown");
        assert_eq!(scene.grants(), "");
    }

    const TONE: &str =
        "kind made.tone\nin  freq value default=440 min=20 max=2000 unit=Hz\nout audio stream\n";
    const TONE_SIG: &str = "audio = sine(freq) * 0.5\n";

    /// The scene, with the written kind `made.tone` the app wrote beside its patch.
    fn written_scene(name: &str) -> Option<Scene> {
        let scene = Scene::new(name)?;
        super::super::write::write_kind(
            scene.served(),
            "made.tone",
            super::super::write::Language::Sig,
            TONE,
            TONE_SIG,
        )
        .unwrap();
        Some(scene)
    }

    fn allow_tone(scene: &Scene, answer: &Answer, quickest: Duration) -> Result<Said, String> {
        allow_written(&scene.oj(), scene.served(), "made.tone", answer, quickest)
    }

    #[test]
    fn a_written_kind_is_allowed_in_its_own_words_for_the_version_shown() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = written_scene("allow-written") else {
            return;
        };
        // A no, or a yes given before the words could be read: nothing.
        let no = Answer::new(false);
        assert_eq!(allow_tone(&scene, &no, Duration::ZERO), Ok(Said::No));
        let hurried = Answer::new(true);
        assert_eq!(allow_tone(&scene, &hurried, QUICKEST_YES), Ok(Said::No));
        assert_eq!(scene.grants(), "");
        assert_eq!(no.seen.lock().unwrap()[0].title, "Allow \"Tone\"?");
        assert_eq!(
            no.seen.lock().unwrap()[0],
            written_dialog(&Shown {
                kind: "made.tone".into(),
                ..Shown::default()
            })
        );

        // A yes: the version shown, as `oj grant` writes it.
        let yes = Answer::new(true);
        assert_eq!(allow_tone(&scene, &yes, Duration::ZERO), Ok(Said::Yes));
        let ours = scene.grants();
        assert!(ours.starts_with("allow made.tone "), "{ours}");
        let theirs = scene.dir.join("grants-terminal");
        let out = Command::new(&scene.oj)
            .args(["grant", "made.tone"])
            .arg(&scene.patch)
            .env("OJ_GRANTS", &theirs)
            .env("OJ_TRUST", "open")
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), ours);

        // Allowed now: no dialog.
        let again = Answer::new(true);
        assert_eq!(
            allow_tone(&scene, &again, Duration::ZERO),
            Ok(Said::Already)
        );
        assert_eq!(again.asked(), 0);

        // Written again: a changed one asks again.
        super::super::write::write_kind(
            scene.served(),
            "made.tone",
            super::super::write::Language::Sig,
            TONE,
            "audio = sine(freq) * 0.25\n",
        )
        .unwrap();
        let changed = Answer::new(false);
        assert_eq!(allow_tone(&scene, &changed, Duration::ZERO), Ok(Said::No));
        assert_eq!(changed.asked(), 1);
    }

    #[test]
    fn a_written_kind_changed_while_its_dialog_was_open_is_not_allowed() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = written_scene("allow-written-changed") else {
            return;
        };
        let patch = scene.patch.clone();
        let changing = Answer::doing(true, move || {
            super::super::write::write_kind(
                Some(&patch),
                "made.tone",
                super::super::write::Language::Sig,
                TONE,
                "audio = sine(freq) * 0.9\n",
            )
            .unwrap();
        });
        let refused = allow_tone(&scene, &changing, Duration::ZERO).unwrap_err();
        assert!(
            refused.contains("no longer the version that was shown"),
            "{refused}"
        );
        assert_eq!(scene.grants(), "", "nothing was allowed");
    }

    #[test]
    fn each_dialog_speaks_for_its_own_sort_of_kind_and_locked_mode_allows_none() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(mut scene) = written_scene("allow-written-sorts") else {
            return;
        };
        let yes = Answer::new(true);
        // The generator's dialog never asks about a written kind ...
        let refused = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "made.tone",
            &yes,
            Duration::ZERO,
        )
        .unwrap_err();
        assert_eq!(refused, "made.tone is a written kind, not a generator");
        // ... and the written kind's never about a worker, or a kind that is
        // neither (made of a patch, nothing to allow).
        assert!(allow_written(
            &scene.oj(),
            scene.served(),
            "test.work",
            &yes,
            Duration::ZERO
        )
        .is_err());
        let plain = scene.dir.join("set/kinds/made.plain");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(
            plain.join("kind.oj"),
            "kind made.plain\nout v value <- c.value\n",
        )
        .unwrap();
        std::fs::write(plain.join("patch.oj"), "node c ctl.lfo\n").unwrap();
        std::fs::write(plain.join("README.md"), "Plain.\n").unwrap();
        let refused = allow_written(
            &scene.oj(),
            scene.served(),
            "made.plain",
            &yes,
            Duration::ZERO,
        )
        .unwrap_err();
        assert_eq!(refused, "made.plain is not a written kind");
        // A `made.` kind written in Rust is a written kind too (`oj` since
        // `kind.rs` became a written source): its own dialog is shown.
        let rust = scene.dir.join("set/kinds/made.rusty");
        std::fs::create_dir_all(&rust).unwrap();
        std::fs::write(rust.join("kind.oj"), "kind made.rusty\nout v value\n").unwrap();
        std::fs::write(rust.join("kind.rs"), "pub struct State;\n").unwrap();
        let no = Answer::new(false);
        assert_eq!(
            allow_written(
                &scene.oj(),
                scene.served(),
                "made.rusty",
                &no,
                Duration::ZERO
            ),
            Ok(Said::No)
        );
        assert_eq!(no.asked(), 1);
        assert_eq!(no.seen.lock().unwrap()[0].title, "Allow \"Rusty\"?");
        // No project served, or not a written kind's id: refused before `oj`.
        assert!(allow_written(&scene.oj(), None, "made.tone", &yes, Duration::ZERO).is_err());
        for bad in ["--json", "../x", "made.", "audio.gain", "made.nothing"] {
            assert!(
                allow_written(&scene.oj(), scene.served(), bad, &yes, Duration::ZERO).is_err(),
                "{bad}"
            );
        }
        // Locked trust mode: `oj` allows nothing, and no dialog is shown.
        scene.env[1].1 = OsString::from("locked");
        let refused = allow_written(
            &scene.oj(),
            scene.served(),
            "made.tone",
            &yes,
            Duration::ZERO,
        )
        .unwrap_err();
        assert!(refused.contains("locked"), "{refused}");
        assert_eq!(yes.asked(), 0, "no dialog was shown");
        assert_eq!(scene.grants(), "");
    }

    #[test]
    fn a_served_engine_runs_the_worker_once_it_is_allowed_here() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-served") else {
            return;
        };
        let mut spec = super::super::process::tests::spec(scene.oj.clone(), scene.patch.clone());
        spec.env = scene.env.clone();
        let mut engine = super::super::process::Engine::start(&spec, &|| false).unwrap();
        let ask = |line: &str| super::super::audio::ask(&scene.patch, line);
        // Not allowed: the press is refused, and says how to allow it.
        let refused = format!("{:?}", ask("make w"));
        assert!(refused.contains("oj grant test.work"), "{refused}");

        let yes = Answer::new(true);
        let allowed = allow(
            &scene.oj(),
            scene.served(),
            &scene.asked(),
            "test.work",
            &yes,
            Duration::ZERO,
        );
        assert_eq!(allowed, Ok(Said::Yes));
        // The engine reads the grants again by itself: no restart.
        let until = Instant::now() + Duration::from_secs(20);
        let listed = loop {
            let kinds = ask("kinds").unwrap_or_default();
            let work = kinds
                .into_iter()
                .find(|l| l.contains("\"id\":\"test.work\""))
                .unwrap_or_default();
            if work.contains("\"allowed\":true") || Instant::now() > until {
                break work;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        assert!(listed.contains("\"allowed\":true"), "{listed}");
        // The press runs the stand-in worker now.
        let pressed = ask("make w").unwrap();
        assert!(
            pressed.iter().any(|l| l.starts_with("making w")),
            "{pressed:?}"
        );
        let until = Instant::now() + Duration::from_secs(20);
        let said = loop {
            let said = ask("watch w.said").unwrap_or_default();
            if said.iter().any(|l| l.contains("made")) || Instant::now() > until {
                break said;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        assert!(said.iter().any(|l| l.contains("made")), "{said:?}");
        engine.stop(Duration::from_secs(3));
    }
}
