//! One player: what it was asked, where its song is and where it should be.

use crate::read::{Kernel, FASTEST, GO};
use crate::song::{Grid, Key, Song};
use crate::stretch::{self, Place, Plan, Search, Splice};
use crate::{Settings, Start};
use std::collections::BTreeMap;

/// How long a start, a stop and a jump take to fade, in seconds.
const FADE: f64 = 0.004;
/// How far from where it should be a song is brought back unheard, by
/// reading it a little faster or slower; further, it jumps, in seconds.
const NEAR: f64 = 0.002;
/// The same for a song that keeps its key, which is brought back by splices.
const FAR: f64 = 0.030;
/// A transport that is further than this from where its tempo brings it was
/// moved, in beats.
const MOVED: f64 = 0.002;
/// From this many beats off it is a jump, and no step of the tempo within a block.
const JUMP: f64 = 0.05;
/// Bars in a phrase.
const PHRASE: f64 = 8.0;
/// Beats in a bar of a song.
const BAR: i64 = 4;
/// How long it waits for its song when it is to play on, in seconds.
const COMING: f64 = 30.0;
/// Jumps that may fade out at once.
const TAILS: usize = 4;

/// What a player is asked.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Act {
    Press,
    Play,
    Stop,
    /// Go to this place, in seconds.
    Seek(f64),
    /// Play on as soon as it is read: it was at this place so many seconds
    /// ago.
    Resume(f64, f64),
    /// The transport begins the bar of this number.
    Bar(f64),
}

/// What a deck makes its sound with.
pub(crate) struct Turn<'a> {
    pub songs: &'a BTreeMap<Key, Song>,
    pub kernel: &'a mut Kernel,
    pub search: &'a mut Search,
    pub settings: Settings,
    /// Frames a second of what is made.
    pub rate: f64,
}

/// What a deck says of itself after a block.
pub(crate) struct Now {
    pub playing: bool,
    pub waiting: bool,
    pub position: f64,
    pub length: f64,
    pub bpm: f64,
    /// Where it would play on, in seconds; below 0 when it does not play.
    pub resume: f64,
}

/// The transport's time, as its values and its bars tell it.
#[derive(Debug, Clone, Copy)]
struct Clock {
    on: bool,
    /// Its beat on the frame that is made next. The value given holds fewer
    /// digits than this needs: it is counted on by the tempo, and held to
    /// what the value can mean.
    beats: f64,
    /// Beats a frame.
    per: f64,
    /// Beats since a bar and since a phrase began, endless when none did
    /// since it plays or was moved.
    bar: f64,
    phrase: f64,
    /// A bar began in the block before.
    fresh: bool,
    /// It was moved, or began to play, since the block before.
    moved: bool,
    /// It jumped while it played.
    jumped: bool,
}

impl Default for Clock {
    fn default() -> Clock {
        Clock {
            on: false,
            beats: 0.0,
            per: 0.0,
            bar: f64::INFINITY,
            phrase: f64::INFINITY,
            fresh: false,
            moved: false,
            jumped: false,
        }
    }
}

impl Clock {
    fn begin(&mut self, settings: &Settings, rate: f64) {
        let given = settings.beats as f64;
        self.per = settings.tempo / 60.0 / rate;
        // What the value was rounded by, at most.
        let slack = (settings.beats.next_up() as f64 - given).max(1e-9) * 0.6;
        let off = (given - self.beats).abs();
        self.moved = settings.playing && (!self.on || off > MOVED + slack);
        self.jumped = self.moved && self.on && off > JUMP;
        if !settings.playing || self.moved {
            // A line that came before the move is none now; one that came
            // with it, in the block before, is.
            if !self.fresh || !settings.playing {
                self.bar = f64::INFINITY;
            }
            // The bar it jumped to begins a phrase: a loop may never come to
            // one of the eight.
            if self.jumped {
                self.phrase = self.bar;
            } else if self.phrase != self.bar {
                self.phrase = f64::INFINITY;
            }
        }
        self.beats = match self.moved {
            true => given,
            false => self.beats.clamp(given - slack, given + slack),
        };
        self.on = settings.playing;
        self.fresh = false;
    }

