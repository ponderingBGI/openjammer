//! The browser build: `oj-web` compiled to WebAssembly and spoken to through
//! its three exports, as a page does.

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use wasmtime::{Engine, Instance, Memory, Module, Store, TypedFunc};

/// The two modules a page fetches, built once for all the tests here: its
/// engine, and what reads sound files for it.
fn modules() -> &'static [Vec<u8>; 2] {
    static BUILT: OnceLock<[Vec<u8>; 2]> = OnceLock::new();
    BUILT.get_or_init(|| {
        let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        // A target folder of its own, so this build never waits for the one
        // that runs this test.
        let target = core.join("target/web");
        let built = Command::new(env!("CARGO"))
            .current_dir(&core)
            .args(["build", "--release", "-p", "oj-web", "-p", "oj-web-files"])
            .args(["--target", "wasm32-unknown-unknown", "--target-dir"])
            .arg(&target)
            .output()
            .expect("cargo runs");
        assert!(
            built.status.success(),
            "{}",
            String::from_utf8_lossy(&built.stderr)
        );
        ["oj_web.wasm", "oj_web_files.wasm"].map(|file| {
            std::fs::read(target.join("wasm32-unknown-unknown/release").join(file)).unwrap()
        })
    })
}

/// The page's engine.
fn module() -> &'static [u8] {
    &modules()[0]
}

/// The engine every page here runs on, so that they can share what is compiled.
static ENGINE: LazyLock<Engine> = LazyLock::new(Engine::default);

/// The compiled form of a module: made once, however many pages load it. A
/// page still gets an instance of its own.
fn compiled(wasm: &[u8]) -> Module {
    type Slot = Arc<OnceLock<Module>>;
    static MADE: LazyLock<Mutex<HashMap<Vec<u8>, Slot>>> = LazyLock::new(Mutex::default);
    let slot = MADE
        .lock()
        .unwrap()
        .entry(wasm.to_vec())
        .or_default()
        .clone();
    slot.get_or_init(|| Module::new(&ENGINE, wasm).unwrap())
        .clone()
}

/// A kind's `oj_process`: the node's state, the kind's table, the frames and
/// the sample rate.
type Process = TypedFunc<(i32, i32, i32, f32), ()>;

/// What a page does with the module: it says lines to it, and it runs the
/// kinds for it, each a module of its own.
struct Page {
    store: Store<()>,
    memory: Memory,
    core: Instance,
    kinds: Vec<(Memory, Process)>,
    /// A module that fails the next time it is called, as a kind that traps does.
    breaks: Option<usize>,
}

impl Page {
    fn new() -> Page {
        let module = compiled(module());
        let mut store = Store::new(&ENGINE, ());
        let core = Instance::new(&mut store, &module, &[]).unwrap();
        let memory = core.get_memory(&mut store, "memory").unwrap();
        Page {
            store,
            memory,
            core,
            kinds: Vec::new(),
            breaks: None,
        }
    }

    fn call<P: wasmtime::WasmParams, R: wasmtime::WasmResults>(
        &mut self,
        name: &str,
        with: P,
    ) -> R {
        let function = self.core.get_typed_func::<P, R>(&mut self.store, name);
        function.unwrap().call(&mut self.store, with).unwrap()
    }

    fn say(&mut self, text: &str) -> String {
        let at = self.call::<u32, u32>("oj_request", text.len() as u32) as usize;
        self.memory.data_mut(&mut self.store)[at..at + text.len()].copy_from_slice(text.as_bytes());
        let length = self.call::<f64, u32>("oj_say", 1_800_000_000_000.0) as usize;
        let at = self.call::<(), u32>("oj_answer", ()) as usize;
        String::from_utf8(self.memory.data(&self.store)[at..at + length].to_vec()).unwrap()
    }

    /// Say `blob <hash>` with these bytes as its body, as a page gives the
    /// bytes a `blob:` constant names.
    fn give(&mut self, hex: &str, bytes: &[u8]) -> String {
        self.send(&format!("blob {hex}"), bytes)
    }

