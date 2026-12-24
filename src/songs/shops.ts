/** Where a song can be bought as a file that is one's own from then on: the shop where most of it goes to the artist first. */

import { artistKey, placesOf } from '../artists/places';
import { tidy, type ListedSong } from './listed';

export interface ShopLink {
    name: string;
    url: string;
    /** The artist's own, not a search. */
    own?: true;
}
interface Shop {
    name: string;
    /** Its own search for some words. */
    find: (words: string) => string;
}

const SHOPS: readonly Shop[] = [
    { name: 'Bandcamp', find: (words) => `https://bandcamp.com/search?q=${words}&item_type=t` },
    { name: 'Qobuz', find: (words) => `https://www.qobuz.com/us-en/search/tracks/${words}` },
    { name: 'Beatport', find: (words) => `https://www.beatport.com/search/tracks?q=${words}` },
];

/** The shops artists have themselves, as far as they were asked for since the app began. */
const own = new Map<string, ShopLink>();

/** Look for the shop of who made a song. Answers whether it is known by now; where nobody knows it, or cannot say it now, the searches stay. */
export async function findOwnShop({ artist, title }: Pick<ListedSong, 'artist' | 'title'>): Promise<boolean> {
    const key = artistKey(artist);
    if (own.has(key)) return true;
    const artists = await placesOf(artist, [title]).catch(() => []);
    // The first of a song made together: it is sold there as well as at the others'.
    const shop = artists.flatMap(({ places }) => places).find(({ kind }) => kind === 'shop');
    if (!shop) return false;
    own.set(key, { name: shop.name, url: shop.url, own: true });
    return true;
}

/** Where to look for a song: the artist's own shop where it is known, then each shop in its own search. */
export function shopsOf({ artist, title }: Pick<ListedSong, 'artist' | 'title'>): ShopLink[] {
    const words = encodeURIComponent(tidy(`${artist} ${title}`.replace(/[([](official|lyrics?|audio|video|remaster)[^)\]]*[)\]]/gi, '').replace(/[/\\]/g, ' ')));
    const theirs = own.get(artistKey(artist));
    const searches: ShopLink[] = SHOPS.map(({ name, find }) => ({ name, url: find(words) }));
    // Their own stands where the search at Bandcamp was, which would only lead to them.
    return theirs ? [theirs, ...searches.slice(1)] : searches;
}
