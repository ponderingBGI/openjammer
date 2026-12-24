import { afterEach, describe, expect, it } from 'vitest';
import type { CoreAnswer, CoreScan, CoreSession } from '../CoreSession';
import { useCoreRuntime } from '../coreRuntime';
import { attachCorePlugins, dropParam, FACE_FIRST, pinParam, pluginFaceParams, readParams, savePluginStates, scanPlugins, unpinParam, useCorePlugins } from '../corePlugins';
import type { CoreParam } from '../CoreSession';
import { docFromLines } from '../protocol';
import type { Kind } from '../protocol';

const param = (name: string) => ({ name, flow: 'value' as const, type: 'number' as const, default: 0, min: 0, max: 1 });

/** A plugin kind with 40 parameter ports, its sound and its plumbing. */
const kind: Kind = {
    id: 'clap.test.many',
    in: [
        { name: 'audio', flow: 'stream', type: 'audio' },
        ...Array.from({ length: 40 }, (_, i) => param(`level_${i + 1}`)),
        param('ramp'),
        { name: 'more', flow: 'value', type: 'text' },
        { name: 'state', flow: 'value', type: 'bytes' },
    ],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    plugin: { id: 'test.many', name: 'Test Many', vendor: 'Openjammer', format: 'clap', instrument: false, installed: true },
} as unknown as Kind;

afterEach(() => useCorePlugins.setState({ pinned: {}, dropped: {} }));

describe('a plugin node\'s face', () => {
    it('shows its first parameters, never its plumbing', () => {
        const face = pluginFaceParams(kind, [], {});
        expect([...face]).toEqual(Array.from({ length: FACE_FIRST }, (_, i) => `level_${i + 1}`));
    });

    it('has no dial for the pedal and the wheels of a keyboard, where the plugin is played', () => {
        const hands = ['pedal', 'bend', 'wheel'].map(param);
        expect([...pluginFaceParams({ ...kind, in: [...hands, ...kind.in] }, [], { bend: 'keys.bend' })].slice(0, 3)).toEqual(['pedal', 'bend', 'wheel']);
        const played = { ...kind, in: [{ name: 'notes', flow: 'event', type: 'note' }, ...hands, ...kind.in] } as Kind;
        expect([...pluginFaceParams(played, [], { bend: 'keys.bend' })]).toEqual(Array.from({ length: FACE_FIRST }, (_, i) => `level_${i + 1}`));
    });

    it('adds every parameter the patch sets, a wire drives, or a person put there', () => {
        const face = pluginFaceParams(kind, ['level_20', 'ramp', 'state'], { level_30: 'lfo.value' }, ['level_35', 'gone']);
        expect(face.size).toBe(FACE_FIRST + 3);
        expect([...face].slice(FACE_FIRST)).toEqual(['level_20', 'level_30', 'level_35']);
    });

    it('keeps what is pinned per node, once each, until taken off', () => {
        pinParam('m', 'level_12');
        pinParam('m', 'level_12');
        pinParam('m', 'level_13');
        expect(useCorePlugins.getState().pinned).toEqual({ m: ['level_12', 'level_13'] });
        unpinParam('m', 'level_12');
        unpinParam('m', 'level_13');
        expect(useCorePlugins.getState().pinned).toEqual({});
    });

    it('leaves out a first parameter taken off by hand, unless the patch sets or a wire drives it', () => {
        const face = pluginFaceParams(kind, ['level_2'], { level_3: 'lfo.value' }, [], ['level_1', 'level_2', 'level_3', 'level_20']);
        expect([...face]).toEqual(['level_4', 'level_5', 'level_6', 'level_2', 'level_3']);
    });

    it('takes a port off and puts it back, each undoing the other', () => {
        pinParam('m', 'level_12');
        dropParam('m', 'level_12');
        dropParam('m', 'level_1');
        expect(useCorePlugins.getState()).toMatchObject({ pinned: {}, dropped: { m: ['level_12', 'level_1'] } });
        pinParam('m', 'level_1');
        expect(useCorePlugins.getState()).toMatchObject({ pinned: { m: ['level_1'] }, dropped: { m: ['level_12'] } });
        // A port hidden is no longer pinned, and not taken off either.
        unpinParam('m', 'level_1');
        expect(useCorePlugins.getState()).toMatchObject({ pinned: {}, dropped: { m: ['level_12'] } });
    });
});

