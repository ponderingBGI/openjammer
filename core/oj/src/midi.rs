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
//!
//! The same thread lists the outputs, and opens those that are to play in
//! time with the engine or that a `midi.out` node plays ([`crate::clock`]):
//! what is sent there is sent by a thread of its own.

use std::collections::{BTreeMap, BTreeSet};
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

/// An open output: it sends one message. Dropping it closes the output.
pub type Out = Box<dyn FnMut(&[u8]) + Send>;

/// One input of the computer, or one output.
#[derive(Clone, Debug, PartialEq)]
pub struct Input {
    /// What tells it apart from every other input, even one of the same
    /// name: two controllers of the same make are two inputs. One that was
    /// pulled out and is back is another, where the system lets it be told.
    pub id: String,
    /// Its name, as `oj devices` lists it.
    pub name: String,
}

/// A port's name without the numbers that change with each plugging in: Linux
/// says `<client>:<port> 20:0`, Windows `2- <name>`.
pub fn plain(port: &str) -> &str {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let numbers = |text: &str| {
        let ends = text.split_once(':');
        ends.is_some_and(|(client, port)| digits(client) && digits(port))
    };
    let name = match port.rsplit_once(' ') {
        Some((name, end)) if numbers(end) => name,
        _ => port,
    };
    match name.split_once("- ") {
        Some((number, name)) if digits(number) => name.trim(),
        _ => name.trim(),
    }
}

/// Where MIDI inputs come from, and outputs.
pub trait Backend: Send {
    /// The inputs there are now, in the order `oj devices` lists them.
    fn inputs(&mut self) -> Result<Vec<Input>, String>;
    /// Open the input of this id and call `deliver` with each message it
    /// sends.
    fn connect(&mut self, id: &str, deliver: Deliver) -> Result<Connection, String>;
    /// The outputs there are now that lead to a device.
    fn outputs(&mut self) -> Result<Vec<Input>, String>;
    /// Open the output of this id.
    fn open(&mut self, id: &str) -> Result<Out, String>;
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
    /// An input was opened: its number, its name, whether it was there when
    /// looking began, the reading end of its ring and whether the ring was
    /// ever full.
    Opened(u16, String, bool, rtrb::Consumer<Message>, Arc<AtomicBool>),
    /// An input went away.
    Closed(u16),
    /// The inputs in the order `oj devices` lists them, by number.
    Listed(Vec<u16>),
    /// The outputs, by their plain names.
    Outputs(Vec<String>),
    /// The MIDI system could not be used.
    Problem(String),
}

/// What the engine is told of the inputs.
#[derive(Clone, Debug, PartialEq)]
pub enum Seen {
    /// An input was opened: its number, its name, and whether it was there
    /// already when looking began (else someone plugged it in just now).
    Opened(u16, String, bool),
    /// An input went away.
    Closed(u16, String),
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
    /// The outputs, by their plain names.
    pub outputs: Vec<String>,
    /// The moment the times of messages are counted from.
    pub epoch: Instant,
    asked: Arc<Asked>,
}

/// What the engine asks of the looking thread.
#[derive(Default)]
struct Asked {
    stop: AtomicBool,
    /// The outputs to open, by their plain names, and who is given them.
    outs: Mutex<(BTreeSet<String>, Option<Sender<Opened>>)>,
    /// Whether that changed: it looks at once.
    anew: AtomicBool,
}

/// What is told to the thread that sends: an output was opened, or is to be
/// closed, by its id; or who is sent the clock.
pub enum Opened {
    /// It can be sent to: its id and its plain name.
    Out(String, String, Out),
    /// It went away, or is wanted no more.
    Gone(String),
    /// The machines that are sent the clock and those that are sent notes, by
    /// their plain names.
    For(BTreeSet<String>, BTreeSet<String>),
    /// The lights of the device of this plain name.
    Lights(String, Vec<Vec<u8>>),
}

