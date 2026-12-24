/**
 * Samples for `audio.sample`: a file the person drops or chooses becomes a
 * blob the engine keeps, and the node's `sample` input names it.
 *
 * `audio.sample` plays WAV files of 16-bit whole numbers or 32-bit floats.
 * Such a file goes as it is, so its hash is the file's own. Any other sound
 * file (MP3, Ogg, FLAC, AIFF, other WAVs) is read by the page
 * (`readSound.ts`) and written as a 32-bit float WAV first, named `<name>.wav`.
 *
 * The engine takes only bytes the patch names and lacks, so the input is set
 * first (one step of undo) and the bytes follow, in pieces.
 */

import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { BLOB_MAX, blobName, parseBlobRef, sha256Hex, soundCalled, type MissingBlob } from './coreLive';
import { refreshMissing, setSending } from './coreLiveStore';
import { BLOB_DRAG_TYPE, isBlobConstant } from './nodeKeys';
import { wavRoot } from './coreSampler';
import { asStill } from './coreStills';
import { readSound } from './readSound';
import { fromBase64 } from './base64';
import { isComing } from './keptDrag';
import { heldSounds } from '../utils/droppedFiles';

/** Where a load stands, for the face. */
export type SampleLoad =
    | { stage: 'reading' | 'converting' | 'sending'; name: string }
    | { stage: 'done'; name: string; hash: string }
    | { stage: 'refused'; name: string; reason: string };

/** A WAV as `audio.sample` reads it. */
interface Wav {
    channels: number;
    rate: number;
    frames: number;
    /** 1 for 16-bit whole numbers, 3 for 32-bit floats. */
    format: 1 | 3;
    /** How many quarter notes it has, when it says so: a loop. */
    beats?: number;
    /** The sample of a channel, the first unless said, at a frame, -1 to 1. */
    at(frame: number, channel?: number): number;
}

/** The quarter notes an `acid` chunk gives a sound that lasts so long (`quarters` in `audio.looper`). */
function beatsIn(chunk: DataView, seconds: number): number | undefined {
    if (chunk.byteLength < 24 || chunk.getUint32(0, true) & 1) return undefined;
    const count = chunk.getUint32(12, true);
    // Its tempo tells parts of a beat too.
    const near = (chunk.getFloat32(20, true) * seconds) / 60;
    const beats = Math.round(near * 4) / 4;
    return (Math.abs(beats - near) <= 0.02 && Math.abs(beats - count) < 1 ? beats : count) || undefined;
}

/** Where the sound of a WAV lies in its bytes, and how it is written. */
export interface WavData {
    /** 1 for whole numbers, 3 for floats. */
    format: number;
    bits: number;
    channels: number;
    rate: number;
    /** The first byte of the sound, and how many frames there are. */
    body: number;
    frames: number;
    /** How many quarter notes long it says it is. */
    beats?: number;
}

