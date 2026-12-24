//! The instrument kinds ported from the old engine,
//! measured on what `oj render` writes and compared with the old algorithms,
//! which are written out again here as they were.
#![allow(clippy::disallowed_methods)] // The references use std's maths, as the old crates used libm.

use std::path::PathBuf;
use std::process::Command;

/// A scratch folder that is removed when the test ends.
struct Scratch(PathBuf);

/// Scratch folders made so far in this run, so two tests never share one,
/// even when they give the same name.
static SCRATCHES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let made = SCRATCHES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "oj-instruments-{name}-{}-{made}",
            std::process::id()
        ));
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

const SOURCES: [(&str, &str, &str); 3] = [
    // `count` notes at once from `key` up, played at `on` seconds with
    // `velocity` and let go at `off`. A second chord the same way with `key2`,
    // played with `velocity2` when that is set.
    (
        "test.notes",
        "kind test.notes\n\
         in key value default=60 min=0 max=127\nin count value default=1 min=0 max=40\n\
         in velocity value default=1 min=0 max=1\nin on value default=0 min=0 max=100\n\
         in off value default=100 min=0 max=100\n\
         in key2 value default=60 min=0 max=127\nin count2 value default=0 min=0 max=40\n\
         in on2 value default=0 min=0 max=100\nin off2 value default=100 min=0 max=100\n\
         in velocity2 value default=-1 min=-1 max=1\n\
         out notes event note\n",
        "pub struct State { n: u32 }\n\
         pub fn process(s: &mut State, p: &Ports) {\n\
         \x20   let rate = p.sample_rate;\n\
         \x20   for frame in 0..p.frames {\n\
         \x20       let n = s.n + frame as u32;\n\
         \x20       let second = if p.value(IN_VELOCITY2) < 0.0 { p.value(IN_VELOCITY) } else { p.value(IN_VELOCITY2) };\n\
         \x20       for (key, count, on, off, velocity) in [(IN_KEY, IN_COUNT, IN_ON, IN_OFF, p.value(IN_VELOCITY)), (IN_KEY2, IN_COUNT2, IN_ON2, IN_OFF2, second)] {\n\
         \x20           let (on, off) = ((p.value(on) * rate) as u32, (p.value(off) * rate) as u32);\n\
         \x20           for k in 0..p.value(count) as u32 {\n\
         \x20               let key = (p.value(key) as u32 + k) as u8;\n\
         \x20               if n == on { p.emit(OUT_NOTES, Event::note_on(frame, key, velocity)); }\n\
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
    // The bytes of `a` until `at` seconds, then those of `b`: a file set in
    // place of another while the node that reads it plays.
    (
        "test.swap",
        "kind test.swap\nin a value bytes\nin b value bytes\nin at value default=0.5\nout bytes value bytes\n",
        "pub struct State { t: f32, sent: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    let want = if s.t < p.value(IN_AT) { 1 } else { 2 };\n    if s.sent != want {\n        let from = p.bytes(if want == 1 { IN_A } else { IN_B });\n        p.new_bytes(OUT_BYTES, from.len()).copy_from_slice(from);\n        s.sent = want;\n    }\n    s.t += p.seconds();\n}\n",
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

/// The largest absolute sample. A sample that is not a finite number fails
/// the test, so it cannot pass for silence.
fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |most, s| {
        assert!(s.is_finite(), "a sample is {s}");
        most.max(s.abs())
    })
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
// The old sampler, one zone, as it was written: f32 throughout, libm's powf and expf.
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
/// of 0 letting go. Between two samples it drew a line; `curved` reads them
/// as `audio.sampler` does now, on a curve through four.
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
    curved: bool,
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
        if i + 1 < n && curved {
            let near = |i: usize| pcm[i.min(n - 1)];
            let (before, a, b, after) = (near(i.max(1) - 1), near(i), near(i + 1), near(i + 2));
            let bend = 3.0 * (a - b) + after - before;
            let turn = 2.0 * before - 5.0 * a + 4.0 * b - after;
            a + 0.5 * frac * (b - before + frac * (turn + frac * bend))
        } else if i + 1 < n {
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
    // The old test `sampler_plays_resolved_asset_at_root_pitch`:
    // 64 frames of a sine,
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
        true,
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
        "{patch}node smp2 audio.sampler\nnode mix audio.mix\nnode mono audio.mono\n\
         wire a.notes -> smp.notes\nwire b.notes -> smp2.notes\n\
         wire smp.audio -> mix.a\nwire smp2.audio -> mix.b\nwire mix.audio -> mono.audio\nwire mono.audio -> out.audio\n"
    );
    // One channel is compared: the old engine's left lane for a mono reader
    // was the left channel, the new one mixes both. Compare the mix with the mean of the old sides.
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
            true,
        );
        for (w, (l, r)) in want.iter_mut().zip(l.iter().zip(&r)) {
            *w += (l + r) * 0.5;
        }
    }
    let worst = apart(&out, &want);
    // The pitch ratio of the old one is an f32 from libm's powf, the new
    // kind's an f64 from its own exp2: a few parts in ten million, which
    // the curve between samples makes up to 2e-5 of.
    assert!(worst < 3e-5, "differs from the old sampler by {worst}");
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
fn a_sound_played_faster_or_higher_gets_no_tones_of_its_own() {
    // 1.5 kHz, once a tenth faster and once a tone higher.
    let scratch = Scratch::new("pure");
    let file = scratch.wav(
        "tone.wav",
        &Wav {
            channels: 1,
            rate: 48_000,
            samples: sine(96_000, 1.0 / 32.0, 0.5),
            float: true,
            unity: Some((60, 0.0)),
            looped: None,
        },
    );
    let sample = "node go ctl.pulse rate=0.1\nnode it audio.sample speed=1.1\nnode out audio.out\n\
                  wire go.tick -> it.play\nwire it.audio -> out.audio\n";
    let sampler = "node keys test.notes key=62\nnode it audio.sampler\nnode out audio.out\n\
                   wire keys.notes -> it.notes\nwire it.audio -> out.audio\n";
    for (patch, port, faster) in [
        (sample, "it.sample", 1.1),
        (sampler, "it.zone1", 2f64.powf(2.0 / 12.0)),
    ] {
        let (out, _) = sides(&scratch.render(patch, &[(&file, port)], "1.3"));
        let under = beside(&out[9_600..57_600], 1_500.0 * faster);
        assert!(
            under < -65.0,
            "{port}: the rest is {under:.1} dB from the tone"
        );
    }
}