    fn bar(&mut self, number: f64) {
        (self.bar, self.fresh) = (0.0, true);
        // It began to play within a block: its value was for the block's
        // first frame.
        let line = snap(self.beats);
        if (self.beats - line).abs() > 2.0 * self.per {
            self.beats = line;
        }
        if (number - 1.0).rem_euclid(PHRASE) == 0.0 || self.jumped {
            self.phrase = 0.0;
        }
    }

    fn pass(&mut self, frames: usize) {
        let beats = self.per * frames as f64;
        self.beats += beats;
        self.bar += beats;
        self.phrase += beats;
    }
}

/// A song that is to play on once it is read.
#[derive(Debug, Clone, Copy)]
struct Back {
    /// Where it was, and how long ago, in seconds.
    place: f64,
    gone: f64,
    /// How long it still waits, in seconds.
    left: f64,
}

/// How a voice follows the transport.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Follow {
    /// The transport's beat 0 is this beat of the song, counted in the
    /// transport's beats.
    offset: f64,
    /// How many of its beats go into one of the song's: 1, 2 or a half.
    double: f64,
    /// Frames of the song in a beat of the transport.
    long: f64,
}

/// A song being heard.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Voice {
    key: Key,
    /// The frame of the song that is heard next.
    at: f64,
    /// The frame that should be.
    pub(crate) goal: f64,
    /// Frames of the song read for each frame of sound, and how many it
    /// should move on by: others where it is stretched.
    pace: f64,
    pub(crate) moves: f64,
    /// It is not stretched: what is left to its goal is mended by the pace alone.
    plain: bool,
    /// The splice it is stretched by that is looked for, and that is heard.
    plan: Option<Plan>,
    splice: Option<Splice>,
    follow: Option<Follow>,
    /// The pace it had with a transport that has stopped since, and the
    /// `speed` then: it plays on as it did until `speed` is moved.
    held: Option<(f64, f64)>,
    /// The beat a loop began on, and its beats.
    looped: Option<(f64, f64)>,
    /// It went round: its beginning is heard as what comes after its end.
    round: bool,
    /// It begins again: what is before the first beat it can be in time on
    /// is silent, not left out.
    again: bool,
    /// The beat given last.
    beat: i64,
    /// How far it has faded in, and out, from 0 to 1.
    rise: f64,
    fall: f64,
}

impl Voice {
    /// A song that is heard whole from the frame `at` on.
    pub(crate) fn new(key: Key, at: f64) -> Voice {
        Voice {
            key,
            at,
            goal: at,
            pace: 1.0,
            moves: 1.0,
            plain: false,
            plan: None,
            splice: None,
            follow: None,
            held: None,
            looped: None,
            round: false,
            again: false,
            beat: i64::MIN,
            rise: 1.0,
            fall: 0.0,
        }
    }

    /// Go on from the frame `goal` of the song, read at `pace`, with nothing
    /// left of where it was.
    pub(crate) fn put(&mut self, goal: f64, pace: f64) {
        let moves = self.moves;
        // On its own frames where it is read as it was made.
        let at = if pace == 1.0 { goal.round() } else { goal };
        *self = Voice::new(self.key, at);
        self.goal = goal;
        (self.pace, self.moves) = (pace, moves);
    }

    /// Add its next frames to `out`, `rate` of them a second.
    pub(crate) fn make(
        &mut self,
        song: &Song,
        kernel: &mut Kernel,
        rate: f64,
        out: &mut [[f32; 2]],
    ) {
        let mut sound = [[0.0; 2]; GO];
        let sound = &mut sound[..out.len()];
        kernel.read(song, self.round, self.at, self.pace, sound);
        self.at += self.pace * out.len() as f64;
        if let Some(splice) = &mut self.splice {
            let mut was = [[0.0; 2]; GO];
            let was = &mut was[..sound.len()];
            kernel.read(song, self.round, splice.at, self.pace, was);
            splice.at += self.pace * was.len() as f64;
            for (new, was) in sound.iter_mut().zip(was) {
                let (old, on) = match splice.done < 1.0 {
                    true => splice.gains(rate),
                    false => (0.0, 1.0),
                };
                *new = [0, 1].map(|n| new[n] * on + was[n] * old);
            }
            self.splice = self.splice.filter(|splice| splice.done < 1.0);
        }
        let step = 1.0 / (FADE * rate);
        for (out, [left, right]) in out.iter_mut().zip(sound) {
            // Untouched once it has faded in: its samples are the song's own.
            if self.rise < 1.0 || self.fall > 0.0 {
                let gain = (soft(self.rise) * soft(1.0 - self.fall)) as f32;
                (*left, *right) = (*left * gain, *right * gain);
                self.rise = (self.rise + step).min(1.0);
                if self.fall > 0.0 {
                    self.fall = (self.fall + step).min(1.0);
                }
            }
            out[0] += *left;
            out[1] += *right;
        }
    }