    /// Give it a song as a page does: another module reads the file, and
    /// this one takes it part by part.
    fn give_song(&mut self, hex: &str, bytes: &[u8]) {
        let mut reader = oj_web_files::Files::default();
        let head = reader.say(&format!("wave {hex}"), bytes);
        let head = head.strip_suffix("\nok").expect(&head);
        assert_eq!(self.send(head, &[]), "ok");
        loop {
            let said = reader.say("wave next", &[]);
            let bytes = reader.bytes();
            if said == "part\nok" {
                assert_eq!(self.send(&format!("wave {hex} part"), bytes), "ok");
                continue;
            }
            let found = |name: &str| {
                let words = said.lines().next().unwrap().split(' ');
                let mut values = words.filter_map(|word| word.strip_prefix(name));
                values.next().expect(&said).to_string()
            };
            let end = format!("wave {hex} end {} {}", found("bpm="), found("first="));
            assert_eq!(self.send(&end, bytes), "ok");
            return;
        }
    }

    /// Say a request that has bytes as its body.
    fn send(&mut self, request: &str, bytes: &[u8]) -> String {
        let mut request = format!("{request}\n").into_bytes();
        request.extend_from_slice(bytes);
        let at = self.call::<u32, u32>("oj_request", request.len() as u32) as usize;
        self.memory.data_mut(&mut self.store)[at..at + request.len()].copy_from_slice(&request);
        let length = self.call::<f64, u32>("oj_say", 0.0) as usize;
        let at = self.call::<(), u32>("oj_answer", ()) as usize;
        String::from_utf8(self.memory.data(&self.store)[at..at + length].to_vec()).unwrap()
    }

    /// The pixels of the picture the last `pixels` request named.
    fn pixels(&mut self) -> Vec<u8> {
        let at = self.call::<(), u32>("oj_pixels", ()) as usize;
        let length = self.call::<(), u32>("oj_pixels_len", ()) as usize;
        self.memory.data(&self.store)[at..at + length].to_vec()
    }

    /// Instantiate a kind's module and tell the core about it.
    fn load(&mut self, id: &str, wasm: &[u8]) {
        let module = compiled(wasm);
        let kind = Instance::new(&mut self.store, &module, &[]).unwrap();
        let memory = kind.get_memory(&mut self.store, "memory").unwrap();
        let state = kind
            .get_typed_func::<(), i32>(&mut self.store, "oj_state_bytes")
            .unwrap()
            .call(&mut self.store, ())
            .unwrap();
        let process = kind.get_typed_func(&mut self.store, "oj_process").unwrap();
        let size = memory.data_size(&self.store);
        let said = self.say(&format!("module {id} {size} {state}"));
        assert_eq!(said, format!("module {}\nok", self.kinds.len()), "{id}");
        self.kinds.push((memory, process));
    }

