//! Another tempo in the same key: the song is read at its own pace, and now
//! and then a few milliseconds of it are left out, or played twice.
//!
//! Between two such splices every sample is the song's own, so an attack
//! sounds as it was made. A splice is put where nobody hears it: away from
//! the attacks that were found in the song, where it is quiet, and where the
//! wave is most like itself so much later. How much is left out is chosen so
//! that the next attack comes on its time.
//!
//! Looking for a place is spread out: a few places are looked at in each block,
//! long enough before the first of them is reached.
//!
//! A kind has this very file too, when it asks for it (`stretch::` in its
//! `kind.rs`, see `oj/src/kinds.rs`): it uses no standard library, makes no
//! memory, and takes what it needs of its crate from `crate::libm`.

use crate::libm;

/// The most frames made in one go.
pub(crate) const GO: usize = 128;
/// The most frames of the song that one frame of sound may move on by.
pub(crate) const FASTEST: f64 = 8.0;
/// How far from where it should be a sound is brought back unheard, by
/// reading it a little faster or slower; further, it jumps, in seconds.
const NEAR: f64 = 0.002;
/// The same for a sound that keeps its key, which is brought back by splices.
const APART: f64 = 0.030;

/// A sound as it is stretched.
pub(crate) trait Wave {
    /// Frames a second.
    fn rate(&self) -> f64;
    /// The first attack from the frame `at` on.
    fn attack(&self, at: f64) -> Option<f64>;
    /// Copy its frames from `at` on, silence where it has none.
    fn copy(&self, at: i64, out: &mut [[f32; 2]]);
}

/// How long a splice fades from one place to the other, in seconds.
const FADE: f64 = 0.015;
/// Places looked at for each splice.
const PLACES: usize = 12;
/// How many of them in one block.
const AT_ONCE: usize = 2;
/// How far from its time the song may be, in seconds, and how much further
/// for each part its tempo is changed by when that is a lot.
const FAR: f64 = 0.010;
const FARTHER: f64 = 0.045;
/// How many times as far it may be after the last splice before an attack.
const LANDS: f64 = 2.0;
/// How far off its time an attack may come unheard.
const FINE: f64 = 0.0005;
/// How far off its time it is heard to be off.
const HEARD: f64 = 0.004;
/// What no splice touches: this long before an attack, the attack itself,
/// and what sounds after it.
const BEFORE: f64 = 0.005;
const ATTACK: f64 = 0.020;
const AFTER: f64 = 0.060;
/// Less than this before an attack there is no time for another splice, in
/// seconds of the song.
const ROOMY: f64 = 0.075;
/// The rate the wave is compared at first, before the best is looked at
/// closely.
const COARSE: f64 = 6000.0;
/// The most frames of a song in a comparison, for any rate up to 192 kHz:
/// both ways as far as may be, and the fade.
pub(crate) const ROOM: usize = 48_000;

/// Whether the song can be stretched from the pace it was made for to this
/// one; else it is read faster or slower, and changes its key.
pub(crate) fn can(by: f64) -> bool {
    (0.4..=2.1).contains(&by)
}

/// How far from its time a song may be when it is stretched by this much.
pub(crate) fn far(stretch: f64) -> f64 {
    FAR.max(FARTHER * stretch.abs())
}

/// A splice being heard: the song goes on here, and fades out where it was.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Splice {
    /// The frame of the song that is heard next where it was.
    pub at: f64,
    /// How far the fade is, from 0 to 1.
    pub done: f64,
    /// How alike the two places are, from 0 to 1.
    alike: f64,
}

impl Splice {
    /// How loud what was and what comes are now, so that together they are
    /// as loud as either: the more alike they are the less there is to add.
    pub(crate) fn gains(&mut self, rate: f64) -> (f32, f32) {
        let x = (self.done + 0.5 / (FADE * rate)).min(1.0);
        self.done += 1.0 / (FADE * rate);
        let new = x * x * (3.0 - 2.0 * x);
        let old = 1.0 - new;
        let both = old * old + new * new + 2.0 * self.alike * old * new;
        let even = 1.0 / libm::sqrt(both);
        ((old * even) as f32, (new * even) as f32)
    }
}

