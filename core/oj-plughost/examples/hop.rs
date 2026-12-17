//! Measure the hop to the plugin host: how long one block takes to go to a
//! plugin and back, and the processor time it costs on each side.
//!
//! ```text
//! cargo build --release -p oj-plughost -p oj-plugtest
//! cargo build --release -p oj-plughost --example hop
//! cp target/release/liboj_plugtest.so /tmp/test.clap
//! target/release/examples/hop target/release/oj-plughost \
//!     /tmp/test.clap org.openjammer.test.gain 20000
//! ```
//!
//! It plays the engine's part alone: blocks of 64 frames of stereo at 48 kHz,
//! one after another with no pause, as an engine that is filling its ring
//! does. The plugin must have stereo in and out, and its file must end in
//! `.clap`, as a CLAP host looks only at those. Processor time is read from
//! `/proc`, so it is measured on Linux only.

use oj_wire::{Region, Shape};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Processor time a process has used, in seconds: user and system, from
/// `/proc/<pid>/stat`, counted in ticks of 1/100 s.
fn cpu(pid: &str) -> f64 {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
    let after = text.rsplit(')').next().unwrap_or("");
    let fields: Vec<&str> = after.split_whitespace().collect();
    let ticks = |i: usize| {
        fields
            .get(i)
            .and_then(|f| f.parse::<f64>().ok())
            .unwrap_or(0.0)
    };
    (ticks(11) + ticks(12)) / 100.0
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, host, file, id, blocks] = args.as_slice() else {
        eprintln!("usage: hop <oj-plughost> <plugin file> <plugin id> <blocks>");
        std::process::exit(2);
    };
    let blocks: usize = blocks.parse().expect("a number of blocks");
    let mut child = Command::new(host)
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the host starts");
    let mut stdin = child.stdin.take().expect("piped");
    let mut stdout = BufReader::new(child.stdout.take().expect("piped"));
    let path = std::env::temp_dir().join(format!("oj-hop-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let shape = Shape {
        ins: 2,
        outs: 2,
        max_block: 64,
    };
    let region = Region::create(&path, shape).expect("a region");
    writeln!(
        stdin,
        "open\t1\t48000\t64\t{}\t{id}\t{file}",
        path.display()
    )
    .unwrap();
    let mut answer = String::new();
    stdout.read_line(&mut answer).unwrap();
    let _ = std::fs::remove_file(&path);
    assert!(answer.starts_with("opened"), "{answer}");
    let input: Vec<f32> = (0..64).map(|i| (i as f32 / 64.0) - 0.5).collect();
    let mut output = vec![0.0f32; 64];
    let mut took = Vec::with_capacity(blocks);
    let pid = child.id().to_string();
    let (host_before, me_before) = (cpu(&pid), cpu("self"));
    let began = Instant::now();
    for seq in 1..=blocks as u32 {
        let start = Instant::now();
        region.set_block(64, &[]);
        region.write_in(0, &input);
        region.write_in(1, &input);
        region.post(seq);
        assert!(
            region.wait_done(seq, start + Duration::from_secs(1)),
            "block {seq} was late"
        );
        region.read_out(0, &mut output);
        region.read_out(1, &mut output);
        took.push(start.elapsed());
    }
    let wall = began.elapsed();
    let (host_cpu, me_cpu) = (cpu(&pid) - host_before, cpu("self") - me_before);
    took.sort();
    let at = |q: f64| took[((took.len() - 1) as f64 * q) as usize].as_secs_f64() * 1e6;
    let block = 64.0 / 48_000.0 * 1e6;
    println!("{blocks} blocks of 64 frames, stereo, through {id}");
    println!(
        "round trip: median {:.1} us, 99% {:.1} us, 99.9% {:.1} us, longest {:.1} us (a block lasts {block:.0} us)",
        at(0.5),
        at(0.99),
        at(0.999),
        at(1.0)
    );
    println!(
        "processor time per block: engine side {:.1} us, host side {:.1} us ({:.1}% and {:.1}% of a block); wall {:.1} us per block",
        me_cpu / blocks as f64 * 1e6,
        host_cpu / blocks as f64 * 1e6,
        me_cpu / blocks as f64 * 1e6 / block * 100.0,
        host_cpu / blocks as f64 * 1e6 / block * 100.0,
        wall.as_secs_f64() / blocks as f64 * 1e6,
    );
    drop(stdin);
    let _ = child.wait();
}
