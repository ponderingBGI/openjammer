//! Ableton Link, beside the `oj` engine.
//!
//! Programs on one network that speak Link share a tempo, a beat and, where
//! they want to, start and stop. This program is one of them for as long as
//! it runs, and hands what they share to the engine that started it. The
//! engine never waits for it: it works out the beat of each block itself, from
//! the last line it was given.
//!
//! It is a program of its own for two reasons. Whatever the network does
//! never holds up the sound. And Link's sources are under the GPL, which the
//! engine's exception for plugins under any licence does not reach.
//!
//! ```text
//! oj-link <bpm>                 joins, and brings this tempo when nobody is there
//!
//! clock <n>                     says a `session` line with that number
//! tempo <bpm> <at>              the tempo of everyone from `at` on
//! place <beat> <at> <bar>       beat `beat` falls at `at`, for bars of `bar` beats:
//!                               only while nobody else is there
//! play <at>, stop <at>          for those that share start and stop
//!
//! session clock=<n> now=<at> peers=<n> bpm=<x> beat=<x> playing=<0|1> since=<at>
//! ```
//!
//! It takes the first kind of line on its standard input, and gives the last
//! on its standard output: whenever something changes (`clock=0`) and when it
//! is asked. Times are in microseconds of Link's own clock, which is `now` as
//! the line is written. `beat` is the session's beat at `now`, counted so that
//! a bar of any length begins where it is a whole number of bars. `since` is
//! when `playing` last changed. The program ends when its standard input does.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

#[cfg(feature = "link")]
mod session;

fn main() -> std::process::ExitCode {
    let bpm = std::env::args().nth(1).and_then(|bpm| bpm.parse().ok());
    match run(bpm.unwrap_or(120.0)) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("oj-link: {why}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(feature = "link")]
fn run(bpm: f64) -> Result<(), String> {
    session::run(bpm)
}

#[cfg(not(feature = "link"))]
fn run(_: f64) -> Result<(), String> {
    Err("this build has no Ableton Link (its feature `link` is off)".into())
}
