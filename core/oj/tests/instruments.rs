//! The instrument kinds ported from the old engine (`crates/ojinstrument`),
//! measured on what `oj render` writes and compared with the old algorithms,
//! which are written out again here as they were.
#![allow(clippy::disallowed_methods)] // The references use std's maths, as the old crates used libm.

use std::path::PathBuf;
use std::process::Command;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir =
            std::env::temp_dir().join(format!("oj-instruments-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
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

    /// Write `patch`, keep each `(file, node.port)` as stored bytes for it,
    /// render it for `seconds` and return the samples, one channel or two
    /// side by side.
    fn render(&self, patch: &str, blobs: &[(&PathBuf, &str)], seconds: &str) -> Vec<f32> {
        let file = self.0.join("patch.oj");
        let _ = std::fs::remove_file(self.0.join("patch.oj.log"));
        std::fs::write(&file, patch).unwrap();
        for (bytes, port) in blobs {
            let ran = oj(&[
                "blob",
                "add",
                &file.display().to_string(),
                &bytes.display().to_string(),
                port,
            ]);
            assert!(ran.0, "{}", ran.1);
        }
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

    /// Write a WAV file into the folder and return its path.
    fn wav(&self, name: &str, wav: &Wav) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, wav.bytes()).unwrap();
        path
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
        .env("OJ_BLOBS", "")
        .output()
        .expect("oj runs");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

const SOURCES: [(&str, &str, &str); 2] = [
    // `count` notes at once from `key` up, played at `on` seconds with
    // `velocity` and let go at `off`. A second chord the same way with `key2`.
    (
        "test.notes",
        "kind test.notes\n\
         in key value default=60 min=0 max=127\nin count value default=1 min=0 max=40\n\
         in velocity value default=1 min=0 max=1\nin on value default=0 min=0 max=100\n\
         in off value default=100 min=0 max=100\n\
         in key2 value default=60 min=0 max=127\nin count2 value default=0 min=0 max=40\n\
         in on2 value default=0 min=0 max=100\nin off2 value default=100 min=0 max=100\n\
         out notes event note\n",
        "pub struct State { n: u32 }\n\
         pub fn process(s: &mut State, p: &Ports) {\n\
         \x20   let rate = p.sample_rate;\n\
         \x20   for frame in 0..p.frames {\n\
         \x20       let n = s.n + frame as u32;\n\
         \x20       for (key, count, on, off) in [(IN_KEY, IN_COUNT, IN_ON, IN_OFF), (IN_KEY2, IN_COUNT2, IN_ON2, IN_OFF2)] {\n\
         \x20           let (on, off) = ((p.value(on) * rate) as u32, (p.value(off) * rate) as u32);\n\
         \x20           for k in 0..p.value(count) as u32 {\n\
         \x20               let key = (p.value(key) as u32 + k) as u8;\n\
         \x20               if n == on { p.emit(OUT_NOTES, Event::note_on(frame, key, p.value(IN_VELOCITY))); }\n\
         \x20               if n == off { p.emit(OUT_NOTES, Event::note_off(frame, key)); }\n\
         \x20           }\n\
         \x20       }\n\
         \x20   }\n\
         \x20   s.n += p.frames as u32;\n\
         }\n",
    ),
    // A value that is `low` until `at` seconds, then `high`.
    (
        "test.step",
        "kind test.step\nin low value default=0\nin high value default=1\nin at value default=0.5\nout value value\n",
        "pub struct State { t: f32 }\npub fn process(s: &mut State, p: &Ports) {\n    let v = if s.t < p.value(IN_AT) { p.value(IN_LOW) } else { p.value(IN_HIGH) };\n    p.set(OUT_VALUE, v);\n    s.t += p.seconds();\n}\n",
    ),
];

/// A WAV file to write: interleaved samples, and the unity key and the loop
/// of a `smpl` chunk.
struct Wav {
    channels: u16,
    rate: u32,
    samples: Vec<f32>,
    float: bool,
    unity: Option<(u32, f32)>,
    /// First and last frame of a loop.
    looped: Option<(u32, u32)>,
}

impl Wav {
    fn mono(rate: u32, samples: Vec<f32>) -> Wav {
        Wav {
            channels: 1,
            rate,
            samples,
            float: true,
            unity: None,
            looped: None,
        }
    }

    fn bytes(&self) -> Vec<u8> {
        let mut data = Vec::new();
        for s in &self.samples {
            if self.float {
                data.extend_from_slice(&s.to_le_bytes());
            } else {
                data.extend_from_slice(&((s * 32767.0).round() as i16).to_le_bytes());
            }
        }
        let width: u16 = if self.float { 4 } else { 2 };
        let mut fmt = Vec::new();
        fmt.extend_from_slice(&(if self.float { 3u16 } else { 1 }).to_le_bytes());
        fmt.extend_from_slice(&self.channels.to_le_bytes());
        fmt.extend_from_slice(&self.rate.to_le_bytes());
        fmt.extend_from_slice(&(self.rate * (width * self.channels) as u32).to_le_bytes());
        fmt.extend_from_slice(&(width * self.channels).to_le_bytes());
        fmt.extend_from_slice(&(width * 8).to_le_bytes());
        let mut body = b"WAVE".to_vec();
        let mut chunk = |name: &[u8], bytes: &[u8]| {
            body.extend_from_slice(name);
            body.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            body.extend_from_slice(bytes);
        };
        chunk(b"fmt ", &fmt);
        if self.unity.is_some() || self.looped.is_some() {
            let (unity, cents) = self.unity.unwrap_or((60, 0.0));
            let mut smpl = Vec::new();
            let loops = self.looped.is_some() as u32;
            let fraction = (cents as f64 * 4_294_967_296.0) as u32;
            for v in [
                0,
                0,
                1_000_000_000 / self.rate,
                unity,
                fraction,
                0,
                0,
                loops,
                0,
            ] {
                smpl.extend_from_slice(&v.to_le_bytes());
            }
            if let Some((first, last)) = self.looped {
                for v in [0, 0, first, last, 0, 0] {
                    smpl.extend_from_slice(&v.to_le_bytes());
                }
            }
            chunk(b"smpl", &smpl);
        }
        chunk(b"data", &data);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        file
    }
}

/// The largest absolute sample.
fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |most, s| most.max(s.abs()))
}

