/**
 * The core in a page: `oj-web`'s exports, and the kinds' modules, driven as
 * `core/docs/browser.md` ("In the browser") says. It knows nothing of the line
 * protocol a client speaks (`webDoor.ts` does) nor of where it runs: the
 * AudioWorklet (`ojWebProcessor.ts`) and the tests both use it.
 *
 * Nothing here can reach the network or a file. The engine and the kinds are
 * instantiated with no imports at all, so a kind's module can call nothing
 * but its own code, and the bytes they are made from are handed in by
 * whoever checked them (`webAssets.ts`).
 */

import { decodeUtf8, encodeUtf8 } from './utf8';
import type { Engine } from './webDoor';

/** What `oj-web` exports (`core/oj-web/src/lib.rs`). */
export interface OjWebExports {
    memory: WebAssembly.Memory;
    oj_request(len: number): number;
    oj_say(now: number): number;
    oj_answer(): number;
    oj_input(channels: number): number;
    oj_run(frames: number): void;
    oj_next(): number;
    oj_failed(why: number): void;
    oj_heard(): number;
    oj_heard_len(): number;
    oj_bytes(): number;
    oj_bytes_len(): number;
    oj_pixels(): number;
    oj_pixels_len(): number;
    oj_asks(): number;
    oj_tick(): number;
    oj_gives(): number;
    oj_take(): void;
    oj_made(): number;
    oj_sent(): number;
    oj_message_len(): number;
}

/** A photo decoded, four bytes a pixel, and what was read; or why it is not. */
export type Photo = { width: number; height: number; rgba: Uint8Array; said: string } | { why: string };

/**
 * What is read of a song that players play, in order: its head, its parts
 * (`f32` samples), and what was found in it (its tempo and first beat as the
 * engine writes them, and the frames of its attacks, `u32`). Or why it cannot
 * be read, or that the project does not hold its file.
 */
export type SongNews =
    | { rate: number; channels: number; frames: number }
    | { part: Uint8Array<ArrayBuffer> }
    | { bpm: string; first: string; onsets: Uint8Array<ArrayBuffer> }
    | { why: string }
    | { lost: true };

/** A sound of the song, decoded: for each frame one sample per channel, and the frames its strong attacks begin on. */
export interface DecodedSound {
    rate: number;
    channels: number;
    samples: Float32Array<ArrayBuffer>;
    attacks: Uint32Array<ArrayBuffer>;
}

/** What a kind's module exports. */
interface KindExports {
    memory: WebAssembly.Memory;
    oj_state_bytes(): number;
    oj_process(state: number, table: number, frames: number, rate: number): void;
    /** Where a sound a node holds lies, as six words (`Held` in `core/oj/src/wasm.rs`), or 0. Only a kind that holds sound has it. */
    oj_sound?(state: number, number: number): number;
}

/** A sound a node holds: where its samples lie, and which of its frames hold sound (`held` of them, from `from` on, round its end). */
interface HeldSound {
    kind: LoadedKind;
    rate: number;
    at: number;
    frames: number;
    channels: number;
    from: number;
    held: number;
    /** Another once the node recorded there again. */
    mark: number;
}

/** A sound being handed over: how many of its frames went. */
interface Taking {
    node: string;
    number: number;
    /** Tells it from every other sound handed over. */
    name: string;
    held: HeldSound;
    done: number;
}

const sameSound = (a: HeldSound, b: HeldSound) => (['kind', 'rate', 'at', 'frames', 'channels', 'from', 'held', 'mark'] as const).every((part) => a[part] === b[part]);

/** Frames of a sound handed over after one block (`pieces.rs`). */
const PIECE = 8192;

/** The most frames one block may have (`oj_web::BLOCK`). */
export const BLOCK = 128;
/** The most channels of its input a page gives (`oj_web::INPUTS`). */
export const INPUTS = 32;
const NO_INPUT: readonly Float32Array[] = [];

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
    /** Said by the index, so that no instance is made to ask it (`webAssets.ts`). */
    size?: ModuleSize;
}

/** What an instance of a module begins with: the bytes of its memory, and of one node's state. */
export interface ModuleSize {
    memory: number;
    state: number;
}

/** Compile a module that imports nothing, or say why not. */
function compile(bytes: ArrayBuffer): WebAssembly.Module {
    const module = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(module).length) throw new Error('it imports something, and a kind may import nothing');
    return module;
}

