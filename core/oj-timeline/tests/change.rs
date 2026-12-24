//! Ops applied to a song: one at a time or many in one request, the song
//! is changed as it always was, and the song the timeline plays is worked
//! out again only where the ops touched it.

use oj_core::{Op, Patch};
use oj_timeline::host::{change, change_known, parse_ops, MOST_BYTES, MOST_OPS};
use oj_timeline::song::check;
use oj_timeline::Song;

/// A song of a few tracks, sources, notes, clips and lanes.
fn small_song() -> Patch {
    let mut text = String::from("node song song name=\"S\" ppq=960\n");
    for t in 0..4 {
        text.push_str(&format!("node t{t} track name=\"T{t}\" order={t}\n"));
        text.push_str(&format!(
            "node a{t} automation track=\"t{t}\" target=\"gain\" points=\"0:0 960:-6\"\n"
        ));
    }
    for m in 0..6 {
        text.push_str(&format!("node m{m} midi name=\"M{m}\" len=3840\n"));
        for n in 0..5 {
            text.push_str(&format!(
                "node m{m}.n{n} note of=\"m{m}\" at={} len=240 key={} vel=90\n",
                n * 480,
                40 + n + m
            ));
        }
    }
    for c in 0..8 {
        text.push_str(&format!(
            "node c{c} clip track=\"t{}\" source=\"m{}\" at={} len=1920\n",
            c % 4,
            c % 6,
            (c / 4) * 960
        ));
    }
    let song = Patch::parse(&text).unwrap();
    assert_eq!(check(&song), Ok(()));
    song
}

/// Ops of the kinds a page sends, some of which fail to apply and some of
/// which make the song wrong: made from a seed, the same each run.
fn song_ops(seed: u64, count: usize) -> Vec<Op> {
    let mut state = seed.wrapping_add(17);
    let mut next = move |n: u64| {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) % n
    };
    (0..count)
        .map(|_| {
            let line = match next(16) {
                0 => format!("set m{}.n{}.at {}", next(7), next(6), next(8) * 240),
                1 => format!("set m{}.n{}.key {}", next(6), next(5), 30 + next(60)),
                2 => format!("set m{}.n{}.of \"m{}\"", next(6), next(5), next(6)),
                3 => format!(
                    "node m{}.n{} note of=\"m{}\" at={} key=50",
                    next(6),
                    5 + next(4),
                    next(6),
                    next(4) * 120
                ),
                4 => format!("del m{}.n{}", next(6), next(7)),
                5 => format!("set c{}.track \"t{}\"", next(9), next(4)),
                6 => format!("set c{}.at {}", next(8), next(6) * 480),
                7 => format!("set c{}.layer {}", next(8), next(3)),
                8 => format!("set t{}.mute {}", next(4), next(2)),
                9 => format!("set t{}.solo {}", next(4), next(2)),
                10 => format!("del c{}", next(9)),
                11 => format!(
                    "node c{} clip track=\"t{}\" source=\"m{}\" at=0",
                    8 + next(3),
                    next(4),
                    next(6)
                ),
                12 => format!("set a{}.points \"0:{} 1920:0\"", next(4), next(6)),
                // Wrong: half a tick, a key past 127, a second song node.
                13 => format!("set m{}.n{}.at 0.5", next(6), next(5)),
                14 => format!("set m{}.n{}.key 200", next(6), next(5)),
                _ => match next(3) {
                    0 => "node other song".to_string(),
                    1 => format!("del m{}", next(6)),
                    _ => "set song.ppq 480".to_string(),
                },
            };
            Op::parse(&line).unwrap().unwrap()
        })
        .collect()
}

/// How a song was changed before: copied, the ops applied, checked whole.
fn change_whole(song: &mut Patch, ops: &[Op]) -> Result<Vec<Op>, ()> {
    let was_wrong = check(song).is_err();
    let mut changed = song.clone();
    let mut undo = Vec::new();
    for op in ops {
        undo.splice(0..0, changed.apply(op).map_err(|_| ())?);
    }
    if check(&changed).is_err() && !was_wrong {
        return Err(());
    }
    *song = changed;
    Ok(undo)
}

