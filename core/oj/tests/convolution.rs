//! `audio.convolution`, held to a direct convolution worked out here in
//! f64, sample by sample.

use std::path::PathBuf;

const RATE: u32 = 48_000;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-convolve-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    /// Render `nodes` hearing `input` for `seconds`, with `impulse` (for
    /// each frame one sample per channel) kept as the bytes of the node
    /// `conv`'s `impulse`.
    fn render(
        &self,
        nodes: &str,
        impulse: Option<(&[f32], u16)>,
        input: (&[f32], usize),
        seconds: f32,
    ) -> oj::Rendered {
        let path = self.0.join("conv.oj");
        let mut text = nodes.to_string();
        if let Some((samples, channels)) = impulse {
            let bytes = oj::wav::bytes(samples, channels, RATE).unwrap();
            let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &bytes).unwrap();
            text.push_str(&format!(
                "set conv.impulse blob:{}:ir.wav\n",
                oj::hash::hex(&hash)
            ));
        }
        std::fs::write(&path, text).unwrap();
        let loaded = oj::load(&path, &[]).unwrap();
        let sound = oj::wav::Sound {
            samples: input.0.to_vec(),
            channels: input.1,
            rate: RATE,
        };
        let rendered = oj::render_hearing(&loaded, seconds, RATE, Some(&sound)).unwrap();
        assert!(rendered.faults.is_empty(), "{:?}", rendered.faults);
        rendered
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Noise from -0.5 to 0.5 that never repeats, from `seed`.
fn noise(samples: usize, seed: u32) -> Vec<f32> {
    let mut seed = seed;
    (0..samples)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5
        })
        .collect()
}

/// An impulse of `frames` frames of `channels`: noise that dies away.
fn impulse(frames: usize, channels: usize, seed: u32) -> Vec<f32> {
    let mut h = noise(frames * channels, seed);
    for (i, h) in h.iter_mut().enumerate() {
        *h *= 0.995f32.powi((i / channels) as i32);
    }
    h
}

/// Channel `c` of interleaved samples.
fn channel(samples: &[f32], channels: usize, c: usize) -> Vec<f64> {
    samples
        .iter()
        .skip(c)
        .step_by(channels)
        .map(|s| *s as f64)
        .collect()
}

/// The first `frames` frames of `x` convolved with `h`, directly.
fn direct(x: &[f64], h: &[f64], frames: usize) -> Vec<f64> {
    (0..frames)
        .map(|n| {
            (0..h.len().min(n + 1))
                .map(|k| h[k] * x.get(n - k).copied().unwrap_or(0.0))
                .sum()
        })
        .collect()
}

/// The largest difference between `got` and `want`. A sample that is not
/// a number, or is infinite, fails.
fn worst(got: &[f64], want: &[f64]) -> f64 {
    assert_eq!(got.len(), want.len());
    got.iter()
        .zip(want)
        .enumerate()
        .fold(0.0, |most, (i, (g, w))| {
            let off = (g - w).abs();
            assert!(off.is_finite(), "frame {i}: {g} for {w}");
            most.max(off)
        })
}

fn patch(input: &str, conv: &str) -> String {
    format!(
        "node mic audio.in\nnode conv audio.convolution {conv}\nnode out audio.out\n\
         wire mic.{input} -> conv.audio\nwire conv.audio -> out.audio\n"
    )
}

#[test]
fn a_short_impulse_gives_the_direct_convolution_to_within_1e_5() {
    let scratch = Scratch::new("direct");
    let frames = RATE as usize / 2;
    // Longer than one partition, and not a whole number of them.
    let h = impulse(700, 1, 7);
    let x = noise(frames, 1);
    let rendered = scratch.render(&patch("audio", ""), Some((&h, 1)), (&x, 1), 0.5);
    // The render lines the sound up: what comes out a partition late is
    // left out at its start.
    assert_eq!(rendered.latency, 256);
    let want = direct(&channel(&x, 1, 0), &channel(&h, 1, 0), frames);
    let got = channel(&rendered.samples, rendered.channels, 0);
    let error = worst(&got, &want);
    let peak = want.iter().fold(0.0f64, |m, s| m.max(s.abs()));
    assert!(error < 1e-5, "off by {error} at a peak of {peak}");
    assert!(peak > 1.0, "the impulse is heard: {peak}");
}

#[test]
fn silence_between_two_sounds_leaves_the_convolution_exact() {
    let scratch = Scratch::new("gap");
    let frames = RATE as usize;
    let h = impulse(3_000, 1, 5);
    // Two bursts, the second long after the first one's tail has ended.
    let mut x = vec![0.0; frames];
    x[300..1_500].copy_from_slice(&noise(1_200, 2));
    x[30_100..31_000].copy_from_slice(&noise(900, 3));
    let rendered = scratch.render(&patch("audio", ""), Some((&h, 1)), (&x, 1), 1.0);
    let want = direct(&channel(&x, 1, 0), &channel(&h, 1, 0), frames);
    let got = channel(&rendered.samples, rendered.channels, 0);
    let error = worst(&got, &want);
    assert!(error < 1e-5, "off by {error}");
    // Up to the block of 256 frames that the second burst starts in.
    assert!(
        got[8_000..29_952].iter().all(|s| *s == 0.0),
        "silence in between is silence"
    );
}

