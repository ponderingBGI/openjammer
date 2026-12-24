/**
 * An instrument as one note of it, drawn: it rises, falls to what it holds, and
 * dies away once its key is let go. Inside is the wave that makes its colour.
 * A bead stands wherever a hand can take hold: the peak is how fast it rises
 * and how loud it is, the shoulder how it falls and to what, the end how long
 * it goes on.
 */

import { PLAYED_BY_HAND } from '../../../core/liveFaces';
import { RECORDED } from '../../../core/recorded';
import { EDGE, HEIGHT, MIDDLE, RIGHT, WHOLE, WIDTH, clamp, percent, round, seconds, steps, through, type Bead, type Drawing, type Paths, type Point, type Sound, type Values } from './drawing';

/** The most room of each part, and what it has at least, so no bead lies on another. */
const RISE = 60;
const FALL = 48;
const END = 60;
const APART = 13;
/** Where the key is let go: the note is held up to there, however soon it is there. */
const LET = WIDTH - EDGE - APART - END;

/** A time and its room, of `most` seconds: a hundredth of a second is seen, and ten fit. */
const roomOf = (time: number, most: number) => Math.cbrt(clamp(time / most, 0, 1));
const timeOf = (room: number, most: number) => most * clamp(room, 0, 1) ** 3;
/** How high a loudness stands, of `most`: as the ear has it, where half as loud is not half as high. */
const HIGH = MIDDLE - EDGE;
const highOf = (loud: number, most: number) => HIGH * clamp(loud / most, 0, 1) ** 0.3;
const loudOf = (high: number, most: number) => most * clamp(high / HIGH, 0, 1) ** (1 / 0.3);

/** How many turns of the wave the picture has, and the places it is drawn at. */
const TURNS = 13;
const PLACES = steps(TURNS * 22 + 1);

interface Note {
    /** The longest rise, fall and end, and the loudest, as the kind takes them. */
    attack: number;
    decay?: number;
    release: number;
    level: number;
    /** How the end is read: a part of how a recording ends, or seconds. */
    ends?: (value: number) => string;
    /** A note that dies away while its key is held. */
    dies?: boolean;
    /** What it is made of: how much of the first tone and each one above it. */
    tones: (values: Values) => readonly number[];
}

const TONES = 8;

/** An organ speaks at once and stops at once: how loud it is is all there is to turn. */
function pipeOf(tones: readonly number[]): Drawing {
    const { pose, paths, beads: [peak] } = noteOf({ attack: 1, release: 1, level: LOUDEST, tones: () => tones });
    const { x: _, ...loud } = peak!;
    return {
        ports: ['level'],
        pose: ({ level }) => pose({ level: level!, attack: 0.004, release: 0.004 }),
        paths,
        beads: [{ ...loud, reads: ({ level }) => percent(level!) }],
    };
}

/** A wave that is as high at each place as `highAt` says, and the room it takes. */
function outlined(from: number, to: number, highAt: (place: number) => number, high: number, loudest: number, parts: readonly number[], sound: Sound | undefined): Paths {
    const along = (t: number) => from + t * (to - from);
    const edge = steps(97).map((t): Point => [along(t), highAt(along(t))]);
    let wave: Point[];
    if (sound && sound.peak > 0) {
        // While it plays it is what is heard, as high as that is loud.
        const last = sound.wave.length - 1;
        const loud = Math.min(1, highOf(sound.peak, loudest) / Math.max(high, 1));
        wave = sound.wave.map((part, i): Point => [along(i / last), MIDDLE - part * loud * highAt(along(i / last))]);
    } else {
        const shape = PLACES.map((t) => parts.reduce((sum, part, i) => sum + part * Math.sin(2 * Math.PI * TURNS * t * (i + 1)), 0));
        const most = Math.max(1e-6, ...shape.map(Math.abs));
        wave = PLACES.map((t, i): Point => [along(t), MIDDLE - (shape[i]! / most) * highAt(along(t))]);
    }
    return {
        before: `M0 ${MIDDLE}H${from}M${round(to)} ${MIDDLE}H${WIDTH}`,
        line: through(wave),
        body: `${through([...edge.map(([at, up]): Point => [at, MIDDLE - up]), ...edge.reverse().map(([at, up]): Point => [at, MIDDLE + up])])}Z`,
    };
}

/** What is left of a struck note where its key is let go. */
const LEFT = 0.12;

