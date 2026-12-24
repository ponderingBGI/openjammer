/// Samples the looper holds for its layers and the take being recorded:
/// 64 MiB, made once with the node.
const POOL: usize = 1 << 24;

/// The most layers a loop has.
const MOST_LAYERS: usize = 8;

/// Beats at most this far apart are a clock to keep time to, in seconds.
const BEAT_SECONDS: f32 = 4.0;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

/// How long a mute or a pause takes to fade, in seconds: short enough to
/// land on the beat it was meant for, long enough not to click.
const FADE_SECONDS: f32 = 0.005;

/// Where the loop jumps (round its end, at a layer's edge, on a stop, an
/// undo or a clear), what was heard last fades into what comes, over this
/// long, so a held note does not click there.
const SEAM_SECONDS: f32 = 0.004;

/// A press this long after a take ended by itself was meant to end it, in
/// seconds; in a short loop, a quarter of the way round.
const LATE_SECONDS: f32 = 0.3;

/// Two presses this close mean stop, in seconds; in a short loop, half of
/// the way round.
const TWICE_SECONDS: f32 = 0.5;

/// A round no louder than this (50 dB under full) is one in which nothing
/// was played: recording that goes on by itself keeps none of it.
const NOTHING: f32 = 0.003;

/// What `ahead` is while no beat has come in the first take.
const NO_BEAT_YET: u32 = u32::MAX;

/// How long `level` takes to fall to a third, in seconds: a hit is still
/// seen when the output is read 30 times a second.
const FALL_SECONDS: f32 = 0.06;

/// Frames of a layer given as bytes that are read in one block, so that a
/// long one holds up no block.
const READS: usize = 4096;

/// Two loops whose lengths are this close are as long as each other: a file
/// of a bar is seldom a bar to the frame.
const NEARLY: f64 = 0.02;

/// A transport that plays again this close to where it stood goes on from
/// there, in beats.
const SAME_PLACE: f32 = 0.02;

/// How long a `resume` waits for the layers it plays, in seconds.
const COMING_SECONDS: f32 = 10.0;

/// The most attacks that are known of a layer, and the most hops of its sound
/// they are looked for in: more than the longest loop has at 48 kHz.
const ATTACKS: usize = 4096;
const LOUDS: usize = 1 << 17;

/// Frames of a layer that are listened to in one block, and steps of it that
/// are looked at, so that a long one holds up no block.
const HEARS: usize = 2048;
const LOOKS: usize = 256;

/// How much slower than its first take a loop has room to be recorded at,
/// where eight layers of that fit.
const SLOWER: f64 = 2.5;

/// A layer recorded while the tempo wavers by less than this goes on; past it,
/// it ends.
const WAVERS: f64 = 0.005;

const IDLE: u32 = 0;
const ARMED: u32 = 1;
const RECORDING: u32 = 2;
const PLAYING: u32 = 3;
const OVERDUBBING: u32 = 4;
const STOPPED: u32 = 5;
const PAUSED: u32 = 6;

/// At the next beat, close the first take.
const CLOSE: u32 = 1;
/// And then start a layer.
const THEN_LAYER: u32 = 2;
/// `pending`: the loop stops as soon as the first take has closed.
const THEN_STOP: u32 = 4;

/// The first take was recorded to beats, and began on the first of a bar or
/// has met one.
const COUNTED: u32 = 1;
/// It was recorded to beats, and has met no first beat of a bar so far.
const NO_BAR_YET: u32 = 2;

/// Every layer has a place of its own in `pool`: layer `i` holds `sizes[i]`
/// frames of `channels` samples from `i * room * channels` on. While the
/// first take records, it is written from the start and `at` counts its
/// frames. A layer that is taken away keeps its place and its sound until
/// another take needs the place, so it can come back.
///
/// `length` is how long a round is at the tempo of now. A layer of that size
/// is played as it was recorded. One of another size was recorded at another
/// tempo, and is read by a reader of its own, which keeps its key.
pub struct State {
    pool: [f32; POOL],
    /// Frames each place in `pool` has room for.
    room: u32,
    /// Frames of a round of each layer, where in it the layer starts, and how
    /// many it holds.
    sizes: [u32; MOST_LAYERS],
    starts: [u32; MOST_LAYERS],
    lengths: [u32; MOST_LAYERS],
    /// Which layers there are, a bit for each.
    kept: u32,
    /// Which places hold a whole take of this loop, there or taken away.
    whole: u32,
    /// 1 for a loop whose last layer was taken away. It goes on with nothing
    /// in it, as it was, until another begins: a layer that comes back is
    /// where it would have been.
    cleared: u32,
    /// When each place was last recorded or taken away, counted by `moves`.
    moved: [u32; MOST_LAYERS],
    moves: u32,
    mode: u32,
    channels: u32,
    /// Frames in the loop, 0 until the first take is closed.
    length: u32,
    /// Quarter notes in the loop, 0 when it has no beat, or none is known.
    quarters: f64,
    /// Frames in a quarter note, as was heard last, and quarter notes in the
    /// first take so far.
    quarter: f64,
    counting: f64,
    /// 1 while recording that went on by itself waits for a tempo that stands.
    again: u32,
    /// The play head; during the first take, the frames recorded.
    at: u32,
    /// The part of a frame it is further on than that, once the tempo changed.
    past: f64,
    /// The layer being recorded: its place, where in the loop it started,
    /// and the frames it holds.
    take: u32,
    take_start: u32,
    take_frames: u32,
    /// 1 while recording goes on by itself, round after round, until the
    /// next press.
    rolling: u32,
    /// The loudest sample of the take being recorded.
    loudest: f32,
    /// How loud the sound coming in is, falling back slowly.
    level: f32,
    /// Whether a beat has come, and frames since the last one.
    beaten: u32,
    since_beat: u32,
    /// Frames from the last beat but one to the last, 0 when not known.
    apart: u32,
    /// The frame of the first take that its first beat fell on: 0 for one
    /// begun on a beat, and [`NO_BEAT_YET`] until one comes.
    ahead: u32,
    /// How far after a beat of its own the loop was when a beat came, in
    /// frames, and whether that is known: it stays there, round after round.
    place: f64,
    placed: u32,
    /// How many frames the loop has run ahead of that, or fallen behind. Its
    /// next round makes up for them.
    off: i32,
    /// Whether it just did, so the sound jumps there.
    skipped: u32,
    /// Where the play head goes from the last frame, unless something moves it.
    follows: u32,
    /// Whether the first take was recorded to beats, and the frame of it
    /// that the first beat of a bar fell on.
    counted: u32,
    bar: f64,
    /// 1 while the transport plays, and where it is when the next block
    /// begins, in beats.
    running: u32,
    stood: f32,
    /// 1 from when the transport stands still until the loop is with it
    /// again, and 1 while the loop is held for it.
    away: u32,
    waiting: u32,
    pending: u32,
    /// How far each layer is faded out by its mute: 0 heard, 1 silent.
    quiet: [f32; MOST_LAYERS],
    /// How far the loop is faded out by a pause: 0 heard, 1 silent.
    hush: f32,
    /// 1 while a pause fades the loop out; it holds when the fade ends.
    pausing: u32,
    /// What the loop was doing when it was held.
    held: u32,
    /// 1 while a pause holds a loop that keeps a beat's time: it goes on
    /// round, silent, and records silence, so it stays on the beat.
    keeping: u32,
    /// Frames in which a press only ends the take that has just ended.
    late: u32,
    /// Frames in which one more press stops the loop.
    twice: u32,
    /// Frames left in which a `resume` waits for the first layer, and the
    /// frame the loop would play by now.
    coming: u32,
    coming_at: u32,
    /// What the loop gave last, and what is left of the jump from there.
    last: [f32; 2],
    seam: [f32; 2],
    seam_left: f32,
    /// Which bytes each `layer` input held when it was last looked at, and
    /// which bytes the sound in each place is: 0 for none.
    given: [u32; MOST_LAYERS],
    of: [u32; MOST_LAYERS],
    /// The places a first take was recorded over while they held a file's
    /// sound, and those whose layer went because its bytes did.
    over: u32,
    went: u32,
    /// The place whose bytes are being read, from 1, and the frames read.
    reading: u32,
    read: u32,
    /// Of what is read: the frames of nothing it began with, those it holds
    /// now on end, and the longest stretch of them and the frame behind it.
    lead: u32,
    still: u32,
    longest: u32,
    behind: u32,
    /// Which layers are not played as they were recorded, a bit for each, and
    /// where each of these is read.
    stretched: u32,
    readers: [stretch::Reader; MOST_LAYERS],
    /// How far on the turns are in which the layers look for their next splice.
    turn: u32,
    search: stretch::Search<[[f32; 2]; stretch::ROOM], [f64; stretch::ROOM + 1]>,
    /// The frames the attacks of each layer begin on, how many there are, and
    /// which layers were listened to for them.
    attacks: [[u32; ATTACKS]; MOST_LAYERS],
    found: [u32; MOST_LAYERS],
    listened: u32,
    /// The place that is listened to, from 1, the frames of it that were
    /// heard, and the steps that were made and looked at.
    hearing: u32,
    heard: u32,
    made: u32,
    looked: u32,
    listener: attacks::Listener,
    rises: attacks::Rises,
    /// How loud it is, hop by hop, and how much louder it gets.
    loud: [[f32; 3]; LOUDS],
    louds: u32,
    steps: [[f32; 3]; LOUDS / attacks::STEP],
}

