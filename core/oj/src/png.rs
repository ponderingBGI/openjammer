//! Writing a picture as a PNG file, and reading one (`oj make key=@file.png`).
//!
//! The pixels are written without compression, which every reader accepts and
//! needs no library here. Smaller files are a job for a codec kind.

use std::io::Write;
use std::path::Path;

/// Write 8-bit sRGB pixels with straight alpha, four bytes each in rows from
/// the top, as a PNG file.
pub fn write(path: &Path, width: u32, height: u32, rgba: &[u8]) -> std::io::Result<()> {
    assert_eq!(rgba.len(), width as usize * height as usize * 4);
    // Each row starts with a filter byte: 0 means the row is stored as it is.
    let mut rows = Vec::with_capacity(rgba.len() + height as usize);
    for row in rgba.chunks(width as usize * 4) {
        rows.push(0);
        rows.extend_from_slice(row);
    }
    // A zlib stream of stored blocks, each at most 65,535 bytes.
    let mut data = vec![0x78, 0x01];
    let mut blocks = rows.chunks(65_535).peekable();
    if blocks.peek().is_none() {
        data.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    }
    while let Some(block) = blocks.next() {
        let len = block.len() as u16;
        data.push(u8::from(blocks.peek().is_none()));
        data.extend_from_slice(&len.to_le_bytes());
        data.extend_from_slice(&(!len).to_le_bytes());
        data.extend_from_slice(block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for byte in &rows {
        a = (a + *byte as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    data.extend_from_slice(&(b << 16 | a).to_be_bytes());

    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]); // 8 bits, RGBA, no interlace

    let mut file = std::io::BufWriter::new(std::fs::File::create(path)?);
    file.write_all(b"\x89PNG\r\n\x1a\n")?;
    for (name, body) in [(b"IHDR", &header), (b"IDAT", &data), (b"IEND", &Vec::new())] {
        file.write_all(&(body.len() as u32).to_be_bytes())?;
        file.write_all(name)?;
        file.write_all(body)?;
        file.write_all(&crc(name, body).to_be_bytes())?;
    }
    file.flush()
}

/// The CRC-32 a PNG chunk ends with, over its name and its body.
pub fn crc(name: &[u8], body: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in name.iter().chain(body.iter()) {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                crc >> 1 ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

/// The most pixels a PNG file read here may have: what a picture may hold.
pub const MOST_PIXELS: u64 = (crate::sandbox::MAX_BLOB as u64 - 16) / 4;

/// A chunk of a PNG file: its name and its body.
type Chunk<'a> = ([u8; 4], &'a [u8]);

/// A PNG file's chunks, each checked: its name and its body. The header
/// comes first and once, the pixel data in one run, and a chunk the reader
/// must understand and does not is refused.
fn chunks(bytes: &[u8]) -> Result<Vec<Chunk<'_>>, String> {
    let mut rest = bytes
        .strip_prefix(b"\x89PNG\r\n\x1a\n")
        .ok_or("it is not a PNG file")?;
    let mut found: Vec<Chunk<'_>> = Vec::new();
    loop {
        let (Some(length), Some(name)) = (rest.get(..4), rest.get(4..8)) else {
            return Err("the PNG file is cut short".into());
        };
        let length = u32::from_be_bytes(length.try_into().unwrap_or_default()) as usize;
        let name: [u8; 4] = name.try_into().unwrap_or_default();
        let end = length
            .checked_add(12)
            .filter(|end| *end <= rest.len())
            .ok_or("the PNG file is cut short")?;
        let body = &rest[8..8 + length];
        let said = u32::from_be_bytes(rest[8 + length..end].try_into().unwrap_or_default());
        let named = String::from_utf8_lossy(&name).into_owned();
        if said != crc(&name, body) {
            return Err(format!("the PNG file's {named} chunk is damaged"));
        }
        rest = &rest[end..];
        match (&name, found.last().map(|(n, _)| n)) {
            (b"IHDR", None) if length == 13 => {}
            (b"IHDR", None) => return Err("the PNG file's header is not 13 bytes".into()),
            (_, None) => return Err("the PNG file does not start with its header".into()),
            (b"IHDR", _) => return Err("the PNG file has two headers".into()),
            (b"IDAT", Some(last)) if last != b"IDAT" && found.iter().any(|(n, _)| n == b"IDAT") => {
                return Err("the PNG file's pixel data is not in one run".into())
            }
            (b"PLTE" | b"tRNS", _) if found.iter().any(|(n, _)| *n == name) => {
                return Err(format!("the PNG file has two {named} chunks"))
            }
            (b"IEND", _) => return Ok(found),
            (b"PLTE" | b"tRNS" | b"IDAT", _) => {}
            // A small first letter: a chunk a reader may pass over.
            _ if name[0].is_ascii_lowercase() => continue,
            _ => {
                return Err(format!(
                    "the PNG file has a chunk {named} that is not read here"
                ))
            }
        }
        found.push((name, body));
    }
}

/// The EXIF data of a PNG file (its `eXIf` chunk, from its TIFF header),
/// when it has one before its pixels. Only the chunks' lengths are read.
pub fn exif(bytes: &[u8]) -> Option<&[u8]> {
    let mut rest = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n")?;
    loop {
        let length = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let name = rest.get(4..8)?;
        let body = rest.get(8..8usize.checked_add(length)?)?;
        match name {
            b"eXIf" => return Some(body),
            b"IDAT" | b"IEND" => return None,
            _ => rest = rest.get(length.checked_add(12)?..)?,
        }
    }
}

/// What a PNG file says under `key` before its pixels (a `tEXt` chunk, or
/// an `iTXt` one that is not compressed), when that is UTF-8. ComfyUI writes
/// the workflow that made a picture there.
pub fn said<'a>(bytes: &'a [u8], key: &str) -> Option<&'a str> {
    let mut rest = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n")?;
    loop {
        let length = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let name = rest.get(4..8)?;
        let body = rest.get(8..8usize.checked_add(length)?)?;
        let text = body
            .strip_prefix(key.as_bytes())
            .and_then(|b| b.strip_prefix(b"\0"));
        match (name, text) {
            (b"IDAT" | b"IEND", _) => return None,
            (b"tEXt", Some(text)) => return std::str::from_utf8(text).ok(),
            // Not compressed, then a language and the key in it.
            (b"iTXt", Some([0, _, text @ ..])) => {
                let text = text.splitn(3, |b| *b == 0).nth(2)?;
                return std::str::from_utf8(text).ok();
            }
            _ => rest = rest.get(length.checked_add(12)?..)?,
        }
    }
}

