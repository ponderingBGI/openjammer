//! Frames as they cross the pipe to the engine, and what cameras and other
//! programs make of them.

use std::io::{self, BufRead, Read, Write};

/// The longest side of a frame, as of any picture the engine holds.
pub const MOST_SIDE: u32 = 4096;

/// One frame: four bytes a pixel (red, green, blue, alpha), rows from the top.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Say one line on the standard output, with nothing in it that would end it
/// early.
pub fn say(word: &str, rest: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{word} {}", one_line(rest)).and_then(|()| out.flush());
}

/// A name from another program, fit to be a line of its own.
pub fn one_line(text: &str) -> String {
    let clean: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect();
    clean.trim().to_string()
}

impl Frame {
    /// Write the frame to the engine.
    pub fn write(&self, to: &mut impl Write) -> io::Result<()> {
        writeln!(to, "frame {} {}", self.width, self.height)?;
        to.write_all(&self.rgba)?;
        to.flush()
    }

    /// Read the next frame from the engine into `self`, whose memory is used
    /// again. False at the end of the input.
    pub fn read(&mut self, from: &mut impl BufRead) -> io::Result<bool> {
        let mut line = String::new();
        if from.take(64).read_line(&mut line)? == 0 {
            return Ok(false);
        }
        let mut words = line.split_whitespace();
        let side = |word: Option<&str>| {
            word.and_then(|w| w.parse::<u32>().ok())
                .filter(|side| (1..=MOST_SIDE).contains(side))
        };
        let size = match words.next() {
            Some("frame") => side(words.next()).zip(side(words.next())),
            _ => None,
        };
        let (width, height) = size.ok_or(io::ErrorKind::InvalidData)?;
        (self.width, self.height) = (width, height);
        self.rgba.resize(width as usize * height as usize * 4, 0);
        from.read_exact(&mut self.rgba)?;
        Ok(true)
    }

    /// Put the lowest row first, or the first one again. Syphon's pictures
    /// have it so.
    #[cfg(target_os = "macos")]
    pub fn turn_over(&mut self) {
        let row = self.width as usize * 4;
        let (above, below) = self.rgba.split_at_mut(self.height as usize / 2 * row);
        let from_the_end = below.rchunks_exact_mut(row.max(1));
        above
            .chunks_exact_mut(row.max(1))
            .zip(from_the_end)
            .for_each(|(one, other)| one.swap_with_slice(other));
    }

    /// The frame made smaller so that its longest side is at most `side`:
    /// each new pixel is the average of the ones it covers.
    pub fn within(self, side: u32) -> Frame {
        let longest = self.width.max(self.height);
        if longest <= side || self.rgba.is_empty() {
            return self;
        }
        let fit = |s: u32| ((s as u64 * side as u64 + longest as u64 / 2) / longest as u64).max(1);
        let (width, height) = (fit(self.width) as usize, fit(self.height) as usize);
        let (from_w, from_h) = (self.width as usize, self.height as usize);
        let mut rgba = vec![0; width * height * 4];
        let columns: Vec<(usize, usize)> = (0..width)
            .map(|x| (x * from_w / width, ((x + 1) * from_w / width)))
            .collect();
        for (y, row) in rgba.chunks_exact_mut(width * 4).enumerate() {
            let (top, end) = (y * from_h / height, (y + 1) * from_h / height);
            for (pixel, &(left, right)) in row.as_chunks_mut::<4>().0.iter_mut().zip(&columns) {
                let mut sum = [0u32; 4];
                for line in top..end {
                    let covered =
                        &self.rgba[(line * from_w + left) * 4..(line * from_w + right) * 4];
                    for from in covered.as_chunks::<4>().0 {
                        for (sum, &byte) in sum.iter_mut().zip(from) {
                            *sum += byte as u32;
                        }
                    }
                }
                let count = ((end - top) * (right - left)) as u32;
                *pixel = sum.map(|sum| ((sum + count / 2) / count) as u8);
            }
        }
        Frame {
            width: width as u32,
            height: height as u32,
            rgba,
        }
    }
}

