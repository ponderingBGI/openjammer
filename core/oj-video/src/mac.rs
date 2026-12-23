//! Live video on macOS: Syphon, which Resolume, TouchDesigner, OBS, MadMapper
//! and most other programs for visuals send and receive. Its own sources are
//! built in (`vendor/README.md`); `mac.m` holds the calls made here. All of
//! it is used on the main thread, where macOS tells which programs come and go.
#![allow(unsafe_code)]

use crate::frame::{self, Frame, Layout, Yuv};
use crate::share::{Next, Said, Source, System, APP, DEEP};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::ptr::NonNull;
use std::time::Duration;

type TellSource = extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char);
type GiveFrame = extern "C" fn(*mut c_void, *const u8, usize, u32, u32);
type FillFrame = extern "C" fn(*mut c_void, *mut u8, usize);

extern "C" {
    fn oj_mac_turn(seconds: f64);
    fn oj_syphon_sources(tell: TellSource, to: *mut c_void);
    fn oj_syphon_take(uuid: *const c_char) -> *mut c_void;
    fn oj_syphon_next(from: *mut c_void, give: GiveFrame, to: *mut c_void) -> c_int;
    fn oj_syphon_leave(from: *mut c_void);
    fn oj_syphon_offer(name: *const c_char) -> *mut c_void;
    fn oj_syphon_send(
        by: *mut c_void,
        width: u32,
        height: u32,
        fill: FillFrame,
        from: *mut c_void,
    ) -> bool;
    fn oj_syphon_seen(by: *mut c_void) -> bool;
    fn oj_syphon_close(by: *mut c_void);
}

/// Syphon.
pub struct Syphon;

/// A picture that is received.
pub struct From(NonNull<c_void>);

impl Drop for From {
    fn drop(&mut self) {
        // SAFETY: `oj_syphon_take` gave it, and it is given back once.
        unsafe { oj_syphon_leave(self.0.as_ptr()) }
    }
}

/// A picture that is sent.
pub struct To(NonNull<c_void>);

impl Drop for To {
    fn drop(&mut self) {
        // SAFETY: `oj_syphon_offer` gave it, and it is given back once.
        unsafe { oj_syphon_close(self.0.as_ptr()) }
    }
}

extern "C" fn tell_source(
    to: *mut c_void,
    key: *const c_char,
    app: *const c_char,
    name: *const c_char,
) {
    // SAFETY: `to` is the list `sources` handed over, and the names are
    // strings that live for this call.
    let (list, [key, app, name]) = unsafe {
        let text = |text| CStr::from_ptr(text).to_string_lossy().into_owned();
        (&mut *to.cast::<Vec<Source>>(), [key, app, name].map(text))
    };
    list.push(Source {
        ours: app == APP,
        name: match (app.is_empty(), name.is_empty()) {
            (_, true) => app,
            (true, _) => name,
            _ => format!("{app}: {name}"),
        },
        key,
    });
}

extern "C" fn give_frame(to: *mut c_void, bytes: *const u8, stride: usize, w: u32, h: u32) {
    if bytes.is_null() || w == 0 || h == 0 {
        return;
    }
    // SAFETY: `to` is the frame `next` handed over; Syphon's surface holds
    // `h` rows of `stride` bytes and is locked for this call.
    let (frame, bytes) = unsafe {
        (
            &mut *to.cast::<Option<Frame>>(),
            std::slice::from_raw_parts(bytes, stride * h as usize),
        )
    };
    *frame = frame::read(Layout::Bgra, bytes, stride, w, h, Yuv::new(true, true));
    if let Some(frame) = frame {
        frame.turn_over();
    }
}

extern "C" fn fill_frame(from: *mut c_void, to: *mut u8, stride: usize) {
    if to.is_null() {
        return;
    }
    // SAFETY: `from` is the frame `send` handed over; the surface was made
    // for its size and is locked for this call.
    let (frame, to) = unsafe {
        let frame = &*from.cast::<Frame>();
        let room = stride * frame.height as usize;
        (frame, std::slice::from_raw_parts_mut(to, room))
    };
    frame::write(frame, Layout::Bgra, to, stride, Yuv::new(true, true));
}

impl System for Syphon {
    type From = From;
    type To = To;

    fn new() -> Said<Syphon> {
        Ok(Syphon)
    }

    fn turn(&mut self, patience: Duration) {
        // SAFETY: called on the main thread, as everything here is.
        unsafe { oj_mac_turn(patience.as_secs_f64()) }
    }

    fn sources(&mut self) -> Vec<Source> {
        let mut list: Vec<Source> = Vec::new();
        // SAFETY: `tell_source` takes the list this points to, during the call.
        unsafe { oj_syphon_sources(tell_source, (&raw mut list).cast()) };
        list
    }

    fn take(&mut self, key: &str) -> Option<From> {
        let key = CString::new(key).ok()?;
        // SAFETY: the string lives for the call.
        NonNull::new(unsafe { oj_syphon_take(key.as_ptr()) }).map(From)
    }

    fn next(&mut self, from: &mut From) -> Next {
        let mut frame: Option<Frame> = None;
        // SAFETY: `give_frame` takes the frame this points to, during the call.
        let new = unsafe { oj_syphon_next(from.0.as_ptr(), give_frame, (&raw mut frame).cast()) };
        match (new, frame) {
            (-2, _) => Next::Unread(DEEP.into()),
            (..0, _) => Next::Gone,
            (_, Some(frame)) => Next::Frame(frame),
            _ => Next::Nothing,
        }
    }

    fn offer(&mut self, name: &str) -> Said<To> {
        let name = CString::new(name).map_err(|_| "a name holds no zero byte")?;
        // SAFETY: the string lives for the call.
        let server = NonNull::new(unsafe { oj_syphon_offer(name.as_ptr()) });
        Ok(To(server.ok_or("Syphon does not start")?))
    }

    fn send(&mut self, to: &mut To, frame: &Frame) -> Said<()> {
        // Syphon's pictures have their lowest row first.
        let mut over = frame.clone();
        over.turn_over();
        // SAFETY: `fill_frame` reads the frame this points to, during the call.
        let sent = unsafe {
            oj_syphon_send(
                to.0.as_ptr(),
                over.width,
                over.height,
                fill_frame,
                (&raw mut over).cast(),
            )
        };
        match sent {
            true => Ok(()),
            false => Err("Syphon takes no frame".into()),
        }
    }

    fn seen(&self, to: &To) -> bool {
        // SAFETY: the server lives as long as `to`.
        unsafe { oj_syphon_seen(to.0.as_ptr()) }
    }
}
