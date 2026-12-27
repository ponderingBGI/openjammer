//! A song of a hundred tracks reaches the engine in a page in seconds, and
//! one edit of it stays cheap.
//!
//! The song of the hundred-track set (`buildHundredTracks` in
//! `src/song/fixtures`) is 43,402 ops: 100 tracks, 1,600 sources of 25
//! notes each, 1,600 clips, a lane a track. In a page every request runs on
//! the audio thread. Sent one op a request, each op checked and copied the
//! whole song and worked out again everything it plays: half an hour, and
//! the sound stopped at every op. Sent as `song ops` requests of at most
//! `MOST_OPS` ops, the song is checked in the parts the ops touch, and only
//! the tracks they touch are worked out again.
//!
//! As in `scale.rs`, the bounds compare costs measured on the same machine
//! in the same run, each the least of several tries: here against checking
//! the whole song once, the work one op used to cost twice.

use oj_timeline::host::{MOST_BYTES, MOST_OPS};
use oj_web::Session;
use std::time::{Duration, Instant};

/// The ops of a song of `tracks` tracks shaped as the hundred-track set's.
fn song(tracks: usize) -> Vec<String> {
    let mut ops = vec!["node song song name=\"Hundred Tracks\" ppq=960".to_string()];
    for t in 0..tracks {
        for s in 0..16 {
            let source = format!("src-{t}-{s}");
            ops.push(format!("node {source} midi name=\"Pattern {s}\" len=7680"));
            for n in 0..25 {
                ops.push(format!(
                    "node note-{t}-{s}-{n} note of=\"{source}\" at={} len=240 key={} vel={}",
                    n * 300,
                    36 + (n * 7 + s) % 48,
                    40 + n
                ));
            }
        }
    }
    for t in 0..tracks {
        for s in 0..16 {
            ops.push(format!(
                "node clip-{t}-{s} clip track=\"track-{t}\" source=\"src-{t}-{s}\" at={} len=7680",
                s * 7680
            ));
        }
    }
    for t in 0..tracks {
        ops.push(format!(
            "node track-{t} track name=\"Track {t}\" order={t} gain=0.8"
        ));
        ops.push(format!(
            "node lane-{t} automation track=\"track-{t}\" target=\"gain\" interp=\"Linear\" points=\"0:-4 19200:-3 38400:-6\""
        ));
    }
    ops.push("node loop location type=\"loop\" at=0 end=15360 name=\"Loop\"".to_string());
    ops
}

/// The requests a page sends for `ops`: `song ops` of at most `MOST_OPS`
/// ops in `MOST_BYTES` bytes, as `songRequests` in `src/core/coreSong.ts`.
fn requests(ops: &[String]) -> Vec<String> {
    let mut requests: Vec<(String, usize)> = Vec::new();
    for op in ops {
        match requests.last_mut() {
            Some((ops, count)) if *count < MOST_OPS && ops.len() + 2 + op.len() <= MOST_BYTES => {
                ops.push_str("; ");
                ops.push_str(op);
                *count += 1;
            }
            _ => requests.push((op.clone(), 1)),
        }
    }
    (requests.into_iter())
        .map(|(ops, _)| format!("song ops {ops}"))
        .collect()
}

/// A page with no song and nothing running.
fn send(requests: &[String]) -> (Session, Duration, Duration) {
    let mut s = Session::new();
    let started = Instant::now();
    let mut longest = Duration::ZERO;
    for request in requests {
        let one = Instant::now();
        let answer = s.say(request, 1);
        longest = longest.max(one.elapsed());
        assert!(
            answer.ends_with("\nok") || answer == "ok",
            "{}",
            &answer[answer.len().saturating_sub(300)..]
        );
    }
    (s, started.elapsed(), longest)
}

/// The least time of `f` over `tries` tries.
fn least(tries: usize, mut f: impl FnMut()) -> Duration {
    (0..tries)
        .map(|_| {
            let started = Instant::now();
            f();
            started.elapsed()
        })
        .min()
        .unwrap()
}

#[test]
fn a_song_of_a_hundred_tracks_is_taken_in_seconds_and_one_edit_of_it_stays_cheap() {
    let ops = song(100);
    assert_eq!(ops.len(), 43_402);
    let text: String = ops.iter().map(|op| format!("{op}\n")).collect();
    // Machine-speed unit for one whole-song parse + validate + build pass
    // (song::check and Song::from_patch alone are each ~10x faster now).
    let check = least(3, || {
        let parsed = oj_core::Patch::parse(&text).unwrap();
        oj_timeline::song::check(&parsed).unwrap();
        let _ = oj_timeline::Song::from_patch(&parsed);
    });

    let large = requests(&ops);
    // 43,402 ops in a dozen requests, each within the bounds.
    assert!(
        large.len() <= 43_402 / MOST_OPS + 2,
        "{} requests",
        large.len()
    );
    assert!(large
        .iter()
        .all(|r| r.len() <= MOST_BYTES + "song ops ".len()));
    let (mut s, took, longest) = send(&large);
    assert_eq!(
        s.say("song", 2)
            .lines()
            .filter(|l| l.starts_with("at "))
            .count(),
        ops.len()
    );
    let small = requests(&song(10));
    let (_, took_small, _) = send(&small);

    // One edit of the large song: a note, a clip moved, a track muted.
    let mut edits = [
        "song set note-50-3-7.key 70",
        "song set clip-20-5.at 46080",
        "song set track-70.mute 1",
        "song ops set note-1-1-1.vel 90; set note-1-1-2.vel 91; set note-1-1-3.vel 92",
    ]
    .into_iter()
    .cycle();
    let edit = least(12, || {
        let answer = s.say(edits.next().unwrap(), 3);
        assert!(answer.ends_with("ok"), "{answer}");
    });

    let per_check = |d: Duration| d.as_secs_f64() / check.as_secs_f64();
    eprintln!(
        "{} ops in {} requests: {took:?} ({:.1} checks of the song), the longest {longest:?} ({:.1}); \
         one check {check:?}; one edit {edit:?} ({:.3} checks); 10 tracks {took_small:?} ({:.1} times less)",
        ops.len(),
        large.len(),
        per_check(took),
        per_check(longest),
        per_check(edit),
        took.as_secs_f64() / took_small.as_secs_f64(),
    );
    // Sent one op a request, the song cost two checks of the song as it
    // grew for each op: some forty thousand checks of the whole. In
    // requests of many ops each part of the song is checked once, and the
    // song it plays is worked out again in the end.
    assert!(
        per_check(took) < 25.0,
        "the song cost {:.1} checks",
        per_check(took)
    );
    // No request holds the engine for long: less than a few checks of the
    // whole song (the last works out all hundred tracks).
    assert!(
        per_check(longest) < 6.0,
        "a request cost {:.1} checks",
        per_check(longest)
    );
    // An edit is checked with the nodes it touches, and only the tracks it
    // touches are worked out again: a fraction of one check of the song,
    // where it was two checks, a copy and the whole song worked out again.
    assert!(
        per_check(edit) < 0.3,
        "an edit cost {:.3} checks",
        per_check(edit)
    );
    // Ten times the song costs about ten times as much, not a hundred.
    let growth = took.as_secs_f64() / took_small.as_secs_f64();
    assert!(
        growth < 30.0,
        "ten times the song cost {growth:.1} times as much"
    );
}
