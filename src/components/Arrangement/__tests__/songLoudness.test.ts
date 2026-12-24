/** How loud the song is all along: what is put down as it plays, and what a turn of the master makes of it. */

import { describe, expect, it } from 'vitest';
import { emptyLoudness, hearAt, heldDown, loudWith, wholeLoudness } from '../songLoudness';

const at = (lufs: number, peak: number, gain = 0) => ({ lufs, peak, gain, ceiling: -1 });
const TICKS = 960;

describe('the loudness of a song', () => {
    it('fills the way that was played, and not what was jumped over', () => {
        const song = emptyLoudness(TICKS);
        hearAt(song, undefined, 10, at(-20, -9));
        hearAt(song, 10, 500, at(-18, -6));
        hearAt(song, 500, 9600, at(-12, -3));
        expect(song.at.map((heard) => heard?.lufs).slice(0, 5)).toEqual([-18, -18, -18, -18, -18]);
        expect(song.at[5]).toBeUndefined();
        expect(song.at[80]?.lufs).toBe(-12);
        // Before the song nothing is put down, and played again it is what is heard now.
        hearAt(song, undefined, -40, at(-3, 0));
        hearAt(song, undefined, 0, at(-30, -20));
        expect(song.at[0]?.lufs).toBe(-30);
    });

    it('keeps the loudest peak of a place while the playhead is in it', () => {
        const song = emptyLoudness(TICKS);
        hearAt(song, undefined, 10, at(-20, -2));
        hearAt(song, 10, 20, at(-20, -9));
        expect(song.at[0]?.peak).toBe(-2);
        hearAt(song, 20, 30, at(-14, -4, 6));
        expect(song.at[0]).toMatchObject({ peak: -4, gain: 6 });
    });

    it('goes with the master up to its ceiling, and gains less from there', () => {
        const heard = at(-20, -7);
        expect(loudWith(heard, { gain: 6, ceiling: -1 })).toBeCloseTo(-14);
        expect(heldDown(heard, { gain: 6, ceiling: -1 })).toBe(0);
        expect(heldDown(heard, { gain: 10, ceiling: -1 })).toBe(4);
        expect(loudWith(heard, { gain: 10, ceiling: -1 })).toBeCloseTo(-12);
        // Back where it was heard it is what was heard, held down or not.
        const pushed = at(-9, 5, 12);
        expect(loudWith(pushed, { gain: 12, ceiling: -1 })).toBe(-9);
        expect(loudWith(pushed, { gain: 0, ceiling: -1 })).toBeCloseTo(-18);
        expect(loudWith(at(-70, -120), { gain: 12, ceiling: -1 })).toBe(-70);
    });

    it('is measured without its silences and its softest places', () => {
        const song = emptyLoudness(TICKS);
        const set = { gain: 0, ceiling: -1 };
        expect(wholeLoudness(song, set)).toBeUndefined();
        song.at = [at(-70, -120), undefined, at(-14, -3), at(-14, -3), at(-40, -30)];
        expect(wholeLoudness(song, set)).toBeCloseTo(-14);
        expect(wholeLoudness(song, { gain: -6, ceiling: -1 })).toBeCloseTo(-20);
    });
});
