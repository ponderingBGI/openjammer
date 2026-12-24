/**
 * Plugins this app installed, fetched by their name or dropped on the canvas:
 * each can be taken out again, "take out surge xt" in the one field. The
 * system's own dialog asks first, for a file is deleted. A plugin that came
 * another way is not listed, and never touched.
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import type { Action } from '../store/commandRegistry';
import { findPlugins } from './corePlugins';
import type { DesktopBridge } from './desktopBridge';
import type { Kind } from './protocol';

/** A plugin's file, the kinds it makes, and what it came in, empty for one by itself. */
interface Ours {
    file: string;
    kinds: string[];
    in: string;
}

export const useOursPlugins = create<{ ours: readonly Ours[] }>(() => ({ ours: [] }));

/** Ask the app which they are. One from before it could say has none. */
export async function readOurs(bridge: DesktopBridge): Promise<void> {
    const ours = await bridge.invoke<Ours[]>('core_plugins_installed').catch(() => []);
    if (JSON.stringify(ours) !== JSON.stringify(useOursPlugins.getState().ours)) useOursPlugins.setState({ ours });
}

/** What it is called: what it came in, its plugin, or its file where that holds several. */
function nameOf({ file, kinds: ids, in: cameIn }: Ours, kinds: ReadonlyMap<string, Kind>): string {
    if (cameIn) return cameIn;
    const names = new Set(ids.flatMap((id) => kinds.get(id)?.plugin?.name ?? []));
    const [only, ...others] = names;
    return only && !others.length ? only : file.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
}

/** One action each; what came together goes together. */
export function takeOutActions(ours: readonly Ours[], kinds: ReadonlyMap<string, Kind>, takeOut: (one: Ours, name: string) => void): Action[] {
    const first = ours.filter((one) => !one.in || ours.find((other) => other.in === one.in) === one);
    return first.map((one) => {
        const name = nameOf(one, kinds);
        return {
            id: `plugin.out.${one.file}`,
            title: `Take out ${name}`,
            group: 'Add-ons',
            aka: [`uninstall ${name}`],
            keywords: ['remove'],
            targets: ['global'],
            surfaces: ['palette'],
            run: () => takeOut(one, name),
        };
    });
}

/** Take one out, and what it came with. A card that plays it stays, silent, with a button that fetches it again where it can be. */
export async function takeOut(bridge: DesktopBridge, { file }: Ours, name: string): Promise<void> {
    try {
        if (!(await bridge.invoke<boolean>('core_remove_plugin', { file }))) return;
    } catch (error) {
        toast.error(`${name}: ${String(error instanceof Error ? error.message : error).split('\n')[0]!}`);
    }
    // What the engine then finds says which are here still (`readOurs`).
    await findPlugins();
}