/// How the pixels of a frame lie in another program's memory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Layout {
    Rgba,
    Bgra,
    Rgbx,
    Bgrx,
    Rgb,
    Bgr,
    Gray,
    /// Two pixels in four bytes: Y U Y V.
    Yuy2,
    /// Two pixels in four bytes: U Y V Y.
    Uyvy,
    /// The Y of every pixel, then U and V side by side for each four pixels.
    Nv12,
    /// The Y of every pixel, then the U, then the V of each four pixels.
    I420,
    /// JPEG files, one a frame.
    Mjpg,
}

use Layout::*;

/// Every layout read here, the ones that lose nothing first.
pub const READ: [Layout; 12] = [
    Rgba, Bgra, Rgbx, Bgrx, Rgb, Bgr, Yuy2, Uyvy, Nv12, I420, Mjpg, Gray,
];

/// The layouts a frame is offered in, the one the engine holds first.
pub const WRITTEN: [Layout; 7] = [Rgba, Bgra, Rgbx, Bgrx, Yuy2, Nv12, I420];

impl Layout {
    /// The bytes of a row (of the first plane) with nothing between the rows.
    pub fn stride(self, width: usize) -> usize {
        match self {
            Rgba | Bgra | Rgbx | Bgrx => width * 4,
            Rgb | Bgr => width * 3,
            Yuy2 | Uyvy => width.div_ceil(2) * 4,
            Gray | Nv12 | I420 => width,
            Mjpg => 0,
        }
    }

    /// The bytes of a frame with nothing between its rows. The layouts that
    /// share colour between pixels are only used with even sides.
    pub fn size(self, width: usize, height: usize) -> usize {
        match self {
            Nv12 | I420 => width * height * 3 / 2,
            _ => self.stride(width) * height,
        }
    }
}

/// How colours are kept as light and two differences: the standard's weights
/// of red and blue, and whether black is 16 and white 235 or 0 and 255.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Yuv {
    red: f32,
    blue: f32,
    full: bool,
}

impl Yuv {
    /// `hd` is BT.709, the standard of anything taller than 576 lines when
    /// nobody says otherwise; BT.601 is the older one.
    pub fn new(hd: bool, full: bool) -> Yuv {
        let (red, blue) = if hd { (0.2126, 0.0722) } else { (0.299, 0.114) };
        Yuv { red, blue, full }
    }

    /// The factors to read with, in 1/65536ths: of the light, of V for red,
    /// of U and V for green, of U for blue.
    fn factors(self) -> [i32; 5] {
        let green = 1.0 - self.red - self.blue;
        let (light, colour) = match self.full {
            true => (1.0, 1.0),
            false => (255.0 / 219.0, 255.0 / 224.0),
        };
        let (v, u) = (2.0 * (1.0 - self.red), 2.0 * (1.0 - self.blue));
        [
            light,
            v * colour,
            u * self.blue / green * colour,
            v * self.red / green * colour,
            u * colour,
        ]
        .map(|f| (f * 65536.0).round() as i32)
    }
}

struct FromYuv {
    light: i32,
    red: i32,
    green_u: i32,
    green_v: i32,
    blue: i32,
    black: i32,
}

impl FromYuv {
    fn new(yuv: Yuv) -> FromYuv {
        let [light, red, green_u, green_v, blue] = yuv.factors();
        let black = if yuv.full { 0 } else { 16 };
        FromYuv {
            light,
            red,
            green_u,
            green_v,
            blue,
            black,
        }
    }

    #[inline]
    fn pixel(&self, y: u8, u: u8, v: u8) -> [u8; 4] {
        let y = (y as i32 - self.black) * self.light + 32768;
        let (u, v) = (u as i32 - 128, v as i32 - 128);
        let byte = |sum: i32| (sum >> 16).clamp(0, 255) as u8;
        [
            byte(y + v * self.red),
            byte(y - u * self.green_u - v * self.green_v),
            byte(y + u * self.blue),
            255,
        ]
    }
}

