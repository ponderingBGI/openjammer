// What every kind can use. The host puts this file in front of a kind's
// source when it builds it. A kind has no standard library, no allocator and
// no imports: it reads its inputs, updates its state and writes its outputs.

/// A kind's ports for one block. Index ports with the `IN_*` and `OUT_*`
/// constants the host generates from the manifest.
pub struct Ports {
    table: *const u32,
    /// Frames to render in this block.
    pub frames: usize,
    /// Sample rate of the clock, in Hz.
    pub sample_rate: f32,
}

impl Ports {
    #[doc(hidden)]
    pub unsafe fn new(table: *const u32, frames: usize, sample_rate: f32) -> Ports {
        Ports { table, frames, sample_rate }
    }

    fn ptr(&self, port: usize) -> *mut f32 {
        assert!(port < PORT_COUNT);
        unsafe { *self.table.add(port) as *mut f32 }
    }

    /// Samples of a stream input. Silent when nothing is wired to it.
    pub fn input(&self, port: usize) -> &[f32] {
        unsafe { core::slice::from_raw_parts(self.ptr(port), self.frames) }
    }

    /// Buffer of a stream output. Fill all of it.
    #[allow(clippy::mut_from_ref)]
    pub fn output(&self, port: usize) -> &mut [f32] {
        // The host never gives an output the same memory as an input.
        unsafe { core::slice::from_raw_parts_mut(self.ptr(port), self.frames) }
    }

    /// Current number of a value input, already inside its manifest range.
    pub fn value(&self, port: usize) -> f32 {
        unsafe { *self.ptr(port) }
    }

    /// Publish a value output.
    pub fn set(&self, port: usize, value: f32) {
        unsafe { *self.ptr(port) = value }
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