#[test]
fn stereo_takes_each_side_of_the_impulse_and_mono_hears_both() {
    let scratch = Scratch::new("stereo");
    let frames = RATE as usize / 4;
    let h = impulse(300, 2, 9);
    let (hl, hr) = (channel(&h, 2, 0), channel(&h, 2, 1));
    // Stereo in: each side through its own side of the impulse.
    let x = noise(2 * frames, 3);
    let rendered = scratch.render(&patch("stereo", ""), Some((&h, 2)), (&x, 2), 0.25);
    assert_eq!(rendered.channels, 2);
    for (c, side) in [&hl, &hr].into_iter().enumerate() {
        let want = direct(&channel(&x, 2, c), side, frames);
        let error = worst(&channel(&rendered.samples, 2, c), &want);
        assert!(error < 1e-5, "side {c} off by {error}");
    }
    // Mono in: the mean of the two sides.
    let x = noise(frames, 5);
    let rendered = scratch.render(&patch("audio", ""), Some((&h, 2)), (&x, 1), 0.25);
    let mean: Vec<f64> = hl.iter().zip(&hr).map(|(l, r)| 0.5 * (l + r)).collect();
    let want = direct(
        &x.iter().map(|s| *s as f64).collect::<Vec<_>>(),
        &mean,
        frames,
    );
    let error = worst(&channel(&rendered.samples, rendered.channels, 0), &want);
    assert!(error < 1e-5, "mono off by {error}");
}

#[test]
fn mix_blends_the_sound_with_its_convolution_and_no_impulse_gives_nothing_wet() {
    let scratch = Scratch::new("mix");
    let frames = RATE as usize / 4;
    let h = impulse(400, 1, 11);
    let x = noise(frames, 13);
    // At mix 0 the sound passes untouched: late by a partition inside, and
    // lined up again by the render.
    let dry = scratch.render(&patch("audio", "mix=0"), Some((&h, 1)), (&x, 1), 0.25);
    assert_eq!(channel(&dry.samples, dry.channels, 0), channel(&x, 1, 0));
    // Half and half, the wet half at level 2.
    let both = scratch.render(
        &patch("audio", "mix=0.5 level=2"),
        Some((&h, 1)),
        (&x, 1),
        0.25,
    );
    let wet = direct(&channel(&x, 1, 0), &channel(&h, 1, 0), frames);
    let want: Vec<f64> = wet
        .iter()
        .zip(&x)
        .map(|(w, x)| 0.5 * *x as f64 + w)
        .collect();
    let error = worst(&channel(&both.samples, both.channels, 0), &want);
    assert!(error < 1e-5, "mixed off by {error}");
    // No impulse: nothing wet.
    let none = scratch.render(&patch("audio", ""), None, (&x, 1), 0.25);
    assert!(none.samples.iter().all(|s| *s == 0.0));
}

#[test]
fn a_side_that_goes_and_comes_back_starts_from_silence() {
    let scratch = Scratch::new("sides");
    let path = scratch.0.join("conv.oj");
    let h = impulse(700, 1, 17);
    let bytes = oj::wav::bytes(&h, 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &bytes).unwrap();
    let set = format!("set conv.impulse blob:{}:ir.wav\n", oj::hash::hex(&hash));
    let load = |input: &str| {
        std::fs::write(&path, format!("{}{set}", patch(input, ""))).unwrap();
        let loaded = oj::load(&path, &[]).unwrap();
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        (program, loaded.library)
    };
    // Stereo, then only the left side for less than the impulse is long,
    // then stereo again.
    let (gone, back, end) = (9_600, 9_920, 14_720);
    let x = noise(2 * end, 19);
    let (program, library) = load("stereo");
    let mut store = oj::blobs::Store::beside(&path);
    let mut player = oj::play::Player::new(program, &library, RATE).unwrap();
    assert!(player.stock(&mut store).is_empty());
    player.prime();
    let mut right = Vec::new();
    while player.done() < end {
        let at = player.done();
        if at == gone || at == back {
            let (program, library) = load(if at == gone { "audio" } else { "stereo" });
            player
                .swap_stocked(program, &library, Some(&mut store))
                .unwrap();
        }
        let block = &mut player.sandbox.input;
        block.channels = 2;
        block.samples.clear();
        block
            .samples
            .extend_from_slice(&x[2 * at..2 * (at + oj::BLOCK)]);
        player.advance(oj::BLOCK, &mut |_, _| {});
        let sandbox = &mut player.sandbox;
        if at >= back {
            right.extend(channel(&sandbox.output, sandbox.channels, 1));
        }
        sandbox.output.clear();
    }
    // What the right side heard before it went is not heard again: from
    // its return on, its sound is the convolution of what came since,
    // a partition late.
    let mut since = channel(&x, 2, 1);
    since[..back].fill(0.0);
    let want = direct(&since, &channel(&h, 1, 0), end);
    let want: Vec<f64> = want[back - 256..end - 256].to_vec();
    let error = worst(&right, &want);
    assert!(error < 1e-5, "off by {error}");
}

