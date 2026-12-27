// A tonewheel organ: 91 wheels that never stop, nine contacts under every
// key, a scanner that shakes the pitch, a tube, and a horn and a drum that
// turn in front of two microphones. All keys share the wheels, so twenty of
// them cost what one does.

use core::arch::wasm32::*;

/// The wheels, and room for one more so that they go by fours.
const WHEELS: usize = 91;
const LANES: usize = 92;
/// Frames worked out at a time, and while a contact is on its way.
const CHUNK: usize = 64;
const FINE: usize = 8;
/// The key that is the lowest of the organ's own 61.
const LOWEST: i32 = 36;
/// Loudness of one wheel with its drawbar all the way out.
const WHEEL: f32 = 0.06;
/// Seconds from the first contact of a key to the last.
const SPREAD: f32 = 0.0016;
/// Semitones from a key to what each drawbar sounds, from 16' to 1'.
const PIPES: [i32; 9] = [-12, 7, 0, 12, 19, 24, 28, 31, 36];
/// How far each drawbar is pushed in by a tone of -1.
const MELLOW: [f32; 9] = [0.0, 0.75, 0.0, 0.7, 1.0, 1.0, 1.0, 1.0, 1.0];
/// Where the horn takes over from the drum, in Hz.
const CROSSOVER: f32 = 800.0;
/// Where the horn's driver starts to give up, in Hz: twice over.
const SPEAKER: f32 = 9500.0;
/// Turns a second, slow and fast, of the horn and of the drum.
const HORN: [f32; 2] = [0.8, 6.8];
const DRUM: [f32; 2] = [0.67, 5.8];
/// Turns a second of the scanner.
const SCANNER: f32 = 6.9;
/// Samples a delay holds: 5 ms at 192 kHz.
const RING: usize = 1024;
/// A one-way half-band filter, 90 dB down: twice the rate for the tube, so
/// that what it adds does not fold back.
const HALF: [f32; 6] = [0.049_357, 0.181_156_4, 0.358_327, 0.546_107_6, 0.727_328_7, 0.905_523_2];

#[derive(Clone, Copy)]
struct Key {
    /// The channels it is down on, one bit each.
    down: u16,
    /// Its contacts that are closed, one bit each.
    closed: u16,
    /// It is up and the pedal holds it.
    held: bool,
    /// Its contacts should be closed.
    on: bool,
    /// Some of them are still on their way, for `age` frames so far.
    moving: bool,
    age: f32,
    /// The key it sounds as.
    place: i32,
}

pub struct State {
    ready: bool,
    /// Frames since the last wheel went quiet.
    quiet: u32,
    /// Frames spent asleep waiting to fast-forward wheels and rotors on wake.
    slept: u32,
    /// Bitmasks of keys currently moving or held by pedal.
    moving_mask: [u64; 2],
    held_mask: [u64; 2],
    /// Cached rate- and pitch-dependent tables.
    cached_rate: f32,
    cached_pitch: f32,
    split_g: f32,
    split_scale: f32,
    paper: f32,
    horn_soft: f32,
    drum_soft: f32,
    steps: [u32; LANES],
    step_sines: [f32; LANES],
    step_cosines: [f32; LANES],
    keys: [Key; 128],
    /// How many closed contacts join each wheel to each drawbar.
    joined: [[f32; LANES]; 9],
    phase: [u32; LANES],
    /// Loudness of each wheel, as it is and as it should be, and the same
    /// for the wheels the percussion picks.
    gain: [f32; LANES],
    goal: [f32; LANES],
    hit_gain: [f32; LANES],
    hit_goal: [f32; LANES],
    /// How much of the percussion is left.
    hit: f32,
    drawbars: [f32; 9],
    percussion: f32,
    bend: f32,
    vibrato: f32,
    drive: f32,
    rotary: f32,
    level: f32,
    scanner: f32,
    line: [f32; RING],
    line_low: f32,
    at: u32,
    up: [[f32; 2]; 6],
    down: [[f32; 2]; 6],
    /// The last sample before the blocker of a standing voltage, and after.
    block: [f32; 2],
    split: [f32; 2],
    speaker: [f32; 2],
    horn: Rotor,
    drum: Rotor,
}

/// Something that turns: its speed and place in turns, the sound that goes
/// into it, and what each microphone's filter holds.
struct Rotor {
    speed: f32,
    place: f32,
    ring: [f32; RING],
    low: [f32; 2],
}

/// Sine of a phase that goes once round in 2^32, to 0.0001%.
#[inline(always)]
fn sin(phase: u32) -> f32 {
    let t = phase as i32 as f32 * (1.0 / 4_294_967_296.0);
    let a = t.abs();
    let x = a.min(0.5 - a) * core::f32::consts::TAU;
    let y = x * x;
    let s = x * (1.0 - y * (1.0 / 6.0 - y * (1.0 / 120.0 - y * (1.0 / 5040.0 - y * (1.0 / 362_880.0)))));
    s.copysign(t)
}