/// A layer as it is stretched: its sound, round and round.
struct Layer<'a> {
    /// A whole round of it.
    samples: &'a [f32],
    channels: usize,
    size: usize,
    start: usize,
    held: usize,
    attacks: &'a [u32],
    rate: f64,
}

impl Layer<'_> {
    /// The frame `at`, less than a round: silence where it holds nothing.
    fn frame(&self, at: usize) -> [f32; 2] {
        let into = if at >= self.start { at - self.start } else { at + self.size - self.start };
        if into >= self.held {
            return [0.0; 2];
        }
        let i = at * self.channels;
        [self.samples[i], self.samples[i + self.channels - 1]]
    }

    /// The round that the frame `at` is in: the frame it begins on.
    fn round(&self, at: f64) -> f64 {
        floor(at / self.size as f64) * self.size as f64
    }

    /// Where it jumps: its beginning, and where the layer starts and ends.
    fn edges(&self) -> [f64; 3] {
        [0, self.start, (self.start + self.held) % self.size].map(|edge| edge as f64)
    }

    /// The next of these behind the frame `at`.
    fn edge(&self, at: f64) -> f64 {
        let (from, size) = (self.round(at), self.size as f64);
        let next = self.edges().map(|edge| {
            let edge = from + edge;
            if edge > at { edge } else { edge + size }
        });
        next.into_iter().fold(f64::INFINITY, f64::min)
    }

    /// Whether one lies between the frame `at` and the one heard before it.
    fn jumps(&self, at: f64, pace: f64) -> bool {
        let into = at - self.round(at);
        self.edges().iter().any(|edge| (0.0..pace).contains(&(into - edge)))
    }

    /// Fill `out` from the frame `at` on, `pace` frames for each. Between two
    /// frames it is on a curve through the four around it.
    fn read(&self, at: f64, pace: f64, out: &mut [[f32; 2]]) {
        for (n, out) in out.iter_mut().enumerate() {
            let at = at + n as f64 * pace;
            let whole = floor(at);
            let mut near = [[0.0; 2]; 4];
            let t = (at - whole) as f32;
            if t == 0.0 {
                stretch::Wave::copy(self, whole as i64, &mut near[..1]);
                *out = near[0];
                continue;
            }
            stretch::Wave::copy(self, whole as i64 - 1, &mut near);
            *out = [0, 1].map(|c| curve(near.map(|frame| frame[c]), t));
        }
    }
}

impl stretch::Wave for Layer<'_> {
    fn rate(&self) -> f64 {
        self.rate
    }

    fn attack(&self, at: f64) -> Option<f64> {
        let round = self.round(at);
        let next = self.attacks.partition_point(|a| round + (*a as f64) < at);
        match self.attacks.get(next) {
            Some(attack) => Some(round + *attack as f64),
            None => self.attacks.first().map(|a| round + (self.size as f64 + *a as f64)),
        }
    }

    fn copy(&self, at: i64, out: &mut [[f32; 2]]) {
        let mut at = at.rem_euclid(self.size as i64) as usize;
        let mut done = 0;
        while done < out.len() {
            // As much as lies in one piece: it holds sound, or it is silent.
            let into = if at >= self.start { at - self.start } else { at + self.size - self.start };
            let sounds = into < self.held;
            let ends = if sounds { self.held } else { self.size } - into;
            let count = ends.min(self.size - at).min(out.len() - done);
            let out = &mut out[done..done + count];
            let samples = &self.samples[at * self.channels..(at + count) * self.channels];
            match self.channels {
                _ if !sounds => out.fill([0.0; 2]),
                1 => out.iter_mut().zip(samples).for_each(|(out, s)| *out = [*s; 2]),
                _ => out.as_flattened_mut().copy_from_slice(samples),
            }
            done += count;
            at = (at + count) % self.size;
        }
    }
}

/// The whole number at or below this one.
fn floor(x: f64) -> f64 {
    let whole = x as i64 as f64;
    whole - (whole > x) as u8 as f64
}

/// Beats to the nearest quarter of one, when they are as near as `off`.
fn whole_beats(beats: f64, off: f64) -> Option<f64> {
    let near = floor(beats * 4.0 + 0.5) / 4.0;
    (near > 0.0 && (beats - near).abs() <= off).then_some(near)
}

impl State {
    /// Take every layer away. Their sound stays until another first take, so
    /// `back` can bring them back.
    fn clear(&mut self) {
        if !matches!(self.doing(), PLAYING | OVERDUBBING | STOPPED) {
            self.let_go();
            return;
        }
        for mode in [&mut self.mode, &mut self.held] {
            if *mode == OVERDUBBING {
                *mode = PLAYING;
            }
        }
        (self.kept, self.cleared) = (0, 1);
        (self.pending, self.rolling, self.late, self.twice) = (0, 0, 0, 0);
        self.again = 0;
    }

    /// Empty the looper, with no loop that goes on.
    fn let_go(&mut self) {
        self.cleared = 0;
        (self.mode, self.kept, self.at, self.pending) = (IDLE, 0, 0, 0);
        (self.pausing, self.keeping, self.rolling, self.waiting) = (0, 0, 0, 0);
        self.again = 0;
    }

    /// Note that something happened to layer `i` now.
    fn touch(&mut self, i: usize) {
        self.moves += 1;
        self.moved[i] = self.moves;
    }

    /// The layer recorded last of the ones there are.
    fn newest(&self) -> Option<usize> {
        (0..MOST_LAYERS)
            .filter(|i| self.kept & (1 << i) != 0)
            .max_by_key(|&i| self.moved[i])
    }

    /// Where the next layer goes: a place never used, or else the one whose
    /// layer was taken away the longest ago.
    fn free(&self) -> Option<usize> {
        if self.length > self.room {
            return None;
        }
        let slot = self.room as usize * self.channels as usize;
        let room = (POOL / slot.max(1)).min(MOST_LAYERS);
        let taken = |i: &usize| self.reading as usize == i + 1;
        let unused = (0..room).find(|i| self.whole & (1 << i) == 0 && !taken(i));
        unused.or_else(|| {
            (0..room)
                .filter(|i| self.kept & (1 << i) == 0 && !taken(i))
                .min_by_key(|&i| self.moved[i])
        })
    }

    /// Take one layer away. The last one to go leaves the looper empty.
    fn drop_layer(&mut self, i: usize) {
        if i < MOST_LAYERS && self.kept & (1 << i) != 0 {
            self.kept &= !(1 << i);
            self.touch(i);
            if self.kept == 0 {
                self.clear();
            }
        }
    }

    /// Bring a layer back that was taken away, if its sound is still there.
    /// The loop is then as it would be had it stayed: where the beat has got
    /// to, held or stopped. With no beat it plays from its beginning, and
    /// where nobody knows its place it waits for the first beat of a bar.
    fn bring_back(&mut self, i: usize, timed: bool) {
        let there = i < MOST_LAYERS && self.whole & !self.kept & (1 << i) != 0;
        if !there || matches!(self.mode, ARMED | RECORDING) {
            return;
        }
        self.kept |= 1 << i;
        self.went &= !(1 << i);
        self.touch(i);
        let cleared = core::mem::take(&mut self.cleared) != 0;
        if self.mode == IDLE && timed {
            (self.held, self.mode, self.at) = (PLAYING, PAUSED, 0);
            (self.waiting, self.away) = (1, 1);
        } else if self.mode == IDLE || (cleared && self.mode == PLAYING && !timed) {
            (self.mode, self.at) = (PLAYING, 0);
        }
    }

