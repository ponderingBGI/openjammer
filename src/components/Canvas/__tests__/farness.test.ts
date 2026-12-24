import { describe, expect, it } from 'vitest';
import { farness, isFar } from '../farness';

describe('how far away the cards are', () => {
    it('is nothing near by, and one step more each time they get much smaller', () => {
        expect([2, 1, 0.75].map(farness)).toEqual([undefined, undefined, undefined]);
        expect([0.7, 0.5, 0.25, 0.2, 0.1, 0.03].map(farness)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('is so far that a card is a tile once nothing on it could be read', () => {
        expect([1, 0.3, 0.22].map(isFar)).toEqual([false, false, false]);
        expect([0.2, 0.03].map(isFar)).toEqual([true, true]);
    });
});
