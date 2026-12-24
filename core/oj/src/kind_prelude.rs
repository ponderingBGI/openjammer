// What every kind can use. The host puts this file in front of a kind's
// source when it builds it. A kind has no standard library, no allocator and
// no imports: it reads its inputs, updates its state and writes its outputs.

/// A kind's ports for one block. Index ports with the `IN_*` and `OUT_*`
/// constants the host generates from the manifest.
pub struct Ports {
    table: *const u32,
    /// Where the next text this block makes will start.
    arena: core::cell::Cell<usize>,
    /// Frames to render in this block.
    pub frames: usize,
    /// Sample rate of the clock, in Hz.
    pub sample_rate: f32,
}

impl Ports {
    #[doc(hidden)]
    pub unsafe fn new(table: *const u32, frames: usize, sample_rate: f32) -> Ports {
        let arena = core::cell::Cell::new(*table.add(PORT_COUNT) as usize);
        Ports { table, arena, frames, sample_rate }
    }

    fn ptr(&self, port: usize) -> *mut f32 {
        assert!(port < PORT_COUNT);
        unsafe { *self.table.add(port) as *mut f32 }
    }

    /// Samples of a stream input: its first channel. Silent when nothing is
    /// wired to it.
    pub fn input(&self, port: usize) -> &[f32] {
        self.input_channel(port, 0)
    }

    /// Buffer of a stream output: its first channel. Fill all of it.
    #[allow(clippy::mut_from_ref)]
    pub fn output(&self, port: usize) -> &mut [f32] {
        self.output_channel(port, 0)
    }

    /// How many channels a stream port has in this block: one of the counts
    /// in its `formats`, chosen when the patch was wired.
    pub fn channels(&self, port: usize) -> usize {
        assert!(port < PORT_COUNT);
        unsafe { *self.table.add(PORT_COUNT + 1 + port) as usize }
    }

    /// Samples of one channel of a stream input, counted from 0.
    pub fn input_channel(&self, port: usize, channel: usize) -> &[f32] {
        assert!(channel < self.channels(port));
        unsafe { core::slice::from_raw_parts(self.ptr(port).add(channel * self.frames), self.frames) }
    }

    /// Buffer of one channel of a stream output, counted from 0. Fill every
    /// channel the output has.
    #[allow(clippy::mut_from_ref)]
    pub fn output_channel(&self, port: usize, channel: usize) -> &mut [f32] {
        assert!(channel < self.channels(port));
        // The host never gives an output the same memory as an input.
        unsafe {
            core::slice::from_raw_parts_mut(self.ptr(port).add(channel * self.frames), self.frames)
        }
    }

    /// Current number of a value input, already inside its manifest range.
    pub fn value(&self, port: usize) -> f32 {
        unsafe { *self.ptr(port) }
    }

    /// Publish a value output.
    pub fn set(&self, port: usize, value: f32) {
        unsafe { *self.ptr(port) = value }
    }

    /// Current colour of a colour input: red, green, blue and alpha in
    /// linear light, where 1 is full and alpha 1 is solid.
    pub fn colour(&self, port: usize) -> [f32; 4] {
        unsafe { *(self.ptr(port) as *const [f32; 4]) }
    }

    /// Publish a colour output.
    pub fn set_colour(&self, port: usize, colour: [f32; 4]) {
        unsafe { *(self.ptr(port) as *mut [f32; 4]) = colour }
    }

    /// Current text of a text input. Empty when nothing is wired or set.
    pub fn text(&self, port: usize) -> &str {
        let head = self.ptr(port) as *const u32;
        unsafe {
            // The host only hands a kind text that is valid UTF-8.
            let bytes = core::slice::from_raw_parts(*head as *const u8, *head.add(1) as usize);
            core::str::from_utf8_unchecked(bytes)
        }
    }

    /// Publish a text output. An output that is not written in a block keeps
    /// the text it had.
    pub fn set_text(&self, port: usize, text: &str) {
        self.write(port, format_args!("{text}"));
    }

