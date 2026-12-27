//! The guard on a plugin's output: the last point at which foreign samples
//! can be checked before anything else reads them.
//!
//! A `NaN` or an infinity is garbage and is reported,
//! while a denormal and a sample past the headroom are housekeeping on healthy
//! audio and are not.

/// Below this a sample is a denormal and is flushed to zero.
pub const DENORMAL_FLOOR: f32 = 1.0e-30;

/// A sample is clamped to plus or minus this.
pub const HEADROOM: f32 = 4.0;

/// What [`sanitize`] had to do to a block.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SanitizeReport {
    /// A `NaN` or an infinity was flushed to `0.0`. Garbage: the only one of
    /// the three that is a fault.
    pub non_finite: bool,
    /// A finite sample below [`DENORMAL_FLOOR`] was flushed to `0.0`. Not a
    /// fault.
    pub denormal: bool,
    /// A sample past [`HEADROOM`] was clamped. Loud, not broken: not a fault.
    pub clamped: bool,
}

impl SanitizeReport {
    /// Whether the block was left as it was.
    #[inline]
    pub fn is_clean(&self) -> bool {
        !self.non_finite && !self.denormal && !self.clamped
    }
}

const FLOOR_BITS: u32 = DENORMAL_FLOOR.to_bits();
const HEADROOM_BITS: u32 = HEADROOM.to_bits();
const CLEAN_SPAN: u32 = HEADROOM_BITS - FLOOR_BITS;

/// Flush every `NaN`, infinity and denormal in `buf` to `0.0` and clamp what
/// lies past [`HEADROOM`], and say which of the three it did. Allocates
/// nothing; safe on the audio thread.
#[inline]
pub fn sanitize(buf: &mut [f32]) -> SanitizeReport {
    // Fast path: in IEEE-754, positive finite floats preserve monotonic order as
    // `u32`. A sample is clean iff `abs == 0` or `FLOOR_BITS <= abs <= HEADROOM_BITS`
    // (NaN/Inf have `abs >= 0x7f80_0000 > HEADROOM_BITS`; denormals have `0 < abs < FLOOR_BITS`).
    // This single branchless scan auto-vectorizes cleanly for healthy blocks.
    let mut dirty = false;
    for &s in buf.iter() {
        let abs = s.to_bits() & 0x7fff_ffff;
        dirty |= (abs != 0) & (abs.wrapping_sub(FLOOR_BITS) > CLEAN_SPAN);
    }
    if !dirty {
        return SanitizeReport::default();
    }
    sanitize_slow(buf)
}

#[cold]
#[inline(never)]
fn sanitize_slow(buf: &mut [f32]) -> SanitizeReport {
    let mut report = SanitizeReport::default();
    for s in buf.iter_mut() {
        if !s.is_finite() {
            *s = 0.0;
            report.non_finite = true;
        } else if *s != 0.0 && s.abs() < DENORMAL_FLOOR {
            *s = 0.0;
            report.denormal = true;
        } else if *s > HEADROOM {
            *s = HEADROOM;
            report.clamped = true;
        } else if *s < -HEADROOM {
            *s = -HEADROOM;
            report.clamped = true;
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_non_finite_sample_is_a_fault() {
        let mut block = [f32::NAN, f32::INFINITY, 1.0e-35, 3.5, 8.0, -9.0, 0.25];
        let report = sanitize(&mut block);
        assert_eq!(
            report,
            SanitizeReport {
                non_finite: true,
                denormal: true,
                clamped: true
            }
        );
        assert_eq!(block, [0.0, 0.0, 0.0, 3.5, 4.0, -4.0, 0.25]);

        let mut quiet = [1.0e-35, -2.0e-38];
        let report = sanitize(&mut quiet);
        assert!(report.denormal && !report.non_finite);

        let mut clean = [0.0, 0.5, -1.0, 4.0];
        assert!(sanitize(&mut clean).is_clean());
        assert_eq!(clean, [0.0, 0.5, -1.0, 4.0]);
    }

    #[test]
    fn fast_path_matches_slow_path_on_ieee754_boundaries() {
        let edges = [
            0.0f32,
            -0.0f32,
            f32::from_bits(1),
            f32::from_bits(0x8000_0001),
            f32::from_bits(FLOOR_BITS - 1),
            -f32::from_bits(FLOOR_BITS - 1),
            DENORMAL_FLOOR,
            -DENORMAL_FLOOR,
            HEADROOM,
            -HEADROOM,
            f32::from_bits(HEADROOM_BITS + 1),
            -f32::from_bits(HEADROOM_BITS + 1),
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0x7fc0_1234),
            f32::from_bits(0xffc0_1234),
        ];
        for sample in edges {
            let mut a = [sample];
            let mut b = [sample];
            let ra = sanitize(&mut a);
            let rb = sanitize_slow(&mut b);
            assert_eq!(ra, rb, "report mismatch for bits {:08x}", sample.to_bits());
            assert_eq!(
                a[0].to_bits(),
                b[0].to_bits(),
                "output mismatch for bits {:08x}",
                sample.to_bits()
            );
        }
        // Clean block with -0.0 and exact boundaries must stay clean.
        let mut clean = [
            0.0,
            -0.0,
            DENORMAL_FLOOR,
            -DENORMAL_FLOOR,
            HEADROOM,
            -HEADROOM,
        ];
        assert!(sanitize(&mut clean).is_clean());
    }
}