/// Where the song is and where it should be, on the frame heard next.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Place {
    pub at: f64,
    pub goal: f64,
    /// Frames of the song that are heard, and that should be, for each frame
    /// of sound.
    pub pace: f64,
    pub moves: f64,
    /// Where it goes round, which is never spliced over.
    pub edge: Option<f64>,
}

impl Place {
    /// How much further it should get for each frame it goes.
    fn stretch(&self) -> f64 {
        self.moves / self.pace - 1.0
    }

    /// How far it is behind where it should be, once it gets to `at`.
    fn behind(&self, at: f64) -> f64 {
        self.goal - self.at + self.stretch() * (at - self.at)
    }
}

/// A splice being looked for, or found.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Plan {
    /// The places looked at: the first, how far apart, and which is next.
    from: f64,
    step: f64,
    next: usize,
    /// What has to be left out before the next attack, or played twice when
    /// it is below 0, and how much of that other splices can do.
    need: f64,
    rest: f64,
    /// The least it leaves out, so that it is one of a few.
    least: f64,
    /// The attack that is to come on its time after it, or what is as far on.
    until: f64,
    timed: bool,
    /// What it may cost: less than leaving it to the next one.
    most: f64,
    best: Option<Found>,
    /// It was looked at closely.
    sure: bool,
}

/// A place found for a splice.
#[derive(Debug, Clone, Copy)]
struct Found {
    cost: f64,
    at: f64,
    by: f64,
    alike: f64,
}

impl Plan {
    /// Where the next splice is to be looked for, when it is time to.
    pub(crate) fn new(song: &impl Wave, place: &Place) -> Option<Plan> {
        let rate = song.rate();
        let stretch = place.stretch();
        let far = far(stretch) * rate;
        let soonest = place.at + ((PLACES / AT_ONCE + 3) * GO) as f64 * place.pace;
        // The attack that is to be on time, or a place a while on.
        let ahead = song.attack(soonest + (BEFORE + FADE) * rate);
        let ahead = match (ahead, place.edge) {
            (Some(attack), Some(edge)) if attack < edge => Some(attack),
            (attack, edge) => edge.or(attack),
        };
        let ahead = ahead.filter(|ahead| ahead - place.at < 0.5 * rate);
        // With none it may get as far from its time as it can: a deep tone
        // is like itself only that much later.
        let most = (1.8 * far / stretch.abs().max(1e-6)).clamp(0.25 * rate, 4.0 * rate);
        let until = ahead.unwrap_or(place.at + most);
        // Left out now it brings the attack forward, and with it the time
        // there is until then.
        let need = (until - place.at) - (until - place.goal) * place.pace / place.moves;
        if need.abs() < FINE * rate {
            return None;
        }
        // In steps that leave it as far before its time as after.
        let most = far * (1.1 + (1.5 * stretch.abs()).min(0.6));
        let count = libm::ceil(need.abs() / most).max(1.0);
        let by = need.abs() / count;
        // Where it is neither too far from its time before, nor after.
        let behind = place.behind(place.at) * need.signum();
        let grows = stretch * need.signum();
        let (mut from, mut to) = (soonest, f64::INFINITY);
        if grows > 1e-6 {
            // The one that brings the attack on its time may go further: until
            // then the song comes back to where it should be.
            let last = count == 1.0 && ahead.is_some();
            let over = if last { LANDS } else { 0.9 };
            from = from.max(place.at + (by - over * far - behind) / grows);
            to = place.at + (0.9 * far - behind) / grows;
        }
        let now = to < soonest + 0.01 * rate;
        let skipped = if need > 0.0 { by } else { 0.0 };
        let clear = until - (BEFORE + FADE) * rate - skipped;
        let to = to.min(clear);
        if !now && (from > to || from > soonest + GO as f64 * place.pace) {
            return None;
        }
        let mut plan = Plan {
            from,
            step: (to - from).max(0.01 * rate) / (PLACES - 1) as f64,
            next: 0,
            need,
            rest: (count - 1.0) * most,
            least: (0.6 * by).max(FINE * rate),
            until,
            timed: ahead.is_some(),
            most: OVER,
            best: None,
            sure: false,
        };
        if now {
            plan.most = f64::INFINITY;
        } else if ahead.is_some() && place.behind(until).abs() < 0.9 * far {
            plan.most = plan.late(song, place.at, 0.0).min(OVER);
        }
        Some(plan)
    }

