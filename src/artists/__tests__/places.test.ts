import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb-keyval', () => ({
    createStore: () => ({}),
    get: async (key: string) => kept.get(key),
    set: async (key: string, value: unknown) => void kept.set(key, value),
}));

import { artistKey, meantBy, placeOf, placesIn, placesOf, withoutGuests } from '../places';

const to = (type: string, resource: string, ended = false) => ({ type, ended, url: { resource } });
const song = (title: string, ...by: Array<[id: string, name: string, joinphrase?: string]>) => ({ title, 'artist-credit': by.map(([id, name, joinphrase = '']) => ({ name, joinphrase, artist: { id } })) });

beforeEach(() => kept.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('knows an artist by any way the name is written, without the guests', () => {
    expect(withoutGuests('Honey Dijon feat. Tim K & Nomi Ruiz')).toBe('Honey Dijon');
    expect(withoutGuests('Four Tet - Topic')).toBe('Four Tet');
    expect(artistKey('Burial & Four Tet')).toBe(artistKey('Four Tet, Burial'));
    expect(artistKey('Ben Böhmer')).toBe(artistKey('ben bohmer'));
});

it('shows only pages that are the artist\'s own, the one that sells first', () => {
    // As MusicBrainz has them of Four Tet, and a shop on an artist's own site.
    const places = placesIn([
        to('official homepage', 'http://www.fourtet.net/'),
        to('purchase for download', 'https://bleep.com/artist/356'),
        to('purchase for download', 'https://www.beatport.com/artist/four-tet/15489'),
        to('purchase for mail-order', 'https://shop.fourtet.net/'),
        to('patronage', 'https://ko-fi.com/someone'),
        to('patronage', 'https://www.patreon.com/gone', true),
        to('soundcloud', 'https://soundcloud.com/four-tet'),
        to('bandcamp', 'https://fourtet.bandcamp.com/'),
        to('purchase for download', 'https://fourtet.bandcamp.com/'),
    ]);
    expect(places.map(({ name }) => name)).toEqual(['Bandcamp', 'shop.fourtet.net', 'Ko-fi', 'fourtet.net']);
});

it('takes an address as a person writes it, and nothing that is none', () => {
    expect(placeOf('home', ' lea.bandcamp.com ')).toEqual({ kind: 'home', name: 'Bandcamp', url: 'https://lea.bandcamp.com/' });
    expect(placeOf('home', 'https://notbandcamp.com/x')!.name).toBe('notbandcamp.com');
    for (const none of ['', 'lea', 'javascript:alert(1)', 'file:///etc/passwd', 'https://bandcamp.com@evil.example/']) expect(placeOf('home', none)).toBeNull();
});

it('is sure who it is only when the songs say so', () => {
    const both = [song('Intro', ['a', 'Nova']), song('Intro', ['b', 'Nova'])];
    expect(meantBy('Nova', ['Intro'], both)).toEqual([]);
    expect(meantBy('Nova', ['Intro', 'Dust'], [...both, song('Dust', ['b', 'Nova'])])).toEqual([{ id: 'b', name: 'Nova' }]);
    expect(meantBy('Nova', ['Dust'], [song('Dust', ['c', 'Nova Twins']), song('Dust II', ['b', 'Nova'])])).toEqual([]);
    // Another's song with the same name and a guest is not it; a song made together is by both.
    expect(meantBy('Nova', ['Dust'], [song('Dust', ['b', 'Nova', ' feat. '], ['d', 'Lea'])])).toEqual([{ id: 'b', name: 'Nova' }]);
    expect(meantBy('Four Tet & Burial', ['Moth'], [song('Moth', ['x', 'Burial', ' + '], ['y', 'Four Tet'])]).map(({ id }) => id)).toEqual(['x', 'y']);
});

it('asks once, by name and titles alone, and has the answer offline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    const asked: string[] = [];
    const answers = [
        new Response('{"recordings": [{"ti', { status: 200 }),
        Response.json({ recordings: [song('Nacht', ['id-1', 'Lea'])] }),
        new Response('', { status: 503 }),
        Response.json({ relations: [to('bandcamp', 'https://lea.bandcamp.com/')] }),
    ];
    vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return answers.shift()!; });
    const [lea] = await placesOf('Lea', ['Nacht (Original Mix)']);
    expect(lea).toMatchObject({ id: 'id-1', name: 'Lea', places: [{ name: 'Bandcamp' }] });
    expect(new URL(asked[0]!).searchParams.get('query')).toBe('artist:(lea) AND recording:("Nacht")');
    expect(asked[3]).toContain('/artist/id-1?inc=url-rels');
    vi.stubGlobal('fetch', () => { throw new Error('offline'); });
    expect(await placesOf('LEA', ['Nacht'])).toEqual([lea]);
    // After a while it is asked again, and what was known stays when nobody answers.
    vi.setSystemTime(Date.now() + 90 * 24 * 3600_000);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await placesOf('Lea', ['Nacht'])).toEqual([lea]);
    await expect(placesOf('Mo', ['Fog'])).rejects.toThrow('offline');
});
