/**
 * What a sound file says of itself: its length, its tempo, its key, its title, who made
 * it and under which licence. Read from the few parts of the file that say it (`ID3v2`, Vorbis
 * comments, MP4 atoms, the chunks of a WAV or AIFF), never the whole file, so
 * that a folder of thousands of songs can be read through. And whether the
 * core plays it as it is (`core/oj-sound`).
 */

import { pagePlays } from './pageMedia';
import { readKey } from './songKeys';

export interface SoundDetails {
    seconds?: number;
    bpm?: number;
    /** Such as `Am` or `Db` (`songKeys.ts`). */
    key?: string;
    title?: string;
    artist?: string;
    /** The address of its licence, and the page it came from. */
    licence?: string;
    from?: string;
}

/** Bytes that are the page's own. */
export type Bytes = Uint8Array<ArrayBuffer>;
/** The bytes of a file from one place up to another, or to its end. */
export type ReadPart = (from: number, to: number) => Promise<Bytes>;

/** How much is read at once: most files say it all in this. */
const PART = 32 * 1024;

/** A file read where it is looked at. */
class Parts {
    private from = 0;
    private held: Bytes = new Uint8Array();
    private readonly read: ReadPart;
    readonly size: number;
    constructor(read: ReadPart, size: number) {
        this.read = read;
        this.size = size;
    }

    /** So many bytes from a place, fewer at the end of the file. */
    async at(from: number, length: number): Promise<DataView> {
        const to = Math.min(this.size, from + length);
        if (from < this.from || to > this.from + this.held.length) {
            this.held = from < to ? await this.read(from, Math.min(this.size, from + Math.max(length, PART))) : new Uint8Array();
            this.from = from;
        }
        const start = this.held.byteOffset + from - this.from;
        return new DataView(this.held.buffer, start, Math.max(0, Math.min(to - from, this.held.length - (from - this.from))));
    }
}

/** Longer than this no text of a file is read: it is a picture. */
const TEXT_MAX = 64 * 1024;

const bytesOf = (view: DataView) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
const text = (view: DataView, encoding = 'utf-8') => new TextDecoder(encoding).decode(view).replace(/\0[\s\S]*$/, '').trim();
const word = (view: DataView, at: number) => (at + 4 <= view.byteLength ? String.fromCharCode(...bytesOf(view).subarray(at, at + 4)) : '');
/** Four bytes of seven bits. */
const synchsafe = (view: DataView, at: number) => [0, 1, 2, 3].reduce((sum, i) => sum * 128 + (view.getUint8(at + i) & 127), 0);

const FIELDS: Readonly<Record<string, Exclude<keyof SoundDetails, 'seconds'>>> = {
    TIT2: 'title', TT2: 'title', TITLE: 'title', INAM: 'title', NAME: 'title', '©nam': 'title',
    TPE1: 'artist', TP1: 'artist', ARTIST: 'artist', IART: 'artist', AUTH: 'artist', '©ART': 'artist',
    TBPM: 'bpm', TBP: 'bpm', BPM: 'bpm', TEMPO: 'bpm', tmpo: 'bpm',
    TKEY: 'key', TKE: 'key', INITIALKEY: 'key', KEY: 'key',
    WCOP: 'licence', WCP: 'licence', LICENSE: 'licence',
    WOAS: 'from', WAS: 'from', SOURCE: 'from',
};

/** Take what a field of a file says, unless it was said before. */
function say(into: SoundDetails, field: string, words: string | number): void {
    const what = FIELDS[field];
    if (!what || !words || into[what] !== undefined) return;
    if (what === 'key') {
        into.key = readKey(String(words));
        return;
    }
    if (what !== 'bpm') {
        // `LICENSE` and `SOURCE` are used for much else: only an address says which it is.
        if ((what !== 'licence' && what !== 'from') || /^https?:\/\/\S+$/.test(String(words))) into[what] = String(words);
        return;
    }
    const bpm = Number.parseFloat(String(words).replace(',', '.'));
    if (bpm >= 20 && bpm <= 400) into.bpm = Math.round(bpm * 10) / 10;
}

