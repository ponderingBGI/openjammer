//! Print the node each workflow would be: `faces object_info.json *.json`.

use oj_comfy::{face, graph};
use serde_json::Value;

fn main() {
    let mut args = std::env::args().skip(1);
    let load =
        |path: &str| -> Option<Value> { serde_json::from_slice(&std::fs::read(path).ok()?).ok() };
    let classes = args
        .next()
        .and_then(|path| load(&path))
        .expect("the server's object_info");
    let classes = classes.as_object().expect("object_info is an object");
    for path in args {
        let Some(mut workflow) = load(&path) else {
            continue;
        };
        if let Some(closed) = face::closed(&workflow) {
            workflow = closed;
        }
        println!("== {path}");
        match graph::read(&workflow, classes) {
            Ok(graph) => {
                let face = face::face(&workflow, &graph, classes);
                let manifest = face::manifest("comfy.it", &face);
                print!("{manifest}");
                if let Err(errors) = oj_core::parse_kind(&manifest) {
                    println!("# not a kind: {errors:?}");
                }
                if !face.missing.is_empty() {
                    println!("# missing {:?}", face.missing);
                }
            }
            Err(why) => println!("# {why}"),
        }
    }
}
