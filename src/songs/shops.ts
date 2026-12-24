/** Where a song can be bought as a file that is one's own from then on: the shop where most of it goes to the artist first. */

import type { ListedSong } from './listed';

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

/** A song at each shop, in its own search. */
export const shopsOf = ({ artist, title }: Pick<ListedSong, 'artist' | 'title'>): Array<{ name: string; url: string }> => {
    const words = encodeURIComponent(`${artist} ${title}`.replace(/[([](official|lyrics?|audio|video|remaster)[^)\]]*[)\]]/gi, '').replace(/[/\\]/g, ' ').replace(/\s+/g, ' ').trim());
    return SHOPS.map(({ name, find }) => ({ name, url: find(words) }));
};
