/// Frames in a partition: the latency, and how many frames a block of
/// work covers.
const N: usize = 256;
/// The size of the transform: two partitions.
const M: usize = 2 * N;
/// The bins of a real sound's spectrum that are kept: the rest mirror them.
const BINS: usize = N + 1;
/// The most partitions an impulse has: 524,288 frames, 10.9 s at 48 kHz.
const MOST_PARTS: usize = 2048;
/// Partitions of a new impulse made ready in one run, so a long one is
/// spread over a few blocks rather than holding one up.
const PREPARE: usize = 32;
/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// A uniformly partitioned convolution by overlap-save: the impulse cut
/// into partitions of `N` frames, each kept as a spectrum, and the spectra
/// of the last `MOST_PARTS` blocks of sound that came in.
pub struct State {
    /// The spectrum of each partition of each channel of the impulse.
    impulse: [[[f32; 2]; BINS * MOST_PARTS]; 2],
    /// The spectrum of each block that came in, for each channel, in a
    /// ring that `head` goes round.
    blocks: [[[f32; 2]; BINS * MOST_PARTS]; 2],
    /// The last two partitions of sound in, for each channel: the one
    /// before and the one being filled.
    sound: [[f32; M]; 2],
    /// What the last block of work gave, played while the next one fills.
    out: [[f32; N]; 2],
    twiddles: [[f32; 2]; M / 2],
    made: u32,
    fill: u32,
    head: u32,
    /// Partitions in the impulse, and those made ready so far.
    parts: u32,
    ready: u32,
    channels: u32,
    /// Channels of sound that came in at the last run.
    heard: u32,
    /// What the impulse's bytes were, to see when they change.
    print: [u32; 3],
    /// The rate the sound in it came in at, to see when it changes.
    rate: u32,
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
            if v.is_finite() {
                v
            } else {
                0.0
            }
        } else {
            half(bytes, self.start + index * 2) as u16 as i16 as f32 / 32768.0
        }
    }
}

/// Sine and cosine of `turns` of a circle, to the precision of an f64:
/// the transform needs better than the `sine` helper's 0.1%.
fn turn(turns: f64) -> (f64, f64) {
    let x = turns * 2.0 * core::f64::consts::PI;
    let (mut sin, mut cos) = (0.0, 0.0);
    let mut term = 1.0;
    let mut n = 0;
    // x^n / n!, until it is far below an f64's precision for |x| <= pi.
    while n < 40 {
        match n % 4 {
            0 => cos += term,
            1 => sin += term,
            2 => cos -= term,
            _ => sin -= term,
        }
        n += 1;
        term *= x / n as f64;
    }
    (sin, cos)
}