    /// The frame of the song it is due on, once it was found.
    pub(crate) fn due(&self) -> Option<f64> {
        self.sure.then_some(self.best?.at)
    }

    /// Whether nothing comes of it: there is no place for it.
    pub(crate) fn over(&self) -> bool {
        self.sure && self.best.is_none()
    }

    /// The splice, at `at`, and how many frames of the song it moves on by.
    pub(crate) fn splice(&self, at: f64) -> Option<(Splice, f64)> {
        let best = self.best?;
        let splice = Splice {
            at,
            done: 0.0,
            alike: best.alike.clamp(0.0, 1.0),
        };
        Some((splice, best.by))
    }

    /// Look at the next places, or closely at the best of them.
    pub(crate) fn look<F, S>(&mut self, search: &mut Search<F, S>, song: &impl Wave, place: &Place)
    where
        F: AsRef<[[f32; 2]]> + AsMut<[[f32; 2]]>,
        S: AsRef<[f64]> + AsMut<[f64]>,
    {
        if self.sure {
            return;
        }
        // Too late for a place that comes before the next block ends.
        let soon = place.at + (2 * GO) as f64 * place.pace;
        if self.next >= PLACES {
            let best = self.best.filter(|best| best.at > soon);
            self.best = best.and_then(|best| search.closely(song, place, self, best));
            self.sure = true;
            return;
        }
        for _ in 0..AT_ONCE {
            let at = libm::floor(self.from + self.next as f64 * self.step);
            self.next += 1;
            if at <= soon {
                continue;
            }
            let found = search.roughly(song, place, self, at);
            if let Some(found) = found.filter(|found| found.cost < self.most) {
                if self.best.is_none_or(|best| found.cost < best.cost) {
                    self.best = Some(found);
                }
            }
        }
    }

    /// What it costs to leave out `by` frames at `at`, but for how that
    /// sounds: how far the attack comes from its time and what is touched, and
    /// what it costs where an attack still rings, if that is heard.
    fn cost(&self, song: &impl Wave, place: &Place, at: f64, by: f64) -> (f64, f64) {
        let ms = song.rate() / 1000.0;
        let fade = 1000.0 * FADE * ms * place.pace.max(1.0);
        let (from, to) = (at.min(at + by), at.max(at + by) + fade);
        let edge = place.edge.filter(|edge| *edge > from);
        let ring = AFTER.min(0.8 * far(place.stretch()) / place.stretch().abs().max(1e-3));
        let near = song
            .attack(from - ring * song.rate())
            .into_iter()
            .chain(edge);
        let near = near.fold(f64::INFINITY, f64::min);
        // An attack is never heard twice, nor left out.
        let twice = song.attack(from).filter(|attack| *attack < at.max(at + by));
        if twice.is_some() {
            return (f64::INFINITY, 0.0);
        }
        // What is nearest is either in it, or after it, or rings into it.
        let (mut touched, mut rings) = (0.0, 0.0);
        if near < to + 1000.0 * BEFORE * ms {
            rings = 0.5;
            let inside = song
                .attack(from - ATTACK * song.rate())
                .into_iter()
                .chain(edge);
            if inside.fold(f64::INFINITY, f64::min) < to + 1000.0 * BEFORE * ms {
                touched = TOUCHED;
            }
        }
        (self.late(song, at, by) + touched, rings)
    }