    /// Run one block of sound and everything that ticks inside it, the way
    /// a page does: do what the core says until it says nothing.
    fn run(&mut self, frames: usize) -> Vec<f32> {
        self.call::<u32, ()>("oj_run", frames as u32);
        loop {
            let at = self.call::<(), u32>("oj_next", ()) as usize;
            if at == 0 {
                break;
            }
            let words = self.memory.data(&self.store)[at..at + 24]
                .as_chunks::<4>()
                .0;
            let words: Vec<u32> = words.iter().map(|b| u32::from_le_bytes(*b)).collect();
            let (what, a, b, len) = (
                words[0],
                words[2] as usize,
                words[3] as usize,
                words[4] as usize,
            );
            let (memory, process) = self.kinds[words[1] as usize].clone();
            let grow = |store: &mut Store<()>, end: usize| {
                let have = memory.data_size(&*store);
                match end > have {
                    true => memory
                        .grow(store, (end - have).div_ceil(65536) as u64)
                        .is_ok(),
                    false => true,
                }
            };
            let failed = match what {
                1 if !grow(&mut self.store, a + len) => 2,
                1 => {
                    let bytes = self.memory.data(&self.store)[b..b + len].to_vec();
                    memory.data_mut(&mut self.store)[a..a + len].copy_from_slice(&bytes);
                    0
                }
                2 if self.breaks == Some(words[1] as usize) => {
                    self.breaks = None;
                    1
                }
                2 => {
                    let with = (a as i32, b as i32, len as i32, f32::from_bits(words[5]));
                    process.call(&mut self.store, with).is_err() as u32
                }
                3 => match memory.data(&self.store).get(a..a + len).map(<[u8]>::to_vec) {
                    Some(bytes) => {
                        self.memory.data_mut(&mut self.store)[b..b + len].copy_from_slice(&bytes);
                        0
                    }
                    None => 3,
                },
                4 if !grow(&mut self.store, a + len) => 2,
                4 => {
                    memory.data_mut(&mut self.store)[a..a + len].fill(0);
                    0
                }
                other => panic!("the core asked for {other}"),
            };
            if failed != 0 {
                self.call::<u32, ()>("oj_failed", failed);
            }
        }
        let at = self.call::<(), u32>("oj_heard", ()) as usize;
        let len = self.call::<(), u32>("oj_heard_len", ()) as usize;
        let heard = self.memory.data(&self.store)[at..at + len * 4]
            .as_chunks::<4>()
            .0;
        heard.iter().map(|b| f32::from_le_bytes(*b)).collect()
    }
}

/// A page with every kind the host can see: the manifests, the patches of
/// kinds made of one, and the modules.
fn page_with_kinds(library: &oj::kinds::Library) -> Page {
    let mut page = Page::new();
    for found in library.kinds.values() {
        assert_eq!(page.say(&format!("kind\n{}", found.manifest())), "ok");
    }
    for (id, found) in &library.kinds {
        if let Some(inner) = found.inner() {
            assert_eq!(page.say(&format!("inside {id}\n{inner}")), "ok", "{id}");
        } else if found.dir.is_some() && found.spec.worker.is_empty() {
            page.load(id, &library.wasm(id).unwrap().0);
        }
    }
    page
}

