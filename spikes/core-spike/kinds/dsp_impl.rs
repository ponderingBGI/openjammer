// The node kinds of the spike. This one file is compiled twice: into the host
// as plain Rust (the "native" engine) and into a wasm module (the plugin).
// Same source on both sides makes the bit-identical output check meaningful.

pub const OSC: i32 = 0;
pub const BIQUAD: i32 = 1;
pub const GAIN: i32 = 2;
pub const MIX: i32 = 3;

/// Bytes of state every node gets. The host owns the memory; kinds only use it.
#[allow(dead_code)]
pub const STATE_BYTES: usize = 32;

#[repr(C)]
struct Osc {
    phase: f32,
    inc: f32,
}

#[repr(C)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

#[repr(C)]
struct Gain {
    g: f32,
}

/// Initialise one node's state from a single 0..1 parameter.
pub unsafe fn init(kind: i32, st: *mut u8, p: f32) {
    match kind {
        OSC => {
            let s = &mut *(st as *mut Osc);
            s.phase = p;
            s.inc = 0.002 + 0.02 * p;
        }
        BIQUAD => {
            let s = &mut *(st as *mut Biquad);
            s.b0 = 0.2 + 0.1 * p;
            s.b1 = 0.4;
            s.b2 = 0.2;
            s.a1 = -0.3;
            s.a2 = 0.1 * p;
            s.z1 = 0.0;
            s.z2 = 0.0;
        }
        GAIN => {
            let s = &mut *(st as *mut Gain);
            s.g = 0.5 + 0.4 * p;
        }
        _ => {}
    }
}

/// Render `n` frames. `out` may alias `in0` or `in1`: every kind reads a
/// sample before it writes that index.
pub unsafe fn process(
    kind: i32,
    st: *mut u8,
    in0: *const f32,
    in1: *const f32,
    out: *mut f32,
    n: usize,
) {
    match kind {
        OSC => {
            let s = &mut *(st as *mut Osc);
            let mut ph = s.phase;
            for i in 0..n {
                let x = 2.0 * ph - 1.0;
                let ax = if x < 0.0 { -x } else { x };
                *out.add(i) = 4.0 * x * (1.0 - ax);
                ph += s.inc;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
            }
            s.phase = ph;
        }
        BIQUAD => {
            let s = &mut *(st as *mut Biquad);
            let (mut z1, mut z2) = (s.z1, s.z2);
            for i in 0..n {
                let x = *in0.add(i);
                let y = s.b0 * x + z1;
                z1 = s.b1 * x - s.a1 * y + z2;
                z2 = s.b2 * x - s.a2 * y;
                *out.add(i) = y;
            }
            s.z1 = z1;
            s.z2 = z2;
        }
        GAIN => {
            let g = (*(st as *mut Gain)).g * GAIN_TRIM;
            for i in 0..n {
                *out.add(i) = *in0.add(i) * g;
            }
        }
        MIX => {
            for i in 0..n {
                *out.add(i) = *in0.add(i) + *in1.add(i);
            }
        }
        _ => {}
    }
}

// The reload test edits this constant, recompiles, and swaps the module in.
pub const GAIN_TRIM: f32 = 1.0;
