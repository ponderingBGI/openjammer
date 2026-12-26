//! The shipped effect and maths kinds, measured on what `oj render` writes.

use std::path::PathBuf;
use std::process::Command;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-kinds-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Sources a test needs and no shipped kind gives.
        for (id, manifest, source) in SOURCES {
            for (file, text) in [
                ("kind.oj", manifest),
                ("kind.rs", source),
                ("README.md", "A test kind.\n"),
            ] {
                let path = dir.join("kinds").join(id).join(file);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text).unwrap();
            }
        }
        Scratch(dir)
    }

    /// Render `patch` for `seconds` and return the samples, one channel or
    /// two side by side.
    fn render(&self, patch: &str, seconds: &str) -> Vec<f32> {
        let file = self.0.join("patch.oj");
        std::fs::write(&file, patch).unwrap();
        let wav = self.0.join("out.wav");
        let ran = oj(&[
            "render",
            &file.display().to_string(),
            "--seconds",
            seconds,
            "--out",
            &wav.display().to_string(),
        ]);
        assert!(ran.0, "{}", ran.1);
        let bytes = std::fs::read(&wav).unwrap();
        bytes[44..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect()
    }

    /// Render `patch` and return the numbers its probe `look` read in its
    /// last reading.
    fn probe(&self, patch: &str) -> [f32; 4] {
        self.probe_after(patch, "0.1")
    }

    /// The same, after so many seconds.
    fn probe_after(&self, patch: &str, seconds: &str) -> [f32; 4] {
        let file = self.0.join("patch.oj");
        std::fs::write(&file, patch).unwrap();
        let csv = self.0.join("values.csv");
        let ran = oj(&[
            "render",
            &file.display().to_string(),
            "--seconds",
            seconds,
            "--values",
            &csv.display().to_string(),
        ]);
        assert!(ran.0, "{}", ran.1);
        let text = std::fs::read_to_string(&csv).unwrap();
        let last: Vec<f32> = text
            .lines()
            .last()
            .unwrap()
            .split(',')
            .skip(2)
            .map(|v| v.parse().unwrap())
            .collect();
        [last[0], last[1], last[2], last[3]]
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn oj(args: &[&str]) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_oj"))
        .args(args)
        .env("OJ_STORE", "")
        .output()
        .expect("oj runs");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

const SOURCES: [(&str, &str, &str); 10] = [
    // Which sample it is: every one another number.
    (
        "test.count",
        "kind test.count\nout audio stream\n",
        "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    for out in p.output(OUT_AUDIO).iter_mut() {\n        *out = s.n as f32 / 1048576.0;\n        s.n += 1;\n    }\n}\n",
    ),
    // One sample of 1 at the very start, then silence.
    (
        "test.click",
        "kind test.click\nout audio stream\n",
        "pub struct State { done: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    let out = p.output(OUT_AUDIO);\n    out.fill(0.0);\n    if s.done == 0 && p.frames > 0 { out[0] = 1.0; s.done = 1; }\n}\n",
    ),
    // Every value a stream can carry that an effect must survive.
    (
        "test.wild",
        "kind test.wild\nout audio stream\n",
        "pub struct State { n: u32 }\nconst WILD: [f32; 10] = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX, -f32::MAX, 1.0e-40, -1.0e-40, 1.0e30, -1.0e30, 0.0];\npub fn process(s: &mut State, p: &Ports) {\n    for out in p.output(OUT_AUDIO).iter_mut() {\n        *out = WILD[(s.n / 7) as usize % 10];\n        s.n += 1;\n    }\n}\n",
    ),
    // A hit eight times a second, all noise, as bright as a cymbal.
    (
        "test.cymbal",
        "kind test.cymbal\nout audio stream\n",
        "pub struct State { n: u32, seed: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    for out in p.output(OUT_AUDIO).iter_mut() {\n        s.seed = s.seed.wrapping_mul(1664525).wrapping_add(1013904223);\n        let left = 1.0 - (s.n % 6000) as f32 / 6000.0;\n        *out = (s.seed >> 8) as f32 / 8388608.0 * left * left - left * left;\n        s.n += 1;\n    }\n}\n",
    ),
    // An effect that does nothing but come 50 ms late.
    (
        "test.late",
        "kind test.late\nlatency 2400\nin audio stream\nout audio stream fail=bypass\n",
        "pub struct State { held: [f32; 2400], at: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    for (out, sound) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        *out = core::mem::replace(&mut s.held[s.at as usize], *sound);\n        s.at = (s.at + 1) % 2400;\n    }\n}\n",
    ),
    // A value that is `low` until `at` seconds, then `high`.
    (
        "test.step",
        "kind test.step\nin low value default=0\nin high value default=1\nin at value default=0.5\nout value value\n",
        "pub struct State { t: f32 }\npub fn process(s: &mut State, p: &Ports) {\n    let v = if s.t < p.value(IN_AT) { p.value(IN_LOW) } else { p.value(IN_HIGH) };\n    p.set(OUT_VALUE, v);\n    s.t += p.seconds();\n}\n",
    ),
    // A constant sound of `v`.
    (
        "test.dc",
        "kind test.dc\nin v value default=0 min=-10 max=10\nout audio stream\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.output(OUT_AUDIO).fill(p.value(IN_V));\n}\n",
    ),
    // A constant stereo sound: `l` on the left and `r` on the right.
    (
        "test.pair",
        "kind test.pair\nin l value default=0 min=-10 max=10\nin r value default=0 min=-10 max=10\nout audio stream formats=2\n",
        "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.output_channel(OUT_AUDIO, 0).fill(p.value(IN_L));\n    p.output_channel(OUT_AUDIO, 1).fill(p.value(IN_R));\n}\n",
    ),
    // A straight line from -3 to 3 over the first 48,000 frames.
    (
        "test.ramp",
        "kind test.ramp\nout audio stream\n",
        "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    for out in p.output(OUT_AUDIO).iter_mut() {\n        *out = -3.0 + 6.0 * s.n as f32 / 48000.0;\n        s.n += 1;\n    }\n}\n",
    ),
    // The keys `a` and `b` go down together, and stay down.
    (
        "test.pressed",
        "kind test.pressed\nin a value default=60\nin b value default=60\nout notes event note\n",
        "pub struct State { done: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    if s.done == 1 { return; }\n    s.done = 1;\n    for key in [p.value(IN_A), p.value(IN_B)] {\n        p.emit(OUT_NOTES, Event::note_on(0, key as u8, 0.8));\n    }\n}\n",
    ),
];

/// The largest absolute sample.
fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |most, s| most.max(s.abs()))
}

/// Root mean square.
fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// A patch from `source` (a node named `src` with an `audio` output) through
/// the node `fx` to the output.
fn through(source: &str, fx: &str) -> String {
    format!("node src {source}\nnode fx {fx}\nnode out audio.out\nwire src.audio -> fx.audio\nwire fx.audio -> out.audio\n")
}

#[test]
fn a_delay_returns_an_impulse_after_its_time_and_each_echo_is_fed_back() {
    let scratch = Scratch::new("delay");
    let out = scratch.render(
        &through("test.click", "audio.delay time=0.1 feedback=0.5 mix=1"),
        "0.35",
    );
    // 0.1 s at 48 kHz is 4,800 samples: silence until then, then the click.
    assert!(peak(&out[..4_800]) < 1e-6, "nothing before the time");
    assert!(
        (out[4_800] - 1.0).abs() < 1e-6,
        "the echo is the click: {}",
        out[4_800]
    );
    assert!(peak(&out[4_801..9_600]) < 1e-6, "and only the click");
    assert!(
        (out[9_600] - 0.5).abs() < 1e-6,
        "the second echo is half: {}",
        out[9_600]
    );
    assert!(
        (out[14_400] - 0.25).abs() < 1e-6,
        "the third a quarter: {}",
        out[14_400]
    );

    // At mix 0.5 the click is heard at once at half level, and its echo too.
    let out = scratch.render(
        &through("test.click", "audio.delay time=0.1 feedback=0 mix=0.5"),
        "0.35",
    );
    assert!((out[0] - 0.5).abs() < 1e-6 && (out[4_800] - 0.5).abs() < 1e-6);
    assert!(peak(&out[9_000..]) < 1e-6, "feedback 0 gives one echo");
}

#[test]
fn a_delay_glides_to_a_new_time_without_a_click() {
    let scratch = Scratch::new("glide");
    // A sine wet only, its time jumping from 50 ms to 400 ms half a second
    // in. A jump would leave a step in the wave of up to twice its level.
    let patch = "node src audio.sine freq=220 level=0.5\nnode time test.step low=0.05 high=0.4 at=0.5\n\
                 node fx audio.delay feedback=0 mix=1\nnode out audio.out\n\
                 wire src.audio -> fx.audio\nwire time.value -> fx.time\nwire fx.audio -> out.audio\n";
    let out = scratch.render(patch, "1");
    let steepest = out[3_000..]
        .windows(2)
        .fold(0.0f32, |most, w| most.max((w[1] - w[0]).abs()));
    // A 220 Hz sine at 0.5 moves at most 0.0144 a sample. For a moment the
    // glide moves the point it reads by seven samples a sample, so the wave
    // is read up to eight times as fast and as steep (0.115), never by a step.
    assert!(steepest < 0.15, "steepest step {steepest}");
    assert!(peak(&out[40_000..]) > 0.45, "the sound goes on");
}

/// Peak of a sine of `freq` through `fx`, after the filter settles.
fn sine_through(scratch: &Scratch, freq: u32, fx: &str) -> f32 {
    let out = scratch.render(
        &through(&format!("audio.sine freq={freq} level=1"), fx),
        "0.5",
    );
    peak(&out[12_000..])
}

#[test]
fn a_filter_keeps_what_its_mode_says_and_lowers_the_rest() {
    let scratch = Scratch::new("filter");
    // Low-pass at 200 Hz: 12 dB an octave, so 5 kHz, 4.6 octaves up, falls
    // by about 56 dB. Ask for at least 50 dB (0.0032).
    let high = sine_through(&scratch, 5_000, "audio.filter mode=0 cutoff=200");
    assert!(high < 0.0032, "5 kHz through a 200 Hz low-pass: {high}");
    let low = sine_through(&scratch, 50, "audio.filter mode=0 cutoff=200");
    assert!(low > 0.97 && low < 1.03, "50 Hz passes: {low}");
    // High-pass at 200 Hz: the other way round.
    let high = sine_through(&scratch, 5_000, "audio.filter mode=1 cutoff=200");
    assert!(
        high > 0.97 && high < 1.03,
        "5 kHz passes a high-pass: {high}"
    );
    let low = sine_through(&scratch, 20, "audio.filter mode=1 cutoff=2000");
    assert!(low < 0.0032, "20 Hz through a 2 kHz high-pass: {low}");
    // Band-pass peaks at 0 dB at its centre, whatever the resonance.
    for q in [0.707, 10.0] {
        let centre = sine_through(
            &scratch,
            1_000,
            &format!("audio.filter mode=2 cutoff=1000 resonance={q}"),
        );
        assert!(
            (centre - 1.0).abs() < 0.03,
            "band-pass centre at Q {q}: {centre}"
        );
    }
    let side = sine_through(
        &scratch,
        4_000,
        "audio.filter mode=2 cutoff=1000 resonance=10",
    );
    assert!(side < 0.03, "two octaves off a narrow band-pass: {side}");
    // A notch takes its centre out and leaves the rest.
    let centre = sine_through(
        &scratch,
        1_000,
        "audio.filter mode=3 cutoff=1000 resonance=2",
    );
    assert!(centre < 0.01, "notch centre: {centre}");
    let side = sine_through(
        &scratch,
        4_000,
        "audio.filter mode=3 cutoff=1000 resonance=2",
    );
    assert!(side > 0.95, "two octaves off a notch: {side}");
    // Resonance raises a low-pass at its cutoff by about Q.
    let ringing = sine_through(
        &scratch,
        1_000,
        "audio.filter mode=0 cutoff=1000 resonance=8",
    );
    assert!(
        (ringing - 8.0).abs() < 0.4,
        "low-pass at Q 8 at its cutoff: {ringing}"
    );
}

