//! Live video on Linux: PipeWire, which already carries every camera and
//! the pictures of any program that offers them.
//!
//! What is received is a node of the class `Video/Source`: a webcam, OBS's
//! virtual camera, another program's output. What is sent is one more of
//! them, with the role `Camera`, so whatever takes a webcam (OBS, a
//! browser, a video call) finds it in its list under its name.
//!
//! PipeWire hands over frames as their maker lays them out and converts
//! nothing, so the layouts cameras use are read here (`frame.rs`), and what
//! is sent is offered in the ones programs ask cameras for.

use crate::frame::{self, Frame, Layout, Yuv};
use pipewire as pw;
use pw::spa::param::format::{FormatProperties, MediaSubtype, MediaType};
use pw::spa::param::video::{VideoFormat, VideoInfoRaw};
use pw::spa::param::ParamType;
use pw::spa::pod::{object, property, ChoiceValue, Object, Pod, Property, Value};
use pw::spa::utils::{Choice, ChoiceEnum, ChoiceFlags, Direction, Fraction, Rectangle, SpaTypes};
use pw::stream::{StreamFlags, StreamListener, StreamRc, StreamState};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::io::Write;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// How the names of what this program sends begin, so that a node that asks
/// for any camera does not take our own.
const OURS: &str = "openjammer.video.";
/// The longest wait for something to happen. The input's end and a new
/// frame wake the loop sooner.
const PATIENCE: Duration = Duration::from_millis(250);
/// How often a picture that stands still is sent again, for a program that
/// has just begun to look.
const AGAIN: Duration = Duration::from_millis(200);

type Said<T> = Result<T, String>;

fn why(e: impl std::fmt::Display) -> String {
    format!("PipeWire: {e}")
}

/// The connection to PipeWire, and what there is to receive.
struct Wire {
    main: pw::main_loop::MainLoopRc,
    core: pw::core::CoreRc,
    registry: pw::registry::RegistryRc,
    seen: Rc<Seen>,
    _listeners: (pw::core::Listener, pw::registry::Listener),
}

#[derive(Default)]
struct Seen {
    /// The sources by PipeWire's number, which grows with time.
    sources: RefCell<BTreeMap<u32, Source>>,
    changed: Cell<bool>,
    /// The connection broke.
    gone: Cell<bool>,
    /// The last answer to a [`Wire::settle`].
    answered: Cell<Option<i32>>,
}

struct Source {
    /// As its maker calls it, told apart from others of that name.
    name: String,
    ours: bool,
    global: pw::registry::GlobalObject<pw::properties::PropertiesBox>,
}

impl Wire {
    fn new() -> Said<Wire> {
        pw::init();
        let main = pw::main_loop::MainLoopRc::new(None).map_err(why)?;
        let context = pw::context::ContextRc::new(&main, None).map_err(why)?;
        let core = (context.connect_rc(None))
            .map_err(|_| "PipeWire, which carries video between programs, is not running")?;
        let registry = core.get_registry_rc().map_err(why)?;
        let seen = Rc::new(Seen::default());
        let (broke, answers) = (seen.clone(), seen.clone());
        let ends = core
            .add_listener_local()
            .error(move |id, _, _, _| {
                if id == pw::core::PW_ID_CORE {
                    broke.gone.set(true);
                }
            })
            .done(move |_, seq| answers.answered.set(Some(seq.seq())))
            .register();
        let (come, went) = (seen.clone(), seen.clone());
        let nodes = registry
            .add_listener_local()
            .global(move |global| {
                let Some(props) = global.props else { return };
                if props.get("media.class") != Some("Video/Source") {
                    return;
                }
                let called = ["node.description", "node.nick", "node.name"]
                    .iter()
                    .find_map(|key| props.get(key).filter(|name| !name.trim().is_empty()));
                let called = frame::one_line(called.unwrap_or("Camera"));
                let mut sources = come.sources.borrow_mut();
                let taken = |name: &str| sources.values().any(|s| s.name == name);
                let name = match taken(&called) {
                    false => called,
                    true => (2..)
                        .map(|n| format!("{called} ({n})"))
                        .find(|name| !taken(name))
                        .unwrap_or(called),
                };
                let ours = (props.get("node.name")).is_some_and(|name| name.starts_with(OURS));
                let global = global.to_owned();
                sources.insert(global.id, Source { name, ours, global });
                come.changed.set(true);
            })
            .global_remove(move |id| {
                if went.sources.borrow_mut().remove(&id).is_some() {
                    went.changed.set(true);
                }
            })
            .register();
        let wire = Wire {
            main,
            core,
            registry,
            seen,
            _listeners: (ends, nodes),
        };
        wire.settle()?;
        Ok(wire)
    }

