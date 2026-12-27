import { describe, expect, it } from 'vitest';
import type { Arrangement, ArrangementTrack } from '../../../song/types';
import { clipGeometry, laneFor, partInSight, shareBox, sharesOf, stretchInSight, tickToPx, virtualizationWindow } from '../geometry';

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

describe('sounds that share a lane', () => {
    const sound = (id: string, startTick: number, lengthTick: number, layerIndex?: number) => ({ id, startTick, lengthTick, layerIndex });
    const shares = (...sounds: Array<ReturnType<typeof sound>>) => Object.fromEntries([...sharesOf(sounds, 960)].map(([id, { row, of }]) => [id, `${row}/${of}`]));

    it('stand above each other while they are heard at once, the one that was there first on top', () => {
        // The second voice came in a moment early: the first stays where it is.
        expect(shares(sound('one', 1000, 8000), sound('two', 990, 8000), sound('alone', 20_000, 4000))).toEqual({ one: '0/2', two: '1/2' });
        // The third has the room of the first again, and all three are as high as each other.
        expect(shares(sound('one', 0, 8000), sound('two', 4000, 8000), sound('three', 9000, 8000))).toEqual({ one: '0/2', two: '1/2', three: '0/2' });
    });

    it('have the whole lane when they only meet, or when one replaces the other', () => {
        expect(shares(sound('one', 0, 8000), sound('two', 7500, 8000))).toEqual({});
        expect(shares(sound('one', 0, 8000), sound('take', 0, 8000, 1))).toEqual({});
        // A short one is on the other long before a beat has passed.
        expect(shares(sound('one', 0, 8000), sound('hit', 3000, 400))).toEqual({ one: '0/2', hit: '1/2' });
    });

    it('fill the lane between them, with a little room in between', () => {
        expect(shareBox(72)).toEqual({ top: 4, height: 64 });
        const [above, below] = [shareBox(72, { row: 0, of: 2 }), shareBox(72, { row: 1, of: 2 })];
        expect(above.top).toBe(4);
        expect(below.top - above.top - above.height).toBe(2);
        expect(below.top + below.height).toBe(68);
    });
});

describe('how high a lane is by itself', () => {
    const sung = (count: number, layerIndex?: number) => ({
        track: { ref: 'mic', clips: Array.from({ length: count }, (_, i) => ({ id: `c${i}`, sourceId: 'voice', startTick: i, lengthTick: 9600, ...(layerIndex ? { layerIndex: i } : {}) })) },
        sources: { voice: { id: 'voice', kind: 'audio' } },
    }) as unknown as { track: ArrangementTrack; sources: Arrangement['sources'] };
    const high = ({ track, sources }: ReturnType<typeof sung>) => laneFor(track, sources, 960, 72);

    it('has room for each voice that is sung over the others, and is plain for takes of which one is heard', () => {
        expect(high(sung(1))).toBe(72);
        expect(high(sung(10))).toBeGreaterThanOrEqual(10 * 44);
        expect(shareBox(high(sung(10)), { row: 9, of: 10 }).height).toBeGreaterThan(40);
        expect(high(sung(3, 1))).toBe(72);
    });
});

describe('stretchInSight', () => {
    it('holds what is seen, and is the same one while the lanes scroll a little', () => {
        for (const left of [0, 1, 511, 512, 5000]) {
            const { from, to } = stretchInSight(left, 900);
            expect(from).toBeLessThanOrEqual(left);
            expect(to).toBeGreaterThanOrEqual(left + 900);
        }
        expect(stretchInSight(20, 900)).toEqual(stretchInSight(100, 900));
    });
});