    /// Hold the loop: it fades out, and then nothing is heard or recorded
    /// until `play` lets it go on. With no beat to keep, it stands where it
    /// is; with one, it goes on round silent, so it is still on the beat.
    fn pause(&mut self) {
        if self.keeping == 0 && matches!(self.mode, RECORDING | PLAYING | OVERDUBBING) {
            self.pausing = 1;
        }
    }

    /// A pause asked for or held gives way to the trigger that comes next:
    /// the loop goes on as it was, and the trigger acts on that.
    fn go_on(&mut self) {
        (self.pausing, self.keeping, self.waiting) = (0, 0, 0);
        if self.mode == PAUSED {
            self.mode = self.held;
        }
    }

    /// What the loop is doing, or was doing when it was held.
    fn doing(&self) -> u32 {
        if self.mode == PAUSED {
            self.held
        } else {
            self.mode
        }
    }

    fn start_first(&mut self, channels: usize) {
        (
            self.mode,
            self.channels,
            self.at,
            self.length,
            self.pending,
        ) = (RECORDING, channels as u32, 0, 0, 0);
        (self.kept, self.whole, self.loudest) = (0, 0, 0.0);
        for i in 0..MOST_LAYERS {
            self.over |= ((self.of[i] != 0) as u32) << i;
        }
        (self.of, self.reading) = ([0; MOST_LAYERS], 0);
        (self.counted, self.bar, self.ahead) = (0, 0.0, NO_BEAT_YET);
        (self.quarters, self.counting, self.past) = (0.0, 0.0, 0.0);
        (self.listened, self.hearing) = (0, 0);
    }

    /// The loop is new and this long: how much room each layer gets. One that
    /// is recorded when the song is slower is longer.
    fn set_room(&mut self) {
        let each = POOL / MOST_LAYERS / self.channels as usize;
        let slower = (self.length as f64 * SLOWER) as usize;
        self.room = (slower.min(each) as u32).max(self.length);
    }

    /// The sound in a place is another from now on.
    fn unheard(&mut self, i: usize) {
        self.listened &= !(1 << i);
        if self.hearing as usize == i + 1 {
            self.hearing = 0;
        }
    }

    /// The quarter notes in the first take, that is as long as `length`.
    /// None for one that was not recorded to beats.
    fn count_quarters(&self) -> f64 {
        if self.ahead == NO_BEAT_YET || self.quarter == 0.0 {
            return 0.0;
        }
        // As its length says, or, when the tempo moved, as they came.
        let beats = self.length as f64 / self.quarter;
        whole_beats(beats, 2.0 * beats / self.quarter)
            .or_else(|| whole_beats(self.counting, 0.06))
            .unwrap_or(0.0)
    }

    /// The song goes at `quarter` frames for each quarter note now: the loop
    /// is as long as its beats are at that. One of no beat goes its own way.
    fn follow(&mut self, quarter: f64) {
        let stands = (quarter - self.quarter).abs() < 1e-6 * quarter;
        self.quarter = quarter;
        if self.again != 0 && stands {
            self.again = 0;
            if self.mode == PLAYING {
                self.start_layer();
                self.rolling = (self.mode == OVERDUBBING) as u32;
            }
        }
        let loops = !matches!(self.mode, IDLE | ARMED | RECORDING);
        if self.quarters == 0.0 || self.length == 0 || !loops {
            return;
        }
        let wanted = self.quarters * quarter;
        let off = |frames: u32| (frames as f64 - wanted).abs();
        let near = |frames: u32| off(frames) <= 2.0 * self.quarters.max(1.0);
        let own = |frames: u32| {
            (0..MOST_LAYERS).any(|i| self.kept & (1 << i) != 0 && self.sizes[i] == frames)
        };
        if near(self.length) && own(self.length) {
            return;
        }
        // At the tempo of one of its layers that one is played as it is.
        let mut sizes = (0..MOST_LAYERS).filter(|i| self.whole & (1 << i) != 0);
        let size = sizes.find(|&i| near(self.sizes[i])).map(|i| self.sizes[i]);
        let length = match size {
            Some(size) => size,
            None if near(self.length) => return,
            None => (wanted + 0.5).clamp(1.0, POOL as f64) as u32,
        };
        if self.mode == OVERDUBBING {
            // What is recorded is as long as a round was when it began.
            if off(self.length) < WAVERS * wanted {
                return;
            }
            self.commit();
            self.again = core::mem::take(&mut self.rolling);
        }
        let by = length as f64 / self.length as f64;
        let at = (self.at as f64 + self.past) * by;
        self.length = length;
        self.at = (at as u32).min(length - 1);
        self.past = if size.is_some() { 0.0 } else { at - self.at as f64 };
        (self.bar, self.place, self.off) = (self.bar * by, self.place * by, 0);
        self.follows = self.at;
    }

    /// Layer `i` as it is stretched, and what it is read with.
    fn layer(
        &mut self,
        i: usize,
        rate: f64,
    ) -> (
        Layer<'_>,
        &mut stretch::Reader,
        &mut stretch::Search<[[f32; 2]; stretch::ROOM], [f64; stretch::ROOM + 1]>,
    ) {
        let (channels, size) = (self.channels as usize, self.sizes[i] as usize);
        let from = i * self.room as usize * channels;
        let found = match self.listened & (1 << i) {
            0 => 0,
            _ => self.found[i] as usize,
        };
        let layer = Layer {
            samples: &self.pool[from..from + size * channels],
            channels,
            size,
            start: self.starts[i] as usize,
            held: self.lengths[i] as usize,
            attacks: &self.attacks[i][..found],
            rate,
        };
        (layer, &mut self.readers[i], &mut self.search)
    }

    /// See to it that each layer is where the loop is. One of the length of
    /// now plays as it is, once nothing is left of a tempo before. Whether what
    /// is heard jumps. To look for a splice is most of the work, so in `frames`
    /// frames each layer has its turn once every [`stretch::GO`], not all at once.
    fn aim(&mut self, rate: f64, frames: usize) -> bool {
        self.stretched &= self.kept;
        let turn = self.turn as usize;
        self.turn = ((turn + frames) % stretch::GO) as u32;
        let mut jumps = false;
        for i in 0..MOST_LAYERS {
            let (size, bit) = (self.sizes[i], 1 << i);
            let new = self.stretched & bit == 0;
            if self.kept & bit == 0 || (new && size == self.length) {
                continue;
            }
            self.stretched |= bit;
            let moves = size as f64 / self.length as f64;
            let to = (self.at as f64 + self.past) * moves;
            let at = self.at as f64;
            let own = size == self.length;
            let (layer, reader, search) = self.layer(i, rate);
            if new {
                *reader = stretch::Reader::new(0.0);
                reader.put(to, 1.0);
            }
            // The same place in the round it is nearest to.
            let off = to - reader.goal;
            reader.goal += off - layer.round(off + size as f64 / 2.0);
            let left = reader.goal - reader.at;
            if own && !reader.splices() && left.abs() <= 0.002 * rate {
                jumps |= reader.at - layer.round(reader.at) != at;
                self.stretched &= !bit;
                continue;
            }
            if let Some((_, pace)) = reader.tend(&layer, rate, moves, true) {
                reader.put(reader.goal, pace);
                jumps = true;
            }
            let apart = (i * stretch::GO / MOST_LAYERS + stretch::GO - turn) % stretch::GO;
            if apart < frames {
                let edge = layer.edge(reader.at);
                reader.look(search, &layer, Some(edge));
            }
        }
        jumps
    }

    /// The next frame of a layer that is stretched, and whether it jumps.
    fn next(&mut self, i: usize, rate: f64) -> ([f32; 2], bool) {
        let (layer, reader, _) = self.layer(i, rate);
        reader.spliced();
        let jumps = layer.jumps(reader.at, reader.pace);
        let mut out = [[0.0; 2]];
        reader.make(rate, &mut out, |at, pace, out| layer.read(at, pace, out));
        reader.goal += reader.moves;
        (out[0], jumps)
    }

