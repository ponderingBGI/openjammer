/** A string that a sound moves, drawn. */

import { steps, through } from './drawing';

export const WIDTH = 232;
export const HEIGHT = 72;
const MIDDLE = HEIGHT / 2;
/** How far it swings at the loudest. */
export const SWING = MIDDLE - 5;
export const AT_REST = through([[0, MIDDLE], [WIDTH, MIDDLE]]);

/** The string with a sound's `wave` on it, `swing` pixels wide, and `plucked` so many out of its middle. */
export function stringPath(wave: readonly number[], swing: number, plucked: number): string {
    return through(steps(Math.max(wave.length, 33)).map((x, i) => {
        const free = Math.sin(Math.PI * x);
        // Held at its ends, and free nearly everywhere between them.
        const out = (wave[i] ?? 0) * swing * Math.min(1, free * 4) + plucked * free;
        return [x * WIDTH, MIDDLE - Math.max(-SWING, Math.min(SWING, out))];
    }));
}
