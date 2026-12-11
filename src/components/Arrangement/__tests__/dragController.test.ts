import { describe, expect, it } from 'vitest';
import { autoScrollDelta, autoScrollFrames } from '../dragController';

describe('autoScrollFrames', () => {
    it('counts the time since the last frame in 60 Hz frames, so a slower or faster browser scrolls as far in the same time', () => {
        expect(autoScrollFrames(1000 / 60)).toBeCloseTo(1);
        expect(autoScrollFrames(1000 / 30)).toBeCloseTo(2);
        expect(autoScrollFrames(1000 / 120)).toBeCloseTo(0.5);
        // One second of drag at the edge is as far at 60, 30 or 15 Hz.
        const speed = autoScrollDelta(1000, 0, 990);
        const at = (hz: number) => Array.from({ length: hz }, () => speed * autoScrollFrames(1000 / hz)).reduce((a, b) => a + b, 0);
        expect(at(30)).toBeCloseTo(at(60));
        expect(at(15)).toBeCloseTo(at(60));
    });

    it('does not jump after a long gap, nor go back on a clock that did not move', () => {
        expect(autoScrollFrames(5_000)).toBe(8);
        expect(autoScrollFrames(0)).toBe(0);
        expect(autoScrollFrames(-3)).toBe(0);
    });
});
