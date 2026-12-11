//! A picture from a file: a PNG or a JPEG read into a picture as the engine
//! holds one, for the host kind `picture.file` and for `oj make
//! key=@photo.jpg`.
//!
//! The file is turned upright as its EXIF orientation says (a phone stores
//! a photo as its sensor saw it and says how to turn it), and a picture
//! whose longest side is more than [`LONGEST`] is made smaller to fit, by
//! the average of the pixels each new one covers. The file's own bytes are
//! not changed: they stay in the blob, so a later version may read more of
//! them.
//!
//! A file can come from anyone, so it is held to limits before anything
//! large is made: at most [`MOST_BYTES`] of file, at most [`MOST_SIDE`]
//! pixels a side and at most [`MOST_PIXELS`] in all, both read from the
//! file's header before its pixels are. A file that breaks a limit, is cut
//! short or whose structure is damaged gives one short line a person reads
//! ([`TOO_LARGE`], [`NOT_A_PICTURE`], [`PNG_DAMAGED`] and the rest), not the
//! decoder's own words. One
//! thing the decoder cannot tell: a JPEG whose pixel data was cut and that
//! was given its end marker again reads whole, its missing part filled in
//! (as most readers do). Colour profiles and gamma are not read: the
//! samples are taken as sRGB.
//!
//! Reading a large photo takes a while (a 48 MP JPEG: 0.6 s baseline, 1.1
//! s progressive, in a release build), so a served patch reads it on a
//! thread of its own ([`Reader`]), never on the engine's.

use std::sync::mpsc::{channel, Receiver, Sender};

/// The most bytes a picture file may have: what a blob may hold.
pub const MOST_BYTES: usize = crate::sandbox::MAX_BLOB;

/// The longest side a file may have, in pixels: what a JPEG can say.
pub const MOST_SIDE: u32 = 65_535;

/// The most pixels a file may have: 8192 by 8192, about 67 million (a 48
/// MP camera photo, an 8K square texture). The picture made from it is
/// smaller ([`LONGEST`]), so this is not held to what a picture may hold.
pub const MOST_PIXELS: u64 = 8192 * 8192;

/// The longest side of the picture made from a file. A larger one is made
/// smaller to fit: a 48 MP photo becomes 4096 by 2731, 64 MiB of pixels,
/// which a kind's memory holds with room and a worker is sent in a moment.
pub const LONGEST: u32 = 4096;

/// Why a file is not read, in the few words a person is shown: what the
/// file is, never what the decoder met in it.
pub const TOO_LARGE: &str = "this picture is too large";
/// A file that is neither a PNG nor a JPEG.
pub const NOT_A_PICTURE: &str = "this is not a PNG or JPEG";
/// A PNG cut short, or whose structure is damaged.
pub const PNG_DAMAGED: &str = "this PNG is damaged";
/// A PNG of a kind not read here (interlaced, 1, 2 or 4 bits a sample).
pub const PNG_KIND: &str = "this kind of PNG is not read";
/// A JPEG cut short, or whose structure is damaged.
pub const JPEG_DAMAGED: &str = "this JPEG is damaged";
/// A JPEG whose colours are not red, green and blue once read.
pub const JPEG_KIND: &str = "this kind of JPEG is not read";

/// What a file was read as.
#[derive(Debug, Clone, PartialEq)]
pub struct Read {
    /// The picture, as the engine holds one: a header and four bytes a
    /// pixel (see [`crate::png::picture`]).
    pub picture: Vec<u8>,
    /// Its width.
    pub width: u32,
    /// Its height.
    pub height: u32,
    /// What it was read from, in a few words: `JPEG 6000x4000, turned
    /// upright (EXIF 6), made 2731x4096 to fit 4096`.
    pub said: String,
}

