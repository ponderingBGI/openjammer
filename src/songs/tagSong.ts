/**
 * Writes into a song's file what has to stay with it: who made it, under which
 * licence, and the page it came from. They are the fields other programs read
 * too (`LICENSE` and `SOURCE` of Vorbis comments, `WCOP` and `WOAS` of ID3), so
 * the licence is there wherever the file goes: into a project, onto a stick, to
 * another computer. `core/soundFiles.ts` reads them.
 *
 * The sound is not touched. A file this does not know how to write in is given
 * back as it was.
 */

import type { Bytes, SoundDetails } from '../core/soundFiles';

interface Words extends Required<Pick<SoundDetails, 'title' | 'artist'>>, Pick<SoundDetails, 'licence' | 'from'> {
    album?: string;
    /** Which song of the album it is. */
    track?: string;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

function joined(...parts: readonly Uint8Array[]): Bytes {
    const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
    let at = 0;
    for (const part of parts) {
        all.set(part, at);
        at += part.length;
    }
    return all;
}
const number = (value: number, little: boolean) => {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, little);
    return bytes;
};
/** A length in four bytes of seven bits, as ID3 writes it. */
const synchsafe = (length: number) => Uint8Array.of(length >>> 21 & 127, length >>> 14 & 127, length >>> 7 & 127, length & 127);

// ---- FLAC -----------------------------------------------------------------------------

const COMMENTS = 4;

/** The comments of a FLAC with the words among them. What it says of its title and artist itself stays. */
function comments(old: Uint8Array | null, { title, artist, album, track, licence, from }: Words): Uint8Array {
    const view = old && new DataView(old.buffer, old.byteOffset, old.byteLength);
    const maker = view ? old!.subarray(4, 4 + view.getUint32(0, true)) : utf8('OpenJammer');
    const kept: Uint8Array[] = [];
    if (view) {
        let at = 4 + maker.length + 4;
        for (let left = view.getUint32(at - 4, true); left > 0; left--) {
            const size = view.getUint32(at, true);
            kept.push(old!.subarray(at + 4, at + 4 + size));
            at += 4 + size;
        }
    }
    const fieldOf = (line: Uint8Array) => new TextDecoder().decode(line.subarray(0, 32)).split('=')[0]!.toUpperCase();
    const lines = kept.filter((line) => !['LICENSE', 'SOURCE'].includes(fieldOf(line)));
    const there = new Set(lines.map(fieldOf));
    for (const [field, words] of [['TITLE', title], ['ARTIST', artist], ['ALBUM', album], ['TRACKNUMBER', track], ['LICENSE', licence], ['SOURCE', from]] as const) {
        if (words && !there.has(field)) lines.push(utf8(`${field}=${words}`));
    }
    return joined(number(maker.length, true), maker, number(lines.length, true), ...lines.flatMap((line) => [number(line.length, true), line]));
}

function flac(bytes: Bytes, words: Words): Bytes {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const blocks: Array<{ kind: number; body: Uint8Array }> = [];
    let at = 4;
    for (let last = false; !last;) {
        const head = view.getUint32(at);
        last = head >>> 31 === 1;
        blocks.push({ kind: head >>> 24 & 127, body: bytes.subarray(at + 4, at + 4 + (head & 0xffffff)) });
        at += 4 + (head & 0xffffff);
    }
    const said = blocks.find(({ kind }) => kind === COMMENTS);
    const body = comments(said?.body ?? null, words);
    // The first block, with the shape of the sound, stays the first.
    if (said) said.body = body;
    else blocks.splice(1, 0, { kind: COMMENTS, body });
    return joined(bytes.subarray(0, 4), ...blocks.flatMap(({ kind, body: { length }, body }, n) =>
        [number((((n === blocks.length - 1 ? 128 : 0) | kind) << 24 | length) >>> 0, false), body]), bytes.subarray(at));
}

// ---- MP3 and WAV ------------------------------------------------------------------------

/** The frames of an ID3 tag of a version for the words that `had` does not say. */
function frames({ title, artist, album, track, licence, from }: Words, version: number, had: ReadonlySet<string>): Uint8Array {
    const texts = [['TIT2', title], ['TPE1', artist], ['TALB', album], ['TRCK', track]].filter(([id, words]) => words && !had.has(id!));
    const all: Array<[id: string, body: Uint8Array]> = [
        // Version 3 knows no UTF-8: UTF-16 with its mark.
        ...texts.map(([id, words]): [string, Uint8Array] => [id!, version === 4 ? joined(Uint8Array.of(3), utf8(words!)) : joined(Uint8Array.of(1, 0xff, 0xfe), new Uint8Array(Uint16Array.from(words!, (char) => char.charCodeAt(0)).buffer))]),
        ...[['WCOP', licence], ['WOAS', from]].flatMap(([id, words]): Array<[string, Uint8Array]> => (words ? [[id!, utf8(words)]] : [])),
    ];
    return joined(...all.flatMap(([id, body]) => [utf8(id), version === 4 ? synchsafe(body.length) : number(body.length, false), new Uint8Array(2), body]));
}
const id3 = (version: number, flags: number, body: Uint8Array) => joined(utf8('ID3'), Uint8Array.of(version, 0, flags), synchsafe(body.length), body);

function mp3(bytes: Bytes, words: Words): Bytes {
    if (ascii(bytes, 0, 3) !== 'ID3') return joined(id3(4, 0, frames(words, 4, new Set())), bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [version, flags] = [bytes[3]!, bytes[5]!];
    const size = [6, 7, 8, 9].reduce((sum, at) => sum * 128 + (bytes[at]! & 127), 0);
    const end = 10 + size;
    // Version 2, and a tag with more in its head or at its end, are written anew.
    if (![3, 4].includes(version) || flags & 0x50) return joined(id3(4, 0, frames(words, 4, new Set())), bytes.subarray(end + (flags & 0x10 ? 10 : 0)));
    const had = new Set<string>();
    const kept: Uint8Array[] = [];
    for (let at = 10; at + 10 < end && /^[A-Z0-9]{4}$/.test(ascii(bytes, at, 4));) {
        const id = ascii(bytes, at, 4);
        const length = version === 4 ? [4, 5, 6, 7].reduce((sum, i) => sum * 128 + (bytes[at + i]! & 127), 0) : view.getUint32(at + 4);
        if (at + 10 + length > end) break;
        if (id !== 'WCOP' && id !== 'WOAS') {
            had.add(id);
            kept.push(bytes.subarray(at, at + 10 + length));
        }
        at += 10 + length;
    }
    return joined(id3(version, flags, joined(...kept, frames(words, version, had))), bytes.subarray(end));
}

function wav(bytes: Bytes, words: Words): Bytes {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // One written as it was recorded may not say how long it is: nothing can come after its sound.
    if (view.getUint32(4, true) + 8 !== bytes.length) return bytes;
    const tag = id3(4, 0, frames(words, 4, new Set()));
    const all = joined(bytes, new Uint8Array(bytes.length & 1), utf8('id3 '), number(tag.length, true), tag, new Uint8Array(tag.length & 1));
    new DataView(all.buffer).setUint32(4, all.length - 8, true);
    return all;
}

/** The file of a song with who made it, its licence and where it came from in it. */
export function tagSong(bytes: Bytes, words: Words): Bytes {
    try {
        if (ascii(bytes, 0, 4) === 'fLaC') return flac(bytes, words);
        if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return wav(bytes, words);
        if (ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe6) === 0xe2)) return mp3(bytes, words);
    } catch (error) {
        // A length that points past the end: the file is broken there.
        if (!(error instanceof RangeError)) throw error;
    }
    return bytes;
}
