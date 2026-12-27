//! Openjammer core for the browser.
//!
//! One WebAssembly module with no imports. A page keeps a patch in it and
//! talks to it in the lines an engine is talked to over its socket: an op is
//! answered with `undo` lines and `ok`, or with `why` lines and `refused`.
//! So a canvas speaks one language, whether the patch is held by an engine
//! on the computer or by this module in the page.
//!
//! It runs the patch too. A kind is a module of its own that this one
//! cannot call, so the page does what [`oj_next`] says until the block is
//! done: copy bytes into a kind's memory, call the kind, copy bytes out.
//!
//! A request is text: a first line, and for some requests a body after it.
//!
//! | Request | Answer |
//! |---|---|
//! | `kind` with a manifest as its body | the kind is known from now on |
//! | `load` with a patch as its body | the patch is this one |
//! | an op | `undo <op>` lines; with a peer name also `stamped <line>` (`layout stamped <line>` for the layout) |
//! | `patch` | the patch as `is <op>` lines |
//! | `check` | `ok` when the patch compiles |
//! | `peer <name>` | ops are stamped from now on; what is loaded is stamped as `stamped <line>` and `layout stamped <line>` lines |
//! | `merge` with stamped ops as its body | `op <op>` for each change to the patch, `problem <reason>` if it does not compile now; a `layout stamped` line is refused |
//! | `log` | every stamped op as a `stamped <line>` |
//! | `layout` and then any of the above but `kind` and `peer` | the same for the layout, which lists as `at <op>` lines |
//! | `layout tidy` | a place for every node that has none, as `layout <op>` lines |
//! | `inside <kind>` with a patch as its body | the kind made of a patch holds this patch |
//! | `inside <kind>`, `inside <kind> layout` | the patch a kind is made of as `is <op>` lines, or its layout inside as `at <op>` lines |
//! | `inside <kind> <change>` | a kind of the project changed, as on `oj serve`: an op of its patch, `layout <op>`, a port line or `remove in\|out <name>` |
//! | `group <kind> <node> <member> ...`, `ungroup <node>` | nodes made into a kind of the project, or such a node taken apart, as one edit and as on `oj serve` |
//! | `own` | the kinds of the project, the groups made here, as `own <kind>` and `own <kind> <change>` lines |
//! | `own load` with such lines as its body, without `own` | the kinds they name are these; the others stay. What changed is said as `own` lines |
//! | `module <kind> <memory bytes> <state bytes>` | `module <number>` for a kind's module the page instantiated |
//! | `run <sample rate>` | the patch runs from now on, see [`Stage`] |
//! | `run <sample rate> sound`, `run <sample rate> pictures` | the same, but this engine runs only the clocks that carry no picture, or only those that do: a page has one of each, see [`Half`] |
//! | `parts` | `ok` when the patch has pictures for another engine to make |
//! | `leave <hash>` | `ok` when only the engine of the pictures reads this blob: its bytes are not asked for here |
//! | `machines` with a name on each line of its body | the MIDI outputs of the computer, which `midi.out` nodes play ([`oj_sent`]) |
//! | `photo` | the bytes of a photo file the page is to decode, at [`oj_bytes`]; none when there is none |
//! | `cameras` | `camera <node> live=<0\|1> side=<pixels> from=<name>` for each `video.in` node: what it wants of the page's cameras |
//! | `camera <node> <width> <height>` with the pixels as its body, `camera <node> said` with words | a frame for that node, and what comes in or why nothing does |
//! | `photo <width> <height> <what was read>` with the pixels as its body, `photo unreadable` with why | the picture of the file last asked for |
//! | `kinds` | a `kind <json>` line for every kind known, as `oj serve` says them |
//! | `told` | `print <node> <text>`, `failed <reason>` and `problem <reason>` lines since it was last asked: the newest 1,000, so ask often enough |
//! | `tap <node>.<port> [<frame>]` | `tap <node>.<port> <frame> <rate> <channels> <base64>`: every sample a stream carried from that frame on, or `-` for none yet |
//! | `past <node> [<frame>]`, `past <node> keep bars <n>\|phrase\|<from> <to>` | what a speaker played last, and a stretch of it kept, as on `oj serve`: `keeping <n>`, and the sound comes under that number after the next blocks ([`oj_made`]) |
//! | `watch <node>.<port>` | `value <port> <what the output holds now>` |
//! | `pixels <node>` or `pixels <node>.<port>` | `pixels <what> <width>x<height>` for the picture a `picture.out` node last read or an output holds; its pixels are at [`oj_pixels`]; `pixels <what> elsewhere` when another engine makes it |
//! | `pixels <what> since <number>` | the same with a number after the size that tells this picture from others, or `pixels <what> same` while it is the one of that number |
//! | `blob <hash>` with the bytes as its body | the bytes a `blob:` constant names, checked against the hash; `ok`, or `refused` when they are not those bytes |
//! | `blob <hash> checked` with the bytes as its body | the same, of bytes the page has checked itself: hashing megabytes takes far longer than a block of sound lasts, so a page does it off its audio thread |
//! | `blob <hash> <size> <offset>` with some of the bytes as its body | the same a piece at a time, in order from 0, of bytes the page has checked: a page that sounds gives one after each block. `missing` names no blob that is on its way |
//! | `holds <node>` | `holds <module> <state> <rate>`: where the state of a node of a module lies, which the page asks the module for sounds of (`oj_sound`) |
//! | `made <node> <hash>` | the sound the node handed over ([`oj_made`]) is kept under this hash. `told` says `missing take:<hash>` once something reads it from the node, and `blob` gives it |
//! | `missing` | `missing blob:<hash>[:name]` for each blob the patch names whose bytes the page has not given |
//! | `note <node> on <key> [<velocity>]`, `off <key>\|all`, `bend <amount>`, `cc <controller> <value>` or `midi <hex bytes>`, with `channel=` and `at=` as on `oj serve` | the note goes to a `keys.in` or `midi.in` node in the block of sound that holds its frame; nothing is stamped |
//! | `ops <op>; <op>; ...` | the ops applied to the patch as one edit, all or none, checked once, as on `oj serve`: `undo <op>` lines for them all, last first, then `undos <n> <n> ...`, how many of those each op has, and each op as `op <op>` |
//! | `song` | the song beside the patch as `at <op>` lines |
//! | `song load` with a song as its body | the song is this one, played from the next block on: `song <op>` lines for what changed, and `problem <reason>` lines when it is not a sound song |
//! | `song <op>` | the op applied to the song, as on `oj serve`: `undo <op>` lines |
//! | `song ops <op>; <op>; ...` | the ops applied to the song all or none, as on `oj serve`: `undo <op>` lines for them all, last first; a refusal says which op, by its place. At most `oj_timeline::host::MOST_OPS` ops in `MOST_BYTES` bytes |
//! | `record`, `record on [punch=<from>-<to>]`, `record off` | `record on\|off [punch=<from>-<to>]`: the armed tracks record what is played into them |
//! | `takes` | what the armed tracks recorded since it was last asked, put in the song: `song <op>` and `took <track> <clip> <source>` lines, `record off` when a transport stopped the recording, `problem <reason>`, then `pending <n>` while n passes are still being recorded |
//! | `transport [<node>] [play\|continue\|pause\|stop\|seek <beat>\|...]` | a transport's status as `transport <node> <status>` lines, or the command taken; a change of tempo, meter, loop or count-in is `edit <op>` lines for the page to make as edits |
//! | `news` | `transport <node> <status>` for each transport that changed, and `problem <reason>` |
//! | `time` | `time <made> <made> <rate>`: the frames made and the sample rate |
//! | `sound <hash> <rate> <channels> <size> <offset>` with `f32` samples as its body | the song plays them: the bytes from `offset` on of `size` in all, in order, so that a page that sounds gives a long one between its blocks; what came is played before the rest is here; `missing` and `told` say `missing sound:<hash>` for those it lacks |
//! | `sound <hash> attacks` with `u32` frames as its body | all of its samples are here, and its strong attacks begin on these: from now on it follows the song's tempo |
//! | `sound <hash> unplayable` with why as its body | said once as a problem, and not asked for again |
//! | `sound <hash> absent` with why as its body | the page does not hold its bytes: said once as a problem, and `missing` goes on naming it |
//! | `wave <hash> <rate> <channels> <frames>`, then `wave <hash> part` with `f32` samples as its body for each, then `wave <hash> end <bpm> <first>` with the `u32` frames of its attacks | the players that name it play it; `missing` and `told` say `missing wave:<hash>` for those they lack, and never `missing blob:` for a file that only players read |
//! | `wave <hash> unplayable` with why as its body | said once as a failure, and not asked for again |
//! | `render <seconds>\|song [tail=] [rate=] [bits=] [format=]` | in a session that has not run: `rendering <settings>`, the patch and song rendered from the start as `oj render` does |
//! | `render next` | after each block: `frames <n> made=<n> total=<n>` for the next block, its bytes so far at [`oj_bytes`]; at the end `rendered ...` with the head and the last bytes of the file at [`oj_bytes`] |
//!
//! `group`, `ungroup` and `inside` answer with the lines for whoever asked
//! (`undo <request>`), those to tell everyone (`op <op>`, `layout <op>`,
//! `inside <kind> <change>`, `kinds changed <kind>`, `problem <reason>`) and
//! those to keep (`stamped`, `layout stamped` and `own` lines). The `own`
//! lines kept in order and given back to `own load` are the project's kinds.
//!
//! An op that would break a patch that compiles is refused. A patch that a
//! merge left broken takes any op that applies, so that it can be mended.
//!
//! From JavaScript, with `wasm` the instance's exports:
//!
//! ```js
//! function say(text) {
//!   const request = new TextEncoder().encode(text);
//!   // Ask for the place first: the memory may grow, and then its buffer is a new one.
//!   const at = wasm.oj_request(request.length);
//!   new Uint8Array(wasm.memory.buffer, at, request.length).set(request);
//!   const length = wasm.oj_say(Date.now());
//!   return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
//! }
//! ```

use oj_core::{
    check_layout, compile, diff, parse_kind, stale_places, tidy_layout, Clock, Const, Doc,
    KindSpec, Kinds, Op, Patch, Stamped,
};
use std::cell::RefCell;

mod own;
mod render;
mod run;
pub use run::{Half, Stage, Todo, BLOCK, MAIN_RATE};

/// A patch or a layout, with its stamped ops once there is a peer name.
#[derive(Default)]
struct Side {
    patch: Patch,
    doc: Doc,
}

/// What a page holds: the kinds it knows, a patch and its layout.
#[derive(Default)]
pub struct Session {
    kinds: Kinds,
    /// The kinds of the project: the groups made here. Each is in `kinds`
    /// too, as every kind is.
    own: own::OwnKinds,
    main: Side,
    layout: Side,
    clock: Option<Clock>,
    stage: Stage,
    /// The song beside the patch, in the ops of a song file.
    song: Patch,
    /// Whether the song is sound, once known: an op is checked with the
    /// nodes it touches, not with the whole song.
    song_sound: Option<bool>,
    /// The passes being recorded, made once recording starts.
    takes: Option<oj_timeline::take::Takes>,
    /// The render under way, in a session of its own.
    render: Option<render::Render>,
    /// Bytes the last request left for the page: a sound decoded, or a
    /// render's file. At [`oj_bytes`].
    bytes: Vec<u8>,
    /// The patch as it is now, compiled: once for each change of the patch
    /// or of the kinds. An op is checked with it, and the stage runs the
    /// program it made, so an edit compiles the patch once.
    compiled: Option<Compiled>,
    /// The patch or the kinds changed since the stage last took a program.
    changed: bool,
    /// An edit of several lines is under way (`hold`): what played before it
    /// plays on, and `go` puts all of it in its place at once.
    held: bool,
    /// The song as such an edit leaves it so far, played with the rest of it.
    owed: Option<oj_timeline::Song>,
    /// The tracks that come in and go out on a beat to come (`cue`).
    cue: oj_timeline::cue::Cue,
    /// What became of them, for the page's next `news`.
    cue_said: Vec<String>,
    /// The transports it moves along with that song.
    along: Vec<(String, oj_transport::Command)>,
}

/// What the patch as it is now compiles to.
enum Compiled {
    /// It compiles: to this program, until the stage takes it.
    Fine(Option<Box<oj_core::Program>>),
    /// It does not, for these reasons.
    Broken(Vec<String>),
}

type Answer = Result<Vec<String>, Vec<String>>;

fn texts<T: ToString>(items: &[T]) -> Vec<String> {
    items.iter().map(ToString::to_string).collect()
}

/// An answer as it is said: its lines, then `ok`, or why and `refused`.
fn said(answer: Answer) -> String {
    let (mut lines, last) = match answer {
        Ok(lines) => (lines, "ok"),
        Err(reasons) => {
            let why = reasons.iter().flat_map(|r| r.lines());
            (why.map(|line| format!("why {line}")).collect(), "refused")
        }
    };
    lines.push(last.to_string());
    lines.join("\n")
}

impl Session {
    /// A session with no kinds and an empty patch.
    pub fn new() -> Session {
        Session::default()
    }

    /// Answer one request. `now` is the time in milliseconds since 1970,
    /// which stamps are made of.
    pub fn say(&mut self, request: &str, now: u64) -> String {
        self.bytes.clear();
        // `inside <kind>` with a body, an empty one too, gives the patch;
        // with none it asks for it.
        let (head, given) = match request.split_once('\n') {
            Some((head, body)) => (head.trim(), Some(body)),
            None => (request.trim(), None),
        };
        let answer = match (head.split_whitespace().next(), given) {
            (Some("group" | "ungroup" | "own"), _) => self.own_request(head, given, now),
            (Some("inside"), None) => self.own_request(head, None, now),
            _ => self.answer(head, given.unwrap_or_default(), now),
        };
        said(answer)
    }

    /// Take the bytes of a `blob:` constant, said as the request
    /// `blob <hash>` with the bytes as its body. They are checked against
    /// the hash, unless the page says after it that it has (`checked`), and
    /// answered like any request.
    pub fn give(&mut self, said: &str, bytes: &[u8]) -> String {
        let (hex, checked) = match said.trim().strip_suffix(" checked") {
            Some(hex) => (hex.trim_end(), true),
            None => (said.trim(), false),
        };
        let hash = oj_core::hash::parse_hex(hex);
        let refused = |why: String| format!("why {why}\nrefused");
        let Some(hash) = hash else {
            return refused(format!("'{hex}' is not a hash: 64 small hex digits"));
        };
        if bytes.len() > oj_core::abi::MAX_FILE {
            return refused(format!(
                "{} bytes is more than a blob may hold",
                bytes.len()
            ));
        }
        if !checked && oj_core::hash::of(bytes) != hash {
            return refused(format!("the bytes are not the ones blob {hex} names"));
        }
        self.stage.give(hash, oj_core::Blob::from(bytes));
        "ok".to_string()
    }

    /// Take a piece of the bytes of a `blob:` constant, said as the request
    /// `blob <hash> <size> <offset>` with the piece as its body.
    fn give_piece(&mut self, hex: &str, size: &str, offset: &str, piece: &[u8]) -> String {
        let took = self.parse_hash(hex).and_then(|hash| {
            let size = size.parse::<usize>().ok();
            let size = size.filter(|size| *size <= oj_core::abi::MAX_FILE);
            let (Some(size), Ok(offset)) = (size, offset.parse::<usize>()) else {
                return Err(vec!["expected: blob <hash> <size> <offset>".to_string()]);
            };
            let took = self.stage.give_piece(hash, size, offset, piece);
            took.map_err(|why| vec![format!("blob {hex}: {why}")])
        });
        match took {
            Ok(()) => "ok".to_string(),
            Err(why) => format!("why {}\nrefused", why.join("; ")),
        }
    }

    /// A request whose body is bytes, `sound <hash>` and the ways it goes on
    /// (see the table above), answered like any request.
    pub fn sound(&mut self, words: &[&str], bytes: &[u8]) -> String {
        let answer = match words {
            [hex, how @ ("unplayable" | "absent")] => self.parse_hash(hex).map(|hash| {
                let why = String::from_utf8_lossy(bytes);
                self.stage.unplayable(hash, why.trim(), *how == "absent");
                Vec::new()
            }),
            [hex, "attacks"] => self.attacks(hex, bytes),
            [hex, rate, channels, size, offset] => {
                self.decoded(hex, [rate, channels, size, offset], bytes)
            }
            _ => Err(vec![
                "expected: sound <hash> <rate> <channels> <size> <offset>|attacks|unplayable|absent with the bytes as its body"
                    .to_string(),
            ]),
        };
        said(answer)
    }

    /// What the page read of a song, whose body is bytes (see
    /// [`Stage::song_read`]).
    pub fn wave(&mut self, words: &[&str], bytes: &[u8]) -> String {
        said(match self.stage.song_read(words, bytes) {
            Ok(()) => Ok(Vec::new()),
            Err(why) => Err(vec![why]),
        })
    }

    fn parse_hash(&self, hex: &str) -> Result<[u8; 32], Vec<String>> {
        oj_core::hash::parse_hex(hex)
            .ok_or_else(|| vec![format!("'{hex}' is not a hash: 64 small hex digits")])
    }

    /// `sound <hash> attacks` once all of its samples are here: the frames its
    /// strong attacks begin on, so that it can follow the song's tempo.
    fn attacks(&mut self, hex: &str, bytes: &[u8]) -> Answer {
        let hash = self.parse_hash(hex)?;
        let (words, rest) = bytes.as_chunks::<4>();
        if !rest.is_empty() {
            return Err(vec!["the attacks are not whole numbers of u32".to_string()]);
        }
        let attacks = words.iter().map(|b| u32::from_le_bytes(*b)).collect();
        self.stage
            .end_sound(&hash, attacks)
            .map_err(|why| vec![format!("sound {hex}: {why}")])?;
        Ok(Vec::new())
    }

    /// `sound <hash> <rate> <channels> <size> <offset>` with a piece of the
    /// samples a page decoded: the song plays them from the next block on.
    fn decoded(&mut self, hex: &str, numbers: [&str; 4], bytes: &[u8]) -> Answer {
        let hash = self.parse_hash(hex)?;
        let [rate, channels, size, offset] = numbers.map(|n| n.parse::<u32>().unwrap_or(u32::MAX));
        if !(1..u32::MAX).contains(&rate) || !(1..=2).contains(&channels) {
            return Err(vec![
                "a sound has a rate above 0, 1 or 2 channels and its frames".to_string(),
            ]);
        }
        let whole = |bytes: usize| bytes.is_multiple_of(4 * channels as usize);
        let (size, offset) = (size as usize, offset as usize);
        if !whole(size) || !whole(offset) || !whole(bytes.len()) {
            return Err(vec!["the samples are not whole frames of f32".to_string()]);
        }
        let samples = (bytes.as_chunks::<4>().0.iter()).map(|b| f32::from_le_bytes(*b));
        let shape = (rate as f32, channels as usize, size / 4);
        self.stage
            .give_sound(hash, shape, offset / 4, samples)
            .map_err(|why| vec![format!("sound {hex}: {why}")])?;
        Ok(Vec::new())
    }

    /// The bytes the last request left at [`oj_bytes`].
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Start a block of sound of the running patch, see [`Stage::run`]. An
    /// edit of the patch or of the kinds since the last block is taken in
    /// first, with the program the edit was checked with.
    pub fn run(&mut self, frames: usize) {
        self.settle();
        self.stage.run(frames);
    }

    /// Start the ticks another engine asks for, see [`Stage::tick`].
    pub fn tick(&mut self, asked: &[u8]) -> bool {
        self.settle();
        self.stage.tick(asked)
    }

    fn settle(&mut self) {
        if self.held {
            return;
        }
        let mut moved = false;
        for (node, command) in std::mem::take(&mut self.along) {
            // A transport that is gone, or has no room for it, stays where it is.
            if let Ok(beats) = self.stage.along(&node, command) {
                self.cue.along(beats);
                moved |= beats != 0.0;
            }
        }
        if moved && !self.cue.is_empty() {
            self.cue_said.extend(self.cue.lines());
        }
        if let Some(song) = self.owed.take() {
            self.stage.set_song(song);
            moved = true;
        }
        if moved {
            self.wait_on();
        }
        if self.stage.running() && (self.changed || self.stage.stale()) {
            self.changed = false;
            let program = self.program().ok();
            self.stage.edited(program, &self.kinds);
        }
    }