    /// Let happen what is due, waiting at most `patience` for something.
    fn turn(&self, patience: Duration) -> Said<()> {
        self.main
            .loop_()
            .iterate(pw::loop_::Timeout::Finite(patience));
        match self.seen.gone.get() {
            true => Err("PipeWire went away".into()),
            false => Ok(()),
        }
    }

    /// Wait until PipeWire has answered everything asked so far.
    fn settle(&self) -> Said<()> {
        let asked = self.core.sync(0).map_err(why)?.seq();
        let since = Instant::now();
        while self.seen.answered.get() != Some(asked) {
            if since.elapsed() > Duration::from_secs(5) {
                return Err("PipeWire does not answer".into());
            }
            self.turn(PATIENCE)?;
        }
        Ok(())
    }
}

/// Whether the engine still listens: set false when the standard input
/// ends. The loop is woken by nothing then, but turns every [`PATIENCE`].
fn while_listened_to() -> Arc<AtomicBool> {
    let listening = Arc::new(AtomicBool::new(true));
    let told = listening.clone();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        told.store(false, Ordering::Relaxed);
    });
    listening
}

/// `oj-video look`.
pub fn look() -> Said<()> {
    let listening = while_listened_to();
    let wire = Wire::new()?;
    wire.seen.changed.set(true);
    while listening.load(Ordering::Relaxed) {
        if wire.seen.changed.take() {
            let sources = wire.seen.sources.borrow();
            let mut lines = format!("sources {}\n", sources.len());
            for source in sources.values() {
                lines.push_str(&source.name);
                lines.push('\n');
            }
            let mut out = std::io::stdout().lock();
            let told = out.write_all(lines.as_bytes()).and_then(|()| out.flush());
            if told.is_err() {
                break;
            }
        }
        wire.turn(PATIENCE)?;
    }
    Ok(())
}

/// One way a source can send: how its pixels lie, its size, and how many
/// frames a second at most.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Mode {
    layout: Layout,
    width: u32,
    height: u32,
    rate: Option<Fraction>,
}

impl Mode {
    fn per_second(&self) -> f32 {
        self.rate
            .map_or(30.0, |r| r.num as f32 / r.denom.max(1) as f32)
    }
}

const LAYOUTS: [(Layout, VideoFormat); 11] = [
    (Layout::Rgba, VideoFormat::RGBA),
    (Layout::Bgra, VideoFormat::BGRA),
    (Layout::Rgbx, VideoFormat::RGBx),
    (Layout::Bgrx, VideoFormat::BGRx),
    (Layout::Rgb, VideoFormat::RGB),
    (Layout::Bgr, VideoFormat::BGR),
    (Layout::Gray, VideoFormat::GRAY8),
    (Layout::Yuy2, VideoFormat::YUY2),
    (Layout::Uyvy, VideoFormat::UYVY),
    (Layout::Nv12, VideoFormat::NV12),
    (Layout::I420, VideoFormat::I420),
];

fn layout_of(format: VideoFormat) -> Option<Layout> {
    LAYOUTS.iter().find(|(_, f)| *f == format).map(|(l, _)| *l)
}

fn format_of(layout: Layout) -> VideoFormat {
    let found = LAYOUTS.iter().find(|(l, _)| *l == layout);
    found.map_or(VideoFormat::Unknown, |(_, f)| *f)
}

/// Every value a choice names, its default first. A range is only its ends.
fn all<T: Copy + pw::spa::pod::CanonicalFixedSizedPod>(choice: &Choice<T>) -> Vec<T> {
    match &choice.1 {
        ChoiceEnum::None(one) => vec![*one],
        ChoiceEnum::Range { default, min, max }
        | ChoiceEnum::Step {
            default, min, max, ..
        } => vec![*default, *min, *max],
        ChoiceEnum::Enum {
            default,
            alternatives,
        } => std::iter::once(default)
            .chain(alternatives)
            .copied()
            .collect(),
        ChoiceEnum::Flags { default, .. } => vec![*default],
    }
}