/// How loud everything but the tone of `hz` is, in decibels from that tone.
fn beside(out: &[f32], hz: f64) -> f64 {
    let step = std::f64::consts::TAU * hz / 48_000.0;
    let (mut sine, mut cosine) = (0.0f64, 0.0f64);
    for (i, s) in out.iter().enumerate() {
        sine += *s as f64 * (step * i as f64).sin() * 2.0 / out.len() as f64;
        cosine += *s as f64 * (step * i as f64).cos() * 2.0 / out.len() as f64;
    }
    let rest = out.iter().enumerate().map(|(i, s)| {
        let at = step * i as f64;
        (*s as f64 - sine * at.sin() - cosine * at.cos()).powi(2)
    });
    let rest = (rest.sum::<f64>() / out.len() as f64).sqrt();
    let tone = (sine.hypot(cosine) / 2f64.sqrt()).max(1.0e-9);
    20.0 * (rest / tone).log10()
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
            &sampler_patch(
                &format!("root1=60 sustain=1 release=0.01 {sampler}"),
                "key=60 off=0.8",
            ),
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
fn a_loop_shorter_than_a_step_keeps_sounding_and_reads_only_its_frames() {
    // A two-frame loop at +0.5 in 200 frames of -0.5, played two octaves up:
    // each step is four frames, twice the loop. Held, the voice stays in
    // the loop, so after the attack it gives +0.5 only, and goes on until
    // it is let go.
    let scratch = Scratch::new("shortloop");
    let mut samples = vec![-0.5f32; 200];
    samples[100] = 0.5;
    samples[101] = 0.5;
    let mut short = Wav::mono(48_000, samples);
    short.looped = Some((100, 101));
    let file = scratch.wav("short.wav", &short);
    let out = scratch.render(
        &sampler_patch(
            "root1=60 loop=1 attack=0 decay=0 sustain=1 release=0.01 level=1",
            "key=84 off=0.8",
        ),
        &[(&file, "smp.zone1")],
        "1",
    );
    let (l, _) = sides(&out);
    let held = &l[2_400..38_000];
    let (low, high) = held
        .iter()
        .fold((f32::MAX, f32::MIN), |(lo, hi), s| (lo.min(*s), hi.max(*s)));
    assert!(low > 0.45 && high < 0.55, "held between {low} and {high}");
    assert!(peak(&l[46_000..]) < 1e-3, "and stops after its release");
}

#[test]
fn a_sampler_holds_sixteen_voices_and_takes_the_oldest_for_a_seventeenth() {
    let scratch = Scratch::new("voices");
    // A constant sample: every voice adds the same, whatever its pitch.
    let file = scratch.wav("dc.wav", &Wav::mono(48_000, vec![0.25; 96_000]));
    let level = |notes: &str| {
        let out = scratch.render(
            &sampler_patch("attack=0 decay=0 sustain=1 level=1", notes),
            &[(&file, "smp.zone1")],
            "0.2",
        );
        sides(&out).0[5_000]
    };
    assert!((level("key=40") - 0.25).abs() < 1e-5);
    assert!((level("key=40 count=16") - 4.0).abs() < 1e-4);
    // The first note soft (0.25 * 0.2), then sixteen loud ones (0.25 each)
    // 0.05 s later: the seventeenth note takes the soft first voice, giving
    // 16 * 0.25. Dropping the seventeenth, or taking the newest voice, would
    // leave the soft one sounding: 0.05 + 15 * 0.25 = 3.8.
    let stolen = level("key=40 velocity=0.2 key2=41 count2=16 on2=0.05 velocity2=1");
    assert!(
        (stolen - 4.0).abs() < 1e-4,
        "the seventeenth takes the oldest voice: {stolen}"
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

// ---------------------------------------------------------------------------
// audio.soundfont
// ---------------------------------------------------------------------------

/// A sample for a test font: 16-bit frames, its rate, root key and loop.
struct FontSample {
    frames: Vec<i16>,
    rate: u32,
    root: u8,
    looped: (u32, u32),
}

/// A preset for [`soundfont`]: bank, number, its generators, and its
/// instrument's zones, each a list of generators. Preset generators before
/// a `(GLOBAL, 0)` make a global preset zone; an instrument zone without a
/// sample (generator 53) first is the instrument's global zone.
type FontPreset = (u16, u16, Vec<(u16, u16)>, Vec<Vec<(u16, u16)>>);

/// Ends the generators of a global preset zone in a [`FontPreset`].
const GLOBAL: u16 = 0xffff;

/// A SoundFont 2 file: each preset `(bank, number, preset generators,
/// instrument zones)` gets an instrument of its own whose zones are lists
/// of generators `(number, amount)`; a zone's sample is its generator 53.
fn soundfont(samples: &[FontSample], presets: &[FontPreset]) -> Vec<u8> {
    let chunk = |id: &[u8], body: &[u8]| {
        let mut out = id.to_vec();
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(body);
        if body.len() % 2 == 1 {
            out.push(0);
        }
        out
    };
    let list = |kind: &[u8], parts: &[Vec<u8>]| {
        let mut body = kind.to_vec();
        for part in parts {
            body.extend_from_slice(part);
        }
        chunk(b"LIST", &body)
    };
    let name = |text: &str| {
        let mut n = [0u8; 20];
        n[..text.len()].copy_from_slice(text.as_bytes());
        n
    };
    let (mut smpl, mut shdr) = (Vec::new(), Vec::new());
    for (i, s) in samples.iter().enumerate() {
        let start = (smpl.len() / 2) as u32;
        for f in &s.frames {
            smpl.extend_from_slice(&f.to_le_bytes());
        }
        let end = (smpl.len() / 2) as u32;
        smpl.extend_from_slice(&[0; 92]);
        shdr.extend_from_slice(&name(&format!("s{i}")));
        for v in [start, end, start + s.looped.0, start + s.looped.1, s.rate] {
            shdr.extend_from_slice(&v.to_le_bytes());
        }
        shdr.extend_from_slice(&[s.root, 0, 0, 0, 1, 0]);
    }
    shdr.extend_from_slice(&[0; 46]);
    let (mut phdr, mut pbag, mut pgen, mut inst, mut ibag, mut igen) = (
        Vec::new(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
    );
    let gen = |list: &mut Vec<u8>, n: u16, a: u16| {
        list.extend_from_slice(&n.to_le_bytes());
        list.extend_from_slice(&a.to_le_bytes());
    };
    for (i, (bank, number, preset_gens, zones)) in presets.iter().enumerate() {
        phdr.extend_from_slice(&name(&format!("p{i}")));
        for v in [*number, *bank, (pbag.len() / 4) as u16] {
            phdr.extend_from_slice(&v.to_le_bytes());
        }
        phdr.extend_from_slice(&[0; 12]);
        let local = match preset_gens.iter().position(|g| g.0 == GLOBAL) {
            Some(split) => {
                pbag.extend_from_slice(&((pgen.len() / 4) as u16).to_le_bytes());
                pbag.extend_from_slice(&[0, 0]);
                for (n, a) in &preset_gens[..split] {
                    gen(&mut pgen, *n, *a);
                }
                &preset_gens[split + 1..]
            }
            None => &preset_gens[..],
        };
        pbag.extend_from_slice(&((pgen.len() / 4) as u16).to_le_bytes());
        pbag.extend_from_slice(&[0, 0]);
        for (n, a) in local {
            gen(&mut pgen, *n, *a);
        }
        gen(&mut pgen, 41, i as u16);
        inst.extend_from_slice(&name(&format!("i{i}")));
        inst.extend_from_slice(&((ibag.len() / 4) as u16).to_le_bytes());
        for zone in zones {
            ibag.extend_from_slice(&((igen.len() / 4) as u16).to_le_bytes());
            ibag.extend_from_slice(&[0, 0]);
            for (n, a) in zone {
                gen(&mut igen, *n, *a);
            }
        }
    }
    phdr.extend_from_slice(&name("EOP"));
    phdr.extend_from_slice(&[0, 0, 0, 0]);
    phdr.extend_from_slice(&((pbag.len() / 4) as u16).to_le_bytes());
    phdr.extend_from_slice(&[0; 12]);
    pbag.extend_from_slice(&((pgen.len() / 4) as u16).to_le_bytes());
    pbag.extend_from_slice(&[0, 0]);
    pgen.extend_from_slice(&[0; 4]);
    inst.extend_from_slice(&name("EOI"));
    inst.extend_from_slice(&((ibag.len() / 4) as u16).to_le_bytes());
    ibag.extend_from_slice(&((igen.len() / 4) as u16).to_le_bytes());
    ibag.extend_from_slice(&[0, 0]);
    igen.extend_from_slice(&[0; 4]);
    let body = [
        b"sfbk".to_vec(),
        list(
            b"INFO",
            &[chunk(b"ifil", &[2, 0, 1, 0]), chunk(b"INAM", b"test\0\0")],
        ),
        list(b"sdta", &[chunk(b"smpl", &smpl)]),
        list(
            b"pdta",
            &[
                chunk(b"phdr", &phdr),
                chunk(b"pbag", &pbag),
                chunk(b"pmod", &[0; 10]),
                chunk(b"pgen", &pgen),
                chunk(b"inst", &inst),
                chunk(b"ibag", &ibag),
                chunk(b"imod", &[0; 10]),
                chunk(b"igen", &igen),
                chunk(b"shdr", &shdr),
            ],
        ),
    ]
    .concat();
    chunk(b"RIFF", &body)
}

/// 440 Hz at 44 kHz (100 frames a cycle) with an octave above it, 0.1 s,
/// its loop the last 0.07 s.
fn a440() -> FontSample {
    FontSample {
        frames: (0..4_400)
            .map(|i| {
                let t = std::f64::consts::TAU * i as f64 / 100.0;
                ((0.5 * t.sin() + 0.2 * (2.0 * t).sin()) * 32_767.0) as i16
            })
            .collect(),
        rate: 44_000,
        root: 69,
        looped: (1_400, 4_400),
    }
}

/// 220 Hz at 44 kHz, a plain sine at half level, looped whole.
fn a220() -> FontSample {
    FontSample {
        frames: (0..4_400)
            .map(|i| ((std::f64::consts::TAU * i as f64 / 200.0).sin() * 0.5 * 32_767.0) as i16)
            .collect(),
        rate: 44_000,
        root: 57,
        looped: (0, 4_400),
    }
}

/// The font the soundfont tests play:
/// - bank 0 preset 0: a440 looped (sampleModes 1) with a 0.1 s release,
///   and from key 72 up a220 a semitone sharp (fine tune 100);
/// - bank 0 preset 1: a220 not looped, panned hard left, attenuated 10 dB;
/// - bank 128 preset 0: a220 looped, an envelope of 0.2 s attack, 0.3 s
///   decay to -20 dB, filter at 1 kHz.
fn test_font() -> Vec<u8> {
    let tc = |seconds: f64| ((1200.0 * seconds.log2()).round() as i16) as u16;
    soundfont(
        &[a440(), a220()],
        &[
            (
                0,
                0,
                vec![],
                vec![
                    vec![(43, 71 << 8), (54, 1), (38, tc(0.1)), (53, 0)],
                    vec![
                        (43, 72 | 127 << 8),
                        (54, 1),
                        (52, 100),
                        (38, tc(0.1)),
                        (53, 1),
                    ],
                ],
            ),
            (
                0,
                1,
                vec![],
                vec![vec![(17, (-500i16) as u16), (48, 100), (53, 1)]],
            ),
            (
                128,
                0,
                vec![(34, tc(2.0))],
                vec![vec![
                    (54, 1),
                    (34, tc(0.1)),
                    (36, tc(0.3)),
                    (37, 200),
                    (8, (1200.0 * (1000.0f64 / 8.176).log2()) as u16),
                    (53, 1),
                ]],
            ),
        ],
    )
}

/// The old SoundFont node's level at full velocity and nothing attenuated:
/// its synth's master volume and a MIDI channel's default volume and
/// expression, squared.
const OLD_GAIN: f32 =
    0.5 * (12_800.0 / 16_383.0 * 16_256.0 / 16_383.0) * (12_800.0 / 16_383.0 * 16_256.0 / 16_383.0);

fn soundfont_patch(font: &str, notes: &str) -> String {
    format!(
        "node keys test.notes {notes}\nnode sf audio.soundfont {font}\nnode out audio.out\n\
         wire keys.notes -> sf.notes\nwire sf.audio -> out.audio\n"
    )
}

/// Root mean square.
fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

#[test]
fn a_soundfont_plays_its_zones_at_their_pitch_and_level() {
    let scratch = Scratch::new("sf2");
    let font = scratch.0.join("test.sf2");
    std::fs::write(&font, test_font()).unwrap();
    if let Ok(to) = std::env::var("OJ_FONT_OUT") {
        std::fs::write(to, test_font()).unwrap();
    }
    let blobs = [(&font, "sf.font")];
    let play = |sf: &str, notes: &str, seconds: &str| {
        sides(&scratch.render(&soundfont_patch(sf, notes), &blobs, seconds))
    };
    // Key 71 plays the a440 zone two semitones up, looped past its 0.1 s.
    let (l, r) = play("", "key=71", "0.5");
    let want = 440.0 * 2f32.powf(2.0 / 12.0);
    assert!(
        (pitch(&l[4_000..], 48_000.0) - want).abs() < 0.3,
        "{}",
        pitch(&l[4_000..], 48_000.0)
    );
    assert_eq!(l, r, "a centred zone is the same on both sides");
    // Its level: the sample's RMS times the old node's gain, in the middle.
    let sample = (0.5f32 * 0.5 + 0.2 * 0.2).sqrt() / std::f32::consts::SQRT_2;
    let want = sample * OLD_GAIN * std::f32::consts::FRAC_1_SQRT_2;
    let got = rms(&l[12_000..]);
    assert!((got / want - 1.0).abs() < 0.01, "{got} for {want}");
    // Half velocity is a quarter of the level: velocity squared. The note
    // carries 64 of 127.
    let (soft, _) = play("", "key=71 velocity=0.5", "0.5");
    let ratio = rms(&soft[12_000..]) / got;
    let want = (64.0f32 / 127.0).powi(2);
    assert!((ratio / want - 1.0).abs() < 0.01, "{ratio} for {want}");
    // Key 74 is in the second zone: a220, a semitone sharp, 17 up from 57.
    let (l, _) = play("", "key=74", "0.5");
    let want = 220.0 * 2f32.powf(18.0 / 12.0);
    assert!(
        (pitch(&l[4_000..], 48_000.0) - want).abs() < 0.3,
        "{}",
        pitch(&l[4_000..], 48_000.0)
    );

    // Preset 1: hard left, 10 dB of attenuation taken at 40% (4 dB) as the
    // old synth did, and not looped, so over when the sample ends.
    let (l, r) = play("preset=1", "key=57", "0.3");
    assert_eq!(peak(&r), 0.0, "hard left");
    let want = 0.5 / std::f32::consts::SQRT_2 * OLD_GAIN * 10f32.powf(-4.0 / 20.0);
    let got = rms(&l[1_000..4_000]);
    assert!((got / want - 1.0).abs() < 0.01, "{got} for {want}");
    assert!(peak(&l[4_900..]) == 0.0, "a sample that does not loop ends");
    // A preset that is not there falls back to the same number in bank 0.
    let (l2, _) = play("bank=5 preset=1", "key=57", "0.3");
    assert_eq!(l, l2);
}

#[test]
fn a_soundfont_voice_follows_its_envelope_and_lets_go_on_the_note_off() {
    let scratch = Scratch::new("sf2env");
    let font = scratch.0.join("test.sf2");
    std::fs::write(&font, test_font()).unwrap();
    let blobs = [(&font, "sf.font")];
    // RMS of 1,091 frames from `at` ms: five cycles of 220 Hz and ten of
    // 440 Hz, so the phase of the wave drops out.
    let ms = |s: &[f32], at: f32| rms(&s[(at * 48.0) as usize..(at * 48.0) as usize + 1_091]);
    // Bank 128: 0.1 s of attack set on the instrument and 0.1 s more added
    // by the preset (timecents add), so full at 0.2 s; then 0.3 s of decay
    // towards -20 dB, falling 80 dB in that time as the old synth did.
    let (l, _) = sides(&scratch.render(
        &soundfont_patch("bank=128", "key=57 off=1.5"),
        &blobs,
        "1.2",
    ));
    // A straight rise: the window from 150 ms (its middle at 161.4 ms) is
    // 161.4/61.4 as loud as the one from 50 ms.
    let rise = ms(&l, 150.0) / ms(&l, 50.0);
    assert!((rise / (161.4 / 61.4) - 1.0).abs() < 0.02, "{rise}");
    let db = |x: f32| 20.0 * x.log10();
    // Falling 80 dB in 0.3 s is 8 dB every 30 ms, until -20 dB.
    let slope = db(ms(&l, 235.0) / ms(&l, 205.0));
    assert!((slope + 8.0).abs() < 0.3, "{slope} dB in 30 ms of decay");
    // Held at -20 dB: a tenth of the sample's RMS, at the old node's gain,
    // in the middle; the 1 kHz low-pass all but passes 220 Hz.
    let held = ms(&l, 1_000.0);
    let want = 0.5 / std::f32::consts::SQRT_2 * OLD_GAIN * std::f32::consts::FRAC_1_SQRT_2 * 0.1;
    assert!(
        (held / want - 1.0).abs() < 0.02,
        "held at {held}, not {want}"
    );

    // Preset 0 lets go at 0.3 s and falls 80 dB in 0.1 s: 20 dB in each
    // 25 ms, and at 60 dB (0.075 s) the voice ends.
    let (l, _) = sides(&scratch.render(&soundfont_patch("", "key=69 off=0.3"), &blobs, "0.5"));
    let fall = db(ms(&l, 330.0) / ms(&l, 305.0));
    assert!((fall + 20.0).abs() < 0.3, "{fall} dB in 25 ms of release");
    assert!(peak(&l[(0.37 * 48_000.0) as usize..]) > 0.0);
    assert_eq!(peak(&l[(0.385 * 48_000.0) as usize..]), 0.0);
}

#[test]
fn a_soundfont_loop_shorter_than_a_step_keeps_sounding_and_reads_only_its_frames() {
    // A two-frame loop at +0.5 in 200 frames of -0.5, played two octaves up:
    // each step is four frames, twice the loop. Held, the voice stays in
    // the loop and gives the same level, of the loop's sign, until it is
    // let go.
    let scratch = Scratch::new("sf2short");
    let mut frames = vec![-16_384i16; 200];
    frames[100] = 16_384;
    frames[101] = 16_384;
    let short = FontSample {
        frames,
        rate: 48_000,
        root: 60,
        looped: (100, 102),
    };
    let font = scratch.0.join("short.sf2");
    std::fs::write(
        &font,
        soundfont(&[short], &[(0, 0, vec![], vec![vec![(54, 1), (53, 0)]])]),
    )
    .unwrap();
    let (l, _) = sides(&scratch.render(
        &soundfont_patch("", "key=84 off=0.8"),
        &[(&font, "sf.font")],
        "0.7",
    ));
    let held = &l[2_400..33_000];
    let want = held[0];
    assert!(want > 0.05, "sounding at {want}");
    assert!(
        held.iter().all(|s| (s - want).abs() < want * 0.01),
        "held between {} and {}",
        held.iter().fold(f32::MAX, |m, s| m.min(*s)),
        peak(held)
    );
}

#[test]
fn a_soundfont_adds_no_tones_to_a_high_one_between_its_samples() {
    // 5 kHz at 32 kHz, 32 frames to 5 turns, a fifth up and round its loop
    // some thousand times. What is not the tone itself was put there.
    let scratch = Scratch::new("sf2pure");
    let turn = std::f64::consts::TAU * 5.0 / 32.0;
    let tone = FontSample {
        frames: (0..320)
            .map(|i| ((turn * i as f64).sin() * 16_000.0) as i16)
            .collect(),
        rate: 32_000,
        root: 60,
        looped: (160, 192),
    };
    let font = scratch.0.join("tone.sf2");
    std::fs::write(
        &font,
        soundfont(&[tone], &[(0, 0, vec![], vec![vec![(54, 1), (53, 0)]])]),
    )
    .unwrap();
    let (l, _) =
        sides(&scratch.render(&soundfont_patch("", "key=67"), &[(&font, "sf.font")], "1.1"));
    let under = beside(&l[4_800..52_800], 5_000.0 * 2f64.powf(7.0 / 12.0));
    assert!(under < -45.0, "the rest is {under:.1} dB from the tone");
}

#[test]
fn a_soundfont_that_is_missing_cut_or_wrong_is_silence() {
    let scratch = Scratch::new("sf2bad");
    let good = test_font();
    let out = scratch.render(&soundfont_patch("", "key=69"), &[], "0.1");
    assert_eq!(peak(&out), 0.0, "no font");
    for (name, bytes) in [
        ("half", good[..good.len() / 2].to_vec()),
        ("tail", good[..good.len() - 30].to_vec()),
        (
            "noise",
            (0..5_000u32)
                .map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8)
                .collect(),
        ),
    ] {
        let file = scratch.0.join(name);
        std::fs::write(&file, bytes).unwrap();
        let out = scratch.render(&soundfont_patch("", "key=69"), &[(&file, "sf.font")], "0.1");
        assert_eq!(peak(&out), 0.0, "{name}");
    }
    // Zones that point past the samples are kept inside them.
    let mut wild = a440();
    wild.looped = (4_000, 90_000);
    let bytes = soundfont(
        &[wild],
        &[(
            0,
            0,
            vec![],
            vec![vec![(54, 1), (12, 300), (0, 60_000), (53, 0)]],
        )],
    );
    let file = scratch.0.join("wild.sf2");
    std::fs::write(&file, bytes).unwrap();
    let out = scratch.render(
        &soundfont_patch("", "key=69 count=40"),
        &[(&file, "sf.font")],
        "0.2",
    );
    assert!(out.iter().all(|s| s.is_finite()));
}

/// The old SoundFont node (rustysynth 1.3.6, with its reverb and chorus turned off) playing `test_font()`: for
/// `(bank, preset, key, MIDI velocity)` held for 1 s, the RMS of the left
/// and the right in each tenth of a second for 1.5 s.
#[allow(clippy::type_complexity)]
const OLD_RENDERS: [((u32, u32, u32, u32), [(f32, f32); 15]); 4] = [
    (
        (0, 0, 69, 127),
        [
            (0.080158, 0.080166),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.080865, 0.080873),
            (0.018858, 0.01886),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
        ],
    ),
    (
        (0, 0, 74, 100),
        [
            (0.046128, 0.046132),
            (0.0466, 0.046604),
            (0.046522, 0.046527),
            (0.046623, 0.046627),
            (0.046509, 0.046513),
            (0.046625, 0.046629),
            (0.046518, 0.046522),
            (0.046606, 0.046611),
            (0.046545, 0.046549),
            (0.046573, 0.046578),
            (0.010874, 0.010875),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
        ],
    ),
    (
        (0, 1, 57, 127),
        [
            (0.066388, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
        ],
    ),
    (
        (128, 0, 57, 90),
        [
            (0.01086, 0.010861),
            (0.028754, 0.028757),
            (0.016017, 0.016018),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.003768, 0.003768),
            (0.000217, 0.000218),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
            (0.0, 0.0),
        ],
    ),
];

#[test]
fn a_soundfont_sounds_as_loud_as_the_old_node_tenth_by_tenth() {
    let scratch = Scratch::new("sf2old");
    let font = scratch.0.join("test.sf2");
    std::fs::write(&font, test_font()).unwrap();
    for ((bank, preset, key, velocity), old) in OLD_RENDERS {
        let out = scratch.render(
            &soundfont_patch(
                &format!("bank={bank} preset={preset}"),
                &format!("key={key} velocity={} off=1", velocity as f32 / 127.0),
            ),
            &[(&font, "sf.font")],
            "1.5",
        );
        let (l, r) = sides(&out);
        for (tenth, (want_l, want_r)) in old.iter().enumerate() {
            let range = tenth * 4_800..(tenth + 1) * 4_800;
            for (got, want) in [(rms(&l[range.clone()]), want_l), (rms(&r[range]), want_r)] {
                // Within 1% (0.09 dB), and 0.0005 of silence where the old
                // voice had ended. The tenth after the note-off, in which
                // each release ends, is allowed 15%: the new kind ends its
                // release at the same 60 dB but works its envelope frame by
                // frame where the old synth stepped every 64 frames. Bank
                // 128 falls from its -20 dB sustain to -60 dB in 5 ms, and
                // there that is 13% of the RMS (0.000189 for 0.000217).
                let allowed = if *want == 0.0 {
                    0.0005
                } else if tenth == 10 {
                    0.15 * want
                } else {
                    0.01 * want
                };
                assert!(
                    (got - want).abs() <= allowed,
                    "bank {bank} preset {preset} key {key}: {got} where the old node gave {want} in tenth {tenth}"
                );
            }
        }
    }
}

#[test]
fn a_soundfont_starts_each_zone_from_its_global_zone() {
    let scratch = Scratch::new("sf2global");
    let range = |low: u16, high: u16| (43, low | high << 8);
    let plain = vec![(54, 1), (53, 0)];
    let font = scratch.0.join("global.sf2");
    std::fs::write(
        &font,
        soundfont(
            &[a220()],
            &[
                // 0: 10 dB on the global preset zone, 5 dB on its zone.
                (
                    0,
                    0,
                    vec![(48, 100), (GLOBAL, 0), (48, 50)],
                    vec![plain.clone()],
                ),
                // 1: 5 dB on the zone alone.
                (0, 1, vec![(48, 50)], vec![plain.clone()]),
                // 2: an instrument whose global zone plays keys up to 60;
                // its second zone has a range of its own, from 64.
                (
                    0,
                    2,
                    vec![],
                    vec![
                        vec![range(0, 60)],
                        plain.clone(),
                        vec![range(64, 127), (54, 1), (52, 100), (53, 0)],
                    ],
                ),
                // 3: a preset whose global zone plays keys up to 60.
                (0, 3, vec![range(0, 60), (GLOBAL, 0)], vec![plain.clone()]),
            ],
        ),
    )
    .unwrap();
    let play = |preset: u32, key: u32| {
        sides(&scratch.render(
            &soundfont_patch(&format!("preset={preset}"), &format!("key={key}")),
            &[(&font, "sf.font")],
            "0.2",
        ))
        .0
    };
    // A zone's own attenuation replaces the global zone's, not adds to it.
    assert_eq!(play(0, 57), play(1, 57));
    // The global zone's range holds for a zone that has none of its own,
    // and a zone's own range replaces it.
    assert!(peak(&play(2, 57)) > 0.05);
    assert_eq!(peak(&play(2, 62)), 0.0, "62 is outside the global range");
    let (high, low) = (play(2, 69), play(2, 57));
    assert!(peak(&high) > 0.05);
    let want = 220.0 * 2f32.powf(13.0 / 12.0);
    assert!(
        (pitch(&high[4_000..], 48_000.0) - want).abs() < 0.3,
        "69 plays the zone from 64, a semitone sharp"
    );
    assert!(peak(&low) > 0.05);
    assert!(peak(&play(3, 57)) > 0.05);
    assert_eq!(peak(&play(3, 69)), 0.0, "69 is outside the preset's range");
}

#[test]
fn a_soundfont_note_stops_the_others_of_its_class_but_not_its_own_layers() {
    let scratch = Scratch::new("sf2class");
    let zone = vec![(54, 1), (57, 1), (53, 0)];
    let font = scratch.0.join("class.sf2");
    std::fs::write(
        &font,
        soundfont(
            &[a220()],
            &[
                (0, 0, vec![], vec![zone.clone()]),
                (0, 1, vec![], vec![zone.clone(), zone.clone()]),
            ],
        ),
    )
    .unwrap();
    let play = |preset: u32, notes: &str| {
        sides(&scratch.render(
            &soundfont_patch(&format!("preset={preset}"), notes),
            &[(&font, "sf.font")],
            "0.5",
        ))
        .0
    };
    // The same key again at 0.2 s stops the first note in 5 ms: from then
    // on only the second sounds.
    let again = play(0, "key=57 key2=57 count2=1 on2=0.2");
    let second = play(0, "key=57 on=0.2");
    let from = 12_000;
    let gap = apart(&again[from..], &second[from..]);
    assert!(gap < 1e-6, "{gap} from the second note alone");
    assert!(peak(&second[from..]) > 0.05);
    // Two layers of one note in one class both sound.
    let layered = play(1, "key=57");
    let single = play(0, "key=57");
    let twice: Vec<f32> = single.iter().map(|s| 2.0 * s).collect();
    let gap = apart(&layered, &twice);
    assert!(gap < 1e-6, "{gap} from two layers");
}

#[test]
fn a_soundfont_lfo_can_make_a_note_quieter_as_it_rises() {
    let scratch = Scratch::new("sf2lfo");
    // The modulation LFO at 4 Hz, -10 dB on loudness: a quarter period in
    // (62.5 ms) the note is 10 dB down, three quarters in 10 dB up.
    let cents = (1200.0 * (4.0f64 / 8.176).log2()).round() as i16 as u16;
    let font = scratch.0.join("lfo.sf2");
    std::fs::write(
        &font,
        soundfont(
            &[a220()],
            &[(
                0,
                0,
                vec![],
                vec![vec![(54, 1), (22, cents), (13, (-100i16) as u16), (53, 0)]],
            )],
        ),
    )
    .unwrap();
    let (l, _) =
        sides(&scratch.render(&soundfont_patch("", "key=57"), &[(&font, "sf.font")], "0.3"));
    // Windows of five cycles of 220 Hz around 62.5 ms and 187.5 ms.
    let around = |ms: f32| rms(&l[(ms * 48.0) as usize - 545..(ms * 48.0) as usize + 546]);
    let swing = 20.0 * (around(187.5) / around(62.5)).log10();
    assert!(
        swing > 15.0,
        "{swing} dB between the quiet and the loud point"
    );
}

#[test]
fn a_font_set_in_place_of_another_stops_the_voices_of_the_first() {
    let scratch = Scratch::new("sf2swap");
    let first = scratch.0.join("first.sf2");
    std::fs::write(&first, test_font()).unwrap();
    // A second font whose one sample is loud where the first font's a440
    // loops: a voice left playing would read it.
    let loud = FontSample {
        frames: vec![16_000; 9_000],
        rate: 44_000,
        root: 69,
        looped: (0, 0),
    };
    let second = scratch.0.join("second.sf2");
    std::fs::write(
        &second,
        soundfont(&[loud], &[(0, 0, vec![], vec![vec![(53, 0)]])]),
    )
    .unwrap();
    let patch = |at: &str| {
        format!(
            "node keys test.notes key=69 on=0.05
node fonts test.swap at={at}
             node sf audio.soundfont
node out audio.out
             wire fonts.bytes -> sf.font
wire keys.notes -> sf.notes
wire sf.audio -> out.audio
"
        )
    };
    let (l, _) = sides(&scratch.render(
        &patch("0.3"),
        &[(&first, "fonts.a"), (&second, "fonts.b")],
        "0.6",
    ));
    assert!(peak(&l[5_000..12_000]) > 0.05, "the note sounds");
    assert_eq!(peak(&l[20_000..]), 0.0, "and stops when the font is set");
    // The same font set again is the same font: the note goes on.
    let (l, _) = sides(&scratch.render(
        &patch("0.3"),
        &[(&first, "fonts.a"), (&first, "fonts.b")],
        "0.6",
    ));
    assert!(peak(&l[20_000..]) > 0.05, "the same font again keeps it");
}

#[test]
fn a_wav_set_in_place_of_another_stops_the_voices_of_its_zone() {
    let scratch = Scratch::new("swap");
    let first = scratch.wav("first.wav", &Wav::mono(48_000, vec![0.25; 96_000]));
    let second = scratch.wav("second.wav", &Wav::mono(24_000, vec![-0.5; 96_000]));
    let patch = "node keys test.notes key=60 on=0.05
node wavs test.swap at=0.3
                 node smp audio.sampler attack=0 decay=0 sustain=1 level=1
node out audio.out
                 wire wavs.bytes -> smp.zone1
wire keys.notes -> smp.notes
wire smp.audio -> out.audio
";
    let (l, _) = sides(&scratch.render(patch, &[(&first, "wavs.a"), (&second, "wavs.b")], "0.6"));
    assert!(
        (l[10_000] - 0.25).abs() < 1e-5,
        "the note sounds: {}",
        l[10_000]
    );
    assert_eq!(peak(&l[20_000..]), 0.0, "and stops when the WAV is set");
    let (l, _) = sides(&scratch.render(patch, &[(&first, "wavs.a"), (&first, "wavs.b")], "0.6"));
    assert!(
        (l[25_000] - 0.25).abs() < 1e-5,
        "the same WAV again keeps it"
    );
}

// ---------------------------------------------------------------------------
// audio.voice: the old app's built-in voices (src/audio/voiceSynth.ts)
// ---------------------------------------------------------------------------

/// `getFamilyVoice(family)` of `src/audio/voiceSynth.ts`, run by bun on
/// 6 December 2026: name, length, the samples at frames 0, 1, 7, 100, 1000,
/// 4321, 12000, 24000, 33333 and 40000 (0 past the end) and the last one,
/// and the sum and the sum of squares of all of them.
#[allow(clippy::type_complexity)]
const OLD_VOICES: [(&str, usize, [f64; 11], f64, f64); 16] = [
    (
        "keys",
        38400,
        [
            0.00000000e+0,
            1.74056145e-3,
            6.19147792e-2,
            8.79817605e-1,
            -7.67995298e-1,
            4.51019585e-1,
            -1.68774113e-1,
            -2.22064946e-2,
            7.79350009e-3,
            0.00000000e+0,
            -2.98043061e-3,
        ],
        6.6943810564e-1,
        1.1979827721e+3,
    ),
    (
        "piano",
        48000,
        [
            0.00000000e+0,
            2.57585500e-3,
            7.06640035e-2,
            6.43628955e-1,
            -3.76758546e-1,
            2.98209012e-1,
            -4.36184295e-2,
            -8.81827027e-2,
            -3.63415480e-2,
            1.54069122e-2,
            -1.67613775e-2,
        ],
        -1.1515220611e+0,
        9.5245101954e+2,
    ),
    (
        "epiano",
        43200,
        [
            0.00000000e+0,
            2.11056368e-3,
            6.51710778e-2,
            8.60142052e-1,
            -6.78327620e-1,
            4.56535161e-1,
            -1.81294471e-1,
            -4.94483188e-2,
            2.33566929e-2,
            4.46963031e-3,
            -7.24613946e-3,
        ],
        3.9165122435e-1,
        1.3185976476e+3,
    ),
    (
        "organ",
        43200,
        [
            0.00000000e+0,
            1.82958145e-3,
            4.26972099e-2,
            5.21717906e-1,
            -6.80000067e-1,
            6.79605365e-1,
            -3.68465096e-1,
            -3.71760339e-1,
            1.40907899e-1,
            7.92646050e-1,
            -2.55473773e-4,
        ],
        -1.0345088510e+0,
        8.2243108113e+3,
    ),
    (
        "mallet",
        38400,
        [
            0.00000000e+0,
            4.10961593e-3,
            7.85837248e-2,
            1.91541687e-1,
            -6.69536293e-2,
            3.34959805e-1,
            7.32437223e-2,
            -1.79137904e-2,
            -6.11312408e-3,
            0.00000000e+0,
            4.09672968e-3,
        ],
        -2.8635371560e-1,
        5.3998039993e+2,
    ),
    (
        "bell",
        57600,
        [
            0.00000000e+0,
            5.55823045e-3,
            8.12711865e-2,
            4.78170305e-1,
            2.57205576e-1,
            -3.57779860e-2,
            -1.55532330e-1,
            1.22657016e-1,
            -5.83842508e-2,
            -3.15786824e-2,
            -5.96034992e-3,
        ],
        -9.2284607869e-2,
        1.1588576275e+3,
    ),
    (
        "pluck",
        43200,
        [
            0.00000000e+0,
            4.56378236e-3,
            1.33026764e-1,
            8.64975393e-1,
            -7.22313643e-1,
            4.44369406e-1,
            -1.33392051e-1,
            -1.49808144e-2,
            6.57170452e-3,
            2.22330773e-3,
            -2.79447553e-3,
        ],
        -2.5920582045e-1,
        7.2974603762e+2,
    ),
    (
        "bass",
        43200,
        [
            0.00000000e+0,
            1.45004585e-3,
            5.74870035e-2,
            8.46135497e-1,
            -7.84369588e-1,
            5.41440129e-1,
            -2.70266533e-1,
            -4.86241877e-2,
            2.61060111e-2,
            7.51426769e-3,
            -1.06280232e-2,
        ],
        3.2104605757e-1,
        1.5727622708e+3,
    ),
    (
        "strings",
        52800,
        [
            0.00000000e+0,
            8.18646658e-5,
            2.79424665e-3,
            4.09876704e-2,
            -3.04854274e-1,
            -5.24739981e-1,
            -6.53145969e-1,
            -2.50328034e-1,
            -4.88065243e-1,
            -8.38346958e-1,
            -2.50971661e-5,
        ],
        -2.3183138365e+0,
        1.3330734182e+4,
    ),
    (
        "brass",
        48000,
        [
            0.00000000e+0,
            3.21385916e-4,
            8.63017049e-3,
            1.12760797e-1,
            -8.72378230e-1,
            -1.50466979e-1,
            -1.73935443e-1,
            -3.01784314e-2,
            -4.23735440e-1,
            2.94274911e-2,
            4.34099493e-5,
        ],
        -8.5363136087e-2,
        6.1514337431e+3,
    ),
    (
        "reed",
        48000,
        [
            0.00000000e+0,
            6.54428382e-4,
            1.07546514e-2,
            1.25118643e-1,
            -8.72025311e-1,
            8.38177502e-1,
            3.87543350e-1,
            5.12151301e-1,
            4.81480658e-1,
            8.72994781e-1,
            -1.34494840e-4,
        ],
        -1.4321119685e+0,
        1.4095993423e+4,
    ),
    (
        "flute",
        45600,
        [
            0.00000000e+0,
            8.05913151e-5,
            4.26618150e-3,
            6.79532439e-2,
            -2.60454893e-1,
            7.65016615e-1,
            5.44491589e-1,
            -5.70204794e-1,
            8.14855933e-1,
            5.86876750e-1,
            -2.81120359e-4,
        ],
        -9.0398477552e+0,
        1.3977922098e+4,
    ),
    (
        "lead",
        43200,
        [
            0.00000000e+0,
            1.32336596e-3,
            3.16795819e-2,
            4.10151899e-1,
            -7.24926710e-1,
            6.92783713e-1,
            -5.80835104e-1,
            -2.03533262e-1,
            2.34275192e-1,
            7.99561620e-1,
            -3.42687941e-4,
        ],
        4.1597014176e-1,
        9.4027122330e+3,
    ),
    (
        "pad",
        57600,
        [
            0.00000000e+0,
            3.37847450e-5,
            1.30648026e-3,
            2.01501902e-2,
            -1.80967525e-1,
            2.80855954e-1,
            2.31156334e-1,
            -2.71968748e-2,
            5.39171457e-1,
            4.97683197e-1,
            -8.06167882e-5,
        ],
        2.8652669840e-2,
        8.8791579947e+3,
    ),
    (
        "percussion",
        21600,
        [
            0.00000000e+0,
            6.27622753e-3,
            1.17624260e-1,
            9.93265808e-2,
            -9.95816812e-2,
            -1.22882910e-2,
            -6.41270056e-2,
            0.00000000e+0,
            0.00000000e+0,
            0.00000000e+0,
            -8.91350582e-2,
        ],
        -8.7025736062e+0,
        3.0500987036e+2,
    ),
    (
        "world",
        43200,
        [
            0.00000000e+0,
            2.34241900e-3,
            8.36913437e-2,
            8.88146281e-1,
            -7.74520993e-1,
            4.59672034e-1,
            -1.55529767e-1,
            -1.54959522e-2,
            5.75805083e-3,
            1.34784507e-3,
            -1.65601808e-3,
        ],
        -1.8482420642e+0,
        9.9676468660e+2,
    ),
];

/// A family's recipe, as in `voiceSynth.ts`: length, attack, release (0:
/// the default 0.05), stretch, vibrato, tremolo, noise and partials.
type Recipe = (
    f64,
    f64,
    f64,
    f64,
    (f64, f64),
    (f64, f64),
    f64,
    &'static [(f64, f64, f64)],
);

const RECIPES: [Recipe; 16] = [
    (
        1.6,
        0.004,
        0.0,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 3.0),
            (2.0, 0.45, 4.5),
            (3.0, 0.22, 6.0),
            (4.0, 0.12, 8.0),
            (6.0, 0.06, 11.0),
        ],
    ),
    (
        2.0,
        0.003,
        0.0,
        0.0008,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 1.6),
            (2.0, 0.6, 2.4),
            (3.0, 0.4, 3.2),
            (4.0, 0.26, 4.0),
            (5.0, 0.16, 5.0),
            (6.0, 0.1, 6.5),
            (8.0, 0.05, 9.0),
        ],
    ),
    (
        1.8,
        0.004,
        0.0,
        0.0,
        (0.0, 0.0),
        (5.0, 0.18),
        0.0,
        &[
            (1.0, 1.0, 2.2),
            (2.0, 0.3, 3.5),
            (4.0, 0.5, 5.5),
            (5.0, 0.12, 7.0),
        ],
    ),
    (
        1.8,
        0.006,
        0.12,
        0.0,
        (0.0, 0.0),
        (6.5, 0.08),
        0.0,
        &[
            (0.5, 0.3, 0.0),
            (1.0, 1.0, 0.0),
            (2.0, 0.7, 0.0),
            (3.0, 0.5, 0.0),
            (4.0, 0.4, 0.0),
            (6.0, 0.25, 0.0),
            (8.0, 0.18, 0.0),
        ],
    ),
    (
        1.6,
        0.002,
        0.0,
        0.004,
        (0.0, 0.0),
        (5.5, 0.25),
        0.0,
        &[(1.0, 1.0, 3.0), (4.0, 0.5, 5.0), (10.0, 0.18, 8.0)],
    ),
    (
        2.4,
        0.002,
        0.0,
        0.006,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 0.7, 1.2),
            (2.76, 1.0, 1.6),
            (5.4, 0.5, 2.4),
            (8.9, 0.25, 3.5),
        ],
    ),
    (
        1.8,
        0.002,
        0.0,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 2.6),
            (2.0, 0.7, 3.4),
            (3.0, 0.5, 4.4),
            (4.0, 0.35, 5.6),
            (5.0, 0.22, 7.0),
            (6.0, 0.14, 9.0),
        ],
    ),
    (
        1.8,
        0.004,
        0.0,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 2.0),
            (2.0, 0.5, 3.0),
            (3.0, 0.22, 4.5),
            (4.0, 0.1, 6.0),
        ],
    ),
    (
        2.2,
        0.09,
        0.2,
        0.0,
        (5.0, 0.005),
        (0.0, 0.0),
        0.02,
        &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (3.0, 0.28, 0.0),
            (4.0, 0.15, 0.0),
            (5.0, 0.08, 0.0),
            (6.0, 0.04, 0.0),
        ],
    ),
    (
        2.0,
        0.03,
        0.14,
        0.0,
        (5.0, 0.004),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 0.8, 0.0),
            (2.0, 1.0, 0.0),
            (3.0, 0.8, 0.0),
            (4.0, 0.6, 0.0),
            (5.0, 0.4, 0.0),
            (6.0, 0.25, 0.0),
        ],
    ),
    (
        2.0,
        0.02,
        0.14,
        0.0,
        (5.4, 0.005),
        (0.0, 0.0),
        0.05,
        &[
            (1.0, 1.0, 0.0),
            (3.0, 0.6, 0.0),
            (5.0, 0.4, 0.0),
            (7.0, 0.22, 0.0),
            (9.0, 0.12, 0.0),
        ],
    ),
    (
        1.9,
        0.04,
        0.12,
        0.0,
        (5.6, 0.006),
        (0.0, 0.0),
        0.12,
        &[(1.0, 1.0, 0.0), (2.0, 0.25, 0.0), (3.0, 0.08, 0.0)],
    ),
    (
        1.8,
        0.008,
        0.1,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (3.0, 0.33, 0.0),
            (4.0, 0.25, 0.0),
            (5.0, 0.2, 0.0),
            (6.0, 0.16, 0.0),
            (7.0, 0.13, 0.0),
        ],
    ),
    (
        2.4,
        0.18,
        0.3,
        0.0,
        (0.6, 0.004),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 0.0),
            (2.0, 0.5, 0.0),
            (2.01, 0.4, 0.0),
            (3.0, 0.3, 0.0),
            (4.0, 0.18, 0.0),
        ],
    ),
    (
        0.9,
        0.001,
        0.0,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.6,
        &[(1.0, 1.0, 16.0), (2.4, 0.4, 22.0)],
    ),
    (
        1.8,
        0.003,
        0.0,
        0.0,
        (0.0, 0.0),
        (0.0, 0.0),
        0.0,
        &[
            (1.0, 1.0, 3.0),
            (2.0, 0.6, 4.0),
            (3.0, 0.35, 5.5),
            (5.0, 0.16, 8.0),
        ],
    ),
];