/** Read the head of a WAV, or say why it is none. */
export function wavData(bytes: Uint8Array): WavData | string {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 'not a WAV file';
    let at = 12;
    let fmt: Pick<WavData, 'format' | 'channels' | 'rate' | 'bits'> | null = null;
    let data: WavData | null = null;
    while (at + 8 <= bytes.length) {
        const id = tag(at);
        const size = view.getUint32(at + 4, true);
        const body = at + 8;
        // A chunk that says it is longer than what is left is not read past the end.
        if (id === 'fmt ' && size >= 16 && body + size <= bytes.length) {
            let format = view.getUint16(body, true);
            // WAVE_FORMAT_EXTENSIBLE: the real format is the first word of the sub-format.
            if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
            fmt = { format, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
        } else if (id === 'acid' && data && body + size <= bytes.length) {
            data.beats = beatsIn(new DataView(bytes.buffer, bytes.byteOffset + body, size), data.frames / data.rate);
        } else if (id === 'data' && fmt && !data) {
            const width = Math.max(1, (fmt.bits / 8) * fmt.channels);
            data = { ...fmt, body, frames: Math.floor(Math.min(size, bytes.length - body) / width) };
        }
        at = body + size + (size & 1);
    }
    return data ?? 'a WAV with no sound in it';
}

/** Read a WAV that `audio.sample` plays, or say why it does not. */
export function readWav(bytes: Uint8Array): Wav | string {
    const data = wavData(bytes);
    if (typeof data === 'string') return data;
    const { format, bits, channels, rate, body, frames, beats } = data;
    const usable = (format === 1 && bits === 16) || (format === 3 && bits === 32);
    if (!usable || channels < 1 || channels > 2) {
        return `a WAV of ${bits}-bit ${format === 3 ? 'floats' : 'samples'} in ${channels} channels; audio.sample plays 16-bit or 32-bit float, mono or stereo`;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
        channels,
        rate,
        frames,
        format: format as 1 | 3,
        beats,
        at: (frame: number, channel = 0) => (format === 3 ? view.getFloat32(body + (frame * channels + channel) * 4, true) : view.getInt16(body + (frame * channels + channel) * 2, true) / 32768),
    };
}

/** The bytes of a WAV, saying that it is a loop of `beats` quarter notes: the ones `oj` makes (`oj_render::wav::with_beats`). */
export function withBeats(wav: Uint8Array<ArrayBuffer>, beats: number, seconds: number): Uint8Array<ArrayBuffer> {
    if (!(beats > 0) || !(seconds > 0)) return wav;
    const bytes = new Uint8Array(wav.length + 32);
    bytes.set(wav);
    const view = new DataView(bytes.buffer);
    [...'acid'].forEach((c, i) => view.setUint8(wav.length + i, c.charCodeAt(0)));
    view.setUint32(wav.length + 4, 24, true);
    const at = wav.length + 8;
    // It goes round and is stretched; its note is not known; four quarters to a bar.
    view.setUint32(at, 4, true);
    view.setUint16(at + 4, 60, true);
    view.setUint16(at + 6, 0x8000, true);
    view.setUint32(at + 12, Math.max(1, Math.round(beats)), true);
    view.setUint16(at + 16, 4, true);
    view.setUint16(at + 18, 4, true);
    view.setFloat32(at + 20, (60 * beats) / seconds, true);
    view.setUint32(4, bytes.length - 8, true);
    return bytes;
}

/**
 * A WAV of 32-bit floats in 24-bit whole numbers, a quarter smaller: a long
 * recording that is too large to be kept as it is. Nothing where it is another
 * file, or louder than whole numbers can say.
 */
export function in24Bits(bytes: Uint8Array): Uint8Array | null {
    const wav = readWav(bytes);
    if (typeof wav === 'string' || wav.format !== 3) return null;
    const { channels, rate, frames, at } = wav;
    const length = frames * channels * 3;
    const made = new Uint8Array(44 + length + (length & 1));
    made.set(wavHead(length, channels, rate, 3));
    const view = new DataView(made.buffer);
    for (let frame = 0, to = 44; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++, to += 3) {
            const value = Math.round(at(frame, channel) * 0x800000);
            if (Math.abs(value) > 0x800000) return null;
            const whole = Math.min(0x7fffff, value);
            view.setUint16(to, whole & 0xffff, true);
            view.setUint8(to + 2, (whole >> 16) & 0xff);
        }
    }
    return made;
}

/** The head of a WAV file of `length` bytes of 32-bit floats: the one `oj` writes (`oj_render::wav::bytes`). With fewer bytes a sample, of whole numbers. */
export function wavHead(length: number, channels: number, rate: number, width: 2 | 3 | 4 = 4): Uint8Array {
    const head = new Uint8Array(44);
    const view = new DataView(head.buffer);
    const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, 36 + length + (length & 1), true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, width === 4 ? 3 : 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * width, true);
    view.setUint16(32, channels * width, true);
    view.setUint16(34, width * 8, true);
    text(36, 'data');
    view.setUint32(40, length, true);
    return head;
}

/** A 32-bit float WAV of some channels. */
export function writeWav(channels: readonly Float32Array[], rate: number): Uint8Array {
    const frames = channels[0]?.length ?? 0;
    const count = channels.length;
    const bytes = new Uint8Array(44 + frames * count * 4);
    bytes.set(wavHead(frames * count * 4, count, rate));
    const view = new DataView(bytes.buffer);
    for (let frame = 0; frame < frames; frame++) {
        for (let c = 0; c < count; c++) view.setFloat32(44 + (frame * count + c) * 4, channels[c]![frame]!, true);
    }
    return bytes;
}