/// Read a PNG or JPEG file's bytes as a picture, upright and at most
/// [`LONGEST`] a side.
pub fn read(bytes: &[u8]) -> Result<Read, String> {
    if bytes.len() > MOST_BYTES {
        return Err(TOO_LARGE.into());
    }
    let (format, width, height, rgba, orientation) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let (w, h) = crate::png::size(bytes).ok_or(PNG_DAMAGED)?;
        within(w, h)?;
        let (w, h, mut picture) =
            crate::png::read_picture_of(bytes, MOST_PIXELS).map_err(png_why)?;
        picture.drain(..crate::sandbox::PICTURE_HEAD);
        let orientation = crate::png::exif(bytes).map_or(1, orientation);
        ("PNG", w, h, Pixels::Rgba(picture), orientation)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        let (w, h, rgb, orientation) = jpeg(bytes)?;
        ("JPEG", w, h, Pixels::Rgb(rgb), orientation)
    } else {
        return Err(NOT_A_PICTURE.into());
    };
    let mut said = format!("{format} {width}x{height}");
    if orientation != 1 {
        said.push_str(&format!(", turned upright (EXIF {orientation})"));
    }
    let (fit_w, fit_h) = fit(width, height);
    // Each step takes the pixels before it and lets them go: a picture
    // that is not turned or made smaller is not copied on the way.
    let small = scale(rgba, width, height, fit_w, fit_h);
    let (out_w, out_h, upright) = orient(small, fit_w, fit_h, orientation);
    if (fit_w, fit_h) != (width, height) {
        said.push_str(&format!(", made {out_w}x{out_h} to fit {LONGEST}"));
    }
    let mut picture = Vec::with_capacity(crate::sandbox::PICTURE_HEAD + upright.len());
    for word in [out_w, out_h, crate::sandbox::RGBA8, 0] {
        picture.extend_from_slice(&word.to_le_bytes());
    }
    picture.extend_from_slice(&upright);
    drop(upright);
    Ok(Read {
        picture,
        width: out_w,
        height: out_h,
        said,
    })
}

/// A file's size held to the limits, from its header. A header that says
/// no pixels is a damaged file, of a kind the caller names.
fn within(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("this picture is damaged".into());
    }
    if width > MOST_SIDE || height > MOST_SIDE || width as u64 * height as u64 > MOST_PIXELS {
        return Err(TOO_LARGE.into());
    }
    Ok(())
}

/// The PNG reader's reason (`png.rs`, also read for what a kind makes, in
/// its own words) as a person is told it.
fn png_why(why: String) -> String {
    // Only a size refused is "too large"; a chunk that is not read (an
    // unknown critical one) is a kind of PNG this reader does not take.
    if why.starts_with("a PNG of ") && why.ends_with(" is not read here") {
        TOO_LARGE.into()
    } else if why.contains("interlaced")
        || why.contains("bits")
        || why.contains("colour type")
        || why.contains("is not read here")
    {
        PNG_KIND.into()
    } else {
        PNG_DAMAGED.into()
    }
}

/// A JPEG file's width, height, pixels (three bytes each) and orientation.
fn jpeg(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>, u8), String> {
    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::colorspace::ColorSpace;
    use zune_jpeg::zune_core::options::DecoderOptions;
    let options = DecoderOptions::default()
        .set_max_width(MOST_SIDE as usize)
        .set_max_height(MOST_SIDE as usize)
        // A file cut short is refused, not filled in with grey (one cut
        // and given its end marker again is not: see the module's words).
        .set_strict_mode(true)
        .jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    let damaged = |_: zune_jpeg::errors::DecodeErrors| JPEG_DAMAGED.to_string();
    decoder.decode_headers().map_err(damaged)?;
    let info = decoder.info().ok_or(JPEG_DAMAGED)?;
    let (width, height) = (info.width as u32, info.height as u32);
    within(width, height)?;
    let orientation = decoder.exif().map_or(1, |exif| orientation(exif));
    let size = decoder.output_buffer_size().ok_or(JPEG_DAMAGED)?;
    if size != width as usize * height as usize * 3 {
        return Err(JPEG_KIND.into());
    }
    let mut rgb = vec![0; size];
    decoder.decode_into(&mut rgb).map_err(damaged)?;
    Ok((width, height, rgb, orientation))
}