/// `synthesize(FAMILY_SPECS[family], stableSeed(family))` of
/// `voiceSynth.ts`, line for line in f64, stored as f32 as a
/// `Float32Array` stores it.
fn old_voice(family: usize) -> Vec<f32> {
    let (seconds, attack, release, stretch, vibrato, tremolo, noise, partials) = RECIPES[family];
    let name = OLD_VOICES[family].0;
    let mut h: u32 = 2_166_136_261;
    for c in name.bytes() {
        h ^= c as u32;
        h = h.wrapping_mul(16_777_619);
    }
    let mut a = h;
    let mut rand = move || {
        a = a.wrapping_add(0x6d2b_79f5);
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    };
    let n = (24_000.0 * seconds) as usize;
    let sustained = partials.iter().any(|p| p.2 == 0.0);
    let release = if release > 0.0 { release } else { 0.05 };
    let (mut pcm, mut peak, mut lp) = (vec![0.0f32; n], 0.0f64, 0.0f64);
    let tau = 2.0 * std::f64::consts::PI;
    for (i, out) in pcm.iter_mut().enumerate() {
        let t = i as f64 / 24_000.0;
        let mut env = if t < attack {
            t / attack
        } else if sustained && t > seconds - release {
            ((seconds - t) / release).max(0.0)
        } else {
            1.0
        };
        if tremolo.0 > 0.0 {
            env *= 1.0 - tremolo.1 * 0.5 * (1.0 - (tau * tremolo.0 * t).cos());
        }
        let vib = if vibrato.0 > 0.0 {
            1.0 + vibrato.1 * (tau * vibrato.0 * t).sin()
        } else {
            1.0
        };
        let mut s = 0.0;
        for &(mult, amp, decay) in partials {
            let st = if stretch > 0.0 {
                1.0 + stretch * mult * mult
            } else {
                1.0
            };
            let penv = if decay > 0.0 { (-decay * t).exp() } else { 1.0 };
            s += amp * penv * (tau * 261.6256 * mult * st * vib * t).sin();
        }
        if noise > 0.0 {
            lp += 0.25 * (rand() * 2.0 - 1.0 - lp);
            s += noise * lp;
        }
        let v = env * s;
        *out = v as f32;
        peak = peak.max(v.abs());
    }
    let g = 0.9 / peak;
    for x in pcm.iter_mut() {
        *x = (*x as f64 * g) as f32;
    }
    pcm
}