/// A picture's pixels as the bytes of a PNG file, compressed: what a
/// picture kept as a blob is (`results keep`). [`write`] writes them
/// without compression, quicker for a render.
pub fn encode(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    assert_eq!(rgba.len(), width as usize * height as usize * 4);
    let mut rows = Vec::with_capacity(rgba.len() + height as usize);
    for row in rgba.chunks(width as usize * 4) {
        rows.push(0);
        rows.extend_from_slice(row);
    }
    let data = miniz_oxide::deflate::compress_to_vec_zlib(&rows, 6);
    drop(rows);
    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut file = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, body) in [(b"IHDR", &header), (b"IDAT", &data), (b"IEND", &Vec::new())] {
        file.extend_from_slice(&(body.len() as u32).to_be_bytes());
        file.extend_from_slice(name);
        file.extend_from_slice(body);
        file.extend_from_slice(&crc(name, body).to_be_bytes());
    }
    file
}

/// A PNG file's width and height, from its header alone.
pub fn size(bytes: &[u8]) -> Option<(u32, u32)> {
    let head = bytes.get(16..24)?;
    if bytes.get(..8)? != b"\x89PNG\r\n\x1a\n" || bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    let word = |at: usize| u32::from_be_bytes(head[at..at + 4].try_into().unwrap_or_default());
    Some((word(0), word(4)))
}

