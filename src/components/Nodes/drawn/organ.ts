/**
 * Where the drawbars of an organ lie on its card (`Drawbars.tsx`): nine bars
 * that come out of a rail towards the player, and beside them the speaker
 * that turns.
 */

import { columns } from './columns';

export const WIDTH = 232;
export const HEIGHT = 118;
/** How high the rail is that the bars come out of, and how far apart they are. */
export const RAIL = 17;
export const COLUMN = 20;
/** How far out a bar goes with each step, and how far all of them. */
export const NOTCH = 10;
export const ALL_OUT = 8;
/** The end of a bar, where a hand takes hold. */
export const CAP = 16;
/** The middle of the speaker. */
export const SPEAKER = { x: 208, y: 42, r: 23 } as const;

/** Turns a second, slow and fast, of the horn and of the drum under it, and the seconds each takes to speed up and to slow down (`kinds/audio.organ`). */
export const HORN = { turns: [0.8, 6.8], up: 0.33, down: 0.55 } as const;
export const DRUM = { turns: [0.67, 5.8], up: 1.5, down: 1.2 } as const;

/** A bar: its input, the length of the pipe it stands for, and its colour on every organ. */
export interface Bar {
    port: string;
    foot: string;
    make: 'brown' | 'white' | 'black';
}

export const BARS: readonly Bar[] = [
    { port: 'd16', foot: '16′', make: 'brown' },
    { port: 'd513', foot: '5⅓′', make: 'brown' },
    { port: 'd8', foot: '8′', make: 'white' },
    { port: 'd4', foot: '4′', make: 'white' },
    { port: 'd223', foot: '2⅔′', make: 'black' },
    { port: 'd2', foot: '2′', make: 'white' },
    { port: 'd135', foot: '1⅗′', make: 'black' },
    { port: 'd113', foot: '1⅓′', make: 'black' },
    { port: 'd1', foot: '1′', make: 'white' },
];
/** How wide all of them are: the speaker has the rest. */
export const BARS_WIDTH = BARS.length * COLUMN;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The middle of a bar's end. */
export const yOf = (out: number): number => RAIL + out * NOTCH + CAP / 2;
/** How far out a bar is with its end under a hand at this height. */
export const outAt = (y: number): number => clamp((y - RAIL - CAP / 2) / NOTCH, 0, ALL_OUT);
export const { at: barAt, middle: xOf, passed } = columns(BARS.length, COLUMN);

/** Something that turns: how fast, in turns a second, and where it is, in turns. */
export interface Turning {
    speed: number;
    place: number;
}

/** A moment later: it nears the speed it is told, a light horn sooner than a heavy drum. `rotor` goes from slow at 0 to fast at 1, and with nothing to turn for (`null`) it comes to rest. */
export function turn(it: Turning, how: typeof HORN | typeof DRUM, rotor: number | null, seconds: number): Turning {
    const to = rotor === null ? 0 : how.turns[0] + (how.turns[1] - how.turns[0]) * clamp(rotor, 0, 1);
    const speed = to + (it.speed - to) * Math.exp(-seconds / (to > it.speed ? how.up : how.down));
    return { speed, place: (it.place + speed * seconds) % 1 };
}