#[test]
fn distortion_bounds_the_level_and_is_clean_at_drive_zero() {
    let scratch = Scratch::new("distortion");
    // At drive 0 the curve is a straight line.
    let dry = scratch.render(
        "node src audio.sine freq=440 level=0.5\nnode out audio.out\nwire src.audio -> out.audio\n",
        "0.2",
    );
    let clean = scratch.render(
        &through("audio.sine freq=440 level=0.5", "audio.distortion drive=0"),
        "0.2",
    );
    let apart = dry
        .iter()
        .zip(&clean)
        .fold(0.0f32, |most, (a, b)| most.max((a - b).abs()));
    assert!(apart < 1e-6, "drive 0 is clean: {apart}");
    // At full drive a quiet sine comes out much louder, but never past
    // `level`; a full-level one reaches `level` exactly.
    let quiet = peak(&scratch.render(
        &through("audio.sine freq=440 level=0.05", "audio.distortion drive=1"),
        "0.2",
    ));
    assert!(
        quiet > 0.5 && quiet < 1.0,
        "a quiet sine is raised: {quiet}"
    );
    let full = peak(&scratch.render(
        &through(
            "audio.sine freq=440 level=1",
            "audio.distortion drive=1 level=0.5",
        ),
        "0.2",
    ));
    assert!(
        (full - 0.5).abs() < 0.001,
        "full level reaches level: {full}"
    );
    // Far louder than full level, as a sum of mixers gives: still `level`.
    let patch = "node a audio.sine level=1\nnode b audio.sine level=1\nnode c audio.mix\nnode d audio.mix\n\
                 node fx audio.distortion drive=0.3 level=0.8\nnode out audio.out\n\
                 wire a.audio -> c.a\nwire b.audio -> c.b\nwire c.audio -> d.a\nwire c.audio -> d.b\n\
                 wire d.audio -> fx.audio\nwire fx.audio -> out.audio\n";
    let loud = peak(&scratch.render(patch, "0.2"));
    assert!(loud <= 0.8 && loud > 0.79, "four times full level: {loud}");
}

#[test]
fn a_crusher_stands_still_between_samples_and_on_its_steps() {
    let scratch = Scratch::new("crush");
    let out = scratch.render(
        &through(
            "audio.sine freq=440 level=0.9",
            "audio.crush rate=6000 bits=3",
        ),
        "0.2",
    );
    // At 48 kHz each of 6000 samples a second stands for eight.
    for held in out.as_chunks::<8>().0 {
        assert!(held.iter().all(|s| *s == held[0]), "{held:?}");
        assert_eq!(held[0] * 4.0, (held[0] * 4.0).round());
    }
    assert!((peak(&out) - 1.0).abs() < 1e-6, "{}", peak(&out));
    // All of its samples on the finest steps, or none of it, is the sound.
    let dry = scratch.render(
        "node src audio.sine freq=440 level=0.5\nnode out audio.out\nwire src.audio -> out.audio\n",
        "0.2",
    );
    for (fx, most) in [
        ("audio.crush rate=48000 bits=16", 1.6e-5),
        ("audio.crush rate=200 bits=1 mix=0", 1e-7),
    ] {
        let out = scratch.render(&through("audio.sine freq=440 level=0.5", fx), "0.2");
        let apart = dry
            .iter()
            .zip(&out)
            .fold(0.0f32, |most, (a, b)| most.max((a - b).abs()));
        assert!(apart <= most, "{fx}: {apart}");
    }
}

/// A sound of numbers through `fx`, which is held from `from` to `to` seconds
/// of a song at 120 beats a minute: which sample is heard at each place.
fn held(scratch: &Scratch, fx: &str, from: f32, to: f32) -> Vec<f32> {
    let patch = format!(
        "node song ctl.transport bpm=120 autoplay=1\nnode src test.count\nnode down test.step low=0 high=1 at={from}\n\
         node up test.step low=0 high=1 at={to}\nnode hand ctl.subtract\nnode fx {fx}\nnode out audio.out\n\
         wire src.audio -> fx.audio\nwire down.value -> hand.a\nwire up.value -> hand.b\nwire hand.value -> fx.held\nwire fx.audio -> out.audio\n"
    );
    let out = scratch.render(&patch, "2");
    out.iter().map(|s| s * 1_048_576.0).collect()
}

#[test]
fn a_repeat_goes_round_on_the_beat_and_lets_go_where_the_song_is() {
    let scratch = Scratch::new("repeat");
    // Half a beat is 12000 samples. Pressed in the third half, it is that one.
    let out = held(&scratch, "audio.repeat length=3", 0.6, 1.3);
    let heard = |at: usize| out[at].round() as usize;
    for at in [0, 20_000, 30_000, 35_999, 63_000, 90_000] {
        assert_eq!(heard(at), at, "the sound itself");
    }
    for at in [36_200, 40_000, 47_999, 48_200, 52_000, 60_200, 62_000] {
        assert_eq!(heard(at), 24_000 + at % 12_000, "at {at}");
    }
    // It goes over: from one sample to the next it is never far.
    let step = out
        .windows(2)
        .fold(0.0f32, |most, w| most.max((w[1] - w[0]).abs()));
    assert!(step < 38_000.0 / 100.0, "{step}");
    // Pressed just before a line, that line is meant: the next piece goes round.
    let early = held(&scratch, "audio.repeat length=3", 0.49, 1.3);
    assert_eq!(early[30_000].round(), 30_000.0);
    assert_eq!(early[40_000].round(), 28_000.0);
}

#[test]
fn a_brake_slows_a_sound_to_a_stop_and_lets_go_at_once() {
    let scratch = Scratch::new("brake");
    let out = held(&scratch, "audio.brake time=0.5", 0.5, 1.5);
    let speed = |at: usize| (out[at + 400] - out[at]) / 400.0;
    assert_eq!(out[23_000].round(), 23_000.0);
    // From full speed to none in 24000 samples: half of it half way.
    assert!((speed(36_000) - 0.5).abs() < 0.02, "{}", speed(36_000));
    assert!(out[49_000..71_000].iter().all(|s| *s == 0.0), "it stands");
    for at in [73_000, 90_000] {
        assert_eq!(out[at].round() as usize, at, "the sound itself");
    }
}

#[test]
fn a_talkback_takes_the_voice_from_the_audience_while_it_is_held() {
    let scratch = Scratch::new("talkback");
    let heard = |out: &[f32], at: usize| out[at].round() as usize;
    // The audience: the sound itself, nothing from the press to a fifth of a
    // second after it was let go, and the sound itself again.
    let out = held(&scratch, "audio.talkback", 0.5, 1.0);
    for at in [0, 23_000, 59_000, 90_000] {
        assert_eq!(heard(&out, at), at, "the sound itself");
    }
    assert!(out[25_000..57_000].iter().all(|s| *s == 0.0), "silence");
    // Who is talked to hears just what the audience does not.
    let patch = |more: &str, port: &str| {
        format!(
            "node src test.count\nnode fx audio.talkback {more}\nnode out audio.out\n\
             wire src.audio -> fx.audio\nwire fx.{port} -> out.audio\n"
        )
    };
    let ear = |more: &str, port: &str| -> Vec<f32> {
        let out = scratch.render(&patch(more, port), "0.5");
        out.iter().map(|s| s * 1_048_576.0).collect()
    };
    assert_eq!(heard(&ear("held=0.02", "said"), 20_000), 20_000);
    assert!(ear("", "said").iter().all(|s| *s == 0.0));
    assert_eq!(heard(&ear("held=1 through=1", "audio"), 20_000), 20_000);
    // At rest it says nothing to the headphones either.
    assert!(ear("", "ears").iter().all(|s| *s == 0.0));
}

#[test]
fn a_call_on_a_talkback_lasts_until_it_is_ended_and_the_mix_stays_in_the_ears() {
    let scratch = Scratch::new("talkback-call");
    let patch = |more: &str, port: &str| {
        format!(
            "node beat ctl.pulse rate=1\nnode src test.count\nnode fx audio.talkback\nnode out audio.out\n\
             wire src.audio -> fx.audio\nwire src.audio -> fx.mix\n{more}wire fx.{port} -> out.audio\n"
        )
    };
    let quiet = |out: &[f32], from: usize| out[from..from + 1000].iter().all(|s| *s == 0.0);
    // Far longer than one press lasts, and the audience hears none of it.
    let open = "node once ctl.pulse rate=0.01\nwire once.tick -> fx.call\n";
    let out = scratch.render(&patch(open, "said"), "70");
    assert!(
        !quiet(&out, 24_000) && !quiet(&out, 69 * 48_000),
        "it hears all the while"
    );
    let out = scratch.render(&patch(open, "audio"), "2");
    assert!(quiet(&out, 24_000), "nothing for the audience");
    // Each second it is called, and ended in the same block.
    let both = "wire beat.tick -> fx.call\nwire beat.tick -> fx.ended\n";
    let out = scratch.render(&patch(both, "said"), "1.5");
    assert!(quiet(&out, 24_000), "the other side ended it");
    // The mix goes to the ears as it is while nobody speaks.
    let out = scratch.render(&patch("", "ears"), "0.5");
    assert_eq!((out[20_000] * 1_048_576.0).round() as usize, 20_000);
}

#[test]
fn a_press_on_a_talkback_begins_and_the_next_one_ends() {
    let scratch = Scratch::new("talkback-press");
    let out = scratch.render(
        "node beat ctl.pulse rate=1\nnode src test.count\nnode fx audio.talkback\nnode out audio.out\n\
         wire src.audio -> fx.audio\nwire beat.tick -> fx.press\nwire fx.said -> out.audio\n",
        "2.5",
    );
    let quiet = |from: usize| out[from..from + 1000].iter().all(|s| *s == 0.0);
    assert!(!quiet(24_000), "the first press begins");
    assert!(quiet(72_000), "the second one ends");
    assert!(!quiet(110_000), "the third begins again");
}

#[test]
fn a_reverb_tail_is_stereo_bounded_and_dies_away() {
    let scratch = Scratch::new("reverb");
    for (size, damping) in [("0.5", "0.5"), ("1", "0")] {
        let out = scratch.render(
            &through(
                "test.click",
                &format!("audio.reverb size={size} damping={damping} mix=1"),
            ),
            "6",
        );
        let (left, right): (Vec<f32>, Vec<f32>) =
            out.as_chunks::<2>().0.iter().map(|f| (f[0], f[1])).unzip();
        assert_eq!(left.len(), 6 * 48_000, "stereo");
        let second = |s: usize| rms(&left[s * 48_000..(s + 1) * 48_000]);
        assert!(
            peak(&out) < 1.0,
            "a click of 1 never comes out louder: {}",
            peak(&out)
        );
        assert!(second(0) > 1e-3, "the room is heard: {}", second(0));
        assert!(left != right, "the sides differ");
        // Every second is quieter than the one before.
        for s in 1..6 {
            assert!(
                second(s) < second(s - 1),
                "size {size}: second {s} {} after {}",
                second(s),
                second(s - 1)
            );
        }
        if size == "0.5" {
            assert!(
                second(5) < second(0) / 1000.0,
                "60 dB down in five seconds: {}",
                second(5)
            );
        }
    }
}