    /// Listen on in a layer nobody listened to yet, for where its attacks
    /// are: they stay whole when it is stretched.
    fn listen(&mut self, rate: f32) {
        if self.hearing == 0 {
            let next = (0..MOST_LAYERS).find(|i| self.whole & !self.listened & (1 << i) != 0);
            let Some(i) = next.filter(|_| self.quarters > 0.0) else {
                return;
            };
            (self.hearing, self.heard, self.louds) = (i as u32 + 1, 0, 0);
            (self.made, self.looked, self.found[i]) = (0, 0, 0);
            self.listener = attacks::Listener::new(rate as u32);
        }
        let i = self.hearing as usize - 1;
        let size = self.sizes[i] as usize;
        let (heard, louds) = (self.heard as usize, self.louds as usize);
        let steps = louds / attacks::STEP;
        if heard < size && louds < LOUDS {
            let (mut listener, mut count) = (self.listener, louds);
            let to = (heard + HEARS).min(size);
            for at in heard..to {
                let [l, r] = self.layer(i, 0.0).0.frame(at);
                if let (_, Some(hop)) = listener.hear((l + r) / 2.0) {
                    if count < LOUDS {
                        self.loud[count] = hop;
                        count += 1;
                    }
                }
            }
            (self.listener, self.louds, self.heard) = (listener, count as u32, to as u32);
        } else if (self.made as usize) < steps {
            if self.made == 0 {
                self.rises = attacks::Rises::new(&self.loud[..louds]);
            }
            let from = self.made as usize;
            for step in from..(from + LOOKS).min(steps) {
                let hops = step * attacks::STEP;
                self.steps[step] = self.rises.step(&self.loud[hops..hops + attacks::STEP]);
                self.made += 1;
            }
        } else if (self.looked as usize) < steps {
            let from = self.looked as usize;
            let (loud, rises) = (&self.loud[..louds], &self.steps[..steps]);
            for step in from..(from + LOOKS).min(steps) {
                self.looked += 1;
                let found = self.found[i] as usize;
                let last = found.checked_sub(1).map(|last| self.attacks[i][last] as f64);
                let attack = attacks::attack(rate as u32, loud, rises, step, last);
                if let Some(attack) = attack.filter(|a| a.counts() && found < ATTACKS) {
                    self.attacks[i][found] = attack.at as u32;
                    self.found[i] += 1;
                }
            }
        } else {
            self.listened |= 1 << i;
            self.hearing = 0;
        }
    }

    /// Frames from the last beat to where the first take is a whole number of
    /// beats long: 0 for one begun on a beat. Nothing before two beats say
    /// how long one is.
    fn whole_at(&self) -> Option<u32> {
        match self.ahead {
            0 | NO_BEAT_YET => Some(0),
            _ if self.apart == 0 => None,
            ahead => Some((self.apart - ahead % self.apart) % self.apart),
        }
    }

    /// Whether what ends the first take has come: it was asked for, or the
    /// take is as long as it should be, to a hair of a beat.
    fn is_due(&self, fixed: u32) -> bool {
        self.pending & CLOSE != 0 || (fixed > 0 && self.at + self.apart / 16 >= fixed)
    }

    /// How many of the beats that come the loop is long: none for one that is
    /// not a whole number of them, and goes its own way.
    fn beats(&mut self) -> Option<f64> {
        let (length, apart) = (self.length as f64, self.apart as f64);
        if self.quarters == 0.0 {
            let beats = floor(length / apart + 0.5);
            if beats < 1.0 || (length - beats * apart).abs() > 2.0 * beats {
                return None;
            }
            // Its beats are the song's: it goes with them from now on.
            if self.quarter > 0.0 {
                let off = 2.0 * beats / self.quarter;
                self.quarters = whole_beats(length / self.quarter, off).unwrap_or(0.0);
            }
            return Some(beats);
        }
        let each = whole_beats(apart / self.quarter, 0.12)?;
        let beats = floor(self.quarters / each + 0.5);
        (beats >= 1.0 && (beats * each - self.quarters).abs() < 0.01).then_some(beats)
    }

    /// A beat came: see how far the loop is from where it was when the beats
    /// before it came. A beat is seldom a whole number of frames long, so a
    /// loop of whole beats would run away from the song a little each round.
    fn keep_time(&mut self) {
        let Some(beats) = self.beats() else {
            self.off = 0;
            return;
        };
        let beat = self.length as f64 / beats;
        let now = (self.at as f64 + self.past) % beat;
        let mut off = now - self.place;
        if off.abs() > beat / 2.0 {
            off -= beat * off.signum();
        }
        // The song went somewhere else: this is its place from now on.
        if self.placed == 0 || off.abs() > beat / 8.0 {
            (self.place, self.placed, off) = (now, 1, 0.0);
        }
        self.off = if off.abs() >= 1.5 { off as i32 } else { 0 };
    }

    /// The loop comes round: from a few frames before its end or after its
    /// beginning when it has to make up for some.
    fn come_round(&mut self) {
        let off = core::mem::take(&mut self.off);
        self.skipped = (off != 0) as u32;
        self.at = (self.length as i32 - off).rem_euclid(self.length as i32) as u32;
    }

    /// End the first take: the loop is as long as what it recorded. A take
    /// that recorded nothing is let go, so no layer plays memory it never
    /// wrote.
    fn close_first(&mut self) {
        if self.at == 0 {
            self.clear();
            return;
        }
        self.length = self.at;
        (self.starts[0], self.lengths[0], self.sizes[0]) = (0, self.length, self.length);
        (self.kept, self.whole) = (1, 1);
        self.set_room();
        self.unheard(0);
        self.quarters = self.count_quarters();
        self.touch(0);
        (self.at, self.mode) = (0, PLAYING);
        if self.pending & THEN_LAYER != 0 {
            self.start_layer();
        }
        if self.pending & THEN_STOP != 0 {
            self.mode = STOPPED;
        }
        self.pending = 0;
    }

    /// Record a layer from the play head on, for one time round the loop.
    /// With no room left, the loop plays on as it is.
    fn start_layer(&mut self) {
        self.mode = PLAYING;
        if let Some(i) = self.free() {
            // What was there is written over: it does not come back.
            self.whole &= !(1 << i);
            self.of[i] = 0;
            (self.mode, self.take) = (OVERDUBBING, i as u32);
            (self.take_start, self.take_frames, self.loudest) = (self.at, 0, 0.0);
            self.sizes[i] = self.length;
            self.unheard(i);
        }
    }

    /// Keep the layer being recorded, however much of the loop it holds. Of
    /// recording that goes on by itself, a round with nothing in it goes.
    fn commit(&mut self) {
        let i = self.take as usize;
        if self.take_frames > 0 && (self.rolling == 0 || self.loudest > NOTHING) {
            (self.starts[i], self.lengths[i]) = (self.take_start, self.take_frames);
            self.kept |= 1 << i;
            self.whole |= 1 << i;
            self.touch(i);
        }
        self.mode = PLAYING;
    }

    /// The end of a take that recording goes on after by itself.
    fn next_round(&mut self) {
        if self.rolling != 0 {
            self.start_layer();
            self.rolling = (self.mode == OVERDUBBING) as u32;
        }
    }

    fn record(&mut self, timed: bool, channels: usize) {
        match self.mode {
            IDLE if timed => self.mode = ARMED,
            IDLE => self.start_first(channels),
            RECORDING if timed => self.pending |= CLOSE | THEN_LAYER,
            RECORDING => {
                self.pending |= THEN_LAYER;
                self.close_first();
            }
            PLAYING => self.start_layer(),
            OVERDUBBING => {
                self.commit();
                self.start_layer();
            }
            STOPPED => {
                self.at = 0;
                self.start_layer();
            }
            _ => {}
        }
    }

    fn stop(&mut self, timed: bool) {
        self.again = 0;
        match self.mode {
            ARMED => self.mode = IDLE,
            // A stop takes back a layer a record asked to follow.
            RECORDING if timed => self.pending = CLOSE,
            RECORDING => {
                self.pending = CLOSE;
                self.close_first();
            }
            OVERDUBBING => self.commit(),
            PLAYING => (self.mode, self.at) = (STOPPED, 0),
            _ => {}
        }
    }