/// Four-wide SIMD sine of 32-bit wrapped phases (matches `sin`).
#[inline(always)]
fn sin4(phase: v128) -> v128 {
    let c = f32x4_splat;
    let t = f32x4_mul(f32x4_convert_i32x4(phase), c(1.0 / 4_294_967_296.0));
    let a = f32x4_abs(t);
    let x = f32x4_mul(f32x4_pmin(a, f32x4_sub(c(0.5), a)), c(core::f32::consts::TAU));
    let y = f32x4_mul(x, x);
    let p = f32x4_sub(c(1.0 / 5040.0), f32x4_mul(y, c(1.0 / 362_880.0)));
    let p = f32x4_sub(c(1.0 / 120.0), f32x4_mul(y, p));
    let p = f32x4_sub(c(1.0 / 6.0), f32x4_mul(y, p));
    let s = f32x4_mul(x, f32x4_sub(c(1.0), f32x4_mul(y, p)));
    v128_or(s, v128_and(t, c(-0.0)))
}

const QUARTER: u32 = 1 << 30;

/// Sine and cosine of a number of turns.
fn round(turns: f32) -> (f32, f32) {
    let phase = ((turns - (turns as i32) as f32) * 4_294_967_296.0) as i64 as u32;
    (sin(phase), sin(phase.wrapping_add(QUARTER)))
}

/// 2 to the power `x`, to 0.001%.
fn exp2(x: f32) -> f32 {
    let x = x.clamp(-120.0, 120.0);
    // To the nearest whole: a step so small that it is all but 1 is then exact.
    let whole = (x + if x < 0.0 { -0.5 } else { 0.5 }) as i32;
    let f = x - whole as f32;
    let part = 1.0
        + f * (0.693_147_2
            + f * (0.240_226_5 + f * (0.055_504_1 + f * (0.009_618_1 + f * 0.001_339_9))));
    part * f32::from_bits(((whole + 127) as u32) << 23)
}

/// What a one-pole filter goes of its way in `frames`, when `seconds` take
/// it 63% of it.
fn part(frames: f32, seconds: f32, rate: f32) -> f32 {
    1.0 - exp2(-1.442_695 * frames / (seconds * rate))
}

/// A number from 0 to 1 that is always the same for the same key and contact.
fn chance(key: usize, contact: usize, of: u32) -> f32 {
    let mut x = (key as u32 * 9 + contact as u32 + 1).wrapping_mul(0x9e37_79b9) ^ of.wrapping_mul(0x85eb_ca6b);
    x ^= x >> 15;
    x = x.wrapping_mul(0x2c1b_3c6d);
    x ^= x >> 12;
    x = x.wrapping_mul(0x297a_2d39);
    (x >> 8) as f32 / 16_777_216.0
}

/// The wheel a drawbar joins to a key. Past the last wheel, and in the
/// lowest octave of 16', it is one an octave nearer, as in the organ. Keys
/// left of its lowest reach the wheels of its pedals.
fn wheel(place: i32, contact: usize) -> usize {
    let lowest = if place >= LOWEST { 12 } else { 0 };
    let mut wheel = place - 24 + PIPES[contact];
    while wheel >= WHEELS as i32 {
        wheel -= 12;
    }
    while wheel < lowest {
        wheel += 12;
    }
    wheel as usize
}

#[inline(always)]
fn set_bit(mask: &mut [u64; 2], idx: usize) {
    mask[idx >> 6] |= 1u64 << (idx & 63);
}

#[inline(always)]
fn clear_bit(mask: &mut [u64; 2], idx: usize) {
    mask[idx >> 6] &= !(1u64 << (idx & 63));
}

