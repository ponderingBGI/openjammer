//! What a player plays, when, and how clean it is.
#![allow(clippy::disallowed_methods)]

mod rig;

use oj_player::{Grid, Head};
use oj_transport::Command;
use rig::{noise, parts, sine, Rig, RATE, SONG};

const OTHER: [u8; 32] = [2; 32];

fn grid(bpm: f64, first: f64) -> Grid {
    Grid { bpm, first }
}

/// Where in `song` the 64 frames of `heard` from `at` on are, exactly.
fn place(song: &[f32], heard: &[[f32; 2]], at: usize) -> Option<usize> {
    let song = song.as_chunks::<2>().0;
    song.windows(64).position(|run| run == &heard[at..at + 64])
}

#[test]
fn at_its_own_tempo_and_rate_every_sample_is_the_files() {
    let song = noise(RATE as usize * 3);
    for following in [false, true] {
        let mut rig = Rig::new(120.0, "start=0");
        rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
        if following {
            rig.ask(Command::Play);
        }
        rig.fire("play", 1.0);
        rig.seconds(3.1);
        // The first 4 ms fade in, and the last fade out.
        let fade = RATE as usize / 250;
        let whole = fade..RATE as usize * 3 - fade;
        assert!(rig.heard[whole.clone()] == song.as_chunks::<2>().0[whole]);
        assert!(!rig.playing());
        assert!(rig.heard[RATE as usize * 3..]
            .iter()
            .all(|f| *f == [0.0; 2]));
        assert_eq!(rig.beats, [0, 24_000, 48_000, 72_000, 96_000, 120_000]);
        assert_eq!(rig.lines, [0, 96_000]);
        // Back at its start, it plays again.
        rig.fire("press", 1.0);
        rig.run(1000);
        assert!(rig.playing());
    }
}

#[test]
fn another_rate_is_converted_without_a_trace() {
    // 1 kHz from 44.1 kHz and from 96 kHz, and with a tone the engine's rate
    // cannot hold beside it.
    for rate in [44_100, 96_000] {
        let mut song = sine(1000.0, rate, 2.0);
        if rate == 96_000 {
            let high = sine(30_000.0, rate, 2.0);
            song.iter_mut().zip(high).for_each(|(s, high)| *s += high);
        }
        let mut rig = Rig::new(120.0, "keylock=0");
        rig.song(SONG, rate, 2, &song, grid(0.0, 0.0));
        rig.fire("press", 1.0);
        rig.seconds(2.0);
        let ideal = sine(1000.0, RATE, 2.0);
        let ideal = ideal.as_chunks::<2>().0;
        let mut worst = 0.0f32;
        for at in 1000..RATE as usize * 2 - 1000 {
            worst = worst.max((rig.heard[at][0] - ideal[at][0]).abs());
        }
        let db = 20.0 * (worst / 0.5).log10();
        println!("from {rate}: {db:.1} dB");
        assert!(db < -80.0, "from {rate}: {db} dB");
    }
}

#[test]
fn read_faster_nothing_folds_back() {
    // 22.4 kHz a quarter faster would be 28 kHz, which is not there to be
    // heard: it would come back as 20 kHz.
    let song = sine(22_400.0, RATE, 2.0);
    let mut rig = Rig::new(120.0, "keylock=0 speed=1.25");
    rig.song(SONG, RATE, 2, &song, grid(0.0, 0.0));
    rig.fire("press", 1.0);
    rig.seconds(1.5);
    let most = rig.heard[1000..]
        .iter()
        .map(|f| f[0].abs())
        .fold(0.0, f32::max);
    let db = 20.0 * (most / 0.5).log10();
    println!("folded: {db:.1} dB");
    assert!(db < -80.0, "{db} dB");
}

