/**
 * Plugins that are not here yet (`morePlugins.ts`), with a fake app and engine:
 * which are offered, where one ends up, and what a no, a stop and a failure leave.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const placed = vi.hoisted(() => ({ placePlugins: vi.fn(async (): Promise<string | undefined> => undefined) }));
vi.mock('../placeNodes', () => placed);
const looked = vi.hoisted(() => ({ findPlugins: vi.fn(async () => undefined), readPlugins: vi.fn(async () => ({ kinds: new Map() })) }));
vi.mock('../corePlugins', async (original) => ({ ...(await original<typeof import('../corePlugins')>()), ...looked }));

import list from '../../../src-tauri/plugins/list.json';
import { useGraphStore } from '../../store/graphStore';
import { useAddonAsks } from '../addonAsks';
import type { CoreGraphBinding } from '../coreGraph';
import type { DesktopBridge } from '../desktopBridge';
import { GOOD_FOR } from '../goodPlugins';
import { fetchFor, fetchPlugin, knownFor, morePluginActions, offeredFor, offeredPlugins, type Offered } from '../morePlugins';
import type { Kind } from '../protocol';

const LIST = list as unknown as Offered[];

const DEXED: Offered = { id: 'asb2m10/dexed', name: 'Dexed', by: 'Digital Suburban', words: ['synth', 'fm'] };
const TERRAIN: Offered = { id: 'a/terrain', name: 'Terrain', by: 'Aaron', words: ['wavetable'] };
const KIND = { id: 'clap.com.dexed', in: [], out: [], plugin: { format: 'clap', name: 'Dexed', vendor: 'Digital Suburban' } } as unknown as Kind;
const WITH_IT = { ...KIND, id: 'clap.com.dexed-fx', plugin: { ...KIND.plugin, name: 'Dexed Effects' } } as Kind;
const binding = { session: { kinds: new Map([[KIND.id, KIND], [WITH_IT.id, WITH_IT]]) } } as unknown as CoreGraphBinding;
const asks = () => useAddonAsks.getState().asks;

/** An app whose fetch ends when it is told to. */
function app() {
    let end!: { yes: (said: { kinds: string[]; files: string[]; refused: Array<[string, string]> }) => void; no: (why: string) => void };
    let tell!: (told: { id: string; done: number }) => void;
    const invoke = vi.fn((command: string) => (command === 'core_fetch_plugin' ? new Promise((yes, no) => { end = { yes, no }; }) : Promise.resolve()));
    const unlisten = vi.fn();
    const listen = vi.fn(async (_event: string, handler: typeof tell) => { tell = handler; return unlisten; });
    return { bridge: { invoke, listen } as unknown as DesktopBridge, invoke, unlisten, end: () => end, tell: (done: number, id = DEXED.id) => tell({ id, done }) };
}
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
    useAddonAsks.setState({ asks: [] });
    useGraphStore.setState({ selectedConnectionIds: new Set() });
    placed.placePlugins.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('plugins to fetch', () => {
    it('are offered by name, maker and what they are, but not one that is here', () => {
        const actions = morePluginActions([DEXED, TERRAIN], [KIND], vi.fn());
        expect(actions).toMatchObject([{ title: 'Add Terrain', keywords: ['Aaron', 'wavetable'], surfaces: ['palette'], away: true }]);
    });

    it('say what they are for in the words people have, and not what they are made with', () => {
        const [dexed] = morePluginActions([{ ...DEXED, words: ['clap', 'fm', 'juce'] }], [], vi.fn());
        expect(dexed!.keywords).toEqual(expect.arrayContaining(['fm', 'dx7']));
        expect(dexed!.keywords).not.toContain('clap');
        expect(dexed!.goodFor!['fm synth']).toBeLessThan(GOOD_FOR.get('Six Sines')!['fm synth']!);
    });

    it('are not offered again once they are here, also when they go by other names', () => {
        const pack = LIST.find(({ name }) => name === 'Dragonfly Reverb')!;
        const hall = (vendor: string, installed = true) => ({ ...KIND, plugin: { ...KIND.plugin!, name: 'Dragonfly Hall Reverb', vendor, installed } });
        const offers = (...kinds: Kind[]) => morePluginActions([pack], kinds, vi.fn()).length;
        expect(offers(hall('Michael Willis and Rob vd Berg'))).toBe(0);
        // Somebody else's of that name is another, and one that a song only has a copy of is not here.
        expect(offers(hall('Acme'))).toBe(1);
        expect(offers(hall('Michael Willis and Rob vd Berg', false))).toBe(1);
        // What found the pack finds each that came of it.
        expect(knownFor([pack])(hall('Michael Willis and Rob vd Berg').plugin!)).toMatchObject({ keywords: expect.arrayContaining(['plate', 'room']), goodFor: GOOD_FOR.get('Dragonfly Reverb') });
        expect(knownFor([pack])(KIND.plugin!)).toBeUndefined();
    });

    it('that come first are all in the list the app carries', () => {
        const names = new Set(LIST.map(({ name }) => name));
        expect([...GOOD_FOR.keys()].filter((name) => !names.has(name))).toEqual([]);
    });

    it('are none with an app from before there were any', async () => {
        expect(await offeredPlugins({ invoke: () => Promise.reject(new Error('unknown command')) } as unknown as DesktopBridge)).toEqual([]);
    });

    it('fill up where they will stand, and then stand there, on the cable that was chosen', async () => {
        const { bridge, invoke, unlisten, tell, end } = app();
        useGraphStore.setState({ selectedConnectionIds: new Set(['w1']) });
        const fetched = fetchPlugin(binding, DEXED, bridge);
        await settled();
        expect(invoke).toHaveBeenCalledWith('core_fetch_plugin', { id: DEXED.id });
        // The system asks: there is nothing to stop yet.
        expect(asks()).toMatchObject([{ names: ['Dexed'], state: 'adding' }]);
        expect(asks()[0]!.stop).toBeUndefined();
        tell(0.9, TERRAIN.id);
        tell(0.4);
        expect(asks()).toMatchObject([{ done: 0.4, stop: expect.any(Function) }]);
        tell(1);
        expect(asks()[0]!.stop).toBeUndefined();
        const { at } = asks()[0]!;
        // What is chosen meanwhile is something else's.
        useGraphStore.setState({ selectedConnectionIds: new Set(['w2']) });
        // Another came with it: the one that was picked is meant.
        end().yes({ kinds: [WITH_IT.id, KIND.id], files: ['/own/Dexed.clap'], refused: [] });
        await fetched;
        expect(placed.placePlugins).toHaveBeenCalledExactlyOnceWith(binding, [KIND], { at, holder: null, wire: 'w1', label: 'Add Dexed' });
        expect(asks()).toEqual([]);
        expect(unlisten).toHaveBeenCalledOnce();
    });

    it('come once, however often they are picked, and can be picked again after', async () => {
        const { bridge, invoke, end } = app();
        const fetched = fetchPlugin(binding, DEXED, bridge);
        await fetchPlugin(binding, DEXED, bridge);
        await settled();
        expect(invoke).toHaveBeenCalledOnce();
        end().yes({ kinds: [], files: ['/own/Dexed.clap'], refused: [] });
        await fetched;
        // A no says nothing.
        expect(asks()).toEqual([]);
        const again = fetchPlugin(binding, DEXED, bridge);
        await settled();
        expect(invoke).toHaveBeenCalledTimes(2);
        end().yes({ kinds: [], files: ['/own/Dexed.clap'], refused: [] });
        await again;
    });

    it('are let go when they are stopped, without a word', async () => {
        const { bridge, invoke, tell, end } = app();
        const fetched = fetchPlugin(binding, DEXED, bridge);
        await settled();
        tell(0.2);
        asks()[0]!.stop!();
        expect(asks()).toEqual([]);
        expect(invoke).toHaveBeenLastCalledWith('core_fetch_plugin_stop', { id: DEXED.id });
        end().no('the install was cancelled');
        await fetched;
        expect(asks()).toEqual([]);
        expect(placed.placePlugins).not.toHaveBeenCalled();
    });

    it('say there why they did not come', async () => {
        const { bridge, end } = app();
        const fetched = fetchPlugin(binding, DEXED, bridge);
        await settled();
        end().no('github.com does not answer\nsome detail');
        await fetched;
        expect(asks()).toMatchObject([{ names: ['Dexed'], state: 'failed', why: 'github.com does not answer' }]);
    });
});

