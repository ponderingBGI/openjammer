import { describe, expect, it } from 'vitest';
import { GuardedEngine, type RunsBlocks } from '../webEngine';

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
});
