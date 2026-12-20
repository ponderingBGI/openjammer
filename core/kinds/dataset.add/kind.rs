pub struct State;

const MAX_SIDE: usize = 2048;
const FOR_APPEND: bool = true;

pub fn process(_: &mut State, p: &Ports) {
    if let Err(problem) = add(p) {
        // A job starts with empty outputs. No archive is published until
        // the last pair has checked out, even after finding a duplicate.
        p.write(OUT_SAID, format_args!("{problem}"));
    }
}

fn add(p: &Ports) -> Result<(), Problem> {
    let bytes = p.bytes(IN_DATASET);
    let set = Dataset::read(bytes)?;
    let source = p.picture(IN_IMAGE);
    let size = ((p.value(IN_SIZE) + 0.5) as usize).clamp(256, MAX_SIDE);
    let pic = if source.pixels.is_empty() || source.width.max(source.height) <= size {
        source
    } else {
        let (width, height) = fit(source, size);
        let pixels = p.new_bytes(OUT_SAID, width * height * 4);
        resize(source, width, height, width * 4, pixels);
        Picture {
            width,
            height,
            pixels,
        }
    };

    let mut same = None;
    set.pictures(p, |n, old| {
        if same.is_none()
            && (pic.width, pic.height) == (old.width, old.height)
            && pic.pixels == old.pixels
        {
            same = Some(n);
        }
    })?;

    let keep = |reason| {
        p.new_bytes(OUT_DATASET, bytes.len()).copy_from_slice(bytes);
        p.set(OUT_COUNT, set.count as f32);
        p.write(OUT_SAID, reason);
    };
    if pic.pixels.is_empty() {
        keep(format_args!("wire a picture into 'image'"));
        return Ok(());
    }
    if let Some(n) = same {
        keep(format_args!("same pixels as {n:04}, kept its caption"));
        return Ok(());
    }

    let text = p.text(IN_CAPTION);
    let png_len = png_size(pic);
    let txt_len = text.len() + 1;
    let len = set.files.len() + space(png_len) + space(txt_len) + END;
    if len > MAX_BLOB {
        keep(format_args!(
            "{} pictures fit in 256 MiB. Try a smaller size",
            set.count
        ));
    } else if set.decoded + (pic.width * 4 + 1) * pic.height > MAX_DECODED {
        keep(format_args!(
            "{} pictures fit in 2 GiB unpacked. Try a smaller size",
            set.count
        ));
    } else {
        let n = set.count + 1;
        let out = p.new_bytes(OUT_DATASET, len);
        let (prior, pair) = out.split_at_mut(set.files.len());
        prior.copy_from_slice(set.files);
        let (image, caption) = pair.split_at_mut(space(png_len));
        write_member(image, n, "png", png_len);
        write_png(&mut image[BLOCK..BLOCK + png_len], pic);
        write_member(caption, n, "txt", txt_len);
        caption[BLOCK..BLOCK + text.len()].copy_from_slice(text.as_bytes());
        caption[BLOCK + text.len()] = b'\n';
        p.set(OUT_COUNT, n as f32);
        let note = if text.trim().is_empty() {
            " with an empty caption"
        } else {
            ""
        };
        p.write(OUT_SAID, format_args!("added {n:04}{note}"));
    }
    Ok(())
}

// new_bytes gave us zeros, including the terminators, padding and final
// two blocks. No clock, file path, owner name or camera metadata goes in.
fn write_member(file: &mut [u8], n: usize, ext: &str, len: usize) {
    fn put_octal(field: &mut [u8], mut value: usize) {
        for byte in field.iter_mut().rev() {
            *byte = b'0' + (value & 7) as u8;
            value >>= 3;
        }
    }
    let head = &mut file[..BLOCK];
    head[..100].copy_from_slice(&name(n, ext));
    put_octal(&mut head[100..107], 0o644);
    put_octal(&mut head[108..115], 0);
    put_octal(&mut head[116..123], 0);
    put_octal(&mut head[124..135], len);
    put_octal(&mut head[136..147], 0);
    head[155] = b' ';
    head[156] = b'0';
    head[257..265].copy_from_slice(b"ustar\x0000");
    let sum = checksum(head);
    put_octal(&mut head[148..154], sum);
}