/// Left and right of a stereo render.
fn sides(out: &[f32]) -> (Vec<f32>, Vec<f32>) {
    out.as_chunks::<2>().0.iter().map(|f| (f[0], f[1])).unzip()
}

/// Frequency from the upward zero crossings, between the first and the last.
fn pitch(samples: &[f32], rate: f32) -> f32 {
    let ups: Vec<usize> = samples
        .windows(2)
        .enumerate()
        .filter(|(_, w)| w[0] <= 0.0 && w[1] > 0.0)
        .map(|(i, _)| i)
        .collect();
    let (first, last) = (ups[0], *ups.last().unwrap());
    (ups.len() - 1) as f32 * rate / (last - first) as f32
}

/// A sine of `cycles_per_frame` for `frames` frames at `level`.
fn sine(frames: usize, cycles_per_frame: f64, level: f32) -> Vec<f32> {
    (0..frames)
        .map(|i| level * (2.0 * std::f64::consts::PI * cycles_per_frame * i as f64).sin() as f32)
        .collect()
}

// ---------------------------------------------------------------------------
// The old sampler (`crates/ojinstrument/src/{sampler,adsr,voice}.rs`), one
// zone, as it was written: f32 throughout, libm's powf and expf.
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Idle,
    Attack,
    Decay,
    Sustain,
    Release,
}

#[derive(Clone, Copy)]
struct OldAdsr {
    stage: Stage,
    level: f32,
    attack_inc: f32,
    decay_inc: f32,
    sustain: f32,
    release_coeff: f32,
}

impl OldAdsr {
    fn new(sr: f32, attack: f32, decay: f32, sustain: f32, release: f32) -> OldAdsr {
        let inc_for = |time: f32| {
            if time <= 0.0 {
                1.0
            } else {
                1.0 / (time * sr).max(1.0)
            }
        };
        OldAdsr {
            stage: Stage::Idle,
            level: 0.0,
            attack_inc: inc_for(attack),
            decay_inc: inc_for(decay) * (1.0 - sustain.clamp(0.0, 1.0)).max(0.0),
            sustain,
            release_coeff: if release <= 0.0 {
                0.0
            } else {
                (-1.0 / (release * sr).max(1.0)).exp()
            },
        }
    }

