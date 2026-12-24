/**
 * Reads sound files in a page, in its workers (`ojEngineWorker.ts`): a module
 * of its own (`core/oj-web-files`), which the page fetches once its engine is
 * up. The engine is given sounds decoded and holds nothing that reads a file,
 * so a page starts without waiting for what does.
 */

import { decodeUtf8, encodeUtf8 } from './utf8';
import { reasons, type DecodedSound, type SongNews } from './webEngine';

/** Brings the module, and keeps it once it is here. */
export type SoundFilesModule = () => Promise<ArrayBuffer>;

/** The module that could not be fetched is asked for again this long after, and as soon as the browser says it is online. */
export const RETRY_MS = 30_000;

/**
 * The module for whoever waits until it is here, however long that is: a page
 * that lost its network just after it opened plays its sounds once it is back.
 * `late` hears why each time it could not be fetched.
 */
export function untilHere(fetched: SoundFilesModule, late: (why: string) => void): { files: SoundFilesModule; close(): void } {
    let waiting: Promise<ArrayBuffer> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = () => {};
    let closed = false;
    const online = () => {
        if (timer !== undefined) attempt();
    };
    window.addEventListener('online', online);
    return {
        files: () =>
            (waiting ??= new Promise((resolve) => {
                attempt = () => {
                    clearTimeout(timer);
                    timer = undefined;
                    fetched().then(resolve, (error: unknown) => {
                        if (closed) return;
                        timer = setTimeout(attempt, RETRY_MS);
                        late(error instanceof Error ? error.message : String(error));
                    });
                };
                attempt();
            })),
        close() {
            window.removeEventListener('online', online);
            clearTimeout(timer);
            closed = true;
        },
    };
}

/** What `oj-web-files` exports. */
interface FilesExports {
    memory: WebAssembly.Memory;
    oj_request(len: number): number;
    oj_say(): number;
    oj_answer(): number;
    oj_bytes(): number;
    oj_bytes_len(): number;
}

/** A sound file read: a number from -1 to 1 for each frame of each channel. */
export interface FileRead {
    rate: number;
    channels: Float32Array<ArrayBuffer>[];
}

const NONE = new Uint8Array(0);

export class SoundFiles {
    private readonly wasm: FilesExports;

    constructor(module: ArrayBuffer) {
        // No imports: it can reach nothing but the bytes it is given.
        this.wasm = new WebAssembly.Instance(new WebAssembly.Module(module)).exports as unknown as FilesExports;
    }

    /**
     * Decode a sound of the song from its file's bytes: the line the song
     * says of it (`sound <hash> frames=... peaks=...`) and its samples and
     * attacks, or why not.
     */
    decode(hash: string, bytes: Uint8Array): { line: string; sound: DecodedSound } | { why: string } {
        const answer = this.ask(`sound ${hash}`, bytes);
        if (!answer.endsWith('ok')) return { why: reasons(answer).join('; ') || answer };
        const line = answer.split('\n')[0]!;
        const rate = Number(/ rate=(\d+)/.exec(line)?.[1]);
        const channels = Number(/ channels=(\d+)/.exec(line)?.[1]);
        const frames = Number(/ frames=(\d+)/.exec(line)?.[1]);
        const raw = this.left().buffer;
        const size = frames * channels * 4;
        return { line, sound: { rate, channels, samples: new Float32Array(raw.slice(0, size)), attacks: new Uint32Array(raw.slice(size)) } };
    }

    /** Read any sound file: its first two channels, or why it cannot be read. */
    read(bytes: Uint8Array): FileRead | { why: string } {
        const answer = this.ask('read', bytes);
        const [, rate, channels] = /^read (\d+) (\d+)\nok$/.exec(answer) ?? [];
        if (!rate) return { why: reasons(answer).join('; ') || answer };
        const samples = new Float32Array(this.left().buffer);
        const frames = samples.length / Number(channels);
        return { rate: Number(rate), channels: Array.from({ length: Number(channels) }, (_, n) => samples.subarray(n * frames, (n + 1) * frames)) };
    }

    /**
     * Read a song from its file's bytes, a part at a time: what the engine
     * that sounds is given, in order. The last has the lines that answer a
     * client's `wave`.
     */
    *readSong(hash: string, bytes: Uint8Array): Generator<{ news: SongNews; lines?: string }> {
        const opened = this.ask(`wave ${hash}`, bytes);
        const head = /^wave \S+ (\d+) (\d+) (\d+)\nok$/.exec(opened);
        if (!head) return yield { news: { why: reasons(opened).join('; ') || opened } };
        yield { news: { rate: Number(head[1]), channels: Number(head[2]), frames: Number(head[3]) } };
        for (;;) {
            const answer = this.ask('wave next', NONE);
            if (answer === 'part\nok') yield { news: { part: this.left() } };
            else if (!answer.endsWith('\nok')) return yield { news: { why: reasons(answer).join('; ') || answer } };
            else {
                const lines = answer.slice(0, -'\nok'.length);
                const [, bpm = '0', first = '0'] = / bpm=(\S+) first=(\S+)/.exec(lines) ?? [];
                return yield { news: { bpm, first, onsets: this.left() }, lines };
            }
        }
    }

    /** What the last request left (`oj_bytes`): a copy. */
    private left(): Uint8Array<ArrayBuffer> {
        const { wasm } = this;
        const [at, length] = [wasm.oj_bytes(), wasm.oj_bytes_len()];
        const copy = new Uint8Array(length);
        copy.set(new Uint8Array(wasm.memory.buffer, at, length));
        return copy;
    }

    private ask(head: string, body: Uint8Array): string {
        const { wasm } = this;
        const line = encodeUtf8(`${head}\n`);
        const at = wasm.oj_request(line.length + body.length);
        const request = new Uint8Array(wasm.memory.buffer, at, line.length + body.length);
        request.set(line);
        request.set(body, line.length);
        const length = wasm.oj_say();
        return decodeUtf8(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
    }
}
