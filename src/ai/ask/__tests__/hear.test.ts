/** What comes out now, as whoever is in the room hears it. */

import { afterEach, expect, it, vi } from 'vitest';
import { closePatch, openPatch } from '../../../core/__tests__/corePatch';
import { listenToSong } from '../hear';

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

it('is as loud as the speaker lets it out', async () => {
    expect((await listen()).summary).toContain('peak -6.0 dB');
    closePatch();
    vi.restoreAllMocks();
    expect((await listen('volume=0.5')).summary).toContain('peak -12.0 dB');
    closePatch();
    vi.restoreAllMocks();
    const { summary, sound } = await listen('mute=1');
    expect([summary.endsWith('It is silent.'), sound]).toEqual([true, undefined]);
});