    /// Current bytes of a `bytes` input, or of an input of a type of your
    /// own. Empty when nothing is wired.
    pub fn bytes(&self, port: usize) -> &[u8] {
        let head = self.ptr(port) as *const u32;
        unsafe { core::slice::from_raw_parts(*head as *const u8, *head.add(1) as usize) }
    }

    /// Publish `len` bytes on a `bytes` output, or on an output of a type of
    /// your own, and return them to be filled. They start as zeros. An
    /// output that is not written in a block keeps what it had.
    #[allow(clippy::mut_from_ref)]
    pub fn new_bytes(&self, port: usize, len: usize) -> &mut [u8] {
        let start = self.arena.get();
        let end = reserve(start, len);
        let head = self.ptr(port) as *mut u32;
        unsafe {
            *head = start as u32;
            *head.add(1) = len as u32;
            self.arena.set((end + 15) & !15);
            let bytes = core::slice::from_raw_parts_mut(start as *mut u8, len);
            bytes.fill(0);
            bytes
        }
    }

    /// Current picture of a picture input. It has no pixels when nothing is
    /// wired.
    pub fn picture(&self, port: usize) -> Picture<'_> {
        let bytes = self.bytes(port);
        if bytes.len() < PICTURE_HEAD {
            return Picture { width: 0, height: 0, pixels: &[] };
        }
        let word = |i: usize| u32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
        // The host only hands a kind pictures whose size matches their pixels.
        Picture { width: word(0) as usize, height: word(4) as usize, pixels: &bytes[PICTURE_HEAD..] }
    }

    /// Publish a picture of `width` by `height` pixels and return its pixels
    /// to be filled: four bytes each (red, green, blue, alpha), rows from the
    /// top, sRGB with straight alpha. They start clear.
    #[allow(clippy::mut_from_ref)]
    pub fn new_picture(&self, port: usize, width: usize, height: usize) -> &mut [u8] {
        let bytes = self.new_bytes(port, PICTURE_HEAD + width * height * 4);
        bytes[0..4].copy_from_slice(&(width as u32).to_le_bytes());
        bytes[4..8].copy_from_slice(&(height as u32).to_le_bytes());
        bytes[8..12].copy_from_slice(&RGBA8.to_le_bytes());
        &mut bytes[PICTURE_HEAD..]
    }

    /// Publish a text output from formatted pieces:
    /// `p.write(OUT_TEXT, format_args!("{} dB", level))`.
    pub fn write(&self, port: usize, text: core::fmt::Arguments) {
        let start = self.arena.get();
        let mut writer = Writer { end: start };
        // The writer never fails: it traps when the kind's memory is full.
        let _ = core::fmt::write(&mut writer, text);
        let head = self.ptr(port) as *mut u32;
        unsafe {
            *head = start as u32;
            *head.add(1) = (writer.end - start) as u32;
        }
        self.arena.set((writer.end + 15) & !15);
    }

    /// Events of an event input, in frame order. Empty when nothing is wired.
    pub fn events(&self, port: usize) -> &[Event] {
        let head = self.ptr(port) as *const u32;
        unsafe {
            let count = (*head as usize).min(MAX_EVENTS);
            core::slice::from_raw_parts(head.add(4) as *const Event, count)
        }
    }

    /// Add an event to an event output. Returns `false` when the block's
    /// list is full and the event was dropped. The host puts events in frame
    /// order and keeps their frames inside the block.
    pub fn emit(&self, port: usize, event: Event) -> bool {
        let head = self.ptr(port) as *mut u32;
        unsafe {
            let count = *head as usize;
            if count >= MAX_EVENTS {
                return false;
            }
            *(head.add(4) as *mut Event).add(count) = event;
            *head = count as u32 + 1;
        }
        true
    }

    /// Seconds this block lasts.
    pub fn seconds(&self) -> f32 {
        self.frames as f32 / self.sample_rate
    }
}

/// Appends text at the end of the kind's memory, asking for more memory when
/// it runs out.
struct Writer {
    end: usize,
}

/// Make sure the kind's memory reaches `len` bytes past `start`, asking for
/// more when it does not, and return where that ends.
fn reserve(start: usize, len: usize) -> usize {
    let end = start.checked_add(len).unwrap();
    let have = core::arch::wasm32::memory_size(0) * 65536;
    if end > have {
        let pages = (end - have + 65535) / 65536;
        assert!(core::arch::wasm32::memory_grow(0, pages) != usize::MAX);
    }
    end
}