    /// Play this song from now on, or from when the edit it is part of is whole.
    fn play_song(&mut self, song: oj_timeline::Song) {
        self.owed = Some(song);
        self.settle();
    }

    /// The patch or the kinds changed: what it compiles to is not known.
    fn touched(&mut self) {
        self.compiled = None;
        self.changed = true;
    }

    /// What the patch as it is now compiles to, compiled if it is not known.
    fn compiled(&mut self) -> &mut Compiled {
        let (patch, kinds) = (&self.main.patch, &self.kinds);
        self.compiled
            .get_or_insert_with(|| match compile(patch, kinds) {
                Ok(program) => Compiled::Fine(Some(Box::new(program))),
                Err(errors) => Compiled::Broken(texts(&errors)),
            })
    }

    /// The program of the patch as it is now, for the stage to run: the
    /// one compiled when the patch last changed, else compiled again.
    fn program(&mut self) -> Result<oj_core::Program, Vec<String>> {
        match self.compiled() {
            Compiled::Fine(program) => match program.take() {
                Some(program) => Ok(*program),
                // The stage took it before: a module loaded since asks again.
                None => compile(&self.main.patch, &self.kinds).map_err(|errors| texts(&errors)),
            },
            Compiled::Broken(why) => Err(why.clone()),
        }
    }

    /// What runs the kinds, for whoever drives it without the exports.
    pub fn stage(&mut self) -> &mut Stage {
        &mut self.stage
    }

    fn side(&mut self, layout: bool) -> &mut Side {
        match layout {
            true => &mut self.layout,
            false => &mut self.main,
        }
    }

    /// What is wrong with the patch as it is now, or with the layout.
    fn problems(&mut self, layout: bool) -> Vec<String> {
        match layout {
            true => check_layout(&self.layout.patch).err().unwrap_or_default(),
            false => match self.compiled() {
                Compiled::Fine(_) => Vec::new(),
                Compiled::Broken(why) => why.clone(),
            },
        }
    }

    /// The kind of a node of the patch as it is now. One inside a group is
    /// `g/keys`, as the engine runs it.
    fn kind_of(&self, node: &str) -> Result<String, Vec<String>> {
        oj_group::written(&self.main.patch, &self.kinds, node)
            .and_then(|(_, patch, local)| patch.node(local))
            .map(|n| n.kind.clone())
            .ok_or_else(|| vec![format!("there is no node '{node}'")])
    }

    /// Give a trigger to an event input, on the first frame of the next
    /// block, beside whatever is wired into it. Not an edit: nothing is
    /// stamped or kept.
    fn fire(&mut self, port: &str, value: &str) -> Answer {
        let value = value.parse::<f32>().ok().filter(|v| v.is_finite());
        let value = value.ok_or_else(|| vec!["a trigger carries a number".to_string()])?;
        let (node, name) = port
            .rsplit_once('.')
            .ok_or_else(|| vec![format!("expected <node>.<port>, found '{port}'")])?;
        let kind = self.kind_of(node)?;
        let trigger = oj_core::Event {
            frame: 0,
            data: [value.to_bits(), 0, 0],
        };
        oj_group::reached(&self.kinds, node, &kind, name, "trigger")
            .and_then(|reached| self.stage.give_event(&reached, trigger))
            .map_err(|why| vec![why])?;
        Ok(Vec::new())
    }

    fn answer(&mut self, head: &str, body: &str, now: u64) -> Answer {
        let (layout, rest) = match head.strip_prefix("layout") {
            Some(rest) if rest.is_empty() || rest.starts_with(' ') => (true, rest.trim()),
            _ => (false, head),
        };
        // What came in on its beat is in the song before anything is asked of it.
        self.see_to_cue();
        let words: Vec<&str> = rest.split_whitespace().collect();
        match words.as_slice() {
            ["kind"] if !layout => {
                let kind = parse_kind(body).map_err(|errors| texts(&errors))?;
                self.kinds.insert(kind.id.clone(), kind);
                self.touched();
                Ok(Vec::new())
            }
            ["inside", kind] if !layout => {
                let patch = Patch::parse(body).map_err(|errors| texts(&errors))?;
                // A kind with no ports at all may be made of a patch too: a group
                // that takes nothing in and gives nothing out.
                let made =
                    |spec: &&mut KindSpec| spec.is_patch() || spec.may_be_a_portless_patch();
                let known = self.kinds.get_mut(*kind).filter(made);
                let spec = known.ok_or_else(|| {
                    vec![format!(
                        "'{kind}' is not a kind whose ports lead inside: say 'kind' with its kind.oj first"
                    )]
                })?;
                spec.patch = Some(patch);
                self.touched();
                Ok(Vec::new())
            }
            ["module", kind, memory, state] if !layout => {
                let number = |word: &str, what: &str| {
                    let read = word.parse::<usize>();
                    read.map_err(|_| vec![format!("'{word}' is not {what} in bytes")])
                };
                let (memory, state) = (
                    number(memory, "the size of the module's memory")?,
                    number(state, "the size of a node's state")?,
                );
                let at = self.stage.module(&self.kinds, kind, memory, state);
                Ok(vec![format!("module {}", at.map_err(|why| vec![why])?)])
            }
            ["note", rest @ ..] if !layout => {
                let (node, play, when, row) = oj_notes::parse_row(rest).map_err(|why| vec![why])?;
                let kind = self.kind_of(&node)?;
                if matches!(kind.as_str(), "keys.in" | "midi.in") {
                    self.stage.note(&node, play, when, row).map_err(|why| vec![why])?;
                    return Ok(Vec::new());
                }
                let now = when == oj_notes::When::Now && row == 0;
                let event = play.key_event().filter(|_| now);
                let event = event.ok_or_else(|| vec![oj_notes::KEYS_ONLY.to_string()])?;
                match kind.as_str() {
                    // A track sounds the note on its instrument: a person
                    // hears what they draw. Not recorded, not kept.
                    oj_timeline::TRACK_KIND => self.stage.audition(&node, event),
                    // An instrument played by hand, from the next block.
                    kind => oj_group::hears(&self.kinds, &node, kind)
                        .and_then(|reached| self.stage.give_event(&reached, event)),
                }
                .map_err(|why| vec![why])?;
                Ok(Vec::new())
            }
            ["fire", port] if !layout => self.fire(port, "1"),
            ["fire", port, value] if !layout => self.fire(port, value),
            ["run", rate, half @ ..] if !layout => {
                let half = match half {
                    [] => Half::Both,
                    ["sound"] => Half::Sound,
                    ["pictures"] => Half::Pictures,
                    _ => return Err(vec!["expected: run <sample rate in Hz> [sound|pictures]".into()]),
                };
                let rate = rate.parse::<u32>().ok().filter(|rate| *rate > 0);
                let rate = rate.ok_or_else(|| vec!["expected: run <sample rate in Hz>".to_string()])?;
                let program = self.program()?;
                self.stage.start(program, &self.kinds, rate, half);
                self.changed = false;
                Ok(Vec::new())
            }
            ["hold"] if !layout => {
                self.held = true;
                Ok(Vec::new())
            }
            ["go"] if !layout => {
                // Now, and not at the next block: what is asked next, a play or
                // a loop of a new transport, finds it running.
                self.held = false;
                self.settle();
                Ok(Vec::new())
            }
            ["kinds"] if !layout => Ok(self.kinds_json()),
            ["cue"] if !layout => Ok(self.cue.lines()),
            ["cue", ..] if !layout => {
                let cue = self.cue.after(rest.trim_start_matches("cue"))?;
                match self.wait_for(cue)? {
                    problems if problems.is_empty() => Ok(Vec::new()),
                    problems => Err(problems),
                }
            }
            ["song"] if !layout => {
                let ops = self.song.ops();
                Ok(ops.iter().map(|op| format!("at {op}")).collect())
            }
            ["song", "load"] if !layout => {
                let song = Patch::parse(body).map_err(|errors| texts(&errors))?;
                // A song that is not sound is kept, so that nothing of it is
                // lost, and said; it can be mended one op at a time.
                let problems = oj_timeline::song::check(&song).err().unwrap_or_default();
                // What changed, as the ops a song file keeps, so that a page
                // keeping the song as a log of ops writes them.
                let mut lines: Vec<String> =
                    (diff(&self.song, &song).iter()).map(|op| format!("song {op}")).collect();
                lines.extend(problems.iter().map(|p| format!("problem {p}")));
                let playing = oj_timeline::Song::from_patch(&song);
                self.song = song;
                self.song_sound = Some(problems.is_empty());
                self.play_song(playing);
                Ok(lines)
            }
            ["ops", ..] if !layout => {
                let ops = rest.trim_start().trim_start_matches("ops");
                self.edits(&oj_timeline::host::parse_ops(ops)?, &[], now)
            }
            ["song", "ops", ..] if !layout => {
                let ops = rest.trim_start().trim_start_matches("song").trim_start();
                let ops = oj_timeline::host::parse_ops(ops.trim_start_matches("ops"))?;
                self.change_song(&ops)
            }
            ["song", ..] if !layout => {
                let line = rest.trim_start().trim_start_matches("song");
                let op = Op::parse(line)
                    .map_err(|e| vec![e.to_string()])?
                    .ok_or_else(|| vec!["empty op".to_string()])?;
                self.change_song(std::slice::from_ref(&op))
            }
            ["record", rest @ ..] if !layout => self.record(rest, now),
            ["render", "next"] if !layout => self.render_next(),
            ["render", rest @ ..] if !layout => self.render_start(rest),
            ["takes"] if !layout => Ok(self.takes()),
            ["transport", rest @ ..] if !layout => self.transport(rest),
            ["news"] if !layout => {
                let transports = self.stage.transports();
                let mut lines = transports.news(true);
                let problems = std::mem::take(&mut transports.problems);
                lines.extend(problems.iter().map(|p| format!("problem {p}")));
                lines.append(&mut self.cue_said);
                Ok(lines)
            }
            ["time"] if !layout => {
                let done = self.stage.done();
                Ok(vec![format!("time {done} {done} {}", self.stage.sample_rate())])
            }
            ["told"] if !layout => Ok(self.stage.told()),
            ["parts"] if !layout => match self.stage.parts() {
                true => Ok(Vec::new()),
                false => Err(vec!["the patch has no pictures for another engine".into()]),
            },
            ["leave", hex] if !layout => match self.parse_hash(hex).map(|h| self.stage.leave(h))? {
                true => Ok(Vec::new()),
                false => Err(vec!["a node here reads it, or none".into()]),
            },
            ["photo"] if !layout => {
                self.bytes = self.stage.photo_wanted();
                Ok(Vec::new())
            }
            ["made", node, hex] if !layout => {
                let hash = self.parse_hash(hex)?;
                self.stage.kept(node, hash);
                Ok(Vec::new())
            }
            ["holds", node] if !layout => match self.stage.state_of(node) {
                Some((k, at)) => Ok(vec![format!("holds {k} {at} {}", self.stage.sample_rate())]),
                None => Err(vec![format!("node '{node}' holds no sound")]),
            },
            ["machines"] if !layout => {
                self.stage.machines(body.lines());
                Ok(Vec::new())
            }
            ["cameras"] if !layout => {
                self.settle();
                Ok(self.stage.cameras())
            }
            ["missing"] if !layout => {
                let mut lines = Vec::new();
                let program = compile(&self.main.patch, &self.kinds);
                // What players alone read is given as they play it.
                let songs = program.as_ref().map(run::songs).unwrap_or_default();
                let plays = |hash: &[u8; 32]| songs.get(hash) == Some(&true);
                for node in &self.main.patch.nodes {
                    for (_, value) in &node.sets {
                        let Const::Blob { hash, .. } = value else {
                            continue;
                        };
                        let line = format!("missing {value}");
                        if !self.stage.has(hash) && !plays(hash) && !lines.contains(&line) {
                            lines.push(line);
                        }
                    }
                }
                // The song names the sounds its tracks play: given decoded.
                for hash in self.stage.sounds_wanted() {
                    lines.push(format!("missing sound:{}", oj_core::hash::hex(&hash)));
                }
                // The kinds made of patches name blobs too: the program
                // the patch compiles to holds every one it runs with.
                if let Ok(program) = &program {
                    for (_, hash) in &program.stored {
                        let hex = oj_core::hash::hex(hash);
                        let named = |l: &String| l.starts_with(&format!("missing blob:{hex}"));
                        if !self.stage.has(hash) && !plays(hash) && !lines.iter().any(named) {
                            lines.push(format!("missing blob:{hex}"));
                        }
                    }
                }
                for hash in songs.keys().filter(|hash| !self.stage.has_song(hash)) {
                    lines.push(format!("missing wave:{}", oj_core::hash::hex(hash)));
                }
                Ok(lines)
            }
            ["watch", port] if !layout => {
                let now = self.stage.read(port).map_err(|why| vec![why])?;
                Ok(vec![format!("value {port} {now}")])
            }
            ["tap", port] | ["tap", port, _] if !layout => {
                let since = match words.get(2) {
                    None => u64::MAX,
                    Some(said) => said
                        .parse()
                        .map_err(|_| vec![format!("'{said}' is not a frame, a whole number")])?,
                };
                let heard = self.stage.tap(port, since).map_err(|why| vec![why])?;
                Ok(vec![format!("tap {port} {heard}")])
            }
            ["past", node, "keep", rest @ ..] if !layout => {
                let which = oj_core::past::Which::parse(rest).ok_or_else(|| {
                    vec!["expected past <node> keep bars <n>|phrase|<from> <to>".to_string()]
                })?;
                self.settle();
                let kept = self.stage.keep_past(node, which);
                Ok(vec![format!("keeping {}", kept.map_err(|why| vec![why])?)])
            }
            ["past", node] | ["past", node, _] if !layout => {
                let since = words.get(2).map_or(Ok(0), |said| said.parse());
                let since = since.map_err(|_| vec!["expected past <node> [<frame>]".to_string()])?;
                let said = self.stage.past(node, since);
                Ok(vec![said.map_err(|why| vec![why])?])
            }
            ["pixels", what, "since", mark] if !layout => {
                self.settle();
                let mark = mark.parse().unwrap_or(0);
                let shown = self.stage.picture_since(what, mark).map_err(|why| vec![why])?;
                Ok(match shown {
                    Some((width, height, mark)) => vec![format!("pixels {what} {width}x{height} {mark}")],
                    None => vec![format!("pixels {what} same")],
                })
            }
            ["pixels", what] if !layout => {
                // Asked right after an edit, it is about the patch as it is now.
                self.settle();
                if self.stage.picture_elsewhere(what) {
                    return Ok(vec![format!("pixels {what} elsewhere")]);
                }
                let (width, height) = self.stage.picture(what).map_err(|why| vec![why])?;
                Ok(vec![format!("pixels {what} {width}x{height}")])
            }
            ["peer", name] if !layout => {
                let clock = Clock::new(name).ok_or_else(|| {
                    vec![format!(
                        "'{name}' is not a name: use letters, digits, '.', '_' and '-'"
                    )]
                })?;
                // A name may be said again, or after a merge: the new clock
                // starts after every stamp held, so no stamp is made twice.
                let mut clock = clock;
                for layout in [false, true] {
                    for stamped in self.side(layout).doc.ops() {
                        clock.see(&stamped.stamp);
                    }
                }
                self.clock = Some(clock);
                // What is loaded becomes this peer's work.
                let mut lines = Vec::new();
                for layout in [false, true] {
                    let ops = diff(&self.side(layout).doc.patch(), &self.side(layout).patch);
                    for op in &ops {
                        lines.extend(self.stamp(layout, op, now));
                    }
                }
                Ok(lines)
            }
            ["load"] => {
                // Read knowing the kinds, as the file is: a `kind` op drops
                // what does not fit the new kind, as one made here does.
                let patch = match layout {
                    true => Patch::parse(body),
                    false => Patch::parse_with(body, &self.kinds),
                }
                .map_err(|errors| texts(&errors))?;
                // The program it compiles to is the one the stage runs next.
                let compiled = match layout {
                    true => check_layout(&patch).map(|()| None),
                    false => compile(&patch, &self.kinds)
                        .map(Some)
                        .map_err(|errors| texts(&errors)),
                }?;
                // With a peer name, loading is an edit like any other.
                let ops = diff(&self.side(layout).patch, &patch);
                let mut lines = Vec::new();
                if self.clock.is_some() {
                    for op in &ops {
                        lines.extend(self.stamp(layout, op, now));
                    }
                }
                self.side(layout).patch = patch;
                if !layout {
                    self.touched();
                    self.compiled = Some(Compiled::Fine(compiled.map(Box::new)));
                }
                Ok(lines)
            }
            [] | ["patch"] if layout || !words.is_empty() => {
                let said = if layout { "at" } else { "is" };
                let ops = self.side(layout).patch.ops();
                Ok(ops.iter().map(|op| format!("{said} {op}")).collect())
            }
            ["check"] => {
                let problems = self.problems(layout);
                match problems.is_empty() {
                    true => Ok(Vec::new()),
                    false => Err(problems),
                }
            }
            ["log"] => {
                let ops = self.side(layout).doc.ops();
                Ok(ops.map(|s| format!("stamped {s}")).collect())
            }
            ["merge"] => self.merge(layout, body),
            ["tidy"] if layout => {
                let ops = tidy_layout(&self.main.patch, &self.layout.patch);
                let mut lines = Vec::new();
                for op in &ops {
                    self.layout
                        .patch
                        .apply(op)
                        .map_err(|e| vec![e.to_string()])?;
                    lines.push(format!("layout {op}"));
                    lines.extend(self.stamp(true, op, now));
                }
                Ok(lines)
            }
            [word, ..]
                if matches!(
                    *word,
                    "node" | "del" | "wire" | "unwire" | "set" | "unset" | "kind"
                ) =>
            {
                self.op(layout, rest, now)
            }
            _ => Err(vec![format!(
                "unknown request '{head}' (an op, group, ungroup, inside, own, kind, load, patch, check, peer, merge, log, song, record, transport, or layout with one of these)"
            )]),
        }
    }

    /// Apply ops to the song, all or none, and play it from the next block
    /// on: the `undo` lines of them all, last first.
    fn change_song(&mut self, ops: &[Op]) -> Answer {
        let changed = self.change_song_ops(ops)?;
        let song = match &changed.touched {
            // Only the tracks the ops touched are worked out again.
            Some((before, after)) => {
                let mut song = self.owed.as_ref().unwrap_or(self.stage.song()).clone();
                song.update(&self.song, before, after);
                song
            }
            None => oj_timeline::Song::from_patch(&self.song),
        };
        self.play_song(song);
        Ok(changed.undo.iter().map(|op| format!("undo {op}")).collect())
    }

    /// Have what fits of `cue` wait for its beats, the song that its first edit
    /// makes ready. Why the rest does not fit; when some of what was asked for
    /// now does not, what waited goes on waiting. In the middle of an edit of
    /// the song nothing is made ready until that is whole ([`Session::settle`]).
    fn wait_for(&mut self, cue: oj_timeline::cue::Cue) -> Answer {
        let (fits, problems) = cue.fitting(&self.song);
        if !problems.is_empty() && cue != self.cue {
            return Ok(problems);
        }
        let next = match self.owed {
            None => fits.ready(&self.song, self.stage.song())?,
            Some(_) => None,
        };
        self.stage.cue(next);
        if self.cue != fits {
            self.cue = fits;
            self.cue_said.extend(self.cue.lines());
        }
        Ok(problems)
    }

    /// The song changed under what waits: it waits on in the song as it is.
    fn wait_on(&mut self) {
        if self.cue.is_empty() {
            return;
        }
        let said = self.wait_for(self.cue.clone()).unwrap_or_else(|problems| {
            self.cue = oj_timeline::cue::Cue::default();
            self.stage.cue(None);
            self.cue_said.extend(self.cue.lines());
            problems
        });
        (self.cue_said).extend(said.iter().map(|p| format!("problem {p}")));
    }

