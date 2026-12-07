/**
 * What the arrangement says on the core, and how its ids are written as the
 * core's names. Pure and small, so the always-loaded arrangement can import
 * it without pulling in the core's session (`coreSong.ts` holds the rest).
 */

/**
 * What the arrangement offers off the core and the song does not hold yet, in
 * words for the player. Recording, punch, the click and count-in are on the
 * core: their texts are said only by an engine that lacks them.
 */
export const CORE_SONG_LACKS = {
    record: 'This engine does not record: update it, or draw the notes in with the piano roll.',
    punch: 'This engine does not punch in and out: update it.',
    click: 'This engine has no click here: add an audio.click on the canvas, it follows the transport.',
    'count-in': 'This engine does not count in: update it.',
    mixer: 'The mixer is not on the core yet: each track has its own audio.out on the canvas, with its volume.',
    automation: 'Automation is not on the core yet.',
    audio: 'Audio files cannot be put in the song on the core yet: record a track armed for audio instead.',
    export: 'Exporting the song as sound is not on the core yet: File, Export keeps the patch and its song.',
    instrument: 'Choose this track\'s instrument on the canvas: wire the notes of its timeline.track node to one.',
} as const;

/** The names a song of the engine gives its nodes that {@link songId} would not write for the ids they read as, by those ids. */
export type SongNames = ReadonlyMap<string, string>;

/** The names of the song the arrangement on the core follows now (see {@link setSongNames}). */
const following = new Map<string, string>();

function encode(id: string): string {
    let out = '';
    for (const c of id) {
        if (/[A-Za-z0-9.-]/.test(c)) out += c;
        else {
            const code = c.codePointAt(0)!;
            out += code < 0x100 ? `_${code.toString(16).padStart(2, '0')}` : `_u${code.toString(16).padStart(6, '0')}`;
        }
    }
    return out;
}

/**
 * An arrangement id as a name the core takes (`[A-Za-z0-9_.-]`): letters,
 * digits, `.` and `-` stay; anything else, `_` included, is `_` and its code
 * in two hex digits (`_3a` for `:`, `_5f` for `_`), or `_u` and six hex
 * digits past one byte, so the id comes back exactly with {@link arrangementId}.
 * A node the engine's song names otherwise (`bass_1`, written by hand) keeps
 * its name: `names` holds those, by default the song followed now.
 */
export function songId(id: string, names: SongNames = following): string {
    return names.get(id) ?? encode(id);
}

/** The arrangement id a {@link songId} stands for. A name that is not one reads as itself, but for the escapes it holds. */
export function arrangementId(name: string): string {
    return name.replace(/_u([0-9a-f]{6})|_([0-9a-f]{2})/g, (match, wide: string | undefined, byte: string | undefined) => {
        const code = parseInt(wide ?? byte!, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
}

/** The names of a song's nodes that {@link songId} would not write back as they are, by the ids they read as. */
export function songNames(names: Iterable<string>): Map<string, string> {
    const kept = new Map<string, string>();
    for (const name of names) {
        const id = arrangementId(name);
        if (encode(id) !== name) kept.set(id, name);
    }
    return kept;
}

/** Follow the names of another song: {@link songId} keeps them from now on. */
export function setSongNames(names: SongNames): void {
    following.clear();
    for (const [id, name] of names) following.set(id, name);
}