export class WebEngine {
    private readonly wasm: OjWebExports;
    /** The kinds' modules, by the number the engine gave each. */
    private readonly kinds: LoadedKind[] = [];
    /** The views into the engine's memory, and the answer of a block: made once, not per block. */
    private mine: Views;
    private readonly heard: Heard;
    private readonly copier: WebAssembly.Module | null;

    /** `copier` is what copies between two memories: the page's own ({@link copierModule}), or none as in Safari, for a test. */
    constructor(engine: ArrayBuffer | OjWebExports, copier = copierModule) {
        this.copier = copier;
        // Told apart by what they are, not their class: bytes may come from another realm (a worklet, a test).
        const exports = engine as Partial<OjWebExports>;
        this.wasm = typeof exports.oj_say === 'function' ? (engine as OjWebExports) : (new WebAssembly.Instance(compile(engine as ArrayBuffer)).exports as unknown as OjWebExports);
        this.mine = viewsOf(this.wasm.memory.buffer);
        this.heard = { samples: new Float32Array(this.wasm.memory.buffer, 0, 0), channels: 0 };
    }

    /** Say one request (a first line and maybe a body) and read the answer. */
    say(text: string): string {
        return this.ask(encodeUtf8(text));
    }

    /**
     * Give the bytes a `blob:` constant names, which whoever read them has
     * checked against the hash (`webBlobs.ts`, `shippedSounds.ts`): the
     * engine is not asked to again, since that takes it a tenth of a second
     * for 16 MB, and it plays. `ok`, or `why ...` and `refused`.
     */
    give(hash: string, bytes: Uint8Array): string {
        return this.askWithBody(`blob ${hash} checked`, bytes);
    }

    /** The same a piece at a time, in order: `piece` of `size` bytes in all, from `offset` on. */
    givePiece(hash: string, size: number, offset: number, piece: Uint8Array): string {
        return this.askWithBody(`blob ${hash} ${size} ${offset}`, piece);
    }

    /**
     * Decode a sound of the song from its file's bytes (`sound <hash>`): the
     * line the engine says of it (`sound <hash> frames=... peaks=...`) and
     * its samples and attacks, or why not. Done off the audio thread, in an engine of
     * its own.
     */
    decode(hash: string, bytes: Uint8Array): { line: string; sound: DecodedSound } | { why: string } {
        const answer = this.askWithBody(`sound ${hash}`, bytes);
        if (!answer.endsWith('ok')) return { why: reasons(answer).join('; ') || answer };
        const line = answer.split('\n')[0]!;
        const rate = Number(/ rate=(\d+)/.exec(line)?.[1]);
        const channels = Number(/ channels=(\d+)/.exec(line)?.[1]);
        const frames = Number(/ frames=(\d+)/.exec(line)?.[1]);
        const raw = new Uint8Array(this.bytesView()).buffer;
        const size = frames * channels * 4;
        return { line, sound: { rate, channels, samples: new Float32Array(raw.slice(0, size)), attacks: new Uint32Array(raw.slice(size)) } };
    }

    /**
     * Give the song a sound decoded elsewhere, from the byte `offset` of its
     * samples on, `length` of them, in order (`sound <hash> <rate> <channels>
     * <size> <offset>`), and with the last of them its attacks (`sound <hash>
     * attacks`): `ok`, or `why` lines and `refused`.
     */
    giveSound(hash: string, sound: DecodedSound, offset = 0, length = Infinity): string {
        const size = sound.samples.byteLength;
        const bytes = new Uint8Array(sound.samples.buffer, sound.samples.byteOffset + offset, Math.min(length, size - offset));
        const said = this.askWithBody(`sound ${hash} ${sound.rate} ${sound.channels} ${size} ${offset}`, bytes);
        if (said !== 'ok' || offset + bytes.length < size) return said;
        return this.askWithBody(`sound ${hash} attacks`, new Uint8Array(sound.attacks.buffer));
    }

    /** A sound of the song that could not be decoded: said once as a problem, not asked for again. */
    unplayable(hash: string, why: string): string {
        return this.askWithBody(`sound ${hash} unplayable`, encodeUtf8(why));
    }

