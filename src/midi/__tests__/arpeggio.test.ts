import { describe, expect, it } from 'vitest';
import { followArpeggio } from '../arpeggio';

/** Whether each key pressed, a quarter of a second after the one before, was an arpeggiator's. */
function played(notes: ReadonlyArray<readonly [key: number, strength: number]>, step = 250): boolean[] {
    const follow = followArpeggio();
    return notes.map(([key, strength], i) => follow(key, strength, i * step));
}

describe('a device\'s own arpeggiator', () => {
    it('is heard by its exact repeats, as a real MiniLab 3 sent them', () => {
        const two = [[69, 71], [62, 83]] as const;
        expect(played([...two, ...two, ...two, ...two])).toEqual([false, false, false, false, false, true, true, true]);
        // A third key pressed on the way does not end it.
        expect(played([...two, ...two, ...two, [65, 90], ...two]).slice(5)).toEqual([true, true, true, true]);
    });

    it('is no hand that repeats a key, a fixed strength, or notes far apart', () => {
        const none = (notes: Parameters<typeof played>[0], step?: number) => expect(played(notes, step)).not.toContain(true);
        none([[60, 80], [60, 84], [60, 80], [60, 79], [60, 82], [60, 82], [60, 85]]);
        none(Array.from({ length: 12 }, () => [60, 127]));
        none(Array.from({ length: 12 }, () => [60, 80]), 2000);
        // A key that comes back between new ones.
        none([[60, 80], [60, 80], [61, 80], [60, 80], [62, 80], [60, 80], [63, 80], [60, 80]]);
        none(Array.from({ length: 24 }, (_, i) => [48 + i, 80]));
    });

    it('ends when a hand plays on', () => {
        expect(played([[60, 80], [60, 80], [60, 80], [60, 80], [60, 80], [60, 75]]).slice(4)).toEqual([true, false]);
    });
});
