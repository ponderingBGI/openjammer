/** The beat of a hand that gets slower and faster is found, and the song goes along with it. */

import { describe, expect, it } from 'vitest';
import { beatsPlayed, paceOf } from '../tempoFollow';
import { buildTempoMap, secondsToTick } from '../tempoMap';

/** When each beat is, at a tempo that depends on how far on it is. */
function line(count: number, bpm: (part: number) => number): number[] {
    const beats = [0];
    for (let i = 0; i < count; i++) beats.push(beats[i]! + 60_000 / bpm(i / count));
    return beats;
}
/** The strokes of a rhythm in sixteenths of a bar, with a hand that is up to `off` ms beside it. */
function strokes(beats: readonly number[], rhythm: readonly number[], off = 0): number[] {
    let seed = 11;
    const some = () => ((seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647) * 2 - 1;
    const all: number[] = [];
    for (let bar = 0; bar * 4 + 4 < beats.length; bar++) {
        for (const place of rhythm) {
            const beat = bar * 4 + Math.floor(place / 4);
            all.push(beats[beat]! + ((place % 4) / 4) * (beats[beat + 1]! - beats[beat]!) + (all.length ? some() * off : 0));
        }
    }
    return all;
}
const ROCK = [0, 4, 6, 8, 12, 14];
const furthest = (found: readonly number[], beats: readonly number[]) => Math.max(...found.slice(0, -1).map((ms, i) => Math.abs(ms - beats[i]!)));

describe('the beat of a hand', () => {
    it.each([
        ['keeps to one', () => 100],
        ['gets faster', (part: number) => 90 + 40 * part],
        ['gets slower', (part: number) => 120 - 35 * part],
        ['breathes', (part: number) => 100 + 14 * Math.sin(part * 2 * Math.PI)],
    ])('is found where it %s', (_, bpm) => {
        const beats = line(48, bpm);
        expect(furthest(beatsPlayed(strokes(beats, ROCK))!, beats)).toBeLessThan(10);
        expect(furthest(beatsPlayed(strokes(beats, ROCK, 15))!, beats)).toBeLessThan(35);
    });

    it('is not made up where there is too little', () => {
        expect(beatsPlayed([0, 500, 1000])).toBeNull();
        expect(beatsPlayed([0, 10, 20, 500, 510])).toBeNull();
    });
});

describe('the tempos of the song that goes along', () => {
    it('is one where one was kept', () => {
        expect(paceOf(strokes(line(32, () => 96), ROCK, 12), 960)!.tempos).toEqual([{ tick: 0, bpm: expect.closeTo(96, 0) }]);
    });

    it('goes from the one to the other, in few steps, and each stroke is heard when it was played', () => {
        const beats = line(48, (part) => 90 + 40 * part);
        const played = strokes(beats, ROCK, 10);
        const { tempos, tickAt } = paceOf(played, 960)!;
        expect(tempos[0]!.bpm).toBeLessThan(96);
        expect(tempos.at(-1)!.bpm).toBeGreaterThan(122);
        expect(tempos.length).toBeLessThan(16);
        expect(tempos.every(({ bpm }, i) => i === 0 || bpm > tempos[i - 1]!.bpm)).toBe(true);
        const map = buildTempoMap({ ppq: 960, sampleRate: 48_000, tempoBpm: tempos[0]!.bpm, tempos });
        // Within a tick, which is less than a millisecond.
        for (const ms of played) expect(Math.abs(secondsToTick(map, ms / 1000) - tickAt(ms))).toBeLessThan(1.5);
        // The first beat of each bar is on its line, as near as nobody hears.
        for (let bar = 0; bar < 11; bar++) expect(Math.abs(tickAt(beats[bar * 4]!) - bar * 3840)).toBeLessThan(80);
    });
});