#[test]
fn ops_taken_or_refused_as_when_the_whole_song_was_checked_and_played_alike() {
    let (mut taken, mut refused) = (0, 0);
    for seed in 0..60 {
        let mut song = small_song();
        let mut whole = song.clone();
        let mut sound = check(&song).is_ok();
        let mut playing = Song::from_patch(&song);
        let mut ops = song_ops(seed, 200).into_iter();
        // One op, then a few at once, then one, ...
        let mut size = 1;
        loop {
            let some: Vec<Op> = ops.by_ref().take(size).collect();
            if some.is_empty() {
                break;
            }
            size = if size == 1 {
                1 + (seed as usize + some.len()) % 7
            } else {
                1
            };
            let before = change_whole(&mut whole, &some);
            let after = change_known(&mut song, &some, sound);
            match (before, after) {
                (Ok(undo), Ok(changed)) => {
                    taken += 1;
                    assert_eq!(undo, changed.undo, "seed {seed}: {some:?}");
                    sound = changed.sound;
                    assert_eq!(sound, check(&song).is_ok(), "seed {seed}");
                    match changed.touched {
                        Some((was, now)) => playing.update(&song, &was, &now),
                        None => playing = Song::from_patch(&song),
                    }
                }
                (Err(()), Err(why)) => {
                    refused += 1;
                    assert!(!why.is_empty());
                    if some.len() > 1 {
                        assert!(why[0].starts_with("op "), "seed {seed}: {why:?}");
                    }
                }
                (was, now) => panic!(
                    "seed {seed}: {some:?}: taken when checked whole: {}; refused now: {:?}",
                    was.is_ok(),
                    now.err()
                ),
            }
            assert_eq!(song, whole, "seed {seed}");
            assert_eq!(playing, Song::from_patch(&song), "seed {seed}: {some:?}");
        }
    }
    assert!(
        taken > 1000 && refused > 500,
        "{taken} taken, {refused} refused"
    );
}

#[test]
fn a_refused_batch_changes_nothing_and_says_which_op() {
    let mut song = small_song();
    let start = song.clone();
    // The third op names a node that is not there.
    let ops = parse_ops("set m0.n0.key 50; set m0.n1.key 51; set nobody.key 3; set m0.n2.key 52")
        .unwrap();
    let why = change(&mut song, &ops).unwrap_err();
    assert_eq!(
        why,
        ["op 3 of 4 ('set nobody.key 3'): no node named 'nobody'"]
    );
    assert_eq!(song, start);
    // The second op makes the song wrong, the fourth mends nothing of it.
    let ops = parse_ops("set m0.n0.key 50; set m0.n1.at 0.5; set m0.n2.key 52; set m0.n3.key 53")
        .unwrap();
    let why = change(&mut song, &ops).unwrap_err();
    assert_eq!(
        why,
        ["op 2 of 4 ('set m0.n1.at 0.5') leaves the song wrong: m0.n1.at is 0.5: ticks are whole numbers"]
    );
    assert_eq!(song, start);
    // A second song node: the one the song had is elsewhere.
    let ops = parse_ops("node t9 track; node again song; set t9.gain 2").unwrap();
    let why = change(&mut song, &ops).unwrap_err();
    assert_eq!(why.len(), 1);
    assert!(
        why[0].starts_with(
            "op 2 of 3 ('node again song') leaves the song wrong: a song has one node of kind song"
        ),
        "{why:?}"
    );
    assert_eq!(song, start);
    // A wire, which a song never has: the song is checked whole, and the
    // refusal names the op too. A wire taken out again in the same batch
    // leaves the song sound, and is taken.
    let ops = parse_ops("set t1.gain 2; wire t0.out -> t1.in; set t2.gain 2").unwrap();
    let why = change(&mut song, &ops).unwrap_err();
    assert_eq!(
        why[0],
        "op 2 of 3 ('wire t0.out -> t1.in') leaves the song wrong: wire t0.out -> t1.in: nothing in a song is wired"
    );
    assert!(
        why.iter()
            .all(|p| p.starts_with("op 2 of 3 ('wire t0.out -> t1.in') leaves the song wrong: ")),
        "{why:?}"
    );
    assert_eq!(song, start);
    let ops = parse_ops("set t1.gain 2; wire t0.out -> t1.in; unwire t1.in").unwrap();
    assert!(change(&mut song, &ops).is_ok());
    assert_eq!(check(&song), Ok(()));
    song = start.clone();
    // One op says why as it always did.
    let ops = parse_ops("set m0.n1.at 0.5").unwrap();
    assert_eq!(
        change(&mut song, &ops).unwrap_err(),
        ["m0.n1.at is 0.5: ticks are whole numbers"]
    );
}