/// Read a frame another program laid out as `layout`, `stride` bytes from
/// one row to the next (0: nothing between them). None when the bytes are
/// too few, or a JPEG that cannot be read.
pub fn read(
    layout: Layout,
    bytes: &[u8],
    stride: usize,
    width: u32,
    height: u32,
    yuv: Yuv,
) -> Option<Frame> {
    if layout == Mjpg {
        return jpeg(bytes);
    }
    let (w, h) = (width as usize, height as usize);
    if w == 0 || h == 0 || width > MOST_SIDE || height > MOST_SIDE {
        return None;
    }
    let tight = layout.stride(w);
    let stride = if stride == 0 { tight } else { stride };
    // The last row may end where its pixels do.
    let need = stride.checked_mul(h - 1)?.checked_add(tight)?;
    if stride < tight || bytes.len() < need {
        return None;
    }
    let colour = FromYuv::new(yuv);
    let mut rgba = vec![0; w * h * 4];
    let rows = rgba.chunks_exact_mut(w * 4).enumerate();
    let row_at = |y: usize| &bytes[y * stride..y * stride + tight];
    // Swap red and blue, or make alpha whole, a pixel at a time.
    let four = |to: &mut [u8], from: &[u8], how: fn([u8; 4]) -> [u8; 4]| {
        let pixels = to.as_chunks_mut::<4>().0.iter_mut();
        pixels
            .zip(from.as_chunks::<4>().0)
            .for_each(|(to, from)| *to = how(*from));
    };
    let three = |to: &mut [u8], from: &[u8], how: fn([u8; 3]) -> [u8; 4]| {
        let pixels = to.as_chunks_mut::<4>().0.iter_mut();
        pixels
            .zip(from.as_chunks::<3>().0)
            .for_each(|(to, from)| *to = how(*from));
    };
    match layout {
        Rgba => rows.for_each(|(y, to)| to.copy_from_slice(row_at(y))),
        Bgra => rows.for_each(|(y, to)| four(to, row_at(y), |[b, g, r, a]| [r, g, b, a])),
        Rgbx => rows.for_each(|(y, to)| four(to, row_at(y), |[r, g, b, _]| [r, g, b, 255])),
        Bgrx => rows.for_each(|(y, to)| four(to, row_at(y), |[b, g, r, _]| [r, g, b, 255])),
        Rgb => rows.for_each(|(y, to)| three(to, row_at(y), |[r, g, b]| [r, g, b, 255])),
        Bgr => rows.for_each(|(y, to)| three(to, row_at(y), |[b, g, r]| [r, g, b, 255])),
        Gray => rows.for_each(|(y, to)| {
            let pixels = to.as_chunks_mut::<4>().0.iter_mut();
            pixels
                .zip(row_at(y))
                .for_each(|(to, &g)| *to = [g, g, g, 255]);
        }),
        Yuy2 | Uyvy => rows.for_each(|(y, to)| {
            for (two, four) in to.chunks_mut(8).zip(row_at(y).as_chunks::<4>().0) {
                let [y0, u, y1, v] = match (layout, *four) {
                    (Yuy2, bytes) => bytes,
                    (_, [u, y0, v, y1]) => [y0, u, y1, v],
                };
                for (to, light) in two.as_chunks_mut::<4>().0.iter_mut().zip([y0, y1]) {
                    *to = colour.pixel(light, u, v);
                }
            }
        }),
        Nv12 | I420 => {
            let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
            let after = bytes.get(stride * h..)?;
            let (half, v_at) = match layout {
                Nv12 => (stride, 0),
                _ => (stride / 2, stride / 2 * ch),
            };
            let need = match layout {
                Nv12 => half * (ch - 1) + cw * 2,
                _ => v_at + half * (ch - 1) + cw,
            };
            if after.len() < need {
                return None;
            }
            rows.for_each(|(y, to)| {
                let light = row_at(y);
                let at = y / 2 * half;
                for (x, to) in to.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let (u, v) = match layout {
                        Nv12 => (after[at + x / 2 * 2], after[at + x / 2 * 2 + 1]),
                        _ => (after[at + x / 2], after[v_at + at + x / 2]),
                    };
                    *to = colour.pixel(light[x], u, v);
                }
            });
        }
        Mjpg => return None,
    }
    Some(Frame {
        width,
        height,
        rgba,
    })
}

/// A camera's JPEG frame.
fn jpeg(bytes: &[u8]) -> Option<Frame> {
    use zune_jpeg::zune_core::{colorspace::ColorSpace, options::DecoderOptions};
    let options = DecoderOptions::default()
        .jpeg_set_out_colorspace(ColorSpace::RGBA)
        .set_max_width(MOST_SIDE as usize)
        .set_max_height(MOST_SIDE as usize);
    let reader = zune_jpeg::zune_core::bytestream::ZCursor::new(bytes);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(reader, options);
    let rgba = decoder.decode().ok()?;
    let (width, height) = decoder.dimensions()?;
    (rgba.len() == width * height * 4).then_some(Frame {
        width: width as u32,
        height: height as u32,
        rgba,
    })
}