#[test]
fn a_press_waits_for_the_line_and_a_late_one_is_in_phase() {
    let song = noise(RATE as usize * 30);
    // 120 BPM: a beat is 24,000 frames, a bar 96,000.
    let cases = [
        ("start=2", 30_000, 96_000, 0),
        ("start=2", 96_000 + 12_800, 96_000 + 12_800, 12_800),
        ("start=1", 30_080, 30_080, 6_080),
        ("start=1", 40_064, 48_000, 0),
        ("start=0", 30_080, 30_080, 6_080),
        ("start=3", 30_080, 96_000 * 8, 0),
        ("start=3", 12_800, 12_800, 12_800),
    ];
    for (inputs, press, starts, at) in cases {
        let mut rig = Rig::new(120.0, inputs);
        rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
        rig.ask(Command::Play);
        rig.run(press);
        rig.fire("press", 1.0);
        rig.run(BLOCKS);
        assert_eq!(rig.waiting(), press != starts, "{inputs} at {press}");
        rig.run(starts + 2000 - rig.frame() as usize);
        assert!(rig.playing(), "{inputs} at {press}");
        let before = &rig.heard[..starts];
        assert!(before.iter().all(|f| *f == [0.0; 2]), "{inputs} at {press}");
        let found = place(&song, &rig.heard, starts + 1000);
        assert_eq!(found, Some(at + 1000), "{inputs} at {press}");
    }
}

#[test]
fn a_song_comes_with_the_next_round_of_a_loop_that_holds_no_phrase() {
    let song = noise(RATE as usize * 60);
    // Bars 3 to 5 of 96,000 frames, asked for in bar 3.
    let ends = 96_000 * 5;
    // A round ends on a block's first frame, or within a block.
    for block in [128, 96, 110] {
        let mut rig = Rig::new(120.0, "start=3");
        rig.block = block;
        rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
        rig.round(8.0, 20.0);
        rig.ask(Command::Play);
        rig.run(96_000 * 2 + 40_000);
        rig.fire("press", 1.0);
        rig.run(ends - 1000 - rig.frame() as usize);
        assert!(rig.waiting() && !rig.playing(), "{block}");
        rig.run(4000);
        assert!(rig.playing(), "{block}");
        // It is where it would be had it begun with the round.
        let heard = place(&song, &rig.heard, ends + 1000);
        assert_eq!(heard, Some(1000), "{block}");
    }
}

const BLOCKS: usize = rig::BLOCK * 2;