    /// Move by so many frames of the song.
    fn shift(&mut self, by: f64) {
        self.at += by;
        self.goal += by;
        self.beat = i64::MIN;
        self.plan = None;
    }

    /// Where it goes round, when it does.
    fn edge(&self, song: &Song, beats: &Beats) -> Option<f64> {
        let looped = self.looped;
        let looped = looped.map(|(from, count)| beats.first + (from + count) * beats.long);
        looped.or(self.round.then_some(song.frames() as f64))
    }

    /// Go on at a splice that is due. How many frames can be made until one is.
    pub(crate) fn spliced(&mut self) -> usize {
        let Some(plan) = self.plan else {
            return usize::MAX;
        };
        let Some(due) = plan.due() else {
            return usize::MAX;
        };
        if self.at < due {
            return libm::ceil((due - self.at) / self.pace).max(1.0) as usize;
        }
        self.plan = None;
        if let Some((splice, by)) = plan.splice(self.at) {
            self.splice = Some(splice);
            self.at += by;
        }
        usize::MAX
    }

    /// Look ahead for the next splice of a song that keeps its key, one place
    /// in each block. It goes round at `edge`.
    pub(crate) fn look(&mut self, search: &mut Search, song: &Song, edge: Option<f64>) {
        let off = (self.goal - self.at).abs() > NEAR * song.rate();
        let there = self.moves == self.pace && !off && self.plan.is_none();
        if self.splice.is_some() || self.plain || there {
            return;
        }
        let place = Place {
            at: self.at,
            goal: self.goal,
            pace: self.pace,
            moves: self.moves,
            edge,
        };
        self.plan = self.plan.filter(|plan| !plan.over());
        if self.plan.is_none() {
            self.plan = Plan::new(song, &place);
        }
        if let Some(plan) = &mut self.plan {
            plan.look(search, song, &place);
        }
    }

    /// Set how the song is read to be at its goal, which moves on by `pace`
    /// of its frames for each frame of sound; `same` are those of the song as
    /// it was made. How far it is to jump when that is too far to be mended, and
    /// the pace it is read at from there.
    pub(crate) fn tend(
        &mut self,
        song: &Song,
        rate: f64,
        pace: f64,
        keylock: bool,
    ) -> Option<(f64, f64)> {
        let same = song.rate() / rate;
        // As near as a tempo given in 32 bits can say it.
        let plain = (pace / same - 1.0).abs() < 1e-7;
        let pace = if plain { same } else { pace.min(FASTEST) };
        self.moves = pace;
        let off = self.goal - self.at;
        let lock = keylock && stretch::can(pace / same);
        let far = match lock {
            true => (3.0 * stretch::far(pace / same - 1.0)).max(FAR),
            false => NEAR,
        };
        if off.abs() > far * song.rate() {
            return Some((off, if lock { same } else { pace }));
        }
        // What is left of a tempo that was changed is spliced away too.
        let spliced = self.plan.is_some() || self.splice.is_some();
        self.plain = !(lock && (!plain || off.abs() > NEAR * song.rate() || spliced));
        if !self.plain {
            self.pace = same;
            return None;
        }
        self.plan = None;
        // On its own frames it stays on them, a few of them early or late.
        let (whole, near) = (self.at.round(), self.goal.round());
        if pace == 1.0 && self.at == whole && off.abs() <= 4.0 {
            self.pace = 1.0;
        } else if pace == 1.0 && (near - self.at).abs() < 0.02 {
            (self.at, self.pace) = (near, 1.0);
        } else {
            let to = if pace == 1.0 { near } else { self.goal };
            // Within 30 ms, and at most half a hundredth faster or slower.
            let mend = ((to - self.at) / (0.03 * rate)).clamp(-0.005 * pace, 0.005 * pace);
            self.pace = pace + mend;
        }
        None
    }
}

