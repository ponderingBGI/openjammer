import { describe, expect, it } from 'vitest';
import { getGridLadder } from '../rulerMarks';

describe('arrangement grid ladder', () => {
    it.each([
        [104, 1, 1, true],
        [48, 1, 1, true],
        [36, 1, 1, false],
        [9, 1, 4, false],
        [8, 1, 16, false],
        [4, 4, 16, false],
        [2, 16, 64, false],
    ])('at %d px a bar has a line every %d bars and a number every %d', (pxPerBar, barStride, labelStride, drawBeats) => {
        expect(getGridLadder(pxPerBar, 4, '1/16')).toEqual({ barStride, labelStride, drawBeats });
    });

    it('keeps the bars and leaves out the beats with no grid', () => {
        expect(getGridLadder(104, 4, 'none')).toMatchObject({ barStride: 1, drawBeats: false });
    });
});
