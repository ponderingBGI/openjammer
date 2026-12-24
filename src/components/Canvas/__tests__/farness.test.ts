import { describe, expect, it } from 'vitest';
import { farness } from '../farness';

describe('how far away the cards are', () => {
    it('is nothing near by, and one step more each time they get much smaller', () => {
        expect([2, 1, 0.75].map(farness)).toEqual([undefined, undefined, undefined]);
        expect([0.7, 0.5, 0.25].map(farness)).toEqual([1, 2, 3]);
    });
});