#[test]
fn a_reverb_soon_has_too_many_echoes_to_tell_apart() {
    // In a sound of countless echoes as many samples are further out than
    // their spread as in noise: 31.7%. Few and lone ones, which are heard as
    // metal, leave most samples near nothing.
    let scratch = Scratch::new("reverb-thick");
    let out = scratch.render(&through("test.click", "audio.reverb mix=1"), "0.5");
    for channel in 0..2 {
        let heard = side(&out, channel);
        let thick: Vec<f32> = heard[4_800..24_000]
            .as_chunks::<960>()
            .0
            .iter()
            .map(|part| {
                let spread = rms(part);
                part.iter().filter(|x| x.abs() > spread).count() as f32 / 960.0 / 0.317
            })
            .collect();
        let most = thick.iter().sum::<f32>() / thick.len() as f32;
        assert!(most > 0.95, "{most} on side {channel}");
    }
}

#[test]
fn a_reverb_that_has_rested_sounds_as_one_that_never_did() {
    let scratch = Scratch::new("reverb-rest");
    // A click at the start and one 20 s later, long after the first one's
    // tail has died away; `under` it a tone far too quiet to be heard, which
    // keeps the room awake.
    let clicks = |under: &str| {
        scratch.render(
            &format!(
                "node beat ctl.pulse rate=0.05\nnode steps note.steps s1=60 s2=60\n\
                 node voice audio.pluck decay=0.05\nnode fx audio.reverb size=0 damping=1 mix=1\n\
                 node hum audio.sine\nnode under audio.gain gain={under}\nnode both audio.mix\n\
                 node out audio.out\nwire beat.tick -> steps.step\nwire steps.notes -> voice.notes\n\
                 wire hum.audio -> under.audio\nwire under.audio -> both.a\n\
                 wire voice.audio -> both.b\nwire both.audio -> fx.audio\n\
                 wire fx.audio -> out.audio\n"
            ),
            "40",
        )
    };
    let (rested, awake) = (clicks("0"), clicks("0.0000001"));
    let again = 20 * 48_000 * 2;
    assert!(peak(&rested[..again]) > 1e-3, "the first is heard");
    assert_eq!(peak(&rested[again - 48_000..again]), 0.0, "its tail ends");
    assert!(peak(&awake[again - 48_000..again]) > 0.0, "it never rests");
    let off = (rested.iter().zip(&awake)).fold(0.0f32, |most, (a, b)| most.max((a - b).abs()));
    assert!(off < 1e-5, "the second is off by {off}");
}

/// One side of a stereo sound: 0 is the left.
fn side(both: &[f32], side: usize) -> Vec<f32> {
    both.iter().skip(side).step_by(2).copied().collect()
}

/// Decibels from one level to another.
#[allow(clippy::disallowed_methods)] // To measure with, not to make sound.
fn decibels(from: f32, to: f32) -> f32 {
    20.0 * (to / from).log10()
}

#[test]
fn a_chorus_plays_a_copy_that_comes_and_goes_as_loud_as_the_sound() {
    let scratch = Scratch::new("chorus");
    // Standing still and alone, the copy is the click, 10 ms later.
    let still = "audio.chorus delay=0.01 depth=0 mix=1";
    let out = side(&scratch.render(&through("test.click", still), "0.1"), 0);
    let at = (0..out.len()).max_by(|a, b| out[*a].total_cmp(&out[*b]));
    assert_eq!(at, Some(480));
    assert!((out[480] - 1.0).abs() < 1e-3, "{}", out[480]);
    // Moving, it is a vibrato: a tone of 440 Hz goes above and below it.
    let bent = "audio.chorus delay=0.01 depth=0.5 rate=2 mix=1";
    let out = side(
        &scratch.render(&through("audio.sine freq=440 level=0.5", bent), "1"),
        0,
    );
    let mut turns = Vec::new();
    for at in 4_801..out.len() {
        if out[at - 1] < 0.0 && out[at] >= 0.0 {
            turns.push(at as f32 - out[at] / (out[at] - out[at - 1]));
        }
    }
    let tones: Vec<f32> = turns.windows(2).map(|w| 48_000.0 / (w[1] - w[0])).collect();
    let (low, high) = tones
        .iter()
        .fold((f32::MAX, 0.0f32), |(l, h), t| (l.min(*t), h.max(*t)));
    // 5 ms of swing at 2 Hz bends by 2 pi * 2 * 0.005, 6.3%.
    assert!((low / 440.0 - 0.937).abs() < 0.005, "{low}");
    assert!((high / 440.0 - 1.063).abs() < 0.005, "{high}");
}

/// A chord of three saws, as loud as an instrument is.
const CHORD: &str = "node s1 audio.saw freq=130.8 level=0.12\nnode s2 audio.saw freq=164.8 level=0.12\nnode s3 audio.saw freq=196 level=0.12\n\
     node m1 audio.mix\nnode src audio.mix\nnode out audio.out\nwire s1.audio -> m1.a\nwire s2.audio -> m1.b\nwire m1.audio -> src.a\nwire s3.audio -> src.b\n";

#[test]
fn an_effect_is_as_loud_as_the_sound_and_wide_where_it_moves() {
    let scratch = Scratch::new("loud");
    let dry = rms(&scratch.render(&format!("{CHORD}wire src.audio -> out.audio\n"), "5"));
    for (fx, wide) in [
        ("audio.chorus", true),
        ("audio.flanger", true),
        ("audio.phaser", true),
        ("audio.tremolo", false),
        ("audio.tremolo depth=1 shape=1 spread=1", true),
        ("audio.crush", false),
        ("audio.compressor", false),
        ("audio.eq", false),
        ("audio.pitch", false),
        ("audio.pitch shift=-5 mix=0.5", false),
    ] {
        let patch = format!(
            "{CHORD}node fx {fx}\nwire src.audio -> fx.audio\nwire fx.audio -> out.audio\n"
        );
        let out = scratch.render(&patch, "5");
        let change = decibels(dry, rms(&out));
        assert!(change.abs() < 2.0, "{fx} changes it by {change} dB");
        // What gives as many sides as it got has one here.
        if !["audio.compressor", "audio.crush", "audio.eq", "audio.pitch"]
            .iter()
            .any(|one| fx.starts_with(one))
        {
            assert_eq!(side(&out, 0) != side(&out, 1), wide, "{fx}");
        }
    }
}

#[test]
fn an_eq_lifts_and_lowers_its_bands_and_is_not_there_at_nothing() {
    let scratch = Scratch::new("eq");
    let level = |tone: u32, fx: &str| {
        let out = scratch.render(
            &through(&format!("audio.sine freq={tone} level=0.1"), fx),
            "0.5",
        );
        rms(&out[12_000..])
    };
    for (fx, tone, change) in [
        ("audio.eq low=12", 30, 12.0),
        ("audio.eq low=12", 120, 6.0),
        ("audio.eq low=12", 3_000, 0.0),
        ("audio.eq mid=-9 mid_freq=800", 800, -9.0),
        ("audio.eq mid=-9 mid_freq=800 mid_q=8", 1_600, 0.0),
        ("audio.eq high=-12", 6_000, -6.0),
        ("audio.eq high=-12", 18_000, -12.0),
        ("audio.eq high=-12", 300, 0.0),
    ] {
        let heard = decibels(level(tone, "audio.eq"), level(tone, fx));
        assert!(
            (heard - change).abs() < 0.25,
            "{fx} at {tone} Hz: {heard} dB"
        );
    }
    // At 0 dB it is the sound, to the last bit.
    let alone =
        "node src audio.saw freq=220 level=0.4\nnode out audio.out\nwire src.audio -> out.audio\n";
    let out = scratch.render(&through("audio.saw freq=220 level=0.4", "audio.eq"), "0.2");
    assert!(out == scratch.render(alone, "0.2"));
}

#[test]
fn a_pitch_shifter_moves_a_note_and_never_drops_it() {
    let scratch = Scratch::new("pitch");
    for (tone, fx, wanted) in [
        (110.0, "audio.pitch", 220.0),
        (440.0, "audio.pitch shift=-12", 220.0),
        (41.2, "audio.pitch shift=7", 61.73),
        (196.0, "audio.pitch shift=0 fine=50", 201.74),
    ] {
        let out = scratch.render(
            &through(&format!("audio.sine freq={tone} level=0.5"), fx),
            "2",
        );
        let out = &out[9_600..];
        let mut turns = Vec::new();
        for at in 1..out.len() {
            if out[at - 1] < 0.0 && out[at] >= 0.0 {
                turns.push(at as f32 - out[at] / (out[at] - out[at - 1]));
            }
        }
        let heard = 48_000.0 * (turns.len() - 1) as f32 / (turns[turns.len() - 1] - turns[0]);
        assert!(
            (heard / wanted - 1.0).abs() < 0.002,
            "{fx} makes {heard} Hz of {tone}"
        );
        // As loud all the way, also where the copy jumps back into step.
        for part in out.as_chunks::<4_800>().0 {
            let change = decibels(0.5 * core::f32::consts::FRAC_1_SQRT_2, rms(part));
            assert!(change.abs() < 0.8, "{fx} on {tone} Hz: {change} dB");
        }
        // And it goes on as a wave does: a jump out of step would be a click.
        let steepest = out
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        let most = 0.5 * core::f32::consts::TAU * wanted / 48_000.0;
        assert!(
            steepest < 1.3 * most,
            "{fx} on {tone} Hz: {steepest}, a wave has {most}"
        );
    }
}

#[test]
fn noise_is_all_round_and_darker_by_colour() {
    let scratch = Scratch::new("noise");
    // How much louder it is above 4 kHz than below 250 Hz.
    let bright = |colour: u32| {
        let part = |fx: &str| {
            let out = scratch.render(&through(&format!("audio.noise colour={colour}"), fx), "4");
            assert!(peak(&out) < 1.0, "it has room at the level a new one has");
            assert_ne!(side(&out, 0), side(&out, 1), "each side has its own");
            rms(&out)
        };
        decibels(
            part("audio.filter mode=0 cutoff=250"),
            part("audio.filter mode=1 cutoff=4000"),
        )
    };
    let [white, pink, brown] = [0, 1, 2].map(bright);
    assert!(
        white > 15.0 && pink.abs() < 7.0 && brown < -20.0,
        "{white} {pink} {brown}"
    );
}

#[test]
fn a_phaser_takes_tones_out_and_leaves_the_others() {
    let scratch = Scratch::new("phaser");
    // Standing still, six quarter turns at 800 Hz put the copy against the sound.
    let still = |tone: u32| {
        let out = scratch.render(
            &through(
                &format!("audio.sine freq={tone} level=0.5"),
                "audio.phaser depth=0 feedback=0",
            ),
            "0.5",
        );
        peak(&side(&out, 0)[12_000..])
    };
    assert!(still(800) < 0.03, "{}", still(800));
    assert!(still(20) > 0.6 && still(18_000) > 0.6);
}

