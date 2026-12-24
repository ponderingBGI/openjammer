/**
 * A drum kit seen from above: where its drums and cymbals lie, which one a hand
 * is over, and how each of them moves when it is struck. A skin dips under the
 * stick and a ripple runs over it, a cymbal swings on its stand, two hands clap
 * and an egg shakes. All of it is drawn from `DrumKit.tsx`, with no React in
 * between.
 */

import { stepSpring } from '../../../motion/spring';

export const KIT_WIDTH = 272;
export const KIT_HEIGHT = 176;

type Make = 'skin' | 'cymbal' | 'hands' | 'egg';

export interface Piece {
    name: string;
    make: Make;
    x: number;
    y: number;
    r: number;
    /** The General MIDI keys that play it, by the part of it that is struck (`kinds/audio.drums`). */
    middle: number;
    edge?: number;
    /** How far out the middle goes, as a part of `r`. */
    inner?: number;
    /** Seconds a hit is heard for, as `kinds/audio.drums` makes it. */
    rings: number;
}

/** From the back to the front: of two that lie over each other a hand has the later one. */
export const KIT: readonly Piece[] = [
    { name: 'Kick', make: 'skin', x: 151, y: 124, r: 35, middle: 36, rings: 0.55 },
    { name: 'High tom', make: 'skin', x: 108, y: 45, r: 22, middle: 48, rings: 0.4 },
    { name: 'Mid tom', make: 'skin', x: 158, y: 45, r: 24, middle: 45, rings: 0.45 },
    { name: 'Low tom', make: 'skin', x: 221, y: 130, r: 31, middle: 41, rings: 0.5 },
    { name: 'Snare', make: 'skin', x: 86, y: 124, r: 28, middle: 38, edge: 37, inner: 0.8, rings: 0.3 },
    { name: 'Clap', make: 'hands', x: 22, y: 157, r: 11, middle: 39, rings: 0.3 },
    { name: 'Shaker', make: 'egg', x: 258, y: 163, r: 9, middle: 54, rings: 0.15 },
    { name: 'Hi-hat', make: 'cymbal', x: 32, y: 106, r: 27, middle: 42, edge: 46, inner: 0.55, rings: 0.7 },
    { name: 'Crash', make: 'cymbal', x: 50, y: 40, r: 33, middle: 49, rings: 2.4 },
    { name: 'Ride', make: 'cymbal', x: 223, y: 50, r: 39, middle: 56, edge: 51, inner: 0.27, rings: 1.5 },
];

/** Every key of the kit's octaves, as the piece it plays and whether on its edge. Read as the kind reads it (`drum_of`). */
export function pieceOf(key: number): { piece: number; edge: boolean } {
    const played = STRUCK.get(key) ?? OCTAVE[((key % 12) + 12) % 12]!;
    const piece = KIT.findIndex((one) => one.middle === played || one.edge === played);
    return { piece, edge: KIT[piece]!.edge === played };
}
const STRUCK = new Map([
    [35, 36], [36, 36], [37, 37], [38, 38], [40, 38], [39, 39], [41, 41], [43, 41], [42, 42], [44, 42], [45, 45], [47, 45],
    [46, 46], [48, 48], [50, 48], [49, 49], [57, 49], [51, 51], [53, 51], [59, 51], [54, 54], [70, 54], [82, 54], [56, 56],
]);
const OCTAVE = [36, 37, 38, 39, 38, 41, 42, 45, 42, 48, 46, 49];

/**
 * The recorded kit (`kinds/instrument.drums`) has every drum of General MIDI on
 * its own key: its shaker and the bell of its ride are not where the drawn one
 * has them.
 */
export const recordedKey = (key: number) => (key === 54 ? 70 : key === 56 ? 53 : key);
/** The key of a piece above that shows each of the recorded ones: hand drums on the toms, what is shaken on the shaker, bells on the ride's, wood on the rim. */
const SHOWN = new Map(([
    [36, [35, 36]], [37, [37, 75, 76, 77]], [38, [38, 40]], [39, [39]], [41, [41, 43, 61, 64, 66]], [42, [22, 42, 44]], [45, [45, 47, 63, 65]], [46, [26, 46]],
    [48, [48, 50, 60, 62]], [49, [49, 52, 55, 57]], [51, [51, 59]], [54, [54, 58, 69, 70, 73, 74]], [56, [53, 56, 67, 68, 80, 81]],
] as const).flatMap(([piece, keys]) => keys.map((key): [number, number] => [key, piece])));
/** What the recorded kit plays for a key, or nothing: a key it has no drum on is silent. */
export function recordedPieceOf(key: number): ReturnType<typeof pieceOf> | null {
    const piece = SHOWN.get(key);
    return piece === undefined ? null : pieceOf(piece);
}

/** Where a hand at `x`, `y` is, and how hard it strikes there: a skin and a cymbal are loudest where a drummer aims. */
export function under(x: number, y: number): { piece: number; edge: boolean; key: number; velocity: number } | null {
    for (let piece = KIT.length - 1; piece >= 0; piece--) {
        const one = KIT[piece]!;
        const out = Math.hypot(x - one.x, y - one.y) / one.r;
        if (out > 1) continue;
        const inner = one.edge === undefined ? 1 : one.inner!;
        const edge = out > inner;
        // How far in the part that is struck: 1 is its best place.
        const well = edge ? 1 - Math.abs((out - inner) / (1 - inner) - 0.5) : 1 - out / inner;
        return { piece, edge, key: edge ? one.edge! : one.middle, velocity: Number((0.55 + 0.45 * well).toFixed(3)) };
    }
    return null;
}