pub fn process(state: &mut State, p: &Ports) {
    let rate = p.sample_rate;
    let events = p.events(IN_NOTES);
    let [left, right] = [0, 1].map(|c| p.output_channel(OUT_AUDIO, c));
    if !state.ready {
        state.ready = true;
        for (w, phase) in state.phase.iter_mut().enumerate() {
            *phase = (w as u32 + 1).wrapping_mul(0x9e37_79b9);
        }
        let rotor = p.value(IN_ROTOR).clamp(0.0, 1.0);
        state.horn.speed = HORN[0] + (HORN[1] - HORN[0]) * rotor;
        state.drum.speed = DRUM[0] + (DRUM[1] - DRUM[0]) * rotor;
        state.drum.place = 0.3;
        state.quiet = u32::MAX;
        for key in state.keys.iter_mut() {
            key.place = i32::MIN;
        }
    }
    let asleep = state.quiet > 2 * RING as u32;
    if events.is_empty() && asleep {
        // Nothing sounds: defer wheel phase and steady-rotor updates until wake.
        let rotor = p.value(IN_ROTOR).clamp(0.0, 1.0);
        let horn_to = HORN[0] + (HORN[1] - HORN[0]) * rotor;
        let drum_to = DRUM[0] + (DRUM[1] - DRUM[0]) * rotor;
        if state.horn.speed != horn_to || state.drum.speed != drum_to {
            spin(&mut state.horn, HORN, (0.33, 0.55), rotor, p.frames as f32, rate);
            spin(&mut state.drum, DRUM, (1.5, 1.2), rotor, p.frames as f32, rate);
        } else {
            let dt = p.frames as f32 / rate;
            state.horn.place += state.horn.speed * dt;
            state.horn.place -= (state.horn.place as i32) as f32;
            state.drum.place += state.drum.speed * dt;
            state.drum.place -= (state.drum.place as i32) as f32;
        }
        state.slept = state.slept.saturating_add(p.frames as u32);
        left.fill(0.0);
        right.fill(0.0);
        return;
    }
    if state.slept > 0 {
        let frames = state.slept;
        state.slept = 0;
        let turn = 4_294_967_296.0 / rate * frames as f32;
        for (phase, hz) in state.phase.iter_mut().zip(&HZ) {
            *phase = phase.wrapping_add((hz * turn) as u64 as u32);
        }
    }
    let rotary = p.value(IN_ROTARY);
    let drawbars = drawbars(p);
    if asleep {
        // Nothing is heard, so the knobs may jump.
        state.drawbars = drawbars;
        state.bend = p.value(IN_BEND);
        state.vibrato = p.value(IN_VIBRATO);
        state.drive = p.value(IN_DRIVE);
        state.rotary = rotary;
        state.level = p.value(IN_LEVEL);
    }
    if state.cached_rate != rate {
        state.cached_rate = rate;
        let (s, c) = round(0.5 * CROSSOVER / rate);
        let g = s / c;
        state.split_g = g;
        state.split_scale = 1.0 / (1.0 + g * (g + 2.0));
        state.paper = part(1.0, 1.0 / (core::f32::consts::TAU * SPEAKER), rate);
        state.horn_soft = part(1.0, 1.0 / (core::f32::consts::TAU * HORN_HEARD.from), rate);
        state.drum_soft = part(1.0, 1.0 / (core::f32::consts::TAU * DRUM_HEARD.from), rate);
        state.cached_pitch = -1.0;
    }
    if p.value(IN_PEDAL) < 0.5 && (state.held_mask[0] | state.held_mask[1]) != 0 {
        for half in 0..2 {
            let mut m = state.held_mask[half];
            state.held_mask[half] = 0;
            while m != 0 {
                let bit = m.trailing_zeros() as usize;
                m &= m - 1;
                let idx = half * 64 + bit;
                let key = &mut state.keys[idx];
                key.held = false;
                key.on = false;
                key.moving = true;
                key.age = 0.0;
                set_bit(&mut state.moving_mask, idx);
            }
        }
    }
    let mut next = 0;
    let mut from = 0;
    let mut moving = (state.moving_mask[0] | state.moving_mask[1]) != 0;
    while from < p.frames {
        while next < events.len() && events[next].frame as usize <= from {
            if let Some(note) = events[next].note() {
                hear(state, p, note);
                moving = (state.moving_mask[0] | state.moving_mask[1]) != 0;
            }
            next += 1;
        }
        let mut to = (from + if moving { FINE } else { CHUNK }).min(p.frames);
        if next < events.len() {
            to = to.min(events[next].frame as usize);
        }
        let turned = follow(&mut state.drawbars, &drawbars, part((to - from) as f32, 0.01, rate));
        let touched = moving;
        if moving {
            moving = contacts(state, (to - from) as f32, rate);
        }
        // Zero for the second harmonic, one for the third.
        let third = p.value(IN_PERCUSSION) >= 1.5;
        if turned || touched {
            aim(state, third);
        }
        chunk(state, p, &mut left[from..to], &mut right[from..to]);
        from = to;
    }
}

/// The nine drawbars from 0 to 1, moved together by `tone`.
fn drawbars(p: &Ports) -> [f32; 9] {
    let ports = [IN_D16, IN_D513, IN_D8, IN_D4, IN_D223, IN_D2, IN_D135, IN_D113, IN_D1];
    let tone = p.value(IN_TONE);
    let mut all = [0.0; 9];
    for (i, port) in ports.into_iter().enumerate() {
        let out = p.value(port);
        let out = if tone > 0.0 { out + (8.0 - out) * tone } else { out * (1.0 + tone * MELLOW[i]) };
        // Each step is 3 dB, down to the first.
        all[i] = out.min(1.0) * exp2((out.max(1.0) - 8.0) * 0.5);
    }
    all
}

/// Move `at` towards `to`; whether it was not there yet.
fn follow(at: &mut [f32; 9], to: &[f32; 9], part: f32) -> bool {
    let mut moved = false;
    for (at, to) in at.iter_mut().zip(to) {
        if at != to {
            moved = true;
            *at += (to - *at) * part;
            if abs(to - *at) < 1.0e-4 {
                *at = *to;
            }
        }
    }
    moved
}

/// Turn a rotor, and bring its speed nearer to what it is told: how many
/// seconds that takes up and down.
fn spin(it: &mut Rotor, speeds: [f32; 2], (up, down): (f32, f32), rotor: f32, frames: f32, rate: f32) {
    let to = speeds[0] + (speeds[1] - speeds[0]) * rotor;
    if it.speed != to {
        let seconds = if to > it.speed { up } else { down };
        it.speed += (to - it.speed) * part(frames, seconds, rate);
        if abs(to - it.speed) < 1.0e-5 {
            it.speed = to;
        }
    }
    it.place += it.speed * frames / rate;
    it.place -= (it.place as i32) as f32;
}