#[test]
fn a_tremolo_goes_as_deep_as_it_is_told_and_from_side_to_side() {
    let scratch = Scratch::new("tremolo");
    let patch = "node src test.dc v=0.5\nnode fx audio.tremolo rate=4 depth=1 spread=1\nnode out audio.out\n\
                 wire src.audio -> fx.audio\nwire fx.audio -> out.audio\n";
    let out = scratch.render(patch, "1");
    let (left, right) = (side(&out, 0), side(&out, 1));
    // A quarter of a turn in, one is at its loudest and the other silent.
    assert!((left[3_000] - 0.816).abs() < 0.01 && right[3_000].abs() < 0.01);
    assert!((right[9_000] - 0.816).abs() < 0.01 && left[9_000].abs() < 0.01);
    // At depth 0 it is the sound.
    let out = scratch.render(&patch.replace("depth=1", "depth=0"), "0.1");
    assert!(out.iter().all(|s| (s - 0.5).abs() < 1e-6));
}

#[test]
fn a_compressor_brings_loud_and_soft_together() {
    let scratch = Scratch::new("compressor");
    // What a steady tone comes out at, in decibels, for what goes in.
    let steady = |level: f32, fx: &str| {
        let out = scratch.render(&through(&format!("test.dc v={level}"), fx), "1");
        decibels(1.0, out[40_000])
    };
    let fx = "audio.compressor threshold=-20 ratio=4";
    // From -8 to 0 dB is 8 dB in and 2 dB out; -40 is under the threshold and
    // gets the 6 dB back that a sound at -12 loses.
    let (loud, less, soft) = (steady(1.0, fx), steady(0.398, fx), steady(0.01, fx));
    assert!((loud + 9.0).abs() < 0.05, "{loud}");
    assert!((loud - less - 2.0).abs() < 0.05, "{less}");
    assert!((soft + 34.0).abs() < 0.05, "{soft}");
    let off = steady(0.5, "audio.compressor ratio=1");
    assert!((off + 6.02).abs() < 0.05, "{off}");
    // The front of a loud sound is let through, then it is caught.
    let patch = "node src test.step low=0.01 high=1 at=0.5\nnode dc test.dc\nnode fx audio.compressor attack=0.02\nnode out audio.out\n\
                 wire src.value -> dc.v\nwire dc.audio -> fx.audio\nwire fx.audio -> out.audio\n";
    let out = scratch.render(patch, "1");
    let front = 24_000 + 200;
    assert!(
        out[front] > 0.95 && out[front + 9_600] < 0.4,
        "{} {}",
        out[front],
        out[front + 9_600]
    );
}

#[test]
fn a_duck_steps_back_for_another_sound_and_comes_back() {
    let scratch = Scratch::new("duck");
    let patch = "node gate test.step low=1 high=0 at=0.5\nnode hit test.dc\nnode pad test.pair l=0.5 r=-0.25\nnode fx audio.duck depth=0.8 release=0.1\nnode out audio.out\n\
                 wire gate.value -> hit.v\nwire hit.audio -> fx.by\nwire pad.audio -> fx.audio\nwire fx.audio -> out.audio\n";
    let out = side(&scratch.render(patch, "1.5"), 0);
    assert!((out[20_000] - 0.1).abs() < 1e-3, "{}", out[20_000]);
    // A release after it ends, two thirds of the way back are done.
    let back = out[24_000 + 4_800];
    assert!((back - (0.5 - 0.4 * 0.368)).abs() < 5e-3, "{back}");
    assert!((out[70_000] - 0.5).abs() < 1e-3);
    // With nothing to make room for it is the sound itself.
    let alone = scratch.render(&patch.replace("wire hit.audio -> fx.by\n", ""), "0.1");
    assert!(
        side(&alone, 0).iter().all(|s| *s == 0.5) && side(&alone, 1).iter().all(|s| *s == -0.25)
    );
}

#[test]
fn every_effect_gives_finite_sound_whatever_it_is_given() {
    let scratch = Scratch::new("wild");
    for fx in [
        "audio.delay time=0.001 feedback=0.9 mix=0.5",
        "audio.delay time=2 feedback=0.9 mix=1",
        "audio.filter mode=0 cutoff=20000 resonance=20",
        "audio.filter mode=1 cutoff=20 resonance=0.1",
        "audio.filter mode=2 cutoff=20000 resonance=20",
        "audio.filter mode=3 cutoff=20 resonance=20",
        "audio.eq low=18 low_freq=1000 mid=18 mid_freq=50 mid_q=12 high=18 high_freq=1000",
        "audio.eq low=-18 low_freq=20 mid=-18 mid_freq=15000 mid_q=0.2 high=-18 high_freq=16000",
        "audio.pitch shift=24 fine=100 mix=1",
        "audio.pitch shift=-24 fine=-100 mix=0.5",
        "audio.crush rate=200 bits=1",
        "audio.repeat held=1 length=5",
        "audio.brake held=1 time=0.1",
        "audio.talkback held=1 through=1",
        "audio.crush rate=48000 bits=16 mix=0.5",
        "audio.distortion drive=1 level=2",
        "audio.distortion drive=0 level=2",
        "audio.reverb size=1 damping=0 mix=0.5",
        "audio.reverb size=0 damping=1 mix=1",
        "audio.chorus rate=10 depth=1 delay=0.04 feedback=0.9 mix=1",
        "audio.flanger rate=10 depth=1 feedback=0.9",
        "audio.phaser rate=10 depth=1 feedback=0.9 mix=1",
        "audio.tremolo rate=20 depth=1 shape=1 spread=1",
        "audio.compressor threshold=-60 ratio=20 attack=0.0001 release=0.01",
    ] {
        let out = scratch.render(&through("test.wild", fx), "0.5");
        assert!(
            out.iter().all(|s| s.is_finite()),
            "{fx} gave a sample that is not finite"
        );
        assert!(peak(&out) < 1.0e8, "{fx} peaks at {}", peak(&out));
    }
    // At a low sample rate the filter's top cutoff is far past what it holds.
    let file = scratch.0.join("low.oj");
    std::fs::write(
        &file,
        through("test.wild", "audio.filter cutoff=20000 resonance=20"),
    )
    .unwrap();
    let wav = scratch.0.join("low.wav");
    let ran = oj(&[
        "render",
        &file.display().to_string(),
        "--seconds",
        "0.5",
        "--rate",
        "8000",
        "--out",
        &wav.display().to_string(),
    ]);
    assert!(ran.0, "{}", ran.1);
    let bytes = std::fs::read(&wav).unwrap();
    assert!(bytes[44..]
        .as_chunks::<4>()
        .0
        .iter()
        .all(|b| f32::from_le_bytes(*b).is_finite()));
}

#[test]
fn maths_on_values_gives_exact_numbers_and_stays_finite() {
    let scratch = Scratch::new("maths");
    let patch = "node add ctl.add a=0.25 b=0.5\nnode sub ctl.subtract a=1 b=0.75\nnode mul ctl.multiply a=3 b=-2.5\n\
                 node chain ctl.multiply b=4\nnode look ctl.probe\n\
                 wire add.value -> look.a\nwire sub.value -> look.b\nwire mul.value -> look.c\n\
                 wire add.value -> chain.a\nwire chain.value -> look.d\n";
    assert_eq!(scratch.probe(patch), [0.75, 0.25, -7.5, 3.0]);
    // A result too large for an f32 is the largest one, not an infinity.
    let patch = "node add ctl.add a=300000000000000000000000000000000000000 b=300000000000000000000000000000000000000\n\
                 node sub ctl.subtract a=-300000000000000000000000000000000000000 b=300000000000000000000000000000000000000\n\
                 node mul ctl.multiply a=10000000000000000000000000 b=-10000000000000000000000000\n\
                 node one ctl.multiply a=1\nnode look ctl.probe\n\
                 wire add.value -> look.a\nwire sub.value -> look.b\nwire mul.value -> look.c\nwire one.value -> look.d\n";
    assert_eq!(scratch.probe(patch), [f32::MAX, -f32::MAX, -f32::MAX, 1.0]);
}

#[test]
fn a_morph_takes_every_number_from_one_end_to_the_other() {
    let scratch = Scratch::new("morph");
    let with = |sets: &str| {
        format!(
            "node m ctl.morph a1=200 b1=3200 a2=200 b2=3200 a3=1 b3=-1 a16=0 b16=8 log=32774 {sets}\nnode look ctl.probe\n\
             wire m.v1 -> look.a\nwire m.v2 -> look.b\nwire m.v3 -> look.c\nwire m.v16 -> look.d\n"
        )
    };
    assert_eq!(scratch.probe(&with("at=0")), [200.0, 200.0, 1.0, 0.0]);
    assert_eq!(scratch.probe(&with("at=1")), [3200.0, 3200.0, -1.0, 8.0]);
    // The second goes by equal ratios: two of its four octaves. The third and
    // the last are told to as well, and cannot.
    let [straight, ratio, down, last] = scratch.probe(&with("at=0.5"));
    assert_eq!([straight, down, last], [1700.0, 0.0, 4.0]);
    assert!((ratio - 800.0).abs() < 1e-3, "{ratio}");
}

#[test]
fn a_morph_glides_as_long_as_it_is_told() {
    let scratch = Scratch::new("glide");
    let patch = "node jump test.step at=0.1 low=0 high=1\nnode slow ctl.morph glide=1 b1=10\nnode fast ctl.morph glide=0 b1=10\n\
                 node look ctl.probe\nwire jump.value -> slow.at\nwire jump.value -> fast.at\n\
                 wire slow.v1 -> look.a\nwire fast.v1 -> look.b\nwire slow.now -> look.c\n";
    let [slow, fast, now, _] = scratch.probe_after(patch, "0.6");
    assert_eq!(fast, 10.0);
    assert!((slow - 5.0).abs() < 0.3, "{slow}");
    assert!((now - slow / 10.0).abs() < 1e-5, "{now}");
    assert_eq!(scratch.probe_after(patch, "1.3")[0], 10.0);
}

#[test]
fn a_sway_moves_an_input_around_what_it_is_set_to() {
    let scratch = Scratch::new("sway");
    let read = |by: f32, sets: &str| {
        let [at, ..] = scratch.probe(&format!(
            "node by test.step at=0 low={by} high={by}\nnode sway ctl.sway {sets}\nnode m ctl.morph at=0.25 glide=0 b1=1\n\
             node look ctl.probe\nwire by.value -> sway.by\nwire sway.move -> m.at\nwire m.v1 -> look.a\n"
        ));
        at
    };
    // Nothing moves: it is where it was set, though a cable goes in.
    assert_eq!(read(0.0, "depth=0.5"), 0.25);
    assert_eq!(read(0.5, "rest=0.5 depth=0.5"), 0.25);
    // It pushes up from there, to either side of it, and the other way round.
    assert_eq!(read(1.0, "depth=0.5"), 0.75);
    assert_eq!(read(0.0, "rest=0.5 depth=0.5"), 0.0);
    assert_eq!(read(0.5, "depth=-0.25"), 0.125);
    // The input's own ends hold.
    assert_eq!(read(1.0, "depth=1"), 1.0);
}

