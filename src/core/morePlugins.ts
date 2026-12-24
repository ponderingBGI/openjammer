/**
 * Free plugins that are not on this computer yet, found in the one field by
 * their names. Picking one is all it takes: the desktop app asks in the system's
 * own dialog, fetches it and installs it (`fetch_plugin.rs`), and it stands where
 * it was wanted, in its place among what plays there. The page knows what they
 * are called and never where they come from. A page in a browser has none.
 */

import { create } from 'zustand';
import type { Position } from '../engine/types';
import type { Action, ActionCtx } from '../store/commandRegistry';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { placeInSight } from '../utils/canvasInSight';
import { change, dismissAsk, nothing, put } from './addonAsks';
import { useAddons } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import { inWebCore } from './coreSwitch';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import { installed } from './dropPlugin';
import { GOOD_FOR } from './goodPlugins';
import { placePlugins } from './placeNodes';
import type { Kind } from './protocol';

/** A plugin the app can fetch. */
export interface Offered {
    id: string;
    name: string;
    /** Who made it. */
    by: string;
    /** What it is, in words a person looks for. */
    words: string[];
}

/** The plugins the app can fetch for this computer. An app from before there were any has none. */
export const offeredPlugins = (bridge: DesktopBridge): Promise<Offered[]> => bridge.invoke<Offered[]>('core_plugin_list').catch(() => []);

const same = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** What a plugin is made with, and no word for what it does: a clap is a sound. */
const HOW = new Set(['au', 'aax', 'clap', 'dsp', 'juce', 'rust', 'vst', 'vst3']);

/** One action per plugin that is not here, found by its name, its maker and what it is. */
export function morePluginActions(offered: readonly Offered[], kinds: Iterable<Kind>, fetch: (plugin: Offered, ctx?: ActionCtx) => void): Action[] {
    const here = new Set([...kinds].flatMap(({ plugin }) => (plugin ? same(plugin.name) : [])));
    return offered.filter(({ name }) => !here.has(same(name))).map((plugin) => ({
        id: `plugin.fetch.${plugin.id}`,
        title: `Add ${plugin.name}`,
        group: plugin.by,
        keywords: [...new Set([plugin.by, ...plugin.words.filter((word) => !HOW.has(word)), ...Object.keys(GOOD_FOR.get(plugin.name) ?? {})])],
        goodFor: GOOD_FOR.get(plugin.name),
        targets: ['global', 'canvasPoint', 'selection'],
        surfaces: ['palette'],
        away: true,
        run: (ctx) => fetch(plugin, ctx),
    }));
}

/** The plugins the app offers for this computer; none in a browser, and until it has said. */
export const useMorePlugins = create<{ offered: readonly Offered[] }>(() => ({ offered: [] }));

/**
 * The plugin that can be fetched for a kind that is not here: by the name the
 * patch keeps of it, else by how a CLAP's id ends (`clap.org.surge-synth-team.surge-xt`).
 */
export function offeredFor(offered: readonly Offered[], id: string, kind?: Kind): Offered | undefined {
    const names = [kind?.plugin?.name ?? '', id.startsWith('clap.') ? id.slice(id.lastIndexOf('.') + 1) : ''].map(same).filter(Boolean);
    return offered.find(({ name }) => names.includes(same(name)));
}

/** The room a card is given before it is known how large it is. */
const ROOM = { width: 260, height: 200 };

/** Those on their way: a second pick of one is the same wish. */
const underWay = new Set<string>();

/** What came of a fetch: the kinds, or why none; neither after a no or a stop. */
interface Fetched {
    kinds: Kind[];
    why?: string;
}

/**
 * Fetch a plugin. The canvas goes on meanwhile; at `at` it says how far it is,
 * and can be stopped there. Null when it is on its way already.
 */
