//! What a program's kinds are on this computer now: read, and compiled where
//! they are new, before the sound is touched. Reading files and compiling
//! take milliseconds that a card does not wait for; what is left to do
//! between two blocks is to put a kind in place that is ready.

use crate::kinds::Library;
use oj_core::Program;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use wasmtime::{Engine, Module};

type Hash = [u8; 32];

/// Reads and compiles kinds for one sandbox, on any thread.
#[derive(Clone)]
pub struct Looker {
    engine: Engine,
    /// Modules compiled before a node asked for them, by the hash of what
    /// they were compiled from.
    compiled: Arc<Mutex<HashMap<Hash, Module>>>,
    /// The version of each kind the sandbox has loaded.
    loaded: Arc<Mutex<HashMap<String, Hash>>>,
}

/// The kinds of one program, looked at.
pub struct Looked {
    /// The written kinds, their sources read once: the version whose grant
    /// is looked up is the text that is built and run.
    pub written: Library,
    versions: HashMap<String, Result<Hash, String>>,
    modules: HashMap<String, Result<Module, String>>,
}

impl Looker {
    pub fn new(engine: Engine) -> Looker {
        Looker {
            engine,
            compiled: Arc::default(),
            loaded: Arc::default(),
        }
    }

    /// Say that the sandbox runs `version` of the kind `id` from now on.
    pub fn is_loaded(&self, id: &str, version: Hash) {
        if let Ok(mut loaded) = self.loaded.lock() {
            loaded.insert(id.to_string(), version);
        }
    }

    /// Look at every kind of `program` that runs in the sandbox.
    pub fn look(&self, program: &Program, library: &Library) -> Looked {
        let mut looked = Looked {
            written: library.held_written(&program.kinds),
            versions: HashMap::new(),
            modules: HashMap::new(),
        };
        let loaded = (self.loaded.lock()).map_or_else(|_| HashMap::new(), |all| all.clone());
        for id in &program.kinds {
            let Some(found) = library.kinds.get(id) else {
                continue;
            };
            if found.dir.is_none() || !found.spec.worker.is_empty() {
                continue;
            }
            let from = match looked.written.kinds.contains_key(id) {
                true => &looked.written,
                false => library,
            };
            let version = from.identity(id);
            // One that may not be built before it is allowed is not.
            let new = version.as_ref().is_ok_and(|v| loaded.get(id) != Some(v));
            if new && !from.built_only_once_allowed(id) {
                let module = from.wasm(id).and_then(|(wasm, _)| self.module(id, &wasm));
                looked.modules.insert(id.clone(), module);
            }
            looked.versions.insert(id.clone(), version);
        }
        looked
    }

    /// The module of `wasm`: the one compiled ahead, or compiled now.
    pub fn module(&self, id: &str, wasm: &[u8]) -> Result<Module, String> {
        let hash = crate::hash::of(wasm);
        // The lock is held to look or to put one in, never while compiling.
        let ahead = (self.compiled.lock().ok()).and_then(|all| all.get(&hash).cloned());
        match ahead {
            Some(module) => Ok(module),
            None => Module::new(&self.engine, wasm).map_err(|e| format!("kind '{id}': {e}")),
        }
    }

    /// Compile `wasm` for whoever asks for it later.
    pub fn compile(&self, wasm: &[u8]) {
        let hash = crate::hash::of(wasm);
        if self.has(&hash) {
            return;
        }
        if let (Ok(module), Ok(mut all)) = (Module::new(&self.engine, wasm), self.compiled.lock()) {
            all.insert(hash, module);
        }
    }

    /// Whether a module of what `hash` is of was compiled ahead.
    pub fn has(&self, hash: &Hash) -> bool {
        self.compiled.lock().is_ok_and(|all| all.contains_key(hash))
    }

    /// For a test: with the module kept under the hash of bytes that are no
    /// module, those bytes give it.
    #[cfg(test)]
    pub fn gives_the_one_compiled_ahead(&self, wasm: &[u8]) -> bool {
        let module = self.compiled.lock().unwrap()[&crate::hash::of(wasm)].clone();
        let none = b"no module";
        let refused = self.module("k", none).is_err();
        let mut all = self.compiled.lock().unwrap();
        all.insert(crate::hash::of(none), module);
        drop(all);
        refused && self.module("k", none).is_ok()
    }
}

impl Looked {
    /// The version of a kind as its files were when they were looked at.
    pub fn version(&self, id: &str, library: &Library) -> Result<Hash, String> {
        match self.versions.get(id) {
            Some(version) => version.clone(),
            None => library.identity(id),
        }
    }

    /// The kind's module, when it was new.
    pub fn module(&self, id: &str) -> Option<Result<Module, String>> {
        self.modules.get(id).cloned()
    }
}