    /// Whether recording that goes on by itself has heard nothing so far: a
    /// first take then begins again.
    fn nothing_yet(&self) -> bool {
        self.rolling != 0 && self.loudest <= NOTHING
    }

    fn play(&mut self, timed: bool) {
        self.again = 0;
        // Play goes on from where a pause held the loop, or takes the pause back.
        if self.pausing != 0 || self.keeping != 0 || self.mode == PAUSED {
            self.go_on();
            return;
        }
        match self.mode {
            RECORDING | OVERDUBBING => self.stop(timed),
            PLAYING | STOPPED => (self.mode, self.at) = (PLAYING, 0),
            _ => {}
        }
    }

    /// Play on from where the loop would be by now, once there is one that
    /// stands stopped: its layers may still be on their way.
    fn come_back(&mut self) -> bool {
        let waits = self.mode == PAUSED && self.waiting != 0;
        let there = (self.mode == STOPPED || waits) && self.length > 0;
        if there {
            (self.mode, self.at) = (PLAYING, self.coming_at % self.length);
            // It is where it belongs in the song already.
            (self.away, self.waiting, self.coming) = (0, 0, 0);
        } else {
            self.coming -= 1;
            self.coming_at = self.coming_at.wrapping_add(1);
        }
        there
    }

    /// A take has ended by itself, all the way round or at its length.
    fn ended(&mut self, rate: f32) {
        self.late = ((LATE_SECONDS * rate) as u32).min(self.length / 4);
    }

    /// What is heard of the loop: a trigger that changes it makes a jump.
    fn heard(&self) -> (bool, u32, u32) {
        let looping = matches!(self.mode, PLAYING | OVERDUBBING);
        (looping, self.kept, self.at)
    }

    /// Whether the loop jumps at the frame it plays now: its start, or the
    /// first or last frame of a layer that is played as it is.
    fn at_an_edge(&self) -> bool {
        self.at == 0
            || (0..MOST_LAYERS).any(|i| {
                if self.kept & !self.stretched & (1 << i) == 0 {
                    return false;
                }
                let into = (self.at + self.length - self.starts[i]) % self.length;
                into == 0 || into == self.lengths[i]
            })
    }

    /// The one pedal: whatever a player means next, or stop when it is
    /// pressed twice, without the layer that the first of the two began.
    fn press(&mut self, timed: bool, channels: usize, rate: f32) {
        if core::mem::take(&mut self.twice) != 0 {
            match self.mode {
                // The take still waits for its beat, and the stop with it.
                RECORDING => self.pending |= THEN_STOP,
                PLAYING | OVERDUBBING => {
                    (self.mode, self.rolling, self.late) = (PLAYING, 0, 0);
                    self.stop(timed);
                }
                _ => {}
            }
            return;
        }
        // One that begins the first take, or lets a held loop go on, is not
        // the first of two.
        let held = self.pausing != 0 || self.keeping != 0;
        let first = !held && matches!(self.mode, PLAYING | RECORDING | OVERDUBBING);
        self.step(timed, channels);
        if first {
            let around = if self.mode == RECORDING { self.at } else { self.length };
            self.twice = ((TWICE_SECONDS * rate) as u32).min(around / 2);
        }
    }

    /// What one press does. Recording it starts goes on, a layer each time
    /// round, until the next.
    fn step(&mut self, timed: bool, channels: usize) {
        if core::mem::take(&mut self.late) != 0 {
            // It was meant to end the take that has just ended by itself.
            if self.mode == OVERDUBBING && self.rolling != 0 {
                (self.mode, self.rolling) = (PLAYING, 0);
            }
            if self.mode == PLAYING {
                return;
            }
        }
        if self.pausing != 0 || self.keeping != 0 || self.mode == PAUSED {
            self.go_on();
            return;
        }
        match self.mode {
            IDLE | PLAYING => {
                self.record(timed, channels);
                self.rolling = (self.mode != PLAYING) as u32;
            }
            STOPPED => self.play(timed),
            _ => {
                self.stop(timed);
                self.rolling = 0;
            }
        }
    }

    fn undo(&mut self) {
        match self.mode {
            ARMED | RECORDING => self.clear(),
            OVERDUBBING => self.mode = PLAYING,
            PLAYING | STOPPED => {
                if let Some(i) = self.newest() {
                    self.drop_layer(i);
                }
            }
            _ => {}
        }
    }

    /// The transport stands still, and the loop with it. What was being
    /// recorded is kept up to here, in a loop of whole beats. Whether what
    /// is heard of the loop changes.
    fn stand_still(&mut self) -> bool {
        let before = self.heard();
        match self.mode {
            ARMED => self.clear(),
            RECORDING if self.at == 0 || self.nothing_yet() => self.clear(),
            RECORDING => {
                let held = self.at;
                if self.counted != 0 && self.apart > self.since_beat {
                    let whole = self.whole_at().unwrap_or(0);
                    let gone = whole == 0 || whole < self.since_beat;
                    let more = whole + self.apart * gone as u32 - self.since_beat;
                    self.at += more;
                    if self.quarter > 0.0 {
                        self.counting += more as f64 / self.quarter;
                    }
                }
                self.pending = 0;
                self.close_first();
                (self.lengths[0], self.at) = (held, held % self.length);
            }
            OVERDUBBING => self.commit(),
            _ => {}
        }
        if self.mode == PLAYING {
            (self.held, self.mode) = (PLAYING, PAUSED);
            // A pause that was just asked for holds it, not the transport.
            self.waiting = (core::mem::take(&mut self.pausing) == 0) as u32;
        }
        (self.rolling, self.beaten, self.apart, self.away) = (0, 0, 0, 1);
        self.again = 0;
        self.coming = 0;
        self.heard() != before
    }

    /// The transport plays again: a loop held for it goes on from where it
    /// is, or else from its first bar line. One recorded to the beat that a
    /// player let go on alone comes back to it there. Whether the loop jumps.
    fn join(&mut self, from_here: bool) -> bool {
        let waited = core::mem::take(&mut self.waiting) != 0;
        if waited {
            self.mode = self.held;
        }
        self.away = 0;
        let again = !from_here && (waited || (self.counted != 0 && self.mode == PLAYING));
        if again {
            self.at = (self.bar + 0.5) as u32 % self.length.max(1);
        }
        waited || again
    }

    /// What a beat starts. `number` is its number in the bar.
    fn beat(&mut self, channels: usize, number: u32) {
        if self.mode == RECORDING && self.ahead == NO_BEAT_YET {
            (self.ahead, self.counted) = (self.at, NO_BAR_YET);
        }
        if self.mode == RECORDING && self.counted == NO_BAR_YET && number == 1 {
            (self.counted, self.bar) = (COUNTED, self.at as f64);
        }
        if self.mode == ARMED {
            self.start_first(channels);
            self.ahead = 0;
            self.counted = if number == 1 { COUNTED } else { NO_BAR_YET };
        }
    }
}

fn word(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 4) {
        Some(b) => u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        None => 0,
    }
}

fn half(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 2) {
        Some(b) => u16::from_le_bytes([b[0], b[1]]) as u32,
        None => 0,
    }
}

/// A number that tells bytes apart, from their length and some of them all
/// the way along. 0 is no bytes.
fn print_of(bytes: &[u8]) -> u32 {
    const PARTS: usize = 128;
    if bytes.is_empty() {
        return 0;
    }
    let mut hash = 0x811c_9dc5u32 ^ bytes.len() as u32;
    for i in 0..PARTS {
        let at = (bytes.len() as u64 * i as u64 / PARTS as u64) as usize;
        hash = (hash.rotate_left(5) ^ word(bytes, at)).wrapping_mul(0x0100_0193);
    }
    hash.max(1)
}

/// The sound of a WAV file, as `audio.sample` reads one.
struct Wav<'a> {
    data: &'a [u8],
    frames: usize,
    channels: usize,
    rate: f32,
    /// Four-byte floats; otherwise 16-bit whole numbers.
    float: bool,
    /// Quarter notes in it, as a loop's file says, or 0.
    quarters: f64,
}