/// Beats that are the start of a bar in any meter, a sixteenth of a beat
/// apart at the least, made exact when they are nearly that.
fn snap(beats: f64) -> f64 {
    let whole = (beats * 16.0).round() / 16.0;
    if (beats - whole).abs() < 0.01 {
        whole
    } else {
        beats
    }
}

/// From 0 to 1 with no corner; what falls and what rises add up to 1.
fn soft(x: f64) -> f64 {
    x * x * (3.0 - 2.0 * x)
}

/// When a start that waits is due.
enum Due {
    /// Now, so many beats of the transport after the line it was for.
    Now(f64),
    /// In so many frames, unless something changes.
    In(usize),
    Not,
}

/// The beats of a song as a deck counts them, in its frames.
#[derive(Debug, Clone, Copy)]
struct Beats {
    /// Frames in a beat, 0 when none are known.
    long: f64,
    first: f64,
    bpm: f64,
}

/// One player.
#[derive(Default)]
pub(crate) struct Deck {
    /// The song its input names.
    named: Option<Key>,
    voice: Option<Voice>,
    /// What fades out: what was stopped, and what was jumped away from.
    tails: [Option<Voice>; TAILS],
    /// A start waits: for its line, or for the song.
    waits: bool,
    /// Where it was put while it stood, in seconds; else it stands at its cue.
    place: Option<f64>,
    /// It is to play on, and waits for its song.
    back: Option<Back>,
    clock: Clock,
    /// The transport was about to play in the block before.
    counted: bool,
    level: Option<f32>,
    /// The song it names cannot be played.
    failed: bool,
    /// It played the last of a song it does not name any more.
    left: bool,
}

impl Deck {
    /// The song its input names from this block on. Whether it is another.
    pub(crate) fn name(&mut self, key: Option<Key>) -> bool {
        if key == self.named {
            return false;
        }
        if self.named.is_some() {
            self.back = None;
        }
        self.named = key;
        (self.place, self.failed) = (None, false);
        // What plays plays on until the new song starts.
        match key {
            Some(_) => self.waits |= self.voice.is_some(),
            None => self.halt(),
        }
        true
    }

    /// Whether it let go of a song since this was asked last.
    pub(crate) fn left(&mut self) -> bool {
        std::mem::take(&mut self.left)
    }

    pub(crate) fn names(&self) -> Option<Key> {
        self.named
    }

    /// Whether it still needs a song.
    pub(crate) fn holds(&self, key: &Key) -> bool {
        let voices = self.voice.iter().chain(self.tails.iter().flatten());
        self.named == Some(*key) || voices.into_iter().any(|voice| voice.key == *key)
    }

    /// The song it names cannot be played.
    pub(crate) fn fail(&mut self) {
        (self.waits, self.failed) = (false, true);
        self.back = None;
    }

    pub(crate) fn begin(&mut self, turn: &Turn<'_>) {
        let ran = self.clock.on || self.counted;
        self.counted = turn.settings.counting;
        self.clock.begin(&turn.settings, turn.rate);
        // The line it waits for does not come: a stop calls the start off.
        self.waits &= !ran || self.clock.on || self.counted || self.voice.is_some();
    }

    pub(crate) fn act(&mut self, act: Act, turn: &Turn<'_>) {
        match act {
            Act::Press if self.voice.is_some() || self.waits => self.halt(),
            Act::Press | Act::Play => {
                self.waits |= self.voice.is_none() && self.named.is_some() && !self.failed;
            }
            Act::Stop => self.halt(),
            Act::Bar(number) => {
                if turn.settings.counting && !self.clock.on {
                    // It begins to play on this frame, before its values say so.
                    self.clock.on = true;
                    self.clock.beats = turn.settings.beats as f64;
                }
                self.clock.bar(number);
            }
            Act::Resume(place, gone) => {
                self.waits = !self.failed;
                let left = COMING;
                self.back = self.waits.then_some(Back { place, gone, left });
            }
            Act::Seek(seconds) => {
                let song = self.named.and_then(|key| turn.songs.get(&key));
                match (&mut self.voice, song) {
                    (Some(voice), Some(song)) if Some(voice.key) == self.named => {
                        voice.goal = seconds * song.rate();
                        (voice.follow, voice.looped) = (None, None);
                        voice.beat = i64::MIN;
                    }
                    _ => match &mut self.back {
                        Some(back) => (back.place, back.gone) = (seconds, 0.0),
                        None => self.place = Some(seconds),
                    },
                }
            }
        }
    }

