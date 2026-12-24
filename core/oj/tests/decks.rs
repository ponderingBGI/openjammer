//! `audio.decks`, rendered: what is heard before, during and after a change,
//! to the frame.
#![allow(clippy::disallowed_methods)] // What is measured is worked out with std's maths.

use std::path::PathBuf;

const RATE: usize = 48_000;
/// Frames in a bar at 120 BPM.
const BAR: usize = 96_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-decks-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let scratch = Scratch(dir);
        // A row is asked for at up to three moments, in frames.
        scratch.kind(
            "test.ask",
            "in t1 value default=0 min=0 max=10000000\nin r1 value default=0 min=0 max=9\n\
             in t2 value default=0 min=0 max=10000000\nin r2 value default=0 min=0 max=9\n\
             in t3 value default=0 min=0 max=10000000\nin r3 value default=0 min=0 max=9\nout go event trigger\n",
            "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
             for (t, r) in [(IN_T1, IN_R1), (IN_T2, IN_R2), (IN_T3, IN_R3)] {\n        \
             let at = p.value(t) as u32;\n        \
             if p.value(r) > 0.0 && at >= s.n && at < s.n + p.frames as u32 {\n            \
             p.emit(OUT_GO, Event::trigger((at - s.n) as usize, p.value(r)));\n        }\n    }\n    \
             s.n += p.frames as u32;\n}\n",
        );
        // Noise that never repeats, another for each seed.
        scratch.kind(
            "test.noise",
            "in seed value default=1 min=0 max=1000\nout audio stream\n",
            "pub struct State { x: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    \
             if s.x == 0 { s.x = 1 + p.value(IN_SEED) as u32 * 7_919; }\n    \
             for out in p.output(OUT_AUDIO) {\n        \
             s.x = s.x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);\n        \
             *out = (s.x >> 8) as f32 / 16_777_216.0 - 0.5;\n    }\n}\n",
        );
        // A trigger as one sample of its number.
        scratch.kind(
            "test.mark",
            "in at event trigger\nout audio stream\n",
            "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    \
             p.output(OUT_AUDIO).fill(0.0);\n    \
             for e in p.events(IN_AT) { p.output(OUT_AUDIO)[e.frame as usize] = e.value(); }\n}\n",
        );
        scratch.kind(
            "test.dc",
            "in v value default=1 min=-1 max=1\nout audio stream\n",
            "pub struct State;\npub fn process(_: &mut State, p: &Ports) { p.output(OUT_AUDIO).fill(p.value(IN_V)); }\n",
        );
        scratch
    }

    fn kind(&self, id: &str, ports: &str, code: &str) {
        let dir = self.0.join("kinds").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kind.oj"), format!("kind {id}\n{ports}")).unwrap();
        std::fs::write(dir.join("kind.rs"), code).unwrap();
        std::fs::write(dir.join("README.md"), "A test kind.\n").unwrap();
    }

    /// What is heard in so many bars: its channels, and its samples.
    fn hear(&self, patch: &str, bars: f64) -> (usize, Vec<f32>) {
        let path = self.0.join("p.oj");
        std::fs::write(&path, patch).unwrap();
        let loaded = oj::load(&path, &[]).unwrap();
        let done = oj::render(
            &loaded,
            (bars * BAR as f64 / RATE as f64) as f32,
            RATE as u32,
        )
        .unwrap();
        assert!(done.faults.is_empty(), "{:?}", done.faults);
        (done.channels as usize, done.samples)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Two rows into a Decks that is asked for rows; `after` stands before the speaker.
fn set(one: &str, two: &str, decks: &str, asks: &str) -> String {
    format!(
        "node t ctl.transport bpm=120\nnode one {one}\nnode two {two}\nnode ask test.ask {asks}\n\
         node decks audio.decks {decks}\nnode out audio.out\nwire one.audio -> decks.in1\n\
         wire two.audio -> decks.in2\nwire ask.go -> decks.go\nwire decks.audio -> out.audio\n"
    )
}

fn loud(sound: &[f32]) -> f32 {
    (sound.iter().map(|x| x * x).sum::<f32>() / sound.len() as f32).sqrt()
}

/// How much of one pitch is in a sound: the height of its wave.
fn tone(sound: &[f32], hertz: f64) -> f64 {
    let (mut a, mut b) = (0.0, 0.0);
    for (n, x) in sound.iter().enumerate() {
        let turn = std::f64::consts::TAU * hertz * n as f64 / RATE as f64;
        (a, b) = (a + *x as f64 * turn.cos(), b + *x as f64 * turn.sin());
    }
    2.0 * (a * a + b * b).sqrt() / sound.len() as f64
}

#[test]
fn a_row_at_rest_is_what_came_in_and_the_change_ends_on_its_frame() {
    let scratch = Scratch::new("rest");
    // Asked for in bar 3: from bar 9 on, eight bars long.
    let (one, two) = ("test.noise seed=1", "test.noise seed=2");
    let patch = set(one, two, "bars=8", "t1=200000 r1=2");
    let (wide, out) = scratch.hear(&patch, 18.0);
    let alone = |n: &str| {
        let text =
            format!("node a test.noise seed={n}\nnode out audio.out\nwire a.audio -> out.audio\n");
        scratch.hear(&text, 18.0).1
    };
    let (first, second) = (alone("1"), alone("2"));
    assert_eq!(wide, 1);
    assert!(out[..8 * BAR] == first[..8 * BAR]);
    assert!(out[8 * BAR..8 * BAR + 4800] != first[8 * BAR..8 * BAR + 4800]);
    let done = 16 * BAR + 192;
    assert!(out[done..] == second[done..]);
    // Noise is as loud on the way as before and after it.
    let level = loud(&first);
    for bar in 8..16 {
        let now = loud(&out[bar * BAR..(bar + 1) * BAR]);
        assert!((now / level - 1.0).abs() < 0.03, "bar {bar}: {now} {level}");
    }
    let marked = patch.replace(
        "node out",
        "node mark test.mark\nwire decks.arrived -> mark.at\nnode out",
    );
    let marked = marked.replace("wire decks.audio", "wire mark.audio");
    let marks = scratch.hear(&marked, 18.0).1;
    let at: Vec<usize> = (0..marks.len()).filter(|n| marks[*n] != 0.0).collect();
    assert_eq!(
        (at.as_slice(), marks[16 * BAR]),
        ([16 * BAR].as_slice(), 2.0)
    );
}

#[test]
fn one_bass_at_a_time() {
    let scratch = Scratch::new("bass");
    // Each has a bass and a high tone of its own.
    let row = |id: &str, low: u32, high: u32| {
        format!(
            "node {id}l audio.sine freq={low} level=0.4\nnode {id}h audio.sine freq={high} level=0.4\nnode {id} audio.mix\n\
             wire {id}l.audio -> {id}.a\nwire {id}h.audio -> {id}.b\n"
        )
    };
    let patch = set("X", "Y", "bars=8", "t1=100 r1=2")
        .replace("node one X\n", &row("one", 50, 2000))
        .replace("node two Y\n", &row("two", 80, 3000));
    let (_, out) = scratch.hear(&patch, 9.0);
    let part = |bars: f64| &out[(bars * BAR as f64) as usize..][..9600];
    // Before the line half way the old bass alone, whole; from it on the new one.
    for (at, old, new) in [
        (0.5, 0.4, 0.0),
        (3.8, 0.4, 0.0),
        (4.0, 0.0, 0.4),
        (7.0, 0.0, 0.4),
    ] {
        let (a, b) = (tone(part(at), 50.0), tone(part(at), 80.0));
        assert!(
            (a - old).abs() < 0.04 && (b - new).abs() < 0.04,
            "bar {at}: {a} {b}"
        );
    }
    // The highs cross over at equal power.
    for (at, old, new) in [(2.0, 0.92, 0.38), (4.0, 0.71, 0.71), (6.0, 0.38, 0.92)] {
        let (a, b) = (tone(part(at), 2000.0) / 0.4, tone(part(at), 3000.0) / 0.4);
        assert!(
            (a - old).abs() < 0.04 && (b - new).abs() < 0.04,
            "bar {at}: {a} {b}"
        );
    }
    // Nowhere in the swap are both heard: each bass alone, against silence.
    let alone = |silent: &str| {
        let quiet = patch.replace(&format!("{silent} level=0.4"), &format!("{silent} level=0"));
        let highs = quiet
            .replace("freq=2000 level=0.4", "freq=2000 level=0")
            .replace("freq=3000 level=0.4", "freq=3000 level=0");
        scratch.hear(&highs, 4.2).1
    };
    let (old, new) = (alone("freq=80"), alone("freq=50"));
    for at in (4 * BAR - 14_000..4 * BAR + 9600).step_by(240) {
        let peak = |sound: &[f32]| {
            sound[at..at + 240]
                .iter()
                .fold(0.0f32, |m, x| m.max(x.abs()))
        };
        assert!(
            peak(&old).min(peak(&new)) < 0.02,
            "{} frames off the line: {} {}",
            at as i64 - 4 * BAR as i64,
            peak(&old),
            peak(&new)
        );
    }
    // The new one is whole on the line.
    let peak = new[4 * BAR..4 * BAR + 600]
        .iter()
        .fold(0.0f32, |m, x| m.max(x.abs()));
    assert!(peak > 0.34, "{peak}");
}

/// The largest bend of a sound: what clicks bends sharply.
fn bend(sound: &[f32]) -> f32 {
    sound
        .windows(3)
        .fold(0.0, |most, w| most.max((w[0] - 2.0 * w[1] + w[2]).abs()))
}

#[test]
fn it_turns_round_and_cuts_without_a_click() {
    let scratch = Scratch::new("turn");
    let (one, two) = (
        "audio.sine freq=440 level=0.5",
        "audio.sine freq=660 level=0.5",
    );
    let still = bend(&scratch.hear(&set(one, two, "first=2", ""), 1.0).1);
    // Back after two of eight bars: heard as at first two bars later.
    let back = scratch
        .hear(&set(one, two, "bars=8", "t1=100 r1=2 t2=192000 r2=1"), 6.0)
        .1;
    assert!(tone(&back[2 * BAR - 9600..2 * BAR], 660.0) > 0.15);
    assert!(bend(&back) < still * 1.2, "{} {still}", bend(&back));
    let only = |sound: &[f32]| (tone(sound, 440.0) - 0.5).abs() < 0.01 && tone(sound, 660.0) < 0.01;
    assert!(only(&back[4 * BAR + 200..][..9600]));
    assert!(!only(&back[4 * BAR - 14_400..][..9600]));
    // Taken back before its line, it never comes.
    let none = scratch
        .hear(
            &set(one, two, "bars=1", "t1=60000 r1=2 t2=90000 r2=1"),
            10.0,
        )
        .1;
    assert!(only(&none[9 * BAR..]));
    // Asked for again while it comes, it comes as it did.
    let asks = "t1=100 r1=2 t2=150000 r2=2";
    let twice = scratch.hear(&set(one, two, "bars=4", asks), 5.0).1;
    let once = scratch.hear(&set(one, two, "bars=4", "t1=100 r1=2"), 5.0).1;
    assert!(once.iter().zip(&twice).all(|(a, b)| (a - b).abs() < 1e-3));
    // A cut on the next bar, and after a beat that has only just begun.
    let cut = scratch
        .hear(&set(one, two, "bars=0 start=2", "t1=30000 r1=2"), 2.0)
        .1;
    assert!(only(&cut[BAR - 9600..BAR]) && tone(&cut[BAR + 200..][..9600], 660.0) > 0.49);
    assert!(tone(&cut[BAR + 200..][..9600], 440.0) < 0.01);
    assert!(bend(&cut) < still * 2.5, "{} {still}", bend(&cut));
    let late = scratch
        .hear(&set(one, two, "bars=0 start=1", "t1=30000 r1=2"), 1.0)
        .1;
    assert!(only(&late[20_400..30_000]) && tone(&late[30_200..39_800], 660.0) > 0.49);
}

#[test]
fn a_third_row_takes_over_from_where_the_change_is() {
    let scratch = Scratch::new("third");
    let patch = set(
        "audio.sine freq=2000 level=0.5",
        "audio.sine freq=3000 level=0.5",
        "bars=16",
        "t1=100 r1=2 t2=400000 r2=3",
    ) + "node three audio.sine freq=4000 level=0.5\nwire three.audio -> decks.in3\n";
    let out = scratch.hear(&patch, 25.0).1;
    let at = |bar: f64| {
        [2000.0, 3000.0, 4000.0]
            .map(|hertz| tone(&out[(bar * BAR as f64) as usize..][..9600], hertz) / 0.5)
    };
    let near = |a: [f64; 3], b: [f64; 3]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 0.03);
    assert!(near(at(4.0), [0.92, 0.38, 0.0]), "{:?}", at(4.0));
    assert!(near(at(7.9), [0.71, 0.71, 0.0]), "{:?}", at(7.9));
    assert!(near(at(16.0), [0.5, 0.5, 0.71]), "{:?}", at(16.0));
    assert!(near(at(24.1), [0.0, 0.0, 1.0]), "{:?}", at(24.1));
    assert!(bend(&out) < 0.16, "{}", bend(&out));
}

