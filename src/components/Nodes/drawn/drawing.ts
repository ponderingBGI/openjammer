/**
 * What a card does with sound, drawn, and beads on it, each where a hand takes
 * hold: an instrument as a note of it (`note.ts`), an effect as what becomes of
 * a sound (`effects.ts`).
 *
 * A drawing is worked out from its pose, a few numbers in the drawing's own
 * units, so that it can move from one to another and be true at every moment
 * in between (`Pose` in `motion/spring.ts`).
 */

export const WIDTH = 232;
export const HEIGHT = 104;
export const MIDDLE = HEIGHT / 2;
/** What a bead keeps from the edges, so all of it shows. */
export const EDGE = 9;
export const RIGHT = WIDTH - EDGE;

export type Values = Readonly<Record<string, number>>;
export type Point = readonly [x: number, y: number];

/** One way a bead goes, and the input that is turned by it. */
export interface Way {
    port: string;
    /** What the input holds with the bead at this place of the way. */
    value: (at: number, values: Values) => number;
}

export interface Bead {
    at: (pose: readonly number[]) => Point;
    x?: Way;
    y?: Way;
    /** The numbers it turns, as they are read. */
    reads: (values: Values) => string;
}

export interface Paths {
    /** What came in. */
    before: string;
    /** What comes out, as a line and as the room it takes. */
    line: string;
    body: string;
}

/** The sound that comes out now: how loud, and about 21 ms of its wave as parts of that. */
export interface Sound {
    peak: number;
    wave: readonly number[];
}

/** All of a part that a pose has more or less of, as big as the other numbers in it, which are pixels. */
export const WHOLE = 40;

export const MOST_PORTS = 7;

export interface Drawing {
    /** The number inputs it shows, at most `MOST_PORTS`. */
    ports: readonly string[];
    pose: (values: Values) => number[];
    paths: (pose: readonly number[], sound?: Sound) => Paths;
    /** The sound that comes out changes its paths, and not only how lit they are. */
    drawsSound?: true;
    beads: readonly Bead[];
}

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const seconds = (value: number) => (value < 1 ? `${Math.round(value * 1000)} ms` : `${value.toFixed(2)} s`);
export const percent = (value: number) => `${Math.round(value * 100)}%`;
export const round = (value: number) => Math.round(value * 100) / 100;

/** A line through points. */
export const through = (points: readonly Point[]) => `M${points.map(([x, y]) => `${round(x)} ${round(y)}`).join('L')}`;
/** `count` places from 0 to 1. */
export const steps = (count: number) => Array.from({ length: count }, (_, i) => i / (count - 1));