// One unfiltered scanline per stored block. Even at 2048 pixels it fits
// easily in 65535 bytes, and we know the exact archive size before writing.
fn png_size(pic: Picture) -> usize {
    8 + 25 + 12 + 2 + (5 + 1 + 4 * pic.width) * pic.height + 4 + 12
}

fn write_png(out: &mut [u8], pic: Picture) {
    fn finish(chunk: &mut [u8], tag: &[u8; 4]) {
        let end = chunk.len() - 4;
        chunk[..4].copy_from_slice(&((end - 8) as u32).to_be_bytes());
        chunk[4..8].copy_from_slice(tag);
        let check = crc(&chunk[4..end]);
        chunk[end..].copy_from_slice(&check.to_be_bytes());
    }
    out[..8].copy_from_slice(PNG);
    out[16..20].copy_from_slice(&(pic.width as u32).to_be_bytes());
    out[20..24].copy_from_slice(&(pic.height as u32).to_be_bytes());
    out[24..26].copy_from_slice(&[8, 6]);
    finish(&mut out[8..33], b"IHDR");

    let data_size = out.len() - 33 - 12;
    let (data, end) = out[33..].split_at_mut(data_size);
    data[8..10].copy_from_slice(&[0x78, 1]);
    let row = pic.width * 4;
    let len = (row + 1) as u16;
    let mut sum = 1;
    let mut at = 10;
    for (y, pixels) in pic.pixels.chunks_exact(row).enumerate() {
        data[at] = u8::from(y + 1 == pic.height);
        data[at + 1..at + 3].copy_from_slice(&len.to_le_bytes());
        data[at + 3..at + 5].copy_from_slice(&(!len).to_le_bytes());
        data[at + 6..at + 6 + row].copy_from_slice(pixels);
        sum = adler(sum, &data[at + 5..at + 6 + row]);
        at += row + 6;
    }
    data[at..at + 4].copy_from_slice(&sum.to_be_bytes());
    finish(data, b"IDAT");
    finish(end, b"IEND");
}

// Shared by dataset.add and dataset.sheet. The compiler takes just kind.rs
// from a sandbox kind. The tests keep these two copies together.
const MAX_BLOB: usize = 1 << 28; // oj_core::abi::MAX_BLOB
                                 // Limit the work, including imported sets of up to 30 square 4096 px
                                 // photos. Only one decoded photo is ever in memory at a time.
const MAX_DECODED: usize = 1 << 31;
const BLOCK: usize = 512;
const END: usize = 2 * BLOCK;

type Read<T> = Result<T, &'static str>;

struct Problem(usize, &'static str, &'static str);

impl core::fmt::Display for Problem {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let Self(n, ext, why) = self;
        write!(f, "bad dataset at {n:04}.{ext}: {why}")
    }
}

// A ustar header, the file's bytes and the padding to the next header.
fn space(size: usize) -> usize {
    BLOCK + size.next_multiple_of(BLOCK)
}

fn name(n: usize, ext: &str) -> [u8; 100] {
    let digits = (n.ilog10() as usize + 1).max(4);
    let mut bytes = [0; 100];
    let mut number = n;
    for byte in bytes[..digits].iter_mut().rev() {
        *byte = b'0' + (number % 10) as u8;
        number /= 10;
    }
    bytes[digits] = b'.';
    bytes[digits + 1..digits + 4].copy_from_slice(ext.as_bytes());
    bytes
}

fn checksum(head: &[u8]) -> usize {
    // Count the eight bytes of the checksum itself as spaces.
    head[..148]
        .iter()
        .chain(&head[156..])
        .map(|&b| b as usize)
        .sum::<usize>()
        + 8 * 32
}

fn octal(field: &[u8]) -> Option<usize> {
    let digits = core::str::from_utf8(field)
        .ok()?
        .trim_start_matches(' ')
        .trim_end_matches([' ', '\0']);
    if !digits.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    usize::from_str_radix(digits, 8).ok()
}