/// Play one example in a page and on the host, and compare everything both give.
/// False for an example a page cannot run.
fn compare(path: &Path) -> bool {
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    let loaded = oj::load(path, &[]).unwrap();
    // A page does not run a kind made by a worker program, and the host
    // runs one only once a person allowed it: `tests/pictures.rs`
    // renders such an example against a fake server.
    let kinds = &loaded.library.kinds;
    if loaded
        .patch
        .nodes
        .iter()
        .any(|node| !kinds[&node.kind].spec.worker.is_empty())
    {
        return false;
    }
    let rate = 48_000;
    let host = oj::render(&loaded, 0.5, rate).unwrap();
    assert!(host.faults.is_empty(), "{name}: {:?}", host.faults);

    let mut page = page_with_kinds(&loaded.library);
    let text = std::fs::read_to_string(path).unwrap();
    assert_eq!(page.say(&format!("load\n{text}")), "ok", "{name}");
    // The page gives the bytes the patch names, as it fetched them.
    let mut store = oj::blobs::Store::beside(path);
    for hash in oj::blobs::named_within(&loaded.patch, &loaded.library.specs()).keys() {
        let hex = oj::hash::hex(hash);
        let missing = page.say("missing");
        assert!(missing.contains(&hex), "{name}");
        let bytes = store.get(hash).unwrap();
        // The file of a song is never given to the engine that sounds.
        if missing.contains(&format!("missing wave:{hex}")) {
            page.give_song(&hex, &bytes);
            assert_eq!(page.say("missing"), "ok", "{name}");
            continue;
        }
        let mut wrong = bytes.to_vec();
        wrong[0] ^= 1;
        assert!(page.give(&hex, &wrong).ends_with("refused"), "{name}");
        assert_eq!(page.give(&hex, &bytes), "ok", "{name}");
        assert!(!page.say("missing").contains(&hex), "{name}");
    }
    assert_eq!(page.say("missing"), "ok", "{name}");
    assert_eq!(page.say(&format!("run {rate}")), "ok", "{name}");
    let mut samples = Vec::new();
    let mut prints = Vec::new();
    for _ in 0..rate as usize / 2 / oj::BLOCK {
        samples.extend(page.run(oj::BLOCK));
        let told = page.say("told");
        for line in told.lines().filter(|line| *line != "ok") {
            assert!(line.starts_with("print "), "{name}: {line}");
            prints.push(line.to_string());
        }
    }
    // A page gives what its speakers take, held under full scale as a served
    // patch is for its card; a render writes the samples as they are.
    let card: Vec<f32> = host.samples.iter().map(|s| oj::sound::clip(*s)).collect();
    // The same numbers, not nearly the same: one engine, two places.
    let same = |a: &[f32], b: &[f32]| {
        a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits())
    };
    // A render leaves out the frames a late path adds at its start; a
    // page plays live and keeps them.
    let late = host.latency as usize * host.channels;
    assert_eq!(samples.len(), host.samples.len(), "{name}");
    assert!(
        same(&samples[late..], &card[..samples.len() - late]),
        "{name}: the samples differ"
    );
    let said: Vec<String> = host
        .prints
        .iter()
        .map(|p| format!("print {} {}", p.node, oj_core::Const::Text(p.text.clone())))
        .collect();
    assert_eq!(prints, said, "{name}");
    for picture in &host.pictures {
        // A picture.out shows what is wired into it.
        let wire = loaded
            .patch
            .wires
            .iter()
            .find(|w| w.to.node == picture.node);
        let from = wire
            .map(|w| format!("{}.{}", w.from.node, w.from.port))
            .unwrap();
        let size = format!("picture {}x{}", picture.width, picture.height);
        assert_eq!(
            page.say(&format!("watch {from}")),
            format!("value {from} {size}\nok")
        );
        // And the page gets the very pixels the host kept for it.
        let shown = format!("{}x{}", picture.width, picture.height);
        let node = &picture.node;
        assert_eq!(
            page.say(&format!("pixels {node}")),
            format!("pixels {node} {shown}\nok"),
            "{name}"
        );
        assert!(page.pixels() == picture.rgba, "{name}: the pixels differ");
        assert_eq!(
            page.say(&format!("pixels {from}")),
            format!("pixels {from} {shown}\nok"),
            "{name}"
        );
        assert_eq!(page.pixels().len(), picture.rgba.len(), "{name}");
    }
    true
}

#[test]
fn a_page_runs_every_example_to_the_samples_the_host_renders() {
    let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples");
    let examples: Vec<_> = std::fs::read_dir(examples)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "oj"))
        .collect();
    // Each core takes the next example until none is left.
    let (next, ran) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let cores = std::thread::available_parallelism().map_or(1, usize::from);
    std::thread::scope(|scope| {
        for _ in 0..cores {
            scope.spawn(|| {
                while let Some(path) = examples.get(next.fetch_add(1, Ordering::Relaxed)) {
                    ran.fetch_add(usize::from(compare(path)), Ordering::Relaxed);
                }
            });
        }
    });
    let ran = ran.into_inner();
    assert!(ran >= 10, "{ran} examples");
}