/// The modes one format a source offers stands for. A source that takes
/// any size in a range is asked for its default.
fn modes_of(param: &Pod) -> Vec<Mode> {
    let Ok((_, Value::Object(offer))) =
        pw::spa::pod::deserialize::PodDeserializer::deserialize_any_from(param.as_bytes())
    else {
        return Vec::new();
    };
    let value = |key: FormatProperties| {
        let found = offer.properties.iter().find(|p| p.key == key.as_raw());
        found.map(|p| &p.value)
    };
    let ids = |key| match value(key) {
        Some(Value::Id(id)) => vec![id.0],
        Some(Value::Choice(ChoiceValue::Id(choice))) => all(choice).iter().map(|id| id.0).collect(),
        _ => Vec::new(),
    };
    let layouts: Vec<Layout> = match ids(FormatProperties::MediaSubtype).first() {
        Some(id) if *id == MediaSubtype::Mjpg.as_raw() => vec![Layout::Mjpg],
        Some(id) if *id == MediaSubtype::Raw.as_raw() => ids(FormatProperties::VideoFormat)
            .into_iter()
            .filter_map(|id| layout_of(VideoFormat::from_raw(id)))
            .collect(),
        _ => return Vec::new(),
    };
    let sizes = match value(FormatProperties::VideoSize) {
        Some(Value::Rectangle(size)) => vec![*size],
        Some(Value::Choice(ChoiceValue::Rectangle(choice))) => match &choice.1 {
            ChoiceEnum::Enum { .. } => all(choice),
            _ => all(choice)[..1].to_vec(),
        },
        _ => return Vec::new(),
    };
    let rates = match value(FormatProperties::VideoFramerate) {
        Some(Value::Fraction(rate)) => vec![*rate],
        Some(Value::Choice(ChoiceValue::Fraction(choice))) => all(choice),
        _ => Vec::new(),
    };
    // More than 60 a second is more than the engine looks.
    let quick = |r: &Fraction| r.num as f32 / r.denom.max(1) as f32;
    let rate = (rates.iter().filter(|r| (1.0..60.5).contains(&quick(r))))
        .copied()
        .max_by(|a, b| quick(a).total_cmp(&quick(b)));
    let mut modes = Vec::new();
    for size in sizes {
        for &layout in &layouts {
            let sides = 1..=frame::MOST_SIDE;
            if sides.contains(&size.width) && sides.contains(&size.height) {
                modes.push(Mode {
                    layout,
                    width: size.width,
                    height: size.height,
                    rate,
                });
            }
        }
    }
    modes
}

/// The mode to ask a source for when its frames will be at most `side`
/// long: smooth before anything else, then the shape of its largest (a
/// camera cuts the picture for another), the smallest that is large
/// enough, and pixels as they are before JPEG.
fn best(modes: &[Mode], side: u32) -> Option<Mode> {
    let largest = modes
        .iter()
        .max_by_key(|m| m.width as u64 * m.height as u64)?;
    let shape = largest.width as f32 / largest.height as f32;
    let score = |m: &Mode| {
        let longest = m.width.max(m.height);
        let smooth = m.per_second() >= 23.0;
        let same = (m.width as f32 / m.height as f32 / shape - 1.0).abs() < 0.03;
        let enough = longest >= side;
        // Enough: the smaller the better. Too small: the larger the better.
        let fit = if enough {
            -(longest as i64)
        } else {
            longest as i64
        };
        let place = frame::READ.iter().position(|l| *l == m.layout);
        let plain = -(place.unwrap_or(frame::READ.len()) as i64);
        (
            smooth,
            same,
            enough,
            fit,
            m.per_second().round() as i64,
            plain,
        )
    };
    modes.iter().max_by_key(|m| score(m)).copied()
}

fn bytes_of(object: Object) -> Vec<u8> {
    let to = std::io::Cursor::new(Vec::new());
    pw::spa::pod::serialize::PodSerializer::serialize(to, &Value::Object(object))
        .map(|(cursor, _)| cursor.into_inner())
        .unwrap_or_default()
}

fn choice<T: pw::spa::pod::CanonicalFixedSizedPod>(values: ChoiceEnum<T>) -> Choice<T> {
    Choice(ChoiceFlags::empty(), values)
}

