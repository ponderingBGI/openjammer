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

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// What the dialog says: its title and at most three short lines.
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

/// What `oj grant --show --json` (and `--json`) says of a kind.
#[derive(Debug, Clone, Default, serde::Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Shown {
    pub kind: String,
    /// `false` for a kind that runs in the sandbox: there is nothing to allow.
    pub worker: Option<bool>,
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

/// A kind id as `oj` writes them: letters, digits, `.`, `_`, `-`, not
/// starting with `-` or `.` (never an option, never a path).
pub fn kind_ok(kind: &str) -> Result<(), String> {
    let plain = !kind.is_empty()
        && kind.len() <= 128
        && !kind.starts_with(['-', '.'])
        && kind
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    match plain {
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

/// The dialog's words, built from what `oj grant --show --json` said and
/// nothing else: what runs, what it may reach, and that the yes is kept for
/// this version.
pub fn dialog(shown: &Shown) -> Dialog {
    let programs: Vec<String> = shown
        .needs
        .iter()
        .filter(|n| n.what == "program")
        .map(|n| n.detail.trim().to_string())
        .collect();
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
    if !shown.sends.is_empty() {
        let to: Vec<String> = shown.sends.iter().map(|s| service_name(s)).collect();
        reach.push(format!("sends your words to {}", listed(&to)));
    } else if shown.needs.iter().any(|n| n.what == "net") {
        reach.push("may reach the internet".to_string());
    }
    for need in shown.needs.iter().filter(|n| n.what == "files") {
        let mut words = need.detail.split_whitespace();
        let how = words.next().unwrap_or_default();
        let place = words.collect::<Vec<_>>().join(" ");
        let verb = if how == "write" { "change" } else { "read" };
        reach.push(format!("may {verb} {place}"));
    }
    // What a run costs, as the card's hover says it: a plan's limit, money
    // for each picture (an images API), or the person's own hardware
    // (ComfyUI), which costs nothing to say here.
    if shown.costs.is_some() && !shown.sends.iter().any(|s| s == "comfyui") {
        reach.push(match shown.kind.as_str() {
            "picture.openai" => "each picture is paid".to_string(),
            _ => "each picture counts against your plan".to_string(),
        });
    }
    let reach = match reach.is_empty() {
        true => "It reaches nothing outside this computer.".to_string(),
        false => {
            let text = listed(&reach);
            let mut letters = text.chars();
            letters
                .next()
                .map(|first| first.to_uppercase().chain(letters).collect::<String>())
                .unwrap_or_default()
                + "."
        }
    };
    Dialog {
        title: format!("Allow {}?", readable_name(&shown.kind)),
        lines: vec![
            runs,
            reach,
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
        let mut command = Command::new(self.program);
        command
            .arg("grant")
            .arg(kind)
            .arg(patch)
            .args(args)
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null());
        // In the folder the engine runs in, as the engine does.
        if let Some(dir) = patch.parent().filter(|d| d.is_dir()) {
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
            .map_err(|e| format!("oj grant said something that is not its answer: {e}"))
    }
}

/// Ask the person to allow `kind` for the patch the engine serves, and allow
/// it on a yes. `Ok(true)` when the kind is allowed now, `Ok(false)` when the
/// person said no (or answered too quickly to have read it).
pub fn allow(
    oj: &Oj<'_>,
    served: Option<&Path>,
    asked_patch: &str,
    kind: &str,
    ask: &dyn Ask,
    quickest: Duration,
) -> Result<bool, String> {
    kind_ok(kind)?;
    let patch = bound_patch(served, asked_patch)?;
    let shown = oj.grant(kind, &patch, &["--show", "--json"])?;
    if shown.kind != kind {
        return Err(format!("oj grant answered for {}, not {kind}", shown.kind));
    }
    if shown.worker == Some(false) || shown.allowed {
        return Ok(true);
    }
    let hashed = shown.version.len() == 64 && shown.version.bytes().all(|b| b.is_ascii_hexdigit());
    if !hashed {
        return Err(format!("oj grant showed no version of {kind}"));
    }
    if ASKING.swap(true, Ordering::SeqCst) {
        return Err("another generator is being asked about".into());
    }
    let words = dialog(&shown);
    let began = Instant::now();
    let yes = ask.ask(&words);
    let read = began.elapsed() >= quickest;
    ASKING.store(false, Ordering::SeqCst);
    if !(yes && read) {
        return Ok(false);
    }
    // The version shown is the one allowed, or none: `oj` refuses when the
    // kind's folder changed while the dialog was open.
    let granted = oj.grant(kind, &patch, &["--json", "--version", &shown.version])?;
    Ok(granted.allowed && granted.version == shown.version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Answer {
        yes: bool,
        seen: Mutex<Vec<Dialog>>,
        meanwhile: Box<dyn Fn() + Send + Sync>,
    }

    impl Answer {
        fn new(yes: bool) -> Self {
            Self::doing(yes, || {})
        }
        fn doing(yes: bool, meanwhile: impl Fn() + Send + Sync + 'static) -> Self {
            Answer {
                yes,
                seen: Mutex::new(Vec::new()),
                meanwhile: Box::new(meanwhile),
            }
        }
        fn asked(&self) -> usize {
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
    static TURN: Mutex<()> = Mutex::new(());

    fn codex() -> Shown {
        Shown {
            kind: "picture.codex".into(),
            worker: None,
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

    #[test]
    fn the_dialog_is_built_from_what_oj_grant_showed() {
        let words = dialog(&codex());
        assert_eq!(words.title, "Allow ChatGPT?");
        assert_eq!(
            words.lines,
            vec![
                "Runs “python3 -B -E -s worker.py” from /home/sam/.local/share/openjammer/core/kinds/picture.codex, which uses codex.",
                "Sends your words to OpenAI, may change ~/.codex and each picture counts against your plan.",
                "Remembered for this version only: a changed one asks again.",
            ]
        );
        // A kind that sends nothing and costs nothing says so.
        let quiet = Shown {
            kind: "test.local".into(),
            needs: vec![],
            sends: vec![],
            costs: None,
            ..codex()
        };
        let words = dialog(&quiet);
        assert_eq!(words.title, "Allow Local?");
        assert_eq!(words.lines[1], "It reaches nothing outside this computer.");
        assert!(words.lines.len() <= 3);
        // ComfyUI: its server, counted.
        let comfy = Shown {
            kind: "picture.comfyui".into(),
            needs: vec![Need {
                what: "net".into(),
                detail: String::new(),
            }],
            sends: vec!["comfyui".into()],
            ..codex()
        };
        let words = dialog(&comfy);
        assert_eq!(words.title, "Allow ComfyUI?");
        assert_eq!(words.lines[1], "Sends your words to your ComfyUI server.");
        assert!(!words.lines[0].contains("which uses"));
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
        assert!(kind_ok(&"a".repeat(129)).is_err());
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
        assert_eq!(allowed, Ok(true));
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
        assert_eq!(answer, Ok(true));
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
        assert_eq!(answer, Ok(false));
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
        assert_eq!(answer, Ok(false));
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

    #[test]
    fn a_served_engine_runs_the_worker_once_it_is_allowed_here() {
        let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
        let Some(scene) = Scene::new("allow-served") else {
            return;
        };
        let mut spec = super::super::process::tests::spec(scene.oj.clone(), scene.patch.clone());
        spec.env = scene.env.clone();
        let engine = super::super::process::Engine::start(&spec, &|| false).unwrap();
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
        assert_eq!(allowed, Ok(true));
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