fn member<'a>(files: &mut &'a [u8], n: usize, ext: &str) -> Read<&'a [u8]> {
    let head = files.get(..BLOCK).ok_or("missing ustar header")?;
    if head == [0; BLOCK] {
        return Err("missing file before the end of the archive");
    }
    if &head[257..265] != b"ustar\x0000" {
        return Err("expected a POSIX ustar header");
    }
    if octal(&head[148..156]) != Some(checksum(head)) {
        return Err("wrong ustar header checksum");
    }
    if octal(&head[100..108]).is_none()
        || octal(&head[108..116]).is_none()
        || octal(&head[116..124]).is_none()
        || octal(&head[136..148]).is_none()
    {
        return Err("invalid octal mode, owner or timestamp");
    }
    if head[..100] != name(n, ext) || head[345..500].iter().any(|&b| b != 0) {
        return Err("wrong name or order, expected this file at the top level");
    }
    if !matches!(head[156], b'0' | 0) || head[157..257].iter().any(|&b| b != 0) {
        return Err("expected a regular file");
    }
    let size = octal(&head[124..136]).ok_or("invalid octal file size")?;
    if size > files.len() - BLOCK || space(size) > files.len() {
        return Err("file or its padding is cut short");
    }
    let (file, rest) = files.split_at(space(size));
    if file[BLOCK + size..].iter().any(|&b| b != 0) {
        return Err("nonzero file padding");
    }
    *files = rest;
    Ok(&file[BLOCK..BLOCK + size])
}

fn pair<'a>(files: &mut &'a [u8], n: usize) -> Result<(&'a [u8], &'a str), Problem> {
    let png = member(files, n, "png").map_err(|why| Problem(n, "png", why))?;
    let txt = member(files, n, "txt").map_err(|why| Problem(n, "txt", why))?;
    let text = core::str::from_utf8(txt).map_err(|_| Problem(n, "txt", "caption is not UTF-8"))?;
    if FOR_APPEND && !text.ends_with('\n') {
        return Err(Problem(n, "txt", "caption has no final newline"));
    }
    Ok((png, text.strip_suffix('\n').unwrap_or(text)))
}

struct Dataset<'a> {
    files: &'a [u8], // up to, but excluding, the zero blocks at the end
    count: usize,
    scratch: usize,
    decoded: usize,
}

impl<'a> Dataset<'a> {
    fn read(bytes: &'a [u8]) -> Result<Self, Problem> {
        let mut files = bytes;
        let mut count = 0;
        let mut scratch = 0;
        let mut decoded = 0;
        // Zero bytes is the unwired input. Once we see a header, require
        // a complete archive, including its trailer.
        while !files.is_empty() && files.get(..BLOCK) != Some(&[0; BLOCK]) {
            let n = count + 1;
            let bad = |why| Problem(n, "png", why);
            let (png, _) = pair(&mut files, n)?;
            let (w, h, _) = dimensions(png).map_err(bad)?;
            let size = (4 * w + 1) * h;
            // Also bound the total work of a set of highly compressed images.
            decoded += size;
            if decoded > MAX_DECODED {
                return Err(bad("the pictures together unpack to more than 2 GiB"));
            }
            scratch = scratch.max(size);
            count = n;
        }
        if !bytes.is_empty() && (files.len() < END || !files.len().is_multiple_of(BLOCK)) {
            return Err(Problem(
                count + 1,
                "png",
                "the two zero blocks at the end of the archive are missing or cut short",
            ));
        }
        if files.iter().any(|&b| b != 0) {
            return Err(Problem(
                count + 1,
                "png",
                "unexpected data after the end of the archive",
            ));
        }
        Ok(Self {
            files: &bytes[..bytes.len() - files.len()],
            count,
            decoded,
            scratch,
        })
    }

    fn pictures(&self, p: &Ports, mut visit: impl FnMut(usize, Picture)) -> Result<(), Problem> {
        // One temporary buffer for the whole run. Both jobs replace the
        // temporary port with the actual text before returning, even on error.
        let buffer = p.new_bytes(OUT_SAID, self.scratch);
        let mut files = self.files;
        for n in 1..=self.count {
            let (png, _) = pair(&mut files, n)?;
            let pic = decode(png, buffer).map_err(|why| Problem(n, "png", why))?;
            visit(n, pic);
        }
        Ok(())
    }
}