#[test]
fn the_modulation_wheel_adds_a_vibrato_to_the_bend() {
    let scratch = Scratch::new("vibrato");
    // A quarter and three quarters of a wave of 5 Hz in: its top and its bottom.
    let read = |sets: &str, seconds: &str| {
        let patch = format!(
            "node hands ctl.vibrato rate=5 {sets}\nnode look ctl.probe\nwire hands.bend -> look.a\n"
        );
        scratch.probe_after(&patch, seconds)[0]
    };
    let near = |value: f32, to: f32| assert!((value - to).abs() < 0.02, "{value} for {to}");
    assert_eq!(read("bend=0.3 wheel=0", "0.05"), 0.3);
    near(read("wheel=1", "0.05"), 0.25);
    near(read("wheel=1", "0.15"), -0.25);
    near(read("wheel=0.5 bend=0.3", "0.05"), 0.425);
    // A bend all the way up stays there.
    assert_eq!(read("wheel=1 bend=1", "0.05"), 1.0);
}

#[test]
fn a_sway_moves_an_input_around_what_another_node_sets_it_to() {
    let scratch = Scratch::new("sway-held");
    let read = |hold: f32, by: f32| {
        let [at, ..] = scratch.probe(&format!(
            "node hold test.step at=0 low={hold} high={hold}\nnode by test.step at=0 low={by} high={by}\n\
             node sway ctl.sway depth=0.5\nnode m ctl.morph at=0.25 glide=0 b1=1\nnode look ctl.probe\n\
             wire hold.value -> sway.at\nwire by.value -> sway.by\nwire sway.move -> m.at\nwire m.v1 -> look.a\n"
        ));
        at
    };
    // What the input is set to itself, 0.25, is not in it.
    assert_eq!(read(0.125, 0.0), 0.125);
    assert_eq!(read(0.125, 0.5), 0.375);
    // Its ends hold for both.
    assert_eq!(read(3.0, 0.0), 1.0);
    assert_eq!(read(0.75, 1.0), 1.0);
}

#[test]
fn a_dial_of_a_kind_made_of_a_patch_is_swayed_along_its_own_way() {
    let scratch = Scratch::new("sway-inside");
    let kind = |id: &str, manifest: &str, patch: &str| {
        let dir = scratch.0.join("kinds").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        for (file, text) in [
            ("kind.oj", manifest),
            ("patch.oj", patch),
            ("README.md", "A test kind.\n"),
        ] {
            std::fs::write(dir.join(file), text).unwrap();
        }
    };
    // The inputs behind these dials have no ends.
    kind(
        "test.turned",
        "kind test.turned\nin a value default=1 min=0 max=4 -> sum.a\nin x value default=1 min=0.05 max=20 -> times.a\n\
         out a value <- sum.value\nout x value <- times.value\n",
        "node sum ctl.add\nnode times ctl.multiply b=1\n",
    );
    // And this one leads to the first through a shorter dial.
    kind(
        "test.deeper",
        "kind test.deeper\nin a value default=1 min=0 max=2 -> in.a\nout a value <- in.a\n",
        "node in test.turned\n",
    );
    let read = |by: f32, a: f32| {
        scratch.probe(&format!(
            "node by test.step at=0 low={by} high={by}\nnode sway ctl.sway depth=0.5\nnode t test.turned a={a}\n\
             node d test.deeper a={a}\nnode look ctl.probe\nwire by.value -> sway.by\nwire sway.move -> t.a\n\
             wire sway.move -> t.x\nwire sway.move -> d.a\nwire t.a -> look.a\nwire t.x -> look.b\nwire d.a -> look.c\n"
        ))
    };
    assert_eq!(read(0.0, 0.5)[..3], [0.5, 1.0, 0.5]);
    let [straight, ratio, deeper, _] = read(1.0, 0.5);
    // Half of the way from 0 to 4, and of the one from 0 to 2.
    assert_eq!((straight, deeper), (2.5, 1.5));
    // Half of the doublings from 0.05 to 20.
    assert!((ratio - 20.0).abs() < 1e-3, "{ratio}");
    // Not past the ends of the dial in sight.
    let [straight, _, deeper, _] = read(1.0, 1.75);
    assert_eq!((straight, deeper), (3.75, 2.0));
}

#[test]
fn a_level_moves_from_low_to_high_with_how_loud_a_sound_is() {
    let scratch = Scratch::new("level");
    let patch = "node none test.dc v=0\nnode soft test.dc v=0.25\nnode loud test.dc v=1\nnode wild test.wild\n\
                 node a audio.level low=0.3 high=0.8\nnode b audio.level low=0.3 high=0.8\n\
                 node c audio.level low=0.3 high=0.8\nnode d audio.level\nnode look ctl.probe\n\
                 wire none.audio -> a.audio\nwire soft.audio -> b.audio\nwire loud.audio -> c.audio\nwire wild.audio -> d.audio\n\
                 wire a.level -> look.a\nwire b.level -> look.b\nwire c.level -> look.c\nwire d.level -> look.d\n";
    let [none, soft, loud, wild] = scratch.probe(patch);
    assert_eq!(none, 0.3);
    // A sound a quarter as high moves it half as far.
    assert!((soft - 0.55).abs() < 1e-3, "{soft}");
    assert!((loud - 0.8).abs() < 1e-3, "{loud}");
    assert!((0.0..=1.0).contains(&wild), "{wild}");
}

#[test]
fn a_tuner_says_the_key_and_how_many_cents_off() {
    let scratch = Scratch::new("tuner");
    let heard = |sound: &str, sets: &str| {
        let [key, cents, ..] = scratch.probe_after(&format!(
            "node s {sound}\nnode t audio.tuner {sets}\nnode look ctl.probe\nwire s.audio -> t.audio\nwire t.key -> look.a\nwire t.cents -> look.b\n"
        ), "0.6");
        (key, cents)
    };
    // The low B of a bass, the strings of a guitar and a high whistle, some of them off.
    for (hz, key, cents) in [
        (30.868, 23.0, 0.0),
        (41.8, 28.0, 25.0),
        (82.407, 40.0, 0.0),
        (110.0, 45.0, 0.0),
        (145.99, 50.0, -10.0),
        (196.0, 55.0, 0.0),
        (333.45, 64.0, 20.0),
        (1318.5, 88.0, 0.0),
    ] {
        for kind in ["audio.saw", "audio.sine"] {
            let (k, c) = heard(&format!("{kind} freq={hz}"), "");
            assert!(k == key && (c - cents).abs() < 1.0, "{kind} {hz}: {k} {c}");
        }
    }
    // Tuned to an A of 432 Hz.
    let (key, cents) = heard("audio.sine freq=432", "a4=432");
    assert!(key == 69.0 && cents.abs() < 1.0, "{key} {cents}");
    // Too soft to be a string, and what never was a sound.
    assert_eq!(heard("audio.sine freq=220 level=0.0001", ""), (0.0, 0.0));
    assert_eq!(heard("test.wild", "").0, 0.0);
}

#[test]
fn a_chord_has_a_colour_of_its_own_in_any_octave() {
    let scratch = Scratch::new("chord-colour");
    let colour = |keys: &str| {
        let [r, g, b, _] = scratch.probe(&format!(
            "node keys {keys}\nnode tint note.colour first=0.1,0.2,0.3\nnode parts colour.split\nnode look ctl.probe\n\
             wire keys.notes -> tint.notes\nwire tint.colour -> parts.colour\n\
             wire parts.red -> look.a\nwire parts.green -> look.b\nwire parts.blue -> look.c\n"
        ));
        [r, g, b]
    };
    let far = |a: [f32; 3], b: [f32; 3]| (0..3).map(|c| (a[c] - b[c]).abs()).sum::<f32>();
    // The colour it was set to stays until a note comes.
    assert!(far(colour("note.mix"), [0.1, 0.2, 0.3]) < 1e-3);
    let [c, e] = ["test.pressed a=60 b=67", "test.pressed a=64 b=71"].map(colour);
    assert!(far(c, e) > 0.3, "{c:?} {e:?}");
    let up = colour("test.pressed a=79 b=48");
    assert!(far(c, up) < 0.02, "{c:?} {up:?}");
}

#[test]
fn an_effect_is_taken_out_and_put_back_without_a_click_and_rings_out() {
    let scratch = Scratch::new("switch");
    let tone = "audio.sine freq=440 level=0.5";
    let patch = |fx: &str, more: &str| format!("{}{more}", through(tone, fx));
    let dry =
        "node src audio.sine freq=440 level=0.5\nnode out audio.out\nwire src.audio -> out.audio\n";
    let dry = scratch.render(dry, "0.5");
    let fx = "audio.filter cutoff=200";
    let wet = scratch.render(&patch(fx, ""), "0.5");
    // On it is the effect, to the bit; off it is the sound as it came, from
    // the first frame on: nothing of it goes into the effect.
    assert!(scratch.render(&patch(&format!("{fx} on=1"), ""), "0.5") == wet);
    let off = scratch.render(&patch(&format!("{fx} on=0"), ""), "0.5");
    assert!(off == dry);
    // Taken out and put back by a wire, as a pad or a clip does.
    let step = "node step test.step low=1 high=0 at=0.25\nwire step.value -> fx.on\n";
    let turned = scratch.render(&patch(fx, step), "0.5");
    assert!(turned[..11_900] == wet[..11_900]);
    assert!(turned[14_400..] == dry[14_400..]);
    let jump = |out: &[f32]| {
        out.windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max)
    };
    assert!(jump(&turned) < jump(&dry) * 1.1, "{}", jump(&turned));
    // An echo of what went in before it was taken out still comes.
    let echo = patch("audio.delay time=0.1 feedback=0.5 mix=1", step);
    let echo = scratch.render(
        &echo
            .replace(tone, "test.click")
            .replace("at=0.25", "at=0.05"),
        "0.35",
    );
    assert!((echo[4_800] - 1.0).abs() < 1e-6 && (echo[9_600] - 0.5).abs() < 1e-6);
    // The sound that goes past one that is late is as late.
    let late = scratch.render(&patch("audio.master gain=12 on=0", ""), "0.5");
    assert!(late[4_800..] == dry[4_800..]);
    // One that is late falls silent later than it was taken out, and that is
    // when the sound past it is heard: never both, and never neither.
    let slow = scratch.render(&patch("test.late", ""), "0.6");
    for (low, high) in [(1, 0), (0, 1)] {
        let step = format!(
            "node step test.step low={low} high={high} at=0.25\nwire step.value -> fx.on\n"
        );
        let turned = scratch.render(&patch("test.late", &step), "0.6");
        let off = (turned.iter().zip(&slow)).map(|(a, b)| (a - b).abs());
        assert!(off.fold(0.0, f32::max) < 1e-6);
    }
}