/// A key goes down or up.
fn hear(state: &mut State, p: &Ports, note: Note) {
    let index = note.key as usize & 127;
    let bit = 1 << (note.channel & 15);
    if !note.on || note.velocity <= 0.0 {
        let key = &mut state.keys[index];
        if key.down & bit == 0 {
            return;
        }
        key.down &= !bit;
        if key.down == 0 {
            if p.value(IN_PEDAL) >= 0.5 {
                key.held = true;
                set_bit(&mut state.held_mask, index);
            } else {
                key.on = false;
                key.moving = true;
                key.age = 0.0;
                set_bit(&mut state.moving_mask, index);
            }
        }
        return;
    }
    if !state.keys.iter().any(|k| k.on) {
        state.hit = 1.0;
        state.percussion = p.value(IN_PERCUSSION).min(1.0);
    }
    let shift = p.value(IN_TRANSPOSE);
    let shift = (shift + if shift < 0.0 { -0.5 } else { 0.5 }) as i32;
    let place = index as i32 + shift;
    if state.keys[index].closed != 0 && state.keys[index].place != place {
        // It sounds as another key now: let go of that one at once.
        for contact in 0..9 {
            if state.keys[index].closed >> contact & 1 == 1 {
                join(state, index, contact);
            }
        }
    }
    let key = &mut state.keys[index];
    key.down |= bit;
    key.held = false;
    clear_bit(&mut state.held_mask, index);
    key.place = place;
    if !key.on {
        key.on = true;
        key.moving = true;
        key.age = 0.0;
        set_bit(&mut state.moving_mask, index);
    }
}

/// Close an open contact, or open a closed one.
fn join(state: &mut State, index: usize, contact: usize) {
    let key = &mut state.keys[index];
    key.closed ^= 1 << contact;
    let by = if key.closed >> contact & 1 == 1 { 1.0 } else { -1.0 };
    state.joined[contact][wheel(key.place, contact)] += by;
}

/// Move the contacts of every key that was just pressed or let go: they
/// close one after another, and each bounces once. Whether any is still on
/// its way after `frames` more.
fn contacts(state: &mut State, frames: f32, rate: f32) -> bool {
    for half in 0..2 {
        let mut m = state.moving_mask[half];
        while m != 0 {
            let bit = m.trailing_zeros() as usize;
            m &= m - 1;
            let index = half * 64 + bit;
            let key = state.keys[index];
            let age = key.age / rate;
            let mut all = true;
            for contact in 0..9 {
                // The unison comes first: a key speaks on its own frame.
                let first = if contact == 2 && key.on { 0.0 } else { SPREAD * chance(index, contact, key.on as u32) };
                let since = age - first;
                let bounce = 0.000_2 + 0.000_3 * chance(index, contact, 2);
                let closed = if key.on {
                    since >= 0.0 && !(since >= bounce && since < 1.8 * bounce)
                } else {
                    since < 0.0
                };
                all &= since >= 1.8 * bounce;
                if closed != (key.closed >> contact & 1 == 1) {
                    join(state, index, contact);
                }
            }
            let key = &mut state.keys[index];
            key.age += frames;
            key.moving = !all;
            if all {
                clear_bit(&mut state.moving_mask, index);
            }
        }
    }
    (state.moving_mask[0] | state.moving_mask[1]) != 0
}

/// How loud each wheel should be, from the contacts that are closed and the
/// drawbars.
#[inline(never)]
fn aim(state: &mut State, third: bool) {
    let mut sum = [0.0f32; LANES];
    let mut total = 0.0;
    for (joined, drawbar) in state.joined.iter().zip(state.drawbars) {
        if drawbar == 0.0 {
            continue;
        }
        for (sum, joined) in sum.iter_mut().zip(joined) {
            *sum += joined * drawbar;
        }
    }
    for sum in sum.iter_mut() {
        // Keys that share a wheel rob each other of some of it.
        *sum = if *sum > 1.0 { *sum * 1.25 / (1.0 + 0.25 * *sum) } else { *sum };
        total += *sum;
    }
    // The more contacts are closed, the more they load the wires they share.
    let loaded = WHEEL / (1.0 + 0.012 * (total - 3.0).max(0.0));
    // What the pickups hear of the wheels beside them and of the ones on the
    // same shaft, and the hum of them all.
    let all = total.min(4.0) * 1.2e-4;
    for w in 0..WHEELS {
        let of = |w: usize| sum.get(w).copied().unwrap_or(0.0);
        let near = of(w.wrapping_sub(1)) + of(w + 1);
        let shaft = of(w.wrapping_sub(24)) + of(w + 24);
        state.goal[w] = (sum[w] + 0.001_5 * near + 0.002_5 * shaft + all) * loaded * TAPER[w];
    }
    let picked = &state.joined[if third { 4 } else { 3 }];
    for w in 0..WHEELS {
        state.hit_goal[w] = picked[w] * WHEEL * 1.3 * TAPER[w];
    }
}