/// The orientation EXIF data says, from 1 to 8; 1 when it says none or
/// cannot be read. `exif` starts at its TIFF header.
fn orientation(exif: &[u8]) -> u8 {
    let little = match exif.get(..4) {
        Some(b"II*\0") => true,
        Some(b"MM\0*") => false,
        _ => return 1,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let b: [u8; 2] = exif.get(at..at + 2)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let b: [u8; 4] = exif.get(at..at + 4)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    };
    let found = (|| {
        let ifd = u32_at(4)? as usize;
        let count = u16_at(ifd)? as usize;
        // Each entry: tag, type, count, value; the orientation is a SHORT
        // (type 3) held in the entry itself.
        (0..count.min(512)).find_map(|n| {
            let entry = ifd.checked_add(2 + n * 12)?;
            (u16_at(entry)? == 0x0112 && u16_at(entry + 2)? == 3).then(|| u16_at(entry + 8))?
        })
    })();
    match found {
        Some(v @ 1..=8) => v as u8,
        _ => 1,
    }
}

/// Pixels as a file gave them.
enum Pixels {
    /// Three bytes a pixel: red, green, blue.
    Rgb(Vec<u8>),
    /// Four bytes a pixel, straight alpha.
    Rgba(Vec<u8>),
}

/// The size a picture of `width` by `height` is made: as it is, or smaller
/// to fit [`LONGEST`] a side, its proportions kept.
fn fit(width: u32, height: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= LONGEST {
        return (width, height);
    }
    let side = |s: u32| ((s as u64 * LONGEST as u64 + longest as u64 / 2) / longest as u64).max(1);
    (side(width) as u32, side(height) as u32)
}

/// The pixels at `to_w` by `to_h`, four bytes each: each new pixel the
/// average of the ones it covers, weighed by their alpha so that a clear
/// pixel lends no colour. At the same size they are only copied.
fn scale(pixels: Pixels, width: u32, height: u32, to_w: u32, to_h: u32) -> Vec<u8> {
    if (to_w, to_h) == (width, height) {
        return match pixels {
            Pixels::Rgba(b) => b,
            Pixels::Rgb(b) => {
                let mut out = Vec::with_capacity(b.len() / 3 * 4);
                for [r, g, b] in b.as_chunks::<3>().0 {
                    out.extend_from_slice(&[*r, *g, *b, 255]);
                }
                out
            }
        };
    }
    let (bytes, step) = match &pixels {
        Pixels::Rgb(b) => (b.as_slice(), 3),
        Pixels::Rgba(b) => (b.as_slice(), 4),
    };
    let at = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * width as usize + x) * step;
        match step {
            3 => [bytes[i], bytes[i + 1], bytes[i + 2], 255],
            _ => [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]],
        }
    };
    let mut out = Vec::with_capacity(to_w as usize * to_h as usize * 4);
    let span = |o: u32, to: u32, from: u32| {
        let start = (o as u64 * from as u64 / to as u64) as usize;
        let end = ((o as u64 + 1) * from as u64 / to as u64) as usize;
        start..end.max(start + 1)
    };
    for oy in 0..to_h {
        let ys = span(oy, to_h, height);
        for ox in 0..to_w {
            let xs = span(ox, to_w, width);
            let (mut sum, mut alpha, mut count) = ([0u64; 3], 0u64, 0u64);
            for y in ys.clone() {
                for x in xs.clone() {
                    let [r, g, b, a] = at(x, y);
                    let a = a as u64;
                    sum[0] += r as u64 * a;
                    sum[1] += g as u64 * a;
                    sum[2] += b as u64 * a;
                    alpha += a;
                    count += 1;
                }
            }
            let colour = |c: u64| match alpha {
                0 => 0,
                _ => ((c + alpha / 2) / alpha) as u8,
            };
            out.extend_from_slice(&[
                colour(sum[0]),
                colour(sum[1]),
                colour(sum[2]),
                ((alpha + count / 2) / count) as u8,
            ]);
        }
    }
    out
}

