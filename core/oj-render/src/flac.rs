//! Writing sound as FLAC: lossless, about half the size of a WAV file.
//!
//! A small encoder of the format's simple parts, so that the core takes no
//! dependency for it: frames of 4,096 frames each, every channel coded on
//! its own as a constant, as one of the format's fixed predictors (orders 0
//! to 4) with partitioned Rice codes, or as it is (verbatim), whichever is
//! shortest. It leaves out the parts that would make the file smaller still
//! (linear prediction, stereo decorrelation), and it is deterministic: the
//! same samples always give the same bytes. The STREAMINFO block carries the
//! MD5 of the samples, as decoders check it.

/// Frames in a FLAC frame: the format's common block size.
const BLOCK: usize = 4096;

/// The most channels a FLAC stream holds.
pub const MAX_CHANNELS: usize = 8;

/// The bytes of a FLAC file of whole-number samples, `bits` (16 or 24) to a
/// sample: for each frame one sample per channel, each within the range of
/// `bits`.
pub fn bytes(samples: &[i32], channels: usize, rate: u32, bits: u32) -> Result<Vec<u8>, String> {
    let mut encoder = Encoder::new(channels, rate, bits)?;
    // One buffer: room for the head first, filled in once it is known, so
    // the frames are never copied.
    let mut out = Vec::with_capacity(HEAD + samples.len() * bits as usize / 16 + 64);
    out.resize(HEAD, 0);
    encoder.push(samples, &mut out);
    let head = encoder.finish(&mut out)?;
    out[..HEAD].copy_from_slice(&head);
    Ok(out)
}

/// The bytes of a file's head: `fLaC` and the STREAMINFO block.
const HEAD: usize = 42;

/// A FLAC file written a piece at a time: its frames as their samples come,
/// and its head (STREAMINFO, which counts the frames and carries their MD5)
/// last, to go before them. The same samples give the same bytes as
/// [`bytes`], however they are cut.
pub struct Encoder {
    channels: usize,
    rate: u32,
    bits: u32,
    pending: Vec<i32>,
    number: u64,
    frames: u64,
    md5: Md5,
    channel: Vec<i64>,
}

impl Encoder {
    /// An encoder of `channels` channels at `rate`, `bits` (16 or 24) to a
    /// sample, or why not.
    pub fn new(channels: usize, rate: u32, bits: u32) -> Result<Encoder, String> {
        if !(1..=MAX_CHANNELS).contains(&channels) {
            return Err(format!(
                "FLAC holds 1 to {MAX_CHANNELS} channels, not {channels}"
            ));
        }
        if !(bits == 16 || bits == 24) {
            return Err(format!("FLAC is written at 16 or 24 bits, not {bits}"));
        }
        if rate == 0 || rate >= 1 << 20 {
            return Err(format!("FLAC cannot hold a rate of {rate} Hz"));
        }
        Ok(Encoder {
            channels,
            rate,
            bits,
            pending: Vec::with_capacity(BLOCK * channels),
            number: 0,
            frames: 0,
            md5: Md5::default(),
            channel: vec![0i64; BLOCK],
        })
    }

    /// Take more samples, for each frame one per channel: the FLAC frames
    /// they fill are put at the end of `out`.
    pub fn push(&mut self, samples: &[i32], out: &mut Vec<u8>) {
        let width = self.bits as usize / 8;
        let mut buffer = Vec::with_capacity(samples.len().min(16 * 1024) * width);
        for chunk in samples.chunks(16 * 1024) {
            buffer.clear();
            for s in chunk {
                buffer.extend_from_slice(&s.to_le_bytes()[..width]);
            }
            self.md5.update(&buffer);
        }
        let whole = BLOCK * self.channels;
        let mut rest = samples;
        while !rest.is_empty() {
            let take = (whole - self.pending.len()).min(rest.len());
            self.pending.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
            if self.pending.len() == whole {
                let block = std::mem::take(&mut self.pending);
                self.frame(&block, out);
                self.pending = block;
                self.pending.clear();
            }
        }
    }

