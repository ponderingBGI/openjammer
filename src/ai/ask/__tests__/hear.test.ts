/** A listen when the engine is at another render. */

import { describe, expect, it } from 'vitest';
import { whenFree } from '../hear';

const busy = { status: 'refused', reasons: ['render 12 is under way: one render at a time; its rendered line says when it is done, or say render cancel'] };

describe('a listen while another render runs', () => {
    it('waits until the engine is free', async () => {
        const answers = [busy, busy, { status: 'rendered' }];
        expect(await whenFree(async () => answers.shift()!, 1_000, 1)).toEqual({ status: 'rendered' });
        expect(answers).toHaveLength(0);
    });

    it('says why when it takes too long, and at once when it is something else', async () => {
        expect(await whenFree(async () => busy, 5, 1)).toEqual(busy);
        let asked = 0;
        const other = { status: 'refused', reasons: ['bits is 16, 24 or 32f'] };
        expect(await whenFree(async () => (asked++, other), 1_000, 1)).toEqual(other);
        expect(asked).toBe(1);
    });
});
