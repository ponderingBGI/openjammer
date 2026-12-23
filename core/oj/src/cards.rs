//! What a person reads for a sound device on Linux. ALSA lists one card many
//! times over (raw, converting, split into surround channels) beside devices
//! that throw the sound away, all under the names of chips. A list offers one
//! entry per thing that sounds, called what it is on the outside.

/// A device as ALSA lists it: its id (`plughw:CARD=0,DEV=3`), and the first
/// line it says of itself, which for a card is `<card>, <device>`.
pub struct Entry<'a> {
    pub id: &'a str,
    pub says: &'a str,
}

/// The computer's own choice, which the sound server or the person's ALSA
/// settings decide. The settings panel calls it so too.
pub const SYSTEM: &str = "System Default";

/// The name each entry is offered under, or `None` for one that is not.
/// `monitor` answers whether anything is plugged into a card's HDMI and
/// DisplayPort outputs, when the computer knows.
pub fn names(
    entries: &[Entry],
    input: bool,
    monitor: impl Fn(u32) -> Option<bool>,
) -> Vec<Option<String>> {
    // A screen that is plugged in gives its output its own name, so on a card
    // where one did, the numbered ones are empty sockets.
    let screened = |card: u32| {
        entries.iter().any(|entry| {
            entry.card() == Some(card) && entry.is_screen() && !numbered(entry.device())
        })
    };
    entries
        .iter()
        .map(|entry| {
            match entry.id {
                "default" => return Some(SYSTEM.to_string()),
                "jack" => return Some("JACK".to_string()),
                _ => {}
            }
            // One entry per card: the converting one, since few cards take the
            // engine's samples as they are.
            let card = entry.card()?;
            let (maker, device) = (entry.maker(), entry.device());
            if entry.is_screen() {
                let empty = numbered(device) && (screened(card) || monitor(card) == Some(false));
                return (!input && !empty).then(|| device.to_string());
            }
            if ["HD-Audio", "HDA ", "sof-"]
                .iter()
                .any(|chip| maker.starts_with(chip))
            {
                return match () {
                    // The same speakers again, with a long buffer.
                    _ if device.contains("Deepbuffer") => None,
                    _ if device.contains("Digital") => Some("Built-in digital".into()),
                    _ if input => Some("Built-in microphone".into()),
                    _ => Some("Built-in speakers or headphones".into()),
                };
            }
            Some(match device.starts_with("USB Audio") {
                true => format!("{maker} (USB)"),
                false if maker == device => maker.to_string(),
                false => format!("{maker}, {device}"),
            })
        })
        .collect()
}

impl Entry<'_> {
    /// The number of the card, for its converting entry.
    pub fn card(&self) -> Option<u32> {
        let (card, _) = self.id.strip_prefix("plughw:CARD=")?.split_once(',')?;
        card.parse().ok()
    }

    fn maker(&self) -> &str {
        self.says
            .split_once(", ")
            .map_or(self.says, |(card, _)| card)
    }

    fn device(&self) -> &str {
        let device = self
            .says
            .split_once(", ")
            .map_or(self.says, |(_, device)| device);
        device.trim_end_matches(" (*)")
    }

    /// Whether it is an HDMI or DisplayPort output. Such a card names its
    /// device after the screen, so it is told by what is left: the graphics
    /// card has no other outputs.
    fn is_screen(&self) -> bool {
        let analog = ["Analog", "Digital", "DMIC", "Deepbuffer"];
        numbered(self.device())
            || (self.maker().starts_with("HDA ") || self.maker().starts_with("HD-Audio"))
                && !analog.iter().any(|word| self.device().contains(word))
    }
}

/// Whether an output is called only by the number of its socket: `HDMI 1`.
fn numbered(device: &str) -> bool {
    device
        .strip_prefix("HDMI")
        .is_some_and(|rest| rest.trim().chars().all(|c| c.is_ascii_digit()))
}