/// Everything from the wheels to the microphones, for a few frames.
fn chunk(state: &mut State, p: &Ports, left: &mut [f32], right: &mut [f32]) {
    let rate = p.sample_rate;
    let n = left.len();
    let frames = n as f32;
    let mut sound = [0.0f32; CHUNK];
    let mut struck = [0.0f32; CHUNK];

    // How fast a contact is heard to close: at a full click it all but jumps.
    let soft = 0.002 * exp2(-6.5 * p.value(IN_CLICK));
    let quick = 1.0 - exp2(-1.442_695 / (soft * rate));
    let bend_to = p.value(IN_BEND);
    if state.bend != bend_to {
        let glide = part(frames, 0.004, rate);
        state.bend += (bend_to - state.bend) * glide;
        if abs(bend_to - state.bend) < 1.0e-6 {
            state.bend = bend_to;
        }
    }
    let pitch = if state.bend == 0.0 {
        4_294_967_296.0 / rate
    } else {
        exp2(state.bend / 6.0) * 4_294_967_296.0 / rate
    };
    if state.cached_pitch != pitch {
        state.cached_pitch = pitch;
        let qv = u32x4_splat(QUARTER);
        for (step, hz) in state.steps.iter_mut().zip(&HZ) {
            *step = (hz * pitch) as u32;
        }
        let mut w = 0;
        while w < LANES {
            unsafe {
                let st = v128_load(state.steps.as_ptr().add(w) as *const v128);
                v128_store(state.step_sines.as_mut_ptr().add(w) as *mut v128, sin4(st));
                v128_store(
                    state.step_cosines.as_mut_ptr().add(w) as *mut v128,
                    sin4(i32x4_add(st, qv)),
                );
            }
            w += 4;
        }
    }
    // Zero once the percussion is spent or was never on.
    let hitting = state.percussion > 0.0 && state.hit > 1.0e-4;
    if hitting {
        turn::<true>(state, quick, &mut sound[..n], &mut struck[..n]);
        let fade = 1.0 - exp2(-9.966 / (0.55 * rate));
        for x in struck[..n].iter_mut() {
            *x *= state.hit * state.percussion;
            state.hit -= state.hit * fade;
        }
    } else {
        turn::<false>(state, quick, &mut sound[..n], &mut struck[..n]);
        state.hit_gain = [0.0; LANES];
    }
    let mut heard = false;
    for (gain, goal) in state.gain.iter_mut().zip(&state.goal) {
        if *gain < 1.0e-7 && *goal == 0.0 {
            *gain = 0.0;
        }
        heard |= *gain != 0.0;
    }
    if hitting {
        for (gain, goal) in state.hit_gain.iter_mut().zip(&state.hit_goal) {
            if *gain < 1.0e-7 && *goal == 0.0 {
                *gain = 0.0;
            }
        }
    }

    let knob = part(frames, 0.015, rate);
    scan(state, p.value(IN_VIBRATO), knob, rate, &mut sound[..n]);
    if hitting {
        for (sound, struck) in sound[..n].iter_mut().zip(&struck[..n]) {
            *sound += struck;
        }
    }
    warm(state, p.value(IN_DRIVE), knob, rate, &mut sound[..n]);

    // Two filters in one: what goes to the drum and what goes to the horn.
    let g = state.split_g;
    let scale = state.split_scale;
    let paper = state.paper;
    let mut high = [0.0f32; CHUNK];
    let mut low = [0.0f32; CHUNK];
    let [mut a, mut b] = state.split;
    let [mut c, mut d] = state.speaker;
    for i in 0..n {
        let top = (sound[i] - (g + 2.0) * a - b) * scale;
        let mid = g * top + a;
        a = g * top + mid;
        let bottom = g * mid + b;
        b = g * mid + bottom;
        c += (-top - c) * paper;
        d += (c - d) * paper;
        high[i] = d;
        low[i] = bottom;
    }
    state.split = [flush(a), flush(b)];
    state.speaker = [flush(c), flush(d)];

    let was = state.rotary;
    state.rotary += (p.value(IN_ROTARY) - state.rotary) * knob;
    let amount = (was, state.rotary);
    let rotor = p.value(IN_ROTOR).clamp(0.0, 1.0);
    let at = state.at as usize;
    for i in 0..n {
        state.horn.ring[(at + i) % RING] = high[i];
        state.drum.ring[(at + i) % RING] = low[i];
    }
    let mut mix = [[0.0f32; CHUNK]; 2];
    let horn_soft = state.horn_soft;
    let drum_soft = state.drum_soft;
    let from = state.horn.place;
    spin(&mut state.horn, HORN, (0.33, 0.55), rotor, frames, rate);
    let turned = state.horn.speed * frames / rate;
    listen(&mut state.horn, at, (from, turned), amount, rate, horn_soft, &HORN_HEARD, &mut mix, n);
    let from = state.drum.place;
    spin(&mut state.drum, DRUM, (1.5, 1.2), rotor, frames, rate);
    let turned = state.drum.speed * frames / rate;
    listen(&mut state.drum, at, (from, turned), amount, rate, drum_soft, &DRUM_HEARD, &mut mix, n);
    state.at = ((at + n) % RING) as u32;

    let step = (p.value(IN_LEVEL) - state.level) * knob / frames;
    for i in 0..n {
        state.level += step;
        left[i] = mix[0][i] * state.level;
        right[i] = mix[1][i] * state.level;
    }
    let playing = heard || hitting || (state.moving_mask[0] | state.moving_mask[1]) != 0 || state.keys.iter().any(|k| k.on);
    let was = state.quiet;
    state.quiet = if playing { 0 } else { was.saturating_add(n as u32) };
    if state.quiet > 2 * RING as u32 {
        // All that rang has run out: leave nothing behind.
        state.line = [0.0; RING];
        state.line_low = 0.0;
        state.up = [[0.0; 2]; 6];
        state.down = [[0.0; 2]; 6];
        state.block = [0.0; 2];
        state.split = [0.0; 2];
        state.speaker = [0.0; 2];
        for it in [&mut state.horn, &mut state.drum] {
            it.ring = [0.0; RING];
            it.low = [0.0; 2];
        }
    }
}

