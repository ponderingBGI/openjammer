/** Where each step stands on the line, and the words above it. */

import { aboutOf, type About } from '../../steps/about';
import type { Step } from '../../steps/recipe';

export const TILE = 32;
/** A step that only moved cards about. */
export const TICK = 10;
const GAP = 4;
/** After a rest of this long, in milliseconds, the line says when it goes on. */
const REST = 10 * 60_000;
/** About how wide a letter of the words above the line is, and one of a script with wide letters. What is wider still is cut there. */
const LETTER = 7.4;
const WIDE = 14;
export const wide = (text: string) => [...text].reduce((sum, letter) => sum + (letter > '\u1100' ? WIDE : LETTER), 0);

export interface Spot {
    /** 0: what the project began as. */
    id: number;
    step: Step | null;
    about: About;
    x: number;
    width: number;
    /** What stands above it: the name of the moment, or when it was. */
    words?: { text: string; name: boolean; width: number };
}

const known = new WeakMap<readonly string[], About>();
/** What a step is about, worked out once. */
export function about(step: Step): About {
    let is = known.get(step.lines);
    if (!is) known.set(step.lines, (is = aboutOf(step.lines)));
    return is;
}

const START: About = { kind: 'song', ids: new Set() };

/** When a step was, as short as it can be: the time today, else the day. */
export function when(t: number, now = Date.now()): string {
    const [then, today] = [new Date(t), new Date(now)];
    const time = then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (then.toDateString() === today.toDateString()) return time;
    const day = then.toLocaleDateString([], { day: 'numeric', month: 'short', ...(then.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
    return `${day} ${time}`;
}

/** The steps a person sees, left to right. */
export function spotsOf(steps: readonly Step[], startName?: string, now = Date.now(), story?: (step: Step) => string | null): { spots: Spot[]; width: number } {
    const spots: Spot[] = [{ id: 0, step: null, about: START, x: 0, width: TILE, ...(startName ? { words: { text: startName, name: true, width: wide(startName) } } : {}) }];
    let [x, last, free] = [TILE + GAP, 0, startName ? wide(startName) + GAP * 2 : 0];
    for (const step of steps) {
        if (step.quiet) continue;
        const says = story?.(step);
        if (says === null) continue;
        const is = about(step);
        const small = is.kind === 'move' && !step.name;
        let words: Spot['words'];
        if (says) words = { text: says, name: false, width: wide(says) };
        else if (step.name) words = { text: step.name, name: true, width: wide(step.name) };
        // Put in further back, a step may be later than the next: only what goes on in time is said.
        else if (step.t - last > REST) {
            const text = when(step.t, now);
            words = { text, name: false, width: wide(text) };
        }
        last = Math.max(last, step.t);
        if (words) {
            if (spots.length > 1) x += GAP * 3;
            x = Math.max(x, free);
            free = x + words.width + GAP * 2;
        }
        const width = small ? TICK : TILE;
        spots.push({ id: step.id, step, about: is, x, width, ...(words ? { words } : {}) });
        x += width + GAP;
    }
    return { spots, width: Math.max(x, free) };
}