    /**
     * Read a song from its file's bytes (`wave <hash>`), a part at a time:
     * what the engine that sounds is given, in order. The last has the lines
     * that answer a client's `wave`. Done off the audio thread.
     */
    *readSong(hash: string, bytes: Uint8Array): Generator<{ news: SongNews; lines?: string }> {
        const opened = this.askWithBody(`wave ${hash}`, bytes);
        const head = /^wave \S+ (\d+) (\d+) (\d+)\nok$/.exec(opened);
        if (!head) return yield { news: { why: reasons(opened).join('; ') || opened } };
        yield { news: { rate: Number(head[1]), channels: Number(head[2]), frames: Number(head[3]) } };
        for (;;) {
            const answer = this.say('wave next');
            const samples = () => {
                const raw = this.bytesView();
                const copy = new Uint8Array(raw.byteLength);
                copy.set(raw);
                return copy;
            };
            if (answer === 'part\nok') yield { news: { part: samples() } };
            else if (!answer.endsWith('\nok')) return yield { news: { why: reasons(answer).join('; ') || answer } };
            else {
                const lines = answer.slice(0, -'\nok'.length);
                const [, bpm = '0', first = '0'] = / bpm=(\S+) first=(\S+)/.exec(lines) ?? [];
                return yield { news: { bpm, first, onsets: samples() }, lines };
            }
        }
    }

    /** What was read of a song, for the players that name it. */
    giveSong(hash: string, news: SongNews): string {
        const none = new Uint8Array(0);
        if ('part' in news) return this.askWithBody(`wave ${hash} part`, news.part);
        if ('onsets' in news) return this.askWithBody(`wave ${hash} end ${news.bpm} ${news.first}`, news.onsets);
        if ('why' in news) return this.askWithBody(`wave ${hash} unplayable`, encodeUtf8(news.why));
        if ('lost' in news) return 'ok';
        return this.askWithBody(`wave ${hash} ${news.rate} ${news.channels} ${news.frames}`, none);
    }

    /** The bytes the last request left (`oj_bytes`): a copy. */
    bytes(): Uint8Array {
        return this.bytesView().slice();
    }

    /** The pixels of the picture the last `pixels` request held (`oj_pixels`), as a view into the engine's memory: good until the next call. */
    pixels(): Uint8Array {
        return this.at(this.wasm.oj_pixels(), this.wasm.oj_pixels_len());
    }

    /** The bytes the last request left, as a view into the engine's memory: good until the next call. */
    bytesView(): Uint8Array {
        return this.at(this.wasm.oj_bytes(), this.wasm.oj_bytes_len());
    }

    /** What lies at an address of the engine's memory, which has to be asked for first: the memory may grow, and then its buffer is a new one. Past 2 GB an address comes out of the engine as a number below 0. */
    private at(address: number, length: number): Uint8Array<ArrayBuffer> {
        return new Uint8Array(this.wasm.memory.buffer as ArrayBuffer, address >>> 0, length);
    }

    /** A request of a first line and bytes, written straight into the engine's memory: a long sound is not copied twice. */
    private askWithBody(head: string, body: Uint8Array): string {
        const first = encodeUtf8(`${head}\n`);
        const wasm = this.wasm;
        const length = first.length + body.length;
        const into = this.at(wasm.oj_request(length), length);
        into.set(first);
        into.set(body, first.length);
        return this.answerOf(wasm.oj_say(Date.now()));
    }

    private ask(request: Uint8Array): string {
        this.write(request);
        return this.answerOf(this.wasm.oj_say(Date.now()));
    }