/// Turn every wheel for as long as `sound` is and add up what the pickups
/// hear, and with `HIT` apart from it what the percussion picks. The worst
/// loop of all: four wheels at once, held in registers.
#[inline(never)]
fn turn<const HIT: bool>(state: &mut State, quick: f32, sound: &mut [f32], struck: &mut [f32]) {
    let n = sound.len().min(CHUNK);
    let mut sums = [f32x4_splat(0.0); CHUNK];
    let mut hits = [f32x4_splat(0.0); CHUNK];
    let quick = f32x4_splat(quick);
    let qv = u32x4_splat(QUARTER);
    let n_u32 = u32x4_splat(n as u32);
    let mut w = 0;
    while w < LANES {
        // Every table holds LANES numbers and `w` goes by fours below that.
        let four = |from: &[f32; LANES]| unsafe { v128_load(from.as_ptr().add(w) as *const v128) };
        let ph = unsafe { v128_load(state.phase.as_ptr().add(w) as *const v128) };
        let st = unsafe { v128_load(state.steps.as_ptr().add(w) as *const v128) };
        unsafe {
            v128_store(
                state.phase.as_mut_ptr().add(w) as *mut v128,
                i32x4_add(ph, i32x4_mul(st, n_u32)),
            );
        }
        let (mut gain, goal) = (four(&state.gain), four(&state.goal));
        let (mut hit, hit_goal) = if HIT {
            (four(&state.hit_gain), four(&state.hit_goal))
        } else {
            (f32x4_splat(0.0), f32x4_splat(0.0))
        };
        let active = v128_any_true(v128_or(gain, goal)) || (HIT && v128_any_true(v128_or(hit, hit_goal)));
        if !active {
            w += 4;
            continue;
        }
        let mut s = sin4(ph);
        let mut c = sin4(i32x4_add(ph, qv));
        let (ds, dc) = (four(&state.step_sines), four(&state.step_cosines));
        // A wheel is not quite round: a little of its second and third
        // harmonic, as s (1 + 3t + 2dc - 4tss).
        let (second, third) = (four(&SECOND), four(&THIRD));
        let one = f32x4_add(f32x4_splat(1.0), f32x4_mul(third, f32x4_splat(3.0)));
        let two = f32x4_mul(second, f32x4_splat(2.0));
        let three = f32x4_mul(third, f32x4_splat(4.0));
        if !HIT && i32x4_all_true(f32x4_eq(gain, goal)) {
            for i in 0..n {
                let bent = f32x4_sub(f32x4_add(one, f32x4_mul(two, c)), f32x4_mul(three, f32x4_mul(s, s)));
                let wave = f32x4_mul(s, bent);
                sums[i] = f32x4_add(sums[i], f32x4_mul(wave, gain));
                let next = f32x4_add(f32x4_mul(s, dc), f32x4_mul(c, ds));
                c = f32x4_sub(f32x4_mul(c, dc), f32x4_mul(s, ds));
                s = next;
            }
        } else {
            for i in 0..n {
                let bent = f32x4_sub(f32x4_add(one, f32x4_mul(two, c)), f32x4_mul(three, f32x4_mul(s, s)));
                let wave = f32x4_mul(s, bent);
                gain = f32x4_add(gain, f32x4_mul(f32x4_sub(goal, gain), quick));
                sums[i] = f32x4_add(sums[i], f32x4_mul(wave, gain));
                if HIT {
                    hit = f32x4_add(hit, f32x4_mul(f32x4_sub(hit_goal, hit), quick));
                    hits[i] = f32x4_add(hits[i], f32x4_mul(wave, hit));
                }
                let next = f32x4_add(f32x4_mul(s, dc), f32x4_mul(c, ds));
                c = f32x4_sub(f32x4_mul(c, dc), f32x4_mul(s, ds));
                s = next;
            }
            unsafe {
                v128_store(state.gain.as_mut_ptr().add(w) as *mut v128, gain);
                if HIT {
                    v128_store(state.hit_gain.as_mut_ptr().add(w) as *mut v128, hit);
                }
            }
        }
        w += 4;
    }
    let add = |x: v128| {
        f32x4_extract_lane::<0>(x) + f32x4_extract_lane::<1>(x) + f32x4_extract_lane::<2>(x) + f32x4_extract_lane::<3>(x)
    };
    for i in 0..n {
        sound[i] = add(sums[i]);
        if HIT {
            struck[i] = add(hits[i]);
        }
    }
}