    fn tick(&mut self) -> f32 {
        match self.stage {
            Stage::Idle => self.level = 0.0,
            Stage::Attack => {
                self.level += self.attack_inc;
                if self.level >= 1.0 {
                    self.level = 1.0;
                    self.stage = Stage::Decay;
                }
            }
            Stage::Decay => {
                self.level -= self.decay_inc;
                if self.level <= self.sustain {
                    self.level = self.sustain;
                    self.stage = Stage::Sustain;
                }
            }
            Stage::Sustain => self.level = self.sustain,
            Stage::Release => {
                self.level *= self.release_coeff;
                if self.level <= 1.0e-4 {
                    self.level = 0.0;
                    self.stage = Stage::Idle;
                }
            }
        }
        self.level
    }
}

#[derive(Clone, Copy)]
struct OldVoice {
    note: u8,
    stamp: u64,
    active: bool,
    /// The old voice kept this in f32, which drifts: by 4,000 frames into
    /// a sample it is a few hundredths of a frame off, enough for a 0.02
    /// difference on a loud high tone. The new kind keeps it in f64, and so
    /// does this reference; the step is still the old f32 one.
    pos: f64,
    inc: f32,
    env: OldAdsr,
    amp: f32,
    lp: [f32; 2],
    coef: f32,
}

/// The old sampler with its envelope `adsr`, gain `gain`, playing `left`
/// and `right` recorded at `rate` with root `root`, through `frames` frames
/// at 48 kHz with these note events: `(frame, key, velocity)`, a velocity
/// of 0 letting go.
#[allow(clippy::too_many_arguments)]
fn old_sampler(
    left: &[f32],
    right: &[f32],
    rate: f32,
    root: f32,
    adsr: (f32, f32, f32, f32),
    gain: f32,
    notes: &[(usize, u8, f32)],
    frames: usize,
) -> (Vec<f32>, Vec<f32>) {
    let sr = 48_000.0f32;
    let fresh = OldVoice {
        note: 0,
        stamp: 0,
        active: false,
        pos: 0.0,
        inc: 0.0,
        env: OldAdsr::new(sr, adsr.0, adsr.1, adsr.2, adsr.3),
        amp: 0.0,
        lp: [0.0; 2],
        coef: 1.0,
    };
    let mut voices = [fresh; 16];
    let mut stamp = 0u64;
    let (mut out_l, mut out_r) = (vec![0.0f32; frames], vec![0.0f32; frames]);
    let n = left.len();
    let at = |pcm: &[f32], i: usize, frac: f32| {
        if i + 1 < n {
            pcm[i] * (1.0 - frac) + pcm[i + 1] * frac
        } else if i < n {
            pcm[i]
        } else {
            0.0
        }
    };
    let flush = |x: f32| if x.abs() < 1.0e-30 { 0.0 } else { x };
    for f in 0..frames {
        for &(frame, key, velocity) in notes.iter().filter(|e| e.0 == f) {
            if velocity > 0.0 {
                let slot = match voices.iter().position(|v| !v.active) {
                    Some(free) => free,
                    None => {
                        let mut oldest = 0;
                        for (i, v) in voices.iter().enumerate() {
                            if v.stamp <= voices[oldest].stamp {
                                oldest = i;
                            }
                        }
                        oldest
                    }
                };
                let v = &mut voices[slot];
                *v = fresh;
                v.note = key;
                v.stamp = stamp;
                stamp += 1;
                v.active = true;
                v.inc = 2.0f32.powf((key as f32 - root) / 12.0) * (rate / sr);
                v.amp = velocity;
                let cutoff = 500.0 * 2.0f32.powf(velocity * 7.0);
                v.coef = (1.0 - (-2.0 * std::f32::consts::PI * cutoff / sr).exp()).clamp(0.0, 1.0);
                v.env.stage = Stage::Attack;
                let _ = frame;
            } else {
                let mut best: Option<usize> = None;
                for (i, v) in voices.iter().enumerate() {
                    if v.active && v.note == key && best.is_none_or(|b| v.stamp > voices[b].stamp) {
                        best = Some(i);
                    }
                }
                if let Some(i) = best {
                    if voices[i].env.stage != Stage::Idle {
                        voices[i].env.stage = Stage::Release;
                    }
                }
            }
        }
        for v in voices.iter_mut().filter(|v| v.active) {
            let g = v.env.tick();
            let i = v.pos as usize;
            let frac = (v.pos - i as f64) as f32;
            v.lp[0] = flush(v.lp[0] + v.coef * (at(left, i, frac) - v.lp[0]));
            v.lp[1] = flush(v.lp[1] + v.coef * (at(right, i, frac) - v.lp[1]));
            out_l[f] += v.lp[0] * g * v.amp * gain;
            out_r[f] += v.lp[1] * g * v.amp * gain;
            v.pos += v.inc as f64;
            if v.pos >= n as f64 && v.env.stage != Stage::Idle {
                v.env.stage = Stage::Release;
            }
            if v.env.stage == Stage::Idle {
                v.active = false;
            }
        }
    }
    (out_l, out_r)
}

