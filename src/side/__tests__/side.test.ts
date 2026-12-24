import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeWav } from '../../core/coreSamples';
import { readDetails } from '../../core/soundFiles';
import { tagSong } from '../../songs/tagSong';
import { cutByPauses, cutBySleeve, pausesOf, songsOf } from '../pauses';
import { findSleeves, sidesOf } from '../sleeves';
import { LEVELS, SideSound } from '../sound';

const RATE = 8000;
/** A side of a record: silence, the needle, its groove, and songs of some seconds with a pause after each. */
function side(songs: ReadonlyArray<readonly [seconds: number, pause: number]>): Float32Array {
    let seed = 7;
    const noise = () => ((seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647 - 0.5) * 2;
    const all = new Float32Array(Math.round((6 + songs.reduce((sum, [seconds, pause]) => sum + seconds + pause, 0)) * RATE));
    for (let n = RATE; n < all.length; n++) all[n] = noise() * 0.002 + (n % 5003 < 20 ? noise() * 0.3 : 0) + (n < RATE * 1.1 ? 0.6 : 0);
    let at = 5 * RATE;
    for (const [seconds, pause] of songs) {
        for (let n = 0; n < seconds * RATE; n++) all[at + n]! += Math.sin(n * 0.35) * 0.3 * (0.6 + 0.4 * Math.sin(n / 9000));
        at += Math.round((seconds + pause) * RATE);
    }
    return all;
}
const pauses = async (samples: Float32Array) => pausesOf((await new SideSound([writeWav([samples], RATE)]).levels()).quiet);

describe('the sound of a side', () => {
    it('is one over several takes, and a part of it is the same samples in 24 bits', async () => {
        const [left, right] = [0, 1].map((c) => Float32Array.from({ length: 1000 }, (_, n) => Math.round(Math.sin(n * 0.1 + c) * 0x40_0000) / 0x80_0000));
        const take = (from: number, to: number) => writeWav([left!.slice(from, to), right!.slice(from, to)], RATE);
        const sound = new SideSound([take(0, 333), take(333, 1000)]);
        expect([sound.frames, sound.channels, sound.rate]).toEqual([1000, 2, RATE]);
        const part = new SideSound([await sound.part(300 / RATE, 700 / RATE)]);
        expect(part.frames).toBe(400);
        // Its edges come and go; all between them is as it was.
        const [is, was] = [part.read(50, 300), sound.read(350, 300)];
        expect(is).toEqual(was);
        expect(Math.abs(part.read(0, 1)[0]!)).toBe(0);
        expect(sound.whole().size).toBe(44 + 1000 * 8);
        expect(() => new SideSound([take(0, 10), writeWav([left!], RATE)])).toThrow();
        expect(() => new SideSound([new Uint8Array(9)])).toThrow('not a WAV file');
    });

    it('stays as loud as it is where whole numbers cannot say it', async () => {
        const loud = new SideSound([writeWav([new Float32Array(1000).fill(1.5)], RATE)]);
        expect(new SideSound([await loud.part(0, 0.1)]).read(400, 1)[0]).toBe(1.5);
    });

    it('says what each song is, and its album', async () => {
        const bytes = tagSong(await new SideSound([writeWav([new Float32Array(1000)], RATE)]).part(0, 0.1), { title: 'Nacht', artist: 'Lea', album: 'Fog', track: '3' });
        expect(await readDetails(async (from, to) => bytes.slice(from, to), bytes.length)).toMatchObject({ title: 'Nacht', artist: 'Lea' });
        const text = new TextDecoder('latin1').decode(bytes);
        expect(text).toContain('TALB');
        expect(text).not.toContain('WCOP');
    });
});

describe('the songs of a side', () => {
    it('stay in step with the record where its rate is no multiple of the levels', async () => {
        const rate = 11_025;
        const sound = new Float32Array(rate * 900);
        // A click every 100 seconds.
        for (let at = 100; at < 900; at += 100) sound.fill(0.5, at * rate, at * rate + 200);
        const { peaks } = await new SideSound([writeWav([sound], rate)]).levels();
        expect(peaks).toHaveLength(900 * LEVELS);
        expect([...peaks.keys()].filter((n) => peaks[n]! > 0.4)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => n * 100 * LEVELS));
    });

    it('are cut in its pauses, past the needle and the clicks', async () => {
        const found = await pauses(side([[60, 2], [80, 1.5], [50, 4]]));
        const cuts = cutByPauses(found);
        expect(cuts.at).toHaveLength(2);
        [67, 148.5].forEach((begins, n) => {
            expect(cuts.at[n]!).toBeLessThanOrEqual(begins + 0.05);
            expect(cuts.at[n]!).toBeGreaterThan(begins - 1);
        });
        expect(cuts.from).toBeGreaterThan(4);
        expect(cuts.from).toBeLessThanOrEqual(5);
        expect(cuts.to).toBeGreaterThanOrEqual(198.5);
        expect(cuts.to).toBeLessThan(200.5);
        // The groove after a song is no part of it.
        const [first] = songsOf(cuts, found.pauses);
        expect(first!.to).toBeGreaterThan(65);
        expect(first!.to).toBeLessThan(66.6);
    });

    it('begin where the sleeve says when there is no pause, and the right sleeve fits best', async () => {
        const found = await pauses(side([[60, 2], [40, 0], [50, 2], [90, 3]]));
        const { cuts, off } = cutBySleeve(found, [60, 40, 51, 90]);
        expect(cuts.at).toHaveLength(3);
        expect(Math.abs(cuts.at[1]! - 107)).toBeLessThan(3);
        expect(Math.abs(cuts.at[2]! - 159)).toBeLessThan(1);
        expect(cutBySleeve(found, [90, 50, 40, 60]).off).toBeGreaterThan(off + 1);
        expect(cutBySleeve(found, [240]).cuts.at).toEqual([]);
    });
});

