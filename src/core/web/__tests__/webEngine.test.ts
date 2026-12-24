import { describe, expect, it, vi } from 'vitest';
import { GuardedEngine, WebEngine, type OjWebExports, type RunsBlocks } from '../webEngine';

/** An engine that answers until it is told to trap, as a panic in `oj-web` traps. */
function trapping(): RunsBlocks & { trap: boolean; asked: number } {
    const engine = {
        trap: false,
        asked: 0,
        say(text: string) {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return text === 'patch' ? 'is node out audio.out\nok' : 'ok';
        },
        give() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return 'ok';
        },
        givePiece() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return 'ok';
        },
        giveSound() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return 'ok';
        },
        unplayable() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return 'ok';
        },
        giveSong() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return 'ok';
        },
        pixels() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return new Uint8Array([1, 2, 3, 4]);
        },
        asks() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return new Uint8Array([5]);
        },
        takeSound: () => 'ok',
        made() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return new Uint8Array([6]);
        },
        sent() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return null;
        },
        take() {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
        },
        block(frames: number) {
            engine.asked++;
            if (engine.trap) throw new WebAssembly.RuntimeError('unreachable');
            return { samples: new Float32Array(frames * 2), channels: 2 };
        },
    };
    return engine;
}

describe('GuardedEngine', () => {
    it('passes everything through while the engine runs', () => {
        const stops: string[] = [];
        const guarded = new GuardedEngine(trapping(), (why) => stops.push(why));
        expect(guarded.say('patch')).toBe('is node out audio.out\nok');
        expect(guarded.give('ab', new Uint8Array(1))).toBe('ok');
        expect(guarded.givePiece('ab', 2, 0, new Uint8Array(1))).toBe('ok');
        expect([...guarded.asks()!, ...guarded.made()!]).toEqual([5, 6]);
        expect(guarded.giveSound('ab', { rate: 48000, channels: 1, samples: new Float32Array(4), attacks: new Uint32Array(0) })).toBe('ok');
        expect(guarded.unplayable('ab', 'no sound')).toBe('ok');
        expect([...guarded.pixels()]).toEqual([1, 2, 3, 4]);
        expect(guarded.block(128)?.channels).toBe(2);
        expect(stops).toEqual([]);
        expect(guarded.why).toBeNull();
    });

    it('stops for good at a trap in a block: says it once, then refuses every request and plays silence', () => {
        const engine = trapping();
        const stops: string[] = [];
        const guarded = new GuardedEngine(engine, (why) => stops.push(why));
        engine.trap = true;
        expect(guarded.block(128)).toBeNull();
        expect(stops).toEqual(['the engine in this page stopped: unreachable']);
        // Nothing more is asked of a module whose state a trap left half done.
        engine.trap = false;
        const asked = engine.asked;
        expect(guarded.say('patch')).toBe('why the engine in this page stopped: unreachable\nrefused');
        expect(guarded.give('ab', new Uint8Array(1))).toMatch(/refused$/);
        expect(guarded.giveSound('ab', { rate: 48000, channels: 1, samples: new Float32Array(4), attacks: new Uint32Array(0) })).toMatch(/refused$/);
        expect(guarded.unplayable('ab', 'no sound')).toMatch(/refused$/);
        expect(guarded.pixels()).toHaveLength(0);
        expect(guarded.asks()).toBeNull();
        expect(guarded.made()).toBeNull();
        expect(guarded.block(128)).toBeNull();
        expect(engine.asked).toBe(asked);
        expect(stops).toHaveLength(1);
    });

    it('stops at a trap in a request, and answers that request with why', () => {
        const engine = trapping();
        const stops: string[] = [];
        const guarded = new GuardedEngine(engine, (why) => stops.push(why));
        engine.trap = true;
        expect(guarded.say('set osc.level 0')).toBe('why the engine in this page stopped: unreachable\nrefused');
        expect(stops).toHaveLength(1);
        expect(guarded.block(128)).toBeNull();
    });

    it('keeps its answer when the one told it stopped throws', () => {
        const said = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const first of ['block', 'say'] as const) {
            const engine = trapping();
            const guarded = new GuardedEngine(engine, () => {
                throw new Error('the listener failed');
            });
            engine.trap = true;
            if (first === 'block') expect(guarded.block(128)).toBeNull();
            else expect(guarded.say('patch')).toBe('why the engine in this page stopped: unreachable\nrefused');
            expect(guarded.why).toBe('the engine in this page stopped: unreachable');
        }
        expect(said).toHaveBeenCalledTimes(2);
        said.mockRestore();
    });
});

/**
 * The smallest kind there is: one page of memory, no state, and an
 * `oj_process` that does nothing. Written out byte by byte so the test needs
 * no build.
 */
