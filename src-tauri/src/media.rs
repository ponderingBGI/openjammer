//! Whether the page can play a video or a sound by itself. On Linux the
//! webview does so through GStreamer, and without the part that finds the
//! sound card (`gst-plugins-good`) it does not say so: its whole process ends.
//! The page asks first.

/// Where the systems keep the parts of GStreamer.
#[cfg(target_os = "linux")]
fn folders() -> Vec<std::path::PathBuf> {
    let own = [
        "GST_PLUGIN_PATH_1_0",
        "GST_PLUGIN_PATH",
        "GST_PLUGIN_SYSTEM_PATH_1_0",
        "GST_PLUGIN_SYSTEM_PATH",
    ];
    let mut all: Vec<_> = own
        .iter()
        .filter_map(std::env::var_os)
        .flat_map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .collect();
    let arch = std::env::consts::ARCH;
    all.extend(
        [
            "/usr/lib/gstreamer-1.0".to_string(),
            "/usr/lib64/gstreamer-1.0".to_string(),
            "/usr/local/lib/gstreamer-1.0".to_string(),
            format!("/usr/lib/{arch}-linux-gnu/gstreamer-1.0"),
        ]
        .map(Into::into),
    );
    all
}

#[tauri::command(async)]
pub fn media_plays() -> bool {
    #[cfg(target_os = "linux")]
    return folders()
        .iter()
        .any(|folder| folder.join("libgstautodetect.so").is_file());
    #[cfg(not(target_os = "linux"))]
    true
}
