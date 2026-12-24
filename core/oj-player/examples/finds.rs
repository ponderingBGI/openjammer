//! What is found in the songs of a folder: for whoever changes the finder.
//!
//! `cargo run --release -p oj-player --example finds -- <folder or files>`
//! prints for each file its tempo, its first downbeat in seconds, how sure
//! that is, how loud it is and its highest sample in dB, how long the song is and the milliseconds it took to look at it,
//! its decoding aside.
#![allow(clippy::disallowed_methods)]

use oj_player::{Finder, PART};
use std::path::PathBuf;
use std::time::Instant;

fn main() {
    let mut files = Vec::new();
    for path in std::env::args_os().skip(1).map(PathBuf::from) {
        match std::fs::read_dir(&path) {
            Ok(folder) => files.extend(folder.flatten().map(|file| file.path())),
            Err(_) => files.push(path),
        }
    }
    files.sort();
    println!("bpm\tfirst\tsure\tLUFS\tpeak\tseconds\tms\tfile");
    for file in files {
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        let read = std::fs::read(&file).map_err(|error| error.to_string());
        let sound = match read.and_then(|bytes| oj_sound::decode(&bytes, 2)) {
            Ok(sound) => sound,
            Err(why) => {
                println!("-\t-\t-\t-\t-\t-\t-\t{name}: {why}");
                continue;
            }
        };
        let begun = Instant::now();
        let mut finder = Finder::new(sound.rate, sound.channels);
        for part in sound.samples.chunks(PART * sound.channels) {
            finder.push(part);
        }
        let found = finder.finish();
        println!(
            "{:.3}\t{:.3}\t{:.2}\t{:.1}\t{:.1}\t{:.1}\t{}\t{name}",
            found.grid.bpm,
            found.grid.first,
            found.sure,
            found.loud,
            20.0 * found.peak.log10(),
            found.frames as f64 / found.rate as f64,
            begun.elapsed().as_millis(),
        );
    }
}