const NOTHING_KIND = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    // types: () -> i32, (i32 i32 i32 f32) -> ()
    0x01, 0x0c, 0x02, 0x60, 0x00, 0x01, 0x7f, 0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7d, 0x00,
    // functions
    0x03, 0x03, 0x02, 0x00, 0x01,
    // memory: one page
    0x05, 0x03, 0x01, 0x00, 0x01,
    // exports: memory, oj_state_bytes, oj_process
    0x07, 0x28, 0x03,
    0x06, ...[...'memory'].map((c) => c.charCodeAt(0)), 0x02, 0x00,
    0x0e, ...[...'oj_state_bytes'].map((c) => c.charCodeAt(0)), 0x00, 0x00,
    0x0a, ...[...'oj_process'].map((c) => c.charCodeAt(0)), 0x00, 0x01,
    // code: i32.const 0; nothing
    0x0a, 0x09, 0x02, 0x04, 0x00, 0x41, 0x00, 0x0b, 0x02, 0x00, 0x0b,
]).buffer;

const WRITE = 1, CALL = 2, READ = 3, ZERO = 4;
const TODO_AT = 1024, FROM = 2048, BACK = 4096, HEARD = 8192;
const KIND_AT = 512, FAR = 65536 + 256;

/**
 * `oj-web`'s exports, played by hand over a real memory: each block it asks
 * for the todos it was given (six words each, as `run.rs` lays them out),
 * and hears two channels. `growAt` grows the engine's memory while a block
 * runs, as an allocation in `oj-web` may.
 */
function handEngine(todos: number[][]) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const failed: number[] = [];
    let next = 0;
    let frames = 0;
    let words = new Uint32Array(memory.buffer);
    const state = { growAt: -1 };
    const exports: OjWebExports = {
        memory,
        oj_request: () => TODO_AT,
        oj_say: () => {
            new Uint8Array(memory.buffer, TODO_AT, 9).set(new TextEncoder().encode('module 0\n'));
            new Uint8Array(memory.buffer, TODO_AT + 9, 2).set(new TextEncoder().encode('ok'));
            return 11;
        },
        oj_answer: () => TODO_AT,
        oj_input: () => 0,
        oj_run: (n) => {
            frames = n;
            next = 0;
        },
        oj_next: () => {
            if (next === state.growAt) memory.grow(1);
            if (next >= todos.length) return 0;
            // Made only when the memory grew, so what the engine itself makes is all that is counted.
            if (words.buffer !== memory.buffer) words = new Uint32Array(memory.buffer);
            const todo = todos[next++]!;
            for (let i = 0; i < 6; i++) words[TODO_AT / 4 + i] = todo[i]!;
            return TODO_AT;
        },
        oj_failed: (why) => {
            failed.push(why);
        },
        oj_heard: () => HEARD,
        oj_heard_len: () => frames * 2,
        // No request here leaves bytes (a decoded sound does, off the audio thread).
        oj_bytes: () => 0,
        oj_bytes_len: () => 0,
        oj_pixels: () => 0,
        oj_pixels_len: () => 0,
        oj_asks: () => 0,
        oj_tick: () => 0,
        oj_gives: () => 0,
        oj_take: () => {},
        oj_made: () => 0,
        oj_sent: () => 0,
        oj_message_len: () => 0,
    };
    return { exports, memory, failed, state };
}

/** Every typed array made while `run` runs, counted: none may be made on the audio thread. */
function made(run: () => void): number {
    const names = ['Uint8Array', 'Uint32Array', 'Float32Array'] as const;
    const scope = globalThis as unknown as Record<string, unknown>;
    const kept = names.map((name) => scope[name] as new (...args: unknown[]) => object);
    let count = 0;
    names.forEach((name, i) => {
        scope[name] = new Proxy(kept[i]!, {
            construct(target, args) {
                count++;
                return Reflect.construct(target, args);
            },
        });
    });
    try {
        run();
    } finally {
        names.forEach((name, i) => {
            scope[name] = kept[i];
        });
    }
    return count;
}

describe('WebEngine in a memory of more than 2 GB', () => {
    it('finds what lies past 2 GB, whose address the engine gives as a number below 0', () => {
        const at = 0x8000_0000 + TODO_AT, heard = 0x8000_0000 + HEARD;
        const memory = new WebAssembly.Memory({ initial: 0x8000 + 1 });
        const { exports } = handEngine([]);
        let asked = '';
        const engine = new WebEngine({
            ...exports,
            memory,
            oj_request: () => at | 0,
            oj_answer: () => at | 0,
            oj_say: () => {
                asked = new TextDecoder().decode(new Uint8Array(memory.buffer, at, 5));
                return new TextEncoder().encodeInto('heard\nok', new Uint8Array(memory.buffer, at)).written;
            },
            oj_heard: () => heard | 0,
        });
        expect(engine.say('patch')).toBe('heard\nok');
        expect(asked).toBe('patch');
        new Float32Array(memory.buffer, heard, 4).fill(0.5);
        expect([...engine.block(2).samples]).toEqual([0.5, 0.5, 0.5, 0.5]);
    });
});