/// Whether a screen is plugged into card `card`, as the kernel reads it from
/// the cable; `None` for a card that has no such outputs, or does not say.
#[cfg(all(feature = "cpal", target_os = "linux"))]
pub fn monitor(card: u32) -> Option<bool> {
    let files = std::fs::read_dir(format!("/proc/asound/card{card}")).ok()?;
    files
        .filter_map(Result::ok)
        .filter(|file| file.file_name().to_string_lossy().starts_with("eld#"))
        .filter_map(|file| std::fs::read_to_string(file.path()).ok())
        .map(|said| {
            said.lines()
                .filter_map(|line| line.strip_prefix("monitor_present"))
                .any(|value| value.trim() == "1")
        })
        .reduce(|one, other| one || other)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offered(entries: &[(&str, &str)], input: bool, plugged: Option<bool>) -> Vec<String> {
        let entries: Vec<Entry> = entries
            .iter()
            .map(|(id, says)| Entry { id, says })
            .collect();
        names(&entries, input, |_| plugged)
            .into_iter()
            .flatten()
            .collect()
    }

    /// A laptop with a screen on its graphics card, as cpal lists it.
    const LAPTOP: &[(&str, &str)] = &[
        (
            "null",
            "Discard all samples (playback) or generate zero samples (capture)",
        ),
        ("pipewire", "PipeWire Sound Server"),
        (
            "default",
            "Default ALSA Output (currently PipeWire Media Server)",
        ),
        ("hdmi:CARD=NVidia,DEV=0", "HDA NVidia, DELL U3818DW"),
        ("hdmi:CARD=NVidia,DEV=1", "HDA NVidia, HDMI 1"),
        ("hdmi:CARD=Generic,DEV=0", "HD-Audio Generic, HDMI 0"),
        (
            "sysdefault:CARD=Generic_1",
            "HD-Audio Generic, ALC257 Analog",
        ),
        (
            "front:CARD=Generic_1,DEV=0",
            "HD-Audio Generic, ALC257 Analog",
        ),
        (
            "surround51:CARD=Generic_1,DEV=0",
            "HD-Audio Generic, ALC257 Analog",
        ),
        ("hw:CARD=0,DEV=3", "HDA NVidia, DELL U3818DW"),
        ("plughw:CARD=0,DEV=3", "HDA NVidia, DELL U3818DW"),
        ("hw:CARD=0,DEV=7", "HDA NVidia, HDMI 1"),
        ("plughw:CARD=0,DEV=7", "HDA NVidia, HDMI 1"),
        ("hw:CARD=1,DEV=3", "HD-Audio Generic, HDMI 0"),
        ("plughw:CARD=1,DEV=3", "HD-Audio Generic, HDMI 0"),
        ("hw:CARD=2,DEV=0", "HD-Audio Generic, ALC257 Analog"),
        ("plughw:CARD=2,DEV=0", "HD-Audio Generic, ALC257 Analog"),
    ];

    #[test]
    fn a_laptop_offers_its_speakers_and_the_screen_that_is_plugged_in() {
        assert_eq!(
            offered(LAPTOP, false, Some(false)),
            [SYSTEM, "DELL U3818DW", "Built-in speakers or headphones"]
        );
        let own = [("default", "Default ALSA Output"), LAPTOP[16]];
        assert_eq!(offered(&own, true, None), [SYSTEM, "Built-in microphone"]);
    }

    #[test]
    fn a_socket_is_offered_when_nobody_knows_what_is_in_it() {
        let socket = [("plughw:CARD=1,DEV=3", "HD-Audio Generic, HDMI 0")];
        assert_eq!(offered(&socket, false, None), ["HDMI 0"]);
        assert_eq!(offered(&socket, false, Some(true)), ["HDMI 0"]);
        assert!(offered(&socket, false, Some(false)).is_empty());
    }

    #[test]
    fn an_interface_is_called_by_its_own_name() {
        let cards = [
            ("hw:CARD=3,DEV=0", "M4, USB Audio"),
            ("plughw:CARD=3,DEV=0", "M4, USB Audio"),
            ("plughw:CARD=4,DEV=0", "sof-hda-dsp, HDA Analog (*)"),
            ("plughw:CARD=4,DEV=3", "sof-hda-dsp, HDMI1 (*)"),
            (
                "plughw:CARD=4,DEV=31",
                "sof-hda-dsp, Deepbuffer HDA Analog (*)",
            ),
            ("plughw:CARD=5,DEV=0", "Loopback, Loopback PCM"),
        ];
        assert_eq!(
            offered(&cards, false, Some(true)),
            [
                "M4 (USB)",
                "Built-in speakers or headphones",
                "HDMI1",
                "Loopback, Loopback PCM"
            ]
        );
    }
}
