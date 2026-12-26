//! The lights of controllers: the colour of a pad, whether a button is lit.
//!
//! Whoever shows the patch says them (`lights "<device>" <hex> ...`), and the
//! thread that plays machines sends them at once. A device that is pulled out
//! and is back is told them again.
//!
//! A device takes its firmware and what it keeps for good over the same wire,
//! so nothing goes out but what is known to be a light: a note, a controller,
//! or a system exclusive message that begins as one of [`KNOWN`] does.

/// The most bytes of one light, and lights said at once.
const LONGEST: usize = 64;
const MOST: usize = 256;

/// A system exclusive message that sets lights: how it begins, how many bytes
/// after that name the light, and how many follow those.
struct Shape {
    head: &'static [u8],
    names: usize,
    rest: usize,
}

const KNOWN: &[Shape] = &[
    // Arturia MiniLab 3: a light and its red, green and blue.
    Shape {
        head: &[0xf0, 0x00, 0x20, 0x6b, 0x7f, 0x42, 0x02, 0x02, 0x16],
        names: 1,
        rest: 3,
    },
    // The same: a program has it in its hand (0x21), or lets go of it (0x20).
    Shape {
        head: &[0xf0, 0x00, 0x20, 0x6b, 0x7f, 0x42, 0x02, 0x00, 0x40, 0x6a],
        names: 0,
        rest: 1,
    },
    // Novation Launchpad MK2: a light and its colour, 0 to 63.
    Shape {
        head: &[0xf0, 0x00, 0x20, 0x29, 0x02, 0x18, 0x0b],
        names: 1,
        rest: 3,
    },
    // Novation Launchpad Pro MK3: a light and its colour.
    Shape {
        head: &[0xf0, 0x00, 0x20, 0x29, 0x02, 0x0e, 0x03, 0x03],
        names: 1,
        rest: 3,
    },
    // AKAI APC mini mk2: from one pad to another, and a colour, each part of it in two.
    Shape {
        head: &[0xf0, 0x47, 0x7f, 0x4f, 0x24, 0x00, 0x08],
        names: 2,
        rest: 6,
    },
    // Korg nanoKONTROL2: whether its lights are the program's.
    Shape {
        head: &[0xf0, 0x42, 0x40, 0x00, 0x01, 0x13, 0x00, 0x00, 0x00],
        names: 0,
        rest: 1,
    },
];

/// Which light a message is about: a later one about the same takes its
/// place. `None` for one that is not known to be a light.
pub fn light(message: &[u8]) -> Option<&[u8]> {
    let data = |bytes: &[u8]| bytes.iter().all(|b| *b < 0x80);
    match message {
        [status, rest @ ..] if matches!(status >> 4, 0x8 | 0x9 | 0xb) => {
            // A controller from 120 on is for all of a device: silence, reset.
            // Novation's keep what they get from 100 on, on the channels 7
            // and 16: which channel they play on, how bright they are.
            let most = if matches!(status, 0xb6 | 0xbf) {
                100
            } else {
                120
            };
            let one = rest.len() == 2 && data(rest) && (status >> 4 != 0xb || rest[0] < most);
            one.then(|| &message[..2])
        }
        [0xf0, inner @ .., 0xf7] if data(inner) => {
            let fits = |shape: &&Shape| {
                message.starts_with(shape.head)
                    && message.len() == shape.head.len() + shape.names + shape.rest + 1
            };
            let shape = KNOWN.iter().find(fits)?;
            Some(&message[..shape.head.len() + shape.names])
        }
        _ => None,
    }
}

/// The messages of `lights "<device>" <hex> ...`, or why there are none.
pub fn read(words: &str) -> Result<Vec<Vec<u8>>, String> {
    let mut all = Vec::new();
    for word in words.split_whitespace() {
        let bytes = bytes(word).ok_or_else(|| format!("{word} is no message in hex"))?;
        if light(&bytes).is_none() {
            return Err(format!("{word} is not known to be a light"));
        }
        all.push(bytes);
        if all.len() > MOST {
            return Err(format!("at most {MOST} lights at once"));
        }
    }
    Ok(all)
}

fn bytes(word: &str) -> Option<Vec<u8>> {
    let whole = word.is_ascii() && word.len().is_multiple_of(2) && word.len() <= 2 * LONGEST;
    let pairs = whole.then(|| (0..word.len()).step_by(2))?;
    pairs
        .map(|at| u8::from_str_radix(&word[at..at + 2], 16).ok())
        .collect()
}

/// What the lights of one device were told last, in the order they came.
#[derive(Default)]
pub struct Lit(Vec<Vec<u8>>);

impl Lit {
    /// A light was told this.
    pub fn hear(&mut self, message: &[u8]) {
        let Some(of) = light(message) else { return };
        match self.0.iter_mut().find(|had| light(had) == Some(of)) {
            Some(had) => *had = message.to_vec(),
            None => self.0.push(message.to_vec()),
        }
    }

    /// What each of them is to be told to be as it was.
    pub fn all(&self) -> impl Iterator<Item = &[u8]> {
        self.0.iter().map(Vec::as_slice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: &str = "f000206b7f42020216347f0000f7";

    #[test]
    fn what_stores_something_in_a_device_is_no_light() {
        for (said, is) in [
            ("f0002029021 80b0b3f0000f7", true),
            ("f00020290218220 0f7", false),
            ("f0002029020e03030b7f0000f7", true),
            ("f0002029020e0e01f7", false),
            // What a Launchkey and a Launch Control keep over power-off.
            ("b66f10", false),
            ("bf6405", false),
            ("b06810", true),
            ("f0477f4f24000800000 17f00000000f7", true),
            ("f0424000011300000001f7", true),
            // A scene written to a nanoKONTROL2, one to an LPD8, the
            // bootloader of a Twister, and which light a Launchpad stores.
            ("f042400001130 01f1100f7", false),
            ("f0477f4c010001f7", false),
            ("f00001790301f7", false),
            ("f0002029020e0800f7", false),
        ] {
            let said: String = said.split(' ').collect();
            assert_eq!(read(&said).is_ok(), is, "{said}");
        }
    }

    #[test]
    fn only_lights_go_out() {
        assert!(read(RED).is_ok());
        assert!(read("902a7f b0157f").is_ok());
        // Longer than a light, another message of the same maker, a program
        // change, all sound off, and what is no message at all.
        for wrong in [
            "f000206b7f42020216347f000000f7",
            "f000206b7f42620001f7",
            "f07e7f0601f7",
            "c005",
            "b07800",
            "90",
            "zz",
            "f",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_light_is_told_again_as_it_was_last() {
        let mut lit = Lit::default();
        for message in ["902a7f", "902b01", "902a00"] {
            lit.hear(&read(message).unwrap()[0]);
        }
        let all: Vec<_> = lit.all().collect();
        assert_eq!(all, [&[0x90, 0x2a, 0][..], &[0x90, 0x2b, 1]]);
    }
}
