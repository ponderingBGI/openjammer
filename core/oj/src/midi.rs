//! MIDI devices: controllers whose notes reach `midi.in` nodes.
//!
//! A [`Backend`] lists the inputs of the computer and opens one. The
//! system's is `midir` behind the `midir` feature; [`Virtual`] stands in for
//! it where there is no device, as in the tests.
//!
//! A thread of its own looks at the inputs twice a second: one that was
//! plugged in is opened, one that went away is let go, and the engine is
//! told. Each open input has a ring with one writer and one reader
//! ([`rtrb`]): the device's thread puts every message on it with the time
//! it arrived, without a lock and without making memory, and the engine
//! takes them off before it makes each block.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How often the inputs are looked at, for one plugged in or pulled out.
pub const LOOK: Duration = Duration::from_millis(500);
/// Messages a ring holds. A device that sends more before the engine takes
/// them loses the newest.
pub const RING: usize = 4096;

/// A connection to an input. Dropping it closes the input.
pub type Connection = Box<dyn Send>;
/// What a backend calls with the bytes of each message, on its own thread.
pub type Deliver = Box<dyn FnMut(&[u8]) + Send>;

/// One input of the computer.
#[derive(Clone, Debug, PartialEq)]
pub struct Input {
    /// What tells it apart from every other input, even one of the same
    /// name: two controllers of the same make are two inputs.
    pub id: String,
    /// Its name, as `oj devices` lists it.
    pub name: String,
}

/// Where MIDI inputs come from.
pub trait Backend: Send {
    /// The inputs there are now, in the order `oj devices` lists them.
    fn inputs(&mut self) -> Result<Vec<Input>, String>;
    /// Open the input of this id and call `deliver` with each message it
    /// sends.
    fn connect(&mut self, id: &str, deliver: Deliver) -> Result<Connection, String>;
}

/// The number listed for an input that is there but could not be opened:
/// it keeps its place, so the inputs after it keep their numbers, and no
/// node hears it.
pub const UNOPENED: u16 = u16::MAX;

/// Makes the backend that a served patch takes its devices from.
pub type Maker = Arc<dyn Fn() -> Box<dyn Backend> + Send + Sync>;

/// One message as it arrived: when, from which input, and its bytes.
#[derive(Clone, Copy, Debug, Default)]
pub struct Message {
    /// Nanoseconds after [`Midi::epoch`].
    pub at: u64,
    /// The number the input was given when it was opened.
    pub device: u16,
    /// The bytes; `len` of them count.
    pub bytes: [u8; 3],
    /// How many bytes count.
    pub len: u8,
}

/// What the looking thread tells the engine.
pub enum Change {
    /// An input was opened: its number, its name, the reading end of its
    /// ring and whether the ring was ever full.
    Opened(u16, String, rtrb::Consumer<Message>, Arc<AtomicBool>),
    /// An input went away.
    Closed(u16),
    /// The inputs in the order `oj devices` lists them, by number, and
    /// their names in the same order; and whether they were being opened
    /// when they were listed, or only listed.
    Listed(Vec<u16>, Vec<String>, bool),
    /// The MIDI system could not be used.
    Problem(String),
}

/// What the engine is told of the inputs.
#[derive(Clone, Debug, PartialEq)]
pub enum Seen {
    /// An input was opened: its number and its name.
    Opened(u16, String),
    /// An input went away.
    Closed(u16, String),
    /// While no input is opened, an input came: its place in the list
    /// (from 1) and its name.
    Plugged(usize, String),
    /// An input that was not open went away: its name.
    Unplugged(String),
    /// The MIDI system or an input could not be used.
    Problem(String),
}

/// The engine's end of MIDI: what the looking thread said and the rings of
/// the open inputs.
pub struct Midi {
    changes: Receiver<Change>,
    rings: Vec<(u16, rtrb::Consumer<Message>, Arc<AtomicBool>)>,
    /// Names of the open inputs, by number.
    pub names: BTreeMap<u16, String>,
    /// The inputs in the order `oj devices` lists them.
    pub listed: Vec<u16>,
    /// The names of the inputs in [`Midi::listed`], in its order, whether
    /// they are open or not.
    pub listed_names: Vec<String>,
    /// The moment the times of messages are counted from.
    pub epoch: Instant,
    stop: Arc<AtomicBool>,
    /// Whether the inputs are opened, or only listed.
    opening: Arc<AtomicBool>,
}