/** The picture of a pose, for a loudness of `loudest` at most: one function for each, so that one wave turns into another. */
const pathsOf = (loudest: number): Drawing['paths'] => ([x = 0, high = 0, fallen = 0, held = 0, ending = 0, ...more], sound) => {
    const parts = more.slice(0, TONES);
    const holds = x + APART + fallen;
    const gone = LET + APART + ending;
    const highAt = (place: number) => {
        if (place <= EDGE || place >= gone) return 0;
        if (place < x) return high * ((place - EDGE) / (x - EDGE)) ** 0.7;
        if (place < holds) return held + (high - held) * (1 - (place - x) / (holds - x)) ** 2;
        return place <= LET ? held : held * (1 - (place - LET) / (gone - LET)) ** 1.6;
    };
    return outlined(EDGE, gone, highAt, high, loudest, parts, sound);
};
const LOUDEST = 4;
const upToLoudest = pathsOf(LOUDEST);

function noteOf({ attack: rise, decay: fall, release: end, level: loudest, ends = seconds, dies, tones }: Note): Drawing {
    const peak: Bead = {
        at: ([x = 0, high = 0]) => [x, MIDDLE - high],
        x: { port: 'attack', value: (x) => timeOf((x - EDGE) / RISE, rise) },
        y: { port: 'level', value: (y) => loudOf(MIDDLE - y, loudest) },
        reads: ({ attack, level }) => `${seconds(attack!)}  ${percent(level!)}`,
    };
    const shoulder: Bead = {
        at: ([x = 0, , fallen = 0, held = 0]) => [x + APART + fallen, MIDDLE - held],
        x: { port: 'decay', value: (x, { attack }) => timeOf((x - APART - EDGE - RISE * roomOf(attack!, rise)) / FALL, fall ?? 1) },
        y: { port: 'sustain', value: (y, { level }) => loudOf(MIDDLE - y, loudest) / Math.max(1e-6, level!) },
        reads: ({ decay, sustain }) => `${seconds(decay!)}  ${percent(sustain!)}`,
    };
    const tail: Bead = {
        at: ([, , , , ending = 0]) => [LET + APART + ending, MIDDLE],
        x: { port: 'release', value: (x) => timeOf((x - APART - LET) / END, end) },
        reads: ({ release }) => ends(release!),
    };
    return {
        ports: ['attack', ...(fall ? ['decay', 'sustain'] : []), 'release', 'level'],
        pose: (values) => {
            const { attack, decay = 0, sustain = 1, release, level } = values;
            const made = tones(values);
            const x = EDGE + RISE * roomOf(attack!, rise);
            return [
                x, highOf(level!, loudest),
                fall ? FALL * roomOf(decay, fall) : dies ? LET - APART - x : 0, highOf(level! * (dies ? LEFT : sustain), loudest),
                END * roomOf(release!, end),
                ...Array.from({ length: TONES }, (_, i) => (made[i] ?? 0) * WHOLE),
            ];
        },
        paths: loudest === LOUDEST ? upToLoudest : pathsOf(loudest),
        beads: [peak, ...(fall ? [shoulder] : []), tail],
    };
}

/**
 * A plucked string: how hard, and how long it rings. It falls from the moment
 * it is struck, held or not, by as much with every turn as `damping` takes.
 */
const RING = 138;
const LEAST = 36;
const DAMPED = 0.99;
const string: Drawing = {
    ports: ['attack', 'damping', 'level'],
    pose: ({ attack, damping, level }) => [EDGE + 24 * roomOf(attack!, 1), highOf(level!, 4), LEAST + RING * clamp((damping! - DAMPED) / (1 - DAMPED), 0, 1)],
    paths: ([x = 0, high = 0, ring = 0], sound) => {
        const gone = x + APART + ring;
        const highAt = (place: number) => (place <= EDGE || place >= gone ? 0 : place < x ? high * ((place - EDGE) / (x - EDGE)) ** 0.7 : high * (1 - (place - x) / (gone - x)) ** 1.8);
        return outlined(EDGE, gone, highAt, high, 4, SAW, sound);
    },
    beads: [
        {
            at: ([x = 0, high = 0]) => [x, MIDDLE - high],
            x: { port: 'attack', value: (x) => timeOf((x - EDGE) / 24, 1) },
            y: { port: 'level', value: (y) => loudOf(MIDDLE - y, 4) },
            reads: ({ attack, level }) => `${seconds(attack!)}  ${percent(level!)}`,
        },
        {
            at: ([x = 0, , ring = 0]) => [x + APART + ring, MIDDLE],
            x: { port: 'damping', value: (x, { attack }) => DAMPED + (1 - DAMPED) * clamp((x - APART - LEAST - EDGE - 24 * roomOf(attack!, 1)) / RING, 0, 1) },
            reads: ({ damping }) => `rings ${percent(clamp((damping! - DAMPED) / (1 - DAMPED), 0, 1))}`,
        },
    ],
};