#[test]
fn the_reference_voices_are_the_old_apps_voices() {
    // The port above against what bun printed from the TypeScript itself.
    for (family, (name, length, at, sum, squares)) in OLD_VOICES.iter().enumerate() {
        let pcm = old_voice(family);
        assert_eq!(pcm.len(), *length, "{name}");
        let frames = [0, 1, 7, 100, 1000, 4321, 12000, 24000, 33333, 40000];
        for (i, frame) in frames.iter().enumerate() {
            let got = pcm.get(*frame).copied().unwrap_or(0.0) as f64;
            assert!(
                (got - at[i]).abs() < 1e-7,
                "{name} frame {frame}: {got} where bun gave {}",
                at[i]
            );
        }
        assert!(
            (*pcm.last().unwrap() as f64 - at[10]).abs() < 1e-7,
            "{name} last"
        );
        let total: f64 = pcm.iter().map(|x| *x as f64).sum();
        let power: f64 = pcm.iter().map(|x| (*x as f64) * (*x as f64)).sum();
        assert!(
            (total - sum).abs() < 1e-5 && (power / squares - 1.0).abs() < 1e-9,
            "{name}: {total} {power}"
        );
    }
}

#[test]
fn every_voice_plays_as_the_old_sampler_played_the_old_voice() {
    let scratch = Scratch::new("families");
    // Two overlapping notes, one above and one below middle C, let go
    // before the end of the drawn note; the defaults of the old sampler.
    let vel = |v: f32| ((v * 65535.0 + 0.5) as u32) as f32 / 65535.0;
    let notes = [
        (0, 67u8, vel(0.9)),
        (14_400, 67, 0.0),
        (4_800, 48, vel(0.5)),
        (38_400, 48, 0.0),
    ];
    for (family, old) in OLD_VOICES.iter().enumerate() {
        let patch = format!(
            "node a test.notes key=67 velocity=0.9 off=0.3\nnode b test.notes key=48 velocity=0.5 on=0.1 off=0.8\nnode v audio.voice family={family}\nnode w audio.voice family={family}\nnode mix audio.mix\nnode out audio.out\nwire a.notes -> v.notes\nwire b.notes -> w.notes\nwire v.audio -> mix.a\nwire w.audio -> mix.b\nwire mix.audio -> out.audio\n"
        );
        let out = scratch.render(&patch, &[], "1.2");
        let pcm = old_voice(family);
        let mut want = vec![0.0f32; out.len()];
        for pair in [&notes[..2], &notes[2..]] {
            let (l, _) = old_sampler(
                &pcm,
                &pcm,
                24_000.0,
                60.0,
                (0.005, 0.08, 0.7, 0.12),
                0.8,
                pair,
                out.len(),
                false,
            );
            for (w, x) in want.iter_mut().zip(&l) {
                *w += x;
            }
        }
        // Within -80 dB: the rounding of the read position, times the slope
        // of the brightest partials, gives up to 3.5e-5 (reed).
        let worst = apart(&out, &want);
        assert!(worst < 1e-4, "{}: {worst} from the old sound", old.0);
        assert!(peak(&out) > 0.1, "{}", old.0);
    }
}

