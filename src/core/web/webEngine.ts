/**
 * The core in a page: `oj-web`'s exports, and the kinds' modules, driven as
 * `core/README.md` ("In the browser") says. It knows nothing of the line
 * protocol a client speaks (`webDoor.ts` does) nor of where it runs: the
 * AudioWorklet (`ojWebProcessor.ts`) and the tests both use it.
 *
 * Nothing here can reach the network or a file. The engine and the kinds are
 * instantiated with no imports at all, so a kind's module can call nothing
 * but its own code, and the bytes they are made from are handed in by
 * whoever checked them (`webAssets.ts`).
 */

import { decodeUtf8, encodeUtf8 } from './utf8';

/** What `oj-web` exports (`core/oj-web/src/lib.rs`). */
export interface OjWebExports {
    memory: WebAssembly.Memory;
    oj_request(len: number): number;
    oj_say(now: number): number;
    oj_answer(): number;
    oj_run(frames: number): void;
    oj_next(): number;
    oj_failed(why: number): void;
    oj_heard(): number;
    oj_heard_len(): number;
    oj_bytes(): number;
    oj_bytes_len(): number;
}

/** A sound of the song, decoded: for each frame one sample per channel. */
export interface DecodedSound {
    rate: number;
    channels: number;
    samples: Float32Array;
}

/** What a kind's module exports. */
interface KindExports {
    memory: WebAssembly.Memory;
    oj_state_bytes(): number;
    oj_process(state: number, table: number, frames: number, rate: number): void;
}

/** The most frames one block may have (`oj_web::BLOCK`). */
export const BLOCK = 128;

/** The four things a block asks the page to do (`run.rs`). */
const WRITE = 1;
const CALL = 2;
const READ = 3;
const ZERO = 4;

/** A kind a page can run: its manifest, and the patch inside or the module it is made of. */
export interface WebKind {
    id: string;
    manifest: string;
    inside?: string;
    module?: ArrayBuffer;
}

/** Make an instance with no imports, or say why not. */
function instantiate(bytes: ArrayBuffer): WebAssembly.Instance {
    const module = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(module).length) throw new Error('it imports something, and a kind may import nothing');
    return new WebAssembly.Instance(module, {});
}

export class WebEngine {
    private readonly wasm: OjWebExports;
    /** The kinds' exports, by the number the engine gave each module. */
    private readonly kinds: KindExports[] = [];

    constructor(engine: ArrayBuffer | OjWebExports) {
        // Told apart by what they are, not their class: bytes may come from another realm (a worklet, a test).
        const exports = engine as Partial<OjWebExports>;
        this.wasm = typeof exports.oj_say === 'function' ? (engine as OjWebExports) : (instantiate(engine as ArrayBuffer).exports as unknown as OjWebExports);
    }

    /** Say one request (a first line and maybe a body) and read the answer. */
    say(text: string): string {
        return this.ask(encodeUtf8(text));
    }

    /** Give the bytes a `blob:` constant names: `ok`, or `why ...` and `refused`. */
    give(hash: string, bytes: Uint8Array): string {
        return this.askWithBody(`blob ${hash}`, bytes);
    }

    /**
     * Decode a sound of the song from its file's bytes (`sound <hash>`): the
     * line the engine says of it (`sound <hash> frames=... peaks=...`) and
     * its samples, or why not. Done off the audio thread, in an engine of
     * its own.
     */
    decode(hash: string, bytes: Uint8Array): { line: string; sound: DecodedSound } | { why: string } {
        const answer = this.askWithBody(`sound ${hash}`, bytes);
        if (!answer.endsWith('ok')) return { why: reasons(answer).join('; ') || answer };
        const line = answer.split('\n')[0]!;
        const rate = Number(/ rate=(\d+)/.exec(line)?.[1]);
        const channels = Number(/ channels=(\d+)/.exec(line)?.[1]);
        const raw = this.bytesView();
        const samples = new Float32Array(raw.byteLength / 4);
        new Uint8Array(samples.buffer).set(raw);
        return { line, sound: { rate, channels, samples } };
    }

    /** Give the song a sound decoded elsewhere (`sound <hash> <rate> <channels>`): `ok`, or `why` lines and `refused`. */
    giveSound(hash: string, sound: DecodedSound): string {
        const bytes = new Uint8Array(sound.samples.buffer, sound.samples.byteOffset, sound.samples.byteLength);
        return this.askWithBody(`sound ${hash} ${sound.rate} ${sound.channels}`, bytes);
    }

    /** A sound of the song that could not be decoded: said once as a problem, not asked for again. */
    unplayable(hash: string, why: string): string {
        return this.askWithBody(`sound ${hash} unplayable`, encodeUtf8(why));
    }

    /** The bytes the last request left (`oj_bytes`): a copy. */
    bytes(): Uint8Array {
        return this.bytesView().slice();
    }

