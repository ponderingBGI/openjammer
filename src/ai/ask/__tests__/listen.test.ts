/** What an agent reads of one node: the engine's lines about that node and no other. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { setKeysMode, setKeysModes } from '../../../core/coreKeys';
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

describe('whether the letters of the computer play', () => {
    const keyed = docFromLines(['node keys keys.in', 'node pads keys.in']);
    const at = { model: () => ({ kinds, patch: keyed, layout: docFromLines([]) }), session: { patch: keyed, insides: new Map(), watched: new Set(), values: new Map(), request: async () => ({ ok: true, lines: [], reasons: [] }) } } as unknown as CoreGraphBinding;
    const says = async (id: string) => ((await lookAtNode(at, id)).data as { computerKeys?: string }).computerKeys;
    afterEach(() => {
        setKeysMode(1);
        setKeysModes(new Map());
    });

    it('is said of each keyboard, with the number that switches it on', async () => {
        setKeysModes(new Map([['keys', 2], ['pads', 3]]));
        expect(await says('pads')).toBe('The letters of the computer are shortcuts now and play nothing: `keys on pads` lets them play pads, and so does 3, its number, when the person presses it.');
        setKeysMode(3);
        expect(await says('pads')).toBe('The letters of the computer play pads.');
        expect(await says('keys')).toContain('`keys on keys`');
    });
});

describe('what a node says', () => {
    it('is each number it gives, and a looper is not called sounding for what it hears', async () => {
        const looped = docFromLines(['node loop audio.looper', 'node out audio.out', 'wire loop.audio -> out.audio']);
        const says: Record<string, string> = { state: '5', layers: '2', level: '0.4' };
        const values = new Map([...Object.entries(says).map(([name, value]) => [`loop.${name}`, value] as const), ['out.peak_left', '0'], ['out.peak_right', '0']]);
        const at = {
            model: () => ({ kinds, patch: looped, layout: docFromLines([]) }),
            session: { patch: looped, insides: new Map(), watched: new Set(values.keys()), values, request: async () => ({ ok: false, lines: [], reasons: ['no such output'] }) },
        } as unknown as CoreGraphBinding;
        const { summary, data } = await lookAtNode(at, 'loop');
        expect((data as { reads: unknown }).reads).toEqual(says);
        expect(summary).toContain('silent');
    });
});

describe('whether a picture is seen', () => {
    const screen = docFromLines(['node fill picture.fill', 'node screen picture.out', 'node bare picture.out', 'wire fill.picture -> screen.picture']);
    const answering = (answer: { ok: boolean; lines: Array<{ head: string; rest: string }>; reasons: string[] }) =>
        ({ model: () => ({ kinds, patch: screen, layout: docFromLines([]) }), session: { patch: screen, insides: new Map(), request: async () => answer } }) as unknown as CoreGraphBinding;

    it('is what the engine can show of it, at the node that makes it and at the screen', async () => {
        const shown = answering({ ok: true, lines: [{ head: 'pixels', rest: 'fill.picture 8x8 AAAA' }], reasons: [] });
        for (const id of ['fill', 'screen']) expect((await lookAtNode(shown, id)).summary).toBe(`${id} shows a picture.`);
        expect((await lookAtNode(shown, 'bare')).summary).toContain('no picture is wired to it');
        expect(await unseen(shown, ['fill', 'screen', 'bare'])).toBe('');
        const refused = answering({ ok: false, lines: [], reasons: ['not in a page'] });
        expect((await lookAtNode(refused, 'screen')).summary).toContain('empty frame: not in a page');
        expect(await unseen(refused, ['fill', 'screen', 'bare'])).toContain('screen shows no picture here');
    });

    it('is asked of the node that makes it, out of the group the screen is in and into the one the picture is in', async () => {
        const asked: string[] = [];
        const group = (id: string, ports: object) => ({ ...kinds.get('picture.fill')!, id, patch: true, in: [], out: [], ...ports }) as unknown as Kind;
        const port = { ...kinds.get('picture.out')!.in.find(({ name }) => name === 'picture')! };
        const all = new Map([...kinds, ['group.1', group('group.1', { in: [{ ...port, name: 'show', inside: ['screen.picture'] }] })], ['group.2', group('group.2', { out: [{ ...port, name: 'made', inside: ['fill.picture'] }] })]]);
        const grouped = docFromLines(['node stage group.1', 'node art group.2', 'wire art.made -> stage.show']);
        const inside = (line: string) => ({ patch: docFromLines([line]), layout: docFromLines([]) });
        const request = async (line: string) => (asked.push(line), { ok: false, lines: [], reasons: ['not in a page'] });
        const there = { model: () => ({ kinds: all, patch: grouped, layout: docFromLines([]) }), session: { patch: grouped, insides: new Map([['group.1', inside('node screen picture.out')], ['group.2', inside('node fill picture.fill')]]), request } } as unknown as CoreGraphBinding;
        expect(await unseen(there, ['stage/screen', 'art/fill'])).toContain('stage/screen shows no picture here');
        expect(asked).toEqual(['pixels art/fill.picture 8']);
        const looked = await lookAtNode(there, 'stage/screen');
        expect((looked.data as { wiredIn: object }).wiredIn).toEqual({ picture: 'stage/:inputs.show' });
        expect(looked.summary).toContain('empty frame');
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