    /// What it costs that the next attack comes off its time when `by`
    /// frames are left out.
    fn late(&self, song: &impl Wave, at: f64, by: f64) -> f64 {
        // What is left can wait for others; what was too much cannot.
        let left = (self.need - by) * self.need.signum();
        let room = self.until - at > ROOMY * song.rate();
        let off = match left > 0.0 {
            true if room => (left - self.rest).max(0.0),
            _ => left.abs(),
        };
        let off = off / song.rate() * 1000.0;
        // A few ms are heard far more than one: a hat between two kicks is not
        // moved to where a low tone goes on smoothly. Further off it is late
        // either way, and hits that come thick are still to be left whole.
        let heard = off.min(1000.0 * HEARD);
        match self.timed {
            true => 0.12 * (off - 1000.0 * FINE).max(0.0) + 0.001 * off + 0.08 * heard * heard,
            false => 0.01 * off,
        }
    }
}

/// The most a splice may cost when it can still wait.
const OVER: f64 = 2.0;
/// The cost of one over an attack: more than one that comes up to 50 ms late.
const TOUCHED: f64 = 8.0;

/// What places in a song are compared with: made once, for every player. It
/// is [`ROOM`] frames each, and one more of the sums.
pub(crate) struct Search<F, S> {
    /// The song from a place on, and where it may go on.
    here: Room<F>,
    there: Room<F>,
    /// Both, with fewer frames.
    rough_here: Room<F>,
    rough_there: Room<F>,
    /// How much of the second there is up to each frame.
    sums: S,
}

/// Room for frames, and how many are in it.
struct Room<F> {
    frames: F,
    count: usize,
}

impl<F: AsRef<[[f32; 2]]> + AsMut<[[f32; 2]]>> Room<F> {
    fn new(frames: F) -> Room<F> {
        Room { frames, count: 0 }
    }

    fn all(&self) -> &[[f32; 2]] {
        &self.frames.as_ref()[..self.count]
    }

    /// Have it hold so many, or as many as there is room for.
    fn take(&mut self, count: usize) -> &mut [[f32; 2]] {
        let frames = self.frames.as_mut();
        self.count = count.min(frames.len());
        &mut frames[..self.count]
    }
}

/// Every `by` frames made one.
fn rough(from: &[[f32; 2]], by: usize, to: &mut [[f32; 2]]) {
    for (chunk, to) in from.chunks_exact(by).zip(to) {
        let sum = chunk
            .iter()
            .fold([0.0; 2], |s, f| [s[0] + f[0], s[1] + f[1]]);
        *to = sum.map(|s| s / by as f32);
    }
}

/// The sum of the products of two waves, in lanes, which a compiler can make
/// one step of.
fn product(a: &[[f32; 2]], b: &[[f32; 2]]) -> f64 {
    let (a, more_a) = a.as_flattened().as_chunks::<8>();
    let (b, more_b) = b.as_flattened().as_chunks::<8>();
    let mut sums = [0.0f32; 8];
    for (a, b) in a.iter().zip(b) {
        for n in 0..8 {
            sums[n] += a[n] * b[n];
        }
    }
    let more = more_a.iter().zip(more_b).map(|(a, b)| a * b);
    (sums.iter().sum::<f32>() + more.sum::<f32>()) as f64
}

