//! An edit of a large patch in a page costs about one compile of it.
//!
//! In a page every edit runs on the audio thread, between two blocks. A
//! song of many tracks is a patch of hundreds of nodes, made op by op (a
//! track is four nodes and seven wires, as `trackPatchLines` in
//! `src/core/coreSong.ts` makes them), so an edit that costs much more than
//! compiling the patch once stops the sound and makes building a song take
//! a time in proportion to the square of its size. Once an op compiled the
//! patch three times and the swap of the program looked nodes up in lists:
//! a hundred tracks took minutes.
//!
//! The bounds compare costs measured on the same machine in the same run,
//! each the least of several tries, so that a slow or busy machine slows
//! both sides alike.

use oj_web::{Session, BLOCK};
use std::time::{Duration, Instant};

/// The manifests of the kinds a track is made of.
fn manifests() -> Vec<String> {
    let core = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let read = |path: std::path::PathBuf| std::fs::read_to_string(path).unwrap();
    vec![
        read(core.join("kinds/audio.poly/kind.oj")),
        read(core.join("kinds/audio.pan/kind.oj")),
        read(core.join("oj/host/audio.out/kind.oj")),
        read(core.join("oj-transport/kind.oj")),
        read(core.join("oj-timeline/kind.oj")),
    ]
}

/// The ops that make track `i` heard, as the page makes them.
fn track_lines(i: usize) -> Vec<String> {
    let id = format!("t{i}");
    vec![
        format!("node {id} timeline.track"),
        format!("node {id}-voice audio.poly"),
        format!("node {id}-pan audio.pan"),
        format!("node {id}-out audio.out"),
        format!("wire transport.beat -> {id}.clock"),
        format!("wire {id}.notes -> {id}-voice.notes"),
        format!("wire {id}-voice.audio -> {id}-pan.audio"),
        format!("wire {id}-pan.audio -> {id}-out.audio"),
        format!("wire {id}.gain -> {id}-out.volume"),
        format!("wire {id}.muted -> {id}-out.mute"),
        format!("wire {id}.pan -> {id}-pan.pan"),
    ]
}

/// One block, with no kind's module: the page would call the kinds.
fn block(s: &mut Session) {
    s.run(BLOCK);
    while s.stage().todo().is_some() {}
}