#[test]
fn a_row_held_by_hand_is_heard_without_its_lows() {
    let scratch = Scratch::new("held");
    let patch = |low: u32| {
        set(
            &format!("audio.sine freq={low} level=0.5"),
            "test.dc v=0",
            "bars=1 start=0 level1=0.5 first=1",
            "t1=100 r1=2",
        )
    };
    let (high, low) = (
        scratch.hear(&patch(2000), 3.0).1,
        scratch.hear(&patch(50), 3.0).1,
    );
    assert!((tone(&high[2 * BAR..], 2000.0) - 0.25).abs() < 0.01);
    assert!(tone(&low[2 * BAR..], 50.0) < 0.003);
    // In front it is whole.
    let front = patch(50).replace("t1=100 r1=2", "");
    assert!((tone(&scratch.hear(&front, 1.0).1, 50.0) - 0.5).abs() < 0.01);
}

#[test]
fn it_is_as_wide_as_its_widest_row_and_keeps_each_side() {
    let scratch = Scratch::new("wide");
    let patch = set(
        "test.dc v=0.5",
        "test.noise",
        "bars=1 start=0 first=2",
        "t1=48000 r1=1",
    )
    .replace(
        "wire two.audio -> decks.in2",
        "node left audio.pan pan=-1\nwire two.audio -> left.audio\nwire left.audio -> decks.in2",
    );
    let (wide, out) = scratch.hear(&patch, 3.0);
    assert_eq!(wide, 2);
    let sides = |from: usize| {
        let (pairs, _) = out[2 * from..2 * from + 9600].as_chunks::<2>();
        [0, 1].map(|side| loud(&pairs.iter().map(|pair| pair[side]).collect::<Vec<_>>()))
    };
    let [left, right] = sides(24_000);
    assert!(left > 0.2 && right < 1e-3, "{left} {right}");
    assert_eq!(sides(2 * BAR + 48_200), [0.5, 0.5]);
}

