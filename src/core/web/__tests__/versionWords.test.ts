/** The words of a version's row: few, and the time short when it is today. */

import { describe, expect, it } from 'vitest';
import { versionLabel, versionTime } from '../versionWords';

describe('version words', () => {
    const now = new Date(2026, 11, 10, 15, 0).getTime();
    const earlier = new Date(2026, 11, 10, 14, 5).getTime();
    const before = new Date(2026, 11, 8, 9, 30).getTime();

    it('says only the hour for today, and the day too before', () => {
        expect(versionTime(earlier, now)).toBe(new Date(earlier).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
        expect(versionTime(before, now)).toContain(new Date(before).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
    });

    it('names what changed, how many more, or the step back', () => {
        expect(versionLabel({ id: 'a', time: now, summary: 'Set value', more: 0 }, now)).toBe('Set value');
        expect(versionLabel({ id: 'a', time: now, summary: 'Moved', more: 3 }, now)).toBe('Moved +3');
        expect(versionLabel({ id: 'a', time: now, summary: 'Back', more: 0, to: earlier }, now)).toBe(`Back to ${versionTime(earlier, now)}`);
    });
});