/** The text of an ID3 frame: a byte says how it is written. */
function id3Text(view: DataView): string {
    const encoding = view.byteLength ? view.getUint8(0) : 0;
    const body = new DataView(view.buffer, view.byteOffset + 1, Math.max(0, view.byteLength - 1));
    if (encoding === 1) return text(body, body.byteLength > 1 && body.getUint16(0) === 0xfeff ? 'utf-16be' : 'utf-16le');
    return text(body, ['windows-1252', '', 'utf-16be', 'utf-8'][encoding] || 'windows-1252');
}

/** Read an ID3v2 tag that begins at a place. Answers where it ends, or that place when there is none. */
async function id3(file: Parts, from: number, into: SoundDetails): Promise<number> {
    const head = await file.at(from, 10);
    if (head.byteLength < 10 || !word(head, 0).startsWith('ID3')) return from;
    const version = head.getUint8(3);
    const end = from + 10 + synchsafe(head, 6);
    let at = from + 10;
    if (head.getUint8(5) & 0x40) {
        const more = await file.at(at, 4);
        at += version === 4 ? synchsafe(more, 0) : more.getUint32(0) + 4;
    }
    const short = version === 2;
    while (at + (short ? 6 : 10) < end) {
        const frame = await file.at(at, 10);
        const id = word(frame, 0).slice(0, short ? 3 : 4);
        if (frame.byteLength < 10 || !/^[A-Z0-9]+$/.test(id)) break;
        const size = short ? frame.getUint32(2) & 0xffffff : version === 4 ? synchsafe(frame, 4) : frame.getUint32(4);
        at += short ? 6 : 10;
        if (FIELDS[id] && size < TEXT_MAX) {
            const said = await file.at(at, size);
            // An address is written as it is.
            say(into, id, id.startsWith('W') ? text(said, 'windows-1252') : id3Text(said));
        }
        at += size;
    }
    return end;
}

/** Vorbis comments: `TITLE=...`, each with its length before it. */
function vorbis(view: DataView, from: number, into: SoundDetails): void {
    const { byteLength: end } = view;
    if (from + 4 > end) return;
    let at = from + 4 + view.getUint32(from, true);
    if (at + 4 > end) return;
    let left = view.getUint32(at, true);
    at += 4;
    while (left-- > 0 && at + 4 <= end) {
        const size = view.getUint32(at, true);
        at += 4;
        if (at + size > end) return;
        if (size < TEXT_MAX) {
            const [, field, words] = /^([^=]+)=([\s\S]*)$/.exec(text(new DataView(view.buffer, view.byteOffset + at, size))) ?? [];
            if (field) say(into, field.toUpperCase(), words!);
        }
        at += size;
    }
}

/** A WAV (`RIFF`) or an AIFF (`FORM`): chunks, each with its name and its length. */
async function chunks(file: Parts, into: SoundDetails): Promise<void> {
    const little = word(await file.at(0, 4), 0) !== 'FORM';
    let perSecond = 0;
    let at = 12;
    while (at + 8 <= file.size) {
        const head = await file.at(at, 8);
        const id = word(head, 0);
        const size = head.getUint32(4, little);
        const body = at + 8;
        const read = () => file.at(body, Math.min(size, TEXT_MAX));
        if (id === 'fmt ') perSecond = (await read()).getUint32(8, true);
        // One written as it was recorded may say no length: it goes to the end.
        else if (id === 'data' && perSecond) into.seconds = Math.min(size, file.size - body) / perSecond;
        else if (id === 'COMM') {
            const comm = await read();
            // The rate is a number of 80 bits: its power of two, then its digits.
            const rate = comm.getUint32(10) * 2 ** ((comm.getUint16(8) & 0x7fff) - 16383 - 31);
            if (rate > 0) into.seconds = comm.getUint32(2) / rate;
        } else if (id === 'LIST') {
            const list = await read();
            for (let i = 4; i + 8 <= list.byteLength;) {
                const length = list.getUint32(i + 4, true);
                if (i + 8 + length <= list.byteLength) say(into, word(list, i), text(new DataView(list.buffer, list.byteOffset + i + 8, length), 'windows-1252'));
                i += 8 + length + (length & 1);
            }
        } else if (id === 'acid' && size >= 24) {
            const acid = await read();
            // A hit has a tempo there too, which says nothing.
            if (!(acid.getUint32(0, true) & 1)) say(into, 'TEMPO', acid.getFloat32(20, true));
        } else if (id === 'NAME' || id === 'AUTH') say(into, id, text(await read(), 'windows-1252'));
        else if (id === 'ID3 ' || id === 'id3 ') await id3(file, body, into);
        at = body + size + (size & 1);
    }
}