/// The quarter notes an `acid` chunk gives a sound that lasts so long: by its
/// tempo, which tells parts of a beat too, or else as many as it says.
fn quarters(chunk: &[u8], seconds: f64) -> f64 {
    let (flags, count) = (word(chunk, 0), word(chunk, 12) as f64);
    let tempo = f32::from_bits(word(chunk, 20)) as f64;
    // One that is no loop goes at no tempo.
    if chunk.len() < 24 || flags & 1 != 0 || count > 4096.0 {
        return 0.0;
    }
    let beats = whole_beats(tempo * seconds / 60.0, 0.02);
    beats.filter(|beats| (beats - count).abs() < 1.0).unwrap_or(count)
}

/// Read the chunks of a RIFF WAVE file. Nothing for anything else, for a
/// format this kind does not play, and for a file with no sound in it.
fn wav(bytes: &[u8]) -> Option<Wav<'_>> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let (mut format, mut channels, mut rate, mut bits) = (0, 0, 0, 0);
    let (mut found, mut acid): (Option<Wav>, &[u8]) = (None, &[]);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = word(bytes, at + 4) as usize;
        let body = at + 8;
        match bytes.get(at..at + 4)? {
            b"fmt " => {
                format = half(bytes, body);
                channels = half(bytes, body + 2) as usize;
                rate = word(bytes, body + 4);
                bits = half(bytes, body + 14);
                // WAVE_FORMAT_EXTENSIBLE names the format in its sub-format.
                if format == 0xFFFE {
                    format = half(bytes, body + 24);
                }
            }
            b"data" => {
                let float = match (format, bits) {
                    (1, 16) => false,
                    (3, 32) => true,
                    _ => return None,
                };
                let size = size.min(bytes.len() - body);
                let width = if float { 4 } else { 2 };
                let frames = size / (width * channels.max(1));
                if frames == 0 || channels == 0 || rate == 0 {
                    return None;
                }
                found.get_or_insert(Wav {
                    data: &bytes[body..body + size],
                    frames,
                    channels,
                    rate: rate as f32,
                    float,
                    quarters: 0.0,
                });
            }
            b"acid" => acid = bytes.get(body..body.saturating_add(size)).unwrap_or(&[]),
            _ => {}
        }
        let next = body.checked_add(size).and_then(|at| at.checked_add(size & 1));
        at = next.unwrap_or(bytes.len());
    }
    let mut wav = found?;
    wav.quarters = quarters(acid, wav.frames as f64 / wav.rate as f64);
    Some(wav)
}

/// Between the second and the third of four samples, `t` of the way, on a curve
/// through all of them.
fn curve([before, a, b, after]: [f32; 4], t: f32) -> f32 {
    let (c1, c2) = (0.5 * (b - before), before - 2.5 * a + 2.0 * b - 0.5 * after);
    let c3 = 0.5 * (after - before) + 1.5 * (a - b);
    ((c3 * t + c2) * t + c1) * t + a
}

impl Wav<'_> {
    /// One sample of one channel. Past the end is silence.
    fn sample(&self, frame: usize, channel: usize) -> f32 {
        if frame >= self.frames {
            return 0.0;
        }
        let index = frame * self.channels + channel.min(self.channels - 1);
        if self.float {
            let v = f32::from_bits(word(self.data, index * 4));
            if v.is_finite() { v.clamp(-LOUDEST, LOUDEST) } else { 0.0 }
        } else {
            half(self.data, index * 2) as u16 as i16 as f32 / 32768.0
        }
    }

    /// The sound between two frames, on a curve through the four around it.
    fn between(&self, at: f64, channel: usize) -> f32 {
        let whole = at as usize;
        let t = (at - whole as f64) as f32;
        if t == 0.0 {
            return self.sample(whole, channel);
        }
        let near = [whole.saturating_sub(1), whole, whole + 1, whole + 2];
        curve(near.map(|frame| self.sample(frame, channel)), t)
    }

    /// How many frames it lasts at another rate.
    fn lasts(&self, rate: f32) -> f64 {
        self.frames as f64 * rate as f64 / self.rate as f64
    }
}

impl State {
    /// Look at the `layer` inputs: bytes that are new become the layer of
    /// that place, a few frames a block, and bytes that are gone take the
    /// layer they gave with them. Whether the loop jumps for it.
    fn look(&mut self, p: &Ports, timed: bool) -> bool {
        let ports = [
            IN_LAYER1, IN_LAYER2, IN_LAYER3, IN_LAYER4, IN_LAYER5, IN_LAYER6, IN_LAYER7, IN_LAYER8,
        ];
        let before = self.heard();
        for (i, port) in ports.into_iter().enumerate() {
            let bytes = p.bytes(port);
            let print = print_of(bytes);
            let reading = self.reading as usize == i + 1;
            if print == self.given[i] {
                if reading {
                    match wav(bytes) {
                        Some(wav) => self.read_on(i, &wav, p.sample_rate),
                        None => self.reading = 0,
                    }
                }
                continue;
            }
            // Whoever plays now goes first, and one place after another.
            let busy = matches!(self.mode, ARMED | RECORDING) || (self.reading != 0 && !reading);
            if busy && print != 0 {
                continue;
            }
            self.given[i] = print;
            self.over &= !(1 << i);
            if reading {
                self.reading = 0;
            }
            if print == 0 {
                if core::mem::take(&mut self.of[i]) != 0 {
                    self.went |= self.kept & (1 << i);
                    self.drop_layer(i);
                }
                continue;
            }
            let Some(wav) = wav(bytes) else {
                continue;
            };
            if self.holds(i, &wav, p.sample_rate) {
                // The bytes a layer was kept as: it stays as it is.
                self.of[i] = print;
                if self.went & (1 << i) != 0 {
                    self.bring_back(i, timed);
                }
            } else {
                self.start_reading(i, &wav, p);
            }
        }
        self.heard() != before
    }

    /// Whether the bytes given for a place are not what is there any more:
    /// their layer was taken away, or another was recorded in its place.
    /// Not so while they wait to be read, or when they are no sound.
    fn is_old(&self, i: usize) -> bool {
        let (given, of) = (self.given[i], self.of[i]);
        let mine = given != 0 && given == of;
        let there = self.kept & (1 << i) != 0;
        self.over & (1 << i) != 0 || (given != 0 && there != mine)
    }

    /// Whether the layer in a place is this very sound.
    fn holds(&self, i: usize, wav: &Wav, rate: f32) -> bool {
        const PARTS: usize = 512;
        let channels = self.channels as usize;
        let length = self.sizes[i] as usize;
        if self.whole & (1 << i) == 0
            || (wav.frames, wav.channels, wav.float) != (length, channels, true)
            || wav.rate != rate
        {
            return false;
        }
        (0..PARTS).all(|part| {
            let at = (length as u64 * part as u64 / PARTS as u64) as usize;
            let into = (at + length - self.starts[i] as usize) % length;
            let mine = match into < self.lengths[i] as usize {
                true => self.pool[(i * self.room as usize + at) * channels],
                false => 0.0,
            };
            wav.sample(at, 0) == mine
        })
    }

    /// Begin to read a file into a place. Alone, it says how long the loop
    /// is; over others it is as long as they are.
    fn start_reading(&mut self, i: usize, wav: &Wav, p: &Ports) {
        let rate = p.sample_rate;
        if self.mode == OVERDUBBING && self.take as usize == i {
            (self.mode, self.rolling) = (PLAYING, 0);
        }
        self.kept &= !(1 << i);
        if self.kept == 0 {
            if self.cleared != 0 {
                self.let_go();
            }
            if self.mode == OVERDUBBING {
                (self.mode, self.rolling) = (PLAYING, 0);
            }
            self.channels = wav.channels.min(2) as u32;
            let most = POOL / 2 / self.channels as usize;
            let frames = (wav.lasts(rate) + 0.5) as usize;
            self.length = frames.clamp(1, most) as u32;
            (self.whole, self.of, self.at) = (0, [0; MOST_LAYERS], 0);
            (self.counted, self.bar) = (0, 0.0);
            (self.quarters, self.past) = (wav.quarters, 0.0);
            (self.listened, self.hearing) = (0, 0);
            self.set_room();
        }
        self.whole &= !(1 << i);
        self.unheard(i);
        // One of a tempo of its own goes round in the loop's beats, and is
        // played at the tempo of now.
        let rounds = floor(self.quarters / wav.quarters.max(0.25) + 0.5).max(1.0);
        let size = (wav.lasts(rate) * rounds + 0.5) as u32;
        let beats = wav.quarters > 0.0 && rounds * wav.quarters == self.quarters;
        self.sizes[i] = if beats && size <= self.room { size } else { self.length };
        if self.sizes[i] > self.room {
            return;
        }
        let slot = self.room as usize * self.channels as usize;
        if (i + 1) * slot > POOL {
            return;
        }
        // It can be played from now on, and starts when someone plays it, or
        // with the transport.
        if self.mode == IDLE {
            (self.mode, self.at) = (STOPPED, 0);
            if p.value(IN_WAITS) >= 0.5 {
                (self.held, self.mode) = (PLAYING, PAUSED);
                (self.waiting, self.away) = (1, 1);
            }
        }
        (self.reading, self.read) = (i as u32 + 1, 0);
        (self.lead, self.still, self.longest, self.behind) = (0, 0, 0, 0);
    }

