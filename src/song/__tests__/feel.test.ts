import { describe, expect, it } from 'vitest';
import { loosened, swingIn, swung, wander } from '../feel';

describe('how notes lie around the beat', () => {
    it('swing puts every second step late and leaves the first where it is', () => {
        expect([0, 480, 960, 1440, 1920].map((tick) => swung(tick, 480, 2 / 3))).toEqual([0, 640, 960, 1600, 1920]);
        // What lies between is stretched along, in order.
        const all = Array.from({ length: 961 }, (_, tick) => swung(tick, 480, 0.75));
        expect(all.every((at, tick) => tick === 0 || at >= all[tick - 1]!)).toBe(true);
        expect(swung(700, 480, 0.5)).toBe(700);
    });

    it('finds eighths, or sixteenths where they are played, straight or a shuffle already', () => {
        expect(swingIn([0, 480, 960, 1440], 960)).toMatchObject({ step: 480, late: false });
        expect(swingIn([0, 640, 960, 1600], 960)).toMatchObject({ step: 480, late: true });
        expect(swingIn([10, 470, 975, 1450], 960)).toMatchObject({ step: 480, late: false });
        expect(swingIn([0, 240, 480, 960], 960)).toMatchObject({ step: 240, late: false });
        expect(swingIn([0, 320, 480, 960], 960)).toMatchObject({ step: 240, late: true });
        expect(swingIn([0, 960], 960)).toMatchObject({ late: false });
    });

    it('a hand wanders around the beat, mostly a little, and the same way each time', () => {
        const all = Array.from({ length: 2000 }, (_, nth) => wander(nth * 240, 36 + (nth % 12), 0));
        const mean = all.reduce((sum, one) => sum + one, 0) / all.length;
        expect(Math.abs(mean)).toBeLessThan(0.03);
        expect(Math.max(...all.map(Math.abs))).toBeLessThanOrEqual(1);
        expect(all.filter((one) => Math.abs(one) < 0.5).length).toBeGreaterThan(1400);
        expect(wander(480, 36, 0)).toBe(wander(480, 36, 0));
        expect(wander(480, 36, 0)).not.toBe(wander(480, 36, 1));
    });

    it('a hand never runs one stroke of a key into the next, nor plays before the clip begins', () => {
        const roll = Array.from({ length: 64 }, (_, nth) => ({ at: nth * 120, durTick: 120, pitch: 38, vel: 100 }));
        const played = loosened(roll, { ticks: 30, hard: 12, from: 0 });
        expect(played[0]!.at).toBeGreaterThanOrEqual(0);
        for (const [nth, note] of played.entries()) {
            expect(Math.abs(note.at - roll[nth]!.at)).toBeLessThanOrEqual(30);
            expect(Math.abs(note.vel - 100)).toBeLessThanOrEqual(12);
            if (played[nth + 1]) expect(note.at + note.durTick).toBeLessThanOrEqual(played[nth + 1]!.at);
        }
        expect(new Set(played.map(({ vel }) => vel)).size).toBeGreaterThan(5);
    });
});