/// Read a PNG file's bytes as a picture: its width, its height, and 8-bit
/// sRGB pixels with straight alpha, four bytes each, rows from the top.
/// Every colour type is read at 8 and 16 bits (16 is cut to 8), with the
/// palette's or the file's transparency. Pictures of fewer bits, and
/// interlaced ones, are not read here; the error says so. Colour profiles
/// and gamma are not read: the samples are taken as sRGB.
pub fn read(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let (width, height, mut picture) = read_picture(bytes)?;
    picture.drain(..crate::sandbox::PICTURE_HEAD);
    Ok((width, height, picture))
}

/// Read a PNG file's bytes as the engine holds a picture (see [`picture`]),
/// with its width and height. At most the inflated pixels and the picture
/// are held at once.
pub fn read_picture(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    read_picture_of(bytes, MOST_PIXELS)
}

/// [`read_picture`], for a picture of at most `most` pixels (the bytes it
/// gives are not a picture the engine holds when there are more than
/// [`MOST_PIXELS`]: a caller makes it smaller first).
pub fn read_picture_of(bytes: &[u8], most: u64) -> Result<(u32, u32, Vec<u8>), String> {
    let found = chunks(bytes)?;
    let get = |name: &[u8; 4]| found.iter().find(|(n, _)| n == name).map(|(_, b)| *b);
    let head = get(b"IHDR").ok_or("the PNG file has no header")?;
    let palette = get(b"PLTE").unwrap_or_default();
    let alpha = get(b"tRNS").unwrap_or_default();
    let data: Vec<u8> = (found.iter())
        .filter(|(n, _)| n == b"IDAT")
        .flat_map(|(_, b)| b.iter().copied())
        .collect();
    drop(found);
    let word = |at: usize| u32::from_be_bytes(head[at..at + 4].try_into().unwrap_or_default());
    let (width, height, depth, colour, interlace) = (word(0), word(4), head[8], head[9], head[12]);
    let channels: usize = match colour {
        0 => 1,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        _ => return Err(format!("the PNG file has the unknown colour type {colour}")),
    };
    if !matches!((colour, depth), (3, 8) | (0 | 2 | 4 | 6, 8 | 16)) {
        return Err(format!(
            "PNG files of {depth} bits in colour type {colour} are not read here: save it with 8 bits"
        ));
    }
    if interlace != 0 {
        return Err("interlaced PNG files are not read here: save it without interlacing".into());
    }
    if width == 0 || height == 0 || width as u64 * height as u64 > most {
        return Err(format!("a PNG of {width} by {height} is not read here"));
    }
    if colour == 3 && palette.is_empty() {
        return Err("the PNG file has colours from a palette but no palette".into());
    }
    let step = channels * depth as usize / 8;
    let stride = width as usize * step;
    let line = stride + 1;
    // Inflated to at most what the header says: a small file that would
    // inflate to more is refused, not held.
    let mut raw =
        miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&data, line * height as usize)
            .map_err(|e| format!("the PNG file's pixels are damaged ({:?})", e.status))?;
    drop(data);
    if raw.len() < line * height as usize {
        return Err("the PNG file has fewer pixels than its header says".into());
    }
    // Undo each row's filter in place, from the row above, already undone.
    for y in 0..height as usize {
        let (done, rest) = raw.split_at_mut(y * line);
        let (kind, row) = (rest[0], &mut rest[1..line]);
        let up = match y {
            0 => None,
            _ => Some(&done[(y - 1) * line + 1..]),
        };
        let up = |x: usize| up.map_or(0, |up| up[x]) as i16;
        match kind {
            0 => {}
            1 => (step..stride).for_each(|x| row[x] = row[x].wrapping_add(row[x - step])),
            2 => (0..stride).for_each(|x| row[x] = row[x].wrapping_add(up(x) as u8)),
            3 => (0..stride).for_each(|x| {
                let a = if x >= step { row[x - step] as i16 } else { 0 };
                row[x] = row[x].wrapping_add(((a + up(x)) / 2) as u8)
            }),
            4 => (0..stride).for_each(|x| {
                let a = if x >= step { row[x - step] as i16 } else { 0 };
                let (b, c) = (up(x), if x >= step { up(x - step) } else { 0 });
                let p = a + b - c;
                let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
                let add = if pa <= pb && pa <= pc {
                    a
                } else if pb <= pc {
                    b
                } else {
                    c
                };
                row[x] = row[x].wrapping_add(add as u8)
            }),
            _ => {
                return Err(format!(
                    "the PNG file has a row with the unknown filter {kind}"
                ))
            }
        }
    }
    // Samples of 8 bits: a 16-bit one keeps its high byte. The colour that
    // tRNS names is checked on the samples as they were.
    let wide = depth == 16;
    let sample = |pixel: &[u8], i: usize| if wide { pixel[i * 2] } else { pixel[i] };
    let full = |pixel: &[u8], i: usize| -> u16 {
        match wide {
            true => u16::from_be_bytes([pixel[i * 2], pixel[i * 2 + 1]]),
            false => pixel[i] as u16,
        }
    };
    let clear = |pixel: &[u8], n: usize| -> bool {
        alpha.len() >= n * 2
            && (0..n)
                .all(|i| full(pixel, i) == u16::from_be_bytes([alpha[i * 2], alpha[i * 2 + 1]]))
    };
    let pixels = width as usize * height as usize;
    let mut out = Vec::with_capacity(crate::sandbox::PICTURE_HEAD + pixels * 4);
    for word in [width, height, crate::sandbox::RGBA8, 0] {
        out.extend_from_slice(&word.to_le_bytes());
    }
    for row in raw.chunks_exact(line) {
        for pixel in row[1..].chunks_exact(step) {
            let rgba = match colour {
                0 => {
                    let g = sample(pixel, 0);
                    [g, g, g, if clear(pixel, 1) { 0 } else { 255 }]
                }
                2 => [
                    sample(pixel, 0),
                    sample(pixel, 1),
                    sample(pixel, 2),
                    if clear(pixel, 3) { 0 } else { 255 },
                ],
                3 => {
                    let i = pixel[0] as usize;
                    let rgb = palette
                        .get(i * 3..i * 3 + 3)
                        .ok_or("the PNG file names a colour its palette does not have")?;
                    [rgb[0], rgb[1], rgb[2], alpha.get(i).copied().unwrap_or(255)]
                }
                4 => {
                    let g = sample(pixel, 0);
                    [g, g, g, sample(pixel, 1)]
                }
                _ => [
                    sample(pixel, 0),
                    sample(pixel, 1),
                    sample(pixel, 2),
                    sample(pixel, 3),
                ],
            };
            out.extend_from_slice(&rgba);
        }
    }
    Ok((width, height, out))
}

