//! Where the assistants are on this computer, and how each is started.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::serve::Door;
use super::talks::{pi_talks, Talk};
use super::Reach;

/// What a start finds in its room.
pub const INSTRUCTIONS: &str = "instructions.md";
pub const TOOLS: &str = "tools.json";
pub const PI_EXTENSION: &str = "openjammer.mjs";
/// Where one works that has no folder of the person's.
pub const EMPTY: &str = "empty";
/// Gives Pi the tools of Openjammer, and has it ask before it acts.
pub const PI: &str = include_str!("openjammer.mjs");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Who {
    Claude,
    Codex,
    Pi,
    Agy,
}

impl Who {
    pub fn name(self) -> &'static str {
        match self {
            Who::Claude => "Claude Code",
            Who::Codex => "Codex",
            Who::Pi => "Pi",
            Who::Agy => "Antigravity",
        }
    }

    fn program(self) -> &'static str {
        match self {
            Who::Claude => "claude",
            Who::Codex => "codex",
            Who::Pi => "pi",
            Who::Agy => "agy",
        }
    }
}

/// Every folder programs are looked for in: the ones the app was started
/// with, then where these install themselves, which an app that was not
/// started from a terminal is often not told of.
fn folders() -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::home_dir() {
        for own in [
            ".local/bin",
            ".claude/local",
            ".bun/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".local/share/mise/shims",
            "AppData/Roaming/npm",
        ] {
            all.push(home.join(own));
        }
    }
    all.extend(["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"].map(PathBuf::from));
    let mut seen = std::collections::HashSet::new();
    all.retain(|folder| folder.is_absolute() && seen.insert(folder.clone()));
    all
}

fn find_in(folders: &[PathBuf], program: &str) -> Option<PathBuf> {
    let names = if cfg!(windows) {
        vec![format!("{program}.exe"), format!("{program}.cmd")]
    } else {
        vec![program.to_string()]
    };
    folders
        .iter()
        .flat_map(|folder| names.iter().map(move |name| folder.join(name)))
        .find(|file| runs(file))
}

