/**
 * What a kind is, as a small picture: its card seen from afar. A keyboard has
 * its keys, a drum kit its drums, an effect the drawing of what it does
 * (`drawings.ts`). A picture that is pointed at comes alive: the keys go down,
 * the drums are struck, an echo comes later and later. `KindToy.tsx` shows it.
 */

import type { Kind } from '../../../core/protocol';
import { HEIGHT, WIDTH, clamp, steps, type Values } from './drawing';
import { DRAWINGS } from './drawings';
import { KIT, KIT_HEIGHT, KIT_WIDTH } from './kit';
import { PADS_WIDTH, padsLaid, wavePath } from './pads';
import { COLUMN, GRID, STEPS, WIDTH as STEPS_WIDTH, yOf } from './steps';
import { HEIGHT as STRING_HEIGHT, SWING, stringPath } from './string';

/** One shape: how it is painted is its `make`, in `KindToy.css`. */
export interface Shape {
    make: string;
    d: string;
    /** How lit it is, 0 to 1. */
    lit?: number;
}

export interface Toy {
    width: number;
    height: number;
    /** Some of it may lie outside: only what is inside is seen. */
    cut?: boolean;
    /** What is drawn `time` seconds after it came alive, and how much of that there is: with an `alive` of 0 it is at rest. */
    shapes: (time: number, alive: number) => Shape[];
}

const TURN = 2 * Math.PI;
/** To and fro between 0 and 1, `often` times a second. */
const sway = (time: number, often: number) => 0.5 - 0.5 * Math.cos(TURN * often * time);