    /// Stop, back to the cue.
    fn halt(&mut self) {
        self.waits = false;
        (self.place, self.back) = (None, None);
        if let Some(voice) = self.voice.take() {
            self.fade(voice);
        }
    }

    /// Let a voice fade out, in place of the one nearest to its end when
    /// there is no room.
    fn fade(&mut self, mut voice: Voice) {
        voice.fall = f64::MIN_POSITIVE;
        let done = |tail: &Option<Voice>| tail.map_or(2.0, |tail| tail.fall);
        let mut room = 0;
        for at in 1..TAILS {
            if done(&self.tails[at]) > done(&self.tails[room]) {
                room = at;
            }
        }
        self.tails[room] = Some(voice);
    }

    /// Have what is heard now fade out, and the voice in, moved by `by`
    /// frames of the song.
    fn jump(&mut self, by: f64) {
        if let Some(voice) = &mut self.voice {
            let old = *voice;
            voice.shift(by);
            voice.rise = 0.0;
            self.fade(old);
        }
    }

    /// The beats of a song: as found in it, or as the person put them.
    fn beats(settings: &Settings, song: &Song) -> Beats {
        let Grid { bpm, first } = song.grid;
        let bpm = settings.bpm.unwrap_or(bpm);
        Beats {
            long: if bpm > 0.0 {
                60.0 * song.rate() / bpm
            } else {
                0.0
            },
            first: settings.first.unwrap_or(first) * song.rate(),
            bpm,
        }
    }

    /// How a song of these beats follows the transport now: with its tempo,
    /// or with the half or the double of it when that is nearer. `before`
    /// is what it did, which it keeps to until another is clearly nearer.
    fn double(&self, turn: &Turn<'_>, beats: &Beats, before: Option<f64>) -> f64 {
        let ratio = libm::log2(turn.settings.tempo.max(1.0) / beats.bpm);
        let near = |double: &f64| (ratio - libm::log2(*double)).abs() < 0.6;
        let nearest = || libm::exp2(ratio.round().clamp(-1.0, 1.0));
        before.filter(near).unwrap_or_else(nearest)
    }

    /// Where it stands, or would start from, in frames of the song.
    fn from(&self, settings: &Settings, song: &Song, beats: &Beats) -> f64 {
        let found = if beats.long > 0.0 { beats.first } else { 0.0 };
        let place = self.place.or(settings.cue);
        place.map_or(found, |seconds| seconds * song.rate())
    }

    /// Whether it is to be in time and its beats are not known yet.
    fn unknown(&self, settings: &Settings, song: &Song) -> bool {
        let asks = settings.bpm.is_none() || settings.first.is_none();
        settings.follow && self.clock.on && asks && !song.whole()
    }

    /// When the start that waits is due.
    fn due(&self, turn: &Turn<'_>, song: &Song, beats: &Beats) -> Due {
        let (settings, clock) = (&turn.settings, &self.clock);
        let timed = settings.follow && clock.on;
        let from = self.from(settings, song, beats).max(0.0) as usize;
        if self.unknown(settings, song) || !song.whole() && from >= song.frames() {
            return Due::Not;
        }
        if !clock.on {
            // The transport's first beat is the song's.
            return match settings.follow && settings.counting {
                true => Due::Not,
                false => Due::Now(0.0),
            };
        }
        let part = clock.beats - libm::floor(clock.beats);
        let line = |since: f64| {
            if since <= 1.0 {
                Due::Now(since)
            } else {
                Due::Not
            }
        };
        match settings.start {
            Start::Now if !timed || beats.long == 0.0 => Due::Now(0.0),
            Start::Now => Due::Now(if part > 0.5 { part - 1.0 } else { part }),
            Start::Beat if part <= 0.5 => Due::Now(part),
            Start::Beat => Due::In(libm::ceil((1.0 - part) / clock.per.max(1e-9)) as usize),
            Start::Bar => line(clock.bar),
            Start::Phrase => line(clock.phrase),
        }
    }