/// Lay `frame` out as `layout` in `to`, `stride` bytes from one row to the
/// next. A side that is odd loses its last pixel where colour is shared.
/// False when it does not fit.
pub fn write(frame: &Frame, layout: Layout, to: &mut [u8], stride: usize, yuv: Yuv) -> bool {
    let (w, h) = (frame.width as usize, frame.height as usize);
    let tight = layout.stride(w);
    if w == 0
        || h == 0
        || stride < tight
        || to.len() < layout.size(stride.max(w), h).min(stride * h)
    {
        return false;
    }
    let rows = || frame.rgba.chunks_exact(w * 4);
    let pack = |to: &mut [u8], how: fn([u8; 4]) -> [u8; 4]| {
        for (to, from) in to.chunks_mut(stride).zip(rows()) {
            let pixels = to.as_chunks_mut::<4>().0.iter_mut();
            pixels
                .zip(from.as_chunks::<4>().0)
                .for_each(|(to, from)| *to = how(*from));
        }
    };
    let [light, ..] = yuv.factors();
    let black = if yuv.full { 0.0 } else { 16.0 };
    let one = 65536.0 / light as f32;
    let green = 1.0 - yuv.red - yuv.blue;
    let reach = if yuv.full { 1.0 } else { 224.0 / 255.0 };
    let fixed = |f: f32| (f * 65536.0).round() as i32;
    let (r_y, g_y, b_y) = (
        fixed(yuv.red * one),
        fixed(green * one),
        fixed(yuv.blue * one),
    );
    let y_of = |p: &[u8; 4]| {
        let sum = p[0] as i32 * r_y + p[1] as i32 * g_y + p[2] as i32 * b_y;
        ((sum + fixed(black) + 32768) >> 16).clamp(0, 255) as u8
    };
    // The two differences of the average of some pixels, given as sums.
    let (by_u, by_v) = (
        0.5 * reach / (1.0 - yuv.blue),
        0.5 * reach / (1.0 - yuv.red),
    );
    let uv_of = |sum: [i32; 3], count: f32| {
        let [r, g, b] = sum.map(|s| s as f32 / count);
        let light = yuv.red * r + green * g + yuv.blue * b;
        let byte = |d: f32| (d + 128.5).clamp(0.0, 255.0) as u8;
        (byte((b - light) * by_u), byte((r - light) * by_v))
    };
    let add = |sum: &mut [i32; 3], p: &[u8; 4]| {
        sum.iter_mut()
            .zip(p)
            .for_each(|(sum, &byte)| *sum += byte as i32);
    };
    match layout {
        Rgba => pack(to, |p| p),
        Bgra => pack(to, |[r, g, b, a]| [b, g, r, a]),
        Rgbx => pack(to, |[r, g, b, _]| [r, g, b, 255]),
        Bgrx => pack(to, |[r, g, b, _]| [b, g, r, 255]),
        Yuy2 => {
            for (to, from) in to.chunks_mut(stride).zip(rows()) {
                let pairs = from.as_chunks::<4>().0.as_chunks::<2>().0;
                for (to, [a, b]) in to.as_chunks_mut::<4>().0.iter_mut().zip(pairs) {
                    let mut sum = [0; 3];
                    add(&mut sum, a);
                    add(&mut sum, b);
                    let (u, v) = uv_of(sum, 2.0);
                    *to = [y_of(a), u, y_of(b), v];
                }
            }
        }
        Nv12 | I420 => {
            if w % 2 == 1 || h % 2 == 1 || stride % 2 == 1 || to.len() < stride * h * 3 / 2 {
                return false;
            }
            let (lights, colours) = to.split_at_mut(stride * h);
            for (to, from) in lights.chunks_mut(stride).zip(rows()) {
                let pixels = from.as_chunks::<4>().0;
                to.iter_mut().zip(pixels).for_each(|(to, p)| *to = y_of(p));
            }
            let v_at = stride / 2 * (h / 2);
            for (y, pair) in frame.rgba.chunks_exact(w * 8).enumerate() {
                let (top, bottom) = pair.split_at(w * 4);
                let top = top.as_chunks::<4>().0.as_chunks::<2>().0;
                let bottom = bottom.as_chunks::<4>().0.as_chunks::<2>().0;
                for (x, (a, b)) in top.iter().zip(bottom).enumerate() {
                    let mut sum = [0; 3];
                    a.iter().chain(b).for_each(|p| add(&mut sum, p));
                    let (u, v) = uv_of(sum, 4.0);
                    match layout {
                        Nv12 => colours[y * stride + x * 2..][..2].copy_from_slice(&[u, v]),
                        _ => {
                            colours[y * stride / 2 + x] = u;
                            colours[v_at + y * stride / 2 + x] = v;
                        }
                    }
                }
            }
        }
        Rgb | Bgr | Gray | Uyvy | Mjpg => return false,
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Four flat fields and a grey ramp, so that colour shared between
    /// neighbours loses nothing.
    fn card(width: u32, height: u32) -> Frame {
        let colours = [[200, 30, 40], [20, 180, 60], [40, 60, 220], [128, 128, 128]];
        let mut rgba = Vec::new();
        for y in 0..height {
            for x in 0..width {
                let at = (x * 2 / width) + (y * 2 / height) * 2;
                rgba.extend(colours[at as usize]);
                rgba.push(255);
            }
        }
        Frame {
            width,
            height,
            rgba,
        }
    }

    fn near(a: &Frame, b: &Frame, by: u8) {
        assert_eq!((a.width, a.height), (b.width, b.height));
        let worst = a
            .rgba
            .iter()
            .zip(&b.rgba)
            .map(|(a, b)| a.abs_diff(*b))
            .max();
        assert!(worst <= Some(by), "off by {worst:?}");
    }

    #[test]
    fn a_frame_written_in_any_layout_is_read_back() {
        let card = card(16, 8);
        for layout in WRITTEN {
            for yuv in [
                Yuv::new(false, false),
                Yuv::new(true, false),
                Yuv::new(true, true),
            ] {
                for stride in [layout.stride(16), layout.stride(16) + 32] {
                    let mut bytes = vec![0; layout.size(stride.max(16), 8).max(stride * 8)];
                    assert!(write(&card, layout, &mut bytes, stride, yuv), "{layout:?}");
                    let back = read(layout, &bytes, stride, 16, 8, yuv).expect("read");
                    near(&back, &card, 3);
                }
            }
        }
    }

    #[test]
    fn known_colours_have_the_standards_numbers() {
        // Red in BT.601 with black at 16, from the standard's table.
        let red = Frame {
            width: 2,
            height: 1,
            rgba: [255, 0, 0, 255].repeat(2),
        };
        let mut bytes = [0; 4];
        assert!(write(&red, Yuy2, &mut bytes, 4, Yuv::new(false, false)));
        let [y, u, _, v] = bytes;
        assert!(
            y.abs_diff(81) <= 1 && u.abs_diff(90) <= 1 && v.abs_diff(240) <= 1,
            "{bytes:?}"
        );
        let white = read(Gray, &[255], 0, 1, 1, Yuv::new(false, false)).unwrap();
        assert_eq!(white.rgba, [255; 4]);
    }

    #[test]
    fn too_few_bytes_are_no_frame() {
        let yuv = Yuv::new(false, false);
        for layout in READ {
            assert_eq!(read(layout, &[0; 10], 0, 64, 64, yuv), None, "{layout:?}");
        }
        assert_eq!(read(Rgba, &[0; 64], 0, 0, 4, yuv), None);
    }

    #[test]
    fn a_frame_is_made_smaller_and_keeps_its_shape() {
        let small = card(1920, 1080).within(640);
        assert_eq!((small.width, small.height), (640, 360));
        near(&small, &card(640, 360), 0);
        assert_eq!(card(64, 32).within(640), card(64, 32));
    }

    #[test]
    fn frames_cross_a_pipe() {
        let mut wire = Vec::new();
        card(4, 2).write(&mut wire).unwrap();
        card(2, 2).write(&mut wire).unwrap();
        let mut from = wire.as_slice();
        let mut frame = Frame::default();
        assert!(frame.read(&mut from).unwrap());
        assert_eq!(frame, card(4, 2));
        assert!(frame.read(&mut from).unwrap());
        assert_eq!(frame, card(2, 2));
        assert!(!frame.read(&mut from).unwrap());
        assert!(frame.read(&mut &b"frame 9999999 2\n"[..]).is_err());
    }
}
