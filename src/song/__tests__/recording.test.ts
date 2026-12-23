import { describe, expect, it } from 'vitest';
import { punchRecordState } from '../recording';

describe('Wave 7b punch state', () => {
    it('dims armed record outside an enabled punch range', () => {
        const range = { startTick: 100, endTick: 200 };
        expect(punchRecordState(false, range, 50)).toBe('off');
        expect(punchRecordState(true, range, 150)).toBe('inside');
        expect(punchRecordState(true, range, 250)).toBe('outside');
    });
});
