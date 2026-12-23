//! The ways a camera can send its picture, and which of them to ask for.

use crate::frame::{self, Layout};

/// One way a source can send: how its pixels lie, its size, and how many
/// frames a second at most, as a fraction.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mode {
    pub layout: Layout,
    pub width: u32,
    pub height: u32,
    pub rate: Option<(u32, u32)>,
}

impl Mode {
    fn per_second(&self) -> f32 {
        self.rate
            .map_or(30.0, |(num, denom)| num as f32 / denom.max(1) as f32)
    }
}

/// The mode to ask a source for when its frames will be at most `side`
/// long: smooth before anything else, then the shape of its largest (a
/// camera cuts the picture for another), the smallest that is large
/// enough, and pixels as they are before JPEG.
pub fn best(modes: &[Mode], side: u32) -> Option<Mode> {
    let largest = modes
        .iter()
        .max_by_key(|m| m.width as u64 * m.height as u64)?;
    let shape = largest.width as f32 / largest.height as f32;
    let score = |m: &Mode| {
        let longest = m.width.max(m.height);
        let smooth = m.per_second() >= 23.0;
        let same = (m.width as f32 / m.height as f32 / shape - 1.0).abs() < 0.03;
        let enough = longest >= side;
        // Enough: the smaller the better. Too small: the larger the better.
        let fit = if enough {
            -(longest as i64)
        } else {
            longest as i64
        };
        let place = frame::READ.iter().position(|l| *l == m.layout);
        let plain = -(place.unwrap_or(frame::READ.len()) as i64);
        (
            smooth,
            same,
            enough,
            fit,
            m.per_second().round() as i64,
            plain,
        )
    };
    modes.iter().max_by_key(|m| score(m)).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mode(layout: Layout, width: u32, height: u32, rate: u32) -> Mode {
        let rate = Some((rate, 1));
        Mode {
            layout,
            width,
            height,
            rate,
        }
    }

    /// What a common webcam has: pixels up to 640x480, or slowly, and JPEG.
    fn webcam() -> Vec<Mode> {
        vec![
            mode(Layout::Yuy2, 640, 480, 30),
            mode(Layout::Yuy2, 640, 360, 30),
            mode(Layout::Yuy2, 1280, 720, 10),
            mode(Layout::Yuy2, 1920, 1080, 5),
            mode(Layout::Mjpg, 640, 360, 30),
            mode(Layout::Mjpg, 1280, 720, 30),
            mode(Layout::Mjpg, 1920, 1080, 30),
        ]
    }

    #[test]
    fn the_best_mode_is_smooth_whole_and_no_larger_than_needed() {
        let pick = |side| best(&webcam(), side).unwrap();
        assert_eq!(pick(640), mode(Layout::Yuy2, 640, 360, 30));
        assert_eq!(pick(1280), mode(Layout::Mjpg, 1280, 720, 30));
        assert_eq!(pick(4096), mode(Layout::Mjpg, 1920, 1080, 30));
        assert_eq!(best(&[], 640), None);
    }
}