// The area under one output pixel, as in picture.resize. Never enlarge.
fn fit(pic: Picture, side: usize) -> (usize, usize) {
    let scale = (side as f64 / pic.width.max(pic.height) as f64).min(1.0);
    let scaled = |n: usize| ((n as f64 * scale + 0.5) as usize).max(1);
    (scaled(pic.width), scaled(pic.height))
}

fn samples(
    at: usize,
    count: usize,
    source: usize,
    step: f64,
) -> impl Iterator<Item = (usize, f64)> + Clone {
    let centre = source as f64 * 0.5 + (at as f64 + 0.5 - count as f64 * 0.5) * step;
    let start = (centre - step * 0.5).clamp(0.0, source as f64 - step);
    let end = start + step;
    (start as usize..=(end as usize).min(source - 1))
        .take_while(move |&i| (i as f64) < end)
        .map(move |i| (i, end.min((i + 1) as f64) - start.max(i as f64)))
}

fn resize(pic: Picture, w: usize, h: usize, stride: usize, out: &mut [u8]) {
    let (sx, sy) = (pic.width as f64 / w as f64, pic.height as f64 / h as f64);
    for y in 0..h {
        let row = &mut out[y * stride..y * stride + w * 4];
        if (w, h) == (pic.width, pic.height) {
            row.copy_from_slice(&pic.pixels[y * w * 4..(y + 1) * w * 4]);
            continue;
        }
        let rows = samples(y, h, pic.height, sy);
        for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
            let cols = samples(x, w, pic.width, sx);
            let mut light = [0.0; 3];
            let mut alpha = 0.0;
            for (j, dy) in rows.clone() {
                for (i, dx) in cols.clone() {
                    let at = (j * pic.width + i) * 4;
                    let src = &pic.pixels[at..at + 4];
                    let weight = dx * dy * src[3] as f64;
                    alpha += weight;
                    for c in 0..3 {
                        light[c] += weight * linear_light(src[c]) as f64;
                    }
                }
            }
            if alpha > 0.0 {
                for c in 0..3 {
                    pixel[c] = srgb_byte((light[c] / alpha) as f32);
                }
                pixel[3] = (alpha / (sx * sy) + 0.5) as u8;
            }
        }
    }
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

fn crc(data: &[u8]) -> u32 {
    const TABLE: [u32; 256] = {
        let mut table = [0; 256];
        let mut i = 0;
        while i < 256 {
            let mut c = i as u32;
            let mut j = 0;
            while j < 8 {
                c = (c >> 1) ^ if c & 1 != 0 { 0xedb8_8320 } else { 0 };
                j += 1;
            }
            table[i] = c;
            i += 1;
        }
        table
    };
    let mut c = !0;
    for &b in data {
        c = (c >> 8) ^ TABLE[(c as u8 ^ b) as usize];
    }
    !c
}