    /// Play on where it would be by now, once the song is read that far. It
    /// went on at the pace it has now, and [`Deck::steer`] brings it onto the
    /// beat of the transport's that it is nearest to.
    fn come_back(&mut self, turn: &Turn<'_>, key: Key, song: &Song, beats: &Beats) {
        let Some(Back { place, gone, .. }) = self.back else {
            return;
        };
        if self.unknown(&turn.settings, song) {
            return;
        }
        let pace = match turn.settings.follow && self.clock.on && beats.long > 0.0 {
            true => {
                let long = beats.long / self.double(turn, beats, None);
                self.clock.per * long * turn.rate
            }
            false => turn.settings.speed * song.rate(),
        };
        let mut at = place * song.rate() + gone * pace;
        let end = song.frames() as f64;
        if at >= end {
            if !song.whole() {
                return;
            }
            if !turn.settings.repeat || end < 1.0 {
                // It has ended meanwhile.
                return self.halt();
            }
            at %= end;
        }
        self.voice(key, at, None, 0.0);
    }

    /// The song plays on without anybody hearing it, for so many frames.
    fn miss(&mut self, frames: usize, turn: &Turn<'_>) {
        let Some(back) = &mut self.back else {
            return;
        };
        let gone = frames as f64 / turn.rate;
        (back.gone, back.left) = (back.gone + gone, back.left - gone);
        if back.left <= 0.0 {
            self.halt();
        }
    }

    /// Start, `late` beats of the transport after the line it was for: the
    /// song is where it would be had it started there.
    fn start(&mut self, turn: &Turn<'_>, key: Key, song: &Song, beats: &Beats, late: f64) {
        let from = self.from(&turn.settings, song, beats);
        let (mut at, mut follow) = (from, None);
        if turn.settings.follow && self.clock.on && beats.long > 0.0 {
            let double = self.double(turn, beats, None);
            let long = beats.long / double;
            // The beat nearest to its cue falls on the line.
            let beat = ((from - beats.first) / long).round();
            let offset = snap(beat + late - self.clock.beats);
            at = beats.first + (self.clock.beats + offset) * long;
            follow = Some(Follow {
                offset,
                double,
                long,
            });
        } else if self.clock.per > 0.0 {
            at += late / self.clock.per * turn.settings.speed * song.rate() / turn.rate;
        }
        // Nothing clicks that begins in silence, and an attack on the first
        // frame is heard whole.
        let mut first = [[0.0; 2]; 1];
        song.copy(at as i64, false, &mut first);
        let quiet = first[0].iter().all(|s| s.abs() < 0.001);
        self.voice(key, at, follow, quiet as u8 as f64);
    }

    /// Hear this song from here on, in place of what plays.
    fn voice(&mut self, key: Key, at: f64, follow: Option<Follow>, rise: f64) {
        let mut voice = Voice::new(key, at);
        (voice.follow, voice.rise) = (follow, rise);
        if let Some(old) = self.voice.replace(voice) {
            self.fade(old);
        }
        self.waits = false;
        (self.place, self.back) = (None, None);
    }

    /// Work out where the song should be on the next frame, and set how it
    /// is read to be there. How many of its frames a frame of sound takes.
    fn steer(&mut self, turn: &Turn<'_>, song: &Song, beats: &Beats) -> f64 {
        let settings = &turn.settings;
        let same = song.rate() / turn.rate;
        let mut voice = match self.voice {
            Some(voice) => voice,
            None => return same,
        };
        let pace = if settings.follow && self.clock.on && beats.long > 0.0 {
            let double = self.double(turn, beats, voice.follow.map(|f| f.double));
            let long = beats.long / double;
            let offset = match voice.follow {
                Some(follow) if follow.long == long && !self.clock.moved && !voice.again => {
                    follow.offset
                }
                // On the transport's beats, as near as that is.
                _ => {
                    let offset = (voice.goal - beats.first) / long - self.clock.beats;
                    match voice.again {
                        true => libm::floor(offset + 1e-3),
                        false => offset.round(),
                    }
                }
            };
            voice.held = None;
            voice.follow = Some(Follow {
                offset,
                double,
                long,
            });
            voice.goal = beats.first + (self.clock.beats + offset) * long;
            self.clock.per * long
        } else {
            if voice.follow.take().is_some() && settings.follow {
                voice.held = Some((voice.moves, settings.speed));
            }
            voice.held = voice
                .held
                .filter(|h| h.1 == settings.speed && settings.follow);
            voice.held.map_or(same * settings.speed, |held| held.0)
        };
        voice.again = false;
        let goal = voice.goal;
        let off = voice.tend(song, turn.rate, pace, settings.keylock);
        let pace = voice.moves;
        self.voice = Some(voice);
        if let Some((off, read)) = off {
            self.jump(off);
            // The voice is on its goal now, not past it.
            if let Some(moved) = &mut self.voice {
                (moved.goal, moved.pace) = (goal, read);
            }
        }
        pace
    }

