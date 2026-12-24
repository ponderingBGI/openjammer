/**
 * The effects that listen for how loud a sound is, drawn over time: a
 * compressor as what it makes of one loud sound among soft ones, a duck as
 * the sound that steps back for a hit. The master as a song turned up until it
 * is held at its ceiling.
 */

import { EDGE, HEIGHT, MIDDLE, RIGHT, WIDTH, clamp, percent, round, seconds, steps, through, type Drawing, type Point, type Way } from './drawing';

/** A time as a way along, from `from` on, every doubling as wide as the next. */
function along(port: string, from: number, width: number, least: number, most: number): Way & { at: (value: number) => number } {
    return {
        port,
        at: (value) => from + (Math.log(value / least) / Math.log(most / least)) * width,
        value: (x) => least * (most / least) ** ((x - from) / width),
    };
}
/** From one height to another, fast at first: there, all but, at `t` = 1. */
const settling = (t: number) => 1 - Math.exp(-4 * t);

// ── Compressor ──────────────────────────────────────────────────────────────

/** 60 decibels, from the top down. */
const DECIBEL = (HEIGHT - 2 * EDGE) / 60;
const yOf = (decibels: number) => EDGE - decibels * DECIBEL;
const decibelsAt = (y: number) => (EDGE - y) / DECIBEL;
/** When the loud sound comes and goes, and how loud it is before and after, in decibels. */
const [COMES, GOES, SOFT] = [44, 136, -44];
const attack = along('attack', COMES + 6, 70, 0.0001, 0.2);
const release = along('release', GOES + 6, RIGHT - GOES - 6, 0.01, 2);

/** How loud the engine takes a sound to be, usually, whose loss it gives back to all (`kinds/audio.compressor`). */
const USUAL = -12;
/** What becomes of the loudest sound, from the part of each decibel that is taken. */
const loudest = (threshold: number, taken: number) => -taken * Math.min(-USUAL, -threshold);
const takenAt = (threshold: number, out: number) => clamp(-out / Math.max(0.1, Math.min(-USUAL, -threshold)), 0, 0.95);

/** The course of the sound, from where the threshold and the loudest sound are drawn: how high a sound of `decibels` comes out while so many are lost, and how many it loses. */
function pressed(line: number, top: number) {
    const threshold = decibelsAt(line);
    const taken = takenAt(threshold, decibelsAt(top));
    const back = taken * Math.max(0, USUAL - threshold);
    return {
        loses: (decibels: number) => taken * Math.max(0, decibels - threshold),
        out: (decibels: number, lost: number) => clamp(yOf(Math.min(0, decibels + back - lost)), 0, HEIGHT),
    };
}

const compressor: Drawing = {
    ports: ['threshold', 'ratio', 'attack', 'release'],
    pose: (values) => [yOf(values['threshold']!), yOf(loudest(values['threshold']!, 1 - 1 / values['ratio']!)), attack.at(values['attack']!), release.at(values['release']!)],
    paths: ([line = 0, top = 0, caught = 0, free = 0]) => {
        const { loses, out } = pressed(line, top);
        const [soft, loud] = [loses(SOFT), loses(0)];
        const course: Point[] = [
            [0, out(SOFT, soft)],
            ...steps(30).map((t): Point => [COMES + t * (caught - COMES), out(0, soft + (loud - soft) * settling(t))]),
            [GOES, out(0, loud)],
            ...steps(30).map((t): Point => [GOES + t * (free - GOES), out(SOFT, loud + (soft - loud) * settling(t))]),
            [WIDTH, out(SOFT, soft)],
        ];
        const curve = through([course[0]!, [COMES, course[0]![1]], ...course.slice(1)]);
        return {
            before: `M0 ${round(yOf(SOFT))}H${COMES}V${yOf(0)}H${GOES}V${round(yOf(SOFT))}H${WIDTH}M0 ${round(line)}H${WIDTH}`,
            line: curve,
            body: `${curve}V${HEIGHT}H0Z`,
        };
    },
    beads: [
        { at: ([line = 0]) => [EDGE + 4, line], y: { port: 'threshold', value: decibelsAt }, reads: ({ threshold }) => `${Math.round(threshold!)} dB` },
        {
            at: ([, top = 0, caught = 0]) => [caught, top],
            x: attack,
            y: { port: 'ratio', value: (y, { threshold }) => 1 / (1 - takenAt(threshold!, decibelsAt(y))) },
            reads: ({ ratio, attack }) => `${ratio!.toFixed(ratio! < 10 ? 1 : 0)}:1  ${seconds(attack!)}`,
        },
        {
            at: ([line = 0, top = 0, , free = 0]) => {
                const { loses, out } = pressed(line, top);
                return [free, out(SOFT, loses(SOFT))];
            },
            x: release,
            reads: ({ release }) => seconds(release!),
        },
    ],
};

// ── Duck ────────────────────────────────────────────────────────────────────