fn adler(sum: u32, bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (sum & 65535, sum >> 16);
    for block in bytes.chunks(5552) {
        // both sums still fit in u32
        for &v in block {
            a += v as u32;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    b << 16 | a
}

fn word(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn dimensions(png: &[u8]) -> Read<(usize, usize, usize)> {
    if !png.starts_with(PNG) || png.len() < 33 || &png[8..16] != b"\0\0\0\rIHDR" {
        return Err("missing PNG signature or header");
    }
    let (width, height) = (word(&png[16..]) as usize, word(&png[20..]) as usize);
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return Err(if FOR_APPEND {
            "PNG must have 1 to 2048 pixels a side"
        } else {
            "PNG must have 1 to 4096 pixels a side"
        });
    }
    if png[24] != 8 || png[26..29] != [0, 0, 0] {
        return Err("expected a non-interlaced 8-bit PNG");
    }
    if FOR_APPEND && png[25] != 6 {
        return Err("expected an RGBA PNG in a set to append to");
    }
    let channels = match png[25] {
        0 | 3 => 1,
        2 => 3,
        4 => 2,
        6 => 4,
        _ => return Err("unknown PNG colour type"),
    };
    Ok((width, height, channels))
}

// Walk consecutive IDATs without allocating a second copy of the compressed
// bytes. A block, a code, even a checksum can straddle the chunk boundary.
fn decode<'a>(png: &[u8], buffer: &'a mut [u8]) -> Read<Picture<'a>> {
    let (width, height, channels) = dimensions(png)?;
    let colour = png[25];
    let (mut palette, mut alpha) = (&[][..], &[][..]);
    let (mut first, mut end) = (0, 0);
    let mut at = PNG.len();
    loop {
        let c = &png[at..];
        if c.len() < 12 || word(c) as usize > c.len() - 12 {
            return Err("missing or truncated PNG chunk");
        }
        let len = word(c) as usize;
        if word(&c[8 + len..]) != crc(&c[4..8 + len]) {
            return Err("wrong PNG chunk CRC");
        }
        let body = &c[8..8 + len];
        match &c[4..8] {
            b"IHDR" if at == PNG.len() => (),
            b"IDAT" => {
                if first == 0 {
                    first = at;
                } else if at != end {
                    return Err("PNG IDAT chunks are not consecutive");
                }
                end = at + len + 12;
            }
            b"PLTE"
                if first == 0
                    && palette.is_empty()
                    && matches!(colour, 2 | 3 | 6)
                    && (3..=768).contains(&len)
                    && len.is_multiple_of(3) =>
            {
                palette = body
            }
            b"tRNS" => {
                let valid = match colour {
                    0 => len == 2,
                    2 => len == 6,
                    3 => len > 0 && len <= palette.len() / 3,
                    _ => false,
                };
                if first != 0 || !alpha.is_empty() || !valid {
                    return Err("invalid PNG transparency");
                }
                alpha = body;
            }
            b"IEND" if len == 0 && c.len() == 12 => break,
            _ if c[4].is_ascii_lowercase() => (), // other ancillary chunks
            _ => return Err("unexpected or unsupported PNG chunk"),
        }
        at += len + 12;
    }
    if first == 0 {
        return Err("PNG has no image data");
    }

    let stride = width * channels;
    let raw = &mut buffer[..(stride + 1) * height];
    inflate(&png[first..end], raw)?;
    unfilter(raw, stride, channels)?;
    let pixels = &mut buffer[..width * height * 4];
    // Expand from the end so reading an RGB, grey or indexed photo needs
    // no more room than reading one with four channels.
    if channels != 4 {
        for i in (0..width * height).rev() {
            let v = &pixels[i * channels..(i + 1) * channels];
            let rgba = match colour {
                0 => [v[0], v[0], v[0], if alpha == [0, v[0]] { 0 } else { 255 }],
                2 => {
                    let clear = alpha == [0, v[0], 0, v[1], 0, v[2]];
                    [v[0], v[1], v[2], if clear { 0 } else { 255 }]
                }
                3 => {
                    let index = v[0] as usize;
                    let rgb = palette
                        .get(3 * index..3 * index + 3)
                        .ok_or("invalid PNG palette index")?;
                    [
                        rgb[0],
                        rgb[1],
                        rgb[2],
                        alpha.get(index).copied().unwrap_or(255),
                    ]
                }
                _ => [v[0], v[0], v[0], v[1]],
            };
            pixels[i * 4..i * 4 + 4].copy_from_slice(&rgba);
        }
    }
    Ok(Picture {
        width,
        height,
        pixels,
    })
}

fn unfilter(raw: &mut [u8], stride: usize, channels: usize) -> Read<()> {
    for y in 0..raw.len() / (stride + 1) {
        let row = y * stride;
        let from = row + y;
        let filter = raw[from];
        if filter == 0 {
            raw.copy_within(from + 1..from + 1 + stride, row);
            continue;
        }
        for i in row..row + stride {
            let left = i - row >= channels;
            let a = if left { raw[i - channels] } else { 0 };
            let b = if y > 0 { raw[i - stride] } else { 0 };
            let c = if y > 0 && left {
                raw[i - stride - channels]
            } else {
                0
            };
            let prediction = match filter {
                1 => a,
                2 => b,
                3 => a.midpoint(b),
                4 => {
                    let p = a as i16 + b as i16 - c as i16;
                    let (da, db, dc) = (
                        (p - a as i16).abs(),
                        (p - b as i16).abs(),
                        (p - c as i16).abs(),
                    );
                    if da <= db && da <= dc {
                        a
                    } else if db <= dc {
                        b
                    } else {
                        c
                    }
                }
                _ => return Err("unknown PNG row filter"),
            };
            raw[i] = raw[i + y + 1].wrapping_add(prediction);
        }
    }
    Ok(())
}

