/**
 * Reads sound files in a page, in its workers (`ojEngineWorker.ts`): a module
 * of its own (`core/oj-web-files`), which the page fetches once its engine is
 * up. The engine is given sounds decoded and holds nothing that reads a file,
 * so a page starts without waiting for what does.
 */

import { decodeUtf8, encodeUtf8 } from './utf8';
import { reasons, type DecodedSound, type SongNews } from './webEngine';

/** Brings the module: asked for again after a failure, and kept once it is here. */
export type SoundFilesModule = () => Promise<ArrayBuffer>;

/** What `oj-web-files` exports. */
interface FilesExports {
    memory: WebAssembly.Memory;
    oj_request(len: number): number;
    oj_say(): number;
    oj_answer(): number;
    oj_bytes(): number;
    oj_bytes_len(): number;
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