    /// The edit that waited came: that goes into the song.
    fn see_to_cue(&mut self) {
        if !self.stage.came() {
            return;
        }
        self.stage.cue(None);
        let Some(waits) = self.cue.take_next() else {
            return;
        };
        match self.change_song(&waits.ops) {
            Ok(_) => {
                (self.cue_said).extend(waits.ops.iter().map(|op| format!("song {op}")));
            }
            Err(problems) => {
                (self.cue_said).extend(problems.iter().map(|p| format!("problem {p}")));
                self.play_song(oj_timeline::Song::from_patch(&self.song));
            }
        }
        self.cue_said.extend(self.cue.lines());
    }

    /// Apply ops to the song, all or none, knowing whether it was sound.
    fn change_song_ops(&mut self, ops: &[Op]) -> Result<oj_timeline::host::Changed, Vec<String>> {
        let song = &self.song;
        let sound =
            *(self.song_sound).get_or_insert_with(|| oj_timeline::song::check(song).is_ok());
        let changed = oj_timeline::host::change_known(&mut self.song, ops, sound)?;
        self.song_sound = Some(changed.sound);
        Ok(changed)
    }

    /// The `record` request, as on `oj serve`: `record` says whether the
    /// song records, `record on [punch=<from>-<to>]` records from now on,
    /// `record off` stops. The answer says which it is now.
    fn record(&mut self, words: &[&str], now: u64) -> Answer {
        const USAGE: &str = "record [on [punch=<from>-<to>]|off]";
        match words {
            [] => {}
            ["off"] => self.stage.record(false, None),
            ["on", rest @ ..] => {
                let mut punch = None;
                for word in rest {
                    let range = word.strip_prefix("punch=").and_then(|r| r.split_once('-'));
                    let read =
                        |w: &str| w.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0);
                    match range.and_then(|(a, b)| Some((read(a)?, read(b)?))) {
                        Some((from, to)) if to > from => punch = Some((from, to)),
                        _ => {
                            return Err(vec![format!(
                                "a punch is punch=<from>-<to> in beats, from before to: not '{word}'; expected {USAGE}"
                            )])
                        }
                    }
                }
                // Passes are named from the time recording starts, past any
                // name the song has already: a second start in the same
                // millisecond, or a clock set back, would name a pass the
                // song holds, and that pass would be dropped.
                if self.takes.as_ref().is_none_or(|takes| !takes.busy()) {
                    let mut stamp = now;
                    while (self.song.nodes.iter())
                        .any(|n| n.id.starts_with(&format!("take{stamp}-")))
                    {
                        stamp += 1;
                    }
                    self.takes = Some(oj_timeline::take::Takes::new(&format!("take{stamp}")));
                }
                self.stage.record(true, punch);
            }
            _ => return Err(vec![format!("expected {USAGE}, not '{}'", words.join(" "))]),
        }
        Ok(vec![record_line(self.stage.recording())])
    }

    /// What the armed tracks recorded since this was last asked: each pass
    /// that ended goes into the song, and is said as its ops and a `took`
    /// line, as `oj serve` says it. A take of sound needs an input, which a
    /// page has none of: only notes are recorded here.
    fn takes(&mut self) -> Vec<String> {
        let mut marks = Vec::new();
        let (stopped, lost) = self.stage.recorded(&mut marks);
        let mut lines = Vec::new();
        if stopped {
            lines.push(record_line(self.stage.recording()));
        }
        if lost > 0 {
            lines.push(format!(
                "problem {lost} notes played while recording came faster than they could be kept, and are not in the take"
            ));
        }
        let Some(takes) = &mut self.takes else {
            return lines;
        };
        let mut passes = Vec::new();
        for (track, mark) in marks {
            passes.extend(takes.take(&track, mark).1);
        }
        for pass in passes {
            let name = oj_timeline::host::take_name(&self.song);
            let ops = pass.ops(&self.song, &name);
            if ops.is_empty() {
                continue;
            }
            match self.change_song_ops(&ops) {
                Ok(_) => {
                    lines.extend(ops.iter().map(|op| format!("song {op}")));
                    lines.push(format!("took {} {}.clip {}", pass.track, pass.id, pass.id));
                }
                Err(problems) => lines.extend(problems.iter().map(|p| {
                    format!(
                        "problem a take of {} could not go into the song: {p}",
                        pass.track
                    )
                })),
            }
        }
        if lines.iter().any(|l| l.starts_with("song ")) {
            self.play_song(oj_timeline::Song::from_patch(&self.song));
        }
        // A pass still open ends in a block to come: the page keeps asking,
        // and does not replace the song under it.
        let open = self.takes.as_ref().map_or(0, |takes| takes.open());
        if open > 0 {
            lines.push(format!("pending {open}"));
        }
        lines
    }

    /// A `transport` request, as on `oj serve`: say what a transport is
    /// doing, play, pause, stop or move it, or change its tempo, meter,
    /// loop or count-in. The last are edits of the patch, said as
    /// `edit <op>` lines for the page to make, so that they are kept and
    /// undone like any other.
    fn transport(&mut self, words: &[&str]) -> Answer {
        const VERBS: [&str; 10] = [
            "play", "continue", "pause", "stop", "seek", "along", "tempo", "meter", "loop", "count",
        ];
        let transports = self.stage.transports();
        let nodes: Vec<String> = transports.nodes().map(|(node, _)| node.clone()).collect();
        let (node, rest) = match words {
            [] if nodes.is_empty() => {
                return Err(vec!["the patch has no ctl.transport".to_string()])
            }
            [] => {
                let lines = nodes.iter().filter_map(|n| transports.line(n));
                return Ok(lines.collect());
            }
            // A transport may have the name of a request: followed by a
            // request, it is the transport's; alone, it is the request.
            [first, rest @ ..]
                if !VERBS.contains(first)
                    || (nodes.iter().any(|n| n == first)
                        && rest.first().is_some_and(|word| VERBS.contains(word))) =>
            {
                (first.to_string(), rest)
            }
            _ => match nodes.as_slice() {
                [one] => (one.clone(), words),
                [] => return Err(vec!["the patch has no ctl.transport".to_string()]),
                many => {
                    return Err(vec![format!(
                        "the patch has {} transports ({}): say which, as transport <node> {}",
                        many.len(),
                        many.join(", "),
                        words.join(" ")
                    )])
                }
            },
        };
        const USAGE: &str = "transport [<node>] play|continue|pause|stop|seek <beats>|seek <bar>:<beat>|seek <beats> at <beat>|stay|seek into <from> <to> [late]|along <beats>|along into <from> <to>|tempo <bpm> [<ramp beats>]|meter <n>/<d>|loop <from> <to>|loop on|loop off|count <bars>";
        if !nodes.contains(&node) {
            return Err(vec![format!(
                "'{node}' is neither a request nor a node of the kind ctl.transport: expected {USAGE}"
            )]);
        }
        let set = |port: &str, value: &str| format!("edit set {node}.{port} {value}");
        let number = |word: &str| word.parse::<f64>().ok().filter(|v| v.is_finite()).is_some();
        Ok(match rest {
            [] => transports.line(&node).into_iter().collect(),
            ["tempo", bpm] if number(bpm) => vec![set("bpm", bpm)],
            ["tempo", bpm, ramp] if number(bpm) && number(ramp) => {
                vec![set("ramp", ramp), set("bpm", bpm)]
            }
            ["meter", meter] => match meter.split_once('/') {
                Some((n, d)) if number(n) && number(d) => vec![set("per_bar", n), set("unit", d)],
                _ => {
                    return Err(vec![format!(
                        "a meter is <n>/<d>, such as 3/4: not '{meter}'"
                    )])
                }
            },
            ["loop", "off"] => vec![set("loop", "0")],
            ["loop", "on"] => vec![set("loop", "1")],
            ["loop", from, to] if number(from) && number(to) => {
                vec![set("loop_from", from), set("loop_to", to), set("loop", "1")]
            }
            ["count", bars] if number(bars) => vec![set("count_in", bars)],
            _ => {
                let command = oj_transport::Command::parse(rest)
                    .ok_or_else(|| vec![format!("expected {USAGE}, not '{}'", rest.join(" "))])?
                    .map_err(|e| vec![e])?;
                use oj_transport::Command::{Along, Into};
                if matches!(command, Along(..) | Into(..)) {
                    // With the song that has it there, when an edit is held.
                    self.along.push((node, command));
                    self.settle();
                    return Ok(Vec::new());
                }
                transports.ask(&node, command).map_err(|e| vec![e])?;
                Vec::new()
            }
        })
    }

    /// Every kind known, as `kind <json>` lines in the shape `oj serve`
    /// says them, so one interface reads either. Where a kind lies and
    /// whether it was shipped is the page's to know, not this module's.
    fn kinds_json(&self) -> Vec<String> {
        let json = |id: &str, spec: &KindSpec| {
            format!(
                "kind {{\"id\":{},\"dir\":null,\"in\":[{}],\"out\":[{}]{}}}",
                oj_core::json::quote(id),
                oj_core::json::ports(&spec.ins, false),
                oj_core::json::ports(&spec.outs, true),
                oj_core::json::traits(spec)
            )
        };
        self.kinds.iter().map(|(id, spec)| json(id, spec)).collect()
    }

    /// Stamp an op that was made here, if there is a peer name. The op is
    /// stamped on the doc as it was before the op.
    fn stamp(&mut self, layout: bool, op: &Op, now: u64) -> Option<String> {
        let stamp = self.clock.as_mut()?.tick(now);
        let doc = &mut self.side(layout).doc;
        let stamped = doc.stamp(op, stamp);
        // The layout's are said as a served engine says them, so a page that
        // keeps a log knows which side each belongs to.
        let side = if layout { "layout " } else { "" };
        let line = format!("{side}stamped {stamped}");
        doc.merge(stamped);
        Some(line)
    }

    /// Try to apply `ops` (all `set`/`unset` on unwired constant number/colour
    /// value inputs) directly to the patch and running engine in O(1), avoiding
    /// a full patch clone, recompile, and stage swap. Returns `Some(undos)` on
    /// success (one undo list per op, in op order), or `None` to fall back to
    /// the full edit + compile path.
    pub(crate) fn try_fast_set(&mut self, ops: &[Op]) -> Option<Vec<Vec<Op>>> {
        if ops.is_empty()
            || self.held
            || self.changed
            || !self.stage.running()
            || self.stage.stale()
            || !matches!(self.compiled, Some(Compiled::Fine(_)))
        {
            return None;
        }
        let mut planned = Vec::with_capacity(ops.len());
        let mut seen: std::collections::HashSet<(&str, &str)> = if ops.len() > 1 {
            std::collections::HashSet::with_capacity(ops.len())
        } else {
            std::collections::HashSet::new()
        };
        for op in ops {
            let (port, maybe_val) = match op {
                Op::Set { port, value } => (port, Some(value)),
                Op::Unset { port } => (port, None),
                _ => return None,
            };
            if ops.len() > 1 && !seen.insert((port.node.as_str(), port.port.as_str())) {
                return None;
            }
            if port.port == oj_core::ON {
                return None;
            }
            let node = self.main.patch.node(&port.node)?;
            let spec = self.kinds.get(&node.kind)?;
            if spec.patch.is_some() || spec.is_patch() || spec.job {
                return None;
            }
            let (in_idx, port_spec) = spec
                .ins
                .iter()
                .enumerate()
                .find(|(_, p)| p.name == port.port)?;
            if port_spec.flow != oj_core::Flow::Value || port_spec.shared.is_some() {
                return None;
            }
            if spec.own_clock && in_idx == 0 {
                return None;
            }
            let (fast_val, is_colour, given) = match maybe_val {
                Some(value) => {
                    if port_spec.ty != value.type_name() {
                        return None;
                    }
                    match value {
                        Const::Number(v)
                            if v.is_finite() && *v >= port_spec.min && *v <= port_spec.max =>
                        {
                            (run::FastValue::Number(*v), false, true)
                        }
                        Const::Colour(c) if c.iter().all(|x| x.is_finite()) => {
                            (run::FastValue::Colour(*c), true, true)
                        }
                        _ => return None,
                    }
                }
                None => {
                    if !node.sets.iter().any(|(k, _)| k == &port.port) {
                        return None;
                    }
                    match &port_spec.default {
                        Const::Number(v) => (run::FastValue::Number(*v), false, false),
                        Const::Colour(c) => (run::FastValue::Colour(*c), true, false),
                        _ => return None,
                    }
                }
            };
            let target = self.stage.plan_fast_set(&port.node, in_idx, is_colour)?;
            planned.push((target, port.to_string(), fast_val, given));
        }
        let mut undos = Vec::with_capacity(ops.len());
        for op in ops {
            undos.push(
                self.main
                    .patch
                    .apply(op)
                    .expect("try_fast_set pre-validated every op"),
            );
        }
        for (target, port_key, fast_val, given) in planned {
            self.stage
                .commit_fast_set(&target, &port_key, fast_val, given);
        }
        // Clear any stale cached Program while keeping the patch known-sound.
        self.compiled = Some(Compiled::Fine(None));
        Some(undos)
    }

    fn op(&mut self, layout: bool, line: &str, now: u64) -> Answer {
        let op = Op::parse(line)
            .map_err(|e| vec![e.to_string()])?
            .ok_or_else(|| vec!["empty op".to_string()])?;
        if !layout && let Some(mut undos) = self.try_fast_set(std::slice::from_ref(&op)) {
            let undo = undos.pop().unwrap_or_default();
            let mut lines: Vec<String> = undo.iter().map(|op| format!("undo {op}")).collect();
            lines.extend(self.stamp(false, &op, now));
            return Ok(lines);
        }
        let sound = self.problems(layout).is_empty();
        // A swap drops what does not fit the new kind: the kinds are
        // looked at for that op alone.
        let kinds = match op {
            Op::Kind { .. } => self.kinds.clone(),
            _ => Kinds::new(),
        };
        let (dropped, undo) = self
            .side(layout)
            .patch
            .apply_with(&op, &kinds)
            .map_err(|e| vec![e.to_string()])?;
        // What the patch compiled to before, kept for an op taken back.
        let before = match layout {
            true => None,
            false => {
                let before = (self.compiled.take(), self.changed);
                self.changed = true;
                Some(before)
            }
        };
        let problems = self.problems(layout);
        if sound && !problems.is_empty() {
            for op in &undo {
                let _ = self.side(layout).patch.apply(op);
            }
            // Taking back a new node, a new wire or a value leaves the
            // patch as it was, and so what it compiled to; another op
            // taken back may leave its wires or values in another order.
            if let Some((compiled, changed)) = before {
                match op {
                    Op::Node { .. } | Op::Wire(_) | Op::Set { .. } => {
                        (self.compiled, self.changed) = (compiled, changed);
                    }
                    _ => self.touched(),
                }
            }
            return Err(problems);
        }
        let mut lines: Vec<String> = undo.iter().map(|op| format!("undo {op}")).collect();
        lines.extend(self.stamp(layout, &op, now));
        // What the swap dropped is said and stamped as ops of their own.
        for drop in &dropped {
            lines.push(format!("op {drop}"));
            lines.extend(self.stamp(layout, drop, now));
        }
        Ok(lines)
    }

    /// Take in stamped ops from other peers and say what they changed.
    fn merge(&mut self, layout: bool, body: &str) -> Answer {
        let Some(clock) = &mut self.clock else {
            return Err(vec![
                "say `peer <name>` first: merging needs a name for this side".to_string(),
            ]);
        };
        let mut errors = Vec::new();
        let mut taken = Vec::new();
        for (i, line) in body.lines().enumerate() {
            // A line marked as the layout's is never merged into the patch.
            let line = match line.strip_prefix("layout ") {
                Some(_) if !layout => {
                    errors.push(format!(
                        "line {}: a line of the layout, not the patch",
                        i + 1
                    ));
                    continue;
                }
                Some(rest) => rest,
                None => line,
            };
            let line = line.strip_prefix("stamped ").unwrap_or(line);
            match Stamped::parse(line) {
                Ok(Some(stamped)) => taken.push(stamped),
                Ok(None) => {}
                Err(e) => errors.push(format!("line {}: {e}", i + 1)),
            }
        }
        if !errors.is_empty() {
            return Err(errors);
        }
        let side = match layout {
            true => &mut self.layout,
            false => &mut self.main,
        };
        for stamped in taken {
            clock.see(&stamped.stamp);
            side.doc.merge(stamped);
        }
        // A value set at the same time as a swap stays only where the new
        // kind has its port.
        let merged = side.doc.patch_with(&self.kinds);
        let said = if layout { "layout" } else { "op" };
        let mut lines: Vec<String> = diff(&side.patch, &merged)
            .iter()
            .map(|op| format!("{said} {op}"))
            .collect();
        side.patch = merged;
        if !layout {
            self.touched();
        }
        let problems = self.problems(layout);
        lines.extend(
            problems
                .iter()
                .flat_map(|p| p.lines())
                .map(|p| format!("problem {p}")),
        );
        if layout {
            let gone = stale_places(&self.main.patch, &self.layout.patch);
            lines.extend(
                gone.iter()
                    .map(|id| format!("problem place '{id}' has no node")),
            );
        }
        Ok(lines)
    }
}

/// What the `record` request and the news of a recording say, as on
/// `oj serve`: `record on|off [punch=<from>-<to>]`.
fn record_line((on, punch): (bool, Option<(f64, f64)>)) -> String {
    match (on, punch) {
        (false, _) => "record off".to_string(),
        (true, None) => "record on".to_string(),
        (true, Some((from, to))) => format!("record on punch={from}-{to}"),
    }
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::new(Session::new());
    static REQUEST: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static MESSAGE: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static ANSWER: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Make room for a request of `len` bytes and say where to write it.
#[unsafe(no_mangle)]
pub extern "C" fn oj_request(len: usize) -> *mut u8 {
    REQUEST.with_borrow_mut(|request| {
        request.clear();
        request.resize(len, 0);
        request.as_mut_ptr()
    })
}

/// Answer the request that was written. `now` is `Date.now()`. Returns the
/// length of the answer, which is at [`oj_answer`] until the next request.
#[unsafe(no_mangle)]
pub extern "C" fn oj_say(now: f64) -> usize {
    // The body of `blob <hash>` and of `sound <hash> ...` is bytes, not
    // text, and is taken as it is.
    let given = REQUEST.with_borrow(|request| {
        let end = request.iter().position(|b| *b == b'\n')?;
        let head = std::str::from_utf8(&request[..end]).ok()?.trim();
        let body = &request[end + 1..];
        if let Some(said) = head.strip_prefix("blob ") {
            let words: Vec<&str> = said.split_whitespace().collect();
            return Some(SESSION.with_borrow_mut(|session| match words[..] {
                [hex, size, offset] => session.give_piece(hex, size, offset, body),
                _ => session.give(said, body),
            }));
        }
        if let Some(said) = head.strip_prefix("photo ") {
            let took = SESSION.with_borrow_mut(|s| s.stage.photo_read(said.trim(), body));
            return Some(took.map_or_else(|why| format!("why {why}\nrefused"), |()| "ok".into()));
        }
        if let Some(said) = head.strip_prefix("camera ") {
            let took = SESSION.with_borrow_mut(|s| s.stage.camera_gave(said, body));
            return Some(took.map_or_else(|why| format!("why {why}\nrefused"), |()| "ok".into()));
        }
        let words: Vec<&str> = head.split_whitespace().collect();
        let (what, words) = words.split_first()?;
        if !matches!(*what, "sound" | "wave") {
            return None;
        }
        Some(SESSION.with_borrow_mut(|session| {
            session.bytes.clear();
            match *what {
                "sound" => session.sound(words, body),
                _ => session.wave(words, body),
            }
        }))
    });
    let answer = given.unwrap_or_else(|| {
        let request = REQUEST.with_borrow(|request| String::from_utf8_lossy(request).into_owned());
        SESSION.with_borrow_mut(|session| session.say(&request, now.max(0.0) as u64))
    });
    ANSWER.with_borrow_mut(|kept| {
        *kept = answer;
        kept.len()
    })
}

/// Where to write what the page's microphone took for the next block: for
/// each of [`BLOCK`] frames one `f32` per channel. It is heard once, so a
/// block it is not called for hears silence. See [`Stage::input`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_input(channels: usize) -> *mut f32 {
    SESSION.with_borrow_mut(|session| session.stage.input(channels).as_mut_ptr())
}

/// Start a block of `frames` frames of sound, at most [`BLOCK`], for the
/// patch that `run <sample rate>` started. Then ask [`oj_next`] until it
/// says 0.
#[unsafe(no_mangle)]
pub extern "C" fn oj_run(frames: usize) {
    SESSION.with_borrow_mut(|session| session.run(frames));
}