impl<F, S> Search<F, S>
where
    F: AsRef<[[f32; 2]]> + AsMut<[[f32; 2]]>,
    S: AsRef<[f64]> + AsMut<[f64]>,
{
    pub(crate) fn new(frames: impl Fn() -> F, sums: S) -> Search<F, S> {
        let made = || Room::new(frames());
        Search {
            here: made(),
            there: made(),
            rough_here: made(),
            rough_there: made(),
            sums,
        }
    }

    /// Have at hand the song from `at` on, a splice long, and from as much
    /// further on as `ways` says, every `by` frames made one.
    fn fetch(&mut self, song: &impl Wave, fade: usize, at: i64, ways: (i64, i64), by: usize) {
        song.copy(at, self.here.take(fade));
        let span = (ways.1 - ways.0) as usize + fade;
        song.copy(at + ways.0, self.there.take(span));
        let (here, there) = (self.here.all(), self.there.all());
        rough(here, by, self.rough_here.take(here.len() / by));
        rough(there, by, self.rough_there.take(there.len() / by));
        let sums = self.sums.as_mut();
        let mut sum = 0.0;
        sums[0] = sum;
        for (frame, to) in self.rough_there.all().iter().zip(&mut sums[1..]) {
            sum += (frame[0] * frame[0] + frame[1] * frame[1]) as f64;
            *to = sum;
        }
    }

    /// The best of the ways to go on that are at hand.
    fn best(
        &self,
        at: f64,
        first: i64,
        by: usize,
        cost: impl Fn(f64) -> (f64, f64),
    ) -> Option<Found> {
        let (here, sums) = (self.rough_here.all(), self.sums.as_ref());
        let wide = here.len();
        let own = product(here, here);
        let mut best: Option<Found> = None;
        for (way, there) in self.rough_there.all().windows(wide.max(1)).enumerate() {
            let other = sums[way + wide] - sums[way];
            let loud = libm::sqrt((own + other) / (4 * wide.max(1)) as f64);
            let whole = libm::sqrt(own * other);
            // Silence is like all else.
            let alike = match whole > 1e-9 {
                true => product(here, there) / whole,
                false => (loud < 1e-4) as u8 as f64,
            };
            let on = (first + (way * by) as i64) as f64;
            // Less is heard of two places that are not alike where it is quiet.
            let (always, rings) = cost(on);
            let cost = (1.0 - alike + rings) * loud / (loud + 0.05) + always;
            if best.is_none_or(|best| cost < best.cost) {
                best = Some(Found {
                    cost,
                    at,
                    by: on,
                    alike,
                });
            }
        }
        best
    }

    /// The best way to go on from `at`, or none that may be.
    fn roughly(&mut self, song: &impl Wave, place: &Place, plan: &Plan, at: f64) -> Option<Found> {
        let rate = song.rate();
        let far = far(place.stretch()) * rate;
        let toward = plan.need.signum();
        let behind = place.behind(at) * toward;
        // As far on as leaves it near its time, and never back.
        let least = (behind - far).max(plan.least);
        let mut most = (behind + far).min(plan.need.abs() + plan.rest + far);
        if plan.timed && plan.need.abs() < behind + LANDS * far {
            most = most.max(plan.need.abs() + plan.least);
        }
        if most <= least {
            return None;
        }
        let (low, high) = match toward > 0.0 {
            true => (least, most),
            false => (-most, -least),
        };
        let ways = (libm::floor(low) as i64, libm::ceil(high) as i64);
        let by = libm::round(rate / COARSE).max(1.0) as usize;
        self.fetch(song, fade(song, place), at as i64, ways, by);
        self.best(at, ways.0, by, |by| plan.cost(song, place, at, by))
    }

    /// The same way to go on, to the frame.
    fn closely(
        &mut self,
        song: &impl Wave,
        place: &Place,
        plan: &Plan,
        found: Found,
    ) -> Option<Found> {
        let rate = song.rate();
        let near = libm::ceil(rate / COARSE) as i64;
        let ways = (found.by as i64 - near, found.by as i64 + near);
        let by = libm::ceil(rate / 50_000.0).max(1.0) as usize;
        self.fetch(song, fade(song, place), found.at as i64, ways, by);
        self.best(found.at, ways.0, by, |by| {
            plan.cost(song, place, found.at, by)
        })
    }
}