const box = (x: number, y: number, width: number, height: number, r: number) =>
    `M${x + r} ${y}h${width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${height - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - width}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - height}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
const round = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

/** How bright something struck at one of `beats` is, which come again every `bar` seconds, and dies away within `rings`. */
function struck(time: number, beats: readonly number[], bar: number, rings: number): number {
    const since = Math.min(...beats.map((beat) => (((time - beat) % bar) + bar) % bar));
    return time < beats[0]! ? 0 : Math.exp((-3 * since) / rings);
}

// ── What is drawn on the card ───────────────────────────────────────────────

/** How the numbers of a drawing go while it is alive. */
const MOVES: Readonly<Record<string, (rest: Values, time: number, alive: number) => Values>> = {
    'audio.filter': ({ cutoff }, time, alive) => ({ cutoff: cutoff! * 2 ** (alive * 2.2 * Math.sin(TURN * 0.45 * time)) }),
    'audio.eq': (_, time, alive) => ({ low: alive * 12 * Math.sin(TURN * 0.35 * time), mid: alive * -9 * Math.sin(TURN * 0.5 * time), high: alive * 11 * Math.sin(TURN * 0.6 * time) }),
    'audio.pitch': ({ shift }, time, alive) => ({ shift: shift! * (1 - alive * 1.6 * sway(time, 0.45)) }),
    'audio.tune': (_, time, alive) => ({ amount: 1 - alive * sway(time, 0.45) }),
    'audio.distortion': ({ drive }, time, alive) => ({ drive: clamp(drive! + alive * sway(time, 0.6) * 0.8, 0, 1) }),
    'audio.delay': (rest, time, alive) => ({ time: rest.time! * (1 + alive * 0.9 * sway(time, 0.45)) }),
    'audio.reverb': ({ size }, time, alive) => ({ size: clamp(size! + alive * 0.5 * (sway(time, 0.45) * 2 - 1) * (1 - size!), 0, 1) }),
};
const note = ({ level, attack }: Values, time: number, alive: number): Values => ({ level: level! * (1 - alive * 0.92 * sway(time, 1.1)), attack: attack! * (1 + alive * 3 * sway(time, 0.55)) });

/** What tells an instrument with a hammer from one that is held: it falls from the moment it is struck. */
const STRUCK: Values = { attack: 0.004, decay: 5, sustain: 0.002 };

/** Its own drawing, with the numbers a new card has. */
function drawn(kind: Kind): Toy | undefined {
    const drawing = DRAWINGS[kind.id];
    if (!drawing) return undefined;
    const rest: Values = { ...Object.fromEntries(drawing.ports.map((port) => [port, Number(kind.in.find(({ name }) => name === port)?.default ?? 0)])), ...(kind.id === 'audio.voice' ? STRUCK : {}) };
    const move = MOVES[kind.id] ?? note;
    // Echoes are the sound itself; the others show what is done to it.
    const [first, body, last] = { 'audio.delay': ['dry', 'solid', 'before'], 'audio.reverb': ['dry', 'body', 'rays'] }[kind.id] ?? ['before', 'body', 'line'];
    return {
        width: WIDTH,
        height: HEIGHT,
        cut: true,
        shapes: (time, alive) => {
            const paths = drawing.paths(drawing.pose(alive ? { ...rest, ...move(rest, time, alive) } : rest));
            return [{ make: first!, d: paths.before }, { make: body!, d: paths.body }, { make: last!, d: paths.line }];
        },
    };
}

// ── Things to play ──────────────────────────────────────────────────────────

const WHITES = 8;
const WHITE = WIDTH / WHITES;
/** The white keys that have a black one to their right, in each octave. */
const BLACKS = [0, 1, 3, 4, 5].flatMap((key) => [key, key + 7]).filter((key) => key < WHITES - 1);
/** An arpeggio, up and down again. */
const PLAYED = [0, 2, 4, 7, 4, 2];
const keys: Toy = {
    width: WIDTH,
    height: HEIGHT,
    shapes: (time, alive) => {
        const down = alive > 0.4 ? PLAYED[Math.floor(time * 6) % PLAYED.length] : undefined;
        return [
            ...Array.from({ length: WHITES }, (_, i): Shape => ({ make: 'white', d: box(i * WHITE + 1, 1, WHITE - 2, HEIGHT - (down === i ? 1 : 6), 5), lit: down === i ? 1 : 0 })),
            ...BLACKS.map((key): Shape => ({ make: 'black', d: box((key + 1) * WHITE - 8, 1, 16, HEIGHT * 0.56, 3) })),
        ];
    },
};

/** Two beats of a drum machine, by the name of what is struck. */
const BEAT: Readonly<Record<string, readonly number[]>> = { Kick: [0, 0.5], Snare: [0.25, 0.75], 'Hi-hat': [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875], Ride: [0.875] };
const drums: Toy = {
    width: KIT_WIDTH,
    height: KIT_HEIGHT,
    shapes: (time, alive) => KIT.map(({ name, make, x, y, r }): Shape => {
        const lit = BEAT[name] ? alive * struck(time, BEAT[name], 1, 0.22) : 0;
        return { make: make === 'cymbal' ? 'cymbal' : 'skin', d: round(x, y, r * (1 - 0.07 * lit)), lit };
    }),
};

const { pads: PADS, height: PADS_HEIGHT } = padsLaid(4);
/** Four sounds: each as loud as it is at each moment of it. */
const SOUNDS = [2.2, 5, 1.1, 3].map((falls, pad) => steps(24).map((t) => Math.exp(-falls * t) * (0.55 + 0.45 * Math.abs(Math.sin(t * 23 + pad * 5)))));
const pads: Toy = {
    width: PADS_WIDTH,
    height: PADS_HEIGHT,
    shapes: (time, alive) => PADS.flatMap((pad, i): Shape[] => {
        const lit = alive * struck(time, [[0, 0.625], [0.25, 0.75], [0.5], [0.375, 0.875]][i]!, 1, 0.3);
        return [{ make: 'pad', d: box(pad.x, pad.y, pad.width, pad.height, 10), lit }, { make: 'solid', d: wavePath(SOUNDS[i]!, pad) }];
    }),
};

/** A voice on the string. */
const string: Toy = {
    width: WIDTH,
    height: STRING_HEIGHT,
    shapes: (time, alive) => {
        const wave = steps(97).map((x) => 0.6 * Math.sin(TURN * (3 * x - 1.7 * time)) + 0.4 * Math.sin(TURN * (7 * x + 2.3 * time)));
        const swing = 0.4 + 0.6 * alive * sway(time, 0.9);
        return [{ make: 'string', d: stringPath(wave, SWING * swing, 0), lit: alive }];
    },
};

/** A loop that goes round, and the layer in it. */
const RING = 40;
const looper: Toy = {
    width: HEIGHT,
    height: HEIGHT,
    shapes: (time, alive) => {
        const [middle, turn] = [HEIGHT / 2, alive * time * 0.5 * TURN - TURN / 4];
        const blob = steps(73).map((t) => {
            const r = RING - 13 + 7 * Math.abs(Math.sin(t * TURN * 4)) * Math.abs(Math.cos(t * TURN * 1.5));
            return `${(middle + r * Math.cos(t * TURN)).toFixed(1)} ${(middle + r * Math.sin(t * TURN)).toFixed(1)}`;
        });
        return [{ make: 'ring', d: round(middle, middle, RING) }, { make: 'body', d: `M${blob.join('L')}Z${round(middle, middle, RING - 20)}` }, { make: 'solid', d: round(middle + RING * Math.cos(turn), middle + RING * Math.sin(turn), 6) }];
    },
};

/** A small tune, as it is drawn into the sequencer: what sounds is lit. */
const TUNE = [60, 67, 72, 67, 63, 70, 74, 79];
const sequencer: Toy = {
    width: STEPS_WIDTH,
    height: GRID,
    shapes: (time, alive) => {
        const on = alive > 0.4 ? Math.floor(time * 6) % STEPS : -1;
        return TUNE.flatMap((key, step): Shape[] => {
            const y = yOf(key, { low: 58, span: 23 });
            return [
                { make: 'pad', d: box(step * COLUMN + 3, 0, COLUMN - 6, GRID, 6) },
                { make: 'step', d: box(step * COLUMN + 5, y - 7, COLUMN - 10, 14, 5), lit: step === on ? 1 : 0 },
            ];
        });
    },
};

/** Five of an organ's drawbars, seen from afar, and a hand that goes over them. */
const OUT = [0.95, 0.95, 0.6, 0.15, 0.4];
const organ: Toy = {
    width: 160,
    height: HEIGHT,
    shapes: (time, alive) => OUT.flatMap((rest, i): Shape[] => {
        const out = (rest + alive * (sway(time + i * 0.14, 0.5) - rest)) * (HEIGHT - 28);
        return [{ make: 'solid', d: box(i * 32 + 9, 0, 14, out + 6, 3) }, { make: 'white', d: box(i * 32 + 2, out + 2, 28, 24, 7) }];
    }),
};

/** The dials a fader turns, each from where it is on the left to where it is on the right. */
const MOODS = [[0.2, 0.86], [0.72, 0.3], [0.45, 0.62]] as const;
const morph: Toy = {
    width: WIDTH,
    height: HEIGHT,
    shapes: (time, alive) => {
        const x = WIDTH * (0.5 + 0.42 * alive * Math.sin(TURN * 0.35 * time));
        return [...MOODS.map(([a, b]): Shape => ({ make: 'turned', d: `M0 ${HEIGHT * (1 - a)}L${WIDTH} ${HEIGHT * (1 - b)}` })), { make: 'handle', d: box(x - 8, 0, 16, HEIGHT, 8) }];
    },
};

const speaker: Toy = {
    width: HEIGHT,
    height: HEIGHT,
    shapes: (time, alive) => {
        const [middle, out] = [HEIGHT / 2, alive * struck(time, [0, 0.5], 1, 0.4)];
        return [{ make: 'ring', d: round(middle, middle, 46) }, { make: 'cone', d: round(middle, middle, 33 + 5 * out), lit: out }, { make: 'solid', d: round(middle, middle, 11 + 4 * out) }];
    },
};

// ── Everything else ─────────────────────────────────────────────────────────

const PLUGS = { stream: 'audio', value: 'control', event: 'control' } as const;
/** A card with its sockets, in the colours of what goes through them. */
function card(kind: Kind | undefined): Toy {
    const [left, top, width, height] = [36, 8, WIDTH - 72, HEIGHT - 16];
    const sockets = (ports: Kind['in'], x: number): Shape[] => {
        const shown = ports.slice(0, 3);
        return shown.map(({ flow, type }, i) => ({ make: type === 'audio' || flow !== 'stream' ? PLUGS[flow] : 'universal', d: round(x, top + (height * (i + 1)) / (shown.length + 1), 9) }));
    };
    const shapes: Shape[] = [{ make: 'card', d: box(left, top, width, height, 14) }, ...sockets(kind?.in ?? [], left), ...sockets(kind?.out ?? [], left + width)];
    return { width: WIDTH, height: HEIGHT, shapes: () => shapes };
}

const TOYS: Readonly<Record<string, Toy>> = { 'keys.in': keys, 'audio.drums': drums, 'instrument.drums': drums, 'audio.sampler': pads, 'audio.in': string, 'audio.organ': organ, 'instrument.organ': organ, 'audio.looper': looper, 'note.steps': sequencer, 'ctl.morph': morph, 'audio.out': speaker };

/** The picture of a kind; of something that is none, an empty card. */
export const toyOf = (kind: Kind | undefined): Toy => (kind && (TOYS[kind.id] ?? drawn(kind))) || card(kind);
