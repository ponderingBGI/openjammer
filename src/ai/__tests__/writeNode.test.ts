/**
 * `write_node`'s wait for the engine's verdict, against a session whose
 * `kinds` answers the test gives: it says "Written" only for the version it
 * wrote (the answer's `"texts"` hash of the two texts), and the whole call is
 * bound by one deadline, a `kinds` ask that never comes back included.
 */

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { heardFailure, resetCoreWritten, useCoreWritten } from '../../core/coreWritten';

// The same hash, made at once: the page's (WebCrypto) runs on the real clock,
// which a loaded machine lets the fake one run ahead of. `coreWritten.test.tsx`
// holds the page's hash to `sha256sum`.
vi.mock('../../core/coreWritten', async (original) => ({
    ...(await original<typeof import('../../core/coreWritten')>()),
    textsHash: async (ports: string, source: string) => createHash('sha256').update(`${ports}\0${source}`).digest('hex'),
}));
const textsHash = async (ports: string, source: string) => createHash('sha256').update(`${ports}\0${source}`).digest('hex');
import type { Kind } from '../../core/protocol';
import { _resetCoreToolRuns, applyCoreToolCall, WRITE_VERDICT_MS, WRITTEN } from '../coreTools';
import type { AgentToolCall } from '../types';

const ARGS = { name: 'half', ports: 'in audio stream\nout audio stream fail=bypass', source: 'audio = audio * 0.5 +\n' };
const PORTS = 'kind made.half\nin audio stream\nout audio stream fail=bypass\n';

const half = (more: Partial<Kind>): Kind => ({
    id: 'made.half',
    dir: null,
    in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    written: true,
    allowed: false,
    ...more,
} as Kind);

/** A session that answers `kinds` with what `answer` gives for the n-th ask, and counts its listeners. */
function fake(answer: (n: number) => Promise<Map<string, Kind> | null>, more: { nodes?: Map<string, { kind: string }>; applyEdit?: (...args: never[]) => unknown } = {}) {
    const listeners = new Set<unknown>();
    let asks = 0;
    const applyEdit = vi.fn(more.applyEdit ?? (async () => ({ ok: true, lines: [], undo: [], reasons: [] })));
    const session = {
        on: (_event: string, fn: unknown) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        loadKinds: () => answer(asks++),
    };
    const binding = {
        session,
        model: () => ({ patch: { nodes: more.nodes ?? new Map(), wires: new Map() }, layout: { nodes: new Map(), wires: new Map() }, kinds: new Map([['made.half', half({})]]) }),
        applyEdit,
    } as unknown as CoreGraphBinding;
    return { binding, listeners, applyEdit, asks: () => asks };
}

/** Let time pass on the fake clock, a step at a time. */
async function pass(ms: number) {
    for (let at = 0; at < ms; at += 50) {
        await vi.advanceTimersByTimeAsync(50);
        await new Promise((resolve) => setImmediate(resolve));
    }
}

const call = (binding: CoreGraphBinding) => applyCoreToolCall({ name: 'write_node', args: ARGS } as AgentToolCall, binding);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
        core: { invoke: async () => null },
        event: { listen: async () => () => {} },
    };
    resetCoreWritten();
    _resetCoreToolRuns();
});

afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

describe('write_node waits for the version it wrote', () => {
    it('is not "Written" while the engine still answers with the version before, however long it builds the same ports', async () => {
        const want = await textsHash(PORTS, ARGS.source);
        // The version before builds and has the same ports; then the one written, which does not build.
        const engine = fake(async (n) => new Map([['made.half', n < 8 ? half({ texts: 'f'.repeat(64) }) : half({ texts: want, problem: 'kind.sig line 1, column 22: a number, a name or \'(\' comes here, not the end of the line' })]]));
        const result = call(engine.binding);
        await pass(4_000);
        expect(await result).toMatchObject({ ok: false, summary: expect.stringMatching(/^write_node: made\.half does not build: kind\.sig line 1, column 22: /), data: { error: { line: 1, column: 22 } } });
        expect(engine.applyEdit).not.toHaveBeenCalled();
        expect(engine.asks()).toBe(9);
    });

    it('says the engine has not taken it when only the version before is ever answered', async () => {
        const engine = fake(async () => new Map([['made.half', half({ texts: 'f'.repeat(64) })]]));
        const result = call(engine.binding);
        await pass(WRITE_VERDICT_MS + 500);
        const said = await result;
        expect(said.ok).toBe(false);
        expect(said.summary).not.toBe(WRITTEN);
        expect(said.summary).toMatch(/has not taken it within 6 s/);
        expect(engine.applyEdit).not.toHaveBeenCalled();
    });
});