/// The discrete Fourier transform of `a`, in place, by halving.
fn transform(a: &mut [[f32; 2]; M], twiddles: &[[f32; 2]; M / 2]) {
    let mut j = 0;
    for i in 1..M {
        let mut bit = M >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            a.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= M {
        let (half, step) = (len / 2, M / len);
        let mut start = 0;
        while start < M {
            for k in 0..half {
                let w = twiddles[k * step];
                let (u, v) = (a[start + k], a[start + k + half]);
                let t = [v[0] * w[0] - v[1] * w[1], v[0] * w[1] + v[1] * w[0]];
                a[start + k] = [u[0] + t[0], u[1] + t[1]];
                a[start + k + half] = [u[0] - t[0], u[1] - t[1]];
            }
            start += len;
        }
        len *= 2;
    }
}

/// A few words of the impulse's bytes and where they lie, and everything
/// its header says, which change when the bytes do.
fn fingerprint(bytes: &[u8], wav: Option<&Wav>) -> [u32; 3] {
    let mut hash = 0x811c_9dc5u32;
    let mut mix = |word: u32| {
        for byte in word.to_le_bytes() {
            hash = (hash ^ byte as u32).wrapping_mul(0x0100_0193);
        }
    };
    if let Some(w) = wav {
        for word in [w.start, w.frames, w.channels, w.float as usize] {
            mix(word as u32);
        }
        mix(w.rate.to_bits());
    }
    let step = (bytes.len() / 64).max(1);
    let mut at = 0;
    while at < bytes.len() {
        mix(bytes[at] as u32);
        at += step;
    }
    [bytes.as_ptr() as u32, bytes.len() as u32, hash]
}

impl State {
    /// Make the spectrum of partition `part` of the impulse, for each of
    /// its channels, at the patch's rate.
    fn prepare(&mut self, wav: &Wav, bytes: &[u8], part: usize, rate: f32) {
        let ratio = wav.rate / rate;
        for c in 0..self.channels as usize {
            let mut a = [[0.0f32; 2]; M];
            for (i, a) in a.iter_mut().take(N).enumerate() {
                let frame = part * N + i;
                a[0] = if ratio == 1.0 {
                    wav.sample(bytes, frame, c)
                } else {
                    // Another rate is read between its samples.
                    let at = frame as f32 * ratio;
                    let whole = at as usize;
                    let x = wav.sample(bytes, whole, c);
                    x + (at - whole as f32) * (wav.sample(bytes, whole + 1, c) - x)
                };
            }
            transform(&mut a, &self.twiddles);
            self.impulse[c][part * BINS..(part + 1) * BINS].copy_from_slice(&a[..BINS]);
        }
    }

    /// A block of `N` frames has come in: put its spectrum in the ring and
    /// work out the next block of sound for each channel out.
    fn work(&mut self, ins: usize) {
        let head = self.head as usize;
        for c in 0..ins {
            let mut a = [[0.0f32; 2]; M];
            for (a, x) in a.iter_mut().zip(self.sound[c].iter()) {
                a[0] = *x;
            }
            transform(&mut a, &self.twiddles);
            self.blocks[c][head * BINS..(head + 1) * BINS].copy_from_slice(&a[..BINS]);
            self.sound[c].copy_within(N.., 0);
        }
        let impulses = self.channels as usize;
        for c in 0..ins {
            // A mono sound through a stereo impulse hears both sides.
            let (first, last, weight) = match (ins, impulses) {
                (_, 0) => (0, 0, 0.0),
                (1, 2) => (0, 2, 0.5),
                _ => (c.min(impulses - 1), c.min(impulses - 1) + 1, 1.0),
            };
            let mut sum = [[0.0f32; 2]; M];
            for i in first..last {
                for p in 0..self.ready as usize {
                    let slot = (head + MOST_PARTS - p) % MOST_PARTS;
                    let x = &self.blocks[c][slot * BINS..(slot + 1) * BINS];
                    let h = &self.impulse[i][p * BINS..(p + 1) * BINS];
                    for ((s, x), h) in sum.iter_mut().zip(x).zip(h) {
                        s[0] += x[0] * h[0] - x[1] * h[1];
                        s[1] += x[0] * h[1] + x[1] * h[0];
                    }
                }
            }
            // The rest of the spectrum mirrors the first half; the inverse
            // transform is the transform of the conjugate, scaled.
            for k in 1..N {
                sum[M - k] = [sum[k][0], -sum[k][1]];
            }
            for s in sum.iter_mut() {
                s[1] = -s[1];
            }
            transform(&mut sum, &self.twiddles);
            let scale = weight / M as f32;
            for (out, s) in self.out[c].iter_mut().zip(&sum[N..]) {
                *out = s[0] * scale;
            }
        }
        self.head = ((head + 1) % MOST_PARTS) as u32;
    }
}

pub fn process(state: &mut State, p: &Ports) {
    if state.made == 0 {
        for (k, w) in state.twiddles.iter_mut().enumerate() {
            let (sin, cos) = turn(k as f64 / M as f64);
            *w = [cos as f32, -sin as f32];
        }
        state.made = 1;
    }
    let bytes = p.bytes(IN_IMPULSE);
    let wav = wav(bytes);
    // The patch's rate is in it too: partitions made at another rate read
    // the impulse at the wrong speed, so they are made again.
    let mut print = fingerprint(bytes, wav.as_ref());
    print[2] ^= p.sample_rate.to_bits();
    // Sound that came in at another rate is not convolved with partitions
    // made for this one, nor is what it was convolved into played: the
    // convolution starts again from silence, its tail too.
    let rate = p.sample_rate.to_bits();
    if rate != state.rate {
        state.rate = rate;
        state.blocks = [[[0.0; 2]; BINS * MOST_PARTS]; 2];
        state.sound = [[0.0; M]; 2];
        state.out = [[0.0; N]; 2];
        (state.fill, state.head) = (0, 0);
    }
    if print != state.print {
        state.print = print;
        // A new impulse starts again from its first partition: its tail
        // comes in over the next blocks.
        let (parts, channels) = match &wav {
            Some(w) => {
                let frames = (w.frames as f32 * p.sample_rate / w.rate) as usize + 1;
                (frames.div_ceil(N).min(MOST_PARTS), w.channels.min(2))
            }
            None => (0, 0),
        };
        (state.parts, state.ready, state.channels) = (parts as u32, 0, channels as u32);
    }
    if let Some(wav) = &wav {
        let end = (state.ready as usize + PREPARE).min(state.parts as usize);
        for part in state.ready as usize..end {
            state.prepare(wav, bytes, part, p.sample_rate);
        }
        state.ready = end as u32;
    }
    let (level, mix) = (p.value(IN_LEVEL), p.value(IN_MIX));
    let ins = p.channels(IN_AUDIO).min(2);
    // A side that comes back starts from silence, not from what it heard
    // before it went.
    for c in state.heard as usize..ins {
        state.blocks[c].fill([0.0; 2]);
        state.sound[c] = [0.0; M];
        state.out[c] = [0.0; N];
    }
    state.heard = ins as u32;
    for frame in 0..p.frames {
        let fill = state.fill as usize;
        for c in 0..ins {
            let x = p.input_channel(IN_AUDIO, c)[frame];
            let x = if x.is_nan() {
                0.0
            } else {
                x.clamp(-LOUDEST, LOUDEST)
            };
            state.sound[c][N + fill] = x;
            // What came in a partition ago, and what it was convolved into.
            let dry = state.sound[c][fill];
            let wet = state.out[c][fill];
            p.output_channel(OUT_AUDIO, c)[frame] = (1.0 - mix) * dry + mix * level * wet;
        }
        state.fill += 1;
        if state.fill as usize == N {
            state.fill = 0;
            state.work(ins);
        }
    }
    let seconds = match &wav {
        Some(w) => w.frames as f32 / w.rate,
        None => 0.0,
    };
    p.set(OUT_LENGTH, seconds);
}