// RFC 1950/1951. The only output allocation is the slice sized from IHDR.
struct Bits<'a> {
    chunks: &'a [u8], // complete, CRC-checked IDAT chunks
    bytes: &'a [u8],
    pending: usize,
    left: usize,
}

impl Bits<'_> {
    fn more(&mut self) -> bool {
        while self.bytes.is_empty() && !self.chunks.is_empty() {
            let end = 8 + word(self.chunks) as usize;
            self.bytes = &self.chunks[8..end];
            self.chunks = &self.chunks[end + 4..];
        }
        !self.bytes.is_empty()
    }

    // Deflate packs low bits first. Never read ahead by a whole byte so
    // that dropping the unused bits suffices to reach a stored block.
    fn get(&mut self, n: usize) -> Read<usize> {
        while self.left < n {
            if !self.more() {
                return Err("zlib stream is cut short");
            }
            self.pending |= (self.bytes[0] as usize) << self.left;
            self.bytes = &self.bytes[1..];
            self.left += 8;
        }
        let result = self.pending & ((1 << n) - 1);
        self.pending >>= n;
        self.left -= n;
        Ok(result)
    }

    fn align(&mut self) {
        self.pending = 0;
        self.left = 0;
    }

    fn stored(&mut self, out: &mut [u8]) -> Read<()> {
        let mut pos = 0;
        while pos < out.len() {
            if !self.more() {
                return Err("stored block is cut short");
            }
            let n = self.bytes.len().min(out.len() - pos);
            out[pos..pos + n].copy_from_slice(&self.bytes[..n]);
            self.bytes = &self.bytes[n..];
            pos += n;
        }
        Ok(())
    }
}

// Canonical Huffman codes in length order, then symbol order. Count the
// leaves on each level and reject a tree that runs out of space for them.
struct Tree {
    counts: [usize; 16],
    symbols: [u16; 288],
}

impl Tree {
    fn new(lengths: &[u8], code_lengths: bool) -> Read<Self> {
        let mut tree = Self {
            counts: [0; 16],
            symbols: [0; 288],
        };
        for &length in lengths {
            tree.counts[length as usize] += 1;
        }
        let mut starts = [0; 16];
        let mut space = 1usize;
        let mut index = 0;
        for (bits, start) in starts.iter_mut().enumerate().skip(1) {
            let count = tree.counts[bits];
            space = (space * 2)
                .checked_sub(count)
                .ok_or("oversubscribed Huffman tree")?;
            *start = index;
            index += count;
        }
        // A single one-bit code can stand alone. A block of literals
        // alone needs no distance code at all.
        if space != 0 && (code_lengths || index != tree.counts[1]) {
            return Err("incomplete Huffman tree");
        }
        for (i, &length) in lengths.iter().enumerate() {
            if length > 0 {
                let at = &mut starts[length as usize];
                tree.symbols[*at] = i as u16;
                *at += 1;
            }
        }
        Ok(tree)
    }

    fn symbol(&self, bits: &mut Bits) -> Read<usize> {
        let (mut index, mut code) = (0, 0);
        for &count in &self.counts[1..] {
            code = 2 * code + bits.get(1)?;
            if code < count {
                return Ok(self.symbols[index + code] as usize);
            }
            code -= count;
            index += count;
        }
        Err("invalid Huffman code")
    }
}