/// A page that knows the kinds of a track, with `tracks` tracks loaded,
/// a peer name (so ops are stamped, as in a page), running.
fn page(tracks: usize) -> (Session, oj_core::Kinds, String) {
    let mut s = Session::new();
    let mut kinds = oj_core::Kinds::new();
    for manifest in manifests() {
        assert_eq!(s.say(&format!("kind\n{manifest}"), 0), "ok");
        let kind = oj_core::parse_kind(&manifest).unwrap();
        kinds.insert(kind.id.clone(), kind);
    }
    let mut patch = String::from("node transport ctl.transport autoplay=0\n");
    for i in 0..tracks {
        for line in track_lines(i) {
            patch.push_str(&line);
            patch.push('\n');
        }
    }
    assert!(s.say(&format!("load\n{patch}"), 1).ends_with("ok"));
    assert!(s.say("peer page", 2).ends_with("ok"));
    assert_eq!(s.say("run 48000", 3), "ok");
    block(&mut s);
    (s, kinds, patch)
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

/// The least time of one op of the next track, with the block after it, as
/// the page has them: each op of the next tracks, timed alone.
fn edit(s: &mut Session, from: usize, tracks: usize) -> Duration {
    let mut times = Vec::new();
    for i in from..from + tracks {
        for line in track_lines(i) {
            let started = Instant::now();
            let answer = s.say(&line, 4);
            block(s);
            times.push(started.elapsed());
            assert!(answer.ends_with("ok"), "{line}: {answer}");
        }
    }
    times.into_iter().min().unwrap()
}

#[test]
fn an_edit_of_a_hundred_tracks_costs_about_one_compile_and_grows_with_the_patch_not_faster() {
    const SMALL: usize = 10;
    const LARGE: usize = 100;
    let (mut small, _, _) = page(SMALL);
    let (mut large, kinds, text) = page(LARGE);
    let patch = oj_core::Patch::parse(&text).unwrap();
    let compile = least(11, || drop(oj_core::compile(&patch, &kinds).unwrap()));
    let edit_large = edit(&mut large, LARGE, 2);
    let edit_small = edit(&mut small, SMALL, 2);
    let per_compile = edit_large.as_secs_f64() / compile.as_secs_f64();
    let growth = edit_large.as_secs_f64() / edit_small.as_secs_f64();
    eprintln!(
        "{LARGE} tracks: one compile {compile:?}, an edit and its block {edit_large:?} \
         ({per_compile:.1} compiles); {SMALL} tracks: {edit_small:?} ({growth:.1} times less)"
    );
    // The check of the op compiles once, and the block after it runs that
    // program: with what else the edit does (stamping, planning the
    // program, the block) it costs three to four and a half compiles, built
    // optimised as it is for the tests. An op that compiled three times
    // would cost two more, so above six on a quiet machine.
    assert!(
        per_compile < 5.8,
        "an edit of {LARGE} tracks costs {per_compile:.1} compiles of the patch"
    );
    // Ten times the patch: linear work costs about ten times as much.
    // Work in proportion to its square would cost near a hundred.
    assert!(
        growth < 25.0,
        "an edit of {LARGE} tracks costs {growth:.1} times one of {SMALL}"
    );
}

/// The phase callgrind counts, `--toggle-collect='scale::measured'`: see
/// [`profile`].
#[inline(never)]
fn measured(s: &mut Session, which: &str, from: usize) {
    match which {
        "idle" => (0..110).for_each(|_| block(s)),
        "set" => (0..20).for_each(|i| {
            assert!(s
                .say(&format!("set t1-pan.pan {}", i as f64 / 40.0), 5)
                .ends_with("ok"));
            block(s);
        }),
        _ => (from..from + 10).for_each(|i| {
            for line in track_lines(i) {
                assert!(s.say(&line, 5).ends_with("ok"));
                block(s);
            }
        }),
    }
}

/// What an edit costs, counted rather than timed, for a machine too busy
/// to time on. With `AT` tracks loaded (150 when not said) and `WHICH`
/// one of `edit` (ten tracks more, a block after each op), `set` (twenty
/// values, a block after each) or `idle` (110 blocks):
///
/// ```sh
/// cargo test --release -p oj-web --test scale --no-run
/// WHICH=edit AT=50 valgrind --tool=callgrind --toggle-collect='scale::measured' \
///   target/release/.../scale-... profile --ignored --exact
/// ```
#[test]
#[ignore = "a measuring tool, run under callgrind"]
fn profile() {
    let at = std::env::var("AT").ok().and_then(|a| a.parse().ok());
    let at = at.unwrap_or(150);
    let (mut s, _, _) = page(at);
    measured(&mut s, &std::env::var("WHICH").unwrap_or_default(), at);
}

#[test]
fn in_place_set_and_unset_match_full_compile_and_stay_fast() {
    let core = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let read = |rel: &str| std::fs::read_to_string(core.join(rel)).unwrap();
    let mut s = Session::new();
    for manifest in [
        read("oj/host/audio.in/kind.oj"),
        read("oj/host/audio.out/kind.oj"),
        "kind ctl.const\nin v value number default=0.5 min=0 max=2\nin c value colour default=0.2,0.4,0.6,1\nout v value number\n"
            .to_string(),
    ] {
        assert_eq!(s.say(&format!("kind\n{manifest}"), 1), "ok");
    }
    let patch = "node a ctl.const v=0.75\nnode mic audio.in\nnode out audio.out volume=1\nwire mic.audio -> out.audio\n";
    assert_eq!(s.say(&format!("load\n{patch}"), 2), "ok");
    assert_eq!(s.say("run 48000", 3), "ok");
    let run_with_dc = |s: &mut Session, blocks: usize| -> f32 {
        let mut last = 0.0;
        for _ in 0..blocks {
            s.stage().input(1).fill(0.5);
            block(s);
            last = *s.stage().card().last().unwrap_or(&0.0);
        }
        last
    };
    let full = run_with_dc(&mut s, 8);
    assert!((full - 0.5).abs() < 1e-3, "initial full={full}");

    // Valid set & batched ops set take the O(1) fast path, return exact undo lines,
    // and update the running engine's audio output immediately.
    let ans = s.say("set out.volume 0.5", 4);
    assert!(
        ans.contains("undo set out.volume 1") && ans.ends_with("ok"),
        "{ans}"
    );
    let half = run_with_dc(&mut s, 8);
    assert!((half - 0.25).abs() < 1e-3, "after fast set half={half}");

    let batch = s.say("ops set out.volume 0.2; set a.c 1,0,0,1", 5);
    assert!(batch.contains("undo unset a.c"), "{batch}");
    assert!(batch.contains("undo set out.volume 0.5"), "{batch}");
    assert!(batch.ends_with("ok"), "{batch}");
    let fifth = run_with_dc(&mut s, 8);
    assert!(
        (fifth - 0.1).abs() < 1e-3,
        "after batched fast set fifth={fifth}"
    );

    // Unset restores kind default (volume=1 -> 0.5 output) cleanly.
    let unset = s.say("unset out.volume", 6);
    assert!(
        unset.contains("undo set out.volume 0.2") && unset.ends_with("ok"),
        "{unset}"
    );
    let restored = run_with_dc(&mut s, 8);
    assert!(
        (restored - 0.5).abs() < 1e-3,
        "after fast unset restored={restored}"
    );

    // Out-of-range set and double unset still refuse cleanly with exact errors.
    let bad = s.say("set out.volume 99", 7);
    assert!(
        bad.contains("outside 0..4") && bad.ends_with("refused"),
        "{bad}"
    );
    let bad_unset = s.say("unset out.volume", 8);
    assert!(bad_unset.ends_with("refused"), "{bad_unset}");

    // Patch text reflects all fast-path mutations identically.
    let text = s.say("patch", 9);
    assert!(text.contains("c=1,0,0"), "{text}");
    assert!(!text.contains("volume="), "{text}");
    assert_eq!(s.say("check", 10), "ok");

    // On a 100-track patch, unwired `set` ops (`t1-voice.level`) stay orders of magnitude
    // cheaper than recompiling and rebuilding the stage.
    let (mut large, kinds, large_text) = page(100);
    let large_patch = oj_core::Patch::parse(&large_text).unwrap();
    let compile = least(5, || drop(oj_core::compile(&large_patch, &kinds).unwrap()));
    let set_only = least(20, || {
        let out = large.say("set t1-voice.level 0.6", 20);
        assert!(out.ends_with("ok"), "{out}");
    });
    let set_and_block = least(20, || {
        let out = large.say("set t1-voice.level 0.7", 21);
        assert!(out.ends_with("ok"), "{out}");
        block(&mut large);
    });
    eprintln!(
        "100 tracks fast-set: one compile {compile:?}, set-only {set_only:?}, set+block {set_and_block:?} ({:.2}x compile)",
        set_and_block.as_secs_f64() / compile.as_secs_f64()
    );
    assert!(
        set_only < compile / 4,
        "100-track fast set ({set_only:?}) should be far faster than one full compile ({compile:?})"
    );
}