fn voice_patch(voice: &str, notes: &str, family: &str) -> String {
    format!(
        "node keys test.notes {notes}\nnode v audio.voice {voice}\n{family}node out audio.out\n\
         wire keys.notes -> v.notes\nwire v.audio -> out.audio\n"
    )
}

/// `family` going from 0 to 1 at 0.5 s.
const KEYS_TO_PIANO: &str = "node fam test.step low=0 high=1 at=0.5\nwire fam.value -> v.family\n";

#[test]
fn a_new_family_sounds_for_the_notes_after_it_is_drawn_and_the_old_rings_on() {
    let scratch = Scratch::new("voicechange");
    let render = |voice: &str, notes: &str, family: &str| {
        scratch.render(&voice_patch(voice, notes, family), &[], "3")
    };
    // Keys from 0 s to 1 s, with the change to piano at 0.5 s, and a second
    // note at 2 s.
    let changed = render(
        "",
        "key=60 off=1 key2=67 count2=1 on2=2 off2=2.6",
        KEYS_TO_PIANO,
    );
    // The note held through the change is the keys note it began as.
    let keys = render("family=0", "key=60 off=1", "");
    assert!(
        peak(&keys[24_000..48_000]) > 0.02,
        "still sounding at the change"
    );
    let first = apart(&changed[..90_000], &keys[..90_000]);
    assert!(first < 1e-6, "{first} from the keys note");
    // The note after it is piano, as in a render of piano alone.
    let piano = render("family=1", "key=67 on=2 off=2.6", "");
    assert!(peak(&piano[96_000..]) > 0.1);
    let second = apart(&changed[96_000..], &piano[96_000..]);
    assert!(second < 1e-6, "{second} from the piano note");
}

