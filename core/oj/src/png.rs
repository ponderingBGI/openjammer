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