async function flac(file: Parts, from: number, into: SoundDetails): Promise<void> {
    let at = from + 4;
    for (let last = false; !last && at + 4 <= file.size;) {
        const head = await file.at(at, 4);
        const kind = head.getUint8(0) & 127;
        const size = head.getUint32(0) & 0xffffff;
        last = head.getUint8(0) > 127;
        at += 4;
        if (kind === 0) {
            const info = await file.at(at, 18);
            const rate = info.getUint32(10) >>> 12;
            if (rate) into.seconds = ((info.getUint8(13) & 15) * 2 ** 32 + info.getUint32(14)) / rate;
        } else if (kind === 4) vorbis(await file.at(at, size), 0, into);
        at += size;
    }
}

/** An Ogg file: its second packet has the words, its last page how long it is. */
async function ogg(file: Parts, into: SoundDetails): Promise<void> {
    const head = await file.at(0, 2 * TEXT_MAX);
    const packets: number[][] = [[]];
    for (let at = 0; packets.length < 3 && word(head, at) === 'OggS' && at + 27 <= head.byteLength;) {
        const count = head.getUint8(at + 26);
        let body = at + 27 + count;
        if (body > head.byteLength) break;
        for (let i = 0; i < count; i++) {
            const size = head.getUint8(at + 27 + i);
            packets.at(-1)!.push(...bytesOf(head).subarray(body, body + size));
            body += size;
            if (size < 255) packets.push([]);
        }
        at = body;
    }
    const [first, second] = packets.map((packet) => new DataView(Uint8Array.from(packet).buffer));
    const opus = word(first!, 0) === 'Opus';
    if (second) vorbis(second, opus ? 8 : 7, into);
    const rate = opus ? 48_000 : first!.byteLength >= 16 ? first!.getUint32(12, true) : 0;
    const tail = await file.at(Math.max(0, file.size - TEXT_MAX), TEXT_MAX);
    for (let at = tail.byteLength - 27; rate && at >= 0; at--) {
        if (word(tail, at) !== 'OggS') continue;
        into.seconds = Number(tail.getBigUint64(at + 6, true)) / rate;
        return;
    }
}

/** The atoms of an MP4 between two places, and those inside the ones that lead to what is said of the song. */
async function atoms(file: Parts, from: number, to: number, into: SoundDetails): Promise<void> {
    for (let at = from; at + 8 <= to;) {
        const head = await file.at(at, 16);
        if (head.byteLength < 8) return;
        // The © of a name is one byte.
        const id = String.fromCharCode(...bytesOf(head).subarray(4, 8));
        const long = head.getUint32(0) === 1 && head.byteLength === 16;
        const size = long ? Number(head.getBigUint64(8)) : head.getUint32(0) || to - at;
        if (size < 8) return;
        const body = at + (long ? 16 : 8);
        const end = Math.min(to, at + size);
        if (id === 'moov' || id === 'udta' || id === 'ilst') await atoms(file, body, end, into);
        else if (id === 'meta') await atoms(file, body + 4, end, into);
        else if (id === 'mvhd') {
            const info = await file.at(body, 32);
            const later = info.getUint8(0) === 1;
            const scale = info.getUint32(later ? 20 : 12);
            if (scale) into.seconds = (later ? Number(info.getBigUint64(24)) : info.getUint32(16)) / scale;
        } else if (FIELDS[id] && size < TEXT_MAX) {
            // Inside it a `data` atom: its head, what kind it is, its place, and then the words.
            const data = await file.at(body + 16, end - body - 16);
            if (data.byteLength) say(into, id, id === 'tmpo' ? data.getUint16(0) : text(data));
        }
        at += size;
    }
}

