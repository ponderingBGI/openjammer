//! Does the whole computer stand still now and then? One thread on each core
//! reads the clock without a pause. A gap on one core is another program's
//! turn there; the same gap on every core is the computer itself (firmware,
//! or a kernel that holds all cores). It changes nothing and needs no rights.
//!
//!     rustc -O scripts/stalls.rs && ./stalls <seconds> [<least ms, 0.3>]
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

extern "C" {
    fn sched_setaffinity(pid: i32, size: usize, mask: *const u64) -> i32;
    fn sched_getaffinity(pid: i32, size: usize, mask: *mut u64) -> i32;
}

fn main() {
    let word = |n: usize| std::env::args().nth(n).and_then(|w| w.parse::<f64>().ok());
    let seconds = word(1).expect("how many seconds");
    let least = word(2).unwrap_or(0.3) / 1000.0;
    let mut may = [0u64; 16];
    let got = unsafe { sched_getaffinity(0, 128, may.as_mut_ptr()) };
    assert!(got >= 0, "the cores cannot be asked");
    let cores: Vec<usize> = (0..1024)
        .filter(|c| may[c / 64] >> (c % 64) & 1 == 1)
        .collect();
    let (began, wall) = (Instant::now(), SystemTime::now());
    let until = began + Duration::from_secs_f64(seconds);
    let watch = |core: usize| {
        std::thread::spawn(move || {
            let mut mask = [0u64; 16];
            mask[core / 64] = 1 << (core % 64);
            let set = unsafe { sched_setaffinity(0, 128, mask.as_ptr()) };
            assert_eq!(set, 0, "core {core} cannot be chosen");
            let mut gaps: Vec<(f64, f64)> = Vec::new();
            let mut last = Instant::now();
            while last < until {
                let now = Instant::now();
                if (now - last).as_secs_f64() >= least {
                    gaps.push(((last - began).as_secs_f64(), (now - began).as_secs_f64()));
                }
                last = now;
            }
            gaps
        })
    };
    let threads: Vec<_> = cores.iter().map(|core| watch(*core)).collect();
    let all: Vec<Vec<(f64, f64)>> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    let clock = |at: f64| {
        let day = (wall + Duration::from_secs_f64(at))
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
            % 86400.0;
        format!(
            "{:02}:{:02}:{:06.3} UTC",
            day as u32 / 3600,
            day as u32 / 60 % 60,
            day % 60.0
        )
    };
    // What every core missed at the same time.
    let mut common = all[0].clone();
    for gaps in &all[1..] {
        let both = |a: &(f64, f64)| {
            gaps.iter()
                .map(|b| (a.0.max(b.0), a.1.min(b.1)))
                .filter(|c| c.1 - c.0 >= least)
                .collect::<Vec<_>>()
        };
        common = common.iter().flat_map(both).collect();
    }
    println!(
        "cores={} seconds={seconds} least_ms={}",
        cores.len(),
        least * 1000.0
    );
    for (from, to) in &common {
        println!(
            "ALL CORES stood still at {} for {:.2} ms",
            clock(*from),
            (to - from) * 1000.0
        );
    }
    println!("all_cores={}", common.len());
    for (core, gaps) in cores.iter().zip(&all) {
        let longest = gaps
            .iter()
            .copied()
            .max_by(|a, b| (a.1 - a.0).total_cmp(&(b.1 - b.0)));
        let (from, to) = longest.unwrap_or_default();
        println!(
            "core {core}: gaps={} longest={:.2} ms at {}",
            gaps.len(),
            (to - from) * 1000.0,
            clock(from)
        );
    }
}