/// The pixels turned as an EXIF orientation says, with the new width and
/// height: 2 is mirrored, 3 turned half round, 4 flipped, 5 mirrored
/// across the diagonal, 6 turned a quarter clockwise, 7 across the other
/// diagonal, 8 a quarter anticlockwise.
fn orient(rgba: Vec<u8>, w: u32, h: u32, orientation: u8) -> (u32, u32, Vec<u8>) {
    if orientation == 1 || orientation > 8 {
        return (w, h, rgba);
    }
    let (w, h) = (w as usize, h as usize);
    let (out_w, out_h) = match orientation {
        5..=8 => (h, w),
        _ => (w, h),
    };
    let mut out = Vec::with_capacity(rgba.len());
    for oy in 0..out_h {
        for ox in 0..out_w {
            let (sx, sy) = match orientation {
                2 => (w - 1 - ox, oy),
                3 => (w - 1 - ox, h - 1 - oy),
                4 => (ox, h - 1 - oy),
                5 => (oy, ox),
                6 => (oy, h - 1 - ox),
                7 => (w - 1 - oy, h - 1 - ox),
                _ => (w - 1 - oy, ox),
            };
            let i = (sy * w + sx) * 4;
            out.extend_from_slice(&rgba[i..i + 4]);
        }
    }
    (out_w as u32, out_h as u32, out)
}

/// What [`Reader`] is asked: read these bytes for this node, as its read
/// number `serial`, unless they are the file of this hash (the one the
/// node shows already).
type Ask = (String, u64, oj_core::Blob, Option<[u8; 32]>);

/// What [`Reader`] made of a file.
#[derive(Debug, Clone, PartialEq)]
pub enum Made {
    /// The very file the node shows already: nothing changes.
    Same,
    /// Its picture, as the engine holds one, and what it was read from in
    /// a few words ([`Read::said`]).
    Picture(oj_core::Blob, String),
    /// Why it cannot be read, in one line.
    Failed(String),
}

/// What it answers: the node, the read number it was asked with, the
/// file's hash, and what was made of it.
pub type Answer = (String, u64, [u8; 32], Made);

/// Reads picture files on a thread of its own, one at a time, in the order
/// they are asked: a served patch's engine hands a file over and takes the
/// picture when it is ready, and is never held up by it. Everything that
/// takes time is done here: the hash, the decoding, and the making of the
/// picture the engine shares (a copy of 64 MiB is tens of milliseconds).
pub struct Reader {
    ask: Sender<Ask>,
    answers: Receiver<Answer>,
}

impl Reader {
    /// Start the thread. None when no thread can be made.
    pub fn start() -> Option<Reader> {
        let (ask, asked) = channel::<Ask>();
        let (answer, answers) = channel::<Answer>();
        std::thread::Builder::new()
            .name("oj-picture-files".to_string())
            .spawn(move || {
                for (node, serial, bytes, shown) in asked {
                    let hash = crate::hash::of(&bytes);
                    let made = if shown == Some(hash) {
                        Made::Same
                    } else {
                        match read(&bytes) {
                            Ok(read) => Made::Picture(oj_core::Blob::from(read.picture), read.said),
                            Err(why) => Made::Failed(why),
                        }
                    };
                    // The bytes are let go here, not on the engine's thread.
                    drop(bytes);
                    if answer.send((node, serial, hash, made)).is_err() {
                        break;
                    }
                }
            })
            .ok()?;
        Some(Reader { ask, answers })
    }

    /// Ask for a file to be read. False when the thread is gone.
    pub fn ask(
        &self,
        node: &str,
        serial: u64,
        bytes: oj_core::Blob,
        shown: Option<[u8; 32]>,
    ) -> bool {
        self.ask
            .send((node.to_string(), serial, bytes, shown))
            .is_ok()
    }