/// What is asked of a source: the mode chosen, or anything read here when
/// it did not say what it has.
fn wanted(mode: Option<Mode>, side: u32) -> Vec<Vec<u8>> {
    let Some(mode) = mode else {
        let size = Rectangle {
            width: side,
            height: side * 9 / 16,
        };
        let raw = object! {
            SpaTypes::ObjectParamFormat, ParamType::EnumFormat,
            property!(FormatProperties::MediaType, Id, MediaType::Video),
            property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
            formats(&frame::READ),
            property!(FormatProperties::VideoSize, Choice, Range, Rectangle, size,
                Rectangle { width: 1, height: 1 },
                Rectangle { width: frame::MOST_SIDE, height: frame::MOST_SIDE }),
            any_rate(),
        };
        let jpeg = object! {
            SpaTypes::ObjectParamFormat, ParamType::EnumFormat,
            property!(FormatProperties::MediaType, Id, MediaType::Video),
            property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Mjpg),
        };
        return vec![bytes_of(raw), bytes_of(jpeg)];
    };
    let size = Rectangle {
        width: mode.width,
        height: mode.height,
    };
    let subtype = match mode.layout {
        Layout::Mjpg => MediaSubtype::Mjpg,
        _ => MediaSubtype::Raw,
    };
    let mut object = object! {
        SpaTypes::ObjectParamFormat, ParamType::EnumFormat,
        property!(FormatProperties::MediaType, Id, MediaType::Video),
        property!(FormatProperties::MediaSubtype, Id, subtype),
        property!(FormatProperties::VideoSize, Rectangle, size),
    };
    if mode.layout != Layout::Mjpg {
        object.properties.insert(2, formats(&[mode.layout]));
    }
    object.properties.push(match mode.rate {
        Some(rate) => property!(FormatProperties::VideoFramerate, Fraction, rate),
        None => any_rate(),
    });
    vec![bytes_of(object)]
}

fn formats(layouts: &[Layout]) -> Property {
    let ids = (layouts.iter().filter(|l| **l != Layout::Mjpg))
        .map(|l| pw::spa::utils::Id(format_of(*l).as_raw()));
    let all: Vec<_> = ids.collect();
    let values = ChoiceEnum::Enum {
        default: all[0],
        alternatives: all,
    };
    let value = Value::Choice(ChoiceValue::Id(choice(values)));
    Property::new(FormatProperties::VideoFormat.as_raw(), value)
}

fn any_rate() -> Property {
    property!(
        FormatProperties::VideoFramerate,
        Choice,
        Range,
        Fraction,
        Fraction { num: 60, denom: 1 },
        Fraction { num: 0, denom: 1 },
        Fraction {
            num: 1000,
            denom: 1
        }
    )
}

/// The format two programs agreed on.
#[derive(Debug, Clone, Copy)]
struct Agreed {
    layout: Layout,
    width: u32,
    height: u32,
    yuv: Yuv,
}

fn agreed(param: &Pod) -> Option<Agreed> {
    let (_, subtype) = pw::spa::param::format_utils::parse_format(param).ok()?;
    if subtype == MediaSubtype::Mjpg {
        let yuv = Yuv::new(false, true);
        return Some(Agreed {
            layout: Layout::Mjpg,
            width: 0,
            height: 0,
            yuv,
        });
    }
    let mut info = VideoInfoRaw::new();
    info.parse(param).ok()?;
    let size = info.size();
    // As SPA numbers them: the matrix 3 is BT.709, 4 BT.601; the range 1 is
    // the whole byte. Unsaid is as television has it, by the height.
    let hd = match info.color_matrix() {
        3 => true,
        0 => size.height > 576,
        _ => false,
    };
    Some(Agreed {
        layout: layout_of(info.format())?,
        width: size.width,
        height: size.height,
        yuv: Yuv::new(hd, info.color_range() == 1),
    })
}

/// The latest frame, for a thread that writes it to the engine: the pipe
/// may be slower than the camera, and PipeWire's loop never waits for it.
#[derive(Default)]
struct Latest {
    frame: Mutex<(Option<Frame>, bool)>,
    here: Condvar,
}

impl Latest {
    fn put(&self, frame: Frame) {
        self.frame.lock().unwrap_or_else(|e| e.into_inner()).0 = Some(frame);
        self.here.notify_one();
    }

    /// Write every frame that comes, the newest at each time, made at most
    /// `side` long, until the engine stops reading.
    fn write(&self, side: u32, listening: &AtomicBool) {
        loop {
            let mut held = self.frame.lock().unwrap_or_else(|e| e.into_inner());
            while held.0.is_none() {
                held = self.here.wait(held).unwrap_or_else(|e| e.into_inner());
            }
            let frame = held.0.take().unwrap_or_default().within(side);
            drop(held);
            let mut out = std::io::stdout().lock();
            if frame.write(&mut out).is_err() {
                return listening.store(false, Ordering::Relaxed);
            }
        }
    }
}