    /// Bring the loop up to what is asked, and go round at its end and at
    /// the end of the song. How many frames can be made before the next such
    /// place; none when the song is over.
    fn turns(&mut self, turn: &Turn<'_>, song: &Song, beats: &Beats) -> Option<usize> {
        let voice = self.voice.as_mut()?;
        let fade = FADE * turn.rate * voice.pace;
        let double = voice.follow.map_or(1.0, |follow| follow.double);
        let left = |to: f64, voice: &Voice| {
            libm::ceil((to - voice.at) / voice.pace.max(1e-6)).clamp(1.0, 1e9) as usize
        };
        // As short as two fades at the least.
        let asked = turn.settings.looped;
        let looped = (asked > 0.0 && beats.long > 0.0).then(|| asked.max(2.0 * fade / beats.long));
        voice.looped = match (looped, voice.looped) {
            (Some(count), Some((from, _))) => Some((from, count)),
            (Some(count), None) => {
                let on = (voice.goal - beats.first) / beats.long;
                Some((libm::floor(on + 0.02), count))
            }
            (None, had) => {
                // Out of a loop of a part of a beat it finds its beat again.
                if had.is_some_and(|(_, count)| count.fract() != 0.0) {
                    voice.follow = None;
                }
                None
            }
        };
        if let Some((from, count)) = voice.looped {
            let long = count * beats.long;
            // What comes before the loop's first beat fades in over its end,
            // so that the beat itself is heard whole.
            let end = beats.first + from * beats.long + long - fade;
            if voice.at < end {
                return Some(left(end, voice));
            }
            let laps = libm::floor((voice.at - end) / long) + 1.0;
            if let Some(follow) = &mut voice.follow {
                follow.offset -= laps * count * double;
            }
            self.jump(-laps * long);
            return Some(1);
        }
        if !song.whole() {
            return Some(usize::MAX);
        }
        let end = song.frames() as f64;
        let count = if beats.long > 0.0 {
            (end / beats.long).round()
        } else {
            0.0
        };
        let even = count >= 1.0 && (end - count * beats.long).abs() < 2.0;
        let (last, repeat) = match turn.settings.repeat {
            true if even => (end, true),
            repeat => (end - fade, repeat),
        };
        voice.round = repeat && even;
        if voice.at < last {
            return Some(left(last, voice));
        }
        match (repeat, voice.follow.is_some()) {
            // A loop: its first frame comes right after its last.
            (true, _) if even => {
                voice.shift(-end);
                if let Some(follow) = &mut voice.follow {
                    follow.offset -= count * double;
                }
            }
            (true, _) => {
                voice.again = true;
                self.jump(-end);
            }
            (false, _) => {
                let voice = self.voice.take()?;
                self.fade(voice);
                return None;
            }
        }
        Some(1)
    }