#[test]
fn an_effect_made_of_a_patch_is_taken_out_and_put_back_as_a_whole() {
    let scratch = Scratch::new("switch-inside");
    let tone = "audio.sine freq=440 level=0.5";
    let patch = |fx: &str, more: &str| format!("{}{more}", through(tone, fx));
    let dry = format!("node src {tone}\nnode out audio.out\nwire src.audio -> out.audio\n");
    let dry = scratch.render(&dry, "0.5");
    let step = "node step test.step low=1 high=0 at=0.25\nwire step.value -> fx.on\n";
    // It goes as a whole, also inside another such kind, and
    // whether that other one lets its switch out or has it off.
    let inside = |ins: &str, sets: &str| {
        let kind = scratch.0.join("kinds/made.wide");
        std::fs::create_dir_all(&kind).unwrap();
        let ports = "in audio stream -> comb.audio\nout audio stream <- comb.audio";
        std::fs::write(
            kind.join("kind.oj"),
            format!("kind made.wide\n{ports}\n{ins}"),
        )
        .unwrap();
        std::fs::write(
            kind.join("patch.oj"),
            format!("node comb audio.flanger {sets}\n"),
        )
        .unwrap();
        std::fs::write(kind.join("README.md"), "A flanger in a kind.\n").unwrap();
    };
    inside("", "");
    let swept = scratch.render(&patch("audio.flanger", ""), "0.5");
    let dry: Vec<f32> = dry.iter().flat_map(|s| [*s, *s]).collect();
    assert!(swept[4_800..] != dry[4_800..]);
    // What still goes round in it when it is taken out rings out.
    let near = |a: &[f32], b: &[f32]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-4);
    let same = |fx: &str, more: &str, as_: &[f32]| {
        let out = scratch.render(&patch(fx, more), "0.5");
        assert!(near(&out[7_200..], &as_[7_200..]), "{fx}");
    };
    same("audio.flanger on=1", "", &swept);
    same("audio.flanger on=0", "", &dry);
    same("made.wide on=0", "", &dry);
    same("made.wide", "", &swept);
    let turned = scratch.render(&patch("audio.flanger", step), "0.5");
    assert!(near(&turned[36_000..], &dry[36_000..]) && turned[..23_800] == swept[..23_800]);
    inside("", "on=0");
    same("made.wide", "", &dry);
    inside("in through value default=1 min=0 max=1 -> comb.on\n", "");
    same("made.wide", "", &swept);
    same("made.wide through=0", "", &dry);
}

#[test]
fn what_makes_a_sound_is_silenced_and_heard_again_without_a_click_while_it_plays_on() {
    let scratch = Scratch::new("silent");
    let kind = scratch.0.join("kinds/made.tone");
    std::fs::create_dir_all(&kind).unwrap();
    std::fs::write(
        kind.join("kind.oj"),
        "kind made.tone\nout audio stream <- src.audio\n",
    )
    .unwrap();
    std::fs::write(
        kind.join("patch.oj"),
        "node src audio.sine freq=440 level=0.5\n",
    )
    .unwrap();
    std::fs::write(kind.join("README.md"), "A tone in a kind.\n").unwrap();
    for tone in ["audio.sine freq=440 level=0.5", "made.tone"] {
        let render = |sets: &str, more: &str| {
            scratch.render(
                &format!("node src {tone} {sets}\nnode out audio.out\nwire src.audio -> out.audio\n{more}"),
                "0.5",
            )
        };
        let heard = render("", "");
        assert!(render("on=1", "") == heard);
        assert!(render("on=0", "").iter().all(|s| *s == 0.0), "{tone}");
        let step = |low: u32| {
            format!(
                "node step test.step low={low} high={} at=0.25\nwire step.value -> src.on\n",
                1 - low
            )
        };
        let ended = render("", &step(1));
        assert!(ended[..11_900] == heard[..11_900]);
        assert!(ended[12_600..].iter().all(|s| *s == 0.0));
        // It is where it would have been.
        let begun = render("", &step(0));
        assert!(begun[..11_900].iter().all(|s| *s == 0.0));
        assert!(begun[12_600..] == heard[12_600..]);
        for turned in [ended, begun] {
            let jump = turned
                .windows(2)
                .fold(0.0f32, |most, w| most.max((w[1] - w[0]).abs()));
            assert!(jump < 0.03, "{tone}: {jump}");
        }
    }
}

#[test]
fn a_crossfader_goes_from_one_sound_to_the_other_at_equal_power() {
    let scratch = Scratch::new("crossfade");
    let at = |fade: &str| {
        scratch.probe(&format!(
            "node one test.dc v=1\nnode two test.dc v=0.5\nnode x audio.crossfade fade={fade}\n\
             node loud audio.envelope attack=0.0005\nnode look ctl.probe\nwire one.audio -> x.a\n\
             wire two.audio -> x.b\nwire x.audio -> loud.audio\nwire loud.level -> look.a\n"
        ))[0]
    };
    for (fade, level) in [("0", 1.0), ("0.5", 1.5 * 0.5f32.sqrt()), ("1", 0.5)] {
        assert!((at(fade) - level).abs() < 0.002, "{fade}: {}", at(fade));
    }
    // Each side of a stereo sound stays on its side, and a mono one is on both.
    let out = scratch.render(
        "node one test.dc v=0.5\nnode left audio.pan pan=-1\nnode two test.dc v=0.25\nnode x audio.crossfade\nnode out audio.out\n\
         wire one.audio -> left.audio\nwire left.audio -> x.a\nwire two.audio -> x.b\nwire x.audio -> out.audio\n",
        "0.1",
    );
    let (left, right) = sides(&out);
    assert!(left.last().unwrap() > &(right.last().unwrap() * 2.5));
    assert!(right.last().unwrap() > &0.1);
}

#[test]
fn a_send_lets_a_part_of_a_sound_go_on_and_never_jumps() {
    let scratch = Scratch::new("send");
    let render = |amount: &str| {
        scratch.render(
            &format!(
                "node src test.dc v=0.5\nnode left audio.pan pan=-1\nnode part audio.send {amount}\nnode out audio.out\n\
                 wire src.audio -> left.audio\nwire left.audio -> part.audio\nwire part.audio -> out.audio\n"
            ),
            "0.1",
        )
    };
    // Nothing goes there until it is told how much.
    assert!(render("").iter().all(|x| *x == 0.0));
    let (all, _) = sides(&render("amount=1"));
    let (half, right) = sides(&render("amount=0.5"));
    let end = *half.last().unwrap();
    assert!(
        (end * 2.0 - all.last().unwrap()).abs() < 0.001 && end > 0.1,
        "{end}"
    );
    // What is on one side stays there.
    assert!(right.iter().all(|x| x.abs() < 0.001));
    // Put in under a held sound, it comes in step by step.
    let step = all
        .windows(2)
        .map(|two| (two[1] - two[0]).abs())
        .fold(0.0, f32::max);
    assert!(step < 0.01, "{step}");
}

#[test]
fn a_vocoder_gives_the_synth_the_bands_of_the_voice() {
    let scratch = Scratch::new("vocoder");
    let loud = |voice: &str, synth: &str, after: &str| {
        scratch.probe(&format!(
            "node voice {voice}\nnode synth {synth}\nnode robot audio.vocoder\n\
             node cut audio.filter {after}\nnode loud audio.envelope release=0.5\nnode look ctl.probe\n\
             wire voice.audio -> robot.voice\nwire synth.audio -> robot.synth\nwire robot.audio -> cut.audio\n\
             wire cut.audio -> loud.audio\nwire loud.level -> look.a\n"
        ))[0]
    };
    let (saw, all) = ("audio.saw freq=110 level=0.4", "mode=0 cutoff=20000");
    let both = loud("audio.saw freq=150 level=0.4", saw, all);
    assert!((0.1..1.0).contains(&both), "{both}");
    // Nobody speaks, or nothing plays: silence.
    assert!(loud("audio.saw level=0", saw, all) < 0.001);
    assert!(loud("audio.saw level=0.4", "audio.saw level=0", all) < 0.001);
    // A quiet synth speaks about as loud as a loud one.
    let quiet = loud(
        "audio.saw freq=150 level=0.4",
        "audio.saw freq=110 level=0.1",
        all,
    );
    assert!(quiet > both * 0.6 && quiet < both * 1.1, "{quiet} {both}");
    // A low voice opens the low bands of the synth, a high one the high bands.
    let low = |freq: &str| {
        let voice = format!("audio.sine freq={freq} level=0.5");
        loud(&voice, saw, "mode=0 cutoff=800") / loud(&voice, saw, "mode=1 cutoff=800")
    };
    assert!(
        low("300") > 3.0 && low("3000") < 0.33,
        "{} {}",
        low("300"),
        low("3000")
    );
}

#[test]
fn a_button_is_pressed_by_a_note_and_by_a_number_that_rises() {
    let scratch = Scratch::new("press");
    // A looper says it records (2) from the first press of `record` on, and plays (3) once it is stopped.
    let state = |by: &str| {
        scratch.probe(&format!(
            "node src test.dc v=0.5\n{by}\nnode loop audio.looper\nnode look ctl.probe\n\
             wire src.audio -> loop.audio\nwire press.press -> loop.record\nwire loop.state -> look.a\n"
        ))[0]
    };
    assert_eq!(
        state("node none note.mix\nnode press note.trigger\nwire none.notes -> press.notes"),
        0.0
    );
    assert_eq!(state("node key test.pressed\nnode low note.range low=0 high=59\nnode press note.trigger\nwire key.notes -> low.notes\nwire low.notes -> press.notes"), 0.0);
    assert_eq!(state("node key test.pressed b=20\nnode low note.range low=0 high=59\nnode press note.trigger\nwire key.notes -> low.notes\nwire low.notes -> press.notes"), 2.0);
    // Up from the start is no press, and neither is a number that stays low.
    for still in ["0", "0.45", "1"] {
        assert_eq!(
            state(&format!("node press ctl.trigger value={still}")),
            0.0,
            "{still}"
        );
    }
    // One that goes up and stays there is one press.
    let up = "node tone test.dc v=1\nnode loud audio.envelope attack=0.02\nnode press ctl.trigger\nwire tone.audio -> loud.audio\nwire loud.level -> press.value";
    assert_eq!(state(up), 2.0);
}

#[test]
fn a_key_sets_a_number_by_how_high_it_is_or_counts_the_white_keys() {
    let scratch = Scratch::new("key-number");
    let number = |keys: &str, set: &str| {
        scratch.probe(&format!(
            "node keys {keys}\nnode number note.number {set}\nnode look ctl.probe\n\
             wire keys.notes -> number.notes\nwire number.value -> look.a\n"
        ))[0]
    };
    let key = |key: u8, set: &str| number(&format!("test.pressed a={key} b={key}"), set);
    // What it was set to stays until a note comes.
    assert_eq!(number("note.mix", "low=1 high=6 first=4 whole=1"), 4.0);
    let high = "low=100 high=300";
    assert_eq!(
        [24, 36, 60, 84, 100].map(|k| key(k, high)),
        [100.0, 100.0, 200.0, 300.0, 300.0]
    );
    // C, C sharp, D, E and B; with three to choose from, F is the first again.
    let six = "low=1 high=6 whole=1";
    assert_eq!(
        [48, 49, 62, 64, 71].map(|k| key(k, six)),
        [1.0, 1.0, 2.0, 3.0, 1.0]
    );
    assert_eq!(key(65, "low=1 high=3 whole=1"), 1.0);
}

/// Left and right of a stereo render.
fn sides(out: &[f32]) -> (Vec<f32>, Vec<f32>) {
    out.as_chunks::<2>().0.iter().map(|f| (f[0], f[1])).unzip()
}

