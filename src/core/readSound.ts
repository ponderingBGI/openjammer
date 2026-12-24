/**
 * Reads a sound file for the page, whatever made it: with the core's own
 * decoder (`core/oj-sound`), so that a file reads the same in every browser
 * and on every computer, also where the system can play none. It runs in a
 * worker, which ends once nothing was read for a while: a long song leaves it
 * holding the memory it took. The browser is asked only for what the core does
 * not read.
 */

import type { FileRead, SoundFilesModule } from './web/soundFiles';
import { soundDecoder } from './web/webDecode';

/** How long a worker waits for another file, in milliseconds. */
const RESTS = 10_000;

/** The module the app carries, beside the page. */
let carried: Promise<ArrayBuffer> | null = null;
const carriedModule: SoundFilesModule = () => (carried ??= bring().catch((error: unknown) => {
    carried = null;
    throw error;
}));

async function bring(): Promise<ArrayBuffer> {
    const answer = await fetch(new URL(`${import.meta.env.BASE_URL ?? '/'}core-web/oj_web_files.wasm`, window.location.href));
    const module = answer.ok ? await answer.arrayBuffer() : new ArrayBuffer(0);
    // A server may answer with its first page for a file it does not have.
    if (new DataView(module).byteLength < 8 || new DataView(module).getUint32(0) !== 0x0061736d) throw new Error('what reads sound files is not here');
    return module;
}

let module: SoundFilesModule = carriedModule;
/** Where the module comes from when the engine runs in the page, which checked it. */
export function setSoundFiles(from: SoundFilesModule | null): void {
    module = from ?? carriedModule;
}

const decoder = soundDecoder(() => module());
let reading = 0;
let rest: ReturnType<typeof setTimeout> | undefined;

/** What the browser reads of a file, at a rate it is asked for. */
async function browserRead(bytes: Uint8Array, rate: number): Promise<FileRead> {
    const buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.slice().buffer);
    return { rate: buffer.sampleRate, channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, n) => buffer.getChannelData(n)) };
}

/** The first two channels of a sound file, at its own rate; at `rate` when only the browser reads it. Rejects with why it cannot be read. */
export async function readSound(bytes: Uint8Array, rate = 48_000): Promise<FileRead> {
    clearTimeout(rest);
    reading++;
    const read = await decoder.read(bytes).catch((error: unknown) => ({ why: error instanceof Error ? error.message : String(error) }));
    if (!--reading) rest = setTimeout(() => decoder.close(), RESTS);
    if (!('why' in read)) return read;
    return browserRead(bytes, rate).catch(() => { throw new Error(read.why); });
}