describe.each([['two memories at once', undefined], ['one memory only, as in Safari', null]])('WebEngine.block on the audio thread, in a browser whose modules hold %s', (_, copier) => {
    const rate = new Float32Array([48000]);
    const rateBits = new Uint32Array(rate.buffer)[0]!;
    const todos = [
        [ZERO, 0, KIND_AT, 0, 64, 0],
        [WRITE, 0, KIND_AT, FROM, 16, 0],
        [WRITE, 0, KIND_AT + 17, FROM + 1, 3, 0],
        [CALL, 0, 0, KIND_AT, 128, rateBits],
        [READ, 0, KIND_AT, BACK, 24, 0],
    ];

    function start() {
        const hand = handEngine(todos);
        const engine = new WebEngine(hand.exports, copier);
        engine.loadModule('nothing', NOTHING_KIND);
        new Uint8Array(hand.memory.buffer, FROM, 20).set(Array.from({ length: 20 }, (_, i) => i + 1));
        new Float32Array(hand.memory.buffer, HEARD, 256).fill(0.25);
        return { ...hand, engine };
    }

    it('copies, zeroes and hears as the todos say', () => {
        const { engine, memory, failed } = start();
        const heard = engine.block(128);
        expect(failed).toEqual([]);
        // Bytes 1..16 went in whole words, 18..20 one by one, and byte 16 of the kind's is still zero.
        expect([...new Uint8Array(memory.buffer, BACK, 24)]).toEqual([...Array.from({ length: 16 }, (_, i) => i + 1), 0, 2, 3, 4, 0, 0, 0, 0]);
        expect(heard.channels).toBe(2);
        expect(heard.samples.length).toBe(256);
        expect(heard.samples[255]).toBe(0.25);
    });

    it('makes an instance of a kind once a node of it runs, when the index said its size', () => {
        const instance = vi.spyOn(WebAssembly, 'Instance');
        try {
            const hand = handEngine(todos);
            const engine = new WebEngine(hand.exports, copier);
            engine.loadModule('nothing', NOTHING_KIND, { memory: 65536, state: 0 });
            expect(instance).not.toHaveBeenCalled();
            engine.block(128);
            const made = instance.mock.calls.length;
            expect(made).toBeGreaterThan(0);
            engine.block(128);
            expect(instance).toHaveBeenCalledTimes(made);
            expect(hand.failed).toEqual([]);
        } finally {
            instance.mockRestore();
        }
    });

    it('zeroes what was there, and not the memory it grows for it, which is zeros', () => {
        const { engine, memory, failed } = start();
        const page = 65536;
        const filled: number[] = [];
        const fill = vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (this: Uint8Array, value, from = 0, to = this.length) {
            filled.push(Math.max(0, to - from));
            for (let i = from; i < to; i++) this[i] = value;
            return this;
        });
        try {
            // From the last eight bytes the kind has into eight pages it has not; then the same again, all of it there.
            const zero = [ZERO, 0, page - 8, 0, 8 * page, 0];
            const ask = (list: number[][]) => {
                todos.splice(0, Infinity, ...list);
                engine.block(128);
            };
            const was = [...todos];
            ask([[WRITE, 0, page - 8, FROM, 8, 0], zero]);
            ask([[WRITE, 0, 8 * page, FROM, 8, 0], zero, [READ, 0, page - 8, BACK, 8, 0], [READ, 0, 8 * page, BACK + 8, 8, 0]]);
            todos.splice(0, Infinity, ...was);
        } finally {
            fill.mockRestore();
        }
        expect(failed).toEqual([]);
        expect(filled).toEqual([8, 8 * page]);
        expect([...new Uint8Array(memory.buffer, BACK, 16)]).toEqual(Array(16).fill(0));
    });

    it('makes nothing per block once running: no view and no answer of its own', () => {
        const { engine } = start();
        const first = engine.block(128);
        let again = first;
        expect(made(() => {
            for (let i = 0; i < 10; i++) again = engine.block(128);
        })).toBe(0);
        expect(again).toBe(first);
    });

    it('sees a memory anew once it grew, in the engine and in a kind', () => {
        const { engine, memory, failed, state } = start();
        engine.block(128);
        // The engine's memory grows mid-block: what comes after is read from the new buffer.
        state.growAt = 2;
        const old = memory.buffer;
        const heard = engine.block(128);
        expect(memory.buffer).not.toBe(old);
        expect(heard.samples.buffer).toBe(memory.buffer);
        expect(heard.samples[0]).toBe(0.25);
        expect(new Uint8Array(memory.buffer, BACK, 4)[3]).toBe(4);
        // A kind's memory grows for a write past its end, and the read back sees it.
        todos.push([WRITE, 0, FAR, FROM, 8, 0], [READ, 0, FAR, BACK + 64, 8, 0]);
        state.growAt = -1;
        engine.block(128);
        expect(failed).toEqual([]);
        expect([...new Uint8Array(memory.buffer, BACK + 64, 8)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        todos.length = 5;
    });

    it('fails a copy out of the engine memory, as a view out of it would', () => {
        const { engine, failed } = start();
        todos.push([READ, 0, KIND_AT, 65536 * 4, 8, 0]);
        engine.block(128);
        todos.length = 5;
        expect(failed).toEqual([2]);
    });
});