    /// A stretch of nothing ended where sound begins again, at `frame`.
    fn stretch(&mut self, frame: u32) {
        let still = core::mem::take(&mut self.still);
        if still == frame {
            self.lead = still;
        }
        if still > self.longest {
            (self.longest, self.behind) = (still, frame);
        }
    }

    /// Read the next frames. A file shorter than the loop goes round in it
    /// when it fits a whole number of times, and else is followed by
    /// silence; a longer one is cut where the loop ends.
    fn read_on(&mut self, i: usize, wav: &Wav, rate: f32) {
        let (length, channels) = (self.sizes[i] as usize, self.channels as usize);
        let place = i * self.room as usize;
        let lasts = wav.lasts(rate);
        let times = ((length as f64 / lasts + 0.5) as usize).max(1);
        let every = length as f64 / times as f64;
        let off = every / lasts - 1.0;
        let round = times > 1 && off < NEARLY && off > -NEARLY;
        let step = wav.rate as f64 / rate as f64;
        let from = self.read as usize;
        let to = (from + READS).min(length);
        for frame in from..to {
            let mut at = frame as f64;
            if round {
                at -= (at / every) as usize as f64 * every;
            }
            // Frame for frame where nothing has to be worked out between.
            let at = if wav.rate == rate { (at as usize) as f64 } else { at * step };
            let mut still = true;
            for c in 0..channels {
                let s = wav.between(at, c);
                still &= s == 0.0;
                self.pool[(place + frame) * channels + c] = s;
            }
            if still {
                self.still += 1;
            } else {
                self.stretch(frame as u32);
            }
        }
        self.read = to as u32;
        if to == length {
            self.reading = 0;
            // A layer that holds a part of the loop is silent in the rest. It
            // starts and ends where that does, so it fades there as it did.
            if self.still < self.sizes[i] {
                let still = self.still + self.lead;
                if still > self.longest {
                    (self.longest, self.behind) = (still, self.lead);
                }
            }
            (self.starts[i], self.lengths[i]) = (self.behind, self.sizes[i] - self.longest);
            self.kept |= 1 << i;
            self.whole |= 1 << i;
            self.of[i] = self.given[i];
            self.touch(i);
        }
    }
}

/// Layer `number` from 0, once round the loop, for whoever keeps it.
pub fn sound(state: &State, number: usize) -> Option<Sound<'_>> {
    if number >= MOST_LAYERS || state.kept & (1 << number) == 0 {
        return None;
    }
    let channels = state.channels as usize;
    let from = number * state.room as usize * channels;
    let samples = state.sizes[number] as usize * channels;
    Some(Sound {
        samples: &state.pool[from..from + samples],
        channels,
        from: state.starts[number] as usize,
        held: state.lengths[number] as usize,
        mark: state.moved[number],
    })
}

/// How many quarter notes a layer has: all of them as many as the loop.
pub fn beats(state: &State, _: usize) -> f32 {
    state.quarters as f32
}