#[test]
fn a_new_family_is_drawn_over_many_blocks() {
    let scratch = Scratch::new("voicedraw");
    let render = |voice: &str, notes: &str, family: &str| {
        scratch.render(&voice_patch(voice, notes, family), &[], "1.5")
    };
    // Piano's note is 48,000 frames at 24 kHz: drawn 16 frames for each
    // frame played, it is ready 3,000 frames (62.5 ms) after the change. A
    // note 10 ms after the change still plays keys; one 0.2 s after plays
    // piano.
    for (on, family, name) in [(0.51, 0, "keys"), (0.7, 1, "piano")] {
        let notes = format!("key=64 on={on} off=1");
        let changed = render("", &notes, KEYS_TO_PIANO);
        let alone = render(&format!("family={family}"), &notes, "");
        assert!(peak(&alone) > 0.1);
        let gap = apart(&changed, &alone);
        assert!(gap < 1e-6, "a note at {on} s is {gap} from {name}");
    }
}

#[test]
fn a_voice_of_a_family_two_changes_ago_fades_before_its_note_is_drawn_over() {
    let scratch = Scratch::new("voicethird");
    // Keys held from 0 s, piano chosen at 0.1 s and epiano at 0.3 s: the
    // keys note is drawn over for epiano, so its voice ends, but in 5 ms,
    // not at once.
    let family = "node f1 test.step low=0 high=1 at=0.1
node f2 test.step low=0 high=1 at=0.3
\
                  node fam ctl.add
wire f1.value -> fam.a
wire f2.value -> fam.b
\
                  wire fam.value -> v.family
";
    let out = scratch.render(&voice_patch("", "key=48 off=2", family), &[], "0.6");
    let end = out.iter().rposition(|s| *s != 0.0).unwrap();
    assert!(
        (14_400..19_200).contains(&end),
        "the keys voice ends soon after 0.3 s, not at {end}"
    );
    let before = peak(&out[end - 4_800..end - 2_400]);
    let last = peak(&out[end - 24..=end]);
    assert!(
        last < 0.01 * before,
        "it fades: {last} in its last half millisecond, {before} before"
    );
}