/// A picture: 8-bit sRGB pixels with straight alpha.
#[derive(Clone, Copy)]
pub struct Picture<'a> {
    /// Pixels in a row.
    pub width: usize,
    /// Rows.
    pub height: usize,
    /// Four bytes per pixel (red, green, blue, alpha), rows from the top.
    pub pixels: &'a [u8],
}

/// The 8-bit sRGB byte nearest to an amount of linear light from 0 to 1.
/// `srgb_byte(linear_light(byte))` is `byte` for every byte.
pub fn srgb_byte(linear: f32) -> u8 {
    // The last byte that is not brighter than `linear` is a few after the
    // last one that is not brighter than the start of its step.
    let step = (linear * STEPS as f32) as usize;
    let mut low = FROM[step.min(STEPS - 1)] as usize;
    while low < 255 && LINEAR[low + 1] <= linear {
        low += 1;
    }
    let nearer_next = low < 255 && LINEAR[low + 1] - linear < linear - LINEAR[low];
    low as u8 + nearer_next as u8
}

/// The amount of linear light, 0 to 1, for an 8-bit sRGB byte.
pub fn linear_light(srgb: u8) -> f32 {
    LINEAR[srgb as usize]
}

/// How many steps `FROM` cuts the light from 0 to 1 into.
const STEPS: usize = 1024;

/// The last sRGB byte that is not brighter than each step of light.
static FROM: [u8; STEPS] = {
    let mut table = [0; STEPS];
    let (mut step, mut byte) = (0, 0);
    while step < STEPS {
        while byte < 255 && LINEAR[byte + 1] <= step as f32 / STEPS as f32 {
            byte += 1;
        }
        table[step] = byte as u8;
        step += 1;
    }
    table
};

/// Linear light for each sRGB byte, worked out when the kind is built.
static LINEAR: [f32; 256] = {
    let mut table = [0.0; 256];
    let mut byte = 0;
    while byte < 256 {
        let s = byte as f32 / 255.0;
        table[byte] = if s <= 0.040_45 {
            s / 12.92
        } else {
            // t to the power 2.4 is t squared times the fifth root of t,
            // squared. The root comes from Newton's method.
            let t = (s + 0.055) / 1.055;
            let mut r = 1.0f32;
            let mut step = 0;
            while step < 40 {
                let r4 = r * r * r * r;
                r -= (r4 * r - t) / (5.0 * r4);
                step += 1;
            }
            t * t * r * r
        };
        byte += 1;
    }
    table
};

/// Square root, by Newton's method. Accurate to 0.001% for 0 and up.
pub fn root(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    // Halving the exponent gives a first guess within a factor of 1.5.
    let mut r = f32::from_bits((x.to_bits() >> 1) + 0x1fc0_0000);
    r = 0.5 * (r + x / r);
    r = 0.5 * (r + x / r);
    0.5 * (r + x / r)
}

impl core::fmt::Write for Writer {
    fn write_str(&mut self, text: &str) -> core::fmt::Result {
        let end = reserve(self.end, text.len());
        unsafe {
            core::ptr::copy_nonoverlapping(text.as_ptr(), self.end as *mut u8, text.len());
        }
        self.end = end;
        Ok(())
    }
}

/// Sine of a phase given in turns (0..1 is one cycle). Accurate to 0.1%.
pub fn sine(turns: f32) -> f32 {
    let x = turns - (turns as i32) as f32;
    let x = if x < 0.0 { x + 1.0 } else { x };
    let s = 2.0 * x - 1.0;
    let y = -4.0 * s * (1.0 - abs(s));
    0.225 * (y * abs(y) - y) + y
}

/// Absolute value.
pub fn abs(x: f32) -> f32 {
    if x < 0.0 {
        -x
    } else {
        x
    }
}

/// Smoothing factor for a one-pole filter that settles in about `seconds`.
/// Multiply the distance to the target by it once per sample.
pub fn smoothing(seconds: f32, sample_rate: f32) -> f32 {
    1.0 / (1.0 + seconds * sample_rate)
}

