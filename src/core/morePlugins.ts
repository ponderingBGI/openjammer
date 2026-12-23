/**
 * Free plugins that are not on this computer yet, found in the one field by
 * their names. Picking one is all it takes: the desktop app asks in the system's
 * own dialog, fetches it and installs it (`fetch_plugin.rs`), and it stands where
 * it was wanted, in its place among what plays there. The page knows what they
 * are called and never where they come from. A page in a browser has none.
 */

import type { Action, ActionCtx } from '../store/commandRegistry';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { placeInSight } from '../utils/canvasInSight';
import { change, dismissAsk, nothing, put } from './addonAsks';
import { useAddons } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import type { DesktopBridge } from './desktopBridge';
import { installed } from './dropPlugin';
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

/** One action per plugin that is not here, found by its name, its maker and what it is. */
export function morePluginActions(offered: readonly Offered[], kinds: Iterable<Kind>, fetch: (plugin: Offered, ctx?: ActionCtx) => void): Action[] {
    const here = new Set([...kinds].flatMap(({ plugin }) => (plugin ? same(plugin.name) : [])));
    return offered.filter(({ name }) => !here.has(same(name))).map((plugin) => ({
        id: `plugin.fetch.${plugin.id}`,
        title: `Add ${plugin.name}`,
        group: plugin.by,
        keywords: [plugin.by, ...plugin.words],
        targets: ['global', 'canvasPoint', 'selection'],
        surfaces: ['palette'],
        away: true,
        run: (ctx) => fetch(plugin, ctx),
    }));
}

/** The room a card is given before it is known how large it is. */
const ROOM = { width: 260, height: 200 };

/** Those on their way: a second pick of one is the same wish. */
const underWay = new Set<string>();

/**
 * Fetch a plugin and put it where it was wanted: on the sound cable that is
 * chosen, else where the hand pointed. The canvas goes on meanwhile; where it
 * will stand it says how far it is, and can be stopped there.
 */
export async function fetchPlugin(binding: CoreGraphBinding, { id, name }: Offered, bridge: DesktopBridge, ctx?: ActionCtx): Promise<void> {
    if (underWay.has(id)) return;
    underWay.add(id);
    const holder = useCanvasNavigationStore.getState().currentViewNodeId;
    const at = placeInSight(ROOM, holder, ctx?.point);
    const [wire, ...others] = useGraphStore.getState().selectedConnectionIds;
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
    // What came with the one that was picked is in the field from now on.
    const picked = kinds.filter(({ plugin }) => plugin && same(plugin.name) === same(name));
    const failed = kinds.length ? await placePlugins(binding, picked.length === 1 ? picked : kinds, { at, holder, wire: others.length ? undefined : wire, label: `Add ${name}` }) : refused[0]?.[1];
    dismissAsk(waits.id);
    if (failed && !stopped) put({ names: [name], needs: [], place: nothing, at, holder, state: 'failed', why: failed });
}