#[cfg(unix)]
fn runs(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata()
        .is_ok_and(|it| it.is_file() && it.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn runs(file: &Path) -> bool {
    file.is_file()
}

/// A program by its name, wherever these are.
pub fn named(program: &str) -> Option<PathBuf> {
    find_in(&folders(), program)
}

pub fn find(who: Who) -> Option<PathBuf> {
    named(who.program())
}

pub fn here() -> Vec<Who> {
    let folders = folders();
    [Who::Claude, Who::Codex, Who::Pi, Who::Agy]
        .into_iter()
        .filter(|who| find_in(&folders, who.program()).is_some())
        .collect()
}

/// The folders to look in, for what a program starts itself: Pi needs `node`.
pub fn path() -> OsString {
    std::env::join_paths(folders()).unwrap_or_default()
}

/// A model by its name, never an option.
fn is_model(model: &str) -> bool {
    model.len() <= 80
        && model.starts_with(|c: char| c.is_ascii_alphanumeric())
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._:/-[]".contains(c))
}

/// How long it thinks, by the word its program has for it, never an option.
pub fn is_level(level: &str) -> bool {
    !level.is_empty() && level.len() <= 20 && level.chars().all(|c| c.is_ascii_lowercase())
}

/// What it is told where nobody chose: they are playing, and wait for it.
pub const LEVEL: &str = "low";

/// How `who` is started with this reach. An empty `model` is the one it uses
/// by itself, and an empty `level` likewise. `data` is where Openjammer keeps
/// its own things.
#[allow(clippy::too_many_arguments)]
pub fn command(
    who: Who,
    program: &Path,
    model: &str,
    level: &str,
    room: &Path,
    reach: &Reach,
    door: &Door,
    talk: &Talk,
    data: &Path,
) -> Result<Command, String> {
    if !model.is_empty() && !is_model(model) {
        return Err(format!("{model} is no name of a model."));
    }
    if !level.is_empty() && !is_level(level) {
        return Err(format!("{level} is no level of reasoning."));
    }
    let mut command = Command::new(program);
    command
        .args(match who {
            Who::Claude => claude(room, reach, door, talk),
            // What it may do comes with its thread (`guard`).
            Who::Codex => vec!["app-server".into()],
            Who::Pi => pi(room, reach, talk, data),
            Who::Agy => agy(reach),
        })
        .current_dir(match &reach.folder {
            Some(folder) => folder.clone(),
            // These two find a conversation by the folder it was in.
            None if talk.is_kept() => {
                let empty = data.join("assistant-empty");
                std::fs::create_dir_all(&empty).map_err(|e| e.to_string())?;
                empty
            }
            None => room.join(EMPTY),
        })
        .env("PATH", path())
        .env("OPENJAMMER_TOOLS_URL", &door.url)
        // Never on the command line, which every program here can read.
        .env("OPENJAMMER_TOOLS_KEY", &door.key)
        .env("OPENJAMMER_TOOLS", room.join(TOOLS))
        .env("OPENJAMMER_ASKS", if reach.unasked { "0" } else { "1" });
    // These two are told their model on the line they are spoken to.
    if !model.is_empty() && !matches!(who, Who::Codex | Who::Agy) {
        command.args(["--model", model]);
    }
    match who {
        Who::Claude => command.args(["--effort", if level.is_empty() { LEVEL } else { level }]),
        // Left out, it is what Pi is set to, as with the model.
        Who::Pi if !level.is_empty() => command.args(["--thinking", level]),
        // Codex is told with each thing it is asked, and to Antigravity it is
        // part of the model.
        _ => &mut command,
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

/// Antigravity writes files without asking, in its folder and outside it. This
/// has it ask before every tool; what only looks is answered in `guard`.
pub const GATE: &str = "gate";
/// Where in it Antigravity finds what to run before a tool.
pub const HOOKS: &str = "gate/.agents/hooks.json";

pub fn hooks() -> String {
    let ask = r#"{"decision":"force_ask"}"#;
    // `cmd` prints quotes as they stand, `sh` takes them off.
    let command = if cfg!(windows) {
        format!("echo {ask}")
    } else {
        format!("echo '{ask}'")
    };
    json!({ "openjammer": { "PreToolUse": [{ "matcher": "*", "hooks": [{ "command": command }] }] } })
        .to_string()
}

/// An agent of Antigravity that has none of the tools it comes with. It finds
/// it in the folder it starts in, which is the empty one of its room.
pub const AGENT: &str = ".agents/agents/openjammer.md";

pub fn agent(instructions: &str) -> String {
    format!(
        "---\nname: openjammer\ndescription: Works in Openjammer for a musician.\nexcludeDefaultComponents: true\ntools: []\ninheritMcp: false\nsubagent: false\ncommandExecutionPolicy: off\n---\n\n{instructions}\n"
    )
}

fn agy(reach: &Reach) -> Vec<OsString> {
    let more: &[&str] = match reach {
        Reach { folder: None, .. } => &[
            "--agent",
            "openjammer",
            "--include-default-customizations=false",
        ],
        Reach { unasked: true, .. } => &["--dangerously-skip-permissions"],
        Reach { .. } => &[],
    };
    ["acp"].iter().chain(more).map(OsString::from).collect()
}

fn claude(room: &Path, reach: &Reach, door: &Door, talk: &Talk) -> Vec<OsString> {
    let servers = json!({ "mcpServers": { "openjammer": {
        "type": "http",
        "url": door.url,
        "headers": { "Authorization": "Bearer ${OPENJAMMER_TOOLS_KEY}" },
        // Its tools are what it is here for: never looked up first.
        "alwaysLoad": true,
    } } });
    let mut args: Vec<OsString> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--allowedTools",
        "mcp__openjammer__*,WebSearch",
        "--mcp-config",
        &servers.to_string(),
    ]
    .map(OsString::from)
    .to_vec();
    args.extend(
        match (&talk.on, &talk.new) {
            (Some(on), _) => vec!["--resume", on],
            (None, Some(new)) => vec!["--session-id", new],
            _ => vec!["--no-session-persistence"],
        }
        .into_iter()
        .map(OsString::from),
    );
    let instructions = room.join(INSTRUCTIONS).into_os_string();
    let more: &[&str] = match reach {
        Reach { folder: None, .. } => &[
            "--restricted",
            "--strict-mcp-config",
            "--tools",
            "WebSearch",
            "--permission-prompts",
            "none",
            "--system-prompt-file",
        ],
        Reach { unasked: true, .. } => &[
            "--permission-mode",
            "bypassPermissions",
            "--append-system-prompt-file",
        ],
        Reach { .. } => &[
            "--permission-prompt-tool",
            "mcp__openjammer__allow",
            "--append-system-prompt-file",
        ],
    };
    args.extend(more.iter().map(OsString::from));
    args.push(instructions);
    args
}

fn pi(room: &Path, reach: &Reach, talk: &Talk, data: &Path) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["--mode", "rpc"].map(OsString::from).to_vec();
    match talk.id() {
        Some(id) => args.extend([
            "--session-dir".into(),
            pi_talks(data).into_os_string(),
            "--session-id".into(),
            id.into(),
        ]),
        None => args.push("--no-session".into()),
    }
    args.push("--extension".into());
    args.push(room.join(PI_EXTENSION).into_os_string());
    let more: &[&str] = if reach.folder.is_none() {
        &[
            "--no-builtin-tools",
            "--no-extensions",
            "--no-skills",
            "--no-prompt-templates",
            "--no-context-files",
            "--system-prompt",
        ]
    } else {
        &["--append-system-prompt"]
    };
    args.extend(more.iter().map(OsString::from));
    args.push(room.join(INSTRUCTIONS).into_os_string());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(who: Who, reach: &Reach) -> String {
        let door = Door {
            url: "http://127.0.0.1:1/tools/1".into(),
            key: "secret".into(),
        };
        let command = command(
            who,
            Path::new("/bin/x"),
            "opus",
            "high",
            Path::new("/r"),
            reach,
            &door,
            &Talk::default(),
            Path::new("/d"),
        );
        let command = command.unwrap();
        let args: Vec<_> = command.get_args().map(|a| a.to_string_lossy()).collect();
        args.join(" ")
    }
    fn full(unasked: bool) -> Reach {
        Reach {
            folder: Some("/work".into()),
            unasked,
        }
    }

    #[test]
    fn by_itself_it_gets_nothing_of_the_computer() {
        let claude = args(Who::Claude, &Reach::default());
        for word in ["--restricted", "--strict-mcp-config", "--tools WebSearch"] {
            assert!(claude.contains(word), "{claude}");
        }
        assert!(!claude.contains("bypass"));
        let pi = args(Who::Pi, &Reach::default());
        for word in ["--no-builtin-tools", "--no-extensions", "--no-skills"] {
            assert!(pi.contains(word), "{pi}");
        }
        // Not even where nobody would be asked any more.
        let loose = Reach {
            folder: None,
            unasked: true,
        };
        assert!(!args(Who::Claude, &loose).contains("bypass"));
    }

    #[test]
    fn with_a_folder_it_asks_until_it_need_not() {
        let asks = args(Who::Claude, &full(false));
        assert!(asks.contains("--permission-prompt-tool mcp__openjammer__allow"));
        assert!(!asks.contains("bypass") && !asks.contains("--restricted"));
        assert!(args(Who::Claude, &full(true)).contains("--permission-mode bypassPermissions"));
    }

    #[test]
    fn the_key_is_on_no_command_line_and_a_model_is_no_option() {
        for who in [Who::Claude, Who::Codex, Who::Pi] {
            assert!(!args(who, &full(true)).contains("secret"));
        }
        for model in ["--dangerously-skip-permissions", "a b", "-x", "a\nb"] {
            assert!(!is_model(model), "{model}");
        }
        for model in ["opus", "claude-opus-5-6[1m]", "openai/gpt-6.3-astra:high"] {
            assert!(is_model(model), "{model}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_a_program_that_can_run_is_found() {
        use std::os::unix::fs::PermissionsExt;
        let room = std::env::temp_dir().join(format!("oj-find-{}", uuid::Uuid::new_v4()));
        let (one, two) = (room.join("one"), room.join("two"));
        for folder in [&one, &two] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("claude"), "").unwrap();
        }
        let folders = [one, two.clone()];
        assert_eq!(find_in(&folders, "claude"), None);
        std::fs::set_permissions(two.join("claude"), PermissionsExt::from_mode(0o755)).unwrap();
        assert_eq!(find_in(&folders, "claude"), Some(two.join("claude")));
        std::fs::remove_dir_all(&room).unwrap();
    }
}