/// The largest difference between two runs of samples.
fn apart(a: &[f32], b: &[f32]) -> f32 {
    a.iter()
        .zip(b)
        .fold(0.0f32, |most, (x, y)| most.max((x - y).abs()))
}

fn sampler_patch(sampler: &str, notes: &str) -> String {
    format!(
        "node keys test.notes {notes}\nnode smp audio.sampler {sampler}\nnode out audio.out\n\
         wire keys.notes -> smp.notes\nwire smp.audio -> out.audio\n"
    )
}

#[test]
fn a_sampler_plays_its_sample_at_the_root_as_the_old_one_did() {
    // The old test `sampler_plays_resolved_asset_at_root_pitch`
    // (crates/ojinstrument/tests/golden_render.rs): 64 frames of a sine,
    // played at its root with gain 1, attack 0, decay 0 and sustain 1, come
    // back as they went in (it allowed 0.05 for the engine's limiter), and
    // fall silent past the end.
    let scratch = Scratch::new("root");
    let pcm = sine(64, 1.0 / 16.0, 0.8);
    let file = scratch.wav("tone.wav", &Wav::mono(48_000, pcm.clone()));
    let out = scratch.render(
        &sampler_patch(
            "root1=60 attack=0 decay=0 sustain=1 level=1",
            "key=60 velocity=1",
        ),
        &[(&file, "smp.zone1")],
        "0.01",
    );
    let (l, r) = sides(&out);
    assert_eq!(l, r, "a mono sample is in the middle");
    let matched = pcm
        .iter()
        .zip(&l)
        .filter(|(want, got)| (*want - *got).abs() < 0.05)
        .count();
    assert!(matched >= pcm.len() - 2, "matched {matched} of 64");
    assert!(peak(&l[64 + 8..]) < 1e-2, "silent past the end");
    // And sample for sample against the old algorithm itself.
    let (old, _) = old_sampler(
        &pcm,
        &pcm,
        48_000.0,
        60.0,
        (0.0, 0.0, 1.0, 0.12),
        1.0,
        &[(0, 60, 1.0)],
        l.len(),
    );
    assert!(apart(&l, &old) < 1e-6, "{}", apart(&l, &old));
}

#[test]
fn a_sampler_matches_the_old_one_note_for_note() {
    // A stereo sample at 44.1 kHz, the old default envelope and gain, notes
    // up and down from the root at three velocities, overlapping, one of
    // them let go before its end and one played again while it sounds.
    let scratch = Scratch::new("old");
    let frames = 30_000;
    let left = sine(frames, 220.0 / 44_100.0, 0.7);
    let right: Vec<f32> = sine(frames, 331.0 / 44_100.0, 0.5)
        .iter()
        .enumerate()
        .map(|(i, s)| s * (1.0 - i as f32 / frames as f32))
        .collect();
    let interleaved: Vec<f32> = left
        .iter()
        .zip(&right)
        .flat_map(|(l, r)| [*l, *r])
        .collect();
    let file = scratch.wav(
        "pair.wav",
        &Wav {
            channels: 2,
            rate: 44_100,
            samples: interleaved,
            float: true,
            unity: Some((57, 0.0)),
            looped: None,
        },
    );
    // Velocity travels as a 16-bit number, so the old one is given the same.
    let vel = |v: f32| ((v * 65535.0 + 0.5) as u32) as f32 / 65535.0;
    let patch = "node a test.notes key=64 velocity=0.4 on=0.01 off=0.2 key2=50 count2=1 on2=0.05 off2=0.4\n\
                 node b test.notes key=64 velocity=0.9 on=0.1 off=0.3 key2=57 count2=1 on2=0.25 off2=0.5\n\
                 node smp audio.sampler\nnode out audio.out\n";
    // One events input takes one wire, so the two note sources are two
    // samplers whose sum is compared with two old ones.
    let patch = format!(
        "{patch}node smp2 audio.sampler\nnode mix audio.mix\n\
         wire a.notes -> smp.notes\nwire b.notes -> smp2.notes\n\
         wire smp.audio -> mix.a\nwire smp2.audio -> mix.b\nwire mix.audio -> out.audio\n"
    );
    // audio.mix is mono, so the samplers give one channel: the old engine's
    // left lane for a mono reader was the left channel, the new one mixes
    // both. Compare the mix with the mean of the old sides.
    let out = scratch.render(
        &patch,
        &[(&file, "smp.zone1"), (&file, "smp2.zone1")],
        "0.6",
    );
    let at = |s: f32| (s * 48_000.0) as usize;
    let first = [
        (at(0.01), 64, vel(0.4)),
        (at(0.2), 64, 0.0),
        (at(0.05), 50, vel(0.4)),
        (at(0.4), 50, 0.0),
    ];
    let second = [
        (at(0.1), 64, vel(0.9)),
        (at(0.3), 64, 0.0),
        (at(0.25), 57, vel(0.9)),
        (at(0.5), 57, 0.0),
    ];
    let mut want = vec![0.0f32; out.len()];
    for notes in [&first, &second] {
        let (l, r) = old_sampler(
            &left,
            &right,
            44_100.0,
            57.0,
            (0.005, 0.08, 0.7, 0.12),
            0.8,
            notes,
            out.len(),
        );
        for (w, (l, r)) in want.iter_mut().zip(l.iter().zip(&r)) {
            *w += (l + r) * 0.5;
        }
    }
    let worst = apart(&out, &want);
    // The pitch ratio of the old one is an f32 from libm's powf, the new
    // kind's an f64 from its own exp2: a few parts in ten million.
    assert!(worst < 1e-5, "differs from the old sampler by {worst}");
    assert!(peak(&out) > 0.2);
}