/// A stream that receives, and what it was told.
struct Receiving {
    from: u32,
    name: String,
    /// Said once, when the first frame came.
    first: Rc<Cell<Option<(u32, u32)>>>,
    failed: Rc<RefCell<Option<String>>>,
    _listener: StreamListener<Option<Agreed>>,
    // After its listener, which must not outlive it.
    _stream: StreamRc,
}

/// `oj-video in`.
pub fn receive(side: u32, name: &str) -> Said<()> {
    let listening = while_listened_to();
    let latest = Arc::new(Latest::default());
    let (writes, still) = (latest.clone(), listening.clone());
    std::thread::spawn(move || writes.write(side, &still));
    let wire = Wire::new()?;
    let mut now: Option<Receiving> = None;
    // What the engine was told last, and a source that did not work, which
    // is left alone until something changes.
    let mut said = String::new();
    let mut tell = move |words: String| {
        if words != said {
            frame::say("said", &words);
            said = words;
        }
    };
    wire.seen.changed.set(true);
    while listening.load(Ordering::Relaxed) {
        if let Some(failed) = now.as_ref().and_then(|r| r.failed.borrow_mut().take()) {
            let was = now.take().map(|r| r.name).unwrap_or_default();
            tell(format!("{was} does not send: {failed}"));
        }
        if wire.seen.changed.take() {
            let sources = wire.seen.sources.borrow();
            let here = |r: &Receiving| sources.contains_key(&r.from);
            let chosen = match &now {
                Some(r) if here(r) => None,
                _ => sources.iter().find(|(_, source)| match name {
                    "" => !source.ours,
                    name => source.name == name,
                }),
            };
            let chosen = chosen.map(|(id, source)| (*id, source.name.clone()));
            let lost = !now.as_ref().is_some_and(here);
            drop(sources);
            if lost {
                now = None;
            }
            match chosen {
                Some((id, name)) => {
                    let modes = wire.modes(id)?;
                    let mode = best(&modes, side);
                    now = Some(wire.take(id, name, mode, side, latest.clone())?);
                }
                None if now.is_none() && name.is_empty() => tell("no camera is here".into()),
                None if now.is_none() => tell(format!("waiting for {name}")),
                None => {}
            }
        }
        wire.turn(PATIENCE)?;
        if let Some((receiving, (w, h))) = now.as_ref().and_then(|r| Some((r, r.first.get()?))) {
            tell(format!("{} {w}x{h}", receiving.name));
        }
    }
    Ok(())
}

impl Wire {
    /// The modes a source says it has.
    fn modes(&self, id: u32) -> Said<Vec<Mode>> {
        let node: Option<pw::node::Node> = {
            let sources = self.seen.sources.borrow();
            sources
                .get(&id)
                .and_then(|s| self.registry.bind(&s.global).ok())
        };
        let modes = Rc::new(RefCell::new(Vec::new()));
        if let Some(node) = node {
            let found = modes.clone();
            let _listener = node
                .add_listener_local()
                .param(move |_, _, _, _, param| {
                    if let Some(param) = param {
                        found.borrow_mut().extend(modes_of(param));
                    }
                })
                .register();
            node.enum_params(0, Some(ParamType::EnumFormat), 0, u32::MAX);
            self.settle()?;
        }
        let modes = modes.take();
        Ok(modes)
    }

