/// Samples the looper holds for its layers and the take being recorded:
/// 32 MiB, made once with the node.
const POOL: usize = 1 << 23;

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

/// Every layer, one after another in `pool`: layer `i` holds `length` frames
/// of `channels` samples from `i * length * channels` on. While the first
/// take records, it is written from the start and `at` counts its frames.
pub struct State {
    pool: [f32; POOL],
    /// Where in the loop each layer starts, and how many frames it holds.
    starts: [u32; MOST_LAYERS],
    lengths: [u32; MOST_LAYERS],
    layers: u32,
    mode: u32,
    channels: u32,
    /// Frames in the loop, 0 until the first take is closed.
    length: u32,
    /// The play head; during the first take, the frames recorded.
    at: u32,
    /// Where the layer being recorded started, and the frames it holds.
    take_start: u32,
    take_frames: u32,
    /// Whether a beat has come, and frames since the last one.
    beaten: u32,
    since_beat: u32,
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
    /// What the loop gave last, and what is left of the jump from there.
    last: [f32; 2],
    seam: [f32; 2],
    seam_left: f32,
}

impl State {
    fn clear(&mut self) {
        (self.mode, self.layers, self.length, self.at, self.pending) = (IDLE, 0, 0, 0, 0);
        (self.pausing, self.keeping) = (0, 0);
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
        (self.pausing, self.keeping) = (0, 0);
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
            self.layers,
            self.pending,
        ) = (RECORDING, channels as u32, 0, 0, 0, 0);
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
        (self.starts[0], self.lengths[0], self.layers) = (0, self.length, 1);
        (self.at, self.mode) = (0, PLAYING);
        if self.pending & THEN_LAYER != 0 {
            self.start_layer();
        }
        self.pending = 0;
    }

    /// The most layers this loop has room for.
    fn room(&self) -> u32 {
        let slot = self.length as usize * self.channels as usize;
        (POOL / slot.max(1)).min(MOST_LAYERS) as u32
    }

    /// Record a layer from the play head on, for one time round the loop.
    /// With no room left, the loop plays on as it is.
    fn start_layer(&mut self) {
        self.mode = PLAYING;
        if self.layers < self.room() {
            (self.mode, self.take_start, self.take_frames) = (OVERDUBBING, self.at, 0);
        }
    }

    /// Keep the layer being recorded, however much of the loop it holds.
    fn commit(&mut self) {
        if self.take_frames > 0 {
            let i = self.layers as usize;
            (self.starts[i], self.lengths[i]) = (self.take_start, self.take_frames);
            self.layers += 1;
        }
        self.mode = PLAYING;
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

    /// A take has ended by itself, all the way round or at its length.
    fn ended(&mut self, rate: f32) {
        self.late = ((LATE_SECONDS * rate) as u32).min(self.length / 4);
    }

    /// What is heard of the loop: a trigger that changes it makes a jump.
    fn heard(&self) -> (bool, u32, u32) {
        let looping = matches!(self.mode, PLAYING | OVERDUBBING);
        (looping, self.layers, self.at)
    }

    /// Whether the loop jumps at the frame it plays now: its start, or the
    /// first or last frame of a layer.
    fn at_an_edge(&self) -> bool {
        self.at == 0
            || (0..self.layers as usize).any(|i| {
                let into = (self.at + self.length - self.starts[i]) % self.length;
                into == 0 || into == self.lengths[i]
            })
    }

    /// The one pedal: whatever a player means next.
    fn press(&mut self, timed: bool, channels: usize) {
        if core::mem::take(&mut self.late) != 0 && self.mode == PLAYING {
            return;
        }
        if self.pausing != 0 || self.keeping != 0 || self.mode == PAUSED {
            self.go_on();
            return;
        }
        match self.mode {
            IDLE | PLAYING => self.record(timed, channels),
            STOPPED => self.play(timed),
            _ => self.stop(timed),
        }
    }

    fn undo(&mut self) {
        match self.mode {
            ARMED | RECORDING => self.clear(),
            OVERDUBBING => self.mode = PLAYING,
            PLAYING | STOPPED => {
                self.layers -= 1;
                if self.layers == 0 {
                    self.clear();
                }
            }
            _ => {}
        }
    }

    /// What a beat starts or ends. `fixed` is the length asked for, in
    /// frames, or 0.
    fn beat(&mut self, channels: usize, fixed: u32) {
        match self.mode {
            ARMED => self.start_first(channels),
            RECORDING if self.pending & CLOSE != 0 || (fixed > 0 && self.at >= fixed) => {
                self.close_first()
            }
            _ => {}
        }
    }
}