#[test]
fn a_page_reads_a_stored_lora_in_the_sandbox() {
    let library = oj::kinds::Library::discover(&oj::kinds::roots(None, &[]));
    let mut page = Page::new();
    for kind in ["lora.read", "ctl.print"] {
        let manifest = library.kinds[kind].manifest();
        assert_eq!(page.say(&format!("kind\n{manifest}")), "ok");
    }
    page.load("lora.read", &library.wasm("lora.read").unwrap().0);
    let header = br#"{"__metadata__":{"modelspec.architecture":"qwen-image/lora"},
        "layer.lora_A.weight":{"shape":[1,2],"dtype":"F16","data_offsets":[0,4]},
        "layer.lora_B.weight":{"shape":[2,1],"dtype":"F16","data_offsets":[4,8]}}"#;
    let mut file = (header.len() as u64).to_le_bytes().to_vec();
    file.extend_from_slice(header);
    file.extend_from_slice(&[0; 8]);
    let hex = oj::hash::hex(&oj::hash::of(&file));
    let patch = format!(
        "node read lora.read file=blob:{hex}\nnode show ctl.print\nwire read.base -> show.text"
    );
    assert_eq!(page.say(&format!("load\n{patch}")), "ok");
    assert_eq!(page.give(&hex, &file), "ok");
    assert_eq!(page.say("run 48000"), "ok");
    page.run(oj::BLOCK);
    assert_eq!(page.say("told"), "print show \"qwen-image\"\nok");
}

#[test]
fn a_page_keeps_running_through_a_kind_that_fails_and_through_edits() {
    let library = oj::kinds::Library::discover(&oj::kinds::roots(None, &[]));
    let mut page = Page::new();
    for kind in ["audio.sine", "audio.gain", "audio.out", "audio.lowpass"] {
        let found = &library.kinds[kind];
        assert_eq!(page.say(&format!("kind\n{}", found.manifest())), "ok");
        if kind != "audio.out" && kind != "audio.lowpass" {
            page.load(kind, &library.wasm(kind).unwrap().0);
        }
    }
    let patch = "node osc audio.sine freq=440\nnode amp audio.gain gain=0.5\nnode out audio.out\n\
                 wire osc.audio -> amp.audio\nwire amp.audio -> out.audio";
    assert_eq!(page.say(&format!("load\n{patch}")), "ok");
    // Nothing runs before the page says so.
    assert!(page.run(64).is_empty());
    assert_eq!(page.say("run 48000"), "ok");
    let loud = |samples: &[f32]| samples.iter().fold(0.0f32, |most, s| most.max(s.abs()));
    let first = page.run(64);
    assert_eq!(first.len(), 64);
    assert!(loud(&first) > 0.01, "{first:?}");
    assert_eq!(page.say("told"), "ok");

    // An edit is taken in at the next block, where the sound goes on from the
    // last sample without a step and is the new one 10 ms later.
    assert_eq!(page.say("set amp.gain 0"), "undo set amp.gain 0.5\nok");
    let faded: Vec<f32> = (0..9).flat_map(|_| page.run(64)).collect();
    assert!((faded[0] - first[63]).abs() < 0.05, "{faded:?}");
    assert_eq!(loud(&faded[481..]), 0.0);
    assert_eq!(page.say("set amp.gain 0.5"), "undo set amp.gain 0\nok");
    assert!(loud(&page.run(64)) > 0.01);

    // A node whose kind has no module here does what its kind does when it
    // fails (a filter lets its input through) and is said so, once, until
    // the page loads the module.
    assert!(page.say("node lp audio.lowpass").ends_with("ok"));
    assert!(page.say("unwire amp.audio").ends_with("ok"));
    assert!(page.say("wire osc.audio -> lp.audio").ends_with("ok"));
    assert!(page.say("wire lp.audio -> amp.audio").ends_with("ok"));
    let through = page.run(64);
    assert!(loud(&through) > 0.2, "{through:?}");
    assert_eq!(
        page.say("told"),
        "failed node 'lp' was silenced: its kind 'audio.lowpass' has no module in this page\nok"
    );
    page.run(64);
    assert_eq!(page.say("told"), "ok");
    page.load("audio.lowpass", &library.wasm("audio.lowpass").unwrap().0);
    assert_eq!(page.say("set lp.cutoff 20"), "undo unset lp.cutoff\nok");
    let filtered = (0..50).map(|_| page.run(64)).last().unwrap();
    assert!(loud(&filtered) < 0.05, "{filtered:?}");
    assert_eq!(page.say("told"), "ok");
    assert_eq!(page.say("unset lp.cutoff"), "undo set lp.cutoff 20\nok");
    // Until the sound from before the edit has died away.
    (0..9).for_each(|_| drop(page.run(64)));

    // A kind that fails while it runs is silenced for good, and said so.
    page.breaks = Some(1);
    assert_eq!(loud(&page.run(64)), 0.0);
    assert_eq!(
        page.say("told"),
        "failed node 'amp' was silenced: its kind failed\nok"
    );
    assert_eq!(loud(&page.run(64)), 0.0);
    assert_eq!(page.say("told"), "ok");
    // It stays silent through an edit elsewhere, and runs again once the
    // page loads its kind's module anew.
    assert_eq!(page.say("set osc.freq 220"), "undo set osc.freq 440\nok");
    assert_eq!(loud(&page.run(64)), 0.0);
    assert_eq!(page.say("told"), "ok");
    page.load("audio.gain", &library.wasm("audio.gain").unwrap().0);
    page.run(64);
    assert!(loud(&page.run(64)) > 0.01);
    assert_eq!(page.say("told"), "ok");
}