describe('write_node is bound by one deadline', () => {
    it('answers by the deadline while a kinds ask hangs, lets go of its listeners, and places nothing when the answer comes late', async () => {
        let late: (kinds: Map<string, Kind>) => void = () => {};
        const engine = fake(() => new Promise((resolve) => {
            late = resolve;
        }));
        const started = Date.now();
        let answered = 0;
        const result = call(engine.binding).then((said) => {
            answered = Date.now() - started;
            return said;
        });
        await pass(WRITE_VERDICT_MS + 500);
        const said = await result;
        expect(said).toMatchObject({ ok: false, summary: expect.stringMatching(/has not taken it within 6 s/) });
        expect(answered).toBeLessThanOrEqual(WRITE_VERDICT_MS + 50);
        expect(engine.listeners.size).toBe(0);
        // The engine answers at last, with this very version, building: still nothing is placed.
        late(new Map([['made.half', half({ texts: await textsHash(PORTS, ARGS.source) })]]));
        await pass(1_000);
        expect(engine.applyEdit).not.toHaveBeenCalled();
    });

    it('runs two calls for one kind one after the other, the second within the same deadline', async () => {
        const want = await textsHash(PORTS, ARGS.source);
        let hold: () => void = () => {};
        const held = new Promise<void>((resolve) => {
            hold = resolve;
        });
        let asking = 0;
        let most = 0;
        const engine = fake(async () => {
            asking++;
            most = Math.max(most, asking);
            await held;
            asking--;
            return new Map([['made.half', half({ texts: want, problem: 'kind.sig line 1, column 22: nope' })]]);
        });
        const first = call(engine.binding);
        const second = call(engine.binding);
        await pass(1_000);
        // The second has not asked anything while the first waits.
        expect(engine.asks()).toBe(1);
        hold();
        await pass(1_000);
        expect(await first).toMatchObject({ ok: false, summary: expect.stringMatching(/does not build/) });
        expect(await second).toMatchObject({ ok: false, summary: expect.stringMatching(/does not build/) });
        expect(most).toBe(1);
        expect(engine.asks()).toBe(2);
    });
});

describe('write_node lets go of what was said of the version before', () => {
    it('forgets the stop of a node of the kind, as the editor\'s save does', async () => {
        const want = await textsHash(PORTS, ARGS.source);
        const engine = fake(async () => new Map([['made.half', half({ texts: want })]]), { nodes: new Map([['w', { kind: 'made.half' }]]) });
        heardFailure("node 'w' was silenced: it ran for longer than the 0.005 s one run may take");
        const result = call(engine.binding);
        await pass(1_000);
        expect(await result).toMatchObject({ ok: true, summary: WRITTEN, data: { placed: false } });
        expect(useCoreWritten.getState().stopped.has('w')).toBe(false);
    });
});

describe('write_node places its node within the deadline', () => {
    /** An edit queue whose turn comes when the test says, and whose answer never comes. */
    function stuck() {
        let build: ((model: unknown, claimed: ReadonlySet<string>) => string[] | null) | null = null;
        const applyEdit = (asked: typeof build) => {
            build = asked;
            return new Promise(() => {});
        };
        return { applyEdit, turn: (model: unknown) => build!(model, new Set()) };
    }

    it('says the node may or may not be there when it was asked for and no answer came by the deadline', async () => {
        const want = await textsHash(PORTS, ARGS.source);
        const queue = stuck();
        const engine = fake(async () => new Map([['made.half', half({ texts: want })]]), { applyEdit: queue.applyEdit as never });
        const started = Date.now();
        let answered = 0;
        const result = call(engine.binding).then((said) => {
            answered = Date.now() - started;
            return said;
        });
        await pass(500);
        expect(engine.applyEdit).toHaveBeenCalledTimes(1);
        // Its turn comes at once: the add goes to the engine, which never answers.
        expect(queue.turn(engine.binding.model())).toEqual([expect.stringMatching(/^node \S+ made\.half/)]);
        await pass(WRITE_VERDICT_MS);
        expect(await result).toMatchObject({ ok: false, summary: expect.stringMatching(/may or may not be in the patch/), data: { unknown: true } });
        expect(answered).toBeLessThanOrEqual(WRITE_VERDICT_MS + 50);
    });

    it('does not ask for the node once the deadline passed while it waited its turn', async () => {
        const want = await textsHash(PORTS, ARGS.source);
        const queue = stuck();
        const engine = fake(async () => new Map([['made.half', half({ texts: want })]]), { applyEdit: queue.applyEdit as never });
        const result = call(engine.binding);
        await pass(WRITE_VERDICT_MS + 500);
        expect(await result).toMatchObject({ ok: false, summary: expect.stringMatching(/its node was not placed within 6 s, and will not be/), data: { placed: false } });
        // Its turn comes at last: nothing is asked for.
        expect(queue.turn(engine.binding.model())).toBeNull();
    });
});