#[test]
fn width_is_the_old_mid_side_and_glides_like_it() {
    let scratch = Scratch::new("width");
    let stereo = |l: f32, r: f32, width: &str| {
        sides(&scratch.render(
            &through(
                &format!("test.pair l={l} r={r}"),
                &format!("audio.width {width}"),
            ),
            "0.05",
        ))
    };
    // The old engine's tests (`width_collapses_a_panned_signal_to_mono` and
    // `pan_into_width_unity_routes_the_stereo_chain`) held these within 0.001;
    // here they are exact to a rounding.
    let (l, r) = stereo(0.5, 0.0, "width=0");
    assert!(
        l.iter().chain(&r).all(|s| (s - 0.25).abs() < 1e-6),
        "width 0 is the middle"
    );
    let (l, r) = stereo(0.5, 0.2, "width=1");
    assert!(l.iter().all(|s| (s - 0.5).abs() < 1e-6) && r.iter().all(|s| (s - 0.2).abs() < 1e-6));
    // Width 2 doubles the side: middle 0.25, side 0.25 -> 0.5.
    let (l, r) = stereo(0.5, 0.0, "width=2");
    assert!(l.iter().all(|s| (s - 0.75).abs() < 1e-6), "{}", l[10]);
    assert!(r.iter().all(|s| (s + 0.25).abs() < 1e-6), "{}", r[10]);

    // A width that jumps from 1 to 0 at 0.02 s glides there as the old
    // one-pole did: w(n) = w(n-1) * exp(-1 / (0.005 * rate)).
    let patch = "node src test.pair l=0.5 r=0\nnode w test.step low=1 high=0 at=0.02\n\
                 node fx audio.width\nnode out audio.out\nwire src.audio -> fx.audio\n\
                 wire w.value -> fx.width\nwire fx.audio -> out.audio\n";
    let (l, _) = sides(&scratch.render(patch, "0.1"));
    let jump = l
        .iter()
        .position(|s| *s < 0.5 - 1e-6)
        .expect("the width moves");
    #[allow(clippy::disallowed_methods)]
    let keep = (-1.0f64 / (0.005 * 48_000.0)).exp();
    let mut w = 1.0f64;
    for (n, got) in l[jump..jump + 2_400].iter().enumerate() {
        w *= keep;
        let want = 0.25 + 0.25 * w;
        assert!(
            (*got as f64 - want).abs() < 1e-5,
            "frame {n} after the move: {got} where the old smoother gives {want}"
        );
    }
}

#[test]
fn multiply_and_subtract_combine_two_sounds_sample_by_sample() {
    let scratch = Scratch::new("arith");
    let two = |kind: &str| {
        format!(
            "node a test.dc v=0.5\nnode b test.dc v=-0.4\nnode fx {kind}\nnode out audio.out\n\
             wire a.audio -> fx.a\nwire b.audio -> fx.b\nwire fx.audio -> out.audio\n"
        )
    };
    let out = scratch.render(&two("audio.multiply"), "0.01");
    assert!(out.iter().all(|s| (s + 0.2).abs() < 1e-7), "{}", out[0]);
    let out = scratch.render(&two("audio.subtract"), "0.01");
    assert!(out.iter().all(|s| (s - 0.9).abs() < 1e-7), "{}", out[0]);
    // A sound less itself is silence, exactly.
    let patch = "node a audio.saw freq=110 level=0.4\nnode fx audio.subtract\nnode out audio.out\n\
                 wire a.audio -> fx.a\nwire a.audio -> fx.b\nwire fx.audio -> out.audio\n";
    assert_eq!(peak(&scratch.render(patch, "0.1")), 0.0);
    // A tone times silence is silence: an unwired `b`.
    let patch = "node a audio.saw freq=110 level=0.4\nnode fx audio.multiply\nnode out audio.out\n\
                 wire a.audio -> fx.a\nwire fx.audio -> out.audio\n";
    assert_eq!(peak(&scratch.render(patch, "0.1")), 0.0);
}

/// The old engine's master limiter, `soft_limit`, at a
/// ceiling of `ceiling`, as written there.
fn old_soft_limit(sample: f32, ceiling: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    let knee_start = ceiling * 0.5;
    let mag = sample.abs();
    let sign = if sample < 0.0 { -1.0 } else { 1.0 };
    if mag <= knee_start {
        return sample;
    }
    if mag >= ceiling {
        return sign * ceiling;
    }
    let span = ceiling - knee_start;
    let over = mag - knee_start;
    let shaped = knee_start + span * (1.0 - 1.0 / (1.0 + over / span));
    (sign * shaped).clamp(-ceiling, ceiling)
}

#[test]
fn the_limiter_is_the_old_master_curve() {
    let scratch = Scratch::new("limiter");
    for ceiling in [0.999f32, 0.5] {
        let out = scratch.render(
            &through("test.ramp", &format!("audio.limiter ceiling={ceiling}")),
            "1",
        );
        for (n, got) in out[..48_000].iter().enumerate() {
            let x = -3.0 + 6.0 * n as f32 / 48_000.0;
            let want = old_soft_limit(x, ceiling);
            // The same f32 operations in the same order: bit for bit.
            assert_eq!(got.to_bits(), want.to_bits(), "{x} at ceiling {ceiling}");
        }
        assert!(peak(&out) <= ceiling);
    }
    // The old tests: quiet samples pass untouched, and what is not a
    // number or infinite becomes silence.
    let out = scratch.render(&through("test.wild", "audio.limiter"), "0.05");
    assert!(out.iter().all(|s| s.is_finite() && s.abs() <= 0.999));
    let out = scratch.render(
        &through("audio.sine freq=440 level=0.4", "audio.limiter"),
        "0.05",
    );
    let dry = scratch.render(
        "node src audio.sine freq=440 level=0.4\nnode out audio.out\nwire src.audio -> out.audio\n",
        "0.05",
    );
    assert_eq!(out, dry, "below half the ceiling nothing changes");
}

/// A tone on both sides through `audio.master`, and what it says of it.
fn mastered(tone: &str, master: &str) -> String {
    format!(
        "node a {tone}\nnode fx audio.master {master}\nnode out audio.out\nnode look ctl.probe\n\
         wire a.audio -> fx.audio\nwire fx.audio -> out.audio\n\
         wire fx.loudness -> look.a\nwire fx.down -> look.b\nwire fx.peak -> look.c\n"
    )
}

#[test]
fn a_master_says_how_loud_a_song_is_as_the_standard_does() {
    let scratch = Scratch::new("loudness");
    // ITU-R BS.1770: 997 Hz at full level on one side is -3.01 LUFS, so on both 0;
    // a tenth of that is 20 decibels less.
    let [loud, down, top, ..] =
        scratch.probe_after(&mastered("audio.sine freq=997 level=0.1", "ceiling=0"), "1");
    assert!((loud + 20.0).abs() < 0.1, "{loud} LUFS");
    assert!((top + 20.0).abs() < 0.1, "{top} dB at the most");
    assert_eq!(down, 0.0);
    // What is very low counts for less, what is high for more.
    let at = |hz: u32| {
        let tone = format!("audio.sine freq={hz} level=0.1");
        scratch.probe_after(&mastered(&tone, "ceiling=0"), "1")[0]
    };
    let (low, high) = (at(40), at(8000));
    assert!((low + 26.0).abs() < 0.6, "{low} LUFS at 40 Hz");
    assert!((high + 16.7).abs() < 0.3, "{high} LUFS at 8 kHz");
    // Silence is said, and is no number that is none.
    let quiet = scratch.probe_after(&mastered("audio.sine level=0", ""), "1");
    assert_eq!(quiet[0], -70.0);
}

#[test]
#[allow(clippy::disallowed_methods)] // Reads between the samples, as a converter does.
fn a_master_holds_the_loudest_under_its_ceiling_and_leaves_the_rest() {
    let scratch = Scratch::new("master");
    let through = |tone: &str, master: &str| scratch.render(&mastered(tone, master), "1");
    let dry = scratch.render(
        "node a audio.sine freq=440 level=0.5\nnode out audio.out\nwire a.audio -> out.audio\n",
        "1",
    );
    // Under the ceiling not a bit changes. (A render leaves out the 64 frames
    // it all comes later.)
    let wet = through("audio.sine freq=440 level=0.5", "");
    assert!(wet == dry, "a sound under the ceiling was changed");
    // Pushed 12 decibels up it stays under -1, and is a tone still: the sound
    // is turned down, not cut off.
    // A thousandth of a decibel is what the kind works a decibel out to.
    let ceiling = 0.891_354_f32;
    let loud = through("audio.sine freq=440 level=0.5", "gain=12");
    assert!(peak(&loud) <= ceiling, "{}", peak(&loud));
    let late = &loud[24_000..];
    assert!(peak(late) > ceiling * 0.98, "{}", peak(late));
    let gain = peak(late) / 0.5;
    let bent = (late.iter().zip(&dry[24_000..]))
        .map(|(a, b)| (a - b * gain).abs())
        .fold(0.0, f32::max);
    assert!(bent < 0.02, "{bent}");
    // Its peak is said as it was before that, and what is taken is what it is over.
    let [_, down, top, ..] =
        scratch.probe_after(&mastered("audio.sine freq=440 level=0.5", "gain=12"), "1");
    assert!((top - 5.98).abs() < 0.1, "{top} dB");
    assert!((top - down + 1.0).abs() < 0.2, "{down} dB down");
    // A tone whose peaks lie between two samples is held under it there too.
    let between = through("audio.sine freq=12000 level=1", "gain=6 ceiling=-1");
    assert!(peak(&between[24_000..]) <= ceiling);
    // And so is a cymbal, read half way between its samples.
    let bright = through("test.cymbal", "gain=6");
    let half_way = bright.windows(128).step_by(7).map(|near| {
        let part = |(n, s): (usize, &f32)| {
            let x = std::f32::consts::PI * (n as f32 - 63.5);
            s * x.sin() / x * (x / 128.0).cos().powi(2)
        };
        near.iter().enumerate().map(part).sum::<f32>()
    });
    let most = half_way.fold(0.0, |most: f32, s| most.max(s.abs()));
    assert!(most <= ceiling * 1.09, "{most}");
    // Whatever comes in, what comes out is a sound.
    let wild = through("test.wild", "gain=24");
    assert!(wild.iter().all(|s| s.is_finite() && s.abs() <= ceiling));
}

#[test]
fn a_song_beside_the_master_is_heard_as_loud_as_the_own() {
    let scratch = Scratch::new("against");
    let patch = |compare: &str| {
        format!(
            "node a audio.sine freq=440 level=0.1\nnode b audio.sine freq=660 level=0.8\n\
             node fx audio.master\nnode out audio.out\n{compare}\
             wire a.audio -> fx.audio\nwire b.audio -> fx.against\nwire fx.audio -> out.audio\n"
        )
    };
    // Until it is asked for, nothing of it is heard.
    let own = scratch.render(&patch(""), "1");
    let alone = scratch.render(&mastered("audio.sine freq=440 level=0.1", ""), "1");
    assert!(own == alone, "the song beside is heard");
    let turned = patch("node step test.step at=2\nwire step.value -> fx.compare\n");
    let heard = scratch.render(&turned, "3");
    // Eight times louder as it is, it comes about as loud as the own song.
    let after = peak(&heard[110_000..]);
    assert!((after - 0.1).abs() < 0.01, "{after}");
    // The way over is no step.
    let step = (heard.windows(2)).map(|w| (w[1] - w[0]).abs());
    assert!(step.fold(0.0, f32::max) < 0.02);
    // A soft one with high peaks is made louder only as far as it fits.
    let tight = turned
        .replace("level=0.1", "level=1")
        .replace("level=0.8", "level=0.5");
    let peaky = tight.replace("wire b.audio -> fx.against", "node p audio.sine freq=1 level=0.4\nnode m audio.mix\nwire b.audio -> m.a\nwire p.audio -> m.b\nwire m.audio -> fx.against");
    assert!(peak(&scratch.render(&peaky, "4")[100_000..]) <= 1.001);
    // With none beside, and half a second past its end, the own song is heard.
    let none = patch("set fx.compare 1\n").replace("wire b.audio -> fx.against\n", "");
    assert!(
        scratch.render(&none, "1") == alone,
        "the song was taken away"
    );
    let ends =
        "set fx.compare 1\nnode end test.step low=0.8 high=0 at=1\nwire end.value -> b.level\n";
    let heard = scratch.render(&patch(ends), "2");
    assert!(peak(&heard[50_000..70_000]) < 1.0e-4);
    let after = peak(&heard[76_000..]);
    assert!((after - 0.1).abs() < 0.01, "{after}");
}