async function fetched(binding: CoreGraphBinding, { id, name }: Offered, bridge: DesktopBridge, at: Position, holder: string | null, then?: (kinds: Kind[]) => Promise<string | undefined>): Promise<Fetched | null> {
    if (underWay.has(id)) return null;
    underWay.add(id);
    let stopped = false;
    const waits = put({ names: [name], needs: [], place: nothing, at, holder, state: 'adding' });
    const stop = () => {
        stopped = true;
        dismissAsk(waits.id);
        void bridge.invoke('core_fetch_plugin_stop', { id }).catch(() => undefined);
    };
    const unlisten = await bridge.listen<{ id: string; done: number }>('core-plugin-fetch', (told) => {
        // Before it begins the system's dialog can be told no; once it is all here, what is left is short.
        if (told.id === id) change(waits.id, { done: told.done, stop: told.done < 1 ? stop : undefined });
    });
    const { kinds, refused } = await installed(binding, bridge.invoke('core_fetch_plugin', { id }), [name], useAddons.getState().addons);
    unlisten();
    underWay.delete(id);
    const why = kinds.length ? await then?.(kinds) : refused[0]?.[1];
    dismissAsk(waits.id);
    return { kinds, why: stopped ? undefined : why };
}

const sayWhy = (name: string, at: Position, holder: string | null, why: string | undefined) => {
    if (why) put({ names: [name], needs: [], place: nothing, at, holder, state: 'failed', why });
};

/** Fetch a plugin and put it where it was wanted: on the sound cable that is chosen, else where the hand pointed. */
export async function fetchPlugin(binding: CoreGraphBinding, plugin: Offered, bridge: DesktopBridge, ctx?: ActionCtx): Promise<void> {
    const { name } = plugin;
    const holder = useCanvasNavigationStore.getState().currentViewNodeId;
    const at = placeInSight(ROOM, holder, ctx?.point);
    const [wire, ...others] = useGraphStore.getState().selectedConnectionIds;
    const came = await fetched(binding, plugin, bridge, at, holder, (kinds) => {
        // What came with the one that was picked is in the field from now on.
        const picked = kinds.filter((kind) => kind.plugin && same(kind.plugin.name) === same(name));
        return placePlugins(binding, picked.length === 1 ? picked : kinds, { at, holder, wire: others.length ? undefined : wire, label: `Add ${name}` });
    });
    sayWhy(name, at, holder, came?.why);
}

/** Whether a plugin is on this computer: a kind the patch keeps a copy of may stand for one that is not. */
const isHere = (binding: CoreGraphBinding, id: string): boolean => {
    const kind = binding.session.kinds.get(id);
    return kind !== undefined && kind.plugin?.installed !== false;
};

/**
 * Fetch the plugins that kinds a patch uses stand for, one after the other: the
 * system asks for each. Returns those that are still not here, by name.
 */
export async function fetchMissing(binding: CoreGraphBinding, ids: readonly string[], at: Position, holder: string | null): Promise<string[]> {
    const bridge = inWebCore() ? null : tauriBridge();
    const lacks: string[] = [];
    for (const id of ids) {
        if (isHere(binding, id)) continue;
        const kind = binding.session.kinds.get(id);
        const plugin = offeredFor(useMorePlugins.getState().offered, id, kind);
        if (plugin && bridge) await fetched(binding, plugin, bridge, at, holder);
        if (!isHere(binding, id)) lacks.push(plugin?.name ?? kind?.plugin?.name ?? id);
    }
    return lacks;
}

/** Fetch the plugin a node of the patch plays without: the node has its wires and values still, and plays with it from then on. */
export async function fetchFor(binding: CoreGraphBinding, plugin: Offered, kind: Kind, bridge: DesktopBridge, at: Position, holder: string | null): Promise<void> {
    const came = await fetched(binding, plugin, bridge, at, holder);
    const other = came?.kinds.length && !isHere(binding, kind.id) ? `it is here now, but not as the ${kind.plugin!.format.toUpperCase()} this song plays` : undefined;
    sayWhy(plugin.name, at, holder, came?.why ?? other);
}
