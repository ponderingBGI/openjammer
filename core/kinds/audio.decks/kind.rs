/// Rows of sound.
const ROWS: usize = 8;
/// The lows end here, in hertz, as in `audio.isolator`.
const LOW: f32 = 250.0;
/// The damping of a Butterworth filter: two in a row fall 24 dB an octave.
const K: f32 = core::f32::consts::SQRT_2;
/// How long a level takes from silence to full at the least, in seconds.
const GLIDE: f32 = 0.004;
/// The lows change hands in the quarter of a beat before their line.
const SWAP: f64 = 0.25;
/// Bars in a phrase.
const PHRASE: f64 = 8.0;
/// The time that counts while no transport plays, in BPM.
const ALONE: f64 = 120.0;
/// A transport that is further than this from where its tempo brings it was
/// moved, in beats.
const MOVED: f64 = 0.002;
/// From this many beats off it is a jump, and no step of the tempo within a block.
const JUMP: f64 = 0.05;
/// Levels are worked out this often and go straight in between, in frames.
const STEP: usize = 32;
/// The loudest sample a filter takes.
const LOUDEST: f32 = 1.0e6;
/// `start` for the next bar.
const BAR: f32 = 2.0;
/// No line came yet, in beats.
const LONG_AGO: f64 = 1.0e9;

/// The two integrators of a state-variable filter, as in `audio.filter`.
#[derive(Clone, Copy)]
struct Filter {
    ic1: f32,
    ic2: f32,
}

/// What splits one side of a row: the lows, and all that is over them.
#[derive(Clone, Copy)]
struct Split {
    first: Filter,
    low: Filter,
    high: Filter,
}

#[derive(Clone, Copy)]
struct Row {
    sides: [Split; 2],
    /// Its share of the loudness, and its lows, when the change began.
    share: f32,
    bass: f32,
    /// How loud it is now, and how much of its lows is heard.
    loud: f32,
    lows: f32,
    /// Its filters hold something.
    split: u32,
    /// It comes or goes with a cut: as it is, through no filter.
    cut: u32,
}

/// The transport's time, as its values and its bars tell it.
#[derive(Clone, Copy)]
struct Clock {
    on: u32,
    /// It is about to play: it counts in, or waits for the bar of a clock it
    /// follows.
    counts: u32,
    /// A bar began in the block before.
    fresh: u32,
    /// It jumped while it played, on this block's first frame.
    jumped: u32,
    /// Its beat on the frame that is made next, and beats a frame.
    beats: f64,
    per: f64,
    /// Beats since a bar and a phrase began, and the length of a bar.
    bar: f64,
    phrase: f64,
    long: f64,
}

/// A row coming in, in beats since it began.
#[derive(Clone, Copy)]
struct Change {
    at: f64,
    long: f64,
    /// The line on which the lows change hands.
    swap: f64,
    /// Where `progress` began: past 0 when it turned round.
    from: f64,
}

pub struct State {
    started: u32,
    /// Rows from 1; 0 is none.
    front: usize,
    coming: usize,
    waiting: usize,
    /// The one that waits comes with no change, on the next bar.
    cuts: u32,
    change: Change,
    clock: Clock,
    rows: [Row; ROWS],
}

/// What a filter at one frequency multiplies by.
#[derive(Clone, Copy)]
struct Cut {
    a1: f32,
    a2: f32,
    a3: f32,
}

impl Filter {
    /// What is under the cut, and over it.
    fn step(&mut self, cut: Cut, x: f32) -> [f32; 2] {
        let v3 = x - self.ic2;
        let v1 = cut.a1 * self.ic1 + cut.a2 * v3;
        let v2 = self.ic2 + cut.a2 * self.ic1 + cut.a3 * v3;
        self.ic1 = flush(2.0 * v1 - self.ic1);
        self.ic2 = flush(2.0 * v2 - self.ic2);
        [v2, x - K * v1 - v2]
    }
}

impl Clock {
    /// Read the transport on a block's first frame. By how much it was
    /// counted wrong, which is less than its value can say.
    fn begin(&mut self, p: &Ports) -> f64 {
        let on = p.value(IN_CLOCK) >= 0.5;
        self.counts = (!on && p.value(IN_COUNTING) >= 0.5) as u32;
        let fresh = self.fresh == 1;
        (self.fresh, self.jumped) = (0, 0);
        if !on {
            self.per = ALONE / 60.0 / p.sample_rate as f64;
            (self.on, self.bar, self.phrase) = (0, LONG_AGO, LONG_AGO);
            return 0.0;
        }
        let given = p.value(IN_BEATS) as f64;
        self.per = p.value(IN_TEMPO) as f64 / 60.0 / p.sample_rate as f64;
        // A number of the engine has 24 bits.
        let slack = far(given, 0.0) / 8_388_608.0 + 1e-9;
        let was = self.beats;
        if self.on == 0 || far(given, was) > MOVED + slack {
            // A line that came with the move, in the block before, is one still.
            if !fresh {
                self.bar = LONG_AGO;
            }
            if self.on == 1 && far(given, was) > JUMP {
                // The bar it jumped to begins a phrase: a loop may never come
                // to one of the eight.
                (self.phrase, self.jumped) = (self.bar, 1);
            } else if self.phrase != self.bar {
                self.phrase = LONG_AGO;
            }
            (self.on, self.beats) = (1, given);
            return 0.0;
        }
        self.beats = was.clamp(given - slack, given + slack);
        self.beats - was
    }