#[test]
fn an_output_turns_down_mutes_without_a_click_and_meters_what_it_gives() {
    let scratch = Scratch::new("out");
    let tone =
        "node osc audio.sine freq=440 level=0.8\nnode out audio.out\nwire osc.audio -> out.audio\n";
    let full = scratch.render(tone, "1");
    let half = scratch.render(&tone.replace("audio.out", "audio.out volume=0.5"), "1");
    assert_eq!(full.len(), half.len());
    // The fader starts where it is set, and halves every sample exactly.
    for (a, b) in full.iter().zip(&half) {
        assert_eq!(*b, a * 0.5);
    }
    // Muted at about 0.5 s: silent 10 ms later, and no step larger than the tone
    // itself makes on the way down.
    let muting =
        format!("{tone}node step test.step low=0 high=1 at=0.5\nwire step.value -> out.mute\n");
    let heard = scratch.render(&muting, "1");
    // The step's own clock adds up blocks in floats, and reaches 0.5 s on
    // the block after the 375th.
    let at = 24_064;
    assert_eq!(&heard[..at], &full[..at]);
    let ramp = &heard[at - 1..at + 480];
    let steps = ramp
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0, f32::max);
    let tone_step = 0.8 * 2.0 * std::f32::consts::PI * 440.0 / 48_000.0;
    assert!(steps <= tone_step * 1.01, "a click of {steps}");
    let last = heard.iter().rposition(|s| *s != 0.0);
    assert!(
        heard[at + 480..].iter().all(|s| *s == 0.0),
        "not silent after the fade: {last:?}"
    );
    // The meter: a sine of 0.8 peaks at 0.8 and has an rms of 0.8 / √2, on
    // both sides of a mono output.
    let metered = format!(
        "{tone}node look ctl.probe\nwire out.peak_left -> look.a\nwire out.peak_right -> look.b\n\
         wire out.rms_left -> look.c\nwire out.rms_right -> look.d\n"
    );
    let [peak_l, peak_r, rms_l, rms_r] = scratch.probe(&metered);
    assert!(
        (peak_l - 0.8).abs() < 1e-3 && peak_r == peak_l,
        "{peak_l} {peak_r}"
    );
    let want = 0.8 / 2f32.sqrt();
    assert!(
        (rms_l - want).abs() < 5e-3 && rms_r == rms_l,
        "{rms_l} {rms_r}"
    );
    // Turned down, the meter shows what is heard.
    let quiet = metered.replace("node out audio.out", "node out audio.out volume=0.25");
    let [peak, _, rms, _] = scratch.probe(&quiet);
    assert!(
        (peak - 0.2).abs() < 1e-3 && (rms - want / 4.0).abs() < 2e-3,
        "{peak} {rms}"
    );
}

#[test]
fn text_lyrics_gives_the_line_that_is_sung() {
    let scratch = Scratch::new("lyrics");
    // A bar lasts a second.
    let sung = |lyrics: &str, seconds: &str| {
        let patch = scratch.0.join("song.oj");
        std::fs::write(
            &patch,
            format!(
                "node clock ctl.transport bpm=240\nnode words text.lyrics bars=1 lyrics=\"{lyrics}\"\n\
                 node say ctl.print\nwire words.line -> say.text\n"
            ),
        )
        .unwrap();
        let ran = Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("render")
            .arg(&patch)
            .args(["--seconds", seconds])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&ran.stdout);
        (said.lines())
            .filter_map(|line| line.split_once(" s  say: "))
            .map(|(at, words)| format!("{} {}", at.trim(), words.trim()))
            .collect::<Vec<_>>()
    };
    let song = "[Verse]\\nHello\\n\\n[ar: me]\\n99 red balloons\\n[4.3] [quietly] the [C#m7]si[G]de\\n[0:05][0:07]la la\\nend";
    assert_eq!(
        sung(song, "10"),
        [
            "0.000 Hello",
            "1.000 ",
            "2.000 99 red balloons",
            "3.500 the side",
            "5.000 la la",
            "8.000 end",
            "9.000 ",
        ]
    );
    // A chorus is sung as often as it says, and a verse in between does not end it.
    let marks: String = (1..=20).map(|bar| format!("[{}]", bar * 2)).collect();
    let often = sung(&format!("{marks}la\\n[3]verse"), "41");
    assert!(often.contains(&"1.000 la".into()), "{often:?}");
    assert_eq!(often[often.len() - 1], "40.000 ");

    // Which line it is, also of two that are the same.
    let row = |beat: &str| {
        scratch.probe(&format!(
            "node words text.lyrics bars=1 per_bar=1 lyrics=\"[Chorus]\\nla la\\nla la\\n\\nend\" position={beat}\n\
             node look ctl.probe\nwire words.row -> look.a\n"
        ))[0]
    };
    assert_eq!(
        ["0", "1", "2", "3", "9"].map(row),
        [2.0, 3.0, 0.0, 5.0, 0.0]
    );
}

#[test]
fn an_isolator_takes_a_band_out_and_leaves_the_rest() {
    let scratch = Scratch::new("isolator");
    // How loud a tone comes out, against how loud it went in.
    let through = |freq: f32, knobs: &str| {
        let out = scratch.render(
            &format!(
                "node tone audio.sine freq={freq}\nnode eq audio.isolator {knobs}\nnode out audio.out\n\
                 wire tone.audio -> eq.audio\nwire eq.audio -> out.audio\n"
            ),
            "0.6",
        );
        let plain = scratch.render(
            &format!(
                "node tone audio.sine freq={freq}\nnode out audio.out\nwire tone.audio -> out.audio\n"
            ),
            "0.6",
        );
        let loud = |all: &[f32]| {
            let late = &all[all.len() / 3..];
            (late.iter().map(|x| x * x).sum::<f32>() / late.len() as f32).sqrt()
        };
        loud(&out) / loud(&plain)
    };
    for freq in [
        40.0, 120.0, 250.0, 500.0, 1_000.0, 2_500.0, 6_000.0, 12_000.0,
    ] {
        let was = through(freq, "");
        assert!(
            (was - 1.0).abs() < 0.01,
            "{freq} Hz with every knob at 1: {was}"
        );
    }
    // (the knobs, a tone that is gone, a tone that stays)
    for (knobs, gone, stays) in [
        ("low=0", 60.0, 1_000.0),
        ("mid=0", 800.0, 40.0),
        ("high=0", 10_000.0, 100.0),
    ] {
        assert!(
            through(gone, knobs) < 0.02,
            "{knobs}: {}",
            through(gone, knobs)
        );
        assert!(
            (through(stays, knobs) - 1.0).abs() < 0.03,
            "{knobs}: {}",
            through(stays, knobs)
        );
    }
    assert!((through(60.0, "low=2") - 2.0).abs() < 0.03);
    // Whatever comes in, what goes out is a number.
    let out = scratch.render(
        "node wild test.wild\nnode eq audio.isolator\nnode out audio.out\nwire wild.audio -> eq.audio\nwire eq.audio -> out.audio\n",
        "0.1",
    );
    assert!(out.iter().all(|x| x.is_finite()));
}

#[test]
fn a_knob_of_an_isolator_turns_without_a_click() {
    let scratch = Scratch::new("isolator-knob");
    let out = scratch.render(
        "node one test.dc v=0.5\nnode knob test.step low=1 high=0 at=0.1\nnode eq audio.isolator\nnode out audio.out\n\
         wire one.audio -> eq.audio\nwire knob.value -> eq.low\nwire eq.audio -> out.audio\n",
        "0.2",
    );
    let late = &out[out.len() * 2 / 5..];
    let most = late
        .windows(3)
        .fold(0.0f32, |m, w| m.max((w[2] - w[0]).abs()));
    assert!(
        late[0].abs() > 0.4 && late.last().unwrap().abs() < 0.001,
        "{} {}",
        late[0],
        late.last().unwrap()
    );
    assert!(most < 0.003, "{most}");
}

/// The frequency of a tone, by where it crosses from below to above.
fn hertz_of(tone: &[f32]) -> f32 {
    let ups: Vec<f32> = (1..tone.len())
        .filter(|&i| tone[i - 1] < 0.0 && tone[i] >= 0.0)
        .map(|i| i as f32 - tone[i] / (tone[i] - tone[i - 1]))
        .collect();
    48_000.0 * (ups.len() - 1) as f32 / (ups[ups.len() - 1] - ups[0])
}

#[test]
fn a_voice_beside_the_note_is_put_on_it_without_a_click() {
    let scratch = Scratch::new("tune");
    // A 31 cents too high, C sharp 40 cents too low, A 45 cents too high in a high voice.
    for (sung, knobs, meant) in [
        (224.0, "", 220.0),
        (270.86, "", 277.18),
        (903.17, "", 880.0),
        (224.0, "amount=0", 224.0),
        (224.0, "amount=0.5", 221.99),
        // B flat is not in A minor, and 20 cents over it B is nearer than A.
        (235.80, "key=9 scale=2", 246.94),
    ] {
        let out = scratch.render(
            &through(
                &format!("audio.sine freq={sung}"),
                &format!("audio.tune {knobs}"),
            ),
            "1",
        );
        let heard = hertz_of(&out[24_000..]);
        // Two cents.
        assert!(
            (heard / meant - 1.0).abs() < 0.00116,
            "{sung} {knobs}: {heard}"
        );
        // No step bigger than the tone's own.
        let steepest = peak(&out) * std::f32::consts::TAU * heard / 48_000.0;
        let step = out[4_800..]
            .windows(2)
            .fold(0.0f32, |m, w| m.max((w[1] - w[0]).abs()));
        assert!(step < 1.1 * steepest, "{sung} {knobs}: {step} {steepest}");
    }
}

#[test]
fn a_voice_sings_only_the_keys_that_are_held() {
    let scratch = Scratch::new("tune-held");
    let out = scratch.render(
        "node one audio.sine freq=220\nnode keys test.pressed a=60 b=67\nnode fx audio.tune\nnode out audio.out\n\
         wire one.audio -> fx.audio\nwire keys.notes -> fx.notes\nwire fx.audio -> out.audio\n",
        "1",
    );
    // An A between them goes down to the G and not up to the C.
    let heard = hertz_of(&out[24_000..]);
    assert!((heard - 196.0).abs() < 0.3, "{heard}");
}

#[test]
fn a_tuned_voice_is_heard_at_once_and_stays_a_number() {
    let scratch = Scratch::new("tune-late");
    // What has no pitch goes through as it is, a tenth of a millisecond late.
    let out = scratch.render(&through("test.click", "audio.tune"), "0.1");
    let at = out.iter().position(|x| x.abs() > 0.5).unwrap();
    assert!(at <= 5, "{at}");
    let out = scratch.render(&through("test.wild", "audio.tune"), "0.2");
    assert!(out.iter().all(|x| x.is_finite()));
}
