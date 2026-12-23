import { describe, expect, it } from 'vitest';
import { padAt, padsLaid, PADS_WIDTH, PadsMotion, wavePath } from '../pads';

describe('the pads of a sampler', () => {
    it('lie in one row up to three and in two from four on, and fill the card', () => {
        const columns = (n: number) => new Set(padsLaid(n).pads.map(({ x }) => x)).size;
        expect([2, 3, 4, 5, 6, 7, 8].map(columns)).toEqual([2, 3, 2, 3, 3, 4, 4]);
        for (const n of [2, 3, 5, 8]) expect(Math.max(...padsLaid(n).pads.map(({ x, width }) => x + width))).toBeCloseTo(PADS_WIDTH);
        expect(padsLaid(4).height).toBeGreaterThan(padsLaid(3).height);
    });

    it('are hit harder in the middle, and not between', () => {
        const { pads } = padsLaid(8);
        const { x, y, width, height } = pads[5]!;
        expect(padAt(pads, x + width / 2, y + height / 2)).toEqual({ pad: 5, velocity: 1 });
        expect(padAt(pads, x + 1, y + 1)!.velocity).toBeLessThan(0.7);
        expect(padAt(pads, x - 2, y + 5)).toBeNull();
    });

    it('show a soft sound as tall as a loud one', () => {
        const [pad] = padsLaid(2).pads;
        expect(wavePath([0.01, 0.02], pad!)).toBe(wavePath([0.5, 1], pad!));
        expect(wavePath([], pad!)).toBe('');
    });

    it('go in when hit, are lit until the sound has ended, and come to rest', () => {
        const motion = new PadsMotion();
        motion.hit(1, 1, 0.5);
        expect(motion.step(0.02)).toBe(true);
        expect(motion.pads[1]!.push).toBeGreaterThan(0.01);
        for (let i = 0; i < 20; i++) motion.step(0.02);
        expect(motion.pads[1]!.heard).toBeCloseTo(0.84);
        expect(motion.pads[1]!.lit).toBeGreaterThan(0);
        for (let i = 0; i < 60; i++) motion.step(0.02);
        expect(motion.pads[1]).toEqual({ push: 0, lit: 0, heard: 1 });
        expect(motion.step(0.02)).toBe(false);
        expect(motion.pads[0]).toEqual({ push: 0, lit: 0, heard: 1 });
    });
});
