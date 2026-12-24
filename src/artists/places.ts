/**
 * Where an artist takes money themselves: their own shop, a page to give on,
 * their home page. Never guessed, since a wrong page would send the money to
 * somebody else. An artist is only known when MusicBrainz has a song that was
 * heard under their name, and every match is the same artist: a name alone
 * can be anybody's. What it answers is kept, so it is there offline.
 *
 * Asked are only names and titles, and only when somebody wants to pay or buy.
 * How much was heard goes nowhere.
 */

import { createStore, get, set } from 'idb-keyval';
import { titleKey, artistKeys } from '../songs/sameSong';
import { askMusicBrainz } from '../songs/musicbrainz';

export interface Place {
    /** `shop` sells their music, `give` takes money for nothing, `home` is their own page. */
    kind: 'shop' | 'give' | 'home';
    /** Such as `Bandcamp`, or the address of a page of their own. */
    name: string;
    url: string;
}
export interface Artist {
    /** What MusicBrainz knows them by. */
    id: string;
    name: string;
    places: readonly Place[];
}

/** Names of the pages whose address says nothing to a person. */
const CALLED: ReadonlyArray<readonly [RegExp, string]> = [
    [/(^|\.)bandcamp\.com$/, 'Bandcamp'],
    [/(^|\.)patreon\.com$/, 'Patreon'],
    [/(^|\.)ko-fi\.com$/, 'Ko-fi'],
    [/(^|\.)(paypal\.(com|me))$/, 'PayPal'],
    [/(^|\.)(buymeacoffee\.com|coff\.ee)$/, 'Buy Me a Coffee'],
    [/(^|\.)github\.com$/, 'GitHub'],
    [/(^|\.)liberapay\.com$/, 'Liberapay'],
    [/(^|\.)tipeee\.com$/, 'Tipeee'],
];
/** An address as a place, or null when it is none that can be opened. */
export function placeOf(kind: Place['kind'], address: string): Place | null {
    const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
    if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || url.username || url.password) return null;
    return { kind, name: CALLED.find(([host]) => host.test(url.hostname))?.[1] ?? url.hostname.replace(/^www\./, ''), url: url.href };
}

interface Relation { type: string; ended?: boolean; url?: { resource: string } }
const KINDS: Readonly<Record<string, Place['kind']>> = {
    bandcamp: 'shop',
    'purchase for download': 'shop',
    'purchase for mail-order': 'shop',
    patronage: 'give',
    'official homepage': 'home',
};
const ORDER: ReadonlyArray<Place['kind']> = ['shop', 'give', 'home'];
const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** The pages of an artist, the one where a song can be bought first. Of the shops only Bandcamp and those on their own site: the others are record shops, which keep a part. */
export function placesIn(relations: readonly Relation[]): Place[] {
    const all = relations.flatMap(({ type, ended, url }) => (KINDS[type] && !ended && url ? placeOf(KINDS[type], url.resource) ?? [] : []));
    const homes = all.filter(({ kind }) => kind === 'home').map(({ url }) => hostOf(url));
    const places = new Map<string, Place>();
    for (const place of all.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || Number(b.name === 'Bandcamp') - Number(a.name === 'Bandcamp'))) {
        const host = hostOf(place.url);
        const theirs = place.kind !== 'shop' || place.name === 'Bandcamp' || homes.some((home) => host === home || host.endsWith(`.${home}`));
        if (theirs && !places.has(place.url)) places.set(place.url, place);
    }
    return [...places.values()];
}

