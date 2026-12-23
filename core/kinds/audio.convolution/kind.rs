/// Frames in a partition: the latency, and how many frames a block of
/// work covers.
const N: usize = 256;
/// The size of the transform: two partitions.
const M: usize = 2 * N;
/// The bins of a real sound's spectrum that are kept: the rest mirror them.
const BINS: usize = N + 1;
/// A spectrum: the real parts of its bins, then the imaginary ones. Kept
/// apart, four bins are multiplied at a time.
type Spectrum = [[f32; BINS]; 2];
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
    impulse: [[Spectrum; MOST_PARTS]; 2],
    /// The spectrum of each block that came in, for each channel, in a
    /// ring that `head` goes round.
    blocks: [[Spectrum; MOST_PARTS]; 2],
    /// Whether that block held any sound; the spectrum of one that did not
    /// is not kept, and nothing is worked out from it.
    sounded: [[u32; MOST_PARTS]; 2],
    /// The spectrum of the next block of sound out as far as it is worked
    /// out, for each channel, and whether there is any sound in it.
    sum: [Spectrum; 2],
    summed: [u32; 2],
    /// Partitions of the impulse that are in `sum`. The first needs the
    /// block that is still coming in, so it is added last, and this is
    /// at least 1.
    added: u32,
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
            keep(&mut self.impulse[c][part], &a);
        }
    }

    /// Add partitions of the impulse to the next block of sound out, up to
    /// `end`. Only the first needs the block that is still coming in, so the
    /// others are added while it does: a long impulse is the same small piece
    /// of work in every run, not a big one each time a block is full.
    fn add(&mut self, ins: usize, end: usize) {
        let end = end.min(self.ready as usize);
        for p in self.added as usize..end {
            self.add_part(ins, p);
        }
        self.added = self.added.max(end as u32);
    }

    /// Add partition `p` of the impulse to the next block of sound out.
    fn add_part(&mut self, ins: usize, p: usize) {
        let slot = (self.head as usize + MOST_PARTS - p) % MOST_PARTS;
        for c in 0..ins {
            if self.sounded[c][slot] == 0 {
                continue;
            }
            self.summed[c] = 1;
            for i in sides(ins, self.channels as usize, c).0 {
                multiply(&mut self.sum[c], &self.blocks[c][slot], &self.impulse[i][p]);
            }
        }
    }

    /// Forget what is worked out of the next block of sound out.
    fn start_over(&mut self) {
        self.sum = [[[0.0; BINS]; 2]; 2];
        self.summed = [0; 2];
        self.added = 1;
    }

    /// A block of `N` frames has come in: put its spectrum in the ring and
    /// finish the next block of sound for each channel out.
    fn work(&mut self, ins: usize) {
        let head = self.head as usize;
        for c in 0..ins {
            let sounded = self.sound[c].iter().any(|x| *x != 0.0);
            self.sounded[c][head] = sounded as u32;
            if sounded {
                let mut a = [[0.0f32; 2]; M];
                for (a, x) in a.iter_mut().zip(self.sound[c].iter()) {
                    a[0] = *x;
                }
                transform(&mut a, &self.twiddles);
                keep(&mut self.blocks[c][head], &a);
            }
            self.sound[c].copy_within(N.., 0);
        }
        self.add(ins, MOST_PARTS);
        if self.ready > 0 {
            self.add_part(ins, 0);
        }
        for c in 0..ins {
            if self.summed[c] == 0 {
                self.out[c] = [0.0; N];
                continue;
            }
            // The rest of the spectrum mirrors the first half; the inverse
            // transform is the transform of the conjugate, scaled.
            let [re, im] = &self.sum[c];
            let mut a = [[0.0f32; 2]; M];
            for k in 0..BINS {
                a[k] = [re[k], -im[k]];
            }
            for k in 1..N {
                a[M - k] = [re[k], im[k]];
            }
            transform(&mut a, &self.twiddles);
            let scale = sides(ins, self.channels as usize, c).1 / M as f32;
            for (out, a) in self.out[c].iter_mut().zip(&a[N..]) {
                *out = a[0] * scale;
            }
        }
        self.start_over();
        self.head = ((head + 1) % MOST_PARTS) as u32;
    }
}

