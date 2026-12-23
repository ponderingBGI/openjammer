import { describe, expect, it } from 'vitest';
import { aimedAt, PAST, STILL, turn } from '../ringAim';

const WAYS = [0, 90, 180, 270];

describe('the tool a hand points at', () => {
    it('is the one that lies that way, however far the hand went', () => {
        expect([aimedAt(WAYS, 0, -40), aimedAt(WAYS, 40, 0), aimedAt(WAYS, 0, 40), aimedAt(WAYS, -40, 0)]).toEqual([0, 1, 2, 3]);
        expect(aimedAt(WAYS, PAST - 2, 0)).toBe(1);
        expect(aimedAt(WAYS, 60, -30)).toBe(1);
    });

    it('is none in the middle, and none past the ring', () => {
        expect(aimedAt(WAYS, STILL - 2, 0)).toBe(-1);
        expect(aimedAt(WAYS, PAST + 2, 0)).toBe(-1);
    });

    it('is none where nothing lies, and the nearer one between two', () => {
        expect(aimedAt([0, 180], 60, 0)).toBe(-1);
        expect(aimedAt([0, 45, 90], 40, -44)).toBe(1);
        expect(aimedAt([0, 315], -60, -20)).toBe(1);
        expect(aimedAt([], 0, -60)).toBe(-1);
    });
});

describe('the bead', () => {
    it('rolls the short way round', () => {
        expect(turn(0, 270)).toBe(-90);
        expect(turn(270, 0)).toBe(90);
        expect(turn(700, 0)).toBe(20);
        expect(Math.abs(turn(0, 180))).toBe(180);
    });
});
