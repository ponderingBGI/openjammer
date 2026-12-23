/** What an agent reads of one node: the engine's lines about that node and no other. */

import { beforeEach, describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { useCoreLive } from '../../../core/coreLiveStore';
import { docFromLines, type Kind } from '../../../core/protocol';
import { useLogStore } from '../../../store/logStore';
import { lookAtNode, unseen } from '../listen';

const patch = docFromLines(['node out audio.out', 'node synth audio.sine']);
const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const binding = {
    model: () => ({ kinds, patch, layout: docFromLines([]) }),
    session: { patch, watched: new Set(['out.peak_left', 'out.peak_right']), values: new Map() },
} as unknown as CoreGraphBinding;

describe('the engine\'s lines about a node', () => {
    beforeEach(() => useLogStore.getState().clear());

    it('are the lines that name the node as a whole word, not those that hold its id inside another', async () => {
        const log = useLogStore.getState();
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'the plugin host hit a timeout: no output, without sound' });
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'problem out.audio stopped' });
        const result = await lookAtNode(binding, 'out');
        expect((result.data as { recentLogs: Array<{ message: string }> }).recentLogs.map((l) => l.message)).toEqual(['problem out.audio stopped']);
        log.clear();
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'the plugin host hit a timeout: no output, without sound' });
        const quiet = await lookAtNode(binding, 'out');
        expect(quiet.data).toMatchObject({ failed: false, recentLogs: [] });
    });

    it('go by the node a line says it is about, before its words', async () => {
        const log = useLogStore.getState();
        log.append({ level: 'Error', source: 'Engine', scope: 'core', message: 'stopped: timed out', fields: { node: 'synth' } });
        const other = await lookAtNode(binding, 'out');
        expect((other.data as { recentLogs: unknown[] }).recentLogs).toEqual([]);
        const own = await lookAtNode(binding, 'synth');
        expect((own.data as { recentLogs: Array<{ message: string }> }).recentLogs.map((l) => l.message)).toEqual(['stopped: timed out']);
    });
});

describe('whether a picture is seen', () => {
    const screen = docFromLines(['node fill picture.fill', 'node screen picture.out', 'node bare picture.out', 'wire fill.picture -> screen.picture']);
    const answering = (answer: { ok: boolean; lines: Array<{ head: string; rest: string }>; reasons: string[] }) =>
        ({ model: () => ({ kinds, patch: screen, layout: docFromLines([]) }), session: { patch: screen, request: async () => answer } }) as unknown as CoreGraphBinding;

    it('is what the engine can show of it, at the node that makes it and at the screen', async () => {
        const shown = answering({ ok: true, lines: [{ head: 'pixels', rest: 'fill.picture 8x8 AAAA' }], reasons: [] });
        for (const id of ['fill', 'screen']) expect((await lookAtNode(shown, id)).summary).toBe(`${id} shows a picture.`);
        expect((await lookAtNode(shown, 'bare')).summary).toContain('no picture is wired to it');
        expect(await unseen(shown, ['fill', 'screen', 'bare'])).toBe('');
        const refused = answering({ ok: false, lines: [], reasons: ['not in a page'] });
        expect((await lookAtNode(refused, 'screen')).summary).toContain('empty frame: not in a page');
        expect(await unseen(refused, ['fill', 'screen', 'bare'])).toContain('screen shows no picture here');
    });
});

describe('how loud a node is', () => {
    const loud = { ...binding, session: { ...binding.session, values: new Map([['out.peak_left', '0.4']]) } } as unknown as CoreGraphBinding;
    const heard = async () => (await lookAtNode(loud, 'out')).summary;

    it('is what its meters say, and nothing while the sound is stopped, where they stand still', async () => {
        const before = useCoreLive.getState().audio;
        expect(await heard()).toContain('making sound');
        useCoreLive.setState({ audio: { muted: true } as never });
        expect(await heard()).toContain('The sound is stopped');
        useCoreLive.setState({ audio: before });
    });
});
