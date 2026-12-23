import { describe, expect, it } from 'vitest';
import { rubberBand, stepSpring } from '../spring';

const run = (offset: number, velocity: number, damping: number, step: number) => {
    let low = offset;
    let high = offset;
    for (let t = 0; t < 2; t += step) {
        [offset, velocity] = stepSpring(offset, velocity, step, 0.4, damping);
        low = Math.min(low, offset);
        high = Math.max(high, offset);
    }
    return { offset, velocity, low, high };
};

describe('stepSpring', () => {
    it('arrives, and with damping 1 never passes its target', () => {
        const { offset, velocity, low } = run(100, 0, 1, 1 / 60);
        expect(Math.abs(offset)).toBeLessThan(0.01);
        expect(Math.abs(velocity)).toBeLessThan(0.1);
        expect(low).toBeGreaterThanOrEqual(0);
    });

    it('below 1 it swings past once, a little, and arrives', () => {
        const { offset, low } = run(100, 0, 0.8, 1 / 60);
        expect(low).toBeLessThan(0);
        expect(low).toBeGreaterThan(-5);
        expect(Math.abs(offset)).toBeLessThan(0.01);
    });

    it.each([1, 0.8])('goes the same way whatever the frame rate (damping %s)', (damping) => {
        let fine: [number, number] = [100, 300];
        for (let i = 0; i < 6; i++) fine = stepSpring(fine[0], fine[1], 0.01, 0.4, damping);
        const coarse = stepSpring(100, 300, 0.06, 0.4, damping);
        expect(coarse[0]).toBeCloseTo(fine[0], 6);
        expect(coarse[1]).toBeCloseTo(fine[1], 6);
    });
});

describe('rubberBand', () => {
    it('follows the hand inside, and less and less outside', () => {
        expect(rubberBand(50, 0, 100)).toBe(50);
        const near = rubberBand(110, 0, 100) - 100;
        const far = rubberBand(400, 0, 100) - 100;
        expect(near).toBeGreaterThan(0);
        expect(near).toBeLessThan(10);
        expect(far).toBeLessThan(60);
        expect(rubberBand(-10, 0, 100)).toBeCloseTo(-near, 9);
    });
});