#[test]
fn a_sampler_pitches_from_the_root_and_chooses_the_nearest_zone() {
    let scratch = Scratch::new("zones");
    // Zone 1 is a 220 Hz sine with its root at 57 (A3); zone 2 a 440 Hz
    // sine whose file says 69 (A4) in its smpl chunk, 20 cents sharp.
    let low = scratch.wav(
        "low.wav",
        &Wav::mono(48_000, sine(48_000, 220.0 / 48_000.0, 0.5)),
    );
    let mut high = Wav::mono(48_000, sine(48_000, 440.0 / 48_000.0, 0.5));
    high.unity = Some((69, 0.2));
    let high = scratch.wav("high.wav", &high);
    let blobs = [(&low, "smp.zone1"), (&high, "smp.zone2")];
    let heard = |key: u32| {
        let out = scratch.render(
            &sampler_patch("root1=57 sustain=1", &format!("key={key}")),
            &blobs,
            "0.5",
        );
        pitch(&sides(&out).0[2_000..], 48_000.0)
    };
    // 62 is 5 above 57 and 7.2 below 69.2: zone 1, pitched up a fourth.
    let want = 220.0 * 2f32.powf(5.0 / 12.0);
    assert!((heard(62) - want).abs() < 0.5, "{} for {want}", heard(62));
    // 64 is 7 above 57 and 5.2 below 69.2: zone 2, a 440 Hz sine whose root
    // is 69.2, so 64 is 5.2 semitones down.
    let want = 440.0 * 2f32.powf(-5.2 / 12.0);
    assert!((heard(64) - want).abs() < 0.5, "{} for {want}", heard(64));
    // An octave above the top root is still zone 2.
    let want = 440.0 * 2f32.powf((81.0 - 69.2) / 12.0);
    assert!((heard(81) - want).abs() < 1.0, "{} for {want}", heard(81));
    // `transpose` moves the note before the zone is chosen.
    let out = scratch.render(
        &sampler_patch("root1=57 sustain=1 transpose=-12", "key=69"),
        &blobs,
        "0.5",
    );
    assert!((pitch(&sides(&out).0[2_000..], 48_000.0) - 220.0).abs() < 0.5);
}

