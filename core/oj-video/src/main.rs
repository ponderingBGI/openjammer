//! Live video in and out, beside the `oj` engine.
//!
//! Each `video.in` and `video.out` node of a served patch has one process of
//! this program, and one more looks at what there is to receive. They speak
//! over their standard input and output, so a camera driver that hangs or
//! crashes takes only its own node's picture with it, never the sound.
//!
//! ```text
//! oj-video look                  sources <n>, then n lines, a name each: now and at every change
//! oj-video in <side> [<name>]    frame <width> <height>, then the pixels; said <words>
//! oj-video out <name>            takes the same frames on its standard input; said <words>
//! ```
//!
//! A frame is four bytes a pixel (red, green, blue, alpha), rows from the
//! top, as the engine holds a picture. `in` makes a frame whose longest side
//! is more than `side` smaller. With no name it takes the first camera. A
//! source that is not there yet, or goes away, is waited for. The program
//! ends when its standard input does, or when the system's video service is
//! gone: the engine starts it again.
//!
//! How it reaches the others: PipeWire on Linux (the feature `pipewire`),
//! its cameras and Syphon on macOS, its cameras and Spout on Windows.
#![deny(unsafe_code)]
#![warn(missing_docs)]

// Not every system hands frames over in every layout.
#[cfg(spout)]
mod foundation;
#[cfg_attr(not(all(target_os = "linux", feature = "pipewire")), allow(dead_code))]
mod frame;
#[cfg(all(target_os = "linux", feature = "pipewire"))]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg_attr(not(speaks), allow(dead_code))]
mod mode;
#[cfg(any(target_os = "macos", spout, test))]
#[cfg_attr(not(any(target_os = "macos", spout)), allow(dead_code))]
mod share;
#[cfg(spout)]
mod windows;

#[cfg(all(target_os = "linux", feature = "pipewire"))]
use linux as system;

#[cfg(any(target_os = "macos", spout))]
mod system {
    //! The programs that share pictures here.
    #[cfg(target_os = "macos")]
    use crate::mac::Mac as System;
    use crate::share;
    #[cfg(spout)]
    use crate::windows::Windows as System;

    pub fn look() -> Result<(), String> {
        share::look::<System>()
    }
    pub fn receive(side: u32, name: &str) -> Result<(), String> {
        share::receive::<System>(side, name)
    }
    pub fn send(name: &str) -> Result<(), String> {
        share::send::<System>(name)
    }
}

#[cfg(not(speaks))]
mod system {
    //! A build with nothing to speak to.
    const NOT_HERE: &str = "this build of Openjammer has no live video on this system";
    pub fn look() -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    pub fn receive(_: u32, _: &str) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    pub fn send(_: &str) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match words.as_slice() {
        ["look"] => system::look(),
        ["in", side] | ["in", side, ""] => side_of(side).and_then(|side| system::receive(side, "")),
        ["in", side, name] => side_of(side).and_then(|side| system::receive(side, name)),
        ["out", name] if !name.is_empty() => system::send(name),
        _ => {
            eprintln!("oj-video look | in <side> [<name>] | out <name>");
            std::process::exit(2);
        }
    };
    if let Err(why) = done {
        frame::say("said", &why);
        std::process::exit(1);
    }
}

fn side_of(word: &str) -> Result<u32, String> {
    match word.parse() {
        Ok(side @ 16..=frame::MOST_SIDE) => Ok(side),
        _ => Err(format!("a side is 16 to {} pixels", frame::MOST_SIDE)),
    }
}