/** The shape of a sample: 64 peaks and its length. */
export interface Shape {
    peaks: number[];
    seconds: number;
}

export function shapeOf(wav: Pick<Wav, 'frames' | 'rate' | 'at'>, bars = 64): Shape {
    const peaks: number[] = [];
    const per = Math.max(1, Math.floor(wav.frames / bars));
    for (let bar = 0; bar < bars; bar++) {
        let most = 0;
        const end = Math.min(wav.frames, (bar + 1) * per);
        // At most 256 looks a bar: a long sample is drawn, not read whole.
        const step = Math.max(1, Math.floor(per / 256));
        for (let frame = bar * per; frame < end; frame += step) most = Math.max(most, Math.abs(wav.at(frame)));
        peaks.push(Math.min(1, most));
    }
    return { peaks, seconds: wav.rate > 0 ? wav.frames / wav.rate : 0 };
}

/** The endings of the sound files a page can make a WAV of, for every place that takes one. */
export const SOUND_FILE = /\.(wav|mp3|flac|og[ga]|opus|m4a|aac|aiff?|caf)$/i;

/** Whether a file is a sound, by what the browser says of it or its ending: notes are none. */
export const isSoundFile = (file: File): boolean => /^(audio|video)\/(?!(x-)?midi?$)/.test(file.type) || SOUND_FILE.test(file.name);

/** A row of the project's sounds, or a file that is read once it is wanted: one of the person's folders lies there until then. */
export type SoundLetGo = { constant: string } | { name: string; file: () => Promise<File> };

/**
 * The sound a drag let go on a card that plays one: a row of the library, or a
 * file. Nothing for any other file, or for several: a card leaves those to the
 * canvas under it, which knows what opens them (`dropFiles.ts`).
 */
export function soundLetGo(data: DataTransfer): SoundLetGo | null {
    const constant = data.getData(BLOB_DRAG_TYPE);
    if (constant && (isBlobConstant(constant) || isComing(constant))) return { constant };
    const [first, ...more] = [...heldSounds(data), ...Array.from(data.files).filter(isSoundFile).map((file) => ({ name: file.name, file: async () => file }))];
    return first && !more.length && data.files.length < 2 ? first : null;
}

/** The same for a file picker. */
export const SOUND_ACCEPT = 'audio/*,.wav,.mp3,.flac,.ogg,.oga,.opus,.m4a,.aac,.aif,.aiff,.caf';

/** Kinds whose bytes inputs are WAV files: a file that is not one is converted first. */
export const WAV_KINDS: ReadonlySet<string> = new Set(['audio.sample', 'audio.sampler', 'audio.slicer', 'audio.convolution']);

/** The files of a project the page itself keeps, when the engine runs in it. */
let own: ((hash: string) => Promise<Uint8Array | null>) | null = null;

export function setOwnBlobs(read: typeof own): void {
    own = read;
}

/**
 * The bytes of a blob, or null when nobody has them: the page's own files where it keeps them, since the thread that
 * makes the sound would carry them as text; else from the engine (`fetch`). `kept`: one the patch does not name too, for the library.
 */
export async function fetchBlob(session: CoreSession, hash: string, kept = false): Promise<Uint8Array | null> {
    if (own) return own(hash);
    const answer = await session.request(`fetch ${hash}${kept ? ' kept' : ''}`);
    if (!answer.ok) return null;
    const pieces = answer.lines.filter((l) => l.head === 'blob').map((l) => l.rest.split(' ')[3] ?? '');
    const parts = pieces.map(fromBase64);
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
        bytes.set(part, at);
        at += part.length;
    }
    return bytes;
}

/** From here a file is read at a low rate for its picture, which keeps the memory it takes small. */
const SONG_SIZE = 1024 ** 2;

