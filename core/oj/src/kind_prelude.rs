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