/// Words for the engine that makes the pictures, or none: the ticks that
/// are due there. [`oj_message_len`] says how many bytes; they stay until
/// the next of these calls. See [`Stage::asks`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_asks() -> *const u8 {
    message(Stage::asks)
}

/// Start the ticks that the engine that sounds asks for, its words written
/// at [`oj_request`]. Then ask [`oj_next`] until it says 0. 0 when the two
/// do not hold the same patch. See [`Stage::tick`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_tick() -> u32 {
    let asked = REQUEST.with_borrow(Vec::clone);
    SESSION.with_borrow_mut(|session| session.tick(&asked) as u32)
}

/// What the ticks gave, for the engine that sounds. See [`Stage::gives`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_gives() -> *const u8 {
    message(Stage::gives)
}

/// Take what the engine that makes the pictures gave, written at
/// [`oj_request`]. See [`Stage::take`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_take() {
    REQUEST.with_borrow(|given| SESSION.with_borrow_mut(|session| session.stage.take(given)));
}

/// The next piece of sound a node handed over in the last block, or none:
/// a line `<node> <number> <channels> <rate> more|end|gone`, then its samples
/// as `f32`. Ask after each block until there is none. See [`Stage::made`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_made() -> *const u8 {
    message(Stage::made)
}

/// What the `midi.out` nodes said in the last block, for the page to send to
/// synthesizers and drum machines: a line `<frame> <bytes in hex> <port>` for
/// each message. See [`Stage::sent`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_sent() -> *const u8 {
    message(Stage::sent)
}

/// How many bytes the last [`oj_asks`], [`oj_gives`], [`oj_made`] or
/// [`oj_sent`] said.
#[unsafe(no_mangle)]
pub extern "C" fn oj_message_len() -> usize {
    MESSAGE.with(std::cell::Cell::get)
}

fn message(say: impl FnOnce(&mut Stage) -> &[u8]) -> *const u8 {
    SESSION.with_borrow_mut(|session| {
        let said = say(&mut session.stage);
        MESSAGE.set(said.len());
        said.as_ptr()
    })
}

/// What to do next for the block, or 0 when it is done: the address of six
/// words, which are described at [`Todo`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_next() -> *const u32 {
    SESSION.with_borrow_mut(|session| match session.stage.todo() {
        Some(todo) => todo.as_ptr(),
        None => std::ptr::null(),
    })
}

/// The page could not do what [`oj_next`] last said: 1 when the kind
/// failed while it ran, 2 when its memory would not grow, 3 when the bytes
/// to read are not inside its memory. The node is silenced.
#[unsafe(no_mangle)]
pub extern "C" fn oj_failed(why: u32) {
    SESSION.with_borrow_mut(|session| session.stage.failed(why));
}

/// Where the samples of the last block of sound are, as the speakers take
/// them ([`Stage::card`]): for each frame one `f32` per channel.
/// [`oj_heard_len`] says how many there are.
#[unsafe(no_mangle)]
pub extern "C" fn oj_heard() -> *const f32 {
    SESSION.with_borrow_mut(|session| session.stage.card().as_ptr())
}

/// How many samples the last block of sound has, all channels together.
#[unsafe(no_mangle)]
pub extern "C" fn oj_heard_len() -> usize {
    SESSION.with_borrow_mut(|session| session.stage.card().len())
}

/// Where the pixels of the picture the last `pixels` request named are:
/// four bytes a pixel, red, green, blue and alpha, rows from the top, as a
/// canvas takes them. [`oj_pixels_len`] says how many bytes. They stay
/// until the next `pixels` request.
#[unsafe(no_mangle)]
pub extern "C" fn oj_pixels() -> *const u8 {
    SESSION.with_borrow(|session| session.stage.pixels().as_ptr())
}

/// How many bytes the pixels at [`oj_pixels`] are.
#[unsafe(no_mangle)]
pub extern "C" fn oj_pixels_len() -> usize {
    SESSION.with_borrow(|session| session.stage.pixels().len())
}

/// Where the bytes the last request left are: the samples of a sound
/// decoded (`sound <hash>`), or a piece of a render's file (`render next`).
/// [`oj_bytes_len`] says how many. They stay until the next request.
#[unsafe(no_mangle)]
pub extern "C" fn oj_bytes() -> *const u8 {
    SESSION.with_borrow(|session| session.bytes().as_ptr())
}

/// How many bytes are at [`oj_bytes`].
#[unsafe(no_mangle)]
pub extern "C" fn oj_bytes_len() -> usize {
    SESSION.with_borrow(|session| session.bytes().len())
}

