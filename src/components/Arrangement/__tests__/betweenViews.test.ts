import { describe, expect, it } from 'vitest';
import { betweenViews, type TimeView } from '../useTimelineView';

describe('the way between two views of the timeline', () => {
    const near: TimeView = { leftTick: 40_000, pxPerTick: 0.2 };
    const far: TimeView = { leftTick: 0, pxPerTick: 0.01 };
    const xOf = (view: TimeView, tick: number) => (tick - view.leftTick) * view.pxPerTick;

    it('begins and ends where it should', () => {
        for (const [at, view] of [[0, near], [1, far]] as const) {
            expect(betweenViews(near, far, at).leftTick).toBeCloseTo(view.leftTick, 6);
            expect(betweenViews(near, far, at).pxPerTick).toBeCloseTo(view.pxPerTick, 9);
        }
    });

    it('changes the scale evenly to the eye, round the one place both have at the same spot', () => {
        const still = (near.leftTick * near.pxPerTick - far.leftTick * far.pxPerTick) / (near.pxPerTick - far.pxPerTick);
        const x = xOf(near, still);
        expect(xOf(far, still)).toBeCloseTo(x, 6);
        const steps = [0.25, 0.5, 0.75].map((at) => betweenViews(near, far, at));
        for (const view of steps) expect(xOf(view, still)).toBeCloseTo(x, 6);
        expect(steps[1]!.pxPerTick / steps[0]!.pxPerTick).toBeCloseTo(steps[2]!.pxPerTick / steps[1]!.pxPerTick, 9);
    });

    it('slides along when the scale stays', () => {
        expect(betweenViews(near, { ...near, leftTick: 60_000 }, 0.5)).toEqual({ leftTick: 50_000, pxPerTick: near.pxPerTick });
    });
});