    /// The files read since, without waiting.
    pub fn answers(&self) -> Vec<Answer> {
        self.answers.try_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A TIFF header with one entry: the orientation.
    fn exif(orientation: u16, little: bool) -> Vec<u8> {
        let mut t = Vec::new();
        let u16b = |v: u16| {
            if little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            }
        };
        let u32b = |v: u32| {
            if little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            }
        };
        t.extend_from_slice(if little { b"II*\0" } else { b"MM\0*" });
        t.extend_from_slice(&u32b(8));
        t.extend_from_slice(&u16b(1));
        t.extend_from_slice(&u16b(0x0112));
        t.extend_from_slice(&u16b(3));
        t.extend_from_slice(&u32b(1));
        t.extend_from_slice(&u16b(orientation));
        t.extend_from_slice(&[0, 0]);
        t.extend_from_slice(&u32b(0));
        t
    }

    #[test]
    fn the_orientation_is_read_from_either_byte_order_and_nonsense_is_upright() {
        for o in 1..=8 {
            assert_eq!(orientation(&exif(o, true)), o as u8);
            assert_eq!(orientation(&exif(o, false)), o as u8);
        }
        assert_eq!(orientation(&exif(9, true)), 1);
        assert_eq!(orientation(&exif(0, true)), 1);
        assert_eq!(orientation(b"II*\0\xff\xff\xff\xff"), 1);
        assert_eq!(orientation(b"nonsense"), 1);
        assert_eq!(orientation(&[]), 1);
        // An entry count that runs past the end is read as far as there is.
        let mut cut = exif(6, true);
        cut[8] = 0xff;
        assert_eq!(orientation(&cut), 6);
        cut.truncate(12);
        assert_eq!(orientation(&cut), 1);
    }

    #[test]
    fn every_orientation_turns_the_corners_where_they_belong() {
        // 3 by 2: a b c / d e f, each pixel its letter in red.
        let pixels: Vec<u8> = b"abcdef".iter().flat_map(|&c| [c, 0, 0, 255]).collect();
        let letters = |o: u8| {
            let (w, h, out) = orient(pixels.clone(), 3, 2, o);
            let s: String = out.chunks(4).map(|p| p[0] as char).collect();
            (w, h, s)
        };
        assert_eq!(letters(1), (3, 2, "abcdef".into()));
        assert_eq!(letters(2), (3, 2, "cbafed".into()));
        assert_eq!(letters(3), (3, 2, "fedcba".into()));
        assert_eq!(letters(4), (3, 2, "defabc".into()));
        assert_eq!(letters(5), (2, 3, "adbecf".into()));
        assert_eq!(letters(6), (2, 3, "daebfc".into()));
        assert_eq!(letters(7), (2, 3, "fcebda".into()));
        assert_eq!(letters(8), (2, 3, "cfbead".into()));
    }

    #[test]
    fn a_large_picture_is_made_smaller_by_the_average_and_keeps_its_proportions() {
        assert_eq!(fit(6000, 4000), (4096, 2731));
        assert_eq!(fit(4000, 6000), (2731, 4096));
        assert_eq!(fit(4096, 10), (4096, 10));
        assert_eq!(fit(65_535, 1), (4096, 1));
        // 4 by 2 to 2 by 1: each new pixel is the average of a square of
        // four, and a clear pixel lends no colour.
        let rgba = Pixels::Rgba(vec![
            200, 0, 0, 255, 100, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, //
            200, 0, 0, 255, 100, 0, 0, 255, 0, 0, 0, 0, 0, 90, 0, 255,
        ]);
        assert_eq!(scale(rgba, 4, 2, 2, 1), vec![150, 0, 0, 255, 0, 90, 0, 64]);
    }

    #[test]
    fn what_is_not_a_picture_file_is_refused_in_one_line() {
        let why = read(b"GIF89a....").unwrap_err();
        assert_eq!(why, NOT_A_PICTURE);
        assert!(read(&[]).is_err());
        assert!(read(&[0xff, 0xd8, 0xff]).is_err());
        assert!(within(0, 5).is_err());
        assert!(within(65_536, 1).is_err());
        assert_eq!(within(9000, 9000).unwrap_err(), TOO_LARGE);
        assert!(within(65_535, 1000).is_ok());
        // An 8K square texture is read (and made smaller); one more row is
        // not.
        assert!(within(8192, 8192).is_ok());
        assert!(within(8192, 8193).is_err());
    }

    /// The file with EXIF data saying this orientation, put right after
    /// its start.
    fn with_orientation(jpeg: &[u8], o: u16) -> Vec<u8> {
        let tiff = exif(o, o.is_multiple_of(2));
        let mut out = jpeg[..2].to_vec();
        out.extend_from_slice(&[0xff, 0xe1]);
        out.extend_from_slice(&((2 + 6 + tiff.len()) as u16).to_be_bytes());
        out.extend_from_slice(b"Exif\0\0");
        out.extend_from_slice(&tiff);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    /// The colour at the middle of each quarter of a picture, by its
    /// strongest channel: R, G, B, or W for white.
    fn quarters(read: &Read) -> String {
        let (w, h) = (read.width as usize, read.height as usize);
        let px = &read.picture[crate::sandbox::PICTURE_HEAD..];
        [
            (w / 4, h / 4),
            (3 * w / 4, h / 4),
            (w / 4, 3 * h / 4),
            (3 * w / 4, 3 * h / 4),
        ]
        .iter()
        .map(|&(x, y)| {
            let p = &px[(y * w + x) * 4..][..4];
            assert_eq!(p[3], 255);
            match (p[0] > 160, p[1] > 160, p[2] > 160) {
                (true, true, true) => 'W',
                (true, false, false) => 'R',
                (false, true, false) => 'G',
                (false, false, true) => 'B',
                _ => '?',
            }
        })
        .collect()
    }

    const BASELINE: &[u8] = include_bytes!("../tests/pictures/baseline.jpg");
    const PROGRESSIVE: &[u8] = include_bytes!("../tests/pictures/progressive.jpg");
    const GREY: &[u8] = include_bytes!("../tests/pictures/grey.jpg");
    const CMYK: &[u8] = include_bytes!("../tests/pictures/cmyk.jpg");

    #[test]
    fn baseline_progressive_grey_and_cmyk_jpegs_are_read() {
        // 32 by 16: red, green / blue, white.
        for (file, name) in [
            (BASELINE, "baseline"),
            (PROGRESSIVE, "progressive"),
            (CMYK, "cmyk"),
        ] {
            let read = read(file).unwrap();
            assert_eq!((read.width, read.height), (32, 16), "{name}");
            assert_eq!(quarters(&read), "RGBW", "{name}");
            assert_eq!(read.said, "JPEG 32x16", "{name}");
            assert_eq!(read.picture.len(), 16 + 32 * 16 * 4);
        }
        let grey = read(GREY).unwrap();
        assert_eq!((grey.width, grey.height), (32, 16));
        let px = &grey.picture[16..];
        assert!(px
            .chunks(4)
            .all(|p| p[0] == p[1] && p[1] == p[2] && p[3] == 255));
        // Red is darker than white in grey.
        assert!(px[(4 * 32 + 8) * 4] + 50 < px[(12 * 32 + 24) * 4]);
    }

    #[test]
    fn exif_orientations_one_to_eight_stand_a_photo_upright() {
        let want = [
            "RGBW", "GRWB", "WBGR", "BWRG", "RBGW", "BRWG", "WGBR", "GWRB",
        ];
        for (o, want) in (1..=8u16).zip(want) {
            for file in [BASELINE, PROGRESSIVE] {
                let read = read(&with_orientation(file, o)).unwrap();
                let size = if o >= 5 { (16, 32) } else { (32, 16) };
                assert_eq!((read.width, read.height), size, "orientation {o}");
                assert_eq!(quarters(&read), want, "orientation {o}");
                match o {
                    1 => assert_eq!(read.said, "JPEG 32x16"),
                    _ => assert_eq!(read.said, format!("JPEG 32x16, turned upright (EXIF {o})")),
                }
            }
        }
        // A PNG's eXIf chunk is read the same way.
        let rgba: Vec<u8> = [
            [255, 0, 0, 255],
            [0, 255, 0, 255],
            [0, 0, 255, 255],
            [255; 4],
        ]
        .iter()
        .flat_map(|p| p.iter().copied())
        .collect();
        let png = crate::png::encode(2, 2, &[&rgba[..8], &rgba[8..]].concat());
        let tiff = exif(6, true);
        let mut chunk = (tiff.len() as u32).to_be_bytes().to_vec();
        chunk.extend_from_slice(b"eXIf");
        chunk.extend_from_slice(&tiff);
        chunk.extend_from_slice(&crate::png::crc(b"eXIf", &tiff).to_be_bytes());
        let turned = [&png[..33], &chunk[..], &png[33..]].concat();
        let read = read(&turned).unwrap();
        assert_eq!(read.said, "PNG 2x2, turned upright (EXIF 6)");
        let px = &read.picture[16..];
        let first: Vec<u8> = px.chunks(4).map(|p| p[2]).collect();
        // Blue (the bottom left) comes to the top left.
        assert_eq!(first, [255, 0, 255, 0]);
    }

    #[test]
    fn a_file_cut_short_damaged_or_too_large_is_refused_and_never_half_read() {
        for cut in [3, 20, BASELINE.len() / 2, BASELINE.len() - 12] {
            let why = read(&BASELINE[..cut]).unwrap_err();
            assert_eq!(why, JPEG_DAMAGED, "{cut}");
        }
        for cut in [PROGRESSIVE.len() / 2, PROGRESSIVE.len() - 8] {
            assert!(read(&PROGRESSIVE[..cut]).is_err(), "{cut}");
        }
        // Only the end marker missing: every pixel is there, and it reads.
        // (The decoder also fills in the last few bytes of a baseline
        // file's pixel data when they are cut off, as most readers do.)
        assert!(read(&BASELINE[..BASELINE.len() - 2]).is_ok());
        // A header that says more pixels than a picture file may have is
        // refused before any pixel is made.
        let sof = BASELINE.windows(2).position(|w| w == [0xff, 0xc0]).unwrap();
        let mut huge = BASELINE.to_vec();
        huge[sof + 5..sof + 9].copy_from_slice(&[0xfd, 0xe8, 0xfd, 0xe8]);
        let why = read(&huge).unwrap_err();
        assert_eq!(why, TOO_LARGE);
        let mut none = BASELINE.to_vec();
        none[sof + 5..sof + 7].copy_from_slice(&[0, 0]);
        assert!(read(&none).is_err());
        // Bytes changed all through the file: an error or a picture of the
        // size it says, never a panic.
        for seed in 0..200u32 {
            let mut bad = BASELINE.to_vec();
            let mut x = seed.wrapping_mul(2_654_435_761) | 1;
            for _ in 0..4 {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                let at = 2 + x as usize % (bad.len() - 2);
                bad[at] = (x >> 8) as u8;
            }
            if let Ok(read) = read(&bad) {
                let (w, h) = (read.width as usize, read.height as usize);
                assert_eq!(read.picture.len(), 16 + w * h * 4);
            }
        }
        // A PNG that says it is larger than a picture file may be.
        let mut big = crate::png::encode(1, 1, &[0, 0, 0, 255]);
        big[16..24].copy_from_slice(&[0, 1, 0, 0, 0, 1, 0, 0]);
        assert_eq!(read(&big).unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn a_reason_is_a_few_words_a_person_reads_never_the_decoders() {
        let png = crate::png::encode(2, 2, &[255; 16]);
        // Cut short, a chunk damaged, interlaced, a header of no pixels.
        assert_eq!(read(&png[..20]).unwrap_err(), PNG_DAMAGED);
        let mut chunk = png.clone();
        let at = chunk.len() - 20;
        chunk[at] ^= 0x55;
        assert_eq!(read(&chunk).unwrap_err(), PNG_DAMAGED);
        let mut interlaced = png.clone();
        interlaced[28] = 1;
        let crc = crate::png::crc(b"IHDR", &interlaced[16..29]);
        interlaced[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(read(&interlaced).unwrap_err(), PNG_KIND);
        let mut empty = png.clone();
        empty[16..24].copy_from_slice(&[0; 8]);
        let crc = crate::png::crc(b"IHDR", &empty[16..29]);
        empty[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(read(&empty).unwrap_err(), "this picture is damaged");
        // A small PNG with a critical chunk the reader does not know is a
        // kind not read, never "too large"; a size refused still is.
        let mut unknown = png[..png.len() - 12].to_vec();
        unknown.extend_from_slice(&1u32.to_be_bytes());
        unknown.extend_from_slice(b"ZZZZ\0");
        unknown.extend_from_slice(&crate::png::crc(b"ZZZZ", b"\0").to_be_bytes());
        unknown.extend_from_slice(&png[png.len() - 12..]);
        assert_eq!(read(&unknown).unwrap_err(), PNG_KIND);
        assert_eq!(
            png_why("a PNG of 70000 by 70000 is not read here".into()),
            TOO_LARGE
        );
        assert_eq!(
            read(&BASELINE[..BASELINE.len() / 2]).unwrap_err(),
            JPEG_DAMAGED
        );
        assert_eq!(read(b"GIF89a").unwrap_err(), NOT_A_PICTURE);
        for why in [
            TOO_LARGE,
            NOT_A_PICTURE,
            PNG_DAMAGED,
            PNG_KIND,
            JPEG_DAMAGED,
            JPEG_KIND,
        ] {
            assert!(why.len() <= 32 && !why.contains(':'), "{why}");
        }
    }

    #[test]
    fn a_large_png_is_made_smaller_to_fit_and_says_so() {
        let rgba = vec![128u8; 5000 * 3 * 4];
        let read = read(&crate::png::encode(5000, 3, &rgba)).unwrap();
        assert_eq!((read.width, read.height), (4096, 2));
        assert_eq!(read.said, "PNG 5000x3, made 4096x2 to fit 4096");
        assert!(read.picture[16..].iter().all(|&b| b == 128));
    }

    #[test]
    fn the_reader_reads_beside_whoever_asks_in_the_order_asked() {
        let reader = Reader::start().unwrap();
        let photo = oj_core::Blob::from(BASELINE);
        let hash = crate::hash::of(BASELINE);
        assert!(reader.ask("a", 1, photo.clone(), None));
        assert!(reader.ask("b", 2, oj_core::Blob::from(&b"junk"[..]), None));
        // The file the node shows already: not read again.
        assert!(reader.ask("a", 3, photo.clone(), Some(hash)));
        let mut answers = Vec::new();
        let started = std::time::Instant::now();
        while answers.len() < 3 && started.elapsed().as_secs() < 10 {
            answers.extend(reader.answers());
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!((answers[0].0.as_str(), answers[0].1), ("a", 1));
        assert_eq!(answers[0].2, hash);
        let Made::Picture(picture, said) = &answers[0].3 else {
            panic!("{:?}", answers[0].3);
        };
        assert_eq!(said, "JPEG 32x16");
        assert_eq!(crate::sandbox::picture_size(picture), Some((32, 16)));
        assert_eq!((answers[1].0.as_str(), answers[1].1), ("b", 2));
        assert!(matches!(&answers[1].3, Made::Failed(why) if why.contains("not a PNG or JPEG")));
        assert_eq!((answers[2].1, &answers[2].3), (3, &Made::Same));
    }
}