    /// Fill `out` with the next frames. The beat of the song that begins in
    /// them, if one does: on which frame, and whether it begins a bar.
    pub(crate) fn make(
        &mut self,
        turn: &mut Turn<'_>,
        out: &mut [[f32; 2]],
    ) -> Option<(usize, bool)> {
        out.fill([0.0; 2]);
        let (mut done, mut mark) = (0, None);
        while done < out.len() {
            let mut run = out.len() - done;
            if let (true, Some(key)) = (self.waits, self.named) {
                if let Some(song) = turn.songs.get(&key) {
                    let beats = Deck::beats(&turn.settings, song);
                    if self.back.is_some() {
                        self.come_back(turn, key, song, &beats);
                    } else {
                        match self.due(turn, song, &beats) {
                            Due::Now(late) => self.start(turn, key, song, &beats, late),
                            Due::In(frames) => run = run.min(frames.max(1)),
                            Due::Not => {}
                        }
                    }
                }
            }
            let playing = self.voice.and_then(|voice| turn.songs.get(&voice.key));
            if let Some(song) = playing {
                let beats = Deck::beats(&turn.settings, song);
                let pace = self.steer(turn, song, &beats);
                self.clock.moved = false;
                match self.turns(turn, song, &beats) {
                    None => {}
                    // Round: where it should be is worked out again.
                    Some(1) => run = 1,
                    Some(most) => run = run.min(most),
                }
                if let Some(voice) = &mut self.voice {
                    run = run.min(voice.spliced());
                    if beats.long > 0.0 {
                        let on = (voice.goal - beats.first) / beats.long;
                        // On the frame nearest to it.
                        let frames = beats.long / pace;
                        let next = libm::ceil(on - 0.5 / frames);
                        let frame = ((next - on).max(0.0) * frames).round() as usize;
                        let within = next * beats.long + beats.first >= 0.0;
                        if frame < run && within && voice.beat != next as i64 {
                            voice.beat = next as i64;
                            mark = Some((done + frame, voice.beat.rem_euclid(BAR) == 0));
                        }
                    }
                    voice.make(song, turn.kernel, turn.rate, &mut out[done..done + run]);
                    voice.goal += pace * run as f64;
                }
            }
            for tail in &mut self.tails {
                if let Some(voice) = tail {
                    if let Some(song) = turn.songs.get(&voice.key) {
                        voice.make(song, turn.kernel, turn.rate, &mut out[done..done + run]);
                    }
                    if voice.fall >= 1.0 {
                        self.left |= self.named != Some(voice.key);
                        *tail = None;
                    }
                }
            }
            self.clock.pass(run);
            self.miss(run, turn);
            done += run;
        }
        self.look(turn);
        self.gain(turn, out);
        mark
    }

    /// Look ahead for where a song that keeps its key is spliced.
    fn look(&mut self, turn: &mut Turn<'_>) {
        let Some(voice) = &mut self.voice else { return };
        let songs = turn.songs;
        let Some(song) = songs.get(&voice.key) else {
            return;
        };
        if turn.settings.keylock {
            let edge = voice.edge(song, &Deck::beats(&turn.settings, song));
            voice.look(turn.search, song, edge);
        }
    }

    /// Bring `out` to its level, which moves from nothing to 1 in 10 ms.
    fn gain(&mut self, turn: &Turn<'_>, out: &mut [[f32; 2]]) {
        let to = turn.settings.level;
        let mut level = self.level.unwrap_or(to);
        let step = (1.0 / (0.01 * turn.rate)) as f32;
        if level != 1.0 || to != 1.0 {
            for frame in out {
                level += (to - level).clamp(-step, step);
                *frame = frame.map(|s| s * level);
            }
        }
        self.level = Some(level);
    }

    /// What it is doing, after a block.
    pub(crate) fn now(&self, turn: &Turn<'_>) -> Now {
        let settings = &turn.settings;
        let playing = self.voice.as_ref();
        let song = playing.map(|voice| voice.key).or(self.named);
        let song = song.and_then(|key| turn.songs.get(&key));
        let mut now = Now {
            playing: playing.is_some(),
            waiting: self.waits,
            position: 0.0,
            length: 0.0,
            bpm: 0.0,
            resume: self.back.map_or(-1.0, |back| back.place + back.gone),
        };
        if let Some(song) = song {
            let beats = Deck::beats(settings, song);
            let at = playing.map_or_else(|| self.from(settings, song, &beats), |voice| voice.goal);
            now.length = song.length() as f64 / song.rate();
            now.position = (at / song.rate()).clamp(0.0, now.length);
            // What plays while another song is named is not what would play on.
            if playing.is_some_and(|voice| Some(voice.key) == self.named) {
                now.resume = now.position;
            }
            let own = beats.bpm * settings.speed;
            now.bpm = match playing {
                Some(voice) => beats.bpm * voice.moves * turn.rate / song.rate(),
                None if settings.follow && self.clock.on && beats.long > 0.0 => {
                    settings.tempo / self.double(turn, &beats, None)
                }
                None => own,
            };
        }
        now
    }
}
