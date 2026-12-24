/// Slices that can sound at once.
const VOICES: usize = 8;
/// How long a slice takes to come in and to go, in seconds. A slice goes while
/// the next one comes in, so slices played in time are the sound as it was.
const FADE: f64 = 0.001;
/// The most pieces there are.
const MOST: usize = 64;
/// A piece is not shorter than this at the start of the crop, in seconds: a
/// hit there is the first piece.
const NEAR: f64 = 0.03;

/// One slice sounding: the key that started it, where it is in the file, the
/// frame its end is at, how loud it was hit, and how far it has come in and
/// gone out, from 0 to 1.
#[derive(Clone, Copy)]
pub struct Voice {
    at: f64,
    end: f64,
    key: u32,
    on: u32,
    going: u32,
    started: u32,
    amp: f32,
    comes: f32,
    goes: f32,
}

pub struct State {
    voices: [Voice; VOICES],
    /// Slices started so far, to find the oldest.
    count: u32,
}

/// What the header of a WAV file says about its sound.
struct Wav {
    /// Where the samples start in the file.
    start: usize,
    /// Frames, each one sample per channel.
    frames: usize,
    channels: usize,
    rate: f32,
    /// Four-byte floats; otherwise 16-bit whole numbers.
    float: bool,
}

fn word(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 4) {
        Some(b) => u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        None => 0,
    }
}

fn half(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 2) {
        Some(b) => u16::from_le_bytes([b[0], b[1]]) as u32,
        None => 0,
    }
}

/// Read the chunks of a RIFF WAVE file. Nothing for anything else, or for
/// a format this kind does not play.
fn wav(bytes: &[u8]) -> Option<Wav> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let (mut format, mut channels, mut rate, mut bits) = (0, 0, 0, 0);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = word(bytes, at + 4) as usize;
        let body = at + 8;
        match bytes.get(at..at + 4)? {
            b"fmt " => {
                format = half(bytes, body);
                channels = half(bytes, body + 2) as usize;
                rate = word(bytes, body + 4);
                bits = half(bytes, body + 14);
                // WAVE_FORMAT_EXTENSIBLE names the format in its sub-format.
                if format == 0xFFFE {
                    format = half(bytes, body + 24);
                }
            }
            b"data" => {
                let float = match (format, bits) {
                    (1, 16) => false,
                    (3, 32) => true,
                    _ => return None,
                };
                if channels == 0 || rate == 0 {
                    return None;
                }
                // A data chunk that says more than the file holds plays
                // what is there.
                let size = size.min(bytes.len() - body);
                let width = if float { 4 } else { 2 };
                return Some(Wav {
                    start: body,
                    frames: size / (width * channels),
                    channels,
                    rate: rate as f32,
                    float,
                });
            }
            _ => {}
        }
        at = body.checked_add(size)?.checked_add(size & 1)?;
    }
    None
}

impl Wav {
    /// One sample of one channel, from -1 to 1. Past the end is silence.
    fn sample(&self, bytes: &[u8], frame: usize, channel: usize) -> f32 {
        if frame >= self.frames {
            return 0.0;
        }
        let channel = channel.min(self.channels - 1);
        let index = frame * self.channels + channel;
        if self.float {
            let v = f32::from_bits(word(bytes, self.start + index * 4));
            if v.is_finite() { v } else { 0.0 }
        } else {
            half(bytes, self.start + index * 2) as u16 as i16 as f32 / 32768.0
        }
    }
}

/// Where each slice starts and the last one ends, in frames, between the parts
/// `start` and `end` of the file, and how many slices there are: `slices` of
/// the same length, or with `hits`, which are in seconds and the strongest
/// first, one from the start and one from each of the strongest.
fn cuts(slices: usize, wav: &Wav, start: f32, end: f32, hits: &str) -> ([f64; MOST + 1], usize) {
    let at = |part: f64| (part * wav.frames as f64 + 0.5) as usize as f64;
    let (start, end) = (start.clamp(0.0, 1.0) as f64, end.clamp(0.0, 1.0) as f64);
    let slices = slices.clamp(1, MOST);
    let mut cuts = [at(start); MOST + 1];
    let mut count = 1;
    let rate = wav.rate as f64;
    for hit in hits.split_ascii_whitespace() {
        if count == slices {
            break;
        }
        let Ok(hit) = hit.parse::<f32>() else {
            continue;
        };
        let hit = (hit as f64 * rate + 0.5) as usize as f64;
        if hit < cuts[0] + NEAR * rate || hit >= at(end) {
            continue;
        }
        // In its place among those before it.
        let mut n = count;
        while cuts[n - 1] > hit {
            cuts[n] = cuts[n - 1];
            n -= 1;
        }
        cuts[n] = hit;
        count += 1;
    }
    if count > 1 {
        cuts[count] = at(end);
        return (cuts, count);
    }
    let one = (end - start) / slices as f64;
    for (n, cut) in cuts.iter_mut().take(slices + 1).enumerate() {
        *cut = at(start + one * n as f64);
    }
    (cuts, slices)
}