/** When the hits come, how long and how loud they are drawn, and how high the sound stands that steps back. */
const HITS = [30, 142] as const;
const LENGTH = 26;
const FULL = MIDDLE - EDGE;
const back = along('release', HITS[0] + 14, HITS[1] - HITS[0] - 22, 0.02, 2);
/** How far back it has come at the bead. */
const COME = 1 - Math.exp(-1.6);
/** How high a hit stands that is as loud as `level`. */
const heightOf = (level: number) => (1 + Math.log10(level) / 3) * FULL;
const levelAt = (y: number) => 10 ** (3 * ((MIDDLE - y) / FULL - 1));

const duck: Drawing = {
    ports: ['depth', 'release', 'level'],
    pose: ({ depth, release, level }) => [MIDDLE - (1 - depth!) * FULL, back.at(release!), MIDDLE - heightOf(level!)],
    paths: ([low = 0, comes = 0, level = 0]) => {
        const deep = low - EDGE;
        const slow = (comes - HITS[0]) / 1.6;
        const height = (x: number) => {
            const last = HITS.filter((hit) => hit <= x).at(-1);
            return last === undefined ? FULL : FULL - deep * Math.exp(-(x - last) / slow);
        };
        const places = [0, ...HITS.flatMap((hit, i) => [hit - 0.01, ...steps(60).map((t) => hit + t * ((HITS[i + 1] ?? WIDTH + 1) - 1 - hit))])];
        const top = places.map((x): Point => [x, MIDDLE - height(x)]);
        const bottom = places.map((x): Point => [x, MIDDLE + height(x)]).reverse();
        const hits = HITS.map((x) => `M${x} ${MIDDLE - FULL}L${x + LENGTH} ${MIDDLE}L${x} ${MIDDLE + FULL}Z`).join('');
        return { before: `${hits}M0 ${round(level)}H${WIDTH}`, line: through(top) + through(bottom), body: `${through([...top, ...bottom])}Z` };
    },
    beads: [
        { at: ([low = 0]) => [HITS[0], low], y: { port: 'depth', value: (y) => 1 - (MIDDLE - y) / FULL }, reads: ({ depth }) => percent(depth!) },
        { at: ([low = 0, comes = 0]) => [comes, EDGE + (low - EDGE) * (1 - COME)], x: back, reads: ({ release }) => seconds(release!) },
        { at: ([, , level = 0]) => [RIGHT, level], y: { port: 'level', value: levelAt }, reads: ({ level }) => `${Math.round(20 * Math.log10(level!))} dB` },
    ],
};

// ── Master ──────────────────────────────────────────────────────────────────

/** From 42 decibels under the loudest a file can hold to 18 over it, from the middle up. */
const [UNDER, OVER] = [42, 18];
const REACH = MIDDLE - EDGE;
const standsAt = (decibels: number) => clamp((decibels + UNDER) / (UNDER + OVER), 0, 1) * REACH;
const standing = (y: number) => ((MIDDLE - y) / REACH) * (UNDER + OVER) - UNDER;
/** A song before it is turned up, its verse and its chorus, in decibels. */
const [VERSE, CHORUS] = [-14, -6];
const TURNS = 23;
/** How loud it is on its way. */
const part = (t: number) => VERSE + (CHORUS - VERSE) * clamp((t - 0.3) / 0.12, 0, 1) * clamp((0.86 - t) / 0.12, 0, 1);
/** The place of the bead of the gain: in the middle of the chorus. */
const LOUD = 0.58 * WIDTH;

const master: Drawing = {
    ports: ['gain', 'ceiling'],
    pose: ({ gain, ceiling }) => [MIDDLE - standsAt(CHORUS + gain!), MIDDLE - standsAt(ceiling!)],
    paths: ([loud = 0, ceiling = 0]) => {
        const gain = standing(loud) - CHORUS;
        const wave = (most: number) => through(steps(24 * TURNS).map((t): Point => [t * WIDTH, MIDDLE - clamp(standsAt(part(t) + gain) * Math.sin(t * TURNS * 2 * Math.PI), -most, most)]));
        const held = MIDDLE - ceiling;
        const edge = (side: 1 | -1) => steps(60).map((t): Point => [t * WIDTH, MIDDLE - side * Math.min(held, standsAt(part(t) + gain))]);
        return {
            before: `M0 ${round(ceiling)}H${WIDTH}M0 ${round(HEIGHT - ceiling)}H${WIDTH}`,
            line: wave(held),
            body: `${through([...edge(1), ...edge(-1).reverse()])}Z`,
        };
    },
    beads: [
        { at: ([loud = 0]) => [LOUD, loud], y: { port: 'gain', value: (y) => standing(y) - CHORUS }, reads: ({ gain }) => `${gain! > 0 ? '+' : ''}${gain!.toFixed(1)} dB` },
        { at: ([, ceiling = 0]) => [RIGHT, ceiling], y: { port: 'ceiling', value: standing }, reads: ({ ceiling }) => `${ceiling!.toFixed(1)} dB` },
    ],
};

export const LOUDNESS: Readonly<Record<string, Drawing>> = { 'audio.compressor': compressor, 'audio.duck': duck, 'audio.master': master };