pub fn process(state: &mut State, p: &Ports) {
    let rate = p.sample_rate;
    let length = p.value(IN_LENGTH);
    let fixed = if length > 0.0 {
        ((length * rate + 0.5) as u32).max(1)
    } else {
        0
    };
    let (wet, dry) = (p.value(IN_WET), p.value(IN_DRY));
    let ins = p.channels(IN_AUDIO).min(2);
    let outs = p.channels(OUT_AUDIO).min(2);
    let beat_frames = (BEAT_SECONDS * rate) as u32;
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
        IN_CLEAR, IN_UNDO, IN_STOP, IN_PAUSE, IN_PLAY, IN_PRESS, IN_RECORD,
    ];
    let mut next = [0usize; 7];
    let mut next_beat = 0;
    let beats = p.events(IN_BEAT);
    let seam_step = 1.0 / (SEAM_SECONDS * rate).max(1.0);
    for frame in 0..p.frames {
        // Whether the loop jumps here.
        let mut jumps = false;
        state.late = state.late.saturating_sub(1);
        let timed = state.beaten != 0 && state.since_beat < beat_frames;
        for (port, next) in ports.iter().zip(next.iter_mut()) {
            let events = p.events(*port);
            while *next < events.len() && events[*next].frame as usize <= frame {
                *next += 1;
                let (paused, before) = (state.mode == PAUSED, state.heard());
                match *port {
                    IN_CLEAR => state.clear(),
                    IN_PAUSE => state.pause(),
                    IN_PLAY => state.play(timed),
                    IN_PRESS => state.press(timed, ins),
                    _ => {
                        state.go_on();
                        match *port {
                            IN_UNDO => state.undo(),
                            IN_STOP => state.stop(timed),
                            _ => state.record(timed, ins),
                        }
                    }
                }
                // A pause has a fade of its own.
                jumps |= !paused && state.heard() != before;
            }
        }
        let mut beat = false;
        while next_beat < beats.len() && beats[next_beat].frame as usize <= frame {
            (next_beat, beat) = (next_beat + 1, true);
        }
        if beat {
            (state.beaten, state.since_beat) = (1, 0);
            let by_itself = state.mode == RECORDING && state.pending & CLOSE == 0;
            state.beat(ins, fixed);
            if by_itself && state.mode == PLAYING {
                state.ended(rate);
            }
        } else if !timed {
            // With no clock to wait for, nothing waits.
            match state.mode {
                ARMED => state.start_first(ins),
                RECORDING if state.pending & CLOSE != 0 => state.close_first(),
                _ => {}
            }
        }
        state.since_beat = state.since_beat.saturating_add(1);
        // The first take ends at its length, unless a beat ends it, and
        // always when half the room is used.
        if state.mode == RECORDING {
            let most = (POOL / 2 / state.channels as usize) as u32;
            let due = fixed > 0 && state.at >= fixed && !timed;
            if due || state.at >= most {
                state.close_first();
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
        jumps |= looping && state.at_an_edge();
        if jumps {
            state.seam_left = 1.0;
        }
        for c in 0..outs {
            let mut sum = 0.0f32;
            if looping {
                for i in 0..state.layers as usize {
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
        match state.mode {
            RECORDING => {
                let at = state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = take[c.min(ins - 1)];
                }
                state.at += 1;
            }
            OVERDUBBING => {
                let at = state.layers as usize * slot + state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = take[c.min(ins - 1)];
                }
                state.at = (state.at + 1) % state.length;
                state.take_frames += 1;
                if state.take_frames >= state.length {
                    state.commit();
                    state.ended(rate);
                }
            }
            PLAYING => state.at = (state.at + 1) % state.length,
            _ => {}
        }
    }

    let length = state.length as f32 / rate;
    let (position, seconds) = match state.doing() {
        RECORDING => (0.0, state.at as f32 / rate),
        _ if state.length > 0 => (state.at as f32 / state.length as f32, length),
        _ => (0.0, 0.0),
    };
    let shown = if state.keeping != 0 { PAUSED } else { state.mode };
    p.set(OUT_STATE, shown as f32);
    p.set(OUT_LAYERS, state.layers as f32);
    p.set(OUT_POSITION, position);
    p.set(OUT_LOOP, seconds);
}