/// The channels of the impulse that channel `c` of the sound goes through,
/// and the level of each. A mono sound through a stereo impulse hears both.
fn sides(ins: usize, impulses: usize, c: usize) -> (core::ops::Range<usize>, f32) {
    match (ins, impulses) {
        (_, 0) => (0..0, 0.0),
        (1, 2) => (0..2, 0.5),
        _ => (c.min(impulses - 1)..c.min(impulses - 1) + 1, 1.0),
    }
}

/// Keep the first half of a real sound's transform.
fn keep(spectrum: &mut Spectrum, a: &[[f32; 2]; M]) {
    let [re, im] = spectrum;
    for (k, a) in a[..BINS].iter().enumerate() {
        (re[k], im[k]) = (a[0], a[1]);
    }
}

/// Add the product of two spectra to a third, bin by bin. A function of its
/// own, never inlined: that is how the compiler knows that the three do not
/// overlap, and takes four bins at a time.
#[inline(never)]
fn multiply(sum: &mut Spectrum, x: &Spectrum, h: &Spectrum) {
    let [sum_re, sum_im] = sum;
    let ([x_re, x_im], [h_re, h_im]) = (x, h);
    for k in 0..BINS {
        sum_re[k] += x_re[k] * h_re[k] - x_im[k] * h_im[k];
        sum_im[k] += x_re[k] * h_im[k] + x_im[k] * h_re[k];
    }
}

pub fn process(state: &mut State, p: &Ports) {
    if state.made == 0 {
        for (k, w) in state.twiddles.iter_mut().enumerate() {
            let (sin, cos) = turn(k as f64 / M as f64);
            *w = [cos as f32, -sin as f32];
        }
        (state.made, state.added) = (1, 1);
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
        state.sounded = [[0; MOST_PARTS]; 2];
        state.sound = [[0.0; M]; 2];
        state.out = [[0.0; N]; 2];
        (state.fill, state.head) = (0, 0);
        state.start_over();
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
        state.start_over();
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
        state.sounded[c].fill(0);
        state.sound[c] = [0.0; M];
        state.out[c] = [0.0; N];
    }
    if state.heard as usize != ins {
        state.heard = ins as u32;
        state.start_over();
    }
    let mut start = 0;
    while start < p.frames {
        let fill = state.fill as usize;
        let run = (N - fill).min(p.frames - start);
        for c in 0..ins {
            let input = &p.input_channel(IN_AUDIO, c)[start..start + run];
            let output = &mut p.output_channel(OUT_AUDIO, c)[start..start + run];
            let (before, now) = state.sound[c].split_at_mut(N);
            for (now, x) in now[fill..fill + run].iter_mut().zip(input) {
                *now = if x.is_nan() {
                    0.0
                } else {
                    x.clamp(-LOUDEST, LOUDEST)
                };
            }
            // What came in a partition ago, and what it was convolved into.
            let past = before[fill..fill + run]
                .iter()
                .zip(&state.out[c][fill..fill + run]);
            for (out, (dry, wet)) in output.iter_mut().zip(past) {
                *out = (1.0 - mix) * dry + mix * level * wet;
            }
        }
        state.fill += run as u32;
        start += run;
        if state.fill as usize == N {
            state.fill = 0;
            state.work(ins);
        } else {
            // As much of the impulse as there is of the block.
            state.add(ins, 1 + state.parts as usize * state.fill as usize / N);
        }
    }
    let seconds = match &wav {
        Some(w) => w.frames as f32 / w.rate,
        None => 0.0,
    };
    p.set(OUT_LENGTH, seconds);
}