    /// The transport begins the bar of this number.
    fn line(&mut self, number: f64) {
        let whole = nearest(self.bar * 16.0) / 16.0;
        if whole >= 0.25 && whole <= 64.0 {
            self.long = whole;
        }
        (self.bar, self.fresh) = (0.0, 1);
        let along = (number - 1.0) / PHRASE;
        if far(along, nearest(along)) < 1e-6 || self.jumped == 1 {
            self.phrase = 0.0;
        }
    }

    /// Beats since the line a change waits for, if it is not too late for
    /// it: by the rule of `audio.player`.
    fn due(&self, start: f32) -> Option<f64> {
        if start < 0.5 {
            return Some(0.0);
        }
        if self.on == 0 {
            // While it counts, the lines are still to come.
            return (self.counts == 0).then_some(0.0);
        }
        if start < 1.5 {
            let part = self.beats - (self.beats as i64) as f64;
            // On the frame a beat falls on it may be counted a hair before it.
            return if part >= 1.0 - self.per { Some(0.0) } else { (part <= 0.5).then_some(part) };
        }
        let since = if start < 2.5 { self.bar } else { self.phrase };
        (since <= 1.0).then_some(since)
    }
}

impl State {
    /// How loud each row is to be, and how much of its lows, so many beats
    /// into the change: the shares add up to one, so the loudness holds.
    fn aim(&self, at: f64) -> [(f32, f32); ROWS] {
        let mut aims = [(0.0, 0.0); ROWS];
        if self.coming == 0 {
            if self.front > 0 {
                aims[self.front - 1] = (1.0, 1.0);
            }
            return aims;
        }
        let Change { long, swap, .. } = self.change;
        let along = if at < long { (at / long) as f32 } else { 1.0 };
        let turned = sine(0.25 * along);
        let come = turned * turned;
        let over = if swap < SWAP { swap } else { SWAP }.max(1e-6);
        // One bass ends before the other begins, whole on the line.
        let falls = soft((at - swap + over) / (0.75 * over));
        let rises = soft((at - swap + 0.25 * over) / (0.25 * over));
        for (n, (aim, row)) in aims.iter_mut().zip(&self.rows).enumerate() {
            *aim = if n + 1 == self.coming {
                (row.share + (1.0 - row.share) * come, row.bass + (1.0 - row.bass) * rises)
            } else {
                (row.share * (1.0 - come), row.bass * (1.0 - falls))
            };
        }
        aims
    }

    /// Bring a row in from where everything is, `late` beats after its line.
    fn begin(&mut self, row: usize, late: f64, long: f64, from: f64) {
        let now = self.aim(self.change.at);
        for (row, (share, bass)) in self.rows.iter_mut().zip(now) {
            (row.share, row.bass) = (share, bass);
        }
        // The lows change hands half way, on the bar line that is nearest.
        let half = if from < 0.5 { long * (0.5 - from) / (1.0 - from) } else { 0.0 };
        let (bar, since) = (self.clock.long, self.clock.bar - late);
        let on_line = since < 1024.0 && long >= 2.0 * bar;
        for row in &mut self.rows {
            let whole = row.loud == row.lows && (row.loud == 0.0 || row.loud == 1.0);
            row.cut = (whole && long == 0.0) as u32;
        }
        let swap = if on_line { nearest((since + half) / bar) * bar - since } else { half };
        let least = if long < SWAP { long } else { SWAP };
        self.change = Change { at: late, long, swap: swap.clamp(least, long), from };
        (self.coming, self.waiting) = (row, 0);
    }

    /// Someone asks for a row, to come over `bars` or with a cut.
    fn go(&mut self, number: f32, cuts: bool) {
        let row = (number + 0.5) as usize;
        if number < 0.5 || row > ROWS {
            return;
        }
        if row == self.coming {
            self.waiting = 0;
        } else if row != self.front {
            (self.waiting, self.cuts) = (row, cuts as u32);
        } else {
            self.waiting = 0;
            if self.coming > 0 {
                // Back the way it came, in the time it took.
                let gone = self.progress();
                let whole = self.change.long / (1.0 - self.change.from);
                self.front = self.coming;
                self.begin(row, 0.0, whole * gone, 1.0 - gone);
            }
        }
    }