const BITRATES = {
    1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;

/** An MP3 from its first frame: how many frames it says it has, else its size at that frame's rate. */
async function mp3(file: Parts, from: number, into: SoundDetails): Promise<void> {
    const view = await file.at(from, 4096);
    for (let at = 0; at + 4 <= view.byteLength; at++) {
        const head = view.getUint32(at);
        const version = (head >>> 19) & 3;
        const layer = (head >>> 17) & 3;
        const kbps = BITRATES[version === 3 ? 1 : 2][(head >>> 12) & 15];
        const third = (head >>> 10) & 3;
        // Eleven ones, and nothing that no encoder writes. Layer III only.
        if (head >>> 21 !== 0x7ff || version === 1 || layer !== 1 || !kbps || third === 3) continue;
        const rate = [44_100, 48_000, 32_000][third]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
        const mono = ((head >>> 6) & 3) === 3;
        const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
        const samples = version === 3 ? 1152 : 576;
        const count = /Xing|Info/.test(word(view, at + 4 + side)) && view.getUint32(at + 8 + side) & 1 ? view.getUint32(at + 12 + side)
            : word(view, at + 36) === 'VBRI' ? view.getUint32(at + 50) : 0;
        into.seconds = count ? (count * samples) / rate : ((file.size - from - at) * 8) / (kbps * 1000);
        return;
    }
}

/** Read what a sound file says of itself. A file that is not what its head says answers with what was understood. */
export async function readDetails(read: ReadPart, size: number): Promise<SoundDetails> {
    const file = new Parts(read, size);
    const found: SoundDetails = {};
    try {
        const start = await id3(file, 0, found);
        const head = await file.at(start, 12);
        const id = word(head, 0);
        if (id === 'RIFF' || id === 'FORM') await chunks(file, found);
        else if (id === 'fLaC') await flac(file, start, found);
        else if (id === 'OggS') await ogg(file, found);
        else if (word(head, 4) === 'ftyp') await atoms(file, 0, size, found);
        else await mp3(file, start, found);
    } catch (error) {
        // A length that points past the end: the file is broken there.
        if (!(error instanceof RangeError)) throw error;
    }
    return found;
}

const letters = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/** Whether the core reads these bytes as they are (`core/oj-sound`): WAV, AIFF, FLAC, MP3, AAC, M4A, CAF, Ogg Vorbis and Opus. */
export function playerReads(bytes: Uint8Array): boolean {
    const tag = letters(bytes, 0, 4);
    if (tag === 'RIFF') return letters(bytes, 8, 4) === 'WAVE';
    if (tag === 'FORM') return /^AIF[FC]$/.test(letters(bytes, 8, 4));
    if (tag === 'OggS') return ['\x01vorbis', 'OpusHead'].some((head) => letters(bytes, 0, 128).includes(head));
    if (tag === 'fLaC' || tag === 'caff' || tag.startsWith('ID3') || letters(bytes, 4, 4) === 'ftyp') return true;
    // A frame of an MP3: eleven bits that are set, and layer 3; one of bare AAC: twelve, and layer 0.
    return bytes[0] === 0xff && (((bytes[1] ?? 0) & 0xe6) === 0xe2 || ((bytes[1] ?? 0) & 0xf6) === 0xf0);
}

/** How long the browser is asked for the length of a file, in milliseconds. */
const PATIENCE = 3000;

/** How long a sound is, in seconds, from what its file says or what the browser reads of it, or null when neither can tell. */
export async function soundLength(bytes: Uint8Array): Promise<number | null> {
    const { seconds } = playerReads(bytes) ? await readDetails(async (from, to) => new Uint8Array(bytes.slice(from, to)), bytes.length) : {};
    if (seconds) return seconds;
    if (typeof Audio === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    if (!(await pagePlays())) return null;
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    return new Promise<number | null>((resolve) => {
        const audio = new Audio();
        const timer = setTimeout(() => resolve(null), PATIENCE);
        const done = (seconds: number) => { clearTimeout(timer); resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : null); };
        audio.preload = 'metadata';
        audio.onloadedmetadata = () => done(audio.duration);
        audio.onerror = () => done(NaN);
        audio.src = url;
    }).finally(() => URL.revokeObjectURL(url));
}
