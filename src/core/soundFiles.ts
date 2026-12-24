/**
 * What a sound file is, from its first bytes and without decoding it: whether
 * the core reads it as it is (`core/oj-sound`), and how long it is.
 */

const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/** Whether an `audio.player` plays these bytes as they are: WAV, AIFF, FLAC, MP3, Ogg Vorbis, and AAC or Apple Lossless in M4A. Opus it does not. */
export function playerReads(bytes: Uint8Array): boolean {
    const tag = text(bytes, 0, 4);
    if (tag === 'RIFF') return text(bytes, 8, 4) === 'WAVE';
    if (tag === 'FORM') return /^AIF[FC]$/.test(text(bytes, 8, 4));
    if (tag === 'OggS') return text(bytes, 0, 128).includes('\x01vorbis');
    if (tag === 'fLaC' || tag.startsWith('ID3') || text(bytes, 4, 4) === 'ftyp') return true;
    // A frame of an MP3: eleven bits that are set, and layer 3.
    return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe6) === 0xe2;
}

/** How long a WAV or a FLAC file says it is, in seconds, or null. */
export function lengthSaid(bytes: Uint8Array): number | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (text(bytes, 0, 4) === 'fLaC' && bytes.length >= 26) {
        const rate = view.getUint32(18) >>> 12;
        const frames = (view.getUint8(21) & 15) * 2 ** 32 + view.getUint32(22);
        return rate && frames ? frames / rate : null;
    }
    if (text(bytes, 0, 4) !== 'RIFF' || text(bytes, 8, 4) !== 'WAVE') return null;
    let each = 0;
    for (let at = 12; at + 8 <= bytes.length;) {
        const [id, size] = [text(bytes, at, 4), view.getUint32(at + 4, true)];
        if (id === 'fmt ' && at + 20 <= bytes.length) each = view.getUint32(at + 16, true);
        if (id === 'data') return each ? Math.min(size, bytes.length - at - 8) / each : null;
        at += 8 + size + (size & 1);
    }
    return null;
}

/** How long the browser is asked for the length of a file, in milliseconds. */
const PATIENCE = 3000;

/** How long a sound is, in seconds, from what its file says or what the browser reads of it, or null when neither can tell. */
export function soundLength(bytes: Uint8Array): Promise<number | null> {
    const said = lengthSaid(bytes);
    if (said !== null || typeof Audio === 'undefined' || typeof URL.createObjectURL !== 'function') return Promise.resolve(said);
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
