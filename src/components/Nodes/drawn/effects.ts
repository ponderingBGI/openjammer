/**
 * What an effect does to a sound, drawn: a filter as its curve, a distortion
 * as a wave bent out of shape, a delay as its echoes, a reverb as its tail.
 * What moves by itself is in `moving.ts`, what listens for how loud it is in `loudness.ts`.
 */

import { EDGE, HEIGHT, MIDDLE, RIGHT, WHOLE, WIDTH, clamp, percent, round, seconds, steps, through, type Bead, type Drawing, type Point } from './drawing';
import { LOUDNESS } from './loudness';
import { MOVING } from './moving';

// ── Filter ──────────────────────────────────────────────────────────────────

/** 20 Hz to 20 kHz, every octave as wide as the next. */
const OCTAVES = Math.log(1000);
const hertzAt = (x: number) => 20 * Math.exp(((x - EDGE) / (RIGHT - EDGE)) * OCTAVES);
const xOfHertz = (hertz: number) => EDGE + (Math.log(hertz / 20) / OCTAVES) * (RIGHT - EDGE);
/** The loudest it draws, a little over what the highest resonance gives, and how much of a decibel a pixel is. */
const LOUDEST = 32;
const DECIBELS = 68 / HEIGHT;
const yOfDecibels = (decibels: number) => (LOUDEST - decibels) / DECIBELS;
const decibelsAt = (y: number) => LOUDEST - y * DECIBELS;
/** Below the drawing. */
const SILENT = -60;

/** What the engine's filter (`kinds/audio.filter`) does at each of its modes to a frequency, in decibels. */
function response(hertz: number, cutoff: number, q: number): [low: number, high: number, band: number, notch: number] {
    // The engine's filter bends the top of the range as every digital one does; drawn at 48 kHz.
    const bend = (f: number) => Math.tan((Math.PI * Math.min(f, 23_900)) / 48_000);
    const w = bend(hertz) / bend(cutoff);
    const below = (1 - w * w) ** 2 + (w / q) ** 2;
    const loud = (power: number) => Math.max(SILENT, 10 * Math.log10(Math.max(1e-9, power / below)));
    return [loud(1), loud(w ** 4), loud((w / q) ** 2), loud((1 - w * w) ** 2)];
}

/** From one side to the other through the cutoff, closest together there, where the curve is sharpest. */
const HALF = steps(48).map((t) => 1 - (1 - t) ** 2);