    fn take(
        &self,
        id: u32,
        name: String,
        mode: Option<Mode>,
        side: u32,
        latest: Arc<Latest>,
    ) -> Said<Receiving> {
        let serial = {
            let sources = self.seen.sources.borrow();
            let props = sources.get(&id).and_then(|s| s.global.props.as_ref());
            let serial = props.and_then(|p| p.get("object.serial")).map(String::from);
            serial.unwrap_or_else(|| id.to_string())
        };
        let mut props = pw::properties::properties! {
            *pw::keys::MEDIA_TYPE => "Video",
            *pw::keys::MEDIA_CATEGORY => "Capture",
            *pw::keys::MEDIA_ROLE => "Camera",
            *pw::keys::NODE_NAME => "openjammer.in",
            *pw::keys::NODE_DESCRIPTION => "Openjammer",
            // Taken from this source or from none: the camera of a set is
            // not swapped for another behind the player's back.
            "node.dont-reconnect" => "true",
        };
        props.insert("target.object", serial);
        let stream = StreamRc::new(self.core.clone(), "openjammer.in", props).map_err(why)?;
        let first = Rc::new(Cell::new(None));
        let failed = Rc::new(RefCell::new(None));
        let (sized, fails) = (first.clone(), failed.clone());
        let listener = stream
            .add_local_listener_with_user_data(None::<Agreed>)
            .state_changed(move |_, _, _, new| {
                if let StreamState::Error(why) = new {
                    *fails.borrow_mut() = Some(why);
                }
            })
            .param_changed(|_, format, id, param| {
                if id == ParamType::Format.as_raw() {
                    *format = param.and_then(agreed);
                }
            })
            .process(move |stream, format| {
                // Only the newest of those that wait is looked at.
                let mut buffer = None;
                while let Some(next) = stream.dequeue_buffer() {
                    buffer = Some(next);
                }
                let (Some(mut buffer), Some(format)) = (buffer, *format) else {
                    return;
                };
                if let Some(frame) = frame_in(buffer.datas_mut(), format) {
                    if sized.get().is_none() {
                        sized.set(Some((frame.width, frame.height)));
                    }
                    latest.put(frame);
                }
            })
            .register()
            .map_err(why)?;
        let offers = wanted(mode, side);
        let mut offers: Vec<&Pod> = offers.iter().filter_map(|b| Pod::from_bytes(b)).collect();
        let flags = StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS;
        stream
            .connect(Direction::Input, None, flags, &mut offers)
            .map_err(why)?;
        Ok(Receiving {
            from: id,
            name,
            first,
            failed,
            _listener: listener,
            _stream: stream,
        })
    }
}

/// The frame a buffer holds. The parts of a frame may lie in memory of
/// their own, or one behind the other.
fn frame_in(datas: &mut [pw::spa::buffer::Data], format: Agreed) -> Option<Frame> {
    let Agreed {
        layout,
        width,
        height,
        yuv,
    } = format;
    let (stride, parts) = (datas.first()?.chunk().stride(), datas.len());
    let mut whole = Vec::new();
    for (at, data) in datas.iter_mut().enumerate() {
        let chunk = data.chunk();
        if chunk
            .flags()
            .contains(pw::spa::buffer::ChunkFlags::CORRUPTED)
            || chunk.size() == 0
        {
            return None;
        }
        let from = chunk.offset() as usize;
        let to = from.checked_add(chunk.size() as usize)?;
        let bytes = data.data()?.get(from..to)?;
        if parts == 1 {
            let stride = stride.max(0) as usize;
            return frame::read(layout, bytes, stride, width, height, yuv);
        }
        // The light's rows are all of the first part, to the byte.
        if at == 0 {
            let light = stride.max(0) as usize * height as usize;
            whole.extend_from_slice(bytes.get(..light).unwrap_or(bytes));
        } else {
            whole.extend_from_slice(bytes);
        }
    }
    frame::read(layout, &whole, stride.max(0) as usize, width, height, yuv)
}

/// What the thread that reads frames leaves for the loop: the newest one,
/// and the memory of one already sent.
#[derive(Default)]
struct Inbox {
    next: Option<Frame>,
    spare: Option<Frame>,
    over: bool,
}

/// A stream that sends: its size is that of the frames it was made for.
struct Sending {
    width: u32,
    height: u32,
    state: Rc<Cell<bool>>,
    failed: Rc<RefCell<Option<String>>>,
    _listener: StreamListener<Option<Agreed>>,
    stream: StreamRc,
}

