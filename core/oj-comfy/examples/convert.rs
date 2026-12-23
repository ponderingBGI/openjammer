//! Holds [`oj_comfy::graph`] to ComfyUI's own page: reads workflows and the
//! server's `/object_info` and writes what would be sent for each, for a
//! script to compare with what the page's `graphToPrompt` gives.
//!
//! ```text
//! cargo run -p oj-comfy --example convert -- object_info.json out/ *.json
//! ```

use std::path::Path;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (info, out) = (
        args.next().ok_or("object_info.json?")?,
        args.next().ok_or("out/?")?,
    );
    let classes: serde_json::Value = serde_json::from_slice(&std::fs::read(info)?)?;
    let classes = classes.as_object().ok_or("object_info is not an object")?;
    for file in args {
        let workflow = serde_json::from_slice(&std::fs::read(&file)?)?;
        let name = Path::new(&file).file_name().ok_or("no file name")?;
        let text = match oj_comfy::graph::read(&workflow, classes) {
            Ok(graph) => serde_json::to_string_pretty(&graph.api())?,
            Err(why) => why,
        };
        std::fs::write(Path::new(&out).join(name), text)?;
    }
    Ok(())
}