/// A voice that is still, or else the one that started first.
fn choose(voices: &[Voice; VOICES]) -> usize {
    let mut oldest = 0;
    for (at, voice) in voices.iter().enumerate() {
        if voice.on == 0 {
            return at;
        }
        if voice.started < voices[oldest].started {
            oldest = at;
        }
    }
    oldest
}

pub fn process(state: &mut State, p: &Ports) {
    let wide = p.channels(OUT_AUDIO);
    let events = p.events(IN_NOTES);
    let bytes = p.bytes(IN_SAMPLE);
    let idle = events.is_empty() && state.voices.iter().all(|v| v.on == 0);
    let Some(wav) = (if idle { None } else { wav(bytes) }) else {
        for voice in state.voices.iter_mut() {
            voice.on = 0;
        }
        for channel in 0..wide {
            p.output_channel(OUT_AUDIO, channel).fill(0.0);
        }
        return;
    };
    let slices = (p.value(IN_SLICES) + 0.5) as usize;
    let first = (p.value(IN_FIRST) + 0.5) as i32;
    let (start, end) = (p.value(IN_START), p.value(IN_END));
    let (held, cut) = (p.value(IN_HELD) >= 0.5, p.value(IN_CUT) >= 0.5);
    let level = p.value(IN_LEVEL);
    let hits = if p.value(IN_EVEN) >= 0.5 { "" } else { p.text(IN_HITS) };
    let step = wav.rate as f64 / p.sample_rate as f64 * p.value(IN_SPEED) as f64;
    let pace = (1.0 / (FADE * p.sample_rate as f64).max(1.0)) as f32;
    let mut next = 0;
    for frame in 0..p.frames {
        while next < events.len() && events[next].frame as usize <= frame {
            if let Some(note) = events[next].note() {
                let key = note.key as u32;
                if note.on {
                    if cut {
                        for voice in state.voices.iter_mut() {
                            voice.going = 1;
                        }
                    }
                    // The keys past the last slice begin again at the first.
                    let (cuts, slices) = cuts(slices, &wav, start, end, hits);
                    let n = (key as i32 - first).rem_euclid(slices as i32) as usize;
                    let (at, end) = (cuts[n], cuts[n + 1]);
                    if at < end {
                        state.count += 1;
                        state.voices[choose(&state.voices)] = Voice {
                            at,
                            end,
                            key,
                            on: 1,
                            going: 0,
                            started: state.count,
                            amp: note.velocity,
                            comes: 0.0,
                            goes: 1.0,
                        };
                    }
                } else if held {
                    for voice in state.voices.iter_mut() {
                        if voice.key == key {
                            voice.going = 1;
                        }
                    }
                }
            }
            next += 1;
        }
        let mut sum = [0.0f32; 2];
        for voice in state.voices.iter_mut().filter(|v| v.on == 1) {
            if voice.at >= voice.end {
                voice.going = 1;
            }
            voice.comes = (voice.comes + pace).min(1.0);
            if voice.going == 1 {
                voice.goes -= pace;
            }
            let whole = voice.at as usize;
            if voice.goes <= 0.0 || whole >= wav.frames {
                voice.on = 0;
                continue;
            }
            let part = (voice.at - whole as f64) as f32;
            let read = |channel: usize| {
                let a = wav.sample(bytes, whole, channel);
                if part == 0.0 || whole + 1 >= wav.frames {
                    return a;
                }
                a + (wav.sample(bytes, whole + 1, channel) - a) * part
            };
            let gain = voice.comes * voice.goes * voice.amp * level;
            let (left, right) = match wav.channels {
                1 => {
                    let x = read(0);
                    (x, x)
                }
                _ => (read(0), read(1)),
            };
            sum[0] += left * gain;
            sum[1] += right * gain;
            voice.at += step;
        }
        if wide == 1 {
            p.output_channel(OUT_AUDIO, 0)[frame] = (sum[0] + sum[1]) * 0.5;
        } else {
            for (channel, x) in sum.iter().enumerate() {
                p.output_channel(OUT_AUDIO, channel)[frame] = *x;
            }
        }
    }
}
