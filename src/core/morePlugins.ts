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
import type { Kind, KindPlugin } from './protocol';

/** A plugin the app can fetch. */
export interface Offered {
    id: string;
    name: string;
    /** Who made it. */
    by: string;
    /** What it is, in words a person looks for. */
    words: string[];
    /** What comes with it, or is what it is, under another name: each with who it says made it. An older app says nothing. */
    gives?: ReadonlyArray<readonly [name: string, by: string]>;
}

/** The plugins the app can fetch for this computer. An app from before there were any has none. */
export const offeredPlugins = (bridge: DesktopBridge): Promise<Offered[]> => bridge.invoke<Offered[]>('core_plugin_list').catch(() => []);

/** One name, however it is spelt: "Dragonfly Hall" and `DragonflyHall`. */
export const sameName = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** What a plugin is made with, and no word for what it does: a clap is a sound. */
const HOW = new Set(['au', 'aax', 'clap', 'dsp', 'juce', 'rust', 'vst', 'vst3']);

/** The words a person has for it: what it says it is, and what it is known to be good for. */
const meant = ({ name, words }: Offered): string[] => [...words.filter((word) => !HOW.has(word)), ...Object.keys(GOOD_FOR.get(name) ?? {})];

/** Which one of those offered a plugin came as: by a name and a maker it gives (a file says no maker), else by its own name. */
function comesAs(offered: readonly Offered[]): (plugin: Pick<KindPlugin, 'name' | 'vendor'>) => Offered | undefined {
    const given = (name: string, by: string) => `${sameName(name)} ${sameName(by)}`;
    const gives = new Map(offered.flatMap((one) => (one.gives ?? []).flatMap(([name, by]) => [by, ''].map((maker) => [given(name, maker), one] as const))));
    const named = new Map(offered.map((one) => [sameName(one.name), one]));
    return ({ name, vendor }) => gives.get(given(name, vendor)) ?? named.get(sameName(name));
}

/** What finds a plugin that is here: the words that found it before it was. */
export function knownFor(offered: readonly Offered[]): (plugin: Pick<KindPlugin, 'name' | 'vendor'>) => Pick<Action, 'keywords' | 'goodFor'> | undefined {
    const from = comesAs(offered);
    return (plugin) => {
        const one = from(plugin);
        return one && { keywords: meant(one), goodFor: GOOD_FOR.get(one.name) };
    };
}

/** One action per plugin that is not here, found by its name, its maker and what it is. `own` are those here that no kind stands for yet. */
export function morePluginActions(offered: readonly Offered[], kinds: Iterable<Kind>, fetch: (plugin: Offered, ctx?: ActionCtx) => void, own: ReadonlyArray<{ name: string }> = []): Action[] {
    const from = comesAs(offered);
    const here = new Set([...[...kinds].flatMap(({ plugin }) => (plugin && plugin.installed !== false ? plugin : [])), ...own.map(({ name }) => ({ name, vendor: '' }))].map(from));
    return offered.filter((one) => !here.has(one)).map((plugin) => ({
        id: `plugin.fetch.${plugin.id}`,
        title: `Add ${plugin.name}`,
        group: plugin.by,
        keywords: [...new Set([plugin.by, ...meant(plugin)])],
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
 * The plugin that can be fetched for a kind that is not here: by the name and
 * maker the patch keeps of it, else by how a CLAP's id ends (`clap.org.surge-synth-team.surge-xt`).
 */
export function offeredFor(offered: readonly Offered[], id: string, kind?: Kind): Offered | undefined {
    const from = comesAs(offered);
    return (kind?.plugin && from(kind.plugin)) ?? (id.startsWith('clap.') ? from({ name: id.slice(id.lastIndexOf('.') + 1), vendor: '' }) : undefined);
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

/** Where a plugin picked in the field goes: at the point, at the level that is shown, and on the cable that is chosen. */
export function wantedAt(ctx?: ActionCtx): { at: Position; holder: string | null; wire: string | undefined } {
    const holder = useCanvasNavigationStore.getState().currentViewNodeId;
    const [wire, ...others] = useGraphStore.getState().selectedConnectionIds;
    return { at: placeInSight(ROOM, holder, ctx?.point), holder, wire: others.length ? undefined : wire };
}

/** Fetch a plugin and put it where it was wanted: on the sound cable that is chosen, else where the hand pointed. */
export async function fetchPlugin(binding: CoreGraphBinding, plugin: Offered, bridge: DesktopBridge, ctx?: ActionCtx): Promise<void> {
    const { name } = plugin;
    const { at, holder, wire } = wantedAt(ctx);
    const came = await fetched(binding, plugin, bridge, at, holder, (kinds) => {
        // What came with the one that was picked is in the field from now on.
        const picked = kinds.filter((kind) => kind.plugin && sameName(kind.plugin.name) === sameName(name));
        return placePlugins(binding, picked.length === 1 ? picked : kinds, { at, holder, wire, label: `Add ${name}` });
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