const hertz = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 1 : 2)} kHz` : `${Math.round(value)} Hz`);

const filter: Drawing = {
    ports: ['cutoff', 'resonance', 'mode'],
    pose: ({ cutoff, resonance, mode }) => [
        xOfHertz(cutoff!), yOfDecibels(20 * Math.log10(resonance!)),
        ...[0, 1, 2, 3].map((one) => (one === clamp(Math.round(mode!), 0, 3) ? WHOLE : 0)),
    ],
    paths: ([x = 0, y = 0, ...modes]) => {
        const at = clamp(x, 0, WIDTH);
        const [cutoff, q] = [hertzAt(at), 10 ** (decibelsAt(y) / 20)];
        const all = modes.reduce((sum, part) => sum + part, 0) || 1;
        const height = (place: number) => {
            const each = response(hertzAt(place), cutoff, q);
            return yOfDecibels(each.reduce((sum, decibels, i) => sum + (decibels * modes[i]!) / all, 0));
        };
        const places = [...HALF.map((t) => t * at), ...HALF.map((t) => WIDTH - t * (WIDTH - at)).reverse().slice(1)];
        const curve = through(places.map((place): Point => [place, height(place)]));
        // A sharper band or notch is no louder: a stem joins the bead to its curve there.
        return { before: `M0 ${round(yOfDecibels(0))}H${WIDTH}M${round(at)} ${round(y)}V${round(height(at))}`, line: curve, body: `${curve}V${HEIGHT}H0Z` };
    },
    beads: [{
        at: ([x = 0, y = 0]) => [x, y],
        x: { port: 'cutoff', value: hertzAt },
        y: { port: 'resonance', value: (y) => 10 ** (decibelsAt(y) / 20) },
        reads: ({ cutoff, resonance }) => `${hertz(cutoff!)}  Q ${resonance!.toFixed(resonance! >= 10 ? 1 : 2)}`,
    }],
};

// ── EQ ──────────────────────────────────────────────────────────────────────

/** How many pixels a decibel is: the most a band gives or takes is just in sight. */
const PER_DECIBEL = (MIDDLE - EDGE) / 18;
const yOfGain = (decibels: number) => MIDDLE - decibels * PER_DECIBEL;
const gainOf = (y: number) => (MIDDLE - y) / PER_DECIBEL;
const ACROSS = steps(117).map((t) => t * WIDTH);

/** What a band of the engine's EQ (`kinds/audio.eq`) does to a frequency, in decibels: `m` is how much of the sound, its middle and its low part it gives. */
function bandAt(hertz: number, turn: number, k: number, m: readonly [number, number, number]): number {
    const w = Math.tan((Math.PI * Math.min(hertz, 23_900)) / 48_000) / turn;
    const [re, im] = [1 - w * w, k * w];
    const [up, across] = [m[0] * re + m[2], m[0] * im + m[1] * w];
    return 10 * Math.log10((up * up + across * across) / (re * re + im * im));
}

const eq: Drawing = {
    ports: ['low', 'low_freq', 'mid', 'mid_freq', 'mid_q', 'high', 'high_freq'],
    pose: (values) => [
        xOfHertz(values['low_freq']!), yOfGain(values['low']!), xOfHertz(values['mid_freq']!), yOfGain(values['mid']!),
        xOfHertz(values['high_freq']!), yOfGain(values['high']!), Math.log2(values['mid_q']!) * WHOLE,
    ],
    paths: ([lowX = 0, lowY = 0, midX = 0, midY = 0, highX = 0, highY = 0, sharp = 0]) => {
        const turn = (x: number) => Math.tan((Math.PI * Math.min(hertzAt(x), 21_600)) / 48_000);
        const half = (y: number) => 10 ** (gainOf(y) / 40);
        const [low, mid, high] = [half(lowY), half(midY), half(highY)];
        const k = 1 / (2 ** (sharp / WHOLE) * mid);
        const curve = through(ACROSS.map((x): Point => {
            const hertz = hertzAt(x);
            return [x, yOfGain(
                bandAt(hertz, turn(lowX) / Math.sqrt(low), Math.SQRT2, [1, Math.SQRT2 * (low - 1), low * low - 1])
                + bandAt(hertz, turn(midX), k, [1, k * (mid * mid - 1), 0])
                + bandAt(hertz, turn(highX) * Math.sqrt(high), Math.SQRT2, [high * high, Math.SQRT2 * (1 - high) * high, 1 - high * high]),
            )];
        }));
        return { before: `M0 ${MIDDLE}H${WIDTH}`, line: curve, body: `${curve}V${MIDDLE}H0Z` };
    },
    beads: ([['low', 0], ['mid', 2], ['high', 4]] as const).map(([band, at]) => ({
        at: (pose) => [pose[at] ?? 0, pose[at + 1] ?? 0],
        x: { port: `${band}_freq`, value: hertzAt },
        y: { port: band, value: gainOf },
        reads: (values) => `${hertz(values[`${band}_freq`]!)}  ${values[band]! > 0 ? '+' : ''}${values[band]!.toFixed(1).replace(/^-(?=0\.0$)/, '')} dB`,
    })),
};

// ── Pitch shift ─────────────────────────────────────────────────────────────

const MIDDLE_X = WIDTH / 2;
const xOfShift = (shift: number) => MIDDLE_X + (shift / 24) * (RIGHT - MIDDLE_X);
const TALL = MIDDLE - EDGE;
/** How long a wave of the sound that comes in is drawn. */
const PERIOD = 48;
const NEAR = steps(465).map((t) => t * WIDTH);

/** The sound as a wave, and its copy as one that is shorter the higher it is: both have a crest where the bead is. */
const pitch: Drawing = {
    ports: ['shift', 'fine', 'mix'],
    pose: ({ shift, fine, mix }) => [xOfShift(shift!), MIDDLE - mix! * TALL, (fine! / 100) * WHOLE],
    paths: ([x = 0, y = 0, fine = 0]) => {
        const shift = ((x - MIDDLE_X) / (RIGHT - MIDDLE_X)) * 24 + fine / WHOLE;
        const wave = (period: number, tall: number) => through(NEAR.map((at): Point => [at, MIDDLE - tall * Math.cos(((at - x) / period) * 2 * Math.PI)]));
        const copy = wave(PERIOD / 2 ** (shift / 12), MIDDLE - y);
        return { before: wave(PERIOD, TALL - (MIDDLE - y)), line: copy, body: `${copy}V${MIDDLE}H0Z` };
    },
    beads: [{
        at: ([x = 0, y = 0]) => [x, y],
        x: { port: 'shift', value: (x) => ((x - MIDDLE_X) / (RIGHT - MIDDLE_X)) * 24 },
        y: { port: 'mix', value: (y) => (MIDDLE - y) / TALL },
        reads: ({ shift, mix }) => `${shift! > 0 ? '+' : ''}${Math.round(shift!)}  ${percent(mix!)}`,
    }],
};

// ── Pitch correction ────────────────────────────────────────────────────────

/** Three notes of a voice: where each begins, how high it is sung and where the key is that it belongs to. */
const SUNG = [{ from: -WIDTH, sung: 70, key: 84 }, { from: 70, sung: 66, key: 24 }, { from: 162, sung: 40, key: 56 }] as const;
const [, SECOND] = SUNG;
/** The longest and the shortest way from one key to the next. */
const [SLOW, SOON] = [76, 4];
const waver = (x: number) => 3.5 * Math.sin(x / 3.4);
const ease = (t: number) => t * t * (3 - 2 * t);

/** The line a voice sings, and the one it is drawn to: from key to key, the sooner the steeper. */
const tune: Drawing = {
    ports: ['time', 'amount'],
    pose: ({ time, amount }) => [SECOND.from + SOON + Math.sqrt(time! / 0.5) * SLOW, SECOND.sung + amount! * (SECOND.key - SECOND.sung)],
    paths: ([x = 0, y = 0]) => {
        const amount = (y - SECOND.sung) / (SECOND.key - SECOND.sung);
        const way = Math.max(1, x - SECOND.from);
        // What is quicker than the way takes is kept: a vibrato is gone only when it jumps.
        const kept = 1 - amount * (1 - clamp((way - SOON) / 26, 0, 1));
        const height = (at: number, high: (note: (typeof SUNG)[number]) => number, within: number) =>
            SUNG.reduce((from, note) => from + (high(note) - from) * ease(clamp((at - note.from) / within, 0, 1)), high(SUNG[0]));
        const sung = through(ACROSS.map((at): Point => [at, height(at, (note) => note.sung, 22) + waver(at)]));
        const out = through(ACROSS.map((at): Point => [
            at,
            height(at, (note) => note.sung + amount * (note.key - note.sung), way) + kept * waver(at) * clamp(Math.abs(at - x) / 12, 0, 1),
        ]));
        return { before: sung, line: out, body: `${out}V${HEIGHT}H0Z` };
    },
    beads: [{
        at: ([x = 0, y = 0]) => [x, y],
        x: { port: 'time', value: (x) => 0.5 * (Math.max(0, x - SECOND.from - SOON) / SLOW) ** 2 },
        y: { port: 'amount', value: (y) => (y - SECOND.sung) / (SECOND.key - SECOND.sung) },
        reads: ({ time, amount }) => `${seconds(time!)}  ${percent(amount!)}`,
    }],
};

// ── Distortion ──────────────────────────────────────────────────────────────

/** How high a wave at a level of 1 is: twice as loud still fits. */
const ONE = (MIDDLE - EDGE) / 2;
/** Two turns of a wave. */
const WAVE = steps(121).map((t): Point => [t * WIDTH, Math.sin(t * 4 * Math.PI)]);
const DRIVEN = RIGHT - EDGE;

const distortion: Drawing = {
    ports: ['drive', 'level'],
    drawsSound: true,
    pose: ({ drive, level }) => [EDGE + drive! * DRIVEN, MIDDLE - level! * ONE],
    paths: ([x = 0, y = 0], sound) => {
        // While a sound goes through it is that sound, not the one drawn to show what would happen.
        if (sound && sound.peak > 0) {
            const last = sound.wave.length - 1;
            const heard = through(sound.wave.map((part, i): Point => [(i / last) * WIDTH, MIDDLE - part * sound.peak * ONE]));
            return { before: `M0 ${round(y)}H${WIDTH}`, line: heard, body: `${heard}V${MIDDLE}H0Z` };
        }
        // The engine's curve (`kinds/audio.distortion`), which leaves the loudest of a full wave where it was.
        const push = Math.max(0, (x - EDGE) / DRIVEN) * 31.83;
        const wave = through(WAVE.map(([at, sound]) => [at, MIDDLE - (((1 + push) * sound) / (1 + push * Math.abs(sound))) * (MIDDLE - y)]));
        return {
            before: `${through(WAVE.map(([at, sound]) => [at, MIDDLE - sound * ONE]))}M0 ${round(y)}H${WIDTH}`,
            line: wave,
            body: `${wave}V${MIDDLE}H0Z`,
        };
    },
    beads: [{
        at: ([x = 0, y = 0]) => [x, y],
        x: { port: 'drive', value: (x) => (x - EDGE) / DRIVEN },
        y: { port: 'level', value: (y) => (MIDDLE - y) / ONE },
        reads: ({ drive, level }) => `${percent(drive!)}  ×${level!.toFixed(2)}`,
    }],
};

// ── Bitcrusher ──────────────────────────────────────────────────────────────

/** From 200 Hz to all of it, every octave as wide as the next. */
const RATES = Math.log(48_000 / 200);
const rateAt = (x: number) => 200 * Math.exp((clamp(x - EDGE, 0, DRIVEN) / DRIVEN) * RATES);
/** One bit is just under the middle, where the steps are as high as the wave. */
const BITS_LOW = HEIGHT - EDGE;
const PER_BIT = (BITS_LOW - EDGE) / 15;
const bitsAt = (y: number) => 1 + (BITS_LOW - y) / PER_BIT;
/** How many of its samples the wave in the picture has at the lowest rate and at the highest. */
const [FEWEST, MOST_DRAWN] = [5, 116];

/** The wave stands still between two samples, each on the step that is nearest. */
const crush: Drawing = {
    ports: ['rate', 'bits', 'mix'],
    pose: ({ rate, bits, mix }) => [EDGE + (Math.log(rate! / 200) / RATES) * DRIVEN, BITS_LOW - (bits! - 1) * PER_BIT, mix! * WHOLE],
    paths: ([x = 0, y = 0, part = 0]) => {
        const tall = MIDDLE - EDGE;
        const step = 2 ** (1 - Math.max(1, bitsAt(y)));
        const samples = FEWEST * (MOST_DRAWN / FEWEST) ** (clamp(x - EDGE, 0, DRIVEN) / DRIVEN);
        const wave = (t: number) => Math.sin(t * 4 * Math.PI);
        const line = through(steps(233).map((t): Point => {
            const held = Math.round(wave(Math.floor(t * samples + 1e-6) / samples) / step) * step;
            return [t * WIDTH, MIDDLE - tall * (wave(t) + (part / WHOLE) * (held - wave(t)))];
        }));
        return { before: through(WAVE.map(([at, sound]) => [at, MIDDLE - sound * tall])), line, body: `${line}V${MIDDLE}H0Z` };
    },
    beads: [{
        at: ([x = 0, y = 0]) => [x, y],
        x: { port: 'rate', value: rateAt },
        y: { port: 'bits', value: bitsAt },
        reads: ({ rate, bits }) => `${hertz(rate!)}  ${bits!.toFixed(1).replace(/\.0$/, '')} bit`,
    }],
};

// ── Volume ──────────────────────────────────────────────────────────────────

/** How high a sound stands that is made so many times as loud: the most there is, four times, fills the picture. */
const heightOfGain = (gain: number) => Math.sqrt(clamp(gain, 0, 4) / 4) * (MIDDLE - EDGE);
const gainAt = (y: number) => 4 * (Math.max(0, MIDDLE - y) / (MIDDLE - EDGE)) ** 2;
const decibels = (gain: number) => (gain > 0.001 ? `${(20 * Math.log10(gain)).toFixed(1).replace(/^-(?=0\.0$)/, '')} dB` : 'silent');
/** Eight turns of a wave, as parts of its height. */
const TURNS = steps(161).map((t) => Math.sin(t * 16 * Math.PI));

const gain: Drawing = {
    ports: ['gain', 'glide'],
    drawsSound: true,
    // The longer it takes to get there, the longer the way.
    pose: ({ gain, glide }) => [MIDDLE - heightOfGain(gain!), 70 + glide! * 110],
    paths: ([y = 0, way = 70], sound) => {
        const heard = sound && sound.peak > 0 ? sound : undefined;
        // It comes in on the left as loud as it is and leaves on the right as loud as it is made.
        const [comes, goes] = heard ? [heightOfGain(heard.peak / Math.max(0.001, gainAt(y))), heightOfGain(heard.peak)] : [heightOfGain(1), MIDDLE - y];
        const height = (along: number) => {
            const t = clamp((along * WIDTH - EDGE) / way, 0, 1);
            return comes + (goes - comes) * t * t * (3 - 2 * t);
        };
        const parts = heard?.wave ?? TURNS;
        const edge = (side: 1 | -1) => steps(25).map((t): Point => [t * WIDTH, MIDDLE - side * height(t)]);
        return {
            before: `M0 ${round(MIDDLE - heightOfGain(1))}H${WIDTH}M0 ${round(MIDDLE + heightOfGain(1))}H${WIDTH}`,
            line: through(parts.map((part, i): Point => [(i / (parts.length - 1)) * WIDTH, MIDDLE - part * height(i / (parts.length - 1))])),
            body: `${through([...edge(1), ...edge(-1).reverse()])}Z`,
        };
    },
    beads: [{
        at: ([y = 0]) => [RIGHT, y],
        y: { port: 'gain', value: gainAt },
        reads: ({ gain }) => decibels(gain!),
    }],
};

// ── A DJ's three bands ──────────────────────────────────────────────────────

/** Where the bands meet, as in the engine (`kinds/audio.isolator`), and a place in the middle of each. */
const MEET = [250, 2500] as const;
const BANDS = [70, 790, 8000].map(xOfHertz);
/** Gone is at the bottom, as it was in the middle, twice as loud at the top. */
const yOfBand = (level: number) => HEIGHT - EDGE - (clamp(level, 0, 2) / 2) * (HEIGHT - 2 * EDGE);
const levelOfBand = (y: number) => (2 * (HEIGHT - EDGE - y)) / (HEIGHT - 2 * EDGE);
const bandBead = (port: 'low' | 'mid' | 'high', band: number): Bead => ({
    at: (pose) => [BANDS[band]!, pose[band] ?? 0],
    y: { port, value: levelOfBand },
    reads: (values) => decibels(values[port]!),
});

const isolator: Drawing = {
    ports: ['low', 'mid', 'high'],
    pose: ({ low, mid, high }) => [yOfBand(low!), yOfBand(mid!), yOfBand(high!)],
    paths: ([low = 0, mid = 0, high = 0]) => {
        const curve = through(steps(97).map((t): Point => {
            const x = t * WIDTH;
            const [under, over] = MEET.map((meet) => 1 / (1 + (hertzAt(x) / meet) ** 4)) as [number, number];
            return [x, under * low + (1 - under) * (over * mid + (1 - over) * high)];
        }));
        return { before: `M0 ${round(yOfBand(1))}H${WIDTH}`, line: curve, body: `${curve}V${HEIGHT}H0Z` };
    },
    beads: [bandBead('low', 0), bandBead('mid', 1), bandBead('high', 2)],
};

// ── Echoes, for the delay and the reverb ────────────────────────────────────

/** How high a sound this loud stands over the middle: quiet ones are seen too, as they are heard. */
const heightOf = (loud: number) => Math.sqrt(Math.max(0, loud)) * (MIDDLE - EDGE);
const loudAt = (y: number) => (Math.max(0, MIDDLE - y) / (MIDDLE - EDGE)) ** 2;

/** One short sound: it is there at once and dies away. */
export function burst(x: number, height: number, width: number): string {
    const half: Point[] = [[0, 1], [0.22, 0.5], [0.55, 0.16], [1, 0]];
    const edge = half.map(([along, up]): Point => [x + along * width, up * height]);
    return `${through([...edge.map(([at, up]): Point => [at, MIDDLE - up]), ...edge.reverse().map(([at, up]): Point => [at, MIDDLE + up])])}Z`;
}

// ── Delay ───────────────────────────────────────────────────────────────────

/** Four seconds, those far away closer together. */
const FAR = 4;
const xOfSeconds = (seconds: number) => EDGE + Math.sqrt(seconds / FAR) * (RIGHT - EDGE);
const secondsAt = (x: number) => FAR * (Math.max(0, x - EDGE) / (RIGHT - EDGE)) ** 2;
const ECHOES = 12;

const delay: Drawing = {
    ports: ['time', 'feedback', 'mix'],
    // The first echo and the second say all the others.
    pose: ({ time, feedback, mix }) => [xOfSeconds(time!), MIDDLE - heightOf(mix!), MIDDLE - heightOf(mix! * feedback!), heightOf(1 - mix!)],
    paths: ([x = 0, first = 0, second = 0, dry = 0]) => {
        const time = secondsAt(x);
        const [mix, next] = [loudAt(first), loudAt(second)];
        const kept = mix > 0 ? Math.min(0.9, next / mix) : 0;
        const echoes = Array.from({ length: ECHOES }, (_, n) => {
            const at = xOfSeconds(time * (n + 1));
            return at > WIDTH ? '' : burst(at, heightOf(mix * kept ** n), 16 - 8 * (at / WIDTH));
        }).join('');
        return { before: burst(EDGE, dry, 16), line: `M0 ${MIDDLE}H${WIDTH}`, body: echoes };
    },
    beads: [
        {
            at: ([x = 0, y = 0]) => [x, y],
            x: { port: 'time', value: secondsAt },
            y: { port: 'mix', value: loudAt },
            reads: ({ time, mix }) => `${seconds(time!)}  ${percent(mix!)}`,
        },
        {
            at: ([x = 0, , y = 0]) => [xOfSeconds(secondsAt(x) * 2), y],
            x: { port: 'time', value: (x) => secondsAt(x) / 2 },
            y: { port: 'feedback', value: (y, { mix }) => loudAt(y) / Math.max(0.02, mix!) },
            reads: ({ time, feedback }) => `${seconds(time!)}  ${percent(feedback!)}`,
        },
    ],
};

// ── Reverb ──────────────────────────────────────────────────────────────────

/** Where the tail begins, and how short the shortest is. */
const TAIL = EDGE + 16;
const SHORTEST = 36;
const LONGER = RIGHT - TAIL - SHORTEST;
/** How the tail falls to nothing. */
const fall = (t: number) => Math.max(0, 1 - t) ** 1.4;
/** Echoes too many to count, no two alike, and the same ones every time it is drawn. */
const RAYS = steps(58).map((t, i): Point => [t, 0.45 + 0.55 * ((Math.sin(i * 127.1 + 3) * 43_758.5453) % 1 + 1) % 1]);

const reverb: Drawing = {
    ports: ['size', 'damping', 'mix'],
    pose: ({ size, damping, mix }) => [TAIL + SHORTEST + size! * LONGER, MIDDLE - heightOf(mix!), damping! * WHOLE, heightOf(1 - mix!)],
    paths: ([end = 0, top = 0, soft = 0, dry = 0]) => {
        const [long, high] = [end - TAIL, MIDDLE - top];
        const edge = steps(24).map((t): Point => [TAIL + t * long, high * fall(t)]);
        // The high notes die sooner than the low ones, and the softer the walls the sooner.
        const sooner = 1 + (soft / WHOLE) * 2.4;
        const rays = RAYS.map(([t, loud]) => [round(TAIL + t * long), round(high * loud * fall(t * sooner))] as const).filter(([, up]) => up > 0.4);
        return {
            before: burst(EDGE, dry, 16),
            line: rays.map(([x, up]) => `M${x} ${round(MIDDLE - up)}V${round(MIDDLE + up)}`).join(''),
            body: `${through([...edge.map(([x, up]): Point => [x, MIDDLE - up]), ...edge.reverse().map(([x, up]): Point => [x, MIDDLE + up])])}Z`,
        };
    },
    beads: [
        { at: ([, y = 0]) => [TAIL, y], y: { port: 'mix', value: loudAt }, reads: ({ mix }) => percent(mix!) },
        { at: ([x = 0]) => [x, MIDDLE], x: { port: 'size', value: (x) => (x - TAIL - SHORTEST) / LONGER }, reads: ({ size }) => percent(size!) },
    ],
};

export const EFFECTS: Readonly<Record<string, Drawing>> = {
    'audio.gain': gain,
    'audio.isolator': isolator,
    'audio.filter': filter,
    'audio.eq': eq,
    'audio.pitch': pitch,
    'audio.tune': tune,
    'audio.distortion': distortion,
    'audio.crush': crush,
    'audio.delay': delay,
    'audio.reverb': reverb,
    ...MOVING,
    ...LOUDNESS,
};
