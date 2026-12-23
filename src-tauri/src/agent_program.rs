//! The program an outside agent (Claude Desktop, Claude Code, Codex) starts to
//! reach Openjammer (`packages/oj-door`). The app carries it with its page
//! (`scripts/build-door.ts` puts it in `agent/`), and hands it over from the
//! person's own folder: nothing is downloaded, and it is always the one that
//! belongs to this app.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

/// The extension Claude Desktop opens.
const EXTENSION: &str = "openjammer.mcpb";
/// The same program for everything that starts a command: `node <path>`.
const PROGRAM: &str = "openjammer-agent.mjs";

/// Write the program out and answer with its path, for a line in a terminal.
#[tauri::command]
pub fn agent_program<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    Ok(hand_over(&app, PROGRAM)?.to_string_lossy().into_owned())
}

/// Open the extension in Claude Desktop. Where nothing opens such a file, show
/// it in its folder, from where it can be dragged into Claude Desktop.
#[tauri::command]
pub fn agent_extension_open<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let file = hand_over(&app, EXTENSION)?;
    let opener = app.opener();
    opener
        .open_path(file.to_string_lossy(), None::<&str>)
        .or_else(|_| opener.reveal_item_in_dir(&file))
        .map_err(|error| error.to_string())
}

fn hand_over<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<PathBuf, String> {
    let asset = app
        .asset_resolver()
        .get(format!("agent/{name}"))
        .ok_or_else(|| format!("this build holds no agent/{name}"))?;
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    write_out(
        &home.join(".openjammer").join("for-agents"),
        name,
        &asset.bytes,
    )
    .map_err(|error| error.to_string())
}

/// Put it there whole: an agent may be starting the one that is there.
fn write_out(folder: &Path, name: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    let file = folder.join(name);
    if std::fs::read(&file).is_ok_and(|there| there == bytes) {
        return Ok(file);
    }
    std::fs::create_dir_all(folder)?;
    let part = folder.join(format!("{name}.{}.part", std::process::id()));
    std::fs::write(&part, bytes)?;
    std::fs::rename(&part, &file)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_program_out_whole_and_replaces_an_older_one() {
        let folder = std::env::temp_dir().join(format!("oj-for-agents-{}", std::process::id()));
        let file = write_out(&folder, PROGRAM, b"one").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"one");
        assert_eq!(write_out(&folder, PROGRAM, b"two").unwrap(), file);
        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
