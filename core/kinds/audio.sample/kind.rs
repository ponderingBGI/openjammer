/// Where the sample is being played, in frames of the file, and whether it
/// is playing: 0 still, 1 playing, 2 triggered before its bytes came.
pub struct State {
    at: f64,
    playing: u32,
    /// Which of the triggers of a round came last, counted from 1.
    turn: u32,
    /// The number it carried.
    number: f32,
}

/// A trigger that came before the bytes: it starts at the crop when they
/// come.
const WAITING: u32 = 2;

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

/// The frames `start` to `end` mark, as parts of `frames`, the end not
/// played.
fn crop(frames: usize, start: f32, end: f32) -> (usize, usize) {
    let at = |part: f32| ((part.clamp(0.0, 1.0) as f64 * frames as f64 + 0.5) as usize).min(frames);
    (at(start), at(end))
}

pub fn process(state: &mut State, p: &Ports) {
    let bytes = p.bytes(IN_SAMPLE);
    let found = wav(bytes);
    let events = p.events(IN_PLAY);
    let level = p.value(IN_LEVEL);
    let wide = p.channels(OUT_AUDIO);
    let step = match &found {
        Some(wav) => wav.rate as f64 / p.sample_rate as f64 * p.value(IN_SPEED) as f64,
        None => 0.0,
    };
    // The part that plays, in frames of the file: `start` to `end` as parts
    // of its length. An end at or before the start plays nothing.
    let (first, last) = match &found {
        Some(wav) => crop(wav.frames, p.value(IN_START), p.value(IN_END)),
        None => (0, 0),
    };
    // Bytes that come after a trigger play from the crop's start.
    if found.is_some() && state.playing == WAITING {
        state.at = first as f64;
        state.playing = u32::from(first < last);
    }
    let round = p.value(IN_LOOP) as u32;
    let mut next = 0;
    for frame in 0..p.frames {
        // A trigger starts the sample again on its own frame; without bytes
        // it waits for them.
        while next < events.len() && events[next].frame as usize <= frame {
            // A loop goes on through the triggers that fall within it: one of
            // four bars starts anew at every fourth. A jump in what they
            // count, a song that is played from its start, begins a round.
            let number = events[next].value();
            let on = state.playing != 0 && (number == state.number || number == state.number + 1.0);
            state.number = number;
            state.turn = if on && state.turn < round { state.turn + 1 } else { 1 };
            if state.turn > 1 {
                next += 1;
                continue;
            }
            state.at = first as f64;
            state.playing = match found {
                Some(_) => u32::from(first < last),
                None => WAITING,
            };
            next += 1;
        }
        // An end moved before where it plays stops it before a frame past
        // the end is heard.
        if state.playing == 1 && found.is_some() && state.at >= last as f64 {
            // A loop goes round by itself too, so that nothing is missing
            // where a bar is a frame longer than another.
            state.playing = u32::from(round > 0 && first < last);
            if state.playing == 1 {
                state.at = first as f64 + (state.at - last as f64) % (last - first) as f64;
            }
        }
        let Some(wav) = found.as_ref().filter(|_| state.playing == 1) else {
            for channel in 0..wide {
                p.output_channel(OUT_AUDIO, channel)[frame] = 0.0;
            }
            continue;
        };
        let whole = state.at as usize;
        let part = (state.at - whole as f64) as f32;
        // Nothing past the end of the part is heard, even between two frames.
        // A loop goes on at its start there.
        let read = |channel: usize| {
            let a = wav.sample(bytes, whole, channel);
            if part == 0.0 || (whole + 1 >= last && round == 0) {
                return a;
            }
            let after = if whole + 1 >= last { first } else { whole + 1 };
            a + (wav.sample(bytes, after, channel) - a) * part
        };
        if wide == 1 {
            let both = match wav.channels {
                1 => read(0),
                _ => (read(0) + read(1)) * 0.5,
            };
            p.output_channel(OUT_AUDIO, 0)[frame] = both * level;
        } else {
            for channel in 0..wide {
                p.output_channel(OUT_AUDIO, channel)[frame] = read(channel) * level;
            }
        }
        state.at += step;
        if state.at >= last as f64 && round == 0 {
            state.playing = 0;
        }
    }
}