#[test]
fn it_keeps_time_with_a_tempo_that_glides_and_without_a_transport() {
    let scratch = Scratch::new("time");
    let arrives = |patch: &str| {
        let patch = patch.replace(
            "node out",
            "node mark test.mark\nwire decks.arrived -> mark.at\nnode out",
        );
        let marks = scratch
            .hear(&patch.replace("wire decks.audio", "wire mark.audio"), 12.0)
            .1;
        marks.iter().position(|x| *x != 0.0).unwrap()
    };
    let patch = set("test.dc", "test.dc", "bars=4", "t1=100 r1=2");
    // The arrival is on the transport's own bar line.
    let map = patch.replace("bpm=120", "map=\"tempo 0 120 -> 150; tempo 16 150\"");
    let bars = map.replace("wire decks.audio", "wire bars.audio").replace(
        "node out",
        "node bars test.mark\nwire t.bar -> bars.at\nnode out",
    );
    let bars = scratch.hear(&bars, 5.0).1;
    let fifth = bars.iter().position(|x| *x == 5.0).unwrap();
    assert!(
        arrives(&map).abs_diff(fifth) <= 1,
        "{} {fifth}",
        arrives(&map)
    );
    assert_eq!(arrives(&patch), 4 * BAR);
    // Alone it begins at once, at 120.
    let alone = patch.replace("node t ctl.transport bpm=120\n", "");
    assert_eq!(arrives(&alone), 100 + 4 * BAR);
    let stands = patch.replace("bpm=120", "bpm=90 autoplay=0");
    assert_eq!(arrives(&stands), 100 + 4 * BAR);
}

