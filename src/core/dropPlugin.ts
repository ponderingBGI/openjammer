/**
 * A plugin dropped on the canvas: a file (`Dexed.clap`), or on some systems a
 * folder that is one (`Dexed.vst3`). The desktop app installs it, after a yes
 * in the system's own dialog (`core_install_plugin`): a page has its bytes and
 * nothing else, and a plugin is a program, so no page answers for the person.
 * A download often has one plugin in several formats or for several systems:
 * the first that this computer takes is installed.
 */

import type { Dropped } from '../utils/droppedFiles';
import { addAddon } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import { findPlugins } from './corePlugins';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import type { AllowSaid } from './corePictures';
import type { Addon, Kind } from './protocol';

export interface DroppedPlugin {
    /** Named as the plugin is; one that is a folder has no bytes of its own. */
    file: File;
    /** The add-on that plays its format. */
    addon: Addon;
    /** Its files, each at its path from the plugin's own name on. */
    parts: Dropped[];
}

/** The format taken first, where a plugin came in more than one. */
const FIRST = ['clap', 'vst3', 'au'];

/** What a file came in: the folder or the zip that was dropped, none for one by itself. */
export const cameIn = (path: string): string | null => (path.includes('/') ? path.slice(0, path.indexOf('/')) : null);

/**
 * The plugins among dropped files, each with the others it came as, and the
 * files that belong to none. What lies beside a plugin in the folder or the zip
 * it came in (a manual, a picture, presets) is the plugin's.
 */
export function pluginsIn(dropped: readonly Dropped[], addons: readonly Addon[]): { plugins: DroppedPlugin[][]; rest: Dropped[] } {
    const formats = addons.flatMap((addon) => addon.opens.filter(({ into }) => into === 'plugin').map(({ ending }) => ({ addon, ending })));
    const plugins = new Map<string, DroppedPlugin>();
    const rest: Dropped[] = [];
    for (const { path, file } of dropped) {
        const steps = path.split('/');
        const at = steps.findIndex((step) => formats.some(({ ending }) => step.toLowerCase().endsWith(ending)));
        if (at < 0) {
            rest.push({ path, file });
            continue;
        }
        const name = steps[at]!;
        const where = steps.slice(0, at + 1).join('/');
        const plugin = plugins.get(where) ?? { file: at === steps.length - 1 ? file : new File([], name), addon: formats.find(({ ending }) => name.toLowerCase().endsWith(ending))!.addon, parts: [] };
        plugin.parts.push({ path: steps.slice(at).join('/'), file });
        plugins.set(where, plugin);
    }
    const same = new Map<string, DroppedPlugin[]>();
    const homes = new Set<string | null>();
    for (const [where, plugin] of plugins) {
        const home = cameIn(where);
        homes.add(home);
        const name = `${home ?? ''}/${plugin.file.name.replace(/\.[^.]+$/, '').toLowerCase()}`;
        same.set(name, [...(same.get(name) ?? []), plugin]);
    }
    homes.delete(null);
    const rank = ({ addon }: DroppedPlugin) => FIRST.indexOf(addon.plugins[0] ?? '');
    return { plugins: [...same.values()].map((as) => as.sort((a, b) => rank(a) - rank(b))), rest: rest.filter(({ path }) => !homes.has(cameIn(path))) };
}

/** The files as the app reads them: the length of a list (four bytes, the lowest first), the list of paths and sizes, then the bytes. */
export async function packed(parts: readonly Dropped[]): Promise<Uint8Array> {
    const list = new TextEncoder().encode(JSON.stringify(parts.map(({ path, file }) => [path, file.size])));
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, list.length, true);
    return new Uint8Array(await new Blob([length, list, ...parts.map(({ file }) => file)]).arrayBuffer());
}

/** The app's sentence; what follows it is for a log. */
const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0]!;

/**
 * Install a dropped plugin, its format with it, and wait until the engine has
 * its kinds. Of the ways it came, one that cannot run here is refused before the
 * person is asked, and the next is tried. Resolves to its kinds, to none when
 * the person said no, or to why not.
 */
export async function installPlugin(binding: CoreGraphBinding, as: readonly DroppedPlugin[], bridge: DesktopBridge | null = tauriBridge()): Promise<Kind[] | { why: string }> {
    if (!bridge) return { why: 'only the desktop app installs plugins' };
    let done: { said: AllowSaid; kinds: string[] } | undefined;
    let addon: Addon | undefined;
    let refused = '';
    for (const plugin of as) {
        try {
            done = await bridge.invoke('core_install_plugin', await packed(plugin.parts));
            addon = plugin.addon;
            break;
        } catch (error) {
            refused ||= why(error);
        }
    }
    if (!done || !addon) return { why: refused };
    const { said, kinds } = done;
    if (said === 'no') return [];
    if (!addon.on) {
        const added = await addAddon(addon.id);
        if (!added.ok) return { why: added.reasons[0] ?? 'the engine refused its format' };
    }
    const found = () => kinds.flatMap((id) => binding.session.kinds.get(id) ?? []);
    await findPlugins();
    // A look that was under way already may have passed its place before it was there.
    if (!found().length) await findPlugins();
    return found().length ? found() : { why: 'it is installed, but the engine does not find it' };
}