/** The tones of each voice as its recipe has them (`kinds/audio.voice`): the first eight, those between two on the nearer one. */
const VOICE_TONES: readonly (readonly number[])[] = [
    [1, 0.45, 0.22, 0.12, 0, 0.06],
    [1, 0.6, 0.4, 0.26, 0.16, 0.1, 0, 0.05],
    [1, 0.3, 0, 0.5, 0.12],
    [1, 0.7, 0.5, 0.4, 0, 0.25, 0, 0.18],
    [1, 0, 0, 0.5, 0, 0, 0, 0.18],
    [0.7, 0, 1, 0, 0.5, 0, 0, 0.25],
    [1, 0.7, 0.5, 0.35, 0.22, 0.14],
    [1, 0.5, 0.22, 0.1],
    [1, 0.5, 0.28, 0.15, 0.08, 0.04],
    [0.8, 1, 0.8, 0.6, 0.4, 0.25],
    [1, 0, 0.6, 0, 0.4, 0, 0.22],
    [1, 0.25, 0.08],
    [1, 0.5, 0.33, 0.25, 0.2, 0.16, 0.13],
    [1, 0.9, 0.3, 0.18],
    [1, 0.4],
    [1, 0.6, 0.35, 0, 0.16],
];
const SAW = Array.from({ length: TONES }, (_, i) => 1 / (i + 1));

/** The first tones of a sine, a triangle, a saw and a square, as `wave` slides from one to the next (`kinds/audio.synth`). */
const WAVES: readonly (readonly number[])[] = [
    [1],
    SAW.map((part, i) => (i % 2 ? 0 : (i % 4 ? -1 : 1) * part * part)),
    SAW,
    SAW.map((part, i) => (i % 2 ? 0 : part)),
];
/** The pitch its filter is drawn for: about middle C. */
const HEARD_AT = 262;
function synthTones({ wave = 0, cutoff = 0 }: Values): number[] {
    const at = clamp(wave, 0, WAVES.length - 1);
    const [one, next] = [WAVES[Math.floor(at)]!, WAVES[Math.ceil(at)]!];
    return SAW.map((_, i) => ((one[i] ?? 0) + (at % 1) * ((next[i] ?? 0) - (one[i] ?? 0))) / (1 + (((i + 1) * HEARD_AT) / Math.max(1, cutoff)) ** 4));
}
const synth = noteOf({ attack: 10, decay: 20, release: 20, level: LOUDEST, tones: synthTones });
/** Its colour is a bead under the note: to the right it is brighter, and up its wave goes from round to square. */
const LOW = 20;
const OCTAVES = Math.log2(20_000 / LOW);
const FLOOR = HEIGHT - EDGE;
const SHARPER = 9;
const colour: Bead = {
    at: (pose) => [pose[5 + TONES] ?? 0, pose[6 + TONES] ?? 0],
    x: { port: 'cutoff', value: (x) => LOW * 2 ** (OCTAVES * clamp((x - EDGE) / (RIGHT - EDGE), 0, 1)) },
    y: { port: 'wave', value: (y) => clamp((FLOOR - y) / SHARPER, 0, WAVES.length - 1) },
    reads: ({ wave, cutoff }) => `${['sine', 'triangle', 'saw', 'square'][Math.round(wave!)] ?? ''}  ${cutoff! < 1000 ? `${Math.round(cutoff!)} Hz` : `${(cutoff! / 1000).toFixed(1)} kHz`}`,
};

const voice = noteOf({ attack: 10, decay: 10, release: 10, level: LOUDEST, tones: ({ family }) => VOICE_TONES[((Math.round(family!) % 16) + 16) % 16]! });

export const INSTRUMENTS: Readonly<Record<string, Drawing>> = {
    'audio.poly': noteOf({ attack: 5, release: 10, level: 1, tones: () => SAW }),
    'audio.voice': { ...voice, ports: [...voice.ports, 'family'] },
    'audio.synth': {
        ...synth,
        ports: [...synth.ports, 'wave', 'cutoff'],
        pose: (values) => [...synth.pose(values), EDGE + (RIGHT - EDGE) * clamp(Math.log2(values['cutoff']! / LOW) / OCTAVES, 0, 1), FLOOR - SHARPER * clamp(values['wave']!, 0, WAVES.length - 1)],
        beads: [...synth.beads, colour],
    },
    'audio.string': string,
    // An instrument by the wave of its family: what it is made of is in the sound, which is drawn while it plays.
    ...Object.fromEntries(RECORDED.filter(({ kind }) => !PLAYED_BY_HAND.has(kind)).map(({ kind, family, dies }) => [
        kind, kind === 'instrument.organ' ? pipeOf(VOICE_TONES[family]!) : noteOf({ attack: 10, release: 20, level: LOUDEST, ends: percent, dies, tones: () => VOICE_TONES[family]! }),
    ])),
};