#[test]
fn a_second_press_takes_a_wait_back() {
    let mut rig = Rig::new(120.0, "");
    rig.song(SONG, RATE, 2, &noise(RATE as usize * 9), grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.run(50_000);
    rig.fire("press", 1.0);
    rig.run(500);
    assert!(rig.waiting() && !rig.playing());
    rig.fire("press", 1.0);
    rig.seconds(3.0);
    assert!(!rig.waiting() && !rig.playing());
}

#[test]
fn a_stop_of_the_transport_calls_off_a_start_that_waits() {
    let mut rig = Rig::new(120.0, "");
    rig.song(SONG, RATE, 2, &noise(RATE as usize * 9), grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.run(50_000);
    rig.fire("press", 1.0);
    rig.run(500);
    assert!(rig.waiting() && !rig.playing());
    rig.ask(Command::Stop);
    rig.seconds(1.0);
    assert!(!rig.waiting() && !rig.playing());
    // With no transport that plays, a press is at once.
    rig.fire("press", 1.0);
    rig.run(BLOCKS);
    assert!(rig.playing());
}

#[test]
fn a_start_waits_for_the_first_beat_of_a_transport_that_counts_in() {
    let begins = |press: usize| {
        let mut rig = Rig::new(120.0, "");
        rig.song(SONG, RATE, 2, &noise(RATE as usize * 9), grid(120.0, 0.0));
        rig.count_in(1.0);
        rig.ask(Command::Play);
        rig.run(press);
        rig.fire("press", 1.0);
        rig.run(BLOCKS);
        assert_eq!(rig.playing(), press > 96_000, "pressed at {press}");
        rig.seconds(4.0);
        rig.lines[0]
    };
    // Right after Play, in the count, and a little after the first beat: its
    // first bar is the transport's, or it comes in on the one it is in.
    assert_eq!([begins(BLOCKS), begins(60_000)], [96_000, 96_000]);
    assert_eq!(begins(100_000), 192_000);

    // Stopped in the count, the song is not for later.
    let mut rig = Rig::new(120.0, "");
    rig.song(SONG, RATE, 2, &noise(RATE as usize * 9), grid(120.0, 0.0));
    rig.count_in(1.0);
    rig.ask(Command::Play);
    rig.run(500);
    rig.fire("press", 1.0);
    rig.run(BLOCKS);
    assert!(rig.waiting() && !rig.playing());
    rig.ask(Command::Stop);
    rig.seconds(3.0);
    assert!(!rig.waiting() && !rig.playing());

    // One that keeps its own time does not wait.
    rig.set("follow", 0.0);
    rig.ask(Command::Play);
    rig.run(BLOCKS);
    rig.fire("press", 1.0);
    rig.run(BLOCKS);
    assert!(rig.playing());
}

#[test]
fn the_first_downbeat_falls_on_the_bar() {
    // The song's first downbeat is 0.3 s in, and it is at 100 BPM.
    let mut song = vec![0.0; RATE as usize * 60];
    let beat = 0.6 * RATE as f64;
    for n in 0..45 {
        let at = (0.3 * RATE as f64 + n as f64 * beat).round() as usize;
        song[at * 2] = 0.9;
        song[at * 2 + 1] = 0.9;
    }
    let mut rig = Rig::new(120.0, "keylock=0");
    rig.song(SONG, RATE, 2, &song, grid(100.0, 0.3));
    rig.ask(Command::Play);
    rig.run(50_000);
    rig.fire("press", 1.0);
    rig.seconds(12.0);
    let peaks: Vec<usize> = (1..rig.heard.len() - 1)
        .filter(|at| {
            let [a, b, c] = [at - 1, *at, at + 1].map(|at| rig.heard[at][0]);
            b > 0.3 && b >= a && b > c
        })
        .collect();
    assert!(peaks.len() > 15);
    for (n, at) in peaks.iter().enumerate() {
        let ideal = 96_000 + n * 24_000;
        assert!(at.abs_diff(ideal) <= 1, "beat {n} at {at}, not {ideal}");
    }
    assert_eq!(rig.lines[..2], [96_000, 192_000]);
}

#[test]
fn it_follows_for_ten_minutes_without_drifting() {
    // At 123.45 BPM, following 126.3, which no 32 bits hold exactly.
    let mut rig = Rig::new(126.3, "keylock=0");
    let frames = RATE as usize * 60 * 11;
    // One frame a beat stands out.
    let long = 60.0 * RATE as f64 / 123.45;
    let mut song = vec![0.0f32; frames];
    let beats = (frames as f64 / long) as usize;
    for n in 0..beats {
        // A smooth bump, which is found to a part of a frame.
        let at = n as f64 * long;
        let from = (at as usize).saturating_sub(12);
        for (frame, s) in song.iter_mut().enumerate().skip(from).take(25) {
            let x = (frame as f64 - at) / 4.0;
            *s = (-x * x).exp() as f32 * 0.8;
        }
    }
    rig.song(SONG, RATE, 1, &song, grid(123.45, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.seconds(600.0);
    let mut worst = 0.0f64;
    let beat = 60.0 * RATE as f64 / 126.3;
    for n in 1..1255 {
        let ideal = n as f64 * beat;
        let near = ideal as usize - 60..ideal as usize + 60;
        let (mut sum, mut mass) = (0.0, 0.0);
        for at in near {
            sum += at as f64 * rig.heard[at][0] as f64;
            mass += rig.heard[at][0] as f64;
        }
        assert!(mass > 1.0, "beat {n} is missing");
        worst = worst.max((sum / mass - ideal).abs());
    }
    println!("furthest from its beat in ten minutes: {worst:.2} frames");
    assert!(worst < 2.0, "{worst} frames");
}

#[test]
fn it_stays_on_the_beat_through_a_tempo_change_a_seek_and_a_stop() {
    let song = noise(RATE as usize * 60);
    let mut rig = Rig::new(120.0, "keylock=0");
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.seconds(2.0);
    rig.tempo(132.0);
    rig.seconds(3.0);
    // Its beats and the transport's are the same: at 132 a beat is 21,818.2.
    let last = rig.beats[rig.beats.len() - 1];
    let ideal = |n: f64| 96_000.0 + n * 60.0 * 48_000.0 / 132.0;
    let n = ((last as f64 - 96_000.0) / 21_818.18).round();
    assert!((last as f64 - ideal(n)).abs() < 3.0, "{last}");
    // The transport jumps to a place off the beat: the song joins its beat.
    rig.ask(Command::Seek(8.25));
    let from = rig.frame();
    rig.seconds(1.0);
    let next = rig.beats.iter().find(|b| **b > from + 10_000).unwrap();
    let due = from as f64 + 0.75 * 21_818.18;
    assert!((*next as f64 - due).abs() < 300.0, "{next}, not {due}");
    // It stops: the song goes on as it was.
    rig.ask(Command::Stop);
    rig.seconds(1.0);
    assert!(rig.playing());
    assert!((rig.value(5) - 132.0).abs() < 0.1, "{}", rig.value(5));
    // It plays again from its start: they meet again.
    let from = rig.frame();
    rig.ask(Command::Play);
    rig.seconds(2.0);
    let next = rig.beats.iter().find(|b| **b > from + 1_000).unwrap();
    assert!(
        (*next as f64 - from as f64 - 21_818.18).abs() < 300.0,
        "{next} {from}"
    );
}

#[test]
fn half_and_double_tempo_are_followed_as_such() {
    let mut rig = Rig::new(170.0, "keylock=0 start=1");
    rig.song(SONG, RATE, 2, &noise(RATE as usize * 20), grid(86.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.seconds(4.0);
    assert!((rig.value(5) - 85.0).abs() < 0.01, "{}", rig.value(5));
}

#[test]
fn a_loop_goes_round_on_its_beats_and_then_on_from_there() {
    let song = noise(RATE as usize * 60);
    let mut rig = Rig::new(120.0, "");
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.run(60_000);
    // On beat 2 (48,000): beats 2 to 6 again and again.
    rig.set("loop", 4.0);
    rig.run(300_000);
    for at in [60_000, 143_000, 150_000, 239_000, 250_000, 350_000] {
        let ideal = 48_000 + (at - 48_000) % 96_000;
        assert_eq!(place(&song, &rig.heard, at), Some(ideal), "at {at}");
    }
    rig.set("loop", 0.0);
    let from = rig.frame() as usize;
    rig.run(200_000);
    let was = 48_000 + (from - 48_000) % 96_000;
    assert_eq!(
        place(&song, &rig.heard, from + 150_000),
        Some(was + 150_000)
    );
}

#[test]
fn a_loop_file_repeats_without_a_seam() {
    // Two seconds at 120 BPM: four beats.
    let song = noise(96_000);
    let mut rig = Rig::new(120.0, "repeat=1");
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.run(400_000);
    let song = song.as_chunks::<2>().0;
    for at in 192..400_000 {
        assert_eq!(rig.heard[at], song[at % 96_000], "frame {at}");
    }
    assert_eq!(rig.lines, [0, 96_000, 192_000, 288_000, 384_000]);
}

#[test]
fn starts_stops_seeks_and_changes_do_not_click() {
    // A low sine: the steepest step in it is 0.0033.
    let song = sine(50.0, RATE, 30.0);
    let mut rig = Rig::new(120.0, "start=0 repeat=1");
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    let other: Vec<f32> = sine(50.0, RATE, 20.0).iter().map(|s| -s).collect();
    rig.song(OTHER, RATE, 2, &other, grid(120.0, 0.0));
    rig.fire("press", 1.0);
    rig.run(5_000);
    rig.fire("seek", 3.333);
    rig.run(5_000);
    assert!((rig.position() - 3.333 - 5_000.0 / 48_000.0).abs() < 0.001);
    rig.set("loop", 0.25);
    rig.run(30_000);
    rig.set("loop", 0.0);
    rig.fire("seek", 29.9);
    rig.run(10_000);
    rig.set("level", 0.3);
    rig.run(3_000);
    rig.set("level", 1.0);
    rig.name(Some(OTHER));
    rig.run(5_000);
    rig.fire("press", 1.0);
    rig.run(30);
    rig.fire("press", 1.0);
    rig.run(3_000);
    rig.name(None);
    rig.run(3_000);
    assert!(!rig.playing());
    assert!(rig.steepest(0) < 0.02, "{}", rig.steepest(0));
    assert_eq!(rig.heard.last(), Some(&[0.0; 2]));
}

#[test]
fn it_starts_before_it_is_read_and_waits_for_its_beats_to_follow() {
    let song = noise(RATE as usize * 20);
    let head = Head {
        rate: RATE,
        channels: 2,
        frames: RATE as u64 * 20,
    };
    for following in [false, true] {
        let mut rig = Rig::new(120.0, "start=1");
        rig.run(128);
        assert_eq!(rig.players().wanted(), [SONG].into());
        rig.players().begin(SONG, head);
        assert!(rig.players().wanted().is_empty());
        if following {
            rig.ask(Command::Play);
        }
        rig.fire("press", 1.0);
        rig.run(1_024);
        assert!(rig.waiting() && !rig.playing());
        let mut parts = parts(&song, 2);
        rig.players().part(&SONG, parts.next().unwrap());
        rig.run(1_024);
        assert_eq!(rig.playing(), !following);
        for part in parts {
            rig.players().part(&SONG, part);
            rig.run(128);
        }
        rig.players().end(&SONG, grid(120.0, 0.0), Vec::new());
        rig.run(48_000);
        assert!(rig.playing() && !rig.waiting());
        assert_eq!(rig.value(4), 20.0);
    }
}

#[test]
fn a_song_that_cannot_be_played_is_asked_for_once() {
    let mut rig = Rig::new(120.0, "");
    rig.run(128);
    rig.fire("press", 1.0);
    rig.run(128);
    assert!(rig.waiting() && rig.players().news());
    assert_eq!(rig.players().fail(SONG), ["p"]);
    rig.fire("press", 1.0);
    rig.run(128);
    assert!(!rig.waiting() && rig.players().wanted().is_empty());
    // Put again, it is tried again.
    rig.name(None);
    rig.run(128);
    assert!(rig.players().forget().is_empty());
    rig.name(Some(SONG));
    rig.run(128);
    assert_eq!(rig.players().wanted(), [SONG].into());
}

#[test]
fn a_new_song_starts_on_the_line_and_the_old_plays_until_then() {
    let (one, two) = (noise(RATE as usize * 20), sine(300.0, RATE, 20.0));
    let mut rig = Rig::new(120.0, "");
    rig.song(SONG, RATE, 2, &one, grid(120.0, 0.0));
    rig.song(OTHER, RATE, 2, &two, grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("press", 1.0);
    rig.run(130_000);
    rig.name(Some(OTHER));
    rig.run(90_000);
    assert_eq!(place(&one, &rig.heard, 191_000), Some(191_000));
    let two = two.as_chunks::<2>().0;
    assert_eq!(rig.heard[193_000..200_000], two[1_000..8_000]);
    let gone = rig.players().forget();
    assert_eq!(gone.len(), 1, "the old song is let go of");
}

#[test]
fn after_a_crash_it_plays_on_where_it_would_be() {
    let song = noise(RATE as usize * 20);
    // The song comes this long after it is told to play on.
    let late = 24_000;
    let resumed = |inputs: &str, from: f32, transport: Option<f64>| {
        let mut rig = Rig::new(120.0, inputs);
        if let Some(beat) = transport {
            rig.ask(Command::Seek(beat));
            rig.ask(Command::Play);
        }
        rig.fire("resume", from);
        rig.run(late);
        assert!(rig.waiting() && !rig.playing());
        assert!((rig.value(8) - from - 0.5).abs() < 0.01, "{}", rig.value(8));
        rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
        rig
    };
    // On its own, half a second on.
    let mut rig = resumed("", 3.0, None);
    rig.run(48_000);
    assert!(rig.playing() && !rig.waiting());
    assert!((rig.position() - 4.5).abs() < 0.001, "{}", rig.position());
    assert_eq!(rig.value(8), rig.position());
    // With the transport it is on its beats, though the place it was told
    // is a little off: 1.2 beats and a bit into the song at beat 9.2.
    let mut rig = resumed("", 0.62, Some(9.2));
    rig.run(48_000);
    let beats = 9.2 + rig.frame() as f64 / 24_000.0;
    let apart = beats - rig.position() as f64 * 2.0;
    assert!((apart - 8.0).abs() < 0.001, "{apart}");
    // One that has ended meanwhile stays silent; a loop has gone round.
    let mut rig = resumed("", 19.8, None);
    rig.run(4_800);
    assert!(!rig.playing() && !rig.waiting());
    assert_eq!(rig.value(8), -1.0);
    let mut rig = resumed("repeat=1", 39.8, None);
    rig.run(4_800);
    assert!((rig.position() - 0.4).abs() < 0.001, "{}", rig.position());
    // Whoever presses it meanwhile stops it.
    let mut rig = Rig::new(120.0, "");
    rig.fire("resume", 3.0);
    rig.run(1_024);
    rig.fire("press", 1.0);
    rig.run(1_024);
    assert!(!rig.waiting());
    // And a song that never comes is given up.
    rig.fire("resume", 3.0);
    rig.seconds(29.0);
    assert!(rig.waiting());
    rig.seconds(2.0);
    assert!(!rig.waiting());
}

#[test]
fn after_a_crash_a_song_at_another_tempo_is_where_it_would_be() {
    let song = noise(RATE as usize * 20);
    // 100 BPM with a transport at 128: three seconds are 6.4 of its beats,
    // and as many of the song's. It was on beat 5 at the transport's 21.
    let mut rig = Rig::new(128.0, "");
    rig.ask(Command::Seek(21.0 + 6.4));
    rig.ask(Command::Play);
    rig.resume(5.0 * 0.6, 3.0);
    rig.run(9_600);
    let head = Head {
        rate: RATE,
        channels: 2,
        frames: RATE as u64 * 20,
    };
    rig.players().begin(SONG, head);
    for part in parts(&song, 2) {
        rig.players().part(&SONG, part);
    }
    // Its beats are not known yet: it would be heard at the wrong tempo.
    rig.run(4_800);
    assert!(rig.waiting() && !rig.playing());
    rig.players().end(&SONG, grid(100.0, 0.0), Vec::new());
    rig.run(48_000);
    let beats = 21.0 + 6.4 + rig.frame() as f64 * 128.0 / 60.0 / RATE as f64;
    let apart = beats - rig.position() as f64 / 0.6;
    assert!((apart - 16.0).abs() < 0.001, "{apart}");
    // Alone and faster, by its speed.
    let mut rig = Rig::new(120.0, "speed=1.5");
    rig.resume(3.0, 2.0);
    rig.run(24_000);
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.run(24_000);
    let want = 3.0 + 1.5 * 3.0;
    assert!((rig.position() - want).abs() < 0.001, "{}", rig.position());
    // Put elsewhere meanwhile, it goes on from there.
    let mut rig = Rig::new(120.0, "");
    rig.resume(3.0, 2.0);
    rig.run(1_024);
    rig.fire("seek", 11.0);
    rig.run(1_024);
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.run(1_024);
    assert!(rig.playing());
    assert!((rig.position() - 11.0).abs() < 0.1, "{}", rig.position());
}

#[test]
fn listened_to_it_is_in_time_and_the_room_hears_nothing_of_it() {
    let song = noise(RATE as usize * 20);
    let mut rig = Rig::new(120.0, "start=3 cue=2");
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.ask(Command::Play);
    // Asked for off the beat, it is on it at once: half a beat in is no bar.
    rig.run(RATE as usize + 3000);
    rig.fire("listen", 1.0);
    rig.seconds(2.0);
    assert!(rig.listening() && !rig.playing() && !rig.waiting());
    assert!(rig.heard.iter().all(|frame| *frame == [0.0; 2]));
    // Two seconds into the song on the second of the transport, sample for sample.
    let at = RATE as usize + 6000;
    assert_eq!(place(&song, &rig.ears, at), Some(at + RATE as usize));
    // The room's stands at its cue still.
    assert_eq!(rig.position(), 2.0);
    assert!(rig.beats.is_empty());

    // Moved by a hand it is heard from there, on the beat: by its cue, by
    // that taken away again, and by a seek.
    for (port, seconds, stands) in [("cue", 15.0, 15), ("cue", -1.0, 0), ("seek", 10.0, 10)] {
        match port {
            "cue" => rig.set(port, seconds),
            _ => rig.fire(port, seconds),
        }
        rig.seconds(1.0);
        let at = rig.ears.len() - 1000;
        let on = place(&song, &rig.ears, at).unwrap();
        let from = RATE as usize * stands;
        assert!(on.abs_diff(at).is_multiple_of(RATE as usize / 2));
        assert!((from..from + RATE as usize * 3 / 2).contains(&on), "{on}");
        assert_eq!(rig.position(), stands as f32);
    }

    // Once more, and it is silent, and so it is by a stop.
    for port in ["listen", "stop"] {
        assert!(rig.listening());
        rig.fire(port, 1.0);
        rig.seconds(0.1);
        assert!(!rig.listening());
        assert_eq!(rig.ears.last(), Some(&[0.0; 2]));
        rig.fire("listen", 1.0);
        rig.seconds(0.1);
    }
}

#[test]
fn what_the_room_gets_is_the_same_whether_somebody_listened_before_or_not() {
    let song = noise(RATE as usize * 30);
    let play = |listened: bool| {
        let mut rig = Rig::new(120.0, "start=2 level=0.5 cue=1");
        rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
        rig.tempo(126.0);
        rig.ask(Command::Play);
        rig.seconds(1.3);
        if listened {
            rig.fire("listen", 1.0);
        }
        rig.seconds(3.3);
        assert_eq!(rig.listening(), listened);
        rig.fire("play", 1.0);
        rig.seconds(4.0);
        assert!(rig.playing());
        // It has come in: the headphones have let go of it.
        assert!(!rig.listening());
        assert_eq!(rig.ears.last(), Some(&[0.0; 2]));
        (rig.heard, rig.beats)
    };
    assert!(play(true) == play(false));
}

#[test]
fn a_song_that_takes_over_in_the_room_leaves_the_headphones_and_nobody_at_them_hears_none() {
    let (first, next) = (noise(RATE as usize * 20), sine(500.0, RATE, 20.0));
    let mut rig = Rig::new(120.0, "start=3");
    rig.song(SONG, RATE, 2, &first, grid(120.0, 0.0));
    rig.song(OTHER, RATE, 2, &next, grid(120.0, 0.0));
    rig.ask(Command::Play);
    rig.fire("play", 1.0);
    rig.seconds(3.0);
    // The next one waits for its phrase, and is listened to meanwhile.
    rig.name(Some(OTHER));
    rig.fire("listen", 1.0);
    rig.seconds(3.0);
    assert!(rig.playing() && rig.waiting() && rig.listening());
    rig.seconds(11.0);
    assert!(rig.playing() && !rig.waiting() && !rig.listening());

    let mut rig = Rig::with(120.0, "", false);
    rig.song(SONG, RATE, 2, &first, grid(120.0, 0.0));
    rig.fire("listen", 1.0);
    rig.seconds(1.0);
    assert!(!rig.listening());
}

#[test]
fn moved_while_it_is_still_read_it_is_listened_to_from_there() {
    let song = noise(RATE as usize * 20);
    let mut rig = Rig::new(120.0, "");
    rig.name(Some(SONG));
    rig.fire("listen", 1.0);
    rig.seconds(0.1);
    rig.fire("seek", 10.0);
    rig.seconds(0.1);
    rig.song(SONG, RATE, 2, &song, grid(120.0, 0.0));
    rig.seconds(1.0);
    let at = rig.ears.len() - 1000;
    assert!(place(&song, &rig.ears, at).unwrap() > RATE as usize * 10);
}