impl Midi {
    /// Start looking for inputs with the backend `make` makes, and open them.
    pub fn start(make: Maker) -> Midi {
        let (tell, changes) = mpsc::channel();
        let asked = Arc::new(Asked::default());
        let epoch = Instant::now();
        let hears = asked.clone();
        std::thread::Builder::new()
            .name("oj midi".into())
            .spawn(move || look(make(), epoch, &tell, &hears))
            .ok();
        Midi {
            changes,
            rings: Vec::new(),
            names: BTreeMap::new(),
            listed: Vec::new(),
            outputs: Vec::new(),
            epoch,
            asked,
        }
    }

    /// Open the outputs of these plain names from now on, whenever they are
    /// there, and no others, and hand them to `to`.
    pub fn open(&self, names: BTreeSet<String>, to: Option<Sender<Opened>>) {
        *self.asked.outs.lock().unwrap_or_else(|e| e.into_inner()) = (names, to);
        self.asked.anew.store(true, Ordering::Release);
    }

    /// What changed since this was last asked. The engine's view of the
    /// inputs is brought up to date first.
    pub fn changes(&mut self) -> Vec<Seen> {
        let mut seen = Vec::new();
        while let Ok(change) = self.changes.try_recv() {
            match change {
                Change::Opened(device, name, here, ring, lost) => {
                    self.rings.push((device, ring, lost));
                    self.names.insert(device, name.clone());
                    seen.push(Seen::Opened(device, name, here));
                }
                Change::Closed(device) => {
                    self.rings.retain(|(d, ..)| *d != device);
                    let name = self.names.remove(&device).unwrap_or_default();
                    seen.push(Seen::Closed(device, name));
                }
                Change::Listed(listed) => self.listed = listed,
                Change::Outputs(outputs) => self.outputs = outputs,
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
        self.asked.stop.store(true, Ordering::Relaxed);
    }
}

/// The looking thread: open what was plugged in, let go of what went away.
fn look(mut backend: Box<dyn Backend>, epoch: Instant, tell: &Sender<Change>, asked: &Asked) {
    let stop = &asked.stop;
    let mut outs = Outs::default();
    // The open inputs by id: the number each was given, and its connection.
    let mut open: BTreeMap<String, (u16, Connection)> = BTreeMap::new();
    let mut next = 0u16;
    let mut listed = Vec::new();
    // Whether this is the first look: what it finds was here before.
    let mut here = true;
    // Problems already said, so that each is said once and not every time
    // the inputs are looked at.
    let mut said = BTreeSet::new();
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
                for input in &inputs {
                    if open.contains_key(&input.id) {
                        continue;
                    }
                    let (ring, reader) = rtrb::RingBuffer::new(RING);
                    let lost = Arc::new(AtomicBool::new(false));
                    let device = next;
                    match backend.connect(&input.id, deliver(ring, lost.clone(), device, epoch)) {
                        Ok(connection) => {
                            next = next.wrapping_add(1) % UNOPENED;
                            open.insert(input.id.clone(), (device, connection));
                            let name = input.name.clone();
                            opened.push(Change::Opened(device, name, here, reader, lost));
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
                here = false;
                if now != listed {
                    listed.clone_from(&now);
                    if tell.send(Change::Listed(now)).is_err() {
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
        if !no_system && let Err(e) = outs.look(backend.as_mut(), tell, asked) {
            say(e);
        }
        // A computer with no MIDI system is unlikely to get one soon: it is
        // looked at less often, since the system may print its own errors.
        let wait = if no_system { LOOK * 20 } else { LOOK };
        let until = Instant::now() + wait;
        while Instant::now() < until && !stop.load(Ordering::Relaxed) {
            if asked.anew.swap(false, Ordering::Acquire) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// The outputs, as the looking thread knows them.
#[derive(Default)]
struct Outs {
    told: Vec<String>,
    /// The ids of those that are open.
    open: BTreeSet<String>,
}

impl Outs {
    /// Say which there are, and open and close what is asked for.
    fn look(
        &mut self,
        backend: &mut dyn Backend,
        tell: &Sender<Change>,
        asked: &Asked,
    ) -> Result<(), String> {
        let here = backend.outputs()?;
        let mut names: Vec<String> = here.iter().map(|out| plain(&out.name).into()).collect();
        names.dedup();
        if names != self.told {
            self.told.clone_from(&names);
            let _ = tell.send(Change::Outputs(names));
        }
        let (wanted, to) = asked.outs.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let Some(to) = to else { return Ok(()) };
        let is = |id: &String| {
            let found = here.iter().find(|out| out.id == *id);
            found.is_some_and(|out| wanted.contains(plain(&out.name)))
        };
        self.open.retain(|id| {
            let stays = is(id);
            if !stays {
                let _ = to.send(Opened::Gone(id.clone()));
            }
            stays
        });
        let mut problem = Ok(());
        for out in here {
            if !wanted.contains(plain(&out.name)) || self.open.contains(&out.id) {
                continue;
            }
            match backend.open(&out.id) {
                Ok(open) => {
                    let name = plain(&out.name).to_string();
                    let _ = to.send(Opened::Out(out.id.clone(), name, open));
                    self.open.insert(out.id);
                }
                // Tried again at the next look: another program may have it.
                Err(e) => {
                    problem = Err(format!(
                        "the MIDI output {} could not be opened: {e}",
                        out.name
                    ));
                }
            }
        }
        problem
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
        // Only channel messages of up to three bytes are played, and a clock
        // is followed: pulses, start, continue and stop, and the place in the
        // song. System exclusive and the like are not taken.
        let clock = |byte: u8| matches!(byte, 0xf2 | 0xf8 | 0xfa | 0xfb | 0xfc);
        if bytes.is_empty() || bytes.len() > 3 || (bytes[0] >= 0xf0 && !clock(bytes[0])) {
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
    /// What each device was sent, and when.
    sent: BTreeMap<String, Vec<(Instant, Vec<u8>)>>,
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

    /// What was sent to a device so far, and when.
    pub fn sent(&self, name: &str) -> Vec<(Instant, Vec<u8>)> {
        let plugged = self.0.lock().unwrap_or_else(|e| e.into_inner());
        plugged.sent.get(name).cloned().unwrap_or_default()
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
struct Connected(Virtual, String);

impl Drop for Connected {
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
        Ok(Box::new(Connected(self.clone(), name.to_string())))
    }

    /// A device's output has its input's name.
    fn outputs(&mut self) -> Result<Vec<Input>, String> {
        self.inputs()
    }

    fn open(&mut self, name: &str) -> Result<Out, String> {
        let (me, name) = (self.clone(), name.to_string());
        Ok(Box::new(move |bytes| {
            let mut plugged = me.0.lock().unwrap_or_else(|e| e.into_inner());
            let sent = plugged.sent.entry(name.clone()).or_default();
            sent.push((Instant::now(), bytes.to_vec()));
        }))
    }
}

/// Which time the ALSA card of the port `client:port` was plugged in, as its
/// file in `dev` tells: a new one each time. A controller whose cable
/// flickers is gone and back between two looks, under the same client and
/// port, but what was connected to it hears nothing any more. `None` for a
/// port of a program, or where there is no ALSA.
#[cfg(any(feature = "midir", test))]
fn plugged(port: &str, dev: &std::path::Path) -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        // The kernel numbers a card's clients: 16, and 4 for each card.
        // Those of programs begin at 128.
        let client: u32 = port.split(':').next()?.parse().ok()?;
        let card = client.checked_sub(16).filter(|_| client < 128)? / 4;
        let file = std::fs::metadata(dev.join(format!("controlC{card}"))).ok()?;
        Some(file.ino())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (port, dev);
        None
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
    use super::{Backend, Connection, Deliver, Input, Out};
    use oj_wire::first::{come_first, Carries};

    pub struct System;

    fn client() -> Result<midir::MidiInput, String> {
        let mut input =
            midir::MidiInput::new("oj").map_err(|e| format!("no MIDI system here: {e}"))?;
        input.ignore(midir::Ignore::SysexAndActiveSense);
        Ok(input)
    }

    /// ALSA has 64 queues for the whole computer. `midir` takes one for each
    /// device it opens, and ends the engine where none is left.
    #[cfg(target_os = "linux")]
    fn has_a_queue() -> bool {
        alsa::Seq::open(None, None, true)
            .and_then(|seq| seq.alloc_queue().and_then(|queue| seq.free_queue(queue)))
            .is_ok()
    }

    #[cfg(not(target_os = "linux"))]
    fn has_a_queue() -> bool {
        true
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
                    // What an engine sends a machine is there to be heard too.
                    if name.starts_with("oj:oj ") {
                        return None;
                    }
                    let id = port.id();
                    let id = match super::plugged(&id, "/dev/snd".as_ref()) {
                        Some(time) => format!("{id} {time}"),
                        None => id,
                    };
                    Some(Input { id, name })
                })
                .collect();
            inputs.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
            Ok(inputs)
        }

        fn connect(&mut self, id: &str, mut deliver: Deliver) -> Result<Connection, String> {
            if !has_a_queue() {
                return Err("other programs use all the MIDI connections of this computer".into());
            }
            let input = client()?;
            let port = id.split(' ').next().unwrap_or(id);
            let port = input.find_port_by_id(port).ok_or("it went away")?;
            let connection = input
                .connect(
                    &port,
                    "oj",
                    move |_, bytes, _| {
                        deliver(bytes);
                        come_first(Carries::Keys);
                    },
                    (),
                )
                .map_err(|e| e.to_string())?;
            Ok(Box::new(connection))
        }

        /// On Linux those of cards alone: any program has some there, this
        /// one too, and each would be offered as a device.
        fn outputs(&mut self) -> Result<Vec<Input>, String> {
            let output = midir::MidiOutput::new("oj").map_err(|e| e.to_string())?;
            let mut outputs: Vec<Input> = (output.ports().into_iter())
                .filter_map(|port| {
                    let name = output.port_name(&port).ok()?;
                    let id = port.id();
                    let id = match super::plugged(&id, "/dev/snd".as_ref()) {
                        Some(time) => format!("{id} {time}"),
                        None if cfg!(target_os = "linux") => return None,
                        None => id,
                    };
                    // Windows' own synthesizer plays no clock.
                    (!name.starts_with("Microsoft GS")).then_some(Input { id, name })
                })
                .collect();
            outputs.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
            Ok(outputs)
        }

        fn open(&mut self, id: &str) -> Result<Out, String> {
            let output = midir::MidiOutput::new("oj").map_err(|e| e.to_string())?;
            let port = id.split(' ').next().unwrap_or(id);
            let port = output.find_port_by_id(port).ok_or("it went away")?;
            let mut to = output.connect(&port, "oj").map_err(|e| e.to_string())?;
            Ok(Box::new(move |bytes| {
                // One that was pulled out is let go at the next look.
                let _ = to.send(bytes);
            }))
        }
    }
}

/// Without the `midir` feature there are no MIDI devices.
#[cfg(not(feature = "midir"))]
mod system {
    use super::{Backend, Connection, Deliver, Input, Out};

    pub struct System;

    impl Backend for System {
        fn outputs(&mut self) -> Result<Vec<Input>, String> {
            Ok(Vec::new())
        }

        fn open(&mut self, _: &str) -> Result<Out, String> {
            Err("this oj was built without MIDI devices".into())
        }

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

    /// An output that another program has until it was asked for twice.
    struct Busy(usize);

    impl Backend for Busy {
        fn inputs(&mut self) -> Result<Vec<Input>, String> {
            Ok(Vec::new())
        }

        fn connect(&mut self, _: &str, _: Deliver) -> Result<Connection, String> {
            Err("there is none".into())
        }

        fn outputs(&mut self) -> Result<Vec<Input>, String> {
            Ok(vec![Input {
                id: "1".into(),
                name: "Bass".into(),
            }])
        }

        fn open(&mut self, _: &str) -> Result<Out, String> {
            self.0 += 1;
            match self.0 {
                1 | 2 => Err("busy".into()),
                _ => Ok(Box::new(|_| {})),
            }
        }
    }

    #[test]
    fn an_output_that_was_busy_is_opened_once_it_is_free() {
        let (tell, _told) = mpsc::channel();
        let (to, opened) = mpsc::channel();
        let asked = Asked::default();
        *asked.outs.lock().unwrap() = (["Bass".to_string()].into(), Some(to));
        let (mut busy, mut outs) = (Busy(0), Outs::default());
        for _ in 0..2 {
            assert!(outs.look(&mut busy, &tell, &asked).is_err());
        }
        for _ in 0..2 {
            assert!(outs.look(&mut busy, &tell, &asked).is_ok());
        }
        assert!(matches!(opened.try_recv(), Ok(Opened::Out(..))));
        assert!(opened.try_recv().is_err());
        assert_eq!(busy.0, 3);
    }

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

        fn outputs(&mut self) -> Result<Vec<Input>, String> {
            Ok(Vec::new())
        }

        fn open(&mut self, _: &str) -> Result<Out, String> {
            Err("it has none".into())
        }
    }

    #[test]
    fn a_port_is_known_by_its_name_without_the_numbers_of_its_plugging_in() {
        assert_eq!(plain("TR-8S:TR-8S MIDI 1 28:0"), "TR-8S:TR-8S MIDI 1");
        assert_eq!(plain("2- Digitakt"), "Digitakt");
        assert_eq!(plain("Minilab3 MIDI"), "Minilab3 MIDI");
        assert_eq!(plain("A 1:b"), "A 1:b");
    }

    #[test]
    fn a_full_ring_is_said_once_its_messages_are_taken() {
        let devices = Virtual::default();
        let mut midi = Midi::start(devices.maker());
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

    #[cfg(target_os = "linux")]
    #[test]
    fn a_controller_that_was_out_for_a_moment_is_another() {
        let dev = std::env::temp_dir().join(format!("oj-dev-snd-{}", std::process::id()));
        std::fs::create_dir_all(&dev).unwrap();
        let card = dev.join("controlC3");
        std::fs::write(&card, "").unwrap();
        let first = plugged("28:0", &dev);
        assert!(first.is_some());
        assert_eq!(plugged("28:0", &dev), first);
        // The new file is there before the old one goes, so that a disk that
        // gives a number again cannot give this one.
        std::fs::write(dev.join("new"), "").unwrap();
        std::fs::rename(dev.join("new"), &card).unwrap();
        assert_ne!(plugged("28:0", &dev), first);
        // Another card, the system's own ports and a program's.
        for port in ["24:0", "14:0", "0:1", "128:0", "IAC"] {
            assert_eq!(plugged(port, &dev), None, "{port}");
        }
        std::fs::remove_dir_all(&dev).unwrap();
    }

    #[test]
    fn devices_are_numbered_as_oj_devices_lists_them_and_listed_first() {
        let (tell, told) = mpsc::channel();
        let asked = Arc::new(Asked::default());
        let hears = asked.clone();
        let looking =
            std::thread::spawn(move || look(Box::new(Fake), Instant::now(), &tell, &hears));
        let mut changes = Vec::new();
        let listed = loop {
            match told.recv_timeout(Duration::from_secs(10)).expect("told") {
                Change::Listed(listed) => break listed,
                other => changes.push(other),
            }
        };
        asked.stop.store(true, Ordering::Relaxed);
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
}
