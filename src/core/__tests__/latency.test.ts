import { describe, expect, it } from 'vitest';
import { classifyLatency } from '../latency';

describe('classifyLatency', () => {
    it('puts a round trip in its band, each edge in the better one', () => {
        expect([5, 10, 11, 20, 21, 30, 31, 50, 51].map(classifyLatency)).toEqual([
            'excellent', 'excellent', 'good', 'good', 'acceptable', 'acceptable', 'poor', 'poor', 'bad',
        ]);
    });
});
