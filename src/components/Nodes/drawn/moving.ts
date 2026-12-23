/**
 * The effects that move by themselves, drawn as their slow wave: a chorus and
 * a flanger as the copy that drifts away from the sound and back, a phaser as
 * the tones it takes out, a tremolo as how loud it leaves the sound. The bead
 * is where the wave has gone the furthest: along for how often, up or down for how far.
 */

import { EDGE, HEIGHT, MIDDLE, RIGHT, WHOLE, WIDTH, clamp, percent, steps, through, type Drawing, type Point, type Way } from './drawing';

const SPAN = RIGHT - EDGE;
const hertz = (value: number) => `${value.toFixed(value >= 1 ? 1 : 2)} Hz`;

/** Where the crest is at a rate, the slower the further along, every octave as wide as the next. */
const crestOf = (rate: number, least: number, most: number) => RIGHT - (Math.log(rate / least) / Math.log(most / least)) * SPAN;
const rateWay = (least: number, most: number): Way => ({ port: 'rate', value: (x) => least * (most / least) ** ((RIGHT - x) / SPAN) });
/** The slow wave at a place, with its crest at `crest`: more than one of them is seen, but for the slowest. */
const waveAt = (x: number, crest: number) => Math.cos(((x - crest) / (1.6 * Math.max(1, crest))) * 2 * Math.PI);
const PLACES = steps(233).map((t) => t * WIDTH);

/** The room between two lines. */
const band = (top: readonly Point[], bottom: readonly Point[]) => `${through([...top, ...[...bottom].reverse()])}Z`;
/** Lines with room around them: how much of them is heard. */
const ribbon = (line: readonly Point[], half: number) => band(line.map(([x, y]) => [x, y - half]), line.map(([x, y]) => [x, y + half]));

// ── Chorus and flanger ──────────────────────────────────────────────────────

/** The sound itself, along the bottom, and how far over it the furthest copy is. */
const SOUND = HEIGHT - EDGE;
const HIGH = SOUND - EDGE;

/** The copies of a sound over the time that they are behind it. `most` is the longest delay, and `held` the one of a kind that has no input for it. */
function copies(most: number, held?: number): Drawing {
    // A copy that swings all the way is up to twice as far behind.
    const up = (delay: number) => SOUND - Math.sqrt(Math.max(0, delay) / (2 * most)) * HIGH;
    const behind = (y: number) => 2 * most * (Math.max(0, SOUND - y) / HIGH) ** 2;
    const delayOf = (values: Readonly<Record<string, number>>) => held ?? values['delay']!;
    return {
        ports: ['rate', 'depth', ...(held === undefined ? ['delay'] : []), 'feedback', 'mix'],
        pose: (values) => [
            crestOf(values['rate']!, 0.02, 10), up(delayOf(values) * (1 + values['depth']!)), up(delayOf(values)),
            values['feedback']! * WHOLE, values['mix']! * WHOLE,
        ],
        paths: ([crest = 0, top = 0, rest = 0, feedback = 0, mix = 0]) => {
            const [delay, most] = [behind(rest), behind(top)];
            const [kept, half] = [clamp(feedback / WHOLE, 0, 0.9), (mix / WHOLE) * 7];
            const copy = (n: number) => PLACES.map((x): Point => [x, up(n * (delay + (most - delay) * waveAt(x, crest)))]);
            // Each time round it is as far behind again, and weaker.
            const all = Array.from({ length: 4 }, (_, i) => ({ line: copy(i + 1), half: half * kept ** i })).filter((one) => one.half > 0.3);
            return { before: `M0 ${SOUND}H${WIDTH}`, line: through(copy(1)), body: all.map((one) => ribbon(one.line, one.half)).join('') };
        },
        beads: [{
            at: ([crest = 0, top = 0]) => [crest, top],
            x: rateWay(0.02, 10),
            y: { port: 'depth', value: (y, values) => behind(y) / delayOf(values) - 1 },
            reads: ({ rate, depth }) => `${hertz(rate!)}  ${percent(depth!)}`,
        }],
    };
}