describe('a plugin a song uses that is not here', () => {
    const SURGE: Offered = { id: 'surge-synthesizer/surge', name: 'Surge XT', by: 'Surge Synth Team', words: [] };
    const stub = (id: string, name: string, format = 'clap') => ({ id, in: [], out: [], plugin: { format, name, vendor: 'Surge Synth Team', installed: false } }) as unknown as Kind;
    const AT = { x: 1, y: 2 };

    it('is found by the name the song keeps of it, else by how its id ends, and only when that is all of the name', () => {
        const offered = [DEXED, SURGE];
        expect(offeredFor(offered, 'vst3.abcdef', stub('vst3.abcdef', 'Surge XT', 'vst3'))).toBe(SURGE);
        expect(offeredFor(offered, 'clap.org.surge-synth-team.surge-xt')).toBe(SURGE);
        for (const id of ['clap.org.surge-synth-team.surge-xt-fx', 'clap.com.surge', 'vst3.dexed', 'clap.']) expect(offeredFor(offered, id), id).toBeUndefined();
        const effects = stub('clap.org.surge-synth-team.surge-xt-fx', 'Surge XT Effects');
        expect(offeredFor(LIST, effects.id, effects)?.name).toBe('Surge XT');
    });

    it('comes to the card that misses it: nothing new is put on the canvas', async () => {
        const { bridge, invoke, tell, end } = app();
        const missing = stub(KIND.id, 'Dexed');
        const kinds = new Map([[KIND.id, missing]]);
        const fetched = fetchFor({ session: { kinds } } as unknown as CoreGraphBinding, DEXED, missing, bridge, AT, null);
        await settled();
        tell(0.5);
        expect(invoke).toHaveBeenCalledWith('core_fetch_plugin', { id: DEXED.id });
        expect(asks()).toMatchObject([{ names: ['Dexed'], at: AT, done: 0.5 }]);
        kinds.set(KIND.id, { ...KIND, plugin: { ...KIND.plugin!, installed: true } });
        end().yes({ kinds: [KIND.id], files: ['/own/Dexed.clap'], refused: [] });
        await fetched;
        expect(placed.placePlugins).not.toHaveBeenCalled();
        expect(asks()).toEqual([]);
    });

    it('that came in another format than the song plays says so', async () => {
        const { bridge, end } = app();
        const missing = stub('vst3.dexed', 'Dexed', 'vst3');
        const fetched = fetchFor({ session: { kinds: new Map([[missing.id, missing], [KIND.id, KIND]]) } } as unknown as CoreGraphBinding, DEXED, missing, bridge, AT, null);
        await settled();
        end().yes({ kinds: [KIND.id], files: ['/own/Dexed.clap'], refused: [] });
        await fetched;
        expect(asks()).toMatchObject([{ state: 'failed', names: ['Dexed'], why: 'it is here now, but not as the VST3 this song plays' }]);
    });
});