/// `oj-video out`.
pub fn send(name: &str) -> Said<()> {
    let wire = Wire::new()?;
    let inbox = Arc::new(Mutex::new(Inbox::default()));
    let (wake, woken) = pw::channel::channel::<()>();
    let _woken = woken.attach(wire.main.loop_(), |()| {});
    let fills = inbox.clone();
    std::thread::spawn(move || {
        let mut from = std::io::BufReader::with_capacity(1 << 20, std::io::stdin().lock());
        let mut frame = Frame::default();
        loop {
            let more = matches!(frame.read(&mut from), Ok(true));
            let mut inbox = fills.lock().unwrap_or_else(|e| e.into_inner());
            if more {
                let kept = inbox.next.replace(std::mem::take(&mut frame));
                frame = kept.or(inbox.spare.take()).unwrap_or_default();
            }
            inbox.over = !more;
            drop(inbox);
            if wake.send(()).is_err() || !more {
                return;
            }
        }
    });
    let current: Rc<RefCell<Frame>> = Rc::default();
    let mut now: Option<Sending> = None;
    let mut sent = Instant::now();
    let mut said = None;
    loop {
        wire.turn(AGAIN)?;
        let (next, over) = {
            let mut inbox = inbox.lock().unwrap_or_else(|e| e.into_inner());
            let next = inbox.next.take();
            if let Some(next) = next {
                inbox.spare = Some(current.replace(next));
                (true, inbox.over)
            } else {
                (false, inbox.over)
            }
        };
        if over {
            return Ok(());
        }
        if let Some(failed) = now.as_ref().and_then(|s| s.failed.borrow_mut().take()) {
            return Err(failed);
        }
        let (width, height) = {
            let frame = current.borrow();
            (frame.width, frame.height)
        };
        if width == 0 {
            continue;
        }
        if now
            .as_ref()
            .is_none_or(|s| (s.width, s.height) != (width, height))
        {
            // Another size is another offer; who looked on finds it again
            // under the same name.
            drop(now.take());
            now = Some(wire.offer(name, width, height, current.clone())?);
        }
        let Some(sending) = &now else { continue };
        let seen = sending.state.get();
        if said != Some(seen) {
            said = Some(seen);
            frame::say("seen", if seen { "1" } else { "0" });
        }
        if seen && (next || sent.elapsed() >= AGAIN) {
            sent = Instant::now();
            let _ = sending.stream.trigger_process();
        }
    }
}

impl Wire {
    fn offer(
        &self,
        name: &str,
        width: u32,
        height: u32,
        frame: Rc<RefCell<Frame>>,
    ) -> Said<Sending> {
        let slug: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        let mut props = pw::properties::properties! {
            *pw::keys::MEDIA_TYPE => "Video",
            *pw::keys::MEDIA_CATEGORY => "Capture",
            *pw::keys::MEDIA_ROLE => "Camera",
            *pw::keys::MEDIA_CLASS => "Video/Source",
        };
        props.insert(*pw::keys::NODE_NAME, format!("{OURS}{slug}"));
        props.insert(*pw::keys::NODE_DESCRIPTION, frame::one_line(name));
        let stream = StreamRc::new(self.core.clone(), name, props).map_err(why)?;
        let (state, failed) = (Rc::new(Cell::new(false)), Rc::new(RefCell::new(None)));
        let (streams, fails) = (state.clone(), failed.clone());
        let listener = stream
            .add_local_listener_with_user_data(None::<Agreed>)
            .state_changed(move |_, _, _, new| {
                streams.set(new == StreamState::Streaming);
                if let StreamState::Error(why) = new {
                    *fails.borrow_mut() = Some(why);
                }
            })
            .param_changed(|stream, format, id, param| {
                if id != ParamType::Format.as_raw() {
                    return;
                }
                *format = param.and_then(agreed);
                if let Some(format) = format {
                    let room = room(*format);
                    if let Some(room) = Pod::from_bytes(&room) {
                        let _ = stream.update_params(&mut [room]);
                    }
                }
            })
            .process(move |stream, format| {
                let (Some(mut buffer), Some(format)) = (stream.dequeue_buffer(), *format) else {
                    return;
                };
                let frame = frame.borrow();
                let stride = stride_of(format);
                let size = format
                    .layout
                    .size(stride_pixels(format), format.height as usize);
                let Some(data) = buffer.datas_mut().first_mut() else {
                    return;
                };
                let fits = (frame.width, frame.height) == (format.width, format.height)
                    && (data.data()).is_some_and(|to| {
                        frame::write(&frame, format.layout, to, stride, format.yuv)
                    });
                let chunk = data.chunk_mut();
                *chunk.offset_mut() = 0;
                *chunk.stride_mut() = stride as i32;
                *chunk.size_mut() = if fits { size as u32 } else { 0 };
            })
            .register()
            .map_err(why)?;
        let even = width.is_multiple_of(2) && height.is_multiple_of(2);
        let layouts: Vec<Layout> = (frame::WRITTEN.iter().copied())
            .filter(|l| even || l.stride(1) == 4 && *l != Layout::Yuy2)
            .collect();
        // One offer a layout and one rate, as a camera gives them: OBS passes
        // over an offer that leaves a choice of layouts or a range of rates,
        // and takes the lowest of several.
        let offers: Vec<Vec<u8>> = (layouts.iter())
            .map(|layout| {
                bytes_of(object! {
                    SpaTypes::ObjectParamFormat, ParamType::EnumFormat,
                    property!(FormatProperties::MediaType, Id, MediaType::Video),
                    property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
                    property!(FormatProperties::VideoFormat, Id, format_of(*layout)),
                    property!(FormatProperties::VideoSize, Rectangle, Rectangle { width, height }),
                    property!(FormatProperties::VideoFramerate, Fraction, Fraction { num: 60, denom: 1 }),
                })
            })
            .collect();
        let mut offers: Vec<&Pod> = (offers.iter()).filter_map(|o| Pod::from_bytes(o)).collect();
        let flags = StreamFlags::DRIVER | StreamFlags::MAP_BUFFERS;
        stream
            .connect(Direction::Output, None, flags, &mut offers)
            .map_err(why)?;
        Ok(Sending {
            width,
            height,
            state,
            failed,
            _listener: listener,
            stream,
        })
    }
}