describe('a sleeve', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    const answers = (...all: Array<[status: number, body: unknown]>) => {
        const fetch = vi.fn(async (_: string) => { const [status, body] = all.shift()!; return new Response(JSON.stringify(body), { status }); });
        vi.stubGlobal('fetch', fetch);
        return fetch;
    };
    const { signal } = new AbortController();

    it('is found once for all its countries, vinyl first, and asked for again while many ask', async () => {
        const release = (id: string, format: string, date: string) => ({ id, title: 'Fog', date, 'track-count': 4, 'artist-credit': [{ name: 'Lea', joinphrase: ' & ' }, { name: 'Mo' }], media: [{ format, 'track-count': 4 }] });
        const fetch = answers([503, {}], [200, { releases: [release('a', 'CD', '1998-05-12'), release('b', '12" Vinyl', '1998'), release('c', 'CD', '1999')] }]);
        expect(await findSleeves('lea fog', signal)).toEqual([
            { id: 'b', title: 'Fog', artist: 'Lea & Mo', year: '1998', format: 'Vinyl', songs: 4 },
            { id: 'a', title: 'Fog', artist: 'Lea & Mo', year: '1998', format: 'CD', songs: 4 },
        ]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch.mock.calls[0]![0]).toContain('query=lea+fog');
    });

    it('has its songs by side, or by disc', async () => {
        const track = (number: string, length: number | null) => ({ number, title: `Song ${number}`, length, 'artist-credit': [{ name: 'Lea' }] });
        answers([200, { media: [{ position: 1, tracks: [track('A1', 61_000), track('A2', null), track('B', 9000)] }, { position: 2, tracks: [track('1', 1000)] }] }]);
        expect(await sidesOf('b', signal)).toEqual([
            { name: 'A', songs: [{ title: 'Song A1', artist: 'Lea', seconds: 61 }, { title: 'Song A2', artist: 'Lea', seconds: 0 }] },
            { name: 'B', songs: [{ title: 'Song B', artist: 'Lea', seconds: 9 }] },
            { name: 'Disc 2', songs: [{ title: 'Song 1', artist: 'Lea', seconds: 1 }] },
        ]);
    });
});