#[test]
fn what_a_page_plays_goes_on_when_it_is_put_into_a_group_and_taken_out_of_it() {
    let library = oj::kinds::Library::discover(&oj::kinds::roots(None, &[]));
    let patch =
        "node osc audio.saw freq=110\nnode lp audio.lowpass cutoff=500\nnode out audio.out\n\
                 wire osc.audio -> lp.audio\nwire lp.audio -> out.audio";
    let mut pages = [(); 2].map(|()| page_with_kinds(&library));
    for page in &mut pages {
        assert_eq!(page.say(&format!("load\n{patch}")), "ok");
        assert_eq!(page.say("run 48000"), "ok");
    }
    let [left, changed] = &mut pages;
    let mut same = |changed: &mut Page, what: &str| {
        for block in 0..40 {
            let (want, got) = (left.run(oj::BLOCK), changed.run(oj::BLOCK));
            assert_eq!(got, want, "block {block} after {what}");
        }
    };
    same(changed, "the start");
    let undo = changed.say("group group.1 g osc lp");
    same(changed, "the group");
    // Taken back as the app does it: its lines as one edit.
    assert_eq!(changed.say("hold"), "ok");
    for line in undo.lines().filter_map(|line| line.strip_prefix("undo ")) {
        let said = changed.say(line);
        assert!(said.ends_with("ok"), "{line}: {said}");
    }
    assert_eq!(changed.say("go"), "ok");
    same(changed, "undo");
    assert!(changed.say("group group.1 g osc lp").ends_with("ok"));
    same(changed, "redo");
    assert!(changed.say("ungroup g").ends_with("ok"));
    same(changed, "taking the group apart");
}