    /// The last FLAC frame, put at the end of `out`, and the head of the
    /// file, which goes before all of them.
    pub fn finish(mut self, out: &mut Vec<u8>) -> Result<Vec<u8>, String> {
        if !self.pending.is_empty() {
            let block = std::mem::take(&mut self.pending);
            self.frame(&block, out);
        }
        if self.frames >= 1 << 36 {
            return Err(format!("{} frames are more than FLAC counts", self.frames));
        }
        let mut head = Vec::with_capacity(HEAD);
        head.extend(b"fLaC");
        // STREAMINFO, the last metadata block (the high bit), 34 bytes.
        head.extend([0x80, 0, 0, 34]);
        let mut info = Bits::default();
        info.put(BLOCK as u64, 16); // the least block size
        info.put(BLOCK as u64, 16); // the most
        info.put(0, 24); // the least frame size: not known
        info.put(0, 24); // the most
        info.put(self.rate as u64, 20);
        info.put(self.channels as u64 - 1, 3);
        info.put(self.bits as u64 - 1, 5);
        info.put(self.frames, 36);
        head.extend(info.finish());
        head.extend(self.md5.finish());
        Ok(head)
    }

    /// One FLAC frame of `block`, at most [`BLOCK`] frames of samples.
    fn frame(&mut self, block: &[i32], out: &mut Vec<u8>) {
        let channels = self.channels;
        let size = block.len() / channels;
        let mut frame = Bits::default();
        frame.put(0b1111_1111_1111_1000, 16); // sync, fixed block size
        let size_code = if size == BLOCK { 0b1100 } else { 0b0111 };
        frame.put(size_code, 4);
        frame.put(rate_code(self.rate), 4);
        frame.put(channels as u64 - 1, 4); // each channel on its own
        frame.put(if self.bits == 16 { 0b100 } else { 0b110 }, 3);
        frame.put(0, 1);
        put_utf8(&mut frame, self.number);
        if size_code == 0b0111 {
            frame.put(size as u64 - 1, 16);
        }
        let head = frame.bytes_so_far();
        frame.put(crc8(&head) as u64, 8);
        for c in 0..channels {
            self.channel.clear();
            (self.channel).extend(block.iter().skip(c).step_by(channels).map(|&s| s as i64));
            subframe(&mut frame, &self.channel, self.bits);
        }
        let mut body = frame.finish();
        let crc = crc16(&body);
        body.extend(crc.to_be_bytes());
        out.extend(body);
        self.number += 1;
        self.frames += size as u64;
    }
}

/// The sample rate as a frame header names it, or 0: read it from
/// STREAMINFO.
fn rate_code(rate: u32) -> u64 {
    match rate {
        88_200 => 0b0001,
        176_400 => 0b0010,
        192_000 => 0b0011,
        8_000 => 0b0100,
        16_000 => 0b0101,
        22_050 => 0b0110,
        24_000 => 0b0111,
        32_000 => 0b1000,
        44_100 => 0b1001,
        48_000 => 0b1010,
        96_000 => 0b1011,
        _ => 0,
    }
}

/// One channel of a frame, coded the shortest way of those this encoder has.
fn subframe(out: &mut Bits, samples: &[i64], bits: u32) {
    if samples.iter().all(|&s| s == samples[0]) {
        out.put(0, 8); // constant
        out.put_signed(samples[0], bits);
        return;
    }
    let verbatim = samples.len() as u64 * bits as u64;
    let mut best: Option<(u64, usize, Rice)> = None;
    for order in 0..=4.min(samples.len() - 1) {
        let residual = residual(samples, order);
        let rice = Rice::choose(&residual, order, samples.len());
        let cost = order as u64 * bits as u64 + rice.cost;
        if best.as_ref().is_none_or(|(b, _, _)| cost < *b) {
            best = Some((cost, order, rice));
        }
    }
    match best {
        Some((cost, order, rice)) if cost < verbatim => {
            out.put(0b0001_0000 | (order as u64) << 1, 8); // fixed, of `order`
            for &s in &samples[..order] {
                out.put_signed(s, bits);
            }
            rice.write(out, &residual(samples, order), order, samples.len());
        }
        _ => {
            out.put(0b0000_0010, 8); // verbatim
            for &s in samples {
                out.put_signed(s, bits);
            }
        }
    }
}