// ── Phaser ──────────────────────────────────────────────────────────────────

/** How many octaves over and under the middle one the outer tones are that it takes out, and how far all go at the full depth. */
const APART = 1.9;
const FAR = 2.5;
const OCTAVE = (MIDDLE - EDGE) / (APART + FAR);

const phaser: Drawing = {
    ports: ['rate', 'depth', 'feedback', 'mix'],
    pose: ({ rate, depth, feedback, mix }) => [crestOf(rate!, 0.02, 10), MIDDLE - depth! * FAR * OCTAVE, feedback! * WHOLE, (0.5 - Math.abs(mix! - 0.5)) * 2 * WHOLE],
    paths: ([crest = 0, top = 0, feedback = 0, deep = 0]) => {
        const tones = [-APART, 0, APART].map((octaves) => PLACES.map((x): Point => [x, MIDDLE - octaves * OCTAVE - (MIDDLE - top) * waveAt(x, crest)]));
        // The more of it comes back, the sharper what is left between them.
        const half = (deep / WHOLE) * (6 - 4 * (feedback / WHOLE));
        return { before: '', line: tones.map(through).join(''), body: tones.map((tone) => ribbon(tone, half)).join('') };
    },
    beads: [{
        at: ([crest = 0, top = 0]) => [crest, top],
        x: rateWay(0.02, 10),
        y: { port: 'depth', value: (y) => (MIDDLE - y) / (FAR * OCTAVE) },
        reads: ({ rate, depth }) => `${hertz(rate!)}  ${percent(depth!)}`,
    }],
};

// ── Tremolo ─────────────────────────────────────────────────────────────────

const LOUD = MIDDLE - EDGE;
/** How high the softest moment stands, with the loudest at `LOUD`. */
const softest = (depth: number) => (LOUD * (1 - depth)) / (1 + depth);

/** How loud it leaves the sound: the left side over the middle, the right one under it. */
const tremolo: Drawing = {
    ports: ['rate', 'depth', 'shape', 'spread'],
    pose: ({ rate, depth, shape, spread }) => [crestOf(rate!, 0.02, 20), MIDDLE - softest(depth!), shape! * WHOLE, spread! * WHOLE],
    paths: ([low = 0, top = 0, shape = 0, spread = 0]) => {
        const [soft, chop] = [MIDDLE - top, clamp(shape / WHOLE, 0, 1)];
        const period = 1.6 * Math.max(1, low);
        const side = (sign: 1 | -1, ahead: number) => PLACES.map((x): Point => {
            const wave = -waveAt(x + ahead * period, low);
            const part = (1 + (1 - chop) * wave + chop * clamp(20 * wave, -1, 1)) / 2;
            return [x, MIDDLE - sign * (soft + (LOUD - soft) * part)];
        });
        const [left, right] = [side(1, 0), side(-1, (spread / WHOLE) / 2)];
        return { before: `M0 ${MIDDLE}H${WIDTH}`, line: through(left) + through(right), body: band(left, right) };
    },
    beads: [{
        at: ([low = 0, top = 0]) => [low, top],
        x: rateWay(0.02, 20),
        y: { port: 'depth', value: (y) => (LOUD - (MIDDLE - y)) / (LOUD + (MIDDLE - y)) },
        reads: ({ rate, depth }) => `${hertz(rate!)}  ${percent(depth!)}`,
    }],
};

export const MOVING: Readonly<Record<string, Drawing>> = {
    'audio.chorus': copies(0.04),
    // The delay of the chorus inside it (`kinds/audio.flanger/patch.oj`).
    'audio.flanger': copies(0.002, 0.002),
    'audio.phaser': phaser,
    'audio.tremolo': tremolo,
};