/// The sample `back` samples before `at`, between the ones that are there.
#[inline(always)]
fn read(ring: &[f32; RING], at: usize, back: f32) -> f32 {
    let whole = back as usize;
    let f = back - whole as f32;
    let get = |k: usize| ring[(at + 2 * RING - whole - k) % RING];
    // The one after is not there yet when `back` is under one sample.
    let (a, b, c) = (get(0), get(1), get(2));
    let z = if whole == 0 { 3.0 * (a - b) + c } else { ring[(at + 2 * RING - whole + 1) % RING] };
    let (up, down) = (0.5 * (b - z), 0.5 * (c - a));
    let d = a - b;
    a + f * (up + f * (-3.0 * d - 2.0 * up - down + f * (2.0 * d + up + down)))
}

/// The scanner: the sound mixed with itself, late by a time that goes up
/// and down in a line.
fn scan(state: &mut State, to: f32, knob: f32, rate: f32, sound: &mut [f32]) {
    let n = sound.len();
    let at = state.at as usize;
    for (i, x) in sound.iter().enumerate() {
        state.line[(at + i) % RING] = *x;
    }
    let was = state.vibrato;
    state.vibrato += (to - state.vibrato) * knob;
    if abs(state.vibrato - to) < 1.0e-4 {
        state.vibrato = to;
    }
    let late = |state: &State, amount: f32| {
        let (s, _) = round(state.scanner);
        // A line that goes up and down, its corners rounded.
        let line = s - (3.0 * s - 4.0 * s * s * s) * 0.08;
        amount * rate * 0.000_5 * (1.05 + line * 0.93)
    };
    let mut back = late(state, was);
    state.scanner += SCANNER * n as f32 / rate;
    state.scanner -= (state.scanner as i32) as f32;
    if was == 0.0 && state.vibrato == 0.0 {
        return;
    }
    let step = (late(state, state.vibrato) - back) / n as f32;
    let (mut wet, more) = (0.38 * was, 0.38 * (state.vibrato - was) / n as f32);
    let soft = part(1.0, 1.0 / (core::f32::consts::TAU * 6500.0), rate);
    for (i, x) in sound.iter_mut().enumerate() {
        back += step;
        wet += more;
        let heard = read(&state.line, at + i, back);
        state.line_low += (heard - state.line_low) * soft;
        *x += (state.line_low * 1.1 - *x) * wet;
    }
    state.line_low = flush(state.line_low);
}

/// How a tube bends what it is given: more on one side than on the other.
#[inline(always)]
fn tube(x: f32) -> f32 {
    let x = (x + 0.3).clamp(-3.0, 3.0);
    x * (27.0 + x * x) / (27.0 + 9.0 * x * x)
}

/// The tube, at twice the rate. One note comes out as loud as it went in, a
/// chord is pushed together.
#[inline(never)]
fn warm(state: &mut State, to: f32, knob: f32, rate: f32, sound: &mut [f32]) {
    let set = |drive: f32| {
        let push = 0.9 + 11.0 * drive * drive;
        (push, 0.36 * (1.0 + 0.1 * drive) / (tube(0.18 * push) - tube(-0.18 * push)))
    };
    let (mut push, mut back) = set(state.drive);
    state.drive += (to - state.drive) * knob;
    let (push_to, back_to) = set(state.drive);
    let n = sound.len() as f32;
    let steps = ((push_to - push) / n, (back_to - back) / n);
    let keep = 1.0 - core::f32::consts::TAU * 12.0 / rate;
    let rest = tube(0.0);
    let (mut up, mut down) = (state.up, state.down);
    let [mut before, mut after] = state.block;
    for x in sound.iter_mut() {
        push += steps.0;
        back += steps.1;
        let mut two = [*x * push; 2];
        halves(&mut up, &mut two);
        two = [tube(two[1]) - rest, tube(two[0]) - rest];
        halves(&mut down, &mut two);
        let bent = 0.5 * (two[0] + two[1]) * back;
        after = bent - before + keep * after;
        before = bent;
        *x = after;
    }
    for held in up.iter_mut().chain(down.iter_mut()).flatten() {
        *held = flush(*held);
    }
    (state.up, state.down) = (up, down);
    state.block = [flush(before), flush(after)];
}

/// The two halves of the half-band filter, side by side.
#[inline(always)]
fn halves(held: &mut [[f32; 2]; 6], x: &mut [f32; 2]) {
    for i in 0..6 {
        let side = i & 1;
        let out = HALF[i] * (x[side] - held[i][1]) + held[i][0];
        held[i] = [x[side], out];
        x[side] = out;
    }
}

/// How a rotor is heard.
struct Heard {
    /// Which way it turns.
    way: f32,
    /// Seconds from its middle to its edge.
    radius: f32,
    /// How much quieter it is when it looks away, and how much duller.
    quieter: f32,
    duller: f32,
    /// Where the filter for that starts, in Hz.
    from: f32,
    /// What comes back from the cabinet's walls, and when on each side.
    echo: f32,
    late: [f32; 2],
    /// What makes up for the loudness that turning takes.
    gain: f32,
}