    private answerOf(length: number): string {
        return decodeUtf8(this.at(this.wasm.oj_answer(), length).slice());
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
                this.loadModule(kind.id, kind.module, kind.size);
            } catch (error) {
                problems.push(`${kind.id}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return problems;
    }

    /** Load one kind's module. Throws with why it did not go. */
    loadModule(id: string, bytes: ArrayBuffer, size?: ModuleSize): void {
        const kind = new LoadedKind(compile(bytes), this.copier, this.wasm.memory, size);
        const { memory, state } = kind.size;
        const answer = this.say(`module ${id} ${memory} ${state}`);
        const number = /^module (\d+)$/m.exec(answer);
        if (!answer.endsWith('ok') || !number) throw new Error(reasons(answer).join('; ') || answer);
        this.kinds[Number(number[1])] = kind;
    }

    /**
     * Run one block of at most {@link BLOCK} frames and answer what the
     * `audio.out` nodes were given: for each frame one sample per channel.
     * The answer and its view are the engine's, and good until the next call.
     *
     * This runs on the audio thread, so it makes nothing: the views into each
     * memory are made once and again only when that memory grew (a grown
     * memory has a new buffer), and the answer is one object, filled in.
     */
    block(frames: number, input: readonly Float32Array[] = NO_INPUT): Heard {
        const wasm = this.wasm;
        this.gave = false;
        if (input.length) this.hear(input, frames);
        wasm.oj_run(frames);
        this.run();
        const length = wasm.oj_heard_len();
        const from = wasm.oj_heard() >>> 0;
        const heard = this.heard;
        if (heard.samples.buffer !== wasm.memory.buffer || heard.samples.byteOffset !== from || heard.samples.length !== length) {
            heard.samples = new Float32Array(wasm.memory.buffer, from, length);
        }
        heard.channels = frames > 0 ? Math.floor(length / frames) : 0;
        return heard;
    }

    /** Write what the page's input took for the next block, the channels of each frame side by side. It makes nothing, as `block`. */
    private hear(input: readonly Float32Array[], frames: number): void {
        const wide = Math.min(input.length, INPUTS);
        const at = this.wasm.oj_input(wide) >>> 2;
        if (this.mine.bytes.buffer !== this.wasm.memory.buffer) this.mine = viewsOf(this.wasm.memory.buffer);
        const floats = this.mine.floats;
        for (let c = 0; c < wide; c++) {
            const channel = input[c]!;
            for (let f = 0; f < frames; f++) floats[at + f * wide + c] = channel[f]!;
        }
    }

    /** The ticks that are due for the engine that makes the pictures (`oj_asks`), or null when there is none. */
    asks(): Uint8Array<ArrayBuffer> | null {
        return this.message(this.wasm.oj_asks());
    }

    /** Run the ticks the engine that sounds asks for, and answer what they gave; null when the two do not hold the same patch. */
    tick(asked: Uint8Array): Uint8Array<ArrayBuffer> | null {
        this.write(asked);
        if (!this.wasm.oj_tick()) return null;
        this.run();
        return this.message(this.wasm.oj_gives());
    }

    /** Take what the engine that makes the pictures gave. */
    take(given: Uint8Array): void {
        this.write(given);
        this.wasm.oj_take();
    }

    /** The next piece of sound a node handed over in the last block (`webMade.ts`), or null when there is none left. */
    made(): Uint8Array<ArrayBuffer> | null {
        const piece = this.message(this.wasm.oj_made());
        if (piece || this.gave) return piece;
        this.gave = true;
        return this.takeOn();
    }

    /** What `midi.out` nodes said in the last block, a line `<frame> <bytes in hex> <port>` for each message, or null. */
    sent(): Uint8Array<ArrayBuffer> | null {
        return this.message(this.wasm.oj_sent());
    }

    /** The sounds being handed over, one after another, and whether the last block's piece of one went. */
    private readonly takings: Taking[] = [];
    private taken = 0;
    private gave = false;

    /**
     * Hand over a sound a node holds, such as a layer of a looper (`number`
     * from 1), a piece after each block ({@link made}): `ok`, or `why` lines
     * and `refused`. One that is on its way already is not begun again.
     */
    takeSound(node: string, number: number): string {
        const held = this.heldSound(node, number);
        if (!held) return `why node '${node}' holds no sound ${number}\nrefused`;
        if (!this.takings.some((t) => t.node === node && t.number === number && sameSound(t.held, held))) {
            this.takings.push({ node, number, name: `held${++this.taken}`, held, done: 0 });
        }
        return 'ok';
    }

    private heldSound(node: string, number: number): HeldSound | null {
        const [, k, state, rate] = /^holds (\d+) (\d+) (\d+)$/m.exec(this.say(`holds ${node}`)) ?? [];
        const kind = this.kinds[Number(k)];
        let at = 0;
        try {
            at = kind?.exports.oj_sound?.(Number(state), number - 1) ?? 0;
        } catch {
            // A kind that fails here holds nothing to hand over.
        }
        if (!kind || !at) return null;
        const words = kind.views().words;
        const [samples, frames, channels, from, held, mark] = [0, 1, 2, 3, 4, 5].map((i) => words[(at >>> 2) + i]!) as [number, number, number, number, number, number];
        const there = samples + frames * channels * 4 <= kind.views().bytes.length;
        return there && frames > 0 && (channels === 1 || channels === 2) ? { kind, rate: Number(rate), at: samples, frames, channels, from, held, mark } : null;
    }

    /** The next piece of the sound being handed over. */
    private takeOn(): Uint8Array<ArrayBuffer> | null {
        const taking = this.takings[0];
        if (!taking) return null;
        const { node, number, name, held, done } = taking;
        const now = this.heldSound(node, number);
        // Recorded over or taken away meanwhile: what came is let go.
        const same = now !== null && sameSound(now, held);
        const frames = same ? Math.min(PIECE, held.frames - done) : 0;
        taking.done += frames;
        const last = taking.done >= held.frames;
        if (last || !same) this.takings.shift();
        const head = encodeUtf8(`${node} ${name} ${held.channels} ${held.rate} ${!same ? 'gone' : last ? 'end' : 'more'} ${number}\n`);
        const piece = new Uint8Array(head.length + frames * held.channels * 4);
        piece.set(head);
        const width = held.channels * 4;
        const from = held.at + done * width;
        piece.set(held.kind.views().bytes.subarray(from, from + frames * width), head.length);
        // Where it holds nothing, what lies there is older sound.
        for (let i = 0; i < frames; i++) {
            const into = (done + i + held.frames - (held.from % held.frames)) % held.frames;
            if (into >= held.held) piece.fill(0, head.length + i * width, head.length + (i + 1) * width);
        }
        return piece;
    }

    /** A photo file the patch reads that is not decoded yet, once. */
    photoWanted(): Uint8Array<ArrayBuffer> | null {
        const answer = this.say('photo');
        return answer === 'ok' && this.wasm.oj_bytes_len() ? this.bytesView().slice() : null;
    }

    /** The picture of the photo last wanted, four bytes a pixel, and what was read; or why there is none. */
    photoRead(read: Photo): string {
        if ('why' in read) return this.askWithBody('photo unreadable', encodeUtf8(read.why));
        return this.askWithBody(`photo ${read.width} ${read.height} ${read.said}`, read.rgba);
    }

    /** What the `video.in` nodes want of the page's cameras: a line each, the same until one changes. */
    cameras(): string {
        return this.say('cameras');
    }

    /** A frame for a `video.in` node, or what comes in. One that is gone takes nothing. */
    cameraGave(node: string, gave: { width: number; height: number; rgba: Uint8Array } | string): string {
        if (typeof gave === 'string') return this.askWithBody(`camera ${node} said`, encodeUtf8(gave));
        return this.askWithBody(`camera ${node} ${gave.width} ${gave.height}`, gave.rgba);
    }

    private message(at: number): Uint8Array<ArrayBuffer> | null {
        const length = this.wasm.oj_message_len();
        return length ? this.at(at, length).slice() : null;
    }

    private write(bytes: Uint8Array): void {
        this.at(this.wasm.oj_request(bytes.length), bytes.length).set(bytes);
    }

    /** Do what the engine says until it says nothing more. */
    private run(): void {
        const wasm = this.wasm;
        for (let at = wasm.oj_next(); at; at = wasm.oj_next()) {
            // A todo is six aligned words (`run.rs`); the sixth of a call is the rate as an `f32`.
            const mine = this.engineViews();
            const word = at >>> 2;
            const what = mine.words[word]!, k = mine.words[word + 1]!, a = mine.words[word + 2]!, b = mine.words[word + 3]!, len = mine.words[word + 4]!;
            const kind = this.kinds[k];
            if (!kind) {
                wasm.oj_failed(1);
                continue;
            }
            try {
                if (what === CALL) {
                    kind.exports.oj_process(a, b, len, mine.floats[word + 5]!);
                    continue;
                }
                const short = a + len - kind.exports.memory.buffer.byteLength;
                if (short > 0 && what === READ) {
                    wasm.oj_failed(3);
                    continue;
                }
                // Memory that is new is zeros: a looper's 32 MiB are not filled again, which takes longer than a block lasts.
                const old = kind.exports.memory.buffer.byteLength;
                if (short > 0) kind.exports.memory.grow(Math.ceil(short / 65536));
                if (what === ZERO) kind.views().bytes.fill(0, a, Math.min(a + len, old));
                else if (kind.copier) {
                    if (what === WRITE) kind.copier.give(b, a, len);
                    else kind.copier.take(a, b, len);
                } else if (what === WRITE) copy(mine, b, kind.views(), a, len);
                else copy(kind.views(), a, mine, b, len);
            } catch {
                // The kind failed while it ran, or its memory would not grow.
                wasm.oj_failed(what === CALL ? 1 : 2);
            }
        }
    }

    /** The engine's memory, seen as bytes and as words; made again once it grew. */
    private engineViews(): Views {
        const buffer = this.wasm.memory.buffer;
        if (this.mine.bytes.buffer !== buffer) this.mine = viewsOf(buffer);
        return this.mine;
    }
}

/** What a block gave the `audio.out` nodes: for each frame one sample per channel. */
export interface Heard {
    samples: Float32Array;
    channels: number;
}

/** One memory seen as bytes, as words and as floats, over the buffer it has now. */
interface Views {
    bytes: Uint8Array;
    words: Uint32Array;
    floats: Float32Array;
}

function viewsOf(buffer: ArrayBuffer): Views {
    const words = buffer.byteLength >>> 2;
    return { bytes: new Uint8Array(buffer), words: new Uint32Array(buffer, 0, words), floats: new Float32Array(buffer, 0, words) };
}

/**
 * A module that holds two memories at once and copies between them with one
 * instruction, `memory.copy`: two to four times as fast as a loop in the page,
 * and it makes nothing. `give` copies from the first into the second, `take`
 * the other way; both are told from where, to where and how many bytes, and
 * trap when a place is outside.
 *
 * ```wat
 * (module
 *   (import "m" "a" (memory $a 0)) (import "m" "b" (memory $b 0))
 *   (func (export "give") (param $from i32) (param $to i32) (param $len i32)
 *     (memory.copy $b $a (local.get $to) (local.get $from) (local.get $len)))
 *   (func (export "take") (param $from i32) (param $to i32) (param $len i32)
 *     (memory.copy $a $b (local.get $to) (local.get $from) (local.get $len))))
 * ```
 */
const COPIER = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, // the head of every module
    1, 7, 1, 0x60, 3, 0x7f, 0x7f, 0x7f, 0, // a function of three i32
    2, 15, 2, 1, 0x6d, 1, 0x61, 2, 0, 0, 1, 0x6d, 1, 0x62, 2, 0, 0, // the memories m.a and m.b
    3, 3, 2, 0, 0, // two such functions
    7, 15, 2, 4, 0x67, 0x69, 0x76, 0x65, 0, 0, 4, 0x74, 0x61, 0x6b, 0x65, 0, 1, // give, take
    10, 27, 2,
    12, 0, 0x20, 1, 0x20, 0, 0x20, 2, 0xfc, 10, 1, 0, 0x0b, // memory.copy b <- a
    12, 0, 0x20, 1, 0x20, 0, 0x20, 2, 0xfc, 10, 0, 1, 0x0b, // memory.copy a <- b
]);

interface Copier {
    give(from: number, to: number, len: number): void;
    take(from: number, to: number, len: number): void;
}

/** The copier's module, or null in a browser whose modules hold one memory only (Safari, as of version 27): there {@link copy} does it. */
const copierModule = WebAssembly.validate(COPIER) ? new WebAssembly.Module(COPIER) : null;

/** An instance of a kind's module: its exports, the copier to and from the engine's memory, and the views into its own, made again once it grew. */
class RunningKind {
    readonly exports: KindExports;
    readonly copier: Copier | null;
    private seen: Views;

    constructor(module: WebAssembly.Module, copier: WebAssembly.Module | null, engine: WebAssembly.Memory) {
        const exports = new WebAssembly.Instance(module).exports as unknown as KindExports;
        if (!(exports.memory instanceof WebAssembly.Memory) || typeof exports.oj_process !== 'function' || typeof exports.oj_state_bytes !== 'function') {
            throw new Error('it is not a kind: it lacks memory, oj_process or oj_state_bytes');
        }
        this.exports = exports;
        this.copier = copier && (new WebAssembly.Instance(copier, { m: { a: engine, b: exports.memory } }).exports as unknown as Copier);
        this.seen = viewsOf(exports.memory.buffer);
    }

    views(): Views {
        const buffer = this.exports.memory.buffer;
        if (this.seen.bytes.buffer !== buffer) this.seen = viewsOf(buffer);
        return this.seen;
    }
}

/**
 * A kind's module, compiled, with an instance once a node of it runs. Each
 * instance has a memory, and Chromium has room for about 125 in a page: one
 * for every kind that ships would leave too few for the pictures and for an
 * export. An instance is made in a small part of the time a block has.
 */
class LoadedKind {
    readonly size: ModuleSize;
    private instance: RunningKind | null = null;
    private readonly make: () => RunningKind;

    /** Without `size` an instance is made now, to ask it. */
    constructor(module: WebAssembly.Module, copier: WebAssembly.Module | null, engine: WebAssembly.Memory, size?: ModuleSize) {
        this.make = () => new RunningKind(module, copier, engine);
        this.size = size ?? { memory: this.exports.memory.buffer.byteLength, state: this.exports.oj_state_bytes() };
    }

    private get running(): RunningKind {
        return (this.instance ??= this.make());
    }

    get exports(): KindExports {
        return this.running.exports;
    }

    get copier(): Copier | null {
        return this.running.copier;
    }

    views(): Views {
        return this.running.views();
    }
}

/**
 * Copy `len` bytes between two memories with no view made for it: word by
 * word when both places and the length are whole words (a node's ports and
 * outputs are), else byte by byte.
 */
function copy(from: Views, at: number, to: Views, into: number, len: number): void {
    // As a view out of a memory would: a place out of it is a failed copy, not a short one.
    if (at + len > from.bytes.length || into + len > to.bytes.length) throw new RangeError('out of the memory');
    // A picture: a view made for it costs nothing beside its bytes.
    if (len > 4096) {
        to.bytes.set(from.bytes.subarray(at, at + len), into);
        return;
    }
    if (((at | into | len) & 3) === 0) {
        const source = from.words, target = to.words;
        const a = at >>> 2, b = into >>> 2, n = len >>> 2;
        for (let i = 0; i < n; i++) target[b + i] = source[a + i]!;
        return;
    }
    const source = from.bytes, target = to.bytes;
    for (let i = 0; i < len; i++) target[into + i] = source[at + i]!;
}

/** The `why` lines of an answer. */
export function reasons(answer: string): string[] {
    return answer.split('\n').filter((line) => line.startsWith('why ')).map((line) => line.slice(4));
}

/** The engine's `kinds` answer for these kinds, from an engine of its own: only their manifests and the patches inside are loaded, no module runs. */
export function kindsAnswer(engine: ArrayBuffer, kinds: readonly WebKind[]): string {
    const asked = new WebEngine(engine);
    asked.loadKinds(kinds.map(({ id, manifest, inside }) => ({ id, manifest, ...(inside !== undefined ? { inside } : {}) })));
    return asked.say('kinds');
}

/**
 * The kinds with the modules one of a page's two engines runs
 * (`core/oj-web/src/split.rs`): no kind with a picture runs with the sound,
 * and none with a stream or events runs with the pictures.
 */
export function modulesFor(kinds: readonly WebKind[], half: 'sound' | 'pictures'): WebKind[] {
    const others = half === 'sound' ? /^(in|out)\s+\S+\s+value\s+picture\b/m : /^(in|out)\s+\S+\s+(stream|event)\b/m;
    return kinds.map((kind) => (others.test(kind.manifest) ? { ...kind, module: undefined } : kind));
}

/** What a {@link GuardedEngine} runs: a {@link WebEngine}, or a stand-in in tests. */
export interface RunsBlocks {
    say(text: string): string;
    give(hash: string, bytes: Uint8Array): string;
    givePiece(hash: string, size: number, offset: number, piece: Uint8Array): string;
    giveSound(hash: string, sound: DecodedSound, offset?: number, length?: number): string;
    unplayable(hash: string, why: string): string;
    giveSong(hash: string, news: SongNews): string;
    pixels(): Uint8Array;
    asks(): Uint8Array<ArrayBuffer> | null;
    made(): Uint8Array<ArrayBuffer> | null;
    sent(): Uint8Array<ArrayBuffer> | null;
    takeSound(node: string, number: number): string;
    take(given: Uint8Array): void;
    block(frames: number, input?: readonly Float32Array[]): Heard;
}

const NO_PIXELS = new Uint8Array(0);

/**
 * An engine that stops for good the first time it throws. A WebAssembly
 * trap (a panic in `oj-web`, built with `panic = "abort"`) leaves the
 * module's state half done, so nothing more is asked of it: every request
 * after that is refused with why, every block is silence, and `stopped` says
 * so once, for the page to show `No engine` and answer whoever waits.
 */
export class GuardedEngine implements Required<Engine> {
    /** Why the engine stopped, once it did. */
    why: string | null = null;
    private readonly engine: RunsBlocks;
    private readonly stopped: (why: string) => void;

    constructor(engine: RunsBlocks, stopped: (why: string) => void) {
        this.engine = engine;
        this.stopped = stopped;
    }

    say(text: string): string {
        return this.guard(() => this.engine.say(text));
    }

    give(hash: string, bytes: Uint8Array): string {
        return this.guard(() => this.engine.give(hash, bytes));
    }

    /** A piece of those bytes. */
    givePiece(hash: string, size: number, offset: number, piece: Uint8Array): string {
        return this.guard(() => this.engine.givePiece(hash, size, offset, piece));
    }

    /** A sound of the song, decoded off the audio thread (`sound <hash> <rate> <channels> <size> <offset>`). */
    giveSound(hash: string, sound: DecodedSound, offset?: number, length?: number): string {
        return this.guard(() => this.engine.giveSound(hash, sound, offset, length));
    }

    /** A sound of the song that could not be decoded, said once. */
    unplayable(hash: string, why: string): string {
        return this.guard(() => this.engine.unplayable(hash, why));
    }

    /** What was read of a song a player plays. */
    giveSong(hash: string, news: SongNews): string {
        return this.guard(() => this.engine.giveSong(hash, news));
    }

    /** The pixels the last `pixels` request held, good until the next call; none once the engine stopped. */
    pixels(): Uint8Array {
        if (this.why !== null) return NO_PIXELS;
        try {
            return this.engine.pixels();
        } catch (error) {
            this.stop(error);
            return NO_PIXELS;
        }
    }

    /** Hand over a sound a node holds, a piece after each block. */
    takeSound(node: string, number: number): string {
        return this.guard(() => this.engine.takeSound(node, number));
    }

    /** The ticks due for the engine that makes the pictures, or null. */
    asks(): Uint8Array<ArrayBuffer> | null {
        return this.message(() => this.engine.asks());
    }

    /** The next piece of sound a node handed over, or null. */
    made(): Uint8Array<ArrayBuffer> | null {
        return this.message(() => this.engine.made());
    }

    /** What `midi.out` nodes said in the last block, or null. */
    sent(): Uint8Array<ArrayBuffer> | null {
        return this.message(() => this.engine.sent());
    }

    private message(ask: () => Uint8Array<ArrayBuffer> | null): Uint8Array<ArrayBuffer> | null {
        if (this.why !== null) return null;
        try {
            return ask();
        } catch (error) {
            this.stop(error);
            return null;
        }
    }

    /** Take what the engine that makes the pictures gave. */
    take(given: Uint8Array): void {
        this.guard(() => {
            this.engine.take(given);
            return 'ok';
        });
    }

    /** One block, or null once the engine stopped (the page plays silence). */
    block(frames: number, input?: readonly Float32Array[]): Heard | null {
        if (this.why !== null) return null;
        try {
            return this.engine.block(frames, input);
        } catch (error) {
            this.stop(error);
            return null;
        }
    }

    /** Stop for good, with why. Said once. */
    stop(error: unknown): void {
        if (this.why !== null) return;
        this.why = `the engine in this page stopped: ${error instanceof Error ? error.message : String(error)}`;
        try {
            this.stopped(this.why);
        } catch (failed) {
            // The answer stays why the engine stopped; a listener that failed is said apart.
            console.error('the engine in this page stopped, and saying so failed:', failed);
        }
    }

    private guard(run: () => string): string {
        if (this.why === null) {
            try {
                return run();
            } catch (error) {
                this.stop(error);
            }
        }
        return `why ${this.why}\nrefused`;
    }
}
