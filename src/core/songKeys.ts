/**
 * The key of a song: `Am` in minor, `Db` in major, as the engine writes it
 * (`core/oj-player/src/tonic.rs`). Files say theirs in many ways, and a DJ looks for
 * one by its place on the wheel of fifths too (`8A`): both are read here.
 */

/** The keys on the wheel, from `1A` and `1B` on: neighbours are a fifth apart. */
const MINORS = ['G#m', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m'];
const MAJORS = ['B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E'];

const STEPS: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const stepOf = (note: string) => (STEPS[note[0]!]! + (note.includes('#') ? 1 : note.includes('b') ? 11 : 0)) % 12;
const named = (keys: readonly string[], note: string) => keys.find((key) => stepOf(key) === stepOf(note))!;

/** The key some words say: `Am`, `A minor`, `Abmaj`, `8A`, or `1m` as others count the wheel. Undefined when they say none. */
export function readKey(words: string): string | undefined {
    const text = words.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
    const [, place, side] = /^0?(\d{1,2})\s?([ABdm])$/i.exec(text) ?? [];
    if (place && side) {
        const at = Number(place);
        if (at < 1 || at > 12) return undefined;
        const minor = /[am]/i.test(side);
        // The other way to count begins at C and A minor, which are the eighth here.
        return (minor ? MINORS : MAJORS)[/[dm]/i.test(side) ? (at + 6) % 12 : at - 1];
    }
    const [, note, sign = '', mode = ''] = /^([A-G])\s?(#|b|sharp|flat)?\s?(m|min|minor|maj|major)?$/i.exec(text) ?? [];
    if (!note) return undefined;
    const minor = /^(m|min|minor)$/.test(mode) || /^min/i.test(mode);
    return named(minor ? MINORS : MAJORS, note.toUpperCase() + (/^(#|sharp)$/i.test(sign) ? '#' : sign ? 'b' : ''));
}

/** The key a word of a search asks for: `Am` and `F#m` as they are written, `8A` and `8b`. A lone letter or `am` is a word like any other. */
export const keyAsked = (word: string): string | undefined => (/^([A-G][#b♯♭]?m|[A-G][#b♯♭]|\d{1,2}[abAB])$/.test(word) ? readKey(word) : undefined);
