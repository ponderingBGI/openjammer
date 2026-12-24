//! Where the song is, as a plugin is told it ([`SongAt`]): an echo, an arpeggio
//! or a tremolo in time with the song needs the tempo, the beat and whether it
//! plays, and a pattern that starts with the bar where that is.

/// Where the song is on the first frame of a block.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Song {
    /// Whether it plays, or stands still.
    pub playing: bool,
    /// Its tempo there, in quarter notes a minute, above 0.
    pub bpm: f64,
    /// Quarter notes since its start.
    pub beats: f64,
    /// The bar it is in, 0 for the first.
    pub bar: i32,
    /// Where that bar starts, in quarter notes since the song's start.
    pub bar_start: f64,
    /// The meter: 3 and 4 for 3/4.
    pub meter: (u16, u16),
}

/// The song, and its place in frames.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SongAt {
    /// The song as the engine says it.
    pub song: Song,
    /// Frames since its start. While the song plays on they go on by each
    /// block's own length, also when its tempo changes: some plugins begin
    /// anew where this jumps.
    pub frame: i64,
}

/// How far, in beats, the song may be from where it was awaited and still be
/// playing on: the engine says its place as a number of 24 bits, and a tempo
/// that glides moves it within a block.
const NEAR: f64 = 0.01;

/// Counts the frames of the song on from block to block.
#[derive(Debug, Default)]
pub(crate) struct SongClock {
    /// Where the block after the last one starts, if the song goes on.
    next: Option<(f64, i64)>,
}

impl SongClock {
    /// The song in the next block, of `frames` at `rate`.
    pub fn at(&mut self, song: Song, frames: usize, rate: f64) -> SongAt {
        let Song { bpm, beats, .. } = song;
        let near = |(awaited, _): &(f64, i64)| (awaited - beats).abs() < NEAR;
        let frame = match self.next.filter(near) {
            Some((_, frame)) => frame,
            None => (beats * 60.0 / bpm * rate).round() as i64,
        };
        let passes = if song.playing { frames } else { 0 };
        self.next = Some((
            beats + passes as f64 / rate * bpm / 60.0,
            frame + passes as i64,
        ));
        SongAt { song, frame }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_go_on_through_a_change_of_tempo_and_jump_with_the_song() {
        let mut clock = SongClock::default();
        let mut at = |playing, bpm, beats| {
            let song = Song {
                playing,
                bpm,
                beats,
                bar: 0,
                bar_start: 0.0,
                meter: (4, 4),
            };
            clock.at(song, 480, 48_000.0).frame
        };
        // Half a second a beat, a fiftieth of a beat a block.
        assert_eq!(at(true, 120.0, 4.0), 96_000);
        assert_eq!(at(true, 120.0, 4.020_001), 96_480);
        // Twice as fast from here: the place in seconds of a song that had
        // this tempo all along is another, and nothing jumped.
        assert_eq!(at(true, 240.0, 4.04), 96_960);
        assert_eq!(at(true, 240.0, 4.08), 97_440);
        // Stopped, it stands where it is.
        assert_eq!(at(false, 240.0, 4.12), 97_920);
        assert_eq!(at(false, 240.0, 4.12), 97_920);
        assert_eq!(at(true, 240.0, 4.12), 97_920);
        // Back to the start of a loop.
        assert_eq!(at(true, 240.0, 1.0), 12_000);
    }
}