pub fn process(state: &mut State, p: &Ports) {
    let rate = p.sample_rate;
    let beat_frames = (BEAT_SECONDS * rate) as u32;
    let mut arrived = state.look(p, state.beaten != 0 && state.since_beat < beat_frames);
    let playing = p.value(IN_PLAYING) >= 0.5;
    let position = p.value(IN_POSITION);
    if state.running != 0 && !playing {
        arrived |= state.stand_still();
    }
    let same_place = state.waiting != 0 && (position - state.stood).abs() < SAME_PLACE;
    if playing {
        if state.running == 0 && same_place {
            arrived |= state.join(true);
        }
        state.stood = position + p.frames as f32 * p.value(IN_BPM) / (60.0 * rate);
    }
    state.running = playing as u32;
    // How long a quarter note is: as the transport says, or as long as the
    // beats are apart that come from elsewhere.
    let timed = state.beaten != 0 && state.since_beat < beat_frames;
    let quarter = match playing {
        true => 60.0 * rate as f64 / p.value(IN_BPM).max(1.0) as f64,
        false if timed => state.apart as f64,
        false => 0.0,
    };
    if quarter > 0.0 {
        state.follow(quarter);
    }
    state.listen(rate);
    let length = p.value(IN_LENGTH);
    let fixed = if length > 0.0 {
        ((length * rate + 0.5) as u32).max(1)
    } else {
        0
    };
    let (wet, dry) = (p.value(IN_WET), p.value(IN_DRY));
    let ins = p.channels(IN_AUDIO).min(2);
    let outs = p.channels(OUT_AUDIO).min(2);
    let step = 1.0 / (FADE_SECONDS * rate).max(1.0);
    let mutes = [
        IN_MUTE1, IN_MUTE2, IN_MUTE3, IN_MUTE4, IN_MUTE5, IN_MUTE6, IN_MUTE7, IN_MUTE8,
    ];
    let mut muted = [false; MOST_LAYERS];
    for (muted, port) in muted.iter_mut().zip(mutes) {
        *muted = p.value(port) >= 0.5;
    }
    // The ports a trigger can come on, in the order that triggers on one
    // frame act in.
    let ports = [
        IN_CLEAR, IN_UNDO, IN_DROP, IN_BACK, IN_STOP, IN_PAUSE, IN_PLAY, IN_PRESS, IN_RECORD,
    ];
    let mut next = [0usize; 9];
    let resumes = p.events(IN_RESUME);
    let mut next_resume = 0;
    let fall = 1.0 - 1.0 / (FALL_SECONDS * rate).max(1.0);
    let mut next_beat = 0;
    let beats = p.events(IN_BEAT);
    let seam_step = 1.0 / (SEAM_SECONDS * rate).max(1.0);
    for frame in 0..p.frames {
        // Whether the loop jumps here.
        let mut jumps = core::mem::take(&mut arrived);
        state.late = state.late.saturating_sub(1);
        state.twice = state.twice.saturating_sub(1);
        let timed = state.beaten != 0 && state.since_beat < beat_frames;
        for (port, next) in ports.iter().zip(next.iter_mut()) {
            let events = p.events(*port);
            while *next < events.len() && events[*next].frame as usize <= frame {
                // Whoever plays it now decides what it does.
                state.coming = 0;
                // A layer is named by its number, from 1.
                let named = (events[*next].value() + 0.5) as usize;
                *next += 1;
                if state.cleared != 0 {
                    // Nothing is there but what may come back.
                    match *port {
                        IN_PRESS | IN_RECORD => state.let_go(),
                        IN_BACK => {}
                        _ => continue,
                    }
                }
                // A pause has a fade of its own; one for the transport has none.
                let paused = state.mode == PAUSED && state.waiting == 0;
                let before = state.heard();
                match *port {
                    IN_CLEAR => state.clear(),
                    IN_PAUSE => state.pause(),
                    IN_DROP => state.drop_layer(named.wrapping_sub(1)),
                    IN_BACK => state.bring_back(named.wrapping_sub(1), timed),
                    IN_PLAY => state.play(timed),
                    IN_PRESS => state.press(timed, ins, rate),
                    _ => {
                        state.twice = 0;
                        state.go_on();
                        state.rolling = 0;
                        match *port {
                            IN_UNDO => state.undo(),
                            IN_STOP => state.stop(timed),
                            _ => state.record(timed, ins),
                        }
                    }
                }
                jumps |= !paused && state.heard() != before;
            }
        }
        while next_resume < resumes.len() && resumes[next_resume].frame as usize <= frame {
            state.coming = (COMING_SECONDS * rate) as u32;
            state.coming_at = (resumes[next_resume].value().max(0.0) * rate + 0.5) as u32;
            next_resume += 1;
        }
        if state.coming != 0 {
            jumps |= state.come_back();
        }
        // The number in its bar of the beat that comes here.
        let mut beat = None;
        while next_beat < beats.len() && beats[next_beat].frame as usize <= frame {
            beat = Some((beats[next_beat].value() + 0.5) as u32);
            next_beat += 1;
        }
        if let Some(number) = beat {
            // The transport began within this block: `playing` says so in the next.
            let from_here = same_place && !playing;
            if state.away != 0 && (from_here || number == 1) {
                jumps |= state.join(from_here);
            }
            state.apart = if timed { state.since_beat } else { 0 };
            (state.beaten, state.since_beat) = (1, 0);
            state.beat(ins, number);
        } else if !timed {
            // With no clock to wait for, nothing waits.
            match state.mode {
                ARMED => state.start_first(ins),
                RECORDING if state.pending & CLOSE != 0 => state.close_first(),
                _ => {}
            }
        }
        // The first take ends when it is a whole number of beats long.
        let on_time = beat.is_some() || timed;
        let whole = on_time && state.mode == RECORDING && state.at > 0;
        if whole && state.whole_at() == Some(state.since_beat) && state.is_due(fixed) {
            let by_itself = state.pending & CLOSE == 0;
            if by_itself && state.nothing_yet() {
                // It begins again here.
                (state.at, state.ahead, state.bar) = (0, 0, 0.0);
                state.counting = 0.0;
                state.counted = if beat == Some(1) { COUNTED } else { NO_BAR_YET };
                if beat.is_none() {
                    (state.ahead, state.counted) = (NO_BEAT_YET, 0);
                }
            } else {
                state.close_first();
                if by_itself && state.mode == PLAYING {
                    state.next_round();
                    state.ended(rate);
                }
            }
        }
        let looping = matches!(state.mode, PLAYING | OVERDUBBING);
        let moved = !looping || state.at != state.follows;
        if moved {
            (state.placed, state.off) = (0, 0);
        }
        if looping && beat.is_some() && state.apart > 0 {
            state.keep_time();
        }
        state.since_beat = state.since_beat.saturating_add(1);
        // The first take ends at its length, unless a beat ends it, and
        // always when half the room is used.
        if state.mode == RECORDING {
            let most = (POOL / 2 / state.channels as usize) as u32;
            let due = fixed > 0 && state.at >= fixed && !timed;
            if due && state.nothing_yet() {
                (state.at, state.counting) = (0, 0.0);
            } else if due || state.at >= most {
                state.close_first();
                if state.mode == PLAYING {
                    state.next_round();
                }
                state.ended(rate);
            }
        }

        // Each mute and a pause fade in or out, a step a frame. A pause holds
        // once its fade is done.
        for (quiet, muted) in state.quiet.iter_mut().zip(muted) {
            *quiet = if muted {
                (*quiet + step).min(1.0)
            } else {
                (*quiet - step).max(0.0)
            };
        }
        if state.pausing != 0 {
            state.hush = (state.hush + step).min(1.0);
            if state.hush >= 1.0 {
                state.pausing = 0;
                // A loop on the beat keeps its time while held: what is
                // recorded of it stays a whole number of beats long.
                if timed {
                    state.keeping = 1;
                } else {
                    (state.held, state.mode) = (state.mode, PAUSED);
                }
            }
        } else if state.mode != PAUSED && state.keeping == 0 {
            state.hush = (state.hush - step).max(0.0);
        }

        let mut x = [0.0f32; 2];
        for (c, x) in x.iter_mut().enumerate().take(ins) {
            let s = p.input_channel(IN_AUDIO, c)[frame];
            *x = if s.is_nan() {
                0.0
            } else {
                s.clamp(-LOUDEST, LOUDEST)
            };
        }
        let channels = state.channels.max(1) as usize;
        let looping = state.mode == PLAYING || state.mode == OVERDUBBING;
        let slot = state.room as usize * channels;
        jumps |= core::mem::take(&mut state.skipped) != 0;
        // What each layer that is stretched gives.
        let mut others = [[0.0f32; 2]; MOST_LAYERS];
        if !looping || moved {
            state.stretched = 0;
        }
        if looping {
            if jumps || moved || frame % stretch::GO == 0 {
                let frames = if frame % stretch::GO == 0 { p.frames - frame } else { 0 };
                jumps |= state.aim(rate as f64, frames.min(stretch::GO));
            }
            for i in 0..MOST_LAYERS {
                if state.stretched & (1 << i) != 0 {
                    let (sound, jumped) = state.next(i, rate as f64);
                    others[i] = sound;
                    jumps |= jumped;
                }
            }
        }
        jumps |= looping && state.at_an_edge();
        if jumps {
            state.seam_left = 1.0;
        }
        for c in 0..outs {
            let mut sum = 0.0f32;
            if looping {
                for i in 0..MOST_LAYERS {
                    if state.kept & (1 << i) == 0 {
                        continue;
                    }
                    if state.stretched & (1 << i) != 0 {
                        let [l, r] = others[i];
                        let s = if outs == 1 { 0.5 * (l + r) } else { others[i][c] };
                        sum += s * (1.0 - state.quiet[i]);
                        continue;
                    }
                    let into = (state.at + state.length - state.starts[i]) % state.length;
                    if into < state.lengths[i] && state.quiet[i] < 1.0 {
                        let at = i * slot + state.at as usize * channels;
                        let s = match (outs, channels) {
                            (1, 2) => 0.5 * (state.pool[at] + state.pool[at + 1]),
                            _ => state.pool[at + c.min(channels - 1)],
                        };
                        sum += s * (1.0 - state.quiet[i]);
                    }
                }
            }
            if jumps {
                state.seam[c] = state.last[c] - sum;
            }
            sum += state.seam[c] * state.seam_left;
            state.last[c] = sum;
            p.output_channel(OUT_AUDIO, c)[frame] =
                x[c.min(ins - 1)] * dry + sum * wet * (1.0 - state.hush);
        }

        state.seam_left = (state.seam_left - seam_step).max(0.0);

        // A loop held on the beat records silence: nothing that comes in.
        let take = if state.keeping != 0 { [0.0; 2] } else { x };
        let loud = x[0].abs().max(x[1].abs());
        state.level = loud.max(state.level * fall);
        if state.keeping == 0 {
            state.loudest = state.loudest.max(loud);
        }
        match state.mode {
            RECORDING => {
                let at = state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = take[c.min(ins - 1)];
                }
                state.at += 1;
                if quarter > 0.0 {
                    state.counting += 1.0 / quarter;
                }
            }
            OVERDUBBING => {
                let at = state.take as usize * slot + state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = take[c.min(ins - 1)];
                }
                state.at = (state.at + 1) % state.length;
                state.take_frames += 1;
                if state.take_frames >= state.length {
                    state.commit();
                    state.next_round();
                    state.ended(rate);
                }
            }
            PLAYING => {
                state.at += 1;
                if state.at >= state.length {
                    state.come_round();
                }
            }
            _ => {}
        }
        state.follows = state.at;
    }

    let length = state.length as f32 / rate;
    let empty = state.cleared != 0;
    let (position, seconds) = match state.doing() {
        _ if empty => (0.0, 0.0),
        RECORDING => (0.0, state.at as f32 / rate),
        IDLE | ARMED => (0.0, 0.0),
        _ if state.length > 0 => (state.at as f32 / state.length as f32, length),
        _ => (0.0, 0.0),
    };
    let shown = match state.keeping {
        _ if empty => IDLE,
        0 => state.mode,
        _ => PAUSED,
    };
    let old = (0..MOST_LAYERS).filter(|&i| state.is_old(i));
    p.set(OUT_STATE, shown as f32);
    p.set(OUT_LAYERS, state.kept.count_ones() as f32);
    p.set(OUT_KEPT, state.kept as f32);
    p.set(OUT_OLD, old.map(|i| 1 << i).sum::<u32>() as f32);
    p.set(OUT_POSITION, position);
    p.set(OUT_LOOP, seconds);
    p.set(OUT_LEVEL, state.level.min(1.0));
    let plays = matches!(shown, PLAYING | OVERDUBBING) && state.pausing == 0;
    p.set(OUT_RESUME, if plays { state.at as f32 / rate } else { -1.0 });
}