#[test]
fn a_page_watches_the_wave_and_the_notes_that_its_cables_carry() {
    let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples");
    let loaded = oj::load(&examples.join("start.oj"), &[]).unwrap();
    let mut page = page_with_kinds(&loaded.library);
    let text = std::fs::read_to_string(examples.join("start.oj")).unwrap();
    assert_eq!(page.say(&format!("load\n{text}")), "ok");
    assert_eq!(page.say("run 48000"), "ok");
    page.run(oj::BLOCK);
    // The first look starts it, so it has heard nothing yet.
    assert_eq!(page.say("watch keys.notes"), "value keys.notes 0\nok");
    assert_eq!(page.say("watch synth.audio"), "value synth.audio 0\nok");
    assert_eq!(page.say("note keys on 60"), "ok");
    let mut loudest = 0.0f32;
    for _ in 0..2048usize.div_ceil(oj::BLOCK) {
        for sample in page.run(oj::BLOCK) {
            loudest = loudest.max(sample.abs());
        }
    }
    assert_eq!(
        page.say("watch keys.notes"),
        "value keys.notes 1 60 +60:102\nok"
    );
    let said = page.say("watch synth.audio");
    let wave: Vec<f32> = said
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("value synth.audio "))
        .unwrap()
        .split(' ')
        .map(|part| part.parse().unwrap())
        .collect();
    assert_eq!(wave.len(), 65, "{said}");
    assert!(loudest > 0.01 && wave[0] > 0.01, "{loudest} {said}");
    assert!(wave[1..].iter().any(|point| point.abs() > 50.0), "{said}");
    assert_eq!(page.say("note keys off 60"), "ok");
    page.run(oj::BLOCK);
    assert_eq!(
        page.say("watch keys.notes"),
        "value keys.notes 1 +60:102\nok"
    );
}

#[test]
fn a_page_watches_what_comes_out_of_a_group_and_of_a_group_in_a_group() {
    let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples");
    let loaded = oj::load(&examples.join("start.oj"), &[]).unwrap();
    let mut page = page_with_kinds(&loaded.library);
    for (id, port, inside) in [
        ("small", "synth", "node synth audio.poly"),
        ("large", "small", "node small small"),
    ] {
        let kind = format!(
            "kind {id}\nin notes event note -> {port}.notes\nout sound stream audio <- {port}.{}",
            if id == "small" { "audio" } else { "sound" }
        );
        assert_eq!(page.say(&format!("kind\n{kind}")), "ok");
        assert_eq!(page.say(&format!("inside {id}\n{inside}")), "ok");
    }
    let patch = "node keys keys.in\nnode g large\nnode out audio.out\n\
                 wire keys.notes -> g.notes\nwire g.sound -> out.audio";
    assert_eq!(page.say(&format!("load\n{patch}")), "ok");
    assert_eq!(page.say("run 48000"), "ok");
    page.run(oj::BLOCK);
    let outputs = ["g.sound", "g/small.sound", "g/small/synth.audio"];
    for output in outputs {
        let said = page.say(&format!("watch {output}"));
        assert_eq!(said, format!("value {output} 0\nok"));
    }
    assert_eq!(page.say("note keys on 60"), "ok");
    for _ in 0..2048usize.div_ceil(oj::BLOCK) {
        page.run(oj::BLOCK);
    }
    let waves = outputs.map(|output| {
        let said = page.say(&format!("watch {output}"));
        said.replace(output, "")
    });
    assert_eq!(waves[0].split(' ').count(), 67, "{}", waves[0]);
    assert!(waves.iter().all(|wave| *wave == waves[0]), "{waves:?}");
}

#[test]
fn the_core_runs_as_one_module_with_no_imports() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let bytes = module();
    // Small enough to send to a page without a second thought: what is
    // sent is gzipped, and what the page compiles is all of it. It plays
    // once the engine is here; what reads sound files comes after it.
    let small = |bytes: &[u8], most: usize, most_sent: usize| {
        assert!(bytes.len() < most, "{} bytes", bytes.len());
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        std::io::Write::write_all(&mut gzip, bytes).unwrap();
        let sent = gzip.finish().unwrap().len();
        assert!(sent < most_sent, "{sent} bytes gzipped");
    };
    small(bytes, 1_800_000, 640_000);
    let files = &modules()[1];
    small(files, 1_700_000, 600_000);
    let files = Module::new(&ENGINE, files).unwrap();
    assert_eq!(files.imports().count(), 0, "a page gives it nothing either");

    let engine = Engine::default();
    let module = Module::new(&engine, bytes).unwrap();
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

/// The frames of a block of a page's audio thread.
const PAGE_BLOCK: usize = 128;