/// The frames of the song in a splice.
fn fade(song: &impl Wave, place: &Place) -> usize {
    (FADE * song.rate() * place.pace.max(1.0)) as usize
}

/// Where a sound is read that is to be somewhere else in time, and keeps its
/// key on the way there.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Reader {
    /// The frame of the song that is heard next.
    pub at: f64,
    /// The frame that should be.
    pub goal: f64,
    /// Frames of the song read for each frame of sound, and how many it
    /// should move on by: others where it is stretched.
    pub pace: f64,
    pub moves: f64,
    /// It is not stretched: what is left to its goal is mended by the pace alone.
    plain: bool,
    /// The splice it is stretched by that is looked for, and that is heard.
    plan: Option<Plan>,
    splice: Option<Splice>,
}

impl Reader {
    pub(crate) fn new(at: f64) -> Reader {
        Reader {
            at,
            goal: at,
            pace: 1.0,
            moves: 1.0,
            plain: false,
            plan: None,
            splice: None,
        }
    }

    /// Go on from the frame `goal` of the song, read at `pace`, with nothing
    /// left of where it was.
    pub(crate) fn put(&mut self, goal: f64, pace: f64) {
        // On its own frames where it is read as it was made.
        let at = if pace == 1.0 { libm::round(goal) } else { goal };
        *self = Reader {
            goal,
            pace,
            moves: self.moves,
            ..Reader::new(at)
        };
    }

    /// Move by so many frames of the song.
    pub(crate) fn shift(&mut self, by: f64) {
        self.at += by;
        self.goal += by;
        self.plan = None;
    }

    /// Whether what is heard is on its way from one place to another, or is to be.
    pub(crate) fn splices(&self) -> bool {
        self.plan.is_some() || self.splice.is_some()
    }

    /// Fill `out`, [`GO`] frames at the most, with what is heard next, `rate`
    /// of them a second. `read` fills what it is given from a frame of the
    /// song on, at the pace.
    pub(crate) fn make(
        &mut self,
        rate: f64,
        out: &mut [[f32; 2]],
        mut read: impl FnMut(f64, f64, &mut [[f32; 2]]),
    ) {
        read(self.at, self.pace, out);
        self.at += self.pace * out.len() as f64;
        if let Some(splice) = &mut self.splice {
            let mut was = [[0.0; 2]; GO];
            let was = &mut was[..out.len()];
            read(splice.at, self.pace, was);
            splice.at += self.pace * was.len() as f64;
            for (new, was) in out.iter_mut().zip(was) {
                let (old, on) = match splice.done < 1.0 {
                    true => splice.gains(rate),
                    false => (0.0, 1.0),
                };
                *new = [0, 1].map(|n| new[n] * on + was[n] * old);
            }
            self.splice = self.splice.filter(|splice| splice.done < 1.0);
        }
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
    pub(crate) fn look<F, S>(
        &mut self,
        search: &mut Search<F, S>,
        song: &impl Wave,
        edge: Option<f64>,
    ) where
        F: AsRef<[[f32; 2]]> + AsMut<[[f32; 2]]>,
        S: AsRef<[f64]> + AsMut<[f64]>,
    {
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
        song: &impl Wave,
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
        let lock = keylock && can(pace / same);
        let far = match lock {
            true => (3.0 * far(pace / same - 1.0)).max(APART),
            false => NEAR,
        };
        if off.abs() > far * song.rate() {
            return Some((off, if lock { same } else { pace }));
        }
        // What is left of a tempo that was changed is spliced away too.
        let far = off.abs() > NEAR * song.rate();
        self.plain = !(lock && (!plain || far || self.splices()));
        if !self.plain {
            self.pace = same;
            return None;
        }
        self.plan = None;
        // On its own frames it stays on them, a few of them early or late.
        let (whole, near) = (libm::round(self.at), libm::round(self.goal));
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