/// A picture as the engine holds it: width, height, the format word and a
/// spare word, each four bytes with the low byte first, then the pixels.
pub fn picture(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(crate::sandbox::PICTURE_HEAD + rgba.len());
    for word in [width, height, crate::sandbox::RGBA8, 0] {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
    bytes.extend_from_slice(rgba);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_png_written_here_reads_back_as_it_was() {
        let (width, height) = (5u32, 3u32);
        let rgba: Vec<u8> = (0..width * height * 4).map(|i| (i * 7) as u8).collect();
        let file = std::env::temp_dir().join(format!("oj-png-{}.png", std::process::id()));
        write(&file, width, height, &rgba).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        let _ = std::fs::remove_file(&file);
        assert_eq!(read(&bytes).unwrap(), (width, height, rgba));
        assert!(read(b"GIF89a").is_err());
        assert!(read(&bytes[..40]).is_err());
        assert_eq!(size(&bytes), Some((width, height)));
        assert_eq!(size(b"GIF89a"), None);
    }

    /// A PNG file of these chunks, each with its right CRC.
    fn file(chunks: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        for (name, body) in chunks {
            out.extend_from_slice(&(body.len() as u32).to_be_bytes());
            out.extend_from_slice(*name);
            out.extend_from_slice(body);
            out.extend_from_slice(&crc(*name, body).to_be_bytes());
        }
        out
    }

    fn header(width: u32, height: u32, depth: u8, colour: u8) -> Vec<u8> {
        let mut h = width.to_be_bytes().to_vec();
        h.extend_from_slice(&height.to_be_bytes());
        h.extend_from_slice(&[depth, colour, 0, 0, 0]);
        h
    }

    /// Rows already filtered, each with its filter byte, made into a file.
    fn png_of(width: u32, height: u32, depth: u8, colour: u8, rows: &[u8]) -> Vec<u8> {
        let data = miniz_oxide::deflate::compress_to_vec_zlib(rows, 6);
        file(&[
            (b"IHDR", header(width, height, depth, colour)),
            (b"IDAT", data),
            (b"IEND", Vec::new()),
        ])
    }

    #[test]
    fn an_encoded_png_reads_back_and_its_exif_is_found() {
        let rgba: Vec<u8> = (0..7 * 5 * 4).map(|i| (i * 13) as u8).collect();
        let png = encode(7, 5, &rgba);
        assert_eq!(read(&png).unwrap(), (7, 5, rgba));
        assert_eq!(exif(&png), None);
        let with = file(&[
            (b"IHDR", header(1, 1, 8, 6)),
            (b"eXIf", b"MM\0*rest".to_vec()),
            (
                b"IDAT",
                miniz_oxide::deflate::compress_to_vec_zlib(&[0, 1, 2, 3, 4], 6),
            ),
            (b"IEND", Vec::new()),
        ]);
        assert_eq!(exif(&with), Some(&b"MM\0*rest"[..]));
        assert!(read(&with).is_ok());
        assert_eq!(exif(&with[..30]), None);
    }

    #[test]
    fn every_filter_and_sixteen_bits_read_as_they_were_meant() {
        // Two pixels a row of RGB at 16 bits (step 6), three rows, one
        // filter a row: the same picture each way.
        let want: [[u16; 6]; 3] = [
            [100, 200, 300, 40000, 5, 65535],
            [7, 65535, 1, 300, 200, 100],
            [256, 512, 1024, 2048, 4096, 8192],
        ];
        let bytes: Vec<Vec<u8>> = want
            .iter()
            .map(|row| row.iter().flat_map(|v| v.to_be_bytes()).collect())
            .collect();
        let paeth = |a: i16, b: i16, c: i16| {
            let p = a + b - c;
            let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
            if pa <= pb && pa <= pc {
                a
            } else if pb <= pc {
                b
            } else {
                c
            }
        };
        for kind in 0..=4u8 {
            let mut rows = Vec::new();
            for (y, row) in bytes.iter().enumerate() {
                rows.push(kind);
                for x in 0..row.len() {
                    let a = if x >= 6 { row[x - 6] as i16 } else { 0 };
                    let b = if y > 0 { bytes[y - 1][x] as i16 } else { 0 };
                    let c = if y > 0 && x >= 6 {
                        bytes[y - 1][x - 6] as i16
                    } else {
                        0
                    };
                    let take = match kind {
                        0 => 0,
                        1 => a,
                        2 => b,
                        3 => (a + b) / 2,
                        _ => paeth(a, b, c),
                    };
                    rows.push(row[x].wrapping_sub(take as u8));
                }
            }
            let (w, h, rgba) = read(&png_of(2, 3, 16, 2, &rows)).unwrap();
            assert_eq!((w, h), (2, 3));
            let expect: Vec<u8> = want
                .iter()
                .flat_map(|row| {
                    row.chunks(3).flat_map(|p| {
                        [(p[0] >> 8) as u8, (p[1] >> 8) as u8, (p[2] >> 8) as u8, 255]
                    })
                })
                .collect();
            assert_eq!(rgba, expect, "filter {kind}");
        }
    }

    #[test]
    fn a_palette_with_transparency_reads_and_a_missing_one_is_refused() {
        let rows = [0, 0, 1, 2];
        let data = miniz_oxide::deflate::compress_to_vec_zlib(&rows, 6);
        let with = |palette: bool| {
            let mut chunks = vec![(b"IHDR", header(3, 1, 8, 3))];
            if palette {
                chunks.push((b"PLTE", vec![1, 2, 3, 4, 5, 6, 7, 8, 9]));
                chunks.push((b"tRNS", vec![0]));
            }
            chunks.push((b"IDAT", data.clone()));
            chunks.push((b"IEND", Vec::new()));
            file(&chunks)
        };
        let (_, _, rgba) = read(&with(true)).unwrap();
        assert_eq!(rgba, [1, 2, 3, 0, 4, 5, 6, 255, 7, 8, 9, 255]);
        assert!(read(&with(false)).unwrap_err().contains("no palette"));
    }

    #[test]
    fn a_damaged_or_out_of_order_file_is_refused() {
        let good = png_of(1, 1, 8, 6, &[0, 1, 2, 3, 4]);
        assert!(read(&good).is_ok());
        let (_, _, picture) = read_picture(&good).unwrap();
        assert_eq!(picture, super::picture(1, 1, &[1, 2, 3, 4]));
        // A byte changed in the header: its CRC no longer fits.
        let mut bad = good.clone();
        bad[20] ^= 1;
        assert!(read(&bad).unwrap_err().contains("IHDR chunk is damaged"));
        let data = miniz_oxide::deflate::compress_to_vec_zlib(&[0, 1, 2, 3, 4], 6);
        let refused = |chunks: &[(&[u8; 4], Vec<u8>)], says: &str| {
            let why = read(&file(chunks)).unwrap_err();
            assert!(why.contains(says), "{why}");
        };
        let ihdr = header(1, 1, 8, 6);
        let end = (b"IEND", Vec::new());
        refused(
            &[
                (b"IDAT", data.clone()),
                (b"IHDR", ihdr.clone()),
                end.clone(),
            ],
            "does not start with its header",
        );
        refused(
            &[
                (b"IHDR", ihdr.clone()),
                (b"IHDR", ihdr.clone()),
                end.clone(),
            ],
            "two headers",
        );
        refused(
            &[
                (b"IHDR", ihdr.clone()),
                (b"IDAT", data.clone()),
                (b"PLTE", vec![0; 3]),
                (b"IDAT", vec![]),
                end.clone(),
            ],
            "not in one run",
        );
        refused(
            &[
                (b"IHDR", ihdr.clone()),
                (b"ABCD", vec![]),
                (b"IDAT", data.clone()),
                end.clone(),
            ],
            "chunk ABCD",
        );
        refused(
            &[(b"IHDR", ihdr[..12].to_vec()), end.clone()],
            "not 13 bytes",
        );
        // A chunk a reader may pass over is passed over.
        assert!(read(&file(&[
            (b"IHDR", ihdr),
            (b"tEXt", b"a\0b".to_vec()),
            (b"IDAT", data),
            end
        ]))
        .is_ok());
        // A length that runs past the end, even the largest one.
        let mut long = good.clone();
        long[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(read(&long).unwrap_err().contains("cut short"));
    }

    #[test]
    fn a_small_file_that_inflates_to_more_than_its_header_says_is_refused() {
        // 1 by 1 pixel, and a megabyte of zeros behind it.
        let bomb = png_of(1, 1, 8, 6, &vec![0u8; 1 << 20]);
        assert!(bomb.len() < 8 << 10);
        assert!(read(&bomb).unwrap_err().contains("damaged"));
        // A header that asks for more pixels than a picture holds is refused
        // before anything is inflated.
        let huge = png_of(65_535, 65_535, 8, 6, &[0]);
        assert!(read(&huge).unwrap_err().contains("is not read here"));
    }
}