// ---------------------------------------------------------------------------
// The old Karplus-Strong string as it was written: f32 throughout, a gate of 1 ms up and 10 ms down, gain 0.5.
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct OldString {
    buf: Vec<f32>,
    idx: usize,
    len: usize,
    note: u8,
    stamp: u64,
    active: bool,
    env: OldAdsr,
    amp: f32,
}

/// The old string instrument through `frames` frames at 48 kHz with these
/// note events: `(frame, key, velocity)`, a velocity of 0 letting go.
fn old_string(notes: &[(usize, u8, f32)], frames: usize) -> Vec<f32> {
    let sr = 48_000.0f32;
    let fresh = OldString {
        buf: vec![0.0; 16_384],
        idx: 0,
        len: 2,
        note: 0,
        stamp: 0,
        active: false,
        env: OldAdsr::new(sr, 0.001, 0.0, 1.0, 0.010),
        amp: 0.0,
    };
    let mut voices = vec![fresh; 16];
    let mut stamp = 0u64;
    let mut out = vec![0.0f32; frames];
    let flush = |x: f32| if x.abs() < 1.0e-30 { 0.0 } else { x };
    for (f, sample) in out.iter_mut().enumerate() {
        for &(_, key, velocity) in notes.iter().filter(|e| e.0 == f) {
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
                v.note = key;
                v.stamp = stamp;
                stamp += 1;
                v.active = true;
                // pluck
                let freq = 440.0 * 2.0f32.powf((key as f32 - 69.0) / 12.0);
                let l = ((sr / freq) as usize).clamp(2, v.buf.len());
                v.len = l;
                v.idx = 0;
                let mut state: u32 = (0x2545_f491 ^ (l as u32).wrapping_mul(2_654_435_761)) | 1;
                let mut lp = 0.0f32;
                let mut peak = 0.0f32;
                for s in v.buf[..l].iter_mut() {
                    state ^= state << 13;
                    state ^= state >> 17;
                    state ^= state << 5;
                    let white = (state as f32 / u32::MAX as f32) * 2.0 - 1.0;
                    lp += 0.35 * (white - lp);
                    *s = lp;
                    peak = peak.max(lp.abs());
                }
                if peak > 0.0 {
                    let g = 0.9 / peak;
                    for s in v.buf[..l].iter_mut() {
                        *s *= g;
                    }
                }
                v.amp = velocity;
                v.env.level = 0.0;
                v.env.stage = Stage::Attack;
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
            let cur = v.buf[v.idx];
            let next = if v.idx + 1 == v.len { 0 } else { v.idx + 1 };
            let nxt = v.buf[next];
            v.buf[v.idx] = flush(0.5 * (cur + nxt) * 0.999);
            v.idx = next;
            *sample += cur * g * v.amp * 0.5;
            if v.env.stage == Stage::Idle {
                v.active = false;
            }
        }
    }
    out
}

/// The old tests' pitch of a plucked string: the shortest lag whose
/// autocorrelation is a local peak within 85% of the highest, past the
/// first quarter of `samples`.
fn pitch_by_lag(samples: &[f32], rate: f32) -> f32 {
    let win = &samples[samples.len() / 4..];
    let (min_lag, max_lag) = ((rate / 1200.0) as usize, (rate / 80.0) as usize);
    let corr: Vec<f32> = (0..=max_lag)
        .map(|lag| {
            if lag < min_lag {
                0.0
            } else {
                (0..win.len() - lag).map(|i| win[i] * win[i + lag]).sum()
            }
        })
        .collect();
    let best = corr.iter().fold(0.0f32, |a, b| a.max(*b));
    let lag = (min_lag + 1..max_lag)
        .find(|&l| corr[l] >= 0.85 * best && corr[l] >= corr[l - 1] && corr[l] >= corr[l + 1])
        .unwrap();
    rate / lag as f32
}

fn string_patch(string: &str, notes: &str) -> String {
    format!(
        "node keys test.notes {notes}\nnode s audio.string {string}\nnode out audio.out\n\
         wire keys.notes -> s.notes\nwire s.audio -> out.audio\n"
    )
}

#[test]
fn a_string_plays_as_the_old_one_note_for_note() {
    let scratch = Scratch::new("string-old");
    // Eighteen notes over sixteen voices, so two are taken from the oldest.
    let out = scratch.render(
        &string_patch(
            "",
            "key=50 count=9 velocity=0.8 off=0.6 key2=62 count2=9 on2=0.1 off2=0.9",
        ),
        &[],
        "1.2",
    );
    let vel = ((0.8f32 * 65535.0 + 0.5) as u32) as f32 / 65535.0;
    let mut notes = Vec::new();
    for k in 0..9u8 {
        notes.push((0, 50 + k, vel));
        notes.push((28_800, 50 + k, 0.0));
        notes.push((4_800, 62 + k, vel));
        notes.push((43_200, 62 + k, 0.0));
    }
    let want = old_string(&notes, out.len());
    let worst = apart(&out, &want);
    assert!(worst < 1e-6, "differs from the old string by {worst}");
    assert!(peak(&out) > 0.5);
}

#[test]
fn a_string_sounds_rings_and_stops_as_the_old_tests_asked() {
    let scratch = Scratch::new("string-ring");
    // The old golden render: middle C at full velocity, let go after nine
    // blocks of 256 frames, and heard to the end of 400 more.
    let out = scratch.render(&string_patch("", "key=60 off=0.048"), &[], "2.2");
    assert!(peak(&out[..256]) > 0.02, "pluck silent");
    assert!(
        peak(&out[256..2304]) > 0.02,
        "no ring past the first period"
    );
    let tail = &out[2304 + 399 * 256..2304 + 400 * 256];
    assert!(peak(tail) < 5e-2, "did not ring down: {}", peak(tail));
    // The gate falls 80 dB in 92 ms, and then the voice is free.
    assert!(peak(&out[2304 + 4800..2304 + 9600]) == 0.0);

    // A4 at 440 Hz, within the old test's 25 Hz.
    let a4 = scratch.render(&string_patch("", "key=69 velocity=0.79"), &[], "0.1");
    let hz = pitch_by_lag(&a4[..8 * 512], 48_000.0);
    assert!((hz - 440.0).abs() < 25.0, "A4 at {hz} Hz");

    // The old decay test: blocks of 512 at A2, each later one quieter.
    let a2 = scratch.render(&string_patch("", "key=45 velocity=0.945"), &[], "0.4");
    let early = peak(&a2[..1024]);
    let late = peak(&a2[1024..2048]);
    let very_late = peak(&a2[6144..7168]);
    assert!(
        early > late && very_late < early,
        "{early} {late} {very_late}"
    );
}

#[test]
fn a_string_moves_damps_and_holds_with_its_inputs() {
    let scratch = Scratch::new("string-inputs");
    // A3 transposed an octave up is A4.
    let up = scratch.render(&string_patch("transpose=12", "key=57"), &[], "0.1");
    let a4 = scratch.render(&string_patch("", "key=69"), &[], "0.1");
    assert_eq!(up, a4);
    // Less damping rings down sooner: C3 goes round its line 130 times a
    // second, so after one it is down by (0.99 / 0.999)^130, about 0.3.
    let loose = scratch.render(&string_patch("damping=0.99", "key=48"), &[], "1");
    let tight = scratch.render(&string_patch("", "key=48"), &[], "1");
    let end = 47_000..48_000;
    assert!(
        (peak(&loose[end.clone()]) / peak(&tight[end.clone()]) - 0.31).abs() < 0.03,
        "{} {}",
        peak(&loose[end.clone()]),
        peak(&tight[end])
    );
    // The pedal holds a let-go string until it comes up at 0.3 s.
    let patch = "node keys test.notes key=48 off=0.1\nnode pedal test.step low=1 high=0 at=0.3\n\
                 node s audio.string\nnode out audio.out\n\
                 wire keys.notes -> s.notes\nwire pedal.value -> s.pedal\nwire s.audio -> out.audio\n";
    let held = scratch.render(patch, &[], "0.5");
    assert!(peak(&held[13_000..14_000]) > 0.05, "pedal let it go");
    assert!(peak(&held[19_500..24_000]) == 0.0, "pedal held it on");
}

// ---- audio.drums, and note.range ----------------------------------------------------

/// The kit, hit once on `key` at the start.
fn hit(name: &str, key: u8, more: &str) -> Vec<f32> {
    let patch = format!(
        "node n test.notes key={key} off=0.05\nnode kit audio.drums {more}\nnode out audio.out\n\
         wire n.notes -> kit.notes\nwire kit.audio -> out.audio\n"
    );
    Scratch::new(name).render(&patch, &[], "1")
}

/// How often a sound crosses zero in its first tenth of a second: low for a drum, high for a cymbal.
fn crossings(samples: &[f32]) -> usize {
    samples[..4800]
        .windows(2)
        .filter(|pair| (pair[0] < 0.0) != (pair[1] < 0.0))
        .count()
}