const HORN_HEARD: Heard = Heard {
    way: 1.0,
    radius: 0.000_5,
    quieter: 0.26,
    duller: 0.62,
    from: 2200.0,
    echo: 0.2,
    late: [0.001_3, 0.001_9],
    gain: 1.45,
};
const DRUM_HEARD: Heard = Heard {
    way: -1.0,
    radius: 0.000_35,
    quieter: 0.2,
    duller: 0.3,
    from: 300.0,
    echo: 0.0,
    late: [0.0; 2],
    gain: 1.22,
};
/// Where the two microphones stand, in turns from the front.
const MICROPHONES: [f32; 2] = [-0.2, 0.2];

/// Add to `mix` what each microphone hears of a rotor that goes from a place
/// on by some turns. With an amount of 0 it stands still and looks at both.
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn listen(
    it: &mut Rotor,
    at: usize,
    (from, turned): (f32, f32),
    amount: (f32, f32),
    rate: f32,
    soft: f32,
    how: &Heard,
    mix: &mut [[f32; CHUNK]; 2],
    n: usize,
) {
    if amount.0 == 0.0 && amount.1 == 0.0 {
        let mut low0 = it.low[0];
        let mut low1 = it.low[1];
        for i in 0..n {
            let x = it.ring[(at + i) % RING];
            low0 += (x - low0) * soft;
            low1 += (x - low1) * soft;
            mix[0][i] += x;
            mix[1][i] += x;
        }
        it.low = [flush(low0), flush(low1)];
        return;
    }
    let each = 1.0 / n as f32;
    for (side, mix) in mix.iter_mut().enumerate() {
        // How late, how loud and how bright it is, and its echo.
        let set = |place: f32, amount: f32| {
            let (_, towards) = round(place * how.way - MICROPHONES[side]);
            let away = 0.5 * (1.0 - towards) * amount;
            [
                away * 2.0 * how.radius * rate,
                (1.0 - 2.0 * how.quieter * away) * (1.0 + (how.gain - 1.0) * amount),
                1.0 - how.duller * away,
                (how.late[side] * amount + (amount - away) * 2.0 * how.radius) * rate,
                how.echo * amount * (1.0 - 2.0 * how.quieter * (amount - away)),
            ]
        };
        let mut now = set(from, amount.0);
        let then = set(from + turned, amount.1);
        let mut steps = [0.0; 5];
        for k in 0..5 {
            steps[k] = (then[k] - now[k]) * each;
        }
        let mut low = it.low[side];
        for (i, mix) in mix[..n].iter_mut().enumerate() {
            for k in 0..5 {
                now[k] += steps[k];
            }
            let [late, loud, bright, echo_late, echo] = now;
            let mut x = read(&it.ring, at + i, late);
            if how.echo > 0.0 {
                x += read(&it.ring, at + i, echo_late) * echo;
            }
            low += (x - low) * soft;
            *mix += (low + (x - low) * bright) * loud;
        }
        it.low[side] = flush(low);
    }
}

/// Zero for a number so small that the processor would slow down on it, and
/// for one that is none.
fn flush(x: f32) -> f32 {
    if abs(x) > 1.0e-15 && abs(x) < 1.0e6 {
        x
    } else {
        0.0
    }
}

/// How fast each wheel's teeth go by. All sit on one motor of 20 turns a
/// second, geared by whole numbers: within a cent or two of even tuning.
static HZ: [f32; LANES] = {
    let gears = [
        (85.0, 104.0),
        (71.0, 82.0),
        (67.0, 73.0),
        (105.0, 108.0),
        (103.0, 100.0),
        (84.0, 77.0),
        (74.0, 64.0),
        (98.0, 80.0),
        (96.0, 74.0),
        (88.0, 64.0),
        (67.0, 46.0),
        (108.0, 70.0),
    ];
    let mut table = [0.0; LANES];
    let mut w = 0;
    while w < WHEELS {
        // The last seven have no wheel of 256 teeth, but one of 192.
        let (gear, teeth) = if w < 84 { (gears[w % 12], (2 << (w / 12)) as f32) } else { (gears[w % 12 + 5], 192.0) };
        table[w] = 20.0 * gear.0 / gear.1 * teeth;
        w += 1;
    }
    table
};

/// How loud each wheel is beside the others: the highest a little softer,
/// as their filters leave them.
static TAPER: [f32; LANES] = {
    let mut table = [0.0; LANES];
    let mut w = 0;
    while w < WHEELS {
        table[w] = if w < 54 { 1.0 } else { 1.0 - 0.3 * (w - 54) as f32 / 36.0 };
        w += 1;
    }
    table
};

/// How much of its second and third harmonic each wheel has: the lowest
/// octave is cut squarer, the rest is all but round.
static SECOND: [f32; LANES] = harmonic(0.012, 0.008, 0.003);
static THIRD: [f32; LANES] = harmonic(0.11, 0.008, 0.002);

const fn harmonic(pedals: f32, low: f32, high: f32) -> [f32; LANES] {
    let mut table = [0.0; LANES];
    let mut w = 0;
    while w < WHEELS {
        table[w] = if w < 12 { pedals } else { low + (high - low) * (w - 12) as f32 / 79.0 };
        w += 1;
    }
    table
}
