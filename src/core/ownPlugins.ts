/**
 * Plugins that are on this computer while the add-on that plays their format
 * is out: found in the one field by their files' names, which loads none of
 * them. Picking one adds the add-on, has that file read before all others, and
 * puts it where it was wanted, however many others there are to look through.
 */

import type { Action, ActionCtx } from '../store/commandRegistry';
import { change, dismissAsk, nothing, put } from './addonAsks';
import type { CoreGraphBinding } from './coreGraph';
import { readPlugins, useCorePlugins } from './corePlugins';
import type { DesktopBridge } from './desktopBridge';
import { knownFor, sameName, wantedAt, type Offered } from './morePlugins';
import { placePlugins } from './placeNodes';
import type { Addon, Kind } from './protocol';

/** A plugin's file, by format. */
export type PluginFile = readonly [format: string, path: string];

/** The plugin files on this computer. An app from before it could say has none. */
export const pluginFiles = (bridge: DesktopBridge): Promise<PluginFile[]> => bridge.invoke<PluginFile[]>('core_plugin_files').catch(() => []);

export interface OwnPlugin {
    name: string;
    path: string;
    /** What plays it, and is out. */
    addon: Addon;
}

/** The format taken first, where a plugin is there in more than one. */
const FIRST = ['clap', 'vst3', 'au'];

/** `Serum_x64.vst3` is Serum. */
const nameOf = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').replaceAll('_', ' ').replace(/[\s-]*\b(x64|x86 64|win64|64 ?bit)$/i, '').trim();

/** The plugins that only their files say are here: one of each name, of the formats whose add-on is out. */
export function ownPlugins(files: readonly PluginFile[], kinds: Iterable<Kind>, addons: readonly Addon[]): OwnPlugin[] {
    const known = new Set([...kinds].flatMap(({ plugin }) => (plugin && plugin.installed !== false ? sameName(plugin.name) : [])));
    const own: OwnPlugin[] = [];
    for (const [format, path] of [...files].sort(([a], [b]) => FIRST.indexOf(a) - FIRST.indexOf(b))) {
        const addon = addons.find(({ plugins }) => plugins.includes(format));
        const name = nameOf(path);
        if (!addon || addon.on || !name || known.has(sameName(name))) continue;
        known.add(sameName(name));
        own.push({ name, path, addon });
    }
    return own;
}

/** `ValhallaSupermassive` is found by "supermassive" too. */
const apart = (name: string) => name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');

export function ownPluginActions(own: readonly OwnPlugin[], offered: readonly Offered[], bring: (plugin: OwnPlugin, ctx?: ActionCtx) => void): Action[] {
    const known = knownFor(offered);
    return own.map((plugin) => {
        const more = known({ name: plugin.name, vendor: '' });
        return {
            id: `plugin.own.${plugin.path}`,
            title: `Add ${plugin.name}`,
            group: plugin.addon.title,
            keywords: [...new Set([apart(plugin.name), plugin.addon.id, 'plugin', ...(more?.keywords ?? [])])],
            goodFor: more?.goodFor,
            targets: ['global', 'canvasPoint', 'selection'],
            surfaces: ['palette'],
            run: (ctx) => bring(plugin, ctx),
        };
    });
}

/** Have a plugin of the person's read, and put it where it was wanted. */
export async function bringOwn(binding: CoreGraphBinding, { name, path, addon }: OwnPlugin, ctx?: ActionCtx): Promise<void> {
    const { at, holder, wire } = wantedAt(ctx);
    const waits = put({ names: [name], needs: [], place: nothing, at, holder, state: 'adding' });
    const read = await readPlugins([path], [addon.id]);
    const { result } = useCorePlugins.getState().scan;
    const kinds = (read.kinds.get(path) ?? []).flatMap((id) => binding.session.kinds.get(id) ?? []);
    const picked = kinds.filter(({ plugin }) => plugin && sameName(plugin.name) === sameName(name));
    const why = kinds.length ? await placePlugins(binding, picked.length === 1 ? picked : kinds, { at, holder, wire, label: `Add ${name}` }) : read.refused ?? result?.failed ?? result?.leftOut.find(({ file }) => file === path)?.why ?? 'there is no plugin in it';
    if (why) change(waits.id, { state: 'failed', why });
    else dismissAsk(waits.id);
}
