/** Who was heard most, and how an amount would be shared among them. */

import { artistKey, withoutGuests, type Artist } from './places';
import type { Heard } from './plays';

export interface Ranked {
    key: string;
    name: string;
    /** Seconds here, times in a list from elsewhere. */
    much: number;
    /** Their songs, the one heard most first. */
    titles: readonly string[];
}

/** What programs write where they do not know who made a song. */
const NOBODY = /^(various artists?|various|va|unknown( artist)?|unbekannt(er interpret)?|<unknown>)$/i;

/** The artists of what was heard, the one heard most first. A song that several made counts for each of them in equal parts, once `known` says who they are. */
export function ranked(heard: readonly Heard[], known: Readonly<Record<string, readonly Pick<Artist, 'name'>[]>> = {}): Ranked[] {
    const artists = new Map<string, { name: string; much: number; songs: Map<string, number> }>();
    for (const { artist, title, much } of heard) {
        const name = withoutGuests(artist);
        if (NOBODY.test(name)) continue;
        const all = known[artistKey(name)];
        const names = all && all.length > 1 ? all.map((one) => one.name) : [name];
        for (const one of names) {
            const key = artistKey(one);
            if (!key) continue;
            const had = artists.get(key) ?? { name: one, much: 0, songs: new Map<string, number>() };
            had.much += much / names.length;
            had.songs.set(title, (had.songs.get(title) ?? 0) + much);
            artists.set(key, had);
        }
    }
    return [...artists].map(([key, { songs, ...one }]) => ({ key, ...one, titles: [...songs].sort(([, a], [, b]) => b - a).map(([title]) => title) }))
        .sort((a, b) => b.much - a.much);
}

/** An amount is shared among no more than this: below a tenth of it, the fees of paying eat a gift. */
const TENTH = 10;

/** An amount shared by how much each was heard, in round sums that make the whole of it. Those heard too little for a tenth get none. */
export function shared(amount: number, among: readonly Pick<Ranked, 'key' | 'much'>[]): ReadonlyMap<string, number> {
    if (!(amount > 0) || !Number.isFinite(amount)) return new Map();
    let some = [...among].filter(({ much }) => much > 0).sort((a, b) => b.much - a.much);
    const sum = () => some.reduce((all, { much }) => all + much, 0);
    while (some.length > 1 && some.at(-1)!.much / sum() < 1 / TENTH) some = some.slice(0, -1);
    if (!some.length) return new Map();
    /** Half a franc of twenty, fifty yen of two thousand. */
    const step = 10 ** Math.floor(Math.log10(amount)) / 20;
    const steps = Math.floor(amount / step + 1e-9);
    const all = sum();
    const parts = some.map(({ key, much }) => ({ key, exact: (much / all) * steps, steps: Math.floor((much / all) * steps) }));
    let left = steps - parts.reduce((had, one) => had + one.steps, 0);
    for (const part of [...parts].sort((a, b) => b.exact - b.steps - (a.exact - a.steps))) if (left-- > 0) part.steps++;
    // What is no round sum goes to the one heard most.
    const rest = amount - steps * step;
    return new Map(parts.map(({ key, steps: n }, i) => [key, Math.round((n * step + (i ? 0 : rest)) * 100) / 100]));
}
