//! The browser build: `oj-web` compiled to WebAssembly and spoken to through
//! its three exports, as a page does.

use std::path::Path;
use std::process::Command;
use wasmtime::{Engine, Instance, Module, Store};

#[test]
fn the_core_runs_as_one_module_with_no_imports() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    // A target folder of its own, so this build never waits for the one that
    // runs this test.
    let target = core.join("target/web");
    let built = Command::new(env!("CARGO"))
        .current_dir(&core)
        .args(["build", "--release", "-p", "oj-web"])
        .args(["--target", "wasm32-unknown-unknown", "--target-dir"])
        .arg(&target)
        .output()
        .expect("cargo runs");
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let file = target.join("wasm32-unknown-unknown/release/oj_web.wasm");
    let bytes = std::fs::read(&file).unwrap();
    // Small enough to send to a page without a second thought.
    assert!(bytes.len() < 1_000_000, "{} bytes", bytes.len());

    let engine = Engine::default();
    let module = Module::new(&engine, &bytes).unwrap();
    assert_eq!(module.imports().count(), 0, "a page gives it nothing");
    let mut store = Store::new(&engine, ());
    let instance = Instance::new(&mut store, &module, &[]).unwrap();
    let memory = instance.get_memory(&mut store, "memory").unwrap();
    let request = instance
        .get_typed_func::<u32, u32>(&mut store, "oj_request")
        .unwrap();
    let say = instance
        .get_typed_func::<f64, u32>(&mut store, "oj_say")
        .unwrap();
    let answer = instance
        .get_typed_func::<(), u32>(&mut store, "oj_answer")
        .unwrap();
    let mut ask = |text: &str| -> String {
        let at = request.call(&mut store, text.len() as u32).unwrap() as usize;
        memory.data_mut(&mut store)[at..at + text.len()].copy_from_slice(text.as_bytes());
        let length = say.call(&mut store, 1_800_000_000_000.0).unwrap() as usize;
        let at = answer.call(&mut store, ()).unwrap() as usize;
        String::from_utf8(memory.data(&store)[at..at + length].to_vec()).unwrap()
    };

    // The shipped kinds are known from their manifests alone.
    for kind in ["audio.saw", "audio.lowpass", "audio.gain"] {
        let manifest = std::fs::read_to_string(core.join("kinds").join(kind).join("kind.oj"));
        assert_eq!(ask(&format!("kind\n{}", manifest.unwrap())), "ok", "{kind}");
    }
    let patch = "node osc audio.saw\nnode lp audio.lowpass\nnode out audio.gain\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio";
    assert_eq!(ask(&format!("load\n{patch}")), "ok");
    assert_eq!(ask("set lp.cutoff 800"), "undo unset lp.cutoff\nok");
    let said = ask("wire out.audio -> osc.freq");
    assert!(
        said.starts_with("why ") && said.ends_with("refused"),
        "{said}"
    );
    assert!(ask("layout tidy").contains("layout node lp place x=240 y=0"));
    let said = ask("peer page");
    assert!(
        said.contains("stamped 1800000000000.0@page node osc audio.saw"),
        "{said}"
    );
    assert!(ask("patch").contains("is node lp audio.lowpass cutoff=800"));
}