/** Where the letter that strikes `key` stands: in the middle of what it strikes, and beside what is no larger than the letter. */
export function letterAt(key: number): { x: number; y: number } {
    const { piece, edge } = pieceOf(key);
    const { x, y, r, inner = 0 } = KIT[piece]!;
    if (edge) return { x, y: y - (r * (1 + inner)) / 2 };
    return { x: r < 14 ? x + r + 8 : x, y };
}

/** How a piece moves: how long one swing takes, how soon it is still, and how far a full hit sends it. */
const SWINGS: Readonly<Record<Make, { response: number; damping: number; push: number }>> = {
    skin: { response: 0.16, damping: 0.32, push: 3.4 },
    cymbal: { response: 0.52, damping: 0.09, push: 7 },
    hands: { response: 0.22, damping: 0.45, push: 34 },
    egg: { response: 0.13, damping: 0.16, push: 26 },
};
/** The foot holds a closed hat: it hardly swings. */
const CLOSED = { response: 0.14, damping: 0.4, push: 2.4 };
/** Seconds a ripple takes over a skin. */
const RIPPLE = 0.32;
/** A light that short is not seen: the shortest one, in seconds. */
const SEEN = 0.22;
const HAT = KIT.findIndex((one) => one.edge === 46);

/** One piece as it moves. */
export interface Moving {
    /** How far it is from where it hangs: a skin down, a cymbal over, in the hand's direction. */
    swing: number;
    /** Where it was struck, from its middle, as a part of its radius. */
    at: readonly [x: number, y: number];
    /** How lit it is, 0 to 1. */
    lit: number;
    edge: boolean;
    /** 0 to 1 while a ripple runs over it, 1 when there is none. */
    ripple: number;
}

export class KitMotion {
    readonly pieces: Moving[] = KIT.map(() => ({ swing: 0, at: [0, 0], lit: 0, edge: false, ripple: 1 }));
    private readonly speed = KIT.map(() => 0);
    private readonly fades = KIT.map(() => SEEN);
    private closed = false;

    /** Strike a piece, `at` from its middle as parts of its radius. `longer` is the kit's decay. */
    hit(piece: number, edge: boolean, velocity: number, longer: number, at: readonly [number, number] = edge ? [0, 0.8] : [0, 0]): void {
        const one = KIT[piece]!;
        const now = this.pieces[piece]!;
        if (piece === HAT) this.closed = !edge;
        now.at = at;
        now.edge = edge;
        now.lit = Math.max(now.lit, 0.35 + 0.65 * velocity);
        now.ripple = 0;
        this.fades[piece] = Math.max(SEEN, (piece === HAT && !edge ? 0.09 : one.rings) * longer);
        this.speed[piece] = this.speed[piece]! + this.swings(piece).push * velocity * (one.make === 'cymbal' && !at[0] && !at[1] ? 0.4 : 1);
    }

    /** Go on by `seconds`. Whether anything still moves. */
    step(seconds: number): boolean {
        let moving = false;
        this.pieces.forEach((now, piece) => {
            const { response, damping } = this.swings(piece);
            [now.swing, this.speed[piece]] = stepSpring(now.swing, this.speed[piece]!, seconds, response, damping);
            // As the sound: a thousandth of what it was once it has rung.
            now.lit *= Math.exp((-6.9 * seconds) / this.fades[piece]!);
            now.ripple = Math.min(1, now.ripple + seconds / RIPPLE);
            if (now.lit < 0.01 && now.ripple === 1 && Math.abs(now.swing) < 0.004 && Math.abs(this.speed[piece]!) < 0.04) {
                now.swing = now.lit = this.speed[piece] = 0;
            } else moving = true;
        });
        return moving;
    }

    private swings(piece: number) {
        return piece === HAT && this.closed ? CLOSED : SWINGS[KIT[piece]!.make];
    }
}

/** How far a cymbal leans over, at most: about 40 degrees. */
const MOST = 0.7;
/** How high the dome of a cymbal stands over its edge, as a part of its radius. */
const DOME = 0.3;

/** A cymbal that leans by `swing` towards where it was struck, seen from above: narrower that way, its dome moved. */
export function leaning(one: Piece, { swing, at }: Moving): { disc: string; dome: readonly [x: number, y: number] } {
    const lean = MOST * Math.tanh(swing / MOST);
    const far = Math.hypot(at[0], at[1]);
    const [ux, uy] = far ? [at[0] / far, at[1] / far] : [0, 1];
    const less = 1 - Math.cos(lean);
    const by = Math.sin(lean) * DOME * one.r;
    const m = [1 - less * ux * ux, -less * ux * uy, -less * ux * uy, 1 - less * uy * uy];
    return { disc: `matrix(${[...m, one.x, one.y].map((n) => n.toFixed(4)).join(' ')})`, dome: [one.x + ux * by, one.y + uy * by] };
}
