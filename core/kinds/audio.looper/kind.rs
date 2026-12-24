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

/// Every layer has a place of its own in `pool`: layer `i` holds `length`
/// frames of `channels` samples from `i * length * channels` on. While the
/// first take records, it is written from the start and `at` counts its
/// frames. A layer that is taken away keeps its place and its sound until
/// another take needs the place, so it can come back.
pub struct State {
    pool: [f32; POOL],
    /// Where in the loop each layer starts, and how many frames it holds.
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
    /// The play head; during the first take, the frames recorded.
    at: u32,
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
    bar: u32,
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
    }

    /// Empty the looper, with no loop that goes on.
    fn let_go(&mut self) {
        self.cleared = 0;
        (self.mode, self.kept, self.at, self.pending) = (IDLE, 0, 0, 0);
        (self.pausing, self.keeping, self.rolling, self.waiting) = (0, 0, 0, 0);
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
        let slot = self.length as usize * self.channels as usize;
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
        (self.counted, self.bar, self.ahead) = (0, 0, NO_BEAT_YET);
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

    /// A beat came: see how far the loop is from where it was when the beats
    /// before it came. A beat is seldom a whole number of frames long, so a
    /// loop of whole beats would run away from the song a little each round.
    /// One that is not as long as some of these beats goes its own way.
    fn keep_time(&mut self) {
        let beats = (self.length + self.apart / 2) / self.apart.max(1);
        let fits = beats > 0 && self.length.abs_diff(beats * self.apart) <= 2 * beats;
        if !fits {
            self.off = 0;
            return;
        }
        let beat = self.length as f64 / beats as f64;
        let now = self.at as f64 % beat;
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
        (self.starts[0], self.lengths[0]) = (0, self.length);
        (self.kept, self.whole) = (1, 1);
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
    /// first or last frame of a layer.
    fn at_an_edge(&self) -> bool {
        self.at == 0
            || (0..MOST_LAYERS).any(|i| {
                let into = (self.at + self.length - self.starts[i]) % self.length;
                self.kept & (1 << i) != 0 && (into == 0 || into == self.lengths[i])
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
                    self.at += whole + self.apart * gone as u32 - self.since_beat;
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
            self.at = self.bar % self.length.max(1);
        }
        waited || again
    }

    /// What a beat starts. `number` is its number in the bar.
    fn beat(&mut self, channels: usize, number: u32) {
        if self.mode == RECORDING && self.ahead == NO_BEAT_YET {
            (self.ahead, self.counted) = (self.at, NO_BAR_YET);
        }
        if self.mode == RECORDING && self.counted == NO_BAR_YET && number == 1 {
            (self.counted, self.bar) = (COUNTED, self.at);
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
}

/// Read the chunks of a RIFF WAVE file. Nothing for anything else, for a
/// format this kind does not play, and for a file with no sound in it.
fn wav(bytes: &[u8]) -> Option<Wav<'_>> {
    if bytes.get(0..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let (mut format, mut channels, mut rate, mut bits) = (0, 0, 0, 0);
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
                let there = frames > 0 && channels > 0 && rate > 0;
                return there.then(|| Wav {
                    data: &bytes[body..body + size],
                    frames,
                    channels,
                    rate: rate as f32,
                    float,
                });
            }
            _ => {}
        }
        at = body.checked_add(size)?.checked_add(size & 1)?;
    }
    None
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
        let before = self.sample(whole.saturating_sub(1), channel);
        let (a, b) = (self.sample(whole, channel), self.sample(whole + 1, channel));
        let after = self.sample(whole + 2, channel);
        let (c1, c2) = (0.5 * (b - before), before - 2.5 * a + 2.0 * b - 0.5 * after);
        let c3 = 0.5 * (after - before) + 1.5 * (a - b);
        ((c3 * t + c2) * t + c1) * t + a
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
        let length = self.length as usize;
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
                true => self.pool[(i * length + at) * channels],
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
            (self.counted, self.bar) = (0, 0);
        }
        self.whole &= !(1 << i);
        let slot = self.length as usize * self.channels as usize;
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
        let (length, channels) = (self.length as usize, self.channels as usize);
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
                self.pool[(i * length + frame) * channels + c] = s;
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
            if self.still < self.length {
                let still = self.still + self.lead;
                if still > self.longest {
                    (self.longest, self.behind) = (still, self.lead);
                }
            }
            (self.starts[i], self.lengths[i]) = (self.behind, self.length - self.longest);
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
    let slot = state.length as usize * channels;
    Some(Sound {
        samples: &state.pool[number * slot..(number + 1) * slot],
        channels,
        from: state.starts[number] as usize,
        held: state.lengths[number] as usize,
        mark: state.moved[number],
    })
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
                (state.at, state.ahead, state.bar) = (0, 0, 0);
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
        if !looping || state.at != state.follows {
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
                state.at = 0;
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
        let slot = state.length as usize * channels;
        jumps |= core::mem::take(&mut state.skipped) != 0;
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
