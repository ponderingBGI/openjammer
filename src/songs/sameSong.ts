/**
 * Whether a song in a list is one the person has: by what it is called and who
 * made it, however either writes that. A remix is another song than the one it
 * was made of; a remaster, a radio edit or an extended mix is the same.
 */

import { plain as compared, type ListedSong } from './listed';

const plain = (words: string) => compared(words.replace(/['’`´]/g, '').replace(/&/g, ' and '));

/** Said beside a title, these make no other song. */
const SAYS_NOTHING = /\b(official|lyrics?|visuali[sz]er|audio|video|hd|hq|4k|remaster(ed)?|radio edit|radio mix|radio version|extended|original|album version|single version|explicit|clean|mono|stereo|deluxe|bonus track|feat|ft|featuring|with|prod|free download|out now)\b/;
/** And these another one. */
const ANOTHER = /\b(remix|rmx|rework|bootleg|mashup|vip|dub|live|acoustic|instrumental|karaoke|a ?cappella|cover|demo|sped up|slowed|unplugged|orchestral|version|edit|mix)\b/;
/** That is said of an original, beside its title or after it. */
const ORIGINAL = /^(original|extended|radio|album|single|club)( original| extended| club)?( mix| edit| version)?$/;

/** A title as it is compared, with what makes it another song at its end. */
export function titleKey(title: string): string {
    const beside: string[] = [];
    let bare = title.replace(/[([{]([^)\]}]*)[)\]}]?/g, (_, inside: string) => {
        beside.push(inside);
        return ' ';
    });
    // `Teardrop - Remastered 2019`
    for (let cut = /^(.+?)\s+[-–—]\s+([^-–—]+)$/.exec(bare); cut; cut = /^(.+?)\s+[-–—]\s+([^-–—]+)$/.exec(bare)) {
        if (!SAYS_NOTHING.test(plain(cut[2]!)) && !ANOTHER.test(plain(cut[2]!))) break;
        beside.push(cut[2]!);
        bare = cut[1]!;
    }
    const other = beside.map(plain).filter((words) => words && !ORIGINAL.test(words) && ((ANOTHER.test(words) && !/remaster/.test(words)) || !SAYS_NOTHING.test(words)));
    bare = bare.replace(/\s(feat|ft|featuring)\.?\s.*$/i, '');
    return plain(bare) ? [plain(bare), ...other.sort()].join(' / ') : plain(title);
}

/** The names of who made it. */
export const artistKeys = (artist: string): string[] =>
    artist.replace(/ - Topic$/, '').split(/\s*[,;/&+]\s*|\s+(?:feat\.?|ft\.?|featuring|and|und|x|vs\.?|with)\s+/i).map((one) => plain(one).replace(/^the /, '')).filter(Boolean);

/** How far the lengths of one song may lie apart where nobody says who made it, in seconds. */
const APART = 4;

/** What the person has, to be asked for songs. */
export class OwnSongs<Song extends { name: string; artist?: string; seconds?: number }> {
    private readonly titles = new Map<string, Song[]>();
    private readonly files = new Map<string, Song>();

    constructor(songs: readonly Song[], fileOf: (song: Song) => string | undefined) {
        for (const song of songs) {
            const key = titleKey(song.name);
            const had = this.titles.get(key);
            if (had) had.push(song);
            else this.titles.set(key, [song]);
            const file = fileOf(song);
            if (file) this.files.set(file.toLowerCase(), song);
        }
    }

    /** The one a list means, or undefined when it is not here. */
    find({ title, artist, seconds, file }: ListedSong): Song | undefined {
        const same = file && this.files.get(file.toLowerCase());
        if (same) return same;
        const names = artistKeys(artist);
        return this.titles.get(titleKey(title))?.find((song) => {
            const own = artistKeys(song.artist ?? '');
            if (names.length && own.length) return own.some((name) => names.includes(name)) || own.join(' ') === names.join(' ');
            return !seconds || !song.seconds || Math.abs(seconds - song.seconds) <= APART;
        });
    }
}