#[test]
fn a_cut_comes_whole_on_the_next_bar_and_the_same_sound_goes_on_unbroken() {
    let scratch = Scratch::new("cut");
    // Asked for in bar 3 of a phrase, by the trigger for a cut.
    let cut = |one: &str, two: &str| {
        let patch = set(one, two, "bars=8", "t1=230000 r1=2");
        let patch = patch.replace("ask.go -> decks.go", "ask.go -> decks.cut");
        scratch.hear(&patch, 6.0).1
    };
    let same = cut("test.dc v=0.5", "test.dc v=0.5");
    assert!(same.iter().all(|x| (x - 0.5).abs() < 1e-6));
    let other = cut("test.dc v=0.5", "test.dc v=0.25");
    let fade = RATE * 4 / 1000 + 128;
    assert!(other[..3 * BAR].iter().all(|x| *x == 0.5));
    assert!(other[3 * BAR + fade..].iter().all(|x| *x == 0.25));
}

#[test]
fn a_row_comes_with_the_next_round_of_a_loop_that_holds_no_phrase() {
    let scratch = Scratch::new("round");
    // Bars 3 to 5 go round, or 5 to 8, asked for in the loop's first bar.
    // A round may end within a block: 112 BPM.
    for (from, to, bpm) in [(8, 20, 120), (16, 32, 120), (8, 20, 112)] {
        let bar = BAR * 120 / bpm;
        let (first, ends) = (from / 4 * bar, to / 4 * bar);
        let patch = set(
            "test.dc v=0.5",
            "test.dc v=0.25",
            "bars=0 start=3",
            &format!("t1={} r1=2", first + bar / 2),
        )
        .replace(
            "bpm=120",
            &format!("bpm={bpm} loop=1 loop_from={from} loop_to={to}"),
        );
        let heard = scratch.hear(&patch, 12.0).1;
        let comes = heard.iter().position(|x| *x != 0.5).unwrap();
        assert!(
            (ends - 2..ends + 260).contains(&comes),
            "{from} to {to}: {comes}, {ends}"
        );
    }
}

