/**
 * What the arrangement says on the core, and how its ids are written as the
 * core's names. Pure and small, so the always-loaded arrangement can import
 * it without pulling in the core's session (`coreSong.ts` holds the rest).
 */

/** What the arrangement offers off the core and the song does not hold yet, in words for the player. */
export const CORE_SONG_LACKS = {
    record: 'Recording is not on the core yet: draw the notes in with the piano roll for now.',
    punch: 'Punch in and out is not on the core yet.',
    click: 'The click is not on the core yet: add an audio.click on the canvas, it follows the transport.',
    'count-in': 'Count-in is not on the core yet.',
    mixer: 'The mixer is not on the core yet: each track has its own audio.out on the canvas, with its volume.',
    automation: 'Automation is not on the core yet.',
    audio: 'Audio clips are not on the core yet: the song holds MIDI clips only.',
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

/**
 * The names of a song's nodes that {@link songId} would not write back as
 * they are, by the ids they read as. Two names never share an id: where a
 * name reads as an id another node has (`bass_1` beside `bass_5f1`), it
 * takes that id with `~2`, `~3` and so on. A name keeps the id `keep` gives
 * it for as long as it is there, so that an id the page holds stays that
 * node's when the node it once stood beside is gone.
 */
export function songNames(names: Iterable<string>, keep?: SongNames): Map<string, string> {
    const all = [...names];
    const there = new Set(all);
    const kept = new Map<string, string>();
    for (const [id, name] of keep ?? []) if (there.has(name)) kept.set(id, name);
    const held = new Set(kept.values());
    // The names songId writes read as their ids, whatever else is there.
    const taken = new Set([...kept.keys(), ...all.map(arrangementId).filter((id, index) => encode(id) === all[index])]);
    for (const name of all) {
        if (held.has(name)) continue;
        const read = arrangementId(name);
        if (encode(read) === name) continue;
        let id = read;
        for (let n = 2; taken.has(id); n++) id = `${read}~${n}`;
        taken.add(id);
        kept.set(id, name);
    }
    return kept;
}

/** The arrangement id of each name {@link songNames} keeps, by name: the other way round. */
export function songIds(names: SongNames): Map<string, string> {
    return new Map([...names].map(([id, name]) => [name, id]));
}

/** The names followed now (see {@link setSongNames}). */
export function followedNames(): SongNames {
    return new Map(following);
}

/** Follow the names of another song: {@link songId} keeps them from now on. */
export function setSongNames(names: SongNames): void {
    following.clear();
    for (const [id, name] of names) following.set(id, name);
}