#[test]
fn every_drum_sounds_at_once_and_stops_by_itself() {
    for key in [36, 37, 38, 39, 41, 42, 45, 46, 48, 49, 51, 54, 56] {
        let sound = hit("drums", key, "");
        assert!(sound.iter().all(|x| x.is_finite()), "key {key}");
        let loudest = peak(&sound);
        assert!(
            (0.1..1.0).contains(&loudest),
            "key {key} peaks at {loudest}"
        );
        assert!(peak(&sound[..1440]) > loudest * 0.3, "key {key} comes late");
        assert!(
            rms(&sound[43_200..]) < rms(&sound[..4800]) * 0.6,
            "key {key} does not fade"
        );
    }
    let (kick, hat) = (
        crossings(&hit("drums", 36, "")),
        crossings(&hit("drums", 42, "")),
    );
    assert!(kick < 40 && hat > 800, "kick {kick}, hat {hat}");
}

#[test]
fn a_kit_is_on_every_octave_of_a_keyboard() {
    // C of any octave past the drum keys is the kick.
    assert_eq!(hit("octave", 36, ""), hit("octave", 72, ""));
    assert_eq!(hit("octave", 38, ""), hit("octave", 26, ""));
}

#[test]
fn a_closed_hat_stops_the_open_one() {
    let patch = |second: u8| {
        format!(
            "node n test.notes key=46 off=0.05 key2={second} count2=1 on2=0.1 off2=0.15\nnode kit audio.drums\nnode out audio.out\n\
             wire n.notes -> kit.notes\nwire kit.audio -> out.audio\n"
        )
    };
    let scratch = Scratch::new("hats");
    let closed = scratch.render(&patch(42), &[], "0.5");
    let rung = hit("hats", 46, "");
    assert!(rms(&closed[14_400..19_200]) < rms(&rung[14_400..19_200]) * 0.2);
}

#[test]
fn two_sources_play_one_instrument_and_a_key_held_on_both_ends_with_the_last() {
    let scratch = Scratch::new("note_mix");
    let heard = |a: &str, b: &str| {
        scratch.render(
            &format!(
                "node x test.notes {a}\nnode y test.notes {b}\nnode m note.mix\nnode s audio.poly\nnode out audio.out\n\
                 wire x.notes -> m.a\nwire y.notes -> m.b\nwire m.notes -> s.notes\nwire s.audio -> out.audio\n"
            ),
            &[],
            "1",
        )
    };
    let silent = |x: &[f32]| peak(x) < 0.01;
    // One after the other: both are heard, whichever input they come in on.
    let (one, other) = (
        heard("key=57 off=0.2", "key=57 on=0.6 off=0.8"),
        heard("key=57 on=0.6 off=0.8", "key=57 off=0.2"),
    );
    assert_eq!(one, other);
    assert!(
        !silent(&one[4800..9600]) && silent(&one[24_000..28_000]) && !silent(&one[30_000..38_000])
    );
    // The same key on both: the first to let go leaves it held.
    let both = heard("key=57 off=0.2", "key=57 on=0.1 off=0.6");
    assert!(!silent(&both[20_000..28_000]) && silent(&both[43_200..]));
}

#[test]
fn a_mix_is_stereo_when_one_of_its_sounds_is() {
    let scratch = Scratch::new("wide_mix");
    let mix = |a: &str, b: &str| {
        let out = scratch.render(&format!(
            "node tone audio.sine freq=440 level=0.5\nnode pan audio.pan pan=-1\nnode m audio.mix\nnode w audio.pan pan=0\nnode out audio.out\n\
             wire tone.audio -> pan.audio\nwire {a}.audio -> m.a\nwire {b}.audio -> m.b\nwire m.audio -> w.audio\nwire w.audio -> out.audio\n"
        ), &[], "0.2");
        let (left, right) = sides(&out);
        (peak(&left), peak(&right))
    };
    // Left alone on the left, and the plain tone on both sides beside it.
    for (left, right) in [mix("pan", "tone"), mix("tone", "pan")] {
        assert!(
            right > 0.4 && left > right * 1.5,
            "left {left}, right {right}"
        );
    }
}

#[test]
fn a_range_lets_its_keys_through_and_moves_them() {
    let scratch = Scratch::new("range");
    let heard = |key: u8, range: &str| {
        scratch.render(
            &format!(
                "node n test.notes key={key} off=0.4\nnode r note.range {range}\nnode s audio.poly\nnode out audio.out\n\
                 wire n.notes -> r.notes\nwire r.notes -> s.notes\nwire s.audio -> out.audio\n"
            ),
            &[],
            "1",
        )
    };
    let whole = heard(57, "");
    assert!(peak(&whole) > 0.1);
    // Both ends are in it, and what is outside is not heard.
    assert_eq!(heard(57, "low=57 high=57"), whole);
    assert_eq!(peak(&heard(57, "low=58")), 0.0);
    assert_eq!(peak(&heard(57, "high=56")), 0.0);
    // Moved, it plays the other key, and that key ends with the one that was pressed.
    assert_eq!(heard(45, "high=45 transpose=12"), whole);
    assert!(peak(&whole[43_200..]) < 0.01);
}

fn slicer_patch(slicer: &str, notes: &str) -> String {
    format!(
        "node keys test.notes {notes}\nnode chop audio.slicer {slicer}\nnode out audio.out\n\
         wire keys.notes -> chop.notes\nwire chop.audio -> out.audio\n"
    )
}

#[test]
fn slices_played_in_time_are_the_sample_as_it_was() {
    let scratch = Scratch::new("slices");
    let pcm = sine(9_600, 200.3 / 48_000.0, 0.6);
    let file = scratch.wav("tone.wav", &Wav::mono(48_000, pcm.clone()));
    let play = |slicer: &str, notes: &str| {
        let patch = slicer_patch(slicer, notes);
        let (left, right) = sides(&scratch.render(&patch, &[(&file, "chop.sample")], "0.3"));
        assert_eq!(left, right, "a mono sample is in the middle");
        left
    };
    // The second half starts where the first ends, 0.1 s on.
    let whole = play("slices=2", "key=36 key2=37 count2=1 on2=0.1");
    assert!(
        apart(&whole[48..9_600], &pcm[48..]) < 1e-4,
        "{}",
        apart(&whole[48..9_600], &pcm[48..])
    );
    assert_eq!(peak(&whole[9_600..]), 0.0);
    // One key is its slice alone, and gone within a thousandth of a second.
    let third = play("slices=4", "key=38");
    assert!(apart(&third[48..2_400], &pcm[4_848..7_200]) < 1e-4);
    assert_eq!(peak(&third[2_450..]), 0.0);
    // Every key plays one: past the last slice, and under the first.
    assert_eq!(play("slices=4", "key=42"), third);
    assert_eq!(play("slices=4", "key=34"), third);
    // The crop comes first: a quarter of the second half.
    let cropped = play("slices=4 start=0.5 first=60", "key=61");
    assert!(apart(&cropped[48..1_200], &pcm[6_048..7_200]) < 1e-4);
    // Twice as fast is half as long.
    assert_eq!(peak(&play("slices=4 speed=2", "key=36")[1_250..]), 0.0);
}

#[test]
fn slices_begin_at_the_strongest_hits() {
    let scratch = Scratch::new("hits");
    let pcm = sine(9_600, 200.3 / 48_000.0, 0.6);
    let file = scratch.wav("tone.wav", &Wav::mono(48_000, pcm.clone()));
    let play = |slicer: &str, key: u32| {
        let slicer = format!("hits=\"0.15 0.05 0.002 0.1\" {slicer}");
        let patch = slicer_patch(&slicer, &format!("key={key}"));
        sides(&scratch.render(&patch, &[(&file, "chop.sample")], "0.3")).0
    };
    let same = |heard: &[f32], from: usize, to: usize| {
        let long = to - from;
        assert!(apart(&heard[48..long], &pcm[from + 48..to]) < 1e-4);
        assert_eq!(peak(&heard[long + 50..]), 0.0, "{from} to {to}");
    };
    // Three pieces are cut at the two strongest hits, in the order of the sample.
    same(&play("slices=3", 36), 0, 2_400);
    same(&play("slices=3", 37), 2_400, 7_200);
    same(&play("slices=3", 38), 7_200, 9_600);
    // More have one for the next, and there are no more than hits: the one at
    // the very start is the first piece.
    same(&play("slices=8", 38), 4_800, 7_200);
    same(&play("slices=8", 40), 0, 2_400);
    // Only those in the crop count.
    same(&play("slices=8 start=0.3", 37), 4_800, 7_200);
    // Even pieces when asked, or when no hit is in the crop.
    same(&play("slices=2 even=1", 37), 4_800, 9_600);
    same(&play("slices=2 start=0.8", 37), 8_640, 9_600);
}

#[test]
fn a_slice_stops_the_one_before_it_and_stops_with_its_key_when_asked() {
    let scratch = Scratch::new("cut");
    let file = scratch.wav("flat.wav", &Wav::mono(48_000, vec![0.25; 9_600]));
    let play = |slicer: &str, notes: &str| {
        let patch = slicer_patch(&format!("slices=2 {slicer}"), notes);
        sides(&scratch.render(&patch, &[(&file, "chop.sample")], "0.2")).0
    };
    let two = "key=36 key2=37 count2=1 on2=0.05";
    assert!(
        (peak(&play("", two)) - 0.25).abs() < 1e-5,
        "one at a time, and no louder where they meet"
    );
    assert!(
        (peak(&play("cut=0", two)) - 0.5).abs() < 1e-5,
        "both together"
    );
    let short = "key=36 off=0.02";
    assert!(
        (play("", short)[2_400] - 0.25).abs() < 1e-5,
        "it plays to its end"
    );
    assert_eq!(
        peak(&play("held=1", short)[1_020..]),
        0.0,
        "it stops with its key"
    );
    // It comes in and goes without a step.
    let steps = play("held=1", short);
    let most = steps
        .windows(2)
        .fold(0.0f32, |m, w| m.max((w[1] - w[0]).abs()));
    assert!(most < 0.006, "{most}");
}