const GUESTS = /\s*[([]?\b(feat|ft|featuring)\b.*$/i;
/** Who made a song, without the guests on it. */
export const withoutGuests = (artist: string): string => artist.replace(/ - Topic$/, '').replace(GUESTS, '').trim() || artist;
/** Artists as they are compared: in any order, however the name is written. */
export const artistKey = (artist: string): string => artistKeys(withoutGuests(artist)).sort().join(' & ');

/** `name` is as it stands on the record: `Ryuichi Sakamoto`, where the artist is 坂本龍一. */
interface Credit { name: string; joinphrase?: string; artist: { id: string } }
interface Recording { title: string; 'artist-credit'?: Credit[] }

/** The artists all the matching songs are by, or none when it could be somebody else. */
export function meantBy(artist: string, titles: readonly string[], recordings: readonly Recording[]): Array<{ id: string; name: string }> {
    const wanted = new Set(titles.map(titleKey));
    /** For each who it may be, the songs that say so. */
    const may = new Map<string, { artists: Array<{ id: string; name: string }>; songs: Set<string> }>();
    for (const { title, 'artist-credit': credit = [] } of recordings) {
        const song = titleKey(title);
        const guests = credit.findIndex(({ joinphrase = '' }) => GUESTS.test(joinphrase));
        const by = guests < 0 ? credit : credit.slice(0, guests + 1);
        if (!wanted.has(song) || artistKeys(by.map(({ name }) => name).join(', ')).sort().join(' & ') !== artistKey(artist)) continue;
        const artists = by.map(({ name, artist: { id } }) => ({ id, name }));
        const key = artists.map(({ id }) => id).sort().join(' ');
        const had = may.get(key);
        if (had) had.songs.add(song);
        else may.set(key, { artists, songs: new Set([song]) });
    }
    const [first, second] = [...may.values()].sort((a, b) => b.songs.size - a.songs.size);
    // One song of a common name may be anybody's: it takes two that nobody else of that name has.
    return first && (!second || (first.songs.size > 1 && second.songs.size === 1)) ? first.artists : [];
}

/** So many of the songs are asked for at once. */
const TITLES = 8;
/** Letters and figures: everything else means something in a question. */
const wordsIn = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu)?.join(' ') ?? '';

async function ask(artist: string, titles: readonly string[]): Promise<Artist[]> {
    const names = wordsIn(withoutGuests(artist));
    const songs = titles.map((title) => wordsIn(title.replace(/[([].*$/, '') || title)).filter(Boolean).slice(0, TITLES);
    if (!names || !songs.length) return [];
    const query = `artist:(${names.toLowerCase()}) AND recording:(${songs.map((song) => `"${song}"`).join(' OR ')})`;
    const { recordings = [] } = await askMusicBrainz<{ recordings?: Recording[] }>(`recording?${new URLSearchParams({ query, fmt: 'json', limit: '100' })}`);
    const found: Artist[] = [];
    for (const { id, name } of meantBy(artist, titles, recordings)) {
        const { relations = [] } = await askMusicBrainz<{ relations?: Relation[] }>(`artist/${id}?inc=url-rels&fmt=json`);
        found.push({ id, name, places: placesIn(relations) });
    }
    return found;
}

interface Known {
    artists: readonly Artist[];
    /** When it was asked. */
    at: number;
}
/** What is kept of artists. No name of one begins with the mark that the other things there do (`paying.ts`). */
export const kept = createStore('openjammer-artists', 'kept');
/** After so long it is asked again, in milliseconds: people move, and MusicBrainz learns. Sooner where nothing was found. */
const DAY = 24 * 3600_000;
const FRESH = { found: 60 * DAY, none: 7 * DAY };
const asked = new Map<string, Promise<readonly Artist[]>>();

/**
 * The artists a name stands for, each with their own places; several for a song
 * made together, none when it is not sure who it is. `titles`: songs of theirs
 * that were heard, or that somebody wants, as proof. Rejects when it cannot be
 * asked now and was never answered.
 */
export async function placesOf(artist: string, titles: readonly string[]): Promise<readonly Artist[]> {
    const key = artistKey(artist);
    if (!key) return [];
    const known = await get<Known>(key, kept).catch(() => undefined);
    if (known && Date.now() - known.at < (known.artists.length ? FRESH.found : FRESH.none)) return known.artists;
    const running = asked.get(key);
    if (running) return running;
    const asking = ask(artist, titles).then((artists) => {
        void set(key, { artists, at: Date.now() } satisfies Known, kept).catch((error: unknown) => console.error('[artists] not kept:', error));
        return artists;
    }, (error: unknown) => {
        if (known) return known.artists;
        throw error;
    }).finally(() => asked.delete(key));
    asked.set(key, asking);
    return asking;
}
