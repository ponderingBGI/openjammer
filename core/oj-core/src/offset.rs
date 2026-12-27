//! Movement on a dial: a number input that keeps what it is set to and is
//! moved around it by the output wired into it.
//!
//! An output says `as=offset` in its kind's manifest. What it gives is a part
//! of the whole way of the input it goes to, from -1 to 1, and not a value for
//! it. The input keeps a value of its own, which a hand, a lane of the song or
//! a knob goes on setting, and the executor adds the two where it is read
//! ([`crate::Io::value`]).

use crate::compile::Slot;

/// What moves an input around its own value.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Offset {
    /// The value slot that says by how much, from -1 to 1.
    pub slot: Slot,
    way: Way,
    /// The ends of that way, which it is not moved past.
    ends: (f32, f32),
}

/// The whole way of an input, from its lowest to its highest.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Way {
    /// So much is added over all of it.
    Added(f64),
    /// By equal ratios, as a frequency is heard: so many doublings.
    Doublings(f64),
}

impl Offset {
    /// For an input that goes from `min` to `max`. One whose highest is a
    /// hundred times its lowest or more goes by equal ratios, as its dial
    /// does; one without an end is moved by the number itself.
    pub(crate) fn new(slot: Slot, min: f32, max: f32) -> Offset {
        let way = if !min.is_finite() || !max.is_finite() {
            Way::Added(1.0)
        } else if min > 0.0 && max / min >= 100.0 {
            Way::Doublings(log2(max as f64 / min as f64))
        } else {
            Way::Added(max as f64 - min as f64)
        };
        Offset {
            slot,
            way,
            ends: (min, max),
        }
    }

    /// Return a copy of this offset reading from `slot`.
    #[inline]
    pub fn with_slot(self, slot: Slot) -> Offset {
        Offset { slot, ..self }
    }

    /// Where an input set to `own` is with this much of an offset.
    pub(crate) fn moves(&self, own: f32, by: f32) -> f32 {
        // At rest it is where it was set, to the last bit. A broken number
        // from a kind moves nothing.
        if by == 0.0 || by.is_nan() {
            return own;
        }
        let (own, by) = (own as f64, by.clamp(-1.0, 1.0) as f64);
        let at = match self.way {
            Way::Added(all) => own + by * all,
            Way::Doublings(all) => own * exp2(by * all),
        };
        (at as f32).clamp(self.ends.0, self.ends.1)
    }
}

/// The power of 2 that a number above zero is.
fn log2(x: f64) -> f64 {
    let bits = x.to_bits();
    let whole = (bits >> 52) as i64 - 1023;
    // 1 to 2, whose logarithm is 2 atanh((m - 1) / (m + 1)).
    let m = f64::from_bits(bits & ((1 << 52) - 1) | 1023 << 52);
    let z = (m - 1.0) / (m + 1.0);
    let (mut sum, mut term) = (0.0, z);
    for n in 0..10 {
        sum += term / (2 * n + 1) as f64;
        term *= z * z;
    }
    whole as f64 + 2.0 * core::f64::consts::LOG2_E * sum
}

/// 2 to the power `x`.
fn exp2(x: f64) -> f64 {
    let whole = x as i64;
    let f = (x - whole as f64) * core::f64::consts::LN_2;
    // e^f for f within ±0.7 by its series.
    let (mut sum, mut term) = (1.0, 1.0);
    for n in 1..12 {
        term *= f / n as f64;
        sum += term;
    }
    sum * f64::from_bits(((whole.clamp(-1022, 1023) + 1023) as u64) << 52)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moved(min: f32, max: f32, own: f32, by: f32) -> f32 {
        Offset::new(Slot::Value(0), min, max).moves(own, by)
    }

    #[test]
    fn a_dial_is_moved_along_its_own_way() {
        // Straight.
        assert_eq!(moved(0.0, 2.0, 0.5, 0.25), 1.0);
        assert_eq!(moved(-24.0, 24.0, 0.0, -0.5), -24.0);
        // By ratios: half of the way from 20 to 20000 is the root of 1000.
        let up = moved(20.0, 20_000.0, 200.0, 0.5);
        assert!((up - 6324.555).abs() < 0.01, "{up}");
        let down = moved(20.0, 20_000.0, up, -0.5);
        assert!((down - 200.0).abs() < 0.001, "{down}");
        // From end to end of what a number can be, with no overflow on the way.
        let wide = moved(-3e38, 3e38, 0.0, 0.25);
        assert!((wide / 1.5e38 - 1.0).abs() < 1e-3, "{wide}");
        let far = moved(1e-30, 1e30, 1e-30, 0.75);
        assert!((far / 1e15 - 1.0).abs() < 1e-3, "{far}");
        // Without an end.
        assert_eq!(moved(f32::NEG_INFINITY, f32::INFINITY, 3.0, 0.5), 3.5);
    }

    #[test]
    fn at_rest_and_when_broken_it_is_where_it_was_set() {
        for by in [0.0, -0.0, f32::NAN] {
            assert_eq!(moved(20.0, 20_000.0, 440.1, by), 440.1);
        }
        // Never further than all of the way, and not past its ends.
        assert_eq!(moved(0.0, 1.0, 0.75, 0.5), 1.0);
        assert_eq!(moved(0.0, 1.0, 0.0, f32::INFINITY), 1.0);
    }
}
