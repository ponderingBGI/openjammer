/// Samples the looper holds for its layers and the take being recorded:
/// 32 MiB, made once with the node.
const POOL: usize = 1 << 23;

/// The most layers a loop has.
const MOST_LAYERS: usize = 8;

/// Beats at most this far apart are a clock to keep time to, in seconds.
const BEAT_SECONDS: f32 = 4.0;

/// The loudest sample it takes; a louder one is held at this.
const LOUDEST: f32 = 1.0e6;

const IDLE: u32 = 0;
const ARMED: u32 = 1;
const RECORDING: u32 = 2;
const PLAYING: u32 = 3;
const OVERDUBBING: u32 = 4;
const STOPPED: u32 = 5;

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
}

impl State {
    fn clear(&mut self) {
        (self.mode, self.layers, self.length, self.at, self.pending) = (IDLE, 0, 0, 0, 0);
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
        match self.mode {
            RECORDING | OVERDUBBING => self.stop(timed),
            PLAYING | STOPPED => (self.mode, self.at) = (PLAYING, 0),
            _ => {}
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
    // The ports a trigger can come on, in the order that triggers on one
    // frame act in.
    let ports = [IN_CLEAR, IN_UNDO, IN_STOP, IN_PLAY, IN_RECORD];
    let mut next = [0usize; 5];
    let mut next_beat = 0;
    let beats = p.events(IN_BEAT);
    for frame in 0..p.frames {
        let timed = state.beaten != 0 && state.since_beat < beat_frames;
        for (port, next) in ports.iter().zip(next.iter_mut()) {
            let events = p.events(*port);
            while *next < events.len() && events[*next].frame as usize <= frame {
                *next += 1;
                match *port {
                    IN_CLEAR => state.clear(),
                    IN_UNDO => state.undo(),
                    IN_STOP => state.stop(timed),
                    IN_PLAY => state.play(timed),
                    _ => state.record(timed, ins),
                }
            }
        }
        let mut beat = false;
        while next_beat < beats.len() && beats[next_beat].frame as usize <= frame {
            (next_beat, beat) = (next_beat + 1, true);
        }
        if beat {
            (state.beaten, state.since_beat) = (1, 0);
            state.beat(ins, fixed);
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
            }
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
        for c in 0..outs {
            let mut sum = 0.0f32;
            if looping {
                for i in 0..state.layers as usize {
                    let into = (state.at + state.length - state.starts[i]) % state.length;
                    if into < state.lengths[i] {
                        let at = i * slot + state.at as usize * channels;
                        sum += match (outs, channels) {
                            (1, 2) => 0.5 * (state.pool[at] + state.pool[at + 1]),
                            _ => state.pool[at + c.min(channels - 1)],
                        };
                    }
                }
            }
            p.output_channel(OUT_AUDIO, c)[frame] = x[c.min(ins - 1)] * dry + sum * wet;
        }

        match state.mode {
            RECORDING => {
                let at = state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = x[c.min(ins - 1)];
                }
                state.at += 1;
            }
            OVERDUBBING => {
                let at = state.layers as usize * slot + state.at as usize * channels;
                for c in 0..channels {
                    state.pool[at + c] = x[c.min(ins - 1)];
                }
                state.at = (state.at + 1) % state.length;
                state.take_frames += 1;
                if state.take_frames >= state.length {
                    state.commit();
                }
            }
            PLAYING => state.at = (state.at + 1) % state.length,
            _ => {}
        }
    }

    let length = state.length as f32 / rate;
    let (position, seconds) = match state.mode {
        RECORDING => (0.0, state.at as f32 / rate),
        _ if state.length > 0 => (state.at as f32 / state.length as f32, length),
        _ => (0.0, 0.0),
    };
    p.set(OUT_STATE, state.mode as f32);
    p.set(OUT_LAYERS, state.layers as f32);
    p.set(OUT_POSITION, position);
    p.set(OUT_LOOP, seconds);
}