/// A song and its row of the Decks wait for the same line, each by itself. A
/// page's blocks are twice the host's, so more of a round's end lies in one.
#[test]
fn a_song_on_the_decks_is_heard_with_the_next_round_of_a_loop() {
    let library = oj::kinds::Library::discover(&oj::kinds::roots(None, &[]));
    let mut file = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
    file.extend(48_000u32.to_le_bytes());
    file.extend(96_000u32.to_le_bytes());
    file.extend(b"\x02\0\x10\0data");
    file.extend(960_000u32.to_le_bytes());
    file.extend([0, 64].repeat(480_000));
    let size = file.len() as u32 - 8;
    file[4..8].copy_from_slice(&size.to_le_bytes());
    let hex = oj::hash::hex(&oj::hash::of(&file));
    // Bars 3 to 5 go round: the first round ends on a block's first frame, on
    // frame 40 of one, and with 100.3 BPM somewhere else in one.
    for (rate, bpm) in [(48_000.0, 120.0), (44_100.0, 120.0), (48_000.0, 100.3)] {
        let mut page = page_with_kinds(&library);
        let patch = format!(
            "node t ctl.transport bpm={bpm} loop=1 loop_from=8 loop_to=20\n\
             node p audio.player song=blob:{hex}:song.wav start=3 bpm={bpm} first=0\n\
             node decks audio.decks bars=0 start=3\nnode out audio.out\n\
             wire p.audio -> decks.in2\nwire decks.audio -> out.audio"
        );
        assert_eq!(page.say(&format!("load\n{patch}")), "ok");
        page.give_song(&hex, &file);
        assert_eq!(page.say(&format!("run {rate}")), "ok");
        let frames = |beats: f64| (beats * 60.0 / bpm * rate) as usize;
        let mut heard = Vec::new();
        let mut asked = false;
        while heard.len() < frames(21.0) {
            if !asked && heard.len() > frames(10.0) {
                assert_eq!(page.say("fire p.press"), "ok");
                assert_eq!(page.say("fire decks.go2"), "ok");
                asked = true;
            }
            let block = page.run(PAGE_BLOCK);
            let channels = block.len() / PAGE_BLOCK;
            heard.extend(block.chunks(channels).map(|frame| frame[0]));
        }
        let ends = frames(20.0);
        let comes = heard.iter().position(|x| x.abs() > 0.001);
        assert!(
            comes.is_some_and(|at| (ends - 2..ends + 400).contains(&at)),
            "{rate} {bpm}: {comes:?}, {ends}"
        );
    }
}

#[test]
fn a_page_plays_a_patch_before_its_blobs_and_takes_them_while_it_runs() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/kick.oj");
    let loaded = oj::load(&path, &[]).unwrap();
    let mut page = page_with_kinds(&loaded.library);
    let text = std::fs::read_to_string(&path).unwrap();
    assert_eq!(page.say(&format!("load\n{text}")), "ok");
    assert_eq!(page.say("run 48000"), "ok");
    let mut told = Vec::new();
    let mut before = Vec::new();
    for _ in 0..20 {
        before.extend(page.run(oj::BLOCK));
        told.extend(page.say("told").lines().map(str::to_string));
    }
    // It runs, silent where the sample would be, and says once what it lacks.
    assert!(before.iter().all(|s| *s == 0.0));
    let (hash, _) = oj::blobs::named(&loaded.patch).into_iter().next().unwrap();
    let hex = oj::hash::hex(&hash);
    let missing: Vec<&String> = told.iter().filter(|l| l.starts_with("missing")).collect();
    assert_eq!(missing, [&format!("missing blob:{hex}")]);
    let bytes = oj::blobs::Store::beside(&path).get(&hash).unwrap();
    assert_eq!(page.give(&hex, &bytes), "ok");
    // The next beat plays it.
    let mut after = Vec::new();
    for _ in 0..200 {
        after.extend(page.run(oj::BLOCK));
    }
    assert!(after.iter().any(|s| s.abs() > 0.1));
}
