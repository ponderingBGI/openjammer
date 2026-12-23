import { describe, expect, it } from 'vitest';
import { clipGeometry, partInSight, tickToPx, virtualizationWindow } from '../geometry';

describe('arrangement clip geometry', () => {
    it('maps ticks to pixels relative to the visible origin', () => {
        expect(tickToPx(960, 480, 0.25)).toBe(120);
        expect(clipGeometry(960, 1920, 480, 0.25)).toEqual({ left: 120, width: 480 });
    });
});

describe('arrangement lane virtualization boundaries', () => {
    const windowFor = (heights: number[], top: number, height = 100) => virtualizationWindow(heights, { left: 0, top: top + 64, width: 800, height: height + 64 }, 1, 200, 64);

    it('handles zero lanes and a viewport below every lane', () => {
        expect(windowFor([], 0)).toMatchObject({ offsets: [0], firstLane: 0, lastLane: 0 });
        expect(windowFor([40, 50], 500)).toMatchObject({ firstLane: 1, lastLane: 2 });
    });

    it('uses half-open exact boundaries and mixed automation heights', () => {
        expect(windowFor([40, 120, 60], 40, 120)).toMatchObject({ firstLane: 0, lastLane: 3 });
        expect(windowFor([40, 120, 60], 160, 1)).toMatchObject({ firstLane: 1, lastLane: 3 });
    });

    it('recomputes safely when lane heights change during scroll', () => {
        const before = windowFor([72, 72, 72, 72], 150, 80);
        const after = windowFor([72, 240, 72, 72], 150, 80);
        expect(before.firstLane).toBe(1);
        expect(after.firstLane).toBe(0);
        expect(after.lastLane).toBeGreaterThan(after.firstLane);
    });
});

describe('the part of a clip that is painted', () => {
    const screen = (left: number) => ({ left, width: 1200 });

    it('is all of a clip that is not much wider than the screen', () => {
        expect(partInSight({ left: 300, width: 900 }, screen(0))).toEqual({ left: 0, width: 900 });
    });

    it('stays small however long the clip is, holds all one sees, and stands still while one scrolls a little', () => {
        const clip = { left: 500, width: 400_000 };
        for (const left of [0, 900, 77_777, 399_500]) {
            const part = partInSight(clip, screen(left));
            expect(part.width).toBeLessThan(6000);
            expect(clip.left + part.left).toBeLessThanOrEqual(Math.max(left, clip.left));
            expect(clip.left + part.left + part.width).toBeGreaterThanOrEqual(Math.min(left + 1200, clip.left + clip.width));
        }
        expect(partInSight(clip, screen(10_000))).toEqual(partInSight(clip, screen(10_100)));
    });

    it('is nothing of a clip that is out of sight', () => {
        expect(partInSight({ left: 9000, width: 500 }, screen(0)).width).toBe(0);
        expect(partInSight({ left: 0, width: 500 }, screen(5000)).width).toBe(0);
    });
});