/// The pixels of a row with its padding, for the layouts whose colour is
/// apart: a multiple of four, as most readers expect.
fn stride_pixels(format: Agreed) -> usize {
    let width = format.width as usize;
    match format.layout {
        Layout::Nv12 | Layout::I420 => width.next_multiple_of(4),
        _ => width,
    }
}

fn stride_of(format: Agreed) -> usize {
    format.layout.stride(stride_pixels(format))
}

/// The buffers frames of a format need.
fn room(format: Agreed) -> Vec<u8> {
    let stride = stride_of(format);
    let size = format
        .layout
        .size(stride_pixels(format), format.height as usize);
    // As SPA numbers the fields of its buffers: how many, blocks, size,
    // stride, and the kinds of memory (shared, by descriptor or not).
    let kinds = (1 << pw::spa::buffer::DataType::MemPtr.as_raw())
        | (1 << pw::spa::buffer::DataType::MemFd.as_raw());
    let count = ChoiceEnum::Range {
        default: 4,
        min: 2,
        max: 8,
    };
    let fields = [
        (1, Value::Choice(ChoiceValue::Int(choice(count)))),
        (2, Value::Int(1)),
        (3, Value::Int(size as i32)),
        (4, Value::Int(stride as i32)),
        (
            6,
            Value::Choice(ChoiceValue::Int(choice(ChoiceEnum::Flags {
                default: kinds,
                flags: vec![],
            }))),
        ),
    ];
    bytes_of(Object {
        type_: SpaTypes::ObjectParamBuffers.as_raw(),
        id: ParamType::Buffers.as_raw(),
        properties: fields.map(|(key, value)| Property::new(key, value)).into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mode(layout: Layout, width: u32, height: u32, rate: u32) -> Mode {
        let rate = Some(Fraction {
            num: rate,
            denom: 1,
        });
        Mode {
            layout,
            width,
            height,
            rate,
        }
    }

    /// What a common webcam has: pixels up to 640x480, or slowly, and JPEG.
    fn webcam() -> Vec<Mode> {
        vec![
            mode(Layout::Yuy2, 640, 480, 30),
            mode(Layout::Yuy2, 640, 360, 30),
            mode(Layout::Yuy2, 1280, 720, 10),
            mode(Layout::Yuy2, 1920, 1080, 5),
            mode(Layout::Mjpg, 640, 360, 30),
            mode(Layout::Mjpg, 1280, 720, 30),
            mode(Layout::Mjpg, 1920, 1080, 30),
        ]
    }

    #[test]
    fn the_best_mode_is_smooth_whole_and_no_larger_than_needed() {
        let pick = |side| best(&webcam(), side).unwrap();
        assert_eq!(pick(640), mode(Layout::Yuy2, 640, 360, 30));
        assert_eq!(pick(1280), mode(Layout::Mjpg, 1280, 720, 30));
        assert_eq!(pick(4096), mode(Layout::Mjpg, 1920, 1080, 30));
        assert_eq!(best(&[], 640), None);
    }

    #[test]
    fn a_format_offered_is_read_as_its_modes() {
        let asked = mode(Layout::Nv12, 1280, 720, 30);
        let bytes = wanted(Some(asked), 1280).remove(0);
        let pod = Pod::from_bytes(&bytes).unwrap();
        assert_eq!(modes_of(pod)[0], asked);
        let bytes = wanted(Some(mode(Layout::Mjpg, 1280, 720, 30)), 1280).remove(0);
        let pod = Pod::from_bytes(&bytes).unwrap();
        assert_eq!(modes_of(pod), [mode(Layout::Mjpg, 1280, 720, 30)]);
    }
}