impl Midi {
    /// Start looking for inputs with the backend `make` makes: opening
    /// them, or (`open` false) only listing them until [`Midi::open`].
    pub fn start(make: Maker, open: bool) -> Midi {
        let (tell, changes) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let opening = Arc::new(AtomicBool::new(open));
        let epoch = Instant::now();
        let stopped = stop.clone();
        let opens = opening.clone();
        std::thread::Builder::new()
            .name("oj midi".into())
            .spawn(move || look(make(), epoch, &tell, &stopped, &opens))
            .ok();
        Midi {
            changes,
            rings: Vec::new(),
            names: BTreeMap::new(),
            listed: Vec::new(),
            listed_names: Vec::new(),
            epoch,
            stop,
            opening,
        }
    }

    /// Open the inputs from now on, those listed already and those that
    /// come: a `midi.in` wants them.
    pub fn open(&self) {
        self.opening.store(true, Ordering::Relaxed);
    }

    /// Whether the inputs are opened, or only listed.
    pub fn opens(&self) -> bool {
        self.opening.load(Ordering::Relaxed)
    }

    /// What changed since this was last asked. The engine's view of the
    /// inputs is brought up to date first.
    pub fn changes(&mut self) -> Vec<Seen> {
        let mut seen = Vec::new();
        while let Ok(change) = self.changes.try_recv() {
            match change {
                Change::Opened(device, name, ring, lost) => {
                    self.rings.push((device, ring, lost));
                    self.names.insert(device, name.clone());
                    seen.push(Seen::Opened(device, name));
                }
                Change::Closed(device) => {
                    self.rings.retain(|(d, ..)| *d != device);
                    let name = self.names.remove(&device).unwrap_or_default();
                    seen.push(Seen::Closed(device, name));
                }
                Change::Listed(listed, names, opening) => {
                    // Opened inputs are told as they open and close. What
                    // was only listed is told from the list: one that came
                    // while they were only listed, and one that went while
                    // it was not open, though opening began since.
                    let mut was: Vec<(u16, &String)> = self
                        .listed
                        .iter()
                        .copied()
                        .zip(&self.listed_names)
                        .collect();
                    let mut new = Vec::new();
                    for (n, name) in names.iter().enumerate() {
                        match was.iter().position(|(_, w)| *w == name) {
                            Some(at) => {
                                was.remove(at);
                            }
                            None if !opening => new.push(Seen::Plugged(n + 1, name.clone())),
                            None => {}
                        }
                    }
                    let gone = was.into_iter().filter(|(device, _)| *device == UNOPENED);
                    seen.extend(gone.map(|(_, name)| Seen::Unplugged(name.clone())));
                    seen.extend(new);
                    self.listed = listed;
                    self.listed_names = names;
                }
                Change::Problem(problem) => seen.push(Seen::Problem(problem)),
            }
        }
        seen
    }

    /// Every message waiting on the rings, each with the moment it arrived.
    /// Returns the inputs whose ring was full since they were last taken
    /// from, so lost messages: a lost note-off would leave its key down.
    pub fn take(&mut self, into: &mut Vec<(Instant, Message)>) -> Vec<u16> {
        let mut lost = Vec::new();
        for (device, ring, full) in &mut self.rings {
            while let Ok(message) = ring.pop() {
                into.push((self.epoch + Duration::from_nanos(message.at), message));
            }
            if full.swap(false, Ordering::Relaxed) {
                lost.push(*device);
            }
        }
        into.sort_by_key(|(at, _)| *at);
        lost
    }
}