/// What the fixed predictor of `order` leaves of each sample after the
/// first `order`.
fn residual(x: &[i64], order: usize) -> Vec<i64> {
    (order..x.len())
        .map(|n| match order {
            0 => x[n],
            1 => x[n] - x[n - 1],
            2 => x[n] - 2 * x[n - 1] + x[n - 2],
            3 => x[n] - 3 * x[n - 1] + 3 * x[n - 2] - x[n - 3],
            _ => x[n] - 4 * x[n - 1] + 6 * x[n - 2] - 4 * x[n - 3] + x[n - 4],
        })
        .collect()
}

/// A residual folded into a whole number: 0, -1, 1, -2, 2 ... as 0, 1, 2, 3, 4.
fn fold(r: i64) -> u64 {
    ((r << 1) ^ (r >> 63)) as u64
}

/// How a residual is coded: in `1 << order` partitions, each with its Rice
/// parameter.
struct Rice {
    /// Whether a parameter takes 5 bits rather than 4.
    wide: bool,
    order: u32,
    params: Vec<u32>,
    /// Bits it takes, its header included.
    cost: u64,
}

impl Rice {
    /// The partition order and parameters that code `residual` in the
    /// fewest bits, of those tried.
    fn choose(residual: &[i64], predictor: usize, size: usize) -> Rice {
        let folded: Vec<u64> = residual.iter().map(|&r| fold(r)).collect();
        let mut best: Option<Rice> = None;
        for order in 0..=8u32 {
            let parts = 1usize << order;
            if !size.is_multiple_of(parts) || size / parts <= predictor {
                break;
            }
            let mut params = Vec::with_capacity(parts);
            let mut cost = 2 + 4; // the coding method and the partition order
            let mut at = 0;
            for part in 0..parts {
                let len = size / parts - if part == 0 { predictor } else { 0 };
                let slice = &folded[at..at + len];
                at += len;
                let (k, bits) = best_parameter(slice);
                params.push(k);
                cost += bits;
            }
            let wide = params.iter().any(|&k| k > 14);
            cost += parts as u64 * if wide { 5 } else { 4 };
            if best.as_ref().is_none_or(|b| cost < b.cost) {
                best = Some(Rice {
                    wide,
                    order,
                    params,
                    cost,
                });
            }
        }
        best.unwrap_or(Rice {
            wide: true,
            order: 0,
            params: vec![30],
            cost: u64::MAX,
        })
    }

    fn write(&self, out: &mut Bits, residual: &[i64], predictor: usize, size: usize) {
        out.put(self.wide as u64, 2);
        out.put(self.order as u64, 4);
        let parts = 1usize << self.order;
        let mut at = 0;
        for (part, &k) in self.params.iter().enumerate() {
            out.put(k as u64, if self.wide { 5 } else { 4 });
            let len = size / parts - if part == 0 { predictor } else { 0 };
            for &r in &residual[at..at + len] {
                let u = fold(r);
                out.unary(u >> k);
                out.put(u & ((1 << k) - 1), k);
            }
            at += len;
        }
    }
}

