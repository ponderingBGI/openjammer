/** Where a bent note is heard: a line that leaves its key as far as the pitch does, and quivers where the vibrato is up. */

import { drawnAbove } from '../../song/strips';
import type { MidiSource } from '../../song/types';

/** How many pixels it is drawn in at a time. */
const STEP = 1.5;

export interface BentNote {
    key: string;
    left: number;
    width: number;
    /** The middle of its row. */
    middle: number;
    /** What lies between a pixel of the clip and a tick of the source, this time it is heard. */
    fromTick: number;
}

export function BentNotes({ source, notes, row, pxPerTick, seen }: { source: MidiSource; notes: readonly BentNote[]; row: number; pxPerTick: number; seen: { from: number; to: number } }) {
    if (!source.bend && !source.wheel) return null;
    const paths = notes.flatMap(({ key, left, width, middle, fromTick }) => {
        const [first, last] = [Math.max(left, seen.from), Math.min(left + width, seen.to)];
        let bent = false;
        let path = '';
        for (let x = first; ; x = Math.min(last, x + STEP)) {
            const up = drawnAbove(source, fromTick + x / pxPerTick, x);
            bent ||= Math.abs(up) > 0.02;
            path += `${path ? 'L' : 'M'}${x.toFixed(1)} ${(middle - up * row).toFixed(1)}`;
            if (x >= last) break;
        }
        return bent ? [<path key={key} d={path} />] : [];
    });
    return paths.length ? <svg className="piano-roll__bent" aria-hidden="true">{paths}</svg> : null;
}