/// A sound a kind holds in its state, such as a loop. A kind that has a
/// `pub fn sound(state: &State, number: usize) -> Option<Sound<'_>>` gives
/// its sounds, counted from 0, to whoever asks to keep one: the host reads
/// the samples between blocks, a piece at a time.
pub struct Sound<'a> {
    /// For each frame one sample per channel.
    pub samples: &'a [f32],
    pub channels: usize,
    /// The frame it starts at and how many it holds, round the end. The
    /// others are read as silence, whatever `samples` has there.
    pub from: usize,
    pub held: usize,
    /// Another number whenever it is another sound than before.
    pub mark: u32,
}

/// Something that happens at an exact frame of a block.
#[derive(Clone, Copy)]
#[repr(C)]
pub struct Event {
    /// Frame inside the block at which it happens.
    pub frame: u32,
    /// The payload. Use the helpers below instead of reading it directly.
    pub data: [u32; 3],
}

/// A note starting or stopping, read from a `note` event.
#[derive(Clone, Copy)]
pub struct Note {
    /// `true` when the note starts, `false` when it stops.
    pub on: bool,
    /// MIDI channel, 0 to 15.
    pub channel: u8,
    /// MIDI key, 0 to 127. Key 69 is the A above middle C.
    pub key: u8,
    /// How hard it was played, 0 to 1.
    pub velocity: f32,
}

impl Event {
    /// A `trigger` event carrying one number.
    pub fn trigger(frame: usize, value: f32) -> Event {
        Event { frame: frame as u32, data: [value.to_bits(), 0, 0] }
    }

    /// The number a `trigger` event carries.
    pub fn value(&self) -> f32 {
        f32::from_bits(self.data[0])
    }

    /// A `note` event that starts `key` on channel 0.
    pub fn note_on(frame: usize, key: u8, velocity: f32) -> Event {
        Event::voice(frame, 0x9, key, velocity)
    }

    /// A `note` event that stops `key` on channel 0.
    pub fn note_off(frame: usize, key: u8) -> Event {
        Event::voice(frame, 0x8, key, 0.0)
    }

    // A MIDI 2.0 channel voice message: type 4, then status, channel and key
    // in the first word and a 16-bit velocity at the top of the second.
    fn voice(frame: usize, status: u32, key: u8, velocity: f32) -> Event {
        let velocity = if velocity < 0.0 { 0.0 } else if velocity > 1.0 { 1.0 } else { velocity };
        let first = 0x4000_0000 | status << 20 | ((key & 0x7f) as u32) << 8;
        let second = ((velocity * 65535.0 + 0.5) as u32) << 16;
        Event { frame: frame as u32, data: [first, second, 0] }
    }

    /// The note in a `note` event, or `None` for any other message.
    pub fn note(&self) -> Option<Note> {
        let first = self.data[0];
        let status = first >> 20 & 0xf;
        if first >> 28 != 0x4 || (status != 0x8 && status != 0x9) {
            return None;
        }
        Some(Note {
            on: status == 0x9,
            channel: (first >> 16 & 0xf) as u8,
            key: (first >> 8 & 0x7f) as u8,
            velocity: (self.data[1] >> 16) as f32 / 65535.0,
        })
    }
}

/// Frequency in Hz of a MIDI key in equal temperament, where key 69 is
/// 440 Hz. Fractions of a key bend the pitch. Accurate to 0.01%.
pub fn key_hz(key: f32) -> f32 {
    let octaves = (key - 69.0) / 12.0;
    let whole = if octaves < 0.0 { octaves as i32 - 1 } else { octaves as i32 };
    let f = octaves - whole as f32;
    // 2^f for f in 0..1, then the whole octaves by doubling or halving.
    let mut hz = 440.0
        * (1.0 + f * (0.693_147_2 + f * (0.240_226_5 + f * (0.055_504_1 + f * 0.011_122_1))));
    let mut n = whole;
    while n > 0 {
        hz *= 2.0;
        n -= 1;
    }
    while n < 0 {
        hz *= 0.5;
        n += 1;
    }
    hz
}