    fn progress(&self) -> f64 {
        let Change { at, long, from, .. } = self.change;
        if self.coming == 0 {
            0.0
        } else if at < long {
            from + (1.0 - from) * at / long
        } else {
            1.0
        }
    }

    fn arrive(&mut self) {
        self.front = self.coming;
        self.coming = 0;
        self.change.at = 0.0;
    }
}

pub fn process(state: &mut State, p: &Ports) {
    if state.started == 0 {
        state.started = 1;
        state.clock.long = 4.0;
        (state.clock.bar, state.clock.phrase) = (LONG_AGO, LONG_AGO);
        state.front = (p.value(IN_FIRST) + 0.5) as usize;
        if state.front > 0 {
            let row = &mut state.rows[state.front - 1];
            (row.loud, row.lows) = (1.0, 1.0);
        }
    }
    let ran = state.clock.on != 0 || state.clock.counts != 0;
    state.change.at += state.clock.begin(p);
    if ran && state.clock.on == 0 && state.clock.counts == 0 {
        // The line it waits for does not come: a stop calls it off.
        state.waiting = 0;
    }
    let (set, bars) = (p.value(IN_START), p.value(IN_BARS) as f64);
    let split = cut(p.sample_rate);
    let lines = p.events(IN_BAR);
    let mut line = 0;
    // `go`, a trigger of its own for each row, and `cut`.
    let mut asked = [0; 2 + ROWS];
    let mut frame = 0;
    while frame < p.frames {
        // It is over on the first frame that is not before its end.
        if state.coming > 0 && state.change.at >= state.change.long - 0.01 * state.clock.per {
            p.emit(OUT_ARRIVED, Event::trigger(frame, state.coming as f32));
            state.arrive();
        }
        while line < lines.len() && lines[line].frame as usize <= frame {
            if state.clock.counts != 0 {
                // It begins to play on this frame, before its values say so.
                (state.clock.on, state.clock.counts) = (1, 0);
                state.clock.beats = p.value(IN_BEATS) as f64;
                state.clock.per = p.value(IN_TEMPO) as f64 / 60.0 / p.sample_rate as f64;
            }
            state.clock.line(lines[line].value() as f64);
            line += 1;
        }
        let per = state.clock.per;
        for (n, asked) in asked.iter_mut().enumerate() {
            for ask in &p.events(IN_GO + n)[*asked..] {
                if ask.frame as usize > frame {
                    break;
                }
                let own = n > 0 && n <= ROWS;
                state.go(if own { n as f32 } else { ask.value() }, n > ROWS);
                *asked += 1;
            }
        }
        let start = if state.cuts != 0 { BAR } else { set };
        if state.waiting > 0 {
            if let Some(late) = state.clock.due(start) {
                if state.coming > 0 && state.progress() >= 0.5 {
                    state.front = state.coming;
                }
                let bars = if state.cuts != 0 { 0.0 } else { bars };
                state.begin(state.waiting, late, bars * state.clock.long, 0.0);
                continue;
            }
        }
        let mut to = (frame + STEP).min(p.frames);
        let asks = (0..asked.len()).map(|n| p.events(IN_GO + n).get(asked[n]));
        for next in asks.chain([lines.get(line)]).flatten() {
            to = to.min((next.frame as usize).max(frame + 1));
        }
        if state.coming > 0 {
            to = to.min(frame + frames(state.change.long - state.change.at, per));
        }
        if state.waiting > 0 && start < 1.5 {
            let part = state.clock.beats - (state.clock.beats as i64) as f64;
            to = to.min(frame + frames(1.0 - part, per));
        }
        let beats = (to - frame) as f64 * per;
        play(state, p, split, frame..to, state.change.at + beats);
        if state.coming > 0 {
            state.change.at += beats;
        }
        state.clock.beats += beats;
        state.clock.bar += beats;
        state.clock.phrase += beats;
        frame = to;
    }
    p.set(OUT_FRONT, state.front as f32);
    p.set(OUT_COMING, state.coming as f32);
    p.set(OUT_PROGRESS, state.progress() as f32);
    p.set(OUT_WAITING, state.waiting as f32);
}