#[test]
fn an_impulse_is_read_at_the_rate_the_patch_runs_at_after_it_changes() {
    let scratch = Scratch::new("new-rate");
    // One click 10 ms in, at 48 kHz.
    let mut h = vec![0.0f32; 960];
    h[480] = 1.0;
    let path = scratch.0.join("conv.oj");
    let bytes = oj::wav::bytes(&h, 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &bytes).unwrap();
    let text = format!(
        "{}set conv.impulse blob:{}:ir.wav\n",
        patch("audio", ""),
        oj::hash::hex(&hash)
    );
    std::fs::write(&path, text).unwrap();
    let loaded = oj::load(&path, &[]).unwrap();
    // How late a click comes out, at 96 kHz, in a patch that started at
    // `first` Hz.
    let echo = |first: u32| -> usize {
        let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
        let mut player = oj::play::Player::new(program, &loaded.library, first).unwrap();
        let mut store = oj::blobs::Store::beside(&path);
        assert!(player.stock(&mut store).is_empty());
        player.prime();
        let run = |player: &mut oj::play::Player, click: bool, frames: usize| {
            for n in 0..frames / oj::BLOCK {
                let block = &mut player.sandbox.input;
                block.channels = 1;
                block.samples.clear();
                block.samples.resize(oj::BLOCK, 0.0);
                block.samples[0] = if click && n == 0 { 1.0 } else { 0.0 };
                player.advance(oj::BLOCK, &mut |_, _| {});
            }
        };
        run(&mut player, false, 9_600);
        player.set_sample_rate(96_000);
        run(&mut player, false, 9_600);
        player.sandbox.output.clear();
        run(&mut player, true, 4_096);
        let channels = player.sandbox.channels;
        let out = &player.sandbox.output;
        let at = out.iter().step_by(channels).position(|s| s.abs() > 0.5);
        at.expect("the click comes out")
    };
    assert_eq!(
        echo(RATE),
        echo(96_000),
        "the impulse is read at 48 kHz still"
    );
}

#[test]
fn a_tail_heard_at_one_rate_is_not_played_on_at_another() {
    let scratch = Scratch::new("tail-rate");
    // A click 10 ms in, at 48 kHz: what comes in rings for that long.
    let mut h = vec![0.0f32; 960];
    h[480] = 1.0;
    let path = scratch.0.join("conv.oj");
    let bytes = oj::wav::bytes(&h, 1, RATE).unwrap();
    let hash = oj::blobs::put_in(&oj::blobs::own_dir(&path), &bytes).unwrap();
    let text = format!(
        "{}set conv.impulse blob:{}:ir.wav\n",
        patch("audio", "mix=1"),
        oj::hash::hex(&hash)
    );
    std::fs::write(&path, text).unwrap();
    let loaded = oj::load(&path, &[]).unwrap();
    let program = oj_core::compile(&loaded.patch, &loaded.library.specs()).unwrap();
    let mut player = oj::play::Player::new(program, &loaded.library, RATE).unwrap();
    let mut store = oj::blobs::Store::beside(&path);
    assert!(player.stock(&mut store).is_empty());
    player.prime();
    let run = |player: &mut oj::play::Player, click_in: Option<usize>, frames: usize| {
        for n in 0..frames / oj::BLOCK {
            let block = &mut player.sandbox.input;
            block.channels = 1;
            block.samples.clear();
            block.samples.resize(oj::BLOCK, 0.0);
            if click_in == Some(n) {
                block.samples[0] = 1.0;
            }
            player.advance(oj::BLOCK, &mut |_, _| {});
        }
    };
    run(&mut player, None, 9_600);
    // A click comes in just before the rate changes: its echo is still to
    // come, at 48 kHz, when the patch moves to 96 kHz.
    run(&mut player, Some(0), oj::BLOCK);
    player.set_sample_rate(96_000);
    player.sandbox.output.clear();
    run(&mut player, None, 9_600);
    let loudest = player
        .sandbox
        .output
        .iter()
        .fold(0.0f32, |m, s| m.max(s.abs()));
    assert!(loudest < 1e-6, "sound of the old rate played on: {loudest}");
}