#[test]
fn the_ops_of_a_request_are_bounded_and_split_only_outside_quotes() {
    let ops = parse_ops(r#"set c0.name "a; b \"c; d\""; del c1 ;node x note at=3"#).unwrap();
    assert_eq!(ops.len(), 3);
    assert_eq!(ops[0].to_string(), r#"set c0.name "a; b \"c; d\"""#);
    assert_eq!(ops[2].to_string(), "node x note at=3");
    let many = vec!["del x"; MOST_OPS].join("; ");
    assert_eq!(parse_ops(&many).unwrap().len(), MOST_OPS);
    let why = parse_ops(&format!("{many}; del y")).unwrap_err();
    assert_eq!(why.len(), 1);
    assert!(
        why[0].contains(&format!("at most {MOST_OPS} ops")),
        "{why:?}"
    );
    let long = format!("set c0.name \"{}\"", "x".repeat(MOST_BYTES));
    let why = parse_ops(&long).unwrap_err();
    assert!(
        why[0].contains(&format!("at most {MOST_BYTES} bytes")),
        "{why:?}"
    );
    // An op that cannot be read, or none between two `;`, is said by its place.
    let why = parse_ops("del a; frob b").unwrap_err();
    assert!(
        why[0].starts_with("op 2 of 2 ('frob b'): unknown op 'frob'"),
        "{why:?}"
    );
    let why = parse_ops("del a;; del b").unwrap_err();
    assert_eq!(why, ["op 2 of 3 (''): there is no op there"]);
    // The bound is on the ops: space around them is not counted.
    let exactly = format!("del {}", "x".repeat(MOST_BYTES - 4));
    assert_eq!(parse_ops(&format!(" {exactly} ")).unwrap().len(), 1);
    assert!(parse_ops(&format!(" {exactly}x")).is_err());
    // A `#` outside quotes is refused, so that no op is taken for a
    // comment: a quote in it used to hide the `;` after it, and the ops
    // after that were lost without a word. In quotes, `#` is text.
    for text in [
        r#"node a track # "; node b track"#,
        "node a track # note; node b track",
        "node a track; node b#c track",
    ] {
        let why = parse_ops(text).unwrap_err();
        assert!(why[0].contains("takes no comment"), "{text}: {why:?}");
    }
    let why = parse_ops("node a track; node b track # \"").unwrap_err();
    assert_eq!(
        why,
        ["op 2 ('node b track #'): a request takes no comment, and a # outside quotes starts one (put a # that is text in quotes)"]
    );
    let ops = parse_ops(r##"set c0.name "a # b; c"; set c1.name "\"#\"""##).unwrap();
    assert_eq!(ops[0].to_string(), r#"set c0.name "a # b; c""#);
    assert_eq!(ops[1].to_string(), r##"set c1.name "\"#\"""##);
}

#[test]
fn a_batch_is_undone_by_its_undo_as_one_batch() {
    let mut song = small_song();
    let start = song.clone();
    let ops = parse_ops("node t9 track; node m9 midi; node m9.n0 note of=\"m9\"; node c9 clip track=\"t9\" source=\"m9\"; set m0.n0.key 77; del c3").unwrap();
    let undo = change(&mut song, &ops).unwrap();
    assert_ne!(song, start);
    // Last first: the clip deleted is made again first.
    assert_eq!(
        undo[0].to_string(),
        "node c3 clip track=\"t3\" source=\"m3\" at=0 len=1920"
    );
    change(&mut song, &undo).unwrap();
    let sorted = |p: &Patch| {
        let mut ops: Vec<String> = p.ops().iter().map(ToString::to_string).collect();
        ops.sort();
        ops
    };
    assert_eq!(sorted(&song), sorted(&start));
}

#[test]
fn a_wrong_song_takes_any_op_that_applies_and_is_known_sound_once_mended() {
    let mut song = small_song();
    song.apply(&Op::parse("set m1.n1.at 0.5").unwrap().unwrap())
        .unwrap();
    let ops = parse_ops("set m1.n2.key 300; set m2.n0.key 61").unwrap();
    let changed = change_known(&mut song, &ops, false).unwrap();
    assert!(!changed.sound && changed.touched.is_none());
    // An op that does not apply is still refused, by its place.
    let ops = parse_ops("set m1.n2.key 64; set gone.key 1").unwrap();
    assert_eq!(
        change_known(&mut song, &ops, false).err().unwrap(),
        ["op 2 of 2 ('set gone.key 1'): no node named 'gone'"]
    );
    let ops = parse_ops("set m1.n2.key 64; set m1.n1.at 480").unwrap();
    let changed = change_known(&mut song, &ops, false).unwrap();
    assert!(changed.sound);
    assert_eq!(check(&song), Ok(()));
}