/// Give these frames, on whose end the change is so many beats old.
fn play(state: &mut State, p: &Ports, cut: Cut, frames: core::ops::Range<usize>, at: f64) {
    let aims = state.aim(at);
    let pace = frames.len() as f32 / (GLIDE * p.sample_rate).max(1.0);
    let wide = p.channels(OUT_AUDIO).min(2);
    let mut heard = false;
    for (n, (row, (share, lows))) in state.rows.iter_mut().zip(aims).enumerate() {
        // By hand it is held up beside the others: never softer than that.
        let held = p.value(IN_LEVEL1 + n);
        let loud = if share >= 1.0 { 1.0 } else { root(held * held + (1.0 - held * held) * share) };
        if held > 0.0 {
            row.cut = 0;
        }
        let parts = if row.cut != 0 { |loud, _| [0.0, loud, 0.0] } else { parts };
        let was = parts(row.loud, row.lows);
        row.loud += (loud - row.loud).clamp(-pace, pace);
        row.lows += (lows - row.lows).clamp(-pace, pace);
        let is = parts(row.loud, row.lows);
        if row.loud == loud && row.lows == lows {
            row.cut = 0;
        }
        if was == [0.0; 3] && is == [0.0; 3] {
            continue;
        }
        let port = IN_IN1 + n;
        let whole = [0.0, 1.0, 0.0];
        let bare = was == whole && is == whole;
        if bare && row.split != 0 {
            (row.sides, row.split) = ([NONE; 2], 0);
        }
        row.split |= !bare as u32;
        for channel in 0..wide {
            // As wide as the widest: a mono sound is as loud on both sides.
            let input = &p.input_channel(port, channel.min(p.channels(port) - 1))[frames.clone()];
            let out = &mut p.output_channel(OUT_AUDIO, channel)[frames.clone()];
            if bare && !heard {
                // The sound as it is, bit for bit.
                out.copy_from_slice(input);
                continue;
            }
            if !heard {
                out.fill(0.0);
            }
            if bare {
                for (out, x) in out.iter_mut().zip(input) {
                    *out += x;
                }
                continue;
            }
            let step = 1.0 / frames.len() as f32;
            let by = [0, 1, 2].map(|n| (is[n] - was[n]) * step);
            let mut now = was;
            let side = &mut row.sides[channel];
            for (out, x) in out.iter_mut().zip(input) {
                let tame = if x.is_nan() { 0.0 } else { x.clamp(-LOUDEST, LOUDEST) };
                for (now, by) in now.iter_mut().zip(by) {
                    *now += by;
                }
                let [under, over] = side.first.step(cut, tame);
                let [low, _] = side.low.step(cut, under);
                let [_, high] = side.high.step(cut, over);
                *out += high * now[0] + tame * now[1] + low * now[2];
            }
        }
        heard = true;
    }
    // A row that is silent keeps nothing of what it was.
    for row in &mut state.rows {
        if row.loud == 0.0 && row.split != 0 {
            (row.sides, row.split) = ([NONE; 2], 0);
        }
    }
    if !heard {
        for channel in 0..p.channels(OUT_AUDIO) {
            p.output_channel(OUT_AUDIO, channel)[frames.clone()].fill(0.0);
        }
    }
}

const NONE: Split = {
    let filter = Filter { ic1: 0.0, ic2: 0.0 };
    Split { first: filter, low: filter, high: filter }
};

/// What a row is made of: all but its lows, itself, and its lows alone, which
/// stay as loud as they are while the rest steps back.
fn parts(loud: f32, lows: f32) -> [f32; 3] {
    [(1.0 - lows) * loud, lows * loud, lows * (1.0 - loud)]
}

/// Frames until so many beats have gone by, one at the least.
fn frames(beats: f64, per: f64) -> usize {
    let frames = beats / per.max(1e-12) - 0.01;
    if frames < 1.0 {
        1
    } else {
        frames.min(1.0e9) as usize + 1
    }
}

/// From 0 to 1 with no corner.
fn soft(x: f64) -> f32 {
    let x = x.clamp(0.0, 1.0) as f32;
    x * x * (3.0 - 2.0 * x)
}

fn far(a: f64, b: f64) -> f64 {
    if a > b {
        a - b
    } else {
        b - a
    }
}

fn nearest(x: f64) -> f64 {
    (if x < 0.0 { x - 0.5 } else { x + 0.5 }) as i64 as f64
}

fn cut(rate: f32) -> Cut {
    let g = tan(core::f32::consts::PI * LOW.min(0.45 * rate) / rate);
    let a1 = 1.0 / (1.0 + g * (g + K));
    Cut { a1, a2: g * a1, a3: g * g * a1 }
}

/// Tangent of `x` radians from 0 to 1.42, to about one part in a million, as
/// in `audio.filter`.
fn tan(x: f32) -> f32 {
    let x2 = x * x;
    let mut sin = 1.0;
    let mut cos = 1.0;
    for n in (1..7).rev() {
        let n = n as f32;
        sin = 1.0 - x2 / ((2.0 * n) * (2.0 * n + 1.0)) * sin;
        cos = 1.0 - x2 / ((2.0 * n - 1.0) * (2.0 * n)) * cos;
    }
    x * sin / cos
}

/// Zero for a number so small that the processor would slow down on it.
fn flush(x: f32) -> f32 {
    if abs(x) < 1.0e-20 {
        0.0
    } else {
        x
    }
}
