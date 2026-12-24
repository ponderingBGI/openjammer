/**
 * Plugins that only their files say are here (`ownPlugins.ts`), with a fake
 * engine: what they are called, which are offered, and how one is brought.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const placed = vi.hoisted(() => ({ placePlugins: vi.fn(async (): Promise<string | undefined> => undefined) }));
vi.mock('../placeNodes', () => placed);

import { useAddonAsks } from '../addonAsks';
import { useAddons } from '../addons';
import type { CoreGraphBinding } from '../coreGraph';
import { attachCorePlugins, scanPlugins } from '../corePlugins';
import { installed } from '../dropPlugin';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession, type CoreScan } from '../CoreSession';
import { morePluginActions, type Offered } from '../morePlugins';
import { bringOwn, ownPluginActions, ownPlugins, type OwnPlugin, type PluginFile } from '../ownPlugins';
import type { Addon, Kind } from '../protocol';

const addon = (id: string, on = false) => ({ id, title: id.toUpperCase(), on, plugins: [id], opens: [], kinds: [] }) as unknown as Addon;
const ADDONS = [addon('clap'), addon('vst3')];
const plugin = (id: string, name: string, installed = true) => ({ id, in: [], out: [], plugin: { format: id.split('.')[0], name, vendor: 'Xfer', installed } }) as unknown as Kind;
const DEXED: Offered = { id: 'asb2m10/dexed', name: 'Dexed', by: 'Digital Suburban', words: ['synth', 'fm'] };
const names = (files: PluginFile[], kinds: Kind[] = [], addons = ADDONS) => ownPlugins(files, kinds, addons).map(({ name, addon: { id } }) => `${name} ${id}`);

describe('plugins that only their files say are here', () => {
    it('are called as their files are, once each, the CLAP before the VST3', () => {
        expect(names([['vst3', 'C:\\VST3\\Serum_x64.vst3'], ['vst3', '/a/Pro-Q 3.vst3'], ['vst3', '/a/Dexed.vst3'], ['clap', '/b/Dexed.clap']])).toEqual(['Dexed clap', 'Serum vst3', 'Pro-Q 3 vst3']);
    });

    it('are not those of a format that is in, nor what has a kind already, unless only a song has it', () => {
        const files: PluginFile[] = [['vst3', '/a/DragonflyHallReverb.vst3'], ['clap', '/a/Vital.clap']];
        expect(names(files, [], [addon('clap', true), addon('vst3')])).toEqual(['DragonflyHallReverb vst3']);
        expect(names(files, [plugin('vst3.d.hall', 'Dragonfly Hall Reverb'), plugin('clap.vital', 'Vital', false)])).toEqual(['Vital clap']);
    });

    it('are found by the words inside their names and by what they are known for, and not offered to fetch', () => {
        const own = ownPlugins([['vst3', '/a/ValhallaSupermassive.vst3'], ['vst3', '/a/Dexed.vst3']], [], ADDONS);
        const [valhalla, dexed] = ownPluginActions(own, [DEXED], vi.fn());
        expect(valhalla).toMatchObject({ title: 'Add ValhallaSupermassive', keywords: expect.arrayContaining(['Valhalla Supermassive']) });
        expect(dexed).toMatchObject({ keywords: expect.arrayContaining(['fm synth']), goodFor: expect.objectContaining({ 'fm synth': expect.any(Number) }) });
        expect(dexed!.away).toBeUndefined();
        expect(morePluginActions([DEXED], [], vi.fn(), own)).toEqual([]);
        // Nor is a pack one of which is here.
        const pack: Offered = { id: 'm/dragonfly', name: 'Dragonfly Reverb', by: 'Michael Willis', words: [], gives: [['Dragonfly Hall Reverb', 'Michael Willis']] };
        expect(morePluginActions([pack], [], vi.fn(), ownPlugins([['clap', '/a/DragonflyHallReverb.clap']], [], ADDONS))).toEqual([]);
    });
});

describe('one that is picked', () => {
    const SERUM: OwnPlugin = { name: 'Serum', path: '/a/Serum_x64.vst3', addon: ADDONS[1]! };
    const kinds = new Map<string, Kind>();
    let asked: string[];
    let hear: { found: (file: string, kinds: string[]) => void; scanned: (result: CoreScan) => void };
    let busy: boolean;
    let letGo = () => {};
    const over = (leftOut: CoreScan['leftOut'] = []) => {
        busy = false;
        hear.scanned({ ok: true, kinds: 1, probed: 1, known: 0, leftOut });
    };
    const binding = { session: {
        kinds, status: 'live',
        on: (what: string, listener: never) => {
            hear = { ...hear, [what]: listener };
            return () => {};
        },
        request: async (line: string) => {
            asked.push(line);
            return { ok: true, lines: [], reasons: [] };
        },
        scan: async (_retry?: string, first: string[] = []) => {
            asked.push(['scan', ...first].join(' '));
            const ok = !busy;
            busy = true;
            return { ok, lines: [], reasons: ok ? [] : ['a scan is running: its `scanned` line says when it is done'] };
        },
    } } as unknown as CoreGraphBinding;
    const settled = () => new Promise((done) => setTimeout(done));

    beforeEach(() => {
        asked = [];
        busy = false;
        kinds.clear();
        placed.placePlugins.mockClear();
        useAddonAsks.setState({ asks: [] });
        useCoreRuntime.setState({ binding });
        letGo = attachCorePlugins(binding.session);
    });
    afterEach(() => {
        letGo();
        useCoreRuntime.setState({ binding: null });
        useAddons.setState({ addons: [] });
    });

    it('brings its format, is read before the others and stands there while they are looked through', async () => {
        const brought = bringOwn(binding, SERUM);
        await settled();
        expect(asked).toEqual(['addon add vst3', 'scan /a/Serum_x64.vst3']);
        expect(useAddonAsks.getState().asks).toMatchObject([{ names: ['Serum'], state: 'adding' }]);
        kinds.set('vst3.xfer.serum', plugin('vst3.xfer.serum', 'Serum')).set('vst3.xfer.serum-fx', plugin('vst3.xfer.serum-fx', 'Serum FX'));
        hear.found('/a/Serum_x64.vst3', ['vst3.xfer.serum', 'vst3.xfer.serum-fx']);
        await brought;
        expect(placed.placePlugins).toHaveBeenCalledExactlyOnceWith(binding, [kinds.get('vst3.xfer.serum')], expect.objectContaining({ label: 'Add Serum' }));
        expect(useAddonAsks.getState().asks).toEqual([]);
        // It is no longer waited for: the next look has no first.
        over();
        await scanPlugins();
        expect(asked.at(-1)).toBe('scan');
    });

    it('and those just installed are there before the others are looked through, once all of them are read', async () => {
        const said = { kinds: ['vst3.a', 'vst3.b'], files: ['/own/A.vst3', '/own/B.vst3'], refused: [] };
        const done = vi.fn();
        void installed(binding, Promise.resolve(said), ['A.vst3'], ADDONS).then(done);
        await settled();
        expect(asked).toEqual(['addon add vst3', 'scan /own/A.vst3 /own/B.vst3']);
        for (const id of said.kinds) kinds.set(id, plugin(id, id));
        hear.found('/own/A.vst3', ['vst3.a']);
        await settled();
        expect(done).not.toHaveBeenCalled();
        hear.found('/own/B.vst3', ['vst3.b']);
        await settled();
        expect(done).toHaveBeenCalledExactlyOnceWith({ kinds: [...kinds.values()], refused: [] });
        over();
    });

    it('waits for a look that is under way, and is read first by the next', async () => {
        await scanPlugins();
        const brought = bringOwn(binding, SERUM);
        await settled();
        over();
        await settled();
        expect(asked).toEqual(['scan', 'addon add vst3', 'scan /a/Serum_x64.vst3', 'scan /a/Serum_x64.vst3']);
        over([{ file: '/a/Serum_x64.vst3', why: 'it crashed while loading' }]);
        await brought;
        expect(placed.placePlugins).not.toHaveBeenCalled();
        expect(useAddonAsks.getState().asks).toMatchObject([{ names: ['Serum'], state: 'failed', why: 'it crashed while loading' }]);
    });
});

describe('the engine\'s word on it', () => {
    it('is heard with the path as it is', () => {
        const session = new CoreSession({ url: 'ws://x', word: 'x', autoLoad: false });
        const heard = vi.fn();
        session.on('found', heard);
        (session as unknown as { hear: (line: string) => void }).hear('found "/a b/Pro-Q 3.vst3" vst3.fab.q vst3.fab.r');
        expect(heard).toHaveBeenCalledWith('/a b/Pro-Q 3.vst3', ['vst3.fab.q', 'vst3.fab.r']);
        const request = vi.spyOn(session, 'request').mockResolvedValue({ ok: true, lines: [], reasons: [] });
        void session.scan(undefined, ['/a b/Pro-Q 3.vst3', 'C:\\b.clap']);
        void session.scan();
        expect(request.mock.calls).toEqual([['scan first "/a b/Pro-Q 3.vst3" "C:\\\\b.clap"'], ['scan']]);
    });
});