#[test]
fn a_stop_of_the_transport_calls_off_a_row_that_waits() {
    let scratch = Scratch::new("stop");
    // Asked for in bar 3, and stopped in bar 4: the phrase never comes.
    let patch = set(
        "test.dc v=0.5",
        "test.dc v=0.25",
        "bars=8",
        "t1=230000 r1=2",
    ) + "node halt test.ask t1=300000 r1=1\nwire halt.go -> t.stop\n";
    let heard = scratch.hear(&patch, 12.0).1;
    assert!(heard.iter().all(|x| *x == 0.5));
}

#[test]
fn a_row_waits_for_the_first_bar_of_a_transport_that_counts_in() {
    let scratch = Scratch::new("count");
    // The transport is asked to play on frame 1000, and counts one bar.
    let first = 1000 + BAR;
    let count = |decks: &str, asks: &str, stop: usize| {
        let patch = set("test.dc v=0.5", "test.dc v=0.25", decks, asks)
            .replace("bpm=120", "bpm=120 autoplay=0 count_in=1")
            + &format!(
                "node begin test.ask t1=1000 r1=1\nwire begin.go -> t.play\n\
                 node halt test.ask t1={stop} r1=1\nwire halt.go -> t.stop\n"
            );
        scratch.hear(&patch, 6.0).1
    };
    let never = 9 * BAR;
    let comes = |sound: &[f32]| sound.iter().position(|x| *x != 0.5);
    // Right after Play and in the count, on a beat, a bar and a phrase.
    for start in 1..=3 {
        for asked in [1100, 60_000] {
            let decks = format!("bars=0 start={start}");
            let heard = count(&decks, &format!("t1={asked} r1=2"), never);
            let at = comes(&heard).unwrap();
            assert!(at.abs_diff(first) <= 1, "start={start}: {at} {first}");
            assert!(heard[first + 400..].iter().all(|x| *x == 0.25));
        }
    }
    // After the first beat it is the next bar, and without a line it is now.
    let after = count(
        "bars=0 start=2",
        &format!("t1={} r1=2", first + 40_000),
        never,
    );
    assert!(comes(&after).unwrap().abs_diff(first + BAR) <= 1);
    let now = count("bars=0 start=0", "t1=60000 r1=2", never);
    assert!(comes(&now).unwrap().abs_diff(60_000) <= 1);
    // A stop in the count calls it off.
    let off = count("bars=0 start=2", "t1=30000 r1=2", 60_000);
    assert_eq!(comes(&off), None);
}