let last: Promise<unknown> = Promise.resolve();
/** The shape of any sound file: one after the other, since each takes a while, and null when nobody wants it any more. */
export function drawSound(read: () => Promise<Uint8Array | ArrayBuffer>, long: boolean, wanted: () => boolean = () => true): Promise<Shape | null> {
    const turn = last.then(async () => {
        if (!wanted()) return null;
        const { rate, channels: [first = new Float32Array(0)] } = await readSound(new Uint8Array(await read()), long ? 8000 : 48_000);
        return shapeOf({ frames: first.length, rate, at: (frame) => first[frame]! });
    });
    last = turn.catch(() => null);
    return turn;
}

/** What a page knows of a sample from its bytes: its shape, and the root note its `smpl` chunk names. */
export interface SampleInfo {
    shape: Shape;
    root: number | null;
}

const infos = new Map<string, Promise<SampleInfo | null>>();

/** A sample's shape and root, from the bytes the engine holds (`fetch`), once per hash. */
export function sampleInfoOf(session: CoreSession, hash: string, read: typeof fetchBlob = fetchBlob): Promise<SampleInfo | null> {
    let found = infos.get(hash);
    if (!found) {
        found = read(session, hash).then((bytes) => {
            if (!bytes) {
                infos.delete(hash);
                return null;
            }
            const wav = readWav(bytes);
            if (typeof wav !== 'string') return { shape: shapeOf(wav), root: wavRoot(bytes) };
            // A song is kept as its file was made.
            return drawSound(async () => bytes, bytes.length > SONG_SIZE).then((shape) => shape && { shape, root: null }, () => null);
        });
        infos.set(hash, found);
    }
    return found;
}

/** The shape of the sample a hash names, from the bytes the engine holds (`fetch`), once per hash. */
export function peaksOf(session: CoreSession, hash: string): Promise<Shape | null> {
    return sampleInfoOf(session, hash).then((info) => info?.shape ?? null);
}

/** What to say on a node whose sample is missing. */
export function sampleProblem(missing: MissingBlob): string {
    return `The patch plays ${soundCalled(missing)}, but its bytes are not beside the patch, so the node is silent. Supply the same file and it plays; another file replaces it.`;
}

/**
 * A sound file as the kinds read it: a WAV of 16-bit whole numbers or 32-bit
 * floats as it is, any other sound file written as a 32-bit float WAV named `<name>.wav`. A string says why it cannot be one.
 */
export async function asWav(raw: Uint8Array, fileName: string): Promise<{ bytes: Uint8Array; name: string; wav: Wav } | string> {
    const name = blobName(fileName);
    const wav = readWav(raw);
    if (typeof wav !== 'string') return { bytes: raw, name, wav };
    try {
        const decoded = await readSound(raw);
        const bytes = writeWav(decoded.channels, decoded.rate);
        const written = readWav(bytes);
        if (typeof written === 'string') return `${fileName}: ${written}`;
        return { bytes, name: `${name.replace(/\.[A-Za-z0-9]+$/, '')}.wav`, wav: written };
    } catch (error) {
        return `${fileName}: ${error instanceof Error ? error.message : String(error)}`;
    }
}

/** The same sound higher or lower by so many semitones, and as much shorter or longer: a WAV that says another rate of its frames. */
export async function tunedWav(raw: Uint8Array, fileName: string, semitones: number): Promise<{ bytes: Uint8Array; name: string } | string> {
    const made = await asWav(raw, fileName);
    if (typeof made === 'string') return made;
    const bytes = made.bytes.slice();
    const view = new DataView(bytes.buffer);
    const rate = Math.round(made.wav.rate * 2 ** (semitones / 12));
    for (let at = 12; at + 8 <= bytes.length; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) & 1)) {
        if (view.getUint32(at) !== 0x666d7420) continue;
        view.setUint32(at + 12, rate, true);
        view.setUint32(at + 16, rate * view.getUint16(at + 20, true), true);
        return { bytes, name: `${made.name.replace(/\.[A-Za-z0-9]+$/, '')} ${semitones > 0 ? '+' : ''}${Number(semitones.toFixed(2))}.wav` };
    }
    return `${fileName}: a WAV that does not say its rate`;
}

/**
 * Load a file into an `audio.sample` node: convert it when it must be, name it
 * by its hash, set the input, and send the bytes when the engine lacks them.
 */