fn trees(bits: &mut Bits, fixed: bool) -> Read<(Tree, Tree)> {
    if fixed {
        let mut sizes = [8; 288];
        sizes[144..256].fill(9);
        sizes[256..280].fill(7);
        return Ok((Tree::new(&sizes, false)?, Tree::new(&[5; 32], false)?));
    }
    let literals = bits.get(5)? + 257;
    let distances = bits.get(5)? + 1;
    if literals > 286 {
        return Err("too many literal codes");
    }
    let order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];
    let mut sizes = [0; 19];
    for &i in &order[..bits.get(4)? + 4] {
        sizes[i] = bits.get(3)? as u8;
    }
    let lengths = Tree::new(&sizes, true)?;
    let mut sizes = [0; 286 + 32];
    let sizes = &mut sizes[..literals + distances];
    let mut at = 0;
    while at < sizes.len() {
        let (length, count) = match lengths.symbol(bits)? {
            16 if at == 0 => return Err("no previous code length to repeat"),
            16 => (sizes[at - 1], bits.get(2)? + 3),
            17 => (0, bits.get(3)? + 3),
            18 => (0, bits.get(7)? + 11),
            n => (n as u8, 1),
        };
        if count > sizes.len() - at {
            return Err("too many repeated code lengths");
        }
        sizes[at..at + count].fill(length);
        at += count;
    }
    if sizes[256] == 0 {
        return Err("missing end-of-block code");
    }
    Ok((
        Tree::new(&sizes[..literals], false)?,
        Tree::new(&sizes[literals..], false)?,
    ))
}

const TOO_LONG: &str = "PNG unpacks to more pixels than its header says";

fn inflate(chunks: &[u8], out: &mut [u8]) -> Read<()> {
    let mut bits = Bits {
        chunks,
        bytes: &[],
        pending: 0,
        left: 0,
    };
    let (cmf, flags) = (bits.get(8)?, bits.get(8)?);
    if cmf & 15 != 8 || cmf >> 4 > 7 || flags & 32 != 0 || (256 * cmf + flags) % 31 != 0 {
        return Err("invalid zlib header or preset dictionary");
    }
    let window = 1 << (8 + (cmf >> 4));
    let mut pos = 0;
    loop {
        let last = bits.get(1)? != 0;
        let kind = bits.get(2)?;
        if kind == 0 {
            bits.align();
            let n = bits.get(16)?;
            if n ^ bits.get(16)? != 65535 {
                return Err("invalid stored block length");
            }
            bits.stored(out.get_mut(pos..pos + n).ok_or(TOO_LONG)?)?;
            pos += n;
        } else if kind == 3 {
            return Err("reserved deflate block type");
        } else {
            let (literals, distances) = trees(&mut bits, kind == 1)?;
            loop {
                match literals.symbol(&mut bits)? {
                    byte @ 0..=255 => {
                        *out.get_mut(pos).ok_or(TOO_LONG)? = byte as u8;
                        pos += 1;
                    }
                    256 => break,
                    symbol @ 257..=285 => {
                        const LENGTHS: [usize; 29] = [
                            3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51,
                            59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
                        ];
                        let i = symbol - 257;
                        let extra = if i == 28 {
                            0
                        } else {
                            (i / 4).saturating_sub(1)
                        };
                        let n = LENGTHS[i] + bits.get(extra)?;
                        let code = distances.symbol(&mut bits)?;
                        let distance = match code {
                            0..=3 => code + 1,
                            4..=29 => {
                                let extra = code / 2 - 1;
                                1 + ((2 + code % 2) << extra) + bits.get(extra)?
                            }
                            _ => return Err("reserved distance code"),
                        };
                        if distance > window || distance > pos {
                            return Err("deflate distance outside the window");
                        }
                        if n > out.len() - pos {
                            return Err(TOO_LONG);
                        }
                        // Short distances repeat bytes just written.
                        for _ in 0..n {
                            out[pos] = out[pos - distance];
                            pos += 1;
                        }
                    }
                    _ => return Err("reserved length code"),
                }
            }
        }
        if last {
            break;
        }
    }
    if pos != out.len() {
        return Err("PNG unpacks to fewer pixels than its header says");
    }
    bits.align();
    let mut check = [0; 4];
    bits.stored(&mut check)?;
    if word(&check) != adler(1, out) {
        return Err("wrong zlib Adler-32 checksum");
    }
    if bits.more() {
        return Err("extra data after the zlib stream");
    }
    Ok(())
}
