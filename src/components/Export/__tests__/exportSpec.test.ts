import { describe, expect, it } from 'vitest';
import { clipWarning, peakWarning } from '../exportSpec';

describe('export report', () => {
    it('warns above -1 dBFS and on any clipped sample', () => {
        expect(peakWarning(-1)).toBe(false);
        expect(peakWarning(-0.999)).toBe(true);
        expect(clipWarning(0)).toBe(false);
        expect(clipWarning(1)).toBe(true);
    });
});
