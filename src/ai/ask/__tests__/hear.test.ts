/** A listen when the engine is at another render, and what comes out now as whoever is in the room hears it. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePatch, openPatch } from '../../../core/__tests__/corePatch';
import { listenToSong, whenFree } from '../hear';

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

let now = 0;
afterEach(() => { closePatch(); vi.restoreAllMocks(); });

const listen = async (...set: string[]) => {
    const { binding, session } = await openPatch(['node synth audio.poly', `node out audio.out ${set.join(' ')}`, 'wire synth.audio -> out.audio']);
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1_000));
    let frame = 0;
    vi.spyOn(session, 'tap').mockImplementation(async () => {
        const samples = Float32Array.from({ length: 4_800 }, (_, i) => 0.5 * Math.sin(i / 10));
        frame += samples.length;
        return { rate: 48_000, channels: 1, frame: frame - samples.length, samples } as never;
    });
    return listenToSong(binding, { now: true });
};

it('what comes out now is as loud as the speaker lets it out', async () => {
    expect((await listen()).summary).toContain('peak -6.0 dB');
    closePatch();
    vi.restoreAllMocks();
    expect((await listen('volume=0.5')).summary).toContain('peak -12.0 dB');
    closePatch();
    vi.restoreAllMocks();
    const { summary, sound } = await listen('mute=1');
    expect([/s: [^.]*silent/i.test(summary), sound]).toEqual([true, undefined]);
});