/// The Rice parameter that codes `folded` in the fewest bits, near the one
/// its mean suggests, and how many bits that takes.
fn best_parameter(folded: &[u64]) -> (u32, u64) {
    let n = folded.len() as u64;
    let sum: u64 = folded.iter().sum();
    let mean = sum / n.max(1);
    let guess = (64 - mean.leading_zeros()).min(30);
    let cost = |k: u32| folded.iter().map(|u| (u >> k) + 1 + k as u64).sum::<u64>();
    let mut best = (guess, cost(guess));
    for k in [guess.saturating_sub(1), (guess + 1).min(30)] {
        let c = cost(k);
        if c < best.1 {
            best = (k, c);
        }
    }
    best
}

/// A frame number as FLAC writes it: in the shape of UTF-8, up to 36 bits.
fn put_utf8(out: &mut Bits, n: u64) {
    if n < 0x80 {
        return out.put(n, 8);
    }
    let mut more = 1;
    while n >= 1 << (5 * more + 6) && more < 6 {
        more += 1;
    }
    let lead = (0xFF00u64 >> (more + 1)) & 0xFF;
    out.put(lead | (n >> (6 * more)), 8);
    for i in (0..more).rev() {
        out.put(0x80 | ((n >> (6 * i)) & 0x3F), 8);
    }
}

/// Bits written from the most significant on.
#[derive(Default)]
struct Bits {
    bytes: Vec<u8>,
    word: u64,
    held: u32,
}

impl Bits {
    /// The low `n` bits of `value`, at most 56 at once.
    fn put(&mut self, value: u64, n: u32) {
        if n > 32 {
            self.put(value >> 32, n - 32);
            return self.put(value & 0xFFFF_FFFF, 32);
        }
        if n == 0 {
            return;
        }
        self.word = (self.word << n) | (value & ((1u64 << n) - 1));
        self.held += n;
        while self.held >= 8 {
            self.held -= 8;
            self.bytes.push((self.word >> self.held) as u8);
        }
        self.word &= (1u64 << self.held) - 1;
    }

    fn put_signed(&mut self, value: i64, n: u32) {
        self.put(value as u64 & ((1u64 << n) - 1), n);
    }

    /// `zeros` zero bits and a one.
    fn unary(&mut self, mut zeros: u64) {
        while zeros >= 32 {
            self.put(0, 32);
            zeros -= 32;
        }
        self.put(1, zeros as u32 + 1);
    }

    /// The whole bytes written so far.
    fn bytes_so_far(&self) -> Vec<u8> {
        self.bytes.clone()
    }

    /// The bytes, the last one filled with zero bits.
    fn finish(mut self) -> Vec<u8> {
        if self.held > 0 {
            let pad = 8 - self.held;
            self.put(0, pad);
        }
        self.bytes
    }
}

fn crc8(bytes: &[u8]) -> u8 {
    let mut crc = 0u8;
    for &b in bytes {
        crc ^= b;
        for _ in 0..8 {
            crc = if crc & 0x80 != 0 {
                (crc << 1) ^ 0x07
            } else {
                crc << 1
            };
        }
    }
    crc
}

fn crc16(bytes: &[u8]) -> u16 {
    let mut crc = 0u16;
    for &b in bytes {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x8005
            } else {
                crc << 1
            };
        }
    }
    crc
}

#[cfg(test)]
/// The MD5 of the samples as FLAC's STREAMINFO has it: each sample in
/// `bits / 8` bytes, low byte first, in the order of the frames.
fn md5_of_samples(samples: &[i32], bits: u32) -> [u8; 16] {
    let width = bits as usize / 8;
    let mut md5 = Md5::default();
    let mut buffer = Vec::with_capacity(64 * 1024);
    for chunk in samples.chunks(16 * 1024) {
        buffer.clear();
        for s in chunk {
            buffer.extend_from_slice(&s.to_le_bytes()[..width]);
        }
        md5.update(&buffer);
    }
    md5.finish()
}

/// MD5 (RFC 1321), only for the check sum FLAC carries; nothing here
/// relies on it for safety.
struct Md5 {
    state: [u32; 4],
    pending: Vec<u8>,
    length: u64,
}