export function loadSample(binding: CoreGraphBinding, nodeId: string, file: File, report: (load: SampleLoad) => void): Promise<void> {
    return loadBlob(binding, nodeId, 'sample', file, report, 'wav');
}

/** Give an input a sound whose bytes are here. The same bytes as it names already were only missing: they keep their name. */
export function setSound(binding: CoreGraphBinding, nodeId: string, port: string, constant: string, more?: Readonly<Record<string, string>>): Promise<boolean> {
    const named = parseBlobRef(binding.session.patch.nodes.get(nodeId)?.sets.get(port) ?? '');
    if (named && named.hash === parseBlobRef(constant)?.hash) return Promise.resolve(true);
    return binding.setInput(nodeId, port, constant, 'Load sample', ...(more ? [more] : []));
}

/**
 * Load a file into any `bytes` input: `wav` converts what is not a WAV the
 * kinds read (a sampler's zone, an impulse response), `picture` what the
 * engine reads no picture of ({@link asStill}), `raw` keeps the file's
 * bytes as they are (a SoundFont). Then as {@link loadSample}. `still` says
 * whether the load is still wanted: once a later choice for the input has
 * come, the file read meanwhile does not set it. `more` is set on the node in
 * the same step (`setInput`).
 */
export async function loadBlob(binding: CoreGraphBinding, nodeId: string, port: string, file: File, report: (load: SampleLoad) => void, as: 'wav' | 'picture' | 'raw', still: () => boolean = () => true, more?: Readonly<Record<string, string>>): Promise<void> {
    const refuse = (reason: string) => report({ stage: 'refused', name: file.name, reason });
    if (file.size > BLOB_MAX) return refuse(`${file.name} is larger than a blob may be (256 MiB)`);
    const raw = new Uint8Array(await file.arrayBuffer());
    let bytes: Uint8Array = raw;
    let name = blobName(file.name);
    let wav: Wav | null = null;
    if (as === 'wav') {
        if (typeof readWav(raw) === 'string') report({ stage: 'converting', name: file.name });
        const made = await asWav(raw, file.name);
        if (typeof made === 'string') return refuse(made);
        ({ bytes, name, wav } = made);
    } else if (as === 'picture') {
        const made = await asStill(raw, file.name);
        if (typeof made === 'string') return refuse(`${file.name}: ${made}`);
        ({ bytes, name } = made);
    }
    if (bytes.length > BLOB_MAX) return refuse(`${file.name} is larger than a blob may be (256 MiB) once written as WAV`);
    const hash = await sha256Hex(bytes);
    if (wav) infos.set(hash, Promise.resolve({ shape: shapeOf(wav), root: wavRoot(bytes) }));
    report({ stage: 'sending', name: file.name });
    const session = binding.session;
    const told = (sent: number) => setSending(hash, { sent, size: bytes.length });
    // From before the input names them: the engine lacks them until they are there, and nobody is to be warned of that.
    told(0);
    const failed = await bring().finally(() => setSending(hash, null));
    if (failed === false) return;
    await refreshMissing(session);
    return failed ? refuse(failed) : report({ stage: 'done', name, hash });

    /** Why the engine has not got the bytes under this input, or `false` when they are not wanted any more. */
    async function bring(): Promise<string | false | null> {
        // The same bytes as the input names: they are supplied, and keep their name.
        const named = parseBlobRef(session.patch.nodes.get(nodeId)?.sets.get(port) ?? '');
        if (named?.hash !== hash) {
            if (!still()) return false;
            const set = await binding.setInput(nodeId, port, `blob:${hash}:${name}`, port === 'sample' ? 'Load sample' : `Load ${port}`, ...(more ? [more] : []));
            if (!set) return `the engine did not take ${name} for ${nodeId}`;
        }
        const missing = await session.missingBlobs();
        // Unanswered, the check cannot say the engine holds the bytes: the input
        // may name a blob it lacks, so the load is not done.
        if (!missing) return `the connection to the engine went away before it said whether it holds ${name}: load ${file.name} again`;
        if (missing.some((blob) => blob.hash === hash)) {
            const answer = await session.sendBlob(hash, bytes, told);
            if (!answer.ok) return answer.reasons.join('; ') || 'the engine did not take the bytes';
        }
        return null;
    }
}
