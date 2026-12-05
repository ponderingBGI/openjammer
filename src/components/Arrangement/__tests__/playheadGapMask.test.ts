import { describe, expect, it } from 'vitest';
import { playheadGapMask } from '../playheadGapMask';

/*
 * F1: a lane with an inline roll open draws its own playhead on its own axis,
 * so the Song's line is masked out across that lane rather than crossing it.
 */
describe('playheadGapMask', () => {
    it('carries no mask when no lane is open', () => {
        expect(playheadGapMask(undefined, 400)).toBeUndefined();
        expect(playheadGapMask([], 400)).toBeUndefined();
    });

    it('cuts exactly the open lanes out of the line, top to bottom', () => {
        expect(playheadGapMask([{ top: 200, height: 50 }, { top: 72, height: 100 }], 400)).toBe(
            'linear-gradient(to bottom, black 72px, transparent 72px, transparent 172px, black 172px, black 200px, transparent 200px, transparent 250px, black 250px)',
        );
    });

    it('clips a band to the line and drops one that lies outside it', () => {
        expect(playheadGapMask([{ top: 350, height: 100 }, { top: 500, height: 20 }], 400)).toBe(
            'linear-gradient(to bottom, black 350px, transparent 350px, transparent 400px, black 400px)',
        );
        expect(playheadGapMask([{ top: 500, height: 20 }], 400)).toBeUndefined();
    });
});