    /** The bytes the last request left, as a view into the engine's memory: good until the next call. */
    bytesView(): Uint8Array {
        const wasm = this.wasm;
        return new Uint8Array(wasm.memory.buffer, wasm.oj_bytes(), wasm.oj_bytes_len());
    }

    /** A request of a first line and bytes, written straight into the engine's memory: a long sound is not copied twice. */
    private askWithBody(head: string, body: Uint8Array): string {
        const first = encodeUtf8(`${head}\n`);
        const wasm = this.wasm;
        const at = wasm.oj_request(first.length + body.length);
        const into = new Uint8Array(wasm.memory.buffer, at, first.length + body.length);
        into.set(first);
        into.set(body, first.length);
        return this.answerOf(wasm.oj_say(Date.now()));
    }

    private ask(request: Uint8Array): string {
        const wasm = this.wasm;
        // The place first: the memory may grow, and then its buffer is a new one.
        const at = wasm.oj_request(request.length);
        new Uint8Array(wasm.memory.buffer, at, request.length).set(request);
        return this.answerOf(wasm.oj_say(Date.now()));
    }

    private answerOf(length: number): string {
        const wasm = this.wasm;
        return decodeUtf8(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length).slice());
    }

    /**
     * Make the kinds known and load their modules: every manifest first, then
     * the patches kinds are made of (whose nodes are of kinds said before),
     * then the modules. Answers what did not go, one line each; a kind that
     * did not go leaves its nodes silent, as a missing module does.
     */
    loadKinds(kinds: readonly WebKind[]): string[] {
        const problems: string[] = [];
        const refused = (id: string, answer: string) => {
            if (!answer.endsWith('ok')) problems.push(`${id}: ${reasons(answer).join('; ')}`);
        };
        for (const kind of kinds) refused(kind.id, this.say(`kind\n${kind.manifest}`));
        for (const kind of kinds) if (kind.inside !== undefined) refused(kind.id, this.say(`inside ${kind.id}\n${kind.inside}`));
        for (const kind of kinds) {
            if (!kind.module) continue;
            try {
                this.loadModule(kind.id, kind.module);
            } catch (error) {
                problems.push(`${kind.id}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return problems;
    }

    /** Load one kind's module. Throws with why it did not go. */
    loadModule(id: string, bytes: ArrayBuffer): void {
        const exports = instantiate(bytes).exports as unknown as KindExports;
        if (!(exports.memory instanceof WebAssembly.Memory) || typeof exports.oj_process !== 'function' || typeof exports.oj_state_bytes !== 'function') {
            throw new Error('it is not a kind: it lacks memory, oj_process or oj_state_bytes');
        }
        const answer = this.say(`module ${id} ${exports.memory.buffer.byteLength} ${exports.oj_state_bytes()}`);
        const number = /^module (\d+)$/m.exec(answer);
        if (!answer.endsWith('ok') || !number) throw new Error(reasons(answer).join('; ') || answer);
        this.kinds[Number(number[1])] = exports;
    }

    /**
     * Run one block of at most {@link BLOCK} frames and answer what the
     * `audio.out` nodes were given: for each frame one sample per channel.
     * The view is into the engine's memory and good until the next call.
     */
    block(frames: number): { samples: Float32Array; channels: number } {
        const wasm = this.wasm;
        wasm.oj_run(frames);
        for (let at = wasm.oj_next(); at; at = wasm.oj_next()) {
            const words = new Uint32Array(wasm.memory.buffer, at, 5);
            const what = words[0]!, k = words[1]!, a = words[2]!, b = words[3]!, len = words[4]!;
            const kind = this.kinds[k];
            if (!kind) {
                wasm.oj_failed(1);
                continue;
            }
            try {
                if (what === CALL) {
                    const rate = new Float32Array(wasm.memory.buffer, at + 20, 1)[0]!;
                    kind.oj_process(a, b, len, rate);
                    continue;
                }
                const short = a + len - kind.memory.buffer.byteLength;
                if (short > 0 && what === READ) {
                    wasm.oj_failed(3);
                    continue;
                }
                if (short > 0) kind.memory.grow(Math.ceil(short / 65536));
                const theirs = new Uint8Array(kind.memory.buffer, a, len);
                if (what === ZERO) {
                    theirs.fill(0);
                    continue;
                }
                const mine = new Uint8Array(wasm.memory.buffer, b, len);
                if (what === WRITE) theirs.set(mine);
                else mine.set(theirs);
            } catch {
                // The kind failed while it ran, or its memory would not grow.
                wasm.oj_failed(what === CALL ? 1 : 2);
            }
        }
        const length = wasm.oj_heard_len();
        const samples = new Float32Array(wasm.memory.buffer, wasm.oj_heard(), length);
        return { samples, channels: frames > 0 ? Math.floor(length / frames) : 0 };
    }
}

/** The `why` lines of an answer. */
export function reasons(answer: string): string[] {
    return answer.split('\n').filter((line) => line.startsWith('why ')).map((line) => line.slice(4));
}
