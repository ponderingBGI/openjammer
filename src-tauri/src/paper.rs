//! The colour of the window before its page is there.
//!
//! A webview is white until its page has painted: a flash, on a dark stage
//! above all. So the window opens in the colour of the theme that was on last,
//! which the page says each time it changes ([`window_paper`]).

use std::path::PathBuf;

use tauri::{window::Color, AppHandle, Manager, Runtime, WebviewWindow};

/// The light theme's canvas: what a first start shows.
const LIGHT: Color = Color(0xF4, 0xF3, 0xF0, 0xFF);

fn kept_at<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("window-paper"))
}

/// A colour as the page writes it: `#161510`.
fn read(text: &str) -> Option<Color> {
    let hex = text.trim().strip_prefix('#')?;
    (hex.len() == 6 && hex.is_ascii())
        .then(|| hex.parse().ok())
        .flatten()
}

/// The colour the window opens in.
pub fn last<R: Runtime>(app: &AppHandle<R>) -> Color {
    kept_at(app)
        .and_then(|at| std::fs::read_to_string(at).ok())
        .and_then(|text| read(&text))
        .unwrap_or(LIGHT)
}

/// The page's canvas has this colour now: the window behind it too, and at the next start.
#[tauri::command]
pub fn window_paper(window: WebviewWindow, colour: String) -> Result<(), String> {
    let paper = read(&colour).ok_or_else(|| format!("not a colour: {colour}"))?;
    window
        .set_background_color(Some(paper))
        .map_err(|e| e.to_string())?;
    let app = window.app_handle();
    if last(app) == paper {
        return Ok(());
    }
    let at = kept_at(app).ok_or("no folder for settings")?;
    if let Some(folder) = at.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    std::fs::write(at, colour).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{read, LIGHT};

    #[test]
    fn a_colour_is_read_as_the_page_writes_it() {
        assert_eq!(read("#F4F3F0\n"), Some(LIGHT));
        for bad in ["", "#", "F4F3F0", "#F4F3F", "#F4F3F0FF", "#zzzzzz", "#éàü"] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }
}