#[test]
fn a_sampler_loops_between_the_points_of_the_file_or_of_its_inputs() {
    let scratch = Scratch::new("loops");
    // 4,800 frames of a 400 Hz sine: 0.1 s, a whole number of cycles in
    // 120-frame periods. The smpl chunk loops frames 2,400 to 4,799.
    let mut looped = Wav::mono(48_000, sine(4_800, 1.0 / 120.0, 0.5));
    looped.looped = Some((2_400, 4_799));
    let file = scratch.wav("loop.wav", &looped);
    let plain = scratch.wav(
        "plain.wav",
        &Wav::mono(48_000, sine(4_800, 1.0 / 120.0, 0.5)),
    );
    let held = |sampler: &str, file: &PathBuf| {
        let out = scratch.render(
            &sampler_patch(&format!("root1=60 sustain=1 release=0.01 {sampler}"), "key=60 off=0.8"),
            &[(file, "smp.zone1")],
            "1",
        );
        sides(&out).0
    };
    // Without `loop` a 0.1 s sample is over in 0.1 s and its release.
    let once = held("", &file);
    assert!(peak(&once[12_000..]) < 1e-3, "one shot ends");
    // Looped it sounds until it is let go at 0.8 s, at its own pitch, and
    // the loop point is not heard: the cycle runs on through it.
    let out = held("loop=1", &file);
    assert!(peak(&out[30_000..38_000]) > 0.3, "still sounding at 0.7 s");
    assert!((pitch(&out[6_000..38_000], 48_000.0) - 400.0).abs() < 0.1);
    let steepest = out[6_000..38_000]
        .windows(2)
        .fold(0.0f32, |most, w| most.max((w[1] - w[0]).abs()));
    assert!(
        steepest < 0.5 * 2.0 * std::f32::consts::PI / 120.0 * 1.05,
        "{steepest}"
    );
    assert!(peak(&out[46_000..]) < 1e-3, "and stops after its release");
    // A file without a loop uses `loop_start` and `loop_end`.
    let out = held("loop=1 loop_start=0.5 loop_end=1", &plain);
    assert!(peak(&out[30_000..38_000]) > 0.3);
    assert!((pitch(&out[6_000..38_000], 48_000.0) - 400.0).abs() < 0.1);
}

#[test]
fn a_sampler_holds_sixteen_voices_and_takes_the_oldest_for_a_seventeenth() {
    let scratch = Scratch::new("voices");
    // A constant sample: every voice adds the same, whatever its pitch.
    let file = scratch.wav("dc.wav", &Wav::mono(48_000, vec![0.25; 96_000]));
    let level = |count: u32| {
        let out = scratch.render(
            &sampler_patch(
                "attack=0 decay=0 sustain=1 level=1",
                &format!("key=40 count={count}"),
            ),
            &[(&file, "smp.zone1")],
            "0.2",
        );
        sides(&out).0[5_000]
    };
    assert!((level(1) - 0.25).abs() < 1e-5, "{}", level(1));
    assert!((level(16) - 4.0).abs() < 1e-4, "{}", level(16));
    assert!(
        (level(17) - 4.0).abs() < 1e-4,
        "a seventeenth takes a voice: {}",
        level(17)
    );
}

#[test]
fn the_pedal_holds_a_voice_until_it_comes_up() {
    let scratch = Scratch::new("pedal");
    let file = scratch.wav("dc.wav", &Wav::mono(48_000, vec![0.25; 96_000]));
    let patch = "node keys test.notes key=60 off=0.1\nnode pedal test.step low=1 high=0 at=0.3\n\
                 node smp audio.sampler attack=0 decay=0 sustain=1 release=0.01 level=1\nnode out audio.out\n\
                 wire keys.notes -> smp.notes\nwire pedal.value -> smp.pedal\nwire smp.audio -> out.audio\n";
    let (l, _) = sides(&scratch.render(patch, &[(&file, "smp.zone1")], "0.5"));
    assert!(
        (l[12_000] - 0.25).abs() < 1e-5,
        "held past its note-off: {}",
        l[12_000]
    );
    assert!(peak(&l[18_000..]) < 1e-3, "let go when the pedal came up");
}

#[test]
fn a_sampler_without_a_sample_or_with_a_bad_one_is_silent() {
    let scratch = Scratch::new("bad");
    let out = scratch.render(&sampler_patch("", "key=60"), &[], "0.1");
    assert_eq!(peak(&out), 0.0);
    let junk = scratch.0.join("junk.wav");
    std::fs::write(&junk, b"RIFF\x10\0\0\0WAVEdata\xff\xff\xff\xff").unwrap();
    let out = scratch.render(&sampler_patch("", "key=60"), &[(&junk, "smp.zone1")], "0.1");
    assert_eq!(peak(&out), 0.0);
    // Wild samples stay finite.
    let wild = Wav::mono(48_000, vec![f32::NAN, f32::INFINITY, 1.0e30, -1.0e30, 0.5]);
    let file = scratch.wav("wild.wav", &wild);
    let out = scratch.render(
        &sampler_patch("loop=1", "key=60"),
        &[(&file, "smp.zone1")],
        "0.1",
    );
    assert!(out.iter().all(|s| s.is_finite()));
}
