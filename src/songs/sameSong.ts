/**
 * Whether a song in a list is one the person has: by what it is called and who
 * made it, however either writes that. A remix is another song than the one it
 * was made of; a remaster, a radio edit or an extended mix is the same.
 */

import { plain as compared, tidy, type ListedSong } from './listed';

const plain = (words: string) => compared(words.replace(/['’`´]/g, '').replace(/&/g, ' and '));

/** A better copy of a song is the same song, whatever else is said with it: `Live; 2012 Remaster` is `Live`. */
const REMASTER = /\b(?:(?:19|20)\d\d )?(?:digital(?:ly)? )?remaster(?:ed)?(?: version| edition)?(?: (?:19|20)\d\d)?\b/g;
/** Who else plays on it, to the end. */
const GUESTS = /\b(feat|ft|featuring|with|prod)\b.*$/;
/** Said beside a title, these make no other song. */
const SAYS_NOTHING = /\b(official|music video|lyrics?|visuali[sz]er|audio|video|hd|hq|4k|radio edit|radio mix|radio version|extended|original|album version|single version|explicit|clean|mono|stereo|deluxe|bonus track|free download|out now)\b/g;
/** And these another one. */
const ANOTHER = /\b(remix|rmx|rework|bootleg|mashup|vip|dub|live|acoustic|instrumental|karaoke|a ?cappella|cover|demo|sped up|slowed|unplugged|orchestral|version|edit|mix|part|pt|reprise)\b/;
/** That is said of an original, beside its title or after it. */
const ORIGINAL = /^(original|extended|radio|album|single|club)( original| extended| club)?( mix| edit| version)?$/;

/** What some words beside a title say of the song: null when they are no such words, empty when it is the same song. */
function saidBeside(words: string): string | null {
    const all = plain(words);
    const copy = all.replace(REMASTER, '').replace(GUESTS, '').trim();
    if (!copy || ORIGINAL.test(copy)) return '';
    const left = copy.replace(SAYS_NOTHING, '').replace(/ +/g, ' ').trim();
    if (ANOTHER.test(left)) return left;
    return copy === left && copy === all ? null : '';
}

/** A title as it is compared, with what makes it another song at its end. */
function keyOfTitle(title: string): string {
    const other: string[] = [];
    let bare = tidy(title).replace(/[([{]([^)\]}]*)[)\]}]?/g, (_, inside: string) => {
        other.push(saidBeside(inside) ?? plain(inside));
        return ' ';
    }).replace(/ +/g, ' ').trim();
    // `Teardrop - Remastered 2019`
    for (;;) {
        const [, before, after] = /^(.+?) [-–—] ([^-–—]+)$/.exec(bare) ?? [];
        const said = after === undefined ? null : saidBeside(after);
        if (said === null) break;
        other.push(said);
        bare = before!;
    }
    bare = bare.replace(/\s(feat|ft|featuring)\.?\s.*$/i, '');
    return plain(bare) ? [plain(bare), ...other.filter(Boolean).sort()].join(' / ') : plain(title);
}

/** Keys that were made: a library is asked again whenever something is learned of one of its songs. */
const keys = new Map<string, string>();
export function titleKey(title: string): string {
    let key = keys.get(title);
    if (key === undefined) {
        if (keys.size > 200_000) keys.clear();
        keys.set(title, key = keyOfTitle(title));
    }
    return key;
}

/** The names of who made it. */
export const artistKeys = (artist: string): string[] =>
    artist.replace(/ - Topic$/, '').split(/\s*[,;/&+]\s*|\s+(?:feat\.?|ft\.?|featuring|and|und|x|vs\.?|with)\s+/i).map((one) => plain(one).replace(/^the /, '')).filter(Boolean);

/** How far the lengths of one song may lie apart, in seconds. */
const APART = 4;
/** Shorter than this, in seconds, a sound that has only the name of a song is none. */
const SONG_MIN = 60;
/** What programs call a file when they know nothing of it. */
const NO_NAME = /^\d*[\s._-]*(track|titel|piste|traccia|pista|audio|unknown|untitled)?[\s._-]*\d*$/i;

/** What the person has, to be asked for songs. */
export class OwnSongs<Song extends { name: string; artist?: string; seconds?: number }> {
    private readonly titles = new Map<string, Song[]>();
    private readonly files = new Map<string, Song[]>();

    constructor(songs: readonly Song[], fileOf: (song: Song) => string | undefined) {
        const put = (into: Map<string, Song[]>, key: string, song: Song) => {
            const had = into.get(key);
            if (had) had.push(song);
            else into.set(key, [song]);
        };
        for (const song of songs) {
            put(this.titles, titleKey(song.name), song);
            const file = fileOf(song);
            if (file) put(this.files, file.toLowerCase(), song);
        }
    }

    /** The one a list means, or undefined when it is not here. */
    find({ title, artist, seconds, file }: ListedSong): Song | undefined {
        const names = artistKeys(artist);
        /** Whether both say who made it, and the same: undefined where one does not say. */
        const sameArtist = (song: Song) => {
            const own = artistKeys(song.artist ?? '');
            return names.length && own.length ? own.some((name) => names.includes(name)) || own.join(' ') === names.join(' ') : undefined;
        };
        const near = (song: Song) => (seconds && song.seconds ? Math.abs(seconds - song.seconds) <= APART : undefined);
        const called = this.titles.get(titleKey(title)) ?? [];
        return called.find(sameArtist)
            ?? called.find((song) => sameArtist(song) === undefined && (near(song) ?? (song.seconds ?? 0) >= SONG_MIN))
            // The file may have no words in it, or others than the list.
            ?? (file && !NO_NAME.test(file.replace(/\.\w+$/, '')) ? this.files.get(file.toLowerCase())?.find((song) => sameArtist(song) !== false && near(song) !== false) : undefined);
    }
}