impl Drop for Midi {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// The looking thread: open what was plugged in, let go of what went away.
fn look(
    mut backend: Box<dyn Backend>,
    epoch: Instant,
    tell: &Sender<Change>,
    stop: &AtomicBool,
    opening: &AtomicBool,
) {
    // The open inputs by id: the number each was given, and its connection.
    let mut open: BTreeMap<String, (u16, Connection)> = BTreeMap::new();
    let mut next = 0u16;
    let mut listed = (Vec::new(), Vec::new());
    // Problems already said, so that each is said once and not every time
    // the inputs are looked at.
    let mut said = std::collections::BTreeSet::new();
    let mut say = |line: String| {
        if said.insert(line.clone()) {
            let _ = tell.send(Change::Problem(line));
        }
    };
    while !stop.load(Ordering::Relaxed) {
        let mut no_system = false;
        match backend.inputs() {
            Ok(inputs) => {
                open.retain(|id, (device, _)| {
                    let stays = inputs.iter().any(|input| input.id == *id);
                    if !stays {
                        let _ = tell.send(Change::Closed(*device));
                    }
                    stays
                });
                let mut opened = Vec::new();
                // Until a node wants them, inputs are listed and none is opened.
                let opens = opening.load(Ordering::Relaxed);
                for input in &inputs {
                    if !opens || open.contains_key(&input.id) {
                        continue;
                    }
                    let (ring, reader) = rtrb::RingBuffer::new(RING);
                    let lost = Arc::new(AtomicBool::new(false));
                    let device = next;
                    match backend.connect(&input.id, deliver(ring, lost.clone(), device, epoch)) {
                        Ok(connection) => {
                            next = next.wrapping_add(1) % UNOPENED;
                            open.insert(input.id.clone(), (device, connection));
                            opened.push(Change::Opened(device, input.name.clone(), reader, lost));
                        }
                        Err(e) => say(format!(
                            "the MIDI input {} could not be opened: {e}",
                            input.name
                        )),
                    }
                }
                // Listed as `oj devices` lists them, an input that could not
                // be opened too; and before what was opened is told, so a
                // number is known before the first message of its input.
                let now: Vec<u16> = inputs
                    .iter()
                    .map(|input| open.get(&input.id).map_or(UNOPENED, |(device, _)| *device))
                    .collect();
                let names: Vec<String> = inputs.iter().map(|input| input.name.clone()).collect();
                if (&now, &names) != (&listed.0, &listed.1) {
                    listed = (now.clone(), names.clone());
                    if tell.send(Change::Listed(now, names, opens)).is_err() {
                        return;
                    }
                }
                for change in opened {
                    if tell.send(change).is_err() {
                        return;
                    }
                }
            }
            Err(e) => {
                no_system = true;
                say(e);
            }
        }
        // A computer with no MIDI system is unlikely to get one soon: it is
        // looked at less often, since the system may print its own errors.
        let wait = if no_system { LOOK * 20 } else { LOOK };
        let until = Instant::now() + wait;
        while Instant::now() < until && !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// What an input's own thread calls with each message: it is put on the
/// ring with the time it arrived. A full ring loses it, as the engine is far
/// behind and is not waited for, and says so on `lost`.
fn deliver(
    mut ring: rtrb::Producer<Message>,
    lost: Arc<AtomicBool>,
    device: u16,
    epoch: Instant,
) -> Deliver {
    Box::new(move |bytes: &[u8]| {
        // Only channel messages of up to three bytes are played; system
        // exclusive and the like are not.
        if bytes.is_empty() || bytes.len() > 3 || bytes[0] >= 0xf0 {
            return;
        }
        let mut message = Message {
            at: epoch.elapsed().as_nanos() as u64,
            device,
            len: bytes.len() as u8,
            ..Message::default()
        };
        message.bytes[..bytes.len()].copy_from_slice(bytes);
        if ring.push(message).is_err() {
            lost.store(true, Ordering::Relaxed);
        }
    })
}

/// The inputs of this computer, one line each, numbered as `device` on a
/// `midi.in` node counts them.
pub fn devices() -> Vec<String> {
    match system().inputs() {
        Ok(inputs) if inputs.is_empty() => vec!["midi\t(no MIDI input was found)".into()],
        Ok(inputs) => inputs
            .iter()
            .enumerate()
            .map(|(i, input)| format!("midi {}\t{}", i + 1, input.name))
            .collect(),
        Err(e) => vec![format!("midi\t({e})")],
    }
}

/// Devices that a test plugs in, pulls out and plays, in place of real
/// ones. Clones share the same devices.
#[derive(Clone, Default)]
pub struct Virtual(Arc<Mutex<Plugged>>);

#[derive(Default)]
struct Plugged {
    names: Vec<String>,
    open: BTreeMap<String, Deliver>,
}

impl Virtual {
    /// Plug in a device of this name.
    pub fn plug(&self, name: &str) {
        let mut plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !plugged.names.iter().any(|n| n == name) {
            plugged.names.push(name.to_string());
        }
    }

    /// Pull a device out. What it sent so far stays sent.
    pub fn unplug(&self, name: &str) {
        let mut plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        plugged.names.retain(|n| n != name);
        plugged.open.remove(name);
    }

    /// Play one message on a device, as its own thread would. `false` when
    /// the device is not open.
    pub fn send(&self, name: &str, bytes: &[u8]) -> bool {
        let mut plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match plugged.open.get_mut(name) {
            Some(deliver) => {
                deliver(bytes);
                true
            }
            None => false,
        }
    }

    /// Whether the engine has opened a device of this name.
    pub fn is_open(&self, name: &str) -> bool {
        let plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        plugged.open.contains_key(name)
    }

    /// A maker of this backend, for [`crate::serve::Options::midi`].
    pub fn maker(&self) -> Maker {
        let me = self.clone();
        Arc::new(move || Box::new(me.clone()))
    }
}

/// Closes a virtual device's connection when dropped.
struct Opened(Virtual, String);

impl Drop for Opened {
    fn drop(&mut self) {
        let mut plugged = self.0 .0.lock().unwrap_or_else(|e| e.into_inner());
        plugged.open.remove(&self.1);
    }
}

impl Backend for Virtual {
    /// A virtual device's name is its id: there is one of each name.
    fn inputs(&mut self) -> Result<Vec<Input>, String> {
        let plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut names = plugged.names.clone();
        names.sort();
        let input = |name: String| Input {
            id: name.clone(),
            name,
        };
        Ok(names.into_iter().map(input).collect())
    }

    fn connect(&mut self, name: &str, deliver: Deliver) -> Result<Connection, String> {
        let mut plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !plugged.names.iter().any(|n| n == name) {
            return Err("it is not plugged in".into());
        }
        plugged.open.insert(name.to_string(), deliver);
        Ok(Box::new(Opened(self.clone(), name.to_string())))
    }
}

/// The system's MIDI inputs.
pub fn system() -> Box<dyn Backend> {
    Box::new(system::System)
}

/// The system's inputs through `midir`. Each look makes a new client of the
/// MIDI system, so a device plugged in later is seen.
#[cfg(feature = "midir")]
mod system {
    use super::{Backend, Connection, Deliver, Input};

    pub struct System;

    fn client() -> Result<midir::MidiInput, String> {
        let mut input =
            midir::MidiInput::new("oj").map_err(|e| format!("no MIDI system here: {e}"))?;
        input.ignore(midir::Ignore::All);
        Ok(input)
    }

    impl Backend for System {
        /// By name, and two of the same name by their ids: the order is
        /// the same every time it is asked.
        fn inputs(&mut self) -> Result<Vec<Input>, String> {
            let input = client()?;
            let mut inputs: Vec<Input> = input
                .ports()
                .into_iter()
                .filter_map(|port| {
                    let name = input.port_name(&port).ok()?;
                    Some(Input {
                        id: port.id(),
                        name,
                    })
                })
                .collect();
            inputs.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
            Ok(inputs)
        }

        fn connect(&mut self, id: &str, mut deliver: Deliver) -> Result<Connection, String> {
            let input = client()?;
            let port = input.find_port_by_id(id).ok_or("it went away")?;
            let connection = input
                .connect(&port, "oj", move |_, bytes, _| deliver(bytes), ())
                .map_err(|e| e.to_string())?;
            Ok(Box::new(connection))
        }
    }
}

/// Without the `midir` feature there are no MIDI devices.
#[cfg(not(feature = "midir"))]
mod system {
    use super::{Backend, Connection, Deliver, Input};

    pub struct System;

    impl Backend for System {
        fn inputs(&mut self) -> Result<Vec<Input>, String> {
            Err("this oj was built without MIDI devices: build it with --features midir".into())
        }

        fn connect(&mut self, _: &str, _: Deliver) -> Result<Connection, String> {
            Err("this oj was built without MIDI devices".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Inputs as a system may have them: one that cannot be opened, and
    /// two of the same make with the same name.
    struct Fake;

    impl Backend for Fake {
        fn inputs(&mut self) -> Result<Vec<Input>, String> {
            let input = |id: &str, name: &str| Input {
                id: id.into(),
                name: name.into(),
            };
            Ok(vec![
                input("Alpha", "Alpha"),
                input("Bravo", "Bravo"),
                input("Same 1", "Same"),
                input("Same 2", "Same"),
            ])
        }

        fn connect(&mut self, id: &str, _: Deliver) -> Result<Connection, String> {
            match id {
                "Alpha" => Err("busy".into()),
                _ => Ok(Box::new(())),
            }
        }
    }

    #[test]
    fn a_full_ring_is_said_once_its_messages_are_taken() {
        let devices = Virtual::default();
        let mut midi = Midi::start(devices.maker(), true);
        devices.plug("Alpha");
        let started = Instant::now();
        while !devices.is_open("Alpha") || midi.names.is_empty() {
            midi.changes();
            assert!(started.elapsed() < Duration::from_secs(10), "never opened");
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut taken = Vec::new();
        assert!(devices.send("Alpha", &[0x90, 60, 100]));
        assert!(midi.take(&mut taken).is_empty(), "nothing was lost yet");
        // A key goes down, the engine is held up, and the key-up is lost
        // behind a ring of controller messages.
        assert!(devices.send("Alpha", &[0x90, 61, 100]));
        for _ in 0..RING {
            devices.send("Alpha", &[0xb0, 1, 64]);
        }
        assert!(devices.send("Alpha", &[0x80, 61, 0]));
        taken.clear();
        let device = *midi.names.keys().next().unwrap();
        assert_eq!(midi.take(&mut taken), [device]);
        assert_eq!(taken.len(), RING);
        assert!(midi.take(&mut taken).is_empty(), "said once");
    }

    #[test]
    fn devices_are_numbered_as_oj_devices_lists_them_and_listed_first() {
        let (tell, told) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let looking = std::thread::spawn(move || {
            let opening = AtomicBool::new(true);
            look(Box::new(Fake), Instant::now(), &tell, &stopped, &opening)
        });
        let mut changes = Vec::new();
        let listed = loop {
            match told.recv_timeout(Duration::from_secs(10)).expect("told") {
                Change::Listed(listed, ..) => break listed,
                other => changes.push(other),
            }
        };
        stop.store(true, Ordering::Relaxed);
        looking.join().unwrap();
        // A device's number is listed before its first message can be
        // taken: else a node that hears it by number would miss it.
        assert!(
            !changes.iter().any(|c| matches!(c, Change::Opened(..))),
            "opened before listed"
        );
        let opened: Vec<u16> = told
            .try_iter()
            .filter_map(|c| match c {
                Change::Opened(device, ..) => Some(device),
                _ => None,
            })
            .collect();
        // Four inputs, as `oj devices` numbers them: the one that could not
        // be opened keeps its place, and the two of the same name are two.
        assert_eq!(listed.len(), 4, "{listed:?}");
        assert!(!opened.contains(&listed[0]));
        assert_eq!(opened.len(), 3, "{opened:?}");
        assert_eq!(listed[1..], opened[..]);
    }

    #[test]
    fn an_input_only_listed_that_went_is_told_though_opening_began() {
        let (tell, changes) = mpsc::channel();
        let mut midi = Midi {
            changes,
            rings: Vec::new(),
            names: BTreeMap::new(),
            listed: Vec::new(),
            listed_names: Vec::new(),
            epoch: Instant::now(),
            stop: Arc::new(AtomicBool::new(false)),
            opening: Arc::new(AtomicBool::new(false)),
        };
        let list = |listed: Vec<u16>, names: &[&str], opening: bool| {
            let names = names.iter().map(ToString::to_string).collect();
            tell.send(Change::Listed(listed, names, opening)).unwrap();
        };
        list(vec![UNOPENED], &["Alpha"], false);
        assert_eq!(midi.changes(), [Seen::Plugged(1, "Alpha".into())]);
        // Alpha goes and Bravo comes, and a midi.in asks for the inputs to
        // be opened before that list is read: both are still told.
        list(vec![UNOPENED], &["Bravo"], false);
        midi.open();
        assert_eq!(
            midi.changes(),
            [
                Seen::Unplugged("Alpha".into()),
                Seen::Plugged(1, "Bravo".into())
            ]
        );
        // An input opened is told as it opens and closes, not from the list.
        list(vec![0], &["Bravo"], true);
        list(Vec::new(), &[], true);
        assert_eq!(midi.changes(), []);
    }
}