impl Default for Md5 {
    fn default() -> Md5 {
        Md5 {
            state: [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476],
            pending: Vec::with_capacity(64),
            length: 0,
        }
    }
}

impl Md5 {
    fn update(&mut self, mut data: &[u8]) {
        self.length += data.len() as u64;
        if !self.pending.is_empty() {
            let take = (64 - self.pending.len()).min(data.len());
            self.pending.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.pending.len() == 64 {
                let block: [u8; 64] = self.pending[..].try_into().unwrap_or([0; 64]);
                self.block(&block);
                self.pending.clear();
            }
        }
        let (blocks, rest) = data.as_chunks::<64>();
        for block in blocks {
            self.block(block);
        }
        self.pending.extend_from_slice(rest);
    }

    fn finish(mut self) -> [u8; 16] {
        let bits = self.length.wrapping_mul(8);
        let mut tail = vec![0x80u8];
        while (self.pending.len() + tail.len()) % 64 != 56 {
            tail.push(0);
        }
        tail.extend(bits.to_le_bytes());
        let length = self.length;
        self.update(&tail);
        self.length = length;
        let mut out = [0u8; 16];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    fn block(&mut self, block: &[u8; 64]) {
        const K: [u32; 64] = [
            0xd76a_a478,
            0xe8c7_b756,
            0x2420_70db,
            0xc1bd_ceee,
            0xf57c_0faf,
            0x4787_c62a,
            0xa830_4613,
            0xfd46_9501,
            0x6980_98d8,
            0x8b44_f7af,
            0xffff_5bb1,
            0x895c_d7be,
            0x6b90_1122,
            0xfd98_7193,
            0xa679_438e,
            0x49b4_0821,
            0xf61e_2562,
            0xc040_b340,
            0x265e_5a51,
            0xe9b6_c7aa,
            0xd62f_105d,
            0x0244_1453,
            0xd8a1_e681,
            0xe7d3_fbc8,
            0x21e1_cde6,
            0xc337_07d6,
            0xf4d5_0d87,
            0x455a_14ed,
            0xa9e3_e905,
            0xfcef_a3f8,
            0x676f_02d9,
            0x8d2a_4c8a,
            0xfffa_3942,
            0x8771_f681,
            0x6d9d_6122,
            0xfde5_380c,
            0xa4be_ea44,
            0x4bde_cfa9,
            0xf6bb_4b60,
            0xbebf_bc70,
            0x289b_7ec6,
            0xeaa1_27fa,
            0xd4ef_3085,
            0x0488_1d05,
            0xd9d4_d039,
            0xe6db_99e5,
            0x1fa2_7cf8,
            0xc4ac_5665,
            0xf429_2244,
            0x432a_ff97,
            0xab94_23a7,
            0xfc93_a039,
            0x655b_59c3,
            0x8f0c_cc92,
            0xffef_f47d,
            0x8584_5dd1,
            0x6fa8_7e4f,
            0xfe2c_e6e0,
            0xa301_4314,
            0x4e08_11a1,
            0xf753_7e82,
            0xbd3a_f235,
            0x2ad7_d2bb,
            0xeb86_d391,
        ];
        const S: [u32; 64] = [
            7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
            5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
            6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
        ];
        let m: Vec<u32> = (block.as_chunks::<4>().0.iter())
            .map(|w| u32::from_le_bytes(*w))
            .collect();
        let [mut a, mut b, mut c, mut d] = self.state;
        for i in 0..64 {
            let (f, g) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                2 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let turned = a
                .wrapping_add(f)
                .wrapping_add(K[i])
                .wrapping_add(m[g])
                .rotate_left(S[i]);
            (a, d, c) = (d, c, b);
            b = b.wrapping_add(turned);
        }
        for (s, v) in self.state.iter_mut().zip([a, b, c, d]) {
            *s = s.wrapping_add(v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn md5_is_md5() {
        let sum = |text: &[u8]| {
            let mut md5 = Md5::default();
            md5.update(text);
            hex(&md5.finish())
        };
        assert_eq!(sum(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(sum(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        let long =
            b"12345678901234567890123456789012345678901234567890123456789012345678901234567890";
        assert_eq!(sum(long), "57edf4a22be3c955ac49da2e2107b67a");
        // Fed in pieces, the same.
        let mut md5 = Md5::default();
        for piece in long.chunks(7) {
            md5.update(piece);
        }
        assert_eq!(hex(&md5.finish()), "57edf4a22be3c955ac49da2e2107b67a");
    }

    /// Decode with another program's decoder: what comes back is what went
    /// in, and the stream says what it holds.
    fn round_trip(samples: &[i32], channels: usize, rate: u32, bits: u32) -> usize {
        let file = bytes(samples, channels, rate, bits).unwrap();
        let mut reader = claxon::FlacReader::new(std::io::Cursor::new(&file)).unwrap();
        let info = reader.streaminfo();
        assert_eq!(info.channels as usize, channels);
        assert_eq!(info.sample_rate, rate);
        assert_eq!(info.bits_per_sample, bits);
        assert_eq!(info.samples, Some((samples.len() / channels) as u64));
        assert_eq!(info.md5sum, md5_of_samples(samples, bits));
        let back: Vec<i32> = reader.samples().map(Result::unwrap).collect();
        assert_eq!(back.len(), samples.len());
        assert!(back == samples, "the samples come back as they went in");
        file.len()
    }

    #[test]
    // The tone is made with the standard sine: a test, not sound a patch makes.
    #[allow(clippy::disallowed_methods)]
    fn what_is_written_decodes_to_the_same_samples() {
        // A sweep that steps, noise over the whole range, silence and a
        // block that is not whole, in stereo and in other counts.
        let mut x = 0x1234_5678u32;
        let mut noise = |bits: u32| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            (x as i32) >> (32 - bits)
        };
        let frames = 3 * BLOCK + 17;
        let tone: Vec<i32> = (0..frames * 2)
            .map(|i| ((i as f64 * 0.01).sin() * 8_000_000.0) as i32)
            .collect();
        let size = round_trip(&tone, 2, 48_000, 24);
        assert!(size < tone.len() * 3 / 2, "a tone takes {size} bytes");
        let loud: Vec<i32> = (0..frames).map(|_| noise(24)).collect();
        round_trip(&loud, 1, 44_100, 24);
        let loud: Vec<i32> = (0..frames * 3).map(|_| noise(16)).collect();
        round_trip(&loud, 3, 96_000, 16);
        round_trip(&vec![0; 2 * BLOCK], 2, 48_000, 16);
        round_trip(&[5, -5], 2, 22_050, 16);
        // No sound at all is a stream of no frames (which says its length
        // as unknown, 0).
        assert_eq!(bytes(&[], 2, 48_000, 16).unwrap().len(), 42);
        // A rate no frame header names, and every corner of 24 bits.
        let corners = [8_388_607, -8_388_608, 0, 1, -1, 8_388_607, -8_388_608];
        round_trip(&corners.repeat(1000), 1, 12_345, 24);
        // The same samples always give the same bytes.
        assert_eq!(
            bytes(&tone, 2, 48_000, 24).unwrap(),
            bytes(&tone, 2, 48_000, 24).unwrap()
        );
    }

    #[test]
    fn frame_numbers_are_written_as_utf8() {
        let utf8 = |n: u64| {
            let mut bits = Bits::default();
            put_utf8(&mut bits, n);
            bits.finish()
        };
        assert_eq!(utf8(0x41), [0x41]);
        assert_eq!(utf8(0xE9), "é".as_bytes());
        assert_eq!(utf8(0x20AC), "€".as_bytes());
        assert_eq!(utf8(0x1F3B5), "🎵".as_bytes());
    }
}
