//! Writing a picture as a PNG file.
//!
//! The pixels are stored without compression, which every reader accepts and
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
        file.write_all(&(!crc).to_be_bytes())?;
    }
    file.flush()
}

/// The most pixels a PNG file read here may have: what a picture may hold.
const MOST_PIXELS: u64 = (crate::sandbox::MAX_BLOB as u64 - 16) / 4;

/// Read a PNG file's bytes as a picture: its width, its height, and 8-bit
/// sRGB pixels with straight alpha, four bytes each, rows from the top.
/// Every colour type is read at 8 and 16 bits (16 is cut to 8), with the
/// palette's or the file's transparency. Pictures of fewer bits, and
/// interlaced ones, are not read here; the error says so.
pub fn read(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let rest = bytes
        .strip_prefix(b"\x89PNG\r\n\x1a\n")
        .ok_or("it is not a PNG file")?;
    let mut at = 0;
    let (mut head, mut palette, mut alpha, mut data) = (None, Vec::new(), Vec::new(), Vec::new());
    while at + 8 <= rest.len() {
        let length = u32::from_be_bytes(rest[at..at + 4].try_into().unwrap_or_default()) as usize;
        let name = &rest[at + 4..at + 8];
        let body = rest
            .get(at + 8..at + 8 + length)
            .ok_or("the PNG file is cut short")?;
        match name {
            b"IHDR" if body.len() == 13 => head = Some(body.to_vec()),
            b"PLTE" => palette = body.to_vec(),
            b"tRNS" => alpha = body.to_vec(),
            b"IDAT" => data.extend_from_slice(body),
            b"IEND" => break,
            _ => {}
        }
        at += 12 + length;
    }
    let head = head.ok_or("the PNG file has no header")?;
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
    if width == 0 || height == 0 || width as u64 * height as u64 > MOST_PIXELS {
        return Err(format!("a PNG of {width} by {height} is not read here"));
    }
    let step = channels * depth as usize / 8;
    let stride = width as usize * step;
    let raw = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(
        &data,
        (stride + 1) * height as usize,
    )
    .map_err(|e| format!("the PNG file's pixels are damaged ({:?})", e.status))?;
    if raw.len() < (stride + 1) * height as usize {
        return Err("the PNG file has fewer pixels than its header says".into());
    }
    // Undo each row's filter, from the row above.
    let mut rows = vec![0u8; stride * height as usize];
    for y in 0..height as usize {
        let line = &raw[y * (stride + 1)..(y + 1) * (stride + 1)];
        let (kind, line) = (line[0], &line[1..]);
        let (done, row) = rows.split_at_mut(y * stride);
        let up = match y {
            0 => None,
            _ => Some(&done[(y - 1) * stride..]),
        };
        let row = &mut row[..stride];
        for x in 0..stride {
            let a = if x >= step { row[x - step] } else { 0 } as i16;
            let b = up.map_or(0, |up| up[x]) as i16;
            let c = match (up, x >= step) {
                (Some(up), true) => up[x - step],
                _ => 0,
            } as i16;
            let add = match kind {
                0 => 0,
                1 => a,
                2 => b,
                3 => (a + b) / 2,
                4 => {
                    let p = a + b - c;
                    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
                    if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    }
                }
                _ => {
                    return Err(format!(
                        "the PNG file has a row with the unknown filter {kind}"
                    ))
                }
            };
            row[x] = line[x].wrapping_add(add as u8);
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
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for pixel in rows.chunks_exact(step) {
        let out = match colour {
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
        rgba.extend_from_slice(&out);
    }
    Ok((width, height, rgba))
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
    }
}