describe('a look for plugins', () => {
    it('runs again after the one it was asked for beside, and only then is it over', async () => {
        const asked: (string | undefined)[] = [];
        let running = true;
        let said = (_: CoreScan) => {};
        const session = {
            on: (what: string, listener: (result: CoreScan) => void) => {
                if (what === 'scanned') said = listener;
                return () => {};
            },
            scan: async (retry?: string) => {
                asked.push(retry);
                const ok = !running;
                running = true;
                return ok ? { ok, lines: [], reasons: [] } : { ok, lines: [], reasons: ['a scan is running: its `scanned` line says when it is done'] };
            },
        } as unknown as CoreSession;
        const scanned = (kinds: number) => {
            running = false;
            said({ ok: true, kinds, probed: 0, known: kinds, leftOut: [] });
        };
        const stop = attachCorePlugins(session);
        expect(await scanPlugins('all', session)).toBe(false);
        // One that asks for less forgets nothing.
        expect(await scanPlugins(undefined, session)).toBe(false);
        scanned(1);
        expect(useCorePlugins.getState().scan).toMatchObject({ running: true, result: { kinds: 1 } });
        expect(asked).toEqual(['all', undefined, 'all']);
        await Promise.resolve();
        scanned(2);
        expect(useCorePlugins.getState().scan).toMatchObject({ running: false, result: { kinds: 2 } });
        expect(asked).toHaveLength(3);
        stop();
    });
});

/** A session with plugin nodes a, b and c, whose `save` answers come from `answer`. */
function bind(answer: (node: string) => Promise<CoreAnswer>, status = 'live') {
    const asked: string[] = [];
    const session = {
        status,
        patch: docFromLines(['node a clap.test.many', 'node b clap.test.many', 'node osc audio.sine', 'node c clap.test.many']),
        kinds: new Map([[kind.id, kind]]),
        request: (line: string) => {
            asked.push(line);
            return answer(line.split(' ')[1]!);
        },
    };
    useCoreRuntime.setState({ binding: { session } as never, status: status as never });
    return asked;
}

describe('saving the plugins\' states', () => {
    afterEach(() => useCoreRuntime.setState({ binding: null, status: 'idle' }));

    it('says every node left as not saved when the connection ends partway', async () => {
        const asked = bind(async (node) => (node === 'a' ? { ok: true, lines: [], reasons: [] } : { ok: false, lines: [], reasons: [], gone: true }));
        const result = await savePluginStates();
        expect(asked).toEqual(['save a', 'save b']);
        expect(result.saved).toEqual(['a']);
        expect(result.failed.map((f) => f.node)).toEqual(['b', 'c']);
        expect(result.failed[0]!.why).toMatch(/connection to the engine ended/);
        expect(result.unreachable).toBeUndefined();
    });

    it('says a plugin whose save got no answer in time as not saved, and goes on', async () => {
        bind((node) => (node === 'b' ? new Promise<CoreAnswer>(() => {}) : Promise.resolve({ ok: true, lines: [], reasons: [] })));
        const result = await savePluginStates(20);
        expect(result.saved).toEqual(['a', 'c']);
        expect(result.failed).toEqual([{ node: 'b', why: 'the engine did not answer in 1 s' }]);
    });

    it('is not a save at all without an engine to ask', async () => {
        const asked = bind(async () => ({ ok: true, lines: [], reasons: [] }), 'connecting');
        expect(await savePluginStates()).toEqual({ saved: [], failed: [], unreachable: true });
        expect(asked).toEqual([]);
        useCoreRuntime.setState({ binding: null });
        expect((await savePluginStates()).unreachable).toBe(true);
    });
});

describe('reading a plugin node\'s parameters', () => {
    it('keeps nothing that arrives after its session was let go of', async () => {
        let listed: (params: CoreParam[]) => void = () => {};
        const session = { on: () => () => {}, params: () => new Promise<CoreParam[]>((resolve) => (listed = resolve)) };
        const detach = attachCorePlugins(session as never);
        const reading = readParams('m', session as never);
        detach();
        listed([{ index: 0, name: 'level_1', port: true }]);
        expect(await reading).toBeNull();
        expect(useCorePlugins.getState().params).toEqual({});
    });
});