/// Where the last answer is, as UTF-8.
#[unsafe(no_mangle)]
pub extern "C" fn oj_answer() -> *const u8 {
    ANSWER.with_borrow(|answer| answer.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    use oj_web_files::Files;

    const KINDS: [&str; 3] = [
        "kind audio.saw\nin freq value default=220 min=20 max=20000\nout audio stream",
        "kind audio.gain\nin audio stream\nin gain value default=1 min=0 max=4\nout audio stream",
        "kind audio.out\nin audio stream",
    ];

    fn session() -> Session {
        let mut session = Session::new();
        for kind in KINDS {
            assert_eq!(session.say(&format!("kind\n{kind}"), 0), "ok");
        }
        session
    }

    /// Play the page for one block without any kind: do nothing that is
    /// asked, and count how often a kind would have been called.
    fn block(session: &mut Session) -> usize {
        session.run(BLOCK);
        let mut calls = 0;
        while let Some(todo) = session.stage().todo() {
            calls += (todo[0] == 2) as usize;
        }
        calls
    }

    #[test]
    fn a_kept_log_of_both_sides_brings_the_patch_and_its_layout_back() {
        let mut first = session();
        assert_eq!(
            first.say(
                "load\nnode osc audio.saw\nnode out audio.out\nwire osc.audio -> out.audio",
                1
            ),
            "ok"
        );
        // What was loaded is this peer's work, each line on its own side.
        let mut kept: Vec<String> = first
            .say("peer one", 2)
            .lines()
            .map(str::to_string)
            .collect();
        kept.extend(
            first
                .say("layout node osc place x=10 y=20", 3)
                .lines()
                .map(str::to_string),
        );
        kept.extend(first.say("set osc.freq 330", 4).lines().map(str::to_string));
        let patch: Vec<&str> = kept
            .iter()
            .filter(|l| l.starts_with("stamped "))
            .map(String::as_str)
            .collect();
        let layout: Vec<&str> = kept
            .iter()
            .filter(|l| l.starts_with("layout stamped "))
            .map(String::as_str)
            .collect();
        assert_eq!(patch.len(), 4);
        assert_eq!(layout.len(), 1);

        let mut again = session();
        assert_eq!(again.say("peer two", 5), "ok");
        assert!(again
            .say(&format!("merge\n{}", patch.join("\n")), 6)
            .ends_with("ok"));
        assert!(again
            .say(&format!("layout merge\n{}", layout.join("\n")), 7)
            .ends_with("ok"));
        assert_eq!(again.say("patch", 8), first.say("patch", 8));
        assert_eq!(again.say("layout", 8), "at node osc place x=10 y=20\nok");
    }

    #[test]
    fn a_merge_of_the_patch_refuses_a_line_of_the_layout_and_changes_nothing() {
        let mut s = session();
        assert_eq!(s.say("peer two", 0), "ok");
        let answer = s.say(
            "merge\nstamped 2.0@one node osc audio.saw\nlayout stamped 3.0@one node osc place x=10 y=20",
            1,
        );
        assert!(answer.ends_with("refused"), "{answer}");
        assert!(answer.contains("line 2: a line of the layout"), "{answer}");
        assert_eq!(s.say("patch", 2), "ok");
        assert_eq!(s.say("layout", 2), "ok");
        // The layout's own merge takes it, marked or not.
        assert!(s
            .say(
                "layout merge\nlayout stamped 3.0@one node osc place x=10 y=20",
                3
            )
            .ends_with("ok"));
        assert_eq!(s.say("layout", 4), "at node osc place x=10 y=20\nok");
    }

    #[test]
    fn kinds_are_said_as_a_served_engine_says_them() {
        let mut s = session();
        let answer = s.say("kinds", 0);
        let lines: Vec<&str> = answer.lines().collect();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[3], "ok");
        assert_eq!(
            lines[1],
            "kind {\"id\":\"audio.out\",\"dir\":null,\"in\":[{\"name\":\"audio\",\"flow\":\"stream\",\"type\":\"audio\",\"formats\":[\"1\"]}],\"out\":[]}"
        );
        assert!(lines[2].starts_with("kind {\"id\":\"audio.saw\",\"dir\":null,\"in\":[{\"name\":\"freq\",\"flow\":\"value\",\"type\":\"number\",\"default\":220,\"min\":20,\"max\":20000},"));
        // What makes a sound has a switch, its mute.
        assert!(lines[2].contains("{\"name\":\"on\",") && lines[2].contains("\"switched\":true"));
        // Only the patch's own kinds are kinds: the layout has none to list.
        assert!(s.say("layout kinds", 0).ends_with("refused"));
    }

    #[test]
    fn notes_the_page_plays_reach_a_keys_in_or_a_midi_in_in_the_next_block() {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj/host/keys.in/kind.oj"),
            include_str!("../../oj/host/midi.in/kind.oj"),
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        }
        assert_eq!(s.say("kind\nkind audio.out\nin audio stream", 0), "ok");
        assert_eq!(
            s.say(
                "load\nnode k keys.in\nnode m midi.in map=\"k1=74\"\nnode out audio.out",
                0
            ),
            "ok"
        );
        // Nothing plays yet: there is no block for a note to be in.
        assert!(s.say("note k cc 1 0.5", 0).ends_with("refused"));
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(s.say("note k cc 1 0.5", 0), "ok");
        // A MIDI message as a browser's device sends it: controller 74 at full.
        assert_eq!(s.say("note m midi b0 4a 7f", 0), "ok");
        assert_eq!(s.say("watch k.wheel", 0), "value k.wheel 0\nok");
        block(&mut s);
        assert_eq!(s.say("watch k.wheel", 0), "value k.wheel 0.5\nok");
        assert_eq!(s.say("watch m.k1", 0), "value m.k1 1\nok");
        // Only a node that takes notes takes them.
        assert!(s.say("note out on 60", 0).contains("takes no notes"));
        assert!(s
            .say("note gone on 60", 0)
            .contains("there is no node 'gone'"));
        assert!(s.say("note k on 200", 0).ends_with("refused"));
        // Playing is not editing: the patch is as it was.
        assert!(!s.say("patch", 0).contains("note"));
    }

    #[test]
    fn what_a_midi_out_is_given_is_handed_to_the_page_for_the_machine_it_names() {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj/host/keys.in/kind.oj"),
            include_str!("../../oj/host/midi.out/kind.oj"),
            "kind audio.out\nin audio stream",
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        }
        let patch = "node k keys.in\nnode synth midi.out name=\"Minilogue\" channel=3 program=5\n\
                     node out audio.out\nwire k.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        let sent = |s: &mut Session| {
            block(s);
            String::from_utf8(s.stage.sent().to_vec()).unwrap()
        };
        // It is not plugged in yet.
        assert_eq!(s.say("note k on 60 1", 0), "ok");
        assert_eq!(sent(&mut s), "");
        assert_eq!(s.say("note k off 60", 0), "ok");
        assert_eq!(sent(&mut s), "");
        assert_eq!(s.say("machines\nLoop\nMinilogue MIDI 2", 0), "ok");
        // The sound it was set to first, then what is played.
        assert_eq!(s.say("note k on 60 1", 0), "ok");
        let to = "Minilogue MIDI 2";
        assert_eq!(sent(&mut s), format!("0 c204 {to}\n0 923c7f {to}\n"));
        assert_eq!(sent(&mut s), "");
        // Its card goes while a key is down: the key is let go.
        assert!(s.say("del synth", 0).ends_with("ok"));
        assert_eq!(sent(&mut s), format!("0 823c00 {to}\n"));
    }

    #[test]
    fn a_run_starts_every_output_again_and_an_edit_keeps_it() {
        let mut s = session();
        assert_eq!(s.say("load\nnode out audio.out", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        block(&mut s);
        assert_eq!(s.stage().outlets_held(), 1);
        // An edit keeps where the fader is, so it moves on from there.
        assert!(s.say("node x audio.saw", 0).ends_with("ok"));
        block(&mut s);
        assert_eq!(s.stage().outlets_held(), 1);
        // An output that becomes another kind lets its fader go, so it
        // starts again at its volume when it is an output once more.
        assert!(s.say("kind out audio.gain", 0).ends_with("ok"));
        block(&mut s);
        assert_eq!(s.stage().outlets_held(), 0);
        assert!(s.say("kind out audio.out", 0).ends_with("ok"));
        block(&mut s);
        assert_eq!(s.stage().outlets_held(), 1);
        // A run starts again: the output starts at its volume.
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(s.stage().outlets_held(), 0);
    }

    #[test]
    fn a_loaded_patch_drops_what_a_swap_in_it_does_not_fit() {
        let mut s = session();
        assert_eq!(s.say("kind\nkind ctl.one\nout value value", 0), "ok");
        // The saw's frequency is wired, then the saw becomes a gain, which
        // has no frequency: the wire goes with the swap, as in the file.
        let patch = "node c ctl.one\nnode x audio.saw\nnode out audio.out\n\
                     wire c.value -> x.freq\nwire x.audio -> out.audio\nkind x audio.gain";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("check", 0), "ok");
    }

    #[test]
    fn many_ops_of_the_patch_are_one_edit_checked_when_it_is_whole() {
        let mut s = session();
        assert_eq!(s.say("kind\nkind ctl.one\nout value value", 0), "ok");
        let patch = "node c ctl.one\nnode x audio.saw\nnode out audio.out\n\
                     wire c.value -> x.freq\nwire x.audio -> out.audio";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert!(s.say("peer p", 5).ends_with("ok"));
        // The value goes into a stream for a moment, and what the swap drops is said after it.
        let said = s.say(
            "ops unwire out.audio; wire c.value -> out.audio; unwire out.audio; kind x audio.gain; wire x.audio -> out.audio",
            5,
        );
        assert_eq!(
            said.lines()
                .filter(|l| !l.starts_with("stamped "))
                .collect::<Vec<_>>(),
            [
                "undo unwire out.audio",
                "undo kind x audio.saw",
                "undo wire c.value -> x.freq",
                "undo wire c.value -> out.audio",
                "undo unwire out.audio",
                "undo wire x.audio -> out.audio",
                "undos 1 1 1 2 1",
                "op unwire out.audio",
                "op wire c.value -> out.audio",
                "op unwire out.audio",
                "op kind x audio.gain",
                "op unwire x.freq",
                "op wire x.audio -> out.audio",
                "ok",
            ],
            "{said}"
        );
        // Each is stamped, so that another peer's log makes the same patch.
        assert_eq!(said.matches("\nstamped ").count(), 6);
        let now = s.say("patch", 5);
        let mut other = session();
        assert_eq!(other.say("kind\nkind ctl.one\nout value value", 0), "ok");
        assert_eq!(other.say("peer q", 5), "ok");
        let log = s.say("log", 5);
        assert!(other
            .say(&format!("merge\n{}", log.trim_end_matches("ok")), 5)
            .ends_with("ok"));
        assert_eq!(other.say("patch", 5), now);
        // All or none.
        for ops in ["del c; del gone", "del c; wire x.audio -> x.freq", "del c;"] {
            let said = s.say(&format!("ops {ops}"), 5);
            assert!(
                said.starts_with("why ") && said.ends_with("refused"),
                "{ops}: {said}"
            );
            assert_eq!(
                (s.say("patch", 5), s.say("log", 5)),
                (now.clone(), log.clone())
            );
        }
    }

    #[test]
    fn a_module_is_used_only_for_the_kind_it_was_loaded_for() {
        let mut s = Session::new();
        assert_eq!(s.say("kind\nkind t.one\nout value value", 0), "ok");
        assert_eq!(s.say("module t.one 65536 8", 0), "module 0\nok");
        assert_eq!(s.say("load\nnode a t.one", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(block(&mut s), 1);
        // The kind gets a second output. Until the next block the program
        // that runs has one, and after it the module no longer fits.
        let wider = "kind t.one\nout value value\nout more value";
        assert_eq!(s.say(&format!("kind\n{wider}"), 0), "ok");
        assert!(s.say("watch a.more", 0).ends_with("refused"));
        assert_eq!(block(&mut s), 0);
        assert_eq!(
            s.say("told", 0),
            "failed node 'a' was silenced: its kind 't.one' changed since its module was \
             loaded: load the module again\nok"
        );
        assert_eq!(s.say("watch a.more", 0), "value a.more 0\nok");
        assert_eq!(s.say("module t.one 65536 8", 0), "module 1\nok");
        assert_eq!(block(&mut s), 1);
        assert_eq!(s.say("told", 0), "ok");
        // A memory at the end of what can be addressed is refused, not wrapped.
        let far = s.say(&format!("module t.one {} 8", u32::MAX - 20), 0);
        assert!(far.ends_with("refused"), "{far}");
    }

    /// A photo on a screen, and the file's bytes and its hash.
    fn photo(half: &str) -> (Session, Vec<u8>, String) {
        let mut s = Session::new();
        let manifest = include_str!("../../oj/host/picture.file/kind.oj");
        assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        let screen = "kind picture.out\nin rate value default=30\nin picture value picture";
        assert_eq!(s.say(&format!("kind\n{screen}"), 0), "ok");
        let file = b"a photo".to_vec();
        let hex = oj_core::hash::hex(&oj_core::hash::of(&file));
        let patch = format!(
            "node photo picture.file\nset photo.file blob:{hex}\nnode screen picture.out\n\
             wire photo.picture -> screen.picture"
        );
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say(&format!("run 48000{half}"), 0), "ok");
        (s, file, hex)
    }

    fn play(s: &mut Session, blocks: usize) {
        for _ in 0..blocks {
            block(s);
        }
    }

    /// The page asks for a file to decode and gives two pixels for it.
    fn decode(s: &mut Session, file: &[u8]) {
        assert_eq!(s.say("photo", 0), "ok");
        assert_eq!(s.bytes, file);
        s.stage().photo_read("2 1 made smaller", &[9; 8]).unwrap();
        // Asked for once.
        assert_eq!(s.say("photo", 0), "ok");
        assert_eq!(s.bytes, b"");
    }

    #[test]
    fn a_photo_is_decoded_by_the_page_and_one_it_cannot_read_leaves_the_last() {
        let (mut s, file, hex) = photo("");
        assert_eq!(s.give(&hex, &file), "ok");
        play(&mut s, 10);
        assert_eq!(s.say("pixels screen", 0), "pixels screen 0x0\nok");
        decode(&mut s, &file);
        play(&mut s, 10);
        assert_eq!(s.say("pixels screen", 0), "pixels screen 2x1\nok");
        assert_eq!(s.stage().pixels(), [9; 8]);
        assert!(s.say("watch photo.said", 0).contains("made smaller"));
        // Told apart from the ones before by its number.
        assert_eq!(s.say("pixels screen since 0", 0), "pixels screen 2x1 1\nok");
        assert_eq!(s.say("pixels screen since 1", 0), "pixels screen same\nok");
        s.say("told", 0);

        let other = b"no photo";
        let hex = oj_core::hash::hex(&oj_core::hash::of(other));
        assert_eq!(s.give(&hex, other), "ok");
        assert!(s
            .say(&format!("set photo.file blob:{hex}"), 0)
            .ends_with("ok"));
        play(&mut s, 10);
        assert_eq!(s.say("photo", 0), "ok");
        s.stage()
            .photo_read("unreadable", b"not a picture")
            .unwrap();
        play(&mut s, 20);
        assert_eq!(
            s.say("told", 0),
            "failed node 'photo' cannot read its file: not a picture\nok"
        );
        assert_eq!(s.say("pixels screen", 0), "pixels screen 2x1\nok");
    }

    #[test]
    fn a_camera_of_the_page_is_a_picture_that_can_be_held() {
        let mut s = Session::new();
        let manifest = include_str!("../../oj/host/video.in/kind.oj");
        assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        assert_eq!(s.say("load\nnode cam video.in", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        let tick = |s: &mut Session| play(s, 10);
        tick(&mut s);
        assert_eq!(
            s.say("cameras", 0),
            "camera cam live=1 side=1280 from=\"\"\nok"
        );
        let gave = |s: &mut Session, said: &str, body: &[u8]| s.stage().camera_gave(said, body);
        gave(&mut s, "cam said", b"Webcam 2x1").unwrap();
        gave(&mut s, "cam 2 1", &[9; 8]).unwrap();
        assert!(gave(&mut s, "cam 2 1", &[9; 4]).is_err());
        // A node that is gone is no mistake of the page's.
        gave(&mut s, "gone 1 1", &[9; 4]).unwrap();
        tick(&mut s);
        assert_eq!(s.say("pixels cam.picture", 0), "pixels cam.picture 2x1\nok");
        assert!(s.say("watch cam.said", 0).contains("Webcam 2x1"));

        // Held: what comes is let go.
        assert!(s.say("set cam.live 0", 0).ends_with("ok"));
        tick(&mut s);
        assert!(s.say("cameras", 0).contains("live=0"));
        gave(&mut s, "cam 1 1", &[9; 4]).unwrap();
        tick(&mut s);
        assert_eq!(s.say("pixels cam.picture", 0), "pixels cam.picture 2x1\nok");

        assert!(s.say("del cam", 0).ends_with("ok"));
        tick(&mut s);
        assert_eq!(s.say("cameras", 0), "ok");
    }

    #[test]
    fn what_the_page_takes_of_its_input_is_heard_once() {
        let mut s = Session::new();
        let manifest = include_str!("../../oj/host/audio.in/kind.oj");
        assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        assert_eq!(s.say(&format!("kind\n{}", KINDS[2]), 0), "ok");
        let patch =
            "load\nnode mic audio.in channel=2\nnode out audio.out\nwire mic.audio -> out.audio";
        assert_eq!(s.say(patch, 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        block(&mut s);
        // Each frame's channels side by side: the second is the one it takes.
        let took = |s: &mut Session, channels: usize| {
            for frame in s.stage().input(channels).chunks_exact_mut(channels) {
                for (channel, sample) in frame.iter_mut().enumerate() {
                    *sample = 0.25 * (channel + 1) as f32;
                }
            }
            block(s);
        };
        took(&mut s, 2);
        assert_eq!(s.stage().heard(), [0.5; BLOCK]);
        // Nothing came for this block: what came before is not heard again.
        block(&mut s);
        assert_eq!(s.stage().heard(), [0.0; BLOCK]);
        // A microphone with one channel has no second one.
        took(&mut s, 1);
        assert_eq!(s.stage().heard(), [0.0; BLOCK]);
        assert!(s.say("set mic.channel 1", 0).ends_with("ok"));
        took(&mut s, 1);
        assert_eq!(s.stage().heard(), [0.25; BLOCK]);
        // Two of the meter's windows: the first still holds the louder channel.
        for _ in 0..40 {
            took(&mut s, 1);
        }
        assert_eq!(s.say("watch mic.peak", 0), "value mic.peak 0.25\nok");
    }

    #[test]
    fn a_voice_goes_through_its_track_and_is_there_to_be_kept_to_the_sample() {
        let mut s = song_session();
        let manifest = include_str!("../../oj/host/audio.in/kind.oj");
        assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        assert!(s.say("node mic audio.in", 0).ends_with("ok"));
        assert!(s.say("wire mic.audio -> bass.sound", 0).ends_with("ok"));
        block(&mut s);
        let mut count = 0.0;
        let mut sing = |s: &mut Session| {
            for sample in s.stage().input(1) {
                count += 1.0 / 4096.0;
                *sample = count;
            }
            block(s);
            s.stage()
                .heard()
                .iter()
                .copied()
                .step_by(2)
                .collect::<Vec<f32>>()
        };
        let line = s.say("tap mic.audio", 0);
        let first: u64 = line.split(' ').nth(2).unwrap().parse().unwrap();
        assert_eq!(line, format!("tap mic.audio {first} 48000 1 -\nok"));
        assert_eq!(s.say("time", 0), format!("time {first} {first} 48000\nok"));
        let mut heard = sing(&mut s);
        heard.extend(sing(&mut s));
        // It is heard through the track in the block it was sung in.
        assert_eq!(heard[0], 1.0 / 4096.0);
        assert_eq!(heard.len(), 2 * BLOCK);
        let bytes: Vec<u8> = heard.iter().flat_map(|s| s.to_le_bytes()).collect();
        let sound = oj_core::base64::encode(&bytes);
        let want = format!("tap mic.audio {first} 48000 1 {sound}\nok");
        assert_eq!(s.say(&format!("tap mic.audio {first}"), 0), want);
        // For a microphone that hears the speakers: only what the track plays.
        assert!(s.say("set bass.monitor 0", 0).ends_with("ok"));
        assert_eq!(sing(&mut s), [0.0; BLOCK]);
        for (ask, why) in [
            (
                "tap mic.peak",
                "why mic.peak is no stream on the audio clock",
            ),
            (
                "tap mic.audio soon",
                "why 'soon' is not a frame, a whole number",
            ),
        ] {
            assert_eq!(s.say(ask, 0), format!("{why}\nrefused"));
        }
    }

    #[test]
    fn two_engines_run_the_sound_and_the_pictures_of_one_patch() {
        let (mut sound, file, hex) = photo(" sound");
        let (mut pictures, ..) = photo(" pictures");
        assert_eq!(sound.say("parts", 0), "ok");
        assert_eq!(sound.say("pixels screen", 0), "pixels screen elsewhere\nok");
        // The file is the other one's alone, and lacks here no more once it has it.
        assert!(sound.say("missing", 0).contains(&hex));
        assert_eq!(sound.say(&format!("leave {hex}"), 0), "ok");
        assert_eq!(sound.say("missing", 0), "ok");
        assert_eq!(pictures.give(&hex, &file), "ok");

        // What is due is said, the other runs it, and what it gave comes back.
        let turn = |sound: &mut Session, pictures: &mut Session| {
            play(sound, 10);
            let asked = sound.stage().asks().to_vec();
            assert!(!asked.is_empty());
            // Said once.
            assert!(sound.stage().asks().is_empty());
            let took = pictures.tick(&asked);
            while pictures.stage().todo().is_some() {}
            let gave = pictures.stage().gives().to_vec();
            sound.stage().take(&gave);
            took
        };
        assert!(turn(&mut sound, &mut pictures));
        decode(&mut pictures, &file);
        assert!(turn(&mut sound, &mut pictures));
        assert_eq!(pictures.say("pixels screen", 0), "pixels screen 2x1\nok");
        // Of the picture the one that sounds knows the size, and the text whole.
        assert_eq!(
            sound.say("watch photo.picture", 0),
            "value photo.picture picture 2x1\nok"
        );
        assert_eq!(
            sound.say("watch photo.said", 0),
            pictures.say("watch photo.said", 0)
        );

        // An edit only one of them heard: the other does not run what it does not hold.
        let more = "node more picture.file";
        assert!(sound.say(more, 0).ends_with("ok"));
        block(&mut sound);
        assert!(!turn(&mut sound, &mut pictures));
        assert!(pictures.say(more, 0).ends_with("ok"));
        assert!(turn(&mut sound, &mut pictures));

        // Without a picture there is nothing for the other to do.
        assert_eq!(sound.say("load\n", 0), "ok");
        play(&mut sound, 10);
        assert!(sound.say("parts", 0).ends_with("refused"));
        assert!(sound.stage().asks().is_empty());
    }

    #[test]
    fn a_module_that_is_loaded_again_and_again_leaves_nothing_behind() {
        let mut s = Session::new();
        assert_eq!(s.say("kind\nkind t.one\nout value value", 0), "ok");
        assert_eq!(s.say("kind\nkind t.two\nin a value", 0), "ok");
        assert_eq!(s.say("module t.one 65536 8", 0), "module 0\nok");
        assert_eq!(s.say("module t.two 65536 8", 0), "module 1\nok");
        let patch = "node a t.one\nnode b t.two\nwire a.value -> b.a";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(block(&mut s), 2);
        for n in 2..50 {
            assert_eq!(s.say("module t.one 65536 8", 0), format!("module {n}\nok"));
            assert_eq!(block(&mut s), 2);
        }
        assert_eq!(s.stage().modules_held(), 2);
        // The patch stops compiling, and then a module is loaded again and
        // again: the program from before goes on with the module it was
        // planned with, and the ones in between are not kept.
        assert_eq!(s.say("kind\nkind t.two\nin other value", 0), "ok");
        for n in 50..60 {
            assert_eq!(s.say("module t.one 65536 8", 0), format!("module {n}\nok"));
            assert_eq!(block(&mut s), 2);
        }
        assert_eq!(s.stage().modules_held(), 3);
        // Mended, the newest module runs and the old one is let go.
        assert_eq!(s.say("kind\nkind t.two\nin a value", 0), "ok");
        assert_eq!(block(&mut s), 2);
        assert_eq!(s.stage().modules_held(), 2);
        assert_eq!(s.say("told", 0), "ok");
    }

    #[test]
    fn a_node_takes_the_state_of_one_that_leaves_in_the_same_edit() {
        let mut s = Session::new();
        let kind = "kind t.big\nlimit memory 1\nout value value";
        assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        // One state of this size fits in the kind's mebibyte, not two.
        assert_eq!(s.say("module t.big 65536 600000", 0), "module 0\nok");
        assert_eq!(s.say("load\nnode a t.big", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(block(&mut s), 1);
        assert_eq!(s.say("load\nnode b t.big", 0), "ok");
        assert_eq!(block(&mut s), 1);
        assert_eq!(s.say("told", 0), "ok");
        assert_eq!(s.say("load\nnode b t.big\nnode c t.big", 0), "ok");
        block(&mut s);
        let told = s.say("told", 0);
        assert!(
            told.contains("node 'c' was silenced: it does not fit"),
            "{told}"
        );
    }

    #[test]
    fn a_block_that_is_let_go_leaves_nothing_half_done() {
        let mut s = Session::new();
        let kind = "kind t.job\nclock job\nin seed value\nin words value text\nout value value";
        assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        assert_eq!(s.say("module t.job 65536 8", 0), "module 0\nok");
        assert_eq!(s.say("load\nnode j t.job words=\"hello\"", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        // The page takes the first thing to do for the job and then starts
        // over: the job was not called, so it is still to run, from a
        // state filled with zero and with its text copied in again.
        s.run(BLOCK);
        assert_eq!(s.stage().todo().map(|todo| todo[0]), Some(4));
        s.run(BLOCK);
        let mut did = Vec::new();
        while let Some(todo) = s.stage().todo() {
            did.push(todo[0]);
        }
        assert_eq!(did, [4, 1, 1, 2, 3], "zero, ports, text, call, read");
        assert_eq!(block(&mut s), 0);
    }

    #[test]
    fn a_clock_added_while_playing_runs_before_the_block_that_hears_it() {
        // Added while the patch plays, a node on a clock of its own or on a
        // job's runs once for no frames before the next block of sound, as
        // at the start, so the tone it drives reads its value, not zero.
        for (kind, module) in [("t.slow", 1), ("t.job", 2)] {
            let mut s = Session::new();
            for kind in [
                "kind t.tone\nin level value\nout audio stream",
                "kind t.slow\nclock own\nin rate value default=1 min=1 max=1000\nout value value",
                "kind t.job\nclock job\nin seed value\nout value value",
            ] {
                assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
            }
            assert_eq!(s.say("module t.tone 65536 8", 0), "module 0\nok");
            assert_eq!(s.say("module t.slow 65536 8", 0), "module 1\nok");
            assert_eq!(s.say("module t.job 65536 8", 0), "module 2\nok");
            assert_eq!(s.say("load\nnode tone t.tone", 0), "ok");
            assert_eq!(s.say("run 48000", 0), "ok");
            block(&mut s);
            block(&mut s);
            assert!(s.say(&format!("node new {kind}"), 0).ends_with("ok"));
            assert!(s.say("wire new.value -> tone.level", 0).ends_with("ok"));
            s.run(BLOCK);
            let mut calls = Vec::new();
            while let Some(todo) = s.stage().todo() {
                if todo[0] == 2 {
                    calls.push((todo[1], todo[4]));
                }
            }
            assert_eq!(calls.first(), Some(&(module, 0)), "{kind}: {calls:?}");
            assert!(calls.contains(&(0, BLOCK as u32)), "{kind}: {calls:?}");
        }
    }

    #[test]
    fn a_kind_with_no_ports_may_be_made_of_a_patch() {
        let mut s = Session::new();
        assert_eq!(
            s.say("kind\nkind t.one\nin a value\nout value value", 0),
            "ok"
        );
        assert_eq!(s.say("kind\nkind t.box", 0), "ok");
        assert_eq!(s.say("inside t.box\nnode a t.one", 0), "ok");
        assert_eq!(s.say("load\nnode b t.box", 0), "ok");
    }

    #[test]
    fn a_kind_with_no_ports_and_a_line_of_its_own_is_not_made_of_a_patch() {
        let mut s = Session::new();
        assert_eq!(
            s.say("kind\nkind t.one\nin a value\nout value value", 0),
            "ok"
        );
        for (n, line) in [
            "clock own",
            "clock job",
            "latency 64",
            // Said, though it says nothing late: a kind made of a patch says none.
            "latency 0",
            "limit time 1",
            "needs net x",
        ]
        .iter()
        .enumerate()
        {
            let id = format!("t.box{n}");
            assert_eq!(
                s.say(&format!("kind\nkind {id}\n{line}"), 0),
                "ok",
                "{line}"
            );
            let said = s.say(&format!("inside {id}\nnode a t.one"), 0);
            assert!(
                said.contains("is not a kind whose ports lead inside"),
                "{line}: {said}"
            );
        }
    }

    #[test]
    fn a_patch_inside_a_kind_that_changes_is_run_from_the_next_block() {
        let mut s = Session::new();
        for kind in [
            "kind t.one\nin a value\nout value value",
            "kind t.wrap\nout value value <- a.value",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        assert_eq!(s.say("inside t.wrap\nnode a t.one", 0), "ok");
        assert_eq!(s.say("module t.one 65536 0", 0), "module 0\nok");
        assert_eq!(s.say("load\nnode w t.wrap", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        block(&mut s);
        assert!(s.say("watch w/b.value", 0).ends_with("refused"));
        let inside = "node a t.one\nnode b t.one\nwire b.value -> a.a";
        assert_eq!(s.say(&format!("inside t.wrap\n{inside}"), 0), "ok");
        block(&mut s);
        assert_eq!(s.say("watch w/b.value", 0), "value w/b.value 0\nok");
    }

    /// A session whose patch plays the song `wav` in one player.
    fn player_session(hex: &str) -> Session {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj-player/kind.oj"),
            "kind audio.out\nin audio stream formats=1,2",
        ] {
            let said = s.say(&format!("kind\n{manifest}"), 0);
            assert!(said.ends_with("ok"), "{said}");
        }
        let patch = format!(
            "node p audio.player\nnode o audio.out\nset p.song blob:{hex}\nwire p.audio -> o.audio"
        );
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert!(s.say("run 48000", 0).starts_with("ok"));
        s
    }

    #[test]
    fn a_player_is_given_its_song_part_by_part_and_never_its_file() {
        let wav = tone_wav(100_000);
        let hex = oj_core::hash::hex(&oj_core::hash::of(&wav));
        let mut s = player_session(&hex);
        let wants = format!("missing wave:{hex}");
        assert_eq!(s.say("missing", 0), format!("{wants}\nok"));
        assert_eq!(s.say("told", 0), format!("{wants}\nok"));

        // Read in another engine, as a page's worker does.
        let mut reader = Files::default();
        let head = reader.say(&format!("wave {hex}"), &wav);
        assert_eq!(head, format!("wave {hex} 48000 1 100000\nok"));
        let words: Vec<&str> = head.lines().next().unwrap().split(' ').skip(1).collect();
        assert_eq!(s.wave(&words, &[]), "ok");
        assert_eq!(s.say("missing", 0), "ok");
        let mut parts = 0;
        let found = loop {
            let said = reader.say("wave next", &[]);
            if said != "part\nok" {
                break said;
            }
            parts += 1;
            assert_eq!(s.wave(&[&hex, "part"], reader.bytes()), "ok");
        };
        assert_eq!(parts, 2);
        assert!(
            found.starts_with(&format!(
                "wave {hex} frames=100000 rate=48000 channels=1 bpm="
            )),
            "{found}"
        );
        assert!(found.contains("\nbands 0 "), "{found}");
        assert_eq!(s.wave(&[&hex, "end", "0", "0"], reader.bytes()), "ok");
        assert_eq!(s.say("fire p.play", 0), "ok");
        for _ in 0..20 {
            s.run(128);
            assert!(s.stage.todo().is_none(), "both kinds are the engine's own");
        }
        assert!(s.stage.heard().iter().any(|x| *x != 0.0));
        assert!(reader.say("wave next", &[]).ends_with("refused"));
    }

    #[test]
    fn a_song_that_cannot_be_read_is_said_once_and_not_asked_for_again() {
        let mut reader = Files::default();
        let bytes = b"no sound at all";
        let hex = oj_core::hash::hex(&oj_core::hash::of(bytes));
        let why = reader.say(&format!("wave {hex}"), bytes);
        assert!(why.starts_with("why ") && why.ends_with("refused"), "{why}");
        assert!(reader
            .say(&format!("wave {hex}"), b"others")
            .contains("not the ones"));

        let mut s = player_session(&hex);
        s.say("told", 0);
        assert_eq!(s.wave(&[&hex, "unplayable"], b"it is no sound"), "ok");
        assert_eq!(
            s.say("told", 0),
            "failed node 'p' cannot play its song: it is no sound\nok"
        );
        assert_eq!(s.say("missing", 0), "ok");
    }

    #[test]
    fn missing_names_the_blobs_of_patches_inside_kinds() {
        let mut s = Session::new();
        for kind in [
            "kind t.read\nin data value bytes\nout value value",
            "kind t.wrap\nout value value <- r.value",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        let hash = oj_core::hash::of(b"inside");
        let hex = oj_core::hash::hex(&hash);
        let inside = format!("node r t.read\nset r.data blob:{hex}");
        assert_eq!(s.say(&format!("inside t.wrap\n{inside}"), 0), "ok");
        assert_eq!(s.say("load\nnode w t.wrap", 0), "ok");
        assert_eq!(s.say("missing", 0), format!("missing blob:{hex}\nok"));
    }

    #[test]
    fn bytes_the_page_has_checked_are_not_hashed_again() {
        let mut s = Session::new();
        let hex = oj_core::hash::hex(&oj_core::hash::of(b"these"));
        assert!(s.give(&hex, b"others").ends_with("refused"));
        assert_eq!(s.give(&hex, b"these"), "ok");
        // Taken at the page's word, which is why only it may say so.
        assert_eq!(s.give(&format!("{hex} checked"), b"others"), "ok");
        assert!(s.give("ab checked", b"others").contains("is not a hash"));
    }

    #[test]
    fn blobs_that_no_running_patch_names_are_let_go_past_a_budget() {
        let mut s = Session::new();
        assert_eq!(s.say("kind\nkind t.read\nin data value bytes", 0), "ok");
        let bytes = |fill: u8| oj_core::Blob::from(vec![fill; 400_000]);
        let hashes: Vec<[u8; 32]> = (1..=4u8)
            .map(|fill| oj_core::hash::of(&bytes(fill)))
            .collect();
        for (fill, hash) in (1..=4u8).zip(&hashes) {
            s.stage().give(*hash, bytes(fill));
        }
        let hex = oj_core::hash::hex(&hashes[0]);
        let patch = format!("node r t.read\nset r.data blob:{hex}");
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        // The one the patch names is kept; the others fit the budget again.
        assert!(s.stage().has(&hashes[0]));
        let kept = hashes[1..].iter().filter(|h| s.stage().has(h)).count();
        assert!(kept < 3, "{kept} kept");
    }

    #[test]
    fn a_job_runs_again_when_its_module_is_loaded_anew() {
        let mut s = Session::new();
        let kind = "kind t.job\nclock job\nin seed value\nout value value";
        assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        assert_eq!(s.say("module t.job 65536 0", 0), "module 0\nok");
        assert_eq!(s.say("load\nnode j t.job", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        // A job runs once for the inputs it has, however many blocks pass.
        let calls: usize = (0..10).map(|_| block(&mut s)).sum();
        assert_eq!(calls, 1);
        assert_eq!(s.say("module t.job 65536 0", 0), "module 1\nok");
        let calls: usize = (0..10).map(|_| block(&mut s)).sum();
        assert_eq!(calls, 1);
        assert_eq!(s.say("set j.seed 2", 0), "undo unset j.seed\nok");
        let calls: usize = (0..10).map(|_| block(&mut s)).sum();
        assert_eq!(calls, 1);
    }

    #[test]
    fn a_page_asks_for_the_pixels_of_a_picture_by_node_or_by_output() {
        let mut s = session();
        let fill = "kind picture.fill\nin width value default=4\nout picture value picture";
        let show =
            "kind picture.out\nclock own\nin rate value default=30\nin picture value picture";
        assert_eq!(s.say(&format!("kind\n{fill}"), 0), "ok");
        assert_eq!(s.say(&format!("kind\n{show}"), 0), "ok");
        let patch = "node a picture.fill\nnode show picture.out\nnode saw audio.saw\n\
                     node screen.main picture.out\n\
                     wire a.picture -> show.picture\nwire a.picture -> screen.main.picture";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert!(s.say("pixels show", 0).ends_with("refused"));
        assert_eq!(s.say("run 48000", 0), "ok");
        block(&mut s);
        // No kind ran here, so no picture was made: one without pixels.
        assert_eq!(s.say("pixels show", 0), "pixels show 0x0\nok");
        assert_eq!(s.say("pixels a.picture", 0), "pixels a.picture 0x0\nok");
        assert!(s.stage().pixels().is_empty());
        // An id may hold dots: a node of that very name is found first.
        assert_eq!(s.say("pixels screen.main", 0), "pixels screen.main 0x0\nok");
        assert_eq!(
            s.say("pixels saw", 0),
            "why 'saw' is not a picture.out: name an output, as <node>.<port>\nrefused"
        );
        assert_eq!(
            s.say("pixels saw.audio", 0),
            "why saw.audio has the type 'audio', not picture\nrefused"
        );
        assert!(s.say("pixels nobody", 0).ends_with("refused"));
    }

    #[test]
    fn a_page_that_never_asks_loses_the_oldest_lines() {
        let mut s = Session::new();
        let kind = "kind ctl.print\nclock own\nin rate value default=10 min=1 max=1000\nin text value text";
        assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        assert_eq!(s.say("load\nnode say ctl.print rate=1000", 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        for n in 0..1100 {
            assert!(s.say(&format!("set say.text \"{n}\""), 0).ends_with("ok"));
            block(&mut s);
        }
        let told = s.say("told", 0);
        let lines: Vec<&str> = told.lines().collect();
        assert_eq!(lines.len(), 1001, "a thousand lines and ok");
        assert_eq!(lines[999], "print say \"1099\"");
        assert_eq!(s.say("told", 0), "ok");
    }

    #[test]
    fn a_page_edits_a_patch_in_the_lines_of_the_socket() {
        let mut s = session();
        assert_eq!(
            s.say(
                "load\nnode osc audio.saw\nnode out audio.out\nwire osc.audio -> out.audio",
                0
            ),
            "ok"
        );
        assert_eq!(s.say("set osc.freq 110", 0), "undo unset osc.freq\nok");
        assert_eq!(
            s.say("patch", 0),
            "is node osc audio.saw freq=110\nis node out audio.out\nis wire osc.audio -> out.audio\nok"
        );
        // An op that would break the patch is refused and changes nothing.
        let said = s.say("set osc.freq 5", 0);
        assert!(
            said.starts_with("why ") && said.ends_with("\nrefused"),
            "{said}"
        );
        let said = s.say("wire out.audio -> osc.freq", 0);
        assert!(said.ends_with("refused"), "{said}");
        assert_eq!(s.say("check", 0), "ok");
        assert!(s.say("patch", 0).contains("freq=110"));
        assert!(s.say("frob", 0).ends_with("refused"));
        assert!(s.say("load\nnode a nothing.known", 0).ends_with("refused"));
        assert!(s.say("kind\nnot a manifest", 0).ends_with("refused"));
    }

    #[test]
    fn a_layout_is_kept_beside_the_patch() {
        let mut s = session();
        s.say(
            "load\nnode osc audio.saw\nnode out audio.out\nwire osc.audio -> out.audio",
            0,
        );
        assert_eq!(
            s.say("layout tidy", 0),
            "layout node osc place x=0 y=0\nlayout node out place x=240 y=0\nok"
        );
        assert_eq!(s.say("layout set out.y 80", 0), "undo set out.y 0\nok");
        assert!(s.say("layout node n audio.saw", 0).ends_with("refused"));
        assert_eq!(
            s.say("layout", 0),
            "at node osc place x=0 y=0\nat node out place x=240 y=80\nok"
        );
        assert_eq!(
            s.say("layout load\nnode note draw.text text=\"hi\"", 0),
            "ok"
        );
        assert_eq!(
            s.say("layout patch", 0),
            "at node note draw.text text=\"hi\"\nok"
        );
    }

    #[test]
    fn two_pages_that_send_each_other_their_stamped_ops_hold_the_same_patch() {
        let stamped = |said: &str| -> String {
            let lines = said.lines().filter(|l| l.starts_with("stamped "));
            lines.collect::<Vec<_>>().join("\n")
        };
        let mut anna = session();
        let mut ben = session();
        anna.say(
            "load\nnode osc audio.saw\nnode out audio.out\nwire osc.audio -> out.audio",
            5,
        );
        let first = anna.say("peer anna", 10);
        assert_eq!(first.lines().count(), 4, "{first}");
        ben.say("peer ben", 11);
        assert_eq!(
            ben.say(&format!("merge\n{}", stamped(&first)), 12),
            "op node osc audio.saw\nop node out audio.out\nop wire osc.audio -> out.audio\nok"
        );
        // Both edit at once: the same input, and a wire each that together
        // would be two wires into one input.
        let a = [
            anna.say("set osc.freq 110", 20),
            anna.say("node g audio.gain", 21),
        ];
        let b = [ben.say("set osc.freq 330", 22), ben.say("del out", 23)];
        assert!(b[1].contains("undo node out audio.out"), "{}", b[1]);
        let said = anna.say(
            &format!("merge\n{}\n{}", stamped(&b[0]), stamped(&b[1])),
            30,
        );
        assert_eq!(said, "op del out\nop set osc.freq 330\nok");
        ben.say(
            &format!("merge\n{}\n{}", stamped(&a[1]), stamped(&a[0])),
            30,
        );
        assert_eq!(anna.say("log", 0), ben.say("log", 0));
        let sorted = |said: String| {
            let mut lines: Vec<String> = said.lines().map(str::to_string).collect();
            lines.sort();
            lines
        };
        assert_eq!(sorted(anna.say("patch", 0)), sorted(ben.say("patch", 0)));
        assert!(anna
            .say("patch", 0)
            .contains("is node osc audio.saw freq=330"));
        assert!(Session::new().say("merge\n", 0).ends_with("refused"));
    }

    #[test]
    fn a_merge_that_does_not_compile_is_said_and_can_be_mended() {
        let stamped = |said: String| -> String {
            let lines = said.lines().filter(|l| l.starts_with("stamped "));
            lines.collect::<Vec<_>>().join("\n")
        };
        let mut anna = session();
        let mut ben = session();
        let start = "load\nnode one audio.gain\nnode two audio.gain";
        anna.say(start, 0);
        let first = stamped(anna.say("peer anna", 1));
        ben.say("peer ben", 1);
        ben.say(&format!("merge\n{first}"), 2);
        let a = stamped(anna.say("wire one.audio -> two.audio", 3));
        let b = stamped(ben.say("wire two.audio -> one.audio", 4));
        let said = anna.say(&format!("merge\n{b}"), 5);
        assert!(said.contains("op wire two.audio -> one.audio"), "{said}");
        assert!(
            said.contains("problem ") && said.ends_with("\nok"),
            "{said}"
        );
        assert!(anna.say("check", 0).ends_with("refused"));
        // A broken patch takes an op that mends it, and one that does not.
        assert!(anna.say("set one.gain 2", 6).ends_with("ok"));
        let mend = anna.say("unwire one.audio", 7);
        assert!(mend.ends_with("ok"), "{mend}");
        assert_eq!(anna.say("check", 0), "ok");
        let mend = stamped(mend);
        assert!(ben.say(&format!("merge\n{a}\n{mend}"), 8).ends_with("ok"));
        assert_eq!(ben.say("check", 0), "ok");
    }

    #[test]
    fn saying_the_peer_name_again_does_not_make_a_stamp_twice() {
        let mut s = session();
        assert_eq!(s.say("peer anna", 10), "ok");
        assert!(s.say("node osc audio.saw", 10).ends_with("ok"));
        assert!(s.say("set osc.freq 110", 10).ends_with("ok"));
        assert_eq!(s.say("peer anna", 10), "ok");
        assert!(s.say("set osc.freq 330", 10).ends_with("ok"));
        let log = s.say("log", 10);
        assert!(log.contains("freq 330"), "{log}");
        assert_eq!(s.say("patch", 10), "is node osc audio.saw freq=330\nok");
    }

    /// A page with the kinds a song plays on: a transport, the keys, a
    /// track and an output.
    fn song_session() -> Session {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj-transport/kind.oj"),
            include_str!("../../oj/host/keys.in/kind.oj"),
            oj_timeline::KIND,
            "kind audio.out\nin audio stream formats=1,2",
            "kind ctl.one\nin value value default=0 min=0 max=10\nout value value",
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok", "{manifest}");
        }
        let patch = "node clock ctl.transport autoplay=0\nnode k keys.in\nnode bass timeline.track arm=1\n\
                     node out audio.out\nnode level ctl.one\n\
                     wire clock.beat -> bass.clock\nwire k.notes -> bass.input\nwire bass.audio -> out.audio";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        assert_eq!(s.say("run 48000", 0), "ok");
        s
    }

    #[test]
    fn a_song_is_kept_beside_the_patch_and_changed_by_its_ops() {
        let mut s = song_session();
        assert_eq!(s.say("song", 0), "ok");
        assert_eq!(
            s.say("song node bass track name=\"Bass\" gain=0.5", 0),
            "undo del bass\nok"
        );
        assert_eq!(
            s.say("song", 0),
            "at node bass track name=\"Bass\" gain=0.5\nok"
        );
        // An op that makes a sound song wrong is refused and changes nothing.
        let said = s.say("song node x nothing.known", 0);
        assert!(said.ends_with("refused"), "{said}");
        assert!(!s.say("song", 0).contains("nothing.known"));
        // The track's place in the mix is the song's.
        block(&mut s);
        assert_eq!(s.say("watch bass.gain", 0), "value bass.gain 0.5\nok");
        assert_eq!(s.say("song set bass.mute 1", 0), "undo unset bass.mute\nok");
        block(&mut s);
        assert_eq!(s.say("watch bass.muted", 0), "value bass.muted 1\nok");
        assert_eq!(s.say("watch bass.level", 0), "value bass.level 0\nok");
        // A song loaded whole takes the place of the one before, and one
        // that is not sound is kept and said.
        assert_eq!(
            s.say("song load\nnode bass track gain=2", 0),
            "song unset bass.name\nsong unset bass.mute\nsong set bass.gain 2\nok"
        );
        block(&mut s);
        assert_eq!(s.say("watch bass.gain", 0), "value bass.gain 2\nok");
        let said = s.say("song load\nnode a song\nnode b song", 0);
        assert!(
            said.contains("\nproblem a song has one node of kind song") && said.ends_with("ok"),
            "{said}"
        );
        assert!(s.say("song", 0).contains("at node b song"));
    }

    #[test]
    fn a_song_is_changed_by_many_ops_in_one_request_all_or_none() {
        let mut s = song_session();
        let ops = "node bass track gain=0.5; node m midi; node m.n0 note of=\"m\" key=40; \
                   node c clip track=\"bass\" source=\"m\"";
        assert_eq!(
            s.say(&format!("song ops {ops}"), 0),
            "undo del c\nundo del m.n0\nundo del m\nundo del bass\nok"
        );
        block(&mut s);
        assert_eq!(s.say("watch bass.gain", 0), "value bass.gain 0.5\nok");
        let song = s.say("song", 0);
        // A refusal changes nothing and says which op, by its place.
        assert_eq!(
            s.say("song ops set bass.gain 2; set m.n0.key 300; set bass.pan 1", 0),
            "why op 2 of 3 ('set m.n0.key 300') leaves the song wrong: node 'm.n0': key=300 is outside 0..127\nrefused"
        );
        assert_eq!(
            s.say("song ops set bass.gain 2; del gone", 0),
            "why op 2 of 2 ('del gone'): no node named 'gone'\nrefused"
        );
        assert_eq!(s.say("song", 0), song);
        block(&mut s);
        assert_eq!(s.say("watch bass.gain", 0), "value bass.gain 0.5\nok");
        // More ops than a request holds: refused whole, to be split.
        let many = vec!["set bass.gain 1"; oj_timeline::host::MOST_OPS + 1].join("; ");
        let said = s.say(&format!("song ops {many}"), 0);
        assert!(
            said.contains("send them in several requests") && said.ends_with("refused"),
            "{said}"
        );
        // The ops may take exactly MOST_BYTES bytes: the space after `ops`
        // is not theirs. One byte more is refused whole.
        let ops_of = |bytes: usize| {
            let ops =
                |pad: usize| format!("set bass.name \"{}\"; set bass.gain 0.5", "x".repeat(pad));
            ops(bytes - ops(0).len())
        };
        let most = oj_timeline::host::MOST_BYTES;
        let said = s.say(&format!("song ops {}", ops_of(most + 1)), 0);
        assert!(
            said.contains(&format!("at most {most} bytes")) && said.ends_with("refused"),
            "{}",
            &said[..200.min(said.len())]
        );
        assert_eq!(s.say("song", 0), song);
        let said = s.say(&format!("song ops {}", ops_of(most)), 0);
        assert!(said.ends_with("\nok"), "{}", &said[..200.min(said.len())]);
        assert!(s
            .say("song ops unset bass.name; set bass.gain 0.5", 0)
            .ends_with("\nok"));
        assert_eq!(s.say("song", 0), song);
        // A `#` outside quotes would make the rest a comment, its ops lost
        // without a word: refused. In quotes it is text, as `;` is.
        assert_eq!(
            s.say("song ops set bass.gain 2 # \"; set bass.pan 1", 0),
            "why op 1 ('set bass.gain 2 #'): a request takes no comment, and a # outside quotes starts one (put a # that is text in quotes)\nrefused"
        );
        assert!(s
            .say("song ops set bass.name \"a # b; c\"; unset bass.name", 0)
            .ends_with("\nok"));
        assert_eq!(s.say("song", 0), song);
        // A wire, which a song never has, is named by its place too.
        let said = s.say("song ops set bass.gain 2; wire m.out -> bass.in", 0);
        assert!(
            said.starts_with("why op 2 of 2 ('wire m.out -> bass.in') leaves the song wrong: wire m.out -> bass.in: nothing in a song is wired\n")
                && said.ends_with("\nrefused")
                && (said.lines()).all(|l| l == "refused" || l.starts_with("why op 2 of 2 ('wire m.out -> bass.in') leaves the song wrong: ")),
            "{said}"
        );
        assert_eq!(s.say("song", 0), song);
        // The undo of a request is one request: the song is empty again.
        let undo = "del c; del m.n0; del m; del bass";
        assert_eq!(
            s.say(&format!("song ops {undo}"), 0).lines().last(),
            Some("ok")
        );
        assert_eq!(s.say("song", 0), "ok");
        // One op alone is answered as it always was.
        assert_eq!(s.say("song node bass track", 0), "undo del bass\nok");
    }

    #[test]
    fn an_edit_comes_on_its_beat_and_the_page_hears_of_it() {
        let mut s = song_session();
        assert_eq!(s.say("load\nnode clock ctl.transport autoplay=0\nnode bass timeline.track\nwire clock.beat -> bass.clock", 0), "ok");
        assert!(s
            .say("song load\nnode bass track mute=1", 0)
            .ends_with("ok"));
        assert_eq!(s.say("transport play", 0), "ok");
        block(&mut s);
        assert_eq!(s.say("cue 0.1 set bass.mute 0", 0), "ok");
        assert_eq!(s.say("cue 9 set bass.pan 1; node late track", 0), "ok");
        let waits = "cue off\ncue 0.1 set bass.mute 0\ncue 9 set bass.pan 1; node late track\nok";
        assert_eq!(s.say("cue", 0), waits);
        assert!(s.say("news", 0).ends_with(waits));
        assert!(s.say("cue 10 set nobody.mute 0", 0).ends_with("refused"));
        assert_eq!(s.say("cue", 0), waits);
        assert_eq!(
            s.say("song set bass.gain 0.5", 0),
            "undo unset bass.gain\nok"
        );
        let blocks = 48_000 / 20 / BLOCK;
        for _ in 0..blocks - 4 {
            block(&mut s);
        }
        assert!(!s.say("news", 0).contains("song"));
        for _ in 0..8 {
            block(&mut s);
        }
        let news = s.say("news", 0);
        let said: Vec<&str> = news
            .lines()
            .filter(|l| !l.starts_with("transport"))
            .collect();
        assert_eq!(
            said,
            [
                "song set bass.mute 0",
                "cue off",
                "cue 9 set bass.pan 1; node late track",
                "ok"
            ]
        );
        assert!(s.say("song", 0).contains("gain=0.5"));
    }

    #[test]
    fn what_waits_keeps_every_other_change_of_the_song() {
        // What is played from the beat on is the song with all that was done
        // to it meanwhile: an edit, one that was held, and a song loaded whole.
        let load = "node bass track mute=1\nnode lead track";
        for (asked, waits) in [
            (vec!["song set lead.gain 0.5"], true),
            (vec!["hold", "song set lead.gain 0.5", "go"], true),
            (
                vec!["song load\nnode bass track mute=1\nnode lead track gain=0.5"],
                true,
            ),
            (vec!["hold", "song set lead.gain 0.5"], false),
        ] {
            let mut s = song_session();
            assert_eq!(s.say("load\nnode clock ctl.transport autoplay=0\nnode bass timeline.track\nwire clock.beat -> bass.clock", 0), "ok");
            assert!(s.say(&format!("song load\n{load}"), 0).ends_with("ok"));
            assert_eq!(s.say("transport play", 0), "ok");
            block(&mut s);
            assert_eq!(s.say("cue 0.1 set bass.mute 0", 0), "ok");
            for line in &asked {
                assert!(s.say(line, 0).ends_with("ok"), "{line}");
            }
            for _ in 0..48_000 / 20 / BLOCK + 4 {
                block(&mut s);
            }
            // Before anyone asks for it: what the beat itself brought.
            assert!(s.stage.came());
            let song = oj_core::Patch::parse(&format!("{load} gain=0.5\nset bass.mute 0"));
            let whole = oj_timeline::Song::from_patch(&song.unwrap());
            assert_eq!(*s.stage.song() == whole, waits, "{asked:?}");
            // And once it is seen to and the edit is whole, in every case.
            s.say("news", 0);
            s.say("go", 0);
            assert!(*s.stage.song() == whole, "{asked:?}");
        }
        // Asked for in the middle of an edit, it waits until that is whole.
        let mut s = song_session();
        assert!(s.say(&format!("song load\n{load}"), 0).ends_with("ok"));
        assert_eq!(s.say("transport play", 0), "ok");
        block(&mut s);
        for line in ["hold", "song set lead.gain 0.5", "cue 0.1 set bass.mute 0"] {
            assert!(s.say(line, 0).ends_with("ok"), "{line}");
        }
        for _ in 0..48_000 / 20 / BLOCK + 4 {
            block(&mut s);
        }
        assert!(!s.stage.came());
        assert_eq!(s.say("go", 0), "ok");
        block(&mut s);
        assert!(s.stage.came());
    }

    #[test]
    fn a_lane_of_the_song_moves_an_input_of_the_patch() {
        let mut s = song_session();
        let song = "node song song ppq=960\n\
                    node lane automation target=\"clock.bpm\" points=\"0:90\"";
        let said = s.say(&format!("song load\n{song}"), 0);
        assert!(said.ends_with("ok") && !said.contains("problem"), "{said}");
        // The transport stands at beat 0, where the lane holds 90: from the
        // block after the one it was first seen standing there.
        block(&mut s);
        block(&mut s);
        assert_eq!(s.say("watch clock.bpm", 0), "value clock.bpm 90\nok");
    }

    #[test]
    fn a_lane_of_the_song_moves_an_input_of_a_group() {
        let mut s = song_session();
        // The clock of the patch is inside a group, and its tempo is the
        // group's `tempo`.
        for request in [
            "kind\nkind group.1\nin tempo value default=120 min=10 max=999 -> t.bpm\n\
             out beat event trigger <- t.beat\nout bpm value <- t.bpm",
            "inside group.1\nnode t ctl.transport autoplay=0",
            "load\nnode clock group.1 tempo=100\nnode bass timeline.track\nnode out audio.out\n\
             wire clock.beat -> bass.clock\nwire bass.audio -> out.audio",
        ] {
            assert_eq!(s.say(request, 0), "ok", "{request}");
        }
        let tempo = |s: &mut Session| {
            block(s);
            block(s);
            s.say("watch clock.bpm", 0)
        };
        assert_eq!(tempo(&mut s), "value clock.bpm 100\nok");
        let song = "node song song ppq=960\n\
                    node lane automation target=\"clock.tempo\" points=\"0:90\"";
        let said = s.say(&format!("song load\n{song}"), 0);
        assert!(said.ends_with("ok") && !said.contains("problem"), "{said}");
        assert_eq!(tempo(&mut s), "value clock.bpm 90\nok");
        // Taken away, the tempo is what the patch sets again.
        assert!(s.say("song del lane", 0).ends_with("ok"));
        assert_eq!(tempo(&mut s), "value clock.bpm 100\nok");
    }

    #[test]
    fn a_knob_and_a_lane_share_a_dial_of_an_instrument_made_of_a_patch() {
        let mut s = song_session();
        let midi = include_str!("../../oj/host/midi.in/kind.oj");
        for request in [
            &format!("kind\n{midi}"),
            "kind\nkind group.1\nin tempo value default=120 min=10 max=999 -> t.bpm\n\
             out beat event trigger <- t.beat\nout bpm value <- t.bpm",
            "inside group.1\nnode t ctl.transport autoplay=0",
            "load\nnode m midi.in map=\"k1=74:60..120\"\nnode clock group.1\n\
             node bass timeline.track\nnode out audio.out\nwire m.k1 -> clock.tempo\n\
             wire clock.beat -> bass.clock\nwire bass.audio -> out.audio",
        ] {
            assert_eq!(s.say(request, 0), "ok", "{request}");
        }
        let song = "node song song ppq=960\n\
                    node lane automation target=\"clock.tempo\" points=\"0:90\"";
        let said = s.say(&format!("song load\n{song}"), 0);
        assert!(said.ends_with("ok") && !said.contains("problem"), "{said}");
        let tempo = |s: &mut Session, blocks: usize| {
            for _ in 0..blocks {
                block(s);
            }
            s.say("watch clock.bpm", 0)
        };
        assert_eq!(tempo(&mut s, 3), "value clock.bpm 90\nok");
        // Grabbed far from the dial, the knob takes it on from where the lane
        // has it, and at its end the dial is at its own.
        assert_eq!(s.say("note m midi b0 4a 20", 0), "ok");
        assert_eq!(tempo(&mut s, 2), "value clock.bpm 90\nok");
        assert_eq!(s.say("note m midi b0 4a 7f", 0), "ok");
        assert_eq!(tempo(&mut s, 2), "value clock.bpm 120\nok");
        // An edit does not take the dial out of the hand.
        assert!(s.say("node other keys.in", 0).ends_with("ok"));
        assert_eq!(tempo(&mut s, 2), "value clock.bpm 120\nok");
        assert_eq!(tempo(&mut s, 48_000 / BLOCK), "value clock.bpm 90\nok");
    }

    #[test]
    fn the_hit_that_puts_a_pad_on_a_switch_does_not_press_it() {
        let mut s = song_session();
        let midi = include_str!("../../oj/host/midi.in/kind.oj");
        assert_eq!(s.say(&format!("kind\n{midi}"), 0), "ok");
        assert!(s.say("node m midi.in", 0).ends_with("ok"));
        block(&mut s);
        let gives = |s: &mut Session| {
            block(s);
            s.say("watch m.p1", 0)
        };
        // The hit and the job it brings come within one block.
        assert_eq!(s.say("note m midi 99 26 5a", 0), "ok");
        assert!(s.say("set m.map \"p1=n38@10t~1\"", 0).ends_with("ok"));
        assert_eq!(gives(&mut s), "value m.p1 1\nok");
        assert_eq!(s.say("note m midi 89 26 00", 0), "ok");
        assert_eq!(gives(&mut s), "value m.p1 1\nok");
        for now in [0, 1] {
            assert_eq!(s.say("note m midi 99 26 5a", 0), "ok");
            assert_eq!(gives(&mut s), format!("value m.p1 {now}\nok"));
            assert_eq!(s.say("note m midi 89 26 00", 0), "ok");
        }
    }

    #[test]
    fn a_knob_has_an_input_while_it_moves_and_its_lane_goes_on_when_it_rests() {
        knob_and_lane(&["wire m.k1 -> clock.bpm"]);
    }

    #[test]
    fn a_knob_and_a_lane_share_an_input_that_something_moves_too() {
        // What moves it stands still here, and the knob goes in through it.
        knob_and_lane(&[
            "node sway ctl.sway",
            "wire m.k1 -> sway.at",
            "wire sway.move -> clock.bpm",
        ]);
    }

    fn knob_and_lane(wires: &[&str]) {
        let mut s = song_session();
        let sway = include_str!("../../kinds/ctl.sway/kind.oj");
        assert_eq!(s.say(&format!("kind\n{sway}"), 0), "ok");
        let midi = include_str!("../../oj/host/midi.in/kind.oj");
        assert_eq!(s.say(&format!("kind\n{midi}"), 0), "ok");
        let song = "node song song ppq=960\n\
                    node lane automation target=\"clock.bpm\" points=\"0:90\"";
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        for edit in ["node m midi.in map=\"k1=74:60..120\""].iter().chain(wires) {
            let said = s.say(edit, 0);
            assert!(said.ends_with("ok"), "{edit}: {said}");
        }
        let bpm = |s: &mut Session, blocks: usize| {
            for _ in 0..blocks {
                block(s);
            }
            let said = s.say("watch clock.bpm", 0);
            let value = said.strip_prefix("value clock.bpm ").unwrap();
            value.strip_suffix("\nok").unwrap().parse::<f32>().unwrap()
        };
        // A knob nobody touched leaves the input to the song.
        assert_eq!(bpm(&mut s, 3), 90.0);
        // Turned, it is what is heard, for as long as it moves and 0.6 s more.
        let turn = |s: &mut Session, to: &str| {
            assert_eq!(s.say(&format!("note m midi b0 4a {to}"), 0), "ok");
        };
        // It stands somewhere else than the lane: its first word moves nothing,
        // and then it takes the input on from where the lane has it.
        turn(&mut s, "00");
        assert_eq!(bpm(&mut s, 1), 90.0);
        turn(&mut s, "40");
        let on = bpm(&mut s, 1);
        assert!((105.0..105.5).contains(&on), "{on}");
        turn(&mut s, "7f");
        assert_eq!(bpm(&mut s, 1), 120.0);
        let blocks = |seconds: f32| (seconds * 48_000.0) as usize / BLOCK;
        assert_eq!(bpm(&mut s, blocks(0.59)), 120.0);
        // Then it goes back to its lane in 0.2 s, without a jump.
        let back = bpm(&mut s, blocks(0.11));
        assert!((100.0..110.0).contains(&back), "{back}");
        assert_eq!(bpm(&mut s, blocks(0.11)), 90.0);
        // The knob goes along with its lane, and has the input from there.
        assert_eq!(s.say("watch m.k1", 0), "value m.k1 90\nok");
        // One that trembles is not turned.
        for to in ["7e", "7f", "7e", "7f"] {
            turn(&mut s, to);
            bpm(&mut s, blocks(0.5));
        }
        assert_eq!(bpm(&mut s, 1), 90.0);
        // An edit does not take the input out of the hand.
        turn(&mut s, "00");
        assert_eq!(bpm(&mut s, 1), 60.0);
        assert!(s.say("node other keys.in", 0).ends_with("ok"));
        assert_eq!(bpm(&mut s, blocks(0.5)), 60.0);
        assert_eq!(bpm(&mut s, blocks(0.4)), 90.0);
        // Taken again on its way back, it goes on from where it is.
        turn(&mut s, "20");
        bpm(&mut s, blocks(0.7));
        let on_the_way = bpm(&mut s, 1);
        assert!((91.0..97.0).contains(&on_the_way), "{on_the_way}");
        turn(&mut s, "21");
        let on = bpm(&mut s, 1);
        assert!((0.0..0.5).contains(&(on - on_the_way)), "{on_the_way} {on}");
        // A dial turned on the screen is a hand too.
        assert_eq!(s.say("note m put k1 66", 0), "ok");
        assert_eq!(bpm(&mut s, blocks(0.5)), 66.0);
        assert_eq!(bpm(&mut s, blocks(0.4)), 90.0);
        // Two things that one knob turns: the lane of one leaves the other.
        assert!(s.say("wire m.k1 -> level.value", 0).ends_with("ok"));
        assert_eq!(bpm(&mut s, 3), 90.0);
        assert_eq!(s.say("note m put k1 61", 0), "ok");
        assert_eq!(bpm(&mut s, blocks(1.0)), 90.0);
        assert_eq!(s.say("watch m.k1", 0), "value m.k1 61\nok");
        assert!(s.say("unwire level.value", 0).ends_with("ok"));
        assert_eq!(s.say("note m put k1 60", 0), "ok");
        assert_eq!(bpm(&mut s, blocks(1.0)), 90.0);
        // Off, the lane leaves the input where the hand did.
        assert!(s.say("song set lane.state \"Off\"", 0).ends_with("ok"));
        assert_eq!(bpm(&mut s, 2), 60.0);
    }

    #[test]
    fn a_transport_is_played_and_said_as_on_a_served_engine() {
        let mut s = song_session();
        block(&mut s);
        let said = s.say("transport", 0);
        assert!(said.starts_with("transport clock stopped"), "{said}");
        assert_eq!(s.say("transport play", 0), "ok");
        block(&mut s);
        let news = s.say("news", 0);
        assert!(news.starts_with("transport clock playing"), "{news}");
        assert_eq!(s.say("news", 0), "ok", "said once");
        // A change of tempo is an edit, for the page to make and keep.
        assert_eq!(s.say("transport tempo 90", 0), "edit set clock.bpm 90\nok");
        assert_eq!(
            s.say("transport clock loop 0 8", 0),
            "edit set clock.loop_from 0\nedit set clock.loop_to 8\nedit set clock.loop 1\nok"
        );
        assert!(s.say("transport nobody play", 0).ends_with("refused"));
        let time = s.say("time", 0);
        assert!(
            time.starts_with("time ") && time.ends_with(" 48000\nok"),
            "{time}"
        );
    }

    #[test]
    fn notes_played_into_an_armed_track_while_it_records_go_into_the_song() {
        let mut s = song_session();
        assert_eq!(
            s.say("song load\nnode song song ppq=960\nnode bass track", 0),
            "song node song song ppq=960\nsong node bass track\nok"
        );
        assert_eq!(s.say("record", 0), "record off\nok");
        assert_eq!(s.say("record on", 1_000), "record on\nok");
        assert_eq!(s.say("transport play", 0), "ok");
        for _ in 0..4 {
            block(&mut s);
        }
        assert_eq!(s.say("note k on 60 0.8", 0), "ok");
        for _ in 0..40 {
            block(&mut s);
        }
        assert_eq!(s.say("note k off 60", 0), "ok");
        for _ in 0..4 {
            block(&mut s);
        }
        // The pass is open: said, so that the page does not replace the song under it.
        assert_eq!(s.say("takes", 0), "pending 1\nok");
        assert_eq!(s.say("record off", 0), "record off\nok");
        let took = s.say("takes", 0);
        assert!(
            took.contains("song node take1000-1 midi name=\"Take 1\""),
            "{took}"
        );
        assert!(
            took.contains("song node take1000-1.n0 note of=\"take1000-1\""),
            "{took}"
        );
        assert!(
            took.contains("took bass take1000-1.clip take1000-1"),
            "{took}"
        );
        // It is in the song, and taken once.
        assert!(s
            .say("song", 0)
            .contains("at node take1000-1.clip clip track=\"bass\""));
        assert_eq!(s.say("takes", 0), "ok");
        assert!(s.say("record on punch=4-2", 0).ends_with("refused"));
        // Recording again from the same millisecond names its pass anew: the
        // first pass's name is the song's, and it would be dropped.
        assert_eq!(s.say("record on", 1_000), "record on\nok");
        assert_eq!(s.say("note k on 62 0.8", 0), "ok");
        for _ in 0..40 {
            block(&mut s);
        }
        assert_eq!(s.say("note k off 62", 0), "ok");
        block(&mut s);
        assert_eq!(s.say("record off", 0), "record off\nok");
        let again = s.say("takes", 0);
        assert!(
            again.contains("took bass take1001-1.clip take1001-1"),
            "{again}"
        );
    }

    #[test]
    fn a_note_sent_to_a_track_sounds_on_its_instrument_and_is_not_recorded() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode bass timeline.track\n\
                     node synth synth\nwire clock.beat -> bass.clock\n\
                     wire bass.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        assert!(s
            .say("song load\nnode song song ppq=960\nnode bass track", 0)
            .ends_with("ok"));
        // Even while the song records: an audition is heard, not taken.
        assert_eq!(s.say("record on", 1_000), "record on\nok");
        block(&mut s);
        assert_eq!(s.say("note bass on 60 0.4", 0), "ok");
        for _ in 0..4 {
            block(&mut s);
        }
        // The synth holds it: when the wire goes, the synth is given its off.
        let unwired = wired.replace("\nwire bass.notes -> synth.notes", "");
        assert_eq!(s.say(&format!("load\n{unwired}"), 0), "ok");
        s.run(BLOCK);
        let due = s.stage().due("synth", 0);
        assert_eq!(due.len(), 1, "{due:?}");
        assert_eq!((due[0].data[0] >> 8) & 0x7f, 60, "{due:?}");
        while s.stage().todo().is_some() {}
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        assert_eq!(s.say("note bass on 62 0.4", 0), "ok");
        block(&mut s);
        assert_eq!(s.say("note bass off 62", 0), "ok");
        block(&mut s);
        assert_eq!(s.say("record off", 0), "record off\nok");
        assert_eq!(s.say("takes", 0), "ok", "nothing was taken");
        assert!(!s.say("song", 0).contains("take"));
        // Only a key on or off, heard at once.
        assert!(s.say("note bass cc 1 0.5", 0).contains("on <key>"));
        assert!(s.say("note bass on 60 at=9", 0).contains("at once"));
    }

    #[test]
    fn an_instrument_is_played_by_hand_and_a_trigger_is_fired() {
        let mut s = song_session();
        for kind in [
            "kind kit\nin notes event note\nin choke event trigger",
            "kind two\nin a event note\nin b event note",
        ] {
            assert_eq!(s.say(&format!("kind\n{kind}"), 0), "ok");
        }
        assert_eq!(
            s.say("load\nnode kit kit\nnode two two\nnode level ctl.one", 0),
            "ok"
        );
        block(&mut s);
        let refused = |s: &mut Session, line: &str, why: &str| {
            let said = s.say(line, 0);
            assert!(
                said.contains(why) && said.ends_with("refused"),
                "{line}: {said}"
            );
        };
        // No keyboard is wired to it, and the patch is as it was.
        let before = s.say("patch", 0);
        assert_eq!(s.say("note kit on 36 0.9", 0), "ok");
        assert_eq!(s.say("fire kit.choke 0.5", 0), "ok");
        s.run(BLOCK);
        let (notes, fired) = (s.stage().due("kit", 0), s.stage().due("kit", 1));
        assert_eq!((notes.len(), fired.len()), (1, 1));
        assert_eq!((notes[0].data[0] >> 8) & 0x7f, 36);
        assert_eq!(f32::from_bits(fired[0].data[0]), 0.5);
        while s.stage().todo().is_some() {}
        // Once, not again in the block after.
        s.run(BLOCK);
        assert_eq!(s.stage().due("kit", 0).len(), 0);
        while s.stage().todo().is_some() {}
        assert_eq!(s.say("patch", 0), before);
        refused(&mut s, "note kit cc 1 0.5", "on <key>");
        refused(&mut s, "note two on 60", "in more than one place");
        refused(&mut s, "note level on 60", "takes no notes");
        refused(&mut s, "note nobody on 60", "there is no node 'nobody'");
        refused(&mut s, "fire kit.notes", "not a trigger input");
        refused(&mut s, "fire kit.choke loud", "carries a number");
        refused(&mut s, "fire nobody.choke", "there is no node 'nobody'");
    }

    #[test]
    fn a_note_a_track_holds_is_let_go_of_when_its_wire_to_the_instrument_goes() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode bass timeline.track\n\
                     node synth synth\nwire clock.beat -> bass.clock\n\
                     wire bass.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        let held = "song load\nnode song song ppq=960\nnode bass track\nnode m0 midi len=7680\n\
                    node m0.n0 note of=\"m0\" at=0 len=7680 key=60\n\
                    node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=7680";
        assert!(s.say(held, 0).ends_with("ok"));
        assert_eq!(s.say("transport play", 0), "ok");
        for _ in 0..40 {
            block(&mut s);
        }
        assert!(s.stage().due("synth", 0).is_empty(), "nothing is due yet");
        // The wire goes while the note sounds: the synth is given its off.
        // It is taken in as the next block starts, and given in that block.
        let unwired = wired.replace("\nwire bass.notes -> synth.notes", "");
        assert_eq!(s.say(&format!("load\n{unwired}"), 0), "ok");
        s.run(BLOCK);
        let due = s.stage().due("synth", 0);
        assert_eq!(due.len(), 1, "{due:?}");
        let status = (due[0].data[0] >> 20) & 0xf;
        assert!(status == 0x8 || status == 0x9, "a note off: {due:?}");
        while s.stage().todo().is_some() {}
        // Given once: the next edit gives nothing.
        let rewired = format!("{unwired}\nnode lead timeline.track");
        assert_eq!(s.say(&format!("load\n{rewired}"), 0), "ok");
        s.run(BLOCK);
        assert!(s.stage().due("synth", 0).is_empty());
    }

    #[test]
    fn a_key_held_since_before_its_track_outlasts_the_songs_note_of_that_key() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode keys keys.in\nnode synth synth\n\
                     wire keys.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        assert_eq!(s.say("note keys on 60 0.8", 0), "ok");
        block(&mut s);
        // The first Play puts a track between them, with that very key in it.
        let through = "node bass timeline.track\nwire clock.beat -> bass.clock\n\
                       wire keys.notes -> bass.input\nwire bass.notes -> synth.notes";
        let tracked = wired.replace("wire keys.notes -> synth.notes", through);
        assert_eq!(s.say(&format!("load\n{tracked}"), 0), "ok");
        let song = "song load\nnode song song ppq=960\nnode bass track\nnode m0 midi len=7680\n\
                    node m0.n0 note of=\"m0\" at=0 len=96 key=60\n\
                    node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=7680";
        assert!(s.say(song, 0).ends_with("ok"));
        s.say("watch bass.notes", 0);
        // Whether the cable holds the key, some blocks on.
        let held = |s: &mut Session| {
            for _ in 0..60 {
                block(s);
            }
            let said = s.say("watch bass.notes", 0);
            said.split([' ', '\n']).any(|word| word == "60")
        };
        // The song's note begins and ends, and the hand's goes on.
        assert_eq!(s.say("transport play", 0), "ok");
        assert!(held(&mut s));
        assert_eq!(s.say("transport pause", 0), "ok");
        assert!(held(&mut s));
        assert_eq!(s.say("note keys off 60", 0), "ok");
        assert!(!held(&mut s));
    }

    #[test]
    fn the_song_plays_on_as_it_was_until_an_edit_of_it_is_whole() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode bass timeline.track\n\
                     node synth synth\nwire clock.beat -> bass.clock\n\
                     wire bass.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        let held = "song load\nnode song song ppq=960\nnode bass track\nnode m0 midi len=7680\n\
                    node m0.n0 note of=\"m0\" at=0 len=7680 key=60\n\
                    node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=7680";
        assert!(s.say(held, 0).ends_with("ok"));
        s.say("watch bass.notes", 0);
        assert_eq!(s.say("transport play", 0), "ok");
        // Whether the cable holds the key, some blocks on.
        let held = |s: &mut Session| {
            for _ in 0..40 {
                block(s);
            }
            let said = s.say("watch bass.notes", 0);
            said.split([' ', '\n']).any(|word| word == "60")
        };
        assert!(held(&mut s));
        // The clip goes and comes back within one edit: its note sounds on.
        assert_eq!(s.say("hold", 0), "ok");
        let undo = s.say("song del c0", 0);
        assert!(held(&mut s));
        for line in undo.lines().filter_map(|line| line.strip_prefix("undo ")) {
            assert!(s.say(&format!("song {line}"), 0).ends_with("ok"), "{line}");
        }
        assert_eq!(s.say("go", 0), "ok");
        assert!(held(&mut s));
        // One that takes it out for good ends it when it is whole.
        assert_eq!(s.say("hold", 0), "ok");
        assert!(s.say("song del c0", 0).ends_with("ok"));
        assert!(held(&mut s));
        assert_eq!(s.say("go", 0), "ok");
        assert!(!held(&mut s));
    }

    #[test]
    fn what_plays_goes_along_with_the_song_an_edit_moves() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode bass timeline.track\n\
                     node synth synth\nwire clock.beat -> bass.clock\n\
                     wire bass.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        let held = "song load\nnode song song ppq=960\nnode bass track\nnode m0 midi len=3840\n\
                    node m0.n0 note of=\"m0\" at=0 len=3840 key=60\n\
                    node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=3840";
        assert!(s.say(held, 0).ends_with("ok"));
        assert_eq!(s.say("transport play", 0), "ok");
        for _ in 0..40 {
            block(&mut s);
        }
        let at = |s: &mut Session| s.stage().transports().get("clock").unwrap().position();
        let sounds = |s: &mut Session| {
            block(s);
            assert!(s.stage().due("synth", 0).is_empty(), "nobody is told of it");
        };
        let was = at(&mut s);
        // Until the edit is whole, it plays on where it was.
        assert_eq!(s.say("hold", 0), "ok");
        assert!(s.say("song set c0.at 7680", 0).ends_with("ok"));
        assert_eq!(s.say("transport clock along 8", 0), "ok");
        sounds(&mut s);
        assert!(at(&mut s) < was + 1.0);
        assert_eq!(s.say("go", 0), "ok");
        sounds(&mut s);
        sounds(&mut s);
        assert!((at(&mut s) - was - 8.0).abs() < 0.1);
        // And back.
        assert_eq!(s.say("hold", 0), "ok");
        assert!(s.say("song set c0.at 0", 0).ends_with("ok"));
        assert_eq!(s.say("transport clock along into 0 4", 0), "ok");
        assert_eq!(s.say("go", 0), "ok");
        sounds(&mut s);
        assert!((at(&mut s) - was).abs() < 0.1);
    }

    #[test]
    fn a_key_held_down_sounds_on_when_its_cable_moves_to_another_instrument() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node keys keys.in\nnode synth synth\nnode other synth\n\
                     wire keys.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        assert_eq!(s.say("note keys on 60 0.8", 0), "ok");
        for _ in 0..4 {
            block(&mut s);
        }
        let moved = wired.replace("-> synth.notes", "-> other.notes");
        // Moved, and the patch edited once more: the synth sounds on.
        for edit in [moved.clone(), format!("{moved}\nnode more synth")] {
            assert_eq!(s.say(&format!("load\n{edit}"), 0), "ok");
            s.run(BLOCK);
            assert!(s.stage().due("synth", 0).is_empty());
            assert!(s.stage().due("other", 0).is_empty());
            while s.stage().todo().is_some() {}
        }
        // The key comes up, and with no cable left the synth is told so.
        assert_eq!(s.say("note keys off 60", 0), "ok");
        s.run(BLOCK);
        while s.stage().todo().is_some() {}
        let unwired = "node keys keys.in\nnode synth synth\nnode other synth";
        // Down again, on the other one, whose cable goes for good: it is let go of.
        assert_eq!(s.say("note keys on 62 0.8", 0), "ok");
        block(&mut s);
        assert_eq!(s.say(&format!("load\n{unwired}"), 0), "ok");
        s.run(BLOCK);
        assert!(s.stage().due("synth", 0).is_empty());
        let due = s.stage().due("other", 0);
        assert_eq!(due.len(), 1, "{due:?}");
        assert_eq!((due[0].data[0] >> 20) & 0xf, 0x8, "a note off: {due:?}");
        assert_eq!((due[0].data[0] >> 8) & 0x7f, 62, "{due:?}");
    }

    #[test]
    fn a_note_a_track_holds_is_let_go_of_when_the_track_is_deleted() {
        let mut s = song_session();
        assert_eq!(s.say("kind\nkind synth\nin notes event note", 0), "ok");
        let wired = "node clock ctl.transport autoplay=0\nnode bass timeline.track\n\
                     node synth synth\nwire clock.beat -> bass.clock\n\
                     wire bass.notes -> synth.notes";
        assert_eq!(s.say(&format!("load\n{wired}"), 0), "ok");
        let held = "song load\nnode song song ppq=960\nnode bass track\nnode m0 midi len=7680\n\
                    node m0.n0 note of=\"m0\" at=0 len=7680 key=60\n\
                    node c0 clip track=\"bass\" source=\"m0\" at=0 start=0 len=7680";
        assert!(s.say(held, 0).ends_with("ok"));
        assert_eq!(s.say("transport play", 0), "ok");
        for _ in 0..40 {
            block(&mut s);
        }
        assert!(s.stage().due("synth", 0).is_empty(), "nothing is due yet");
        // The track node is deleted while its note sounds, as an edit: the
        // synth that stays is given the note's off in the next block.
        assert!(s.say("del bass", 0).ends_with("ok"));
        assert!(!s.say("patch", 0).contains("bass"));
        s.run(BLOCK);
        let due = s.stage().due("synth", 0);
        assert_eq!(due.len(), 1, "{due:?}");
        let status = (due[0].data[0] >> 20) & 0xf;
        assert!(status == 0x8 || status == 0x9, "a note off: {due:?}");
        assert_eq!((due[0].data[0] >> 8) & 0x7f, 60, "of the key held");
        while s.stage().todo().is_some() {}
        // Given once: the blocks after it give nothing more.
        block(&mut s);
        s.run(BLOCK);
        assert!(s.stage().due("synth", 0).is_empty());
    }

    #[test]
    fn a_sound_the_song_plays_is_decoded_off_the_audio_thread_and_given_decoded() {
        let mut s = song_session();
        let wav = tone_wav(1);
        let hash = oj_core::hash::of(&wav);
        let hex = oj_core::hash::hex(&hash);
        let song = format!(
            "node a audio sound=blob:{hex}:a.wav\nnode bass track\nnode c clip track=\"bass\" source=\"a\""
        );
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        assert_eq!(s.say("missing", 0), format!("missing sound:{hex}\nok"));
        block(&mut s);
        assert!(s.say("told", 0).contains(&format!("missing sound:{hex}")));
        // The file's bytes given as a blob are not decoded by the engine that
        // plays, between its blocks: the song still lacks the sound.
        assert_eq!(s.give(&hex, &wav), "ok");
        block(&mut s);
        assert_eq!(s.say("missing", 0), format!("missing sound:{hex}\nok"));
        // Decoded beside it, as a page's worker does.
        let mut worker = Files::default();
        let said = worker.say(&format!("sound {hex}"), &wav);
        assert!(
            said.starts_with(&format!(
                "sound {hex} frames=1 rate=48000 channels=1 peaks=\""
            )),
            "{said}"
        );
        let samples = worker.bytes().to_vec();
        assert_eq!(samples, 0.5f32.to_le_bytes());
        assert!(worker
            .say(&format!("sound {hex}"), b"not these")
            .ends_with("refused"));
        // Given decoded, it is no longer missing.
        assert_eq!(s.sound(&[&hex, "48000", "1", "4", "0"], &samples), "ok");
        assert_eq!(s.say("missing", 0), "ok");
        assert!(s
            .sound(&[&hex, "48000", "3", "4", "0"], &samples)
            .ends_with("refused"));
        // One that cannot be played is said once, and not asked for again.
        let other = "ab".repeat(32);
        let song = format!(
            "node a audio sound=blob:{other}:b.wav\nnode bass track\nnode c clip track=\"bass\" source=\"a\""
        );
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        // Its bytes are not here: said once, and it stays missing, so that
        // whoever asks hears which file to bring.
        for _ in 0..2 {
            assert_eq!(s.sound(&[&other, "absent"], b"not held"), "ok");
        }
        let told = s.say("told", 0);
        assert_eq!(told.matches("cannot be played: not held").count(), 1);
        assert_eq!(s.say("missing", 0), format!("missing sound:{other}\nok"));
        // Found since, but no sound.
        assert_eq!(s.sound(&[&other, "unplayable"], b"no RIFF"), "ok");
        let told = s.say("told", 0);
        assert!(told.contains("cannot be played: no RIFF"), "{told}");
        assert_eq!(s.say("missing", 0), "ok");
    }

    #[test]
    fn a_long_sound_comes_in_pieces_and_plays_as_far_as_it_is_here() {
        let mut s = render_session(48_000);
        let hex = "ab".repeat(32);
        let give = |s: &mut Session, frames: std::ops::Range<usize>, level: f32| {
            let piece: Vec<u8> = frames.clone().flat_map(|_| level.to_le_bytes()).collect();
            let at = (4 * frames.start).to_string();
            s.sound(&[&hex, "48000", "1", "4000", &at], &piece)
        };
        assert!(give(&mut s, 100..200, 0.1).ends_with("refused"), "no first");
        let song = format!(
            "node song song ppq=960\nnode a audio sound=blob:{hex}:a.wav\nnode bass track\n\
             node c clip track=\"bass\" source=\"a\" at=0 start=0 len=960"
        );
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        assert_eq!(give(&mut s, 0..500, 0.25), "ok");
        assert_eq!(s.say("missing", 0), "ok");
        // A piece that skips some is refused; one that is here is not taken again.
        assert!(give(&mut s, 600..700, 0.1).ends_with("refused"));
        assert_eq!(give(&mut s, 0..500, 0.75), "ok");
        assert_eq!(give(&mut s, 400..1000, 0.5), "ok");
        // The frames its attacks begin on come last, as whole numbers.
        assert!(s.sound(&[&hex, "attacks"], &[1, 2, 3]).ends_with("refused"));
        assert_eq!(s.sound(&[&hex, "attacks"], &7u32.to_le_bytes()), "ok");
        let other = "cd".repeat(32);
        assert!(s.sound(&[&other, "attacks"], &[]).ends_with("refused"));
        assert_eq!(s.say("run 48000", 0), "ok");
        assert_eq!(s.say("transport clock play", 0), "ok");
        let mut heard = Vec::new();
        for _ in 0..12 {
            block(&mut s);
            heard.extend_from_slice(s.stage().heard());
        }
        let sides = heard.len() / (12 * BLOCK);
        let [first, rest, over] = [300, 700, 1_400].map(|frame| heard[frame * sides]);
        assert_eq!([first, rest], [0.25, 0.5]);
        assert!(over < 0.01, "what was heard dies away: {over}");
    }

    #[test]
    fn a_sound_of_a_clip_muted_at_load_is_asked_for_when_the_clip_is_unmuted() {
        let mut s = song_session();
        let hex = oj_core::hash::hex(&oj_core::hash::of(&tone_wav(1)));
        let song = format!(
            "node a audio sound=blob:{hex}:a.wav\nnode bass track\nnode c clip track=\"bass\" source=\"a\" mute=1"
        );
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        // Muted, it plays nothing, and its sound is not asked for.
        assert_eq!(s.say("missing", 0), "ok");
        block(&mut s);
        assert!(!s.say("told", 0).contains("missing sound:"));
        // Unmuted, the page is told, and decodes it from the project's own copy.
        assert!(s.say("song unset c.mute", 0).ends_with("ok"));
        assert_eq!(s.say("missing", 0), format!("missing sound:{hex}\nok"));
        block(&mut s);
        assert!(s.say("told", 0).contains(&format!("missing sound:{hex}")));
    }

    /// A WAV file of `frames` frames of mono 16-bit sound at 48 kHz, each
    /// at half of full scale.
    fn tone_wav(frames: usize) -> Vec<u8> {
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + 2 * frames as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(48_000u32.to_le_bytes());
        wav.extend(96_000u32.to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((2 * frames as u32).to_le_bytes());
        for _ in 0..frames {
            wav.extend(16_384i16.to_le_bytes());
        }
        wav
    }

    /// Render in a session of its own as a page's worker does: run each
    /// block `render next` asks for, and gather the file.
    fn render(s: &mut Session, request: &str) -> Result<(String, Vec<u8>), String> {
        let said = s.say(request, 0);
        if !said.starts_with("rendering ") {
            return Err(said);
        }
        let mut body = Vec::new();
        loop {
            let said = s.say("render next", 0);
            if let Some(rest) = said.strip_prefix("frames ") {
                body.extend_from_slice(s.bytes());
                let frames: usize = rest.split(' ').next().unwrap().parse().unwrap();
                s.run(frames);
                while s.stage().todo().is_some() {}
                continue;
            }
            if !said.starts_with("rendered ") {
                return Err(said);
            }
            let head: usize = said
                .split("head=")
                .nth(1)
                .unwrap()
                .split(' ')
                .next()
                .unwrap()
                .parse()
                .unwrap();
            let last = s.bytes();
            let mut file = last[..head].to_vec();
            file.extend(body);
            file.extend_from_slice(&last[head..]);
            return Ok((said, file));
        }
    }

    fn render_session(song_frames: usize) -> Session {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj-transport/kind.oj"),
            oj_timeline::KIND,
            "kind audio.out\nin audio stream formats=1,2",
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        }
        // The transport waits for play, as one the app makes: a render of
        // the song plays it from the start.
        let patch =
            "node clock ctl.transport autoplay=0\nnode bass timeline.track\nnode out audio.out\n\
                     wire clock.beat -> bass.clock\nwire bass.audio -> out.audio";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        let wav = tone_wav(song_frames);
        let hex = oj_core::hash::hex(&oj_core::hash::of(&wav));
        // One beat at 120 a minute: half a second, 24,000 frames.
        let song = format!(
            "node song song ppq=960\nnode a audio sound=blob:{hex}:a.wav\nnode bass track\n\
             node c clip track=\"bass\" source=\"a\" at=0 start=0 len=960"
        );
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        let mut worker = Files::default();
        assert!(worker.say(&format!("sound {hex}"), &wav).ends_with("ok"));
        let samples = worker.bytes().to_vec();
        // In two pieces: it is no longer missing from the first on.
        let (size, half) = (samples.len().to_string(), samples.len() / 2 / 4 * 4);
        let (first, rest) = samples.split_at(half);
        assert_eq!(s.sound(&[&hex, "48000", "1", &size, "0"], first), "ok");
        assert_eq!(s.say("missing", 0), "ok");
        let at = half.to_string();
        assert_eq!(s.sound(&[&hex, "48000", "1", &size, &at], rest), "ok");
        s
    }

    #[test]
    fn a_render_runs_the_song_to_its_end_and_writes_the_file_a_piece_at_a_time() {
        let mut s = render_session(48_000);
        let (said, file) =
            render(&mut s, "render song tail=0 rate=48000 bits=16 format=wav").unwrap();
        assert!(said.contains(" frames=24000 "), "{said}");
        assert!(said.contains(" channels=2 "), "{said}");
        let bytes: usize = said
            .split("bytes=")
            .nth(1)
            .unwrap()
            .split(' ')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(file.len(), bytes);
        assert_eq!(file.len(), 44 + 24_000 * 2 * 2);
        let sound = oj_sound::decode(&file, 2).unwrap();
        assert_eq!(sound.samples.len(), 48_000);
        assert!(
            sound.samples.iter().any(|s| s.abs() > 0.1),
            "the song is heard"
        );
        // One render to a session, and only in a session that has not run.
        assert!(s.say("render 1", 0).ends_with("refused"));
        let mut played = song_session();
        assert!(played.say("render 1", 0).ends_with("refused"));
    }

    #[test]
    fn a_render_takes_the_settings_of_oj_render_and_names_no_file() {
        let mut s = render_session(48_000);
        assert!(s
            .say("render 0.1 out=/tmp/x.wav", 0)
            .contains("names no file"));
        assert!(s
            .say("render 0.1 bits=32f format=flac", 0)
            .contains("FLAC holds 16 or 24 bits"));
        let (said, file) = render(&mut s, "render 0.1 bits=24 format=flac").unwrap();
        assert!(
            said.contains(" frames=4800 ") && said.contains(" format=flac "),
            "{said}"
        );
        assert_eq!(&file[..4], b"fLaC");
    }

    #[test]
    fn a_wav_render_longer_than_its_file_holds_is_refused_once_its_channels_are_known() {
        let mut s = render_session(48_000);
        // Stereo 32-bit floats: 6,144,000,000 bytes, more than a WAV counts.
        assert!(s
            .say("render 2000 rate=384000 bits=32f format=wav", 0)
            .starts_with("rendering "));
        assert!(s.say("render next", 0).starts_with("frames 64 "));
        s.run(64);
        while s.stage().todo().is_some() {}
        let why = s.say("render next", 0);
        assert!(
            why.contains("a WAV file of 2 channels of 32 bits holds at most 536870907 frames"),
            "{why}"
        );
        assert!(s.say("render next", 0).contains("no render is under way"));
        // As FLAC, or shorter, it is rendered.
        let mut s = render_session(48_000);
        assert!(s
            .say("render 2000 rate=384000 bits=24 format=flac", 0)
            .starts_with("rendering "));
        assert!(s.say("render next", 0).starts_with("frames 64 "));
        s.run(64);
        while s.stage().todo().is_some() {}
        assert!(s.say("render next", 0).starts_with("frames 64 "));
    }

    #[test]
    fn a_song_whose_tracks_follow_two_transports_is_not_rendered_in_a_page() {
        let mut s = Session::new();
        for manifest in [
            include_str!("../../oj-transport/kind.oj"),
            oj_timeline::KIND,
            "kind audio.out\nin audio stream formats=1,2",
        ] {
            assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        }
        let patch = "node t ctl.transport autoplay=0\nnode a timeline.track\n\
                     node t2 ctl.transport autoplay=0\nnode b timeline.track\n\
                     node out audio.out\nnode out2 audio.out\n\
                     wire t.beat -> a.clock\nwire t2.beat -> b.clock\n\
                     wire a.audio -> out.audio\nwire b.audio -> out2.audio";
        assert_eq!(s.say(&format!("load\n{patch}"), 0), "ok");
        let song = "node song song ppq=960\nnode m midi len=960\nnode a track\nnode b track\n\
                    node c clip track=\"a\" source=\"m\" at=0 len=960\n\
                    node d clip track=\"b\" source=\"m\" at=0 len=960";
        assert!(s.say(&format!("song load\n{song}"), 0).ends_with("ok"));
        let why = render(&mut s, "render song").unwrap_err();
        assert!(why.contains("more than one transport"), "{why}");
        assert!(why.contains("render a length in seconds"), "{why}");
    }

    #[test]
    fn a_render_with_no_output_says_there_is_no_sound_to_write() {
        let mut s = Session::new();
        assert_eq!(
            s.say(
                &format!("kind\n{}", include_str!("../../oj-transport/kind.oj")),
                0
            ),
            "ok"
        );
        assert_eq!(s.say("load\nnode clock ctl.transport", 0), "ok");
        let why = render(&mut s, "render 0.01").unwrap_err();
        assert!(why.contains("nothing reached an audio.out node"), "{why}");
        assert!(render(&mut Session::new(), "render song")
            .unwrap_err()
            .contains("no clip"));
    }
}
